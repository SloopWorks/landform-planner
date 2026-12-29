import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";
import { emptyEdits } from "../landscape/model.ts";
import { digest } from "../worker/platform/http.ts";
import { projects } from "../worker/platform/projects.ts";

// A stored v1 pair with no manifest and no optional evidence fields.
const name = "Example field";
const boundary = [
  [0, 0],
  [1200, 0],
  [1200, 720],
  [0, 720],
];
const snapshot = {
  schemaVersion: 1,
  kind: "sample",
  site: { name, location: "", boundary },
  edits: emptyEdits(),
  settings: {
    bearing: 0,
    spacing: 90,
    grade: 0,
    guideSpacing: 25,
    guideCount: 2,
    maxCandidates: 4,
  },
  layers: {},
  surface: "relief",
  interval: 10,
  terrain: true,
  exaggeration: 1,
  line: {
    mode: "plan",
    grade: 0,
    gradePreference: 0,
    bearing: 0,
    start: null,
    destination: null,
    lineType: "level",
    direction: "both",
  },
};
const scene = {
  schemaVersion: 1,
  name,
  width: 1200,
  height: 720,
  cols: 2,
  rows: 2,
  elevations: [0, 1, 3, 2],
  boundary,
  defaultLayers: [],
  layers: [],
};

test("D1 pauses legacy saves through 0007 while room edits and the project upgrade stay independent", async (t) => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      script: "export default { fetch() { throw Error('Unexpected request'); } }",
      modules: true,
      d1Databases: ["DB"],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  const batch = (...sql) => db.batch(sql.map((s) => db.prepare(s)));
  const migrate = async (file) =>
    batch(...unstable_splitSqlQuery(await readFile("migrations/" + file, "utf8")));
  const upgrade = "0007_payload_integrity.sql";
  for (const file of (await readdir("migrations")).filter((f) => f.endsWith(".sql") && f < upgrade).sort()) {
    await migrate(file);
  }
  const id = crypto.randomUUID();
  const frame = await digest(JSON.stringify(["sample", 1200, 720, null, null, null, null]));
  const insert = db.prepare(
    "INSERT INTO projects(id,owner,name,notes,revision,updated,nonce,width,height,frame) VALUES(?,'owner',?,'',3,0,'old',1200,720,?)",
  );
  const chunk = db.prepare("INSERT INTO payloads VALUES(?,?,0,?)");
  await db.batch([
    db.prepare("INSERT INTO profiles(id,github_id,handle,name) VALUES('owner','1','river','River')"),
    insert.bind(id, name, frame),
    chunk.bind(id, "snapshot", JSON.stringify(snapshot)),
    chunk.bind(id, "scene", JSON.stringify(scene)),
  ]);
  const chunks = async () => (await db.prepare("SELECT * FROM payloads ORDER BY kind,part").all()).results;
  const before = await chunks();
  await batch(
    "CREATE TRIGGER pause_0007_create BEFORE INSERT ON projects BEGIN SELECT RAISE(ABORT, 'Project saves temporarily paused'); END;",
    "CREATE TRIGGER pause_0007_update BEFORE UPDATE OF revision ON projects BEGIN SELECT RAISE(ABORT, 'Project saves temporarily paused'); END;",
  );
  const paused = /Project saves temporarily paused/;
  async function legacyBlocked() {
    await assert.rejects(insert.bind(crypto.randomUUID(), name, frame).run(), paused);
    await assert.rejects(
      db.batch([
        db
          .prepare("UPDATE projects SET revision=revision+1,nonce='old-save' WHERE id=? AND revision=3")
          .bind(id),
        db.prepare("DELETE FROM payloads WHERE project=?").bind(id),
      ]),
      paused,
    );
    assert.deepEqual(await chunks(), before);
  }
  await legacyBlocked();
  await migrate(upgrade);
  await legacyBlocked();
  await db.prepare("INSERT INTO project_layers VALUES(?,'layer','owner','Plan',1,1)").bind(id).run();
  const versions = () =>
    db
      .prepare("SELECT revision,room_version,payload_revision,payload_manifest FROM projects WHERE id=?")
      .bind(id)
      .first();
  assert.deepEqual(await versions(), {
    revision: 3,
    room_version: 1,
    payload_revision: 0,
    payload_manifest: null,
  });

  // Exercise the real reader and writer against the upgraded D1 database.
  async function request(method, body, parts = [id]) {
    const req = new Request("https://planner.test", {
      method,
      body: JSON.stringify(body),
    });
    const response = await projects(req, db, { kind: "web", id: "owner" }, ["projects", ...parts]);
    assert.ok(response.ok);
    return response.json();
  }
  assert.deepEqual((await request("GET")).snapshot, snapshot);
  assert.deepEqual(await request("GET", undefined, [id, "scene"]), scene);
  const save = { name, notes: "", snapshot, scene };
  await assert.rejects(request("POST", save, []), paused);
  await assert.rejects(request("PUT", { ...save, revision: 3 }), paused);
  await batch("DROP TRIGGER pause_0007_update;", "DROP TRIGGER pause_0007_create;");
  await request("PUT", { ...save, revision: 3 });
  const upgraded = await versions();
  assert.equal(upgraded.payload_revision, 4);
  assert.equal(JSON.parse(upgraded.payload_manifest).revision, 4);
  await assert.rejects(
    db.prepare("UPDATE projects SET payload_revision=0").run(),
    /Invalid payload revision/,
  );
  await request("PUT", { revision: 4, name: "Renamed", notes: "" });
  assert.deepEqual(await versions(), {
    ...upgraded,
    revision: 5,
    room_version: 1,
  });
  assert.deepEqual((await request("GET")).snapshot, snapshot);
  assert.deepEqual(await request("GET", undefined, [id, "scene"]), { ...scene, proposedGrade: false });
  const created = [(await request("POST", save, [])).project.id];
  await request("PUT", { revision: 1, name: "New field", notes: "" }, created);
  assert.equal((await request("GET", undefined, created)).project.name, "New field");
  await request("DELETE", { revision: 2 }, created);
  await request("DELETE", { revision: 5 });
  assert.deepEqual(await chunks(), []);
});
