import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { getJwtSecret } from "./config.js";
import { col } from "./db.js";
import { ensureCsrfCookie, isHttpsReq } from "./middleware/security.js";
import { deleteFileBlob } from "./storage.js";
import { PAPER_SIZES, type ShopPricing } from "./pricing.js";

export const COOKIE_NAME = "pd_session";
export const COOKIE_MAX_AGE_MS = 400 * 24 * 3600 * 1000;
export const AGENT_ONLINE_SECONDS = 90;

export const ROLE_PERMS: Record<string, string[]> = {
  owner: [
    "orders:read",
    "orders:update",
    "orders:pay",
    "documents:read",
    "shop:read",
    "shop:edit",
    "shop:create",
    "pricing:edit",
    "staff:read",
    "staff:manage",
    "audit:read",
    "devices:read",
    "devices:manage",
    "jobs:reprint",
    "reports:read",
    "reports:manage",
    "paper:manage",
    "billing:manage",
  ],
  manager: [
    "orders:read",
    "orders:update",
    "orders:pay",
    "documents:read",
    "shop:read",
    "shop:edit",
    "pricing:edit",
    "staff:read",
    "audit:read",
    "devices:read",
    "devices:manage",
    "jobs:reprint",
    "reports:read",
    "paper:manage",
  ],
  operator: [
    "orders:read",
    "orders:update",
    "orders:pay",
    "documents:read",
    "shop:read",
    "devices:read",
    "jobs:reprint",
    "paper:manage",
  ],
};

export const ROLE_RANK: Record<string, number> = { operator: 1, manager: 2, owner: 3 };
export const PLATFORM_PERMS: Record<string, string[]> = {
  superadmin: ["platform:read", "platform:manage"],
};

export interface UserRec {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  platform_role: string | null;
  active: boolean;
  session_version: number;
  phone?: string;
  created_at: string;
}

export interface OrgRec {
  id: string;
  name: string;
  status: "active" | "suspended";
  plan: string;
  owner_id: string;
  phone?: string;
  siret?: string;
  report_email: boolean;
  demo?: boolean;
  onboarding?: Record<string, boolean>;
  subscription: {
    plan_code: string;
    period: "monthly" | "yearly";
    status: "trialing" | "active" | "past_due" | "expired" | "canceled";
    trial_ends_at: string | null;
    current_period_end: string | null;
    granted_by_admin: boolean;
    updated_at?: string;
  };
  created_at: string;
}

export interface MembershipRec {
  id: string;
  org_id: string;
  user_id: string;
  role: "owner" | "manager" | "operator";
  active: boolean;
  created_at: string;
}

export interface ShopRec {
  id: string;
  org_id: string;
  slug: string;
  name: string;
  city: string;
  address: string;
  accepting_orders: boolean;
  pricing: ShopPricing;
  paper_stock?: Record<string, { sheets: number; set_at: string }>;
  paper_alert_pct?: number;
  printer_rules?: Array<{ id: string; service: "print" | "any"; paper_size: string; color: "bw" | "color" | "any"; printer_id: string }>;
  allow_print_before_payment?: boolean;
  studio_branding?: Record<string, any>;
  studio_pricing?: { categories: Record<string, any> };
  created_at: string;
}

export interface DocRec {
  id: string;
  org_id: string;
  shop_id: string;
  order_id: string | null;
  filename: string;
  kind: "pdf" | "png" | "jpg";
  page_count: number;
  size_bytes: number;
  storage_key: string;
  token_hash: string;
  status: "uploaded" | "attached" | "purged";
  source?: "upload" | "ai" | "scan" | "studio";
  ai_template?: string;
  studio_design_id?: string;
  created_at: string;
  purged_at?: string;
}

