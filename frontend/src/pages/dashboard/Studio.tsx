import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Palette, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { StarterPrices } from "@/components/studio/StarterPrices";
import { DesignRequestsTab } from "@/components/studio/DesignRequestsTab";
import type { DesignRequestOut } from "@/lib/studio-types";
import { useDashboard } from "@/hooks/useDashboard";
import { StudioWizard } from "@/components/studio/StudioWizard";
import { PageThumb } from "@/components/studio/PageThumb";
import { apiGet, apiPut, errorMessage } from "@/lib/api";
import { formatDateTime } from "@/i18n";
import { uploadAsset } from "@/components/studio/upload";
import { assetUrl, type DesignOut, type DesignSummary, type StudioBranding, type StudioCatalogOut, type StudioCategory, type StudioPriceRule, type StudioPricing } from "@/lib/studio-types";

export default function Studio() {
  const { shop, can } = useDashboard();
  const catalog = useQuery({ queryKey: ["studio-catalog", shop.id], queryFn: () => apiGet<StudioCatalogOut>(`/shops/${shop.id}/studio/catalog`) });
  const designs = useQuery({ queryKey: ["studio-designs", shop.id], queryFn: () => apiGet<DesignSummary[]>(`/shops/${shop.id}/studio/designs`) });
  const requests = useQuery({ queryKey: ["studio-requests", shop.id], queryFn: () => apiGet<DesignRequestOut[]>(`/shops/${shop.id}/studio/requests`), refetchInterval: 30_000 });
  const newRequests = (requests.data ?? []).filter((r) => r.status === "new" || r.status === "changes_requested" || r.status === "approved").length;
  const [cat, setCat] = useState<StudioCategory | null>(null);
  const cats = catalog.data?.categories ?? [];
  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold tracking-[0.15em] text-azure uppercase">Studio</p>
        <h1 className="mt-1 flex items-center gap-2 text-3xl font-bold text-ink"><Palette className="size-7 text-azure" /> Studio de création graphique IA</h1>
        <p className="mt-1 text-sm text-muted-foreground">Créez cartes de visite, flyers, affiches, menus… sans connaissances en graphisme. Tout reste modifiable, rien n'est imprimé sans votre validation.</p>
      </div>
      <Tabs defaultValue="create">
        <TabsList>
          <TabsTrigger value="create" data-testid="studio-tab-create">Créer</TabsTrigger>
          <TabsTrigger value="designs" data-testid="studio-tab-designs">Mes créations ({designs.data?.length ?? 0})</TabsTrigger>
          <TabsTrigger value="brand" data-testid="studio-tab-brand">Identité</TabsTrigger>
          <TabsTrigger value="requests" data-testid="studio-tab-requests">Demandes clients{newRequests ? ` (${newRequests})` : ""}</TabsTrigger>
          {can("pricing:edit") && <TabsTrigger value="prices" data-testid="studio-tab-prices">Tarifs du studio</TabsTrigger>}
        </TabsList>
        <TabsContent value="create" className="mt-5">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5" data-testid="studio-categories">
            {cats.filter((c) => c.enabled).map((c) => (
              <button key={c.code} type="button" onClick={() => setCat(c)} data-testid={`studio-cat-${c.code}`}
                className="group flex flex-col items-start gap-3 rounded-2xl border bg-card p-5 text-left transition-[border-color,transform,box-shadow] duration-200 hover:-translate-y-1 hover:shadow-lg"
                style={{ borderColor: `${c.color}33` }}>
                <span className="grid size-14 place-items-center rounded-2xl text-3xl" style={{ background: `${c.color}1A` }}>{c.emoji}</span>
                <span className="font-semibold text-ink">{c.name}</span>
                <span className="text-xs text-muted-foreground">{c.formats.length} formats + sur mesure</span>
              </button>
            ))}
          </div>
        </TabsContent>
        <TabsContent value="designs" className="mt-5">
          {!designs.data?.length ? <p className="text-sm text-muted-foreground" data-testid="studio-designs-empty">Aucune création pour l'instant.</p> : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="studio-designs">
              {designs.data.map((d) => <DesignCard key={d.id} d={d} cat={cats.find((c) => c.code === d.category)} />)}
            </div>
          )}
        </TabsContent>
        <TabsContent value="requests" className="mt-5"><DesignRequestsTab shopId={shop.id} /></TabsContent>
        <TabsContent value="brand" className="mt-5"><BrandingForm shopId={shop.id} /></TabsContent>
        {can("pricing:edit") && <TabsContent value="prices" className="mt-5">{catalog.data && <PricingForm shopId={shop.id} cats={cats} />}</TabsContent>}
      </Tabs>
      {cat && catalog.data && <StudioWizard shopId={shop.id} catalog={catalog.data} category={cat} onClose={() => setCat(null)} />}
    </div>
  );
}

