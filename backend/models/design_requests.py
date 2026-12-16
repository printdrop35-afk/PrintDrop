"""Customer design requests (QR page → shop designs it in the Studio → customer approves the proof). Mirrored in
frontend/src/lib/studio-types.ts."""

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, EmailStr, Field

RequestProduct = Literal["business_cards", "flyers"]
RequestStatus = Literal["new", "in_progress", "proof_sent", "changes_requested", "approved", "ordered", "cancelled"]


class DesignRequestIn(BaseModel):
    product: RequestProduct
    format_code: str = Field(min_length=1, max_length=20)
    sides: Literal["Recto", "Recto-verso"] = "Recto"
    quantity: int = Field(ge=1, le=100000)
    texts: dict[str, str] = Field(default_factory=dict, max_length=10)
    instructions: str = Field(default="", max_length=2000)
    customer_name: str = Field(min_length=2, max_length=100)
    customer_phone: str = Field(min_length=6, max_length=30)
    customer_email: EmailStr | None = None
    website: str = Field(default="", max_length=200)  # honeypot


class DesignRequestCreatedOut(BaseModel):
    id: str
    code: str
    tracking_url: str  # relative /creation/{id}?t=…


class RequestEvent(BaseModel):
    status: RequestStatus
    at: datetime
    by: str
    comment: str = ""


class DesignRequestPublicOut(BaseModel):
    id: str
    code: str
    shop_name: str
    shop_slug: str
    product_name: str
    format_label: str
    sides: str
    quantity: int
    status: RequestStatus
    price_cents: int | None
    proof_pages: list[dict[str, Any]]
    proof_specs: dict[str, Any] | None
    customer_comment: str
    order_code: str | None
    created_at: datetime
    history: list[RequestEvent]


class DesignDecisionIn(BaseModel):
    approve: bool
    comment: str = Field(default="", max_length=1000)


class DesignRequestOut(BaseModel):
    id: str
    code: str
    shop_id: str
    product: RequestProduct
    product_name: str
    format_code: str
    format_label: str
    sides: str
    quantity: int
    texts: dict[str, str]
    instructions: str
    asset_ids: list[str]
    customer_name: str
    customer_phone: str
    customer_email: str | None
    status: RequestStatus
    design_id: str | None
    price_cents: int | None
    customer_comment: str
    order_id: str | None
    order_code: str | None
    created_at: datetime
    updated_at: datetime
    history: list[RequestEvent]


class SendProofIn(BaseModel):
    price_cents: int = Field(ge=0, le=10_000_000)


class StartRequestOut(BaseModel):
    design_id: str
