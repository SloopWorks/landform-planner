import { z } from "zod";
import type {
  ImageryChoice,
  ImageryObservation as Observation,
  ImageryPreference as Preference,
} from "./imagery-types.ts";

const noSource = 255;
const analysis =
  "Display RGB cannot support measurements. Check calibrated bands in Property atlas.";
const noMatch = "No loaded image matches these dates or this acquisition.";
const month = /^\d{4}-(?:0[1-9]|1[0-2])$/;

export function hasImageryFilter(p: Preference) {
  return p.date !== undefined || p.acquisition !== undefined || p.withdrawnAcquisition !== undefined ||
    p.collection !== undefined || p.period !== undefined || p.season !== undefined;
}

// An edition can span several survey years. Keep a catalog date separate
// from an acquisition interval even when they share a calendar boundary.
export function periodKey(item: Observation): string | undefined {
  if (!item.collection || item.product !== "aerial") return;
  if (item.recordDate) return "tile:" + item.collection + "|" + item.recordDate;
  return item.start && item.end ? "interval:" + item.collection + "|" + item.start + "|" + item.end : undefined;
}

// A zero exposure code expressly means unknown. Never substitute a tile date,
// a program's start date or the date of a neighboring exposure.
function flight(item: Observation, code: number) {
  const value = item.days
    ? code
      ? item.days.labels[code - 1]
      : null
    : item.date;
  if (value === null) return null;
  if (
    !value ||
    !z.regexes.date.test(value) ||
    (item.start && value < item.start) ||
    (item.end && value > item.end)
  )
    return undefined;
  return value;
}

export function observationDay(
  item: Observation,
  index: number,
): string | null {
  if (!Number.isInteger(index) || index < 0 || index >= item.rgba.length / 4)
    return null;
  return flight(item, item.days?.index[index] ?? 0) ?? null;
}

// A grid can have a few valid checks without the spread needed to claim
// checked alignment. A reduced view cannot relax the original tolerance.
function consistentChecks(item: Observation) {
  const { checkpoints = 0, residualM, maximumM } = item;
  if (!Number.isInteger(checkpoints) || checkpoints < 0 || checkpoints > 4096) return false;
  if (item.registration === "checked" && checkpoints < 4) return false;
  if (!checkpoints) return residualM == null && maximumM == null;
  const pitch = Math.min(item.delivered, item.native ?? Infinity);
  if (residualM == null || !Number.isFinite(residualM) || residualM < 0 || residualM > pitch / 2)
    return false;
  // One checkpoint could account for the entire sum of squared errors.
  const upperBoundM = residualM * Math.sqrt(checkpoints);
  if (maximumM == null) return upperBoundM <= pitch;
  if (!Number.isFinite(maximumM) || maximumM < 0 || maximumM > pitch) return false;
  // Allow roundoff only between the two summaries.
  const slack = 1e-12 * Math.max(maximumM, residualM);
  return residualM <= maximumM + slack && maximumM <= upperBoundM + slack;
}

function exclusion(item: Observation, size: number, p: Preference) {
  if (item.blocked !== undefined) return item.blocked || "Image blocked.";
  if (item.registration !== "grid" && item.registration !== "checked")
    return "Image registration failed.";
  if (!consistentChecks(item)) return "Independent checkpoint support or residual failed.";
  if (p.priority === "analysis") return analysis;
  if (
    item.rgba.length !== 4 * size ||
    (item.days &&
      (item.days.index.length !== size || item.days.labels.length > 255)) ||
    (item.classes && item.classes.length !== size)
  )
    return "Image and mask grids do not match.";
  if (item.product === "aerial" && item.classes)
    return "Unexpected satellite classification on an aerial image.";
  if (item.product === "satellite" && !item.classes)
    return "Missing satellite classification mask.";
  if (
    item.native === null
      ? !item.overview
      : !(Number.isFinite(item.native) && item.native > 0)
  )
    return "Native sampling unknown or invalid.";
  if (
    !(Number.isFinite(item.delivered) && item.delivered > 0) ||
    (item.resolvedM !== undefined &&
      !(Number.isFinite(item.resolvedM) && item.resolvedM > 0))
  )
    return "Invalid image sampling or resolved detail.";
  if (
    (item.recordDate !== undefined &&
      (!z.regexes.date.test(item.recordDate) || !!item.date || !!item.days || item.product !== "aerial")) ||
    (item.start !== undefined && !z.regexes.date.test(item.start)) ||
    (item.end !== undefined && !z.regexes.date.test(item.end)) ||
    (item.start && item.end && item.start > item.end)
  )
    return "Invalid acquisition period.";
  if (
    p.withdrawnAcquisition !== undefined ||
    (p.acquisition !== undefined && item.id !== p.acquisition) ||
    (p.collection !== undefined && item.collection !== p.collection) ||
    (p.period !== undefined && periodKey(item) !== p.period) ||
    (p.season &&
      (!month.test(p.season[0]) ||
        !month.test(p.season[1]) ||
        p.season[0] > p.season[1]))
  )
    return noMatch;
  return "";
}

