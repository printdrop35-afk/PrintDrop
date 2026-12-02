"""Studio de création graphique (Agent dashboard). Every route is tenant-scoped: a shop's designs, assets, branding and
studio prices are only reachable by members of that shop's organization. AI calls are server-side (EMERGENT_LLM_KEY)
and capped per organization per day; when the AI is unavailable, editable templates are returned instead."""

import base64
import io
import json
import math
import os
import re
import uuid
from datetime import datetime, timezone

from emergentintegrations.llm.chat import LlmChat, UserMessage
from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile
from PIL import Image
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from lib.authz import Principal, audit, now_utc, require_tenant
from lib.billing import org_can_take_orders, org_printer_label
from lib.db import db
from lib.storage import read_file, save_file
from lib.studio_catalog import CATEGORIES, CATEGORY_BY_CODE, FONTS, STYLES, build_template, eid
from lib.studio_pdf import render_product_pdf, render_sheet_pdf
from models.studio import (AiImageIn, AssetOut, ConceptOut, ConceptsIn, ConceptsOut, DesignIn, DesignOut, DesignPage, DesignSummary,
                           EstimateOut, PagesOut, PrintJobIn, PrintJobOut, StudioBranding, StudioCatalogOut, StudioCategory,
                           StudioPricing, TemplateIn, UsageOut)
from routers.public import new_pickup_code

router = APIRouter(tags=["studio"])
AI_DAILY_LIMIT = int(os.environ.get("STUDIO_AI_DAILY_LIMIT", "100"))
TEXT_MODEL = ("anthropic", "claude-sonnet-5-5")
IMAGE_MODEL = ("gemini", "gemini-3.1-flash-image-preview")
EL_TYPES = {"text", "rect", "ellipse", "line", "triangle", "star", "image", "qr"}
HEX = re.compile(r"#[0-9A-Fa-f]{6}")


async def shop_of(p: Principal, shop_id: str) -> dict:
    shop = await db.shops.find_one({"id": shop_id, "org_id": p.org_id}, {"_id": 0})
    if not shop:
        raise HTTPException(status_code=404, detail="Boutique introuvable")
    return shop


async def design_of(p: Principal, design_id: str) -> dict:
    d = await db.studio_designs.find_one({"id": design_id, "org_id": p.org_id}, {"_id": 0})
    if not d:
        raise HTTPException(status_code=404, detail="Création introuvable")
    return d


def category_or_422(code: str) -> dict:
    cat = CATEGORY_BY_CODE.get(code)
    if not cat:
        raise HTTPException(status_code=422, detail="Catégorie inconnue")
    return cat


async def take_ai_credit(p: Principal) -> None:
    day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    await db.studio_usage.update_one({"org_id": p.org_id, "day": day}, {"$setOnInsert": {"count": 0}}, upsert=True)
    ok = await db.studio_usage.find_one_and_update({"org_id": p.org_id, "day": day, "count": {"$lt": AI_DAILY_LIMIT}}, {"$inc": {"count": 1}})
    if not ok:
        raise HTTPException(status_code=429, detail=f"Limite quotidienne de {AI_DAILY_LIMIT} créations IA atteinte pour aujourd'hui. Utilisez un modèle ou réessayez demain.")


def llm_key() -> str:
    key = os.environ.get("EMERGENT_LLM_KEY", "")
    if not key:
        raise HTTPException(status_code=503, detail="Service IA non configuré")
    return key


# ---------- catalogue, branding, pricing, usage ----------
@router.get("/shops/{shop_id}/studio/catalog", response_model=StudioCatalogOut)
async def catalog(shop_id: str, p: Principal = Depends(require_tenant("orders:read"))):
    shop = await shop_of(p, shop_id)
    pricing = (shop.get("studio_pricing") or {}).get("categories", {})
    cats = [StudioCategory(**{k: v for k, v in c.items() if k != "pages"}, enabled=pricing.get(c["code"], {}).get("enabled", True)) for c in CATEGORIES]
    return StudioCatalogOut(categories=cats, styles=STYLES, fonts=FONTS, ai_limit_per_day=AI_DAILY_LIMIT)


