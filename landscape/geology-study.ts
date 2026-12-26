// Registered Transou rectangle only. See docs/geology.md for source coordinates and credits.
import type { Geology } from "./geology.ts";

export const studyGeology: Geology = {
  units: [
    {
      mapId: 3810947,
      sourceId: 468,
      name: "Metagraywacke, amphibolite, and kyanite schist",
      source:
        "North Carolina Geological Survey, 1985, Geologic map of North Carolina: North Carolina Geological Survey General Geologic Map, scale 1:500,000.",
      scale: "1:500,000",
      age: "Cambrian to Late Proterozoic",
      ageMa: [1000, 486.85],
      lithology: "amphibolite, metagraywacke, schist, gneiss, minor granitic",
      description:
        "Metagraywacke (biotite gneiss) interlayered and gradational with amphibolite and kyanite schist; minor ultramafic and granitic rock",
      rings: [
        [
          [1051.24, 481.02],
          [3061.24, 481.02],
          [3061.24, 2101.02],
          [1051.24, 2101.02],
          [1051.24, 481.02],
        ],
      ],
      material: "metamorphic · metasedimentary",
      color: "#ba7757",
    },
  ],
  point: {
    xy: [2056.24, 1291.02],
    records: [
      {
        mapId: 2722645,
        sourceId: 133,
        name: "Metagraywacke, Amphibolite, and Kyanite Schist",
        source:
          "Horton, J.D., C.A. San Juan, and D.B. Stoeser. The State Geologic Map Compilation (SGMC) geodatabase of the conterminous United States. doi: 10.3133/ds1052. U.S. Geological Survey Data Series 1052.",
        scale: "Regional",
        age: "Neoproterozoic to Cambrian",
        ageMa: [1000, 485.4],
        lithology: "Major: metagraywacke, Minor: amphibolite, schist, Incidental: granitic, ultramafic",
        description:
          "Metagraywacke (biotite gneiss) interlayered and gradational with amphibolite and kyanite schist; minor ultramafic and granitic rock.",
      },
      {
        mapId: 3810947,
        sourceId: 468,
        name: "Metagraywacke, amphibolite, and kyanite schist",
        source:
          "North Carolina Geological Survey, 1985, Geologic map of North Carolina: North Carolina Geological Survey General Geologic Map, scale 1:500,000.",
        scale: "1:500,000",
        age: "Neoproterozoic to Cambrian",
        ageMa: [1000, 486.85],
        lithology: "amphibolite, metagraywacke, schist, gneiss, minor granitic",
        description:
          "Metagraywacke (biotite gneiss) interlayered and gradational with amphibolite and kyanite schist; minor ultramafic and granitic rock",
      },
      {
        mapId: 4010371,
        sourceId: 502,
        name: "Silty To Clayey Sandy Saprolite",
        source:
          "Howard, A.D., Behling, R.E., Wheeler, W.H., Daniels, R.B., Swadley, W.C., Goldthwait, R.P., Fullerton, D.S., Sevon, W.D., Miller, R.A., compilers; Richmond, G.M., Fullerton, D.S., Christiansen, A.C., eds., 1991, Quaternary geologic map of the Blue Ridge 4° x 6° quadrangle, United States: Quaternary Geologic Atlas of the United States Map I-1420 (NJ-17), scale 1:1,000,000, [Bush, C.A., Digital edition, 2011], https://pubs.usgs.gov/imap/i-1420/nj-17/.",
        scale: "1:1,000,000",
        age: "Paleogene to Quaternary",
        ageMa: [66, 0],
        lithology:
          "gneiss, granite, sand, schist, minor clay, minor granitic, minor metavolcanic, minor silt",
        description:
          "Dark-red, reddish brown, reddish-yellow, or white, silty sand to slightly clayey sand. Developed in gneissic granite, felsic schist interlayered with gneiss, foliated granitic rocks, and felsic metavolcanic rocks. In upper part, clay predominantly kaolinite, but in lower part, gibbsite may equal or exceed kaolinite. Illite and vermiculite are minor components. Partly weathered feldspar is predominant weatherable mineral in lower part; muscovite or its pseudomorphs predominate in upper part. Permeable and strongly acidic. Grades into underlying bedrock through an irregular zone of partly weathered slabby fragments in matrix of micaceous silt to clayey sand. Mapped areas include bedrock exposures, commonly as micaceous rock ribs, and slabby to bouldery colluvium, especially at base of steep slopes. Colluvium commonly contains numerous vein-quartz fragments. Thickness commonly less than 2 m, but may exceed 6 m on well-drained uplands.",
      },
      {
        mapId: 966539,
        sourceId: 7,
        name: "Neoproterozoic-Cambrian volcanic: interlayered sedimentary and volcanic rocks",
        source:
          "Garrity, C.P., and Soller, D.R.,. Database of the Geologic Map of North America: adapted from the map by J.C. Reed, Jr. and others (2005). U.S. Geological Survey Data Series 424 .",
        scale: "Continental / national",
        age: "Neoproterozoic to Cambrian",
        ageMa: [1000, 485.4],
        lithology: "volcanic: interlayered sedimentary and volcanic rocks",
        description: null,
      },
      {
        mapId: 3190741,
        sourceId: 154,
        name: "Precambrian-Phanerozoic crystalline metamorphic rocks",
        source:
          "Chorlton, L.B. Generalized geology of the world: bedrock domains and major faults in GIS format: a small-scale world geology map with an extended geological attribute database. doi: 10.4095/223767. Geological Survey of Canada, Open File 5529.",
        scale: "Global",
        age: "Neoproterozoic to Paleozoic",
        ageMa: [1000, 251.902],
        lithology: "felsic paragneiss; amphibolite grade paragneiss/metavolcanic gneiss",
        description: null,
      },
    ],
  },
  notes: [
    "Center records describe the geology at different map scales. The list has no vertical order.",
    "Map boundaries are approximate. Verify depth, strength and permeability on site.",
  ],
  sources: [
    {
      label: "Macrostrat",
      url: "https://macrostrat.org/about",
      credit:
        "Peters, Husson & Czaplewski (2018) · University of Wisconsin–Madison · doi:10.1029/2018GC007467",
      detail:
        "Geologic map units and center lookup. Polygons reprojected, clipped and recolored. Descriptions may be shortened.",
      date: "Retrieved 2026-12-19",
    },
    {
      label: "CC BY 4.0",
      url: "https://creativecommons.org/licenses/by/4.0/",
      credit: "Macrostrat data. Original map credits follow.",
    },
    {
      label: "Map source 468",
      url: "https://macrostrat.org/api/v2/defs/sources?source_id=468",
      credit:
        "North Carolina Geological Survey, 1985, Geologic map of North Carolina: North Carolina Geological Survey General Geologic Map, scale 1:500,000.",
    },
    {
      label: "Map source 133",
      url: "https://macrostrat.org/api/v2/defs/sources?source_id=133",
      credit:
        "Horton, J.D., C.A. San Juan, and D.B. Stoeser. The State Geologic Map Compilation (SGMC) geodatabase of the conterminous United States. doi: 10.3133/ds1052. U.S. Geological Survey Data Series 1052.",
    },
    {
      label: "Map source 502",
      url: "https://macrostrat.org/api/v2/defs/sources?source_id=502",
      credit:
        "Howard, A.D., Behling, R.E., Wheeler, W.H., Daniels, R.B., Swadley, W.C., Goldthwait, R.P., Fullerton, D.S., Sevon, W.D., Miller, R.A., compilers; Richmond, G.M., Fullerton, D.S., Christiansen, A.C., eds., 1991, Quaternary geologic map of the Blue Ridge 4° x 6° quadrangle, United States: Quaternary Geologic Atlas of the United States Map I-1420 (NJ-17), scale 1:1,000,000, [Bush, C.A., Digital edition, 2011], https://pubs.usgs.gov/imap/i-1420/nj-17/.",
    },
    {
      label: "Map source 7",
      url: "https://macrostrat.org/api/v2/defs/sources?source_id=7",
      credit:
        "Garrity, C.P., and Soller, D.R.,. Database of the Geologic Map of North America: adapted from the map by J.C. Reed, Jr. and others (2005). U.S. Geological Survey Data Series 424 .",
    },
    {
      label: "Map source 154",
      url: "https://macrostrat.org/api/v2/defs/sources?source_id=154",
      credit:
        "Chorlton, L.B. Generalized geology of the world: bedrock domains and major faults in GIS format: a small-scale world geology map with an extended geological attribute database. doi: 10.4095/223767. Geological Survey of Canada, Open File 5529.",
    },
  ],
};
