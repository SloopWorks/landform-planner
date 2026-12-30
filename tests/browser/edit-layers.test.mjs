import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { chromium } from "playwright";
import { projectDraftSchema, annotationSchema, annotationUpdateSchema } from "../../shared/schema.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const origin = "http://127.0.0.1";
test("author locally, opt into sharing, inspect and edit across visible project layers without joining presence", async (t) => {
  const browser = await chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-accelerated-2d-canvas"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 850 } });
  const errors = [],
    external = [],
    presence = [],
    writes = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const user = {
    id: crypto.randomUUID(),
    handle: "fern",
    name: "Fern Lane",
    color: "#486e33",
    units: "imperial",
  };
  const project = {
    id: crypto.randomUUID(),
    role: "owner",
    name: "Synthetic planning",
    revision: 1,
    updatedAt: Date.now(),
  };
  const meta = { version: 1, author: user.name, authorId: user.id };
  const base = "/api/v1/projects";
  let saved,
    revoked = false,
    layers = [],
    annotations = [],
    dropNext = false;
  await page.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) {
      if (url.hostname === "example.org") external.push(url.pathname);
      return route.abort();
    }
    const file = url.pathname.slice(1) || "index.html";
    if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file))
      return route.fulfill({ path: join(root, file) });
    const method = request.method();
    const data = request.postDataJSON();
    const ok = (json) => route.fulfill({ json });
    const missing = () => route.fulfill({ status: 404, json: { message: "Access changed" } });
    if (url.pathname === "/api/v1/me") return ok({ user, loginEnabled: true });
    if (url.pathname === base) {
      if (method === "GET") return ok({ projects: saved ? [project] : [] });
      saved = data;
      const draft = projectDraftSchema.parse(data.drafts);
      annotations = draft.annotations.map((a) => ({ ...a, ...meta }));
      layers = draft.layers.map((l) => ({ ...l, ...meta }));
      return ok({ project });
    }
    if (revoked || !url.pathname.startsWith(base + "/" + project.id)) return missing();
    const [, resource, id] = url.pathname.slice(base.length + 1 + project.id.length).split("/");
    if (!resource) return ok({ project, notes: "", snapshot: saved.snapshot });
    if (resource === "room") {
      if (method !== "GET") presence.push([method, data]);
      return ok({ role: project.role, revision: project.revision, layers, annotations, participants: [] });
    }
    writes.push([resource, method, data]);
    if (resource === "layers" && method === "POST") {
      const layer = { id: crypto.randomUUID(), name: data.name, ...meta };
      layers.push(layer);
      return ok({ layer });
    }
    if (resource === "annotations" && method === "POST") {
      const { revision, ...m } = annotationSchema.parse(data);
      if (!annotations.find((a) => a.id === m.id)) annotations.push({ ...m, ...meta });
      if (dropNext) {
        dropNext = false;
        return route.abort();
      }
      return ok({ ok: true });
    }
    if (resource === "annotations" && method === "PUT") {
      const { revision, version, ...m } = annotationUpdateSchema.parse(data);
      annotations = annotations.map((a) => (a.id === id ? { ...a, ...m, version: version + 1 } : a));
      return ok({ ok: true });
    }
    return missing();
  });
  const edit = page.locator("#edit-tools");
  const map = page.locator("#map");
  const act = (key) =>
    edit
      .locator('[data-edit="' + key + '"]')
      .first()
      .click();
  const tool = (key) => edit.locator('[data-tool="' + key + '"]').click();
  const type = (field, text) => edit.locator('[name="' + field + '"]').fill(text);
  const submit = () => edit.locator("form .primary").click();
  const confirm = () => page.click('.wp-confirm [data-wp="confirm"]');
  const tick = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const addLayer = async (name) => {
    await act("new-layer");
    await type("name", name);
    await submit();
    await edit.getByText(name, { exact: true }).waitFor();
  };
  await page.goto(origin);
  const blank = await map.evaluate((svg) => {
    const box = svg.getBoundingClientRect();
    for (let y = 0; y < 80; y += 4) {
      const candidate = { x: Math.round(box.width / 2), y: Math.round(box.height / 2) + y };
      if (!document.elementFromPoint(box.x + candidate.x, box.y + candidate.y)?.closest("[data-plan-line]"))
        return candidate;
    }
  });
  assert.ok(blank);
  await map.click({ position: blank });
  await edit.getByText("Local slope").waitFor();
  await addLayer("Orchard");
  await map.click();
  await tool("pin");
  await type("label", "Check graft");
  await act("redraw");
  await page.click("#mobile-editor");
  await page.click("#atlas-edit-tab");
  assert.equal(await edit.locator('[name="label"]').inputValue(), "Check graft");
  await page.click("#project-workspace");
  await page.click('.wp-drawer [data-wp="create"]');
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page
    .locator(".wp-drawer")
    .getByText(/finish or cancel the open draft/)
    .waitFor();
  assert.equal(saved, undefined);
  await page.click('.wp-drawer [data-wp="close"]');
  await type("note", "**April**\n- Photograph first leaves");
  for (const kind of ["image", "video", "link"]) {
    await act("add-media");
    await edit.locator('[name="kind"]').last().selectOption(kind);
    await edit
      .locator('[name="url"]')
      .last()
      .fill("https://example.org/" + kind);
  }
  await submit();
  await edit.locator(".ed-note strong").getByText("April").waitFor();
  assert.equal(external.length, 0);
  assert.equal(await edit.locator("img,video").count(), 0);
  assert.match(await edit.locator(".ed-attachment a").first().getAttribute("rel"), /noreferrer/);
  await act("load");
  await edit
    .getByText(/Preview unavailable/)
    .first()
    .waitFor();
  assert.deepEqual(external, ["/image"]);
  await page.click("#project-workspace");
  await page.click('.wp-drawer [data-wp="create"]');
  const opt = page.locator(".wp-drawer [name=drafts]");
  assert.equal(await opt.isChecked(), false);
  await opt.check();
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page
    .locator(".wp-drawer")
    .getByText(/Project saved/)
    .waitFor();
  assert.equal(saved.drafts.annotations[0].media.length, 3);
  assert.equal(saved.drafts.annotations[0].authorId, undefined);
  assert.equal(JSON.stringify(saved.snapshot).includes("Check graft"), false);
  assert.equal(JSON.stringify(saved.scene).includes("example.org/image"), false);
  await page.click('.wp-drawer [data-wp="layers"]');
  // Cancel an unrelated library refresh and edit before the next passive poll.
  const stalled = Promise.withResolvers();
  await page.route("**/api/v1/me", async (route) => {
    await stalled.promise;
    await route.abort().catch(() => {});
  }, { times: 1 });
  await page.click("#project-workspace");
  await page.locator(".wp-drawer").getByText("Loading projects…").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".wp-drawer").waitFor({ state: "hidden" });
  stalled.resolve();
  await addLayer("Access");
  await map.locator("[data-edit-mark] path").first().click();
  await edit.locator("h2").getByText("Check graft").waitFor();
  await act("back");
  await tool("rectangle");
  const keyboard = async (...keys) => {
    for (const key of keys) await map.press(key);
  };
  await keyboard("Enter", "ArrowUp", "ArrowRight", "Enter");
  const finish = page.locator("#field-draw-bar [data-finish]");
  await finish.click();
  await edit.locator('[name="label"]').waitFor();
  assert.equal(annotations.length, 1);
  assert.equal(await page.locator("[data-edit-preview]").count(), 1);
  await type("label", "Equipment pad");
  await type("note", "**Leave clear**");
  dropNext = true;
  await submit();
  await edit.locator("[role=status]").waitFor();
  await submit();
  await edit.getByText("Equipment pad", { exact: true }).waitFor();
  assert.equal(writes.at(-1)[2].id, writes.at(-2)[2].id);
  assert.equal(annotations.length, 2);
  assert.equal(annotations[1].layerId, layers[1].id);
  assert.equal(annotations[1].points.length, 5);
  await act("back");
  const shown = map.locator("[data-project-room] text");
  assert.equal(await shown.count(), 2);
  await edit.getByLabel("Orchard", { exact: true }).uncheck();
  assert.deepEqual(await shown.allTextContents(), ["Equipment pad"]);
  await page.click("#layers-button");
  assert.ok(!(await page.locator("#edit-layer-list").getByLabel("Orchard").isChecked()));
  await page.locator("#edit-layer-list").getByLabel("Orchard").check();
  await page.click("#layers-button");
  assert.equal(await shown.count(), 2);

  // A passive update can change the marks while the study outline is being edited.
  await page.click("#atlas-property-menu > summary");
  await page.click("#custom-button");
  await page.click("#edit-area");
  annotations[0] = { ...annotations[0], label: "New graft", version: 2 };
  await tick();
  await edit.locator(".ed-mark").filter({ hasText: "New graft" }).waitFor({ state: "attached" });
  assert.equal(await map.locator("[data-project-room]").count(), 0);
  await page.click("#cancel-area");
  assert.equal(await map.locator("[data-project-room]").count(), 0);
  await page.click("#back-to-editor");
  assert.deepEqual(await shown.allTextContents(), ["New graft", "Equipment pad"]);
  const assertLabels = async () => {
    // A resize replaces the room and flag. Measure all four boxes in the same SVG layout.
    const { addresses, marks, flag } = await map.evaluate((svg) => {
      const box = (node) => node?.getBoundingClientRect().toJSON();
      return {
        addresses: Array.from(svg.querySelectorAll(".map-address-label"), box),
        marks: Array.from(svg.querySelectorAll("[data-project-room] text"), box),
        flag: box(svg.querySelector("[data-edit-mark] path")),
      };
    });
    assert.equal(addresses.length, 1);
    assert.ok(flag?.width > 0 && flag.height > 0);
    const [address] = addresses;
    const labels = [address, ...marks];
    assert.equal(labels.length, 3);
    for (const [index, a] of labels.entries()) {
      assert.ok(a.width > 0 && a.height > 0);
      for (const b of labels.slice(index + 1))
        assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top,
          "The address and mark labels must stay separate");
    }
    assert.ok(address.x + address.width <= flag.x || flag.x + flag.width <= address.x ||
      address.y + address.height <= flag.y || flag.y + flag.height <= address.y,
      "The flag must not obscure the address");
    await shown.filter({ hasText: "New graft" }).click();
    await edit.locator("h2").getByText("New graft").waitFor();
    await act("back");
  };
  for (const width of [1320, 360]) {
    await page.setViewportSize({ width, height: 815 });
    await assertLabels();
    await page.click("#zoom-in");
    await assertLabels();
    await page.click("#zoom-out");
  }
  await page.click("#atlas-edit-tab");

  await page.setViewportSize({ width: 360, height: 815 });
  await edit.locator(".ed-mark").filter({ hasText: "Equipment pad" }).click();
  await act("edit-mark");
  await type("label", "Revised pad");
  await submit();
  await edit.getByText("Revised pad", { exact: true }).waitFor();
  assert.equal(annotations[1].version, 2);
  assert.equal(
    await edit
      .locator(".profile-badge")
      .innerText()
      .then((text) => text.includes(user.name)),
    true,
  );
  await act("remove-mark");
  annotations[1] = { ...annotations[1], label: "Updated during review", version: 3 };
  await tick();
  await edit.getByText("Updated during review", { exact: true }).waitFor();
  await confirm();
  await edit.getByText(/This item changed/).waitFor();
  assert.ok(!writes.some(([, method]) => method === "DELETE"));
  await act("back");
  await tool("circle");
  await keyboard("Enter", "ArrowRight", "Enter");
  await finish.click();
  await type("label", "Gate");
  await submit();
  await edit.getByText("Gate", { exact: true }).waitFor();
  assert.equal(annotations.at(-1).points.length, 65);
  await act("back");
  await tool("paint");
  project.role = "viewer";
  await tick();
  await edit.getByText(/View access/).waitFor();
  assert.ok(await finish.isHidden());
  assert.equal(await edit.locator("[data-tool], [data-edit=manage]").count(), 0);
  assert.ok(await edit.evaluate((node) => node.scrollWidth <= node.clientWidth));
  assert.equal(presence.length, 0);
  assert.deepEqual(external, ["/image"]);
  revoked = true;
  await tick();
  await page
    .locator(".wp-drawer")
    .getByText(/Access changed/)
    .waitFor();
  assert.equal(await shown.count(), 0);
  assert.doesNotMatch(await edit.innerText(), /Orchard|Revised pad|Check graft|New graft/);
  assert.deepEqual(errors, []);
});
