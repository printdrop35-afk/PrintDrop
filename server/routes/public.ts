import crypto from "node:crypto";
import { Router } from "express";
import multer from "multer";
import { col } from "../db.js";
import { asyncHandler, rateLimit } from "../middleware/security.js";
import { detectImageKind, readFileBlob, sanitizeFilename, saveFileBlob } from "../storage.js";
import {
  audit,
  getAgentRelease,
  getPlans,
  getPlatformSettings,
  newPickupCode,
  newSecretToken,
  nowIso,
  orgCanTakeOrders,
  orgPrinterLabel,
  requestOrigin,
  sha256,
  verifyFileLink,
  type DocRec,
  type OrderRec,
  type OrgRec,
  type ShopRec,
} from "../store.js";
import { finalizeQuote, priceExtras, pricePrint, priceServices, publicPricing } from "../pricing.js";
import { AI_DOC_TEMPLATES, AI_TEMPLATE_BY_CODE, generateAiDocDraft, PRODOCONLINE_CATALOGUE_URL, renderAiDocPdf } from "../ai_docs.js";
import { CATEGORY_BY_CODE, countFilePages, detectFileKind } from "../studio.js";

const router = Router();
const uploadDoc = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
const uploadDesignImg = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const MEDIA_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};

const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 45,
  keyPrefix: "pub-upload",
  message: "Trop d'envois de fichiers. Réessayez dans quelques minutes.",
});

const orderLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  keyPrefix: "pub-order",
  message: "Trop de requêtes sur les commandes. Réessayez dans quelques instants.",
});

const trackLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  keyPrefix: "pub-track",
  message: "Trop de recherches de commande. Réessayez dans quelques minutes.",
});

const contactLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 12,
  keyPrefix: "pub-contact",
  message: "Trop de messages envoyés. Réessayez plus tard.",
});

const aiDocLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  keyPrefix: "pub-aidoc",
  message: "Trop de générations de documents. Réessayez dans quelques minutes.",
});

const phoneDigits = (phone: string) => (phone || "").replace(/\D/g, "");

async function getPublicShop(slug: string | string[]): Promise<ShopRec | null> {
  const s0 = Array.isArray(slug) ? slug[0] : slug;
  const shop = await col<ShopRec>("shops").findOne({ slug: s0 }, { projection: { _id: 0 } });
  if (!shop) return null;
  const org = await col<OrgRec>("organizations").findOne(
    { id: shop.org_id, status: "active" },
    { projection: { _id: 1 } },
  );
  return org ? shop : null;
}

// ---------- Marketing site ----------
router.get(
  "/public/plans",
  asyncHandler(async (_req, res) => {
    const allPlans = await getPlans();
    const plans = allPlans
      .filter((p) => p.active)
      .sort((a, b) => a.sort - b.sort)
      .map((p) => ({
        code: p.code,
        name: p.name,
        description: p.description,
        features: p.features,
        monthly_ht_cents: p.prices_ht.monthly,
        yearly_ht_cents: p.prices_ht.yearly,
      }));
    res.json(plans);
  }),
);

router.get(
  "/public/agent-version",
  asyncHandler(async (_req, res) => {
    const rel = await getAgentRelease();
    res.json({ version: rel.version });
  }),
);

router.get("/public/tracking", (_req, res) => {
  res.json({
    ads_purchase_send_to: (process.env.GOOGLE_ADS_PURCHASE_SEND_TO || "").trim(),
    ads_signup_send_to: (process.env.GOOGLE_ADS_SIGNUP_SEND_TO || "").trim(),
  });
});

