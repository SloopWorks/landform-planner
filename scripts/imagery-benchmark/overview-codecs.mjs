// Node 24 and local Playwright Chromium. Only the published JPEG enters the page.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const asset = "assets/transou-aerial.jpg";
const file = await readFile(new URL("../../" + asset, import.meta.url));
const sha256 = createHash("sha256").update(file).digest("hex");
assert.equal(sha256, "1f0c4795c1c7da4d6a36df0de3799aa902a72dc1dd7e989c1ce1f6d61ff2b190");
const rasterLimit = 8 * 1024 ** 2, discoveryBudget = 40 * 1024 ** 2;

async function compare(base64) {
  const source = await createImageBitmap(new Blob([Uint8Array.fromBase64(base64)], { type: "image/jpeg" }));
  if (source.width !== 1500 || source.height !== 900) throw Error("Unexpected published image dimensions");

  function surface(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas.getContext("2d", { willReadFrequently: true });
  }

  async function roundTrip(canvas, output, reference, type) {
    const { width, height } = canvas;
    const blob = await new Promise(resolve => canvas.toBlob(resolve, type, type === "image/jpeg" ? .90 : undefined));
    if (blob?.type !== type) throw Error("Unexpected canvas codec");
    const png = type === "image/png";
    const header = new DataView(await blob.slice(0, 26).arrayBuffer());
    if (png) {
      if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
          header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452 ||
          header.getUint8(24) !== 8 || header.getUint8(25) !== 6)
        throw Error("Expected 8-bit RGBA PNG");
    } else if (header.getUint16(0) !== 0xffd8 || new DataView(await blob.slice(-2).arrayBuffer()).getUint16(0) !== 0xffd9) {
      throw Error("Expected complete JPEG");
    }
    const image = await createImageBitmap(blob);
    if (image.width !== width || image.height !== height) throw Error("Changed crop size");
    output.clearRect(0, 0, width, height);
    output.drawImage(image, 0, 0);
    image.close();
    const rgba = output.getImageData(0, 0, width, height).data;
    if (rgba.length !== reference.length || rgba.byteLength !== 4 * width * height) throw Error("RGBA size mismatch");
    let valid = 0, falselyOpaque = 0, error = 0, maxError = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      const alpha = reference[i + 3];
      if (alpha !== 0 && alpha !== 255) throw Error("Unexpected partial mask");
      if (rgba[i + 3] !== (png ? alpha : 255)) throw Error("Unexpected decoded alpha");
      if (alpha === 0) {
        if (png && (rgba[i] || rgba[i + 1] || rgba[i + 2])) throw Error("Expected cleared RGB");
        if (rgba[i + 3] === 255) falselyOpaque++;
        continue;
      }
      valid++;
      for (let channel = i; channel < i + 3; channel++) {
        const difference = Math.abs(rgba[channel] - reference[channel]);
        error += difference;
        maxError = Math.max(maxError, difference);
      }
    }
    return { bytes: blob.size, decodedRGBA: rgba.byteLength, valid, falselyOpaque,
      meanAbsoluteRgbError: Number((error / (3 * valid)).toFixed(4)), maxError };
  }

  const cases = [];
  for (const [width, height] of [[512, 512], [1119, 900]]) {
    const x = Math.floor((source.width - width) / 2), y = Math.floor((source.height - height) / 2);
    const input = surface(width, height), output = surface(width, height);
    input.drawImage(source, -x, -y);
    for (const masked of [false, true]) {
      if (masked) {
        input.clearRect(width - 32, 0, 32, 32);
        input.clearRect(Math.floor(width / 2), Math.floor(height / 2), 1, 32);
      }
      const reference = input.getImageData(0, 0, width, height).data;
      const jpeg = await roundTrip(input.canvas, output, reference, "image/jpeg");
      const png = await roundTrip(input.canvas, output, reference, "image/png");
      cases.push({ x, y, width, height, masked, jpeg, png });
    }
  }
  source.close();
  return cases;
}

const browser = await chromium.launch({ headless: true, args: ["--disable-webgl"] });
try {
  const context = await browser.newContext({ offline: true, serviceWorkers: "block" });
  let attempts = 0;
  await context.route(/^https?:/, route => { attempts++; return route.abort(); });
  const page = await context.newPage();
  const cases = await page.evaluate(compare, file.toString("base64"));
  assert.equal(attempts, 0);
  for (const row of cases) {
    const { width, height, masked, jpeg, png } = row;
    const total = width * height, missing = masked ? 1056 : 0;
    for (const codec of [jpeg, png]) {
      assert.equal(codec.valid, total - missing);
      assert.ok(codec.bytes > 0 && codec.bytes <= rasterLimit);
      codec.remainingDiscoveryBytes = discoveryBudget - codec.bytes;
    }
    assert.equal(jpeg.falselyOpaque, missing);
    assert.equal(png.falselyOpaque, 0);
    assert.equal(png.maxError, 0);
    assert.ok(jpeg.meanAbsoluteRgbError > 0 && jpeg.meanAbsoluteRgbError < 10);
    Object.assign(row, { total, missing, addedBytes: png.bytes - jpeg.bytes,
      sizeRatio: Number((png.bytes / jpeg.bytes).toFixed(3)) });
  }
  console.log(JSON.stringify({ node: process.version, chromium: browser.version(), asset, sha256,
    sourceBytes: file.length, sourceWidth: 1500, sourceHeight: 900, rasterLimit, discoveryBudget, cases }));
} finally {
  await browser.close();
}
