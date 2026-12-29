import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { build } from "esbuild";
import { exportJWK, exportPKCS8, generateKeyPair, jwtVerify, SignJWT } from "jose";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

export const origin = "https://planner.test";
export const owner = {
  subject: "1",
  emails: ["orchard+planner@example.test", "landform-" + crypto.randomUUID() + "@icloud.com"],
  lookupOnly: ["former@example.test"],
};
export const peer = { subject: "email:" + crypto.randomUUID(), emails: ["nursery@example.test"] };
export const google = {
  sub: "google-orchard",
  hd: "example.test",
  email: owner.emails[0],
  email_verified: true,
};
export const apple = { sub: "apple-orchard", email: owner.emails[1], email_verified: "true" };

const entry = await build({ entryPoints: ["worker/index.mjs"], external: ["node:crypto"], bundle: true, format: "esm", write: false });
const issuer = await generateKeyPair("RS256");
const signingKey = await generateKeyPair("ES256", { extractable: true });
const key = { ...(await exportJWK(issuer.publicKey)), alg: "RS256", kid: crypto.randomUUID(), use: "sig" };

// Bundle the same Worker deployed to Cloudflare. Only synthetic tokens, keys,
// authorization grants and a disposable D1 database exist in this process.
export async function providerWorker(t, overrides = {}) {
  const bindings = {
    GITHUB_CLIENT_ID: "fixture",
    GITHUB_CLIENT_SECRET: crypto.randomUUID(),
    GOOGLE_CLIENT_ID: "landform.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: crypto.randomUUID(),
    APPLE_CLIENT_ID: "test.example.landform",
    APPLE_TEAM_ID: "AAAAAAAAAA",
    APPLE_KEY_ID: "BBBBBBBBBB",
    APPLE_PRIVATE_KEY: await exportPKCS8(signingKey.privateKey),
    EMAIL_SECRET: crypto.randomUUID() + crypto.randomUUID(),
    LANDFORM_INVITES: JSON.stringify([owner, peer]),
    ...overrides,
  };
  const grants = new Map();
  function grant(url, claims, onExchange) {
    const code = crypto.randomUUID();
    grants.set(code, { params: url.searchParams, claims, onExchange });
    return new URLSearchParams({ code, state: url.searchParams.get("state") });
  }

  const outbound = t.mock.fn(async (req) => {
    if (req.url === "https://github.com/login/oauth/access_token")
      return Response.json({ access_token: "fixture" });
    if (req.url === "https://api.github.com/user") return Response.json({ id: 1, login: "orchard" });
    if (
      req.url === "https://www.googleapis.com/oauth2/v3/certs" ||
      req.url === "https://appleid.apple.com/auth/keys"
    )
      return Response.json({ keys: [key] });
    const isApple = req.url === "https://appleid.apple.com/auth/token";
    if (!isApple) assert.equal(req.url, "https://oauth2.googleapis.com/token");
    assert.equal(req.method, "POST");
    const body = new URLSearchParams(await req.text());
    const code = body.get("code");
    const { params, claims, onExchange } = grants.get(code);
    grants.delete(code);
    const client = isApple ? bindings.APPLE_CLIENT_ID : bindings.GOOGLE_CLIENT_ID;
    assert.equal(body.get("client_id"), client);
    assert.equal(body.get("grant_type"), "authorization_code");
    assert.equal(body.get("redirect_uri"), params.get("redirect_uri"));
    if (isApple) {
      await jwtVerify(body.get("client_secret"), signingKey.publicKey, {
        issuer: bindings.APPLE_TEAM_ID,
        subject: client,
        audience: "https://appleid.apple.com",
        algorithms: ["ES256"],
      });
    } else {
      assert.equal(body.get("client_secret"), bindings.GOOGLE_CLIENT_SECRET);
      const challenge = createHash("sha256").update(body.get("code_verifier")).digest("base64url");
      assert.equal(challenge, params.get("code_challenge"));
    }
    await onExchange?.();
    const id_token = await new SignJWT({ nonce: params.get("nonce"), ...claims })
      .setProtectedHeader({ alg: key.alg, kid: key.kid })
      .setIssuer(isApple ? "https://appleid.apple.com" : "https://accounts.google.com")
      .setAudience(client)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(issuer.privateKey);
    return Response.json({ id_token, access_token: "discard-this-token", token_type: "Bearer" });
  });

  const options = () =>
    convertV4MiniflareOptions({
      script: entry.outputFiles[0].text,
      modules: true,
      compatibilityDate: "2026-12-11",
      compatibilityFlags: ["nodejs_compat"],
      bindings,
      d1Databases: ["DB"],
      outboundService: outbound,
    });
  const mf = new Miniflare(options());
  t.after(() => mf.dispose());
  let db = await mf.getD1Database("DB");
  const directory = new URL("../../migrations/", import.meta.url);
  for (const file of (await readdir(directory)).filter((s) => s.endsWith(".sql")).sort()) {
    const statements = unstable_splitSqlQuery(await readFile(new URL(file, directory), "utf8"));
    await db.batch(statements.map((sql) => db.prepare(sql)));
  }
  const request = (path, init = {}) =>
    mf.dispatchFetch(origin + "/api/v1/" + path, { redirect: "manual", ...init });
  async function rotate(invites) {
    bindings.LANDFORM_INVITES = JSON.stringify(invites);
    await mf.setOptions(options());
    db = await mf.getD1Database("DB");
  }
  return {
    get db() {
      return db;
    },
    bindings,
    request,
    grant,
    outbound,
    rotate,
  };
}
