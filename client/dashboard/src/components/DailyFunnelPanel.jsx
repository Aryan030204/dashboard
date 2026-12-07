import { PageHeader, FilterBar, FilterBarSeparator, Segmented } from "./datum/index.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dayjs from "dayjs";
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  CircularProgress,
  Collapse,
  FormControl,
  IconButton,
  InputAdornment,
  InputLabel,
  List,
  ListItemButton,
  ListItemText,
  ListSubheader,
  MenuItem,
  Popover,
  Select,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  TableSortLabel,
  TextField,
  Tooltip,
  Typography,
  useTheme,
} from "@mui/material";
import { CalendarDays, ChevronDown } from "lucide-react";
import AddIcon from "@mui/icons-material/Add";
import FilterAddBox from "./ui/FilterAddBox.jsx";
import DeleteIcon from "@mui/icons-material/Delete";
import DownloadIcon from "@mui/icons-material/Download";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import SearchIcon from "@mui/icons-material/Search";
import TrendingDownIcon from "@mui/icons-material/TrendingDown";
import TrendingUpIcon from "@mui/icons-material/TrendingUp";
import { DatePicker } from "@shopify/polaris";
import { getDailyFunnel } from "../lib/api.js";
import { getTokens } from "../design/tokens.js";
import UtmSourceTrend from "./UtmSourceTrend.jsx";
import { MAX_SERIES, effectiveSelection, toggleSelection, slotColor } from "../lib/utmTrend.js";
import { useInrCurrency } from "../lib/currency.js";
import { validateFilter } from "../lib/filterValidation.js";
import {
  defaultMonthRange, isPartialMonth, monthLabel, monthOptions, monthRangeDates, withFrom, withTo,
} from "../lib/monthRange.js";
import { completeWeeks, spanLabel, sumRowsByWeek, weekLabel } from "../lib/weekRange.js";

const DATE_PRESETS = [
  {
    label: "Today",
    getValue: () => [dayjs().startOf("day"), dayjs().startOf("day")],
  },
  {
    label: "Yesterday",
    getValue: () => [
      dayjs().subtract(1, "day").startOf("day"),
      dayjs().subtract(1, "day").startOf("day"),
    ],
  },
  {
    label: "Last 7 days",
    getValue: () => [
      dayjs().subtract(6, "day").startOf("day"),
      dayjs().startOf("day"),
    ],
  },
  {
    label: "Last 30 days",
    getValue: () => [
      dayjs().subtract(30, "day").startOf("day"),
      dayjs().subtract(1, "day").startOf("day"),
    ],
  },
  {
    label: "Last month",
    getValue: () => [
      dayjs().subtract(1, "month").startOf("month").startOf("day"),
      dayjs().subtract(1, "month").endOf("month").startOf("day"),
    ],
  },
  {
    label: "Month-to-date",
    getValue: () => [
      dayjs().startOf("month").startOf("day"),
      dayjs().startOf("day"),
    ],
  },
  {
    label: "Last 90 days",
    getValue: () => [
      dayjs().subtract(90, "day").startOf("day"),
      dayjs().subtract(1, "day").startOf("day"),
    ],
  },
];

function formatDateValue(value) {
  const parsed = dayjs(value);
  return parsed.isValid() ? parsed.format("YYYY-MM-DD") : "";
}

function toSafeNumber(value) {
  const next = Number(value || 0);
  return Number.isFinite(next) ? next : 0;
}

function formatCount(value) {
  return toSafeNumber(value).toLocaleString();
}

function formatPercent(numerator, denominator) {
  const safeDenominator = toSafeNumber(denominator);
  if (safeDenominator <= 0) return "0%";
  const value = (toSafeNumber(numerator) / safeDenominator) * 100;
  return `${value.toFixed(2)}%`;
}

function getDailyPercentDisplay(row, columnId, basis) {
  if (basis === "sessions") {
    switch (columnId) {
      case "atc_sessions":
        return formatPercent(row.atc_sessions, row.sessions);
      case "ci_events":
        return formatPercent(row.ci_events, row.sessions);
      case "orders":
        return formatPercent(row.orders, row.sessions);
      case "discount_amount":
        return formatPercent(row.discount_amount, row.sales);
      case "prepaid_orders":
        return formatPercent(row.prepaid_orders, row.orders);
      case "cod_orders":
        return formatPercent(row.cod_orders, row.orders);
      case "partially_paid_orders":
        return formatPercent(row.partially_paid_orders, row.orders);
      case "cvr":
        return formatPercent(row.orders, row.sessions);
      default:
        return formatCount(row[columnId]);
    }
  }

  switch (columnId) {
    case "atc_sessions":
      return formatPercent(row.atc_sessions, row.sessions);
    case "ci_events":
      return formatPercent(row.ci_events, row.sessions);
    case "orders":
      return formatPercent(row.orders, row.ci_events);
    case "discount_amount":
      return formatPercent(row.discount_amount, row.sales);
    case "prepaid_orders":
      return formatPercent(row.prepaid_orders, row.orders);
    case "cod_orders":
      return formatPercent(row.cod_orders, row.orders);
    case "partially_paid_orders":
      return formatPercent(row.partially_paid_orders, row.orders);
    case "cvr":
      return formatPercent(row.orders, row.sessions);
    default:
      return formatCount(row[columnId]);
  }
}

function formatPanelDate(value) {
  const parsed = dayjs(value);
  return parsed.isValid() ? parsed.format("DD MMM YYYY") : value || "—";
}

