"""Shop QR-code poster: a real A4 PDF generated server-side (reportlab), with a vector QR code of the shop's own portal URL.
Replaces the browser print of a hidden DOM node, which produced a blank page."""

import io
import math
import os
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response
from reportlab.graphics import renderPDF
from reportlab.graphics.barcode.qr import QrCodeWidget
from reportlab.graphics.shapes import Drawing
from reportlab.lib.colors import HexColor, white
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

from lib.authz import Principal, require_tenant
from lib.db import db
from lib.storage import read_file
from lib.studio_pdf import font_name

router = APIRouter(tags=["shops"])
LOGO = Path(__file__).resolve().parent.parent / "assets" / "brand" / "printdrop-logo-light.png"
NAVY, AZURE, CYAN, SOFT = HexColor("#09265C"), HexColor("#0868EF"), HexColor("#08BBD0"), HexColor("#EEF4FF")


def portal_url(request: Request, slug: str) -> str:
    """The shop's real portal address, built from the host the dashboard is served from (printdrop.fr in production)."""
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or ""
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    base = f"{proto}://{host}" if host else os.environ.get("APP_URL", "").rstrip("/")
    return f"{base}/s/{slug}"


def _qr(c: canvas.Canvas, value: str, x: float, y: float, size: float) -> None:
    w = QrCodeWidget(value, barLevel="M", barBorder=0)
    x0, y0, x1, y1 = w.getBounds()
    d = Drawing(size, size, transform=[size / (x1 - x0), 0, 0, size / (y1 - y0), 0, 0])
    w.barFillColor = HexColor("#0B132B")  # maximum contrast for phone cameras
    d.add(w)
    renderPDF.draw(d, c, x, y)


def _icon(c: canvas.Canvas, kind: int, cx: float, cy: float) -> None:
    """Small vector illustrations: phone, document, counter bag."""
    c.setStrokeColor(AZURE); c.setFillColor(white); c.setLineWidth(2)
    if kind == 0:
        c.roundRect(cx - 9 * mm / 2, cy - 15 * mm / 2, 9 * mm, 15 * mm, 2 * mm, stroke=1, fill=1)
        c.setFillColor(AZURE); c.rect(cx - 2.5 * mm, cy - 2.5 * mm, 5 * mm, 5 * mm, stroke=0, fill=1)
    elif kind == 1:
        p = c.beginPath(); p.moveTo(cx - 5 * mm, cy - 7 * mm); p.lineTo(cx + 5 * mm, cy - 7 * mm); p.lineTo(cx + 5 * mm, cy + 4 * mm)
        p.lineTo(cx + 2 * mm, cy + 7 * mm); p.lineTo(cx - 5 * mm, cy + 7 * mm); p.close(); c.drawPath(p, stroke=1, fill=1)
        for i in range(3):
            c.line(cx - 3 * mm, cy + (2 - i * 3) * mm, cx + 3 * mm, cy + (2 - i * 3) * mm)
    else:
        c.roundRect(cx - 7 * mm, cy - 6 * mm, 14 * mm, 10 * mm, 1.5 * mm, stroke=1, fill=1)
        c.arc(cx - 3 * mm, cy + 1 * mm, cx + 3 * mm, cy + 8 * mm, 0, 180)
        c.setFillColor(CYAN); c.circle(cx, cy - 1 * mm, 1.6 * mm, stroke=0, fill=1)


