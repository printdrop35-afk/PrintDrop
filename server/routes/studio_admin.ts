import crypto from "node:crypto";
import { Router, type Request } from "express";
import multer from "multer";
import { listBackupRuns, runDatabaseBackup, verifyBackupRun } from "../backup.js";
import { getAiDailyLimit } from "../config.js";
import { col } from "../db.js";
import { asyncHandler } from "../middleware/security.js";
import { assertWindowsExecutable, deleteFileBlob, detectImageKind, readFileBlob, sanitizeFilename, saveFileBlob } from "../storage.js";
import {
  audit,
  getAgentRelease,
  getPlans,
  getPlatformSettings,
  newPickupCode,
  newSecretToken,
  nowIso,
  orgPrinterLabel,
  planOut,
  requirePlatform,
  requireTenant,
  sha256,
  signFileLink,
  subscriptionView,
  subscriptionViewFromData,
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
  buildTemplate,
  CATEGORIES,
  CATEGORY_BY_CODE,
  countFilePages,
  estimateDesign,
  FONTS,
  renderProductPdf,
  renderSheetPdf,
  STYLES,
} from "../studio.js";
import { htFromTtc } from "../pricing.js";

const router = Router();
const uploadStudioImg = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
const uploadAgentExe = multer({ storage: multer.memoryStorage(), limits: { fileSize: 120 * 1024 * 1024 } });

const MEDIA_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};

function pOf(req: Request): Principal {
  return (req as any).principal as Principal;
}

async function shopForOrg(orgId: string, shopId: string): Promise<ShopRec | null> {
  return col<ShopRec>("shops").findOne({ id: shopId, org_id: orgId }, { projection: { _id: 0 } });
}

function defaultBranding(shop: any) {
  return {
    business_name: shop.name,
    address: shop.address || "",
    phone: "",
    email: "",
    website: "",
    colors: ["#2563EB", "#0F172A", "#F8FAFC"],
    logo_asset_id: null,
    ...(shop.studio_branding || {}),
  };
}

function defaultStudioPricing(shop: any) {
  const cats: Record<string, any> = {};
  for (const c of CATEGORIES) {
    cats[c.code] = { enabled: true, rules: [], finishes: {}, ...(shop.studio_pricing?.categories?.[c.code] || {}) };
  }
  return { categories: cats };
}

function todayKey(orgId: string): string {
  const day = new Date().toISOString().slice(0, 10);
  return `${orgId}:${day}`;
}

function designSummary(d: any) {
  return {
    id: d.id,
    name: d.name,
    category: d.category,
    status: d.status,
    updated_at: d.updated_at,
    order_id: d.order_id || null,
    specs: d.specs,
  };
}

function formatDesignReq(r: any) {
  const cat = CATEGORY_BY_CODE.get(r.product);
  const fmt = cat?.formats.find((f) => f.code === r.format_code);
  return {
    id: r.id,
    code: r.code,
    shop_id: r.shop_id,
    product: r.product,
    product_name: cat?.name || r.product,
    format_code: r.format_code,
    format_label: fmt?.label || r.format_code,
    sides: r.sides,
    quantity: r.quantity,
    texts: r.texts || {},
    instructions: r.instructions || "",
    asset_ids: r.asset_ids || [],
    customer_name: r.customer_name,
    customer_phone: r.customer_phone,
    customer_email: r.customer_email || null,
    status: r.status,
    design_id: r.design_id || null,
    price_cents: r.price_cents ?? null,
    customer_comment: r.customer_comment || "",
    order_id: r.order_id || null,
    order_code: r.order_code || null,
    created_at: r.created_at,
    updated_at: r.updated_at,
    history: r.history || [],
  };
}

// ============================================================================
// STUDIO
// ============================================================================
router.get(
  "/shops/:shopId/studio/catalog",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, String(req.params.shopId));
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const pricing = defaultStudioPricing(shop);
    const categories = CATEGORIES.map((c) => ({
      code: c.code,
      name: c.name,
      emoji: c.emoji,
      color: c.color,
      bleed_mm: c.bleed_mm,
      safe_mm: c.safe_mm,
      formats: c.formats,
      options: c.options,
      default_qty: c.default_qty,
      mono: Boolean(c.mono),
      enabled: Boolean(pricing.categories[c.code]?.enabled ?? true),
    }));
    res.json({ categories, styles: STYLES, fonts: FONTS, ai_limit_per_day: getAiDailyLimit() });
  }),
);

router.get(
  "/shops/:shopId/studio/branding",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, String(req.params.shopId));
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    res.json(defaultBranding(shop));
  }),
);

router.put(
  "/shops/:shopId/studio/branding",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, String(req.params.shopId));
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const studio_branding = req.body || {};
    await col<ShopRec>("shops").updateOne({ id: shop.id, org_id: p.org_id! }, { $set: { studio_branding } });
    shop.studio_branding = studio_branding;
    res.json(defaultBranding(shop));
  }),
);

router.get(
  "/shops/:shopId/studio/pricing",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, String(req.params.shopId));
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    res.json(defaultStudioPricing(shop));
  }),
);

