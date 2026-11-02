from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..models import User, UserSession, utcnow
from ..schemas import LoginIn, MeOut
from ..security import (SESSION_COOKIE, Principal, check_login_rate, get_principal, hash_token,
                        new_session_token, verify_password)

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/login", response_model=MeOut)
def login(body: LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    check_login_rate(request.client.host if request.client else "unknown")
    user = db.scalar(select(User).where(func.lower(User.email) == body.email.strip().lower()))
    if not user or not user.is_active or not verify_password(body.password, user.password_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid email or password")

    cfg = get_settings()
    now = utcnow()
    token = new_session_token()
    db.execute(delete(UserSession).where(UserSession.expires_at < now))  # housekeeping
    db.add(UserSession(token_hash=hash_token(token), user_id=user.id, created_at=now,
                       expires_at=now + timedelta(hours=cfg.session_ttl_hours)))
    user.last_login = now
    db.commit()
    response.set_cookie(SESSION_COOKIE, token, max_age=cfg.session_ttl_hours * 3600, httponly=True,
                        samesite="lax", secure=cfg.cookie_secure, path="/")
    return MeOut(kind="user", id=user.id, name=user.email)


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, db: Session = Depends(get_db)):
    if token := request.cookies.get(SESSION_COOKIE):
        db.execute(delete(UserSession).where(UserSession.token_hash == hash_token(token)))
        db.commit()
    response.delete_cookie(SESSION_COOKIE, path="/")


@router.get("/me", response_model=MeOut)
def me(p: Principal = Depends(get_principal)):
    return MeOut(kind=p.kind, id=p.id, name=p.name)
