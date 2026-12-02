const ClientSettingsService = require('../src/services/clientSettings.service');

const {
  ClientSettingsError,
  DEFAULT_BANNER_MESSAGE,
  MAX_MESSAGE_LENGTH,
  _pure: { normalizeMessage, normalizeBrands, toSettings, settingsForViewer },
} = ClientSettingsService;

describe('client warning settings', () => {
  test('a stored document from before the new fields still reads with defaults', () => {
    expect(toSettings({ dashboardBannerEnabled: true })).toEqual({
      dashboardBannerEnabled: true,
      bannerMessage: DEFAULT_BANNER_MESSAGE,
      bannerBrands: ['ALL'],
    });
    expect(toSettings({})).toEqual({ dashboardBannerEnabled: false, bannerMessage: DEFAULT_BANNER_MESSAGE, bannerBrands: ['ALL'] });
  });

  test('the message is trimmed, tidied, defaulted when empty and refused when too long', () => {
    expect(normalizeMessage('  Back   at\n 6 pm  ')).toBe('Back at 6 pm');
    expect(normalizeMessage('   ')).toBe(DEFAULT_BANNER_MESSAGE);
    expect(normalizeMessage(null)).toBe(DEFAULT_BANNER_MESSAGE);
    expect(normalizeMessage('x'.repeat(MAX_MESSAGE_LENGTH))).toHaveLength(MAX_MESSAGE_LENGTH);
    expect(() => normalizeMessage('x'.repeat(MAX_MESSAGE_LENGTH + 1))).toThrow(ClientSettingsError);
  });

  test('brands are upper-cased and de-duplicated; ALL, or nothing, means all brands', () => {
    expect(normalizeBrands([' ajmal', 'AJMAL', 'tmc'])).toEqual(['AJMAL', 'TMC']);
    expect(normalizeBrands(['ajmal', 'all'])).toEqual(['ALL']);
    expect(normalizeBrands([])).toEqual(['ALL']);
    expect(normalizeBrands(undefined)).toEqual(['ALL']);
    expect(() => normalizeBrands('AJMAL')).toThrow(ClientSettingsError);
  });

  test('a brand user is only told about their own brands', () => {
    const settings = { dashboardBannerEnabled: true, bannerMessage: 'Back at 6', bannerBrands: ['AJMAL', 'TMC', 'BBB'] };
    expect(settingsForViewer(settings, ['ajmal', 'xyz'])).toEqual({ dashboardBannerEnabled: true, bannerMessage: 'Back at 6', bannerBrands: ['AJMAL'] });
    // none of their brands: off, and no brand names leak
    expect(settingsForViewer(settings, ['xyz'])).toEqual({ dashboardBannerEnabled: false, bannerMessage: 'Back at 6', bannerBrands: [] });
    expect(settingsForViewer(settings, [])).toEqual({ dashboardBannerEnabled: false, bannerMessage: 'Back at 6', bannerBrands: [] });
  });

  test('for all brands everyone gets it, and an off switch stays off', () => {
    const all = { dashboardBannerEnabled: true, bannerMessage: 'm', bannerBrands: ['ALL'] };
    expect(settingsForViewer(all, ['xyz'])).toEqual({ dashboardBannerEnabled: true, bannerMessage: 'm', bannerBrands: ['ALL'] });
    expect(settingsForViewer({ ...all, dashboardBannerEnabled: false }, ['xyz']).dashboardBannerEnabled).toBe(false);
  });
});
