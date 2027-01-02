import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { feedbackBuild } from "../../shared/feedback-build.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const origin = "https://planner.test";
const profile = { id: "synthetic", name: "River", handle: "river", units: "imperial", color: "#135579" };
const grant = "a".repeat(43);
const release = {
  id: "19",
  build: feedbackBuild,
  version: "1.9",
  date: "2026-12-29",
  notes: "**New controls**\n- Report a bug or request a change from Info or Profile.",
};
let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
});
after(() => browser?.close());

async function planner(t, { width = 1200, signedIn = false, enabled = true } = {}) {
  const page = await browser.newPage({ viewport: { width, height: width < 600 ? 790 : 850 } });
  const problems = [];
  const calls = [];
  const posts = [];
  let expired = false;
  page.on("pageerror", (e) => problems.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(problems, []);
  });
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const file = url.pathname.slice(1) || "index.html";
    if (url.origin !== origin) {
      problems.push("Unexpected host");
      return route.abort();
    }
    if (/^assets\/vendor-field\/feedback-[0-9a-f]{64}\.txt$/.test(file))
      return route.fulfill({ path: join(root, "dist", file) });
    if (file === "index.html")
      return route.fulfill({
        path: join(root, file),
        headers: {
          "Content-Security-Policy": "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
          "X-Frame-Options": "DENY",
        },
      });
    if (file === "api/v1/me")
      return route.fulfill({
        json: { user: signedIn ? profile : null, access: signedIn ? "full" : "demo", loginEnabled: true },
      });
    if (file === "api/v1/projects") return route.fulfill({ json: { projects: [] } });
    if (file.startsWith("feedback/")) {
      calls.push(file);
      assert.equal(url.search, "");
      assert.equal(request.headers().referer, undefined);
      if (file === "feedback/releases")
        return route.fulfill({
          json: {
            product: "landform",
            channel: "production",
            build: feedbackBuild,
            releases: [release],
            name: "Untrusted",
            submit: true,
            receipts: ["rpt_" + "a".repeat(32)],
          },
        });
      if (file === "feedback/session")
        return route.fulfill({ json: { enabled, session: grant, build: feedbackBuild } });
      if (file === "feedback/report") {
        assert.equal(request.method(), "POST");
        assert.equal(request.headers()["x-feedback-action"], "submit");
        assert.equal(request.headers()["x-feedback-session"], grant);
        const form = await new Response(request.postDataBuffer(), { headers: request.headers() }).formData();
        const manifest = JSON.parse(await form.get("manifest").text());
        posts.push({ form, manifest });
        if (expired) return route.fulfill({ status: 403, json: {} });
        if (posts.length === 1) return route.fulfill({ status: 503, json: {} });
        return route.fulfill({ json: { report_id: manifest.reportId, status: "duplicate" } });
      }
    }
    if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file))
      return route.fulfill({ path: join(root, file) });
    problems.push(file);
    return route.abort();
  });
  await page.goto(origin);
  await page.locator("#project-workspace").waitFor();
  assert.deepEqual(calls, []);
  const frame = page.frameLocator(".swip-feedback iframe");
  const launch = page.locator("#atlas-info [data-feedback]");
  const capture = async (stage) => {
    if (process.env.LANDFORM_FEEDBACK_SHOTS)
      await page.screenshot({
        path: join(process.env.LANDFORM_FEEDBACK_SHOTS, "planner-" + width + "-" + stage + ".png"),
      });
  };
  return {
    page,
    frame,
    calls,
    posts,
    launch,
    capture,
    expire: () => {
      expired = true;
    },
  };
}

test("Info offers guests private preview, general history and a scoped unread notice", async (t) => {
  const { page, frame, launch, calls, capture } = await planner(t, { width: 375 });
  await page.locator("#atlas-info-tab").click();
  await launch.getByText("New").waitFor();
  await capture("info");
  await launch.click();
  await frame.getByText("Preview only").waitFor();
  assert.equal(await frame.locator("#brand").innerText(), "Landform Planner");
  await capture("preview");
  await frame.locator("#updatesTab").click();
  await frame.locator("article strong").waitFor();
  await capture("updates");
  await page.keyboard.press("Escape");
  await page.locator(".swip-feedback").waitFor({ state: "detached" });
  assert.ok(await launch.evaluate((button) => button === document.activeElement));
  assert.ok(await launch.getByText("New").isHidden());
  await launch.click();
  await frame.locator("#area").selectOption("map");
  await frame.locator("#symptom").selectOption("wrong_result");
  await frame.locator("#description").fill("Synthetic preview");
  await frame.locator("#review").click();
  assert.ok(await frame.locator("#send").isHidden());
  assert.ok(await frame.locator("#unread").isHidden());
  assert.deepEqual(calls, Array(3).fill("feedback/releases"));
});

