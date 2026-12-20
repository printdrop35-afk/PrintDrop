import crypto from "node:crypto";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import QRCode from "qrcode";

export const FONTS = ["Poppins", "Montserrat", "Playfair Display", "Lora", "Helvetica", "Times"];
export const STYLES = ["Moderne", "Minimaliste", "Élégant", "Corporate", "Restaurant", "Commerce", "Créatif", "Événement"];

const f = (code: string, label: string, width_mm: number, height_mm: number) => ({ code, label, width_mm, height_mm });
const opt = (key: string, label: string, choices: string[]) => ({ key, label, choices });

const PAPERS = ["Standard 90 g", "Couché mat 135 g", "Couché brillant 170 g", "Carte 300 g", "Carte 350 g", "Recyclé 120 g"];
const SIDES = ["Recto", "Recto-verso"];

export interface StudioCategory {
  code: string;
  name: string;
  emoji: string;
  color: string;
  bleed_mm: number;
  safe_mm: number;
  formats: Array<{ code: string; label: string; width_mm: number; height_mm: number }>;
  options: Array<{ key: string; label: string; choices: string[] }>;
  default_qty: number;
  mono?: boolean;
  pages?: number;
}

export const CATEGORIES: StudioCategory[] = [
  {
    code: "business_cards",
    name: "Cartes de visite",
    emoji: "💳",
    color: "#2563EB",
    bleed_mm: 2,
    safe_mm: 3,
    formats: [f("eu", "Standard 85 × 55 mm", 85, 55), f("us", "US 89 × 51 mm", 89, 51), f("square", "Carrée 55 × 55 mm", 55, 55)],
    options: [
      opt("sides", "Impression", SIDES),
      opt("paper", "Papier", ["Carte 300 g", "Carte 350 g", "Couché mat 135 g"]),
      opt("finish", "Finition", ["Aucune", "Pelliculage mat", "Pelliculage brillant", "Coins arrondis"]),
    ],
    default_qty: 100,
  },
  {
    code: "flyers",
    name: "Flyers",
    emoji: "📄",
    color: "#0891B2",
    bleed_mm: 2,
    safe_mm: 4,
    formats: [
      f("a6", "A6 105 × 148 mm", 105, 148),
      f("a5", "A5 148 × 210 mm", 148, 210),
      f("a4", "A4 210 × 297 mm", 210, 297),
      f("dl", "DL 99 × 210 mm", 99, 210),
    ],
    options: [
      opt("sides", "Impression", SIDES),
      opt("paper", "Papier", PAPERS),
      opt("finish", "Finition", ["Aucune", "Pelliculage mat", "Pelliculage brillant"]),
    ],
    default_qty: 250,
  },
  {
    code: "leaflets",
    name: "Dépliants",
    emoji: "📑",
    color: "#7C3AED",
    bleed_mm: 2,
    safe_mm: 4,
    formats: [
      f("a4_3", "A4 ouvert, 3 volets", 297, 210),
      f("a4_2", "A4 ouvert, 2 volets", 297, 210),
      f("a3_2", "A3 ouvert, 2 volets", 420, 297),
    ],
    options: [
      opt("panels", "Volets", ["2 volets", "3 volets", "4 volets"]),
      opt("fold", "Pliage", ["Pli simple", "Pli roulé", "Pli accordéon", "Pli fenêtre"]),
      opt("paper", "Papier", PAPERS),
    ],
    default_qty: 100,
    pages: 2,
  },
  {
    code: "brochures",
    name: "Brochures",
    emoji: "📚",
    color: "#DB2777",
    bleed_mm: 3,
    safe_mm: 5,
    formats: [f("a5", "A5 148 × 210 mm", 148, 210), f("a4", "A4 210 × 297 mm", 210, 297)],
    options: [
      opt("pages_count", "Nombre de pages", ["4", "8", "12", "16", "20", "24"]),
      opt("cover", "Couverture", ["Même papier", "Couverture 300 g"]),
      opt("paper", "Papier intérieur", PAPERS),
      opt("binding", "Reliure", ["Piqûre (agrafes)", "Spirale", "Dos carré collé"]),
    ],
    default_qty: 50,
    pages: 4,
  },
  {
    code: "posters",
    name: "Affiches",
    emoji: "🖼️",
    color: "#EA580C",
    bleed_mm: 3,
    safe_mm: 8,
    formats: [
      f("a3", "A3 297 × 420 mm", 297, 420),
      f("a2", "A2 420 × 594 mm", 420, 594),
      f("a1", "A1 594 × 841 mm", 594, 841),
      f("a0", "A0 841 × 1189 mm", 841, 1189),
    ],
    options: [opt("paper", "Papier", ["Couché mat 135 g", "Couché brillant 170 g", "Papier photo 200 g", "Bâche / dos bleu"])],
    default_qty: 5,
  },
  {
    code: "menus",
    name: "Menus",
    emoji: "🍽️",
    color: "#B45309",
    bleed_mm: 2,
    safe_mm: 5,
    formats: [
      f("a4", "A4 210 × 297 mm", 210, 297),
      f("a5", "A5 148 × 210 mm", 148, 210),
      f("long", "Format long 99 × 297 mm", 99, 297),
    ],
    options: [
      opt("sides", "Impression", SIDES),
      opt("paper", "Papier", PAPERS),
      opt("lamination", "Plastification", ["Non", "Oui, mate", "Oui, brillante"]),
    ],
    default_qty: 20,
  },
  {
    code: "stationery",
    name: "Papeterie",
    emoji: "📝",
    color: "#0F766E",
    bleed_mm: 0,
    safe_mm: 10,
    formats: [
      f("letterhead", "Papier à en-tête A4", 210, 297),
      f("env_dl", "Enveloppe DL 220 × 110 mm", 220, 110),
      f("env_c5", "Enveloppe C5 229 × 162 mm", 229, 162),
      f("compliment", "Carte de correspondance 210 × 99 mm", 210, 99),
    ],
    options: [opt("paper", "Papier", ["Standard 90 g", "Vergé 100 g", "Recyclé 120 g"])],
    default_qty: 250,
  },
  {
    code: "stickers",
    name: "Stickers",
    emoji: "✨",
    color: "#CA8A04",
    bleed_mm: 2,
    safe_mm: 2,
    formats: [
      f("r50", "Rond 50 mm", 50, 50),
      f("sq50", "Carré 50 × 50 mm", 50, 50),
      f("rect", "Rectangle 80 × 50 mm", 80, 50),
      f("r100", "Rond 100 mm", 100, 100),
    ],
    options: [
      opt("shape", "Forme", ["Rond", "Carré", "Rectangle", "Ovale", "Forme libre"]),
      opt("delivery", "Présentation", ["Planche", "À l'unité"]),
      opt("finish", "Finition", ["Vinyle brillant", "Vinyle mat", "Papier adhésif"]),
    ],
    default_qty: 100,
  },
  {
    code: "tickets",
    name: "Billetterie",
    emoji: "🎟️",
    color: "#DC2626",
    bleed_mm: 2,
    safe_mm: 3,
    formats: [
      f("std", "Billet 150 × 55 mm", 150, 55),
      f("small", "Ticket 100 × 50 mm", 100, 50),
      f("dl", "Billet DL 210 × 74 mm", 210, 74),
    ],
    options: [
      opt("numbering", "Numérotation", ["Non", "Oui, séquentielle"]),
      opt("perforation", "Talon détachable", ["Non", "Oui, avec perforation"]),
      opt("paper", "Papier", ["Carte 300 g", "Couché brillant 170 g"]),
    ],
    default_qty: 200,
  },
  {
    code: "stamps",
    name: "Tampons",
    emoji: "🖋️",
    color: "#4F46E5",
    bleed_mm: 0,
    safe_mm: 1,
    formats: [
      f("s38", "38 × 14 mm", 38, 14),
      f("s47", "47 × 18 mm", 47, 18),
      f("s58", "58 × 22 mm", 58, 22),
      f("r40", "Rond Ø 40 mm", 40, 40),
    ],
    options: [
      opt("layout", "Disposition", ["Texte centré", "Logo à gauche", "Rond"]),
      opt("ink", "Encre", ["Noir", "Bleu", "Rouge"]),
    ],
    default_qty: 1,
    mono: true,
  },
];

