import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, ImagePlus, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { csrfHeaders } from "@/lib/api";
import type { DesignRequestCreatedOut, DesignRequestIn } from "@/lib/studio-types";

const PRODUCTS = {
  business_cards: { name: "Cartes de visite", formats: [["eu", "Standard 85 × 55 mm"], ["us", "US 89 × 51 mm"], ["square", "Carrée 55 × 55 mm"]], qty: [100, 250, 500, 1000] },
  flyers: { name: "Flyers", formats: [["a6", "A6 105 × 148 mm"], ["a5", "A5 148 × 210 mm"], ["a4", "A4 210 × 297 mm"], ["dl", "DL 99 × 210 mm"]], qty: [100, 250, 500, 1000, 2500] },
} as const;
const TEXT_FIELDS: [string, string][] = [
  ["business_name", "Nom de l'entreprise"], ["title", "Votre nom ou titre"], ["description", "Métier / slogan / message principal"],
  ["phone", "Téléphone affiché"], ["email", "E-mail affiché"], ["address", "Adresse"], ["website", "Site web / réseaux sociaux"],
];
const sel = "h-10 w-full rounded-md border bg-white px-3 text-sm";

/** Customer side: request a business card / flyer designed by the shop. Price on request (« sur devis »). */
export function DesignRequestDialog({ slug, open, onOpenChange }: { slug: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [product, setProduct] = useState<"business_cards" | "flyers">("business_cards");
  const [form, setForm] = useState({ format_code: "eu", sides: "Recto" as "Recto" | "Recto-verso", quantity: 250, instructions: "", customer_name: "", customer_phone: "", customer_email: "", website: "" });
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<File[]>([]);
  const send = useMutation({
    mutationFn: async () => {
      const body: DesignRequestIn = { product, ...form, texts, customer_email: form.customer_email.trim() || null };
      const fd = new FormData();
      fd.append("data", JSON.stringify(body));
      files.forEach((f) => fd.append("files", f));
      const r = await fetch(`/api/public/shops/${slug}/design-requests`, {
        method: "POST",
        body: fd,
        headers: csrfHeaders(),
        credentials: "include",
      });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(typeof out.detail === "string" ? out.detail : "Envoi impossible, réessayez");
      return out as DesignRequestCreatedOut;
    },
  });
  const P = PRODUCTS[product];
  const pick = (code: "business_cards" | "flyers") => { setProduct(code); setForm((f) => ({ ...f, format_code: PRODUCTS[code].formats[0][0], quantity: PRODUCTS[code].qty[1] })); };
  const submit = (e: FormEvent) => { e.preventDefault(); send.mutate(); };
  const close = (o: boolean) => { onOpenChange(o); if (!o && send.data) { send.reset(); setTexts({}); setFiles([]); } };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg" data-testid="design-request-dialog">
        <DialogHeader>
          <DialogTitle>Commander une création graphique</DialogTitle>
          <DialogDescription>La boutique réalise le design, vous envoie un bon à tirer et son prix. Rien n'est imprimé sans votre accord.</DialogDescription>
        </DialogHeader>
        {send.data ? (
          <div className="space-y-4 text-center" data-testid="design-request-success">
            <CheckCircle2 className="mx-auto size-10 text-emerald-600" />
            <p className="font-semibold text-ink">Demande {send.data.code} envoyée</p>
            <p className="text-sm text-muted-foreground">Gardez ce lien : vous y verrez le bon à tirer et le prix, puis vous pourrez le valider ou demander des modifications.</p>
            <Link to={send.data.tracking_url} className="inline-flex h-11 items-center rounded-md bg-azure px-5 text-sm font-semibold text-white" data-testid="design-request-track-link">Suivre ma demande</Link>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4" data-testid="design-request-form">
            <div className="grid grid-cols-2 gap-2">
              {(Object.keys(PRODUCTS) as (keyof typeof PRODUCTS)[]).map((k) => (
                <button key={k} type="button" onClick={() => pick(k)} data-testid={`design-request-product-${k}`}
                  className={`rounded-xl border px-3 py-3 text-sm font-semibold transition-colors ${product === k ? "border-azure bg-azure/5 text-azure" : "bg-white text-ink"}`}>{PRODUCTS[k].name}</button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2 space-y-1"><Label htmlFor="dr-format">Format</Label>
                <select id="dr-format" className={sel} value={form.format_code} onChange={(e) => setForm({ ...form, format_code: e.target.value })} data-testid="design-request-format">
                  {P.formats.map(([c, l]) => <option key={c} value={c}>{l}</option>)}</select></div>
              <div className="space-y-1"><Label htmlFor="dr-sides">Impression</Label>
                <select id="dr-sides" className={sel} value={form.sides} onChange={(e) => setForm({ ...form, sides: e.target.value as "Recto" | "Recto-verso" })} data-testid="design-request-sides">
                  <option>Recto</option><option>Recto-verso</option></select></div>
              <div className="space-y-1"><Label htmlFor="dr-qty">Quantité</Label>
                <select id="dr-qty" className={sel} value={form.quantity} onChange={(e) => setForm({ ...form, quantity: Number(e.target.value) })} data-testid="design-request-quantity">
                  {P.qty.map((q) => <option key={q} value={q}>{q} ex.</option>)}</select></div>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-semibold text-ink">Textes à faire figurer</legend>
              {TEXT_FIELDS.map(([k, l]) => (
                <Input key={k} placeholder={l} aria-label={l} maxLength={300} value={texts[k] ?? ""} onChange={(e) => setTexts({ ...texts, [k]: e.target.value })} data-testid={`design-request-text-${k}`} />
              ))}
              <Textarea placeholder="Vos idées : couleurs, style, exemples… (facultatif)" maxLength={2000} rows={3} value={form.instructions}
                onChange={(e) => setForm({ ...form, instructions: e.target.value })} data-testid="design-request-instructions" />
            </fieldset>
            <div className="space-y-2">
              <Label>Logo ou photo (3 max., facultatif)</Label>
              <div className="flex flex-wrap gap-2">
                {files.map((f, i) => (
                  <span key={i} className="inline-flex items-center gap-1 rounded-full bg-muted px-3 py-1 text-xs">{f.name.slice(0, 24)}
                    <button type="button" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label="Retirer"><X className="size-3" /></button></span>
                ))}
                {files.length < 3 && (
                  <label className="inline-flex cursor-pointer items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium text-azure" data-testid="design-request-file-label">
                    <ImagePlus className="size-3.5" /> Ajouter une image
                    <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" data-testid="design-request-file"
                      onChange={(e) => { const f = e.target.files?.[0]; if (f) setFiles([...files, f]); e.target.value = ""; }} />
                  </label>
                )}
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1"><Label htmlFor="dr-name">Votre nom *</Label><Input id="dr-name" required minLength={2} maxLength={100} value={form.customer_name} onChange={(e) => setForm({ ...form, customer_name: e.target.value })} data-testid="design-request-name" /></div>
              <div className="space-y-1"><Label htmlFor="dr-phone">Téléphone *</Label><Input id="dr-phone" type="tel" required minLength={6} maxLength={30} value={form.customer_phone} onChange={(e) => setForm({ ...form, customer_phone: e.target.value })} data-testid="design-request-phone" /></div>
              <div className="space-y-1 sm:col-span-2"><Label htmlFor="dr-email">E-mail (pour recevoir le bon à tirer)</Label><Input id="dr-email" type="email" maxLength={200} value={form.customer_email} onChange={(e) => setForm({ ...form, customer_email: e.target.value })} data-testid="design-request-email" /></div>
            </div>
            <input type="text" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />
            {send.isError && <p className="text-sm text-destructive" role="alert" data-testid="design-request-error">{(send.error as Error).message}</p>}
            <p className="text-xs text-muted-foreground">Prix sur devis : la boutique vous indique le prix avec le bon à tirer.</p>
            <Button type="submit" className="h-11 w-full" disabled={send.isPending} data-testid="design-request-submit">
              {send.isPending ? <Loader2 className="size-4 animate-spin" /> : null} Envoyer ma demande
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