router.post(
  "/public/contact",
  contactLimiter,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    if (body.website) return res.json({ ok: true, delivered: false });
    const cleanEmail = String(body.email || "").trim().toLowerCase();
    const name = String(body.name || "").trim();
    if (!name || !cleanEmail.includes("@")) {
      return res.status(422).json({ detail: "Nom et e-mail valides requis" });
    }
    const msg = {
      id: crypto.randomUUID(),
      kind: body.kind === "demo" ? "demo" : "contact",
      name: name.slice(0, 120),
      business: String(body.business || "").trim().slice(0, 150),
      city: String(body.city || "").trim().slice(0, 100),
      phone: String(body.phone || "").trim().slice(0, 40),
      email: cleanEmail.slice(0, 200),
      subject: (String(body.subject || "").trim() || (body.kind === "demo" ? "Demande de démo" : "")).slice(0, 200),
      message: String(body.message || "").trim().slice(0, 5000),
      created_at: nowIso(),
      delivered: false,
      handled: false,
      handled_at: null,
    };
    await col("contact_messages").insertOne(msg);
    res.json({ ok: true, delivered: false });
  }),
);

// ---------- Customer portal ----------
router.get(
  "/public/shops/:slug",
  asyncHandler(async (req, res) => {
    const shop = await getPublicShop(req.params.slug);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    const [canTake, settings] = await Promise.all([orgCanTakeOrders(shop.org_id), getPlatformSettings()]);
    const accepting = shop.accepting_orders && canTake;
    res.json({
      slug: shop.slug,
      name: shop.name,
      city: shop.city,
      address: shop.address,
      accepting_orders: accepting,
      pricing: publicPricing(shop.pricing, settings.shop_vat_rate_bp),
    });
  }),
);

router.post(
  "/public/shops/:slug/documents",
  uploadLimiter,
  uploadDoc.single("file"),
  asyncHandler(async (req, res) => {
    const shop = await getPublicShop(String(req.params.slug));
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    if (!shop.accepting_orders || !(await orgCanTakeOrders(shop.org_id))) {
      return res.status(409).json({ detail: "Cette boutique n'accepte pas de commandes pour le moment" });
    }
    const file = req.file;
    if (!file) return res.status(422).json({ detail: "Aucun fichier reçu" });

    let kind: "pdf" | "png" | "jpg" | "docx";
    let pageCount = 1;
    try {
      kind = detectFileKind(file.buffer);
      if (kind === "docx") {
        return res.status(422).json({
          detail: "Conversion Word indisponible sur ce serveur — enregistrez votre document en PDF puis réessayez",
        });
      }
      pageCount = await countFilePages(file.buffer, kind);
    } catch (err: any) {
      return res.status(422).json({ detail: err?.message || "Fichier invalide" });
    }

    const docId = crypto.randomUUID();
    const filename = sanitizeFilename(file.originalname || `document.${kind}`, kind);
    const key = await saveFileBlob(file.buffer, kind, {
      org_id: shop.org_id,
      shop_id: shop.id,
      doc_id: docId,
      source: "upload",
      filename,
      content_type: MEDIA_TYPES[kind],
    });
    const token = newSecretToken();
    const doc: DocRec = {
      id: docId,
      org_id: shop.org_id,
      shop_id: shop.id,
      order_id: null,
      filename,
      kind,
      page_count: pageCount,
      size_bytes: file.buffer.length,
      storage_key: key,
      token_hash: sha256(token),
      status: "uploaded",
      source: "upload",
      created_at: nowIso(),
    };
    await col<DocRec>("documents").insertOne({ ...doc });
    res.json({
      id: doc.id,
      filename,
      kind,
      page_count: pageCount,
      size_bytes: doc.size_bytes,
      upload_token: token,
    });
  }),
);

