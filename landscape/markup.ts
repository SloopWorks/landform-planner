import type { Source } from "./types.ts";
import type { Layers } from "./paint.ts";
export const escape = (x: unknown) =>
  String(x ?? "").replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!,
  );
export const fmt = (n: number, precision = 1) =>
  n.toLocaleString("en-US", { maximumFractionDigits: precision });
export const link = (s: Source) =>
  `<p><a href="${escape(s.url)}" target="_blank" rel="noopener noreferrer">${escape(s.label)}</a> ${escape(s.date)}<br>${escape(s.credit)} ${escape(s.detail)}</p>`;
export const swatch = (color: string, label: string) =>
  `<span><i style="background:${color}"></i>${escape(label)}</span>`;
export const btn = (key: string, title: string, extra = "") =>
  `<button type="button" data-do="${key}" ${extra}>${escape(title)}</button>`;
export const toggle = (key: keyof Layers, label: string, value: boolean, disabled = false) =>
  `<label><input type="checkbox" data-toggle="${key}" ${value && !disabled ? "checked" : ""} ${disabled ? "disabled" : ""}>${label}</label>`;
export const rows = (values: [string, string][]) =>
  `<dl>${values.map(([key, val]) => `<div><dt>${escape(key)}</dt><dd>${escape(val)}</dd></div>`).join("")}</dl>`;
export const select = (key: string, label: string, pairs: [string, string][], value: string) =>
  `<label>${label}<select data-choose="${key}">${pairs.map(([v, l]) => `<option value="${escape(v)}" ${value === v ? "selected" : ""}>${escape(l)}</option>`).join("")}</select></label>`;
export const pct = (n: number, total: number) => (total > 0 ? fmt((100 * n) / total) + "%" : "Unknown");

// Reserve 0% and 100% for genuinely empty and complete coverage.
export function coveragePercent(count: number, total: number, fixed = false) {
  if (!total) return "unknown";
  if (count > 0 && count < total / 1000) return "<0.1%";
  if (count < total && count > total - total / 1000) return ">99.9%";
  const value = (100 * count / total).toFixed(1);
  return (fixed ? value : Number(value)) + "%";
}
