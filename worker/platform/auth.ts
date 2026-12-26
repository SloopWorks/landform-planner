import { z } from "zod";
import { hasGithubInvites, isInvited, localTerrain } from "./access.ts";
import { check, reply, redirect, throttle, parse, read, handlePattern, colorPattern } from "./http.ts";
import type { Bindings, Session } from "./http.ts";
import type { Profile } from "../../shared/project.ts";

const browserCookie = "__Host-lf";
const loginCookie = "__Host-lf-login";
const seconds = { web: 14 * 86400, quest: 43200 };
const nonce = () => base64(crypto.getRandomValues(new Uint8Array(32)));
const base64 = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
export async function digest(value: string) {
  return base64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}
// The beta cohort is small. Bind all browser, headset and pairing credentials
// to this exact invitation revision. Removing or moving one alias must retire
// even an existing session for a subject that still has other valid aliases.
// Rotate EMAIL_SECRET with the invitation file to prevent restoring old grants
// if the same set of addresses is later reintroduced.
const credential = (env: Bindings, value: string) =>
  digest(JSON.stringify(["landform-session-v1", env.EMAIL_SECRET, env.LANDFORM_INVITES, value]));

function cookie(key: string, value: string, age: number) {
  return `${key}=${value}; Max-Age=${age}; Secure; HttpOnly; SameSite=Lax; Path=/`;
}
const getCookie = (req: Request, key: string) =>
  req.headers
    .get("cookie")
    ?.split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(key + "="))
    ?.slice(key.length + 1);
function profile({ id, name, handle, color, units }: Profile): Profile {
  return { id, name, handle, color, units };
}
export async function authenticate(req: Request, env: Bindings) {
  const auth = req.headers.get("Authorization");
  const token = auth !== null ? auth.match(/^Bearer ([\w-]{43})$/)?.[1] : getCookie(req, browserCookie);
  if (!token || token.length !== 43 || !env.DB) return null;
  const row = await env.DB.prepare(
    `SELECT id,name,handle,color,units,digest,kind,github_id FROM sessions JOIN profiles ON id=person
    WHERE digest=? AND kind=? AND expires>?`,
  )
    .bind(await credential(env, token), auth ? "quest" : "web", Date.now())
    .first<Session & { github_id: string }>();
  // Re-evaluate the current invitation for both browser and Quest sessions.
  // Never put the identity provider's subject in a profile response.
  if (!row || !isInvited(env, row.github_id)) return null;
  return { ...profile(row), kind: row.kind, digest: row.digest };
}
const loginEnabled = (env: Bindings) =>
  !!(env.DB && env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET && hasGithubInvites(env));
const validTarget = (s: string) => /^\/(?:\?signin=done|#(?:workspace|project=[a-f0-9-]{36}|pair))?$/.test(s);
export async function oauth(req: Request, env: Bindings, provider: typeof fetch) {
  const url = new URL(req.url),
    params = url.searchParams,
    callback = url.origin + "/api/v1/callback";
  check(loginEnabled(env), 503, "Account sign-in is not configured.");
  const client_id = env.GITHUB_CLIENT_ID!;
  if (url.pathname.endsWith("/login")) {
    const state = nonce(),
      verifier = nonce(),
      target = params.get("returnTo") || "/#workspace";
    const query = new URLSearchParams({
      client_id,
      redirect_uri: callback,
      state,
      code_challenge: await digest(verifier),
      code_challenge_method: "S256",
    });
    return redirect(
      "https://github.com/login/oauth/authorize?" + query,
      cookie(
        loginCookie,
        [state, verifier, encodeURIComponent(validTarget(target) ? target : "/#workspace")].join("."),
        600,
      ),
    );
  }
  const [state, verifier, encoded] = getCookie(req, loginCookie)?.split(".") ?? [];
  const code = params.get("code");
  const reset = cookie(loginCookie, "", 0),
    failed = () => redirect("/?signin=failed#workspace", reset);
  if (!state || !verifier || !encoded || !code || state !== params.get("state") || code.length > 512)
    return failed();
  const target = decodeURIComponent(encoded);
  if (!validTarget(target)) return failed();
  const headers = {
    accept: "application/json",
    "user-agent": "SloopWorks-Landform",
  };
  // A GitHub App requests no repo permissions. Never store the provider bearer or return it to the device.
  // Reject redirects as non-2xx responses. The deployed Workers compatibility
  // date does not support fetch's "error" redirect mode.
  const token = await provider("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({
      client_id,
      client_secret: env.GITHUB_CLIENT_SECRET!,
      redirect_uri: callback,
      code,
      code_verifier: verifier,
    }),
  });
  if (!token.ok) return failed();
  const { access_token } = (await token.json()) as { access_token?: string };
  if (!access_token) return failed();
  const who = await provider("https://api.github.com/user", {
    headers: { ...headers, authorization: "Bearer " + access_token },
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
  });
  if (!who.ok) return failed();
  const { id, login } = (await who.json()) as { id: number; login: string };
  if (!Number.isSafeInteger(id) || id < 1 || typeof login !== "string" || !handlePattern.test(login))
    return failed();
  if (!isInvited(env, String(id))) return redirect("/?signin=restricted#workspace", reset);
  return redirect(target, reset, await issueWebSession(env, String(id), login));
}

