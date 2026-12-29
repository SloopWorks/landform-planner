import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";
import { liveFrameSchema, liveInputSchema } from "../shared/live.ts";
import { credential, nonce } from "../worker/platform/sessions.ts";

const origin = "https://planner.test";
const project = crypto.randomUUID();
const path = "/projects/" + project;
const view = { x: 30, y: 20, yaw: -20, zoom: 1, relief: 2, hidden: [""] };
const point = [15, 10, 760];

async function service(t) {
  const entry = await build({
    entryPoints: ["worker/index.mjs"],
    external: ["node:crypto"],
    bundle: true,
    format: "esm",
    write: false,
  });
  const bindings = {
    LANDFORM_INVITES: JSON.stringify(["1", "2", "3"].map((subject) => ({ subject, emails: [] }))),
  };
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      script: entry.outputFiles[0].text,
      modules: true,
      compatibilityDate: "2026-12-11",
      compatibilityFlags: ["nodejs_compat"],
      bindings,
      d1Databases: ["DB"],
      durableObjects: { LIVE: { className: "LiveTabletop", useSQLite: true } },
      outboundService: () => {
        throw Error("Unexpected request");
      },
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  for (const file of (await readdir("migrations")).filter((s) => s.endsWith(".sql")).sort()) {
    const statements = unstable_splitSqlQuery(await readFile("migrations/" + file, "utf8"));
    await db.batch(statements.map((sql) => db.prepare(sql)));
  }
  const [owner, member, other] = await Promise.all(
    ["1", "2", "3"].map(async (subject) => {
      const id = crypto.randomUUID();
      await db
        .prepare("INSERT INTO profiles(id,github_id,handle,name) VALUES(?,?,?,?)")
        .bind(id, subject, "river" + subject, "River " + subject)
        .run();
      return id;
    }),
  );
  await db
    .prepare(
      "INSERT INTO projects(id,owner,name,notes,updated,nonce,width,height,frame) VALUES(?,?,'Demo','',0,'a',100,80,'frame')",
    )
    .bind(project, owner)
    .run();
  await db.prepare("INSERT INTO members VALUES(?,?,'editor')").bind(project, member).run();
  async function login(id, kind = "web", ms = 60000) {
    const raw = nonce();
    await db
      .prepare("INSERT INTO sessions VALUES(?,?,?,?)")
      .bind(await credential(bindings, raw), id, kind, Date.now() + ms)
      .run();
    return kind === "web" ? { origin, cookie: "__Host-lf=" + raw } : { authorization: "Bearer " + raw };
  }
  const request = (url, options) => mf.dispatchFetch(origin + "/api/v1" + url, options);
  const upgrade = (headers, suffix = "?revision=1") =>
    request(path + "/live" + suffix, { headers: { upgrade: "websocket", ...headers } });
  async function open(headers) {
    const response = await upgrade(headers);
    assert.equal(response.status, 101);
    if (headers["sec-websocket-protocol"])
      assert.equal(response.headers.get("sec-websocket-protocol"), headers["sec-websocket-protocol"]);
    const socket = response.webSocket;
    const events = [];
    let notify;
    socket.addEventListener("message", (ev) => {
      events.push(liveFrameSchema.parse(JSON.parse(ev.data)));
      notify?.();
    });
    socket.addEventListener("close", (ev) => {
      events.push({ type: "close", code: ev.code });
      notify?.();
    });
    socket.accept();
    t.after(() => {
      if (socket.readyState === 1) socket.close();
    });
    async function next(type) {
      const start = Error(type);
      const controller = AbortSignal.timeout(3500);
      while (!events.some((e) => e.type === type)) {
        await new Promise((resolve, reject) => {
          controller.onabort = () => reject(start);
          notify = resolve;
        });
      }
      controller.onabort = null;
      return events.splice(
        events.findIndex((e) => e.type === type),
        1,
      )[0];
    }
    const roster = await next("roster");
    socket.send(JSON.stringify({ type: "ping" }));
    await next("pong");
    return { socket, roster, next, events, send: (data) => socket.send(JSON.stringify(data)) };
  }
  async function write(headers, method, url, body) {
    const result = await request(url, {
      headers: { ...headers, "Content-Type": "application/json" },
      method,
      body: JSON.stringify(body),
    });
    assert.ok(result.ok, method + " " + url + " returned " + result.status);
    return result.json();
  }
  return { login, upgrade, open, write, owner, member, other, db, request };
}

