"""Studio de création graphique: product catalogue (10 categories), and the template-based layout generator used both
as the template library and as the fallback when the AI service is unavailable. All sizes are millimetres."""

import uuid

FONTS = ["Poppins", "Montserrat", "Playfair Display", "Lora", "Helvetica", "Times"]
STYLES = ["Moderne", "Minimaliste", "Élégant", "Corporate", "Restaurant", "Commerce", "Créatif", "Événement"]


def _f(code: str, label: str, w: float, h: float) -> dict:
    return {"code": code, "label": label, "width_mm": w, "height_mm": h}


def _opt(key: str, label: str, choices: list[str]) -> dict:
    return {"key": key, "label": label, "choices": choices}


PAPERS = ["Standard 90 g", "Couché mat 135 g", "Couché brillant 170 g", "Carte 300 g", "Carte 350 g", "Recyclé 120 g"]
SIDES = ["Recto", "Recto-verso"]

CATEGORIES: list[dict] = [
    {"code": "business_cards", "name": "Cartes de visite", "emoji": "💳", "color": "#2563EB", "bleed_mm": 2, "safe_mm": 3,
     "formats": [_f("eu", "Standard 85 × 55 mm", 85, 55), _f("us", "US 89 × 51 mm", 89, 51), _f("square", "Carrée 55 × 55 mm", 55, 55)],
     "options": [_opt("sides", "Impression", SIDES), _opt("paper", "Papier", ["Carte 300 g", "Carte 350 g", "Couché mat 135 g"]),
                 _opt("finish", "Finition", ["Aucune", "Pelliculage mat", "Pelliculage brillant", "Coins arrondis"])],
     "default_qty": 100},
    {"code": "flyers", "name": "Flyers", "emoji": "📄", "color": "#0891B2", "bleed_mm": 2, "safe_mm": 4,
     "formats": [_f("a6", "A6 105 × 148 mm", 105, 148), _f("a5", "A5 148 × 210 mm", 148, 210), _f("a4", "A4 210 × 297 mm", 210, 297), _f("dl", "DL 99 × 210 mm", 99, 210)],
     "options": [_opt("sides", "Impression", SIDES), _opt("paper", "Papier", PAPERS), _opt("finish", "Finition", ["Aucune", "Pelliculage mat", "Pelliculage brillant"])],
     "default_qty": 250},
    {"code": "leaflets", "name": "Dépliants", "emoji": "📑", "color": "#7C3AED", "bleed_mm": 2, "safe_mm": 4,
     "formats": [_f("a4_3", "A4 ouvert, 3 volets", 297, 210), _f("a4_2", "A4 ouvert, 2 volets", 297, 210), _f("a3_2", "A3 ouvert, 2 volets", 420, 297)],
     "options": [_opt("panels", "Volets", ["2 volets", "3 volets", "4 volets"]), _opt("fold", "Pliage", ["Pli simple", "Pli roulé", "Pli accordéon", "Pli fenêtre"]),
                 _opt("paper", "Papier", PAPERS)],
     "default_qty": 100, "pages": 2},
    {"code": "brochures", "name": "Brochures", "emoji": "📚", "color": "#DB2777", "bleed_mm": 3, "safe_mm": 5,
     "formats": [_f("a5", "A5 148 × 210 mm", 148, 210), _f("a4", "A4 210 × 297 mm", 210, 297)],
     "options": [_opt("pages_count", "Nombre de pages", ["4", "8", "12", "16", "20", "24"]), _opt("cover", "Couverture", ["Même papier", "Couverture 300 g"]),
                 _opt("paper", "Papier intérieur", PAPERS), _opt("binding", "Reliure", ["Piqûre (agrafes)", "Spirale", "Dos carré collé"])],
     "default_qty": 50, "pages": 4},
    {"code": "posters", "name": "Affiches", "emoji": "🖼️", "color": "#EA580C", "bleed_mm": 3, "safe_mm": 8,
     "formats": [_f("a3", "A3 297 × 420 mm", 297, 420), _f("a2", "A2 420 × 594 mm", 420, 594), _f("a1", "A1 594 × 841 mm", 594, 841), _f("a0", "A0 841 × 1189 mm", 841, 1189)],
     "options": [_opt("paper", "Papier", ["Couché mat 135 g", "Couché brillant 170 g", "Papier photo 200 g", "Bâche / dos bleu"])],
     "default_qty": 5},
    {"code": "menus", "name": "Menus", "emoji": "🍽️", "color": "#B45309", "bleed_mm": 2, "safe_mm": 5,
     "formats": [_f("a4", "A4 210 × 297 mm", 210, 297), _f("a5", "A5 148 × 210 mm", 148, 210), _f("long", "Format long 99 × 297 mm", 99, 297)],
     "options": [_opt("sides", "Impression", SIDES), _opt("paper", "Papier", PAPERS), _opt("lamination", "Plastification", ["Non", "Oui, mate", "Oui, brillante"])],
     "default_qty": 20},
    {"code": "stationery", "name": "Papeterie", "emoji": "📝", "color": "#0F766E", "bleed_mm": 0, "safe_mm": 10,
     "formats": [_f("letterhead", "Papier à en-tête A4", 210, 297), _f("env_dl", "Enveloppe DL 220 × 110 mm", 220, 110), _f("env_c5", "Enveloppe C5 229 × 162 mm", 229, 162),
                 _f("compliment", "Carte de correspondance 210 × 99 mm", 210, 99)],
     "options": [_opt("paper", "Papier", ["Standard 90 g", "Vergé 100 g", "Recyclé 120 g"])],
     "default_qty": 250},
    {"code": "stickers", "name": "Stickers", "emoji": "✨", "color": "#CA8A04", "bleed_mm": 2, "safe_mm": 2,
     "formats": [_f("r50", "Rond 50 mm", 50, 50), _f("sq50", "Carré 50 × 50 mm", 50, 50), _f("rect", "Rectangle 80 × 50 mm", 80, 50), _f("r100", "Rond 100 mm", 100, 100)],
     "options": [_opt("shape", "Forme", ["Rond", "Carré", "Rectangle", "Ovale", "Forme libre"]), _opt("delivery", "Présentation", ["Planche", "À l'unité"]),
                 _opt("finish", "Finition", ["Vinyle brillant", "Vinyle mat", "Papier adhésif"])],
     "default_qty": 100},
    {"code": "tickets", "name": "Billetterie", "emoji": "🎟️", "color": "#DC2626", "bleed_mm": 2, "safe_mm": 3,
     "formats": [_f("std", "Billet 150 × 55 mm", 150, 55), _f("small", "Ticket 100 × 50 mm", 100, 50), _f("dl", "Billet DL 210 × 74 mm", 210, 74)],
     "options": [_opt("numbering", "Numérotation", ["Non", "Oui, séquentielle"]), _opt("perforation", "Talon détachable", ["Non", "Oui, avec perforation"]),
                 _opt("paper", "Papier", ["Carte 300 g", "Couché brillant 170 g"])],
     "default_qty": 200},
    {"code": "stamps", "name": "Tampons", "emoji": "🖋️", "color": "#4F46E5", "bleed_mm": 0, "safe_mm": 1,
     "formats": [_f("s38", "38 × 14 mm", 38, 14), _f("s47", "47 × 18 mm", 47, 18), _f("s58", "58 × 22 mm", 58, 22), _f("r40", "Rond Ø 40 mm", 40, 40)],
     "options": [_opt("layout", "Disposition", ["Texte centré", "Logo à gauche", "Rond"]), _opt("ink", "Encre", ["Noir", "Bleu", "Rouge"])],
     "default_qty": 1, "mono": True},
]
CATEGORY_BY_CODE = {c["code"]: c for c in CATEGORIES}

