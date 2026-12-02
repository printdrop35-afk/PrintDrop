"""Studio de création graphique — request/response models. Mirrored by hand in frontend/src/lib/studio-types.ts."""

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator


class StudioFormat(BaseModel):
    code: str
    label: str
    width_mm: float
    height_mm: float


class StudioOption(BaseModel):
    key: str
    label: str
    choices: list[str]


class StudioCategory(BaseModel):
    code: str
    name: str
    emoji: str
    color: str
    bleed_mm: float
    safe_mm: float
    formats: list[StudioFormat]
    options: list[StudioOption]
    default_qty: int
    mono: bool = False
    enabled: bool = True


class StudioCatalogOut(BaseModel):
    categories: list[StudioCategory]
    styles: list[str]
    fonts: list[str]
    ai_limit_per_day: int


class DesignSpecs(BaseModel):
    format_code: str = Field(default="custom", max_length=30)
    width_mm: float = Field(ge=10, le=1500)
    height_mm: float = Field(ge=10, le=1500)
    bleed_mm: float = Field(default=2, ge=0, le=10)
    safe_mm: float = Field(default=3, ge=0, le=30)
    quantity: int = Field(default=1, ge=1, le=100000)
    color: Literal["color", "bw"] = "color"
    options: dict[str, str] = Field(default_factory=dict, max_length=20)


class DesignPage(BaseModel):
    name: str = Field(default="Recto", max_length=40)
    background: str = Field(default="#FFFFFF", max_length=20)
    elements: list[dict[str, Any]] = Field(default_factory=list, max_length=200)


class DesignIn(BaseModel):
    category: str = Field(min_length=1, max_length=30)
    name: str = Field(default="Sans titre", max_length=120)
    specs: DesignSpecs
    pages: list[DesignPage] = Field(min_length=1, max_length=48)


class DesignOut(DesignIn):
    id: str
    shop_id: str
    status: Literal["draft", "approved"]
    created_by: str
    created_at: datetime
    updated_at: datetime
    approved_at: datetime | None = None
    order_id: str | None = None


class DesignSummary(BaseModel):
    id: str
    name: str
    category: str
    status: Literal["draft", "approved"]
    updated_at: datetime
    order_id: str | None = None
    specs: DesignSpecs


class StudioBranding(BaseModel):
    business_name: str = Field(default="", max_length=120)
    address: str = Field(default="", max_length=250)
    phone: str = Field(default="", max_length=40)
    email: str = Field(default="", max_length=120)
    website: str = Field(default="", max_length=150)
    colors: list[str] = Field(default_factory=list, max_length=4)
    logo_asset_id: str | None = None

    @field_validator("colors")
    @classmethod
    def _hex(cls, v: list[str]) -> list[str]:
        import re
        return [c for c in v if re.fullmatch(r"#[0-9A-Fa-f]{6}", c)]


class StudioPriceRule(BaseModel):
    format_code: str = Field(default="", max_length=20)  # "" = any format
    paper: str = Field(default="", max_length=60)  # "" = any paper
    sides: str = Field(default="", max_length=20)  # "" = any
    color: Literal["any", "color", "bw"] = "any"
    min_qty: int = Field(default=1, ge=1, le=100000)
    unit_cents: float = Field(ge=0, le=10_000_000)  # per copy (fractions of a cent allowed for pack prices), or per m² when per_m2
    per_m2: bool = False


class StudioCategoryPricing(BaseModel):
    enabled: bool = True
    rules: list[StudioPriceRule] = Field(default_factory=list, max_length=50)
    finishes: dict[str, int] = Field(default_factory=dict, max_length=20)  # option value -> cents per copy


class StudioPricing(BaseModel):
    categories: dict[str, StudioCategoryPricing] = Field(default_factory=dict)


class EstimateOut(BaseModel):
    configured: bool
    total_cents: int | None
    detail: str


class TemplateIn(BaseModel):
    category: str
    specs: DesignSpecs
    style: str = "Moderne"
    texts: dict[str, str] = Field(default_factory=dict, max_length=20)


class PagesOut(BaseModel):
    pages: list[DesignPage]


class ConceptsIn(BaseModel):
    category: str
    specs: DesignSpecs
    style: str = Field(default="Moderne", max_length=30)
    prompt: str = Field(default="", max_length=1000)
    texts: dict[str, str] = Field(default_factory=dict, max_length=20)

    @field_validator("texts")
    @classmethod
    def _short(cls, v: dict[str, str]) -> dict[str, str]:
        return {k[:40]: s[:500] for k, s in v.items()}


class ConceptOut(BaseModel):
    name: str
    style: str
    pages: list[DesignPage]


class ConceptsOut(BaseModel):
    source: Literal["ai", "template"]
    message: str
    concepts: list[ConceptOut]


class AiImageIn(BaseModel):
    prompt: str = Field(min_length=3, max_length=600)
    kind: Literal["background", "illustration"] = "illustration"


class AssetOut(BaseModel):
    id: str
    width: int
    height: int
    mime: str


class UsageOut(BaseModel):
    used: int
    limit: int


class PrintJobIn(BaseModel):
    approved: bool
    customer_name: str = Field(default="", max_length=100)
    amount_cents: int | None = Field(default=None, ge=0, le=10_000_000)  # only when no studio price is configured


class PrintJobOut(BaseModel):
    order_id: str
    code: str
    total_cents: int
    paper: str
    copies_per_sheet: int
    sheets: int
