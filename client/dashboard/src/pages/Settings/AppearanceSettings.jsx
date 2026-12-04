import { Panel, Segmented } from "../../components/datum/index.js";
import { PALETTES } from "../../design/palettes.js";
import { getTokens } from "../../design/tokens.js";

// A miniature of the dashboard in the palette's colours: surface, panel, accent bar and the first chart colours.
function Swatch({ mode, paletteId }) {
  const t = getTokens(mode, paletteId);
  return (
    <span className="st-swatch" style={{ background: t.bg, borderColor: t["line-2"] }} aria-hidden="true">
      <span className="st-swatch-panel" style={{ background: t.panel, borderColor: t.line }}>
        <i style={{ background: t.accent }} />
        <span>
          {[t.c1, t.c2, t.c3, t.c4].map((color) => (
            <b key={color} style={{ background: color }} />
          ))}
        </span>
      </span>
    </span>
  );
}

// Everyone's own preferences. They live in this browser only (localStorage), so they follow the browser, not the account.
// Choosing only previews; the page's Save keeps it.
export default function AppearanceSettings({ palette, onPaletteChange, darkMode, onModeChange }) {
  const mode = darkMode === "dark" ? "dark" : "light";
  return (
    <Panel
      title="Appearance"
      subtitle="A choice previews at once; press Save to keep it in this browser. Success, error and warning colours stay the same in every palette."
      actions={
        <Segmented
          ariaLabel="Light or dark mode"
          value={mode}
          onChange={(next) => next !== mode && onModeChange(next)}
          options={[
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
        />
      }
    >
      <div className="st-palettes" role="radiogroup" aria-label="Colour palette">
        {PALETTES.map((item) => {
          const selected = item.id === palette;
          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={selected}
              className={selected ? "st-palette is-on" : "st-palette"}
              onClick={() => onPaletteChange(item.id)}
            >
              <Swatch mode={mode} paletteId={item.id} />
              <span className="st-palette-name">{item.label}</span>
              {item.id === "default" ? <span className="st-palette-note">Original</span> : null}
            </button>
          );
        })}
      </div>
    </Panel>
  );
}
