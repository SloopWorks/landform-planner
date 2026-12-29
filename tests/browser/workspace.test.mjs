import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { annotationSchema, sceneSchema, snapshotSchema } from "../../shared/schema.ts";
import { propertyFrame } from "../../landscape/property-frame.ts";
import { gaussianFixture } from "../fixtures/gaussian.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const origin = "http://127.0.0.1";

// Put a synthetic scene over the session's first pin using the demo's actual
// survey frame. Neither file is uploaded, even when viewing a shared project.
async function compareProjectMarks(page, pin) {
  const frame = propertyFrame(
    await page.evaluate(() => {
      const { crs, units, extent, verticalDatum, width, height } = window.LandformTransou;
      return { crs, units, extent, verticalDatum, width, height };
    }),
  );
  const buffer = gaussianFixture();
  const [e, u, s] = frame.toEUS(pin);
  const placement = {
    format: "landform-gaussian-placement-1",
    frame: frame.label,
    accuracy: 0.01,
    maximum: [0.09, 0.03],
    checks: 2,
    sha256: createHash("sha256").update(buffer).digest("hex"),
    originEUSm: [e, u, s],
    metresPerUnit: 2,
    displayToEUS: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    hullESm: [
      [e - 6, s - 6],
      [e + 6, s - 6],
      [e + 6, s + 6],
      [e - 6, s + 6],
    ],
  };
  await page
    .getByRole("button", { name: /Site model/ })
    .first()
    .click();
  await page.locator(".site-model input[type=file]").setInputFiles([
    { name: "local.lfplace", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(placement)) },
    { name: "local.lfgauss", mimeType: "application/octet-stream", buffer },
  ]);
  await page.click(".sm-registration summary");
  await page.click("[data-view=explore]");
  assert.equal(await page.locator("#sm-mark").count(), 0);
  assert.ok(await page.locator('[data-site="compare"]').isDisabled());
  await page.check("#sm-confirm");
  await page.click('[data-site="compare"]');
  await page.selectOption("#sm-mark", { label: "Pin · Channel inlet" });
  const counts = page.locator("[data-site-counts]");
  assert.match(await counts.innerText(), /1 pin.*0 line/);
  await page.selectOption("#sm-mark", { label: "Path · Field edge" });
  assert.match(await counts.innerText(), /0 pin.*[1-9]\d* line/);
  await page.selectOption("#sm-mark", { label: "Pin · Verify the inlet after rain" });
  assert.match(await counts.innerText(), /No visible marks/);
  await page.selectOption("#sm-mark", "all");
  assert.match(await counts.innerText(), /1 pin.*[1-9]\d* line/);
  assert.ok(await page.locator(".capture-view.is-exploring").isVisible());
  await page.click('[data-site="separate"]');
  assert.equal(await page.locator("#sm-mark").count(), 0);
  assert.match(await page.innerText(".sm-caption"), /Unplaced/);
  await page.click("[data-view=return]");
  await page.click('[data-site="close"]');
}

