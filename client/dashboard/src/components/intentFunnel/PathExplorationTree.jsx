import { useMemo, useState } from "react";
import {
  Box,
  Button,
  FormControl,
  MenuItem,
  Select,
  Tooltip as MuiTooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { alpha } from "@mui/material/styles";
import { SectionCard } from "./shared.jsx";
import {
  INTENT_COLORS,
  PATH_INTENT_OPTIONS,
  PATH_START_OPTIONS,
  PATH_STEP_OPTIONS,
  formatCount,
  formatPct,
} from "./intentFunnelUtils.js";
import {
  buildColumns,
  nodeCenterY,
  normalizeSelection,
  pathLabels,
  selectNode,
  visibleNodes,
} from "./pathTreeUtils.js";

// One colour per recorded action, the same everywhere on the page. Exit is always red.
const STATE_COLORS = {
  page_viewed: "#f59e0b",
  product_viewed: "#2563eb",
  click: "#06b6d4",
  product_added_to_cart: INTENT_COLORS.high,
  checkout_started: "#7c3aed",
  exit: "#ef4444",
};
const FALLBACK_COLOR = "#94a3b8";
const EXIT_COLOR = "#ef4444";

const PATH_STEP_SELECT_OPTIONS = PATH_STEP_OPTIONS.map((n) => ({ value: n, label: `${n} steps` }));
// With a product chosen every journey starts at that product's PDP view.
const PDP_START_OPTIONS = [{ value: "product_viewed", label: "Product View (PDP)" }];

// Card geometry shared by the cards and the connector lines between columns.
const CARD = { cardHeight: 58, gap: 8, headerHeight: 62 };
const COLUMN_WIDTH = 224;
const CONNECTOR_WIDTH = 44;

// On phones every control takes a full row (label left, select filling the rest).
function ControlSelect({ label, value, onChange, options, hint, disabled = false, placeholder }) {
  const select = (
    <FormControl size="small" sx={{ flex: { xs: 1, sm: "none" }, minWidth: 0 }} disabled={disabled}>
      <Select
        value={value}
        onChange={onChange ? (event) => onChange(event.target.value) : undefined}
        displayEmpty={Boolean(placeholder)}
        renderValue={
          placeholder
            ? (current) =>
                options.find((option) => option.value === current)?.label ?? (
                  <Box component="span" sx={{ color: "text.secondary" }}>
                    {placeholder}
                  </Box>
                )
            : undefined
        }
        inputProps={{ "aria-label": label }}
        sx={{ fontSize: 13, minWidth: { xs: 0, sm: 130 }, maxWidth: { sm: 240 } }}
      >
        {options.map((option) => (
          <MenuItem key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </MenuItem>
        ))}
      </Select>
    </FormControl>
  );
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, width: { xs: "100%", sm: "auto" } }}>
      <Typography variant="caption" color="text.secondary" noWrap sx={{ width: { xs: 84, sm: "auto" }, flexShrink: 0 }}>
        {label}
      </Typography>
      {hint ? (
        <MuiTooltip title={hint} arrow>
          <Box component="span" sx={{ display: "flex", flex: { xs: 1, sm: "none" }, minWidth: 0 }}>
            {select}
          </Box>
        </MuiTooltip>
      ) : (
        select
      )}
    </Box>
  );
}

