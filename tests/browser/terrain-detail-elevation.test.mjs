import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

test("refined 3D elevations preserve measured ground, design masks, and native gaps", async () => {
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  try {
    const page = await browser.newPage();
    await page.setContent(
      '<base href="http://localhost/"><canvas width="500" height="500" style="width:500px;height:500px"></canvas>'
    );
    for (const source of ["terrain.js", "engineering-scene.js", "terrain3d.js"]) {
      await page.addScriptTag({ path: fileURLToPath(new URL("../../" + source, import.meta.url)) });
    }
    await page.evaluate(() => {
      const gl = WebGLRenderingContext.prototype;
      const upload = gl.bufferData;
      gl.bufferData = function (target, data, usage) {
        if (usage === this.STATIC_DRAW && data instanceof Float32Array) window.vertices = data.slice();
        if (target === this.ELEMENT_ARRAY_BUFFER) window.indices = data.slice();
        return upload.apply(this, arguments);
      };
      const dataset = {
        width: 400,
        height: 400,
        spacing: 4,
        columns: 100,
        rows: 100,
        elevationOffset: 0,
        elevationScale: 1,
        elevations: new Float32Array(10000).fill(100),
        detailSource: { elevationSpacing: 0.5 }
      };
      const measured = (x, y) => 110 + 0.01 * x + 0.09 * y;
      window.LandformDetail = {
        async request(source, { bounds, elevation, imagery }) {
          if (source !== dataset || !elevation || imagery) throw Error("Expected elevation-only refinement");
          const n = 128,
            values = new Float32Array(n * n);
          for (let r = 0; r < n; r++)
            for (let c = 0; c < n; c++) {
              const x = bounds[0] + ((c + 0.5) * (bounds[2] - bounds[0])) / n;
              const y = bounds[1] + ((r + 0.5) * (bounds[3] - bounds[1])) / n;
              values[r * n + c] = Math.abs(x - 200) < 6 && Math.abs(y - 200) < 6 ? NaN : measured(x, y);
            }
          return {
            bounds,
            elevation: { columns: n, rows: n, values },
            close() {
              window.closedCount = (window.closedCount || 0) + 1;
            }
          };
        }
      };
      const renderer = (window.renderer = LandformTerrain3D.create(document.querySelector("canvas")));
      renderer.render({
        dataset,
        boundary: [
          [0, 0],
          [400, 0],
          [400, 400],
          [0, 400]
        ],
        layers: { contours: true, aerial: false },
        surfaceElevation: (x, y) => (x < 200 && y > 140 ? 155 : NaN)
      });
      renderer.zoom(12);
    });
    await page.waitForFunction(() => document.querySelector("canvas").dataset.lodStatus === "ready");
    const result = await page.evaluate(() => {
      const canvas = document.querySelector("canvas"),
        { vertices: v, indices } = window;
      const b = JSON.parse(canvas.dataset.lodBounds);
      let groundError = 0,
        heightError = 0,
        real = 0,
        modeled = 0,
        gapTriangles = 0;
      for (let i = 0; i < v.length; i += 10) {
        const x = v[i + 6] * 400,
          y = v[i + 7] * 400;
        if (
          v[i + 8] ||
          x < b[0] + 2 ||
          x > b[2] - 2 ||
          y < b[1] + 2 ||
          y > b[3] - 2 ||
          (Math.abs(x - 200) < 8 && Math.abs(y - 200) < 8)
        )
          continue;
        const measurement = 110 + 0.01 * x + 0.09 * y;
        const design = x < 200 && y > 140;
        if (design) modeled++;
        else real++;
        groundError = Math.max(groundError, Math.abs(v[i + 9] - measurement));
        heightError = Math.max(heightError, Math.abs(100 + v[i + 1] * 400 - (design ? 155 : measurement)));
      }
      for (let i = 0; i < indices.length; i += 3) {
        const ids = [indices[i], indices[i + 1], indices[i + 2]];
        const x = ids.reduce((sum, id) => sum + v[id * 10 + 6] * 400, 0) / 3;
        const y = ids.reduce((sum, id) => sum + v[id * 10 + 7] * 400, 0) / 3;
        if (Math.abs(x - 200) < 4 && Math.abs(y - 200) < 4) gapTriangles++;
      }
      const elevation = canvas.dataset.lodElevation;
      window.renderer.destroy();
      return { real, modeled, groundError, heightError, gapTriangles, elevation, closed: window.closedCount };
    });
    assert.equal(result.elevation, "source");
    assert.ok(result.real > 100 && result.modeled > 100);
    assert.ok(result.groundError < 0.001, "contours follow the source elevations and pixel-center orientation");
    assert.ok(result.heightError < 0.001, "modeled surfaces override only their own footprint");
    assert.equal(result.gapTriangles, 0);
    assert.equal(result.closed, 1);
  } finally {
    await browser.close();
  }
});
