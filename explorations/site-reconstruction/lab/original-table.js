// Private field handoff, alongside the printed sheet. No automatic acceptance
// of measurements, evidence declarations, camera poses or new point identities.
"use strict";
globalThis.OriginalTable = (() => {
  const limit = 64 * 1024;
  const encoder = new TextEncoder();

  // Only a single physical line per row. Worksheet IDs and labels have already
  // been checked for controls and line breaks. Support quoted CSV from spreadsheets.
  function cells(line) {
    const row = [];
    for (let i = 0; ;) {
      if (row.length === 9) throw Error("Extra CSV column. Use decimal points and no thousands separators.");
      let value = "";
      if (line[i] === '"') {
        i++;
        let closed = false;
        while (i < line.length) {
          const c = line[i++];
          if (c !== '"') value += c;
          else if (line[i] === '"') {
            value += '"';
            i++;
          } else {
            closed = true;
            break;
          }
        }
        if (!closed || (i < line.length && line[i] !== ",")) throw Error("Check quotes in the CSV.");
      } else {
        while (i < line.length && line[i] !== ",") {
          if (line[i] === '"') throw Error("Check quotes in the CSV.");
          value += line[i++];
        }
      }
      row.push(value);
      if (i === line.length) return row;
      i++;
    }
  }

  function header(sheet, grid) {
    const datum = sheet.frame.split(" ").at(-1);
    return [
      "Point",
      "Role",
      "Physical feature",
      "Easting (" + grid.unit + ")",
      "Northing (" + grid.unit + ")",
      "Elevation (m " + datum + ")",
      "Grid",
      "Scene",
      "Landform v1",
    ];
  }

  // Prefix free text so spreadsheet applications never interpret a feature
  // description or point identifier as a formula, date or numeric expression.
  const point = (m) => "Point " + m.id;
  function row(sheet, grid, m, key) {
    return [
      point(m),
      m.role,
      "Feature · " + (m.label || "Unnamed"),
      "",
      "",
      "",
      grid.crs,
      "Scene " + sheet.sha256.slice(0, 10),
      key,
    ];
  }

  // A consistency check against the open draft, not proof of survey origin.
  // Bind only the dispatched roster so adding another point later doesn't
  // obsolete a survey in progress. Every dispatched row must come back.
  async function link(sheet, marks) {
    const definition = [
      "landform-field-table-1",
      sheet.sha256,
      sheet.fingerprint,
      sheet.index,
      sheet.frame,
      sheet.frames.map((f) => [f.name, f.station, f.size, f.sha256]),
      marks
        .slice()
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((m) => [
          m.id,
          m.role,
          m.label || "",
          Object.keys(m.observations)
            .sort()
            .map((name) => [name, m.observations[name]]),
        ]),
    ];
    const hash = await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(definition)));
    return "LF-" + Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("");
  }

  async function blank(sheet, grid) {
    const key = await link(sheet, sheet.marks);
    const rows = [header(sheet, grid), ...sheet.marks.map((m) => row(sheet, grid, m, key))];
    const quote = (s) => (/[",;]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s);
    return "\uFEFF" + rows.map((fields) => fields.map(quote).join(",") + "\r\n").join("");
  }

  async function read(file, sheet, grid) {
    if (!file || !file.size || file.size > limit) throw Error("Choose a field CSV up to 64 KiB.");
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    } catch {
      throw Error("Use a UTF-8 CSV from the matching field sheet.");
    }
    const lines = text.replace(/\r?\n$/, "").split(/\r?\n/);
    if (
      lines.length < 2 ||
      lines.length > sheet.marks.length + 1 ||
      /[\p{C}\p{Zl}\p{Zp}]/u.test(lines.join(""))
    )
      throw Error("Keep one row for every exported point and no extra lines.");
    const names = cells(lines.shift());
    if (names.length !== 9 || header(sheet, grid).some((v, i) => v !== names[i]))
      throw Error("Check the column names, projected units and height datum against a blank CSV.");
    const available = new Map(sheet.marks.map((m) => [point(m), m]));
    const entries = lines.map((line) => {
      const values = cells(line);
      const m = available.get(values[0]);
      if (values.length !== 9 || !m) throw Error("Unknown or repeated point. Keep the original rows.");
      available.delete(values[0]);
      return { m, values };
    });
    const key = await link(
      sheet,
      entries.map(({ m }) => m),
    );
    const additions = [];
    let existing = 0,
      blanks = 0;
    for (const { m, values } of entries) {
      if (row(sheet, grid, m, key).some((v, i) => (i < 3 || i > 5) && values[i] !== v))
        throw Error(
          "The scene, frame, points or photos differ. Use the original worksheet and keep all CSV rows.",
        );
      const coordinates = values.slice(3, 6);
      if (coordinates.every((s) => s === "")) {
        blanks++;
        continue;
      }
      if (coordinates.some((s) => s.length > 32 || !/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(s)))
        throw Error(m.id + " needs three decimal numbers or three blank cells.");
      const [e, n, up] = coordinates.map(Number);
      const eus = [grid.local(0, e), up, grid.local(2, n)];
      if (!eus.every((v) => Number.isFinite(v) && Math.abs(v) <= 1e6))
        throw Error("Check the reference and units for " + m.id + ".");
      if (m.eus.some((v, i) => v !== null && Math.abs(v - eus[i]) > 1e-9))
        throw Error(
          m.id + " conflicts with a saved coordinate. Review the measurement before replacing it manually.",
        );
      if (m.eus.every((v) => v !== null)) existing++;
      else additions.push({ m, coordinates, eus: eus.map((v, i) => m.eus[i] ?? v) });
    }
    return { additions, existing, blanks, additional: available.size };
  }
  return { blank, read };
})();
