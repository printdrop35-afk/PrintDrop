import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, Loader2, Sparkles, LayoutTemplate } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PageThumb } from "@/components/studio/PageThumb";
import { apiGet, apiPost, errorMessage } from "@/lib/api";
import type { ConceptOut, ConceptsIn, ConceptsOut, DesignIn, DesignOut, DesignSpecs, PagesOut, StudioBranding, StudioCatalogOut, StudioCategory, UsageOut } from "@/lib/studio-types";
import { cn } from "@/lib/utils";

const INFO_FIELDS: { key: string; label: string; multiline?: boolean }[] = [
  { key: "business_name", label: "Nom de l'entreprise" }, { key: "title", label: "Titre (ou nom de la personne)" },
  { key: "description", label: "Description", multiline: true }, { key: "address", label: "Adresse" }, { key: "phone", label: "Téléphone" },
  { key: "email", label: "E-mail" }, { key: "website", label: "Site web" }, { key: "social", label: "Réseaux sociaux" },
];

/** Steps 1-3: product → specifications → information + AI or template → opens the editor with an editable design. */
export function StudioWizard({ shopId, catalog, category, onClose }: { shopId: string; catalog: StudioCatalogOut; category: StudioCategory; onClose: () => void }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const brand = useQuery({ queryKey: ["studio-branding", shopId], queryFn: () => apiGet<StudioBranding>(`/shops/${shopId}/studio/branding`) });
  const usage = useQuery({ queryKey: ["studio-usage", shopId], queryFn: () => apiGet<UsageOut>(`/shops/${shopId}/studio/usage`) });
  const f0 = category.formats[0];
  const [step, setStep] = useState(2);
  const [specs, setSpecs] = useState<DesignSpecs>({
    format_code: f0.code, width_mm: f0.width_mm, height_mm: f0.height_mm, bleed_mm: category.bleed_mm, safe_mm: category.safe_mm,
    quantity: category.default_qty, color: category.mono ? "bw" : "color",
    options: Object.fromEntries(category.options.map((o) => [o.key, o.choices[0]])),
  });
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [style, setStyle] = useState(catalog.styles[0]);
  const [prompt, setPrompt] = useState("");
  const [choices, setChoices] = useState<ConceptOut[] | null>(null);
  const [note, setNote] = useState("");
  const b = brand.data;
  const allTexts: Record<string, string> = { business_name: b?.business_name ?? "", address: b?.address ?? "", phone: b?.phone ?? "", email: b?.email ?? "", website: b?.website ?? "", ...texts };

  const ai = useMutation({
    mutationFn: () => apiPost<ConceptsOut>(`/shops/${shopId}/studio/ai/concepts`, { category: category.code, specs, style, prompt, texts: allTexts } satisfies ConceptsIn),
    onSuccess: (r) => { setChoices(r.concepts); setNote(r.message); setStep(4); qc.invalidateQueries({ queryKey: ["studio-usage", shopId] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const templates = useMutation({
    mutationFn: async () => Promise.all(catalog.styles.map(async (s) => ({ name: `Modèle ${s}`, style: s,
      pages: (await apiPost<PagesOut>(`/shops/${shopId}/studio/templates`, { category: category.code, specs, style: s, texts: allTexts })).pages }))),
    onSuccess: (r) => { setChoices(r); setNote("Modèles modifiables : tous les textes, couleurs et éléments se changent dans l'éditeur."); setStep(4); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const create = useMutation({
    mutationFn: (c: ConceptOut) => apiPost<DesignOut>(`/shops/${shopId}/studio/designs`, {
      category: category.code, name: `${category.name} – ${allTexts.business_name || c.name}`.slice(0, 120), specs, pages: c.pages,
    } satisfies DesignIn),
    onSuccess: (d) => { qc.invalidateQueries({ queryKey: ["studio-designs", shopId] }); onClose(); nav(`/dashboard/studio/${d.id}`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const setOpt = (k: string, v: string) => setSpecs((s) => ({ ...s, options: { ...s.options, [k]: v } }));
  const busy = ai.isPending || templates.isPending || create.isPending;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl" data-testid="studio-wizard">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><span className="text-2xl">{category.emoji}</span> {category.name} · étape {step - 1}/3</DialogTitle>
          <DialogDescription>{step === 2 ? "Choisissez les caractéristiques du produit." : step === 3 ? "Indiquez vos informations : l'IA ou un modèle prépare la mise en page." : note}</DialogDescription>
        </DialogHeader>

        {step === 2 && (
          <div className="grid gap-4 sm:grid-cols-2" data-testid="studio-step-specs">
            <div className="space-y-1.5 sm:col-span-2"><Label>Format</Label>
              <div className="flex flex-wrap gap-2">
                {[...category.formats, { code: "custom", label: "Sur mesure", width_mm: specs.width_mm, height_mm: specs.height_mm }].map((f) => (
                  <button key={f.code} type="button" onClick={() => setSpecs((s) => ({ ...s, format_code: f.code, width_mm: f.width_mm, height_mm: f.height_mm }))}
                    className={cn("rounded-lg border px-3 py-2 text-sm transition-colors", specs.format_code === f.code ? "border-azure bg-azure/10 font-semibold text-azure" : "hover:border-azure/40")}
                    data-testid={`studio-format-${f.code}`}>{f.label}</button>
                ))}
              </div>
            </div>
            <div className="space-y-1.5"><Label htmlFor="sw">Largeur (mm)</Label><Input id="sw" type="number" min={10} max={1500} value={specs.width_mm} disabled={specs.format_code !== "custom"} onChange={(e) => setSpecs({ ...specs, width_mm: Number(e.target.value) })} data-testid="studio-width" /></div>
            <div className="space-y-1.5"><Label htmlFor="sh">Hauteur (mm)</Label><Input id="sh" type="number" min={10} max={1500} value={specs.height_mm} disabled={specs.format_code !== "custom"} onChange={(e) => setSpecs({ ...specs, height_mm: Number(e.target.value) })} data-testid="studio-height" /></div>
            <div className="flex items-end gap-2 sm:col-span-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setSpecs((s) => ({ ...s, format_code: "custom", width_mm: s.height_mm, height_mm: s.width_mm }))} data-testid="studio-orientation">Pivoter (portrait / paysage)</Button>
              <span className="text-xs text-muted-foreground">Fond perdu {specs.bleed_mm} mm · zone de sécurité {specs.safe_mm} mm</span>
            </div>
            {category.options.map((o) => (
              <div key={o.key} className="space-y-1.5"><Label htmlFor={`o-${o.key}`}>{o.label}</Label>
                <select id={`o-${o.key}`} value={specs.options[o.key]} onChange={(e) => setOpt(o.key, e.target.value)} className="h-10 w-full rounded-md border bg-background px-3 text-sm" data-testid={`studio-opt-${o.key}`}>
                  {o.choices.map((c) => <option key={c}>{c}</option>)}
                </select></div>
            ))}
            {!category.mono && <div className="space-y-1.5"><Label htmlFor="sc">Couleur</Label>
              <select id="sc" value={specs.color} onChange={(e) => setSpecs({ ...specs, color: e.target.value as "color" | "bw" })} className="h-10 w-full rounded-md border bg-background px-3 text-sm" data-testid="studio-color">
                <option value="color">Couleur</option><option value="bw">Noir et blanc</option></select></div>}
            <div className="space-y-1.5"><Label htmlFor="sq">Quantité</Label><Input id="sq" type="number" min={1} max={100000} value={specs.quantity} onChange={(e) => setSpecs({ ...specs, quantity: Math.max(1, Number(e.target.value)) })} data-testid="studio-quantity" /></div>
            <div className="flex justify-end sm:col-span-2"><Button onClick={() => setStep(3)} data-testid="studio-next-specs">Continuer</Button></div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4" data-testid="studio-step-info">
            <p className="text-xs text-muted-foreground">Pré-rempli avec l'identité de la boutique (onglet « Identité »). Laissez vide ce que vous ne voulez pas afficher.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {INFO_FIELDS.map((f) => (
                <div key={f.key} className={cn("space-y-1", f.multiline && "sm:col-span-2")}><Label htmlFor={`t-${f.key}`}>{f.label}</Label>
                  {f.multiline ? <Textarea id={`t-${f.key}`} rows={2} maxLength={500} value={allTexts[f.key] ?? ""} onChange={(e) => setTexts({ ...texts, [f.key]: e.target.value })} data-testid={`studio-text-${f.key}`} />
                    : <Input id={`t-${f.key}`} maxLength={200} value={allTexts[f.key] ?? ""} onChange={(e) => setTexts({ ...texts, [f.key]: e.target.value })} data-testid={`studio-text-${f.key}`} />}</div>
              ))}
            </div>
            <div className="space-y-1.5"><Label>Style</Label>
              <div className="flex flex-wrap gap-2">{catalog.styles.map((s) => (
                <button key={s} type="button" onClick={() => setStyle(s)} className={cn("rounded-full border px-3 py-1 text-sm", style === s ? "border-azure bg-azure text-white" : "hover:border-azure/40")} data-testid={`studio-style-${s}`}>{s}</button>
              ))}</div></div>
            <div className="space-y-1.5"><Label htmlFor="sp">Décrivez le design que vous souhaitez créer.</Label>
              <Textarea id="sp" rows={2} maxLength={1000} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Ex : Créer une carte de visite moderne pour un restaurant indien avec des couleurs élégantes." data-testid="studio-prompt" /></div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Button variant="ghost" onClick={() => setStep(2)}><ArrowLeft className="size-4" /> Retour</Button>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground" data-testid="studio-usage">IA : {usage.data ? `${usage.data.used}/${usage.data.limit}` : "…"} aujourd'hui</span>
                <Button variant="outline" disabled={busy} onClick={() => templates.mutate()} data-testid="studio-use-templates"><LayoutTemplate className="size-4" /> Partir d'un modèle</Button>
                <Button disabled={busy} onClick={() => ai.mutate()} data-testid="studio-generate-ai">
                  {ai.isPending ? <><Loader2 className="size-4 animate-spin" /> Création des propositions (≈ 30 s)…</> : <><Sparkles className="size-4" /> Générer 3 propositions IA</>}
                </Button>
              </div>
            </div>
          </div>
        )}

        {step === 4 && choices && (
          <div className="space-y-4" data-testid="studio-step-choose">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {choices.map((c, i) => (
                <button key={i} type="button" disabled={busy} onClick={() => create.mutate(c)} className="group rounded-xl border bg-white p-3 text-left transition-[border-color,box-shadow] hover:border-azure hover:shadow-md" data-testid={`studio-choice-${i}`}>
                  <div className="grid aspect-[4/3] place-items-center overflow-hidden rounded-lg bg-slate-100 p-2">
                    <PageThumb page={c.pages[0]} specs={specs} className="max-h-full max-w-full shadow" />
                  </div>
                  <p className="mt-2 text-sm font-semibold text-ink">{c.name}</p><p className="text-xs text-muted-foreground">{c.style} · cliquer pour modifier</p>
                </button>
              ))}
            </div>
            <Button variant="ghost" onClick={() => setStep(3)}><ArrowLeft className="size-4" /> Modifier les informations</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