@router.get("/shops/{shop_id}/studio/branding", response_model=StudioBranding)
async def get_branding(shop_id: str, p: Principal = Depends(require_tenant("orders:read"))):
    shop = await shop_of(p, shop_id)
    b = shop.get("studio_branding") or {"business_name": shop["name"], "address": shop.get("address", "")}
    return StudioBranding(**b)


@router.put("/shops/{shop_id}/studio/branding", response_model=StudioBranding)
async def put_branding(shop_id: str, body: StudioBranding, p: Principal = Depends(require_tenant("orders:update"))):
    await shop_of(p, shop_id)
    if body.logo_asset_id and not await db.studio_assets.find_one({"id": body.logo_asset_id, "org_id": p.org_id}):
        raise HTTPException(status_code=422, detail="Logo introuvable")
    await db.shops.update_one({"id": shop_id, "org_id": p.org_id}, {"$set": {"studio_branding": body.model_dump()}})
    await audit("studio.branding_update", principal=p, resource_type="shop", resource_id=shop_id)
    return body


@router.get("/shops/{shop_id}/studio/pricing", response_model=StudioPricing)
async def get_studio_pricing(shop_id: str, p: Principal = Depends(require_tenant("orders:read"))):
    shop = await shop_of(p, shop_id)
    return StudioPricing(**(shop.get("studio_pricing") or {}))


@router.put("/shops/{shop_id}/studio/pricing", response_model=StudioPricing)
async def put_studio_pricing(shop_id: str, body: StudioPricing, p: Principal = Depends(require_tenant("pricing:edit"))):
    await shop_of(p, shop_id)
    unknown = set(body.categories) - set(CATEGORY_BY_CODE)
    if unknown:
        raise HTTPException(status_code=422, detail="Catégorie inconnue")
    await db.shops.update_one({"id": shop_id, "org_id": p.org_id}, {"$set": {"studio_pricing": body.model_dump()}})
    await audit("studio.pricing_update", principal=p, resource_type="shop", resource_id=shop_id)
    return body


@router.get("/shops/{shop_id}/studio/usage", response_model=UsageOut)
async def usage(shop_id: str, p: Principal = Depends(require_tenant("orders:read"))):
    await shop_of(p, shop_id)
    u = await db.studio_usage.find_one({"org_id": p.org_id, "day": datetime.now(timezone.utc).strftime("%Y-%m-%d")}, {"_id": 0})
    return UsageOut(used=(u or {}).get("count", 0), limit=AI_DAILY_LIMIT)


def estimate(shop: dict, design: dict) -> EstimateOut:
    s = design["specs"]
    cp = (shop.get("studio_pricing") or {}).get("categories", {}).get(design["category"])
    if not cp or not cp.get("rules"):
        return EstimateOut(configured=False, total_cents=None, detail="Tarif non configuré pour ce produit (Studio › Tarifs du studio)")
    opts, qty = s.get("options", {}), int(s.get("quantity", 1))
    sides = opts.get("sides", "")
    ok = [r for r in cp["rules"] if (not r.get("paper") or r["paper"] == opts.get("paper", "")) and (not r.get("sides") or r["sides"] == sides)
          and (not r.get("format_code") or r["format_code"] == s.get("format_code", ""))
          and r.get("color", "any") in ("any", s.get("color", "color")) and qty >= r.get("min_qty", 1)]
    if not ok:
        return EstimateOut(configured=False, total_cents=None, detail="Aucun tarif ne correspond à ces options (papier, impression, quantité)")
    r = max(ok, key=lambda r: (r.get("min_qty", 1), bool(r.get("format_code")), bool(r.get("paper")), bool(r.get("sides"))))
    area = float(s["width_mm"]) * float(s["height_mm"]) / 1_000_000
    unit = r["unit_cents"] * area if r.get("per_m2") else r["unit_cents"]
    extras = sum(cents for opt, cents in (cp.get("finishes") or {}).items() if opt in opts.values())
    total = round((unit + extras) * qty)
    return EstimateOut(configured=True, total_cents=total, detail=f"{qty} × {(unit + extras) / 100:.2f} € (tarif dès {r.get('min_qty', 1)} ex.)")


