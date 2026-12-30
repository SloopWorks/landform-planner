import assert from "node:assert/strict";
import test, {before,after} from "node:test";
import {chromium} from "playwright";
import {openImagery,mapPixels} from "../fixtures/imagery-browser.mjs";
import {colors} from "../fixtures/imagery-service.mjs";

let browser;
before(async()=>{browser=await chromium.launch({args:["--enable-unsafe-swiftshader","--use-angle=swiftshader","--disable-accelerated-2d-canvas"]});});
after(()=>browser?.close());

test("the wire, decoder and displayed photograph preserve two adjacent finer tiles over the coarse flight",async t=>{
  const {page,requests,log}=await openImagery(t,browser);
  const {left,right}=await mapPixels(page);
  assert.deepEqual(left,[...colors[201],255]);
  assert.deepEqual(right,[...colors[202],255]);
  assert.equal(requests.length,4);
  assert.equal(requests[0].searchParams.get("mask"),"1");
  assert.equal(log.find(call=>call.operation==="image").format,"png32");
  assert.match(await page.textContent("#imagery-evidence"), /U\.S\. Geological Survey, National Geospatial Program/);
  assert.deepEqual(log.filter(call=>call.operation==="image").map(call=>call.id),[100,201,202]);
  assert.equal(requests.some(u=>!u.pathname.includes("/us/imagery")&&!u.pathname.includes("/usgs-naip/")),false);
  await page.click("#print-button");
  const print=await mapPixels(page,'#sheet-map [data-layer="aerial"] image');
  assert.deepEqual(print.left,print.right);
  assert.ok(colors[100].every((v,i)=>Math.abs(v-print.left[i])<=3));
});

test("a failed fine tile retains coarse coverage and the good neighbor",async t=>{
  const {page}=await openImagery(t,browser,{width:375,fail:{202:503}});
  const {left,right}=await mapPixels(page);
  assert.deepEqual(left,[...colors[201],255]);
  assert.ok(colors[100].every((v,i)=>Math.abs(v-right[i])<=3));
});

test("a failed Original zoom explains the outage and keeps the USGS overview without retry", async t => {
  const {page,requests} = await openImagery(t,browser,{intercept:async url => {
    if (url.pathname === "/api/us/imagery" && url.searchParams.has("sourceIds"))
      return new Response(null,{status:503});
  }});
  await page.click("#atlas-info-tab");
  await page.click("#imagery-original");
  await page.click("#imagery-center");
  const original = await mapPixels(page);
  const before = requests.length;
  await page.locator("#zoom-in").evaluate(button => {
    for (let i = 0; i < 7; i++) button.click();
  });
  await page.waitForFunction(() => /zoom detail was unavailable/i.test(document.querySelector("#imagery-notice").textContent));
  assert.match(await page.textContent("#satellite-probe"), /Overview pixel.*Tile date 2025-06-18/);
  assert.equal(await page.locator("#map [data-aerial-detail]").count(),0);
  assert.deepEqual(await mapPixels(page),original);
  assert.deepEqual(requests.slice(before).map(url => [url.pathname,url.searchParams.get("mask"),url.searchParams.get("sourceIds")]),
    [["/api/us/imagery","1","100"]]);
});

async function review(page,id){
  await page.click("#atlas-info-tab");
  const disclosure=page.locator("#imagery-review-lookup");
  if(!(await disclosure.evaluate(d=>d.open))) await disclosure.locator("summary").click();
  await page.selectOption("#imagery-provider",id);
  await page.click("#imagery-search");
}

async function waitForItem(page,key) {
  await page.waitForFunction(k=>[...document.querySelector("#satellite-date").options].some(o=>o.value===k),key);
}

