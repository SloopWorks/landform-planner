import { clamp } from "./ar-math.ts";

// Only the panel's bounds in CSS pixels survive the session. An unset size lets
// the panel fit its contents as the viewer opens and closes the list of layers.
interface Layout {
  x: number;
  y: number;
  width?: number;
  height?: number;
}
const minWidth = 178,
  minHeight = 180;

function readLayout(key: string): Layout | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!value || ![value.x, value.y].every(Number.isFinite)) return;
    const { x, y, width, height } = value;
    if (width === undefined && height === undefined) return { x, y };
    if (Number.isFinite(width) && Number.isFinite(height)) return { x, y, width, height };
  } catch {
    // Storage may be unavailable or contain a damaged preference.
  }
}

export function bindOverlayPanel(root: HTMLElement, scope: string, signal: AbortSignal) {
  const key = "landform.xr.overlay.1." + scope;
  const panel = root.querySelector<HTMLElement>(".far-xr-panel")!;
  const space = panel.parentElement!;
  const handle = (name: string) => panel.querySelector<HTMLButtonElement>(`[data-panel="${name}"]`)!;
  let layout = readLayout(key);

  // Refit on rotation and menu changes without overwriting the preferred
  // dimensions when the available viewport is temporarily smaller.
  function fit() {
    const w = space.clientWidth,
      h = space.clientHeight;
    if (!w || !h) return;
    // On a short landscape screen, keep the centre placement ring uncovered.
    const side = w / 2 - 20;
    const besideRing = h < 460 && side >= minWidth;
    const preferred = besideRing ? side : w * 0.9;
    panel.style.width = Math.min(w, Math.max(minWidth, layout?.width ?? Math.min(360, preferred))) + "px";
    panel.style.maxHeight = layout?.height === undefined ? "" : "100%";
    panel.style.height =
      layout?.height === undefined ? "" : Math.min(h, Math.max(minHeight, layout.height)) + "px";
    const right = w - panel.offsetWidth,
      bottom = h - panel.offsetHeight;
    panel.style.left = clamp(layout?.x ?? (besideRing ? 0 : right / 2), 0, right) + "px";
    panel.style.top = clamp(layout?.y ?? 0, 0, bottom) + "px";
  }
  const observer = new ResizeObserver(fit);
  observer.observe(space);
  observer.observe(panel);
  signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  fit();

  function save() {
    try {
      if (layout) localStorage.setItem(key, JSON.stringify(layout));
      else localStorage.removeItem(key);
    } catch {
      // Keep adjustments usable for this session in private browsing.
    }
  }
  const bounds = () => ({
    x: panel.offsetLeft,
    y: panel.offsetTop,
    width: panel.offsetWidth,
    height: panel.offsetHeight,
  });
  let drag: { start: PointerEvent; box: ReturnType<typeof bounds>; prior?: Layout } | undefined;
  function adjust(size: boolean, box: ReturnType<typeof bounds>, dx: number, dy: number) {
    const w = space.clientWidth,
      h = space.clientHeight;
    const { x, y, width, height } = box;
    layout = size
      ? { x, y, width: clamp(width + dx, minWidth, w - x), height: clamp(height + dy, minHeight, h - y) }
      : { ...layout, x: clamp(x + dx, 0, w - width), y: clamp(y + dy, 0, h - height) };
    fit();
  }
  for (const action of ["move", "size"]) {
    const button = handle(action);
    const size = action === "size";
    button.addEventListener(
      "pointerdown",
      (e) => {
        if (drag || e.button !== 0 || !e.isPrimary) return;
        button.setPointerCapture(e.pointerId);
        drag = { start: e, box: bounds(), prior: layout };
      },
      { signal },
    );
    button.addEventListener(
      "pointermove",
      (e) => {
        if (drag?.start.pointerId !== e.pointerId) return;
        adjust(size, drag.box, e.clientX - drag.start.clientX, e.clientY - drag.start.clientY);
      },
      { signal },
    );
    button.addEventListener(
      "pointerup",
      (e) => {
        if (drag?.start.pointerId !== e.pointerId) return;
        drag = undefined;
        save();
      },
      { signal },
    );
    const cancel = (e: PointerEvent) => {
      if (drag?.start.pointerId !== e.pointerId) return;
      layout = drag.prior;
      drag = undefined;
      fit();
    };
    button.addEventListener("pointercancel", cancel, { signal });
    button.addEventListener("lostpointercapture", cancel, { signal });
    button.addEventListener(
      "keydown",
      (e) => {
        if (drag || !e.key.startsWith("Arrow")) return;
        e.preventDefault();
        e.stopPropagation();
        const step = e.shiftKey ? 32 : 8;
        adjust(
          size,
          bounds(),
          e.key === "ArrowRight" ? step : e.key === "ArrowLeft" ? -step : 0,
          e.key === "ArrowDown" ? step : e.key === "ArrowUp" ? -step : 0,
        );
        save();
      },
      { signal },
    );
  }
  handle("reset").addEventListener(
    "click",
    () => {
      drag = layout = undefined;
      save();
      fit();
    },
    { signal },
  );
}