async function buildQuoteForShop(shop: ShopRec, body: any) {
  const lines: any[] = [];
  const items = Array.isArray(body.items) ? body.items : [];
  for (const item of items) {
    const doc = await col<DocRec>("documents").findOne({
      id: String(item.document_id || ""),
      shop_id: shop.id,
      org_id: shop.org_id,
      status: "uploaded",
    });
    if (!doc || doc.token_hash !== sha256(String(item.upload_token || ""))) {
      const err: any = new Error("Document introuvable ou expiré — renvoyez le fichier");
      err.status = 404;
      throw err;
    }
    try {
      lines.push(pricePrint(shop.pricing, doc.filename, doc.id, doc.page_count, item.options));
    } catch (e: any) {
      const err: any = new Error(`${doc.filename} : ${e.message}`);
      err.status = 422;
      throw err;
    }
  }
  const services = body.services || {};
  if (services.photocopy_bw || services.photocopy_color) {
    const err: any = new Error("Les photocopies ne sont pas proposées en ligne : demandez-les directement au comptoir");
    err.status = 422;
    throw err;
  }
  try {
    lines.push(...priceServices(shop.pricing, services));
    lines.push(...priceExtras(shop.pricing, Array.isArray(body.extras) ? body.extras : []));
  } catch (e: any) {
    const err: any = new Error(e.message);
    err.status = 422;
    throw err;
  }
  const settings = await getPlatformSettings();
  return finalizeQuote(shop.pricing, lines, body.promo_code, settings.shop_vat_rate_bp);
}

router.post(
  "/public/shops/:slug/quote",
  orderLimiter,
  asyncHandler(async (req, res) => {
    const shop = await getPublicShop(req.params.slug);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    try {
      return res.json(await buildQuoteForShop(shop, req.body || {}));
    } catch (err: any) {
      return res.status(err.status || 422).json({ detail: err.message });
    }
  }),
);

router.post(
  "/public/shops/:slug/orders",
  orderLimiter,
  asyncHandler(async (req, res) => {
    const shop = await getPublicShop(req.params.slug);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    if (!shop.accepting_orders || !(await orgCanTakeOrders(shop.org_id))) {
      return res.status(409).json({ detail: "Cette boutique n'accepte pas de commandes pour le moment" });
    }
    const body = req.body || {};
    const digits = phoneDigits(body.customer_phone || "");
    if (digits && digits.length < 6) {
      return res.status(422).json({ detail: "Numéro de téléphone invalide (laissez le champ vide si vous ne souhaitez pas le donner)" });
    }
    let q: Awaited<ReturnType<typeof buildQuoteForShop>>;
    try {
      q = await buildQuoteForShop(shop, body);
    } catch (err: any) {
      return res.status(err.status || 422).json({ detail: err.message });
    }
    if (q.promo_error && body.promo_code && !q.promo_code_applied) {
      return res.status(422).json({ detail: q.promo_error });
    }
    if (!q.lines.some((l) => l.kind !== "discount" && l.kind !== "minimum")) {
      return res.status(422).json({ detail: "Ajoutez au moins un document ou un service" });
    }

    const now = nowIso();
    const orderId = crypto.randomUUID();
    const [code, printerPlan] = await Promise.all([newPickupCode(), orgPrinterLabel(shop.org_id)]);

    const items = Array.isArray(body.items) ? body.items : [];
    for (const item of items) {
      const claim = await col<DocRec>("documents").updateOne(
        { id: String(item.document_id || ""), shop_id: shop.id, org_id: shop.org_id, status: "uploaded" },
        { $set: { status: "attached", order_id: orderId } },
      );
      if (claim.modifiedCount !== 1) {
        return res.status(409).json({ detail: "Document déjà utilisé dans une autre commande" });
      }
    }

    const order: OrderRec = {
      id: orderId,
      code,
      active_code: code,
      org_id: shop.org_id,
      shop_id: shop.id,
      shop_name: shop.name,
      shop_slug: shop.slug,
      service: "print",
      customer_name: String(body.customer_name || "").trim() || "Client",
      customer_phone: String(body.customer_phone || "").trim(),
      customer_email: body.customer_email ? String(body.customer_email).trim().toLowerCase() : null,
      notify: Boolean(body.notify && (digits || body.customer_email)),
      public_origin: requestOrigin(req),
      phone_digits: digits,
      note: String(body.note || "").trim(),
      lines: q.lines,
      total_cents: q.total_cents,
      currency: "EUR",
      total_ht_cents: q.total_ht_cents,
      vat_cents: q.vat_cents,
      vat_rate_bp: q.vat_rate_bp,
      discount_cents: q.discount_cents,
      promo_code: q.promo_code_applied,
      status: "pending",
      payment_status: "unpaid",
      payment_method: null,
      paid_at: null,
      created_at: now,
      updated_at: now,
      history: [{ status: "pending", at: now, by: "Client" }],
      printer_plan: printerPlan,
    };
    await col<OrderRec>("orders").insertOne({ ...order });
    await audit("order.create", {
      orgId: shop.org_id,
      resourceType: "order",
      resourceId: orderId,
      details: { code, total_cents: q.total_cents, shop_id: shop.id },
    });
    res.json({ ...order, documents_deleted: false });
  }),
);

