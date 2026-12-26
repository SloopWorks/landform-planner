import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright";

test("invalid selected field cannot load its predecessor; manual choices and restored cameras remain independent",async()=>{
  const browser=await chromium.launch({args:["--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
  try{
    const page=await browser.newPage();
    await page.route("https://tiles.openfreemap.org/styles/liberty",r=>r.fulfill({json:{version:8,sources:{},layers:[{id:"bg",type:"background",paint:{"background-color":"#eef2ee"}}]}}));
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    const url=process.env.LANDFORM_URL||new URL("../../index.html",import.meta.url).href;
    await page.goto(url);
    const open=()=>page.locator("#explorer-button").click(),ui=k=>page.locator('[data-ui="'+k+'"]');
    await open();
    await ui("outline-file").setInputFiles(fileURLToPath(new URL("./fixtures/west-east-with-hole.geojson",import.meta.url)));
    await page.getByRole("heading",{name:"West field"}).waitFor();
    await ui("field-choice").selectOption("1");
    assert.equal(await ui("load").isDisabled(),true);
    assert.equal(await ui("location-name").innerText(),"East field");
    assert.match(await ui("load-status").innerText(),/holes/);
    await ui("field-choice").selectOption("0");
    assert.equal(await ui("load").isEnabled(),true);
    await ui("reset").click();
    assert.equal(await ui("field-choice-row").isVisible(),false);
    // Hold a file read open while the user selects an unrelated property.
    await page.evaluate(() => {
      const read = File.prototype.text;
      File.prototype.text = async function () {
        if (this.name === "stale.geojson") {
          await new Promise(resolve => { window.releaseDelayedField = resolve; });
        }
        return read.call(this);
      };
    });
    await ui("outline-file").setInputFiles({
      name: "stale.geojson", mimeType: "application/geo+json",
      buffer: await readFile(new URL("./fixtures/west-east-with-hole.geojson",import.meta.url))
    });
    await page.waitForFunction(() => typeof window.releaseDelayedField === "function");
    assert.equal(await ui("load").isDisabled(),true);
    await ui("query").fill("49.3, -123.1");await ui("query").press("Enter");
    await page.waitForFunction(()=>Math.abs(JSON.parse(localStorage.getItem("landform-explorer-camera-v1")||"null")?.lat-49.3)<.005);
    await page.evaluate(() => window.releaseDelayedField());
    await page.waitForFunction(() => document.querySelector('[data-ui="location-name"]').textContent === "GPS study area");
    assert.equal(await ui("field-choice-row").isVisible(),false);
    assert.equal(await ui("load").isEnabled(),true);
    const stored=()=>page.evaluate(()=>JSON.parse(localStorage.getItem("landform-explorer-camera-v1")));
    if(!await ui("area-width").isVisible())await ui("toggle-details").click();
    await ui("area-width").selectOption("400");
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem("landform-explorer-camera-v1")).areaWidth==="400");
    const first=await stored();
    await page.reload();await open();await ui("map").locator("canvas").waitFor();
    assert.equal(await ui("location-name").innerText(),"GPS study area");
    assert.equal(await ui("area-width").inputValue(),"400");
    assert.match(await ui("coordinates").innerText(),/49.30000, -123.10000/);
    assert.ok(Math.abs((await stored()).zoom-first.zoom)<.01);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
