import crypto from "node:crypto";

export const PAPER_SIZES = ["A4", "A3", "A5", "Letter", "Legal"] as const;
export type PaperSize = (typeof PAPER_SIZES)[number];

export const PAPER_LABELS: Record<string, string> = {
  A4: "A4",
  A3: "A3",
  A5: "A5",
  Letter: "Lettre US",
  Legal: "Légal US",
};

export const SERVICE_CATEGORIES: Record<string, string> = {
  typing: "Saisie & mise en page",
  binding: "Reliure",
  lamination: "Plastification",
  custom: "Autre service",
};

export const UNIT_LABELS: Record<string, string> = {
  page: "page",
  unit: "unité",
  document: "document",
};

export function newShortId(): string {
  return crypto.randomBytes(6).toString("hex");
}

export function exampleServices() {
  return [
    {
      id: newShortId(),
      name: "Saisie de document",
      category: "typing",
      unit: "page",
      price_cents: 300,
      price_from: false,
      description: "Frappe et mise en page d'un document manuscrit ou papier",
      active: true,
    },
    {
      id: newShortId(),
      name: "Plastification A4",
      category: "lamination",
      unit: "unit",
      price_cents: 200,
      price_from: false,
      description: "Pochette 125 microns",
      active: true,
    },
    {
      id: newShortId(),
      name: "Reliure",
      category: "binding",
      unit: "document",
      price_cents: 200,
      price_from: true,
      description: "Reliure spirale, tarif de base jusqu'à 50 feuilles",
      active: true,
    },
  ];
}

export function defaultPricing() {
  return {
    print: {
      A4: { bw: 10, color: 50, active: true },
      A3: { bw: 25, color: 100, active: true },
      A5: { bw: 10, color: 40, active: false },
      Letter: { bw: 15, color: 60, active: false },
      Legal: { bw: 20, color: 80, active: false },
    } as Record<string, { bw: number; color: number; active: boolean }>,
    duplex_discount_pct: 10,
    photocopy: { bw: 10, color: 50, active: true },
    scan_cents: 20,
    scan_color_cents: 30,
    min_order_cents: 0,
    services: exampleServices(),
    rules: [] as Array<{ id: string; name: string; min_pages: number; discount_pct: number; active: boolean }>,
    discounts: [] as Array<{
      id: string;
      name: string;
      code: string | null;
      kind: "percent" | "fixed";
      value: number;
      min_order_cents: number;
      active: boolean;
    }>,
  };
}

export type ShopPricing = ReturnType<typeof defaultPricing>;

export function parsePageRange(spec: string, pageCount: number): number[] {
  const clean = (spec || "").replace(/\s+/g, "");
  if (!clean) {
    return Array.from({ length: pageCount }, (_, i) => i + 1);
  }
  const pages: number[] = [];
  for (const part of clean.split(",")) {
    if (!part) continue;
    if (part.includes("-")) {
      const idx = part.indexOf("-");
      const a = part.slice(0, idx);
      const b = part.slice(idx + 1);
      if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) {
        throw new Error(`Plage de pages invalide : « ${part} »`);
      }
      const start = Number(a);
      const end = Number(b);
      if (start > end) {
        throw new Error(`Plage de pages inversée : « ${part} »`);
      }
      for (let p = start; p <= end; p++) pages.push(p);
    } else {
      if (!/^\d+$/.test(part)) {
        throw new Error(`Numéro de page invalide : « ${part} »`);
      }
      pages.push(Number(part));
    }
  }
  if (!pages.length) throw new Error("Aucune page sélectionnée");
  if (Math.min(...pages) < 1 || Math.max(...pages) > pageCount) {
    throw new Error(`Pages hors limites (le document contient ${pageCount} page(s))`);
  }
  return Array.from(new Set(pages));
}

function roundInt(x: number): number {
  return Math.floor(x + 0.5);
}

export interface QuoteLine {
  kind: "print" | "photocopy" | "scan" | "service" | "discount" | "minimum";
  label: string;
  document_id: string | null;
  filename: string | null;
  options: Record<string, any> | null;
  pages: number;
  copies: number;
  sheets: number;
  unit_cents: number;
  subtotal_cents: number;
  document_pages?: number | null;
  selected_pages?: number[] | null;
}

