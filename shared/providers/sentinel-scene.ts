export const sentinelPrefix = "/api/global/sentinel/";
const sceneId = /^S2[A-D]_(0[1-9]|[1-5]\d|60)([C-HJ-NP-X])([A-HJ-NP-Z]{2})_(20\d\d)(\d\d)(\d\d)_\d{1,2}_L2A$/;

const missionStart = Date.parse("2015-06-23");

// Reject impossible calendar dates that Date.parse would roll into the next month.
function calendarMs(date: string) {
  const ms = Date.parse(date);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date ? ms : NaN;
}

export function validSentinelDay(date: unknown): date is string {
  if (typeof date !== "string" || !/^20\d\d-\d\d-\d\d$/.test(date)) return false;
  const ms = calendarMs(date);
  return ms >= missionStart && ms <= Date.now();
}

// Normalise offsets and trailing zeroes without losing a provider's
// submillisecond precision to the JavaScript Date representation.
export function sentinelInstant(value: unknown) {
  if (typeof value !== "string") return;
  const match = /^20\d\d-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d{1,9}))?(?:Z|[+-]\d\d:\d\d)$/.exec(value);
  // An offset can move the written date across either UTC boundary.
  if (!match || !Number.isFinite(calendarMs(value.slice(0, 10)))) return;
  const ms = Date.parse(value), now = Date.now();
  if (!(ms >= missionStart && ms <= now)) return;
  const fraction = (match[1] ?? "").padEnd(9, "0");
  if (ms === now && fraction.slice(3) !== "000000") return;
  return new Date(ms).toISOString().slice(0, 19) + "." + fraction + "Z";
}

export function sentinelIdentity(id: unknown) {
  const match = typeof id === "string" && sceneId.exec(id);
  if (!match) return;
  const [, zone, band, square, year, month, day] = match;
  const date = [year, month, day].join("-");
  if (!validSentinelDay(date)) return;
  return { date, zone, band, square, year, month, epsg: (band < "N" ? 32700 : 32600) + Number(zone) };
}

// Map the two catalog spellings to local paths, then validate both as a pair.
export function sentinelRoute(href: unknown) {
  if (typeof href !== "string" || href.length > 256) return;
  for (const host of ["https://sentinel-cogs.s3.us-west-2.amazonaws.com", "s3://sentinel-cogs"]) {
    const prefix = host + "/sentinel-s2-l2a-cogs/";
    if (href.startsWith(prefix)) return sentinelPrefix + href.slice(prefix.length);
  }
  return undefined;
}

export function sentinelPair(rgb: unknown, mask: unknown) {
  if (typeof rgb !== "string" || !rgb.startsWith(sentinelPrefix) || rgb.length > 160) return;
  const [zone, band, square, year, month, id, file, ...extra] = rgb.slice(sentinelPrefix.length).split("/");
  const pin = sentinelIdentity(id);
  if (!pin || extra.length || file !== "TCI.tif" || mask !== rgb.slice(0, -7) + "SCL.tif" ||
      (zone !== pin.zone && zone !== String(+pin.zone)) || band !== pin.band || square !== pin.square ||
      year !== pin.year || (month !== pin.month && month !== String(+pin.month))) return;
  return { id, date: pin.date, epsg: pin.epsg };
}
