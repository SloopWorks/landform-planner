import { isInvited } from "./access.ts";
import { base64, check, digest } from "./http.ts";
import type { Bindings, Session } from "./http.ts";
import type { Profile } from "../../shared/project.ts";

export const browserCookie = "__Host-lf";
export const seconds = { web: 14 * 86400, quest: 43200 };
export const nonce = () => base64(crypto.getRandomValues(new Uint8Array(32)));
// The beta cohort is small. Bind all browser, headset and pairing credentials
// to this exact invitation revision. Removing or moving one alias must retire
// even an existing session for a subject that still has other valid aliases.
// Rotate EMAIL_SECRET with the invitation file to prevent restoring old grants
// if the same set of addresses is later reintroduced.
export const credential = (env: Bindings, value: string) =>
  digest(JSON.stringify(["landform-session-v1", env.EMAIL_SECRET, env.LANDFORM_INVITES, value]));

export function cookie(key: string, value: string, age: number, sameSite: "Lax" | "None" = "Lax") {
  return `${key}=${value}; Max-Age=${age}; Secure; HttpOnly; SameSite=${sameSite}; Path=/`;
}
export const getCookie = (req: Request, key: string) =>
  req.headers
    .get("cookie")
    ?.split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(key + "="))
    ?.slice(key.length + 1);
export function profile({ id, name, handle, color, units }: Profile): Profile {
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
// All sign-in methods resolve to the same invitation subject. Neither an
// address nor an external provider ID becomes a public handle.
export async function issueWebSession(
  env: Bindings,
  subject: string,
  login?: string,
  linkedIdentity?: string,
) {
  check(isInvited(env, subject), 403, "This account does not have beta access.");
  const db = env.DB,
    person = crypto.randomUUID(),
    handle = login ?? "lf-" + person,
    raw = nonce(),
    now = Date.now();
  // Handles belong to a Landform account permanently. GitHub renames or recycled names cannot transfer a grant.
  const results = await db.batch([
    db
      .prepare(
        `INSERT INTO profiles(id,github_id,handle,name)
      VALUES (?,?,CASE WHEN EXISTS(SELECT 1 FROM profiles WHERE handle=?) THEN ? ELSE ? END,?)
      ON CONFLICT(github_id) DO NOTHING`,
      )
      .bind(person, subject, handle, "lf-" + person, handle, login ?? "Planner"),
    db.prepare("DELETE FROM sessions WHERE expires<=?").bind(now),
    db
      .prepare(
        `INSERT INTO sessions SELECT ?,id,'web',? FROM profiles WHERE github_id=?
        AND (? IS NULL OR EXISTS(SELECT 1 FROM provider_links WHERE person=profiles.id AND identity=?))`,
      )
      .bind(
        await credential(env, raw),
        now + seconds.web * 1000,
        subject,
        linkedIdentity ?? null,
        linkedIdentity ?? null,
      ),
  ]);
  check(results[2].meta.changes, 409, "Sign-in methods changed. Please try again.");
  return cookie(browserCookie, raw, seconds.web);
}