# ---------- assets ----------
async def store_asset(p: Principal, shop_id: str, data: bytes, origin: str) -> AssetOut:
    return await store_asset_raw(p.org_id or "", shop_id, data, origin, p.email)


async def store_asset_raw(org_id: str, shop_id: str, data: bytes, origin: str, created_by: str) -> AssetOut:
    try:
        im = Image.open(io.BytesIO(data))
        im.load()
    except Exception as exc:
        raise HTTPException(status_code=422, detail="Image illisible (PNG, JPEG ou WebP attendu)") from exc
    fmt = (im.format or "").upper()
    if fmt not in ("PNG", "JPEG", "WEBP"):
        raise HTTPException(status_code=422, detail="Format d'image non pris en charge (PNG, JPEG ou WebP)")
    if fmt == "WEBP":
        buf = io.BytesIO()
        im.save(buf, "PNG")
        data, fmt = buf.getvalue(), "PNG"
    kind = "png" if fmt == "PNG" else "jpg"
    key = await save_file(org_id, shop_id, data, kind)
    asset = {"id": str(uuid.uuid4()), "org_id": org_id, "shop_id": shop_id, "storage_key": key, "mime": f"image/{'png' if kind == 'png' else 'jpeg'}",
             "width": im.width, "height": im.height, "origin": origin, "created_at": now_utc(), "created_by": created_by}
    await db.studio_assets.insert_one(dict(asset))
    return AssetOut(id=asset["id"], width=im.width, height=im.height, mime=asset["mime"])


@router.post("/shops/{shop_id}/studio/assets", response_model=AssetOut)
async def upload_asset(shop_id: str, file: UploadFile = File(...), p: Principal = Depends(require_tenant("orders:update"))):
    await shop_of(p, shop_id)
    data = await file.read(15 * 1024 * 1024 + 1)
    if len(data) > 15 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Image trop lourde (15 Mo max.)")
    return await store_asset(p, shop_id, data, "upload")


@router.get("/studio/assets/{asset_id}")
async def get_asset(asset_id: str, p: Principal = Depends(require_tenant("orders:read"))):
    a = await db.studio_assets.find_one({"id": asset_id, "org_id": p.org_id}, {"_id": 0})
    if not a:
        raise HTTPException(status_code=404, detail="Image introuvable")
    return Response(await read_file(a["storage_key"]), media_type=a["mime"], headers={"Cache-Control": "private, max-age=86400"})


async def asset_bytes(org_id: str, pages: list[dict]) -> dict[str, bytes]:
    ids = {el.get("assetId") for pg in pages for el in pg.get("elements", []) if el.get("type") == "image" and el.get("assetId")}
    out = {}
    for a in await db.studio_assets.find({"id": {"$in": list(ids)}, "org_id": org_id}, {"_id": 0}).to_list(200):
        out[a["id"]] = await read_file(a["storage_key"])
    return out


# ---------- templates & AI ----------
@router.post("/shops/{shop_id}/studio/templates", response_model=PagesOut)
async def template(shop_id: str, body: TemplateIn, p: Principal = Depends(require_tenant("orders:read"))):
    shop = await shop_of(p, shop_id)
    cat = category_or_422(body.category)
    brand = shop.get("studio_branding") or {"business_name": shop["name"], "address": shop.get("address", "")}
    return PagesOut(pages=[DesignPage(**pg) for pg in build_template(cat, body.specs.model_dump(), body.style, brand, body.texts)])


