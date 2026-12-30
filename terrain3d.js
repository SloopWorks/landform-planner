"use strict";

window.LandformTerrain3D = (() => {
  const terrain = window.LandformTerrain;
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const radians = degrees => degrees * Math.PI / 180;
  const windowDiameterFactor = 2.4; // diameter plus 20% for panning
  const defaultView = { azimuth: radians(-32), elevation: radians(36), zoom: 1, panX: 0, panY: 0 };
  const colors = {
    contours: "#4f6950",
    parcels: "#7f6a52",
    boundary: "#33583d",
    transects: "#4c6f8a",
    keylines: "#085da9",
    cultivation: "#4b7045",
    drainage: "#217b91",
    keypoints: "#be751f",
    selection: "#fdfbf1"
  };

  const terrainVertex = `
    attribute vec3 aPosition;
    attribute vec3 aNormal;
    attribute vec2 aUV;
    attribute float aWall;
    attribute float aGround;
    uniform mat4 uCamera;
    uniform mediump float uExaggeration;
    uniform vec2 uShadeScale;
    uniform vec4 uAerialFrame;
    varying vec2 vAerialUV;
    varying vec2 vShadeUV;
    varying vec3 vNormal;
    varying vec2 vUV;
    varying float vHeight;
    varying float vWall;
    varying highp float vGround;

    void main() {
      vec3 position = vec3(aPosition.x, aPosition.y * uExaggeration, aPosition.z);
      gl_Position = uCamera * vec4(position, 1.0);
      vNormal = vec3(aNormal.x * uExaggeration, aNormal.y, aNormal.z * uExaggeration);
      vHeight = aPosition.y;
      vUV = aUV;
      vAerialUV = (aUV - uAerialFrame.xy) / uAerialFrame.zw;
      vShadeUV = aPosition.xz * uShadeScale + 0.5;
      vWall = aWall;
      vGround = aGround;
    }
  `;

  const terrainFragment = `
    precision highp float;
    uniform sampler2D uAerial;
    uniform sampler2D uDetail;
    uniform vec4 uDetailFrame;
    uniform vec4 uDetailReplaced;
    uniform bool uUseDetail;
    uniform float uContourInterval;
    uniform bool uDetailContours;
    uniform sampler2D uReview;
    uniform highp vec4 uReviewFrame;
    uniform bool uUseReview;
    uniform sampler2D uFieldSurface;
    uniform bool uHasFieldSurface;
    uniform bool uUseAerial;
    uniform bool uUseSlope;
    uniform bool uHillshade;
    uniform bool uXray;
    uniform sampler2D uShade;
    uniform bool uCanopy;
    uniform bool uCloud;
    varying vec2 vAerialUV;
    varying vec2 vShadeUV;
    uniform float uRelief;
    uniform float uCutLevel;
    uniform mediump float uExaggeration;
    varying vec3 vNormal;
    varying vec2 vUV;
    varying float vHeight;
    varying float vWall;
    varying highp float vGround;

    void main() {
      if (vHeight > uCutLevel) discard;
      vec3 normal = normalize(vNormal);
      float raised = clamp(vHeight / uRelief, 0.0, 1.0);
      vec3 surface = mix(vec3(0.66, 0.75, 0.60), vec3(0.90, 0.88, 0.75), raised);
      float sunlight = max(0.0, dot(normal, vec3(-0.52, 0.76, -0.36)));
      float light = 0.79 + 0.25 * sunlight;
      if (!uHillshade) {
        surface = vec3(0.87, 0.89, 0.86);
        light = 1.0;
      }
      if (vWall < 0.5 && (uUseAerial || uUseDetail)) {
        vec2 uv = uUseDetail ? (vUV - uDetailFrame.xy) / uDetailFrame.zw : vec2(-1.0);
        bool inside = all(greaterThanEqual(uv, vec2(0.0))) && all(lessThan(uv, vec2(1.0)));
        // Only a completed replacement can mask out the overview. Row
        // zero is north, as in the map and the detail sampler.
        vec2 row = uv.y < 0.5 ? uDetailReplaced.xy : uDetailReplaced.zw;
        bool replaced = inside && (uv.x < 0.5 ? row.x : row.y) > 0.5;
        // A cropped analysis has no support beyond its outer pixel edges.
        if (uUseAerial && !replaced && all(greaterThanEqual(vAerialUV, vec2(0.0))) &&
            all(lessThan(vAerialUV, vec2(1.0)))) {
          vec4 texel = texture2D(uAerial, vAerialUV);
          surface = mix(surface, texel.rgb, texel.a);
          light = mix(light, 0.89 + 0.14 * sunlight, texel.a);
        }
        if (inside) {
          vec4 detail = texture2D(uDetail, uv);
          surface = mix(surface, detail.rgb, detail.a);
          light = mix(light, 0.89 + 0.14 * sunlight, detail.a);
        }
      }
      if (uUseReview && vWall < 0.5) {
        highp vec2 uv = (vUV - uReviewFrame.xy) / uReviewFrame.zw;
        if (all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)))) {
          vec4 review = texture2D(uReview, uv);
          surface = mix(surface, review.rgb, review.a);
        }
      }
      if (uCanopy && !uXray && vWall < 0.5)
        light *= 1.0 - .46 * texture2D(uShade, vShadeUV).r;
      if (uHasFieldSurface && vWall < 0.5) {
        vec4 overlay = texture2D(uFieldSurface, vUV);
        surface = mix(surface * light, overlay.rgb, overlay.a);
        light = 1.0;
      }
      // Interpolated negative flags exclude faces with missing derivative support.
      if (uUseSlope && vWall == 0.0) {
        float grade = length(vNormal.xz) / max(0.001, vNormal.y * uExaggeration);
        ${terrain.slopeBands.slice().reverse().map(({min, mesh: [r,g,b,a]}) =>
          `if (grade >= ${min / 100}) surface = mix(surface, vec3(${r}, ${g}, ${b}), ${a});`
        ).join(" else ")}
      }
      #ifdef DETAIL_CONTOURS
      if (uDetailContours && vWall < 0.5) {
        float level = vGround / uContourInterval;
        float lineWidth = max(0.00001, fwidth(level));
        float major = step(abs(mod(floor(level + 0.5) + 2.5, 5.0) - 2.5), 0.01);
        float coverage = 1.0 - smoothstep(0.1, 0.95 + major * 0.4, abs(fract(level + 0.5) - 0.5) / lineWidth);
        // Suppress subpixel contours instead of letting steep, distant faces shimmer.
        coverage *= 1.0 - smoothstep(0.35, 0.85, lineWidth);
        vec3 ink = (uUseAerial || uUseDetail) ? vec3(.98,.96,.84) : vec3(.31,.41,.31);
        surface = mix(surface, ink, coverage * (0.47 + major * 0.24));
      }
      #endif
      if (vWall > 0.5) {
        float edge = smoothstep(-0.024, 0.01, vHeight);
        surface = mix(vec3(0.53, 0.49, 0.40), vec3(0.70, 0.66, 0.54), edge);
      }
      vec3 lit = surface * light;
      if (uCloud && !uXray && vWall < 0.5)
        lit = mix(vec3(.06,.15,.17),lit,.22);
      gl_FragColor = vec4(uXray ? mix(lit,vec3(.85,.92,.92),.56) : lit, 1.0);
    }
  `;

  const lineVertex = `
    attribute vec3 aStart;
    attribute vec3 aEnd;
    attribute vec4 aStroke;
    attribute vec4 aColor;
    uniform mat4 uCamera;
    uniform vec2 uViewport;
    uniform mediump float uExaggeration;
    uniform float uDensity;
    varying vec4 vColor;
    varying float vDistance;
    varying float vDash;

    vec4 project(vec3 point) {
      return uCamera * vec4(point.x, point.y * uExaggeration, point.z, 1.0);
    }

    void main() {
      vec4 a = project(aStart);
      vec4 b = project(aEnd);
      vec2 screenLine = (b.xy / b.w - a.xy / a.w) * uViewport;
      vec2 tangent = screenLine / max(0.0001, length(screenLine));
      vec2 normal = vec2(-tangent.y, tangent.x);
      vec2 offset = normal * aStroke.y + tangent * (aStroke.x - 0.5) * 0.48;
      vec4 tip = mix(a, b, aStroke.x);
      tip.xy += offset * aStroke.z * uDensity / uViewport * tip.w;
      gl_Position = tip;
      gl_PointSize = aStroke.z * uDensity;
      vDistance = abs(aStroke.w);
      vDash = step(aStroke.w, -0.01);
      vColor = aColor;
    }
  `;

  const lineFragment = `
    precision mediump float;
    uniform bool uMarkers;
    varying vec4 vColor;
    varying float vDistance;
    varying float vDash;

    void main() {
      if (uMarkers) {
        float radius = length(gl_PointCoord - vec2(0.5));
        if (radius > 0.49) discard;
        gl_FragColor = radius > 0.34 ? vec4(0.99, 0.98, 0.91, 1.0) : vColor;
      } else {
        if (vDash > 0.5 && fract(vDistance) > 0.62) discard;
        gl_FragColor = vColor;
      }
    }
  `;

  const difference = (a, b) => a.map((value, index) => value - b[index]);
  const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);
  const cross = ([a, b, c], [d, e, f]) => [b * f - c * e, c * d - a * f, a * e - b * d];
  const unit = vector => {
    const size = Math.hypot(...vector);
    return vector.map(value => value / size);
  };

  function cameraMatrix(eye, target, halfWidth, halfHeight, distance, rear = 3) {
    const back = unit(difference(eye, target));
    const right = unit(cross([0, 1, 0], back));
    const up = cross(back, right);
    const depth = -2 / (distance + rear);
    return Float32Array.of(
      right[0] / halfWidth, up[0] / halfHeight, back[0] * depth, 0,
      right[1] / halfWidth, up[1] / halfHeight, back[1] * depth, 0,
      right[2] / halfWidth, up[2] / halfHeight, back[2] * depth, 0,
      -dot(right, eye) / halfWidth, -dot(up, eye) / halfHeight, -dot(back, eye) * depth - 1, 1
    );
  }

  function viewBounds(dataset, boundary) {
    const maxX = dataset?.width ?? terrain.width;
    const maxY = dataset?.height ?? terrain.height;
    if (!boundary?.length) return [0, 0, maxX, maxY];
    const xs = boundary.map(point => point[0]);
    const ys = boundary.map(point => point[1]);
    const lowX = Math.min(...xs);
    const highX = Math.max(...xs);
    const lowY = Math.min(...ys);
    const highY = Math.max(...ys);
    const pad = Math.max(25, .12 * Math.max(highX - lowX, highY - lowY));
    return [Math.max(0, lowX - pad), Math.max(0, lowY - pad), Math.min(maxX, highX + pad), Math.min(maxY, highY + pad)];
  }

  function cellAt(axis, value) {
    let lo = 0,
      hi = axis.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >>> 1;
      if (axis[mid] <= value) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  function meshAxis(min, max, coarse, start, end, fine, origin) {
    const coordinates = [min];
    function extend(to, spacing) {
      const from = coordinates.at(-1);
      const count = Math.ceil((to - from) / spacing);
      for (let i = 1; i <= count; i++) coordinates.push(i === count ? to : from + ((to - from) * i) / count);
    }
    if (start != null) {
      extend(start, coarse);
      // Keep grid centers fixed in source coordinates as the camera moves.
      const first = Math.floor((start - origin) / fine) + 1;
      for (let i = first; origin + i * fine < end - fine * 1e-7; i++) {
        const value = origin + i * fine;
        if (value > start + fine * 1e-7) coordinates.push(value);
      }
      if (coordinates.at(-1) < end) coordinates.push(end);
    }
    extend(max, coarse);
    return coordinates;
  }

  function detailGround(record, x, y) {
    const { bounds, elevation } = record;
    const { columns, rows, values } = elevation;
    const index = (coordinate, origin, span, cells) => {
      const raw = clamp(((coordinate - origin) * cells) / span - 0.5, 0, cells - 1);
      const rounded = Math.round(raw);
      return Math.abs(raw - rounded) < 1e-8 ? rounded : raw;
    };
    const gx = index(x, bounds[0], bounds[2] - bounds[0], columns);
    const gy = index(y, bounds[1], bounds[3] - bounds[1], rows);
    const c = Math.floor(gx),
      r = Math.floor(gy);
    const dx = gx - c,
      dy = gy - r;
    const i = r * columns + c,
      j = Math.min(r + 1, rows - 1) * columns + c;
    const upper = dx ? values[i] + dx * (values[i + 1] - values[i]) : values[i];
    if (!dy) return upper;
    const lower = dx ? values[j] + dx * (values[j + 1] - values[j]) : values[j];
    return upper + (lower - upper) * dy;
  }

  function contains([left, top, right, bottom], x, y) {
    return x >= left && x <= right && y >= top && y <= bottom;
  }

  function makeMesh(dataset, bounds, gap, surfaceElevation, windowBounds = null, record = null, frame = null, intervals = 176) {
    const [left, top, right, bottom] = bounds;
    const width = right - left,
      height = bottom - top;
    const span = Math.max(width, height);
    const centerX = left + width / 2,
      centerY = top + height / 2;
    const nativeSpacing = dataset?.spacing ?? terrain.grid;
    const stored = record?.elevation;
    const crop = record?.bounds;
    const sourceX = stored ? (crop[2] - crop[0]) / stored.columns : nativeSpacing;
    const sourceY = stored ? (crop[3] - crop[1]) / stored.rows : nativeSpacing;
    const sourceSpacing = Math.max(sourceX, sourceY);
    const coarse = Math.max(nativeSpacing, span / (windowBounds ? 64 : 176));
    const limit = windowBounds ? Math.max(windowBounds[2] - windowBounds[0], windowBounds[3] - windowBounds[1]) / intervals : coarse;
    const fineX = Math.max(sourceX, limit),
      fineY = Math.max(sourceY, limit);
    const originX = stored ? crop[0] + sourceX / 2 : dataset ? nativeSpacing / 2 : 0;
    const originY = stored ? crop[1] + sourceY / 2 : dataset ? nativeSpacing / 2 : 0;
    const xs = meshAxis(left, right, coarse, windowBounds?.[0], windowBounds?.[2], fineX, originX);
    const ys = meshAxis(top, bottom, coarse, windowBounds?.[1], windowBounds?.[3], fineY, originY);
    const nx = xs.length - 1,
      ny = ys.length - 1,
      columns = nx + 1;
    const values = new Float32Array(columns * (ny + 1));
    const earth = new Float32Array(values.length);
    const invalid = new Uint8Array(nx * ny);
    let min = Infinity,
      max = -Infinity;
    for (let row = 0; row <= ny; row++) {
      for (let col = 0; col <= nx; col++) {
        const x = xs[col],
          y = ys[row],
          index = row * columns + col;
        let ground = gap && terrain.inGap(x, y) ? NaN : terrain.ground(x, y, dataset);
        if (stored && Number.isFinite(ground) && contains(crop, x, y)) ground = detailGround(record, x, y);
        const modeled = Number.isFinite(ground) ? surfaceElevation?.(x, y) : NaN;
        const z = Number.isFinite(modeled) ? modeled : ground;
        earth[index] = ground;
        values[index] = z;
        if (Number.isFinite(z)) {
          min = Math.min(min, z);
          max = Math.max(max, z);
        }
      }
    }
    const hasElevation = Number.isFinite(min);
    if (!hasElevation) min = max = 0;
    const low = frame?.low ?? min,
      high = frame?.high ?? max;
    const floor = frame?.floor ?? -Math.max(0.023, Math.min(0.062, ((high - low) / span) * 0.28));
    const normalize = (x, y, z) => [(x - centerX) / span, (z - low) / span, (y - centerY) / span];

    // A coarse triangle must not bridge a missing source pixel between its vertices.
    function markHoles(data, cols, rows, x0, y0, sx, sy, missing) {
      const firstCol = clamp(Math.floor((left - x0) / sx), 0, cols);
      const lastCol = clamp(Math.ceil((right - x0) / sx), 0, cols);
      const firstRow = clamp(Math.floor((top - y0) / sy), 0, rows);
      const lastRow = clamp(Math.ceil((bottom - y0) / sy), 0, rows);
      for (let r = firstRow; r < lastRow; r++) {
        for (let c = firstCol; c < lastCol; c++) {
          const val = data[r * cols + c];
          if (val === missing || !Number.isFinite(val)) {
            const x = x0 + (c + 0.5) * sx,
              y = y0 + (r + 0.5) * sy;
            if (contains(bounds, x, y)) invalid[cellAt(ys, y) * nx + cellAt(xs, x)] = 1;
          }
        }
      }
    }
    if (dataset?.elevations)
      markHoles(dataset.elevations, dataset.columns, dataset.rows, 0, 0, nativeSpacing, nativeSpacing, dataset.noData ?? -32768);
    if (stored)
      markHoles(
        stored.values,
        stored.columns,
        stored.rows,
        crop[0],
        crop[1],
        (crop[2] - crop[0]) / stored.columns,
        (crop[3] - crop[1]) / stored.rows,
        NaN
      );

    const vertices = new Float32Array((values.length + 8 * (nx + ny)) * 10);
    // The outer strips and four wall vertices per edge also need indices.
    const FaceIndex = vertices.length / 10 > 65535 ? Uint32Array : Uint16Array;
    const faces = new FaceIndex((nx * ny + 2 * (nx + ny)) * 6);
    let vertex = 0,
      face = 0;
    function add(col, row, z, dx, up, dy, wall) {
      const x = xs[col],
        y = ys[row];
      const ground = earth[row * columns + col];
      vertices.set(
        [
          (x - centerX) / span,
          z,
          (y - centerY) / span,
          dx,
          up,
          dy,
          x / (dataset?.width ?? terrain.width),
          y / (dataset?.height ?? terrain.height),
          wall,
          Number.isFinite(ground) ? ground : 0
        ],
        vertex++ * 10
      );
    }
    for (let r = 0; r <= ny; r++) {
      for (let c = 0; c <= nx; c++) {
        const z = values[r * columns + c];
        const west = Math.max(0, c - 1),
          east = Math.min(nx, c + 1),
          north = Math.max(0, r - 1),
          south = Math.min(ny, r + 1);
        const dx = (values[r * columns + east] - values[r * columns + west]) / (xs[east] - xs[west]);
        const dy = (values[south * columns + c] - values[north * columns + c]) / (ys[south] - ys[north]);
        // Ground uses 0, unsupported ground −1 and walls +1. Keep a neutral
        // lighting normal where the stencil touches a void, even a small
        // source hole skipped by the coarse mesh.
        const supported = Number.isFinite(dx + dy) &&
          !(invalid[north * nx + west] || invalid[north * nx + east - 1] ||
            invalid[(south - 1) * nx + west] || invalid[(south - 1) * nx + east - 1]);
        add(c, r, Number.isFinite(z) ? (z - low) / span : 0, supported ? -dx : 0, 1, supported ? -dy : 0, supported ? 0 : -1);
      }
    }
    for (let r = 0; r < ny; r++)
      for (let c = 0; c < nx; c++) {
        const nw = r * columns + c,
          ne = nw + 1,
          sw = nw + columns,
          se = sw + 1;
        if (invalid[r * nx + c] || !Number.isFinite(values[nw] + values[ne] + values[sw] + values[se])) {
          invalid[r * nx + c] = 1;
          continue;
        }
        faces.set([nw, sw, ne, ne, sw, se], face);
        face += 6;
      }
    function wall(c, r, cc, rr, dx, dy) {
      if (invalid[Math.min(r, rr, ny - 1) * nx + Math.min(c, cc, nx - 1)]) return;
      const a = values[r * columns + c],
        b = values[rr * columns + cc];
      if (!Number.isFinite(a + b)) return;
      const start = vertex;
      add(c, r, (a - low) / span, dx, 0, dy, 1);
      add(cc, rr, (b - low) / span, dx, 0, dy, 1);
      add(c, r, floor, dx, 0, dy, 1);
      add(cc, rr, floor, dx, 0, dy, 1);
      faces.set([start, start + 1, start + 2, start + 1, start + 3, start + 2], face);
      face += 6;
    }
    for (let c = 0; c < nx; c++) {
      wall(c, 0, c + 1, 0, 0, -1);
      wall(c, ny, c + 1, ny, 0, 1);
    }
    for (let r = 0; r < ny; r++) {
      wall(0, r, 0, r + 1, -1, 0);
      wall(nx, r, nx, r + 1, 1, 0);
    }

    function drape(x, y, lift) {
      if (!contains(bounds, x, y)) return null;
      const c = cellAt(xs, x),
        r = cellAt(ys, y);
      if (invalid[r * nx + c]) return null;
      const tx = (x - xs[c]) / (xs[c + 1] - xs[c]),
        ty = (y - ys[r]) / (ys[r + 1] - ys[r]);
      const i = r * columns + c,
        nw = values[i],
        ne = values[i + 1],
        sw = values[i + columns],
        se = values[i + columns + 1];
      const z = tx + ty <= 1 ? nw + (ne - nw) * tx + (sw - nw) * ty : se + (ne - se) * (1 - ty) + (sw - se) * (1 - tx);
      return normalize(x, y, z + lift);
    }
    return {
      vertices: vertices.subarray(0, vertex * 10),
      triangles: faces.subarray(0, face),
      span,
      width,
      height,
      low,
      high,
      floor,
      hasElevation,
      relief: (high - low) / span,
      bounds,
      drape,
      normalize,
      xs,
      ys,
      invalid,
      spacing: windowBounds ? Math.max(fineX, fineY) : Math.max(width / nx, height / ny),
      sourceSpacing
    };
  }

  function clipLine(from, to, [left, top, right, bottom]) {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    let start = 0;
    let end = 1;
    for (const [rate, edge] of [[-dx, from[0] - left], [dx, right - from[0]], [-dy, from[1] - top], [dy, bottom - from[1]]]) {
      if (rate === 0) {
        if (edge < 0) return null;
        continue;
      }
      if (rate < 0) start = Math.max(start, edge / rate);
      else end = Math.min(end, edge / rate);
      if (end <= start) return null;
    }
    return [start, end];
  }

  function colorParts(color, alpha) {
    const integer = Number.parseInt(color.slice(1), 16);
    return [(integer >> 16) / 255, (integer >> 8 & 255) / 255, (integer & 255) / 255, alpha];
  }

  const xy = point => Array.isArray(point) ? point : [point.x, point.y];

  // Shared by ordinary strokes and GPU water ribbons. Always return the
  // unclipped XY length so phase is continuous across missing ground cells.
  function drapeLine(mesh, from, to, lift, az, bz, emit) {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const length = Math.hypot(dx, dy);
    if (!(length > 0)) return 0;
    const clip = clipLine(from, to, mesh.bounds);
    if (clip) {
      const [start, end] = clip;
      const stops = [end];
      // Follow each crossed mesh cell, including cells in the refined camera window.
      for (const [axis, first, delta] of [
        [mesh.xs, from[0], dx],
        [mesh.ys, from[1], dy]
      ]) {
        if (!delta) continue;
        const a = first + delta * start,
          b = first + delta * end;
        for (let i = cellAt(axis, Math.min(a, b)) + 1; i < axis.length && axis[i] < Math.max(a, b); i++) {
          stops.push((axis[i] - first) / delta);
        }
      }
      stops.sort((a, b) => a - b);
      function position(t) {
        const x = from[0]+dx*t, y = from[1]+dy*t, ground = mesh.drape(x,y,lift);
        return ground && Number.isFinite(az) && Number.isFinite(bz) ? mesh.normalize(x,y,az+(bz-az)*t) : ground;
      }
      let last = position(start);
      let earlier = start;
      for (const amount of stops) {
        if (amount - earlier < 1e-12) continue;
        const mid = (earlier + amount) / 2;
        const mx = from[0] + dx * mid,
          my = from[1] + dy * mid;
        const point = position(amount);
        if (last && point && mesh.drape(mx, my, lift)) {
          const col = cellAt(mesh.xs, mx),
            row = cellAt(mesh.ys, my);
          const sx = mesh.xs[col + 1] - mesh.xs[col],
            sy = mesh.ys[row + 1] - mesh.ys[row];
          const delta = dx / sx + dy / sy;
          const diagonal = (1 - (from[0] - mesh.xs[col]) / sx - (from[1] - mesh.ys[row]) / sy) / delta;
          let startAt = earlier,
            first = last;
          // Both endpoints now lie on the same rendered triangle for each segment.
          function segment(toPoint, toTime) {
            emit(first, toPoint, length * startAt, length * toTime);
            first = toPoint;
            startAt = toTime;
          }
          if (diagonal > earlier + 1e-10 && diagonal < amount - 1e-10) {
            segment(position(diagonal), diagonal);
          }
          segment(point, amount);
        }
        earlier = amount;
        last = point;
      }
    }
    return length;
  }

  function makeStrokes(mesh, routes, selection) {
    const strokes = [];
    const markers = [];
    const corners = [[0, -1], [0, 1], [1, -1], [0, 1], [1, 1], [1, -1]];
    const selectedId = typeof selection === "object" ? selection?.id : selection;
    for (const route of routes) {
      if (!route.points?.length) continue;
      const active = route.id != null && route.id === selectedId;
      const width = route.width ?? (active ? 3.4 : 2);
      const color = /^#[0-9a-f]{6}$/i.test(route.color ?? "") ? route.color : colors[route.layer] ?? colors.keylines;
      const rgba = colorParts(color, route.opacity ?? 1);
      const halo = colorParts(colors.selection, .94);
      const lift = Math.max(.6, mesh.span * .00030) + (route.lift ?? 0) + (active ? 1.1 : 0);
      const points = route.points.map(xy);
      if (points.length === 1 || route.marker) {
        for (const [i, [x, y]] of points.entries()) {
          const ground = mesh.drape(x,y,lift+.9);
          const point = ground && Number.isFinite(route.elevations?.[i]) ? mesh.normalize(x,y,route.elevations[i]) : ground;
          if (point) markers.push(...point, ...point, 0, 0, route.width ?? 11, .1, ...rgba);
        }
        continue;
      }
      if (route.closed) points.push(points[0]);
      let run = .1;
      const dash = route.dashed ? Math.max(13, mesh.span * .011) : 0;
      function addSegment(a, b, offset, end, brush, tone) {
        for (const [tip, border] of corners) {
          const distance = dash ? -(tip ? end : offset) / dash - .025 : .1;
          strokes.push(...a, ...b, tip, border, brush, distance, ...tone);
        }
      }
      for (let index = 1; index < points.length; index++) {
        const from = points[index - 1];
        const to = points[index];
        run += drapeLine(mesh, from, to, lift, route.elevations?.[index-1],
          route.elevations?.[index%route.points.length], (first, end, a, b) => {
            if (active) addSegment(first, end, run + a, run + b, width + 2, halo);
            addSegment(first, end, run + a, run + b, width, rgba);
          });
      }
    }
    return { strokes: new Float32Array(strokes), markers: new Float32Array(markers) };
  }

  function program(gl, vertex, fragment, attributes, uniforms) {
    function compile(type, source) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const message = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error(message);
      }
      return shader;
    }
    const vs = compile(gl.VERTEX_SHADER, vertex);
    let fs;
    try {
      fs = compile(gl.FRAGMENT_SHADER, fragment);
    } catch (error) {
      gl.deleteShader(vs);
      throw error;
    }
    const handle = gl.createProgram();
    gl.attachShader(handle, vs);
    gl.attachShader(handle, fs);
    gl.linkProgram(handle);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) {
      const message = gl.getProgramInfoLog(handle);
      gl.deleteProgram(handle);
      throw new Error(message);
    }
    return {
      handle,
      attrs: attributes.map(([name, width, offset]) => [gl.getAttribLocation(handle, name), width, offset]),
      uniforms: Object.fromEntries(uniforms.map(name => [name, gl.getUniformLocation(handle, name)]))
    };
  }

  function connect(canvas) {
    const gl = canvas.getContext("webgl", { alpha: true, antialias: true, preserveDrawingBuffer: true });
    const unavailable = { supported: false, render() {}, zoom() {}, pan() {}, setVisible() {}, reset() {}, destroy() {} };
    if (!gl) return unavailable;

    // A single continuous lattice avoids stitched or overlapping tile edges.
    // 320 inner intervals + 64 outer + rounding stays under 160k vertices.
    const detailIntervals = gl.getExtension("OES_element_index_uint") ? 320 : 176;
    const highPrecision = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)?.precision > 0;
    const derivatives = highPrecision && Boolean(gl.getExtension("OES_standard_derivatives"));
    let surface;
    let line, solid;
    try {
      const vertexSource = highPrecision ? terrainVertex : terrainVertex.replaceAll("highp", "mediump");
      const fragmentSource = (derivatives ? "#extension GL_OES_standard_derivatives : enable\n#define DETAIL_CONTOURS\n" : "") +
        (highPrecision ? terrainFragment : terrainFragment.replaceAll("highp", "mediump"));
      surface = program(gl, vertexSource, fragmentSource,
        [["aPosition", 3, 0], ["aNormal", 3, 3], ["aUV", 2, 6], ["aWall", 1, 8], ["aGround",1,9]],
        ["uCamera", "uExaggeration", "uUseAerial", "uUseSlope", "uHillshade", "uRelief", "uAerial", "uFieldSurface", "uHasFieldSurface","uDetail","uDetailFrame","uUseDetail","uDetailContours","uContourInterval","uXray",
          "uAerialFrame", "uDetailReplaced", "uCutLevel", "uCanopy", "uCloud", "uShade", "uShadeScale", "uReview", "uReviewFrame", "uUseReview"]);
      solid = program(gl, `attribute vec3 aPosition; attribute vec4 aColor;
        uniform mat4 uCamera; uniform float uExaggeration; varying lowp vec4 vColor;
        void main(){gl_Position=uCamera*vec4(aPosition.x,aPosition.y*uExaggeration,aPosition.z,1.0);vColor=aColor;}`,
        `precision mediump float; varying lowp vec4 vColor; void main(){gl_FragColor=vColor;}`,
        [["aPosition",3,0],["aColor",4,3]],["uCamera","uExaggeration"]);
      line = program(gl, lineVertex, lineFragment,
        [["aStart", 3, 0], ["aEnd", 3, 3], ["aStroke", 4, 6], ["aColor", 4, 10]],
        ["uCamera", "uExaggeration", "uViewport", "uDensity", "uMarkers"]);
    } catch (error) {
      console.warn("Terrain 3D is unavailable.", error);
      return unavailable;
    }

    const meshBuffer = gl.createBuffer();
    const solidBuffer = gl.createBuffer(), waterBuffer = gl.createBuffer();
    let solidCount = 0, waterCount = 0;
    const indices = gl.createBuffer();
    const lineBuffer = gl.createBuffer();
    const markerBuffer = gl.createBuffer();
    const focusBuffer = gl.createBuffer();
    const photo = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, photo);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([235, 235, 219, 255]));
    const fieldTexture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, fieldTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    const detailTexture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D,detailTexture);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4));
    // Keep the image window separate from the atlas-wide drawing canvas so
    // a focused 1024px classification keeps its own grid as the camera zooms.
    const reviewTexture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, reviewTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.activeTexture(gl.TEXTURE0);
    let uploadedOverlay = null, uploadedReview = null;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    let settings;
    let mesh;
    let overview;
    let groundStatus = "study";
    let detailBounds = null, activeRecord = null, uploadedDetail = null;
    let requestedKey = "", controller = null, debounce = null;
    const cache = new Map();
    const photoPixels = Math.min(2048, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const cacheLimit = 16 * 1024 * 1024;
    let photoView, pendingPhoto, detailPaused = false;
    let imageWidth = 0, imageHeight = 0;
    let detailStatus = "overview";
    let detailGeneration = 0, lastStats = "";
    let meshKey;
    let meshDataset;
    let contourCache;
    let contoursDataset;
    let contoursInterval;
    let photoPath;
    let photoReady = false;
    let lineCount = 0;
    let markerCount = 0;
    let focusCount = 0;
    let raf = 0;
    let flowRenderer = null, flowFallback = false, flowFrame = 0;
    let stopped = false;
    let camera = { ...defaultView };
    let objects = null, pickView = null, wells = null;
    let slice = null, sliceKey = "", beforeSlice = null;
    let sliceNotice = null, failedKey = "";
    let pinLayer = null;
    const pinHits = [];

    function clearPins() {
      pinLayer?.remove();
      pinLayer = null;
      pinHits.length = 0;
    }

    // Project the ground through the same orthographic camera as the mesh.
    // Keep glyphs in CSS pixels so orbit, zoom and exaggeration never tilt them.
    function updatePins(m, ex, rect) {
      const points = settings.landscape?.reviewPins;
      if (!points?.length || !settings.landscape.onPick || settings.scene?.xray ||
          !visible || document.hidden || canvas.hidden) return clearPins();
      if (!pinLayer) {
        pinLayer = document.createElement("div");
        pinLayer.className = "terrain-review-pins";
        pinLayer.setAttribute("aria-hidden", "true");
        canvas.after(pinLayer);
      }
      pinHits.length = 0;
      const radius = rect.width < 540 ? 10 : 12;
      // Orthographic sight lines are parallel. Sample toward the camera only
      // until the ray clears the relief, with finer steps near the check.
      const east = Math.sin(camera.azimuth), south = Math.cos(camera.azimuth);
      const rise = Math.tan(camera.elevation) / (mesh.span * ex);
      function behindRidge([x, y], z) {
        const reach = Math.min(mesh.span * Math.SQRT2, (mesh.relief - z) / rise);
        if (reach <= 0) return false;
        for (let k = 1; k <= 64; k++) {
          const t = k / 64, distance = reach * t * (0.33 + 0.67 * t);
          const a = x + east * distance, b = y + south * distance;
          if (!contains(mesh.bounds, a, b)) break;
          const sample = mesh.drape(a, b, 0);
          if (sample && sample[1] > z + rise * distance + 1e-6) return true;
        }
        return false;
      }
      for (let i = 0; i < Math.min(8, points.length); i++) {
        const point = points[i];
        if (!point?.every(Number.isFinite) || !terrain.inside(...point, settings.boundary)) continue;
        const p = mesh.drape(...point, 0);
        if (!p) continue;
        const clip = axis => p[0] * m[axis] + p[1] * ex * m[axis+4] + p[2] * m[axis+8] + m[axis+12];
        const x = clip(0), y = clip(1);
        const left = (1+x) * rect.width / 2, top = (1-y) * rect.height / 2;
        if (Math.abs(clip(2)) > 1 || left < radius || top < radius ||
            left > rect.width-radius || top > rect.height-radius) continue;
        if (behindRidge(point, p[1])) continue;
        // Separate neighbors at small scales without changing their pick targets.
        let cx = left, cy = top;
        for (const prior of pinHits) {
          const distance = Math.hypot(cx-prior.cx, cy-prior.cy);
          if (distance >= 2*radius+2) continue;
          const angle = Math.atan2(cy-prior.cy, cx-prior.cx);
          cx = clamp(prior.cx + (2*radius+2)*Math.cos(angle), radius, rect.width-radius);
          cy = clamp(prior.cy + (2*radius+2)*Math.sin(angle), radius, rect.height-radius);
        }
        let node = pinLayer.children[pinHits.length];
        if (!node) {
          node = document.createElement("span");
          pinLayer.append(node);
        }
        const label = String(i+1);
        if (node.textContent !== label) {
          node.dataset.reviewPin = label;
          node.textContent = label;
        }
        node.style.transform = `translate(${cx}px,${cy}px) translate(-50%,-50%)`;
        pinHits.push({ cx, cy, point });
      }
      while (pinLayer.children.length > pinHits.length) pinLayer.lastChild.remove();
    }

    function stopFlow() {
      if (flowFrame) window.cancelAnimationFrame(flowFrame);
      flowFrame = 0;
      flowRenderer?.releaseCache();
      if (canvas.dataset.flowPlaying === "true") canvas.dataset.flowPlaying = "false";
      if (canvas.dataset.sectionFlowPlaying === "true") canvas.dataset.sectionFlowPlaying = "false";
    }

    function schedule() {
      // A new view supersedes the animation's cached background and camera.
      if (flowFrame) window.cancelAnimationFrame(flowFrame);
      flowFrame = 0;
      if (!raf && !stopped) raf = window.requestAnimationFrame(draw);
    }

    let enabled = new Set();
    function bind(programInfo, buffer, step) {
      gl.useProgram(programInfo.handle);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      const needed = new Set(programInfo.attrs.map(a=>a[0]).filter(i=>i>=0));
      for (const i of enabled) if (!needed.has(i)) gl.disableVertexAttribArray(i);
      enabled = needed;
      for (const [index, width, offset] of programInfo.attrs) {
        if (index < 0) continue;
        gl.enableVertexAttribArray(index);
        gl.vertexAttribPointer(index, width, gl.FLOAT, false, step * 4, offset * 4);
      }
      return programInfo.uniforms;
    }

    function sliceStatus(message) {
      if (!message) {
        sliceNotice?.remove();
        sliceNotice = null;
        return;
      }
      if (!sliceNotice) {
        sliceNotice = document.createElement("div");
        sliceNotice.setAttribute("role", "status");
        sliceNotice.style.cssText = "position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(80%,330px);padding:12px 16px;border:1px solid var(--border);border-radius:8px;background:var(--surface);color:var(--ink);font-size:14px;pointer-events:none";
        canvas.after(sliceNotice);
      }
      if (sliceNotice.textContent !== message) sliceNotice.textContent = message;
    }

    // Screen-sized endpoint labels follow the first and last retained
    // ground along A–B, even when endpoints lie outside the outline.
    function sectionLabels(matrix, ex, rect, spec) {
      const ends = slice.endpoints();
      if (!ends.length || slice.empty() || !visible || canvas.hidden) return clearPins();
      if (!pinLayer || pinLayer.dataset.section === undefined) {
        clearPins();
        pinLayer = document.createElement("div");
        pinLayer.className = "terrain-review-pins";
        pinLayer.dataset.section = "";
        pinLayer.setAttribute("aria-hidden", "true");
        for (const label of ["A", "B"]) {
          const node = document.createElement("span");
          node.textContent = label;
          pinLayer.append(node);
        }
        canvas.after(pinLayer);
      }
      const radius = rect.width < 540 ? 10 : 12;
      const thick = spec.exaggeration * spec.maxDepthCm / (30.48 * mesh.span);
      let first = null;
      for (const [i,[x,y,z,d]] of ends.entries()) {
        const project = k => x*matrix[k] + (y*ex-d*thick)*matrix[k+4] + z*matrix[k+8] + matrix[k+12];
        const cx = (1+project(0))*rect.width/2, cy = (1-project(1))*rect.height/2;
        const node = pinLayer.children[i];
        const overlap = first && Math.hypot(cx-first[0],cy-first[1]) < 2*radius+2;
        node.style.visibility = overlap || cx<0 || cy<0 || cx>rect.width || cy>rect.height ? "hidden" : "";
        node.style.transform = `translate(${clamp(cx-radius,0,rect.width-2*radius)}px,${clamp(cy-radius,0,rect.height-2*radius)}px)`;
        first = [cx,cy];
      }
    }

    function faceSection(spec) {
      const [a,b] = spec.section;
      const frame = slice.frame();
      camera = {
        azimuth: spec.cut === "off" ? defaultView.azimuth :
          Math.atan2(a[1] - b[1], b[0] - a[0]) - radians(21) + (spec.cut === "right" ? Math.PI : 0),
        elevation: radians(27), zoom: 1, panX: frame.x, panY: frame.y
      };
    }

    function updateSlice(spec, boundary) {
      if (!spec) {
        sliceStatus("");
        failedKey = "";
        if (!slice) {
          delete canvas.dataset.subsurface;
          return;
        }
        clearPins();
        slice.destroy();
        slice = null;
        sliceKey = "";
        if (beforeSlice) camera = beforeSlice;
        beforeSlice = null;
        return;
      }
      const key = JSON.stringify([spec.cut, spec.cut === "off" ? null : spec.section, boundary]);
      if (failedKey && failedKey === key) return;
      failedKey = "";
      try {
        if (!slice) {
          slice = window.LandformLandscape.scene.createSubsurfaceRenderer(gl, program, bind);
          beforeSlice = camera;
        }
        slice.update(mesh, boundary, spec, (a,b,emit) =>
          drapeLine(mesh, a,b,0,undefined,undefined,emit));
        sliceStatus(slice.empty() ? "No terrain remains on this side. Choose Whole property or move the section across the study area." : "");
        if (key !== sliceKey) faceSection(spec);
        sliceKey = key;
      } catch (error) {
        updateSlice(null);
        failedKey = key;
        canvas.dataset.subsurface = "unavailable";
        sliceStatus("The 3D section is unavailable here. Showing the full terrain. Use Map or the A–B profile to inspect the soil.");
        console.warn("The terrain cutaway is unavailable for this scene.",error);
      }
    }

    function updateObjects() {
      const { landscape, boundary } = settings;
      updateSlice(landscape?.subsurface, boundary);
      if (landscape?.groundwater?.wells.length && !slice) {
        wells ??= window.LandformLandscape.scene.createGroundwaterRenderer(gl, program, bind);
        wells.update(mesh, landscape.groundwater);
      } else if (wells) {
        wells.destroy();
        wells = null;
      }
      if (landscape && !objects) objects = window.LandformLandscape?.scene?.createRenderer(gl, program, bind);
      if (!objects) return;
      objects.update(mesh, boundary, landscape, (x, y) => terrain.inside(x, y, boundary));
    }

    function cameraTargetXY() {
      const { bounds, span } = overview;
      return [(bounds[0] + bounds[2]) / 2 + camera.panX * span,
        (bounds[1] + bounds[3]) / 2 + camera.panY * span];
    }

    function projection(aspect) {
      const ex = clamp(Number(settings.exaggeration) || 1, 0.25, 6);
      const footprint = Math.hypot(overview.width, overview.height) / (2 * overview.span);
      const modelHeight = ((overview.relief - 2 * overview.floor) * ex) / 2;
      const projectionHeight = Math.sin(camera.elevation) * footprint + Math.cos(camera.elevation) * modelHeight;
      const halfWidth = (1.11 * Math.max(footprint, projectionHeight * aspect)) / camera.zoom;
      const [x, y] = cameraTargetXY();
      const anchor = overview.drape(x, y, 0);
      const blend = clamp(camera.zoom - 1, 0, 1);
      const atHeight = overview.relief / 2;
      const z = atHeight + blend * ((anchor?.[1] ?? atHeight) - atHeight);
      if (slice) {
        const spec = settings.landscape.subsurface;
        const frame = slice.frame();
        const depth = spec.exaggeration * spec.maxDepthCm / (30.48 * overview.span);
        const sin = Math.abs(Math.sin(camera.azimuth)), cos = Math.abs(Math.cos(camera.azimuth));
        const top = spec.mode === "level" ? Math.min(overview.relief, (spec.levelFt-overview.low)/overview.span) : overview.relief;
        const bottom = spec.mode === "level" ? Math.min(0,top) : 0;
        const extent = (frame.width*sin + frame.height*cos) * Math.sin(camera.elevation) +
          ((top-bottom) * ex + depth) * Math.cos(camera.elevation);
        const width = Math.max(.002, frame.width*cos + frame.height*sin, extent*aspect) * .56 / camera.zoom;
        const middle = spec.mode === "level" ? (top+bottom)*ex/2 : z*ex;
        return { ex, x, y, halfWidth: width, halfHeight: width/aspect, target: [camera.panX, middle-depth/2, camera.panY] };
      }
      if (wells && settings.landscape.groundwater.xray) {
        const frame = wells.frame(ex, atHeight * ex, projectionHeight, camera.azimuth, camera.elevation);
        const width = 1.11 * Math.max(footprint, frame.radius * aspect) / camera.zoom;
        // Ease back to the ground under the cursor when zooming into imagery.
        const level = z * ex + frame.shift * (1 - blend);
        return { ex, x, y, halfWidth: width, halfHeight: width/aspect,
          target: [camera.panX, level, camera.panY], reach: frame.reach };
      }
      return { ex, x, y, halfWidth, halfHeight: halfWidth / aspect, target: [camera.panX, z * ex, camera.panY] };
    }

    function cameraWindow(view) {
      if (camera.zoom < 1.7) return null;
      const { bounds, span } = overview;
      const along = view.halfWidth * span;
      const across = (view.halfHeight * span) / Math.sin(camera.elevation);
      const sin = Math.abs(Math.sin(camera.azimuth)),
        cos = Math.abs(Math.cos(camera.azimuth));
      function extent(center, radius, min, max) {
        // Half-octave levels and overlapping windows absorb small camera movements.
        const wanted = windowDiameterFactor * radius;
        const size = Math.min(max - min, span * 2 ** (Math.ceil(2 * Math.log2(wanted / span)) / 2));
        const increment = size / 8;
        const low = clamp(min + Math.round((center - size / 2 - min) / increment) * increment, min, max - size);
        return [low, low + size];
      }
      // Project the screen grid onto the overview relief. At oblique angles an
      // elevated ridge can appear well outside a flat ground-plane footprint.
      let minX = view.x - along * cos - across * sin,
        maxX = view.x + along * cos + across * sin;
      let minY = view.y - along * sin - across * cos,
        maxY = view.y + along * sin + across * cos;
      const east = Math.sin(camera.azimuth),
        south = Math.cos(camera.azimuth);
      for (const acrossScreen of [-1, 0, 1])
        for (const upScreen of [-1, 0, 1]) {
          const baseX = view.x + acrossScreen * along * south - upScreen * across * east;
          const baseY = view.y - acrossScreen * along * east - upScreen * across * south;
          let x = baseX,
            y = baseY;
          for (let pass = 0; pass < 3; pass++) {
            const ground = overview.drape(clamp(x, bounds[0], bounds[2]), clamp(y, bounds[1], bounds[3]), 0);
            if (!ground) break;
            const reach = ((ground[1] * view.ex - view.target[1]) * span) / Math.tan(camera.elevation);
            x = baseX + reach * east;
            y = baseY + reach * south;
          }
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
        }
      const [left, right] = extent((minX + maxX) / 2, (maxX - minX) / 2, bounds[0], bounds[2]);
      const [top, bottom] = extent((minY + maxY) / 2, (maxY - minY) / 2, bounds[1], bounds[3]);
      if (right - left >= overview.width - 0.01 && bottom - top >= overview.height - 0.01) return null;
      return [left, top, right, bottom];
    }

    // The installed texture owns the credits. Keep the labels out of HTML
    // and refresh them before either display event reaches the map legend.
    function syncImageCredits() {
      const record = visible && !canvas.hidden && settings.layers.aerial ? uploadedDetail?.record : null;
      const credits = record?.credits?.length ? record.credits : undefined;
      const contributors = record?.contributors?.length ? record.contributors : undefined;
      if (canvas.imageCredits === credits && canvas.imageContributors === contributors) return;
      if (credits) canvas.imageCredits = credits;
      else delete canvas.imageCredits;
      if (contributors) canvas.imageContributors = contributors;
      else delete canvas.imageContributors;
      lastStats = "";
    }

    function diagnostics(view, rect) {
      syncImageCredits();
      const recordBounds = uploadedDetail && settings.layers.aerial ? activeRecord?.photoBounds ?? activeRecord?.bounds : null;
      const vals = {
        lodStatus: detailStatus,
        // During debounce the previous crop may still be on screen.
        lodGroundStatus: activeRecord?.elevation ? "refined" : groundStatus,
        lodBounds: detailBounds ? JSON.stringify(detailBounds) : "",
        lodMeshSpacing: mesh.spacing,
        lodBaseSpacing: overview.spacing,
        lodVertices: mesh.vertices.length / 10,
        lodTriangles: mesh.triangles.length / 3,
        lodImageWidth: recordBounds ? uploadedDetail.width : 0,
        lodImageHeight: recordBounds ? uploadedDetail.height : 0,
        lodImageBounds: recordBounds ? JSON.stringify(recordBounds) : "",
        imagePitch: !recordBounds ? "" : activeRecord.degraded ? "mixed" : String(Math.max(
          (recordBounds[2] - recordBounds[0]) / uploadedDetail.width,
          (recordBounds[3] - recordBounds[1]) / uploadedDetail.height,
          (photoView ?? meshDataset?.detailSource)?.imagerySpacing || 0)),
        lodZoom: camera.zoom,
        lodZoomAtLimit: camera.zoom >= maxZoom(view, rect),
        lodCenter: JSON.stringify([view.x, view.y]),
        lodElevation: activeRecord?.elevation ? "source" : detailBounds ? "native" : "overview",
        lodSourceSpacing: mesh.sourceSpacing
      };
      const snapshot = JSON.stringify(vals);
      if (snapshot === lastStats) return;
      lastStats = snapshot;
      Object.assign(canvas.dataset, vals);
      canvas.dispatchEvent(new CustomEvent("terraindetailchange", { detail: vals }));
    }

    function drawingSize(rect) {
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      return { scale, width: Math.round(rect.width * scale), height: Math.round(rect.height * scale) };
    }

    // Keep the previous frame protected until the replacement is drawn,
    // including a cutaway that skips the normal foreground pass.
    function updateCapturePermission() {
      if (activeRecord?.elevation || settings.restrictedOverlay || (settings.layers.aerial && photoView)) canvas.dataset.previewOnly = "true";
      else delete canvas.dataset.previewOnly;
    }

    function draw() {
      raf = 0;
      const rect = canvas.getBoundingClientRect();
      if (!mesh || !rect.width || !rect.height || gl.isContextLost()) {
        stopFlow();
        wells?.hide();
        return clearPins();
      }
      const { scale, width, height } = drawingSize(rect);
      if (width !== canvas.width) canvas.width = width;
      if (height !== canvas.height) canvas.height = height;
      const view = projection(width/height);
      const {ex,target,halfWidth,halfHeight} = view;
      if (selected() !== photoView) refreshImagery();
      updateDetail(view);
      const sub = settings.landscape?.subsurface;
      const distance = slice ? 3.3 + sub.exaggeration * sub.maxDepthCm / (30.48 * overview.span) : 3.3 + (view.reach || 0);
      const horizontal=distance*Math.cos(camera.elevation);
      const eye=[target[0]+horizontal*Math.sin(camera.azimuth),target[1]+distance*Math.sin(camera.elevation),
        target[2]+horizontal*Math.cos(camera.azimuth)];
      const matrix=cameraMatrix(eye,target,halfWidth,halfHeight,distance,slice || view.reach ? distance : 3);
      pickView = { matrix, ex };
      diagnostics(view, rect);
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      const mu = bind(surface, meshBuffer, 10);
      gl.uniformMatrix4fv(mu.uCamera, false, matrix);
      gl.uniform1f(mu.uExaggeration, ex);
      gl.uniform1i(mu.uXray,Boolean(settings.scene?.xray));
      gl.uniform1f(mu.uRelief, Math.max(.0001, mesh.relief));
      gl.uniform1f(mu.uCutLevel, 16384);
      gl.uniform1i(mu.uUseAerial, Boolean(settings.layers?.aerial && photoReady));
      gl.uniform1i(mu.uHillshade, settings.layers.hillshade !== false || settings.layers.aerial);
      gl.uniform1i(mu.uUseSlope, Boolean(settings.layers?.slope));
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, detailTexture);
      gl.uniform1i(mu.uDetail,2);
      gl.uniform1i(mu.uUseDetail,Boolean(settings.layers.aerial && uploadedDetail));
      if (uploadedDetail) {
        const b=activeRecord.photoBounds ?? activeRecord.bounds;
        const w=meshDataset.width,h=meshDataset.height;
        gl.uniform4f(mu.uDetailFrame,b[0]/w,b[1]/h,(b[2]-b[0])/w,(b[3]-b[1])/h);
        gl.uniform4fv(mu.uDetailReplaced, activeRecord.replaced ?? [0, 0, 0, 0]);
      }
      gl.uniform1i(mu.uDetailContours, Boolean(detailBounds && settings.layers.contours !== false));
      gl.uniform1f(mu.uContourInterval,settings.interval);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, photo);
      gl.uniform1i(mu.uAerial, 0);
      const frame = photoView?.frame;
      if (frame) {
        const { width: w, height: h } = meshDataset;
        gl.uniform4f(mu.uAerialFrame, frame.left / w, frame.top / h, frame.width / w, frame.height / h);
      } else gl.uniform4f(mu.uAerialFrame, 0, 0, 1, 1);
      const review = settings.landscape?.review;
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, reviewTexture);
      gl.uniform1i(mu.uReview, 4);
      gl.uniform1i(mu.uUseReview, Boolean(review));
      if (review) {
        const { grid, pixels } = review;
        const { width: w, height: h } = meshDataset;
        gl.uniform4f(mu.uReviewFrame, grid.left / w, grid.top / h, grid.width / w, grid.height / h);
        if (pixels !== uploadedReview) {
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, grid.columns, grid.rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        }
      } else if (uploadedReview) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      }
      uploadedReview = review?.pixels;
      const overlay = settings.reliefOverlay;
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, fieldTexture);
      if (overlay && overlay !== uploadedOverlay) {
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, overlay);
      }
      uploadedOverlay = overlay;
      gl.uniform1i(mu.uFieldSurface, 1);
      gl.uniform1i(mu.uHasFieldSurface, Boolean(overlay));
      objects?.ground(mu);
      if (slice) {
        // All geometry, overlays and picks now share the retained footprint.
        // Omit floating map strokes and engineering solids on the removed half.
        const redrawWalls = slice.draw(matrix, ex, 2*halfWidth/rect.width, camera.elevation, width, height, scale,
          (buffer, count, level) => {
            bind(surface, buffer, 10);
            gl.uniform1f(mu.uCutLevel, level);
            gl.drawArrays(gl.TRIANGLES, 0, count);
          });
        stopFlow();
        canvas.dataset.flowSegments = "0";
        canvas.dataset.xray = "false";
        sectionLabels(matrix,ex,rect,sub);
        updateCapturePermission();
        // Reuse the atlas animation handle so camera changes, pause, hidden
        // views and context loss cancel outstanding wall frames immediately.
        const canAnimate = () => !stopped && !raf && visible && !document.hidden &&
          !canvas.hidden && !canvas.closest("[hidden]") && !gl.isContextLost();
        const playing = Boolean(redrawWalls && canAnimate());
        canvas.dataset.sectionFlowPlaying = String(playing);
        if (playing) {
          let last = performance.now();
          const pulse = now => {
            flowFrame = 0;
            if (!canAnimate()) return stopFlow();
            if (now-last >= 1000/24-1) {
              gl.depthMask(false);
              redrawWalls(now);
              gl.depthMask(true);
              last = now;
            }
            flowFrame = window.requestAnimationFrame(pulse);
          };
          flowFrame = window.requestAnimationFrame(pulse);
        }
        return;
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
      gl.drawElements(gl.TRIANGLES, mesh.triangles.length, mesh.triangles instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, 0);

      function drawMarks(buffer, count, markers) {
        if (!count) return;
        const lu = bind(line, buffer, 14);
        gl.uniformMatrix4fv(lu.uCamera, false, matrix);
        gl.uniform1f(lu.uExaggeration, ex);
        gl.uniform2f(lu.uViewport, width, height);
        gl.uniform1f(lu.uDensity, scale);
        gl.uniform1i(lu.uMarkers, markers);
        gl.drawArrays(markers ? gl.POINTS : gl.TRIANGLES, 0, count);
      }
      function drawSolid(buffer, count) {
        if (!count) return;
        const su = bind(solid, buffer, 7);
        gl.uniformMatrix4fv(su.uCamera, false, matrix);
        gl.uniform1f(su.uExaggeration, ex);
        gl.drawArrays(gl.TRIANGLES,0,count);
      }
      // Retain depth between structures while exposing the underground section.
      if (settings.scene?.xray) gl.clear(gl.DEPTH_BUFFER_BIT);
      canvas.dataset.xray = String(Boolean(settings.scene?.xray));
      drawSolid(solidBuffer,solidCount);
      if (!settings.scene?.xray) objects?.draw(matrix, ex, scale * clamp(2.5 * camera.zoom, 1.5, 5));
      gl.depthMask(false);
      drawSolid(waterBuffer,waterCount);
      drawMarks(lineBuffer, lineCount, false);

      const flow = settings.flow;
      const segments = flowRenderer?.update(mesh, flow?.network, (a, b, emit) =>
        drapeLine(mesh, a, b, 0, undefined, undefined, emit)) ?? 0;
      const playing = Boolean(segments && flow.playing && visible && !document.hidden &&
        !canvas.hidden && !canvas.closest("[hidden]"));
      canvas.dataset.flowSegments = String(segments);
      canvas.dataset.flowPlaying = String(playing);
      const cached = flowRenderer?.capture(playing && !raf);
      const unitsPerPixel = 2 * halfWidth / rect.width;
      const depth = unitsPerPixel * (1 / Math.tan(camera.elevation) + .5) * 2 / (distance + 3);
      // Match the map's spacing limits at both mobile fit and close zoom.
      const feetPerPixel = unitsPerPixel * mesh.span;
      const spacing = segments ? clamp(flow.spacing / feetPerPixel, 38, 135) * feetPerPixel : 1;

      function drawForeground() {
        if (segments) {
          flowRenderer.draw(matrix, ex, scale, depth, spacing, window.LandformLandscape.flowTime());
        }
        drawMarks(markerBuffer, markerCount, true);
        // An inspection marker remains visible when a tree occludes its ground point.
        if (settings.landscape?.onPick) gl.disable(gl.DEPTH_TEST);
        drawMarks(focusBuffer, focusCount, true);
        if (settings.landscape?.onPick) gl.enable(gl.DEPTH_TEST);
        wells?.draw(matrix, ex, rect);
        gl.depthMask(true);
      }
      drawForeground();
      updateCapturePermission();
      updatePins(matrix, ex, rect);
      if (visible && !document.hidden && !canvas.hidden) wells?.labels(matrix, ex, rect);
      else wells?.hide();

      // Reuse the immutable ground and its depth buffer until a real scene
      // change schedules draw(). Limit idle animation to 30 frames per second.
      let last = performance.now();
      function animate(now) {
        flowFrame = 0;
        if (stopped || !visible || document.hidden || canvas.hidden || gl.isContextLost()) return stopFlow();
        if (now - last >= 1000 / 30 - 1) {
          if (!cached) return draw();
          gl.depthMask(false);
          flowRenderer.restore();
          drawForeground();
          last = now;
        }
        flowFrame = window.requestAnimationFrame(animate);
      }
      if (playing && !raf) flowFrame = window.requestAnimationFrame(animate);
    }

    function photoStatus(status) {
      photoReady = status === "ready";
      canvas.dataset.aerialStatus = status;
      syncImageCredits();
      canvas.dispatchEvent(new Event("aerialstatuschange"));
    }

    function selected() {
      return meshDataset ? window.LandformLandscape?.imageryView?.(meshDataset) : undefined;
    }

    function photoAsset() {
      if (!settings.layers.aerial) return null;
      if (photoView) return photoView.url;
      return meshDataset ? (meshDataset.aerial ?? null) : "assets/forsyth-aerial.jpg";
    }

    function cancelPhoto() {
      if (!pendingPhoto) return;
      pendingPhoto.onload = pendingPhoto.onerror = null;
      pendingPhoto.removeAttribute("src");
      pendingPhoto = null;
    }

    function resetTexture(unit, texture) {
      gl.activeTexture(unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    }

    function photoFilter() {
      // Do not interpolate a neighboring observation into a masked sample.
      const filter = photoView || meshDataset?.live ? gl.NEAREST : gl.LINEAR;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    }

    function setPhoto(asset, force = false) {
      if (!force && photoPath === asset) return;
      cancelPhoto();
      if (photoReady || force) resetTexture(gl.TEXTURE0, photo);
      photoPath = asset;
      photoStatus(asset ? "loading" : "unavailable");
      imageWidth=imageHeight=0;
      if (!asset) return;
      const source = window.LandformAerialTextures?.[asset] ?? new URL(asset, document.baseURI).href;
      const image = pendingPhoto = new Image();
      image.onload = () => {
        if (pendingPhoto !== image || selected() !== photoView || stopped || gl.isContextLost()) return;
        pendingPhoto = null;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, photo);
        photoFilter();
        // Raster row zero and terrain y = 0 both correspond to grid north.
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        try {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
          imageWidth=image.naturalWidth; imageHeight=image.naturalHeight;
          photoStatus(gl.getError() === gl.NO_ERROR ? "ready" : "unavailable");
        } catch {
          photoStatus("unavailable");
        }
        schedule();
      };
      image.onerror = () => {
        if (pendingPhoto === image && !stopped) {
          pendingPhoto = null;
          photoStatus("unavailable");
        }
      };
      if (/^https?:/.test(source)) image.crossOrigin = "anonymous";
      image.src = source;
    }

    function setupStrokes(dataset, boundary, layers, overlays, interval, selection) {
      const routes = [];
      if (layers.contours !== false && terrain.contourData && !(detailBounds && derivatives)) {
        if (!contourCache || contoursDataset !== dataset || contoursInterval !== interval) {
          contourCache = terrain.contourData(dataset, interval);
          contoursDataset = dataset;
          contoursInterval = interval;
        }
        for (const level of contourCache.lines ?? []) {
          const index = Math.round(level.level / interval) % 5 === 0;
          for (const points of level.lines) {
            routes.push({
              layer: "contours", width: index ? 1.35 : .82,
              color: layers.aerial ? "#faf4d7" : colors.contours,
              opacity: index ? .71 : .47, points
            });
          }
        }
      }
      if (layers.parcels !== false) {
        for (const points of dataset?.parcels ?? []) {
          routes.push({ layer: "parcels", color: layers.aerial ? "#e3bc98" : colors.parcels,
            width: 1.1, opacity: .65, points, closed: true, lift: .28 });
        }
        for (const points of dataset?.addressParcel ?? []) {
          routes.push({ layer: "parcels", color: layers.aerial ? "#e3bc98" : colors.parcels,
            width: 1.5, points, closed: true, lift: .32 });
        }
      }
      if (boundary?.length && layers.boundary !== false) {
        routes.push({ layer: "boundary", color: layers.aerial ? "#e7f3c6" : colors.boundary,
          width: 2.8, points: boundary, closed: true, dashed: true, lift: .55 });
      }
      for (const overlay of overlays) {
        if (overlay.layer && layers[overlay.layer] === false) continue;
        routes.push(overlay.layer === "transects" && layers.aerial ? { ...overlay, color: "#d6deff" } : overlay);
      }
      if (flowFallback && settings.flow) {
        for (const {points, width} of settings.flow.network.paths) {
          routes.push({ points, width: 5 + 3 * width, color: "#052c56" });
          routes.push({ points, width: 3 + 3 * width, color: "#19c7ff" });
        }
      }
      const geometry = window.LandformEngineeringScene.solids(mesh, routes);
      gl.bindBuffer(gl.ARRAY_BUFFER, solidBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, geometry, gl.DYNAMIC_DRAW);
      solidCount = geometry.length / 7;
      canvas.dataset.structureVertices = String(solidCount);
      const marks = makeStrokes(mesh, routes.filter(route => !(route.elevations && route.footprintWidth > 0 && ["dam","levee","riser","outlet"].includes(route.kind))), selection);
      gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, marks.strokes, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, markerBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, marks.markers, gl.DYNAMIC_DRAW);
      lineCount = marks.strokes.length / 14;
      markerCount = marks.markers.length / 14;
    }

    let visible = true;
    function cancelRequest() {
      detailGeneration++;
      clearTimeout(debounce);
      debounce = null;
      controller?.abort();
      controller = null;
      requestedKey = "";
    }

    function clearCache() {
      for (const record of cache.values()) record.close?.();
      cache.clear();
    }

    function refreshImagery(retireElevation = false) {
      if (!settings) return;
      // A choice is local. Preserve the installed elevation and camera, but
      // release both textures, the last rendered frame and any cached flow.
      detailPaused = true;
      cancelRequest();
      stopFlow();
      photoView = selected();
      groundStatus = "study";
      if (retireElevation && activeRecord?.elevation) {
        activeRecord = null;
        installMesh();
        // A hidden panel will not draw again until reopened.
        Object.assign(canvas.dataset, {
          lodElevation: "native", lodGroundStatus: groundStatus, lodSourceSpacing: mesh.sourceSpacing, lodMeshSpacing: mesh.spacing
        });
      }
      activeRecord = activeRecord?.elevation ? {bounds: activeRecord.bounds, elevation: activeRecord.elevation} : null;
      detailStatus = detailBounds ? "local" : "overview";
      uploadPhoto(null);
      clearCache();
      Object.assign(canvas.dataset, {
        lodImageWidth: 0, lodImageHeight: 0, lodImageBounds: "", imagePitch: "", lodStatus: detailStatus
      });
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      setPhoto(visible && !canvas.hidden ? photoAsset() : null, true);
      schedule();
    }

    function uploadPhoto(record) {
      if (!record?.image) {
        if (uploadedDetail) resetTexture(gl.TEXTURE2, detailTexture);
        uploadedDetail = null;
        return;
      }
      if (uploadedDetail?.record === record) return;
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, detailTexture);
      photoFilter();
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, record.image);
        uploadedDetail = gl.getError() === gl.NO_ERROR ?
          {record, width: record.image.width, height: record.image.height} : null;
      } catch {
        uploadedDetail = null;
      }
    }

    function updateFocus() {
      focusCount = 0;
      if (!settings.focus) return;
      const [x, y] = xy(settings.focus);
      const point = mesh.drape(x, y, Math.max(2.5, mesh.span * 0.0012));
      if (!point) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, focusBuffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        Float32Array.of(...point, ...point, 0, 0, 15, 0.1, ...colorParts("#127487", 1)),
        gl.DYNAMIC_DRAW
      );
      focusCount = 1;
    }

    function uploadWater() {
      const vertices = window.LandformEngineeringScene.water(mesh, settings.waterElevation);
      gl.bindBuffer(gl.ARRAY_BUFFER, waterBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW);
      waterCount = vertices.length / 7;
      canvas.dataset.waterVertices = String(waterCount);
    }

    function installMesh() {
      const { layers, boundary, overlays, interval, selection } = settings;
      mesh = detailBounds
        ? makeMesh(
            meshDataset,
            overview.bounds,
            !meshDataset && Boolean(layers.gap ?? true),
            settings.surfaceElevation,
            detailBounds,
            activeRecord,
            overview,
            detailIntervals
          )
        : overview;
      gl.bindBuffer(gl.ARRAY_BUFFER, meshBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.triangles, gl.STATIC_DRAW);
      uploadWater();
      updateObjects();
      setupStrokes(meshDataset, boundary, layers, overlays, interval, selection);
      updateFocus();
    }

    function applyWindow(bounds, record, status) {
      // A photo-only retry can replace an earlier, partial ground preview.
      const newGrid = String(detailBounds) !== String(bounds) ||
        (activeRecord?.elevation ?? null) !== (record?.elevation ?? null);
      detailBounds = bounds;
      activeRecord = record;
      detailStatus = status;
      // Diagnostics derive "refined" only from the installed grid. Keep
      // the request state separate while a cached preview is on screen.
      if (record?.elevation) canvas.dataset.previewOnly = "true";
      else if (!bounds || status === "local") groundStatus = "study";
      else if (groundStatus === "loading" && status !== "loading") groundStatus = "unavailable";
      // A progressive mosaic keeps painting into the same canvas. A late
      // grid must keep the first upload with its frozen credits and probe
      // until the final photo record supplies all three together.
      const samePreview = status === "loading" && record?.image && uploadedDetail?.record.image === record.image;
      if (!samePreview) uploadPhoto(settings.layers.aerial ? record : null);
      if (newGrid) installMesh();
      schedule();
    }

    async function readWindow(bounds, pixels, elevation, imagery, signal, onProgress, cached) {
      // The ground stays on its original single-window budget. In particular,
      // an imagery split must never trigger additional elevation reads.
      const dataset = meshDataset;
      const read = async options => window.LandformDetail.request(dataset, {bounds: bounds.slice(), ...options}, signal);
      const photoBounds = cached?.bounds ??
        window.LandformDetail.photoWindow?.(dataset, photoView, bounds, photoPixels) ?? bounds;
      const matches = (record, expected) => Array.isArray(record?.bounds) && record.bounds.length === 4 &&
        expected.every((value, i) => Number.isFinite(value) && value === record.bounds[i]);
      const validImage = entry => matches(entry, photoBounds) && entry.image?.width > 0 && entry.image.height > 0 &&
        entry.image.width <= photoPixels && entry.image.height <= photoPixels;
      // Install a validated elevation independently of slower photo tiles.
      // Later partial photos must not drop that same elevation.
      let grid = null, preview = null;
      const progress = entry => {
        if (!validImage(entry)) return;
        preview = {image: entry.image, degraded: true, replaced: entry.replaced,
          credits: entry.credits, contributors: entry.contributors, sample: entry.sample};
        onProgress({bounds, photoBounds, ...preview, elevation: grid});
      };
      const acceptGround = entry => {
        const g = entry?.elevation;
        if (matches(entry, bounds) && g && Number.isInteger(g.columns) && Number.isInteger(g.rows) &&
            g.columns > 0 && g.rows > 0 && g.columns <= pixels && g.rows <= pixels &&
            g.columns * g.rows === g.values?.length) {
          grid = g;
          if (imagery) onProgress({bounds, photoBounds, ...preview, elevation: grid});
        }
        return entry;
      };
      const [ground, picture] = await Promise.all([
        elevation ? read({pixels, elevation: true, imagery: false}).then(acceptGround).catch(() => null) : null,
        imagery ? read({bounds:photoBounds.slice(), pixels:photoPixels, elevation:false, imagery:true, display:true, cached,
          onProgress:progress}).catch(() => null) : null
      ]);
      const usable = validImage(picture);
      if (!usable) picture?.close?.();
      return {
        bounds,
        photoBounds,
        elevation: grid,
        image: usable ? picture.image : null,
        degraded: picture?.degraded,
        replaced: usable ? picture.replaced : undefined,
        credits: usable ? picture.credits : undefined,
        contributors: usable ? picture.contributors : undefined,
        sample: usable ? picture.sample : undefined,
        close() { ground?.close?.(); if (usable) picture.close?.(); }
      };
    }

    function trimCache() {
      // Count retained RGBA buffers independently of the GPU texture. Keep
      // only the current window when it has compact, selection-specific masks.
      let bytes = 0;
      // Each retained elevation is at most 1024² Float32 values. Retiring
      // the sole active 2048² RGBA crop here would close its live texture.
      const size = entry => entry.image ? entry.image.width * entry.image.height * 4 : 0;
      for (const entry of cache.values()) bytes += size(entry);
      while (cache.size > (photoView ? 1 : 5) || bytes > cacheLimit) {
        const oldest = cache.keys().next().value;
        const entry = cache.get(oldest);
        bytes -= size(entry);
        entry.close();
        cache.delete(oldest);
      }
    }

    function updateDetail(view) {
      if (detailPaused || !visible || canvas.hidden || document.hidden || canvas.closest("[hidden]")) return;
      const bounds = cameraWindow(view);
      if (!bounds) {
        if (requestedKey || detailBounds) {
          cancelRequest();
          applyWindow(null, null, "overview");
        }
        return;
      }
      const screen = Math.max(canvas.width, canvas.height);
      const pixels = screen >= 1024 && settings.layers.aerial ? 1024 : screen > 700 ? 768 : 512;
      const info = meshDataset?.detailSource;
      const photoInfo = photoView ?? info;
      const span = Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]);
      const elevation = Boolean(
        info?.elevationSpacing > 0 && info.elevationSpacing < meshDataset.spacing * 0.99 && span / 176 < meshDataset.spacing
      );
      const photoSpacing =
        photoInfo?.overviewImagerySpacing ??
        (imageWidth && imageHeight
          ? Math.max(meshDataset?.width / imageWidth, meshDataset?.height / imageHeight)
          : overview.span / 1024);
      const enabled = settings.layers.aerial && (!photoView || (photoView.url && photoView.request)) &&
        photoInfo?.imagerySpacing > 0;
      const refine = enabled && Math.max(photoInfo.imagerySpacing, span / photoPixels) < photoSpacing * 0.99;
      const cached = enabled && !refine
        ? window.LandformDetail?.cachedWindow?.(meshDataset, photoView, bounds, photoPixels) : null;
      const imagery = Boolean(refine || cached);
      const remote = (elevation || imagery) && typeof window.LandformDetail?.request === "function";
      const windowKey = bounds.join(",") + ":" + pixels + (cached ? ":local" : "");
      const key = windowKey + ":" + elevation + ":" + imagery;
      if (key === requestedKey) return;
      cancelRequest();
      requestedKey = key;
      const generation = detailGeneration;
      groundStatus = elevation && remote ? "loading" : "study";
      if (remote) detailStatus = "loading";
      debounce = setTimeout(async () => {
        debounce = null;
        const current = () => generation === detailGeneration && !stopped && visible &&
          !canvas.hidden && !canvas.closest("[hidden]") && selected() === photoView;
        if (!current()) return;
        const status = entry => (!entry.degraded && (!elevation || entry.elevation) && (!imagery || entry.image) ? "ready" : "partial");
        let record = cache.get(key);
        if (remote) {
          const cachedKey = [key, windowKey + ":true:true"].find(k => cache.has(k) && status(cache.get(k)) === "ready");
          if (cachedKey) {
            record = cache.get(cachedKey);
            cache.delete(cachedKey);
            cache.set(cachedKey, record);
            applyWindow(bounds, record, "ready");
            return;
          }
        }
        applyWindow(bounds, record ?? null, remote ? "loading" : "local");
        if (!remote) return;
        const request = new AbortController();
        controller = request;
        try {
          record = await readWindow(bounds, pixels, elevation, imagery, request.signal, partial => {
            if (current() && !request.signal.aborted) applyWindow(bounds, partial, "loading");
          }, cached);
          if (request.signal.aborted || !current()) {
            record?.close?.();
            return;
          }
          if (!record.image && !record.elevation) {
            record?.close?.();
            throw Error("Detail source returned an empty window.");
          }
          const grid = record.elevation;
          const previous = cache.get(key);
          cache.delete(key);
          cache.set(key, record);
          applyWindow(bounds, record, status(record));
          if (previous !== record) previous?.close?.();
          if (imagery && !uploadedDetail) detailStatus = elevation && grid ? "partial" : "fallback";
          trimCache();
        } catch {
          if (!request.signal.aborted && current()) applyWindow(bounds, null, "fallback");
        } finally {
          if (controller === request) controller = null;
        }
      }, 140);
    }

    function render(next) {
      if (next.restrictedOverlay || (next.layers?.aerial && window.LandformLandscape?.imageryView?.(next.dataset))) {
        canvas.dataset.previewOnly = "true";
      }
      // Survey depths always start at the measured ground. Never mix the
      // section with a modified engineering surface or its x-ray mode.
      if (next.landscape?.subsurface)
        next = {...next, scene: null, surfaceElevation: null, waterElevation: null, flow: null};
      else if (next.landscape?.groundwater)
        next = {...next, scene: null, surfaceElevation: null, waterElevation: null};
      const dataset = next.dataset ?? null;
      const { boundary, layers = {}, overlays = [], selection } = next;
      const interval = Number(next.interval) > 0 ? Number(next.interval) : 10;
      const strokeLayers = new Set(["boundary", "contours", "parcels", ...overlays.map(overlay => overlay.layer)]);
      const visibleStrokes =
        [...strokeLayers].filter(layer => layers[layer] !== false).join(",") + (layers.aerial ? ":photo" : ":relief");
      const bounds = viewBounds(dataset, boundary);
      const gap = !dataset; // Hatch visibility cannot restore missing heights.
      const key = bounds.join(",") + ":" + gap;
      const previous = settings;
      const propertyChanged = !overview || meshKey !== key || meshDataset !== dataset;
      const changedMesh = propertyChanged || previous.surfaceElevation !== next.surfaceElevation;
      if (propertyChanged || previous?.landscape?.reviewPins !== next.landscape?.reviewPins ||
          !next.landscape?.onPick || next.scene?.xray) clearPins();
      settings = { ...next, boundary, layers, overlays, interval, visibleStrokes };
      if (next.flow && !flowRenderer && !flowFallback) {
        try {
          flowRenderer = window.LandformLandscape.createFlowRenderer(gl, program, bind);
          delete canvas.dataset.flowFallback;
        } catch (error) {
          flowFallback = true;
          canvas.dataset.flowFallback = "true";
          console.warn("Using static drainage strokes on this WebGL device.", error);
        }
      }
      if (propertyChanged) {
        if (overview) {
          updateSlice(null);
          camera = { ...defaultView };
        }
        cancelRequest();
        uploadPhoto(null);
        clearCache();
        groundStatus = "study";
        detailBounds = activeRecord = null;
        detailStatus = "overview";
        detailPaused = false;
        meshKey = key;
        meshDataset = dataset;
        photoView = selected();
      }
      if (changedMesh) {
        overview = makeMesh(dataset, bounds, gap, next.surfaceElevation, null, null, propertyChanged ? null : overview);
        installMesh();
      } else {
        if (
          previous.boundary !== boundary ||
          previous.visibleStrokes !== visibleStrokes ||
          previous.overlays !== overlays ||
          previous.interval !== interval ||
          previous.selection !== selection ||
          (flowFallback && previous.flow?.network !== next.flow?.network)
        )
          setupStrokes(dataset, boundary, layers, overlays, interval, selection);
        if (previous.waterElevation !== next.waterElevation) uploadWater();
        if (previous.focus !== next.focus) updateFocus();
        updateObjects();
      }
      if (selected() !== photoView) refreshImagery();
      else setPhoto(photoAsset());
      schedule();
    }

    function maxZoom(view, rect) {
      if (!meshDataset?.live || !overview || slice) return 64;
      rect ??= canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return 64;
      // Fractional phone layouts must use the same projection when
      // handling input and reporting the limit after the next draw.
      if (!view) {
        const { width, height } = drawingSize(rect);
        view = projection(width / height);
      }
      const along = view.halfWidth * overview.span * camera.zoom;
      const across = view.halfHeight * overview.span * camera.zoom / Math.sin(camera.elevation);
      // Fit the oblique footprint at any heading, including the padding
      // and upward half-octave rounding used by cameraWindow.
      const padded = windowDiameterFactor * Math.SQRT2 * Math.hypot(along, across);
      const pitch = Math.max(2 * across / rect.height, padded / photoPixels);
      return window.LandformDetail?.zoomLimit?.(meshDataset, 64, pitch) ?? 64;
    }

    function zoom(factor) {
      if (!Number.isFinite(factor) || factor <= 0) return;
      detailPaused = false;
      camera.zoom = clamp(camera.zoom * factor, 0.62, Math.max(camera.zoom, maxZoom()));
      schedule();
    }

    function pan(dx, dy) {
      const { width, height } = canvas.getBoundingClientRect();
      if (!width || !height || !overview) return;
      detailPaused = false;
      const view = projection(width / height);
      const scale = (2 * view.halfWidth) / width,
        sin = Math.sin(camera.azimuth),
        cos = Math.cos(camera.azimuth);
      const vertical = dy / Math.sin(camera.elevation);
      const limitX = overview.width / (2 * overview.span),
        limitY = overview.height / (2 * overview.span);
      camera.panX = clamp(camera.panX + scale * (-dx * cos - vertical * sin), -limitX, limitX);
      camera.panY = clamp(camera.panY + scale * (dx * sin - vertical * cos), -limitY, limitY);
      schedule();
    }

    function reset() {
      cancelRequest();
      detailPaused = false;
      if (slice) faceSection(settings.landscape.subsurface);
      else camera = { ...defaultView };
      if (overview) applyWindow(null, null, "overview");
      schedule();
    }

    function setVisible(active) {
      visible = Boolean(active);
      if (!visible) {
        clearPins();
        wells?.hide();
        if (photoView) refreshImagery();
        else { stopFlow(); cancelRequest(); syncImageCredits(); }
      } else {
        if (photoView && selected() === photoView) setPhoto(photoAsset());
        schedule();
      }
    }

    function rotate(x, y) {
      detailPaused = false;
      camera.azimuth -= x;
      camera.elevation = clamp(camera.elevation + y, radians(17), radians(88));
      schedule();
    }

    const pointers = new Map();
    let tap = null;
    function startPointer(event) {
      if (event.button !== 0) return;
      pointers.set(event.pointerId, [event.clientX, event.clientY]);
      tap = pointers.size === 1 && (wells || settings?.landscape?.onPick || settings?.landscape?.subsurface?.onPick) && !event.shiftKey && !settings.scene?.xray
        ? { id: event.pointerId, x: event.clientX, y: event.clientY, dataset: meshDataset } : null;
      canvas.setPointerCapture(event.pointerId);
    }
    function movePointer(event) {
      const from = pointers.get(event.pointerId);
      if (!from) return;
      const point = [event.clientX, event.clientY];
      if (tap && !event.shiftKey && Math.hypot(point[0]-tap.x, point[1]-tap.y) <= 5) return;
      tap = null;
      pointers.set(event.pointerId, point);
      if (pointers.size === 1) {
        if (event.shiftKey) { pan(point[0]-from[0],point[1]-from[1]); return; }
        rotate((point[0] - from[0]) * .008, (from[1] - point[1]) * .007);
      } else if (pointers.size === 2) {
        const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)[1];
        const start = Math.hypot(from[0] - other[0], from[1] - other[1]);
        const end = Math.hypot(point[0] - other[0], point[1] - other[1]);
        if (start > 5 && end > 5) {
          const rect=canvas.getBoundingClientRect();
          const cx=(from[0]+other[0])/2-rect.left-rect.width/2;
          const cy=(from[1]+other[1])/2-rect.top-rect.height/2;
          const before=camera.zoom;
          zoom(end/start);
          const ratio=camera.zoom/before;
          pan((point[0]-from[0])/2+cx*(1-ratio),(point[1]-from[1])/2+cy*(1-ratio));
        }
      }
    }
    function releasePointer(event) {
      pointers.delete(event.pointerId);
      const start = tap;
      tap = null;
      if (!start || event.type !== "pointerup" || start.id !== event.pointerId || !pickView ||
          start.dataset !== meshDataset || event.shiftKey || Math.hypot(event.clientX-start.x, event.clientY-start.y)>5 ||
          !(wells || settings.landscape?.onPick || settings.landscape?.subsurface?.onPick) || settings.scene?.xray) return;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      if (slice) {
        const hit = slice.pick(pickView.matrix, pickView.ex,
          2*(event.clientX-rect.left)/rect.width-1, 1-2*(event.clientY-rect.top)/rect.height);
        if (hit) (settings.landscape.subsurface.onPick ?? settings.landscape.onPick)?.(...hit);
        return;
      }
      if (wells) {
        const id = wells.pick(event.clientX-rect.left, event.clientY-rect.top, event.pointerType==="touch");
        if (id !== undefined) return settings.landscape.groundwater.onPick(id);
      }
      if (!settings.landscape.onPick) return;
      let nearest = event.pointerType === "touch" ? 20 : 15, pin;
      for (const { cx, cy, point } of pinHits) {
        const distance = Math.hypot(event.clientX-rect.left-cx, event.clientY-rect.top-cy);
        if (distance < nearest) { nearest = distance; pin = point; }
      }
      if (pin) return settings.landscape.onPick(...pin);
      const point = objects?.pick(pickView.matrix, pickView.ex,
        2*(event.clientX-rect.left)/rect.width-1, 1-2*(event.clientY-rect.top)/rect.height);
      if (point && terrain.inside(...point, settings.boundary)) settings.landscape.onPick(...point);
    }

    function handleKey(event) {
      if (event.ctrlKey && event.key.startsWith("Arrow")) {
        const amount=48;
        const offsets={ArrowLeft:[amount,0],ArrowRight:[-amount,0],ArrowUp:[0,amount],ArrowDown:[0,-amount]};
        event.preventDefault(); pan(...offsets[event.key]); return;
      }
      const commands = {
        ArrowLeft: () => rotate(-.16, 0), ArrowRight: () => rotate(.16, 0),
        ArrowUp: () => rotate(0, .14), ArrowDown: () => rotate(0, -.14),
        "+": () => zoom(1.16), "=": () => zoom(1.16), "-": () => zoom(1 / 1.16),
        Home: reset
      };
      const command = commands[event.key];
      if (!command) return;
      event.preventDefault();
      command();
    }

    const wheelZoom = event => {
      event.preventDefault();
      const rect=canvas.getBoundingClientRect();
      const old=camera.zoom;
      zoom(Math.exp(-clamp(event.deltaY,-360,360)*.0015));
      const ratio=camera.zoom/old;
      pan((event.clientX-rect.left-rect.width/2)*(1-ratio),(event.clientY-rect.top-rect.height/2)*(1-ratio));
    };
    const listeners = [
      ["pointerdown", startPointer], ["pointermove", movePointer], ["pointerup", releasePointer],
      ["pointercancel", releasePointer], ["lostpointercapture", releasePointer], ["keydown", handleKey],
      ["wheel", wheelZoom, { passive: false }]
    ];
    for (const [name, handler, options] of listeners) canvas.addEventListener(name, handler, options);
    canvas.style.touchAction = "none";
    const observer = new ResizeObserver(schedule);
    observer.observe(canvas);
    function syncVisibility() {
      if (sliceNotice) sliceNotice.hidden = canvas.hidden;
      if (document.hidden || canvas.hidden || canvas.closest("[hidden]")) { stopFlow(); clearPins(); wells?.hide(); cancelRequest(); }
      else schedule();
    }
    const visibilityObserver=new MutationObserver(syncVisibility);
    visibilityObserver.observe(canvas,{attributes:true,attributeFilter:["hidden"]});
    const workspace=canvas.closest("#workspace");
    if (workspace) visibilityObserver.observe(workspace,{attributes:true,attributeFilter:["hidden"]});
    document.addEventListener("visibilitychange",syncVisibility);

    function destroy(clearFrame = false) {
      stopped = true;
      if (clearFrame && !gl.isContextLost()) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      }
      delete canvas.imageCredits;
      delete canvas.imageContributors;
      stopFlow();
      flowRenderer?.destroy();
      clearPins();
      window.cancelAnimationFrame(raf);
      observer.disconnect();
      cancelPhoto(); cancelRequest(); clearCache(); visibilityObserver.disconnect();
      document.removeEventListener("visibilitychange",syncVisibility);
      for (const [name, handler, options] of listeners) canvas.removeEventListener(name, handler, options);
      for (const buffer of [meshBuffer, indices, lineBuffer, markerBuffer, focusBuffer, solidBuffer, waterBuffer]) gl.deleteBuffer(buffer);
      gl.deleteTexture(photo);
      gl.deleteTexture(fieldTexture); gl.deleteTexture(detailTexture); gl.deleteTexture(reviewTexture);
      for (const info of [surface, line, solid]) gl.deleteProgram(info.handle);
      sliceStatus("");
      slice?.destroy();
      wells?.destroy();
      objects?.destroy();
    }

    return {
      supported: true, render, zoom, pan, setVisible, reset, rotate, destroy, refreshImagery,
      deferOnRestore: () => detailPaused || Boolean(photoView),
      groundCenter() {
        if (!visible || canvas.hidden || !overview || gl.isContextLost()) return;
        const point = cameraTargetXY();
        return contains(overview.bounds, ...point) ? point : undefined;
      },
      sampleImagery(x, y) {
        return visible && !canvas.hidden && settings?.layers.aerial && uploadedDetail && selected() === photoView ?
          activeRecord.sample?.(x, y) ?? "" : "";
      },
      focusAt(point) {
        if (!overview || !point?.every(Number.isFinite) || !contains(overview.bounds,...point)) return;
        detailPaused = false;
        const [x,,y] = overview.normalize(...point,overview.low);
        camera.panX = x; camera.panY = y; camera.zoom = Math.max(camera.zoom,2);
        schedule();
      },
      legendState: () => ({
        xray: Boolean(settings?.scene?.xray),
        slice: Boolean(slice),
        empty: Boolean(slice?.empty()),
        scene: settings?.landscape
      }),
      hasWater: () => waterCount > 0,
      reliefRange: () => overview?.hasElevation
        ? [overview.low, overview.low + Math.max(.0001, overview.relief) * overview.span] : undefined,
      getCamera: () => ({ ...camera }),
      setCamera: view => {
        detailPaused = false;
        camera = { ...defaultView, ...view };
        if (slice) {
          camera.panX = slice.frame().x;
          camera.panY = slice.frame().y;
        }
        schedule();
      }
    };
  }

  function create(canvas) {
    let renderer = connect(canvas);
    if (!renderer.supported) return renderer;
    let lastScene;
    let lastCamera;
    let recovering = false;
    let deferOnRestore = false, visible = true;

    function loseContext(event) {
      event.preventDefault();
      if (!renderer?.supported) return;
      lastCamera = renderer.getCamera();
      deferOnRestore = renderer.deferOnRestore();
      renderer.destroy();
      renderer = null;
      recovering = true;
      canvas.setAttribute("aria-busy", "true");
    }

    function restoreContext() {
      renderer = connect(canvas);
      recovering = false;
      canvas.removeAttribute("aria-busy");
      if (!renderer.supported) return;
      renderer.setVisible(visible);
      renderer.setCamera(lastCamera);
      if (lastScene) renderer.render(lastScene);
      if (deferOnRestore) renderer.refreshImagery();
    }

    canvas.addEventListener("webglcontextlost", loseContext);
    canvas.addEventListener("webglcontextrestored", restoreContext);
    return {
      get supported() { return recovering || Boolean(renderer?.supported); },
      render(scene) {
        lastScene = scene;
        renderer?.render(scene);
      },
      refreshImagery(retireElevation) {
        if (recovering) deferOnRestore = true;
        renderer?.refreshImagery?.(retireElevation);
      },
      groundCenter: () => renderer?.groundCenter?.(),
      sampleImagery: (x, y) => renderer?.sampleImagery?.(x, y) ?? "",
      zoom(factor) {
        renderer?.zoom(factor);
      },
      legendState: () => renderer?.legendState?.(),
      hasWater: () => Boolean(renderer?.hasWater?.()),
      reliefRange: () => renderer?.reliefRange?.(),
      setVisible(active) { visible = active; renderer?.setVisible(active); },
      focusAt(point) { renderer?.focusAt?.(point); },
      pan(dx,dy) { renderer?.pan(dx,dy); },
      rotate(azimuth, tilt) {
        renderer?.rotate(azimuth, tilt);
      },
      preset(name) {
        if (!renderer?.supported) return;
        const elevation = name === "above" ? radians(88) : defaultView.elevation;
        const azimuth = name === "oblique" ? defaultView.azimuth : 0;
        renderer.setCamera({ ...defaultView, azimuth, elevation });
      },
      reset(replaceStudy = false) {
        if (recovering) lastCamera = { ...defaultView };
        if (!replaceStudy) return renderer?.reset();
        // Map can replace a study without another 3D render. Retire all
        // buffers and auxiliary pickers together with the preserved frame.
        lastScene = undefined;
        deferOnRestore = false;
        for (const key of Object.keys(canvas.dataset)) if (key.startsWith("lod")) delete canvas.dataset[key];
        for (const key of ["imagePitch", "aerialStatus", "xray", "subsurface"]) delete canvas.dataset[key];
        if (renderer?.supported) {
          renderer.destroy(true);
          renderer = connect(canvas);
          renderer.setVisible(visible);
        }
      },
      destroy() {
        canvas.removeEventListener("webglcontextlost", loseContext);
        canvas.removeEventListener("webglcontextrestored", restoreContext);
        canvas.removeAttribute("aria-busy");
        renderer?.destroy();
        renderer = null;
        lastScene = null;
        recovering = false;
      }
    };
  }

  return { create };
})();
