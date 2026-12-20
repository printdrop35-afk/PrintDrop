import crypto from "node:crypto";
import { Router, type Request } from "express";
import multer from "multer";
import { PDFDocument } from "pdf-lib";
import { getAppTz } from "../config.js";
import { col } from "../db.js";
import { asyncHandler } from "../middleware/security.js";
import { deleteFileBlob, fileBlobExists, readFileBlob, sanitizeFilename, saveFileBlob } from "../storage.js";
import {
  audit,
  getAgentRelease,
  getPlans,
  getPlatformSettings,
  hashPassword,
  isOnline,
  newPickupCode,
  newSecretToken,
  nowIso,
  orgPrinterLabel,
  paperLevels,
  planOut,
  purgeOrder,
  requestOrigin,
  requireTenant,
  ROLE_RANK,
  sha256,
  signFileLink,
  subscriptionView,
  uniqueSlug,
  type DocRec,
  type MembershipRec,
  type OrderRec,
  type OrgRec,
  type PaymentRec,
  type PlanRec,
  type Principal,
  type ShopRec,
  type UserRec,
} from "../store.js";
import {
  defaultPricing,
  finalizeQuote,
  PAPER_LABELS,
  PAPER_SIZES,
  pricePrint,
  priceServices,
  SERVICE_CATEGORIES,
  UNIT_LABELS,
  type ShopPricing,
} from "../pricing.js";
import { detectFileKind, extractPdfPages, renderQrPosterPdf } from "../studio.js";

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

const MEDIA_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
};

const VALID_TRANSITIONS: Record<string, Set<string>> = {
  pending: new Set(["printing", "ready", "cancelled"]),
  printing: new Set(["ready", "cancelled"]),
  ready: new Set(["picked_up", "cancelled"]),
  picked_up: new Set(),
  delivered: new Set(),
  cancelled: new Set(),
};

function pOf(req: Request): Principal {
  return (req as any).principal as Principal;
}

async function shopForOrg(orgId: string, shopId: string | string[]): Promise<ShopRec | null> {
  const id = Array.isArray(shopId) ? shopId[0] : shopId;
  return col<ShopRec>("shops").findOne({ id, org_id: orgId }, { projection: { _id: 0 } });
}

async function orderForOrg(orgId: string, orderId: string | string[]): Promise<OrderRec | null> {
  const id = Array.isArray(orderId) ? orderId[0] : orderId;
  return col<OrderRec>("orders").findOne({ id, org_id: orgId }, { projection: { _id: 0 } });
}

function parisDay(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: getAppTz(),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function parisHour(iso: string): number {
  const h = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: getAppTz(),
      hour: "2-digit",
      hour12: false,
    }).format(new Date(iso)),
  );
  return Number.isFinite(h) ? h % 24 : 0;
}

async function sanitizeOrder(o: OrderRec) {
  return {
    ...o,
    printer_plan: o.printer_plan || (await orgPrinterLabel(o.org_id)),
  };
}

// ============================================================================
// SHOPS, PRICING, ORDERS, STAFF, AUDIT, ORG PROFILE
// ============================================================================
router.get(
  "/shops",
  requireTenant("shop:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shops = await col<ShopRec>("shops").find({ org_id: p.org_id! }, { projection: { _id: 0 } }).toArray();
    res.json(shops);
  }),
);

router.post(
  "/shops",
  requireTenant("shop:create"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const { name, city, address = "" } = req.body || {};
    if (!name || !city) return res.status(422).json({ detail: "Nom et ville requis" });

    const org = await col<OrgRec>("organizations").findOne({ id: p.org_id! });
    const planCode = org?.subscription?.plan_code || org?.plan || "starter";
    const [plan, existingCount] = await Promise.all([
      col<PlanRec>("plans").findOne({ code: planCode }),
      col("shops").countDocuments({ org_id: p.org_id! }),
    ]);
    if (plan && existingCount >= plan.max_shops) {
      return res.status(409).json({ detail: `Votre offre (${plan.name}) autorise au maximum ${plan.max_shops} boutique(s)` });
    }

    const shop: ShopRec = {
      id: crypto.randomUUID(),
      org_id: p.org_id!,
      slug: await uniqueSlug(String(name)),
      name: String(name).trim(),
      city: String(city).trim(),
      address: String(address || "").trim(),
      accepting_orders: true,
      pricing: defaultPricing(),
      paper_stock: {},
      paper_alert_pct: 80,
      printer_rules: [],
      allow_print_before_payment: true,
      created_at: nowIso(),
    };
    await col<ShopRec>("shops").insertOne({ ...shop });
    await audit("shop.create", { principal: p, resourceType: "shop", resourceId: shop.id, details: { name: shop.name } });
    res.json(shop);
  }),
);

router.patch(
  "/shops/:shopId",
  requireTenant("shop:edit"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const { name, city, address, accepting_orders } = req.body || {};
    if (name !== undefined) shop.name = String(name).trim() || shop.name;
    if (city !== undefined) shop.city = String(city).trim() || shop.city;
    if (address !== undefined) shop.address = String(address).trim();
    if (accepting_orders !== undefined) shop.accepting_orders = Boolean(accepting_orders);
    await col<ShopRec>("shops").updateOne(
      { id: shop.id, org_id: p.org_id! },
      { $set: { name: shop.name, city: shop.city, address: shop.address, accepting_orders: shop.accepting_orders } },
    );
    await audit("shop.update", { principal: p, resourceType: "shop", resourceId: shop.id });
    res.json(shop);
  }),
);

router.put(
  "/shops/:shopId/pricing",
  requireTenant("pricing:edit"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const pricing = req.body as ShopPricing;
    if (!pricing || !pricing.print) return res.status(422).json({ detail: "Tarifs invalides" });
    if (Array.isArray(pricing.services)) {
      pricing.services = pricing.services.map((s) => ({ ...s, id: s.id || crypto.randomUUID() }));
    }
    if (Array.isArray(pricing.rules)) {
      pricing.rules = pricing.rules.map((r) => ({ ...r, id: r.id || crypto.randomUUID() }));
    }
    if (Array.isArray(pricing.discounts)) {
      pricing.discounts = pricing.discounts.map((d) => ({ ...d, id: d.id || crypto.randomUUID() }));
    }
    shop.pricing = pricing;
    await col<ShopRec>("shops").updateOne({ id: shop.id, org_id: p.org_id! }, { $set: { pricing } });
    await audit("pricing.update", { principal: p, resourceType: "shop", resourceId: shop.id });
    res.json(shop);
  }),
);

router.get(
  "/shops/:shopId/pricing/export",
  requireTenant("shop:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const pr = shop.pricing;
    const rows: string[][] = [["Catégorie", "Libellé", "Unité", "N&B (€)", "Couleur (€)", "Prix (€)", "Actif"]];
    const eur = (c?: number | null) => (c == null ? "" : (c / 100).toFixed(2).replace(".", ","));
    for (const sz of PAPER_SIZES) {
      const cp = pr.print[sz];
      if (cp) rows.push(["Impression", PAPER_LABELS[sz] || sz, "page", eur(cp.bw), eur(cp.color), "", cp.active ? "oui" : "non"]);
    }
    rows.push(["Photocopie", "Photocopie A4", "page", eur(pr.photocopy.bw), eur(pr.photocopy.color), "", pr.photocopy.active ? "oui" : "non"]);
    rows.push(["Numérisation", "Scan N&B", "page", "", "", eur(pr.scan_cents), "oui"]);
    rows.push(["Numérisation", "Scan Couleur", "page", "", "", eur(pr.scan_color_cents ?? pr.scan_cents), "oui"]);
    rows.push(["Minimum", "Minimum de commande", "commande", "", "", eur(pr.min_order_cents), "oui"]);
    for (const s of pr.services || []) {
      rows.push([
        SERVICE_CATEGORIES[s.category] || s.category,
        s.name,
        UNIT_LABELS[s.unit] || s.unit,
        "",
        "",
        eur(s.price_cents),
        s.active ? "oui" : "non",
      ]);
    }
    const csv = "\uFEFF" + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";")).join("\r\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="tarifs-${shop.slug}.csv"`);
    res.send(csv);
  }),
);

router.post(
  "/shops/:shopId/pricing/copy-from/:sourceId",
  requireTenant("pricing:edit"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const [target, src] = await Promise.all([
      shopForOrg(p.org_id!, req.params.shopId),
      shopForOrg(p.org_id!, req.params.sourceId),
    ]);
    if (!target || !src) return res.status(404).json({ detail: "Boutique introuvable" });
    target.pricing = JSON.parse(JSON.stringify(src.pricing));
    await col<ShopRec>("shops").updateOne({ id: target.id, org_id: p.org_id! }, { $set: { pricing: target.pricing } });
    await audit("pricing.copy", { principal: p, resourceType: "shop", resourceId: target.id, details: { from: src.id } });
    res.json(target);
  }),
);

