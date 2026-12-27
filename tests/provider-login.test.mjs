import assert from "node:assert/strict";
import test from "node:test";
import { handlePlatform, expireSessions } from "../worker/platform/api.ts";
import { apple, google, origin, owner, peer, providerWorker } from "./helpers/provider-worker.mjs";

const formType = "application/x-www-form-urlencoded";
const failed = "/?signin=failed#workspace";
const restricted = "/?signin=restricted#workspace";
const conflict = "/?signin=conflict#workspace";
const done = "/?signin=done";
const relay = {
  sub: "apple-private",
  email: "relay@privaterelay.appleid.com",
  email_verified: "true",
  is_private_email: true,
};

function redirect(res, destination) {
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), destination);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
}
const cookies = (res) => res.headers.getSetCookie();
const value = (cookie) => cookie.split(";")[0];
function session(res) {
  const issued = cookies(res).find((c) => c.startsWith("__Host-lf="));
  assert.match(issued, /^__Host-lf=[\w-]{43}; Max-Age=\d+; Secure; HttpOnly; SameSite=Lax; Path=\/$/);
  return value(issued);
}
function denied(res, reason) {
  redirect(res, reason);
  assert.ok(!cookies(res).some((c) => c.startsWith("__Host-lf=")));
}

async function fixture(t, overrides) {
  const worker = await providerWorker(t, overrides);
  const { request, grant } = worker;
  async function api(path, headers = {}, data, expected = 200) {
    const res = await request(path, {
      method: data ? "POST" : "GET",
      headers: { origin, "content-type": "application/json", ...headers },
      body: JSON.stringify(data),
    });
    assert.equal(res.status, expected, path);
    return res.json();
  }
  const me = (cookie) => api("me", { cookie });
  const link = (provider, headers) =>
    request("link/" + provider, {
      method: "POST",
      headers: { origin, "content-type": formType, ...headers },
      body: "",
    });
  async function begin(provider, claims, { cookie, target, onExchange } = {}) {
    const res = cookie
      ? await link(provider, { cookie })
      : await request("login/" + provider + (target ? "?returnTo=" + encodeURIComponent(target) : ""));
    assert.equal(res.status, 303);
    const url = new URL(res.headers.get("location"));
    assert.equal(url.searchParams.get("redirect_uri"), origin + "/api/v1/callback/" + provider);
    const stateCookie = cookies(res)[0];
    assert.match(stateCookie, /^__Host-.*; Secure; HttpOnly; SameSite=(Lax|None); Path=\/$/);
    if (provider === "apple") assert.match(stateCookie, /SameSite=None/);
    return { provider, fields: grant(url, claims, onExchange), stateCookie: value(stateCookie), cookie };
  }
  function callback({ provider, fields, stateCookie, cookie }) {
    if (provider === "apple") {
      // The normal web session is SameSite=Lax and absent from this cross-site POST.
      return request("callback/apple", {
        method: "POST",
        headers: { cookie: stateCookie, origin: "https://appleid.apple.com", "content-type": formType },
        body: fields.toString(),
      });
    }
    return request("callback/google?" + fields, {
      headers: { cookie: [stateCookie, cookie].filter(Boolean).join("; ") },
    });
  }
  async function signIn(provider, claims, target) {
    const res = await callback(await begin(provider, claims, { target }));
    redirect(res, target || "/#workspace");
    return session(res);
  }
  async function pair(cookie) {
    const { userCode, deviceCode } = await api("pair/start", {}, {});
    await api("pair/approve", { cookie }, { userCode });
    const { accessToken } = await api("pair/poll", {}, { deviceCode });
    return { authorization: "Bearer " + accessToken };
  }
  return { worker, api, me, link, begin, callback, signIn, pair };
}

