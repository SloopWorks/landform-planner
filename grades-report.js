"use strict";

window.LandformGradesReport = (() => {
  const units = window.LandformFieldUnits;
  const svgNS = "http://www.w3.org/2000/svg";
  const ink = "#32483d";
  const land = ["#ddebdc", "#acc3a4", "#799977", "#486d5b"];
  const cutFill = ["#a35531", "#d3986a", "#f0ece2", "#8abbb3", "#387d78"];
  const names = ["Existing ground", "Design elevations", "Cut and fill", "Stake map"];
  function element(parent, tag, text, attrs = {}) {
    const svg = tag === "svg" || parent.namespaceURI === svgNS;
    const node = svg ? document.createElementNS(svgNS, tag) : document.createElement(tag);
    if (text != null) node.textContent = text;
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    parent.append(node);
    return node;
  }
  function renderMap(parent, page, site, g, grade, levels, range, maxDelta) {
    const width = 900,
      height = 478,
      padding = 24;
    const imageWidth = g.cols * g.step,
      imageHeight = g.rows * g.step;
    const scale = Math.min((width - 2 * padding) / imageWidth, (height - 2 * padding) / imageHeight);
    const left = (width - imageWidth * scale) / 2,
      top = (height - imageHeight * scale) / 2;
    const X = (x) => left + (x - g.left) * scale,
      Y = (y) => top + (y - g.top) * scale;
    const svg = element(parent, "svg", null, {
      viewBox: "0 0 900 478",
      role: "img",
      "aria-label": names[page] + " for " + site.name,
    });
    const path = (points) =>
      points.map(([x, y], i) => (i ? "L" : "M") + X(x).toFixed(2) + "," + Y(y).toFixed(2)).join("");
    const canvas = document.createElement("canvas");
    canvas.width = g.cols;
    canvas.height = g.rows;
    const ctx = canvas.getContext("2d");
    function fillClass(delta) {
      if (Math.abs(delta) <= 0.005) return 2;
      return delta < 0 ? Number(Math.abs(delta) < maxDelta / 2) : 3 + Number(delta >= maxDelta / 2);
    }
    for (const cell of grade.samples) {
      const value = page === 0 ? cell.z : cell.target;
      const band = Math.max(0, Math.min(3, Math.floor(((value - range[0]) / (range[1] - range[0] || 1)) * 4)));
      ctx.fillStyle = page < 2 ? land[band] : cutFill[fillClass(cell.delta)];
      ctx.fillRect(cell.i % g.cols, Math.floor(cell.i / g.cols), 1, 1);
    }
    element(svg, "image", null, {
      x: left,
      y: top,
      width: imageWidth * scale,
      height: imageHeight * scale,
      href: canvas.toDataURL(),
      opacity: page === 3 ? 0.54 : 1,
      preserveAspectRatio: "none",
    });
    if (page < 2) {
      const seen = [];
      for (const line of levels) {
        element(svg, "path", null, { d: path(line.points), stroke: ink, "stroke-width": 0.8, fill: "none" });
        const mid = line.points[Math.floor(line.points.length / 2)];
        if (line.points.length < 8 || seen.some(([x, y]) => Math.hypot(X(mid[0]) - x, Y(mid[1]) - y) < 66))
          continue;
        const z = Number(line.name.match(/(-?[\d.]+) ft$/)?.[1]);
        if (!Number.isFinite(z)) continue;
        seen.push([X(mid[0]), Y(mid[1])]);
        element(svg, "text", units.digits(z, "ft", 2), {
          x: X(mid[0]),
          y: Y(mid[1]),
          class: "grades-map-label",
        });
      }
    }
    if (page > 0 && grade.planes.size > 1) {
      const zones = new Map(
        Array.from(grade.planes.keys(), (id, i) => [id, { name: "Plane " + (i + 1), x: 0, y: 0, count: 0 }]),
      );
      const edges = [];
      for (const cell of g.cells) {
        const id = grade.zone(cell.x, cell.y),
          zone = zones.get(id);
        if (!zone) continue;
        zone.x += cell.x;
        zone.y += cell.y;
        zone.count++;
        const half = g.step / 2;
        for (const [dx, dy, other] of [
          [half, 0, cell.i % g.cols < g.cols - 1 && g.byIndex[cell.i + 1]],
          [0, half, g.byIndex[cell.i + g.cols]],
        ]) {
          if (other && grade.zone(other.x, other.y) !== id)
            edges.push(
              path([
                [cell.x + dx - dy, cell.y + dy - dx],
                [cell.x + dx + dy, cell.y + dy + dx],
              ]),
            );
        }
      }
      element(svg, "path", null, {
        d: edges.join(""),
        stroke: ink,
        "stroke-width": 1.25,
        "stroke-dasharray": "4 2",
        fill: "none",
      });
      for (const zone of zones.values())
        if (zone.count)
          element(svg, "text", zone.name, {
            x: X(zone.x / zone.count),
            y: Y(zone.y / zone.count),
            "text-anchor": "middle",
            class: "grades-map-label",
          });
    }
    element(svg, "path", null, {
      d: path(site.boundary) + "Z",
      fill: "none",
      stroke: ink,
      "stroke-width": 1.7,
    });
    if (page === 3) {
      // Pick measured cells nearest regularly spaced plot positions. IDs match CSV point IDs.
      const displayPitch = (84 / scale) * units.factor("ft");
      const magnitude = 10 ** Math.floor(Math.log10(displayPitch));
      const pitch = Math.max(
        g.step,
        (magnitude * [1, 2, 2.5, 5, 10].find((n) => n >= displayPitch / magnitude)) / units.factor("ft"),
      );
      const used = new Set();
      for (let y = g.top + pitch / 2; y < g.top + imageHeight + pitch / 2; y += pitch) {
        for (let x = g.left + pitch / 2; x < g.left + imageWidth + pitch / 2; x += pitch) {
          let best = null,
            distance = pitch * 0.69;
          for (const cell of grade.samples) {
            const d = Math.hypot(x - cell.x, y - cell.y);
            if (d < distance) {
              best = cell;
              distance = d;
            }
          }
          if (!best || used.has(best.i)) continue;
          used.add(best.i);
          const cx = X(best.x),
            cy = Y(best.y);
          element(svg, "circle", null, { cx, cy, r: 2.5, fill: ink });
          const anchor = cx > width - 75 ? "end" : "start",
            tx = cx + (anchor === "end" ? -4 : 4);
          element(svg, "text", "P" + (best.i + 1), {
            x: tx,
            y: cy - 2,
            "text-anchor": anchor,
            class: "grades-map-label",
          });
          element(svg, "text", (best.delta > 0 ? "+" : "") + units.digits(best.delta, "ft", 2), {
            x: tx,
            y: cy + 10,
            "text-anchor": anchor,
            class: "grades-map-label",
          });
        }
      }
    }
    element(svg, "text", "N", { x: 18, y: 18, fill: ink, "text-anchor": "middle" });
    element(svg, "path", null, { d: "M18 22l-5 18 5-3 5 3Z", fill: ink });
    const scaleDisplay = 10 ** Math.floor(Math.log10((100 / scale) * units.factor("ft")));
    const length = (scaleDisplay / units.factor("ft")) * scale;
    element(svg, "path", null, { d: "M13 459v5h" + length + "v-5", stroke: ink, fill: "none" });
    element(svg, "text", scaleDisplay + " " + units.symbol("ft"), { x: 13, y: 456, class: "grades-map-label" });
  }
  function open({ site, grid: g, grade, interval, ratio, contours }) {
    if (!grade?.samples?.length) throw Error("Calculate a field grade before opening its report.");
    if (document.getElementById("grades-report")) return;
    const previous = document.activeElement;
    const root = element(document.body, "section", null, {
      id: "grades-report",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "Field grading report",
    });
    const nav = element(root, "nav", null, { "aria-label": "Report actions" });
    const back = element(nav, "button", "Back to planner", { type: "button", class: "button" });
    const print = element(nav, "button", "Print or save PDF", { type: "button", class: "button primary" });
    document.body.classList.add("grading-report-open");
    const outside = [...document.body.children].filter(
      (el) => el !== root && el instanceof HTMLElement && !el.inert,
    );
    for (const node of outside) node.inert = true;
    function close() {
      root.remove();
      for (const node of outside) node.inert = false;
      document.body.classList.remove("grading-report-open");
      previous?.focus();
    }
    back.onclick = close;
    print.onclick = () => window.print();
    root.onkeydown = (e) => {
      if (e.key === "Escape") close();
      if (
        e.key === "Tab" &&
        ((e.shiftKey && document.activeElement === back) || (!e.shiftKey && document.activeElement === print))
      ) {
        e.preventDefault();
        (e.shiftKey ? print : back).focus();
      }
    };
    const range = [Infinity, -Infinity];
    let maxDelta = 0;
    for (const c of grade.samples) {
      range[0] = Math.min(range[0], c.z, c.target);
      range[1] = Math.max(range[1], c.z, c.target);
      maxDelta = Math.max(maxDelta, Math.abs(c.delta));
    }
    const d = site.dataset || {};
    const ci = interval > 0 ? interval : 1;
    const cellAt = (x, y) =>
      g.byIndex[Math.floor((y - g.top) / g.step) * g.cols + Math.floor((x - g.left) / g.step)];
    const source =
      d.source?.name ||
      (d.localImport
        ? "Imported elevation grid"
        : d.live
          ? "Live elevation grid"
          : d.crs
            ? "NC Emergency Management LiDAR DEM"
            : "Synthetic demonstration terrain");
    for (const [n, title] of names.entries()) {
      const article = element(root, "article", null, { class: "grades-page" });
      element(article, "header", site.name + "  ·  Field grading  ·  " + (n + 1) + " / 4");
      element(article, "h1", title);
      const section = element(article, "section", null, { class: "grades-figure" });
      const lines =
        n < 2 ? contours(g, n === 0 ? (x, y) => cellAt(x, y)?.z : grade.at, ci, ink, "Contour") : [];
      renderMap(section, n, site, g, grade, lines, range, maxDelta);
      const legend = element(article, "div", null, { class: "grades-legend" });
      const labels =
        n < 2
          ? land.map((_, i) => units.digits(range[0] + ((range[1] - range[0]) * i) / 4, "ft", 1))
          : [
              "Cut ≥ " + units.format(maxDelta / 2, "ft", 2),
              "Cut",
              "Near zero",
              "Fill",
              "Fill ≥ " + units.format(maxDelta / 2, "ft", 2),
            ];
      (n < 2 ? land : cutFill).forEach((color, i) => {
        const label = element(legend, "span", null);
        element(label, "i", null, { style: "background:" + color });
        label.append(labels[i]);
      });
      element(
        article,
        "p",
        n < 2
          ? "Elevation bands in " +
              units.symbol("ft") +
              " · Contour interval " +
              units.format(ci, "ft", 2) +
              " · Upper elevation " +
              units.format(range[1], "ft", 2)
          : (n === 3
              ? "Point IDs match the stake CSV. Labels show the signed adjustment in " +
                units.symbol("ft") +
                ". "
              : "") + "Positive values indicate fill. Negative values indicate cut.",
      );
      element(
        article,
        "p",
        "Cut " +
          units.format(grade.cut, "yd³", 1) +
          "  ·  Fill " +
          units.format(grade.fill, "yd³", 1) +
          "  ·  Target cut/fill ratio " +
          Number(ratio).toFixed(2) +
          "  ·  " +
          grade.planes.size +
          " grading zone" +
          (grade.planes.size === 1 ? "" : "s"),
      );
      element(
        article,
        "footer",
        [
          site.location,
          source,
          d.crs,
          d.source?.verticalDatum ||
            d.verticalDatum ||
            (d === window.LandformTransou ? "NAVD88" : "Vertical datum unconfirmed"),
          "Planning estimates · Verify elevations in the field",
        ]
          .filter(Boolean)
          .join("  ·  "),
      );
    }
    back.focus();
  }
  return { open };
})();
