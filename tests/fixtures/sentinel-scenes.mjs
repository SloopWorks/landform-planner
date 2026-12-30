import assert from "node:assert/strict";
import { writeArrayBuffer } from "geotiff";
import { StudyImages } from "../../landscape/imagery-discovery.ts";

export const MiB = 1024 * 1024;
export const frame = {
  lat: -33, lon: 150, epsg: 32756, west: 0, south: 0, east: 80, north: 80, columns: 8, rows: 8,
  toGeographic: (x, y) => [150 + x / 1e5, -33 + y / 1e5],
};

export function feature(day, copy = 0, tile = "56/H/KH", epsg = 32756) {
  const dd = String(day).padStart(2, "0");
  const id = "S2A_" + tile.replaceAll("/", "") + "_202406" + dd + "_" + copy + "_L2A";
  const base = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/" + tile + "/2024/6/" + id;
  return {
    id, collection: "sentinel-2-l2a",
    properties: { datetime: "2024-06-" + dd + "T10:23:41.782Z", "proj:epsg": epsg, "eo:cloud_cover": day },
    assets: { visual: { href: base + "/TCI.tif" }, scl: { href: base + "/SCL.tif" } },
  };
}

export function tiff(mask, value, width = 8, delta = {}) {
  const size = mask ? width / 2 : width;
  const step = mask ? 20 : 10;
  const bands = mask ? 1 : 3;
  const data = new Uint8Array(size * size * bands);
  if (typeof value === "function") {
    for (let i = 0; i < data.length; i++) data[i] = value(i);
  } else data.fill(value);
  return writeArrayBuffer(data, {
    width: size, height: size, BitsPerSample: Array(bands).fill(8), SamplesPerPixel: bands,
    SampleFormat: Array(bands).fill(1), PhotometricInterpretation: mask ? 1 : 2,
    GTRasterTypeGeoKey: 1, GTModelTypeGeoKey: 1, ProjectedCSTypeGeoKey: 32756,
    ModelPixelScale: [step, step, 0], ModelTiepoint: [0, 0, 0, 0, width * 10, 0], ...delta,
  });
}

// A real two-level TIFF. Its 1,200² true-colour base has one missing
// native cell. The 600² overview covers the whole square, as does SCL.
export function pyramid(gap = true, cell = 0, registration = {}) {
  const base = Buffer.from(tiff(false, i => gap && Math.floor(i / 3) === cell ? 0 : 96, 1200, registration));
  const small = Buffer.from(tiff(false, 120, 600, {
    ModelPixelScale: [20, 20, 0], ModelTiepoint: [0, 0, 0, 0, 12000, 0], ...registration,
  }));
  const dir = b => b.readUInt32BE(4);
  const end = b => dir(b) + 2 + 12 * b.readUInt16BE(dir(b));
  base.writeUInt32BE(base.length + dir(small), end(base));
  // The fixture writer emits big-endian classic TIFF. Mark Software's
  // entry as NewSubfileType=1, then relocate the strip and tag payloads.
  for (let p = dir(small) + 2; p < end(small); p += 12) {
    const tag = small.readUInt16BE(p), type = small.readUInt16BE(p + 2);
    const count = small.readUInt32BE(p + 4);
    const size = { 2:1, 3:2, 4:4, 12:8 }[type];
    assert.ok(size);
    if (tag === 305) {
      small.writeUInt16BE(254, p);
      small.writeUInt16BE(4, p + 2);
      small.writeUInt32BE(1, p + 4);
      small.writeUInt32BE(1, p + 8);
    } else if (tag === 273 || count * size > 4) {
      small.writeUInt32BE(base.length + small.readUInt32BE(p + 8), p + 8);
    }
  }
  return Uint8Array.from(Buffer.concat([base, small])).buffer;
}

// Run the actual GeoTIFF range decoder and pixel selection. Keep the synthetic
// catalog, rendered bytes and range data entirely in the test process.
export function install(t, features, raster = (_scene, mask) => tiff(mask, mask ? 4 : 120)) {
  const logs = { requests: [], displays: [], bytes: 0 };
  const old = { document: globalThis.document, ImageData: globalThis.ImageData };
  globalThis.document = { createElement: () => ({
    getContext: () => ({ putImageData: ({ data }) => logs.displays.push(data.slice()) }),
    toDataURL: () => "data:image/png,fixture" + logs.displays.length,
  }) };
  globalThis.ImageData = class { constructor(data) { this.data = data; } };
  t.after(() => Object.assign(globalThis, old));
  t.mock.method(globalThis, "fetch", async (path, init) => {
    const url = new URL(path, "https://planner.test");
    logs.requests.push(url);
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "same-origin");
    assert.equal(url.origin, "https://planner.test");
    if (url.pathname === "/api/remote/earth") {
      const list = typeof features === "function" ? features(url) : features;
      const catalog = JSON.stringify(Array.isArray(list) ? { features: list } : list);
      logs.bytes += catalog.length;
      return new Response(catalog, { headers: { "Content-Type": "application/json" } });
    }
    assert.match(url.pathname, /^\/api\/global\/sentinel\//);
    const data = await raster(url.pathname.split("/").at(-2), path.endsWith("SCL.tif"), init);
    if (data instanceof Response) return data;
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
    const last = Math.min(+to, data.byteLength - 1);
    const body = data.slice(+from, last + 1);
    logs.bytes += body.byteLength;
    return new Response(body, { status: 206, headers: {
      "Content-Type": "image/tiff", "Content-Range": "bytes " + from + "-" + last + "/" + data.byteLength,
      "Content-Length": String(body.byteLength),
    } });
  });
  return logs;
}

export function studyImages(grid, satellite) {
  const width = (grid.east-grid.west)/.3048, height = (grid.north-grid.south)/.3048;
  const dataset = { width, height, live: true };
  const site = { dataset, boundary:[[0,0],[width,0],[width,height],[0,height]] };
  return new StudyImages({
    frame:grid, signal:new AbortController().signal, dataset, site, satellite, domestic:false,
    zoom:{requests:32,remaining:64*MiB}, discovery:{requests:32,remaining:40*MiB},
  });
}
