const ClientSettings = require('../models/ClientSettings.model');

const GLOBAL_KEY = 'global';
const ALL = 'ALL';
const MAX_MESSAGE_LENGTH = 300;
const MAX_BRANDS = 500;
const DEFAULT_BANNER_MESSAGE =
  'Datum is currently undergoing scheduled maintenance. Some data may be temporarily unavailable or delayed';

class ClientSettingsError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ClientSettingsError';
  }
}

// Trimmed text; empty means the default. Longer than the limit is refused rather than cut.
function normalizeMessage(value) {
  const text = (value == null ? '' : String(value)).replace(/\s+/g, ' ').trim();
  if (text.length > MAX_MESSAGE_LENGTH) {
    throw new ClientSettingsError(`banner_message must be at most ${MAX_MESSAGE_LENGTH} characters`);
  }
  return text || DEFAULT_BANNER_MESSAGE;
}

// ['ALL'] or a list of upper-case brand keys. "ALL" among others means all.
function normalizeBrands(value) {
  if (value === undefined || value === null) return [ALL];
  if (!Array.isArray(value)) throw new ClientSettingsError('banner_brands must be a list');
  const keys = [...new Set(value.map((brand) => String(brand || '').trim().toUpperCase()).filter(Boolean))];
  if (keys.length > MAX_BRANDS) throw new ClientSettingsError('banner_brands has too many brands');
  if (!keys.length || keys.includes(ALL)) return [ALL];
  return keys;
}

function toSettings(doc) {
  return {
    dashboardBannerEnabled: !!doc.dashboardBannerEnabled,
    bannerMessage: (doc.bannerMessage || '').trim() || DEFAULT_BANNER_MESSAGE,
    bannerBrands: normalizeBrands(doc.bannerBrands && doc.bannerBrands.length ? doc.bannerBrands : undefined),
  };
}

// What a brand user may be told: whether the warning applies to any of their brands, its text, and only their own
// brands out of the list (never other brands' names).
function settingsForViewer(settings, brandIds = []) {
  const own = [...new Set(brandIds.map((brand) => String(brand || '').trim().toUpperCase()).filter(Boolean))];
  const everyone = settings.bannerBrands.includes(ALL);
  const brands = everyone ? [ALL] : settings.bannerBrands.filter((key) => own.includes(key));
  return {
    dashboardBannerEnabled: settings.dashboardBannerEnabled && brands.length > 0,
    bannerMessage: settings.bannerMessage,
    bannerBrands: brands.length ? brands : [],
  };
}

class ClientSettingsService {
  static async getSettings() {
    const doc = await ClientSettings.findOneAndUpdate(
      { key: GLOBAL_KEY },
      { $setOnInsert: { key: GLOBAL_KEY } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    return toSettings(doc);
  }

  // Only the fields that are passed change.
  static async updateSettings({ dashboardBannerEnabled, bannerMessage, bannerBrands }) {
    const changes = {};
    if (dashboardBannerEnabled !== undefined) changes.dashboardBannerEnabled = !!dashboardBannerEnabled;
    if (bannerMessage !== undefined) changes.bannerMessage = normalizeMessage(bannerMessage);
    if (bannerBrands !== undefined) changes.bannerBrands = normalizeBrands(bannerBrands);
    const doc = await ClientSettings.findOneAndUpdate(
      { key: GLOBAL_KEY },
      { $set: changes },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    return toSettings(doc);
  }
}

module.exports = ClientSettingsService;
module.exports.ClientSettingsError = ClientSettingsError;
module.exports.DEFAULT_BANNER_MESSAGE = DEFAULT_BANNER_MESSAGE;
module.exports.MAX_MESSAGE_LENGTH = MAX_MESSAGE_LENGTH;
module.exports._pure = { normalizeMessage, normalizeBrands, toSettings, settingsForViewer };
