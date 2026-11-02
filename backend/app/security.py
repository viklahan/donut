"""Password hashing, token generation, and request authentication."""
from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import time
from collections import defaultdict, deque
from dataclasses import dataclass
from datetime import timedelta
from typing import Optional

from fastapi import Depends, Header, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from .db import get_db
from .models import APIKey, UserSession, utcnow

SESSION_COOKIE = "donut_session"
_SCRYPT = dict(n=2**14, r=8, p=1)


# ── hashing ─────────────────────────────────────────────────────────────────

def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, **_SCRYPT)
    b64 = lambda b: base64.b64encode(b).decode()
    return f"scrypt${_SCRYPT['n']}${_SCRYPT['r']}${_SCRYPT['p']}${b64(salt)}${b64(digest)}"


def verify_password(password: str, stored: str) -> bool:
    try:
        _, n, r, p, salt, digest = stored.split("$")
        calc = hashlib.scrypt(password.encode(), salt=base64.b64decode(salt), n=int(n), r=int(r), p=int(p))
        return hmac.compare_digest(calc, base64.b64decode(digest))
    except (ValueError, TypeError):
        return False


def new_api_key() -> str:
    return "dn_" + secrets.token_urlsafe(32)


def new_session_token() -> str:
    return secrets.token_urlsafe(32)


# ── login throttling (per client IP, in-process) ────────────────────────────

_attempts: dict[str, deque[float]] = defaultdict(deque)
LOGIN_WINDOW_SEC, LOGIN_MAX_ATTEMPTS = 300, 10


def check_login_rate(ip: str) -> None:
    q, now = _attempts[ip], time.monotonic()
    while q and now - q[0] > LOGIN_WINDOW_SEC:
        q.popleft()
    if len(q) >= LOGIN_MAX_ATTEMPTS:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many login attempts, try again later")
    q.append(now)


# ── principals ──────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class Principal:
    kind: str           # "user" | "device"
    id: str
    name: str
    is_admin: bool      # users and admin-scope keys can change things


def _from_api_key(db: Session, raw: str) -> Optional[Principal]:
    k = db.scalar(select(APIKey).where(APIKey.key_hash == hash_token(raw), APIKey.is_active.is_(True)))
    if not k:
        return None
    now = utcnow()
    if not k.last_used or now - k.last_used > timedelta(minutes=1):  # avoid a write on every request
        k.last_used = now
        db.commit()
    return Principal("device", k.id, k.name, k.scope == "admin")


def _from_session(db: Session, raw: str) -> Optional[Principal]:
    s = db.get(UserSession, hash_token(raw))
    if not s or s.expires_at < utcnow() or not s.user.is_active:
        return None
    return Principal("user", s.user.id, s.user.email, True)


def get_principal(request: Request, x_api_key: Optional[str] = Header(None),
                  db: Session = Depends(get_db)) -> Principal:
    p = None
    if x_api_key:
        p = _from_api_key(db, x_api_key)
    elif token := request.cookies.get(SESSION_COOKIE):
        p = _from_session(db, token)
    if not p:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")
    return p


def require_admin(p: Principal = Depends(get_principal)) -> Principal:
    if not p.is_admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Device keys cannot perform this action")
    return p
