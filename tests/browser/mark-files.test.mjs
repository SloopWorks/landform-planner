import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { fieldFiles } from "../fixtures/mark-media.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const origin = "http://127.0.0.1";
test("private attachments survive a canceled picker, redraw, interrupted first save and re-open without leaking into the map", async (t) => {
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1330, height: 865 } });
  const user = {
    id: crypto.randomUUID(),
    handle: "laurel",
    name: "Laurel",
    units: "imperial",
    color: "#296739",
  };
  const project = { id: crypto.randomUUID(), name: "Example", role: "owner", updatedAt: 1, revision: 1 };
  const meta = { authorId: user.id, author: user.name, version: 1 };
  let saved,
    mark,
    fail = true;
  const files = new Map(),
    requests = [],
    errors = [];
  const base = "/api/v1/projects",
    room = base + "/" + project.id;
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (r) => {
    const req = r.request(),
      url = new URL(req.url());
    if (url.origin !== origin) return r.abort();
    const file = url.pathname.slice(1) || "index.html";
    if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file))
      return r.fulfill({ path: join(root, file) });
    const path = url.pathname;
    const ok = (json) => r.fulfill({ json });
    if (path === "/api/v1/me") return ok({ user, loginEnabled: true });
    if (path.startsWith("/api/v1/media/")) {
      const id = path.split("/").at(-1);
      assert.equal(req.headers()["x-project-id"], undefined);
      requests.push(id);
      files.set(id, { body: req.postDataBuffer(), contentType: req.headers()["content-type"] });
      if (fail && requests.length === 2) {
        fail = false;
        return r.abort();
      }
      return ok({ ok: true });
    }
    if (path === base) {
      if (req.method() === "GET") return ok({ projects: saved ? [project] : [] });
      saved = req.postDataJSON();
      mark = { ...saved.drafts.annotations[0], ...meta };
      return ok({ project });
    }
    if (path === room + "/room")
      return ok({ annotations: [mark], layers: [], participants: [], role: project.role, revision: 1 });
    if (path.startsWith(room + "/media/")) return r.fulfill(files.get(path.split("/").at(-1)));
    if (path === room + "/annotations/" + mark?.id) {
      const { revision, version, ...data } = req.postDataJSON();
      mark = { ...data, ...meta, version: version + 1 };
      return ok({ ok: true });
    }
    return r.abort();
  });
  await page.goto(origin);
  const edit = page.locator("#edit-tools");
  const act = (action) =>
    edit
      .locator('[data-edit="' + action + '"]')
      .first()
      .click();
  const input = edit.locator("[data-mark-files]");
  const title = edit.locator('[name="label"]');
  const [image, video] = await fieldFiles(page);
  await page.click("#atlas-edit-tab");
  await edit.locator("[data-tool=pin]").click();
  await page.locator("#map").press("Enter");
  await title.fill("North gate");
  await input.setInputFiles({ ...image, buffer: Buffer.from("wrong format") });
  await edit.getByText(/matching format/).waitFor();
  await input.setInputFiles([image, video]);
  await edit.locator(".ed-file-field").nth(1).waitFor();
  await input.setInputFiles([]);
  await act("redraw");
  await page.keyboard.press("Escape");
  await title.waitFor();
  assert.equal(await edit.locator(".ed-file-field").count(), 2);
  assert.deepEqual(requests, []);
  await edit.locator("form .primary").click();
  await page.waitForFunction(() => document.querySelector(".ed-attachment img")?.naturalWidth === 64);
  await edit.getByRole("button", { name: "Expand video" }).click();
  await page.locator(".ed-viewer[open] video").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".ed-viewer").waitFor({ state: "detached" });
  assert.deepEqual(requests, []);
  await page.click("#project-workspace");
  await page.click(".wp-drawer [data-wp=create]");
  await page.check(".wp-drawer [name=drafts]");
  const save = page.locator(".wp-drawer [data-form=save] [type=submit]");
  await save.click();
  await page
    .locator(".wp-drawer")
    .getByText(/Upload interrupted/)
    .waitFor();
  assert.equal(saved, undefined);
  await save.click();
  await page
    .locator(".wp-drawer")
    .getByText(/Project saved/)
    .waitFor();
  assert.equal(requests.length, 3);
  assert.equal(requests[1], requests[2]);
  assert.notEqual(requests[0], requests[2], "the acknowledged file is not uploaded twice");
  assert.equal(mark.media.length, 2);
  assert.deepEqual(files.get(mark.media[1].fileId).body, video.buffer);
  assert.ok(!JSON.stringify(saved).includes(image.name));
  assert.ok(!JSON.stringify(saved).includes(video.buffer.toString("base64")));
  assert.ok(!JSON.stringify([saved.snapshot, saved.scene]).includes(mark.media[0].fileId));
  await page.click(".wp-drawer [data-wp=layers]");
  await edit.locator(".ed-mark").click();
  await page.waitForFunction(() => document.querySelector(".ed-attachment img")?.naturalWidth === 64);
  await page.click("#mobile-editor");
  mark = { ...mark, note: "New note", version: 2 };
  const loaded = page.waitForResponse((r) => r.url() === origin + room + "/room");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await loaded;
  await edit.getByText("New note").waitFor({ state: "attached" });
  await page.click("#atlas-edit-tab");
  await page.waitForFunction(() => document.querySelector(".ed-attachment img")?.naturalWidth === 64);
  await act("edit-mark");
  await act("remove-media");
  await edit.locator("form .primary").click();
  await edit.locator(".ed-attachment video").waitFor();
  assert.equal(await edit.locator(".ed-attachment img").count(), 0);
  assert.equal(requests.length, 3);
  assert.equal(mark.media.length, 1);
  await act("edit-mark");
  await title.fill("My unsaved note");
  await act("expand");
  const expanded = await page.locator(".ed-viewer video").elementHandle();
  mark = { ...mark, media: undefined, version: 4 };
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await edit.getByText(/This mark changed/).waitFor();
  assert.equal(await title.inputValue(), "My unsaved note");
  assert.ok(await edit.locator("form .primary").isDisabled());
  assert.equal(await page.locator(".ed-viewer").count(), 0);
  assert.ok(await expanded.evaluate((el) => el.paused && !el.hasAttribute("src")));
  await page.click("#mobile-editor");
  await page.click("#atlas-edit-tab");
  assert.equal(await edit.locator("video").count(), 0);
  assert.deepEqual(errors, []);
});
