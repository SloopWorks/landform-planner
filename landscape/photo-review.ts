// Local inspection only. Reticles share the actual screen view matrix, not
// a JPEG projection. They do not represent ground, visibility or world scale.
import type { PhotoAnchor, PhotoAnchors } from "../shared/photo-anchors.ts";
type Actions = {
  jump: (station: number, target: PhotoAnchor["display"]) => void;
  redraw: () => void;
  matched: (mark: PhotoAnchor) => boolean;
  associate?: (mark: PhotoAnchor) => void;
};

export function projectAnchor(clip: Float32Array, [x, y, z]: PhotoAnchor["display"]) {
  const row = (i: number) => x * clip[i] + y * clip[i + 4] + z * clip[i + 8] + clip[i + 12];
  const w = row(3);
  if (!(w > 0 && Math.abs(row(2)) <= w)) return;
  const u = row(0) / w,
    v = row(1) / w;
  if (!(Math.abs(u) <= 1 && Math.abs(v) <= 1)) return;
  return { x: (1 + u) / 2, y: (1 - v) / 2 };
}

// The shader crops a cylinder in arbitrary scene coordinates. Framing is
// solely for inspection and never changes any display or geographic position.
type Point = PhotoAnchor["display"];
function inCrop([x, y, z]: Point, c: Point) {
  return Math.hypot(x - c[0], z - c[2]) <= 3.65 && Math.abs(y - c[1]) <= 2.4;
}
export function tableCenter(marks: PhotoAnchor[]): Point {
  const origin: Point = [0, 0, 0];
  const visible = (c: Point) => marks.filter((m) => inCrop(m.display, c)).length;
  const baseline = visible(origin);
  if (baseline === marks.length) return origin;
  const center = origin.map((_, i) => {
    const axis = marks.map((m) => m.display[i]);
    return (Math.min(...axis) + Math.max(...axis)) / 2;
  }) as Point;
  // Never reframe around a lone point or a remote outlier.
  return Math.hypot(...center) <= 8 && visible(center) > Math.max(1, baseline) ? center : origin;
}