def render_poster(shop_name: str, url: str, shop_logo: bytes | None) -> bytes:
    bold, reg = font_name("Poppins", True, False), font_name("Poppins", False, False)
    W, H = A4
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    c.setTitle(f"Affiche QR code — {shop_name}"); c.setAuthor("PrintDrop")
    # top band
    c.setFillColor(SOFT); c.rect(0, H - 92 * mm, W, 92 * mm, stroke=0, fill=1)
    c.setFillColor(AZURE); c.circle(W - 10 * mm, H - 6 * mm, 40 * mm, stroke=0, fill=1)
    c.setFillColor(CYAN); c.circle(W - 46 * mm, H - 2 * mm, 12 * mm, stroke=0, fill=1)
    logo = ImageReader(str(LOGO)); lw, lh = logo.getSize()
    c.drawImage(logo, 18 * mm, H - 30 * mm, width=62 * mm, height=62 * mm * lh / lw, mask="auto")
    if shop_logo:
        try:
            sl = ImageReader(io.BytesIO(shop_logo)); sw, sh = sl.getSize(); box = 26 * mm
            sc = min(box / sw, box / sh)
            c.drawImage(sl, 18 * mm, H - 60 * mm, width=sw * sc, height=sh * sc, mask="auto")
        except Exception:
            pass
    c.setFillColor(AZURE); c.setFont(bold, 13); c.drawString(18 * mm, H - 44 * mm if not shop_logo else H - 68 * mm, "IMPRESSION SANS CONTACT")
    c.setFillColor(NAVY)
    size = 30 if len(shop_name) <= 24 else 22
    c.setFont(bold, size); c.drawString(18 * mm, H - (58 if not shop_logo else 80) * mm, shop_name[:40])
    c.setFont(reg, 14); c.setFillColor(HexColor("#334155"))
    c.drawString(18 * mm, H - (68 if not shop_logo else 88) * mm, "Envoyez vos documents directement depuis votre smartphone.")
    # QR code, centred, with a generous white quiet zone
    q = 92 * mm
    qx, qy = (W - q) / 2, 92 * mm
    c.setFillColor(white); c.setStrokeColor(HexColor("#CBD5E1")); c.setLineWidth(1)
    c.roundRect(qx - 9 * mm, qy - 9 * mm, q + 18 * mm, q + 18 * mm, 6 * mm, stroke=1, fill=1)
    _qr(c, url, qx, qy, q)
    c.setFillColor(NAVY); c.setFont(bold, 15); c.drawCentredString(W / 2, qy - 17 * mm, "Scannez-moi avec l'appareil photo")
    c.setFont(reg, 10.5); c.setFillColor(AZURE); c.drawCentredString(W / 2, qy - 23 * mm, url)
    # three steps
    steps = [("1. SCANNEZ", "Scannez le QR code", "avec votre téléphone."), ("2. DÉPOSEZ VOS FICHIERS", "Sélectionnez et envoyez", "vos documents."),
             ("3. RÉCUPÉREZ AU COMPTOIR", "Votre boutique prépare", "votre impression.")]
    cw, gap, y0 = 56 * mm, 5 * mm, 16 * mm
    x0 = (W - (3 * cw + 2 * gap)) / 2
    for i, (t, l1, l2) in enumerate(steps):
        x = x0 + i * (cw + gap)
        c.setFillColor(SOFT); c.setStrokeColor(HexColor("#D6E2F5")); c.roundRect(x, y0, cw, 40 * mm, 4 * mm, stroke=1, fill=1)
        _icon(c, i, x + cw / 2, y0 + 29 * mm)
        c.setFillColor(NAVY); c.setFont(bold, 9.5); c.drawCentredString(x + cw / 2, y0 + 16 * mm, t)
        c.setFont(reg, 9); c.setFillColor(HexColor("#475569"))
        c.drawCentredString(x + cw / 2, y0 + 10.5 * mm, l1); c.drawCentredString(x + cw / 2, y0 + 6 * mm, l2)
    c.setFont(reg, 8); c.setFillColor(HexColor("#94A3B8")); c.drawCentredString(W / 2, 8 * mm, "Propulsé par PrintDrop · printdrop.fr")
    c.showPage(); c.save()
    return buf.getvalue()


@router.get("/shops/{shop_id}/qr-poster.pdf")
async def qr_poster(shop_id: str, request: Request, p: Principal = Depends(require_tenant("shop:read"))):
    shop = await db.shops.find_one({"id": shop_id, "org_id": p.org_id}, {"_id": 0})
    if not shop:
        raise HTTPException(status_code=404, detail="Boutique introuvable")
    logo = None
    asset_id = (shop.get("studio_branding") or {}).get("logo_asset_id")
    if asset_id:
        a = await db.studio_assets.find_one({"id": asset_id, "org_id": p.org_id}, {"_id": 0, "storage_key": 1})
        if a:
            try:
                logo = await read_file(a["storage_key"])
            except Exception:
                logo = None
    pdf = render_poster(shop["name"], portal_url(request, shop["slug"]), logo)
    return Response(pdf, media_type="application/pdf", headers={
        "Content-Disposition": f'inline; filename="affiche-qr-{shop["slug"]}.pdf"', "Cache-Control": "no-store"})