function matchesTime(
  item: Observation,
  day: string | null | undefined,
  p: Preference,
) {
  if (day === undefined || (p.date !== undefined && day !== p.date) || (p.period !== undefined && day !== null))
    return false;
  if (!p.season) return true;
  // Only a wholly contained period can stand in for an unknown flight day.
  if (!day && (item.days || !item.start || !item.end)) return false;
  return (
    (day ?? item.start!).slice(0, 7) >= p.season[0] &&
    (day ?? item.end!).slice(0, 7) <= p.season[1]
  );
}

function usable(item: Pick<Observation, "rgba" | "classes">, index: number) {
  if (item.rgba[index * 4 + 3] !== 255) return false;
  const scl = item.classes?.[index];
  return scl === undefined || scl === 4 || scl === 5 || scl === 6;
}

// Call on an eligible observation. Zero is an unknown day, whereas a
// malformed code is unusable even in an interval-only view.
export function visibleDays(item: Observation, inside: Uint8Array) {
  const days = new Set<string | null>();
  if (!item.days) return days.add(item.date);
  const seen = new Uint8Array(256);
  for (let i = 0; i < inside.length; i++) {
    const code = item.days.index[i];
    if (!inside[i] || seen[code] || !usable(item, i)) continue;
    seen[code] = 1;
    const day = flight(item, code);
    if (day !== undefined) days.add(day);
  }
  return days;
}

export function observationMatches(
  item: Observation,
  index: number,
  preference: Preference,
): boolean {
  return (
    Number.isInteger(index) &&
    index >= 0 &&
    index < item.rgba.length / 4 &&
    !exclusion(item, item.rgba.length / 4, preference) &&
    usable(item, index) &&
    matchesTime(item, flight(item, item.days?.index[index] ?? 0), preference)
  );
}

const decision = {
  known: "Known native sampling",
  issues: "Fewer quality flags",
  support: "Finer usable sampling",
  native: "Finer native sampling",
  registration: "Checked alignment",
  residual: "Alignment residual evidence",
  uncertainty: "Reported position uncertainty",
  precision: "More precise acquisition date",
  clear: "Classified clear sample",
  date: "Later acquisition date",
  start: "Later start of acquisition period",
  record: "Later catalog tile date",
  coverage: "Greater coverage inside the outline",
  id: "Tie resolved by observation ID",
};
type Rule = keyof typeof decision;
const detail: Rule[] = [
  "support",
  "native",
  "registration",
  "residual",
  "uncertainty",
];
const timing: Rule[] = ["precision", "clear", "date", "start", "record"];
const finest: Rule[] = [
  "known",
  "issues",
  ...detail,
  ...timing,
  "coverage",
  "id",
];
const newest: Rule[] = [
  "known",
  "precision",
  "clear",
  "issues",
  "date",
  "start",
  "record",
  ...detail,
  "coverage",
  "id",
];

function reported(value: number | null | undefined) {
  return value != null && value >= 0 && Number.isFinite(value)
    ? value
    : Infinity;
}

// Smaller values sort first. Each test has a name, never an aggregate score.
// A release interval only supplies its earliest possible date for ordering.
function candidate(item: Observation, row: number, day: string | null) {
  const start = !item.days && item.start && item.end ? item.start : null;
  const native = item.native ?? Infinity;
  return {
    row,
    rank: 0,
    tier: 0,
    known: Number(item.native === null),
    issues: item.issues?.length ?? 0,
    support: Math.max(native, item.delivered, item.resolvedM ?? 0),
    native,
    registration: Number(item.registration !== "checked"),
    residual: item.checkpoints && item.checkpoints > 0 ? reported(item.residualM) : Infinity,
    uncertainty: reported(item.uncertaintyM),
    precision: day ? 0 : start ? 1 : item.recordDate ? 2 : 3,
    clear: Number(!item.classes),
    date: -Number((day ?? "").replaceAll("-", "")),
    start: day || !start ? 0 : -Number(start.replaceAll("-", "")),
    record: -Number((item.recordDate ?? "").replaceAll("-", "")),
    coverage: 0,
    id: item.id,
  };
}
type Candidate = ReturnType<typeof candidate>;