router.get(
  "/shops/:shopId/qr-poster.pdf",
  requireTenant("shop:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const portalUrl = `${requestOrigin(req)}/s/${shop.slug}`;
    const bytes = await renderQrPosterPdf(shop.name, portalUrl);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="affiche-${shop.slug}.pdf"`);
    res.send(Buffer.from(bytes));
  }),
);

router.get(
  "/shops/:shopId/stats",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const today = parisDay();
    const [shopOrders, shopPayments] = await Promise.all([
      col<OrderRec>("orders").find({ org_id: p.org_id!, shop_id: shop.id }, { projection: { status: 1, payment_status: 1, total_cents: 1, created_at: 1 } }).toArray(),
      col<PaymentRec>("payments").find({ org_id: p.org_id!, shop_id: shop.id }, { projection: { amount_cents: 1, created_at: 1 } }).toArray(),
    ]);

    let orders_today = 0;
    let pending = 0;
    let printing = 0;
    let ready = 0;
    let unpaid_cents = 0;
    for (const o of shopOrders) {
      if (parisDay(new Date(o.created_at)) === today) orders_today++;
      if (o.status === "pending") pending++;
      if (o.status === "printing") printing++;
      if (o.status === "ready") ready++;
      if (o.status !== "cancelled" && o.payment_status === "unpaid") unpaid_cents += Number(o.total_cents || 0);
    }
    const revenue_today_cents = shopPayments
      .filter((pm) => parisDay(new Date(pm.created_at)) === today)
      .reduce((acc, pm) => acc + Number(pm.amount_cents || 0), 0);
    res.json({ orders_today, pending, printing, ready, revenue_today_cents, unpaid_cents });
  }),
);

router.get(
  "/shops/:shopId/orders",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const statusParam = req.query.status ? String(req.query.status) : null;
    const filter: Record<string, any> = { org_id: p.org_id!, shop_id: shop.id };
    if (statusParam === "active") {
      filter.status = { $in: ["pending", "printing", "ready"] };
    } else if (statusParam) {
      filter.status = statusParam;
    }
    const rows = await col<OrderRec>("orders").find(filter, { projection: { _id: 0 } }).sort({ created_at: -1 }).limit(200).toArray();
    const label = await orgPrinterLabel(p.org_id!);
    res.json(rows.map((o) => ({ ...o, printer_plan: o.printer_plan || label })));
  }),
);

router.get(
  "/shops/:shopId/orders/by-code/:code",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const cleanCode = String(req.params.code || "").trim().toUpperCase();
    const activeStatuses: Array<OrderRec["status"]> = ["pending", "printing", "ready"];
    const order =
      (await col<OrderRec>("orders").findOne(
        { org_id: p.org_id!, shop_id: shop.id, code: cleanCode, status: { $in: activeStatuses } },
        { projection: { _id: 0 } },
      )) ||
      (await col<OrderRec>("orders").findOne(
        { org_id: p.org_id!, shop_id: shop.id, code: cleanCode },
        { sort: { created_at: -1 }, projection: { _id: 0 } },
      ));
    if (!order) return res.status(404).json({ detail: "Aucune commande trouvée avec ce code" });
    res.json(await sanitizeOrder(order));
  }),
);

router.get(
  "/orders/:orderId",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const order = await orderForOrg(p.org_id!, req.params.orderId);
    if (!order) return res.status(404).json({ detail: "Commande introuvable" });
    res.json(await sanitizeOrder(order));
  }),
);

router.post(
  "/orders/:orderId/status",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const order = await orderForOrg(p.org_id!, req.params.orderId);
    if (!order) return res.status(404).json({ detail: "Commande introuvable" });
    const { status, confirm_code = "" } = req.body || {};
    const allowed = VALID_TRANSITIONS[order.status];
    if (!allowed || !allowed.has(status)) {
      return res.status(409).json({ detail: `Transition impossible depuis « ${order.status} »` });
    }
    if (status === "picked_up") {
      if (order.payment_status === "unpaid") {
        return res.status(409).json({ detail: "Encaissez la commande avant de la remettre au client" });
      }
      if (confirm_code && String(confirm_code).trim().toUpperCase() !== order.code) {
        return res.status(422).json({ detail: "Code de retrait incorrect" });
      }
    }
    const now = nowIso();
    const event = { status, at: now, by: p.name };
    await col<OrderRec>("orders").updateOne(
      { id: order.id, org_id: p.org_id! },
      { $set: { status, updated_at: now }, $push: { history: event } as any },
    );
    order.status = status;
    order.updated_at = now;
    order.history.push(event);
    if (status === "picked_up" || status === "cancelled") {
      await purgeOrder(order.id);
      order.purged_at = now;
    }
    await audit("order.status", { principal: p, resourceType: "order", resourceId: order.id, details: { status } });
    res.json(await sanitizeOrder(order));
  }),
);

router.post(
  "/orders/:orderId/pay",
  requireTenant("orders:pay"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const order = await orderForOrg(p.org_id!, req.params.orderId);
    if (!order) return res.status(404).json({ detail: "Commande introuvable" });
    if (order.status === "cancelled") return res.status(409).json({ detail: "Commande annulée" });
    if (order.payment_status !== "unpaid") return res.status(409).json({ detail: "Commande déjà payée" });

    const rawMethod = req.body?.method;
    const method: "cash" | "card_terminal" | "bank_transfer" =
      rawMethod === "card_terminal" ? "card_terminal" : rawMethod === "bank_transfer" ? "bank_transfer" : "cash";
    const now = nowIso();

    const lockRes = await col<OrderRec>("orders").updateOne(
      { id: order.id, org_id: p.org_id!, payment_status: "unpaid", status: { $ne: "cancelled" } },
      { $set: { payment_status: "paid_counter", payment_method: method, paid_at: now, updated_at: now } },
    );
    if (lockRes.modifiedCount === 0) {
      return res.status(409).json({ detail: "Commande déjà payée ou annulée" });
    }

    order.payment_status = "paid_counter";
    order.payment_method = method;
    order.paid_at = now;
    order.updated_at = now;

    await col<PaymentRec>("payments").insertOne({
      id: crypto.randomUUID(),
      org_id: order.org_id,
      shop_id: order.shop_id,
      order_id: order.id,
      amount_cents: order.total_cents,
      currency: "EUR",
      method,
      source: "counter",
      recorded_by: p.user_id,
      created_at: now,
    });

    await audit("order.pay", {
      principal: p,
      resourceType: "order",
      resourceId: order.id,
      details: { method, amount_cents: order.total_cents },
    });
    res.json(await sanitizeOrder(order));
  }),
);

router.get(
  "/orders/:orderId/documents/health",
  requireTenant("documents:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const order = await orderForOrg(p.org_id!, req.params.orderId);
    if (!order) return res.status(404).json({ detail: "Commande introuvable" });
    const docIds = (order.lines || [])
      .filter((l: any) => l.kind === "print" && l.document_id)
      .map((l: any) => String(l.document_id));
    const docs = docIds.length
      ? await col<DocRec>("documents").find({ id: { $in: docIds }, org_id: p.org_id! }).toArray()
      : [];
    const docById = new Map(docs.map((d) => [d.id, d]));
    const documents = await Promise.all(
      docIds.map(async (docId: string) => {
        const doc = docById.get(docId);
        const available = Boolean(doc && doc.status !== "purged" && doc.storage_key && (await fileBlobExists(doc.storage_key)));
        return { document_id: docId, available };
      }),
    );
    res.json({ documents, resend_requested_at: order.resend_requested_at || null });
  }),
);

router.post(
  "/orders/:orderId/request-resend",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const order = await orderForOrg(p.org_id!, req.params.orderId);
    if (!order) return res.status(404).json({ detail: "Commande introuvable" });
    const now = nowIso();
    await col<OrderRec>("orders").updateOne({ id: order.id, org_id: p.org_id! }, { $set: { resend_requested_at: now } });
    await audit("order.request_resend", { principal: p, resourceType: "order", resourceId: order.id });
    res.json({
      sent_email: false,
      sent_sms: false,
      upload_url: `${requestOrigin(req)}/s/${order.shop_slug}`,
      resend_requested_at: now,
    });
  }),
);

router.post(
  "/orders/:orderId/documents/:docId/link",
  requireTenant("documents:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const order = await orderForOrg(p.org_id!, req.params.orderId);
    if (!order) return res.status(404).json({ detail: "Commande introuvable" });
    const doc = await col<DocRec>("documents").findOne({ id: req.params.docId, org_id: p.org_id!, order_id: order.id });
    if (!doc || doc.status === "purged" || !doc.storage_key) {
      return res.status(410).json({ detail: "Document indisponible" });
    }
    const { exp, sig } = signFileLink(doc.id, 300);
    await audit("document.link", { principal: p, resourceType: "document", resourceId: doc.id });
    res.json({ url: `/api/files/${doc.id}?exp=${exp}&sig=${sig}`, expires_at: exp });
  }),
);

router.get(
  "/orders/:orderId/documents/:docId/file",
  requireTenant("documents:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const order = await orderForOrg(p.org_id!, req.params.orderId);
    if (!order) return res.status(404).json({ detail: "Commande introuvable" });
    const doc = await col<DocRec>("documents").findOne({ id: req.params.docId, org_id: p.org_id!, order_id: order.id });
    if (!doc) return res.status(404).json({ detail: "Document introuvable" });
    if (doc.status === "purged" || !doc.storage_key) {
      return res.status(410).json({ detail: "Document supprimé après le retrait de la commande" });
    }
    const raw = await readFileBlob(doc.storage_key);
    if (!raw) return res.status(404).json({ detail: "Fichier introuvable" });

    const variant = String(req.query.variant || "original");
    const disposition = req.query.disposition === "inline" ? "inline" : "attachment";
    let payload: Buffer = raw;
    let filename = doc.filename;
    let contentType = MEDIA_TYPES[doc.kind] || "application/octet-stream";

    if (variant === "print" && doc.kind === "pdf") {
      const line = (order.lines || []).find((l: any) => l.document_id === doc.id);
      const pages: number[] | null = line?.selected_pages || null;
      if (pages && pages.length && pages.length < doc.page_count) {
        const sliced = await extractPdfPages(raw, pages);
        payload = Buffer.from(sliced);
        filename = filename.replace(/\.pdf$/i, "") + "-impression.pdf";
      }
      contentType = "application/pdf";
    }

    await audit("document.download", { principal: p, resourceType: "document", resourceId: doc.id, details: { variant, disposition } });
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", `${disposition}; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.setHeader("Cache-Control", "no-store");
    res.send(payload);
  }),
);

