import {
  annotationSchema,
  annotationUpdateSchema,
  layerUpdateSchema,
  projectLayerSchema,
  versionedDeleteSchema,
  type ProjectDraft,
} from "../../shared/schema.ts";
import {
  MAX_PROJECT_LAYERS,
  MAX_PROJECT_MARKS,
  type Point,
  type ProjectLayer,
  type ProjectSummary,
} from "../../shared/project.ts";
import { check, idPattern, parse, read, reply, type Bindings, type Session } from "./http.ts";
import { attachmentGuard } from "./project-media.ts";

type DB = Bindings["DB"];
type Frame = { width: number; height: number };

export function inFrame({ width, height }: Frame, [x, y]: Point) {
  return x >= 0 && y >= 0 && x <= width + 0.001 && y <= height + 0.001;
}

// A new property can include explicitly selected local drawings. The schema
// checks all IDs and layer references before any inserts. Fence each statement
// with the same unique nonce as the survey so a lost save cannot leave marks.
export function draftInserts(
  db: DB,
  drafts: ProjectDraft,
  frame: Frame,
  project: string,
  owner: string,
  nonce: string,
  created: number,
) {
  const { layers, annotations } = drafts;
  check(
    annotations.every((m) => m.points.every((p) => inFrame(frame, p))),
    400,
    "Check the drawing bounds.",
  );
  const source = `FROM projects p, json_each(?) d WHERE p.id=? AND p.owner=? AND p.nonce=? AND p.revision=1`;
  const statements = [];
  if (layers.length) {
    statements.push(
      db
        .prepare(
          `INSERT INTO project_layers(project,id,author,name,created)
         SELECT p.id, json_extract(d.value,'$.id'), p.owner, json_extract(d.value,'$.name'), ? + d.key
         ${source}`,
        )
        .bind(created - layers.length, JSON.stringify(layers), project, owner, nonce),
    );
  }
  // Each mark has at most 256 triples and 3 short URLs. Grouping 16 complete
  // rows bounds the text parameter while avoiding a write request per mark.
  for (let start = 0; start < annotations.length; start += 16) {
    const chunk = JSON.stringify(annotations.slice(start, start + 16));
    statements.push(
      db
        .prepare(
          `INSERT INTO annotations(project,id,author,label,color,points,layer_id,note,media,created)
         SELECT p.id, json_extract(d.value,'$.id'), p.owner, json_extract(d.value,'$.label'),
           json_extract(d.value,'$.color'), json_extract(d.value,'$.points'), json_extract(d.value,'$.layerId'),
           json_extract(d.value,'$.note'), json_extract(d.value,'$.media'), ? + d.key
         ${source}`,
        )
        .bind(created - annotations.length + start, chunk, project, owner, nonce),
    );
  }
  return statements;
}

const ownerAtRevision = "EXISTS(SELECT 1 FROM projects WHERE id=? AND revision=? AND owner=?)";
const layerConflict = `Check the map version, layer name and access. Each property allows ${MAX_PROJECT_LAYERS} named layers.`;

export async function editLayer(req: Request, db: DB, user: Session, row: ProjectSummary, target?: string) {
  check(
    user.kind === "web" && row.role === "owner",
    403,
    "Only the owner can manage layers from the planner.",
  );
  const project = row.id;
  check(!target || idPattern.test(target));
  const owner = [project, row.revision, user.id];
  if (req.method === "DELETE" && target) {
    const { revision, version } = parse(versionedDeleteSchema, await read(req, 1024));
    check(revision === row.revision, 409, layerConflict);
    const result = await db
      .prepare(
        `DELETE FROM project_layers WHERE project=? AND id=? AND version=? AND ${ownerAtRevision}
         AND NOT EXISTS(SELECT 1 FROM annotations WHERE project=? AND layer_id=?)`,
      )
      .bind(project, target, version, ...owner, project, target)
      .run();
    check(
      result.meta.changes,
      409,
      "Only an empty, current layer can be removed. Refresh and check its marks.",
    );
    return reply({ ok: true });
  }
  check(target ? req.method === "PUT" : req.method === "POST", 405);
  const data = await read(req, 1024);
  const { name, revision, version } = target
    ? parse(layerUpdateSchema, data)
    : { ...parse(projectLayerSchema, data), version: 0 };
  check(revision === row.revision, 409, layerConflict);
  const id = target ?? crypto.randomUUID();
  const result = target
    ? await db
        .prepare(
          `UPDATE OR IGNORE project_layers SET name=?,version=version+1
         WHERE project=? AND id=? AND version=? AND ${ownerAtRevision}`,
        )
        .bind(name, project, id, version, ...owner)
        .run()
    : await db
        .prepare(
          `INSERT OR IGNORE INTO project_layers(project,id,author,name,created)
         SELECT ?,?,?,?,? WHERE ${ownerAtRevision}
         AND (SELECT count(*) FROM project_layers WHERE project=?)<?`,
        )
        .bind(project, id, user.id, name, Date.now(), ...owner, project, MAX_PROJECT_LAYERS)
        .run();
  check(result.meta.changes, 409, layerConflict);
  const layer: ProjectLayer = {
    id,
    name,
    version: version + 1,
    author: user.name,
    authorId: user.id,
  };
  return reply({ layer }, target ? 200 : 201);
}

