// Classic script in the file:// worksheet and a CommonJS import in the planner.
// Only accept projected systems whose native horizontal units we have checked.
// Inputs are always easting then northing. No CRS, epoch or geoid transform.
// Keep the offline Python gate in lab/place.py in sync (see verify_original.py).
"use strict";
/** @param {number} code @param {string} unit @param {string} datum */
function surveyAxes(code, unit, datum) {
  if (!Number.isInteger(code)) return false;
  const metric =
    [3857, 5070, 6542, 6596, 6598, 27700, 32119, 32148, 32149].includes(code) ||
    (code >= 26901 && code <= 26923) ||
    (code >= 32601 && code <= 32661) ||
    (code >= 32701 && code <= 32761) ||
    (code >= 25828 && code <= 25838) ||
    (code >= 28348 && code <= 28358) ||
    (code >= 7846 && code <= 7859);
  const usFeet = [
    2227, 2236, 2263, 2264, 2276, 2285, 2286, 2877, 2926, 2927, 6505, 6539,
    6543, 6597, 6599, 32019,
  ].includes(code);
  const feet = [2251, 2252, 2253, 2265, 2266].includes(code);
  if (!(
    (metric && unit === "m") ||
    (usFeet && unit === "us-ft") ||
    (feet && unit === "ft")
  ))
    return false;
  return /^(?:NAVD88|CGVD2013|CGVD28|EGM2008|NGVD29|EGM96|ODN|EVRF2007|EVRF2019|EPSG:(?:3855|5621|5701|5703|5713|5714|5773|6647|7968|9389|9390))$/i.test(
    datum,
  );
}
if (typeof module !== "undefined") module.exports = { surveyAxes };
