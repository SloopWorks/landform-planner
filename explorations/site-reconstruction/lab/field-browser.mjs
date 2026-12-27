// Synthetic browser-to-lab round trip using the real batch picker and ZIP writer.
// Run with a fresh local lab, just like browser.mjs.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { unzipSync } from "fflate";
import { chromium } from "playwright";

const root = new URL("../../../", import.meta.url);
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
const lab = await browser.newPage();
const phone = await browser.newPage({ viewport: { width: 375, height: 775 } });
const errors = [];
for (const page of [lab, phone]) page.on("pageerror", (e) => errors.push(e.message));
phone.on("request", (r) => {
  if (/^https?:/.test(r.url())) errors.push("Batch requested the network");
});
try {
  await lab.goto("http://127.0.0.1:8846/");
  await lab.click("#demo");
  await lab.waitForSelector("#photo:visible");
  await lab.click("#editor details summary");
  const target = lab.waitForEvent("download");
  await lab.click("#targets");
  const targets = await readFile(await (await target).path());
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("landscape/field-model-batch.ts", root))],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "model",
  });
  for (const path of ["styles.css", "field-model-batch.css"]) {
    await phone.addStyleTag({ path: fileURLToPath(new URL(path, root)) });
  }
  await phone.addScriptTag({ content: bundle.outputFiles[0].text });
  await phone.evaluate(() => {
    window.batch = model.createModelBatch();
  });
  // Use only the freshly generated demo frames. The control coordinates
  // are saved separately, exactly as they would be for a repeat visit.
  for (let i = 0; i < 16; i++) {
    const response = lab.waitForResponse((r) => r.url().endsWith("/frame/" + i));
    await lab.locator("#step").evaluate((el, n) => {
      el.value = n;
      el.dispatchEvent(new Event("input"));
    }, i);
    const bytes = await (await response).body();
    await phone.evaluate(
      (s) =>
        batch.add(
          new File([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))], "private.jpg", { type: "image/jpeg" }),
        ),
      bytes.toString("base64"),
    );
  }
  await lab.click("#clear");
  await lab.waitForSelector("#entry");
  await phone.evaluate(() => batch.open());
  await phone.waitForFunction(() => document.querySelector(".field-batch img").naturalWidth > 0);
  assert.equal(await phone.locator(".field-batch li").count(), 16);
  assert.ok(await phone.locator(".field-batch").evaluate((el) => el.scrollWidth <= el.clientWidth));
  if (process.env.CAPTURE_SHOTS) await phone.screenshot({ path: process.env.CAPTURE_SHOTS + "/batch.png" });
  const download = phone.waitForEvent("download");
  await phone.click('[data-batch="download"]');
  const file = await download;
  assert.equal(file.suggestedFilename(), "landform-field.zip");
  const archive = await readFile(await file.path());
  await phone.getByRole("button", { name: "Remove photo 1", exact: true }).click();
  await phone.click('[data-batch="clear"]');
  await phone.click('[data-batch="cancel"]');
  assert.equal(await phone.evaluate(() => batch.size()), 15);
  await phone.evaluate(() => batch.clear());
  assert.equal(await phone.locator(".field-batch").count(), 0);
  await lab.locator("#files").setInputFiles([
    { name: file.suggestedFilename(), mimeType: "application/zip", buffer: archive },
    { name: "targets.json", mimeType: "application/json", buffer: targets },
  ]);
  await lab.locator("#evidence").filter({ hasText: "16 field photos from Edit" }).waitFor();
  assert.equal(await lab.isChecked("#confirm"), false);
  await lab.check("#confirm");
  await lab.click("#solve");
  await lab.waitForSelector("#result:visible", { timeout: 90000 });
  await lab
    .locator("#result details")
    .filter({ hasText: "Export photographic training data" })
    .locator("summary")
    .click();
  const training = lab.waitForEvent("download");
  await lab.click("#train");
  const registration = unzipSync(await readFile(await (await training).path()), {
    filter: (f) => f.name === "registration.json",
  })["registration.json"];
  const audit = JSON.parse(new TextDecoder().decode(registration));
  assert.equal(audit.recoveredCameras.length, 16);
  assert.deepEqual(errors, []);
  console.log(
    "Phone model batch, private ZIP, independent control, reconstruction and Gaussian training export passed.",
  );
} finally {
  if (await lab.locator("#clear").isVisible()) await lab.click("#clear");
  await browser.close();
}