router.put(
  "/shops/:shopId/studio/pricing",
  requireTenant("pricing:edit"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, String(req.params.shopId));
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const studio_pricing = req.body || { categories: {} };
    await col<ShopRec>("shops").updateOne({ id: shop.id, org_id: p.org_id! }, { $set: { studio_pricing } });
    shop.studio_pricing = studio_pricing;
    res.json(defaultStudioPricing(shop));
  }),
);

router.get(
  "/shops/:shopId/studio/usage",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const entry = await col<{ key: string; count: number }>("studio_usage").findOne({ key: todayKey(p.org_id!) });
    res.json({ used: entry?.count || 0, limit: getAiDailyLimit() });
  }),
);

router.post(
  "/shops/:shopId/studio/assets",
  requireTenant("orders:update"),
  uploadStudioImg.single("file"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, String(req.params.shopId));
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const file = req.file;
    if (!file) return res.status(422).json({ detail: "Aucun fichier reçu" });

    let imgKind: "png" | "jpg" | "webp";
    try {
      imgKind = detectImageKind(file.buffer);
    } catch (err: any) {
      return res.status(422).json({ detail: err?.message || "Image invalide" });
    }

    const assetId = crypto.randomUUID();
    const safeName = sanitizeFilename(file.originalname || `asset.${imgKind}`, imgKind);
    const key = await saveFileBlob(file.buffer, imgKind, {
      org_id: p.org_id!,
      shop_id: shop.id,
      doc_id: assetId,
      source: "studio_upload",
      filename: safeName,
      content_type: MEDIA_TYPES[imgKind],
    });
    const asset = {
      id: assetId,
      org_id: p.org_id!,
      shop_id: shop.id,
      storage_key: key,
      mime: MEDIA_TYPES[imgKind],
      width: 800,
      height: 800,
      origin: "upload",
      created_at: nowIso(),
      created_by: p.user_id,
    };
    await col("studio_assets").insertOne(asset);
    res.json({ id: asset.id, width: asset.width, height: asset.height, mime: asset.mime });
  }),
);

// Authenticated + org-scoped asset delivery (closed unauthenticated public leak)
router.get(
  "/studio/assets/:assetId",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const a = await col<any>("studio_assets").findOne({ id: req.params.assetId, org_id: p.org_id! });
    if (!a) return res.status(404).json({ detail: "Image introuvable" });
    const buf = await readFileBlob(a.storage_key);
    if (!buf) return res.status(404).json({ detail: "Image introuvable" });
    res.setHeader("Content-Type", a.mime || "image/png");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.send(buf);
  }),
);

router.post(
  "/shops/:shopId/studio/templates",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, String(req.params.shopId));
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const cat = CATEGORY_BY_CODE.get(String(req.body?.category || ""));
    if (!cat) return res.status(422).json({ detail: "Catégorie invalide" });
    const pages = buildTemplate(cat, req.body?.specs || {}, String(req.body?.style || "Moderne"), defaultBranding(shop), req.body?.texts || {});
    res.json({ pages });
  }),
);

router.post(
  "/shops/:shopId/studio/ai/concepts",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, String(req.params.shopId));
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const cat = CATEGORY_BY_CODE.get(String(req.body?.category || ""));
    if (!cat) return res.status(422).json({ detail: "Catégorie invalide" });

    const limit = getAiDailyLimit();
    const k = todayKey(p.org_id!);
    const cur = await col<{ key: string; count: number }>("studio_usage").findOne({ key: k });
    if ((cur?.count || 0) >= limit) {
      return res.status(429).json({ detail: "Limite quotidienne de générations Studio atteinte pour aujourd'hui." });
    }
    await col("studio_usage").updateOne(
      { key: k },
      { $inc: { count: 1 }, $setOnInsert: { key: k, org_id: p.org_id!, created_at: nowIso() } },
      { upsert: true },
    );

    const baseStyle = String(req.body?.style || "Moderne");
    const styles = Array.from(new Set([baseStyle, "Minimaliste", "Élégant"])).slice(0, 3);
    const brand = defaultBranding(shop);
    const concepts = styles.map((st, i) => ({
      name: `Proposition ${i + 1} — ${st}`,
      style: st,
      pages: buildTemplate(cat, req.body?.specs || {}, st, brand, req.body?.texts || {}),
    }));
    res.json({
      source: "template",
      message: "Propositions générées à partir des modèles PrintDrop",
      concepts,
    });
  }),
);

router.post(
  "/shops/:shopId/studio/ai/image",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, String(req.params.shopId));
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const key = (process.env.GEMINI_API_KEY || "").trim();
    if (!key) {
      return res.status(503).json({ detail: "Génération d'image IA non configurée (clé GEMINI_API_KEY absente) — importez votre propre visuel" });
    }
    return res.status(503).json({ detail: "Génération d'image IA indisponible — importez un visuel JPG ou PNG" });
  }),
);

router.get(
  "/shops/:shopId/studio/designs",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, String(req.params.shopId));
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const rows = await col<any>("studio_designs")
      .find({ org_id: p.org_id!, shop_id: shop.id }, { projection: { _id: 0 } })
      .sort({ updated_at: -1 })
      .toArray();
    res.json(rows.map(designSummary));
  }),
);