// Resolve the destination inside the write, including after a concurrent removal.
// A NULL layer is always the property's built-in General layer.
const validLayer = "(? IS NULL OR EXISTS(SELECT 1 FROM project_layers WHERE project=? AND id=?))";
const current = `SELECT 1 FROM projects p JOIN access a ON p.id=a.project
  WHERE p.id=? AND p.revision=? AND a.person=?`;
const writable = `EXISTS(${current} AND a.role IN ('owner','editor'))`;
const canEdit = `EXISTS(${current} AND (a.role='owner' OR (a.role='editor' AND a.person=annotations.author)))`;
const markConflict = "Refresh the project. Its revision, mark, destination layer or access changed.";

export async function editMark(
  req: Request,
  db: DB,
  user: Session,
  row: ProjectSummary & Frame,
  target?: string,
) {
  const project = row.id;
  check(row.role !== "viewer", 403, "Only editors can change annotations.");
  check(!target || idPattern.test(target.toLowerCase()));
  check(target ? req.method === "PUT" || req.method === "DELETE" : req.method === "POST", 405);
  const data = await read(req);
  const access = [project, row.revision, user.id];

  if (target && row.role === "editor") {
    const existing = await db
      .prepare(`SELECT author FROM annotations WHERE project=? AND id=? AND ${writable}`)
      .bind(project, target, ...access)
      .first<{ author: string }>();
    // A concurrent deletion is a conflict. The headset treats 403 as lost access.
    check(existing, 409, markConflict);
    check(existing.author === user.id, 403, "Only the creator or owner can change this annotation.");
  }
  if (req.method === "DELETE") {
    // Original clients sent an empty body. Permit that only for an untouched,
    // plain mark on its original map. Never infer the latest version.
    const legacy = data && typeof data === "object" && !Array.isArray(data) && !Object.keys(data).length;
    const { revision, version } = legacy ? { revision: 1, version: 1 } : parse(versionedDeleteSchema, data);
    check(revision === row.revision, 409, markConflict);
    const result = await db
      .prepare(
        `DELETE FROM annotations WHERE project=? AND id=? AND version=? AND ${canEdit}
       ${legacy ? "AND layer_id IS NULL AND note IS NULL AND media IS NULL" : ""}`,
      )
      .bind(project, target, version, ...access)
      .run();
    check(result.meta.changes, 409, markConflict);
    return reply({ ok: true });
  }

  const mark = target
    ? parse(annotationUpdateSchema, data)
    : { ...parse(annotationSchema, data), version: 0 };
  check(!target || target === mark.id);
  check(mark.revision === row.revision, 409, markConflict);
  check(
    mark.points.every((p) => inFrame(row, p)),
    400,
    "Place points inside the survey.",
  );
  const layer = mark.layerId ?? null;
  const destination = [layer, project, layer];
  const files = attachmentGuard([mark], user, project, row.revision, mark.id);
  const conflict =
    markConflict + (files.args.length ? " Check the 96 MiB limit and reselect any expired files." : "");
  const values = [
    mark.label,
    mark.color,
    JSON.stringify(mark.points),
    layer,
    mark.note ?? null,
    mark.media ? JSON.stringify(mark.media) : null,
  ];
  if (target) {
    const result = await db
      .prepare(
        `UPDATE annotations SET label=?,color=?,points=?,layer_id=?,note=?,media=?,version=version+1
       WHERE project=? AND id=? AND version=? AND ${canEdit} AND ${validLayer} AND ${files.sql}`,
      )
      .bind(...values, project, mark.id, mark.version, ...access, ...destination, ...files.args)
      .run();
    check(result.meta.changes, 409, conflict);
  } else {
    const identity = [project, mark.id, user.id];
    const [, stored] = await db.batch([
      db
        .prepare(
          `INSERT OR IGNORE INTO annotations(project,id,author,label,color,points,layer_id,note,media,created)
         SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${writable} AND ${validLayer}
         AND NOT EXISTS(SELECT 1 FROM retired_annotations WHERE project=? AND id=?)
         AND (SELECT count(*) FROM annotations WHERE project=?)<? AND ${files.sql}`,
        )
        .bind(
          ...identity,
          ...values,
          Date.now(),
          ...access,
          ...destination,
          project,
          mark.id,
          project,
          MAX_PROJECT_MARKS,
          ...files.args,
        ),
      db
        .prepare(
          `SELECT 1 FROM annotations WHERE project=? AND id=? AND author=? AND label=? AND color=? AND points=?
         AND layer_id IS ? AND note IS ? AND media IS ? AND version=1 AND ${writable}`,
        )
        .bind(...identity, ...values, ...access),
    ]);
    check(stored.results.length, 409, conflict + ` Each property allows ${MAX_PROJECT_MARKS} marks.`);
  }
  return reply({ ok: true });
}
