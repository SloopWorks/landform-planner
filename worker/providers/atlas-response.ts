import { retryAfter } from "../../shared/evidence/transport.ts";

// Only the status and a validated retry hint cross the provider boundary.
export class UpstreamStatus extends Error {
  status: number;
  retryAt?: number;
  private hint?: string;

  constructor(response: Response) {
    super("Provider request failed.");
    this.status = response.status;
    const hint = response.headers.get("Retry-After");
    this.retryAt = retryAfter(hint);
    if (this.retryAt !== undefined && hint) this.hint = hint;
    void response.body?.cancel().catch(() => {});
  }

  reply() {
    const headers = new Headers({ "Cache-Control": "no-store" });
    // Only the planner session can return 401. A provider refusal must
    // stop further requests without invalidating the local account.
    if (this.status === 401 || this.status === 403)
      return Response.json({ reason: "denied" }, { status: 403, headers });
    const status = [429, 410, 503].includes(this.status) ? this.status : 502;
    if (this.hint && status !== 410) headers.set("Retry-After", this.hint);
    return Response.json(
      { reason: status === 429 ? "throttled" : status === 410 ? "retired" : "unavailable" },
      { status, headers },
    );
  }
}