router.post(
  "/shops/:shopId/studio/designs",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, String(req.params.shopId));
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const now = nowIso();
    const d = {
      id: crypto.randomUUID(),
      org_id: p.org_id!,
      shop_id: shop.id,
      category: String(req.body?.category || "flyers"),
      name: String(req.body?.name || "Nouvelle création"),
      specs: req.body?.specs || {},
      pages: req.body?.pages || [],
      status: "draft" as const,
      created_by: p.user_id,
      created_at: now,
      updated_at: now,
      approved_at: null as string | null,
      order_id: null as string | null,
    };
    await col("studio_designs").insertOne({ ...d });
    res.json(d);
  }),
);

router.get(
  "/studio/designs/:designId",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const d = await col<any>("studio_designs").findOne({ id: req.params.designId, org_id: p.org_id! }, { projection: { _id: 0 } });
    if (!d) return res.status(404).json({ detail: "Création introuvable" });
    res.json(d);
  }),
);

router.put(
  "/studio/designs/:designId",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const d = await col<any>("studio_designs").findOne({ id: req.params.designId, org_id: p.org_id! }, { projection: { _id: 0 } });
    if (!d) return res.status(404).json({ detail: "Création introuvable" });
    const updates: Record<string, any> = { updated_at: nowIso() };
    if (req.body?.name !== undefined) updates.name = String(req.body.name);
    if (req.body?.specs !== undefined) updates.specs = req.body.specs;
    if (req.body?.pages !== undefined) updates.pages = req.body.pages;
    if (req.body?.category !== undefined) updates.category = req.body.category;
    await col("studio_designs").updateOne({ id: d.id, org_id: p.org_id! }, { $set: updates });
    res.json({ ...d, ...updates });
  }),
);

router.delete(
  "/studio/designs/:designId",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const del = await col("studio_designs").deleteOne({ id: req.params.designId, org_id: p.org_id! });
    if (del.deletedCount === 0) return res.status(404).json({ detail: "Création introuvable" });
    res.json({ ok: true });
  }),
);

router.post(
  "/studio/designs/:designId/approve",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const d = await col<any>("studio_designs").findOne({ id: req.params.designId, org_id: p.org_id! }, { projection: { _id: 0 } });
    if (!d) return res.status(404).json({ detail: "Création introuvable" });
    const now = nowIso();
    await col("studio_designs").updateOne(
      { id: d.id, org_id: p.org_id! },
      { $set: { status: "approved", approved_at: now, updated_at: now } },
    );
    res.json({ ...d, status: "approved", approved_at: now, updated_at: now });
  }),
);

router.get(
  "/studio/designs/:designId/estimate",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const d = await col<any>("studio_designs").findOne({ id: req.params.designId, org_id: p.org_id! }, { projection: { _id: 0 } });
    if (!d) return res.status(404).json({ detail: "Création introuvable" });
    const shop = await shopForOrg(p.org_id!, d.shop_id);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    res.json(estimateDesign(shop, d));
  }),
);

router.get(
  "/studio/designs/:designId/pdf",
  requireTenant("documents:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const d = await col<any>("studio_designs").findOne({ id: req.params.designId, org_id: p.org_id! }, { projection: { _id: 0 } });
    if (!d) return res.status(404).json({ detail: "Création introuvable" });
    const layout = req.query.layout === "sheet" ? "sheet" : "product";
    const bytes = layout === "sheet" ? (await renderSheetPdf(d))[0] : await renderProductPdf(d);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(d.name)}-${layout}.pdf"`);
    res.send(Buffer.from(bytes));
  }),
);

