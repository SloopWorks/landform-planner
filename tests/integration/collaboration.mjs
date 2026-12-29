import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";
import { fieldFiles } from "../fixtures/mark-media.mjs";

// Every request is in-process, including requests bearing the native client's
// trusted origin. Never send test identities, device codes or cookies to a site.
const origin = "https://planner.test";
const api = "/api/v1";
async function worker(t) {
  const entry = await build({
    stdin: {
      contents: `import {handlePlatform} from "./worker/platform/api.ts";
      export default {fetch(request,env){return handlePlatform(request,env)}}`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: "esm",
    write: false,
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      script: entry.outputFiles[0].text,
      modules: true,
      compatibilityDate: "2026-12-11",
      bindings: {
        GITHUB_CLIENT_ID: "fixture",
        GITHUB_CLIENT_SECRET: "fixture",
        LANDFORM_INVITES: JSON.stringify([
          { subject: "1", emails: [] },
          { subject: "2", emails: [] },
        ]),
      },
      d1Databases: ["DB"],
      r2Buckets: ["MEDIA"],
      outboundService: async (req) => {
        if (req.url === "https://github.com/login/oauth/access_token") {
          const params = new URLSearchParams(await req.text());
          assert.ok(params.get("code_verifier"));
          return Response.json({ access_token: params.get("code") });
        }
        assert.equal(req.url, "https://api.github.com/user");
        const owner = req.headers.get("Authorization") === "Bearer alice";
        return Response.json({ id: owner ? 1 : 2, login: owner ? "alice" : "fern" });
      },
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  for (const file of (await readdir("migrations")).filter((s) => s.endsWith(".sql")).sort()) {
    const statements = unstable_splitSqlQuery(await readFile("migrations/" + file, "utf8"));
    await db.batch(statements.map((sql) => db.prepare(sql)));
  }
  return mf;
}

async function planner(browser, mf, identity) {
  const context = await browser.newContext({
    viewport: identity === "fern" ? { width: 390, height: 844 } : { width: 1280, height: 840 },
    serviceWorkers: "block",
  });
  // Drive the actual Worker state-cookie exchange with an in-memory identity provider.
  const start = await mf.dispatchFetch(origin + api + "/login", { redirect: "manual" });
  assert.equal(start.status, 303);
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const callback = await mf.dispatchFetch(origin + api + "/callback?code=" + identity + "&state=" + state, {
    headers: { cookie: start.headers.get("set-cookie").split(";")[0] },
    redirect: "manual",
  });
  assert.equal(callback.status, 303);
  const session = callback.headers.getSetCookie().find((value) => value.startsWith("__Host-lf="));
  assert.ok(session, "Missing browser session");
  await context.addCookies([
    {
      name: "__Host-lf",
      value: session.split(";")[0].split("=")[1],
      secure: true,
      httpOnly: true,
      url: origin,
    },
  ]);
  let unchangedRooms = 0;
  const uploads = [],
    mediaReads = [];
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== origin) {
      if (url.hostname === "example.org") mediaReads.push(url.pathname);
      return route.abort();
    }
    if (url.pathname.startsWith(api + "/")) {
      const headers = await request.allHeaders();
      const body = request.postDataBuffer();
      if (request.method() === "POST" && url.pathname.startsWith(api + "/media/")) {
        uploads.push({
          fileId: url.pathname.split("/").at(-1),
          project: headers["x-project-id"],
          revision: headers["x-project-revision"],
          mime: headers["content-type"],
          body,
        });
      }
      if (request.method() === "GET" && url.pathname.includes("/media/")) mediaReads.push(url.pathname);
      const response = await mf.dispatchFetch(url.href, {
        method: request.method(),
        headers,
        body,
      });
      const data = Buffer.from(await response.arrayBuffer());
      if (url.pathname.endsWith("/room") && url.searchParams.has("since") &&
          response.status === 200 && JSON.parse(data).unchanged) unchangedRooms++;
      return route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: data,
      });
    }
    const file = url.pathname.slice(1) || "index.html";
    if (!/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file)) return route.abort();
    return route.fulfill({ path: "dist/" + file });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  await page.goto(origin + (identity === "fern" ? "/#pair" : "/#workspace"));
  const panel = page.locator(".wp-drawer");
  return {
    page,
    panel,
    uploads,
    mediaReads,
    unchangedRooms: () => unchangedRooms,
    click: (action) =>
      panel
        .locator('[data-wp="' + action + '"]')
        .first()
        .click(),
    fill: (key, value) => panel.locator('[name="' + key + '"]').fill(value),
    submit: () => panel.locator('[type="submit"]').first().click(),
    wait: (value) => panel.getByText(value).first().waitFor(),
    confirm: () => page.locator('.wp-confirm [data-wp="confirm"]').click(),
  };
}