test("actual overview decode stays available for recent, detail, date, season and restore without a read",async t=>{
  const {page,requests}=await openImagery(t,browser);
  const initial=requests.length;
  const box=await page.getAttribute("#map","viewBox");
  const date=page.locator("#satellite-date");
  await page.click("#atlas-info-tab");
  await page.selectOption("#imagery-priority","recent");
  const recent=await mapPixels(page);
  assert.deepEqual(recent.left,recent.right);
  assert.ok(colors[100].every((v,i)=>Math.abs(v-recent.left[i])<=3));
  await page.click("#imagery-center");
  assert.match(await page.textContent("#satellite-probe"),/2025-06-18/);
  await date.selectOption("item:usgs-naip:201");
  assert.equal((await mapPixels(page)).right[3],0);
  await page.selectOption("#imagery-priority","detail");
  assert.equal((await mapPixels(page)).right[3],0);
  await page.click("#imagery-months > summary");
  await page.fill("#imagery-from","2018-10");
  await page.fill("#imagery-to","2018-12");
  await page.click("#imagery-season");
  assert.equal(await page.locator('#map [data-layer="aerial"] image').count(),0);
  assert.match(await page.textContent("#satellite-status"),/No loaded image/);
  await page.click("#imagery-original");
  assert.match(await page.locator('#map [data-layer="aerial"] image').getAttribute("href"),/^blob:/);
  assert.equal(await page.getAttribute("#map","viewBox"),box);
  assert.equal(requests.length,initial);
});

async function partialUSGS(t, overview = .4, detail = 1, black = false, invalid = false) {
  const encoder = await browser.newPage({offline:true,serviceWorkers:"block"});
  t.after(() => encoder.close());
  await encoder.context().route(/^https?:/, route => route.abort());
  return openImagery(t,browser,{waitForRefinement:!invalid, intercept: async url => {
    if (invalid && url.pathname.endsWith("/catalog")) return new Response(null,{status:503});
    if (url.pathname !== "/api/us/imagery") return;
    const zoom = url.searchParams.has("sourceIds");
    const data = await encoder.evaluate(({width,height,coverage,zoom,black,invalid}) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const paint = canvas.getContext("2d");
      if (black && zoom) paint.fillRect(0,0,width,height);
      if (invalid) {
        paint.fillStyle = "#0000ff7f";
        paint.fillRect(0,0,width,height);
        paint.fillStyle = "#000";
        paint.fillRect(Math.floor(.85*width),0,width,height);
      }
      paint.fillStyle = zoom ? "#ff0000" : "#0033ff";
      paint.fillRect(0,0,Math.floor(coverage * width),height);
      return canvas.toDataURL("image/png").split(",")[1];
    }, {width:+url.searchParams.get("columns"), height:+url.searchParams.get("rows"),
      coverage:zoom ? detail : overview, zoom, black, invalid});
    return new Response(Buffer.from(data,"base64"), {headers:{
      "Content-Type":"image/png", "X-Imagery-Coverage":"partial", "X-Imagery-Delivery":"usgs-naip",
      "X-Raster-Source-Ids":"100", "X-Imagery-Native-Meters":"1", "X-Acquisition-Date":"2025-06-18",
    }});
  }});
}

test("restoring a partial USGS PNG shows its tile date only on opaque ground", async t => {
  const {page, requests} = await partialUSGS(t);
  const count = requests.length;
  assert.equal((await mapPixels(page)).right[3],255);
  await page.click("#atlas-info-tab");
  await page.click("#imagery-center");
  assert.match(await page.textContent("#satellite-probe"), /2023-06-12/);
  await page.click("#imagery-original");
  const {left,right} = await mapPixels(page);
  assert.equal(left[3],255);
  assert.equal(right[3],0);
  assert.match(await page.textContent("#satellite-probe"), /No clear sample/);
  assert.doesNotMatch(await page.textContent("#satellite-probe"), /pixel|2025/);
  const rect = await page.locator('#map [data-layer="aerial"] image').first().boundingBox();
  await page.mouse.click(rect.x + .25 * rect.width, rect.y + .5 * rect.height);
  assert.match(await page.textContent("#satellite-probe"), /Overview pixel.*Tile date 2025-06-18.*local day unknown/);
  assert.equal(requests.length,count);
});

