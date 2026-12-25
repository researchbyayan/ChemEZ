"""ChemEZ server: sign-in checks, encrypted API keys, limits, health and remote chat.

Security rules:
- Never holds a shared AI key; users bring their own.
- Never logs request bodies, API keys, bearer tokens or DATABASE_URL.
- Encrypts keys with AES-256-GCM, a fresh 12-byte random IV per write, and
  "{user_id}|{slot}|{provider}" as associated data.
- Runs as ONE process: the per-minute limit and the chat slots live in memory.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import collections
import contextlib
import datetime as dt
import functools
import importlib
import io
import json
import logging
import math
import os
import re
import secrets
import tempfile
import time
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlparse

import httpx
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, ValidationError

UUID_RE = re.compile(r"[a-f0-9-]{36}")
PROVIDER_RE = re.compile(r"[a-z0-9_-]{2,40}")
API_KEY_RE = re.compile(r"[\x21-\x7e]+")  # printable ASCII: anything else cannot be sent as a header
ALLOWED_SLOTS = {"chat", "vision"}
MAX_BODY_BYTES = 8 * 1024 * 1024
BODY_TIMEOUT_SECONDS = 60
MAX_IMAGE_EDGE = 1600
MAX_IMAGE_PIXELS = 40_000_000  # checked before decoding, so a small file cannot expand into gigabytes
JWKS_TTL_SECONDS = 600
JWKS_RETRY_SECONDS = 15  # least time between extra fetches (unknown key id, or JWKS unreachable)
RATE_PER_MINUTE = 10
RATE_PER_DAY = 200
MAX_ACTIVE_CHATS = 4
NONCE_BYTES = 12

# /chat only ever calls these hosts. A caller-supplied URL would let any signed-in user make
# this server send requests to addresses of their choosing.
CHAT_PROVIDERS = {
    "gemini": ("gemini", ""),
    "openai": ("openai", ""),
    "anthropic": ("anthropic", ""),
    "nvidia": ("compatible", "https://integrate.api.nvidia.com/v1"),
    "openrouter": ("compatible", "https://openrouter.ai/api/v1"),
    "github": ("compatible", "https://models.github.ai/inference"),
    "publik": ("compatible", "https://publikhq.com/api/v1"),
}


class _SafeLogFilter(logging.Filter):
    """Drop tracebacks (exception text can quote a question or a key) and mask credentials."""

    _bearer = re.compile(r"(Bearer\s+)\S+", re.IGNORECASE)
    _database = re.compile(r"postgres(?:ql)?://\S+", re.IGNORECASE)

    def filter(self, record: logging.LogRecord) -> bool:
        message = record.getMessage()
        if isinstance(record.exc_info, tuple) and record.exc_info[0]:
            message += f" ({record.exc_info[0].__name__})"
        record.exc_info = record.exc_text = None
        record.msg = self._database.sub("[DATABASE_URL]", self._bearer.sub(r"\1[REDACTED]", message))
        record.args = ()
        return True


logger = logging.getLogger("chemez.server")
_safe_log_filter = _SafeLogFilter()
for _name in ("chemez.server", "chemez", "asyncio", "uvicorn.error"):
    logging.getLogger(_name).addFilter(_safe_log_filter)
logging.getLogger("httpx").setLevel(logging.WARNING)


# ---------------------------------------------------------------- encryption

def load_encryption_secret(raw: str | None = None) -> bytes:
    value = (raw if raw is not None else os.environ.get("KEY_ENCRYPTION_SECRET", "")).strip()
    if not value:
        raise RuntimeError("KEY_ENCRYPTION_SECRET is required.")
    try:
        key = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError):
        raise RuntimeError("KEY_ENCRYPTION_SECRET must be base64.") from None
    if len(key) != 32:
        raise RuntimeError("KEY_ENCRYPTION_SECRET must decode to 32 bytes (AES-256).")
    return key


def encrypt_key(secret: bytes, user_id: str, slot: str, provider: str, api_key: str) -> tuple[bytes, bytes, str]:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    iv = os.urandom(NONCE_BYTES)
    aad = f"{user_id}|{slot}|{provider}".encode("utf-8")
    ciphertext = AESGCM(secret).encrypt(iv, api_key.encode("utf-8"), aad)
    # For a very short value the last four characters would be most or all of it.
    return iv, ciphertext, api_key[-4:] if len(api_key) >= 12 else ""


def decrypt_key(secret: bytes, user_id: str, slot: str, provider: str, iv: bytes, ciphertext: bytes) -> str:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    aad = f"{user_id}|{slot}|{provider}".encode("utf-8")
    return AESGCM(secret).decrypt(iv, ciphertext, aad).decode("utf-8")


# ------------------------------------------------------------------- sign-in

def _b64url_decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


class _JWKSVerifier:
    """Checks Neon Auth JWTs the way cloud/history does: EdDSA only, exact issuer, sub and exp required."""

    def __init__(self, issuer_base_url: str, fetcher: Callable[[], dict[str, Any]] | None = None):
        base_url = issuer_base_url.strip().rstrip("/")
        parsed = urlparse(base_url)
        self.issuer = f"{parsed.scheme}://{parsed.netloc}"
        self.jwks_url = f"{base_url}/.well-known/jwks.json"
        self._fetcher = fetcher
        self._keys: list[dict[str, Any]] = []
        self._fetched_at = -math.inf
        self._attempted_at = -math.inf
        self._lock = asyncio.Lock()

    def _find(self, kid: str) -> dict[str, Any] | None:
        return next((k for k in self._keys if isinstance(k, dict) and k.get("kid") == kid
                     and k.get("crv") == "Ed25519" and isinstance(k.get("x"), str)), None)

    async def _fetch(self) -> None:
        self._attempted_at = time.monotonic()
        try:
            if self._fetcher is not None:
                data = self._fetcher()
            else:
                async with httpx.AsyncClient(timeout=8.0, follow_redirects=False) as client:
                    res = await client.get(self.jwks_url, headers={"Cache-Control": "no-store"})
                    if res.status_code != 200:
                        raise ValueError("unexpected status")
                    data = res.json()
            keys = data["keys"]
            if not isinstance(keys, list):
                raise ValueError("invalid JWKS")
        except Exception as exc:
            logger.warning("Sign-in keys could not be fetched (%s).", type(exc).__name__)
            return
        self._keys, self._fetched_at = keys, time.monotonic()

    async def _key(self, kid: str) -> dict[str, Any]:
        def fresh() -> bool:
            return time.monotonic() - self._fetched_at < JWKS_TTL_SECONDS

        if not (fresh() and self._find(kid)):
            async with self._lock:
                # An unknown key id may be a rotated key, but made-up ids must not cause a fetch each.
                if not (fresh() and self._find(kid)) and time.monotonic() - self._attempted_at >= JWKS_RETRY_SECONDS:
                    await self._fetch()
        if not fresh():
            # Not a 401: the session may be fine, so clients should retry rather than sign out.
            raise HTTPException(503, "Sign-in could not be checked. Try again shortly.",
                                headers={"Retry-After": str(JWKS_RETRY_SECONDS)})
        jwk = self._find(kid)
        if not jwk:
            raise HTTPException(401, "Unknown signing key.")
        return jwk

    async def verify(self, token: str) -> str:
        from cryptography.exceptions import InvalidSignature
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

        try:
            head, payload, sig = token.split(".")
            header, claims, signature = json.loads(_b64url_decode(head)), json.loads(_b64url_decode(payload)), _b64url_decode(sig)
            if not isinstance(header, dict) or not isinstance(claims, dict):
                raise ValueError
        except (ValueError, RecursionError):
            raise HTTPException(401, "Malformed token.") from None
        if header.get("alg") != "EdDSA":
            raise HTTPException(401, "Unsupported token algorithm.")
        if not isinstance(header.get("kid"), str):
            raise HTTPException(401, "Unknown signing key.")
        jwk = await self._key(header["kid"])
        try:
            Ed25519PublicKey.from_public_bytes(_b64url_decode(jwk["x"])).verify(signature, f"{head}.{payload}".encode("ascii"))
        except (InvalidSignature, ValueError):
            raise HTTPException(401, "Invalid token signature.") from None

        def number(value: Any) -> bool:
            return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)

        sub, exp, nbf = claims.get("sub"), claims.get("exp"), claims.get("nbf")
        if claims.get("iss") != self.issuer:
            raise HTTPException(401, "Invalid issuer.")
        if not number(exp) or exp <= time.time():
            raise HTTPException(401, "Session expired.")
        if nbf is not None and (not number(nbf) or nbf > time.time() + 60):
            raise HTTPException(401, "Session is not valid yet.")
        if not isinstance(sub, str) or not UUID_RE.fullmatch(sub):
            raise HTTPException(401, "Invalid subject.")
        return sub


# -------------------------------------------------------------------- limits

class _MinuteLimiter:
    """Sliding window. check() never awaits, so on the single event loop it is atomic."""

    def __init__(self, limit: int = RATE_PER_MINUTE, window: float = 60.0):
        self.limit = limit
        self.window = window
        self._hits: dict[str, collections.deque[float]] = {}

    def check(self, user_id: str) -> None:
        now = time.monotonic()
        if len(self._hits) > 5000:
            self._hits = {user: hits for user, hits in self._hits.items() if now - hits[-1] < self.window}
        hits = self._hits.setdefault(user_id, collections.deque())
        while hits and now - hits[0] >= self.window:
            hits.popleft()
        if len(hits) >= self.limit:
            retry_after = max(1, math.ceil(self.window - (now - hits[0])))
            raise HTTPException(429, "Too many requests. Please slow down.", headers={"Retry-After": str(retry_after)})
        hits.append(now)


def _seconds_to_midnight_utc() -> int:
    now = dt.datetime.now(dt.timezone.utc)
    midnight = (now + dt.timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    return max(1, math.ceil((midnight - now).total_seconds()))


# ------------------------------------------------------------------ database

class NeonStore:
    """Runs SQL through Neon's HTTPS endpoint (https://<database host>/sql).

    Spaces may only connect out on ports 80, 443 and 8080, so a normal Postgres connection
    (port 5432) is blocked there. Each call is one statement, committed on its own.
    """

    def __init__(self, database_url: str, transport: httpx.AsyncBaseTransport | None = None):
        self._database_url = database_url.strip()
        self._url = f"https://{urlparse(self._database_url).hostname}/sql"
        self._client = httpx.AsyncClient(
            timeout=httpx.Timeout(20.0, connect=10.0), follow_redirects=False, transport=transport,
            limits=httpx.Limits(max_connections=8, max_keepalive_connections=4, keepalive_expiry=30))

    async def close(self) -> None:
        await self._client.aclose()

    async def _query(self, query: str, *params: str) -> dict[str, Any]:
        reason = ""
        try:
            res = await self._client.post(self._url, headers={"Neon-Connection-String": self._database_url},
                                          json={"query": query, "params": list(params)})
            data = res.json()
            if res.status_code == 200 and isinstance(data["rows"], list):
                return data
            # The SQLSTATE code only: the message text can quote parameters or the connection.
            reason = f"HTTP {res.status_code}, SQLSTATE {re.sub(r'[^A-Z0-9]', '', str(data.get('code') or ''))[:5] or 'none'}"
        except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError) as exc:
            reason = reason or type(exc).__name__
        logger.error("Database request failed (%s).", reason)
        raise HTTPException(503, "Saved data is unavailable. Try again shortly.", headers={"Retry-After": "5"})

    async def put_key(self, user_id: str, slot: str, provider: str, iv: bytes, ciphertext: bytes, last4: str) -> None:
        await self._query(
            "INSERT INTO shared.api_keys (user_id, slot, provider, iv, ciphertext, last4, updated_at) "
            "VALUES ($1, $2, $3, $4::bytea, $5::bytea, $6, NOW()) "
            "ON CONFLICT (user_id, slot, provider) DO UPDATE SET iv = EXCLUDED.iv, "
            "ciphertext = EXCLUDED.ciphertext, last4 = EXCLUDED.last4, updated_at = NOW()",
            user_id, slot, provider, "\\x" + iv.hex(), "\\x" + ciphertext.hex(), last4)

    async def list_keys(self, user_id: str) -> list[dict[str, Any]]:
        data = await self._query(
            "SELECT slot, provider, last4, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') "
            "AS updated_at FROM shared.api_keys WHERE user_id = $1 ORDER BY slot, provider", user_id)
        return [{k: row[k] for k in ("slot", "provider", "last4", "updated_at")} for row in data["rows"]]

    async def get_key(self, user_id: str, slot: str, provider: str) -> tuple[bytes, bytes] | None:
        data = await self._query(
            "SELECT encode(iv, 'hex') AS iv, encode(ciphertext, 'hex') AS ciphertext FROM shared.api_keys "
            "WHERE user_id = $1 AND slot = $2 AND provider = $3", user_id, slot, provider)
        if not data["rows"]:
            return None
        row = data["rows"][0]
        return bytes.fromhex(row["iv"]), bytes.fromhex(row["ciphertext"])

    async def delete_key(self, user_id: str, slot: str, provider: str) -> bool:
        data = await self._query(
            "DELETE FROM shared.api_keys WHERE user_id = $1 AND slot = $2 AND provider = $3 RETURNING provider",
            user_id, slot, provider)
        return bool(data["rows"])

    async def delete_account_keys(self, user_id: str) -> None:
        await self._query("DELETE FROM shared.api_keys WHERE user_id = $1", user_id)

    async def bump_daily_usage(self, user_id: str) -> int:
        """Count this request and return today's total, in one atomic statement."""
        data = await self._query(
            "INSERT INTO shared.usage (user_id, day, count) VALUES ($1, (NOW() AT TIME ZONE 'UTC')::date, 1) "
            "ON CONFLICT (user_id, day) DO UPDATE SET count = shared.usage.count + 1 RETURNING count", user_id)
        return int(data["rows"][0]["count"])


