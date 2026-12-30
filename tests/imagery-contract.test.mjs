import assert from "node:assert/strict";
import test from "node:test";
import {
  imagerySource,
  imageryDeliveries,
  defineImagery,
} from "../shared/sources/imagery.ts";
import {
  imageryPath,
  minimumRequestSpacingM,
  parseImageryRequest,
  readImageryCatalog,
  readImageryConflicts,
  imagePins,
} from "../shared/providers/imagery-contract.ts";

test("request floors retain their service-specific units and published native spacing", () => {
  for (const [id, metres] of [
    ["usgs-naip", 0.15], ["fpac-naip", 0.3], ["in-current", 0.0762],
    ["nc-2024", 600 / 3937], ["ct-2023", 300 / 3937],
  ]) {
    assert.equal(minimumRequestSpacingM(imagerySource(id)), metres, id);
  }
});

const frame = {
  epsg: 32617,
  west: 557000,
  south: 4002000,
  east: 557512,
  north: 4002512,
  columns: 512,
  rows: 512,
};
const rings = [
  [
    [557000, 4002000],
    [557000, 4002512],
    [557256, 4002512],
    [557256, 4002000],
    [557000, 4002000],
  ],
];
const pin = {
  id: 201,
  native: 0.3,
  date: "2023-06-12",
  year: 2023,
  revision: "a".repeat(64),
  rings,
};
const name = "usgs-naip";
const result = {
  version: 1,
  delivery: name,
  frame,
  items: [pin],
  exposures: [],
  limited: false,
};

test("fixed products, editions and empty preview destinations are separate from the host", () => {
  const source = imagerySource(name);
  assert.equal(source.product, "usda-naip");
  assert.equal(imagerySource("fpac-naip").product, source.product);
  assert.equal(imagerySource("nc-2024").operation, "display");
  assert.equal(imagerySource("nc-rgbn").operation, "analysis");
  assert.equal(imagerySource("dc-2025").native, 0.08);
  assert.ok(imagerySource("ct-2023").native < 0.077);
  assert.ok(
    imageryDeliveries.every(
      (d) =>
        Object.isFrozen(d) &&
        Object.isFrozen(d.destinations) &&
        d.destinations.length === 0,
    ),
  );
  assert.equal(imagerySource("massgis-2025"), undefined);
  assert.equal(imagerySource("retired"), undefined);
  assert.equal(
    defineImagery([{ ...source, enabled: false }]).get(name),
    undefined,
  );
  assert.throws(() => defineImagery([source, source]));
  for (const delta of [
    { id: "../x" },
    { destinations: ["offline"] },
    { host: "https://example.test" },
    { version: 2 },
    { credit: "" },
  ])
    assert.throws(() => defineImagery([{ ...source, ...delta }]));
});

test("a request binds just the seven projected fields, route, version and exact pin revision", () => {
  const path = imageryPath(
    name,
    { ...frame, lon: -80, lat: 36, name: "test", address: "omitted" },
    [pin],
  );
  const url = new URL(path, "https://test.invalid");
  assert.equal(url.pathname, "/api/imagery/usgs-naip/image");
  assert.deepEqual(
    [...url.searchParams.keys()].sort(),
    [...Object.keys(frame), "pins", "v"].sort(),
  );
  const parsed = parseImageryRequest(url);
  assert.equal(parsed.delivery.id, name);
  assert.deepEqual(parsed.frame, frame);
  assert.equal(parsed.pins, imagePins([pin]));
  assert.equal(
    parseImageryRequest(new URL(imageryPath(name, frame), url)).pins,
    undefined,
  );
  for (const [k, v] of [
    ["foo", "x"],
    ["v", "0"],
    ["pins", "12"],
    ["pins", ""],
    ["columns", "512.1"],
    ["rows", "2048"],
    ["north", "NaN"],
    ["east", "557005"],
    ["epsg", "4326"],
    ["west", "557513"],
    ["south", "-1"],
  ]) {
    const copy = new URL(url);
    copy.searchParams.set(k, v);
    assert.equal(parseImageryRequest(copy), undefined, k + "=" + v);
  }
  const twice = new URL(url);
  twice.searchParams.append("rows", "512");
  assert.equal(parseImageryRequest(twice), undefined);
  for (const path of [
    "nc-2024/catalog",
    "massgis-2025/image",
    "unknown/image",
    "usgs-naip/other",
    "dc-2025/image",
  ]) {
    const copy = new URL(url);
    copy.pathname = "/api/imagery/" + path;
    assert.equal(parseImageryRequest(copy), undefined, path);
  }
  assert.throws(() => imageryPath(name, frame, [pin, pin]));
  assert.throws(() => imageryPath(name, frame, [pin, { ...pin, id: 202 }]));
});

test("an intersecting catalog cannot change extent, precision, version, source or date", () => {
  const read = (obj) => readImageryCatalog(obj, name, frame);
  assert.deepEqual(read(result), result);
  for (const delta of [
    { version: 2 },
    { delivery: "fpac-naip" },
    { frame: { ...frame, east: 557513 } },
    { items: [pin, pin] },
    { extra: "ignored" },
    { exposures: [{ date: "2023-06-12", rings }] },
  ])
    assert.throws(() => read({ ...result, ...delta }));
  for (const delta of [
    { id: 0 },
    { revision: "" },
    { date: "2023-02-29" },
    { year: 2022 },
    { native: 0.0001 },
    { native: NaN },
    { rings: [] },
    { rings: [rings[0].slice(1)] },
    {
      rings: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0],
        ],
      ],
    },
  ])
    assert.throws(() => read({ ...result, items: [{ ...pin, ...delta }] }));
});

