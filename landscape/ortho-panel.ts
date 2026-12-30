import { overviewDate } from "./imagery-date.ts";
import { z } from "zod";
import type { Site } from "./model.ts";
import { readImage } from "./ar-surfaces.ts";
import { propertyFrame } from "./property-frame.ts";
import { readOrtho, wipeOrtho, type PrivateOrtho } from "./private-ortho.ts";
import { viewport } from "./landmark-viewport.ts";
import { escape } from "./markup.ts";

export type Orthophoto = PrivateOrtho & {
  source: string;
  date: string | null;
  kind?: "photo" | "relief";
};
const reliefPrefix = "Shaded relief · ";
export const orthoKey = "local-orthophoto";
const datePattern = z.union([z.string().regex(/^\d{4}(-(?:0[1-9]|1[0-2]))?$/), z.iso.date()]);
export const orthoDetails = (tile: PrivateOrtho) =>
  tile.crs +
  " · " +
  tile.spacingM.map((x) => Number(x.toPrecision(4))).join(" × ") +
  " m pixels · " +
  (tile.coverage * 100).toFixed(1) +
  "% of study rectangle";
export function orthoLayer(tile: Orthophoto) {
  return {
    id: orthoKey,
    title: tile.kind === "relief" ? "Local shaded relief" : "Local orthophoto",
    note: [tile.source, tile.date || "Date unknown", orthoDetails(tile), "Private · relief in gaps"].join(
      " · ",
    ),
    draw: () => tile.canvas,
    legend: () => [],
  };
}

/** This sibling dialog owns its in-progress image. Commit only on explicit
 * selection. No aerial, input paths or attribution are written to ViewState. */
