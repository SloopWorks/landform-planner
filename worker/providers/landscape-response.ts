import { retryAfter } from "../../shared/evidence/transport.ts";
import { UpstreamStatus } from "./atlas-response.ts";

// Ordinary outages can still yield partial maps. A refusal, retirement
// or cooldown must reach the caller before any narrower lookup starts.
export function checkLandscapeStatus(response: Response) {
  if (
    [401, 403, 410, 429].includes(response.status) ||
    retryAfter(response.headers.get("Retry-After")) !== undefined
  )
    throw new UpstreamStatus(response);
}