export const CATEGORY_BY_CODE = new Map(CATEGORIES.map((c) => [c.code, c]));

const PALETTES: Record<string, [string, string, string, string]> = {
  Moderne: ["#0B63F6", "#0F172A", "#FFFFFF", "#38BDF8"],
  Minimaliste: ["#111827", "#111827", "#FFFFFF", "#9CA3AF"],
  Élégant: ["#B08D57", "#1F2937", "#FBF8F2", "#E7D8BE"],
  Corporate: ["#1E3A8A", "#0F172A", "#FFFFFF", "#93C5FD"],
  Restaurant: ["#B91C1C", "#3F2A1D", "#FFF7ED", "#F59E0B"],
  Commerce: ["#16A34A", "#14532D", "#FFFFFF", "#FACC15"],
  Créatif: ["#DB2777", "#1E1B4B", "#FDF2F8", "#22D3EE"],
  Événement: ["#F97316", "#FFFFFF", "#111827", "#FDE047"],
};

const STYLE_FONTS: Record<string, [string, string]> = {
  Moderne: ["Poppins", "Poppins"],
  Minimaliste: ["Montserrat", "Montserrat"],
  Élégant: ["Playfair Display", "Lora"],
  Corporate: ["Montserrat", "Lora"],
  Restaurant: ["Playfair Display", "Lora"],
  Commerce: ["Poppins", "Montserrat"],
  Créatif: ["Poppins", "Lora"],
  Événement: ["Montserrat", "Poppins"],
};

