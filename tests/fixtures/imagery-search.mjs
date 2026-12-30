import { writeArrayBuffer } from "geotiff";
import { handleGlobalMedia } from "../../worker/global-media.mjs";

// The advertised cloud percentages apply to entire synthetic scenes. The
// first four masks leave the same 48 of 64 local cells without a clear view.
export function imagerySearch(media, scenario, count = 6, size = 8) {
  const features = Array.from({ length: count }, (_, i) => {
    const d = String(i + 1).padStart(2, "0");
    const id = "S2A_56HKH_202406" + d + "_0_L2A";
    const uri =
      "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/56/H/KH/2024/6/" +
      id;
    return {
      id,
      collection: "sentinel-2-l2a",
      properties: {
        datetime: "2024-06-" + d + "T02:00:00Z",
        "eo:cloud_cover": i,
        "proj:epsg": 32756,
      },
      assets: {
        visual: { href: uri + "/TCI.tif" },
        scl: { href: uri + "/SCL.tif" },
      },
    };
  });
  const frame = {
    lat: -33,
    lon: 150,
    epsg: 32756,
    west: 0,
    south: 0,
    east: size * 10,
    north: size * 10,
    columns: size,
    rows: size,
    toGeographic: (x, y) => [150 + x / 1e5, -33 + y / 1e5],
  };
  function raster(k, mask) {
    const n = mask ? size / 2 : size, bands = mask ? 1 : 3;
    const valid =
      scenario === "complete" ||
      scenario === "shift" ||
      scenario === "outage" ||
      (scenario === "last" && k === count - 1) ||
      (scenario === "later" && k === 4);
    const data = new Uint8Array(n * n * bands).fill(mask ? (valid ? 4 : 9) : k + 32);
    if (mask && (scenario === "later" || scenario === "stalled")) {
      for (let i = 0; i < n * n; i += n) data[i] = 4;
    }
    return writeArrayBuffer(data, {
      width: n,
      height: n,
      BitsPerSample: Array(bands).fill(8),
      SamplesPerPixel: bands,
      SampleFormat: Array(bands).fill(1),
      PhotometricInterpretation: mask ? 1 : 2,
      GTRasterTypeGeoKey: 1,
      GTModelTypeGeoKey: 1,
      ProjectedCSTypeGeoKey: 32756,
      ModelPixelScale: [frame.east / n, frame.north / n, 0],
      ModelTiepoint: [
        0,
        0,
        0,
        scenario === "shift" && !mask ? 2 : 0,
        frame.north,
        0,
      ],
    });
  }
  // Build fixture bytes before timing. Every range still crosses the media handler.
  // The full-size memory probe uses the same clear target on every date.
  const shared = size === 1024 && scenario === "complete";
  const sceneMasks = shared ? [raster(0, true)] : features.map((_, i) => raster(i, true));
  const sceneColors = shared ? [raster(0, false)] : features.map((_, i) => raster(i, false));
  const stats = { requests: 0, bytes: 0 };
  const owner = scenario === "stalled" ? new AbortController() : undefined;
  const masks = new Set(), colors = new Set();
  async function fetch(path, init) {
    stats.requests++;
    if (path.startsWith("/api/remote/earth?")) {
      const body = JSON.stringify({ features });
      stats.bytes += body.length;
      return new Response(body, {
        headers: { "content-type": "application/json" },
      });
    }
    return media(
      new Request("https://planner.test" + path, init),
      async (url, request) => {
        const mask = url.endsWith("SCL.tif"),
          k = features.findIndex((f) => url.includes(f.id));
        if (k < 0) throw Error("Unexpected fixture scene");
        (mask ? masks : colors).add(k);
        if (owner && k === 1 && mask) {
          // The second mask never replies. Cancel the study with the real
          // range still pending and let the propagated signal release it.
          return new Promise((_, reject) => {
            request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
            queueMicrotask(() => owner.abort());
          });
        }
        if (scenario === "outage" && k > 0) return new Response(null, { status: 503 });
        const tiff = (mask ? sceneMasks : sceneColors)[shared ? 0 : k];
        const [, a, b] = /bytes=(\d+)-(\d+)/.exec(request.headers.Range),
          last = Math.min(Number(b), tiff.byteLength - 1);
        const body = tiff.slice(Number(a), last + 1);
        stats.bytes += body.byteLength;
        return new Response(body, {
          status: 206,
          headers: {
            "content-range": "bytes " + a + "-" + last + "/" + tiff.byteLength,
          },
        });
      },
    );
  }
  return { frame, fetch, stats, masks, colors, signal: owner?.signal };
}

export function satellite(t, scenario) {
  const { frame, fetch, stats } = imagerySearch(handleGlobalMedia, scenario);
  const previous = {
    document: globalThis.document,
    ImageData: globalThis.ImageData,
  };
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({ putImageData() {} }),
      toDataURL: () => "data:image/png,fixture",
    }),
  };
  globalThis.ImageData = class {
    constructor(data) {
      this.data = data;
    }
  };
  t.after(() => Object.assign(globalThis, previous));
  t.mock.method(globalThis, "fetch", fetch);
  t.after(() => t.diagnostic(JSON.stringify(stats)));
  return { frame, stats };
}
