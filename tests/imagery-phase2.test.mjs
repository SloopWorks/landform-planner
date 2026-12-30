import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { loadGlobalImagery } from "../global-terrain.mjs";
import { satellite } from "./fixtures/imagery-search.mjs";

const fixture = JSON.parse(
  await readFile(new URL("./fixtures/imagery-choice.json", import.meta.url)),
);
const inside = Uint8Array.from(fixture.inside, Number);
const observations = fixture.observations.map(({ mask, ...row }, i) => ({
  ...row,
  product: "aerial",
  credit: "Fixture",
  rgba: Uint8ClampedArray.from(
    [...mask].flatMap((value) => [20 + i, 70, 95, Number(value) * 255]),
  ),
}));

async function select(items, preference) {
  const { chooseImagery } = await import("../landscape/imagery-choice.ts");
  const result = chooseImagery(items, inside, preference);
  const names = Array.from(result.source, (index) => items[index]?.id ?? null);
  return { ...result, names: names.filter((_, i) => inside[i]) };
}

test("adjacent coverage wins by real detail, the newer image wins on time and padding cannot vote", async () => {
  for (const items of [observations, [...observations].reverse()]) {
    const detail = await select(items, { priority: "detail" });
    assert.deepEqual(
      detail.names,
      [...Array(2)].flatMap(() => [
        "county-west",
        "county-west",
        "county-east",
        "county-east",
      ]),
    );
    const recent = await select(items, { priority: "recent" });
    assert.deepEqual(recent.names, Array(8).fill("national"));
  }
});

test("one failed half cannot erase valid ground or fill an exact day from a different date", async () => {
  const items = observations.filter((row) => row.id !== "county-east");
  assert.deepEqual(
    (await select(items, { priority: "detail" })).names,
    [...Array(2)].flatMap(() => [
      "county-west",
      "county-west",
      "national",
      "national",
    ]),
  );
  assert.deepEqual(
    (await select(items, { priority: "detail", date: "2023-06-12" })).names,
    [...Array(2)].flatMap(() => ["county-west", "county-west", null, null]),
  );
});

test("the displaced fine source is excluded and RGB alone cannot supply an analytical observation", async () => {
  assert.deepEqual(
    (await select(observations, { priority: "analysis" })).names,
    Array(8).fill(null),
  );
  assert.deepEqual(
    (await select([observations[3]], { priority: "detail" })).names,
    Array(8).fill(null),
  );
});

test("a fifth clear observation fills the local crop and the first date keeps its original holes", async (t) => {
  const { frame, stats } = satellite(t, "later");
  const image = await loadGlobalImagery({ frame });
  assert.equal(image.coverage, 1);
  assert.equal(image.inspection.preview("2024-06-01").coverage, 0.25);
  assert.equal(image.inspection.preview("2024-06-05").coverage, 1);
  assert.match(image.inspection.sample(0.75, 0.75), /2024-06-05/);
  assert.ok(stats.requests <= 32);
});

test("the search can improve the observation date after the first fully covered scene", async (t) => {
  const { frame } = satellite(t, "complete");
  const image = await loadGlobalImagery({ frame });
  assert.ok(image.inspection.dates.length > 1);
  assert.ok(image.inspection.dates.includes("2024-06-06"));
});

test("a displaced colour footprint cannot borrow another grid's quality flags", async (t) => {
  const { frame } = satellite(t, "shift");
  await assert.rejects(loadGlobalImagery({ frame }), { code: "raster-grid" });
});

test("sparse international coverage stays empty under budget", async (t) => {
  const { frame, stats } = satellite(t, "sparse");
  const image = await loadGlobalImagery({ frame });
  assert.equal(image, null);
  assert.ok(stats.requests <= 32);
});
