import { z } from "zod";
import { permissions, sourceFor } from "../../shared/sources/atlas.ts";
import { fineSurvey } from "../../shared/survey.ts";
import {
  snapshotSchema,
  sceneSchema,
  revision,
  projectDraftSchema,
  pointSchema,
} from "../../shared/schema.ts";
import type { ProjectSummary, RoomResponse, Participant, Annotation, ProjectLayer } from "../../shared/project.ts";
import type { Bindings, Session } from "./http.ts";
import { read, parse, reply, check, handlePattern, idPattern, digest } from "./http.ts";
import { draftInserts, editLayer, editMark, inFrame } from "./project-edits.ts";
import { attachmentGuard } from "./project-media.ts";
import { encodePayloads, readPayload, saveLimit } from "./payloads.ts";

type DB = Bindings["DB"];
type Row = ProjectSummary & {
  width: number;
  height: number;
  frame: string;
  notes: string;
};
const summary = "p.id,p.name,a.role,p.revision,p.updated updatedAt";
const accessible = "FROM projects p JOIN access a ON p.id=a.project WHERE a.person=?";
const allowed = "EXISTS(SELECT 1 FROM access WHERE project=? AND person=?)";
const writable = "EXISTS(SELECT 1 FROM access WHERE project=? AND person=? AND role IN ('owner','editor'))";
const owned = "EXISTS(SELECT 1 FROM projects WHERE id=? AND owner=?)";
const missing = "This project is unavailable or your access has changed.";
const stale = "A newer version exists. Reopen the project or save your work as a copy.";
const saveSchema = z.strictObject({
  revision: revision.optional(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^\x00-\x1f<>]+$/),
  notes: z.string().max(8000),
  snapshot: snapshotSchema.optional(),
  scene: sceneSchema.optional(),
  drafts: projectDraftSchema.optional(),
});

function permitsSummary(route: string) {
  const source = sourceFor("gridmet");
  return source?.family === "climate" && source.route === route && permissions("gridmet", "live", "summary");
}

async function save(req: Request, db: DB, user: Session, previous?: Row) {
  check(user.kind === "web" && previous?.role !== "viewer", 403, "Only editors can save from the planner.");
  const { revision, name, notes, snapshot, scene, drafts } = parse(
    saveSchema,
    await read(req, saveLimit),
  );
  check(revision === previous?.revision, 409, stale);
  check(!drafts || !previous, 400, "Include local drawings when creating a property.");
  check((snapshot && scene) || (previous && !snapshot && !scene));
  const id = previous?.id ?? crypto.randomUUID(),
    nonce = crypto.randomUUID(),
    updated = Date.now();
  let frame = previous?.frame;
  if (snapshot && scene) {
    const citation = snapshot.evidence?.gridmet;
    check(
      !citation || permitsSummary(citation.route),
      409,
      "This weather summary can no longer be saved. Reload the planner and reopen the property.",
    );
    const g = snapshot.grid;
    const survey = snapshot.kind === "transou" || (g && fineSurvey(g));
    const proposed = !!snapshot.gradeStrokes?.length;
    check(!proposed || survey, 400, "Grade proposals need fine survey data.");
    check(scene.proposedGrade === undefined || scene.proposedGrade === proposed);
    scene.proposedGrade = proposed;
    check(
      !scene.fieldEligible || (survey && !proposed),
      400,
      "Field mode needs unmodified fine survey data.",
    );
    const [width, height] = g
      ? [g.width, g.height]
      : snapshot.kind === "transou"
        ? [4000, 2400]
        : [1200, 720];
    check(
      scene.width === width &&
        scene.height === height &&
        JSON.stringify(snapshot.site.boundary) === JSON.stringify(scene.boundary),
    );
    frame = await digest(
      JSON.stringify([snapshot.kind, width, height, g?.crs, g?.referenceFrame, g?.extent, g?.samples]),
    );
    check(
      !previous || previous.frame === frame,
      409,
      "This is a different survey. Save it as a new property.",
    );
  }
  // Check both stored representations before replacing them. A damaged survey
  // requires recovery, never an automatic overwrite from another client's copy.
  if (previous && snapshot && scene) {
    const saved = await readPayload(db, user.id, previous, "snapshot");
    // Older editors strip optional fields they cannot display. Never merge a
    // prior citation into another capture or silently replace it with a gap.
    if ("kind" in saved) {
      const citation = saved.evidence?.gridmet;
      const protect = citation && permitsSummary(citation.route);
      check(
        (!protect || snapshot.evidence?.gridmet) &&
          (saved.grid?.imageryCoverage == null || snapshot.grid?.imageryCoverage != null) &&
          (!saved.grid?.imageryContributions?.length || snapshot.grid?.imageryContributions?.length) &&
          (saved.grid?.source?.accuracy == null || snapshot.grid?.source?.accuracy != null) &&
          (!saved.grid?.source?.fallbackNote || saved.grid.source.fallbackNote === snapshot.grid?.source?.fallbackNote),
        409,
        "This save would remove source information. Save a copy or reload the planner and reopen the property.",
      );
    }
    await readPayload(db, user.id, previous, "scene");
  }
  const pair = snapshot && scene
    ? await encodePayloads(db, id, (previous?.revision ?? 0) + 1, nonce, snapshot, scene)
    : undefined;
  const files = attachmentGuard(drafts?.annotations ?? [], user);
  const batch = [
    previous
      ? db
          .prepare(
            `UPDATE projects SET name=?,notes=?,updated=?,nonce=?,revision=revision+1
      ${pair ? ",payload_revision=revision+1,payload_manifest=?" : ""}
      WHERE id=? AND revision=? AND ${writable}`,
          )
          .bind(name, notes, updated, nonce, ...(pair ? [pair.manifest] : []), id, revision, id, user.id)
      : db
          .prepare(
            `INSERT INTO projects(id,owner,name,notes,updated,nonce,frame,width,height,payload_revision,payload_manifest)
      SELECT ?,?,?,?,?,?,?,?,?,1,? WHERE (SELECT count(*) FROM projects WHERE owner=?)<12 AND ${files.sql}`,
          )
          .bind(
            id,
            user.id,
            name,
            notes,
            updated,
            nonce,
            frame,
            scene!.width,
            scene!.height,
            pair!.manifest,
            user.id,
            ...files.args,
          ),
  ];
  if (pair) batch.push(...pair.writes);
  if (drafts && scene) batch.push(...draftInserts(db, drafts, scene, id, user.id, nonce, updated));
  batch.push(db.prepare(`SELECT ${summary} ${accessible} AND p.id=? AND p.nonce=?`).bind(user.id, id, nonce));
  const result = await db.batch(batch);
  const project = result.at(-1)?.results[0];
  check(project || !files.args.length, 409, "Check the 12-property limit and reselect any expired files.");
  check(
    project,
    previous ? 409 : 422,
    previous ? stale : "This account already owns 12 properties. Remove a project before creating another.",
  );
  return reply({ project }, previous ? 200 : 201);
}