test("live room binds one presenter per cycle and broadcasts only authorized changes", async (t) => {
  const { login, upgrade, open, write, owner, member, other, db } = await service(t);
  const web = await login(owner),
    paired = await login(owner, "quest"),
    editor = await login(member);
  assert.equal((await upgrade({})).status, 401);
  assert.equal((await upgrade({ cookie: web.cookie })).status, 403);
  assert.equal((await upgrade({ ...web, origin: "https://elsewhere.test" })).status, 403);
  assert.equal((await upgrade(await login(other))).status, 404);
  assert.equal((await upgrade(web, "?revision=2")).status, 409);
  assert.equal((await upgrade(web, "?revision=1&extra=1")).status, 400);
  const a = await open(web);
  const b = await open(paired);
  const both = await a.next("roster");
  assert.equal(both.peers.length, 2);
  assert.notEqual(a.roster.self, b.roster.self);
  assert.deepEqual(both.peers.map((p) => p.device).sort(), ["quest", "web"]);
  assert.ok(both.peers.every((p) => p.user === owner));
  assert.equal(both.presenter, null);
  a.send({ type: "present" });
  const start = await b.next("roster");
  assert.equal(start.presenter, a.roster.self);
  assert.ok(start.epoch);
  b.send({ type: "present" });
  assert.equal((await b.next("roster")).presenter, a.roster.self);
  const motion = { type: "motion", point, view, sketch: [point, [40, 40, 761]] };
  a.send(motion);
  assert.deepEqual(await b.next("motion"), { ...motion, id: a.roster.self });
  a.send({ type: "motion", point: null, sketch: null });
  assert.equal((await b.next("motion")).sketch, null);
  a.send({ type: "stop" });
  assert.equal((await b.next("roster")).presenter, null);
  a.send({ type: "present" });
  assert.notEqual((await b.next("roster")).epoch, start.epoch);
  await write(web, "POST", path + "/layers", { revision: 1, name: "Orchard" });
  assert.deepEqual(await b.next("refresh"), { type: "refresh" });
  const c = await open(editor);
  await write(web, "PUT", path + "/members", { handle: "river2", role: "viewer" });
  assert.equal((await c.next("close")).code, 4410);
  const d = await open(editor);
  d.send({ type: "motion", sketch: [point] });
  assert.equal((await d.next("close")).code, 4400);
  const e = await open(editor);
  await write(web, "DELETE", path + "/members/" + member, {});
  assert.equal((await e.next("close")).code, 4403);
  assert.equal((await upgrade(editor)).status, 404);
  await write(web, "POST", "/unpair", {});
  assert.equal((await b.next("close")).code, 4401);
  assert.equal((await db.prepare("SELECT count(*) n FROM presence").first()).n, 0);
  await write(web, "PUT", path, { name: "Updated", revision: 1, notes: "" });
  assert.equal((await a.next("close")).code, 4409);
});

test("live data stays bounded, typed, session-scoped and separate from persisted data", async (t) => {
  const { login, open, owner, member, write } = await service(t);
  const web = await login(owner);
  const peer = await open(web);
  for (const payload of [
    { type: "motion", point: [120, 10, 0] },
    { type: "motion", point, room: [3, 0, 7] },
    { type: "motion", sketch: Array(33).fill(point) },
    { type: "motion", view },
    { type: "motion", point, author: owner },
    { type: "motion", note: "x".repeat(9000) },
  ]) {
    const session = await open(web);
    session.send(payload);
    assert.equal((await session.next("close")).code, 4400);
  }
  assert.ok(!peer.events.some((e) => e.type === "motion"));
  const noisy = await open(web);
  for (let i = 0; i < 50; i++) noisy.send({ type: "motion", point });
  assert.equal((await noisy.next("close")).code, 4429);
  const brief = await open(await login(member, "quest", 1200));
  await new Promise((resolve) => setTimeout(resolve, 1300));
  brief.send({ type: "ping" });
  assert.equal((await brief.next("close")).code, 4401);
  await write(web, "POST", "/logout", {});
  assert.equal((await peer.next("close")).code, 4401);
});

