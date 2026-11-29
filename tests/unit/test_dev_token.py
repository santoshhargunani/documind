import pytest
from fastapi.testclient import TestClient

from documind.api import app
from documind.auth import verify_token


def test_dev_token_endpoint_is_disabled_by_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("DOCUMIND_ENABLE_DEV_TOKEN_ENDPOINT", raising=False)

    client = TestClient(app, client=("127.0.0.1", 12345))
    response = client.post("/dev/token", json={"tenant_id": "acme"})

    assert response.status_code == 404


def test_dev_token_endpoint_rejects_non_loopback_clients(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("DOCUMIND_ENABLE_DEV_TOKEN_ENDPOINT", "true")

    client = TestClient(app, client=("203.0.113.10", 12345))
    response = client.post("/dev/token", json={"tenant_id": "acme"})

    assert response.status_code == 404


def test_dev_token_endpoint_mints_a_short_lived_tenant_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("DOCUMIND_ENABLE_DEV_TOKEN_ENDPOINT", "true")
    monkeypatch.setenv("DOCUMIND_JWT_SECRET", "test-signing-secret-that-is-32-bytes!")

    client = TestClient(app, client=("127.0.0.1", 12345))
    response = client.post("/dev/token", json={"tenant_id": "acme"})

    assert response.status_code == 200
    result = response.json()
    assert result["token_type"] == "bearer"
    assert result["expires_in"] == 3600
    identity = verify_token(result["access_token"])
    assert identity.tenant_id == "acme"
    assert identity.user_id == "local-playground-user"


def test_dev_token_endpoint_rejects_invalid_tenant_ids(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("DOCUMIND_ENABLE_DEV_TOKEN_ENDPOINT", "true")

    client = TestClient(app, client=("127.0.0.1", 12345))
    response = client.post("/dev/token", json={"tenant_id": "Acme!"})

    assert response.status_code == 422
