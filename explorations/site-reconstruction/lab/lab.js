"use strict";
const $ = (id) => document.getElementById(id);

function diagram() {
  const ctx = $("diagram").getContext("2d");
  function point(x, y) {
    const hill = (a, b, w) => Math.exp(-((x - a) ** 2 + (y - b) ** 2) / w);
    const z = 184 * hill(24, 46, 355) + 136 * hill(56, 31, 270) + 77 * hill(18, 12, 170);
    return [525 + 6.4 * (x - y), 560 - 3.05 * (x + y) - z, z];
  }
  for (let y = 70; y >= 0; --y)
    for (let x = 70; x >= 0; --x) {
      const [u, v, z] = point(x, y);
      ctx.fillStyle = z % 30 < 3 ? "#fed799" : "hsl(" + (176 - z * 0.24) + " 50% " + (42 + z * 0.21) + "%)";
      ctx.beginPath();
      ctx.arc(u, v, 2.1, 0, 7);
      ctx.fill();
    }
  for (const [x, y] of [
    [-1, 26],
    [16, 7],
    [36, -2],
  ]) {
    const [u, v] = point(x, y);
    const a = point(x + 9, y + 29),
      b = point(x + 30, y + 7);
    ctx.strokeStyle = "#ffe0a6";
    ctx.lineWidth = 2;
    ctx.fillStyle = "#fff7d51f";
    ctx.beginPath();
    ctx.moveTo(u, v - 25);
    ctx.lineTo(...a.slice(0, 2));
    ctx.lineTo(...b.slice(0, 2));
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
    ctx.fillStyle = "#ffd17c";
    ctx.beginPath();
    ctx.arc(u, v - 25, 8, 0, 7);
    ctx.fill();
  }
}
diagram();

let batch,
  spec,
  picture,
  view,
  centerEUSm,
  busy = false,
  generation = 0,
  selected = 0,
  zoom = false;
const marks = ["A", "B", "C", "D", "E", "F", "G"];
const axes = ["East (m)", "Up (m)", "South (m)"];
const frameIndex = () => Number($("step").value);
const frame = () => batch.frames[frameIndex()];

async function post(path, body) {
  const headers = { "X-Landform": "capture", "X-Job": batch?.key || "" };
  if (typeof body === "string") headers["Content-Type"] = "application/json";
  const res = await fetch(path, { method: "POST", body, headers });
  if (!res.ok)
    throw new Error(
      (await res.json().catch(() => null))?.error ||
        (res.status === 409
          ? "A batch is open. Clear it in its tab or restart the lab."
          : "Unable to complete the request. Restart the local lab."),
    );
  return res;
}
async function task(message, fn) {
  if (busy) return;
  busy = true;
  $("status").setAttribute("aria-busy", "true");
  $("status").textContent = message;
  for (const el of document.querySelectorAll("header,section")) el.inert = true;
  try {
    await fn();
    $("status").textContent = "";
  } catch (error) {
    $("status").textContent = error.message;
    $("status").scrollIntoView({ block: "nearest" });
  } finally {
    busy = false;
    $("status").setAttribute("aria-busy", "false");
    for (const el of document.querySelectorAll("header,section")) el.inert = false;
  }
}
function show(id) {
  for (const section of ["entry", "editor", "result"]) $(section).hidden = id !== section;
  $("local").hidden = !!batch;
  $("clear").hidden = !batch;
  window.scrollTo(0, 0);
}

function draw() {
  if (!picture) return;
  const canvas = $("photo"),
    ctx = canvas.getContext("2d");
  canvas.width = picture.width;
  canvas.height = picture.height;
  canvas.style.width = zoom ? "230%" : "100%";
  ctx.drawImage(picture, 0, 0);
  spec.marks.forEach(({ id, observations }, i) => {
    const pair = observations[frame().name];
    if (!pair) return;
    const [x, y] = pair.map((n) => n + 0.5);
    const s = Math.max(1, canvas.width / 900);
    ctx.lineWidth = 2 * s;
    ctx.strokeStyle = i === selected ? "#ffca5e" : "#fff";
    ctx.fillStyle = "#122d3f";
    ctx.beginPath();
    ctx.arc(x, y, 9 * s, 0, 7);
    ctx.stroke();
    ctx.fillRect(x - 7 * s, y - 30 * s, 14 * s, 17 * s);
    ctx.font = "bold " + 13 * s + "px sans-serif";
    ctx.fillStyle = ctx.strokeStyle;
    ctx.fillText(id, x - 4.5 * s, y - 17 * s);
  });
}