export function eid(): string {
  return crypto.randomBytes(5).toString("hex");
}

function textEl(
  x: number,
  y: number,
  w: number,
  h: number,
  text: string,
  size: number,
  color: string,
  font: string,
  bold = false,
  align = "left",
  role = "",
) {
  return {
    id: eid(),
    type: "text",
    x,
    y,
    w,
    h,
    rotation: 0,
    text,
    fontFamily: font,
    fontSize: size,
    bold,
    italic: false,
    align,
    color,
    role,
  };
}

function shapeEl(
  kind: string,
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  stroke = "",
  strokeWidth = 0,
  radius = 0,
  opacity = 1,
) {
  return {
    id: eid(),
    type: kind,
    x,
    y,
    w,
    h,
    rotation: 0,
    fill,
    stroke,
    strokeWidth,
    radius,
    opacity,
  };
}

function pagesCount(cat: StudioCategory, specs: any): number {
  if (cat.code === "brochures") {
    const n = Number(specs?.options?.pages_count || 4);
    return Number.isFinite(n) ? Math.max(4, n) : 4;
  }
  if (cat.pages) return cat.pages;
  return specs?.options?.sides === "Recto-verso" ? 2 : 1;
}

export function buildTemplate(
  cat: StudioCategory,
  specs: any,
  style: string,
  brand: Record<string, any>,
  texts?: Record<string, string>,
) {
  const w = Number(specs.width_mm);
  const h = Number(specs.height_mm);
  let [primary, ink, bg, accent] = PALETTES[style] || PALETTES.Moderne;
  if (Array.isArray(brand.colors) && brand.colors.length) {
    primary = brand.colors[0];
    if (brand.colors.length > 1) accent = brand.colors[1];
  }
  const [headFont, bodyFont] = STYLE_FONTS[style] || ["Poppins", "Poppins"];
  if (cat.mono) {
    const inkChoice = specs?.options?.ink || "Noir";
    const inkC = inkChoice === "Bleu" ? "#1D4ED8" : inkChoice === "Rouge" ? "#B91C1C" : "#000000";
    primary = accent = ink = inkC;
    bg = "#FFFFFF";
  }

  const t = texts || {};
  const name = t.business_name || brand.business_name || "Nom de l'entreprise";
  const titleMap: Record<string, string> = {
    business_cards: "Prénom Nom",
    flyers: "Votre titre accrocheur",
    posters: "VOTRE ÉVÉNEMENT",
    menus: "Notre carte",
    tickets: "Entrée · Soirée",
    stamps: name,
  };
  const descMap: Record<string, string> = {
    business_cards: "Fonction / métier",
    menus: "Entrées · Plats · Desserts",
    tickets: "Date · Heure · Lieu",
  };
  const title = t.title || titleMap[cat.code] || "Titre";
  const desc = t.description || descMap[cat.code] || "Décrivez votre offre en une ou deux phrases.";
  const contactBits = [t.phone || brand.phone, t.email, t.website || brand.website].filter(Boolean);
  const address = t.address || brand.address || "";
  const contact = contactBits.join(" · ") || "Téléphone · e-mail · site web";

  const m = Math.max(Math.min(w, h) * 0.08, 2.5);
  const s = Math.min(w, h);
  const big = Math.max(s * 0.12, 3.5);
  const mid = Math.max(s * 0.07, 2.4);
  const small = Math.max(s * 0.05, 2.0);
  const pt = (mm: number) => Math.round(mm * 2.835 * 10) / 10;

  const els: any[] = [];
  if (cat.mono) {
    if (cat.code === "stamps" && specs?.options?.layout === "Rond") {
      els.push(shapeEl("ellipse", 1, 1, w - 2, h - 2, "", ink, 0.6));
    }
    els.push(
      textEl(m, h * 0.18, w - 2 * m, h * 0.36, name, pt(big * 0.9), ink, headFont, true, "center", "business_name"),
      textEl(m, h * 0.55, w - 2 * m, h * 0.3, address || contact, pt(small), ink, bodyFont, false, "center", "contact"),
    );
  } else if (style === "Moderne" || style === "Corporate" || style === "Commerce") {
    els.push(
      shapeEl("rect", -5, -5, w + 10, h * 0.38 + 5, primary),
      shapeEl("rect", m, h * 0.38 - 1.2, w * 0.25, 2.4, accent),
      textEl(m, h * 0.08, w - 2 * m, h * 0.2, name, pt(mid), "#FFFFFF", headFont, true, "left", "business_name"),
      textEl(m, h * 0.46, w - 2 * m, h * 0.2, title, pt(big), ink, headFont, true, "left", "title"),
      textEl(m, h * 0.66, w - 2 * m, h * 0.14, desc, pt(small), ink, bodyFont, false, "left", "description"),
      textEl(
        m,
        h * 0.84,
        w - 2 * m,
        h * 0.1,
        address ? `${address} · ${contact}` : contact,
        pt(small * 0.85),
        primary,
        bodyFont,
        false,
        "left",
        "contact",
      ),
    );
  } else if (style === "Minimaliste") {
    els.push(
      textEl(m, h * 0.3, w - 2 * m, h * 0.2, title, pt(big), ink, headFont, true, "center", "title"),
      shapeEl("line", w / 2 - w * 0.08, h * 0.53, w * 0.16, 0, "", ink, 0.4),
      textEl(m, h * 0.58, w - 2 * m, h * 0.14, desc, pt(small), "#4B5563", bodyFont, false, "center", "description"),
      textEl(m, h * 0.84, w - 2 * m, h * 0.1, contact, pt(small * 0.85), "#6B7280", bodyFont, false, "center", "contact"),
      textEl(m, h * 0.08, w - 2 * m, h * 0.1, name.toUpperCase(), pt(small), ink, headFont, true, "center", "business_name"),
    );
  } else if (style === "Élégant" || style === "Restaurant") {
    els.push(
      shapeEl("rect", m * 0.6, m * 0.6, w - 1.2 * m, h - 1.2 * m, "", primary, 0.5),
      textEl(m * 1.4, h * 0.12, w - 2.8 * m, h * 0.14, name, pt(small * 1.1), primary, bodyFont, false, "center", "business_name"),
      textEl(m * 1.4, h * 0.3, w - 2.8 * m, h * 0.22, title, pt(big), ink, headFont, true, "center", "title"),
      shapeEl("rect", w / 2 - w * 0.06, h * 0.55, w * 0.12, 0.8, accent),
      textEl(m * 1.4, h * 0.6, w - 2.8 * m, h * 0.16, desc, pt(small), ink, bodyFont, false, "center", "description"),
      textEl(m * 1.4, h * 0.8, w - 2.8 * m, h * 0.1, contact, pt(small * 0.85), primary, bodyFont, false, "center", "contact"),
    );
  } else {
    els.push(
      shapeEl("ellipse", w * 0.55, -h * 0.25, w * 0.75, w * 0.75, accent, "", 0, 0, 0.85),
      shapeEl("ellipse", -w * 0.2, h * 0.7, w * 0.5, w * 0.5, primary, "", 0, 0, 0.9),
      textEl(m, h * 0.1, w * 0.7, h * 0.1, name, pt(small * 1.1), style === "Créatif" ? primary : accent, headFont, true, "left", "business_name"),
      textEl(m, h * 0.28, w - 2 * m, h * 0.26, title, pt(big * 1.1), ink, headFont, true, "left", "title"),
      textEl(m, h * 0.56, w * 0.75, h * 0.16, desc, pt(small), ink, bodyFont, false, "left", "description"),
      textEl(w * 0.35, h * 0.86, w * 0.6, h * 0.1, contact, pt(small * 0.85), ink, bodyFont, true, "right", "contact"),
    );
  }

  if (brand.logo_asset_id && !cat.mono) {
    const ls = Math.min(w, h) * 0.18;
    els.push({
      id: eid(),
      type: "image",
      x: w - m - ls,
      y: m * 0.6,
      w: ls,
      h: ls,
      rotation: 0,
      assetId: brand.logo_asset_id,
      role: "logo",
      fit: "contain",
    });
  }

  const totalPages = pagesCount(cat, specs);
  const pages = [{ name: totalPages <= 2 ? "Recto" : "Page 1", background: bg, elements: els }];
  for (let i = 1; i < totalPages; i++) {
    const label = totalPages === 2 ? "Verso" : `Page ${i + 1}`;
    pages.push({
      name: label,
      background: bg,
      elements: [
        textEl(m, h * 0.4, w - 2 * m, h * 0.2, name, pt(mid), primary, headFont, true, "center", "business_name"),
        textEl(m, h * 0.62, w - 2 * m, h * 0.12, contact, pt(small * 0.9), ink, bodyFont, false, "center", "contact"),
      ],
    });
  }
  return pages;
}

