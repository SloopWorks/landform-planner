// Shipyard measures this gate on the runner, before the general browser suite.
// A file with no tests gets a synthetic file pass from Node. Count only named
// tests from a source location and reject skipped and unfinished cases.
import { run } from "node:test";
import { readdir } from "node:fs/promises";
import { relative, resolve } from "node:path";

const root = resolve("tests/browser");
const files = (await readdir(root)).filter((name) => /^feedback-[a-z0-9-]+\.test\.mjs$/.test(name)).sort();
for (const name of files) {
  const file = resolve(root, name);
  let count = 0;
  let failed = false;
  for await (const { type, data } of run({ files: [file], concurrency: 1 })) {
    if (type === "test:fail" || data.skip || data.todo) failed = true;
    if (type === "test:pass" && data.name !== file && data.name !== relative(process.cwd(), file) && data.file === file && data.details.type === "test") {
      count++;
    }
  }
  console.log(name, count, "executed");
  if (!count || failed) {
    console.error("A focused browser test is missing, failed or incomplete.");
    process.exitCode = 1;
  }
}
