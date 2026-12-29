import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";
import { feedbackBuild } from "../shared/feedback-build.ts";
import { issueWebSession } from "../worker/platform/sessions.ts";

// The fixed origin is checked by the bundled Worker. Only Miniflare receives
// these synthetic requests. An unexpected outbound request fails the test.
const origin = "https://landform-planner-explorer.patjackson52.workers.dev";
const keys = Object.fromEntries(
  ["ingest", "list", "review", "reviewAccess", "bridgeAccess"].map((key, i) => [
    key,
    String(i + 1).repeat(64),
  ]),
);
const id = "rpt_" + "c".repeat(32);
const context = {
  appVersion: String(feedbackBuild),
  channel: "production",
  area: "map",
  symptom: "wrong_result",
};
const description = "Synthetic note";

test("workerd routes invited reports, bridge lists and private reviews without following redirects", async (t) => {
  const entry = await build({
    entryPoints: ["worker/index.mjs"],
    external: ["node:crypto"],
    bundle: true,
    format: "esm",
    write: false,
  });
  const bindings = {
    LANDFORM_INVITES: JSON.stringify([{ subject: "8", emails: [] }]),
    EMAIL_SECRET: "fixture",
    SWIP_FEEDBACK_KEYS: JSON.stringify(keys),
  };
  const calls = [];
  let redirect = false;
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      script: entry.outputFiles[0].text,
      modules: true,
      compatibilityDate: "2026-12-11",
      compatibilityFlags: ["nodejs_compat"],
      bindings,
      d1Databases: ["DB"],
      durableObjects: { LIVE: { className: "LiveTabletop", useSQLite: true } },
      ratelimits: { FEEDBACK_RATE: { namespace_id: "1", simple: { limit: 3, period: 60 } } },
      outboundService: () => assert.fail("Unexpected outbound request"),
      serviceBindings: {
        SWIP_FEEDBACK: async (request) => {
          const { method, headers, url } = request;
          calls.push([method, url, headers.get("Authorization"), headers.get("X-SWIP-Bridge-Version")]);
          assert.equal(headers.has("Cookie"), false);
          assert.equal(headers.has("X-Feedback-Session"), false);
          if (redirect) return Response.redirect("https://elsewhere.invalid/", 307);
          if (method === "POST") return Response.json({ status: "accepted", report_id: id });
          if (url.endsWith("?limit=100")) return Response.json({ entries: [], next_cursor: null });
          return Response.json({
            entry: {
              report_id: id,
              tenant_id: "sloopworks",
              product_id: "landform",
              environment_id: "production",
              type: "bug",
              trigger: "feedback_ui",
              received_at: new Date().toISOString(),
              parts: [],
            },
            manifest_excerpt: { description, context },
          });
        },
      },
    }),
  );
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database("DB");
  for (const file of (await readdir("migrations")).filter((name) => name.endsWith(".sql")).sort()) {
    const sql = unstable_splitSqlQuery(await readFile("migrations/" + file, "utf8"));
    await DB.batch(sql.map((statement) => DB.prepare(statement)));
  }
  const cookie = (await issueWebSession({ ...bindings, DB }, "8")).split(";")[0];
  const call = (path, init) => mf.dispatchFetch(origin + "/feedback/" + path, init);
  const grant = await (await call("session", { headers: { cookie } })).json();
  assert.equal(grant.enabled, true);
  assert.equal(grant.build, feedbackBuild);

  const form = new FormData();
  form.append("bundle", JSON.stringify({ report_id: id }));
  form.append(
    "manifest",
    new Blob([JSON.stringify({ reportId: id, description, context })], { type: "application/json" }),
    "manifest.json",
  );
  // Serialize once with Node's multipart encoder before crossing into Miniflare.
  const encoded = new Request(origin, { method: "POST", body: form });
  const body = new Uint8Array(await encoded.arrayBuffer());
  const list = () =>
    call("swip/v1/bugreports?limit=100", {
      headers: { Authorization: "Bearer " + keys.bridgeAccess, "X-SWIP-Bridge-Version": "2" },
    });
  const submit = () =>
    call("report", {
      method: "POST",
      body,
      headers: {
        cookie,
        Origin: origin,
        "Content-Type": encoded.headers.get("Content-Type"),
        "X-Feedback-Action": "submit",
        "X-Feedback-Session": grant.session,
      },
    });
  const review = () =>
    call("review", {
      method: "POST",
      headers: { Authorization: "Bearer " + keys.reviewAccess, "Content-Type": "application/json" },
      body: JSON.stringify({ reportId: id, part: "context" }),
    });
  const page = await list();
  assert.equal(page.status, 200);
  assert.deepEqual(await page.json(), { entries: [], next_cursor: null });
  assert.deepEqual(await (await submit()).json(), { status: "accepted", report_id: id });
  assert.equal((await (await review()).json()).description, description);

  redirect = true;
  for (const action of [list, submit, review]) {
    const response = await action();
    assert.equal(response.status, 502);
    assert.equal(response.headers.has("Location"), false);
    assert.deepEqual(await response.json(), {});
  }
  const path = "https://swip.internal/v1/bugreports";
  const expected = [
    ["GET", path + "?limit=100", "Bearer " + keys.list, "2"],
    ["POST", path, "Bearer " + keys.ingest, null],
    ["GET", path + "/" + id, "Bearer " + keys.review, null],
  ];
  assert.deepEqual(calls, [...expected, ...expected]);
});
