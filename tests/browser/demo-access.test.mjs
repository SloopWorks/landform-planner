import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const origin = "https://planner.test";
const waitlist = "https://sloopworks.com/landform/#waitlist";
const user = { id: "demo", name: "River", handle: "river", units: "imperial" };
const demo = { access: "demo", user: null, loginEnabled: true, emailLoginEnabled: true };
let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
});
after(() => browser?.close());

// Simulate the production origin and session changes without sending mail,
// sharing a location or contacting a live provider.
async function setup(t, width = 1280, account) {
  const page = await browser.newPage({ viewport: { width, height: 820 } });
  const unexpected = [];
  let invited = false;
  page.on("pageerror", (e) => unexpected.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(unexpected, []);
  });
  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === origin) {
      const file = url.pathname.slice(1) || "index.html";
      if (file === "feedback/releases" && route.request().method() === "GET" && !url.search)
        return route.fulfill({ status: 503 }); // Authentication must still work without the public feed.
      if (file === "api/v1/me" && account?.id) {
        return route.fulfill({ json: { ...demo, access: "full", user: account } });
      }
      if (file === "api/v1/me") {
        return route.fulfill({ json: invited ? { ...demo, user, access: "full" } : demo });
      }
      if (file === "api/v1/email/start" && req.method() === "POST")
        return route.fulfill({ json: { challenge: "synthetic" } });
      if (file === "api/v1/email/verify" && req.method() === "POST") {
        const data = req.postDataJSON();
        invited = data.challenge === "synthetic" && data.email === "river@example.com" && data.code === "12345678";
        if (!invited) return route.fulfill({ status: 400, json: { message: "Check your code." } });
        return route.fulfill({ json: { signedIn: true } });
      }
      if (invited && file === "api/v1/projects" && req.method() === "GET")
        return route.fulfill({ json: { projects: [] } });
      if (invited && file === "api/v1/logout" && req.method() === "POST") {
        invited = false;
        return route.fulfill({ json: { signedOut: true } });
      }
      if (file === "field-data.mjs" && !invited && !account?.id) unexpected.push("live references");
      if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file))
        return route.fulfill({ path: join(root, file) });
    }
    unexpected.push(url.pathname);
    return route.abort();
  });
  return page;
}

test("demo skips saved live studies, reference requests and paid reviews", async (t) => {
  const page = await setup(t);
  await page.addInitScript(() => {
    localStorage.setItem("landform-last-atlas-view", JSON.stringify({ kind: "live", input: { lat: 0, lon: 0 } }));
    localStorage.setItem("landform-field-rendering-v1", JSON.stringify({ references: ["us-contour-2"] }));
  });
  await page.goto(origin);
  await page.locator("#project-workspace").waitFor();
  assert.equal(await page.isVisible("#explorer-button"), false);
  assert.equal(await page.isVisible("#atlas-property-menu"), false);
  assert.equal(await page.locator("#demo-waitlist").getAttribute("href"), waitlist);
  assert.equal(await page.locator("#video-tour").count(), 1);
  await page.locator("#open-landscape").click();
  await page.locator('[data-do="mode:online"]').click();
  await page.locator('[data-do="vision:example"]').click();
  await page.locator('[data-do="vision-hit:1"]').waitFor();
  assert.equal(await page.locator('[data-do="vision-new"],[data-do="vision:prepare"],[data-do="vision:connect"]').count(), 0);
  assert.equal(await page.isVisible('[data-do="address"]'), false);
  await page.locator('[data-do="mode:groundwater"]').click();
  await page.locator(".gw-selected").waitFor();
  assert.equal(await page.locator('[data-gw="refresh"],[data-gw="example"]').count(), 0);
});

