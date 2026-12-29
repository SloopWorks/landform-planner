import { z } from "zod";
import { sceneSchema, snapshotSchema, revision, type Snapshot } from "../../shared/schema.ts";
import type { Scene } from "../../shared/project.ts";
import type { Bindings } from "./http.ts";
import { base64, check, Problem } from "./http.ts";

type DB = Bindings["DB"];
type Kind = "snapshot" | "scene";
type Part = {
  part: number | null;
  body: string | null;
  payload_revision: number;
  payload_manifest: string | null;
};

const chunkSize = 480000;
export const saveLimit = 16 * 1024 * 1024;
const limits = { snapshot: saveLimit, scene: 6 * 1024 * 1024 };
// The writer can leave one code unit unused at a surrogate-pair boundary.
const maxParts = (kind: Kind) => Math.ceil(limits[kind] / (chunkSize - 1));
const entry = (kind: Kind) =>
  z.strictObject({
    parts: z.int().positive().max(maxParts(kind)),
    bytes: z.int().positive().max(limits[kind]),
    digest: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  });
const manifest = z.strictObject({
  version: z.literal(1),
  revision,
  snapshot: entry("snapshot"),
  scene: entry("scene"),
});

async function fingerprint(id: string, generation: number, kind: Kind, json: string) {
  // Keep digests internal and specific to a property, generation and representation.
  const prefix = id + ":" + generation + ":" + kind + "\n";
  const bytes = new TextEncoder().encode(prefix + json);
  return {
    bytes: bytes.length - prefix.length, // UUID, integer and kind are ASCII.
    digest: base64(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))),
  };
}

export async function encodePayloads(
  db: DB,
  id: string,
  generation: number,
  nonce: string,
  snapshot: Snapshot,
  scene: Scene,
) {
  // In the caller's transaction every write is conditional on the same winning nonce.
  const writes = [
    db
      .prepare(
        "DELETE FROM payloads WHERE project=? AND EXISTS(SELECT 1 FROM projects WHERE id=? AND nonce=?)",
      )
      .bind(id, id, nonce),
  ];
  async function encode(kind: Kind, value: Snapshot | Scene) {
    const json = JSON.stringify(value);
    const hash = await fingerprint(id, generation, kind, json);
    check(
      hash.bytes <= limits[kind],
      413,
      kind === "scene"
        ? "The headset scene is too large. Reduce layer detail."
        : "The study is too large. Try a smaller boundary.",
    );
    let parts = 0;
    for (let start = 0; start < json.length; parts++) {
      let end = Math.min(json.length, start + chunkSize);
      if (/[\uD800-\uDBFF]/.test(json.charAt(end - 1))) end--;
      writes.push(
        db
          .prepare("INSERT INTO payloads SELECT id,?,?,? FROM projects WHERE id=? AND nonce=?")
          .bind(kind, parts, json.slice(start, end), id, nonce),
      );
      start = end;
    }
    return { parts, ...hash };
  }
  const summary = {
    version: 1,
    revision: generation,
    snapshot: await encode("snapshot", snapshot),
    scene: await encode("scene", scene),
  };
  return { writes, manifest: JSON.stringify(summary) };
}

function parseJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function decode(id: string, current: number, kind: Kind, chunks: Part[]) {
  const { payload_revision: generation, payload_manifest: raw } = chunks[0];
  if (
    chunks.length > maxParts(kind) ||
    chunks.some(({ part, body }, i) => part !== i || !body || body.length > chunkSize)
  )
    return;
  const json = chunks.map((chunk) => chunk.body).join("");
  if (generation !== 0 || raw !== null) {
    if (!raw || raw.length > 512) return;
    const result = manifest.safeParse(parseJson(raw));
    if (!result.success || result.data.revision !== generation || generation > current) return;
    const expected = result.data[kind];
    if (chunks.length !== expected.parts) return;
    const hash = await fingerprint(id, generation, kind, json);
    if (hash.bytes !== expected.bytes || hash.digest !== expected.digest) return;
  }
  const schema = kind === "scene" ? sceneSchema : snapshotSchema;
  const result = schema.safeParse(parseJson(json));
  return result.success ? result.data : undefined;
}

export async function readPayload(
  db: DB,
  person: string,
  { id, revision }: { id: string; revision: number },
  kind: Kind,
) {
  // Recheck access and revision on both attempts. The left join distinguishes
  // a missing payload from a no-longer-readable project. Bound even damaged data.
  const query = db
    .prepare(
      `WITH chunks AS (
    SELECT t.part,t.body,p.payload_revision,p.payload_manifest FROM projects p
    JOIN access a ON a.project=p.id
    LEFT JOIN payloads t ON t.project=p.id AND t.kind=?
    WHERE p.id=? AND p.revision=? AND a.person=? ORDER BY t.part LIMIT ?
  )
  SELECT part,payload_revision,payload_manifest,
    CASE WHEN SUM(length(CAST(body AS BLOB))) OVER ()<=? THEN body END AS body
    FROM chunks ORDER BY part`,
    )
    .bind(kind, id, revision, person, maxParts(kind) + 1, limits[kind]);
  for (let attempt = 0; attempt < 2; attempt++) {
    const { results } = await query.all<Part>();
    check(results.length, 409, "A newer version exists or access changed. Reopen the project.");
    const payload = await decode(id, revision, kind, results);
    if (payload) return payload;
  }
  throw new Problem(
    503,
    "The saved study could not be verified. Restore a matching copy or reimport the survey as a new property.",
  );
}