function DesignCard({ d, cat }: { d: DesignSummary; cat?: StudioCategory }) {
  const full = useQuery({ queryKey: ["studio-design", d.id], queryFn: () => apiGet<DesignOut>(`/studio/designs/${d.id}`), staleTime: 60_000 });
  return (
    <Link to={`/dashboard/studio/${d.id}`} className="rounded-xl border bg-card p-3 transition-shadow hover:shadow-md" data-testid={`studio-design-${d.id}`}>
      <div className="grid aspect-[4/3] place-items-center rounded-lg bg-slate-100 p-2">{full.data && <PageThumb page={full.data.pages[0]} specs={d.specs} className="max-h-full max-w-full shadow" />}</div>
      <p className="mt-2 truncate text-sm font-semibold text-ink">{d.name}</p>
      <p className="text-xs text-muted-foreground">{cat?.emoji} {cat?.name} · {d.status === "approved" ? "BAT validé" : "Brouillon"}{d.order_id ? " · commande créée" : ""} · {formatDateTime(d.updated_at)}</p>
    </Link>
  );
}

function BrandingForm({ shopId }: { shopId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["studio-branding", shopId], queryFn: () => apiGet<StudioBranding>(`/shops/${shopId}/studio/branding`) });
  const [f, setF] = useState<StudioBranding | null>(null);
  const v = f ?? q.data;
  const save = useMutation({
    mutationFn: (b: StudioBranding) => apiPut<StudioBranding>(`/shops/${shopId}/studio/branding`, b),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["studio-branding", shopId] }); setF(null); toast.success("Identité enregistrée : elle sera reprise dans vos prochaines créations"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!v) return null;
  const set = (k: keyof StudioBranding, val: string) => setF({ ...v, [k]: val });
  return (
    <form className="grid max-w-3xl gap-4 rounded-2xl border bg-card p-5 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); save.mutate(v); }} data-testid="studio-branding-form">
      {(["business_name", "address", "phone", "email", "website"] as const).map((k) => (
        <div key={k} className="space-y-1"><Label htmlFor={`b-${k}`}>{{ business_name: "Nom de l'entreprise", address: "Adresse", phone: "Téléphone", email: "E-mail", website: "Site web" }[k]}</Label>
          <Input id={`b-${k}`} value={v[k]} onChange={(e) => set(k, e.target.value)} data-testid={`studio-brand-${k}`} /></div>
      ))}
      <div className="space-y-1"><Label>Couleurs de marque</Label>
        <div className="flex items-center gap-2">
          {[0, 1].map((i) => <input key={i} type="color" value={v.colors[i] ?? (i ? "#38BDF8" : "#0B63F6")} onChange={(e) => { const c = [...v.colors]; c[i] = e.target.value; setF({ ...v, colors: c.filter(Boolean) }); }} className="h-10 w-14 cursor-pointer rounded border" aria-label={`Couleur ${i + 1}`} data-testid={`studio-brand-color-${i}`} />)}
          {v.colors.length > 0 && <Button type="button" variant="ghost" size="sm" onClick={() => setF({ ...v, colors: [] })}>Aucune</Button>}
        </div></div>
      <div className="space-y-1 sm:col-span-2"><Label>Logo</Label>
        <div className="flex items-center gap-3">
          {v.logo_asset_id && <img src={assetUrl(v.logo_asset_id)} alt="Logo de la boutique" className="h-14 w-auto rounded border bg-white p-1" />}
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-muted" data-testid="studio-brand-logo-upload">
            <Upload className="size-4" /> Importer un logo
            <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={async (e) => {
              const file = e.target.files?.[0]; if (!file) return;
              try { const a = await uploadAsset(shopId, file); setF({ ...v, logo_asset_id: a.id }); toast.success("Logo importé — pensez à enregistrer"); } catch (err) { toast.error(errorMessage(err)); }
            }} />
          </label>
        </div></div>
      <Button type="submit" disabled={save.isPending || !f} className="w-fit" data-testid="studio-brand-save">Enregistrer l'identité</Button>
    </form>
  );
}