test("regional editions keep published intervals and sampling distinct from a local flight", () => {
  for (const [id, native, start, end] of [
    ["nh-2021", 600 / 3937, "2021-04-09", "2022-05-09"],
    ["vt-2023", 0.15, "2023-04-13", "2023-05-07"],
    ["vt-2024", 0.30, "2024-04-16", "2024-06-01"],
    ["tx-brazos-2019", 0.1524, "2019-01-01", "2019-01-31"],
    ["tx-smith-2016", 0.1524, "2016-01-01", "2016-01-31"],
    ["on-swoop-2025", 0.16, "2025-03-13", "2025-11-24"],
    ["on-swoop-2020", 0.16, "2020-03-07", "2020-05-20"],
    ["on-scoop-2023", 0.16, "2023-04-08", "2024-04-24"],
    ["on-scoop-2018", 0.16, "2018-03-22", "2019-05-27"],
    ["on-drape-2024", 0.16, "2024-03-12", "2024-05-31"],
    ["on-drape-2019", 0.16, "2019-04-25", "2020-05-22"],
    ["on-coop-2021", 0.20, "2021-04-02", "2021-06-01"],
    ["on-nwoop-2022", 0.20, "2022-05-15", "2022-11-02"],
    ["on-scoop-2013", 0.20, "2013-04-26", "2013-05-08"],
    ["on-drape-2014", 0.20, "2014-04-28", "2014-06-07"],
    ["on-swoop-2015", 0.20, "2015-04-12", "2015-05-23"],
    ["on-algonquin-2015", 0.20, "2015-05-06", "2015-05-14"],
    ["on-coop-2016", 0.20, "2016-05-06", "2016-06-10"],
    ["on-nwoop-2017", 0.20, "2017-05-07", "2017-05-19"],
  ]) {
    const d = imagerySource(id);
    assert.ok(d, id);
    assert.equal(d.operation, "display");
    assert.deepEqual(d.destinations, []);
    assert.deepEqual([d.native, d.start, d.end], [native, start, end], id);
  }
  assert.equal(imagerySource("nz-dunedin-2024"), undefined);
  assert.equal(imagerySource("mo-2023"), undefined);
});

test("GeoNB narrows each verified acquisition to the correct province, year and GSD",async()=>{
  const {default:proj4}=await import("proj4");
  const {validImageryFrame}=await import("../shared/providers/imagery-contract.ts");
  const at=(lon,lat)=>{
    const epsg=lon < -66 ? 32619 : 32620;
    const [x,y]=proj4("EPSG:4326","EPSG:"+epsg,[lon,lat]).map(Math.round);
    return {epsg,west:x-50,east:x+50,south:y-50,north:y+50,columns:640,rows:640};
  };
  for(const [year,lon,lat] of [[2014,-64.77,46.1],[2015,-66.6,45.95],[2016,-66.2,47],
    [2017,-66.2,46.4],[2021,-64.52,46.22],[2023,-66.65,45.95],[2025,-65.4,45.88]]){
    const id="nb-"+year, source=imagerySource(id);
    assert.equal(source?.product,"geonb-ortho");
    assert.equal(source.start,year+"-01-01");
    assert.equal(source.end,year+"-12-31");
    assert.equal(source.native,year===2025?.15:.075);
    assert.match(source.credit,/Service New Brunswick.*Open Government Licence – New Brunswick/);
    const area=at(lon,lat);
    assert.ok(validImageryFrame(source,area),id);
    for(const other of [at(-68.4,46.59),at(-63.6,46.24),at(-81.2,43.1),{...area,epsg:32617}])
      assert.equal(validImageryFrame(source,other),false);
    const {west:w,east:e,south:s,north:n}=area;
    const record={...pin,year,native:source.native,date:null,rings:[[[w,n],[w,s],[e,s],[e,n],[w,n]]]};
    const check=extra=>readImageryCatalog({delivery:id,frame:area,version:1,items:[{...record,...extra}],
      exposures:[],limited:false},id,area);
    assert.equal(check({}).items[0].year,year);
    for(const invalid of [{year:null},{year:year-1},{date:year+"-06-01"},{native:.05}])
      assert.throws(()=>check(invalid));
  }
  for(const id of ["nb-2024","nb-2022","nb-2020","nb-saintjohn-2025"])
    assert.equal(imagerySource(id),undefined);
});

test("withdrawals are bounded, ordered, and disjoint from Indiana catalog items", () => {
  const partial = { ...result, delivery:"in-current", limited:true,
    items:Array.from({length:12}, (_,i) => ({...pin, id:100+i})) };
  const full = { ...partial, limited:false, items:[] };
  assert.equal(readImageryConflicts(null, result), undefined);
  assert.equal(readImageryConflicts(null, partial), undefined);
  assert.deepEqual([...readImageryConflicts("2,10,2147483647", partial)], [2,10,2147483647]);
  const ids = n => Array.from({length:n}, (_,i) => i+1).join(",");
  assert.equal(readImageryConflicts(ids(50), full).size, 50);
  assert.equal(readImageryConflicts(ids(37), partial).size, 37);
  for (const [value, catalog] of [["2", result], [ids(51), full], [ids(38), partial],
    ["2", {...partial, items:[]}], ["100", partial]]) {
    assert.throws(() => readImageryConflicts(value, catalog), /conflict/i);
  }
  for (const value of ["", "2,2", "10,2", "0", "-1", "01", "1.1", "1, 2", "1,", "1e1", "2147483648", "7".repeat(550)])
    assert.throws(() => readImageryConflicts(value, full), /conflict/i);
});
