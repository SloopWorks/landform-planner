"use strict";

window.LandformEarthworks = (() => {
  const core = window.LandformFieldCore,
    terrain = window.LandformTerrain;
  const btn = (id, label) =>
    '<button type="button" class="button" data-act="' +
    id +
    '">' +
    label +
    "</button>";
  const num = (id, label, value, min, max, step) =>
    "<label>" +
    label +
    '<input data-key="' +
    id +
    '" type="number" value="' +
    value +
    '" min="' +
    min +
    '" max="' +
    max +
    '" step="' +
    step +
    '"></label>';
  const sel = (id, label, choices) =>
    "<label>" +
    label +
    '<select data-key="' +
    id +
    '">' +
    choices
      .map(([k, v]) => '<option value="' + k + '">' + v + "</option>")
      .join("") +
    "</select></label>";
  const chk = (id, label, on = false) =>
    '<label class="ew-check"><input type="checkbox" data-key="' +
    id +
    '"' +
    (on ? " checked" : "") +
    ">" +
    label +
    "</label>";
  const metrics = '<p class="ew-output" role="status"></p>';
  const fmt = (x, d = 1) =>
    Number.isFinite(x)
      ? x.toLocaleString("en-US", { maximumFractionDigits: d })
      : "Unknown";
  const row = (...s) => '<div class="ew-row">' + s.join("") + "</div>";
  // Opacity encodes modeled values. Use the same functions in the raster
  // and its legend, including where the colors stop changing.
  const cutFill = { min:40, max:210, gain:55 };
  function gradeColor(delta) {
    const alpha = Math.min(cutFill.max, cutFill.min + cutFill.gain * Math.abs(delta));
    return delta < 0 ? [164, 77, 34, alpha] : [34, 120, 166, alpha];
  }
  function gradeLegend(U, rgba) {
    const cap = (cutFill.max - cutFill.min) / cutFill.gain;
    return {
      id:"field-grading", title:"Proposed cut and fill",
      ramp:[
        { at:0, color:rgba(gradeColor(-cap)), label:"≤" + U.format(-cap, "ft", 2) },
        { at:.5, color:rgba(gradeColor(-Number.EPSILON)) },
        { at:.5, color:rgba(gradeColor(0)), label:"0" },
        { at:1, color:rgba(gradeColor(cap)), label:"≥" + U.format(cap, "ft", 2) },
      ],
      note:"Brown shows cut (−), blue shows fill (+). Zero change is pale blue."
    };
  }
  const stormScale = { threshold:.00005, min:60, max:225, gain:310 };
  function stormColor(depth) {
    return [17, 104, 194, Math.min(stormScale.max, stormScale.min + Math.sqrt(depth) * stormScale.gain)];
  }
  function stormLegend(U, rgba, painted) {
    const cap = ((stormScale.max - stormScale.min) / stormScale.gain) ** 2;
    const low = stormScale.threshold;
    const section = { id:"field-storm", title:"Simulated surface depth" };
    const threshold = U.format(low * 12, "in", 4);
    if (!painted) return { ...section, note:"No modeled depth exceeds " + threshold + " at this minute." };
    // Sample more finely near zero, where the square-root curve is steep.
    return {
      ...section,
      ramp:Array.from({length:17}, (_, i) => {
        const at = i <= 8 ? i * i / 128 : i / 16, depth = low + (cap - low) * at;
        const label = !i ? ">" + threshold
          : i === 8 ? U.format(depth * 12, "in", 2) : i === 16 ? "≥" + U.format(cap * 12, "in", 2) : undefined;
        return { at, color:rgba(stormColor(depth)), label };
      }),
      note:"Blue deepens with the square root of water depth at the selected minute."
    };
  }
  const depression = [38, 131, 187, 170], depressionThreshold = .1;
  const basinColors = ["#168480", "#ca7f48", "#766eb8", "#4987a7", "#9c7641", "#aa6188", "#6a902d"].map(hex => {
    const rgb = parseInt(hex.slice(1), 16);
    return [rgb >> 16, (rgb >> 8) & 255, rgb & 255, 125];
  });
  const unknownOutlet = [95, 95, 95, 105];
  function basinLegend(count, hasGaps) {
    return (_units, rgba) => {
      const items = basinColors.slice(0, count).map((color, i) => {
        const groups = Math.ceil((count - i) / basinColors.length);
        return { color:rgba(color), label:groups === 1 ? "1 outlet group" : groups + " outlet groups" };
      });
      if (hasGaps) items.push({ color:rgba(unknownOutlet), label:"Unknown outlet at terrain gap" });
      return {
        id:"field-basins", title:"Modeled outlet groups", items,
        note:"Colors group land draining to nearby outlets. Colors repeat every " + basinColors.length + " groups."
      };
    };
  }
  const bank = [155, 100, 45, 150], bankThreshold = .1, pool = [27, 135, 184, 155];
  function bitmap(g, paint) {
    const canvas = document.createElement("canvas");
    canvas.width = g.cols;
    canvas.height = g.rows;
    const ctx = canvas.getContext("2d"),
      pixels = ctx.createImageData(g.cols, g.rows);
    let painted = false;
    for (const c of g.cells) {
      const rgba = paint(c);
      if (!rgba) continue;
      painted = true;
      pixels.data.set(rgba, c.i * 4);
    }
    ctx.putImageData(pixels, 0, 0);
    return {
      canvas, painted,
      href: canvas.toDataURL(),
      left: g.left,
      top: g.top,
      width: g.cols * g.step,
      height: g.rows * g.step,
    };
  }
  function contours(g, at, interval, color, name) {
    const bucket = new Map();
    for (const a of g.cells) {
      if (a.i % g.cols === g.cols - 1) continue;
      const cells = [
        a,
        g.byIndex[a.i + 1],
        g.byIndex[a.i + 1 + g.cols],
        g.byIndex[a.i + g.cols],
      ];
      if (cells.some((p) => !p)) continue;
      const values = cells.map((c) => at(c.x, c.y));
      if (values.some((v) => !Number.isFinite(v))) continue;
      for (
        let v = Math.ceil(Math.min(...values) / interval) * interval;
        v < Math.max(...values);
        v += interval
      ) {
        const hits = [];
        for (let k = 0; k < 4; k++) {
          const n = (k + 1) % 4;
          if (values[k] > v === values[n] > v) continue;
          const t = (v - values[k]) / (values[n] - values[k]);
          hits.push([
            cells[k].x + t * (cells[n].x - cells[k].x),
            cells[k].y + t * (cells[n].y - cells[k].y),
          ]);
        }
        if (hits.length >= 2) {
          const level = Math.round(v * 100) / 100;
          if (!bucket.has(level)) bucket.set(level, []);
          bucket.get(level).push(hits.slice(0, 2));
          if (hits.length === 4) bucket.get(level).push(hits.slice(2));
        }
      }
    }
    // Join adjacent marching-square edges into contour polylines.
    const routes = [],
      key = (p) => p.map((v) => v.toFixed(3)).join(",");
    for (const [level, segments] of bucket) {
      const ends = new Map();
      segments.forEach((s, i) =>
        s.forEach((p) => {
          const k = key(p);
          if (!ends.has(k)) ends.set(k, []);
          ends.get(k).push(i);
        }),
      );
      const used = new Set();
      for (let i = 0; i < segments.length; i++) {
        if (used.has(i)) continue;
        used.add(i);
        const points = [...segments[i]];
        for (let side = 0; side < 2; side++) {
          if (side) points.reverse();
          for (;;) {
            const k = key(points.at(-1)),
              j = ends.get(k)?.find((id) => !used.has(id));
            if (j === undefined) break;
            used.add(j);
            points.push(segments[j][key(segments[j][0]) === k ? 1 : 0]);
          }
        }
        routes.push({
          points,
          color,
          width: 1,
          legendLabel:name + " contours",
          legendInterval:interval,
          name: name + " " + level + " ft",
        });
      }
    }
    return routes;
  }

  // Keep the traced routes intact for inspection, print and GIS. The animated
  // layer represents surface flow only, so it must not follow a buried pipe,
  // cross missing terrain, or trace a filled depression as an open stream.
  function drainageChannels(water, threshold, sample = water.g.at, spacing = water.g.step) {
    const { g, accum, parent, spill, z, pipes } = water;
    const routes = [], taken = new Set();
    const order = g.cells
      .filter((c) => accum[c.i] >= threshold && parent[c.i] >= 0)
      .sort((a, b) => accum[a.i] - accum[b.i]);
    for (const c of order) {
      const points = [];
      let i = c.i;
      while (i >= 0 && !taken.has(i)) {
        taken.add(i);
        const v = g.byIndex[i];
        points.push([v.x, v.y]);
        i = parent[i];
      }
      if (i >= 0) points.push([g.byIndex[i].x, g.byIndex[i].y]);
      if (points.length > 1)
        routes.push({
          points,
          color: "#007aab",
          width: 1.8,
          name: "Flow path",
          legendLabel: "Potential drainage path",
          properties: { acres: accum[c.i] / 43560 },
        });
    }

    // Field cells can span many native DEM pixels. Test the original terrain
    // even on a fitted grading plane, which alone would bridge missing data.
    const subdivisions = 2 * Math.max(1, Math.ceil(g.step / spacing));
    function surfaceLink(network, i, j) {
      const from = g.byIndex[i], to = g.byIndex[j];
      if (!from || !to || from === to ||
          Math.max(Math.abs(from.x-to.x), Math.abs(from.y-to.y)) > g.step * 1.000001)
        return null;
      const a = [from.x, from.y], b = [to.x, to.y];
      for (let k = 1; k < subdivisions; k++) {
        const t = k / subdivisions;
        if (!Number.isFinite(sample(a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t))) return null;
      }
      if (core.clipRoute([a,b], g.boundary).length !== 1) return null;
      return { a, b, acres: network.accum[i] / 43560,
        partial: network.unknownExits.has(network.outlet[i]) };
    }
    const links = [];
    for (const {i} of order) {
      const j = parent[i];
      if (z[i] < z[j] || spill[i] > z[i] || spill[j] > z[j] ||
          pipes.some(p => (p.from === i && p.to === j) || (p.from === j && p.to === i))) continue;
      const link = surfaceLink(water, i, j);
      if (link) links.push(link);
    }

    // The storm model handles pipe transfers separately. Follow its surface
    // network and the actual transfer direction for the most recent minute.
    // Reuse link objects and the array itself while the visible set is stable.
    let channels, last = [];
    function stormLinks(state) {
      if (!channels) {
        const natural = water.surfaceNetwork ?? water;
        channels = [];
        for (const {i} of g.cells) {
          const j = natural.parent[i];
          if (j < 0 || natural.accum[i] < threshold) continue;
          const forward = surfaceLink(natural, i, j);
          if (forward) channels.push({i, j, forward, reverse: {...forward, a:forward.b, b:forward.a}});
        }
      }
      const next = [];
      for (const {i, j, forward, reverse} of channels) {
        if (state.sheetTo[i] === j) next.push(forward);
        else if (state.sheetTo[j] === i) next.push(reverse);
      }
      if (last.length !== next.length || next.some((link,i) => link !== last[i])) last = next;
      return last;
    }
    return { threshold, routes, links, stormLinks };
  }

  function stormModel(water, {intensity,infiltration,duration,center,radius,hold}) {
    if (![intensity,infiltration,duration,radius].every(Number.isFinite) || intensity < 0 ||
        intensity > 20 || infiltration < 0 || infiltration > 10 || duration < 1 || duration > 360 || radius <= 0)
      throw new RangeError("Enter a valid rain rate, infiltration, storm length and radius.");
    const {g,z,links,drains} = water;
    const natural = water.surfaceNetwork ?? water;
    const area = g.step*g.step;
    const horizon = Math.ceil(duration)+360;
    const cellByIndex = g.byIndex ?? Object.fromEntries(g.cells.map(c=>[c.i,c]));
    const rainyCells = g.cells.map(c=>!center || Math.hypot(c.x-center[0],c.y-center[1])<radius);
    const edges = [];
    const outletList = [];
    for (const c of g.cells) {
      const down = natural.parent[c.i];
      const dest = cellByIndex[down];
      if (dest) edges.push({from:c.i,to:down,distance:Math.hypot(c.x-dest.x,c.y-dest.y) || g.step});
      if (down < 0 || drains.has(c.i))
        outletList.push({i:c.i,unknown:natural.unknownExits.has(c.i),edge:down < 0,drain:drains.get(c.i)});
    }
    const pipes = (water.pipes ?? Array.from(links,([from,p])=>({...p,from}))).map(pipe=>{
      const diameter = pipe.diameter/12;
      const a = cellByIndex[pipe.from];
      const b = cellByIndex[pipe.to];
      const length = Math.hypot(a.x-b.x,a.y-b.y);
      return {...pipe,diameter,length,inlet:pipe.inlet ?? pipe.crest,outlet:pipe.outlet ?? pipe.crest,
        loss:1/.62**2+.035*length/diameter};
    });
    function initial() {
      return {
        minutes:0,depth:new Float64Array(z.length),out:0,unknown:0,rain:0,infiltrated:0,
        outletFlow:new Float64Array(outletList.length),outletPeaks:new Float64Array(outletList.length),
        pipeFlow:new Float64Array(pipes.length),pipePeaks:new Float64Array(pipes.length),
        pipeBackwater:new Uint8Array(pipes.length),
        sheetTo:new Int32Array(z.length).fill(-1),
      };
    }
    function copy(state) {
      return {...state,depth:state.depth.slice(),sheetTo:state.sheetTo.slice(),outletFlow:state.outletFlow.slice(),
        outletPeaks:state.outletPeaks.slice(),pipeFlow:state.pipeFlow.slice(),
        pipePeaks:state.pipePeaks.slice(),pipeBackwater:state.pipeBackwater.slice()};
    }
    let state = initial();
    let next = new Float64Array(z.length);
    const head = new Float64Array(z.length);
    const available = new Float64Array(z.length);
    const strongest = new Float64Array(z.length);
    const checkpoints = new Map();

    // Screen flow through a circular opening with tailwater head. Model the
    // partially submerged opening and a nominal length-dependent friction loss.
    function pipeRate(diameter,submergence,driving,loss) {
      if (diameter <= 0 || submergence <= 0 || driving <= 0) return 0;
      const r = diameter/2;
      const h = Math.min(diameter,submergence);
      const opening = r*r*Math.acos(1-h/r) - (r-h)*Math.sqrt(Math.max(0,h*(2*r-h)));
      return Math.max(0,opening)*Math.sqrt(64.348*driving/loss);
    }
    // A wide-sheet Manning approximation. Limit each transfer to local water
    // and to a fraction of the head imbalance to keep explicit steps stable.
    function sheetRate(depth,drop,distance) {
      return depth > 0 && drop > 0 ? 1.486/.04*g.step*depth**(5/3)*Math.sqrt(drop/distance) : 0;
    }
    function transfer(from,to,wanted,limit = Infinity) {
      const depth = Math.max(0,Math.min(available[from],wanted*60/area,limit));
      if (!depth) return 0;
      available[from] -= depth;
      next[from] -= depth;
      if (to >= 0) next[to] += depth;
      return depth*area/60;
    }

    function advance() {
      const rainFraction = Math.min(1,Math.max(0,duration-state.minutes));
      const precip = intensity*rainFraction/720;
      const loss = infiltration/720;
      for (const [index,c] of g.cells.entries()) {
        const rain = rainyCells[index] ? precip : 0;
        const gross = state.depth[c.i] + rain;
        const infiltrated = Math.min(gross,loss);
        const depth = gross - infiltrated;
        available[c.i] = next[c.i] = depth;
        head[c.i] = z[c.i]+depth;
        state.rain += rain*area;
        state.infiltrated += infiltrated*area;
      }
      for (const [index,pipe] of pipes.entries()) {
        const backwards = head[pipe.to] > head[pipe.from];
        const from = backwards ? pipe.to : pipe.from;
        const to = backwards ? pipe.from : pipe.to;
        const invert = backwards ? pipe.outlet : pipe.inlet;
        const control = Math.max(pipe.crest,head[to]);
        const driving = head[from]-control;
        const tailInvert = backwards ? pipe.inlet : pipe.outlet;
        const rate = pipeRate(pipe.diameter,head[from]-invert,driving,pipe.loss);
        const flow = transfer(from,to,rate,driving*.45);
        state.pipeFlow[index] = backwards ? -flow : flow;
        state.pipePeaks[index] = Math.max(state.pipePeaks[index],flow);
        state.pipeBackwater[index] = available[from] > .0001 && (head[to] > tailInvert+pipe.diameter || backwards) ? 1 : 0;
      }
      // Track the dominant surface transfer per cell without changing the
      // solver's water budget. Backwater may reverse an edge or split flow.
      strongest.fill(0.000001);
      state.sheetTo.fill(-1);
      for (const edge of edges) {
        const backwards = head[edge.to] > head[edge.from];
        const from = backwards ? edge.to : edge.from;
        const to = backwards ? edge.from : edge.to;
        const drop = head[from]-head[to];
        const depth = head[from]-Math.max(z[from],z[to]);
        if (depth <= 0 || drop <= 0) continue;
        const flow = transfer(from,to,sheetRate(depth,drop,edge.distance),Math.min(depth,drop*.45));
        if (flow > strongest[from]) {
          strongest[from] = flow;
          state.sheetTo[from] = to;
        }
      }
      for (const [index,outlet] of outletList.entries()) {
        const {i,unknown,drain} = outlet;
        if (drain) {
          const control = z[i]+(drain.riser || 0);
          const opening = (drain.size || drain.diameter) / 12;
          const excess = head[i]-control;
          state.outletFlow[index] = transfer(i,-1,pipeRate(opening,excess,excess,1/.62**2),excess);
        } else {
          const depth = Math.max(0,head[i]-Math.max(z[i],natural.spill[i]));
          state.outletFlow[index] = outlet.edge && !hold ? transfer(i,-1,sheetRate(depth,depth,g.step/2),depth) : 0;
        }
        const flow = state.outletFlow[index];
        state.outletPeaks[index] = Math.max(state.outletPeaks[index],flow);
        if (unknown) state.unknown += flow*60;
        else state.out += flow*60;
      }
      [state.depth,next] = [next,state.depth];
      state.minutes++;
      if (state.minutes % 30 === 0 && !checkpoints.has(state.minutes))
        checkpoints.set(state.minutes,copy(state));
    }
    function seek(target) {
      if (!Number.isFinite(target)) throw new RangeError("Choose a finite simulation time.");
      target = Math.min(horizon,Math.max(0,Math.round(target)));
      const checkpoint = 30*Math.floor(target/30);
      if (state.minutes > target || checkpoint > state.minutes && checkpoints.has(checkpoint)) {
        let saved = checkpoint;
        while (saved > 0 && !checkpoints.has(saved)) saved -= 30;
        state = saved ? copy(checkpoints.get(saved)) : initial();
      }
      while (state.minutes < target) advance();
      return state;
    }
    return {duration,horizon,seek,outlets:outletList,pipes};
  }

  // Integrate the sampled basin bottom in square-foot cells. With constant net
  // inflow, elapsed time is proportional to storage, while stage varies by basin shape.
  function pondFillCurve(g, pond) {
    const elevations = Array.from(pond.included, (i) => g.byIndex[i].z).sort(
      (a, b) => a - b,
    );
    const floor = elevations[0] ?? pond.water,
      area = g.step * g.step;
    const levels = [floor],
      volumes = [0];
    let count = 0,
      last = floor,
      volume = 0;
    for (const z of [...elevations, pond.water]) {
      if (z > last) {
        volume += (z - last) * count * area;
        levels.push(z);
        volumes.push(volume);
        last = z;
      }
      count++;
    }
    function interpolate(from, to, value) {
      if (value <= from[0]) return to[0];
      let lo = 0,
        hi = from.length - 1;
      if (value >= from[hi]) return to[hi];
      while (hi - lo > 1) {
        const mid = (hi + lo) >> 1;
        if (from[mid] <= value) lo = mid;
        else hi = mid;
      }
      return (
        to[lo] +
        ((to[hi] - to[lo]) * (value - from[lo])) / (from[hi] - from[lo])
      );
    }
    return {
      volume,
      floor,
      levelAt: (amount) => interpolate(volumes, levels, amount),
      storageAt: (level) => interpolate(levels, volumes, level),
    };
  }

  function mount(panels, api) {
    let site,
      active = "drainage",
      grade = null,
      water = null,
      pond = null,
      survey = [],
      gradeEdits = {},
      split = [],
      history = [],
      works = [],
      align = [],
      seed = null,
      pondSide = 0;
    let routes = {},
      storm = null,
      stormOpen = false,
      committedStormControls = {},
      fillOpen = false,
      curve = null,
      poolLevel = null,
      fillDuration = 120,
      staticStage = 100,
      rain = null,
      brushes = [],
      brushUndo = [],
      modified = null,
      rainPoint = null,
      runoffProbe = null,
      flowPath = null,
      flowDistance = 0,
      flowFollowing = false,
      flowFrame = 0,
      flowOutlets = [],
      drainageExport = [],
      cacheKey = "";
    const panel = (id) => panels[id],
      key = (id, k) => panel(id).querySelector('[data-key="' + k + '"]');
    const U = window.LandformFieldUnits;
    const value = (id, k) => key(id, k).value,
      number = (id, k) => U.read(key(id, k)),
      on = (id, k) => key(id, k).checked;
    const messages = new Map();
    const info = (id, msg) => {
      messages.set(id, msg);
      panel(id).querySelector(".ew-output").textContent =
        typeof msg === "function" ? msg() : msg;
    };
    const stat = (id) => panel(id).querySelector(".ew-output").textContent;
    function set(id, r, raster = null, elev = null, options = {}) {
      routes[id] = r;
      // Publish one coherent frame on every seek, including direction changes.
      api.setOverlay(id, r, { raster, elevation: elev, ...options });
      saveWork();
    }
    function draw(label, min, max, onDone) {
      api.draw({ label, min, max, onDone });
    }
    function baseGrid() {
      const g = api.getRawGrid();
      if (!brushes.length) return g;
      if (modified) return modified;
      let at = g.at;
      for (const b of brushes) {
        const before = at,
          polygon = Array.isArray(b.points) && b.points.length > 2;
        at = (x, y) => {
          const raw = before(x, y);
          if (!Number.isFinite(raw)) return raw;
          const d = polygon ? 0 : Math.hypot(x - b.center[0], y - b.center[1]);
          if (polygon ? !terrain.inside(x, y, b.points) : d >= b.radius)
            return raw;
          const weight = polygon ? 1 : (1 - d / b.radius) * (b.strength ?? 1);
          let target = raw + (b.delta || 0);
          if (b.mode === "erase") target = g.at(x, y);
          if (b.mode === "level") target = b.target;
          if (b.mode === "smooth") {
            const nearby = [
              [1, 0],
              [-1, 0],
              [0, 1],
              [0, -1],
            ]
              .map(([dx, dy]) => g.at(x + dx * g.step, y + dy * g.step))
              .filter(Number.isFinite);
            if (nearby.length)
              target = nearby.reduce((sum, z) => sum + z, 0) / nearby.length;
          }
          return raw + (target - raw) * weight;
        };
      }
      const cells = g.cells.map((c) => ({ ...c, z: at(c.x, c.y) })),
        byIndex = new Array(g.cols * g.rows);
      cells.forEach((c) => (byIndex[c.i] = c));
      return (modified = { ...g, cells, byIndex, at });
    }
    function saveShapes() {
      modified = null;
      if (grade) doGrade();
      if (pond) doPond();
      try {
        if (!site.privateProject && cacheKey) localStorage.setItem(cacheKey, JSON.stringify(brushes));
      } catch {}
    }
    function customElevation(g, compute) {
      return (x, y) =>
        terrain.inside(x, y, site.boundary) && Number.isFinite(g.at(x, y))
          ? compute(x, y)
          : NaN;
    }
    function lookup(g, arr, x, y) {
      const col = Math.floor((x - g.left) / g.step),
        r = Math.floor((y - g.top) / g.step);
      return col >= 0 &&
        r >= 0 &&
        col < g.cols &&
        r < g.rows &&
        g.byIndex[r * g.cols + col]
        ? arr[r * g.cols + col]
        : NaN;
    }
    function pushGrade() {
      history.push(
        JSON.stringify({ gradeEdits, split, ratio: value("grading", "ratio") }),
      );
      if (history.length > 40) history.shift();
    }
    function doGrade(editing) {
      const g = baseGrid();
      if (!g.cells.length) {
        info("grading", "No sampled ground inside the field.");
        return;
      }
      grade = core.grade(
        g,
        null,
        0,
        number("grading", "ratio"),
        split,
        gradeEdits,
      );
      const select = key("grading", "zone"),
        prev = select.value;
      select.replaceChildren(
        ...Array.from(
          grade.planes.keys(),
          (id, i) => new Option("Plane " + (i + 1), id),
        ),
      );
      if (grade.planes.has(prev)) select.value = prev;
      const plane = grade.planes.get(select.value);
      if (editing !== key("grading", "slope"))
        key("grading", "slope").value = plane.slope.toFixed(3);
      if (editing !== key("grading", "heading"))
        key("grading", "heading").value = plane.heading.toFixed(1);
      const mapColors = new Float64Array(g.cols * g.rows);
      for (const c of grade.samples) mapColors[c.i] = c.delta;
      const raster = bitmap(g, c => gradeColor(mapColors[c.i]));
      raster.legend = gradeLegend;
      const r = split.map((points) => ({
        points,
        color: "#212c29",
        width: 2,
        name: "Plane split",
      }));
      const requested = number("grading", "interval");
      let levels = 0;
      const byIndex = new Map(grade.samples.map(sample => [sample.i,sample]));
      for (const cell of grade.samples) {
        const neighbors = [cell.i % g.cols < g.cols-1 ? byIndex.get(cell.i+1) : null, byIndex.get(cell.i+g.cols)];
        for (const next of neighbors) {
          if (next) levels += Math.max(Math.abs(cell.z-next.z),Math.abs(cell.target-next.target)) / requested;
        }
      }
      const interval = requested * Math.max(1,Math.ceil(levels / 45000));
      grade.contourInterval = interval;
      if (on("grading", "existing"))
        r.push(...contours(g, g.at, interval, "#694c2d", "Existing"));
      if (on("grading", "design"))
        r.push(...contours(g, grade.at, interval, "#175389", "Design"));
      const modeled = on("grading", "surface");
      set("grading", r, raster, modeled ? customElevation(g, grade.at) : null);
      const reportGrade = grade;
      info(
        "grading",
        () =>
          "Cut " +
          U.format(reportGrade.cut, "yd³") +
          " · Fill " +
          U.format(reportGrade.fill, "yd³") +
          " · " +
          reportGrade.planes.size +
          " design plane" +
          (reportGrade.planes.size === 1 ? "" : "s") +
          " · Brown shows cuts and blue shows fills. Sample spacing " +
          U.format(g.step, "ft") +
          "." +
          (interval > requested
            ? " Contours displayed every " +
              U.format(interval, "ft", 2) +
              " for this relief."
            : ""),
      );
    }
    function csvGrade(design) {
      if (!grade) doGrade();
      if (!grade) return;
      const conv = window.LandformIO.transform(site);
      const zones = new Map(Array.from(grade.planes.keys(), (id,index) => [id,"Plane "+(index+1)]));
      const metric = U.isMetric();
      const lines = ["point_id,zone,east_ft,south_ft,longitude,latitude,ground_ft" +
        (design ? ",design_ft,fill_minus_cut_ft,cut_minus_fill_ft,cut_ft,fill_ft" : "") +
        (metric ? ",east_m,south_m,ground_m" + (design ? ",design_m,fill_minus_cut_m,cut_minus_fill_m,cut_m,fill_m" : "") : "")];
      for (const cell of grade.samples) {
        const geo = conv?.toGeo(cell.x,cell.y) ?? ["",""];
        const values = ["P"+(cell.i+1),zones.get(grade.zone(cell.x,cell.y)),cell.x,cell.y,...geo,cell.z];
        const designValues = design ? [cell.target,cell.delta,-cell.delta,Math.max(0,-cell.delta),Math.max(0,cell.delta)] : [];
        values.push(...designValues);
        if (metric) values.push(...[cell.x,cell.y,cell.z,...designValues].map(v=>v*.3048));
        lines.push(values.join(","));
      }
      api.download(
        design ? "design-grades.csv" : "existing-ground.csv",
        lines.join("\r\n"),
        "text/csv",
      );
    }
    function readStormSettings(showIssue = false) {
      const inputs = [
        ["rain", "rain rate"],
        ["infil", "infiltration"],
        ["duration", "storm length"],
        ["radius", "storm radius"],
      ];
      const invalid = inputs.find(([k]) => {
        const input = key("drainage", k);
        return (
          input.value === "" ||
          !input.validity.valid ||
          !Number.isFinite(U.read(input))
        );
      });
      const note = panel("drainage").querySelector("[data-storm-validation]");
      if (invalid) {
        if (showIssue) {
          note.hidden = false;
          const text =
            "Enter a valid " +
            invalid[1] +
            " to apply storm changes." +
            (storm ? " The current model uses the last valid settings." : "");
          if (note.textContent !== text) note.textContent = text;
        }
        return null;
      }
      note.hidden = true;
      return {
        intensity: number("drainage", "rain"),
        infiltration: number("drainage", "infil"),
        duration: number("drainage", "duration"),
        center: rainPoint,
        radius: number("drainage", "radius"),
        hold: on("drainage", "hold"),
        surface: value("drainage", "surface"),
      };
    }
    function commitStormControls(settings) {
      committedStormControls = {
        "drainage.rain": settings.intensity,
        "drainage.infil": settings.infiltration,
        "drainage.duration": settings.duration,
        "drainage.radius": settings.radius,
        "drainage.hold": settings.hold,
        "drainage.surface": settings.surface,
      };
    }
    function doDrain() {
      const draft = readStormSettings(stormOpen);
      // Apply terrain and intervention edits using the last modeled storm
      // while one of the weather inputs contains an unfinished value.
      const settings = draft ?? water?.stormSettings;
      if (stormOpen && !settings) return;
      stopFlowInspection(true);
      flowPath = null;
      renderFlowInspection();
      if (draft) commitStormControls(draft);
      const previousTime = rain?.minutes || 0;
      storm = null;
      rain = null;
      water = null;
      drainageExport = [];
      panel("drainage").querySelector("[data-flow-summary]").hidden = true;
      const g = baseGrid();
      if (!g.cells.length) {
        hideScenario("drainage");
        set("drainage", []);
        info("drainage", "No sampled ground inside the field.");
        return;
      }
      let surfaceGrid = g;
      const surface = stormOpen ? settings.surface : value("drainage", "surface");
      if (surface === "grade") {
        if (!grade) {
          info(
            "drainage",
            "Fit a plane in Cut / fill before routing water over the design.",
          );
          hideScenario("drainage");
          set("drainage", []);
          return;
        }
        const cells = g.cells.map((c) => ({ ...c, z: grade.at(c.x, c.y) })),
          byIndex = new Array(g.cols * g.rows);
        cells.forEach((c) => (byIndex[c.i] = c));
        surfaceGrid = { ...g, cells, byIndex, at: grade.at };
      }
      const network = core.drainage(surfaceGrid, works);
      const surfaceNetwork = network.pipes.length || network.drains.size
        ? core.drainage(surfaceGrid, works.filter(work=>work.kind!=="culvert" && work.kind!=="drain")) : network;
      water = {g:surfaceGrid,designGrade:surfaceGrid === g ? null : grade,...network,surfaceNetwork,
        modeledElevation:customElevation(surfaceGrid,(x,y)=>lookup(surfaceGrid,network.z,x,y))};
      const select = key("drainage", "work"),
        prev = select.value;
      select.replaceChildren(
        new Option("New intervention", ""),
        ...works.map((w, i) => new Option(i + 1 + ". " + w.kind, String(i))),
      );
      if ([...select.options].some((o) => o.value === prev))
        select.value = prev;
      if (stormOpen) seekStorm(previousTime, settings);
      else drawWater();
    }
    function drawWater() {
      const { g, accum, parent, outlet, spill, z } = water,
        n = g.cells.length;
      const threshold =
        Math.max(3, Math.ceil(n * number("drainage", "detail"))) *
        g.step *
        g.step;
      if (water.channels?.threshold !== threshold)
        water.channels = drainageChannels(water, threshold, api.getRawGrid().at, site.dataset?.spacing || terrain.grid);
      const flow = water.channels.routes;
      const flowLinks = rain ? water.channels.stormLinks(rain) : water.channels.links;
      const description = panel("drainage").querySelector("[data-flow-description]");
      const message = rain
        ? flowLinks.length
          ? "Arrows show the main runoff directions in the last simulated minute. Speed is illustrative."
          : "No surface flow at this detail in the selected minute."
        : flowLinks.length
          ? "Arrows show potential drainage. Speed is illustrative."
          : "No surface paths at this detail. Try Fine or review terrain coverage.";
      if (description.textContent !== message) description.textContent = message;
      description.parentElement.hidden = false;
      let unknownAcres = 0;
      const buckets = new Map();
      for (const c of g.cells) {
        if (water.unknownExits.has(outlet[c.i])) {
          unknownAcres += (g.step * g.step) / 43560;
          continue;
        }
        const o = g.byIndex[outlet[c.i]],
          k =
            Math.floor(o.x / (g.step * 5)) +
            "," +
            Math.floor(o.y / (g.step * 5));
        if (!buckets.has(k))
          buckets.set(k, { i: buckets.size, count: 0, point: o });
        buckets.get(k).count++;
      }
      const basins = on("drainage", "watersheds");
      const raster = bitmap(g, (c) => {
        if (rain) {
          const d = rain.depth[c.i];
          return d > stormScale.threshold ? stormColor(d) : null;
        }
        if (basins) {
          if (water.unknownExits.has(outlet[c.i])) return unknownOutlet;
          const o = g.byIndex[outlet[c.i]],
            b = buckets.get(
              Math.floor(o.x / (g.step * 5)) +
                "," +
                Math.floor(o.y / (g.step * 5)),
            );
          return basinColors[b.i % basinColors.length];
        }
        return spill[c.i] - z[c.i] > depressionThreshold ? depression : null;
      });
      raster.legend = rain ? stormLegend : basins ? basinLegend(buckets.size, unknownAcres > 0) : (U, rgba, painted) => painted && ({
        id:"field-depressions", title:"Potential ponding",
        items:[{ color:rgba(depression), label:"Depression depth >" + U.format(depressionThreshold, "ft", 4) }],
        note:"Depth to the modeled spill level. Check for standing water on site."
      });
      const byType = {
        ditch: "#855716",
        dam: "#945533",
        culvert: "#963f6d",
        drain: "#31455c",
      };
      const interventions = works.flatMap((w,index) => {
        const diameter = w.size/12;
        const r = {
          points:w.points,name:w.kind+" "+(index+1),color:byType[w.kind],width:3,kind:w.kind,
          legendLabel:({ditch:"Proposed ditch",dam:"Proposed dam",culvert:"Proposed culvert",drain:"Proposed drain"})[w.kind],
          properties:{kind:w.kind,id:index+1,depth_ft:w.depth,width_ft:w.width,size_in:w.size,riser_ft:w.riser,out_depth_ft:w.outDepth},
        };
        if (w.kind === "dam") {
          const crest = water.embankments.get(w);
          if (Number.isFinite(crest)) {
            r.elevations = w.points.map(()=>crest);
            r.footprintWidth = w.width;
            r.properties.crest_ft = crest;
          }
        }
        if (w.kind === "drain") {
          const ground = g.at(...w.points[0]);
          r.kind = "riser";
          r.elevations = [ground-w.depth];
          r.topElevation = ground + Math.max(.2,w.riser);
          r.footprintWidth = diameter;
        }
        if (w.kind !== "culvert") return [r];
        const start = w.points[0], end = w.points.at(-1);
        const inletGround = g.at(...start), outletGround = g.at(...end);
        const inlet = inletGround-w.depth, out = outletGround-w.outDepth;
        r.elevations = [inlet,out];
        r.footprintWidth = diameter;
        r.occluded = true;
        r.properties.invert_in_ft = inlet;
        r.properties.invert_out_ft = out;
        const mouth = {...r,points:[end],name:r.name+" outlet",legendLabel:"Culvert outlet or riser",kind:"outlet",elevations:[out+diameter/2],properties:{kind:"culvert outlet",id:index+1}};
        return w.riser > 0 ? [r,mouth,{...r,points:[start],name:r.name+" riser",legendLabel:mouth.legendLabel,kind:"riser",occluded:false,
          elevations:[inlet],topElevation:inletGround+w.riser,properties:{kind:"culvert riser",id:index+1}}] : [r,mouth];
      });
      const summary = [...buckets.values()]
        .sort((a, b) => b.count - a.count)
        .slice(0, 4);
      const ponded = g.cells.reduce(
        (v, c) => v + Math.max(0, spill[c.i] - z[c.i]) * g.step * g.step,
        0,
      );
      const wet = rain?.depth;
      const surfaceWater = wet ? customElevation(g,(x,y)=>{
        const depth = lookup(g,wet,x,y);
        return depth > stormScale.threshold ? lookup(g,z,x,y)+depth : NaN;
      }) : null;
      const staticOutlets = [...buckets.values()].sort((a,b)=>b.count-a.count).slice(0,12).map(entry=>({
        index:entry.point.i,point:entry.point,acres:entry.count*g.step*g.step/43560,
      }));
      const animatedOutlets = rain ? storm.outlets.map((entry,index)=>({
        index:entry.i,point:g.byIndex[entry.i],peak:rain.outletPeaks[index],flow:rain.outletFlow[index],unknown:entry.unknown,
      })).filter(entry=>entry.peak > .000001).sort((a,b)=>b.peak-a.peak).slice(0,12) : [];
      flowOutlets = animatedOutlets.length ? animatedOutlets : staticOutlets;
      const outletSelect = key("drainage","outlet");
      const selected = outletSelect.value;
      outletSelect.replaceChildren(new Option("Choose an outlet", ""),...flowOutlets.map((outlet,index)=>new Option(
        "Outlet "+(index+1)+" · "+(Number.isFinite(outlet.peak) ? U.format(outlet.peak,"ft³/s",3)+" peak" : U.format(outlet.acres,"acres",1)),String(outlet.index))));
      outletSelect.value = flowOutlets.some(item=>String(item.index)===selected) ? selected : "";
      const outlets = flowOutlets.map((outlet,index)=>({points:[[outlet.point.x,outlet.point.y]],color:"#175885",name:"Outlet "+(index+1),legendLabel:"Modeled outlet",
        properties:{kind:"outlet",outlet_id:index+1,...(Number.isFinite(outlet.peak) ? {peak_cfs:outlet.peak,flow_cfs:outlet.flow} : {acres:outlet.acres})}}));
      const probeRoutes = [];
      const probeOutput = panel("drainage").querySelector("[data-flow-probe]");
      probeOutput.textContent = "";
      if (runoffProbe && !flowPath) {
        const start = g.cells.reduce((nearest,c)=>Math.hypot(c.x-runoffProbe[0],c.y-runoffProbe[1]) <
          Math.hypot(nearest.x-runoffProbe[0],nearest.y-runoffProbe[1]) ? c : nearest,g.cells[0]);
        const points = [];
        const distances = [];
        let cursor = start.i;
        let distance = 0;
        while (cursor >= 0 && points.length <= g.cells.length) {
          const cell = g.byIndex[cursor];
          const last = points.at(-1);
          if (last) distance += Math.hypot(cell.x-last[0],cell.y-last[1]);
          points.push([cell.x,cell.y]);
          distances.push(distance);
          cursor = parent[cursor];
        }
        const destination = outlet[start.i];
        const downstream = water.unknownExits.has(destination) ? "a terrain coverage gap" : water.drains.has(destination) ? "a placed drain" : "the field edge";
        flowPath = {points,distances,length:distance,downstream,acres:accum[start.i]/43560};
      }
      if (flowPath) {
        probeRoutes.push({points:flowPath.points,color:"#9b4d1d",width:3,name:"Inspected terrain flow path",properties:{kind:"flow probe",acres:flowPath.acres}});
        probeOutput.textContent = "Terrain-derived route from the selected point to "+flowPath.downstream+" · "+U.format(flowPath.acres,"acres",2)+" contributing at the selected point.";
      }
      renderFlowInspection();
      if (selected && outletSelect.value) {
        const view = flowOutlets.find(item=>item.index===Number(outletSelect.value));
        probeOutput.textContent = Number.isFinite(view?.peak)
          ? "Current outlet flow "+U.format(view.flow,"ft³/s",3)+" · Peak "+U.format(view.peak,"ft³/s",3)+(view.unknown ? " · Downstream terrain unavailable." : ".")
          : view ? U.format(view.acres,"acres",2)+" contributing to the selected outlet." : probeOutput.textContent;
      }
      api.setScene?.("drainage",{xray:on("drainage","xray")});
      drainageExport = [...flow,...interventions,...outlets,...probeRoutes];
      const annotations = [...interventions,...(basins || rain ? outlets : []),...probeRoutes];
      set("drainage", [...flow,...annotations], raster, water.modeledElevation,
        {water:surfaceWater, flowLinks, flowSource:rain ? "storm" : "field",
          annotations:flowPath ? [...probeHighlights(flowPath.points, flowLinks),...annotations] : annotations});
      info("drainage", () =>
        rain
          ? "Storm " +
            fmt(rain.minutes, 0) +
            " minutes · " +
            (rain.minutes < storm.duration
              ? "Rain falling"
              : "Rain ended · Routing runoff") +
            " · Surface storage " +
            U.format(
              (rain.depth.reduce((a, b) => a + b, 0) * g.step * g.step) / 43560,
              "ac-ft",
              3,
            ) +
            " · Discharged " +
            U.format(rain.out / 43560, "ac-ft", 3) +
            " · Flow to unknown terrain " + U.format(rain.unknown/43560,"ac-ft",3) +
            " · Applied rain " + U.format(rain.rain/43560,"ac-ft",3) +
            " · Infiltrated " + U.format(rain.infiltrated/43560,"ac-ft",3) +
            " · Water deeper than " + U.format(1,"in") + " on " + U.format(g.cells.reduce((sum,c)=>sum+(rain.depth[c.i]>1/12 ? g.step*g.step : 0),0)/43560,"acres",2) +
            " · Maximum depth " + U.format(Math.max(...rain.depth)*12,"in",2) + "."
          : flow.length +
            " flow paths · Depression storage " +
            U.format(ponded / 43560, "ac-ft", 2) +
            " · Largest outlet areas " +
            summary
              .map((b) =>
                U.digits((b.count * g.step * g.step) / 43560, "acres", 1),
              )
              .join(", ") +
            " " +
            U.symbol("acres") +
            "." +
            (unknownAcres
              ? " " +
                U.format(unknownAcres, "acres") +
                " drain toward a data gap."
              : "") +
            culvertChecks(g),
      );
      const diagnostics = panel("drainage").querySelector("[data-pipe-runoff]");
      diagnostics.textContent = rain ? storm.pipes.map((pipe,index)=>{
        const flow = rain.pipeFlow[index];
        const status = rain.pipeBackwater[index] ? " · Tailwater at the crown or reversing" : "";
        return "Culvert "+(works.indexOf(pipe.work)+1)+" · "+U.format(Math.abs(flow),"ft³/s",3)+(flow < 0 ? " reverse" : "")+status+".";
      }).join(" ") : "";
    }
    // Water draws over terrain strokes. Keep an amber edge on shared reaches
    // of the inspected route, including reversed storm flow. Print and GIS
    // keep a single, unmodified inspection line.
    function probeHighlights(points, links) {
      const visible = new Set(links.map(({a,b}) => a + "|" + b));
      const highlights = [];
      let run;
      for (let i = 1; i < points.length; i++) {
        const a = points[i-1], b = points[i];
        if (!visible.has(a + "|" + b) && !visible.has(b + "|" + a)) {
          run = null;
          continue;
        }
        if (!run) {
          run = [a];
          highlights.push({points:run, color:"#ffb344", width:10, legendLabel:"Inspected path under flow"});
        }
        run.push(b);
      }
      return highlights;
    }
    function renderFlowInspection() {
      const row = panel("drainage").querySelector("[data-flow-inspection]");
      row.hidden = !flowPath?.length;
      if (row.hidden) return;
      const slider = row.querySelector("input");
      slider.value = String(flowDistance/flowPath.length);
      const atEnd = flowDistance >= flowPath.length;
      const status = U.format(flowDistance,"ft")+" of "+U.format(flowPath.length,"ft") +
        (atEnd ? " · Reached "+flowPath.downstream+"." : "");
      slider.setAttribute("aria-valuetext",status);
      row.querySelector("output").textContent = status;
      row.querySelector('[data-act="followFlow"]').textContent = flowFrame ? "Pause path" :
        atEnd ? "Replay path in 3D" : flowFollowing ? "Resume path in 3D" : "Follow path in 3D";
      row.querySelector('[data-act="stopFlow"]').disabled = !flowFollowing;
    }
    function stopFlowInspection(clear = false) {
      if (flowFrame) cancelAnimationFrame(flowFrame);
      flowFrame = 0;
      if (clear) {
        flowDistance = 0;
        flowFollowing = false;
        api.inspectTerrain?.(null);
      }
      renderFlowInspection();
    }
    function setFlowPosition(distance, open = false) {
      if (!flowPath?.length) return;
      flowDistance = Math.min(flowPath.length,Math.max(0,distance));
      const {points,distances} = flowPath;
      let lo=0, hi=points.length-1;
      while (hi-lo>1) {
        const mid=(lo+hi)>>1;
        if (distances[mid] <= flowDistance) lo=mid;
        else hi=mid;
      }
      const fraction = (flowDistance-distances[lo])/(distances[hi]-distances[lo] || 1);
      const [x,y] = points[lo];
      const point = [x+(points[hi][0]-x)*fraction,y+(points[hi][1]-y)*fraction];
      flowFollowing = true;
      api.inspectTerrain?.(point,{open});
      renderFlowInspection();
    }
    function playFlowInspection() {
      if (!flowPath?.length) return;
      if (flowFrame) { stopFlowInspection(); return; }
      api.timeline.pause();
      const length = flowPath.length;
      const from = flowDistance >= length ? 0 : flowDistance;
      const duration = Math.max(2800,Math.min(9000,length*6));
      setFlowPosition(from,true);
      if (!api.terrainInspectionVisible?.()) { stopFlowInspection(true); return; }
      let start = null;
      let updated = -Infinity;
      const advance = now => {
        if (!api.terrainInspectionVisible?.()) { stopFlowInspection(true); return; }
        if (start == null) start = now;
        const distance = Math.min(length,from+length*(now-start)/duration);
        if (distance>=length || now-updated>=33) { setFlowPosition(distance); updated=now; }
        if (distance>=length) stopFlowInspection();
        else flowFrame=requestAnimationFrame(advance);
      };
      flowFrame=requestAnimationFrame(advance);
      renderFlowInspection();
    }
    function endStorm() {
      stormOpen = false;
      storm = rain = null;
      panel("drainage").querySelector("[data-storm-validation]").hidden = true;
      hideScenario("drainage");
      if (water) drawWater();
    }
    function setPlaybackLabel(id, playing, atEnd) {
      const stormControl = id === "drainage";
      const button = panel(id).querySelector(
        stormControl ? '[data-act="play"]' : '[data-act="fill"]',
      );
      const action = playing ? "Pause" : atEnd ? "Replay" : "Play";
      button.textContent = action + (stormControl ? " storm" : " filling");
    }
    function hideScenario(id) {
      api.timeline.hide(id);
      setPlaybackLabel(id, false, false);
    }
    function showScenario(id, frame) {
      const onPlayingChange = (playing) =>
        setPlaybackLabel(id, playing, frame.time >= frame.duration);
      api.timeline.show(id, { ...frame, onPlayingChange });
      onPlayingChange(api.timeline.isPlaying(id));
    }
    function showStormTime() {
      if (active !== "drainage" || !stormOpen || !storm) return;
      showScenario("drainage", {
        label: "Storm runoff",
        time: rain.minutes,
        duration: storm.horizon,
        step: 5,
        tickMs: number("drainage", "speed"),
        onSeek: seekStorm,
      });
    }
    function seekStorm(minutes, settings) {
      if (!storm) {
        settings ??= readStormSettings(true);
        if (!settings) return;
      }
      if (!water) doDrain();
      if (!water) return;
      stormOpen = true;
      if (!storm) {
        storm = stormModel(water, settings);
        water.stormSettings = settings;
        commitStormControls(settings);
      }
      rain = storm.seek(minutes);
      drawWater();
      showStormTime();
    }
    function culvertChecks(g) {
      const notes = [];
      for (const [index, w] of works.entries()) {
        if (w.kind !== "culvert") continue;
        const a = w.points[0],
          b = w.points.at(-1),
          diam = w.size / 12;
        const inlet = g.at(...a) - w.depth,
          outlet = g.at(...b) - w.outDepth;
        const issues = [];
        if (inlet <= outlet) issues.push("outlet is level with or above inlet");
        if (w.outDepth > diam)
          issues.push(
            "outlet crown is below existing ground; check for an open receiving ditch",
          );
        const n = Math.min(
          500,
          Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / g.step)),
        );
        let cover = Infinity,
          gap = false;
        for (let i = 1; i < n; i++) {
          const t = i / n,
            ground = g.at(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]));
          if (Number.isFinite(ground))
            cover = Math.min(
              cover,
              ground - (inlet + t * (outlet - inlet) + diam),
            );
          else gap = true;
        }
        if (cover < 1)
          issues.push(
            "minimum sampled cover " +
              U.format(cover, "ft", 2) +
              " (under " +
              U.format(1, "ft", 1) +
              ")",
          );
        if (gap) issues.push("ground coverage is incomplete");
        if (issues.length)
          notes.push("Culvert " + (index + 1) + ": " + issues.join("; ") + ".");
      }
      return notes.length ? " " + notes.join(" ") : "";
    }
    function fieldsForWork() {
      return Object.fromEntries(
        ["width", "depth", "size", "outDepth", "side", "riser"].map((k) => [
          k,
          number("drainage", k),
        ]),
      );
    }
    function pondOverflow(overflow) {
      const props = {kind:"overflow",spill_ft:overflow.level};
      const marker = {points:[overflow.point],elevations:[overflow.level],color:"#8b3b31",name:"Sampled overflow",properties:props};
      if (overflow.path.length < 2) return [marker];
      return [marker,{points:overflow.path,color:"#8b3b31",width:2,name:"Overflow path",properties:props}];
    }
    function doPond() {
      pond = null;
      curve = null;
      poolLevel = null;
      const g = baseGrid();
      const mode = value("pond", "type");
      const main = panel("pond");
      const exportButton = main.querySelector('[data-act="export"]');
      const flip = main.querySelector('[data-act="flip"]');
      flip.disabled = mode !== "valley" || align.length < 2;
      exportButton.disabled = true;
      if (mode === "valley" && align.length < 2) {
        hideScenario("pond");
        info("pond", "Draw the dam across the valley, with its ends tied into high ground.");
        set("pond", []);
        return;
      }
      const computed = core.pond(g, seed, align, {
        mode,
        depth:number("pond", "depth"),
        freeboard:number("pond", "freeboard"),
        topWidth:number("pond", "width"),
        side:number("pond", "side"),
        upstream:pondSide,
      });
      if (computed?.upstream && mode === "valley") pondSide = computed.upstream;
      if (!computed || computed.failure) {
        hideScenario("pond");
        const draft = align.length > 1 && mode === "valley" ? [{points:align,color:"#8c512e",width:2,name:"Draft dam alignment"}] : [];
        set("pond", [...draft,...(computed?.spill ? pondOverflow(computed.spill) : [])]);
        info("pond", computed?.failure || "Ground elevations unavailable.");
        return;
      }
      pond = computed;
      exportButton.disabled = !pond.damRoutes.length && !pond.spill;
      curve = pondFillCurve(g, pond);
      if (!curve.volume) hideScenario("pond");
      renderPond();
    }
    function showFillTime() {
      if (active !== "pond" || !fillOpen || !curve?.volume) return;
      const full = fillDuration;
      const minutes = +(
        (full * curve.storageAt(poolLevel)) /
        curve.volume
      ).toFixed(6);
      showScenario("pond", {
        label: "Pond filling",
        time: minutes,
        duration: full,
        step: Math.max(1, Math.round(full / 48)),
        tickMs: 250,
        onSeek: seekFill,
      });
    }
    function seekFill(minutes) {
      if (!curve?.volume) return;
      const full = fillDuration;
      poolLevel = curve.levelAt(
        curve.volume * Math.min(1, Math.max(0, minutes / full)),
      );
      const pct =
        (100 * (poolLevel - curve.floor)) / (pond.water - curve.floor);
      key("pond", "stage").value = String(Math.round(pct * 100) / 100);
      renderPond();
    }
    function renderPond() {
      if (!pond || !curve) return;
      const duration = number("pond", "fillMinutes");
      if (Number.isInteger(duration) && duration >= 1 && duration <= 10080)
        fillDuration = duration;
      const g = baseGrid();
      const mode = value("pond", "type");
      const model = on("pond", "surface");
      const reportPond = pond;
      const r = reportPond.damRoutes.map(route=>({...route,kind:"dam",legendLabel:"Proposed dam crest",
        elevations:model ? route.points.map(()=>reportPond.crest) : undefined,
        footprintWidth:model ? number("pond","width") : undefined}));
      const overflow = reportPond.spill ? pondOverflow(reportPond.spill) : [];
      const level =
        poolLevel ??
        curve.floor +
          ((pond.water - curve.floor) * number("pond", "stage")) / 100;
      poolLevel = level;
      const staged = curve.storageAt(level);
      const wet = (c) => pond.included.has(c.i) && c.z < level;
      let hasBank = false, hasPool = false;
      const raster = bitmap(g, c => {
        if (pond.heights[c.i] > c.z + bankThreshold) {
          hasBank = true;
          return bank;
        }
        if (!wet(c)) return null;
        hasPool = true;
        return pool;
      });
      raster.legend = (U, rgba) => {
        const items = [];
        if (hasBank) items.push({ color:rgba(bank), label:"Embankment >" + U.format(bankThreshold, "ft", 4) + " above ground" });
        if (hasPool) items.push({ color:rgba(pool), label:"Pool extent at " + U.format(level, "ft", 2) + " elevation" });
        return {
          id:"field-pool", title:"Proposed pond", items,
          note:hasPool ? "Depth varies within the modeled pool." : "No pool shown at this stage."
        };
      };
      set(
        "pond",
        [
          ...r, ...overflow,
          { points: [pond.seed], color: "#145772", name: "Pool starting point" },
        ],
        raster,
        model ? customElevation(g, (x,y)=>lookup(g,reportPond.heights,x,y)) : null,
        {water:model ? customElevation(g,(x,y)=>{
          const i = Math.floor((y-g.top)/g.step)*g.cols + Math.floor((x-g.left)/g.step);
          return reportPond.included.has(i) && level > lookup(g,reportPond.heights,x,y) ? level : NaN;
        }) : null},
      );
      const borrow = on("pond", "borrow");
      const storage = pond.volume + (borrow ? pond.earth : 0);
      const open = pond.missing || (pond.opens && mode === "valley");
      info(
        "pond",
        () =>
          (reportPond.spill ? "Water bypasses the dam at " + U.format(reportPond.spill.level,"ft",2) + ". The pool is limited to the sampled spill elevation. " : "") +
          (open ? "Water reaches the field edge or missing data. Partial wetted area " : "Water area ") +
          U.format(reportPond.area / 43560, "acres", 2) +
          " at full pool · " +
          (open ? "Sampled water volume " : "Storage ") +
          U.format(storage / 43560, "ac-ft", 2) +
          " · Pool elevation " + U.format(reportPond.water,"ft",2) +
          " · Average / maximum depth " + U.digits(reportPond.averageDepth,"ft",2) + " / " + U.format(reportPond.maxDepth,"ft",2) +
          " · Crest " + U.format(reportPond.crest,"ft",2) +
          " · Embankment reaches " +
          U.format(reportPond.length, "ft") +
          " · Maximum height " +
          U.format(reportPond.maxHeight, "ft") +
          " · Earth needed " +
          U.format(reportPond.earth / 27, "yd³") +
          (level < reportPond.water
            ? " · Current wetted storage " +
              U.format(staged / 43560, "ac-ft", 2)
            : "") +
          (fillOpen
            ? " · Assumed net inflow " +
              U.format((curve.volume * 7.48051948) / fillDuration, "gal/min", 0)
            : "") +
          (borrow
            ? " · Assumes all dam soil is excavated below pool level."
            : " · Borrow supplied separately."),
      );
      showFillTime();
    }
    function doProfile() {
      if (survey.length < 2) {
        panel("profile").samples = [];
        const chart = panel("profile").querySelector("svg");
        chart.replaceChildren();
        chart.updateFieldUnits = null;
        chart.selectStation = null;
        panel("profile").querySelector("[data-reading]").textContent = "";
        key("profile", "station").max = 0;
        set("profile", []);
        info(
          "profile",
          "Draw a path across the terrain to sample its elevation.",
        );
        return;
      }
      const g = api.getRawGrid(),
        samples = [];
      let distance = 0,
        up = 0,
        down = 0,
        max = -Infinity,
        min = Infinity;
      const step = Math.max(
        g.step / 2,
        survey.reduce(
          (s, p, i) =>
            s +
            (i
              ? Math.hypot(p[0] - survey[i - 1][0], p[1] - survey[i - 1][1])
              : 0),
          0,
        ) / 2000,
      );
      for (let i = 1; i < survey.length; i++) {
        const a = survey[i - 1],
          b = survey[i],
          length = Math.hypot(b[0] - a[0], b[1] - a[1]),
          n = Math.max(1, Math.ceil(length / step));
        for (let j = i === 1 ? 0 : 1; j <= n; j++) {
          const t = j / n,
            x = a[0] + (b[0] - a[0]) * t,
            y = a[1] + (b[1] - a[1]) * t;
          const z = terrain.inside(x, y, site.boundary) ? g.at(x, y) : NaN;
          const prev = samples.at(-1),
            d = distance + t * length,
            grade =
              prev && d > prev.d && Number.isFinite(prev.z + z)
                ? (100 * (z - prev.z)) / (d - prev.d)
                : NaN;
          if (Number.isFinite(grade)) {
            up += Math.max(0, z - prev.z);
            down += Math.max(0, prev.z - z);
          }
          samples.push({ x, y, z, d, grade });
          if (Number.isFinite(z)) {
            min = Math.min(min, z);
            max = Math.max(max, z);
          }
        }
        distance += length;
      }
      const chart = panel("profile").querySelector("svg"),
        segments = [];
      let current = [],
        paths = [],
        lastValid = false;
      for (const s of samples) {
        if (!Number.isFinite(s.z)) {
          if (current.length) segments.push(current);
          current = [];
          lastValid = false;
          continue;
        }
        paths.push(
          (lastValid ? "L" : "M") +
            (45 + (500 * s.d) / distance).toFixed(2) +
            " " +
            (112 - (88 * (s.z - min)) / (max - min || 1)).toFixed(2),
        );
        current.push([s.x, s.y]);
        lastValid = true;
      }
      if (current.length) segments.push(current);
      const hasElevation = Number.isFinite(min) && Number.isFinite(max);
      const yAt = (z) => 112 - (88 * (z - min)) / (max - min || 1);
      function drawChart() {
        if (!hasElevation) { chart.replaceChildren(); return; }
        chart.innerHTML =
          '<path d="' +
          paths.join(" ") +
          '" fill="none" stroke="#146961" stroke-width="2"/><text x="2" y="25">' +
          U.format(max, "ft") +
          '</text><text x="2" y="116">' +
          U.format(min, "ft") +
          '</text><text x="45" y="143">' +
          U.format(0, "ft") +
          '</text><text x="545" y="143" text-anchor="end">' +
          U.format(distance, "ft") +
          '</text><path data-profile-cursor stroke="#a24b1c" stroke-width="1"/><circle data-profile-point r="4" fill="#a24b1c" stroke="white" stroke-width="1"/>';
      }
      chart.selectStation = (sample) => {
        const line = chart.querySelector("[data-profile-cursor]");
        if (!line) return;
        const dot = chart.querySelector("[data-profile-point]");
        const x = 45 + 500 * sample.d / (distance || 1);
        line.setAttribute("d", "M" + x + " 18V112");
        dot.toggleAttribute("hidden", !Number.isFinite(sample.z));
        dot.style.display = Number.isFinite(sample.z) ? "" : "none";
        dot.setAttribute("cx", x);
        if (Number.isFinite(sample.z)) dot.setAttribute("cy", yAt(sample.z));
      };
      chart.updateFieldUnits = drawChart;
      drawChart();
      panel("profile").samples = samples;
      set(
        "profile",
        segments.map((points) => ({
          points,
          color: "#00786c",
          width: 3,
          name: "Survey profile",
        })),
      );
      const source = site.dataset?.source?.name || (site.dataset?.localImport ? site.dataset.name :
        site.dataset ? "NC Emergency Management LiDAR DEM" : "Bundled synthetic elevation model");
      const first = samples[0];
      const last = samples.at(-1);
      const netGrade = distance > 0 && Number.isFinite(first.z) && Number.isFinite(last.z) ? (last.z - first.z) * 100 / distance : NaN;
      const containsGaps = samples.some(sample => !Number.isFinite(sample.z));
      info("profile", () => {
        const base = U.format(distance, "ft") + " long · " + source + " · " + U.format(step, "ft", 2) + " sampling step";
        if (!hasElevation) return base + " · No usable elevation along this path.";
        return base + " · " + U.format(up, "ft") + " measured ascent · " + U.format(down, "ft") + " measured descent · Range " +
          U.digits(min, "ft") + " to " + U.format(max, "ft") +
          (Number.isFinite(netGrade) ? " · Start " + U.format(first.z, "ft", 2) + " · End " + U.format(last.z, "ft", 2) + " · Net grade " + fmt(netGrade, 3) + "%" : " · Net grade unavailable") +
          (containsGaps ? " · Some stations lack elevation." : "");
      });
      key("profile", "station").max = String(samples.length - 1);
      key("profile", "station").value = "0";
      readStation();
    }
    function readStation() {
      const p = panel("profile").samples?.[number("profile", "station")];
      if (!p) return;
      panel("profile").querySelector("svg").selectStation?.(p);
      panel("profile").querySelector("[data-reading]").textContent =
        U.format(p.d, "ft") +
        " along path · Ground " +
        (Number.isFinite(p.z) ? U.format(p.z, "ft") : "elevation unavailable") +
        (Number.isFinite(p.grade) ? " · Grade " + fmt(p.grade, 2) + "%" : "");
      api.setOverlay("profile", [
        ...(routes.profile || []),
        { points: [[p.x, p.y]], color: "#a24b1c", name: "Profile station" },
      ]);
    }
    panel("grading").innerHTML =
      row(
        btn("fit", "Best fit field"),
        btn("split", "Split field"),
        btn("undo", "Undo edit"),
        btn("clear", "Remove splits"),
      ) +
      row(
        sel("zone", "Design plane", []),
        num("slope", "Fall (%)", 0, 0, 100, 0.001),
        num("heading", "Downhill bearing (°)", 180, 0, 360, 0.1),
        num("ratio", "Cut / fill volume ratio", 1, 0.1, 5, 0.05),
      ) +
      row(
        sel("interval", "Contour interval (ft)", [
          ["1", "1"],
          [".5", "0.5"],
          [".25", "0.25"],
          [".2", "0.2"],
          [".1", "0.1"],
        ]),
        chk("existing", "Existing contours"),
        chk("design", "Design contours"),
        chk("surface", "Design surface in 3D", true),
      ) +
      row(
        btn("fitOne", "Fit selected plane"),
        btn("3d", "View in 3D"),
        btn("report", "Print / save PDF"),
        btn("ground", "Ground CSV"),
        btn("design", "Design CSV"),
      ) +
      metrics;
    panel("drainage").innerHTML =
      row(
        btn("analyze", "Trace flow paths"),
        sel("surface", "Terrain surface", [
          ["existing", "Existing ground"],
          ["grade", "Grading design"],
        ]),
        sel("detail", "Flow detail", [
          [".012", "Normal"],
          [".003", "Fine"],
          [".04", "Main channels"],
        ]),
        chk("watersheds", "Show watersheds"),
        btn("3d", "View in 3D"),
      ) +
      '<div data-flow-summary hidden><p data-flow-description></p>' +
      (api.inspectScenario ? btn("tabletop", "Flow tabletop & VR") : "") + '</div>' +
      row(
        ...["ditch", "dam", "culvert", "drain"].map((k) => btn(k, "Add " + k)),
      ) +
      "<details><summary>Intervention dimensions</summary>" +
      row(
        sel("work", "Edit intervention", [["", "New intervention"]]),
        num("width", "Bed or crest width (ft)", 4, 0.1, 300, 0.1),
        num("depth", "Height or inlet depth (ft)", 2, 0.1, 100, 0.1),
        num("outDepth", "Outlet depth (ft)", 2, 0.1, 100, 0.1),
        num("size", "Pipe diameter (in)", 18, 1, 120, 1),
        num("riser", "Riser height (ft)", 0, 0, 20, 0.1),
        num("side", "Dam side slope (run/rise)", 3, 1, 12, 0.1),
      ) +
      row(
        btn("reverse", "Reverse direction"),
        btn("replace", "Redraw intervention"),
        btn("delete", "Delete intervention"),
      ) +
      "</details>" +
      "<details data-storm-controls><summary>Rainfall and surface storage</summary>" +
      row(
        num("rain", "Rain rate (in/hr)", 1, 0, 20, 0.1),
        num("infil", "Infiltration (in/hr)", 0.15, 0, 10, 0.05),
        num("duration", "Storm length (min)", 60, 1, 360, 1),
        num("radius", "Local storm radius (ft)", 200, 10, 20000, 10),
        sel("speed", "Playback speed", [
          ["650", "1×"],
          ["300", "2×"],
          ["110", "6×"],
        ]),
      ) +
      row(
        btn("rainHere", "Locate rainfall"),
        btn("rainAll", "Rain over whole field"),
        chk("hold", "Hold water at field edge"),
        btn("play", "Play storm"),
        btn("step", "Advance 5 min"),
        btn("reset", "Reset storm"),
      ) +
      '<p data-storm-validation role="status" hidden></p>' +
      "<p>Water fills local depressions, then routes downstream. Rain ends at the storm length. The model continues routing runoff for six hours.</p></details>" +
      "<details><summary>Shape terrain</summary>" +
      row(
        sel("brush", "Brush", [
          ["raise", "Raise"],
          ["lower", "Lower"],
          ["smooth", "Smooth"],
          ["level", "Level"],
          ["erase", "Restore existing ground"],
        ]),
        num("radiusBrush", "Brush radius (ft)", 50, 5, 2000, 5),
        num("strength", "Strength (%)", 100, 1, 100, 1),
        num("offset", "Elevation change (ft)", 1, -20, 20, 0.1),
        btn("dab", "Place brush"),
        btn("shape", "Offset polygon"),
        btn("undoShape", "Undo terrain edit"),
        btn("clearShape", "Clear terrain edits"),
      ) +
      "</details>" +
      "<details data-flow-controls><summary>Inspect flow and outlets</summary>" +
      row(sel("outlet","Outlet",[["","Choose an outlet"]]),btn("focusOutlet","Focus outlet in 3D"),btn("probeFlow","Trace from a point"),chk("xray","Show buried structures in 3D")) +
      '<p data-flow-probe></p><div class="ew-row" data-flow-inspection hidden>' +
      btn("followFlow","Follow path in 3D") +btn("stopFlow","Stop following") +
      '<label>Position along terrain route<input type="range" min="0" max="1" step=".005" value="0" data-flow-position></label>' +
      '<output></output></div><p data-pipe-runoff></p></details>' +
      row(btn("export", "Export drainage")) +
      metrics;
    panel("pond").innerHTML =
      row(
        sel("type", "Dam type", [
          ["ring", "Ring embankment"],
          ["valley", "Valley dam"],
        ]),
        btn("solve", "Calculate pond"),
        btn("seed", "Place pool point"),
        btn("align", "Draw dam alignment"),
        btn("flip", "Switch upstream side"),
      ) +
      row(
        num("depth", "Requested water depth (ft)", 3, 0.1, 100, 0.1),
        num("freeboard", "Freeboard (ft)", 1, 0, 20, 0.1),
        num("width", "Dam crest width (ft)", 8, 1, 100, 0.5),
        num("side", "Side slope (run/rise)", 3, 1, 12, 0.1),
        chk("borrow", "Take borrow from pool"),
      ) +
      row(
        num("stage", "Pool depth (%)", 100, 0, 100, "any"),
        num("fillMinutes", "Assumed time to full pool (min)", 120, 1, 10080, 1),
        chk("surface", "Show modeled surface", true),
        btn("fill", "Play filling"),
        '<button type="button" class="text-button" data-act="end-fill" hidden>End filling preview</button>',
        btn("3d", "View in 3D"),
        btn("export", "Export dam"),
      ) +
      "<p>Depth is measured from the basin floor for a ring embankment and from the lowest point along a valley dam. Filling assumes constant net inflow into the sampled basin. The filling curve uses existing ground.</p>" +
      metrics;
    panel("profile").innerHTML =
      row(
        btn("draw", "Draw profile"),
        btn("editProfile", "Edit vertices"),
        btn("add", "Extend profile"),
        btn("undo", "Undo last point"),
        btn("probe", "Inspect ground point"),
        btn("export", "Profile CSV"),
      ) +
      '<svg viewBox="0 0 570 150" class="ew-profile" aria-label="Sampled elevation along the path" role="img"></svg>' +
      row(
        '<label>Profile station<input type="range" min="0" max="0" value="0" data-key="station"></label><output data-reading></output>',
      ) +
      metrics;
    const profileChart = panel("profile").querySelector("svg");
    function pickProfileStation(event) {
      if (event.type === "pointermove" && event.pointerType === "touch") return;
      const samples = panel("profile").samples;
      const transform = profileChart.getScreenCTM();
      if (!samples?.length || !transform) return;
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse());
      const distance = Math.max(0, Math.min(1, (point.x - 45) / 500)) * samples.at(-1).d;
      let lo = 0;
      let hi = samples.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (samples[mid].d < distance) lo = mid;
        else hi = mid;
      }
      const index = distance - samples[lo].d <= samples[hi].d - distance ? lo : hi;
      const station = key("profile", "station");
      if (Number(station.value) === index) return;
      station.value = String(index);
      readStation();
    }
    profileChart.addEventListener("pointermove", pickProfileStation);
    profileChart.addEventListener("pointerdown", pickProfileStation);
    function actions(id, action) {
      if (!site) return;
      if (id !== "profile" && site.dataset?.planningAllowed === false) {
        info(
          id,
          "This design requires finer bare-earth elevation. The profile tool can inspect this terrain.",
        );
        return;
      }
      if (action === "3d") {
        if (id === "grading") doGrade();
        if (id === "drainage") {
          if (!water) doDrain();
          if (!water) return;
          api.showDesign();
        }
        if (id === "pond" && !pond) {
          doPond();
          if (!pond) return;
        }
        api.show3D();
        return;
      }
      if (id === "grading") {
        if (action === "split") {
          if (split.length >= 6) {
            info(
              id,
              "Six split lines are in use. Remove a split to add another.",
            );
            return;
          }
          draw("Place the two ends of the split", 2, 2, (points) => {
            pushGrade();
            split.push(points);
            gradeEdits = {};
            doGrade();
          });
          return;
        }
        if (action === "report") {
          doGrade();
          if (grade) window.LandformGradesReport.open({site, grid:baseGrid(), grade, interval:grade.contourInterval, ratio:number(id, "ratio"), contours});
          return;
        }
        if (action === "ground" || action === "design") {
          csvGrade(action === "design");
          return;
        }
        if (action === "undo") {
          const prior = history.pop();
          if (prior) {
            const p = JSON.parse(prior);
            gradeEdits = p.gradeEdits;
            split = p.split;
            key(id, "ratio").value = p.ratio;
          }
        } else {
          pushGrade();
          if (action === "clear") {
            split = [];
            gradeEdits = {};
          }
          if (action === "fit") gradeEdits = {};
          if (action === "fitOne") delete gradeEdits[value(id, "zone")];
        }
        doGrade();
        return;
      }
      if (id === "profile") {
        if (action === "probe") {
          draw("Choose a ground point", 1, 1, ([p]) => {
            info(
              id,
              () =>
                "Ground " +
                U.format(api.getRawGrid().at(...p), "ft", 2) +
                " · Local east " +
                U.format(p[0], "ft") +
                ", south " +
                U.format(p[1], "ft"),
            );
            api.setOverlay(id, [
              ...(routes.profile || []),
              { points: [p], color: "#ae5627", legendLabel:"Ground probe" },
            ]);
          });
          return;
        }
        if (action === "editProfile") {
          if (survey.length < 2) {
            info(id, "Draw a profile before editing its vertices.");
            return;
          }
          api.draw({
            label: "Edit the profile",
            min: 2,
            max: 200,
            initialPoints: survey,
            onDone: (points) => {
              survey = points;
              doProfile();
            },
          });
          return;
        }
        if (action === "draw" || action === "add") {
          draw(
            "Draw the elevation profile",
            action === "draw" || !survey.length ? 2 : 1,
            200,
            (points) => {
              survey = action === "draw" ? points : survey.concat(points);
              doProfile();
            },
          );
          return;
        }
        if (action === "undo") {
          survey.pop();
          doProfile();
          return;
        }
        if (action === "export" && survey.length >= 2) {
          const samples = panel(id).samples;
          const conv = window.LandformIO.transform(site);
          const metric = U.isMetric();
          api.download(
            "ground-profile.csv",
            "distance_ft,east_ft,south_ft,elevation_ft,grade_pct,longitude,latitude" +
              (metric ? ",distance_m,east_m,south_m,elevation_m" : "") + "\r\n" +
              samples
                .map((p) =>
                  [
                    p.d,
                    p.x,
                    p.y,
                    Number.isFinite(p.z) ? p.z : "",
                    Number.isFinite(p.grade) ? p.grade : "",
                    ...(conv?.toGeo(p.x, p.y) ?? ["", ""]),
                    ...(metric ? [p.d,p.x,p.y,p.z].map(v=>Number.isFinite(v) ? v*.3048 : "") : []),
                  ].join(","),
                )
                .join("\r\n"),
            "text/csv",
          );
        }
        return;
      }
      if (id === "pond") {
        if (action === "end-fill") {
          fillOpen = false;
          hideScenario("pond");
          panel("pond").querySelector('[data-act="end-fill"]').hidden = true;
          key("pond", "stage").value = staticStage;
          poolLevel = null;
          renderPond();
          return;
        }
        if (action === "fill") {
          if (!pond) {
            doPond();
            if (!pond) return;
          }
          if (!curve?.volume) {
            info("pond", "The mapped basin has no fillable storage.");
            return;
          }
          if (!fillOpen) staticStage = number("pond", "stage");
          fillOpen = true;
          panel("pond").querySelector('[data-act="end-fill"]').hidden = false;
          showFillTime();
          api.timeline.toggle("pond");
          return;
        }
        if (action === "solve") { doPond(); return; }
        if (action === "seed")
          draw("Choose the pool basin or upstream side", 1, 1, ([p]) => {
            seed = p;
            pondSide = 0;
            doPond();
          });
        else if (action === "align")
          draw("Draw the valley dam crest", 2, 200, (points) => {
            align = points;
            pondSide = 0;
            key(id, "type").value = "valley";
            doPond();
          });
        else if (action === "flip" && align.length >= 2) {
          pondSide = pondSide === -1 ? 1 : -1;
          doPond();
        } else if (action === "export" && pond) {
          const spill = pond.spill ? pondOverflow(pond.spill) : [];
          return api.exportRoutes("pond-dam", [...pond.damRoutes,...spill]);
        }
        return;
      }
      if (["ditch", "dam", "culvert", "drain", "replace"].includes(action)) {
        const n = value(id, "work"),
          item = works[+n],
          kind = action === "replace" ? item?.kind : action;
        if (!kind || (action === "replace" && n === "")) return;
        draw(
          "Place " + kind + " geometry",
          kind === "drain" ? 1 : 2,
          kind === "drain" ? 1 : kind === "culvert" ? 2 : 200,
          (points) => {
            const w = { kind, points, ...fieldsForWork() };
            if (action === "replace") works[+n] = w;
            else works.push(w);
            doDrain();
            key(id, "work").value = String(
              action === "replace" ? +n : works.length - 1,
            );
          },
        );
        return;
      }
      if (action === "dab") {
        if (brushes.length >= 80) {
          info(id, "Clear or undo terrain edits before placing more.");
          return;
        }
        draw("Place terrain brush", 1, 1, ([center]) => {
          const mode = value(id, "brush");
          brushUndo.push([...brushes]);
          brushes.push({
            mode,
            center,
            radius: number(id, "radiusBrush"),
            strength: number(id, "strength") / 100,
            target: baseGrid().at(...center),
            delta: (mode === "lower" ? -1 : 1) * Math.abs(number(id, "offset")),
          });
          saveShapes();
          doDrain();
        });
        return;
      }
      if (action === "clearShape") {
        brushUndo.push([...brushes]);
        brushes = [];
        saveShapes();
        doDrain();
        return;
      }
      if (action === "shape") {
        if (brushes.length >= 80) return;
        draw("Outline terrain adjustment", 3, 120, (points) => {
          brushUndo.push([...brushes]);
          brushes.push({ points, delta: number(id, "offset") });
          saveShapes();
          doDrain();
        });
        return;
      }
      if (action === "undoShape") {
        if (brushUndo.length) brushes = brushUndo.pop();
        else brushes.pop();
        saveShapes();
        doDrain();
        return;
      }
      if (action === "followFlow") { playFlowInspection(); return; }
      if (action === "stopFlow") { stopFlowInspection(true); return; }
      if (action === "probeFlow") {
        stopFlowInspection(true);
        flowPath = null;
        draw("Choose a point to trace its terrain flow route",1,1,([p])=>{
          runoffProbe=p;
          if (water) drawWater();
          else doDrain();
          if (water) api.showDesign();
        });
        return;
      }
      if (action === "focusOutlet") {
        const outlet = flowOutlets.find(item=>String(item.index)===value("drainage","outlet"));
        if (outlet) {
          api.showDesign();
          api.focusTerrain?.([outlet.point.x,outlet.point.y]);
        }
        return;
      }
      if (action === "analyze") {
        if (stormOpen) endStorm();
        else doDrain();
        if (water) api.showDesign();
        return;
      }
      if (action === "tabletop") {
        if (!water?.channels || !api.inspectScenario) return;
        stopFlowInspection(true);
        api.timeline.pause();
        const frame = rain;
        const settings = water.stormSettings;
        const g = water.g;
        api.inspectScenario({
          step: g.step, threshold: water.channels.threshold / 43560,
          grading: !!water.designGrade, edited: !!(works.length || brushes.length),
          watersheds: on(id, "watersheds"),
          storm: frame && {
            minutes: frame.minutes, duration: settings.duration, intensity: settings.intensity,
            infiltration: settings.infiltration, hold: settings.hold,
            radius: settings.center ? settings.radius : null,
            applied: frame.rain, infiltrated: frame.infiltrated, discharged: frame.out,
            unknown: frame.unknown, depth: frame.depth,
            depthAt: (x, y) => lookup(g, frame.depth, x, y),
          },
        });
        return;
      }
      if (
        ["rainHere", "rainAll", "step", "reset", "play"].includes(action) &&
        !(action === "play" && api.timeline.isPlaying("drainage")) &&
        !readStormSettings(true)
      )
        return;
      if (action === "rainHere") {
        draw("Place the storm center", 1, 1, ([p]) => {
          if (!readStormSettings(true)) return;
          rainPoint = p;
          api.timeline.pause();
          stormOpen = false;
          doDrain();
          seekStorm(0);
          if (rain) api.showDesign();
        });
        return;
      }
      if (action === "rainAll") {
        rainPoint = null;
        api.timeline.pause();
        stormOpen = false;
        doDrain();
        seekStorm(0);
        if (rain) api.showDesign();
        return;
      }
      if (action === "reset") {
        api.timeline.pause();
        seekStorm(0);
        if (rain) api.showDesign();
        return;
      }
      if (action === "step") {
        api.timeline.pause();
        seekStorm((rain?.minutes || 0) + 5);
        if (rain) api.showDesign();
        return;
      }
      if (action === "play") {
        stopFlowInspection(true);
        if (!storm || !rain) seekStorm(0);
        else showStormTime();
        if (storm) api.timeline.toggle("drainage");
        return;
      }
      if (action === "export") {
        if (!water) doDrain();
        if (water)
          return api.exportRoutes("field-drainage", drainageExport);
        return;
      }
      if (action === "reverse" || action === "delete") {
        const n = value(id, "work");
        if (n === "") return;
        if (action === "reverse") {
          const work = works[+n];
          work.points.reverse();
          if (work.kind === "culvert") {
            [work.depth, work.outDepth] = [work.outDepth, work.depth];
            U.write(key(id,"depth"),work.depth);
            U.write(key(id,"outDepth"),work.outDepth);
          }
        } else works.splice(+n, 1);
      }
      doDrain();
    }
    panel("drainage").querySelector("[data-flow-position]").addEventListener("input",event=>{
      const value = event.target.valueAsNumber;
      if (!flowPath?.length) return;
      stopFlowInspection();
      api.timeline.pause();
      setFlowPosition(value*flowPath.length,true);
    });
    panel("drainage").querySelector("[data-flow-controls]").addEventListener("toggle",event=>{
      if (!event.currentTarget.open) stopFlowInspection(true);
    });
    document.addEventListener("visibilitychange",()=>{if(document.hidden)stopFlowInspection(true);});
    panel("drainage")
      .querySelector("[data-storm-controls]")
      .addEventListener("toggle", (e) => {
        if (!e.currentTarget.open && stormOpen) endStorm();
      });
    // Stop the clock before the next tick can overwrite a partially edited
    // stage or apply a new storm parameter to an advancing frame.
    const playbackInputs = {
      pond: new Set([
        "stage",
        "fillMinutes",
        "type",
        "depth",
        "freeboard",
        "width",
        "side",
      ]),
      drainage: new Set([
        "surface",
        "rain",
        "infil",
        "duration",
        "radius",
        "hold",
        "width",
        "depth",
        "outDepth",
        "side",
        "riser",
        "size",
      ]),
    };
    for (const [id, keys] of Object.entries(playbackInputs)) {
      const pauseForEdit = (e) => {
        const k = e.target.dataset.key;
        if (!keys.has(k)) return;
        if (api.timeline.isPlaying(id)) api.timeline.pause();
        if (
          id === "drainage" &&
          e.type !== "focusin" &&
          ["duration", "rain", "infil", "radius"].includes(k)
        )
          readStormSettings(true);
      };
      for (const type of ["focusin", "input", "change"])
        panel(id).addEventListener(type, pauseForEdit);
    }
    for (const id of ["profile", "drainage", "grading", "pond"]) {
      const el = panel(id);
      U.bind(el);
      el.addEventListener("click", async (e) => {
        const b = e.target.closest("[data-act]");
        if (!b) return;
        try {
          await actions(id, b.dataset.act);
        } catch (error) {
          info(id, error.message || "This operation could not finish.");
        }
      });
      el.addEventListener("input", (e) => {
        if (id === "profile" && e.target.dataset.key === "station")
          readStation();
      });
      let undoInput = null;
      el.addEventListener("focusout", () => {
        undoInput = null;
      });
      U.onSettingsChange(el, api.getSite, (e) => {
        const k = e.target.dataset.key;
        if (
          !k ||
          !e.target.validity.valid ||
          (e.target.value === "" && k !== "work" && k !== "zone")
        )
          return;
        if (site.dataset?.planningAllowed === false && id !== "profile") return;
        if (id === "grading") {
          if (k === "zone") {
            const p = grade?.planes.get(value(id, k));
            if (p) {
              key(id, "slope").value = p.slope.toFixed(3);
              key(id, "heading").value = p.heading.toFixed(1);
            }
            return;
          }
          if (k === "heading" || k === "slope") {
            if (undoInput !== e.target) pushGrade();
            undoInput = e.target;
            gradeEdits[value(id, "zone")] = {
              slope: number(id, "slope"),
              heading: number(id, "heading"),
            };
          }
          doGrade(e.target);
        } else if (id === "pond") {
          if (k === "stage") {
            poolLevel = null;
            renderPond();
          } else if (["surface", "borrow", "fillMinutes"].includes(k))
            renderPond();
          else doPond();
        } else if (id === "drainage") {
          if (k === "speed" && storm) {
            showStormTime();
            saveWork();
            return;
          }
          if (water && ["detail","watersheds","outlet","xray"].includes(k)) {
            drawWater();
            return;
          }
          const index = value(id, "work"),
            w = index === "" ? null : works[+index];
          if (k === "work") {
            if (w)
              for (const prop of Object.keys(fieldsForWork()))
                U.write(key(id, prop), w[prop]);
            return;
          }
          if (w && Object.hasOwn(fieldsForWork(), k))
            Object.assign(w, fieldsForWork());
          doDrain();
        }
      });
    }
    const storedControls = [];
    for (const id of ["grading", "pond", "drainage"]) {
      for (const input of panel(id).querySelectorAll("[data-key]")) {
        const k = input.dataset.key;
        if (["work", "zone", "stage", "outlet"].includes(k)) continue;
        const read = () =>
          input.type === "checkbox"
            ? input.checked
            : input.type === "number"
              ? U.read(input)
              : input.value;
        const write = (v) => {
          if (input.type === "checkbox") input.checked = Boolean(v);
          else if (input.type === "number") {
            if (Number.isFinite(v)) U.write(input, v);
          } else if ([...input.options].some((o) => o.value === v))
            input.value = v;
        };
        storedControls.push({
          key: id + "." + k,
          read,
          write,
          initial: read(),
        });
      }
    }
    let stateKey = "",
      lastSaved = "",
      restoring = false;
    function projectField() {
      const controls = Object.fromEntries(
        storedControls.map((c) => [c.key, c.read()]),
      );
      // Other workbenches save through the same routine during a seek. Store
      // the last complete storm settings together while the form has a draft.
      Object.assign(controls, committedStormControls);
      return {
        controls,
        gradeEdits,
        split,
        works,
        align,
        seed,
        pondSide,
        pondModeled:Boolean(pond),
        survey,
        rainPoint,
        graded: Boolean(grade),
        traced: Boolean(water),
      };
    }
    function saveWork() {
      if (!stateKey || restoring || site?.privateProject) return;
      const json = JSON.stringify(projectField());
      if (lastSaved === json) return;
      try {
        localStorage.setItem(stateKey, json);
        lastSaved = json;
      } catch {}
    }
    window.addEventListener("pagehide", saveWork);
    function refresh(fieldDraft) {
      stopFlowInspection(true);
      flowPath = null;
      renderFlowInspection();
      if (stateKey) saveWork();
      restoring = true;
      hideScenario("drainage");
      hideScenario("pond");
      panel("drainage").querySelector("[data-storm-validation]").hidden = true;
      stormOpen = fillOpen = false;
      storm = curve = poolLevel = null;
      key("pond", "stage").value = 100;
      fillDuration = 120;
      staticStage = 100;
      panel("pond").querySelector('[data-act="end-fill"]').hidden = true;
      modified = null;
      brushUndo = [];
      site = api.getSite();
      grade = water = pond = rain = seed = rainPoint = runoffProbe = null;
      flowOutlets = [];
      drainageExport = [];
      key("drainage", "outlet").replaceChildren(new Option("Choose an outlet", ""));
      panel("drainage").querySelector("[data-flow-summary]").hidden = true;
      panel("drainage").querySelector("[data-flow-probe]").textContent = "";
      panel("drainage").querySelector("[data-pipe-runoff]").textContent = "";
      survey = [];
      split = [];
      history = [];
      works = [];
      routes = {};
      align = [];
      pondSide = 0;
      gradeEdits = {};
      brushes = [];
      stateKey = api.storageKey("earthworks");
      try {
        lastSaved = fieldDraft || site.privateProject ? JSON.stringify(fieldDraft || site.projectField || {}) : (stateKey && localStorage.getItem(stateKey)) || "";
      } catch {
        lastSaved = "";
      }
      let saved = {};
      try {
        saved = JSON.parse(lastSaved) || {};
      } catch {}
      for (const c of storedControls)
        c.write(saved.controls?.[c.key] ?? c.initial);
      let restoredStorm = readStormSettings();
      if (!restoredStorm) {
        for (const c of storedControls) {
          if (
            [
              "drainage.rain",
              "drainage.infil",
              "drainage.duration",
              "drainage.radius",
            ].includes(c.key)
          )
            c.write(c.initial);
        }
        restoredStorm = readStormSettings();
      }
      commitStormControls(restoredStorm);
      const path = (v) =>
        Array.isArray(v) &&
        v.length <= 50000 &&
        v.every(
          (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite),
        );
      const point = (v) => (path([v]) ? v : null);
      survey = path(saved.survey) ? saved.survey : [];
      split = Array.isArray(saved.split)
        ? saved.split.filter((p) => path(p) && p.length === 2).slice(0, 6)
        : [];
      gradeEdits = Object.fromEntries(
        Object.entries(saved.gradeEdits || {}).filter(
          ([, p]) =>
            p && Number.isFinite(p.slope) && Number.isFinite(p.heading),
        ),
      );
      works = Array.isArray(saved.works)
        ? saved.works.filter(
            (w) =>
              w &&
              ["ditch", "dam", "culvert", "drain"].includes(w.kind) &&
              path(w.points) &&
              w.points.length > 0,
          )
        : [];
      align = path(saved.align) ? saved.align : [];
      seed = point(saved.seed);
      pondSide = Math.sign(saved.pondSide || 0);
      rainPoint = point(saved.rainPoint);
      cacheKey = api.localKey(
        "landform-sculpt-v1:" +
        JSON.stringify([
          site.dataset?.crs,
          site.dataset?.referenceFrame || site.dataset?.extent,
          site.name,
          site.boundary,
        ]));
      try {
        const stored = fieldDraft || site.privateProject ? saved.brushes || [] : JSON.parse((cacheKey && localStorage.getItem(cacheKey)) || "[]");
        brushes = stored
          .filter(
            (b) =>
              (Array.isArray(b.points) ||
                (Array.isArray(b.center) && b.radius > 0)) &&
              Number.isFinite(b.delta),
          )
          .slice(0, 80);
      } catch {}
      key("grading", "zone").replaceChildren();
      key("drainage", "work").replaceChildren(
        new Option("New intervention", ""),
      );
      panel("profile").samples = [];
      panel("profile").querySelector("svg").updateFieldUnits = null;
      panel("profile").querySelector("svg").selectStation = null;
      panel("profile").querySelector("svg").replaceChildren();
      panel("profile").querySelector("[data-reading]").textContent = "";
      for (const id of ["drainage", "grading", "pond", "profile"]) {
        const blocked =
          id !== "profile" && site.dataset?.planningAllowed === false;
        for (const input of panel(id).querySelectorAll("button,input,select"))
          input.disabled = blocked;
        info(
          id,
          blocked
            ? "This design requires finer bare-earth elevation."
            : {
                drainage:
                  "Trace flow paths to see how water leaves this field.",
                grading: "Fit the field to estimate cut and fill.",
                pond: "Calculate a ring embankment from the study area or draw a valley dam crest.",
                profile: "Draw a path or inspect an elevation on the map.",
              }[id],
        );
      }
      if (site.dataset?.planningAllowed !== false) {
        if (saved.graded) doGrade();
        if (saved.pondModeled || seed || align.length >= 2) doPond();
        if (saved.traced || works.length) doDrain();
      }
      if (!pond) panel("pond").querySelector('[data-act="export"]').disabled = true;
      if (align.length < 2 || value("pond","type") !== "valley") panel("pond").querySelector('[data-act="flip"]').disabled = true;
      if (survey.length >= 2) doProfile();
      restoring = false;
    }
    U.subscribe(() => {
      for (const [id, msg] of messages)
        if (typeof msg === "function") info(id, msg);
      panel("profile").querySelector("svg").updateFieldUnits?.();
      if (panel("profile").samples?.length) readStation();
      renderFlowInspection();
    });
    return {
      refresh,
      projectField: () => ({...projectField(), brushes}),
      baseGrid,
      activate(id) {
        active = id;
        if (id !== "drainage") { stopFlowInspection(true); hideScenario("drainage"); }
        if (id !== "pond") hideScenario("pond");
        if (id === "drainage") {
          if (
            water &&
            value("drainage", "surface") === "grade" &&
            water.designGrade !== grade
          )
            doDrain();
          else showStormTime();
        }
        if (id === "pond") showFillTime();
      },
      gradeAt: (x, y) => grade?.at(x, y) ?? NaN,
      report(id) {
        if (id === "grading" && grade) {
          const changes = grade.samples.map((p) => p.delta);
          return (
            "Field grading · " +
            stat(id) +
            " Maximum cut " +
            U.format(Math.max(0, -Math.min(...changes)), "ft", 2) +
            " · Maximum fill " +
            U.format(Math.max(0, ...changes), "ft", 2) +
            ". " +
            Array.from(
              grade.planes.values(),
              (p, i) =>
                "Plane " +
                (i + 1) +
                " falls " +
                fmt(p.slope, 3) +
                "% toward " +
                fmt(p.heading, 1) +
                "°",
            ).join(". ") +
            "."
          );
        }
        return id === "pond" && pond
          ? "Pond design · " + stat(id)
          : id === "drainage" && water
            ? "Drainage · " + stat(id)
            : "";
      },
    };
  }
  return { mount, stormModel, pondFillCurve, drainageChannels };
})();