function makeLine(
  kind: QuoteLine["kind"],
  label: string,
  qty: number,
  unit: number,
  subtotal: number,
  sheets = 0,
  extra: Partial<QuoteLine> = {},
): QuoteLine {
  return {
    kind,
    label,
    document_id: extra.document_id ?? null,
    filename: extra.filename ?? null,
    options: extra.options ?? null,
    pages: qty,
    copies: extra.copies ?? 1,
    sheets,
    unit_cents: unit,
    subtotal_cents: subtotal,
    document_pages: extra.document_pages ?? null,
    selected_pages: extra.selected_pages ?? null,
  };
}

export function pricePrint(
  pricing: ShopPricing,
  filename: string,
  documentId: string | null,
  pageCount: number,
  opts: { paper_size: string; color: "bw" | "color"; duplex: boolean; copies: number; page_range?: string },
): QuoteLine {
  const size = pricing.print[opts.paper_size];
  if (!size || size.active === false) {
    throw new Error(`Le format ${PAPER_LABELS[opts.paper_size] || opts.paper_size} n'est pas proposé par cette boutique`);
  }
  const pages = parsePageRange(opts.page_range || "", pageCount);
  const n = pages.length;
  const copies = opts.copies;
  const unit = size[opts.color];
  const gross = n * copies * unit;
  let sheets: number;
  let subtotal: number;
  if (opts.duplex && n > 1) {
    sheets = Math.floor((n + 1) / 2) * copies;
    subtotal = roundInt((gross * (100 - pricing.duplex_discount_pct)) / 100);
  } else {
    sheets = n * copies;
    subtotal = gross;
  }
  const colorLabel = opts.color === "color" ? "Couleur" : "N&B";
  const duplexLabel = opts.duplex ? "Recto-verso" : "Recto";
  return makeLine(
    "print",
    `Impression ${PAPER_LABELS[opts.paper_size] || opts.paper_size} ${colorLabel} · ${duplexLabel}`,
    n,
    unit,
    subtotal,
    sheets,
    {
      document_id: documentId,
      filename,
      options: { ...opts, page_range: opts.page_range || "" },
      copies,
      document_pages: pageCount,
      selected_pages: pages,
    },
  );
}

export function priceServices(
  pricing: ShopPricing,
  services: { photocopy_bw?: number; photocopy_color?: number; scan_pages?: number; scan_color?: boolean },
): QuoteLine[] {
  const lines: QuoteLine[] = [];
  const photocopy = pricing.photocopy;
  for (const [key, color, label] of [
    ["photocopy_bw", "bw", "Photocopie N&B"],
    ["photocopy_color", "color", "Photocopie couleur"],
  ] as const) {
    const qty = services[key] || 0;
    if (qty) {
      if (photocopy.active === false) {
        throw new Error("La photocopie n'est pas proposée par cette boutique");
      }
      const unit = photocopy[color];
      lines.push(makeLine("photocopy", label, qty, unit, unit * qty, qty));
    }
  }
  const scanQty = services.scan_pages || 0;
  if (scanQty) {
    const unit = services.scan_color ? pricing.scan_color_cents ?? pricing.scan_cents : pricing.scan_cents;
    lines.push(makeLine("scan", services.scan_color ? "Numérisation (couleur)" : "Numérisation (N&B)", scanQty, unit, unit * scanQty));
  }
  return lines;
}

export function priceExtras(pricing: ShopPricing, extras: Array<{ service_id: string; quantity: number }>): QuoteLine[] {
  const catalog = new Map((pricing.services || []).map((s) => [s.id, s]));
  const lines: QuoteLine[] = [];
  for (const extra of extras) {
    const svc = catalog.get(extra.service_id);
    if (!svc || svc.active === false) {
      throw new Error("Service inconnu ou désactivé — rechargez la page");
    }
    const qty = extra.quantity;
    const unitLabel = UNIT_LABELS[svc.unit] || "unité";
    const label = `${svc.name} (${qty} ${unitLabel}${qty > 1 ? "s" : ""})`;
    lines.push(makeLine("service", label, qty, svc.price_cents, svc.price_cents * qty));
  }
  return lines;
}

function discountAmount(d: { kind: "percent" | "fixed"; value: number }, base: number): number {
  return d.kind === "percent" ? Math.min(base, roundInt((base * d.value) / 100)) : Math.min(base, d.value);
}

