// LFGAUSS1 is a separate local appearance file. No survey, location,
// georeferencing, embedded media or project fields are accepted.
const header = 20;
const cameraBytes = 80;
export const maxGaussianBytes = header + 5000 * cameraBytes + 500000 * 36;
type Triple = [number, number, number];
interface GaussianStation {
  eye: Triple;
  forward: Triple;
  right: Triple;
  lens: [number, number, number, number, number, number];
  depth: number;
  seconds?: number;
}
export interface GaussianView {
  count: number;
  span: number;
  stations: GaussianStation[];
  start: number;
  gaussian: Uint8Array;
  bytes: Uint8Array; // Only centers and RGB for fallback point display.
}

let table: Float32Array | undefined;
export function half(bits: number) {
  if (!table) {
    table = new Float32Array(65536);
    for (let i = 0; i < 65536; i++) {
      const exponent = (i >> 10) & 31,
        fraction = i & 1023;
      const value =
        exponent === 31
          ? fraction
            ? NaN
            : Infinity
          : exponent === 0
            ? fraction * 2 ** -24
            : (1 + fraction / 1024) * 2 ** (exponent - 15);
      table[i] = i & 32768 ? -value : value;
    }
  }
  return table[bits];
}

const fail = () => {
  throw Error("Choose an intact .lfgauss view exported from Site capture.");
};
function camera(data: DataView, offset: number): GaussianStation {
  const f = (j: number) => data.getFloat32(offset + j * 4, true);
  const vector = (j: number): Triple => [f(j), f(j + 1), f(j + 2)];
  for (let j = 0; j < 20; j++) if (!(Math.abs(f(j)) < 1e6)) fail();
  const eye = vector(0),
    right = vector(3),
    up = vector(6),
    back = vector(9);
  // Check an orthonormal, right-handed basis, including reflected cameras.
  if (
    [right, up, back].some((v) => Math.abs(Math.hypot(...v) - 1) > 0.001) ||
    Math.abs(right[0] * up[0] + right[1] * up[1] + right[2] * up[2]) > 0.001 ||
    Math.hypot(
      right[1] * up[2] - right[2] * up[1] - back[0],
      right[2] * up[0] - right[0] * up[2] - back[1],
      right[0] * up[1] - right[1] * up[0] - back[2],
    ) > 0.001
  )
    fail();
  const fx = f(12),
    fy = f(13),
    cx = f(14),
    cy = f(15),
    width = f(16),
    height = f(17);
  const depth = f(18),
    time = f(19);
  if (
    width < 1 ||
    height < 1 ||
    width > 32768 ||
    height > 32768 ||
    fx < 0.01 * width ||
    fy < 0.01 * height ||
    fx > 100 * width ||
    fy > 100 * height ||
    cx <= 0 ||
    cx >= width ||
    cy <= 0 ||
    cy >= height ||
    depth <= 0 ||
    (time !== -1 && time < 0)
  )
    fail();
  return {
    eye,
    right,
    forward: [-back[0], -back[1], -back[2]],
    lens: [fx, fy, cx, cy, width, height],
    depth,
    ...(time < 0 ? {} : { seconds: time }),
  };
}

export function parseGaussian(buffer: ArrayBuffer): GaussianView {
  if (buffer.byteLength < header || buffer.byteLength > maxGaussianBytes) fail();
  const data = new DataView(buffer);
  if (String.fromCharCode(...new Uint8Array(buffer, 0, 8)) !== "LFGAUSS1") fail();
  const count = data.getUint32(8, true),
    views = data.getUint32(12, true),
    start = data.getUint32(16, true);
  const offset = header + views * cameraBytes;
  if (
    count < 1 ||
    count > 500000 ||
    views < 1 ||
    views > 5000 ||
    start >= views ||
    buffer.byteLength !== offset + 36 * count
  )
    fail();
  const stations = Array.from({ length: views }, (_, i) => camera(data, header + i * cameraBytes));
  const initial = stations[start];
  if (
    Math.hypot(initial.eye[0], initial.eye[1], initial.eye[2] - 3.2) > 0.001 ||
    Math.abs(initial.depth - 3.2) > 0.001 ||
    initial.forward[2] > -0.999 ||
    initial.right[0] < 0.999
  )
    fail();
  const bytes = new Uint8Array(count * 15);
  bytes.set(new Uint8Array(buffer, offset, count * 12));
  const detail = offset + count * 12;
  for (let i = 0; i < count; i++) {
    let length2 = 0;
    for (let j = 0; j < 3; j++) if (!(Math.abs(data.getFloat32(offset + 12 * i + 4 * j, true)) < 1e6)) fail();
    for (let j = 0; j < 12; j++) {
      const value = half(data.getUint16(detail + 24 * i + 2 * j, true));
      if (!Number.isFinite(value) || (j >= 8 && Math.abs(value) > 40) || (j === 11 && value !== 0)) fail();
      if (j >= 4 && j < 8) length2 += value * value;
      if (j >= 1 && j <= 3)
        bytes[count * 12 + 3 * i + j - 1] = Math.round(
          255 * Math.min(1, Math.max(0, 0.5 + 0.28209479177387814 * value)),
        );
    }
    if (Math.abs(length2 - 1) > 0.003) fail();
  }
  // Framing the area of interest avoids outlying background centers
  // shrinking the inspection subject to a point on the miniature.
  return {
    count,
    span: 8,
    start,
    stations,
    bytes,
    gaussian: new Uint8Array(buffer, offset),
  };
}
