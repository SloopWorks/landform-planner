import { fusionCellCenter, prepareFusion, refineFusion, type Fusion } from "./fusion.ts";
import { contains, emptyEdits, type Site, type Edits, type Evidence } from "./model.ts";
import { terrainProbe } from "./terrain-model.ts";
import { geologyAt } from "./geology.ts";
import {
  desktopOrigin,
  visionJob,
  report,
  verifiedReport,
  checkPrediction,
  type VisionJob,
  type Report,
} from "./vision-contract.ts";
import type { Inference } from "./inference.ts";
import type { XY } from "./types.ts";
import { maskedPixels } from "./vision-inspect.ts";
import { example } from "./study-review.ts";
import type { AtlasLayer } from "../shared/providers/atlas-contract.ts";
import { captureReviewFacts } from "./vision-atlas.ts";

export interface OnlineResult {
  report: Report;
  kind: "example" | "desktop" | "file";
  source: string;
  spacingFt: number;
  rgba: Uint8Array;
  points: XY[];
  refined: Inference;
}
const label = (s?: string | null) =>
  s
    ?.replace(/[^\p{L}\p{N} ,.()/'-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 90) || null;
const round = (v?: number | null) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
function catalog<T>(library: T[], row: T) {
  const n = library.findIndex((a) => JSON.stringify(a) === JSON.stringify(row));
  return n < 0 ? library.push(row) - 1 : n;
}
export function assembleJob(fusion: Fusion, data: Evidence): VisionJob {
  fusion.checkImage();
  const soils: VisionJob["soils"] = [],
    rocks: VisionJob["rocks"] = [];
  const { columns, rows, image, cellFeet } = fusion.request;
  const cells = fusion.request.cells.map(({ id, ndvi, heightFt, map }) => {
    const p = fusionCellCenter(fusion, id);
    const t = data.terrain && terrainProbe(data.terrain, ...p);
    const s = data.soils.units.find((u) => contains(p, u.rings));
    const g = data.geology && geologyAt(data.geology, p);
    const cover = data.cover;
    const soil = s
      ? catalog(soils, {
          group: label(s.hsg),
          drainage: label(s.drainage),
          topTexture: label(s.horizons[0]?.texture),
          ksatUmS: s.horizons[0]?.ksat ?? null,
          waterTableCm: s.waterTableCm,
          restrictionCm: s.restrictionCm ?? null,
        })
      : null;
    const rock = g
      ? catalog(rocks, { lithology: label(g.lithology || g.material), age: label(g.age) })
      : null;
    const feature = cover.buildings.some((b) => contains(p, b.rings))
      ? "roof"
      : cover.parking?.some((b) => contains(p, b))
        ? "parking"
        : cover.water?.some((b) => contains(p, b))
          ? "water"
          : null;
    return {
      id,
      ndvi: round(ndvi),
      heightFt: round(heightFt),
      map,
      soil,
      rock,
      feature,
      slope: round(t?.slopePct),
      relativeFt: round(t?.farTpiFt),
      wetness: round(t?.wetness),
      landform: label(t?.landform),
      edge: t?.partial ?? null,
    };
  });
  const result = visionJob.safeParse({
    version: 1,
    columns,
    rows,
    cellFeet,
    image,
    terrainFeet: round(data.terrain?.spacingFt),
    soils,
    rocks,
    cells,
  });
  if (!result.success)
    throw Error("The image, cell grid or evidence does not meet the review limits. Try a smaller area.");
  return result.data;
}

export function canReplay(site: Site, e: Evidence) {
  const host = globalThis as unknown as { LandformTransou?: Site["dataset"] };
  return (
    !!e.photo &&
    !!site.dataset &&
    site.dataset === host.LandformTransou &&
    JSON.stringify(site.dataset.studyArea) === JSON.stringify(site.boundary)
  );
}
function openDesk(job: VisionJob, signal: AbortSignal, checkReview: () => void): Promise<unknown> {
  signal.throwIfAborted();
  checkReview();
  const popup = window.open(
    desktopOrigin + "/#" + encodeURIComponent(location.origin),
    "_blank",
    "popup,width=640,height=820",
  );
  if (!popup) throw Error("Allow the local review window, or export a job to review on another computer.");
  return new Promise((resolve, reject) => {
    let sent = false,
      done = false;
    const finish = (fail?: string, value?: unknown) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      clearTimeout(connect);
      window.removeEventListener("message", receive);
      signal.removeEventListener("abort", abort);
      if (fail) reject(Error(fail));
      else resolve(value);
    };
    const abort = () => {
      popup.postMessage({ type: "landform-cancel" }, desktopOrigin);
      finish("Canceled.");
    };
    const receive = (event: MessageEvent) => {
      if (event.source !== popup || event.origin !== desktopOrigin) return;
      if (event.data?.type === "landform-ready" && !sent) {
        // Either the image or a contributing layer can change while the companion starts.
        try {
          checkReview();
        } catch {
          return abort();
        }
        sent = true;
        clearTimeout(connect);
        popup.postMessage({ type: "landform-grid", job }, desktopOrigin);
      } else if (sent && event.data?.type === "landform-result") finish(undefined, event.data.report);
    };
    const timer = setInterval(() => {
      if (popup.closed) finish("The local review window closed. The prepared grid is still available.");
    }, 500);
    const connect = setTimeout(() => {
      popup.close();
      finish("Start the Landform reviewer on this computer and reconnect, or export the job.");
    }, 8000);
    window.addEventListener("message", receive);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export class VisionSession {
  prepared?: { fusion: Fusion; job: VisionJob; optionalFacts?: VisionJob["atlas"] };
  progress = "";
  error = "";
  controller?: AbortController;
  private summaries?: ReturnType<typeof captureReviewFacts>;
  reset() {
    this.prepared = undefined;
    this.cancel();
  }
  cancel() {
    this.controller?.abort();
    this.controller = undefined;
    this.progress = this.error = "";
    if (!this.prepared) this.summaries = undefined;
  }
  private checkReview(site?: Site) {
    this.prepared?.fusion.checkImage(site);
    this.summaries?.check();
  }
  discardStale(site?: Site) {
    try {
      this.checkReview(site);
      return false;
    } catch {
      this.reset();
      return true;
    }
  }
  download() {
    if (!this.prepared || this.discardStale()) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(this.prepared.job)], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "landform-job.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  async handle(
    action: string,
    site: Site,
    e: Evidence,
    edits: Edits,
    probe: XY,
    refresh: (next?: OnlineResult) => void,
    file?: File,
    eligibleLayers: () => readonly AtlasLayer[] = () => [],
  ) {
    if (this.controller) return;
    if (this.discardStale(site)) return refresh();
    if (action === "atlas") {
      const current = this.prepared;
      if (!current?.optionalFacts?.length) return;
      const { atlas, ...base } = current.job;
      // Replacing the prepared job also changes the digest used to bind any
      // imported result. Neither the captured image nor the layers are edited.
      current.job = atlas ? base : { ...base, atlas: current.optionalFacts };
      this.error = "";
      refresh();
      return;
    }
    const job = (this.controller = new AbortController()),
      { signal } = job;
    this.error = "";
    const status = (s: string) => {
      signal.throwIfAborted();
      this.checkReview(site);
      this.progress = s;
      refresh();
    };
    try {
      const sample = action === "example";
      if (sample && (!canReplay(site, e) || edits.patches.length))
        throw Error("Open the original Transou study to load this review.");
      let prepared = this.prepared;
      if (action === "prepare" || action === "focus" || sample) {
        this.prepared = undefined;
        this.summaries = sample ? undefined : captureReviewFacts(eligibleLayers);
        status("Aligning imagery, terrain and survey data…");
        const fusion = await prepareFusion(
          site,
          e,
          sample ? emptyEdits() : edits,
          signal,
          action === "focus" ? probe : undefined,
          sample,
        );
        signal.throwIfAborted();
        this.summaries?.check();
        prepared = { fusion, job: assembleJob(fusion, e), optionalFacts: this.summaries?.facts };
        if (!sample) {
          this.prepared = prepared;
          return;
        }
      }
      if (!prepared) throw Error("Prepare an image first.");
      let result: Report;
      if (sample) {
        // The embedded reference is packaged at build time. JPEG encoders differ between browsers.
        result = report.parse(example);
        checkPrediction(result.prediction, prepared.job);
      } else {
        let raw: unknown;
        if (action === "connect") {
          status("Confirm the image in the local review window. Keep this tab open.");
          raw = await openDesk(prepared.job, signal, () => this.checkReview(site));
        } else {
          if (!file || file.size > 100000) throw Error("Choose a result JSON file under 100 KB.");
          raw = JSON.parse(await file.text());
        }
        signal.throwIfAborted();
        this.checkReview(site);
        result = await verifiedReport(raw, prepared.job);
      }
      status("Refining boundaries from source pixels…");
      const { fusion } = prepared;
      const refined = await refineFusion(fusion, result.prediction.labels, signal);
      signal.throwIfAborted();
      fusion.checkImage(site);
      this.summaries?.check();
      this.prepared = undefined;
      const { width, height, columns, rows } = fusion.frame;
      refresh({
        report: result,
        kind: sample ? "example" : file ? "file" : "desktop",
        source: fusion.source,
        rgba: maskedPixels(fusion),
        spacingFt: Math.max(width / columns, height / rows),
        refined,
        points: result.prediction.checks.map((c) => fusionCellCenter(fusion, c.id)),
      });
    } catch (e) {
      if (!signal.aborted)
        this.error =
          e instanceof SyntaxError
            ? "Choose a JSON result from the local reviewer."
            : e instanceof Error
              ? e.message
              : "Unable to review this grid.";
    } finally {
      if (this.controller === job) {
        this.controller = undefined;
        this.progress = "";
        this.discardStale(site);
        if (!this.prepared) this.summaries = undefined;
        refresh();
      }
    }
  }
}