function PricingForm({ shopId, cats }: { shopId: string; cats: StudioCategory[] }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["studio-pricing", shopId], queryFn: () => apiGet<StudioPricing>(`/shops/${shopId}/studio/pricing`) });
  const [p, setP] = useState<StudioPricing | null>(null);
  const v = p ?? q.data;
  const save = useMutation({
    mutationFn: (b: StudioPricing) => apiPut<StudioPricing>(`/shops/${shopId}/studio/pricing`, b),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["studio-pricing", shopId] }); qc.invalidateQueries({ queryKey: ["studio-catalog", shopId] }); setP(null); toast.success("Tarifs du studio enregistrés"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!v) return null;
  const catP = (code: string) => v.categories[code] ?? { enabled: true, rules: [], finishes: {} };
  const upd = (code: string, patch: Partial<ReturnType<typeof catP>>) => setP({ categories: { ...v.categories, [code]: { ...catP(code), ...patch } } });
  const updRule = (code: string, i: number, patch: Partial<StudioPriceRule>) => upd(code, { rules: catP(code).rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  return (
    <div className="space-y-4" data-testid="studio-pricing-form">
      <StarterPrices shopId={shopId} current={v} />
      <p className="text-sm text-muted-foreground">Aucun prix n'est inventé : sans tarif, le studio demande le montant au moment de créer la commande. Le tarif retenu est celui qui correspond au papier, à l'impression, à la couleur et au palier de quantité le plus élevé atteint.</p>
      {cats.map((c) => {
        const cp = catP(c.code);
        const papers = c.options.find((o) => o.key === "paper")?.choices ?? [];
        const finishOpts = c.options.filter((o) => ["finish", "lamination", "binding", "perforation", "numbering", "cover"].includes(o.key)).flatMap((o) => o.choices);
        return (
          <section key={c.code} className="rounded-2xl border bg-card p-4" data-testid={`studio-price-${c.code}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold text-ink">{c.emoji} {c.name}</h3>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={cp.enabled} onChange={(e) => upd(c.code, { enabled: e.target.checked })} data-testid={`studio-price-${c.code}-enabled`} /> Proposé dans le studio</label>
            </div>
            {cp.rules.map((r, i) => (
              <div key={i} className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-7">
                <select value={r.format_code} onChange={(e) => updRule(c.code, i, { format_code: e.target.value })} className="h-9 rounded-md border bg-background px-2 text-sm" aria-label="Format"><option value="">Tout format</option>{c.formats.map((f) => <option key={f.code} value={f.code}>{f.label}</option>)}</select>
                <select value={r.paper} onChange={(e) => updRule(c.code, i, { paper: e.target.value })} className="h-9 rounded-md border bg-background px-2 text-sm"><option value="">Tout papier</option>{papers.map((x) => <option key={x}>{x}</option>)}</select>
                <select value={r.sides} onChange={(e) => updRule(c.code, i, { sides: e.target.value })} className="h-9 rounded-md border bg-background px-2 text-sm"><option value="">Recto ou R/V</option><option>Recto</option><option>Recto-verso</option></select>
                <select value={r.color} onChange={(e) => updRule(c.code, i, { color: e.target.value as StudioPriceRule["color"] })} className="h-9 rounded-md border bg-background px-2 text-sm"><option value="any">Couleur ou N&B</option><option value="color">Couleur</option><option value="bw">N&B</option></select>
                <Input type="number" min={1} value={r.min_qty} onChange={(e) => updRule(c.code, i, { min_qty: Math.max(1, Number(e.target.value)) })} aria-label="Dès (quantité)" title="Dès (quantité)" />
                <Input type="number" min={0} step="0.01" value={r.unit_cents / 100} onChange={(e) => updRule(c.code, i, { unit_cents: Math.round(Number(e.target.value) * 100) })} aria-label="Prix unitaire TTC €" title={r.per_m2 ? "€ TTC par m²" : "€ TTC par exemplaire"} data-testid={`studio-price-${c.code}-${i}-unit`} />
                <div className="flex items-center gap-2 text-xs"><label className="flex items-center gap-1"><input type="checkbox" checked={r.per_m2} onChange={(e) => updRule(c.code, i, { per_m2: e.target.checked })} /> au m²</label>
                  <button type="button" className="text-rose-600 hover:underline" onClick={() => upd(c.code, { rules: cp.rules.filter((_, j) => j !== i) })}>Retirer</button></div>
              </div>
            ))}
            <Button variant="outline" size="sm" className="mt-3" onClick={() => upd(c.code, { rules: [...cp.rules, { format_code: "", paper: "", sides: "", color: "any", min_qty: 1, unit_cents: 0, per_m2: c.code === "posters" }] })} data-testid={`studio-price-${c.code}-add`}>+ Ajouter un tarif (€ TTC / ex.)</Button>
            {finishOpts.length > 0 && cp.rules.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-3 text-xs">{finishOpts.filter((x) => !["Aucune", "Non", "Même papier"].includes(x)).map((x) => (
                <label key={x} className="flex items-center gap-1">{x} + <Input type="number" min={0} step="0.01" className="h-8 w-20" value={(cp.finishes[x] ?? 0) / 100} onChange={(e) => upd(c.code, { finishes: { ...cp.finishes, [x]: Math.round(Number(e.target.value) * 100) } })} /> €/ex.</label>
              ))}</div>
            )}
          </section>
        );
      })}
      <Button disabled={!p || save.isPending} onClick={() => v && save.mutate(v)} data-testid="studio-pricing-save">Enregistrer les tarifs du studio</Button>
    </div>
  );
}
