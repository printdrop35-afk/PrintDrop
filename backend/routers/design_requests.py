"""Customer design requests: a customer asks the shop (from the QR page) for a business card or flyer; the shop designs it
in the Studio, sends a price + proof; the customer approves on a private link; the shop then creates the order with the
existing Studio print job. Public routes are protected by an unguessable per-request token (only its hash is stored)."""

import hashlib
import json
import secrets
import time
import uuid
from collections import defaultdict, deque

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, Response, UploadFile
from pydantic import ValidationError

from lib.authz import Principal, audit, now_utc, require_tenant
from lib.billing import org_can_take_orders
from lib.db import db
from lib.notify import send_email
from lib.storage import read_file
from lib.studio_catalog import CATEGORY_BY_CODE, build_template
from models.design_requests import (DesignDecisionIn, DesignRequestCreatedOut, DesignRequestIn, DesignRequestOut,
                                    DesignRequestPublicOut, SendProofIn, StartRequestOut)
from routers.public import get_public_shop, phone_digits
from routers.studio import shop_of, store_asset_raw

router = APIRouter(tags=["design-requests"])
_RATE: dict[str, deque] = defaultdict(deque)
MAX_FILES, MAX_FILE = 3, 10 * 1024 * 1024


def _rate_limit(ip: str, limit: int = 10, window: int = 3600) -> None:
    q, now = _RATE[ip], time.time()
    while q and now - q[0] > window:
        q.popleft()
    if len(q) >= limit:
        raise HTTPException(status_code=429, detail="Trop de demandes depuis cet appareil, réessayez plus tard")
    q.append(now)


def _hash(t: str) -> str:
    return hashlib.sha256(t.encode()).hexdigest()


def _format(product: str, code: str) -> dict:
    cat = CATEGORY_BY_CODE[product]
    f = next((f for f in cat["formats"] if f["code"] == code), None)
    if not f:
        raise HTTPException(status_code=422, detail="Format inconnu pour ce produit")
    return f


async def _by_token(request_id: str, t: str) -> dict:
    r = await db.design_requests.find_one({"id": request_id}, {"_id": 0})
    if not r or not t or not any(secrets.compare_digest(h, _hash(t)) for h in [r["token_hash"], *r.get("extra_token_hashes", [])]):
        raise HTTPException(status_code=404, detail="Demande introuvable")
    return r


def _event(status: str, by: str, comment: str = "") -> dict:
    return {"status": status, "at": now_utc(), "by": by, "comment": comment}


def _public(r: dict) -> DesignRequestPublicOut:
    show = r["status"] in ("proof_sent", "changes_requested", "approved", "ordered")
    return DesignRequestPublicOut(
        id=r["id"], code=r["code"], shop_name=r["shop_name"], shop_slug=r["shop_slug"], product_name=CATEGORY_BY_CODE[r["product"]]["name"],
        format_label=_format(r["product"], r["format_code"])["label"], sides=r["sides"], quantity=r["quantity"], status=r["status"],
        price_cents=r.get("price_cents") if show else None, proof_pages=r.get("proof_pages") or [] if show else [],
        proof_specs=r.get("proof_specs") if show else None, customer_comment=r.get("customer_comment", ""),
        order_code=r.get("order_code"), created_at=r["created_at"], history=r.get("history", []))


def _out(r: dict) -> DesignRequestOut:
    return DesignRequestOut(**{k: r.get(k) for k in DesignRequestOut.model_fields if k not in ("product_name", "format_label")},
                            product_name=CATEGORY_BY_CODE[r["product"]]["name"], format_label=_format(r["product"], r["format_code"])["label"])


