/** Mirrors backend/models/studio.py — keep in sync by hand. Units: millimetres; fontSize in points. */
export interface StudioFormat { code: string; label: string; width_mm: number; height_mm: number }
export interface StudioOption { key: string; label: string; choices: string[] }
export interface StudioCategory {
  code: string; name: string; emoji: string; color: string; bleed_mm: number; safe_mm: number;
  formats: StudioFormat[]; options: StudioOption[]; default_qty: number; mono: boolean; enabled: boolean;
}
export interface StudioCatalogOut { categories: StudioCategory[]; styles: string[]; fonts: string[]; ai_limit_per_day: number }
export interface DesignSpecs {
  format_code: string; width_mm: number; height_mm: number; bleed_mm: number; safe_mm: number; quantity: number;
  color: "color" | "bw"; options: Record<string, string>;
}
export type ElType = "text" | "rect" | "ellipse" | "line" | "triangle" | "star" | "image" | "qr";
export interface DesignElement {
  id: string; type: ElType; x: number; y: number; w: number; h: number; rotation: number;
  text?: string; fontFamily?: string; fontSize?: number; bold?: boolean; italic?: boolean; align?: "left" | "center" | "right"; color?: string; role?: string;
  fill?: string; stroke?: string; strokeWidth?: number; radius?: number; opacity?: number;
  assetId?: string; fit?: "contain" | "stretch"; value?: string;
}
export interface DesignPage { name: string; background: string; elements: DesignElement[] }
export interface DesignIn { category: string; name: string; specs: DesignSpecs; pages: DesignPage[] }
export interface DesignOut extends DesignIn {
  id: string; shop_id: string; status: "draft" | "approved"; created_by: string; created_at: string; updated_at: string;
  approved_at: string | null; order_id: string | null;
}
export interface DesignSummary { id: string; name: string; category: string; status: "draft" | "approved"; updated_at: string; order_id: string | null; specs: DesignSpecs }
export interface StudioBranding { business_name: string; address: string; phone: string; email: string; website: string; colors: string[]; logo_asset_id: string | null }
export interface StudioPriceRule { format_code: string; paper: string; sides: string; color: "any" | "color" | "bw"; min_qty: number; unit_cents: number; per_m2: boolean }
export interface StudioCategoryPricing { enabled: boolean; rules: StudioPriceRule[]; finishes: Record<string, number> }
export interface StudioPricing { categories: Record<string, StudioCategoryPricing> }
export interface EstimateOut { configured: boolean; total_cents: number | null; detail: string }
export interface TemplateIn { category: string; specs: DesignSpecs; style: string; texts: Record<string, string> }
export interface PagesOut { pages: DesignPage[] }
export interface ConceptsIn { category: string; specs: DesignSpecs; style: string; prompt: string; texts: Record<string, string> }
export interface ConceptOut { name: string; style: string; pages: DesignPage[] }
export interface ConceptsOut { source: "ai" | "template"; message: string; concepts: ConceptOut[] }
export interface AiImageIn { prompt: string; kind: "background" | "illustration" }
export interface AssetOut { id: string; width: number; height: number; mime: string }
export interface UsageOut { used: number; limit: number }
export interface PrintJobIn { approved: boolean; customer_name: string; amount_cents: number | null }
export interface PrintJobOut { order_id: string; code: string; total_cents: number; paper: string; copies_per_sheet: number; sheets: number }

export const PT_TO_MM = 0.3528;
export const assetUrl = (id: string) => `/api/studio/assets/${id}`;
export const CSS_FONT: Record<string, string> = {
  Poppins: "Poppins", Montserrat: "Montserrat", "Playfair Display": "'Playfair Display'", Lora: "Lora", Helvetica: "Helvetica, Arial, sans-serif", Times: "'Times New Roman', Times, serif",
};
export const uid = () => Math.random().toString(36).slice(2, 12);
export function starPoints(w: number, h: number): number[] {
  const pts: number[] = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5, r = i % 2 === 0 ? 0.5 : 0.2;
    pts.push(w / 2 + r * w * Math.cos(a), h / 2 + r * h * Math.sin(a));
  }
  return pts;
}

// ---- customer design requests (mirrors backend/models/design_requests.py) ----
export type RequestStatus = "new" | "in_progress" | "proof_sent" | "changes_requested" | "approved" | "ordered" | "cancelled";
export interface DesignRequestIn {
  product: "business_cards" | "flyers"; format_code: string; sides: "Recto" | "Recto-verso"; quantity: number;
  texts: Record<string, string>; instructions: string; customer_name: string; customer_phone: string; customer_email: string | null; website: string;
}
export interface DesignRequestCreatedOut { id: string; code: string; tracking_url: string }
export interface RequestEvent { status: RequestStatus; at: string; by: string; comment: string }
export interface DesignRequestPublicOut {
  id: string; code: string; shop_name: string; shop_slug: string; product_name: string; format_label: string; sides: string; quantity: number;
  status: RequestStatus; price_cents: number | null; proof_pages: DesignPage[]; proof_specs: DesignSpecs | null; customer_comment: string;
  order_code: string | null; created_at: string; history: RequestEvent[];
}
export interface DesignDecisionIn { approve: boolean; comment: string }
export interface DesignRequestOut {
  id: string; code: string; shop_id: string; product: "business_cards" | "flyers"; product_name: string; format_code: string; format_label: string;
  sides: string; quantity: number; texts: Record<string, string>; instructions: string; asset_ids: string[]; customer_name: string;
  customer_phone: string; customer_email: string | null; status: RequestStatus; design_id: string | null; price_cents: number | null;
  customer_comment: string; order_id: string | null; order_code: string | null; created_at: string; updated_at: string; history: RequestEvent[];
}
export interface SendProofIn { price_cents: number }
export interface StartRequestOut { design_id: string }
export const REQUEST_STATUS: Record<RequestStatus, string> = {
  new: "Nouvelle demande", in_progress: "Maquette en cours", proof_sent: "BAT envoyé au client", changes_requested: "Modifications demandées",
  approved: "BAT validé par le client", ordered: "Commandée", cancelled: "Annulée",
};
