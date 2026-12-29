// Advisory screen-space hints only. Never infer a physical feature type, height,
// pose or an accepted landmark from these scores. All image buffers are local.
type Hint = { x: number; y: number; score: number };
type Gray = { width: number; height: number; pixels: Int16Array };

function luminance({ width, height, data }: ImageData): Gray | undefined {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 12 ||
    height < 12 ||
    width > 8192 ||
    height > 8192 ||
    width * height > 2_097_152 ||
    data.length !== width * height * 4 ||
    data.BYTES_PER_ELEMENT !== 1
  )
    return;
  const pixels = new Int16Array(width * height);
  for (let i = 0, j = 0; i < pixels.length; i++, j += 4)
    pixels[i] = data[j + 3] < 240 ? -1 : (77 * data[j] + 150 * data[j + 1] + 29 * data[j + 2]) >> 8;
  return { width, height, pixels };
}

// The smaller eigenvalue of the structure tensor measures how much contrast
// remains in the weakest direction. Reject an otherwise strong straight edge.
function strength(xx: number, yy: number, xy: number) {
  return (xx + yy - Math.sqrt((xx - yy) ** 2 + 4 * xy * xy)) / 2;
}

// Intersect the local edge tangents to remove the box filter's inward offset.
function refine(image: Gray, x: number, y: number, score: number): Hint | undefined {
  const { width: w, pixels: p } = image;
  let xx = 0,
    xy = 0,
    yy = 0,
    bx = 0,
    by = 0;
  for (let v = -4; v <= 4; v++)
    for (let u = -4; u <= 4; u++) {
      const i = (y + v) * w + x + u;
      if ((p[i] | p[i - 1] | p[i + 1] | p[i - w] | p[i + w]) < 0) return;
      const dx = p[i + 1] - p[i - 1],
        dy = p[i + w] - p[i - w];
      xx += dx * dx;
      xy += dx * dy;
      yy += dy * dy;
      const projection = u * dx + v * dy;
      bx += projection * dx;
      by += projection * dy;
    }
  const det = xx * yy - xy * xy;
  if (det <= 0) return;
  const du = (yy * bx - xy * by) / det,
    dv = (xx * by - xy * bx) / det;
  if (du * du + dv * dv > 9) return;
  return { x: x + 0.5 + du, y: y + 0.5 + dv, score: Math.sqrt(score / 25) / 255 };
}

/** Distributed Shi–Tomasi candidates. Coordinates use top-left image edges
 * and pixel centers at half units. Scores rank contrast, not reliability. */
export function corners(image: ImageData, limit = 70): Hint[] {
  if (!Number.isFinite(limit) || limit < 1) return [];
  limit = Math.min(128, Math.floor(limit));
  const frame = luminance(image);
  if (!frame) return [];
  const { width: w, height: h, pixels: p } = frame;
  const spacing = Math.sqrt((w * h) / limit);
  const cell = Math.max(6, Math.floor(spacing / 5)),
    cols = Math.ceil(w / cell);
  const scores = new Int32Array(cols * Math.ceil(h / cell));
  const indices = new Int32Array(scores.length);
  // Rolling five-row sums avoid allocating three full-frame tensor planes.
  const a = new Int32Array(w),
    b = new Int32Array(w),
    c = new Int32Array(w);
  function row(y: number, sign: number) {
    for (let x = 1, i = w * y + x; x < w - 1; x++, i++) {
      const dx = p[i + 1] - p[i - 1],
        dy = p[i + w] - p[i - w];
      a[x] += sign * dx * dx;
      b[x] += sign * dy * dy;
      c[x] += sign * dx * dy;
    }
  }
  for (let y = 3; y <= 7; y++) row(y, 1);
  for (let y = 5; y < h - 5; y++) {
    if (y > 5) {
      row(y - 3, -1);
      row(y + 2, 1);
    }
    let xx = 0,
      yy = 0,
      xy = 0;
    const start = Math.floor(y / cell) * cols;
    for (let x = 0; x < w - 3; x++) {
      xx += a[x + 2];
      yy += b[x + 2];
      xy += c[x + 2];
      if (x < 5) continue;
      xx -= a[x - 3];
      yy -= b[x - 3];
      xy -= c[x - 3];
      if (x >= w - 5 || xx < 1600 || yy < 1600) continue;
      const j = start + Math.floor(x / cell);
      const score = strength(xx, yy, xy);
      if (score >= 1600 && score > scores[j]) {
        scores[j] = score;
        indices[j] = y * w + x;
      }
    }
  }
  const candidates: Hint[] = [];
  indices.forEach((i, j) => {
    if (!i) return;
    const point = refine(frame, i % w, Math.floor(i / w), scores[j]);
    if (point) candidates.push(point);
  });
  // Favour a spread of strong points. A row of identical roof tiles should
  // not fill the panel before we have considered the opposite side.
  const result: Hint[] = [];
  const distances = new Float64Array(candidates.length).fill(Infinity);
  const minDistance = Math.max(6, spacing * 0.22) ** 2;
  while (result.length < limit) {
    let best = 0,
      index = -1;
    const last = result.at(-1);
    for (let i = 0; i < candidates.length; i++) {
      const p = candidates[i];
      if (last) distances[i] = Math.min(distances[i], (p.x - last.x) ** 2 + (p.y - last.y) ** 2);
      if (distances[i] < minDistance) continue;
      const weighted = p.score / (1 + (spacing * spacing) / distances[i]);
      if (weighted > best) {
        best = weighted;
        index = i;
      }
    }
    if (index === -1) break;
    result.push(candidates[index]);
  }
  return result;
}

