import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Autocomplete, Button, Skeleton, Stack, TextField } from "@mui/material";
import { MetricCell, MetricGrid, PageHeader, Panel } from "../../components/datum/index.js";
import { getGeoSummary } from "../../lib/api.js";
import { useInrCurrency } from "../../lib/currency.js";
import AtcToggle from "./AtcToggle.jsx";
import IndiaMap from "./IndiaMap.jsx";
import TierWiseTable from "./TierWiseTable.jsx";
import { DISTRICT_ALIASES, DISTRICT_POINTS } from "./indiaDistricts.js";
import {
  cityOptions,
  cityPoint,
  formatCount,
  formatMetric,
  formatRate,
  metricsFor,
  selectRows,
  shadeStates,
  stateTotals,
  titleCase,
  totals,
  unmappedTotals,
  validSelection,
} from "./tierWiseFormat.js";
import { TIERS, cityTier, groupByTier, isUnlistedCity, tierLabel, tierRows } from "./tierWiseTiers.js";
import "./tierWise.css";

const NO_SELECTION = { state: null, city: null };
const NO_ROWS = [];
const MAX_CITY_OPTIONS = 200;

// The response is kept with the request it answers, so a slower earlier range is never shown as the current one.
function useGeoSummary(brandKey, startDate, endDate, attempt) {
  const key = JSON.stringify([brandKey, startDate, endDate, attempt]);
  const [state, setState] = useState({ key: null, data: null, error: false });
  useEffect(() => {
    const [brand, start, end] = JSON.parse(key);
    if (!brand || !start || !end) return undefined;
    const controller = new AbortController();
    getGeoSummary({ brand_key: brand, start, end }, { signal: controller.signal }).then((res) => {
      if (res.aborted) return;
      setState({ key, data: res.error ? null : res, error: Boolean(res.error) });
    });
    return () => controller.abort();
  }, [key]);
  const current = state.key === key;
  // While a new range loads, the previous answer stays on screen.
  return { data: state.data, error: current && state.error, loading: !current };
}

