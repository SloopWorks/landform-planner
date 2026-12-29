// A local ArcGIS transport for both the browser journey and the quantitative
// replay. Shape, alpha support and provenance are evaluated by production code.
import {writeArrayBuffer} from "geotiff";
export const colors = {
  100:[80,100,55],201:[10,141,83],202:[62,81,188],301:[204,130,70],
  302:[129,87,58],401:[52,125,149],402:[142,174,196],501:[96,75,111],
  601:[34,144,164],602:[170,66,101],603:[92,61,107],701:[34,123,64],702:[192,106,43],
  814:[53,126,157],817:[64,147,94],825:[186,103,49],923:[187,62,101],
};
const rect = (west,south,east,north) => [[[west,south],[west,north],[east,north],[east,south],[west,south]]];
const scene=(OBJECTID,resolution_value,date)=>({
  OBJECTID,Category:1,resolution_value,resolution_units:"meters",
  acquisition_date:Date.parse(date),
  download_url:"https://earthexplorer.usgs.gov/download/options/naip/"+OBJECTID
});

// Exercise the Canadian WCS, GEM and Sentinel readers using a synthetic slope
// and one classified, clear, neutral gray Sentinel observation.
function international(url, init, frame) {
  const p = url.searchParams;
  if (url.hostname === "datacube.services.geo.ca") {
    if (url.pathname === "/stac/api/search") return Response.json({ features: [] });
    if (p.get("REQUEST") !== "GetCoverage") throw Error("Unexpected Canadian terrain request");
    const [west, south, east, north] = p.get("BOUNDINGBOX").split(",").map(Number);
    const [dx, dy] = p.get("GRIDOFFSETS").split(",").map(Number);
    const width = Math.round((east - west) / dx), height = Math.round((south - north) / dy);
    if (width < 1 || height < 1 || width * height > 500_000) throw Error("Invalid synthetic crop");
    const data = Uint8Array.from({ length: width * height }, (_, i) => 100 + Math.floor(20 * (i % width) / width));
    return new Response(writeArrayBuffer(data, {
      width, height, ProjectedCSTypeGeoKey: 3857, ModelTiepoint: [0, 0, 0, west, north, 0],
      ModelPixelScale: [dx, -dy, 0],
    }), { headers: { "Content-Type": "image/tiff" } });
  }
  if (url.hostname === "storage.googleapis.com" && frame.epsg === 32631) {
    const { columns: width, rows: height, spacing, west, north, epsg } = frame;
    const data = Uint8Array.from({ length: width * height }, (_, i) => 100 + Math.floor(20 * (i % width) / width));
    return rangeResponse(writeArrayBuffer(data, {
      width, height, GTModelTypeGeoKey: 1, GTRasterTypeGeoKey: 1, ProjectedCSTypeGeoKey: epsg,
      ModelTiepoint: [0, 0, 0, west, north, 0], ModelPixelScale: [spacing, spacing, 0],
    }), init);
  }
  const tile = { 32617: "17/T/MH", 32620: "20/T/LS", 32631: "31/S/DD" }[frame.epsg];
  const id = "S2A_" + tile.replaceAll("/", "") + "_20260601_0_L2A";
  const base = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/" + tile + "/2026/6/" + id;
  if (url.hostname === "earth-search.aws.element84.com") return Response.json({ features: [{
    id, collection: "sentinel-2-l2a",
    properties: { datetime: "2026-06-01T16:00:00Z", "proj:epsg": frame.epsg, "eo:cloud_cover": 0 },
    assets: { visual: { href: base + "/TCI.tif" }, scl: { href: base + "/SCL.tif" } },
  }] });
  if (![base + "/SCL.tif", base + "/TCI.tif"].includes(url.href)) return;
  const mask = url.pathname.endsWith("SCL.tif");
  const n = mask ? 50 : 100, step = mask ? 20 : 10, bands = mask ? 1 : 3;
  const bytes = writeArrayBuffer(new Uint8Array(n * n * bands).fill(mask ? 4 : 120), {
    width: n, height: n, BitsPerSample: Array(bands).fill(8), SampleFormat: Array(bands).fill(1),
    SamplesPerPixel: bands, PhotometricInterpretation: mask ? 1 : 2, GTRasterTypeGeoKey: 1,
    GTModelTypeGeoKey: 1, ProjectedCSTypeGeoKey: frame.epsg, ModelPixelScale: [step, step, 0],
    ModelTiepoint: [0, 0, 0, (frame.west + frame.east) / 2 - 500, (frame.south + frame.north) / 2 + 500, 0],
  });
  return rangeResponse(bytes, init);
}

