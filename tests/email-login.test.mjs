import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";
import { handlePlatform, expireSessions } from "../worker/platform/api.ts";

const origin = "https://planner.test";
const address = "orchard+owner@example.test";
const alias = "pasture@example.test";
const invite = (emails) => ({ subject: "email:" + crypto.randomUUID(), emails });
const minute = 60_000;
const day = minute * 1440;

// Use the actual migrations and D1 statement semantics. The only mail
// transport is this in-memory outbox. No OAuth or email network calls.
async function fixture(t, invites = [invite([address, alias])]) {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      script: "export default {fetch(){throw Error('unexpected request')}}",
      modules: true,
      compatibilityDate: "2026-12-11",
      d1Databases: ["DB"],
    }),
  );
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database("DB");
  const directory = new URL("../migrations/", import.meta.url);
  for (const name of (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort()) {
    const sql = await readFile(new URL(name, directory), "utf8");
    await DB.batch(unstable_splitSqlQuery(sql).map((part) => DB.prepare(part)));
  }
  const outbox = [];
  const env = {
    DB,
    LANDFORM_INVITES: JSON.stringify(invites),
    EMAIL_FROM: "beta@example.test",
    EMAIL_SECRET: crypto.randomUUID() + crypto.randomUUID(),
    EMAIL: {
      async send(message) {
        outbox.push(message);
      },
    },
  };
  const request = async (path, body, headers = {}) => {
    const req = new Request(origin + "/api/v1/" + path, {
      method: body ? "POST" : "GET",
      headers: { origin, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    const jobs = [];
    const res = await handlePlatform(req, env, () => assert.fail("Unexpected provider"), {
      waitUntil(work) {
        jobs.push(work);
      },
    });
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    if (res.status === 202) assert.equal(jobs.length, 1);
    await Promise.all(jobs);
    return res;
  };
  const start = async (email = address) => {
    const res = await request("email/start", { email });
    assert.equal(res.status, 202);
    assert.equal(res.headers.has("set-cookie"), false);
    const body = await res.json();
    assert.deepEqual(Object.keys(body), ["challenge"]);
    assert.match(body.challenge, /^[a-f0-9-]{36}$/);
    return body.challenge;
  };
  const verify = (challenge, code, email = address) => request("email/verify", { challenge, code, email });
  const lastCode = () => {
    const found = /\b\d{8}\b/.exec(outbox.at(-1).text);
    assert.ok(found);
    return found[0];
  };
  const advance = (ms) => DB.prepare("UPDATE email_challenges SET created=created-?").bind(ms).run();
  const count = async () => DB.prepare("SELECT count(*) AS n FROM email_challenges").first("n");
  return { env, DB, outbox, request, start, verify, lastCode, advance, count };
}

test("invited and unknown addresses receive identical public challenges, and only verified aliases share a profile", async (t) => {
  const { request, start, verify, lastCode, count, outbox, DB, env } = await fixture(t);
  const demo = await (await request("me")).json();
  assert.deepEqual(demo, { access: "demo", user: null, emailLoginEnabled: true, loginEnabled: false });
  assert.equal((await request("projects")).status, 401);
  const stranger = "visitor@example.test";
  const unknown = await start(stranger);
  assert.equal(outbox.length, 0);
  assert.equal(await count(), 0);
  const invited = await start("  ORCHARD+OWNER@EXAMPLE.TEST ");
  assert.notEqual(unknown, invited);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].to, address);
  const code = lastCode();
  const challenge = await DB.prepare("SELECT * FROM email_challenges").first();
  assert.equal(challenge.challenge, invited);
  assert.match(challenge.mailbox, /^[A-Za-z0-9+/]{43}=$/);
  assert.match(challenge.proof, /^[A-Za-z0-9+/]{43}=$/);
  assert.notEqual(challenge.proof, challenge.mailbox);
  const rejected = await verify(unknown, code, stranger);
  const mismatch = await verify(invited, code, alias);
  assert.equal(rejected.status, 401);
  assert.equal(mismatch.status, 401);
  assert.deepEqual(await rejected.json(), await mismatch.json());
  const attempts = await Promise.all([verify(invited, code), verify(invited, code)]);
  assert.deepEqual(attempts.map((res) => res.status).sort(), [200, 401]);
  const granted = attempts.find((res) => res.ok);
  assert.deepEqual(await granted.json(), { signedIn: true });
  const cookie = granted.headers.get("set-cookie");
  assert.match(cookie, /^__Host-lf=[\w-]{43}; Max-Age=\d+; Secure; HttpOnly; SameSite=Lax; Path=\/$/);
  const headers = { cookie: cookie.split(";")[0] };
  const me = await (await request("me", undefined, headers)).json();
  assert.equal(me.access, "full");
  assert.equal((await request("projects", undefined, headers)).status, 200);
  assert.equal((await verify(invited, code)).status, 401);
  assert.equal(await DB.prepare("SELECT count(*) FROM sessions").first("count(*)"), 1);
  const other = await start(alias);
  const second = await verify(other, lastCode(), alias);
  assert.equal(second.status, 200);
  const same = await request("me", undefined, { cookie: second.headers.get("set-cookie").split(";")[0] });
  assert.deepEqual(await same.json(), me);
  assert.match(me.user.handle, /^lf-[a-f0-9-]{36}$/);
  const profile = await DB.prepare("SELECT * FROM profiles").first();
  assert.doesNotMatch(JSON.stringify({ me, profile }), /orchard|pasture|@/i);
  const [original] = JSON.parse(env.LANDFORM_INVITES);
  env.LANDFORM_INVITES = JSON.stringify([{ ...original, emails: [alias] }, invite([address])]);
  assert.equal((await request("projects", undefined, headers)).status, 401);
  env.LANDFORM_INVITES = JSON.stringify([invite([alias])]);
  assert.equal((await request("projects", undefined, headers)).status, 401);
});

test("guess limit, ten-minute expiry, removed aliases and reassignment block old proofs", async (t) => {
  const { start, verify, lastCode, DB, env, advance } = await fixture(t);
  const id = await start();
  const code = lastCode();
  const wrong = (code[0] === "0" ? "1" : "0") + code.slice(1);
  for (let i = 0; i < 5; i++) assert.equal((await verify(id, wrong)).status, 401);
  assert.equal((await verify(id, code)).status, 401);
  assert.equal(await DB.prepare("SELECT attempts FROM email_challenges").first("attempts"), 5);
  await advance(minute);
  const expired = await start();
  await advance(10 * minute);
  assert.equal((await verify(expired, lastCode())).status, 401);
  const removed = await start();
  const [account] = JSON.parse(env.LANDFORM_INVITES);
  env.LANDFORM_INVITES = JSON.stringify([{ ...account, emails: [alias] }]);
  assert.equal((await verify(removed, lastCode())).status, 401);
  env.LANDFORM_INVITES = JSON.stringify([invite([address])]);
  assert.equal((await verify(removed, lastCode())).status, 401);
  assert.equal(await DB.prepare("SELECT count(*) AS n FROM sessions").first("n"), 0);
});

test("failed delivery invalidates its code, retains the reservation and never exposes the provider error", async (t) => {
  const { start, verify, lastCode, DB, env, outbox, count } = await fixture(t);
  const warnings = t.mock.method(console, "warn", () => {});
  env.EMAIL.send = async (message) => {
    outbox.push(message);
    throw Error("delivery rejected for " + message.to);
  };
  const challenge = await start();
  assert.equal((await verify(challenge, lastCode())).status, 401);
  assert.equal(await DB.prepare("SELECT proof FROM email_challenges").first("proof"), null);
  await start();
  assert.equal(await count(), 1);
  assert.equal(outbox.length, 1);
  assert.equal(warnings.mock.callCount(), 1);
  assert.doesNotMatch(warnings.mock.calls[0].arguments.join(" "), /@|provider|\d{8}/);
});

test("parallel requests share cooldown and rolling mailbox and site budgets, with one-day cleanup", async (t) => {
  const emails = Array.from({ length: 21 }, (_, i) => "field" + i + "@example.test");
  const { start, DB, env, outbox, advance, count } = await fixture(t, [invite([address, ...emails])]);
  await Promise.all([start(), start(address.toUpperCase()), start()]);
  assert.equal(outbox.length, 1);
  for (let i = 1; i <= 6; i++) {
    await advance(minute);
    await start();
  }
  assert.equal(outbox.length, 6);
  await Promise.all(emails.map(start));
  assert.equal(outbox.length, 25);
  assert.equal(await count(), 25);
  await expireSessions(env, Date.now() + 10 * minute);
  assert.equal(await DB.prepare("SELECT count(proof) AS n FROM email_challenges").first("n"), 0);
  assert.equal(await count(), 25);
  await advance(minute);
  await start();
  assert.equal(outbox.length, 25);
  await advance(day);
  const previous = env.EMAIL_SECRET;
  delete env.EMAIL_SECRET;
  await expireSessions(env);
  env.EMAIL_SECRET = previous;
  assert.equal(await count(), 0);
  await start();
  assert.equal(outbox.length, 26);
});

test("email starts and confirmations require same-origin JSON, rate limits and a configured sender", async (t) => {
  const { request, outbox, env } = await fixture(t);
  for (const route of ["email/start", "email/verify"]) {
    const body = { email: address };
    assert.equal((await request(route, body, { origin: "https://elsewhere.test" })).status, 403);
    assert.equal((await request(route, body, { authorization: "Bearer invalid" })).status, 403);
    assert.equal((await request(route, body, { "content-type": "text/plain" })).status, 415);
    env.IDENTITY_RATE = { limit: async () => ({ success: false }) };
    assert.equal((await request(route, body)).status, 429);
    delete env.IDENTITY_RATE;
  }
  assert.equal((await request("email/start", { email: "invalid" })).status, 400);
  assert.equal((await request("email/start", { email: address, subject: "1" })).status, 400);
  delete env.EMAIL;
  assert.equal((await request("me")).status, 200);
  assert.equal((await (await request("me")).json()).emailLoginEnabled, false);
  assert.equal((await request("email/start", { email: address })).status, 503);
  assert.equal(outbox.length, 0);
});

test("shared and retired aliases route only to the private inbox and share its limits", async (t) => {
  const retired = "former@old.example";
  const shared = "shared@family.example";
  const account = { ...invite([address]), lookupOnly: [retired, shared] };
  const { env, outbox, request, start, verify, lastCode, advance } = await fixture(t, [account]);
  const challenge = await start(retired);
  assert.equal(outbox[0].to, address);
  assert.ok(!JSON.stringify(outbox).includes(retired));
  const code = lastCode();
  await start(shared);
  await start(address);
  assert.equal(outbox.length, 1);
  assert.equal((await verify(challenge, code, address)).status, 401);
  assert.equal((await verify(challenge, code, retired)).status, 200);
  await advance(minute);
  const again = await start(shared);
  assert.equal(outbox[1].to, address);
  env.LANDFORM_INVITES = JSON.stringify([{ ...account, emails: [alias] }]);
  assert.equal((await verify(again, lastCode(), shared)).status, 401);
  for (const invalid of [[account, invite([retired])], [{ ...account, emails: [] }]]) {
    env.LANDFORM_INVITES = JSON.stringify(invalid);
    assert.equal((await (await request("me")).json()).emailLoginEnabled, false);
  }
});
