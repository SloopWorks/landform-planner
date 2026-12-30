import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { decodeStudy } from "../../landscape/offline-codec.ts";
import { mapPixels, openImagery } from "../fixtures/imagery-browser.mjs";
import { colors } from "../fixtures/imagery-service.mjs";
import { fieldFiles } from "../fixtures/mark-media.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
});
after(() => browser?.close());

async function projectService(page, pendingPost) {
  const writes = [];
  const project = { id: crypto.randomUUID(), name: "Clover field", role: "owner", updatedAt: 1, revision: 1 };
  await page.route("**/api/v1/projects", async route => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { projects: writes.length ? [project] : [] } });
    assert.equal(route.request().method(), "POST");
    writes.push(route.request().postDataJSON());
    await pendingPost;
    return route.fulfill({ json: { project } });
  });
  await page.route("**/api/v1/projects/" + project.id, route => {
    if (route.request().method() === "GET") {
      const {snapshot, notes} = writes.at(-1);
      return route.fulfill({json:{project,snapshot,notes:notes ?? ""}});
    }
    assert.equal(route.request().method(), "PUT");
    writes.push(route.request().postDataJSON());
    project.revision++;
    return route.fulfill({ json: { project } });
  });
  await page.route("**/api/v1/projects/*/room", route =>
    route.fulfill({ json: { annotations: [], participants: [], layers: [], role: "owner", revision: project.revision } }));
  return writes;
}

async function startLookup(page) {
  await page.click("#atlas-info-tab");
  await page.click("#imagery-review-lookup > summary");
  await page.selectOption("#imagery-provider", "nc-2024");
  const catalog = page.waitForRequest(/\/nc-2024\/catalog\?/);
  await page.click("#imagery-search");
  return catalog;
}

async function saveChanges(page, writes) {
  await page.click(".wp-drawer [data-wp=edit]");
  const finer = await page.locator(".wp-drawer [name=finer]").count();
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page.locator(".wp-drawer").getByText(/Project updated/).waitFor();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].revision, 1);
  return finer;
}

test("the first private save retires a pending NC lookup and keeps the approved sharper JPEG on update", async t => {
  const lookup = Promise.withResolvers();
  const { page, requests } = await openImagery(t, browser, {
    intercept: url => url.pathname.endsWith("/nc-2024/catalog") ? lookup.promise : undefined,
  });
  const writes = await projectService(page);
  const catalog = await startLookup(page);
  let optionsAtSave;
  try {
    await page.click("#project-workspace");
    await page.click(".wp-drawer [data-wp=create]");
    await page.check(".wp-drawer [name=finer]");
    await page.click(".wp-drawer [data-form=save] [type=submit]");
    await page.locator(".wp-drawer").getByText(/Project saved.*Finer image saved/).waitFor();
    optionsAtSave = await page.locator("#satellite-date option").count();
  } finally {
    lookup.resolve();
  }
  const reads = requests.length;
  await catalog.response(); // May have been cancelled by the first save.
  await page.click(".wp-drawer [data-wp=close]");
  await page.clock.install();
  for (let i = 0; i < 4; i++) await page.click("#zoom-in");
  await page.clock.runFor(300); // Flush the 140 ms detail debounce.
  await page.click("#project-workspace");
  assert.equal(await saveChanges(page, writes), 0, "The update must not offer another live imagery read");
  const approved = writes[0].snapshot.grid.aerial;
  assert.match(approved, /^data:image\/jpeg;base64,/);
  const width = await page.evaluate(async src => {
    const image = new Image();
    image.src = src;
    await image.decode();
    return image.width;
  }, approved);
  const us = requests.filter(url => url.pathname === "/api/us/imagery");
  assert.equal(us.length, 2);
  assert.ok(width > Number(us[0].searchParams.get("columns")));
  for (const { snapshot, scene } of writes)
    assert.ok(snapshot.grid.aerial === approved && scene.image === approved, "Keep the exact approved JPEG");
  assert.deepEqual(requests.slice(reads).map(url => url.pathname), []);
  assert.equal(optionsAtSave, 0, "Clear the preview choices before the delayed catalog returns");
  assert.equal(await page.locator("#satellite-date option, #map [data-aerial-detail]").count(), 0);
  assert.ok(await page.locator("#satellite-review").evaluate(panel => panel.hidden));
  assert.equal(await page.locator('#map [data-layer="aerial"] image').count(), 1);
  const { left, right } = await mapPixels(page);
  for (const pixel of [left, right]) assert.ok(colors[100].every((v, i) => Math.abs(v - pixel[i]) <= 3));
});