test("unknown hosted access stays restricted and an uninvited sign-in offers a waitlist", async (t) => {
  const page = await setup(t, 320);
  await page.route("**/api/v1/me", (route) => route.abort(), { times: 1 });
  await page.goto(origin);
  assert.equal(await page.isVisible("#explorer-button"), false);
  await page.goto(origin + "/?signin=restricted#workspace");
  await page.getByText(/doesn’t have an invitation/).waitFor();
  assert.equal(await page.locator(".wp-drawer a", { hasText: "Join the beta waitlist" }).getAttribute("href"), waitlist);
  assert.equal(await page.locator('[data-wp="create"]').count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await page.evaluate(() => location.search + location.hash), "");
});

test("email verification resumes the intended screen and sign-out returns to the demo", async (t) => {
  const page = await setup(t, 375);
  await page.goto(origin + "/#pair");
  const form = page.locator("[data-email-login]");
  const submit = () => form.locator("[type=submit]").click();
  // Simulate abandoning GitHub and returning from an email client.
  await page.locator("[data-login]").evaluate(link => {
    link.addEventListener("click", event => event.preventDefault(), { once: true });
    link.click();
  });
  await form.locator("[name=email]").fill("river@example.com");
  await submit();
  await form.locator("[name=code]").waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await form.locator("[name=code]").fill("99999999");
  await submit();
  await form.getByText("Check your code.").waitFor();
  assert.equal(await page.isVisible("#explorer-button"), false);
  await form.locator("[name=code]").fill("12345678");
  await submit();
  await page.locator('[data-form="pair"]').waitFor();
  assert.equal(await page.isVisible("#explorer-button"), true);
  assert.equal(await page.isVisible("#demo-waitlist"), false);
  assert.equal(await page.locator('[data-form="pair"] [name=code]').inputValue(), "");
  assert.equal(await page.evaluate(() => location.search + location.hash), "");
  await page.locator('.wp-drawer [data-wp="profile"]').click();
  await page.locator('[data-wp="logout"]').click();
  await page.locator('.wp-confirm [data-wp="confirm"]').click();
  await page.locator('#project-workspace[aria-label="Sign in"]').waitFor();
  assert.equal(await page.isVisible("#explorer-button"), false);
  assert.equal(await page.isVisible("#demo-waitlist"), true);
});

test("changing accounts keeps the previous map, search camera and field drafts separate", async (t) => {
  const account = { ...user, id: "river" };
  const page = await setup(t, 1280, account);
  await page.addInitScript(() => {
    const read = Storage.prototype.getItem;
    window.keysRead = [];
    Storage.prototype.getItem = function (key) {
      window.keysRead.push(key);
      return read.call(this, key);
    };
    localStorage.setItem("landform-last-atlas-view", JSON.stringify({ kind: "sample" }));
  });
  await page.goto(origin);
  await page.locator("#explorer-button").waitFor();
  assert.match(await page.locator("#site-title").innerText(), /Transou/);
  await page.locator("#atlas-property-menu summary").click();
  await page.locator("#sample-button").click();
  assert.doesNotMatch(await page.locator("#site-title").innerText(), /Transou/);
  account.id = "willow";
  await page.reload();
  await page.locator("#explorer-button").waitFor();
  assert.match(await page.locator("#site-title").innerText(), /Transou/);
  const keys = await page.evaluate(() => window.keysRead);
  assert.ok(keys.includes("landform-explorer-camera-v1:willow"));
  assert.ok(keys.includes("landform-last-atlas-view:willow"));
  const privateKeys = keys.filter((k) => /^landform-(explorer|last|review|soil|field-v1|sculpt)/.test(k));
  assert.ok(privateKeys.some((k) => k.startsWith("landform-field-v1:")));
  assert.ok(privateKeys.every((k) => k.endsWith(":willow")));
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("landform-last-atlas-view:river")).kind), "sample");
  account.id = "river";
  await page.reload();
  await page.locator("#explorer-button").waitFor();
  assert.doesNotMatch(await page.locator("#site-title").innerText(), /Transou/);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("landform-last-atlas-view")).kind), "sample");
});
