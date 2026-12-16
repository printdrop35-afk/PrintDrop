"""Studio PDF export (reportlab, vector): text stays text, shapes and QR codes stay vector, photos are embedded at their
uploaded resolution. Colours are RGB (no CMYK conversion is claimed). Units: design in mm, PDF in points."""

import io
import math
from pathlib import Path

from reportlab.graphics import renderPDF
from reportlab.graphics.barcode.qr import QrCodeWidget
from reportlab.graphics.shapes import Drawing
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A3, A4
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader, simpleSplit
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

FONT_DIR = Path(__file__).resolve().parent.parent / "assets" / "fonts"
_TTF = {"Poppins": "Poppins", "Montserrat": "Montserrat", "Playfair Display": "PlayfairDisplay", "Lora": "Lora"}
_registered: set[str] = set()


def font_name(family: str, bold: bool, italic: bool) -> str:
    if family in _TTF:
        name = f"{_TTF[family]}-{'Bold' if bold else 'Regular'}"
        if name not in _registered:
            pdfmetrics.registerFont(TTFont(name, str(FONT_DIR / f"{name}.ttf")))
            _registered.add(name)
        return name
    if family == "Times":
        return {(False, False): "Times-Roman", (True, False): "Times-Bold", (False, True): "Times-Italic", (True, True): "Times-BoldItalic"}[(bold, italic)]
    return {(False, False): "Helvetica", (True, False): "Helvetica-Bold", (False, True): "Helvetica-Oblique", (True, True): "Helvetica-BoldOblique"}[(bold, italic)]


def _color(v: str | None):
    try:
        return HexColor(v) if v else None
    except (ValueError, TypeError):
        return None


def _draw_element(c: canvas.Canvas, el: dict, images: dict[str, bytes]) -> None:
    w, h = float(el.get("w", 0)) * mm, float(el.get("h", 0)) * mm
    c.saveState()
    c.translate(float(el.get("x", 0)) * mm, -float(el.get("y", 0)) * mm)  # origin = trim top-left, y grows downward
    if el.get("rotation"):
        c.rotate(-float(el["rotation"]))
    op = float(el.get("opacity", 1) or 1)
    c.setFillAlpha(op)
    c.setStrokeAlpha(op)
    t = el.get("type")
    fill, stroke = _color(el.get("fill")), _color(el.get("stroke"))
    sw = float(el.get("strokeWidth", 0) or 0) * mm
    if fill:
        c.setFillColor(fill)
    if stroke and sw:
        c.setStrokeColor(stroke)
        c.setLineWidth(sw)
    do_fill, do_stroke = 1 if fill else 0, 1 if (stroke and sw) else 0
    if t == "rect":
        r = float(el.get("radius", 0) or 0) * mm
        (c.roundRect(0, -h, w, h, r, stroke=do_stroke, fill=do_fill) if r else c.rect(0, -h, w, h, stroke=do_stroke, fill=do_fill))
    elif t == "ellipse":
        c.ellipse(0, -h, w, 0, stroke=do_stroke, fill=do_fill)
    elif t == "line":
        if stroke:
            c.line(0, 0, w, -h)
    elif t in ("triangle", "star"):
        if t == "triangle":
            pts = [(w / 2, 0), (w, -h), (0, -h)]
        else:
            pts = []
            for i in range(10):
                a = -math.pi / 2 + i * math.pi / 5
                rr = 0.5 if i % 2 == 0 else 0.2
                pts.append((w / 2 + rr * w * math.cos(a), -h / 2 - rr * h * math.sin(a)))
        p = c.beginPath()
        p.moveTo(*pts[0])
        for pt in pts[1:]:
            p.lineTo(*pt)
        p.close()
        c.drawPath(p, stroke=do_stroke, fill=do_fill)
    elif t == "qr":
        widget = QrCodeWidget(el.get("value") or "https://printdrop.fr")
        widget.barFillColor = _color(el.get("color")) or HexColor("#000000")
        b = widget.getBounds()
        d = Drawing(w, h, transform=[w / (b[2] - b[0]), 0, 0, h / (b[3] - b[1]), 0, 0])
        d.add(widget)
        renderPDF.draw(d, c, 0, -h)
    elif t == "image":
        data = images.get(el.get("assetId") or "")
        if data:
            c.drawImage(ImageReader(io.BytesIO(data)), 0, -h, w, h, mask="auto",
                        preserveAspectRatio=el.get("fit", "contain") == "contain", anchor="c")
    elif t == "text":
        fname = font_name(el.get("fontFamily", "Helvetica"), bool(el.get("bold")), bool(el.get("italic")))
        size = float(el.get("fontSize", 10))
        c.setFillColor(_color(el.get("color")) or HexColor("#000000"))
        c.setFont(fname, size)
        lines: list[str] = []
        for para in str(el.get("text", "")).split("\n"):
            lines += simpleSplit(para, fname, size, w) or [""]
        lh = size * 1.2
        y = -size * 0.95  # first baseline (≈ ascent), like the editor
        for ln in lines:
            if el.get("align") == "center":
                c.drawCentredString(w / 2, y, ln)
            elif el.get("align") == "right":
                c.drawRightString(w, y, ln)
            else:
                c.drawString(0, y, ln)
            y -= lh
    c.restoreState()


