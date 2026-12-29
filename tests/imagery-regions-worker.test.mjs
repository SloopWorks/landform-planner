import assert from "node:assert/strict";
import test from "node:test";
import proj4 from "proj4";
import worker from "../worker/index.mjs";

// Synthetic squares well inside the dispatch masks. Only the test transport
// receives these windows, never an imagery provider.
function square(epsg, lon, lat) {
  const [x, y] = proj4("EPSG:4326", "EPSG:" + epsg, [lon, lat]).map(Math.round);
  return { epsg, west: x - 64, south: y - 64, east: x + 64, north: y + 64, columns: 128, rows: 128 };
}
const nh = square(32619, -71.55, 43.2);
const vt = square(32618, -72.58, 44.26);
const brazos = square(32614, -96.32, 30.63);
const smith = square(32615, -95.3, 32.35);
const drape = square(32618, -75.75, 45.3);
const swoop = square(32617, -81.25, 42.99);
const scoop = square(32617, -78.32, 44.3);
const coop = square(32617, -81, 46.5);
const nwoop = square(32616, -89.3, 48.4);
const algonquin = square(32617, -78.5, 45.6);

const vermont = "https://maps.vcgi.vermont.gov/arcgis/rest/services/EGC_services/";
const texas = "https://imagery.geographic.texas.gov/server/rest/services/StratMap/";
const ontario =
  "https://ws.geoservices.lrc.gov.on.ca/arcgis5/rest/services/AerialImagery/GEO_Imagery_Data_Service_";
const recent = ontario + "2023to2027",
  archive = ontario + "2018to2022",
  earlier = ontario + "2013to2017";
const primary = (LowPS) => ({ OBJECTID: 8, Name: "Synthetic", Category: 1, LowPS });
const stratMap = { objectid: 8, name: "Synthetic", category: 1, lowps: 0.1524003 };
const current = (Project) => ({ ...primary(0.16), Project });
const historical = (Project, Resolution_m, StartYear, EndYear = StartYear) => ({
  ...primary(Resolution_m),
  Project,
  Resolution_m,
  StartYear,
  EndYear,
});
const drape19 = historical("DRAPE2019", 0.16, 2019, 2020);
const profiles = [
  [
    "nh-2021",
    nh,
    "https://nhgeodata.unh.edu/image/rest/services/ImageServices/NH_2021_2022_6in_tiled",
    primary(0.15240030480060962),
    null,
  ],
  ["vt-2023", vt, vermont + "IMG_VCGI_CLR2023_SP_CACHE", primary(0.15), 2023],
  ["vt-2024", vt, vermont + "IMG_VCGI_CLR2024_SP_CACHE", primary(0.3), 2024],
  ["tx-brazos-2019", brazos, texas + "StratMap19_NCCIR_6in_Brazos", stratMap, 2019],
  ["tx-smith-2016", smith, texas + "StratMap16_NCCIR_6in_Smith", stratMap, 2016],
  ["on-drape-2024", drape, recent, current("DRAPE2024"), 2024],
  ["on-swoop-2025", swoop, recent, current("SWOOP2025"), 2025],
  ["on-scoop-2023", scoop, recent, current("SCOOP2023"), null],
  ["on-drape-2019", drape, archive, drape19, null],
  ["on-swoop-2020", swoop, archive, historical("SWOOP2020", 0.16, 2020), 2020],
  ["on-scoop-2018", scoop, archive, historical("SCOOP2018", 0.16, 2018, 2019), null],
  ["on-coop-2021", coop, archive, historical("COOP2021", 0.2, 2021), 2021],
  ["on-nwoop-2022", nwoop, archive, historical("NWOOP2022", 0.2, 2022), 2022],
  ["on-scoop-2013", scoop, earlier, historical("SCOOP2013", 0.2, 2013), 2013],
  ["on-drape-2014", drape, earlier, historical("DRAPE2014", 0.2, 2014), 2014],
  ["on-swoop-2015", swoop, earlier, historical("SWOOP2015", 0.2, 2015), 2015],
  ["on-algonquin-2015", algonquin, earlier, historical("ALGONQUIN2015", 0.2, 2015), 2015],
  ["on-coop-2016", coop, earlier, historical("COOP2016", 0.2, 2016), 2016],
  ["on-nwoop-2017", nwoop, earlier, historical("NWOOP2017", 0.2, 2017), 2017],
];

function load(id, frame, pins, env = { LOCAL_TERRAIN: "1" }) {
  const path = "/api/imagery/" + id + (pins ? "/image?" : "/catalog?");
  const params = new URLSearchParams({ v: "1", ...frame, ...(pins ? { pins } : {}) });
  return worker.fetch(new Request("http://127.0.0.1" + path + params), env, {});
}

