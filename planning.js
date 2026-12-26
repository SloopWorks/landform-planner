"use strict";

window.LandformPlanning = (() => {
  const terrain = window.LandformTerrain;
  const epsilon = 1e-7;
  const defaults = Object.freeze({ bearing: 90, spacing: 90, guideSpacing: 40, guideCount: 2, grade: 0, maxCandidates: 4 });
  let previousScans = null;
  const dot = (a, b) => a.x * b.x + a.y * b.y;
  const vector = (a, b) => ({ x: b.x - a.x, y: b.y - a.y });
  const shift = (point, direction, distance) => ({ x: point.x + direction.x * distance, y: point.y + direction.y * distance });
  const length = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
  const unit = (x, y) => {
    const size = Math.hypot(x, y);
    return size > epsilon ? { x: x / size, y: y / size } : null;
  };
  const pointAt = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const cross = (a, b) => a.x * b.y - a.y * b.x;

  function normalize(settings) {
    const parameter = (name, min, max) => {
      const value = Number(settings[name] ?? defaults[name]);
      return terrain.clamp(Number.isFinite(value) ? value : defaults[name], min, max);
    };
    const bearing = parameter("bearing", -360000, 360000);
    return {
      bearing: ((bearing % 180) + 180) % 180,
      spacing: parameter("spacing", 25, 1000),
      guideSpacing: parameter("guideSpacing", 10, 300),
      guideCount: Math.round(parameter("guideCount", 0, 6)),
      grade: parameter("grade", -3, 3),
      maxCandidates: Math.round(parameter("maxCandidates", 1, 12))
    };
  }

  function makeRings(boundary) {
    if (!Array.isArray(boundary) || !boundary.length) return [];
    const rings = Array.isArray(boundary[0]?.[0]) ? boundary : [boundary];
    return rings.filter(ring => Array.isArray(ring) && ring.length >= 3 && ring.every(point =>
      Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1])))
      .map(ring => ring.map(([x, y]) => ({ x, y })));
  }

  function contains(rings, point) {
    let inside = false;
    for (const ring of rings) {
      for (let i = 0, previous = ring.length - 1; i < ring.length; previous = i++) {
        const a = ring[previous];
        const b = ring[i];
        const edge = vector(a, b);
        const offset = vector(a, point);
        const projection = dot(edge, offset);
        const extent = dot(edge, edge);
        if (extent > epsilon && Math.abs(cross(edge, offset)) <= epsilon && projection >= -epsilon && projection <= extent + epsilon) return true;
        if ((a.y > point.y) !== (b.y > point.y) && point.x < a.x + (b.x - a.x) * (point.y - a.y) / (b.y - a.y)) inside = !inside;
      }
    }
    return inside;
  }

  function propertyAcres(rings) {
    return Math.max(0, rings.reduce((acres, ring, index) => {
      const area = Math.abs(ring.reduce((sum, point, i) => sum + cross(point, ring[(i + 1) % ring.length]), 0)) / 87120;
      const depth = rings.filter((other, parent) => parent !== index && contains([other], ring[0])).length;
      return acres + (depth % 2 ? -area : area);
    }, 0));
  }

  // Half-open edge crossings avoid counting a property vertex twice.
  function scanIntervals(projected, offset) {
    const crossings = [];
    for (const ring of projected) {
      for (let i = 0, previous = ring.length - 1; i < ring.length; previous = i++) {
        const a = ring[previous];
        const b = ring[i];
        if ((a.y > offset) !== (b.y > offset)) crossings.push(a.x + (b.x - a.x) * (offset - a.y) / (b.y - a.y));
      }
    }
    crossings.sort((a, b) => a - b);
    const result = [];
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      if (crossings[i + 1] - crossings[i] > epsilon) result.push([crossings[i], crossings[i + 1]]);
    }
    return result;
  }

  function segmentIntervals(rings, a, b) {
    const direction = vector(a, b);
    const cuts = [0, 1];
    for (const ring of rings) {
      for (let i = 0, previous = ring.length - 1; i < ring.length; previous = i++) {
        const offset = vector(a, ring[previous]);
        const edge = vector(ring[previous], ring[i]);
        const denominator = cross(direction, edge);
        if (Math.abs(denominator) < epsilon) continue;
        const lineT = cross(offset, edge) / denominator;
        const edgeT = cross(offset, direction) / denominator;
        if (lineT > epsilon && lineT < 1 - epsilon && edgeT >= -epsilon && edgeT <= 1 + epsilon) cuts.push(lineT);
      }
    }
    cuts.sort((left, right) => left - right);
    const intervals = [];
    for (let i = 1; i < cuts.length; i++) {
      const start = cuts[i - 1];
      const end = cuts[i];
      if (end - start <= epsilon || !contains(rings, pointAt(a, b, (start + end) / 2))) continue;
      if (intervals.at(-1)?.[1] === start) intervals.at(-1)[1] = end;
      else intervals.push([start, end]);
    }
    return intervals;
  }

  function addSample(segments, sample) {
    const current = segments.at(-1);
    if (!Number.isFinite(sample.z)) {
      if (current?.length) segments.push([]);
      return;
    }
    const points = current ?? (segments[0] = []);
    const previous = points.at(-1);
    const step = previous ? length(previous, sample) : 0;
    if (previous && step <= epsilon) return;
    points.push({ ...sample, distance: previous ? previous.distance + step : 0 });
  }

  function runningGrades(segments, distanceKey = "distance") {
    let minGrade = Infinity;
    let maxGrade = -Infinity;
    for (const points of segments) {
      // Report up to 30 ft of running grade to avoid interpreting LiDAR cell noise as a grade reversal.
      let first = 0;
      for (let i = 1; i < points.length; i++) {
        while (first + 1 < i && points[i][distanceKey] - points[first + 1][distanceKey] >= 30) first++;
        const distance = points[i][distanceKey] - points[first][distanceKey];
        if (distance < 15 && points.at(-1)[distanceKey] >= 15) continue;
        const grade = 100 * (points[i].z - points[first].z) / distance;
        minGrade = Math.min(minGrade, grade);
        maxGrade = Math.max(maxGrade, grade);
      }
    }
    return { minGrade: Number.isFinite(minGrade) ? minGrade : null, maxGrade: Number.isFinite(maxGrade) ? maxGrade : null };
  }

  function makeLine(id, kind, segments, fields = {}) {
    segments = segments.filter(points => points.length > 1);
    const segmentStats = segments.map(points => {
      const start = points[0];
      const end = points.at(-1);
      const distance = end.distance;
      const change = end.z - start.z;
      return { distance, change, average: 100 * change / distance };
    });
    const primaryIndex = segmentStats.reduce((longest, stats, index) => stats.distance > (segmentStats[longest]?.distance ?? 0) ? index : longest, -1);
    return {
      id, kind, segments, segmentStats, primaryIndex,
      points: segments[primaryIndex] ?? [],
      totalDistance: segmentStats.reduce((total, segment) => total + segment.distance, 0),
      ...(segmentStats[primaryIndex] ?? { distance: 0, change: null, average: null }),
      ...runningGrades(segments),
      events: [],
      ...fields
    };
  }

  function createSurface(dataset) {
    const cell = Math.max(1, dataset?.spacing ?? terrain.grid);
    const elevation = ({ x, y }) => {
      if (!dataset) return terrain.inGap(x, y) ? NaN : terrain.ground(x, y);
      if (x < -epsilon || x > dataset.width + epsilon || y < -epsilon || y > dataset.height + epsilon) return NaN;
      // A rotated scan can reconstruct an exact frame edge a few floating-point units outside the DEM.
      return terrain.ground(terrain.clamp(x, 0, dataset.width), terrain.clamp(y, 0, dataset.height), dataset);
    };
    const sample = point => ({ ...point, z: elevation(point) });
    return { cell, elevation, sample };
  }

  function scanPlan(bearing, spacing, rings, surface, prefix, sampleBudget) {
    const radians = ((bearing % 180 + 180) % 180) * Math.PI / 180;
    const axis = { x: Math.sin(radians), y: -Math.cos(radians) };
    const normal = { x: Math.cos(radians), y: Math.sin(radians) };
    const projected = rings.map(ring => ring.map(point => ({ x: dot(point, axis), y: dot(point, normal) })));
    let low = Infinity;
    let high = -Infinity;
    for (const ring of projected) {
      for (const { y } of ring) {
        low = Math.min(y, low);
        high = Math.max(y, high);
      }
    }
    const center = (low + high) / 2;
    const span = rings.length ? high - low : 0;
    const effectiveSpacing = Math.max(spacing, span / 160);
    const offsets = Math.max(0, Math.ceil(span / (2 * effectiveSpacing)) - 1);
    const transects = [];
    const scans = [];
    let plannedLength = 0;
    for (let i = -offsets; rings.length && i <= offsets; i++) {
      const offset = center + i * effectiveSpacing;
      const intervals = scanIntervals(projected, offset);
      if (!intervals.length) continue;
      const distance = intervals.reduce((total, [start, end]) => total + end - start, 0);
      plannedLength += distance;
      scans.push({ offset, intervals, distance });
    }
    const sampleStep = Math.max(2.5, surface.cell, plannedLength / sampleBudget);
    let minimum = Infinity;
    let maximum = -Infinity;
    let sampleCount = 0;
    let coveredCount = 0;
    for (const { offset, intervals, distance: transectLength } of scans) {
      const segments = [];
      const origin = shift({ x: 0, y: 0 }, normal, offset);
      for (const [start, end] of intervals) {
        const distance = end - start;
        const count = Math.ceil(distance / sampleStep);
        if (segments.at(-1)?.length) segments.push([]);
        for (let j = 0; j <= count; j++) {
          const point = surface.sample(shift(origin, axis, start + distance * j / count));
          sampleCount++;
          if (Number.isFinite(point.z)) {
            minimum = Math.min(minimum, point.z);
            maximum = Math.max(maximum, point.z);
            coveredCount++;
          }
          addSample(segments, point);
        }
      }
      const id = `${prefix}${String(transects.length + 1).padStart(2, "0")}`;
      const kind = prefix === "T" ? "transect" : "support";
      transects.push(makeLine(id, kind, segments, { offset, bearing: (bearing + 180) % 180, plannedDistance: transectLength, intervalCount: intervals.length }));
    }
    return { axis, normal, effectiveSpacing, sampleStep, transects, plannedLength, minimum, maximum, sampleCount, coveredCount };
  }

  function localValley(point, axis, flank, rings, surface) {
    if (!contains(rings, point)) return null;
    // Widen the profile window beyond a few DEM cells so a narrow rut does not dominate the score.
    const centerZ = [-.15, 0, .15].map(factor => surface.elevation(shift(point, axis, factor * flank)));
    const shoulders = [-1, 1].map(side => [.6, .85, 1].map(factor => {
      const edge = shift(point, axis, side * factor * flank);
      return contains(rings, edge) ? surface.elevation(edge) : NaN;
    }));
    if (![...centerZ, ...shoulders.flat()].every(Number.isFinite)) return null;
    const center = centerZ.reduce((sum, z) => sum + z, 0) / centerZ.length;
    const relief = Math.min(...shoulders.map(side => side.reduce((sum, z) => sum + z, 0) / side.length - center));
    if (relief < Math.max(1.4, flank * .025)) return null;
    return { ...surface.sample(point), relief, center };
  }

  function nearbyValley(origin, axis, offset, normal, flank, rings, surface) {
    const base = shift(origin, normal, offset);
    const maxWander = Math.abs(offset) * 1.1;
    const step = Math.max(4, surface.cell, maxWander / 10);
    const steps = Math.ceil(maxWander / step);
    let best = null;
    let bestCost = Infinity;
    for (let index = -steps; index <= steps; index++) {
      const point = shift(base, axis, step * index);
      const valley = localValley(point, axis, flank, rings, surface);
      if (!valley) continue;
      const cost = valley.center + .024 * Math.abs(step * index);
      if (cost < bestCost) {
        best = valley;
        bestCost = cost;
      }
    }
    return best;
  }

  function scoreValleys(transects, axis, normal, spacing, rings, surface) {
    const flank = terrain.clamp(spacing * .55, Math.max(36, surface.cell * 4), Math.max(88, surface.cell * 7));
    const probe = Math.max(36, flank * .85);
    const matches = [];
    for (const transect of transects) {
      for (const points of transect.segments) {
        if (points.at(-1).distance < 2 * flank) continue;
        const candidates = [];
        const step = Math.max(7, surface.cell, flank / 8);
        let next = flank;
        for (const point of points) {
          if (point.distance < next) continue;
          next = point.distance + step;
          if (point.distance + flank > points.at(-1).distance) break;
          const valley = localValley(point, axis, flank, rings, surface);
          if (valley) candidates.push(valley);
        }
        // Prefer locally low cross-section positions. The broad-support score below rejects shallow saddles.
        const seeds = candidates.filter((valley, index) => {
          const local = candidates.slice(Math.max(0, index - 2), index + 3);
          return local.every(other => length(other, valley) > 3 * step || other.center >= valley.center);
        });
        for (const valley of seeds) {
          const before = nearbyValley(valley, axis, -probe, normal, flank * .8, rings, surface);
          const after = nearbyValley(valley, axis, probe, normal, flank * .8, rings, surface);
          if (!before || !after) continue;
          const uphill = before.center > after.center ? before : after;
          const downhill = uphill === before ? after : before;
          const uphillGrade = 100 * (uphill.center - valley.center) / length(valley, uphill);
          const downhillGrade = 100 * (valley.center - downhill.center) / length(valley, downhill);
          const transition = uphillGrade - downhillGrade;
          if (uphillGrade < 2 || downhillGrade < -.35 || transition < 1.15) continue;
          const alongValley = unit(uphill.x - downhill.x, uphill.y - downhill.y);
          if (!alongValley) continue;
          const direction = { x: -alongValley.y, y: alongValley.x };
          const across = dot(direction, axis) < 0 ? { x: -direction.x, y: -direction.y } : direction;
          const relief = Math.min(valley.relief, before.relief, after.relief);
          const score = Math.min(transition, 24) + Math.min(relief, 18) * .48 + Math.min(uphillGrade, 20) * .18;
          matches.push({ ...valley, uphillGrade, downhillGrade, relief, score, alongValley, across, transectId: transect.id, supportDistance: probe });
        }
      }
    }
    return matches;
  }

  function traceBaseline(seed, grade, rings, surface, reach) {
    const anchor = { x: seed.x, y: seed.y, z: seed.z, outwardDistance: 0 };
    const rate = grade / 100;
    const sample = (x, y) => surface.elevation({ x, y });
    const usable = point => !contains(rings, point) ? "boundary" :
      !Number.isFinite(surface.elevation(point)) ? "gap" : null;
    const crosses = (a, b) => {
      const inside = segmentIntervals(rings, a, b)[0];
      return !inside || inside[0] > epsilon || inside[1] < 1 - epsilon;
    };
    const step = terrain.clamp(1.6 * surface.cell, 5, 12);
    const headings = terrain.initialHeadings(anchor, Math.atan2(-seed.across.y, -seed.across.x), rate, sample, surface.cell);
    const legs = headings.map(heading => terrain.traceLeg(anchor, heading, rate, { sample, usable, crosses, step, cell: surface.cell, limit: 250, reach }));
    const [negative, positive] = legs;
    if (legs.some(leg => leg.stop === "closed")) return { segments: [], legs, startIndex: 0 };
    const startIndex = negative.points.length - 1;
    const segments = [];
    for (const point of [...negative.points.slice(1).reverse(), ...positive.points]) {
      addSample(segments, grade ? { ...point, targetZ: anchor.z + rate * point.outwardDistance } : point);
    }
    return { segments, legs, startIndex };
  }

  function labelScenario(line, { legs, startIndex }) {
    line.start = line.points[startIndex];
    line.startIndex = startIndex;
    const endLabels = { gap: "Elevation data gap", resolution: "Grade could not continue on this grid", limit: "Trace step limit" };
    line.legs = legs.map((leg, index) => {
      const end = leg.points.at(-1);
      const point = index ? line.points.at(-1) : line.points[0];
      if (endLabels[leg.stop]) line.events.push({ point, label: endLabels[leg.stop] });
      return { distance: end.outwardDistance, change: end.z - line.start.z, stop: leg.stop };
    });
    line.average = 100 * line.legs.reduce((change, leg) => change + leg.change, 0) / line.distance;
    Object.assign(line, runningGrades(legs.map(leg => leg.points), "outwardDistance"));
  }

  function offsetBaseline(points, along, offset, rings, surface) {
    const result = [];
    let previousEnd = null;
    const step = terrain.clamp(surface.cell, 2, 8);
    for (let i = 1; i < points.length; i++) {
      const a = shift(points[i - 1], along, offset);
      const b = shift(points[i], along, offset);
      for (const [start, end] of segmentIntervals(rings, a, b)) {
        const first = pointAt(a, b, start);
        const last = pointAt(a, b, end);
        if (previousEnd && length(previousEnd, first) > epsilon && result.at(-1)?.length) result.push([]);
        const count = Math.max(1, Math.ceil(length(first, last) / step));
        for (let j = 0; j <= count; j++) addSample(result, surface.sample(pointAt(first, last, j / count)));
        previousEnd = last;
      }
    }
    return result;
  }

  function buildFamilies(matches, settings, rings, surface) {
    const candidates = [];
    const keylines = [];
    const guides = [];
    const graded = [];
    // Keep local families from spanning unrelated topography. This is a maximum reach on either side.
    const reach = terrain.clamp(settings.spacing * 4, 270, 760);
    for (const seed of matches) {
      if (candidates.length >= settings.maxCandidates) break;
      const sameValley = candidate => {
        const separation = vector(candidate, seed);
        const along = Math.abs(dot(separation, candidate.alongValley));
        const across = Math.abs(cross(separation, candidate.alongValley));
        return length(seed, candidate) < 85 || (along <= Math.max(205, settings.spacing * 1.55) && across < 66 && Math.abs(dot(seed.alongValley, candidate.alongValley)) > .75);
      };
      if (candidates.some(sameValley)) continue;
      const id = `K${String(candidates.length + 1).padStart(2, "0")}`;
      const { segments, legs } = traceBaseline(seed, 0, rings, surface, reach);
      const base = makeLine(id, "keyline", segments, { candidateId: id, targetGrade: 0 });
      if (base.distance < 45 || legs.some(leg => leg.points.length < 3)) continue;
      const { center, across, ...evidence } = seed;
      candidates.push({ ...evidence, id, keylineId: id });
      keylines.push(base);
      if (settings.grade) {
        const alternative = traceBaseline(seed, settings.grade, rings, surface, reach);
        const line = makeLine(`${id}-A`, "graded", alternative.segments, { candidateId: id, targetGrade: settings.grade });
        if (line.distance >= 25) {
          labelScenario(line, alternative);
          graded.push(line);
        }
      }
      for (let i = -settings.guideCount; i <= settings.guideCount; i++) {
        if (!i) continue;
        const offset = i * settings.guideSpacing;
        const idSuffix = `${i > 0 ? "U" : "D"}${Math.abs(i)}`;
        const line = makeLine(`${id}-${idSuffix}`, "guide", offsetBaseline(base.points, seed.alongValley, offset, rings, surface), { candidateId: id, offset });
        if (line.distance >= 18) guides.push(line);
      }
    }
    return { candidates, keylines, guides, graded };
  }

  function scanProperty(rings, dataset, surface, settings) {
    const key = [settings.bearing, settings.spacing, JSON.stringify(rings)].join(":");
    // Guide and grade changes reuse data scans because the polygon and elevation source are unchanged.
    if (previousScans && previousScans.dataset === dataset && previousScans.key === key) return previousScans;
    const primary = scanPlan(settings.bearing, settings.spacing, rings, surface, "T", 54000);
    const canPlan = dataset?.planningAllowed !== false;
    const secondary = canPlan && rings.length ? [
      scanPlan(settings.bearing + 60, Math.max(settings.spacing, 70), rings, surface, "A", 36000),
      scanPlan(settings.bearing + 120, Math.max(settings.spacing, 70), rings, surface, "B", 36000)
    ] : [];
    const matches = canPlan ? [primary, ...secondary].flatMap(pass => scoreValleys(pass.transects, pass.axis, pass.normal, pass.effectiveSpacing, rings, surface)) : [];
    matches.sort((a, b) => b.score - a.score || a.x - b.x || a.y - b.y || a.transectId.localeCompare(b.transectId));
    previousScans = { key, dataset, primary, secondary, matches };
    return previousScans;
  }

  function generate(boundary, dataset, options = {}) {
    const settings = normalize(options);
    const rings = makeRings(boundary);
    const surface = createSurface(dataset);
    const { primary, secondary, matches } = scanProperty(rings, dataset, surface, settings);
    const families = buildFamilies(matches, settings, rings, surface);
    const supportIds = new Set(families.candidates.map(candidate => candidate.transectId));
    const supportTransects = secondary.flatMap(pass => pass.transects.filter(line => supportIds.has(line.id)));
    const { transects, effectiveSpacing, sampleStep, plannedLength, minimum, maximum, sampleCount, coveredCount } = primary;
    const sum = lines => lines.reduce((distance, line) => distance + line.totalDistance, 0);
    return {
      settings, effectiveSpacing, sampleStep, transects, supportTransects, ...families,
      summary: {
        acres: propertyAcres(rings),
        transectCount: transects.length,
        candidateCount: families.candidates.length,
        keylineCount: families.keylines.length,
        guideCount: families.guides.length,
        gradedCount: families.graded.length,
        minElevation: Number.isFinite(minimum) ? minimum : null,
        maxElevation: Number.isFinite(maximum) ? maximum : null,
        coveragePercent: sampleCount ? 100 * coveredCount / sampleCount : null,
        sampleCount,
        coveredCount,
        transectDistance: sum(transects),
        plannedTransectDistance: plannedLength,
        keylineDistance: sum(families.keylines),
        guideDistance: sum(families.guides)
      }
    };
  }

  return { defaults, generate };
})();