def _draw_page(c: canvas.Canvas, page: dict, wmm: float, hmm: float, bleed: float, images: dict[str, bytes], ox: float, oy: float) -> None:
    """Draw one design page with its trim box's bottom-left at (ox, oy) points; background extends into the bleed."""
    c.saveState()
    p = c.beginPath()
    p.rect(ox - bleed * mm, oy - bleed * mm, (wmm + 2 * bleed) * mm, (hmm + 2 * bleed) * mm)
    c.clipPath(p, stroke=0, fill=0)
    bg = _color(page.get("background"))
    if bg:
        c.setFillColor(bg)
        c.rect(ox - bleed * mm, oy - bleed * mm, (wmm + 2 * bleed) * mm, (hmm + 2 * bleed) * mm, stroke=0, fill=1)
    c.translate(ox, oy + hmm * mm)
    for el in page.get("elements", []):
        _draw_element(c, el, images)
    c.restoreState()


def _crop_marks(c: canvas.Canvas, x: float, y: float, w: float, h: float, bleed: float) -> None:
    off, ln = (bleed + 1) * mm, 4 * mm
    c.setStrokeColor(HexColor("#000000"))
    c.setLineWidth(0.25)
    for cx, cy, dx, dy in ((x, y, -1, -1), (x + w, y, 1, -1), (x, y + h, -1, 1), (x + w, y + h, 1, 1)):
        c.line(cx + dx * off, cy, cx + dx * (off + ln), cy)
        c.line(cx, cy + dy * off, cx, cy + dy * (off + ln))


def render_product_pdf(design: dict, images: dict[str, bytes], crop_marks: bool = True) -> bytes:
    """One PDF page per design page, at product size + bleed (+ room for crop marks)."""
    s = design["specs"]
    wmm, hmm, bleed = float(s["width_mm"]), float(s["height_mm"]), float(s.get("bleed_mm", 0))
    margin = (bleed + 6) if crop_marks and bleed else bleed
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=((wmm + 2 * margin) * mm, (hmm + 2 * margin) * mm))
    c.setTitle(design.get("name", "Création PrintDrop"))
    for page in design["pages"]:
        _draw_page(c, page, wmm, hmm, bleed, images, margin * mm, margin * mm)
        if crop_marks and bleed:
            _crop_marks(c, margin * mm, margin * mm, wmm * mm, hmm * mm, bleed)
        c.showPage()
    c.save()
    return buf.getvalue()


def sheet_layout(wmm: float, hmm: float, bleed: float) -> tuple[str, tuple[float, float], int, int]:
    """Choose A4 then A3 (portrait or landscape) holding the most copies; (paper, size_pt, cols, rows)."""
    cell_w, cell_h = (wmm + 2 * bleed + 4) * mm, (hmm + 2 * bleed + 4) * mm
    for paper, size in (("A4", A4), ("A3", A3)):
        opts = []
        for sz in (size, (size[1], size[0])):
            cols, rows = int((sz[0] - 20 * mm) // cell_w), int((sz[1] - 20 * mm) // cell_h)
            opts.append((cols * rows, sz, cols, rows))
        n, sz, cols, rows = max(opts, key=lambda o: o[0])
        if n:
            return paper, sz, cols, rows
    return "A3", (cell_w + 20 * mm, cell_h + 20 * mm), 1, 1  # larger than A3: one per page (large-format printer)


def render_sheet_pdf(design: dict, images: dict[str, bytes]) -> tuple[bytes, str, int]:
    """Imposed print sheet (A4/A3) with as many copies as fit and crop marks. Returns (pdf, paper, copies_per_sheet).
    For recto-verso, the verso sheet is mirrored so copies line up when printed duplex (long-edge)."""
    s = design["specs"]
    wmm, hmm, bleed = float(s["width_mm"]), float(s["height_mm"]), float(s.get("bleed_mm", 0))
    paper, size, cols, rows = sheet_layout(wmm, hmm, bleed)
    cw, ch = (wmm + 2 * bleed + 4) * mm, (hmm + 2 * bleed + 4) * mm
    x0, y0 = (size[0] - cols * cw) / 2, (size[1] - rows * ch) / 2
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=size)
    c.setTitle(design.get("name", "Création PrintDrop"))
    for pi, page in enumerate(design["pages"]):
        mirrored = len(design["pages"]) == 2 and pi == 1
        for r in range(rows):
            for col in range(cols):
                cc = cols - 1 - col if mirrored else col
                ox, oy = x0 + cc * cw + (bleed + 2) * mm, y0 + r * ch + (bleed + 2) * mm
                _draw_page(c, page, wmm, hmm, bleed, images, ox, oy)
                if bleed:
                    _crop_marks(c, ox, oy, wmm * mm, hmm * mm, bleed)
        c.showPage()
    c.save()
    return buf.getvalue(), paper, cols * rows