export function estimateDesign(shop: any, design: any) {
  const s = design.specs || {};
  const cp = shop?.studio_pricing?.categories?.[design.category];
  if (!cp || !cp.rules || !cp.rules.length) {
    return {
      configured: false,
      total_cents: null,
      detail: "Tarif non configuré pour ce produit (Studio › Tarifs du studio)",
    };
  }
  const opts = s.options || {};
  const qty = Number(s.quantity || 1);
  const sides = opts.sides || "";
  const ok = cp.rules.filter(
    (r: any) =>
      (!r.paper || r.paper === (opts.paper || "")) &&
      (!r.sides || r.sides === sides) &&
      (!r.format_code || r.format_code === (s.format_code || "")) &&
      ["any", s.color || "color"].includes(r.color || "any") &&
      qty >= (r.min_qty || 1),
  );
  if (!ok.length) {
    return {
      configured: false,
      total_cents: null,
      detail: "Aucun tarif ne correspond à ces options (papier, impression, quantité)",
    };
  }
  const best = ok.sort((a: any, b: any) => {
    const score = (r: any) =>
      (r.min_qty || 1) * 1000 + (r.format_code ? 100 : 0) + (r.paper ? 10 : 0) + (r.sides ? 1 : 0);
    return score(b) - score(a);
  })[0];
  const area = (Number(s.width_mm) * Number(s.height_mm)) / 1_000_000;
  const unit = best.per_m2 ? best.unit_cents * area : best.unit_cents;
  const optValues = new Set(Object.values(opts));
  const extras = Object.entries(cp.finishes || {}).reduce(
    (acc, [optName, cents]) => (optValues.has(optName) ? acc + Number(cents) : acc),
    0,
  );
  const total = Math.round((unit + extras) * qty);
  return {
    configured: true,
    total_cents: total,
    detail: `${qty} × ${((unit + extras) / 100).toFixed(2)} € (tarif dès ${best.min_qty || 1} ex.)`,
  };
}