export function openOrtho(
  site: Site,
  url: string | undefined,
  previous: Orthophoto | undefined,
  onClose: (choice: Orthophoto | null | undefined) => void,
) {
  const frame = propertyFrame(site.dataset),
    d = site.dataset;
  if (!d || !frame) throw Error("A complete projected study reference is required.");
  const dialog = document.createElement("dialog");
  dialog.className = "lm-editor ot-editor";
  dialog.setAttribute("aria-labelledby", "ot-title");
  dialog.innerHTML = `<header class="lm-header">
  <div><h2 id="ot-title">Compare a local image</h2><p>North up · Private to this tab</p></div>
  <button class="button" id="ot-cancel" type="button">Cancel</button></header>
  <div class="lm-work">
    <section class="lm-views">
      <div class="lm-picture"><canvas tabindex="0" aria-label="Compare study imagery from above. Drag to pan, use plus and minus to zoom."></canvas></div>
      <div class="ot-controls"><label for="ot-split">Local</label><input id="ot-split" type="range" min="0" max="100" value="50" aria-label="Local share of map" disabled><span>Study</span>
      <div class="lm-zoom"><button class="button" id="ot-out" aria-label="Zoom out">−</button><button class="button" id="ot-fit">Fit</button><button class="button" id="ot-in" aria-label="Zoom in">+</button></div></div>
      <p class="lm-tip" id="ot-credit">Loading study imagery…</p>
    </section>
    <div class="lm-side">
      <div class="lm-content">
        <h3>Map reference</h3>
        <p>Use a registered image in ${escape(frame.crs)}. Check distinct features even when the coordinates match.</p>
        <label>Image type<select id="ot-kind"><option value="photo">Orthophoto</option><option value="relief">Shaded relief</option></select></label>
        <p id="ot-warning" hidden>Use a rendered relief image. Roof edges, tree cover and shadows can differ from walls. Colors supply no heights. Automatic map hints are off.</p>
        <label>Local GeoTIFF<input type="file" id="ot-file" accept=".tiff,.tif"></label>
        <details><summary>Supported files</summary><p>One north-up PixelIsArea image. Uncompressed 8-bit RGB with optional transparent gaps. Up to 24 MiB, 4096 pixels on each side and 6 million pixels total. Use classic TIFF with no overviews.</p></details>
        <p id="ot-status" role="status"></p>
        <p id="ot-details"></p>
        <label>Image source<input maxlength="180" id="ot-source" value="Local orthophoto"></label>
        <label>Source date, if known<input id="ot-date" maxlength="10" placeholder="YYYY, YYYY-MM or YYYY-MM-DD"></label>
        <button type="button" class="button primary" id="ot-apply" disabled>Show on study table</button>
        ${previous ? '<button class="button" id="ot-remove" type="button">Remove local image</button>' : ""}
        <p>Transparent gaps show the background here and relief on the table. This image cannot change the terrain or survey. Shared projects, exports and Field AR exclude it.</p>
      </div>
    </div>
  </div>`;
  document.body.append(dialog);
  dialog.showModal();
  const q = (id: string) => dialog.querySelector<HTMLInputElement>("#ot-" + id)!;
  const status = (s: string) => {
    q("status").textContent = s;
  };
  const source = q("source"),
    date = q("date"),
    split = q("split");
  const w = d.width,
    h = d.height;
  let image: HTMLImageElement | undefined,
    tile: PrivateOrtho | undefined = previous;
  let preview: HTMLCanvasElement | undefined;
  let job: AbortController | undefined;
  let closed = false;
  const kind = dialog.querySelector<HTMLSelectElement>("#ot-kind")!;
  const isRelief = () => kind.value === "relief";
  kind.value = previous?.kind ?? "photo";
  function describeKind() {
    q("warning").hidden = !isRelief();
    source.placeholder = isRelief() ? "Survey, surface and processing" : "Image provider";
  }
  describeKind();
  kind.onchange = () => {
    describeKind();
    if (source.value === "Local orthophoto" && isRelief()) source.value = "";
  };
  if (previous) {
    source.value = isRelief() ? previous.source.slice(reliefPrefix.length) : previous.source;
    date.value = previous.date ?? "";
  }
  const view = viewport({
    canvas: dialog.querySelector("canvas")!,
    width: w,
    height: h,
    choose: () => {},
    draw(ctx, screen, k) {
      const visual = preview ?? image;
      const [x, y] = screen([0, 0]);
      if (visual) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(visual, x, y, w * k, h * k);
      }
      if (tile && image) {
        const divider =
          x + (w * k * Math.round((tile.canvas.width * split.valueAsNumber) / 100)) / tile.canvas.width;
        ctx.fillStyle = "#fff";
        ctx.fillRect(divider - 1, y, 2, h * k);
      }
      ctx.beginPath();
      for (const p of site.boundary) ctx.lineTo(...screen(p));
      ctx.closePath();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#adffdc";
      ctx.stroke();
    },
  });
  function refresh() {
    split.disabled = !tile || !image;
    q("apply").disabled = !tile || !!job;
    q("details").textContent = tile ? orthoDetails(tile) : "";
    q("credit").textContent = image
      ? (tile ? "Drag the slider to compare. Study · " : "Study · ") +
        [d!.aerialCredit || "Aerial", overviewDate(d)].join(" · ")
      : tile
        ? "Local image only · Study aerial unavailable"
        : "Select a local file to preview it here.";
    preview =
      tile && image
        ? wipeOrtho(
            tile,
            image,
            split.valueAsNumber / 100,
            preview === previous?.canvas ? undefined : preview,
          )
        : tile?.canvas;
    view.draw();
  }
  function close(choice?: Orthophoto | null) {
    if (closed) return;
    closed = true;
    job?.abort();
    view.destroy();
    dialog.close();
    dialog.remove();
    onClose(choice);
  }
  split.oninput = refresh;
  q("cancel").onclick = () => close();
  if (previous) q("remove").onclick = () => close(null);
  dialog.oncancel = (e) => {
    e.preventDefault();
    close();
  };
  q("in").onclick = () => view.resize(1.6);
  q("out").onclick = () => view.resize(1 / 1.6);
  q("fit").onclick = () => view.reset();
  q("file").onchange = async () => {
    const input = q("file"),
      file = input.files?.[0];
    if (!file) return;
    input.value = "";
    job?.abort();
    const task = (job = new AbortController());
    tile = preview = undefined;
    status("Checking image…");
    refresh();
    try {
      const imported = await readOrtho(file, site, task.signal);
      task.signal.throwIfAborted();
      tile = imported;
      source.value = isRelief() ? "" : "Local orthophoto";
      date.value = "";
      status("");
      view.reset();
    } catch (e) {
      if (!task.signal.aborted) status((e as Error).message);
    } finally {
      if (job === task && !closed) {
        job = undefined;
        refresh();
      }
    }
  };
  q("apply").onclick = () => {
    if (!tile || job) return;
    if (!source.value.trim()) return status("Enter the image source.");
    const when = date.value.trim();
    if (when && !datePattern.safeParse(when).success)
      return status("Use a year, year and month, or a calendar date.");
    close({
      ...tile,
      kind: isRelief() ? "relief" : "photo",
      source: (isRelief() ? reliefPrefix : "") + source.value.trim(),
      date: when || null,
    });
  };
  refresh();
  if (url)
    void readImage(url)
      .then((img) => {
        if (!closed) {
          image = img;
          refresh();
        }
      })
      .catch(() => {});
  return () => close();
}
