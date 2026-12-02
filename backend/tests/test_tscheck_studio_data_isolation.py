"""Strict per-org isolation for the Studio feature.

Owner B (CopyPrint Lyon) must get 404 when reaching into Bastille's (Owner A) studio
resources — both the global design-by-id route and the shop-scoped designs list.
Uses the seeded Bastille design id from seed_facts ('TEST_Carte Taj') and the seeded
Bastille shop id, read-only (list/get), never modifying either tenant's data.
"""

BASTILLE_DESIGN_ID = "2f8e2a9e-be72-444f-8f1a-98917f96e3de"


def _login(client_factory, email, password):
    c = client_factory()
    r = c.post("/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return c


def test_owner_b_cannot_read_owner_a_studio_design_or_list(client):
    import httpx
    from .conftest import API_URL

    owner_a = httpx.Client(base_url=API_URL, timeout=30.0)
    try:
        r = owner_a.post("/auth/login", json={"email": "proprio@bastille.fr", "password": "Bastille2026!"})
        assert r.status_code == 200, r.text
        me = owner_a.get("/auth/me").json()
        bastille_shop_id = next(s["id"] for s in me["shops"] if s["slug"] == "cybercafe-bastille")

        # sanity: owner A can read its own seeded design
        ok = owner_a.get(f"/studio/designs/{BASTILLE_DESIGN_ID}")
        assert ok.status_code == 200, ok.text
    finally:
        owner_a.close()

    owner_b = httpx.Client(base_url=API_URL, timeout=30.0)
    try:
        r = owner_b.post("/auth/login", json={"email": "proprio@copylyon.fr", "password": "Lyon2026!"})
        assert r.status_code == 200, r.text

        design_resp = owner_b.get(f"/studio/designs/{BASTILLE_DESIGN_ID}")
        assert design_resp.status_code == 404, design_resp.text

        list_resp = owner_b.get(f"/shops/{bastille_shop_id}/studio/designs")
        assert list_resp.status_code == 404, list_resp.text
    finally:
        owner_b.close()
