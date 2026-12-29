import type { ARPath } from "../shared/ar-contract.ts";
import type { FlowPath } from "./flow-network.ts";
import { along, clamp, distance, look, raise, type Sample } from "./ar-math.ts";

interface Reach {
  /** Signed plan distance to the end of the source network, in feet. */
  start: number;
  width: number;
  partial: boolean;
  /** Peak contributing area of the source reach, in acres. */
  acres: number;
  area: string;
  /** Visible fragment length and signed fall, in feet. */
  length: number;
  drop: number;
}

// Keep per-vertex display state out of saved and shared scenes. Project and
// headset users still get the modeled maximum and edge warning in the label.
const reaches = new WeakMap<ARPath, Reach>();
export const runoff = (path?: ARPath) => path && reaches.get(path);

export function registerRunoff(source: FlowPath, fragments: ARPath[], area: string) {
  // The clipper preserves order. Recover each fragment's original station so
  // that omitting unsupported ground never shortens the pulse's travel time.
  let i = 1,
    station = source.start;
  for (const path of fragments) {
    const first = path.points[0];
    let start: number | undefined;
    while (i < source.points.length) {
      const [x, y] = source.points[i - 1],
        [u, v] = source.points[i];
      const len = Math.hypot(u - x, v - y);
      const offset = Math.hypot(first[0] - x, first[1] - y);
      if (Math.abs(len - offset - Math.hypot(first[0] - u, first[1] - v)) < 1e-6) {
        start = station + offset;
        break;
      }
      station += len;
      i++;
    }
    if (start === undefined) continue;
    let length = 0;
    for (let k = 1; k < path.points.length; k++) length += distance(path.points[k - 1], path.points[k]);
    reaches.set(path, {
      start,
      length,
      area,
      drop: first[2] - path.points.at(-1)![2],
      width: source.width,
      partial: source.partial,
      acres: source.acres,
    });
  }
}

// Prefer a long, legible reach with a large contributing area for first use.
export function featuredReach(paths: ARPath[]) {
  let best: ARPath | undefined,
    score = 0;
  for (const path of paths) {
    const reach = runoff(path);
    if (!reach) continue;
    const value = reach.length * (0.2 + reach.width);
    if (value > score) {
      score = value;
      best = path;
    }
  }
  return best;
}

/** Discrete, user-selected viewpoints. Never move either field reference or
 * extrapolate through an omitted section. Keep the camera beside the trace. */
export function downstreamView(path: ARPath, sample: Sample, lift: number, stop: number) {
  const reach = runoff(path);
  if (!reach || stop < 0 || stop >= stopCount(reach)) return;
  const f = stop / stopCount(reach);
  const at = along(path, f);
  const target = along(path, f + Math.min(0.4, 32 / reach.length));
  const d = distance(at, target);
  if (!d) return;
  const lateral = clamp(0.21 * d, 2, 8);
  for (const offset of [lateral, -lateral, 0]) {
    const origin = sample(
      at[0] + (offset * (target[1] - at[1])) / d,
      at[1] - (offset * (target[0] - at[0])) / d,
    );
    if (origin) return { origin, lift, ...look(raise(origin, lift), target) };
  }
  return undefined;
}

export function stopCount(reach: Reach) {
  return clamp(Math.ceil(reach.length / 45), 1, 5);
}

export function flowClock(reducedMotion = false) {
  let phase = 0,
    previous: number | undefined;
  return {
    playing: !reducedMotion,
    speed: 1,
    toggle() {
      this.playing = !this.playing;
      previous = undefined;
    },
    faster() {
      this.speed = this.speed === 2 ? 0.5 : this.speed * 2;
    },
    tick(ms: number, active = true) {
      if (active && this.playing && previous !== undefined)
        phase = (phase + 0.00052 * this.speed * clamp(ms - previous, 0, 150)) % 1;
      previous = active && this.playing ? ms : undefined;
      return phase;
    },
  };
}
export type FlowClock = ReturnType<typeof flowClock>;

// Share the crest, tapered wake and focused banks between handheld and stereo
// strokes. Carry only a local phase through mediump perspective interpolation.
export const streamVertex = `
attribute vec2 travel;
uniform float spacing;
varying mediump vec2 pulse;
void current(float t,float side){
  pulse = travel.y>0. ? vec2(fract(travel.x/spacing)+travel.y*t/spacing,side) : vec2(-1.,0.);
}`;
export const streamFragment = `
varying mediump vec2 pulse;
uniform float phase;
vec3 currentColor(vec3 base){
  if(pulse.x<0.)return base;
  float side=abs(pulse.y);
  float behind=fract(phase - pulse.x + .18) - .18;
  float front=behind - .093*side;
  float bow=smoothstep(-.027,.004,front)*(1.-smoothstep(.044,.095,front));
  float wake=smoothstep(-.07,.04,front)*(1.-smoothstep(.05,.45,behind+.18*side));
  float core=1.-smoothstep(.05,.68,side);
  bool selected=base.r>.9 && base.b<.55;
  vec3 tint=selected?vec3(.025,.67,.98):base;
  vec3 water=mix(tint*.68,tint,.47+.53*core);
  water=mix(water,vec3(.04,.99,1.),max(wake,.26*core));
  water = mix(water,vec3(1.),max(bow,wake*core*.77));
  return selected?mix(water,base,smoothstep(.49,.68,side)):water;
}`;
