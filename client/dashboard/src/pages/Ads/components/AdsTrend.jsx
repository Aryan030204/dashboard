import { useMemo, useState } from "react";
import { Skeleton } from "@mui/material";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Segmented } from "../../../components/datum/index.js";
import { Card } from "./AdsBits.jsx";
import { useDzColors } from "../useDzColors.js";
import { bucketTrend, ratio, shortDate, weekdayDate } from "../adsModel.js";

function periodLabel(row) {
  return row.endDate && row.endDate !== row.date
    ? `${shortDate(row.date)} – ${shortDate(row.endDate)}`
    : weekdayDate(row.date);
}

function TrendTooltip({ active, payload, money, reference, salesLabel }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  const below = reference && row.roas !== null && row.roas < reference.value;
  return (
    <div className="ads-tip">
      <span className="ads-tip-d">{periodLabel(row)}</span>
      <span className="ads-tip-r">
        <span className="ads-k-line" />
        <span>{salesLabel}</span>
        <b>{money(row.sales)}</b>
      </span>
      <span className="ads-tip-r">
        <span className="ads-k-bar" />
        <span>Ad spend</span>
        <b>{money(row.spend)}</b>
      </span>
      <span className="ads-tip-r">
        <span />
        <span>ROAS</span>
        <b className={below ? "bad" : ""}>{row.roas === null ? "–" : `${row.roas.toFixed(2)}×`}</b>
      </span>
      <span className="ads-tip-r">
        <span />
        <span>Orders</span>
        <b>{Math.round(row.orders || 0).toLocaleString("en-IN")}</b>
      </span>
    </div>
  );
}

export default function AdsTrend({ trend, loading, source, reference, rangeText, money }) {
  const colors = useDzColors();
  const [view, setView] = useState("chart");
  const salesKey = source === "platform" ? "platformValue" : "utmSales";
  const salesLabel = source === "platform" ? "Sales claimed" : "Sales from ads";
  const data = useMemo(
    () =>
      bucketTrend(trend).map((row) => ({
        ...row,
        sales: row[salesKey],
        roas: ratio(row[salesKey], row.spend),
      })),
    [trend, salesKey],
  );
  const roasMax = useMemo(() => {
    const values = data.map((row) => row.roas).filter((v) => v !== null);
    return Math.max(reference?.value || 0, ...values, 1) * 1.15;
  }, [data, reference]);
  const tickFormatter = (date) => shortDate(date);
  const axisMoney = (value) => (value === 0 ? "0" : money(value));
  const bucketed = data.length && data[0].endDate !== data[0].date;

  return (
    <Card aria-labelledby="ads-trend-title">
      <div className="ads-card-head">
        <div>
          <h2 className="ads-h2" id="ads-trend-title">
            Sales and ad spend
          </h2>
          <p className="ads-sub">
            {bucketed ? "Grouped by period" : "Daily"}, {rangeText}.
            {reference
              ? ` The strip below shows ROAS against your ${reference.kind === "break_even" ? "break-even" : "average"} of ${reference.value.toFixed(2)}×.`
              : ""}
          </p>
        </div>
        <div className="ads-chart-tools">
          <span className="ads-legend">
            <span className="ads-k-line" />
            {salesLabel}
          </span>
          <span className="ads-legend">
            <span className="ads-k-bar" />
            Ad spend
          </span>
          <Segmented
            ariaLabel="Chart or table"
            value={view}
            onChange={setView}
            options={[
              { value: "chart", label: "Chart" },
              { value: "table", label: "Table" },
            ]}
          />
        </div>
      </div>
      {loading && !data.length ? (
        <Skeleton variant="rounded" height={300} />
      ) : !data.length ? (
        <div className="ads-empty">No synced ad spend in this range.</div>
      ) : view === "chart" ? (
        <div>
          <div style={{ height: 240 }}>
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={data} syncId="ads-trend" margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="22%">
                <CartesianGrid vertical={false} stroke={colors.grid} />
                <XAxis dataKey="date" hide />
                <YAxis
                  tickFormatter={axisMoney}
                  tick={{ fontSize: 11, fill: colors.muted }}
                  axisLine={false}
                  tickLine={false}
                  width={64}
                />
                <Tooltip
                  content={<TrendTooltip money={money} reference={reference} salesLabel={salesLabel} />}
                  cursor={{ fill: colors.grid, opacity: 0.6 }}
                />
                <Bar dataKey="spend" name="Ad spend" fill={colors.spend} radius={[3, 3, 0, 0]} isAnimationActive={false} />
                <Line
                  type="monotone"
                  dataKey="sales"
                  name={salesLabel}
                  stroke={colors.sales}
                  strokeWidth={2.25}
                  dot={false}
                  activeDot={{ r: 4 }}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <div style={{ height: 96 }}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data} syncId="ads-trend" margin={{ top: 10, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke={colors.grid} />
                <XAxis
                  dataKey="date"
                  tickFormatter={tickFormatter}
                  tick={{ fontSize: 11, fill: colors.muted }}
                  axisLine={false}
                  tickLine={false}
                  minTickGap={18}
                />
                <YAxis
                  domain={[0, roasMax]}
                  ticks={reference ? [reference.value] : []}
                  tickFormatter={(v) => `${v.toFixed(1)}×`}
                  tick={{ fontSize: 11, fill: colors.muted }}
                  axisLine={false}
                  tickLine={false}
                  width={64}
                  label={{ value: "ROAS", position: "insideTopLeft", fontSize: 11, fill: colors.muted, dy: -10 }}
                />
                <Tooltip content={() => null} cursor={{ stroke: colors.line }} />
                {reference ? (
                  <ReferenceLine y={reference.value} stroke={colors.bad} strokeDasharray="4 4" ifOverflow="extendDomain" />
                ) : null}
                <Line
                  type="monotone"
                  dataKey="roas"
                  stroke={colors.muted}
                  strokeWidth={1.75}
                  dot={(props) => {
                    const { cx, cy, payload, index } = props;
                    if (!reference || payload.roas === null || payload.roas >= reference.value) {
                      return <g key={index} />;
                    }
                    return <circle key={index} cx={cx} cy={cy} r={3} fill={colors.bad} />;
                  }}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      ) : (
        <div className="ads-tv" role="table" aria-label="Sales and ad spend by day">
          <div className="ads-tv-row h" role="row">
            <span>Date</span>
            <span>{salesLabel}</span>
            <span>Ad spend</span>
            <span>ROAS</span>
            <span>Orders</span>
          </div>
          {[...data].reverse().map((row) => (
            <div className="ads-tv-row" role="row" key={row.date}>
              <span>{periodLabel(row)}</span>
              <span>{money(row.sales)}</span>
              <span>{money(row.spend)}</span>
              <span className={reference && row.roas !== null && row.roas < reference.value ? "bad" : ""}>
                {row.roas === null ? "–" : `${row.roas.toFixed(2)}×`}
              </span>
              <span>{Math.round(row.orders || 0).toLocaleString("en-IN")}</span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