export interface OrderRec {
  id: string;
  code: string;
  active_code?: string;
  org_id: string;
  shop_id: string;
  shop_name: string;
  shop_slug: string;
  service?: "print" | "copy" | "scan";
  delivery_token?: string | null;
  scan_downloaded_at?: string | null;
  customer_name: string;
  customer_phone: string;
  customer_email: string | null;
  notify: boolean;
  public_origin?: string;
  phone_digits: string;
  note: string;
  lines: any[];
  total_cents: number;
  currency: "EUR";
  total_ht_cents: number | null;
  vat_cents: number | null;
  vat_rate_bp: number | null;
  discount_cents: number;
  promo_code: string | null;
  status: "pending" | "printing" | "ready" | "picked_up" | "delivered" | "cancelled";
  payment_status: "unpaid" | "paid_counter" | "paid_online";
  payment_method: string | null;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
  history: Array<{ status: string; at: string; by: string }>;
  purged_at?: string | null;
  resend_requested_at?: string | null;
  copy_job?: any;
  printer_plan?: string;
  source?: string;
}

export interface PaymentRec {
  id: string;
  org_id: string;
  shop_id: string;
  order_id: string;
  amount_cents: number;
  currency: "EUR";
  method: "cash" | "card_terminal" | "bank_transfer";
  source: "counter";
  recorded_by: string;
  created_at: string;
}

export interface PlanRec {
  code: string;
  name: string;
  description: string;
  sort: number;
  prices_ht: { monthly: number | null; yearly: number | null };
  max_shops: number;
  max_staff: number;
  active: boolean;
  features: string[];
}

export interface PlatformSettingsRec {
  _key: string;
  shop_vat_rate_bp: number;
  subscription_vat_rate_bp: number;
  trial_days: number;
  grace_days: number;
  company_name: string;
  company_address: string;
  company_siret: string;
  company_vat_number: string;
  company_email: string;
  superadmin_locked?: boolean;
  superadmin_locked_at?: string | null;
}

export interface AgentReleaseRec {
  _key: string;
  url: string;
  external_url: string;
  file_key: string;
  filename: string;
  sha256: string;
  size_bytes: number;
  version: string;
  notes: string;
  updated_at: string | null;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function sha256(val: string): string {
  return crypto.createHash("sha256").update(val).digest("hex");
}

export function newSecretToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try {
    return await bcrypt.compare(password, hash);
  } catch {
    return false;
  }
}

export function createSessionToken(userId: string, sessionVersion = 0): string {
  return jwt.sign({ sub: userId, typ: "session", sv: sessionVersion }, getJwtSecret(), {
    algorithm: "HS256",
    expiresIn: "30d",
  });
}

export function decodeSessionToken(token: string): { userId: string; sv: number } | null {
  try {
    const payload = jwt.verify(token, getJwtSecret(), { algorithms: ["HS256"] }) as jwt.JwtPayload;
    if (payload.typ !== "session" || !payload.sub) return null;
    return { userId: String(payload.sub), sv: Number(payload.sv || 0) };
  } catch {
    return null;
  }
}

export function signFileLink(docId: string, ttlSeconds = 300): { exp: number; sig: string } {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = crypto.createHmac("sha256", getJwtSecret()).update(`file:${docId}:${exp}`).digest("hex");
  return { exp, sig };
}

