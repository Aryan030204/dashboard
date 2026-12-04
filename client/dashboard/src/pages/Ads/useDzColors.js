import { useMemo } from "react";
import { useTheme } from "@mui/material";

// Recharts draws SVG attributes, which can't read CSS variables, so resolve
// the dashboard tokens to real colours (again whenever light/dark flips).
export function useDzColors() {
  const theme = useTheme();
  const mode = theme.palette.mode;
  return useMemo(() => {
    const css = typeof window !== "undefined" ? getComputedStyle(document.documentElement) : null;
    const read = (name, fallback) => (css && css.getPropertyValue(name).trim()) || fallback;
    return {
      mode,
      sales: read("--dz-accent", "#0F7A50"),
      spend: read("--dz-prev", "#B5BFBA"),
      bad: read("--dz-bad", "#C0392B"),
      grid: read("--dz-grid", "#EDF0EE"),
      muted: read("--dz-muted", "#5D6B64"),
      line: read("--dz-line", "#E3E7E5"),
      meta: read("--dz-c1", "#2a78d6"),
      google: read("--dz-c2", "#eb6834"),
    };
  }, [mode]);
}
