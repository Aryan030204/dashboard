// The dashboard KPI's two-way pill (R = ATC rate, S = ATC sessions), for a card that is itself a button: its parts
// are spans, and a click or key press changes the mode without selecting the card.
const OPTIONS = [
  { mode: "rate", label: "R", title: "ATC rate" },
  { mode: "sessions", label: "S", title: "ATC sessions" },
];

export default function AtcToggle({ mode, onChange }) {
  return (
    <span className="tw-toggle" role="group" aria-label="ATC rate or ATC sessions">
      {OPTIONS.map((option) => {
        const on = option.mode === mode;
        return (
          <span
            key={option.mode}
            role="button"
            tabIndex={0}
            aria-pressed={on}
            title={option.title}
            className={on ? "tw-toggle-opt is-on" : "tw-toggle-opt"}
            onClick={(event) => {
              event.stopPropagation();
              onChange(option.mode);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              event.stopPropagation();
              onChange(option.mode);
            }}
          >
            {option.label}
          </span>
        );
      })}
    </span>
  );
}
