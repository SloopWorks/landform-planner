import { classificationLabel, loadGlobalImagery, mapSatellitePlane } from "../global-terrain.mjs";
import { intersectsImagery } from "../shared/evidence/imagery-grid.ts";
import { imagerySource } from "../shared/sources/imagery.ts";
import { validImageryFrame, type ImageryFrame } from "../shared/providers/imagery-contract.ts";
import { workSlice } from "./cover-work.ts";
import { detailChoice, matchesWindow, observationDay, observationMatches } from "./imagery-choice.ts";
import type { StudyImages } from "./imagery-discovery.ts";
import { observationProbe } from "./imagery-inspect.ts";
import { centers } from "./imagery-projection.ts";
import { clipAerialWindow, decodeAerial } from "./imagery-raster.ts";
import { readPinnedImage } from "./imagery-read.ts";
import type { ImageContributor, ImageryChoice, ImageryContext, ImageryObservation, ImageryPreference, ViewCrop } from "./imagery-types.ts";
import { cropFrame, fieldMask, imageGrid, mapPlane, sampling } from "./imagery-window.ts";

export function stopImageryReads(context: ImageryContext, error: unknown) {
  const e = (context.discovery?.access?.refusal ?? error) as {reason?: string; status?: number};
  if ((e?.reason === "denied" || e?.reason === "retired") && !context.denied) {
    context.denied = e.status ?? 403;
    context.reads?.abort(e);
    context.onDenied?.(context.denied);
  } else if (!context.denied) {
    context.onLimit?.(error);
  }
}

export function contributor(item: ImageryObservation, i: number): ImageContributor {
  const { id, product, label, credit } = item;
  return { id, product, label, credit, date: observationDay(item, i) };
}

function cropResult(
  bounds: number[], grid: ImageryFrame, rgba: Uint8ClampedArray<ArrayBuffer>,
  provenance: Uint16Array, labels:string[], degraded:boolean, contributors:ImageContributor[],
): ViewCrop {
  const { columns, rows } = grid;
  const [left, top, right, bottom] = bounds;
  const image = document.createElement("canvas");
  image.width = columns;
  image.height = rows;
  const ctx = image.getContext("2d");
  if (!ctx) throw Error("No imagery display.");
  ctx.putImageData(new ImageData(rgba,columns,rows),0,0);
  return {
    bounds, image, degraded, contributors, replace:true,
    credits:[...new Set(contributors.map(c => c.credit))],
    close(){ image.width = image.height = 0; },
    // Retain two bytes per texel and a small table, never the decoded inputs.
    sample(x,y) {
      if (!(x >= left && x < right && y >= top && y < bottom)) return "";
      const col = Math.floor((x-left)*columns/(right-left));
      const row = Math.floor((y-top)*rows/(bottom-top));
      return labels[provenance[row*columns+col]] ?? "";
    }
  };
}

async function refine(library:StudyImages, index:number, grid:ImageryFrame, pixels:number, signal:AbortSignal,
  pause: ReturnType<typeof workSlice>) {
  const { context, items } = library;
  const item = items[index];
  const read = library.pins.get(item.id);
  const scene = library.scenes.get(item.id);
  if (read) {
    const delivery = imagerySource(read.delivery);
    const frame = imageGrid(grid,pixels,read.item.native);
    if (!delivery || !validImageryFrame(delivery,frame) || !intersectsImagery(frame,read.item.rings)) return;
    const bytes = await readPinnedImage(read.delivery,frame,[read.item],signal,context.zoom).catch(error => {
      if (error?.status === 409 && !signal.aborted && library.pins.get(item.id) === read)
        library.withdraw(item, "The tile changed or could no longer be verified. Search again to check its replacement.", "zoom");
      throw error;
    });
    if (!bytes) return;
    const decoded = await decodeAerial(bytes,{...read,frame},signal);
    // The original PNG has no epoch. Only an untagged crop can match it.
    if (decoded.epoch !== (item.epoch ?? null)) return;
    return clipAerialWindow(mapPlane(decoded,frame.columns,frame.rows,grid),{...read,frame},grid,pause);
  }
  if (scene) {
    const [lon,lat] = context.frame.toGeographic((grid.west+grid.east)/2,(grid.south+grid.north)/2);
    const { parent, cached } = library.satelliteSamples(item);
    const image = await loadGlobalImagery({
      frame:{...context.frame,...grid,lon,lat}, pixels, scenes:[scene], nativeZoom:true, finalGrid:true, signal, budget:context.zoom,
      overview:{ grid:parent, observations:[cached] },
      onConflict:library.onSceneConflict,
    });
    const data = image?.inspection;
    if (data?.observations[0]?.id === item.id && data.columns === grid.columns && data.rows === grid.rows)
      return data.observations[0];
  }
  return undefined;
}