router.get(
  "/staff",
  requireTenant("staff:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const mems = await col<MembershipRec>("memberships").find({ org_id: p.org_id! }, { projection: { _id: 0 } }).toArray();
    const userIds = mems.map((m) => m.user_id);
    const users = userIds.length
      ? await col<UserRec>("users").find({ id: { $in: userIds } }, { projection: { _id: 0 } }).toArray()
      : [];
    const userById = new Map(users.map((u) => [u.id, u]));
    const out = mems
      .map((m) => {
        const u = userById.get(m.user_id);
        if (!u) return null;
        return {
          membership_id: m.id,
          user_id: u.id,
          name: u.name,
          email: u.email,
          role: m.role,
          active: m.active && u.active,
          created_at: m.created_at,
        };
      })
      .filter(Boolean);
    res.json(out);
  }),
);

router.post(
  "/staff",
  requireTenant("staff:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const { name, email, password, role } = req.body || {};
    if (!name || !email || !password || !["manager", "operator"].includes(role)) {
      return res.status(422).json({ detail: "Champs invalides" });
    }
    const cleanEmail = String(email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(422).json({ detail: "Adresse e-mail invalide" });
    }
    if (await col<UserRec>("users").findOne({ email: cleanEmail }, { projection: { _id: 1 } })) {
      return res.status(409).json({ detail: "Un compte existe déjà avec cet email" });
    }
    if (String(password).length < 8) {
      return res.status(422).json({ detail: "Mot de passe : 8 caractères minimum" });
    }

    const org = await col<OrgRec>("organizations").findOne({ id: p.org_id! });
    const planCode = org?.subscription?.plan_code || org?.plan || "starter";
    const [plan, activeCount] = await Promise.all([
      col<PlanRec>("plans").findOne({ code: planCode }),
      col("memberships").countDocuments({ org_id: p.org_id!, active: true }),
    ]);
    if (plan && activeCount >= plan.max_staff) {
      return res.status(409).json({ detail: `Votre offre (${plan.name}) autorise au maximum ${plan.max_staff} comptes` });
    }

    const now = nowIso();
    const userId = crypto.randomUUID();
    const memId = crypto.randomUUID();
    const passwordHash = await hashPassword(String(password));

    await col<UserRec>("users").insertOne({
      id: userId,
      email: cleanEmail,
      name: String(name).trim(),
      password_hash: passwordHash,
      platform_role: null,
      active: true,
      session_version: 0,
      created_at: now,
    });
    await col<MembershipRec>("memberships").insertOne({
      id: memId,
      org_id: p.org_id!,
      user_id: userId,
      role,
      active: true,
      created_at: now,
    });

    await audit("staff.create", { principal: p, resourceType: "user", resourceId: userId, details: { email: cleanEmail, role } });
    res.json({ membership_id: memId, user_id: userId, name: String(name).trim(), email: cleanEmail, role, active: true, created_at: now });
  }),
);

router.patch(
  "/staff/:membershipId",
  requireTenant("staff:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const mem = await col<MembershipRec>("memberships").findOne({ id: req.params.membershipId, org_id: p.org_id! });
    if (!mem) return res.status(404).json({ detail: "Membre introuvable" });
    if (mem.role === "owner" || (ROLE_RANK[mem.role] || 0) >= (ROLE_RANK[p.tenant_role || ""] || 0)) {
      return res.status(403).json({ detail: "Impossible de modifier ce compte" });
    }
    const u = await col<UserRec>("users").findOne({ id: mem.user_id });
    if (!u) return res.status(404).json({ detail: "Utilisateur introuvable" });

    const { role, active } = req.body || {};
    if (role !== undefined && ["manager", "operator"].includes(role)) mem.role = role;
    if (active !== undefined) {
      mem.active = Boolean(active);
      u.active = Boolean(active);
      if (!active) u.session_version = (u.session_version || 0) + 1;
    }

    await Promise.all([
      col<MembershipRec>("memberships").updateOne({ id: mem.id, org_id: p.org_id! }, { $set: { role: mem.role, active: mem.active } }),
      col<UserRec>("users").updateOne({ id: u.id }, { $set: { active: u.active, session_version: u.session_version || 0 } }),
    ]);

    await audit("staff.update", {
      principal: p,
      resourceType: "user",
      resourceId: u.id,
      details: { role: mem.role, active: mem.active },
    });
    res.json({ membership_id: mem.id, user_id: u.id, name: u.name, email: u.email, role: mem.role, active: mem.active, created_at: mem.created_at });
  }),
);

router.get(
  "/audit",
  requireTenant("audit:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const logs = await col("audit_logs")
      .find({ org_id: p.org_id! }, { projection: { _id: 0 } })
      .sort({ at: -1 })
      .limit(200)
      .toArray();
    res.json(logs);
  }),
);

router.get(
  "/org/profile",
  requireTenant("shop:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const org = await col<OrgRec>("organizations").findOne({ id: p.org_id! }, { projection: { phone: 1, siret: 1 } });
    res.json({ phone: org?.phone || "", siret: org?.siret || "" });
  }),
);

router.patch(
  "/org/profile",
  requireTenant("shop:edit"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const org = await col<OrgRec>("organizations").findOne({ id: p.org_id! });
    if (!org) return res.status(404).json({ detail: "Organisation introuvable" });
    const { phone, siret } = req.body || {};
    if (phone !== undefined) org.phone = String(phone).trim();
    if (siret !== undefined) org.siret = String(siret).trim();
    await col<OrgRec>("organizations").updateOne(
      { id: org.id },
      { $set: { phone: org.phone || "", siret: org.siret || "" } },
    );
    await audit("org.profile", { principal: p, resourceType: "organization", resourceId: org.id });
    res.json({ phone: org.phone || "", siret: org.siret || "" });
  }),
);

router.get(
  "/org/ai-docs/usage",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const [org, aiDocs, orgOrders] = await Promise.all([
      col<OrgRec>("organizations").findOne({ id: p.org_id! }, { projection: { created_at: 1 } }),
      col<DocRec>("documents").find({ org_id: p.org_id!, source: "ai" }, { projection: { id: 1 } }).toArray(),
      col<OrderRec>("orders").find({ org_id: p.org_id! }, { projection: { status: 1, lines: 1 } }).toArray(),
    ]);
    const docIds = new Set(aiDocs.map((d) => d.id));
    const aiOrders = orgOrders.filter((o) => (o.lines || []).some((l: any) => l.document_id && docIds.has(l.document_id)));
    const printed = aiOrders.filter((o) => ["ready", "picked_up"].includes(o.status)).length;
    res.json({
      created: aiDocs.length,
      in_orders: aiOrders.length,
      printed,
      since: org?.created_at || nowIso(),
    });
  }),
);

