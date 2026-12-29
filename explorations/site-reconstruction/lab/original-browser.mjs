// Run directly with Node. All photos, worksheet data and survey values are synthetic.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium } from "playwright";

const url = new URL("./original-control.html", import.meta.url).href;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const width = 640,
  height = 480;

async function fixtures(page) {
  // Different file contents, identical dimensions, and a spare for the wrong-hash test.
  const encoded = await page.evaluate(
    ([w, h]) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d");
      return Array.from({ length: 7 }, (_, i) => {
        ctx.fillStyle = "rgb(" + (30 + i * 30) + ",120,70)";
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = "#fff";
        ctx.fillRect(w / 2 - 4, h / 2 - 4, 8, 8);
        ctx.font = "24px sans-serif";
        ctx.fillText("Synthetic " + i, 25, 40);
        return c.toDataURL("image/jpeg", 0.95).split(",")[1];
      });
    },
    [width, height],
  );
  const photos = encoded.map((data, i) => ({
    name: String(i + 100).padStart(4, "0") + ".jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from(data, "base64"),
  }));
  const spare = photos.pop();
  const worksheet = {
    format: "landform-original-survey-1",
    sha256: hash("synthetic scene"),
    fingerprint: hash("synthetic cameras"),
    index: 0,
    frames: photos.map(({ name, buffer }, i) => ({
      name,
      station: i * 2,
      size: [width, height],
      sha256: hash(buffer),
    })),
    frame: "EPSG:26917 NW 100 240 m EUS metres absolute up NAVD88",
    accuracy: null,
    synthetic: null,
    confirmed: false,
    survey: { reference: "", date: null, independent: false },
    marks: Array.from({ length: 7 }, (_, i) => ({
      id: i < 5 ? "F" + (i + 1) : "C" + (i - 4),
      role: i < 5 ? "fit" : "check",
      label: "",
      eus: [null, null, null],
      observations: {},
    })),
  };
  return { photos, spare, worksheet };
}

