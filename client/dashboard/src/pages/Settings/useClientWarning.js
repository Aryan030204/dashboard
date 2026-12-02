import { useCallback, useEffect, useState } from "react";
import { getClientSettings, updateClientSettings } from "../../lib/api.js";
import { ALL_BRANDS, MAX_WARNING_LENGTH } from "../../lib/clientWarning.js";

const fromServer = (result) => ({
  enabled: result.dashboardBannerEnabled,
  message: result.bannerMessage,
  all: result.bannerBrands.includes(ALL_BRANDS),
  brands: result.bannerBrands.filter((key) => key !== ALL_BRANDS),
});

// The saved client warning settings and the draft being edited, for the Settings page's single Save.
// Only loads for admins and authors (`enabled`); the server enforces that too.
export default function useClientWarning(enabled) {
  const [loaded, setLoaded] = useState(null);
  const [draft, setDraft] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(Boolean(enabled));

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    getClientSettings().then((result) => {
      if (cancelled) return;
      if (result.error) setLoadError("Could not load the client warning settings.");
      else {
        const settings = fromServer(result);
        setLoaded(settings);
        setDraft(settings);
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  const update = useCallback((patch) => setDraft((prev) => ({ ...prev, ...patch })), []);
  const reset = useCallback(() => setDraft(loaded), [loaded]);

  const dirty = Boolean(draft && loaded && JSON.stringify(draft) !== JSON.stringify(loaded));
  const noBrand = Boolean(draft && !draft.all && draft.brands.length === 0);
  const tooLong = Boolean(draft && draft.message.length > MAX_WARNING_LENGTH);

  // { ok: true } or { ok: false, error }
  const save = useCallback(async () => {
    const result = await updateClientSettings({
      dashboardBannerEnabled: draft.enabled,
      bannerMessage: draft.message,
      bannerBrands: draft.all ? [ALL_BRANDS] : draft.brands,
    });
    if (result.error) return { ok: false, error: result.error };
    const saved = fromServer(result);
    setLoaded(saved);
    setDraft(saved);
    return { ok: true };
  }, [draft]);

  return { loading, loadError, draft, update, reset, dirty, valid: !noBrand && !tooLong, noBrand, tooLong, save };
}
