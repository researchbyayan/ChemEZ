import asyncio
import base64
import datetime as dt
import io
import json
import logging
import os
import re
import subprocess
import time
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

cryptography = pytest.importorskip("cryptography")
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import server.app as server_app
from server.app import NeonStore, check_settings, create_app, decrypt_key, encrypt_key, load_encryption_secret

ISSUER = "https://auth.example.test/neondb/auth"
# Fake addresses are written in two pieces so the repo's secret scanner doesn't mistake them for real ones.
USER_A = "11111111-1111-4111-8111-111111111111"
USER_B = "22222222-2222-4222-8222-222222222222"


class FakeStore:
    def __init__(self):
        self.keys = {}
        self.usage = {}

    async def put_key(self, user_id, slot, provider, iv, ciphertext, last4):
        self.keys[(user_id, slot, provider)] = (iv, ciphertext, last4, dt.datetime.now(dt.timezone.utc).isoformat())

    async def list_keys(self, user_id):
        return [
            {"slot": s, "provider": p, "last4": v[2], "updated_at": v[3]}
            for (u, s, p), v in self.keys.items()
            if u == user_id
        ]

    async def get_key(self, user_id, slot, provider):
        row = self.keys.get((user_id, slot, provider))
        return (row[0], row[1]) if row else None

    async def delete_key(self, user_id, slot, provider):
        return self.keys.pop((user_id, slot, provider), None) is not None

    async def delete_account_keys(self, user_id):
        removed = [k for k in self.keys if k[0] == user_id]
        for k in removed:
            del self.keys[k]
        return len(removed)

    async def bump_daily_usage(self, user_id):
        self.usage[user_id] = self.usage.get(user_id, 0) + 1
        return self.usage[user_id]


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _make_auth():
    priv = Ed25519PrivateKey.generate()
    pub_raw = priv.public_key().public_bytes_raw()
    jwks = {"keys": [{"kty": "OKP", "crv": "Ed25519", "kid": "test-kid", "x": _b64url(pub_raw)}]}

    def make_token(sub: str, exp_offset: int = 3600) -> str:
        header = _b64url(json.dumps({"alg": "EdDSA", "kid": "test-kid"}).encode())
        payload = _b64url(json.dumps({"sub": sub, "iss": "https://auth.example.test", "exp": int(time.time()) + exp_offset}).encode())
        sig = _b64url(priv.sign(f"{header}.{payload}".encode("ascii")))
        return f"{header}.{payload}.{sig}"

    return jwks, make_token


def test_encryption_roundtrip_and_aad():
    secret = os.urandom(32)
    iv, ct, last4 = encrypt_key(secret, USER_A, "chat", "openai", "sk-test-secret-1234")
    assert len(iv) == 12
    assert last4 == "1234"
    assert decrypt_key(secret, USER_A, "chat", "openai", iv, ct) == "sk-test-secret-1234"
    with pytest.raises(Exception):
        decrypt_key(secret, USER_B, "chat", "openai", iv, ct)


def test_auth_keys_isolation_and_limits():
    jwks, make_token = _make_auth()
    store = FakeStore()
    secret = os.urandom(32)
    app = create_app(store=store, secret_bytes=secret, neon_auth_base_url=ISSUER, jwks_fetcher=lambda: jwks, minute_limit=10, daily_limit=200)
    client = TestClient(app)

    assert client.get("/healthz").json() == {"ok": True}
    assert client.get("/keys").status_code == 401
    assert client.get("/keys", headers={"Authorization": "Bearer invalid.token.here"}).status_code == 401

    tok_a = make_token(USER_A)
    tok_b = make_token(USER_B)
    put_res = client.put("/keys/chat/openai", headers={"Authorization": f"Bearer {tok_a}"}, json={"api_key": "sk-fake-demo-a1b2"})
    assert put_res.status_code == 200

    # /keys must never return a full key
    list_res = client.get("/keys", headers={"Authorization": f"Bearer {tok_a}"})
    assert list_res.status_code == 200
    assert list_res.json()[0]["last4"] == "a1b2"
    assert "sk-fake-demo-a1b2" not in list_res.text

    # Owner can reveal; another user gets 404
    assert client.get("/keys/chat/openai/reveal", headers={"Authorization": f"Bearer {tok_a}"}).json()["api_key"] == "sk-fake-demo-a1b2"
    assert client.get("/keys/chat/openai/reveal", headers={"Authorization": f"Bearer {tok_b}"}).status_code == 404

    # Delete account keys
    assert client.delete("/account/keys", headers={"Authorization": f"Bearer {tok_a}"}).status_code == 204
    assert client.get("/keys", headers={"Authorization": f"Bearer {tok_a}"}).json() == []