// Use only previously reviewed pins. A footprint can pass between two
// overview centers, so the old winner map cannot be the coverage mask.
function intersectsWindow(library: StudyImages, item: ImageryObservation, preference: ImageryPreference, grid: ImageryFrame) {
  const pin = library.pins.get(item.id);
  if (!pin) return matchesWindow(item, preference);
  // Without a time filter the tile footprint is enough to schedule a read.
  // Day assignment still uses every intersecting exposure during clipping.
  if (!item.days || (preference.date === undefined && !preference.season))
    return matchesWindow(item, preference) && intersectsImagery(grid, pin.item.rings);
  return pin.exposures.some(e => Number(e.date.slice(0,4)) === pin.item.year
    && matchesWindow(item, preference, [e.date])
    && intersectsImagery(grid, e.rings, pin.item.rings)
    && (pin.confirmations ?? []).every(map => map.some(other =>
      other.date === e.date && intersectsImagery(grid, other.rings, pin.item.rings))));
}

function edgeGrid(library: StudyImages, item: ImageryObservation) {
  const grid = item.overview ? library.clippedOriginal : item.clippedCenters && library.pins.get(item.id)?.frame;
  return grid && {columns:grid.columns,rows:grid.rows,spacing:Math.max(item.native ?? 0, item.delivered)};
}

// A valid source center may have lost its only comparison copy. Reading it
// locally can change the mask at the same pitch without adding any detail.
export function cachedEdgeGrid(library: StudyImages, preference: ImageryPreference) {
  let finest: ReturnType<typeof edgeGrid>;
  for (const item of library.items) {
    const grid = edgeGrid(library,item);
    if (grid && (!finest || grid.spacing < finest.spacing) &&
        intersectsWindow(library,item,preference,library.grid)) finest = grid;
  }
  return finest;
}

export function cachedEdgeSpacing(library: StudyImages, preference: ImageryPreference) {
  return cachedEdgeGrid(library,preference)?.spacing ?? Infinity;
}

export function finestSpacing(
  library: StudyImages, preference: ImageryPreference, selected: ImageryObservation[],
  cached = cachedEdgeSpacing(library, preference),
) {
  const pins = library.items.filter(item => library.pins.has(item.id)
    && item.native && item.native < .99*item.delivered && intersectsWindow(library,item,preference,library.grid));
  return Math.min(cached, ...[...selected, ...pins].map(i => i.native ?? Infinity));
}

