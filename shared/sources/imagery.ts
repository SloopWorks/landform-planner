import { z } from "zod";

// A product may have multiple deliveries. Host bindings stay in the Worker.
// This registry grants only temporary display or the named local analysis.
// It never grants permission to replace a project's saved photograph.
const key = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/);
const label = z.string().trim().min(1).max(200);
export const imageryRegions = [
  "us", "conus", "nc", "ct", "dc", "ky", "or", "in", "ma",
  "nh", "vt", "tx-brazos", "tx-smith", "es-ib",
  "nb-2014", "nb-2015", "nb-2016", "nb-2017", "nb-2021", "nb-2023", "nb-2025",
  "on-drape", "on-swoop", "on-scoop", "on-coop", "on-nwoop", "on-algonquin", "nz-dunedin",
] as const;

const descriptor = z
  .strictObject({
    id: key,
    product: key,
    label,
    recipient: label,
    region: z.enum(imageryRegions),
    operation: z.enum(["display", "analysis"]),
    native: z.number().min(0.05).max(10).nullable(),
    start: z.iso.date().nullable(),
    end: z.iso.date().nullable(),
    season: label,
    // Some editions declare channel fill outside of the response TIFF.
    channelFill: z.literal(0).optional(),
    credit: label,
    acknowledgement: z.string().trim().min(1).max(512).optional(),
    enabled: z.boolean(),
    version: z.literal(1),
    destinations: z.tuple([]),
  })
  .refine((d) =>
    d.start === null ? d.end === null : d.end !== null && d.end >= d.start,
  );
export type ImageryDelivery = Readonly<z.infer<typeof descriptor>>;

export function defineImagery(inputs: readonly ImageryDelivery[]) {
  const all = new Map<string, ImageryDelivery>();
  for (const input of inputs) {
    const d = descriptor.parse(input);
    if (all.has(d.id)) throw Error("Duplicate imagery delivery.");
    Object.freeze(d.destinations);
    all.set(d.id, Object.freeze(d));
  }
  return {
    get(id: string) {
      const d = all.get(id);
      return d?.enabled ? d : undefined;
    },
    list: Object.freeze([...all.values()]),
  };
}

const base = {
  enabled: true,
  version: 1,
  operation: "display",
  destinations: [] as [],
} as const;
const naip = {
  ...base,
  product: "usda-naip",
  native: null,
  start: null,
  end: null,
  season: "Growing season program. Local vegetation stage unknown.",
};
const foot = 1200 / 3937; // US survey foot in metres, for these specific releases.
const nc = {
  ...base,
  product: "nc-onemap-ortho",
  region: "nc",
  native: foot / 2,
  recipient: "NC OneMap",
  credit: "NC OneMap · NC CGIA and NC 911 Board",
  season: "Winter to early spring program. Check the local flight.",
  start: "2024-01-01",
  end: "2027-12-31",
} as const;
const ct = {
  ...base,
  region: "ct",
  native: foot / 4,
  recipient: "CT ECO at UConn",
  season: "Spring, leaf-off program",
} as const;

const vt = {
  ...base,
  region: "vt",
  recipient: "Vermont Center for Geographic Information",
  credit: "Vermont Center for Geographic Information · Sanborn Map Company",
  season: "Spring. Leaf cover varies.",
} as const;
const tx = {
  ...base,
  recipient: "Texas Geographic Information Office",
  native: 0.1524,
  season: "Winter, leaf-off program",
} as const;
const ontario = {
  ...base,
  recipient: "Geospatial Ontario",
  native: 0.16,
  credit:
    "© King's Printer for Ontario, 2024 · Contains information licensed under the Open Government Licence – Ontario.",
  season: "Spring, leaf-off or low leaf cover",
} as const;

const programs = {
  "on-drape": "Eastern Ontario · DRAPE",
  "on-swoop": "Southwest Ontario · SWOOP",
  "on-scoop": "South Central Ontario · SCOOP",
  "on-coop": "Central Ontario · COOP",
  "on-nwoop": "Northwest Ontario · NWOOP",
  "on-algonquin": "Ontario · Algonquin",
};

// Keep the program year distinct from the last day of a multi-year flight.
function ontarioEdition(
  region: keyof typeof programs,
  start: string,
  end: string,
  native: 0.16 | 0.2,
  season: string = ontario.season,
  channelFill?: 0,
): ImageryDelivery {
  const year = start.slice(0, 4);
  const id = region + "-" + year;
  const label = programs[region] + " " + year + (end.startsWith(year) ? "" : "–" + end.slice(2, 4));
  return { ...ontario, id, product: id, region, label, native, start, end, season, channelFill };
}

export const ontarioCredit = ontario.credit;
export const newBrunswickCredit =
  "Service New Brunswick · Contains information licensed under the Open Government Licence – New Brunswick.";

function newBrunswick(year: 2014 | 2015 | 2016 | 2017 | 2021 | 2023 | 2025): ImageryDelivery {
  const id = `nb-${year}` as const;
  return {
    ...base, id, region: id, native: year === 2025 ? 0.15 : 0.075,
    product: "geonb-ortho", label: "New Brunswick · " + year,
    recipient: "Service New Brunswick", credit: newBrunswickCredit,
    start: year + "-01-01", end: year + "-12-31",
    season: "Acquisition year only. Day and leaf stage unknown.",
  };
}

