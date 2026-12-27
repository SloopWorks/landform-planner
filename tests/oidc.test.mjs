import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { exportJWK, exportPKCS8, generateKeyPair, jwtVerify, SignJWT } from "jose";
import { authorize, configured, exchange } from "../worker/platform/oidc.ts";

const issuer = await generateKeyPair("RS256");
const key = { ...(await exportJWK(issuer.publicKey)), alg: "RS256", kid: "fixture", use: "sig" };
const apple = await generateKeyPair("ES256", { extractable: true });
const env = {
  GOOGLE_CLIENT_ID: "test.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: crypto.randomUUID(),
  APPLE_CLIENT_ID: "test.example.planner",
  APPLE_KEY_ID: "AAAAAAAAAA",
  APPLE_TEAM_ID: "BBBBBBBBBB",
  APPLE_PRIVATE_KEY: (await exportPKCS8(apple.privateKey)).replaceAll("\n", "\\n"),
};
const input = {
  state: crypto.randomUUID(),
  nonce: crypto.randomUUID(),
  verifier: crypto.randomUUID() + crypto.randomUUID(),
  callback: "https://example.test/finish",
  code: crypto.randomUUID(),
};
const clients = {
  apple: { issuer: "https://appleid.apple.com", client: env.APPLE_CLIENT_ID },
  google: { issuer: "https://accounts.google.com", client: env.GOOGLE_CLIENT_ID },
};

async function sign(
  provider,
  claims,
  header = { alg: key.alg, kid: key.kid },
  signingKey = issuer.privateKey,
) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: clients[provider].issuer,
    aud: clients[provider].client,
    sub: "person",
    nonce: input.nonce,
    iat: now,
    exp: now + 3600,
    ...claims,
  })
    .setProtectedHeader(header)
    .sign(signingKey);
}

function verify(provider, token, inspect = () => {}) {
  return exchange(env, provider, input, async (url, options) => {
    assert.equal(options.redirect, "manual");
    assert.ok(options.signal instanceof AbortSignal);
    if (options.method === "GET") return Response.json({ keys: [key] });
    await inspect(options.body, url);
    return Response.json({ id_token: token, access_token: "never-return", refresh_token: "never-save" });
  });
}

test("Only configured providers send a code request, without leaking credentials or the PKCE verifier", async () => {
  for (const provider of Object.keys(clients)) {
    for (const name of Object.keys(env).filter((k) => k.startsWith(provider.toUpperCase()))) {
      const incomplete = { ...env, [name]: " " };
      assert.equal(configured(incomplete, provider), false);
      await assert.rejects(authorize(incomplete, provider, input));
      await assert.rejects(exchange(incomplete, provider, input, assert.fail), /configuration/);
    }
    assert.ok(configured(env, provider));
    const url = new URL(await authorize(env, provider, input));
    const query = url.searchParams;
    assert.equal(url.origin, clients[provider].issuer);
    assert.equal(query.get("client_id"), clients[provider].client);
    assert.equal(query.get("redirect_uri"), input.callback);
    assert.equal(query.get("response_type"), "code");
    assert.equal(query.get("nonce"), input.nonce);
    assert.equal(query.get("state"), input.state);
    assert.equal(query.has("client_secret"), false);
    assert.equal(query.has("code_verifier"), false);
    if (provider === "apple") {
      assert.equal(query.get("response_mode"), "form_post");
      assert.equal(query.get("scope"), "email");
    } else {
      assert.equal(query.get("scope"), "openid email");
      assert.equal(query.get("code_challenge_method"), "S256");
      assert.equal(
        query.get("code_challenge"),
        createHash("sha256").update(input.verifier).digest("base64url"),
      );
    }
  }
});

test("Apple client secret is signed for this team and web service and expires in five minutes", async () => {
  await verify("apple", await sign("apple"), async (body, url) => {
    assert.equal(url, "https://appleid.apple.com/auth/token");
    assert.equal(body.has("code_verifier"), false);
    const { payload, protectedHeader } = await jwtVerify(body.get("client_secret"), apple.publicKey, {
      algorithms: ["ES256"],
      issuer: env.APPLE_TEAM_ID,
      subject: env.APPLE_CLIENT_ID,
      audience: clients.apple.issuer,
    });
    assert.equal(protectedHeader.kid, env.APPLE_KEY_ID);
    assert.equal(payload.exp - payload.iat, 300);
  });
});