// Use the ordinary challenge and delivery code against the same D1 database,
// with only the sender replaced by an in-memory outbox.
async function byEmail(worker, email) {
  let code;
  const env = {
    DB: worker.db,
    ...worker.bindings,
    EMAIL_FROM: "invites@example.test",
    EMAIL: {
      async send(message) {
        code = /\b\d{8}\b/.exec(message.text)?.[0];
      },
    },
  };
  const send = (path, body) =>
    handlePlatform(
      new Request(origin + "/api/v1/email/" + path, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      env,
    );
  const { challenge } = await (await send("start", { email })).json();
  assert.ok(code);
  return session(await send("verify", { challenge, code, email }));
}

test("Google and Apple proofs, email and GitHub all reopen the same private account", async (t) => {
  const { worker, api, me, signIn } = await fixture(t);
  const { request } = worker;
  const demo = await api("me");
  assert.equal(demo.googleLoginEnabled, true);
  assert.equal(demo.appleLoginEnabled, true);
  assert.equal(demo.linkedProviders, undefined);
  const start = await request("login");
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const github = session(
    await request("callback?code=orchard&state=" + state, { headers: { cookie: value(cookies(start)[0]) } }),
  );
  const account = await me(github);
  assert.equal(account.user.handle, "orchard");
  assert.deepEqual(account.linkedProviders, []);
  const email = await byEmail(worker, owner.emails[0]);
  assert.deepEqual(await me(email), account);
  for (const cookie of [
    await signIn("google", { ...google, email: google.email.toUpperCase() }, "/#pair"),
    await signIn("apple", apple, done),
  ]) {
    assert.deepEqual(await me(cookie), account);
    await api("projects", { cookie });
    const logout = await request("logout", {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(logout.status, 200);
    assert.deepEqual(
      cookies(logout)
        .map((line) => line.split("=")[0])
        .sort(),
      ["__Host-lf", "__Host-lf-apple", "__Host-lf-google", "__Host-lf-login"],
    );
    for (const line of cookies(logout)) assert.match(line, /=; Max-Age=0;/);
    await api("projects", { cookie }, undefined, 401);
    assert.equal((await me(cookie)).access, "demo");
  }
  assert.equal(await worker.db.prepare("SELECT count(*) AS n FROM profiles").first("n"), 1);
  assert.equal(await worker.db.prepare("SELECT count(*) AS n FROM provider_links").first("n"), 0);
  assert.doesNotMatch(JSON.stringify(account), /@|google-orchard|apple-orchard|discard-this-token/);
});

test("lookup aliases, unverified mail, third-party mailboxes and Apple form fields never prove an invitation", async (t) => {
  const { worker, begin, callback } = await fixture(t);
  for (const claims of [
    { ...google, email: owner.lookupOnly[0] },
    { ...google, email: "orchard@example.test" },
    { ...google, email_verified: false },
    { ...google, hd: undefined },
    { ...google, hd: "elsewhere.test" },
    { sub: google.sub },
  ])
    denied(await callback(await begin("google", claims)), restricted);
  for (const claims of [relay, { ...apple, email: google.email }, { ...apple, email_verified: "false" }]) {
    const flow = await begin("apple", claims);
    flow.fields.set("user", JSON.stringify({ email: apple.email }));
    denied(await callback(flow), restricted);
  }
  for (const table of ["profiles", "sessions", "provider_links"]) {
    assert.equal(await worker.db.prepare("SELECT count(*) AS n FROM " + table).first("n"), 0);
  }
});

test("transactions require the matching browser, issuer, nonce and one unexpired state", async (t) => {
  const { worker, begin, callback } = await fixture(t);
  const flow = await begin("google", google);
  denied(await callback({ ...flow, stateCookie: "" }), failed);
  denied(await callback({ ...flow, provider: "apple" }), failed);
  const second = await begin("google", google);
  denied(await callback({ ...flow, stateCookie: second.stateCookie }), failed);
  const expired = await begin("apple", apple);
  await worker.db.prepare("UPDATE provider_flows SET expires=0").run();
  denied(await callback(expired), failed);
  assert.equal(worker.outbound.mock.callCount(), 0);
  denied(await callback(await begin("google", { ...google, nonce: "different" })), failed);
  const current = await begin("apple", apple, { target: "//elsewhere.test" });
  const results = await Promise.all([callback(current), callback(current)]);
  const success = results.find((r) => r.headers.get("location") === "/#workspace");
  assert.ok(success);
  session(success);
  denied(
    results.find((r) => r !== success),
    failed,
  );
  assert.equal(await worker.db.prepare("SELECT count(*) AS n FROM sessions").first("n"), 1);
  await expireSessions({ DB: worker.db, ...worker.bindings }, Date.now() + 601000);
  assert.equal(await worker.db.prepare("SELECT count(*) AS n FROM provider_flows").first("n"), 0);
});

test("only Apple accepts a form callback, and cancellation consumes the request without a token call", async (t) => {
  const { worker, begin, callback } = await fixture(t);
  const flow = await begin("apple", apple);
  const form = (provider, origin, type = formType) =>
    worker.request("callback/" + provider, {
      method: "POST",
      headers: { origin, "content-type": type, cookie: flow.stateCookie },
      body: flow.fields.toString(),
    });
  assert.equal((await worker.request("callback/apple?" + flow.fields)).status, 405);
  assert.equal((await form("google", origin)).status, 405);
  assert.equal((await form("apple", "https://other.test")).status, 403);
  assert.equal((await form("apple", "https://appleid.apple.com", "application/json")).status, 415);
  flow.fields.set("error", "user_cancelled_authorize");
  denied(await callback(flow), failed);
  flow.fields.delete("error");
  denied(await callback(flow), failed);
  for (const key of ["code", "state"]) {
    const duplicate = await begin("google", google);
    duplicate.fields.append(key, duplicate.fields.get(key));
    denied(await callback(duplicate), failed);
  }
  assert.equal(worker.outbound.mock.callCount(), 0);
});

test("Apple private email links through the original browser only, and removal revokes other sessions and pairings", async (t) => {
  const { worker, api, me, begin, callback, signIn, pair } = await fixture(t);
  const cookie = await signIn("google", google);
  const { user } = await me(cookie);
  const stage = async () => {
    const res = await callback(await begin("apple", relay, { cookie }));
    redirect(res, "/api/v1/link/apple/finish");
    assert.deepEqual((await me(cookie)).linkedProviders, []);
    return value(cookies(res).find((c) => !c.includes("Max-Age=0")));
  };
  const finish = (token, web) =>
    worker.request("link/apple/finish", { headers: { cookie: token + "; " + web } });
  const other = await signIn("google", google);
  denied(await finish(await stage(), other), failed);
  const pending = await stage();
  redirect(await finish(pending, cookie), done);
  denied(await finish(pending, cookie), failed);
  assert.deepEqual((await me(cookie)).linkedProviders, ["apple"]);
  const saved = await worker.db.prepare("SELECT * FROM provider_links").first();
  assert.equal(saved.person, user.id);
  assert.doesNotMatch(JSON.stringify(saved), /apple-private|@|discard-this-token/);
  const linked = await signIn("apple", { sub: relay.sub });
  assert.deepEqual((await me(linked)).user, user);
  const device = await pair(linked);
  assert.equal((await api("me", device)).linkedProviders, undefined);
  await api("unlink/apple", device, {}, 403);
  const { userCode, deviceCode } = await api("pair/start", {}, {});
  await api("pair/approve", { cookie: linked }, { userCode });
  await api("unlink/apple", { cookie }, {});
  assert.deepEqual((await me(cookie)).linkedProviders, []);
  for (const headers of [device, { cookie: linked }, { cookie: other }])
    await api("projects", headers, undefined, 401);
  await api("pair/poll", {}, { deviceCode }, 410);
  denied(await callback(await begin("apple", relay)), restricted);
});

test("linking requires a same-origin web session and excludes another person's invitation and linked identity", async (t) => {
  const { api, me, link, begin, callback, signIn, pair } = await fixture(t);
  const cookie = await signIn("apple", apple);
  const other = await signIn("google", { ...google, sub: "google-peer", email: peer.emails[0] });
  const device = await pair(cookie);
  assert.equal((await link("google", {})).status, 401);
  assert.equal((await link("google", device)).status, 403);
  assert.equal((await link("google", { cookie, origin: "https://other.test" })).status, 403);
  await api("unlink/google", { cookie, origin: "https://other.test" }, {}, 403);
  await api("unlink/google", { cookie }, { person: "other" }, 400);
  await api("link/google", { cookie }, {}, 415);
  for (const email of [google.email, owner.lookupOnly[0]]) {
    denied(await callback(await begin("google", { ...google, email }, { cookie: other })), conflict);
  }
  const different = { ...google, email: "personal@example.test" };
  const interrupted = await begin("google", different, { cookie });
  denied(await callback({ ...interrupted, cookie: other }), failed);
  redirect(await callback(await begin("google", different, { cookie })), done);
  denied(await callback(await begin("google", different, { cookie: other })), conflict);
  assert.deepEqual((await me(other)).linkedProviders, []);
  const linked = await signIn("google", { sub: different.sub });
  assert.deepEqual(await me(linked), await me(cookie));
  const abandoned = await begin("google", { ...different, sub: "abandoned" }, { cookie: other });
  await api("logout", { cookie: other }, {});
  denied(await callback(abandoned), failed);
});

test("disconnecting while Google responds cannot restore the link with a delayed callback", async (t) => {
  const { api, me, begin, callback, signIn } = await fixture(t);
  const cookie = await signIn("apple", apple);
  const account = { ...google, email: "personal@example.test" };
  redirect(await callback(await begin("google", account, { cookie })), done);
  assert.deepEqual((await me(cookie)).linkedProviders, ["google"]);
  const requested = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const flow = await begin("google", account, {
    cookie,
    onExchange() {
      requested.resolve();
      return resume.promise;
    },
  });
  const response = callback(flow);
  try {
    await Promise.race([requested.promise, response.then(() => assert.fail("Missing token exchange"))]);
    await api("unlink/google", { cookie }, {});
  } finally {
    resume.resolve();
  }
  denied(await response, failed);
  assert.deepEqual((await me(cookie)).linkedProviders, []);
  denied(await callback(await begin("google", account)), restricted);
});

test("a changed invitation invalidates pending sign-ins, established links, browser sessions and headsets", async (t) => {
  const { worker, api, begin, callback, signIn, pair } = await fixture(t, { GITHUB_CLIENT_SECRET: "" });
  const cookie = await signIn("apple", apple);
  const device = await pair(cookie);
  await api("projects", device);
  const different = { ...google, email: "personal@example.test" };
  redirect(await callback(await begin("google", different, { cookie })), done);
  const pending = await begin("apple", apple);
  await worker.rotate([{ ...owner, emails: [apple.email] }, peer]);
  for (const headers of [device, { cookie }]) await api("projects", headers, undefined, 401);
  denied(await callback(pending), failed);
  denied(await callback(await begin("google", different)), restricted);
  denied(await callback(await begin("google", google)), restricted);
  assert.equal(await worker.db.prepare("SELECT count(*) AS n FROM provider_links").first("n"), 1);
  await expireSessions({ DB: worker.db, ...worker.bindings });
  assert.equal(await worker.db.prepare("SELECT count(*) AS n FROM provider_links").first("n"), 0);
  await worker.rotate([peer]);
  denied(await callback(await begin("apple", apple)), restricted);
});

test("incomplete credentials and missing invitations keep the configured methods unavailable", async (t) => {
  for (const options of [{ GOOGLE_CLIENT_SECRET: "", APPLE_PRIVATE_KEY: "" }, { LANDFORM_INVITES: "[]" }]) {
    const { worker, api } = await fixture(t, options);
    const info = await api("me");
    assert.ok(!info.googleLoginEnabled && !info.appleLoginEnabled);
    for (const provider of ["google", "apple"]) {
      assert.equal((await worker.request("login/" + provider)).status, 503);
      const navigation = await worker.request("login/" + provider, {
        headers: { accept: "text/html,application/xhtml+xml" },
      });
      denied(navigation, failed);
    }
    assert.equal(worker.outbound.mock.callCount(), 0);
  }
});
