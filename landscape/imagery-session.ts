import { sentinelCredit } from "./imagery-credit.ts";
import { imagerySource } from "../shared/sources/imagery.ts";
import { chooseImagery, hasImageryFilter, maxObservations } from "./imagery-choice.ts";
import { StudyImages, type Period } from "./imagery-discovery.ts";
import { imageryProbe, paintedImage, tileDate } from "./imagery-inspect.ts";
import { sampleAxis } from "./imagery-sampling.ts";
import type {
  ImageContributor, ImageryChoice, ImageryContext, ImageryPreference, ImageryView,
} from "./imagery-types.ts";
import { fieldMask, sampling } from "./imagery-window.ts";
import { cachedEdgeGrid, contributor, finestSpacing, stopImageryReads, zoomRead } from "./imagery-zoom.ts";
import type { Dataset } from "./model.ts";
import { ncAnalysisWindow, readNcAnalysis, type NcAnalysis } from "./nc-imagery.ts";

const sessions = new WeakMap<Dataset,ImagerySession>();
const previews = new WeakMap<Dataset,ImageryView>();
type Change = "status" | "paint" | "library" | "revoked";
type Update = (change:Change) => void;
export const imagerySession = (dataset?:Dataset) => dataset && sessions.get(dataset);
export const imageryView = (dataset?:Dataset) => dataset && (sessions.get(dataset)?.view ?? previews.get(dataset));

const neutral = (label:string):ImageryView => ({
  label,url:null,credit:"",imagerySpacing:null,overviewImagerySpacing:null,
});
export function previewImagery(dataset:Dataset, first?:{url:string;credit:string;date:string}) {
  previews.delete(dataset);
  if(first && dataset.live && !dataset.localImport && !sessions.has(dataset))
    previews.set(dataset,{...neutral("Sentinel-2 · "+first.date),url:first.url,credit:first.credit});
}

export function beginImagery(context: ImageryContext, update: Update) {
  const {site,dataset,signal} = context;
  if(!dataset.live || site.privateProject || dataset.localImport || dataset.proposedGrade ||
     site.dataset !== dataset || signal.aborted || globalThis.location?.protocol==="file:")
    throw Error("An active live study is required.");
  previews.delete(dataset);
  sessions.get(dataset)?.dispose();
  const session = new ImagerySession(context,update);
  sessions.set(dataset,session);
  return session;
}

function localAnalysis(image:NcAnalysis):ImageryView {
  // A small outline can still contain 1,024 distinct columns. Keep the
  // probe grid intact and place its outer edges in each renderer.
  const {frame, credit} = image;
  const canvas=document.createElement("canvas");
  canvas.width=frame.columns;
  canvas.height=frame.rows;
  const ctx=canvas.getContext("2d");
  if(!ctx) throw Error("Analysis display unavailable.");
  ctx.putImageData(new ImageData(new Uint8ClampedArray(image.paint()),frame.columns,frame.rows),0,0);
  return {...neutral("Relative greenness · "+image.year+" · uncalibrated"),url:canvas.toDataURL("image/png"),credit,frame};
}

function failure(error:unknown, operation:"lookup" | "zoom" = "lookup"){
  const e=error as { reason?:string; code?:string; name?:string; retryAt?:number };
  if(e.retryAt || e.reason==="throttled") return "Request limit reached. Loaded images remain available.";
  if(e.code==="raster-limit" || e.reason==="oversize") return "Image budget reached. More may exist.";
  if(e.code==="raster-grid") return "The image grid could not be verified.";
  if(e.name==="TimeoutError") return operation==="zoom"
    ? "Zoom time limit reached. Check the detail at the probe."
    : "Search time limit reached. More may exist.";
  return operation==="zoom"
    ? "Some zoom detail was unavailable. Inspect a point to check for fallback or gaps."
    : "This imagery lookup was unavailable. Try another period or use a loaded view.";
}

export class ImagerySession {
  readonly context:ImageryContext;
  private readonly library:StudyImages;
  private readonly inside:Uint8Array;
  private readonly update:Update;
  private readonly lifetime=new AbortController();
  private selected=new AbortController();
  private pending?:AbortController;
  private displayed?: { version:number; pins:number; original:boolean; analysis?:NcAnalysis };
  preparing:boolean;
  busy="";
  notice="";
  original=false;
  preference:ImageryPreference={priority:"detail"};
  choice:ImageryChoice;
  view?:ImageryView;
  analysis?:NcAnalysis;