router.post(
  "/studio/designs/:designId/print-job",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const d = await col<any>("studio_designs").findOne({ id: req.params.designId, org_id: p.org_id! }, { projection: { _id: 0 } });
    if (!d) return res.status(404).json({ detail: "Création introuvable" });
    const shop = await shopForOrg(p.org_id!, d.shop_id);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });

    const est = estimateDesign(shop, d);
    const amount = req.body?.amount_cents != null ? Number(req.body.amount_cents) : est.total_cents;
    if (amount == null || amount < 0) {
      return res.status(422).json({ detail: "Renseignez un montant ou configurez les tarifs du studio" });
    }

    const [pdfBytes, paper, perSheet] = await renderSheetPdf(d);
    const buf = Buffer.from(pdfBytes);
    const pagesCount = await countFilePages(buf, "pdf");
    const docId = crypto.randomUUID();
    const filename = sanitizeFilename(`${d.name}.pdf`, "pdf");
    const key = await saveFileBlob(buf, "pdf", {
      org_id: shop.org_id,
      shop_id: shop.id,
      doc_id: docId,
      source: "studio",
      filename,
      content_type: "application/pdf",
    });

    const now = nowIso();
    const orderId = crypto.randomUUID();
    const qty = Number(d.specs?.quantity || 1);
    const sheets = Math.max(1, Math.ceil(qty / Math.max(1, perSheet)));

    await col<DocRec>("documents").insertOne({
      id: docId,
      org_id: shop.org_id,
      shop_id: shop.id,
      order_id: orderId,
      filename,
      kind: "pdf",
      page_count: pagesCount,
      size_bytes: buf.length,
      storage_key: key,
      token_hash: sha256(newSecretToken()),
      status: "attached",
      source: "studio",
      studio_design_id: d.id,
      created_at: now,
    });

    const [settings, code, printerPlan, dr] = await Promise.all([
      getPlatformSettings(),
      newPickupCode(),
      orgPrinterLabel(shop.org_id),
      col<any>("design_requests").findOne({ design_id: d.id, org_id: p.org_id! }),
    ]);

    const vatBp = settings.shop_vat_rate_bp;
    const ht = htFromTtc(amount, vatBp);

    const order: OrderRec = {
      id: orderId,
      code,
      active_code: code,
      org_id: shop.org_id,
      shop_id: shop.id,
      shop_name: shop.name,
      shop_slug: shop.slug,
      service: "print",
      customer_name: String(req.body?.customer_name || dr?.customer_name || "").trim() || "Client Studio",
      customer_phone: dr?.customer_phone || "",
      customer_email: dr?.customer_email || null,
      notify: false,
      phone_digits: dr?.phone_digits || "",
      note: `Studio : ${d.name} (${qty} ex.)`,
      lines: [
        {
          kind: "print",
          label: `${d.name} (${qty} ex. · ${paper})`,
          document_id: docId,
          filename,
          options: { paper_size: paper, color: d.specs?.color || "color", duplex: false, copies: sheets, page_range: "" },
          pages: pagesCount,
          copies: sheets,
          sheets,
          unit_cents: Math.round(amount / Math.max(1, qty)),
          subtotal_cents: amount,
          document_pages: pagesCount,
          selected_pages: null,
        },
      ],
      total_cents: amount,
      currency: "EUR",
      total_ht_cents: ht,
      vat_cents: amount - ht,
      vat_rate_bp: vatBp,
      discount_cents: 0,
      promo_code: null,
      status: "pending",
      payment_status: "unpaid",
      payment_method: null,
      paid_at: null,
      created_at: now,
      updated_at: now,
      history: [{ status: "pending", at: now, by: p.name }],
      printer_plan: printerPlan,
      source: "studio",
    };

    await col<OrderRec>("orders").insertOne({ ...order });
    await col("studio_designs").updateOne({ id: d.id, org_id: p.org_id! }, { $set: { order_id: orderId, updated_at: now } });

    if (dr) {
      const drEvent = { status: "ordered", at: now, by: p.name, comment: `Commande #${code}` };
      await col("design_requests").updateOne(
        { id: dr.id, org_id: p.org_id! },
        {
          $set: { status: "ordered", order_id: orderId, order_code: code, updated_at: now },
          $push: { history: drEvent } as any,
        },
      );
    }

    await audit("studio.print_job", { principal: p, resourceType: "order", resourceId: orderId, details: { design_id: d.id } });
    res.json({ order_id: orderId, code, total_cents: amount, paper, copies_per_sheet: perSheet, sheets });
  }),
);

// ============================================================================
// STUDIO DESIGN REQUESTS
// ============================================================================
router.get(
  "/shops/:shopId/studio/requests",
  requireTenant("orders:read"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const shop = await shopForOrg(p.org_id!, String(req.params.shopId));
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const rows = await col<any>("design_requests")
      .find({ org_id: p.org_id!, shop_id: shop.id }, { projection: { _id: 0 } })
      .sort({ created_at: -1 })
      .toArray();
    res.json(rows.map(formatDesignReq));
  }),
);

router.post(
  "/studio/requests/:reqId/start",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const r = await col<any>("design_requests").findOne({ id: req.params.reqId, org_id: p.org_id! });
    if (!r) return res.status(404).json({ detail: "Demande introuvable" });
    const shop = await shopForOrg(p.org_id!, r.shop_id);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });

    let designId = r.design_id;
    const now = nowIso();
    if (!designId) {
      const cat = CATEGORY_BY_CODE.get(r.product) || CATEGORIES[0];
      const fmt = cat.formats.find((f) => f.code === r.format_code) || cat.formats[0];
      const specs = {
        format_code: fmt.code,
        width_mm: fmt.width_mm,
        height_mm: fmt.height_mm,
        bleed_mm: cat.bleed_mm,
        safe_mm: cat.safe_mm,
        quantity: r.quantity || cat.default_qty,
        color: "color" as const,
        options: { sides: r.sides || "Recto" },
      };
      const pages = buildTemplate(cat, specs, "Moderne", defaultBranding(shop), r.texts || {});
      designId = crypto.randomUUID();
      await col("studio_designs").insertOne({
        id: designId,
        org_id: p.org_id!,
        shop_id: shop.id,
        category: cat.code,
        name: `${cat.name} — ${r.customer_name || r.code}`,
        specs,
        pages,
        status: "draft",
        created_by: p.user_id,
        created_at: now,
        updated_at: now,
        approved_at: null,
        order_id: null,
      });
    }

    const event = { status: "in_progress", at: now, by: p.name, comment: "" };
    await col("design_requests").updateOne(
      { id: r.id, org_id: p.org_id! },
      { $set: { design_id: designId, status: "in_progress", updated_at: now }, $push: { history: event } as any },
    );
    res.json({ design_id: designId });
  }),
);

