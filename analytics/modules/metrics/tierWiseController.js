const { handleControllerError } = require('../../shared/middleware/handleControllerError');
const { buildTierWiseService, normalizeGeoRequest } = require('../../services/tierWiseService');

function buildTierWiseController({ tierWiseService = buildTierWiseService() } = {}) {
  return {
    // Orders, sessions and ATC sessions per state and city (daily city tables of the brand database).
    geoSummary: async (req, res) => {
      try {
        const normalized = normalizeGeoRequest(req.query);
        if (!normalized.ok) return res.status(normalized.status).json(normalized.body);

        const conn = req.brandDb?.sequelize;
        if (!conn) return res.status(500).json({ error: 'Brand DB connection unavailable' });

        return res.json(await tierWiseService.getSummary({ ...normalized.spec, conn }));
      } catch (e) {
        return handleControllerError(res, e, 'geo-summary failed');
      }
    },
  };
}

module.exports = { buildTierWiseController };
