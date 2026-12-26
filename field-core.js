"use strict";

window.LandformFieldCore = (() => {
  const terrain = window.LandformTerrain;
  const offsets = [
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
  ];
  function grid(site, around = false) {
    const { boundary, dataset } = site;
    const xs = boundary.map((p) => p[0]),
      ys = boundary.map((p) => p[1]);
    const width = Math.max(...xs) - Math.min(...xs),
      height = Math.max(...ys) - Math.min(...ys);
    const step = Math.max(
      dataset?.spacing || terrain.grid,
      Math.max(width, height) / 128,
    );
    const pad = around
      ? Math.ceil((0.3 * Math.max(width, height)) / step) * step
      : 0;
    const left = Math.min(...xs) - pad,
      top = Math.min(...ys) - pad;
    const cols = Math.ceil((width + pad * 2) / step),
      rows = Math.ceil((height + pad * 2) / step);
    const at = (x, y) =>
      terrain.inGap(x, y, dataset) ? NaN : terrain.ground(x, y, dataset);
    const cells = [],
      byIndex = new Array(cols * rows);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const x = left + (c + 0.5) * step,
          y = top + (r + 0.5) * step;
        const inside = terrain.inside(x, y, boundary);
        if (
          (!around && !inside) ||
          x < 0 ||
          y < 0 ||
          x > (dataset?.width ?? terrain.width) ||
          y > (dataset?.height ?? terrain.height)
        )
          continue;
        const z = at(x, y);
        if (Number.isFinite(z)) {
          const cell = { x, y, z, i: r * cols + c, inside };
          cells.push(cell);
          byIndex[cell.i] = cell;
        }
      }
    return { cells, byIndex, cols, rows, step, left, top, at, boundary };
  }

  function projection(p, a, b) {
    const dx = b[0] - a[0],
      dy = b[1] - a[1];
    const t = Math.max(
      0,
      Math.min(
        1,
        ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1),
      ),
    );
    return {
      distance: Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t),
      t,
    };
  }

  function neighbors(g, i) {
    const col = i % g.cols,
      row = Math.floor(i / g.cols);
    return offsets.map(([dc, dr]) =>
      col + dc >= 0 && col + dc < g.cols && row + dr >= 0 && row + dr < g.rows
        ? g.byIndex[(row + dr) * g.cols + col + dc]
        : undefined,
    );
  }

  function missingInterior(g, c, n) {
    const [dx, dy] = offsets[n];
    return terrain.inside(c.x + dx * g.step, c.y + dy * g.step, g.boundary);
  }

  function grade(g, slope, heading, ratio, splitLines = [], overrides = {}) {
    const groups = new Map();
    const zone = (x, y) =>
      splitLines
        .map(([a, b]) =>
          (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) > 0
            ? "1"
            : "0",
        )
        .join("");
    for (const c of g.cells) {
      const id = zone(c.x, c.y);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(c);
    }
    const planes = new Map();
    let cut = 0,
      fill = 0;
    const samples = [];
    for (const [id, cells] of groups) {
      const n = cells.length;
      const mean = (key) => cells.reduce((s, c) => s + c[key], 0) / n;
      const x0 = mean("x"),
        y0 = mean("y"),
        z0 = mean("z");
      const settings = overrides[id] || { slope, heading };
      let gx, gy;
      if (settings.slope === null) {
        let xx = 0,
          xy = 0,
          yy = 0,
          xz = 0,
          yz = 0;
        for (const c of cells) {
          const x = c.x - x0,
            y = c.y - y0,
            z = c.z - z0;
          xx += x * x;
          yy += y * y;
          xy += x * y;
          xz += x * z;
          yz += y * z;
        }
        const det = xx * yy - xy * xy;
        gx = det > 1e-9 ? (xz * yy - yz * xy) / det : 0;
        gy = det > 1e-9 ? (yz * xx - xz * xy) / det : 0;
      } else {
        const radians = (settings.heading * Math.PI) / 180;
        gx = (-settings.slope / 100) * Math.sin(radians);
        gy = (settings.slope / 100) * Math.cos(radians);
      }
      const residuals = cells.map(
        (c) => c.z - gx * (c.x - x0) - gy * (c.y - y0),
      );
      let low = Math.min(...residuals),
        high = Math.max(...residuals);
      for (let k = 0; k < 35; k++) {
        const mid = (low + high) / 2;
        let balance = 0;
        for (const v of residuals)
          balance += v > mid ? v - mid : (v - mid) * ratio;
        if (balance > 0) low = mid;
        else high = mid;
      }
      const base = (low + high) / 2;
      const design = (x, y) => base + gx * (x - x0) + gy * (y - y0);
      planes.set(id, {
        design,
        slope: 100 * Math.hypot(gx, gy),
        heading: ((Math.atan2(-gx, gy) * 180) / Math.PI + 360) % 360,
      });
      for (const c of cells) {
        const target = design(c.x, c.y),
          delta = target - c.z;
        cut += (Math.max(0, -delta) * g.step * g.step) / 27;
        fill += (Math.max(0, delta) * g.step * g.step) / 27;
        samples.push({ ...c, target, delta });
      }
    }
    return {
      samples,
      cut,
      fill,
      planes,
      zone,
      at: (x, y) => planes.get(zone(x, y))?.design(x, y) ?? NaN,
    };
  }

  // Visit the lowest open spill first. Each interior cell receives a downstream
  // parent that is already connected to an edge, including across level flats.
  function drainage(g, works = []) {
    const size = g.cols * g.rows,
      z = new Float64Array(size).fill(NaN),
      spill = new Float64Array(size).fill(NaN);
    const parent = new Int32Array(size).fill(-1),
      outlet = new Int32Array(size).fill(-1);
    const accum = new Float64Array(size),
      order = [],
      heap = [],
      links = new Map(),
      pipes = [],
      embankments = new Map();
    const nearest = (p) =>
      g.cells.reduce(
        (best, c) =>
          Math.hypot(c.x - p[0], c.y - p[1]) <
          Math.hypot(best.x - p[0], best.y - p[1])
            ? c
            : best,
        g.cells[0],
      );
    for (const c of g.cells) z[c.i] = c.z;
    for (const w of works) {
      if (!g.cells.length) break;
      const start = w.points[0],
        end = w.points.at(-1);
      if (w.kind === "culvert") {
        const a = nearest(start),
          b = nearest(end);
        if (a.i === b.i) continue;
        const inlet = g.at(...start) - w.depth;
        const outletInvert = g.at(...end) - w.outDepth;
        if (!Number.isFinite(inlet+outletInvert) || !(w.size > 0)) continue;
        const pipe = {from:a.i,to:b.i,inlet,outlet:outletInvert,diameter:w.size,riser:w.riser,
          crest:Math.max(inlet,outletInvert,w.riser > 0 ? g.at(...start)+w.riser : -Infinity),
          points:w.points,work:w};
        pipes.push(pipe);
        links.set(a.i,pipe);
      } else if (w.kind !== "drain") {
        const ground = w.points.map(point=>g.at(...point));
        if (!ground.every(Number.isFinite)) continue;
        const isDam = w.kind === "dam";
        const side = isDam ? w.side || 3 : 1;
        const crestSamples = ground.slice();
        if (isDam) for (let j = 1; j < w.points.length; j++) {
          const a = w.points[j-1], b = w.points[j];
          const steps = Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/g.step);
          for (let n = 1; n < steps; n++) {
            const height = g.at(a[0]+(b[0]-a[0])*n/steps,a[1]+(b[1]-a[1])*n/steps);
            if (Number.isFinite(height)) crestSamples.push(height);
          }
        }
        const crest = Math.min(...crestSamples)+w.depth;
        const beds = [];
        for (const z of ground) beds.push(Math.min(z-w.depth,beds.at(-1) ?? Infinity));
        // Respect the same centerline cross section in the map and runoff grid.
        const reach = w.width/2+w.depth*side+g.step/2;
        for (let j = 1; j < w.points.length; j++) {
          const a = w.points[j-1], b = w.points[j];
          const x0 = Math.max(0,Math.floor((Math.min(a[0],b[0])-reach-g.left)/g.step));
          const x1 = Math.min(g.cols-1,Math.floor((Math.max(a[0],b[0])+reach-g.left)/g.step));
          const y0 = Math.max(0,Math.floor((Math.min(a[1],b[1])-reach-g.top)/g.step));
          const y1 = Math.min(g.rows-1,Math.floor((Math.max(a[1],b[1])+reach-g.top)/g.step));
          for (let row = y0; row <= y1; row++) for (let col = x0; col <= x1; col++) {
            const c = g.byIndex[row*g.cols+col];
            if (!c) continue;
            const {distance,t} = projection([c.x,c.y],a,b);
            if (distance > reach) continue;
            const bank = Math.max(0,distance-w.width/2-g.step/2)/side;
            if (isDam) z[c.i] = Math.max(z[c.i],crest-bank);
            else z[c.i] = Math.min(z[c.i],beds[j-1]+(beds[j]-beds[j-1])*t+bank);
          }
        }
        if (isDam) embankments.set(w,crest);
      }
    }
    // Binary heap stores [spill elevation, cell, downstream].
    function push(item) {
      let i = heap.length;
      heap.push(item);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p][0] <= item[0]) break;
        heap[i] = heap[p];
        i = p;
      }
      heap[i] = item;
    }
    function pop() {
      const first = heap[0],
        last = heap.pop();
      if (heap.length) {
        let i = 0;
        while (i * 2 + 1 < heap.length) {
          let j = i * 2 + 1;
          if (j + 1 < heap.length && heap[j + 1][0] < heap[j][0]) j++;
          if (heap[j][0] >= last[0]) break;
          heap[i] = heap[j];
          i = j;
        }
        heap[i] = last;
      }
      return first;
    }
    const upstream = new Map();
    for (const {from,to,crest} of pipes) {
      if (!upstream.has(to)) upstream.set(to, []);
      upstream.get(to).push({from,crest});
      if (!upstream.has(from)) upstream.set(from, []);
      upstream.get(from).push({from:to,crest});
    }
    const unknownExits = new Set();
    for (const c of g.cells) {
      const edges = neighbors(g, c.i).map((n, j) =>
        n ? null : missingInterior(g, c, j) ? "gap" : "boundary",
      );
      if (edges.some(Boolean)) {
        push([z[c.i], c.i, -1]);
        if (edges.includes("gap") && !edges.includes("boundary"))
          unknownExits.add(c.i);
      }
    }
    const drains = new Map();
    for (const w of works.filter((w) => w.kind === "drain")) {
      const c = nearest(w.points[0]);
      if (c) {
        drains.set(c.i, w);
        push([z[c.i] + w.riser, c.i, -1]);
        unknownExits.delete(c.i);
      }
    }
    while (heap.length) {
      const [level, i, down] = pop();
      if (Number.isFinite(spill[i])) continue;
      spill[i] = level;
      parent[i] = down;
      outlet[i] = down < 0 ? i : outlet[down];
      order.push(i);
      accum[i] = g.step * g.step;
      for (const n of neighbors(g, i))
        if (n && !Number.isFinite(spill[n.i]))
          push([Math.max(level, z[n.i]), n.i, i]);
      for (const edge of upstream.get(i) || [])
        if (!Number.isFinite(spill[edge.from]))
          push([Math.max(level, edge.crest, z[edge.from]), edge.from, i]);
    }
    // On sloping surfaces follow the steepest lower filled neighbor. Equal
    // elevations retain the flood parent to keep flats draining without cycles.
    for (const i of order) {
      if ((upstream.get(i) || []).some(edge=>edge.from === parent[i]) || (parent[i] < 0 && drains.has(i))) {
        outlet[i] = parent[i] < 0 ? i : outlet[parent[i]];
        continue;
      }
      let steepest = 0;
      for (const n of neighbors(g, i))
        if (n) {
          const c = g.byIndex[i],
            fall = (spill[i] - spill[n.i]) / Math.hypot(c.x - n.x, c.y - n.y);
          if (fall > steepest) {
            steepest = fall;
            parent[i] = n.i;
          }
        }
      outlet[i] = parent[i] < 0 ? i : outlet[parent[i]];
    }
    for (let j = order.length - 1; j >= 0; j--) {
      const i = order[j];
      if (parent[i] >= 0) accum[parent[i]] += accum[i];
    }
    return { spill, parent, outlet, accum, z, links, pipes, drains, embankments, unknownExits };
  }

  const pondDirections = [0, 2, 4, 6];

  function nearestDamSide(point, segments) {
    let best = { distance:Infinity, side:0 };
    for (const [a, b] of segments) {
      const {distance} = projection(point, a, b);
      if (distance < best.distance) {
        const normal = (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]);
        best = {distance, side:Math.sign(normal)};
      }
    }
    return best;
  }

  // Find the lowest continuous path around a dam to its other side. The
  // elevation of the highest cell on that path is the sampled spill saddle.
  function damBypass(g, seed, zone, upstream, limit) {
    const count = g.cols * g.rows;
    const levels = new Float64Array(count).fill(Infinity);
    const previous = new Int32Array(count).fill(-1);
    const queue = [];
    function push(item) {
      let i = queue.length;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (queue[parent][0] <= item[0]) break;
        queue[i] = queue[parent];
        i = parent;
      }
      queue[i] = item;
    }
    function pop() {
      const item = queue[0];
      const end = queue.pop();
      if (queue.length) {
        let i = 0;
        let child = 1;
        while (child < queue.length) {
          if (child + 1 < queue.length && queue[child+1][0] < queue[child][0]) child++;
          if (queue[child][0] >= end[0]) break;
          queue[i] = queue[child];
          i = child;
          child = 2 * i + 1;
        }
        queue[i] = end;
      }
      return item;
    }
    levels[seed.i] = seed.z;
    push([seed.z, seed.i]);
    while (queue.length) {
      const [level, i] = pop();
      if (level > levels[i]) continue;
      if (zone[i] === -upstream) {
        const path = [];
        for (let j = i; j >= 0; j = previous[j]) path.push(g.byIndex[j]);
        path.reverse();
        const saddle = path.slice(0,-1).findLast(cell => cell.z === level) ?? path.at(-1);
        return {level, point:[saddle.x,saddle.y], path:path.slice(path.indexOf(saddle)).map(cell => [cell.x,cell.y])};
      }
      const adjacent = neighbors(g, i);
      for (const d of pondDirections) {
        const cell = adjacent[d];
        if (!cell || zone[cell.i] === 0) continue;
        const saddle = Math.max(level, cell.z);
        if (saddle > limit || saddle >= levels[cell.i]) continue;
        levels[cell.i] = saddle;
        previous[cell.i] = i;
        push([saddle, cell.i]);
      }
    }
    return null;
  }

  function pond(g, point, line, options) {
    const {depth, freeboard, topWidth, side, mode} = options;
    if (!g.cells.length || ![depth,freeboard,topWidth,side].every(Number.isFinite) || depth <= 0 || side <= 0) return null;
    const valley = mode === "valley";
    const segments = [];
    if (valley) {
      for (const part of clipRoute(line, g.boundary)) {
        for (let i = 1; i < part.length; i++) segments.push([part[i-1],part[i]]);
      }
    } else {
      for (let i = 0; i < g.boundary.length; i++) segments.push([g.boundary[i],g.boundary[(i+1)%g.boundary.length]]);
    }
    if (!segments.length) return null;
    const count = g.cols * g.rows;
    const areaPerCell = g.step ** 2;
    const zone = new Int8Array(count).fill(1);
    let upstream = 1;
    let seed;
    let reference = Infinity;
    let incompleteDam = false;
    const sampleSpacing = Math.max(.5,g.step/2);
    const axisSamples = segments.map(([a,b]) => {
      const count = Math.max(1,Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/sampleSpacing));
      return Array.from({length:count+1},(_,i) => {
        const x = a[0]+(b[0]-a[0])*i/count;
        const y = a[1]+(b[1]-a[1])*i/count;
        return {x,y,z:g.at(x,y)};
      });
    });
    if (valley) {
      for (const samples of axisSamples) for (const p of samples) {
        if (Number.isFinite(p.z)) reference = Math.min(reference, p.z);
        else incompleteDam = true;
      }
      const candidates = new Map();
      for (const c of g.cells) {
        const position = nearestDamSide([c.x,c.y], segments);
        zone[c.i] = position.distance > g.step * .76 ? position.side || 1 : 0;
        if (zone[c.i] === 0 || position.distance > g.step * 8) continue;
        const previous = candidates.get(zone[c.i]);
        if (!previous || c.z < previous.z) candidates.set(zone[c.i], c);
      }
      if (!Number.isFinite(reference) || !candidates.has(1) || !candidates.has(-1)) {
        return {failure:"The dam needs covered terrain on both sides. Move the alignment inside the mapped valley."};
      }
      const picked = point ? nearestDamSide(point, segments).side : 0;
      const inferred = candidates.get(1).z >= candidates.get(-1).z ? 1 : -1;
      upstream = options.upstream === -1 || options.upstream === 1 ? options.upstream : picked || inferred;
      seed = candidates.get(upstream);
    } else {
      // The selected point chooses a depression. Use the lowest connected
      // ground within the entered depth of that point as its depth reference.
      seed = point ? g.cells.reduce((nearest, c) =>
        Math.hypot(c.x-point[0],c.y-point[1]) < Math.hypot(nearest.x-point[0],nearest.y-point[1]) ? c : nearest,
      g.cells[0]) : g.cells.reduce((lowest,c) => c.z < lowest.z ? c : lowest);
      reference = seed.z;
    }

    function flood(start, level) {
      const included = new Set();
      const queue = [];
      let opens = false;
      let missing = false;
      if (start.z < level) { included.add(start.i); queue.push(start); }
      for (let i = 0; i < queue.length; i++) {
        const cell = queue[i];
        const adjacent = neighbors(g,cell.i);
        for (const d of pondDirections) {
          const next = adjacent[d];
          if (!next) {
            if (missingInterior(g,cell,d)) missing = true;
            else opens = true;
          } else if (zone[next.i] === upstream && next.z < level && !included.has(next.i)) {
            included.add(next.i);
            queue.push(next);
          }
        }
      }
      return {included,opens,missing};
    }
    if (!valley && point) {
      const selected = flood(seed, seed.z+depth);
      for (const i of selected.included) if (g.byIndex[i].z < seed.z) seed = g.byIndex[i];
      reference = seed.z;
    }
    const requested = reference + depth;
    const spill = valley ? damBypass(g, seed, zone, upstream, requested) : null;
    const water = spill ? Math.min(requested,spill.level) : requested;
    if (water <= Math.max(reference,seed.z) + .01) {
      return {
        failure:spill ? "Water bypasses the dam before it can be held. Extend the alignment onto higher ground."
          : "At this depth the pool does not reach the chosen side of the dam.",
        spill, upstream,
      };
    }
    const crest = water + freeboard;
    const {included,opens,missing} = flood(seed,water);
    const volume = [...included].reduce((total,i) => total+(water-g.byIndex[i].z)*areaPerCell,0);
    const minimum = [...included].reduce((z,i) => Math.min(z,g.byIndex[i].z),water);

    function wetNear(x,y) {
      const col = Math.floor((x-g.left)/g.step), row = Math.floor((y-g.top)/g.step);
      for (let r = Math.max(0,row-2); r <= Math.min(g.rows-1,row+2); r++) {
        for (let c = Math.max(0,col-2); c <= Math.min(g.cols-1,col+2); c++) {
          const cell = g.byIndex[r*g.cols+c];
          if (cell && included.has(cell.i) && Math.hypot(x-cell.x,y-cell.y) <= 1.8*g.step) return true;
        }
      }
      return false;
    }

    const designSegments = [];
    const damRoutes = [];
    let length = 0;
    let maxHeight = 0;
    let earth = 0;
    for (const arc of axisSamples) {
      let run = null;
      for (let i = 1; i < arc.length; i++) {
        const a = arc[i-1], b = arc[i];
        if (!Number.isFinite(a.z+b.z)) {
          if (valley || wetNear((a.x+b.x)/2,(a.y+b.y)/2)) incompleteDam = true;
          run = null;
          continue;
        }
        if (!valley && !wetNear((a.x+b.x)/2,(a.y+b.y)/2)) { run = null; continue; }
        const ah = crest-a.z, bh = crest-b.z;
        if (Math.max(ah,bh) <= 0) { run = null; continue; }
        const start = ah < 0 ? ah/(ah-bh) : 0;
        const end = bh < 0 ? ah/(ah-bh) : 1;
        const begin = [a.x+(b.x-a.x)*start,a.y+(b.y-a.y)*start];
        const finish = [a.x+(b.x-a.x)*end,a.y+(b.y-a.y)*end];
        const distance = Math.hypot(finish[0]-begin[0],finish[1]-begin[1]);
        if (!(distance > .00001)) continue;
        const fromHeight = Math.max(0,ah), toHeight = Math.max(0,bh);
        const height = Math.max(fromHeight,toHeight);
        const fill = distance * (topWidth*(fromHeight+toHeight)/2 + side*(fromHeight**2+fromHeight*toHeight+toHeight**2)/3);
        if (!run || start > 0) {
          run = {points:[begin],length:0,maxHeight:0,earth:0};
          damRoutes.push(run);
        }
        // All stations on this arc are collinear. The start and end define the geometry.
        run.points[1] = finish;
        run.length += distance;
        run.maxHeight = Math.max(run.maxHeight,height);
        run.earth += fill;
        length += distance;
        maxHeight = Math.max(maxHeight,height);
        earth += fill;
        if (end < 1) run = null;
      }
    }
    for (const run of damRoutes) designSegments.push(run.points);
    const heights = new Float64Array(count).fill(NaN);
    for (const c of g.cells) heights[c.i] = c.z;
    const reach = topWidth/2 + side*maxHeight;
    for (const [a,b] of designSegments) {
      const left = Math.max(0,Math.floor((Math.min(a[0],b[0])-reach-g.left)/g.step));
      const right = Math.min(g.cols-1,Math.floor((Math.max(a[0],b[0])+reach-g.left)/g.step));
      const top = Math.max(0,Math.floor((Math.min(a[1],b[1])-reach-g.top)/g.step));
      const bottom = Math.min(g.rows-1,Math.floor((Math.max(a[1],b[1])+reach-g.top)/g.step));
      for (let row = top; row <= bottom; row++) for (let col = left; col <= right; col++) {
        const c = g.byIndex[row*g.cols+col];
        if (!c) continue;
        const sideHeight = crest - Math.max(0,projection([c.x,c.y],a,b).distance-topWidth/2)/side;
        heights[c.i] = Math.max(heights[c.i],sideHeight);
      }
    }
    return {
      included, heights, water, crest, opens, missing:missing||incompleteDam,
      area:included.size*areaPerCell, volume, earth, length, maxHeight,
      reference, requested, spill, upstream, seed:[seed.x,seed.y],
      averageDepth:volume/(included.size*areaPerCell), maxDepth:water-minimum,
      damRoutes:damRoutes.map((run,index) => ({
        points:run.points, color:"#8c512e", width:3, name:"Dam reach "+(index+1),
        properties:{kind:"dam",reach_id:index+1,crest_ft:crest,freeboard_ft:freeboard,length_ft:run.length,max_ht_ft:run.maxHeight,earth_yd3:run.earth/27,water_ft:water},
      })),
    };
  }
  function clipRoute(points, boundary) {
    const result = [];
    let part = [];
    for (let j = 1; j < points.length; j++) {
      const a = points[j - 1],
        b = points[j],
        dx = b[0] - a[0],
        dy = b[1] - a[1];
      if (!Number.isFinite(dx + dy))
        throw Error("Invalid geographic coordinate in the imported geometry.");
      const cuts = [0, 1];
      boundary.forEach((c, i) => {
        const d = boundary[(i + 1) % boundary.length],
          ex = d[0] - c[0],
          ey = d[1] - c[1],
          det = dx * ey - dy * ex;
        if (Math.abs(det) < 1e-10) return;
        const cx = c[0] - a[0],
          cy = c[1] - a[1],
          t = (cx * ey - cy * ex) / det,
          u = (cx * dy - cy * dx) / det;
        if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
      });
      cuts.sort((a, b) => a - b);
      const xy = (t) => [a[0] + t * dx, a[1] + t * dy];
      for (let k = 1; k < cuts.length; k++) {
        if (cuts[k] - cuts[k - 1] < 1e-10) continue;
        if (terrain.inside(...xy((cuts[k] + cuts[k - 1]) / 2), boundary)) {
          if (!part.length) part.push(xy(cuts[k - 1]));
          part.push(xy(cuts[k]));
        } else if (part.length) {
          result.push(part);
          part = [];
        }
      }
    }
    if (part.length) result.push(part);
    return result;
  }
  return { grid, grade, drainage, pond, projection, neighbors, clipRoute };
})();