// ============================================================================
// ALERTS, PAPER STOCK, REPORTS, CASH SUMMARY
// ============================================================================
router.get(
  "/shops/:shopId/alerts",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const [agents, printers, failedJobs, levels] = await Promise.all([
      col<any>("agents").find({ org_id: p.org_id!, shop_id: shop.id, status: "active" }).toArray(),
      col<any>("printers").find({ org_id: p.org_id!, shop_id: shop.id, enabled: true }).toArray(),
      col<any>("print_jobs").find({ org_id: p.org_id!, shop_id: shop.id, status: "failed" }).toArray(),
      paperLevels(p.org_id!, shop),
    ]);

    const alerts: any[] = [];
    for (const a of agents) {
      if (!isOnline(a.last_seen_at)) {
        alerts.push({
          kind: "agent_offline",
          message: `Poste d'impression « ${a.name} » hors ligne`,
          since: a.last_seen_at || a.created_at,
          printer_name: null,
          order_id: null,
          order_code: null,
        });
      }
    }
    for (const pr of printers) {
      if (!pr.online || pr.status !== "online") {
        alerts.push({
          kind: "printer_offline",
          message: `Imprimante « ${pr.display_name || pr.name} » hors ligne`,
          since: pr.last_seen_at || nowIso(),
          printer_name: pr.display_name || pr.name,
          order_id: null,
          order_code: null,
        });
      }
    }
    for (const j of failedJobs) {
      alerts.push({
        kind: "job_failed",
        message: `Échec d'impression : ${j.filename || j.order_code}`,
        since: j.updated_at,
        printer_name: j.printer_name || null,
        order_id: j.order_id,
        order_code: j.order_code,
      });
    }
    for (const lv of levels) {
      if (lv.level === "low" || lv.level === "out") {
        alerts.push({
          kind: "low_paper",
          message: lv.level === "out" ? `Stock papier ${lv.paper_size} épuisé` : `Stock papier ${lv.paper_size} bas (${lv.remaining_sheets} feuilles restantes)`,
          since: lv.set_at,
          printer_name: null,
          order_id: null,
          order_code: null,
        });
      }
    }
    res.json(alerts);
  }),
);

router.get(
  "/shops/:shopId/paper-stock",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    res.json({ alert_pct: shop.paper_alert_pct ?? 80, levels: await paperLevels(p.org_id!, shop) });
  }),
);

router.put(
  "/shops/:shopId/paper-stock",
  requireTenant("paper:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const { stock = {}, alert_pct = 80 } = req.body || {};
    const nextStock: Record<string, { sheets: number; set_at: string }> = {};
    const now = nowIso();
    for (const size of PAPER_SIZES) {
      const val = stock[size];
      if (val !== null && val !== undefined && Number(val) > 0) {
        nextStock[size] = { sheets: Math.round(Number(val)), set_at: now };
      }
    }
    shop.paper_stock = nextStock;
    shop.paper_alert_pct = Math.max(10, Math.min(99, Number(alert_pct || 80)));
    await col<ShopRec>("shops").updateOne(
      { id: shop.id, org_id: p.org_id! },
      { $set: { paper_stock: shop.paper_stock, paper_alert_pct: shop.paper_alert_pct } },
    );
    await audit("paper_stock.update", { principal: p, resourceType: "shop", resourceId: shop.id });
    res.json({ alert_pct: shop.paper_alert_pct, levels: await paperLevels(p.org_id!, shop) });
  }),
);

router.get(
  "/shops/:shopId/reports/daily",
  requireTenant("reports:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const day = String(req.query.day || parisDay());

    const [allOrders, allPayments, allJobs] = await Promise.all([
      col<OrderRec>("orders").find({ org_id: p.org_id!, shop_id: shop.id }).toArray(),
      col<PaymentRec>("payments").find({ org_id: p.org_id!, shop_id: shop.id }).toArray(),
      col<any>("print_jobs").find({ org_id: p.org_id!, shop_id: shop.id }).toArray(),
    ]);

    const dayOrders = allOrders.filter((o) => parisDay(new Date(o.created_at)) === day);
    const dayPayments = allPayments.filter((pm) => parisDay(new Date(pm.created_at)) === day);
    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0, revenue_cents: 0 }));

    let orders_cancelled = 0;
    let orders_picked_up = 0;
    let unpaid_cents = 0;
    let pages_bw = 0;
    let pages_color = 0;
    let sheets = 0;
    let photocopies = 0;
    let scans = 0;

    for (const o of dayOrders) {
      const h = parisHour(o.created_at);
      if (o.status === "cancelled") {
        orders_cancelled++;
        continue;
      }
      hours[h].orders++;
      if (o.status === "picked_up" || o.status === "delivered") orders_picked_up++;
      if (o.payment_status === "unpaid") unpaid_cents += Number(o.total_cents || 0);
      for (const l of o.lines || []) {
        if (l.kind === "print") {
          const totPages = Number(l.pages || 0) * Number(l.copies || 1);
          if (l.options?.color === "color") pages_color += totPages;
          else pages_bw += totPages;
          sheets += Number(l.sheets || 0);
        } else if (l.kind === "photocopy") {
          photocopies += Number(l.pages || 0) * Number(l.copies || 1);
          sheets += Number(l.sheets || 0);
        } else if (l.kind === "scan") {
          scans += Number(l.pages || 0);
        }
      }
    }

    let revenue_cents = 0;
    let revenue_cash_cents = 0;
    let revenue_card_cents = 0;
    for (const pm of dayPayments) {
      const amt = Number(pm.amount_cents || 0);
      revenue_cents += amt;
      if (pm.method === "cash") revenue_cash_cents += amt;
      else revenue_card_cents += amt;
      hours[parisHour(pm.created_at)].revenue_cents += amt;
    }

    const jobsToday = allJobs.filter((j) => parisDay(new Date(j.created_at)) === day);
    const jobs_printed = jobsToday.filter((j) => j.status === "printed").length;
    const jobs_failed = jobsToday.filter((j) => j.status === "failed").length;
    const activeOrdersCount = dayOrders.length - orders_cancelled;
    const avg_basket_cents = dayPayments.length ? Math.round(revenue_cents / dayPayments.length) : 0;
    let busiest_hour: number | null = null;
    let maxOrders = 0;
    for (const hb of hours) {
      if (hb.orders > maxOrders) {
        maxOrders = hb.orders;
        busiest_hour = hb.hour;
      }
    }

    res.json({
      day,
      shop_id: shop.id,
      shop_name: shop.name,
      orders_total: activeOrdersCount,
      orders_cancelled,
      orders_picked_up,
      revenue_cents,
      revenue_cash_cents,
      revenue_card_cents,
      payments_count: dayPayments.length,
      avg_basket_cents,
      unpaid_cents,
      pages_bw,
      pages_color,
      sheets,
      photocopies,
      scans,
      jobs_printed,
      jobs_failed,
      busiest_hour,
      hours,
    });
  }),
);

router.get(
  "/shops/:shopId/reports/cash",
  requireTenant("reports:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const day = String(req.query.day || parisDay());
    const allPayments = await col<PaymentRec>("payments").find({ org_id: p.org_id!, shop_id: shop.id }).toArray();
    const dayPayments = allPayments.filter((pm) => parisDay(new Date(pm.created_at)) === day);
    const orderIds = dayPayments.map((pm) => pm.order_id);
    const orders = orderIds.length
      ? await col<OrderRec>("orders").find({ id: { $in: orderIds }, org_id: p.org_id! }, { projection: { id: 1, code: 1, service: 1 } }).toArray()
      : [];
    const orderById = new Map(orders.map((o) => [o.id, o]));

    let cash_cents = 0;
    let cash_count = 0;
    let card_cents = 0;
    let card_count = 0;
    let other_cents = 0;
    let other_count = 0;
    const payments = dayPayments.map((pm) => {
      const ord = orderById.get(pm.order_id);
      const amt = Number(pm.amount_cents || 0);
      if (pm.method === "cash") {
        cash_cents += amt;
        cash_count++;
      } else if (pm.method === "card_terminal") {
        card_cents += amt;
        card_count++;
      } else {
        other_cents += amt;
        other_count++;
      }
      return {
        at: pm.created_at,
        order_code: ord?.code || "—",
        service: ord?.service || "print",
        method: pm.method,
        amount_cents: amt,
      };
    });
    res.json({
      day,
      shop_id: shop.id,
      shop_name: shop.name,
      shop_address: shop.address || "",
      cash_cents,
      cash_count,
      card_cents,
      card_count,
      other_cents,
      other_count,
      total_cents: cash_cents + card_cents + other_cents,
      total_count: dayPayments.length,
      payments,
      generated_at: nowIso(),
    });
  }),
);

