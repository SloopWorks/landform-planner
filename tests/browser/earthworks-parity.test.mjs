import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {before,after,test} from "node:test";
import {chromium} from "playwright";
import {unzipSync,strFromU8} from "fflate";

const url = process.env.LANDFORM_URL || new URL("../../index.html",import.meta.url).href;
let browser;
before(async()=>{browser = await chromium.launch({args:["--use-angle=swiftshader","--enable-unsafe-swiftshader"]});});
after(async()=>browser?.close());

async function field(t,workflow) {
  const page=await browser.newPage({viewport:{width:1500,height:1000},acceptDownloads:true});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  t.after(async()=>{
    await page.close();
    assert.deepEqual(errors,[]);
  });
  await page.goto(url);
  await page.locator("#atlas-field-tab").click();
  await page.locator("#ft-tab-"+workflow).click();
  return {page,panel:page.locator("#ft-panel-"+workflow)};
}

async function place(page,points) {
  const controls=page.locator("#field-draw-bar");
  await controls.waitFor();
  for (const p of points) {
    const screen=await page.locator("#map").evaluate((map,[x,y])=>
      new DOMPoint(x,y).matrixTransform(map.getScreenCTM()).toJSON(),p);
    await page.mouse.click(screen.x,screen.y);
  }
  if (await controls.isVisible()) await controls.getByRole("button",{name:"Finish",exact:true}).click();
}

async function download(page,button) {
  const pending=page.waitForEvent("download");
  await button.click();
  const result=await pending;
  assert.equal(await result.failure(),null);
  return readFile(await result.path());
}

function geometry(archive) {
  const files=unzipSync(archive);
  assert.ok(Object.keys(files).some(name=>name.endsWith(".shp")));
  assert.ok(Object.keys(files).some(name=>name.endsWith(".kml")));
  const name=Object.keys(files).find(name=>name.endsWith(".geojson"));
  return JSON.parse(strFromU8(files[name]));
}

test("field profile chart links its cursor to the map and exports geographic, local and metric stations",async t=>{
  const {page,panel}=await field(t,"profile");
  await panel.getByRole("button",{name:"Draw profile",exact:true}).click();
  await place(page,[[1550,800],[2100,1150],[2550,1710]]);
  assert.match(await panel.locator(".ew-output").textContent(),/NC Emergency Management LiDAR DEM.*Net grade/);
  await panel.getByRole("button",{name:"Extend profile",exact:true}).click();
  await place(page,[[2850,1880]]);
  await panel.getByRole("button",{name:"Undo last point",exact:true}).click();
  await panel.getByRole("button",{name:"Edit vertices",exact:true}).click();
  await page.locator('#map [aria-label="Move field vertex 1"]').press("ArrowRight");
  await page.locator("#field-draw-bar").getByRole("button",{name:"Finish",exact:true}).click();
  const chart=panel.getByRole("img",{name:"Sampled elevation along the path"});
  const middle=await chart.evaluate(svg=>new DOMPoint(305,75).matrixTransform(svg.getScreenCTM()).toJSON());
  await page.mouse.move(middle.x,middle.y);
  const slider=panel.getByRole("slider",{name:"Profile station"});
  assert.ok(Number(await slider.inputValue())>0);
  assert.match(await panel.locator("[data-reading]").textContent(),/along path · Ground/);
  assert.doesNotMatch(await chart.locator("[data-profile-cursor]").getAttribute("d"),/^M45 /);
  await page.locator("#ft-units").selectOption("metric");
  const csv=(await download(page,panel.getByRole("button",{name:"Profile CSV"}))).toString();
  const rows=csv.trim().split(/\r?\n/).map(row=>row.split(","));
  const header=rows[0];
  const first=Object.fromEntries(header.map((key,i)=>[key,Number(rows[1][i])]));
  assert.ok(rows.length>100);
  assert.ok(first.longitude < -80 && first.latitude>36);
  assert.ok(Math.abs(first.elevation_m-first.elevation_ft*.3048)<1e-9);
  assert.ok(first.east_ft>1500 && first.east_m>450);
});