async function members(req: Request, db: DB, user: Session, row: Row, target?: string) {
  const { id } = row;
  check(user.kind === "web" && row.role === "owner", 403, "Only the owner can manage access.");
  if (req.method === "GET" && !target) {
    const list = await db
      .prepare(
        `SELECT p.id,handle,name,role FROM profiles p JOIN access a ON p.id=a.person WHERE project=? AND ${owned} ORDER BY role='owner' DESC,name`,
      )
      .bind(id, id, user.id)
      .all();
    return reply({ members: list.results });
  }
  if (req.method === "PUT" && !target) {
    const { handle, role } = parse(
      z.strictObject({
        handle: z.string().regex(handlePattern),
        role: z.enum(["viewer", "editor"]),
      }),
      await read(req),
    );
    const res = await db
      .prepare(
        `INSERT INTO members(project,person,role)
      SELECT ?,id,? FROM profiles WHERE handle=? AND id!=? AND ${owned}
        AND ((SELECT COUNT(*) FROM members WHERE project=?)<24 OR EXISTS(SELECT 1 FROM members WHERE project=? AND person=profiles.id))
      ON CONFLICT(project,person) DO UPDATE SET role=excluded.role`,
      )
      .bind(id, role, handle, user.id, id, user.id, id, id)
      .run();
    check(
      res.meta.changes,
      422,
      "Check the Landform handle. Invite another registered user, up to 24 members.",
    );
  } else {
    check(req.method === "DELETE" && target && idPattern.test(target), 404, missing);
    await db
      .prepare(`DELETE FROM members WHERE project=? AND person=? AND ${owned}`)
      .bind(id, target, id, user.id)
      .run();
  }
  return reply({ ok: true });
}

