"""Engine, sessions, and a small versioned migration runner.

New tables come from `create_all`. Changes to existing tables are numbered
migrations recorded in `schema_migrations`, so each runs exactly once.
"""
from __future__ import annotations

import logging
from typing import Callable, Iterator

from sqlalchemy import Connection, create_engine, inspect, text
from sqlalchemy.orm import Session, sessionmaker

from .config import get_settings
from .models import Base

log = logging.getLogger(__name__)

_settings = get_settings()
_is_sqlite = _settings.database_url.startswith("sqlite")
engine = create_engine(
    _settings.database_url,
    pool_pre_ping=True,
    connect_args={"check_same_thread": False} if _is_sqlite else {},
)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# ── migrations ──────────────────────────────────────────────────────────────

def _has_column(conn: Connection, table: str, column: str) -> bool:
    return column in {c["name"] for c in inspect(conn).get_columns(table)}


def _add_column(conn: Connection, table: str, ddl: str) -> None:
    name = ddl.split()[0]
    if not _has_column(conn, table, name):
        conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {ddl}"))


def _m1_columns(conn: Connection) -> None:
    """Columns added by the refactor."""
    _add_column(conn, "cameras", "last_seen_at TIMESTAMP")
    _add_column(conn, "cameras", "last_error VARCHAR")
    _add_column(conn, "detections", "vehicle_count INTEGER")
    _add_column(conn, "detections", "is_false_alarm BOOLEAN DEFAULT FALSE")
    _add_column(conn, "detections", "frame_url VARCHAR")
    _add_column(conn, "detections", "corrected_objects JSON")
    _add_column(conn, "alerts", "occurrences INTEGER DEFAULT 1")
    _add_column(conn, "alerts", "last_seen_at TIMESTAMP")
    _add_column(conn, "alerts", "resolved_at TIMESTAMP")
    _add_column(conn, "api_keys", "key_hash VARCHAR")
    _add_column(conn, "api_keys", "key_prefix VARCHAR")
    _add_column(conn, "api_keys", "scope VARCHAR DEFAULT 'device'")


def _m2_hash_api_keys(conn: Connection) -> None:
    """Replace plaintext API keys with sha256 hashes."""
    if not _has_column(conn, "api_keys", "key"):
        return
    from .security import hash_token
    rows = conn.execute(text("SELECT id, key FROM api_keys WHERE key IS NOT NULL")).all()
    for row_id, key in rows:
        conn.execute(
            text("UPDATE api_keys SET key_hash=:h, key_prefix=:p, key=NULL WHERE id=:id"),
            {"h": hash_token(key), "p": key[:8], "id": row_id},
        )
    if conn.dialect.name == "postgresql":
        conn.execute(text("ALTER TABLE api_keys ALTER COLUMN key DROP NOT NULL"))
        conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_api_keys_key_hash ON api_keys (key_hash)"))


def _m3_backfill(conn: Connection) -> None:
    """Postgres-only data repair for rows written by the old code."""
    if conn.dialect.name != "postgresql":
        return
    # vehicle_count used to live only inside the reasoning text ("12 vehicles (...)")
    conn.execute(text(
        "UPDATE detections SET vehicle_count = substring(reasoning from '^(\\d+) vehicles')::int "
        "WHERE vehicle_count IS NULL AND reasoning ~ '^\\d+ vehicles'"))
    # alerts were created before the detection had an id, so detection_id was always NULL
    # (old code wrote both rows in one commit, so pair each alert with its closest detection, 1:1)
    conn.execute(text("""
        WITH cand AS (
            SELECT a.id AS aid, d.id AS did,
                   abs(extract(epoch FROM d.created_at - a.created_at)) AS dist
            FROM alerts a JOIN detections d
              ON d.camera_id = a.camera_id AND d.alert_level = a.alert_level AND d.reasoning = a.message
             AND d.created_at BETWEEN a.created_at - interval '2 seconds' AND a.created_at + interval '2 seconds'
            WHERE a.detection_id IS NULL
              AND NOT EXISTS (SELECT 1 FROM alerts x WHERE x.detection_id = d.id)
        ),
        best_per_alert AS (SELECT DISTINCT ON (aid) aid, did, dist FROM cand ORDER BY aid, dist),
        pairs AS (SELECT DISTINCT ON (did) aid, did FROM best_per_alert ORDER BY did, dist)
        UPDATE alerts SET detection_id = pairs.did FROM pairs WHERE alerts.id = pairs.aid
    """))
    conn.execute(text("UPDATE alerts SET occurrences = 1 WHERE occurrences IS NULL"))
    conn.execute(text("UPDATE alerts SET last_seen_at = created_at WHERE last_seen_at IS NULL"))
    conn.execute(text("UPDATE alerts SET resolved_at = acknowledged_at WHERE resolved AND resolved_at IS NULL"))


def _m4_index(conn: Connection) -> None:
    if conn.dialect.name == "postgresql":
        conn.execute(text(
            "CREATE INDEX IF NOT EXISTS ix_detections_camera_created ON detections (camera_id, created_at DESC)"))


def _m5_reviewed(conn: Connection) -> None:
    _add_column(conn, "detections", "reviewed_at TIMESTAMP")
    # anything a person already corrected or flagged counts as reviewed
    conn.execute(text("UPDATE detections SET reviewed_at = created_at "
                      "WHERE reviewed_at IS NULL AND (is_false_alarm OR corrected_objects IS NOT NULL)"))


MIGRATIONS: list[tuple[int, Callable[[Connection], None]]] = [
    (1, _m1_columns),
    (2, _m2_hash_api_keys),
    (3, _m3_backfill),
    (4, _m4_index),
    (5, _m5_reviewed),
]


def init_db() -> None:
    Base.metadata.create_all(bind=engine)
    with engine.begin() as conn:
        conn.execute(text(
            "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TIMESTAMP)"))
        done = {r[0] for r in conn.execute(text("SELECT version FROM schema_migrations"))}
    for version, fn in MIGRATIONS:
        if version in done:
            continue
        log.info("applying migration %s (%s)", version, fn.__name__)
        with engine.begin() as conn:
            fn(conn)
            conn.execute(text("INSERT INTO schema_migrations (version, applied_at) VALUES (:v, CURRENT_TIMESTAMP)"),
                         {"v": version})
