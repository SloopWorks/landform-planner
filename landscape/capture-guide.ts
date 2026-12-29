import { checkGuide, guideJob, type Lesson } from "./capture-guide-contract.ts";
import { desktopOrigin } from "./vision-contract.ts";
import { canConnect } from "./capture-bridge.ts";
import type { Capture } from "./capture-model.ts";

type Summary = Omit<Capture, "span" | "bytes">;
export interface GuideStep {
  id: "prepare" | "coverage" | "checks" | "tabletop" | "cameras" | "review" | "field";
  title: string;
  text: string;
}
const lessons: Record<Lesson, GuideStep> = {
  marks: {
    id: "checks",
    title: "Start with seven marks",
    text: "Measure A–E in one survey frame. Keep F and G inside that area for independent checks. Vary heights and photograph each mark from at least three angles.",
  },
  photos: {
    id: "prepare",
    title: "Photograph a loop",
    text: "Use a fixed lens and zoom. Move sideways between overlapping frames. Bring 5–48 distinct, sharp views into Site capture.",
  },
  video: {
    id: "prepare",
    title: "Record a short arc",
    text: "Keep clips under 24 seconds. Move across the scene without zooming. Site capture picks sharp frames, so pause briefly on each mark.",
  },
  quest: {
    id: "prepare",
    title: "Bring in a Quest batch",
    text: "Use the separate indoor capture panel. Remove the headset before moving between stops. Import the private ZIP in Site capture.",
  },
  overlap: {
    id: "coverage",
    title: "Give frames a common edge",
    text: "Keep fixed, textured features visible across several views. Change position and height. Turning in place gives little depth information.",
  },
  compare: {
    id: "review",
    title: "Compare the study separately",
    text: "Use the registered aerial and field checks to plan a visit. A standard 3D view omits its location. Verify landmarks in person.",
  },
  gaps: {
    id: "coverage",
    title: "Revisit gaps",
    text: "Look for missing edges in the point view. Photograph those areas more closely from several positions. Empty space gives no evidence of clear ground.",
  },
  residuals: {
    id: "checks",
    title: "Review check errors",
    text: "Compare horizontal and vertical errors separately. Recheck the survey frame if landmarks disagree. Never move a check to improve a fit.",
  },
  table: {
    id: "tabletop",
    title: "Orbit the tabletop",
    text: "Compare the same edge from opposite sides. A floating patch can be a reconstruction error. Treat the shape as a visual estimate.",
  },
  stops: {
    id: "cameras",
    title: "Compare camera stops",
    text: "Use First person to inspect the same detail from nearby camera positions. If it disappears, check the original frames for blur or obstructions.",
  },
  headset: {
    id: "tabletop",
    title: "Preview before entering XR",
    text: "Start on the tabletop. On a supported headset, inspect the miniature while stationary. It has no field alignment or walkable surface.",
  },
};

export function captureGuide(model?: Summary): GuideStep[] {
  if (!model) return [lessons.marks, lessons.photos, lessons.video];
  const revisit = model.views < model.total || model.dense === 0;
  return [
    lessons.residuals,
    revisit ? lessons.gaps : lessons.table,
    model.stations.length > 1 ? lessons.stops : revisit ? lessons.table : lessons.compare,
  ];
}

// Project just the approved scalars, even if a future model adds metadata.
export function guideSummary(model?: Summary) {
  return guideJob.shape.summary.parse(
    model
      ? {
          points: model.count,
          prepared: model.total,
          registered: model.views,
          stops: model.stations.length,
          detail: model.dense > 0 ? "stereo" : "sparse",
          checks: model.checks,
          horizontalMm: Math.round(model.maximum[0] * 1000),
          verticalMm: Math.round(model.maximum[1] * 1000),
        }
      : null,
  );
}

export async function askCaptureGuide(
  model: Summary | undefined,
  access: { demo: boolean; offline: boolean },
  signal: AbortSignal,
): Promise<GuideStep[]> {
  signal.throwIfAborted();
  if (access.demo || access.offline || model?.demo || !canConnect())
    throw Error("The local guide is available here.");
  const summary = guideSummary(model);
  const popup = window.open(
    desktopOrigin + "/guide#" + encodeURIComponent(location.origin),
    "_blank",
    "popup,width=640,height=820",
  );
  if (!popup) throw Error("Allow the local guide window, or keep using the local steps.");
  return new Promise((resolve, reject) => {
    let sent = false;
    function finish(error?: string, plan?: unknown) {
      clearTimeout(timeout);
      clearInterval(closed);
      window.removeEventListener("message", receive);
      signal.removeEventListener("abort", cancel);
      if (error) return reject(Error(error));
      try {
        resolve(checkGuide(plan, summary).lessons.map((id) => lessons[id]));
      } catch (e) {
        reject(e);
      }
    }
    const receive = (event: MessageEvent) => {
      if (event.source !== popup || event.origin !== desktopOrigin) return;
      if (!sent && event.data?.type === "landform-guide-ready") {
        sent = true;
        clearTimeout(timeout);
        popup.postMessage({ type: "landform-guide-job", summary }, desktopOrigin);
      } else if (sent && event.data?.type === "landform-guide-result") {
        finish(undefined, event.data.plan);
      }
    };
    const cancel = () => {
      popup.postMessage({ type: "landform-cancel" }, desktopOrigin);
      finish("Guide canceled.");
    };
    const closed = setInterval(() => {
      if (popup.closed) finish("Guide closed. The local steps are still available.");
    }, 500);
    const timeout = setTimeout(() => {
      popup.close();
      finish("Start the latest local reviewer with npm run vision on this computer, then try again.");
    }, 8000);
    window.addEventListener("message", receive);
    signal.addEventListener("abort", cancel, { once: true });
  });
}