function choose(index) {
  selected = index;
  $("marks").replaceChildren();
  spec.marks.forEach(({ id, observations }, i) => {
    const button = document.createElement("button");
    button.textContent = id + " · " + Object.keys(observations).length;
    button.setAttribute("aria-pressed", i === selected);
    button.onclick = () => choose(i);
    $("marks").append(button);
  });
  const mark = spec.marks[index];
  $("role").textContent = (index < 5 ? "Fit mark " : "Check ") + mark.id;
  $("xyz").replaceChildren();
  axes.forEach((axis, i) => {
    const input = document.createElement("input"),
      label = document.createElement("label");
    input.type = "number";
    input.step = "any";
    input.value = mark.eus[i] ?? "";
    input.oninput = () => {
      mark.eus[i] = input.value === "" ? null : Number(input.value);
    };
    label.textContent = axis;
    label.append(input);
    $("xyz").append(label);
  });
  $("remove").disabled = !mark.observations[frame().name];
  draw();
}
$("photo").onclick = (e) => {
  if (!picture) return;
  const b = $("photo").getBoundingClientRect();
  spec.marks[selected].observations[frame().name] = [
    Math.max(0, ((e.clientX - b.left) * picture.width) / b.width - 0.5),
    Math.max(0, ((e.clientY - b.top) * picture.height) / b.height - 0.5),
  ];
  choose(selected);
};
$("remove").onclick = () => {
  delete spec.marks[selected].observations[frame().name];
  choose(selected);
};
async function loadFrame() {
  const serial = ++generation;
  picture?.close();
  picture = null;
  $("photo").style.visibility = "hidden";
  const blob = await (await post("/frame/" + frameIndex())).blob();
  const image = await createImageBitmap(blob);
  if (serial !== generation) {
    image.close();
    return;
  }
  picture = image;
  $("photo").style.visibility = "";
  const f = frame();
  $("caption").textContent =
    "View " +
    (frameIndex() + 1) +
    " of " +
    batch.frames.length +
    " · File " +
    f.source +
    (f.quest ? " · Quest " + f.quest.eye + " · " + f.quest.timestampNs + " ns (device)" : "") +
    (f.pts == null ? "" : " · " + f.seconds.toFixed(3) + " s (PTS " + f.pts + " × " + f.timeBase + ")");
  choose(selected);
}
function change(delta) {
  $("step").value = frameIndex() + delta;
  loadFrame().catch((e) => {
    $("status").textContent = e.message;
  });
}
$("previous").onclick = () => change(-1);
$("next").onclick = () => change(1);
$("step").oninput = () => change(0);
$("zoom").onclick = () => {
  zoom = !zoom;
  $("zoom").textContent = zoom ? "Fit frame" : "Zoom in";
  draw();
};

function coordinates() {
  spec.frame = $("frame").value.trim();
  spec.confirmed = $("confirm").checked;
  spec.accuracy = Number($("accuracy").value);
  if (!spec.confirmed || spec.frame.length < 5 || spec.accuracy <= 0 || spec.accuracy > 0.1)
    throw new Error("Describe the survey frame, enter the uncertainty and confirm the checks.");
  for (const mark of spec.marks)
    if (!mark.eus.every(Number.isFinite)) throw new Error("Enter coordinates for " + mark.id + ".");
}
const referenceFormat = "landform-lab-eus-m-1";
$("targets").onclick = () =>
  task("Preparing private file…", async () => {
    coordinates();
    const targets = Object.fromEntries(spec.marks.map((m) => [m.id, m.eus]));
    download(
      new Blob(
        [
          JSON.stringify(
            { format: referenceFormat, frame: spec.frame, accuracy: spec.accuracy, targets },
            null,
            2,
          ),
        ],
        { type: "application/json" },
      ),
      "private-targets.json",
    );
  });
