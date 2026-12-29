import type { ARPoint } from "../shared/ar-contract.ts";
import { bearing, distance, mPerFt } from "./ar-math.ts";
import { escape as e } from "./markup.ts";
import type { ViewState } from "./view.ts";

const style = `
@page{size:portrait;margin:10mm}
*{box-sizing:border-box}
body{margin:0;background:#e2e9e7;color:#102f31;font:15px/1.35 Arial,sans-serif}
main{margin:16px auto;max-width:190mm;background:#fff;padding:18px}
main+main{break-before:page}
header,section{display:flex;gap:8px;justify-content:space-between;align-items:center;flex-wrap:wrap}
header{border-bottom:2px solid;padding:0 0 6px;font-size:14px}
header span{flex:1;text-align:right;overflow-wrap:anywhere}
h1{font-size:27px;letter-spacing:-.7px;margin:0}
section{margin:10px 0 4px}
p{margin:5px 0}
aside{border-left:4px solid;padding-left:10px;margin:9px 0 14px}
svg{display:block;width:100%;max-width:183mm;margin:0 auto;height:auto}
@media print{body{background:white;print-color-adjust:exact;-webkit-print-color-adjust:exact}
 main{margin:0 auto;padding:0}aside{break-inside:avoid}}
`;

function location(v: ViewState, p: ARPoint) {
  if (!v.site.dataset) return "Simulated terrain. Use for rehearsal only.";
  if (v.transform) {
    try {
      const [lon, lat] = v.transform.toGeo(p[0], p[1]);
      if (Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90)
        return `WGS84 latitude ${lat.toFixed(6)}° &nbsp; longitude ${lon.toFixed(6)}°. Verify on site.`;
    } catch {
      /* Fall through to the study grid when the geographic conversion fails. */
    }
  }
  return "Local grid only. No geographic position available.";
}

function target(letter: "A" | "B") {
  const first = letter === "A";
  const ink = "#102f31",
    accent = first ? "#ffd15a" : "#54d9ff";
  const pattern = first
    ? '<path d="M-10 10L10 -10M-10 50L50 -10M30 50L50 30" stroke="#102f31" stroke-width="14"/>'
    : '<path d="M0 0h20v20H0zm20 20h20v20H20z" fill="#102f31"/>';
  // Draw the letter as a path so a fallback printer font cannot shrink the target.
  const glyph = first
    ? "M145 409 L271 83 H369 L495 409 H396 L378 349 H262 L244 409 Z M283 279 H357 L320 157 Z"
    : "M177 83 H351 Q463 83 463 168 Q463 216 414 236 Q475 251 475 315 Q475 409 350 409 H177 Z M268 150 V209 H341 Q373 209 373 179 Q373 150 339 150 Z M268 273 V342 H343 Q383 342 383 306 Q383 273 345 273 Z";
  return `<svg viewBox="0 0 640 590" role="img" aria-label="Flag ${letter}, ${first ? "diagonal stripes" : "checkerboard"}. Fold through the lower crosshair.">
    <defs><pattern id="border-${letter}" width="40" height="40" patternUnits="userSpaceOnUse"><rect width="40" height="40" fill="#fff"/>${pattern}</pattern></defs>
    <rect x="4" y="4" width="632" height="500" fill="url(#border-${letter})" stroke="${ink}" stroke-width="8"/>
    <rect x="46" y="46" width="548" height="416" fill="${accent}" stroke="${ink}" stroke-width="6"/>
    <path fill="${ink}" fill-rule="evenodd" d="${glyph}"/>
    <circle cx="320" cy="510" r="66" fill="#fff" stroke="${ink}" stroke-width="8"/>
    <circle cx="320" cy="510" r="38" fill="${accent}" stroke="${ink}" stroke-width="7"/>
    <path d="M320 427V590 M228 510H412" fill="none" stroke="${ink}" stroke-width="9"/>
    <path d="M0 510H228 M412 510H640" stroke="${ink}" stroke-width="3" stroke-dasharray="10 7"/>
    <g font-family="Arial, sans-serif" font-size="20" font-weight="700" text-anchor="middle" fill="${ink}"><text x="116" y="551">Fold at ground</text><text x="524" y="551">Fold at ground</text></g></svg>`;
}

export function flagSheet(v: ViewState, a: ARPoint, b: ARPoint): string {
  if (![...a, ...b].every(Number.isFinite)) throw Error("Choose two flags on mapped terrain.");
  const length = distance(a, b);
  const ft = (n: number) => e(v.u.format(n, "ft", 1));
  const site = e(v.site.name.slice(0, 68));
  const summary =
    length * mPerFt < 3
      ? "Move flags farther apart before sighting."
      : `A to B &nbsp; ${ft(length)} horizontal &nbsp; ${Number(bearing(a, b).toFixed(1)) % 360}° from grid north`;
  function page(letter: "A" | "B", p: ARPoint) {
    const start = letter === "A";
    return `<main>
 <header><strong>Landform &nbsp; / &nbsp; Field AR</strong><span>${site}</span></header>
 <section><h1>Flag ${letter} &nbsp; ${start ? "Observer" : "Sight point"}</h1><b>${summary}</b></section>
 <p>${location(v, p)}</p>
 <p>From the grid’s northwest corner &nbsp; ${ft(p[0])} east &nbsp; ${ft(p[1])} south.</p>
 <aside>Fold back through the crosshair. Place its center on the marked ground point and keep the sheet upright.
 ${start ? "Hold the lens directly above A at the entered height." : "Face B toward A. From A, center the base of B in the sight."}
 Align manually and check a known point before use. No automatic recognition.</aside>
 ${target(letter)}</main>`;
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
 <title>Field AR flags · ${site}</title><style>${style}</style></head><body>${page("A", a)}${page("B", b)}</body></html>`;
}

export function downloadFlags(v: ViewState, a: ARPoint, b: ARPoint) {
  const file = new Blob([flagSheet(v, a, b)], { type: "text/html;charset=utf-8" });
  const href = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = href;
  link.download = "landform-field-flags.html";
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
}
