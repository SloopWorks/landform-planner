import type { Report } from "./vision-contract.ts";
export const example: Report = {
  version: 1,
  digest: "92af4c5e1092fe67df5c1b50a36fed46423837c1adb2dfb5a03071690fd624c6",
  engine: "Codex",
  model: "gpt-6.3-astra",
  created: "2026-12-19T07:46:30.964Z",
  prediction: {
    summary:
      "Cultivated strips occupy the north-central area. Roads, parking, roofs and recreation grounds dominate the west, while woodland covers much of the east and south. A possible pond lies within the southern wooded valley. Field priorities are to trace runoff from developed and cultivated surfaces, check wet valley soils and establish whether visible low areas connect to channels.",
    labels: [
      {
        id: 1,
        code: 50,
      },
      {
        id: 4,
        code: 40,
      },
      {
        id: 7,
        code: 10,
      },
      {
        id: 8,
        code: 10,
      },
      {
        id: 9,
        code: 40,
      },
      {
        id: 11,
        code: 30,
      },
      {
        id: 15,
        code: 50,
      },
      {
        id: 19,
        code: 40,
      },
      {
        id: 21,
        code: 40,
      },
      {
        id: 24,
        code: 10,
      },
      {
        id: 27,
        code: 10,
      },
      {
        id: 30,
        code: 40,
      },
      {
        id: 31,
        code: 40,
      },
      {
        id: 32,
        code: 40,
      },
      {
        id: 33,
        code: 40,
      },
      {
        id: 35,
        code: 10,
      },
      {
        id: 36,
        code: 10,
      },
      {
        id: 37,
        code: 30,
      },
      {
        id: 43,
        code: 40,
      },
      {
        id: 44,
        code: 40,
      },
      {
        id: 45,
        code: 40,
      },
      {
        id: 47,
        code: 10,
      },
      {
        id: 48,
        code: 10,
      },
      {
        id: 52,
        code: 50,
      },
      {
        id: 56,
        code: 40,
      },
      {
        id: 58,
        code: 10,
      },
      {
        id: 60,
        code: 10,
      },
      {
        id: 62,
        code: 60,
      },
      {
        id: 64,
        code: 60,
      },
      {
        id: 70,
        code: 10,
      },
      {
        id: 71,
        code: 10,
      },
      {
        id: 72,
        code: 10,
      },
      {
        id: 76,
        code: 60,
      },
      {
        id: 82,
        code: 10,
      },
      {
        id: 83,
        code: 10,
      },
      {
        id: 84,
        code: 10,
      },
      {
        id: 88,
        code: 60,
      },
      {
        id: 90,
        code: 10,
      },
      {
        id: 91,
        code: 10,
      },
      {
        id: 92,
        code: 10,
      },
      {
        id: 93,
        code: 10,
      },
      {
        id: 94,
        code: 10,
      },
      {
        id: 95,
        code: 10,
      },
      {
        id: 96,
        code: 10,
      },
      {
        id: 99,
        code: 50,
      },
      {
        id: 103,
        code: 10,
      },
      {
        id: 104,
        code: 10,
      },
      {
        id: 106,
        code: 80,
      },
      {
        id: 107,
        code: 10,
      },
      {
        id: 108,
        code: 10,
      },
      {
        id: 110,
        code: 30,
      },
      {
        id: 116,
        code: 10,
      },
      {
        id: 117,
        code: 10,
      },
      {
        id: 118,
        code: 10,
      },
      {
        id: 119,
        code: 10,
      },
      {
        id: 120,
        code: 10,
      },
    ],
    checks: [
      {
        id: 104,
        topic: "Drainage",
        evidence:
          "Wooded ground immediately west of the apparent pond occupies a nearly level valley bottom with high relative wetness (9.8). The soil map indicates well-drained sandy clay loam, and drainage coverage is incomplete at this edge.",
        verify:
          "Look beneath the canopy for a defined channel, standing water, sediment deposits and signs of flow toward or away from the pond. Trace any inflow beyond the coverage edge.",
      },
      {
        id: 106,
        topic: "Cover",
        evidence:
          "A smooth, dark patch with a distinct wooded margin resembles open water. Historical cover indicates trees, while reported canopy height is zero and relative wetness is modest.",
        verify:
          "Confirm whether the patch is open water, shaded ground or aquatic vegetation. Walk the accessible margin to identify water marks and any visible inlet or outlet.",
      },
      {
        id: 51,
        topic: "Runoff",
        evidence:
          "The parking area and access road meet a lower, partly green area with high relative wetness (8.22). Historical built cover extends over ground that appears partly vegetated. Mapped soil is well drained.",
        verify:
          "Trace runoff from pavement across the verge. Check for curb openings, concentrated flow, sediment and ponding near the recreation grounds.",
      },
      {
        id: 57,
        topic: "Runoff",
        evidence:
          "Curving cultivated strips approach woodland on a 10.45% lower slope with elevated relative wetness (7.72). Historical grass cover differs from the visible field pattern.",
        verify:
          "Walk the ends of the rows and the wooded boundary. Look for rills, deposited soil and evidence that runoff disperses or enters a channel toward the wooded valley near cell 70.",
      },
      {
        id: 60,
        topic: "Soil",
        evidence:
          "Woodland covers a low slope mapped as somewhat poorly drained B/D loam with a representative water table at 38 cm. Relative wetness is only 4.45, and nearby wooded soils are mapped as well drained.",
        verify:
          "Compare soil horizons here and on adjacent higher ground for texture changes, gray colors, mottling and current saturation. Check for surface drainage and seasonal water marks.",
      },
      {
        id: 76,
        topic: "Soil",
        evidence:
          "A broad pale surface beside the ball diamond appears bare and nearly level. Historical cover indicates grass, and mapped well-drained sandy loam may poorly represent a maintained playing surface.",
        verify:
          "Distinguish exposed soil, imported playing material and dormant turf. Examine surface crusting, compaction, changes between horizons and signs of ponding along the lower margin near cell 88.",
      },
    ],
    limits:
      "Center labels are visual interpretations. Dormant grass can resemble bare soil, crop strips can resemble mown grass, and dark water can resemble canopy shadow. Image and historical mapping dates may differ. Canopy values and the uncalibrated vegetation index cannot resolve all mixed surfaces. Relative terrain and wetness indices do not establish flow direction or seasonal saturation. Edge drainage may omit inflow. Soil values describe representative horizons without site test",
  },
};
