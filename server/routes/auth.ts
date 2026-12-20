import crypto from "node:crypto";
import { Router } from "express";
import { loadConfig } from "../config.js";
import { col } from "../db.js";
import { asyncHandler, ensureCsrfCookie, rateLimit } from "../middleware/security.js";
import {
  audit,
  buildMe,
  clearSessionCookie,
  getPlatformSettings,
  getPrincipalFromReq,
  hashPassword,
  loadPrincipal,
  nowIso,
  setSessionCookie,
  uniqueSlug,
  verifyPassword,
  type OrgRec,
  type UserRec,
} from "../store.js";
import { defaultPricing } from "../pricing.js";

const router = Router();
const MAX_FAILED = 5;
const LOCK_MS = 15 * 60 * 1000;

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  keyPrefix: "auth",
  message: "Trop de tentatives d'authentification. Réessayez dans quelques minutes.",
});

const setupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyPrefix: "superadmin-setup",
  message: "Trop de tentatives d'initialisation. Réessayez plus tard.",
});

function timingSafeTokenMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

router.get(
  "/csrf",
  asyncHandler(async (req, res) => {
    const token = ensureCsrfCookie(req, res);
    res.json({ csrf_token: token });
  }),
);

router.get(
  "/setup-status",
  asyncHandler(async (_req, res) => {
    const [settings, existingSuperadmin] = await Promise.all([
      getPlatformSettings(),
      col<UserRec>("users").findOne({ platform_role: "superadmin" }, { projection: { _id: 1, id: 1 } }),
    ]);
    const locked = Boolean(settings.superadmin_locked || existingSuperadmin);
    const cfg = loadConfig();
    const tokenConfigured = Boolean(cfg.adminSetupToken && cfg.adminSetupToken.length >= 16);
    res.json({
      setup_required: !locked,
      locked,
      token_configured: tokenConfigured,
    });
  }),
);

router.post(
  "/setup-superadmin",
  setupLimiter,
  asyncHandler(async (req, res) => {
    const cfg = loadConfig();
    if (!cfg.adminSetupToken || cfg.adminSetupToken.length < 16) {
      return res.status(503).json({
        detail: "Initialisation désactivée : configurez ADMIN_SETUP_TOKEN (16 caractères minimum) sur le serveur.",
      });
    }

    const [settings, existingSuperadmin] = await Promise.all([
      getPlatformSettings(),
      col<UserRec>("users").findOne({ platform_role: "superadmin" }, { projection: { _id: 1 } }),
    ]);

    if (settings.superadmin_locked || existingSuperadmin) {
      await audit("auth.setup_superadmin_blocked", {
        orgId: null,
        outcome: "deny",
        details: { reason: "already_locked" },
      });
      return res.status(403).json({ detail: "L'initialisation du super-administrateur est définitivement verrouillée." });
    }

    const { setup_token, name, email, password } = req.body || {};
    if (!timingSafeTokenMatch(String(setup_token || "").trim(), cfg.adminSetupToken)) {
      await audit("auth.setup_superadmin_denied", {
        orgId: null,
        outcome: "deny",
        details: { reason: "invalid_token" },
      });
      return res.status(403).json({ detail: "Jeton d'initialisation ADMIN_SETUP_TOKEN invalide." });
    }

    const cleanName = String(name || "").trim();
    const cleanEmail = String(email || "").trim().toLowerCase();
    const rawPassword = String(password || "");

    if (!cleanName || cleanName.length < 2) {
      return res.status(422).json({ detail: "Le nom complet est requis (2 caractères minimum)." });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(422).json({ detail: "Adresse e-mail invalide." });
    }
    if (rawPassword.length < 12) {
      return res.status(422).json({ detail: "Le mot de passe super-administrateur doit contenir au moins 12 caractères." });
    }

    const emailConflict = await col<UserRec>("users").findOne({ email: cleanEmail }, { projection: { _id: 1 } });
    if (emailConflict) {
      return res.status(409).json({ detail: "Un compte existe déjà avec cet e-mail." });
    }

    const now = nowIso();
    // Atomically lock setup before inserting superadmin so concurrent requests cannot race
    const lockRes = await col("platform_settings").updateOne(
      { _key: "default", superadmin_locked: { $ne: true } },
      { $set: { superadmin_locked: true, superadmin_locked_at: now } },
    );
    if (lockRes.modifiedCount === 0) {
      return res.status(403).json({ detail: "L'initialisation du super-administrateur est déjà verrouillée." });
    }

    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(rawPassword);
    try {
      await col<UserRec>("users").insertOne({
        id: userId,
        email: cleanEmail,
        name: cleanName,
        password_hash: passwordHash,
        platform_role: "superadmin",
        active: true,
        session_version: 0,
        created_at: now,
      });
    } catch (err) {
      await col("platform_settings").updateOne(
        { _key: "default" },
        { $set: { superadmin_locked: true, superadmin_locked_at: now } },
      );
      throw err;
    }

    const principal = (await loadPrincipal(userId))!;
    await audit("auth.setup_superadmin", {
      principal,
      orgId: null,
      resourceType: "user",
      resourceId: userId,
      details: { locked_at: now },
    });
    await setSessionCookie(req, res, userId, 0);
    return res.json(await buildMe(principal));
  }),
);