// Read the composed map or WebGL surface independently of the probe.
async function centerRGB(page, surface) {
  const {x,y,width,height} = await surface.boundingBox();
  // A one-pixel guide can cross the center of the otherwise solid test patch.
  const png = await page.screenshot({clip:{x:Math.floor(x+width/2)-4, y:Math.floor(y+height/2)-4,width:9,height:9}});
  return page.evaluate(async data => {
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(image,0,0);
    const pixels = ctx.getImageData(0,0,9,9).data;
    return [0,1,2].map(channel => pixels.filter((_,i) => i%4 === channel).sort()[40]);
  }, png.toString("base64"));
}

test("a lone USGS overview keeps its native grid and clears fractional or black samples before Map, 3D and print", async t => {
  const {page, requests} = await partialUSGS(t,.35,1,false,true);
  await page.click("#atlas-info-tab");
  await page.waitForFunction(() => document.querySelector("#imagery-evidence")?.textContent.includes("Only usable image"));
  const original = requests.find(u => u.pathname === "/api/us/imagery");
  const probe = page.locator("#satellite-probe");
  for (const mode of ["Map", "3D"]) {
    if (mode === "3D") {
      await page.click("#view-terrain");
      await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
    }
    const surface = page.locator(mode === "Map" ? "#map" : "#terrain-3d");
    for (const restore of [false,true]) {
      if (restore) await page.click("#imagery-original");
      await page.click("#imagery-center");
      assert.match(await probe.textContent(), /No clear sample/);
      const rgb = await centerRGB(page,surface);
      assert.ok(rgb[0] > 155 && rgb[1] > rgb[2], mode+" shows terrain at an invalid center "+rgb);
      if (mode === "Map") {
        const image = await mapPixels(page);
        assert.equal(image.width,+original.searchParams.get("columns"));
        assert.equal(image.height,+original.searchParams.get("rows"));
        assert.deepEqual(image.left,[0,51,255,255]);
        assert.deepEqual(image.right,[0,0,0,0]);
      }
    }
    if (mode === "Map") await page.click("#imagery-original");
  }
  await page.click("#view-map");
  await page.click("#print-button");
  const print = await mapPixels(page,'#sheet-map [data-layer="aerial"] image');
  assert.deepEqual(print.left,[0,51,255,255]);
  assert.deepEqual(print.right,[0,0,0,0]);
  assert.equal(requests.length,2);
});

for (const mode of ["Map","3D"]) for (const fallback of [false,"transparent","black"])
test(mode + " probes visible USGS " + (fallback ? "overview beneath a "+fallback+" detail gap" : "detail over a restored overview gap"), async t => {
  const {page,requests} = fallback ? await partialUSGS(t,.65,.2,fallback === "black") : await partialUSGS(t);
  await page.click("#atlas-info-tab");
  await page.click("#imagery-original");
  const map = mode === "Map";
  const surface = page.locator(map ? "#map" : "#terrain-3d");
  if (!map) {
    await page.click("#view-terrain");
    await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
  }
  await page.click("#imagery-center");
  const probe = page.locator("#satellite-probe");
  assert.match(await probe.textContent(), fallback ? /Overview pixel/ : /No clear sample/);
  const before = requests.length;
  await page.locator("#zoom-in").evaluate((button,n) => {
    for (let i = 0; i < n; i++) button.click();
  }, map ? 7 : 11);
  if (map) await surface.locator('[data-aerial-detail][aria-busy="false"]').evaluate(image => image.decode());
  else await page.waitForFunction(() => {
    const d = document.querySelector("#terrain-3d").dataset;
    return d.lodImageWidth > 0 && ["ready","partial"].includes(d.lodStatus);
  });
  const [r,g,b] = await centerRGB(page,surface);
  if (fallback) assert.ok(b > 2 * Math.max(g,r), "the blue overview remains visible through the gap");
  else assert.ok(r > 2 * Math.max(g,b), "the visible point is the red detail image");
  assert.ok(requests.length > before);
  assert.ok(requests.slice(before).every(url => url.pathname === "/api/us/imagery" && url.searchParams.get("sourceIds") === "100" && url.searchParams.get("mask") === "1"));
  if (fallback) {
    assert.match(await probe.textContent(), /Overview pixel.*Tile date 2025-06-18.*local day unknown/);
    assert.doesNotMatch(await probe.textContent(), /Detail pixel/);
  } else {
    assert.match(await probe.textContent(), /Detail pixel.*Tile date 2025-06-18.*local day unknown.*USGS.*1 m at source.*1(\.\d+)? m delivered/);
    assert.doesNotMatch(await probe.textContent(), /Overview|No clear sample/);
  }
  assert.match(await page.textContent("#map-credit"), /USGS/);
});

