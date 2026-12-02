import { paletteCssVars } from "./palettes.js";

const applied = new Set();

// Writes a palette's variables on <body> (an inline value beats the body[data-theme="dark"] rule of datum-tokens.css)
// and clears the ones an earlier palette set. Safe to call again on every palette or mode change.
export function applyPalette(mode, paletteId, body = typeof document === "undefined" ? null : document.body) {
  if (!body) return;
  const next = paletteCssVars(mode, paletteId);
  for (const name of applied) {
    if (!(name in next)) body.style.removeProperty(name);
  }
  applied.clear();
  for (const [name, value] of Object.entries(next)) {
    body.style.setProperty(name, value);
    applied.add(name);
  }
}