router.post(
  "/register",
  authLimiter,
  asyncHandler(async (req, res) => {
    const { org_name, shop_name, city, owner_name, email, password } = req.body || {};
    if (!org_name || !shop_name || !city || !owner_name || !email || !password) {
      return res.status(422).json({ detail: "Tous les champs sont requis" });
    }
    const cleanEmail = String(email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(422).json({ detail: "Adresse e-mail invalide" });
    }
    const existingUser = await col<UserRec>("users").findOne({ email: cleanEmail }, { projection: { _id: 1 } });
    if (existingUser) {
      return res.status(409).json({ detail: "Un compte existe déjà avec cet email" });
    }
    if (String(password).length < 8) {
      return res.status(422).json({ detail: "Le mot de passe doit contenir au moins 8 caractères" });
    }

    const settings = await getPlatformSettings();
    const now = nowIso();
    const userId = crypto.randomUUID();
    const orgId = crypto.randomUUID();
    const passwordHash = await hashPassword(String(password));
    const slug = await uniqueSlug(String(shop_name));

    await col<UserRec>("users").insertOne({
      id: userId,
      email: cleanEmail,
      name: String(owner_name).trim(),
      password_hash: passwordHash,
      platform_role: null,
      active: true,
      session_version: 0,
      created_at: now,
    });

    const trialEndsAt = new Date(Date.now() + settings.trial_days * 86400 * 1000).toISOString();
    await col<OrgRec>("organizations").insertOne({
      id: orgId,
      name: String(org_name).trim(),
      status: "active",
      plan: "pro",
      owner_id: userId,
      report_email: true,
      onboarding: {},
      subscription: {
        plan_code: "pro",
        period: "monthly",
        status: "trialing",
        trial_ends_at: trialEndsAt,
        current_period_end: null,
        granted_by_admin: false,
        updated_at: now,
      },
      created_at: now,
    });

    await col("memberships").insertOne({
      id: crypto.randomUUID(),
      org_id: orgId,
      user_id: userId,
      role: "owner",
      active: true,
      created_at: now,
    });

    await col("shops").insertOne({
      id: crypto.randomUUID(),
      org_id: orgId,
      slug,
      name: String(shop_name).trim(),
      city: String(city).trim(),
      address: "",
      accepting_orders: true,
      pricing: defaultPricing(),
      paper_stock: {},
      paper_alert_pct: 80,
      printer_rules: [],
      allow_print_before_payment: true,
      created_at: now,
    });

    const principal = (await loadPrincipal(userId))!;
    await audit("org.register", { principal, resourceType: "organization", resourceId: orgId });
    await setSessionCookie(req, res, userId, 0);
    return res.json(await buildMe(principal));
  }),
);

router.post(
  "/login",
  authLimiter,
  asyncHandler(async (req, res) => {
    const { email, password } = req.body || {};
    const cleanEmail = String(email || "").trim().toLowerCase();
    const since = Date.now() - LOCK_MS;

    const recentFails = await col("login_attempts").countDocuments({ email: cleanEmail, at: { $gte: since } });
    if (recentFails >= MAX_FAILED) {
      return res.status(429).json({ detail: "Trop de tentatives. Réessayez dans 15 minutes." });
    }

    const user = await col<UserRec>("users").findOne({ email: cleanEmail, active: true });
    const passwordOk = user ? await verifyPassword(String(password || ""), user.password_hash) : false;
    if (!user || !passwordOk) {
      await col("login_attempts").insertOne({ email: cleanEmail, at: Date.now() });
      await audit("auth.login_failed", { orgId: null, outcome: "deny", details: { email: cleanEmail } });
      return res.status(401).json({ detail: "Email ou mot de passe incorrect" });
    }

    await col("login_attempts").deleteMany({ email: cleanEmail });
    const principal = (await loadPrincipal(user.id))!;
    await audit("auth.login", { principal, resourceType: "user", resourceId: principal.user_id });
    await setSessionCookie(req, res, user.id, user.session_version || 0);
    return res.json(await buildMe(principal));
  }),
);

router.post(
  "/logout",
  asyncHandler(async (req, res) => {
    const principal = await getPrincipalFromReq(req);
    if (principal) {
      await col<UserRec>("users").updateOne({ id: principal.user_id }, { $inc: { session_version: 1 } });
      await audit("auth.logout", { principal, resourceType: "user", resourceId: principal.user_id });
    }
    clearSessionCookie(req, res);
    return res.json({ ok: true });
  }),
);

router.get(
  "/me",
  asyncHandler(async (req, res) => {
    const principal = await getPrincipalFromReq(req);
    if (!principal) {
      return res.status(401).json({ detail: "Authentification requise" });
    }
    await setSessionCookie(req, res, principal.user_id);
    return res.json(await buildMe(principal));
  }),
);

export default router;
