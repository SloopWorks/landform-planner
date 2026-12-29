import { chooseImagery, observationDay } from "./imagery-choice.ts";
import { exposureOptions, imageryProbe, tileDate, type Acquisition } from "./imagery-inspect.ts";
import { imagerySession, type ImagerySession } from "./imagery-session.ts";
import type { ImageryChoice, ImageryObservation } from "./imagery-types.ts";
import { fieldMask } from "./imagery-window.ts";
import { scanline } from "./terrain-model.ts";
import { areaBox, resetArea } from "./atlas-imagery-area.ts";
import { bounds, type Site } from "./model.ts";
import type { AtlasState } from "./atlas.ts";
import type { XY } from "./types.ts";

type Observation = ImageryObservation;

// A flight day can span more than one tile. Keep a combined day and the
// individual acquisitions on that day. Never invent a day from an edition.
export function atlasDates(items: readonly Observation[], inside: Uint8Array) {
  const { valid } = chooseImagery(items, inside, { priority: "detail" });
  const eligible = items.filter((_, i) => valid[i] > 0);
  const days = new Map<string, Observation[]>();
  for (const item of eligible) {
    const used = new Set<string>();
    if (item.days) {
      const { index } = item.days;
      const seen = new Set<number>();
      for (let i = 0; i < inside.length; i++) {
        if (!inside[i] || !index[i] || seen.has(index[i]) || item.rgba[4 * i + 3] !== 255) continue;
        seen.add(index[i]);
        const date = observationDay(item, i);
        if (date) used.add(date);
      }
    } else if (item.date) used.add(item.date);
    for (const date of used) {
      const group = days.get(date) ?? [];
      group.push(item);
      days.set(date, group);
    }
  }
  const entries: { order: string; item: Acquisition }[] = [];
  for (const item of exposureOptions(eligible)) {
    const { date, collection } = item.preference;
    if (date) {
      const group = days.get(date);
      if (!group?.length) continue;
      const day = date + (group.every((x) => x.product === "satellite") ? " UTC" : "");
      entries.push({ order: date, item: { ...item, label: day } });
      if (group.length > 1)
        for (const acquisition of group) {
          const stamp = date + (acquisition.product === "satellite" ? " UTC" : "");
          entries.push({
            order: date,
            item: {
              key: date + "|" + acquisition.id,
              label: stamp + " · " + acquisition.id,
              preference: { date, acquisition: acquisition.id },
            },
          });
        }
    } else if (collection) {
      const group = eligible.filter((i) => i.collection === collection);
      const record = group[0]?.recordDate;
      if (record && group.every((i) => i.recordDate === record && !i.date && !i.days)) {
        entries.push({
          order: record,
          item: { ...item, label: tileDate(record) + " · " + (group[0].label ?? collection) },
        });
        continue;
      }
      if (group.some((i) => i.date || i.days?.labels.length || !i.start || !i.end)) continue;
      const from = group.map((i) => i.start!).sort()[0];
      const until = group
        .map((i) => i.end!)
        .sort()
        .at(-1);
      entries.push({
        order: from,
        item: {
          ...item,
          label: (group[0].label ?? collection) + " · " + from + " to " + until + " · day unknown",
        },
      });
    }
  }
  return entries
    .sort((a, b) => a.order.localeCompare(b.order) || a.item.key.localeCompare(b.item.key))
    .map((x) => x.item);
}

type Span = { first: number; last: number };
const clippedCell = 2;

// A vertical line through a painted part of a row either crosses the study
// at the row midpoint or reaches a boundary edge within the row. Project
// both onto x to include thin diagonals, even when no cell corner is inside.
// Only cells with a clipped x extent need more than one byte after this pass.
function displayFootprint({ dataset, boundary }: Site, { columns, rows }: ImagerySession["grid"]) {
  const { width, height } = dataset!;
  const visible = new Uint8Array(columns * rows);
  // Pack clipped bounds in row order. A deeply indented outline can cut
  // nearly every cell. Avoid retaining a separate object for each one.
  const partial: number[] = [];
  const x = Array.from({ length: columns + 1 }, (_, i) => (i * width) / columns);
  const first = new Float64Array(columns), last = new Float64Array(columns);
  function project(left: number, right: number) {
    if (left >= right) return;
    // Compare against the actual edges, including the preceding candidate
    // if converting the first intersection to a column rounded it upwards.
    const start = Math.max(0, Math.floor((left * columns) / width) - 1);
    for (let col = start; col < columns && x[col] < right; col++) {
      if (x[col + 1] <= left) continue;
      first[col] = Math.min(first[col], left);
      last[col] = Math.max(last[col], right);
    }
  }
  const edges = boundary.map((a, i) => {
    const b = boundary[(i + 1) % boundary.length];
    return a[1] < b[1] ? [a, b] : [b, a];
  });
  for (let row = 0; row < rows; row++) {
    first.fill(Infinity);
    last.fill(-Infinity);
    const top = (row * height) / rows, bottom = ((row + 1) * height) / rows;
    const cuts = scanline(boundary, (top + bottom) / 2);
    for (let k = 1; k < cuts.length; k += 2) project(cuts[k - 1], cuts[k]);
    for (const [[x0, y0], [x1, y1]] of edges) {
      // Touching a row boundary alone paints no area on that row.
      if (y0 >= bottom || y1 <= top || x0 === x1) continue;
      const a = y0 < top ? x0 + ((x1 - x0) * (top - y0)) / (y1 - y0) : x0;
      const b = y1 > bottom ? x0 + ((x1 - x0) * (bottom - y0)) / (y1 - y0) : x1;
      project(Math.min(a, b), Math.max(a, b));
    }
    for (let col = 0; col < columns; col++) {
      if (first[col] >= last[col]) continue;
      const i = row * columns + col;
      if (first[col] > x[col] || last[col] < x[col + 1]) {
        visible[i] = clippedCell;
        partial.push(Math.max(first[col], x[col]), Math.min(last[col], x[col + 1]));
      } else visible[i] = 1;
    }
  }
  return { visible, partial, x, extent: bounds(boundary) };
}