def check_settings() -> None:
    """Stop the server at startup when a setting is missing or malformed. Names only, never values."""
    load_encryption_secret()
    auth = urlparse(os.environ.get("NEON_AUTH_BASE_URL", "").strip())
    if auth.scheme != "https" or not auth.hostname:
        raise RuntimeError("NEON_AUTH_BASE_URL is required and must be an https:// URL.")
    try:
        database = urlparse(os.environ.get("DATABASE_URL", "").strip())
        valid = database.scheme in ("postgres", "postgresql") and database.username and database.password \
            and (database.hostname or "").endswith((".neon.tech", ".neon.com"))
    except ValueError:
        valid = False
    if not valid:
        raise RuntimeError("DATABASE_URL is required and must be the Neon connection string (postgresql://...).")


# ------------------------------------------------------------- request bodies

class KeyBody(BaseModel):
    api_key: str = Field(min_length=1, max_length=512)


@functools.lru_cache(maxsize=1)
def _chat_model() -> type[BaseModel]:
    from chemez.models import ChatRequest  # imported on first use: key routes don't need the engine

    class RemoteChatRequest(ChatRequest):
        """The desktop /chat body, plus which saved key and model to use."""
        provider: str
        model: str = Field(min_length=1, max_length=150)

    return RemoteChatRequest