// ---------- PDF helpers using pdf-lib & qrcode ----------
const MM_TO_PT = 72 / 25.4;
const hexRgb = (hex: string | undefined) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return rgb(0, 0, 0);
  const n = parseInt(m[1], 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

export async function renderProductPdf(design: any): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const fontReg = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const specs = design.specs;
  const wPt = Number(specs.width_mm) * MM_TO_PT;
  const hPt = Number(specs.height_mm) * MM_TO_PT;
  const bleedPt = Number(specs.bleed_mm || 0) * MM_TO_PT;
  const pageW = wPt + bleedPt * 2;
  const pageH = hPt + bleedPt * 2;

  for (const pg of design.pages || []) {
    const page = pdf.addPage([pageW, pageH]);
    if (pg.background) {
      page.drawRectangle({ x: 0, y: 0, width: pageW, height: pageH, color: hexRgb(pg.background) });
    }
    for (const el of pg.elements || []) {
      const x = bleedPt + Number(el.x || 0) * MM_TO_PT;
      const w = Number(el.w || 0) * MM_TO_PT;
      const h = Number(el.h || 0) * MM_TO_PT;
      const y = pageH - bleedPt - Number(el.y || 0) * MM_TO_PT - h;
      if (el.type === "rect") {
        page.drawRectangle({
          x,
          y,
          width: w,
          height: h,
          color: el.fill ? hexRgb(el.fill) : undefined,
          borderColor: el.stroke ? hexRgb(el.stroke) : undefined,
          borderWidth: Number(el.strokeWidth || 0) * MM_TO_PT,
          opacity: el.opacity ?? 1,
        });
      } else if (el.type === "ellipse") {
        page.drawEllipse({
          x: x + w / 2,
          y: y + h / 2,
          xScale: w / 2,
          yScale: h / 2,
          color: el.fill ? hexRgb(el.fill) : undefined,
          borderColor: el.stroke ? hexRgb(el.stroke) : undefined,
          borderWidth: Number(el.strokeWidth || 0) * MM_TO_PT,
          opacity: el.opacity ?? 1,
        });
      } else if (el.type === "line") {
        page.drawLine({
          start: { x, y: y + h },
          end: { x: x + w, y: y + h },
          thickness: Math.max(0.5, Number(el.strokeWidth || 0.4) * MM_TO_PT),
          color: hexRgb(el.stroke || "#111827"),
        });
      } else if (el.type === "text" && el.text) {
        const size = Number(el.fontSize || 10);
        const safe = String(el.text).replace(/[^\x20-\xFF\n]/g, " ");
        const lines = safe.split("\n");
        let cy = y + h - size;
        for (const line of lines) {
          page.drawText(line, {
            x,
            y: Math.max(0, cy),
            size,
            font: el.bold ? fontBold : fontReg,
            color: hexRgb(el.color || "#111827"),
          });
          cy -= size * 1.2;
        }
      }
    }
  }
  return pdf.save();
}

