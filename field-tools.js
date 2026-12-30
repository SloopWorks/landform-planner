"use strict";

window.LandformFieldTools = (() => {
  const terrain = window.LandformTerrain;
  const ns = "http://www.w3.org/2000/svg";
  const workflows = [
    ["drainage", "Drainage"],
    ["grading", "Cut & fill"],
    ["levees", "Levees"],
    ["pond", "Pond"],
    ["tile", "Drain tile"],
    ["profile", "Field profile"]
  ];
  const presets = {
    subtle: { exaggeration: 1, azimuth: 315, altitude: 55, shadow: 35, brightness: 104, soft: true },
    detail: { exaggeration: 3, azimuth: 315, altitude: 40, shadow: 70, brightness: 105, soft: false },
    lowSun: { exaggeration: 5, azimuth: 280, altitude: 15, shadow: 85, brightness: 103, soft: false }
  };
  const defaults = { mode: "off", opacity: 70, ...presets.detail };
  const preferenceKey = "landform-field-rendering-v1";
  function propertyBounds(boundary) {
    if (!boundary?.length) return null;
    let x = Infinity,
      y = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (const [east, south] of boundary) {
      x = Math.min(x, east);
      y = Math.min(y, south);
      right = Math.max(right, east);
      bottom = Math.max(bottom, south);
    }
    return { x, y, width: right - x, height: bottom - y };
  }
  const dimensions = (dataset) => [dataset?.width ?? terrain.width, dataset?.height ?? terrain.height];
  const limit = (v, low, high) => Math.max(low, Math.min(high, v));
  const stops = [
    [60, 107, 125],
    [121, 161, 142],
    [199, 207, 141],
    [220, 183, 121],
    [147, 106, 88]
  ];
  const slopeBands = [
    [192, 212, 166],
    [231, 204, 126],
    [212, 146, 75],
    [166, 90, 57]
  ];
  // The shaded overlay uses the map's percent-grade breaks but colors
  // gentle ground as well, and calculates its own lighting.
  const slopeBreaks = terrain.slopeBands.map(({ min }) => min);
  const gray = [230, 230, 230];
  // Use the same colors as reliefRaster before directional lighting, so a
  // change in sun angle cannot imply a different elevation or grade.
  function reliefLegend(state, U) {
    const { mode, low, high, brightness, opacity } = state;
    if (!opacity || mode === "off") return [];
    const color = rgb => "rgb(" + rgb.map(channel => Math.min(255, Math.round(channel * brightness / 100))).join(",") + ")";
    const section = { id:"field-relief", note:opacity + "% opacity. Shadows vary with the light." };
    if (mode === "gray")
      return [{ ...section, title:"Grayscale hillshade", note:opacity + "% opacity. Light and shade show terrain shape." }];
    if (mode === "slope") {
      return [{ ...section, title:"Shaded slope", items:slopeBands.map((band, i) => ({
        color:color(band),
        label:!i ? "<" + slopeBreaks[0] + "%" : i === slopeBreaks.length ? "≥" + slopeBreaks[i-1] + "%"
          : slopeBreaks[i-1] + " to <" + slopeBreaks[i] + "%"
      })) }];
    }
    const precision = Math.min(10, Math.max(2, Math.ceil(-Math.log10((high-low) * U.factor("ft") / 2))));
    return [{
      ...section, title:mode === "color" ? "Elevation colors" : "Elevation colors with relief",
      note:mode === "color" ? opacity + "% opacity." : section.note,
      ramp:stops.map((stop, i) => {
        const at = i / (stops.length - 1);
        const value = U.format(low + at * (high-low), "ft", precision);
        return { at, color:color(stop), label:at === 0 ? "≤" + value : at === 1 ? "≥" + value : at === .5 ? value : undefined };
      })
    }];
  }
  function sampleGrid(dataset) {
    const [width, height] = dimensions(dataset);
    const step = Math.max(dataset?.spacing ?? terrain.grid, Math.max(width, height) / 540);
    const cols = Math.max(2, Math.round(width / step));
    const rows = Math.max(2, Math.round(height / step));
    const sx = width / cols,
      sy = height / rows;
    const z = new Float32Array(cols * rows);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const xx = (x + 0.5) * sx,
          yy = (y + 0.5) * sy;
        z[y * cols + x] = !dataset && terrain.inGap(xx, yy) ? NaN : terrain.ground(xx, yy, dataset);
      }
    }
    return { cols, rows, sx, sy, z };
  }

  function valueRange(grid, bounds) {
    const { cols, rows, sx, sy, z } = grid;
    const x0 = bounds ? limit(Math.floor(bounds.x / sx), 0, cols) : 0;
    const x1 = bounds ? limit(Math.ceil((bounds.x + bounds.width) / sx), 0, cols) : cols;
    const y0 = bounds ? limit(Math.floor(bounds.y / sy), 0, rows) : 0;
    const y1 = bounds ? limit(Math.ceil((bounds.y + bounds.height) / sy), 0, rows) : rows;
    let low = Infinity,
      high = -Infinity;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const value = z[y * cols + x];
        if (Number.isFinite(value)) {
          low = Math.min(low, value);
          high = Math.max(high, value);
        }
      }
    }
    if (!Number.isFinite(low)) return null;
    low = Math.floor(low);
    return [low, Math.max(low + 1, Math.ceil(high))];
  }

  // Sweep from the sunward edge. Each cell inherits the neighboring horizon
  // reduced by the ray's vertical drop over one raster row or column.
  function horizon(grid, sunX, sunY, heightAngle, exaggeration) {
    const { cols, rows, sx, sy, z } = grid;
    const dx = sunX / sx,
      dy = sunY / sy;
    const majorX = Math.abs(dx) >= Math.abs(dy);
    const stride = 1 / Math.max(Math.abs(dx), Math.abs(dy));
    const vx = dx * stride,
      vy = dy * stride;
    const fall = (stride * Math.tan(heightAngle)) / exaggeration;
    const envelope = new Float32Array(z.length);
    const shade = new Float32Array(z.length);
    const majorCount = majorX ? cols : rows,
      minorCount = majorX ? rows : cols;
    const sign = (majorX ? vx : vy) > 0 ? 1 : -1;
    const fine = majorX ? vy : vx;
    const index = (major, minor) => (majorX ? minor * cols + major : major * cols + minor);
    for (let i = 0; i < majorCount; i++) {
      const major = sign > 0 ? majorCount - 1 - i : i;
      for (let minor = 0; minor < minorCount; minor++) {
        const p = index(major, minor);
        envelope[p] = z[p];
        const from = minor + fine;
        if (!i || !Number.isFinite(z[p]) || from < 0 || from > minorCount - 1) continue;
        const a = envelope[index(major + sign, Math.floor(from))];
        const b = envelope[index(major + sign, Math.ceil(from))];
        if (!Number.isFinite(a + b)) continue;
        const above = a + (b - a) * (from - Math.floor(from)) - fall;
        shade[p] = limit(((above - z[p]) * exaggeration) / Math.max(0.1, stride * 0.1), 0, 1);
        envelope[p] = Math.max(z[p], above);
      }
    }
    return shade;
  }

  function reliefRaster(grid, settings) {
    const { cols, rows, z, sx, sy } = grid;
    const canvas = document.createElement("canvas");
    canvas.width = cols;
    canvas.height = rows;
    const ctx = canvas.getContext("2d");
    const pixels = ctx.createImageData(cols, rows);
    const dir = (settings.azimuth * Math.PI) / 180;
    const alt = (settings.altitude * Math.PI) / 180;
    const sunX = Math.sin(dir),
      sunY = -Math.cos(dir);
    const flat = settings.mode === "color";
    const cast = !flat && settings.shadow ? horizon(grid, sunX, sunY, alt, settings.exaggeration) : null;
    const shadeAmount = settings.shadow / 100;
    const diffuse = settings.soft ? 0.46 : 0.22;
    const gain = settings.brightness / 100;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const p = y * cols + x,
          h = z[p];
        if (!Number.isFinite(h)) continue;
        const left = x && Number.isFinite(z[p - 1]) ? z[p - 1] : h;
        const right = x + 1 < cols && Number.isFinite(z[p + 1]) ? z[p + 1] : h;
        const north = y && Number.isFinite(z[p - cols]) ? z[p - cols] : h;
        const south = y + 1 < rows && Number.isFinite(z[p + cols]) ? z[p + cols] : h;
        const slopeX = (right - left) / ((x && x + 1 < cols ? 2 : 1) * sx);
        const slopeY = (south - north) / ((y && y + 1 < rows ? 2 : 1) * sy);
        const e = settings.exaggeration;
        const nl =
          (Math.sin(alt) - Math.cos(alt) * e * (slopeX * sunX + slopeY * sunY)) / Math.hypot(1, slopeX * e, slopeY * e);
        const direct = Math.max(0, nl) * (1 - (cast?.[p] ?? 0));
        const light = gain * (flat ? 1 : 1 - shadeAmount + shadeAmount * (diffuse + (1 - diffuse) * direct));
        let a,
          b,
          frac = 0;
        if (settings.mode === "slope") {
          const grade = Math.hypot(slopeX, slopeY) * 100;
          let band = 0;
          while (band < slopeBreaks.length && grade >= slopeBreaks[band]) band++;
          a = b = slopeBands[band];
        } else if (settings.mode === "gray") {
          a = b = gray;
        } else {
          const t = limit((h - settings.low) / (settings.high - settings.low), 0, 1) * (stops.length - 1);
          const base = Math.floor(t);
          a = stops[base];
          b = stops[Math.min(base + 1, stops.length - 1)];
          frac = t - base;
        }
        const offset = p * 4;
        for (let k = 0; k < 3; k++) pixels.data[offset + k] = (a[k] + (b[k] - a[k]) * frac) * light;
        pixels.data[offset + 3] = 255;
      }
    }
    ctx.putImageData(pixels, 0, 0);
    return canvas;
  }

  function makeShell(root, onWorkflow) {
    root.classList.add("field-workbench");
    root.innerHTML =
      '<div class="ft-work-head"><h2>Field design</h2></div><div class="ft-tabs" role="tablist" aria-label="Field design tools"></div><div class="ft-panels"></div>';
    const tabs = root.querySelector(".ft-tabs"),
      body = root.querySelector(".ft-panels"),
      panels = {};
    function selectWorkflow(id) {
      if (!panels[id]) return;
      for (const tab of tabs.children) {
        const active = tab.dataset.tool === id;
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
        panels[tab.dataset.tool].hidden = !active;
      }
      onWorkflow?.(id);
    }
    for (const [id, label] of workflows) {
      const button = document.createElement("button");
      button.type = "button";
      button.role = "tab";
      button.textContent = label;
      button.id = "ft-tab-" + id;
      button.dataset.tool = id;
      const panel = document.createElement("div");
      panel.id = "ft-panel-" + id;
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", button.id);
      button.setAttribute("aria-controls", panel.id);
      button.setAttribute("aria-selected", String(!tabs.children.length));
      panel.hidden = Boolean(tabs.children.length);
      button.tabIndex = panel.hidden ? -1 : 0;
      panels[id] = panel;
      tabs.append(button);
      body.append(panel);
      button.addEventListener("click", () => selectWorkflow(id));
    }
    tabs.addEventListener("keydown", (event) => {
      const index = Array.from(tabs.children).indexOf(event.target);
      const n = tabs.children.length;
      const target = { ArrowRight: (index + 1) % n, ArrowLeft: (index + n - 1) % n, Home: 0, End: n - 1 }[event.key];
      if (index < 0 || target === undefined) return;
      event.preventDefault();
      tabs.children[target].focus();
      selectWorkflow(tabs.children[target].dataset.tool);
    });
    return { panels, selectWorkflow };
  }

  function mountCamera(camera, root, hasSatelliteReference) {
    const menu = document.querySelector(".ft-camera");
    if (!menu) return {};
    const canvas = document.getElementById("terrain-3d");
    const find = (selector) => menu.querySelector(selector);
    const orbit = find("#ft-orbit");
    const scene = find("#ft-camera-scene");
    const record = find("#ft-record");
    const pause = find("#ft-record-pause");
    const replay = find("#ft-replay");
    const status = find(".ft-camera-status");
    let orbitFrame = 0,
      captureFrame = 0,
      previousTime,
      recorder,
      recordingUrl,
      videoName;
    function stopOrbit() {
      cancelAnimationFrame(orbitFrame);
      orbitFrame = 0;
      previousTime = null;
      orbit.textContent = "Start orbit";
      orbit.setAttribute("aria-pressed", "false");
    }
    function nextOrbit(now) {
      if (canvas.hidden || document.hidden || !camera?.supported) {
        stopOrbit();
        return;
      }
      if (previousTime !== null) camera.rotate(Math.min(60, now - previousTime) * 0.00018, 0);
      previousTime = now;
      orbitFrame = requestAnimationFrame(nextOrbit);
    }
    orbit.onclick = () => {
      if (orbitFrame) {
        stopOrbit();
        return;
      }
      previousTime = null;
      orbit.textContent = "Stop orbit";
      orbit.setAttribute("aria-pressed", "true");
      scene.value = "custom";
      orbitFrame = requestAnimationFrame(nextOrbit);
    };
    scene.onchange = () => {
      stopOrbit();
      camera?.preset(scene.value);
    };
    find("#ft-reset-camera").onclick = () => {
      stopOrbit();
      camera?.reset();
      scene.value = "oblique";
    };
    for (const b of menu.querySelectorAll("[data-camera-step]"))
      b.onclick = () => {
        stopOrbit();
        scene.value = "custom";
        const step = { left: [-0.18, 0], right: [0.18, 0], up: [0, 0.14], down: [0, -0.14] }[b.dataset.cameraStep];
        camera?.rotate(...step);
      };
    canvas.addEventListener("pointermove", (event) => {
      if (event.buttons) scene.value = "custom";
    });
    canvas.addEventListener("keydown", (event) => {
      if (event.key === "Home") {
        stopOrbit();
        scene.value = "oblique";
      }
      if (event.key.startsWith("Arrow")) scene.value = "custom";
    });
    document.getElementById("fit-map").addEventListener("click", () => {
      stopOrbit();
      scene.value = "oblique";
    });
    function name(ext) {
      const place = document
        .getElementById("site-title")
        .textContent.toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      return (place || "field") + "-3d-" + new Date().toISOString().replace(/[:.]/g, "-") + "." + ext;
    }
    function save(url, title) {
      const a = document.createElement("a");
      a.href = url;
      a.download = title;
      document.body.append(a);
      a.click();
      a.remove();
    }
    // The renderer keeps this restriction until the last temporary image
    // has actually left the framebuffer, including during a scene change.
    const temporary = () => canvas.dataset.previewOnly === "true";
    const restriction = () => hasSatelliteReference()
      ? "Hide Sentinel-2 imagery · 2021 in Layers. Use Field map for a credited print."
      : canvas.dataset.lodElevation === "source"
      ? "Zoom out to the study grid before saving a 3D view."
      : "Choose Hillshade or an eligible Original overview in Info and hide restricted layers in Atlas before saving a 3D view.";
    let captureGeneration = 0;
    function captureFrameSource() {
      const frame = document.createElement("canvas");
      const scale = Math.min(1, 1920 / Math.max(canvas.width, canvas.height));
      const width = Math.max(2, 2 * Math.round((canvas.width * scale) / 2));
      const height = Math.max(2, 2 * Math.round((canvas.height * scale) / 2));
      const textSize = Math.max(12, Math.min(20, Math.round(width / 78)));
      const inset = textSize,
        lineHeight = Math.ceil(textSize * 1.36);
      const ctx = frame.getContext("2d");
      ctx.font = textSize + "px system-ui";
      const words = [
        document.getElementById("map-mode-label").textContent,
        document.getElementById("map-credit").hidden ? "" : document.getElementById("map-credit").textContent,
        document.querySelector(".ft-map-key")?.textContent
      ]
        .filter(Boolean)
        .join(" · ")
        .trim()
        .split(/\s+/);
      const lines = [];
      let line = "";
      for (const word of words) {
        if (line && ctx.measureText(line + " " + word).width > width - 2 * inset) {
          lines.push(line);
          line = "";
        }
        line += (line ? " " : "") + word;
      }
      if (line) lines.push(line);
      frame.width = width;
      frame.height = 2 * Math.ceil((height + inset * 2 + (1 + lines.length) * lineHeight) / 2);
      const title = document.getElementById("site-title").textContent;
      const draw = () => {
        ctx.fillStyle = "#edf1e9";
        ctx.fillRect(0, 0, frame.width, frame.height);
        ctx.drawImage(canvas, 0, 0, width, height);
        ctx.fillStyle = "#193f36";
        ctx.font = "600 " + textSize + "px system-ui";
        ctx.fillText(title, inset, height + inset + textSize, width - inset * 2);
        ctx.fillStyle = "#42554a";
        ctx.font = textSize + "px system-ui";
        lines.forEach((v, i) =>
          ctx.fillText(v, inset, height + inset + textSize + (i + 1) * lineHeight, width - inset * 2)
        );
      };
      draw();
      return { frame, draw };
    }
    const snapshot = find("#ft-snapshot");
    snapshot.onclick = () => {
      if (temporary()) return;
      const generation = captureGeneration;
      const title = name("png");
      try {
        captureFrameSource().frame.toBlob((blob) => {
          if (generation !== captureGeneration || temporary()) return;
          if (!blob) {
            status.textContent = "Could not save this view.";
            return;
          }
          const url = URL.createObjectURL(blob);
          save(url, title);
          setTimeout(() => URL.revokeObjectURL(url), 60000);
        }, "image/png");
      } catch {
        status.textContent = "This browser could not capture the terrain view.";
      }
    };
    const dialog = document.createElement("dialog");
    dialog.className = "ft-playback";
    dialog.setAttribute("aria-label", "3D recording");
    dialog.innerHTML =
      '<h2>3D recording</h2><video controls playsinline></video><div><button type="button" class="button">Close</button><a class="button primary" download>Save video</a></div>';
    root.after(dialog);
    const video = dialog.querySelector("video");
    const download = dialog.querySelector("a");
    function clearPlayback() {
      if (!recordingUrl) return;
      dialog.close();
      video.pause();
      video.removeAttribute("src");
      video.load();
      download.removeAttribute("href");
      download.removeAttribute("download");
      URL.revokeObjectURL(recordingUrl);
      recordingUrl = videoName = undefined;
      replay.hidden = true;
    }
    dialog.querySelector("button").onclick = () => dialog.close();
    dialog.onclose = () => video.pause();
    replay.onclick = () => {
      if (!recordingUrl) return;
      stopOrbit();
      video.src = recordingUrl;
      download.href = recordingUrl;
      download.download = videoName;
      dialog.showModal();
      video.play().catch(() => {});
    };
    function stopCapture() {
      cancelAnimationFrame(captureFrame);
      captureFrame = 0;
      if (recorder && recorder.state !== "inactive") {
        record.disabled = true;
        recorder.stop();
      }
    }
    const canRecord = typeof MediaRecorder === "function" && typeof canvas.captureStream === "function";
    const idleStatus = canRecord ? "" : "Video capture is unavailable in this browser.";
    record.disabled = !canRecord;
    status.textContent = idleStatus;
    function releaseRecorder() {
      stopCapture();
      recorder.stream.getTracks().forEach((track) => track.stop());
      recorder = null;
      record.textContent = "Record video";
      record.disabled = temporary() || !canRecord;
      pause.hidden = true;
    }
    function cancelCapture() {
      // Neither a pending PNG nor a delayed recorder event can cross this boundary.
      captureGeneration++;
      if (recorder) releaseRecorder();
    }
    function clearCaptures() {
      cancelCapture();
      clearPlayback();
      status.textContent = temporary() ? restriction() : idleStatus;
    }
    record.onclick = () => {
      if (recorder) {
        stopCapture();
        return;
      }
      if (temporary()) return;
      const generation = captureGeneration;
      let stream;
      try {
        const capture = captureFrameSource();
        stream = capture.frame.captureStream(24);
        const type = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/mp4", "video/webm"].find((m) =>
          MediaRecorder.isTypeSupported(m)
        );
        const active = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
        recorder = active;
        const current = () => recorder === active && generation === captureGeneration;
        const filename = name(active.mimeType.includes("mp4") ? "mp4" : "webm");
        const chunks = [];
        const started = performance.now();
        let lastFrame = 0,
          size = 0;
        function draw(now) {
          if (!current()) return;
          if (temporary() || now - started > 300000) {
            stopCapture();
            return;
          }
          if (now - lastFrame >= 40 && active.state === "recording") {
            capture.draw();
            lastFrame = now;
          }
          captureFrame = requestAnimationFrame(draw);
        }
        active.ondataavailable = (e) => {
          if (!current()) return;
          if (e.data.size) {
            chunks.push(e.data);
            size += e.data.size;
          }
          if (size > 64 * 1024 * 1024 && active.state !== "inactive") stopCapture();
        };
        active.onerror = () => {
          if (!current()) return;
          status.textContent = "The browser ended the recording.";
          stopCapture();
        };
        active.onstop = () => {
          if (!current()) return;
          releaseRecorder();
          if (temporary()) {
            status.textContent = restriction();
            return;
          }
          const blob = new Blob(chunks, { type: active.mimeType || chunks[0]?.type });
          if (blob.size) {
            clearPlayback();
            recordingUrl = URL.createObjectURL(blob);
            videoName = filename;
            replay.hidden = false;
            status.textContent = "Recording ready to play or save.";
          } else status.textContent = "No frames captured. Start a new recording.";
        };
        active.start(500);
        captureFrame = requestAnimationFrame(draw);
        capture.draw();
        record.textContent = "Finish video";
        pause.hidden = false;
        pause.textContent = "Pause";
        status.textContent = "Recording the 3D view, up to five minutes.";
      } catch {
        stream?.getTracks().forEach((track) => track.stop());
        recorder = null;
        status.textContent = "Video capture could not start. Save an image or try another browser.";
      }
    };
    pause.onclick = () => {
      if (!recorder || recorder.state === "inactive") return;
      if (recorder.state === "recording") {
        recorder.pause();
        pause.textContent = "Resume";
        status.textContent = "Recording paused.";
      } else {
        recorder.resume();
        pause.textContent = "Pause";
        status.textContent = "Recording the 3D view.";
      }
    };
    function endScene(changed = false) {
      if (changed === true) clearCaptures();
      else stopCapture();
      stopOrbit();
      menu.open = false;
      scene.value = "oblique";
    }
    new MutationObserver(() => {
      const blocked = temporary();
      snapshot.disabled = blocked;
      record.disabled = blocked || !canRecord;
      if (blocked) cancelCapture();
      status.textContent = blocked ? restriction() : idleStatus;
    }).observe(canvas, { attributes: true, attributeFilter: ["data-preview-only"] });
    new MutationObserver(() => {
      if (canvas.hidden) endScene();
    }).observe(canvas, { attributes: true, attributeFilter: ["hidden"] });
    canvas.addEventListener("webglcontextlost", endScene);
    document.addEventListener("pointerdown", (event) => {
      if (menu.open && !menu.contains(event.target)) menu.open = false;
    });
    menu.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        menu.open = false;
        menu.querySelector("summary").focus();
      }
    });
    return { endScene, clearCaptures };
  }

  function mount({ root, onWorkflow, onReliefChange, referenceLayers, referenceImageUrl, camera }) {
    const shell = makeShell(root, onWorkflow);
    const U = window.LandformFieldUnits;
    const unitLabel = document.createElement("label");
    unitLabel.className = "ft-units";
    unitLabel.innerHTML =
      '<span>Display units</span><select id="ft-units"><option value="imperial">Imperial</option><option value="metric">Metric</option></select>';
    root.querySelector(".ft-work-head").append(unitLabel);
    const unitSelect = unitLabel.querySelector("select");
    unitSelect.value = U.isMetric() ? "metric" : "imperial";
    unitSelect.onchange = () => U.setMetric(unitSelect.value === "metric");
    const cameraControls = mountCamera(camera, root, hasSatelliteReference);
    const layers = document.querySelector("#layers-panel");
    const legend = document.createElement("div");
    legend.className = "ft-map-key";
    legend.hidden = true;
    document.querySelector(".map-panel").append(legend);
    const opener = document.createElement("button");
    opener.type = "button";
    opener.className = "button ft-open";
    opener.textContent = "Terrain rendering & reference maps";
    const page = document.createElement("div");
    page.className = "ft-render";
    page.id = "ft-rendering";
    page.hidden = true;
    opener.setAttribute("aria-controls", page.id);
    opener.setAttribute("aria-expanded", "false");
    const activeOverlays = document.createElement("div");
    activeOverlays.hidden = true;
    layers.append(activeOverlays, opener, page);
    page.innerHTML =
      '<div class="ft-render-nav"><button type="button" class="text-button ft-back">‹ All layers</button><button type="button" class="text-button ft-done">Done</button></div><h3>Terrain rendering</h3>' +
      '<label class="ft-mode">Surface overlay<select id="ft-mode"><option value="off">Off</option><option value="gray">Grayscale hillshade</option><option value="shaded">Elevation colors with relief</option><option value="color">Elevation colors</option><option value="slope">Shaded slope</option></select></label>' +
      '<div class="ft-tune" hidden><div class="ft-opacity"></div><fieldset class="ft-range" hidden><legend>Elevation range (ft)</legend><div><label>Low<input type="number" id="ft-low" step="any"></label><label>High<input type="number" id="ft-high" step="any"></label></div><button class="text-button ft-fit" type="button">Fit to map view</button><p class="small" role="status"></p></fieldset>' +
      '<details class="ft-illum"><summary>Relief & shadows</summary><div class="ft-presets"><button type="button" data-preset="subtle">Subtle</button><button type="button" data-preset="detail">Field detail</button><button type="button" data-preset="lowSun">Low sun</button></div><div class="ft-illum-ranges"></div><label class="ft-check"><input type="checkbox" id="ft-soft">Diffuse light</label></details><div class="ft-brightness"></div></div>' +
      '<div class="ft-references"></div><a class="ft-external-map" target="_blank" rel="noopener noreferrer" hidden>Open in Esri Map Viewer (new tab)</a><div><button class="text-button ft-reset" type="button">Reset rendering & reference maps</button></div>';
    const state = { ...defaults, low: 0, high: 1 };
    let site,
      sample,
      raster,
      composite,
      sceneSurface,
      engineering,
      png,
      frame,
      rangeInitialized = false,
      activeDataset;
    const satelliteUse = "Selecting this map sends study bounds to Terrascope. For viewing and credited map prints only.";
    let referenceOptions = [],
      composedSources = [],
      satellitePause = "",
      referenceUrl,
      referenceDenied,
      generation = 0;
    const choices = new Map(), refused = new Map(), displayed = new Set();
    const referenceAccess = new Map();
    const el = (selector) => page.querySelector(selector);
    const units = { opacity: "%", exaggeration: "×", azimuth: "°", altitude: "°", shadow: "%", brightness: "%" };
    function range(key, label, min, max, step, parent) {
      const row = document.createElement("div");
      row.className = "ft-slider";
      row.innerHTML =
        '<label for="ft-' +
        key +
        '">' +
        label +
        '</label><output for="ft-' +
        key +
        '"></output><input id="ft-' +
        key +
        '" type="range" min="' +
        min +
        '" max="' +
        max +
        '" step="' +
        step +
        '">';
      el(parent).append(row);
      row.lastChild.addEventListener("input", () => {
        state[key] = row.lastChild.valueAsNumber;
        savePreferences();
        updateControls();
        change(key !== "opacity");
      });
    }
    range("opacity", "Overlay opacity", 0, 100, 1, ".ft-opacity");
    range("exaggeration", "Shading exaggeration", 1, 30, 0.5, ".ft-illum-ranges");
    range("azimuth", "Sun bearing", 0, 359, 1, ".ft-illum-ranges");
    range("altitude", "Sun height", 5, 85, 1, ".ft-illum-ranges");
    range("shadow", "Shadow strength", 0, 100, 1, ".ft-illum-ranges");
    range("brightness", "Brightness", 50, 160, 1, ".ft-brightness");
    function restorePreferences() {
      try {
        const saved = JSON.parse(localStorage.getItem(preferenceKey));
        if (!saved || typeof saved !== "object") return;
        if (Array.from(el("#ft-mode").options).some((option) => option.value === saved.mode)) state.mode = saved.mode;
        if (typeof saved.soft === "boolean") state.soft = saved.soft;
        for (const key of Object.keys(units)) {
          const input = el("#ft-" + key);
          if (Number.isFinite(saved[key])) state[key] = limit(saved[key], Number(input.min), Number(input.max));
        }
      } catch {
        /* Preferences are optional on private or read-only storage. */
      }
    }
    function savePreferences() {
      const settings = Object.fromEntries(Object.keys(defaults).map((key) => [key, state[key]]));
      try {
        // A saved display preference must never send another study's bounds.
        localStorage.setItem(preferenceKey, JSON.stringify(settings));
      } catch {
        /* The current session keeps the chosen settings. */
      }
    }
    restorePreferences();
    function openEditor(open, focus = true) {
      layers.classList.toggle("ft-editing", open);
      page.hidden = !open;
      opener.setAttribute("aria-expanded", String(open));
      if (focus) (open ? el(".ft-back") : opener).focus({ preventScroll: true });
      layers.scrollTop = 0;
    }
    opener.onclick = () => openEditor(true);
    el(".ft-back").onclick = () => openEditor(false);
    el(".ft-done").onclick = () => {
      const button = document.getElementById("layers-button");
      button.click();
      button.focus({ preventScroll: true });
    };
    document.getElementById("layers-button").addEventListener("click", () => {
      if (layers.hidden) openEditor(false, false);
    });
    function getGrid() {
      return (sample ??= sampleGrid(site?.dataset));
    }
    function setRange(view) {
      const bounds = view ? document.getElementById("map").viewBox.baseVal : propertyBounds(site?.boundary);
      const fit = valueRange(getGrid(), bounds);
      if (!fit) {
        el(".ft-range p").textContent = "No elevation samples in this view.";
        return;
      }
      [state.low, state.high] = fit;
      rangeInitialized = true;
      el(".ft-range p").textContent = "";
    }
    function updateControls() {
      el("#ft-mode").value = state.mode;
      el(".ft-tune").hidden = state.mode === "off";
      el(".ft-range").hidden = !["shaded", "color"].includes(state.mode);
      el(".ft-illum").hidden = state.mode === "color";
      el("#ft-soft").checked = state.soft;
      el(".ft-range legend").textContent = "Elevation range (" + U.symbol("ft") + ")";
      el("#ft-low").value = Number((state.low * U.factor("ft")).toPrecision(10));
      el("#ft-high").value = Number((state.high * U.factor("ft")).toPrecision(10));
      for (const [key, unit] of Object.entries(units)) {
        el("#ft-" + key).value = state[key];
        el('output[for="ft-' + key + '"]').textContent = state[key] + unit;
      }
    }
    el("#ft-mode").onchange = (event) => {
      state.mode = event.target.value;
      savePreferences();
      if (!rangeInitialized && state.mode !== "off") setRange(true);
      updateControls();
      change(true);
    };
    el(".ft-fit").onclick = () => {
      setRange(true);
      updateControls();
      change(true);
    };
    for (const input of page.querySelectorAll(".ft-range input"))
      input.oninput = () => {
        const low = el("#ft-low").valueAsNumber / U.factor("ft"),
          high = el("#ft-high").valueAsNumber / U.factor("ft");
        if (!Number.isFinite(low + high) || high <= low) {
          el(".ft-range p").textContent = "Enter a high elevation above the low elevation.";
          return;
        }
        state.low = low;
        state.high = high;
        rangeInitialized = true;
        el(".ft-range p").textContent = "";
        change(true);
      };
    for (const button of page.querySelectorAll("[data-preset]"))
      button.onclick = () => {
        Object.assign(state, presets[button.dataset.preset]);
        savePreferences();
        updateControls();
        change(true);
      };
    el("#ft-soft").onchange = (event) => {
      state.soft = event.target.checked;
      savePreferences();
      change(true);
    };
    el(".ft-reset").onclick = () => {
      Object.assign(state, defaults);
      for (const id of choices.keys()) clearReference(id);
      rangeInitialized = false;
      savePreferences();
      showReferences();
      updateControls();
      change(true);
    };
    function hideOverlays() {
      state.mode = "off";
      for (const id of choices.keys()) clearReference(id);
      savePreferences();
      showReferences();
      updateControls();
      if (frame) cancelAnimationFrame(frame);
      paint();
    }
    // Mirror enabled items in the main panel so a second contour source is visible there.
    function listActiveOverlays() {
      const controls = [];
      if (state.mode !== "off" && state.opacity > 0) {
        const mode = el("#ft-mode");
        controls.push([mode.selectedOptions[0].text, () => {
          mode.value = "off";
          mode.dispatchEvent(new Event("change"));
        }]);
      }
      for (const input of page.querySelectorAll(".ft-reference input:checked:not(:disabled)")) {
        const id = input.dataset.reference;
        const paused = id === "satellite" && satellitePause;
        controls.push([input.parentElement.textContent + (paused ? " · paused" : ""),
          () => el('.ft-reference input[data-reference="' + id + '"]').click()]);
      }
      const signature = JSON.stringify(controls.map(([label]) => label));
      if (signature === activeOverlays.dataset.items) return;
      activeOverlays.dataset.items = signature;
      activeOverlays.hidden = !controls.length;
      activeOverlays.replaceChildren(...controls.map(([name, disable]) => {
        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = true;
        checkbox.onchange = () => {
          disable();
          opener.focus({preventScroll: true});
        };
        label.append(checkbox, name);
        return label;
      }));
    }
    function visibleReferences() {
      return Array.from(choices.values())
        .filter(item => item.image && !(satellitePause && item.option.id === "satellite"));
    }
    function hasSatelliteReference() {
      return composedSources.some(source => source.id === "satellite");
    }
    function getLegend() {
      const sections = raster && composite ? reliefLegend(state, U) : [];
      if (composedSources.length)
        sections.push({ id:"field-references", title:"Reference maps",
          note:composedSources.map(item => item.id === "satellite" ? item.label + " · " + item.credit : item.label).join(" · ") });
      return sections;
    }
    function describe() {
      listActiveOverlays();
      // Keep the existing linked attribution alongside the active legend.
      legend.hidden = !composedSources.length;
      legend.replaceChildren();
      for (const source of composedSources) {
        const credit = document.createElement("small");
        const link = document.createElement("a");
        link.textContent = source.label;
        link.href = source.about ?? source.link;
        link.target = "_blank";
        link.rel = "noreferrer";
        credit.append(link, " · ", source.credit);
        legend.append(credit);
      }
    }
    function composeSurface() {
      const loaded = visibleReferences();
      const show = state.mode !== "off" && state.opacity > 0;
      composite = png = null;
      if (show || loaded.length) {
        if (show && !raster) raster = reliefRaster(getGrid(), state);
        const canvas = document.createElement("canvas");
        const [w, h] = dimensions(site.dataset);
        const size = loaded.length
          ? Math.min(1400, Math.max(...loaded.map((i) => Math.max(i.image.width, i.image.height))))
          : Math.max(raster.width, raster.height);
        canvas.width = Math.max(1, Math.round((size * w) / Math.max(w, h)));
        canvas.height = Math.max(1, Math.round((size * h) / Math.max(w, h)));
        const ctx = canvas.getContext("2d");
        const draw = (image) => ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        for (const item of loaded) if (item.option.id === "satellite") draw(item.image);
        if (show) {
          ctx.globalAlpha = state.opacity / 100;
          draw(raster);
          ctx.globalAlpha = 1;
        }
        for (const option of referenceOptions) {
          const image = choices.get(option.id)?.image;
          if (image && option.id !== "satellite") draw(image);
        }
        composite = canvas;
      }
      // A checkbox can change before the next paint. Keep capture permission
      // and print attribution tied to the pixels in the current composite.
      composedSources = loaded.map(item => item.option);
      updateSceneSurface();
      describe();
    }
    // Update both surfaces before the host paints the next imagery choice.
    // A later reference decode goes through the same filter in composeSurface.
    function setImageryPreview(active, clipped) {
      const reason = active ? "Choose Original overview in Info or Property atlas to show this reference." :
        clipped ? "Original coverage changed. Select Hillshade to show this reference." : "";
      if (satellitePause === reason) return false;
      satellitePause = reason;
      const hint = el("#ft-satellite-hint");
      if (hint) hint.textContent = [reason, satelliteUse].filter(Boolean).join(" ");
      if (site && displayed.has("satellite")) {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        composeSurface();
        return Boolean(reason);
      }
      listActiveOverlays();
      return false;
    }
    function paint() {
      frame = 0;
      if (!site) return;
      composeSurface();
      applyMap(document.getElementById("map"));
      onReliefChange?.();
    }
    function updateSceneSurface() {
      sceneSurface = composite;
      if (!engineering || !site) return;
      const [width, height] = dimensions(site.dataset);
      const size = Math.min(1400, Math.max(composite?.width ?? 0, composite?.height ?? 0, 1024));
      const surface = document.createElement("canvas");
      surface.width = Math.max(1, Math.round((size * width) / Math.max(width, height)));
      surface.height = Math.max(1, Math.round((size * height) / Math.max(width, height)));
      const ctx = surface.getContext("2d");
      if (composite) ctx.drawImage(composite, 0, 0, surface.width, surface.height);
      const sx = surface.width / width,
        sy = surface.height / height;
      ctx.drawImage(
        engineering.canvas,
        engineering.left * sx,
        engineering.top * sy,
        engineering.width * sx,
        engineering.height * sy
      );
      sceneSurface = surface;
    }
    function setEngineeringRaster(overlay) {
      if (overlay === engineering) return;
      engineering = overlay;
      updateSceneSurface();
    }
    function change(geometry) {
      if (geometry) raster = null;
      if (!frame) frame = requestAnimationFrame(paint);
    }
    function applyMap(svg) {
      if (!svg || !site) return;
      let layer = svg.querySelector("image[data-field-surface]");
      if (!composite) {
        layer?.remove();
        return;
      }
      if (!layer) {
        layer = document.createElementNS(ns, "image");
        layer.setAttribute("data-field-surface", "");
        layer.setAttribute("preserveAspectRatio", "none");
        layer.setAttribute("pointer-events", "none");
        const before = svg.querySelector(
          '[data-layer="landmarks"], [data-layer="slope"], [data-layer="noData"], [data-layer="contours"]'
        );
        svg.insertBefore(layer, before);
      }
      const [width, height] = dimensions(site.dataset);
      layer.setAttribute("width", width);
      layer.setAttribute("height", height);
      if (layer.fieldCanvas !== composite) {
        png ??= composite.toDataURL("image/png");
        layer.setAttribute("href", png);
        layer.fieldCanvas = composite;
      }
    }

    // Both contour intervals use one service. Never key a stop by the study URL.
    const referenceService = option => option.link ?? option.id;
    const is3DEPContour = option => option.id.startsWith("us-contour-");
    function accessForReference(option) {
      const study = window.LandformLandscape?.studyServices?.(site.dataset);
      if (study && option.id === "satellite") return study.terrascope;
      if (study && is3DEPContour(option)) return study.elevation;
      const service = referenceService(option);
      if (!referenceAccess.has(service)) referenceAccess.set(service, {});
      return referenceAccess.get(service);
    }
    function stopReferences(options, message, response) {
      for (const { id } of options) {
        clearReference(id);
        refused.set(id, message);
        const input = el('.ft-reference input[data-reference="' + id + '"]');
        input.checked = false;
        input.disabled = true;
        if (id === "satellite") {
          el("#ft-satellite-hint")?.remove();
          input.removeAttribute("aria-describedby");
        }
        input.closest(".ft-reference").querySelector('[role="status"]').textContent = message;
      }
      listActiveOverlays();
      const shown = options.some(option => displayed.has(option.id));
      if (shown) {
        if (frame) cancelAnimationFrame(frame);
        paint();
      }
      // Even the first contour request can withdraw an installed 3DEP
      // mesh. A cooldown or local retirement preserves the existing mesh.
      const retireElevation = site.dataset?.detailSource?.uses3DEP &&
        options.some(option => is3DEPContour(option) && accessForReference(option).refusal);
      if (shown || retireElevation) referenceDenied?.(response, { shown, retireElevation });
    }
    function loadReference(option, url, status, checkbox) {
      if (!checkbox.isConnected || !checkbox.checked || checkbox.disabled) return;
      const service = referenceService(option);
      const access = accessForReference(option);
      const stopRelated = response => {
        const related = referenceOptions.filter(item => referenceService(item) === service);
        const message = response.status === 403 ? "This provider declined access." : "This reference map is no longer available.";
        stopReferences(related, message, response);
      };
      const blocked = () => stopRelated({ status: access.refusal.reason === "retired" ? 410 : 403 });
      if (access.refusal) return blocked();
      if (access.retryAt > Date.now()) return offerRetry();
      const controller = new AbortController();
      const entry = { option, controller, image: null };
      const key = generation;
      choices.set(option.id, entry);
      status.textContent = "Loading…";
      (async () => {
        const response = await fetch(url, {
          headers: window.LandformLandscape?.providerHeaders?.(url),
          mode: "same-origin", redirect: "error", cache: "no-store", signal: controller.signal
        });
        if (key !== generation || choices.get(option.id) !== entry) return;
        if (!response.ok) {
          const error = window.LandformLandscape.providerError(response);
          // A local delivery retirement leaves other products on the WMS independent.
          if (response.status !== 410 || response.headers.get("X-Landform-Retired") !== "delivery")
            window.LandformLandscape.stopService(access, error);
          void response.body?.cancel().catch(() => {});
          if (error.sessionExpired && referenceDenied) return referenceDenied(response);
          if (response.status === 429)
            return stopReferences([option], "Requests are temporarily limited. Try again in a later study.", response);
          if (response.status === 403 || response.status === 410) return stopRelated(response);
          throw error;
        }
        const image = option.decode ? await option.decode(response) : await createImageBitmap(await response.blob());
        if (key !== generation || choices.get(option.id) !== entry) {
          image.close?.();
          return;
        }
        if (access.refusal) {
          image.close?.();
          return blocked();
        }
        entry.image = image;
        displayed.add(option.id);
        status.textContent = "";
        change(false);
      })().catch(() => {
        if (key !== generation || choices.get(option.id) !== entry) return;
        choices.delete(option.id);
        offerRetry();
        change(false);
      });
      function offerRetry() {
        const until = access.retryAt;
        status.textContent = until > Date.now()
          ? "Retry after " + new Date(until).toLocaleString() + ". "
          : "Could not load for this field. ";
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "text-button";
        retry.textContent = "Retry";
        retry.setAttribute("aria-label", "Retry " + option.label);
        retry.onclick = event => {
          // Replacing the button would look like a click outside the Layers panel.
          event.stopPropagation();
          loadReference(option, url, status, checkbox);
        };
        status.append(retry);
      }
    }
    function clearReference(id) {
      const entry = choices.get(id);
      choices.delete(id);
      entry?.controller.abort();
      entry?.image?.close?.();
    }
    function showReferences() {
      const box = el(".ft-references");
      box.replaceChildren();
      if (!referenceOptions.length) return;
      const title = document.createElement("h3");
      title.textContent = "Reference maps";
      box.append(title);
      let available = 0;
      for (const option of referenceOptions) {
        const url = site?.dataset ? referenceUrl?.(option.id, site.dataset) : null;
        const row = document.createElement("div");
        row.className = "ft-reference";
        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.dataset.reference = option.id;
        checkbox.disabled = !url || refused.has(option.id);
        available += Number(Boolean(url));
        checkbox.checked = choices.has(option.id);
        label.append(checkbox, option.label);
        const status = document.createElement("small");
        status.setAttribute("role", "status");
        status.textContent = refused.get(option.id) ?? "";
        row.append(label, status);
        if (option.id === "satellite" && !checkbox.disabled) {
          const hint = document.createElement("small");
          hint.id = "ft-satellite-hint";
          hint.textContent = [satellitePause, satelliteUse].filter(Boolean).join(" ");
          checkbox.setAttribute("aria-describedby", hint.id);
          row.append(" ", hint);
        }
        box.append(row);
        checkbox.onchange = () => {
          if (checkbox.checked) {
            loadReference(option, url, status, checkbox);
          } else {
            clearReference(option.id);
            status.textContent = "";
            change(false);
          }
          listActiveOverlays();
        };
      }
      if (!available) {
        const note = document.createElement("p");
        note.className = "small muted";
        note.textContent =
          location.protocol === "file:"
            ? "Open the hosted atlas to load reference maps."
            : "Reference maps need a supported georeferenced terrain grid.";
        box.append(note);
      }
    }
    function setReferences(options, getUrl, onDenied) {
      const hadReferences = choices.size > 0 || displayed.size > 0;
      generation++;
      for (const id of choices.keys()) clearReference(id);
      displayed.clear();
      referenceOptions = options ?? [];
      referenceUrl = getUrl;
      referenceDenied = onDenied;
      showReferences();
      // History can cache this document before another animation frame.
      if (hadReferences) {
        if (frame) cancelAnimationFrame(frame);
        paint();
      } else listActiveOverlays();
      return hadReferences;
    }
    function updateExternalMap() {
      const link = el(".ft-external-map");
      link.hidden = true;
      link.removeAttribute("href");
      const transform = window.LandformIO?.transform(site);
      const bounds = propertyBounds(site.boundary);
      if (!transform || !bounds) return;
      const [lon, lat] = transform.toGeo(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
      const url = new URL("https://www.arcgis.com/apps/mapviewer/index.html");
      url.searchParams.set("basemap", "satellite");
      url.searchParams.set("center", lon.toFixed(6) + "," + lat.toFixed(6));
      url.searchParams.set("level", "16");
      link.href = url.href;
      link.hidden = false;
    }
    function setSite(next, sameSurvey = false) {
      if (!next || site === next) return;
      const datasetChanged = !site || activeDataset !== next.dataset;
      if (site) cameraControls.endScene?.(datasetChanged);
      site = next;
      updateExternalMap();
      if (datasetChanged) {
        activeDataset = next.dataset;
        sample = composite = sceneSurface = engineering = png = null;
        composedSources = [];
        // A grade rebuilds relief without changing the reference map frame.
        if (!sameSurvey) {
          generation++;
          refused.clear();
          referenceAccess.clear();
          displayed.clear();
          for (const id of choices.keys()) clearReference(id);
          showReferences();
          describe();
        }
      }
      raster = null;
      rangeInitialized = false;
      if (state.mode !== "off") setRange(false);
      updateControls();
      change(false);
    }
    updateControls();
    U.subscribe(() => {
      unitSelect.value = U.isMetric() ? "metric" : "imperial";
      updateControls();
      describe();
    });
    if (referenceLayers) setReferences(referenceLayers, referenceImageUrl);
    return {
      ...shell, setSite, hideOverlays, setReferences, setImageryPreview, setEngineeringRaster, applyMap, getLegend,
      getSurface: () => sceneSurface, hasSatelliteReference, clearCaptures: cameraControls.clearCaptures,
      clearReferences: () => setReferences(referenceOptions, referenceUrl, referenceDenied)
    };
  }
  return { mount };
})();
