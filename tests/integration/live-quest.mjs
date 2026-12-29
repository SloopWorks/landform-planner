import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { worker, planner } from "../fixtures/room-browser.mjs";
import { headset } from "../fixtures/room-headset.mjs";

// Real clients on the published example, synthetic account, fake clock on the JVM.
// Miniflare terminates the WebSocket. The private pipe substitutes for Android's TLS client.
test(
  "Quest and desktop on one account can hand off the same live tabletop",
  { timeout: 90000 },
  async (t) => {
    const service = await worker(t, true);
    const browser = await chromium.launch({
      args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
    });
    t.after(() => browser.close());
    const received = [];
    let webSent, webReceived;
    const toNative = [],
      toBrowser = [],
      outbound = [],
      inbound = [];
    const user = await planner(browser, service, "alice", {
      live: true,
      onFrame: (dir, f) => {
        if (dir === "out" && f.view) webSent ??= performance.now();
        if (f.point) (dir === "out" ? outbound : inbound).push({ at: performance.now(), point: f.point });
        if (dir === "in") {
          received.push(f);
          if (f.view) webReceived ??= performance.now();
        }
      },
    });
    const quest = headset(t, service, true);
    await user.click("create");
    await user.fill("name", "Crossing review");
    await user.submit();
    await user.wait(/Project saved/);
    const pair = await quest({ op: "pair" });
    await user.click("profile");
    await user.click("pair");
    await user.fill("code", pair.pairCode);
    await user.submit();
    await user.wait(/Headset approved/);
    const { projects } = await quest({ advance: 6000 });
    await quest({ op: "open", id: projects[0].id });
    const joined = await quest.receive((s) => s.live);
    assert.equal(joined.role, "owner");
    assert.ok(joined.aerialBytes > 1000);
    await user.click("home");
    await user.click("join");
    await user.confirm();
    await user.click("tabletop");
    const control = (id) => user.page.locator(".site-model [data-live=" + id + "]");
    await control("present").click();
    const seen = await quest.receive((s) => s.live?.view);
    const toJvm = performance.now() - webSent;
    assert.equal(seen.people[0].name, "You · Web");
    assert.notEqual(seen.live.self, seen.live.presenter);
    assert.ok(Number.isFinite(seen.live.view.x));
    // Exercise real terrain picks. Compare delivery after a pointer change
    // with the 4 s room read and 12 s heartbeat intervals, not an RTT claim.
    const point = user.page.getByRole("button", { name: "Point", exact: true });
    const canvas = user.page.locator(".sm-stage canvas").first();
    await point.click();
    let prior;
    for (let i = 0; i < 8; i++) {
      const start = performance.now();
      await canvas.press("ArrowRight");
      await canvas.press("Enter");
      const s = await quest.receive((s) => s.people?.[0]?.point && s.people[0].point[0] !== prior);
      prior = s.people[0].point[0];
      const sent = outbound.findLast((f) => Math.abs(f.point[0] - prior) < 0.01);
      assert.ok(sent);
      toNative.push({ total: performance.now() - start, relay: performance.now() - sent.at });
    }
    await point.click();
    await quest.receive((s) => s.people?.[0] && !s.people[0].point);
    await control("stop").click();
    await quest.receive((s) => s.live && !s.live.presenter);
    const self = seen.live.self;
    await quest({ op: "live", type: "present", self });
    const { live } = await quest.receive((s) => s.live?.presenter === self);
    await control("follow").click();
    await control("explore").waitFor();
    const view = {
      x: 2000,
      y: 1200,
      zoom: 2,
      relief: 1.5,
      yaw: 90,
      hidden: [""],
    };
    const mark = [2000, 1200, 880];
    const nativeSent = performance.now();
    await quest({
      op: "live",
      type: "motion",
      self,
      epoch: live.epoch,
      view,
      sketch: [mark, [2030, 1260, 885]],
    });
    await user.page
      .locator(".sm-peers text")
      .filter({ hasText: /Preview/ })
      .waitFor();
    const motion = received.find((f) => f.id === self && f.view);
    assert.deepEqual(motion.view, view);
    assert.deepEqual(motion.sketch[0], mark);
    const toWeb = webReceived - nativeSent;
    assert.ok(Number.isFinite(toJvm) && Number.isFinite(toWeb));
    t.diagnostic(
      "First view via Miniflare and test pipes (host only, no TLS or rendering) " +
        Math.round(toJvm) +
        " ms web to JVM, " +
        Math.round(toWeb) +
        " ms JVM to web",
    );
    await quest({ advance: 100 });
    await quest({
      op: "live",
      type: "motion",
      self,
      epoch: live.epoch,
      sketch: null,
    });
    await quest({ op: "cursor", self, point: mark });
    await quest({ advance: 100 });
    // The previous "Preview · You · Quest" label can persist until the clear
    // and cursor frames arrive. Only the actual point has the unprefixed label.
    await user.page.locator(".sm-peers text").filter({ hasText: /^You · Quest$/ }).waitFor();
    await user.page
      .locator(".sm-peers text")
      .filter({ hasText: /Preview/ })
      .waitFor({ state: "detached" });
    assert.ok(received.some((f) => f.id === self && f.point?.[0] === mark[0]));
    for (let i = 1; i <= 8; i++) {
      const x = mark[0] + i;
      await new Promise((resolve) => setTimeout(resolve, 65));
      const start = performance.now();
      await quest({ op: "cursor", self, point: [x, mark[1], mark[2]] });
      await quest({ advance: 100 });
      while (inbound.at(-1)?.point[0] !== x && performance.now() - start < 4000)
        await new Promise((resolve) => setTimeout(resolve, 8));
      assert.equal(inbound.at(-1)?.point[0], x);
      toBrowser.push(inbound.at(-1).at - start);
    }
    const timings = (ms) => {
      const sorted = [...ms].sort((a, b) => a - b);
      assert.ok(sorted.every((n) => n >= 0 && n < 4000));
      return Math.round((sorted[3] + sorted[4]) / 2) + "/" + Math.round(sorted[7]) + " ms";
    };
    t.diagnostic(
      "8 pointer updates each way, host median/max. Web input to JVM " +
        timings(toNative.map((f) => f.total)) +
        ", from socket send " +
        timings(toNative.map((f) => f.relay)) +
        ", JVM command to browser route " +
        timings(toBrowser) +
        ". Periodic room read interval 4000 ms, heartbeat 12000 ms. Excludes headset rendering.",
    );
    await quest({ op: "live", type: "stop", self, epoch: live.epoch });
    await control("present").waitFor();
    const left = await quest({ op: "demo" });
    assert.equal(left.role, "demo");
    assert.equal(left.live, undefined);
    assert.equal(left.people.length, 0);
  },
);
