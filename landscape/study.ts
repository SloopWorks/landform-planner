import type { Grid, Road, Building, Soil, SoilComponent, Ring, Source } from "./types.ts";
import soilStudy from "./soil-study.json" with { type: "json" };
import type { Evidence, Patch } from "./model.ts";

interface StudyAsset {
  examples: Patch[];
  units: Soil[];
  roads: Road[];
  buildings: Building[];
  reference: Ring;
  rgbn: string;
  wc: string;
  chm: string;
  cloud: string;
  canopyFt: string;
  highVegPct: string;
  count: string;
}
const origin = { left: 1051.24, top: 481.02, width: 2010, height: 1620 };
// Only paired with the matching Transou geometry. scripts/refresh-soil-study.mjs
// checks the publication and every primary horizon before saving this table.
// JSON imports infer number[] instead of a fixed [low, high] tuple.
const profiles = soilStudy as unknown as Record<string, { key: string; components: SoilComponent[] }>;
const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const words = (s: string) => new Uint16Array(bytes(s).buffer);
export const studySources: Source[] = [
  {
    label: "NC Phase 4 LiDAR",
    date: "2016–17",
    url: "https://www.fisheries.noaa.gov/inport/item/62362",
    credit: "NC Emergency Management, NCDOT and USGS via NOAA OCM",
    detail:
      "32,000 samples from 7,359,313 classified returns. A 10 ft cell needs at least three tall returns and 25% tall-class support to show its 95th-percentile canopy. Roof clusters from 5 ft cells are approximate.",
  },
  {
    label: "NC OneMap photo traces",
    date: "2026 · exposure day unverified",
    url: "https://services.nconemap.gov/secure/rest/services/Imagery/Orthoimagery_Latest/ImageServer",
    credit: "NC CGIA and NC 911 Board",
    detail:
      "Seven interpreted outlines and three approximate road axes. Verify current material, use and extent.",
  },
  {
    label: "NC OneMap four-band analysis",
    date: "2026 · exposure day unverified",
    url: "https://services.nconemap.gov/secure/rest/services/Imagery/Orthoimagery_20242027_analysis/ImageServer/info/iteminfo",
    credit: "NC CGIA and NC 911 Board",
    detail:
      "Red, green, blue and near-infrared intensities sampled at about 5.24 ft. Display imagery uses a separate export of the same tiles.",
  },
  {
    label: "ESA WorldCover",
    date: "2021",
    url: "https://esa-worldcover.org/en/data-access",
    credit:
      "© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium",
    detail: "10 m classes, clipped and resampled. CC BY 4.0.",
  },
  {
    label: "CHMv2",
    date: "17 Mar 2019 imagery",
    url: "https://registry.opendata.aws/dataforgood-fb-forestsv2/",
    credit:
      "Meta and World Resources Institute (2026). Version 2 High Resolution Canopy Height Maps. Source imagery for CHM © 2016 Vantor.",
    detail: "Accessed 19 Dec 2026 UTC. Clipped and resampled to 3 ft. CC BY 4.0.",
  },
  {
    label: "CC BY 4.0",
    url: "https://creativecommons.org/licenses/by/4.0/",
    credit: "License for WorldCover and CHMv2",
  },
];
export function decodeStudy(d: StudyAsset): Evidence {
  const canopy = words(d.canopyFt),
    support = words(d.highVegPct),
    counts = words(d.count);
  const sample = (values: Grid["values"], columns: number, rows: number): Grid => ({
    ...origin,
    columns,
    rows,
    values,
  });
  const lidar = sample(
    Float32Array.from(canopy, (h, i) => (!counts[i] || h === 65535 ? NaN : support[i] >= 25 ? h / 10 : 0)),
    201,
    162,
  );
  const points = Float32Array.from(words(d.cloud), (v, i) =>
    i % 4 === 3 ? v : v / 10 + [origin.left, origin.top, 800][i % 4],
  );
  return {
    lidar,
    photo: { ...origin, columns: 384, rows: 309, rgbn: bytes(d.rgbn) },
    returns: sample(Float32Array.from(counts), 201, 162),
    points,
    reference: d.reference,
    examples: d.examples,
    cover: {
      canopy: sample(
        Float32Array.from(bytes(d.chm), (v) => v / 0.3048),
        670,
        540,
      ),
      classes: sample(bytes(d.wc), 61, 49),
      buildings: d.buildings,
      roads: d.roads,
      sources: studySources,
      notes: [
        "The survey and imagery have different dates. Crowns illustrate heights, not individual trees.",
      ],
    },
    soils: {
      units: d.units.map((unit) => {
        const profile = profiles[unit.symbol];
        if (!profile?.components?.length) return unit;
        const first = profile.components[0];
        const restrictionCm = first.restrictions.find((r) => r.depthCm !== null)?.depthCm ?? null;
        return { ...unit, ...profile, horizons: first.horizons, restrictionCm };
      }),
      zones: [],
      sources: [
        {
          label: "USDA NRCS SSURGO",
          date: "NC067 v28 • 2026",
          url: "https://www.nrcs.usda.gov/resources/data-and-reports/soil-survey-geographic-database-ssurgo",
          credit: "USDA Natural Resources Conservation Service",
          detail:
            "Representative soil profiles and reported ranges. Component shares apply across the map unit. Individual locations and actual layer depths require field checks.",
        },
      ],
      notes: ["No regulatory flood layer in this saved survey. Check local flood maps."],
    },
  };
}
let cached: Promise<Evidence> | undefined;
export function loadStudy(): Promise<Evidence> {
  return (cached ??= new Promise<Evidence>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "assets/transou-landscape.js";
    script.onload = () => {
      try {
        resolve(decodeStudy((window as unknown as { LandformStudyData: StudyAsset }).LandformStudyData));
      } catch (err) {
        reject(err);
      }
    };
    script.onerror = () => reject(new Error("The saved survey could not be opened."));
    document.head.append(script);
  }).catch((err) => {
    cached = undefined;
    throw err;
  }));
}
