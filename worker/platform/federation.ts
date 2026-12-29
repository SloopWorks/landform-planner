import { invalidateAccount } from "./live.ts";
import { z } from "zod";
import { hasGithubInvites, hasInvites, invitationFor } from "./access.ts";
import { check, digest, parse, read, readText, redirect, reply, throttle } from "./http.ts";
import type { Bindings, Session } from "./http.ts";
import { authorize, configured, exchange } from "./oidc.ts";
import { isLinkProvider, type LinkProvider as Provider, type ProviderOptions } from "../../shared/account.ts";
import { authenticate, cookie, credential, getCookie, issueWebSession, nonce } from "./sessions.ts";

const done = "/?signin=done";
export function safeTarget(value: string | null) {
  return value && /^\/(?:\?signin=done|#(?:workspace|project=[a-f0-9-]{36}|pair))?$/.test(value)
    ? value
    : "/#workspace";
}

const revision = (env: Bindings) => credential(env, "provider-links");
const enabled = (env: Bindings, provider: Provider) =>
  !!(env.DB && configured(env, provider) && (hasInvites(env) || hasGithubInvites(env)));

export async function providerOptions(env: Bindings, user: Session | null) {
  const options: ProviderOptions = {};
  if (enabled(env, "google")) options.googleLoginEnabled = true;
  if (enabled(env, "apple")) options.appleLoginEnabled = true;
  if (user?.kind === "web") {
    const { results } = await env.DB.prepare(
      "SELECT provider FROM provider_links WHERE person=? AND revision=? ORDER BY provider",
    )
      .bind(user.id, await revision(env))
      .all<{ provider: Provider }>();
    if (results.length || options.googleLoginEnabled || options.appleLoginEnabled)
      options.linkedProviders = results.map((row) => row.provider);
  }
  return options;
}

interface Flow {
  target: string;
  session: string | null;
  pending: string | null;
}

export const flowCookie = (provider: Provider, value = "", age = 0) =>
  cookie("__Host-lf-" + provider, value, age, provider === "apple" ? "None" : "Lax");
const callbackUrl = (url: URL, provider: Provider) => url.origin + "/api/v1/callback/" + provider;
const failure = (provider: Provider, reason: "failed" | "restricted" | "conflict" = "failed") =>
  redirect("/?signin=" + reason + "#workspace", flowCookie(provider));

// The authorization URL and the browser each get an independent random
// value. Neither alone identifies a flow. D1 holds no code, token or verifier.
const flowKey = (env: Bindings, url: URL, provider: Provider, verifier: string, state: string) =>
  credential(env, JSON.stringify(["oidc", callbackUrl(url, provider), verifier, state]));
const challengeNonce = (verifier: string) => digest("oidc-nonce:" + verifier);

async function begin(env: Bindings, url: URL, provider: Provider, user: Session | null) {
  const state = nonce(),
    verifier = nonce();
  const location = await authorize(env, provider, {
    callback: callbackUrl(url, provider),
    state,
    verifier,
    nonce: await challengeNonce(verifier),
  });
  const target = user ? done : safeTarget(url.searchParams.get("returnTo"));
  await env.DB.prepare("INSERT INTO provider_flows(digest,expires,target,session) VALUES(?,?,?,?)")
    .bind(
      await flowKey(env, url, provider, verifier, state),
      Date.now() + 600_000,
      target,
      user?.digest ?? null,
    )
    .run();
  return redirect(location, flowCookie(provider, verifier, 600));
}

async function consume(env: Bindings, key: string) {
  // Rotate the lookup key before exchange so only one callback can proceed.
  // Keep link attempts cancellable through the final D1 write, even if the
  // member disconnects or signs out while the provider is responding.
  const claim = nonce();
  const [result] = await env.DB.batch<Flow>([
    env.DB.prepare(
      "UPDATE provider_flows SET digest=? WHERE digest=? AND expires>? RETURNING target,session,pending",
    ).bind(claim, key, Date.now()),
    env.DB.prepare("DELETE FROM provider_flows WHERE digest=? AND session IS NULL").bind(claim),
  ]);
  const flow = result.results[0];
  return flow ? { ...flow, claim } : null;
}

async function link(
  req: Request,
  env: Bindings,
  provider: Provider,
  flow: Flow & { claim: string },
  identity: string,
) {
  const user = await authenticate(req, env);
  if (user?.kind !== "web" || user.digest !== flow.session) return failure(provider);
  const db = env.DB,
    now = Date.now();
  const [result, consumed] = await db.batch([
    db
      .prepare(
        `INSERT INTO provider_links(provider,identity,revision,person)
       SELECT ?,?,?,s.person FROM sessions s JOIN provider_flows f ON f.session=s.digest
       WHERE s.digest=? AND s.person=? AND s.kind='web' AND s.expires>? AND f.digest=? AND f.expires>?
       ON CONFLICT DO NOTHING`,
      )
      .bind(provider, identity, await revision(env), user.digest, user.id, now, flow.claim, now),
    db.prepare("DELETE FROM provider_flows WHERE digest=?").bind(flow.claim),
  ]);
  if (!consumed.meta.changes) return failure(provider);
  if (!result.meta.changes) return failure(provider, "conflict");
  return redirect(done, flowCookie(provider));
}

async function unlink(env: Bindings, provider: Provider, user: Session) {
  // A concurrent sign-out or another disconnect must not authorize changes.
  // Cancel pending links and other devices only if this link still exists.
  const guard = `EXISTS (SELECT 1 FROM sessions s JOIN provider_links l ON s.person=l.person
    WHERE s.digest=? AND s.kind='web' AND s.expires>? AND l.provider=? AND l.revision=?)`;
  const current = await revision(env);
  const args = [user.digest, Date.now(), provider, current];
  const db = env.DB;
  const results = await db.batch([
    db.prepare(`DELETE FROM provider_flows WHERE session=? AND ${guard}`).bind(user.digest, ...args),
    db.prepare(`DELETE FROM pairing WHERE person=? AND ${guard}`).bind(user.id, ...args),
    db
      .prepare(`DELETE FROM sessions WHERE person=? AND digest<>? AND ${guard}`)
      .bind(user.id, user.digest, ...args),
    db
      .prepare(`DELETE FROM provider_links WHERE person=? AND provider=? AND revision=? AND ${guard}`)
      .bind(user.id, provider, current, ...args),
  ]);
  check(results[3].meta.changes, 409, "Sign-in methods changed. Reopen your profile.");
  await invalidateAccount(env, user.id);
  return reply({ ok: true });
}

async function callback(
  req: Request,
  env: Bindings,
  provider: Provider,
  request: typeof fetch,
  finish: boolean,
) {
  const url = new URL(req.url);
  const verifier = getCookie(req, "__Host-lf-" + provider);
  if (!verifier || !/^[\w-]{43}$/.test(verifier)) return failure(provider);
  if (finish) {
    const flow = await consume(env, await flowKey(env, url, provider, verifier, "finish"));
    if (!flow?.pending || !flow.session) return failure(provider);
    return link(req, env, provider, flow, flow.pending);
  }
  const params = provider === "apple" ? new URLSearchParams(await readText(req, 16_384)) : url.searchParams;
  const state = params.get("state"),
    code = params.get("code");
  if (!state || !/^[\w-]{43}$/.test(state) || params.getAll("state").length !== 1) return failure(provider);
  const flow = await consume(env, await flowKey(env, url, provider, verifier, state));
  if (
    !flow ||
    flow.pending ||
    params.has("error") ||
    !code ||
    code.length > 2048 ||
    params.getAll("code").length !== 1
  )
    return failure(provider);
  const proof = await exchange(
    env,
    provider,
    {
      code,
      callback: callbackUrl(url, provider),
      nonce: await challengeNonce(verifier),
      verifier,
    },
    request,
  );
  const identity = await credential(env, JSON.stringify(["identity", provider, proof.subject]));
  const invite = proof.email ? invitationFor(env, proof.email) : null;
  const lookupOnly = invite && invite.destination !== proof.email;

  if (flow.session) {
    // An authenticated profile may connect a private relay address, but cannot
    // claim another member's invitation or connect a historical/shared alias.
    if (
      lookupOnly ||
      (invite &&
        !(await env.DB.prepare(
          "SELECT 1 FROM sessions JOIN profiles ON person=id WHERE digest=? AND github_id=?",
        )
          .bind(flow.session, invite.subject)
          .first()))
    )
      return failure(provider, "conflict");
    if (provider === "google") return link(req, env, provider, flow, identity);
    // Apple's cross-site POST does not carry the Lax browser cookie. Resume
    // on a top-level GET with a fresh one-time proof and require both cookies.
    const ticket = nonce();
    const now = Date.now();
    const staged = await env.DB.prepare(
      "UPDATE provider_flows SET digest=?,expires=?,pending=? WHERE digest=? AND session=? AND expires>?",
    )
      .bind(
        await flowKey(env, url, provider, ticket, "finish"),
        now + 60_000,
        identity,
        flow.claim,
        flow.session,
        now,
      )
      .run();
    if (!staged.meta.changes) return failure(provider);
    return redirect("/api/v1/link/apple/finish", flowCookie(provider, ticket, 60));
  }

  const linked = await env.DB.prepare(
    "SELECT github_id FROM provider_links JOIN profiles ON id=person WHERE provider=? AND identity=? AND revision=?",
  )
    .bind(provider, identity, await revision(env))
    .first<{ github_id: string }>();
  if (lookupOnly || (invite && linked && invite.subject !== linked.github_id))
    return failure(provider, "restricted");
  const subject = linked?.github_id ?? (proof.authoritative && invite?.subject);
  if (!subject) return failure(provider, "restricted");
  const session = await issueWebSession(env, subject, undefined, linked ? identity : undefined);
  return redirect(safeTarget(flow.target), flowCookie(provider), session);
}

export async function providerRoute(req: Request, env: Bindings, route: string, request: typeof fetch) {
  const match = /^(GET login|GET callback|POST callback|POST link|POST unlink)\/([a-z]+)$/.exec(route);
  const finish = route === "GET link/apple/finish";
  const provider = finish ? "apple" : match?.[2];
  if (!provider || !isLinkProvider(provider)) return;
  const action = match?.[1];
  const url = new URL(req.url),
    origin = req.headers.get("Origin");
  check(!req.headers.has("Authorization"), 403, "Sign in from a browser.");
  if (action !== "POST unlink") check(enabled(env, provider), 503, "Account sign-in is not configured.");
  if (action === "POST callback") {
    check(provider === "apple", 405);
    check(!origin || origin === "https://appleid.apple.com", 403);
    check(req.headers.get("Content-Type")?.split(";")[0] === "application/x-www-form-urlencoded", 415);
  }
  if (action === "GET callback") check(provider === "google", 405);
  if (action === "POST link" || action === "POST unlink") {
    check(origin === url.origin, 403, "Manage sign-in methods from the planner.");
    const user = await authenticate(req, env);
    check(user?.kind === "web", 401, "Sign in to manage your account.");
    await throttle(env.WRITE_RATE, "write:" + user.id);
    if (action === "POST unlink") {
      check(req.headers.get("Content-Type")?.split(";")[0] === "application/json", 415);
      parse(z.strictObject({}), await read(req, 256));
      return unlink(env, provider, user);
    }
    check(req.headers.get("Content-Type")?.split(";")[0] === "application/x-www-form-urlencoded", 415);
    check(!(await readText(req, 256)), 400);
    return begin(env, url, provider, user);
  }
  await throttle(env.IDENTITY_RATE, "oauth:" + (req.headers.get("CF-Connecting-IP") || "local"));
  if (action === "GET login") return begin(env, url, provider, null);
  try {
    return await callback(req, env, provider, request, finish);
  } catch {
    // Never echo token, configuration, parsing or provider errors.
    return failure(provider);
  }
}

export async function cleanupProviders(env: Bindings, now: number) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM provider_flows WHERE expires<=?").bind(now),
    env.DB.prepare("DELETE FROM provider_links WHERE revision<>?").bind(await revision(env)),
  ]);
}