export function finalizeQuote(
  pricing: ShopPricing,
  lines: QuoteLine[],
  promoCode: string | null | undefined,
  vatRateBp: number,
) {
  const out = [...lines];
  const subtotal = lines.reduce((acc, l) => acc + l.subtotal_cents, 0);
  const printPages = lines.filter((l) => l.kind === "print").reduce((acc, l) => acc + l.pages * l.copies, 0);
  const printTotal = lines.filter((l) => l.kind === "print").reduce((acc, l) => acc + l.subtotal_cents, 0);

  const rules = (pricing.rules || []).filter((r) => r.active !== false && printPages >= r.min_pages);
  if (rules.length && printTotal > 0) {
    const best = rules.reduce((a, b) => (b.discount_pct > a.discount_pct ? b : a));
    const amount = roundInt((printTotal * best.discount_pct) / 100);
    out.push(makeLine("discount", `${best.name} (−${best.discount_pct} % sur l'impression)`, 1, -amount, -amount));
  }

  const running = out.reduce((acc, l) => acc + l.subtotal_cents, 0);
  let promoError: string | null = null;
  const code = (promoCode || "").trim().toUpperCase() || null;
  const candidates = (pricing.discounts || []).filter((d) => d.active !== false && !d.code);

  if (code) {
    const match = (pricing.discounts || []).find((d) => d.active !== false && d.code === code);
    if (!match) {
      promoError = "Code promo inconnu ou expiré";
    } else if (running < (match.min_order_cents || 0)) {
      promoError = `Code valable dès ${(match.min_order_cents / 100).toFixed(2).replace(".", ",")} € d'achat`;
    } else {
      candidates.push(match);
    }
  }

  const validCandidates = candidates.filter((d) => running >= (d.min_order_cents || 0));
  let appliedCode: string | null = null;
  if (validCandidates.length && running > 0) {
    const bestD = validCandidates.reduce((a, b) => (discountAmount(b, running) > discountAmount(a, running) ? b : a));
    const amount = discountAmount(bestD, running);
    if (amount > 0) {
      const suffix = bestD.kind === "percent" ? ` −${bestD.value} %` : "";
      out.push(makeLine("discount", `Remise : ${bestD.name}${suffix}`, 1, -amount, -amount));
      appliedCode = bestD.code || null;
      if (code && appliedCode !== code && !promoError) {
        promoError = "Une remise plus avantageuse est déjà appliquée";
      }
    }
  }

  let total = out.reduce((acc, l) => acc + l.subtotal_cents, 0);
  const minimum = pricing.min_order_cents || 0;
  const hasItems = out.some((l) => l.kind !== "discount" && l.kind !== "minimum");
  if (hasItems && total < minimum) {
    const diff = minimum - total;
    out.push(
      makeLine("minimum", `Complément minimum de commande (${(minimum / 100).toFixed(2).replace(".", ",")} €)`, 1, diff, diff),
    );
    total = minimum;
  }

  const totalHt = htFromTtc(total, vatRateBp);
  return {
    lines: out,
    subtotal_cents: subtotal,
    discount_cents: -out.filter((l) => l.kind === "discount").reduce((acc, l) => acc + l.subtotal_cents, 0),
    total_cents: total,
    total_ht_cents: totalHt,
    vat_cents: total - totalHt,
    vat_rate_bp: vatRateBp,
    promo_code_applied: appliedCode,
    promo_error: promoError,
    currency: "EUR" as const,
  };
}

export function htFromTtc(ttc: number, vatRateBp: number): number {
  return roundInt((ttc * 10000) / (10000 + vatRateBp));
}

export function publicPricing(pricing: ShopPricing, vatRateBp: number) {
  return {
    print: pricing.print,
    duplex_discount_pct: pricing.duplex_discount_pct,
    photocopy: pricing.photocopy,
    scan_cents: pricing.scan_cents,
    scan_color_cents: pricing.scan_color_cents ?? null,
    min_order_cents: pricing.min_order_cents || 0,
    services: (pricing.services || []).filter((s) => s.active !== false),
    rules: (pricing.rules || []).filter((r) => r.active !== false),
    auto_discounts: (pricing.discounts || [])
      .filter((d) => d.active !== false && !d.code)
      .map((d) => ({ name: d.name, kind: d.kind, value: d.value, min_order_cents: d.min_order_cents || 0 })),
    has_promo_codes: (pricing.discounts || []).some((d) => d.active !== false && Boolean(d.code)),
    vat_rate_bp: vatRateBp,
  };
}