const radius = 12; // a 25 × 25 neighborhood in image pixels
function template(frame: Gray, x: number, y: number) {
  const { width: w, height: h, pixels: p } = frame;
  if (x < radius || y < radius || x >= w - radius || y >= h - radius) return;
  let xx = 0,
    xy = 0,
    yy = 0;
  for (let v = -6; v <= 6; v++)
    for (let u = -6; u <= 6; u++) {
      const i = (y + v) * w + x + u;
      const dx = p[i + 1] - p[i - 1],
        dy = p[i + w] - p[i - w];
      xx += dx * dx;
      yy += dy * dy;
      xy += dx * dy;
    }
  if (strength(xx, yy, xy) < 169 * 16) return;
  const patch = new Int16Array((2 * radius + 1) ** 2);
  let i = 0;
  for (let v = -radius; v <= radius; v++)
    for (let u = -radius; u <= radius; u++) {
      const n = p[(y + v) * w + x + u];
      if (n < 0) return;
      patch[i++] = n;
    }
  return patch;
}

// Zero-mean normalized cross correlation cancels a uniform exposure change.
// Use a sparse grid to shortlist locations, then check all pixels at each peak.
function matcher(patch: Int16Array, target: Gray, step: number) {
  const { width: w, pixels: p } = target;
  const n = ((2 * radius) / step + 1) ** 2;
  const weights = new Float32Array(n),
    offsets = new Int32Array(n);
  let i = 0,
    sum = 0,
    ss = 0;
  for (let v = -radius; v <= radius; v += step)
    for (let u = -radius; u <= radius; u += step) {
      const value = patch[(v + radius) * (2 * radius + 1) + u + radius];
      sum += value;
      ss += value * value;
      weights[i] = value;
      offsets[i++] = v * w + u;
    }
  const variance = ss - (sum * sum) / n;
  if (variance < 36 * n) return;
  for (let j = 0; j < n; j++) weights[j] = (weights[j] - sum / n) / Math.sqrt(variance);
  return function score(x: number, y: number) {
    const center = y * w + x;
    let sum = 0,
      ss = 0,
      dot = 0;
    for (let i = 0; i < n; i++) {
      const gray = p[center + offsets[i]];
      if (gray < 0) return -1;
      sum += gray;
      ss += gray * gray;
      dot += gray * weights[i];
    }
    const variance = ss - (sum * sum) / n;
    return variance < 36 * n ? -1 : Math.min(1, dot / Math.sqrt(variance));
  };
}

