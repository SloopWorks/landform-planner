import { joinLive, invalidateLive, invalidateAccount } from "./live.ts";
import { cleanupProviders, providerRoute } from "./federation.ts";
import { authenticate, identity, oauth } from "./auth.ts";
import { cleanupEmail, emailEnabled, emailRoute } from "./email.ts";
import { projects } from "./projects.ts";
import { Problem, check, redirect, reply, throttle } from "./http.ts";
import { cleanupMedia, getMedia, stageMedia } from "./project-media.ts";
import type { Bindings } from "./http.ts";

export async function handlePlatform(
  req: Request,
  env: Bindings,
  provider: typeof fetch = fetch,
  ctx?: { waitUntil(work: Promise<unknown>): void },
) {
  const url = new URL(req.url),
    path = url.pathname.slice("/api/v1/".length);
  const route = req.method + " " + path;
  try {
    if (route === "GET login" || route === "GET callback") {
      await throttle(env.IDENTITY_RATE, "oauth:" + (req.headers.get("CF-Connecting-IP") || "local"));
      return await oauth(req, env, provider);
    }
    const federated = await providerRoute(req, env, route, provider);
    if (federated) return federated;
    const origin = req.headers.get("Origin"),
      bearer = req.headers.has("Authorization");
    check(!origin || origin === url.origin, 403, "Open the planner directly.");
    const device = route === "POST pair/start" || route === "POST pair/poll";
    const upload = /^POST media\/([^/]+)$/.exec(route);
    const download = /^GET projects\/([^/]+)\/media\/([^/]+)$/.exec(route);
    if (upload || download) {
      const site = req.headers.get("Sec-Fetch-Site");
      check(!site || site === "same-origin", 403, "Open the file from the planner.");
    }
    if (req.method !== "GET") {
      check(bearer || device || origin === url.origin, 403, "Only same-origin requests can change projects.");
      check(
        upload || !req.body || req.headers.get("Content-Type")?.split(";")[0] === "application/json",
        415,
        "Expected JSON.",
      );
    }
    if (route === "POST email/start" || route === "POST email/verify") {
      check(origin === url.origin && !bearer, 403, "Sign in from the planner.");
      await throttle(env.IDENTITY_RATE, "email:" + (req.headers.get("CF-Connecting-IP") || "local"));
      return await emailRoute(req, env, route, ctx);
    }
    const session = device ? null : await authenticate(req, env);
    // The cookie can change between tabs while the current project stays
    // open. A supplied profile may narrow the session, never authorize it.
    const expected = req.headers.get("X-Landform-Profile");
    if (expected !== null && (upload || path === "projects" || path.startsWith("projects/")))
      check(session?.id === expected, 401, "The signed-in profile changed.");
    if (session && req.method !== "GET") await throttle(env.WRITE_RATE, "write:" + session.id);
    const emailLoginEnabled = (route === "GET me" || route === "POST pair/start") && emailEnabled(env);
    const response = await identity(req, env, route, session, emailLoginEnabled);
    if (response) {
      if (session && (route === "POST logout" || route === "POST unpair" || route === "PATCH me"))
        await invalidateAccount(env, session.id);
      return response;
    }
    check(session, 401, "Sign in to open a project.");
    if (upload) return await stageMedia(req, env, session, upload[1]);
    if (download) return await getMedia(req, env, session, download[1], download[2]);
    const parts = path.split("/");
    const [root, id, sub] = parts;
    if (req.method === "GET" && root === "projects" && sub === "live" && parts.length === 3)
      return await joinLive(req, env, session, id);
    const result = await projects(req, env.DB, session, parts);
    if (id && req.method !== "GET" && sub !== "room") await invalidateLive(env, id);
    return result;
  } catch (e) {
    // Provider buttons navigate a separate tab. A stale configuration or
    // expired session should lead back to the drawer with a retry option.
    if (req.headers.get("Accept")?.includes("text/html") && /^(?:login|callback|link)(?:\/|$)/.test(path))
      return redirect("/?signin=failed#workspace");
    if (e instanceof Problem) return reply({ message: e.message }, e.status);
    return reply({ message: "The project service is unavailable. Please try again." }, 503);
  }
}

// Expiry is enforced on reads. This housekeeping job also removes abandoned
// pointers and credentials when a property has no further visitors.
export async function expireSessions(env: Bindings, now = Date.now()) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM presence WHERE expires<=?").bind(now),
    env.DB.prepare("DELETE FROM pairing WHERE expires<=?").bind(now),
    env.DB.prepare("DELETE FROM sessions WHERE expires<=?").bind(now),
  ]);
  await cleanupEmail(env, now);
  await cleanupProviders(env, now);
  await cleanupMedia(env, now);
}