async function readReference(file) {
  try {
    if (file.size > 16384) throw Error();
    const ref = JSON.parse(await file.text());
    if (
      ref.format !== referenceFormat ||
      typeof ref.frame !== "string" ||
      ref.frame.length > 200 ||
      !Number.isFinite(ref.accuracy) ||
      !marks.every((id) => {
        const p = ref.targets[id];
        return Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
      })
    )
      throw Error();
    return ref;
  } catch {
    throw new Error("Choose the target JSON saved from the lab.");
  }
}
function start(files) {
  task(files ? "Preparing the sharpest views…" : "Rendering a synthetic camera sweep…", async () => {
    const form = new FormData();
    const refs = (files || []).filter((f) => f.name.toLowerCase().endsWith(".json"));
    if (refs.length > 1) throw new Error("Use one target file per site.");
    const ref = refs.length ? await readReference(refs[0]) : null;
    for (const f of files || []) if (f !== refs[0]) form.append("media", f);
    batch = await (await post("/prepare" + (files ? "" : "?demo=1"), form)).json();
    sessionStorage.setItem("captureJob", batch.key);
    spec = batch.spec || {
      frame: ref?.frame,
      accuracy: ref?.accuracy,
      marks: marks.map((id, i) => ({
        id,
        role: i < 5 ? "fit" : "check",
        eus: ref?.targets[id] || [null, null, null],
        observations: batch.detected[id],
      })),
    };
    $("frame").value = spec.frame || "";
    $("accuracy").value = spec.accuracy || "";
    $("confirm").checked = !!batch.spec;
    $("step").max = batch.frames.length - 1;
    $("step").value = Math.floor(batch.frames.length / 2);
    $("guide").textContent = batch.spec
      ? "The lab detected printed targets in the synthetic photos. Edit a check to test rejection or build the garden now."
      : "Check detected dots or click each target in three views from different angles. Enter surveyed metres. Use A–E to fit and F–G to check.";
    const tags = batch.frames.filter((f) => f.tag).length;
    const field = batch.frames.filter((f) => f.fieldPhoto).length;
    const headset = batch.frames.filter((f) => f.quest).length;
    $("evidence").textContent =
      (field ? field + " field photos from Edit. " : "") +
      (headset ? headset + " Quest views. Lens metadata and device time are local to the capture. " : "") +
      batch.skipped +
      " near duplicates skipped. " +
      tags +
      " views from files with location tags. Only surveyed marks place this model.";
    show("editor");
    choose(0);
    await loadFrame();
  });
}
$("demo").onclick = () => start();
$("pick").onclick = () => $("files").click();
$("files").onchange = () => {
  if ($("files").files.length) start([...$("files").files]);
  $("files").value = "";
};
$("drop").ondragover = (e) => {
  e.preventDefault();
  $("drop").classList.add("over");
};
$("drop").ondragleave = () => $("drop").classList.remove("over");
$("drop").ondrop = (e) => {
  e.preventDefault();
  $("drop").classList.remove("over");
  start([...e.dataTransfer.files]);
};

function row(table, cells) {
  const tr = document.createElement("tr");
  for (const value of cells) {
    const td = document.createElement("td");
    td.textContent = value;
    tr.append(td);
  }
  $(table).append(tr);
}
$("solve").onclick = () =>
  task("Matching cameras, checking marks and building the point cloud…", async () => {
    coordinates();
    for (const m of spec.marks)
      if (m.eus.includes(null) || Object.keys(m.observations).length < 3)
        throw new Error("Complete coordinates and at least three observations for " + m.id + ".");
    const response = await (await post("/solve", JSON.stringify(spec))).json();
    const { report } = response;
    view = response.view;
    centerEUSm = response.centerEUSm;
    $("located").hidden = view.demo || !spec.frame.includes(" EUS metres absolute up ");
    $("located").open = false;
    $("verdict").textContent = view.demo ? "Synthetic checks passed" : "Local checks passed";
    $("summary").textContent =
      view.views +
      " of " +
      view.total +
      " views registered. " +
      view.count.toLocaleString() +
      " colored points inside the fit area. " +
      (view.dense ? "Includes stereo estimates." : "Sparse reconstruction only.");
    $("errors").replaceChildren();
    $("residuals").replaceChildren();
    for (const key of ["fit", "check"])
      row("errors", [
        key + " (" + report[key].n + ")",
        ...report[key].maximum.map((v) => v.toFixed(3) + " m"),
      ]);
    for (const mark of report.errors)
      row("residuals", [mark.id, ...mark.delta.map((v) => v.toFixed(3)), mark.px.toFixed(1)]);
    $("appearance").hidden = !batch.canTrain;
    show("result");
    $("viewer").onload = () => $("viewer").contentWindow.postMessage(view, location.origin);
    $("viewer").src = "/player.html";
  });
