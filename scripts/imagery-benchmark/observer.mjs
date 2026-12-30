// Installed only in an isolated Chromium context. Keep imagery and camera coordinates in the page.
export function observe() {
  const el = (id) => document.getElementById(id);
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const now = () => performance.now();
  async function until(test) {
    const start = now();
    while (!test()) {
      if (now() - start > 15000) throw Error("Imagery benchmark did not settle");
      await frame();
    }
  }

  // Distinct canvas surfaces touched by the tile draw chain. Count each at its largest observed
  // size, even if it was promptly released. Never keep the objects alive for accounting.
  let stats,
    lastUpload,
    late,
    lateUploads = 0;
  const sizes = new WeakMap();
  const decode = window.createImageBitmap;
  window.createImageBitmap = async (...args) => {
    const image = await decode(...args);
    if (!stats) return image;
    const sample = stats;
    const bytes = 4 * image.width * image.height;
    sample.maxTileEdge = Math.max(sample.maxTileEdge, image.width, image.height);
    sample.open += bytes;
    sample.decodedTilePeakBytes = Math.max(sample.decodedTilePeakBytes, sample.open);
    sizes.set(image, bytes);
    const close = image.close;
    image.close = function () {
      if (sizes.delete(this)) sample.open -= bytes;
      return close.call(this);
    };
    return image;
  };
  const ctx = CanvasRenderingContext2D.prototype;
  const draw = ctx.drawImage;
  ctx.drawImage = function (source, ...args) {
    const result = draw.call(this, source, ...args);
    if (stats && sizes.has(source)) {
      const bytes = 4 * this.canvas.width * this.canvas.height;
      const prior = sizes.get(this.canvas) || 0;
      if (bytes > prior) {
        stats.canvasBytesUpper += bytes - prior;
        stats.largestCanvasBytes = Math.max(stats.largestCanvasBytes, bytes);
        sizes.set(this.canvas, bytes);
      }
    }
    return result;
  };
  const gl = WebGLRenderingContext.prototype;
  const upload = gl.texImage2D;
  gl.texImage2D = function (...args) {
    const result = upload.apply(this, args);
    if (this.canvas.id === "terrain-3d" && args.length === 6) {
      const source = args[5];
      if (late && source === late) lateUploads++;
      lastUpload = [source.naturalWidth || source.width, source.naturalHeight || source.height];
    }
    return result;
  };

  async function overview(map) {
    const start = now();
    if (map) {
      el("layers-button").click();
      if (!el("layer-aerial").checked) el("layer-aerial").click();
      el("layers-button").click();
      el("atlas-info-tab").click();
      const image = el("map").querySelector('[data-layer="aerial"] image');
      await image.decode();
      if (!image.checkVisibility()) throw Error("Missing overview");
    } else {
      el("view-terrain").click();
      const select = el("terrain-surface");
      select.value = "aerial";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await until(() => el("terrain-3d").dataset.aerialStatus === "ready" && lastUpload);
    }
    await frame();
    await frame();
    return {
      overviewMs: now() - start,
      ...(map ? { navigationMs: now() } : { overviewTexture: lastUpload }),
    };
  }

  async function zoom(map) {
    const target = el(map ? "map" : "terrain-3d");
    const data = target.dataset;
    stats = { open: 0, decodedTilePeakBytes: 0, maxTileEdge: 0, canvasBytesUpper: 0, largestCanvasBytes: 0 };
    const start = now();
    for (let i = 0; i < (map ? 7 : 8); i++) el("zoom-in").click();
    let firstPatchMs, finestMs, key, node;
    // Include a paint opportunity after SVG decode or the terrain draw. Observe quiet time
    // to detect later refinements, without charging the quiet window to measured latency.
    const current = () =>
      map
        ? target.querySelector("[data-aerial-detail]")
        : Number(data.lodImageWidth) > 0 &&
          [data.lodStatus, data.lodImageWidth, data.lodImageHeight, data.imagePitch].join();
    do {
      if (now() - start > 15000) throw Error("No settled detail");
      await frame();
      const next = current();
      if (next && next !== key) {
        if (map) {
          node = next;
          try {
            await node.decode();
          } catch (error) {
            if (node.isConnected) throw error;
            continue;
          }
        }
        await frame();
        if (next !== current()) continue;
        key = next;
        finestMs = now() - start;
        firstPatchMs ??= finestMs;
      }
    } while (
      !key ||
      key !== current() ||
      (!map && data.lodStatus !== "ready") ||
      now() - start - finestMs < 250
    );
    const { open, ...memory } = stats;
    stats = null;
    if (open) throw Error("Unreleased tile bitmap");
    let width, height, w, h;
    if (map) {
      if (!node.checkVisibility()) throw Error("Hidden map detail");
      const image = new Image();
      image.src = node.href.baseVal;
      await image.decode();
      width = image.naturalWidth;
      height = image.naturalHeight;
      w = node.width.baseVal.value;
      h = node.height.baseVal.value;
    } else {
      width = Number(data.lodImageWidth);
      height = Number(data.lodImageHeight);
      if (lastUpload[0] !== width || lastUpload[1] !== height)
        throw Error("Reported detail differs from texture upload");
      const [left, top, right, bottom] = JSON.parse(data.lodImageBounds);
      w = right - left;
      h = bottom - top;
    }
    return {
      firstPatchMs,
      finestMs,
      width,
      height,
      pitchFeet: Math.max(w / width, h / height),
      reportedFeet: Number(data.imagePitch),
      outputRgbaBytes: 4 * width * height,
      display: [target.clientWidth, target.clientHeight],
      ...memory,
    };
  }

  // Individual control responses are measured after both primary captures. The additional
  // motions cannot warm the main comparison's cache or change its transfer counts.
  async function controls(map) {
    const target = el(map ? "map" : "terrain-3d");
    const pan = () =>
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowRight",
          shiftKey: map,
          ctrlKey: !map,
          bubbles: true,
          cancelable: true,
        }),
      );
    async function time(action, property, name) {
      const value = () => (map ? target.getAttribute("viewBox") : target.dataset[property]);
      const prior = value(),
        start = now();
      action();
      const handler = now() - start;
      await frame();
      await frame();
      if (prior === value()) throw Error("Control did not move the view");
      return { [name + "HandlerMs"]: handler, [name + "Ms"]: now() - start };
    }
    const patch = () => target.querySelector("[data-aerial-detail]");
    if (map) {
      el("view-map").click();
      await until(patch);
      await patch().decode();
      await frame();
      await frame();
    }
    const prior = patch();
    const zoom = await time(() => el("zoom-out").click(), "lodZoom", "zoom");
    // Avoid attributing a pending zoom redraw or refinement to the pan.
    if (map) {
      await until(() => patch() && patch() !== prior);
      await patch().decode();
    } else {
      await until(() => target.dataset.lodStatus !== "loading");
    }
    await frame();
    await frame();
    return { ...zoom, ...(await time(pan, "lodCenter", "pan")) };
  }

  // Hold a real result at the last asynchronous boundary. Release it only after a later
  // camera motion and reset have rendered the overview. It must close without uploading.
  async function cancel() {
    const detail = window.LandformDetail;
    const request = detail.request;
    const data = el("terrain-3d").dataset;
    const gate = Promise.withResolvers();
    let held,
      closed = false;
    detail.request = async (dataset, options, signal) => {
      const result = await request(dataset, options, signal);
      if (!result.image || signal.aborted || held) return result;
      held = signal;
      late = result.image;
      await gate.promise;
      return {
        ...result,
        close() {
          result.close?.();
          closed = true;
        },
      };
    };
    try {
      // Start from the measured camera zoom. Pan far enough to require a different crop.
      el("zoom-in").click();
      for (let i = 0; i < 3; i++)
        el("terrain-3d").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", ctrlKey: true }));
      await until(() => held);
      const start = now();
      el("zoom-in").click();
      el("zoom-out").click();
      el("fit-map").click();
      await until(() => held.aborted);
      const abortMs = now() - start;
      await until(() => data.lodStatus === "overview");
      gate.resolve();
      await until(() => closed);
      await frame();
      await frame();
      if (lateUploads || Number(data.lodImageWidth) !== 0) throw Error("Stale detail painted");
      return { abortMs, closed, uploads: lateUploads };
    } finally {
      gate.resolve();
      late = null;
      detail.request = request;
    }
  }
  window.imageryBenchmark = { overview, zoom, controls, cancel };
}
