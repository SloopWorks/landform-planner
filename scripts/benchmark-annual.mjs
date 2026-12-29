// Offline timing of the production crop layout, with the original per-cell
// geometric predicate as the reference. This excludes download and paint.
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";

const bundle = await build({
  stdin: {
    contents:
      'export {layout} from "./landscape/atlas-crops-raster.ts"; export {inRing} from "./landscape/model.ts";',
    resolveDir: fileURLToPath(new URL("../", import.meta.url)),
  },
  bundle: true,
  minify: true,
  write: false,
  platform: "browser",
  globalName: "raster",
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const results = await page.evaluate(() => {
    const tie = [
      [50, 50],
      [15950, 50],
      [15950, 15950],
      [8050, 7950],
      [50, 15950],
      [50, 50],
    ];
    const cases = [4, 256, 1024].map((n) =>
      Array.from({ length: n }, (_, i) => {
        const angle = (2 * Math.PI * i) / n;
        return [8000 * (1 + Math.cos(angle)), 8000 * (1 + Math.sin(angle))];
      }),
    );
    return [...cases, tie, [...tie].reverse()].map((boundary, index) => {
      const frame = {
        left: 0,
        top: 0,
        width: 16000,
        height: 16000,
        boundary,
        toGeo: (x, y) => [x / 1e6, y / 1e6],
      };
      const { layout, inRing } = window.raster;
      const { positions, indices, grid } = layout(frame, 30);
      const cells = grid.rows * grid.columns;
      let count = 0,
        mismatches = 0;
      for (let i = 0; i < cells; i++) {
        const x = (((i % grid.columns) + 0.5) * frame.width) / grid.columns;
        const y = ((Math.floor(i / grid.columns) + 0.5) * frame.height) / grid.rows;
        const inside = inRing([x, y], boundary);
        const [u, v] = inside ? frame.toGeo(x, y) : [NaN, NaN];
        if (
          (inside && indices[count++] !== i) ||
          !Object.is(u, positions[2 * i]) ||
          !Object.is(v, positions[2 * i + 1])
        )
          mismatches++;
      }
      mismatches += Math.abs(indices.length - count);
      const times = Array.from({ length: 25 }, () => {
        const start = performance.now();
        layout(frame, 30);
        return performance.now() - start;
      }).sort((a, b) => a - b);
      const ms = (n) => Number(n.toFixed(2));
      return {
        shape: index < 3 ? "regular" : index === 3 ? "concave" : "reversed",
        vertices: boundary.length,
        cells,
        mismatches,
        runs: times.length,
        medianMs: ms(times[12]),
        p95Ms: ms(times[23]),
      };
    });
  });
  console.log(
    JSON.stringify(
      {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        chromium: browser.version(),
        results,
      },
      null,
      2,
    ),
  );
  for (const row of results) {
    assert.equal(row.cells, 25600);
    assert.equal(row.mismatches, 0);
  }
} finally {
  await browser.close();
}