async function room(req: Request, db: DB, user: Session, row: Row) {
  const { id } = row,
    now = Date.now();
  if (req.method === "DELETE") {
    await db.prepare("DELETE FROM presence WHERE project=? AND session=?").bind(id, user.digest).run();
    return reply({ ok: true });
  }
  check(["GET", "POST"].includes(req.method), 405);
  const statements = [];
  if (req.method === "POST") {
    const { point } = parse(z.strictObject({ point: pointSchema.optional() }), await read(req, 1024));
    check(!point || inFrame(row, point));
    statements.push(
      db.prepare("DELETE FROM presence WHERE expires<=?").bind(now),
      db
        .prepare(
          `INSERT INTO presence SELECT ?,?,?,?,? WHERE ${allowed}
      ON CONFLICT(project,session) DO UPDATE SET point=excluded.point,expires=excluded.expires`,
        )
        .bind(id, user.id, user.digest, point ? JSON.stringify(point) : null, now + 35000, id, user.id),
    );
  }
  // Compare inside the authorized batch, never against the earlier route
  // lookup. LIMIT 0 skips both collections even for a presence heartbeat.
  const since = new URL(req.url).searchParams.get("since");
  const version = "p.id || ':' || p.room_version";
  const limit = `LIMIT CASE WHEN (SELECT ${version} FROM projects p WHERE p.id=?)=? THEN 0 ELSE -1 END`;
  statements.push(
    db.prepare(`SELECT role,revision,${version} roomVersion ${accessible} AND p.id=?`).bind(user.id, id),
    db
      .prepare(
        `SELECT t.id,t.name,t.version,p.name author,t.author authorId FROM project_layers t
      JOIN profiles p ON p.id=t.author WHERE t.project=? AND ${allowed} ORDER BY created,t.id ${limit}`,
      )
      .bind(id, id, user.id, id, since),
    db
      .prepare(
        `SELECT t.id,label,t.color,points,t.layer_id layerId,t.note,t.media,t.version,p.name author,t.author authorId FROM annotations t
      JOIN profiles p ON p.id=t.author WHERE t.project=? AND ${allowed} ORDER BY created,t.id ${limit}`,
      )
      .bind(id, id, user.id, id, since),
    db
      .prepare(
        `SELECT p.id,p.name,p.color,t.point FROM presence t JOIN profiles p ON t.person=p.id
      WHERE t.project=? AND t.expires>? AND ${allowed} ORDER BY expires DESC LIMIT 64`,
      )
      .bind(id, now, id, user.id),
  );
  const [access, layers, marks, participants] = (await db.batch<Record<string, unknown>>(statements)).slice(
    -4,
  );
  const current = access.results[0] as Required<Pick<RoomResponse, "revision" | "role" | "roomVersion">> | undefined;
  check(current, 404, missing);
  const people = new Map<string, Participant>();
  for (const p of participants.results) {
    const { id, name, color, point } = p as Record<string, string>;
    if (!people.has(id))
      people.set(id, {
        id,
        name,
        color,
        point: point ? JSON.parse(point) : undefined,
      });
  }
  const state = { ...current, participants: [...people.values()] };
  if (current.roomVersion === since) return reply({ ...state, unchanged: true } satisfies RoomResponse);
  return reply({
    ...state,
    layers: layers.results as unknown as ProjectLayer[],
    annotations: marks.results.map(
      (m) =>
        ({
          ...m,
          layerId: m.layerId ?? undefined,
          note: m.note ?? undefined,
          media: m.media ? JSON.parse(String(m.media)) : undefined,
          points: JSON.parse(String(m.points)),
        }) as Annotation,
    ),
  } satisfies RoomResponse);
}

export async function projects(req: Request, db: DB, user: Session, parts: string[]) {
  const [root, id, sub, target] = parts;
  check(root === "projects" && parts.length <= 4 && !parts.includes(""), 404, missing);
  if (!id) {
    if (req.method === "POST") return save(req, db, user);
    check(req.method === "GET", 405);
    const list = await db
      .prepare(`SELECT ${summary} ${accessible} ORDER BY updated DESC`)
      .bind(user.id)
      .all();
    return reply({ projects: list.results });
  }
  check(idPattern.test(id), 404, missing);
  const row = await db
    .prepare(`SELECT ${summary},width,height,frame,notes ${accessible} AND p.id=?`)
    .bind(user.id, id)
    .first<Row>();
  check(row, 404, missing);
  if (sub === "members") return members(req, db, user, row, target);
  if (sub === "layers") return editLayer(req, db, user, row, target);
  if (sub === "annotations") return editMark(req, db, user, row, target);
  check(!target, 404, missing);
  if (sub === "room") return room(req, db, user, row);
  check(!sub || sub === "scene", 404, missing);
  check(user.kind === "web" || sub === "scene", 403, "Open the full project in your browser.");
  if (!sub && req.method === "PUT") return save(req, db, user, row);
  if (!sub && req.method === "DELETE") {
    check(row.role === "owner", 403, "Only the owner can delete this project.");
    const data = parse(z.strictObject({ revision }), await read(req));
    const removed = await db
      .prepare("DELETE FROM projects WHERE id=? AND owner=? AND revision=?")
      .bind(id, user.id, data.revision)
      .run();
    check(removed.meta.changes, 409, stale);
    return reply({ ok: true });
  }
  check(req.method === "GET", 405);
  const payload = await readPayload(db, user.id, row, sub ? "scene" : "snapshot");
  // Verify the complete saved bytes first. Only this response is projected
  // to the original strict v1 shape for clients without the evidence reader.
  if (!sub && "kind" in payload && req.headers.get("X-Landform-Evidence") !== "1") {
    delete payload.evidence;
    delete payload.grid?.imageryCoverage;
    delete payload.grid?.imageryContributions;
    delete payload.grid?.source?.accuracy;
    delete payload.grid?.source?.fallbackNote;
  }
  const { name, revision: version, role, updatedAt, notes } = row;
  return reply(
    sub
      ? payload
      : {
          project: { id, name, revision: version, role, updatedAt },
          notes,
          snapshot: payload,
        },
  );
}