test("people see the specific action and a human review option before sending", async (t) => {
  const { page, frame, launch, posts } = await planner(t, { width: 375, signedIn: true });
  await page.locator("#atlas-info-tab").click();
  await launch.click();
  const area = frame.locator("#area");
  const symptom = frame.locator("#symptom");
  const hint = await frame.locator("#privacy").innerText();
  assert.match(hint, /choices alone can start a preset task/);
  assert.match(hint, /Other and Add a tool go to human review/);
  assert.match(hint, /authorized reviewer.*PNG for 7 days/);
  assert.equal(await area.inputValue(), "");
  assert.equal(await symptom.inputValue(), "");
  assert.deepEqual(await area.locator("option").allTextContents(), [
    "Choose…", "Other", "Fit area", "3D to Map", "Toggle layer", "Cancel flag", "Guest panel",
  ]);
  await area.selectOption("map");
  await symptom.selectOption("other");
  await frame.getByText("Request a change").click();
  assert.equal(await symptom.inputValue(), "");
  await symptom.selectOption("improve_clarity");
  await frame.locator("#description").fill("Synthetic example");
  await frame.locator("#review").click();
  const selection = frame.locator("#classification");
  assert.equal(await selection.innerText(), "Fit area · Clearer active state");
  await frame.locator("#edit").click();
  assert.equal(await area.inputValue(), "map");
  assert.equal(await symptom.inputValue(), "improve_clarity");
  await area.selectOption("other");
  await frame.locator("#review").click();
  assert.equal(await selection.innerText(), "Other · Clearer active state");
  assert.equal(posts.length, 0);
  await frame.locator("#send").click();
  await frame.getByText("Try again").waitFor();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].manifest.context.area, "other");
  assert.equal(posts[0].manifest.context.symptom, "improve_clarity");
});

test("an invited profile reviews only explicit details and retries the same report", async (t) => {
  const { page, frame, launch, calls, posts, capture, expire } = await planner(t, { signedIn: true });
  await page.locator("#atlas-info-tab").click();
  await launch.getByText("New").waitFor();
  await capture("info");
  await launch.click();
  assert.match(await frame.locator("#privacy").innerText(), /authorized reviewer.*PNG for 7 days/);
  await frame.locator("#area").selectOption("3d");
  await frame.locator("#symptom").selectOption("slow_or_stuck");
  await frame.locator("#description").fill("The zoom control stopped responding.");
  await capture("editor");
  await frame.locator("#review").click();
  assert.match(await frame.locator("#classification").innerText(), /3D.*Slow or stuck/);
  await capture("review");
  assert.equal(posts.length, 0);
  await frame.locator("#send").click();
  await frame.getByRole("button", { name: "Try again" }).click();
  await frame.locator("#receipt").getByText(/rpt_/).waitFor();
  assert.equal(posts.length, 2);
  const { form, manifest } = posts[0];
  assert.deepEqual([...form.keys()], ["bundle", "manifest"]);
  assert.deepEqual(manifest, posts[1].manifest);
  assert.deepEqual(manifest.context, {
    appVersion: String(feedbackBuild),
    channel: "production",
    area: "3d",
    symptom: "slow_or_stuck",
  });
  assert.equal(manifest.description, "The zoom control stopped responding.");
  assert.equal(manifest.hasScreenshot, false);
  assert.doesNotMatch(JSON.stringify(manifest), /synthetic|river|transou|planner\.test/i);
  assert.equal(calls.filter((c) => c === "feedback/session").length, 1);
  await frame.locator("#updatesTab").click();
  await frame.locator("article").waitFor();
  await frame.locator("#closeDialog").click();
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  for (const value of [grant, manifest.reportId, manifest.description]) assert.ok(!storage.includes(value));
  await page.locator("#project-workspace").click();
  await page.locator('[data-wp="profile"]').click();
  const profileLaunch = page.locator(".wp-drawer [data-feedback]");
  assert.ok(await profileLaunch.getByText("New").isHidden());
  await profileLaunch.click();
  assert.equal(await frame.locator("#description").inputValue(), "");
  await frame.getByText("Request a change").click();
  await frame.locator("#area").selectOption("edit");
  await frame.locator("#symptom").selectOption("add_tool");
  await frame.locator("#description").fill("Synthetic suggestion");
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 24;
    const paint = canvas.getContext("2d");
    paint.fillStyle = "#123456";
    paint.fillRect(0, 0, 24, 24);
    return canvas.toDataURL().split(",")[1];
  });
  await frame.locator("#image").setInputFiles({
    name: "private.png",
    mimeType: "image/png",
    buffer: Buffer.from(image, "base64"),
  });
  await frame.locator("#picture").waitFor();
  await frame.locator("#review").click();
  expire();
  await frame.locator("#send").click();
  await page.locator(".swip-feedback").waitFor({ state: "detached" });
  assert.equal(posts[2].manifest.type, "feedback");
  assert.equal(posts[2].manifest.hasScreenshot, true);
  assert.equal(posts[2].form.get("screenshot").name, "screenshot.bin");
  assert.equal(posts[2].manifest.context.symptom, "add_tool");
  assert.ok(await profileLaunch.evaluate((button) => button === document.activeElement));
});

