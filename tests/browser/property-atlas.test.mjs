import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
const source = new URL(process.env.LANDFORM_URL || "../../index.html", import.meta.url);
source.hash = "atlas";
let browser;
before(async () => {
  browser = await chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-accelerated-2d-canvas"],
  });
});
after(() => browser?.close());
async function begin(t, mobile = false) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 375, height: 812 } : { width: 1440, height: 830 },
    hasTouch: mobile,
  });
  const errors = [];
  page.setDefaultTimeout(27000);
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(source.href);
  await page.locator("#ls-save:enabled").waitFor();
  const el = (k) => page.locator('[data-atlas="' + k + '"]').first();
  const act = (k) => el(k)[mobile ? "tap" : "click"]();
  const panel = page.locator("#landscape-tools .pa"),
    badge = page.locator("#atlas-caption");
  return { page, el, act, panel, badge };
}
test("atlas · maps, linked timeline, dated model, keyboard control, frozen reference and export", async (t) => {
  const { page, el, act, panel, badge } = await begin(t);
  assert.match(await badge.innerText(), /Channels & wetlands/);
  assert.match(await panel.innerText(), /2 ponds/);
  await page.locator("#view-map").click();
  const map = page.locator("image[data-landscape]").first();
  await map.waitFor({ state: "attached" });
  const stamp = () => map.evaluate((x) => x.getAttribute("href").length);
  const before = await stamp();
  await act("lens:field");
  await act("compare");
  assert.match(await badge.textContent(), /2008\s*\/\s*2025/);
  assert.notEqual(await stamp(), before);
  const mid = await stamp();
  await el("split").press("Home");
  assert.equal(await el("split").inputValue(), "0");
  assert.notEqual(await stamp(), mid);
  await act("prev");
  assert.match(await badge.textContent(), /2024/);
  // Observe the first playback step before clicking. A busy software renderer can
  // present another date before Playwright starts its next frame poll.
  await badge.evaluate((node) => {
    const observer = new MutationObserver(() => {
      if (node.textContent.includes("2024")) return;
      node.dataset.firstStep = node.textContent;
      observer.disconnect();
    });
    observer.observe(node, { childList: true });
  });
  await act("play");
  await page.waitForFunction(() => document.querySelector("#atlas-caption").dataset.firstStep);
  assert.match(await badge.getAttribute("data-first-step"), /2025/);
  await act("play");
  assert.equal(await el("play").textContent(), "Play");
  await el("id").selectOption("hls");
  assert.match(await panel.innerText(), /NDVI/);
  await act("compare");
  assert.match(await panel.locator(".pa-time").innerText(), /Visual comparison only/);
  await act("compare");
  assert.equal(await panel.locator(".pa-comparison").count(), 0);
  await act("lens:model");
  await act("peak");
  await act("analog");
  assert.match(await panel.innerText(), /similarity/i);
  const [download] = await Promise.all([page.waitForEvent("download"), act("export")]);
  const file = JSON.parse(await readFile(await download.path(), "utf8"));
  assert.equal(file.sources.length, 33);
  assert.equal(file.selected, "alphaearth");
  assert.deepEqual(file.reference, file.probe);
  assert.ok(file.sources.every((l) => l.credit && l.url));
  assert.ok(!("pack" in file));
  await act("change");
  assert.match(await panel.innerText(), /change since 2017/i);
  await act("lens:sources");
  assert.equal(await panel.locator(".pa-book button").count(), 42);
  await el("filter").selectOption("Live");
  assert.equal(await panel.locator(".pa-book button").count(), 31);
  await el("filter").selectOption("Review");
  await act("open:ipac");
  await el("report").selectOption("Report requested");
  await act("report");
  assert.match(await panel.innerText(), /Report requested/);
  await page.locator('[data-do="mode:land"]').click();
  assert.ok(await badge.isHidden());
});
test("atlas · phone layers, local import, regional calendar, planting and storm handoff", async (t) => {
  const { page, el, act, panel, badge } = await begin(t, true);
  const noOverflow = async () => assert.ok(await panel.evaluate((x) => x.scrollWidth <= x.clientWidth + 1));
  const controls = await page.locator("#flow-control").boundingBox(),
    cap = await badge.boundingBox();
  if (controls && cap) assert.ok(cap.y + cap.height <= controls.y || controls.y + controls.height <= cap.y);
  await noOverflow();
  await act("lens:wildlife");
  await el("month").selectOption("2");
  await noOverflow();
  assert.match(await panel.innerText(), /regional records/);
  assert.ok((await panel.locator(".pa-months .active").count()) > 10);
  await el("id").selectOption("ebird");
  await el("file").setInputFiles({
    name: "abundance.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "date,value,label,unit\n2024-01,1.2,Songbirds,relative abundance\n2024-02,0,Songbirds,relative abundance\n",
    ),
  });
  await panel.getByText("Songbirds", { exact: true }).first().waitFor();
  await noOverflow();
  assert.equal(await panel.locator(".pa-chart").count(), 1);
  await act("lens:plant");
  await act("guide");
  await page.waitForFunction(() => Number(document.querySelector("#terrain-3d").dataset.proposedCrowns) > 0);
  await noOverflow();
  await act("stage:0");
  await page.waitForFunction(() => document.querySelector("#terrain-3d").dataset.proposedCrowns === "0");
  await act("stage:2");
  await el("spacing").selectOption("30");
  await act("lens:climate");
  await noOverflow();
  await el("period").selectOption("9");
  assert.equal(await el("storm").count(), 1);
  assert.equal(await panel.locator("button[data-atlas=simulate]").count(), 0);
  await el("period").selectOption("3");
  await panel.locator("button[data-atlas=simulate]").tap();
  await page.locator('[data-choose="ss-water-rain"]').waitFor();
  assert.equal(await page.locator('[data-choose="ss-water-rain"]').inputValue(), "5");
  assert.equal(await page.locator('[data-choose="ss-water-duration"]').inputValue(), "24");
  assert.ok(await badge.isHidden());
});
