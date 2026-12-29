import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../../", import.meta.url));
const origin = "https://planner.test";
let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
});
after(() => browser?.close());

// Exercise layout, feature flags and changing accounts without external requests.
async function setup(t, account, address) {
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, reducedMotion: "reduce" });
  const unexpected = [];
  page.on("pageerror", (error) => unexpected.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(unexpected, []);
  });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) {
      const file = url.pathname.slice(1) || "index.html";
      if (file === "feedback/releases" && route.request().method() === "GET" && !url.search)
        return route.fulfill({ status: 503 }); // Authentication must still work without the public feed.
      if (file === "api/v1/me") return route.fulfill({ json: account });
      if (account.user && file === "api/v1/projects") return route.fulfill({ json: { projects: [] } });
      if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file))
        return route.fulfill({ path: join(root, file) });
    }
    unexpected.push(url.pathname);
    return route.abort();
  });
  await page.goto(origin + address);
  return page;
}

test("the invitation drawer fits four methods on a narrow phone and hides unavailable providers", async (t) => {
  const guest = {
    access: "demo",
    user: null,
    loginEnabled: true,
    googleLoginEnabled: true,
    appleLoginEnabled: true,
    emailLoginEnabled: true,
  };
  const page = await setup(t, guest, "/#workspace");
  const drawer = page.locator(".wp-drawer");
  const methods = ["Google", "Apple", "GitHub"];
  for (const name of methods) {
    const button = drawer.getByRole("link", { name: "Sign in with " + name });
    const path = name === "GitHub" ? "" : "/" + name.toLowerCase();
    assert.equal(await button.getAttribute("href"), "/api/v1/login" + path + "?returnTo=%2F%3Fsignin%3Ddone");
    assert.equal(await button.getAttribute("target"), "_blank");
    assert.match(await button.getAttribute("rel"), /noopener/);
    await button.locator("img").evaluate((image) => image.decode());
    const bounds = await button.boundingBox();
    assert.ok(bounds.height >= 44 && bounds.y + bounds.height <= 568);
  }
  const code = await drawer.getByRole("button", { name: "Email me a code" }).boundingBox();
  assert.ok(code.y + code.height <= 568);
  assert.equal(await drawer.locator(".wp-body").evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  await drawer.getByText(/Hide My Email/).waitFor();
  guest.appleLoginEnabled = guest.loginEnabled = guest.emailLoginEnabled = false;
  await page.goto(origin + "/?signin=failed#workspace");
  await drawer.getByText(/Sign-in did not complete/).waitFor();
  assert.deepEqual(await drawer.locator("[data-login]").allInnerTexts(), ["Sign in with Google"]);
  assert.equal(await drawer.locator(".wp-or, [data-email-login]").count(), 0);
  assert.equal(await page.evaluate(() => location.hash + location.search), "");
  await page.goto(origin + "/?signin=done");
  await drawer.getByText(/couldn’t confirm your sign-in/).waitFor();
  assert.equal(await drawer.locator('[data-wp="profile"]').count(), 0);
});

test("Profile keeps edits during account changes and can remove a disabled provider with consent", async (t) => {
  const account = {
    access: "full",
    user: { id: "test", handle: "willow", name: "Willow", color: "#345a4c", units: "imperial" },
    googleLoginEnabled: true,
    linkedProviders: ["apple"],
  };
  const page = await setup(t, account, "/?signin=conflict#workspace");
  const drawer = page.locator(".wp-drawer");
  await drawer.getByText(/couldn’t connect this account/).waitFor();
  assert.equal(await page.evaluate(() => location.hash + location.search), "");
  const name = drawer.getByLabel("Display name");
  await name.fill("Unfinished draft");
  await drawer.getByText(/Sign-in unavailable/).waitFor();
  const connect = drawer.getByRole("button", { name: "Connect Google", exact: true });
  const form = connect.locator("..");
  assert.equal(await form.getAttribute("action"), "/api/v1/link/google");
  assert.equal(await form.getAttribute("method"), "post");
  assert.equal(await form.getAttribute("target"), "_blank");
  assert.equal(await form.getAttribute("rel"), "noopener");
  await connect.focus();
  // A change made in a separate tab must be read back from /me.
  account.linkedProviders.push("google");
  await page.evaluate(() => {
    const channel = new BroadcastChannel("landform-account");
    channel.postMessage("signed-in");
    channel.close();
  });
  await drawer.getByRole("button", { name: "Disconnect Google" }).waitFor();
  assert.equal(
    await page.evaluate(() => document.activeElement.getAttribute("aria-label")),
    "Disconnect Google",
  );
  assert.equal(await name.inputValue(), "Unfinished draft");

  const disconnect = drawer.getByRole("button", { name: "Disconnect Apple" });
  const confirm = page.locator(".wp-confirm");
  let calls = 0;
  await page.route("**/api/v1/unlink/apple", (route) => {
    const req = route.request();
    assert.equal(req.method(), "POST");
    assert.deepEqual(req.postDataJSON(), {});
    calls++;
    account.linkedProviders = ["google"];
    return route.fulfill({ json: { ok: true } });
  });
  await disconnect.click();
  await confirm.getByText(/other browsers and headsets/).waitFor();
  await confirm.locator('[data-wp="cancel"]').click();
  assert.equal(calls, 0);
  await disconnect.click();
  await confirm.locator('[data-wp="confirm"]').click();
  await drawer.getByText(/Apple disconnected/).waitFor();
  assert.equal(calls, 1);
  assert.equal(await drawer.locator('[data-provider="apple"]').count(), 0);
  assert.equal(await name.inputValue(), "Unfinished draft");
  await drawer.getByRole("button", { name: "Sign out", exact: true }).click();
  await confirm.getByText(/Paired headsets stay signed in/).waitFor();
});