export function verifyFileLink(docId: string, exp: number, sig: string): boolean {
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const expected = crypto.createHmac("sha256", getJwtSecret()).update(`file:${docId}:${exp}`).digest("hex");
  try {
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(sig, "utf8");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export async function getPlatformSettings(): Promise<PlatformSettingsRec> {
  const doc = await col<PlatformSettingsRec>("platform_settings").findOne({ _key: "default" }, { projection: { _id: 0 } });
  if (doc) return doc;
  return {
    _key: "default",
    shop_vat_rate_bp: 2000,
    subscription_vat_rate_bp: 2000,
    trial_days: 14,
    grace_days: 7,
    company_name: "PrintDrop",
    company_address: "",
    company_siret: "",
    company_vat_number: "",
    company_email: "",
    superadmin_locked: false,
    superadmin_locked_at: null,
  };
}

export async function getAgentRelease(): Promise<AgentReleaseRec> {
  const doc = await col<AgentReleaseRec>("agent_release").findOne({ _key: "default" }, { projection: { _id: 0 } });
  if (doc) return doc;
  return {
    _key: "default",
    url: (process.env.AGENT_DOWNLOAD_URL || "").trim(),
    external_url: (process.env.AGENT_DOWNLOAD_URL || "").trim(),
    file_key: "",
    filename: "PrintDrop-Setup-0.5.1.exe",
    sha256: "",
    size_bytes: 0,
    version: (process.env.AGENT_VERSION || "0.5.1").trim(),
    notes: "Agent Windows PrintDrop — impression directe et numérisation WIA.",
    updated_at: null,
  };
}

export async function getPlans(): Promise<PlanRec[]> {
  return col<PlanRec>("plans").find({}, { projection: { _id: 0 } }).sort({ sort: 1 }).toArray();
}

// ---------- Auth & Tenant helpers ----------
export interface Principal {
  user_id: string;
  email: string;
  name: string;
  platform_role: string | null;
  org_id: string | null;
  org_status: string | null;
  tenant_role: "owner" | "manager" | "operator" | null;
}

export async function loadPrincipal(userId: string, sv?: number): Promise<Principal | null> {
  const user = await col<UserRec>("users").findOne({ id: userId, active: true });
  if (!user) return null;
  if (sv !== undefined && (user.session_version || 0) !== sv) return null;
  const p: Principal = {
    user_id: user.id,
    email: user.email,
    name: user.name,
    platform_role: user.platform_role,
    org_id: null,
    org_status: null,
    tenant_role: null,
  };
  const m = await col<MembershipRec>("memberships").findOne({ user_id: user.id, active: true });
  if (m) {
    const org = await col<OrgRec>("organizations").findOne({ id: m.org_id });
    if (org) {
      p.org_id = org.id;
      p.org_status = org.status;
      p.tenant_role = m.role;
    }
  }
  return p;
}

export async function getPrincipalFromReq(req: Request): Promise<Principal | null> {
  const token = req.cookies?.[COOKIE_NAME];
  if (!token) return null;
  const decoded = decodeSessionToken(token);
  if (!decoded) return null;
  return loadPrincipal(decoded.userId, decoded.sv);
}

export async function setSessionCookie(req: Request, res: Response, userId: string, sessionVersion?: number): Promise<void> {
  let sv = sessionVersion;
  if (sv === undefined) {
    const user = await col<UserRec>("users").findOne({ id: userId }, { projection: { session_version: 1 } });
    sv = user?.session_version || 0;
  }
  const token = createSessionToken(userId, sv);
  const isHttps = isHttpsReq(req);
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? "none" : "lax",
    maxAge: COOKIE_MAX_AGE_MS,
    path: "/",
  });
  ensureCsrfCookie(req, res);
}

export function clearSessionCookie(req: Request, res: Response): void {
  const isHttps = isHttpsReq(req);
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? "none" : "lax",
    path: "/",
  });
}

