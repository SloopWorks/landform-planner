import type { Annotation, Point, ProjectLayer, Room } from "../shared/project.ts";
import { attachment, attachmentFields } from "./mark-attachments.ts";
import { gradePassWeight, type GradeInfo } from "./grade.ts";
import type { WorkspaceBridge } from "./workspace-client.ts";
import { escape as e } from "./markup.ts";
import { dimensions, editTools, layerKey } from "./edit-tools.ts";
import { profileBadge } from "./profile-badge.ts";
import type { XY } from "./types.ts";

export const button = (key: string, text: string, style = "", id = "") =>
  `<button type="button" data-edit="${key}" class="button ${style}" data-id="${e(id)}">${e(text)}</button>`;
export const back = button("back", "Back to layers", "quiet");
export const cancel = button("back", "Cancel", "quiet");
const row = (contents: string) => `<div class="ed-row">${contents}</div>`;
export const layers = (room: Room) => [{ id: "", name: "General" }, ...(room.layers ?? [])];

export function palette(info: GradeInfo) {
  return `<div class="ed-palette" role="group" aria-label="Drawing tools">${Object.entries(editTools)
    .map(
      ([key, tool]) =>
        `<button type="button" data-tool="${key}" title="${e(tool.hint)}">
      <svg viewBox="0 0 24 24" class="od-icon" aria-hidden="true"><path d="${tool.icon}"/></svg>${tool.title}</button>`,
    )
    .join(
      "",
    )}</div>${info.count ? '<p class="ed-proposed">Proposed terrain · ' + info.count + " strokes</p>" : ""}`;
}

export function ground(bridge: WorkspaceBridge, spot: XY, proposed: boolean) {
  const [x, y] = spot;
  const n = (v: number) => bridge.measure.format(v, "ft", 1);
  const point = bridge.checkPoint(spot);
  const d = bridge.spacing();
  const [l, r, t, b] = [
    [x - d, y],
    [x + d, y],
    [x, y - d],
    [x, y + d],
  ].map(([i, j]) => bridge.checkPoint([i, j])?.[2]);
  const slope =
    point && l != null && r != null && t != null && b != null
      ? ((Math.hypot(r - l, b - t) * 50) / d).toFixed(1) + "%"
      : "Unknown";
  return `<div class="ed-reading"><div><small>${proposed ? "Proposed" : "Ground"}</small><strong>${point ? e(n(point[2])) : "Unknown"}</strong></div>
    <div><small>Local slope</small><strong>${slope}</strong></div>
    <small>${e(n(x))} east · ${e(n(y))} south from grid origin</small></div>`;
}
export function geometry(bridge: WorkspaceBridge, points: Point[]) {
  const { length, area } = dimensions(points);
  return length
    ? `<p>${e(bridge.measure.format(length, "ft", 1))} on map${area ? " · " + e(bridge.measure.format(area / 43560, "acres", 3)) : ""}</p>`
    : "";
}

export function layerCheck(id: string, name: string, hidden: Set<string>) {
  return `<label><input type="checkbox" data-layer-toggle="${e(id)}" ${hidden.has(id) ? "" : "checked"}><span>${e(name)}</span></label>`;
}
export function layerList(room: Room, hidden: Set<string>, manage: boolean) {
  return (
    `<div class="ed-row"><h3>Project layers</h3>${hidden.size ? button("show-all", "Show all", "quiet") : ""}${manage ? button("new-layer", "+ New", "quiet") : ""}</div>` +
    layers(room)
      .map((l) => {
        const marks = room.annotations.filter((a) => layerKey(a) === l.id);
        return `<section class="ed-layer">
        <div class="ed-row">${layerCheck(l.id, l.name, hidden)}<small>${marks.length}</small>
        ${manage && l.id ? button("manage", "Manage", "quiet", l.id) : ""}</div>
        ${
          hidden.has(l.id)
            ? ""
            : marks
                .map(
                  (m) => `<button type="button" data-edit="inspect" data-id="${e(m.id)}" class="ed-mark">
          <i style="background:${/^#[\da-f]{6}$/i.test(m.color) ? m.color : "#345a4c"}" class="${m.points.length > 1 ? "ed-path" : ""}"></i>
          <span>${e(m.label)}<small>${e(m.author)}${m.media?.length ? " · " + m.media.length + (m.media.length === 1 ? " attachment" : " attachments") : ""}</small></span>
          <span aria-hidden="true">›</span></button>`,
                )
                .join("")
        }
      </section>`;
      })
      .join("")
  );
}

export function layerForm(layer?: ProjectLayer) {
  return `<form data-edit-form="layer"><h3>${layer ? "Manage layer" : "New project layer"}</h3>
    <label>Layer name<input name="name" autocomplete="off" maxlength="60" required value="${e(layer?.name)}" placeholder="Orchard, access road…"></label>
    ${layer ? "<p>Created by " + e(layer.author) + "</p>" : ""}
    ${row(`<button class="button primary">${layer ? "Rename" : "Create layer"}</button>${cancel}`)}
    ${layer ? button("remove-layer", "Delete empty layer", "ed-danger") : ""}</form>`;
}

