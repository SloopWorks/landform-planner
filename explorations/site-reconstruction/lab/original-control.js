// Standalone, local-only worksheet. No inferred survey measurements or automatic release.
"use strict";
const el = (id) => document.getElementById(id);
const photo = el("photo"),
  well = el("well"),
  ctx = photo.getContext("2d");
const hex = /^[a-f0-9]{64}$/;
const files = new Map();
let cameras,
  guide,
  reference,
  ticket = 0;
let sheet,
  sheetName,
  image,
  cursor,
  serial = 0,
  zoom = 1,
  edited = false;
const currentFrame = () => sheet.frames[el("station").selectedIndex];
const mark = () => sheet.marks[el("mark").selectedIndex];
const optional = (v) => v === null || (Number.isFinite(v) && Math.abs(v) <= 1e6);
const flagIds = ["independent", "confirmed", "real"];
const maxMarks = 32;
function note(s, error = false) {
  el("notes").textContent = s;
  el("notes").classList.toggle("error", error);
}
function fields(value, keys) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((k) => keys.includes(k))
  );
}
const printable = (v, max) =>
  typeof v === "string" && [...v].length <= max && !/[\p{C}\p{Zl}\p{Zp}]/u.test(v);
function validDate(date) {
  if (date === null) return true;
  if (typeof date !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)) return false;
  const d = new Date(date + "T00:00:00");
  return (
    Number.isFinite(+d) &&
    d <= new Date() &&
    d.getFullYear() > 0 &&
    d.getMonth() === Number(date.slice(5, 7)) - 1 &&
    d.getDate() === Number(date.slice(-2))
  );
}
function validate(s) {
  if (
    !fields(s, [
      "format",
      "sha256",
      "fingerprint",
      "index",
      "frames",
      "frame",
      "accuracy",
      "marks",
      "synthetic",
      "confirmed",
      "survey",
    ]) ||
    s?.format !== "landform-original-survey-1" ||
    typeof s.sha256 !== "string" ||
    typeof s.fingerprint !== "string" ||
    !Number.isInteger(s.index) ||
    s.index < 0 ||
    s.index > 5 ||
    !fields(s.survey, ["reference", "date", "independent"]) ||
    !printable(s.survey.reference, 120) ||
    !validDate(s.survey.date) ||
    typeof s.survey.independent !== "boolean" ||
    typeof s.confirmed !== "boolean" ||
    !hex.test(s.sha256) ||
    !hex.test(s.fingerprint) ||
    (s.frame !== null && !OriginalGuide.projected(s.frame)) ||
    !optional(s.accuracy) ||
    (s.accuracy !== null && !(s.accuracy > 0 && s.accuracy <= 0.1)) ||
    !(s.synthetic === null || s.synthetic === false) ||
    !Array.isArray(s.frames) ||
    !s.frames.length ||
    s.frames.length > 128 ||
    !Array.isArray(s.marks) ||
    s.marks.length < 7 ||
    s.marks.length > maxMarks
  )
    throw Error("Choose an original survey worksheet prepared by the lab.");
  const frames = new Map(),
    stops = new Set();
  for (const f of s.frames) {
    if (
      !fields(f, ["name", "station", "size", "sha256"]) ||
      typeof f.sha256 !== "string" ||
      typeof f.name !== "string" ||
      !/^[^/\\]+\.jpe?g$/i.test(f.name) ||
      !hex.test(f.sha256) ||
      !Number.isInteger(f.station) ||
      f.station < 0 ||
      f.station >= 5000 ||
      frames.has(f.name) ||
      stops.has(f.station) ||
      !Array.isArray(f.size) ||
      f.size.length !== 2 ||
      !f.size.every((n) => Number.isInteger(n) && n > 0 && n <= 8192) ||
      f.size[0] * f.size[1] > 16000000
    )
      throw Error("Check the registered JPEG list.");
    frames.set(f.name, f);
    stops.add(f.station);
  }
  const ids = new Set();
  for (const m of s.marks) {
    if (
      !fields(m, ["id", "label", "observations", "role", "eus"]) ||
      !printable(m.id, 40) ||
      !m.id.trim() ||
      ids.has(m.id.trim()) ||
      (Object.hasOwn(m, "label") && !printable(m.label, 80)) ||
      !["fit", "check"].includes(m.role) ||
      !Array.isArray(m.eus) ||
      m.eus.length !== 3 ||
      !m.eus.every(optional) ||
      !m.observations ||
      Array.isArray(m.observations) ||
      typeof m.observations !== "object" ||
      Object.keys(m.observations).length > 48
    )
      throw Error("Check the survey points and their observations.");
    // Keep generated identifiers consistent with original_survey.py. A
    // count-preserving swap can otherwise reuse a check as a fit target.
    const id = m.id.trim();
    if (/^[FC](?:[1-9]|[12][0-9]|3[0-2])$/.test(id) && m.role !== (id[0] === "F" ? "fit" : "check"))
      throw Error("The role of " + id + " differs from the original worksheet.");
    ids.add(m.id.trim());
    for (const [name, uv] of Object.entries(m.observations)) {
      const f = frames.get(name);
      if (
        !f ||
        !Array.isArray(uv) ||
        uv.length !== 2 ||
        !uv.every((x, i) => Number.isFinite(x) && x >= 0 && x < f.size[i])
      )
        throw Error("An observation is outside its original photo.");
    }
  }
  return s;
}
function dirty() {
  if (transfer.open) transfer.close();
  edited = true;
  // Evidence declarations must be renewed after editing the observations.
  for (const id of flagIds) el(id).checked = false;
}
function guidance(m, f, n) {
  const active = !!cameras && el("enabled").checked;
  el("active-guide").hidden = !cameras;
  el("attach").hidden = !!cameras;
  guide = active && n ? OriginalMatching.match(cameras, m.observations, f.name) : undefined;
  const summary = [];
  const tip = [];
  if (guide) {
    if (guide.angleDeg !== undefined) summary.push(guide.angleDeg.toFixed(1) + "° widest angle");
    if (guide.maxPx !== undefined) summary.push(guide.maxPx.toFixed(2) + " px worst error");
    if (guide.reason) tip.push(guide.reason);
    if (guide.lines?.length) tip.push("Look along the amber line for the same feature.");
    if (guide.point) {
      tip.push("Amber ring shows where to look. Identify the feature before clicking.");
      if (guide.uncertaintyPx !== undefined)
        tip.push(
          "A 1 px change in one pick shifts the guide by up to " +
            guide.uncertaintyPx.toFixed(1) +
            " px in this test.",
        );
    } else if (!guide.reason && !guide.lines?.length) {
      tip.push(
        n < 3
          ? "Select a different photo for another view."
          : "Review each green pick against the physical feature. Run the lab check before using a survey.",
      );
    }
  } else if (active)
    tip.push("Mark a feature in the original photo, then switch to another camera to see a guide.");
  el("center").hidden = !guide?.point || !image;
  el("stats").textContent = summary.join(" · ");
  el("tip").textContent = tip.join(" ");
}
function refresh() {
  const m = mark(),
    f = currentFrame();
  const n = Object.keys(m.observations).length;
  const picked = Object.hasOwn(m.observations, f.name);
  guidance(m, f, n);
  el("progress").textContent =
    sheet.marks.filter((q) => Object.keys(q.observations).length >= 3).length +
    " / " +
    sheet.marks.length +
    " POINTS WITH 3+ VIEWS";
  el("shot").textContent =
    m.id +
    " · " +
    (m.label || "Unnamed point") +
    " · " +
    n +
    (n === 1 ? " view" : " views") +
    (n < 3 ? " · 3 required" : "");
  el("advice").textContent =
    m.role === "fit"
      ? "Choose fit points around the area at different heights."
      : "Check only. Keep the feature inside the fit area and separate from the fit points.";
  el("cue").textContent = !image
    ? "Original camera " + (f.station + 1) + " · " + f.name
    : picked
      ? "Pick saved. Click to correct it or choose another photo."
      : "Click the feature. Use + to zoom and scroll to pan.";
  el("remove").disabled = !picked;
  el("prev").disabled = el("station").selectedIndex === 0;
  el("next").disabled = el("station").selectedIndex === sheet.frames.length - 1;
  el("less").disabled = zoom === 1;
  el("more").disabled = zoom === 16;
  const list = el("frames");
  list.replaceChildren();
  sheet.frames.forEach((entry, i) => {
    if (!Object.hasOwn(m.observations, entry.name)) return;
    const b = document.createElement("button");
    b.textContent = "Camera " + (entry.station + 1);
    const error = guide?.errors?.[entry.name];
    if (error !== undefined) {
      b.textContent += " · " + error.toFixed(1) + " px";
      if (error > 3) b.dataset.high = "true";
    }
    b.setAttribute("aria-pressed", String(f === entry));
    b.onclick = () => {
      el("station").selectedIndex = i;
      void showImage();
    };
    list.append(b);
  });
}
function draw() {
  if (!image) return;
  const w = photo.width,
    h = photo.height;
  ctx.drawImage(image, 0, 0);
  const k = w / Math.max(1, photo.getBoundingClientRect().width);
  function sight(uv, tint, r) {
    if (!uv) return;
    ctx.save();
    ctx.translate(uv[0] + 0.5, uv[1] + 0.5);
    ctx.scale(k, k);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, 2 * Math.PI);
    if (r > 6) {
      ctx.moveTo(3, 0);
      ctx.lineTo(16, 0);
      ctx.moveTo(-3, 0);
      ctx.lineTo(-16, 0);
      ctx.moveTo(0, 3);
      ctx.lineTo(0, 16);
      ctx.moveTo(0, -3);
      ctx.lineTo(0, -16);
    }
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#092426";
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = tint;
    ctx.stroke();
    ctx.restore();
  }
  if (guide?.point || guide?.lines?.length) {
    ctx.save();
    ctx.translate(0.5, 0.5);
    ctx.beginPath();
    if (guide.point) ctx.arc(...guide.point, 12 * k, 0, 2 * Math.PI);
    for (const line of guide.lines ?? []) {
      line.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    }
    ctx.setLineDash([5 * k, 3 * k]);
    ctx.strokeStyle = "#261c09";
    ctx.lineWidth = 4 * k;
    ctx.stroke();
    ctx.strokeStyle = "#ffca56";
    ctx.lineWidth = 2 * k;
    ctx.stroke();
    ctx.restore();
  }
  for (const m of sheet.marks) if (m !== mark()) sight(m.observations[currentFrame().name], "#e7efeb", 5);
  sight(mark().observations[currentFrame().name], "#74ffdc", 10);
  sight(cursor, "#ffca63", 9);
}
function resize(next = zoom, focus) {
  if (!image) return;
  const old = photo.getBoundingClientRect(),
    host = well.getBoundingClientRect();
  const cx = (host.left + host.width / 2 - old.left) / old.width;
  const cy = (host.top + host.height / 2 - old.top) / old.height;
  zoom = Math.max(1, Math.min(16, next));
  const k = zoom * Math.min(well.clientWidth / photo.width, well.clientHeight / photo.height);
  photo.style.width = photo.width * k + "px";
  photo.style.height = photo.height * k + "px";
  const at = focus ?? cursor ?? mark().observations[currentFrame().name];
  well.scrollLeft = k * (at ? at[0] + 0.5 : photo.width * cx) - well.clientWidth / 2;
  well.scrollTop = k * (at ? at[1] + 0.5 : photo.height * cy) - well.clientHeight / 2;
  refresh();
  draw();
}
new ResizeObserver(() => resize()).observe(well);
async function showImage() {
  const request = ++serial;
  cursor = undefined;
  image?.close();
  image = undefined;
  photo.hidden = true;
  photo.width = photo.height = 1;
  el("empty").hidden = false;
  const f = currentFrame(),
    file = files.get(f.name);
  refresh();
  el("empty").textContent = "Choose " + f.name + " or select the source JPEGs together.";
  if (!file) {
    note("Select the matching original JPEG for this camera.");
    return;
  }
  try {
    const bitmap = await OriginalGuide.bitmap(file, f);
    if (request !== serial) {
      bitmap.close();
      return;
    }
    image = bitmap;
    photo.width = image.width;
    photo.height = image.height;
    photo.hidden = false;
    el("empty").hidden = true;
    resize(1);
    note(
      "Original camera " +
        (f.station + 1) +
        " · File verified · " +
        f.name +
        " · " +
        f.size.join(" × ") +
        " px",
    );
  } catch (e) {
    if (request === serial) {
      el("empty").textContent = "Choose the matching source photo.";
      note(e.message, true);
    }
  }
}
function projected() {
  return el("units").value === "projected" && reference;
}
function displayPosition() {
  const frame = projected();
  el("x-label").textContent = frame ? "Easting" : "East (m)";
  el("y-label").textContent = frame ? "Northing" : "South (m)";
  el("unit-help").textContent =
    (frame
      ? "Enter projected easting and northing in " + frame.unit + "."
      : "Use offsets from the northwest corner in metres.") +
    " Up is absolute elevation in metres in the stated datum.";
  ["east", "up", "south"].forEach((key, i) => {
    const n = mark().eus[i];
    el(key).value = n === null ? "" : String(frame ? frame.value(i, n) : n);
  });
}
el("units").onchange = displayPosition;
function markOption(m, i) {
  return new Option(m.id + (m.role === "fit" ? " · Fit point" : " · Reserved check"), String(i));
}
function resetAddition() {
  el("point-role").value = "";
  el("add-point").disabled = true;
}
el("new-point").ontoggle = () => {
  if (!el("new-point").open) resetAddition();
};
el("point-role").onchange = () => {
  el("add-point").disabled = !el("point-role").value;
};
el("add-point").onclick = () => {
  const role = el("point-role").value;
  if (!sheet || !el("new-point").open || sheet.marks.length >= maxMarks || !["fit", "check"].includes(role))
    return;
  // Imported IDs can be nonsequential. Leave all existing roles and picks in place.
  const ids = new Set(sheet.marks.map((m) => m.id.trim().toUpperCase()));
  const prefix = role === "fit" ? "F" : "C";
  let n = 1;
  while (ids.has(prefix + n)) n++;
  const point = { id: prefix + n, role, label: "", eus: [null, null, null], observations: {} };
  const index = sheet.marks.push(point) - 1;
  el("mark").add(markOption(point, index));
  el("mark").selectedIndex = index;
  dirty();
  showMark();
  el("feature").focus();
  note(point.id + " added. Describe the exact physical feature.");
};
function showMark() {
  resetAddition();
  el("new-point").open = false;
  el("new-point").hidden = sheet.marks.length >= maxMarks;
  el("point-limit").hidden = !el("new-point").hidden;
  const m = mark();
  cursor = undefined;
  el("feature").value = m.label || "";
  displayPosition();
  refresh();
  draw();
}
el("template").onchange = async (e) => {
  const input = Array.from(e.target.files);
  e.target.value = "";
  const file = input.find((f) => /\.json$/i.test(f.name));
  const lens = input.find((f) => /\.lflenses$/i.test(f.name));
  if (!file || input.length !== (lens ? 2 : 1))
    return note("Open one worksheet JSON, optionally with its .lflenses.", true);
  const request = ++ticket;
  if (!file || (edited && !confirm("Replace this draft? Unsaved changes will be lost."))) return;
  try {
    if (file.size > 1048576) throw Error("Choose a worksheet up to 1 MiB.");
    const loaded = validate(JSON.parse(await file.text()));
    const helper = lens ? await OriginalGuide.read(lens, loaded) : undefined;
    if (request !== ticket) return;
    if (transfer.open) transfer.close();
    cameras = helper;
    sheet = loaded;
    sheetName = file.name.replace(/\.json$/i, "").slice(0, 64);
    el("units").value = "local";
    el("enabled").checked = true;
    el("field").hidden = false;
    reference = OriginalGuide.projected(loaded.frame);
    el("measurements").hidden = !reference;
    el("coordinates-mode").hidden = !reference;
    if (reference) el("projected").textContent = reference.crs + " · " + reference.unit;
    files.clear();
    edited = false;
    el("mark").replaceChildren(...sheet.marks.map(markOption));
    el("station").replaceChildren(
      ...sheet.frames.map((f, i) => new Option("Camera " + (f.station + 1) + " · " + f.name, String(i))),
    );
    el("source").value = sheet.survey.reference ?? "";
    el("date").value = sheet.survey.date ?? "";
    el("accuracy").value = sheet.accuracy ?? "";
    el("reference").textContent =
      sheet.frame || "Missing study frame. Prepare a worksheet with your study reference first.";
    for (const id of flagIds) el(id).checked = false;
    el("save").disabled = false;
    el("editor").hidden = el("upload").hidden = false;
    el("intro").hidden = true;
    note(sheet.frames.length + " original views · Choose the JPEGs for this scene.");
    void showImage();
    showMark();
  } catch (e) {
    note(e.message, true);
  }
};
el("lenses").onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file || !sheet) return;
  const request = ++ticket;
  try {
    const helper = await OriginalGuide.read(file, sheet);
    if (request !== ticket) return;
    cameras = helper;
    el("enabled").checked = true;
    refresh();
    draw();
    note("Camera guides loaded for this worksheet.");
  } catch (error) {
    if (request === ticket) note(error.message, true);
  }
};
el("enabled").onchange = () => {
  refresh();
  draw();
};
el("center").onclick = () => {
  cursor = undefined;
  if (guide?.point) resize(Math.max(zoom, 4), guide.point);
};
el("field").onclick = () => void OriginalGuide.fieldSheet(sheet, files, sheetName);
const transfer = el("transfer");
let transferJob = 0,
  pending;
