import type { Dataset } from "./model.ts";

function day(date: unknown): date is string {
  if (typeof date !== "string" || !/^20\d\d-\d\d-\d\d$/.test(date)) return false;
  const ms = Date.parse(date);
  return ms <= Date.now() && new Date(ms).toISOString().slice(0, 10) === date;
}

export function validSentinelDay(date: unknown): date is string {
  return day(date) && date >= "2015-06-23";
}

export function sentinelCredit(dates: string[]) {
  const years = [...new Set(dates.map(date => date.slice(0, 4)))].sort();
  return "Contains modified Copernicus Sentinel data " + years.join(", ");
}

const usgs = "USDA NAIP, USGS The National Map. Map services and data available from U.S. Geological Survey, National Geospatial Program.";
const fpac = "USDA NAIP, USDA Farm Production and Conservation.";

// The loopback consent page embeds this function on its own. Never interpret
// arbitrary comments or import free-form labels as image metadata.
export function knownImageCredit(value: string): boolean {
  if (value.length > 180) return false;
  const years = /^Contains modified Copernicus Sentinel data (20\d\d(?:, 20\d\d)*)$/.exec(value);
  if (years) {
    const list = years[1].split(", ");
    return list.every((y, i) =>
      +y >= 2015 && +y <= new Date().getUTCFullYear() && (!i || list[i - 1] < y));
  }
  const match = /^USDA NAIP, (?:USGS The National Map\. Map services and data available from U\.S\. Geological Survey, National Geospatial Program|USDA Farm Production and Conservation)\.(?: Tile date (20\d\d-\d\d-\d\d))?$/.exec(value);
  if (!match) return false;
  const date = match[1];
  return !date || (Date.parse(date) <= Date.now() && new Date(date).toISOString().slice(0, 10) === date);
}

export function originalDays(d: Dataset) {
  return d.imageryContributions
    ?.filter(({ date, percent }) => validSentinelDay(date) && percent > 0 && percent <= 100)
    .map(({ date }) => date) ?? [];
}

// Only the approved original has an output path. Regional views, filters,
// comparison options, locations and catalog identifiers never supply text.
export function originalCredit(d?: Dataset) {
  if (d?.aerialType === "Satellite imagery") {
    const dates = originalDays(d);
    if (dates.length) return sentinelCredit(dates);
    // Early saved studies predate the per-day shares.
    const label = d.aerialCredit;
    if (!d.imageryContributions && label?.startsWith("Contains modified ") && knownImageCredit(label))
      return label;
  }
  if (d?.aerialType === "Aerial imagery") {
    const label = d.aerialCredit;
    const name = label === "USDA National Agriculture Imagery Program, USDA Farm Production and Conservation"
      ? fpac
      : label === "USDA National Agriculture Imagery Program, USGS The National Map" ||
        label === "USDA NAIP · USGS The National Map" ? usgs : "";
    if (name) return name + (day(d.aerialDate) ? " Tile date " + d.aerialDate : "");
  }
  return "";
}
