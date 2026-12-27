"use strict";

window.LandformIrrigation = (() => {
  const acre = 43560;
  const soils = { "Clay loam": [50, 3.25], "Silty clay loam": [65, 3.4], "Silt loam": [90, 3.75], "Loam": [140, 4], "Sandy loam": [210, 4.25] };
  const palette = { levee: "#b35a18", well: "#285f9a", pipe: "#3f75ba", main: "#254989", lateral: "#007f85", installed: "#73756f", outlet: "#784c9c", control: "#9e4764", exclusion: "#ad5943", zone: "#69619f", spill:"#1584aa", breach:"#b9482b" };
  const alignmentLabels = {
    levee:"Proposed levee", well:"Irrigation well", pipe:"Supply pipe", main:"Proposed collector",
    lateral:"Proposed lateral", installed:"Recorded tile", outlet:"Tile outlet", control:"Proposed control",
    exclusion:"No tile", zone:"Spacing zone", spill:"Spill or controlled overflow", breach:"Breach",
  };
  function alignmentLabel(r) {
    if (r.dashed && (r.kind === "main" || r.kind === "lateral")) return "Rejected pipe";
    if (r.kind === "zone" && r.color === palette.exclusion) return alignmentLabels.exclusion;
    if (r.kind === "spill" && r.derived && r.color !== palette.spill) return "Overtopped or eroding crest";
    return alignmentLabels[r.kind] || "Field alignment";
  }
  const leveeDefaults = { style: "Curved", surface: "Existing ground", interval: 1, smooth: 0, turn: 0, mode:"Off", height:1, rain:2, rainBaseline:"Filled paddies", hours:2, soak:.02, pump:1000, washout:false, spillDepth:.25 };
  const tileDefaults = { pattern: "Parallel", soil: "Silt loam", spacing: 90, depth: 3.75, cover: .5, maxDepth: 12, grade: .15, outletDepth: 4, coefficient: .375, price: 1.5, priceByDiameter: true, price5: 1.85, price6: 2.25, price8: 3.1, price10: 4.25, price12: 5.75,
    price15: 8, price18: 11, price24: 16, price30: 25, price36: 35, price48: 55, outletType: "Gravity", zoneLayout:"Parallel", control: false, rise: 2, bearing: 90, curve: false, coverage: 100, storm: 1, hours: 24, recoveryHours: 96, soak: 0, recoveryCase:"With tile", xray:true, azimuth:35, exaggeration:3 };
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const length = points => points.slice(1).reduce((sum, p, i) => sum + dist(points[i], p), 0);
  const mix = (a, b, f) => [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])];
  const inside = (p, polygon) => {
    let yes = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const [x, y] = polygon[i], [xx, yy] = polygon[j];
      if ((y > p[1]) !== (yy > p[1]) && p[0] < (xx - x) * (p[1] - y) / (yy - y) + x) yes = !yes;
    }
    return yes;
  };
  const format = (n, digits = 0) => Number.isFinite(n) ? n.toLocaleString("en-US", { maximumFractionDigits: digits }) : "—";
  const clampMinutes = (minutes, duration) => Math.max(0, Math.min(duration, Number.isFinite(minutes) ? minutes : 0));
  function formatMinutes(minutes) {
    const total = Math.round(minutes);
    const hours = Math.floor(total / 60);
    const remainder = total % 60;
    return [hours ? hours + " h" : "", remainder || !hours ? remainder + " min" : ""].filter(Boolean).join(" ");
  }
  const route = (kind, points, name, extra = {}) => ({ kind, points, name, color: palette[kind], width: kind === "main" ? 3.5 : 2, marker: points.length === 1, ...extra });

  function shapeId(kind, points) {
    let first = 2166136261, second = 5381;
    const start = points[0], end = points.at(-1);
    const reverse = start[0] > end[0] || start[0] === end[0] && start[1] > end[1];
    for (let i = 0; i < points.length; i++) {
      const p = points[reverse ? points.length - 1 - i : i];
      for (const coordinate of p.slice(0, 2)) {
        const value = Math.round(coordinate * 1000);
        first = Math.imul(first ^ value, 16777619);
        second = Math.imul(second, 33) ^ value;
      }
    }
    return kind + ":" + points.length + ":" + (first >>> 0).toString(36) + ":" + (second >>> 0).toString(36);
  }
  const identity = r => r.id ?? r.name;

  function fitPlane(cells) {
    const n = cells.length;
    if (!n) return null;
    let x = 0, y = 0, z = 0;
    for (const c of cells) { x += c.x / n; y += c.y / n; z += c.z / n; }
    let xx = 0, yy = 0, xy = 0, xz = 0, yz = 0;
    for (const c of cells) {
      const dx = c.x - x, dy = c.y - y;
      xx += dx * dx; yy += dy * dy; xy += dx * dy;
      xz += dx * (c.z - z); yz += dy * (c.z - z);
    }
    const det = xx * yy - xy * xy;
    return { x, y, z, dx: det > 0 ? (xz * yy - yz * xy) / det : 0, dy: det > 0 ? (yz * xx - xz * xy) / det : 0 };
  }

  function joinEdges(edges) {
    const key = p => p[0].toFixed(4) + "/" + p[1].toFixed(4);
    const links = new Map();
    edges.forEach((pair, i) => pair.forEach(p => {
      const k = key(p);
      if (!links.has(k)) links.set(k, []);
      links.get(k).push(i);
    }));
    const used = new Set(), paths = [];
    const walk = (point, index) => {
      const line = [point];
      while (!used.has(index)) {
        used.add(index);
        const [a, b] = edges[index];
        point = key(point) === key(a) ? b : a;
        line.push(point);
        index = links.get(key(point)).find(i => !used.has(i));
        if (index === undefined) break;
      }
      if (length(line) > .1) paths.push(line);
    };
    edges.forEach((e, i) => {
      const start = e.find(p => links.get(key(p)).length === 1);
      if (start && !used.has(i)) walk(start, i);
    });
    edges.forEach((e, i) => { if (!used.has(i)) walk(e[0], i); });
    return paths;
  }

  function levees(grid, config = {}, designZ) {
    const s = { ...leveeDefaults, ...config };
    const cells = grid.cells.map(c => ({ ...c, z: s.surface === "Grading design" ? designZ?.(c.x, c.y) : c.z })).filter(c => Number.isFinite(c.z));
    const plane = fitPlane(cells);
    if (!plane) return { routes: [], note: s.surface === "Grading design" ? "Calculate a grading design to use its elevations." : "No elevation samples in the field." };
    const theta = s.turn * Math.PI / 180;
    const dx = plane.dx * Math.cos(theta) - plane.dy * Math.sin(theta);
    const dy = plane.dx * Math.sin(theta) + plane.dy * Math.cos(theta);
    const samples = new Map(cells.map(c => [c.i, s.style === "Straight" ? { ...c, z: plane.z + dx * (c.x - plane.x) + dy * (c.y - plane.y) } : c]));
    let low = Infinity, high = -Infinity;
    for (const c of samples.values()) { low = Math.min(low, c.z); high = Math.max(high, c.z); }
    if (!(s.interval >= .1) || (high - low) / s.interval > 400) return { routes: [], note: "Increase the levee drop to keep the layout within 400 elevation levels." };
    const contours = new Map();
    for (const a of samples.values()) {
      if (a.i % grid.cols === grid.cols - 1) continue;
      const b = samples.get(a.i + 1), c = samples.get(a.i + grid.cols + 1), d = samples.get(a.i + grid.cols);
      if (!b || !c || !d) continue;
      for (const tri of [[a,b,c],[a,c,d]]) {
        const zs = tri.map(p => p.z);
        const last = Math.ceil(Math.max(...zs) / s.interval) - 1;
        for (let level = Math.ceil(Math.min(...zs) / s.interval); level <= last; level++) {
          const z = level * s.interval;
          const hits = [];
          for (let k = 0; k < 3; k++) {
            const p = tri[k], q = tri[(k + 1) % 3];
            if ((p.z > z) === (q.z > z)) continue;
            hits.push(mix([p.x,p.y], [q.x,q.y], (z - p.z) / (q.z - p.z)));
          }
          if (hits.length !== 2 || dist(...hits) < .0001) continue;
          if (!contours.has(level)) contours.set(level, []);
          contours.get(level).push(hits);
        }
      }
    }
    const routes = [];
    for (const [level, edges] of [...contours].sort((a,b) => a[0]-b[0])) {
      for (let points of joinEdges(edges)) {
        if (length(points) < grid.step) continue;
        if (s.smooth > 0) points = points.map((p,i) => i && i < points.length - 1 ? mix(p, mix(points[i-1],points[i+1],.5), s.smooth / 100) : p);
        routes.push(route("levee", points, "Levee " + (routes.length + 1),
          { id: shapeId("levee", points), elevation: level * s.interval }));
      }
    }
    return { routes, note: routes.length ? "" : "The selected drop produces no levees on this surface." };
  }

  function sampleLine(points, step) {
    const output = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const n = Math.max(1, Math.ceil(dist(points[i-1],points[i]) / step));
      for (let t = 1; t <= n; t++) output.push(mix(points[i-1],points[i],t/n));
    }
    return output;
  }

  function pipeCapacity(diameter, grade) {
    const d = diameter / 12;
    return 1.486 / .015 * Math.PI * d*d/4 * (d/4)**(2/3) * Math.sqrt(grade/100);
  }

  function invert(points, sample, startZ, minGrade, targetDepth) {
    let station = 0, minimumCover = Infinity;
    const profile = points.map((p,i) => {
      if (i) station += dist(points[i-1],p);
      return { station, ground: sample(...p) };
    });
    if (!profile.every(p => Number.isFinite(p.ground)) || !Number.isFinite(startZ)) return { minimumCover: NaN, profile: [] };
    // A pipe rises toward its upstream end. Cap the local slope by every downstream cover constraint.
    let grade = Infinity;
    for (const p of profile.slice(1)) if (p.station) grade = Math.min(grade, (p.ground - targetDepth - startZ)/p.station);
    const slope = Math.max(minGrade/100, Number.isFinite(grade) ? grade : 0);
    for (const p of profile) {
      p.invert = startZ + slope * p.station;
      minimumCover = Math.min(minimumCover, p.ground - p.invert);
    }
    return { profile, minimumCover, slope };
  }

  function nearestOnLine(p, points) {
    let best = { distance: Infinity };
    let station = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i-1], b = points[i], span = dist(a,b);
      if (!span) continue;
      const t = Math.max(0,Math.min(1,((p[0]-a[0])*(b[0]-a[0])+(p[1]-a[1])*(b[1]-a[1]))/(span*span)));
      const q = mix(a,b,t), distance = dist(p,q);
      if (distance < best.distance) best = { distance, point: q, station: station + span*t };
      station += span;
    }
    return best;
  }

  function tileRecovery(config, fraction, minutes = config.hours * 60) {
    const days = Math.max(0, minutes) / 1440;
    const drained = Math.max(0, config.storm - config.soak * days);
    const connected = Math.max(0, drained - config.coefficient * days);
    const withTile = fraction * connected + (1 - fraction) * drained;
    return {drained, withTile};
  }

  function outletSpecs(edits, fallback, config) {
    const owned = edits.outlets?.length ? edits.outlets
      : edits.outlet ? [{ id: "outlet:1", point: edits.outlet }] : [{ id: "outlet:auto", point: fallback }];
    return owned.map(outlet => ({
      ...outlet, type: outlet.type ?? config.outletType, depth: outlet.depth ?? config.outletDepth
    }));
  }

  function connectPipes(pipes, outlets, grid, usable) {
    const mains = pipes.filter(pipe => pipe.kind === "main");
    const laterals = pipes.filter(pipe => pipe.kind === "lateral");
    const joined = [];
    const tolerance = Math.max(1, Math.min(12, grid.step));
    for (const pipe of pipes) {
      pipe.validRoute = pipe.points.every(usable);
      pipe.length = length(pipe.points);
      if (!pipe.validRoute) pipe.issue = "Crosses excluded or missing terrain";
    }
    function attach(pipe, match) {
      if (match.reverse) pipe.points.reverse();
      const snap = dist(pipe.points[0], match.point);
      if (snap > .001) pipe.points.unshift(match.point);
      else pipe.points[0] = match.point;
      if (!pipe.points.every(usable) || snap > .001 && !usable(mix(pipe.points[0], pipe.points[1], .5))) {
        pipe.issue = "Connection crosses excluded or missing terrain";
        return false;
      }
      pipe.outlet = match.outlet ?? match.parent.outlet;
      pipe.parent = match.parent;
      if (match.parent) match.parent.junctions.push({ pipe, station: match.station });
      pipe.junctions = [];
      joined.push(pipe);
      return true;
    }
    function closest(pipe, choices) {
      let best;
      for (const reverse of [false, true]) {
        const point = reverse ? pipe.points.at(-1) : pipe.points[0];
        for (const choice of choices(point)) {
          if (choice.distance <= tolerance && (!best || choice.distance < best.distance)) best = { ...choice, reverse };
        }
      }
      return best;
    }
    for (const pipe of mains.filter(pipe => pipe.validRoute)) {
      const match = closest(pipe, point => outlets.map(outlet =>
        ({ outlet, point: outlet.point, distance: dist(point, outlet.point) })));
      if (match) attach(pipe, match);
    }
    const connections = point => joined.filter(pipe => pipe.kind === "main").map(parent =>
      ({ ...nearestOnLine(point, parent.points), parent }));
    // Root the graph at actual outlets before joining any other main. Only downstream
    // pipes already assigned to an outlet can accept a new branch, so cycles cannot form.
    let previous;
    do {
      previous = joined.length;
      for (const pipe of mains.filter(pipe => pipe.validRoute && !pipe.outlet && !pipe.issue)) {
        const match = closest(pipe, connections);
        if (match) attach(pipe, match);
      }
    } while (joined.length > previous);
    for (const pipe of laterals.filter(pipe => pipe.validRoute)) {
      const match = closest(pipe, connections);
      if (match) attach(pipe, match);
    }
    for (const pipe of pipes) if (!pipe.outlet && !pipe.issue) pipe.issue = "Needs a connection to an outlet";
    return joined;
  }

  function eligiblePrefix(points, ground, config, minimumStart) {
    let previous = points[0];
    let invert = minimumStart;
    const grade = config.grade / 100;
    for (const [index,point] of points.entries()) {
      const z = ground(...point);
      invert = Math.max(invert + grade * dist(previous,point),z-config.maxDepth);
      if (!(invert <= z-config.depth+1e-7)) return index;
      previous = point;
    }
    return points.length;
  }

  function minimumJunctionInvert(node) {
    let rise=0, low=-Infinity;
    while (node) {
      low = Math.max(low,node.floor+rise);
      rise += node.rise ?? 0;
      node = node.prev;
    }
    return low;
  }

  function invertNetwork(joined, config, ground) {
    const slope = config.grade / 100;
    const maxDepth = Math.max(config.depth, config.maxDepth);
    const outletNodes = new Map();
    function outletNode(outlet) {
      if (outletNodes.has(outlet.id)) return outletNodes.get(outlet.id);
      const z = ground(...outlet.point);
      const preferred = z - Math.max(outlet.depth, outlet.type === "Pump" ? config.depth : 0);
      const node = {
        point: outlet.point, ground: z, station: 0,
        ceiling: Math.min(z - config.depth, preferred),
        floor: outlet.type === "Gravity" ? preferred : z - Math.max(maxDepth, outlet.depth)
      };
      outletNodes.set(outlet.id, node);
      return node;
    }
    for (const pipe of joined) {
      const link = pipe.parent ? pipe.joinNode : outletNode(pipe.outlet);
      if (pipe.parent && !pipe.parent.nodes) {
        pipe.issue = "Downstream collector cannot meet grade and depth";
        continue;
      }
      const pieces = [];
      let station = 0;
      for (const [i, point] of pipe.points.entries()) {
        if (i) station += dist(pipe.points[i - 1], point);
        if (!pieces.length || station > pieces.at(-1).station + .0001) pieces.push({ station, point });
      }
      const joins = pipe.junctions.slice().sort((a, b) => a.station - b.station);
      // Each join is an explicit sample on its collector. Different child profiles
      // meeting here must use the exact same computed invert.
      let segment = 0;
      for (const j of joins) {
        while (segment < pieces.length - 2 && pieces[segment + 1].station < j.station) segment++;
        const a = pieces[segment], b = pieces[segment + 1];
        const fraction = (j.station - a.station) / (b.station - a.station);
        const point = mix(a.point, b.point, Math.max(0, Math.min(1, fraction)));
        j.piece = { station: j.station, point, child: j.pipe };
      }
      let samples = pieces.concat(joins.map(j => j.piece)).sort((a,b) => a.station - b.station);
      if (pipe.kind === "lateral" && !pipe.manual && !pipe.edited) {
        const limit = eligiblePrefix(samples.map(s=>s.point),ground,config,minimumJunctionInvert(link));
        if (limit >= 2 && limit < samples.length) {
          samples=samples.slice(0,limit);
          pipe.shortened=true;
        }
      }
      const nodes = [];
      let previous = link;
      for (const sample of samples) {
        if (nodes.length && sample.station <= nodes.at(-1).station + .0001) {
          if (sample.child) sample.child.joinNode = previous;
          continue;
        }
        const g = ground(...sample.point);
        const rise = (sample.station - (nodes.length ? previous.station : 0)) * slope;
        const node = { ...sample, ground: g, floor: g - maxDepth, ceiling: g - config.depth, prev: previous, rise };
        nodes.push(node);
        if (sample.child) sample.child.joinNode = node;
        previous = node;
      }
      for (let i = nodes.length - 2; i >= 0; i--) {
        nodes[i].ceiling = Math.min(nodes[i].ceiling, nodes[i + 1].ceiling - nodes[i + 1].rise);
      }
      if (!nodes.every(node => Number.isFinite(node.ceiling) && node.ceiling >= node.floor - 1e-7)) {
        pipe.issue = "Minimum grade would exceed maximum burial depth";
        continue;
      }
      const changes = [];
      let required = nodes[0].ceiling;
      let ancestor = link;
      while (ancestor) {
        required = Math.min(required, ancestor.ceiling);
        if (!(required >= ancestor.floor - 1e-7)) break;
        changes.push([ancestor, required]);
        required -= ancestor.rise ?? 0;
        ancestor = ancestor.prev;
      }
      if (ancestor) {
        pipe.issue = pipe.parent ? "Cannot meet grade and depth through its downstream route"
          : "Outlet cannot meet grade and depth at the selected elevation";
        continue;
      }
      for (const [node, ceiling] of changes) node.ceiling = ceiling;
      pipe.nodes = nodes;
      pipe.length = nodes.at(-1).station;
      pipe.points = nodes.map(node => node.point);
    }
    for (const pipe of joined.filter(pipe => pipe.nodes)) {
      const start = pipe.parent ? pipe.joinNode : outletNodes.get(pipe.outlet.id);
      pipe.nodes[0].ceiling = start.ceiling;
      pipe.profile = pipe.nodes.map(n => ({ station: n.station, ground: n.ground, invert: n.ceiling }));
      pipe.minimumCover = Math.min(...pipe.profile.map(p => p.ground - p.invert));
      pipe.maximumCover = Math.max(...pipe.profile.map(p => p.ground - p.invert));
      pipe.slope = (pipe.profile.at(-1).invert - pipe.profile[0].invert) / pipe.length;
    }
    return outletNodes;
  }

  function networkQuantities(grid, cells, pipes, outlets, config, variablePrice) {
    const valid = pipes.filter(p => p.profile?.length);
    const assigned = new Map();
    const bank = new Map();
    const bin = Math.max(5, config.spacing / 2, ...valid.map(pipe => (pipe.spacing ?? 0) / 2));
    const binKey = (x, y) => x + "," + y;
    // Add a segment to each nearby bucket once. Coverage uses distance to the
    // actual segment and the specific zone spacing, so overlapping strips are counted once.
    for (const pipe of valid.filter(p => p.kind === "lateral")) {
      const radius = (pipe.spacing ?? config.spacing) / 2;
      for (let i = 1; i < pipe.points.length; i++) {
        const a = pipe.points[i - 1], b = pipe.points[i];
        for (let x = Math.floor((Math.min(a[0], b[0]) - radius) / bin); x <= Math.floor((Math.max(a[0], b[0]) + radius) / bin); x++) {
          for (let y = Math.floor((Math.min(a[1], b[1]) - radius) / bin); y <= Math.floor((Math.max(a[1], b[1]) + radius) / bin); y++) {
            const key = binKey(x, y);
            if (!bank.has(key)) bank.set(key, []);
            bank.get(key).push({ pipe, index: i, a, b, radius });
          }
        }
      }
    }
    for (const cell of cells) {
      const near = bank.get(binKey(Math.floor(cell.x / bin), Math.floor(cell.y / bin))) ?? [];
      let selected;
      for (const part of near) {
        const match = nearestOnLine([cell.x, cell.y], [part.a, part.b]);
        if (match.distance <= part.radius && (!selected || match.distance < selected.distance)) {
          const reach = match.distance / part.radius;
          selected = { pipe: part.pipe, index: part.index, distance: match.distance, reach };
        }
      }
      if (selected) assigned.set(cell.i, selected);
    }
    for (const pipe of valid) pipe.assigned = new Float64Array(pipe.points.length);
    const area = grid.step ** 2;
    for (const { pipe, index } of assigned.values()) pipe.assigned[index] += area;
    const byOutlet = new Map(outlets.map(outlet => [outlet.id, { outlet, flow: 0, diameter: null }]));
    const footage = new Map();
    const rates = new Map();
    const totalFlow = assigned.size * area * (config.coefficient / 12) / 86400;
    const available = [4, 5, 6, 8, 10, 12, 15, 18, 24, 30, 36, 48];
    const price = diameter => variablePrice && diameter > 4 ? config["price" + diameter] : config.price;
    let lengthFt = 0;
    let unsupported = 0;
    for (const pipe of valid.slice().reverse()) {
      const segments = [];
      let service = 0, maxSize = 0;
      for (let i = pipe.profile.length - 1; i > 0; i--) {
        const a = pipe.profile[i - 1], b = pipe.profile[i];
        const distance = b.station - a.station;
        service += pipe.assigned[i];
        const load = service * (config.coefficient / 12) / 86400;
        const grade = Math.max(config.grade, 100 * (b.invert - a.invert) / distance);
        const fit = available.find(d => pipeCapacity(d, grade) >= load);
        maxSize = fit ? Math.max(fit, maxSize) : Infinity;
        if (Number.isFinite(maxSize) && Math.min(a.ground-a.invert,b.ground-b.invert) - maxSize/12 < config.cover - 1e-7) {
          pipe.crownRejected = true;
        }
        segments.unshift({ start: i - 1, end: i, diameter: Number.isFinite(maxSize) ? maxSize : null, length: distance, grade, load });
      }
      service += pipe.assigned[0];
      if (pipe.parent) pipe.parent.assigned[pipe.parent.nodes.indexOf(pipe.joinNode)] += service;
      else {
        const outlet = byOutlet.get(pipe.outlet.id);
        outlet.flow += service * (config.coefficient / 12) / 86400;
        if (!Number.isFinite(maxSize)) outlet.overCapacity = true;
        outlet.diameter = Math.max(outlet.diameter ?? 0, Number.isFinite(maxSize) ? maxSize : 0);
      }
      pipe.diameter = Number.isFinite(maxSize) ? maxSize : null;
      if (!Number.isFinite(maxSize) || pipe.crownRejected) {
        pipe.capacityRejected = !Number.isFinite(maxSize);
        unsupported++;
        continue;
      }
      pipe.runs = [];
      for (const segment of segments) {
        const last = pipe.runs.at(-1);
        if (last?.diameter === segment.diameter) {
          last.end = segment.end;
          last.length += segment.length;
          last.maxFlow = Math.max(last.maxFlow, segment.load);
          last.minGrade = Math.min(last.minGrade, segment.grade);
        } else pipe.runs.push({ ...segment, maxFlow: segment.load, minGrade: segment.grade });
        footage.set(segment.diameter, (footage.get(segment.diameter) ?? 0) + segment.length);
        rates.set(segment.diameter, price(segment.diameter));
        lengthFt += segment.length;
      }
    }
    for (const outlet of byOutlet.values()) {
      if (outlet.flow > 0) {
        const diameter = available.find(d=>pipeCapacity(d,config.grade)>=outlet.flow);
        if (diameter) outlet.diameter = Math.max(diameter,outlet.diameter ?? 0);
        else {
          for (const pipe of valid.filter(p=>p.outlet.id === outlet.outlet.id && !p.parent && !p.capacityRejected && !p.crownRejected)) {
            pipe.capacityRejected = true;
            unsupported++;
          }
        }
      }
    }
    return {
      assigned, coverage: assigned.size / grid.cells.length, flow: totalFlow, lengthFt,
      diameter: Math.max(0, ...[...byOutlet.values()].map(o => o.diameter ?? 0)) || null,
      cost: variablePrice ? [...footage].reduce((sum, [d, feet]) => sum + feet * rates.get(d), 0) : lengthFt * config.price,
      pricing: [...footage].sort(([a], [b]) => a - b).map(([diameter, feet]) =>
        ({ diameter, feet, rate: rates.get(diameter), cost: feet * rates.get(diameter) })),
      byOutlet: [...byOutlet.values()], unsupported
    };
  }

  function tile(grid, boundary, config = {}, edits = {}) {
    const s = { ...tileDefaults, ...config };
    const { installed = [], exclusions = [], zones = [], drawn = [], removed = [] } = edits;
    const removedAreas = exclusions.concat(zones.filter(zone=>zone.zoneLayout==="No tile").map(zone=>zone.points));
    const usable = p => inside(p,boundary) && Number.isFinite(grid.at(...p)) && !removedAreas.some(zone => inside(p,zone));
    const cells = grid.cells.filter(c => usable([c.x,c.y]));
    const plane = fitPlane(cells);
    if (!plane) return { routes: [], pipes: [], note: "No eligible terrain inside this layout." };
    if (!(s.spacing >= 10 && s.grade > 0 && s.coefficient > 0)) return { routes: [], pipes: [], note: "Enter valid spacing, grade and drainage rate." };
    const invalidDepth = s.maxDepth < s.depth || s.maxDepth < s.cover+4/12;
    const excluded = new Set(removed);
    const area = grid.cells.length * grid.step**2;
    const margin = Math.max(1, Math.min(8, grid.step / 2));
    const coveredEdge = cells.filter(c => nearestOnLine([c.x, c.y], [...boundary, boundary[0]]).distance <= 1.5 * grid.step);
    const low = (coveredEdge.length ? coveredEdge : cells).reduce((m,c) => c.z < m.z ? c : m);
    const allOutlets = outletSpecs(edits, [low.x, low.y], s);
    const outlets = allOutlets.filter(o => usable(o.point));
    if (!outlets.length) return { routes: [], pipes: [], note: "Move an outlet onto covered field terrain outside excluded zones." };
    const residual = c => c.z - (plane.z + (c.x-plane.x)*plane.dx + (c.y-plane.y)*plane.dy);
    const ranked = cells.map(residual).sort((a,b) => a-b);
    const percentile = s.coverage / 100 * (s.pattern === "Targeted" ? .34 : 1);
    const wetLimit = ranked[Math.min(ranked.length - 1, Math.floor(ranked.length * percentile))];
    const lowCells = s.pattern === "Targeted" ? cells.filter(c => residual(c) <= wetLimit) : [];
    const up = Math.hypot(plane.dx,plane.dy);
    function outletFor(point) {
      return outlets.reduce((a,b) => dist(point, a.point) <= dist(point, b.point) ? a : b);
    }
    function axisAt(outlet) {
      const origin = outlet.point;
      const nearbyLows = lowCells.filter(c => outletFor([c.x,c.y]) === outlet && dist([c.x,c.y],origin) > s.spacing);
      const target = nearbyLows.length ? nearbyLows.reduce((best, cell) => {
        const score = dist([cell.x,cell.y],origin) - 3 * residual(cell);
        return score > best.score ? { cell, score } : best;
      }, { score: -Infinity }).cell : plane;
      const centre = [target.x - origin[0], target.y - origin[1]];
      const norm = Math.hypot(...centre);
      return norm > margin ? centre.map(v => v/norm) : up > .0001 ? [plane.dx/up,plane.dy/up] : [1,0];
    }
    const extent = Math.hypot(grid.cols*grid.step,grid.rows*grid.step);
    function spanAt(p,dir,polygon=boundary) {
      const ts=[];
      for (let i=0;i<polygon.length;i++) {
        const a=polygon[i],b=polygon[(i+1)%polygon.length],ex=b[0]-a[0],ey=b[1]-a[1];
        const den=dir[0]*ey-dir[1]*ex;
        if(Math.abs(den)<1e-9)continue;
        const ax=a[0]-p[0],ay=a[1]-p[1], u=(ax*dir[1]-ay*dir[0])/den;
        if (u>=0 && u<1)ts.push((ax*ey-ay*ex)/den);
      }
      ts.sort((a,b)=>a-b);
      let best,near=Infinity;
      for(let i=0;i+1<ts.length;i+=2){
        const gap=Math.max(0,ts[i],-ts[i+1]);
        if(gap<near){best=[ts[i],ts[i+1]]; near=gap;}
      }
      return best;
    }
    function ray(from, dir, allow = usable, bend = false, polygon = boundary) {
      const pts = [from], normal=[-dir[1],dir[0]];
      const span=bend?spanAt(from,normal,polygon):null;
      const fraction=span&&span[1]>span[0]?-span[0]/(span[1]-span[0]):null;
      for (let u = margin; u < extent*1.2; u += margin) {
        const p = [from[0]+dir[0]*u,from[1]+dir[1]*u];
        if(fraction!==null){
          const target=spanAt(p,normal,polygon);
          if(!target)break;
          const v=target[0]+(target[1]-target[0])*fraction;
          p[0]+=v*normal[0]; p[1]+=v*normal[1];
        }
        if (!allow(p)) break;
        pts.push(p);
      }
      return pts;
    }
    const mains = [], laterals = [], markers = [];
    const add = (kind, points, name, extra = {}) => {
      const id = extra.id ?? shapeId(kind, points);
      if (points.length < 2 || excluded.has(id)) return;
      const actual = edits.replaced?.[id] ?? (extra.manual ? edits.replaced?.[name] : undefined);
      const r = route(kind, sampleLine(actual ?? points, margin), name, { ...extra, id, edited:Boolean(actual) });
      (kind === "main" ? mains : laterals).push(r);
    };
    const manualMains = drawn.filter(r=>r.kind === "main");
    if (!manualMains.length && (s.pattern !== "Custom" || zones.length)) {
      for (const [index,outlet] of outlets.entries()) {
        const allowed = point => usable(point) && outletFor(point) === outlet;
        const candidates = ray(outlet.point, axisAt(outlet), allowed);
        const z = grid.at(...outlet.point);
        const starting = z - (outlet.type==="Pump" ? Math.max(s.maxDepth,outlet.depth) : outlet.depth);
        const limit=eligiblePrefix(candidates,grid.at,s,starting);
        const shortened=limit>=2 && limit<candidates.length;
        add("main",shortened?candidates.slice(0,limit):candidates,"Collector "+(index+1),{ autoOutlet:outlet.id,shortened });
      }
    }
    for (const [i,r] of manualMains.entries()) add("main", r.points, r.name || "Drawn main "+(i+1),
      { id: r.id, manual: true });
    for (const [zi,zone] of zones.entries()) {
      if (zone.zoneLayout==="No tile") continue;
      const local=cells.filter(c=>inside([c.x,c.y],zone.points));
      if(!local.length)continue;
      const center=local.reduce((a,c)=>[a[0]+c.x/local.length,a[1]+c.y/local.length],[0,0]);
      // A concave zone can have its centroid outside its polygon. Start on the nearest sampled cell.
      const centerCell=local.reduce((a,c)=>dist([c.x,c.y],center)<dist([a.x,a.y],center)?c:a);
      const seed=[centerCell.x,centerCell.y];
      const a=(zone.bearing??s.bearing)*Math.PI/180, across=[Math.cos(a),Math.sin(a)];
      const valid=p=>usable(p)&&inside(p,zone.points);
      const spine=[...ray(seed,across.map(v=>-v),valid).slice(1).reverse(),...ray(seed,across,valid)];
      let connection;
      for(const end of [0,spine.length-1]){
        const origin = outletFor(spine[end]).point;
        let nearest={distance:dist(spine[end],origin),point:origin};
        for(const trunk of mains){const join=nearestOnLine(spine[end],trunk.points);if(join.distance<nearest.distance)nearest=join;}
        if(!connection||nearest.distance<connection.distance)connection={...nearest,end};
      }
      if(spine.length<2||!connection)continue;
      if(connection.end)spine.reverse();
      const link=connection.distance>margin*.01?sampleLine([connection.point,spine[0]],margin).slice(0,-1):[];
      add("main",link.concat(spine),"Zone collector "+(zi+1),{zone,zoneIndex:zi,leadLength:length([...link,spine[0]])});
    }
    for (const [mi,main] of mains.entries()) {
      if (s.pattern === "Custom" && !main.zone) continue;
      let along = 0, row = 0, next = (main.leadLength||0) + (main.zone?.spacing||s.spacing)/2;
      for (let i = 1; i < main.points.length; i++) {
        const from = main.points[i], segment = dist(from,main.points[i-1]);
        along += segment;
        if (along < next) continue;
        row++;
        const z = main.zone;
        const spacing = z?.spacing || s.spacing;
        next += spacing;
        if(!z&&zones.some(zone=>inside(from,zone.points)))continue;
        const direction = z?.bearing ?? s.bearing;
        const pattern = z?.zoneLayout ?? s.pattern;
        let angle = direction*Math.PI/180;
        const tangent = [(from[0]-main.points[i-1][0])/segment,(from[1]-main.points[i-1][1])/segment];
        if (pattern === "Herringbone") angle = Math.atan2(tangent[0],-tangent[1]) + Math.PI/2;
        for (const side of [-1,1]) {
          let dir = [Math.sin(angle)*side, -Math.cos(angle)*side];
          if (pattern === "Herringbone") dir = dir.map((v,j)=>(v+tangent[j]*.6)/Math.hypot(1,.6));
          const allowed = p=>usable(p) && (z ? inside(p,z.points) : !zones.some(zone=>inside(p,zone.points))) &&
            (!main.autoOutlet || outletFor(p).id === main.autoOutlet);
          let pts = ray(from,dir,allowed,z?.curve ?? s.curve,z?.points||boundary);
          if (pts.length < 2) continue;
          if (pattern === "Targeted" || s.coverage < 100) {
            const near = pts.map(([x,y]) => residual({x,y,z:grid.at(x,y)}) <= wetLimit);
            const last = near.lastIndexOf(true);
            const proportion = near.filter(Boolean).length / near.length;
            if (last <= 0 || pattern === "Targeted" && proportion < .28) continue;
            pts = pts.slice(0,last + 1);
          }
          add("lateral",pts,(z?"Zone "+(main.zoneIndex+1)+" lateral ":"Lateral "+(mi+1)+".")+row+(side>0?"B":"A"),{spacing});
        }
      }
    }
    for (const r of drawn.filter(r=>r.kind === "lateral")) add("lateral", r.points, r.name, { id: r.id, manual: true });
    const pipes = [...mains,...laterals];
    const joined = invalidDepth ? [] : connectPipes(pipes, outlets, grid, usable);
    if (invalidDepth) for (const pipe of pipes) pipe.issue = "The selected cover and burial limits conflict";
    const outletNodes = invertNetwork(joined, s, grid.at);
    const variablePrice = config.priceByDiameter ?? (config.price === undefined);
    let sizes = networkQuantities(grid, cells, joined, outlets, s, variablePrice);
    while (sizes.unsupported) {
      for (const pipe of joined) {
        if (pipe.capacityRejected || pipe.crownRejected || pipe.parent?.issue) {
          pipe.issue = pipe.crownRejected ? "The sized pipe would have too little soil over its crown"
            : pipe.capacityRejected ? "Flow exceeds the available pipe diameters"
            : "The downstream collector cannot satisfy pipe size or crown cover";
          pipe.profile = undefined;
          pipe.runs = undefined;
          pipe.diameter = null;
        }
      }
      sizes = networkQuantities(grid, cells, joined, outlets, s, variablePrice);
    }
    const feasible = joined.filter(pipe => pipe.profile?.length);
    const rejected = pipes.length - feasible.length;
    const disconnected = pipes.filter(pipe => !pipe.outlet).length;
    for (const pipe of pipes) {
      if (pipe.profile) {
        pipe.sceneElevations = pipe.profile.map(p => p.invert);
        if (s.control && pipe.kind === "main") {
          let next = pipe.parent ? s.rise : 0;
          for (const [i,p] of pipe.profile.entries()) if (p.invert - pipe.profile[0].invert >= next) {
            markers.push(route("control",[pipe.points[i]],"Control "+(markers.length+1),
              { id: pipe.id + ":control:" + i, derived: true }));
            next += s.rise;
          }
        }
      } else {
        pipe.color = "#a24739";
        pipe.dashed = true;
      }
      delete pipe.nodes;
      delete pipe.joinNode;
      delete pipe.junctions;
      delete pipe.assigned;
      pipe.parentId = pipe.parent?.id;
      pipe.outletId = pipe.outlet?.id;
      delete pipe.parent;
      delete pipe.outlet;
    }
    const zoneRoutes = zones.map((z,i)=>route("zone",[...z.points,z.points[0]],"Spacing zone "+(i+1),
      { id: z.id ?? shapeId("zone", z.points), index: i, dashed:true, ...(z.zoneLayout==="No tile"?{color:palette.exclusion}:{}) }));
    const exclusionRoutes = exclusions.map((poly,i)=>route("exclusion",[...poly,poly[0]],"Excluded "+(i+1),
      { id: shapeId("exclusion", poly), index: i, dashed:true }));
    const outletRoutes = allOutlets.map((outlet,index)=>{
      const level = outletNodes.get(outlet.id)?.ceiling;
      const metrics = sizes.byOutlet.find(row=>row.outlet.id===outlet.id);
      return route("outlet",[outlet.point],outlet.type+" outlet"+(allOutlets.length > 1 ? " "+(index+1) : ""),
        { id: outlet.id, outletType: outlet.type, outletDepth: outlet.depth, flow: metrics?.flow ?? 0,
          outletInvert: level, outletGround: grid.at(...outlet.point), diameter: metrics?.diameter,
          liftHeight: Number.isFinite(level) ? grid.at(...outlet.point) - level : NaN });
    });
    const routes = [...pipes,...installed, ...exclusionRoutes,...zoneRoutes,...markers,...outletRoutes];
    return { routes, pipes, ...sizes, rejected, disconnected, acres:area/acre, cells,
      ...tileRecovery(s, sizes.coverage), controls:markers.length, shortened:feasible.filter(r=>r.shortened).length,
      note: invalidDepth ? "Maximum invert depth must allow target depth and minimum cover above a 4-inch pipe."
        : !pipes.length ? "Draw a collector from an outlet and connect laterals in the field."
        : !feasible.length ? "No route meets the outlet, grade and depth limits." : "" };
  }

  // Each levee cuts links between neighboring DEM cells. Connected cells form a paddy.
  // Impoundment and spill volumes use the sampled ground area and the entered crest heights.
  function preparePaddies(g, routes, opts, ground) {
    const values = new Map();
    for (const c of g.cells) {
      const z = ground(c.x,c.y);
      if (Number.isFinite(z)) values.set(c.i,{...c,z});
    }
    const blocked = new Map(), count = g.cols*g.rows;
    const key = (a,b) => Math.min(a,b)*count+Math.max(a,b);
    function barrier(a,b,z,p,alignment) {
      if(!values.has(a)||!values.has(b))return;
      const k=key(a,b);
      if(!blocked.has(k)||blocked.get(k).z>z)blocked.set(k,{a,b,z,p,alignment});
    }
    const xm = g.left+g.step/2, ym = g.top+g.step/2;
    for(const r of routes.filter(r=>r.kind==="levee"))for(let i=1;i<r.points.length;i++){
      const a=r.points[i-1], b=r.points[i];
      const dx=b[0]-a[0],dy=b[1]-a[1];
      if(Math.abs(dx)>1e-8)for(let col=Math.max(0,Math.ceil((Math.min(a[0],b[0])-xm)/g.step));col<=Math.min(g.cols-1,Math.floor((Math.max(a[0],b[0])-xm)/g.step));col++){
        const x=xm+col*g.step,y=a[1]+dy*(x-a[0])/dx,row=Math.floor((y-ym)/g.step+1e-8);
        if(row<0||row>=g.rows-1)continue;
        barrier(row*g.cols+col,(row+1)*g.cols+col,ground(x,y),[x,y],identity(r));
      }
      if(Math.abs(dy)>1e-8)for(let row=Math.max(0,Math.ceil((Math.min(a[1],b[1])-ym)/g.step));row<=Math.min(g.rows-1,Math.floor((Math.max(a[1],b[1])-ym)/g.step));row++){
        const y=ym+row*g.step,x=a[0]+dx*(y-a[1])/dy,col=Math.floor((x-xm)/g.step+1e-8);
        if(col<0||col>=g.cols-1)continue;
        barrier(row*g.cols+col,row*g.cols+col+1,ground(x,y),[x,y],identity(r));
      }
    }
    const owners = new Int32Array(count).fill(-1), paddies=[];
    for(const c of values.values()) {
      if(owners[c.i]>=0) continue;
      const id=paddies.length, cells=[], stack=[c];
      owners[c.i]=id;
      let sum=0,low=Infinity;
      while(stack.length){
        const q=stack.pop(); cells.push(q); sum+=q.z; low=Math.min(low,q.z);
        const neighbors=[q.i-g.cols,q.i+g.cols];
        if(q.i%g.cols>0)neighbors.push(q.i-1);
        if(q.i%g.cols<g.cols-1)neighbors.push(q.i+1);
        for(const i of neighbors) if(values.has(i)&&owners[i]===-1&&!blocked.has(key(q.i,i))) {owners[i]=id;stack.push(values.get(i));}
      }
      paddies.push({id,cells,mean:sum/cells.length,low,spill:null,custom:false});
    }
    const barriers=[...blocked.values()].filter(edge=>owners[edge.a]!==owners[edge.b] && Number.isFinite(edge.z));
    for(const edge of barriers) {
      const a=paddies[owners[edge.a]],b=paddies[owners[edge.b]],hi=a.mean>b.mean || a.mean===b.mean && a.id<b.id?a:b,lo=hi===a?b:a;
      const crest=edge.z+opts.height;
      if(!hi.spill||crest<hi.spill.crest)hi.spill={crest,z:edge.z,p:edge.p,to:lo.id,alignment:edge.alignment};
    }
    const controlNotes=[], cuts=[];
    for(const ctrl of routes.filter(r=>r.kind==="spill"||r.kind==="breach")) {
      const edge=barriers.reduce((best,e)=>!best||dist(ctrl.points[0],e.p)<dist(ctrl.points[0],best.p)?e:best,null);
      if(!edge || dist(ctrl.points[0],edge.p)>2*g.step){controlNotes.push(ctrl.name+" needs a levee between two paddies.");continue;}
      const a=paddies[owners[edge.a]],b=paddies[owners[edge.b]],hi=a.mean>b.mean || a.mean===b.mean && a.id<b.id?a:b,lo=hi===a?b:a;
      const crest=edge.z+(ctrl.kind==="breach"?0:Math.min(opts.height,opts.spillDepth));
      const cut = { crest,z:edge.z,p:edge.p,to:lo.id,alignment:edge.alignment,kind:ctrl.kind,id:identity(ctrl),
        width:ctrl.kind==="breach"?14:8 };
      cuts.push(cut);
      if(!hi.custom || hi.spill.crest>crest)hi.spill=cut;
      hi.custom=true;
    }
    const sorted=paddies.slice().sort((a,b)=>b.mean-a.mean||a.id-b.id), area=g.step**2;
    const pumpCells=new Set();
    if(opts.mode==="Pump"){
      // A drawn supply pipe discharges at its last vertex. Share the entered pump rate across outlets.
      const pipes=routes.filter(r=>r.kind==="pipe"),well=routes.find(r=>r.kind==="well");
      const outlets=pipes.length?pipes.map(r=>r.points.at(-1)):well?[well.points[0]]:[];
      for(const p of outlets){
        const col=Math.floor((p[0]-g.left)/g.step),row=Math.floor((p[1]-g.top)/g.step);
        if(col>=0&&col<g.cols&&row>=0&&row<g.rows && owners[row*g.cols+col]>=0)
          pumpCells.add(owners[row*g.cols+col]);
      }
      if(!outlets.length&&sorted.length){pumpCells.add(sorted[0].id);controlNotes.push("With no well or pipe set, pumping begins in the highest paddy.");}
      else if(!pumpCells.size)controlNotes.push("The supply outlet needs a covered terrain cell.");
    }
    const capacity = (cells, level) => cells.reduce((total, cell) => total + Math.max(0, level - cell.z) * area, 0);
    const prepared = sorted.map(paddy => {
      // The field edge is a terminal outlet at the freeboard crest.
      const barrier = paddy.spill || {crest:paddy.low + opts.height,z:paddy.low,p:null};
      return {...paddy, barrier, capacity:capacity(paddy.cells, barrier.crest), openCapacity:capacity(paddy.cells, barrier.z)};
    });
    const smallCells = paddies.filter(p=>p.cells.length<4).reduce((sum,p)=>sum+p.cells.length,0);
    if (smallCells > values.size / 8) {
      controlNotes.push("Many compartments are smaller than four model cells. Increase the drop or use a smaller model area to resolve individual paddies.");
    }
    return {paddies:prepared, area, count, pumpCells, capacity, controlNotes, cuts};
  }

  function paddyFrame(model, opts, minutes) {
    const {paddies, area, count, pumpCells, capacity, controlNotes} = model;
    const duration = Math.max(0, opts.hours * 60);
    const elapsed = clampMinutes(minutes, duration);
    const appliedRain = duration ? opts.rain * elapsed / duration : 0;
    const rainPerCell = appliedRain / 12 * area;
    const lossPerCell = opts.soak * elapsed / 60 / 12 * area;
    const wetBaseline = opts.mode === "Rain" && opts.rainBaseline === "Filled paddies";
    const pumpPerPaddy = pumpCells.size ? opts.pump * elapsed / (7.48052 * pumpCells.size) : 0;
    const inputs = new Float64Array(paddies.length);
    const depths = new Float32Array(count);
    const elevation = new Float64Array(count).fill(NaN);
    const markers = [], washoutCuts = [];
    let storage = 0, outflow = 0, wet = 0, washouts = 0, supplied = 0, initialStorage = 0, soilLoss = 0;
    for (const paddy of paddies) {
      const {barrier, cells, id, low, spill} = paddy;
      const initial = wetBaseline || opts.mode === "Fill" ? paddy.capacity : 0;
      const added = opts.mode === "Rain" ? rainPerCell * cells.length
        : opts.mode === "Pump" && pumpCells.has(id) ? pumpPerPaddy : 0;
      const available = initial + inputs[id] + added;
      const loss = opts.mode === "Rain" ? Math.min(available, lossPerCell * cells.length) : 0;
      const input = available - loss;
      initialStorage += initial;
      soilLoss += loss;
      supplied += initial + added - loss;
      let crest = barrier.crest;
      let storageLimit = paddy.capacity;
      if (input > paddy.capacity + .001 && barrier.p) {
        const excessDepth = (input - paddy.capacity) / (area * cells.length);
        const exposure = Math.max(0, elapsed - 15);
        const erosion = opts.washout && !paddy.custom ? Math.min(1, exposure / 45, excessDepth * 12 / 2) : 0;
        const amount = Math.floor(erosion * 8) / 8;
        if (amount > 0) {
          crest = barrier.crest - (barrier.crest - barrier.z) * amount;
          storageLimit = capacity(cells,crest);
          washouts++;
          washoutCuts.push({ ...barrier, crest, width: 4+amount*12, kind:"breach" });
        }
        const name = paddy.custom ? "Flow through "+barrier.kind+" " : amount > 0 ? "Eroding crest " : "Overtopped levee ";
        markers.push(route("spill", [barrier.p], name + (id + 1),
          {id:"paddy:"+id+":overflow",derived:true,color:paddy.custom?"#1584aa":"#a43d25"}));
      }
      const held = Math.min(input, storageLimit);
      const excess = Math.max(0, input - held);
      if (spill) inputs[spill.to] += excess;
      else outflow += excess;
      storage += held;
      if (held <= 1e-5) continue;
      let lower = low;
      let upper = crest;
      for (let i = 0; i < 28; i++) {
        const mid = (lower + upper) / 2;
        if (capacity(cells, mid) > held) upper = mid;
        else lower = mid;
      }
      const level = (lower + upper) / 2;
      for (const cell of cells) {
        const depth = level - cell.z;
        if (depth <= paddyMinimum) continue;
        depths[cell.i] = depth;
        elevation[cell.i] = level;
        wet += area;
      }
    }
    return {depths, elevation, storage, outflow, supplied, initialStorage, soilLoss, wet, markers, washouts, washoutCuts, count:paddies.length, controlNotes};
  }

  function floodPaddies(g, routes, opts, ground = g.at, minutes = opts.hours * 60) {
    return paddyFrame(preparePaddies(g, routes, opts, ground), opts, minutes);
  }

  function bankGeometry(routes, ground, config, cuts) {
    const byAlignment = new Map();
    const byControl = new Map();
    for (const cut of cuts) {
      if (!byAlignment.has(cut.alignment)) byAlignment.set(cut.alignment, []);
      byAlignment.get(cut.alignment).push(cut);
      if (cut.id) byControl.set(cut.id, cut);
    }
    return routes.map(r => {
      const cut = byControl.get(identity(r));
      if (cut) return { ...r, points:[cut.p], notchLevel:cut.crest, elevations:[cut.crest] };
      if (r.kind !== "levee") return r;
      const notches = byAlignment.get(identity(r));
      const points = notches ? sampleLine(r.points, 2) : r.points;
      const baseElevations = points.map(p=>ground(...p));
      const elevations = points.map((p,i)=>{
        const base = baseElevations[i];
        let crest = base + config.height;
        for (const notch of notches ?? []) {
          const radius = dist(p,notch.p);
          if (radius >= notch.width / 2) continue;
          const ratio = Math.max(0, 4 * (radius / notch.width - .25));
          const sill = Math.max(base, notch.crest);
          crest = Math.min(crest, sill + (base + config.height - sill) * ratio);
        }
        return crest;
      });
      return { ...r, points, baseElevations, elevations, footprintWidth:Math.max(1, config.height*4), bankHeight:config.height };
    });
  }

  function rasterLookup(grid, values) {
    return (x,y)=>{
      const col=Math.floor((x-grid.left)/grid.step), row=Math.floor((y-grid.top)/grid.step);
      return col>=0 && row>=0 && col<grid.cols && row<grid.rows ? values[row*grid.cols+col] : NaN;
    };
  }

  const paddyMinimum = .001, paddyCap = 1.25;
  function paddyColor(depth) {
    const t = Math.min(1, depth / paddyCap);
    return [28, Math.round(145 - 66*t), Math.round(194 - 50*t), Math.round(75 + 95*t)];
  }
  function paddyLegend(U, rgba) {
    return {
      id:"field-paddies", title:"Simulated paddy depth",
      ramp:[
        { at:0, color:rgba(paddyColor(paddyMinimum)), label:">" + U.format(paddyMinimum * 12, "in", 3) },
        { at:1, color:rgba(paddyColor(paddyCap)), label:"≥" + U.format(paddyCap * 12, "in", 1) }
      ],
    };
  }
  function waterRaster(g, array) {
    const canvas=document.createElement("canvas");canvas.width=g.cols;canvas.height=g.rows;
    const ctx=canvas.getContext("2d"),img=ctx.createImageData(g.cols,g.rows);
    for(const c of g.cells){
      const depth=array[c.i];if(!(depth>paddyMinimum))continue;
      img.data.set(paddyColor(depth), c.i * 4);
    }
    ctx.putImageData(img,0,0);
    return {canvas,href:canvas.toDataURL(),left:g.left,top:g.top,width:g.cols*g.step,height:g.rows*g.step,legend:paddyLegend};
  }

  function tileRecoverySurface(grid, result, config, minutes) {
    const days = Math.max(0, minutes) / 1440;
    const water = new Float64Array(grid.cols * grid.rows).fill(NaN);
    const wet = new Float32Array(water.length);
    const values = config.recoveryCase === "Without tile" ? "without" : "with";
    const assumedPorosity = { "Clay loam": .08, "Silty clay loam": .08, "Silt loam": .12, Loam: .14, "Sandy loam": .19 };
    const poreSpace = assumedPorosity[config.soil] ?? .12;
    const natural = Math.max(0, config.storm - config.soak * days);
    let drained = 0, cleared = 0, withTile = 0;
    for (const cell of grid.cells) {
      const connected = result.assigned.get(cell.i);
      const response = connected ? 1 - .65 * connected.reach ** 2 : 0;
      const remaining = Math.max(0, natural - config.coefficient * days * response);
      const chosen = values === "without" ? natural : remaining;
      drained += natural;
      withTile += remaining;
      if (config.storm <= 0) continue;
      wet[cell.i] = chosen / config.storm;
      const drawdown = (config.storm - chosen) / (12 * poreSpace);
      water[cell.i] = cell.z - drawdown;
      if (drawdown >= 1) cleared++;
    }
    const count = grid.cells.length;
    return { water, wet, drained:count ? drained/count : NaN, withTile:count ? withTile/count : NaN,
      recovered: count && config.storm > 0 ? cleared / count : null };
  }

  const recoveryMinimum = .001;
  const recoveryColor = fraction => [34, 102, 170, Math.round(25 + 140 * fraction)];
  function recoveryLegend(storm, comparison) {
    return (U, rgba) => ({
      id:"field-recovery", title:"Storm water remaining",
      ramp:[
        { at:0, color:rgba(recoveryColor(recoveryMinimum)), label:">" + (100 * recoveryMinimum) + "%" },
        { at:1, color:rgba(recoveryColor(1)), label:"100%" }
      ],
      note:comparison + ". Blue shows the modeled fraction of " + U.format(storm, "in", 2) + " remaining."
    });
  }
  function recoveryRaster(grid, frame, config) {
    const canvas = document.createElement("canvas");
    canvas.width = grid.cols; canvas.height = grid.rows;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const pixels = ctx.createImageData(grid.cols,grid.rows);
    for (let i = 0; i < frame.wet.length; i++) {
      const fraction = frame.wet[i];
      if (fraction <= recoveryMinimum) continue;
      pixels.data.set(recoveryColor(fraction), i * 4);
    }
    ctx.putImageData(pixels,0,0);
    return { canvas, href:canvas.toDataURL(), left:grid.left, top:grid.top, width:grid.cols*grid.step, height:grid.rows*grid.step,
      legend:config.storm > 0 ? recoveryLegend(config.storm, config.recoveryCase) : undefined };
  }

  function tilePerspective(g,result,params) {
    const angle=params.azimuth*Math.PI/180, c=Math.cos(angle), s=Math.sin(angle);
    const center=[g.left+g.cols*g.step/2,g.top+g.rows*g.step/2];
    const groundMean=g.cells.reduce((n,v)=>n+v.z,0)/Math.max(1,g.cells.length);
    const project=(p,z)=>{
      const x=p[0]-center[0], y=p[1]-center[1];
      return [c*x-s*y, (s*x+c*y)*.43-(z-groundMean)*params.exaggeration];
    };
    let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
    const bounds=p=>{left=Math.min(left,p[0]);right=Math.max(right,p[0]);top=Math.min(top,p[1]);bottom=Math.max(bottom,p[1]);};
    const lines=[],byRow=new Map(),byCol=new Map(),stride=Math.max(1,Math.floor(Math.max(g.rows,g.cols)/12));
    for(const cell of g.cells) {
      const p=project([cell.x,cell.y],cell.z); bounds(p);
      const row=Math.floor(cell.i/g.cols), col=cell.i%g.cols;
      if(row%stride===0) {if(!byRow.has(row))byRow.set(row,[]);byRow.get(row).push([col,p]);}
      if(col%stride===0) {if(!byCol.has(col))byCol.set(col,[]);byCol.get(col).push([row,p]);}
    }
    for(const group of [...byRow.values(),...byCol.values()]){
      let points=[],previous=-1;
      for(const [index,p] of group){
        if(previous!==-1 && previous!==index-1){lines.push({points,color:"#b6c5b3"});points=[];}
        points.push(p);previous=index;
      }
      if(points.length)lines.push({points,color:"#b6c5b3"});
    }
    for(const r of result.pipes.filter(r=>r.profile?.length)) {
      const points=r.points.map((p,i)=>project(p,params.xray?r.profile[i].invert:r.profile[i].ground));
      points.forEach(bounds);
      lines.push({points,color:r.kind==="main"?"#254989":"#007f85",pipe:true});
      if(params.xray && r.kind==="main") lines.push({points:[project(r.points[0],r.profile[0].ground),points[0]],pipe:true,color:"#784c9c"});
    }
    if (result.recovery) {
      const rows = new Map();
      for (const cell of g.cells) {
        const row = Math.floor(cell.i/g.cols), z = result.recovery.water[cell.i];
        if (row % stride || !Number.isFinite(z)) continue;
        const point = project([cell.x,cell.y],params.xray?z:cell.z);
        bounds(point);
        if (!rows.has(row)) rows.set(row,[]);
        rows.get(row).push({ col:cell.i%g.cols, point, wet:result.recovery.wet[cell.i] });
      }
      for (const row of rows.values()) for (let i = 1; i < row.length; i++) {
        if (row[i].col !== row[i-1].col+1) continue;
        if (!params.xray && row[i].wet <= .001 && row[i-1].wet <= .001) continue;
        lines.push({points:[row[i-1].point,row[i].point],color:"#3484bc",pipe:false});
      }
    }
    if(!(right>left)||!(bottom>top))return "";
    const scale=Math.min(316/(right-left),162/(bottom-top)),ox=(320-(right-left)*scale)/2,oy=(170-(bottom-top)*scale)/2;
    const path=points=>points.map((p,i)=>(i?"L":"M")+(ox+(p[0]-left)*scale).toFixed(1)+" "+(oy+(p[1]-top)*scale).toFixed(1)).join(" ");
    return '<svg viewBox="0 0 320 170" role="img" aria-label="'+(params.xray?'Underground pipes at their modeled elevations':'Planned pipe alignments at ground level')+'">'+lines.filter(line=>line.points.length>1).map(line=>'<path d="'+path(line.points)+'" stroke="'+line.color+'" fill="none" stroke-width="'+(line.pipe?1.8:.65)+'"/>').join("")+'</svg>';
  }

  function exportDesign(id, result, metric = false) {
    function row(r, points, properties, runLabel) {
      const props = { class:r.kind, route_id:identity(r), length_ft:length(points), ...properties };
      if (metric) {
        const scales = {
          length_ft:["length_m",.3048], elev_ft:["elev_m",.3048], crest_ft:["crest_m",.3048],
          base_ft:["base_m",.3048], height_ft:["height_m",.3048], width_ft:["width_m",.3048],
          down_ft:["down_m",.3048], up_ft:["up_m",.3048], depth_ft:["depth_m",.3048],
          dep_dn_ft:["dep_dn_m",.3048], dep_up_ft:["dep_up_m",.3048], maxdep_ft:["maxdep_m",.3048],
          cover_ft:["cover_m",.3048],
          pipe_in:["pipe_mm",25.4], flow_cfs:["flow_m3s",.028316846592], price_pft:["price_pm",1/.3048]
        };
        for (const [key,[equivalent,scale]] of Object.entries(scales)) {
          if (Number.isFinite(props[key])) props[equivalent]=props[key]*scale;
        }
      }
      return { ...r, name:runLabel ?? r.name, points, properties:props };
    }
    const records = [];
    const rates = new Map(result.pricing?.map(q=>[q.diameter,q.rate]) ?? []);
    for (const r of result.routes) {
      if (r.derived && !(id === "tile" && r.kind === "control")) continue;
      if (id === "tile" && ["main","lateral"].includes(r.kind)) {
        if (!r.profile?.length) continue;
        for (const [index,run] of r.runs.entries()) {
          const profile=r.profile.slice(run.start,run.end+1);
          const down=profile[0], up=profile.at(-1);
          const depths=profile.map(p=>p.ground-p.invert);
          const rate=rates.get(run.diameter);
          const props = {
            run:index+1,outlet_id:r.outletId,grade_pct:run.minGrade,down_ft:down.invert,up_ft:up.invert,
            dep_dn_ft:depths[0],dep_up_ft:depths.at(-1),depth_ft:Math.min(...depths),maxdep_ft:Math.max(...depths),
            pipe_in:run.diameter,cover_ft:Math.min(...depths)-run.diameter/12,
            flow_cfs:run.maxFlow,price_pft:rate,cost_usd:rate*run.length
          };
          records.push(row(r,r.points.slice(run.start,run.end+1),props,r.runs.length>1?r.name+" run "+(index+1):r.name));
        }
      } else {
        const props={};
        if (Number.isFinite(r.elevation)) props.elev_ft=r.elevation;
        if (Number.isFinite(r.bankHeight)) {
          props.height_ft=r.bankHeight;
          props.width_ft=r.footprintWidth;
        }
        if (Number.isFinite(r.notchLevel)) props.crest_ft=r.notchLevel;
        if (r.kind==="outlet") {
          props.outlet=r.outletType; props.flow_cfs=r.flow;
          if (Number.isFinite(r.outletInvert)) props.down_ft=r.outletInvert;
          if (Number.isFinite(r.outletGround)) props.base_ft=r.outletGround;
          if (Number.isFinite(r.liftHeight)) props.depth_ft=r.liftHeight;
          if (r.diameter) props.pipe_in=r.diameter;
        }
        records.push(row(r,r.points,props));
      }
    }
    return records;
  }

  function migrateLayout(id, record, empty) {
    const previous = record?.features ?? {};
    const next = { ...empty };
    for (const [key, value] of Object.entries(empty)) {
      if (Array.isArray(value) && Array.isArray(previous[key])) next[key] = previous[key];
      if (key === "replaced" && previous[key] && typeof previous[key] === "object" && !Array.isArray(previous[key])) {
        next[key] = previous[key];
      }
    }
    if (record.version >= 3) return next;
    const names = new Map();
    for (const key of id === "levees" ? ["added"] : ["drawn", "installed"]) {
      next[key] = next[key].map(r => {
        const stable = r.id ?? shapeId(r.kind, r.points);
        names.set(r.name, stable);
        return { ...r, id: stable };
      });
    }
    const unresolved = [];
    const removed = [];
    const replacements = {};
    for (const name of next.removed) {
      if (names.has(name)) removed.push(names.get(name));
      else unresolved.push({ name, operation: "remove" });
    }
    for (const [name, points] of Object.entries(next.replaced)) {
      if (names.has(name)) replacements[names.get(name)] = points;
      else unresolved.push({ name, operation: "redraw", points });
    }
    next.removed = removed;
    next.replaced = replacements;
    next.legacy = [...next.legacy, ...unresolved];
    if (id === "tile") {
      next.zones = next.zones.map(z => ({ ...z, id: z.id ?? shapeId("zone", z.points) }));
      if (Array.isArray(previous.outlet) && previous.outlet.length === 2 && previous.outlet.every(Number.isFinite)) {
        next.outlets = [{ id: "outlet:legacy", point: previous.outlet, type: record.params?.outletType, depth: record.params?.outletDepth }];
      }
    }
    return next;
  }

  function mount(panels, api) {
    const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[c]);
    const U = window.LandformFieldUnits;
    function number(key, name, min, max, step) {
      return '<label>'+name+'<input data-field="'+key+'" type="number" min="'+min+'" max="'+max+'" step="'+step+'"></label>';
    }
    function select(key, name, choices) {
      return '<label>'+name+'<select data-field="'+key+'">'+choices.map(v=>'<option>'+esc(v)+'</option>').join("")+'</select></label>';
    }
    function check(key,name) {
      return '<label class="ir-check"><input type="checkbox" data-field="'+key+'">'+name+'</label>';
    }
    function button(id,name) { return '<button type="button" data-ir-action="'+id+'">'+name+'</button>'; }
    const editMenu = '<label class="ir-index">Selected alignment<select data-ir-select></select></label>';
    function section(title, content, open = false) { return '<details '+(open?'open':'')+'><summary>'+title+'</summary>'+content+'</details>'; }
    const actions = text => '<div class="ir-actions">'+text+'</div>';
    const fields = text => '<div class="ir-fields">'+text+'</div>';
    const outputs = '<div class="ir-metrics" data-ir-metrics></div><p class="ir-note" data-ir-note></p>';
    const leveeUI = fields(select("style","Alignment",["Curved","Straight"]) + number("interval","Vertical drop (ft)",.1,30,.05) +
      select("surface","Elevation surface",["Existing ground","Grading design"])+number("turn","Rotate straight lines (°)",-90,90,1)+number("smooth","Curve smoothing (%)",0,100,5)) +
      outputs + section("Paddy water and spills",fields(select("mode","Water scenario",["Off","Pump","Fill","Rain"])+
      number("height","Levee height (ft)",.1,8,.05)+number("hours","Run duration (hours)",.25,240,.25)+number("pump","Pump rate (gal/min)",1,15000,1)+
      select("rainBaseline","Start rainfall on",["Filled paddies","Dry ground"])+number("rain","Total rainfall (in)",0,30,.1)+number("soak","Soil loss (in/hr)",0,2,.01)+number("spillDepth","Spill sill above ground (ft)",0,8,.05))+
      check("washout","Allow sustained overflow to erode a crest")+actions(button("spill","Place spill")+button("breach","Place open breach")+button("play","Play paddy scenario"))+
      '<p class="ir-note" data-ir-forcing></p><p class="ir-note">Storage is estimated between sampled levees with a bounded field edge. Excess passes into lower paddies. A spill lowers the crest at its location. The overtopping scenario estimates erosion for sustained overflow.</p><p data-ir-flood class="ir-note"></p>')+
      section("Edit levees and irrigation",editMenu+actions(button("levee","Draw levee")+button("vertex","Move vertex")+button("replace","Redraw alignment")+button("remove","Remove alignment")+
      button("well","Place well")+button("pipe","Draw supply pipe")+button("undo","Undo edit"))) +
      actions(button("3d","View in 3D")+button("export","Export levees"));
    const soilRef = "https://extension.umn.edu/natural-resources/conservation/agricultural-soil-and-water/designing-a-subsurface-drainage-system";
    const pipePrices = [5,6,8,10,12,15,18,24,30,36,48];
    const tileUI = fields(select("pattern","Layout",["Parallel","Herringbone","Targeted","Custom"]) + select("soil","Soil assumption",Object.keys(soils))+
      number("spacing","Lateral spacing (ft)",10,500,1)+number("bearing","Lateral bearing (°)",0,359,1)) +
      check("curve","Curve laterals across the field")+outputs+
      section("Layout editor",editMenu+actions(button("outlet","Move outlet")+button("add-outlet","Add outlet")+button("main","Draw collector")+button("lateral","Draw lateral")+button("exclusion","Exclude area")+
      button("zone","Draw spacing zone")+button("split","Split selected zone")+button("align","Set bearing from map")+button("slope","Align across slope")+button("downhill","Align down slope")+button("edge","Align with field edge")+
      button("vertex","Move vertex")+button("replace","Redraw alignment")+button("remove","Remove alignment")+button("installed","Draw installed tile")+
      button("import","Import installed lines")+button("undo","Undo edit"))+
      '<input hidden type="file" data-ir-file accept=".zip,.kml,.kmz,.shp,.geojson,.json">')+
      section("Pipe, outlet and cost assumptions",fields(select("outletType","Outlet",["Gravity","Pump"])+number("depth","Target invert depth (ft)",.5,15,.05)+
      number("outletDepth","Outlet invert depth (ft)",.5,20,.05)+number("grade","Minimum pipe grade (%)",.01,10,.01)+
      number("maxDepth","Maximum invert depth (ft)",.5,30,.05)+number("cover","Minimum cover over pipe (ft)",0,10,.05)+number("coefficient","Drainage rate (in/day)",.05,5,.025)+
      number("coverage","Low-area percentile (%)",5,100,1))+
      '<p class="ir-note">Select an outlet to edit its type or depth. The outlet depth is fixed for gravity and a starting depth for a pump. All pipes must meet the grade and burial limits along a route to an outlet.</p>'+
      check("control","Add water-level control structures")+fields(number("rise","Rise per control (ft)",.5,15,.25))+'<p class="ir-note">Soil presets are regional planning assumptions. <a href="'+soilRef+'" target="_blank" rel="noopener">University of Minnesota drainage guidance</a></p>')+
      section("Installed rates and quantities",check("priceByDiameter","Use installed rates by diameter")+
      fields(number("price","4-inch installed cost ($/ft)",0,250,.05)+pipePrices.map(d=>number("price"+d,d+"-inch installed cost ($/ft)",0,250,.05)).join(""))+
      '<div data-ir-prices></div>')+
      section("After a storm",fields(number("storm","Rainfall (in)",0,24,.1)+number("recoveryHours","Recovery window (hours)",1,240,1)+number("soak","Other losses (in/day)",0,5,.05)+
      select("recoveryCase","Show on the map and 3D",["With tile","Without tile"]))+
      actions(button("play","Play storm recovery"))+'<p class="ir-note" data-ir-water></p><p class="ir-note">The map compares residual water by distance to a feasible pipe. In X-ray, the water table starts at the ground and drops with modeled water loss and an assumed soil pore space. It is a scenario estimate.</p>')+
      section("3D pipe cutaway",check("xray","Show underground invert elevations")+fields(number("azimuth","Viewing bearing (°)",0,359,1)+number("exaggeration","Height exaggeration (×)",1,15,.5))+
      '<div class="ir-cutaway" data-ir-cutaway></div><p class="ir-note">Blue collectors and teal laterals are projected against the sampled ground.</p>')+
      '<div data-ir-profile></div>'+actions(button("3d","View in 3D")+button("export","Export tile"));
    const ids = ["levees","tile"];
    let site, active, selected = {}, config, edits, results = {}, history, status = {}, revision = 0, serial = 0;
    let time, lastTile;
    function reset() {
      revision++; serial=0;
      lastTile = null;
      time = {levees:0, tile:0};
      config = { levees:{...leveeDefaults}, tile:{...tileDefaults} };
      edits = {
        levees:{added:[], removed:[], replaced:{}, legacy:[]},
        tile:{drawn:[], exclusions:[],zones:[],installed:[],removed:[],outlets:[],replaced:{},legacy:[]}
      };
      history = {levees:[],tile:[]}; selected={}; status={}; results={};
    }
    reset();
    let storedState={}, saveProblem={};
    const persisted=id=>JSON.stringify({version:3,params:config[id],features:edits[id],serial});
    function restoreField(draft) {
      storedState={};saveProblem={};
      for(const id of ids){
        const key=api.storageKey?.("irrigation-v1-"+id);
        try{
          const item=draft?.[id] ?? (site.privateProject ? site.projectField?.irrigation?.[id] : key ? JSON.parse(localStorage.getItem(key)||"null") : null);
          if ([1,2,3].includes(item?.version)) {
            for(const [k,v] of Object.entries(config[id])){
              const value=item.params?.[k];
              if(typeof value===typeof v && (typeof value!=="number" || Number.isFinite(value)))config[id][k]=value;
            }
            edits[id] = migrateLayout(id, item, edits[id]);
            if (id === "tile" && item.version === 1 && Number.isFinite(config.tile.hours)) {
              time.tile = clampMinutes(config.tile.hours * 60, config.tile.recoveryHours * 60);
            }
            serial=Math.max(serial,Number.isSafeInteger(item.serial)?item.serial:0);
          }
          storedState[id]=item?.version === 3 || !item ? persisted(id) : null;
        }catch{saveProblem[id]="The saved layout could not be restored on this device.";}
      }
    }
    function saveField(id){
      const key=api.storageKey?.("irrigation-v1-"+id); if(!key)return;
      const text=persisted(id); if(text===storedState[id])return;
      try{localStorage.setItem(key,text);storedState[id]=text;saveProblem[id]="";}
      catch{saveProblem[id]="Device storage is unavailable. Export the layout to keep it.";}
    }
    function remember(id) {
      history[id].push(structuredClone(edits[id]));
      if (history[id].length>20) history[id].shift();
      status[id]="";
    }
    function note(id,text) {
      status[id]=text;
      panels[id].querySelector("[data-ir-note]").textContent=text;
    }
    function selectedRoute(id) { return results[id]?.routes.find(r=>identity(r)===selected[id]); }
    function profileChart(r) {
      if (!r?.profile?.length) return "";
      let min=Infinity,max=-Infinity;
      for (const p of r.profile) { min=Math.min(min,p.ground,p.invert); max=Math.max(max,p.ground,p.invert); }
      const end = r.profile.at(-1).station;
      if (!(end>0)) return "";
      const line = key=>r.profile.map((p,i)=>(i?"L":"M")+(4+p.station/end*312).toFixed(1)+" "+(76-(p[key]-min)/Math.max(.1,max-min)*68).toFixed(1)).join(" ");
      return '<figure class="ir-section"><figcaption>'+esc(r.name)+' · ground and pipe invert</figcaption><svg viewBox="0 0 320 80" role="img" aria-label="Ground and invert profile along selected pipe"><path d="'+line("ground")+'" stroke="#645d3f"/><path d="'+line("invert")+'" stroke="#007f85" stroke-dasharray="4 2"/></svg><p>Outlet side to upstream · '+U.format(end,'ft')+' · elevation '+U.digits(min,'ft')+'–'+U.format(max,'ft')+'</p></figure>';
    }
    function getDuration(id) {
      const hours = id === "tile" ? config.tile.recoveryHours : config.levees.hours;
      return Math.round(Math.max(id === "tile" ? 1 : .25, Math.min(240, hours)) * 60);
    }
    function temporalLevee() {
      return ["Rain", "Pump"].includes(config.levees.mode);
    }
    function updatePlayButton(id, playing) {
      const button = panels[id].querySelector('[data-ir-action="play"]');
      const action = playing ? "Pause" : time[id] >= getDuration(id) ? "Replay" : "Play";
      button.textContent = action + (id === "tile" ? " storm recovery" : " paddy scenario");
      button.setAttribute("aria-pressed", String(playing));
    }
    function showTimeline(id) {
      const panel = panels[id];
      const available = id === "tile" ? panel.querySelector("[data-ir-water]").closest("details").open && Boolean(results.tile?.assigned?.size)
        : temporalLevee() && Boolean(results.levees?.flood?.count);
      const play = panel.querySelector('[data-ir-action="play"]');
      play.hidden = id === "levees" && !temporalLevee();
      play.disabled = !available;
      if (active !== id || !available) {
        api.timeline?.hide(id);
        updatePlayButton(id, false);
        return;
      }
      const duration = getDuration(id);
      const targetStep = duration / 80;
      const steps = id === "tile" ? [1,5,10,15,30,60,120,180,240,360] : [1,3,5,10,15,30,60,90,120,180,240,360];
      const step = steps.find(size => size >= targetStep) ?? steps.at(-1);
      const scope = revision;
      api.timeline?.show(id, {
        label:id === "tile" ? "Storm recovery" : config.levees.mode === "Rain" ? "Paddy rainfall" : "Paddy pumping",
        time:time[id], duration, step, tickMs:Math.max(80, Math.min(160, 6000 * step / duration)),
        onSeek:minutes => { if (scope === revision && active === id) seek(id, minutes); },
        formatTime:formatMinutes,
        onPlayingChange:playing => { if (scope === revision) updatePlayButton(id, playing); }
      });
      if (!api.timeline?.isPlaying?.(id)) updatePlayButton(id, false);
    }
    function calc(id) {
      const g=api.getGrid(), e=edits[id], s=config[id];
      if (id==="tile") {
        const { hours, recoveryHours, storm, soak, recoveryCase, xray, azimuth, exaggeration, ...design } = s;
        const key = JSON.stringify([design,e]);
        if (lastTile?.key !== key || lastTile.grid !== g) {
          lastTile = { key, grid:g, result:{...tile(g,api.getSite().boundary,design,e),grid:g} };
        }
        return lastTile.result;
      }
      const result = levees(g,s,api.getDesignZ);
      const baseRoutes = [...result.routes,...e.added].filter(r=>!e.removed.includes(identity(r))).map(r=>{
        const changed = e.replaced[identity(r)];
        return changed ? { ...r, points: changed, elevation: undefined, edited: true } : r;
      });
      const ground = s.surface === "Grading design" ? api.getDesignZ : g.at;
      const designGround = s.surface === "Grading design" ? ground : null;
      if (s.mode === "Off" && !baseRoutes.some(r=>["spill","breach"].includes(r.kind))) {
        return {...result,routes:bankGeometry(baseRoutes,ground,s,[]),baseRoutes,ground,designGround,grid:g};
      }
      const model = preparePaddies(g, baseRoutes, s, ground);
      const flood = s.mode === "Off" ? null : paddyFrame(model, {...s,hours:getDuration(id)/60}, time.levees);
      const routes = bankGeometry(baseRoutes,ground,s,model.cuts.concat(flood?.washoutCuts ?? []));
      return {...result,routes:[...routes,...(flood?.markers ?? [])],baseRoutes,flood,model,ground,designGround,grid:g};
    }
    function writeLeveeWater(result) {
      const {grid:g, flood:f} = result;
      const text = panels.levees.querySelector("[data-ir-flood]");
      const water = f?.wet ? rasterLookup(g,f.elevation) : null;
      api.setRaster?.("levees",water ? waterRaster(g,f.depths) : null,result.designGround,{ water });
      const elapsed = temporalLevee() ? formatMinutes(time.levees) + " elapsed · " : "";
      text.textContent = f ? elapsed + format(f.count) + " sampled paddies · " + U.format(f.wet/acre,"acres") + " wet · " +
        U.format(f.storage/acre,"ac-ft",3) + " stored · " + U.format(f.outflow/acre,"ac-ft",3) + " released · " +
        f.washouts + " eroding crests. " + f.controlNotes.join(" ") : result.model?.controlNotes.join(" ") ?? "";
    }
    function writeTileWater(result) {
      const panel=panels.tile, summary=panel.querySelector("[data-ir-water]");
      const configTile=config.tile;
      const open = summary.closest("details").open;
      const frame = open && result.assigned?.size
        ? tileRecoverySurface(result.grid,result,configTile,time.tile) : null;
      result.recovery=frame;
      const water = frame && configTile.xray && configTile.storm > 0 ? rasterLookup(result.grid,frame.water) : null;
      api.setRaster?.("tile",frame ? recoveryRaster(result.grid,frame,configTile) : null,null,{water});
      summary.textContent = frame ? "Water remaining after " + formatMinutes(time.tile) + " · without tile " +
        U.format(frame.drained,"in",2) + " · with tile " + U.format(frame.withTile,"in",2) + "." +
        (frame.recovered === null ? "" : " Water table at least " + U.format(1,"ft",2) + " below ground across " +
          format(frame.recovered*100) + "% of the field in this view.")
        : "Connect a feasible lateral to an outlet to compare recovery.";
      const inset=panel.querySelector("[data-ir-cutaway]");
      if (inset.closest("details").open) inset.innerHTML=result.grid ? tilePerspective(result.grid,result,configTile) : "";
    }
    function writeSelection(id, routes) {
      if (!routes.some(r=>identity(r)===selected[id])) {
        const first = routes.find(r=>r.points.length>1) ?? routes[0];
        selected[id]=first ? identity(first) : "";
      }
      const pick=panels[id].querySelector("[data-ir-select]");
      pick.replaceChildren(...routes.map(r=>new Option(r.name,identity(r))));
      if (!routes.length) pick.add(new Option("No alignments",""));
      pick.value=selected[id];
      pick.disabled=!routes.length;
    }
    function writeAlignmentActions(id) {
      const r = selectedRoute(id);
      for (const control of panels[id].querySelectorAll('[data-ir-action="replace"], [data-ir-action="vertex"], [data-ir-action="remove"]')) {
        control.disabled = !r || r.kind === "control" || r.derived;
      }
    }
    function writeOverlay(id, routes) {
      api.setOverlay(id, routes.flatMap(r => {
        const stroke = { ...r, id:identity(r), legendLabel:alignmentLabel(r), width:r.width + (identity(r)===selected[id]?1:0) };
        if (id !== "tile" || !config.tile.xray) return [stroke];
        if (r.sceneElevations && r.runs) {
          return r.runs.map((run,i)=>({
            ...stroke, id:stroke.id+":run:"+i, points:r.points.slice(run.start,run.end+1),
            elevations:r.sceneElevations.slice(run.start,run.end+1), occluded:true, footprintWidth:run.diameter/12
          }));
        }
        if (Number.isFinite(r.outletInvert)) {
          Object.assign(stroke,{
            elevations:[r.outletInvert],baseElevation:r.outletInvert,topElevation:r.outletGround,
            footprintWidth:Math.max(.5,(r.diameter ?? 4)/12), occluded:true
          });
        }
        return [stroke];
      }));
    }
    function seek(id, minutes) {
      const result = results[id];
      if (!result) return;
      time[id] = clampMinutes(minutes, getDuration(id));
      if (id === "tile") {
        writeTileWater(result);
      } else if (temporalLevee() && result.model) {
        const flood = paddyFrame(result.model, {...config.levees,hours:getDuration(id)/60}, time.levees);
        const previous = result.flood;
        const changed = flood.markers.length !== previous.markers.length
          || flood.markers.some((r, i) => r.name !== previous.markers[i].name)
          || flood.washoutCuts.length !== previous.washoutCuts.length
          || flood.washoutCuts.some((cut,i)=>cut.crest !== previous.washoutCuts[i].crest);
        result.flood = flood;
        writeLeveeWater(result);
        if (changed) {
          const banks = bankGeometry(result.baseRoutes,result.ground,config.levees,result.model.cuts.concat(flood.washoutCuts));
          result.routes = [...banks,...flood.markers];
          writeSelection(id, result.routes);
          writeAlignmentActions(id);
          writeOverlay(id, result.routes);
        }
      }
      showTimeline(id);
    }
    function render(id, editing) {
      if (!id || !site) return;
      const disabled = site.dataset?.planningAllowed===false;
      const panel=panels[id], c=config[id];
      const result= disabled ? {routes:[],pipes:[],note:"Field design requires finer bare-earth elevation."} : calc(id);
      const routes=result.routes;
      if (id === "levees") {
        panel.querySelector("[data-ir-forcing]").textContent = disabled ? "" : {
          Rain:c.rainBaseline+" at the start. Total rainfall is applied evenly across the run and soil loss accrues with time.",
          Pump:"The pump applies its entered rate throughout the run.",
          Fill:"Fill estimates storage when each paddy is filled to its crest."
        }[c.mode] ?? "";
        writeLeveeWater(result);
      }
      results[id]=result;
      writeSelection(id, routes);
      const r=selectedRoute(id);
      for (const input of panel.querySelectorAll("[data-field]")) {
        const key=input.dataset.field;
        input.disabled = disabled || key==="zoneLayout" && r?.kind!=="zone" || /^price\d+$/.test(key) && !c.priceByDiameter || key==="turn" && c.style!=="Straight" || key==="smooth" && c.style!=="Curved" || key==="rise" && !c.control || key==="bearing" && c.pattern==="Herringbone" ||
          id==="levees" && (key==="hours" && !temporalLevee() || key==="pump" && c.mode!=="Pump" || ["rain","soak","rainBaseline"].includes(key) && c.mode!=="Rain");
        if (input === editing && input.type === "number") continue;
        const override = id === "tile" && (r?.kind === "outlet" ? {outletType:r.outletType,outletDepth:r.outletDepth} :
          r?.kind === "zone" ? edits.tile.zones[r.index] : null);
        const value = override?.[key] ?? c[key];
        if (input.type==="checkbox") input.checked=Boolean(value); else if(input.type==="number") U.write(input,value); else input.value=value;
      }
      for (const b of panel.querySelectorAll("button[data-ir-action]")) {
        const k=b.dataset.irAction;
        b.disabled=disabled || (k==="split" && r?.kind!=="zone") ||
          (k==="undo" && !history[id].length) || (["3d","export"].includes(k) &&
            (id === "tile" ? !result.pipes.some(pipe=>pipe.profile?.length) : !routes.some(route=>route.kind === "levee")));
      }
      if (!disabled) writeAlignmentActions(id);
      const pumpFlow = result.byOutlet?.filter(o=>o.outlet.type==="Pump").reduce((sum,o)=>sum+o.flow,0);
      const metrics=id==="levees" ? [["Levees",routes.filter(r=>r.kind==="levee").length],["Length",U.format(routes.filter(r=>r.kind==="levee").reduce((n,r)=>n+length(r.points),0),"ft")],
        ["Selected elevation",Number.isFinite(r?.elevation)?U.format(r.elevation,"ft",2):"—"]] :
        [["Feasible pipe length",U.format(result.lengthFt,"ft")],["Connected coverage",format(result.coverage*100)+"%"],["Planned pipe cost","$"+format(result.cost)],["Required discharge",U.format(result.flow,"ft³/s",3)],
        ["Largest outlet pipe",result.diameter ? U.format(result.diameter,"in") : "—"],["Control structures",result.controls??"—"],
        ...(pumpFlow > 0 ? [["Total pump discharge",U.format(pumpFlow*448.831,"gal/min")]] : [])];
      panel.querySelector("[data-ir-metrics]").innerHTML=disabled?"":metrics.map(([a,b])=>'<div><span>'+esc(a)+'</span><strong>'+esc(b)+'</strong></div>').join("");
      saveField(id);
      const legacy = edits[id].legacy.length;
      const messages = [status[id],result.note,saveProblem[id],
        legacy ? legacy + " older edits to generated alignments were saved without a geometry reference and were held for review." : ""];
      if (id === "tile") {
        api.setScene?.("tile", { xray:c.xray });
        panel.querySelector("[data-ir-prices]").innerHTML = result.pricing?.length ? "<ul>" + result.pricing.map(line =>
          "<li>" + esc(U.format(line.diameter,"in") + " · " + U.format(line.feet,"ft") + " at " + U.format(line.rate,"$/ft",2) + " · $" + format(line.cost,2)) + "</li>").join("") + "</ul>" : "";
      }
      if (!disabled && id==="tile") {
        if (result.rejected) messages.push(result.rejected + " candidate pipes are excluded from quantities, recovery and export. Select a dashed route for its issue.");
        if (result.shortened) messages.push(result.shortened+" automatic routes end where the grade or burial limit is reached.");
        if (r?.issue) messages.push(r.name + " · " + r.issue + ".");
        if (r?.kind === "outlet" && Number.isFinite(r.liftHeight)) messages.push(r.name + " · modeled invert depth " +
          U.format(r.liftHeight, "ft", 2) + " · " + U.format(r.flow, "ft³/s", 3) + ".");
        if (r?.profile?.length) messages.push(r.name+" · minimum invert depth "+U.format(r.minimumCover,"ft",2)+(r.diameter?" · "+U.format(r.diameter,"in")+" pipe estimate":"")+".");
        writeTileWater(result);
        panel.querySelector("[data-ir-profile]").innerHTML=profileChart(r);
      }
      if (id==="tile" && disabled) {
        panel.querySelector("[data-ir-water]").textContent="";
        panel.querySelector("[data-ir-profile]").replaceChildren(); panel.querySelector("[data-ir-cutaway]").replaceChildren();
      }
      panel.querySelector("[data-ir-note]").textContent=messages.filter(Boolean).join(" ");
      writeOverlay(id, routes);
      showTimeline(id);
    }
    function selectAlignment(id, key) {
      selected[id] = key;
      render(id);
    }
    function putOutlet(e, point, r, add = false) {
      const current = r?.kind === "outlet" ? r : results.tile?.routes.find(route => route.kind === "outlet");
      if (add && !e.outlets.length && current) {
        e.outlets.push({ id: current.id, point: current.points[0], type: current.outletType, depth: current.outletDepth });
      }
      const key = add || !current ? "outlet:" + (++serial) : current.id;
      const next = { id:key, point, type:add ? config.tile.outletType : current?.outletType, depth:add ? config.tile.outletDepth : current?.outletDepth };
      const index = e.outlets.findIndex(outlet => outlet.id === key);
      if (index >= 0) e.outlets[index] = next;
      else e.outlets.push(next);
      selected.tile = key;
    }
    function addGeometry(id,kind,points) {
      const e=edits[id];
      const key = kind + ":manual:" + (++serial);
      if (kind==="zone") e.zones.push({id:key, points, spacing:config.tile.spacing,bearing:config.tile.bearing,zoneLayout:"Parallel"});
      else if (kind==="exclusion") e.exclusions.push(points);
      else {
        const name = kind==="well" ? "Irrigation well" : ({main:"Drawn collector",lateral:"Drawn lateral",installed:"Installed pipe",pipe:"Supply pipe",levee:"Drawn levee",spill:"Spill",breach:"Breach"})[kind]+" "+serial;
        const r=route(kind,points,name,{id:key});
        const list=id==="levees"?e.added:kind==="installed"?e.installed:e.drawn;
        if (kind==="well") e.added=e.added.filter(item=>item.kind!=="well");
        (kind==="well"?e.added:list).push(r);
        selected[id]=key;
      }
    }
    function removeAlignment(id,r) {
      const e=edits[id], key=identity(r);
      if (r.kind==="zone") e.zones.splice(r.index,1);
      else if (r.kind==="exclusion") e.exclusions.splice(r.index,1);
      else if (r.kind==="outlet") e.outlets=e.outlets.filter(outlet=>outlet.id!==key);
      else if (r.kind==="installed") e.installed=e.installed.filter(item=>identity(item)!==key);
      else e.removed.push(key);
    }
    function workLines(id,r,points) {
      const e=edits[id], key=identity(r);
      if (id==="levees") { e.replaced[key]=points; return; }
      if (r.kind==="outlet") { putOutlet(e,points[0],r); return; }
      if (r.kind==="installed") { e.installed.find(item=>identity(item)===key).points=points; return; }
      if (r.kind==="exclusion") { e.exclusions[r.index]=points; return; }
      if (r.kind==="zone") { e.zones[r.index].points=points; return; }
      e.replaced[key]=points;
    }
    function draw(id, opts, done) {
      const token=revision;
      api.draw({...opts,onDone:points=>{
        if (token!==revision || !Array.isArray(points) || !points.length) return;
        remember(id); done(points); render(id);
      }});
    }
    function splitZone(zone,line) {
      const [a,b]=line;
      const side = p => (b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]);
      function clip(sign) {
        const out=[];
        zone.points.forEach((p,i)=>{
          const q=zone.points[(i+1)%zone.points.length], u=side(p)*sign,v=side(q)*sign;
          if(u>=0) out.push(p);
          if(u*v<0) out.push(mix(p,q,u/(u-v)));
        });
        return out;
      }
      return [clip(-1),clip(1)].filter(poly=>poly.length>=3);
    }
    function action(id,k) {
      const e=edits[id],r=selectedRoute(id),c=config[id];
      if (k === "play") {
        showTimeline(id);
        api.timeline?.toggle(id);
        return;
      }
      if (k==="3d") { api.show3D(); return; }
      if (k==="export") {
        const rows = exportDesign(id,results[id],U.isMetric());
        Promise.resolve(api.exportRoutes(id,rows)).catch(error=>note(id,error.message));
        return;
      }
      if (k==="import") { panels[id].querySelector("[data-ir-file]").click(); return; }
      if (k==="undo") { if (history[id].length) edits[id]=history[id].pop(); status[id]=""; render(id); return; }
      if (k==="remove" && r) { remember(id); removeAlignment(id,r); render(id); return; }
      if (k==="split" && r?.kind==="zone") {
        const index=r.index,zone=e.zones[index];
        draw(id,{label:"Draw a line across the spacing zone",min:2,max:2},points=>{
          const sides=splitZone(zone,points);
          if(sides.length===2) e.zones.splice(index,1,...sides.map(poly=>({...zone,id:"zone:manual:"+(++serial),points:poly})));
          else status[id]="The line must cross both sides of the selected zone.";
        }); return;
      }
      if ((k==="vertex" || k==="replace") && r) {
        const poly=["exclusion","zone"].includes(r.kind);
        const old=poly ? r.points.slice(0,-1) : r.points;
        if (k==="replace" || old.length===1) {
          draw(id,{label:"Redraw "+r.name,min:poly?3:Math.min(old.length,2),max:old.length===1?1:120},points=>workLines(id,r,points));
        } else {
          draw(id,{label:"Choose a vertex, then its new position",min:2,max:2},([pick,dest])=>{
            const nearest=old.reduce((best,p,i)=>dist(p,pick)<dist(old[best],pick)?i:best,0);
            workLines(id,r,old.map((p,i)=>i===nearest?dest:p));
          });
        }
        return;
      }
      const bearing=([a,b]) => (Math.round(Math.atan2(b[0]-a[0],a[1]-b[1])*180/Math.PI)+360)%360;
      const setBearing = value => {
        if (r?.kind==="zone") e.zones[r.index].bearing=value;
        else c.bearing=value;
      };
      if (k==="align") { draw(id,{label:"Draw the bearing for tile laterals",min:2,max:2},points=>setBearing(bearing(points))); return; }
      if (["slope","downhill","edge"].includes(k)) {
        const p=fitPlane(api.getGrid().cells);
        if (!p) return;
        let angle=(Math.atan2(-p.dx,p.dy)*180/Math.PI + (k==="slope"?90:0) +360)%360;
        if(k==="edge") {
          const poly=api.getSite().boundary;
          const edges=poly.map((p,i)=>[p,poly[(i+1)%poly.length]]);
          angle=bearing(edges.reduce((a,b)=>dist(...a)>dist(...b)?a:b));
        }
        if (r?.kind==="zone") remember(id);
        setBearing(Math.round(angle)%360);
        render(id); return;
      }
      if (k==="outlet" || k==="add-outlet") {
        if (k==="add-outlet" && e.outlets.length >= 12) { note(id,"This design can model up to 12 outlets."); return; }
        draw(id,{label:k==="add-outlet"?"Choose another tile outlet":"Choose a new location for the tile outlet",min:1,max:1},
          points=>putOutlet(e,points[0],r,k==="add-outlet"));
        return;
      }
      const labels={spill:"Choose a spill on a levee between paddies",breach:"Choose a breach on a levee between paddies",outlet:"Choose a tile outlet",zone:"Outline a zone using the current spacing and bearing",exclusion:"Outline an area to exclude",
        installed:"Draw installed tile",well:"Choose the irrigation well location",pipe:"Draw the irrigation supply pipe",main:"Draw a collector starting at the outlet",lateral:"Draw a lateral starting at a collector",levee:"Draw a levee alignment"};
      if (!labels[k]) return;
      const isPoint=["outlet","well","spill","breach"].includes(k),poly=["zone","exclusion"].includes(k);
      draw(id,{label:labels[k],min:isPoint?1:poly?3:2,max:isPoint?1:120},points=>addGeometry(id,k,points));
    }
    for (const id of ids) {
      const panel=panels[id]; panel.classList.add("ir-tools"); panel.innerHTML=id==="tile"?tileUI:leveeUI;U.bind(panel);
      if(id==="tile"){
        const storm = panel.querySelector("[data-ir-water]").closest("details");
        storm.addEventListener("toggle", () => {
          if (active !== id || !results.tile) return;
          writeTileWater(results.tile);
          showTimeline(id);
        });
        const view=panel.querySelector("[data-ir-cutaway]");
        view.closest("details").addEventListener("toggle",()=>{
          if(view.closest("details").open && results.tile?.pipes.length && active==="tile") view.innerHTML=tilePerspective(results.tile.grid,results.tile,config.tile);
        });
      }
      U.onSettingsChange(panel, api.getSite, async event=>{
        const input=event.target, key=input.dataset.field;
        if (input.matches("[data-ir-select]")) { selectAlignment(id,input.value); return; }
        if (input.matches("[data-ir-file]")) {
          const file=input.files[0], token=revision; input.value="";
          if (!file) return;
          try {
            const imported=await api.importRoutes(file);
            if (token!==revision) return;
            const lines=imported.filter(r=>r.points?.length>1);
            if (!lines.length) throw new Error("Select a GIS file containing lines.");
            remember(id);
            for (const r of lines) addGeometry(id,"installed",r.points);
            status[id]=lines.length+" installed lines imported."; render(id);
          } catch(err) { if(token===revision) note(id,err.message); }
          return;
        }
        if (!key) return;
        if (input.type==="number" && (!Number.isFinite(input.valueAsNumber)||!input.validity.valid)) {
          U.write(input,config[id][key]); note(id,"Enter a value between "+input.min+" and "+input.max+"."); return;
        }
        const value=input.type==="checkbox"?input.checked:input.type==="number"?U.read(input):input.value;
        if (config[id][key] !== value && active === id) {
          api.timeline?.pause();
          if (id === "levees" && ["mode", "surface"].includes(key)) time.levees = 0;
        }
        const prior = config[id][key];
        config[id][key]=value; status[id]="";
        time[id] = clampMinutes(time[id], getDuration(id));
        if (key==="soil") [config.tile.spacing,config.tile.depth]=soils[value];
        const r=selectedRoute(id);
        if (id === "tile" && r?.kind==="zone" && ["bearing","spacing","zoneLayout","curve"].includes(key)) {
          remember(id);
          edits.tile.zones[r.index][key]=value;
          config.tile[key]=prior;
        }
        if (id === "tile" && r?.kind==="outlet" && ["outletType","outletDepth"].includes(key)) {
          remember(id);
          const e=edits.tile, prop=key==="outletType"?"type":"depth";
          const own=e.outlets.find(outlet=>outlet.id===r.id);
          if (own) own[prop]=value;
          else e.outlets.push({ id:r.id,point:r.points[0],type:r.outletType,depth:r.outletDepth,[prop]:value });
          config.tile[key]=prior;
        }
        render(id,input);
      });
      panel.addEventListener("click",event=>{
        const btn=event.target.closest("[data-ir-action]"); if (btn && !btn.disabled) action(id,btn.dataset.irAction);
      });
    }
    function refresh(draft) {
      const next=api.getSite();
      if (site!==next) {
        if (active) api.timeline?.hide(active);
        site=next; reset(); restoreField(draft);
      }
      if (active) render(active);
    }
    U.subscribe(()=>{if(active && site) render(active);});
    return {refresh,
      projectField: () => Object.fromEntries(ids.map(id => [id, JSON.parse(persisted(id))])),
      activate(id){
      if (active && active !== id) {
        api.timeline?.hide(active);
        updatePlayButton(active, false);
      }
      active=ids.includes(id)?id:null;
      refresh();
    }};
  }

  return { mount,levees,tile,pipeCapacity,invert,floodPaddies,tileRecovery,tileRecoverySurface,formatMinutes,migrateLayout,exportDesign };
})();