test("Verified mailboxes are separate from provider subjects and only hosted mailboxes prove control", async () => {
  const prefix = "landform-" + crypto.randomUUID();
  for (const [provider, domain, extra, authoritative] of [
    ["google", "gmail.com", { iss: "accounts.google.com" }, true],
    ["google", "example.test", { hd: "EXAMPLE.TEST" }, true],
    ["google", "example.test", { hd: "different.test" }, false],
    ["google", "example.test", {}, false],
    ["apple", "icloud.com", { email_verified: "true" }, true],
    ["apple", "icloud.com", { is_private_email: "true" }, false],
    ["apple", "privaterelay.appleid.com", {}, false],
    ["apple", "example.test", {}, false],
  ]) {
    const email = prefix + "@" + domain;
    const token = await sign(provider, { email: email.toUpperCase(), email_verified: true, ...extra });
    assert.deepEqual(await verify(provider, token), { subject: "person", email, authoritative });
  }
  for (const claims of [
    {},
    { email_verified: "false" },
    { email_verified: 1 },
    { email: "bad", email_verified: true },
  ]) {
    const token = await sign("apple", { email: prefix + "@icloud.com", ...claims });
    assert.deepEqual(await verify("apple", token), { subject: "person", authoritative: false });
  }
});

test("Reject nonmatching signatures, keys, algorithms, token context, subjects and timestamps", async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const claims of [
    { iss: clients.apple.issuer },
    { aud: clients.apple.client },
    { aud: [clients.google.client, "another-client"] },
    { azp: "another-client" },
    { nonce: undefined },
    { nonce: "different" },
    { sub: "" },
    { sub: "x".repeat(256) },
    { sub: 123 },
    { exp: undefined },
    { exp: now - 600 },
    { iat: undefined },
    { iat: now - 1800 },
    { iat: now + 300 },
    { nbf: now + 300 },
  ])
    await assert.rejects(verify("google", await sign("google", claims)));
  const other = await generateKeyPair("RS256");
  await assert.rejects(verify("google", await sign("google", {}, undefined, other.privateKey)));
  await assert.rejects(
    verify("google", await sign("google", {}, { alg: "ES256", kid: key.kid }, apple.privateKey)),
  );
  await assert.rejects(verify("google", await sign("google", {}, { alg: "RS256", kid: "unknown" })));
  await assert.rejects(verify("google", await sign("google", {}, { alg: "RS256" })));
});

test("Bound both provider responses and reject redirects, malformed JSON and provider errors", async () => {
  const id_token = await sign("google");
  for (const method of ["POST", "GET"]) {
    for (const bad of [
      () => Response.redirect("https://unexpected.test/"),
      () => new Response("invalid"),
      () => Response.json({ error: "access_denied", id_token }),
      () => Response.json({ padding: " ".repeat(65536), id_token, keys: [key] }),
    ]) {
      const request = async (_url, options) =>
        options.method === method ? bad() : Response.json({ id_token, keys: [key] });
      await assert.rejects(exchange(env, "google", input, request));
    }
  }
});

test("Cache verification keys per issuer and transport without reusing token responses", async () => {
  const keys = [];
  let exchanges = 0;
  const request = async (url, options) => {
    if (options.method === "GET") {
      keys.push(url);
      return Response.json({ keys: [key] });
    }
    const provider = url === "https://appleid.apple.com/auth/token" ? "apple" : "google";
    return Response.json({ id_token: await sign(provider, { sub: String(++exchanges) }) });
  };
  for (const provider of ["apple", "google", "apple", "google"]) {
    const identity = await exchange(env, provider, input, request);
    assert.equal(identity.subject, String(exchanges));
  }
  assert.equal(exchanges, 4);
  assert.deepEqual(keys, [
    "https://appleid.apple.com/auth/keys",
    "https://www.googleapis.com/oauth2/v3/certs",
  ]);
  await exchange(env, "google", input, async (...args) => request(...args));
  assert.equal(keys.length, 3);
});
