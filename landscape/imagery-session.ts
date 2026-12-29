import { imagerySource } from "../shared/sources/imagery.ts";
import { chooseImagery } from "./imagery-choice.ts";
import { StudyImages, type Period } from "./imagery-discovery.ts";
import { imageryProbe, paintedImage, tileDate } from "./imagery-inspect.ts";
import { sampleAxis } from "./imagery-sampling.ts";
import type {
  ImageryChoice, ImageryContext, ImageryPreference, ImageryView,
} from "./imagery-types.ts";
import { fieldMask, sampling } from "./imagery-window.ts";
import { finestSpacing, stopImageryReads, zoomRead } from "./imagery-zoom.ts";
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

function localAnalysis(image:NcAnalysis,d:Dataset) {
  const {frame:f} = image;
  const source=document.createElement("canvas"), result=document.createElement("canvas");
  source.width=f.columns;
  source.height=f.rows;
  const scale = Math.min(1024/d.width,1024/d.height,f.columns/f.width,f.rows/f.height);
  result.width=Math.max(1,Math.round(d.width*scale));
  result.height=Math.max(1,Math.round(d.height*scale));
  const ctx=result.getContext("2d"), original=source.getContext("2d");
  if(!ctx || !original) throw Error("Analysis display unavailable.");
  original.putImageData(new ImageData(new Uint8ClampedArray(image.paint()),f.columns,f.rows),0,0);
  ctx.imageSmoothingEnabled=false;
  const dx=result.width/d.width, dy=result.height/d.height;
  ctx.drawImage(source, f.left*dx,f.top*dy,f.width*dx,f.height*dy);
  return {...neutral("Relative greenness · "+image.year+" · uncalibrated"),url:result.toDataURL("image/png"),credit:image.credit};
}

function failure(error:unknown){
  const e=error as { reason?:string; code?:string; name?:string; retryAt?:number };
  if(e.retryAt || e.reason==="throttled") return "Request limit reached. Loaded images remain available.";
  if(e.code==="raster-limit" || e.reason==="oversize") return "Image budget reached. More may exist.";
  if(e.code==="raster-grid") return "The image grid could not be verified.";
  if(e.name==="TimeoutError") return "Search time limit reached. More may exist.";
  return "Imagery unavailable here. Check another period or use a loaded view.";
}

