const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("3D textures contain the same imagery as the georeferenced map JPEGs", () => {
  const root = path.join(__dirname, "..");
  const textureScript = fs.readFileSync(path.join(root, "assets", "aerial-textures.js"), "utf8");
  const sandbox = { window: {} };
  vm.runInNewContext(textureScript, sandbox);

  for (const asset of ["assets/transou-aerial.jpg", "assets/forsyth-aerial.jpg"]) {
    const texture = sandbox.window.LandformAerialTextures[asset];
    assert.match(texture, /^data:image\/jpeg;base64,/);
    const bytes = Buffer.from(texture.slice(texture.indexOf(",") + 1), "base64");
    assert.ok(bytes.equals(fs.readFileSync(path.join(root, asset))), asset);
  }
});
