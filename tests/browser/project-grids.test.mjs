import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { sceneSchema, snapshotSchema } from "../../shared/schema.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const origin = "http://127.0.0.1";

test("imported grids retain samples, plan and private observations when reopened and Sample leaves a saved session", async (t) => {
  const browser = await chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-accelerated-2d-canvas"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 810 } });
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const user = {
    id: crypto.randomUUID(),
    name: "Mica Reed",
    handle: "mica",
    color: "#225138",
    units: "imperial",
  };
  const projects = new Map();
  await page.context().route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith("/api/v1/")) {
      const file = url.pathname.slice(1) || "index.html";
      if (!/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file)) return route.abort();
      return route.fulfill({ path: join(root, file) });
    }
    const ok = (json) => route.fulfill({ json });
    const method = request.method();
    const [endpoint, id, resource] = url.pathname.slice("/api/v1/".length).split("/");
    if (endpoint === "me") return ok({ user, loginEnabled: true });
    if (endpoint !== "projects") return route.abort();
    const saved = projects.get(id);
    if (!id && method === "GET") return ok({ projects: [...projects.values()].map((p) => p.project) });
    if (resource === "room" && saved) {
      if (method === "DELETE") return ok({ ok: true });
      return ok({ role: "owner", revision: saved.project.revision, participants: [user], annotations: [] });
    }
    if (method === "GET" && saved) return ok(saved);
    if ((!id && method === "POST") || (saved && method === "PUT")) {
      const body = request.postDataJSON();
      const project = {
        id: id || crypto.randomUUID(),
        name: body.name,
        role: "owner",
        revision: (saved?.project.revision ?? 0) + 1,
        updatedAt: Date.now(),
      };
      projects.set(project.id, { ...body, project });
      return ok({ project });
    }
    return route.abort();
  });

  const drawer = page.locator(".wp-drawer");
  const click = (key) => drawer.locator(`[data-wp="${key}"]`).click();
  const confirm = () => page.locator('.wp-confirm [data-wp="confirm"]').click();
  const trigger = () => page.locator("#project-workspace").click();
  const save = async (name) => {
    await trigger();
    await click(name ? "create" : "edit");
    if (name) await drawer.locator('[name="name"]').fill(name);
    await drawer.locator('[type="submit"]').click();
    await drawer.getByText(name ? /Project saved/ : /Project updated/).waitFor();
  };
  const study = async (button) => {
    await page.locator("#atlas-property-menu > summary").click();
    await page.locator(button).click();
  };
  const sample = () => study("#sample-button");
  const cells = Array.from({ length: 16 * 12 }, (_, i) => (i === 17 ? -9999 : 100 + i / 4));
  const importGrid = async (name, spacing) => {
    await study("#custom-button");
    await page.locator("#import-button").click();
    const rows = Array.from({ length: 12 }, (_, i) => cells.slice(i * 16, i * 16 + 16).join(" "));
    const asc = [
      "ncols 16",
      "nrows 12",
      "xllcorner 12",
      "yllcorner 34",
      `cellsize ${spacing}`,
      "nodata_value -9999",
      ...rows,
    ].join("\n");
    await page.locator("#dem-file").setInputFiles({
      name: name + ".asc",
      mimeType: "text/plain",
      buffer: Buffer.from(asc),
    });
    await page.locator("#dem-horizontal").selectOption("ft");
    await page.locator("#dem-vertical").selectOption("ft");
    await page.locator("#submit-import").click();
    await page.locator("#site-title").filter({ hasText: name }).waitFor();
  };

  await page.goto(origin);
  await importGrid("Fern", 8);
  await page.locator("#plan-spacing").selectOption("35");
  await page.locator("#plan-interval").selectOption("5");
  await save("Fern survey");
  await click("close");
  const [gridId] = projects.keys();
  const transects = await page.locator("#total-transects").textContent();
  assert.ok(Number(transects) > 0);
  const note = "Inspect north outlet";
  await page.locator("#atlas-landscape-tab").click();
  await page.locator('[data-section="marks"] summary').click();
  await page.locator("#ls-note").fill(note);
  await page.locator('[data-do="note"]').click();
  await page.locator("#mobile-editor").click();
  await save();
  await click("close");
  const saved = projects.get(gridId);
  const snapshot = snapshotSchema.parse(saved.snapshot);
  const scene = sceneSchema.parse(saved.scene);
  assert.equal(snapshot.kind, "grid");
  assert.deepEqual(snapshot.grid.extent, [12, 34, 140, 130]);
  assert.deepEqual(
    Buffer.from(snapshot.grid.samples, "base64"),
    Buffer.from(Float32Array.from(cells, (z) => (z === -9999 ? -32768 : z)).buffer),
  );
  assert.equal(snapshot.settings.spacing, 35);
  assert.equal(snapshot.interval, 5);
  assert.equal(snapshot.edits.marks[0].label, note);
  assert.ok(scene.elevations.includes(null));
  assert.equal(scene.layers.find((l) => l.id === "marks").pins[0].label, note);

  await sample();
  await page.locator("#plan-spacing").selectOption("120");
  await page.locator("#plan-interval").selectOption("20");
  await save("Private sample");
  const sampleId = [...projects.keys()][1];
  assert.equal(projects.get(sampleId).snapshot.kind, "sample");
  assert.deepEqual(projects.get(sampleId).snapshot.edits.marks, []);
  await click("join");
  await confirm();
  await drawer.getByText("Mica Reed (you)").waitFor();
  await drawer.getByRole("button", { name: "View map" }).click();
  assert.ok(await page.locator(".wp-bar").isVisible());
  await Promise.all([
    page.waitForRequest((r) => r.method() === "DELETE" && r.url().endsWith(`/${sampleId}/room`)),
    sample(),
  ]);
  assert.ok(await page.locator(".wp-bar").isHidden());
  await trigger();
  await drawer.getByText("Current study").waitFor();
  assert.equal(await drawer.locator('[data-wp="edit"],[data-wp="join"],[data-wp="session"]').count(), 0);
  await click("close");

  // A coarse second survey must not inherit the field observation or enable fine design.
  await importGrid("Grove", 40);
  assert.ok(await page.locator("#draw-button").isDisabled());
  await save("Grove overview");
  const coarse = [...projects.values()].at(-1).snapshot;
  assert.equal(coarse.grid.planningAllowed, false);
  assert.deepEqual(coarse.edits.marks, []);
  await drawer.locator(`[data-wp="open"][data-id="${gridId}"]`).click();
  await confirm();
  await drawer.getByText(/Project opened/).waitFor();
  await click("close");
  assert.equal(await page.locator("#site-title").textContent(), "Fern");
  assert.ok(await page.locator("#draw-button").isEnabled());
  assert.equal(await page.locator("#plan-spacing").inputValue(), "35");
  assert.equal(await page.locator("#plan-interval").inputValue(), "5");
  assert.equal(await page.locator("#total-transects").textContent(), transects);
  await save();
  const reopened = projects.get(gridId).snapshot;
  assert.deepEqual(reopened.grid, snapshot.grid);
  assert.deepEqual(reopened.edits, snapshot.edits);
  assert.deepEqual(reopened.settings, snapshot.settings);
  assert.deepEqual(errors, []);
});
