// verify_original.py supplies only synthetic calibration targets and made-up
// measurements in a temporary fixture. Never use this script on field data.
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
const root = process.argv[2],
  file = (name) => join(root, name);
const fixture = JSON.parse(await readFile(file("synthetic-answers.json"), "utf8"));
assert.equal(fixture.survey.reference, "Test record 201");
const browser = await chromium.launch();
try {
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1520, height: 1040 }, offline: true });
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(6000);
  await page.goto(new URL("./original-control.html", import.meta.url).href);
  await page.setInputFiles("#template", [file("blank.json"), file("guides.lflenses")]);
  await page.waitForSelector("#active-guide");
  await page.setInputFiles(
    "#images",
    fixture.frames.map((f) => file("images/" + f.name)),
  );
  await page.waitForSelector("#photo");
  await page.selectOption("#units", "projected");
  let guides = 0;
  for (const [i, m] of fixture.marks.entries()) {
    await page.selectOption("#mark", String(i));
    const [e, u, s] = m.eus;
    await page.fill("#feature", "Test marker " + (i + 1));
    if (!i) {
      await page.fill("#east", String(100 + e));
      await page.fill("#south", String(200 - s));
      await page.fill("#up", String(u));
    }
    for (const [j, index] of [1, 4, 2, 3].entries()) {
      const name = fixture.frames[index].name;
      const [x, y] = m.observations[name];
      await page.selectOption("#station", String(index));
      await page.waitForFunction(
        (n) =>
          !document.querySelector("#photo").hidden &&
          document.querySelector("#notes").textContent.includes("File verified · " + n),
        name,
      );
      if (j >= 2 && (await page.isVisible("#center"))) guides++;
      // Inspect the photographed target with guidance off. Use real clicks.
      await page.uncheck("#enabled");
      const color = await page
        .locator("#photo")
        .evaluate(
          (c, [x, y]) => Array.from(c.getContext("2d").getImageData(Math.round(x), Math.round(y), 1, 1).data),
          [x, y],
        );
      assert.ok(color[0] > color[1] + 80, "Expected red marker at the measured point");
      const r = await page.locator("#photo").boundingBox();
      await page.mouse.click(r.x + ((x + 0.5) * r.width) / 640, r.y + ((y + 0.5) * r.height) / 480);
      assert.ok(await page.isEnabled("#remove"));
      await page.check("#enabled");
    }
    assert.match(await page.innerText("#stats"), /widest angle.*worst error/);
  }
  assert.equal(guides, 14);
  // Take a blank field table out of this exact pick session. These names
  // have no commas. Use an independent conversion and return reversed rows.
  await page.click("#measurements");
  const table = page.waitForEvent("download");
  await page.click("#export-table");
  const [header, ...rows] = (await readFile(await (await table).path(), "utf8")).trim().split(/\r?\n/);
  assert.equal(rows.length, 7);
  const measured = rows.map((row, i) => {
    const cells = row.split(",");
    assert.deepEqual(cells.slice(3, 6), ["", "", ""]);
    const [e, u, s] = fixture.marks[i].eus;
    cells.splice(3, 3, String(100 + e), String(200 - s), String(u));
    return cells.join(",");
  });
  await page.setInputFiles("#import-table", {
    name: "synthetic.survey.csv",
    mimeType: "text/csv",
    buffer: Buffer.from([header, ...measured.reverse()].join("\n")),
  });
  await page.waitForSelector("#transfer-confirm");
  assert.match(await page.innerText("#transfer-status"), /6 to add · 1 unchanged/);
  await page.click("#apply-table");
  for (const key of ["real", "independent", "confirmed"])
    assert.equal(await page.isChecked("#" + key), false);
  assert.equal(await page.inputValue("#accuracy"), "");
  await page.fill("#accuracy", String(fixture.accuracy));
  await page.fill("#source", fixture.survey.reference);
  await page.fill("#date", fixture.survey.date);
  for (const k of ["real", "independent", "confirmed"]) await page.check("#" + k);
  const download = page.waitForEvent("download");
  await page.click("#save");
  await (await download).saveAs(file("fictional-record.json"));
  const result = JSON.parse(await readFile(file("fictional-record.json"), "utf8"));
  assert.equal(result.marks.length, 7);
  for (const [i, m] of result.marks.entries()) {
    assert.ok(m.eus.every((n, j) => Math.abs(n - fixture.marks[i].eus[j]) < 1e-10));
    assert.equal(m.role, fixture.marks[i].role);
    assert.equal(Object.keys(m.observations).length, 4);
  }
  assert.deepEqual(errors, []);
  console.log(
    "Synthetic original editor · 28 real UI picks, 14 guides, one manual and six CSV positions passed.",
  );
} finally {
  await browser.close();
}