async function attachFiles(owner, project, marker) {
  await owner.page.bringToFront();
  await owner.wait(marker.label);
  await owner.click("close");
  await owner.page.click("#atlas-edit-tab");
  const edit = owner.page.locator("#edit-tools");
  await edit.locator(".ed-mark").filter({ hasText: marker.label }).click();
  await edit.locator("[data-edit=edit-mark]").click();
  const files = await fieldFiles(owner.page);
  // Simulate the native camera picker without device or room access. The
  // existing mark stays in place and only the reviewed bearing is transmitted.
  await owner.page.evaluate(() => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
  });
  await edit.locator("[data-edit=camera]").click();
  const choose = owner.page.waitForEvent("filechooser");
  await owner.page.click("[data-camera=native]");
  await (await choose).setFiles(files[0]);
  await owner.page.fill("[data-camera-bearing]", "127");
  await owner.page.click("[data-camera=use]");
  await edit.locator(".ed-file-field").first().waitFor();
  await edit.locator("[data-mark-files]").setInputFiles(files[1]);
  await edit.locator(".ed-file-field").nth(1).waitFor();
  assert.equal(owner.uploads.length, 0, "Picking files must not upload them");
  const [updated] = await Promise.all([
    owner.page.waitForResponse(
      (res) => res.request().method() === "PUT" && res.url().endsWith("/annotations/" + marker.id),
    ),
    edit.locator("form .primary").click(),
  ]);
  assert.equal(updated.status(), 200);
  await edit.locator(".ed-attachment img").waitFor();
  assert.equal(owner.uploads.length, 2);
  for (const { mimeType, buffer } of files) {
    const upload = owner.uploads.find((upload) => upload.mime === mimeType);
    assert.equal(upload.project, project.id);
    assert.equal(upload.revision, String(project.revision));
    assert.deepEqual(upload.body, buffer);
  }
  return owner.uploads.find((upload) => upload.mime === "video/webm");
}

async function inspectFiles(phone, project, marker, video) {
  await phone.page.bringToFront();
  await phone.click("home");
  await phone.click("refresh");
  await phone.click("open");
  await phone.confirm();
  await phone.wait(/Project opened/);
  await phone.click("layers");
  const edit = phone.page.locator("#edit-tools");
  const item = edit.locator(".ed-mark").filter({ hasText: marker.label });
  await item.waitFor();
  assert.deepEqual(phone.mediaReads, [], "Opening a property must not prefetch its private files");
  await item.click();
  await edit.locator(".ed-note strong").getByText("after rain").waitFor();
  await edit
    .locator("[data-field-summary]")
    .getByText(/127° .*manual/)
    .waitFor();
  assert.equal(await edit.locator("[data-edit=edit-mark]").count(), 0);
  await phone.page.waitForFunction(
    () => document.querySelector("#edit-tools .ed-attachment img")?.naturalWidth === 64,
  );
  const player = edit.locator(".ed-attachment video");
  await player.evaluate((element) => {
    element.muted = true;
    return element.play();
  });
  await phone.page.waitForFunction(() => {
    const element = document.querySelector("#edit-tools .ed-attachment video");
    return element?.videoWidth === 64 && element.currentTime > 0;
  });
  assert.ok(!phone.mediaReads.includes("/marker.jpg"), "External images still require a separate action");
  const url = api + "/projects/" + project.id + "/media/" + video.fileId;
  const range = await phone.page.evaluate(async (url) => {
    const response = await fetch(url, { headers: { Range: "bytes=8-23" } });
    return {
      status: response.status,
      type: response.headers.get("content-type"),
      span: response.headers.get("content-range"),
      bytes: [...new Uint8Array(await response.arrayBuffer())],
    };
  }, url);
  assert.equal(range.status, 206);
  assert.equal(range.type, video.mime);
  assert.equal(range.span, "bytes 8-23/" + video.body.length);
  assert.deepEqual(Buffer.from(range.bytes), video.body.subarray(8, 24));
  await edit.getByRole("button", { name: "Expand video" }).click();
  const expanded = phone.page.locator(".ed-viewer[open] video");
  await expanded.waitFor();
  return { url, player: await expanded.elementHandle() };
}