const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    offline: true,
    serviceWorkers: "block",
    hasTouch: true,
    viewport: { width: 1280, height: 880 },
  });
  const errors = [];
  await context.route(/^https?:/, (route) => {
    errors.push("Network request");
    return route.abort();
  });
  const page = await context.newPage();
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("websocket", () => errors.push("Unexpected socket"));
  page.setDefaultTimeout(10000);
  await page.goto(url);
  const { photos, spare, worksheet } = await fixtures(page);
  const photo = page.locator("#photo");
  const remove = page.locator("#remove");
  const load = async (sheet) => {
    await page.locator("#template").setInputFiles({
      name: "synthetic.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(sheet)),
    });
    await page.locator("#editor").waitFor();
  };
  const selectImages = (files) => page.locator("#images").setInputFiles(files);
  const station = async (i) => {
    await page.selectOption("#station", String(i));
    await photo.waitFor();
    // Observe the actual decoded JPEG before clicking, independent of file picker order.
    await page.waitForFunction(
      (red) => {
        const c = document.getElementById("photo");
        return (
          !c.hidden &&
          Math.abs(c.getContext("2d").getImageData(c.width / 4, c.height / 2, 1, 1).data[0] - red) < 6
        );
      },
      30 + 30 * i,
    );
  };
  const mark = (i) => page.selectOption("#mark", String(i));
  const save = async () => {
    const event = page.waitForEvent("download");
    await page.click("#save");
    const download = await event;
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    await download.delete();
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  };
  const pick = async (u = 0.5, v = 0.5) => {
    await photo.scrollIntoViewIfNeeded();
    const box = await photo.boundingBox();
    const x = Math.round(box.x + box.width * u),
      y = Math.round(box.y + box.height * v);
    await page.mouse.click(x, y);
    assert.ok(await remove.isEnabled());
    // Recover original pixel-center coordinates even at fractional CSS scales.
    return [((x - box.x) * width) / box.width - 0.5, ((y - box.y) * height) / box.height - 0.5];
  };
  const closeTo = (actual, expected) => {
    assert.equal(actual.length, 2);
    actual.forEach((n, i) =>
      assert.ok(
        Number.isFinite(n) && Math.abs(n - expected[i]) < 0.001,
        "Expected original pixel " + expected + " but got " + actual,
      ),
    );
  };

  assert.ok(await page.isDisabled("#save"));
  await load(worksheet);
  await selectImages([{ ...spare, name: photos[0].name }]);
  await page
    .locator("#notes.error")
    .filter({ hasText: /does not match the original/ })
    .waitFor();
  assert.ok(await photo.isHidden(), "a different image with the right name cannot be used");
  assert.deepEqual(await save(), worksheet);

  await selectImages(photos.toReversed());
  await station(0);
  assert.equal(await page.locator("#station option").count(), 6);
  assert.equal(await page.inputValue("#mark"), "0");
  await page.fill("#feature", "Top of synthetic marker");
  await page.fill("#east", "1450000");
  await page.click("#save");
  assert.match(await page.innerText("#notes"), /coordinate selector/);
  await page.fill("#east", "0");
  await page.fill("#up", "15.125");
  await page.fill("#south", "21.25");
  const center = await pick();
  await station(2);
  assert.match(await page.innerText("#notes"), /Original camera 5.*File verified.*0102\.jpg/);
  assert.ok(await remove.isDisabled());
  const offset = await pick(0.35, 0.6);
  assert.deepEqual(await page.locator("#frames button").allTextContents(), ["Camera 1", "Camera 5"]);
  await photo.press("ArrowRight");
  await photo.press("Enter");
  offset[0] += 1;
  await mark(5);
  assert.match(await page.innerText("#advice"), /Check only/);
  assert.ok(await remove.isDisabled());
  for (const field of ["feature", "east", "up", "south"])
    assert.equal(await page.inputValue("#" + field), "");
  await page.fill("#feature", "Independent synthetic corner");
  const withheld = await pick(0.6, 0.4);
  await station(0);
  assert.ok(await remove.isDisabled());
  await mark(0);
  assert.ok(await remove.isEnabled());

  const draft = await save();
  const expected = structuredClone(worksheet);
  const first = draft.marks[0].observations,
    check = draft.marks[5].observations;
  assert.deepEqual(Object.keys(first).sort(), [photos[0].name, photos[2].name]);
  assert.deepEqual(Object.keys(check), [photos[2].name]);
  closeTo(first[photos[0].name], center);
  closeTo(first[photos[2].name], offset);
  closeTo(check[photos[2].name], withheld);
  Object.assign(expected.marks[0], {
    label: "Top of synthetic marker",
    eus: [0, 15.125, 21.25],
    observations: { ...first },
  });
  Object.assign(expected.marks[5], { label: "Independent synthetic corner", observations: { ...check } });
  assert.deepEqual(draft, expected, "untouched points, survey declarations and unknowns must stay unchanged");

  await page.setViewportSize({ width: 360, height: 780 });
  await page.reload();
  assert.ok(await page.locator("#editor").isHidden());
  await load(draft);
  assert.equal(await page.inputValue("#east"), "0");
  assert.equal(await page.inputValue("#up"), "15.125");
  assert.equal(await page.inputValue("#south"), "21.25");
  await selectImages(photos);
  await station(2);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await remove.tap();
  assert.ok(await remove.isDisabled());
  await mark(5);
  assert.ok(await remove.isEnabled());
  await station(1);
  await photo.tap();
  assert.ok(await remove.isEnabled());
  const edited = await save();
  const mobile = edited.marks[5].observations[photos[1].name];
  mobile.forEach((n, i) => assert.ok(Math.abs(n - ([width, height][i] / 2 - 0.5)) < 2));
  delete expected.marks[0].observations[photos[2].name];
  expected.marks[5].observations[photos[1].name] = mobile;
  assert.deepEqual(edited, expected, "removal and an additional tap affect only the chosen photo and point");
  await page.reload();
  await page.setViewportSize({ width: 1260, height: 810 });
  const pack = {
    format: "landform-original-lenses-1",
    fingerprint: worksheet.fingerprint,
    index: worksheet.index,
    sha256: worksheet.sha256,
    frames: worksheet.frames,
    cameras: Object.fromEntries(
      worksheet.frames.map((f, i) => [
        f.name,
        {
          size: f.size,
          R: [
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, 1],
          ],
          t: [0 - i, 0, 0],
          K: [
            [480, 0, 319.5],
            [0, 480, 239.5],
            [0, 0, 1],
          ],
          dist: [0, 0, 0, 0],
        },
      ]),
    ),
  };
  const json = (name, v) => ({
    name,
    buffer: Buffer.from(JSON.stringify(v)),
    mimeType: "application/json",
  });
  const values = worksheet.frames.flatMap((f) => {
    const c = pack.cameras[f.name];
    return [...c.K.flat(), ...c.dist, ...c.R.flat(), ...c.t];
  });
  const rotations = Buffer.alloc(8 * values.length);
  values.forEach((n, i) => rotations.writeDoubleLE(n, i * 8));
  pack.calibrationSha256 = hash(Buffer.concat([Buffer.from(pack.fingerprint, "hex"), rotations]));
  const geo = structuredClone(worksheet);
  geo.frame = "EPSG:6597 NW 10000 24000 us-ft EUS metres absolute up NAVD88";
  const guidePoint = geo.marks[0];
  guidePoint.label = "Stone edge";
  guidePoint.observations[photos[0].name] = [319.5, 239.5];
  const withImages = page.locator("#template");
  await withImages.setInputFiles([
    json("calibration.lflenses", { ...pack, fingerprint: "a".repeat(64) }),
    json("sheet.json", geo),
  ]);
  await page
    .locator("#notes.error")
    .filter({ hasText: /must match/ })
    .waitFor();
  assert.ok(await page.locator("#editor").isHidden());
  const editedPack = structuredClone(pack);
  editedPack.cameras[photos[0].name].K[0][0] += 1;
  await withImages.setInputFiles([json("sheet.json", geo), json("calibration.lflenses", editedPack)]);
  await page
    .locator("#notes.error")
    .filter({ hasText: /calibration changed/ })
    .waitFor();
  for (const mutate of [
    (s) => (s.marks[2].id = s.marks[1].id),
    (s) => (s.frame = s.frame.replace("NAVD88", "unknown")),
    (s) => (s.frame = s.frame.replace("NAVD88", "EPSG:4326")),
    (s) => (s.frame = s.frame.replace("us-ft", "ft")),
    (s) => (s.frame = s.frame.replace("6597", "4979").replace("us-ft", "m")),
    (s) => (s.marks[0].hidden = "private"),
    (s) => (s.marks[0].label = "x".repeat(81)),
    (s) => (s.cameras = pack.cameras),
  ]) {
    const invalid = structuredClone(geo);
    mutate(invalid);
    await page.locator("#notes").evaluate((el) => (el.textContent = ""));
    await withImages.setInputFiles(json("bad.json", invalid));
    await page.waitForSelector("#notes.error:not(:empty)");
    assert.ok(await page.isHidden("#editor"));
  }
  await withImages.setInputFiles([json("sheet.json", geo), json("calibration.lflenses", pack)]);
  await page.waitForSelector("#active-guide");
  await selectImages(photos);
  await station(2);
  assert.match(await page.innerText("#tip"), /amber line/);
  // The target is eight units in front, yielding a 120 px disparity at the second baseline.
  await pick((320 - 120) / width, 0.5);
  await station(1);
  await page.waitForSelector("#center");
  assert.match(await page.innerText("#stats"), /widest angle.*worst error/);
  assert.ok(await remove.isDisabled());
  await page.click("#center");
  await photo.press("ArrowRight");
  await page.locator("#well").evaluate((el) => (el.scrollLeft = el.scrollWidth));
  await photo.press("Enter");
  assert.ok(await remove.isDisabled(), "Enter cannot commit an offscreen cross");
  await page.uncheck("#enabled");
  assert.ok(await page.isHidden("#center"));
  await page.check("#enabled");
  await page.selectOption("#units", "projected");
  for (const name of ["east", "south", "up"]) assert.equal(await page.inputValue("#" + name), "");
  await page.fill("#east", "10010");
  await page.fill("#south", "23998");
  await page.fill("#up", "15.125");
  await page.selectOption("#units", "local");
  const unit = 1200 / 3937;
  assert.equal(+(await page.inputValue("#east")), 10 * unit);
  assert.equal(+(await page.inputValue("#south")), 2 * unit);
  assert.equal(+(await page.inputValue("#up")), 15.125);
  await page.selectOption("#units", "projected");
  assert.equal(+(await page.inputValue("#south")), 23998);
  const measured = await save();
  assert.deepEqual(measured.marks[0].eus, [unit * 10, 15.125, unit * 2]);
  assert.equal(Object.keys(measured.marks[0].observations).length, 2);
  assert.equal(
    measured.marks[0].observations[photos[1].name],
    undefined,
    "drawing and magnifying do not accept a suggested point",
  );
  assert.equal(measured.cameras, undefined);
  await page.click("#field");
  await page.waitForSelector("#print:enabled");
  assert.equal(await page.locator("#cards article").count(), 7);
  assert.equal(await page.locator("#cards canvas").count(), 3);
  const printText = await page.innerText("#cards");
  assert.match(printText, /Stone edge/);
  assert.match(printText, /RESERVED CHECK/);
  assert.doesNotMatch(printText, /10010|23998|15.125/);
  await page.click("#done");
  assert.deepEqual(await save(), measured);
  await page.reload();
  await load(worksheet);
  await page.setInputFiles("#lenses", json("example.lflenses", pack));
  await page.waitForSelector("#active-guide");
  await page.setViewportSize({ width: 360, height: 780 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(await save(), worksheet);

  // Additive controls stay private and role-specific, including on a narrow phone.
  const add = async (role) => {
    const count = await page.locator("#mark option").count();
    await page.tap("#new-point summary");
    assert.equal(await page.inputValue("#point-role"), "");
    assert.ok(await page.isDisabled("#add-point"));
    await page.selectOption("#point-role", role);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.tap("#add-point");
    assert.ok(await page.isDisabled("#add-point"));
    assert.equal(await page.inputValue("#point-role"), "");
    // A second queued activation must not append another point.
    await page.dispatchEvent("#add-point", "click");
    assert.equal(await page.locator("#mark option").count(), count + 1);
    for (const field of ["feature", "east", "up", "south"])
      assert.equal(await page.inputValue("#" + field), "");
    assert.ok(await remove.isDisabled());
  };
  await page.reload();
  await load(draft);
  await selectImages(photos);
  await station(2);
  assert.ok(await remove.isEnabled());
  await page.getByText("Survey evidence", { exact: true }).tap();
  for (const id of ["real", "independent", "confirmed"]) await page.check("#" + id);
  await page.tap("#new-point summary");
  await page.selectOption("#point-role", "check");
  await page.tap("#new-point summary");
  await page.waitForSelector("#add-point:disabled", { state: "attached" });
  assert.ok(await page.isChecked("#confirmed"));
  await add("fit");
  for (const id of ["real", "independent", "confirmed"]) assert.ok(!(await page.isChecked("#" + id)));
  assert.equal(await page.inputValue("#station"), "2");
  assert.equal(await page.inputValue("#mark"), "7");
  await page.fill("#feature", "Corner on the west face");
  await page.fill("#east", "18.2");
  await photo.tap();
  await add("check");
  assert.equal(await page.innerText("#mark option:checked"), "C3 · Reserved check");
  await page.fill("#feature", "Independent stone marker");
  const extended = await save();
  assert.equal(extended.marks.length, 9);
  assert.deepEqual(extended.marks.slice(0, 7), draft.marks);
  assert.equal(extended.marks[7].id, "F6");
  assert.equal(extended.marks[7].role, "fit");
  assert.deepEqual(extended.marks[7].eus, [18.2, null, null]);
  assert.deepEqual(Object.keys(extended.marks[7].observations), [photos[2].name]);
  assert.deepEqual(extended.marks[8], {
    id: "C3",
    role: "check",
    label: "Independent stone marker",
    eus: [null, null, null],
    observations: {},
  });
  await page.reload();
  await load(extended);
  await mark(8);
  assert.equal(await page.inputValue("#feature"), "Independent stone marker");
  assert.match(await page.innerText("#advice"), /Check only/);
  assert.deepEqual(await save(), extended);

  const almostFull = structuredClone(extended);
  while (almostFull.marks.length < 31) {
    const id = almostFull.marks.length === 9 ? " c4 " : "Extra-" + almostFull.marks.length;
    almostFull.marks.push({ ...worksheet.marks[0], id });
  }
  await page.reload();
  await load(almostFull);
  await add("check");
  assert.ok(await page.isHidden("#new-point"));
  assert.ok(await page.isVisible("#point-limit"));
  const full = await save();
  assert.equal(full.marks.length, 32);
  assert.equal(full.marks[31].id, "C5");
  assert.deepEqual(full.marks.slice(0, 31), almostFull.marks);
  await page.reload();
  await load(full);
  assert.ok(await page.isHidden("#new-point"));
  assert.deepEqual(await save(), full);

  // Two visits can share every point ID, and even a visible scene prefix.
  // A file from one must never apply to the other.
  await page.setViewportSize({ width: 360, height: 740 });
  const trip = structuredClone(worksheet);
  trip.frame = "EPSG:6597 NW 100 200 us-ft EUS metres absolute up NAVD88";
  trip.marks[0].label = 'Low corner, left of "gate"';
  trip.marks[5].label = "Reserved stone";
  trip.survey = { reference: "Field book 12", date: "2024-02-29", independent: false };
  trip.accuracy = 0.04;
  await page.reload();
  await load(trip);
  await page.click("#measurements");
  const event = page.waitForEvent("download");
  await page.click("#export-table");
  const blank = await event;
  const bytes = [];
  for await (const chunk of await blank.createReadStream()) bytes.push(chunk);
  await blank.delete();
  const csv = Buffer.concat(bytes).toString("utf8");
  assert.match(csv, /Easting \(us-ft\),Northing \(us-ft\),Elevation \(m NAVD88\)/);
  assert.ok(!csv.includes("Field book") && !csv.includes("2024-02-29"));
  const filled = csv
    .replace(",,,,", ",110,180,0,")
    .replace("Reserved stone,,,,", "Reserved stone,100,200,-0.25,");
  const upload = async (text) => {
    await page.setInputFiles("#import-table", {
      name: "test.survey.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(text),
    });
    await page.waitForFunction(() => document.querySelector("#transfer-status").textContent.length);
  };
  await upload(filled);
  assert.equal(await page.locator("#transfer-rows li").count(), 2);
  assert.match(await page.innerText("#transfer-rows"), /C1 · Reserved check/);
  assert.ok(await page.locator(".transfer-body").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await page.click("#cancel-transfer");
  assert.deepEqual(await save(), trip);
  const another = structuredClone(trip);
  another.sha256 = trip.sha256.slice(0, 10) + "1".repeat(54);
  await page.reload();
  await load(another);
  await page.click("#measurements");
  await upload(filled);
  assert.match(await page.innerText("#transfer-status"), /scene, frame/);
  assert.ok(await page.isDisabled("#apply-table"));
  await page.keyboard.press("Escape");
  assert.deepEqual(await save(), another);
  const swapped = structuredClone(trip);
  swapped.marks[4].role = "check";
  swapped.marks[5].role = "fit";
  await load(swapped);
  await page.locator("#notes.error").filter({ hasText: "role of F5" }).waitFor();
  assert.deepEqual(await save(), another);
  await page.reload();
  await load(trip);
  await page.locator("#evidence summary").click();
  for (const name of ["real", "confirmed", "independent"]) await page.check("#" + name);
  await page.click("#measurements");
  await upload(filled);
  assert.ok(await page.isEnabled("#apply-table"));
  await upload(filled.replace("Reserved stone,100,200", "Reserved stone,100,"));
  assert.ok(await page.isDisabled("#apply-table"));
  assert.equal(await page.locator("#transfer-rows li").count(), 0);
  await upload(filled);
  await page.click("#apply-table");
  assert.equal(await page.inputValue("#units"), "projected");
  assert.equal(await page.inputValue("#east"), "110");
  assert.equal(await page.inputValue("#south"), "180");
  const saved = await save();
  assert.deepEqual(saved.marks[0].eus, [10 * (1200 / 3937), 0, 20 * (1200 / 3937)]);
  assert.deepEqual(saved.marks[5].eus, [0, -0.25, 0]);
  assert.deepEqual(saved.marks[1], trip.marks[1]);
  assert.deepEqual(saved.survey, { reference: "", date: null, independent: false });
  assert.equal(saved.accuracy, null);
  assert.equal(saved.synthetic, null);
  assert.equal(saved.confirmed, false);
  await page.click("#measurements");
  await upload(filled.replace("Reserved stone,100", "Reserved stone,99"));
  assert.match(await page.innerText("#transfer-status"), /conflicts/);
  assert.ok(await page.isDisabled("#apply-table"));
  await page.click("#cancel-transfer");
  assert.deepEqual(await save(), saved);
  assert.deepEqual(errors, []);
  console.log("Offline JPEG matching, fixed roles, phone drafts and visit-specific survey tables passed");
} finally {
  await browser.close();
}