function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
$("save").onclick = () =>
  download(new Blob([JSON.stringify(view)], { type: "application/json" }), "private-view.json");
$("save-study").onclick = () => {
  if (!view || $("located").hidden) return;
  const located = {format: "landform-study-view-1", frame: spec.frame, accuracy: spec.accuracy, centerEUSm, view};
  download(new Blob([JSON.stringify(located)], { type: "application/json" }), "private-study-view.json");
};
$("train").onclick = () =>
  task("Packaging the private training set…", async () => {
    download(await (await post("/training")).blob(), "private-training.zip");
  });
$("render").onclick = () =>
  task("Training Gaussian splats locally. This can take several minutes. Keep this tab open…", async () => {
    download(await (await post("/splats")).blob(), "private-splats.html");
  });
$("back").onclick = () => {
  view = null;
  $("viewer").onload = null;
  $("viewer").removeAttribute("src");
  show("editor");
};
$("clear").onclick = () =>
  task("Clearing local files…", async () => {
    await post("/clear");
    sessionStorage.removeItem("captureJob");
    location.reload();
  });
const previous = sessionStorage.getItem("captureJob");
if (previous) {
  batch = { key: previous };
  task("Clearing the previous batch…", async () => {
    const res = await fetch("/clear", {
      method: "POST",
      headers: { "X-Landform": "capture", "X-Job": previous },
    });
    if (res.ok || res.status === 403) sessionStorage.removeItem("captureJob");
    batch = null;
  });
}

// Only a deliberate click in this tab can start a solve or return a centered
// view. Never forward frames, marks, project details or a registration offset.
const planner = [
  "http://127.0.0.1:8789",
  "http://localhost:8789",
  "https://landform-planner-explorer.patjackson52.workers.dev",
].find((origin) => location.hash === "#" + encodeURIComponent(origin));
if (planner && window.opener && !previous) {
  let pending, linked = false;
  const send = (type, data = {}) => window.opener.postMessage({ type, ...data }, planner);
  window.addEventListener("message", (e) => {
    if (e.origin !== planner || e.source !== window.opener) return;
    if (e.data?.type === "landform-detach") {
      pending = null;
      linked = false;
      $("return").hidden = $("destination").hidden = $("receive").hidden = true;
      $("connection").textContent = "Planner disconnected. Save a private view to open later.";
    }
    if (e.data?.type !== "landform-batch" || linked || batch) return;
    const files = e.data.files;
    if (!Array.isArray(files) || files.length > 49 || !files.every((f) => f instanceof File)) return;
    linked = true;
    $("return").hidden = $("destination").hidden = $("connection").hidden = false;
    $("destination").textContent = "Open only the centered 3D view in " + planner + ". Site detail may be recognizable. No original media or survey coordinates are sent.";
    $("connection").textContent = "Connected to " + planner;
    if (files.length) {
      pending = files;
      $("receive").hidden = false;
      $("receive").textContent = "Prepare " + files.length + " selected file" + (files.length === 1 ? "" : "s");
      $("receive").onclick = () => {
        if (!pending || batch || busy) return;
        start(pending);
        pending = null;
        $("receive").hidden = true;
      };
    }
  });
  $("return").onclick = () => {
    if (!linked || !view || !window.opener || window.opener.closed) {
      $("destination").textContent = "Planner closed. Save a private view to open later.";
      return;
    }
    send("landform-view", { view });
    $("destination").textContent = "Return to Site model to inspect the view. Clear this batch when finished.";
    window.opener.focus();
  };
  window.addEventListener("pagehide", () => {
    if (linked && window.opener && !window.opener.closed) send("landform-lab-exit");
  });
  send("landform-capture-ready");
}
