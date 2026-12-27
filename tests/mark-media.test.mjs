import test from "node:test";
import assert from "node:assert/strict";
import { MEDIA_MAX_FILE, matchesMedia } from "../shared/mark-media.ts";
import { annotationSchema, projectDraftSchema } from "../shared/schema.ts";
import { prepareFile } from "../landscape/mark-attachments.ts";

const samples = {
  "image/jpeg": "\xff\xd8\xff\xe0",
  "image/png": "\x89PNG\r\n\x1a\n\0\0\0\rIHDR",
  "image/webp": "RIFF\0\0\0\0WEBPVP8X",
  "video/mp4": "\0\0\0\x18ftypisom",
  "video/webm": "\x1a\x45\xdf\xa3\x42\x82\x84webm",
};

test("mark files use bounded binary headers, not filenames, SVG or MIME claims", async () => {
  for (const [mime, signature] of Object.entries(samples)) {
    const bytes = Buffer.from(signature, "latin1");
    assert.ok(matchesMedia(mime, bytes));
    const { item, blob } = await prepareFile(new File([bytes], "private.name", { type: mime }));
    assert.equal(item.mime, mime);
    assert.equal(item.bytes, bytes.length);
    assert.equal(blob.type, mime);
    assert.ok(!JSON.stringify(item).includes("private.name"));
    const wrong = mime === "video/mp4" ? "image/jpeg" : "video/mp4";
    assert.ok(!matchesMedia(wrong, bytes));
    await assert.rejects(prepareFile(new Blob([bytes], { type: wrong })));
  }
  for (const type of ["image/svg+xml", "image/png", "text/html", ""])
    await assert.rejects(prepareFile(new Blob(["<svg></svg>"], { type })));
  await assert.rejects(prepareFile(new Blob()));
  await assert.rejects(prepareFile({ size: MEDIA_MAX_FILE + 1 }), /24 MiB/);
});

test("the v1 mark protocol keeps owned files separate from links, restricts reuse and bounds first saves", () => {
  const image = { fileId: crypto.randomUUID(), kind: "image", mime: "image/webp", bytes: 128 };
  const clip = { fileId: crypto.randomUUID(), kind: "video", mime: "video/mp4", bytes: MEDIA_MAX_FILE };
  const link = { kind: "link", url: "https://example.org/guide" };
  const mark = {
    id: crypto.randomUUID(),
    label: "Trail",
    color: "#112233",
    points: [[1, 2, 3]],
    media: [image, clip, link],
  };
  const accepts = (media) => annotationSchema.safeParse({ ...mark, revision: 1, media }).success;
  assert.ok(accepts(mark.media));
  assert.ok(accepts([link]));
  for (const bad of [
    { kind: "video" },
    { mime: "image/svg+xml" },
    { bytes: 0 },
    { bytes: MEDIA_MAX_FILE + 1 },
    { bytes: 1.4 },
    { url: link.url },
    { fileId: "not-an-id" },
    { fileId: "ABCDEF00-0000-4000-8000-123456789abc" },
    { name: "should stay local" },
  ])
    assert.equal(accepts([{ ...image, ...bad }]), false);
  assert.ok(!accepts([image, image]));
  assert.ok(!accepts([...mark.media, link]));
  const drafts = (annotations) => projectDraftSchema.safeParse({ layers: [], annotations }).success;
  assert.ok(drafts([mark]));
  assert.ok(!drafts([mark, { ...mark, id: crypto.randomUUID() }]));
  const group = Array.from({ length: 5 }, () => ({
    ...mark,
    id: crypto.randomUUID(),
    media: [{ ...clip, fileId: crypto.randomUUID() }],
  }));
  assert.ok(drafts(group.slice(0, 4)));
  assert.ok(!drafts(group));
});