  constructor(context:ImageryContext,update:Update) {
    this.context=context;
    this.update=update;
    this.preparing=!!(context.satellite || context.dataset.aerial);
    this.library=new StudyImages(context);
    this.library.onEvidenceChange=()=>{
      if (this.active) {
        this.notice=this.library.correction;
        this.paint("library");
      }
    };
    this.inside=fieldMask(context.site,this.grid);
    this.choice=chooseImagery(this.items,this.inside,this.preference);
    const analysis=imagerySource("nc-rgbn");
    if(analysis && ncAnalysisWindow(context)) this.targets.push(analysis);
    context.signal.addEventListener("abort",this.dispose,{once:true});
    context.onDenied=this.revoke;
    context.onSceneConflict=this.library.onSceneConflict;
    context.onOriginalConflict=this.library.onOriginalConflict;
    context.onLimit=error=>{
      if(!this.active) return;
      this.notice=failure(error,"zoom");
      this.update("status");
    };
  }

  get targets(){return this.library.targets;}
  get items(){return this.library.items;}
  // A corrected catalog needs a fresh version even if it loses every item.
  get version(){return this.library.evidenceChanges * (maxObservations + 1) + this.items.length;}
  get grid(){return this.library.grid;}
  get reports(){return this.library.reports;}
  get mappedDays(){return this.library.mappedDays;}
  // The map can show additional flights outside the study. Count days
  // against the same outline mask as the preview's coverage percentages.
  previewFlightDays(index: number) {
    const { days } = this.items[index];
    const { source } = this.choice;
    const dates = new Set<string>();
    if (days) {
      for (let i = 0; i < source.length; i++)
        if (this.inside[i] && source[i] === index)
          dates.add(days.labels[days.index[i] - 1] ?? "Unknown day");
    }
    return [...dates].sort();
  }
  get analysisVisible(){
    const p=this.preference;
    return !this.original && this.analysis && p.priority==="analysis" && !hasImageryFilter(p) ? this.analysis : undefined;
  }
  private get active(){
    return !this.context.site.privateProject && !this.context.denied && !this.lifetime.signal.aborted && !this.context.signal.aborted;
  }

  private clearAnalysis() {
    this.analysis?.dispose();
    this.analysis=undefined;
    this.library.analysisBytes=0;
  }

  // An edited outline changes the denominator, never the registered frame.
  // Do not transfer a reviewed analysis window to a replacement outline.
  setSite(site:ImageryContext["site"]) {
    if(!this.active || site.dataset!==this.context.dataset || site.privateProject) return;
    if(site.boundary===this.context.site.boundary)return;
    this.cancel();
    this.context.site=site;
    this.inside.set(fieldMask(site,this.grid));
    this.clearAnalysis();
    const i=this.targets.findIndex(t=>t.id==="nc-rgbn");
    if(i>=0)this.targets.splice(i,1);
    const source=imagerySource("nc-rgbn");
    if(source && ncAnalysisWindow(this.context))this.targets.push(source);
    this.paint("library");
  }

  async ready() {
    if(this.context.denied) return this.revoke(this.context.denied);
    if(!this.active) return;
    try{
      const signal = this.context.reads
        ? AbortSignal.any([this.lifetime.signal,this.context.reads.signal])
        : this.lifetime.signal;
      await this.library.addOriginal(signal);
    } catch {
      if(this.active) this.notice="The original is available separately.";
    } finally {
      this.preparing=false;
    }
    if(!this.active)return;
    this.paint("library");
    if(this.context.overviewService==="usgs-naip") await this.search("usgs-naip",undefined,true);
  }

  private revoke = (status:number) => {
    if(this.lifetime.signal.aborted || this.context.signal.aborted) return;
    this.context.denied=status;
    this.pending?.abort();
    this.selected.abort();
    this.library.clear();
    this.context.satellite=undefined;
    this.context.satelliteNotice=undefined;
    this.clearAnalysis();
    this.displayed=undefined;
    this.choice=chooseImagery([],this.inside,this.preference);
    this.view=neutral("Access ended");
    this.busy="";
    this.notice=status===401 ? "Live session expired." : status===410 ?
      "This source is no longer available. Access ended." : "Provider declined this request or access ended.";
    this.update("revoked");
  };

