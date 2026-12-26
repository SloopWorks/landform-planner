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
        all: async () => ({ results: statement.all(...args) }),
        run: async () => ({ meta: statement.run(...args), results: [] }),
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

function service(t) {
  const env = {
    DB: localD1(t),
    GITHUB_CLIENT_ID: "client",
    GITHUB_CLIENT_SECRET: "fixture",
    LANDFORM_INVITES: JSON.stringify(["1", "2", "11", "12"].map((subject) => ({ subject, emails: [] }))),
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
  await api("POST " + marks, guest, mark);
  await api("DELETE " + marks + "/" + mark.id, owner);
  await api("PUT " + path, guest, { name: "Saved", notes: "Different", revision: 1 });
  await api("POST " + marks, guest, annotation(), 409);
  await api("POST " + marks, guest, { ...annotation(), revision: 2 });
  await api("DELETE " + path, guest, { revision: 2 }, 403);
  await api("DELETE " + path, owner, { revision: 1 }, 409);
  await api("DELETE " + path, owner, { revision: 2 });
  await api("GET " + path, owner, undefined, 404);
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
