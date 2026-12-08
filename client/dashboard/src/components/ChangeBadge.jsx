// Up / down % against the previous window, under its figure. Nothing when there is no comparison.
export default function ChangeBadge({ value }) {
    if (value === null || value === undefined || !Number.isFinite(value)) return null;
    const rounded = Math.round(value * 10) / 10;
    const tone = rounded > 0 ? "var(--dz-good)" : rounded < 0 ? "var(--dz-bad)" : "var(--dz-muted)";
    const arrow = rounded > 0 ? "↑" : rounded < 0 ? "↓" : "";
    return (
        <span className="dz-num" title="vs previous window" style={{ display: "block", fontSize: 11.5, fontWeight: 600, color: tone }}>
            {arrow} {Math.abs(rounded).toFixed(1)}%
        </span>
    );
}