def test_rate_limit_returns_429_with_retry_after():
    jwks, make_token = _make_auth()
    store = FakeStore()
    app = create_app(store=store, secret_bytes=os.urandom(32), neon_auth_base_url=ISSUER, jwks_fetcher=lambda: jwks, minute_limit=2, daily_limit=200)
    client = TestClient(app)
    tok = make_token(USER_A)
    assert client.get("/keys", headers={"Authorization": f"Bearer {tok}"}).status_code == 200
    assert client.get("/keys", headers={"Authorization": f"Bearer {tok}"}).status_code == 200
    r = client.get("/keys", headers={"Authorization": f"Bearer {tok}"})
    assert r.status_code == 429
    assert "retry-after" in {k.lower() for k in r.headers}


ROOT = Path(__file__).resolve().parents[2]
CREDENTIAL = "sk-fake-demo-key-a1b2"


def _signed(priv, claims, header=None):
    head = _b64url(json.dumps(header or {"alg": "EdDSA", "kid": "test-kid"}).encode())
    body = _b64url(json.dumps(claims).encode())
    return f"{head}.{body}.{_b64url(priv.sign(f'{head}.{body}'.encode()))}"


def _jwk(priv, kid="test-kid"):
    return {"kty": "OKP", "crv": "Ed25519", "kid": kid, "x": _b64url(priv.public_key().public_bytes_raw())}


def _claims(**changes):
    claims = {"sub": USER_A, "iss": "https://auth.example.test", "exp": int(time.time()) + 3600, **changes}
    return {k: v for k, v in claims.items() if v is not None}


def _client(store=None, **options):
    jwks, make_token = _make_auth()
    options = {"secret_bytes": os.urandom(32), "jwks_fetcher": lambda: jwks, "minute_limit": 100, **options}
    app = create_app(store=store or FakeStore(), neon_auth_base_url=ISSUER, **options)
    return TestClient(app), {"Authorization": f"Bearer {make_token(USER_A)}"}, {"Authorization": f"Bearer {make_token(USER_B)}"}


# ---- sign-in

@pytest.mark.parametrize("changes", [
    {"iss": None}, {"iss": "https://evil.example.test"}, {"iss": ISSUER}, {"exp": None}, {"exp": 1}, {"exp": "9999999999"},
    {"exp": float("nan")}, {"exp": True}, {"sub": None}, {"sub": "admin"}, {"sub": USER_A + "\n"}, {"nbf": int(time.time()) + 3600},
])
def test_bad_claims_are_rejected(changes):
    priv = Ed25519PrivateKey.generate()
    client, _, _ = _client(jwks_fetcher=lambda: {"keys": [_jwk(priv)]})
    assert client.get("/keys", headers={"Authorization": "Bearer " + _signed(priv, _claims())}).status_code == 200
    assert client.get("/keys", headers={"Authorization": "Bearer " + _signed(priv, _claims(**changes))}).status_code == 401


