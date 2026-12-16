import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, PencilLine } from "lucide-react";
import { Logo } from "@/components/Logo";
import { PoweredBy } from "@/components/site/SiteChrome";
import { PageThumb } from "@/components/studio/PageThumb";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { apiGet, apiPost, errorMessage } from "@/lib/api";
import { formatDateTime, formatEUR } from "@/i18n";
import { REQUEST_STATUS, type DesignDecisionIn, type DesignRequestPublicOut } from "@/lib/studio-types";

/** Public page reached from the private link: see the proof + price, approve it or ask for changes. */
export default function DesignRequestTracking() {
  const { requestId = "" } = useParams();
  const [params] = useSearchParams();
  const t = params.get("t") ?? "";
  const qc = useQueryClient();
  const key = ["design-request", requestId, t];
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<DesignRequestPublicOut>(`/public/design-requests/${requestId}?t=${encodeURIComponent(t)}`), enabled: !!t, refetchInterval: 30_000 });
  const [changes, setChanges] = useState(false);
  const [comment, setComment] = useState("");
  const decide = useMutation({
    mutationFn: (body: DesignDecisionIn) => apiPost<DesignRequestPublicOut>(`/public/design-requests/${requestId}/decision?t=${encodeURIComponent(t)}`, body),
    onSuccess: (r) => { qc.setQueryData(key, r); setChanges(false); },
  });
  const r = q.data;
  const src = (id: string) => `/api/public/design-requests/${requestId}/assets/${id}?t=${encodeURIComponent(t)}`;

  return (
    <div className="min-h-dvh bg-[#F4F7FC]">
      <header className="border-b bg-white"><div className="mx-auto flex h-14 max-w-[640px] items-center px-4"><Logo /></div></header>
      <main className="mx-auto max-w-[640px] space-y-5 px-4 py-8">
        {q.isLoading && <Loader2 className="mx-auto size-6 animate-spin text-azure" />}
        {(q.isError || !t) && <p className="rounded-xl border bg-white p-5 text-sm text-destructive" data-testid="dr-track-error">Lien invalide ou expiré. Utilisez le lien reçu lors de votre demande.</p>}
        {r && (
          <>
            <section className="rounded-2xl border bg-white p-5">
              <p className="text-xs font-semibold tracking-wider text-azure uppercase">Demande {r.code} · <Link to={`/s/${r.shop_slug}`} className="hover:underline">{r.shop_name}</Link></p>
              <h1 className="mt-1 font-heading text-2xl font-bold text-ink" data-testid="dr-track-title">{r.product_name} · {r.format_label}</h1>
              <p className="text-sm text-muted-foreground">{r.quantity} ex. · {r.sides}</p>
              <p className="mt-3 inline-flex rounded-full bg-azure/10 px-3 py-1 text-sm font-semibold text-azure" data-testid="dr-track-status">{REQUEST_STATUS[r.status]}</p>
              {r.status === "new" || r.status === "in_progress" ? <p className="mt-3 text-sm text-slate-600">La boutique prépare votre maquette. Revenez sur cette page : le bon à tirer et le prix s'afficheront ici.</p> : null}
              {r.order_code && <p className="mt-3 text-sm" data-testid="dr-track-order">Commande <Link to={`/suivi/${r.order_code}`} className="font-semibold text-azure hover:underline">{r.order_code}</Link> créée : suivez l'impression.</p>}
            </section>
            {r.proof_specs && r.proof_pages.length > 0 && (
              <section className="space-y-3 rounded-2xl border bg-white p-5" data-testid="dr-track-proof">
                <h2 className="font-semibold text-ink">Bon à tirer</h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  {r.proof_pages.map((p, i) => (
                    <figure key={i}><PageThumb page={p} specs={r.proof_specs!} assetSrc={src} className="w-full rounded border shadow-sm" testId={`dr-track-page-${i}`} />
                      <figcaption className="mt-1 text-center text-xs text-muted-foreground">{p.name}</figcaption></figure>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">Vérifiez l'orthographe, les numéros et les coordonnées : le document sera imprimé tel quel après validation.</p>
                {r.price_cents != null && <p className="text-lg font-bold text-ink" data-testid="dr-track-price">Prix : {formatEUR(r.price_cents)}</p>}
                {r.status === "proof_sent" && !changes && (
                  <div className="flex flex-wrap gap-2">
                    <Button className="h-11" onClick={() => decide.mutate({ approve: true, comment: "" })} disabled={decide.isPending} data-testid="dr-track-approve"><CheckCircle2 className="size-4" /> Je valide le bon à tirer et le prix</Button>
                    <Button variant="outline" className="h-11" onClick={() => setChanges(true)} data-testid="dr-track-changes"><PencilLine className="size-4" /> Demander une modification</Button>
                  </div>
                )}
                {changes && (
                  <div className="space-y-2">
                    <Textarea rows={3} maxLength={1000} placeholder="Ex : agrandir le logo, corriger le numéro de téléphone…" value={comment} onChange={(e) => setComment(e.target.value)} data-testid="dr-track-comment" />
                    <Button onClick={() => decide.mutate({ approve: false, comment })} disabled={decide.isPending} data-testid="dr-track-send-changes">Envoyer ma demande de modification</Button>
                  </div>
                )}
                {decide.isError && <p className="text-sm text-destructive" role="alert">{errorMessage(decide.error)}</p>}
                {r.status === "approved" && <p className="text-sm font-medium text-emerald-700" data-testid="dr-track-approved">Merci ! La boutique lance la commande ; vous paierez au retrait.</p>}
              </section>
            )}
            <section className="rounded-2xl border bg-white p-5">
              <h2 className="text-sm font-semibold text-ink">Historique</h2>
              <ul className="mt-2 space-y-1 text-sm">{r.history.map((h, i) => <li key={i}>{REQUEST_STATUS[h.status]} <span className="text-muted-foreground">· {formatDateTime(h.at)}</span>{h.comment ? ` — « ${h.comment} »` : ""}</li>)}</ul>
            </section>
          </>
        )}
        <PoweredBy />
      </main>
    </div>
  );
}
