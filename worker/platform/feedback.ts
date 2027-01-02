import { feedbackBuild, feedbackHistory } from "../../shared/feedback-build.ts";
import type { Bindings, Session } from "./http.ts";
import { digest, reply } from "./http.ts";
import { authenticate } from "./sessions.ts";
import { handleWebFeedback } from "./swip/worker.ts";

const product = "landform";
const channel = "production";
const origin = "https://landform-planner-explorer.patjackson52.workers.dev";

// Ship general notes with the actual browser build. No account or report
// identifiers are included, even when a change came from a private report.
const releases = [
  ...feedbackHistory,
  {
    id: "2027010201",
    version: "2027.01.02",
    build: 2027010201,
    date: "2027-01-02",
    notes:
      "**Feedback**\n- Choose the action that matches your report. Check both choices on the review screen before sending.\n- Choose Other for human review if the action or description doesn’t fit.",
  },
  {
    id: "2026123001",
    version: "2026.12.30",
    build: 2026123001,
    date: "2026-12-30",
    notes:
      "**Imagery and terrain**\n- Zoom in to see finer aerial detail in Map and 3D.\n- For live studies, open Layers → Imagery choices to compare dates, inspect gaps and check the source at a point.\n- Choose Review lookup to see which regional services you can search. Check the recipient and area before you press Search.\n- See where neighboring elevation surveys agree and where a field check is needed.",
  },
  {
    id: "2026122902",
    version: "2026.12.29.2",
    build: 2026122902,
    date: "2026-12-29",
    notes:
      "**Map sources and saved projects**\n- Compare annual land cover while other years load.\n- Retry a missing layer without reloading the map.\n- Review rainfall sources and imagery coverage when saving a project.",
  },
  {
    id: "2026122901",
    version: "2026.12.29",
    build: 2026122901,
    date: "2026-12-29",
    notes:
      "**Feedback and updates**\n- Report a bug or request a change from Info or Profile.\n- Review your note and an optional PNG before sending.\n- Reopen What’s new to see recent changes.",
  },
];

export async function feedback(request: Request, env: Bindings) {
  const url = new URL(request.url);
  if (
    url.pathname === "/feedback/releases" &&
    request.method === "GET" &&
    !url.search
  ) {
    return reply({ product, channel, build: feedbackBuild, releases });
  }
  let user: Session | null = null;
  return handleWebFeedback(request, {
    origin,
    product,
    channel,
    build: feedbackBuild,
    keys: env.SWIP_FEEDBACK_KEYS,
    gateway: env.SWIP_FEEDBACK,
    async session() {
      if (!env.FEEDBACK_RATE || !env.EMAIL_SECRET) return null;
      user = await authenticate(request, env);
      if (user?.kind !== "web") return null;
      // This opaque value binds a form to its original invitation and web
      // session. It can neither identify the user nor authorize a request alone.
      return digest(
        JSON.stringify(["feedback-v1", feedbackBuild, user.digest, env.EMAIL_SECRET]),
      );
    },
    async admit() {
      if (!user || !env.FEEDBACK_RATE) return false;
      const key = await digest(
        JSON.stringify(["feedback-rate-v1", user.id, env.EMAIL_SECRET]),
      );
      return (await env.FEEDBACK_RATE.limit({ key })).success;
    },
  });
}
