import type { Crypto, FixedLengthStream as LengthStream } from "@cloudflare/workers-types";
import { z } from "zod";
import {
  filesIn,
  matchesMedia,
  mediaKind,
  MEDIA_MAX_FILE,
  MEDIA_MAX_ITEMS,
  MEDIA_MAX_TOTAL,
} from "../../shared/mark-media.ts";
import { MAX_PROJECT_MARKS } from "../../shared/project.ts";
import { check, headers, idPattern, reply, type Bindings, type Session } from "./http.ts";

declare const crypto: Crypto;
declare const FixedLengthStream: typeof LengthStream;
const stagingLifetime = 24 * 60 * 60 * 1000;
const unavailable = "This file is unavailable.";
const conflict = "Check your access and property revision. Remove and reselect any expired files.";

// This predicate runs in the mark write, or in the first statement of a new
// property's nonce-fenced batch. File IDs are unique across the validated input.
// Triggers transfer the files only if those writes actually commit.
export function attachmentGuard(
  annotations: Parameters<typeof filesIn>[0],
  user: Session,
  project: string | null = null,
  revision: number | null = null,
  mark: string | null = null,
) {
  const files = filesIn(annotations);
  if (!files.length) return { sql: "1", args: [] };
  return {
    sql: `(SELECT count(*) FROM json_each(?) f JOIN project_media m ON m.id=json_extract(f.value,'$.fileId')
        WHERE m.mime=json_extract(f.value,'$.mime') AND m.bytes=json_extract(f.value,'$.bytes')
        AND m.digest IS NOT NULL AND (
          (m.mark IS NULL AND m.uploader=? AND m.project IS ? AND m.revision IS ? AND m.expires>?)
          OR (m.project=? AND m.mark=?)))=?
      AND (SELECT coalesce(sum(bytes),0) FROM project_media
           WHERE project=? AND mark IS NOT NULL AND mark<>?) + ? <= ?`,
    args: [
      JSON.stringify(files),
      user.kind === "web" ? user.id : null,
      project,
      revision,
      Date.now(),
      project,
      mark,
      files.length,
      project,
      mark,
      files.reduce((sum, file) => sum + file.bytes, 0),
      MEDIA_MAX_TOTAL,
    ],
  };
}

// A File/Blob POST has a known length. Validate the container before writing
// any bytes and stream once with backpressure for both hashing and private R2.
// A retry hashes the body again but never overwrites the stored object.
async function receive(
  body: ReadableStream<Uint8Array>,
  mime: string,
  size: number,
  bucket: NonNullable<Bindings["MEDIA"]>,
  key?: string,
) {
  const reader = body.getReader();
  const prefix = new Uint8Array(Math.min(64, size));
  const chunks: Uint8Array[] = [];
  let read = 0;
  while (read < prefix.length) {
    const { done, value } = await reader.read();
    check(!done && read + value.length <= size);
    chunks.push(value);
    prefix.set(value.subarray(0, prefix.length - read), read);
    read += value.length;
  }
  check(matchesMedia(mime, prefix), 415, "The file contents do not match the media type.");
  const digest = new crypto.DigestStream("SHA-256");
  const hash = digest.getWriter();
  const stream = key ? new FixedLengthStream(size) : undefined;
  const out = stream?.writable.getWriter();
  async function write(chunk: Uint8Array) {
    await hash.write(chunk);
    await out?.write(chunk);
  }
  async function pump() {
    try {
      for (const chunk of chunks) await write(chunk);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        read += value.length;
        check(read <= size, 413);
        await write(value);
      }
      check(read === size);
      await hash.close();
      await out?.close();
    } catch (e) {
      await Promise.allSettled([hash.abort(e), out?.abort(e), reader.cancel(e)]);
      throw e;
    }
  }
  const [sum, , stored] = await Promise.all([
    digest.digest,
    pump(),
    key && stream && bucket.put(key, stream.readable),
  ]);
  check(!key || (stored && stored.size === size), 503, "Upload interrupted. Please retry.");
  return btoa(String.fromCharCode(...new Uint8Array(sum)));
}

const writable = `EXISTS(SELECT 1 FROM projects p JOIN access a ON a.project=p.id
   WHERE p.id=? AND p.revision=? AND a.person=? AND a.role IN ('owner','editor'))`;
const capacity = `(SELECT count(*)<? AND coalesce(sum(bytes),0)+?<=?
   FROM project_media WHERE uploader=? AND mark IS NULL AND expires>?)`;

