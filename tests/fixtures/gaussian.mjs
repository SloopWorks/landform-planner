// Two local cameras and four red, anisotropic Gaussians in an arbitrary frame.
// No file on disk. A native test can consume the result directly via stdout.
export function gaussianFixture() {
  const count = 4,
    views = 2;
  const data = Buffer.alloc(20 + 80 * views + 36 * count);
  data.write("LFGAUSS1");
  data.writeUInt32LE(count, 8);
  data.writeUInt32LE(views, 12);
  for (let i = 0; i < views; i++) {
    const station = [
      i * 0.6,
      0,
      3.2,
      1,
      0,
      0,
      0,
      1,
      0,
      0,
      0,
      1,
      560,
      560,
      400,
      300,
      800,
      600,
      3.2,
      i ? 1.25 : -1,
    ];
    station.forEach((x, j) => data.writeFloatLE(x, 20 + 80 * i + 4 * j));
  }
  for (let i = 0; i < count; i++) {
    const center = [i & 1 ? 0.65 : -0.65, 0, i & 2 ? 0.4 : -0.4];
    center.forEach((x, j) => data.writeFloatLE(x, 180 + 12 * i + 4 * j));
    // Logit +7, red SH DC +2, green/blue -2, identity, log scales -1,-2,-2.
    const packed = [0x4700, 0x4000, 0xc000, 0xc000, 0x3c00, 0, 0, 0, 0xbc00, 0xc000, 0xc000, 0];
    packed.forEach((x, j) => data.writeUInt16LE(x, 228 + 24 * i + 2 * j));
  }
  return data;
}
