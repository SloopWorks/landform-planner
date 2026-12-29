// Run via verify_planner.py. Only the synthetic batch and a new ephemeral
// lab are used. All traffic including the planner's profile check is local.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { chromium } from "playwright";
const [, , port, ...files] = process.argv;
assert.ok(Number(port) > 0 && files.length === 7);
const root = fileURLToPath(new URL("../../../dist/", import.meta.url));
const lab = "http://127.0.0.1:8846",
  planner = "http://127.0.0.1:8789",
  endpoint = "http://127.0.0.1:" + port;
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
try {
  const context = await browser.newContext();
  const errors = [];
  context.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
  await context.route("**/*", async (r) => {
    const req = r.request(),
      u = new URL(req.url());
    // Use an isolated real origin, including Chromium's multipart transport.
    if (u.origin === endpoint) return r.continue();
    if (u.origin === planner && req.method() === "GET") {
      if (u.pathname === "/api/v1/me")
        return r.fulfill({
          json: {
            access: "full",
            user: { id: "synthetic", name: "River", handle: "river", units: "metric" },
          },
        });
      const path = u.pathname.slice(1) || "index.html";
      if (path === "assets/vendor-field/landscape.js") {
        const bundle = await readFile(join(root, path), "utf8");
        assert.ok(bundle.includes(lab));
        return r.fulfill({ contentType: "text/javascript", body: bundle.replaceAll(lab, endpoint) });
      }
      if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(path))
        return r.fulfill({ path: join(root, path) });
    }
    errors.push("Unexpected " + req.method() + " request");
    await r.abort();
  });
  const p = await context.newPage();
  const act = (k) =>
    p
      .locator('[data-site="' + k + '"]')
      .first()
      .click();
  await p.goto(planner + "/#model");
  await p.waitForSelector("body:not([data-demo])");
  await p.locator(".sm-panel details").filter({ hasText: "Change study area" }).locator("summary").click();
  await act("dem");
  const grid =
    "ncols 40\nnrows 40\nxllcorner 100\nyllcorner 200\ncellsize 1\n" + Array(1600).fill("15").join(" ");
  await p
    .locator("#dem-file")
    .setInputFiles({ name: "synthetic.asc", mimeType: "text/plain", buffer: Buffer.from(grid) });
  await p.fill("#dem-crs", "EPSG:26917");
  await p.fill("#dem-datum", "NAVD88");
  await p.click("#submit-import");
  await p.click("#open-site-model");
  await act("capture");
  const input = p.locator(".site-model input[type=file]");
  await input.setInputFiles(files);
  await p.getByText("Review selected files").click();
  assert.match(await p.innerText(".sm-panel"), /test\.mp4/);
  await input.setInputFiles({ name: "unsupported.txt", mimeType: "text/plain", buffer: Buffer.from("test") });
  await p.locator(".sm-message").filter({ hasText: "Quest ZIP" }).waitFor();
  assert.equal(await p.locator('[data-site="discard"]').count(), 0);
  await input.setInputFiles(files);
  const open = p.waitForEvent("popup");
  await act("connect");
  const capture = await open;
  await capture.click("#receive");
  await capture.waitForFunction(
    () => document.querySelector("#status").getAttribute("aria-busy") === "false",
  );
  assert.equal(await capture.innerText("#status"), "");
  await capture.waitForSelector("#solve:enabled");
  await capture.check("#confirm");
  await capture.click("#solve");
  await capture.waitForFunction(
    () => document.querySelector("#status").getAttribute("aria-busy") === "false",
    null,
    { timeout: 120000 },
  );
  assert.equal(await capture.innerText("#status"), "");
  await capture.waitForSelector("#return:visible");
  assert.match(await capture.innerText("#summary"), /16 of 16/);
  await capture.click("#located summary");
  const saved = capture.waitForEvent("download");
  await capture.click("#save-study");
  const study = await readFile(await (await saved).path());
  await capture.click("#return");
  await p.locator(".sm-caption").filter({ hasText: "Unplaced" }).waitFor();
  assert.equal(await p.locator(".sm-registration").count(), 0);
  await p.click('[data-view="camera"]');
  await p.click('[data-view="next"]');
  await input.setInputFiles({ name: "private-study-view.json", mimeType: "application/json", buffer: study });
  await p.click(".sm-registration summary");
  await p.check("#sm-confirm");
  await act("compare");
  await p.locator(".sm-caption").filter({ hasText: "Local comparison" }).waitFor();
  await input.setInputFiles(files);
  await act("discard");
  await p.locator(".sm-caption").filter({ hasText: "Unplaced" }).waitFor();
  await capture.click("#clear");
  await capture.waitForSelector("#entry");
  assert.deepEqual(errors, []);
  console.log(
    "Synthetic MP4 + JPEGs and survey targets → checked popup → centered cameras → opt-in study comparison passed.",
  );
} finally {
  await browser.close();
}
