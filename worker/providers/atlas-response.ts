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
    if (this.hint && (this.status === 429 || this.status === 503)) headers.set("Retry-After", this.hint);
    const status = [429, 410, 503].includes(this.status) ? this.status : 502;
    return Response.json(
      { reason: status === 429 ? "throttled" : status === 410 ? "retired" : "unavailable" },
      { status, headers },
    );
  }
}