for (const timing of ["during", "after"]) {
  test("a US overview arriving " + timing + " the first private save stays out of the map and next revision", async t => {
    const overview = Promise.withResolvers(), post = Promise.withResolvers();
    let delay = false;
    const { page, requests, errors } = await openImagery(t, browser, {
      intercept: url => delay && url.pathname === "/api/us/imagery" ? overview.promise : undefined,
    });
    const writes = await projectService(page, post.promise);
    // Restore the same synthetic study, this time holding its initial overview.
    const reads = requests.length;
    delay = true;
    const loading = page.waitForRequest(/\/api\/us\/imagery\?/);
    await page.reload();
    const request = await loading;
    try {
      await page.click("#project-workspace");
      await page.click(".wp-drawer [data-wp=create]");
      const saving = page.waitForRequest("**/api/v1/projects");
      await page.click(".wp-drawer [data-form=save] [type=submit]");
      await saving;
      if (timing === "during") {
        overview.resolve();
        await request.response();
        await page.waitForFunction(() => !document.querySelector("#map-mode-label").textContent.includes("Imagery loading"));
      }
      post.resolve();
      await page.locator(".wp-drawer").getByText(/Project saved/).waitFor();
    } finally {
      post.resolve();
      overview.resolve();
    }
    await request.response();
    const finer = await saveChanges(page, writes);
    assert.deepEqual({
      finer, errors,
      images: await page.locator('#map [data-layer="aerial"] image, #satellite-date option').count(),
      snapshots: writes.map(write => write.snapshot.grid.aerial !== undefined),
      scenes: writes.map(write => write.scene.image !== undefined),
    }, { finer: 0, errors: [], images: 0, snapshots: [false, false], scenes: [false, false] });
    assert.ok(await page.isDisabled("#layer-aerial"));
    assert.doesNotMatch(await page.textContent("#map-mode-label"), /Imagery loading/);
    if (timing === "after") assert.deepEqual(requests.slice(reads).map(url => url.pathname), ["/api/us/imagery"]);
  });
}

for (const [status, count, finer] of [[403, 1, false], [410, 2, true]]) {
  test("imagery refusal " + status + " during a file upload stops a captured project save", async t => {
    const lookup = Promise.withResolvers(), upload = Promise.withResolvers();
    const { page, requests } = await openImagery(t, browser, {
      intercept: url => url.pathname.endsWith("/nc-2024/catalog") ? lookup.promise : undefined,
    });
    const writes = await projectService(page), uploaded = [];
    await page.route("**/api/v1/media/*", async route => {
      uploaded.push(route.request().url());
      await upload.promise;
      await route.fulfill({ json: { ok: true } });
    });

    const edit = page.locator("#edit-tools");
    await page.click("#atlas-edit-tab");
    await edit.locator("[data-tool=pin]").click();
    await page.locator("#map").press("Enter");
    await edit.locator("[name=label]").fill("Gate");
    await edit.locator("[data-mark-files]").setInputFiles((await fieldFiles(page)).slice(0, count));
    await edit.locator(".ed-file-field").nth(count - 1).waitFor();
    await edit.locator("form .primary").click();
    await edit.locator(".ed-attachment img").waitFor();
    const save = page.locator(".wp-drawer [data-form=save] [type=submit]");
    try {
      await startLookup(page);
      await page.click("#project-workspace");
      await page.click(".wp-drawer [data-wp=create]");
      await page.check(".wp-drawer [name=drafts]");
      if (finer) await page.check(".wp-drawer [name=finer]");
      const staging = page.waitForRequest("**/api/v1/media/*");
      await save.click();
      await staging;
      assert.equal(requests.filter(url => url.pathname === "/api/us/imagery").length, finer ? 2 : 1);
      lookup.resolve(new Response(null, { status }));
      await page.waitForFunction(() => document.querySelector("#satellite-review").hidden);
      assert.equal(await page.locator('#map [data-layer="aerial"] image').count(), 0);
    } finally {
      lookup.resolve(new Response(null, { status }));
      upload.resolve();
    }
    await page.locator(".wp-drawer:not([aria-busy])").waitFor();
    assert.equal(writes.length, 0, "No stale JPEG in a project snapshot or scene");
    assert.equal(uploaded.length, 1, "No further upload after access changes");
    assert.match(await page.innerText(".wp-drawer .wp-status"), /changed.*review/i);

    // A deliberate new save may still include the reviewed mark and terrain.
    const before = requests.length;
    await save.click();
    await page.locator(".wp-drawer").getByText(/Project saved/).waitFor();
    assert.equal(requests.length, before, "Retry cannot reopen a refused source");
    assert.equal(uploaded.length, count);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].drafts.annotations[0].media.length, count);
    assert.equal(writes[0].snapshot.grid.aerial, undefined);
    assert.equal(writes[0].scene.image, undefined);
    assert.ok(!JSON.stringify(writes[0]).includes("data:image/"));
  });
}