export async function renderSheetPdf(design: any): Promise<[Uint8Array, string, number]> {
  const specs = design.specs;
  const w = Number(specs.width_mm);
  const h = Number(specs.height_mm);
  const paper = w > 200 || h > 280 ? "A3" : "A4";
  const sheetW = paper === "A3" ? 297 : 210;
  const sheetH = paper === "A3" ? 420 : 297;
  const cols = Math.max(1, Math.floor((sheetW - 10) / (w + 4)));
  const rows = Math.max(1, Math.floor((sheetH - 10) / (h + 4)));
  const perSheet = cols * rows;
  const bytes = await renderProductPdf(design);
  return [bytes, paper, perSheet];
}

export async function renderQrPosterPdf(shopName: string, portalUrl: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const fontReg = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595.28, 841.89]);
  const { width, height } = page.getSize();

  // Top soft band
  page.drawRectangle({ x: 0, y: height - 240, width, height: 240, color: rgb(0.933, 0.957, 1) });
  page.drawText("PRINTDROP · IMPRESSION SANS CONTACT", {
    x: 48,
    y: height - 70,
    size: 12,
    font: fontBold,
    color: rgb(0.03, 0.41, 0.94),
  });
  page.drawText(shopName.slice(0, 40).replace(/[^\x20-\xFF]/g, " "), {
    x: 48,
    y: height - 115,
    size: 26,
    font: fontBold,
    color: rgb(0.035, 0.15, 0.36),
  });
  page.drawText("Envoyez vos documents directement depuis votre smartphone.", {
    x: 48,
    y: height - 148,
    size: 13,
    font: fontReg,
    color: rgb(0.2, 0.25, 0.33),
  });

  // QR Code PNG embedded
  const qrDataUrl = await QRCode.toDataURL(portalUrl, { width: 420, margin: 2, color: { dark: "#0B132B", light: "#FFFFFF" } });
  const qrBytes = Buffer.from(qrDataUrl.split(",")[1], "base64");
  const qrImg = await doc.embedPng(qrBytes);
  const qrSize = 240;
  page.drawImage(qrImg, {
    x: (width - qrSize) / 2,
    y: 280,
    width: qrSize,
    height: qrSize,
  });

  page.drawText("Scannez-moi avec l'appareil photo", {
    x: width / 2 - 110,
    y: 245,
    size: 14,
    font: fontBold,
    color: rgb(0.035, 0.15, 0.36),
  });
  page.drawText(portalUrl.slice(0, 72), {
    x: Math.max(48, width / 2 - portalUrl.length * 3),
    y: 222,
    size: 10,
    font: fontReg,
    color: rgb(0.03, 0.41, 0.94),
  });

  page.drawText("1. Scannez le QR code   ·   2. Déposez vos fichiers   ·   3. Récupérez au comptoir", {
    x: 78,
    y: 90,
    size: 10.5,
    font: fontBold,
    color: rgb(0.28, 0.33, 0.41),
  });
  page.drawText("Propulsé par PrintDrop · printdrop.fr", {
    x: width / 2 - 80,
    y: 36,
    size: 8.5,
    font: fontReg,
    color: rgb(0.58, 0.64, 0.72),
  });
  return doc.save();
}

