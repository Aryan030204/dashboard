const mongoose = require('mongoose');

// Single global document (key: 'global') holding site-wide, non-brand-scoped
// settings toggled by admins/authors from the dashboard's Settings panel.
const ClientSettingsSchema = new mongoose.Schema({
  key: {
    type: String,
    required: true,
    unique: true,
    default: 'global',
  },
  // On/off switch of the warning shown to brand users in the dashboard header.
  dashboardBannerEnabled: {
    type: Boolean,
    default: false,
  },
  // Text of that warning; an empty value means the default text (see clientSettings.service.js).
  bannerMessage: {
    type: String,
    default: '',
  },
  // Brands whose users see the warning: ['ALL'] or upper-case brand keys.
  bannerBrands: {
    type: [String],
    default: ['ALL'],
  },
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
});

module.exports = mongoose.model('ClientSettings', ClientSettingsSchema);