router.post(
  "/studio/requests/:reqId/send-proof",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const r = await col<any>("design_requests").findOne({ id: req.params.reqId, org_id: p.org_id! }, { projection: { _id: 0 } });
    if (!r) return res.status(404).json({ detail: "Demande introuvable" });
    const d = r.design_id
      ? await col<any>("studio_designs").findOne({ id: r.design_id, org_id: p.org_id! })
      : null;
    if (!d) return res.status(409).json({ detail: "Créez d'abord la maquette avant d'envoyer le BAT" });
    const priceCents = Number(req.body?.price_cents ?? 0);
    if (!Number.isFinite(priceCents) || priceCents <= 0) return res.status(422).json({ detail: "Prix invalide" });

    const now = nowIso();
    const roundedPrice = Math.round(priceCents);
    const proofPages = JSON.parse(JSON.stringify(d.pages || []));
    const proofSpecs = JSON.parse(JSON.stringify(d.specs || {}));
    const event = { status: "proof_sent", at: now, by: p.name, comment: "" };

    await col("design_requests").updateOne(
      { id: r.id, org_id: p.org_id! },
      {
        $set: {
          status: "proof_sent",
          price_cents: roundedPrice,
          proof_pages: proofPages,
          proof_specs: proofSpecs,
          updated_at: now,
        },
        $push: { history: event } as any,
      },
    );

    res.json(
      formatDesignReq({
        ...r,
        status: "proof_sent",
        price_cents: roundedPrice,
        updated_at: now,
        history: [...(r.history || []), event],
      }),
    );
  }),
);

router.post(
  "/studio/requests/:reqId/cancel",
  requireTenant("orders:update"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const r = await col<any>("design_requests").findOne({ id: req.params.reqId, org_id: p.org_id! }, { projection: { _id: 0 } });
    if (!r) return res.status(404).json({ detail: "Demande introuvable" });
    const now = nowIso();
    const event = { status: "cancelled", at: now, by: p.name, comment: "" };
    await col("design_requests").updateOne(
      { id: r.id, org_id: p.org_id! },
      { $set: { status: "cancelled", updated_at: now }, $push: { history: event } as any },
    );
    res.json(formatDesignReq({ ...r, status: "cancelled", updated_at: now, history: [...(r.history || []), event] }));
  }),
);

// ============================================================================
// SUPERADMIN
// ============================================================================
async function adminOrgRow(org: OrgRec, graceDays: number, plans: PlanRec[]) {
  const [owner, shopsCount, ordersCount, docsCount, orgPayments] = await Promise.all([
    col<UserRec>("users").findOne({ id: org.owner_id }, { projection: { email: 1, name: 1 } }),
    col("shops").countDocuments({ org_id: org.id }),
    col("orders").countDocuments({ org_id: org.id }),
    col("documents").countDocuments({ org_id: org.id }),
    col<PaymentRec>("payments").find({ org_id: org.id }, { projection: { amount_cents: 1 } }).toArray(),
  ]);
  const planCode = org.subscription?.plan_code || org.plan;
  const plan = plans.find((pl) => pl.code === planCode);
  return {
    id: org.id,
    name: org.name,
    status: org.status,
    plan: planCode,
    subscription: subscriptionViewFromData(org, graceDays, plans),
    owner_email: owner?.email || "",
    owner_name: owner?.name || "",
    owner_phone: org.phone || "",
    siret: org.siret || "",
    printer_plan: plan ? `PRINTER ${plan.max_shops}` : "",
    shops_count: shopsCount,
    orders_count: ordersCount,
    documents_count: docsCount,
    payments_count: orgPayments.length,
    revenue_cents: orgPayments.reduce((acc, pm) => acc + Number(pm.amount_cents || 0), 0),
    created_at: org.created_at,
  };
}

router.get(
  "/admin/stats",
  requirePlatform("platform:read"),
  asyncHandler(async (_req, res) => {
    const [organizations, activeOrganizations, shops, users, orders, payAgg] = await Promise.all([
      col("organizations").countDocuments({}),
      col("organizations").countDocuments({ status: "active" }),
      col("shops").countDocuments({}),
      col("users").countDocuments({}),
      col("orders").countDocuments({}),
      col("payments")
        .aggregate([{ $group: { _id: null, total: { $sum: "$amount_cents" } } }])
        .toArray(),
    ]);
    res.json({
      organizations,
      active_organizations: activeOrganizations,
      shops,
      users,
      orders,
      revenue_cents: Number(payAgg[0]?.total || 0),
    });
  }),
);

router.get(
  "/admin/organizations",
  requirePlatform("platform:read"),
  asyncHandler(async (req, res) => {
    const q = String(req.query.q || "").trim().toLowerCase();
    const [orgs, settings, plans] = await Promise.all([
      col<OrgRec>("organizations").find({}, { projection: { _id: 0 } }).sort({ created_at: -1 }).toArray(),
      getPlatformSettings(),
      getPlans(),
    ]);
    const rows = await Promise.all(orgs.map((o) => adminOrgRow(o, settings.grace_days, plans)));
    const filtered = rows.filter((row) => {
      if (!q) return true;
      return (
        row.name.toLowerCase().includes(q) ||
        row.owner_email.toLowerCase().includes(q) ||
        row.owner_name.toLowerCase().includes(q) ||
        row.owner_phone.toLowerCase().includes(q) ||
        row.siret.toLowerCase().includes(q)
      );
    });
    res.json(filtered);
  }),
);