test("a failed first POST cannot put a sharper JPEG into an unchecked retry", async t => {
  const { page, requests } = await openImagery(t, browser);
  const writes = await projectService(page);
  let attempted;
  await page.route("**/api/v1/projects", async route => {
    if (attempted || route.request().method() !== "POST") return route.fallback();
    attempted = route.request().postDataJSON();
    return route.fulfill({ status: 503, json: { error: "Write unavailable" } });
  });
  await page.click("#project-workspace");
  await page.click(".wp-drawer [data-wp=create]");
  const finer = page.locator(".wp-drawer [name=finer]");
  const save = page.locator(".wp-drawer [data-form=save] [type=submit]");
  await finer.check();
  const rejected = page.waitForResponse(r => r.url().endsWith("/api/v1/projects") && r.status() === 503);
  await save.click();
  await rejected;
  await page.locator(".wp-drawer:not([aria-busy])").waitFor();
  await finer.uncheck();
  await save.click();
  await page.locator(".wp-drawer").getByText(/Project saved/).waitFor();
  assert.equal(writes.length, 1);
  const accepted = writes[0].snapshot.grid.aerial;
  assert.ok(accepted && accepted === writes[0].scene.image);
  const widths = await page.evaluate(async images => Promise.all(images.map(async src => {
    const image = new Image();
    image.src = src;
    await image.decode();
    return image.width;
  })), [attempted.snapshot.grid.aerial, accepted]);
  const reads = requests.filter(url => url.pathname === "/api/us/imagery");
  assert.equal(reads.length, 2, "the retry made no new request");
  assert.ok(widths[0] > widths[1], "the retry kept the original overview");
  assert.equal(widths[1], Number(reads[0].searchParams.get("columns")));
  await saveChanges(page, writes);
  assert.ok(writes[1].snapshot.grid.aerial === accepted && writes[1].scene.image === accepted);
});

