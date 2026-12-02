// The maintenance warning shown to brand users in the header. Keep this file free of imports (loaded by `node --test`).

export const DEFAULT_WARNING =
  "Datum is currently undergoing scheduled maintenance. Some data may be temporarily unavailable or delayed";
export const MAX_WARNING_LENGTH = 300;
export const ALL_BRANDS = "ALL";

// What the server sent (or nothing) as a complete settings object.
export function normalizeClientSettings(raw) {
  const settings = raw && typeof raw === "object" ? raw : {};
  const brands = Array.isArray(settings.bannerBrands)
    ? settings.bannerBrands.map((brand) => String(brand || "").trim().toUpperCase()).filter(Boolean)
    : settings.bannerBrands === ALL_BRANDS
      ? [ALL_BRANDS]
      : [ALL_BRANDS];
  return {
    dashboardBannerEnabled: !!settings.dashboardBannerEnabled,
    bannerMessage: String(settings.bannerMessage || "").trim() || DEFAULT_WARNING,
    bannerBrands: brands.includes(ALL_BRANDS) || !brands.length ? [ALL_BRANDS] : brands,
  };
}

// The text to show in the header for the active brand, or null. Admins never see it (they edit it in Settings).
export function warningFor(settings, brandKey, isAuthor = false) {
  if (isAuthor || !settings || !settings.dashboardBannerEnabled) return null;
  const { bannerBrands, bannerMessage } = normalizeClientSettings(settings);
  const key = String(brandKey || "").trim().toUpperCase();
  const applies = bannerBrands.includes(ALL_BRANDS) || (key && bannerBrands.includes(key));
  return applies ? bannerMessage : null;
}
