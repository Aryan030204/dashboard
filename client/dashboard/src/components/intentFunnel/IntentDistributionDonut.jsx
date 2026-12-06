import { Box, ToggleButton, ToggleButtonGroup, Typography, useTheme } from "@mui/material";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { SectionCard } from "./shared.jsx";
import {
  INTENT_COLORS,
  INTENT_LABELS,
  formatCount,
  formatPct,
} from "./intentFunnelUtils.js";
import { resolveDonutView } from "./viewModels.js";

const SCORE_INFO =
  "Share of scored sessions, or of scored visitors, classified as high, medium or low intent by score percentile. A visitor is counted once, in the level of their highest-scoring session, so the levels add up to the scored visitors. Sessions that are still being scored or were excluded are not included.";
const BEHAVIOR_INFO =
  "Intent by what the visitor did. Low: under 5 seconds, or no clicks and no scrolls. Medium: over 5 seconds with some interaction. High: over 5 seconds with clicks and an add to cart or checkout started; a product view alone is not enough. Every session is counted; one still in progress is counted at its current level and can move up. Bots are left out once identified. Visitors are counted once, at their best level.";

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

// `metric` picks what the donut counts: "users" (visitors) or "sessions". The table beside it always shows both,
// each level's count and share, so nothing is hidden behind the switch.
// `onMetricChange` shows the Visitors / Sessions switch; Clarity counts sessions, so compare with Sessions.
export default function IntentDistributionDonut({
  distribution,
  metric = "users",
  basis = "score",
  onMetricChange,
}) {
  const theme = useTheme();
  const view = resolveDonutView({ distribution, metric, basis });
  const { bySessions, items, total } = view;
  const byLevel = new Map((distribution?.items || []).map((item) => [item.level, item]));
  const totals = { users: num(distribution?.total), sessions: num(distribution?.totalSessions) };

  return (
    <SectionCard
      title="Intent Distribution"
      info={basis === "behavior" ? BEHAVIOR_INFO : SCORE_INFO}
      action={
        onMetricChange ? (
          <ToggleButtonGroup
            size="small"
            exclusive
            value={metric}
            onChange={(_, next) => next && onMetricChange(next)}
            aria-label="Count"
            sx={{ "& .MuiToggleButton-root": { textTransform: "none", fontSize: 12, px: 1, py: 0.25 } }}
          >
            <ToggleButton value="users">Visitors</ToggleButton>
            <ToggleButton value="sessions">Sessions</ToggleButton>
          </ToggleButtonGroup>
        ) : null
      }
    >
      {/* the card is as tall as the card beside it: the content sits in the middle of it */}
      <Box
        sx={{
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 2.5,
        }}
      >
        <Box sx={{ position: "relative", width: 220, height: 220, flexShrink: 0 }}>
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={items}
                dataKey="value"
                nameKey="level"
                innerRadius={68}
                outerRadius={104}
                paddingAngle={1}
                stroke="none"
              >
                {items.map((item) => (
                  <Cell key={item.level} fill={INTENT_COLORS[item.level]} />
                ))}
              </Pie>
              <Tooltip
                formatter={(value, name) => [
                  formatCount(value),
                  INTENT_LABELS[name] || name,
                ]}
                contentStyle={{
                  background: theme.palette.background.paper,
                  border: `1px solid ${theme.palette.divider}`,
                  borderRadius: 8,
                  fontSize: 12,
                }}
              />
            </PieChart>
          </ResponsiveContainer>
          <Box
            sx={{
              position: "absolute",
              inset: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              pointerEvents: "none",
            }}
          >
            <Typography sx={{ fontWeight: 700, fontSize: 24, lineHeight: 1.1 }}>
              {formatCount(total)}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {view.centerLabel}
            </Typography>
          </Box>
        </Box>

        {/* every level with both counts; the column the donut counts is the bold one */}
        <Box sx={{ width: "100%", maxWidth: 380 }}>
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: "minmax(0, 1.2fr) minmax(0, 1fr) minmax(0, 1fr)",
              gap: 1,
              pb: 0.75,
              borderBottom: "1px solid",
              borderColor: "divider",
            }}
          >
            <Typography variant="caption" color="text.secondary">
              Level
            </Typography>
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ textAlign: "right", fontWeight: bySessions ? 400 : 700 }}
            >
              Visitors
            </Typography>
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ textAlign: "right", fontWeight: bySessions ? 700 : 400 }}
            >
              Sessions
            </Typography>
          </Box>
          {items.map((item) => {
            const row = byLevel.get(item.level) || {};
            return (
              <Box
                key={item.level}
                sx={{
                  display: "grid",
                  gridTemplateColumns: "minmax(0, 1.2fr) minmax(0, 1fr) minmax(0, 1fr)",
                  gap: 1,
                  alignItems: "center",
                  py: 0.9,
                  borderBottom: "1px solid",
                  borderColor: "divider",
                }}
              >
                <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
                  <Box
                    sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: INTENT_COLORS[item.level], flexShrink: 0 }}
                  />
                  <Typography variant="body2" noWrap>
                    {INTENT_LABELS[item.level]}
                  </Typography>
                </Box>
                {[
                  { value: row.users, pct: row.pct, active: !bySessions },
                  { value: row.sessions, pct: row.sessionsPct, active: bySessions },
                ].map((cell, index) => (
                  <Box key={index} sx={{ textAlign: "right" }}>
                    <Typography variant="body2" sx={{ fontWeight: cell.active ? 700 : 400, lineHeight: 1.2 }}>
                      {formatCount(num(cell.value))}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {formatPct(num(cell.pct))}
                    </Typography>
                  </Box>
                ))}
              </Box>
            );
          })}
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: "minmax(0, 1.2fr) minmax(0, 1fr) minmax(0, 1fr)",
              gap: 1,
              pt: 0.9,
            }}
          >
            <Typography variant="caption" color="text.secondary">
              Total
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ textAlign: "right" }}>
              {formatCount(totals.users)}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ textAlign: "right" }}>
              {formatCount(totals.sessions)}
            </Typography>
          </Box>
          {view.note ? (
            <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1 }}>
              {view.note}
            </Typography>
          ) : null}
          {num(distribution?.botsExcluded) > 0 ? (
            <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.5 }}>
              {formatCount(num(distribution.botsExcluded))} bot sessions excluded
            </Typography>
          ) : null}
        </Box>
      </Box>
    </SectionCard>
  );
}