router.get(
  "/reports/settings",
  requireTenant("reports:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const org = await col<OrgRec>("organizations").findOne({ id: p.org_id! });
    const owner = org?.owner_id ? await col<UserRec>("users").findOne({ id: org.owner_id }, { projection: { email: 1 } }) : null;
    res.json({ daily_email: Boolean(org?.report_email), recipient: owner?.email || p.email });
  }),
);

router.put(
  "/reports/settings",
  requireTenant("reports:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const org = await col<OrgRec>("organizations").findOne({ id: p.org_id! });
    if (!org) return res.status(404).json({ detail: "Organisation introuvable" });
    const dailyEmail = Boolean(req.body?.daily_email);
    await col<OrgRec>("organizations").updateOne({ id: org.id }, { $set: { report_email: dailyEmail } });
    const owner = await col<UserRec>("users").findOne({ id: org.owner_id }, { projection: { email: 1 } });
    res.json({ daily_email: dailyEmail, recipient: owner?.email || p.email });
  }),
);

router.post(
  "/reports/email-now",
  requireTenant("reports:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const org = await col<OrgRec>("organizations").findOne({ id: p.org_id! });
    const owner = org?.owner_id ? await col<UserRec>("users").findOne({ id: org.owner_id }, { projection: { email: 1 } }) : null;
    const recipient = owner?.email || p.email;
    await audit("report.email_now", { principal: p, details: { recipient } });
    res.json({ sent_to: recipient });
  }),
);

// ============================================================================
// COUNTER (PHOTOCOPY & SCAN SESSIONS)
// ============================================================================
function buildCopyQuote(shop: ShopRec, body: any, vatRateBp: number) {
  const originals = Math.max(1, Number(body.originals || 1));
  const copies = Math.max(1, Number(body.copies || 1));
  const totalPages = originals * copies;
  const color = body.color === "color" ? "color" : "bw";
  const paper_size = body.paper_size === "A3" ? "A3" : "A4";
  const duplex = Boolean(body.duplex);
  const line = pricePrint(shop.pricing, "Photocopie comptoir", null, originals, {
    paper_size,
    color,
    duplex,
    copies,
    page_range: "",
  });
  line.kind = "photocopy";
  line.label = `Photocopie ${paper_size} ${color === "color" ? "Couleur" : "N&B"}${duplex ? " recto-verso" : ""} (${totalPages} p.)`;
  return finalizeQuote(shop.pricing, [line], null, vatRateBp);
}

router.post(
  "/shops/:shopId/counter/copy/quote",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const [shop, settings] = await Promise.all([shopForOrg(p.org_id!, req.params.shopId), getPlatformSettings()]);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    try {
      res.json(buildCopyQuote(shop, req.body || {}, settings.shop_vat_rate_bp));
    } catch (err: any) {
      res.status(422).json({ detail: err.message });
    }
  }),
);

router.post(
  "/shops/:shopId/counter/copy",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const [shop, settings] = await Promise.all([shopForOrg(p.org_id!, req.params.shopId), getPlatformSettings()]);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const body = req.body || {};
    let q: ReturnType<typeof buildCopyQuote>;
    try {
      q = buildCopyQuote(shop, body, settings.shop_vat_rate_bp);
    } catch (err: any) {
      return res.status(422).json({ detail: err.message });
    }
    const now = nowIso();
    const orderId = crypto.randomUUID();
    const [code, printerPlan, printer] = await Promise.all([
      newPickupCode(),
      orgPrinterLabel(shop.org_id),
      body.printer_id ? col<any>("printers").findOne({ id: body.printer_id, shop_id: shop.id, org_id: p.org_id! }) : Promise.resolve(null),
    ]);

    const order: OrderRec = {
      id: orderId,
      code,
      active_code: code,
      org_id: shop.org_id,
      shop_id: shop.id,
      shop_name: shop.name,
      shop_slug: shop.slug,
      service: "copy",
      customer_name: String(body.customer_name || "").trim() || "Client comptoir",
      customer_phone: "",
      customer_email: null,
      notify: false,
      phone_digits: "",
      note: "",
      lines: q.lines,
      total_cents: q.total_cents,
      currency: "EUR",
      total_ht_cents: q.total_ht_cents,
      vat_cents: q.vat_cents,
      vat_rate_bp: q.vat_rate_bp,
      discount_cents: q.discount_cents,
      promo_code: null,
      status: "ready",
      payment_status: "unpaid",
      payment_method: null,
      paid_at: null,
      created_at: now,
      updated_at: now,
      history: [{ status: "ready", at: now, by: p.name }],
      printer_plan: printerPlan,
      copy_job: printer
        ? {
            state: "needs_confirmation",
            printer_id: printer.id,
            printer_name: printer.display_name || printer.name,
            source: body.source || "flatbed",
            copies_requested: Number(body.copies || 1),
            scanned_pages: Number(body.originals || 1),
            copies_printed: Number(body.copies || 1),
            error: "",
            confirmed_by: "",
          }
        : null,
    };
    await col<OrderRec>("orders").insertOne({ ...order });
    await audit("counter.copy", { principal: p, resourceType: "order", resourceId: orderId, details: { total_cents: q.total_cents } });
    res.json(await sanitizeOrder(order));
  }),
);

router.post(
  "/orders/:orderId/copy/confirm",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const order = await orderForOrg(p.org_id!, req.params.orderId);
    if (!order) return res.status(404).json({ detail: "Commande introuvable" });
    const [shop, settings] = await Promise.all([shopForOrg(p.org_id!, order.shop_id), getPlatformSettings()]);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });

    const originals = Math.max(1, Number(req.body?.originals || 1));
    const copies = Math.max(1, Number(req.body?.copies || 1));
    const line0 = order.lines?.[0] || {};
    const q = buildCopyQuote(
      shop,
      {
        originals,
        copies,
        color: line0.options?.color || "bw",
        paper_size: line0.options?.paper_size || "A4",
        duplex: Boolean(line0.options?.duplex),
      },
      settings.shop_vat_rate_bp,
    );

    order.lines = q.lines;
    order.total_cents = q.total_cents;
    order.total_ht_cents = q.total_ht_cents;
    order.vat_cents = q.vat_cents;
    if (order.copy_job) {
      order.copy_job.state = "done";
      order.copy_job.scanned_pages = originals;
      order.copy_job.copies_printed = copies;
      order.copy_job.confirmed_by = p.name;
    }
    order.updated_at = nowIso();

    await col<OrderRec>("orders").updateOne(
      { id: order.id, org_id: p.org_id! },
      {
        $set: {
          lines: order.lines,
          total_cents: order.total_cents,
          total_ht_cents: order.total_ht_cents,
          vat_cents: order.vat_cents,
          copy_job: order.copy_job,
          updated_at: order.updated_at,
        },
      },
    );
    res.json(await sanitizeOrder(order));
  }),
);

async function formatScanSession(s: any) {
  const [agent, scanPages] = await Promise.all([
    s.agent_id ? col<any>("agents").findOne({ id: s.agent_id, org_id: s.org_id }) : Promise.resolve(null),
    col<any>("scan_pages").find({ session_id: s.id }).sort({ index: 1 }).toArray(),
  ]);
  return {
    id: s.id,
    shop_id: s.shop_id,
    agent_id: s.agent_id,
    format: s.format,
    color: s.color,
    dpi: s.dpi,
    source: s.source,
    duplex: s.duplex,
    status: s.status,
    error: s.error || "",
    order_id: s.order_id || null,
    pages: scanPages.map((pg) => ({ id: pg.id, index: pg.index, rotation: pg.rotation, width: pg.width, height: pg.height })),
    agent_online: Boolean(agent && agent.status === "active" && isOnline(agent.last_seen_at)),
    scanners: agent?.scanners || [],
    scanner_caps: agent?.scanner_caps || [],
    created_at: s.created_at,
  };
}

router.post(
  "/shops/:shopId/scan-sessions",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const body = req.body || {};
    const s = {
      id: crypto.randomUUID(),
      org_id: p.org_id!,
      shop_id: shop.id,
      agent_id: body.agent_id || null,
      format: body.format === "jpg" ? "jpg" : "pdf",
      color: body.color === "bw" ? "bw" : "color",
      dpi: Number(body.dpi || 300),
      source: body.source === "feeder" ? "feeder" : "flatbed",
      duplex: Boolean(body.duplex),
      status: "open",
      error: "",
      order_id: null,
      created_at: nowIso(),
    };
    await col("scan_sessions").insertOne({ ...s });
    res.json(await formatScanSession(s));
  }),
);

router.get(
  "/scan-sessions/:sid",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const s = await col<any>("scan_sessions").findOne({ id: req.params.sid, org_id: p.org_id! });
    if (!s) return res.status(404).json({ detail: "Session introuvable" });
    res.json(await formatScanSession(s));
  }),
);

