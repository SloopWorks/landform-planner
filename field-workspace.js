"use strict";

window.LandformFieldWorkspace = (() => {
  const NS = "http://www.w3.org/2000/svg";
  const routeTitles = {
    drainage:"Drainage design", grading:"Grading lines", pond:"Pond design",
    tile:"Drain tile", levees:"Levees and irrigation", profile:"Field profile",
  };
  const rgba = ([r, g, b, a]) => "rgba(" + [r, g, b, +(a / 255).toFixed(3)].join(",") + ")";
  // Routes can number in the thousands. Group published styles once per
  // frame, then format intervals in the viewer's current display units.
  const groupedRoutes = new WeakMap();
  function routeItems(routes, U) {
    if (!groupedRoutes.has(routes)) {
      const groups = new Map();
      for (const route of routes) {
        if (!route.points?.length) continue;
        const color = route.color || "#006e77";
        const symbol = route.points.length === 1 ? "point" : route.dashed ? "dash" : "line";
        const label = route.legendLabel || route.name;
        if (!label) continue;
        groups.set([color, symbol, label].join("|"), { color, symbol, label, interval:route.legendInterval });
      }
      groupedRoutes.set(routes, [...groups.values()]);
    }
    return groupedRoutes.get(routes).map(({interval, ...item}) => {
      if (interval) item.label += " · " + U.format(interval, "ft", 2);
      return item;
    });
  }
  function mount({
    map,
    localKey = key => key,
    root,
    getSite,
    showMap,
    show3D,
    update3D,
    onPickMode,
    designVisible = true,
    onDesignVisibility,
    camera,
  }) {
    let field,
      analysis,
      irrigation,
      site,
      grid,
      workflow = "drainage",
      drawing = null,
      inspectionPoint = null,
      modelVisible = designVisible,
      drainageContext = true,
      mapFlowActive = false;
    const emptyRoutes = [];
    const results = new Map(),
      drawBar = document.getElementById("field-draw-bar");
    const status = drawBar.querySelector("output");
    const workspace = root.closest("#workspace");
    const clock = window.LandformScenarioTimeline.mount(document.getElementById("scenario-timeline"));
    const scenarios = new Map();

    function designShown() {
      return modelVisible && drainageContext;
    }
    function scenarioAvailable() {
      return !root.hidden && !workspace.hidden && !document.hidden && !drawing
        && site?.dataset?.planningAllowed !== false && !document.querySelector("dialog[open]");
    }
    function syncTimeline() {
      const available = designShown() && scenarioAvailable();
      if (scenarios.has(workflow) && available) clock.show(workflow, scenarios.get(workflow));
      else clock.hide();
      if (!available && inspectionPoint) api.inspectTerrain(null);
    }
    const timeline = {
      show(id, settings) {
        scenarios.set(id, settings);
        if (id === workflow) syncTimeline();
      },
      hide(id) {
        scenarios.delete(id);
        if (id === workflow) clock.hide();
      },
      toggle(id = workflow) {
        if (id !== workflow || !scenarios.has(id) || !scenarioAvailable()) return;
        if (!modelVisible) {
          // Starting from the workbench is an explicit request to show the simulation.
          setDesignVisible(true);
        }
        clock.toggle(id);
      },
      pause: () => clock.pause(),
      isPlaying: id => clock.isPlaying(id)
    };
    const visibility = new MutationObserver(syncTimeline);
    visibility.observe(root, {attributes:true, attributeFilter:["hidden"]});
    visibility.observe(workspace, {attributes:true, attributeFilter:["hidden"]});
    document.addEventListener("visibilitychange", syncTimeline);
    document.addEventListener("toggle", event => {
      if (event.target instanceof HTMLDialogElement) syncTimeline();
    }, true);

    function result() {
      if (!results.has(workflow)) results.set(workflow, { routes: [] });
      return results.get(workflow);
    }
    const handles = window.LandformFieldVertices.attach(map, {
      label: "field vertex",
      getPoints: () => drawing?.points || [],
      onMove: (i, p, commit) => {
        if (
          !drawing ||
          !window.LandformTerrain.inside(...p, site.boundary) ||
          !Number.isFinite(api.getGrid().at(...p))
        ) {
          if (commit)
            status.textContent =
              "Move the vertex to covered ground inside the study area.";
          return;
        }
        drawing.points[i] = p;
        drawing.version++;
        refreshDraw();
        if (commit)
          status.textContent =
            drawing.label + " · vertex " + (i + 1) + " moved.";
      },
    });
    const readout = document.getElementById("atlas-probe");
    let probeFrame, probePosition, transform;
    function readPoint(p) {
      if (
        !site ||
        !p ||
        map.hidden ||
        drawing ||
        !window.LandformTerrain.inside(...p, site.boundary)
      ) {
        readout.hidden = true;
        return;
      }
      const z = api.getGrid().at(...p),
        geo = transform?.toGeo(...p),
        U = window.LandformFieldUnits;
      const position = geo?.every(Number.isFinite)
        ? geo[1].toFixed(5) + "°, " + geo[0].toFixed(5) + "°"
        : U.format(p[0], "ft", 1) +
          " east · " +
          U.format(p[1], "ft", 1) +
          " south";
      readout.textContent =
        position +
        " · " +
        (Number.isFinite(z)
          ? "Ground " + U.format(z, "ft", 2)
          : "Elevation unavailable");
      readout.hidden = false;
    }
    const probe = (e) => {
      if (e.buttons || drawing) return;
      probePosition = window.LandformFieldVertices.local(
        map,
        e.clientX,
        e.clientY,
      );
      cancelAnimationFrame(probeFrame);
      probeFrame = requestAnimationFrame(() => readPoint(probePosition));
    };
    map.addEventListener("pointermove", (e) => {
      if (e.pointerType !== "touch") probe(e);
    });
    map.addEventListener("click", probe);
    map.addEventListener("pointerleave", (e) => {
      if (e.pointerType === "mouse") {
        cancelAnimationFrame(probeFrame);
        readout.hidden = true;
      }
    });
    document.getElementById("view-terrain").addEventListener("click", () => {
      readout.hidden = true;
    });
    function refreshDraw() {
      if (!drawing) return;
      status.textContent =
        drawing.label +
        " · " +
        drawing.points.length +
        " points" +
        (drawing.points.length
          ? " · Drag a vertex or focus it and use arrow keys."
          : "");
      drawBar.querySelector("[data-finish]").disabled =
        drawing.points.length < (drawing.min || 1);
      drawBar.querySelector("[data-undo]").disabled = !drawing.points.length;
      renderMap(map);
    }
    let watch = null,
      gps = null;
    const watchButton = drawBar.querySelector("[data-watch]"),
      gpsStatus = drawBar.querySelector("[data-gps-status]");
    function stopGPS() {
      if (watch !== null) navigator.geolocation?.clearWatch(watch);
      watch = null;
      gps = null;
      gpsStatus.textContent = "";
      watchButton.setAttribute("aria-pressed", "false");
      watchButton.textContent = "Show live GPS";
    }
    watchButton.onclick = () => {
      if (watch !== null) {
        stopGPS();
        renderMap(map);
        return;
      }
      if (!navigator.geolocation || !transform) {
        gpsStatus.textContent =
          "Live location requires georeferenced terrain and browser location access.";
        return;
      }
      const activeSite = site,
        session = drawing;
      gpsStatus.textContent = "Locating this device…";
      watchButton.setAttribute("aria-pressed", "true");
      watchButton.textContent = "Stop live GPS";
      watch = navigator.geolocation.watchPosition(
        (position) => {
          if (watch === null || site !== activeSite || session !== drawing)
            return;
          const { longitude, latitude, accuracy } = position.coords,
            point = transform.toLocal(longitude, latitude);
          gps = { point, radius: accuracy / 0.3048 };
          gpsStatus.textContent =
            latitude.toFixed(5) +
            "°, " +
            longitude.toFixed(5) +
            "° · ±" +
            window.LandformFieldUnits.format(gps.radius, "ft", 1) +
            (window.LandformTerrain.inside(...point, site.boundary)
              ? ""
              : " · Outside field");
          renderMap(map);
        },
        (err) => {
          if (site !== activeSite || session !== drawing) return;
          stopGPS();
          gpsStatus.textContent =
            err.code === 1
              ? "Location access is off."
              : "Device location unavailable.";
          renderMap(map);
        },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 },
      );
    };
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && watch !== null) {
        stopGPS();
        renderMap(map);
      }
    });
    function cancelDraw(restoreFocus = false) {
      if (!drawing) return;
      const {trigger,onCancel} = drawing;
      stopGPS();
      drawing = null;
      onCancel?.();
      syncTimeline();
      drawBar.hidden = true;
      onPickMode(false);
      renderMap(map);
      if (restoreFocus) {
        const next = trigger?.isConnected && trigger.getClientRects().length ? trigger : map;
        next.focus({preventScroll:true});
      }
    }
    function finish() {
      if (!drawing || drawing.points.length < (drawing.min || 1)) return;
      const { onDone, points, trigger } = drawing;
      drawing.onCancel = undefined;
      cancelDraw();
      onDone(points);
      if (!drawing && trigger?.isConnected && trigger.getClientRects().length) trigger.focus({preventScroll:true});
    }
    function addPoint(point) {
      if (!drawing) return false;
      const [x, y] = point;
      if (
        !window.LandformTerrain.inside(x, y, site.boundary) ||
        !Number.isFinite(api.getGrid().at(x, y))
      ) {
        status.textContent =
          "Choose a point with elevation inside the study area.";
        return true;
      }
      if (drawing.points.at(-1)?.every((v, i) => Math.abs(v - point[i]) < 0.01))
        return true;
      drawing.points.push(point);
      refreshDraw();
      if (drawing.points.length >= drawing.max) finish();
      return true;
    }
    let storageIdentity = "";
    const api = {
      timeline,
      showDesign: () => setDesignVisible(true),
      localKey,
      storageKey: (name) => site?.privateProject ? null : localKey("landform-field-v1:" + name + ":" + storageIdentity),
      getSite,
      getRawGrid: () => (grid ??= window.LandformFieldCore.grid(getSite())),
      getGrid: () => analysis?.baseGrid() ?? api.getRawGrid(),
      draw(options) {
        cancelDraw();
        showMap();
        drawing = {
          ...options,
          trigger: document.activeElement,
          points: (options.initialPoints || []).map((p) => p.slice()),
          version: 0,
          max: options.max || 200,
        };
        syncTimeline();
        drawBar.hidden = false;
        onPickMode(true);
        refreshDraw();
        if (drawing.points.length) handles.focusFirst();
        else map.focus({ preventScroll: true });

      },
      show3D() {
        show3D();
        document.getElementById("terrain-3d").focus({preventScroll:true});
      },
      focusTerrain(point) {
        api.show3D();
        camera?.focusAt?.(point);
      },
      inspectTerrain(point, {open = false} = {}) {
        const canvas = document.getElementById("terrain-3d");
        if (point && open && scenarioAvailable()) {
          if (!modelVisible) setDesignVisible(true);
          if (canvas.hidden) show3D();
        }
        if (!point && !inspectionPoint) return;
        inspectionPoint = point;
        if (point) {
          camera?.focusAt?.(point);
          canvas.dataset.flowInspection = point.join(",");
        } else delete canvas.dataset.flowInspection;
        update3D();
      },
      terrainInspectionVisible() {
        const canvas = document.getElementById("terrain-3d");
        return workflow === "drainage" && designShown() && scenarioAvailable() && !canvas.hidden;
      },
      setScene(id, options = {}) {
        const prev = results.get(id) || { routes: [] };
        if (Boolean(prev.scene?.xray) === Boolean(options.xray)) return;
        results.set(id, { ...prev, scene: { xray: Boolean(options.xray) } });
        if (id === workflow) update3D();
      },
      setOverlay(id, routes, frame) {
        const prev = results.get(id) || {};
        // Earthworks supplies all layers together. Irrigation updates its
        // raster independently while keeping pipe and bank geometry intact.
        results.set(id, frame ? { scene:prev.scene, ...frame, routes } : { ...prev, routes });
        if (id === workflow) refresh();
      },
      setRaster(id, raster, elevation, options = {}) {
        const prev = results.get(id) || { routes: [] };
        results.set(id, { ...prev, raster, elevation, water: options.water });
        if (id === workflow) refresh();
      },
      getDesignZ: (x, y) => analysis?.gradeAt(x, y) ?? NaN,
      download: (...args) => window.LandformIO.download(...args),
      exportRoutes: (name, routes) =>
        window.LandformIO.exportRoutes(site, name, routes),
      async importRoutes(file) {
        const original = site,
          conv = window.LandformIO.transform(site);
        if (!conv)
          throw Error(
            "A georeferenced field is required to locate imported lines.",
          );
        const features = await window.LandformIO.read(file);
        if (original !== site)
          throw Error("The study area changed. Choose the file again.");
        const routes = features
          .filter((f) => f.geometry.type === "LineString")
          .map((f) => ({
            name: f.properties?.name || "Installed tile",
            points: f.geometry.coordinates.map((p) => conv.toLocal(...p)),
          }));
        if (routes.reduce((sum, r) => sum + r.points.length, 0) > 50000)
          throw Error(
            "Crop the installed tile file to fewer than 50,000 vertices.",
          );
        const valid = routes.flatMap((r) =>
          window.LandformFieldCore.clipRoute(r.points, site.boundary).map(
            (points) => ({ ...r, points }),
          ),
        );
        if (!valid.length)
          throw Error("No imported line intersects this field.");
        return valid;
      },
    };
    function getRoutes(animatedFlow = false) {
      if (!designShown()) return emptyRoutes;
      const current = result();
      if (animatedFlow && current.annotations) return current.annotations;
      return current.routes || emptyRoutes;
    }
    /** @returns {import("./landscape/legend.ts").LegendSection[]} */
    function getLegend(view, animatedFlow, scene) {
      const sections = field?.getLegend() ?? [];
      if (!site || !designShown()) return sections;
      const U = window.LandformFieldUnits;
      const current = result();
      const raster = current.raster?.legend?.(U, rgba, current.raster.painted);
      if (raster) sections.unshift(raster);
      // Field AR paints this same composite canvas but extracts its own
      // clipped paths and markers. Never put desktop strokes on that key.
      if (view === "surface") return sections;
      const items = routeItems(getRoutes(animatedFlow), U);
      if (view === "terrain" && current.water && !scene?.groundwater && !scene?.subsurface && camera?.hasWater?.()) {
        items.push({
          color:window.LandformEngineeringScene.waterColor,
          label:workflow === "tile" ? "Modeled water table" : "Modeled water surface",
        });
      }
      if (items.length) {
        sections.push({ id:"field-" + workflow + "-routes", title:routeTitles[workflow], items });
      }
      return sections;
    }
    function renderMap(svg, animatedFlow = svg === map && mapFlowActive) {
      if (svg === map) mapFlowActive = animatedFlow;
      if (!site) return;
      if (svg === map) handles.render();
      let group = svg.querySelector("[data-field-work]");
      if (!group) {
        group = document.createElementNS(NS, "g");
        group.dataset.fieldWork = "";
        group.setAttribute("pointer-events", "none");
        svg.querySelector("[data-map-marks]").before(group);
      }
      const current = result(),
        key = [
          current,
          drawing?.points.length,
          drawing?.version,
          designShown(),
          animatedFlow,
          gps,
        ];
      if (group.cache && key.every((v, i) => group.cache[i] === v)) return;
      group.cache = key;
      group.replaceChildren();
      if (designShown() && current.raster) {
        const r = current.raster,
          img = document.createElementNS(NS, "image");
        for (const [a, v] of Object.entries({
          x: r.left,
          y: r.top,
          width: r.width,
          height: r.height,
          href: r.href,
          preserveAspectRatio: "none",
        }))
          img.setAttribute(a, v);
        group.append(img);
      }
      if (gps && drawing && svg === map) {
        for (const [radius, opacity] of [
          [gps.radius, 0.14],
          [Math.max(3, (site.dataset?.width || 1200) / 600), 1],
        ]) {
          const dot = document.createElementNS(NS, "circle");
          dot.dataset.deviceLocation = "";
          for (const [k, v] of Object.entries({
            cx: gps.point[0],
            cy: gps.point[1],
            r: radius,
            fill: "#1b68ba",
            "fill-opacity": opacity,
            stroke: "#165b9e",
            "vector-effect": "non-scaling-stroke",
          }))
            dot.setAttribute(k, v);
          group.append(dot);
        }
      }
      const routes = [...getRoutes(animatedFlow)];
      if (drawing)
        routes.push({ points: drawing.points, color: "#cc4b18", width: 3 });
      const paths = new Map();
      for (const r of routes) {
        if (!r.points?.length) continue;
        const color = r.color || "#006e77",
          width = r.width || 2,
          key = color + "|" + width + "|" + Boolean(r.dashed);
        if (!paths.has(key)) paths.set(key, { color, width, dashed:r.dashed, d: [] });
        const coords = r.points.map((p) => [p[0] ?? p.x, p[1] ?? p.y]);
        if (coords.length === 1) {
          const [x, y] = coords[0],
            circle = document.createElementNS(NS, "circle");
          circle.setAttribute("cx", x);
          circle.setAttribute("cy", y);
          circle.setAttribute(
            "r",
            Math.max(3, (site.dataset?.width || 1200) / 330),
          );
          circle.setAttribute("fill", color);
          group.append(circle);
        } else paths.get(key).d.push(window.LandformTerrain.pathFrom(coords));
      }
      for (const { color, width, d, dashed } of paths.values())
        if (d.length) {
          const path = document.createElementNS(NS, "path");
          for (const [a, v] of Object.entries({
            d: d.join(" "),
            stroke: color,
            "stroke-width": width,
            ...(dashed ? {"stroke-dasharray":"5 4"} : {}),
            "vector-effect": "non-scaling-stroke",
            fill: "none",
          }))
            path.setAttribute(a, v);
          group.append(path);
        }
    }
    function refreshSurface() {
      renderMap(map);
      field?.setEngineeringRaster?.(designShown() ? result().raster : null);
    }
    // A Landscape study uses different terrain. Temporarily withdraw the
    // drainage edit without changing the saved visibility or storm frame.
    function setDrainageContext(allow) {
      if (drainageContext === allow) return;
      drainageContext = allow;
      refreshSurface();
      syncTimeline();
    }
    function refresh() {
      refreshSurface();
      update3D();
    }
    function activate(id) {
      cancelDraw();
      if (workflow !== id) clock.hide();
      workflow = id;
      analysis?.activate(id);
      irrigation?.activate(id);
      syncTimeline();
      refresh();
    }
    field = window.LandformFieldTools.mount({
      root,
      camera,
      onWorkflow: activate,
      onReliefChange: () => {
        field?.applyMap(map);
        update3D();
      },
    });
    analysis = window.LandformEarthworks.mount(field.panels, api);
    irrigation = window.LandformIrrigation.mount(field.panels, api);
    const toggle = document.createElement("label");
    toggle.className = "field-display-switch";
    const check = document.createElement("input");
    check.type = "checkbox";
    check.checked = modelVisible;
    toggle.append(check, " Show design on atlas");
    root.querySelector(".ft-work-head").append(toggle);
    function setDesignVisible(visible) {
      if (visible === modelVisible) return;
      modelVisible = visible;
      check.checked = visible;
      onDesignVisibility?.(visible);
      syncTimeline();
      refresh();
    }
    check.onchange = () => setDesignVisible(check.checked);
    drawBar.querySelector("[data-finish]").onclick = finish;
    drawBar.querySelector("[data-undo]").onclick = () => {
      drawing.points.pop();
      refreshDraw();
    };
    drawBar.querySelector("[data-cancel]").onclick = () => cancelDraw(true);
    drawBar.querySelector("[data-locate]").onclick = () => {
      const conv = window.LandformIO.transform(site),
        target = drawing;
      if (!conv || !navigator.geolocation) {
        status.textContent =
          "GPS placement needs a georeferenced study area and browser location access.";
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (drawing === target)
            addPoint(conv.toLocal(pos.coords.longitude, pos.coords.latitude));
        },
        () => {
          if (drawing === target)
            status.textContent =
              "Location unavailable. Choose a point on the map.";
        },
        { enableHighAccuracy: true, timeout: 12000 },
      );
    };
    return {
      field,
      refreshStorage() {
        analysis.refresh();
        irrigation.refresh();
      },
      setDesignVisible,
      setDrainageContext,
      draw: api.draw,
      projectField: () => ({...analysis.projectField(), irrigation: irrigation.projectField()}),
      addPoint,
      cancelDraw,
      renderMap,
      setSite(next) {
        if (site === next) return;
        cancelDraw();
        scenarios.clear();
        clock.hide();
        results.clear();
        grid = null;
        site = next;
        storageIdentity = JSON.stringify([
          site.name,
          site.dataset?.crs,
          site.dataset?.referenceFrame || site.dataset?.extent,
          site.dataset?.spacing,
          site.dataset?.source?.name,
          site.boundary,
        ]);
        transform = window.LandformIO.transform(site);
        readout.hidden = true;
        field.setSite(next);
        field.setEngineeringRaster?.(null);
        analysis.refresh();
        irrigation.refresh();
      },
      getRoutes,
      getLegend,
      getRouteLegend: () => routeItems(getRoutes(false), window.LandformFieldUnits),
      getFlowLinks: () => designShown() ? result().flowLinks ?? null : null,
      getFlowSource: () => designShown() ? result().flowSource ?? null : null,
      getScene: () => designShown() ? result().scene : null,
      getWater: () => designShown() ? result().water : null,
      getInspectionPoint: () => api.terrainInspectionVisible() ? inspectionPoint : null,
      getElevation: () => (designShown() ? result().elevation : null),
      getReport: () => analysis.report(workflow),
    };
  }
  return { mount };
})();
