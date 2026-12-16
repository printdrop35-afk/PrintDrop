import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Stage, Layer, Rect, Ellipse, Line, Text, Image as KImage, Transformer, Group } from "react-konva";
import type Konva from "konva";
import useImage from "use-image";
import { QRCodeCanvas } from "qrcode.react";
import "@fontsource/poppins/400.css"; import "@fontsource/poppins/700.css";
import "@fontsource/montserrat/400.css"; import "@fontsource/montserrat/700.css";
import "@fontsource/playfair-display/400.css"; import "@fontsource/playfair-display/700.css";
import "@fontsource/lora/400.css"; import "@fontsource/lora/700.css";
import {
  AlignCenter, AlignLeft, AlignRight, ArrowLeft, Bold, Copy, Download, Eye, ImagePlus, Minus, Plus, QrCode, Redo2, Save, Shapes, Sparkles, Trash2, Type, Undo2,
  ArrowUpToLine, ArrowDownToLine, Printer, CheckCircle2, AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PageThumb } from "@/components/studio/PageThumb";
import { uploadAsset } from "@/components/studio/upload";
import { apiGet, apiPost, apiPut, errorMessage } from "@/lib/api";
import { formatEUR } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  CSS_FONT, PT_TO_MM, assetUrl, starPoints, uid, type AiImageIn, type AssetOut, type DesignElement, type DesignOut, type DesignPage, type ElType,
  type EstimateOut, type PrintJobIn, type PrintJobOut,
} from "@/lib/studio-types";

const BASE = 3.78; // px per mm at 100 %
const FONTS = ["Poppins", "Montserrat", "Playfair Display", "Lora", "Helvetica", "Times"];

export default function StudioEditorPage() {
  const { designId = "" } = useParams();
  const q = useQuery({ queryKey: ["studio-design", designId], queryFn: () => apiGet<DesignOut>(`/studio/designs/${designId}`) });
  if (q.isError) return <p className="text-sm text-rose-700" data-testid="studio-editor-error">{errorMessage(q.error)}</p>;
  if (!q.data) return <p className="text-sm text-muted-foreground">Chargement de la création…</p>;
  return <Editor key={q.data.id} design={q.data} />;
}

