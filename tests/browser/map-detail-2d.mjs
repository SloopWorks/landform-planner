import assert from "node:assert/strict";

export async function verifyMapAerial(page, url) {
  const requests = [];
  page.on("request", req => {
    if (req.url().includes("/assets/transou-detail/")) requests.push(req.url());
  });
  await page.goto(url);
  await page.locator("#layers-button").click();
  await page.locator("#layer-aerial").check();
  await page.locator("#layers-button").click();
  assert.equal(requests.length, 0);
  assert.equal(await page.locator("#map [data-aerial-detail]").count(), 0);

  // A single rapid zoom gesture settles on one window. Separate pauses between
  // zooms legitimately request different pyramid levels.
  await page.locator("#zoom-in").evaluate(button => {
    for (let i=0; i<7; i++) button.click();
  });
  const patch = page.locator("#map [data-aerial-detail]");
  await patch.waitFor({state:"attached"});
  const comparison = await patch.evaluate(async element => {
    async function load(href) {
      const img = new Image();
      img.src = href;
      await img.decode();
      return img;
    }
    function thumbnail(image, sourceRect, flip = false) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 24;
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      if (flip) {ctx.translate(0, 24); ctx.scale(1, -1);}
      ctx.drawImage(image, ...sourceRect, 0, 0, 24, 24);
      return ctx.getImageData(0, 0, 24, 24).data;
    }
    function error(a,b) {
      let sum=0;
      for (let i=0; i<a.length; i++) sum+=Math.abs(a[i]-b[i]);
      return sum/a.length;
    }
    const base = await load(element.parentNode.querySelector("image").getAttribute("href"));
    const photo = await load(element.getAttribute("href"));
    const rect = ["x","y","width","height"].map(k=>Number(element.getAttribute(k)));
    const scaleX=base.width/4000, scaleY=base.height/2400;
    const crop=[rect[0]*scaleX,rect[1]*scaleY,rect[2]*scaleX,rect[3]*scaleY];
    const whole=[0,0,photo.width,photo.height];
    const a=thumbnail(base,crop), b=thumbnail(photo,whole);
    return {north:error(a,b),south:error(a,thumbnail(photo,whole,true)),srcPitch:rect[2]/photo.width};
  });
  assert.ok(requests.length > 0 && requests.length <= 25, "settled viewport read " + requests.length + " tiles");
  assert.ok(comparison.srcPitch < 1.5, JSON.stringify(comparison));
  assert.ok(comparison.north < 8 && comparison.south > comparison.north * 2, JSON.stringify(comparison));

  const oldHref=await patch.getAttribute("href");
  for (let i=0; i<4; i++) await page.locator("#map").press("ArrowRight");
  await page.waitForFunction(href=>{
    const node=document.querySelector("#map [data-aerial-detail]");
    return node && node.getAttribute("href") !== href;
  },oldHref);
  await page.locator("#fit-map").click();
  await patch.waitFor({state:"detached"});
}
