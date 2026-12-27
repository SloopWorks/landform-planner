import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { annotationSchema, sceneSchema, snapshotSchema } from "../../shared/schema.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const origin = "http://127.0.0.1";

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
  revoked = true;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await wait(/Access changed/);
  await ready();
  assert.ok(await page.locator(".wp-bar").isHidden());
  await click("profile");
  await click("logout");
  await confirm();
  await wait("Signed out.");
  assert.equal(user, null);
  assert.deepEqual(errors, []);
});