test("presenter departure releases the slot and the next visit has no inherited view", async (t) => {
  const { open, login, owner, member } = await service(t);
  const desktop = await login(owner);
  const a = await open(desktop);
  const b = await open(await login(member, "quest"));
  a.send({ type: "present" });
  const old = await b.next("roster");
  a.socket.close(1000);
  const alone = await b.next("roster");
  assert.equal(alone.peers.length, 1);
  assert.equal(alone.epoch, null);
  assert.equal(alone.presenter, null);
  b.send({ type: "present" });
  const start = await b.next("roster");
  assert.notEqual(start.epoch, old.epoch);
  const again = await open(desktop);
  assert.notEqual(again.roster.self, a.roster.self);
  assert.equal(again.roster.presenter, b.roster.self);
  b.send({ type: "motion", view: { ...view, hidden: ["", crypto.randomUUID()] } });
  assert.deepEqual((await again.next("motion")).view, view);
});

test("live wire rejects unbounded motion and private attributes", () => {
  for (const update of [
    { yaw: 181 },
    { zoom: 0 },
    { relief: 6 },
    { hidden: ["", ""] },
    { hidden: ["bad"] },
    { x: NaN },
    { y: Infinity },
    { roomPose: [0, 0, 0] },
  ])
    assert.equal(liveInputSchema.safeParse({ type: "motion", view: { ...view, ...update } }).success, false);
  assert.equal(liveInputSchema.safeParse({ type: "motion", point, media: [] }).success, false);
  assert.equal(liveInputSchema.safeParse({ type: "motion" }).success, false);
});

test("a stale tab cannot read, join, move or clear presence as a second authorized profile", async (t) => {
  const { login, owner, member, request, write, upgrade, open, db } = await service(t);
  const first = await login(owner);
  const second = await login(member);
  const url = path + "/room";
  const current = { ...second, "X-Landform-Profile": member };
  const active = await write(current, "POST", url, { point });
  assert.deepEqual(
    active.participants.map((p) => p.id),
    [member],
  );
  const stale = { ...second, "X-Landform-Profile": owner, "Content-Type": "application/json" };
  // Listing, copying and staging a resource also need to stay with the
  // initiating profile, even if the new account is a valid project editor.
  assert.equal((await request("/projects", { headers: stale })).status, 401);
  for (const target of ["/projects", "/media/" + crypto.randomUUID()]) {
    const denied = await request(target, { method: "POST", headers: stale, body: "{}" });
    assert.equal(denied.status, 401);
  }
  for (const method of ["GET", "POST", "DELETE"]) {
    const res = await request(url, {
      method,
      headers: stale,
      body: method === "GET" ? undefined : JSON.stringify({ point: [9, 6, 774] }),
    });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).participants, undefined);
    const rows = await db.prepare("SELECT person, point FROM presence").all();
    assert.deepEqual(rows.results, [{ person: member, point: JSON.stringify(point) }]);
  }
  assert.equal((await request(url, { headers: current })).status, 200);
  await write(current, "DELETE", url, {});
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM presence").first()).n, 0);
  const protocol = "landform-live." + owner;
  const headers = { "sec-websocket-protocol": protocol };
  const a = await open({ ...first, ...headers });
  assert.equal((await upgrade({ ...second, ...headers })).status, 401);
  const b = await open({ ...second, "sec-websocket-protocol": "landform-live." + member });
  assert.equal(b.roster.peers.length, 2);
  assert.equal((await a.next("roster")).peers.find((p) => p.id === b.roster.self).user, member);
});