SYSTEM = """Tu es directeur artistique pour une boutique d'impression. Tu proposes des mises en page imprimables, élégantes et lisibles.
Réponds UNIQUEMENT en JSON : {"concepts":[{"name":"…","style":"…","background":"#RRGGBB","elements":[…]}]} avec exactement 3 concepts différents.
Unités en millimètres, origine en haut à gauche de la zone de coupe. Chaque élément :
- texte : {"type":"text","x":,"y":,"w":,"h":,"text":"…","fontFamily":"Poppins|Montserrat|Playfair Display|Lora","fontSize": points,"bold":true|false,"align":"left|center|right","color":"#RRGGBB","role":"business_name|title|description|contact|other"}
- formes décoratives : {"type":"rect|ellipse|triangle|star|line","x":,"y":,"w":,"h":,"fill":"#RRGGBB"|"","stroke":"#RRGGBB"|"","strokeWidth": mm,"radius": mm,"opacity":0-1}
- emplacement logo (si un logo existe) : {"type":"logo","x":,"y":,"w":,"h":}
Règles : textes en français, n'invente AUCUNE coordonnée (téléphone, adresse, prix, dates) : utilise seulement celles fournies, sinon "[à compléter]".
Garde tous les textes à l'intérieur de la zone de sécurité indiquée, taille minimale 6 pt, bon contraste. Les formes peuvent déborder jusqu'au fond perdu."""


def sanitize(elements: list, w: float, h: float, logo_id: str | None) -> list[dict]:
    out = []
    num = lambda v, lo, hi, d=0.0: max(lo, min(hi, float(v))) if isinstance(v, (int, float)) else d  # noqa: E731
    for el in elements[:40]:
        if not isinstance(el, dict):
            continue
        t = el.get("type")
        if t == "logo":
            if not logo_id:
                continue
            el = {**el, "type": "image", "assetId": logo_id, "fit": "contain", "role": "logo"}
            t = "image"
        if t not in EL_TYPES or t == "qr":
            continue
        e = {"id": eid(), "type": t, "x": num(el.get("x"), -w, 2 * w), "y": num(el.get("y"), -h, 2 * h), "w": num(el.get("w"), 0.5, 3 * w, w / 2),
             "h": num(el.get("h"), 0 if t == "line" else 0.5, 3 * h, h / 4), "rotation": num(el.get("rotation"), -360, 360)}
        if t == "text":
            e.update(text=str(el.get("text", ""))[:600], fontFamily=el.get("fontFamily") if el.get("fontFamily") in FONTS else "Poppins",
                     fontSize=num(el.get("fontSize"), 5, 300, 10), bold=bool(el.get("bold")), italic=False,
                     align=el.get("align") if el.get("align") in ("left", "center", "right") else "left",
                     color=el.get("color") if HEX.fullmatch(str(el.get("color", ""))) else "#111827", role=str(el.get("role", ""))[:30])
        elif t == "image":
            e.update(assetId=el["assetId"], fit="contain", role="logo")
        else:
            e.update(fill=el.get("fill") if HEX.fullmatch(str(el.get("fill", ""))) else "", stroke=el.get("stroke") if HEX.fullmatch(str(el.get("stroke", ""))) else "",
                     strokeWidth=num(el.get("strokeWidth"), 0, 20), radius=num(el.get("radius"), 0, 100), opacity=num(el.get("opacity"), 0.05, 1, 1))
            if t == "line" and not e["stroke"]:
                e["stroke"], e["strokeWidth"] = "#111827", 0.4
        out.append(e)
    return out


