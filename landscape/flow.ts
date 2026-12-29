import { bounds } from "./model.ts";
import type { Ring } from "./types.ts";
import type { FlowLink } from "./analysis.ts";
import type { FlowFrame } from "./flow-gl.ts";
import { buildFlowNetwork } from "./flow-network.ts";
import { mapRenderer, type FlowMarks } from "./flow-map.ts";

// Both renderers sample the same clock. Storm time is a separate model input.
export function createClock(now = () => performance.now()) {
  let elapsed = 0,
    origin = now(),
    rate = 0;
  const seconds = () => elapsed + ((now() - origin) * rate) / 1000;
  function set(next: number) {
    if (rate === next) return;
    elapsed = seconds();
    origin = now();
    rate = next;
  }
  return { seconds, set };
}
const clock = createClock();
export const flowTime = clock.seconds;
const labels = { study: "Flow paths", field: "Field drainage", storm: "Storm flow" };

export function mountFlow(redraw: () => void) {
  const workspace = document.getElementById("workspace")!;
  const controls = document.getElementById("flow-control")!;
  document.getElementById("flow-use-map")!.onclick = () => document.getElementById("view-map")!.click();
  const button = document.getElementById("flow-play")!;
  const label = document.getElementById("flow-label")!;
  const speed = document.getElementById("flow-speed") as HTMLSelectElement;
  const map = mapRenderer(
    document.querySelector<SVGSVGElement>("#map")!,
    document.getElementById("flow-map") as HTMLCanvasElement,
    flowTime,
  );
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let play = !motion.matches;
  button.onclick = () => {
    play = !play;
    redraw();
  };
  speed.onchange = redraw;
  motion.addEventListener("change", () => {
    play = !motion.matches;
    redraw();
  });
  document.addEventListener("visibilitychange", redraw);
  const observer = new MutationObserver(redraw);
  observer.observe(workspace, { attributes: true, attributeFilter: ["hidden", "data-atlas-dock"] });
  // Model and storm dialogs are direct children of body, mounted on demand.
  // They can be removed before their close events reach the document.
  for (const dialog of document.querySelectorAll("dialog"))
    observer.observe(dialog, { attributes: true, attributeFilter: ["open"] });
  new MutationObserver((records) => {
    if (records.some((r) => [...r.addedNodes, ...r.removedNodes].some((n) => n instanceof HTMLDialogElement)))
      redraw();
  }).observe(document.body, { childList: true });

  // Per-source object identity changes on a new study, threshold or storm minute.
  const networks = new WeakMap<readonly FlowLink[], ReturnType<typeof buildFlowNetwork>>();
  function sync(
    links: readonly FlowLink[] | null | undefined,
    boundary: Ring,
    flat: boolean,
    source: keyof typeof labels,
    crossings: FlowMarks = [],
  ): FlowFrame | null {
    let frame: FlowFrame | null = null;
    if (links?.length && !workspace.hidden) {
      let network = networks.get(links);
      if (!network) {
        network = buildFlowNetwork(links);
        networks.set(links, network);
      }
      if (network.paths.length) {
        const { width, height } = bounds(boundary);
        const playing = play && !document.hidden && !document.querySelector("dialog[open]");
        frame = { network, playing, speed: Number(speed.value), spacing: Math.max(1, width, height) * 0.1 };
        if (controls.dataset.source !== source) {
          controls.dataset.source = source;
          label.textContent = labels[source];
        }
        controls.dataset.playing = String(play);
        const action = play ? "Pause flow animation" : "Play flow animation";
        button.setAttribute("aria-label", action);
        button.title = action + ". Motion shows direction only, not measured water velocity.";
      }
    }
    clock.set(frame?.playing ? frame.speed : 0);
    controls.hidden = !frame;
    map(flat ? frame : null, crossings);
    return frame;
  }
  return { sync };
}
