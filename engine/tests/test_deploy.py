from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from panelprose.api import create_app

ORIGIN = "http://localhost:3000"


def test_access_token_guards_every_route_but_health(tmp_path: Path) -> None:
    client = TestClient(create_app(tmp_path / "t.db", access_token="s3cret"))

    assert client.get("/health").status_code == 200

    denied = client.get("/novels", headers={"Origin": ORIGIN})
    assert denied.status_code == 401
    # The refusal carries CORS headers so the reader can tell "wrong key" from "offline"
    assert denied.headers.get("access-control-allow-origin") == ORIGIN

    assert client.get("/novels", headers={"Authorization": "Bearer nope"}).status_code == 401
    assert client.get("/novels", headers={"Authorization": "Bearer s3cret"}).status_code == 200
    # EventSource cannot set headers, so the token may come as a query parameter
    assert client.get("/status", params={"token": "s3cret"}).status_code == 200

    preflight = client.options(
        "/novels",
        headers={
            "Origin": ORIGIN,
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization",
        },
    )
    assert preflight.status_code == 200
    assert "authorization" in preflight.headers.get("access-control-allow-headers", "").lower()


def test_no_token_configured_keeps_local_behaviour(tmp_path: Path) -> None:
    client = TestClient(create_app(tmp_path / "t.db", access_token=""))
    assert client.get("/novels").status_code == 200
    assert client.get("/novels", headers={"Origin": "https://evil.example"}).status_code == 403
