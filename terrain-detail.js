"use strict";

// Coordinates are local survey feet, measured east and south from the dataset's
// northwest edge. Every returned image covers its exact pixel-edge bounds.
window.LandformDetail = (() => {
  const home = window.LandformTransou;
  const tileSize = 512;
  const levels = [2, 1, 0.5];
  const displayLimit = 2048;
  const mapDivisions = 12;
  const readLimit = 1024;
  const selected = dataset => window.LandformLandscape?.imageryView?.(dataset);
  if (home) {
    home.detailSource = {
      elevationSpacing: home.spacing,
      imagerySpacing: 0.5,
      overviewImagerySpacing: home.width / 1500,
    };
  }

  // At maximum zoom a source sample can occupy at least one CSS pixel.
  // fitPitch also accounts for any larger, padded display window. A restored
  // live camera can precede discovery. Bound that geometry by the imagery
  // contract's 5 cm floor without restoring an image or a provider grant.
  function zoomLimit(dataset, base, fitPitch, restoring = false) {
    if (!dataset?.live || !Number.isFinite(fitPitch)) return base;
    let spacing = .05 / .3048;
    if (!restoring) {
      const view = selected(dataset);
      if (view ? !view.url || !view.request : !dataset.aerial) return base;
      const source = view ?? dataset.detailSource;
      if (!(source?.imagerySpacing > 0 && (view?.cachedEdgeGrid ||
          source.imagerySpacing < source.overviewImagerySpacing * .99))) return base;
      spacing = source.imagerySpacing;
    }
    // Bound magnification even for tiny viewports and untrusted saved zooms.
    // A normalized float32 texture axis has 24 bits of significand.
    return Math.max(base, Math.min(2 ** 14, Math.ceil(fitPitch / spacing)));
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
    const wanted = Math.max(dataset.detailSource.imagerySpacing, span / pixels);
    if (wanted >= dataset.detailSource.overviewImagerySpacing || location.protocol === "file:") return {bounds};
    const level = levels.find(step => step <= wanted) ?? levels.at(-1);
    // Near a level boundary use the parent if two sections would not leave
    // room for integer source bounds, rounding and a shared filter margin.
    const spacing = span / level > 2 * (displayLimit - 4) ? level * 2 : level;
    const pitch = Math.max(wanted, spacing);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round((right - left) / pitch));
    canvas.height = Math.max(1, Math.round((bottom - top) / pitch));
    const ctx = canvas.getContext("2d");
    // Join on integer source-pixel boundaries before resampling once. Scaling
    // each tile separately would blend its edges against the empty background.
    const mosaic = document.createElement("canvas");
    const source = mosaic.getContext("2d");
    const jobs = [];
    const pending = new Map();
    function read(path) {
      if (!pending.has(path)) pending.set(path, tileBlob(path, signal).finally(() => pending.delete(path)));
      return pending.get(path);
    }
    // Each tile gets the best available pixels at exactly its geographic
    // footprint. Never let a single missing tile erase its sharp neighbours.
    let sx, sy, next, painted = 0, degraded = false;
    async function paint(col, row, step) {
      const factor = step / spacing;
      const i = Math.floor(col / factor), j = Math.floor(row / factor);
      const path = "assets/transou-detail/" + step + "/" + i + "-" + j + ".jpg";
      let tile;
      try {
        tile = await createImageBitmap(await read(path));
        signal.throwIfAborted();
        // The last column/row may be clipped. Never stretch an incorrect tile.
        if (tile.width !== Math.min(tileSize, dataset.width / step - i * tileSize)
          || tile.height !== Math.min(tileSize, dataset.height / step - j * tileSize)) return false;
        const x = col * tileSize, y = row * tileSize;
        const w = Math.min(tileSize, dataset.width / spacing - x);
        const h = Math.min(tileSize, dataset.height / spacing - y);
        source.drawImage(tile, x / factor - i * tileSize, y / factor - j * tileSize,
          w / factor, h / factor, x - sx, y - sy, w, h);
        return true;
      } catch {
        signal.throwIfAborted();
        return false;
      } finally {
        tile?.close();
      }
    }
    async function paintTiles() {
      while (next < jobs.length) {
        signal.throwIfAborted();
        const [col, row] = jobs[next++];
        if (await paint(col, row, spacing)) {
          painted++;
          continue;
        }
        degraded = true;
        // Try one registered parent, then leave a transparent hole so the
        // existing overview shows through. The tile workers stay bounded.
        if (spacing < levels[0] && await paint(col, row, spacing * 2)) painted++;
      }
    }
    // Reuse one scratch surface. Split on destination pixel edges, keeping
    // one neighboring source pixel on either side for the resampling filter.
    function sections(start, end, size) {
      const a = start / spacing, b = end / spacing;
      if (Math.ceil(b) - Math.floor(a) <= displayLimit) return [[a, b, 0, size]];
      const mid = Math.floor(size / 2);
      const cut = a + (b - a) * mid / size;
      return [[a, cut, 0, mid], [cut, b, mid, size]];
    }
    const close = () => { canvas.width = canvas.height = 0; };
    try {
      ctx.imageSmoothingQuality = "high";
      const xs = sections(left, right, canvas.width), ys = sections(top, bottom, canvas.height);
      for (const [x, east, x0, x1] of xs) for (const [y, south, y0, y1] of ys) {
        sx = Math.floor(x) - Number(x0 > 0);
        sy = Math.floor(y) - Number(y0 > 0);
        mosaic.width = Math.ceil(east) + Number(x1 < canvas.width) - sx;
        mosaic.height = Math.ceil(south) + Number(y1 < canvas.height) - sy;
        jobs.length = next = 0;
        for (let row = Math.floor(sy / tileSize); row < Math.ceil((sy + mosaic.height) / tileSize); row++) {
          for (let col = Math.floor(sx / tileSize); col < Math.ceil((sx + mosaic.width) / tileSize); col++) jobs.push([col, row]);
        }
        await Promise.all(Array.from({length: Math.min(4, jobs.length)}, paintTiles));
        signal.throwIfAborted();
        ctx.drawImage(mosaic, x - sx, y - sy, east - x, south - y, x0, y0, x1 - x0, y1 - y0);
      }
      if (painted) return {bounds, image:canvas, degraded, close};
      close();
      return {bounds};
    } catch (error) {
      close();
      throw error;
    } finally {
      mosaic.width = mosaic.height = 0;
    }
  }

  // Store only the compact lookup functions. Each subset owns its north and
  // west edges. The displayed image and probe use the same subset at a join.
  function sampler([left, top, right, bottom], columns, rows, samples, w, h) {
    return (x, y) => {
      if (!(x >= left && x < right && y >= top && y < bottom)) return "";
      const col = Math.floor(w * (x - left) / (right - left));
      const row = Math.floor(h * (y - top) / (bottom - top));
      const index = Math.floor(row * rows / h) * columns + Math.floor(col * columns / w);
      return samples[index]?.(left + (col + .5) * (right - left) / w, top + (row + .5) * (bottom - top) / h) ?? "";
    };
  }

  // One display texture can span several provider windows. Split axes only
  // when necessary, on shared edges, and never stretch the last tile to fit.
  // At the same sampling pitch a camera shift can miss a thin footprint
  // forever. Snap this local crop to the delivered sample edges on each
  // axis. Terrain, provider windows and measurement grids stay unchanged.
  function cachedWindow(dataset, view, bounds, pixels) {
    const grid = view?.cachedEdgeGrid;
    if (!grid || !(grid.spacing > 0)) return;
    const [left, top, right, bottom] = bounds;
    if (Math.max(right - left, bottom - top) > grid.spacing * pixels + 1e-8) return;
    function axis(lo, hi, width, count) {
      const start = Math.max(0, Math.floor(lo * count / width + 1e-8));
      const end = Math.min(count, Math.ceil(hi * count / width - 1e-8));
      return [start * width / count, end === count ? width : end * width / count, end - start];
    }
    const [x, east, columns] = axis(left, right, dataset.width, grid.columns);
    const [y, south, rows] = axis(top, bottom, dataset.height, grid.rows);
    if (Math.min(columns, rows) < 2 || Math.max(columns, rows) > readLimit) return;
    return {bounds:[x, y, east, south], columns, rows};
  }

  // A small window can lose all refinement when its shorter dimension
  // rounds down to whole pixels. If that would happen, pad the photo to
  // whole nominal samples inside the same study before choosing its edges.
  // Only use this for a live selection that fits a single native read.
  function photoWindow(dataset, view, bounds, pixels) {
    const pitch = view?.imagerySpacing;
    const threshold = view?.overviewImagerySpacing * .99;
    if (!dataset.live || !(pitch > 0 && pitch < threshold)) return bounds;
    const [left, top, right, bottom] = bounds;
    const span = Math.max(right - left, bottom - top);
    const count = Math.floor(span / pitch + 1e-8);
    const limit = Math.min(pixels, readLimit);
    if (span > limit * pitch) return bounds;
    const delivered = size => size / Math.floor(size * count / span + 1e-8);
    if (Math.max(delivered(right - left), delivered(bottom - top)) < threshold) return bounds;
    function axis(lo, hi, extent) {
      const start = Math.max(0, Math.floor(lo / pitch + 1e-8) * pitch);
      const end = Math.ceil(hi / pitch - 1e-8) * pitch;
      if (end <= extent) return [start, end];
      return [Math.max(0, extent - Math.ceil((extent - lo) / pitch - 1e-8) * pitch), extent];
    }
    const [x, east] = axis(left, right, dataset.width);
    const [y, south] = axis(top, bottom, dataset.height);
    return Math.max(east - x, south - y) <= limit * pitch ? [x, y, east, south] : bounds;
  }

  async function displayPhoto(dataset, {bounds, pixels, onProgress, cached}, view, parent) {
    const spacing = (view ?? dataset.detailSource).imagerySpacing;
    if (!(spacing > 0) || (view && (!view.url || !view.request))) return {bounds};
    if (cached) {
      if (!view?.cachedEdgeGrid) return {bounds};
      const {columns, rows} = cached;
      const crop = await view.request(bounds.slice(), Math.max(columns, rows), parent, {columns, rows});
      if (parent.aborted || selected(dataset) !== view || crop?.image?.width !== columns || crop.image.height !== rows) {
        crop?.close?.();
        return {bounds};
      }
      return {...crop, replaced:Array(4).fill(crop.replace === true)};
    }
    const [left, top, right, bottom] = bounds;
    const width = right - left, height = bottom - top;
    const pitch = Math.max(spacing, width / pixels, height / pixels);
    const columns = width / pitch > readLimit ? 2 : 1;
    const rows = height / pitch > readLimit ? 2 : 1;
    const tileWidth = width / columns, tileHeight = height / rows;
    const span = Math.max(tileWidth, tileHeight);
    const limit = Math.floor(span / pitch + 1e-8);
    if (limit < 2) return {bounds};
    const w = Math.floor(tileWidth * limit / span + 1e-8);
    const h = Math.floor(tileHeight * limit / span + 1e-8);
    if (Math.min(w, h) < 2) return {bounds};
    const xs = columns === 2 ? [left, left + width / 2, right] : [left, right];
    const ys = rows === 2 ? [top, top + height / 2, bottom] : [top, bottom];
    const provider = view ? null : await import("./live-terrain.mjs");
    const controller = new AbortController();
    const signal = AbortSignal.any([parent, controller.signal]);
    const count = columns * rows;
    const image = document.createElement("canvas");
    const samples = [], replacements = [], credits = [], contributors = [];
    let next = 0, painted = 0, degraded = false, ctx;
    let finest = Infinity, coarsest = 0;
    const check = () => {
      signal.throwIfAborted();
      if (selected(dataset) !== view) throw new DOMException("Imagery changed", "AbortError");
    };
    function paintedContributors() {
      // A scene can win several classes or tiles. Keep one entry per actual
      // day and ID in tile order, with fallback if any winning cell used it.
      const used = new Map();
      for (const c of contributors.flat()) {
        const key = c.id + "/" + c.date;
        const previous = used.get(key);
        if (!previous) used.set(key, {...c});
        else {
          if (c.fallback) previous.fallback = true;
          if (previous.delivered !== c.delivered) delete previous.delivered;
        }
      }
      return [...used.values()];
    }
    const snapshot = () => ({
      bounds, image, degraded: degraded || painted < count,
      // NW, NE, SW, SE. A single column or row owns both halves of that
      // axis. Freeze the flags with the probe lookup at each paint.
      replaced: [0, columns - 1, count - columns, count - 1].map(i => replacements[i] === true),
      credits: [...new Set(credits.flat())],
      contributors: paintedContributors(),
      sample: sampler(bounds, columns, rows, samples.slice(), image.width, image.height),
    });
    const close = () => { image.width = image.height = 0; };
    async function paint() {
      while (next < count) {
        check();
        const index = next++, col = index % columns, row = Math.floor(index / columns);
        const edges = [xs[col], ys[row], xs[col + 1], ys[row + 1]];
        let tile;
        try {
          tile = view ? await view.request(edges.slice(), limit, signal) :
            await provider.requestPropertyDetail(dataset,
              {bounds: edges.slice(), pixels: limit, display: true, imagery: true, elevation: false}, signal);
          check();
          const {width: actualWidth, height: actualHeight} = tile?.image ?? {};
          if (tile?.bounds?.length !== 4 || !edges.every((v, i) => tile.bounds[i] === v) ||
              !(actualWidth >= 2 && actualHeight >= 2 && actualWidth <= limit && actualHeight <= limit) ||
              Math.abs(actualWidth * tileHeight - actualHeight * tileWidth) > span * 1.001) continue;
          if (!ctx) {
            image.width = columns * w;
            image.height = rows * h;
            ctx = image.getContext("2d");
            ctx.imageSmoothingEnabled = false;
          }
          // A coarser source may own just one corner. Preserve its footprint
          // and mask, mark mixed detail and report its own sampling there.
          ctx.drawImage(tile.image, col * w, row * h, w, h);
          samples[index] = tile.sample;
          replacements[index] = tile.replace;
          if (Array.isArray(tile.contributors)) {
            contributors[index] = tile.contributors;
            // Equal output dimensions can hide different decoded TIFF
            // levels. Compare contributions before merging repeated IDs.
            for (const {delivered} of tile.contributors) if (delivered > 0) {
              finest = Math.min(finest, delivered);
              coarsest = Math.max(coarsest, delivered);
            }
            degraded ||= coarsest > finest * 1.001;
          }
          if (Array.isArray(tile.credits)) credits[index] = tile.credits.filter(c => typeof c === "string" && c);
          degraded ||= Boolean(tile.degraded) || w !== actualWidth || h !== actualHeight;
          if (++painted === 1 && count > 1) onProgress?.(snapshot());
        } catch (error) {
          check();
          // A missing neighbor is recoverable. Access changes invalidate the
          // complete preview. A stopped budget must not start another read.
          if (error?.reason === "denied" || error?.reason === "retired" || error?.name === "AbortError") {
            controller.abort(error);
            throw error;
          }
          if (error?.code === "raster-limit" || error?.code === "raster-grid" || error?.retryAt != null ||
              (error?.reason && error.reason !== "unavailable")) next = count;
        } finally {
          tile?.close?.();
        }
      }
    }
    try {
      await Promise.all(Array.from({length: Math.min(2, count)}, paint));
      check();
      if (painted) return {...snapshot(), close};
      close();
      return {bounds};
    } catch (error) {
      controller.abort(error);
      next = count;
      close();
      throw error;
    }
  }

  async function request(dataset, options, signal) {
    signal.throwIfAborted();
    const {bounds, pixels} = options;
    // Project and analysis callers keep the original provider, frame and cap.
    const display = options.display === true && options.imagery;
    if (display && options.elevation) return {bounds};
    const view = dataset && display ? selected(dataset) : undefined;
    if ((!dataset?.detailSource && !view) || !Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite)
      || !Number.isInteger(pixels) || pixels < 1 || pixels > (display ? displayLimit : readLimit)) return {bounds};
    const [left, top, right, bottom] = bounds;
    if (left < 0 || top < 0 || right > dataset.width || bottom > dataset.height || right <= left || bottom <= top) {
      throw new RangeError("Detail window is outside the registered terrain.");
    }
    if (!view && (dataset === home || (home && window.LandformLandscape?.surveyDataset?.(dataset) === home)))
      return options.imagery ? bundledPhoto(home, bounds, pixels, signal) : {bounds};
    if (display) return displayPhoto(dataset, options, view, signal);
    const provider = await import("./live-terrain.mjs");
    signal.throwIfAborted();
    return provider.requestPropertyDetail(dataset, options, signal);
  }

  // A replacement already includes every permitted fallback. Cut only its
  // footprint out of the overview so verified gaps show the terrain below.
  let nextClip = 0;
  function clipOverview(layer, dataset, {bounds, replaced}) {
    if (!replaced?.some(Boolean)) return;
    const overview = layer.querySelector("image:not([data-aerial-detail])");
    if (!overview) return;
    const [left, top, right, bottom] = bounds;
    const xs = [left, left + (right - left) / 2, right];
    const ys = [top, top + (bottom - top) / 2, bottom];
    const rect = (x, y, east, south) => `M${x} ${y}H${east}V${south}H${x}Z`;
    let d = rect(0, 0, dataset.width, dataset.height);
    replaced.forEach((replace, i) => {
      const x = i % 2, y = Math.floor(i / 2);
      if (replace) d += rect(xs[x], ys[y], xs[x + 1], ys[y + 1]);
    });
    const clip = document.createElementNS(layer.namespaceURI, "clipPath");
    clip.id = "aerial-overview-" + ++nextClip;
    const path = document.createElementNS(layer.namespaceURI, "path");
    path.setAttribute("clip-rule", "evenodd");
    path.setAttribute("d", d);
    clip.append(path);
    layer.append(clip);
    overview.setAttribute("clip-path", `url(#${clip.id})`);
    return () => {
      overview.removeAttribute("clip-path");
      clip.remove();
    };
  }

  // Keep the previous registered crop visible until a replacement is ready.
  function mapLayer(svg) {
    let owner, key = "", timer, active, installed, installedUrl, installedSample, selection;
    let paused, lastZoom, unclip;
    function cancel() {
      clearTimeout(timer);
      active?.abort();
      active = null;
    }
    function removeImage() {
      installed?.remove();
      unclip?.();
      unclip = null;
      delete svg.imageCredits;
      delete svg.imageContributors;
      if (installedUrl) URL.revokeObjectURL(installedUrl);
      installed = installedUrl = installedSample = null;
    }
    function removeDetail() {
      removeImage();
      if (svg.dataset.imagePitch) {
        delete svg.dataset.imagePitch;
        svg.dispatchEvent(new Event("aerialdetailchange"));
      }
    }
    function clear() {
      cancel();
      owner = selection = null;
      key = "";
      removeDetail();
    }
    function camera(zoom) {
      const box = svg.viewBox.baseVal;
      return [zoom, box.x + box.width / 2, box.y + box.height / 2];
    }
    function refresh(dataset) {
      // A local date change, resize or redraw is not a request to send a
      // window. Wait for the next change in zoom or center.
      paused = {dataset, camera: camera(lastZoom)};
      clear();
    }
    async function install(dataset, bounds, pixels, controller, cached) {
      let frame, revision = 0;
      const source = selection ?? dataset.detailSource;
      const current = () => !controller.signal.aborted && owner === dataset && selected(dataset) === selection;
      async function show(crop, pending = false) {
        if (!current()) return;
        const serial = ++revision;
        // Finishing without an image invalidates both the previous window
        // and any preview still encoding. Keep the key to avoid a redraw loop.
        if (!crop?.image) {
          if (!pending) removeDetail();
          return;
        }
        const {width, height} = crop.image;
        const blob = await new Promise(resolve => crop.image.toBlob(resolve, "image/png"));
        const layer = svg.querySelector('[data-layer="aerial"]');
        if (serial !== revision || !current()) return;
        if (!blob || !layer) {
          if (!pending) removeDetail();
          return;
        }
        const [x, y, east, south] = crop.bounds;
        const image = document.createElementNS("http://www.w3.org/2000/svg", "image");
        const url = URL.createObjectURL(blob);
        for (const [attribute, value] of Object.entries({x,y,width:east-x,height:south-y,
          preserveAspectRatio:"none", href:url, "data-aerial-detail":""})) image.setAttribute(attribute, value);
        image.setAttribute("aria-busy", String(pending));
        removeImage();
        installedUrl = url;
        installedSample = crop.sample;
        installed = image;
        unclip = clipOverview(layer, dataset, crop);
        // Keep a magnified masked sample distinct from its neighbors.
        if (unclip || dataset.live) image.setAttribute("image-rendering", "pixelated");
        layer.append(image);
        if (crop.credits?.length) svg.imageCredits = crop.credits;
        if (crop.contributors?.length) svg.imageContributors = crop.contributors;
        svg.dataset.imagePitch = crop.degraded ? "mixed" :
          String(Math.max((east - x) / width, (south - y) / height, source.imagerySpacing));
        svg.dispatchEvent(new Event("aerialdetailchange"));
      }
      try {
        if (!current()) return;
        frame = await request(dataset, {bounds, pixels, cached, imagery:true, elevation:false, display:true,
          onProgress: crop => { void show(crop, true).catch(() => {}); }}, controller.signal);
        await show(frame);
      } catch {
        if (active === controller) clear();
      } finally {
        frame?.close?.();
      }
    }
    function update(dataset, enabled, zoom) {
      const choice = dataset && selected(dataset);
      if (owner && owner !== dataset) clear();
      else if (owner && selection !== choice) refresh(dataset);
      lastZoom = zoom;
      if (paused) {
        const now = camera(zoom);
        if (paused.camera[0] == null) paused.camera = now;
        if (paused.dataset === dataset && now.every((v, i) => Math.abs(v - paused.camera[i]) <= Math.max(.001, Math.abs(v) * 1e-6))) return;
        paused = null;
      }
      const source = choice ?? dataset?.detailSource;
      if (!enabled || zoom < 1.35 || !source?.imagerySpacing || (choice && (!choice.url || !choice.request)) ||
          svg.closest("[hidden]")) {
        if (owner) clear();
        return;
      }
      const view = svg.viewBox.baseVal;
      // Allow antialiasing headroom at DPR 1, including a narrow phone.
      const ratio = Math.min(2, (window.devicePixelRatio || 1) * 1.5);
      const pitch = view.width / Math.max(1, svg.clientWidth * ratio);
      // Allow a little panning within the same downloaded window.
      // Coarse elevation cells must not impose a minimum photographic window.
      const spacing = dataset.live ? Math.min(dataset.spacing, source.imagerySpacing) : dataset.spacing;
      const unit = Math.max(spacing, Math.max(view.width, view.height) / mapDivisions);
      const padded = [
        Math.max(0, Math.floor(view.x / unit) * unit),
        Math.max(0, Math.floor(view.y / unit) * unit),
        Math.min(dataset.width, Math.ceil((view.x + view.width) / unit) * unit),
        Math.min(dataset.height, Math.ceil((view.y + view.height) / unit) * unit),
      ];
      const bounds = pitch <= source.imagerySpacing ? photoWindow(dataset, choice, padded, displayLimit) : padded;
      const span = Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]);
      const pixels = Math.min(displayLimit, Math.ceil(span / Math.max(source.imagerySpacing, pitch)));
      if (bounds[2] <= bounds[0] || bounds[3] <= bounds[1] || pixels < 1) { clear(); return; }
      // Match the 3D camera and the reviewed source. A tile can fit
      // entirely between overview centers even at a similar pitch.
      const refine = Math.max(source.imagerySpacing, span / pixels) < source.overviewImagerySpacing * 0.99;
      const cached = refine ? null : cachedWindow(dataset, choice, bounds, pixels);
      if (!refine && !cached) { clear(); return; }
      const windowKey = cached ? "local/" + cached.bounds.join(",") : bounds.join(",") + "/" + pixels;
      if (owner === dataset && key === windowKey && (!installed || installed.isConnected)) return;
      cancel();
      owner = dataset;
      selection = choice;
      key = windowKey;
      const controller = active = new AbortController();
      timer = setTimeout(() => install(dataset, cached?.bounds ?? bounds, pixels, controller, cached), 140);
    }
    window.addEventListener("pagehide", clear);
    function sample(x, y) {
      return installed?.isConnected && selected(owner) === selection ? installedSample?.(x, y) ?? "" : "";
    }
    function maxZoom(dataset, fitWidth, {width, height}, restoring) {
      const padded = fitWidth * Math.max(1, height / width) * (1 + 2 / mapDivisions);
      return zoomLimit(dataset, 12, Math.max(fitWidth / width, padded / displayLimit), restoring);
    }
    return {update, clear, refresh, sample, maxZoom};
  }
  return {request, mapLayer, zoomLimit, cachedWindow, photoWindow};
})();