@router.post("/shops/{shop_id}/studio/ai/concepts", response_model=ConceptsOut)
async def concepts(shop_id: str, body: ConceptsIn, p: Principal = Depends(require_tenant("orders:update"))):
    shop = await shop_of(p, shop_id)
    cat = category_or_422(body.category)
    brand = shop.get("studio_branding") or {"business_name": shop["name"], "address": shop.get("address", "")}
    specs = body.specs.model_dump()
    w, h = specs["width_mm"], specs["height_mm"]

    def fallback(msg: str) -> ConceptsOut:
        styles = [body.style] + [s for s in ("Moderne", "Élégant", "Créatif", "Minimaliste") if s != body.style][:2]
        return ConceptsOut(source="template", message=msg, concepts=[
            ConceptOut(name=f"Modèle {s}", style=s, pages=[DesignPage(**pg) for pg in build_template(cat, specs, s, brand, body.texts)]) for s in styles])

    await take_ai_credit(p)
    infos = {**{k: v for k, v in brand.items() if isinstance(v, str) and v and k != "logo_asset_id"}, **{k: v for k, v in body.texts.items() if v}}
    msg = (f"Produit : {cat['name']} ({specs.get('options', {})}). Zone de coupe : {w} × {h} mm, fond perdu {specs['bleed_mm']} mm, "
           f"zone de sécurité {specs['safe_mm']} mm depuis chaque bord. Style souhaité : {body.style}. "
           f"{'Impression monochrome (une seule couleur d encre). ' if cat.get('mono') else ''}"
           f"Couleurs de marque : {brand.get('colors') or 'libres'}. Logo disponible : {'oui' if brand.get('logo_asset_id') else 'non'}.\n"
           f"Informations : {json.dumps(infos, ensure_ascii=False)}\nDemande : {body.prompt or 'design professionnel'}")
    try:
        chat = LlmChat(api_key=llm_key(), session_id=f"studio-{uuid.uuid4()}", system_message=SYSTEM).with_model(*TEXT_MODEL)
        text = await chat.send_message(UserMessage(text=msg))
        m = re.search(r"\{.*\}", text or "", re.S)
        data = json.loads(m.group(0)) if m else {}
    except Exception:  # noqa: BLE001 — any provider/parse failure → editable templates
        return fallback("Le service IA est momentanément indisponible : voici des modèles modifiables à la place.")
    out = []
    for c in (data.get("concepts") or [])[:3]:
        els = sanitize(c.get("elements") or [], w, h, brand.get("logo_asset_id"))
        if not any(e["type"] == "text" for e in els):
            continue
        bg = c.get("background") if HEX.fullmatch(str(c.get("background", ""))) else "#FFFFFF"
        pages = [DesignPage(name="Recto", background=bg, elements=els)]
        extra = build_template(cat, specs, body.style, brand, body.texts)[1:]  # verso / inner pages start from the template
        pages += [DesignPage(**{**pg, "background": bg}) for pg in extra]
        out.append(ConceptOut(name=str(c.get("name") or "Proposition")[:60], style=str(c.get("style") or body.style)[:30], pages=pages))
    if not out:
        return fallback("L'IA n'a pas renvoyé de proposition exploitable : voici des modèles modifiables.")
    await audit("studio.ai_concepts", principal=p, resource_type="shop", resource_id=shop_id, details={"category": cat["code"]})
    return ConceptsOut(source="ai", message="Propositions générées par l'IA : relisez et corrigez tous les textes avant impression.", concepts=out)


@router.post("/shops/{shop_id}/studio/ai/image", response_model=AssetOut)
async def ai_image(shop_id: str, body: AiImageIn, p: Principal = Depends(require_tenant("orders:update"))):
    await shop_of(p, shop_id)
    await take_ai_credit(p)
    hint = ("Fond décoratif pour impression, sans aucun texte ni lettre, couleurs harmonieuses, haute définition : " if body.kind == "background"
            else "Illustration professionnelle pour support imprimé, sans texte, fond uni : ")
    try:
        chat = LlmChat(api_key=llm_key(), session_id=f"studio-img-{uuid.uuid4()}", system_message="Tu génères des images pour l'impression.")
        chat.with_model(*IMAGE_MODEL).with_params(modalities=["image", "text"])
        _, images = await chat.send_message_multimodal_response(UserMessage(text=hint + body.prompt))
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail="La génération d'image a échoué, réessayez ou importez une photo.") from exc
    if not images:
        raise HTTPException(status_code=502, detail="Aucune image générée, reformulez la demande.")
    asset = await store_asset(p, shop_id, base64.b64decode(images[0]["data"]), "ai")
    await audit("studio.ai_image", principal=p, resource_type="shop", resource_id=shop_id)
    return asset


# ---------- designs ----------
def summary(d: dict) -> DesignSummary:
    return DesignSummary(**{k: d.get(k) for k in DesignSummary.model_fields})


@router.get("/shops/{shop_id}/studio/designs", response_model=list[DesignSummary])
async def list_designs(shop_id: str, p: Principal = Depends(require_tenant("orders:read"))):
    await shop_of(p, shop_id)
    rows = await db.studio_designs.find({"org_id": p.org_id, "shop_id": shop_id}, {"_id": 0, "pages": 0}).sort("updated_at", -1).to_list(300)
    return [summary(r) for r in rows]