def test_algorithm_is_pinned_and_other_signers_are_rejected():
    priv = Ed25519PrivateKey.generate()
    client, _, _ = _client(jwks_fetcher=lambda: {"keys": [_jwk(priv)]})
    for token in (
        _signed(priv, _claims(), {"alg": "none", "kid": "test-kid"}),
        _signed(priv, _claims(), {"alg": "HS256", "kid": "test-kid"}),
        _signed(priv, _claims(), {"alg": "EdDSA"}),
        _signed(Ed25519PrivateKey.generate(), _claims()),
        "W10.W10.W10",  # valid JSON, but not objects
        "a.b", "..",
    ):
        assert client.get("/keys", headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_keys_are_cached_rotated_and_not_refetched_for_made_up_ids(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(server_app.time, "monotonic", lambda: now[0])
    old, new = Ed25519PrivateKey.generate(), Ed25519PrivateKey.generate()
    published, calls = [_jwk(old, "old")], []

    def fetch():
        calls.append(1)
        return {"keys": list(published)}

    verifier = server_app._JWKSVerifier(ISSUER, fetcher=fetch)

    def status(priv, kid):
        try:
            assert asyncio.run(verifier.verify(_signed(priv, _claims(), {"alg": "EdDSA", "kid": kid}))) == USER_A
            return 200
        except server_app.HTTPException as exc:
            return exc.status_code

    assert status(old, "old") == status(old, "old") == 200 and len(calls) == 1
    published[:] = [_jwk(new, "new")]
    for i in range(5):
        assert status(old, f"made-up-{i}") == 401
    assert len(calls) == 1
    now[0] += 16
    assert status(new, "new") == 200 and len(calls) == 2
    assert status(old, "old") == 401  # the withdrawn key stopped working
    now[0] += 601
    assert status(new, "new") == 200 and len(calls) == 3


def test_unreachable_sign_in_keys_fail_closed_as_503():
    def fetch():
        raise httpx.ConnectError("no route")

    client, a, _ = _client(jwks_fetcher=fetch)
    res = client.get("/keys", headers=a)
    assert res.status_code == 503 and int(res.headers["retry-after"]) > 0


# ---- encryption and settings

def test_ciphertext_is_bound_to_user_slot_and_provider_with_a_fresh_iv():
    secret = os.urandom(32)
    iv, ct, _ = encrypt_key(secret, USER_A, "chat", "openai", CREDENTIAL)
    assert encrypt_key(secret, USER_A, "chat", "openai", CREDENTIAL)[0] != iv
    for where in ((USER_B, "chat", "openai"), (USER_A, "vision", "openai"), (USER_A, "chat", "gemini")):
        with pytest.raises(Exception):
            decrypt_key(secret, *where, iv, ct)
    with pytest.raises(Exception):
        decrypt_key(os.urandom(32), USER_A, "chat", "openai", iv, ct)
    assert encrypt_key(secret, USER_A, "chat", "openai", "abcd")[2] == ""


def test_swapped_rows_never_reveal_another_users_key():
    store = FakeStore()
    client, a, b = _client(store)
    client.put("/keys/chat/openai", headers=a, json={"api_key": CREDENTIAL})
    store.keys[(USER_B, "chat", "openai")] = store.keys[(USER_A, "chat", "openai")]
    res = client.get("/keys/chat/openai/reveal", headers=b)
    assert res.status_code == 500 and CREDENTIAL not in res.text


@pytest.mark.parametrize("value", ["", "short", base64.b64encode(b"x" * 31).decode(), "!" + base64.b64encode(b"x" * 32).decode()])
def test_bad_encryption_secret_is_refused(value):
    with pytest.raises(RuntimeError) as caught:
        load_encryption_secret(value)
    assert not value or value not in str(caught.value)


def test_server_does_not_start_without_valid_settings(monkeypatch):
    good = {
        "KEY_ENCRYPTION_SECRET": base64.b64encode(os.urandom(32)).decode(),
        "NEON_AUTH_BASE_URL": ISSUER,
        "DATABASE_URL": "postgresql://" "user:not-real@ep-example.aws.neon.tech/neondb?sslmode=require",
    }
    for name, value in good.items():
        monkeypatch.setenv(name, value)
    check_settings()
    for name in good:
        with monkeypatch.context() as patch:
            patch.delenv(name)
            with pytest.raises(RuntimeError, match=name), TestClient(create_app()):
                pass
    monkeypatch.setenv("DATABASE_URL", "postgresql://" "user:not-real@169.254.169.254/x")
    with pytest.raises(RuntimeError) as caught:
        check_settings()
    assert "not-real" not in str(caught.value)


# ---- bodies, limits, errors and logs

def test_body_limit_counts_real_bytes():
    client, a, _ = _client()

    def chunks():
        for _ in range(9):
            yield b"x" * 1024 * 1024

    assert client.put("/keys/chat/openai", headers=a, content=chunks()).status_code == 413
    assert client.put("/keys/chat/openai", headers=a, content=b"x" * (8 * 1024 * 1024 + 1)).status_code == 413
    assert client.put("/keys/chat/openai", content=b"not json").status_code == 401  # sign-in comes first


def test_invalid_key_bodies_never_echo_the_key(caplog):
    client, a, _ = _client()
    long_key = CREDENTIAL * 40
    for body in ({"api_key": long_key}, {"api_key": [CREDENTIAL]}, {"api_key": CREDENTIAL + "\r\nX: y"}, {"other": CREDENTIAL}):
        res = client.put("/keys/chat/openai", headers=a, json=body)
        assert res.status_code in (400, 422) and CREDENTIAL not in res.text
    assert CREDENTIAL not in caplog.text


def test_daily_limit_retry_after_reaches_midnight():
    client, a, b = _client(daily_limit=1)
    assert client.get("/keys", headers=a).status_code == 200
    res = client.get("/keys", headers=a)
    assert res.status_code == 429 and 1 <= int(res.headers["retry-after"]) <= 86400
    assert client.get("/keys", headers=b).status_code == 200


def test_unexpected_errors_are_hidden_from_clients_and_logs(caplog):
    class Broken(FakeStore):
        async def list_keys(self, user_id):
            raise ValueError("postgresql://" "user:not-real@host " + CREDENTIAL)

    client, a, _ = _client(Broken())
    res = client.get("/keys", headers=a)
    assert res.status_code == 500 and res.headers["cache-control"] == "no-store"
    assert "ValueError" in caplog.text
    for text in (res.text, caplog.text):
        assert CREDENTIAL not in text and "not-real" not in text


def test_engine_log_tracebacks_are_dropped():
    log, output = logging.getLogger("chemez"), io.StringIO()
    handler = logging.StreamHandler(output)
    log.addHandler(handler)
    try:
        raise ValueError(CREDENTIAL)
    except ValueError:
        log.exception("Failed with Bearer %s", "abc.def.ghi")
    finally:
        log.removeHandler(handler)
    assert output.getvalue().strip() == "Failed with Bearer [REDACTED] (ValueError)"


def test_no_browser_origin_is_allowed():
    client, a, _ = _client()
    res = client.get("/keys", headers={**a, "Origin": "https://example.test"})
    assert "access-control-allow-origin" not in res.headers


# ---- database

def _neon(handler):
    return NeonStore("postgresql://" "user:not-real@ep-example.aws.neon.tech/neondb", transport=httpx.MockTransport(handler))


def test_database_calls_use_https_and_match_the_schema():
    sent = []

    def handler(request):
        assert str(request.url) == "https://ep-example.aws.neon.tech/sql"
        assert request.headers["neon-connection-string"].startswith("postgresql://user:")
        body = json.loads(request.content)
        sent.append(body)
        query = body["query"]
        assert len(body["params"]) == max(map(int, re.findall(r"\$(\d+)", query)))
        rows = []
        if "encode(iv" in query:
            rows = [{"iv": "00ff", "ciphertext": "abcd"}]
        elif "shared.usage" in query:
            rows = [{"count": 7}]
        elif "to_char" in query:
            rows = [{"slot": "chat", "provider": "openai", "last4": "a1b2", "updated_at": "2026-01-01T00:00:00.000Z"}]
        return httpx.Response(200, json={"rows": rows, "rowCount": len(rows)})

    async def run():
        store = _neon(handler)
        await store.put_key(USER_A, "chat", "openai", b"\x00\xff", b"\xab", "a1b2")
        assert await store.get_key(USER_A, "chat", "openai") == (b"\x00\xff", b"\xab\xcd")
        assert await store.bump_daily_usage(USER_A) == 7
        assert (await store.list_keys(USER_A))[0]["last4"] == "a1b2"
        assert await store.delete_key(USER_A, "chat", "openai") is False
        await store.delete_account_keys(USER_A)
        await store.close()

    asyncio.run(run())
    assert sent[0]["params"][3:5] == ["\\x00ff", "\\xab"]
    schema = (ROOT / "server/schema.sql").read_text()
    tables = {name: set(re.findall(r"^  ([a-z_0-9]+) [A-Z]", body, re.M))
              for name, body in re.findall(r"CREATE TABLE IF NOT EXISTS (shared\.\w+) \((.*?)\n\);", schema, re.S)}
    for call in sent:
        query, params = call["query"], call["params"]
        table = re.search(r"shared\.(?:api_keys|usage)", query).group()
        columns = re.findall(r"INSERT INTO [\w.]+ \((.*?)\)", query) + re.findall(r"SELECT (slot, provider, last4)", query)
        used = {c.strip() for group in columns for c in group.split(",")} | set(re.findall(r"(\w+) = \$", query))
        assert used and used <= tables[table]
        assert params[0] == USER_A  # every statement is limited to the signed-in user
        assert "user_id = $1" in query or "(user_id" in query


@pytest.mark.parametrize("handler", [
    lambda request: httpx.Response(400, json={"message": "bad " + CREDENTIAL, "code": "42P01"}),
    lambda request: httpx.Response(502, text="<html>"),
    lambda request: (_ for _ in ()).throw(httpx.ConnectError("postgresql://" "user:not-real@host")),
])
def test_database_failures_are_a_plain_503(handler, caplog):
    client, a, _ = _client(_neon(handler))
    res = client.get("/keys", headers=a)
    assert res.status_code == 503 and res.headers["retry-after"]
    for text in (res.text, caplog.text):
        assert CREDENTIAL not in text and "not-real" not in text


# ---- chat (needs the chemistry packages; skipped where only the server's own are installed)

def _image(size, kind="PNG"):
    Image = pytest.importorskip("PIL.Image")
    out = io.BytesIO()
    Image.new("RGB", size, "white").save(out, format=kind)
    return base64.b64encode(out.getvalue()).decode()


class FakeProvider:
    seen = []
    hold = None

    def __init__(self, config, key):
        self.config, self.key = config, key

    def image_support(self):
        return "unknown"

    async def stream(self, messages, system=""):
        FakeProvider.seen.append((self.config, self.key, messages))
        if FakeProvider.hold:
            await FakeProvider.hold()
        yield json.dumps({"blocks": [{"type": "markdown", "text": "Ethanol is polar."}]})


@pytest.fixture
def chat_client(monkeypatch):
    pytest.importorskip("rdkit")
    monkeypatch.setenv("CHEMEZ_MODEL_DECISIONS", "0")
    FakeProvider.seen, FakeProvider.hold = [], None
    client, a, b = _client(provider_factory=FakeProvider)
    for headers, key in ((a, CREDENTIAL), (b, "sk-fake-other-key-9999")):
        assert client.put("/keys/chat/openrouter", headers=headers, json={"api_key": key}).status_code == 200
    return client, a, b


QUESTION = {"provider": "openrouter", "model": "test/model", "text": "Why does ethanol mix so well with water?"}


def test_chat_streams_desktop_events_with_the_callers_own_key(chat_client):
    client, a, b = chat_client
    for headers, key in ((a, CREDENTIAL), (b, "sk-fake-other-key-9999")):
        res = client.post("/chat", headers=headers, json=QUESTION)
        assert res.status_code == 200 and res.headers["content-type"].startswith("application/x-ndjson")
        events = [json.loads(line) for line in res.text.splitlines()]
        assert events[0]["type"] == "start" and events[-1]["type"] == "done"
        assert "Ethanol is polar." in [e["block"].get("text") for e in events if e["type"] == "block"]
        assert key not in res.text
        config, used, messages = FakeProvider.seen[-1]
        assert used == key and config["endpoint"] == "https://openrouter.ai/api/v1"
        assert len(messages) == 1  # nothing carried over from another request


def test_chat_refuses_caller_supplied_addresses(chat_client):
    client, a, _ = chat_client
    assert client.post("/chat", headers=a, json={**QUESTION, "endpoint": "http://169.254.169.254/"}).status_code == 422
    for provider in ("compatible", "ollama", "../x"):
        assert client.post("/chat", headers=a, json={**QUESTION, "provider": provider}).status_code == 400
    assert client.post("/chat", headers=a, json={**QUESTION, "provider": "gemini"}).status_code == 404
    assert client.post("/chat", headers=a, json={**QUESTION, "conversation_id": "someone-elses"}).status_code == 404
    assert FakeProvider.seen == []


def test_chat_resizes_large_images_only(chat_client):
    Image = pytest.importorskip("PIL.Image")
    client, a, _ = chat_client
    small = _image((40, 30))
    images = [{"name": "big.png", "mime": "image/png", "data": _image((3200, 1000), "JPEG")}, {"name": "s", "mime": "image/png", "data": small}]
    assert client.post("/chat", headers=a, json={**QUESTION, "images": images}).status_code == 200
    big, same = FakeProvider.seen[-1][2][0]["content"]["images"]
    assert Image.open(io.BytesIO(base64.b64decode(big["data"]))).size == (1600, 500) and big["mime"] == "image/jpeg"
    assert same["data"] == small
    for data, status in (("AAAA", 400), (_image((8000, 6000)), 413)):
        body = {**QUESTION, "images": [{"name": "x", "mime": "image/png", "data": data}]}
        assert client.post("/chat", headers=a, json=body).status_code == status


def test_one_chat_per_user_and_slots_are_released(chat_client):
    client, a, b = chat_client

    async def run():
        started, finish = asyncio.Event(), asyncio.Event()

        async def hold():
            started.set()
            await finish.wait()

        FakeProvider.hold = hold
        async with httpx.AsyncClient(transport=httpx.ASGITransport(client.app), base_url="http://test", timeout=30) as http:
            first = asyncio.create_task(http.post("/chat", headers=a, json=QUESTION))
            await asyncio.wait_for(started.wait(), 20)
            assert (await http.post("/chat", headers=a, json=QUESTION)).status_code == 409
            finish.set()
            other = await http.post("/chat", headers=b, json=QUESTION)
            assert (await first).status_code == other.status_code == 200
            assert (await http.post("/chat", headers=a, json=QUESTION)).status_code == 200

    asyncio.run(run())


# ---- deployment files

def test_staged_space_has_everything_the_dockerfile_copies(tmp_path):
    workflow = (ROOT / ".github/workflows/space.yml").read_text()
    script = re.search(r'          space="\$RUNNER_TEMP.*?(?=\n\n)', workflow, re.S).group()
    subprocess.run(["bash", "-euc", script], cwd=ROOT, env={**os.environ, "RUNNER_TEMP": str(tmp_path)}, check=True)
    space = tmp_path / "hf-space"
    dockerfile = (space / "Dockerfile").read_text()
    for line in re.findall(r"^COPY (?:--\S+ )?(.+)$", dockerfile, re.M):
        for source in line.split()[:-1]:
            assert (space / source).exists(), source
    for needed in ("server/app.py", "core/backend/chemez/app.py", "core/backend/chemez/question_map.json", "core/backend/vendor/seq_encode"):
        assert (space / needed).exists()
    assert "USER 1000" in dockerfile and '"7860"' in dockerfile
    assert "app_port: 7860" in (space / "README.md").read_text() and not list(space.rglob("__pycache__"))
