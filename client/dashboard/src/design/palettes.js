// Colour palettes a user can pick in Settings. A palette only overrides some Datum tokens (src/design/tokens.js):
// the accent family, the chart colours and, in dark mode, the surface tints. Success / error / warning colours and the
// text colours always stay as they are, so meaning never depends on the palette.
// "default" overrides nothing, so it is today's look (green in light mode, periwinkle on blue-slate in dark mode).
// Keep this file free of imports (it is loaded by `node --test`).

export const PALETTE_STORAGE_KEY = "dashboard_theme_palette";
export const DEFAULT_PALETTE = "default";

const clamp = (value, low = 0, high = 100) => Math.max(low, Math.min(high, value));

// h 0-360, s and l in percent -> [r, g, b] 0-255
function hslToRgb(h, s, l) {
  const sat = clamp(s) / 100;
  const light = clamp(l) / 100;
  const k = (n) => (n + h / 30) % 12;
  const a = sat * Math.min(light, 1 - light);
  const f = (n) => light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)].map((value) => Math.round(value * 255));
}

const hex = (h, s, l) =>
  `#${hslToRgb(((h % 360) + 360) % 360, s, l)
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;

const rgba = (h, s, l, alpha) => `rgba(${hslToRgb(((h % 360) + 360) % 360, s, l).join(", ")}, ${alpha})`;

// Chart colours: the accent's hue first, then hues spread around the wheel so series stay apart.
const SERIES_OFFSETS = [0, 150, 75, 210, 300, 110];

// One palette from a hue. `tone` (0-1) scales the saturation: 1 is colourful, a small value is near-grey.
function build(id, label, hue, tone = 1) {
  const s = (value) => value * tone;
  const light = {
    accent: hex(hue, s(75), 28),
    "accent-hi": hex(hue, s(78), 22),
    "accent-soft": hex(hue, s(45), 93),
    "accent-ink": "#FFFFFF",
    "accent-line": hex(hue, s(35), 70),
    series: hex(hue, s(70), 40),
    pay1: hex(hue, s(60), 50),
    pay2: hex(hue, s(50), 22),
    pay3: hex(hue, s(15), 62),
  };
  const dark = {
    bg: hex(hue, s(18), 7),
    side: hex(hue, s(17), 8.5),
    panel: hex(hue, s(16), 11),
    sunk: hex(hue, s(17), 8.5),
    hover: hex(hue, s(15), 14),
    line: hex(hue, s(14), 18),
    "line-2": hex(hue, s(13), 24),
    grid: hex(hue, s(15), 14.5),
    prev: hex(hue, s(12), 32),
    accent: hex(hue, s(65), 72),
    "accent-hi": hex(hue, s(70), 80),
    "accent-soft": rgba(hue, s(65), 72, 0.14),
    "accent-ink": hex(hue, s(40), 8),
    "accent-line": rgba(hue, s(65), 72, 0.45),
    series: hex(hue, s(65), 72),
    pay1: hex(hue, s(65), 72),
    pay2: hex(hue, s(35), 52),
    pay3: hex(hue, s(15), 75),
  };
  SERIES_OFFSETS.forEach((offset, index) => {
    light[`c${index + 1}`] = hex(hue + offset, s(65), 46);
    dark[`c${index + 1}`] = hex(hue + offset, s(50), 66);
  });
  return { id, label, hue, tone, light, dark };
}

export const PALETTES = [
  { id: DEFAULT_PALETTE, label: "Datum", hue: null, tone: 1, light: {}, dark: {} },
  build("emerald", "Emerald", 155),
  build("ocean", "Ocean", 214),
  build("violet", "Violet", 264),
  build("rose", "Rose", 340),
  build("amber", "Amber", 36),
  build("graphite", "Graphite", 215, 0.12),
];

const BY_ID = new Map(PALETTES.map((palette) => [palette.id, palette]));

export const isPaletteId = (id) => BY_ID.has(id);
export const getPalette = (id) => BY_ID.get(id) || BY_ID.get(DEFAULT_PALETTE);

// The tokens a palette changes in a mode ("light" | "dark"); empty for the default palette.
export const paletteOverrides = (mode, paletteId) => getPalette(paletteId)[mode === "dark" ? "dark" : "light"];

// ---- storage -----------------------------------------------------------------------------------------------------

export function loadStoredPalette(storage = typeof localStorage === "undefined" ? null : localStorage) {
  try {
    const saved = storage && storage.getItem(PALETTE_STORAGE_KEY);
    return isPaletteId(saved) ? saved : DEFAULT_PALETTE;
  } catch {
    return DEFAULT_PALETTE;
  }
}

export function storePalette(id, storage = typeof localStorage === "undefined" ? null : localStorage) {
  try {
    if (storage) storage.setItem(PALETTE_STORAGE_KEY, isPaletteId(id) ? id : DEFAULT_PALETTE);
  } catch {
    // storage may be unavailable (private mode); the choice then lasts for this visit only
  }
}

// ---- CSS variables -----------------------------------------------------------------------------------------------

const rgbOf = (color) => {
  if (color.startsWith("#")) return [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  return color.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
};

function rgbToHslString([r, g, b]) {
  const [rn, gn, bn] = [r, g, b].map((value) => value / 255);
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
  }
  return `${Math.round(((h * 60) + 360) % 360)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

// Variables to set for a palette: the --dz-* tokens it overrides, plus the shadcn --primary / --ring (as "H S% L%")
// that index.css keeps for the Tailwind components. Empty for the default palette.
export function paletteCssVars(mode, paletteId) {
  const overrides = paletteOverrides(mode, paletteId);
  const vars = {};
  for (const [name, value] of Object.entries(overrides)) vars[`--dz-${name}`] = value;
  if (overrides.accent) {
    const primary = rgbToHslString(rgbOf(overrides.accent));
    vars["--primary"] = primary;
    vars["--ring"] = primary;
    vars["--primary-foreground"] = rgbToHslString(rgbOf(overrides["accent-ink"]));
  }
  return vars;
}