test("NC day gaps survive a Map detail reread and 3D, with no new provider on local changes",async t=>{
  const {page,requests,log}=await openImagery(t,browser);
  await review(page,"nc-2024");
  await waitForItem(page,"2026-02-28");
  const full=await mapPixels(page);
  assert.deepEqual(full.left,[...colors[301],255]);
  assert.deepEqual(full.left,full.right);
  const before=log.length;
  await page.selectOption("#satellite-date","2026-02-28");
  const west=await mapPixels(page);
  assert.deepEqual(west.left,full.left);
  assert.equal(west.right[3],0);
  assert.equal(before,log.length);
  const start=requests.length;
  for(let i=0;i<7;i++) await page.click("#zoom-in");
  // A fully masked quadrant may finish before the pinned image to its west.
  const complete = '#map [data-aerial-detail][aria-busy="false"]';
  await page.locator(complete).waitFor({state:"attached"});
  const tile=await mapPixels(page,complete);
  assert.deepEqual(tile.left,full.left);
  assert.equal(tile.right[3],0);
  assert.ok(requests.length>start);
  assert.ok(requests.slice(start).every(url=>url.pathname==="/api/imagery/nc-2024/image"));
  await page.click("#view-terrain");
  await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
  assert.match(await page.textContent("#map-mode-label"),/2026-02-28/);
  await page.selectOption("#satellite-date","2026-03-02");
  await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
  await page.click("#view-map");
  const east=await mapPixels(page);
  assert.equal(east.left[3],0);
  assert.deepEqual(east.right,full.right);
  assert.match(await page.textContent("#map-credit"),/NC OneMap/);
});