export async function stageMedia(req: Request, env: Bindings, user: Session, id: string) {
  check(user.kind === "web", 403, "Upload files from the planner.");
  check(idPattern.test(id) && z.uuid().safeParse(id).success);
  const mime = req.headers.get("Content-Type") || "";
  check(mediaKind(mime) && !req.headers.has("Content-Encoding"), 415, "Choose a supported image or video.");
  const size = Number(req.headers.get("Content-Length"));
  check(req.body && Number.isSafeInteger(size) && size > 0, 411, "Choose a file with a known size.");
  check(size <= MEDIA_MAX_FILE, 413, "Choose a file up to 24 MiB.");
  const project = req.headers.get("X-Project-Id");
  const version = req.headers.get("X-Project-Revision");
  const revision = version === null ? null : Number(version);
  check(
    (project === null && version === null) ||
      (project &&
        idPattern.test(project) &&
        version &&
        /^[1-9]\d*$/.test(version) &&
        Number.isSafeInteger(revision)),
  );
  const { DB: db, MEDIA: bucket } = env;
  check(bucket, 503, "Private file storage is unavailable.");
  if (project) {
    const access = await db
      .prepare(
        `SELECT role,revision FROM projects p JOIN access a ON a.project=p.id
        WHERE p.id=? AND a.person=?`,
      )
      .bind(project, user.id)
      .first<{ role: string; revision: number }>();
    check(access, 404, unavailable);
    check(access.role !== "viewer", 403, "Only editors can add files.");
    check(access.revision === revision, 409, conflict);
  }
  const scope = project ? writable : "1";
  const args = project ? [project, revision, user.id] : [];
  const key = crypto.randomUUID(),
    now = Date.now();
  const budget = [MAX_PROJECT_MARKS * MEDIA_MAX_ITEMS, size, MEDIA_MAX_TOTAL, user.id, now];
  // Reserve capacity before sending bytes to R2. Concurrent uploads count
  // toward the same pending budget, including ones still in flight.
  const reservation = await db
    .prepare(
      `INSERT OR IGNORE INTO project_media(id,object_key,uploader,mime,bytes,project,revision,expires)
     SELECT ?,?,?,?,?,?,?,? WHERE ${scope}
     AND NOT EXISTS(SELECT 1 FROM retired_media WHERE project=? AND id=?)
     AND ${capacity}`,
    )
    .bind(
      id,
      key,
      user.id,
      mime,
      size,
      project,
      revision,
      now + stagingLifetime,
      ...args,
      project,
      id,
      ...budget,
    )
    .run();
  if (!reservation.meta.changes) {
    const stored = await db
      .prepare(
        `SELECT digest FROM project_media WHERE id=? AND uploader=? AND mime=? AND bytes=?
       AND project IS ? AND revision IS ? AND (mark IS NOT NULL OR expires>?) AND ${scope}`,
      )
      .bind(id, user.id, mime, size, project, revision, now, ...args)
      .first<{ digest: string | null }>();
    if (!stored) {
      const limit = await db
        .prepare(`SELECT ${capacity} AS available`)
        .bind(...budget)
        .first<{ available: number }>();
      check(
        limit?.available,
        413,
        "The account has reached its pending file limit. Save the files or wait for expiry.",
      );
    }
    check(stored?.digest && stored.digest === (await receive(req.body, mime, size, bucket)), 409, conflict);
    return reply({ ok: true });
  }
  try {
    const digest = await receive(req.body, mime, size, bucket, key);
    const committed = await db
      .prepare(
        `UPDATE project_media SET digest=? WHERE id=? AND object_key=? AND uploader=?
       AND expires>? AND digest IS NULL AND ${scope}
       AND EXISTS(SELECT 1 FROM sessions WHERE digest=? AND expires>?)`,
      )
      .bind(digest, id, key, user.id, Date.now(), ...args, user.digest, Date.now())
      .run();
    check(committed.meta.changes, 409, conflict);
    return reply({ ok: true });
  } catch (error) {
    // A property may have disappeared while the upload was in flight. Queue
    // cleanup even then, without disturbing a successful but unacknowledged write.
    await db.batch([
      db.prepare("DELETE FROM project_media WHERE object_key=? AND digest IS NULL").bind(key),
      db
        .prepare(
          `INSERT OR IGNORE INTO media_cleanup(object_key)
          SELECT ? WHERE NOT EXISTS(SELECT 1 FROM project_media WHERE object_key=?)`,
        )
        .bind(key, key),
    ]);
    throw error;
  }
}

function byteRange(range: string, size: number) {
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (!parts || (!parts[1] && !parts[2])) return;
  const offset = parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]));
  const last = parts[1] && parts[2] ? Math.min(size - 1, Number(parts[2])) : size - 1;
  if (offset <= last) return { offset, length: last - offset + 1 };
  return undefined;
}

export async function getMedia(req: Request, env: Bindings, user: Session, project: string, id: string) {
  check(idPattern.test(project) && idPattern.test(id), 404, unavailable);
  const file = await env.DB.prepare(
    `SELECT object_key,mime,bytes FROM project_media m JOIN access a ON a.project=m.project
     WHERE m.id=? AND m.project=? AND m.mark IS NOT NULL AND a.person=?`,
  )
    .bind(id, project, user.id)
    .first<{ object_key: string; mime: string; bytes: number }>();
  check(file, 404, unavailable);
  check(env.MEDIA, 503, "Private file storage is unavailable.");
  const h = new Headers({
    ...headers,
    "Accept-Ranges": "bytes",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  const requested = req.headers.get("Range");
  const range = requested === null ? undefined : byteRange(requested, file.bytes);
  if (requested !== null && !range) {
    h.set("Content-Range", `bytes */${file.bytes}`);
    return new Response(null, { status: 416, headers: h });
  }
  const object = await env.MEDIA.get(file.object_key, range ? { range } : {});
  check(object && object.size === file.bytes, 404, unavailable);
  if (range) h.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${file.bytes}`);
  h.set("Content-Type", file.mime);
  h.set("Content-Length", String(range?.length ?? file.bytes));
  const body = object.body;
  check(body instanceof ReadableStream, 503, unavailable);
  return new Response(body, { status: range ? 206 : 200, headers: h });
}

export async function cleanupMedia(env: Bindings, now: number) {
  if (!env.MEDIA) return;
  const [, queue] = await env.DB.batch<{ object_key: string }>([
    env.DB.prepare(
      `DELETE FROM project_media WHERE id IN
       (SELECT id FROM project_media WHERE expires<=? ORDER BY expires LIMIT 500)`,
    ).bind(now),
    env.DB.prepare("SELECT object_key FROM media_cleanup LIMIT 500"),
  ]);
  const keys = queue.results.map((row) => row.object_key);
  if (!keys.length) return;
  await env.MEDIA.delete(keys);
  await env.DB.prepare("DELETE FROM media_cleanup WHERE object_key IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(keys))
    .run();
}