@router.post("/shops/{shop_id}/studio/designs", response_model=DesignOut)
async def create_design(shop_id: str, body: DesignIn, p: Principal = Depends(require_tenant("orders:update"))):
    await shop_of(p, shop_id)
    category_or_422(body.category)
    now = now_utc()
    d = {**body.model_dump(), "id": str(uuid.uuid4()), "org_id": p.org_id, "shop_id": shop_id, "status": "draft", "created_by": p.email,
         "created_at": now, "updated_at": now, "approved_at": None, "order_id": None}
    await db.studio_designs.insert_one(dict(d))
    await audit("studio.design_create", principal=p, resource_type="studio_design", resource_id=d["id"], details={"category": body.category})
    return DesignOut(**d)


@router.get("/studio/designs/{design_id}", response_model=DesignOut)
async def get_design(design_id: str, p: Principal = Depends(require_tenant("orders:read"))):
    return DesignOut(**await design_of(p, design_id))


@router.put("/studio/designs/{design_id}", response_model=DesignOut)
async def update_design(design_id: str, body: DesignIn, p: Principal = Depends(require_tenant("orders:update"))):
    await design_of(p, design_id)
    category_or_422(body.category)
    d = await db.studio_designs.find_one_and_update(
        {"id": design_id, "org_id": p.org_id},
        {"$set": {**body.model_dump(), "updated_at": now_utc(), "status": "draft", "approved_at": None}},  # any edit needs a new approval
        projection={"_id": 0}, return_document=ReturnDocument.AFTER)
    return DesignOut(**d)


@router.delete("/studio/designs/{design_id}")
async def delete_design(design_id: str, p: Principal = Depends(require_tenant("orders:update"))):
    await design_of(p, design_id)
    await db.studio_designs.delete_one({"id": design_id, "org_id": p.org_id})
    await audit("studio.design_delete", principal=p, resource_type="studio_design", resource_id=design_id)
    return {"ok": True}


@router.post("/studio/designs/{design_id}/approve", response_model=DesignOut)
async def approve(design_id: str, p: Principal = Depends(require_tenant("orders:update"))):
    await design_of(p, design_id)
    d = await db.studio_designs.find_one_and_update({"id": design_id, "org_id": p.org_id}, {"$set": {"status": "approved", "approved_at": now_utc()}},
                                                    projection={"_id": 0}, return_document=ReturnDocument.AFTER)
    await audit("studio.design_approve", principal=p, resource_type="studio_design", resource_id=design_id)
    return DesignOut(**d)


@router.get("/studio/designs/{design_id}/estimate", response_model=EstimateOut)
async def get_estimate(design_id: str, p: Principal = Depends(require_tenant("orders:read"))):
    d = await design_of(p, design_id)
    return estimate(await shop_of(p, d["shop_id"]), d)


