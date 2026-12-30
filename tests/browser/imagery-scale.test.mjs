import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";

let browser;
before(async () => { browser = await chromium.launch({ args: ["--disable-webgl"] }); });
after(() => browser?.close());

async function open(t, width) {
  const page = await browser.newPage({ viewport: { width, height: 920 }, offline: true, serviceWorkers: "block" });
  t.after(() => page.close());
  await page.goto(new URL("../../index.html", import.meta.url).href);
  return page;
}

async function importGrid(page, spacing) {
  await page.click("#atlas-property-menu > summary");
  await page.click("#custom-button");
  await page.click("#import-button");
  const grid = "ncols 16\nnrows 16\nxllcorner 0\nyllcorner 0\ncellsize " + spacing + "\n" +
    Array(256).fill(200).join(" ");
  await page.selectOption("#dem-horizontal", "ft");
  await page.setInputFiles("#dem-file", { name: "grid.asc", mimeType: "text/plain", buffer: Buffer.from(grid) });
  await page.click("#submit-import");
  await page.locator("#import-dialog").waitFor({ state: "hidden" });
}

async function checkScale(page, unit) {
  const scale = await page.locator("#live-scale").evaluate(el => {
    const bar = el.getBoundingClientRect();
    const [zero, label] = [...el.children].map(child => child.getBoundingClientRect());
    return {
      text: el.lastElementChild.textContent,
      pixelsPerFoot: document.querySelector("#map").getScreenCTM().a,
      width: bar.width,
      gap: label.left - zero.right,
      fits: label.right <= bar.right && label.bottom <= bar.bottom && el.scrollHeight <= bar.height,
    };
  });
  const [amount, symbol] = scale.text.split(" ");
  assert.equal(symbol, unit);
  const distance = Number(amount.replaceAll(",", ""));
  const expected = distance / (unit === "m" ? 0.3048 : 1) * scale.pixelsPerFoot;
  assert.ok(Math.abs(expected - scale.width) < 0.05, scale.text + " should span " + expected + " px, got " + scale.width);
  assert.ok(scale.width <= 158 && scale.gap >= 4 && scale.fits, JSON.stringify(scale));
  return distance;
}

async function switchToMetric(page) {
  await page.click("#layers-button");
  await page.selectOption("#atlas-units", "metric");
  await page.click("#layers-button");
}

for (const width of [320, 375]) {
  test("a large study has a readable, accurate scale in either unit at " + width, async t => {
    const page = await open(t, width);
    await importGrid(page, 1500);
    assert.ok(await checkScale(page, "ft") > 1000);
    await switchToMetric(page);
    assert.ok(await checkScale(page, "m") > 1000);
  });
}

test("the property scale retains its usual interval and fits at close zoom", async t => {
  const page = await open(t, 1366);
  assert.equal(await checkScale(page, "ft"), 300);
  await importGrid(page, 2);
  await page.locator("#zoom-in").evaluate(button => {
    for (let i = 0; i < 10 && !button.disabled; i++) button.click();
  });
  assert.ok(await checkScale(page, "ft") < 5);
  await switchToMetric(page);
  assert.ok(await checkScale(page, "m") < 1);
});
