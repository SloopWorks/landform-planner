import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { handlePlatform, expireSessions } from "../worker/platform/api.ts";
import { invitedSubject, isInvited } from "../worker/platform/access.ts";
import { issueWebSession } from "../worker/platform/auth.ts";
import worker from "../worker/index.mjs";
import { emptyEdits } from "../landscape/model.ts";

const origin = "https://landform.test";
const invitations = JSON.stringify(["1", "2", "11", "12"].map((subject) => ({ subject, emails: [] })));
const directory = new URL("../migrations/", import.meta.url);
const migration = readdirSync(directory)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => readFileSync(new URL(name, directory), "utf8"))
  .join("\n");

// Execute the actual migration, queries, triggers and atomic batches. This
// adapter models the D1 subset in use, not network, quotas or replica latency.
function localD1(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=ON");
  db.exec(migration);
  return {
    db,
    prepare(sql) {
      const statement = db.prepare(sql);
      const bind = (...args) => ({
        bind,
        first: async () => statement.get(...args) ?? null,
        all: async () => {
          const results = statement.all(...args);
          this.afterRead?.(sql, results);
          return { results };
        },
        run: async () => {
          this.beforeRun?.();
          return { meta: statement.run(...args), results: [] };
        },
        execute: () =>
          statement.columns().length
            ? { results: statement.all(...args) }
            : { meta: statement.run(...args), results: [] },
      });
      return bind();
    },
    async batch(statements) {
      // A test can deterministically change access after the route reads its
      // role and before the transaction begins, without sleep-based races.
      this.beforeBatch?.();
      db.exec("BEGIN");
      try {
        const rows = statements.map((s) => s.execute());
        db.exec("COMMIT");
        return rows;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

function service(t, database) {
  const env = {
    DB: database ?? localD1(t),
    GITHUB_CLIENT_ID: "client",
    GITHUB_CLIENT_SECRET: "fixture",
    LANDFORM_INVITES: invitations,
  };
  let identity, challenge;
  async function provider(url, init) {
    assert.equal(init.redirect, "manual");
    if (url === "https://github.com/login/oauth/access_token") {
      assert.equal(init.method, "POST");
      assert.equal(init.body.get("redirect_uri"), origin + "/api/v1/callback");
      const verifier = init.body.get("code_verifier");
      assert.equal(createHash("sha256").update(verifier).digest("base64url"), challenge);
      return Response.json({ access_token: "fixture-provider-token" });
    }
    assert.equal(url, "https://api.github.com/user");
    assert.equal(init.headers.authorization, "Bearer fixture-provider-token");
    return Response.json(identity);
  }
  async function request(route, headers = {}, data) {
    const [method, path] = route.split(" ");
    const req = new Request(origin + "/api/v1/" + path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: data === undefined ? undefined : typeof data === "string" ? data : JSON.stringify(data),
    });
    const res = await handlePlatform(req, env, provider);
    assert.match(res.headers.get("cache-control"), /no-store/);
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    return res;
  }
  async function api(route, headers, data, expected = 200) {
    const response = await request(route, headers, data);
    const body = await response.json();
    assert.equal(response.status, expected, route + " " + (body.message || ""));
    return body;
  }
  async function start(target = "/#workspace") {
    const response = await request("GET login?returnTo=" + encodeURIComponent(target));
    assert.equal(response.status, 303);
    const auth = new URL(response.headers.get("location"));
    assert.equal(auth.origin + auth.pathname, "https://github.com/login/oauth/authorize");
    const params = auth.searchParams;
    assert.equal(params.get("code_challenge_method"), "S256");
    assert.equal(params.get("redirect_uri"), origin + "/api/v1/callback");
    assert.equal(params.has("scope"), false);
    challenge = params.get("code_challenge");
    const cookie = response.headers.get("set-cookie");
    assert.match(cookie, /^__Host-lf-login=.+; Max-Age=600; Secure; HttpOnly; SameSite=Lax; Path=\/$/);
    return { state: params.get("state"), cookie: cookie.split(";")[0] };
  }
  async function login(id, login, target = "/#workspace", destination = target) {
    identity = { id, login };
    const { state, cookie } = await start(target);
    const res = await request("GET callback?code=mock&state=" + state, { cookie });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), destination);
    const issued = res.headers.getSetCookie().find((c) => c.startsWith("__Host-lf="));
    assert.match(issued, /^__Host-lf=[\w-]{43}; Max-Age=\d+; Secure; HttpOnly; SameSite=Lax; Path=\/$/);
    assert.ok(!issued.includes("fixture-provider-token"));
    return { cookie: issued.split(";")[0], origin };
  }
  return {
    env,
    db: env.DB.db,
    request,
    api,
    start,
    login,
    setProviderIdentity(value) {
      identity = value;
    },
  };
}

function study(name = "North field") {
  const boundary = [
    [0, 0],
    [1200, 0],
    [1200, 720],
    [0, 720],
  ];
  return {
    name,
    notes: "Private project note",
    snapshot: {
      schemaVersion: 1,
      kind: "sample",
      site: { name, location: "Fictional site", boundary },
      edits: emptyEdits(),
      settings: { bearing: 0, spacing: 90, grade: -0.5, guideSpacing: 25, guideCount: 2, maxCandidates: 4 },
      layers: { guides: true, keylines: false },
      surface: "relief",
      interval: 10,
      terrain: true,
      exaggeration: 1,
      line: {
        mode: "plan",
        grade: 0,
        gradePreference: -0.5,
        bearing: 0,
        start: null,
        destination: null,
        lineType: "level",
        direction: "both",
      },
    },
    scene: {
      schemaVersion: 1,
      proposedGrade: false,
      name,
      width: 1200,
      height: 720,
      cols: 2,
      rows: 2,
      elevations: [-1, 0, 2, 3],
      boundary,
      defaultLayers: [],
      layers: [],
    },
  };
}

const annotation = () => ({
  revision: 1,
  id: crypto.randomUUID(),
  label: "Hedgerow",
  color: "#FaC598",
  points: [
    [8, 5, 4.5],
    [10, 6, 4.7],
  ],
});

async function project(t) {
  const ctx = service(t);
  const owner = await ctx.login(11, "field-owner");
  const guest = await ctx.login(12, "field-guest");
  const { user } = await ctx.api("GET me", guest);
  const { project } = await ctx.api("POST projects", owner, study(), 201);
  const path = "projects/" + project.id;
  const share = (role) => ctx.api("PUT " + path + "/members", owner, { handle: "Field-Guest", role });
  return { ...ctx, owner, guest, user, path, share };
}

test("OAuth rejects invalid state, limits return destinations and keeps grants private", async (t) => {
  const { env, db, request, api, start, login } = service(t);
  assert.deepEqual(await api("GET me"), {
    user: null,
    loginEnabled: true,
    emailLoginEnabled: false,
    access: "demo",
  });
  const { cookie } = await start();
  const invalid = await request("GET callback?state=invalid&code=mock", { cookie });
  assert.equal(invalid.headers.get("location"), "/?signin=failed#workspace");
  assert.match(invalid.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sessions").get().n, 0);
  const first = await login(1, "farmer", "//elsewhere.test", "/#workspace");
  const { user } = await api("GET me", first);
  assert.deepEqual(Object.keys(user).sort(), ["color", "handle", "id", "name", "units"]);
  assert.equal(user.handle, "farmer");
  const profile = { name: "Garden team", color: "#819ACA", units: "metric" };
  await api("PATCH me", first, { ...profile, handle: "renamed" }, 400);
  await api("PATCH me", first, { ...profile, name: "<b>bad</b>" }, 400);
  await api("PATCH me", first, profile);
  const renamed = await login(1, "renamed", "/#pair");
  assert.deepEqual((await api("GET me", renamed)).user, { ...user, ...profile });
  const recycled = await login(2, "farmer");
  const other = (await api("GET me", recycled)).user;
  assert.notEqual(other.id, user.id);
  assert.notEqual(other.handle, user.handle);
  const token = first.cookie.split("=")[1];
  const values = db.prepare("SELECT digest FROM sessions").all();
  assert.ok(values.every((row) => row.digest !== token && row.digest !== "fixture-provider-token"));
  assert.equal((await api("GET me", { authorization: "Bearer " + token })).user, null);
  await api("POST logout", first, {});
  assert.equal((await api("GET me", first)).user, null);
  assert.equal((await api("GET me", renamed)).user.id, user.id);
  db.exec("UPDATE sessions SET expires=0");
  assert.equal((await api("GET me", renamed)).user, null);
  delete env.GITHUB_CLIENT_SECRET;
  assert.equal((await api("GET me")).loginEnabled, false);
  await api("GET login", {}, undefined, 503);
  await api("POST pair/start", {}, {}, 503);
});

test("mutations require same-origin browser JSON or an eligible device session", async (t) => {
  const { api, env, owner, path } = await project(t);
  await api("POST projects", { cookie: owner.cookie }, study(), 403);
  await api("POST projects", { ...owner, origin: "https://other.test" }, study(), 403);
  await api("POST projects", { ...owner, "content-type": "text/plain" }, study(), 415);
  await api("POST projects", owner, "not-json", 400);
  await api("POST projects", owner, { ...study(), unexpected: true }, 400);
  await api("POST " + path + "/room", owner, "x".repeat(1025), 413);
  await api("GET " + path, {}, undefined, 401);
  env.WRITE_RATE = { limit: async () => ({ success: false }) };
  await api("POST " + path + "/room", owner, {}, 429);
  env.IDENTITY_RATE = env.WRITE_RATE;
  await api("POST pair/start", {}, {}, 429);
});

test("a viewer can join and point but cannot edit, share, delete or keep access after removal", async (t) => {
  const { api, db, owner, guest, user, path, share } = await project(t);
  assert.deepEqual((await api("GET projects", guest)).projects, []);
  const hidden = await api("GET " + path, guest, undefined, 404);
  assert.deepEqual(await api("GET projects/" + crypto.randomUUID(), guest, undefined, 404), hidden);
  await api("GET " + path + "/scene", guest, undefined, 404);
  await api("PUT " + path + "/members", owner, { handle: "field-owner", role: "viewer" }, 422);
  await api("PUT " + path + "/members", owner, { handle: "nobody", role: "viewer" }, 422);
  await api("PUT " + path + "/members", owner, { handle: user.handle, role: "owner" }, 400);
  await share("viewer");
  const saved = await api("GET " + path, guest);
  assert.equal(saved.project.role, "viewer");
  assert.deepEqual(saved.snapshot, study().snapshot);
  assert.equal(saved.notes, study().notes);
  assert.deepEqual(await api("GET " + path + "/scene", guest), study().scene);
  await api("GET " + path + "/members", guest, undefined, 403);
  await api("PUT " + path + "/members", guest, { handle: user.handle, role: "editor" }, 403);
  await api("POST " + path + "/annotations", guest, annotation(), 403);
  await api("PUT " + path, guest, { ...study(), revision: 1 }, 403);
  await api("DELETE " + path, guest, { revision: 1 }, 403);
  const room = path + "/room";
  await api("POST " + room, guest, { point: [-1, 2, 3] }, 400);
  await api("POST " + room, guest, { point: [5, 8, 1], name: "someone else" }, 400);
  const point = [5, 8, 1];
  await api("POST " + room, guest, { point });
  assert.deepEqual((await api("GET " + room, owner)).participants, [
    { id: user.id, name: user.name, color: user.color, point },
  ]);
  await api("DELETE " + room, guest);
  assert.equal((await api("GET " + room, owner)).participants.length, 0);
  await api("POST " + room, guest, { point });
  db.exec("UPDATE presence SET expires=0");
  assert.equal((await api("GET " + room, owner)).participants.length, 0);
  await api("POST " + room, guest, { point });
  await api("DELETE " + path + "/members/" + user.id, owner);
  assert.equal(db.prepare("SELECT count(*) n FROM presence").get().n, 0);
  for (const suffix of ["", "/scene", "/room", "/members"]) {
    assert.deepEqual(await api("GET " + path + suffix, guest, undefined, 404), hidden);
  }
  await api("POST " + room, guest, {}, 404);
  assert.equal((await api("GET " + path + "/members", owner)).members.length, 1);
});

test("annotation IDs are idempotent, versioned and scoped to author and project", async (t) => {
  const { api, owner, guest, path, share, user } = await project(t);
  await share("editor");
  const marks = path + "/annotations",
    mark = annotation(),
    other = annotation();
  await api("POST " + marks, guest, mark);
  await api("POST " + marks, guest, mark);
  await api("POST " + marks, guest, { ...mark, label: "Different" }, 409);
  await api("POST " + marks, owner, mark, 409);
  await api("POST " + marks, owner, other);
  const rows = (await api("GET " + path + "/room", guest)).annotations;
  assert.equal(rows.length, 2);
  const stored = rows.find((m) => m.id === mark.id);
  assert.equal(stored.authorId, user.id);
  assert.equal(stored.author, user.name);
  assert.deepEqual(stored.points, mark.points);
  await api("DELETE " + marks + "/" + other.id, guest, undefined, 403);
  await api("DELETE " + marks + "/" + mark.id, guest);
  for (const malformed of [
    { points: [] },
    { points: [[1300, 3, 2]] },
    { points: [[1, 1]] },
    { points: Array(257).fill([1, 2, 3]) },
    { label: "" },
    { color: "rgba" },
    { author: "forged" },
    { id: "unsafe" },
  ]) {
    await api("POST " + marks, guest, { ...annotation(), ...malformed }, 400);
  }
  await api("POST " + marks, guest, mark, 409);
  const fresh = annotation();
  await api("POST " + marks, guest, fresh);
  await api("DELETE " + marks + "/" + fresh.id, owner);
  await api("PUT " + path, guest, { name: "Saved", notes: "Different", revision: 1 });
  await api("POST " + marks, guest, annotation(), 409);
  await api("POST " + marks, guest, { ...annotation(), revision: 2 });
  await api("DELETE " + path, guest, { revision: 2 }, 403);
  await api("DELETE " + path, owner, { revision: 1 }, 409);
  await api("DELETE " + path, owner, { revision: 2 });
  await api("GET " + path, owner, undefined, 404);
});

const media = [
  { kind: "image", url: "https://field.example.test/plan.jpg" },
  { kind: "video", url: "https://field.example.test/walk.mp4" },
  { kind: "link", url: "https://example.test/archive?year=2026#spring" },
];

test("a lost create response cannot restore a deleted mark or recycle its version", async (t) => {
  const { api, owner, guest, path, share, db } = await project(t);
  await share("editor");
  const mark = { ...annotation(), media, note: "Check the crossing" };
  const create = "POST " + path + "/annotations";
  const item = path + "/annotations/" + mark.id;
  const first = { revision: 1, version: 1 };
  await api(create, guest, mark);
  await api(create, guest, mark);
  await api("DELETE " + item, owner, first);
  await api("DELETE " + item, guest, first, 409);
  await api("PUT " + item, guest, { ...mark, ...first }, 409);
  await api(create, guest, mark, 409);
  await api(create, owner, { ...mark, id: mark.id.toUpperCase() }, 409);
  await api("PUT " + path, owner, { name: "Revised", notes: "", revision: 1 });
  await api(create, guest, { ...mark, revision: 2 }, 409);
  assert.deepEqual((await api("GET " + path + "/room", guest)).annotations, []);
  const retired = db.prepare("SELECT * FROM retired_annotations");
  assert.deepEqual(
    retired.all().map((r) => ({ ...r })),
    [{ project: path.slice("projects/".length), id: mark.id }],
  );
  const { project: other } = await api("POST projects", guest, study(), 201);
  await api("POST projects/" + other.id + "/annotations", guest, mark);
  await api("DELETE " + path, owner, { revision: 2 });
  assert.deepEqual(retired.all(), []);
  assert.equal((await api("GET projects/" + other.id + "/room", guest)).annotations[0].id, mark.id);
});

test("conditional room reads follow mark, layer and author changes independently of the map", async (t) => {
  const { api, owner, guest, path, share, user, db, env } = await project(t);
  const room = path + "/room";
  const since = (prior) => room + "?since=" + encodeURIComponent(prior.roomVersion);
  const read = (prior) => api("GET " + (prior ? since(prior) : room), owner);
  const initial = await read();
  assert.match(initial.roomVersion, new RegExp("^" + path.split("/")[1] + ":\\d+$"));
  assert.deepEqual(await read({ roomVersion: "other:0" }), initial);
  await api("GET " + since(initial), guest, undefined, 404);
  await share("editor");
  const mark = annotation();
  const marks = path + "/annotations";
  await api("POST " + marks, guest, mark);
  const added = await read(initial);
  assert.notEqual(added.roomVersion, initial.roomVersion);
  assert.equal(added.annotations[0].label, mark.label);
  await api("POST " + marks, guest, mark); // Idempotent retry.
  const target = marks + "/" + mark.id;
  await api("PUT " + target, guest, { ...mark, version: 2 }, 409);
  assert.equal((await read(added)).unchanged, true);
  const edited = { ...mark, version: 1, label: "Crossing" };
  await api("PUT " + target, guest, edited);
  const changed = await read(added);
  assert.equal(changed.annotations[0].label, edited.label);
  assert.deepEqual(await read(), changed);
  await api("DELETE " + path + "/members/" + user.id, owner);
  await api("PATCH me", guest, { name: "Renamed", color: user.color, units: user.units });
  const renamed = await read(changed);
  assert.equal(renamed.annotations[0].author, "Renamed");
  const version = { revision: 1, version: 2 };
  await api("DELETE " + target, owner, version);
  const removed = await read(renamed);
  assert.deepEqual(removed.annotations, []);

  const layers = path + "/layers";
  const { layer } = await api("POST " + layers, owner, { revision: 1, name: "Trees" }, 201);
  const planted = await read(removed);
  assert.deepEqual(planted.layers, [layer]);
  const layerPath = layers + "/" + layer.id;
  await api("PUT " + layerPath, owner, { revision: 1, version: 1, name: "Woods" });
  const woods = await read(planted);
  assert.equal(woods.layers[0].name, "Woods");
  env.DB.beforeBatch = () => {
    delete env.DB.beforeBatch;
    db.exec("UPDATE profiles SET name='River' WHERE id IN (SELECT author FROM project_layers)");
  };
  const concurrent = await read(woods);
  assert.equal(concurrent.layers[0].author, "River");
  await api("DELETE " + layerPath, owner, version);
  assert.deepEqual((await read(concurrent)).layers, []);
});

test("matching room versions still refresh presence, permissions and map revision in the same batch", async (t) => {
  const { api, owner, guest, path, share, db, env } = await project(t);
  await share("editor");
  const { roomVersion } = await api("GET " + path + "/room", guest);
  const poll = path + "/room?since=" + roomVersion;
  const point = [7, 8, 9];
  const beat = await api("POST " + poll, guest, { point });
  assert.equal(beat.unchanged, true);
  assert.deepEqual(beat.participants[0].point, point);
  assert.equal(beat.role, "editor");
  assert.ok(!("annotations" in beat || "layers" in beat));
  assert.deepEqual((await api("GET " + poll, owner)).participants, beat.participants);
  db.exec("UPDATE presence SET expires=0");
  await share("viewer");
  await api("PUT " + path, owner, { name: "Updated", notes: "", revision: 1 });
  assert.deepEqual(await api("GET " + poll, guest), {
    roomVersion, revision: 2, role: "viewer", participants: [], unchanged: true,
  });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM presence WHERE expires>0").get().n, 0);
  env.DB.beforeBatch = () => {
    delete env.DB.beforeBatch;
    db.exec("DELETE FROM members");
  };
  await api("POST " + poll, guest, { point }, 404);
  assert.deepEqual((await api("GET " + poll, owner)).participants, []);
});

test("the whole property can read every project layer, only its owner can manage them", async (t) => {
  const { api, owner, guest, path, share, db } = await project(t);
  const layers = path + "/layers";
  const create = { revision: 1, name: " Orchard " };
  const room = () => api("GET " + path + "/room", guest);
  await api("POST " + layers, guest, create, 404);
  await share("viewer");
  await api("POST " + layers, guest, create, 403);
  const legacy = annotation();
  await api("POST " + path + "/annotations", owner, legacy);
  const { layer } = await api("POST " + layers, owner, create, 201);
  const target = layers + "/" + layer.id;
  const second = (await api("POST " + layers, owner, { ...create, name: "Fence" }, 201)).layer;
  assert.equal(layer.name, "Orchard");
  assert.equal(layer.authorId, (await api("GET me", owner)).user.id);
  assert.equal(layer.version, 1);
  const initial = await room();
  assert.deepEqual(new Set(initial.layers.map((l) => l.id)), new Set([layer.id, second.id]));
  assert.equal(initial.annotations[0].layerId, undefined);
  assert.equal(initial.annotations[0].id, legacy.id);
  assert.equal(initial.participants.length, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM presence").get().n, 0);

  const first = { revision: 1, version: 1 };
  const rename = { ...first, name: "Garden" };
  for (const role of ["viewer", "editor"]) {
    await share(role);
    await api("POST " + layers, guest, { ...create, name: "Garden" }, 403);
    await api("PUT " + target, guest, rename, 403);
    await api("DELETE " + target, guest, first, 403);
  }
  for (const name of ["general", "  ", "x".repeat(61), "<html>"]) {
    await api("POST " + layers, owner, { ...create, name }, 400);
  }
  await api("POST " + layers, owner, { ...create, name: "orCHARd" }, 409);
  await api("PUT " + target, owner, { ...rename, name: "Fence" }, 409);
  await api("PUT " + target, owner, { ...rename, revision: 2 }, 409);
  const renamed = (await api("PUT " + target, owner, rename)).layer;
  assert.deepEqual(renamed, { ...layer, name: "Garden", version: 2 });
  await api("PUT " + target, owner, rename, 409);
  await api("DELETE " + target, owner, first, 409);
  await api("DELETE " + target, owner, { ...first, version: 2 });
  assert.deepEqual((await room()).layers, [second]);
  await api("DELETE " + path, owner, { revision: 1 });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM project_layers").get().n, 0);
});

test("marks preserve authors, media and per-mark versions across edits and layer moves", async (t) => {
  const { api, owner, guest, path, user, share, request } = await project(t);
  const { layer } = await api("POST " + path + "/layers", owner, { revision: 1, name: "Planting" }, 201);
  const mark = { ...annotation(), layerId: layer.id, note: "**Field notes**\n- Check shade", media };
  const marks = path + "/annotations";
  const target = marks + "/" + mark.id;
  const first = { revision: 1, version: 1 };
  const room = () => api("GET " + path + "/room", owner);
  await share("editor");
  await api("POST " + marks, guest, mark);
  await api("POST " + marks, guest, mark);
  await api("POST " + marks, guest, { ...mark, media: [] }, 409);
  await api("DELETE " + target, guest, {}, 409);
  await api("DELETE " + path + "/layers/" + layer.id, owner, first, 409);
  const { revision, ...content } = mark;
  assert.deepEqual((await room()).annotations, [
    { ...content, author: user.name, authorId: user.id, version: 1 },
  ]);

  const replacement = { ...mark, version: 1, label: "Plan", layerId: undefined, points: [[15, 5, 9]] };
  await api("PUT " + target, guest, { ...replacement, id: crypto.randomUUID() }, 400);
  await api("PUT " + target, guest, { ...replacement, authorId: user.id }, 400);
  await api("PUT " + target, guest, { ...replacement, layerId: crypto.randomUUID() }, 409);
  await api("PUT " + target, guest, { ...replacement, points: [[1201, 2, 3]] }, 400);
  await api("PUT " + target, guest, { ...replacement, revision: 0 }, 400);
  const other = annotation();
  await api("POST " + marks, owner, other);
  await api("PUT " + marks + "/" + other.id, guest, { ...other, ...first }, 403);
  const attempt = (identity) => request("PUT " + target, identity, replacement);
  const results = await Promise.all([attempt(guest), attempt(owner)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  await api("DELETE " + target, owner, first, 409);
  await api("DELETE " + path + "/layers/" + layer.id, owner, first);
  await api("PATCH me", guest, { name: "Field crew", color: "#457123", units: "metric" });
  const updated = (await room()).annotations.find((a) => a.id === mark.id);
  assert.equal(updated.version, 2);
  assert.equal(updated.author, "Field crew");
  assert.equal(updated.authorId, user.id);
  assert.equal(updated.layerId, undefined);
  assert.deepEqual(updated.media, media);
  assert.deepEqual(updated.points, replacement.points);
  await api("PUT " + path, owner, { revision, name: "Garden", notes: "" });
  const current = { version: 2, revision: 2 };
  await api("DELETE " + target, owner, { ...current, revision: 1 }, 409);
  await api("PUT " + target, owner, { ...replacement, version: 2 }, 409);
  await api("PUT " + target, owner, { ...replacement, ...current, media: undefined, note: undefined });
  const clean = (await room()).annotations.find((a) => a.id === mark.id);
  assert.equal(clean.authorId, user.id);
  assert.equal(clean.media, undefined);
  assert.equal(clean.note, undefined);
  await api("DELETE " + target, guest, { revision: 2, version: 3 });
});

test("mark permissions, destination and map revision are checked in the mutation itself", async (t) => {
  const { api, owner, guest, path, share, db, env } = await project(t);
  const { layer } = await api("POST " + path + "/layers", owner, { revision: 1, name: "North" }, 201);
  const other = (await api("POST projects", guest, study(), 201)).project;
  const mark = { ...annotation(), layerId: layer.id };
  await api("POST projects/" + other.id + "/annotations", guest, mark, 409);
  await share("editor");
  await api("POST " + path + "/annotations", guest, mark);
  const target = path + "/annotations/" + mark.id;
  const next = { ...mark, version: 1, note: "Review" };
  const beforeWrite = (sql) => {
    env.DB.beforeRun = () => {
      delete env.DB.beforeRun;
      db.exec(sql);
    };
  };
  beforeWrite("UPDATE members SET role='viewer'");
  await api("PUT " + target, guest, next, 409);
  await api("PUT " + target, guest, next, 403);
  await api("DELETE " + target, guest, { revision: 1, version: 1 }, 403);
  await share("editor");
  beforeWrite("DELETE FROM members");
  await api("DELETE " + target, guest, { revision: 1, version: 1 }, 409);
  await api("GET " + path + "/room", guest, undefined, 404);
  await api("PUT " + target, guest, next, 404);
  beforeWrite("UPDATE projects SET revision=2");
  await api("PUT " + target, owner, next, 409);
  await api("POST " + path + "/layers", owner, { revision: 1, name: "South" }, 409);
  const stored = await api("GET " + path + "/room", owner);
  assert.equal(stored.layers.length, 1);
  assert.equal(stored.annotations.length, 1);
  assert.equal(stored.annotations[0].note, undefined);
});

test("linked media are bounded external references, never fetched or interpreted by the service", async (t) => {
  const { api, owner, path } = await project(t);
  t.mock.method(globalThis, "fetch", () => assert.fail("unexpected network request"));
  const post = (value) => api("POST " + path + "/annotations", owner, { ...annotation(), ...value }, 400);
  for (const url of [
    "http://example.test",
    "https://user:password@example.test",
    "https://127.0.0.1",
    "https://localhost",
    "https://intranet.local",
    "https://[::1]",
    "https://example.test:8000/",
    "//example.test",
    "javascript:void(0)",
    "data:text/plain,hello",
    "https://example.test/" + "x".repeat(1024),
  ])
    await post({ media: [{ kind: "link", url }] });
  await post({ media: [...media, media[0]] });
  await post({ media: [{ ...media[1], kind: "html" }] });
  await post({ note: "x".repeat(2001) });
  await post({ note: "<script>" });
  await post({ version: 1 });
  await api("POST " + path + "/annotations", owner, { ...annotation(), media });
});

test("explicit local drawings join a new property atomically and stay out of the study and scene", async (t) => {
  const { api, owner, path, db } = await project(t);
  const layer = { id: crypto.randomUUID(), name: "New work" };
  const { revision, ...plain } = annotation();
  const mark = { ...plain, layerId: layer.id, note: "**Look**\n- revisit", media };
  const drafts = {
    layers: [layer],
    annotations: [mark, ...Array.from({ length: 99 }, () => ({ ...plain, id: crypto.randomUUID() }))],
  };
  const save = { ...study(), drafts };
  for (const invalid of [
    { layers: [], annotations: [mark] },
    { layers: [layer, { ...layer, id: crypto.randomUUID() }], annotations: [] },
    { layers: [layer, { ...layer, name: "Other" }], annotations: [] },
    { ...drafts, annotations: [mark, mark] },
    { ...drafts, annotations: [{ ...mark, author: "someone" }] },
    { ...drafts, annotations: [{ ...mark, points: [[9, 721, 4]] }] },
    { ...drafts, annotations: [...drafts.annotations, plain] },
  ])
    await api("POST projects", owner, { ...save, drafts: invalid }, 400);
  await api("PUT " + path, owner, { ...save, revision }, 400);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM projects").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM project_layers").get().n, 0);
  const { project: saved } = await api("POST projects", owner, save, 201);
  const base = "projects/" + saved.id;
  const room = await api("GET " + base + "/room", owner);
  assert.deepEqual(
    room.annotations.map((m) => m.id),
    drafts.annotations.map((m) => m.id),
  );
  const { user } = await api("GET me", owner);
  const author = { version: 1, author: user.name, authorId: user.id };
  assert.deepEqual(room.annotations[0], { ...mark, ...author });
  assert.deepEqual(room.layers, [{ ...layer, ...author }]);
  assert.deepEqual((await api("GET " + base, owner)).snapshot, study().snapshot);
  assert.deepEqual(await api("GET " + base + "/scene", owner), study().scene);
  await api("POST " + base + "/annotations", owner, annotation(), 409);
  await api("DELETE " + base, owner, { revision });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM annotations").get().n, 0);
});

const citation = {
  version: 1,
  gridmet: {
    route: "thredds-precipitation",
    period: "2025",
    retrieved: "2026-03-01",
    unit: "mm",
    total: 120,
    complete: 12,
  },
};

test("the browser opts into evidence on the full project GET alone", async (t) => {
  const { request, projectPath } = await import("../landscape/workspace-client.ts");
  const path = projectPath(crypto.randomUUID());
  const profile = crypto.randomUUID();
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  for (const [resource, method] of [
    [path, "GET"],
    [path, "PUT"],
    [path + "/room", "GET"],
    [path + "/scene", "GET"],
    ["/projects", "GET"],
    ["/me", "GET"],
  ]) {
    await request(resource, method, undefined, undefined, profile);
    const headers = new Headers(fetch.mock.calls.at(-1).arguments[1].headers);
    assert.equal(headers.get("X-Landform-Evidence"), resource === path && method === "GET" ? "1" : null);
    assert.equal(headers.get("X-Landform-Profile"), profile);
  }
});

test("retiring a summary blocks new citations, keeps existing reads and permits a current uncited save", async (t) => {
  const { atlasSources } = await import("../shared/sources/atlas.ts");
  const { api, owner, path, guest } = await project(t);
  const current = { ...owner, "X-Landform-Evidence": "1" };
  const cited = study();
  cited.snapshot.evidence = citation;
  await api("PUT " + path, owner, { ...cited, revision: 1 });
  t.mock.method(atlasSources, "choose", () => undefined);
  await api("GET " + path, { ...guest, "X-Landform-Evidence": "1" }, undefined, 404);
  await api("POST projects", owner, cited, 409);
  await api("PUT " + path, owner, { ...cited, revision: 2 }, 409);
  await api("PUT " + path, owner, { name: "Renamed", notes: "", revision: 2 });
  assert.deepEqual((await api("GET " + path, current)).snapshot.evidence, citation);
  await api("PUT " + path, owner, { ...study(), revision: 3 });
  assert.equal((await api("GET " + path, current)).snapshot.evidence, undefined);
});

async function verifySnapshotReaders(api, owner) {
  const legacy = study();
  legacy.snapshot.kind = "grid";
  legacy.snapshot.grid = {
    columns: 10,
    rows: 6,
    width: 1200,
    height: 720,
    spacing: 120,
    samples: Buffer.alloc(60 * 4).toString("base64"),
    crs: "Synthetic",
    source: { name: "Synthetic" },
    localImport: true,
    planningAllowed: false,
    minimumInterval: 5,
    dataPercent: 100,
  };
  const modern = structuredClone(legacy);
  modern.snapshot.evidence = citation;
  const grid = modern.snapshot.grid;
  grid.source.accuracy = 0;
  grid.source.fallbackNote = "An elevation service was unavailable. Coverage from that source is unknown.";
  grid.imageryCoverage = "60%";
  grid.imageryContributions = [{ date: "2025-04-12", percent: 60 }];
  const path = "projects/" + (await api("POST projects", owner, modern, 201)).project.id;
  const headers = { ...owner, "X-Landform-Evidence": "1" };
  for (const reader of [owner, { ...owner, "X-Landform-Evidence": "9" }])
    assert.deepEqual((await api("GET " + path, reader)).snapshot, legacy.snapshot);
  assert.deepEqual((await api("GET " + path, headers)).snapshot, modern.snapshot);
  assert.deepEqual(await api("GET " + path + "/scene", headers), legacy.scene);
  await api("PUT " + path, owner, { revision: 1, name: "Update", notes: "" });
  for (const remove of [
    (s) => delete s.evidence,
    (s) => delete s.grid.imageryCoverage,
    (s) => delete s.grid.source.accuracy,
    (s) => delete s.grid.source.fallbackNote,
    (s) => {
      s.grid.imageryContributions = [];
    },
  ]) {
    const proposed = structuredClone(modern);
    remove(proposed.snapshot);
    const denial = await api("PUT " + path, owner, { ...proposed, revision: 2 }, 409);
    assert.match(denial.message, /reload|refresh/i);
  }
  await api("PUT " + path, owner, { ...legacy, revision: 2 }, 409);
  const unchanged = await api("GET " + path, headers);
  assert.equal(unchanged.project.revision, 2);
  assert.deepEqual(unchanged.snapshot, modern.snapshot);
  modern.snapshot.evidence = { ...citation, gridmet: { ...citation.gridmet, total: 123 } };
  await api("PUT " + path, owner, { ...modern, revision: 2 });
  assert.deepEqual((await api("GET " + path, headers)).snapshot, modern.snapshot);
  await api("DELETE " + path, owner, { revision: 3 });
}

test("isolated D1 migrates existing marks and saves a full set of local layers", async (t) => {
  const { Miniflare, convertV4MiniflareOptions } = await import("miniflare");
  const { unstable_splitSqlQuery } = await import("wrangler");
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      script: 'export default {fetch(){return new Response("ok")}}',
      modules: true,
      compatibilityDate: "2026-12-11",
      d1Databases: ["DB"],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  const { login, api } = service(t, db);
  let owner, legacy, old;
  for (const file of readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    if (file === "0004_project_layers.sql") {
      owner = await login(11, "field-owner");
      const { user } = await api("GET me", owner);
      // Reproduce a save from the original writer before the new schema exists.
      legacy = { id: crypto.randomUUID() };
      const frame = createHash("sha256")
        .update(JSON.stringify(["sample", 1200, 720, null, null, null, null]))
        .digest("base64url");
      await db
        .prepare(
          "INSERT INTO projects(id,owner,name,notes,updated,nonce,width,height,frame) VALUES(?,?,'Old','',0,'a',1200,720,?)",
        )
        .bind(legacy.id, user.id, frame)
        .run();
      for (const kind of ["snapshot", "scene"]) {
        await db
          .prepare("INSERT INTO payloads VALUES(?,?,0,?)")
          .bind(legacy.id, kind, JSON.stringify(study()[kind]))
          .run();
      }
      old = annotation();
      await db
        .prepare("INSERT INTO annotations VALUES(?,?,?,?,?,?,?)")
        .bind(legacy.id, old.id, user.id, old.label, old.color, JSON.stringify(old.points), 0)
        .run();
    }
    const sql = unstable_splitSqlQuery(readFileSync(new URL(file, directory), "utf8"));
    await db.batch(sql.map((statement) => db.prepare(statement)));
  }
  await t.test("legacy snapshot reads cannot erase newer evidence on replacement", () =>
    verifySnapshotReaders(api, owner),
  );
  const legacyPath = "projects/" + legacy.id;
  const marker = () =>
    db.prepare("SELECT payload_revision FROM projects WHERE id=?").bind(legacy.id).first("payload_revision");
  assert.equal(await marker(), 0);
  assert.deepEqual((await api("GET " + legacyPath, owner)).snapshot, study().snapshot);
  const updateLegacy = (value) =>
    db
      .prepare("UPDATE payloads SET body=? WHERE project=? AND kind='snapshot'")
      .bind(JSON.stringify(value), legacy.id)
      .run();
  await updateLegacy({ ...study().snapshot, schemaVersion: 8 });
  await api("GET " + legacyPath, owner, undefined, 503);
  await updateLegacy(study().snapshot);
  await api("PUT " + legacyPath, owner, { revision: 1, name: "Updated", notes: "" });
  assert.equal(await marker(), 0);
  assert.deepEqual(await api("GET " + legacyPath + "/scene", owner), study().scene);
  await api("PUT " + legacyPath, owner, { ...study(), revision: 2 });
  assert.equal(await marker(), 3);
  assert.deepEqual((await api("GET " + legacyPath, owner)).snapshot, study().snapshot);
  // Use the maximum survey size and a real D1 batch. A small JSON-only fixture
  // never exercises reads that extend beyond one D1 result row.
  const large = study();
  large.snapshot.kind = "grid";
  large.snapshot.site.boundary = large.scene.boundary = [
    [0, 0],
    [1300, 0],
    [1300, 1000],
    [0, 1000],
  ];
  large.snapshot.grid = {
    columns: 1300,
    rows: 1000,
    width: 1300,
    height: 1000,
    spacing: 1,
    samples: Buffer.alloc(1_300_000 * 4).toString("base64"),
    crs: "Synthetic",
    localImport: true,
    planningAllowed: false,
    minimumInterval: 5,
    dataPercent: 100,
  };
  Object.assign(large.scene, { width: 1300, height: 1000 });
  const largePath = "projects/" + (await api("POST projects", owner, large, 201)).project.id;
  const reopened = await api("GET " + largePath, owner);
  assert.equal(reopened.snapshot.grid.samples.length, large.snapshot.grid.samples.length);
  assert.ok(reopened.snapshot.grid.samples === large.snapshot.grid.samples);
  await api("DELETE " + largePath, owner, { revision: 1 });
  const existing = await api("GET " + legacyPath + "/room", owner);
  assert.equal(existing.annotations[0].id, old.id);
  assert.equal(existing.annotations[0].layerId, undefined);
  assert.equal(existing.annotations[0].version, 1);
  assert.deepEqual(existing.layers, []);
  async function measurePoll(path, account, full) {
    const poll = await api("GET " + path + "/room?since=" + full.roomVersion, account);
    const bytes = (data) => Buffer.byteLength(JSON.stringify(data));
    t.diagnostic(`${full.annotations.length} marks, ${bytes(full)} bytes full, ${bytes(poll)} unchanged`);
    assert.deepEqual(poll, {
      roomVersion: full.roomVersion,
      revision: full.revision,
      role: full.role,
      participants: [],
      unchanged: true,
    });
    assert.ok(bytes(poll) < 256);
  }
  await measurePoll("projects/" + legacy.id, owner, existing);

  const layers = Array.from({ length: 24 }, (_, i) => ({ id: crypto.randomUUID(), name: "Layer " + i }));
  const annotations = Array.from({ length: 100 }, (_, i) => ({
    id: crypto.randomUUID(),
    label: "Flag " + i,
    color: "#276947",
    layerId: layers[i % 24].id,
    note: "⛰".repeat(2000),
    points: Array.from({ length: 256 }, (_, j) => [Math.PI * j, Math.E * j, 4.72]),
    media: media.map((m) => ({ ...m, url: "https://example.test/" + "⛰".repeat(1000) })),
  }));
  const { project } = await api("POST projects", owner, { ...study(), drafts: { layers, annotations } }, 201);
  const path = "projects/" + project.id;
  const guest = await login(12, "field-guest");
  const { user } = await api("GET me", guest);
  const grant = (role) => api("PUT " + path + "/members", owner, { handle: user.handle, role });
  await api("GET " + path + "/room", guest, undefined, 404);
  await grant("viewer");
  const room = await api("GET " + path + "/room", guest);
  assert.equal(room.layers.length, layers.length);
  assert.equal(room.annotations.length, annotations.length);
  assert.deepEqual(room.annotations[0].points, annotations[0].points);
  assert.deepEqual(room.annotations[0].media, annotations[0].media);
  assert.equal(room.annotations[0].note, annotations[0].note);
  assert.ok(Buffer.byteLength(JSON.stringify(room)) < 4 * 1024 * 1024, "Quest room budget");
  await measurePoll(path, guest, room);
  const first = { revision: 1, version: 1 };
  await api("DELETE " + path + "/annotations/" + annotations[0].id, guest, first, 403);
  await api("POST " + path + "/layers", owner, { revision: 1, name: "One more" }, 409);
  await grant("editor");
  await api("DELETE " + path + "/annotations/" + annotations[0].id, owner, first);
  await api("POST " + path + "/annotations", owner, { ...annotations[0], revision: 1 }, 409);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM retired_annotations").first("n"), 1);
  const next = { ...annotations[0], id: crypto.randomUUID(), revision: 1 };
  await api("POST " + path + "/annotations", guest, next);
  await api("PUT " + path + "/annotations/" + next.id, guest, { ...next, version: 1, note: "Reviewed" });
  await api("DELETE " + path + "/annotations/" + next.id, guest, first, 409);
  await api("DELETE " + path + "/members/" + user.id, owner);
  await api("GET " + path + "/room", guest, undefined, 404);
  await api("DELETE " + path, owner, { revision: 1 });
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM annotations").first("n"), 1);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM retired_annotations").first("n"), 0);
});

test("proposed grade commands require a fine survey and disable field placement", async (t) => {
  const { api, owner } = await project(t);
  const save = study();
  delete save.scene.proposedGrade;
  save.snapshot.gradeStrokes = [
    {
      points: [
        [50, 50],
        [60, 50],
      ],
      radius: 25,
      delta: 1,
    },
  ];
  await api("POST projects", owner, save, 400);
  save.snapshot.kind = "transou";
  Object.assign(save.scene, { width: 4000, height: 2400, fieldEligible: true });
  await api("POST projects", owner, save, 400);
  save.scene.fieldEligible = false;
  save.scene.proposedGrade = false;
  await api("POST projects", owner, save, 400);
  delete save.scene.proposedGrade; // A legacy browser only supplied grade commands.
  save.scene.terrainNote = "Reworded caption";
  const { project: saved } = await api("POST projects", owner, save, 201);
  const opened = await api("GET projects/" + saved.id, owner);
  assert.deepEqual(opened.snapshot.gradeStrokes, save.snapshot.gradeStrokes);
  const path = "projects/" + saved.id;
  assert.equal((await api("GET " + path + "/scene", owner)).proposedGrade, true);
  save.scene.proposedGrade = true;
  await api("PUT " + path, owner, { ...save, revision: 1 });
  delete save.snapshot.gradeStrokes;
  await api("PUT " + path, owner, { ...save, revision: 2 }, 400);
  delete save.scene.proposedGrade;
  await api("PUT " + path, owner, { ...save, revision: 2 });
  assert.equal((await api("GET " + path + "/scene", owner)).proposedGrade, false);
});

test("concurrent saves leave one complete revision, including split payloads and saved notes", async (t) => {
  const { api, owner, guest, path, share, db, request } = await project(t);
  await share("editor");
  // Exercise D1 chunking with the already-public bundled photo.
  const jpeg = readFileSync(new URL("../assets/transou-aerial.jpg", import.meta.url)).toString("base64");
  const save = (name) => {
    const data = study(name);
    data.scene.image = "data:image/jpeg;base64," + jpeg;
    return { ...data, revision: 1, notes: name + " notes" };
  };
  const results = await Promise.all([
    request("PUT " + path, owner, save("North")),
    request("PUT " + path, guest, save("South")),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const winner = results[0].status === 200 ? "North" : "South";
  const saved = await api("GET " + path, owner);
  assert.equal(saved.project.revision, 2);
  assert.equal(saved.project.name, winner);
  assert.equal(saved.notes, winner + " notes");
  assert.deepEqual(saved.snapshot, save(winner).snapshot);
  assert.ok(db.prepare("SELECT count(*) n FROM payloads WHERE kind='scene'").get().n > 1);
  assert.deepEqual(await api("GET " + path + "/scene", guest), save(winner).scene);
  await api("PUT " + path, owner, { ...study(), revision: 1 }, 409);
  const changed = study();
  changed.snapshot.kind = "transou";
  changed.scene.width = 4000;
  changed.scene.height = 2400;
  await api("PUT " + path, owner, { ...changed, revision: 2 }, 409);
  await api("PUT " + path, owner, { name: "Metadata", notes: "Preserve terrain", revision: 2 });
  assert.equal((await api("GET " + path, owner)).project.revision, 3);
  assert.deepEqual(await api("GET " + path + "/scene", owner), save(winner).scene);
});

test("payload integrity binds both representations to this project and survives metadata-only saves", async (t) => {
  const { api, owner, path, db } = await project(t);
  const saved = study("Meadow 🐝");
  const projectId = path.split("/")[1];
  const select = db.prepare("SELECT payload_revision,payload_manifest FROM projects WHERE id=?");
  await api("PUT " + path, owner, { ...saved, revision: 1 });
  const row = select.get(projectId);
  assert.equal(row.payload_revision, 2);
  const manifest = JSON.parse(row.payload_manifest);
  assert.equal(manifest.revision, 2);
  for (const kind of ["snapshot", "scene"]) {
    const json = db.prepare("SELECT body FROM payloads WHERE project=? AND kind=?").get(projectId, kind).body;
    assert.deepEqual(manifest[kind], {
      parts: 1,
      bytes: Buffer.byteLength(json),
      digest: createHash("sha256")
        .update(projectId + ":2:" + kind + "\n" + json)
        .digest("base64url"),
    });
  }
  await api("PUT " + path, owner, { revision: 2, name: "Metadata", notes: "" });
  assert.deepEqual(select.get(projectId), row);
  const opened = await api("GET " + path, owner);
  assert.equal(opened.project.revision, 3);
  assert.deepEqual(opened.snapshot, saved.snapshot);
  assert.deepEqual(await api("GET " + path + "/scene", owner), saved.scene);
  assert.ok(!JSON.stringify(opened).includes(manifest.snapshot.digest));
  const other = (await api("POST projects", owner, saved, 201)).project.id;
  await api("PUT projects/" + other, owner, { ...saved, revision: 1 });
  assert.notEqual(JSON.parse(select.get(other).payload_manifest).snapshot.digest, manifest.snapshot.digest);
  db.prepare("UPDATE projects SET payload_manifest=? WHERE id=?").run(row.payload_manifest, other);
  await api("GET projects/" + other, owner, undefined, 503);
});

test("payload integrity rolls back interrupted saves and requires a manifest on new rows", async (t) => {
  const { api, owner, path, db } = await project(t);
  db.exec(`CREATE TRIGGER fail_scene BEFORE INSERT ON payloads WHEN NEW.kind='scene' BEGIN
    SELECT RAISE(ABORT, 'Synthetic interruption');
  END;`);
  await api("PUT " + path, owner, { ...study("Replacement"), revision: 1 }, 503);
  const intact = await api("GET " + path, owner);
  assert.equal(intact.project.revision, 1);
  assert.deepEqual(intact.snapshot, study().snapshot);
  assert.deepEqual(await api("GET " + path + "/scene", owner), study().scene);
  db.exec("DROP TRIGGER fail_scene");
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO projects(id,owner,name,notes,updated,nonce,frame,width,height)
    SELECT ?,owner,name,notes,updated,nonce,frame,width,height FROM projects`,
  ).run(id);
  db.prepare("INSERT INTO payloads SELECT ?,kind,part,body FROM payloads").run(id);
  await api("GET projects/" + id, owner, undefined, 503);
});

test("payload integrity rejects missing manifests, reordered parts and valid but changed JSON", async (t) => {
  const { api, owner, guest, path, db } = await project(t);
  for (const sql of [
    "UPDATE projects SET payload_manifest=NULL",
    "UPDATE projects SET payload_manifest='{}'",
    "UPDATE projects SET payload_manifest=json_set(payload_manifest,'$.revision',99)",
    "UPDATE projects SET payload_manifest=json_set(payload_manifest,'$.snapshot.parts',2)",
    "UPDATE projects SET payload_manifest=json_set(payload_manifest,'$.snapshot.bytes',1)",
    "DELETE FROM payloads WHERE kind='snapshot'",
    "UPDATE payloads SET part=1 WHERE kind='snapshot'",
    "UPDATE payloads SET body=replace(body,'North','South') WHERE kind='snapshot'",
    "UPDATE payloads SET body=substr(body,1,length(body)-1) WHERE kind='snapshot'",
  ]) {
    db.exec("SAVEPOINT damage");
    db.exec(sql);
    await api("GET " + path, guest, undefined, 404);
    const result = await api("GET " + path, owner, undefined, 503);
    assert.match(result.message, /reimport/i);
    assert.doesNotMatch(result.message, /North|South|Fictional/);
    await api("PUT " + path, owner, { ...study(), revision: 1 }, 503);
    assert.equal(db.prepare("SELECT revision FROM projects").get().revision, 1);
    db.exec("ROLLBACK TO damage; RELEASE damage");
  }
  assert.throws(() => db.exec("UPDATE projects SET payload_revision=NULL"));
  assert.throws(() => db.exec("UPDATE projects SET payload_revision=0"));
  assert.deepEqual((await api("GET " + path, owner)).snapshot, study().snapshot);
});

test("payload integrity retries once with fresh authorization and never exposes a partial scene", async (t) => {
  const { api, owner, guest, share, path, env, db } = await project(t);
  const save = study();
  save.scene.image = "data:image/jpeg;base64,/9j/" + "A".repeat(1_100_000);
  await api("PUT " + path, owner, { ...save, revision: 1 });
  let reads = 0;
  env.DB.afterRead = (sql, results) => {
    if (/\bpayloads\b/.test(sql) && ++reads === 1) results.splice(1, 1);
  };
  assert.deepEqual(await api("GET " + path + "/scene", owner), save.scene);
  assert.equal(reads, 2);
  db.exec("DELETE FROM payloads WHERE kind='scene' AND part=1");
  await api("GET " + path + "/scene", owner, undefined, 503);
  assert.equal(reads, 4);
  await api("PUT " + path, owner, { ...study(), revision: 2 }, 503);
  await share("viewer");
  env.DB.afterRead = (sql) => {
    if (/\bpayloads\b/.test(sql)) db.exec("DELETE FROM members");
  };
  await api("GET " + path + "/scene", guest, undefined, 409);
  await api("GET " + path + "/scene", guest, undefined, 404);
});

test("revocation between access check and write fences updates and leaves payloads intact", async (t) => {
  const { api, owner, guest, path, share, db, env } = await project(t);
  for (const [route, payload] of [
    ["PUT " + path, { ...study("No access"), revision: 1 }],
    ["POST " + path + "/annotations", annotation()],
    ["POST " + path + "/room", { point: [11, 1, 1] }],
  ]) {
    await share("editor");
    env.DB.beforeBatch = () => {
      delete env.DB.beforeBatch;
      db.exec("DELETE FROM members");
    };
    await api(route, guest, payload, route.endsWith("/room") ? 404 : 409);
    assert.deepEqual((await api("GET " + path, owner)).snapshot, study().snapshot);
    assert.deepEqual(await api("GET " + path + "/scene", owner), study().scene);
    const room = await api("GET " + path + "/room", owner);
    assert.equal(room.revision, 1);
    assert.equal(room.annotations.length, 0);
    assert.equal(room.participants.length, 0);
  }
});

test("one-time pairing binds a short-lived device to the approving account only", async (t) => {
  const { api, request, owner, guest, path, db } = await project(t);
  const { deviceCode, userCode, verificationUri } = await api("POST pair/start", {}, {});
  assert.equal(verificationUri, origin + "/#pair");
  const persisted = db.prepare("SELECT digest,code FROM pairing").get();
  assert.notEqual(persisted.digest, deviceCode);
  assert.notEqual(persisted.code, userCode);
  assert.deepEqual(await api("POST pair/poll", {}, { deviceCode }), { pending: true });
  await api("POST pair/approve", { origin }, { userCode }, 401);
  await api("POST pair/approve", owner, { userCode: userCode.toLowerCase() });
  await api("POST pair/approve", guest, { userCode }, 400);
  const results = await Promise.all([
    request("POST pair/poll", {}, { deviceCode }),
    request("POST pair/poll", {}, { deviceCode }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 410]);
  const session = await results.find((r) => r.ok).json();
  assert.equal(session.id, (await api("GET me", owner)).user.id);
  assert.ok(session.expiresIn > 0 && session.expiresIn <= 43200);
  const device = { authorization: "Bearer " + session.accessToken };
  assert.equal((await api("GET me", { cookie: "__Host-lf=" + session.accessToken })).user, null);
  assert.equal((await api("GET projects", device)).projects.length, 1);
  assert.deepEqual(await api("GET " + path + "/scene", device), study().scene);
  await api("GET " + path, device, undefined, 403);
  await api("GET " + path + "/members", device, undefined, 403);
  await api("POST projects", device, study(), 403);
  await api("PATCH me", device, {}, 403);
  await api("POST pair/approve", device, { userCode }, 403);
  await api("POST " + path + "/annotations", device, annotation());
  await api("POST " + path + "/room", device, { point: [1, 2, 3] });
  await api("POST unpair", owner, {});
  await api("GET projects", device, undefined, 401);
  assert.equal((await api("GET " + path + "/room", owner)).participants.length, 0);
  const expired = await api("POST pair/start", {}, {});
  db.exec("UPDATE pairing SET expires=0");
  await api("POST pair/approve", owner, { userCode: expired.userCode }, 400);
  await api("POST pair/poll", {}, { deviceCode: expired.deviceCode }, 410);
});

test("project payloads validate geometry and enforce per-owner limits", async (t) => {
  const { api, owner, guest, db } = await project(t);
  const { scene, snapshot } = study();
  for (const broken of [
    { scene: undefined },
    { snapshot: undefined },
    { scene: { ...scene, width: 1201 } },
    { scene: { ...scene, elevations: [null, null, null, null] } },
    { scene: { ...scene, elevations: [1,2,null,3] } },
    { scene: { ...scene, fieldEligible: true } },
    { scene: { ...scene, image: "https://example.invalid/other.jpg" } },
    {
      snapshot: {
        ...snapshot,
        site: {
          ...snapshot.site,
          boundary: [
            [1, 2],
            [3, 4],
            [1, 2],
          ],
        },
      },
    },
    { snapshot: { ...snapshot, kind: "grid" } },
    { snapshot: { ...snapshot, settings: { ...snapshot.settings, spacing: 17 } } },
  ]) {
    await api("POST projects", owner, { ...study(), ...broken }, 400);
  }
  assert.equal(db.prepare("SELECT count(*) n FROM projects").get().n, 1);
  for (let i = 1; i < 12; i++) await api("POST projects", owner, study("Field " + i), 201);
  await api("POST projects", owner, study(), 422);
  assert.equal((await api("GET projects", owner)).projects.length, 12);
  assert.equal(db.prepare("SELECT count(*) n FROM payloads").get().n, 24);
  await api("POST projects", guest, study(), 201);
});

test("inactive projects lose expired pointers and credentials without losing saved plans", async (t) => {
  const { api, owner, path, db, env } = await project(t);
  await api("POST " + path + "/room", owner, { point: [1, 1, 1] });
  await api("POST pair/start", {}, {});
  const count = (table) => db.prepare("SELECT count(*) n FROM " + table).get().n;
  assert.equal(count("presence"), 1);
  const now = Date.now();
  await expireSessions(env, now + 36000);
  assert.equal(count("presence"), 0);
  assert.equal(count("pairing"), 1);
  await expireSessions(env, now + 301000);
  assert.equal(count("pairing"), 0);
  assert.equal(count("sessions"), 2);
  await expireSessions(env, now + 15 * 86400000);
  assert.equal(count("sessions"), 0);
  assert.equal(count("projects"), 1);
  assert.equal(count("profiles"), 2);
});

test("invitation aliases identify one account and malformed or ambiguous secrets deny every subject", async (t) => {
  const { api, db, env, login } = service(t);
  const first = { subject: "1", emails: ["Approved+field@example.test", "alias@example.test"] };
  const second = { subject: "email:" + crypto.randomUUID(), emails: ["garden@example.test"] };
  env.LANDFORM_INVITES = JSON.stringify([first, second]);
  assert.equal(invitedSubject(env, " APPROVED+field@EXAMPLE.test "), "1");
  assert.equal(invitedSubject(env, "approved@example.test"), null);
  assert.equal(invitedSubject(env, "a.lias@example.test"), null);
  const account = await login(1, "farmer");
  const loginEmail = async (email) => {
    const cookie = (await issueWebSession(env, invitedSubject(env, email))).split(";")[0];
    const me = await api("GET me", { cookie });
    assert.equal(me.access, "full");
    return me.user;
  };
  assert.deepEqual(await loginEmail("alias@example.test"), (await api("GET me", account)).user);
  const garden = await loginEmail("garden@example.test");
  assert.match(garden.handle, /^lf-[a-f0-9-]{36}$/);
  assert.ok(!JSON.stringify(garden).includes("garden"));
  assert.deepEqual(await loginEmail("garden@example.test"), garden);
  assert.equal(db.prepare("SELECT count(*) AS n FROM profiles").get().n, 2);
  for (const config of [
    undefined,
    "not JSON",
    "[]",
    JSON.stringify([first, first]),
    JSON.stringify([first, { subject: second.subject, emails: ["ALIAS@example.test"] }]),
    JSON.stringify([first, { subject: "not-a-github-id", emails: [] }]),
    JSON.stringify([first, { subject: "2", emails: ["bad mailbox"] }]),
  ]) {
    env.LANDFORM_INVITES = config;
    assert.equal(isInvited(env, "1"), false);
    assert.equal(invitedSubject(env, "alias@example.test"), null);
    await assert.rejects(issueWebSession(env, "1"), { status: 403 });
    assert.deepEqual(await api("GET me", account), {
      user: null,
      access: "demo",
      loginEnabled: false,
      emailLoginEnabled: false,
    });
  }
});

test("an uninvited OAuth identity cannot claim a known handle or matching public email", async (t) => {
  const { request, db, env, start, setProviderIdentity } = service(t);
  env.LANDFORM_INVITES = JSON.stringify([{ subject: "1", emails: ["alice@example.test"] }]);
  setProviderIdentity({ id: 2, login: "alice", email: "alice@example.test" });
  const { cookie, state } = await start();
  const response = await request("GET callback?state=" + state + "&code=test", { cookie });
  assert.equal(response.headers.get("location"), "/?signin=restricted#workspace");
  assert.equal(
    response.headers.getSetCookie().some((line) => line.startsWith("__Host-lf=")),
    false,
  );
  assert.equal(db.prepare("SELECT count(*) AS n FROM profiles").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sessions").get().n, 0);
});

test("removing an invitation disables a browser, an existing headset and an approved pending pairing", async (t) => {
  const { api, env, owner, db, path } = await project(t);
  const approve = async () => {
    const { deviceCode, userCode } = await api("POST pair/start", {}, {});
    await api("POST pair/approve", owner, { userCode });
    return { deviceCode };
  };
  const issued = await api("POST pair/poll", {}, await approve());
  const device = { authorization: "Bearer " + issued.accessToken };
  const pending = await approve();
  await api("GET " + path + "/scene", device);
  // Keep every subject but change the cohort. Even an approved pairing
  // cannot be redeemed across an invitation edit.
  const grants = JSON.parse(env.LANDFORM_INVITES);
  grants[0].emails.push("another@example.test");
  env.LANDFORM_INVITES = JSON.stringify(grants);
  await api("GET projects", device, undefined, 401);
  await api("POST pair/poll", {}, pending, 410);
  env.LANDFORM_INVITES = JSON.stringify([{ subject: "12", emails: [] }]);
  for (const credentials of [owner, device]) {
    assert.equal((await api("GET me", credentials)).access, "demo");
    await api("GET projects", credentials, undefined, 401);
    await api("GET " + path + "/scene", credentials, undefined, 401);
  }
  await api("POST pair/poll", {}, pending, 410);
  await api("POST pair/approve", owner, { userCode: "ABCD1234" }, 401);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sessions WHERE kind='quest'").get().n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM projects").get().n, 1);
});

test("the hosted demo and revoked sessions stop before all provider calls and cache reads", async (t) => {
  const { env, login } = service(t);
  const upstream = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected upstream"));
  const budget = t.mock.fn(async () => ({ success: true }));
  env.RASTER_RATE = env.GEOCODER_RATE = { limit: budget };
  env.ADDRESS_SEARCH = "photon-browser";
  const dispatch = (path, headers, host = origin) =>
    worker.fetch(
      new Request(host + "/api/" + path, {
        headers,
        ...(path === "search" ? { method: "POST", body: JSON.stringify({ query: "North field" }) } : {}),
      }),
      env,
      {},
    );
  const owner = await login(1, "farmer");
  assert.deepEqual(await (await dispatch("status", owner)).json(), {
    terrain: true,
    addressSearch: true,
    access: "full",
  });
  assert.equal((await dispatch("search", { ...owner, origin: "https://other.test" })).status, 403);
  const activeSearch = await dispatch("search", owner);
  assert.equal(activeSearch.status, 200);
  assert.equal(activeSearch.headers.get("cache-control"), "private, no-store");
  assert.equal(budget.mock.callCount(), 1);
  env.LANDFORM_INVITES = JSON.stringify([{ subject: "2", emails: [] }]);
  for (const headers of [owner, {}, { "x-access": "full", "x-forwarded-host": "localhost" }]) {
    const status = await dispatch("status", headers);
    assert.deepEqual(await status.json(), { terrain: false, addressSearch: false, access: "demo" });
    assert.equal(status.headers.get("cache-control"), "private, no-store");
    for (const path of [
      "search",
      "us/elevation",
      "us/imagery",
      "atlas/vectors/water",
      "atlas/life/birds",
      "atlas/crops/field",
      "atlas/climate/rain",
      "groundwater/wells",
      "groundwater/aquifers",
      "reference/roads",
      "regional/dtm",
      "global/sentinel/data",
      "soils/units",
      "cover/canopy/0123012301",
      "geology/point",
      "future/analysis",
    ]) {
      assert.equal((await dispatch(path, headers)).status, 401, path);
    }
  }
  assert.equal((await dispatch("search", {}, "http://localhost:8789")).status, 401);
  env.LOCAL_TERRAIN = "1";
  assert.equal((await dispatch("search", {})).status, 401);
  assert.equal((await dispatch("search", {}, "http://127.0.0.1:8789")).status, 200);
  assert.equal((await dispatch("v1/projects", {}, "http://127.0.0.1:8789")).status, 401);
  assert.equal(budget.mock.callCount(), 2);
  assert.equal(upstream.mock.callCount(), 0);
});

test("live imagery stays bound to the invited profile that opened the study", async (t) => {
  const { env, login, api } = service(t);
  const first = await login(1, "farmer");
  const second = await login(2, "grower");
  const profile = (await api("GET me", first)).user.id;
  const scope = { "X-Landform-Profile": profile };
  const budget = t.mock.fn(async () => ({ success: true }));
  env.RASTER_RATE = { limit: budget };
  const upstream = t.mock.method(globalThis, "fetch", () =>
    Response.json({ spatialReference: { wkid: 32617 }, features: [] }),
  );
  const match = t.mock.fn(async () => new Response("cached"));
  const previous = Object.getOwnPropertyDescriptor(globalThis, "caches");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "caches", previous);
    else delete globalThis.caches;
  });
  globalThis.caches = { default: { match } };
  const grid = "epsg=32617&west=557000&south=4002000&east=557512&north=4002512&columns=512&rows=512";
  const catalog = "imagery/usgs-naip/catalog?v=1&" + grid;
  const tile = "geology/tile/10/0/0";
  const read = (headers, path = catalog, host = origin) =>
    worker.fetch(new Request(host + "/api/" + path, { headers }), env, {});

  // Another tab switched the cookie. Both sessions still have invitations.
  for (const path of [
    catalog,
    "imagery/nc-rgbn/image?v=1&" + grid + "&pins=1." + "a".repeat(64),
    "us/imagery?" + grid + "&lat=36&lon=-80",
    "remote/earth?bbox=150,-33,150.1,-32.9",
    "global/sentinel/56/H/KH/2024/6/S2A_56HKH_20240627_0_L2A/SCL.tif",
    tile,
  ]) {
    const range = path.startsWith("global/") ? { Range: "bytes=0-3" } : {};
    const response = await read({ ...second, ...scope, ...range }, path);
    assert.equal(response.status, 401, path);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
  assert.equal((await read(scope)).status, 401);
  assert.equal((await read({ ...first, "X-Landform-Profile": "" })).status, 401);
  assert.equal(budget.mock.callCount(), 0);
  assert.equal(match.mock.callCount(), 0);
  assert.equal(upstream.mock.callCount(), 0);

  assert.equal((await read({ ...first, ...scope }, tile)).status, 200);
  assert.equal(match.mock.callCount(), 1);
  assert.equal((await read({ ...first, ...scope })).status, 200);
  assert.equal((await read(second)).status, 200); // Older client without a profile hint.
  env.LANDFORM_INVITES = "[]";
  assert.equal((await read({ ...first, ...scope })).status, 401);
  env.LOCAL_TERRAIN = "1";
  assert.equal((await read(scope, catalog, "http://127.0.0.1:8789")).status, 200);
  assert.equal(budget.mock.callCount(), 4);
  assert.equal(upstream.mock.callCount(), 3);
  for (const { arguments: [url, init] } of upstream.mock.calls) {
    const request = new Request(url, init);
    assert.equal(request.headers.has("X-Landform-Profile"), false);
    assert.equal(request.headers.has("Cookie"), false);
    assert.equal(request.url.includes(profile), false);
  }
});

test("authorized climate responses stay private after provider dispatch", async (t) => {
  const { env, login } = service(t);
  const headers = await login(1, "farmer");
  const upstream = t.mock.method(globalThis, "fetch", () => Response.json({ features: [] }));
  const request = new Request(origin + "/api/atlas/climate/mtbs?lat=36&lon=-80", { headers });
  const response = await worker.fetch(request, env, {});
  assert.equal(upstream.mock.callCount(), 1);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal((await response.json()).empty, true);
});

async function mediaService(t, intercept = "") {
  const { build } = await import("esbuild");
  const { Miniflare, convertV4MiniflareOptions } = await import("miniflare");
  const { unstable_splitSqlQuery } = await import("wrangler");
  const { outputFiles } = await build({
    stdin: {
      contents: `import {handlePlatform} from "./worker/platform/api.ts";
        export default { fetch(req,env){ ${intercept} return handlePlatform(req,env)} }`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: "esm",
    write: false,
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      script: outputFiles[0].text,
      modules: true,
      compatibilityDate: "2026-12-11",
      d1Databases: ["DB"],
      r2Buckets: ["MEDIA"],
      bindings: { LANDFORM_INVITES: invitations },
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  const bucket = await mf.getR2Bucket("MEDIA");
  const ctx = service(t, db);
  ctx.env.MEDIA = bucket;
  for (const statement of unstable_splitSqlQuery(migration)) await db.prepare(statement).run();
  const owner = await ctx.login(11, "field-owner");
  const editor = await ctx.login(12, "field-editor");
  const { user } = await ctx.api("GET me", editor);
  const { project } = await ctx.api("POST projects", owner, study(), 201);
  const path = "projects/" + project.id;
  const scope = { "X-Project-Id": project.id, "X-Project-Revision": "1" };
  const share = (role) => ctx.api("PUT " + path + "/members", owner, { handle: user.handle, role });
  const upload = async (file, headers, expected = 200, body = file.data) => {
    const res = await mf.dispatchFetch(origin + "/api/v1/media/" + file.ref.fileId, {
      method: "POST",
      headers: { "Content-Type": file.ref.mime, ...headers },
      body,
    });
    const reply = await res.json();
    assert.equal(res.status, expected, "Upload " + JSON.stringify(reply));
    if (expected === 200) assert.deepEqual(reply, { ok: true });
  };
  const download = async (file, headers, status = 200, base = path) => {
    const res = await mf.dispatchFetch(origin + "/api/v1/" + base + "/media/" + file.ref.fileId, { headers });
    assert.equal(res.status, status);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.match(res.headers.get("cache-control"), /no-store/);
    if (res.ok) assert.equal(res.headers.get("content-type"), file.ref.mime);
    return res;
  };
  const row = (file) => db.prepare("SELECT * FROM project_media WHERE id=?").bind(file.ref.fileId).first();
  return { ...ctx, db, bucket, owner, editor, user, path, scope, share, upload, download, row };
}

function attachment(video = false, length = 128) {
  const data = Buffer.alloc(length, 1);
  if (video) data.write("ftypisom", 4);
  else data.set([255, 216, 255]);
  const ref = {
    fileId: crypto.randomUUID(),
    bytes: data.length,
    kind: video ? "video" : "image",
    mime: video ? "video/mp4" : "image/jpeg",
  };
  return { data, ref };
}

test("private files require a current member and an immutable, property-scoped browser upload", async (t) => {
  const { owner, editor, user, api, path, scope, share, upload, download, row, bucket } =
    await mediaService(t);
  const file = attachment(true, 256 * 1024);
  const writer = { ...editor, ...scope };
  const mark = { ...annotation(), media: [file.ref] };
  const route = path + "/annotations";
  await upload(file, { origin }, 401);
  await upload(file, { ...owner, origin: "https://other.test" }, 403);
  await upload(file, { cookie: owner.cookie }, 403);
  await upload(file, { ...owner, "X-Project-Id": scope["X-Project-Id"] }, 400);
  await upload(file, { ...owner, "X-Project-Revision": "1" }, 400);
  await upload(file, { ...owner, ...scope, "X-Project-Revision": "2" }, 409);
  await upload(file, writer, 404);
  await share("viewer");
  await upload(file, writer, 403);
  await share("editor");
  const { deviceCode, userCode } = await api("POST pair/start", {}, {});
  await api("POST pair/approve", editor, { userCode });
  const { accessToken } = await api("POST pair/poll", {}, { deviceCode });
  const device = { authorization: "Bearer " + accessToken };
  await upload(file, { ...device, ...scope }, 403);
  await upload(file, writer);
  const staged = await row(file);
  assert.ok(staged.expires && !staged.mark);
  assert.equal(
    Buffer.from(staged.digest, "base64").toString("hex"),
    createHash("sha256").update(file.data).digest("hex"),
  );
  assert.notEqual(staged.object_key, file.ref.fileId);
  await upload(file, writer);
  await upload(file, writer, 409, Buffer.from(file.data).fill(0, 64));
  await upload(file, editor, 409);
  await upload(file, { ...owner, ...scope }, 409);
  assert.equal((await bucket.list()).objects.length, 1);
  await download(file, owner, 404);
  await download(file, editor, 404);
  await api("POST " + route, device, mark, 409);
  await api("POST " + route, owner, mark, 409);
  await api("POST " + route, editor, { ...mark, media: [{ ...file.ref, bytes: 1 }] }, 409);
  await api("POST " + route, editor, { ...mark, media: [{ ...file.ref, mime: "video/webm" }] }, 409);
  await api("POST " + route, editor, { ...mark, media: [file.ref, file.ref] }, 400);
  const other = (await api("POST projects", editor, study(), 201)).project;
  await api("POST projects/" + other.id + "/annotations", editor, mark, 409);
  const { revision, ...draft } = mark;
  await api("POST projects", editor, { ...study(), drafts: { layers: [], annotations: [draft] } }, 409);
  assert.equal((await api("GET projects", editor)).projects.length, 2);
  assert.equal((await row(file)).mark, null);
  await api("POST " + route, editor, mark);
  await api("POST " + route, editor, mark);
  await upload(file, writer);
  await api("POST " + route, editor, { ...mark, id: crypto.randomUUID() }, 409);
  await api("POST projects/" + other.id + "/annotations", editor, mark, 409);
  assert.equal((await row(file)).mark, mark.id);
  assert.equal((await row(file)).expires, null);
  const room = await api("GET " + path + "/room", editor);
  assert.deepEqual(room.annotations[0].media, [file.ref]);
  await api("PUT " + route + "/" + mark.id, owner, { ...mark, version: 1, note: "Gate video" });
  await download(file, {}, 401);
  await download(file, editor, 404, "projects/" + other.id);
  await download(file, { ...owner, "Sec-Fetch-Site": "cross-site" }, 403);
  await share("viewer");
  const full = await download(file, device);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), file.data);
  assert.equal(full.headers.get("accept-ranges"), "bytes");
  for (const [range, start, end] of [
    ["1-9", 1, 10],
    ["-7", file.data.length - 7, file.data.length],
    ["24-", 24, file.data.length],
    ["2-999999", 2, file.data.length],
  ]) {
    const res = await download(file, { ...editor, Range: "bytes=" + range }, 206);
    assert.equal(res.headers.get("Content-Range"), `bytes ${start}-${end - 1}/${file.data.length}`);
    assert.equal(Number(res.headers.get("Content-Length")), end - start);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), file.data.subarray(start, end));
  }
  for (const range of ["9-2", "-0", "999999-", "0-1,3-4", "-", "abc"]) {
    const res = await download(file, { ...editor, Range: "bytes=" + range }, 416);
    assert.equal(res.headers.get("Content-Range"), "bytes */" + file.data.length);
  }
  await api("DELETE " + path + "/members/" + user.id, owner);
  await download(file, editor, 404);
  await download(file, device, 404);
  await upload(file, writer, 404);
  await api("PUT " + route + "/" + mark.id, owner, { ...mark, version: 2, media: [] });
  await download(file, owner, 404);
  await upload(file, { ...owner, ...scope }, 409);
  assert.equal(await row(file), null);
});

test("first-save files stay separate from the snapshot, expire when abandoned and clean up with their marks", async (t) => {
  const { api, env, db, bucket, owner, editor, path, scope, upload, row, download } = await mediaService(t);
  const photo = attachment(),
    other = attachment(true),
    abandoned = attachment();
  await upload(photo, owner);
  await upload(other, owner);
  await upload(abandoned, owner);
  const { revision, ...draft } = annotation();
  const data = {
    ...study(),
    drafts: { layers: [], annotations: [{ ...draft, media: [photo.ref, other.ref] }] },
  };
  await api("POST projects", editor, data, 409);
  await api(
    "POST projects",
    owner,
    {
      ...data,
      drafts: {
        layers: [],
        annotations: [...data.drafts.annotations, { ...draft, id: crypto.randomUUID(), media: [photo.ref] }],
      },
    },
    400,
  );
  await api("POST " + path + "/annotations", owner, { ...draft, revision, media: [photo.ref] }, 409);
  const { project } = await api("POST projects", owner, data, 201);
  const base = "projects/" + project.id;
  assert.deepEqual((await api("GET " + base, owner)).snapshot, study().snapshot);
  assert.deepEqual(await api("GET " + base + "/scene", owner), study().scene);
  assert.deepEqual((await api("GET " + base + "/room", owner)).annotations[0].media, [photo.ref, other.ref]);
  await api("POST projects", owner, data, 409);
  assert.equal((await api("GET projects", owner)).projects.length, 2);
  await download(photo, owner, 404);
  const response = await download(photo, owner, 200, base);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), photo.data);
  await db.prepare("UPDATE project_media SET expires=0 WHERE id=?").bind(abandoned.ref.fileId).run();
  const expired = { ...study(), drafts: { layers: [], annotations: [{ ...draft, media: [abandoned.ref] }] } };
  await api("POST projects", owner, expired, 409);
  const pendingKey = (await row(abandoned)).object_key;
  await assert.rejects(
    expireSessions({
      ...env,
      MEDIA: {
        delete: async () => {
          throw Error("R2 offline");
        },
      },
    }),
    /R2 offline/,
  );
  assert.equal(await row(abandoned), null);
  assert.ok(await bucket.head(pendingKey));
  await upload(abandoned, owner);
  const retry = await row(abandoned);
  assert.notEqual(retry.object_key, pendingKey);
  assert.ok(retry.expires > Date.now() + 23 * 3600000 && retry.expires <= Date.now() + 24 * 3600000);
  await expireSessions(env);
  assert.equal(await bucket.head(pendingKey), null);
  assert.ok(await bucket.head(retry.object_key));
  await expireSessions(env, retry.expires);
  assert.equal(await bucket.head(retry.object_key), null);
  assert.equal((await bucket.list()).objects.length, 2);
  const oldVideo = (await row(other)).object_key;
  const mark = {
    ...draft,
    revision,
    media: [photo.ref, { kind: "link", url: "https://field.example.test/gate" }],
  };
  await api("PUT " + base + "/annotations/" + mark.id, owner, { ...mark, version: 1 });
  await download(other, owner, 404, base);
  await expireSessions(env);
  assert.equal(await bucket.head(oldVideo), null);
  assert.ok(await row(photo));
  await api("DELETE " + base + "/annotations/" + mark.id, owner, { version: 2, revision });
  await download(photo, owner, 404, base);
  assert.equal(await row(photo), null);
  assert.equal(await db.prepare("SELECT count(*) FROM retired_media").first("count(*)"), 2);
  await api("DELETE " + base, owner, { revision });
  const scoped = { ...owner, ...scope };
  await upload(photo, scoped);
  await upload(other, scoped);
  await api("POST " + path + "/annotations", owner, mark);
  await api("DELETE " + path, owner, { revision });
  await download(photo, owner, 404);
  assert.equal(await row(other), null);
  assert.equal(await row(photo), null);
  assert.equal(await db.prepare("SELECT count(*) FROM retired_media").first("count(*)"), 0);
  await expireSessions(env);
  assert.equal((await bucket.list()).objects.length, 0);
  assert.equal(await db.prepare("SELECT count(*) FROM media_cleanup").first("count(*)"), 0);
});

test("media limits, container validation, revision changes and quota checks fence the write", async (t) => {
  const { api, db, env, owner, editor, path, scope, share, upload, row, bucket } = await mediaService(t);
  const { MEDIA_MAX_FILE, MEDIA_MAX_TOTAL } = await import("../shared/mark-media.ts");
  const file = attachment(),
    second = attachment(),
    third = attachment();
  const writer = { ...editor, ...scope };
  const mark = { ...annotation(), media: [file.ref] };
  const route = path + "/annotations";
  await share("editor");
  await upload(file, { ...writer, "Content-Type": "image/svg+xml" }, 415);
  await upload(file, { ...writer, "Content-Type": "image/png" }, 415);
  await upload(file, writer, 415, Buffer.alloc(file.data.length));
  await upload(file, writer, 415, Buffer.of(255));
  // A loopback socket can close with EPIPE while the client is still writing
  // the rejected body. Check the early response and unread body in-process.
  const oversized = new Request(origin + "/api/v1/media/" + file.ref.fileId, {
    method: "POST",
    headers: { ...writer, "Content-Length": String(MEDIA_MAX_FILE + 1), "Content-Type": file.ref.mime },
    body: Buffer.alloc(MEDIA_MAX_FILE + 1),
  });
  assert.equal((await handlePlatform(oversized, env)).status, 413);
  assert.equal(oversized.bodyUsed, false);
  assert.equal(await row(file), null);
  assert.deepEqual((await bucket.list()).objects, []);
  const noBucket = await handlePlatform(
    new Request(origin + "/api/v1/media/" + file.ref.fileId, {
      method: "POST",
      headers: { ...writer, "Content-Length": String(file.data.length), "Content-Type": "image/jpeg" },
      body: file.data,
    }),
    { ...env, MEDIA: undefined },
  );
  assert.equal(noBucket.status, 503);
  await upload(file, writer);
  const staged = await row(file);
  // Simulate existing files at the exact quota without uploading 96 MiB.
  const setBytes = (value) =>
    db.prepare("UPDATE project_media SET bytes=? WHERE id=?").bind(value, file.ref.fileId).run();
  await setBytes(MEDIA_MAX_TOTAL);
  await upload(second, writer, 413);
  await setBytes(staged.bytes);
  await share("viewer");
  await api("POST " + route, editor, mark, 403);
  await share("editor");
  await api("POST " + route, editor, mark);
  await upload(second, writer);
  const next = { ...annotation(), media: [second.ref] };
  await setBytes(MEDIA_MAX_TOTAL - second.data.length + 1);
  await api("POST " + route, editor, next, 409);
  assert.equal((await row(second)).mark, null);
  await setBytes(MEDIA_MAX_TOTAL - second.data.length);
  await api("POST " + route, editor, next);
  await setBytes(staged.bytes);
  await upload(third, writer);
  const put = { ...mark, version: 1, media: [third.ref] };
  await api("PUT " + route + "/" + mark.id, editor, { ...put, version: 2 }, 409);
  assert.equal((await row(file)).mark, mark.id);
  assert.equal((await row(third)).mark, null);
  await api("PUT " + path, owner, { name: "Second save", notes: "", revision: 1 });
  await api("PUT " + route + "/" + mark.id, editor, { ...put, revision: 2 }, 409);
  await api("PUT " + route + "/" + mark.id, editor, { ...mark, version: 1, revision: 2 });
  await upload(third, writer, 409);
  await upload(third, { ...writer, "X-Project-Revision": "2" }, 409);
  await upload(attachment(), { ...writer, "X-Project-Revision": "2" });
});

test("unfinished and revoked uploads stay private and only one mark can consume a file", async (t) => {
  // Pause between completion of the private object write and publication of
  // the digest. Change membership deterministically without timeouts.
  const { api, request, env, bucket, owner, editor, path, scope, share, upload, row } = await mediaService(
    t,
    `
    const fault = req.headers.get("X-Test-Fault");
    if (fault) {
      const {MEDIA,DB} = env;
      env = {...env, MEDIA:{async put(...args) {
        const object = await MEDIA.put(...args);
        if (fault === "interrupt") throw Error("interrupted");
        await DB.prepare("DELETE FROM members WHERE project=?").bind(req.headers.get("X-Project-Id")).run();
        return object;
      }}};
    }`,
  );
  const file = attachment();
  const writer = { ...editor, ...scope };
  await share("editor");
  await upload(file, { ...writer, "X-Test-Fault": "interrupt" }, 503);
  assert.equal(await row(file), null);
  await upload(file, { ...writer, "X-Test-Fault": "revoke" }, 409);
  assert.equal(await row(file), null);
  await api("GET " + path + "/room", editor, undefined, 404);
  await share("editor");
  await upload(file, writer);
  await expireSessions(env);
  const staged = await row(file);
  assert.deepEqual(
    (await bucket.list()).objects.map((o) => o.key),
    [staged.object_key],
  );
  const save = () => request("POST " + path + "/annotations", editor, { ...annotation(), media: [file.ref] });
  const results = await Promise.all([save(), save()]);
  assert.deepEqual(results.map((res) => res.status).sort(), [200, 409]);
  const room = await api("GET " + path + "/room", owner);
  assert.equal(room.annotations.length, 1);
  assert.equal((await row(file)).mark, room.annotations[0].id);
});