const registry = defineImagery([
  {
    ...naip,
    id: "usgs-naip",
    region: "us",
    label: "NAIP · The National Map",
    recipient: "USGS",
    credit: "USDA NAIP · USGS The National Map",
    acknowledgement: "Map services and data available from U.S. Geological Survey, National Geospatial Program.",
  },
  {
    ...naip,
    id: "fpac-naip",
    region: "conus",
    label: "NAIP · USDA",
    recipient: "USDA FPAC",
    credit: "USDA NAIP · Farm Production and Conservation",
  },
  {
    ...base,
    id: "es-ib-2023",
    product: "es-ib-2023",
    region: "es-ib",
    label: "Balearic Islands · 2023",
    recipient: "IDEIB",
    credit: "Institut Cartogràfic i Geogràfic de les Illes Balears · Orto 2023 · www.icgib.org · CC BY 4.0 · cropped and reprojected",
    // The finer 0.15 m orthophoto output cannot restore unsampled detail.
    native: 0.18,
    season: "Spring. Flight sampling 0.18 m on a 0.15 m orthophoto grid. Local day unknown.",
    start: "2023-03-29",
    end: "2023-05-09",
  },
  { ...nc, id: "nc-2024", label: "NC OneMap · 2024–27" },
  {
    ...nc,
    id: "nc-2020",
    label: "NC OneMap · 2020–23",
    start: "2020-01-01",
    end: "2023-12-31",
  },
  {
    ...nc,
    id: "nc-rgbn",
    label: "NC OneMap · 2024–27 four-band",
    operation: "analysis",
  },
  {
    ...ct,
    id: "ct-2023",
    product: "ct-eco-ortho-2023",
    label: "Connecticut · 2023",
    start: "2023-03-27",
    end: "2023-04-13",
    credit: "CT ECO · UConn, CT GIS Office and Dewberry Engineers, Inc.",
  },
  {
    ...ct,
    id: "ct-2016",
    product: "ct-eco-ortho-2016",
    label: "Connecticut · 2016",
    start: "2016-03-12",
    end: "2016-04-16",
    credit: "CT ECO · Capitol Region Council of Governments and Sanborn",
  },
  {
    ...base,
    id: "dc-2025",
    product: "dc-ortho-2025",
    region: "dc",
    label: "District of Columbia · 2025",
    recipient: "DC GIS",
    native: 0.08,
    start: "2025-03-27",
    end: "2025-03-27",
    season: "Spring",
    credit:
      "District of Columbia Office of the Chief Technology Officer · Ortho 2025 · cropped and reprojected · CC BY 4.0",
  },
  {
    ...base,
    id: "ky-2022",
    product: "kyfromabove-phase-3",
    region: "ky",
    label: "Kentucky · Phase 3",
    recipient: "Kentucky Division of Geographic Information",
    native: foot / 4,
    start: "2022-01-01",
    end: "2024-12-31",
    season: "Leaf-off program. Flight day unknown.",
    credit:
      "Kentucky Division of Geographic Information · KyFromAbove Phase 3 · cropped and reprojected",
  },
  {
    ...base,
    id: "or-2024",
    product: "or-osip-2024",
    region: "or",
    label: "Oregon · OSIP 2024",
    recipient: "Oregon Explorer",
    native: 0.3048,
    start: "2024-06-01",
    end: "2024-08-31",
    season: "Summer",
    credit:
      "Oregon Statewide Imagery Program · Oregon Imagery Framework Implementation Team · Surdex",
  },
  {
    ...base,
    id: "in-current",
    product: "in-igio-ortho",
    region: "in",
    label: "Indiana · Current orthoimagery",
    recipient: "Indiana Geographic Information Office via ArcGIS",
    native: null,
    start: "2022-01-01",
    end: "2026-12-31",
    season: "Leaf-off program. Check the tile year.",
    credit: "Indiana Geographic Information Office · CC0",
  },
  {
    ...base,
    id: "nh-2021",
    product: "nh-granit-ortho-2021",
    region: "nh",
    label: "New Hampshire · 2021–22",
    recipient: "NH GRANIT at UNH",
    native: foot / 2,
    start: "2021-04-09",
    end: "2022-05-09",
    season: "Spring flights in 2021 and 2022",
    credit: "NH GRANIT · University of New Hampshire",
  },
  {
    ...vt,
    id: "vt-2023",
    product: "vt-vcgi-ortho-2023",
    label: "Vermont · 2023 project areas",
    native: 0.15,
    start: "2023-04-13",
    end: "2023-05-07",
  },
  {
    ...vt,
    id: "vt-2024",
    product: "vt-vcgi-ortho-2024",
    label: "Vermont · 2024",
    native: 0.3,
    start: "2024-04-16",
    end: "2024-06-01",
  },
  {
    ...tx,
    id: "tx-brazos-2019",
    product: "tx-stratmap-brazos-2019",
    region: "tx-brazos",
    label: "Brazos · January 2019",
    start: "2019-01-01",
    end: "2019-01-31",
    credit: "TxGIO StratMap · CAPCOG · Fugro",
    acknowledgement: "TxGIO, Brazos 9-1-1, Brazos Central Appraisal District, CAPCOG, cities of Austin, Bastrop, Bee Cave, Bryan, Burnet, College Station, Round Rock and West Lake Hills, Hays and Travis counties, Texas A&M University and Texas Municipal Power Agency.",
  },
  {
    ...tx,
    id: "tx-smith-2016",
    product: "tx-stratmap-smith-2016",
    region: "tx-smith",
    label: "Smith County · January 2016",
    start: "2016-01-01",
    end: "2016-01-31",
    credit: "TxGIO StratMap · Smith County · Surdex",
    acknowledgement: "TxGIO, City of Tyler, Smith County, Smith County 9-1-1 and Smith County Appraisal District.",
  },
  ...([2025, 2023, 2021, 2017, 2016, 2015, 2014] as const).map(newBrunswick),
  // The 2023–27 service declares zero as NoData in every channel. Older
  // releases have separate metadata and do not inherit that declaration.
  ontarioEdition("on-swoop", "2025-03-13", "2025-11-24", 0.16,
    "March 13 to May 10 and November 24, 2025. Leaf-off or low leaf cover.", 0),
  ontarioEdition("on-drape", "2024-03-12", "2024-05-31", 0.16, ontario.season, 0),
  ontarioEdition("on-scoop", "2023-04-08", "2024-04-24", 0.16,
    "April 8 to May 20 and October 23 to November 3, 2023. Also April 24, 2024.", 0),
  ontarioEdition("on-nwoop", "2022-05-15", "2022-11-02", 0.2,
    "Spring to autumn. Local leaf stage unknown."),
  ontarioEdition("on-coop", "2021-04-02", "2021-06-01", 0.2),
  ontarioEdition("on-swoop", "2020-03-07", "2020-05-20", 0.16),
  ontarioEdition("on-drape", "2019-04-25", "2020-05-22", 0.16,
    "Spring flights in 2019 and 2020. Some leaf-on photography."),
  ontarioEdition("on-scoop", "2018-03-22", "2019-05-27", 0.16,
    "March 22 to May 23, 2018 and May 6 to May 27, 2019."),
  ontarioEdition("on-nwoop", "2017-05-07", "2017-05-19", 0.2),
  ontarioEdition("on-coop", "2016-05-06", "2016-06-10", 0.2),
  ontarioEdition("on-swoop", "2015-04-12", "2015-05-23", 0.2),
  ontarioEdition("on-algonquin", "2015-05-06", "2015-05-14", 0.2),
  ontarioEdition("on-drape", "2014-04-28", "2014-06-07", 0.2),
  ontarioEdition("on-scoop", "2013-04-26", "2013-05-08", 0.2,
    "Spring leaf-off. Source records differ by one day on the end of the campaign."),
  {
    ...base,
    id: "nz-dunedin-2024",
    product: "nz-dcc-urban-2024",
    region: "nz-dunedin",
    label: "Dunedin · Urban 2023–24",
    recipient: "Dunedin City Council",
    native: 0.1,
    start: "2023-10-25",
    end: "2024-02-18",
    season: "Spring to summer",
    credit: "Dunedin City Council and Otago Regional Council · CC BY 4.0",
    enabled: false,
  },
  {
    ...base,
    id: "massgis-2025",
    product: "massgis-ortho-2025",
    region: "ma",
    label: "MassGIS · 2025",
    recipient: "MassGIS",
    native: null,
    start: "2025-01-01",
    end: "2025-12-31",
    season: "Check individual tiles",
    credit: "MassGIS · Commonwealth of Massachusetts EOTSS",
    enabled: false,
  },
]);
export const imageryDeliveries = registry.list;
export const imagerySource = registry.get;

// Hosted approval is separate from a registry entry and a Worker binding.
// Only the initial USGS lookup may run automatically. A regional delivery
// needs a named search after the user reviews the recipient and extent.
const hostedDeliveries = new Set([
  "usgs-naip", "fpac-naip",
  "es-ib-2023",
  "nc-2024", "nc-2020", "nc-rgbn",
  "ct-2023", "ct-2016", "dc-2025", "ky-2022", "or-2024", "in-current",
  "nh-2021", "vt-2023", "vt-2024", "tx-brazos-2019", "tx-smith-2016",
  "nb-2025", "nb-2023", "nb-2021", "nb-2017", "nb-2016", "nb-2015", "nb-2014",
  "on-swoop-2025", "on-drape-2024", "on-scoop-2023", "on-nwoop-2022",
  "on-coop-2021", "on-swoop-2020", "on-drape-2019", "on-scoop-2018",
  "on-nwoop-2017", "on-coop-2016", "on-swoop-2015", "on-algonquin-2015",
  "on-drape-2014", "on-scoop-2013",
]);

export function hostedAerial(id: string): boolean {
  return hostedDeliveries.has(id);
}