router.post(
  "/public/orders/track",
  trackLimiter,
  asyncHandler(async (req, res) => {
    const { code = "", phone = "" } = req.body || {};
    const cleanCode = String(code).trim().toUpperCase();
    const activeStatuses: Array<OrderRec["status"]> = ["pending", "printing", "ready"];
    let order =
      (await col<OrderRec>("orders").findOne(
        { code: cleanCode, status: { $in: activeStatuses } },
        { projection: { _id: 0 } },
      )) ||
      (await col<OrderRec>("orders").findOne(
        { code: cleanCode },
        { sort: { created_at: -1 }, projection: { _id: 0 } },
      ));
    if (!order || (order.phone_digits && order.phone_digits !== phoneDigits(String(phone)))) {
      return res.status(404).json({ detail: "Aucune commande ne correspond à ce code (et à ce numéro, si vous en avez donné un)" });
    }
    res.json({
      ...order,
      documents_deleted: Boolean(order.purged_at),
      printer_plan: order.printer_plan || (await orgPrinterLabel(order.org_id)),
    });
  }),
);

router.get(
  "/files/:docId",
  asyncHandler(async (req, res) => {
    const exp = Number(req.query.exp || 0);
    const sig = String(req.query.sig || "");
    const docId = String(req.params.docId);
    if (!verifyFileLink(docId, exp, sig)) {
      return res.status(403).json({ detail: "Lien expiré ou invalide" });
    }
    const doc = await col<DocRec>("documents").findOne({ id: docId });
    if (!doc) return res.status(404).json({ detail: "Document introuvable" });
    if (doc.status === "purged" || !doc.storage_key) {
      return res.status(410).json({ detail: "Document supprimé après le retrait de la commande" });
    }
    const data = await readFileBlob(doc.storage_key);
    if (!data) return res.status(404).json({ detail: "Fichier introuvable sur le serveur" });
    res.setHeader("Content-Type", MEDIA_TYPES[doc.kind] || "application/octet-stream");
    res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(doc.filename)}`);
    res.setHeader("Cache-Control", "no-store");
    res.send(data);
  }),
);

// ---------- AI Docs ----------
router.get(
  "/public/shops/:slug/ai-docs/templates",
  asyncHandler(async (req, res) => {
    const shop = await getPublicShop(req.params.slug);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    res.json({ templates: AI_DOC_TEMPLATES, catalogue_url: PRODOCONLINE_CATALOGUE_URL });
  }),
);

router.post(
  "/public/shops/:slug/ai-docs/generate",
  aiDocLimiter,
  asyncHandler(async (req, res) => {
    const shop = await getPublicShop(req.params.slug);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    if (!shop.accepting_orders || !(await orgCanTakeOrders(shop.org_id))) {
      return res.status(409).json({ detail: "Cette boutique n'accepte pas de commandes pour le moment" });
    }
    const tpl = AI_TEMPLATE_BY_CODE.get(String(req.body?.template || ""));
    if (!tpl) return res.status(404).json({ detail: "Modèle introuvable" });
    try {
      const draft = generateAiDocDraft(tpl, req.body?.values || {});
      await audit("aidoc.generate", { orgId: shop.org_id, resourceType: "shop", resourceId: shop.id, details: { template: tpl.code } });
      return res.json(draft);
    } catch (err: any) {
      return res.status(422).json({ detail: err.message });
    }
  }),
);

router.post(
  "/public/shops/:slug/ai-docs/finalize",
  aiDocLimiter,
  asyncHandler(async (req, res) => {
    const shop = await getPublicShop(req.params.slug);
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    if (!shop.accepting_orders || !(await orgCanTakeOrders(shop.org_id))) {
      return res.status(409).json({ detail: "Cette boutique n'accepte pas de commandes pour le moment" });
    }
    const tpl = AI_TEMPLATE_BY_CODE.get(String(req.body?.template || ""));
    if (!tpl) return res.status(404).json({ detail: "Modèle introuvable" });
    const pdfBytes = await renderAiDocPdf(String(req.body?.title || tpl.name), String(req.body?.body || ""));
    const buf = Buffer.from(pdfBytes);
    const pages = await countFilePages(buf, "pdf");
    const docId = crypto.randomUUID();
    const filename = sanitizeFilename(`${tpl.name}.pdf`, "pdf");
    const key = await saveFileBlob(buf, "pdf", {
      org_id: shop.org_id,
      shop_id: shop.id,
      doc_id: docId,
      source: "ai",
      filename,
      content_type: "application/pdf",
    });
    const token = newSecretToken();
    const doc: DocRec = {
      id: docId,
      org_id: shop.org_id,
      shop_id: shop.id,
      order_id: null,
      filename,
      kind: "pdf",
      page_count: pages,
      size_bytes: buf.length,
      storage_key: key,
      token_hash: sha256(token),
      status: "uploaded",
      source: "ai",
      ai_template: tpl.code,
      created_at: nowIso(),
    };
    await col<DocRec>("documents").insertOne({ ...doc });
    await audit("aidoc.finalize", { orgId: shop.org_id, resourceType: "document", resourceId: doc.id, details: { template: tpl.code, pages } });
    res.json({ id: doc.id, filename, kind: "pdf", page_count: pages, size_bytes: buf.length, upload_token: token });
  }),
);

// ---------- Public design requests ----------
router.post(
  "/public/shops/:slug/design-requests",
  uploadLimiter,
  uploadDesignImg.array("files", 3),
  asyncHandler(async (req, res) => {
    const shop = await getPublicShop(String(req.params.slug));
    if (!shop) return res.status(404).json({ detail: "Boutique introuvable" });
    if (!(await orgCanTakeOrders(shop.org_id))) {
      return res.status(409).json({ detail: "Cette boutique n'accepte pas de commandes pour le moment" });
    }
    let body: any;
    try {
      body = JSON.parse(String(req.body?.data || "{}"));
    } catch {
      return res.status(422).json({ detail: "Formulaire invalide" });
    }
    if (body.website) return res.status(422).json({ detail: "Demande refusée" });
    if (phoneDigits(body.customer_phone || "").length < 6) {
      return res.status(422).json({ detail: "Numéro de téléphone invalide" });
    }
    const cat = CATEGORY_BY_CODE.get(body.product);
    if (!cat || !cat.formats.some((f) => f.code === body.format_code)) {
      return res.status(422).json({ detail: "Produit ou format invalide" });
    }

    const uploadedFiles = (req.files as Express.Multer.File[]) || [];
    const validatedImages: Array<{ buf: Buffer; kind: "png" | "jpg" | "webp"; name: string }> = [];
    for (const file of uploadedFiles) {
      try {
        const imgKind = detectImageKind(file.buffer);
        validatedImages.push({
          buf: file.buffer,
          kind: imgKind,
          name: sanitizeFilename(file.originalname || `image.${imgKind}`, imgKind),
        });
      } catch (err: any) {
        return res.status(422).json({ detail: err?.message || "Image invalide" });
      }
    }

    const assetIds: string[] = [];
    for (const img of validatedImages) {
      const assetId = crypto.randomUUID();
      const key = await saveFileBlob(img.buf, img.kind, {
        org_id: shop.org_id,
        shop_id: shop.id,
        doc_id: assetId,
        source: "studio_customer",
        filename: img.name,
        content_type: MEDIA_TYPES[img.kind],
      });
      const asset = {
        id: assetId,
        org_id: shop.org_id,
        shop_id: shop.id,
        storage_key: key,
        mime: MEDIA_TYPES[img.kind],
        width: 600,
        height: 600,
        origin: "customer",
        created_at: nowIso(),
        created_by: "client",
      };
      await col("studio_assets").insertOne(asset);
      assetIds.push(asset.id);
    }

    const token = newSecretToken();
    const now = nowIso();
    const r = {
      id: crypto.randomUUID(),
      code: `C${100000 + crypto.randomInt(900000)}`,
      token_hash: sha256(token),
      extra_token_hashes: [] as string[],
      org_id: shop.org_id,
      shop_id: shop.id,
      shop_name: shop.name,
      shop_slug: shop.slug,
      product: body.product,
      format_code: body.format_code,
      sides: body.sides || "Recto",
      quantity: Number(body.quantity || 100),
      texts: body.texts || {},
      instructions: String(body.instructions || ""),
      asset_ids: assetIds,
      customer_name: String(body.customer_name || "").trim(),
      customer_phone: String(body.customer_phone || "").trim(),
      phone_digits: phoneDigits(body.customer_phone || ""),
      customer_email: body.customer_email || null,
      public_origin: requestOrigin(req),
      status: "new",
      design_id: null as string | null,
      price_cents: null as number | null,
      proof_pages: [] as any[],
      proof_specs: null as any,
      customer_comment: "",
      order_id: null as string | null,
      order_code: null as string | null,
      created_at: now,
      updated_at: now,
      history: [{ status: "new", at: now, by: "Client", comment: "" }],
    };
    await col("design_requests").insertOne({ ...r });
    res.json({ id: r.id, code: r.code, tracking_url: `/creation/${r.id}?t=${token}` });
  }),
);

async function findDesignReqByToken(requestId: string | string[], token: string) {
  const id = Array.isArray(requestId) ? requestId[0] : requestId;
  const r = await col<any>("design_requests").findOne({ id }, { projection: { _id: 0 } });
  if (!r || !token) return null;
  const h = sha256(token);
  if (r.token_hash !== h && !(r.extra_token_hashes || []).includes(h)) return null;
  return r;
}

function publicDesignReq(r: any) {
  const cat = CATEGORY_BY_CODE.get(r.product);
  const fmt = cat?.formats.find((f) => f.code === r.format_code);
  const show = ["proof_sent", "changes_requested", "approved", "ordered"].includes(r.status);
  return {
    id: r.id,
    code: r.code,
    shop_name: r.shop_name,
    shop_slug: r.shop_slug,
    product_name: cat?.name || r.product,
    format_label: fmt?.label || r.format_code,
    sides: r.sides,
    quantity: r.quantity,
    status: r.status,
    price_cents: show ? r.price_cents : null,
    proof_pages: show ? r.proof_pages || [] : [],
    proof_specs: show ? r.proof_specs : null,
    customer_comment: r.customer_comment || "",
    order_code: r.order_code,
    created_at: r.created_at,
    history: r.history || [],
  };
}

router.get(
  "/public/design-requests/:requestId",
  asyncHandler(async (req, res) => {
    const r = await findDesignReqByToken(req.params.requestId, String(req.query.t || ""));
    if (!r) return res.status(404).json({ detail: "Demande introuvable" });
    res.json(publicDesignReq(r));
  }),
);

router.post(
  "/public/design-requests/:requestId/decision",
  orderLimiter,
  asyncHandler(async (req, res) => {
    const r = await findDesignReqByToken(req.params.requestId, String(req.query.t || ""));
    if (!r) return res.status(404).json({ detail: "Demande introuvable" });
    if (r.status !== "proof_sent") {
      return res.status(409).json({ detail: "Aucun bon à tirer en attente de validation" });
    }
    const { approve, comment = "" } = req.body || {};
    if (!approve && String(comment).trim().length < 3) {
      return res.status(422).json({ detail: "Décrivez les modifications souhaitées" });
    }
    const now = nowIso();
    const nextStatus = approve ? "approved" : "changes_requested";
    const cleanComment = String(comment).trim();
    const event = { status: nextStatus, at: now, by: "Client", comment: cleanComment };

    await col("design_requests").updateOne(
      { id: r.id },
      {
        $set: { status: nextStatus, customer_comment: cleanComment, updated_at: now },
        $push: { history: event } as any,
      },
    );
    r.status = nextStatus;
    r.customer_comment = cleanComment;
    r.updated_at = now;
    r.history.push(event);

    if (approve && r.design_id) {
      await col("studio_designs").updateOne(
        { id: r.design_id, org_id: r.org_id },
        { $set: { pages: r.proof_pages, specs: r.proof_specs, status: "approved", approved_at: now, updated_at: now } },
      );
    }
    res.json(publicDesignReq(r));
  }),
);

router.get(
  "/public/design-requests/:requestId/assets/:assetId",
  asyncHandler(async (req, res) => {
    const r = await findDesignReqByToken(req.params.requestId, String(req.query.t || ""));
    if (!r) return res.status(404).json({ detail: "Demande introuvable" });
    const a = await col<any>("studio_assets").findOne({ id: req.params.assetId, org_id: r.org_id });
    if (!a) return res.status(404).json({ detail: "Image introuvable" });
    const buf = await readFileBlob(a.storage_key);
    if (!buf) return res.status(404).json({ detail: "Image introuvable" });
    res.setHeader("Content-Type", a.mime || "image/png");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.send(buf);
  }),
);

// ---------- Public scans ----------
router.get(
  "/public/scans/:token",
  asyncHandler(async (req, res) => {
    const token = String(req.params.token || "");
    if (token.length < 20) return res.status(404).json({ detail: "Lien de scan invalide" });
    const order = await col<OrderRec>("orders").findOne({ delivery_token: token, service: "scan" });
    if (!order) return res.status(404).json({ detail: "Lien de scan invalide" });
    const doc = await col<DocRec>("documents").findOne({ order_id: order.id, org_id: order.org_id });
    res.json({
      shop_name: order.shop_name,
      filename: doc?.filename || "scan",
      pages: doc?.page_count || 0,
      kind: doc?.kind || "pdf",
      paid: order.payment_status !== "unpaid",
      available: Boolean(doc && doc.storage_key && doc.status !== "purged"),
      first_download_at: order.scan_downloaded_at || null,
    });
  }),
);

router.get(
  "/public/scans/:token/file",
  asyncHandler(async (req, res) => {
    const token = String(req.params.token || "");
    if (token.length < 20) return res.status(404).json({ detail: "Lien de scan invalide" });
    const order = await col<OrderRec>("orders").findOne({ delivery_token: token, service: "scan" });
    if (!order) return res.status(404).json({ detail: "Lien de scan invalide" });
    if (order.payment_status === "unpaid") {
      return res.status(402).json({ detail: "Le scan sera disponible dès le paiement au comptoir" });
    }
    const doc = await col<DocRec>("documents").findOne({ order_id: order.id, org_id: order.org_id });
    if (!doc || doc.status === "purged" || !doc.storage_key) {
      return res.status(410).json({ detail: "Ce scan a été supprimé (24 h après le premier téléchargement)" });
    }
    const buf = await readFileBlob(doc.storage_key);
    if (!buf) return res.status(410).json({ detail: "Ce scan n'est plus disponible" });

    if (!order.scan_downloaded_at) {
      const now = nowIso();
      const event = { status: "delivered", at: now, by: "Client (téléchargement)" };
      await col<OrderRec>("orders").updateOne(
        { id: order.id },
        {
          $set: { scan_downloaded_at: now, status: "delivered", updated_at: now },
          $push: { history: event } as any,
        },
      );
      await audit("order.scan_delivered", { orgId: order.org_id, resourceType: "order", resourceId: order.id, actor: "client" });
    }
    res.setHeader("Content-Type", MEDIA_TYPES[doc.kind] || "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(doc.filename)}`);
    res.setHeader("Cache-Control", "no-store");
    res.send(buf);
  }),
);

export default router;
