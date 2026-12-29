// Local camera guidance never enters an observation, reference or survey claim.
"use strict";
globalThis.OriginalGuide = (() => {
  const el = (id) => document.getElementById(id);
  async function read(file, sheet) {
    if (!file || !file.size || file.size > 1048576)
      throw Error("Choose a private .lflenses file up to 1 MiB.");
    const pack = JSON.parse(await file.text());
    if (!globalThis.OriginalMatching) throw Error("The local camera guide module is unavailable.");
    if (
      pack?.format !== "landform-original-lenses-1" ||
      pack.sha256 !== sheet.sha256 ||
      pack.fingerprint !== sheet.fingerprint ||
      pack.index !== sheet.index ||
      !Array.isArray(pack.frames) ||
      pack.frames.length !== sheet.frames.length ||
      !pack.cameras ||
      Object.keys(pack.cameras).length !== pack.frames.length ||
      pack.frames.length > 128
    )
      throw Error("Camera guides must match this worksheet’s original scene and photos.");
    for (const [i, f] of sheet.frames.entries()) {
      const row = pack.frames[i],
        camera = pack.cameras[f.name];
      if (
        row?.name !== f.name ||
        row.station !== f.station ||
        row.sha256 !== f.sha256 ||
        !OriginalMatching.valid(camera) ||
        !f.size.every((n, j) => n === row.size?.[j] && n === camera.size[j])
      )
        throw Error("Camera guides and worksheet frames disagree. Prepare a fresh pair.");
    }
    // Match the lab's explicit little-endian calibration bytes. Integrity
    // detects file damage. This is not an attestation of camera accuracy.
    const bytes = new Uint8Array(32 + sheet.frames.length * 25 * 8);
    bytes.set(sheet.fingerprint.match(/../g).map((pair) => parseInt(pair, 16)));
    const binary = new DataView(bytes.buffer);
    let offset = 32;
    for (const f of sheet.frames) {
      const c = pack.cameras[f.name];
      for (const n of [...c.K.flat(), ...c.dist, ...c.R.flat(), ...c.t]) {
        binary.setFloat64(offset, n, true);
        offset += 8;
      }
    }
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const hex = Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, "0")).join("");
    if (hex !== pack.calibrationSha256)
      throw Error("Camera calibration changed. Prepare fresh camera guides.");
    return pack.cameras;
  }

  // No reprojection between CRSs here. The units and NW corner are encoded
  // in the exact study frame. Only convert horizontal measurements.
  function projected(label) {
    if (typeof label !== "string" || label.length > 200) return;
    const match = /^(EPSG:[1-9]\d{3,5}) NW (\S+) (\S+) (us-ft|ft|m) EUS metres absolute up (\S+)$/.exec(
      label,
    );
    if (!match || match[0] !== label || !surveyAxes(+match[1].slice(5), match[4], match[5])) return;
    const [, crs, x, y, unit] = match;
    if (![x, y].every((n) => Number.isFinite(+n) && String(+n) === n)) return;
    const scale = { m: 1, ft: 0.3048, "us-ft": 1200 / 3937 }[unit];
    return {
      crs,
      unit,
      value(axis, n) {
        return n === null || axis === 1 ? n : axis === 0 ? +x + n / scale : +y - n / scale;
      },
      local(axis, n) {
        return n === null || axis === 1 ? n : axis === 0 ? (n - x) * scale : (y - n) * scale;
      },
    };
  }

  async function bitmap(file, f) {
    if (!file || file.size <= 0 || file.size > 16 * 1024 * 1024)
      throw Error("Select an original JPEG up to 16 MiB.");
    const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    const id = Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join("");
    if (id !== f.sha256)
      throw Error("This JPEG does not match the original file. Check the source folder.");
    const img = await createImageBitmap(file, { imageOrientation: "none" });
    if (img.width !== f.size[0] || img.height !== f.size[1]) {
      img.close();
      throw Error("JPEG dimensions differ from the registered camera.");
    }
    return img;
  }
  function add(parent, kind, text) {
    const item = document.createElement(kind);
    if (text !== undefined) item.textContent = text;
    parent.append(item);
    return item;
  }

  // Redraw directly from the verified source each time. This form deliberately
  // leaves the measurements empty, even when the worksheet already contains them.
  function tile(parent, img, xy, wide) {
    const c = add(parent, "canvas");
    const ctx = c.getContext("2d");
    const w = (c.width = 480),
      h = (c.height = 340);
    const x = xy[0] + 0.5,
      y = xy[1] + 0.5;
    const k = wide
      ? Math.min(w / img.width, h / img.height)
      : Math.max(w, h) / Math.min(160, img.width, img.height);
    const origin = (v, limit, span) =>
      span <= limit ? (limit - span) / 2 : Math.min(0, Math.max(limit - span, limit / 2 - v * k));
    const left = origin(x, w, k * img.width),
      top = origin(y, h, k * img.height);
    ctx.fillStyle = "#172c2d";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, left, top, k * img.width, k * img.height);
    ctx.translate(left + x * k, top + y * k);
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      ctx.moveTo(6, 0);
      ctx.lineTo(26, 0);
      ctx.rotate(Math.PI / 2);
    }
    ctx.lineWidth = 6;
    ctx.strokeStyle = "#081c1d";
    ctx.stroke();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#ffc95f";
    ctx.stroke();
    c.setAttribute(
      "aria-label",
      wide ? "Selected feature on original photo" : "Detail of selected feature",
    );
  }
  const packet = el("packet");
  let task = 0;
  el("done").onclick = () => packet.close();
  el("print").onclick = () => window.print();
  packet.onclose = () => {
    task++;
    el("cards").replaceChildren();
  };
  async function fieldSheet(sheet, files, name) {
    const token = ++task,
      cards = el("cards"),
      status = el("packet-note");
    cards.replaceChildren();
    el("print").disabled = true;
    status.textContent = "Checking original photos…";
    el("packet-title").textContent = "Field sheet · " + name;
    packet.showModal();
    const frame = projected(sheet.frame);
    let count = 0,
      missing = 0;
    for (const mark of sheet.marks) {
      if (token !== task || !packet.open) return;
      const card = add(cards, "article");
      add(
        card,
        "small",
        mark.id +
          " · " +
          (mark.role === "fit" ? "FIT POINT" : "RESERVED CHECK") +
          " · SCENE " +
          sheet.sha256.slice(0, 10),
      );
      add(card, "h3", mark.label || "Describe the exact physical feature");
      add(card, "code", sheet.frame || "Survey reference missing");
      const observed = sheet.frames.filter((f) => Object.hasOwn(mark.observations, f.name));
      const photos = add(card, "section");
      const available = observed.filter((f) => files.has(f.name));
      const first = available[0],
        last = available.at(-1);
      let used = 0;
      for (const f of new Set([first, last])) {
        if (!f || !files.has(f.name)) continue;
        let img;
        try {
          img = await bitmap(files.get(f.name), f);
          if (token !== task || !packet.open) return;
          const fig = add(photos, "figure");
          if (!used) tile(fig, img, mark.observations[f.name], true);
          tile(fig, img, mark.observations[f.name], false);
          add(
            fig,
            "figcaption",
            "Camera " + (f.station + 1) + " · " + (used ? "Second detail" : "Context and detail"),
          );
          used++;
        } catch {
          add(card, "p", "Could not verify original camera " + (f.station + 1) + ".");
        } finally {
          img?.close();
        }
      }
      if (!used) {
        add(card, "p", "No verified reference photograph available for this point.");
        missing++;
      } else count++;
      add(
        card,
        "p",
        observed.length + " photo picks · Use measured values only. Leave uncertain values blank.",
      );
      const line = add(card, "div");
      line.className = "measure";
      for (const name of frame
        ? ["Easting (" + frame.unit + ")", "Northing (" + frame.unit + ")", "Elevation (m)"]
        : ["East (m)", "South (m)", "Elevation (m)"])
        add(line, "div", name);
      const record = add(card, "footer");
      record.className = "measure";
      for (const field of ["Record / date", "Uncertainty (m)", "Notes"]) add(record, "div", field);
    }
    status.textContent =
      count +
      " of " +
      sheet.marks.length +
      " points have a matching original photo. Confirm the precise feature and survey datum on site.";
    if (missing) status.textContent += " Some points have no photos.";
    el("print").disabled = !count || !frame;
  }
  return { read, projected, bitmap, fieldSheet };
})();
