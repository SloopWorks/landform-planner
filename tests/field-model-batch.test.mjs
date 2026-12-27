import assert from "node:assert/strict";
import test from "node:test";
import { unzipSync } from "fflate";
import { canModel, createModelBatch, modelArchive } from "../landscape/field-model-batch.ts";

const jpeg = () => new File([Uint8Array.of(255, 216, 255, 1)], "private-name.jpg", { type: "image/jpeg" });
test("the model queue is explicit, scoped to the tab and independent of the three-mark attachment limit", () => {
  const batch = createModelBatch();
  const one = jpeg();
  assert.equal(batch.size(), 0);
  batch.add(one);
  batch.add(one);
  assert.equal(batch.size(), 1);
  batch.remove(one);
  assert.equal(batch.has(one), false);
  for (let i = 0; i < 48; i++) batch.add(jpeg());
  assert.throws(() => batch.add(one), /48 photos/);
  assert.equal(batch.size(), 48);
  batch.clear();
  assert.equal(batch.size(), 0);
  for (const file of [new Blob([], { type: "image/jpeg" }), new Blob(["webm"], { type: "video/webm" })]) {
    assert.equal(canModel(file), false);
    assert.throws(() => batch.add(file), /JPEG/);
  }
  for (let i = 0; i < 4; i++) batch.add({ type: "image/jpeg", size: 24 * 1024 * 1024 });
  assert.throws(() => batch.add(one), /96 MiB/);
  assert.equal(batch.size(), 4);
});

test("batch ZIP stores numbered JPEGs only, with a version marker and no added observation data", async () => {
  const files = [jpeg(), jpeg()];
  const controller = new AbortController();
  const zip = await modelArchive(files, controller.signal);
  const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  assert.deepEqual(Object.keys(entries), ["landform-field-v1.txt", "views/001.jpg", "views/002.jpg"]);
  assert.equal(new TextDecoder().decode(entries["landform-field-v1.txt"]), "Landform field photos 1\n");
  assert.deepEqual(entries["views/001.jpg"], new Uint8Array(await files[0].arrayBuffer()));
  await assert.rejects(
    modelArchive([new Blob(["not a jpeg"], { type: "image/jpeg" })], controller.signal),
    /Remove photo 1/,
  );
  const canceled = modelArchive(files, controller.signal);
  controller.abort();
  await assert.rejects(canceled, { name: "AbortError" });
});
