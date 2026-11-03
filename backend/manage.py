#!/usr/bin/env python3
"""Admin CLI.

  manage.py create-user EMAIL            (prompts for password, or reads DONUT_PASSWORD)
  manage.py set-password EMAIL
  manage.py list-users
  manage.py delete-user EMAIL           signs them out too; refuses the last user
  manage.py create-key NAME [--scope device|admin]   prints the key ONCE
  manage.py list-keys
  manage.py revoke-key PREFIX_OR_NAME
"""
import argparse
import getpass
import os
import sys

from sqlalchemy import func, or_, select

from app.db import SessionLocal, init_db
from app.models import APIKey, User, UserSession
from app.security import hash_password, hash_token, new_api_key


def _password() -> str:
    if pw := os.getenv("DONUT_PASSWORD"):
        return pw
    pw = getpass.getpass("Password (min 10 chars): ")
    if len(pw) < 10 or pw != getpass.getpass("Repeat: "):
        sys.exit("Passwords must match and be at least 10 characters.")
    return pw


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("create-user", "set-password"):
        sub.add_parser(name).add_argument("email")
    sub.add_parser("list-users")
    sub.add_parser("delete-user").add_argument("email")
    ck = sub.add_parser("create-key")
    ck.add_argument("name")
    ck.add_argument("--scope", choices=["device", "admin"], default="device")
    sub.add_parser("list-keys")
    sub.add_parser("revoke-key").add_argument("ident")
    args = ap.parse_args()

    init_db()
    with SessionLocal() as db:
        if args.cmd == "create-user":
            email = args.email.strip().lower()
            if db.scalar(select(User).where(func.lower(User.email) == email)):
                sys.exit(f"User {email} already exists (use set-password).")
            db.add(User(email=email, password_hash=hash_password(_password())))
            db.commit()
            print(f"Created user {email}")
        elif args.cmd == "set-password":
            u = db.scalar(select(User).where(func.lower(User.email) == args.email.strip().lower()))
            if not u:
                sys.exit("No such user.")
            u.password_hash = hash_password(_password())
            db.commit()
            print("Password updated.")
        elif args.cmd == "list-users":
            for u in db.scalars(select(User).order_by(User.created_at)):
                print(f"{u.email:32} {'active' if u.is_active else 'disabled':8} last_login={u.last_login}")
        elif args.cmd == "delete-user":
            u = db.scalar(select(User).where(func.lower(User.email) == args.email.strip().lower()))
            if not u:
                sys.exit("No such user.")
            if db.scalar(select(func.count()).select_from(User)) <= 1:
                sys.exit("Refusing to delete the last user; nobody could sign in.")
            n = 0
            for sess in db.scalars(select(UserSession).where(UserSession.user_id == u.id)):
                db.delete(sess); n += 1
            db.delete(u)
            db.commit()
            print(f"Deleted {u.email} and {n} session(s).")
        elif args.cmd == "create-key":
            raw = new_api_key()
            db.add(APIKey(name=args.name, key_hash=hash_token(raw), key_prefix=raw[:8], scope=args.scope))
            db.commit()
            print(raw)  # only time the raw key is ever shown
        elif args.cmd == "list-keys":
            for k in db.scalars(select(APIKey).order_by(APIKey.created_at)):
                print(f"{k.key_prefix or '?':10} {k.name:20} {k.scope:7} "
                      f"{'active' if k.is_active else 'revoked':8} last_used={k.last_used}")
        elif args.cmd == "revoke-key":
            keys = list(db.scalars(select(APIKey).where(
                APIKey.is_active.is_(True), or_(APIKey.key_prefix == args.ident, APIKey.name == args.ident))))
            if not keys:
                sys.exit("No active key matches.")
            for k in keys:
                k.is_active = False
                print(f"Revoked {k.key_prefix} ({k.name})")
            db.commit()


if __name__ == "__main__":
    main()