router.post(
  "/scan-sessions/:sid/scan",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const s = await col<any>("scan_sessions").findOne({ id: req.params.sid, org_id: p.org_id! });
    if (!s) return res.status(404).json({ detail: "Session introuvable" });
    const agent = s.agent_id ? await col<any>("agents").findOne({ id: s.agent_id, org_id: p.org_id! }) : null;
    if (!agent || !isOnline(agent.last_seen_at)) {
      return res.status(409).json({ detail: "Aucun agent Windows en ligne — importez les images manuellement" });
    }
    s.error = "Le poste Windows doit exécuter l'agent local pour piloter le scanner WIA. Importez vos fichiers JPG/PNG ci-dessous.";
    await col("scan_sessions").updateOne({ id: s.id, org_id: p.org_id! }, { $set: { error: s.error } });
    res.json(await formatScanSession(s));
  }),
);

router.post(
  "/scan-sessions/:sid/upload",
  requireTenant("orders:update"),
  upload.single("file"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const s = await col<any>("scan_sessions").findOne({ id: req.params.sid, org_id: p.org_id! });
    if (!s) return res.status(404).json({ detail: "Session introuvable" });
    const file = req.file;
    if (!file) return res.status(422).json({ detail: "Aucun fichier reçu" });
    let kind: string;
    try {
      kind = detectFileKind(file.buffer);
    } catch (err: any) {
      return res.status(422).json({ detail: err.message });
    }
    if (kind !== "png" && kind !== "jpg") {
      return res.status(422).json({ detail: "Seuls les fichiers JPG ou PNG sont acceptés pour les pages de scan" });
    }
    const pageId = crypto.randomUUID();
    const existingCount = await col("scan_pages").countDocuments({ session_id: s.id });
    const key = await saveFileBlob(file.buffer, kind, {
      org_id: p.org_id!,
      shop_id: s.shop_id,
      doc_id: pageId,
      source: "scan_page",
      filename: sanitizeFilename(file.originalname || `page-${existingCount + 1}.${kind}`, kind),
      content_type: MEDIA_TYPES[kind],
    });
    await col("scan_pages").insertOne({
      id: pageId,
      session_id: s.id,
      org_id: p.org_id!,
      index: existingCount,
      rotation: 0,
      width: 1200,
      height: 1700,
      kind,
      storage_key: key,
    });
    s.error = "";
    await col("scan_sessions").updateOne({ id: s.id, org_id: p.org_id! }, { $set: { error: "" } });
    res.json(await formatScanSession(s));
  }),
);

router.get(
  "/scan-sessions/:sid/pages/:pageId/image",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const pg = await col<any>("scan_pages").findOne({ id: req.params.pageId, session_id: req.params.sid, org_id: p.org_id! });
    if (!pg) return res.status(404).json({ detail: "Page introuvable" });
    const buf = await readFileBlob(pg.storage_key);
    if (!buf) return res.status(404).json({ detail: "Image introuvable" });
    res.setHeader("Content-Type", MEDIA_TYPES[pg.kind] || "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.send(buf);
  }),
);

router.patch(
  "/scan-sessions/:sid/pages/:pageId",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const s = await col<any>("scan_sessions").findOne({ id: req.params.sid, org_id: p.org_id! });
    if (!s) return res.status(404).json({ detail: "Session introuvable" });
    const rotation = Number(req.body?.rotation ?? 0) % 360;
    const upd = await col("scan_pages").updateOne(
      { id: req.params.pageId, session_id: s.id, org_id: p.org_id! },
      { $set: { rotation } },
    );
    if (upd.matchedCount === 0) return res.status(404).json({ detail: "Page introuvable" });
    res.json(await formatScanSession(s));
  }),
);

router.delete(
  "/scan-sessions/:sid/pages/:pageId",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const s = await col<any>("scan_sessions").findOne({ id: req.params.sid, org_id: p.org_id! });
    if (!s) return res.status(404).json({ detail: "Session introuvable" });
    const removed = await col<any>("scan_pages").findOne({ id: req.params.pageId, session_id: s.id, org_id: p.org_id! });
    if (removed) {
      await col("scan_pages").deleteOne({ id: removed.id, org_id: p.org_id! });
      if (removed.storage_key) {
        await deleteFileBlob(removed.storage_key).catch(() => undefined);
      }
      const remaining = await col<any>("scan_pages").find({ session_id: s.id }).sort({ index: 1 }).toArray();
      for (let i = 0; i < remaining.length; i++) {
        await col("scan_pages").updateOne({ id: remaining[i].id }, { $set: { index: i } });
      }
    }
    res.json(await formatScanSession(s));
  }),
);

router.post(
  "/scan-sessions/:sid/finalize",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const s = await col<any>("scan_sessions").findOne({ id: req.params.sid, org_id: p.org_id! });
    if (!s) return res.status(404).json({ detail: "Session introuvable" });
    const [shop, settings] = await Promise.all([shopForOrg(p.org_id!, s.shop_id), getPlatformSettings()]);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const pages = await col<any>("scan_pages").find({ session_id: s.id }).sort({ index: 1 }).toArray();
    if (!pages.length) return res.status(422).json({ detail: "Ajoutez au moins une page avant de finaliser" });

    let docBuf: Buffer;
    let docKind: "pdf" | "jpg" = "pdf";
    let filename = `scan-${parisDay()}.pdf`;
    if (s.format === "jpg" && pages.length === 1) {
      docBuf = (await readFileBlob(pages[0].storage_key)) || Buffer.alloc(0);
      docKind = "jpg";
      filename = `scan-${parisDay()}.jpg`;
    } else {
      const pdf = await PDFDocument.create();
      for (const pg of pages) {
        const raw = await readFileBlob(pg.storage_key);
        if (!raw) continue;
        const img = pg.kind === "png" ? await pdf.embedPng(raw) : await pdf.embedJpg(raw);
        const page = pdf.addPage([img.width, img.height]);
        page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
      }
      docBuf = Buffer.from(await pdf.save());
    }

    const orderId = crypto.randomUUID();
    const docId = crypto.randomUUID();
    const key = await saveFileBlob(docBuf, docKind, {
      org_id: shop.org_id,
      shop_id: shop.id,
      doc_id: docId,
      source: "scan",
      filename,
      content_type: MEDIA_TYPES[docKind],
    });
    const now = nowIso();
    await col<DocRec>("documents").insertOne({
      id: docId,
      org_id: shop.org_id,
      shop_id: shop.id,
      order_id: orderId,
      filename,
      kind: docKind,
      page_count: pages.length,
      size_bytes: docBuf.length,
      storage_key: key,
      token_hash: sha256(newSecretToken()),
      status: "attached",
      source: "scan",
      created_at: now,
    });

    const scanLines = priceServices(shop.pricing, {
      scan_pages: pages.length,
      scan_color: s.color === "color",
    });
    const q = finalizeQuote(shop.pricing, scanLines, null, settings.shop_vat_rate_bp);
    const [code, printerPlan] = await Promise.all([newPickupCode(), orgPrinterLabel(shop.org_id)]);
    const deliveryToken = newSecretToken() + crypto.randomBytes(6).toString("hex");

    const order: OrderRec = {
      id: orderId,
      code,
      active_code: code,
      org_id: shop.org_id,
      shop_id: shop.id,
      shop_name: shop.name,
      shop_slug: shop.slug,
      service: "scan",
      delivery_token: deliveryToken,
      scan_downloaded_at: null,
      customer_name: String(req.body?.customer_name || "").trim() || "Client comptoir",
      customer_phone: "",
      customer_email: req.body?.customer_email || null,
      notify: false,
      phone_digits: "",
      note: "",
      lines: q.lines,
      total_cents: q.total_cents,
      currency: "EUR",
      total_ht_cents: q.total_ht_cents,
      vat_cents: q.vat_cents,
      vat_rate_bp: q.vat_rate_bp,
      discount_cents: 0,
      promo_code: null,
      status: "ready",
      payment_status: "unpaid",
      payment_method: null,
      paid_at: null,
      created_at: now,
      updated_at: now,
      history: [{ status: "ready", at: now, by: p.name }],
      printer_plan: printerPlan,
    };

    await col<OrderRec>("orders").insertOne({ ...order });
    await col("scan_sessions").updateOne({ id: s.id, org_id: p.org_id! }, { $set: { status: "finalized", order_id: orderId } });
    await audit("counter.scan", { principal: p, resourceType: "order", resourceId: orderId, details: { pages: pages.length } });
    res.json(await sanitizeOrder(order));
  }),
);