function escapeCsvValue(value) {
  const normalized = value == null ? "" : String(value);
  if (/[",\n]/.test(normalized)) {
    return `"${normalized.replace(/"/g, '""')}"`;
  }
  return normalized;
}

function sortRows(rows, sortBy, sortDir) {
  const direction = sortDir === "asc" ? 1 : -1;
  return [...rows].sort((left, right) => {
    const a = left?.[sortBy];
    const b = right?.[sortBy];

    if (typeof a === "number" || typeof b === "number") {
      return ((Number(a) || 0) - (Number(b) || 0)) * direction;
    }

    return String(a || "").localeCompare(String(b || "")) * direction;
  });
}

function DeltaBadge({ current, previous }) {
  const curr = Number(current || 0);
  const prev = Number(previous || 0);
  const diff = curr - prev;
  if (prev === 0 && curr === 0) return null;

  const diffPct = prev === 0 ? 100 : (diff / prev) * 100;
  const color = diff >= 0 ? "success.main" : "error.main";
  const Icon = diff >= 0 ? TrendingUpIcon : TrendingDownIcon;

  return (
    <Box
      component="span"
      sx={{
        display: "inline-flex",
        alignItems: "center",
        color,
        fontSize: "0.72rem",
        fontWeight: 600,
        mt: 0.25,
      }}
    >
      {Math.abs(diff) > 0.0001 ? <Icon fontSize="inherit" sx={{ mr: 0.25 }} /> : null}
      {Math.abs(diffPct).toFixed(1)}%
    </Box>
  );
}

const UTM_FILTER_FIELDS = [
  { id: "sessions", label: "Sessions" },
  { id: "atc_sessions", label: "ATC Sessions" },
  { id: "orders", label: "Orders" },
  { id: "prepaid_orders", label: "PP Orders" },
  { id: "cod_orders", label: "COD Orders" },
  { id: "partially_paid_orders", label: "PPCOD Orders" },
  { id: "cvr", label: "Conversion Rate" },
];

const UTM_FILTER_OPERATORS = [
  { id: "gt", label: "> (Gt)" },
  { id: "gte", label: ">= (Min)" },
  { id: "lt", label: "< (Lt)" },
  { id: "lte", label: "<= (Max)" },
];

const DAILY_COLUMNS = [
  { id: "date", label: "Date", align: "left" },
  { id: "sessions", label: "Sessions", align: "right" },
  { id: "atc_sessions", label: "ATC Sessions", align: "right" },
  { id: "ci_events", label: "CI Events", align: "right" },
  { id: "orders", label: "Orders", align: "right" },
  { id: "discount_amount", label: "Discounts", align: "right" },
  { id: "prepaid_orders", label: "PP Orders", align: "right" },
  { id: "cod_orders", label: "COD Orders", align: "right" },
  { id: "partially_paid_orders", label: "PPCOD Orders", align: "right" },
  { id: "cvr", label: "Conversion Rate", align: "right" },
];

const UTM_COLUMNS = [
  { id: "utm_source", label: "UTM Source", align: "left" },
  { id: "sessions", label: "Sessions", align: "right" },
  { id: "atc_sessions", label: "ATC Sessions", align: "right" },
  { id: "orders", label: "Orders", align: "right" },
  { id: "prepaid_orders", label: "PP Orders", align: "right" },
  { id: "cod_orders", label: "COD Orders", align: "right" },
  { id: "partially_paid_orders", label: "PPCOD Orders", align: "right" },
  { id: "cvr", label: "Conversion Rate", align: "right" },
];

function applyNumericFilters(rows, filters) {
  if (!Array.isArray(filters) || filters.length === 0) return rows;

  return rows.filter((row) =>
    filters.every((filter) => {
      const candidate = Number(row?.[filter.field]);
      const target = Number(filter.value);
      if (!Number.isFinite(candidate) || !Number.isFinite(target)) return false;

      switch (filter.operator) {
        case "gt":
          return candidate > target;
        case "gte":
          return candidate >= target;
        case "lt":
          return candidate < target;
        case "lte":
          return candidate <= target;
        default:
          return true;
      }
    }),
  );
}

// The UTM source funnel compares two periods of at most this many days (the API enforces it too).
const UTM_FUNNEL_MAX_DAYS = 7;

export function FunnelDateRangePicker({ startDate, endDate, onApply }) {
  const [anchorEl, setAnchorEl] = useState(null);
  const [month, setMonth] = useState(dayjs(endDate || dayjs()).month());
  const [year, setYear] = useState(dayjs(endDate || dayjs()).year());
  const theme = useTheme();
  const isDark = theme.palette.mode === "dark";

  const handleOpen = useCallback((event) => {
    setAnchorEl(event.currentTarget);
  }, []);

  const handleClose = useCallback(() => setAnchorEl(null), []);
  const handleMonthChange = useCallback((nextMonth, nextYear) => {
    setMonth(nextMonth);
    setYear(nextYear);
  }, []);

  const handleRangeChange = useCallback(
    ({ start: rawStart, end: rawEnd }) => {
      const nextStart = rawStart ? dayjs(rawStart).startOf("day") : null;
      const nextEnd = rawEnd ? dayjs(rawEnd).startOf("day") : null;
      if (!nextStart) return;

      const resolvedEnd = nextEnd || nextStart;
      const normalizedStart = nextStart.isAfter(resolvedEnd)
        ? resolvedEnd
        : nextStart;
      const normalizedEnd = nextStart.isAfter(resolvedEnd)
        ? nextStart
        : resolvedEnd;

      setMonth(normalizedEnd.month());
      setYear(normalizedEnd.year());
      onApply(normalizedStart, normalizedEnd);
    },
    [onApply],
  );

  const selectedRange = useMemo(() => {
    const selectedStart = startDate ? dayjs(startDate) : null;
    const selectedEnd = endDate ? dayjs(endDate) : selectedStart;
    if (!selectedStart || !selectedEnd) return undefined;
    return {
      start: selectedStart.toDate(),
      end: selectedEnd.toDate(),
    };
  }, [endDate, startDate]);

  const activePresetLabel = useMemo(() => {
    const start = startDate ? dayjs(startDate).startOf("day") : null;
    const end = endDate ? dayjs(endDate).startOf("day") : null;
    if (!start || !end) return "";
    const match = DATE_PRESETS.find((preset) => {
      const [presetStart, presetEnd] = preset.getValue();
      return (
        start.isSame(presetStart, "day") &&
        end.isSame(presetEnd, "day")
      );
    });
    return match?.label || "";
  }, [endDate, startDate]);

  const displayLabel = useMemo(() => {
    const start = startDate ? dayjs(startDate) : null;
    const end = endDate ? dayjs(endDate) : null;
    if (!start || !end) return "Select dates";
    return start.isSame(end, "day")
      ? start.format("MMM DD, YYYY")
      : `${start.format("MMM DD")} - ${end.format("MMM DD, YYYY")}`;
  }, [endDate, startDate]);

  return (
    <>
      <Button
        onClick={handleOpen}
        startIcon={<CalendarDays size={16} />}
        endIcon={<ChevronDown size={14} />}
        sx={{
          px: 1.5,
          minWidth: 200,
          height: 32,
          color: "text.primary",
          textTransform: "none",
          fontWeight: 500,
          fontSize: "0.8125rem",
          justifyContent: "space-between",
          borderRadius: "8px",
          border: "1px solid",
          borderColor: "var(--dz-line-2)",
          bgcolor: "var(--dz-panel)",
          whiteSpace: "nowrap",
          "&:hover": {
            bgcolor: "var(--dz-hover)",
          },
        }}
      >
        {displayLabel}
      </Button>

      <Popover
        open={Boolean(anchorEl)}
        anchorEl={anchorEl}
        onClose={handleClose}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        transformOrigin={{ vertical: "top", horizontal: "left" }}
        PaperProps={{
          sx: {
            mt: 1,
            borderRadius: 2,
            overflow: "hidden",
            maxWidth: "fit-content",
            backdropFilter: "blur(12px)",
            backgroundColor: isDark
              ? "rgba(30, 30, 30, 0.6)"
              : "rgba(255, 255, 255, 0.8)",
            border: "1px solid",
            borderColor: isDark
              ? "rgba(255, 255, 255, 0.1)"
              : "rgba(0, 0, 0, 0.05)",
            boxShadow: isDark
              ? "0 8px 32px rgba(0, 0, 0, 0.5)"
              : "0 8px 32px rgba(0, 0, 0, 0.1)",
          },
        }}
      >
        <Box
          sx={{ display: "flex", flexDirection: { xs: "column", sm: "row" } }}
        >
          <List
            sx={{
              minWidth: 140,
              bgcolor: "transparent",
              borderRight: "1px solid",
              borderColor: isDark
                ? "rgba(255, 255, 255, 0.1)"
                : "rgba(0,0,0,0.1)",
              py: 0,
            }}
          >
            {DATE_PRESETS.map((preset) => (
              <ListItemButton
                key={preset.label}
                selected={activePresetLabel === preset.label}
                onClick={() => {
                  const [presetStart, presetEnd] = preset.getValue();
                  onApply(presetStart, presetEnd);
                  setMonth(presetEnd.month());
                  setYear(presetEnd.year());
                  handleClose();
                }}
                dense
                sx={{
                  "&:hover": {
                    bgcolor: isDark
                      ? "rgba(255,255,255,0.05)"
                      : "rgba(0,0,0,0.05)",
                  },
                }}
              >
                <ListItemText
                  primary={preset.label}
                  primaryTypographyProps={{ variant: "body2" }}
                />
              </ListItemButton>
            ))}
          </List>
          <Box
            sx={{
              p: 2,
              maxWidth: 350,
              "& .Polaris-DatePicker": {
                background: "transparent !important",
              },
              "& .Polaris-DatePicker__Month": {
                background: "transparent !important",
              },
              "& .Polaris-DatePicker__Title": {
                color: isDark ? "#fff" : "inherit",
              },
              "& .Polaris-DatePicker__Day": {
                color: isDark ? "#ddd" : "inherit",
                "&:hover": {
                  bgcolor: isDark ? "rgba(255,255,255,0.1)" : "",
                },
              },
              "& .Polaris-DatePicker__Day--today": {
                color: isDark ? "#fff" : "inherit",
                fontWeight: "bold",
              },
              "& .Polaris-DatePicker__Day--selected": {
                bgcolor: "primary.main",
                color: "#fff",
              },
              "& .Polaris-DatePicker__Day--inRange": {
                bgcolor: isDark
                  ? "rgba(91, 163, 224, 0.3)"
                  : "rgba(11, 107, 203, 0.1)",
              },
            }}
          >
            <DatePicker
              month={month}
              year={year}
              onChange={handleRangeChange}
              onMonthChange={handleMonthChange}
              selected={selectedRange}
              disableDatesAfter={dayjs().endOf("day").toDate()}
              allowRange
            />
          </Box>
        </Box>
      </Popover>
    </>
  );
}

export function FunnelSingleDatePicker({ date, onApply, compact = false }) {
  const [anchorEl, setAnchorEl] = useState(null);
  const [month, setMonth] = useState(dayjs(date || dayjs()).month());
  const [year, setYear] = useState(dayjs(date || dayjs()).year());
  const theme = useTheme();
  const isDark = theme.palette.mode === "dark";

  const handleOpen = useCallback((event) => {
    setAnchorEl(event.currentTarget);
  }, []);

  const handleClose = useCallback(() => setAnchorEl(null), []);
  const handleMonthChange = useCallback((nextMonth, nextYear) => {
    setMonth(nextMonth);
    setYear(nextYear);
  }, []);

  const selected = useMemo(() => {
    const selectedDate = date ? dayjs(date) : dayjs();
    return {
      start: selectedDate.startOf("day").toDate(),
      end: selectedDate.startOf("day").toDate(),
    };
  }, [date]);

  const displayLabel = useMemo(() => {
    const selectedDate = date ? dayjs(date) : null;
    if (!selectedDate?.isValid()) return "Select date";
    return compact
      ? selectedDate.format("DD MMM YY")
      : selectedDate.format("MMM DD, YYYY");
  }, [date, compact]);

  return (
    <>
      <Button
        onClick={handleOpen}
        startIcon={<CalendarDays size={compact ? 14 : 16} />}
        endIcon={<ChevronDown size={compact ? 12 : 14} />}
        sx={{
          px: compact ? 1.25 : 2,
          minWidth: compact ? "fit-content" : 200,
          height: 32,
          color: "text.primary",
          textTransform: "none",
          fontWeight: 500,
          fontSize: "0.8125rem",
          justifyContent: "space-between",
          borderRadius: "8px",
          border: "1px solid",
          borderColor: "var(--dz-line-2)",
          bgcolor: "var(--dz-panel)",
          whiteSpace: "nowrap",
          "&:hover": {
            bgcolor: "var(--dz-hover)",
          },
        }}
      >
        {displayLabel}
      </Button>

      <Popover
        open={Boolean(anchorEl)}
        anchorEl={anchorEl}
        onClose={handleClose}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        transformOrigin={{ vertical: "top", horizontal: "left" }}
        PaperProps={{
          sx: {
            mt: 1,
            borderRadius: 2,
            overflow: "hidden",
            maxWidth: "fit-content",
            backdropFilter: "blur(12px)",
            backgroundColor: isDark
              ? "rgba(30, 30, 30, 0.6)"
              : "rgba(255, 255, 255, 0.8)",
            border: "1px solid",
            borderColor: isDark
              ? "rgba(255, 255, 255, 0.1)"
              : "rgba(0, 0, 0, 0.05)",
            boxShadow: isDark
              ? "0 8px 32px rgba(0, 0, 0, 0.5)"
              : "0 8px 32px rgba(0, 0, 0, 0.1)",
          },
        }}
      >
        <Box
          sx={{
            p: 2,
            maxWidth: 350,
            "& .Polaris-DatePicker": {
              background: "transparent !important",
            },
            "& .Polaris-DatePicker__Month": {
              background: "transparent !important",
            },
            "& .Polaris-DatePicker__Title": {
              color: isDark ? "#fff" : "inherit",
            },
            "& .Polaris-DatePicker__Day": {
              color: isDark ? "#ddd" : "inherit",
            },
            "& .Polaris-DatePicker__Day--today": {
              color: isDark ? "#fff" : "inherit",
              fontWeight: "bold",
            },
            "& .Polaris-DatePicker__Day--selected": {
              bgcolor: "primary.main",
              color: "#fff",
            },
          }}
        >
          <DatePicker
            month={month}
            year={year}
            onMonthChange={handleMonthChange}
            selected={selected}
            disableDatesAfter={dayjs().endOf("day").toDate()}
            onChange={({ start: rawStart, end: rawEnd }) => {
              const picked = rawEnd || rawStart;
              if (!picked) return;
              const nextDate = dayjs(picked).startOf("day");
              setMonth(nextDate.month());
              setYear(nextDate.year());
              onApply(nextDate);
              handleClose();
            }}
          />
        </Box>
      </Popover>
    </>
  );
}

export function FunnelRangeOrDatePicker({ startDate, endDate, onApply, compact = false, maxDays = null }) {
  const [anchorEl, setAnchorEl] = useState(null);
  const [month, setMonth] = useState(dayjs(startDate || dayjs()).month());
  const [year, setYear] = useState(dayjs(startDate || dayjs()).year());
  const theme = useTheme();
  const isDark = theme.palette.mode === "dark";

  const handleOpen = useCallback((event) => {
    setAnchorEl(event.currentTarget);
  }, []);

  const handleClose = useCallback(() => setAnchorEl(null), []);
  const handleMonthChange = useCallback((nextMonth, nextYear) => {
    setMonth(nextMonth);
    setYear(nextYear);
  }, []);

  const selected = useMemo(() => {
    const s = startDate ? dayjs(startDate) : dayjs();
    const e = endDate ? dayjs(endDate) : s;
    return {
      start: s.startOf("day").toDate(),
      end: e.startOf("day").toDate(),
    };
  }, [startDate, endDate]);

  const displayLabel = useMemo(() => {
    const s = startDate ? dayjs(startDate) : null;
    const e = endDate ? dayjs(endDate) : null;
    if (!s?.isValid()) return "Select date";
    const fmt = compact ? "DD MMM YY" : "MMM DD, YYYY";
    if (!e?.isValid() || s.isSame(e, "day")) return s.format(fmt);
    return `${s.format(fmt)} – ${e.format(fmt)}`;
  }, [startDate, endDate, compact]);

  return (
    <>
      <Button
        onClick={handleOpen}
        startIcon={<CalendarDays size={compact ? 14 : 16} />}
        endIcon={<ChevronDown size={compact ? 12 : 14} />}
        sx={{
          px: compact ? 1.25 : 2,
          minWidth: compact ? "fit-content" : 200,
          height: 32,
          color: "text.primary",
          textTransform: "none",
          fontWeight: 500,
          fontSize: "0.8125rem",
          justifyContent: "space-between",
          borderRadius: "8px",
          border: "1px solid",
          borderColor: "var(--dz-line-2)",
          bgcolor: "var(--dz-panel)",
          whiteSpace: "nowrap",
          "&:hover": {
            bgcolor: "var(--dz-hover)",
          },
        }}
      >
        {displayLabel}
      </Button>

      <Popover
        open={Boolean(anchorEl)}
        anchorEl={anchorEl}
        onClose={handleClose}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        transformOrigin={{ vertical: "top", horizontal: "left" }}
        PaperProps={{
          sx: {
            mt: 1,
            borderRadius: 2,
            overflow: "hidden",
            maxWidth: "fit-content",
            backdropFilter: "blur(12px)",
            backgroundColor: isDark
              ? "rgba(30, 30, 30, 0.6)"
              : "rgba(255, 255, 255, 0.8)",
            border: "1px solid",
            borderColor: isDark
              ? "rgba(255, 255, 255, 0.1)"
              : "rgba(0, 0, 0, 0.05)",
            boxShadow: isDark
              ? "0 8px 32px rgba(0, 0, 0, 0.5)"
              : "0 8px 32px rgba(0, 0, 0, 0.1)",
          },
        }}
      >
        <Box
          sx={{
            p: 2,
            maxWidth: 350,
            "& .Polaris-DatePicker": {
              background: "transparent !important",
            },
            "& .Polaris-DatePicker__Month": {
              background: "transparent !important",
            },
            "& .Polaris-DatePicker__Title": {
              color: isDark ? "#fff" : "inherit",
            },
            "& .Polaris-DatePicker__Day": {
              color: isDark ? "#ddd" : "inherit",
            },
            "& .Polaris-DatePicker__Day--today": {
              color: isDark ? "#fff" : "inherit",
              fontWeight: "bold",
            },
            "& .Polaris-DatePicker__Day--selected": {
              bgcolor: "primary.main",
              color: "#fff",
            },
            "& .Polaris-DatePicker__Day--inRange": {
              bgcolor: isDark
                ? "rgba(91, 163, 224, 0.3)"
                : "rgba(11, 107, 203, 0.1)",
            },
          }}
        >
          <DatePicker
            month={month}
            year={year}
            onMonthChange={handleMonthChange}
            selected={selected}
            disableDatesAfter={dayjs().endOf("day").toDate()}
            allowRange
            onChange={({ start: rawStart, end: rawEnd }) => {
              if (!rawStart) return;
              const nextStart = dayjs(rawStart).startOf("day");
              let nextEnd = dayjs(rawEnd || rawStart).startOf("day");
              // Polaris has no maximum range: a longer pick keeps its start and stops at the cap.
              if (maxDays && nextEnd.diff(nextStart, "day") + 1 > maxDays) {
                nextEnd = nextStart.add(maxDays - 1, "day");
              }
              onApply(nextStart.format("YYYY-MM-DD"), nextEnd.format("YYYY-MM-DD"));
            }}
          />
          {maxDays ? (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: "block", mt: 1, textAlign: "center" }}
            >
              Pick a day or a range of up to {maxDays} days
            </Typography>
          ) : null}
        </Box>
      </Popover>
    </>
  );
}