export function detectFileKind(buf: Buffer): "pdf" | "png" | "jpg" | "docx" {
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf.subarray(0, 65536).includes("word/")) return "docx";
  throw new Error("Format non pris en charge (PDF, PNG ou JPG)");
}

export async function countFilePages(buf: Buffer, kind: string): Promise<number> {
  if (kind !== "pdf") return 1;
  try {
    const pdf = await PDFDocument.load(buf, { ignoreEncryption: false });
    const count = pdf.getPageCount();
    if (count < 1) throw new Error("PDF vide");
    if (count > 500) throw new Error("Document trop long (max 500 pages)");
    return count;
  } catch (err: any) {
    if (err?.message?.includes("encrypted")) {
      throw new Error("PDF protégé par mot de passe — impossible à imprimer");
    }
    if (err?.message === "PDF vide" || err?.message?.startsWith("Document trop long")) throw err;
    throw new Error("PDF illisible ou corrompu");
  }
}

export async function extractPdfPages(buf: Buffer, pages: number[]): Promise<Uint8Array> {
  const src = await PDFDocument.load(buf);
  const dst = await PDFDocument.create();
  const copied = await dst.copyPages(
    src,
    pages.map((p) => p - 1),
  );
  for (const p of copied) dst.addPage(p);
  return dst.save();
}