test("pond exports effective reaches, marks bypass and replays a separate 3D water surface",async t=>{
  const {page,panel}=await field(t,"pond");
  const metrics=panel.locator(".ew-output");
  await panel.getByLabel("Requested water depth (ft)").fill("12");
  await panel.getByRole("button",{name:"Place pool point"}).click();
  await place(page,[[2170,1848]]);
  assert.match(await metrics.textContent(),/Embankment reaches.*Maximum height/);
  const ring=geometry(await download(page,panel.getByRole("button",{name:"Export dam"})));
  assert.ok(ring.features.filter(f=>f.properties.kind==="dam").length<4);
  assert.ok(ring.features.reduce((feet,f)=>feet+f.properties.length_ft,0)<1000);
  await panel.getByRole("button",{name:"Draw dam alignment"}).click();
  await place(page,[[2005,1923],[2335,1923]]);
  assert.match(await metrics.textContent(),/bypasses the dam before/);
  assert.equal(await panel.getByRole("button",{name:"Export dam"}).isDisabled(),true);
  await panel.getByRole("button",{name:"Draw dam alignment"}).click();
  await place(page,[[1950,1840],[2550,1840]]);
  assert.match(await metrics.textContent(),/limited to the sampled spill elevation/);
  const valley=geometry(await download(page,panel.getByRole("button",{name:"Export dam"})));
  assert.ok(valley.features.some(f=>f.properties.kind==="dam" && f.properties.length_ft<600));
  assert.ok(valley.features.some(f=>f.properties.kind==="overflow" && f.geometry.type==="Point"));
  await panel.getByRole("button",{name:"Play filling"}).click();
  const slider=page.locator("#scenario-timeline").getByRole("slider");
  await slider.press("End");
  await panel.getByRole("button",{name:"View in 3D"}).click();
  await page.waitForFunction(()=>Number(document.getElementById("terrain-3d").dataset.waterVertices)>0);
  await slider.press("Home");
  await page.waitForFunction(()=>document.getElementById("terrain-3d").dataset.waterVertices==="0");
});

test("drainage draws interventions, exposes reversible storm diagnostics and exports a probe and outlets",async t=>{
  const {page,panel}=await field(t,"drainage");
  const metrics=panel.locator(".ew-output");
  await panel.getByRole("button",{name:"Trace flow paths"}).click();
  await panel.getByLabel("Show watersheds").check();
  await panel.getByRole("button",{name:"Add ditch"}).click();
  await place(page,[[1810,1234],[2240,1610]]);
  await panel.getByRole("button",{name:"Add dam"}).click();
  await place(page,[[1860,1210],[1910,1280]]);
  await panel.getByRole("button",{name:"Add culvert"}).click();
  await place(page,[[1880,1150],[1940,1210]]);
  await panel.getByRole("button",{name:"Add drain",exact:true}).click();
  await place(page,[[2300,1800]]);
  await panel.getByText("Inspect flow and outlets",{exact:true}).click();
  await panel.getByRole("button",{name:"Trace from a point"}).click();
  await place(page,[[1900,1160]]);
  assert.match(await panel.locator("[data-flow-probe]").textContent(),/Terrain-derived route from the selected point/);
  const terrain=page.locator("#terrain-3d");
  const following=panel.getByRole("slider",{name:"Position along terrain route"});
  await panel.getByRole("button",{name:"Follow path in 3D"}).click();
  await terrain.waitFor();
  await page.waitForFunction(()=>document.querySelector("[data-flow-position]").valueAsNumber>.04);
  await panel.getByRole("button",{name:"Pause path"}).click();
  const paused=await following.inputValue();
  const pausedPoint=await terrain.getAttribute("data-flow-inspection");
  assert.ok(pausedPoint?.includes(","));
  await following.press("End");
  assert.equal(await following.inputValue(),"1");
  assert.notEqual(paused,"1");
  assert.notEqual(await terrain.getAttribute("data-flow-inspection"),pausedPoint);
  assert.match(await panel.locator("[data-flow-inspection] output").textContent(),/Reached/);
  await panel.getByRole("button",{name:"Replay path in 3D"}).click();
  await page.locator("#ft-tab-profile").click();
  assert.equal(await terrain.getAttribute("data-flow-inspection"),null);
  await page.locator("#ft-tab-drainage").click();
  assert.equal(await following.inputValue(),"0");
  await following.press("ArrowRight");
  assert.ok(await terrain.getAttribute("data-flow-inspection"));
  await panel.getByRole("button",{name:"Stop following"}).click();
  assert.equal(await terrain.getAttribute("data-flow-inspection"),null);
  await panel.getByLabel("Show buried structures in 3D").check();
  const gis=geometry(await download(page,panel.getByRole("button",{name:"Export drainage"})));
  for (const kind of ["outlet","culvert","drain","dam","flow probe"])
    assert.ok(gis.features.some(f=>f.properties.kind===kind),kind);
  await panel.getByText("Rainfall and surface storage",{exact:true}).click();
  await panel.getByLabel("Storm length (min)").fill("7");
  await panel.getByRole("button",{name:"Locate rainfall"}).click();
  await place(page,[[1900,1160]]);
  const slider=page.locator("#scenario-timeline").getByRole("slider");
  await slider.press("ArrowRight");
  const frame=await metrics.textContent();
  assert.match(frame,/5 minutes.*Applied rain.*Infiltrated/);
  assert.match(await panel.locator("[data-pipe-runoff]").textContent(),/Culvert/);
  await slider.press("End");
  assert.match(await metrics.textContent(),/367 minutes.*Rain ended/);
  await slider.press("Home");
  await slider.press("ArrowRight");
  assert.equal(await metrics.textContent(),frame);
  await panel.getByRole("button",{name:"View in 3D"}).click();
  await page.waitForFunction(()=>{
    const canvas=document.getElementById("terrain-3d");
    return canvas.dataset.xray==="true" && Number(canvas.dataset.structureVertices)>0;
  });
});
