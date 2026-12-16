"""Studio pricing endpoints: owner can configure prices, operator (employe) is rejected.

Matches acceptance criterion: "operator employe@bastille.fr / Employe2026! gets 403 on
PUT /api/shops/<id>/studio/pricing". Also confirms the owner path actually works end to end
(GET + PUT round trip), then restores the shop's pricing to its original empty state
(seed_facts: "Studio pricing for Bastille is empty (no invented prices)").
"""

import httpx

from .conftest import API_URL


def _login(email: str, password: str) -> httpx.Client:
    c = httpx.Client(base_url=API_URL, timeout=30.0)
    r = c.post("/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return c


def _bastille_shop_id(owner_client: httpx.Client) -> str:
    me = owner_client.get("/auth/me")
    assert me.status_code == 200
    shops = me.json().get("shops") or []
    bastille = next((s for s in shops if s.get("slug") == "cybercafe-bastille"), None)
    assert bastille, me.json()
    return bastille["id"]


def test_owner_can_configure_studio_pricing_then_restored_to_empty():
    owner = _login("proprio@bastille.fr", "Bastille2026!")
    try:
        shop_id = _bastille_shop_id(owner)

        before = owner.get(f"/shops/{shop_id}/studio/pricing")
        assert before.status_code == 200, before.text
        original = before.json()

        put_resp = owner.put(
            f"/shops/{shop_id}/studio/pricing",
            json={
                "categories": {
                    "stickers": {
                        "enabled": True,
                        "rules": [
                            {
                                "paper": "",
                                "sides": "",
                                "color": "any",
                                "min_qty": 1,
                                "unit_cents": 500,
                                "per_m2": False,
                            }
                        ],
                        "finishes": {},
                    }
                }
            },
        )
        assert put_resp.status_code == 200, put_resp.text
        assert put_resp.json()["categories"]["stickers"]["rules"][0]["unit_cents"] == 500

        after = owner.get(f"/shops/{shop_id}/studio/pricing")
        assert after.status_code == 200
        assert "stickers" in after.json()["categories"]
    finally:
        # restore original (empty, per seed_facts) pricing regardless of assertion outcome
        restore = owner.put(f"/shops/{shop_id}/studio/pricing", json=original)
        assert restore.status_code == 200, restore.text
        owner.close()


def test_operator_forbidden_from_updating_studio_pricing():
    owner = _login("proprio@bastille.fr", "Bastille2026!")
    shop_id = _bastille_shop_id(owner)
    owner.close()

    operator = _login("employe@bastille.fr", "Employe2026!")
    try:
        r = operator.put(
            f"/shops/{shop_id}/studio/pricing",
            json={"categories": {}},
        )
        assert r.status_code == 403, r.text
    finally:
        operator.close()
