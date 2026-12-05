const express = require("express");
const {
  requirePermission,
  requireTrustedPrincipal,
  requireTrustedAuthor,
} = require("../../shared/middleware/identityEdge");
const TrafficSplitConfig = require("../../shared/db/models/TrafficSplitConfig.mongo");
const {
  buildTrafficSplitConfigService,
  ConfigValidationError,
} = require("../../services/trafficSplitConfigService");
const DashboardLayout = require("../../shared/db/models/DashboardLayout.mongo");
const {
  buildDashboardLayoutService,
} = require("../../services/dashboardLayoutService");
const logger = require("../../shared/utils/logger");

function buildDashboardRouter(deps = {}) {
  const router = express.Router();
  const service = buildDashboardLayoutService({
    model: deps.layoutModel || deps.models?.dashboard_layouts || DashboardLayout,
  });

  const trafficSplit = buildTrafficSplitConfigService({
    model: deps.trafficSplitModel || TrafficSplitConfig,
  });

  // The brand comes from the gateway, which has already checked the caller may see it.
  router.get("/traffic-split-config", requireTrustedPrincipal, async (req, res) => {
    try {
      return res.json(await trafficSplit.getConfig(req.user.brandKey));
    } catch (error) {
      logger.error("[traffic-split-config] failed to load", {
        brand: req.user?.brandKey,
        error: error?.message || String(error),
      });
      return res.status(500).json({ error: "Failed to load traffic split config" });
    }
  });

  // Changing how traffic is grouped affects every user of the brand: admins only.
  router.put("/traffic-split-config", requireTrustedAuthor, async (req, res) => {
    try {
      const saved = await trafficSplit.saveConfig(req.user.brandKey, req.body || {}, req.user.email || req.user.id);
      return res.json(saved);
    } catch (error) {
      if (error instanceof ConfigValidationError) {
        return res.status(400).json({ error: error.message });
      }
      logger.error("[traffic-split-config] failed to save", {
        brand: req.user?.brandKey,
        error: error?.message || String(error),
      });
      return res.status(500).json({ error: "Failed to save traffic split config" });
    }
  });

  router.get(
    "/layout",
    requirePermission("dashboard_layout_customize"),
    async (req, res) => {
      try {
        const layout = await service.getLayoutForUser(req.user.id);
        return res.json(layout);
      } catch (error) {
        logger.error("[dashboard-layout] failed to load layout", {
          userId: req.user?.id,
          error: error?.message || String(error),
          stack: error?.stack,
        });
        return res.status(500).json({ error: "Failed to load dashboard layout" });
      }
    },
  );

  router.post(
    "/layout",
    requirePermission("dashboard_layout_customize"),
    async (req, res) => {
      try {
        const layout = await service.saveLayoutForUser(
          req.user.id,
          req.user,
          req.body || {},
        );
        return res.json(layout);
      } catch (error) {
        logger.error("[dashboard-layout] failed to save layout", {
          userId: req.user?.id,
          payload: req.body || {},
          error: error?.message || String(error),
          stack: error?.stack,
        });
        return res.status(500).json({ error: "Failed to save dashboard layout" });
      }
    },
  );

  return router;
}

module.exports = { buildDashboardRouter };
