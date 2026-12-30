import test from "node:test";
import assert from "node:assert/strict";
import { loadGlobalImagery } from "../global-terrain.mjs";
import { feature, frame, install, tiff } from "./fixtures/sentinel-scenes.mjs";

for (const format of ["raster:bands", "bands", "nodata", "raster:nodata"]) {
  test("a declared " + format + " fill controls the overview and pinned zoom", async t => {
    const row = feature(1);
    function declare(key, nodata, count) {
      row.assets[key][format] = format.endsWith("bands")
        ? Array(count).fill({ data_type: "uint8", nodata }) : nodata;
    }
    declare("scl", 4, 1);
    declare("visual", 17, 3);
    const logs = install(t, [row], (_, mask) => mask
      ? tiff(true, i => i === 0 ? 4 : 6)
      : tiff(false, i => i === 8 ? 17 : 100));
    const view = await loadGlobalImagery({ frame });
    assert.equal(view.coverage, 59 / 64);
    assert.equal(view.scenes[0].maskNoData, 4);
    assert.equal(view.scenes[0].rgbNoData, 17);
    const zoom = await loadGlobalImagery({ frame, scenes: view.scenes });
    assert.equal(zoom.coverage, 59 / 64);
    assert.deepEqual(logs.displays[0], logs.displays[1]);
    assert.ok([0, 1, 2, 8, 9].every(i => logs.displays[1][4*i+3] === 0));
    assert.equal(logs.requests.length, 5);
  });
}

test("a wholly missing SCL plane cannot authorize color, even at a nominally clear code", async t => {
  const row = feature(1);
  row.assets.scl["raster:bands"] = [{ nodata: 4 }];
  const logs = install(t,[row]);
  assert.equal(await loadGlobalImagery({frame}), null);
  assert.equal(logs.requests.length, 2);
});

for (const edit of [
  { "raster:bands":[{ nodata: -1 }] },
  { bands:[{ nodata: "nan" }] },
  { nodata: 256 },
  { nodata: 4.6 },
  { bands:[null] },
  { "raster:bands":[{ data_type:"uint16" }] },
  { bands:[{ nodata: 4 }], nodata: 5 },
  { bands:[{ nodata: 4 },{ nodata: 6 },{ nodata: 5 }] },
  { "proj:epoch": 2023.5 },
]) test("an unsupported declaration excludes the conflicting scene • " + JSON.stringify(edit), async t => {
  const a=feature(1), b=feature(1), good=feature(2);
  Object.assign(b.assets.visual,edit);
  let entries = [a,b,good];
  const logs = install(t,()=>entries);
  for (const order of [[a,b,good],[b,a,good],[b,good]]) {
    entries = order;
    const image=await loadGlobalImagery({frame});
    assert.deepEqual(image.inspection.observations.map(o=>o.id),[good.id]);
  }
  assert.ok(!logs.requests.some(u=>u.pathname.includes(a.id)));
});

for (const scope of ["item", "visual", "scl"]) for (const [field, value] of [
  ["proj:projjson", { id: { authority: "EPSG", code: 32656 } }],
  ["proj:wkt2", 'PROJCRS["WGS 84 / UTM zone 56N",ID["EPSG",32656]]'],
]) test("an unsupported " + scope + " " + field + " withdraws only that scene before raster reads", async t => {
  const clean = feature(1), disputed = feature(1), other = feature(2);
  const target = scope === "item" ? disputed.properties : disputed.assets[scope];
  target["proj:epsg"] = frame.epsg;
  target[field] = value;
  let records = [clean];
  const logs = install(t, () => records);
  const [held] = (await loadGlobalImagery({ frame })).scenes;
  const start = logs.requests.length;
  for (records of [[clean, disputed, other], [disputed, clean, other], [disputed, other]]) {
    const withdrawals = [];
    const image = await loadGlobalImagery({ frame, recheck(id) {
      if (id === clean.id) return { scene: held, withdraw: reason => withdrawals.push(reason) };
    } });
    assert.deepEqual(image.inspection.observations.map(o => o.id), [other.id]);
    assert.equal(withdrawals.length, 1);
    assert.match(withdrawals[0], /conflicting.*ID/i);
  }
  assert.ok(!logs.requests.slice(start).some(url => url.pathname.includes(clean.id)));
});

test("an alternate CRS without an item code still conflicts with another record for the same ID", async t => {
  const clean = feature(1), disputed = feature(1), other = feature(2);
  delete disputed.properties["proj:epsg"];
  disputed.properties["proj:projjson"] = { id: { authority: "EPSG", code: 32656 } };
  const logs = install(t, [clean, disputed, other]);
  const image = await loadGlobalImagery({ frame });
  assert.deepEqual(image.inspection.observations.map(o => o.id), [other.id]);
  assert.equal(logs.requests.length, 3);
});

