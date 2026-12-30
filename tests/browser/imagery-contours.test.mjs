import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
});
after(() => browser?.close());

async function open(t) {
  const page = await browser.newPage({
    viewport: { width: 1366, height: 860 },
    offline: true,
    serviceWorkers: "block",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(/^https?:/, (route) => route.abort());
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  return page;
}

async function syntheticMap(t) {
  const page = await open(t);
  await page.setContent(`<base href="https://contours.test/">
    <style>
      .map-boundary { fill: olive; stroke: green; stroke-dasharray: 9 5 }
      .map-plan-line { fill:none; pointer-events:none }
      .map-plan-hit { stroke:transparent; stroke-width:10; pointer-events:stroke }
    </style>
    <svg id="map" tabindex="0" width="400" height="400" viewBox="100 100 100 100">
      <g data-layer="contours"></g><g data-plan-marks></g><g data-map-marks></g>
    </svg>`);
  for (const name of ["terrain.js", "field-units.js", "graphics.js"]) {
    await page.addScriptTag({ path: fileURLToPath(new URL("../../" + name, import.meta.url)) });
  }
  return page;
}

test("visible contour runs preserve joins, edge strokes and crossings with both endpoints outside", async (t) => {
  const page = await syntheticMap(t);
  const result = await page.evaluate(() => {
    const map = document.querySelector("#map");
    const { pathFrom } = LandformTerrain;
    const dataset = { width: 1000, height: 1000 };
    const returning = [
      [0, 75],
      [50, 75],
      [125, 125],
      [160, 135],
      [250, 130],
      [300, 130],
      [300, 180],
      [250, 180],
      [0, 180],
      [0, 300],
    ];
    const fringe = [
      [95, 99.96],
      [205, 99.96],
    ];
    const remote = [
      [400, 450],
      [600, 450],
    ];
    const lines = [[returning, fringe], [remote]];
    const d = (runs) => runs.map(pathFrom).join(" ");
    LandformTerrain.contourData = () => ({
      lines: lines.map((paths, i) => ({ level: i * 10, lines: paths })),
      paths: lines.map((paths) => '<path class="map-contour" d="' + d(paths) + '"/>').join(""),
      labels: '<text data-elevation-ft="10">10</text>',
    });
    LandformGraphics.mapContours(map, dataset, 10);
    const paths = [...map.querySelectorAll("path")];
    const visible = () => paths.map((p) => getComputedStyle(p).d);
    const atStart = visible();
    const plans = [
      [
        [0, 150],
        [80, 150],
        [180, 150],
        [300, 150],
      ],
      remote,
    ].map((line, i) => ({
      id: String(i),
      layer: "transects",
      points: line.map(([x, y]) => ({ x, y })),
    }));
    LandformGraphics.planMarks(map, plans, { transects: true }, null, 1);
    map.focus();
    const plan = () => {
      const box = map.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + 200, box.top + 200);
      const drawn = [...map.querySelectorAll("[data-plan-marks] path")].map((p) => {
        const style = getComputedStyle(p);
        return style.display !== "none" && style.d !== "none";
      });
      return { drawn, hit: hit?.dataset.planLine, focused: document.activeElement === map };
    };
    const move = (box) => {
      map.setAttribute("viewBox", box);
      LandformGraphics.mapContents(map, { dataset, draftPoints: [] });
      return visible();
    };
    move("100 100 100 100");
    const firstPlan = plan();
    const straight = [...map.querySelectorAll("[data-plan-marks] path")].slice(0, 2);
    const originalCount = straight.map((p) => p.getAttribute("d").split("L").length);
    const displayed = straight.map((p) => getComputedStyle(p).d);
    const away = move("450 400 100 100");
    const lastPlan = plan();
    const restored = move("0 0 1000 1000");
    const allPlans = plan().drawn;
    const original = paths.every((p, i) => p.getAttribute("d") === d(lines[i]));
    // Let the same SVG implementation normalize equivalent numeric spellings.
    const reference = (runs) => {
      const path = document.createElementNS(map.namespaceURI, "path");
      path.setAttribute("d", d(runs));
      map.append(path);
      return getComputedStyle(path).d;
    };
    const first = reference([returning.slice(1, 5), returning.slice(7, 9), fringe]);
    const endpoints = reference([
      [
        [0, 150],
        [300, 150],
      ],
    ]);
    // Changing the selected line rebuilds the pairs. Keep a visible bend
    // or reversal even if its two endpoints would form a straight segment.
    const other = [
      [
        [150, 300],
        [150, 100],
        [150, 0],
      ],
      [
        [100, 140],
        [170, 140],
        [120, 140],
        [200, 140],
      ],
      [
        [100, 160],
        [140, 160.1],
        [200, 160],
      ],
    ];
    LandformGraphics.planMarks(
      map,
      other.map((line, i) => ({
        id: String(i),
        layer: "transects",
        points: line.map(([x, y]) => ({ x, y })),
      })),
      { transects: true },
      "0",
      1,
    );
    move("100 100 100 100");
    const changed = [...map.querySelectorAll(".map-plan-hit")].map((p) => getComputedStyle(p).d);
    const expected = [
      reference([other[1]]),
      reference([other[2]]),
      reference([
        [
          [150, 300],
          [150, 0],
        ],
      ]),
    ];
    return {
      atStart,
      away,
      restored,
      original,
      first,
      full: lines.map(reference),
      firstPlan,
      lastPlan,
      allPlans,
      originalCount,
      displayed,
      endpoints,
      changed,
      expected,
    };
  });
  assert.deepEqual(result.atStart, [result.first, "none"]);
  assert.deepEqual(result.away, ["none", result.full[1]]);
  assert.deepEqual(result.restored, result.full);
  assert.equal(result.original, true);
  assert.deepEqual(result.originalCount, [4, 4]);
  assert.deepEqual(result.displayed, [result.endpoints, result.endpoints]);
  assert.deepEqual(result.firstPlan, { drawn: [true, true, false, false], hit: "0", focused: true });
  assert.deepEqual(result.lastPlan, { drawn: [false, false, true, true], hit: "1", focused: true });
  assert.deepEqual(result.allPlans, [true, true, true, true]);
  assert.deepEqual(result.changed, result.expected);
});

test("Transou zoom leaves whole-property vectors, labels, units, print and terrain contours intact", async (t) => {
  const page = await open(t);
  await page.goto(new URL("../../index.html", import.meta.url).href);
  const checks = await page.evaluate(() => {
    const el = (id) => document.getElementById(id);
    const map = el("map");
    const paths = (svg = map) => [...svg.querySelectorAll(".map-contour")];
    const markup = () => map.querySelector('[data-layer="contours"]').innerHTML;
    const start = markup();
    const original = (svg = map) =>
      paths(svg)
        .map((p) => p.getAttribute("d"))
        .join(" ");
    const cost = () =>
      paths().reduce((n, p) => {
        const d = getComputedStyle(p).d;
        return n + (d === "none" ? 0 : d.length);
      }, 0);
    const labels = (svg = map) =>
      [...svg.querySelectorAll("[data-elevation-ft]")].map((p) => p.textContent).join("|");
    const set = (id, value) => {
      el(id).value = value;
      el(id).dispatchEvent(new Event("change", { bubbles: true }));
    };
    const source = LandformTerrain.contourData(LandformTransou, 10);
    const lines = JSON.stringify(source.lines);
    const overview = cost(),
      full = original(),
      text = labels();
    for (let i = 0; i < 7; i++) el("zoom-in").click();
    const zoom = cost();
    const same = original() === full && labels() === text && JSON.stringify(source.lines) === lines;
    el("layer-contours").click();
    map.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true }));
    el("layer-contours").click();
    const panned = cost();
    set("plan-interval", "5");
    const interval = original();
    const intervalText = labels();
    const detail = cost();
    set("atlas-units", "metric");
    const metric = labels();
    const switched = intervalText !== metric && original() === interval && cost() === detail;
    el("print-button").click();
    const sheet = el("sheet-map");
    const print =
      original(sheet) === interval && labels(sheet) === metric && paths(sheet).every((p) => !p.style.d);
    el("back-from-print").click();
    el("fit-map").click();
    set("plan-interval", "10");
    set("atlas-units", "imperial");
    return {
      overview,
      zoom,
      panned,
      same,
      changed: interval !== full,
      switched,
      print,
      restored: cost() === overview && markup() === start,
    };
  });
  assert.ok(
    checks.zoom > 0 && checks.zoom < checks.overview / 4,
    "offscreen geometry still reached the painter",
  );
  assert.ok(checks.panned > 0 && checks.panned < checks.overview / 4);
  for (const key of ["same", "changed", "switched", "print", "restored"])
    assert.equal(checks[key], true, key);
});