function resetTransfer() {
  transferJob++;
  pending = undefined;
  el("apply-table").disabled = true;
  el("transfer-confirm").hidden = true;
  el("transfer-rows").replaceChildren();
  el("transfer-status").textContent = "";
  el("transfer-status").classList.remove("error");
}
el("measurements").onclick = () => {
  if (!reference || !sheet) return;
  resetTransfer();
  el("transfer-scene").textContent =
    "Scene " + sheet.sha256.slice(0, 10) + " · " + sheet.marks.length + " points";
  el("transfer-grid").textContent =
    reference.crs +
    " · Easting and northing in " +
    reference.unit +
    " · Absolute elevation in metres (" +
    sheet.frame.split(" ").at(-1) +
    ")";
  transfer.showModal();
};
el("cancel-transfer").onclick = () => transfer.close();
transfer.onclose = () => {
  if (!transfer.open) resetTransfer();
};
function transferError(error) {
  el("transfer-status").textContent = error.message;
  el("transfer-status").classList.add("error");
}
el("export-table").onclick = async () => {
  resetTransfer();
  const job = transferJob;
  try {
    const blank = await OriginalTable.blank(sheet, reference);
    if (!transfer.open || job !== transferJob) return;
    download(
      new Blob([blank], { type: "text/csv;charset=utf-8" }),
      "Landform-" + sheet.sha256.slice(0, 10) + ".survey.csv",
    );
    el("transfer-status").textContent = "Blank table prepared. Keep the CSV with its matching field sheet.";
  } catch (error) {
    if (transfer.open && job === transferJob) transferError(error);
  }
};
el("import-table").onchange = async (event) => {
  const file = event.target.files[0];
  event.target.value = "";
  resetTransfer();
  if (!file || !transfer.open) return;
  const job = transferJob;
  try {
    const result = await OriginalTable.read(file, sheet, reference);
    if (!transfer.open || job !== transferJob) return;
    const { additions, existing, blanks, additional } = result;
    el("transfer-status").textContent = [
      additions.length + " to add",
      existing + " unchanged",
      blanks + " blank",
      ...(additional ? [additional + " added since export"] : []),
    ].join(" · ");
    for (const { m, coordinates } of additions) {
      const item = document.createElement("li"),
        id = document.createElement("b"),
        values = document.createElement("span");
      id.textContent = m.id + (m.role === "fit" ? " · Fit" : " · Reserved check");
      values.textContent =
        "E " + coordinates[0] + " · N " + coordinates[1] + " · Up " + coordinates[2] + " m";
      item.append(id, document.createTextNode(m.label || "Unnamed point"), values);
      el("transfer-rows").append(item);
    }
    if (!additions.length) return;
    pending = { sheet, additions };
    el("apply-table").disabled = false;
    el("transfer-confirm").hidden = false;
  } catch (error) {
    if (transfer.open && job === transferJob) transferError(error);
  }
};
el("apply-table").onclick = () => {
  if (!transfer.open || !pending || pending.sheet !== sheet) return;
  const { additions } = pending;
  for (const { m, eus } of additions) m.eus = eus;
  // A worksheet has one evidence record. It cannot automatically vouch for
  // additional points, even if some rows match values entered manually.
  for (const id of ["source", "date", "accuracy"]) el(id).value = "";
  sheet.accuracy = sheet.synthetic = null;
  sheet.confirmed = false;
  sheet.survey = { reference: "", date: null, independent: false };
  dirty();
  el("units").value = "projected";
  el("mark").selectedIndex = sheet.marks.indexOf(additions[0].m);
  showMark();
  el("evidence").open = true;
  note(
    "Updated " +
      additions.length +
      (additions.length === 1 ? " point." : " points.") +
      " Review every position and enter the survey evidence before verification.",
  );
};
el("images").onchange = (e) => {
  if (!sheet) return;
  const input = e.target,
    chosen = Array.from(input.files);
  input.value = "";
  if (chosen.length > 5000) return note("Select up to 5000 source files.", true);
  const names = new Set(sheet.frames.map((f) => f.name)),
    incoming = new Map();
  for (const file of chosen)
    if (names.has(file.name)) {
      if (incoming.has(file.name)) return note("Choose photos from one folder.", true);
      incoming.set(file.name, file);
    }
  if (!incoming.size) return note("No matching original JPEG names in this selection.", true);
  for (const [key, file] of incoming) files.set(key, file);
  if (!incoming.has(currentFrame().name))
    el("station").selectedIndex = sheet.frames.findIndex((f) => incoming.has(f.name));
  void showImage();
};
el("station").onchange = showImage;
el("mark").onchange = showMark;
el("prev").onclick = () => {
  el("station").selectedIndex--;
  void showImage();
};
el("next").onclick = () => {
  el("station").selectedIndex++;
  void showImage();
};
el("less").onclick = () => resize(zoom / 2);
el("more").onclick = () => resize(zoom * 2);
el("fit").onclick = () => resize(1);
function pick(x, y) {
  if (!image) return;
  const m = mark(),
    name = currentFrame().name;
  if (!Object.hasOwn(m.observations, name) && Object.keys(m.observations).length >= 48)
    return note("Use up to 48 views for one point.", true);
  m.observations[name] = [x, y].map((v, i) =>
    Math.max(0, Math.min(currentFrame().size[i] - 1, Math.round(v * 1000) / 1000)),
  );
  dirty();
  cursor = undefined;
  refresh();
  draw();
}
photo.onclick = (e) => {
  const r = photo.getBoundingClientRect();
  pick(
    ((e.clientX - r.left) * photo.width) / r.width - 0.5,
    ((e.clientY - r.top) * photo.height) / r.height - 0.5,
  );
};
function visiblePhoto() {
  const p = photo.getBoundingClientRect(),
    host = well.getBoundingClientRect();
  const dx = photo.width / p.width,
    dy = photo.height / p.height;
  const x0 = (Math.max(0, p.left, host.left) - p.left) * dx - 0.5;
  const y0 = (Math.max(0, p.top, host.top) - p.top) * dy - 0.5;
  const x1 = (Math.min(innerWidth, p.right, host.left + well.clientWidth) - p.left) * dx - 0.5;
  const y1 = (Math.min(innerHeight, p.bottom, host.top + well.clientHeight) - p.top) * dy - 0.5;
  return {
    center: [(x0 + x1) / 2, (y0 + y1) / 2],
    contains: (pt) => pt && pt[0] >= x0 && pt[0] < x1 && pt[1] >= y0 && pt[1] < y1,
  };
}
photo.onkeydown = (e) => {
  if (!image) return;
  if (e.key === "Enter" && cursor) {
    e.preventDefault();
    if (visiblePhoto().contains(cursor)) pick(...cursor);
    else note("Move the cross into view before saving the pick.", true);
    return;
  }
  if (!e.key.startsWith("Arrow")) return;
  e.preventDefault();
  const visible = visiblePhoto();
  const prior = cursor ?? mark().observations[currentFrame().name];
  const [x, y] = visible.contains(prior) ? prior : visible.center;
  const step = e.shiftKey ? 10 : 1;
  cursor = [
    Math.max(0, Math.min(photo.width - 1, x + step * ((e.key === "ArrowRight") - (e.key === "ArrowLeft")))),
    Math.max(0, Math.min(photo.height - 1, y + step * ((e.key === "ArrowDown") - (e.key === "ArrowUp")))),
  ];
  draw();
};
el("remove").onclick = () => {
  cursor = undefined;
  delete mark().observations[currentFrame().name];
  dirty();
  refresh();
  draw();
};
el("feature").oninput = (e) => {
  mark().label = e.target.value;
  dirty();
  refresh();
};
["east", "up", "south"].forEach(
  (id, i) =>
    (el(id).oninput = () => {
      const v = el(id).valueAsNumber;
      const frame = projected();
      mark().eus[i] = Number.isFinite(v) ? (frame ? frame.local(i, v) : v) : null;
      dirty();
    }),
);
for (const key of ["source", "date", "accuracy"]) el(key).oninput = dirty;
for (const key of flagIds)
  el(key).onchange = () => {
    edited = true;
  };
