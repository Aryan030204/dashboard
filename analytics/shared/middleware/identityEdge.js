const crypto = require("crypto");
const logger = require("../utils/logger");

const GW_SECRET = process.env.GATEWAY_SHARED_SECRET || "";
const MAX_SKEW_MS = 5 * 60 * 1000;

function isElevatedRole(role) {
  const normalized = (role || "").toString().trim().toLowerCase();
  return normalized === "author" || normalized === "admin" || normalized === "super_admin";
}

function verifyGatewaySignature(req) {
  if (!GW_SECRET) return true;

  const ts = (req.headers["x-gw-ts"] || "").toString().trim();
  const sig = (req.headers["x-gw-sig"] || "").toString().trim();
  const userId = (req.headers["x-user-id"] || "").toString().trim();
  const brandId = (req.headers["x-brand-id"] || req.headers["x-brand-key"] || "")
    .toString()
    .trim();
  const role = (req.headers["x-role"] || "").toString().trim().toLowerCase();

  if (!ts || !sig || !userId || !brandId || !role) {
    logger.warn("[identity-edge] missing gateway header(s)", {
      hasTs: !!ts,
      hasSig: !!sig,
      hasUserId: !!userId,
      hasBrandId: !!brandId,
      hasRole: !!role,
    });
    return false;
  }

  const now = Date.now();
  const tsMs = Number(ts) * 1000;
  if (!Number.isFinite(tsMs) || Math.abs(now - tsMs) > MAX_SKEW_MS) {
    logger.warn("[identity-edge] timestamp invalid or skewed", { ts, now });
    return false;
  }

  const payload = `${userId}|${brandId}|${role}|${ts}`;
  const expectedHex = crypto
    .createHmac("sha256", GW_SECRET)
    .update(payload)
    .digest("hex");
  const expectedB64 = crypto
    .createHmac("sha256", GW_SECRET)
    .update(payload)
    .digest("base64");

  const tryEqual = (left, right) => {
    const leftBuf = Buffer.from(left);
    const rightBuf = Buffer.from(right);
    if (leftBuf.length !== rightBuf.length) return false;
    return crypto.timingSafeEqual(leftBuf, rightBuf);
  };

  if (tryEqual(expectedHex, sig) || tryEqual(expectedB64, sig)) {
    return true;
  }

  logger.warn("[identity-edge] signature mismatch", {
    signatureLength: sig.length,
    expectedHexLength: expectedHex.length,
    expectedB64Length: expectedB64.length,
  });
  return false;
}

function buildPrincipalFromHeaders(req) {
  const userId = (req.headers["x-user-id"] || "").toString().trim();
  const brandId = (req.headers["x-brand-id"] || req.headers["x-brand-key"] || "")
    .toString()
    .trim();
  const roleRaw = (req.headers["x-role"] || "").toString().trim().toLowerCase();
  const email = (req.headers["x-email"] || "").toString().trim().toLowerCase();

  const permissionsRaw = (req.headers["x-permissions"] || "").toString().trim();
  const permissions = permissionsRaw ? permissionsRaw.split(",").map((p) => p.trim()) : [];
  const allowedBrandsRaw = (req.headers["x-brand-ids"] || "").toString().trim();
  const allowedBrands = allowedBrandsRaw
    ? allowedBrandsRaw
        .split(",")
        .map((value) => value.trim().toUpperCase())
        .filter(Boolean)
    : [];

  if (!userId || !brandId || !roleRaw) return null;

  return {
    id: userId,
    brandKey: brandId.toUpperCase(),
    role: roleRaw,
    isAuthor: isElevatedRole(roleRaw),
    email: email || null,
    permissions: permissions,
    allowedBrands,
  };
}

function requireTrustedPrincipal(req, res, next) {
  if (!verifyGatewaySignature(req)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const principal = buildPrincipalFromHeaders(req);
  if (!principal) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  req.user = principal;
  req.isAuthenticated = () => true;
  return next();
}

function requireTrustedAuthor(req, res, next) {
  if (!verifyGatewaySignature(req)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const principal = buildPrincipalFromHeaders(req);
  if (!principal) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  req.user = principal;
  req.isAuthenticated = () => true;

  if (principal.isAuthor) return next();
  return res.status(403).json({ error: "Forbidden" });
}

function requirePermission(permission) {
  return (req, res, next) => {
    if (!verifyGatewaySignature(req)) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const principal = buildPrincipalFromHeaders(req);
    if (!principal) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    req.user = principal;
    req.isAuthenticated = () => true;

    if (
      principal.isAuthor ||
      (principal.permissions && principal.permissions.includes(permission)) ||
      (principal.permissions && principal.permissions.includes("all"))
    ) {
      return next();
    }

    return res.status(403).json({ error: "Forbidden" });
  };
}

function requireAnyPermission(permissions) {
  const required = Array.isArray(permissions)
    ? permissions.map((p) => String(p || "").trim()).filter(Boolean)
    : [];

  return (req, res, next) => {
    if (!verifyGatewaySignature(req)) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const principal = buildPrincipalFromHeaders(req);
    if (!principal) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    req.user = principal;
    req.isAuthenticated = () => true;

    if (principal.isAuthor || (principal.permissions && principal.permissions.includes("all"))) {
      return next();
    }

    const hasAny = required.some(
      (permission) => principal.permissions && principal.permissions.includes(permission),
    );

    if (hasAny) return next();
    return res.status(403).json({ error: "Forbidden" });
  };
}

function requireChangelogPrincipal({ secret = process.env.GATEWAY_SHARED_SECRET, now = Date.now } = {}) {
  return (req, res, next) => {
    const context = req.headers["x-changelog-context"];
    const signature = req.headers["x-changelog-signature"];
    delete req.headers["x-changelog-context"];
    delete req.headers["x-changelog-signature"];
    const unauthorized = () => res.status(401).json({ error: "Unauthorized" });
    if (!secret || typeof context !== "string" || context.length > 8192 || !/^[a-z0-9+/]+={0,2}$/i.test(context) ||
        typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return unauthorized();

    const expected = crypto.createHmac("sha256", secret).update("shopify-changelog-v1." + context).digest();
    if (!crypto.timingSafeEqual(expected, Buffer.from(signature, "hex"))) return unauthorized();
    let claims;
    try {
      claims = JSON.parse(Buffer.from(context, "base64").toString("utf8"));
    } catch {
      return unauthorized();
    }
    if (!Array.isArray(claims) || claims.length !== 6) return unauthorized();
    const [userId, brandKey, role, permissions, ts, activeMembership] = claims;
    if (typeof userId !== "string" || !userId.trim() || typeof brandKey !== "string" ||
        !/^[A-Z0-9][A-Z0-9_.-]{0,63}$/.test(brandKey) || typeof role !== "string" || !role ||
        typeof permissions !== "string" || typeof ts !== "string" || !/^\d{1,12}$/.test(ts) ||
        Math.abs(now() - Number(ts) * 1000) > MAX_SKEW_MS || typeof activeMembership !== "boolean") return unauthorized();
    const grants = permissions.split(",");
    if (!isElevatedRole(role) && (!activeMembership || !grants.some((grant) => grant === "all" || grant === "shopify_changelog_view"))) {
      return res.status(403).json({ error: "Forbidden" });
    }
    req.user = { id: userId, brandKey };
    return next();
  };
}

module.exports = {
  verifyGatewaySignature,
  buildPrincipalFromHeaders,
  requireTrustedPrincipal,
  requireTrustedAuthor,
  requirePermission,
  requireAnyPermission,
  requireChangelogPrincipal,
};