  dispose = () => {
    if(this.lifetime.signal.aborted) return;
    this.lifetime.abort();
    this.selected.abort();
    this.pending?.abort();
    const {context}=this;
    context.signal.removeEventListener("abort",this.dispose);
    context.onDenied=context.onLimit=context.onSceneConflict=context.onOriginalConflict=undefined;
    context.overviewRecords=undefined;
    context.satellite=undefined;
    context.satelliteNotice=undefined;
    context.reads?.abort();
    this.library.clear();
    this.clearAnalysis();
    this.displayed=undefined;
    this.view=undefined;
    this.busy="";
    sessions.delete(context.dataset);
  };

  async search(id:string,period?:Period,automatic=false) {
    // Four-band analysis takes a separate path below and always needs review.
    if(automatic && id!=="usgs-naip") return;
    if(!this.active || this.preparing || this.pending || !this.targets.some(t=>t.id===id)) return;
    const {context}=this;
    const controller=this.pending=new AbortController();
    const deadline=automatic && context.initialSignal ? context.initialSignal : AbortSignal.timeout(35_000);
    const signal=AbortSignal.any([controller.signal,this.lifetime.signal,context.signal,deadline]);
    const count=this.items.length, changes=this.library.evidenceChanges;
    this.busy=id;
    this.notice="Checking "+this.targets.find(t=>t.id===id)!.label+"…";
    this.update("status");
    try {
      if (id==="nc-rgbn") {
        const frame=ncAnalysisWindow(context);
        if(!frame || frame.columns*frame.rows*4>this.library.remainingBytes+(this.analysis?.bytes??0)) {
          this.notice="No room for a four-band window in this study.";
          return;
        }
        const requested = this.preference;
        const image=await readNcAnalysis(context,signal,undefined,pins=>{
          if (this.analysis && this.analysis.pins!==pins) {
            this.clearAnalysis();
            this.paint("library");
          }
        });
        signal.throwIfAborted();
        if(image){
          this.clearAnalysis();
          this.analysis=image;
          this.library.analysisBytes=image.bytes;
          // Each local selection gets a fresh preference. Keep a completed
          // window for later even when the user has moved on during decode.
          if (this.preference === requested) {
            this.original = false;
            this.preference = { priority: "analysis" };
          }
          this.notice = this.analysisVisible
            ? image.source + " · Relative greenness only. Uncalibrated."
            : "Four-band window loaded. Your selection is unchanged. Choose Best available coverage and Scientific analysis to view it.";
        } else {
          this.clearAnalysis();
          this.notice="No compatible four-band coverage for this area.";
        }
      } else {
        await this.library.load(id,signal,period,automatic);
        signal.throwIfAborted();
        const added=this.items.length-count;
        this.notice=this.library.evidenceChanges!==changes ? this.library.correction :
          added ? "Loaded "+added+(added===1?" observation.":" observations.") :
            (this.reports.at(-1) ?? "No new observations.");
        // Original overview can be selected while its first mask is
        // decoding. Automatic discovery may fill the library in the
        // background, but only a reviewed lookup can reopen the preview.
        if (added > 0 && !automatic) this.original = false;
      }
    } catch(error) {
      if(!this.active || this.pending!==controller) return;
      if(context.discovery.stopped && id !== "nc-rgbn") stopImageryReads(context,error);
      if (id==="nc-rgbn" && (error as {status?:number})?.status===409) this.clearAnalysis();
      if(this.active) this.notice=failure(error) +
        (id==="nc-rgbn" && this.analysis ? " The previous four-band result is still loaded." : "");
    } finally {
      if(this.pending===controller) {
        this.pending=undefined;
        this.busy="";
        if(this.active) this.finishSearch();
      }
    }
  }

  // A cancelled or unchanged lookup must not discard the settled zoom
  // texture. Binding a new pin can change zoom eligibility on the same
  // overview, even when there are no additional observations.
  private finishSearch() {
    const previous = this.displayed;
    if (previous?.version === this.version && previous.pins === this.library.pins.size &&
        previous.original === this.original && previous.analysis === this.analysisVisible) this.update("status");
    else this.paint("library");
  }

  cancel() {
    if(!this.pending || !this.active) return;
    this.pending.abort();
    this.pending=undefined;
    this.busy="";
    this.notice="Search cancelled. Completed images kept.";
    this.finishSearch();
  }