// A deliberately small, non-recursive Markdown subset. Text is escaped
// before introducing any markup. URLs have a separate, validated control.
export function markdown(note: string) {
  return e(note)
    .split("\n")
    .map((line) => {
      const text = line.replace(/^[-*] /, "• ").replace(/\*\*([^*]+)\*\*|\*([^*]+)\*|\x60([^\x60]+)\x60/g, (_, bold, italic, code) =>
        bold
          ? "<strong>" + bold + "</strong>"
          : italic
            ? "<em>" + italic + "</em>"
            : "<code>" + code + "</code>",
      );
      if (/^#{1,3} /.test(text)) return "<b>" + text.replace(/^#+ /, "") + "</b>";
      return text;
    })
    .join("<br>");
}

export function markForm(room: Room, target: string, local: boolean, mark?: Annotation) {
  return `<form data-edit-form="mark">
    <label>Title<input name="label" maxlength="160" required autocomplete="off" placeholder="What’s here?" value="${e(mark?.label)}"></label>
    <label>Project layer<select name="layer">${layers(room)
      .map((l) => `<option value="${e(l.id)}" ${target === l.id ? "selected" : ""}>${e(l.name)}</option>`)
      .join("")}</select></label>
    <label>Notes<textarea name="note" maxlength="2000" rows="3" placeholder="Use **bold**, *italic* or a list">${e(mark?.note)}</textarea></label>
    ${attachmentFields(local, mark?.media)}
    ${row(`<button class="button primary">${mark ? "Save edits" : local ? "Add mark" : "Share mark"}</button>${cancel}`)}
  </form>`;
}

export function inspect(mark: Annotation, layer: string, editable: boolean, hosted: boolean) {
  return `<div class="ed-row">${back}${button("locate", "Locate", "quiet")}</div>
    <div><small>${e(layer)}</small><h2>${e(mark.label)}</h2></div>
    ${profileBadge(mark.author, mark.color)}
    ${mark.note ? '<div class="ed-note">' + markdown(mark.note) + "</div>" : ""}
    ${(mark.media ?? []).map((m, i) => attachment(m, i, hosted)).join("")}
    ${mark.media?.some((m) => "url" in m) ? "<small>Opening an external link or preview contacts the displayed website.</small>" : ""}
    ${editable ? row(button("edit-mark", "Edit mark", "primary") + button("remove-mark", "Delete", "ed-danger")) : ""}`;
}
export function brushProfile(bridge: WorkspaceBridge, radius: number, delta: number) {
  const change = (delta > 0 ? "+" : "") + bridge.measure.format(delta, "ft", 5);
  const width = bridge.measure.format(2 * radius, "ft", 2);
  const base = delta > 0 ? 39 : 5;
  const points = Array.from({ length: 49 }, (_, i) => {
    const y = base - Math.sign(delta) * 34 * gradePassWeight(i / 24 - 1);
    return `${4 + 3 * i},${y.toFixed(2)}`;
  });
  return `<svg viewBox="0 0 152 44" aria-hidden="true" style="color:${delta < 0 ? "#b34d1b" : "#096e82"}">
    <path d="M${points.join("L")}" fill="currentColor" fill-opacity=".14" stroke="currentColor" stroke-width="2"/>
    <path d="M4 ${base}H148M76 5V39" stroke="currentColor" stroke-dasharray="3 3"/></svg>
    <small>One full pass<br><b>${e(change)}</b> at center<br>${e(width)} wide</small>`;
}

export function gradeForm(
  bridge: WorkspaceBridge,
  info: GradeInfo,
  radius: number,
  delta: number,
  ready: boolean,
) {
  const u = bridge.measure;
  const display = (n: number) => Number((n * u.factor("ft")).toFixed(6));
  const unit = u.symbol("ft");
  return `<div class="ed-row"><h3>Grade proposal</h3>${!ready && info.count ? button("back", "Done", "quiet") : cancel}</div>
    <p>Raise or lower the ground with a soft edge. Each pass adds to the last. Applying changes the property model and closes private Site model imports. Original files stay intact.</p>
    ${
      info.available && info.count < info.limit
        ? `<form data-edit-form="grade" data-factor="${u.factor("ft")}">
    <div class="ed-row"><label>Radius (${e(unit)})<input id="edit-radius" type="number" step="any" required min="${display(info.minRadius)}" max="${display(200)}" value="${display(radius)}"></label>
    <label>Change (${e(unit)})<input id="edit-delta" type="number" step="any" required min="${display(-5)}" max="${display(5)}" value="${display(delta)}"></label></div>
    <div class="ed-brush">${brushProfile(bridge, radius, delta)}</div>
    <small>Use a negative change to lower the ground. The band on the map shows the brush width.</small>
    <button class="button" data-edit="draw">${ready ? "Redraw" : "Draw stroke"}</button>
    ${ready ? button("apply-grade", "Apply grade", "primary") : ""}</form>`
        : "<p>" + e(info.reason || "Stroke limit reached.") + "</p>"
    }
    ${
      info.count
        ? `<p>${info.count} of ${info.limit} strokes · ${info.changedCells.toLocaleString()} cells changed</p>
    <p>Change from survey · ${e(u.format(info.minChange, "ft", 2))} to ${e(u.format(info.maxChange, "ft", 2))}</p>
    ${row(button("undo-grade", "Undo stroke") + button("clear-grade", "Reset terrain", "ed-danger"))}`
        : ""
    }
    <small>Save the property to share a proposal. Field placement and survey comparison require the original surface.</small>`;
}
