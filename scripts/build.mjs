import { createHash } from "node:crypto";
import { build } from "esbuild";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { exceedsOfflineLimit } from "../landscape/offline-limits.ts";

const root = new URL("../", import.meta.url);
const target = new URL("dist/", root);
const feedbackPath = "landscape/vendor/swip-feedback/";
const feedbackLock = JSON.parse(await readFile(new URL(feedbackPath + "swip-feedback.lock.json", root), "utf8"));
for (const name of ["feedback.html", "host.mjs", "worker.ts"]) {
  const path = name === "worker.ts" ? "worker/platform/swip/" : feedbackPath;
  const bytes = await readFile(new URL(path + name, root));
  if (createHash("sha256").update(bytes).digest("hex") !== feedbackLock.sha256[name])
    throw new Error("SWIP feedback source differs from the reviewed release: " + name);
}
// Only ship the named guides linked from the planner. Drafts or local
// evidence dropped alongside a document are never static assets.
const imageryGuides = [
  "README", "aerial-photography", "baseline", "contour-performance", "controls", "design", "hls-service",
  "indices", "interfaces", "nc-analysis", "optical-benchmark", "overview-codecs", "pixels", "plan",
  "registration", "rendering", "review", "selection", "sentinel", "sources", "timeline", "transfer",
];
const files = [
  "docs/geographic-comparison.md", "docs/geography-benchmark.md", "docs/decisions/005-geographic-comparison.md",
  ...imageryGuides.map(name => "docs/imagery-phase-2/" + name + ".md"), "docs/decisions/006-imagery-views.md",
  "index.html", "_headers", "site-model.css", "capture-view.css", "docs/site-model.md", "docs/landmarks.md", "docs/gaussian.md", "docs/property-foundation.md", "docs/data-foundation.md", "docs/data-foundation-plan.md", "docs/layer-legends.md", "docs/project-service.md", "docs/feedback.md", "docs/workspace.md", "docs/grade.md", "docs/quest.md", "docs/quest-previews", "tour", "workspace.css", "field-camera.css", "field-model-batch.css", "field-ar.css", "docs/field-ar.md", "docs/field-ar-phone.md", "docs/field-ar-xr.md", "docs/field-ar-layers.md", "groundwater.css", "docs/groundwater.md", "docs/groundwater-aquifers.md", "docs/groundwater-wells.md", "property-atlas.css", "landscape/atlas-catalog.json", "docs/property-atlas.md", "docs/atlas-import.md", "docs/atlas-vectors.md", "docs/atlas-crops.md", "docs/atlas-life.md", "scripts/atlas-embeddings.py", "landscape.css", "subsurface.css", "subsurface-water.css", "docs/subsurface.md", "docs/subsurface-transcript.md", "docs/soil-data.md", "docs/subsurface-3d.md", "docs/subsurface-water.md", "docs/contact-model.md", "styles.css", "atlas-shell.js", "atlas-shell.css", "scenario-timeline.js", "scenario-timeline.css", "terrain.js", "graphics.js", "planning.js", "terrain-detail.js", "engineering-scene.js", "terrain3d.js",
  "field-core.js", "field-vertices.js", "field-units.js", "earthworks.js", "earthworks.css", "grades-report.js", "grades-report.css", "field-workspace.js", "irrigation-tools.js", "irrigation-tools.css", "field-tools.js", "field-tools.css", "field-data.mjs", "dem-import.js", "keyline-research.js", "app.js", "explorer.js", "explorer.css", "address-results.mjs", "docs/csrx-review.md", "docs/csrx-parity-2026-12-15.md", "docs/field-verification-2026-12-15.md", "docs/map-workspace.md", "docs/landscape.md", "docs/intelligence.md", "docs/geology.md", "docs/imagery-fusion.md", "docs/terrain-model.md", "assets"
];