function fixture(t, { epsg, west: w, south: s, east: e, north: n }, attributes) {
  const rings = [
    [
      [w, s],
      [w, n],
      [e, n],
      [e, s],
      [w, s],
    ],
  ];
  const calls = [];
  const row = { attributes, geometry: { rings } };
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    calls.push(url);
    if (url.pathname.endsWith("/query"))
      return Response.json({ features: [row], spatialReference: { wkid: epsg } });
    return new Response(Uint8Array.of(73, 73, 42, 0), { headers: { "Content-Type": "image/tiff" } });
  });
  return { calls, row };
}

for (const [id, frame, service, attrs, year] of profiles) {
  test(id + " locks a primary RGB window on the approved service and rechecks every pin", async (t) => {
    const { calls, row } = fixture(t, frame, attrs);
    const result = await load(id, frame);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("Cache-Control"), "private, no-store");
    const data = await result.json();
    assert.doesNotMatch(JSON.stringify(data), /Synthetic|Project|Resolution_m|StartYear|EndYear/);
    const [item] = data.items;
    assert.deepEqual([item.id, item.year, item.date], [8, year, null]);
    assert.ok(Math.abs(item.native - (attrs.LowPS ?? attrs.lowps)) < 1e-6);
    const pin = "8." + item.revision;
    const image = await load(id, frame, pin);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("X-Imagery-Delivery"), id);
    assert.equal(calls.length, 3);
    const [query, recheck, exported] = calls;
    for (const [i, url] of calls.entries()) {
      assert.equal(
        url.origin + url.pathname,
        service + "/ImageServer/" + (i === 2 ? "exportImage" : "query"),
      );
    }
    const lower = attrs === stratMap;
    const where =
      (lower ? "category" : "Category") +
      "=1" +
      (attrs.Project ? " AND Project='" + attrs.Project + "'" : "");
    assert.equal(query.searchParams.get("where"), where);
    assert.equal(
      recheck.searchParams.get("where"),
      where + " AND " + (lower ? "objectid" : "OBJECTID") + " IN (8)",
    );
    for (const url of [query, recheck]) {
      assert.deepEqual(url.searchParams.get("outFields").split(",").sort(), Object.keys(attrs).sort());
      assert.equal(url.searchParams.get("outSR"), String(frame.epsg));
    }
    const crop = exported.searchParams;
    assert.equal(crop.get("bandIds"), "0,1,2");
    assert.equal(crop.get("imageSR"), String(frame.epsg));
    assert.deepEqual(JSON.parse(crop.get("mosaicRule")).lockRasterIds, [8]);

    row.attributes = { ...attrs, [lower ? "name" : "Name"]: "Changed" };
    assert.equal((await load(id, frame, pin)).status, 409);
    for (const delta of [
      { [lower ? "category" : "Category"]: 2 },
      { [lower ? "lowps" : "LowPS"]: 0.5 },
      ...(attrs.Project ? [{ Project: "OTHER" }, { Project: null }] : []),
      ...(service === earlier
        ? [
            { Project: attrs.Project.replace(/\d{4}$/, "_" + year) },
            { Resolution_m: 0.16 },
            { StartYear: year - 1 },
            { EndYear: year + 1 },
          ]
        : []),
    ]) {
      row.attributes = { ...attrs, ...delta };
      assert.equal((await load(id, frame, pin)).status, 502);
    }
    assert.ok(calls.slice(3).every((url) => url.pathname.endsWith("/query")));
  });
}

test("Ontario archives require consistent project years and source resolution", async (t) => {
  const { row } = fixture(t, drape, drape19);
  for (const delta of [
    { StartYear: null },
    { EndYear: null },
    { StartYear: 2018 },
    { EndYear: 2021 },
    { StartYear: 2020, EndYear: 2019 },
    { StartYear: 2019.5 },
    { StartYear: "2019" },
    { Resolution_m: null },
    { Resolution_m: 0.2 },
  ]) {
    row.attributes = { ...drape19, ...delta };
    assert.equal((await load("on-drape-2019", drape)).status, 502);
  }
});

test("a revised flight range or newer Ontario edition invalidates the old raster pin", async (t) => {
  const { row, calls } = fixture(t, drape, drape19);
  const id = "on-drape-2019";
  const catalog = await (await load(id, drape)).json();
  const pin = "8." + catalog.items[0].revision;
  // A narrower range fits the project but changes the bound observation.
  row.attributes = { ...drape19, EndYear: 2019 };
  assert.equal((await load(id, drape, pin)).status, 409);
  row.attributes = current("DRAPE2024");
  assert.equal((await load("on-drape-2024", drape, pin)).status, 409);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((url) => url.pathname.endsWith("/query")));
});

test("wrong regions, disabled sources and missing access never disclose a frame", async (t) => {
  const { calls } = fixture(t, drape, drape19);
  for (const [id, frame] of profiles) {
    assert.equal((await load(id, frame, undefined, {})).status, 401);
    assert.equal((await load(id, frame, "8." + "a".repeat(64), {})).status, 401);
    assert.equal((await load(id, frame === smith ? brazos : smith)).status, 400);
  }
  for (const id of ["nz-dunedin-2024", "mo-2023"]) assert.equal((await load(id, drape)).status, 410);
  assert.equal(calls.length, 0);
});
