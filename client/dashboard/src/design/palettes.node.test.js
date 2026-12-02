// Run with: node --test src/design/palettes.node.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { DARK, LIGHT, getTokens } from "./tokens.js";
import {
  DEFAULT_PALETTE,
  PALETTES,
  PALETTE_STORAGE_KEY,
  getPalette,
  isPaletteId,
  loadStoredPalette,
  paletteCssVars,
  paletteOverrides,
  storePalette,
} from "./palettes.js";

const COLOR = /^(#[0-9a-f]{6}|rgba\(\d+, \d+, \d+, [\d.]+\))$/i;
const FIXED = ["good", "bad", "warn", "info", "good-bg", "bad-bg", "warn-bg", "info-bg", "text", "text-2", "muted", "scrim", "shadow"];

test("the default palette changes nothing, so today's look is kept", () => {
  assert.deepEqual(paletteOverrides("light", DEFAULT_PALETTE), {});
  assert.deepEqual(paletteOverrides("dark", DEFAULT_PALETTE), {});
  assert.deepEqual(paletteCssVars("dark", DEFAULT_PALETTE), {});
  assert.deepEqual(getTokens("dark"), DARK);
  assert.deepEqual(getTokens("light", DEFAULT_PALETTE), LIGHT);
});

test("palette ids are unique and unknown ids fall back to the default", () => {
  assert.equal(new Set(PALETTES.map((p) => p.id)).size, PALETTES.length);
  assert.ok(PALETTES.length >= 6);
  assert.equal(getPalette("nope").id, DEFAULT_PALETTE);
  assert.equal(isPaletteId("rose"), true);
  assert.equal(isPaletteId("nope"), false);
});

test("every palette overrides the same tokens, all of them real tokens with valid colours", () => {
  const custom = PALETTES.filter((p) => p.id !== DEFAULT_PALETTE);
  for (const mode of ["light", "dark"]) {
    const base = mode === "dark" ? DARK : LIGHT;
    const keys = Object.keys(custom[0][mode]).sort();
    for (const palette of custom) {
      assert.deepEqual(Object.keys(palette[mode]).sort(), keys, `${palette.id} ${mode}`);
      for (const [name, value] of Object.entries(palette[mode])) {
        assert.ok(name in base, `${palette.id}: ${name} is not a token`);
        assert.match(value, COLOR, `${palette.id} ${mode} ${name}`);
        assert.ok(!FIXED.includes(name), `${palette.id} must not change ${name}`);
      }
    }
  }
});

test("every palette covers the accent family and the six chart colours", () => {
  for (const palette of PALETTES.filter((p) => p.id !== DEFAULT_PALETTE)) {
    for (const mode of ["light", "dark"]) {
      for (const name of ["accent", "accent-hi", "accent-soft", "accent-ink", "accent-line", "series", "c1", "c2", "c3", "c4", "c5", "c6"]) {
        assert.ok(name in palette[mode], `${palette.id} ${mode} lacks ${name}`);
      }
    }
    assert.ok("bg" in palette.dark && "panel" in palette.dark, `${palette.id} dark surfaces`);
    assert.ok(!("bg" in palette.light), `${palette.id} keeps the light surfaces`);
  }
});

test("a palette's tokens replace the base ones, the rest stay", () => {
  const tokens = getTokens("dark", "violet");
  assert.notEqual(tokens.accent, DARK.accent);
  assert.equal(tokens.bad, DARK.bad);
  assert.equal(tokens.text, DARK.text);
  assert.equal(getTokens("light", "violet").bg, LIGHT.bg);
});

test("css variables carry the tokens plus the shadcn primary and ring", () => {
  const vars = paletteCssVars("dark", "emerald");
  assert.equal(vars["--dz-accent"], paletteOverrides("dark", "emerald").accent);
  assert.match(vars["--primary"], /^\d+ \d+% \d+%$/);
  assert.equal(vars["--ring"], vars["--primary"]);
  assert.match(vars["--primary-foreground"], /^\d+ \d+% \d+%$/);
});

test("graphite is near-grey and the others are coloured", () => {
  const saturation = (color) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
    return Math.max(r, g, b) - Math.min(r, g, b);
  };
  assert.ok(saturation(paletteOverrides("light", "graphite").accent) < 25);
  assert.ok(saturation(paletteOverrides("light", "rose").accent) > 60);
});

test("the choice is stored and read back; bad values give the default", () => {
  const memory = new Map();
  const storage = { getItem: (k) => (memory.has(k) ? memory.get(k) : null), setItem: (k, v) => memory.set(k, v) };
  assert.equal(loadStoredPalette(storage), DEFAULT_PALETTE);
  storePalette("amber", storage);
  assert.equal(memory.get(PALETTE_STORAGE_KEY), "amber");
  assert.equal(loadStoredPalette(storage), "amber");
  memory.set(PALETTE_STORAGE_KEY, "gone");
  assert.equal(loadStoredPalette(storage), DEFAULT_PALETTE);
  storePalette("nonsense", storage);
  assert.equal(memory.get(PALETTE_STORAGE_KEY), DEFAULT_PALETTE);
  assert.equal(loadStoredPalette({ getItem() { throw new Error("blocked"); } }), DEFAULT_PALETTE);
});