function rangeResponse(bytes, init) {
  const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
  const last = Math.min(+end, bytes.byteLength - 1);
  return new Response(bytes.slice(+start, last + 1), {
    status: 206,
    headers: { "Content-Type": "image/tiff", "Content-Range": "bytes " + start + "-" + last + "/" + bytes.byteLength },
  });
}

const regional = new Map([
  ["ideib.caib.es/geoserveis/rest/services/imatges/GOIB_Ortofoto_2023_IB/ImageServer", "es-ib-2023"],
  ["geonb.snb.ca/image/rest/services/Imagery/NB_2014/ImageServer", "nb-2014"],
  ["geonb.snb.ca/image/rest/services/Imagery/NB_2015/ImageServer", "nb-2015"],
  ["geonb.snb.ca/image/rest/services/Imagery/NB_2017/ImageServer", "nb-2017"],
  ["geonb.snb.ca/image/rest/services/Imagery/Imagery2025/ImageServer", "nb-2025"],
  ["maps.vcgi.vermont.gov/arcgis/rest/services/EGC_services/IMG_VCGI_CLR2023_SP_CACHE/ImageServer", "vt-2023"],
  ["maps.vcgi.vermont.gov/arcgis/rest/services/EGC_services/IMG_VCGI_CLR2024_SP_CACHE/ImageServer", "vt-2024"],
  ["ws.geoservices.lrc.gov.on.ca/arcgis5/rest/services/AerialImagery/GEO_Imagery_Data_Service_2023to2027/ImageServer", "on-swoop-2025"],
  ["ws.geoservices.lrc.gov.on.ca/arcgis5/rest/services/AerialImagery/GEO_Imagery_Data_Service_2013to2017/ImageServer", "on-swoop-2015"],
  ["ws.geoservices.lrc.gov.on.ca/arcgis5/rest/services/AerialImagery/GEO_Imagery_Data_Service_2018to2022/ImageServer", "on-swoop-2020"],
]);