// One step of a path: what it is, how many sessions, and their share of the step before. Click to see what
// happens next (a step nothing follows is just shown).
function NodeCard({ node, parentName, onPick, dimmed, fixedHeight }) {
  const color = STATE_COLORS[node.event] || FALLBACK_COLOR;
  const clickable = node.hasChildren;
  const tip = `${node.name}: ${formatCount(node.sessions)} sessions · ${formatPct(node.pctOfParent)} of ${
    parentName ? `the sessions at ${parentName}` : "all sessions that started here"
  } · ${formatPct(node.pctOfStart)} of everyone who started`;
  return (
    <MuiTooltip title={tip} arrow placement="top" enterDelay={400}>
      <Box
        role={clickable ? "button" : undefined}
        tabIndex={clickable ? 0 : undefined}
        aria-pressed={clickable ? node.selected : undefined}
        onClick={clickable ? onPick : undefined}
        onKeyDown={
          clickable
            ? (event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onPick();
                }
              }
            : undefined
        }
        sx={(theme) => ({
          position: "relative",
          height: fixedHeight ? CARD.cardHeight : "auto",
          minHeight: CARD.cardHeight,
          boxSizing: "border-box",
          px: 1.25,
          py: 0.9,
          borderRadius: 1.5,
          border: "1px solid",
          borderColor: node.selected ? color : "divider",
          borderLeft: `4px solid ${color}`,
          bgcolor: node.selected ? alpha(color, theme.palette.mode === "dark" ? 0.18 : 0.1) : "background.paper",
          opacity: dimmed ? 0.62 : 1,
          cursor: clickable ? "pointer" : "default",
          transition: "background-color .15s ease, opacity .15s ease, border-color .15s ease",
          "&:hover": clickable ? { bgcolor: alpha(color, theme.palette.mode === "dark" ? 0.14 : 0.07), opacity: 1 } : undefined,
          "&:focus-visible": { outline: `2px solid ${color}`, outlineOffset: 1 },
        })}
      >
        <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 1 }}>
          <Typography variant="body2" sx={{ fontWeight: node.selected ? 700 : 600, minWidth: 0 }} noWrap>
            {node.name}
          </Typography>
          <Typography variant="body2" className="dz-num" sx={{ fontWeight: 700, flexShrink: 0 }}>
            {formatCount(node.sessions)}
          </Typography>
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 0.6 }}>
          <Box sx={{ flex: 1, height: 5, borderRadius: 1, bgcolor: "action.hover", overflow: "hidden" }}>
            <Box sx={{ height: "100%", width: `${Math.max(2, Math.min(100, node.pctOfParent))}%`, bgcolor: color, borderRadius: 1 }} />
          </Box>
          <Typography variant="caption" color="text.secondary" className="dz-num" sx={{ flexShrink: 0 }}>
            {formatPct(node.pctOfParent)}
          </Typography>
        </Box>
      </Box>
    </MuiTooltip>
  );
}

// What did not go on from the step before: sessions that ended there, and branches too small to list.
function ColumnFooter({ column, hiddenCount, hiddenSessions, expanded, onToggleExpanded }) {
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5, mt: 1 }}>
      {hiddenCount > 0 || expanded ? (
        <Button size="small" onClick={onToggleExpanded} sx={{ alignSelf: "flex-start", textTransform: "none", fontSize: 12, px: 0.5, minWidth: 0 }}>
          {expanded ? "Show fewer" : `View ${hiddenCount} more · ${formatCount(hiddenSessions)} sessions`}
        </Button>
      ) : null}
      {column.exits > 0 ? (
        <Typography variant="caption" sx={{ color: EXIT_COLOR, fontWeight: 600 }}>
          {`Ended here: ${formatCount(column.exits)} (${formatPct(column.exitsPct)})`}
        </Typography>
      ) : null}
      {column.other > 0 ? (
        <Typography variant="caption" color="text.secondary">
          {`${formatCount(column.other)} (${formatPct(column.otherPct)}) on smaller branches`}
        </Typography>
      ) : null}
    </Box>
  );
}

function columnTitle(column) {
  return column.index === 0 ? "Starting point" : `After ${column.parent.name}`;
}

// A curved line from the picked node of one column to the first node of the next.
function Connector({ fromY, toY, height, color }) {
  return (
    <svg width={CONNECTOR_WIDTH} height={height} style={{ flexShrink: 0, display: "block" }} aria-hidden="true">
      <path
        d={`M0,${fromY} C${CONNECTOR_WIDTH * 0.55},${fromY} ${CONNECTOR_WIDTH * 0.45},${toY} ${CONNECTOR_WIDTH},${toY}`}
        fill="none"
        stroke={color}
        strokeWidth={2}
        strokeOpacity={0.55}
      />
    </svg>
  );
}

