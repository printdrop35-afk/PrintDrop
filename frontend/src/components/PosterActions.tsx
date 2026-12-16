import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Download, Eye, ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** The A4 QR poster is a real PDF built by the server (vector QR of this shop's portal URL).
 *  Preview and download use the very same file, and a broken/empty response is never offered for download. */
async function fetchPoster(shopId: string): Promise<Blob> {
  const r = await fetch(`/api/shops/${shopId}/qr-poster.pdf`, { credentials: "include" });
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    throw new Error(typeof body.detail === "string" ? body.detail : "Génération de l'affiche impossible");
  }
  const blob = await r.blob();
  const head = await blob.slice(0, 5).text();
  if (blob.type !== "application/pdf" || blob.size < 2000 || head !== "%PDF-") throw new Error("Le PDF reçu est invalide : réessayez ou contactez le support");
  return blob;
}

export function PosterActions({ shopId, portalUrl }: { shopId: string; portalUrl: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState<"preview" | "download" | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  useEffect(() => { setUrl(null); }, [shopId]);

  const get = async () => {
    if (url) return url;
    const u = URL.createObjectURL(await fetchPoster(shopId));
    setUrl(u);
    return u;
  };
  const run = async (kind: "preview" | "download") => {
    setBusy(kind);
    try {
      const u = await get();
      if (kind === "preview") setOpen(true);
      else {
        const a = document.createElement("a");
        a.href = u; a.download = `affiche-qr-code-${portalUrl.split("/s/")[1] ?? "boutique"}.pdf`;
        document.body.appendChild(a); a.click(); a.remove();
        toast.success("Affiche PDF téléchargée");
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div className="mt-4 grid gap-2 sm:grid-cols-3">
        <Button variant="outline" onClick={() => run("preview")} disabled={!!busy} data-testid="qr-poster-preview-button">
          {busy === "preview" ? <Loader2 className="size-4 animate-spin" /> : <Eye className="size-4" />} Aperçu du poster
        </Button>
        <Button onClick={() => run("download")} disabled={!!busy} data-testid="qr-poster-download-button">
          {busy === "download" ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />} Télécharger PDF
        </Button>
        <a href={portalUrl} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md border bg-white px-3 text-sm font-medium transition-colors hover:bg-muted" data-testid="qr-poster-open-portal">
          <ExternalLink className="size-4" /> Ouvrir le portail client
        </a>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-3xl" data-testid="qr-poster-preview-dialog">
          <DialogHeader>
            <DialogTitle>Aperçu de l'affiche A4</DialogTitle>
            <DialogDescription>C'est exactement le fichier téléchargé. Le QR code ouvre {portalUrl}</DialogDescription>
          </DialogHeader>
          {url && <iframe src={url} title="Affiche QR code" className="h-[72vh] w-full rounded-lg border" data-testid="qr-poster-preview-frame" />}
          <Button onClick={() => run("download")} disabled={!!busy} data-testid="qr-poster-preview-download"><Download className="size-4" /> Télécharger PDF</Button>
        </DialogContent>
      </Dialog>
    </>
  );
}