export const primaryFrame={epsg:32617, west:557000,south:4002000,east:557512,north:4002512,columns:512,rows:512};
export function imageryService(settings={}) {
  const log=[];
  let original=settings.frame;
  const record = (body,contentType,call,status=200) => {
    const bytes=typeof body==="string"?Buffer.byteLength(body):body?.byteLength??0;
    log.push({...call,bytes,status});
    return new Response(body,{status,headers:{"Content-Type":contentType,"Content-Length":String(bytes)}});
  };
  async function provider(raw,init) {
    init?.signal?.throwIfAborted();
    const url=new URL(raw);
    const p=url.searchParams;
    const host=url.hostname;
    const service=url.pathname;
    if (settings.internationalFrame) {
      const response = international(url, init, settings.internationalFrame);
      if (response) return response;
    }
    const catalog=service.endsWith("/query");
    const delivery = host==="imagery.nationalmap.gov" ? "usgs-naip" :
      host==="services.nconemap.gov" ? service.includes("MapServer") ? "seams" :
      service.includes("2020_2023") ? "nc-2020":"nc-2024" :
      host==="cteco.uconn.edu" ? service.includes("2016")?"ct-2016":"ct-2023" :
      host==="imagery.dcgis.dc.gov" ? "dc-2025":regional.get(host + service.slice(0, service.lastIndexOf("/")));
    if (!delivery || !catalog && !service.endsWith("/exportImage")) throw Error("Unrecognized test provider.");
    const call={delivery,operation:catalog?"query":"image"};
    if (!original && catalog) {
      const g=p.get("geometry");
      const {xmin:west,ymin:south,xmax:east,ymax:north}=g.startsWith("{")?JSON.parse(g):
        Object.fromEntries(g.split(",").map((v,i)=>[["xmin","ymin","xmax","ymax"][i],Number(v)]));
      original={west,south,east,north,epsg:Number(p.get("inSR"))};
    }
    const {west,south,east,north,epsg}=original;
    const middle=(west+east)/2;
    const whole=rect(west,south,east,north);
    const westHalf=rect(west,south,middle,north);
    const eastHalf=rect(middle,south,east,north);
    if (catalog) {
      const row=(attributes,rings=whole)=>({attributes,geometry:{rings}});
      const selected=/ IN \((\d+)\)/i.exec(p.get("where")||"");
      let features;
      if (delivery==="usgs-naip") {
        const full=row(scene(100,1,"2025-06-18"));
        features=p.get("spatialRel")==="esriSpatialRelWithin"?[full]:
          [full,row(scene(201,.3,"2023-06-12"),westHalf),row(scene(202,.3,"2023-06-12"),eastHalf)];
        if(settings.reverse) features.reverse();
      } else if (delivery==="seams"){
        const newer=service.includes("/17/query");
        features=[row(newer?{imagedate:Date.UTC(2026,1,28)}:{exposuredate:"03/05/2022"},westHalf),
          row(newer?{imagedate:Date.UTC(2026,2,2)}:{exposuredate:"03/06/2022"},eastHalf)];
      } else if (delivery.startsWith("nc-")){
        const year=delivery==="nc-2020"?2022:2026;
        features=[row({objectid:year===2026?301:302,category:1,lowps:.5,date:Date.UTC(year,0,1),
          name:"OF6i0_37_000_12345678_"+year+"0228_0020R0"})];
      } else if (delivery === "es-ib-2023") {
        // The central area can refine. The eastern third has no flight coverage.
        features = [row({ OBJECTID: 923, NAME: "Synthetic_Orto", CATEGORY: 1, LOWPS: 0.15 },
          rect(west, south, west + (east - west) * 2 / 3, north))];
      } else if (delivery.startsWith("nb-")) {
        const year = Number(delivery.slice(-4));
        const OBJECTID = { 2014: 814, 2017: 817, 2025: 825 }[year];
        const fields = year === 2014 ? { Year: year, Resolution: 0.075 } : { LowPS: year === 2025 ? 0.15 : 0.075 };
        // The search envelope also includes 2015, with no tile for this study.
        features = OBJECTID ? [row({ OBJECTID, Category: 1, Name: "Synthetic_" + delivery, ...fields },
          year === 2017 ? westHalf : whole)] : [];
      } else if (delivery.startsWith("on-swoop-")) {
        const newer = delivery === "on-swoop-2025";
        const year = Number(delivery.slice(-4)), pitch = year === 2015 ? 0.2 : 0.16;
        const Project = "SWOOP" + year;
        const fields = newer ? {} : { Resolution_m: pitch, StartYear: year, EndYear: year };
        features = p.get("where")?.includes("Project='" + Project + "'") ? [
          row({ OBJECTID: newer ? 601 : year === 2015 ? 603 : 602, Category: 1, Name: "Synthetic_" + Project,
            LowPS: pitch, Project, ...fields }, newer ? westHalf : whole),
        ] : [];
      } else if (delivery.startsWith("vt-")) {
        const finer = delivery === "vt-2023";
        features = [row({ OBJECTID: finer ? 701 : 702, Category: 1,
          Name: "Synthetic_" + delivery, LowPS: finer ? 0.15 : 0.30 }, finer ? westHalf : whole)];
      } else{
        const id=delivery==="ct-2023"?401:delivery==="ct-2016"?402:501;
        features=[row({OBJECTID:id,Category:1,Name:"Synthetic_"+id,LowPS:id===401?.25:id===402?.0762001524:.08})];
      }
      if (selected) {
        call.selected = +selected[1];
        features = features.filter(f => (f.attributes.OBJECTID ?? f.attributes.objectid) === call.selected);
      }
      if(settings.onQuery) await settings.onQuery(delivery,features,{service,selected:call.selected});
      return record(JSON.stringify({features,spatialReference:{wkid:epsg},geometryType:"esriGeometryPolygon"}),
        "application/json",{...call,ids:features.map(x=>x.attributes.OBJECTID??x.attributes.objectid)});
    }
    const [id]=JSON.parse(p.get("mosaicRule")).lockRasterIds;
    call.id=id;
    const [width,height]=p.get("size").split(",").map(Number);
    if(settings.delay) await settings.delay(id,init.signal);
    if(settings.fail?.[id])return record(null,"application/json",call,settings.fail[id]);
    if(p.get("format")==="jpg" || p.get("format")==="png32"){
      const type=p.get("format")==="jpg"?"image/jpeg":"image/png";
      const stub=type==="image/jpeg" ? [255,216,255,217] : [137,80,78,71];
      const data=await settings.overviewImage?.(width,height,colors[id],type)??Uint8Array.from(stub);
      return record(data,type,{...call,format:p.get("format")});
    }
    const [x,y,r,n]=p.get("bbox").split(",").map(Number);
    const dx=(r-x)/width,dy=(n-y)/height;
    const data=new Uint8Array(width*height*3);
    for(let i=0;i<width*height;i++) data.set(colors[id],i*3);
    const tiff=writeArrayBuffer(data,{
      width,height,BitsPerSample:[8,8,8],SampleFormat:[1,1,1],SamplesPerPixel:3,PhotometricInterpretation:2,
      GTRasterTypeGeoKey:1,GTModelTypeGeoKey:1,ProjectedCSTypeGeoKey:epsg,
      ModelTiepoint:[0,0,0,x+(settings.shift?.[id]??0),n,0],ModelPixelScale:[dx,dy,0]
    });
    return record(tiff,"image/tiff",call);
  }
  return {provider,log};
}