function difference(a: Candidate, b: Candidate, rules: Rule[]): Rule {
  for (const rule of rules) if (a[rule] !== b[rule]) return rule;
  return "id";
}

// Compile date checks once per exposure. Count only usable inside centers
// before ranking. A source covering just the margin cannot vote.
function prepare(
  item: Observation,
  row: number,
  inside: Uint8Array,
  preference: Preference,
) {
  const byCode: (Candidate | undefined)[] = [];
  const codes = item.days?.index;
  let reason = exclusion(item, inside.length, preference);
  let matches = false,
    first = -1,
    valid = 0;
  if (!reason) {
    for (let code = 0; code <= (item.days?.labels.length ?? 0); code++) {
      const day = flight(item, code);
      if (day !== undefined && matchesTime(item, day, preference))
        byCode[code] = candidate(item, row, day);
    }
    for (let i = 0; byCode.length && i < inside.length; i++) {
      if (!inside[i] || !byCode[codes?.[i] ?? 0]) continue;
      matches = true;
      if (!usable(item, i)) continue;
      if (!valid) first = i;
      valid++;
    }
    if (!matches && (preference.date !== undefined || preference.period !== undefined || preference.season))
      reason = noMatch;
    else if (!valid) reason = "No usable sample inside the outline.";
  }
  return {
    row,
    byCode,
    codes,
    rgba: item.rgba,
    classes: item.classes,
    matches,
    first,
    valid,
    reason,
  };
}

function compare(a: Candidate, b: Candidate, rules: Rule[]) {
  const key = difference(a, b, rules);
  return a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0;
}

function order(candidates: Candidate[], rules: Rule[]) {
  candidates.sort((a, b) => compare(a, b, rules));
  // Equally useful adjacent tiles are interchangeable for fallback. Reserve
  // extent and ID for deciding which of their overlapping pixels to display.
  candidates.forEach((entry, rank) => {
    entry.rank = rank;
    if (!rank) return;
    const previous = candidates[rank - 1];
    const key = difference(previous, entry, rules);
    entry.tier = previous.tier + Number(key !== "coverage" && key !== "id");
  });
}

// Check the reviewed catalog before a narrower read. A thin exposure might
// contain no overview center. A tile label alone still cannot date a pixel.
export function matchesWindow(item: Observation, p: Preference, exposures?: string[]) {
  if (exclusion(item, item.rgba.length / 4, p)) return false;
  if (!item.days) return matchesTime(item, flight(item, 0), p);
  const days = exposures ?? item.days.labels;
  return matchesTime(item, null, p) || days.some((day) =>
    z.regexes.date.test(day) && (!item.start || item.start <= day) && (!item.end || day <= item.end)
      && matchesTime(item, day, p));
}

// Use the same ordering as the overview, one decoded input at a time.
// Only two 16-bit indices per cell and scalar decision evidence survive add().
export function detailChoice(inside: Uint8Array, preference: Preference) {
  if (inside.length > 1024 ** 2) throw Error("Imagery window exceeds the working grid budget.");
  const best = new Uint16Array(inside.length);
  const preferred = new Uint16Array(inside.length);
  const ids = new Set<string>();
  const entries: Candidate[] = [];
  const rules = preference.priority === "recent" ? newest : finest;
  return {
    // Only skip a competing read if every destination center already has
    // strictly stronger evidence. Flight days can change inside a preview
    // cell. Coverage and ID ties have to be resolved on the new grid.
    canImprove(item: Observation, delivered: number) {
      if (item.days || !best[0]) return true;
      const next = candidate({ ...item, delivered }, -1, item.date);
      const checked = new Uint8Array(entries.length + 1);
      for (const code of best) {
        if (!code) return true;
        if (checked[code]) continue;
        const current = entries[code - 1];
        const key = difference(current, next, rules);
        if (key === "coverage" || key === "id" || current[key] > next[key]) return true;
        checked[code] = 1;
      }
      return false;
    },
    add(item: Observation, accept: (index: number) => void) {
      if (ids.has(item.id) || ids.size >= 32) throw Error("Unexpected imagery window input.");
      ids.add(item.id);
      const plane = prepare(item, ids.size - 1, inside, preference);
      const key = plane.byCode.map((entry) => {
        if (!entry) return 0;
        entry.coverage = -plane.valid;
        return entries.push(entry);
      });
      if (!key.length) return;
      // Adding a plane preserves the relative order of all prior ranks.
      // Sort a copy to keep the two cell indices stable across the insertion.
      order([...entries], rules);
      for (let i = 0; i < inside.length; i++) {
        const code = key[plane.codes?.[i] ?? 0];
        if (!code) continue;
        const entry = entries[code - 1];
        if (plane.valid && (!preferred[i] || entry.rank < entries[preferred[i] - 1].rank))
          preferred[i] = code;
        if (usable(plane, i) && (!best[i] || entry.rank < entries[best[i] - 1].rank)) {
          best[i] = code;
          accept(i);
        }
      }
    },
    finish() {
      const fallback = new Uint8Array(inside.length);
      for (let i = 0; i < inside.length; i++)
        if (best[i] && preferred[i] && entries[best[i] - 1].tier > entries[preferred[i] - 1].tier)
          fallback[i] = 1;
      return fallback;
    },
  };
}