router.post(
  "/orders/:orderId/scan-email",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const order = await orderForOrg(p.org_id!, req.params.orderId);
    if (!order) return res.status(404).json({ detail: "Commande introuvable" });
    const email = String(req.body?.email || "").trim().toLowerCase();
    if (!email.includes("@")) return res.status(422).json({ detail: "Adresse e-mail invalide" });
    await col<OrderRec>("orders").updateOne(
      { id: order.id, org_id: p.org_id! },
      { $set: { customer_email: email, updated_at: nowIso() } },
    );
    res.json({ ok: true, sent: false });
  }),
);

// ============================================================================
// DEVICES, AGENTS, PRINTERS, PRINT QUEUE, ONBOARDING, NOTIFICATIONS
// ============================================================================
router.get(
  "/shops/:shopId/agents",
  requireTenant("devices:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const [rel, agents] = await Promise.all([
      getAgentRelease(),
      col<any>("agents").find({ org_id: p.org_id!, shop_id: shop.id }, { projection: { _id: 0 } }).toArray(),
    ]);
    const latest = rel.version;
    res.json(
      agents.map((a) => ({
        ...a,
        online: isOnline(a.last_seen_at),
        update_available: Boolean(latest && a.version !== latest),
        latest_version: latest,
      })),
    );
  }),
);

router.post(
  "/shops/:shopId/agents/pairing-code",
  requireTenant("devices:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const code = String(100000 + crypto.randomInt(900000));
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    await col("pairing_codes").insertOne({ id: crypto.randomUUID(), org_id: p.org_id!, shop_id: shop.id, code, expires_at: expiresAt });
    await audit("agent.pairing_code", { principal: p, resourceType: "shop", resourceId: shop.id });
    res.json({ code, expires_at: expiresAt });
  }),
);

router.post(
  "/agents/:agentId/update",
  requireTenant("devices:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const agent = await col<any>("agents").findOne({ id: req.params.agentId, org_id: p.org_id! });
    if (!agent) return res.status(404).json({ detail: "Poste introuvable" });
    const cmd = {
      id: crypto.randomUUID(),
      org_id: p.org_id!,
      agent_id: agent.id,
      type: "update",
      status: "queued",
      result: {},
      error: "",
      created_at: nowIso(),
    };
    await col("agent_commands").insertOne({ ...cmd });
    res.json(cmd);
  }),
);

router.post(
  "/agents/update-all",
  requireTenant("devices:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const [rel, agents, shops] = await Promise.all([
      getAgentRelease(),
      col<any>("agents").find({ org_id: p.org_id!, status: "active" }).toArray(),
      col<ShopRec>("shops").find({ org_id: p.org_id! }, { projection: { id: 1, name: 1 } }).toArray(),
    ]);
    const shopById = new Map(shops.map((s) => [s.id, s]));
    const started: any[] = [];
    const skipped: any[] = [];
    for (const a of agents) {
      const shop = shopById.get(a.shop_id);
      if (!isOnline(a.last_seen_at)) {
        skipped.push({ agent_id: a.id, name: a.name, shop_name: shop?.name || "", reason: "Hors ligne" });
      } else {
        started.push({ agent_id: a.id, name: a.name, shop_name: shop?.name || "", reason: "Mise à jour demandée" });
      }
    }
    res.json({ version: rel.version, started, skipped });
  }),
);

router.post(
  "/agents/:agentId/revoke",
  requireTenant("devices:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const agent = await col<any>("agents").findOne({ id: req.params.agentId, org_id: p.org_id! }, { projection: { _id: 0 } });
    if (!agent) return res.status(404).json({ detail: "Poste introuvable" });
    agent.status = "revoked";
    await col("agents").updateOne({ id: agent.id, org_id: p.org_id! }, { $set: { status: "revoked" } });
    await audit("agent.revoke", { principal: p, resourceType: "agent", resourceId: agent.id });
    const rel = await getAgentRelease();
    res.json({ ...agent, online: false, update_available: false, latest_version: rel.version });
  }),
);

router.get(
  "/shops/:shopId/printers",
  requireTenant("devices:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const rows = await col("printers").find({ org_id: p.org_id!, shop_id: shop.id }, { projection: { _id: 0 } }).toArray();
    res.json(rows);
  }),
);

async function queueAgentCommand(orgId: string, agentId: string, type: string, payload: Record<string, any> = {}) {
  const cmd = {
    id: crypto.randomUUID(),
    org_id: orgId,
    agent_id: agentId,
    type,
    payload,
    status: "done",
    result: {},
    error: "Aucun poste Windows connecté pour exécuter la commande",
    created_at: nowIso(),
  };
  await col("agent_commands").insertOne({ ...cmd });
  return cmd;
}

router.post(
  "/shops/:shopId/printers/discover-all",
  requireTenant("devices:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    res.json(await queueAgentCommand(p.org_id!, String(req.body?.agent_id || ""), "discover_all"));
  }),
);
router.post(
  "/shops/:shopId/printers/install",
  requireTenant("devices:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    res.json(await queueAgentCommand(p.org_id!, String(req.body?.agent_id || ""), "install_printer", req.body || {}));
  }),
);
router.post(
  "/shops/:shopId/printers/connect",
  requireTenant("devices:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    res.json(await queueAgentCommand(p.org_id!, String(req.body?.agent_id || ""), "connect_printer", req.body || {}));
  }),
);
router.post(
  "/shops/:shopId/printers/manual",
  requireTenant("devices:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    res.json(await queueAgentCommand(p.org_id!, String(req.body?.agent_id || ""), "manual_printer", req.body || {}));
  }),
);

router.patch(
  "/printers/:printerId",
  requireTenant("devices:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const pr = await col<any>("printers").findOne({ id: req.params.printerId, org_id: p.org_id! }, { projection: { _id: 0 } });
    if (!pr) return res.status(404).json({ detail: "Imprimante introuvable" });
    const { enabled, is_default, display_name, connection_type } = req.body || {};
    if (enabled !== undefined) pr.enabled = Boolean(enabled);
    if (display_name !== undefined) pr.display_name = String(display_name);
    if (connection_type !== undefined) pr.connection_type = connection_type;
    if (is_default) {
      await col("printers").updateMany({ org_id: p.org_id!, shop_id: pr.shop_id }, { $set: { is_default: false } });
      pr.is_default = true;
    }
    await col("printers").updateOne(
      { id: pr.id, org_id: p.org_id! },
      { $set: { enabled: pr.enabled, display_name: pr.display_name, connection_type: pr.connection_type, is_default: pr.is_default } },
    );
    res.json(pr);
  }),
);

router.post(
  "/printers/:printerId/test-connection",
  requireTenant("devices:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const pr = await col<any>("printers").findOne({ id: req.params.printerId, org_id: p.org_id! });
    if (!pr) return res.status(404).json({ detail: "Imprimante introuvable" });
    res.json(await queueAgentCommand(p.org_id!, pr.agent_id, "test_connection", { printer_id: pr.id }));
  }),
);

router.post(
  "/printers/:printerId/test-page",
  requireTenant("devices:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const pr = await col<any>("printers").findOne({ id: req.params.printerId, org_id: p.org_id! });
    if (!pr) return res.status(404).json({ detail: "Imprimante introuvable" });
    res.json(await queueAgentCommand(p.org_id!, pr.agent_id, "test_page", { printer_id: pr.id }));
  }),
);

router.delete(
  "/printers/:printerId",
  requireTenant("devices:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const del = await col("printers").deleteOne({ id: req.params.printerId, org_id: p.org_id! });
    if (del.deletedCount === 0) return res.status(404).json({ detail: "Imprimante introuvable" });
    res.json({ ok: true });
  }),
);

router.get(
  "/agent-commands/:cmdId",
  requireTenant("devices:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const cmd = await col("agent_commands").findOne({ id: req.params.cmdId, org_id: p.org_id! }, { projection: { _id: 0 } });
    if (!cmd) return res.status(404).json({ detail: "Commande introuvable" });
    res.json(cmd);
  }),
);

router.get(
  "/shops/:shopId/printer-rules",
  requireTenant("devices:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    res.json({ rules: shop.printer_rules || [] });
  }),
);

router.put(
  "/shops/:shopId/printer-rules",
  requireTenant("devices:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const rules = Array.isArray(req.body?.rules) ? req.body.rules : [];
    await col<ShopRec>("shops").updateOne({ id: shop.id, org_id: p.org_id! }, { $set: { printer_rules: rules } });
    res.json({ rules });
  }),
);