// From / To month selects of the monthly view. The helpers keep the range ordered and at most 6 months long.
function FunnelMonthRangePicker({ range, today, onChange }) {
  const options = monthOptions(today);
  const select = (label, value, apply) => (
    <Select
      size="small"
      value={value}
      onChange={(event) => onChange(apply(event.target.value))}
      inputProps={{ "aria-label": label }}
      renderValue={(month) => `${label} ${monthLabel(month)}`}
      sx={{ fontSize: "0.8125rem", fontWeight: 600, "& .MuiSelect-select": { py: 0.75 } }}
    >
      {options.map((month) => (
        <MenuItem key={month} value={month} sx={{ fontSize: "0.8125rem" }}>
          {monthLabel(month)}
        </MenuItem>
      ))}
    </Select>
  );
  return (
    <>
      {select("From", range.from, (month) => withFrom(range, month, today))}
      {select("To", range.to, (month) => withTo(range, month))}
    </>
  );
}

function FunnelRowTag({ live, period = "month" }) {
  return (
    <Box
      component="span"
      title={live ? undefined : `Some days of this ${period} have no data`}
      sx={{
        px: 0.75,
        py: 0.25,
        borderRadius: 999,
        fontSize: "0.65rem",
        fontWeight: 800,
        letterSpacing: "0.04em",
        textTransform: "uppercase",
        color: live ? "#14532d" : "#713f12",
        bgcolor: live ? "#bbf7d0" : "#fef08a",
        border: live ? "1px solid #86efac" : "1px solid #fde047",
        lineHeight: 1.2,
        ...(live
          ? {
              animation: "dailyFunnelLivePulse 1.2s ease-in-out infinite",
              "@keyframes dailyFunnelLivePulse": {
                "0%": { opacity: 0.55, transform: "scale(0.98)" },
                "50%": { opacity: 1, transform: "scale(1)" },
                "100%": { opacity: 0.55, transform: "scale(0.98)" },
              },
            }
          : {}),
      }}
    >
      {live ? "Live" : "Partial"}
    </Box>
  );
}

