import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { readFile } from "node:fs/promises";
import { unzipSync, strFromU8 } from "fflate";
import { chromium } from "playwright";

const url = process.env.LANDFORM_URL || new URL("../../index.html", import.meta.url).href;
let browser;
before(async () => {
  browser = await chromium.launch({ args:["--use-angle=swiftshader","--enable-unsafe-swiftshader"] });
});
after(async () => browser?.close());

async function open(t, tool) {
  const page=await browser.newPage({ viewport:{width:1440,height:1020}, acceptDownloads:true });
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  t.after(async ()=>{ await page.close(); assert.deepEqual(errors,[]); });
  await page.goto(url);
  await page.locator("#atlas-field-tab").click();
  await page.locator("#ft-tab-"+tool).click();
  const panel=page.locator("#ft-panel-"+tool);
  return {
    page,panel,canvas:page.locator("#terrain-3d"),seek:page.locator("#scenario-timeline input"),
    field:key=>panel.locator('[data-field="'+key+'"]'),
    action:key=>panel.locator('[data-ir-action="'+key+'"]'),
    section:title=>panel.getByText(title,{exact:true}),
    select:panel.locator("[data-ir-select]"),
    note:panel.locator("[data-ir-note]").first()
  };
}

async function exportBundle(view, name) {
  const [download]=await Promise.all([view.page.waitForEvent("download"),view.action("export").click()]);
  assert.equal(download.suggestedFilename(),name+".zip");
  const entries=unzipSync(new Uint8Array(await readFile(await download.path())));
  const {features}=JSON.parse(strFromU8(entries[name+".geojson"]));
  assert(entries[name+".kml"]);
  assert(entries["lines.shp"] && entries["lines.dbf"] && entries["lines.prj"]);
  return features;
}

async function mapPoint(page, [x,y]) {
  const map=page.locator("#map");
  await map.scrollIntoViewIfNeeded();
  const point=await map.evaluate((svg,[x,y])=>{
    const p=svg.createSVGPoint();
    p.x=x; p.y=y;
    const screen=p.matrixTransform(svg.getScreenCTM());
    return {x:screen.x,y:screen.y};
  },[x,y]);
  await page.mouse.click(point.x,point.y);
}

async function nextFrame(view) {
  await view.page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  return view.canvas.evaluate(c=>c.toDataURL());
}

test("tile exports feasible runs, changes spatial recovery, and honors burial limits after moving the pump", async t => {
  const v=await open(t,"tile");
  const lines=(await exportBundle(v,"tile")).filter(f=>["main","lateral"].includes(f.properties.class));
  assert(lines.length>12);
  assert(lines.every(({properties:p})=>p.depth_ft>=3.75-1e-6 && p.maxdep_ft<=12+1e-6 && p.cover_ft>=.5-1e-6));
  assert(lines.every(({properties:p})=>p.dep_dn_ft>0 && p.dep_up_ft>0 && p.pipe_in>=4 && p.cost_usd>=0));
  await v.section("After a storm").click();
  await v.seek.press("Home");
  const href=v.page.locator("#map [data-field-work] image");
  const startRaster=await href.getAttribute("href");
  await v.seek.press("End");
  assert.notEqual(await href.getAttribute("href"),startRaster);
  await v.field("recoveryCase").selectOption("Without tile");
  const without=await href.getAttribute("href");
  await v.field("recoveryCase").selectOption("With tile");
  assert.notEqual(await href.getAttribute("href"),without);
  await v.section("3D pipe cutaway").click();
  await v.action("3d").click();
  await v.canvas.waitFor();
  const xray=await nextFrame(v);
  await v.field("xray").uncheck();
  assert.notEqual(await nextFrame(v),xray);
  await v.page.locator("#view-map").click();
  await v.section("Layout editor").click();
  await v.select.selectOption({label:"Gravity outlet"});
  await v.section("Pipe, outlet and cost assumptions").click();
  await v.field("outletType").selectOption("Pump");
  await v.action("outlet").click();
  await mapPoint(v.page,[2110,1290]);
  await v.page.locator("#field-draw-bar").waitFor({state:"hidden"});
  if (await v.action("export").isEnabled()) {
    // A pointer pick lands on a display pixel. Around this position the remainder
    // is small, but every retained run still has to meet the same burial limits.
    const uphill=(await exportBundle(v,"tile")).filter(f=>["main","lateral"].includes(f.properties.class));
    assert(uphill.length < lines.length / 2);
    assert(uphill.every(({properties:p})=>p.depth_ft>=3.75-1e-6 && p.maxdep_ft<=12+1e-6 && p.cover_ft>=.5-1e-6));
  }
  await v.field("maxDepth").fill("3.5");
  await v.field("maxDepth").press("Tab");
  assert.equal(await v.action("export").isEnabled(),false);
  assert.match(await v.note.textContent(),/Maximum invert depth must allow target depth/);
});

test("a second outlet and levee edits retain their geographic identity through GIS export", async t => {
  const v=await open(t,"tile");
  await v.section("Layout editor").click();
  await v.action("add-outlet").click();
  await mapPoint(v.page,[1720,2010]);
  await v.page.locator("#field-draw-bar").waitFor({state:"hidden"});
  assert.equal(await v.select.locator("option").filter({hasText:/outlet/i}).count(),2);
  const stations=(await exportBundle(v,"tile")).filter(f=>f.properties.class==="outlet");
  assert.equal(stations.length,2);
  assert.notDeepEqual(stations[0].geometry.coordinates,stations[1].geometry.coordinates);
  await v.page.locator("#ft-tab-levees").click();
  const l=await swapToLevees(v);
  const base=(await exportBundle(l,"levees")).find(f=>f.properties.name==="Levee 1");
  await l.section("Edit levees and irrigation").click();
  await l.select.selectOption({label:"Levee 1"});
  await l.action("remove").click();
  assert.equal((await exportBundle(l,"levees")).some(f=>f.properties.route_id===base.properties.route_id),false);
  await l.field("interval").fill("5");
  await l.field("interval").press("Tab");
  const changed=(await exportBundle(l,"levees")).find(f=>f.properties.name==="Levee 1");
  assert(changed && changed.properties.elev_ft !== base.properties.elev_ft);
  await l.action("3d").click();
  await l.canvas.waitFor();
  await l.section("Paddy water and spills").click();
  const crest=await nextFrame(l);
  await l.field("height").fill("2");
  await l.field("height").press("Tab");
  assert.notEqual(await nextFrame(l),crest);
});

function swapToLevees(view) {
  const panel=view.page.locator("#ft-panel-levees");
  return {...view,panel,
    field:key=>panel.locator('[data-field="'+key+'"]'),
    action:key=>panel.locator('[data-ir-action="'+key+'"]'),
    section:title=>panel.getByText(title,{exact:true}),
    select:panel.locator("[data-ir-select]")
  };
}