export default function PathExplorationTree({
  paths,
  pathStart,
  onPathStartChange,
  steps,
  onStepsChange,
  intent = "all",
  onIntentChange,
  productId = "",
  onProductChange,
  products = [],
  // "ready" | "loading" | "error" | "unavailable": the live (product / intent) view loads on its own
  status = "ready",
}) {
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down("md"));
  const tree = paths?.tree && paths.tree.sessions > 0 ? paths.tree : null;

  // The opened path (node ids, one per column) and which columns list all their nodes. A choice that no longer
  // exists after the filters change is dropped, so the view never shows a path that is not in the data.
  const [picked, setPicked] = useState([]);
  const [expanded, setExpanded] = useState({});
  const selection = useMemo(() => normalizeSelection(tree, picked), [tree, picked]);
  const columns = useMemo(() => buildColumns(tree, selection), [tree, selection]);
  const labels = useMemo(() => pathLabels(tree, selection), [tree, selection]);

  const pick = (columnIndex, nodeId) => {
    setPicked(selectNode(selection, columnIndex, nodeId));
    setExpanded((previous) => Object.fromEntries(Object.entries(previous).filter(([index]) => Number(index) <= columnIndex)));
  };
  const reset = () => {
    setPicked([]);
    setExpanded({});
  };
  const toggleExpanded = (index) => setExpanded((previous) => ({ ...previous, [index]: !previous[index] }));

  const views = columns.map((column) => ({ column, ...visibleNodes(column, Boolean(expanded[column.index])) }));
  const tallest = Math.max(1, ...views.map((view) => view.shown.length));
  const connectorHeight = CARD.headerHeight + tallest * (CARD.cardHeight + CARD.gap);

  const notes =
    tree && paths?.capped ? (
      <>
        Based on the first {formatCount(paths.coverage?.sessions)} matching sessions of the range; pick a shorter date
        range to cover them all.
      </>
    ) : tree && paths?.coverage && paths.coverage.pct != null && paths.coverage.pct < 99.5 ? (
      <>
        Showing the most common paths, covering {formatPct(paths.coverage.pct, 0)} of{" "}
        {formatCount(paths.coverage.totalSessions)} sessions that started here.
      </>
    ) : null;

  let body;
  if (tree) {
    const stepHeader = (column) => (
      <Box sx={{ height: phone ? "auto" : CARD.headerHeight, pb: phone ? 1 : 0, boxSizing: "border-box" }}>
        <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
          {`Step ${column.step}`}
        </Typography>
        <Typography variant="body2" sx={{ fontWeight: 700 }} noWrap>
          {columnTitle(column)}
        </Typography>
        <Typography variant="caption" color="text.secondary" className="dz-num">
          {`${formatCount(column.parent.sessions)} sessions`}
        </Typography>
      </Box>
    );

    body = (
      <>
        <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 0.75, mb: 1.5 }}>
          <Typography variant="caption" color="text.secondary">
            Path
          </Typography>
          {labels.map((label, index) => (
            <Box key={`${label}-${index}`} sx={{ display: "inline-flex", alignItems: "center", gap: 0.75 }}>
              {index > 0 ? (
                <Typography variant="caption" color="text.secondary">
                  ›
                </Typography>
              ) : null}
              <Box sx={{ px: 1, py: 0.2, borderRadius: 1, bgcolor: "action.hover", fontSize: 12, fontWeight: 600 }}>{label}</Box>
            </Box>
          ))}
          {selection.length > 1 ? (
            <Button size="small" onClick={reset} sx={{ textTransform: "none", fontSize: 12, minWidth: 0, ml: 0.5 }}>
              Reset
            </Button>
          ) : null}
        </Box>

        {phone ? (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {views.map(({ column, shown, hiddenCount, hiddenSessions }) => (
              <Box
                key={column.index}
                sx={{ pl: Math.min(column.index, 3) * 1.5, borderLeft: column.index > 0 ? "2px solid" : "none", borderColor: "divider" }}
              >
                {stepHeader(column)}
                <Box sx={{ display: "flex", flexDirection: "column", gap: `${CARD.gap}px` }}>
                  {shown.map((node) => (
                    <NodeCard
                      key={node.id}
                      node={node}
                      parentName={column.parent.name}
                      dimmed={Boolean(column.selectedId) && !node.selected}
                      onPick={() => pick(column.index, node.id)}
                    />
                  ))}
                </Box>
                <ColumnFooter
                  column={column}
                  hiddenCount={hiddenCount}
                  hiddenSessions={hiddenSessions}
                  expanded={Boolean(expanded[column.index])}
                  onToggleExpanded={() => toggleExpanded(column.index)}
                />
              </Box>
            ))}
          </Box>
        ) : (
          <Box sx={{ overflowX: "auto", pb: 1 }}>
            <Box sx={{ display: "flex", alignItems: "flex-start", width: "max-content", minWidth: "100%" }}>
              {views.map(({ column, shown, hiddenCount, hiddenSessions }, position) => {
                const next = views[position + 1];
                const selectedPosition = shown.findIndex((node) => node.selected);
                const selectedNode = shown[selectedPosition];
                return (
                  <Box key={column.index} sx={{ display: "flex", alignItems: "flex-start" }}>
                    <Box sx={{ width: COLUMN_WIDTH, flexShrink: 0 }}>
                      {stepHeader(column)}
                      <Box sx={{ display: "flex", flexDirection: "column", gap: `${CARD.gap}px` }}>
                        {shown.map((node) => (
                          <NodeCard
                            key={node.id}
                            node={node}
                            fixedHeight
                            parentName={column.parent.name}
                            dimmed={Boolean(column.selectedId) && !node.selected}
                            onPick={() => pick(column.index, node.id)}
                          />
                        ))}
                      </Box>
                      <ColumnFooter
                        column={column}
                        hiddenCount={hiddenCount}
                        hiddenSessions={hiddenSessions}
                        expanded={Boolean(expanded[column.index])}
                        onToggleExpanded={() => toggleExpanded(column.index)}
                      />
                    </Box>
                    {next && selectedNode ? (
                      <Connector
                        fromY={nodeCenterY(selectedPosition, CARD)}
                        toY={nodeCenterY(0, CARD)}
                        height={connectorHeight}
                        color={STATE_COLORS[selectedNode.event] || FALLBACK_COLOR}
                      />
                    ) : null}
                  </Box>
                );
              })}
            </Box>
          </Box>
        )}
      </>
    );
  } else {
    body = (
      <Typography variant="body2" color="text.secondary">
        {status === "loading"
          ? "Loading paths..."
          : status === "error"
            ? "Couldn't load paths for this selection. Please try again."
            : status === "unavailable"
              ? "Path exploration for this selection isn't available for this brand yet."
              : paths && !paths.tree
                ? "Path exploration is being updated. Please try again in a few minutes."
                : productId
                  ? "No sessions viewed this product in the selected date range."
                  : "No path data for this selection."}
      </Typography>
    );
  }

  return (
    <SectionCard
      title="Path Exploration"
      info="Where sessions go next, from recorded event sequences. Start from an event, then click a step to see only what happens after that exact path. Percentages are the share of the sessions at the step before. 'Ended here' is sessions that stopped at that step. Pick a product to start every journey at that product's page, or an intent level to look at only those sessions."
      action={
        <Box
          sx={{
            display: "flex",
            flexDirection: { xs: "column", sm: "row" },
            flexWrap: "wrap",
            alignItems: { xs: "stretch", sm: "center" },
            gap: { xs: 1, md: 1.5 },
            width: { xs: "100%", sm: "auto" },
          }}
        >
          <ControlSelect
            label="Start with"
            value={productId ? "product_viewed" : pathStart}
            onChange={onPathStartChange}
            options={productId ? PDP_START_OPTIONS : PATH_START_OPTIONS}
            disabled={Boolean(productId)}
            hint={productId ? "Journeys start at the chosen product's page" : undefined}
          />
          <ControlSelect label="Paths" value={steps} onChange={onStepsChange} options={PATH_STEP_SELECT_OPTIONS} />
          <ControlSelect label="Intent" value={intent} onChange={onIntentChange} options={PATH_INTENT_OPTIONS} disabled={!onIntentChange} />
          <ControlSelect
            label="Products"
            value={productId}
            onChange={onProductChange}
            placeholder="All products"
            options={[{ value: "", label: "All products" }, ...products.map((p) => ({ value: p.id, label: p.name }))]}
            disabled={!onProductChange}
            hint={products.length === 0 ? "No top products found for this store yet" : undefined}
          />
        </Box>
      }
    >
      {notes ? (
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 1 }}>
          {notes}
        </Typography>
      ) : null}
      <Box sx={{ opacity: status === "loading" && tree ? 0.5 : 1, transition: "opacity 0.2s ease" }}>{body}</Box>
    </SectionCard>
  );
}