// The JVM runs LandformRoom and LandformScene unchanged. Only the gateway uses
// pipes in place of HTTPS, and the clock moves on demand for polling tests.
function headset(t, mf, roomResponses) {
  const child = spawn(
    process.env.LANDFORM_JAVA,
    [
      "-cp",
      process.env.LANDFORM_PROBE_CLASSPATH,
      "com.sloopworks.landform.RoomProbe",
      "quest/app/build/generated/landformAssets/demo.json",
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = (value) => child.stdin.write(JSON.stringify(value) + "\n");
  return async (cmd) => {
    send(cmd);
    for (;;) {
      const line = await lines.next();
      assert.ok(!line.done, "Headset client exited early");
      const call = JSON.parse(line.value);
      if (call.state) return call.state;
      const headers = { "Content-Type": "application/json" };
      if (call.token) headers.Authorization = "Bearer " + call.token;
      const response = await mf.dispatchFetch(
        "https://landform-planner-explorer.patjackson52.workers.dev" + api + call.path,
        { method: call.method, headers, body: JSON.stringify(call.body) },
      );
      const body = await response.json();
      if (call.path.includes("/room?since=")) roomResponses.push(body);
      send({ status: response.status, body });
    }
  };
}

test(
  "desktop owner, mobile viewer and Quest client share the same ACL, aerial, project layers, marks and media",
  { timeout: 120000 },
  async (t) => {
    const mf = await worker(t);
    const browser = await chromium.launch({
      args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
    });
    t.after(() => browser.close());
    const owner = await planner(browser, mf, "alice");
    const phone = await planner(browser, mf, "fern");
    const roomResponses = [];
    const quest = headset(t, mf, roomResponses);
    await owner.click("create");
    await owner.fill("name", "Slope planning");
    await owner.submit();
    await owner.wait(/Project saved/);

    const pair = await quest({ op: "pair" });
    assert.equal(pair.pairCode.length, 8);
    await phone.fill("code", pair.pairCode);
    await phone.submit();
    await phone.wait(/Headset approved/);
    const session = await quest({ advance: 6000 });
    assert.equal(session.connected, true);
    assert.equal(session.projects.length, 0);

    await owner.click("share");
    await owner.fill("handle", "fern");
    await owner.panel.locator('select[name="role"]').selectOption("editor");
    await owner.submit();
    await owner.wait(/now has editor access/);
    const list = await quest({ op: "refresh" });
    assert.equal(list.projects.length, 1);
    const live = await quest({ op: "open", id: list.projects[0].id });
    assert.equal(live.role, "editor");
    assert.ok(live.aerialBytes > 1000);
    await quest({ advance: 100 });
    assert.equal(roomResponses.at(-1)?.unchanged, true);
    assert.equal(roomResponses.at(-1).annotations, undefined);
    await owner.click("home");
    await owner.click("join");
    await owner.confirm();
    await owner.wait(/alice \(you\)/);
    const nextPoll = owner.page.waitForResponse((res) => res.url().includes("/room?since=") && res.ok());
    await owner.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await nextPoll;
    assert.ok(owner.unchangedRooms() > 0);
    await owner.fill("label", "Check crossing");
    await owner.panel.locator('[value="pin"]').click();
    await owner.page.locator("#map").press("Enter");
    await owner.wait("Check crossing");

    const update = await quest({ advance: 5000 });
    assert.equal(roomResponses.at(-1).annotations[0].label, "Check crossing");
    assert.equal(update.pins[0].label, "Check crossing");
    assert.equal(update.pins[0].canDelete, false);
    assert.equal(update.people[0].name, "alice");
    const [[x, y, z]] = update.pins[0].points;
    const path = [
      [x, y, z],
      [x + 10, y, z],
    ];
    await quest({ op: "line", points: path, label: "Survey path" });
    await owner.wait("Survey path");

    // The signed-in browser creates a layer and rich note. The native client
    // receives only attachment types over its graphics bridge.
    const project = list.projects[0];
    const layerId = await owner.page.evaluate(
      async ({ project, path }) => {
        async function post(resource, fields) {
          const response = await fetch("/api/v1/projects/" + project.id + "/" + resource, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...fields, revision: project.revision }),
          });
          if (!response.ok) throw new Error("Could not save " + resource + " · " + response.status);
          return response.json();
        }
        const { layer } = await post("layers", { name: "Footpaths" });
        await post("annotations", {
          id: crypto.randomUUID(),
          layerId: layer.id,
          label: "Trail marker",
          color: "#ab3344",
          points: [path[1]],
          note: "Check **after rain**",
          media: [{ kind: "image", url: "https://example.org/marker.jpg" }],
        });
        return layer.id;
      },
      { project, path },
    );
    const annotated = await quest({ advance: 5000 });
    assert.equal(annotated.layers[0].name, "Footpaths");
    const marker = annotated.pins.find((pin) => pin.layerId === layerId);
    assert.equal(marker.author, "alice");
    assert.equal(marker.note, "Check **after rain**");
    assert.deepEqual(marker.attachments, ["image"]);
    assert.equal(marker.media, undefined);
    const stable = await quest({ advance: 5000 });
    assert.equal(roomResponses.at(-1).unchanged, true);
    assert.deepEqual(stable.pins, annotated.pins);
    const saved = await quest({ op: "pin", points: [path[0]], layerId, label: "Path start" });
    const pin = saved.pins.find((item) => item.label === "Path start");
    assert.equal(pin.layerId, layerId);
    await owner.wait("Path start");
    const refreshed = await quest({ advance: 5000 });
    const current = refreshed.pins.find((item) => item.id === pin.id);
    assert.equal(current.author, "fern");
    const deleted = await quest({ op: "delete", id: current.id, version: current.version });
    assert.ok(!deleted.pins.some((item) => item.id === current.id));
    const video = await attachFiles(owner, project, marker);
    await owner.page.click("#project-workspace");
    await owner.click("share");
    await owner.panel.locator("[data-member]").selectOption("viewer");
    await owner.wait(/now has viewer access/);
    const viewer = await quest({ advance: 5000 });
    assert.equal(viewer.role, "viewer");
    const updated = viewer.pins.find((item) => item.id === marker.id);
    assert.deepEqual(updated.attachments.sort(), ["image", "image", "video"]);
    assert.equal(updated.media, undefined);
    assert.ok(!JSON.stringify(updated).includes(video.fileId));
    const { url, player } = await inspectFiles(phone, project, marker, video);
    assert.ok(!owner.mediaReads.includes("/marker.jpg"));
    await owner.click("remove");
    await owner.confirm();
    await owner.panel.locator('[data-wp="remove"]').waitFor({ state: "detached" });
    const removed = await quest({ advance: 15000 });
    assert.equal(removed.role, "demo");
    assert.equal(removed.projectId, "");
    assert.deepEqual(removed.pins, []);
    assert.deepEqual(removed.layers, []);
    assert.deepEqual(removed.people, []);
    const revoked = await phone.page.evaluate(async (url) => {
      document.dispatchEvent(new Event("visibilitychange"));
      return (await fetch(url, { headers: { Range: "bytes=8-23" }, cache: "no-store" })).status;
    }, url);
    assert.equal(revoked, 404);
    await phone.page.locator(".ed-viewer").waitFor({ state: "detached" });
    assert.equal(await phone.page.locator("#edit-tools .ed-attachment :is(img,video)").count(), 0);
    assert.ok(await player.evaluate((el) => el.paused && !el.hasAttribute("src")));
  },
);
