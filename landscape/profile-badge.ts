import { escape as e } from "./markup.ts";

export function avatar(name: string, color: string) {
  const fill = /^#[0-9a-f]{6}$/i.test(color) ? color : "#345a4c";
  const rgb = [1, 3, 5]
    .map((i) => parseInt(fill.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const ink = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] > 0.179 ? "black" : "white";
  const words = name.trim().split(/\s+/);
  const initials = Array.from(words[0])[0] ?? "?";
  const last = words.length > 1 ? Array.from(words.at(-1)!)[0] : "";
  return `<span aria-hidden="true" class="wp-avatar" style="background:${fill};color:${ink}">${e((initials + last).toUpperCase())}</span>`;
}

export function profileBadge(name: string, color: string) {
  return `<span class="profile-badge">${avatar(name, color)}<span>${e(name)}</span></span>`;
}