export default function TierWisePage({ brandKey, startDate, endDate }) {
  const [picked, setPicked] = useState(NO_SELECTION);
  const [tier, setTier] = useState(null);
  const [attempt, setAttempt] = useState(0);
  // The card that shades the map ("atc" is the ATC card, whichever of its two figures it shows).
  const [metricId, setMetricId] = useState("orders");
  const [atcMode, setAtcMode] = useState("rate");
  const cards = useMemo(() => metricsFor(atcMode), [atcMode]);
  const metricKey = (cards.find((card) => card.id === metricId) || cards[0]).key;
  const { formatAmount } = useInrCurrency(brandKey, endDate);
  const money = useCallback((value) => formatAmount(value, { maximumFractionDigits: 0 }), [formatAmount]);
  const { data, loading, error } = useGeoSummary(brandKey, startDate, endDate, attempt);

  const allRows = data?.rows || NO_ROWS;
  // A picked tier narrows everything below: cards, city list, map and notes.
  const rows = useMemo(() => tierRows(allRows, tier), [allRows, tier]);
  const states = data?.states;
  const names = useMemo(() => Object.fromEntries((states || []).map((s) => [s.code, s.name])), [states]);
  const stateCodes = useMemo(
    () => (states || []).map((s) => s.code).sort((a, b) => names[a].localeCompare(names[b])),
    [states, names],
  );

  const selection = validSelection(rows, picked);
  const cities = useMemo(() => cityOptions(rows, selection.state), [rows, selection.state]);
  const view = totals(selectRows(rows, selection));
  const unmapped = unmappedTotals(rows);
  const everything = totals(rows);
  // when most of a number has no state, the state figures built on it would mislead
  const mostlyUnmapped = ["orders", "sessions"].filter((key) => unmapped[key] > everything[key] / 2);
  // The shades compare every state over the date range, whatever is selected.
  const byState = useMemo(() => stateTotals(rows), [rows]);
  // Orders of each state split by city tier, for the map's hover card.
  const tiersByState = useMemo(
    () =>
      Object.fromEntries(
        Object.keys(byState).map((code) => [
          code,
          groupByTier(rows.filter((row) => row.state === code)).map((group) => ({
            label: tierLabel(group.tier),
            orders: totals(group.rows).orders,
          })),
        ]),
      ),
    [rows, byState],
  );
  const unlisted = useMemo(() => totals(allRows.filter((row) => isUnlistedCity(row.city, row.state))), [allRows]);
  const shades = useMemo(() => shadeStates(byState, metricKey), [byState, metricKey]);
  const shadeRange = shades.max === null ? null : [formatMetric(metricKey, shades.min, money), formatMetric(metricKey, shades.max, money)];
  const stateName = selection.state ? names[selection.state] : null;
  const cityName = selection.city === null ? null : titleCase(selection.city);
  const point = cityName ? cityPoint(DISTRICT_POINTS, DISTRICT_ALIASES, selection.state, selection.city) : null;
  const place = cityName ? `${cityName}, ${stateName}` : stateName || "All India";
  const scope = tier ? `${tierLabel(tier)} · ${place}` : place;

  const selectState = useCallback((code) => setPicked({ state: code, city: null }), []);
  const ready = data && data.stateAvailable !== false;

  const cityLabel = (option) =>
    selection.state ? titleCase(option.city) : `${titleCase(option.city)}, ${names[option.state]}`;

  return (
    <div className="tw-page">
      <PageHeader title="Tier-Wise Data" description="Orders and traffic by state and city" />

      {error && (
        <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => setAttempt((n) => n + 1)}>Retry</Button>}>
          Could not load state and city data.
        </Alert>
      )}
      {loading && !data && !error && (
        <Stack spacing={1.5} role="status" aria-label="Loading state and city data">
          <Skeleton variant="rounded" height={92} />
          <Skeleton variant="rounded" height={420} />
        </Stack>
      )}
      {data && data.stateAvailable === false && (
        <Alert severity="info">State data is not available for this brand yet.</Alert>
      )}

      {ready && (
        <Stack spacing={2} sx={{ opacity: loading ? 0.6 : 1 }} aria-busy={loading}>
          <div className="tw-filters">
            <Autocomplete
              size="small"
              className="tw-select"
              options={TIERS}
              value={tier}
              onChange={(_, value) => setTier(value)}
              getOptionLabel={tierLabel}
              renderInput={(params) => <TextField {...params} label="Tier" placeholder="All tiers" />}
            />
            <Autocomplete
              size="small"
              className="tw-select"
              options={stateCodes}
              value={selection.state}
              onChange={(_, code) => selectState(code)}
              getOptionLabel={(code) => names[code] || code}
              renderInput={(params) => <TextField {...params} label="State" placeholder="All India" />}
            />
            <Autocomplete
              size="small"
              className="tw-select"
              options={cities}
              value={selection.city === null ? null : { state: selection.state, city: selection.city }}
              onChange={(_, option) => setPicked(option || { state: selection.state, city: null })}
              getOptionLabel={cityLabel}
              getOptionKey={(option) => `${option.state}|${option.city}`}
              isOptionEqualToValue={(option, value) => option.state === value.state && option.city === value.city}
              filterOptions={(options, { inputValue }) => {
                // with a city already chosen, its own text must not narrow the list
                const chosen = cityName && inputValue.startsWith(cityName);
                const needle = chosen ? "" : inputValue.trim().toLowerCase();
                // a few hundred matches are enough; typing narrows the list
                return (needle ? options.filter((o) => o.city.includes(needle)) : options).slice(0, MAX_CITY_OPTIONS);
              }}
              renderInput={(params) => <TextField {...params} label="City" placeholder="All cities" />}
            />
            {selection.state && (
              <Button size="small" onClick={() => setPicked(NO_SELECTION)}>
                Show all India
              </Button>
            )}
          </div>

          {rows.length === 0 && (
            <Alert severity="info">No orders or sessions{tier ? ` from ${tierLabel(tier)} cities` : ""} in this date range.</Alert>
          )}
          {mostlyUnmapped.map((key) => (
            <Alert severity="warning" key={key}>
              {formatCount(unmapped[key])} of {formatCount(everything[key])} {key} have no recognised state, so state and city
              figures for {key}{key === "orders" ? ", gross revenue" : ""} and CVR are not reliable.
            </Alert>
          ))}

          <div className="dz-panel tw-kpis" style={{ "--tw-metric": shades.metric.ramp[1] }}>
            <MetricGrid columns={5} ariaLabel={`Summary for ${scope}`}>
              {cards.map((metric) => (
                <MetricCell
                  key={metric.id}
                  label={metric.label}
                  extra={
                    <span className="tw-extra">
                      {metric.id === "atc" ? <AtcToggle mode={atcMode} onChange={setAtcMode} /> : null}
                      <span className="tw-swatch" style={{ background: metric.ramp[1] }} />
                    </span>
                  }
                  value={formatMetric(metric.key, view[metric.key], money)}
                  hint={
                    metric.key === "atcRate"
                      ? `${formatCount(view.atcSessions)} ATC sessions`
                      : metric.key === "atcSessions"
                        ? `ATC rate ${formatRate(view.atcRate)}`
                        : metric.key === "cvr"
                          ? "Orders ÷ sessions"
                          : scope
                  }
                  selected={metric.key === metricKey}
                  onClick={() => setMetricId(metric.id)}
                />
              ))}
            </MetricGrid>
          </div>

          <Panel title={`${shades.metric.label} by state`} subtitle="Pick a card above to change the shading. Hover or tap a state for its numbers.">
            {shadeRange && (
              <div className="tw-legend" role="img" aria-label={`Shading from ${shadeRange[0]} (lightest) to ${shadeRange[1]} (darkest)`}>
                <span>{shadeRange[0]}</span>
                <i style={{ background: `linear-gradient(to right, ${shades.metric.ramp.join(", ")})` }} />
                <span>{shadeRange[1]}</span>
                <b />
                <span>No data</span>
              </div>
            )}
            {!shadeRange && rows.length > 0 && (
              <p className="tw-note">No state has any {shades.metric.label === "CVR" ? "CVR" : shades.metric.label.toLowerCase()} for these dates, so the map is not shaded.</p>
            )}
            <IndiaMap
              names={names}
              stats={byState}
              money={money}
              colors={shades.colors}
              selected={selection.state}
              city={cityName ? { name: cityName, point, totals: view, tier: tierLabel(cityTier(selection.city, selection.state)) } : null}
              tiers={tiersByState}
              onSelectState={selectState}
            />
            {cityName && !point && (
              <p className="tw-note">{cityName} has no map position, so only its state is highlighted. Its numbers are in the cards above.</p>
            )}
            {(unlisted.orders > 0 || unlisted.sessions > 0) && (
              <p className="tw-note">
                Cities on no tier list are counted as Tier 3: {formatCount(unlisted.orders)} orders and {formatCount(unlisted.sessions)} sessions.
              </p>
            )}
            {(unmapped.orders > 0 || unmapped.sessions > 0) && (
              <p className="tw-note">
                Not mapped to a state: {formatCount(unmapped.orders)} orders and {formatCount(unmapped.sessions)} sessions. They are included in All India only.
              </p>
            )}
          </Panel>

          <TierWiseTable
            rows={rows}
            names={names}
            atcMode={atcMode}
            money={money}
            fileTag={[brandKey, tier ? `tier${tier}` : null, startDate, endDate].filter(Boolean).join("-")}
          />
        </Stack>
      )}
    </div>
  );
}