router.patch(
  "/admin/organizations/:orgId",
  requirePlatform("platform:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const org = await col<OrgRec>("organizations").findOne({ id: req.params.orgId }, { projection: { _id: 0 } });
    if (!org) return res.status(404).json({ detail: "Organisation introuvable" });
    if (req.body?.status === "active" || req.body?.status === "suspended") {
      org.status = req.body.status;
      await col<OrgRec>("organizations").updateOne({ id: org.id }, { $set: { status: org.status } });
    }
    await audit("admin.org.update", {
      principal: p,
      orgId: org.id,
      resourceType: "organization",
      resourceId: org.id,
      details: { status: org.status },
    });
    const [settings, plans] = await Promise.all([getPlatformSettings(), getPlans()]);
    res.json(await adminOrgRow(org, settings.grace_days, plans));
  }),
);

router.get(
  "/admin/organizations/:orgId/details",
  requirePlatform("platform:read"),
  asyncHandler(async (req, res) => {
    const org = await col<OrgRec>("organizations").findOne({ id: req.params.orgId }, { projection: { _id: 0 } });
    if (!org) return res.status(404).json({ detail: "Organisation introuvable" });

    const [settings, plans, shopsRaw, mems, ordersRaw, docsRaw, paymentsRaw, activity] = await Promise.all([
      getPlatformSettings(),
      getPlans(),
      col<ShopRec>("shops").find({ org_id: org.id }, { projection: { _id: 0 } }).toArray(),
      col<MembershipRec>("memberships").find({ org_id: org.id }, { projection: { _id: 0 } }).toArray(),
      col<OrderRec>("orders").find({ org_id: org.id }, { projection: { _id: 0 } }).sort({ created_at: -1 }).toArray(),
      col<DocRec>("documents").find({ org_id: org.id }, { projection: { _id: 0 } }).sort({ created_at: -1 }).toArray(),
      col<PaymentRec>("payments").find({ org_id: org.id }, { projection: { _id: 0 } }).sort({ created_at: -1 }).toArray(),
      col<any>("audit_logs").find({ org_id: org.id }, { projection: { _id: 0 } }).sort({ at: -1 }).limit(100).toArray(),
    ]);

    const row = await adminOrgRow(org, settings.grace_days, plans);
    const printerLabel = row.printer_plan;
    const shops = shopsRaw.map((s) => ({
      id: s.id,
      name: s.name,
      city: s.city,
      address: s.address,
      slug: s.slug,
      created_at: s.created_at,
    }));

    const userIds = mems.map((m) => m.user_id);
    const users = userIds.length
      ? await col<UserRec>("users").find({ id: { $in: userIds } }, { projection: { id: 1, name: 1, email: 1 } }).toArray()
      : [];
    const userById = new Map(users.map((u) => [u.id, u]));
    const staff = mems.map((m) => {
      const u = userById.get(m.user_id);
      return { name: u?.name || "", email: u?.email || "", role: m.role, active: m.active };
    });

    const orderById = new Map(ordersRaw.map((o) => [o.id, o]));
    const orders = ordersRaw.map((o) => ({
      id: o.id,
      code: o.code,
      customer: o.customer_name,
      documents: (o.lines || []).filter((l: any) => l.filename).map((l: any) => l.filename),
      printer_plan: o.printer_plan || printerLabel,
      created_at: o.created_at,
      total_cents: o.total_cents,
      payment_status: o.payment_status,
      status: o.status,
      completed_at: o.status === "picked_up" || o.status === "delivered" ? o.updated_at : null,
    }));

    const documents = docsRaw.map((d) => {
      const ord = d.order_id ? orderById.get(d.order_id) : null;
      return {
        id: d.id,
        filename: d.filename,
        kind: d.kind,
        source: d.source || "upload",
        customer: ord?.customer_name || "Client",
        created_at: d.created_at,
        order_code: ord?.code || null,
        printer_plan: printerLabel,
        status: d.status,
        viewable: d.status !== "purged" && Boolean(d.storage_key),
      };
    });

    const payments = paymentsRaw.map((pm) => {
      const ord = orderById.get(pm.order_id);
      return {
        id: pm.id,
        reference: pm.id.slice(0, 8).toUpperCase(),
        customer: ord?.customer_name || "Client",
        created_at: pm.created_at,
        amount_cents: pm.amount_cents,
        method: pm.method,
        status: "succeeded" as const,
        order_code: ord?.code || null,
        printer_plan: printerLabel,
      };
    });

    const custMap = new Map<string, any>();
    for (const o of ordersRaw) {
      const key = `${o.customer_name}|${o.customer_phone}|${o.customer_email || ""}`;
      const cur = custMap.get(key) || {
        name: o.customer_name,
        email: o.customer_email || "",
        phone: o.customer_phone || "",
        first_order_at: o.created_at,
        orders_count: 0,
        total_cents: 0,
        order_codes: [] as string[],
      };
      cur.orders_count++;
      if (o.status !== "cancelled") cur.total_cents += Number(o.total_cents || 0);
      cur.order_codes.push(o.code);
      custMap.set(key, cur);
    }

    res.json({
      org: row,
      shops,
      staff,
      documents,
      payments,
      payment_summary: {
        total: payments.length,
        succeeded: payments.length,
        pending: 0,
        failed: 0,
        refunds: 0,
        revenue_cents: payments.reduce((acc, pm) => acc + pm.amount_cents, 0),
      },
      orders,
      customers: Array.from(custMap.values()),
      activity,
    });
  }),
);

