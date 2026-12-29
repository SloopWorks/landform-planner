import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";
import { gaussianFixture } from "../fixtures/gaussian.mjs";

test("a narrow map hides mapped buildings, their key and snapping without editing marks", async (t) => {
  // A grid-only import has no building layer. Exercise the real editor with
  // a synthetic cover layer and scene, without adding a production test hook.
  const { outputFiles } = await build({
    stdin: {
      contents: `
        export { openLandmarkEditor } from "./landscape/landmark-editor.ts";
        export { parseGaussian } from "./shared/gaussian.ts";
      `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "iife",
    globalName: "Editor",
    target: "es2022",
  });
  const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.route("**/*", (route) => route.abort());
  for (const path of ["styles.css", "site-model.css"]) await page.addStyleTag({ path });
  await page.addScriptTag({ content: outputFiles[0].text });
  const model = gaussianFixture();
  const initial = {
    format: "landform-landmarks-1",
    frame: "EPSG:26917 NW 100 240 m EUS metres absolute up NAVD88",
    sha256: createHash("sha256").update(model).digest("hex"),
    level: { kind: "up", direction: [0, 1, 0] },
    marks: [
      {
        id: "p0",
        label: "Post",
        role: "check",
        type: "post",
        date: null,
        source: "Fixture",
        display: [1, 0, 1],
        es: [8, 8],
      },
    ],
  };
  const open = (estimated) =>
    page.evaluate(
      ({ bytes, initial, estimated }) => {
        const square = (a, b) =>
          [
            [a, a],
            [a, b],
            [b, b],
            [b, a],
          ].map((p) => p.map((x) => x / 0.3048));
        const dataset = {
          width: 40 / 0.3048,
          height: 40 / 0.3048,
          crs: "EPSG:26917",
          extent: [100, 200, 140, 240],
          verticalDatum: "NAVD88",
        };
        Editor.openLandmarkEditor({
          v: {
            site: { dataset, boundary: square(0, 40) },
            data: {
              cover: {
                buildings: [{ name: "Barn", estimated, rings: [square(20, 28)] }],
                sources: [{ label: "Fixture footprints", date: "2022" }],
              },
            },
            ground: () => 100,
          },
          model: Editor.parseGaussian(new Uint8Array(bytes).buffer),
          hash: initial.sha256,
          initial,
          station: 0,
          done: (data) => {
            window.saved = data;
          },
        });
      },
      { bytes: [...model], initial, estimated },
    );
  await open(false);
  const buildings = page.getByRole("checkbox", { name: "Mapped buildings" });
  const map = page.locator("#lm-map");
  const key = page.locator("#lm-mapped-key");
  const credit = page.locator("#lm-credit");
  const pixels = () =>
    map.evaluate((c) => {
      const ctx = c.getContext("2d");
      return [0, 0.1].map((f) =>
        Array.from(ctx.getImageData(c.width / 2, c.height / 2 + f * Math.min(c.width, c.height), 1, 1).data),
      );
    });
  assert.ok(await buildings.isChecked());
  assert.ok(await key.isVisible());
  assert.match(await credit.innerText(), /4 mapped corners \(2022\)/);
  assert.ok(await page.locator(".lm-work").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  const visible = await pixels();
  await buildings.uncheck();
  assert.ok(await key.isHidden());
  assert.match(await credit.innerText(), /Mapped buildings hidden/);
  const hidden = await pixels();
  assert.notDeepEqual(hidden[0], visible[0], "corner disappears");
  assert.notDeepEqual(hidden[1], visible[1], "outline disappears");
  await page.click("[data-lm=edit]");
  const { width, height } = await map.boundingBox();
  const pick = () => map.click({ position: { x: width / 2 + 5, y: height / 2 } });
  assert.ok(await page.isChecked("#lm-snap"));
  await pick();
  assert.equal(await page.inputValue("#lm-source"), "Study grid");
  const x = await page.inputValue("#lm-east");
  assert.ok(Number(x) > 20.1);
  await buildings.check();
  assert.equal(await page.inputValue("#lm-east"), x, "showing buildings preserves the pending pick");
  await pick();
  assert.ok(Math.abs(Number(await page.inputValue("#lm-east")) - 20) < 1e-8);
  assert.equal(await page.inputValue("#lm-source"), "Fixture footprints");
  assert.equal(await page.inputValue("#lm-date"), "2022");
  await page.click("[data-lm=close]");
  await page.click("[data-lm=discard]");
  assert.deepEqual(await page.evaluate(() => window.saved), initial);
  await open(true);
  assert.equal(await buildings.count(), 0);
  assert.ok(await key.isHidden());
  assert.doesNotMatch(await credit.innerText(), /mapped corners|buildings hidden/);
  await page.click("[data-lm=close]");
  assert.deepEqual(errors, []);
});
