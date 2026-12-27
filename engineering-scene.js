"use strict";

window.LandformEngineeringScene = (() => {
  // All horizontal positions, elevations, and dimensions arrive in model feet.
  function solids(mesh, routes) {
    const vertices = [];
    for (const route of routes) {
      const { points, elevations, kind, footprintWidth: width } = route;
      if (!points?.length || !elevations || !(width > 0)) continue;
      const bank = kind === "levee" || kind === "dam";
      if (!bank && !["pipe", "main", "lateral", "culvert", "riser", "outlet"].includes(kind)) continue;
      const hex = /^#[0-9a-f]{6}$/i.test(route.color) ? route.color : bank ? "#987647" : "#247983";
      const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
      function face(a, b, c, light) {
        if (!a || !b || !c) return;
        for (const p of [a, b, c]) vertices.push(...p, ...rgb.map((v) => Math.min(1, v * light)), 1);
      }
      const xy = (p) => (Array.isArray(p) ? p : [p.x, p.y]);
      if ((kind === "riser" || kind === "outlet") && points.length === 1) {
        const [x, y] = xy(points[0]),
          ground = mesh.drape(x, y, 0),
          base = Number.isFinite(route.baseElevation) ? route.baseElevation : elevations[0];
        if (!ground || !Number.isFinite(base)) continue;
        const top = Number.isFinite(route.topElevation)
          ? route.topElevation
          : ground[1] * mesh.span + mesh.low + 0.5;
        for (let k = 0; k < 8; k++) {
          const rim = (j, z) =>
            mesh.normalize(
              x + width * 0.5 * Math.cos((j * Math.PI) / 4),
              y + width * 0.5 * Math.sin((j * Math.PI) / 4),
              z,
            );
          face(rim(k, base), rim(k + 1, base), rim(k, top), 0.8);
          face(rim(k + 1, base), rim(k + 1, top), rim(k, top), 0.8);
          face(rim(k, top), rim(k + 1, top), mesh.normalize(x, y, top), 1.15);
        }
        continue;
      }
      for (let i = 1; i < points.length; i++) {
        const a = xy(points[i - 1]),
          b = xy(points[i]);
        const az = elevations[i - 1],
          bz = elevations[i];
        const dx = b[0] - a[0],
          dy = b[1] - a[1],
          len = Math.hypot(dx, dy);
        if (!len || !Number.isFinite(az) || !Number.isFinite(bz)) continue;
        const nx = -dy / len,
          ny = dx / len;
        const steps = Math.min(256, Math.max(1, Math.ceil(len / mesh.spacing)));
        function section(t) {
          const x = a[0] + t * dx,
            y = a[1] + t * dy,
            z = az + t * (bz - az);
          if (!mesh.drape(x, y, 0)) return null;
          const point = (offset, height) => mesh.normalize(x + nx * offset, y + ny * offset, height);
          if (bank) {
            const baseA = route.baseElevations?.[i - 1],
              baseB = route.baseElevations?.[i];
            return [-0.5, -0.15, 0.15, 0.5].map((v, j) => {
              if (j === 1 || j === 2) return point(width * v, z);
              return Number.isFinite(baseA) && Number.isFinite(baseB)
                ? point(width * v, baseA + t * (baseB - baseA))
                : mesh.drape(x + width * v * nx, y + width * v * ny, 0);
            });
          }
          return Array.from({ length: 9 }, (_, j) => {
            const angle = (j * Math.PI) / 4;
            return point((Math.cos(angle) * width) / 2, z + ((1 + Math.sin(angle)) * width) / 2);
          });
        }
        let last = section(0);
        for (let k = 1; k <= steps; k++) {
          const next = section(k / steps);
          if (last && next)
            for (let j = 1; j < next.length; j++) {
              const light = bank ? [0.76, 1.12, 0.93][j - 1] : 0.8 + 0.24 * Math.sin((j * Math.PI) / 4);
              face(last[j - 1], next[j - 1], next[j], light);
              face(last[j - 1], next[j], last[j], light);
            }
          last = next;
        }
      }
    }
    return new Float32Array(vertices);
  }
  const waterTint = [0.12, 0.56, 0.75, 0.55];
  function water(mesh, elevation) {
    if (!elevation) return new Float32Array(0);
    const { xs, ys } = mesh,
      vertices = [];
    let prior;
    for (let r = 0; r < ys.length; r++) {
      const y = ys[r];
      const row = xs.map((x) => {
        const z = elevation(x, y);
        return Number.isFinite(z) && mesh.drape(x, y, 0) ? mesh.normalize(x, y, z) : null;
      });
      if (prior)
        for (let c = 1; c < row.length; c++) {
          if (!mesh.drape((xs[c - 1] + xs[c]) / 2, (ys[r - 1] + y) / 2, 0)) continue;
          for (const tri of [
            [prior[c - 1], row[c - 1], prior[c]],
            [prior[c], row[c - 1], row[c]],
          ]) {
            if (tri.every(Boolean)) for (const p of tri) vertices.push(...p, ...waterTint);
          }
        }
      prior = row;
    }
    return new Float32Array(vertices);
  }
  const waterColor = "rgba(" + waterTint.map((v, i) => i === 3 ? v : Math.round(255 * v)).join(",") + ")";
  return { solids, water, waterColor };
})();