router.post(
  "/admin/organizations/:orgId/documents/:docId/link",
  requirePlatform("platform:read"),
  asyncHandler(async (req, res) => {
    const doc = await col<DocRec>("documents").findOne({ id: req.params.docId, org_id: req.params.orgId });
    if (!doc || doc.status === "purged" || !doc.storage_key) {
      return res.status(410).json({ detail: "Document indisponible" });
    }
    const { exp, sig } = signFileLink(doc.id, 300);
    res.json({ url: `/api/files/${doc.id}?exp=${exp}&sig=${sig}` });
  }),
);

router.patch(
  "/admin/organizations/:orgId/subscription",
  requirePlatform("platform:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const org = await col<OrgRec>("organizations").findOne({ id: req.params.orgId });
    if (!org) return res.status(404).json({ detail: "Organisation introuvable" });
    const settings = await getPlatformSettings();
    const { plan_code, period, status, period_end } = req.body || {};

    if (plan_code) {
      org.subscription.plan_code = plan_code;
      org.plan = plan_code;
    }
    if (period) org.subscription.period = period;
    if (status === "trialing") {
      org.subscription.status = "trialing";
      org.subscription.trial_ends_at = new Date(Date.now() + settings.trial_days * 86400 * 1000).toISOString();
      org.subscription.granted_by_admin = false;
    } else if (status === "active") {
      org.subscription.status = "active";
      org.subscription.current_period_end = period_end || new Date(Date.now() + 30 * 86400 * 1000).toISOString();
      org.subscription.granted_by_admin = true;
    } else if (status === "canceled") {
      org.subscription.status = "canceled";
    }
    org.subscription.updated_at = nowIso();

    await col<OrgRec>("organizations").updateOne(
      { id: org.id },
      { $set: { plan: org.plan, subscription: org.subscription } },
    );
    await audit("admin.subscription.update", {
      principal: p,
      orgId: org.id,
      resourceType: "organization",
      resourceId: org.id,
      details: org.subscription,
    });
    res.json(await subscriptionView(org));
  }),
);

router.get(
  "/admin/audit",
  requirePlatform("platform:read"),
  asyncHandler(async (_req, res) => {
    const logs = await col("audit_logs").find({}, { projection: { _id: 0 } }).sort({ at: -1 }).limit(200).toArray();
    res.json(logs);
  }),
);

router.get(
  "/admin/plans",
  requirePlatform("platform:read"),
  asyncHandler(async (_req, res) => {
    const [plans, settings] = await Promise.all([getPlans(), getPlatformSettings()]);
    res.json(plans.map((pl) => planOut(pl, settings.subscription_vat_rate_bp)));
  }),
);

router.put(
  "/admin/plans/:code",
  requirePlatform("platform:manage"),
  asyncHandler(async (req, res) => {
    const plan = await col<PlanRec>("plans").findOne({ code: req.params.code }, { projection: { _id: 0 } });
    if (!plan) return res.status(404).json({ detail: "Offre introuvable" });
    const body = req.body || {};
    if (body.name !== undefined) plan.name = String(body.name);
    if (body.description !== undefined) plan.description = String(body.description);
    if (body.prices_ht !== undefined) plan.prices_ht = body.prices_ht;
    if (Array.isArray(body.features)) plan.features = body.features.map((x: any) => String(x)).filter(Boolean);
    if (body.max_shops !== undefined) plan.max_shops = Math.max(1, Number(body.max_shops));
    if (body.max_staff !== undefined) plan.max_staff = Math.max(1, Number(body.max_staff));
    if (body.active !== undefined) plan.active = Boolean(body.active);
    if (body.sort !== undefined) plan.sort = Number(body.sort);
    await col<PlanRec>("plans").updateOne({ code: plan.code }, { $set: plan });
    const settings = await getPlatformSettings();
    res.json(planOut(plan, settings.subscription_vat_rate_bp));
  }),
);

router.get(
  "/admin/settings",
  requirePlatform("platform:read"),
  asyncHandler(async (_req, res) => {
    const settings = await getPlatformSettings();
    res.json(settings);
  }),
);

router.put(
  "/admin/settings",
  requirePlatform("platform:manage"),
  asyncHandler(async (req, res) => {
    const current = await getPlatformSettings();
    const body = req.body || {};
    const updated = {
      ...current,
      shop_vat_rate_bp: Number(body.shop_vat_rate_bp ?? current.shop_vat_rate_bp),
      subscription_vat_rate_bp: Number(body.subscription_vat_rate_bp ?? current.subscription_vat_rate_bp),
      trial_days: Number(body.trial_days ?? current.trial_days),
      grace_days: Number(body.grace_days ?? current.grace_days),
      company_name: String(body.company_name ?? current.company_name),
      company_address: String(body.company_address ?? current.company_address),
      company_siret: String(body.company_siret ?? current.company_siret),
      company_vat_number: String(body.company_vat_number ?? current.company_vat_number),
      company_email: String(body.company_email ?? current.company_email),
    };
    await col("platform_settings").updateOne({ _key: "default" }, { $set: updated }, { upsert: true });
    res.json(updated);
  }),
);

router.get(
  "/admin/invoices",
  requirePlatform("platform:read"),
  asyncHandler(async (_req, res) => {
    const invoices = await col("invoices").find({}, { projection: { _id: 0 } }).sort({ created_at: -1 }).toArray();
    res.json(invoices);
  }),
);