function Editor({ design }: { design: DesignOut }) {
  const qc = useQueryClient();
  const { specs } = design;
  const [name, setName] = useState(design.name);
  const [hist, setHist] = useState<{ stack: DesignPage[][]; i: number }>({ stack: [design.pages], i: 0 });
  const pages = hist.stack[hist.i];
  const [pi, setPi] = useState(0);
  const [sel, setSel] = useState<string | null>(null);
  const [zoom, setZoom] = useState(() => Math.min(1.6, 720 / ((specs.width_mm + 2 * specs.bleed_mm) * BASE), 560 / ((specs.height_mm + 2 * specs.bleed_mm) * BASE)));
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState(false);
  const [aiImg, setAiImg] = useState(false);
  const [assets, setAssets] = useState<Record<string, { w: number; h: number }>>({});
  const page = pages[pi] ?? pages[0];
  const el = page.elements.find((e) => e.id === sel) ?? null;
  const s = BASE * zoom, b = specs.bleed_mm;

  const commit = (next: DesignPage[]) => { setHist((h) => ({ stack: [...h.stack.slice(0, h.i + 1), next].slice(-60), i: Math.min(h.i + 1, 59) })); setDirty(true); };
  const setPage = (fn: (p: DesignPage) => DesignPage) => commit(pages.map((p, i) => (i === pi ? fn(p) : p)));
  const patch = (id: string, ch: Partial<DesignElement>) => setPage((p) => ({ ...p, elements: p.elements.map((e) => (e.id === id ? { ...e, ...ch } : e)) }));
  const add = (e: Omit<DesignElement, "id" | "rotation"> & { rotation?: number }) => { const n = { rotation: 0, ...e, id: uid() } as DesignElement; setPage((p) => ({ ...p, elements: [...p.elements, n] })); setSel(n.id); };
  const cx = specs.width_mm / 2, cy = specs.height_mm / 2, m = Math.min(specs.width_mm, specs.height_mm);
  const addShape = (type: ElType) => add({ type, x: cx - m / 6, y: cy - m / 6, w: m / 3, h: type === "line" ? 0 : m / 3, fill: type === "line" ? "" : "#0B63F6", stroke: type === "line" ? "#111827" : "", strokeWidth: type === "line" ? 0.5 : 0, opacity: 1 });

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if ((ev.target as HTMLElement)?.closest("input,textarea,select")) return;
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z") { ev.preventDefault(); setHist((h) => ({ ...h, i: ev.shiftKey ? Math.min(h.stack.length - 1, h.i + 1) : Math.max(0, h.i - 1) })); }
      if ((ev.key === "Delete" || ev.key === "Backspace") && sel) { setPage((p) => ({ ...p, elements: p.elements.filter((e) => e.id !== sel) })); setSel(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const body = () => ({ category: design.category, name, specs, pages });
  const save = useMutation({
    mutationFn: () => apiPut<DesignOut>(`/studio/designs/${design.id}`, body()),
    onSuccess: (d) => { qc.setQueryData(["studio-design", design.id], d); qc.invalidateQueries({ queryKey: ["studio-designs", design.shop_id] }); setDirty(false); toast.success("Brouillon enregistré"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const upload = async (file?: File) => {
    if (!file) return;
    try { const a = await uploadAsset(design.shop_id, file); registerAsset(a); add({ type: "image", assetId: a.id, x: cx - m / 4, y: cy - m / 4, w: m / 2, h: (m / 2) * (a.height / a.width), fit: "contain" }); }
    catch (err) { toast.error(errorMessage(err)); }
  };
  const registerAsset = (a: AssetOut) => setAssets((x) => ({ ...x, [a.id]: { w: a.width, h: a.height } }));

  const warnings = useMemo(() => {
    const out: string[] = [];
    pages.forEach((p) => p.elements.forEach((e) => {
      const label = `${p.name} · ${e.type === "text" ? `« ${(e.text || "").slice(0, 24)} »` : e.type}`;
      if (e.type === "text") {
        const lines = estimateLines(e);
        if (lines * (e.fontSize || 10) * PT_TO_MM * 1.2 > e.h + 0.5) out.push(`${label} : texte qui dépasse de son cadre`);
        if (e.x < specs.safe_mm || e.y < specs.safe_mm || e.x + e.w > specs.width_mm - specs.safe_mm || e.y + e.h > specs.height_mm - specs.safe_mm) out.push(`${label} : hors de la zone de sécurité (risque de coupe)`);
        if ((e.text || "").includes("[à compléter]")) out.push(`${label} : information à compléter`);
        if ((e.fontSize || 10) < 6) out.push(`${label} : texte très petit (< 6 pt)`);
      }
      if (e.type === "image" && e.assetId && assets[e.assetId]) {
        const dpi = Math.round(assets[e.assetId].w / (e.w / 25.4));
        if (dpi < 150) out.push(`${label} : résolution faible (${dpi} ppp, 300 ppp recommandés)`);
      }
    }));
    return out;
  }, [pages, assets, specs]);

  return (
    <div className="space-y-3" data-testid="studio-editor">
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/dashboard/studio" className="inline-flex items-center gap-1 text-sm text-azure hover:underline" data-testid="studio-editor-back"><ArrowLeft className="size-4" /> Studio</Link>
        <Input value={name} onChange={(e) => { setName(e.target.value); setDirty(true); }} className="h-9 max-w-xs font-semibold" maxLength={120} data-testid="studio-design-name" aria-label="Nom de la création" />
        <span className="text-xs text-muted-foreground" data-testid="studio-design-size">{specs.width_mm} × {specs.height_mm} mm · {specs.quantity} ex.</span>
        <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", design.status === "approved" && !dirty ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700")} data-testid="studio-design-status">
          {design.status === "approved" && !dirty ? "BAT validé" : dirty ? "Modifications non enregistrées" : "Brouillon"}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={save.isPending} onClick={() => save.mutate()} data-testid="studio-save"><Save className="size-4" /> Enregistrer le brouillon</Button>
          <Button size="sm" onClick={() => setPreview(true)} data-testid="studio-open-preview"><Eye className="size-4" /> Aperçu avant impression</Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1 rounded-xl border bg-card p-1.5" role="toolbar" aria-label="Outils">
        <Tool icon={Type} label="Texte" testId="tool-text" onClick={() => add({ type: "text", x: cx - m / 3, y: cy - 5, w: (m * 2) / 3, h: 10, text: "Votre texte", fontFamily: "Poppins", fontSize: Math.max(8, Math.round(m / 8)), bold: false, align: "center", color: "#111827" })} />
        <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-sm hover:bg-muted" data-testid="tool-image"><ImagePlus className="size-4" /> Image / logo
          <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => upload(e.target.files?.[0])} /></label>
        <Tool icon={Sparkles} label="Image IA" testId="tool-ai-image" onClick={() => setAiImg(true)} />
        <Tool icon={Shapes} label="Rectangle" testId="tool-rect" onClick={() => addShape("rect")} />
        <Tool label="◯" title="Cercle" testId="tool-ellipse" onClick={() => addShape("ellipse")} />
        <Tool label="△" title="Triangle" testId="tool-triangle" onClick={() => addShape("triangle")} />
        <Tool label="★" title="Étoile" testId="tool-star" onClick={() => addShape("star")} />
        <Tool label="—" title="Ligne" testId="tool-line" onClick={() => addShape("line")} />
        <Tool icon={QrCode} label="QR code" testId="tool-qr" onClick={() => add({ type: "qr", x: cx - m / 6, y: cy - m / 6, w: m / 3, h: m / 3, value: "https://printdrop.fr", color: "#000000" })} />
        <span className="mx-1 h-6 w-px bg-border" />
        <Tool icon={Undo2} title="Annuler (Ctrl+Z)" testId="tool-undo" disabled={hist.i === 0} onClick={() => setHist((h) => ({ ...h, i: Math.max(0, h.i - 1) }))} />
        <Tool icon={Redo2} title="Rétablir (Ctrl+Maj+Z)" testId="tool-redo" disabled={hist.i >= hist.stack.length - 1} onClick={() => setHist((h) => ({ ...h, i: Math.min(h.stack.length - 1, h.i + 1) }))} />
        <Tool icon={Minus} title="Zoom arrière" testId="tool-zoom-out" onClick={() => setZoom((z) => Math.max(0.1, z / 1.2))} />
        <span className="w-12 text-center text-xs" data-testid="studio-zoom">{Math.round(zoom * 100)} %</span>
        <Tool icon={Plus} title="Zoom avant" testId="tool-zoom-in" onClick={() => setZoom((z) => Math.min(8, z * 1.2))} />
        <span className="mx-1 h-6 w-px bg-border" />
        <label className="flex items-center gap-1.5 px-2 text-sm">Fond <input type="color" value={page.background} onChange={(e) => setPage((p) => ({ ...p, background: e.target.value }))} className="h-7 w-9 cursor-pointer rounded border" data-testid="tool-background" /></label>
      </div>

      <div className="grid gap-3 lg:grid-cols-[1fr_300px]">
        <div className="min-w-0 rounded-xl border bg-slate-100">
          {pages.length > 1 && (
            <div className="flex flex-wrap gap-1 border-b bg-card p-1.5" data-testid="studio-pages">
              {pages.map((p, i) => <button key={i} type="button" onClick={() => { setPi(i); setSel(null); }} className={cn("rounded-md px-3 py-1 text-sm", i === pi ? "bg-azure text-white" : "hover:bg-muted")} data-testid={`studio-page-${i}`}>{p.name}</button>)}
            </div>
          )}
          <div className="max-h-[70vh] overflow-auto p-6">
            <div className="mx-auto w-fit shadow-xl" data-testid="studio-canvas">
            <Stage width={(specs.width_mm + 2 * b) * s} height={(specs.height_mm + 2 * b) * s}
              onMouseDown={(e) => { if (e.target === e.target.getStage() || e.target.name() === "bg") setSel(null); }}>
              <Layer>
                <Rect name="bg" x={0} y={0} width={(specs.width_mm + 2 * b) * s} height={(specs.height_mm + 2 * b) * s} fill={page.background} />
                <Group x={b * s} y={b * s}>
                  {page.elements.map((e) => <ElNode key={e.id} el={e} s={s} selected={e.id === sel} onSelect={() => setSel(e.id)} onChange={(ch) => patch(e.id, ch)} onAsset={(id, w, h) => setAssets((x) => (x[id] ? x : { ...x, [id]: { w, h } }))} />)}
                </Group>
                <Rect x={b * s} y={b * s} width={specs.width_mm * s} height={specs.height_mm * s} stroke="#111827" strokeWidth={1} dash={[4, 3]} listening={false} />
                <Rect x={(b + specs.safe_mm) * s} y={(b + specs.safe_mm) * s} width={(specs.width_mm - 2 * specs.safe_mm) * s} height={(specs.height_mm - 2 * specs.safe_mm) * s} stroke="#10B981" strokeWidth={1} dash={[2, 3]} listening={false} />
              </Layer>
            </Stage>
            </div>
            <p className="mt-3 text-center text-[11px] text-slate-500">Trait noir = coupe · vert = zone de sécurité · au-delà = fond perdu ({b} mm), coupé à l'impression.</p>
          </div>
        </div>

        <aside className="space-y-3 rounded-xl border bg-card p-4" data-testid="studio-properties">
          {!el ? <p className="text-sm text-muted-foreground">Cliquez sur un élément pour le modifier. Glissez pour déplacer, poignées pour redimensionner et pivoter.</p> : (
            <>
              <div className="flex flex-wrap gap-1">
                <Tool icon={Copy} title="Dupliquer" testId="prop-duplicate" onClick={() => add({ ...el, x: el.x + 3, y: el.y + 3 })} />
                <Tool icon={ArrowUpToLine} title="Premier plan" testId="prop-front" onClick={() => setPage((p) => ({ ...p, elements: [...p.elements.filter((x) => x.id !== el.id), el] }))} />
                <Tool icon={ArrowDownToLine} title="Arrière-plan" testId="prop-back" onClick={() => setPage((p) => ({ ...p, elements: [el, ...p.elements.filter((x) => x.id !== el.id)] }))} />
                <Tool icon={Trash2} title="Supprimer" testId="prop-delete" onClick={() => { setPage((p) => ({ ...p, elements: p.elements.filter((x) => x.id !== el.id) })); setSel(null); }} />
              </div>
              <div className="flex flex-wrap gap-1 text-xs" aria-label="Aligner sur la page">
                {([["Gauche", { x: specs.safe_mm }], ["Centre H", { x: (specs.width_mm - el.w) / 2 }], ["Droite", { x: specs.width_mm - specs.safe_mm - el.w }],
                  ["Haut", { y: specs.safe_mm }], ["Milieu V", { y: (specs.height_mm - el.h) / 2 }], ["Bas", { y: specs.height_mm - specs.safe_mm - el.h }]] as const).map(([l, ch]) => (
                  <button key={l} type="button" className="rounded border px-2 py-1 hover:bg-muted" onClick={() => patch(el.id, ch)} data-testid={`prop-align-${l}`}>{l}</button>
                ))}
              </div>
              {el.type === "text" && (
                <>
                  <Textarea rows={3} value={el.text} onChange={(e) => patch(el.id, { text: e.target.value })} data-testid="prop-text" aria-label="Texte" />
                  <div className="grid grid-cols-2 gap-2">
                    <select value={el.fontFamily} onChange={(e) => patch(el.id, { fontFamily: e.target.value })} className="h-9 rounded-md border bg-background px-2 text-sm" data-testid="prop-font" aria-label="Police">{FONTS.map((f) => <option key={f}>{f}</option>)}</select>
                    <Input type="number" min={4} max={300} value={el.fontSize} onChange={(e) => patch(el.id, { fontSize: Number(e.target.value) })} data-testid="prop-font-size" aria-label="Taille (pt)" title="Taille (pt)" />
                  </div>
                  <div className="flex items-center gap-1">
                    <Tool icon={Bold} title="Gras" testId="prop-bold" active={el.bold} onClick={() => patch(el.id, { bold: !el.bold })} />
                    <Tool icon={AlignLeft} title="Aligner à gauche" testId="prop-align-left" active={el.align === "left"} onClick={() => patch(el.id, { align: "left" })} />
                    <Tool icon={AlignCenter} title="Centrer" testId="prop-align-center" active={el.align === "center"} onClick={() => patch(el.id, { align: "center" })} />
                    <Tool icon={AlignRight} title="Aligner à droite" testId="prop-align-right" active={el.align === "right"} onClick={() => patch(el.id, { align: "right" })} />
                    <input type="color" value={el.color} onChange={(e) => patch(el.id, { color: e.target.value })} className="ml-auto h-8 w-10 cursor-pointer rounded border" data-testid="prop-color" aria-label="Couleur du texte" />
                  </div>
                </>
              )}
              {["rect", "ellipse", "triangle", "star", "line"].includes(el.type) && (
                <div className="grid grid-cols-2 gap-2 text-sm">
                  {el.type !== "line" && <label className="flex items-center justify-between gap-2">Remplissage <input type="color" value={el.fill || "#ffffff"} onChange={(e) => patch(el.id, { fill: e.target.value })} className="h-8 w-10 rounded border" data-testid="prop-fill" /></label>}
                  <label className="flex items-center justify-between gap-2">Contour <input type="color" value={el.stroke || "#000000"} onChange={(e) => patch(el.id, { stroke: e.target.value, strokeWidth: el.strokeWidth || 0.4 })} className="h-8 w-10 rounded border" data-testid="prop-stroke" /></label>
                  <label className="col-span-2 flex items-center gap-2">Épaisseur (mm)<Input type="number" min={0} max={20} step={0.1} value={el.strokeWidth ?? 0} onChange={(e) => patch(el.id, { strokeWidth: Number(e.target.value) })} className="h-8" /></label>
                  {el.type !== "line" && <button type="button" className="col-span-2 text-left text-xs text-azure hover:underline" onClick={() => patch(el.id, { fill: "" })}>Sans remplissage</button>}
                </div>
              )}
              {el.type === "qr" && <div className="space-y-1"><Label htmlFor="qrv">Lien ou texte du QR code</Label><Input id="qrv" value={el.value} onChange={(e) => patch(el.id, { value: e.target.value })} data-testid="prop-qr-value" /></div>}
              <div className="grid grid-cols-2 gap-2 text-xs">
                {(["x", "y", "w", "h", "rotation"] as const).map((k) => (
                  <label key={k} className="flex items-center gap-1">{{ x: "X mm", y: "Y mm", w: "Larg. mm", h: "Haut. mm", rotation: "Rotation °" }[k]}
                    <Input type="number" step={0.5} value={Math.round(el[k] * 10) / 10} onChange={(e) => patch(el.id, { [k]: Number(e.target.value) })} className="h-8" data-testid={`prop-${k}`} /></label>
                ))}
                <label className="flex items-center gap-1">Opacité<Input type="number" min={0.05} max={1} step={0.05} value={el.opacity ?? 1} onChange={(e) => patch(el.id, { opacity: Number(e.target.value) })} className="h-8" /></label>
              </div>
            </>
          )}
          {warnings.length > 0 && (
            <div className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900" data-testid="studio-warnings">
              <p className="mb-1 flex items-center gap-1 font-semibold"><AlertTriangle className="size-3.5" /> À vérifier ({warnings.length})</p>
              <ul className="list-disc space-y-0.5 pl-4">{warnings.slice(0, 8).map((w, i) => <li key={i}>{w}</li>)}</ul>
            </div>
          )}
        </aside>
      </div>
      <div className="hidden" aria-hidden="true">{page.elements.filter((e) => e.type === "qr").map((e) => <QRCodeCanvas key={e.id} id={`qr-${e.id}`} value={e.value || " "} size={512} fgColor={e.color || "#000000"} marginSize={0} />)}</div>
      {preview && <PrintPreview design={design} body={body()} dirty={dirty} warnings={warnings} onClose={() => setPreview(false)} onSaved={() => setDirty(false)} />}
      {aiImg && <AiImageDialog shopId={design.shop_id} onClose={() => setAiImg(false)} onDone={(a) => { registerAsset(a); add({ type: "image", assetId: a.id, x: 0, y: 0, w: specs.width_mm, h: specs.width_mm * (a.height / a.width), fit: "contain" }); }} />}
    </div>
  );
}

function estimateLines(e: DesignElement): number {
  const size = (e.fontSize || 10) * PT_TO_MM, perLine = Math.max(1, Math.floor(e.w / (size * 0.52)));
  return (e.text || "").split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0);
}

function Tool({ icon: Icon, label, title, testId, onClick, disabled, active }: { icon?: typeof Type; label?: string; title?: string; testId: string; onClick: () => void; disabled?: boolean; active?: boolean }) {
  return (
    <button type="button" title={title ?? label} aria-label={title ?? label} disabled={disabled} onClick={onClick} data-testid={testId}
      className={cn("inline-flex h-9 items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors hover:bg-muted disabled:opacity-40", active && "bg-azure/10 text-azure")}>
      {Icon && <Icon className="size-4" />}{label && <span className={cn(Icon && "hidden sm:inline")}>{label}</span>}
    </button>
  );
}

function ElNode({ el, s, selected, onSelect, onChange, onAsset }: { el: DesignElement; s: number; selected: boolean; onSelect: () => void; onChange: (c: Partial<DesignElement>) => void; onAsset: (id: string, w: number, h: number) => void }) {
  const ref = useRef<Konva.Node>(null);
  const tr = useRef<Konva.Transformer>(null);
  const [img] = useImage(el.type === "image" && el.assetId ? assetUrl(el.assetId) : "", "use-credentials");
  const [, tick] = useState(0);
  useEffect(() => { if (selected && tr.current && ref.current) { tr.current.nodes([ref.current]); tr.current.getLayer()?.batchDraw(); } }, [selected]);
  useEffect(() => { if (img && el.assetId) onAsset(el.assetId, img.naturalWidth, img.naturalHeight); }, [img, el.assetId, onAsset]);
  useEffect(() => { if (el.type === "qr") { const t = setTimeout(() => tick((n) => n + 1), 50); return () => clearTimeout(t); } }, [el.type, el.value, el.color]);
  const common = {
    ref: ref as never, x: el.x * s, y: el.y * s, rotation: el.rotation, draggable: true, opacity: el.opacity ?? 1, onMouseDown: onSelect, onTap: onSelect,
    onDragEnd: (e: Konva.KonvaEventObject<DragEvent>) => onChange({ x: e.target.x() / s, y: e.target.y() / s }),
    onTransformEnd: () => {
      const n = ref.current!; const sx = n.scaleX(), sy = n.scaleY(); n.scaleX(1); n.scaleY(1);
      onChange({ x: n.x() / s, y: n.y() / s, rotation: n.rotation(), w: Math.max(1, (el.w * s * sx) / s), h: el.type === "line" ? el.h * sy : Math.max(1, (el.h * s * sy) / s) });
    },
  };
  const fill = el.fill || undefined, stroke = el.stroke || undefined, sw = (el.strokeWidth || 0) * s;
  let node: React.ReactNode = null;
  if (el.type === "rect") node = <Rect {...common} width={el.w * s} height={el.h * s} fill={fill} stroke={stroke} strokeWidth={sw} cornerRadius={(el.radius || 0) * s} />;
  else if (el.type === "ellipse") node = <Ellipse {...common} offsetX={-el.w * s / 2} offsetY={-el.h * s / 2} radiusX={el.w * s / 2} radiusY={el.h * s / 2} fill={fill} stroke={stroke} strokeWidth={sw} />;
  else if (el.type === "line") node = <Line {...common} points={[0, 0, el.w * s, el.h * s]} stroke={el.stroke || "#111827"} strokeWidth={Math.max(1, sw)} hitStrokeWidth={12} />;
  else if (el.type === "triangle") node = <Line {...common} closed points={[el.w * s / 2, 0, el.w * s, el.h * s, 0, el.h * s]} fill={fill} stroke={stroke} strokeWidth={sw} />;
  else if (el.type === "star") node = <Line {...common} closed points={starPoints(el.w * s, el.h * s)} fill={fill} stroke={stroke} strokeWidth={sw} />;
  else if (el.type === "image") {
    let iw = el.w * s, ih = el.h * s, ox = 0, oy = 0;
    if (img && el.fit !== "stretch") { const r = Math.min(iw / img.naturalWidth, ih / img.naturalHeight); ox = (iw - img.naturalWidth * r) / 2; oy = (ih - img.naturalHeight * r) / 2; iw = img.naturalWidth * r; ih = img.naturalHeight * r; }
    node = <Group {...common}><Rect width={el.w * s} height={el.h * s} fill="rgba(0,0,0,0.001)" />{img && <KImage image={img} x={ox} y={oy} width={iw} height={ih} />}</Group>;
  } else if (el.type === "qr") {
    const c = document.getElementById(`qr-${el.id}`) as HTMLCanvasElement | null;
    node = <Group {...common}><Rect width={el.w * s} height={el.h * s} fill="#fff" />{c && <KImage image={c} width={el.w * s} height={el.h * s} />}</Group>;
  } else if (el.type === "text") {
    node = <Text {...common} width={el.w * s} height={el.h * s} text={el.text} fontFamily={CSS_FONT[el.fontFamily || "Helvetica"]} fontStyle={el.bold ? "bold" : "normal"}
      fontSize={(el.fontSize || 10) * PT_TO_MM * s} lineHeight={1.2} align={el.align} fill={el.color} wrap="word" />;
  }
  return <>{node}{selected && <Transformer ref={tr} rotateEnabled keepRatio={el.type === "image" || el.type === "qr"} anchorSize={9} borderStroke="#0B63F6" anchorStroke="#0B63F6" />}</>;
}

function AiImageDialog({ shopId, onClose, onDone }: { shopId: string; onClose: () => void; onDone: (a: AssetOut) => void }) {
  const qc = useQueryClient();
  const [prompt, setPrompt] = useState("");
  const [kind, setKind] = useState<AiImageIn["kind"]>("illustration");
  const gen = useMutation({
    mutationFn: () => apiPost<AssetOut>(`/shops/${shopId}/studio/ai/image`, { prompt, kind } satisfies AiImageIn),
    onSuccess: (a) => { qc.invalidateQueries({ queryKey: ["studio-usage", shopId] }); onDone(a); onClose(); toast.success("Image ajoutée : redimensionnez-la et placez-la où vous voulez"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="studio-ai-image-dialog">
        <DialogHeader><DialogTitle>Créer une image avec l'IA</DialogTitle><DialogDescription>Fond ou illustration sans texte (les textes restent modifiables à part). Compte dans la limite quotidienne.</DialogDescription></DialogHeader>
        <div className="flex gap-2">{(["illustration", "background"] as const).map((k) => <button key={k} type="button" onClick={() => setKind(k)} className={cn("rounded-full border px-3 py-1 text-sm", kind === k && "border-azure bg-azure text-white")}>{k === "background" ? "Fond" : "Illustration"}</button>)}</div>
        <Textarea rows={3} maxLength={600} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Ex : épices indiennes colorées vues de dessus, ambiance chaleureuse" data-testid="studio-ai-image-prompt" />
        <Button disabled={prompt.trim().length < 3 || gen.isPending} onClick={() => gen.mutate()} data-testid="studio-ai-image-generate">{gen.isPending ? "Création de l'image (≈ 20 s)…" : "Générer l'image"}</Button>
      </DialogContent>
    </Dialog>
  );
}

function PrintPreview({ design, body, dirty, warnings, onClose, onSaved }: { design: DesignOut; body: Omit<DesignOut, "id" | "shop_id" | "status" | "created_by" | "created_at" | "updated_at" | "approved_at" | "order_id">; dirty: boolean; warnings: string[]; onClose: () => void; onSaved: () => void }) {
  const qc = useQueryClient();
  const [approved, setApproved] = useState(design.status === "approved" && !dirty);
  const [customer, setCustomer] = useState("");
  const [amount, setAmount] = useState("");
  const [job, setJob] = useState<PrintJobOut | null>(null);
  const est = useQuery({ queryKey: ["studio-estimate", design.id, approved], queryFn: () => apiGet<EstimateOut>(`/studio/designs/${design.id}/estimate`) });
  const approve = useMutation({
    mutationFn: async () => { await apiPut<DesignOut>(`/studio/designs/${design.id}`, body); return apiPost<DesignOut>(`/studio/designs/${design.id}/approve`); },
    onSuccess: (d) => { qc.setQueryData(["studio-design", design.id], d); qc.invalidateQueries({ queryKey: ["studio-designs", design.shop_id] }); setApproved(true); onSaved(); toast.success("Bon à tirer validé"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const print = useMutation({
    mutationFn: () => apiPost<PrintJobOut>(`/studio/designs/${design.id}/print-job`, { approved: true, customer_name: customer, amount_cents: est.data?.configured ? null : Math.round(Number(amount.replace(",", ".")) * 100) } satisfies PrintJobIn),
    onSuccess: (r) => { setJob(r); qc.invalidateQueries({ queryKey: ["orders"] }); toast.success(`Commande ${r.code} créée dans « Commandes »`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const s = body.specs;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-4xl" data-testid="studio-print-preview">
        <DialogHeader><DialogTitle>Aperçu avant impression (BAT)</DialogTitle>
          <DialogDescription data-testid="studio-preview-dims">Format fini {s.width_mm} × {s.height_mm} mm · avec fond perdu {s.width_mm + 2 * s.bleed_mm} × {s.height_mm + 2 * s.bleed_mm} mm · marge de sécurité {s.safe_mm} mm · {s.quantity} ex. · PDF vectoriel RVB</DialogDescription></DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          {body.pages.map((p, i) => (
            <figure key={i} className="rounded-lg bg-slate-100 p-3"><PageThumb page={p} specs={s} showGuides className="mx-auto max-h-72 w-full" testId={`studio-preview-page-${i}`} />
              <figcaption className="mt-1 text-center text-xs text-slate-600">{p.name}</figcaption></figure>
          ))}
        </div>
        <p className="text-xs text-slate-500"><span className="text-rose-600">Rouge</span> = fond perdu (coupé) · noir = coupe · <span className="text-emerald-600">vert</span> = zone de sécurité.</p>
        {warnings.length > 0 ? (
          <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900" data-testid="studio-preview-warnings"><p className="font-semibold">Points à vérifier :</p><ul className="list-disc pl-5">{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>
        ) : <p className="flex items-center gap-1 text-sm text-emerald-700"><CheckCircle2 className="size-4" /> Aucun problème détecté.</p>}
        <p className="text-xs text-muted-foreground">Textes proposés par l'IA : relisez noms, coordonnées et orthographe avant de valider.</p>
        <div className="flex flex-wrap gap-2">
          <a href={`/api/studio/designs/${design.id}/pdf?layout=product`} className="inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-sm hover:bg-muted" data-testid="studio-download-pdf"><Download className="size-4" /> PDF du produit (fond perdu + traits de coupe)</a>
          <a href={`/api/studio/designs/${design.id}/pdf?layout=sheet`} className="inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-sm hover:bg-muted" data-testid="studio-download-sheet"><Download className="size-4" /> PDF planche A4/A3</a>
          {dirty && <span className="self-center text-xs text-amber-700">Les PDF reflètent la dernière version enregistrée.</span>}
        </div>
        <div className="space-y-3 rounded-xl border p-4">
          {!approved ? (
            <Button onClick={() => approve.mutate()} disabled={approve.isPending} data-testid="studio-approve"><CheckCircle2 className="size-4" /> J'ai vérifié : valider le bon à tirer</Button>
          ) : job ? (
            <p className="text-sm text-emerald-800" data-testid="studio-print-job-done">Commande <b>{job.code}</b> créée ({formatEUR(job.total_cents)}) : {job.sheets} planche(s) {job.paper}, {job.copies_per_sheet} par planche. Lancez l'impression depuis <Link to="/dashboard" className="underline">Commandes</Link> — rien n'est envoyé à l'imprimante sans votre action.</p>
          ) : (
            <>
              <p className="text-sm" data-testid="studio-estimate">{est.data ? (est.data.configured ? <>Prix estimé : <b>{formatEUR(est.data.total_cents ?? 0)}</b> · {est.data.detail}</> : est.data.detail) : "Calcul du prix…"}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <Input placeholder="Nom du client (facultatif)" value={customer} onChange={(e) => setCustomer(e.target.value)} data-testid="studio-job-customer" />
                {est.data && !est.data.configured && <Input placeholder="Montant TTC à facturer (€)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="studio-job-amount" />}
              </div>
              <Button onClick={() => print.mutate()} disabled={print.isPending || (!!est.data && !est.data.configured && !amount)} data-testid="studio-create-print-job"><Printer className="size-4" /> Créer le travail d'impression</Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