export function requireTenant(perm: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const p = await getPrincipalFromReq(req);
      if (!p) return res.status(401).json({ detail: "Authentification requise" });
      if (!p.org_id || !p.tenant_role) {
        return res.status(403).json({ detail: "Accès réservé aux membres d'une entreprise" });
      }
      if (p.org_status !== "active") {
        return res.status(403).json({ detail: "Organisation suspendue — contactez PrintDrop" });
      }
      const perms = ROLE_PERMS[p.tenant_role] || [];
      if (!perms.includes(perm)) {
        await audit("authz.denied", { principal: p, outcome: "deny", details: { perm } });
        return res.status(403).json({ detail: "Permission insuffisante" });
      }
      (req as any).principal = p;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

export function requirePlatform(perm: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const p = await getPrincipalFromReq(req);
      if (!p) return res.status(401).json({ detail: "Authentification requise" });
      const perms = PLATFORM_PERMS[p.platform_role || ""] || [];
      if (!perms.includes(perm)) {
        await audit("authz.denied", { principal: p, orgId: null, outcome: "deny", details: { perm } });
        return res.status(403).json({ detail: "Accès réservé au super-administrateur" });
      }
      (req as any).principal = p;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

export async function audit(
  action: string,
  opts: {
    principal?: Principal | null;
    orgId?: string | null;
    resourceType?: string;
    resourceId?: string;
    outcome?: string;
    details?: Record<string, any>;
    actor?: string;
  } = {},
): Promise<void> {
  try {
    await col("audit_logs").insertOne({
      id: crypto.randomUUID(),
      at: nowIso(),
      org_id: opts.orgId !== undefined ? opts.orgId : opts.principal?.org_id ?? null,
      actor_id: opts.principal?.user_id ?? null,
      actor_email: opts.principal?.email ?? opts.actor ?? "client-public",
      action,
      resource_type: opts.resourceType || "",
      resource_id: opts.resourceId || "",
      outcome: opts.outcome || "allow",
      details: opts.details || {},
    });
  } catch (err) {
    console.error("[PrintDrop Audit] Failed to write audit entry:", err);
  }
}

export function effectiveStatus(sub: OrgRec["subscription"], graceDays: number): OrgRec["subscription"]["status"] {
  const now = Date.now();
  if (sub.status === "canceled") return "canceled";
  if (sub.status === "trialing") {
    const end = sub.trial_ends_at ? Date.parse(sub.trial_ends_at) : 0;
    return end && now < end ? "trialing" : "expired";
  }
  const end = sub.current_period_end ? Date.parse(sub.current_period_end) : 0;
  if (!end) return "expired";
  if (now < end) return "active";
  return now < end + graceDays * 86400 * 1000 ? "past_due" : "expired";
}

export function subscriptionViewFromData(org: OrgRec, graceDays: number, plans: PlanRec[]) {
  const sub = org.subscription;
  if (!sub) return null;
  const status = effectiveStatus(sub, graceDays);
  const plan = plans.find((pl) => pl.code === sub.plan_code);
  const endIso = status === "trialing" ? sub.trial_ends_at : sub.current_period_end;
  const daysLeft =
    endIso && (status === "trialing" || status === "active")
      ? Math.max(0, Math.floor((Date.parse(endIso) - Date.now()) / 86400000))
      : null;
  return {
    plan_code: sub.plan_code,
    plan_name: plan?.name || sub.plan_code,
    period: sub.period || "monthly",
    status,
    trial_ends_at: sub.trial_ends_at,
    current_period_end: sub.current_period_end,
    granted_by_admin: Boolean(sub.granted_by_admin),
    days_left: daysLeft,
  };
}

export async function subscriptionView(org: OrgRec) {
  const [settings, plans] = await Promise.all([getPlatformSettings(), getPlans()]);
  return subscriptionViewFromData(org, settings.grace_days, plans);
}

export async function orgCanTakeOrders(orgId: string): Promise<boolean> {
  const [org, settings] = await Promise.all([
    col<OrgRec>("organizations").findOne({ id: orgId }),
    getPlatformSettings(),
  ]);
  if (!org || !org.subscription) return true;
  const st = effectiveStatus(org.subscription, settings.grace_days);
  return st === "trialing" || st === "active" || st === "past_due";
}

export async function orgPrinterLabel(orgId: string): Promise<string> {
  const org = await col<OrgRec>("organizations").findOne({ id: orgId });
  if (!org) return "";
  const code = org.subscription?.plan_code || org.plan;
  const plan = await col<PlanRec>("plans").findOne({ code });
  return plan ? `PRINTER ${plan.max_shops}` : "";
}

export function planOut(plan: PlanRec, vatBp: number) {
  const prices_ttc = {
    monthly: plan.prices_ht.monthly === null ? null : plan.prices_ht.monthly + Math.round((plan.prices_ht.monthly * vatBp) / 10000),
    yearly: plan.prices_ht.yearly === null ? null : plan.prices_ht.yearly + Math.round((plan.prices_ht.yearly * vatBp) / 10000),
  };
  return { ...plan, vat_rate_bp: vatBp, prices_ttc };
}

export async function buildMe(p: Principal) {
  let org: any = null;
  let shops: ShopRec[] = [];
  let printerPlan = "";
  const perms = new Set<string>(PLATFORM_PERMS[p.platform_role || ""] || []);

  if (p.org_id) {
    const orgDoc = await col<OrgRec>("organizations").findOne({ id: p.org_id }, { projection: { _id: 0 } });
    if (orgDoc) {
      const [sub, label] = await Promise.all([subscriptionView(orgDoc), orgPrinterLabel(p.org_id)]);
      org = { ...orgDoc, subscription: sub };
      printerPlan = label;
      if (p.org_status === "active") {
        for (const perm of ROLE_PERMS[p.tenant_role || ""] || []) perms.add(perm);
        shops = await col<ShopRec>("shops").find({ org_id: p.org_id }, { projection: { _id: 0 } }).toArray();
      }
    }
  }
  return {
    user: { id: p.user_id, email: p.email, name: p.name },
    platform_role: p.platform_role,
    org,
    role: org ? p.tenant_role : null,
    permissions: Array.from(perms).sort(),
    shops,
    printer_plan: printerPlan,
  };
}

export function slugify(text: string): string {
  return (
    text
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase()
      .slice(0, 40) || "boutique"
  );
}

export async function uniqueSlug(name: string): Promise<string> {
  const base = slugify(name);
  while (true) {
    const slug = `${base}-${crypto.randomBytes(2).toString("hex")}`;
    const existing = await col("shops").findOne({ slug }, { projection: { _id: 1 } });
    if (!existing) return slug;
  }
}

export async function newPickupCode(): Promise<string> {
  const activeStatuses = ["pending", "printing", "ready"];
  for (let i = 0; i < 200; i++) {
    const code = String(1000 + crypto.randomInt(9000));
    const collision = await col("orders").findOne({ code, status: { $in: activeStatuses } }, { projection: { _id: 1 } });
    if (!collision) return code;
  }
  return String(1000 + crypto.randomInt(9000));
}

export async function purgeOrder(orderId: string): Promise<void> {
  const order = await col<OrderRec>("orders").findOne({ id: orderId });
  if (!order) return;
  const now = nowIso();
  const docs = await col<DocRec>("documents").find({ order_id: orderId }).toArray();
  for (const doc of docs) {
    if (doc.storage_key) {
      await deleteFileBlob(doc.storage_key).catch(() => undefined);
    }
    await col<DocRec>("documents").updateOne(
      { id: doc.id },
      { $set: { status: "purged", storage_key: "", purged_at: now } },
    );
  }
  await col<OrderRec>("orders").updateOne(
    { id: orderId },
    { $set: { purged_at: now }, $unset: { active_code: "" } },
  );
}

export function isOnline(lastSeenAt?: string | null): boolean {
  if (!lastSeenAt) return false;
  return Date.now() - Date.parse(lastSeenAt) < AGENT_ONLINE_SECONDS * 1000;
}

export async function paperLevels(orgId: string, shop: ShopRec) {
  const stock = shop.paper_stock || {};
  const alertPct = shop.paper_alert_pct ?? 80;
  const activeSizes = PAPER_SIZES.filter((size) => Boolean(stock[size]));
  if (activeSizes.length === 0) return [];

  const minSetAt = activeSizes
    .map((sz) => stock[sz]?.set_at || "")
    .filter(Boolean)
    .sort()[0];

  const orders = await col<OrderRec>("orders")
    .find(
      {
        org_id: orgId,
        shop_id: shop.id,
        status: { $ne: "cancelled" },
        ...(minSetAt ? { created_at: { $gte: minSetAt } } : {}),
      },
      { projection: { created_at: 1, lines: 1 } },
    )
    .toArray();

  const levels: any[] = [];
  for (const size of activeSizes) {
    const entry = stock[size]!;
    const setAtMs = Date.parse(entry.set_at);
    let used = 0;
    for (const o of orders) {
      if (Date.parse(o.created_at) < setAtMs) continue;
      for (const line of o.lines || []) {
        if ((line.kind === "print" && line.options?.paper_size === size) || (size === "A4" && line.kind === "photocopy")) {
          used += Number(line.sheets || 0);
        }
      }
    }
    const pct = entry.sheets ? Math.round((used * 100) / entry.sheets) : 100;
    levels.push({
      paper_size: size,
      stock_sheets: entry.sheets,
      used_sheets: used,
      remaining_sheets: Math.max(entry.sheets - used, 0),
      pct_used: Math.min(pct, 100),
      set_at: entry.set_at,
      level: used >= entry.sheets ? "out" : pct >= alertPct ? "low" : "ok",
    });
  }
  return levels;
}

export function requestOrigin(req: Request): string {
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "http").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost:3000").split(",")[0].trim();
  return `${proto}://${host}`;
}