# ---------- public (customer) ----------
@router.post("/public/shops/{slug}/design-requests", response_model=DesignRequestCreatedOut)
async def create_request(slug: str, request: Request, data: str = Form(..., max_length=20000), files: list[UploadFile] = File(default=[])):
    try:
        body = DesignRequestIn.model_validate(json.loads(data))
    except (ValueError, ValidationError) as exc:
        raise HTTPException(status_code=422, detail="Formulaire incomplet : vérifiez le produit, la quantité, votre nom et votre téléphone") from exc
    if body.website:
        raise HTTPException(status_code=422, detail="Demande refusée")
    shop = await get_public_shop(slug)
    if not await org_can_take_orders(shop["org_id"]):
        raise HTTPException(status_code=409, detail="Cette boutique n'accepte pas de commandes pour le moment")
    if len(phone_digits(body.customer_phone)) < 6:
        raise HTTPException(status_code=422, detail="Numéro de téléphone invalide")
    _format(body.product, body.format_code)
    if len(files) > MAX_FILES:
        raise HTTPException(status_code=422, detail=f"{MAX_FILES} images maximum (logo, photo)")
    _rate_limit(request.client.host if request.client else "?")
    asset_ids = []
    for f in files:
        raw = await f.read(MAX_FILE + 1)
        if len(raw) > MAX_FILE:
            raise HTTPException(status_code=413, detail="Image trop lourde (10 Mo max.)")
        asset_ids.append((await store_asset_raw(shop["org_id"], shop["id"], raw, "customer", "client")).id)
    token, now = secrets.token_urlsafe(24), now_utc()
    r = {"id": str(uuid.uuid4()), "code": f"C{secrets.randbelow(900000) + 100000}", "token_hash": _hash(token), "org_id": shop["org_id"],
         "shop_id": shop["id"], "shop_name": shop["name"], "shop_slug": shop["slug"], "product": body.product, "format_code": body.format_code,
         "sides": body.sides, "quantity": body.quantity, "texts": {k[:40]: v[:300] for k, v in body.texts.items()}, "instructions": body.instructions,
         "asset_ids": asset_ids, "customer_name": body.customer_name.strip(), "customer_phone": body.customer_phone.strip(),
         "phone_digits": phone_digits(body.customer_phone), "customer_email": body.customer_email, "public_origin": request.headers.get("origin", ""),
         "status": "new", "design_id": None, "price_cents": None, "proof_pages": [], "proof_specs": None, "customer_comment": "",
         "order_id": None, "order_code": None, "created_at": now, "updated_at": now, "history": [_event("new", "Client")]}
    await db.design_requests.insert_one(dict(r))
    await audit("design_request.created", org_id=shop["org_id"], actor="client", resource_type="design_request", resource_id=r["id"],
                details={"product": body.product, "quantity": body.quantity})
    return DesignRequestCreatedOut(id=r["id"], code=r["code"], tracking_url=f"/creation/{r['id']}?t={token}")


@router.get("/public/design-requests/{request_id}", response_model=DesignRequestPublicOut)
async def public_request(request_id: str, t: str = Query(..., max_length=100)):
    return _public(await _by_token(request_id, t))


@router.post("/public/design-requests/{request_id}/decision", response_model=DesignRequestPublicOut)
async def public_decision(request_id: str, body: DesignDecisionIn, t: str = Query(..., max_length=100)):
    r = await _by_token(request_id, t)
    if r["status"] != "proof_sent":
        raise HTTPException(status_code=409, detail="Aucun bon à tirer en attente de validation")
    if not body.approve and len(body.comment.strip()) < 3:
        raise HTTPException(status_code=422, detail="Décrivez les modifications souhaitées")
    status, now = ("approved" if body.approve else "changes_requested"), now_utc()
    upd: dict = {"status": status, "customer_comment": body.comment.strip(), "updated_at": now}
    if body.approve and r.get("design_id"):  # the customer approved exactly the proof snapshot → it becomes the design
        await db.studio_designs.update_one({"id": r["design_id"], "org_id": r["org_id"]},
                                           {"$set": {"pages": r["proof_pages"], "specs": r["proof_specs"], "status": "approved", "approved_at": now}})
    await db.design_requests.update_one({"id": r["id"], "status": "proof_sent"}, {"$set": upd, "$push": {"history": _event(status, "Client", body.comment.strip())}})
    return _public(await db.design_requests.find_one({"id": r["id"]}, {"_id": 0}))


@router.get("/public/design-requests/{request_id}/assets/{asset_id}")
async def public_asset(request_id: str, asset_id: str, t: str = Query(..., max_length=100)):
    r = await _by_token(request_id, t)
    used = {e.get("assetId") for p in r.get("proof_pages") or [] for e in p.get("elements", [])} | set(r.get("asset_ids", []))
    a = await db.studio_assets.find_one({"id": asset_id, "org_id": r["org_id"]}, {"_id": 0}) if asset_id in used else None
    if not a:
        raise HTTPException(status_code=404, detail="Image introuvable")
    return Response(await read_file(a["storage_key"]), media_type=a["mime"], headers={"Cache-Control": "private, max-age=3600"})


# ---------- shop side ----------
async def _req_of(p: Principal, request_id: str) -> dict:
    r = await db.design_requests.find_one({"id": request_id, "org_id": p.org_id}, {"_id": 0})
    if not r:
        raise HTTPException(status_code=404, detail="Demande introuvable")
    return r


@router.get("/shops/{shop_id}/studio/requests", response_model=list[DesignRequestOut])
async def list_requests(shop_id: str, p: Principal = Depends(require_tenant("orders:read"))):
    await shop_of(p, shop_id)
    rows = await db.design_requests.find({"org_id": p.org_id, "shop_id": shop_id}, {"_id": 0}).sort("created_at", -1).to_list(300)
    return [_out(r) for r in rows]