for(const [region,key,id] of [["ct","ct-2023",401],["dc","dc-2025",501]])test("regional delivery "+key+" through the real local service at 375px",async t=>{
  const {page,log}=await openImagery(t,browser,{region,width:375});
  await review(page,key);
  await waitForItem(page,"group:"+key);
  assert.deepEqual((await mapPixels(page)).left,[...colors[id],255]);
  assert.ok(log.some(row=>row.delivery===key && row.operation==="image"));
  if(region==="ct"){
    const options=await page.locator("#satellite-date").textContent();
    assert.match(options,/2023-03-27 to 2023-04-13/);
    assert.equal(await page.locator('#satellite-date option[value="2023-03-27"]').count(),0);
  } else {
    assert.equal(await page.locator('#map-credit a[rel~="noreferrer"]').count(),2);
    assert.match(await page.textContent("#map-credit"),/CC BY 4.0/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
});

for (const status of [403,410]) test("a live refusal "+status+" clears active image, alternatives, detail and credits with no onward calls",async t=>{
  const {page,requests}=await openImagery(t,browser,{intercept:u=>u.pathname.includes("/nc-2024/")?new Response(null,{status}):null});
  await review(page,"nc-2024");
  await page.waitForFunction(()=>document.querySelector("#satellite-review").hidden);
  const before=requests.length;
  assert.equal(await page.locator("#satellite-date option").count(),0);
  assert.equal(await page.locator('#map [data-layer="aerial"] image').count(),0);
  assert.ok(await page.isHidden("#map-credit"));
  assert.match(await page.textContent("#terrain-context"),/access ended/i);
  assert.equal(await page.textContent("#site-title"),"Clover field");
  await page.click("#zoom-in");
  await page.click("#view-terrain");
  assert.equal(requests.length,before);
});

test("temporary 3D images disable file and video capture until the original is restored",async t=>{
  const {page}=await openImagery(t,browser);
  await page.click("#view-terrain");
  await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
  await page.locator(".ft-camera summary").click();
  assert.ok(await page.isDisabled("#ft-snapshot"));
  assert.ok(await page.isDisabled("#ft-record"));
  assert.match(await page.textContent(".ft-camera-status"),/original overview/i);
  await page.click("#atlas-info-tab");
  await page.click("#imagery-original");
  await page.waitForFunction(()=>!document.querySelector("#ft-snapshot").disabled);
  const event=page.waitForEvent("download");
  if(!await page.isVisible("#ft-snapshot"))await page.locator(".ft-camera summary").click();
  await page.click("#ft-snapshot");
  const file=await event;
  assert.match(file.suggestedFilename(),/\.png$/);
  await file.delete();
});

test("the packaged print sheet credits NC OneMap only when its aerial layer is visible",async t=>{
  const page=await browser.newPage({viewport:{width:1280,height:820},offline:true,serviceWorkers:"block"});
  t.after(()=>page.close());
  await page.goto(new URL("../../index.html",import.meta.url).href);
  await page.click("#layers-button");
  await page.check("#layer-aerial");
  await page.click("#layers-button");
  await page.click("#print-button");
  const rows=page.locator("#sheet-quality");
  await rows.waitFor();
  assert.match(await rows.innerText(),/NC OneMap.*NC 911 Board/);
  assert.match(await rows.innerText(),/Vertical accuracy/);
  assert.doesNotMatch(await rows.innerText(),/2026-02-28/);
  await page.click("#back-from-print");
  await page.click("#layers-button");
  await page.check("#layer-hillshade");
  await page.click("#layers-button");
  await page.click("#print-button");
  assert.doesNotMatch(await rows.innerText(),/NC OneMap/);
});

test("one profile fences a lookup while the other tab's account change is still pending", async t => {
  const profiles = [];
  const {page, requests} = await openImagery(t, browser, {
    intercept: (url, _calls, request) => {
      profiles.push(request.headers()["x-landform-profile"]);
      if (url.pathname.endsWith("/nc-2024/catalog")) return new Response(null, {status:401});
    },
  });
  const hold = Promise.withResolvers();
  let reads = 0;
  await page.route(/\/api\/v1\/me$/, async route => {
    if (!reads++) await hold.promise;
    await route.fulfill({json:{access:"full",user:{id:"willow",name:"Willow",handle:"willow",units:"imperial"}}})
      .catch(() => {}); // the old page may have been unloaded
  });
  const base = requests.length;
  const pending = page.waitForRequest(/\/api\/v1\/me$/);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await pending;
  try {
    const reloaded = page.waitForEvent("load");
    await review(page,"nc-2024");
    await reloaded;
    await page.waitForFunction(() => !document.body.hasAttribute("data-demo"));
    assert.notEqual(await page.textContent("#site-title"), "Clover field");
    assert.equal(requests.length, base + 1);
    assert.deepEqual(profiles, Array(base + 1).fill("river"));
  } finally {
    hold.resolve();
  }
});

test("a refusal while the print sheet is open withdraws the original and its attribution", async t => {
  const hold = Promise.withResolvers();
  const {page} = await openImagery(t, browser, {
    intercept: async url => {
      if (url.pathname.endsWith("/nc-2024/catalog")) {
        await hold.promise;
        return new Response(null,{status:403});
      }
    },
  });
  await review(page,"nc-2024");
  await page.click("#print-button");
  const sheet = page.locator("#sheet-map");
  const photo = sheet.locator('[data-layer="aerial"] image');
  try {
    assert.equal(await photo.count(),1);
    assert.match(await page.textContent("#sheet-quality"), /USGS|NAIP/i);
  } finally {
    hold.resolve();
  }
  await page.waitForFunction(()=>document.querySelector("#satellite-review").hidden);
  assert.ok(await sheet.isVisible());
  assert.equal(await photo.count(),0);
  assert.doesNotMatch(await page.textContent("#sheet-quality"), /NAIP/i);
  assert.doesNotMatch(await page.textContent("#sheet-legend"), /NAIP/i);
  assert.ok(await sheet.locator("path").count() > 0);
  await page.click("#back-from-print");
  assert.equal(await page.locator('#map [data-layer="aerial"] image').count(),0);
});