async def _read_body(request: Request, model: type[BaseModel]) -> Any:
    """Read and check a JSON body. Called after sign-in, counts real bytes, never echoes input."""
    too_large = HTTPException(413, "Request too large (max 8 MB).")
    declared = request.headers.get("content-length", "0")
    if not declared.isdecimal():
        raise HTTPException(400, "Invalid Content-Length.")
    if len(declared) > 12 or int(declared) > MAX_BODY_BYTES:
        raise too_large
    raw = bytearray()
    try:
        async with asyncio.timeout(BODY_TIMEOUT_SECONDS):
            async for chunk in request.stream():
                raw += chunk
                if len(raw) > MAX_BODY_BYTES:
                    raise too_large
    except TimeoutError:
        raise HTTPException(408, "The request took too long to arrive.") from None
    try:
        return model.model_validate_json(bytes(raw))
    except ValidationError as exc:
        # Pydantic's default error report repeats the input, which here can be an API key.
        problems = [{"loc": list(e["loc"]), "msg": e["msg"]}
                    for e in exc.errors(include_input=False, include_url=False, include_context=False)[:6]]
        raise HTTPException(422, problems) from None


def _validate_slot_provider(slot: str, provider: str) -> None:
    if slot not in ALLOWED_SLOTS:
        raise HTTPException(400, "Invalid key slot.")
    if not PROVIDER_RE.fullmatch(provider):
        raise HTTPException(400, "Invalid provider name.")


