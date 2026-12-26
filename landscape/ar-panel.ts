import type { ARLayer } from "./ar-contract.ts";
import type { ViewState } from "./view.ts";
import { imageAsset, readImage, surfaceChoices } from "./ar-surfaces.ts";

export function layerPanel(
  root: HTMLDialogElement,
  design: HTMLCanvasElement | null | undefined,
  enabled: Set<string>,
  change: () => void,
  redraw: () => void,
  apply: (src: TexImageSource | undefined) => void,
) {
  const get = (s: string) => root.querySelector<HTMLElement>("#far-" + s)!;
  const menu = get("tint") as HTMLSelectElement;
  const note = get("note"),
    key = get("key"),
    legend = get("legend"),
    options = get("layers");
  const alpha = get("opacity") as HTMLInputElement;
  let items: ReturnType<typeof surfaceChoices> = [],
    images = new Map<string, string>(),
    seq = 0;
  function swatch(color: string, text: string) {
    const span = document.createElement("span");
    const dot = document.createElement("i");
    dot.style.backgroundColor = color;
    span.append(dot, text);
    return span;
  }
  function hint(v: string) {
    legend.hidden = !v;
    legend.textContent = v;
  }
  async function paint() {
    const id = menu.value,
      stamp = ++seq;
    const item = items.find((s) => s.id === id),
      src = images.get(id);
    const title = menu.selectedOptions[0]?.textContent || "";
    note.textContent =
      item?.note ??
      (id ? "Study raster draped over mapped ground." : "Choose a single surface to compare with the lines.");
    key.replaceChildren(...(item?.legend || []).map((k) => swatch(k.color, k.label)));
    alpha.disabled = !id;
    hint("");
    apply(undefined);
    if (!id) return;
    try {
      const result = src ? await readImage(src) : item?.draw();
      if (stamp !== seq || !root.open) return;
      if (!result) throw Error();
      apply(result);
      hint(title + " · " + alpha.value + "%");
    } catch {
      if (stamp === seq) {
        note.textContent = title + " could not be rendered.";
        hint(note.textContent);
        apply(undefined);
      }
    }
  }
  menu.onchange = paint;
  alpha.oninput = () => {
    alpha.previousElementSibling!.textContent = alpha.value + "%";
    if (menu.value) hint(menu.selectedOptions[0].text + " · " + alpha.value + "%");
    redraw();
  };
  const search = get("find") as HTMLInputElement;
  const only = root.querySelector<HTMLButtonElement>('[data-act="visible"]')!;
  let status = "";
  function filter() {
    const query = search.value.trim().toLocaleLowerCase();
    const visible = only.getAttribute("aria-pressed") === "true";
    const rows = options.querySelectorAll("label");
    let found = 0,
      count = 0;
    for (const row of rows) {
      const checked = row.querySelector("input")!.checked;
      if (checked) count++;
      row.hidden = (visible && !checked) || !row.textContent?.toLocaleLowerCase().includes(query);
      if (!row.hidden) found++;
    }
    const result = visible || query ? (found ? found + " matches. " : "No matches. ") : "";
    get("loading").textContent =
      status === "Reading site layers…"
        ? status
        : result + count + " of " + rows.length + " groups visible. " + status;
  }
  search.oninput = filter;
  only.onclick = () => {
    only.setAttribute("aria-pressed", String(only.getAttribute("aria-pressed") !== "true"));
    filter();
  };
  function sync() {
    for (const input of options.querySelectorAll("input")) input.checked = enabled.has(input.value);
    filter();
  }
  function refresh(v: ViewState, layers: ARLayer[], available: boolean) {
    const id = menu.value;
    items = surfaceChoices(v, design);
    images = new Map();
    menu.replaceChildren(new Option("None", ""));
    for (const [name, title] of [
      ["aerial", "Aerial imagery"],
      ["hillshade", "Shaded relief"],
      ["slope", "Slope"],
    ]) {
      const src = imageAsset(v, name as "aerial" | "hillshade" | "slope");
      if (src) {
        images.set(name, src);
        menu.add(new Option(title, name));
      }
    }
    for (const item of items) menu.add(new Option(item.title, item.id));
    menu.value = id;
    if (menu.selectedIndex < 0) menu.selectedIndex = 0;
    menu.disabled = !available;
    void paint();
    alpha.previousElementSibling!.textContent = alpha.value + "%";
    options.replaceChildren(
      ...layers.map((l) => {
        const row = document.createElement("label");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.value = l.id;
        input.checked = enabled.has(l.id);
        input.setAttribute("aria-label", l.title);
        input.onchange = () => {
          if (input.checked) enabled.add(l.id);
          else enabled.delete(l.id);
          change();
          if (row.hidden) only.focus({ preventScroll: true });
        };
        const text = document.createElement("div"),
          detail = document.createElement("small");
        detail.textContent = l.note || "";
        detail.id = "far-source-" + l.id;
        if (l.note) input.setAttribute("aria-describedby", detail.id);
        text.append(swatch(l.color, l.title), detail);
        row.append(input, text);
        return row;
      }),
    );
    status = v.pending ? "Reading site layers…" : available ? "" : "Ground surfaces need WebGL.";
    filter();
  }
  return {
    refresh,
    sync,
    resetFilter() {
      search.value = "";
      only.setAttribute("aria-pressed", "false");
      filter();
    },
    select(id: string) {
      menu.value = id;
      if (menu.selectedIndex < 0) menu.selectedIndex = 0;
      void paint();
    },
    opacity: () => +alpha.value / 100,
  };
}
