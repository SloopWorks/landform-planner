import type { ViewState } from "./view.ts";
import type { ARPoint } from "../shared/ar-contract.ts";
import { angle } from "./ar-hud.ts";
import { bearing, distance, fieldSurvey, mPerFt, type Sample } from "./ar-math.ts";
import { downloadFlags } from "./ar-flags.ts";

export function stations(
  root: HTMLElement,
  v: ViewState,
  sample: Sample,
  a: ARPoint,
  b: ARPoint,
  change: () => void,
) {
  const form = root.querySelector<HTMLFormElement>("#far-coords")!;
  const problem = root.querySelector<HTMLElement>("#far-problem")!;
  const pair = root.querySelector<HTMLElement>("#far-pair")!;
  const [first, last] = form.querySelectorAll("input");
  const { transform: t, u } = v;
  const previewOnly = !fieldSurvey(v.site.dataset);
  const unit = u.symbol("ft"),
    factor = u.factor("ft");
  const btn = (id: string) => root.querySelector<HTMLButtonElement>(`[data-act="${id}"]`)!;
  let edit: "A" | "B" = "A",
    zoom = 1;
  const fields = t ? ["Latitude", "Longitude"] : ["East (" + unit + ")", "South (" + unit + ")"];
  form.querySelectorAll("span").forEach((s, i) => (s.textContent = fields[i]));
  function guard(message: string) {
    problem.textContent = message;
    for (const id of ["stand", "download", "align", "confirm", "field", "A", "B", "in", "out", "done"]) {
      for (const action of root.querySelectorAll<HTMLButtonElement>(`[data-act="${id}"]`))
        action.disabled = true;
    }
    btn("revert").hidden = false;
  }
  form.oninput = () => guard("Choose Set " + edit + " to apply the coordinates.");
  function sync() {
    btn("revert").hidden = true;
    for (const id of ["A", "B", "done"]) btn(id).disabled = false;
    problem.textContent = "";
    const [x, y] = edit === "A" ? a : b;
    if (t) {
      const [lon, lat] = t.toGeo(x, y);
      first.value = lat.toFixed(7);
      last.value = lon.toFixed(7);
    } else {
      first.value = (x * factor).toFixed(2);
      last.value = (y * factor).toFixed(2);
    }
    form.querySelector("button")!.textContent = "Set " + edit;
    for (const id of ["A", "B"]) btn(id).setAttribute("aria-pressed", String(id === edit));
    btn("in").disabled = zoom === 16;
    btn("out").disabled = zoom === 1;
    const d = distance(a, b);
    pair.textContent = "A → B  ·  " + u.format(d, "ft", 1) + "  ·  " + angle(bearing(a, b)) + " grid";
    if (previewOnly) problem.textContent = v.site.dataset?.proposedGrade
      ? "Preview only. Clear the proposed grade for field alignment."
      : "Preview only. Use a fine bare-earth survey for field alignment.";
    else if (d * mPerFt < 3) problem.textContent = "Move the flags at least 3 m apart.";
    for (const id of ["stand", "download", "align", "confirm", "field"]) {
      for (const action of root.querySelectorAll<HTMLButtonElement>(`[data-act="${id}"]`))
        action.disabled = d * mPerFt < 3 || (previewOnly && id !== "stand");
    }
  }
  function place(point?: ARPoint) {
    if (!point) {
      guard("Choose a point on valid mapped terrain.");
      return;
    }
    if (edit === "A") a = point;
    else b = point;
    sync();
    change();
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    const p = first.valueAsNumber,
      q = last.valueAsNumber;
    let point: ARPoint | undefined;
    try {
      if (!t) point = sample(p / factor, q / factor);
      else if (Math.abs(q) <= 180 && Math.abs(p) <= 90) point = sample(...t.toLocal(q, p));
    } catch {
      /* Invalid projection. */
    }
    place(point);
  };
  sync();
  return {
    get dirty() {
      return !btn("revert").hidden;
    },
    get a() {
      return a;
    },
    get b() {
      return b;
    },
    get edit() {
      return edit;
    },
    get zoom() {
      return zoom;
    },
    sync,
    place,
    action(id: string) {
      if (id === "download") {
        downloadFlags(v, a, b);
        return;
      }
      if (id === "A" || id === "B") edit = id;
      if (id === "in") zoom = Math.min(16, zoom * 2);
      if (id === "out") zoom = Math.max(1, zoom / 2);
      sync();
    },
  };
}
