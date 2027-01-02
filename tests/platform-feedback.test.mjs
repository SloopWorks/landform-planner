import test from "node:test";
import assert from "node:assert/strict";
import { credential } from "../worker/platform/sessions.ts";
import { feedbackBuild } from "../shared/feedback-build.ts";
import worker from "../worker/index.mjs";

const origin = "https://landform-planner-explorer.patjackson52.workers.dev";
const cookie = "__Host-lf=" + "w".repeat(43);
const keys = Object.fromEntries(
  ["ingest", "list", "review", "reviewAccess", "bridgeAccess"].map((k, i) => [
    k,
    String(i + 1).repeat(64),
  ]),
);
function site() {
  const calls = [];
  let invited = true;
  const env = {
    LANDFORM_INVITES: JSON.stringify([{ subject: "8", emails: [] }]),
    EMAIL_SECRET: "example",
    SWIP_FEEDBACK_KEYS: JSON.stringify(keys),
    FEEDBACK_RATE: { limit: async () => ({ success: true }) },
    SWIP_FEEDBACK: {
      fetch: async (request) => {
        calls.push(request);
        return Response.json({
          status: "accepted",
          report_id: "rpt_" + "c".repeat(32),
        });
      },
    },
    DB: {
      prepare: () => ({
        bind: (digest, kind) => ({
          first: async () =>
            invited &&
            kind === "web" &&
            digest === (await credential(env, "w".repeat(43)))
              ? { digest, kind, id: "example-person", github_id: "8" }
              : null,
        }),
      }),
    },
  };
  const call = (path, init = {}) =>
    worker.fetch(new Request(origin + "/feedback/" + path, init), env, {});
  return {
    call,
    calls,
    env,
    revoke: () => {
      invited = false;
    },
  };
}
test("general release history reflects the installed web build without an account", async () => {
  const { call } = site();
  const feed = await (await call("releases")).json();
  assert.equal(feed.product, "landform");
  assert.equal(feed.channel, "production");
  assert.equal(feed.build, feedbackBuild);
  assert.equal(feed.releases[0].build, feedbackBuild);
  assert.ok(feed.releases[0].notes);
  const builds = feed.releases.map(entry => entry.build);
  assert.ok(builds.includes(2026123001));
  assert.ok(builds.includes(2026122902));
  assert.ok(builds[0] > 2026122902);
  assert.deepEqual(builds, [...new Set(builds)].sort((a, b) => b - a));
});
test("only invited web sessions get a grant and a rotation clears the old grant", async () => {
  const { call, env, calls, revoke } = site();
  for (const headers of [{}, { cookie: "__Host-lf=" + "x".repeat(43) }]) {
    assert.deepEqual(await (await call("session", { headers })).json(), {
      enabled: false,
    });
  }
  const grant = async () =>
    (await call("session", { headers: { cookie } })).json();
  const current = await grant();
  assert.equal(current.enabled, true);
  assert.equal(current.build, feedbackBuild);
  assert.match(current.session, /^[\w-]{43}$/);
  assert.notEqual(current.session, await credential(env, "w".repeat(43)));
  assert.equal(
    (
      await call("session", {
        headers: { cookie, Authorization: "Bearer " + "w".repeat(43) },
      })
    ).status,
    403,
  );
  const id = "rpt_" + "c".repeat(32);
  const post = () => {
    const body = new FormData();
    body.append("bundle", JSON.stringify({ report_id: id }));
    body.append(
      "manifest",
      new Blob([
        JSON.stringify({
          reportId: id,
          context: { appVersion: String(feedbackBuild), channel: "production" },
        }),
      ]),
      "manifest.json",
    );
    return call("report", {
      method: "POST",
      body,
      headers: {
        cookie,
        Origin: origin,
        "X-Feedback-Action": "submit",
        "X-Feedback-Session": current.session,
      },
    });
  };
  assert.deepEqual(await (await post()).json(), {
    status: "accepted",
    report_id: id,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.has("cookie"), false);
  env.EMAIL_SECRET = "rotated";
  assert.notEqual((await grant()).session, current.session);
  assert.equal((await post()).status, 403);
  revoke();
  assert.deepEqual(await grant(), { enabled: false });
  assert.equal(calls.length, 1);
});