export default function DailyFunnelPanel({
  brandKey,
  initialStartDate,
  initialEndDate,
  canAccessUtmFunnelTable = true,
  canAccessUtmCampaignGrain = true,
  canAccessPercentBasisToggle = false,
}) {
  const initialStart = useMemo(
    () => formatDateValue(initialStartDate || dayjs().subtract(6, "day")),
    [initialStartDate],
  );
  const initialEnd = useMemo(
    () => formatDateValue(initialEndDate || dayjs()),
    [initialEndDate],
  );
  const [startDate, setStartDate] = useState(initialStart);
  const [endDate, setEndDate] = useState(initialEnd);
  const [utmDate, setUtmDate] = useState(initialEnd);
  const [utmEndDate, setUtmEndDate] = useState(initialEnd);
  const [compareUtmDate, setCompareUtmDate] = useState(() =>
    dayjs(initialEnd).subtract(1, "day").format("YYYY-MM-DD"),
  );
  const [compareUtmEndDate, setCompareUtmEndDate] = useState(() =>
    dayjs(initialEnd).subtract(1, "day").format("YYYY-MM-DD"),
  );
  const [displayMode, setDisplayMode] = useState("count");
  const [dailyPercentBasis, setDailyPercentBasis] = useState("sessions");
  const [rows, setRows] = useState([]);
  const today = dayjs().format("YYYY-MM-DD");
  const [view, setView] = useState("daily"); // "daily" | "weekly" | "monthly"
  const theme = useTheme();
  const seriesTokens = theme.palette.datumTokens || getTokens(theme.palette.mode);
  const [weeklyBasis, setWeeklyBasis] = useState("daily"); // the weekly view follows the date range or the month range
  const isMonthly = view === "monthly";
  const isWeekly = view === "weekly";
  const usesMonths = isMonthly || (isWeekly && weeklyBasis === "monthly");
  const [monthRange, setMonthRange] = useState(() => defaultMonthRange(dayjs().format("YYYY-MM-DD")));
  const { start: monthStart, end: monthEnd } = monthRangeDates(monthRange, today);
  // What the month range needs from the server: month totals, or daily rows to add up into weeks.
  const monthGrain = isMonthly ? "monthly" : isWeekly && weeklyBasis === "monthly" ? "daily" : null;
  const monthKey = monthGrain && brandKey ? `${brandKey}|${monthGrain}|${monthStart}|${monthEnd}` : "";
  const [monthData, setMonthData] = useState({ key: "", rows: [], error: "" });
  const monthCache = useRef(new Map()); // switching views does not query the same range again
  const [utmSourceRows, setUtmSourceRows] = useState([]);
  const [utmCampaignRows, setUtmCampaignRows] = useState([]);
  const [utmSourceFilter, setUtmSourceFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const [utmSourceLoading, setUtmSourceLoading] = useState(false);
  const [utmCampaignLoading, setUtmCampaignLoading] = useState(false);
  const [error, setError] = useState("");
  const [utmSourceError, setUtmSourceError] = useState("");
  const [utmCampaignError, setUtmCampaignError] = useState("");
  const utmLoading = utmSourceFilter ? utmCampaignLoading : utmSourceLoading;
  const utmError = utmSourceFilter ? utmCampaignError : utmSourceError;
  const utmRows = utmSourceFilter ? utmCampaignRows : utmSourceRows;
  const [dailySortBy, setDailySortBy] = useState("date");
  const [dailySortDir, setDailySortDir] = useState("desc");
  const [utmSortBy, setUtmSortBy] = useState("sessions");
  const [utmSortDir, setUtmSortDir] = useState("desc");
  const [dailyPage, setDailyPage] = useState(0);
  const [dailyRowsPerPage, setDailyRowsPerPage] = useState(10);
  const [utmPage, setUtmPage] = useState(0);
  const [utmRowsPerPage, setUtmRowsPerPage] = useState(10);
  const [utmFilters, setUtmFilters] = useState([]);
  const [utmFilterExpanded, setUtmFilterExpanded] = useState(false);
  const [showUtmFilterForm, setShowUtmFilterForm] = useState(false);
  const [utmFilterField, setUtmFilterField] = useState("sessions");
  const [utmFilterOperator, setUtmFilterOperator] = useState("gt");
  const [utmFilterValue, setUtmFilterValue] = useState("");
  const currency = useInrCurrency(brandKey, usesMonths ? monthEnd : endDate);

  // Rows for the month range are requested only while a view that needs them is open.
  useEffect(() => {
    if (!monthKey || !brandKey) return undefined;
    const cached = monthCache.current.get(monthKey);
    if (cached) {
      setMonthData({ key: monthKey, rows: cached, error: "" });
      return undefined;
    }

    let cancelled = false;
    const fail = () => {
      if (!cancelled) {
        setMonthData({ key: monthKey, rows: [], error: `Failed to load ${monthGrain === "monthly" ? "monthly" : "weekly"} funnel rows.` });
      }
    };
    getDailyFunnel({
      brand_key: brandKey,
      start: monthStart,
      end: monthEnd,
      granularity: monthGrain === "monthly" ? "monthly" : undefined,
      includeUtm: false,
    })
      .then((result) => {
        if (cancelled) return;
        // A server that does not know about months would return days: never show those as months.
        if (result?.error || (monthGrain === "monthly" && result?.granularity !== "monthly")) {
          fail();
          return;
        }
        const nextRows = Array.isArray(result.rows) ? result.rows : [];
        monthCache.current.set(monthKey, nextRows);
        setMonthData({ key: monthKey, rows: nextRows, error: "" });
      })
      .catch(fail);

    return () => {
      cancelled = true;
    };
  }, [brandKey, monthEnd, monthGrain, monthKey, monthStart]);

  useEffect(() => {
    setStartDate(initialStart);
  }, [initialStart]);

  useEffect(() => {
    setEndDate(initialEnd);
  }, [initialEnd]);

  useEffect(() => {
    setUtmDate(initialEnd);
    setUtmEndDate(initialEnd);
    const previousDay = dayjs(initialEnd).subtract(1, "day").format("YYYY-MM-DD");
    setCompareUtmDate(previousDay);
    setCompareUtmEndDate(previousDay);
  }, [initialEnd]);

  useEffect(() => {
    setUtmSourceFilter("");
    setUtmPage(0);
  }, [brandKey]);

  useEffect(() => {
    let cancelled = false;

    if (!brandKey || !startDate || !endDate) {
      setRows([]);
      setError("");
      return () => {
        cancelled = true;
      };
    }

    setLoading(true);
    setError("");

    getDailyFunnel({
      brand_key: brandKey,
      start: startDate,
      end: endDate,
      includeUtm: false,
    })
      .then((result) => {
        if (cancelled) return;
        if (result?.error) {
          setRows([]);
          setError("Failed to load daily funnel rows.");
          return;
        }
        setRows(Array.isArray(result?.rows) ? result.rows : []);
      })
      .catch(() => {
        if (cancelled) return;
        setRows([]);
        setError("Failed to load daily funnel rows.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [brandKey, endDate, startDate]);

  useEffect(() => {
    let cancelled = false;

    if (!canAccessUtmFunnelTable || !brandKey || !utmDate) {
      setUtmSourceRows([]);
      setUtmSourceError("");
      return () => {
        cancelled = true;
      };
    }

    setUtmSourceLoading(true);
    setUtmSourceError("");

    getDailyFunnel({
      brand_key: brandKey,
      start: utmDate,
      end: utmEndDate,
      utmDate,
      utmEndDate,
      compareUtmDate,
      compareUtmEndDate,
      includeDaily: false,
      includeUtm: true,
    })
      .then((result) => {
        if (cancelled) return;
        if (result?.error) {
          setUtmSourceRows([]);
          setUtmSourceError("Failed to load UTM source funnel rows.");
          return;
        }
        setUtmSourceRows(Array.isArray(result?.utmRows) ? result.utmRows : []);
      })
      .catch(() => {
        if (cancelled) return;
        setUtmSourceRows([]);
        setUtmSourceError("Failed to load UTM source funnel rows.");
      })
      .finally(() => {
        if (!cancelled) setUtmSourceLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [brandKey, canAccessUtmFunnelTable, utmDate, utmEndDate, compareUtmDate, compareUtmEndDate]);

  useEffect(() => {
    let cancelled = false;

    if (
      !canAccessUtmFunnelTable ||
      !canAccessUtmCampaignGrain ||
      !brandKey ||
      !utmDate ||
      !utmSourceFilter
    ) {
      setUtmCampaignRows([]);
      setUtmCampaignError("");
      return () => {
        cancelled = true;
      };
    }

    setUtmCampaignLoading(true);
    setUtmCampaignError("");

    getDailyFunnel({
      brand_key: brandKey,
      start: utmDate,
      end: utmEndDate,
      utmDate,
      utmEndDate,
      compareUtmDate,
      compareUtmEndDate,
      utmSource: utmSourceFilter,
      includeDaily: false,
      includeUtm: true,
    })
      .then((result) => {
        if (cancelled) return;
        if (result?.error) {
          setUtmCampaignRows([]);
          setUtmCampaignError("Failed to load UTM campaign rows.");
          return;
        }
        setUtmCampaignRows(Array.isArray(result?.utmRows) ? result.utmRows : []);
      })
      .catch(() => {
        if (cancelled) return;
        setUtmCampaignRows([]);
        setUtmCampaignError("Failed to load UTM campaign rows.");
      })
      .finally(() => {
        if (!cancelled) setUtmCampaignLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    brandKey,
    canAccessUtmFunnelTable,
    canAccessUtmCampaignGrain,
    utmDate,
    utmEndDate,
    compareUtmDate,
    compareUtmEndDate,
    utmSourceFilter,
  ]);

  const [utmSourceSearch, setUtmSourceSearch] = useState("");
  const utmSourceSearchInputRef = useRef(null);

  const utmSourceOptions = useMemo(
    () =>
      Array.from(
        new Set(
          (Array.isArray(utmSourceRows) ? utmSourceRows : []).map(
            (row) => row?.utm_source || "direct",
          ),
        ),
      ).sort((left, right) => left.localeCompare(right)),
    [utmSourceRows],
  );

  const filteredUtmSourceOptions = useMemo(() => {
    if (!utmSourceSearch.trim()) return utmSourceOptions;
    const query = utmSourceSearch.trim().toLowerCase();
    return utmSourceOptions.filter((source) =>
      source.toLowerCase().includes(query),
    );
  }, [utmSourceOptions, utmSourceSearch]);

  // Rows of another range or grain are never shown while the right ones are loading.
  const monthReady = monthData.key === monthKey;
  const monthRows = monthReady ? monthData.rows : null;
  const weekSplit = useMemo(
    () => (usesMonths ? completeWeeks(monthStart, monthEnd, today) : completeWeeks(startDate, endDate, today)),
    [endDate, monthEnd, monthStart, startDate, today, usesMonths],
  );
  const canShowWeekly = weekSplit.weeks.length > 0;

  const sourceRows = useMemo(() => {
    if (isMonthly) return monthRows || [];
    if (!isWeekly) return rows;
    return sumRowsByWeek(usesMonths ? monthRows || [] : rows, usesMonths && !monthRows ? [] : weekSplit.weeks);
  }, [isMonthly, isWeekly, monthRows, rows, usesMonths, weekSplit]);

  const showPerformance = sourceRows.some((row) => row?.performance !== undefined);
  const columns = showPerformance
    ? [...DAILY_COLUMNS, { id: "performance", label: "Avg Performance", align: "right" }]
    : DAILY_COLUMNS;
  const handleViewChange = (next) => {
    if (next === "weekly" && !isWeekly) setWeeklyBasis(view);
    setView(next);
  };
  const periodName = isMonthly ? "Month" : isWeekly ? "Week" : "Date";
  const formatPeriod = (date) =>
    isMonthly ? monthLabel(date.slice(0, 7)) : isWeekly ? weekLabel(date) : formatPanelDate(date);

  const normalizedRows = useMemo(
    () =>
      [...sourceRows]
        .map((row) => ({
          date: row?.date || "",
          sales: toSafeNumber(row?.sales),
          sessions: toSafeNumber(row?.sessions),
          atc_sessions: toSafeNumber(row?.atc_sessions),
          ci_events: toSafeNumber(row?.ci_events),
          orders: toSafeNumber(row?.orders),
          discount_amount: toSafeNumber(row?.discount_amount),
          prepaid_orders: toSafeNumber(row?.prepaid_orders),
          cod_orders: toSafeNumber(row?.cod_orders),
          partially_paid_orders: toSafeNumber(row?.partially_paid_orders),
          days_with_data: toSafeNumber(row?.days_with_data),
          // absent = not permitted; null = no score for that period
          performance: row?.performance == null ? row?.performance : Number(row.performance),
        }))
        .sort((left, right) => right.date.localeCompare(left.date)),
    [sourceRows],
  );

  const tableRows = useMemo(
    () =>
      normalizedRows.map((row) => ({
        ...row,
        atcDisplay:
          displayMode === "percent"
            ? getDailyPercentDisplay(row, "atc_sessions", dailyPercentBasis)
            : formatCount(row.atc_sessions),
        ciDisplay:
          displayMode === "percent"
            ? getDailyPercentDisplay(row, "ci_events", dailyPercentBasis)
            : formatCount(row.ci_events),
        ordersDisplay:
          displayMode === "percent"
            ? getDailyPercentDisplay(row, "orders", dailyPercentBasis)
            : formatCount(row.orders),
        cvr: row.sessions > 0 ? (row.orders / row.sessions) * 100 : 0,
        cvrDisplay: formatPercent(row.orders, row.sessions),
        performanceDisplay: row.performance == null ? "—" : row.performance.toFixed(1),
        ppDisplay:
          displayMode === "percent"
            ? getDailyPercentDisplay(row, "prepaid_orders", dailyPercentBasis)
            : formatCount(row.prepaid_orders),
        codDisplay:
          displayMode === "percent"
            ? getDailyPercentDisplay(row, "cod_orders", dailyPercentBasis)
            : formatCount(row.cod_orders),
        ppcodDisplay:
          displayMode === "percent"
            ? getDailyPercentDisplay(row, "partially_paid_orders", dailyPercentBasis)
            : formatCount(row.partially_paid_orders),
        discountsDisplay:
          displayMode === "percent"
            ? getDailyPercentDisplay(row, "discount_amount", dailyPercentBasis)
            : currency.formatAmount(row.discount_amount, {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              }),
      })),
    [currency, dailyPercentBasis, displayMode, normalizedRows],
  );

  const sortedDailyRows = useMemo(
    () => sortRows(tableRows, dailySortBy, dailySortDir),
    [dailySortBy, dailySortDir, tableRows],
  );

  const normalizedUtmRows = useMemo(
    () =>
      [...utmRows].map((row) => ({
        utm_source: row?.utm_source || "direct",
        sales: toSafeNumber(row?.sales),
        sessions: toSafeNumber(row?.sessions),
        atc_sessions: toSafeNumber(row?.atc_sessions),
        orders: toSafeNumber(row?.orders),
        prepaid_orders: toSafeNumber(row?.prepaid_orders),
        cod_orders: toSafeNumber(row?.cod_orders),
        partially_paid_orders: toSafeNumber(row?.partially_paid_orders),
        previous: {
          sales: toSafeNumber(row?.previous?.sales),
          sessions: toSafeNumber(row?.previous?.sessions),
          atc_sessions: toSafeNumber(row?.previous?.atc_sessions),
          orders: toSafeNumber(row?.previous?.orders),
          prepaid_orders: toSafeNumber(row?.previous?.prepaid_orders),
          cod_orders: toSafeNumber(row?.previous?.cod_orders),
          partially_paid_orders: toSafeNumber(row?.previous?.partially_paid_orders),
        },
        previous_date: row?.previous_date || null,
      })),
    [utmRows],
  );

  const utmTableRows = useMemo(() => {
    const mappedRows = normalizedUtmRows.map((row) => ({
      ...row,
      atcDisplay:
        displayMode === "percent"
          ? formatPercent(row.atc_sessions, row.sessions)
          : formatCount(row.atc_sessions),
      ordersDisplay:
        displayMode === "percent"
          ? formatPercent(row.orders, row.atc_sessions)
          : formatCount(row.orders),
      cvr: row.sessions > 0 ? (row.orders / row.sessions) * 100 : 0,
      cvrDisplay: formatPercent(row.orders, row.sessions),
      ppDisplay:
        displayMode === "percent"
          ? formatPercent(row.prepaid_orders, row.orders)
          : formatCount(row.prepaid_orders),
      codDisplay:
        displayMode === "percent"
          ? formatPercent(row.cod_orders, row.orders)
          : formatCount(row.cod_orders),
      ppcodDisplay:
        displayMode === "percent"
          ? formatPercent(row.partially_paid_orders, row.orders)
          : formatCount(row.partially_paid_orders),
    }));

    return sortRows(mappedRows, utmSortBy, utmSortDir);
  }, [displayMode, normalizedUtmRows, utmSortBy, utmSortDir]);

  const utmFilterValidation = useMemo(() => {
    if (!utmFilterField || utmFilterValue === "") {
      return { valid: true, message: "" };
    }

    if (utmFilterOperator === "gte" || utmFilterOperator === "lte") {
      return { valid: true, message: "" };
    }

    return validateFilter(
      {
        field: utmFilterField,
        operator: utmFilterOperator,
        value: Number(utmFilterValue),
      },
      utmFilters
        .filter((item) => item.operator === "gt" || item.operator === "lt")
        .map((item) => ({
          field: item.field,
          operator: item.operator,
          value: Number(item.value),
        })),
    );
  }, [utmFilterField, utmFilterOperator, utmFilterValue, utmFilters]);

  const filteredUtmRows = useMemo(
    () => applyNumericFilters(utmTableRows, utmFilters),
    [utmFilters, utmTableRows],
  );

  // Rows plotted in the trend graph under the table: the first listed one until others are ticked.
  const [trendPicked, setTrendPicked] = useState(null);
  useEffect(() => {
    setTrendPicked(null);
  }, [brandKey, utmSourceFilter]);
  const trendSelection = useMemo(
    () =>
      effectiveSelection(
        trendPicked,
        utmTableRows.map((row) => row.utm_source),
        filteredUtmRows[0]?.utm_source,
      ),
    [filteredUtmRows, trendPicked, utmTableRows],
  );

  const pagedDailyRows = useMemo(() => {
    const start = dailyPage * dailyRowsPerPage;
    return sortedDailyRows.slice(start, start + dailyRowsPerPage);
  }, [dailyPage, dailyRowsPerPage, sortedDailyRows]);

  const pagedUtmRows = useMemo(() => {
    const start = utmPage * utmRowsPerPage;
    return filteredUtmRows.slice(start, start + utmRowsPerPage);
  }, [filteredUtmRows, utmPage, utmRowsPerPage]);

  useEffect(() => {
    setDailyPage(0);
  }, [startDate, endDate, dailyRowsPerPage, view, monthStart, monthEnd]);

  useEffect(() => {
    setUtmPage(0);
  }, [utmDate, utmEndDate, utmRowsPerPage, utmSortBy, utmSortDir, utmFilters]);

  useEffect(() => {
    setDailyPage((current) =>
      Math.min(current, Math.max(Math.ceil(tableRows.length / dailyRowsPerPage) - 1, 0)),
    );
  }, [dailyRowsPerPage, tableRows.length]);

  useEffect(() => {
    setUtmPage((current) =>
      Math.min(
        current,
        Math.max(Math.ceil(filteredUtmRows.length / utmRowsPerPage) - 1, 0),
      ),
    );
  }, [filteredUtmRows.length, utmRowsPerPage]);

  const handleModeChange = (_event, nextMode) => {
    if (nextMode) setDisplayMode(nextMode);
  };

  const handleDailyPercentBasisChange = (_event, nextBasis) => {
    if (nextBasis) setDailyPercentBasis(nextBasis);
  };

  const handleDailySort = useCallback((columnId) => {
    setDailySortBy((currentSortBy) => {
      if (currentSortBy === columnId) {
        setDailySortDir((currentSortDir) =>
          currentSortDir === "asc" ? "desc" : "asc",
        );
        return currentSortBy;
      }
      setDailySortDir(columnId === "date" ? "desc" : "desc");
      return columnId;
    });
  }, []);

  const handleUtmSort = useCallback((columnId) => {
    setUtmSortBy((currentSortBy) => {
      if (currentSortBy === columnId) {
        setUtmSortDir((currentSortDir) =>
          currentSortDir === "asc" ? "desc" : "asc",
        );
        return currentSortBy;
      }
      setUtmSortDir("desc");
      return columnId;
    });
  }, []);

  const handleAddUtmFilter = useCallback(() => {
    const normalizedValue = Number(utmFilterValue);
    if (!utmFilterField || !Number.isFinite(normalizedValue)) return;
    if (!utmFilterValidation.valid) return;

    setUtmFilters((current) => [
      ...current,
      {
        field: utmFilterField,
        operator: utmFilterOperator,
        value: normalizedValue,
      },
    ]);
    setUtmFilterValue("");
    setShowUtmFilterForm(false);
  }, [
    utmFilterField,
    utmFilterOperator,
    utmFilterValidation.valid,
    utmFilterValue,
  ]);

  const handleRemoveUtmFilter = useCallback((index) => {
    setUtmFilters((current) =>
      current.filter((_, currentIndex) => currentIndex !== index),
    );
  }, []);

  const getUtmMetricDisplayValue = useCallback(
    (row, columnId, mode) => {
      if (mode === "percent") {
        switch (columnId) {
          case "atc_sessions":
            return formatPercent(row.atc_sessions, row.sessions);
          case "orders":
            return formatPercent(row.orders, row.atc_sessions);
          case "prepaid_orders":
            return formatPercent(row.prepaid_orders, row.orders);
          case "cod_orders":
            return formatPercent(row.cod_orders, row.orders);
          case "partially_paid_orders":
            return formatPercent(row.partially_paid_orders, row.orders);
          case "cvr":
            return formatPercent(row.orders, row.sessions);
          default:
            return formatCount(row[columnId]);
        }
      }

      switch (columnId) {
        case "atc_sessions":
          return formatCount(row.atc_sessions);
        case "orders":
          return formatCount(row.orders);
        case "prepaid_orders":
          return formatCount(row.prepaid_orders);
        case "cod_orders":
          return formatCount(row.cod_orders);
        case "partially_paid_orders":
          return formatCount(row.partially_paid_orders);
        case "cvr":
          return formatPercent(row.orders, row.sessions);
        default:
          return formatCount(row[columnId]);
      }
    },
    [currency],
  );

  const getUtmDeltaMetricValue = useCallback((row, columnId, mode) => {
    const current = row || {};
    const previous = row?.previous || {};

    if (columnId === "cvr") {
      return {
        current: current.sessions > 0 ? (current.orders / current.sessions) * 100 : 0,
        previous: previous.sessions > 0 ? (previous.orders / previous.sessions) * 100 : 0,
      };
    }

    if (mode === "percent") {
      switch (columnId) {
        case "atc_sessions":
          return {
            current: current.sessions > 0 ? (current.atc_sessions / current.sessions) * 100 : 0,
            previous: previous.sessions > 0 ? (previous.atc_sessions / previous.sessions) * 100 : 0,
          };
        case "orders":
          return {
            current: current.atc_sessions > 0 ? (current.orders / current.atc_sessions) * 100 : 0,
            previous: previous.atc_sessions > 0 ? (previous.orders / previous.atc_sessions) * 100 : 0,
          };
        case "prepaid_orders":
          return {
            current: current.orders > 0 ? (current.prepaid_orders / current.orders) * 100 : 0,
            previous: previous.orders > 0 ? (previous.prepaid_orders / previous.orders) * 100 : 0,
          };
        case "cod_orders":
          return {
            current: current.orders > 0 ? (current.cod_orders / current.orders) * 100 : 0,
            previous: previous.orders > 0 ? (previous.cod_orders / previous.orders) * 100 : 0,
          };
        case "partially_paid_orders":
          return {
            current: current.orders > 0 ? (current.partially_paid_orders / current.orders) * 100 : 0,
            previous: previous.orders > 0 ? (previous.partially_paid_orders / previous.orders) * 100 : 0,
          };
        default:
          return {
            current: Number(current[columnId] || 0),
            previous: Number(previous[columnId] || 0),
          };
      }
    }

    return {
      current: Number(current[columnId] || 0),
      previous: Number(previous[columnId] || 0),
    };
  }, []);

  const handleExportCsv = useCallback(() => {
    if (!sortedDailyRows.length) return;

    const headers = [
      periodName,
      "Sessions",
      "ATC Sessions",
      "CI Events",
      "Orders",
      "Discounts",
      "PP Orders",
      "COD Orders",
      "PPCOD Orders",
      "Conversion Rate",
      ...(showPerformance ? ["Avg Performance"] : []),
    ];

    const lines = [
      headers.join(","),
      ...sortedDailyRows.map((row) =>
        [
          formatPeriod(row.date),
          formatCount(row.sessions),
          row.atcDisplay,
          row.ciDisplay,
          row.ordersDisplay,
          row.discountsDisplay,
          row.ppDisplay,
          row.codDisplay,
          row.ppcodDisplay,
          row.cvrDisplay,
          ...(showPerformance ? [row.performanceDisplay] : []),
        ]
          .map(escapeCsvValue)
          .join(","),
      ),
    ];

    const blob = new Blob([lines.join("\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const suffix = usesMonths
      ? `${monthStart}_to_${monthEnd}`
      : startDate && endDate
        ? `${startDate}_to_${endDate}`
        : dayjs().format("YYYY-MM-DD");
    link.href = url;
    link.download = `${view}-funnel-${(brandKey || "brand").toLowerCase()}-${suffix}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brandKey, endDate, view, usesMonths, monthEnd, monthStart, sortedDailyRows, startDate]);

  const handleExportUtmCsv = useCallback(() => {
    if (!filteredUtmRows.length) return;

    const headers = [
      "Date",
      utmSourceFilter ? "UTM Campaign" : "UTM Source",
      "Sessions",
      "ATC Sessions",
      "Orders",
      "PP Orders",
      "COD Orders",
      "PPCOD Orders",
      "Conversion Rate",
    ];

    const formattedDate = dayjs(utmDate).isValid()
      ? utmEndDate && utmEndDate !== utmDate
        ? `${dayjs(utmDate).format("DD-MM-YYYY")} to ${dayjs(utmEndDate).format("DD-MM-YYYY")}`
        : dayjs(utmDate).format("DD-MM-YYYY")
      : "";

    const lines = [
      headers.join(","),
      ...filteredUtmRows.map((row) =>
        [
          formattedDate,
          row.utm_source,
          formatCount(row.sessions),
          row.atcDisplay,
          row.ordersDisplay,
          row.ppDisplay,
          row.codDisplay,
          row.ppcodDisplay,
          row.cvrDisplay,
        ]
          .map(escapeCsvValue)
          .join(","),
      ),
    ];

    const blob = new Blob([lines.join("\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const sourceSuffix = utmSourceFilter
      ? `-${utmSourceFilter.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`
      : "";
    link.href = url;
    link.download = `utm-source-funnel-${(brandKey || "brand").toLowerCase()}${sourceSuffix}-${utmDate || dayjs().format("YYYY-MM-DD")}${utmEndDate && utmEndDate !== utmDate ? `_to_${utmEndDate}` : ""}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, [brandKey, filteredUtmRows, utmDate, utmEndDate, utmSourceFilter]);

  const hasRows = sortedDailyRows.length > 0;
  const tableLoading = monthKey ? !monthReady : loading;
  const tableError = monthKey ? (monthReady ? monthData.error : "") : error;
  const viewName = view === "daily" ? "Daily" : view === "weekly" ? "Weekly" : "Monthly";
  const hasUtmRows = filteredUtmRows.length > 0;

  return (
    <Stack spacing={{ xs: 2, md: 3 }}>
      <PageHeader
        title="Conversion Funnel"
        description={`${viewName} funnel and payment split for the selected brand`}
        meta={[
          usesMonths
            ? `${monthLabel(monthRange.from)} – ${monthLabel(monthRange.to)}`
            : startDate && endDate
              ? `${dayjs(startDate).format("MMM D")} – ${dayjs(endDate).format("MMM D, YYYY")}`
              : null,
        ]}
        actions={
          <Button
            size="small"
            variant="outlined"
            startIcon={<DownloadIcon />}
            onClick={handleExportCsv}
            disabled={!hasRows}
          >
            Export CSV
          </Button>
        }
      />
      <FilterBar ariaLabel="Conversion funnel filters">
        {usesMonths ? (
          <FunnelMonthRangePicker range={monthRange} today={today} onChange={setMonthRange} />
        ) : (
          <FunnelDateRangePicker
            startDate={startDate}
            endDate={endDate}
            onApply={(nextStart, nextEnd) => {
              setStartDate(nextStart.format("YYYY-MM-DD"));
              setEndDate(nextEnd.format("YYYY-MM-DD"));
            }}
          />
        )}
        <FilterBarSeparator />
        <Segmented
          ariaLabel="Count or percentage"
          value={displayMode}
          onChange={(next) => handleModeChange(null, next)}
          options={[
            { value: "count", label: "Count" },
            { value: "percent", label: "%" },
          ]}
        />
        {canAccessPercentBasisToggle ? (
          <Segmented
            ariaLabel="Percentage basis"
            value={dailyPercentBasis}
            onChange={(next) => handleDailyPercentBasisChange(null, next)}
            disabled={displayMode !== "percent"}
            options={[
              { value: "step", label: "Prev step" },
              { value: "sessions", label: "Sessions" },
            ]}
          />
        ) : null}
        <Box sx={{ ml: "auto" }}>
          <Segmented
            ariaLabel="Daily, weekly or monthly"
            value={view}
            onChange={handleViewChange}
            options={[
              { value: "daily", label: "Daily" },
              {
                value: "weekly",
                label: "Weekly",
                disabled: !isWeekly && !canShowWeekly,
                title: canShowWeekly ? undefined : "The selected range has no complete week (Monday to Sunday)",
              },
              { value: "monthly", label: "Monthly" },
            ]}
          />
        </Box>
      </FilterBar>

      <Card variant="outlined">
        <CardContent sx={{ p: 0 }}>
          <div className="dz-ph">
            <div style={{ minWidth: 0 }}>
              <h2 className="dz-pt">
                {viewName} funnel
                {isWeekly && weekSplit.excluded.length ? (
                  <Tooltip
                    enterTouchDelay={0}
                    leaveTouchDelay={6000}
                    title={
                      <Box>
                        Only complete weeks (Monday to Sunday) are shown. Left out:
                        {weekSplit.excluded.map((part) => (
                          <Box key={part.start}>
                            {spanLabel(part.start, part.end)} ({part.running ? "week still in progress" : "not a full week"})
                          </Box>
                        ))}
                      </Box>
                    }
                  >
                    <IconButton size="small" aria-label="Days left out of the weekly view" sx={{ ml: 0.5, p: 0.25, verticalAlign: "middle" }}>
                      <InfoOutlinedIcon sx={{ fontSize: "1rem" }} />
                    </IconButton>
                  </Tooltip>
                ) : null}
              </h2>
              <p className="dz-ps">Conversion rate by {isMonthly ? "month" : isWeekly ? "week" : "day"}</p>
            </div>
          </div>
          {tableError ? (
            <Box sx={{ p: 2 }}>
              <Alert severity="error">{tableError}</Alert>
            </Box>
          ) : null}

          {tableLoading ? (
            <Box
              sx={{
                minHeight: 260,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <CircularProgress size={28} />
            </Box>
          ) : hasRows ? (
            <>
              <TableContainer>
                <Table
                  size="small"
                  sx={{
                    "& th, & td": {
                      px: 1.25,
                      py: 1,
                    },
                    "& th": {
                      fontSize: "0.75rem",
                    },
                    "& td": {
                      fontSize: "0.8125rem",
                    },
                  }}
                >
                <TableHead>
                  <TableRow>
                    {columns.map((column) => (
                      <TableCell
                        key={column.id}
                        align={column.align}
                        sx={{ whiteSpace: "nowrap" }}
                      >
                        <TableSortLabel
                          active={dailySortBy === column.id}
                          direction={dailySortBy === column.id ? dailySortDir : "asc"}
                          onClick={() => handleDailySort(column.id)}
                        >
                          {column.id === "date" ? periodName : column.label}
                        </TableSortLabel>
                      </TableCell>
                    ))}
                  </TableRow>
                </TableHead>
                  <TableBody>
                    {pagedDailyRows.map((row) => (
                      <TableRow key={row.date} hover>
                        <TableCell
                          sx={{
                            fontWeight: 700,
                            color: "primary.main",
                            whiteSpace: "nowrap",
                          }}
                        >
                          <Box
                            sx={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 1,
                            }}
                          >
                            <span>{formatPeriod(row.date)}</span>
                            {!isWeekly && dayjs(row.date).isSame(dayjs(), isMonthly ? "month" : "day") ? (
                              <FunnelRowTag live />
                            ) : isMonthly && isPartialMonth(row.date, row.days_with_data, today) ? (
                              <FunnelRowTag />
                            ) : isWeekly && row.days_with_data < 7 ? (
                              <FunnelRowTag period="week" />
                            ) : null}
                          </Box>
                        </TableCell>
                        <TableCell align="right">
                          {formatCount(row.sessions)}
                        </TableCell>
                        <TableCell align="right">{row.atcDisplay}</TableCell>
                        <TableCell align="right">{row.ciDisplay}</TableCell>
                        <TableCell align="right">{row.ordersDisplay}</TableCell>
                        <TableCell align="right">
                          {row.discountsDisplay}
                        </TableCell>
                        <TableCell align="right">{row.ppDisplay}</TableCell>
                        <TableCell align="right">{row.codDisplay}</TableCell>
                        <TableCell align="right">{row.ppcodDisplay}</TableCell>
                        <TableCell align="right">{row.cvrDisplay}</TableCell>
                        {showPerformance ? <TableCell align="right">{row.performanceDisplay}</TableCell> : null}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
              <TablePagination
                component="div"
                count={sortedDailyRows.length}
                page={dailyPage}
                onPageChange={(_event, nextPage) => setDailyPage(nextPage)}
                rowsPerPage={dailyRowsPerPage}
                onRowsPerPageChange={(event) => {
                  setDailyRowsPerPage(Number(event.target.value));
                  setDailyPage(0);
                }}
                rowsPerPageOptions={[5, 10, 25, 50]}
              />
            </>
          ) : (
            <Box
              sx={{
                minHeight: 220,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                p: 3,
              }}
            >
              <Stack spacing={1} alignItems="center">
                <Typography variant="body1" sx={{ fontWeight: 600 }}>
                  {isWeekly && !canShowWeekly ? "No complete week in this range" : `No ${viewName.toLowerCase()} funnel data found`}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  Adjust the {usesMonths ? "month" : "local date"} range to load available rows.
                </Typography>
              </Stack>
            </Box>
          )}
        </CardContent>
      </Card>
      
      {canAccessUtmFunnelTable ? (
        <>
      <Card variant="outlined">
        <CardContent>
          <Stack
            direction={{ xs: "column", md: "row" }}
            spacing={2}
            alignItems={{ xs: "stretch", md: "center" }}
            justifyContent="space-between"
          >
            <Stack spacing={0.5}>
              <Typography variant="h6" sx={{ fontWeight: 600 }}>
                UTM source funnel
              </Typography>
              <Typography variant="body2" color="text.secondary">
                UTM source breakdown for the selected brand, for a day or up to 7 days.
              </Typography>
            </Stack>
            <Stack
              direction={{ xs: "column", sm: "row" }}
              spacing={1.5}
              alignItems={{ xs: "stretch", sm: "center" }}
              sx={{ width: { xs: "100%", sm: "auto" } }}
            >
              {canAccessUtmCampaignGrain ? (
                <FormControl
                  size="small"
                  sx={{ minWidth: { xs: "100%", sm: 180 } }}
                >
                  <InputLabel>UTM Source</InputLabel>
                  <Select
                    label="UTM Source"
                    value={utmSourceFilter}
                    onChange={(event) => {
                      setUtmSourceFilter(event.target.value);
                      setUtmPage(0);
                    }}
                    onClose={() => setUtmSourceSearch("")}
                    MenuProps={{
                      autoFocus: false,
                      PaperProps: {
                        sx: {
                          width: 220,
                          maxWidth: 220,
                          maxHeight: 400,
                        },
                      },
                      onAnimationEnd: () => utmSourceSearchInputRef.current?.focus(),
                    }}
                    sx={{
                      "& .MuiSelect-select": {
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      },
                    }}
                  >
                    <ListSubheader
                      sx={{
                        bgcolor: "background.paper",
                        zIndex: 2,
                        pt: 0,
                        pb: 0.5,
                        lineHeight: "initial",
                      }}
                    >
                      <TextField
                        size="small"
                        autoFocus
                        placeholder="Search sources…"
                        fullWidth
                        sx={{ mt: 1 }}
                        inputRef={utmSourceSearchInputRef}
                        value={utmSourceSearch}
                        onChange={(event) => setUtmSourceSearch(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key !== "Escape") {
                            event.stopPropagation();
                          }
                        }}
                        InputProps={{
                          startAdornment: (
                            <InputAdornment position="start">
                              <SearchIcon fontSize="small" color="action" />
                            </InputAdornment>
                          ),
                        }}
                      />
                    </ListSubheader>
                    <MenuItem value="">All Sources</MenuItem>
                    {filteredUtmSourceOptions.length === 0 ? (
                      <Box sx={{ px: 2, py: 1.5 }}>
                        <Typography variant="body2" color="text.secondary">
                          No sources found
                        </Typography>
                      </Box>
                    ) : (
                      filteredUtmSourceOptions.map((source) => (
                        <MenuItem
                          key={source}
                          value={source}
                          sx={{
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                        >
                          {source}
                        </MenuItem>
                      ))
                    )}
                  </Select>
                </FormControl>
              ) : null}
              <Stack
                direction="row"
                spacing={1}
                alignItems="center"
                flexWrap="wrap"
                useFlexGap
              >
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ whiteSpace: "nowrap" }}
                >
                  Date
                </Typography>
                <FunnelRangeOrDatePicker
                  compact
                  maxDays={UTM_FUNNEL_MAX_DAYS}
                  startDate={utmDate}
                  endDate={utmEndDate}
                  onApply={(nextStart, nextEnd) => {
                    setUtmDate(nextStart);
                    setUtmEndDate(nextEnd);
                    // compare against the period of the same length right before
                    const length = dayjs(nextEnd).diff(dayjs(nextStart), "day") + 1;
                    const previousEnd = dayjs(nextStart).subtract(1, "day");
                    setCompareUtmDate(
                      previousEnd.subtract(length - 1, "day").format("YYYY-MM-DD"),
                    );
                    setCompareUtmEndDate(previousEnd.format("YYYY-MM-DD"));
                  }}
                />
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ whiteSpace: "nowrap" }}
                >
                  vs
                </Typography>
                <FunnelRangeOrDatePicker
                  compact
                  maxDays={UTM_FUNNEL_MAX_DAYS}
                  startDate={compareUtmDate}
                  endDate={compareUtmEndDate}
                  onApply={(nextStart, nextEnd) => {
                    setCompareUtmDate(nextStart);
                    setCompareUtmEndDate(nextEnd);
                  }}
                />
                <Tooltip title="Export CSV">
                  <span>
                    <IconButton
                      size="small"
                      onClick={handleExportUtmCsv}
                      disabled={!hasUtmRows}
                      sx={{
                        border: "1px solid",
                        borderColor: "divider",
                      }}
                    >
                      <DownloadIcon fontSize="small" />
                    </IconButton>
                  </span>
                </Tooltip>
              </Stack>
            </Stack>
          </Stack>
          <Accordion
            expanded={utmFilterExpanded}
            onChange={(_event, expanded) => setUtmFilterExpanded(expanded)}
            disableGutters
            elevation={0}
            sx={{
              mt: 2,
              bgcolor: "transparent",
              "&:before": { display: "none" },
              borderTop: "1px solid",
              borderColor: "divider",
            }}
          >
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
              <Typography
                variant="subtitle2"
                color="text.primary"
                sx={{
                  textTransform: "uppercase",
                  fontSize: "0.75rem",
                  fontWeight: 700,
                  letterSpacing: 0.5,
                }}
              >
                Filters
              </Typography>
            </AccordionSummary>
            <AccordionDetails sx={{ p: 1 }}>

              <Collapse in={showUtmFilterForm} unmountOnExit>
                <Card
                  variant="outlined"
                  sx={{
                    p: 2,
                    mb: 2,
                    borderRadius: 2,
                    bgcolor: "action.hover",
                    border: "1px dashed",
                    borderColor: "divider",
                  }}
                >
                  <Stack spacing={2}>
                    <FormControl size="small" fullWidth>
                      <InputLabel>Field</InputLabel>
                      <Select
                        value={utmFilterField}
                        label="Field"
                        onChange={(event) => setUtmFilterField(event.target.value)}
                      >
                        {UTM_FILTER_FIELDS.map((column) => (
                          <MenuItem key={column.id} value={column.id}>
                            {column.label}
                          </MenuItem>
                        ))}
                      </Select>
                    </FormControl>
                    <Stack direction="row" spacing={1}>
                      <FormControl size="small" sx={{ width: "40%" }}>
                        <Select
                          value={utmFilterOperator}
                          onChange={(event) =>
                            setUtmFilterOperator(event.target.value)
                          }
                        >
                          {UTM_FILTER_OPERATORS.map((operator) => (
                            <MenuItem key={operator.id} value={operator.id}>
                              {operator.label}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      <TextField
                        size="small"
                        type="number"
                        placeholder="Val"
                        value={utmFilterValue}
                        onChange={(event) => setUtmFilterValue(event.target.value)}
                        sx={{ flex: 1 }}
                      />
                    </Stack>
                    {!utmFilterValidation.valid ? (
                      <Alert
                        severity="warning"
                        sx={{
                          py: 0,
                          px: 1,
                          "& .MuiAlert-message": { fontSize: "0.75rem" },
                          alignItems: "center",
                        }}
                      >
                        {utmFilterValidation.message}
                      </Alert>
                    ) : null}
                    <Button
                      variant="contained"
                      size="small"
                      disabled={
                        !utmFilterField ||
                        utmFilterValue === "" ||
                        !utmFilterValidation.valid
                      }
                      onClick={handleAddUtmFilter}
                      sx={{
                        alignSelf: "flex-end",
                        textTransform: "none",
                        borderRadius: 2,
                        boxShadow: "none",
                      }}
                    >
                      Apply Filter
                    </Button>
                  </Stack>
                </Card>
              </Collapse>

              {utmFilters.length === 0 || showUtmFilterForm ? (
                <FilterAddBox
                  hasFilters={utmFilters.length > 0}
                  formOpen={showUtmFilterForm}
                  onToggle={() => setShowUtmFilterForm((current) => !current)}
                />
              ) : null}

              {utmFilters.length > 0 ? (
                <Stack spacing={1}>
                  {utmFilters.map((filter, index) => {
                    const column = UTM_FILTER_FIELDS.find(
                      (item) => item.id === filter.field,
                    );
                    const operator = UTM_FILTER_OPERATORS.find(
                      (item) => item.id === filter.operator,
                    );

                    return (
                      <Card
                        key={`${filter.field}-${filter.operator}-${filter.value}-${index}`}
                        variant="outlined"
                        sx={{
                          p: 1,
                          pl: 2,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          borderRadius: 2,
                          bgcolor: "action.hover",
                          border: "1px solid",
                          borderColor: "divider",
                        }}
                      >
                        <Box>
                          <Typography
                            variant="caption"
                            display="block"
                            color="text.secondary"
                            fontSize="0.65rem"
                            fontWeight={600}
                            sx={{ textTransform: "uppercase" }}
                          >
                            {column?.label || filter.field}
                          </Typography>
                          <Typography
                            variant="body2"
                            fontWeight={500}
                            fontSize="0.75rem"
                          >
                            {operator?.label || filter.operator} <b>{filter.value}</b>
                          </Typography>
                        </Box>
                        <IconButton
                          size="small"
                          onClick={() => handleRemoveUtmFilter(index)}
                          sx={{
                            color: "text.secondary",
                            "&:hover": { color: "error.main" },
                          }}
                        >
                          <DeleteIcon fontSize="small" />
                        </IconButton>
                      </Card>
                    );
                  })}
                  <Button
                    variant="text"
                    color="error"
                    onClick={() => setUtmFilters([])}
                    startIcon={<DeleteIcon />}
                    sx={{ alignSelf: "flex-start", textTransform: "none" }}
                  >
                    Clear All Filters
                  </Button>
                </Stack>
              ) : null}
              {utmFilters.length > 0 && !showUtmFilterForm ? (
                <FilterAddBox hasFilters formOpen={false} onToggle={() => setShowUtmFilterForm(true)} />
              ) : null}
            </AccordionDetails>
          </Accordion>
        </CardContent>
      </Card>

      <Card variant="outlined">
        <CardContent sx={{ p: 0 }}>
          {utmError ? (
            <Box sx={{ p: 2 }}>
              <Alert severity="error">{utmError}</Alert>
            </Box>
          ) : null}

          {utmLoading ? (
            <Box
              sx={{
                minHeight: 260,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <CircularProgress size={28} />
            </Box>
          ) : hasUtmRows ? (
            <>
              <TableContainer>
                <Table
                  size="small"
                  sx={{
                    "& th, & td": {
                      px: 1.25,
                      py: 1,
                    },
                    "& th": {
                      fontSize: "0.75rem",
                    },
                    "& td": {
                      fontSize: "0.8125rem",
                    },
                  }}
                >
                  <TableHead>
                    <TableRow>
                      {UTM_COLUMNS.map((column) => (
                        <TableCell
                          key={column.id}
                          align={column.align}
                          sx={{
                            whiteSpace: "nowrap",
                            ...(column.id === "utm_source" ? { maxWidth: 220 } : {}),
                          }}
                        >
                          <TableSortLabel
                            active={utmSortBy === column.id}
                            direction={utmSortBy === column.id ? utmSortDir : "asc"}
                            onClick={() => handleUtmSort(column.id)}
                          >
                            {column.id === "utm_source"
                              ? (utmSourceFilter ? "UTM Campaign" : "UTM Source")
                              : column.label}
                          </TableSortLabel>
                        </TableCell>
                      ))}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {pagedUtmRows.map((row) => (
                      <TableRow key={`${utmSourceFilter}-${row.utm_source}-${utmDate}-${utmEndDate}`} hover>
                        <TableCell
                          sx={{
                            fontWeight: 700,
                            color: "primary.main",
                            maxWidth: 220,
                          }}
                        >
                          <Box sx={{ width: "100%", display: "flex", alignItems: "center", gap: 0.5, minWidth: 0 }}>
                            {(() => {
                              const picked = trendSelection.find((item) => item.name === row.utm_source);
                              return (
                                <Checkbox
                                  size="small"
                                  checked={Boolean(picked)}
                                  disabled={!picked && trendSelection.length >= MAX_SERIES}
                                  onChange={() => setTrendPicked(toggleSelection(trendSelection, row.utm_source))}
                                  inputProps={{ "aria-label": `Show ${row.utm_source} in the trend` }}
                                  sx={{
                                    p: 0.25,
                                    ...(picked ? { "&.Mui-checked": { color: slotColor(seriesTokens, picked.slot) } } : {}),
                                  }}
                                />
                              );
                            })()}
                            <Tooltip title={row.utm_source} arrow>
                              <span
                                style={{
                                  whiteSpace: "nowrap",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  display: "block",
                                  minWidth: 0,
                                  flex: 1,
                                }}
                              >
                                {row.utm_source}
                              </span>
                            </Tooltip>
                          </Box>
                        </TableCell>
                        {UTM_COLUMNS.filter((column) => column.id !== "utm_source").map((column) => {
                          const metric = getUtmDeltaMetricValue(row, column.id, displayMode);
                          const previousRow = { ...row.previous };
                          const previousDisplay = getUtmMetricDisplayValue(
                            { ...row, ...previousRow, previous: {} },
                            column.id,
                            displayMode,
                          );

                          return (
                            <TableCell key={column.id} align="right">
                              <Box
                                sx={{
                                  display: "flex",
                                  flexDirection: "column",
                                  alignItems: "flex-end",
                                  width: "100%",
                                }}
                              >
                                <Box
                                  sx={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "flex-end",
                                    gap: 0.75,
                                    width: "100%",
                                  }}
                                >
                                  <DeltaBadge current={metric.current} previous={metric.previous} />
                                  <span>{getUtmMetricDisplayValue(row, column.id, displayMode)}</span>
                                </Box>
                                <Typography
                                  variant="caption"
                                  color="text.secondary"
                                  sx={{ fontSize: "0.7rem", lineHeight: 1.2 }}
                                >
                                  {previousDisplay}
                                </Typography>
                              </Box>
                            </TableCell>
                          );
                        })}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
              <TablePagination
                component="div"
                count={filteredUtmRows.length}
                page={utmPage}
                onPageChange={(_event, nextPage) => setUtmPage(nextPage)}
                rowsPerPage={utmRowsPerPage}
                onRowsPerPageChange={(event) => {
                  setUtmRowsPerPage(Number(event.target.value));
                  setUtmPage(0);
                }}
                rowsPerPageOptions={[5, 10, 25, 50]}
              />
            </>
          ) : (
            <Box
              sx={{
                minHeight: 220,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                p: 3,
              }}
            >
              <Stack spacing={1} alignItems="center">
                <Typography variant="body1" sx={{ fontWeight: 600 }}>
                  No UTM source funnel data found
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  Select a different date to load available UTM rows.
                </Typography>
              </Stack>
            </Box>
          )}
        </CardContent>
      </Card>
      {/* stays mounted while the table reloads, so the chosen metric and view are kept */}
      {utmLoading || trendSelection.length > 0 ? (
        <UtmSourceTrend
          brandKey={brandKey}
          selection={utmLoading ? [] : trendSelection}
          campaignOf={utmSourceFilter || ""}
          start={utmDate}
          end={utmEndDate || utmDate}
          compareStart={compareUtmDate}
          compareEnd={compareUtmEndDate || compareUtmDate}
        />
      ) : null}
        </>
      ) : null}
    </Stack>
  );
}