@router.get("/studio/designs/{design_id}/pdf")
async def pdf(design_id: str, layout: str = "product", p: Principal = Depends(require_tenant("orders:read"))):
    d = await design_of(p, design_id)
    imgs = await asset_bytes(p.org_id or "", d["pages"])
    data = render_sheet_pdf(d, imgs)[0] if layout == "sheet" else render_product_pdf(d, imgs)
    safe = re.sub(r"[^\w\- ]+", "", d["name"]).strip() or "creation"
    return Response(data, media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{safe}-{layout}.pdf"'})


@router.post("/studio/designs/{design_id}/print-job", response_model=PrintJobOut)
async def print_job(design_id: str, body: PrintJobIn, p: Principal = Depends(require_tenant("orders:update"))):
    """Creates a normal order in « Commandes » (status pending). Nothing is sent to a printer: staff print it from the order."""
    d = await design_of(p, design_id)
    if not body.approved or d["status"] != "approved":
        raise HTTPException(status_code=409, detail="Validez d'abord le bon à tirer (aperçu avant impression)")
    shop = await shop_of(p, d["shop_id"])
    if not await org_can_take_orders(shop["org_id"]):
        raise HTTPException(status_code=402, detail="Abonnement inactif : impossible de créer une commande")
    req = await db.design_requests.find_one({"id": d["request_id"], "org_id": p.org_id}, {"_id": 0}) if d.get("request_id") else None
    if req and req["status"] != "approved":
        raise HTTPException(status_code=409, detail="Le client n'a pas encore validé le bon à tirer")
    est = estimate(shop, d)
    total = req["price_cents"] if req else est.total_cents if est.configured else body.amount_cents
    if total is None:
        raise HTTPException(status_code=422, detail="Indiquez le montant : aucun tarif du studio ne correspond à ce produit")
    data, paper, per_sheet = render_sheet_pdf(d, await asset_bytes(p.org_id or "", d["pages"]))
    qty = int(d["specs"].get("quantity", 1))
    sheets = max(1, math.ceil(qty / per_sheet))
    key = await save_file(shop["org_id"], shop["id"], data, "pdf")
    now = now_utc()
    doc_id, order_id = str(uuid.uuid4()), str(uuid.uuid4())
    filename = f"{d['name'][:80]} - planche {paper}.pdf"
    await db.documents.insert_one({"id": doc_id, "org_id": shop["org_id"], "shop_id": shop["id"], "order_id": order_id, "filename": filename,
                                   "kind": "pdf", "page_count": len(d["pages"]), "size_bytes": len(data), "storage_key": key, "token_hash": "",
                                   "status": "attached", "created_at": now, "source": "studio", "studio_design_id": d["id"]})
    duplex = len(d["pages"]) == 2
    cat = CATEGORY_BY_CODE[d["category"]]
    line = {"kind": "print", "label": f"Studio · {cat['name']} · {qty} ex. ({sheets} planche(s) {paper}, {per_sheet}/planche)",
            "document_id": doc_id, "filename": filename,
            "options": {"paper_size": paper, "color": d["specs"].get("color", "color"), "duplex": duplex, "copies": min(sheets, 100), "page_range": ""},
            "pages": len(d["pages"]), "copies": sheets, "sheets": sheets * (1 if duplex else len(d["pages"])), "unit_cents": 0, "subtotal_cents": total}
    order = {"id": order_id, "code": "", "org_id": shop["org_id"], "shop_id": shop["id"], "shop_name": shop["name"], "shop_slug": shop["slug"],
             "customer_name": (req or {}).get("customer_name") or body.customer_name.strip() or "Création studio",
             "customer_phone": (req or {}).get("customer_phone", ""), "customer_email": (req or {}).get("customer_email"), "notify": False,
             "public_origin": (req or {}).get("public_origin", ""), "phone_digits": (req or {}).get("phone_digits", ""), "note": f"Création studio « {d['name']} » — {est.detail if est.configured else 'montant saisi par la boutique'}",
             "lines": [line], "total_cents": total, "currency": "EUR", "total_ht_cents": total, "vat_cents": 0, "vat_rate_bp": 0, "discount_cents": 0,
             "promo_code": None, "status": "pending", "payment_status": "unpaid", "payment_method": None, "paid_at": None, "created_at": now,
             "updated_at": now, "history": [{"status": "pending", "at": now, "by": p.email}], "printer_plan": await org_printer_label(shop["org_id"]),
             "source": "studio"}
    for attempt in range(5):
        order["code"] = order["active_code"] = await new_pickup_code()
        try:
            await db.orders.insert_one(dict(order))
            break
        except DuplicateKeyError:
            if attempt == 4:
                raise HTTPException(status_code=503, detail="Réessayez dans un instant")
    await db.studio_designs.update_one({"id": d["id"]}, {"$set": {"order_id": order_id}})
    if req:
        await db.design_requests.update_one({"id": req["id"]}, {"$set": {"status": "ordered", "order_id": order_id, "order_code": order["code"], "updated_at": now},
                                                                 "$push": {"history": {"status": "ordered", "at": now, "by": p.email}}})
    await audit("studio.print_job", principal=p, resource_type="order", resource_id=order_id, details={"design": d["id"], "total_cents": total})
    return PrintJobOut(order_id=order_id, code=order["code"], total_cents=total, paper=paper, copies_per_sheet=per_sheet, sheets=sheets)