export class ImagerySession {
  readonly context:ImageryContext;
  private readonly library:StudyImages;
  private readonly inside:Uint8Array;
  private readonly update:Update;
  private readonly lifetime=new AbortController();
  private selected=new AbortController();
  private pending?:AbortController;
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
      if (this.active) this.paint("library");
    };
    this.inside=fieldMask(context.site,this.grid);
    this.choice=chooseImagery(this.items,this.inside,this.preference);
    const analysis=imagerySource("nc-rgbn");
    if(analysis && ncAnalysisWindow(context)) this.targets.push(analysis);
    context.signal.addEventListener("abort",this.dispose,{once:true});
    context.onDenied=this.revoke;
    context.onLimit=error=>{
      if(!this.active) return;
      this.notice=failure(error);
      this.update("status");
    };
  }

  get targets(){return this.library.targets;}
  get items(){return this.library.items;}
  get version(){return this.items.length+this.library.evidenceChanges;}
  get grid(){return this.library.grid;}
  get reports(){return this.library.reports;}
  get mappedDays(){return this.library.mappedDays;}
  get analysisVisible(){
    const p=this.preference;
    return !this.original && this.analysis && p.priority==="analysis" &&
      !p.acquisition && !p.collection && !p.season && !p.date ? this.analysis : undefined;
  }
  private get active(){
    return !this.context.site.privateProject && !this.context.denied && !this.lifetime.signal.aborted && !this.context.signal.aborted;
  }

  // An edited outline changes the denominator, never the registered frame.
  // Do not transfer a reviewed analysis window to a replacement outline.
  setSite(site:ImageryContext["site"]) {
    if(!this.active || site.dataset!==this.context.dataset || site.privateProject) return;
    if(site.boundary===this.context.site.boundary)return;
    this.cancel();
    this.context.site=site;
    this.inside.set(fieldMask(site,this.grid));
    this.analysis=undefined;
    this.library.analysisBytes=0;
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
    this.analysis=undefined;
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
    context.onDenied=context.onLimit=undefined;
    context.satellite=undefined;
    context.satelliteNotice=undefined;
    context.reads?.abort();
    this.library.clear();
    this.analysis=undefined;
    this.view=undefined;
    this.busy="";
    sessions.delete(context.dataset);
  };

  async search(id:string,period?:Period,automatic=false) {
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
        const image=await readNcAnalysis(context,signal);
        signal.throwIfAborted();
        if(image){
          this.analysis=image;
          this.library.analysisBytes=image.bytes;
          this.original=false;
          this.preference={priority:"analysis"};
          this.notice=image.source+" · Relative greenness only. Uncalibrated.";
        } else this.notice="No compatible four-band coverage for this area.";
      } else {
        await this.library.load(id,signal,period,automatic);
        signal.throwIfAborted();
        const added=this.items.length-count;
        this.notice=this.library.evidenceChanges!==changes ? "Flight maps changed. Only confirmed days are shown." :
          added ? "Loaded "+added+(added===1?" observation.":" observations.") :
            (this.reports.at(-1) ?? "No new observations.");
        if(added) this.original=false;
      }
    } catch(error) {
      if(!this.active || this.pending!==controller) return;
      if(context.discovery.stopped && id !== "nc-rgbn") stopImageryReads(context,error);
      if(this.active) this.notice=failure(error);
    } finally {
      if(this.pending===controller) {
        this.pending=undefined;
        this.busy="";
        if(this.active) this.paint("library");
      }
    }
  }

  cancel() {
    if(!this.pending || !this.active) return;
    this.pending.abort();
    this.pending=undefined;
    this.busy="";
    this.notice="Search cancelled. Completed images kept.";
    this.paint("library");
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
    if(this.original || !this.view) {
      if(satellite) return "Overview pixel · "+satellite.sample(x/d.width,y/d.height);
      if(!d.aerial) return "No original image.";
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
    if (!satellite) return this.items.every(item => item.overview);
    const { observations } = satellite;
    // A loaded scene can own no overview centres yet be the only clear
    // source at zoom. The original's short pin list is for Restore only.
    if (contributorCount < observations.length && observations.some(o => o.native && o.native < .99 * o.delivered)) return false;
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

  private paint(event:Change) {
    this.selected.abort();
    this.selected=new AbortController();
    const {preference:p,library,items}=this;
    this.choice=chooseImagery(items,this.inside,p);
    const shown=new Set(this.choice.source);
    const selected=items.filter((_,i)=>shown.has(i));
    const unfiltered=!p.acquisition && !p.collection && !p.date && !p.season;
    const overview=unfiltered && p.priority==="detail" && this.matchesStartingImage(selected.length);
    this.view=undefined;
    if(!this.original && !overview){
      this.view=neutral(p.priority==="analysis"?"Analysis · no matching evidence":"No matching image");
      try {
        const finest=finestSpacing(library,p,selected);
        if(this.analysisVisible) this.view=localAnalysis(this.analysisVisible,this.context.dataset);
        else if(selected.length || Number.isFinite(finest)) {
          const {columns,rows}=this.grid;
          const days=new Set(selected.map(i=>i.recordDate ? "Tile date "+i.recordDate : i.date));
          const titles=new Set(selected.map(i=>i.label??i.id));
          const title=!titles.size ? "Zoom to check for detail" : titles.size>1 ? "Mixed imagery" : [...titles][0];
          const day=p.date || (days.size>1 ? "Multiple dates" : [...days][0]);
          this.view={
            url:paintedImage(items,this.choice,columns,rows).toDataURL("image/png"),
            label:title+(day?" · "+day:""),
            zoomLabel:titles.size ? undefined : "Flight detail"+(day?" · "+day:""),
            credit:[...new Set(selected.map(i=>i.credit))].join(" · "),
            imagerySpacing:Number.isFinite(finest)?finest/.3048:null,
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
    this.update(event);
  }
}
