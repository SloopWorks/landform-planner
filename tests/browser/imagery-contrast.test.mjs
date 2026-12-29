import assert from "node:assert/strict";
import { after, test } from "node:test";
import { chromium } from "playwright";
import { openImagery } from "../fixtures/imagery-browser.mjs";

let browser;
after(() => browser?.close());

function contrast(foreground, background) {
  function luminance(rgb) {
    const match = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(rgb);
    assert.ok(match, "Expected an opaque sRGB color, got " + rgb);
    const [r, g, b] = match.slice(1).map((value) => {
      const channel = Number(value) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const a = luminance(foreground),
    b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test("Study imagery controls, coverage, probes and source disclosures remain legible in both themes", async (t) => {
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const { page } = await openImagery(t, browser, { width: 1440, height: 900 });
  await page.click("#open-atlas");
  await page.click("#view-map");
  await page.click('[data-atlas="lens:field"]');
  await page.selectOption('[data-atlas="id"]', "imagery");
  await page.click('[data-atlas="compare"]');
  await page.click('[data-atlas="around"]');
  await page.check('[data-atlas="quality"]');
  await page.click('[data-section="pa-image-sources"] summary');
  await page.click('[data-section="pa-archives"] summary');
  await page.mouse.move(0, 0);

  const failures = [];
  const items = page.locator(
    "#landscape-tools .pa :is(h2,h3,strong,button,select,summary,label,p,dt,dd,output,a,:focus-visible):visible",
  );
  for (const [width, height] of [
    [1440, 900],
    [360, 800],
  ]) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.locator('[data-atlas="split"]').press("ArrowRight");
      const rows = await items.evaluateAll((elements) => {
        // Labels and readings can sit directly on the dock or on an inset panel.
        function background(el) {
          for (; el; el = el.parentElement) {
            const style = getComputedStyle(el);
            if (style.backgroundImage !== "none") throw new Error("Expected a solid panel background");
            if (style.backgroundColor !== "rgba(0, 0, 0, 0)") return style.backgroundColor;
          }
          throw new Error("Missing panel background");
        }
        return elements.map((el) => {
          const style = getComputedStyle(el);
          if (el.matches(":focus-visible") && parseFloat(style.outlineWidth) > 0) {
            return ["Focus", style.outlineColor, background(el.parentElement)];
          }
          return [el.dataset.atlas || el.innerText.slice(0, 30), style.color, background(el)];
        });
      });
      for (const name of ["Focus", "id", "pin", "apply-area", "Both", "Sources & sampling", "At the probe"]) {
        assert.ok(
          rows.some(([label]) => label === name),
          name + " missing",
        );
      }
      for (const [label, foreground, background] of rows) {
        const ratio = contrast(foreground, background);
        if (ratio < (label === "Focus" ? 3 : 4.5))
          failures.push([width, colorScheme, label, ratio.toFixed(2)]);
      }
    }
  }
  assert.deepEqual(failures, []);
});