async function windowInputs(library: StudyImages, choice: ImageryChoice, preference: ImageryPreference,
  grid: ImageryFrame, bounds: number[], pause: ReturnType<typeof workSlice>) {
  const {context,grid:base,items} = library;
  const [left,top,right,bottom] = bounds;
  const {width,height} = context.dataset;
  const shown = new Set<number>();
  const xStart = Math.floor(left*base.columns/width);
  const xEnd = Math.min(base.columns, Math.ceil(right*base.columns/width));
  const yStart = Math.floor(top*base.rows/height);
  const yEnd = Math.min(base.rows,Math.ceil(bottom*base.rows/height));
  for(let y=yStart; y<yEnd; y++) {
    for(let x=xStart;x<xEnd;x++) shown.add(choice.source[y*base.columns+x]);
  }
  // Compare only competing aerial pins. A tile can be well represented
  // elsewhere yet cross this crop entirely between overview centers.
  function represented(item: ImageryObservation) {
    const rejected = new Uint8Array(256);
    for (let y = yStart; y < yEnd; y++) {
      for (let x = xStart; x < xEnd; x++) {
        const i = y * base.columns + x;
        if (item.rgba[4 * i + 3] !== 255) continue;
        const code = item.days?.index[i] ?? 0;
        if (rejected[code]) continue;
        if (observationMatches(item, i, preference)) return true;
        rejected[code] = 1;
      }
    }
    return false;
  }
  const winners = [...shown].map(i => items[i]);
  const coarse = Math.max(...winners.map(item => item?.native ?? Infinity));
  const datedWinner = winners.some(item => item?.days);
  const inputs = [];
  let masked = Infinity;
  for (const [index,item] of items.entries()) {
    await pause();
    const pin = library.pins.has(item.id);
    if (!intersectsWindow(library,item,preference,grid)) {
      // A magnified overview pixel can reach into the next exposure.
      // Veto that pixel even when the entire window misses the selected day.
      if (pin && shown.has(index)) masked = Math.min(masked, item.native ?? item.delivered);
      continue;
    }
    // A flight day can enter between preview centers, or the winning
    // exposure can have a gap there. Recheck both sides of a sampling tie.
    // If neither side has a flight map, uniform older editions stay cached.
    const flightTie = !preference.date && (item.days || datedWinner) &&
      (item.native === coarse || preference.priority === "recent");
    // Native SCL or colour can change between clear overview centers.
    const target = item.native && item.native < .99*item.delivered && (
      library.scenes.has(item.id) ||
      pin && (shown.has(index) || item.native < coarse || flightTie || !represented(item))
    );
    inputs.push({index,item,target:!!target});
  }
  inputs.sort((a,b) => Number(b.target) - Number(a.target)
    || (a.item.native ?? Infinity) - (b.item.native ?? Infinity) || a.item.id.localeCompare(b.item.id));
  return {inputs,masked};
}

async function cachedWindow(library: StudyImages, item: ImageryObservation, grid: ImageryFrame,
  pause: ReturnType<typeof workSlice>, signal: AbortSignal, localOnly: boolean) {
  const base = library.grid;
  const scene = library.scenes.get(item.id);
  if (localOnly && item.product === "satellite") {
    // A clipped aerial center cannot make an unverified or reduced
    // satellite overview sufficient evidence for a new sample.
    const support = item.support;
    if (!scene?.grid || !support || support.changed || support.nativeColor || item.colorGrid ||
        (base.east-base.west)/base.columns > support.color.dx ||
        (base.north-base.south)/base.rows > support.color.dy) return;
  }
  if (scene) {
    const frame = {...library.context.frame,...grid};
    // Local-only crops must not even fetch a projection worker script.
    const positions = localOnly && scene.epsg !== grid.epsg && grid.columns*grid.rows > 4096
      ? await centers({...grid,target:scene.epsg},frame.toGeographic,signal) : undefined;
    return mapSatellitePlane(item,scene,base,frame,signal,positions);
  }
  const pin = library.pins.get(item.id);
  const prior = item.overview
    ? await library.originalWindow(item,grid,signal).catch(() => { signal.throwIfAborted(); })
    : mapPlane(item,base.columns,base.rows,grid,base,{source:pin?.frame});
  if (!prior) return;
  return pin ? clipAerialWindow(prior,pin,grid,pause,true) : prior;
}

