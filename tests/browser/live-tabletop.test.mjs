import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { worker, planner } from "../fixtures/room-browser.mjs";

test(
  "Transou tabletop • independent connections, motion, follow, handoff and disconnection",
  { timeout: 100000 },
  async (t) => {
    const mf = await worker(t, true);
    const browser = await chromium.launch({
      args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
    });
    t.after(() => browser.close());
    const frames = [],
      received = [];
    const first = await planner(browser, mf, "alice", {
      live: true,
      onFrame: (dir, f) => dir === "out" && frames.push(f),
    });
    await first.click("create");
    await first.fill("name", "Creek crossing");
    await first.submit();
    await first.wait(/Project saved/);
    const second = await planner(browser, mf, "alice", {
      live: true,
      viewport: { width: 360, height: 810 },
      onFrame: (dir, f) => dir === "in" && received.push(f),
    });
    await second.click("open");
    await second.confirm();
    await second.panel.locator("[data-wp=join]").waitFor();
    assert.deepEqual(received, []);
    for (const user of [first, second]) {
      await user.click("join");
      await user.confirm();
      await user.panel.locator("[data-wp=tabletop]").click();
      await user.page.locator(".site-model [data-live=present]").waitFor();
    }
    const control = (user, k) => user.page.locator(".site-model [data-live=" + k + "]");
    await control(first, "present").click();
    await control(second, "follow").click();
    await control(second, "explore").waitFor();
    const s = first.page.locator(".sm-stage canvas").first();
    const box = await s.boundingBox();
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2;
    await first.page.mouse.move(x, y);
    await first.page.mouse.down();
    await first.page.mouse.move(x + 130, y - 20, { steps: 12 });
    await first.page.mouse.up();
    await second.page.waitForTimeout(350);
    const views = received.filter((f) => f.view);
    assert.ok(views.length >= 2);
    assert.notEqual(views.at(-1).view.yaw, views[0].view.yaw);
    const roster = received.find((f) => f.peers?.length === 2);
    assert.equal(roster.peers[0].user, roster.peers[1].user);
    assert.notEqual(roster.peers[0].id, roster.peers[1].id);
    await control(first, "stop").click();
    await control(second, "present").click();
    await control(first, "follow").click();
    await control(first, "explore").waitFor();
    await second.page.close();
    await control(first, "present").waitFor();
    assert.ok(frames.every((f) => !("token" in f) && !("media" in f)));
  },
);

test(
  "An interrupted sketch stays local and a changed profile must join for itself",
  { timeout: 105000 },
  async (t) => {
    const service = await worker(t, true);
    const browser = await chromium.launch({
      args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
    });
    t.after(() => browser.close());
    const frames = [],
      visits = [];
    const a = await planner(browser, service, "alice", {
      live: true,
      onFrame: (dir, f) => {
        if (dir === "out") frames.push(f);
        if (dir === "in" && f.self && !visits.includes(f.self)) visits.push(f.self);
      },
    });
    const p = a.page;
    await a.click("create");
    await a.fill("name", "Creek review");
    await a.submit();
    await a.wait(/Project saved/);
    const b = await planner(browser, service, "fern", { live: true, startAt: "/#workspace" });
    await a.click("share");
    await a.fill("handle", "fern");
    await a.submit();
    await a.wait(/now has/);
    await b.click("close");
    await b.page.click("#project-workspace");
    await b.click("open");
    await b.confirm();
    await b.click("join");
    await b.confirm();
    await b.panel.locator("[data-wp=tabletop]").waitFor();
    await a.click("home");
    await a.click("join");
    await a.confirm();
    await a.panel.locator("[data-wp=tabletop]").waitFor();
    await a.fill("label", "Draft");
    await a.panel.locator("input[name=preview]").check();
    await a.panel.locator("[value=line]").click();
    const map = p.locator("#map"),
      box = await map.boundingBox();
    const vertex = (u, v) => map.click({ position: { x: u * box.width, y: v * box.height } });
    await vertex(0.49, 0.51);
    await vertex(0.465, 0.47);
    const until = async (test) => {
      const end = Date.now() + 9000;
      while (!test() && Date.now() < end) await p.waitForTimeout(80);
      assert.ok(test(), "Expected live event");
    };
    await until(() => frames.some((f) => f.sketch?.length === 2));
    // A backgrounded tab disconnects, but retains the unfinished drawing.
    const hide = (hidden) =>
      p.evaluate((hidden) => {
        Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
    await hide(true);
    await hide(false);
    await until(() => visits.length === 2);
    const after = frames.length;
    await vertex(0.45, 0.435);
    await p.waitForTimeout(360);
    assert.ok(!frames.slice(after).some((f) => f.sketch));
    await p.click("#field-draw-bar [data-cancel]");
    await a.panel.locator("[data-wp=tabletop]").waitFor();
    assert.equal(await a.panel.locator("[name=preview]").isChecked(), false);
    assert.match(await a.panel.locator("[data-room-people]").innerText(), /fern/i);
    const roomUrl = (url) => url.pathname.endsWith("/room");
    await p.route(roomUrl, (route) => route.abort());
    await hide(true);
    await hide(false);
    await a.panel.getByText(/Connection interrupted/).waitFor();
    assert.doesNotMatch(await a.panel.locator("[data-room-people]").innerText(), /fern|Locate/i);
    assert.equal(await p.locator(".wp-faces > *").count(), 0);
    await hide(true);
    await p.unroute(roomUrl);
    await p.context().addCookies(await b.page.context().cookies());
    await p.route("**/me", (route) => route.abort());
    const denied = p.waitForResponse(
      (response) => roomUrl(new URL(response.url())) && response.status() === 401,
    );
    const n = visits.length;
    await hide(false);
    await denied;
    await p.waitForTimeout(250);
    assert.equal(visits.length, n);
  },
);
