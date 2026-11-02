"""SQLAlchemy models. All timestamps are stored as naive UTC."""
from __future__ import annotations

import enum
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import JSON, Boolean, DateTime, Enum, ForeignKey, Integer, String
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def new_id() -> str:
    return str(uuid.uuid4())


class Base(DeclarativeBase):
    pass


class AlertLevel(str, enum.Enum):
    GREEN = "green"
    YELLOW = "yellow"
    RED = "red"


# The existing Postgres enum type stores member *names* (GREEN/YELLOW/RED).
AlertLevelType = Enum(AlertLevel, name="alertlevel")


class Camera(Base):
    __tablename__ = "cameras"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String, unique=True, index=True)
    rtsp_url: Mapped[str] = mapped_column(String)
    description: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    location: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    # last successful detection received from the edge
    last_heartbeat: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    # last time the edge reported on this camera at all (success or failure)
    last_seen_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    last_error: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    detections: Mapped[list["Detection"]] = relationship(back_populates="camera", cascade="all, delete-orphan")
    alerts: Mapped[list["Alert"]] = relationship(back_populates="camera", cascade="all, delete-orphan")


class Detection(Base):
    __tablename__ = "detections"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    camera_id: Mapped[str] = mapped_column(ForeignKey("cameras.id"), index=True)
    objects: Mapped[Any] = mapped_column(JSON, default=list)
    anomalies: Mapped[Any] = mapped_column(JSON, default=list)
    alert_level: Mapped[AlertLevel] = mapped_column(AlertLevelType, default=AlertLevel.GREEN, index=True)
    reasoning: Mapped[str] = mapped_column(String, default="")
    vehicle_count: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    model_used: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    processing_time_ms: Mapped[int] = mapped_column(Integer, default=0)
    frame_url: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    is_false_alarm: Mapped[bool] = mapped_column(Boolean, default=False)
    corrected_objects: Mapped[Optional[Any]] = mapped_column(JSON, nullable=True)
    # set when a person has checked this detection (confirmed, corrected or flagged false)
    reviewed_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)

    camera: Mapped[Camera] = relationship(back_populates="detections")
    alert: Mapped[Optional["Alert"]] = relationship(back_populates="detection", uselist=False)


class Alert(Base):
    __tablename__ = "alerts"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    camera_id: Mapped[str] = mapped_column(ForeignKey("cameras.id"), index=True)
    # first detection that opened this alert
    detection_id: Mapped[Optional[str]] = mapped_column(ForeignKey("detections.id"), unique=True, nullable=True)
    alert_level: Mapped[AlertLevel] = mapped_column(AlertLevelType, index=True)
    message: Mapped[str] = mapped_column(String, default="")
    occurrences: Mapped[int] = mapped_column(Integer, default=1)
    last_seen_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    acknowledged: Mapped[bool] = mapped_column(Boolean, default=False)
    acknowledged_by: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    acknowledged_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    resolved: Mapped[bool] = mapped_column(Boolean, default=False)
    resolved_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    webhook_sent: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)

    camera: Mapped[Camera] = relationship(back_populates="alerts")
    detection: Mapped[Optional[Detection]] = relationship(back_populates="alert")


class User(Base):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    email: Mapped[str] = mapped_column(String, unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    last_login: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class UserSession(Base):
    __tablename__ = "user_sessions"
    # sha256 of the cookie token; the raw token is never stored
    token_hash: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    user: Mapped[User] = relationship()


class APIKey(Base):
    """Machine credentials (edge devices, scripts). Only a sha256 hash is stored."""
    __tablename__ = "api_keys"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String)
    key_hash: Mapped[Optional[str]] = mapped_column(String, unique=True, index=True, nullable=True)
    key_prefix: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    scope: Mapped[str] = mapped_column(String, default="device")  # device | admin
    user_id: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    last_used: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class Setting(Base):
    __tablename__ = "settings"
    key: Mapped[str] = mapped_column(String, primary_key=True)
    value: Mapped[Any] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class WebhookConfig(Base):
    __tablename__ = "webhook_configs"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String)
    url: Mapped[str] = mapped_column(String)
    trigger_alert_levels: Mapped[Any] = mapped_column(JSON)
    auth_header: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