function browserBundle(entry, file, globalName, options) {
  return build({
    absWorkingDir: fileURLToPath(root),
    entryPoints: [entry],
    outfile: "assets/vendor-field/" + file,
    globalName,
    bundle: true,
    platform: "browser",
    format: "iife",
    minify: true,
    supported: { "template-literal": false },
    metafile: true,
    legalComments: "linked",
    ...options
  });
}

const bundles = await Promise.all([
  browserBundle("field-io.mjs", "field-io.js", "LandformIO", { tsconfigRaw: {} }),
  browserBundle("landscape/index.ts", "landscape.js", "LandformLandscape", {
    target: "es2022",
    define: { LANDFORM_FEEDBACK_SHA256: JSON.stringify(feedbackLock.sha256["feedback.html"]) }
  })
]);
// Some upstream license blocks indent blank lines. Preserve all license text.
const outputs = bundles.flatMap(({ metafile }) => Object.keys(metafile.outputs));
for (const name of outputs.filter(name => name.endsWith(".LEGAL.txt"))) {
  const path = new URL(name, root);
  const source = await readFile(path, "utf8");
  await writeFile(path, source.replace(/[ \t]+$/gm, ""));
}
const packageRoots = new Set(bundles.flatMap(bundle => Object.keys(bundle.metafile.inputs))
  .map(name => name.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1]).filter(Boolean));
const notices = [];
for (const path of [...packageRoots].sort()) {
  const directory = new URL(path + "/", root);
  const files = await readdir(directory);
  const license = files.find(name => /^(license|licence|copying)([-.].*)?$/i.test(name));
  const meta = JSON.parse(await readFile(new URL("package.json", directory), "utf8"));
  notices.push(meta.name + " " + meta.version + "\n" +
    (license ? await readFile(new URL(license, directory), "utf8") : String(meta.license)));
}
const noticesFile = "assets/vendor-field/NOTICES.txt";
await writeFile(new URL(noticesFile, root), notices.join("\n\n"));
// Check final bytes, including the normalized licenses, before replacing dist.
for (const name of [...outputs, noticesFile]) {
  const { size } = await stat(new URL(name, root));
  if (exceedsOfflineLimit(name, size))
    throw new Error(`${name} (${size} bytes) exceeds the Save offline asset limit.`);
}
await rm(target, { recursive: true, force: true });
await mkdir(target);
// The static assets binding can omit Content-Length. Keep the Worker in sync
// with the exact bytes copied for MP4 range requests.
const videoSizes = {};
for (const file of ["landform.mp4", "mobile.mp4"]) {
  videoSizes["/tour/" + file] = (await stat(new URL("tour/" + file, root))).size;
}
await writeFile(new URL("worker/tour-sizes.json", root), JSON.stringify(videoSizes, null, 2) + "\n");
await Promise.all(files.map(name => cp(new URL(name, root), new URL(name, target), { recursive: true })));
// Serve inert text. Static HTML routes can redirect, and the editor forbids redirects.
await cp(new URL(feedbackPath + "feedback.html", root),
  new URL(`assets/vendor-field/feedback-${feedbackLock.sha256["feedback.html"]}.txt`, target));
await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ["landscape/imagery-projection-worker.ts"],
  outfile: "dist/imagery-projection.js",
  bundle: true,
  platform: "browser",
  target: "es2022",
  minify: true,
  legalComments: "linked"
});

await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ["live-terrain.mjs"],
  outfile: "dist/live-terrain.mjs",
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  legalComments: "linked"
});

await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ["desktop/start.ts"],
  outfile: "dist/landform-review.mjs",
  bundle: true, format: "esm", platform: "node", target: "node24",
  legalComments: "inline",
  banner: {js: "// Landform local image reviewer. Run with Node.js 24.\n// Includes Zod (MIT). See the notices below."},
  footer: {js: "/*\n" + await readFile(new URL("node_modules/zod/LICENSE",root),"utf8") + "\n*/"}
});