interface Listing {
  site: Site;
  version: number;
  inside: Uint8Array;
  display: ReturnType<typeof displayFootprint>;
  dates: Acquisition[];
}

export interface ImagePane {
  date: Acquisition;
  choice: ImageryChoice;
  canvas?: HTMLCanvasElement;
  contributors: (Span & { item: Observation })[];
  gap: Span;
  fallback: Span;
}

interface Support {
  total: number;
  valid: number[];
  common: number;
}

export interface ImageryReview extends Listing {
  session: ImagerySession;
  index: number;
  pin: number;
  opacity: number;
  split: number;
  quality: boolean;
  footprints: boolean;
  playing: boolean;
  panes: ImagePane[];
  support?: { box?: number[]; result: Support };
}

// A new AtlasState, including a copy made for a permitted destination,
// has neither the live review nor its frame indices or temporary canvases.
const reviews = new WeakMap<AtlasState, ImageryReview>();
const listings = new WeakMap<ImagerySession, Listing>();

function eligibleSession(a: AtlasState, site: Site) {
  const session = imagerySession(site.dataset);
  if (
    !session?.items.length ||
    session.context.denied ||
    session.context.signal.aborted ||
    session.context.site.boundary !== site.boundary ||
    site.privateProject ||
    a.offline ||
    a.lens !== "field"
  )
    return;
  return session;
}

function listing(site: Site, session: ImagerySession) {
  const cached = listings.get(session);
  if (cached?.site === site && cached.version === session.version) return cached;
  const inside = fieldMask(site, session.grid);
  const display = displayFootprint(site, session.grid);
  const result = { site, inside, display, version: session.version, dates: atlasDates(session.items, display.visible) };
  listings.set(session, result);
  return result;
}

export function hasAtlasImagery(a: AtlasState, site: Site) {
  const session = eligibleSession(a, site);
  return !!session && listing(site, session).dates.length > 0;
}

function release(pane: ImagePane) {
  if (pane.canvas) pane.canvas.width = pane.canvas.height = 0;
  pane.canvas = undefined;
}

export function releaseAtlasImages(a: AtlasState) {
  const state = reviews.get(a);
  if (state) {
    state.panes.forEach(release);
    state.panes = [];
    state.support = undefined;
  }
}

export function clearAtlasImagery(a: AtlasState) {
  const state = reviews.get(a);
  if (state) listings.delete(state.session);
  releaseAtlasImages(a);
  reviews.delete(a);
  resetArea(a);
}

export function imageReview(a: AtlasState) {
  const state = reviews.get(a);
  if (!state) return;
  if (eligibleSession(a, state.site) === state.session) return state;
  clearAtlasImagery(a);
  return undefined;
}

export const atlasImagery = (a: AtlasState): boolean => !!imageReview(a);

export function startAtlasImagery(a: AtlasState, site: Site) {
  clearAtlasImagery(a);
  const session = eligibleSession(a, site);
  if (!session) return;
  const list = listing(site, session);
  if (!list.dates.length) return;
  const { acquisition, date, collection } = session.preference;
  const selected = acquisition && session.items.find((item) => item.id === acquisition);
  // A day with only one tile has no separate acquisition row.
  let preferred = acquisition
    ? list.dates.findIndex(({ preference: p }) => p.acquisition === acquisition && (!date || p.date === date))
    : -1;
  if (preferred < 0) {
    const day = date ?? (selected && selected.date);
    const edition = collection ?? (selected && selected.collection);
    preferred = list.dates.findIndex(
      ({ preference: p }) => !!((day && p.date === day) || (edition && p.collection === edition)),
    );
  }
  const review: ImageryReview = {
    ...list,
    session,
    index: Math.max(0, preferred),
    pin: -1,
    split: 50,
    quality: false,
    footprints: false,
    opacity: 100,
    playing: false,
    panes: [],
  };
  reviews.set(a, review);
  return review;
}

