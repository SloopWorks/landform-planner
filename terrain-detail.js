"use strict";

// Coordinates are local survey feet, measured east and south from the dataset's
// northwest edge. Every returned image covers its exact pixel-edge bounds.
window.LandformDetail = (() => {
  const home = window.LandformTransou;
  const tileSize = 512;
  const levels = [2, 1, 0.5];
  if (home) {
    home.detailSource = {
      elevationSpacing: home.spacing,
      imagerySpacing: 0.5,
      overviewImagerySpacing: home.width / 1500,
    };
  }

  // Keep compressed source tiles for return visits to a window. Decoded images
  // exist only while a tile is being painted into a bounded output canvas.
  const cache = new Map();
  const cacheLimit = 8 * 1024 * 1024;
  let cacheBytes = 0;
  async function tileBlob(path, signal) {
    let blob = cache.get(path);
    if (blob) {
      cache.delete(path);
      cache.set(path, blob);
      return blob;
    }
    const response = await fetch(path, {signal});
    if (!response.ok || !response.headers.get("Content-Type")?.startsWith("image/jpeg")) {
      throw new Error("The detailed aerial tile is unavailable.");
    }
    blob = await response.blob();
    signal.throwIfAborted();
    cacheBytes -= cache.get(path)?.size ?? 0;
    cache.set(path, blob);
    cacheBytes += blob.size;
    while (cacheBytes > cacheLimit && cache.size) {
      const oldest = cache.keys().next().value;
      cacheBytes -= cache.get(oldest).size;
      cache.delete(oldest);
    }
    return blob;
  }

  async function bundledPhoto(dataset, bounds, pixels, signal) {
    const [left, top, right, bottom] = bounds;
    const span = Math.max(right - left, bottom - top);
    const pitch = Math.max(dataset.detailSource.imagerySpacing, span / pixels);
    if (pitch >= dataset.detailSource.overviewImagerySpacing || location.protocol === "file:") return {bounds};
    const spacing = levels.find(step => step <= pitch) ?? levels.at(-1);
    const tileFeet = tileSize * spacing;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round((right - left) / pitch));
    canvas.height = Math.max(1, Math.round((bottom - top) / pitch));
    const ctx = canvas.getContext("2d", {alpha:false});
    // Join on integer source-pixel boundaries before resampling once. Scaling
    // each tile separately would blend its edges against the empty background.
    const sx = Math.floor(left / spacing), sy = Math.floor(top / spacing);
    const mosaic = document.createElement("canvas");
    mosaic.width = Math.ceil(right / spacing) - sx;
    mosaic.height = Math.ceil(bottom / spacing) - sy;
    const source = mosaic.getContext("2d", {alpha:false});
    const jobs = [];
    for (let row = Math.floor(top / tileFeet); row < Math.ceil(bottom / tileFeet); row++) {
      for (let col = Math.floor(left / tileFeet); col < Math.ceil(right / tileFeet); col++) jobs.push([col, row]);
    }
    const batch = new AbortController();
    const tileSignal = AbortSignal.any([signal, batch.signal]);
    let next = 0;
    async function paintTiles() {
      while (next < jobs.length) {
        tileSignal.throwIfAborted();
        const [col, row] = jobs[next++];
        const path = "assets/transou-detail/" + spacing + "/" + col + "-" + row + ".jpg";
        const bitmap = await createImageBitmap(await tileBlob(path, tileSignal));
        try {
          tileSignal.throwIfAborted();
          source.drawImage(bitmap, col * tileSize - sx, row * tileSize - sy);
        } finally {
          bitmap.close();
        }
      }
    }
    try {
      await Promise.all(Array.from({length: Math.min(4, jobs.length)}, paintTiles));
    } catch (error) {
      batch.abort();
      throw error;
    }
    signal.throwIfAborted();
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(mosaic, left / spacing - sx, top / spacing - sy, (right - left) / spacing,
      (bottom - top) / spacing, 0, 0, canvas.width, canvas.height);
    return {bounds, image:canvas, close() { canvas.width = canvas.height = 0; }};
  }

  async function request(dataset, options, signal) {
    signal.throwIfAborted();
    const {bounds, pixels} = options;
    if (!dataset?.detailSource || !Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite)
      || !Number.isInteger(pixels) || pixels < 1 || pixels > 1024) return {bounds};
    const [left, top, right, bottom] = bounds;
    if (left < 0 || top < 0 || right > dataset.width || bottom > dataset.height || right <= left || bottom <= top) {
      throw new RangeError("Detail window is outside the registered terrain.");
    }
    if (dataset === home) return options.imagery ? bundledPhoto(home, bounds, pixels, signal) : {bounds};
    const provider = await import("./live-terrain.mjs");
    signal.throwIfAborted();
    return provider.requestPropertyDetail(dataset, options, signal);
  }

  // Keep the previous registered crop visible until a replacement is ready.
  function mapLayer(svg) {
    let owner, key = "", timer, active, installed, installedUrl;
    function cancel() {
      clearTimeout(timer);
      active?.abort();
      active = null;
    }
    function removeImage() {
      installed?.remove();
      if (installedUrl) URL.revokeObjectURL(installedUrl);
      installed = installedUrl = null;
    }
    function clear() {
      cancel();
      removeImage();
      owner = null;
      key = "";
    }
    async function install(dataset, bounds, pixels, controller) {
      let frame;
      try {
        frame = await request(dataset, {bounds, pixels, imagery:true, elevation:false}, controller.signal);
        if (!frame?.image || controller.signal.aborted) return;
        const drawing = document.createElement("canvas");
        drawing.width = frame.image.width;
        drawing.height = frame.image.height;
        drawing.getContext("2d").drawImage(frame.image, 0, 0);
        const blob = await new Promise(resolve => drawing.toBlob(resolve, "image/png"));
        const layer = svg.querySelector('[data-layer="aerial"]');
        if (!blob || !layer || controller.signal.aborted || owner !== dataset) return;
        const [x, y, east, south] = frame.bounds;
        const image = document.createElementNS("http://www.w3.org/2000/svg", "image");
        const url = URL.createObjectURL(blob);
        for (const [attribute, value] of Object.entries({x,y,width:east-x,height:south-y,
          preserveAspectRatio:"none", href:url, "data-aerial-detail":""})) image.setAttribute(attribute, value);
        removeImage();
        installedUrl = url;
        installed = image;
        layer.append(image);
      } catch {
        // The overview continues covering the complete map if its provider is unavailable.
      } finally {
        frame?.close?.();
      }
    }
    function update(dataset, enabled, zoom) {
      if (owner !== dataset) clear();
      const source = dataset?.detailSource;
      if (!enabled || zoom < 1.35 || !source?.imagerySpacing || svg.closest("[hidden]")) {
        if (owner) clear();
        return;
      }
      const view = svg.viewBox.baseVal;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const pitch = view.width / Math.max(1, svg.clientWidth * ratio);
      // Allow a little panning within the same downloaded window.
      const unit = Math.max(dataset.spacing, Math.max(view.width, view.height) / 12);
      const bounds = [
        Math.max(0, Math.floor(view.x / unit) * unit),
        Math.max(0, Math.floor(view.y / unit) * unit),
        Math.min(dataset.width, Math.ceil((view.x + view.width) / unit) * unit),
        Math.min(dataset.height, Math.ceil((view.y + view.height) / unit) * unit),
      ];
      const span = Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]);
      const pixels = Math.min(1024, Math.ceil(span / Math.max(source.imagerySpacing, pitch)));
      if (bounds[2] <= bounds[0] || bounds[3] <= bounds[1] || pixels < 1 ||
          span / pixels >= source.overviewImagerySpacing * 0.94) { clear(); return; }
      const windowKey = bounds.join(",") + "/" + pixels;
      if (owner === dataset && key === windowKey && (!installed || installed.isConnected)) return;
      cancel();
      owner = dataset;
      key = windowKey;
      const controller = active = new AbortController();
      timer = setTimeout(() => install(dataset, bounds, pixels, controller), 140);
    }
    window.addEventListener("pagehide", clear);
    return {update, clear};
  }
  return {request, mapLayer};
})();