PALETTES = {
    "Moderne": ("#0B63F6", "#0F172A", "#FFFFFF", "#38BDF8"), "Minimaliste": ("#111827", "#111827", "#FFFFFF", "#9CA3AF"),
    "Élégant": ("#B08D57", "#1F2937", "#FBF8F2", "#E7D8BE"), "Corporate": ("#1E3A8A", "#0F172A", "#FFFFFF", "#93C5FD"),
    "Restaurant": ("#B91C1C", "#3F2A1D", "#FFF7ED", "#F59E0B"), "Commerce": ("#16A34A", "#14532D", "#FFFFFF", "#FACC15"),
    "Créatif": ("#DB2777", "#1E1B4B", "#FDF2F8", "#22D3EE"), "Événement": ("#F97316", "#FFFFFF", "#111827", "#FDE047"),
}
STYLE_FONTS = {"Moderne": ("Poppins", "Poppins"), "Minimaliste": ("Montserrat", "Montserrat"), "Élégant": ("Playfair Display", "Lora"),
               "Corporate": ("Montserrat", "Lora"), "Restaurant": ("Playfair Display", "Lora"), "Commerce": ("Poppins", "Montserrat"),
               "Créatif": ("Poppins", "Lora"), "Événement": ("Montserrat", "Poppins")}


