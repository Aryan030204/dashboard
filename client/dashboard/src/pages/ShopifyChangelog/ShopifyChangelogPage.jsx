import { Alert, Box, Button, Stack, Typography } from "@mui/material";
import { PageHeader, Panel, Tag, Segmented, Pager } from "../../components/datum/index.js";
import { EmptyStateCard, SectionFallback } from "../../routes/shared/RouteUi.jsx";
import { getShopifyChangelog } from "../../lib/api.js";
import { useShopifyChangelog } from "./useShopifyChangelog.js";
import { changeGroups, defaultDates, eventSummary, eventTitle, fieldLabel, formatValue, groupTimeline, stateMessages,
  timelineLabel } from "./changelogFormat.js";

const filters = [{ value: "", label: "All" }, { value: "product", label: "Products" }, { value: "theme", label: "Themes" }];

function EventDetails({ item }) {
  return (
    <Box component="details" sx={{ mt: 1, overflowWrap: "anywhere" }}>
      <Box component="summary" sx={{ cursor: "pointer", color: "primary.main", fontSize: "0.875rem" }}>Show changes</Box>
      <Stack spacing={1.5} sx={{ pt: 1.5 }}>
        {item.relatedRoles?.map((role) => (
          <Typography variant="body2" key={role.main}>
            Published theme: {role.previousMain ? role.previousMain + " → " : ""}{role.main}
          </Typography>
        ))}
        {changeGroups(item).map((group) => (
          <Box key={group.key}>
            {group.name && <Typography variant="subtitle2" sx={{ fontWeight: 650 }}>
              {group.name}{group.action ? " · " + group.action : ""}
            </Typography>}
            {group.unresolved && <Typography variant="body2" color="text.secondary">Checksum unavailable</Typography>}
            {group.changes.filter(({ path }) => group.kind !== "manifest" ||
              (path.length > 2 && path.at(-1) !== "unresolved")).map((change) => (
              <Box component="dl" key={JSON.stringify(change.path)} sx={{ my: 0.75 }}>
                <Typography component="dt" variant="subtitle2" sx={{ fontWeight: 650 }}>
                  {fieldLabel(change.path, item.resourceType)}
                </Typography>
                <Typography component="dd" variant="body2" sx={{ m: 0 }}>
                  {formatValue(change.before, change.path, item.currency)} → {formatValue(change.after, change.path, item.currency)}
                </Typography>
              </Box>
            ))}
          </Box>
        ))}
        {item.changesTotal > item.changes.length && <Typography variant="body2" color="text.secondary">
          Showing {item.changes.length} of {item.changesTotal} changes.
        </Typography>}
      </Stack>
    </Box>
  );
}

export default function ShopifyChangelogPage({ brandKey }) {
  const changelog = useShopifyChangelog(brandKey, getShopifyChangelog);
  const { data, timezone, loading, error, status, errorCode, dates, page } = changelog;
  let errorMessage = "Could not load Shopify changes.";
  if (status === 403) {
    errorMessage = errorCode === "CHANGELOG_BRAND_UNAVAILABLE"
      ? "The Shopify changelog is unavailable for this brand."
      : "You do not have access to Shopify changes for this brand.";
  }
  const shown = dates || (timezone ? defaultDates(timezone) : { from: "", to: "" });
  const setDay = (key) => (event) => {
    if (!event.target.value) return;
    const range = { ...shown, [key]: event.target.value };
    if (range.from <= range.to) changelog.setDates(range);
  };
  const groups = groupTimeline(data?.items || [], timezone);
  const dateStyle = { font: "inherit", color: "inherit", background: "transparent", border: "1px solid",
    borderColor: "divider", borderRadius: 2, p: 0.75, width: "100%", maxWidth: 174, colorScheme: "inherit" };

  return (
    <Stack spacing={2} sx={{ minWidth: 0 }}>
      <PageHeader title="Shopify Changelog" />
      <Panel ariaLabel="Changelog filters">
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} justifyContent="space-between"
          alignItems={{ xs: "flex-start", sm: "center" }} useFlexGap flexWrap="wrap">
          <Segmented options={filters} ariaLabel="Resource type" value={changelog.resourceType} onChange={changelog.setResourceType} />
          <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
            <Box component="label" sx={{ display: "grid", gap: 0.5 }}>
              From
              <Box component="input" type="date" value={shown.from} max={shown.to} sx={dateStyle}
                disabled={!dates && !timezone} onChange={setDay("from")} />
            </Box>
            <Box component="label" sx={{ display: "grid", gap: 0.5 }}>
              To
              <Box component="input" type="date" value={shown.to} min={shown.from} sx={dateStyle}
                disabled={!dates && !timezone} onChange={setDay("to")} />
            </Box>
          </Stack>
        </Stack>
      </Panel>
      {loading && <Box role="status" aria-label="Loading Shopify changes"><SectionFallback count={2} height={78} /></Box>}
      {error && <Alert severity="error" action={status === 403 ? undefined :
        <Button color="inherit" size="small" onClick={changelog.retry}>Retry</Button>}>
        {errorMessage}
      </Alert>}
      {data && groups.length === 0 && <EmptyStateCard message={stateMessages[data.state] || stateMessages.ready} />}
      {groups.map((group) => (
        <Panel key={group.key} title={group.label}>
          <Stack component="ol" spacing={1.5} sx={{ p: 0, m: 0, listStyle: "none" }}>
            {group.entries.map(({ item, time }) => (
              <Box component="li" key={item.id} sx={{ borderTop: "1px solid", borderColor: "divider", pt: 1.5 }}>
                <Stack direction={{ xs: "column", sm: "row" }} spacing={{ xs: 0.5, sm: 2 }}>
                  <Typography component="time" dateTime={item.observedAt} variant="caption" sx={{ minWidth: 106 }} color="text.secondary">
                    Observed at {time}
                  </Typography>
                  <Box sx={{ minWidth: 0, overflowWrap: "anywhere" }}>
                    <Tag>{eventTitle(item)}</Tag>
                    <Typography variant="subtitle2" sx={{ mt: 0.5, fontWeight: 650 }}>{timelineLabel(item)}</Typography>
                    {eventSummary(item) && <Typography variant="body2" color="text.secondary">{eventSummary(item)}</Typography>}
                    {(item.changesTotal > 0 || item.relatedRoles?.length > 0) && <EventDetails item={item} />}
                  </Box>
                </Stack>
              </Box>
            ))}
          </Stack>
        </Panel>
      ))}
      {data?.state === "ready" && (page.index > 0 || data.nextCursor) && (
        <Box sx={{ alignSelf: "flex-end" }}>
          <Pager label={"Page " + (page.index + 1)} onPrev={changelog.goPrevious} onNext={changelog.goNext}
            prevDisabled={page.index === 0} nextDisabled={!data.nextCursor} />
        </Box>
      )}
    </Stack>
  );
}