test("Map skips only the offscreen stroke of a filled study boundary", async (t) => {
  const page = await syntheticMap(t);
  const result = await page.evaluate(() => {
    const map = document.querySelector("#map");
    const dataset = { width: 1000, height: 1000 };
    const square = [
      [0, 0],
      [400, 0],
      [400, 400],
      [0, 400],
    ];
    LandformTerrain.contourData = () => ({ lines: [], paths: "", labels: "" });
    LandformGraphics.mapContours(map, dataset, 10);
    const draw = (box, boundary = square, print = false) => {
      map.setAttribute("viewBox", box);
      LandformGraphics.mapContents(map, { dataset, boundary, draftPoints: [] }, print);
      const ring = map.querySelector(".map-boundary");
      const style = getComputedStyle(ring);
      return {
        stroke: style.stroke !== "none",
        fill: style.fill,
        dash: style.strokeDasharray,
        points: ring.getAttribute("points"),
      };
    };
    const middle = "100 100 100 100";
    return {
      overview: draw("0 0 1000 1000"),
      interior: draw(middle),
      shortPan: draw("105 100 100 100"),
      edge: draw("350 100 100 100"),
      fringe: draw("400.1 100 100 100"),
      // Only the implicit closing edge crosses the viewport.
      closing: draw(middle, square.slice(0, 3)).stroke,
      changed: draw(middle),
      print: draw(middle, square, true),
    };
  });
  assert.equal(result.overview.stroke, true);
  assert.notEqual(result.overview.fill, "none");
  assert.deepEqual(result.interior, { ...result.overview, stroke: false });
  assert.deepEqual(result.shortPan, result.interior);
  assert.deepEqual(result.edge, result.overview);
  assert.deepEqual(result.fringe, result.overview);
  assert.equal(result.closing, true);
  assert.deepEqual(result.changed, result.interior);
  assert.deepEqual(result.print, result.overview);
});
