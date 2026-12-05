import { useEffect, useState } from "react";
import { Alert, Button, Stack } from "@mui/material";
import { PageHeader } from "../../components/datum/index.js";
import AppearanceSettings from "./AppearanceSettings.jsx";
import ClientWarningSettings from "./ClientWarningSettings.jsx";
import useClientWarning from "./useClientWarning.js";
import "./settings.css";

// One page, one Save. A palette or light / dark choice previews at once (the App applies it) but is only kept in this
// browser when Save is pressed; the client warning is only sent to the server then. Discard puts the saved appearance
// back (and so does leaving the page, which App.jsx handles).
export default function SettingsPage({
  isAuthor,
  authorBrands,
  palette,
  savedPalette,
  onPalettePreview,
  darkMode,
  savedMode,
  onModePreview,
  onSaveAppearance,
  onRevertAppearance,
}) {
  const warning = useClientWarning(isAuthor);
  const [status, setStatus] = useState({ type: "idle", message: "" });

  const appearanceDirty = palette !== savedPalette || darkMode !== savedMode;
  const dirty = appearanceDirty || warning.dirty;
  const valid = !warning.dirty || warning.valid;

  // "Saved" shows for a moment, then the bar goes away.
  useEffect(() => {
    if (status.type !== "saved") return undefined;
    const timer = setTimeout(() => setStatus({ type: "idle", message: "" }), 3000);
    return () => clearTimeout(timer);
  }, [status.type]);
  // Shopify-style: the bar floats at the bottom centre while there is something to save (or a result to show).
  const showBar = dirty || status.type !== "idle";

  const save = async () => {
    setStatus({ type: "saving", message: "" });
    if (warning.dirty) {
      const result = await warning.save();
      if (!result.ok) {
        setStatus({ type: "error", message: result.error });
        return;
      }
    }
    if (appearanceDirty) onSaveAppearance();
    setStatus({
      type: "saved",
      message: warning.dirty ? "Saved. Brand users see the warning change within about a minute." : "Saved.",
    });
  };

  const discard = () => {
    onRevertAppearance();
    warning.reset();
    setStatus({ type: "idle", message: "" });
  };

  return (
    <Stack spacing={{ xs: 2, md: 3 }} className="st-page">
      <PageHeader
        title="Settings"
        description={isAuthor ? "Your appearance, and the warning brand users see" : "Your appearance"}
      />
      <AppearanceSettings
        palette={palette}
        onPaletteChange={(next) => {
          setStatus({ type: "idle", message: "" });
          onPalettePreview(next);
        }}
        darkMode={darkMode}
        onModeChange={(next) => {
          setStatus({ type: "idle", message: "" });
          onModePreview(next);
        }}
      />
      {isAuthor ? <ClientWarningSettings brands={authorBrands} warning={warning} /> : null}

      <div className={showBar ? "st-savebar is-on" : "st-savebar"} role="region" aria-label="Save settings" aria-hidden={!showBar}>
        <span className="st-savebar-note">
          {status.type === "error" ? (
            <Alert severity="error" sx={{ py: 0 }}>{status.message}</Alert>
          ) : status.type === "saved" && !dirty ? (
            <Alert severity="success" sx={{ py: 0 }}>{status.message}</Alert>
          ) : (
            "Unsaved changes"
          )}
        </span>
        <Button onClick={discard} disabled={!dirty || status.type === "saving"}>
          Discard
        </Button>
        <Button variant="contained" onClick={save} disabled={!dirty || !valid || status.type === "saving"}>
          {status.type === "saving" ? "Saving…" : "Save"}
        </Button>
      </div>
    </Stack>
  );
}
