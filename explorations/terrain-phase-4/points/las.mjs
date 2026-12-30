// Synthetic LAS 1.4 only. Layout per ASPRS R15, sections 2 and 3.
// No generic CRS parser or transformation. The fixture uses one exact fictional frame.
export const frame = Object.freeze({
  horizontal: "Lab plane",
  vertical: "Lab orthometric",
  axes: "ENU",
  geoid: "Lab G1",
  epoch: 2020,
  survey: "Test strip 2024-04-30",
  xy: "m",
  z: "m",
});
const origin = [6_000_000, 2_500_000, 0]; // easting, northing, height in metres
const header = 375,
  vlr = 54,
  stride = 30,
  maxCount = 4096;
const keys = ["x", "y", "z"];

export function metres(unit) {
  if (unit === "m") return 1;
  if (unit === "us-ft") return 1200 / 3937;
  if (unit === "ft") return 0.3048;
  throw new Error("Unsupported unit");
}

function profile(ref) {
  for (const key of ["horizontal", "vertical", "axes", "geoid", "epoch", "survey"]) {
    if (ref?.[key] !== frame[key]) throw new Error("Unsupported reference: " + key);
  }
  const h = metres(ref.xy),
    v = metres(ref.z);
  const wkt = Buffer.from(
    'COMPD_CS["Lab ENU",PROJCS["Lab plane",GEOGCS["Lab globe",DATUM["Lab",' +
      'SPHEROID["Lab sphere",6371000,0]],PRIMEM["Lab meridian",0],UNIT["degree",0.0174532925199433]],' +
      'PROJECTION["Mercator_1SP"],PARAMETER["central_meridian",0],PARAMETER["scale_factor",1],' +
      'PARAMETER["false_easting",0],PARAMETER["false_northing",0],' +
      `UNIT["${ref.xy}",${h}],AXIS["East",EAST],AXIS["North",NORTH]],` +
      `VERT_CS["Lab orthometric",VERT_DATUM["Lab G1",2005],UNIT["${ref.z}",${v}],AXIS["Height",UP]]]\0`,
  );
  return { wkt, units: [h, h, v] };
}

function bounds() {
  return [-Infinity, Infinity, -Infinity, Infinity, -Infinity, Infinity];
}

function extend(box, axis, value) {
  const i = axis * 2;
  box[i] = Math.max(box[i], value);
  box[i + 1] = Math.min(box[i + 1], value);
}

// The writer takes local east, north and height in metres. The offsets deliberately
// put the LAS integer origin inside the scene, exercising both signs.
export function encode(points, { reference = frame, scale = [0.001, 0.001, 0.001] } = {}) {
  if (!points.length || points.length > maxCount) throw new Error("Point budget");
  const { wkt, units } = profile(reference);
  const offset = [origin[0] + 3, origin[1] + 4, 31].map((m, i) => m / units[i]);
  const start = header + vlr + wkt.length;
  const b = Buffer.alloc(start + stride * points.length);
  b.write("LASF");
  b.writeUInt16LE(16, 6); // WKT flag, GPS week time
  b[24] = 1;
  b[25] = 4;
  b.write("TEST", 26);
  b.write("Landform synthetic lab", 58);
  b.writeUInt16LE(121, 90);
  b.writeUInt16LE(2024, 92);
  b.writeUInt16LE(header, 94);
  b.writeUInt32LE(start, 96);
  b.writeUInt32LE(1, 100);
  b[104] = 6;
  b.writeUInt16LE(stride, 105);
  b.writeBigUInt64LE(BigInt(points.length), 247);
  b.writeBigUInt64LE(BigInt(points.length), 255);
  b.write("LASF_Projection", header + 2);
  b.writeUInt16LE(2112, header + 18);
  b.writeUInt16LE(wkt.length, header + 20);
  wkt.copy(b, header + vlr);
  for (let i = 0; i < 3; i++) {
    b.writeDoubleLE(scale[i], 131 + 8 * i);
    b.writeDoubleLE(offset[i], 155 + 8 * i);
  }
  const box = bounds();
  points.forEach((point, n) => {
    const p = start + n * stride;
    keys.forEach((key, i) => {
      const value = (point[key] + origin[i]) / units[i];
      const raw = Math.round((value - offset[i]) / scale[i]);
      b.writeInt32LE(raw, p + i * 4);
      extend(box, i, raw * scale[i] + offset[i]);
    });
    b[p + 14] = 0x11; // one return per pulse
    b[p + 15] = point.flags ?? 0;
    b[p + 16] = point.classification;
    b[p + 17] = point.id ?? 0;
    b.writeDoubleLE(1000 + n / 1000, p + 22);
  });
  box.forEach((value, i) => b.writeDoubleLE(value, 179 + i * 8));
  return b;
}

// The visitor stages observations locally. Publish only after final extent validation succeeds.
export function decode(b, reference, visit, signal) {
  signal?.throwIfAborted();
  const { units, wkt } = profile(reference);
  const start = header + vlr + wkt.length;
  if (
    !Buffer.isBuffer(b) ||
    b.length < header + vlr ||
    b.length > 128 * 1024 ||
    !b.subarray(0, 4).equals(Buffer.from("LASF")) ||
    b[24] !== 1 ||
    b[25] !== 4 ||
    b.readUInt16LE(6) !== 16 ||
    b.readUInt16LE(94) !== header ||
    b.readUInt32LE(100) !== 1 ||
    b[104] !== 6 ||
    b.readUInt16LE(105) !== stride ||
    b.subarray(107, 131).some(Boolean) ||
    b.subarray(227, 247).some(Boolean)
  ) {
    throw new Error("Unsupported LAS layout or size");
  }
  if (
    b.readUInt32LE(96) !== start ||
    b.readUInt16LE(header) !== 0 ||
    !b.subarray(header + 2, header + 18).equals(Buffer.from("LASF_Projection\0")) ||
    b.readUInt16LE(header + 18) !== 2112 ||
    b.readUInt16LE(header + 20) !== wkt.length ||
    !b.subarray(header + vlr, start).equals(wkt)
  )
    throw new Error("Unexpected WKT");
  const count = b.readBigUInt64LE(247);
  if (
    !count ||
    count > BigInt(maxCount) ||
    count !== b.readBigUInt64LE(255) ||
    b.subarray(263, header).some(Boolean) ||
    b.length !== start + Number(count) * stride
  ) {
    throw new Error("Invalid LAS count or length");
  }
  const scale = keys.map((_, i) => b.readDoubleLE(131 + 8 * i));
  const offset = keys.map((_, i) => b.readDoubleLE(155 + 8 * i));
  if (scale.some((s, i) => !(s > 0 && s * units[i] <= 0.005)) || !offset.every(Number.isFinite))
    throw new Error("Invalid scale or offset");

  const box = bounds();
  for (let p = start; p < b.length; p += stride) {
    signal?.throwIfAborted();
    if (b[p + 14] !== 0x11) throw new Error("Unsupported return layout");
    const [x, y, z] = keys.map((_, i) => {
      const value = b.readInt32LE(p + i * 4) * scale[i] + offset[i];
      const local = value * units[i] - origin[i];
      if (!Number.isFinite(local)) throw new Error("Invalid coordinate");
      extend(box, i, value);
      return local;
    });
    visit({ x, y, z, flags: b[p + 15], classification: b[p + 16], id: b[p + 17] });
  }
  signal?.throwIfAborted();
  if (box.some((value, i) => b.readDoubleLE(179 + i * 8) !== value)) {
    throw new Error("Header bounds mismatch");
  }
}
