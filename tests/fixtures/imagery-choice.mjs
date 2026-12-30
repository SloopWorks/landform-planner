import { chooseImagery } from "../../landscape/imagery-choice.ts";

// Exercise the production selector with this sample as the entire study.
export function observationMatches(item, index, preference) {
  const inside = new Uint8Array(item.rgba.length / 4);
  inside[index] = 1;
  return chooseImagery([item], inside, preference).source[index] === 0;
}
