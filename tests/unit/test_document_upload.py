from types import SimpleNamespace
from typing import BinaryIO

import pytest
from fastapi.testclient import TestClient

from documind import api
from documind.auth import create_token

_PDF_BYTES = b"%PDF-1.7\nminimal test document"
_TEST_SECRET = "test-signing-secret-that-is-32-bytes!"


class FakeBlob:
    def __init__(self) -> None:
        self.content = b""
        self.upload_options: dict[str, object] = {}

    def upload_from_file(self, file_obj: BinaryIO, **kwargs: object) -> None:
        self.upload_options = kwargs
        self.content = file_obj.read()


class FakeBucket:
    def __init__(self) -> None:
        self.blob_name = ""
        self.upload_blob = FakeBlob()

    def blob(self, object_name: str) -> FakeBlob:
        self.blob_name = object_name
        return self.upload_blob


class FakeStorageClient:
    def __init__(self) -> None:
        self.bucket_name = ""
        self.upload_bucket = FakeBucket()

    def bucket(self, bucket_name: str) -> FakeBucket:
        self.bucket_name = bucket_name
        return self.upload_bucket


@pytest.fixture
def upload_client(monkeypatch: pytest.MonkeyPatch) -> tuple[TestClient, FakeStorageClient]:
    monkeypatch.setenv("DOCUMIND_JWT_SECRET", _TEST_SECRET)
    monkeypatch.setattr(
        api,
        "get_settings",
        lambda: SimpleNamespace(raw_docs_bucket="test-raw-docs", ingest_max_pdf_mb=1),
    )
    fake_storage = FakeStorageClient()
    monkeypatch.setattr(api, "_storage_client", lambda: fake_storage)
    token = create_token(user_id="test-user", tenant_id="acme")
    client = TestClient(api.app, headers={"Authorization": f"Bearer {token}"})
    return client, fake_storage


def test_upload_stores_pdf_under_authenticated_tenant(
    upload_client: tuple[TestClient, FakeStorageClient],
) -> None:
    client, fake_storage = upload_client

    response = client.post(
        "/documents/upload",
        params={"filename": r"C:\private\strategies.pdf"},
        content=_PDF_BYTES,
    )

    assert response.status_code == 201
    result = response.json()
    assert result["status"] == "uploaded"
    assert result["filename"] == "strategies.pdf"
    assert result["tenant_id"] == "acme"
    assert result["gcs_uri"] == "gs://test-raw-docs/acme/strategies.pdf"
    assert result["size_bytes"] == len(_PDF_BYTES)
    assert fake_storage.bucket_name == "test-raw-docs"
    assert fake_storage.upload_bucket.blob_name == "acme/strategies.pdf"
    assert fake_storage.upload_bucket.upload_blob.content == _PDF_BYTES
    assert fake_storage.upload_bucket.upload_blob.upload_options["if_generation_match"] == 0
    assert (
        fake_storage.upload_bucket.upload_blob.upload_options["content_type"] == "application/pdf"
    )


def test_upload_requires_a_bearer_token(
    upload_client: tuple[TestClient, FakeStorageClient],
) -> None:
    client, fake_storage = upload_client
    client.headers.clear()

    response = client.post(
        "/documents/upload",
        params={"filename": "strategies.pdf"},
        content=_PDF_BYTES,
    )

    assert response.status_code == 401
    assert fake_storage.bucket_name == ""


@pytest.mark.parametrize(
    ("filename", "content", "expected_status"),
    [
        ("notes.txt", _PDF_BYTES, 422),
        ("document.pdf", b"not a pdf", 422),
        ("large.pdf", b"%PDF-" + b"x" * (1024 * 1024), 413),
    ],
    ids=["wrong-extension", "invalid-signature", "over-limit"],
)
def test_upload_rejects_invalid_or_oversized_files(
    upload_client: tuple[TestClient, FakeStorageClient],
    filename: str,
    content: bytes,
    expected_status: int,
) -> None:
    client, fake_storage = upload_client

    response = client.post(
        "/documents/upload",
        params={"filename": filename},
        content=content,
    )

    assert response.status_code == expected_status
    assert fake_storage.bucket_name == ""


def test_upload_reports_storage_permission_errors(
    upload_client: tuple[TestClient, FakeStorageClient],
) -> None:
    from google.api_core.exceptions import Forbidden

    client, fake_storage = upload_client

    def deny_upload(file_obj: BinaryIO, **kwargs: object) -> None:
        raise Forbidden("not permitted")

    fake_storage.upload_bucket.upload_blob.upload_from_file = deny_upload
    response = client.post(
        "/documents/upload",
        params={"filename": "strategies.pdf"},
        content=_PDF_BYTES,
    )

    assert response.status_code == 503
    assert response.json()["detail"] == "Could not upload the document to storage"


def test_upload_rejects_duplicate_filename_without_creating_a_subfolder(
    upload_client: tuple[TestClient, FakeStorageClient],
) -> None:
    from google.api_core.exceptions import PreconditionFailed

    client, fake_storage = upload_client

    def reject_existing_file(file_obj: BinaryIO, **kwargs: object) -> None:
        raise PreconditionFailed("object already exists")

    fake_storage.upload_bucket.upload_blob.upload_from_file = reject_existing_file
    response = client.post(
        "/documents/upload",
        params={"filename": "strategies.pdf"},
        content=_PDF_BYTES,
    )

    assert response.status_code == 409
    assert response.json()["detail"] == "A file with this name already exists in your tenant folder"
    assert fake_storage.upload_bucket.blob_name == "acme/strategies.pdf"
