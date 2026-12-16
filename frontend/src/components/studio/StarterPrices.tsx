import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiPut, errorMessage } from "@/lib/api";
import type { StudioPriceRule, StudioPricing } from "@/lib/studio-types";

const QTYS = [100, 250, 500] as const;
const FLYER_FORMATS = [["a6", "A6"], ["a5", "A5"], ["a4", "A4"]] as const;
const POSTER_FORMATS = [["a3", "A3"], ["a2", "A2"], ["a1", "A1"], ["a0", "A0"]] as const;
type Grid = Record<string, string>;
const eur = (s: string | undefined) => { const n = Number((s ?? "").replace(",", ".")); return s && s.trim() !== "" && Number.isFinite(n) && n >= 0 ? n : null; };
const rule = (p: Partial<StudioPriceRule> & { unit_cents: number }): StudioPriceRule => ({ format_code: "", paper: "", sides: "", color: "any", min_qty: 1, per_m2: false, ...p });

/** « Démarrage rapide »: owners type the pack prices they already display at the counter; we turn them into studio rules. */
export function StarterPrices({ shopId, current }: { shopId: string; current: StudioPricing }) {
  const qc = useQueryClient();
  const [g, setG] = useState<Grid>({});
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setG({ ...g, [k]: e.target.value });
  const cell = (k: string, label: string) => (
    <Input key={k} inputMode="decimal" placeholder="€" aria-label={label} title={label} value={g[k] ?? ""} onChange={set(k)} className="h-9" data-testid={`starter-${k}`} />
  );

  const build = () => {
    const cards: StudioPriceRule[] = [], flyers: StudioPriceRule[] = [], posters: StudioPriceRule[] = [];
    for (const sides of ["Recto", "Recto-verso"]) for (const q of QTYS) {
      const v = eur(g[`cards-${sides}-${q}`]);
      if (v != null) cards.push(rule({ sides, min_qty: q, unit_cents: (v * 100) / q }));
    }
    const rv = eur(g["flyers-rv"]) ?? 0;
    for (const [code] of FLYER_FORMATS) for (const q of QTYS) {
      const v = eur(g[`flyers-${code}-${q}`]);
      if (v == null) continue;
      flyers.push(rule({ format_code: code, sides: "Recto", min_qty: q, unit_cents: (v * 100) / q }));
      flyers.push(rule({ format_code: code, sides: "Recto-verso", min_qty: q, unit_cents: (v * 100 * (1 + rv / 100)) / q }));
    }
    for (const [code] of POSTER_FORMATS) { const v = eur(g[`posters-${code}`]); if (v != null) posters.push(rule({ format_code: code, unit_cents: v * 100 })); }
    const m2 = eur(g["posters-m2"]);
    if (m2 != null) posters.push(rule({ unit_cents: m2 * 100, per_m2: true }));
    return { cards, flyers, posters };
  };
  const r = build();
  const count = r.cards.length + r.flyers.length + r.posters.length;
  const save = useMutation({
    mutationFn: () => {
      const cats = { ...current.categories };
      const put = (code: string, rules: StudioPriceRule[]) => { if (rules.length) cats[code] = { enabled: cats[code]?.enabled ?? true, finishes: cats[code]?.finishes ?? {}, rules }; };
      put("business_cards", r.cards); put("flyers", r.flyers); put("posters", r.posters);
      return apiPut<StudioPricing>(`/shops/${shopId}/studio/pricing`, { categories: cats });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["studio-pricing", shopId] }); qc.invalidateQueries({ queryKey: ["studio-catalog", shopId] }); setG({}); toast.success(`${count} tarif(s) enregistré(s)`); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <section className="rounded-2xl border-2 border-azure/30 bg-azure/5 p-5" data-testid="starter-prices">
      <h3 className="flex items-center gap-2 font-heading text-lg font-semibold text-ink"><Sparkles className="size-5 text-azure" /> Démarrage rapide : vos prix en 2 minutes</h3>
      <p className="mt-1 text-sm text-slate-600">Tapez le prix TTC total de chaque pack, comme sur votre affichage au comptoir. Laissez vide ce que vous ne proposez pas. Pour ces 3 produits, cela remplace les tarifs existants (les finitions sont conservées).</p>

      <h4 className="mt-5 text-sm font-semibold text-ink">💳 Cartes de visite (couleur, prix du pack)</h4>
      <div className="mt-2 grid grid-cols-4 items-center gap-2 text-sm">
        <span />{QTYS.map((q) => <span key={q} className="text-center text-xs text-muted-foreground">{q} ex.</span>)}
        {["Recto", "Recto-verso"].map((s) => [<span key={s}>{s}</span>, ...QTYS.map((q) => cell(`cards-${s}-${q}`, `Cartes ${s} ${q} ex.`))])}
      </div>

      <h4 className="mt-5 text-sm font-semibold text-ink">📄 Flyers recto (prix du pack)</h4>
      <div className="mt-2 grid grid-cols-4 items-center gap-2 text-sm">
        <span />{QTYS.map((q) => <span key={q} className="text-center text-xs text-muted-foreground">{q} ex.</span>)}
        {FLYER_FORMATS.map(([c, l]) => [<span key={c}>{l}</span>, ...QTYS.map((q) => cell(`flyers-${c}-${q}`, `Flyers ${l} ${q} ex.`))])}
      </div>
      <label className="mt-2 flex items-center gap-2 text-sm">Supplément recto-verso <Input inputMode="decimal" className="h-9 w-20" value={g["flyers-rv"] ?? ""} onChange={set("flyers-rv")} data-testid="starter-flyers-rv" /> %</label>

      <h4 className="mt-5 text-sm font-semibold text-ink">🖼️ Affiches (prix par affiche)</h4>
      <div className="mt-2 grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
        {POSTER_FORMATS.map(([c, l]) => <label key={c} className="space-y-1"><span>{l}</span>{cell(`posters-${c}`, `Affiche ${l}`)}</label>)}
        <label className="space-y-1"><span>Sur mesure (€/m²)</span>{cell("posters-m2", "Affiche sur mesure au m²")}</label>
      </div>

      <Button className="mt-5" disabled={!count || save.isPending} onClick={() => save.mutate()} data-testid="starter-save">Enregistrer {count ? `${count} tarif(s)` : "mes prix"}</Button>
    </section>
  );
}