export function photoReview(data: PhotoAnchors, start: number, actions: Actions) {
  const { marks } = data;
  const center = tableCenter(marks);
  let selected = marks.findIndex((m) => m.stations.includes(start));
  if (selected < 0) selected = 0;
  let visible = true;
  let station: number | undefined = start;
  const layer = document.createElement("div");
  layer.className = "pa-layer";
  layer.setAttribute("aria-hidden", "true");
  const dots = marks.map((m, i) => {
    const dot = document.createElement("span");
    dot.className = "pa-point";
    dot.dataset.role = m.role;
    dot.dataset.anchor = String(i);
    const label = document.createElement("b");
    label.textContent = m.id;
    dot.append(label);
    layer.append(dot);
    return dot;
  });
  const card = document.createElement("section");
  card.className = "pa-review";
  card.setAttribute("aria-label", "Photo landmarks");
  card.innerHTML = `
    <div class="pa-title"><strong>Photo landmarks</strong><label><input type="checkbox" checked> Show</label></div>
    <select aria-label="Photo landmark" data-pa="mark"></select>
    <div class="pa-readout" aria-live="polite"><div class="pa-label"></div><div class="pa-metrics"></div></div>
    <div class="pa-steps">
      <button type="button" class="button" data-pa="prev" aria-label="Previous observed camera">‹</button>
      <button type="button" class="button" data-pa="focus">Find in camera</button>
      <button type="button" class="button" data-pa="next" aria-label="Next observed camera">›</button>
    </div>
    <div class="pa-hint"></div>
    <div class="pa-warning"></div>
    <button type="button" class="button" data-pa="map">Match point on map</button>
    <small>Local photo estimates only. Markers can show through objects.</small>`;
  const enabled = card.querySelector("input")!;
  const picker = card.querySelector("select")!;
  const label = card.querySelector<HTMLElement>(".pa-label")!;
  const metrics = card.querySelector<HTMLElement>(".pa-metrics")!;
  const hint = card.querySelector<HTMLElement>(".pa-hint")!;
  const warning = card.querySelector<HTMLElement>(".pa-warning")!;
  const button = (key: string) => card.querySelector<HTMLButtonElement>('[data-pa="' + key + '"]')!;
  picker.replaceChildren(
    ...marks.map(
      (m, i) =>
        new Option(
          m.id +
            " · " +
            (m.role === "check" ? "Reserved check" : "Fit point") +
            " · " +
            (m.label || "Unnamed"),
          String(i),
        ),
    ),
  );
  const mark = () => marks[selected];
  function describe() {
    const m = mark();
    picker.value = String(selected);
    label.textContent = m.label || "Unnamed photo landmark";
    metrics.textContent = m.stations.length + " photos · " + m.maxPx.toFixed(2) + " px max error";
    warning.textContent = m.critical.length
      ? "Needs camera" +
        (m.critical.length === 1 ? " " : "s ") +
        m.critical.map((i) => i + 1).join(", ") +
        (m.critical.length === 1
          ? ". Without this photo the point fails the image check."
          : ". Removing any one breaks the image check.")
      : "";
    button("map").hidden = !actions.associate;
    button("map").textContent = actions.matched(m) ? "Review map match" : "Match point on map";
    for (const [i, dot] of dots.entries()) dot.classList.toggle("pa-current", i === selected);
  }
  function jump(step: number) {
    const m = mark();
    const index = station === undefined ? -1 : m.stations.indexOf(station);
    const n = m.stations.length;
    let at = index;
    if (index < 0) {
      const current = station ?? start;
      at = m.stations.findIndex((i) => i >= current);
      if (at < 0) at = 0;
      if (step < 0) at = (at + n - 1) % n;
    } else at = (index + n + step) % n;
    enabled.checked = visible = true;
    actions.jump(m.stations[at], m.display);
  }
  button("prev").onclick = () => jump(-1);
  button("next").onclick = () => jump(1);
  button("focus").onclick = () => jump(0);
  button("map").onclick = () => actions.associate?.(mark());
  enabled.onchange = () => {
    visible = enabled.checked;
    actions.redraw();
  };
  picker.onchange = () => {
    selected = picker.selectedIndex;
    enabled.checked = visible = true;
    describe();
    if (station !== undefined) jump(0);
    else actions.redraw();
  };
  describe();
  let positions: ({ x: number; y: number } | undefined)[] = [];
  function selectAt(u: number, v: number, w: number, h: number) {
    if (!visible) return;
    let best = 19,
      choice = -1;
    positions.forEach((pt, i) => {
      if (!pt) return;
      const d = Math.hypot(pt.x * w - u, pt.y * h - v);
      if (d < best) {
        best = d;
        choice = i;
      }
    });
    if (choice >= 0) {
      selected = choice;
      describe();
      actions.redraw();
    }
  }
  function frame(host: HTMLElement, clip: Float32Array, index?: number) {
    station = index;
    if (layer.parentElement !== host) host.append(layer);
    layer.hidden = !visible;
    if (!visible) {
      hint.textContent = "Markers hidden";
      return;
    }
    positions = marks.map((m, i) => {
      const dot = dots[i];
      // Match the miniature crop in gaussian-gl.ts.
      const pt =
        index === undefined && !inCrop(m.display, center) ? undefined : projectAnchor(clip, m.display);
      dot.hidden = !pt;
      if (!pt) return;
      dot.style.left = pt.x * 100 + "%";
      dot.style.top = pt.y * 100 + "%";
      dot.classList.toggle("pa-left", pt.x > 0.7);
      dot.classList.toggle("pa-inferred", index !== undefined && !m.stations.includes(index));
      return pt;
    });
    const m = mark();
    const at = index === undefined ? -1 : m.stations.indexOf(index);
    const text = !positions[selected]
      ? "Outside this view · Find in camera"
      : index === undefined
        ? "Tap any point to inspect it"
        : at === -1
          ? "Projected here · No pick at this camera"
          : "Camera " + (index + 1) + " · Observation " + (at + 1) + " of " + m.stations.length;
    if (hint.textContent !== text) hint.textContent = text;
  }
  return {
    card,
    center,
    frame,
    selectAt,
    describe,
    clear: () => {
      positions = [];
      layer.remove();
      hint.textContent = "Waiting for 3D view";
    },
  };
}
