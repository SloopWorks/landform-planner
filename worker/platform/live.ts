import { check, idPattern, throttle, type Bindings, type Session } from "./http.ts";

// Public upgrade requests pass through the same authentication and property
// membership gate as /room. Forward only trusted fields. Never forward cookies,
// a raw token, or caller-supplied headers to the room.
export async function joinLive(req: Request, env: Bindings, user: Session, id: string) {
  const url = new URL(req.url);
  check(user.kind === "quest" || req.headers.get("Origin") === url.origin, 403, "Open the planner directly.");
  check(req.headers.get("Upgrade")?.toLowerCase() === "websocket", 426, "Open a live connection.");
  // Browser WebSockets cannot set a custom HTTP header. A stale tab must
  // fail before its new cookie can announce a different project participant.
  const protocol = req.headers.get("Sec-WebSocket-Protocol");
  check(protocol === null || protocol === "landform-live." + user.id, 401, "The signed-in profile changed.");
  check(idPattern.test(id), 404);
  check(/^\?revision=[1-9]\d{0,14}$/.test(url.search));
  const revision = Number(url.searchParams.get("revision"));
  await throttle(env.WRITE_RATE, "live:" + user.id);
  const project = await env.DB.prepare(
    "SELECT revision FROM projects p JOIN access a ON p.id=a.project WHERE a.person=? AND p.id=?",
  )
    .bind(user.id, id)
    .first<{ revision: number }>();
  check(project, 404, "Project unavailable.");
  check(project.revision === revision, 409, "Reopen this property.");
  check(env.LIVE, 503, "Periodic updates only.");
  return env.LIVE.getByName(id).fetch("https://room/join", {
    headers: {
      upgrade: "websocket",
      project: id,
      revision: String(revision),
      session: user.digest,
      ...(protocol ? { "Sec-WebSocket-Protocol": protocol } : {}),
    },
  }) as unknown as Promise<Response>;
}

// The HTTP write has already committed. A failed hint must never turn that
// into a failed save or trigger a duplicate retry. Sockets also have bounded
// access leases that fail closed without the hint.
export async function invalidateLive(env: Bindings, project: string) {
  if (!env.LIVE) return;
  try {
    await env.LIVE.getByName(project).fetch("https://room/change", { method: "POST" });
  } catch {
    /* Existing room polling recovers. */
  }
}
export async function invalidateAccount(env: Bindings, person: string) {
  if (!env.LIVE) return;
  try {
    // A person may be a guest in many properties. Keep the invalidation
    // fan-out below the free Worker subrequest allowance. All rooms, including
    // those outside this fast path, still have the same hard access lease.
    const { results } = await env.DB.prepare("SELECT project FROM access WHERE person=? LIMIT 32")
      .bind(person)
      .all<{ project: string }>();
    await Promise.all(results.map(({ project }) => invalidateLive(env, project)));
  } catch {
    /* Session expiry and the short lease also cover sign-out. */
  }
}