export function chooseImagery(
  items: readonly Observation[],
  inside: Uint8Array,
  preference: Preference,
): ImageryChoice {
  const size = inside.length;
  if (size > 1024 ** 2 || items.length > 32)
    throw Error("Imagery selection exceeds the working grid budget.");
  if (new Set(items.map((item) => item.id)).size !== items.length)
    throw Error("Duplicate observation ID.");
  const source = new Uint8Array(size).fill(noSource);
  const fallback = new Uint8Array(size);
  const selected = items.map(() => 0);
  const planes = items.map((item, row) =>
    prepare(item, row, inside, preference),
  );
  const valid = planes.map((plane) => plane.valid);
  const reasons = planes.map((plane) => plane.reason);
  const rules = preference.priority === "recent" ? newest : finest;
  const candidates = planes.flatMap((plane) =>
    plane.byCode.filter((entry) => entry !== undefined),
  );
  for (const entry of candidates) entry.coverage = -valid[entry.row];
  order(candidates, rules);
  const active = planes.filter((plane) => plane.byCode.length);
  const lastRival: Candidate[] = [];

  const decisions = new Set<Rule>();
  let total = 0,
    covered = 0,
    clear = 0;
  for (let i = 0; i < size; i++) {
    let best: Candidate | undefined;
    let next: Candidate | undefined;
    let preferred: Candidate | undefined;
    for (const plane of active) {
      const entry = plane.byCode[plane.codes?.[i] ?? 0];
      if (!entry) continue;
      if (plane.valid && (!preferred || entry.rank < preferred.rank))
        preferred = entry;
      if (!usable(plane, i)) continue;
      if (!best || entry.rank < best.rank) {
        next = best;
        best = entry;
      } else if (!next || entry.rank < next.rank) next = entry;
    }
    if (inside[i]) total++;
    if (!best) continue;
    source[i] = best.row;
    if (preferred && preferred.tier < best.tier) fallback[i] = 1;
    if (!inside[i]) continue;
    covered++;
    if (planes[best.row].classes) clear++;
    selected[best.row]++;
    if (next && lastRival[best.rank] !== next) {
      lastRival[best.rank] = next;
      const key = difference(best, next, rules);
      decisions.add(key);
      reasons[best.row] ||= decision[key] + ".";
    }
  }

  for (const { row, byCode, codes, first } of planes) {
    if (!valid[row]) continue;
    const item = items[row];
    if (!selected[row]) {
      const winner = planes[source[first]];
      const a = winner.byCode[winner.codes?.[first] ?? 0]!;
      const b = byCode[codes?.[first] ?? 0]!;
      reasons[row] =
        "Another image won here. " + decision[difference(a, b, rules)] + ".";
    } else reasons[row] ||= "Only usable image here.";
    if (item.native === null) reasons[row] += " Native sampling unknown.";
    if (!item.date && !item.days)
      reasons[row] +=
        item.recordDate ? " Local day unknown." :
        item.start && item.end ? " Exact day unknown." : " Date unknown.";
    if (!item.classes) reasons[row] += " Clarity unknown.";
  }
  let reason = rules
    .filter((key) => decisions.has(key))
    .map((key) => decision[key])
    .join(". ");
  if (!total) reason = "No sample centers inside the outline.";
  else if (preference.priority === "analysis") reason = analysis;
  else if (preference.withdrawnAcquisition !== undefined)
    reason = "The selected acquisition is no longer verified. Choose an image again.";
  else if (!covered) {
    reason =
      hasImageryFilter(preference) && !planes.some((plane) => plane.matches)
        ? noMatch
        : "No usable image inside the outline.";
  } else {
    reason = (reason || "Only one usable image per covered sample") + ".";
    if (covered > clear) reason += " Aerial clarity unknown.";
  }
  return {
    source,
    fallback,
    total,
    covered,
    clear,
    selected,
    valid,
    reasons,
    reason,
  };
}
