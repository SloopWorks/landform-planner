// Classic script for the offline worksheet. Calibrations map the arbitrary
// reconstruction frame to original, unrectified OpenCV pixel centers. This
// module neither knows site coordinates nor adds any observations.
"use strict";
(() => {
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const sub = (a, b) => a.map((v, i) => v - b[i]);
  const mul = (a, k) => a.map((v) => v * k);
  const apply = (r, p) => r.map((row) => dot(row, p));
  const inverse = (r, p) => [0, 1, 2].map((i) => r[0][i] * p[0] + r[1][i] * p[1] + r[2][i] * p[2]);
  const norm = (a) => Math.hypot(...a);
  const unit = (a) => mul(a, 1 / norm(a));
  const angle = (a, b) => (Math.atan2(norm(cross(a, b)), Math.abs(dot(a, b))) * 180) / Math.PI;
  const vector = (v, n) => Array.isArray(v) && v.length === n && Array.from(v).every(Number.isFinite);
  const matrix = (m) => Array.isArray(m) && m.length === 3 && Array.from(m).every((v) => vector(v, 3));
  const record = (o) => o !== null && typeof o === "object" && !Array.isArray(o);
  const center = (c) => inverse(c.R, mul(c.t, -1));
  // Rotation about a fixed camera center can move -Rᵀt by a few units of
  // floating-point roundoff. That difference cannot establish a baseline.
  const separated = (a, b) => norm(sub(a, b)) > 64 * Number.EPSILON * Math.max(norm(a), norm(b));

  function valid(c) {
    if (
      !record(c) ||
      !matrix(c.K) ||
      !matrix(c.R) ||
      !vector(c.t, 3) ||
      !vector(c.size, 2) ||
      !vector(c.dist, 4)
    )
      return false;
    const {
      size: [w, h],
      K,
      R: [a, b, d],
      dist: [k, k2, p, q],
    } = c;
    return (
      [w, h].every((n) => Number.isInteger(n) && n > 0 && n <= 8192) &&
      w * h <= 16_000_000 &&
      [0, 1].every((i) => K[i][i] > 0 && K[i][i] < 1e6 && K[i][2] > -0.5 && K[i][2] < c.size[i] - 0.5) &&
      K[0][1] === 0 &&
      K[1][0] === 0 &&
      K[2][0] === 0 &&
      K[2][1] === 0 &&
      K[2][2] === 1 &&
      Math.abs(k) < 10 &&
      k2 === 0 &&
      p === 0 &&
      q === 0 &&
      Math.abs(norm(a) - 1) < 1e-6 &&
      Math.abs(norm(b) - 1) < 1e-6 &&
      Math.abs(dot(a, b)) < 1e-6 &&
      norm(sub(cross(a, b), d)) < 1e-6 &&
      Number.isFinite(norm(center(c)))
    );
  }

  // SIMPLE_RADIAL maps radius r to r + k*r^3. Only the increasing branch
  // through the optical axis is invertible. Do not guess past a fold.
  function undistort(rd, k) {
    if (!rd || !k) return rd;
    if (k < 0 && rd >= (2 / 3) * Math.sqrt(-1 / (3 * k))) return;
    let lo = 0,
      hi = k < 0 ? rd * 1.5 : rd;
    for (let i = 0; i < 56; i++) {
      const mid = (lo + hi) / 2;
      if (mid * (1 + k * mid * mid) < rd) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }
  function ray(c, uv) {
    if (!vector(uv, 2) || uv.some((n, i) => n < 0 || n >= c.size[i])) return;
    const [x, y] = uv.map((n, i) => (n - c.K[i][2]) / c.K[i][i]);
    const rd = Math.hypot(x, y),
      r = undistort(rd, c.dist[0]);
    if (!Number.isFinite(r)) return;
    const scale = rd ? r / rd : 1;
    return unit(inverse(c.R, [x * scale, y * scale, 1]));
  }
  function pixel(c, x, y) {
    const k = c.dist[0] * (x * x + y * y);
    if (1 + 3 * k <= 0) return;
    const uv = [c.K[0][2] + c.K[0][0] * x * (1 + k), c.K[1][2] + c.K[1][1] * y * (1 + k)];
    return uv.every(Number.isFinite) ? uv : undefined;
  }
  function project(c, relative) {
    const [x, y, z] = apply(c.R, relative);
    return z > 0 ? pixel(c, x / z, y / z) : undefined;
  }

  // Clip a chord in original pixel coordinates, retaining separate pieces
  // when lens distortion bends an epipolar curve across a border twice.
  function clip(a, b, size) {
    const d = sub(b, a);
    let lo = 0,
      hi = 1;
    for (let i = 0; i < 2; i++) {
      if (!d[i]) {
        if (a[i] < 0 || a[i] > size[i] - 1) return;
        continue;
      }
      const u = -a[i] / d[i],
        v = (size[i] - 1 - a[i]) / d[i];
      lo = Math.max(lo, Math.min(u, v));
      hi = Math.min(hi, Math.max(u, v));
    }
    if (hi <= lo) return;
    const at = (t) => a.map((x, i) => Math.max(0, Math.min(size[i] - 1, x + t * d[i])));
    return [at(lo), at(hi)];
  }

  function guide(source, target) {
    const eye = center(target);
    if (!separated(source.origin, eye)) return;
    const delta = sub(source.origin, eye);
    // In the target camera the source ray is b + lambda*d. In normalized
    // image coordinates its projection is a straight line q + t*e. Orient
    // e toward increasing lambda and keep positive depth in both cameras.
    const b = apply(target.R, unit(delta)),
      d = apply(target.R, source.dir);
    const [nx, ny, nz] = cross(b, d),
      n = Math.hypot(nx, ny);
    if (!(n > 1e-10) || (b[2] <= 0 && d[2] <= 0)) return;
    const e = [ny / n, -nx / n],
      q = mul([nx, ny], -nz / (n * n));
    const {
      size,
      K,
      dist: [k],
    } = target;
    const corners = size.map((s, i) => Math.max(K[i][2], s - 1 - K[i][2]) / K[i][i]);
    const radius = undistort(norm(corners), k) ?? Math.sqrt(-1 / (3 * k)) * (1 - 1e-9);
    const span = Math.sqrt(radius * radius - q[0] * q[0] - q[1] * q[1]);
    const coordinate = (p) => (p[0] * e[0] + p[1] * e[1]) / p[2];
    const start = Math.max(-span, b[2] > 0 ? coordinate(b) : -Infinity);
    const end = Math.min(span, d[2] > 0 ? coordinate(d) : Infinity);
    if (!(end > start)) return;
    // The second derivative of each distorted line is bounded by this
    // value. A chord of length h then deviates by at most M*h^2/8.
    const M = 8 * Math.abs(k) * radius * Math.max(K[0][0], K[1][1]);
    const steps = Math.max(1, Math.ceil((end - start) * Math.sqrt(M)));
    if (!(steps <= 1024)) return;
    const lines = [];
    let prev;
    for (let i = 0; i <= steps; i++) {
      const t = start + ((end - start) * i) / steps;
      const next = pixel(target, q[0] + t * e[0], q[1] + t * e[1]);
      const part = prev && next && clip(prev, next, size);
      if (part) {
        const last = lines.at(-1);
        if (last && norm(sub(last.at(-1), part[0])) < 1e-7) last.push(part[1]);
        else lines.push(part);
      }
      prev = next;
    }
    return lines.length ? lines : undefined;
  }

  // Same sum of perpendicular ray projectors as register.py. Work relative
  // to the first camera so a large reconstruction origin cancels out.
  function intersect(rows) {
    const A = [
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0],
      ],
      b = [0, 0, 0];
    for (const { dir, offset } of rows) {
      for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++) {
          const v = Number(i === j) - dir[i] * dir[j];
          A[i][j] += v;
          b[i] += v * offset[j];
        }
    }
    const adj = [cross(A[1], A[2]), cross(A[2], A[0]), cross(A[0], A[1])];
    const det = dot(A[0], adj[0]);
    if (!(det > 1e-12 * rows.length ** 3)) return;
    const point = mul(apply(adj, b), 1 / det);
    return point.every(Number.isFinite) ? point : undefined;
  }

  // Local screen sensitivity only. Move a single pick +/-1 px on either
  // axis. Report the largest target displacement among these trials.
  function sensitivity(rows, target, offset, point) {
    let maximum = 0;
    for (let j = 0; j < rows.length; j++) {
      const row = rows[j];
      for (const [dx, dy] of [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ]) {
        const dir = ray(row.c, [row.uv[0] + dx, row.uv[1] + dy]);
        if (!dir) return;
        const changed = rows.slice();
        changed[j] = { ...row, dir };
        const p = intersect(changed);
        if (!p || rows.some((r) => !project(r.c, sub(p, r.offset)))) return;
        const uv = project(target, sub(p, offset));
        if (!uv) return;
        maximum = Math.max(maximum, norm(sub(uv, point)));
      }
    }
    return maximum;
  }

  function evaluate(cameras, observations, targetName) {
    if (
      !record(cameras) ||
      !record(observations) ||
      typeof targetName !== "string" ||
      !Object.hasOwn(cameras, targetName) ||
      !valid(cameras[targetName])
    )
      return { reason: "Choose a calibrated original camera." };
    const target = cameras[targetName];
    const entries = Object.entries(observations);
    if (!entries.length || entries.length > 48)
      return { reason: "Choose 1–48 matching original photo picks." };
    const rows = [];
    let angleDeg = 0;
    for (const [name, uv] of entries) {
      const c = Object.hasOwn(cameras, name) && cameras[name];
      const dir = valid(c) && ray(c, uv);
      if (!dir) return { reason: "Check each original camera and image pick." };
      const origin = center(c),
        offset = rows.length ? sub(origin, rows[0].origin) : [0, 0, 0];
      for (const row of rows) {
        if (!separated(origin, row.origin)) return { reason: "Choose different camera positions." };
        angleDeg = Math.max(angleDeg, angle(dir, row.dir));
      }
      rows.push({ name, c, uv, dir, origin, offset });
    }
    const used = Object.hasOwn(observations, targetName);
    const result = {};
    function fallback(reason) {
      const lines = !used && guide(rows[0], target);
      if (lines) result.lines = lines;
      if (reason) result.reason = reason;
      else if (!lines) result.reason = "Choose a different view with a visible matching ray.";
      return result;
    }
    if (rows.length === 1) return fallback();
    result.angleDeg = angleDeg;
    const p = intersect(rows);
    if (!p) return fallback("Too little parallax. Choose more widely separated views.");
    const errors = [];
    for (const { name, c, uv, offset } of rows) {
      const reprojection = project(c, sub(p, offset));
      if (!reprojection)
        return {
          ...result,
          reason: "Check the picks. This feature cannot project in front of every source camera.",
        };
      errors.push([name, norm(sub(reprojection, uv))]);
    }
    result.errors = Object.fromEntries(errors);
    result.maxPx = Math.max(...errors.map(([, n]) => n));
    if (angleDeg <= 5) return fallback("Too little parallax. Choose more widely separated views.");
    if (result.maxPx > 3) return fallback("The picks disagree by more than 3 pixels. Recheck this feature.");
    if (used) return result;
    const offset = sub(center(target), rows[0].origin);
    const relative = sub(p, offset);
    const point = project(target, relative);
    if (!point || point.some((x, i) => x < 0 || x > target.size[i] - 1))
      return { ...result, reason: "This feature is outside the visible photo." };
    result.point = point;
    result.targetAngleDeg = Math.max(...rows.map((row) => angle(row.dir, unit(relative))));
    const shift = sensitivity(rows, target, offset, point);
    if (Number.isFinite(shift)) result.uncertaintyPx = shift;
    return result;
  }
  globalThis.OriginalMatching = Object.freeze({
    valid,
    match(cameras, observations, targetName) {
      try {
        return evaluate(cameras, observations, targetName);
      } catch {
        return { reason: "Check the camera data and original image picks." };
      }
    },
  });
})();