  select(preference:ImageryPreference) {
    if(!this.active) return;
    this.original=false;
    this.preference={...preference};
    this.notice="";
    this.paint("paint");
  }

  restore() {
    if (!this.active) return;
    this.cancel();
    this.original=true;
    this.preference={priority:"detail"};
    this.notice=this.context.dataset.aerial ? "Original overview restored." : "No original overview. Showing terrain.";
    this.paint("paint");
  }

  probe(x:number,y:number) {
    if(!this.active) return "";
    const {dataset:d,satellite}=this.context;
    if(!(x>=0 && x<d.width && y>=0 && y<d.height)) return "Outside the image.";
    if(this.analysisVisible) return this.analysisVisible.sample(x,y);
    if(this.preference.priority==="analysis") return this.choice.reason;
    if(this.original || !this.view) {
      if(d.aerialClipped && !this.library.hasOriginalSample(x/d.width,y/d.height))
        return "No clear sample · Original coverage no longer verified here.";
      if(satellite) return "Overview pixel · "+satellite.sample(x/d.width,y/d.height);
      if(!d.aerial) return "No original image.";
      if(this.context.overviewAlpha!==true) return "Original image · Local support unknown · " + (d.aerialCredit ?? "No coverage mask");
      if(!this.library.hasOriginalSample(x/d.width,y/d.height)) return "No clear sample.";
      return "Overview pixel · "+tileDate(d.aerialDate)+" · "+(d.aerialCredit || "Clarity unknown");
    }
    const {columns,rows}=this.grid;
    const index=Math.floor(y/d.height*rows)*columns+Math.floor(x/d.width*columns);
    return imageryProbe(this.items,this.choice,index,this.preference);
  }