test("null WKT2 and PROJJSON neither override a checked EPSG code nor supply a missing one", async t => {
  const clean = feature(1), duplicate = feature(1), missing = feature(2);
  for (const row of [duplicate, missing]) {
    delete row.properties["proj:epsg"];
    for (const target of [row.properties, row.assets.visual, row.assets.scl]) {
      target["proj:wkt2"] = null;
      target["proj:projjson"] = null;
    }
  }
  duplicate.properties["proj:code"] = "EPSG:32756";
  const logs = install(t, [clean, duplicate, missing]);
  const image = await loadGlobalImagery({ frame });
  assert.deepEqual(image.inspection.observations.map(o => o.id), [clean.id]);
  assert.deepEqual(image.inspection.catalog, { returned: 3, rejected: 1, filtered: 0, duplicates: 1 });
  assert.equal(logs.requests.length, 3);
});

test("equivalent fill aliases agree, conflicting STAC entries never win by order", async t => {
  const a=feature(1), b=feature(1), good=feature(2);
  a.assets.scl["raster:bands"]=[{nodata:0}];
  b.assets.scl.bands=[{nodata:0}];
  let entries=[a,b,good];
  const logs=install(t,()=>entries);
  assert.equal((await loadGlobalImagery({frame})).inspection.checked,2);
  b.assets.scl.bands[0].nodata=4;
  for (entries of [[a,b,good],[b,a,good]]) {
    const image=await loadGlobalImagery({frame});
    assert.deepEqual(image.inspection.observations.map(o=>o.id),[good.id]);
  }
  assert.equal(logs.requests.length,11);
});

test("an explicit catalog fill must agree with the TIFF and remain bound to the zoom", async t => {
  const row = feature(1);
  row.assets.visual["raster:bands"] = [{nodata:17}];
  let fill = "18\0";
  install(t,[row], (_, mask) => mask ? tiff(true,4) :
    tiff(false,i => i === 1 ? 17 : 120,8,fill ? {GDAL_NODATA:fill} : {}));
  await assert.rejects(loadGlobalImagery({frame}), { code:"raster-grid" });
  fill="17\0";
  delete row.assets.visual["raster:bands"];
  const view = await loadGlobalImagery({frame});
  assert.equal(view.coverage,63/64);
  assert.equal(view.scenes[0].rgbNoData,17);
  fill=undefined;
  assert.equal((await loadGlobalImagery({frame,scenes:view.scenes})).coverage,63/64);
  fill="18\0";
  await assert.rejects(loadGlobalImagery({frame,scenes:view.scenes}), { code:"raster-grid" });
});

// Real big-endian directories and range decoding. Duplicate the first IFD
// with a different subfile role, retaining the same synthetic data offsets.
function addDirectory(source, mode) {
  const bytes=Buffer.from(source), start=bytes.readUInt32BE(4);
  const end=start+2+12*bytes.readUInt16BE(start);
  const extra=Buffer.from(bytes.subarray(start,end+4));
  let tag=2;
  while (extra.readUInt16BE(tag)!==305) tag+=12; // Replace Software.
  extra.writeUInt16BE(mode==="nested"?330:254,tag);
  extra.writeUInt16BE(4,tag+2);
  extra.writeUInt32BE(1,tag+4);
  extra.writeUInt32BE(mode==="mask"?4:1,tag+8);
  bytes.writeUInt32BE(bytes.length,end);
  if (mode==="cycle") extra.writeUInt32BE(bytes.length,extra.length-4);
  return Uint8Array.from(Buffer.concat([bytes,extra])).buffer;
}

function baseDirectory(mode) {
  // geotiff's test writer does not emit these tags. Reuse its ASCII
  // Software entry, including the offset when the payload is long.
  const name=mode==="metadata" ? "NODATA_VALUES" : "STATISTICS_MAXIMUM";
  const value='<GDALMetadata><Item name="'+name+'">4</Item></GDALMetadata>\0';
  const source=tiff(true,4,8,{Software:value});
  const bytes=Buffer.from(source);
  let offset=bytes.readUInt32BE(4)+2;
  while (bytes.readUInt16BE(offset)!==305) offset+=12;
  if (mode==="base mask") {
    bytes.writeUInt16BE(254,offset);
    bytes.writeUInt16BE(4,offset+2);
    bytes.writeUInt32BE(1,offset+4);
    bytes.writeUInt32BE(4,offset+8);
  } else bytes.writeUInt16BE(42112,offset);
  return source;
}

for (const mode of ["mask","nested","base mask","metadata","cycle","overview","statistics"]) {
  test("TIFF support is checked before the first small crop • " + mode, async t => {
    const row = feature(1), good = feature(2);
    const sample = ["base mask","metadata","statistics"].includes(mode)
      ? baseDirectory(mode) : addDirectory(tiff(true,4),mode);
    install(t,[row,good],(id,mask) => id === row.id && mask ? sample : tiff(mask,mask?4:120));
    const view=await loadGlobalImagery({frame});
    const ids=view.inspection.observations.map(o=>o.id).sort();
    assert.deepEqual(ids,(mode==="overview" || mode==="statistics")?[row.id,good.id]:[good.id]);
  });
}