router.post(
  "/orders/:orderId/print-direct",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const order = await orderForOrg(p.org_id!, req.params.orderId);
    if (!order) return res.status(404).json({ detail: "Commande introuvable" });
    const printers = await col<any>("printers").find({ org_id: p.org_id!, shop_id: order.shop_id, enabled: true }).toArray();
    const chosen = req.body?.printer_id
      ? printers.find((x) => x.id === req.body.printer_id)
      : printers.find((x) => x.is_default) || printers[0];
    const printLines = (order.lines || []).filter((l: any) => l.kind === "print");
    const problems: string[] = [];
    if (!chosen) problems.push("Aucune imprimante Windows en ligne configurée");

    const lines = printLines.map((l: any, idx: number) => ({
      line_index: idx,
      filename: l.filename || "Document",
      printer_id: chosen?.id || null,
      printer_name: chosen ? chosen.display_name || chosen.name : null,
      problems: chosen ? [] : ["Aucune imprimante disponible"],
      warnings: [],
    }));
    if (!req.body?.dry_check && chosen && problems.length === 0) {
      const now = nowIso();
      const jobs = lines.map((l) => ({
        id: crypto.randomUUID(),
        org_id: p.org_id!,
        shop_id: order.shop_id,
        order_id: order.id,
        order_code: order.code,
        line_index: l.line_index,
        filename: l.filename,
        kind: "initial",
        reason: "",
        status: "queued",
        printer_id: chosen.id,
        printer_name: chosen.display_name || chosen.name,
        error: null,
        requested_by: p.name,
        created_at: now,
        updated_at: now,
        printed_at: null,
      }));
      if (jobs.length) await col("print_jobs").insertMany(jobs);
      return res.json({ ok: true, problems: [], lines, jobs_created: lines.length });
    }
    res.json({ ok: problems.length === 0, problems, lines, jobs_created: 0 });
  }),
);

router.get(
  "/orders/:orderId/print-jobs",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const order = await orderForOrg(p.org_id!, req.params.orderId);
    if (!order) return res.status(404).json({ detail: "Commande introuvable" });
    const jobs = await col("print_jobs")
      .find({ order_id: order.id, org_id: p.org_id! }, { projection: { _id: 0 } })
      .sort({ created_at: -1 })
      .toArray();
    res.json(jobs);
  }),
);

router.post(
  "/print-jobs/:jobId/reassign",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const job = await col<any>("print_jobs").findOne({ id: req.params.jobId, org_id: p.org_id! }, { projection: { _id: 0 } });
    if (!job) return res.status(404).json({ detail: "Travail introuvable" });
    const pr = await col<any>("printers").findOne({ id: req.body?.printer_id, org_id: p.org_id! });
    if (!pr) return res.status(404).json({ detail: "Imprimante introuvable" });
    job.printer_id = pr.id;
    job.printer_name = pr.display_name || pr.name;
    job.updated_at = nowIso();
    await col("print_jobs").updateOne(
      { id: job.id, org_id: p.org_id! },
      { $set: { printer_id: job.printer_id, printer_name: job.printer_name, updated_at: job.updated_at } },
    );
    res.json(job);
  }),
);

router.post(
  "/print-jobs/:jobId/reprint",
  requireTenant("jobs:reprint"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const job = await col<any>("print_jobs").findOne({ id: req.params.jobId, org_id: p.org_id! }, { projection: { _id: 0 } });
    if (!job) return res.status(404).json({ detail: "Travail introuvable" });
    const now = nowIso();
    const copy = {
      ...job,
      id: crypto.randomUUID(),
      kind: "reprint",
      reason: String(req.body?.reason || ""),
      status: "queued",
      error: null,
      requested_by: p.name,
      created_at: now,
      updated_at: now,
      printed_at: null,
    };
    await col("print_jobs").insertOne({ ...copy });
    res.json(copy);
  }),
);

router.get(
  "/shops/:shopId/print-queue",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, req.params.shopId);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const scope = req.query.scope === "today" ? "today" : "active";
    const activeStatuses = ["queued", "claimed", "spooled", "printing", "retry_wait", "failed"];
    const dayAgoIso = new Date(Date.now() - 86400 * 1000).toISOString();
    const filter =
      scope === "active"
        ? { org_id: p.org_id!, shop_id: shop.id, status: { $in: activeStatuses } }
        : { org_id: p.org_id!, shop_id: shop.id, created_at: { $gte: dayAgoIso } };
    const rows = await col("print_jobs").find(filter, { projection: { _id: 0 } }).sort({ created_at: -1 }).toArray();
    res.json(rows);
  }),
);

router.get(
  "/orders/:orderId/notifications",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const order = await orderForOrg(p.org_id!, req.params.orderId);
    if (!order) return res.status(404).json({ detail: "Commande introuvable" });
    const jobs = await col("notification_jobs").find({ order_id: order.id, org_id: p.org_id! }, { projection: { _id: 0 } }).toArray();
    res.json(jobs);
  }),
);

router.get("/notifications/status", requireTenant("devices:read"), (_req, res) => {
  res.json({ email_configured: false, sms_configured: false });
});

router.get(
  "/onboarding",
  requireTenant("shop:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const [org, printersCount, agentsCount, ordersCount] = await Promise.all([
      col<OrgRec>("organizations").findOne({ id: p.org_id! }, { projection: { onboarding: 1 } }),
      col("printers").countDocuments({ org_id: p.org_id! }),
      col("agents").countDocuments({ org_id: p.org_id!, status: "active" }),
      col("orders").countDocuments({ org_id: p.org_id! }),
    ]);
    const manual = org?.onboarding || {};
    res.json([
      { key: "pricing", label: "Vérifier vos tarifs d'impression", done: Boolean(manual.pricing), auto: false, link: "/dashboard/tarifs" },
      { key: "poster", label: "Afficher le QR code au comptoir", done: Boolean(manual.poster), auto: false, link: "/dashboard/boutique" },
      { key: "agent", label: "Installer l'agent d'impression Windows (optionnel)", done: agentsCount > 0 || Boolean(manual.agent), auto: false, link: "/dashboard/imprimantes" },
      { key: "printer", label: "Connecter une imprimante", done: printersCount > 0 || Boolean(manual.printer), auto: true, link: "/dashboard/imprimantes" },
      { key: "first_order", label: "Recevoir une première commande", done: ordersCount > 0, auto: true, link: "/dashboard" },
    ]);
  }),
);

router.post(
  "/onboarding/:step/done",
  requireTenant("shop:edit"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const step = String(req.params.step).replace(/[^a-z0-9_-]/gi, "");
    const done = req.query.done !== "false";
    const upd = await col<OrgRec>("organizations").updateOne({ id: p.org_id! }, { $set: { [`onboarding.${step}`]: done } });
    if (upd.matchedCount === 0) return res.status(404).json({ detail: "Organisation introuvable" });
    res.json({ ok: true });
  }),
);

router.get(
  "/agent-download",
  requireTenant("shop:read"),
  asyncHandler(async (_req, res) => {
    const rel = await getAgentRelease();
    const url = rel.file_key ? "/api/agent-download/file" : rel.external_url || "";
    res.json({
      available: Boolean(url),
      url,
      version: rel.version,
      notes: rel.notes,
      sha256: rel.sha256,
      size_bytes: rel.size_bytes,
    });
  }),
);

router.get(
  "/agent-download/file",
  requireTenant("shop:read"),
  asyncHandler(async (_req, res) => {
    const rel = await getAgentRelease();
    if (!rel.file_key) return res.status(404).json({ detail: "Installateur non hébergé" });
    const buf = await readFileBlob(rel.file_key);
    if (!buf) return res.status(404).json({ detail: "Fichier introuvable" });
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${rel.filename}"`);
    res.send(buf);
  }),
);

// ============================================================================
// BILLING
// ============================================================================
router.get(
  "/billing",
  requireTenant("billing:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const org = await col<OrgRec>("organizations").findOne({ id: p.org_id! });
    if (!org) return res.status(404).json({ detail: "Organisation introuvable" });
    const [settings, plans, subscription, invoices, usageShops, usagePrinters, usageStaff] = await Promise.all([
      getPlatformSettings(),
      getPlans(),
      subscriptionView(org),
      col("invoices").find({ org_id: p.org_id! }, { projection: { _id: 0 } }).sort({ created_at: -1 }).toArray(),
      col("shops").countDocuments({ org_id: p.org_id! }),
      col("printers").countDocuments({ org_id: p.org_id!, enabled: true }),
      col("memberships").countDocuments({ org_id: p.org_id!, active: true }),
    ]);
    const vatBp = settings.subscription_vat_rate_bp;
    res.json({
      subscription,
      plans: plans.filter((pl) => pl.active).sort((a, b) => a.sort - b.sort).map((pl) => planOut(pl, vatBp)),
      invoices,
      usage_shops: usageShops,
      usage_printers: usagePrinters,
      usage_staff: usageStaff,
    });
  }),
);

router.get(
  "/billing/invoices/:invoiceId",
  requireTenant("billing:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const inv = await col("invoices").findOne({ id: req.params.invoiceId, org_id: p.org_id! }, { projection: { _id: 0 } });
    if (!inv) return res.status(404).json({ detail: "Facture introuvable" });
    res.json(inv);
  }),
);

export default router;
