import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiGet, apiPost, errorMessage } from "@/lib/api";
import { formatDateTime, formatEUR } from "@/i18n";
import { REQUEST_STATUS, assetUrl, type DesignRequestOut, type PrintJobOut, type SendProofIn, type StartRequestOut } from "@/lib/studio-types";

const TEXT_LABELS: Record<string, string> = { business_name: "Entreprise", title: "Nom / titre", description: "Métier / message", phone: "Téléphone", email: "E-mail", address: "Adresse", website: "Site / réseaux" };

/** Shop side: customer design requests coming from the QR page. */
export function DesignRequestsTab({ shopId }: { shopId: string }) {
  const q = useQuery({ queryKey: ["studio-requests", shopId], queryFn: () => apiGet<DesignRequestOut[]>(`/shops/${shopId}/studio/requests`), refetchInterval: 30_000 });
  if (q.isLoading) return <Loader2 className="size-5 animate-spin text-azure" />;
  if (!q.data?.length) return <p className="rounded-xl border bg-white p-6 text-sm text-muted-foreground" data-testid="studio-requests-empty">Aucune demande pour l'instant. Vos clients peuvent commander une carte de visite ou un flyer depuis votre page QR code.</p>;
  return <div className="space-y-3" data-testid="studio-requests-list">{q.data.map((r) => <RequestCard key={r.id} r={r} shopId={shopId} />)}</div>;
}

function RequestCard({ r, shopId }: { r: DesignRequestOut; shopId: string }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [price, setPrice] = useState(r.price_cents != null ? (r.price_cents / 100).toFixed(2) : "");
  const refresh = () => qc.invalidateQueries({ queryKey: ["studio-requests", shopId] });
  const start = useMutation({ mutationFn: () => apiPost<StartRequestOut>(`/studio/requests/${r.id}/start`), onSuccess: (s) => { refresh(); nav(`/dashboard/studio/${s.design_id}`); }, onError: (e) => toast.error(errorMessage(e)) });
  const proof = useMutation({
    mutationFn: () => apiPost<DesignRequestOut>(`/studio/requests/${r.id}/send-proof`, { price_cents: Math.round(Number(price.replace(",", ".")) * 100) } satisfies SendProofIn),
    onSuccess: () => { refresh(); toast.success("Bon à tirer et prix envoyés au client"); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const order = useMutation({
    mutationFn: () => apiPost<PrintJobOut>(`/studio/designs/${r.design_id}/print-job`, { approved: true, customer_name: "", amount_cents: null }),
    onSuccess: (j) => { refresh(); toast.success(`Commande ${j.code} créée dans « Commandes »`); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const cancel = useMutation({ mutationFn: () => apiPost<DesignRequestOut>(`/studio/requests/${r.id}/cancel`), onSuccess: refresh });
  const priceOk = price.trim() !== "" && Number(price.replace(",", ".")) >= 0;
  const open = !["ordered", "cancelled"].includes(r.status);

  return (
    <article className="rounded-xl border bg-white p-5" data-testid={`studio-request-${r.code}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-ink">{r.product_name} · {r.format_label} · {r.quantity} ex. · {r.sides}</p>
          <p className="text-sm text-muted-foreground">{r.code} · {r.customer_name} · {r.customer_phone}{r.customer_email ? ` · ${r.customer_email}` : ""} · {formatDateTime(r.created_at)}</p>
        </div>
        <span className="rounded-full bg-azure/10 px-3 py-1 text-xs font-semibold text-azure" data-testid={`studio-request-status-${r.code}`}>{REQUEST_STATUS[r.status]}</span>
      </div>
      <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        {Object.entries(r.texts).filter(([, v]) => v).map(([k, v]) => <div key={k}><dt className="inline text-muted-foreground">{TEXT_LABELS[k] ?? k} : </dt><dd className="inline">{v}</dd></div>)}
      </dl>
      {r.instructions && <p className="mt-2 rounded-md bg-muted p-2 text-sm">« {r.instructions} »</p>}
      {r.customer_comment && <p className="mt-2 rounded-md bg-amber-50 p-2 text-sm text-amber-900" data-testid={`studio-request-comment-${r.code}`}>Modification demandée : « {r.customer_comment} »</p>}
      {r.asset_ids.length > 0 && <div className="mt-3 flex gap-2">{r.asset_ids.map((id) => <a key={id} href={assetUrl(id)} target="_blank" rel="noreferrer"><img src={assetUrl(id)} alt="Image envoyée par le client" className="size-16 rounded border object-contain" /></a>)}</div>}
      {open && (
        <div className="mt-4 flex flex-wrap items-end gap-2">
          <Button variant="outline" onClick={() => start.mutate()} disabled={start.isPending} data-testid={`studio-request-open-${r.code}`}><ExternalLink className="size-4" /> {r.design_id ? "Ouvrir la maquette" : "Créer la maquette dans le Studio"}</Button>
          {r.design_id && r.status !== "approved" && (
            <>
              <label className="text-sm">Prix TTC (€)<Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" className="mt-1 w-28" data-testid={`studio-request-price-${r.code}`} /></label>
              <Button onClick={() => proof.mutate()} disabled={!priceOk || proof.isPending} data-testid={`studio-request-send-proof-${r.code}`}>Envoyer le BAT et le prix</Button>
            </>
          )}
          {r.status === "approved" && <Button onClick={() => order.mutate()} disabled={order.isPending} data-testid={`studio-request-order-${r.code}`}>Créer la commande ({r.price_cents != null ? formatEUR(r.price_cents) : ""})</Button>}
          <Button variant="ghost" className="text-destructive" onClick={() => cancel.mutate()} data-testid={`studio-request-cancel-${r.code}`}>Annuler la demande</Button>
        </div>
      )}
      {r.order_code && <p className="mt-3 text-sm text-emerald-700">Commande {r.order_code} créée — à imprimer depuis « Commandes ».</p>}
    </article>
  );
}