// Exercise actual capture, restoration, drawing and drawer controls. No real OAuth,
// user credentials, third-party requests, storage service or test sign-in endpoint.
test("project lifecycle, headset consent, permissions and shared marks across phone and desktop", async (t) => {
  const browser = await chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-accelerated-2d-canvas"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 810 } });
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const owner = {
    id: crypto.randomUUID(),
    handle: "river",
    name: "River Stone",
    color: "#225138",
    units: "imperial",
  };
  const member = { id: crypto.randomUUID(), handle: "casey", name: "Casey Hill", role: "viewer" };
  const project = {
    id: crypto.randomUUID(),
    name: "Test meadow",
    role: "owner",
    revision: 1,
    updatedAt: Date.now(),
  };
  const path = "projects/" + project.id;
  let user = null,
    saved,
    approval,
    grant,
    revoked = false;
  const annotations = [];
  await page.context().route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith("/api/v1/")) {
      const file = url.pathname.slice(1) || "index.html";
      if (!/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file)) return route.abort();
      return route.fulfill({ path: join(root, file) });
    }
    const endpoint = url.pathname.slice("/api/v1/".length);
    const method = request.method();
    const body = request.postDataJSON();
    const ok = (json = { ok: true }) => route.fulfill({ json });
    const error = (status) => route.fulfill({ status, json: { message: "Access changed" } });
    if (method !== "GET" && request.headers().origin !== origin) return error(403);
    if (endpoint === "login" && url.searchParams.get("returnTo") === "/?signin=done") {
      user = owner;
      // A fresh navigation keeps the callback inside Playwright's request interceptor.
      return route.fulfill({
        contentType: "text/html",
        body: '<script>location.replace("/?signin=done")</script>',
      });
    }
    if (endpoint === "me") {
      if (method === "PATCH") user = { ...user, ...body };
      return ok({ user, loginEnabled: true });
    }
    if (!user) return error(401);
    if (endpoint === "pair/approve") {
      approval = body.userCode;
      return ok();
    }
    if (endpoint === "logout") {
      user = null;
      return ok();
    }
    if (endpoint === "projects") {
      if (method === "POST") {
        saved = body;
        project.name = saved.name;
        return ok({ project });
      }
      return ok({ projects: saved ? [project] : [] });
    }
    if (revoked) return error(404);
    if (endpoint === path) {
      if (method === "PUT") {
        if (project.revision !== body.revision) return error(409);
        saved = body;
        project.revision++;
        return ok({ project });
      }
      return ok({ project, notes: saved.notes, snapshot: saved.snapshot });
    }
    if (endpoint === path + "/members") {
      if (method === "PUT") grant = body;
      return ok({ members: [{ ...owner, role: "owner" }, ...(grant ? [member] : [])] });
    }
    if (endpoint === path + "/room")
      return ok({ role: project.role, revision: project.revision, participants: [user], annotations });
    if (endpoint === path + "/annotations" && method === "POST") {
      annotations.push({ ...body, authorId: user.id, author: user.name });
      return ok();
    }
    return error(404);
  });

  const drawer = page.locator(".wp-drawer");
  const click = (name) => drawer.locator(`[data-wp="${name}"]`).first().click();
  const trigger = () => page.locator("#project-workspace").click();
  const submit = () => drawer.locator('[type="submit"]').first().click();
  const fill = (key, text) => drawer.locator(`[name="${key}"]`).fill(text);
  const confirm = () => page.locator('.wp-confirm [data-wp="confirm"]').click();
  const wait = (text) => drawer.getByText(text).first().waitFor();
  const ready = () =>
    page.waitForFunction(() => !document.querySelector(".wp-drawer").hasAttribute("aria-busy"));

  // Simulate a slow mobile connection, a failed request and a successful retry.
  const slow = Promise.withResolvers();
  await page.route("**/api/v1/me", async (route) => {
    await slow.promise;
    await route.abort().catch(() => {});
  }, { times: 1 });
  await page.goto(origin + "/?signin=failed#workspace");
  await wait("Loading projects…");
  assert.equal(await drawer.getByText("Retry").count(), 0);
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden", timeout: 2000 });
  await ready();
  slow.resolve();
  await page.route("**/api/v1/me", (route) => route.abort(), { times: 1 });
  await trigger();
  await wait(/Unable to reach the project service/);
  assert.equal(await drawer.getByText("Loading projects…").count(), 0);
  await click("refresh");
  await wait(/GitHub sign-in did not complete/);
  assert.match(await drawer.locator("[data-login]").getAttribute("href"), /^\/api\/v1\/login/);
  await page.evaluate(() => (location.hash = "#pair=ABCD-EFGH"));
  await wait("Sign in to connect a Quest headset.");
  await drawer.locator("[data-login]").click();
  await drawer.locator('[name="code"]').waitFor();
  assert.equal(await page.evaluate(() => location.hash), "");
  assert.equal(approval, undefined);
  assert.equal(await drawer.locator('[name="code"]').inputValue(), "");
  await fill("code", "WXYZ-2345");
  await submit();
  await wait(/Headset approved/);
  assert.equal(approval, "WXYZ2345");
  await fill("name", "River");
  await submit();
  await wait(/Profile saved/);
  assert.deepEqual(user, { ...owner, name: "River" });

  await click("home");
  await click("create");
  await fill("name", project.name);
  await fill("notes", "<b>Check channel</b>");
  await submit();
  await wait(/Project saved/);
  const scene = sceneSchema.parse(saved.scene);
  const snapshot = snapshotSchema.parse(saved.snapshot);
  assert.equal(snapshot.kind, "transou");
  // Saving directly from Plan still carries the packaged landscape into Quest.
  assert.ok(scene.cover?.crowns.length > 0);
  assert.ok(scene.cover.buildings.length > 0);
  assert.ok(scene.layers.some((layer) => layer.id === "soil"));
  assert.deepEqual(scene.boundary, snapshot.site.boundary);
  assert.ok(scene.layers.some((layer) => layer.id === "keylines"));
  assert.ok(!scene.layers.some((layer) => layer.id === "logs"));
  await click("share");
  await fill("handle", "@casey");
  await submit();
  await wait(/now has viewer access/);
  assert.deepEqual(grant, { handle: member.handle, role: "viewer" });
  await click("home");
  await click("edit");
  await fill("notes", "Draft retained");
  await page.keyboard.press("Escape");
  await page.locator('.wp-confirm [data-wp="cancel"]').click();
  project.revision++;
  await submit();
  await drawer.locator("[data-conflict]").waitFor();
  assert.equal(await drawer.locator("textarea").inputValue(), "Draft retained");
  await click("reload");
  await confirm();
  await wait(/Project opened/);
  await click("edit");
  assert.equal(await drawer.locator("textarea").inputValue(), "<b>Check channel</b>");
  await click("home");

  await page.setViewportSize({ width: 360, height: 804 });
  await click("join");
  await confirm();
  await wait(/River \(you\)/);
  await fill("label", "Channel inlet");
  await drawer.locator('[value="pin"]').click();
  await page.locator("#map").press("Enter");
  await wait("Channel inlet");
  const { author, authorId, ...mark } = annotations[0];
  assert.equal(author, user.name);
  assert.equal(authorId, owner.id);
  assert.equal(annotationSchema.parse(mark).revision, project.revision);
  assert.equal(mark.points.length, 1);
  assert.equal(await page.locator("#map [data-project-room]").getByText("Channel inlet").count(), 1);
  await fill("label", "Field edge");
  await drawer.locator('[value="line"]').click();
  await page.locator("#map").press("Enter");
  await page.locator("#map").press("ArrowRight");
  await page.locator("#map").press("Enter");
  await page.locator("#field-draw-bar [data-finish]").click();
  await wait("Field edge");
  assert.equal(annotations[1].points.length, 2);
  const map = page.locator("#map"),
    bar = page.locator("#field-draw-bar"),
    finish = bar.locator("[data-finish]"),
    paint = drawer.locator('[value="paint"]');
  await fill("label", "Proposed border");
  await paint.click();
  const { x, y } = await map.evaluate((svg, [x, y]) => {
    const p = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM());
    return { x: Math.round(p.x), y: Math.round(p.y) };
  }, mark.points[0]);
  const drag = async () => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 18, y - 8, { steps: 4 });
    await page.mouse.move(x + 30, y + 8, { steps: 4 });
    await page.mouse.up();
  };
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, ...touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  const finger = { x, y, id: 1 };
  const moved = { ...finger, x: x + 12 };
  await touch("touchStart", finger);
  await touch("touchMove", moved);
  await touch("touchCancel");
  assert.ok(await finish.isDisabled());
  await touch("touchStart", finger);
  await touch("touchMove", moved);
  await touch("touchStart", moved, { x: x - 16, y, id: 2 });
  await touch("touchEnd");
  assert.ok(await finish.isDisabled());
  await cdp.detach();
  await drag();
  assert.ok(await finish.isEnabled(), await bar.innerText());
  assert.equal(await map.locator("[data-ground-stroke]").getAttribute("stroke"), user.color);
  assert.equal(annotations.length, 2, "releasing a painted stroke must not send it");
  await bar.getByText("Clear").click();
  assert.ok(await finish.isDisabled());
  assert.equal(await map.locator("[data-ground-stroke]").count(), 0);
  await drag();
  await page.keyboard.press("Escape");
  await drawer.waitFor();
  assert.equal(annotations.length, 2);
  assert.equal(await drawer.locator('[name="label"]').inputValue(), "Proposed border");
  await paint.click();
  await drag();
  await finish.click();
  await wait("Proposed border");
  assert.equal(await map.locator("[data-ground-stroke]").count(), 0);
  const { author: painter, authorId: painterId, ...stroke } = annotations[2];
  assert.equal(painterId, owner.id);
  assert.equal(painter, user.name);
  assert.ok(annotationSchema.parse(stroke).points.length >= 4);
  assert.equal(stroke.color, user.color);
  assert.equal(await map.locator("[data-project-room] polyline").count(), 2);

  // Dense stylus input stops at the v1 path limit without publishing.
  await fill("label", "Long stroke");
  await paint.click();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await map.evaluate(
    (svg, { x, y }) => {
      for (let i = 0; i < 280; i++) {
        svg.dispatchEvent(
          new PointerEvent("pointermove", {
            pointerId: 1,
            pointerType: "mouse",
            clientX: x + (i % 2 ? 8 : -8),
            clientY: y,
            buttons: 1,
            bubbles: true,
          }),
        );
      }
    },
    { x, y },
  );
  await page.mouse.up();
  assert.match(await bar.innerText(), /256 points reached/);
  assert.equal(annotations.length, 3);
  await finish.click();
  await wait("Long stroke");
  assert.equal(annotations[3].points.length, 256);

  // Losing editing rights while a stroke is pending cancels it immediately.
  await fill("label", "Unshared");
  await paint.click();
  await drag();
  project.role = "viewer";
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await wait("Only editors and the owner can add marks.");
  assert.equal(annotations.length, 4);
  assert.ok(await bar.isHidden());
  assert.ok(await drawer.locator(".wp-body").evaluate((body) => body.scrollWidth <= body.clientWidth));
  await click("close");
  await page.locator('.wp-bar [data-wp="leave"]').click();
  project.role = "viewer";
  await trigger();
  await wait("View notes");
  await click("edit");
  await wait("<b>Check channel</b>");
  assert.equal(await drawer.locator('textarea,[data-wp="delete"]').count(), 0);
  await click("home");
  await click("join");
  await confirm();
  await wait("Channel inlet");
  assert.equal(await drawer.locator('[data-form="mark"],[data-wp="erase"]').count(), 0);
  // A failed sign-out ends live presence but must continue checking access.
  await click("home");
  await click("profile");
  await page.route("**/api/v1/logout", (route) => route.abort(), { times: 1 });
  const resuming = page.waitForResponse("**/room");
  await click("logout");
  await confirm();
  await wait(/Unable to reach the project service/);
  await resuming;
  await click("home");
  await click("join");
  await confirm();
  await wait("Channel inlet");
  await click("close");
  await page.setViewportSize({ width: 1280, height: 810 });
  await page.getByRole("button", { name: /Site model/ }).first().click();
  await page.selectOption("#sm-overlay", "shared-marks");
  await page.selectOption("#sm-mark", { label: "Pin · Channel inlet" });
  assert.match(await page.innerText(".sm-panel"), /Pin · Channel inlet/);
  await page.selectOption("#sm-overlay", "flow");
  await page.selectOption("#sm-mark", { label: "Path · Proposed border" });
  await page.locator(".sm-caption").filter({ hasText: /Drainage · Shared marks/ }).waitFor();
  // Removing an unrelated path preserves the selected border and its overlay.
  assert.equal(await page.locator("#sm-mark option:checked").innerText(), "Path · Proposed border");
  const removed = annotations.pop();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.locator("#sm-mark option").filter({ hasText: "Long stroke" }).waitFor({ state: "detached" });
  assert.equal(removed.label, "Long stroke");
  assert.equal(await page.locator("#sm-mark option:checked").innerText(), "Path · Proposed border");
  // Removing the selected path clears it, even if other paths remain.
  const selectedMark = annotations.pop();
  assert.equal(selectedMark.label, "Proposed border");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.locator("#sm-mark option").filter({ hasText: "Proposed border" }).waitFor({ state: "detached" });
  assert.equal(await page.inputValue("#sm-mark"), "");
  assert.equal(await page.locator(".sm-mark-summary :is(video, img)").count(), 0);
  assert.equal(await page.inputValue("#sm-overlay"), "flow");
  annotations.push(selectedMark, removed);
  const refreshRoom = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await refreshRoom();
  await page.locator("#sm-mark option").filter({ hasText: "Long stroke" }).waitFor({ state: "attached" });
  await page.locator('[data-flow-view="route"]').click();
  const prepare = page.locator("[data-wf-check]");
  const check = page.locator(".wp-confirm").filter({ hasText: "Prepare a field check" });
  const note = check.getByRole("textbox");
  const sharePin = check.getByRole("button", { name: "Share pin" });
  await page.locator("#wf-evidence dd").first().waitFor();
  assert.ok(await prepare.isHidden(), "viewer cannot prepare a pin");
  project.role = "editor";
  await refreshRoom();
  await prepare.waitFor();
  await page.getByRole("slider", { name: "Position along route" }).press("ArrowRight");
  const selected = await page.locator("#wf-evidence dd").first().innerText();
  await prepare.click();
  assert.ok(await sharePin.isDisabled());
  assert.ok((await check.innerText()).includes(selected));
  await note.fill("Discard this note");
  await check.getByText("Cancel").click();
  assert.equal(annotations.length, 4);
  await prepare.click();
  await note.fill("Do not send after the revision changes");
  project.revision++;
  await refreshRoom();
  await check.waitFor({ state: "detached" });
  assert.ok(await prepare.isHidden());
  assert.equal(annotations.length, 4);
  project.revision--;
  await refreshRoom();
  await prepare.click();
  await note.fill("Verify the inlet after rain");
  assert.equal(annotations.length, 4, "typing a note is still local");
  await sharePin.click();
  await page
    .locator("#sm-mark option")
    .filter({ hasText: "Verify the inlet after rain" })
    .waitFor({ state: "attached" });
  assert.equal(annotations.length, 5);
  const { author: checkAuthor, authorId: checkUser, ...pin } = annotations[4];
  assert.equal(checkUser, user.id);
  assert.equal(checkAuthor, user.name);
  assert.equal(annotationSchema.parse(pin).revision, project.revision);
  assert.equal(pin.points.length, 1);
  const [[east, south]] = pin.points;
  const position = await page.evaluate(([x, y]) => {
    const u = window.LandformFieldUnits;
    return u.format(x, "ft", 1) + " east · " + u.format(y, "ft", 1) + " south";
  }, pin.points[0]);
  assert.equal(position, selected);
  assert.equal(await page.locator("#wf-evidence dd").first().innerText(), selected);
  assert.match(await page.innerText("#wf-check-status"), /Check pin shared/);
  await page.click('[data-site="layout"]');
  const proposal = page.locator(".plot-editor");
  const review = proposal.locator("#plot-share");
  const outline = page.locator(".wp-confirm").filter({ hasText: "Review proposed outline" });
  assert.match(await proposal.innerText(), /4\.8 × 3\.6/);
  await review.click();
  const label = "Proposed limestone patio · 4.8 × 3.6 m";
  assert.ok((await outline.innerText()).includes(label));
  assert.equal(annotations.length, 5);
  await outline.getByText("Cancel").click();
  await review.click();
  project.role = "viewer";
  await refreshRoom();
  await outline.waitFor({ state: "detached" });
  assert.ok(await review.isHidden());
  assert.equal(annotations.length, 5);
  project.role = "editor";
  await refreshRoom();
  await review.click();
  await outline.getByRole("button", { name: "Share outline" }).click();
  await proposal.locator("#plot-note").filter({ hasText: "Proposed outline shared" }).waitFor();
  assert.equal(annotations.length, 6);
  const { authorId: designer, author: designerName, ...pathMark } = annotations[5];
  assert.equal(designer, user.id);
  assert.equal(designerName, user.name);
  assert.equal(annotationSchema.parse(pathMark).revision, project.revision);
  assert.equal(pathMark.label, label);
  assert.equal(pathMark.points.length, 5);
  assert.deepEqual(pathMark.points.at(-1), pathMark.points[0]);
  const length = ([x, y], [e, s]) => (Math.hypot(e - x, s - y) * 1200) / 3937;
  const dimensions = [0, 1].map((i) => length(pathMark.points[i], pathMark.points[i + 1]).toFixed(2)).sort();
  assert.deepEqual(dimensions, ["3.60", "4.80"]);
  await proposal.locator("#plot-close").click();
  await page.locator("#sm-mark option").filter({ hasText: label }).waitFor({ state: "attached" });
  project.role = "viewer";
  await refreshRoom();
  await prepare.waitFor({ state: "hidden" });
  await page.locator("[data-wf-map]").click();
  await page.locator(".site-model").waitFor({ state: "detached" });
  assert.equal(
    await page.locator("#map [data-map-focus] > g").getAttribute("transform"),
    "translate(" + Number(east.toFixed(1)) + " " + Number(south.toFixed(1)) + ")",
  );
  await compareProjectMarks(page, mark.points[0]);
  assert.equal(annotations.length, 6, "private comparison leaves the room unchanged");
  await page.setViewportSize({ width: 360, height: 804 });
  await page.locator("#view-ar").click();
  await page.locator(".far[data-alignment=preview]").waitFor();
  assert.ok(await page.locator('#far-layers [value="shared-marks"]').isChecked());
  const border = page.locator("#far-route option").filter({ hasText: "Proposed border" });
  await border.first().waitFor({ state: "attached" });
  annotations.splice(2, 1);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await border.first().waitFor({ state: "detached" });
  assert.ok(await page.locator(".far").isVisible());
  revoked = true;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await wait(/Access changed/);
  assert.equal(await page.locator(".far").count(), 0);
  await ready();
  assert.ok(await page.locator(".wp-bar").isHidden());
  await click("profile");
  await click("logout");
  await confirm();
  await wait("Signed out.");
  assert.equal(user, null);
  assert.deepEqual(errors, []);
});
