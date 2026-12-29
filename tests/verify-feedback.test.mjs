import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const script = fileURLToPath(new URL("../scripts/verify-feedback.mjs", import.meta.url));
test("the feedback gate requires a real passing case in each focused browser file", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "feedback-verify-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, "tests/browser"), { recursive: true });
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const check = (status) => {
    const result = spawnSync(process.execPath, [script], { cwd, env, encoding: "utf8" });
    assert.equal(result.status, status, result.stdout + result.stderr);
  };
  check(0);
  const add = (name, code) => writeFile(join(cwd, "tests/browser/feedback-" + name + ".test.mjs"), code);
  await add("map", 'import test from "node:test";test("map", async () => {});');
  check(0);
  for (const body of ['// no test', 'test.skip("pending", () => {})', 'test.todo("pending")',
    'test("bad", () => { throw Error("failure"); })', 'test("skip", t => t.skip())']) {
    await add("edit", 'import test from "node:test";\n' + body);
    check(1);
  }
});