// Both verified email and GitHub can identify the same account. Do not use an
// email address as a public handle or overwrite an existing profile.
export async function issueWebSession(env: Bindings, subject: string, login?: string) {
  check(isInvited(env, subject), 403, "This account does not have beta access.");
  const db = env.DB,
    person = crypto.randomUUID(),
    handle = login ?? "lf-" + person,
    raw = nonce(),
    now = Date.now();
  // Handles belong to a Landform account permanently. GitHub renames or recycled names cannot transfer a grant.
  await db.batch([
    db
      .prepare(
        `INSERT INTO profiles(id,github_id,handle,name)
      VALUES (?,?,CASE WHEN EXISTS(SELECT 1 FROM profiles WHERE handle=?) THEN ? ELSE ? END,?)
      ON CONFLICT(github_id) DO NOTHING`,
      )
      .bind(person, subject, handle, "lf-" + person, handle, login ?? "Planner"),
    db.prepare("DELETE FROM sessions WHERE expires<=?").bind(now),
    db
      .prepare(`INSERT INTO sessions SELECT ?,id,'web',? FROM profiles WHERE github_id=?`)
      .bind(await credential(env, raw), now + seconds.web * 1000, subject),
  ]);
  return cookie(browserCookie, raw, seconds.web);
}

const codeSchema = z.strictObject({
  userCode: z
    .string()
    .max(16)
    .transform((c) => c.toUpperCase().replace(/[\s-]/g, ""))
    .pipe(z.string().regex(/^[A-Z2-9]{8}$/)),
});
export async function identity(
  req: Request,
  env: Bindings,
  path: string,
  user: Session | null,
  emailLoginEnabled: boolean,
): Promise<Response | undefined> {
  const db = env.DB,
    now = Date.now(),
    ip = req.headers.get("CF-Connecting-IP") || "local";
  if (path === "GET me")
    return reply({
      user: user ? profile(user) : null,
      loginEnabled: loginEnabled(env),
      emailLoginEnabled,
      access: user || localTerrain(req, env) ? "full" : "demo",
    });
  if (path === "POST pair/start") {
    check(loginEnabled(env) || emailLoginEnabled, 503, "Headset linking is unavailable.");
    await throttle(env.IDENTITY_RATE, "start:" + ip);
    const deviceCode = nonce();
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const userCode = Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => alphabet[n % 32]).join("");
    await db.batch([
      db.prepare("DELETE FROM pairing WHERE expires<=?").bind(now),
      db
        .prepare("INSERT INTO pairing(digest,code,expires) VALUES(?,?,?)")
        .bind(await credential(env, deviceCode), await credential(env, userCode), now + 300000),
    ]);
    return reply({
      deviceCode,
      userCode,
      verificationUri: new URL("/#pair", req.url).href,
      expiresIn: 300,
      interval: 5,
    });
  }
  if (path === "POST pair/poll") {
    await throttle(env.WRITE_RATE, "poll:" + ip);
    const { deviceCode } = parse(z.strictObject({ deviceCode: z.string().length(43) }), await read(req));
    const hash = await credential(env, deviceCode),
      raw = nonce();
    const record = await db
      .prepare(
        "SELECT person,github_id FROM pairing LEFT JOIN profiles ON person=id WHERE digest=? AND expires>?",
      )
      .bind(hash, now)
      .first<{ person: string | null; github_id: string | null }>();
    check(record, 410, "This pairing has expired.");
    if (!record.person) return reply({ pending: true });
    check(record.github_id && isInvited(env, record.github_id), 410, "This pairing has expired.");
    const token = await credential(env, raw);
    const results = await db.batch([
      db
        .prepare(
          "INSERT INTO sessions SELECT ?,person,'quest',? FROM pairing WHERE digest=? AND expires>? AND person=?",
        )
        .bind(token, now + seconds.quest * 1000, hash, now, record.person),
      db.prepare("DELETE FROM pairing WHERE digest=?").bind(hash),
      db.prepare("SELECT id,name FROM profiles JOIN sessions ON id=person WHERE digest=?").bind(token),
    ]);
    check(results[2].results[0], 410, "Code already used.");
    return reply({
      ...results[2].results[0],
      accessToken: raw,
      expiresIn: seconds.quest,
    });
  }
  check(user, 401, "Please sign in to continue.");
  if (path === "POST logout") {
    await db.prepare("DELETE FROM sessions WHERE digest=?").bind(user.digest).run();
    return reply({ ok: true }, 200, user.kind === "web" ? cookie(browserCookie, "", 0) : undefined);
  }
  if (!path.split(" ")[1].startsWith("projects")) {
    check(user.kind === "web", 403, "Manage your account in a web browser.");
    if (path === "PATCH me") {
      const data = parse(
        z.strictObject({
          name: z
            .string()
            .trim()
            .min(1)
            .max(48)
            .regex(/^[^\x00-\x1f<>]+$/),
          color: z.string().regex(colorPattern),
          units: z.enum(["metric", "imperial"]),
        }),
        await read(req),
      );
      await db
        .prepare("UPDATE profiles SET name=?,color=?,units=? WHERE id=?")
        .bind(data.name, data.color, data.units, user.id)
        .run();
      return reply({ user: profile({ ...user, ...data }) });
    }
    if (path === "POST unpair") {
      await db.batch([
        db.prepare("DELETE FROM pairing WHERE person=?").bind(user.id),
        db.prepare("DELETE FROM sessions WHERE person=? AND kind='quest'").bind(user.id),
      ]);
      return reply({ ok: true });
    }
    if (path === "POST pair/approve") {
      await throttle(env.IDENTITY_RATE, "approve:" + ip);
      const { userCode } = parse(codeSchema, await read(req));
      const outcome = await db
        .prepare("UPDATE pairing SET person=? WHERE code=? AND person IS NULL AND expires>?")
        .bind(user.id, await credential(env, userCode), now)
        .run();
      check(outcome.meta.changes, 400, "Check the code or request a new one from your headset.");
      return reply({ ok: true });
    }
  }
}
