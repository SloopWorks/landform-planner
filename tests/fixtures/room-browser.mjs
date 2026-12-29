import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { build } from "esbuild";
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";
// Every request is in-process, including requests bearing the native client's
// trusted origin. Never send test identities, device codes or cookies to a site.
const origin = "https://planner.test";
export const api = "/api/v1";
export async function worker(t, live = false) {
  const entry = await build({
    stdin: {
      contents: `import {handlePlatform} from "./worker/platform/api.ts";
      ${live ? 'export {LiveTabletop} from "./worker/index.mjs";' : ""}
      export default {fetch(request,env){return handlePlatform(request,env)}}`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    external: ["cloudflare:*", "node:crypto"],
    format: "esm",
    write: false,
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      script: entry.outputFiles[0].text,
      modules: true,
      compatibilityDate: "2026-12-11",
      compatibilityFlags: ["nodejs_compat"],
      bindings: {
        GITHUB_CLIENT_ID: "fixture",
        GITHUB_CLIENT_SECRET: "fixture",
        LANDFORM_INVITES: JSON.stringify([
          { subject: "1", emails: [] },
          { subject: "2", emails: [] },
        ]),
      },
      durableObjects: live ? { LIVE: { className: "LiveTabletop", useSQLite: true } } : {},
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
        return Response.json({
          id: owner ? 1 : 2,
          login: owner ? "alice" : "fern",
        });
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

export async function planner(browser, mf, identity, { live = false, viewport, onFrame, startAt } = {}) {
  const context = await browser.newContext({
    viewport: viewport ?? (identity === "fern" ? { width: 390, height: 844 } : { width: 1280, height: 840 }),
    serviceWorkers: "block",
  });
  // Drive the actual Worker state-cookie exchange with an in-memory identity provider.
  const start = await mf.dispatchFetch(origin + api + "/login", {
    redirect: "manual",
  });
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
  // Playwright's WebSocketRoute does not expose upgrade headers. Forward
  // the signed-in fixture identity and the browser's current test cookie.
  const profile =
    live &&
    (
      await (
        await mf.dispatchFetch(origin + api + "/me", {
          headers: { cookie: session.split(";")[0] },
        })
      ).json()
    ).user.id;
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
  await context.routeWebSocket("**/*", async (route) => {
    const url = new URL(route.url());
    if (!live || url.origin !== origin.replace("https:", "wss:") || !url.pathname.endsWith("/live"))
      return route.close();
    const cookie = (await context.cookies(origin)).find((c) => c.name === "__Host-lf");
    const res = await mf.dispatchFetch(origin + url.pathname + url.search, {
      headers: {
        Origin: origin,
        Upgrade: "websocket",
        Cookie: "__Host-lf=" + (cookie?.value ?? ""),
        "Sec-WebSocket-Protocol": "landform-live." + profile,
      },
    });
    const socket = res.webSocket;
    if (!socket) return route.close();
    assert.equal(res.headers.get("Sec-WebSocket-Protocol"), "landform-live." + profile);
    socket.addEventListener("message", (event) => {
      onFrame?.("in", JSON.parse(event.data));
      route.send(event.data);
    });
    socket.addEventListener("close", (event) => void route.close({ code: event.code }));
    route.onMessage((message) => {
      onFrame?.("out", JSON.parse(message));
      if (socket.readyState === 1) socket.send(message);
    });
    route.onClose(() => {
      if (socket.readyState === 1) socket.close(1000);
    });
    socket.accept();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  await page.goto(origin + (startAt ?? (identity === "fern" ? "/#pair" : "/#workspace")));
  const panel = page.locator(".wp-drawer");
  return {
    page,
    panel,
    uploads,
    unchangedRooms: () => unchangedRooms,
    mediaReads,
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
