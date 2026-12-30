"use strict";

window.LandformAtlasShell = (() => {
  const workspace = document.getElementById("workspace");
  const dock = workspace.querySelector(".atlas-dock");
  const nav = workspace.querySelector(".atlas-tabs");
  const tabs = Array.from(nav.querySelectorAll("[data-atlas-tab]"));
  const propertyMenu = document.getElementById("atlas-property-menu");
  const focus = document.getElementById("atlas-map-focus");
  const profileToggle = document.getElementById("profile-toggle");
  const profile = document.getElementById("atlas-profile");
  const small = matchMedia("(max-width: 767px)");
  const panels = {
    edit: document.getElementById("edit-tools"),
    plan: document.getElementById("atlas-plan-dock"),
    field: document.getElementById("field-tools"),
    landscape: document.getElementById("landscape-tools"),
    info: document.getElementById("atlas-info")
  };
  const scrollPositions = new Map();

  // The integrated Field design tab replaces the standalone workbench shortcut.
  document.getElementById("atlas-field-tab").classList.add("ft-shortcut");

  const legend = workspace.querySelector(".atlas-legend");
  const legendContent = document.createElement("div");
  legendContent.className = "atlas-legend-content";
  legendContent.tabIndex = 0;
  legendContent.setAttribute("role", "region");
  legendContent.setAttribute("aria-label", "Visible layers and sources");
  legendContent.append(document.getElementById("map-legend"));
  const reliefKey = workspace.querySelector(".ft-map-key");
  if (reliefKey) legendContent.append(reliefKey);
  legend.append(legendContent);

  function setMapFocus(active) {
    workspace.classList.toggle("atlas-map-focus", active);
    const label = active ? "Restore tools" : "Focus map";
    focus.setAttribute("aria-pressed", String(active));
    focus.setAttribute("aria-label", label);
    focus.title = label;
    focus.querySelector("use").setAttribute("href", active ? "#i-restore-tools" : "#i-expand");
    focus.querySelector("span").textContent = label;
  }

  function showDock(id, { focus: focusTab = false } = {}) {
    const selected = id === "manual" || id === "setup" ? "plan" : id;
    if (!panels[selected] && selected !== "profile") return;
    setMapFocus(false);
    if (selected === "profile" && !small.matches) {
      if (profileToggle.getAttribute("aria-expanded") === "false") profileToggle.click();
      if (focusTab) profileToggle.focus({ preventScroll: true });
      return;
    }
    const previous = workspace.dataset.atlasDock;
    if (previous !== selected) scrollPositions.set(previous, dock.scrollTop);
    workspace.dataset.atlasDock = selected;
    for (const [key, panel] of Object.entries(panels)) panel.hidden = key !== selected;
    for (const tab of tabs) {
      const active = tab.dataset.atlasTab === selected;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      if (active && focusTab) tab.focus({ preventScroll: true });
    }
    if (selected === "profile") {
      if (profileToggle.getAttribute("aria-expanded") === "false") profileToggle.click();
    } else if (previous !== selected || id === "manual" || id === "setup") {
      dock.scrollTop = id === "manual" || id === "setup" ? 0 : scrollPositions.get(selected) || 0;
    }
  }

  nav.addEventListener("click", (event) => {
    const tab = event.target.closest("[data-atlas-tab]");
    if (tab) showDock(tab.dataset.atlasTab);
  });
  nav.addEventListener("keydown", (event) => {
    const available = tabs.filter((tab) => tab.getClientRects().length);
    const index = available.indexOf(event.target);
    if (index < 0) return;
    const target = {
      ArrowLeft: (index + available.length - 1) % available.length,
      ArrowRight: (index + 1) % available.length,
      Home: 0,
      End: available.length - 1
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    showDock(available[target].dataset.atlasTab, { focus: true });
  });
  focus.addEventListener("click", () => setMapFocus(!workspace.classList.contains("atlas-map-focus")));
  document.addEventListener("click", (event) => {
    if (propertyMenu.open && (!propertyMenu.contains(event.target) || event.target.closest("button")))
      propertyMenu.open = false;
    // Keep the key beside the map while changing layers, units or dates.
    if (legend.open && event.target.closest("#map, #terrain-3d")) legend.open = false;
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
    if (propertyMenu.open) {
      propertyMenu.open = false;
      propertyMenu.querySelector("summary").focus();
    } else if (legend.open) {
      legend.open = false;
      legend.querySelector("summary").focus();
    } else if (workspace.classList.contains("atlas-map-focus")) {
      setMapFocus(false);
      focus.focus({ preventScroll: true });
    }
  });
  document.querySelector(".skip-link").addEventListener("click", (event) => {
    event.preventDefault();
    showDock("plan", { focus: true });
  });
  small.addEventListener("change", () => {
    if (!small.matches && workspace.dataset.atlasDock === "profile") showDock("plan");
    setProfileRole();
  });
  function setProfileRole() {
    if (small.matches) {
      profile.setAttribute("role", "tabpanel");
      profile.setAttribute("aria-labelledby", "mobile-profile");
    } else {
      profile.removeAttribute("role");
      profile.setAttribute("aria-labelledby", "profile-heading");
    }
  }

  const stage = document.getElementById("map-stage");
  const credit = document.getElementById("map-credit");
  let scheduled = false;
  function updatePanelBounds() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      if (workspace.hidden) return;
      const mapBox = stage.getBoundingClientRect();
      const windowHeight = document.documentElement.clientHeight;
      workspace.style.setProperty(
        "--atlas-popup-height",
        Math.max(110, windowHeight - mapBox.top - 70) + "px"
      );
      const hasDock = !workspace.classList.contains("atlas-map-focus");
      const sheetHeight = hasDock ? windowHeight - mapBox.bottom : windowHeight * 0.4;
      workspace.style.setProperty("--atlas-sheet-height", Math.max(110, sheetHeight - 4) + "px");
      workspace.style.setProperty("--atlas-stage-height", Math.max(0, mapBox.height) + "px");
      // Controls occupy only the grid row above a wrapping attribution.
      const usable = credit.hidden ? mapBox.height : credit.getBoundingClientRect().top - mapBox.top;
      workspace.style.setProperty("--atlas-control-height", Math.max(0, usable) + "px");
    });
  }
  const boundsObserver = new ResizeObserver(updatePanelBounds);
  boundsObserver.observe(stage);
  boundsObserver.observe(credit);
  window.addEventListener("resize", updatePanelBounds);
  showDock("plan");
  setProfileRole();
  updatePanelBounds();
  return { showDock, setMapFocus };
})();