export function syncAtlasImagery(a: AtlasState, site: Site): void {
  const state = reviews.get(a);
  if (!state) return;
  if (state.site !== site || eligibleSession(a, site) !== state.session) return clearAtlasImagery(a);
  if (state.version === state.session.version) return;
  const next = listing(site, state.session);
  const locate = (index: number) => next.dates.findIndex((d) => d.key === state.dates[index]?.key);
  const index = locate(state.index),
    pin = locate(state.pin);
  if (index < 0 || (state.pin >= 0 && pin < 0)) return clearAtlasImagery(a);
  releaseAtlasImages(a);
  Object.assign(state, next, { index, pin, playing: false });
}

function buildPane(state: ImageryReview, date: Acquisition): ImagePane {
  const {
    inside,
    display: { visible, partial, x },
    session: {
      items,
      grid: { columns },
    },
  } = state;
  const choice = chooseImagery(items, inside, { priority: "detail", ...date.preference });
  // A divider can reveal only part of a multi-source day. Track each source's
  // visible span once, so dragging it never scans or decodes another image.
  const span = () => ({ first: Infinity, last: -Infinity });
  const contributors = items.map((item) => ({ item, ...span() }));
  const gap = span(),
    fallback = span();
  function include(row: Span, first: number, last: number) {
    row.first = Math.min(row.first, first);
    row.last = Math.max(row.last, last);
  }
  for (let i = 0, edge = 0; i < visible.length; i++) {
    if (!visible[i]) continue;
    const clipped = visible[i] === clippedCell, col = i % columns;
    const first = clipped ? partial[edge++] : x[col];
    const last = clipped ? partial[edge++] : x[col + 1];
    include(contributors[choice.source[i]] ?? gap, first, last);
    if (choice.fallback[i]) include(fallback, first, last);
  }
  return { date, choice, contributors: contributors.filter((row) => row.last > row.first), gap, fallback };
}

export function imagePair(a: AtlasState): ImagePane[] {
  const state = imageReview(a);
  if (!state) return [];
  const dates = (state.pin < 0 ? [state.index] : [state.pin, state.index]).map((i) => state.dates[i]);
  const { panes } = state;
  if (panes.length === dates.length && panes.every((p, i) => p.date === dates[i])) return panes;
  for (const pane of panes) if (!dates.includes(pane.date)) release(pane);
  const next: ImagePane[] = [];
  for (const date of dates)
    next.push([...panes, ...next].find((p) => p.date === date) ?? buildPane(state, date));
  state.support = undefined;
  return (state.panes = next);
}

export function imagePasses(a: AtlasState) {
  const state = imageReview(a);
  if (!state?.opacity) return [];
  const b = state.display.extent;
  const split = b.left + (b.width * state.split) / 100;
  return imagePair(a).flatMap((pane, i, all) => {
    const side = all.length === 1 ? "" : i ? "Right" : "Left";
    if ((side === "Left" && !state.split) || (side === "Right" && state.split === 100)) return [];
    const visible = ({ first, last }: Span) =>
      side === "Left" ? first < split : side === "Right" ? last > split : last > first;
    const sources = pane.contributors.filter(visible).map((x) => x.item);
    return [{ pane, side, sources, split, gap: visible(pane.gap), fallback: visible(pane.fallback) }];
  });
}

export function atlasImageryCredit(a: AtlasState): string {
  return [...new Set(imagePasses(a).flatMap(({ sources }) => sources.map((s) => s.credit)))].join(" · ");
}

export function imageSupport(a: AtlasState): Support | undefined {
  const state = imageReview(a);
  if (!state) return;
  const panes = imagePair(a),
    box = areaBox(a);
  if (state.support && state.support.box === box) return state.support.result;
  const mask = box ? fieldMask(state.site, state.session.grid, box) : state.inside;
  const valid = panes.map(() => 0);
  let total = 0,
    common = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    total++;
    let n = 0;
    for (let j = 0; j < panes.length; j++)
      if (panes[j].choice.source[i] !== 255) {
        n++;
        valid[j]++;
      }
    if (n === panes.length) common++;
  }
  const result = { total, valid, common };
  state.support = { box, result };
  return result;
}

export function imageAt(review: ImageryReview, pane: ImagePane, [x, y]: XY) {
  const {
    items,
    grid: { columns, rows },
    context: {
      dataset: { width, height },
    },
  } = review.session;
  if (!(x >= 0 && x < width && y >= 0 && y < height)) return "Outside the image.";
  const index = Math.floor((y / height) * rows) * columns + Math.floor((x / width) * columns);
  return imageryProbe(items, pane.choice, index, pane.date.preference);
}