def _shrink_image(image: dict[str, Any]) -> dict[str, Any]:
    """Limit an attached image to a 1600 px long edge; smaller images pass through unchanged."""
    from PIL import Image, ImageOps

    try:
        with Image.open(io.BytesIO(base64.b64decode(image["data"], validate=True)), formats=("PNG", "JPEG", "WEBP")) as img:
            if img.width * img.height > MAX_IMAGE_PIXELS:
                raise HTTPException(413, "An attached image has too many pixels. Use a smaller image.")
            kind = img.format
            img.load()
            data = image["data"]
            if max(img.size) > MAX_IMAGE_EDGE:
                small = ImageOps.exif_transpose(img)
                if small.mode not in ("RGB", "RGBA", "L"):
                    small = small.convert("RGBA" if small.has_transparency_data and kind != "JPEG" else "RGB")
                small.thumbnail((MAX_IMAGE_EDGE, MAX_IMAGE_EDGE), Image.Resampling.LANCZOS)
                out = io.BytesIO()
                small.save(out, format=kind, **({} if kind == "PNG" else {"quality": 90}))
                data = base64.b64encode(out.getvalue()).decode("ascii")
    except HTTPException:
        raise
    except Exception:  # Pillow raises many types for damaged files
        raise HTTPException(400, "An attached image could not be read. Use PNG, JPEG or WebP.") from None
    return {"name": image["name"], "mime": Image.MIME[kind], "data": data}