test("an older maskless NAIP image remains viewable without becoming verified in a new copy", async t => {
  const encoder = await browser.newPage({ offline:true, serviceWorkers:"block" });
  t.after(() => encoder.close());
  const {page,requests} = await openImagery(t,browser,{waitForRefinement:false, intercept:async url => {
    if (url.pathname !== "/api/us/imagery") return;
    const encoded = await encoder.evaluate(([width,height]) => {
      const image = document.createElement("canvas");
      image.width = width;
      image.height = height;
      const paint = image.getContext("2d");
      paint.fillStyle = "#237050";
      paint.fillRect(0,0,width,height);
      return image.toDataURL("image/jpeg",.92).split(",")[1];
    },["columns","rows"].map(key=>+url.searchParams.get(key)));
    return new Response(Buffer.from(encoded,"base64"),{headers:{
      "Content-Type":"image/jpeg","X-Imagery-Coverage":"footprint",
      "X-Raster-Source-Ids":"100","X-Imagery-Native-Meters":"1","X-Acquisition-Date":"2025-06-18",
    }});
  }});
  await page.click("#atlas-info-tab");
  await page.waitForFunction(() => document.querySelector("#satellite-status")?.textContent.includes("no verified coverage mask"));
  assert.equal((await mapPixels(page)).left[3],255);
  await page.click("#imagery-center");
  assert.match(await page.textContent("#satellite-probe"),/Local support unknown/);
  assert.match(await page.textContent("#terrain-quality"),/Visual reference only.*mask/i);
  await page.click("#print-button");
  assert.equal(await page.locator('#sheet-map [data-layer="aerial"] image').count(),0);
  assert.match(await page.textContent("#sheet-quality"),/Omitted.*mask/i);
  await page.click("#back-from-print");
  await page.click("#atlas-landscape-tab");
  const [file] = await Promise.all([page.waitForEvent("download"),page.click("#ls-save:enabled")]);
  const dir = await mkdtemp(join(tmpdir(),"landform-naip-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const path = join(dir,"study.html");
  await file.saveAs(path);
  const html = await readFile(path,"utf8");
  const payload = /<script[^>]*\bid="landform-study-snapshot"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  const {site:{dataset},baseLayers} = decodeStudy(payload[1]);
  assert.equal(dataset.aerial,undefined);
  assert.equal(dataset.aerialDate,undefined);
  assert.ok(dataset.elevations.length);
  assert.equal(baseLayers.aerial,false);
  assert.equal(baseLayers.terrainSurface,"relief");
  const reopened = await browser.newPage({ offline:true, serviceWorkers:"block" });
  t.after(() => reopened.close());
  const outside = [];
  await reopened.context().route(/^https?:/,route=>{outside.push("external");return route.abort();});
  await reopened.goto(pathToFileURL(path).href);
  await reopened.locator("#ls-save:enabled").waitFor();
  assert.equal(await reopened.textContent("#site-title"),"Clover field");
  assert.ok(await reopened.isDisabled("#layer-aerial"));
  assert.equal(await reopened.locator('#map [data-layer="aerial"] image').count(),0);
  assert.equal(outside.length,0);
  const writes = await projectService(page);
  await page.click("#project-workspace");
  await page.click(".wp-drawer [data-wp=create]");
  assert.equal(await page.locator(".wp-drawer [name=finer]").count(),0);
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page.locator(".wp-drawer").getByText(/Project saved.*Image omitted/).waitFor();
  assert.equal(writes.length,1);
  assert.equal(writes[0].snapshot.grid.aerial,undefined);
  assert.equal(writes[0].snapshot.grid.aerialDate,undefined);
  assert.equal(writes[0].scene.image,undefined);
  assert.equal(requests.length,1);
});

for (const sharper of [false,true]) test("save twice with a single missing PNG pixel, sharper " + sharper, async t => {
  const { page, requests } = await openImagery(t, browser, { overviewGap:true });
  const writes = await projectService(page);
  await page.click("#project-workspace");
  await page.click(".wp-drawer [data-wp=create]");
  assert.match(await page.textContent(".wp-drawer [data-form=save]"), /dates and coverage without the image/);
  if (sharper) await page.check(".wp-drawer [name=finer]");
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page.locator(".wp-drawer").getByText(/Project saved.*Image omitted/).waitFor();
  assert.equal(await saveChanges(page, writes),0);
  assert.equal(requests.filter(url => url.pathname === "/api/us/imagery").length, sharper ? 2 : 1);
  for (const {snapshot,scene} of writes) {
    assert.equal(snapshot.grid.aerial,undefined);
    assert.equal(scene.image,undefined);
    assert.equal(snapshot.grid.imageryCoverage,"footprint");
    assert.equal(snapshot.grid.aerialDate,"2025-06-18");
    assert.equal(scene.width,snapshot.grid.width);
    assert.equal(scene.height,snapshot.grid.height);
  }
  assert.ok(await page.locator("#satellite-review").evaluate(panel => panel.hidden));
  assert.match(await page.getAttribute('#map [data-layer="aerial"] image',"href"),/^blob:/);
});

for (const finer of [false,true]) test("a note after reopening preserves the exact JPEG, finer " + finer, async t=>{
  const {page,requests} = await openImagery(t,browser,{overviewTexture:true});
  const writes = await projectService(page);
  const drawer = key => page.locator('.wp-drawer [data-wp="' + key + '"]').first().click();
  await page.click("#project-workspace");
  await drawer("create");
  if (finer) await page.check(".wp-drawer [name=finer]");
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page.locator(".wp-drawer").getByText(finer ? /Project saved.*Finer image saved/ : /Project saved/).waitFor();
  const approved = writes[0].snapshot.grid.aerial;
  assert.match(approved,/^data:image\/jpeg;base64,/);
  assert.ok(approved === writes[0].scene.image);
  const reads = requests.length;
  await drawer("close");
  await page.click("#atlas-property-menu > summary");
  await page.click("#farm-button");
  await page.click("#project-workspace");
  await drawer("open");
  await page.click(".wp-confirm [data-wp=confirm]");
  await page.locator(".wp-drawer").getByText(/Project opened/).waitFor();
  await drawer("edit");
  await page.fill(".wp-drawer [name=notes]","Only the note changed");
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page.locator(".wp-drawer").getByText(/Project updated/).waitFor();
  assert.equal(writes[1].notes,"Only the note changed");
  assert.ok(approved === writes[1].snapshot.grid.aerial, "Reopening changed the approved grid JPEG");
  assert.ok(approved === writes[1].scene.image, "Reopening changed the approved scene JPEG");
  assert.equal(requests.length,reads);
});

for (const undo of [false,true]) test("a closed live provider cannot stall a grade save, undo " + undo, async t => {
  const {page,requests} = await openImagery(t,browser,{overviewTexture:true});
  const writes = await projectService(page);
  const drawer = key => page.locator('.wp-drawer [data-wp="' + key + '"]').first().click();
  await page.click("#atlas-edit-tab");
  await page.click("[data-tool=grade]");
  await page.fill("#edit-radius", "100");
  await page.fill("#edit-delta", "2");
  await page.click("[data-edit=draw]");
  const box = await page.locator("#map").boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x - 40, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y, { steps: 8 });
  await page.mouse.up();
  await page.click("#field-draw-bar [data-finish]");
  await page.click("[data-edit=apply-grade]");
  await page.locator("[data-edit=undo-grade]").waitFor();
  if (undo) await page.click("[data-edit=undo-grade]");
  const before = requests.length;
  await page.click("#project-workspace");
  await drawer("create");
  assert.equal(await page.locator(".wp-drawer [name=finer]").count(),0);
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page.locator(".wp-drawer").getByText(/Project saved/).waitFor();
  assert.equal(writes.length,1);
  const {snapshot,scene} = writes[0];
  const approved = snapshot.grid.aerial;
  assert.equal(snapshot.gradeStrokes?.length ?? 0, undo ? 0 : 1);
  assert.match(approved,/^data:image\/jpeg;base64,/);
  assert.ok(approved === scene.image);
  await drawer("close");
  await page.click("#atlas-property-menu > summary");
  await page.click("#farm-button");
  await page.click("#project-workspace");
  await drawer("open");
  await page.click(".wp-confirm [data-wp=confirm]");
  await page.locator(".wp-drawer").getByText(/Project opened/).waitFor();
  await drawer("close");
  const reopened = await page.getAttribute('#map [data-layer="aerial"] image', "href");
  assert.ok(reopened === approved);
  assert.equal(/Proposed grade/.test(await page.innerText("#map-mode-label")), !undo);
  assert.equal(requests.length,before);
});

test("a refusal after submitting a photograph requires reopening the saved project before editing", async t => {
  const lookup = Promise.withResolvers(), post = Promise.withResolvers();
  const { page, requests } = await openImagery(t, browser, {
    sideMeters:180,
    intercept: url => url.pathname.endsWith("/nc-2024/catalog") ? lookup.promise : undefined,
  });
  const writes = await projectService(page, post.promise);
  const drawer = key => page.locator('.wp-drawer [data-wp="' + key + '"]').first().click();
  await startLookup(page);
  await page.click("#project-workspace");
  await drawer("create");
  const sent = page.waitForRequest(req => req.method() === "POST" && new URL(req.url()).pathname === "/api/v1/projects");
  let during;
  try {
    await page.click(".wp-drawer [data-form=save] [type=submit]");
    const grid = (await sent).postDataJSON().snapshot.grid;
    assert.equal(grid.imageryCoverage, "footprint");
    assert.match(grid.aerial, /^data:image\/jpeg;base64,/);
    lookup.resolve(new Response(null, { status:403 }));
    await page.waitForFunction(() => document.querySelector("#satellite-review").hidden);
    during = await page.innerText(".wp-drawer [data-save-imagery]");
  } finally {
    lookup.resolve(new Response(null, { status:403 }));
    post.resolve();
  }
  await page.locator(".wp-drawer").getByText(/Project saved/).waitFor();
  const reads = requests.length;
  const message = await page.innerText(".wp-drawer .wp-status");
  assert.equal(await page.locator('#map [data-layer="aerial"] image').count(), 0);
  assert.equal(await page.locator(".wp-drawer [data-wp=edit]").count(), 0);
  assert.match(during, /already.*(image|photo).*pending/i);
  assert.match(message, /saved.*(image|photo).*reopen/i);
  await drawer("open");
  await page.click(".wp-confirm [data-wp=confirm]");
  await page.locator(".wp-drawer").getByText(/Project opened/).waitFor();
  await drawer("edit");
  await page.fill(".wp-drawer [name=notes]", "Only the note changed");
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page.locator(".wp-drawer").getByText(/Project updated/).waitFor();
  assert.equal(writes[1].snapshot.grid.imageryCoverage, writes[0].snapshot.grid.imageryCoverage);
  assert.ok(writes[1].snapshot.grid.aerial === writes[0].snapshot.grid.aerial);
  assert.ok(writes[1].scene.image === writes[0].scene.image);
  assert.equal(requests.length, reads, "Opening the accepted project must not disclose coordinates again");
});