function search(source: Gray, x: number, y: number, target: Gray, tx: number, ty: number, range: number) {
  const patch = template(source, x, y);
  if (!patch) return;
  const coarse = matcher(patch, target, 3),
    fine = matcher(patch, target, 1);
  if (!coarse || !fine) return;
  const left = Math.max(radius, tx - range),
    top = Math.max(radius, ty - range);
  const right = Math.min(target.width - 1 - radius, tx + range),
    bottom = Math.min(target.height - 1 - radius, ty + range);
  const peaks: Hint[] = [];
  for (let t = top; t <= bottom; t += 8)
    for (let l = left; l <= right; l += 8) {
      let best = 0.55,
        x = l,
        y = t;
      for (let v = t; v <= Math.min(t + 7, bottom); v++)
        for (let u = l; u <= Math.min(l + 7, right); u++) {
          const score = coarse(u, v);
          if (score > best) {
            best = score;
            x = u;
            y = v;
          }
        }
      if (best > 0.55) peaks.push({ x, y, score: best });
    }
  peaks.sort((a, b) => b.score - a.score);
  const refined: Hint[] = [];
  for (const p of peaks.slice(0, 16)) {
    let best = 0,
      x = p.x,
      y = p.y;
    for (let v = Math.max(top, p.y - 2); v <= Math.min(bottom, p.y + 2); v++)
      for (let u = Math.max(left, p.x - 2); u <= Math.min(right, p.x + 2); u++) {
        const score = fine(u, v);
        if (score > best) {
          best = score;
          x = u;
          y = v;
        }
      }
    refined.push({ x, y, score: best });
  }
  refined.sort((a, b) => b.score - a.score);
  const first = refined[0];
  if (!first || first.score < 0.84) return;
  if (refined.some((p) => first.score - p.score < 0.07 && (p.x - first.x) ** 2 + (p.y - first.y) ** 2 > 16))
    return;
  return first;
}

// Match in a common raster when stops differ only in resolution. Keep the
// same top-left origin in both directions and leave missing samples unknown.
function downsample(frame: Gray, { width, height }: Gray): Gray {
  const pixels = new Int16Array(width * height);
  const w = frame.width,
    p = frame.pixels;
  for (let y = 0; y < height; y++) {
    const sy = ((y + 0.5) * frame.height) / height - 0.5,
      v = Math.floor(sy),
      dy = sy - v;
    for (let x = 0; x < width; x++) {
      const sx = ((x + 0.5) * w) / width - 0.5,
        u = Math.floor(sx),
        dx = sx - u,
        i = v * w + u;
      const a = p[i],
        b = p[i + 1],
        c = p[i + w],
        d = p[i + w + 1];
      pixels[y * width + x] =
        (a | b | c | d) < 0
          ? -1
          : Math.round(((1 - dx) * a + dx * b) * (1 - dy) + ((1 - dx) * c + dx * d) * dy);
    }
  }
  return { width, height, pixels };
}

/** Suggest a corresponding pixel in an adjacent, similarly scaled camera.
 * Repeated patterns, occlusions and matches that disagree in reverse are
 * discarded. A projection hint only narrows the search. Confirm manually. */
export function matchPatch(
  source: ImageData,
  x: number,
  y: number,
  target: ImageData,
  near?: { x: number; y: number },
): Hint | undefined {
  if (!(x >= 0 && y >= 0 && x < source.width && y < source.height)) return;
  const tx = near?.x ?? (x * target.width) / source.width,
    ty = near?.y ?? (y * target.height) / source.height;
  if (!(tx >= 0 && ty >= 0 && tx < target.width && ty < target.height)) return;
  let a = luminance(source),
    b = luminance(target);
  if (!a || !b) return;
  if (Math.abs((a.width * b.height) / (b.width * a.height) - 1) < 0.02) {
    if (a.width > b.width && a.height > b.height) a = downsample(a, b);
    else if (b.width > a.width && b.height > a.height) b = downsample(b, a);
  }
  x = (x * a.width) / source.width;
  y = (y * a.height) / source.height;
  const sx = Math.floor(x),
    sy = Math.floor(y),
    range = near ? 72 : 132;
  const next = search(
    a,
    sx,
    sy,
    b,
    Math.floor((tx * b.width) / target.width),
    Math.floor((ty * b.height) / target.height),
    range,
  );
  if (!next) return;
  const back = search(b, next.x, next.y, a, sx, sy, range);
  if (!back || Math.hypot(back.x - sx, back.y - sy) > 1.5) return;
  return {
    x: ((next.x + (x - sx)) * target.width) / b.width,
    y: ((next.y + (y - sy)) * target.height) / b.height,
    score: Math.min(next.score, back.score),
  };
}
