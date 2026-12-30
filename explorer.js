"use strict";

window.LandformExplorer = (() => {
  const styleUrl = "https://tiles.openfreemap.org/styles/liberty";
  const stylesPath = "assets/vendor-map/maplibre-gl.css";
  const libraryPath = "assets/vendor-map/maplibre-gl.js";
  const previewRadius = 400;
  const metersPerDegree = 111195;
  const mercatorLimit = 85.05;
  const maxCorners = 1200;
  const decimalPair = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*(?:[,;]\s*|\s+)([+-]?(?:\d+(?:\.\d+)?|\.\d+))$/;
  const hemispherePair = /^([\d\s.+°º′’'"″:−-]+)\s*([NSWE])[,;\s]*([\d\s.+°º′’'"″:−-]+)\s*([NSWE])$/i;
  const validPoint = ({ lat, lon }) => Number.isFinite(lat) && Number.isFinite(lon) &&
    Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  const wrapLongitude = lon => ((lon + 180) % 360 + 360) % 360 - 180;
  const unwrapLongitude = (lon, near) => near + wrapLongitude(lon - near);
  const icon = name => '<svg class="od-icon" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
  let mapLibrary;

  function loadMapLibrary() {
    if (window.maplibregl) return Promise.resolve(window.maplibregl);
    if (mapLibrary) return mapLibrary;
    if (!document.querySelector("[data-explorer-map-css]")) {
      const css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = new URL(stylesPath, document.baseURI).href;
      css.dataset.explorerMapCss = "";
      document.head.append(css);
    }
    mapLibrary = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = new URL(libraryPath, document.baseURI).href;
      script.onload = () => resolve(window.maplibregl);
      script.onerror = () => {
        script.remove();
        mapLibrary = undefined;
        reject(new Error("The map tools couldn’t load."));
      };
      document.head.append(script);
    });
    return mapLibrary;
  }

  function signedDegrees(text, direction) {
    const parts = text.replace(/[°º′’'"″:]/g, " ").trim().split(/\s+/);
    if (parts.length > 3 || !parts.every(part => /^\+?(?:\d+(?:\.\d+)?|\.\d+)$/.test(part))) {
      throw new Error("Enter degrees, minutes and seconds with N, S, E or W.");
    }
    const [degrees, minutes = 0, seconds = 0] = parts.map(Number);
    if (minutes >= 60 || seconds >= 60) throw new Error("GPS minutes and seconds must be below 60.");
    return ("SW".includes(direction) ? -1 : 1) * (degrees + minutes / 60 + seconds / 3600);
  }

  function parseCoordinates(value) {
    const text = value.trim().replace(/−/g, "-");
    const decimal = text.match(decimalPair);
    const hemispheres = text.match(hemispherePair);
    let location;
    if (decimal) {
      location = { lat: Number(decimal[1]), lon: Number(decimal[2]) };
    } else if (hemispheres) {
      const [, first, firstAxis, second, secondAxis] = hemispheres;
      const a = firstAxis.toUpperCase();
      const b = secondAxis.toUpperCase();
      const firstIsLat = "NS".includes(a);
      if (firstIsLat === "NS".includes(b)) throw new Error("Enter one latitude and one longitude.");
      const firstCoordinate = signedDegrees(first, a);
      const secondCoordinate = signedDegrees(second, b);
      location = firstIsLat ? { lat: firstCoordinate, lon: secondCoordinate } : { lat: secondCoordinate, lon: firstCoordinate };
    } else {
      return null;
    }
    if (!validPoint(location)) throw new Error("Latitude must be between −90 and 90. Longitude must be between −180 and 180.");
    return location;
  }

  function previewRectangle({ lat, lon }, radius = previewRadius) {
    const latitudePad = radius / metersPerDegree;
    const longitudePad = latitudePad / Math.cos(lat * Math.PI / 180);
    return [
      [lon - longitudePad, lat - latitudePad],
      [lon + longitudePad, lat - latitudePad],
      [lon + longitudePad, lat + latitudePad],
      [lon - longitudePad, lat + latitudePad]
    ];
  }

  function coordinatesText({ lat, lon }) {
    return lat.toFixed(5) + ", " + lon.toFixed(5);
  }

  function polygonSquareMeters(points) {
    const origin = points[0];
    const metersPerLongitude = metersPerDegree * Math.cos(origin[1] * Math.PI / 180);
    const projected = points.map(([lon, lat]) => [
      (unwrapLongitude(lon, origin[0]) - origin[0]) * metersPerLongitude,
      (lat - origin[1]) * metersPerDegree
    ]);
    const area = projected.reduce((sum, [x, y], index) => {
      const [nextX, nextY] = projected[(index + 1) % projected.length];
      return sum + x * nextY - y * nextX;
    }, 0);
    return Math.abs(area) / 2;
  }

  const simplePolygon = points => window.LandformTerrain.simplePolygon(points, 1e-12);

  function readGeoJSON(text) {
    let feature;
    try {
      feature = JSON.parse(text);
    } catch {
      throw new Error("The file isn’t valid GeoJSON.");
    }
    if (feature?.type === "FeatureCollection" && feature.features?.length === 1) feature = feature.features[0];
    if (feature?.type === "Feature") feature = feature.geometry;
    if (feature?.type !== "Polygon" || !Array.isArray(feature.coordinates) || feature.coordinates.length !== 1) {
      throw new Error("Import one WGS84 polygon with a single outline. Multiple parcels and holes need separate study areas.");
    }
    const ring = feature.coordinates[0];
    if (!Array.isArray(ring) || ring.length < 4 || ring.length > maxCorners + 1 ||
        !ring.every(point => Array.isArray(point) && point.length >= 2 && validPoint({ lon: point[0], lat: point[1] }))) {
      throw new Error("Use a closed outline with 3 to " + maxCorners + " GPS corners in longitude, latitude order.");
    }
    if (ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1]) {
      throw new Error("Close the polygon in your GeoJSON file by repeating its first corner.");
    }
    const origin = ring[0][0];
    const points = ring.slice(0, -1).map(([lon, lat]) => [unwrapLongitude(lon, origin), lat]);
    if (new Set(points.map(point => point.join(","))).size !== points.length ||
        !simplePolygon(points) || polygonSquareMeters(points) < 25) {
      throw new Error("Use an outline with a usable area and edges that do not cross.");
    }
    return points;
  }

  function makeDialog() {
    const dialog = document.createElement("dialog");
    dialog.id = "property-explorer";
    dialog.className = "property-explorer";
    dialog.setAttribute("aria-labelledby", "explorer-title");
    dialog.innerHTML = `
      <header class="explorer-header">
        <div class="explorer-heading">${icon("map")}<h2 id="explorer-title">Property explorer</h2></div>
        <section class="explorer-search" aria-label="Place search">
          <form data-ui="form" role="search">
            <label class="visually-hidden" for="explorer-query">Address or GPS coordinates</label>
            <div class="explorer-search-field">
              ${icon("search")}
              <input id="explorer-query" data-ui="query" type="search" placeholder="Address or GPS" autocomplete="off" maxlength="240" required>
              <button class="button primary" data-ui="search" type="submit">Find</button>
            </div>
          </form>
          <span class="visually-hidden" data-ui="search-announcement" role="status"></span>
          <div class="explorer-search-popover" data-ui="search-popover" hidden>
            <div class="explorer-search-feedback">
              <p class="explorer-help" data-ui="search-status"></p>
              <button class="button icon-button" data-ui="dismiss-search" type="button" aria-label="Dismiss search feedback">${icon("close")}</button>
            </div>
            <ul class="explorer-results" data-ui="results" aria-label="Matching locations" hidden></ul>
            <button class="button quiet" type="button" data-ui="census" hidden>Try US Census address search</button>
            <p class="explorer-search-credit" data-ui="search-credit" hidden>Address search by <a href="https://github.com/komoot/photon" target="_blank" rel="noopener noreferrer">Photon</a> using <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap data</a>.</p>
          </div>
        </section>
        <div class="explorer-header-actions">
          <button class="button explorer-header-tool" data-ui="gps" type="button" aria-label="My location" title="My location">${icon("target")}<span>My location</span></button>
          <button class="button explorer-header-tool" data-ui="import" type="button" aria-label="Import outline" title="Import outline">${icon("draw")}<span>Import outline</span></button>
          <input data-ui="outline-file" type="file" accept=".geojson,.json,.kml,.kmz,.zip,.shp" hidden>
          <button class="button icon-button explorer-close" data-ui="close" type="button" aria-label="Close property explorer">${icon("close")}</button>
        </div>
      </header>
      <div class="explorer-body">
        <section class="explorer-map-frame" aria-label="Interactive location map">
          <div class="explorer-map" data-ui="map"></div>
          <div class="explorer-preview">
            <label><input type="checkbox" data-ui="terrain-preview"> Terrain preview</label>
            <button type="button" data-ui="probe-center" hidden>Check survey at center</button>
            <span data-ui="terrain-key" hidden>Shadows show relief. Read elevation at the pointer or map center.</span>
            <output data-ui="terrain-reading" hidden></output>
          </div>
          <div class="explorer-map-center" data-ui="center" aria-hidden="true" hidden>${icon("target")}</div>
          <div class="explorer-map-message" data-ui="map-status" role="status">
            <span data-ui="map-message">Loading the world map…</span>
            <button class="button" data-ui="retry-map" type="button" hidden>Retry map</button>
          </div>
          <div class="explorer-attribution">
            <a data-ui="terrain-credit" href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener" hidden>Mapzen · terrain sources</a>
            <a href="https://openfreemap.org/" target="_blank" rel="noopener noreferrer">OpenFreeMap</a>
            <a href="https://openmaptiles.org/" target="_blank" rel="noopener noreferrer">© OpenMapTiles</a>
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap</a>
          </div>
        </section>
        <section class="explorer-selection" aria-label="Selected study area">
          <div class="explorer-dock-head">
            <div class="explorer-location">
              <span class="explorer-location-icon">${icon("pin")}</span>
              <div class="explorer-location-text">
                <h3 data-ui="location-name">Choose a property</h3>
                <p class="explorer-location-coordinates" data-ui="coordinates">Search or place a pin on the map.</p>
              </div>
            </div>
            <button class="button explorer-dock-toggle" data-ui="toggle-details" type="button" aria-controls="explorer-details" aria-expanded="false" hidden>
              <span data-ui="toggle-label">Boundary tools</span>${icon("chevron")}
            </button>
          </div>
          <div class="explorer-details" id="explorer-details" data-ui="details" hidden>
            <label class="explorer-field-choice" data-ui="field-choice-row" hidden>Imported field<select data-ui="field-choice"></select></label>
            <div class="explorer-area" data-ui="area-panel" hidden>
              <div class="explorer-area-title"><h3>Study area</h3><output data-ui="area-size">800 m × 800 m</output></div>
              <p class="explorer-help" data-ui="area-description">The preview uses an 800 m square around the pin.</p>
              <label class="explorer-field-choice" data-ui="size-label">Square width<select data-ui="area-width">
                <option value="200">200 m</option><option value="400">400 m</option><option value="800" selected>800 m</option>
                <option value="1600">1.6 km</option><option value="5000">5 km</option><option value="20000">20 km</option>
              </select></label>
              <div class="explorer-area-actions">
                <button class="button" data-ui="draw" type="button">${icon("draw")} Draw boundary</button>
                <button class="button" data-ui="edit" type="button">Edit corners</button>
                <button class="button" data-ui="move" type="button" aria-pressed="false">${icon("pin")} Move pin</button>
                <button class="button" data-ui="fit" type="button" hidden>Fit study area</button>
                <button class="button primary" data-ui="finish" type="button" hidden>Finish boundary</button>
                <button class="button" data-ui="undo" type="button" hidden>Undo</button>
                <button class="button quiet" data-ui="cancel-draw" type="button" hidden>Cancel</button>
                <button class="button quiet" data-ui="reset" type="button" hidden>Use preview area</button>
              </div>
            </div>
          </div>
          <div class="explorer-submit">
            <p data-ui="load-status" class="explorer-help" role="status" hidden></p>
            <div id="explorer-imagery" class="explorer-help" data-ui="imagery" hidden>For imagery, USGS receives the study bounds in US coverage. Elsewhere, Element 84 Earth Search receives the bounds and AWS supplies Sentinel-2 scenes. Zoom may request finer detail.</div>
            <label class="explorer-landscape"><input type="checkbox" data-ui="landscape"> Open in 3D Landscape</label>
            <button class="button primary" data-ui="load" type="button" aria-describedby="explorer-imagery" disabled>Load property terrain</button>
          </div>
        </section>
      </div>`;
    document.body.append(dialog);
    return dialog;
  }

  function create({ button, onLoad, onExpiredSession, apiBase, initialLocation, viewKey = "landform-explorer-camera-v1" } = {}) {
    if (!button || typeof onLoad !== "function") return;
    const dialog = makeDialog();
    const elements = Object.fromEntries(Array.from(dialog.querySelectorAll("[data-ui]"), el => [el.dataset.ui, el]));
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const stackedLayout = window.matchMedia("(max-width: 720px) and (orientation: portrait)");
    let toolsOpen = false;
    let keepStudyAreaInView = true;
    let map, scale;
    let pin;
    let outline;
    let editPoints = [];
    let mode = "explore";
    let marker;
    const cornerHandles=[];
    let locationVersion=0,locating=false;
    let importedChoices=[];
    let importVersion=0, importing=false, rejectedName="";
    let savedView;
    try {
      const v=JSON.parse(localStorage.getItem(viewKey));
      if(v && validPoint(v) && Math.abs(v.lat)<mercatorLimit && Number.isFinite(v.zoom) && v.zoom>=0 && v.zoom<=20)
        savedView=v;
      if(savedView){
        const size = elements["area-width"];
        if ([...size.options].some(o => o.value === v.areaWidth)) size.value = v.areaWidth;
        keepStudyAreaInView=false;
        if(v.pin && validPoint(v.pin) && typeof v.pin.name==="string"){
          const savedOutline=v.outline?readGeoJSON(JSON.stringify({type:"Polygon",coordinates:[v.outline]})):null;
          pin={lat:v.pin.lat,lon:v.pin.lon,name:v.pin.name.slice(0,200)};
          outline=savedOutline;
        }
      }
    } catch {}
    function storeCamera(){
      if(!map || !dialog.open)return;
      const c=map.getCenter();
      const ring=outline?.map(([lon,lat])=>[wrapLongitude(lon),lat]);
      savedView={lat:c.lat,lon:wrapLongitude(c.lng),zoom:map.getZoom(),pin,areaWidth:elements["area-width"].value,outline:ring?[...ring,ring[0]]:null};
      try{localStorage.setItem(viewKey,JSON.stringify(savedView));}catch{}
    }
    function leaveImport(){
      importVersion++; importing=false; rejectedName=""; importedChoices=[];
      elements["field-choice-row"].hidden=true;
    }
    let mapLoading = false;
    let searchController;
    let terrainController;
    const addressCache = new Map();
    function preview() { return previewRectangle(pin, Number(elements["area-width"].value) / 2); }
    elements["area-width"].onchange = () => {
      keepStudyAreaInView = true;
      render();
      if (map && pin && Math.abs(pin.lat) < mercatorLimit) fitStudyArea();
      storeCamera();
    };

    function setMapStatus(message, retry = false) {
      elements["map-status"].hidden = !message;
      elements["map-message"].textContent = message;
      elements["retry-map"].hidden = !retry;
    }

    function setSearchStatus(message, error = false, show = error) {
      elements["search-status"].textContent = message;
      elements["search-status"].classList.toggle("is-error", error);
      elements["search-announcement"].textContent = message;
      elements["search-popover"].hidden = !show;
    }

    function dismissSearch() {
      searchController?.abort();
      searchController = null;
      elements.form.removeAttribute("aria-busy");
      setSearchStatus("");
      elements["search-credit"].hidden = true;
      elements.census.hidden = true;
      showResults([]);
    }

    function expireSession(error) {
      if (!dialog.open || !onExpiredSession || error?.status !== 401) return false;
      onExpiredSession(error);
      return true;
    }

    function setLoadStatus(message, error = false) {
      const current = elements["load-status"];
      current.textContent = message;
      current.hidden = !message;
      current.classList.toggle("is-error", error);
      dialog.toggleAttribute("data-has-load-status", Boolean(message));
    }

    function render() {
      const drawing = mode === "draw";
      const shifting = mode === "move";
      const loading = Boolean(terrainController);
      const drawable = Boolean(pin && map && Math.abs(pin.lat) < mercatorLimit);
      const stacked = stackedLayout.matches;
      const detailsVisible = (Boolean(pin) && (!stacked || toolsOpen || drawing || shifting)) || Boolean(rejectedName && importedChoices.length);
      dialog.dataset.mode = mode;
      elements["location-name"].textContent = pin?.name || rejectedName || "Choose a property";
      elements["location-name"].title = pin?.name || rejectedName;
      elements.coordinates.textContent = pin ? coordinatesText(pin) : rejectedName ? "Select another field or draw a new outline." : "Search or place a pin on the map.";
      elements["area-panel"].hidden = !pin;
      elements.details.hidden = !detailsVisible;
      const toggle = elements["toggle-details"];
      toggle.hidden = !stacked || !pin || drawing || shifting;
      toggle.setAttribute("aria-expanded", String(detailsVisible));
      elements["toggle-label"].textContent = detailsVisible ? "Hide tools" : "Boundary tools";
      elements.draw.hidden = drawing;
      elements.edit.hidden = drawing || !drawable;
      elements.edit.disabled = loading;
      elements.gps.disabled = loading || locating || !navigator.geolocation;
      elements.move.hidden = drawing || Boolean(outline);
      elements.move.setAttribute("aria-pressed", String(shifting));
      elements.fit.hidden = drawing || !drawable;
      elements.finish.hidden = !drawing;
      elements.undo.hidden = !drawing;
      elements["cancel-draw"].hidden = !drawing;
      elements.reset.hidden = !outline || drawing;
      elements.center.hidden = !drawing && !shifting;
      elements.draw.disabled = !drawable || loading;
      elements.move.disabled = !drawable || loading;
      elements.fit.disabled = loading;
      elements.finish.disabled = editPoints.length < 3;
      elements.undo.disabled = editPoints.length === 0;
      elements.reset.disabled = loading;
      elements.query.disabled = loading;
      elements.search.disabled = loading;
      elements.import.disabled = loading;
      elements["field-choice"].disabled = loading || importing || drawing || shifting;
      elements.load.disabled = (!pin || drawing || shifting || importing) && !loading;
      elements.load.hidden = drawing && !loading;
      elements.imagery.hidden = elements.load.disabled || loading;
      elements.load.textContent = loading ? "Cancel loading" : "Load property terrain";
      elements.load.classList.toggle("quiet", loading);
      elements.load.classList.toggle("primary", !loading);
      elements["size-label"].hidden = Boolean(drawing || outline || shifting);
      elements["area-width"].disabled = loading;
      elements.landscape.disabled = loading;
      elements["area-size"].textContent = drawing ? editPoints.length + (editPoints.length === 1 ? " corner" : " corners")
        : outline ? window.LandformFieldUnits.format(polygonSquareMeters(outline) / 4046.8564224,"acres",1)
          : window.LandformFieldUnits.format(Number(elements["area-width"].value)/.3048,"ft",0)+" square";
      elements["area-description"].textContent = drawing ? "Click the map or press Enter to add corners. Drag a corner to move it."
        : shifting ? "Tap the map or press Enter to move the pin."
          : outline ? "Terrain will be clipped to this outline."
            : "Preview around the selected pin.";
      elements.map.classList.toggle("explorer-map-editing", drawing || shifting);
      updateGeometry();
    }

    function cornerPosition(index,lngLat) {
      const lon=unwrapLongitude(wrapLongitude(lngLat.lng),pin.lon);
      if(Number.isFinite(lon) && Number.isFinite(lngLat.lat)) editPoints[index]=[lon,Math.max(-mercatorLimit,Math.min(mercatorLimit,lngLat.lat))];
    }

    function syncCorners(points) {
      while (cornerHandles.length>points.length) cornerHandles.pop().remove();
      points.forEach((p,index)=>{
        if(cornerHandles[index]) { cornerHandles[index].setLngLat(p); return; }
        const el=document.createElement("button");
        el.type="button"; el.className="explorer-corner-handle";
        el.setAttribute("aria-label","Move boundary corner "+(index+1));
        el.title="Drag or use the arrow keys to move corner "+(index+1);
        el.setAttribute("aria-keyshortcuts","ArrowUp ArrowDown ArrowLeft ArrowRight");
        const corner=new window.maplibregl.Marker({element:el,draggable:true,anchor:"center"}).setLngLat(p).addTo(map);
        el.addEventListener("click",e=>e.stopPropagation());
        const move=()=>{cornerPosition(index,corner.getLngLat());updateGeometry();};
        corner.on("drag",move);corner.on("dragend",()=>{move();setLoadStatus("Corner "+(index+1)+" moved.");});
        el.addEventListener("keydown",e=>{
          const d={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
          if(!d)return;
          e.preventDefault();e.stopPropagation();
          const pos=map.project(editPoints[index]),step=e.shiftKey?12:2;
          cornerPosition(index,map.unproject([pos.x+d[0]*step,pos.y+d[1]*step]));updateGeometry();
          setLoadStatus("Corner "+(index+1)+" · "+coordinatesText({lat:editPoints[index][1],lon:wrapLongitude(editPoints[index][0])}));
        });
        cornerHandles.push(corner);
      });
    }

    function updateGeometry() {
      if (!map) return;
      const source = map.getSource("explorer-study-area");
      if (!source) return;
      if (pin && Math.abs(pin.lat) < mercatorLimit) {
        const position = [pin.lon, pin.lat];
        if (!marker) {
          const point = document.createElement("span");
          point.className = "explorer-pin";
          point.setAttribute("aria-hidden", "true");
          marker = new window.maplibregl.Marker({ element: point, anchor: "bottom" }).setLngLat(position).addTo(map);
        } else {
          marker.setLngLat(position);
        }
      } else if (marker) {
        marker.remove();
        marker = undefined;
      }
      const draft = mode === "draw";
      const active = draft ? editPoints : outline || (pin && Math.abs(pin.lat) < mercatorLimit ? preview() : []);
      const features = [];
      if (active.length >= 3 && !draft) {
        features.push({ type: "Feature", properties: { type: "boundary" },
          geometry: { type: "Polygon", coordinates: [[...active, active[0]]] } });
      }
      if (active.length >= 2 && draft) {
        features.push({ type: "Feature", properties: { type: "draft" }, geometry: { type: "LineString", coordinates: active } });
      }
      if (draft) {
        for (const point of active) {
          features.push({ type: "Feature", properties: { type: "vertex" }, geometry: { type: "Point", coordinates: point } });
        }
      }
      source.setData({ type: "FeatureCollection", features });
      syncCorners(draft?active:[]);
    }

    function fitStudyArea(animate = true) {
      keepStudyAreaInView = true;
      if (!map || !pin || Math.abs(pin.lat) >= mercatorLimit) return;
      const size = Math.min(elements.map.clientWidth, elements.map.clientHeight);
      if (size < 40) return;
      const points = outline || preview();
      const bounds = points.reduce((result, point) => result.extend(point), new window.maplibregl.LngLatBounds(points[0], points[0]));
      const padding = Math.min(48, Math.max(12, Math.floor(size * .09)));
      map.fitBounds(bounds, { padding, maxZoom: 17, duration: animate && !reduceMotion.matches ? 440 : 0 });
    }

    function resizeMap() {
      if (!map || !dialog.open) return;
      map.resize();
      if (keepStudyAreaInView && mode === "explore") fitStudyArea(false);
    }

    const resizeObserver = new ResizeObserver(resizeMap);
    resizeObserver.observe(elements.map);
    stackedLayout.addEventListener("change", render);

    function selectPin(result, focusArea = true, fromImport = false) {
      locationVersion++; locating=false;
      if (terrainController) return;
      if(!fromImport) leaveImport();
      rejectedName="";
      pin = { ...result, name: result.name || "Map pin", lon: wrapLongitude(result.lon) };
      outline = null;
      editPoints = [];
      mode = "explore";
      keepStudyAreaInView = focusArea;
      if (focusArea && map) {
        if (Math.abs(pin.lat) < mercatorLimit) fitStudyArea();
        else map.jumpTo({ center: [pin.lon, Math.sign(pin.lat) * mercatorLimit], zoom: 4 });
      }
      setLoadStatus("");
      render();storeCamera();
    }

    function useMapPosition(position) {
      if (terrainController || !position) return;
      const lon = wrapLongitude(position.lng);
      const { lat } = position;
      if (mode === "draw" && pin) {
        if (editPoints.length >= maxCorners) {
          setLoadStatus("Finish the boundary or undo a corner. The limit is " + maxCorners + ".", true);
          return;
        }
        const unwrapped = unwrapLongitude(lon, pin.lon);
        if (editPoints.some(([x, y]) => Math.hypot(x - unwrapped, y - lat) < 0.000001)) return;
        editPoints.push([unwrapped, lat]);
        setLoadStatus("");
        render();
      } else if (mode === "move" || !pin) {
        selectPin({ lat, lon, name: "Map pin" }, false);
      }
    }

    const previewUrl="https://s3.amazonaws.com/elevation-tiles-prod/terrarium";
    const pixelsByTile=new Map();
    let probeTimer,probeRequest,probeSerial=0,probePoint;
    function stopProbe(){clearTimeout(probeTimer);probeRequest?.abort();probeRequest=null;probeSerial++;}
    function queueProbe(lngLat) {
      if(!elements["terrain-preview"].checked || !dialog.open)return;
      stopProbe();
      probePoint=lngLat;
      const serial=probeSerial;
      probeTimer=setTimeout(async()=>{
        const z=Math.max(0,Math.min(15,Math.floor(map.getZoom()))),n=2**z;
        const lon=wrapLongitude(lngLat.lng),lat=Math.min(85.05,Math.max(-85.05,lngLat.lat));
        const xf=(lon+180)/360*n,yf=(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*n;
        const tx=Math.floor(xf),ty=Math.floor(yf),key=[z,tx,ty].join("/");
        const text=elements["terrain-reading"];
        text.textContent="Reading preview elevation…";
        const controller=new AbortController();probeRequest=controller;
        try{
          let tile=pixelsByTile.get(key);
          if(!tile){
            const response=await fetch(previewUrl+"/"+key+".png",{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(9000)])});
            if(!response.ok)throw Error();
            const bitmap=await createImageBitmap(await response.blob(),{colorSpaceConversion:"none"});
            if(serial!==probeSerial){bitmap.close();return;}
            const ctx=document.createElement("canvas").getContext("2d");
            ctx.canvas.width=bitmap.width;ctx.canvas.height=bitmap.height;
            ctx.drawImage(bitmap,0,0);bitmap.close();
            tile=ctx.getImageData(0,0,ctx.canvas.width,ctx.canvas.height);
            if(pixelsByTile.size>=12)pixelsByTile.delete(pixelsByTile.keys().next().value);
            pixelsByTile.set(key,tile);
          }
          if(serial!==probeSerial)return;
          const offset=(Math.floor((yf-ty)*tile.height)*tile.width+Math.floor((xf-tx)*tile.width))*4;
          if(!tile.data[offset+3])throw Error();
          const meters=tile.data[offset]*256+tile.data[offset+1]+tile.data[offset+2]/256-32768;
          const format=window.LandformFieldUnits.format;
          const pixel=40075017*Math.cos(lat*Math.PI/180)/(n*tile.width);
          text.textContent=coordinatesText({lon,lat})+" · "+format(meters/.3048,"ft",1)+" · Mapzen regional mosaic, "+format(pixel/.3048,"ft",1)+" display pixel. Source resolution varies.";
        }catch{if(serial===probeSerial)text.textContent="Preview elevation unavailable at this location.";}
      },180);
    }
    function previewLayer(){
      const enabled=elements["terrain-preview"].checked;
      if(!map || !map.isStyleLoaded()&&!map.getSource("explorer-study-area"))return;
      if(enabled&&!map.getSource("explorer-terrain")){
        map.addSource("explorer-terrain",{type:"raster-dem",tiles:[previewUrl+"/{z}/{x}/{y}.png"],encoding:"terrarium",tileSize:256,maxzoom:15});
        map.addLayer({id:"explorer-hillshade",type:"hillshade",source:"explorer-terrain",paint:{"hillshade-exaggeration":.65}},"explorer-area-fill");
      }
      if(map.getLayer("explorer-hillshade"))map.setLayoutProperty("explorer-hillshade","visibility",enabled?"visible":"none");
    }
    function showPreviewControls(enabled) {
      for(const k of ["terrain-reading","terrain-credit","probe-center","terrain-key"])elements[k].hidden=!enabled;
    }
    elements["terrain-preview"].onchange=()=>{
      const enabled=elements["terrain-preview"].checked;stopProbe();
      showPreviewControls(enabled);
      if(enabled){elements["terrain-reading"].textContent="Mapzen terrain mosaic · regional reconnaissance.";if(map)queueProbe(map.getCenter());}
      previewLayer();
    };
    elements["probe-center"].onclick=async()=>{
      if(!map)return;
      stopProbe();
      const serial=probeSerial, controller=new AbortController();
      probeRequest=controller;
      const center=map.getCenter(), lon=wrapLongitude(center.lng),lat=center.lat;
      const text=elements["terrain-reading"];
      text.textContent="Checking survey at "+coordinatesText({lon,lat})+"…";
      try{
        const {surveyAtPoint}=await import("./live-terrain.mjs");
        if(serial!==probeSerial)return;
        const sample=await surveyAtPoint({lon,lat,signal:controller.signal});
        if(serial!==probeSerial)return;
        if(!sample){text.textContent="No published survey sample returned at "+coordinatesText({lon,lat})+".";return;}
        const {source,meters}=sample,fmt=window.LandformFieldUnits.format;
        const spacing=source.nativeSpacing?fmt(source.nativeSpacing/.3048,"ft",1)+" native spacing":"native spacing unknown";
        text.textContent=coordinatesText({lon,lat})+" · "+fmt(meters/.3048,"ft",1)+" · "+source.name+" · "+spacing+" · "+(source.verticalDatum||"vertical datum unconfirmed");
      } catch (error) {
        if (serial !== probeSerial || !dialog.open || expireSession(error)) return;
        text.textContent = error.status === 403 ? "The survey provider declined access."
          : error.status === 410 ? "This survey is no longer available."
          : "Survey query unavailable. Use the terrain preview or retry.";
      }
    };
    function addMapLayers() {
      if (map.getSource("explorer-study-area")) return;
      map.addSource("explorer-study-area", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({
        id: "explorer-area-fill", type: "fill", source: "explorer-study-area", filter: ["==", ["get", "type"], "boundary"],
        paint: { "fill-color": "#116f5d", "fill-opacity": 0.14 }
      });
      map.addLayer({
        id: "explorer-area-outline", type: "line", source: "explorer-study-area", filter: ["!=", ["get", "type"], "vertex"],
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#075745", "line-width": 2.7, "line-dasharray": [2.4, 1.8] }
      });
      map.addLayer({
        id: "explorer-area-corners", type: "circle", source: "explorer-study-area", filter: ["==", ["get", "type"], "vertex"],
        paint: { "circle-color": "#075745", "circle-radius": 5, "circle-stroke-color": "#ffffff", "circle-stroke-width": 2 }
      });
      previewLayer();render();
    }

    function loadBasemap() {
      setMapStatus("Loading the world map…");
      map.setStyle(styleUrl, { diff: false });
    }

    const units = window.LandformFieldUnits;
    units.subscribe(() => {
      if (!map) return;
      scale?.setUnit(units.isMetric() ? "metric" : "imperial");
      render();
      if (probePoint) queueProbe(probePoint);
    });

    async function startMap() {
      if (mapLoading || map) return;
      mapLoading = true;
      setMapStatus("Loading the world map…");
      try {
        const library = await loadMapLibrary();
        if (!dialog.open) return;
        map = new library.Map({
          container: elements.map,
          style: styleUrl,
          center: savedView ? [savedView.lon,savedView.lat] : pin && Math.abs(pin.lat) < mercatorLimit ? [pin.lon, pin.lat] : [-48, 35],
          zoom: savedView ? savedView.zoom : pin && Math.abs(pin.lat) < mercatorLimit ? 14 : 2,
          maxZoom: 20,
          attributionControl: false,
          dragRotate: false,
          pitchWithRotate: false,
          touchPitch: false
        });
        map.touchZoomRotate.disableRotation();
        map.addControl(new library.NavigationControl({ showCompass: false }), "bottom-right");
        scale=new library.ScaleControl({unit:units.isMetric()?"metric":"imperial"});
        map.addControl(scale,"bottom-left");
        map.on("moveend",storeCamera);
        map.on("movestart", event => {
          if (event.originalEvent) keepStudyAreaInView = false;
        });
        map.getCanvas().setAttribute("aria-label", "Property map. Use arrow keys to pan, plus and minus to zoom, and Enter to place a pin or boundary corner.");
        map.getCanvas().addEventListener("keydown", event => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          useMapPosition(map.getCenter());
        });
        map.on("mousemove",event=>queueProbe(event.lngLat));
        map.on("click",event=>{queueProbe(event.lngLat);useMapPosition(event.lngLat);});
        let currentBasemap = false;
        map.on("style.load", () => {
          addMapLayers();
          const config = map.getStyle();
          currentBasemap = Boolean(config.sources.openmaptiles);
        });
        map.on("idle", () => {
          if (currentBasemap) setMapStatus("");
        });
        map.on("error", event => {
          if(event.sourceId==="explorer-terrain")return;
          if (!dialog.open || map.getSource("openmaptiles") || map.getSource("explorer-study-area")) return;
          setMapStatus("The basemap couldn’t load. You can still search by coordinates.", true);
          map.setStyle({ version: 8, sources: {}, layers: [
            { id: "unavailable-background", type: "background", paint: { "background-color": "#e3ebe4" } }
          ] }, { diff: false });
        });
        map.on("load", () => {
          if (currentBasemap) resizeMap();
        });
      } catch (error) {
        if (dialog.open) setMapStatus(error.message || "The map isn’t available in this browser.", true);
      } finally {
        mapLoading = false;
        if (dialog.open) render();
      }
    }

    function showResults(results) {
      elements.results.replaceChildren();
      for (const result of results) {
        const item = document.createElement("li");
        const choice = document.createElement("button");
        choice.type = "button";
        choice.className = "explorer-result";
        const label = document.createElement("strong");
        label.textContent = result.name;
        const detail = document.createElement("small");
        detail.textContent = [result.detail || coordinatesText(result), result.source].filter(Boolean).join(" · ");
        choice.append(label, detail);
        choice.addEventListener("click", () => {
          selectPin(result);
          showResults([]);
          setSearchStatus("Pin selected. Confirm the study area on the map.");
          storeCamera();elements.load.focus({ preventScroll: true });
        });
        item.append(choice);
        elements.results.append(item);
      }
      elements.results.hidden = !results.length;
    }

    async function findAddress(value, signal, census) {
      const key = (census ? "census:" : "world:") + value.replace(/\s+/g, " ").toLowerCase();
      if (addressCache.has(key)) return addressCache.get(key);
      const endpoint = new URL("/api/search", apiBase || location.origin);
      const sameOrigin = endpoint.origin === location.origin;
      const headers = { "Content-Type": "application/json" };
      const response = await fetch(endpoint, {
        method: "POST", redirect: sameOrigin ? "error" : "follow",
        headers: sameOrigin ? window.LandformLandscape?.providerHeaders?.(endpoint.pathname, headers) ?? headers : headers,
        body: JSON.stringify({ query: value, provider: census ? "census" : undefined }), signal
      });
      signal.throwIfAborted();
      if (sameOrigin && expireSession(response)) return [];
      const payload = await response.json().catch(() => ({}));
      signal.throwIfAborted();
      if (!response.ok) throw new Error(payload.message || "Address search is temporarily unavailable. Try again or enter GPS coordinates.");
      let results = payload.results;
      if (payload.provider === "photon" && payload.transport === "browser") {
        const { photonEndpoint, photonResults } = await import("./address-results.mjs");
        signal.throwIfAborted();
        const url = new URL(photonEndpoint);
        url.search = new URLSearchParams({ q: value, limit: "6" });
        const searchSignal = AbortSignal.any([signal, AbortSignal.timeout(8500)]);
        const remote = await fetch(url, { signal: searchSignal, credentials: "omit" });
        if (!remote.ok) throw new Error("Address search is temporarily unavailable. Try again or enter GPS coordinates.");
        results = photonResults(await remote.json());
      }
      signal.throwIfAborted();
      results = (Array.isArray(results) ? results : [])
        .filter(result => result && typeof result.name === "string" && validPoint(result)).slice(0, 6);
      if (results.length) {
        if (addressCache.size >= 30) addressCache.delete(addressCache.keys().next().value);
        addressCache.set(key, results);
      }
      return results;
    }

    async function search(event, census = false) {
      event.preventDefault();
      if (!dialog.open || terrainController) return;
      const value = elements.query.value.trim();
      if (!value) return;
      if(importing)leaveImport();
      locationVersion++;locating=false;render();
      searchController?.abort();
      showResults([]);
      elements["search-credit"].hidden = true;
      elements.census.hidden = true;
      let coordinates;
      try {
        coordinates = parseCoordinates(value);
      } catch (error) {
        setSearchStatus(error.message, true);
        return;
      }
      if (coordinates) {
        selectPin({ ...coordinates, name: "GPS study area" });
        setSearchStatus(Math.abs(coordinates.lat) >= mercatorLimit
          ? "Coordinates confirmed. This latitude is outside the basemap; you can still load terrain."
          : "GPS pin selected. Confirm the study area on the map.", false, Math.abs(coordinates.lat) >= mercatorLimit);
        return;
      }
      const study = window.LandformTransou;
      if (!census && study?.address && /^3805\s+transou\s+(road|rd)\b/i.test(value)) {
        const transform = window.LandformIO?.transform({dataset:study});
        if (transform) {
          const [lon, lat] = transform.toGeo(...study.address);
          setSearchStatus("Confirm the study address on the map.", false, true);
          showResults([{lat,lon,name:"3805 Transou Rd, Pfafftown, NC",detail:"Address point",source:"Forsyth County"}]);
          return;
        }
      }
      if (location.protocol === "file:" && !apiBase) {
        setSearchStatus("Open the hosted planner for address search. You can enter GPS coordinates here.", true);
        return;
      }
      const controller = new AbortController();
      searchController = controller;
      elements.form.setAttribute("aria-busy", "true");
      setSearchStatus("Searching for places…", false, true);
      elements["search-credit"].hidden = census;
      try {
        const results = await findAddress(value, controller.signal, census);
        if (controller.signal.aborted) return;
        const message = results.length ? "Choose a match to place its pin." : "No matching address. Include the town or ZIP code, or enter GPS coordinates.";
        setSearchStatus(message, false, true);
        showResults(results);
      } catch (error) {
        if (!controller.signal.aborted) setSearchStatus(error instanceof TypeError || error.name === "TimeoutError"
          ? "Address search is unavailable. Try again or enter GPS coordinates."
          : error.message, true);
      } finally {
        if (searchController === controller) {
          if (!controller.signal.aborted && !census) elements.census.hidden = false;
          searchController = null;
          elements.form.removeAttribute("aria-busy");
        }
      }
    }

    function useImportedField(index) {
      const feature=importedChoices[index];
      if(terrainController || !feature)return;
      let points;
      const fieldName=String(feature.properties?.name||feature.properties?.FIELD_NAME||"Imported field "+(index+1));
      try{points=readGeoJSON(JSON.stringify(feature));}
      catch(error){
        rejectedName=fieldName;pin=null;outline=null;editPoints=[];mode="explore";toolsOpen=true;
        elements["field-choice-row"].hidden=importedChoices.length<2;
        setLoadStatus(error.message,true);render();storeCamera();return;
      }
      const lons=points.map(p=>p[0]),lats=points.map(p=>p[1]);
      const name=String(feature.properties?.name||feature.properties?.FIELD_NAME||"Imported field "+(index+1));
      selectPin({lat:(Math.min(...lats)+Math.max(...lats))/2,lon:wrapLongitude((Math.min(...lons)+Math.max(...lons))/2),name},false,true);
      outline=points.map(([lon,lat])=>[unwrapLongitude(lon,pin.lon),lat]);
      elements["field-choice-row"].hidden=importedChoices.length<2;
      if (importedChoices.length > 1) toolsOpen = true;
      setSearchStatus("Field outline imported. Confirm the study area on the map.");
      showResults([]);elements["search-credit"].hidden=true;
      render();fitStudyArea();storeCamera();
    }
    elements["field-choice"].onchange=()=>{
      try{useImportedField(Number(elements["field-choice"].value));}catch(error){setSearchStatus(error.message,true);}
    };
    async function importOutline(file) {
      if(!file||!dialog.open||terrainController)return;
      leaveImport(); locationVersion++; locating=false;dismissSearch();
      const version=importVersion;
      importing=true;pin=null;outline=null;editPoints=[];mode="explore";storeCamera();setLoadStatus("Reading field boundaries…");render();
      try {
        const features=await window.LandformIO.read(file);
        if(version!==importVersion||!dialog.open||terrainController)return;
        const options=features.filter(f=>f.geometry?.type==="Polygon");
        if(!options.length)throw Error("This file contains no polygon field boundaries.");
        if(options.length>400)throw Error("Crop the file to 400 fields or fewer.");
        searchController?.abort();importedChoices=options;
        elements["field-choice"].replaceChildren(...options.map((f,i)=>new Option(String(f.properties?.name||f.properties?.FIELD_NAME||"Field "+(i+1)),String(i))));
        elements["field-choice-row"].hidden=options.length<2;
        importing=false;useImportedField(0);
      } catch(error){if(version===importVersion && dialog.open){importing=false;setLoadStatus(error.message||"The field file could not load.",true);render();}}
    }

    async function openTerrain() {
      if (terrainController) {
        terrainController.abort();
        terrainController = null;
        setLoadStatus("Loading canceled. Your study area is still selected.");
        render();
        return;
      }
      if (!pin || mode !== "explore" || importing || rejectedName) return;
      dismissSearch();
      const controller = new AbortController();
      terrainController = controller;
      setLoadStatus("Checking terrain coverage…");
      render();
      const square = Number(elements["area-width"].value) !== previewRadius * 2;
      const coordinates = (outline || (square ? preview() : null))?.map(([lon, lat]) => [wrapLongitude(lon), lat]);
      const boundary = coordinates ? [[...coordinates, coordinates[0]]] : null;
      try {
        await onLoad({
          lat: pin.lat, lon: pin.lon, name: pin.name, boundary, landscape: elements.landscape.checked, groundwater: !!pin.well, signal: controller.signal,
          onProgress(message) {
            if (!controller.signal.aborted) setLoadStatus(typeof message === "string" ? message : message?.message || "");
          }
        });
        if (!controller.signal.aborted && dialog.open) dialog.close("loaded");
      } catch (error) {
        if (!controller.signal.aborted) setLoadStatus(error.message || "Terrain couldn’t load. Try again or choose a smaller study area.", true);
      } finally {
        if (terrainController === controller) {
          terrainController = null;
          render();
        }
      }
    }

    button.addEventListener("click", () => {
      if (button.disabled || dialog.open) return;
      elements.landscape.checked = document.getElementById("workspace")?.dataset.atlasDock === "landscape";
      dialog.showModal();
      dialog.returnValue = "";
      if (!pin && !rejectedName && !savedView && initialLocation && validPoint(initialLocation)) selectPin(initialLocation);
      if (map) resizeMap();
      else void startMap();
      if (stackedLayout.matches) elements.close.focus({ preventScroll: true });
      else elements.query.focus({ preventScroll: true });
    });
    function cancelPending() {
      importVersion++; importing=false; locationVersion++; locating=false; stopProbe();
      dismissSearch();
      terrainController?.abort();
      terrainController = null;
      setLoadStatus("");
    }

    // A close event can run after navigation, or not at all. End this
    // profile's requests and clear its map and form synchronously.
    function discardSession() {
      button.disabled = true;
      dialog.close("session");
      cancelPending();
      addressCache.clear();
      pixelsByTile.clear();
      leaveImport();
      elements["field-choice"].replaceChildren();
      elements["outline-file"].value = "";
      elements.query.value = "";
      elements.landscape.checked = false;
      elements["area-width"].value = String(previewRadius * 2);
      elements["terrain-reading"].textContent = "";
      elements["terrain-preview"].checked = false;
      probePoint = savedView = pin = outline = undefined;
      editPoints = [];
      mode = "explore";
      toolsOpen = false;
      keepStudyAreaInView = true;
      syncCorners([]);
      marker?.remove();
      map?.remove?.();
      map = marker = scale = undefined;
      showPreviewControls(false);
      setMapStatus("");
      render();
    }

    dialog.addEventListener("close", () => {
      if (dialog.open || dialog.returnValue === "session") return;
      cancelPending();
      render();
      if (dialog.returnValue !== "loaded") button.focus({ preventScroll: true });
    });
    elements.close.addEventListener("click", () => dialog.close());
    elements["dismiss-search"].addEventListener("click", () => {
      dismissSearch();
      elements.query.focus({ preventScroll: true });
    });
    dialog.addEventListener("cancel", event => {
      if (elements["search-popover"].hidden) return;
      event.preventDefault();
      dismissSearch();
      elements.query.focus({ preventScroll: true });
    });
    elements["toggle-details"].addEventListener("click", () => {
      toolsOpen = !toolsOpen;
      render();
    });
    elements.form.addEventListener("submit", search);
    elements.census.addEventListener("click", event => search(event, true));
    elements.import.addEventListener("click", () => {
      elements["outline-file"].value = "";
      elements["outline-file"].click();
    });
    elements["outline-file"].addEventListener("change", event => void importOutline(event.target.files[0]));
    elements["retry-map"].addEventListener("click", () => {
      if (map) loadBasemap();
      else void startMap();
    });
    elements.gps.addEventListener("click",()=>{
      if(!navigator.geolocation || locating) return;
      if(importing)leaveImport();
      const request=++locationVersion;
      dismissSearch();
      locating=true;render();setSearchStatus("Locating this device…", false, true);
      navigator.geolocation.getCurrentPosition(position=>{
        if(request!==locationVersion || !dialog.open)return;
        locating=false;selectPin({lat:position.coords.latitude,lon:position.coords.longitude,name:"My location"});
        setSearchStatus("Device location selected · reported accuracy "+window.LandformFieldUnits.format(position.coords.accuracy / .3048, "ft", 0) + ".", false, true);
      },error=>{
        if(request!==locationVersion || !dialog.open)return;
        locating=false;render();
        setSearchStatus(error.code===1?"Location access is off. Enter coordinates or select a place on the map.":"Device location is unavailable. Enter coordinates or select a place on the map.",true);
      },{enableHighAccuracy:true,timeout:12000,maximumAge:30000});
    });
    elements.edit.addEventListener("click",()=>{
      if(!pin || !map)return;
      dismissSearch();
      mode="draw";editPoints=(outline||preview()).map(p=>p.slice());
      setLoadStatus("");fitStudyArea();render();cornerHandles[0]?.getElement().focus({preventScroll:true});
    });
    elements.draw.addEventListener("click", () => {
      dismissSearch();
      mode = "draw";
      if (map.getZoom() < 12) fitStudyArea();
      editPoints = [];
      setLoadStatus("");
      render();
      map.getCanvas().focus();
    });
    elements.move.addEventListener("click", () => {
      dismissSearch();
      mode = mode === "move" ? "explore" : "move";
      render();
      if (mode === "move") map.getCanvas().focus();
    });
    elements.fit.addEventListener("click", () => fitStudyArea());
    elements["cancel-draw"].addEventListener("click", () => {
      mode = "explore";
      editPoints = [];
      setLoadStatus("");
      render();
      const next = elements.details.hidden ? elements["toggle-details"] : elements.draw;
      next.focus({ preventScroll: true });
    });
    elements.undo.addEventListener("click", () => {
      editPoints.pop();
      setLoadStatus("");
      render();
    });
    elements.finish.addEventListener("click", () => {
      if (!simplePolygon(editPoints) || polygonSquareMeters(editPoints) < 25) {
        setLoadStatus("Draw a larger outline with edges that do not cross. Undo a corner to adjust it.", true);
        return;
      }
      leaveImport();
      outline = editPoints.slice();
      editPoints = [];
      mode = "explore";
      setLoadStatus("");
      fitStudyArea();
      render();
      storeCamera();elements.load.focus({ preventScroll: true });
    });
    elements.reset.addEventListener("click", () => {
      leaveImport();
      outline = null;
      storeCamera();fitStudyArea();
      render();
    });
    elements.load.addEventListener("click", openTerrain);
    render();
    return { dialog, discardSession, resume() { button.disabled = false; }, openWell(at) {
      if (button.disabled || dialog.open || terrainController || !validPoint(at)) return;
      selectPin({...at, well:true});
      button.click();
      elements.landscape.checked = true;
      if (map) fitStudyArea(false);
    } };
  }

  return { create, parseCoordinates, readGeoJSON };
})();
