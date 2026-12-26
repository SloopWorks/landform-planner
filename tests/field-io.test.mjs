import test from "node:test";
import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";
import { read, exportRoutes, transform } from "../field-io.mjs";
const dataset = {
  crs: "EPSG:6543",
  extent: [1596259.372, 881787.5, 1600259.372, 884187.5],
  width: 4000,
  height: 2400,
};
test("GIS archive retains distinct line records and a point, projection, attributes and names", async () => {
  let received;
  const realCreate = URL.createObjectURL,
    realTimeout = global.setTimeout;
  URL.createObjectURL = (blob) => {
    received = blob;
    return "blob:local";
  };
  global.document = { createElement: () => ({ click() {} }) };
  global.setTimeout = () => 0;
  try {
    await exportRoutes({ dataset }, "sample", [
      {
        points: [
          [0, 0],
          [200, 10],
        ],
        name: "Main",
        properties: { diam_in: 10 },
      },
      {
        points: [
          [200, 10],
          [101, 30],
        ],
        name: "Branch",
        properties: { diam_in: 6 },
      },
      { points: [[1, 1]], name: "Outlet" },
    ]);
  } finally {
    URL.createObjectURL = realCreate;
    global.setTimeout = realTimeout;
    delete global.document;
  }
  const files = unzipSync(new Uint8Array(await received.arrayBuffer()));
  assert.ok(files["sample.kml"] && files["lines.prj"] && files["points.dbf"]);
  assert.match(strFromU8(files["sample.kml"]), /<Data name="diam_in"><value>10<\/value><\/Data>/);
  const geo = JSON.parse(strFromU8(files["sample.geojson"]));
  const features = await read(new File([received], "sample.zip"));
  assert.equal(features.length, 3);
  for (const feature of geo.features) {
    const match = features.find(
      (f) => f.properties.name === feature.properties.name,
    );
    assert.ok(match);
    const a = feature.geometry.coordinates.flat(),
      b = match.geometry.coordinates.flat();
    assert.equal(b.length, a.length);
    a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-7));
  }
});
test("projected work areas round-trip in feet and local-only grids have no geographic transform", () => {
  const conv = transform({ dataset }),
    local = conv.toLocal(...conv.toGeo(200, 100));
  assert.ok(Math.hypot(local[0] - 200, local[1] - 100) < 0.001);
  assert.equal(transform({ dataset: { width: 100 } }), null);
});