function releaseOut(rel: Awaited<ReturnType<typeof getAgentRelease>>) {
  return {
    url: rel.file_key ? "/api/agent-download/file" : rel.external_url,
    external_url: rel.external_url,
    version: rel.version,
    notes: rel.notes,
    updated_at: rel.updated_at,
    filename: rel.file_key ? rel.filename : "",
    sha256: rel.sha256,
    size_bytes: rel.size_bytes,
  };
}

router.get(
  "/admin/agent-release",
  requirePlatform("platform:read"),
  asyncHandler(async (_req, res) => {
    const rel = await getAgentRelease();
    res.json(releaseOut(rel));
  }),
);

router.put(
  "/admin/agent-release",
  requirePlatform("platform:manage"),
  asyncHandler(async (req, res) => {
    const rel = await getAgentRelease();
    const { url = "", version = "", notes = "" } = req.body || {};
    rel.external_url = String(url).trim();
    if (!rel.file_key) rel.url = rel.external_url;
    if (version) rel.version = String(version).trim();
    rel.notes = String(notes).trim();
    rel.updated_at = nowIso();
    await col("agent_release").updateOne({ _key: "default" }, { $set: rel }, { upsert: true });
    res.json(releaseOut(rel));
  }),
);

router.post(
  "/admin/agent-release/upload",
  requirePlatform("platform:manage"),
  uploadAgentExe.single("file"),
  asyncHandler(async (req, res) => {
    const file = req.file;
    if (!file) return res.status(422).json({ detail: "Aucun fichier reçu" });
    try {
      assertWindowsExecutable(file.buffer);
    } catch (err: any) {
      return res.status(422).json({ detail: err?.message || "Fichier invalide" });
    }
    const rel = await getAgentRelease();
    if (rel.file_key) {
      await deleteFileBlob(rel.file_key).catch(() => undefined);
    }
    const safeName = sanitizeFilename(file.originalname || "PrintDrop-Setup.exe", "exe");
    const key = await saveFileBlob(file.buffer, "exe", {
      source: "agent_release",
      filename: safeName,
      content_type: "application/octet-stream",
    });
    const verMatch = safeName.match(/(\d+\.\d+\.\d+)/);
    rel.file_key = key;
    rel.filename = safeName;
    rel.size_bytes = file.buffer.length;
    rel.sha256 = crypto.createHash("sha256").update(file.buffer).digest("hex");
    if (verMatch) rel.version = verMatch[1];
    if (req.query.notes) rel.notes = String(req.query.notes);
    rel.updated_at = nowIso();
    await col("agent_release").updateOne({ _key: "default" }, { $set: rel }, { upsert: true });
    res.json(releaseOut(rel));
  }),
);

router.delete(
  "/admin/agent-release/file",
  requirePlatform("platform:manage"),
  asyncHandler(async (_req, res) => {
    const rel = await getAgentRelease();
    if (rel.file_key) {
      await deleteFileBlob(rel.file_key).catch(() => undefined);
    }
    rel.file_key = "";
    rel.sha256 = "";
    rel.size_bytes = 0;
    rel.updated_at = nowIso();
    await col("agent_release").updateOne({ _key: "default" }, { $set: rel }, { upsert: true });
    res.json(releaseOut(rel));
  }),
);

router.get(
  "/admin/contact-messages",
  requirePlatform("platform:read"),
  asyncHandler(async (_req, res) => {
    const msgs = await col("contact_messages").find({}, { projection: { _id: 0 } }).sort({ created_at: -1 }).toArray();
    res.json(msgs);
  }),
);

router.patch(
  "/admin/contact-messages/:msgId",
  requirePlatform("platform:manage"),
  asyncHandler(async (req, res) => {
    const msg = await col<any>("contact_messages").findOne({ id: req.params.msgId }, { projection: { _id: 0 } });
    if (!msg) return res.status(404).json({ detail: "Message introuvable" });
    msg.handled = Boolean(req.body?.handled);
    msg.handled_at = msg.handled ? nowIso() : null;
    await col("contact_messages").updateOne({ id: msg.id }, { $set: { handled: msg.handled, handled_at: msg.handled_at } });
    res.json(msg);
  }),
);

// ---------- Superadmin Backups ----------
router.get(
  "/admin/backups",
  requirePlatform("platform:read"),
  asyncHandler(async (_req, res) => {
    res.json(await listBackupRuns(30));
  }),
);

router.post(
  "/admin/backups",
  requirePlatform("platform:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    const run = await runDatabaseBackup("manual", p.email);
    await audit("admin.backup.run", {
      principal: p,
      orgId: null,
      resourceType: "backup",
      resourceId: run.id,
      details: { size_bytes: run.size_bytes, files: run.gridfs_files_count },
    });
    res.json(run);
  }),
);

router.post(
  "/admin/backups/:backupId/verify",
  requirePlatform("platform:manage"),
  asyncHandler(async (req, res) => {
    const p = pOf(req);
    try {
      const report = await verifyBackupRun(String(req.params.backupId));
      await audit("admin.backup.verify", {
        principal: p,
        orgId: null,
        resourceType: "backup",
        resourceId: report.backup_id,
        details: report,
      });
      res.json(report);
    } catch (err: any) {
      res.status(404).json({ detail: err?.message || "Sauvegarde introuvable" });
    }
  }),
);

export default router;