export function zoomRead(library: StudyImages, choice: ImageryChoice, preference: ImageryPreference,
  owner: AbortSignal, displaySpacing = Infinity) {
  return async (bounds:number[],pixels:number,parent:AbortSignal,
    cached?: Pick<ImageryFrame,"columns" | "rows">):Promise<ViewCrop> => {
    const {context} = library;
    const signal = AbortSignal.any([owner,parent,context.signal,...(context.reads ? [context.reads.signal] : [])]);
    signal.throwIfAborted();
    if (context.denied) throw context.zoom.stopped ?? Error("Access ended.");
    const localOnly = cached !== undefined;
    const grid = cropFrame(localOnly ? library.grid : context.frame,bounds,pixels,0.05,cached);
    if (!grid) throw Error("Invalid imagery window.");
    const pause = workSlice(signal);
    const {inputs, masked} = await windowInputs(library,choice,preference,grid,bounds,pause);
    // All parts of a split display share one pitch. An adjacent flight can
    // set it even where this part contains only coarser imagery. Evaluate
    // masks here so the renderer never has to move their edges by resizing.
    const pitch = localOnly ? sampling(grid) : Math.min(masked, inputs.length ? displaySpacing : Infinity,
      ...inputs.map(i => i.target ? i.item.native! : edgeGrid(library,i.item)?.spacing ?? Infinity));
    if (!Number.isFinite(pitch)) return {bounds};
    const window = localOnly ? grid : imageGrid(grid,pixels,pitch);
    const {columns,rows} = window;
    if (Math.min(columns,rows)<2) return {bounds};
    const step = sampling(window);
    const select = detailChoice(fieldMask(context.site,window,undefined,bounds),preference);
    const size = columns*rows, provenance = new Uint16Array(size);
    const labels = ["No eligible sample here."], contributors: ImageContributor[] = [];
    const coarser = [false], alternatives = [0];
    const rgba = new Uint8ClampedArray(size*4), packed = new Uint32Array(rgba.buffer);
    let failed = false;
    for (const {index,item,target} of inputs) {
      await pause();
      let plane: ImageryObservation | undefined;
      let unavailable = false;
      // A native-pitch scene may still have to be checked on a finer
      // aerial grid whose centers do not coincide with the scene grid.
      if (!localOnly && (target || library.scenes.has(item.id)) && step < item.delivered*.99) {
        try {
          if (!context.zoom.stopped) plane = await refine(library,index,window,pixels,signal,pause);
        } catch(error) {
          signal.throwIfAborted();
          if (context.zoom.stopped) stopImageryReads(context,error);
          if (context.denied) throw error;
          if (library.items[index] !== item) throw new DOMException("The tile changed.", "AbortError");
        }
        signal.throwIfAborted();
        if (!plane || plane.overview) unavailable = failed = true;
      }
      // A fresh plane's NoData is authoritative. On outage, recheck each
      // cached center against the actual footprint and exposure seam.
      const source = plane ?? await cachedWindow(library,item,window,pause,signal,localOnly);
      await pause();
      if (!source) {
        failed = true;
        continue;
      }
      const samples = new Uint32Array(source.rgba.buffer,source.rgba.byteOffset,size);
      if (source.classes) {
        const gaps = new Uint16Array(256);
        for (let i=0; i<size; i++) {
          const code = source.classes[i];
          if (provenance[i] || code === 255 || source.rgba[4*i+3]) continue;
          gaps[code] ||= labels.push("No clear sample · " + source.date + " UTC · " +
            classificationLabel(code) + " · " + source.id) - 1;
          provenance[i] = gaps[code];
        }
      }
      const codes = new Uint16Array(256);
      select.add(source,i => {
        const code = source.classes?.[i] ?? source.days?.index[i] ?? 0;
        let key = codes[code];
        if (!key) {
          const fallback = unavailable ? {...source,overview:true} : source;
          key = labels.push(observationProbe(fallback,i,unavailable))-1;
          alternatives[key] = labels.push(observationProbe(fallback,i,true))-1;
          contributors[key] = contributor(source,i);
          if (unavailable) contributors[key].fallback = true;
          coarser[key] = source.native === null || Math.max(source.native, source.delivered) > step*1.001;
          codes[code]=key;
        }
        provenance[i]=key;
        packed[i]=samples[i];
      });
    }
    await pause();
    const fallback = select.finish();
    const used = new Uint8Array(labels.length);
    for (let i=0; i<size; i++) {
      const key = provenance[i];
      if (!key || !packed[i]) continue;
      used[key]=1;
      if (fallback[i]) {
        provenance[i] = alternatives[key];
        contributors[key].fallback = true;
      }
    }
    if (failed && !localOnly) context.onLimit?.(context.zoom.stopped ?? Error("Detail unavailable here."));
    const degraded = failed || used.some((present,key) => present && coarser[key]);
    const visible = contributors.filter((_,key) => used[key]);
    return cropResult(bounds,window,rgba,provenance,labels,degraded,visible);
  };
}