@router.post("/studio/requests/{request_id}/start", response_model=StartRequestOut)
async def start_request(request_id: str, p: Principal = Depends(require_tenant("orders:update"))):
    """Creates (once) the Studio design pre-filled with the customer's texts and first image as logo."""
    r = await _req_of(p, request_id)
    if r.get("design_id"):
        return StartRequestOut(design_id=r["design_id"])
    if r["status"] in ("cancelled", "ordered"):
        raise HTTPException(status_code=409, detail="Demande clôturée")
    shop = await shop_of(p, r["shop_id"])
    cat, f = CATEGORY_BY_CODE[r["product"]], _format(r["product"], r["format_code"])
    specs = {"format_code": f["code"], "width_mm": f["width_mm"], "height_mm": f["height_mm"], "bleed_mm": cat["bleed_mm"], "safe_mm": cat["safe_mm"],
             "quantity": r["quantity"], "color": "color", "options": {"sides": r["sides"]}}
    brand = {"logo_asset_id": r["asset_ids"][0]} if r["asset_ids"] else {}
    pages = build_template(cat, specs, "Moderne", brand, r["texts"])
    if r["sides"] == "Recto":
        pages = pages[:1]
    now = now_utc()
    d = {"id": str(uuid.uuid4()), "org_id": p.org_id, "shop_id": shop["id"], "category": r["product"],
         "name": f"{cat['name']} · {r['customer_name']} ({r['code']})"[:120], "specs": specs, "pages": pages, "status": "draft",
         "created_at": now, "updated_at": now, "created_by": p.email, "approved_at": None, "order_id": None, "request_id": r["id"]}
    await db.studio_designs.insert_one(dict(d))
    await db.design_requests.update_one({"id": r["id"]}, {"$set": {"design_id": d["id"], "status": "in_progress", "updated_at": now},
                                                          "$push": {"history": _event("in_progress", p.email)}})
    return StartRequestOut(design_id=d["id"])


@router.post("/studio/requests/{request_id}/send-proof", response_model=DesignRequestOut)
async def send_proof(request_id: str, body: SendProofIn, p: Principal = Depends(require_tenant("orders:update"))):
    r = await _req_of(p, request_id)
    if r["status"] not in ("in_progress", "changes_requested", "proof_sent") or not r.get("design_id"):
        raise HTTPException(status_code=409, detail="Ouvrez d'abord la maquette dans le Studio")
    d = await db.studio_designs.find_one({"id": r["design_id"], "org_id": p.org_id}, {"_id": 0})
    if not d:
        raise HTTPException(status_code=404, detail="Maquette introuvable")
    now = now_utc()
    await db.design_requests.update_one({"id": r["id"]}, {"$set": {"status": "proof_sent", "price_cents": body.price_cents, "proof_pages": d["pages"],
                                                                   "proof_specs": d["specs"], "customer_comment": "", "updated_at": now},
                                                          "$push": {"history": _event("proof_sent", p.email)}})
    await audit("design_request.proof_sent", principal=p, resource_type="design_request", resource_id=r["id"], details={"price_cents": body.price_cents})
    if r.get("customer_email") and r.get("public_origin"):
        # tokens are stored hashed only: the e-mail carries a fresh extra token (the customer's original link keeps working)
        token = secrets.token_urlsafe(24)
        await db.design_requests.update_one({"id": r["id"]}, {"$push": {"extra_token_hashes": _hash(token)}})
        link = f"{r['public_origin'].rstrip('/')}/creation/{r['id']}?t={token}"
        try:
            await send_email(to=r["customer_email"], subject=f"Votre bon à tirer est prêt — {r['shop_name']}",
                             html=(f"<p>Bonjour {r['customer_name']},</p><p>{r['shop_name']} a préparé votre {CATEGORY_BY_CODE[r['product']]['name'].lower()} "
                                   f"(demande {r['code']}) au prix de {body.price_cents / 100:.2f} €.</p>"
                                   f"<p><a href=\"{link}\">Voir et valider le bon à tirer</a></p>"))
        except Exception:  # noqa: BLE001 — notification must never block the proof
            pass
    return _out(await _req_of(p, r["id"]))


@router.post("/studio/requests/{request_id}/cancel", response_model=DesignRequestOut)
async def cancel_request(request_id: str, p: Principal = Depends(require_tenant("orders:update"))):
    r = await _req_of(p, request_id)
    if r["status"] == "ordered":
        raise HTTPException(status_code=409, detail="Déjà commandée : annulez la commande dans « Commandes »")
    await db.design_requests.update_one({"id": r["id"]}, {"$set": {"status": "cancelled", "updated_at": now_utc()}, "$push": {"history": _event("cancelled", p.email)}})
    return _out(await _req_of(p, r["id"]))
