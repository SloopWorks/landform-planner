import { maxGaussianBytes, parseGaussian } from "../shared/gaussian.ts";
export { half, maxGaussianBytes, type GaussianView } from "../shared/gaussian.ts";

export async function readGaussian(file: File) {
  if (!/\.lfgauss$/i.test(file.name) || !file.size || file.size > maxGaussianBytes)
    throw Error("Open a private .lfgauss file with up to 500,000 Gaussians.");
  return parseGaussian(await file.arrayBuffer());
}
