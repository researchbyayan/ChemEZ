"""Encrypts what a browser keeps for ChemEZ, so only this server can read it and nobody can change it."""
from __future__ import annotations

import base64
import hashlib
import json
import os
import zlib

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MAX_OPEN = 40 * 1024 * 1024


class Seal:
    def __init__(self, secret: str):
        if len(secret) < 32:
            raise RuntimeError('Set CHEMEZ_WEB_SECRET to 32 or more random characters.')
        self.box = AESGCM(hashlib.sha256(b'chemez-web\n' + secret.encode()).digest())

    def close(self, purpose: str, value) -> str:
        """`purpose` must match when it is opened again, so one kind of value can never stand in for another."""
        nonce = os.urandom(12)
        return base64.urlsafe_b64encode(nonce + self.box.encrypt(nonce, zlib.compress(json.dumps(value, separators=(',', ':')).encode()), purpose.encode())).decode().rstrip('=')

    def open(self, purpose: str, text):
        if not isinstance(text, str) or not text:
            return None
        try:
            raw = base64.urlsafe_b64decode(text + '=' * (-len(text) % 4))
            packed = zlib.decompressobj()
            return json.loads(packed.decompress(self.box.decrypt(raw[:12], raw[12:], purpose.encode()), MAX_OPEN))
        except (ValueError, InvalidTag, zlib.error):
            return None
