import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { fieldFiles } from "../fixtures/mark-media.mjs";

// The production collaboration journey exercises Miniflare. This fixture
// injects exact headings, a repeated profile and a new presentation epoch.
test("Study follows a Quest view, locates a point and opens only the selected mark's resources", (t) =>
  study(t, false));
test("Passive Study closes private details immediately if membership ends during download", (t) =>
  study(t, true));
async function study(t, revoke) {
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  const origin = "http://127.0.0.1";
  const uuid = () => crypto.randomUUID();
  const user = { id: uuid(), name: "Avery", handle: "avery", color: "#285975", units: "imperial" };
  const project = { id: uuid(), name: "Live study", revision: 1, role: "owner", updatedAt: 1 };
  const author = { author: user.name, authorId: user.id, version: 1 };
  const layers = [{ id: uuid(), name: "Creek walks", ...author }];
  const originals = await fieldFiles(page);
  const files = originals.map((item, i) => ({
    kind: i ? "video" : "image",
    mime: item.mimeType,
    bytes: item.buffer.length,
    fileId: uuid(),
  }));
  const annotations = ["North", "South"].map((where, i) => ({
    id: uuid(),
    ...author,
    layerId: layers[0].id,
    label: "Crossing",
    points: [[2056, 1200 + 100 * i, 860]],
    color: user.color,
    note: "# Crossing notes\n**" + where + "** branch\n- Check *depth*\n<img src=bad>",
    media: [...files, { kind: "link", url: "https://example.org/test.jpg" }],
  }));
  let saved = false,
    deferStop = false,
    socket;
  const frames = [],
    errors = [],
    requests = [],
    externals = [];
  let fail = true,
    pause,
    detachFile = false;
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", async (r) => {
    const url = new URL(r.request().url());
    if (url.origin !== origin) {
      if (url.hostname === "example.org") externals.push(url.pathname);
      return r.abort();
    }
    const file = url.pathname.slice(1) || "index.html";
    if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file))
      return r.fulfill({ path: "dist/" + file });
    const ok = (json) => r.fulfill({ json });
    if (file === "api/v1/me") return ok({ user, loginEnabled: true });
    if (file === "api/v1/projects") {
      if (r.request().method() === "GET") return ok({ projects: saved ? [project] : [] });
      saved = true;
      return ok({ project });
    }
    if (file === "api/v1/projects/" + project.id + "/room") {
      if (detachFile && revoke) return r.fulfill({ status: 404 });
      return ok({
        role: project.role,
        revision: 1,
        layers,
        annotations: detachFile ? annotations.map((m) => ({ ...m, media: [] })) : annotations,
        participants: [user],
      });
    }
    const media = files.findIndex((m) => file === "api/v1/projects/" + project.id + "/media/" + m.fileId);
    if (media >= 0) {
      requests.push([media, r.request().headers()["x-landform-profile"]]);
      if (fail) return r.fulfill({ status: 503 });
      await pause;
      return r.fulfill({ body: originals[media].buffer, contentType: files[media].mime });
    }
    return r.abort();
  });
  const self = uuid(),
    remote = uuid(),
    person = { name: user.name, user: user.id, color: user.color };
  const peers = [
    { id: self, device: "web", ...person },
    { id: remote, device: "quest", ...person },
    { id: uuid(), device: "web", user: uuid(), name: "River", color: "#834528" },
    { id: uuid(), device: "web", user: uuid(), name: "Kim", color: "#78285a" },
  ];
  const send = (data) => socket.send(JSON.stringify(data));
  const roster = (presenter) =>
    send({ type: "roster", self, presenter, peers, epoch: presenter ? uuid() : null });
  await page.routeWebSocket("**/*", (ws) => {
    socket = ws;
    ws.onMessage((msg) => {
      const f = JSON.parse(msg);
      frames.push(f);
      if (f.type === "ping") send({ type: "pong" });
      if (f.type === "present") roster(self);
      if (f.type === "stop" && !deferStop) roster(null);
    });
    roster(remote);
  });
  await page.goto(origin + "/#workspace");
  const drawer = page.locator(".wp-drawer");
  const cmd = (k) =>
    drawer
      .locator('[data-wp="' + k + '"]')
      .first()
      .click();
  await cmd("create");
  await drawer.locator("[name=name]").fill(project.name);
  await drawer.locator("[type=submit]").click();
  // Reading the saved study without consenting to presence opens no socket.
  await drawer.locator("[data-wp=join]").first().waitFor();
  await page.keyboard.press("Escape");
  await page.click("#open-site-model");
  await page.selectOption("#sm-overlay", "shared-marks");
  await page.selectOption("#sm-mark", "pin-1");
  assert.equal(socket, undefined);
  assert.deepEqual(requests, []);
  fail = false;
  await page.click("[data-study-file=image]");
  await page.waitForFunction(() => document.querySelector(".sm-resource img")?.naturalWidth === 64);
  assert.deepEqual(requests, [[0, user.id]]);
  await page.keyboard.press("Escape");
  await page.locator(".sm-resource").waitFor({ state: "detached" });
  assert.ok(await page.locator(".site-model").isVisible());
  // A file can be detached after the download starts, before the next
  // periodic update. No private object URL should be mounted in that gap.
  let finishPassive;
  pause = new Promise((resolve) => {
    finishPassive = resolve;
  });
  await page.evaluate(() => {
    const original = URL.createObjectURL;
    window.newMediaUrls = 0;
    URL.createObjectURL = (blob) => {
      if (blob.type.startsWith("image/")) window.newMediaUrls++;
      return original.call(URL, blob);
    };
  });
  await Promise.all([page.waitForRequest("**/media/*"), page.click("[data-study-file=image]")]);
  detachFile = true;
  const recheck = page.waitForRequest("**/room");
  finishPassive();
  const checked = await recheck;
  assert.equal(checked.method(), "GET");
  assert.equal(checked.headers()["x-landform-profile"], user.id);
  if (revoke) {
    await page
      .locator(".sm-note, #sm-mark, .sm-resource")
      .first()
      .waitFor({ state: "detached", timeout: 5000 });
    assert.equal(await page.evaluate(() => window.newMediaUrls), 0);
    assert.equal(socket, undefined);
    assert.deepEqual(errors, []);
    return;
  }
  await page.locator(".sm-resource img, .sm-resource video").waitFor({ state: "detached" });
  await page.waitForFunction(
    () =>
      !document.querySelector(".sm-resource") ||
      document.querySelector(".sm-resource").textContent.includes("unavailable"),
  );
  assert.equal(await page.evaluate(() => window.newMediaUrls), 0);
  assert.equal(socket, undefined);
  detachFile = false;
  await page.click(".site-model [data-site=close]");
  await page.click("#project-workspace");
  requests.length = 0;
  fail = true;
  await cmd("join");
  await page.click(".wp-confirm [data-wp=confirm]");
  await cmd("tabletop");
  const canvas = page.locator(".sm-stage canvas").first();
  const bearing = page.locator(".capture-bearing");
  const motion = {
    type: "motion",
    id: remote,
    view: { x: 2056, y: 1300, yaw: 90, zoom: 2, relief: 2, hidden: [layers[0].id] },
  };
  const control = (key) => page.locator('.sm-live [data-live="' + key + '"]');
  await control("follow").waitFor();
  send({
    ...motion,
    point: [2056, 1300, 860],
    sketch: [
      [1980, 1270, 860],
      [2000, 1280, 860],
    ],
  });
  await page
    .locator(".sm-peers text")
    .filter({ hasText: /Preview/ })
    .waitFor();
  for (const p of peers.slice(2)) send({ type: "motion", id: p.id, point: [2056, 1300, 860] });
  const tags = page.locator(".sm-peers text");
  await tags.nth(3).waitFor();
  assert.deepEqual((await tags.allTextContents()).sort(), [
    "Kim · Web",
    "Preview · You · Quest",
    "River · Web",
    "You · Quest",
  ]);
  assert.equal(new Set(await tags.evaluateAll((nodes) => nodes.map((n) => n.getAttribute("y")))).size, 4);
  // Nameplates should leave the complete pointer visible even when peers
  // converge at the same terrain position.
  assert.ok(
    await page.locator(".sm-peers").evaluate((svg) =>
      [...svg.querySelectorAll("rect")].every((label) => {
        const { x, y, width, height } = label.getBBox();
        return [...svg.querySelectorAll('circle[fill="none"]')].every((ring) => {
          const { x: left, y: top, width: size } = ring.getBBox();
          return left + size <= x || top + size <= y || left >= x + width || top >= y + height;
        });
      }),
    ),
  );
  for (const p of peers.slice(2)) send({ type: "motion", id: p.id, point: null });
  assert.notEqual(await bearing.innerText(), "90° grid");
  await control("follow").click();
  await bearing.filter({ hasText: "90° grid" }).waitFor();
  assert.equal(await page.inputValue(".sm-table-tools select"), "2");
  await page.check("[data-live-match]");
  await page.locator("#sm-mark").waitFor({ state: "detached" });
  // A presenter can hide a new layer before the HTTP catalog reaches us.
  const late = { id: uuid(), name: "Downstream", ...author };
  send({ ...motion, view: { ...motion.view, yaw: 91, hidden: [layers[0].id, late.id] } });
  await bearing.filter({ hasText: "91° grid" }).waitFor();
  layers.push(late);
  send({ type: "refresh" });
  const lateLayer = page.locator('[data-live-layer="' + late.id + '"]');
  await lateLayer.waitFor({ state: "attached" });
  assert.equal(await lateLayer.isChecked(), false);
  // The reverse order must work too, and exploring restores local choices.
  send(motion);
  await bearing.filter({ hasText: "90° grid" }).waitFor();
  assert.equal(await lateLayer.isChecked(), true);
  await canvas.press("ArrowRight");
  await control("follow").waitFor();
  await bearing.filter({ hasText: "100° grid" }).waitFor();
  await page.selectOption("#sm-overlay", "shared-marks");
  await control("follow").click();
  await control("explore").waitFor();
  roster(remote);
  await control("follow").waitFor();
  send({ type: "motion", id: remote, point: null, sketch: null });
  await page.locator(".sm-peers text").first().waitFor({ state: "detached" });
  roster(null);
  await control("present").click();
  await control("stop").waitFor();
  const aim = page.getByRole("button", { name: "Point", exact: true });
  const pressed = async (btn) => {
    await btn.hover();
    assert.equal(await btn.getAttribute("aria-pressed"), "true");
    assert.deepEqual(
      await btn.evaluate((b) => {
        const { color, backgroundColor } = getComputedStyle(b);
        return [color, backgroundColor];
      }),
      ["rgb(255, 255, 255)", "rgb(52, 90, 76)"],
    );
  };
  await aim.click();
  await pressed(aim);
  await canvas.press("Enter");
  await page.locator(".sm-peers text").filter({ hasText: "You" }).waitFor();
  await aim.click();
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await canvas.press("ArrowRight");
  await canvas.press("Enter");
  await page.waitForFunction(
    () => document.querySelector(".sm-table-tools button")?.getAttribute("aria-pressed") === "false",
  );
  // While Stop is in flight, continued orbit must not send an unauthorized view.
  deferStop = true;
  await control("stop").click();
  await canvas.press("ArrowRight");
  await page.waitForTimeout(220);
  const stopped = frames.findLastIndex((f) => f.type === "stop");
  assert.ok(stopped >= 0);
  assert.ok(!frames.slice(stopped + 1).some((f) => f.view));
  deferStop = false;
  roster(null);
  await control("present").click();
  await control("stop").waitFor();
  await page.locator("[data-view=camera]").click();
  await page.locator(".sm-live").waitFor({ state: "hidden" });
  await page.locator("[data-view=table]").click();
  await control("present").waitFor();
  await page.selectOption("#sm-mark", "pin-1");
  const detail = page.locator(".sm-mark-summary");
  await detail.getByText("South", { exact: true }).waitFor();
  assert.match(await detail.innerText(), /Creek walks · Avery/);
  assert.match(await detail.innerText(), /1 photo/);
  assert.match(await detail.innerText(), /• Check depth/);
  assert.equal(await detail.locator("em").innerText(), "depth");
  assert.equal(await detail.locator("b").first().innerText(), "Crossing notes");
  assert.equal(await detail.locator("img, video, a").count(), 0);
  assert.deepEqual(requests, []);
  const photo = detail.getByRole("button", { name: "View photo" });
  const clip = detail.getByRole("button", { name: "View video" });
  const close = page.locator("[data-study-close]");
  await photo.click();
  await detail.getByText(/unavailable/i).waitFor();
  fail = false;
  await photo.click();
  await page.waitForFunction(() => document.querySelector(".sm-resource img")?.naturalWidth === 64);
  await pressed(photo);
  send({ type: "motion", id: remote, point: [2056, 1300, 860] });
  await tags.first().waitFor();
  send({ type: "motion", id: remote, point: [2057, 1301, 860] });
  assert.ok(await detail.locator("img").isVisible());
  assert.deepEqual(requests, [
    [0, user.id],
    [0, user.id],
  ]);
  assert.ok(await canvas.isVisible());
  await close.click();
  assert.ok(await photo.evaluate((el) => el === document.activeElement));
  await page.setViewportSize({ width: 360, height: 800 });
  await clip.click();
  await page.waitForFunction(() => document.querySelector(".sm-resource video")?.videoWidth === 64);
  const video = await detail.locator("video").elementHandle();
  assert.ok(await video.evaluate((v) => v.paused && v.playsInline && v.controls));
  await video.evaluate((v) => {
    const revoke = URL.revokeObjectURL;
    URL.revokeObjectURL = (url) => {
      if (v.src === url) {
        v.dataset.revoked = "";
        URL.revokeObjectURL = revoke;
      }
      revoke.call(URL, url);
    };
  });
  await video.evaluate((v) => v.play());
  await page.selectOption("#sm-mark", "pin-0");
  assert.ok(
    await video.evaluate(
      (v) => v.dataset.revoked === "" && !v.isConnected && !v.hasAttribute("src") && v.paused,
    ),
  );
  let finish;
  pause = new Promise((r) => {
    finish = r;
  });
  await Promise.all([page.waitForRequest("**/media/*"), photo.click()]);
  await page.selectOption("#sm-mark", "pin-1");
  finish();
  await detail.getByText("South", { exact: true }).waitFor();
  assert.equal(await detail.locator("img,video").count(), 0);
  await photo.click();
  await page.waitForFunction(() => document.querySelector(".sm-resource img")?.naturalWidth === 64);
  assert.ok(await page.locator(".site-model").evaluate((d) => d.scrollWidth <= d.clientWidth));
  await page.locator(".sm-live summary").click();
  const layer = page.locator('[data-live-layer="' + layers[0].id + '"]');
  await layer.uncheck();
  await page.locator(".sm-resource").waitFor({ state: "detached" });
  await page.locator("#sm-mark").waitFor({ state: "detached" });
  await layer.check();
  await page.selectOption("#sm-mark", "pin-1");
  await clip.click();
  await page.waitForFunction(() => document.querySelector(".sm-resource video")?.videoWidth === 64);
  const playing = await detail.locator("video").elementHandle();
  await playing.evaluate((v) => {
    v.loop = true;
    return v.play();
  });
  // A teammate inserts a new pin before the selected one. The selection is
  // tied to the saved mark, independent of its index and duplicate label.
  const downloads = requests.length;
  layers[0].name = "Creek survey";
  layers[0].version++;
  send({ type: "refresh" });
  await detail.getByText("Creek survey · Avery", { exact: true }).waitFor();
  annotations[1].author = "Avery Hill";
  send({ type: "refresh" });
  await detail.getByText("Creek survey · Avery Hill", { exact: true }).waitFor();
  assert.ok(await playing.evaluate((v) => v.isConnected && !v.paused));
  assert.equal(requests.length, downloads);
  annotations.unshift({ ...annotations[0], id: uuid(), points: [[2056, 1250, 860]], media: [] });
  send({ type: "refresh" });
  await page.locator('#sm-mark option[value="pin-2"]').waitFor({ state: "attached" });
  assert.equal(await page.inputValue("#sm-mark"), "pin-2");
  assert.ok(await playing.evaluate((v) => v.isConnected && !v.paused));
  assert.equal(requests.length, downloads);
  assert.ok(await detail.getByText("South", { exact: true }).isVisible());
  project.role = "viewer";
  send({ type: "refresh" });
  await page.locator(".sm-resource").waitFor({ state: "detached" });
  assert.ok(await playing.evaluate((v) => v.paused && !v.hasAttribute("src")));
  // The new role may read the original again with another explicit action.
  await photo.click();
  await page.waitForFunction(() => document.querySelector(".sm-resource img")?.naturalWidth === 64);
  annotations[2].version++;
  send({ type: "refresh" });
  await page.locator(".sm-resource").waitFor({ state: "detached" });
  await page.waitForFunction(() => document.querySelector("#sm-mark")?.value === "all");
  await page.selectOption("#sm-mark", "pin-2");
  await page.locator("[data-view=camera]").click();
  await page.locator(".sm-live").waitFor({ state: "hidden" });
  await clip.click();
  await page.waitForFunction(() => document.querySelector(".sm-resource video")?.videoWidth === 64);
  const firstPerson = await detail.locator("video").elementHandle();
  await firstPerson.evaluate((v) => v.play());
  await socket.close({ code: 1001 });
  await page.locator(".sm-resource").waitFor({ state: "detached" });
  assert.ok(await firstPerson.evaluate((v) => v.paused && !v.hasAttribute("src")));
  assert.ok(await detail.isVisible());
  await detail.getByRole("button", { name: "Open resources in Edit" }).click();
  await page.locator("#edit-tools .ed-note strong").filter({ hasText: "South" }).waitFor();
  assert.deepEqual(externals, []);
  assert.deepEqual(errors, []);
  assert.ok(frames.some((f) => f.type === "stop"));
  assert.ok(frames.every((f) => !JSON.stringify(f).includes("example.org")));
}
