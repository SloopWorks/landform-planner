import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { writeArrayBuffer } from "geotiff";
import worker from "../../worker/index.mjs";
import { makeArea, makeFrame } from "../../live-terrain.mjs";
import { imageryService } from "./imagery-service.mjs";
import { ncProvider } from "./nc-imagery.mjs";

const locations={nc:[36.1,-80.3],ct:[41.6,-72.7],dc:[38.9,-77.03],vt:[44.26,-72.58],on:[42.99,-81.25],nb:[46.1,-64.77],ib:[39.57,2.65]};

// RGB samples from the actual registered SVG image, independent of the
// selector and probe. No paths, camera coordinates or test APIs in the app.
export async function mapPixels(page,selector='#map [data-layer="aerial"] image:not([data-aerial-detail])'){
  return page.locator(selector).first().evaluate(async element=>{
    const image=new Image();
    image.src=element.getAttribute("href");
    await image.decode();
    const canvas=document.createElement("canvas");
    const {width,height}=image;
    canvas.width=width;
    canvas.height=height;
    const paint=canvas.getContext("2d",{willReadFrequently:true});
    paint.drawImage(image,0,0);
    const pixel=x=>[...paint.getImageData(Math.floor(width*x),Math.floor(height/2),1,1).data];
    return {width,height,left:pixel(.25),right:pixel(.75)};
  });
}

export async function openImagery(t,browser,{width=1280,height=820,region="nc",hosted=false,sideMeters,hasTouch=false,intercept,waitForRefinement=true,...settings}={}){
  const origin=hosted?"https://aerial.test":"http://127.0.0.1";
  const env=hosted ? {
    LANDFORM_INVITES:JSON.stringify([{subject:"42",emails:[]}]),
    DB:{prepare:()=>({bind:()=>({first:async()=>({id:"river",github_id:"42"})})})},
  } : {LOCAL_TERRAIN:"1"};
  const [lat,lon]=locations[region];
  const page=await browser.newPage({viewport:{width,height},hasTouch,offline:true,serviceWorkers:"block"});
  const drawing=await browser.newPage({offline:true,serviceWorkers:"block"});
  const errors=[],requests=[],hosts=[];
  page.on("pageerror",error=>errors.push(error.message));
  await drawing.context().route(/^https?:/, route => {
    errors.push("Unexpected request from the image encoder");
    return route.abort();
  });
  t.after(async()=>{
    await Promise.all([page.close(),drawing.close()]);
    assert.deepEqual(errors,[]);
  });
  const input={name:"Clover field",lat,lon};
  if (sideMeters) {
    const {toProjected,toGeographic}=makeArea(input);
    const [x,y]=toProjected(lon,lat);
    input.boundary=[[[-1,-1],[1,-1],[1,1],[-1,1]].map(([i,j])=>toGeographic(x+i*sideMeters/2,y+j*sideMeters/2))];
  }
  const spacing={on:2,nb:2,ib:15}[region];
  const internationalFrame=spacing?makeFrame(makeArea(input),spacing):undefined;
  const {provider,log}=imageryService({internationalFrame,...settings,overviewImage:async (width,height,color,type)=>{
    const bytes=await drawing.evaluate(({width,height,color,type,gap,texture})=>{
      const image=document.createElement("canvas");
      image.width=width; image.height=height;
      const ctx=image.getContext("2d");
      ctx.fillStyle="rgb("+color.join(",")+")";
      ctx.fillRect(0,0,width,height);
      // Uniform blocks can survive a second JPEG encode byte-for-byte.
      if (texture) for (let x=0;x<width;x+=7) {
        ctx.fillStyle="rgb("+x%233+",50,122)";
        ctx.fillRect(x,0,3,height);
      }
      if (gap) ctx.clearRect(2,2,1,1);
      return image.toDataURL(type,.95).split(",")[1];
    },{width,height,color,type,gap:settings.overviewGap,texture:settings.overviewTexture});
    return Buffer.from(bytes,"base64");
  }});
  const analysis=ncProvider(settings.nc);
  t.mock.method(globalThis,"fetch",(raw,init)=>{
    hosts.push(new URL(raw).hostname);
    return String(raw).includes("_analysis/ImageServer/") ? analysis.provider(raw,init) : provider(raw,init);
  });
  await page.addInitScript(input=>{
    const key="landform-last-atlas-view:river";
    if (!localStorage.getItem(key)) localStorage.setItem(key,JSON.stringify({kind:"live",input}));
    localStorage.setItem("landform-atlas-layers",JSON.stringify({aerial:true,terrainSurface:"aerial"}));
  },input);
  await page.context().route(/^https?:/,async route=>{
    const url=new URL(route.request().url());
    const file=url.pathname.slice(1)||"index.html";
    if(url.origin!==origin){errors.push("Unexpected external request");return route.abort();}
    if(file==="feedback/releases")return route.fulfill({status:503,json:{}});
    if(file==="api/v1/me")return route.fulfill({json:{access:"full",user:{id:"river",name:"River",handle:"river",units:"imperial"}}});
    if(internationalFrame && file.startsWith("api/us/")) errors.push("Unexpected US request for international study");
    if(file==="api/us/elevation") {
      const val=name=>+url.searchParams.get(name);
      const west=val("west"), north=val("north"), width=val("columns"),height=val("rows");
      const dx=(val("east")-west)/width;
      const data=Uint8Array.from({length:width*height},(_,i)=>100+Math.floor(20*(i%width)/width));
      const body=writeArrayBuffer(data,{
        width,height,ProjectedCSTypeGeoKey:val("epsg"),ModelTiepoint:[0,0,0,west,north,0],ModelPixelScale:[dx,dx,0]});
      return route.fulfill({body:Buffer.from(body),contentType:"image/tiff",headers:{"X-Terrain-Quality":"bare-earth","X-Terrain-Native-Meters":"2"}});
    }
    if(file==="api/us/imagery"||file.startsWith("api/imagery/")||file==="api/remote/earth"||file==="api/remote/gem"||
        file.startsWith("api/global/sentinel/")||file==="api/regional/ca"||file==="api/remote/canada"){
      requests.push(url);
      const override=await intercept?.(url,requests,route.request());
      const headers=new Headers(route.request().headers());
      if (hosted) headers.set("Cookie","__Host-lf="+"a".repeat(43));
      const response=override??await worker.fetch(new Request(url,{headers}),env,{});
      const body=Buffer.from(await response.arrayBuffer());
      return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body});
    }
    if(file.startsWith("api/"))return route.fulfill({status:404});
    if(file==="live-terrain.mjs" || file==="imagery-projection.js") {
      return route.fulfill({path:fileURLToPath(new URL("../../dist/"+file, import.meta.url)),contentType:"text/javascript"});
    }
    if(/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file))
      return route.fulfill({path:fileURLToPath(new URL("../../"+file,import.meta.url))});
    errors.push(url.pathname);
    return route.abort();
  });
  await page.goto(origin);
  await page.waitForFunction(()=>document.querySelector("#site-title").textContent==="Clover field" &&
    !document.querySelector("#map-mode-label").textContent.includes("Imagery loading"));
  if(waitForRefinement) {
    await page.waitForFunction(()=>document.querySelector('#map [data-layer="aerial"] image')?.getAttribute("href")?.startsWith("data:image/png"));
  }
  return {page,requests,hosts,log,analysis:analysis.calls,errors};
}