  // Reuse the immutable starting image only when its day / ID ordering
  // really produced the selected pixels. Equal-day overlaps can rank
  // differently after the outline's coverage has been considered.
  private matchesStartingImage(contributorCount: number) {
    const { satellite } = this.context;
    if (this.library.originalMasked) return false;
    if (!satellite) return this.items.every(item => item.overview);
    // The original identifies the scene but lacks the comparison's
    // fallback bit. Keep that bit visible in the probe and the legend.
    if (this.choice.fallback.includes(1)) return false;
    // A replacement can have the same ID and leave every winning pixel
    // unchanged while giving different quality evidence in the gaps.
    const observations = satellite.observations.filter(o => !o.sceneSignal?.aborted);
    // Coverage order can change in a finer window even when every scene
    // won overview centres. A scene that won none may also fill a gap there.
    // Only Restore can use the original ordering for competing zoom reads.
    if ((observations.length > 1 || !contributorCount) &&
        observations.some(o => o.native && o.native < .99 * o.delivered)) return false;
    if (observations.length !== this.items.length ||
        observations.some((item, i) => item.id !== this.items[i].id)) return false;
    // A regional lookup can reserve a larger comparison grid. Compare the
    // winners, classes and colours at its centres with the original. Even
    // the same acquisition may cross a native cell edge between these grids.
    const { columns, rows } = this.grid;
    const resized = columns !== satellite.columns || rows !== satellite.rows;
    const x = sampleAxis(satellite.columns, columns);
    const y = sampleAxis(satellite.rows, rows);
    const { source } = this.choice;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const from = y[row] * satellite.columns + x[col], to = row * columns + col;
        let winner = 255;
        for (let j = 0; j < observations.length; j++) {
          const original = observations[j], mapped = this.items[j];
          if (resized && original.classes?.[from] !== mapped.classes?.[to]) return false;
          if (!original.rgba[4 * from + 3]) continue;
          if (resized) {
            for (let c = 0; c < 3; c++)
              if (original.rgba[4 * from + c] !== mapped.rgba[4 * to + c]) return false;
          }
          winner = j;
          break;
        }
        if (source[to] !== winner) return false;
      }
    }
    return true;
  }

  // The active texture can add a day or an unknown exposure even when
  // neither the publisher credit nor the tile ID changes.
  private readonly captions = new WeakMap<ImageContributor[], {
    overview: ImageContributor[]; labels: ReturnType<typeof contributorLabels>;
  }>();
  displayLabels(detail?: ImageContributor[]) {
    const overview = this.view?.contributors;
    if (!detail?.length || !overview) return this.view;
    const current = this.captions.get(detail);
    if (current?.overview === overview) return current.labels;
    const labels = contributorLabels([...overview, ...detail], !overview.length);
    this.captions.set(detail, {overview, labels});
    return labels;
  }

  private paint(event:Change) {
    this.selected.abort();
    this.selected=new AbortController();
    // StudyImages reports withdrawal before admitting a replacement, even
    // with the same ID. Flight-map corrections retain the primary photo.
    // Only an explicit new choice can bind a withdrawn ID again.
    const {acquisition,priority}=this.preference;
    if(acquisition && !this.items.some(item=>item.id===acquisition))
      this.preference={priority,withdrawnAcquisition:acquisition};
    const {preference:p,library,items}=this;
    this.choice=chooseImagery(items,this.inside,p);
    const {source}=this.choice;
    const seen: Uint16Array[] = [], contributors: ImageContributor[] = [];
    for (let i=0; i<source.length; i++) {
      const index = source[i], item = items[index];
      if (!item) continue;
      const codes = seen[index] ??= new Uint16Array(256);
      const code = item.days?.index[i] ?? 0;
      const key = codes[code] ||= contributors.push(contributor(item,i));
      if (this.choice.fallback[i]) contributors[key-1].fallback = true;
    }
    const selected=items.filter((_,i)=>seen[i]);
    const overview=!hasImageryFilter(p) && p.priority==="detail" && this.matchesStartingImage(selected.length);
    this.view=undefined;
    if(!this.original && !overview){
      this.view=neutral(p.priority==="analysis"?"Analysis · no matching evidence":"No matching image");
      try {
        const edge=cachedEdgeGrid(library,p);
        const finest=finestSpacing(library,p,selected,edge?.spacing ?? Infinity);
        if(this.analysisVisible) this.view=localAnalysis(this.analysisVisible);
        else if(selected.length || Number.isFinite(finest)) {
          const {columns,rows}=this.grid;
          const day=p.date ? " · "+p.date : "";
          this.view={
            url:paintedImage(items,this.choice,columns,rows).toDataURL("image/png"),
            contributors,
            ...(contributors.length ? contributorLabels(contributors) : {
              label:"Zoom to check for detail"+day, zoomLabel:"Flight detail"+day, credit:"",
            }),
            imagerySpacing:Number.isFinite(finest)?finest/.3048:null,
            cachedEdgeGrid:edge && {...edge,spacing:edge.spacing/.3048},
            // An enlarged comparison grid does not make a coarser
            // observation native. Keep refinements available for it.
            overviewImagerySpacing:Math.max(sampling(this.grid), ...selected.map(i => i.delivered))/.3048,
            request:zoomRead(library,this.choice,p,this.selected.signal,finest),
          };
        }
      } catch {
        this.notice="The selected image could not be displayed. Showing terrain.";
      }
    }
    this.displayed = {
      version:this.version, pins:this.library.pins.size, original:this.original, analysis:this.analysisVisible,
    };
    this.update(event);
  }
}

function contributorLabels(contributors: ImageContributor[], zoomOnly = false) {
  const titles = new Set<string>(), days = new Set<string>(), credits = new Set<string>();
  const satellite = new Set<string>();
  let unknown = false;
  for (const c of contributors) {
    titles.add(c.label ?? c.id);
    if (c.date) days.add(c.date);
    else unknown = true;
    if (c.product === "satellite" && c.date) satellite.add(c.date);
    else credits.add(c.credit);
  }
  if (satellite.size) credits.add(sentinelCredit([...satellite]));
  const dates = [...days].sort();
  const title = zoomOnly ? "Flight detail" : titles.size > 1 ? "Mixed imagery" : [...titles][0];
  let label = title + " · " + (dates[0] ?? "Date unknown");
  if (dates.length > 1) label = "Multiple dates";
  else if (unknown && dates.length) label = "Some dates unknown";
  const summary = dates.length > 4 ? [dates[0] + " to " + dates.at(-1) + " (" + dates.length + " days)"] : dates;
  if (unknown) summary.push("Date unknown");
  const utc = !unknown && contributors.every(c => c.product === "satellite") ? " UTC" : "";
  return {
    label, legend: title + " · " + summary.join(", ") + utc,
    credit: [...credits].join(" · "), fallback: contributors.some(c => c.fallback),
  };
}