test("account changes erase the draft and a disabled session never enables Send", async (t) => {
  const { page, frame, launch, posts } = await planner(t, { signedIn: true, enabled: false });
  await page.locator("#atlas-info-tab").click();
  await launch.click();
  await frame.getByText("Preview only").waitFor();
  await frame.locator("#description").fill("Clear me");
  await page.evaluate(() => new BroadcastChannel("landform-account").postMessage("account-changed"));
  await page.locator(".swip-feedback").waitFor({ state: "detached" });
  await launch.click();
  assert.equal(await frame.locator("#description").inputValue(), "");
  assert.equal(posts.length, 0);
  await frame.locator("#closeDialog").click();
  await page.route("**/assets/vendor-field/feedback-*.txt", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!--CONFIG--><p>Different revision</p>" }),
  );
  await launch.click();
  await page
    .locator("#atlas-info .feedback-status")
    .getByText(/Couldn’t open/)
    .waitFor();
  assert.equal(await page.locator(".swip-feedback").count(), 0);
});

test("each launch refreshes history and rejects stale deployment grants without retry loops", async (t) => {
  const { page, frame, launch } = await planner(t, { signedIn: true });
  await page.locator("#atlas-info-tab").click();
  await launch.getByText("New").waitFor();
  await page.route("**/feedback/releases", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await launch.click();
  await frame.locator("#updatesTab").click();
  await frame
    .locator("#updates")
    .getByText(/unavailable/)
    .waitFor({ timeout: 4000 });
  await frame.locator("#closeDialog").click();
  await launch.click();
  await frame.locator("#updatesTab").click();
  await frame.locator("article strong").waitFor();
  await frame.locator("#closeDialog").click();
  await page.route(
    "**/feedback/session",
    (route) =>
      route.fulfill({
        json: { enabled: true, session: grant, build: feedbackBuild + 1 },
      }),
    { times: 1 },
  );
  await launch.click();
  await page
    .locator("#atlas-info .feedback-status")
    .getByText(/Reload/)
    .waitFor();
  assert.equal(await page.locator(".swip-feedback").count(), 0);
  await launch.click();
  await frame.locator("#area").selectOption("map");
  await frame.locator("#symptom").selectOption("wrong_result");
  await frame.locator("#description").fill("Reviewed note");
  await frame.locator("#review").click();
  await page.route("**/feedback/report", (route) => route.fulfill({ status: 429, json: {} }), { times: 1 });
  await frame.locator("#send").click();
  await page.route("**/feedback/report", (route) => route.fulfill({ status: 400, json: {} }), { times: 1 });
  await frame.getByRole("button", { name: "Try again" }).click();
  await frame
    .locator("#failure")
    .getByText(/Reload/)
    .waitFor();
  assert.ok(await frame.locator("#send").isHidden());
  assert.equal(await frame.locator("#preview").innerText(), "Reviewed note");
});
