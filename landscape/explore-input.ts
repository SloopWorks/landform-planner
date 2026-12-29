import { stepExplore, type ExploreOffset } from "./explore-motion.ts";

const directions = [
  ["left", "A", "←", "Move left"],
  ["forward", "W", "↑", "Move forward"],
  ["back", "S", "↓", "Move backward"],
  ["right", "D", "→", "Move right"],
  ["down", "Q", "Lower", "Lower view"],
  ["up", "E", "Rise", "Rise"],
] as const;
type Direction = (typeof directions)[number][0];

export const movePad = `<div class="explore-pad" role="group" aria-label="Hold to move">
  ${directions
    .map(
      ([name, key, symbol, label]) =>
        `<button type="button" data-move="${name}" aria-label="${label}" title="${label} (${key})" aria-keyshortcuts="${key}">${symbol}<kbd>${key}</kbd></button>`,
    )
    .join("")}
</div>`;

// This binding lives for one Explore session. Input never migrates to a
// replacement viewer, an XR session, or a newly focused window.
export function exploreInput(
  root: HTMLElement,
  canvas: HTMLCanvasElement,
  requestDraw: () => void,
  cancelLook: () => void,
  exit: () => void,
) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const buttons = directions.map(([name]) => root.querySelector<HTMLButtonElement>(`[data-move="${name}"]`)!);
  const held = new Map<string | number, Direction>();
  const pending = new Set<string | number>();
  let nudge: Direction | undefined;
  // Option and other modifiers can change the reported character before keyup.
  const keyId = (e: KeyboardEvent) => e.code || e.key.toUpperCase();
  let previous = 0;
  function highlight() {
    const active = new Set(held.values());
    buttons.forEach((button, i) => button.classList.toggle("moving", active.has(directions[i][0])));
  }
  function press(id: string | number, dir: number) {
    if (document.hidden || held.has(id)) return;
    if (!held.size) previous = performance.now();
    held.set(id, directions[dir][0]);
    pending.add(id);
    highlight();
    requestDraw();
  }
  function release(id: string | number, step = false) {
    if (pending.delete(id) && step) nudge = held.get(id);
    if (!held.delete(id)) return;
    highlight();
    if (held.size || nudge) requestDraw();
  }
  function stop() {
    held.clear();
    pending.clear();
    nudge = undefined;
    highlight();
    cancelLook();
  }
  window.addEventListener("blur", stop, { signal });
  window.addEventListener("pagehide", stop, { signal });
  document.addEventListener("visibilitychange", stop, { signal });
  canvas.addEventListener("blur", stop, { signal });
  root.addEventListener(
    "keydown",
    (e) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return stop();
      if (e.key === "Escape" || e.key === "Home") {
        e.preventDefault();
        e.stopPropagation();
        exit();
        return;
      }
      if (e.target !== canvas) return;
      const index = directions.findIndex(([, key]) => key === e.key.toUpperCase());
      if (index < 0) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) press(keyId(e), index);
    },
    { signal, capture: true },
  );
  root.addEventListener("keyup", (e) => release(keyId(e), true), { signal });

  buttons.forEach((button, i) => {
    button.addEventListener(
      "pointerdown",
      (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        canvas.focus({ preventScroll: true });
        button.setPointerCapture(e.pointerId);
        press(e.pointerId, i);
      },
      { signal },
    );
    button.addEventListener("pointerup", (e) => release(e.pointerId, true), { signal });
    button.addEventListener("lostpointercapture", (e) => release(e.pointerId), { signal });
    button.addEventListener("pointercancel", stop, { signal });
    button.addEventListener("contextmenu", (e) => e.preventDefault(), { signal });
    button.addEventListener(
      "click",
      (e) => {
        // Assistive technology can activate the button without a hold.
        if (e.detail === 0) {
          nudge = directions[i][0];
          requestDraw();
        }
      },
      { signal },
    );
    // A focused pad button also supports holding Space or Enter.
    button.addEventListener(
      "keydown",
      (e) => {
        if ((e.key !== " " && e.key !== "Enter") || e.ctrlKey || e.altKey || e.metaKey || e.isComposing)
          return;
        e.preventDefault();
        if (!e.repeat) press(keyId(e), i);
      },
      { signal },
    );
    button.addEventListener("blur", stop, { signal });
  });

  return {
    stop,
    destroy() {
      stop();
      lifetime.abort();
    },
    advance(offset: ExploreOffset, heading: number, pitch: number, depth: number) {
      // Releasing capture before the first pointermove can suppress both
      // lostpointercapture and the release event on the original button.
      for (const id of held.keys()) {
        if (typeof id === "number" && !buttons.some((b) => b.hasPointerCapture(id))) release(id);
      }
      if (!held.size && !nudge) return offset;
      pending.clear();
      const now = performance.now();
      const elapsed = nudge ? 0.05 : (now - previous) / 1000;
      previous = now;
      const active = new Set(held.values());
      if (nudge) active.add(nudge);
      nudge = undefined;
      const axis = (positive: Direction, negative: Direction) =>
        Number(active.has(positive)) - Number(active.has(negative));
      const input = {
        forward: axis("forward", "back"),
        right: axis("right", "left"),
        up: axis("up", "down"),
      };
      const next = stepExplore(offset, heading, pitch, input, elapsed, depth);
      // Opposed keys or the edge of the local travel range can leave the
      // eye stationary. A new input or a turn will wake the loop again.
      if (held.size && (elapsed <= 0 || next.some((v, i) => Math.abs(v - offset[i]) > 1e-9))) requestDraw();
      return next;
    },
  };
}
