import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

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
        LANDFORM_INVITES: JSON.stringify([{ subject: "1", emails: [] }, { subject: "2", emails: [] }]),
      },
      d1Databases: ["DB"],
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
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith(api + "/")) {
      const response = await mf.dispatchFetch(url.href, {
        method: request.method(),
        headers: await request.allHeaders(),
        body: request.postDataBuffer(),
      });
      return route.fulfill({
        status: response.status,
        contentType: "application/json",
        body: await response.text(),
      });
    }
    const file = url.pathname.slice(1) || "index.html";
    if (!/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file)) return route.abort();
    return route.fulfill({ path: "dist/" + file });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(origin + (identity === "fern" ? "/#pair" : "/#workspace"));
  const panel = page.locator(".wp-drawer");
  return {
    page,
    panel,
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

// The JVM runs LandformRoom and LandformScene unchanged. Only the gateway uses
// pipes in place of HTTPS, and the clock moves on demand for polling tests.
function headset(t, mf) {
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
      send({ status: response.status, body: await response.json() });
    }
  };
}

test(
  "desktop owner, mobile consent and Quest client share the same ACL, aerial, pins and lines",
  { timeout: 75000 },
  async (t) => {
    const mf = await worker(t);
    const browser = await chromium.launch({
      args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
    });
    t.after(() => browser.close());
    const owner = await planner(browser, mf, "alice");
    const phone = await planner(browser, mf, "fern");
    const quest = headset(t, mf);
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
    await owner.click("home");
    await owner.click("join");
    await owner.confirm();
    await owner.wait(/alice \(you\)/);
    await owner.fill("label", "Check crossing");
    await owner.panel.locator('[value="pin"]').click();
    await owner.page.locator("#map").press("Enter");
    await owner.wait("Check crossing");

    const update = await quest({ advance: 5000 });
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
    await owner.click("share");
    await owner.click("remove");
    await owner.confirm();
    await owner.panel.locator('[data-wp="remove"]').waitFor({ state: "detached" });
    const removed = await quest({ advance: 15000 });
    assert.equal(removed.role, "demo");
    assert.equal(removed.projectId, "");
    assert.deepEqual(removed.pins, []);
    assert.deepEqual(removed.people, []);
  },
);