def eid() -> str:
    return uuid.uuid4().hex[:10]


def text_el(x, y, w, h, text, size, color, font, bold=False, align="left", role="") -> dict:
    return {"id": eid(), "type": "text", "x": x, "y": y, "w": w, "h": h, "rotation": 0, "text": text, "fontFamily": font,
            "fontSize": size, "bold": bold, "italic": False, "align": align, "color": color, "role": role}


def shape_el(kind, x, y, w, h, fill, stroke="", stroke_w=0.0, radius=0.0, opacity=1.0) -> dict:
    return {"id": eid(), "type": kind, "x": x, "y": y, "w": w, "h": h, "rotation": 0, "fill": fill, "stroke": stroke,
            "strokeWidth": stroke_w, "radius": radius, "opacity": opacity}


def _pages_count(cat: dict, specs: dict) -> int:
    if cat["code"] == "brochures":
        try:
            return max(4, int(specs.get("options", {}).get("pages_count", "4")))
        except ValueError:
            return 4
    if cat.get("pages"):
        return cat["pages"]
    return 2 if specs.get("options", {}).get("sides") == "Recto-verso" else 1


def build_template(cat: dict, specs: dict, style: str, brand: dict, texts: dict | None = None) -> list[dict]:
    """Editable layout (separate text/shape/logo elements) for any category/size in one of the 8 styles."""
    w, h = float(specs["width_mm"]), float(specs["height_mm"])
    primary, ink, bg, accent = PALETTES.get(style, PALETTES["Moderne"])
    if brand.get("colors"):
        primary = brand["colors"][0]
        accent = brand["colors"][1] if len(brand["colors"]) > 1 else accent
    head_font, body_font = STYLE_FONTS.get(style, ("Poppins", "Poppins"))
    if cat.get("mono"):  # stamps: single ink colour, no background
        ink_c = {"Bleu": "#1D4ED8", "Rouge": "#B91C1C"}.get(specs.get("options", {}).get("ink", "Noir"), "#000000")
        primary = accent = ink = ink_c
        bg = "#FFFFFF"
    t = texts or {}
    name = t.get("business_name") or brand.get("business_name") or "Nom de l'entreprise"
    title = t.get("title") or {"business_cards": "Prénom Nom", "flyers": "Votre titre accrocheur", "posters": "VOTRE ÉVÉNEMENT",
                               "menus": "Notre carte", "tickets": "Entrée · Soirée", "stamps": name}.get(cat["code"], "Titre")
    desc = t.get("description") or {"business_cards": "Fonction / métier", "menus": "Entrées · Plats · Desserts",
                                    "tickets": "Date · Heure · Lieu"}.get(cat["code"], "Décrivez votre offre en une ou deux phrases.")
    contact_bits = [t.get("phone") or brand.get("phone"), t.get("email"), t.get("website") or brand.get("website")]
    address = t.get("address") or brand.get("address") or ""
    contact = " · ".join(b for b in contact_bits if b) or "Téléphone · e-mail · site web"
    m = max(min(w, h) * 0.08, 2.5)
    s = min(w, h)
    big, mid, small = max(s * 0.12, 3.5), max(s * 0.07, 2.4), max(s * 0.05, 2.0)  # mm, converted to pt below
    pt = lambda mm: round(mm * 2.835, 1)  # noqa: E731
    els: list[dict] = []
    if cat.get("mono"):
        if cat["code"] == "stamps" and specs.get("options", {}).get("layout") == "Rond":
            els.append(shape_el("ellipse", 1, 1, w - 2, h - 2, "", ink, 0.6))
        els += [text_el(m, h * 0.18, w - 2 * m, h * 0.36, name, pt(big * 0.9), ink, head_font, True, "center", "business_name"),
                text_el(m, h * 0.55, w - 2 * m, h * 0.3, address or contact, pt(small), ink, body_font, False, "center", "contact")]
    elif style in ("Moderne", "Corporate", "Commerce"):
        els += [shape_el("rect", -5, -5, w + 10, h * 0.38 + 5, primary),
                shape_el("rect", m, h * 0.38 - 1.2, w * 0.25, 2.4, accent),
                text_el(m, h * 0.08, w - 2 * m, h * 0.2, name, pt(mid), "#FFFFFF", head_font, True, "left", "business_name"),
                text_el(m, h * 0.46, w - 2 * m, h * 0.2, title, pt(big), ink, head_font, True, "left", "title"),
                text_el(m, h * 0.66, w - 2 * m, h * 0.14, desc, pt(small), ink, body_font, False, "left", "description"),
                text_el(m, h * 0.84, w - 2 * m, h * 0.1, contact if not address else f"{address} · {contact}", pt(small * 0.85), primary, body_font, False, "left", "contact")]
    elif style in ("Minimaliste",):
        els += [text_el(m, h * 0.3, w - 2 * m, h * 0.2, title, pt(big), ink, head_font, True, "center", "title"),
                shape_el("line", w / 2 - w * 0.08, h * 0.53, w * 0.16, 0, "", ink, 0.4),
                text_el(m, h * 0.58, w - 2 * m, h * 0.14, desc, pt(small), "#4B5563", body_font, False, "center", "description"),
                text_el(m, h * 0.84, w - 2 * m, h * 0.1, contact, pt(small * 0.85), "#6B7280", body_font, False, "center", "contact"),
                text_el(m, h * 0.08, w - 2 * m, h * 0.1, name.upper(), pt(small), ink, head_font, True, "center", "business_name")]
    elif style in ("Élégant", "Restaurant"):
        els += [shape_el("rect", m * 0.6, m * 0.6, w - 1.2 * m, h - 1.2 * m, "", primary, 0.5),
                text_el(m * 1.4, h * 0.12, w - 2.8 * m, h * 0.14, name, pt(small * 1.1), primary, body_font, False, "center", "business_name"),
                text_el(m * 1.4, h * 0.3, w - 2.8 * m, h * 0.22, title, pt(big), ink, head_font, True, "center", "title"),
                shape_el("rect", w / 2 - w * 0.06, h * 0.55, w * 0.12, 0.8, accent),
                text_el(m * 1.4, h * 0.6, w - 2.8 * m, h * 0.16, desc, pt(small), ink, body_font, False, "center", "description"),
                text_el(m * 1.4, h * 0.8, w - 2.8 * m, h * 0.1, contact, pt(small * 0.85), primary, body_font, False, "center", "contact")]
    else:  # Créatif, Événement
        els += [shape_el("ellipse", w * 0.55, -h * 0.25, w * 0.75, w * 0.75, accent, opacity=0.85),
                shape_el("ellipse", -w * 0.2, h * 0.7, w * 0.5, w * 0.5, primary, opacity=0.9),
                text_el(m, h * 0.1, w * 0.7, h * 0.1, name, pt(small * 1.1), primary if style == "Créatif" else accent, head_font, True, "left", "business_name"),
                text_el(m, h * 0.28, w - 2 * m, h * 0.26, title, pt(big * 1.1), ink, head_font, True, "left", "title"),
                text_el(m, h * 0.56, w * 0.75, h * 0.16, desc, pt(small), ink, body_font, False, "left", "description"),
                text_el(w * 0.35, h * 0.86, w * 0.6, h * 0.1, contact, pt(small * 0.85), ink, body_font, True, "right", "contact")]
    if brand.get("logo_asset_id") and not cat.get("mono"):
        ls = min(w, h) * 0.18
        els.append({"id": eid(), "type": "image", "x": w - m - ls, "y": m * 0.6, "w": ls, "h": ls, "rotation": 0,
                    "assetId": brand["logo_asset_id"], "role": "logo", "fit": "contain"})
    pages = [{"name": "Recto" if _pages_count(cat, specs) <= 2 else "Page 1", "background": bg, "elements": els}]
    for i in range(1, _pages_count(cat, specs)):
        label = "Verso" if _pages_count(cat, specs) == 2 else f"Page {i + 1}"
        pages.append({"name": label, "background": bg, "elements": [
            text_el(m, h * 0.4, w - 2 * m, h * 0.2, name, pt(mid), primary, head_font, True, "center", "business_name"),
            text_el(m, h * 0.62, w - 2 * m, h * 0.12, contact, pt(small * 0.9), ink, body_font, False, "center", "contact")]})
    return pages
