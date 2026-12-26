const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const context = vm.createContext({ window: {}, document: { baseURI: "file:///landform/index.html" }, URL });
for (const file of ["terrain.js", "dem-import.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context);
}
const terrain = context.window.LandformTerrain;
const importer = context.window.LandformDEM;
const header = "ncols 4\nnrows 3\nxllcenter 499995\nyllcenter 3999995\ncellsize 10\nNODATA_value -9999\n";

test("imports a north-up DEM with independent horizontal and elevation units", () => {
  const grid = importer.parse(header + "20 22 24 26\n15 -9999 19 21\n10 12 14 16", {
    horizontal: "m", vertical: "ft", name: "property.asc", crs: "EPSG:26917", datum: "NAVD88"
  });
  const step = 10 / .3048;
  assert.ok(Math.abs(grid.spacing - step) < 1e-10);
  assert.deepEqual(Array.from(grid.extent), [499990, 3999990, 500030, 4000020]);
  assert.equal(grid.verticalDatum, "NAVD88");
  assert.equal(grid.planningAllowed, false);
  assert.ok(Math.abs(grid.dataPercent - 100 * 11 / 12) < 1e-10);
  assert.equal(terrain.ground(.5 * step, .5 * step, grid), 20);
  assert.equal(terrain.ground(.5 * step, 2.5 * step, grid), 10);
  assert.ok(Number.isNaN(terrain.ground(1.5 * step, 1.5 * step, grid)));
  assert.ok(Number.isNaN(terrain.ground(step, step, grid)));
});

test("local grids at 3 m allow line planning while coarser grids stay in overview", () => {
  const elevations = "20 22 24 26\n15 17 19 21\n10 12 14 16";
  const options = { horizontal: "m", vertical: "ft", name: "property.asc" };
  assert.equal(importer.parse(header.replace("cellsize 10", "cellsize 3") + elevations, options).planningAllowed, true);
  assert.equal(importer.parse(header.replace("cellsize 10", "cellsize 3.01") + elevations, options).planningAllowed, false);
});

test("rejects malformed samples and unprojected CRS declarations", () => {
  const options = { horizontal: "m", vertical: "m", name: "property.asc" };
  assert.throws(() => importer.parse(header + "2 3 4", options), /sample count/);
  assert.throws(() => importer.parse(header + "1 2 3 4 5 6 oops 8 9 10 11 12", options), /sample is invalid/);
  assert.throws(() => importer.parse(header + "1 2 3 4 5 6 7 8 9 10 11 12", {
    ...options, crs: "EPSG:4326"
  }), /Reproject/);
});

test("computes editable contour intervals at consistent DEM heights", () => {
  const grid = importer.parse(header + "10 20 30 40\n10 20 30 40\n10 20 30 40", {
    horizontal: "ft", vertical: "ft", name: "slope.asc"
  });
  const fine = terrain.contourData(grid, 5);
  const coarse = terrain.contourData(grid, 10);
  assert.equal(fine.spacing, 10);
  assert.ok(fine.lines.length > coarse.lines.length);
  for (const contour of fine.lines) {
    for (const line of contour.lines) {
      for (const [x, y] of line) assert.ok(Math.abs(terrain.ground(x, y, grid) - contour.level) < 1e-8);
    }
  }
});
