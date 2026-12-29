"use strict";

window.LandformFieldUnits = (() => {
  // The terrain and field models use feet. Conversion occurs at the form boundary.
  const conversions = {
    ft: ["m", 0.3048],
    in: ["mm", 25.4],
    "in/hr": ["mm/h", 25.4],
    "in/day": ["mm/day", 25.4],
    acres: ["ha", 0.40468564224],
    "ac-ft": ["m³", 1233.48183754752],
    "yd³": ["m³", 0.764554857984],
    "ft³/s": ["m³/s", 0.028316846592],
    "gal/min": ["L/min", 3.785411784],
    "$/ft": ["$/m", 1 / 0.3048]
  };
  const inputs = new Map();
  const listeners = new Set();
  let metric = false, explicit = false;
  try {
    const saved = localStorage.getItem("landform-field-units");
    explicit = saved === "metric" || saved === "imperial";
    metric = saved === "metric";
  } catch {}
  const factor = (unit) => (metric && conversions[unit] ? conversions[unit][1] : 1);
  const symbol = (unit) => (metric && conversions[unit] ? conversions[unit][0] : unit);
  const clean = (n) => String(Number(n.toPrecision(12)));
  const digits = (value, unit, precision = 1) =>
    Number.isFinite(value) ? (value * factor(unit)).toLocaleString("en-US", { maximumFractionDigits: precision }) : "—";
  function format(value, unit, precision = 1) {
    if (!Number.isFinite(value)) return "—";
    const amount = digits(value, unit, precision);
    const label = symbol(unit);
    return amount + " " + (amount === "1" && label === "acres" ? "acre" : label);
  }
  function read(input) {
    if (input.tagName === "SELECT") return Number(input.value);
    const entry = inputs.get(input);
    if (!entry) return input.valueAsNumber;
    if (input.value === entry.shown) return entry.canonical;
    return input.valueAsNumber / factor(entry.unit);
  }
  function write(input, value) {
    const entry = inputs.get(input);
    if (!entry) {
      input.value = value;
      return;
    }
    entry.canonical = value;
    const step = Number(entry.limits.step);
    const increments = (value - Number(entry.limits.min || 0)) / step;
    const aligned = Number.isFinite(increments) && Math.abs(increments - Math.round(increments)) < 1e-8;
    input.step = !metric && aligned ? entry.limits.step : "any";
    input.value = Number.isFinite(value) ? clean(value * factor(entry.unit)) : "";
    entry.shown = input.value;
  }
  function configure(input, entry) {
    const { unit, text, label, limits } = entry;
    label.nodeValue = text.replace("(" + unit + ")", "(" + symbol(unit) + ")");
    if (input.tagName === "SELECT") {
      for (const option of input.options) option.textContent = clean(Number(option.value) * factor(unit));
      return;
    }
    for (const key of ["min", "max"]) if (limits[key] !== "") input[key] = clean(Number(limits[key]) * factor(unit));
    write(input, entry.canonical);
  }
  function bind(panel) {
    for (const input of panel.querySelectorAll('label > input[type="number"],label > select')) {
      if (inputs.has(input)) continue;
      const label = [...input.parentElement.childNodes].find(
        (node) => node.nodeType === 3 && /\([^()]+\)\s*$/.test(node.nodeValue)
      );
      if (!label) continue;
      const text = label.nodeValue,
        unit = text.match(/\(([^()]+)\)\s*$/)[1];
      if (!Object.hasOwn(conversions, unit)) continue;
      const entry = {
        unit,
        label,
        text,
        canonical: input.valueAsNumber,
        limits: { min: input.min, max: input.max, step: input.step }
      };
      inputs.set(input, entry);
      configure(input, entry);
    }
  }
  function setMetric(next, persist = true) {
    if (persist) {
      explicit = true;
      try { localStorage.setItem("landform-field-units", next ? "metric" : "imperial"); } catch {}
    }
    if (metric === next) return;
    for (const [input, entry] of inputs) if (input.tagName !== "SELECT") entry.canonical = read(input);
    metric = next;
    for (const [input, entry] of inputs) configure(input, entry);
    for (const fn of listeners) fn();
  }
  // Preview complete numeric input before blur. Share a frame across keystrokes
  // and flush immediately on change, including selects, toggles and file inputs.
  function onSettingsChange(panel, getScope, apply) {
    let frame = 0, last = null;
    function preview(event) {
      cancelAnimationFrame(frame);
      frame = 0;
      const input = event.target;
      const scope = getScope();
      if (input.type !== "number" || !input.validity.valid || !Number.isFinite(input.valueAsNumber)) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (scope !== getScope() || input.disabled) return;
        last = {input, value: input.value, scope};
        apply(event);
      });
    }
    panel.addEventListener("input", preview);
    panel.addEventListener("change", event => {
      cancelAnimationFrame(frame);
      frame = 0;
      const alreadyShown = last?.input === event.target && last.value === event.target.value && last.scope === getScope();
      last = null;
      if (!alreadyShown) apply(event);
    });
  }
  return {
    bind,
    onSettingsChange,
    read,
    write,
    setMetric,
    useDefault: next => { if (!explicit) setMetric(next,false); },
    format,
    digits,
    symbol,
    factor,
    subscribe: (fn) => listeners.add(fn),
    isMetric: () => metric
  };
})();
