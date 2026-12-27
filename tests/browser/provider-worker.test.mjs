import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { google, origin, providerWorker } from "../helpers/provider-worker.mjs";

// Playwright routing stops at the first HTTP redirect. Re-enter the offline
// router with top-level navigation, leaving Set-Cookie handling to Chromium.
const navigate = (location) => `<script>location.replace(${JSON.stringify(location)})</script>`;

test("Google sign-in, Apple private email connection and return visit through the local Worker and D1", async (t) => {
  const { request, grant } = await providerWorker(t);
  const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  t.after(() => browser.close());
  const context = await browser.newContext({
    offline: true,
    serviceWorkers: "block",
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  const apple = {
    sub: "relay-account",
    email: "relay@privaterelay.appleid.com",
    email_verified: "true",
    is_private_email: true,
  };
  const callbacks = [];
  await context.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const callback = url.searchParams.get("redirect_uri");
    if (url.origin === "https://accounts.google.com") {
      assert.equal(callback, origin + "/api/v1/callback/google");
      return route.fulfill({ contentType: "text/html", body: navigate(callback + "?" + grant(url, google)) });
    }
    if (url.origin === "https://appleid.apple.com") {
      assert.equal(callback, origin + "/api/v1/callback/apple");
      const params = grant(url, callbacks.length ? { sub: apple.sub } : apple);
      return route.fulfill({
        contentType: "text/html",
        body: `<form method="post" action="${callback}">
          <input name="code" value="${params.get("code")}">
          <input name="state" value="${params.get("state")}">
        </form><script>document.forms[0].submit()</script>`,
      });
    }
    if (url.origin !== origin) return route.abort();
    const file = url.pathname.slice(1) || "index.html";
    if (!file.startsWith("api/v1/")) {
      if (!/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file)) return route.abort();
      return route.fulfill({ path: file });
    }
    const headers = await req.allHeaders();
    const path = file.slice("api/v1/".length);
    if (path === "callback/apple") callbacks.push(headers);
    const res = await request(path + url.search, {
      method: req.method(),
      headers,
      body: req.postDataBuffer(),
    });
    const cookies = res.headers.getSetCookie();
    const setCookie = cookies.length ? { "set-cookie": cookies.join("\n") } : {};
    if (res.status === 303)
      return route.fulfill({
        contentType: "text/html",
        headers: setCookie,
        body: navigate(res.headers.get("location")),
      });
    return route.fulfill({
      status: res.status,
      contentType: "application/json",
      headers: setCookie,
      body: await res.text(),
    });
  });

  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  const drawer = page.locator(".wp-drawer");
  const me = () => page.evaluate(async () => (await fetch("/api/v1/me")).json());
  const profile = () => drawer.locator('[data-wp="profile"]').click();
  const confirm = () => page.locator('.wp-confirm [data-wp="confirm"]').click();
  const signOut = async () => {
    await drawer.locator('[data-wp="logout"]').click();
    await confirm();
    await page.locator('#project-workspace[aria-label="Sign in"]').waitFor();
    assert.equal((await me()).access, "demo");
  };

  await page.goto(origin + "/#workspace");
  await drawer.getByRole("link", { name: "Sign in with Google" }).click();
  await profile();
  const { user } = await me();
  assert.ok(user);
  await drawer.getByRole("button", { name: "Connect Apple", exact: true }).click();
  const disconnect = drawer.getByRole("button", { name: "Disconnect Apple" });
  await disconnect.waitFor();
  assert.deepEqual((await me()).linkedProviders, ["apple"]);
  await signOut();

  await page.locator("#project-workspace").click();
  await drawer.getByRole("link", { name: "Sign in with Apple" }).click();
  await profile();
  assert.deepEqual((await me()).user, user);
  await disconnect.click();
  await confirm();
  await drawer.getByRole("button", { name: "Connect Apple", exact: true }).waitFor();
  assert.deepEqual((await me()).linkedProviders, []);
  await signOut();
  assert.equal(callbacks.length, 2);
  for (const headers of callbacks) {
    assert.equal(headers.origin, "https://appleid.apple.com");
    assert.match(headers.cookie, /__Host-lf-apple=/);
    assert.doesNotMatch(headers.cookie, /__Host-lf=/);
  }
});
