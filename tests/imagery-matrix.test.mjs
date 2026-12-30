import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { imageryDeliveries } from "../shared/sources/imagery.ts";
import { sourceFor } from "../shared/sources/atlas.ts";
import { referenceLayers } from "../field-data.mjs";
import { imageryBinding } from "../worker/providers/imagery-catalog.ts";

// The catalog validator requires a printable single-line value in each
// field. Read quoted commas and doubled quotes without adding a runtime CSV
// dependency to either client.
function table(name) {
  const path = new URL("../explorations/data-sources/catalog/" + name + ".csv", import.meta.url);
  const [header, ...rows] = readFileSync(path, "utf8").trimEnd().split(/\r?\n/);
  const keys = header.split(",");
  const result = new Map();
  for (const line of rows) {
    const values = [...(line + ",").matchAll(/(?:"((?:[^"]|"")*)"|([^,"]*)),/g)]
      .map(([,quoted,plain]) => quoted === undefined ? plain : quoted.replaceAll('""','"'));
    assert.equal(values.length,keys.length,name + " field count");
    assert.ok(!result.has(values[0]),name + " unique identifier");
    result.set(values[0],Object.fromEntries(keys.map((key,i)=>[key,values[i]])));
  }
  return result;
}

const decisions = table("imagery-deliveries");
test("Every delivery names a catalog product and rights decision. All jurisdictions have a separate status.",()=>{
  const products=table("sources"),rights=table("rights");
  assert.deepEqual(new Set(products.keys()),new Set(rights.keys()));
  const areas=table("imagery-jurisdictions");
  assert.equal(areas.size,56);
  assert.deepEqual(new Set(areas.keys()),new Set(table("jurisdictions").keys()));
  for(const row of decisions.values()){
    assert.ok(products.has(row.product),row.id);
    for(const operation of ["persistent_cache","redistribution","training"])
      assert.equal(row[operation],"No",row.id+" "+operation);
    for(const operation of ["storage","sharing","exports","offline"]) {
      const print = operation === "exports" && row.id === "worldcover-reference";
      assert.equal(row[operation], print ? "Print" : row.live==="Original"?"Original":"No",row.id+" "+operation);
    }
  }
});

test("the 2021 median composite permits only a credited print beyond temporary display", () => {
  const record = decisions.get("worldcover-reference");
  const source = referenceLayers.find(row => row.id === "satellite");
  assert.equal(record?.product,"esa-worldcover-s2-2021");
  assert.equal(record.live,source.enabled ? "Display" : "Off");
  assert.equal(record.url,source.link);
  assert.ok(record.delivery.includes(source.wms));
  assert.ok(record.acquisition.includes(source.time));
  assert.equal(record.exports,"Print");
  assert.equal(record.derived,"View");
  assert.equal(record.commercial,"Review");
  assert.ok(source.credit.includes("creativecommons.org/licenses/by/4.0/"));
});

test("Each regional and national delivery agrees with its executable binding, operation and lifetime",()=>{
  for(const d of imageryDeliveries){
    const row=decisions.get(d.id);
    assert.equal(row?.product,d.product,d.id);
    assert.equal(row.live,d.enabled ? (d.operation === "display" ? "Display":"Analysis") : "Off");
    assert.equal(row.browser_cache,d.enabled?"Memory":"No");
    assert.deepEqual(d.destinations,[]);
    assert.equal(imageryBinding(d.id)?.service,d.enabled ? row.url : undefined);
  }
  const atlas={ hls:["hls-scenes","hls-native","hls-reference"], opera:["cmr-opera","gibs-opera"] };
  for(const [id,keys] of Object.entries(atlas)){
    const registered=sourceFor(id);
    assert.deepEqual(registered.destinations,[]);
    for(const key of keys) assert.equal(decisions.get(key).product,registered.product,key);
  }
  const other=new Set(["earth-search","s2-view","nc-exposures","worldcover-reference",...Object.values(atlas).flat()]);
  const legacy=new Set(["usgs-overview","fpac-overview","s2-overview"]);
  for (const [id,d] of decisions) {
    assert.equal(d.live==="Original",legacy.has(id),id);
    if(d.live!=="Off" && !legacy.has(id) && !other.has(id))
      assert.ok(imageryDeliveries.some(e=>e.enabled && e.id===id),id);
  }
});

test("long contributor notices are available once in the source detail, separate from the compact map credit", async () => {
  const { imageryAcknowledgements } = await import("../landscape/imagery-inspect.ts");
  for (const id of ["tx-brazos-2019","tx-smith-2016"]) {
    const record = decisions.get(id);
    const lines = imageryAcknowledgements([id+":1",id+":2"]);
    assert.deepEqual(lines, [record.attribution]);
  }
  const requested = "Map services and data available from U.S. Geological Survey, National Geospatial Program.";
  assert.deepEqual(imageryAcknowledgements(["original","usgs-naip:15"],"usgs-naip"),[requested]);
  assert.ok(decisions.get("usgs-naip").attribution.includes(requested));
  assert.deepEqual(imageryAcknowledgements(["original","arbitrary:42","fpac-naip:15"]),[]);
});
