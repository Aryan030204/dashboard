import { useMemo } from "react";
import { Alert, Autocomplete, Box, Button, Checkbox, CircularProgress, FormControlLabel, Stack, Switch, TextField, Typography } from "@mui/material";
import { Panel } from "../../components/datum/index.js";
import { DEFAULT_WARNING, MAX_WARNING_LENGTH } from "../../lib/clientWarning.js";
import WarningPill from "../../components/WarningPill.jsx";

// What brand users see in their header while something is going on: switch, text and the brands it is shown to.
// Admins and authors only (the server enforces it too). Editing only changes the draft; the page's Save stores it.
export default function ClientWarningSettings({ brands = [], warning }) {
  const { loading, loadError, draft, update, noBrand, tooLong } = warning;
  const brandKeys = useMemo(() => brands.map((brand) => brand.key).filter(Boolean).sort(), [brands]);
  const shownMessage = (draft?.message || "").trim() || DEFAULT_WARNING;

  return (
    <Panel
      title="Client warning"
      subtitle="A notice in the header of every page for brand users (not admins). Use it for maintenance or data delays."
    >
      {loading ? (
        <Box sx={{ display: "flex", justifyContent: "center", py: 3 }}>
          <CircularProgress size={24} />
        </Box>
      ) : !draft ? (
        <Alert severity="error">{loadError}</Alert>
      ) : (
        <Stack spacing={2.5} sx={{ maxWidth: 720 }}>
          <FormControlLabel
            control={<Switch checked={draft.enabled} onChange={(event) => update({ enabled: event.target.checked })} />}
            label={draft.enabled ? "Warning is on" : "Warning is off"}
          />

          <Stack spacing={0.75}>
            <TextField
              label="Warning text"
              multiline
              minRows={2}
              value={draft.message}
              onChange={(event) => update({ message: event.target.value })}
              error={tooLong}
              helperText={`${draft.message.length} / ${MAX_WARNING_LENGTH}${draft.message.trim() ? "" : " · empty uses the default text"}`}
            />
            <Box>
              <Button size="small" onClick={() => update({ message: DEFAULT_WARNING })} disabled={draft.message === DEFAULT_WARNING}>
                Use default text
              </Button>
            </Box>
          </Stack>

          <Stack spacing={1}>
            <Typography variant="subtitle2">Shown for</Typography>
            <FormControlLabel
              control={<Checkbox checked={draft.all} onChange={(event) => update({ all: event.target.checked })} />}
              label="All brands"
            />
            <Autocomplete
              multiple
              size="small"
              disabled={draft.all}
              options={brandKeys}
              value={draft.brands}
              onChange={(_, value) => update({ brands: value })}
              renderInput={(params) => (
                <TextField {...params} label="Brands" placeholder={draft.all ? "All brands" : "Pick one or more brands"} error={noBrand} helperText={noBrand ? "Pick at least one brand, or choose All brands." : ""} />
              )}
            />
          </Stack>

          <Stack spacing={0.75}>
            <Typography variant="subtitle2">Preview</Typography>
            <Box className="st-preview">
              <WarningPill message={shownMessage} />
            </Box>
            {!draft.enabled ? (
              <Typography variant="caption" color="text.secondary">
                The warning is off, so nobody sees this yet.
              </Typography>
            ) : null}
          </Stack>
        </Stack>
      )}
    </Panel>
  );
}
