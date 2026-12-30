"use strict";

window.LandformGraphics = (() => {
  const terrain = window.LandformTerrain;
  const terrainBases = new WeakMap();
  const vectorViews = new WeakMap();
  let sampleBase;
  const round = value => Number(value.toFixed(1));
  const units = () => window.LandformFieldUnits;
  const feet = value => units().format(value,"ft",0);
  const signed = (value, suffix, precision = 1) => {
    if (suffix === " ft") { value *= units().factor("ft"); suffix = " " + units().symbol("ft"); }
    const adjusted = Math.abs(value) < .5 * 10 ** -precision ? 0 : value;
    return (adjusted < 0 ? "−" : adjusted > 0 ? "+" : "") + Math.abs(adjusted).toFixed(precision) + suffix;
  };

  function mountMap(svg, dataset) {
    vectorViews.delete(svg);
    const label = svg.id + "-gap";
    if (dataset && !terrainBases.has(dataset)) terrainBases.set(dataset, terrain.baseLayers(dataset));
    if (!dataset && !sampleBase) sampleBase = terrain.baseLayers();
    const base = dataset ? terrainBases.get(dataset) : sampleBase;
    svg.innerHTML = '<defs><pattern id="' + label + '" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><rect width="9" height="9" fill="#eee8cc" fill-opacity=".82"/><path d="M0 0V9" stroke="#b19762" stroke-width="2" opacity=".62"/></pattern></defs>'
      + base + '<g data-plan-marks></g><g data-map-marks></g><g class="map-profile-point" data-map-focus></g>';
    if (dataset?.live) {
      const aerial = svg.querySelector('[data-layer="aerial"] image');
      if (aerial) aerial.style.imageRendering = "pixelated";
    }
    svg.landformContourInterval = 10;
    svg.landformMetric = undefined;
  }

  function addAerial(svg, dataset, url = dataset.aerial, frame) {
    // A future print or remount needs the new base. Keep overlays, drawing
    // handles and the current viewBox intact on the already mounted map.
    terrainBases.delete(dataset);
    // Remove the previous element first. Changing its href in place can
    // leave a different acquisition visible while the new image decodes.
    svg.querySelector('[data-layer="aerial"]')?.remove();
    if (!url) return;
    const shade = svg.querySelector('[data-layer="hillshade"]');
    const layer = document.createElementNS(svg.namespaceURI, "g");
    layer.dataset.layer = "aerial";
    const image = document.createElementNS(svg.namespaceURI, "image");
    if (frame) {
      image.setAttribute("x", frame.left);
      image.setAttribute("y", frame.top);
    }
    // Keep a dated or masked preview out of the adjoining gap, even at
    // a fixed zoom where switching the day starts no new detail request.
    if (frame || dataset.live) image.style.imageRendering = "pixelated";
    image.setAttribute("width", frame?.width ?? dataset.width);
    image.setAttribute("height", frame?.height ?? dataset.height);
    image.setAttribute("preserveAspectRatio", "none");
    image.setAttribute("href", url);
    layer.append(image);
    shade.after(layer);
  }

  function mapLayers(svg, layers) {
    svg.classList.toggle("map-uses-aerial", Boolean(layers.aerial));
    svg.classList.toggle("map-no-base", !layers.aerial && !layers.hillshade);
    for (const node of svg.querySelectorAll("[data-layer]")) {
      const name = node.dataset.layer;
      const visible = name === "landmarks" ? layers.hillshade && !layers.aerial : layers[name];
      node.style.display = visible ? "" : "none";
    }
  }

  function outsideWindow(a, b, { left, top, right, bottom }) {
    return (a[0] < left && b[0] < left) || (a[0] > right && b[0] > right) ||
      (a[1] < top && b[1] < top) || (a[1] > bottom && b[1] > bottom);
  }

  // Keep original vertices, including both ends of a segment crossing the
  // window. A run ends only when the whole segment is beyond the same edge.
  function contourRuns(lines, view) {
    const runs = [];
    for (const line of lines) {
      let start = -1;
      for (let i = 1; i < line.length; i++) {
        if (outsideWindow(line[i - 1], line[i], view)) {
          if (start >= 0) runs.push(terrain.pathFrom(line.slice(start, i)));
          start = -1;
        } else if (start < 0) start = i - 1;
      }
      if (start >= 0) runs.push(terrain.pathFrom(line.slice(start)));
    }
    return runs.join(" ");
  }

  // A transect may have hundreds of height samples along one straight line.
  // Coalesce only an exactly horizontal or vertical SVG run with no reversal.
  // Keep both ends so the dashed stroke starts at its original point.
  function straightTransect({ layer, points }) {
    if (layer !== "transects" || points.length < 3) return "";
    const a = points[0], b = points.at(-1);
    const horizontal = Math.abs(a.x - b.x) > Math.abs(a.y - b.y);
    const axis = horizontal ? "x" : "y", cross = horizontal ? "y" : "x";
    const sign = Math.sign(b[axis] - a[axis]), fixed = a[cross].toFixed(1);
    if (!sign || points.some((p, i) => p[cross].toFixed(1) !== fixed ||
        (i && (p[axis] - points[i - 1][axis]) * sign < 0))) return "";
    return 'path("' + terrain.pathFrom([[a.x, a.y], [b.x, b.y]]) + '")';
  }

  function displayPath(path, d) {
    if (d) path.style.d = d;
    else if (path.style.d) {
      path.style.removeProperty("d");
      if (!path.style.length) path.removeAttribute("style");
    }
  }

  function viewportPaths(svg) {
    const state = vectorViews.get(svg);
    if (!state) return;
    const { x, y, width, height } = svg.viewBox.baseVal;
    const last = state.view;
    const detail = width > 0 && height > 0 && width * height < state.limit;
    if (!detail && last === null) return;
    // Reuse short pans. Leave a margin for line joins, hit strokes and SVG rounding.
    if (detail && last && width === last.width && height === last.height &&
        Math.abs(x - last.x) < width / 16 && Math.abs(y - last.y) < height / 16) return last;
    const dx = width / 8 + .1, dy = height / 8 + .1;
    const left = x - dx, top = y - dy, right = x + width + dx, bottom = y + height + dy;
    state.view = detail ? { x, y, width, height, left, top, right, bottom } : null;
    state.paths.forEach((path, i) => {
      if (!detail) return displayPath(path, "");
      const d = contourRuns(state.lines[i].lines, state.view);
      displayPath(path, d ? 'path("' + d + '")' : "none");
    });
    for (const plan of state.plans) {
      const { points, stroke, hit } = plan;
      const outside = detail && (points.every(p => p.x < left) || points.every(p => p.x > right) ||
        points.every(p => p.y < top) || points.every(p => p.y > bottom));
      const d = !detail ? "" : outside ? "none" : plan.straight;
      if (plan.applied === d) continue;
      displayPath(stroke, d);
      displayPath(hit, d);
      plan.applied = d;
    }
    return state.view;
  }

  function mapContours(svg, dataset, interval) {
    if (svg.landformContourInterval === interval && svg.landformMetric === units().isMetric()) return;
    const { lines, paths, labels } = terrain.contourData(dataset, interval);
    const layer = svg.querySelector('[data-layer="contours"]');
    layer.innerHTML = paths + labels;
    // The project preview reads full d attributes. Only the live map's CSS
    // geometry changes. Keep full paths on print and engines without CSS d.
    if (svg.id === "map" && window.CSS?.supports("d", 'path("M0 0")')) {
      const limit = (dataset?.width ?? terrain.width) * (dataset?.height ?? terrain.height) / 4;
      const plans = vectorViews.get(svg)?.plans ?? [];
      vectorViews.set(svg, { lines, paths: layer.querySelectorAll(".map-contour"), limit, plans });
      viewportPaths(svg);
    }
    for (const label of svg.querySelectorAll("[data-elevation-ft]")) label.textContent = units().digits(Number(label.dataset.elevationFt),"ft",1);
    svg.landformMetric = units().isMetric();
    svg.landformContourInterval = interval;
  }

  function planMarks(svg, overlays, layers, selected, multiplier, interactive = true) {
    const marks = svg.querySelector("[data-plan-marks]");
    const visible = overlays.filter(line => layers[line.layer]);
    const paths = visible.filter(line => !line.marker);
    if (selected) paths.sort((a, b) => Number(a.id === selected) - Number(b.id === selected));
    const geometry = paths.map(line => {
      const d = terrain.pathFrom(line.points.map(point => [point.x, point.y]));
      const type = " map-plan-" + line.layer + (selected === line.id ? " selected" : "");
      const interaction = interactive ? ' data-plan-line="' + line.id + '"' : "";
      return '<path class="map-plan-line' + type + '" d="' + d + '"/>' +
        (interactive ? '<path class="map-plan-hit" d="' + d + '"' + interaction + '/>' : "");
    }).join("");
    const pins = visible.filter(line => line.marker).map(line => {
      const { x, y } = line.points[0];
      const interaction = interactive ? ' data-plan-line="' + line.id + '"' : "";
      const radius = Math.min(38, multiplier * 6);
      return '<g class="map-keypoint"' + interaction + '><circle cx="' + x + '" cy="' + y + '" r="' + radius
        + '"/><text x="' + (x + 10 * multiplier) + '" y="' + (y - 10 * multiplier) + '">' + line.label + '</text></g>';
    }).join("");
    marks.innerHTML = geometry + pins;
    const state = vectorViews.get(svg);
    if (interactive && state) {
      state.plans = Array.from(marks.querySelectorAll(".map-plan-line"), (stroke, i) => ({
        stroke, hit: stroke.nextElementSibling, points: paths[i].points,
        straight: straightTransect(paths[i]), applied: ""
      }));
      state.view = undefined;
    }
  }

  function mapContents(svg, state, print = false) {
    const view = !print && viewportPaths(svg);
    const { boundary, draft, draftPoints, trace, reference, grade, cursor, showGap, setup, dataset } = state;
    const g = svg.querySelector("[data-map-marks]");
    const gap = terrain.gap;
    const mapWidth = dataset?.width ?? terrain.width;
    const mapHeight = dataset?.height ?? terrain.height;
    const mult = state.magnification ?? (print ? mapWidth / terrain.width : 1);
    const points = trace?.points ?? [];
    const tracePath = points.length > 1 ? terrain.pathFrom(points.map(point => [point.x, point.y])) : "";
    const refPath = terrain.pathFrom(reference?.points.map(point => [point.x, point.y]) ?? []);
    const first = trace?.start ?? points[0];
    const drawing = cursor && !print;
    const coverage = dataset?.coverage ?? terrain.pilotBoundary;
    const pilot = setup ? '<polygon class="map-pilot" points="' + terrain.coordList(coverage) + '"/><text x="' + (coverage[0][0] + 21 * mult) + '" y="' + (coverage[0][1] + 25 * mult) + '" class="map-small-label event-map-label">' + (dataset ? "Imported elevation extent" : "Pilot coverage limit") + '</text>' : "";
    const gapShape = showGap && !dataset ? '<ellipse cx="' + gap.x + '" cy="' + gap.y + '" rx="' + gap.rx + '" ry="' + gap.ry + '" fill="url(#' + svg.id + '-gap)" stroke="#a18d5d" stroke-dasharray="5 4" stroke-width="1.2" vector-effect="non-scaling-stroke"/><text class="map-small-label event-map-label" text-anchor="middle" x="' + gap.x + '" y="' + (gap.y + 56) + '">Data gap</text>' : "";
    const labelCorner = dataset ? boundary?.[0] : boundary?.[1];
    // The fill can cover the view even when every dashed edge is offscreen.
    // Include the closing edge and keep the complete polygon for project previews.
    const skipStroke = view && boundary?.every((b, i) => outsideWindow(boundary.at(i - 1), b, view));
    const area = labelCorner ? '<polygon class="map-boundary"' + (skipStroke ? ' style="stroke:none"' : '') + ' points="' + terrain.coordList(boundary) + '"/><text x="' + round(labelCorner[0] + 16 * mult) + '" y="' + round(labelCorner[1] + 27 * mult) + '" class="map-caption">Study area</text>' : "";
    const address = boundary && dataset?.address
      ? '<circle class="map-address-point" cx="' + dataset.address[0] + '" cy="' + dataset.address[1] + '" r="' + 5 * mult + '"/><text class="map-small-label map-address-label" x="' + (dataset.address[0] + 12 * mult) + '" y="' + (dataset.address[1] - 9 * mult) + '">3805 Transou Rd</text>'
      : "";
    const edited = draft?.length ? '<polygon class="map-draft" points="' + terrain.coordList(draft) + '"/><text class="map-small-label map-start-label" x="' + (draft[0][0] + 9) + '" y="' + (draft[0][1] + 24) + '">New study area</text>' : "";
    const drawingPoints = draftPoints.length ? '<polyline class="map-draft" points="' + terrain.coordList(draftPoints) + '" style="fill:none"/>' + draftPoints.map(([x, y], index) => '<circle class="map-pin" cx="' + x + '" cy="' + y + '" r="' + (4 * mult) + '"/><text class="map-small-label map-start-label" x="' + (x + 9 * mult) + '" y="' + (y - 6 * mult) + '">' + (index + 1) + '</text>').join("") : "";
    const neutral = grade !== 0 && refPath ? '<path class="map-level-under" d="' + refPath + '"/><path class="map-level" d="' + refPath + '"/>' : "";
    const candidate = tracePath ? '<path class="map-candidate-under" d="' + tracePath + '"/><path class="map-candidate" d="' + tracePath + '"/>' : "";
    const start = first ? '<circle class="map-pin start" cx="' + first.x + '" cy="' + first.y + '" r="7"/><text class="map-small-label map-start-label" x="' + (first.x + 12 * mult) + '" y="' + (first.y - 10 * mult) + '">Start</text>' : "";
    const anchorIndex = trace?.startIndex ?? 0;
    const legs = anchorIndex > 0 ? [points.slice(0, anchorIndex + 1).reverse(), points.slice(anchorIndex)] : [points];
    const arrow = grade ? legs.map(leg => {
      if (leg.length < 5) return "";
      const at = Math.min(leg.length - 2, Math.floor(leg.length * .68));
      const a = leg[at];
      const b = leg[at + (grade < 0 ? 1 : -1)];
      const angle = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
      return '<g transform="translate(' + round(a.x) + ' ' + round(a.y) + ') rotate(' + round(angle) + ') scale(' + mult + ')"><path class="map-arrow" d="M12 0 -8 -7 -5 0 -8 7Z"/></g>';
    }).join("") : "";
    const target = trace?.target;
    const targetLabel = target?.kind === "ridge" ? "Estimated ridge" : target?.kind === "valley" ? "Estimated valley" : "Destination";
    const targetMark = target ? '<g transform="translate(' + round(target.x) + ' ' + round(target.y) + ') scale(' + mult
      + ')"><path class="map-trace-target" d="M0-7 7 0 0 7-7 0Z"/><circle class="map-trace-target-center" r="2"/></g>'
      + '<text class="map-small-label trace-target-label" x="' + round(target.x + 12 * mult)
      + '" y="' + round(target.y + 18 * mult) + '">' + targetLabel + '</text>' : "";
    const events = (trace?.events ?? []).map((event, index, list) => {
      const { x, y } = event.point;
      const eventIndex = index + 1;
      const marker = event.type === "stop" ? '<rect class="map-event-stop" x="-6" y="-6" width="12" height="12" rx="2"/><path d="M-2.6-2.6 2.6 2.6 M2.6-2.6-2.6 2.6" stroke="#795210" stroke-width="1.4" fill="none"/>' : '<path class="map-event" d="M0 -7 7 0 0 7 -7 0Z"/>';
      const text = event.type === "stop" ? "Trace stop" : "Field check";
      const closeNeighbor = list.some(other => other !== event && Math.hypot(other.point.x - x, other.point.y - y) < 65 * mult);
      const labelY = y + (closeNeighbor && eventIndex % 2 ? 25 : -13) * mult;
      return '<g transform="translate(' + round(x) + ' ' + round(y) + ') scale(' + mult + ')">' + marker + '</g><text class="map-small-label event-map-label" text-anchor="middle" x="' + round(x) + '" y="' + round(labelY) + '">' + text + '</text>';
    }).join("");
    const crosshair = drawing ? '<circle class="map-cursor" cx="' + cursor.x + '" cy="' + cursor.y + '" r="' + 12 * mult + '"/>' : "";
    const scaleFeet = state.printScale ?? (dataset ? 500 : 200);
    const scaleUnits = scaleFeet / mult;
    const printBounds = state.printBounds ?? { left: 0, right: mapWidth, top: 0, bottom: mapHeight };
    const printMarks = print ? '<g transform="translate(' + (printBounds.right - 45 * mult) + ' ' + (printBounds.top + 45 * mult) + ') scale(' + mult + ')"><text class="sheet-north" text-anchor="middle" y="-8" font-size="22">N</text><path d="M0 0 12 29 0 23 -12 29Z" fill="#fff" stroke="#223832" stroke-width="2"/><path d="M0 0v23l-12 6Z" fill="#223832"/></g><g transform="translate(' + (printBounds.left + 36 * mult) + ' ' + (printBounds.bottom - 26 * mult) + ') scale(' + mult + ')"><rect x="-7" y="-24" width="' + (scaleUnits + 18) + '" height="33" rx="4" fill="#f7faf3"/><path d="M0 -4v8h' + scaleUnits + 'v-8M' + (scaleUnits / 2) + ' 0v4" stroke="#223832" stroke-width="3" fill="none"/><text class="sheet-north" font-size="13" x="0" y="-8">0</text><text class="sheet-north" font-size="13" x="' + scaleUnits + '" y="-8" text-anchor="end">' + feet(scaleFeet) + '</text></g>' : "";
    g.innerHTML = pilot + gapShape + area + edited + drawingPoints + address + neutral + candidate + arrow + start + targetMark + events + crosshair + printMarks;
  }

  function mapFocus(svg, point) {
    const group = svg.querySelector("[data-map-focus]");
    if (!point) {
      group.innerHTML = "";
      return;
    }
    const scale = Number(svg.dataset.labelMult) || 1;
    group.innerHTML = '<g transform="translate(' + round(point.x) + ' ' + round(point.y) + ')"><circle r="' + (10 * scale) + '"/><circle r="' + (3 * scale) + '"/></g>';
  }

  function plot(svg, trace, isMobile = false) {
    if (!trace) {
      svg.innerHTML = "";
      return;
    }
    const width = isMobile ? 430 : 760;
    const height = 170;
    const left = 53;
    const right = width - 23;
    const top = 25;
    const bottom = 131;
    const scenario = trace.kind === "graded";
    const elevations = trace.points.flatMap(point => scenario ? [point.z, point.targetZ] : [point.z]);
    const minZ = Math.min(...elevations);
    const maxZ = Math.max(...elevations);
    const interval = maxZ - minZ > 8 ? 5 : 1;
    let low = Math.floor((minZ - interval * .25) / interval) * interval;
    let high = Math.ceil((maxZ + interval * .25) / interval) * interval;
    if (high - low < 4 * interval) {
      low -= interval;
      high += interval;
    }
    const x = distance => left + (right - left) * distance / Math.max(1, trace.distance);
    const y = elevation => bottom - (bottom - top) * (elevation - low) / (high - low);
    const grids = [];
    for (let z = low; z <= high; z += interval) {
      grids.push('<path class="chart-grid" d="M' + left + ' ' + round(y(z)) + 'H' + right + '"/><text class="chart-label" x="' + (left - 9) + '" y="' + round(y(z) + 4) + '" text-anchor="end">' + units().digits(z,"ft",1) + '</text>');
    }
    const tickCount = isMobile ? 4 : 5;
    const ticks = Array.from({ length: tickCount }, (_, index) => trace.distance * index / (tickCount - 1));
    const labels = ticks.map(distance => '<path class="chart-axis" d="M' + round(x(distance)) + ' ' + bottom + 'v5"/><text class="chart-label" x="' + round(x(distance)) + '" y="155" text-anchor="middle">' + units().digits(distance,"ft",0) + '</text>').join("");
    const line = terrain.pathFrom(trace.points.map(point => [x(point.distance), y(point.z)]));
    const target = scenario ? terrain.pathFrom(trace.points.map(point => [x(point.distance), y(point.targetZ)])) : "";
    const endX = x(trace.points.at(-1).distance);
    const events = (trace.events ?? []).map(event => {
      const px = x(event.point.distance);
      const py = y(event.point.z);
      return '<path class="chart-marker" d="M' + round(px) + ' ' + round(py - 5) + 'l5 5 -5 5 -5-5Z"><title>' + event.label + ' at ' + feet(event.point.distance) + '</title></path>';
    }).join("");
    const startX = scenario || trace.startIndex > 0 ? round(x(trace.start.distance)) : null;
    const anchor = startX === null ? "" : '<path class="chart-anchor" d="M' + startX + ' ' + top + 'V' + bottom + '"/>'
      + '<text class="chart-label" x="' + terrain.clamp(startX, 124, right - 30) + '" y="14" text-anchor="middle">' + (scenario ? "Candidate" : "Start") + '</text>';
    const comparison = scenario ? '<path class="chart-target" d="' + target + '"/>'
      + '<path class="chart-line" d="M' + left + ' 165h18"/><text class="chart-label" x="' + (left + 23) + '" y="169">Ground</text>'
      + '<path class="chart-target" d="M' + (left + 82) + ' 165h18"/><text class="chart-label" x="' + (left + 105) + '" y="169">Target grade</text>' : "";
    const area = line && trace.distance ? '<path class="chart-fill" d="' + line + ' L' + endX + ' ' + bottom + ' H' + left + 'Z"/>' : "";
    svg.setAttribute("viewBox", "0 0 " + width + " " + height);
    svg.setAttribute("aria-label", "Estimated ground elevation profile. Length " + feet(trace.distance) +
      (scenario ? ". Sampled ground compared with the target grade from the candidate" :
        startX === null ? ", elevation change " + signed(trace.change, " ft") : ". The fixed start is marked between the two legs") + ".");
    svg.innerHTML = '<text class="chart-label" x="4" y="14">Elevation (' + units().symbol("ft") + ')</text>' + grids.join("") + area + '<path class="chart-axis" d="M' + left + ' ' + top + 'V' + bottom + 'H' + right + '"/>'
      + labels + anchor + '<text class="chart-label" x="' + right + '" y="169" text-anchor="end">Distance (' + units().symbol("ft") + ')</text>'
      + '<path class="chart-line" d="' + line + '"/>' + comparison + events + '<g data-profile-focus></g>';
    svg.landformPlot = { x, y, left, right, top, bottom };
  }

  function profileFocus(svg, point) {
    const marker = svg.querySelector("[data-profile-focus]");
    if (!marker || !svg.landformPlot) return;
    if (!point) {
      marker.innerHTML = "";
      return;
    }
    const { x, y, top, bottom } = svg.landformPlot;
    marker.innerHTML = '<path class="chart-cursor" d="M' + round(x(point.distance)) + ' ' + top + 'V' + bottom + '"/><circle class="chart-dot" cx="' + round(x(point.distance)) + '" cy="' + round(y(point.z)) + '" r="4"/>';
  }

  function keylineIllustration(svg) {
    const passes = Array.from({ length: 5 }, (_, index) => {
      const offset = index * 16;
      return '<path d="M85 ' + (123 + offset) + ' C167 ' + (108 + offset) + ' 244 ' + (91 + offset) + ' 299 ' + (126 + offset) + ' S409 ' + (163 + offset) + ' 521 ' + (133 + offset) + '" fill="none" stroke="#5a7957" stroke-width="2" opacity=".8"/>';
    }).join("");
    svg.innerHTML = '<rect width="600" height="305" fill="#e1ead5"/><g fill="none" stroke="#91a184" stroke-width="1.1">'
      + '<path d="M0 57Q140 30 230 63T344 66 600 38"/><path d="M0 77Q149 42 233 78T353 78 600 57"/><path d="M0 97Q147 59 233 94T363 99 600 78"/><path d="M0 214Q175 173 264 200T391 225 600 184"/><path d="M0 234Q140 208 239 222T375 245 600 217"/><path d="M0 260Q140 235 239 251T375 269 600 245"/></g>'
      + '<path d="M269 0Q251 85 289 126T305 305" stroke="#729da5" stroke-width="4" fill="none" opacity=".6"/>'
      + passes + '<path d="M85 155 C167 140 244 123 299 158 S409 195 521 165" fill="none" stroke="#095ac6" stroke-width="3" stroke-dasharray="8 5"/>'
      + '<g stroke="#314f43" fill="none" stroke-width="1.4"><path d="M166 74h55l47 23"/><path d="M113 239h51l58-99"/><path d="M463 254v-24l-18-22"/></g>'
      + '<g fill="#223832" font-family="system-ui, sans-serif" font-size="16" font-weight="700" paint-order="stroke" stroke="#e1ead5" stroke-width="3"><text x="112" y="79">Valley</text><text x="39" y="244">Reference line</text><text x="362" y="275">Example cultivation pattern</text></g>';
  }

  return { feet, signed, mountMap, addAerial, mapLayers, mapContours, planMarks, mapContents, mapFocus, plot, profileFocus, keylineIllustration };
})();