# ---------------------------------------------------------------------- chat

class _ChatSlots:
    """At most one answer per user and a few overall: the machine has two CPUs."""

    def __init__(self, limit: int = MAX_ACTIVE_CHATS):
        self.limit = limit
        self.users: set[str] = set()

    @contextlib.contextmanager
    def hold(self, user_id: str):
        if user_id in self.users:
            raise HTTPException(409, "An answer is already being generated.")
        if len(self.users) >= self.limit:
            raise HTTPException(503, "The server is busy. Try again shortly.", headers={"Retry-After": "15"})
        self.users.add(user_id)
        try:
            yield
        finally:
            self.users.discard(user_id)


class _EngineResponse(Response):
    """Answers with the desktop backend's own /chat, so events and checks are identical.

    Every request gets a private engine in a temporary folder that is deleted afterwards. The
    user's key stays in memory; nothing is shared between users.
    """

    def __init__(self, slots: _ChatSlots, user_id: str, config: dict[str, Any], api_key: str, payload: dict[str, Any], provider_factory: Any):
        super().__init__()
        self.slots, self.user_id, self.config, self.api_key = slots, user_id, config, api_key
        self.payload, self.provider_factory = payload, provider_factory

    async def __call__(self, scope, receive, send) -> None:
        try:
            with self.slots.hold(self.user_id):
                await self._run(scope, receive, send)
        except HTTPException as exc:  # raised by hold(), before anything was sent
            await JSONResponse({"detail": exc.detail}, exc.status_code, exc.headers)(scope, receive, send)

    async def _run(self, scope, receive, send) -> None:
        from chemez.app import account, create_app as create_engine
        from chemez.providers import Provider
        from chemez.storage import Credentials

        body = json.dumps(self.payload).encode("utf-8")
        token = secrets.token_hex(32)
        vault = Credentials()  # no folder: this session only, never written to disk
        vault.session[account(self.config)] = self.api_key
        delivered = False

        async def engine_receive():
            nonlocal delivered
            if delivered:
                return await receive()  # reports when the client goes away
            delivered = True
            return {"type": "http.request", "body": body, "more_body": False}

        with tempfile.TemporaryDirectory(prefix="chemez-", ignore_cleanup_errors=True) as folder:
            engine = create_engine(Path(folder), token, credentials=vault, provider_factory=self.provider_factory or Provider)
            try:
                engine.state.store.save_config(self.config)
                await engine({
                    "type": "http", "asgi": scope.get("asgi", {"version": "3.0"}), "http_version": "1.1", "method": "POST",
                    "scheme": "http", "path": "/chat", "raw_path": b"/chat", "root_path": "", "query_string": b"",
                    "headers": [(b"host", b"engine"), (b"authorization", f"Bearer {token}".encode()),
                                (b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
                    "client": None, "server": None, "state": {},
                }, engine_receive, send)
            finally:
                engine.state.store.db.close()


class _SafeErrors:
    """Outermost app middleware: unexpected errors become a plain 500 and are logged by type only."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        started = False

        async def guarded(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                headers = [h for h in message.get("headers", []) if h[0].lower() != b"cache-control"]
                message = {**message, "headers": [*headers, (b"cache-control", b"no-store")]}
            await send(message)

        try:
            await self.app(scope, receive, guarded)
        except Exception as exc:
            logger.error("Request failed (%s).", type(exc).__name__)
            if not started:
                await JSONResponse({"detail": "The server could not complete this request."}, 500)(scope, receive, guarded)


# ----------------------------------------------------------------------- app

def create_app(
    *,
    store: Any | None = None,
    secret_bytes: bytes | None = None,
    neon_auth_base_url: str | None = None,
    jwks_fetcher: Callable[[], dict[str, Any]] | None = None,
    provider_factory: Any | None = None,
    minute_limit: int = RATE_PER_MINUTE,
    daily_limit: int = RATE_PER_DAY,
) -> FastAPI:
    deployed = store is None  # tests pass their own store

    @contextlib.asynccontextmanager
    async def lifespan(_app: FastAPI):
        nonlocal store, secret_bytes
        if deployed:
            check_settings()
            secret_bytes = load_encryption_secret()
            # Load RDKit before the first request; a broken image fails here, not in a chat.
            engine = await asyncio.to_thread(importlib.import_module, "chemez.processing")
            await asyncio.to_thread(importlib.import_module, "chemez.app")
            engine.prewarm()
            store = NeonStore(os.environ["DATABASE_URL"])
        try:
            yield
        finally:
            if deployed:
                await store.close()

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    # No browser origin is allowed until the owner names one.
    app.add_middleware(CORSMiddleware, allow_origins=[], allow_methods=["GET", "PUT", "POST", "DELETE"], allow_headers=["Authorization", "Content-Type"])
    app.add_middleware(_SafeErrors)

    verifier = _JWKSVerifier(neon_auth_base_url or os.environ.get("NEON_AUTH_BASE_URL", ""), fetcher=jwks_fetcher)
    limiter = _MinuteLimiter(limit=minute_limit)
    slots = _ChatSlots()

    async def current_user(request: Request) -> str:
        match = re.fullmatch(r"Bearer +(\S+)", request.headers.get("authorization", ""), re.IGNORECASE)
        if not match:
            raise HTTPException(401, "Sign in required.")
        user_id = await verifier.verify(match.group(1))
        limiter.check(user_id)
        if store is None or secret_bytes is None:
            raise HTTPException(503, "The server is not configured.")
        if await store.bump_daily_usage(user_id) > daily_limit:
            raise HTTPException(429, "Daily limit reached. Try again tomorrow.", headers={"Retry-After": str(_seconds_to_midnight_utc())})
        return user_id

    async def saved_key(user_id: str, slot: str, provider: str) -> str:
        row = await store.get_key(user_id, slot, provider)
        if not row:
            raise HTTPException(404, "Key not found.")
        from cryptography.exceptions import InvalidTag

        try:
            return decrypt_key(secret_bytes, user_id, slot, provider, row[0], row[1])
        except (InvalidTag, ValueError):
            logger.error("A saved key could not be decrypted.")
            raise HTTPException(500, "This saved key can no longer be read. Enter it again.") from None

    @app.get("/healthz")
    async def healthz():
        return {"ok": True}

    @app.put("/keys/{slot}/{provider}")
    async def put_key(slot: str, provider: str, request: Request, user_id: str = Depends(current_user)):
        _validate_slot_provider(slot, provider)
        api_key = (await _read_body(request, KeyBody)).api_key.strip()
        if not API_KEY_RE.fullmatch(api_key):
            raise HTTPException(400, "Enter a valid API key.")
        iv, ciphertext, last4 = encrypt_key(secret_bytes, user_id, slot, provider, api_key)
        await store.put_key(user_id, slot, provider, iv, ciphertext, last4)
        return {"ok": True, "slot": slot, "provider": provider, "last4": last4}

    @app.get("/keys")
    async def list_keys(user_id: str = Depends(current_user)):
        return await store.list_keys(user_id)

    @app.get("/keys/{slot}/{provider}/reveal")
    async def reveal_key(slot: str, provider: str, user_id: str = Depends(current_user)):
        _validate_slot_provider(slot, provider)
        return {"api_key": await saved_key(user_id, slot, provider)}

    @app.delete("/keys/{slot}/{provider}")
    async def delete_key(slot: str, provider: str, user_id: str = Depends(current_user)):
        _validate_slot_provider(slot, provider)
        if not await store.delete_key(user_id, slot, provider):
            raise HTTPException(404, "Key not found.")
        return Response(status_code=204)

    @app.delete("/account/keys")
    async def delete_account_keys(user_id: str = Depends(current_user)):
        await store.delete_account_keys(user_id)
        return Response(status_code=204)

    @app.post("/chat")
    async def chat(request: Request, user_id: str = Depends(current_user)):
        body = await _read_body(request, _chat_model())
        if body.provider not in CHAT_PROVIDERS:
            raise HTTPException(400, "This provider is not available for remote chat.")
        if body.model == "auto":
            raise HTTPException(400, "Choose a model.")
        api_key = await saved_key(user_id, "chat", body.provider)
        payload = body.model_dump(exclude={"provider", "model"})
        payload["images"] = [await asyncio.to_thread(_shrink_image, image) for image in payload["images"]]
        from chemez.models import ProviderConfig

        kind, endpoint = CHAT_PROVIDERS[body.provider]
        config = ProviderConfig(provider=kind, model=body.model, endpoint=endpoint).model_dump(exclude={"api_key"})
        return _EngineResponse(slots, user_id, config, api_key, payload, provider_factory)

    return app


app = create_app()