el("save").onclick = () => {
  for (const id of ["east", "south", "up", "accuracy", "date"])
    if (!el(id).checkValidity()) {
      note("Check the measurement fields, date and accuracy before saving.", true);
      return;
    }
  const payload = {
    ...sheet,
    accuracy: el("accuracy").value === "" ? null : el("accuracy").valueAsNumber,
    synthetic: el("real").checked ? false : null,
    confirmed: el("confirmed").checked,
    survey: {
      reference: el("source").value.trim(),
      date: el("date").value || null,
      independent: el("independent").checked,
    },
  };
  if (payload.accuracy !== null && !(payload.accuracy > 0 && payload.accuracy <= 0.1))
    return note("Use documented uncertainty greater than zero and at most 0.10 m, or leave it blank.", true);
  const invalid = sheet.marks.find((m) => !m.eus.every(optional));
  if (invalid)
    return note(
      "Check " + invalid.id + " · Use local metres or switch the coordinate selector to enter grid values.",
      true,
    );
  try {
    validate(payload);
  } catch (e) {
    return note(e.message, true);
  }
  const file = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  if (file.size > 1048576)
    return note("Reduce the number of observations to keep the worksheet under 1 MiB.", true);
  download(file, "Private observations.json");
  edited = false;
  note("Private draft prepared. Keep it with the original survey and photos. No placement was created.");
};
function download(file, name) {
  const url = URL.createObjectURL(file),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
