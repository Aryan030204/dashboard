import { ArrowDownRight, ArrowUpRight, Check, Eye, ImageOff, Pause, Scissors, ShoppingBag } from "lucide-react";
import { VERDICTS } from "../adsModel.js";

export function DeltaChip({ delta, size }) {
  if (!delta) return null;
  return <span className={`ads-dl ${size || ""} ${delta.tone === "flat" ? "" : delta.tone}`.trim()}>{delta.text}</span>;
}

const VERDICT_ICONS = {
  scale: ArrowUpRight,
  keep: Check,
  watch: Eye,
  cut: Scissors,
  bleeding: ArrowDownRight,
  paused: Pause,
  organic: ShoppingBag,
};

export function VerdictPill({ verdict, label }) {
  const meta = VERDICTS[verdict];
  if (!meta) return null;
  const Icon = VERDICT_ICONS[verdict];
  return (
    <span className={`ads-pill ${meta.tone}`} title={meta.hint}>
      {Icon ? <Icon size={14} strokeWidth={2.1} aria-hidden="true" /> : null}
      {label || meta.label}
    </span>
  );
}

export function ProductImage({ src, small = false, alt = "" }) {
  return (
    <span className={`ads-pimg${small ? " sm" : ""}`}>
      {src ? (
        <img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" />
      ) : (
        <ImageOff size={small ? 16 : 20} aria-hidden="true" />
      )}
    </span>
  );
}

// Tiny trend line: values may contain nulls (days with no spend), which
// break the line rather than drawing it through zero.
export function Sparkline({ values, small = false, label }) {
  const width = 100;
  const height = small ? 28 : 36;
  const pad = 3;
  const points = (values || []).map((v, i) => [i, v]);
  const usable = points.filter(([, v]) => v !== null && v !== undefined && Number.isFinite(v));
  if (usable.length < 2) return <svg className={`ads-spark${small ? " sm" : ""}`} aria-hidden="true" />;
  let lo = Math.min(...usable.map(([, v]) => v));
  let hi = Math.max(...usable.map(([, v]) => v));
  if (hi - lo < 1e-9) {
    hi += 1;
    lo -= 1;
  }
  const n = points.length;
  const x = (i) => (n === 1 ? width / 2 : (i / (n - 1)) * width);
  const y = (v) => pad + (1 - (v - lo) / (hi - lo)) * (height - pad * 2);
  let line = "";
  let started = false;
  for (const [i, v] of points) {
    if (v === null || v === undefined || !Number.isFinite(v)) {
      started = false;
      continue;
    }
    line += `${started ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    started = true;
  }
  const first = usable[0];
  const last = usable[usable.length - 1];
  const area = `M${x(first[0]).toFixed(1)},${height}${usable
    .map(([i, v]) => `L${x(i).toFixed(1)},${y(v).toFixed(1)}`)
    .join("")}L${x(last[0]).toFixed(1)},${height}Z`;
  return (
    <svg
      className={`ads-spark${small ? " sm" : ""}`}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : "true"}
    >
      <path className="area" d={area} />
      <path className="line" d={line} />
    </svg>
  );
}

export function Card({ className = "", flush = false, children, ...rest }) {
  return (
    <section className={`ads-card${flush ? " flush" : ""} ${className}`.trim()} {...rest}>
      {children}
    </section>
  );
}
