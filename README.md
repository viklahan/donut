# Donut — edge camera analytics

A Jetson pulls frames from cameras, runs YOLO11n (TensorRT) locally, and posts results to a FastAPI + Postgres backend. A React dashboard shows cameras, detections and alerts.

```
cameras (HLS/RTSP) ──► edge/  (YOLO on Jetson GPU, colour + rules, thumbnails, training frames)
                         │  X-API-Key (device key)
                         ▼
                      backend/  FastAPI /api/v1  ──► PostgreSQL
                         ▲
                         │  session cookie (user login)
                      camera-dashboard/  React
```

## Layout

| Path | What |
|---|---|
| `backend/app/` | API: `models`, `schemas`, `services` (business logic), `routers/`, `security` (auth), `db` (engine + migrations) |
| `backend/manage.py` | Admin CLI: users and API keys |
| `edge/donut_edge/` | Analyzer: `capture`, `detector`, `colors`, `rules` (alert logic), `storage`, `runner` (loop) |
| `edge_analyzer.py`, `backend/main.py` | Entry points the systemd units call |
| `camera-dashboard/` | React dashboard |
| `deploy/` | systemd units + `install.sh` |
| `tools/` | `discover.py` (ONVIF/LAN discovery), `donut.py` (status CLI), `fetch-fresno-streams.js` |
| `docs/jetson-setup.md` | Jetson / JetPack / TensorRT setup guide |

## Auth

* **People** sign in on the dashboard (email + password, scrypt-hashed). The session is an httpOnly cookie, so no secret ever ships in the JS bundle.
* **Machines** use `X-API-Key`. Only a sha256 hash is stored. `device` keys can read cameras/settings and post detections/status; `admin` keys can also change things.

```bash
cd backend
../backend-venv/bin/python manage.py create-user you@example.com
../backend-venv/bin/python manage.py set-password you@example.com
../backend-venv/bin/python manage.py create-key edge-site2            # printed once
../backend-venv/bin/python manage.py list-keys
../backend-venv/bin/python manage.py revoke-key dn_xxxxx
```

## API (v1)

Interactive docs: `http://<host>:8000/api/docs`

| | |
|---|---|
| `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` | session auth |
| `GET/POST /cameras`, `GET/PATCH/DELETE /cameras/{id}` | `status` = online / offline / error / inactive |
| `POST /cameras/{id}/status` | edge reports capture failures |
| `POST /cameras/probe`, `GET /cameras/{id}/probe` | liveness check before/after adding: `{stream_url, thumb_url?, refresh?}` → `verdict` live / stale / offline + stream & snapshot details (cached 30 s) |
| `GET/POST /detections`, `PATCH /detections/{id}` | filters `flagged`, `reviewed`, `hours`; PATCH `confirmed` / `is_false_alarm` / `corrected_objects` (each marks it reviewed) |
| `GET /alerts`, `POST /alerts/{id}/acknowledge`, `POST /alerts/{id}/resolve` | repeats within 10 min fold into one alert (`occurrences`) |
| `POST /alerts/resolve-stale` | `{older_than_hours}`: close alerts that haven't fired again since |
| `GET/PATCH /settings`, `POST /settings/trigger` | analyzer interval/thresholds/pause; trigger = run now |
| `GET /stats`, `GET /stats/series` | totals (incl. `reviewed` / `confirmed` for model accuracy) and time-bucketed volume / vehicle counts |
| `GET /frames/{name}` | annotated thumbnails (auth required) |

All timestamps are UTC ISO-8601 with a trailing `Z`.

## Dashboard

`camera-dashboard/src`: `App.js` (sign-in gate, top nav, 10 s polling), `views/` (Overview, Live wall, Alerts, Review, Cameras), `components/` (TrafficChart, ReviewCard, SettingsPanel), `util.js`. Tabs are hash routes (`#/wall` etc.), so a wall display can bookmark `/#/wall`.

The **Review** tab is the data flywheel: every confirm / false-alarm / relabel is stored on the detection (`reviewed_at`, `is_false_alarm`, `corrected_objects`) next to the saved frame.

## Running

Services are managed by systemd (`donut-api`, `donut-analyzer`, `donut-dashboard`). Logs: `journalctl -u donut-analyzer -f`.

* Dev dashboard: `http://<host>:3005`. It proxies `/api` to :8000, see `"proxy"` in `package.json`.
* Production: `sudo deploy/install.sh` builds the dashboard, has the API serve it on :8000, and retires the dev-server unit.

The edge analyses **every active camera** (`is_active`) at the configured interval, captures in parallel, and backs off failing streams (10s → 5 min). Pin it to specific cameras with `DONUT_CAMERA_IDS`.

## Tests

```bash
cd backend && ../backend-venv/bin/python -m pytest -q     # API (SQLite)
cd edge    && ../camera-edge/bin/python -m pytest -q      # rules, colours, storage
```

## Config

See `.env.example`. `.env` is git-ignored and must stay `chmod 600`.

## Migrations

`backend/app/db.py` creates new tables and runs numbered migrations once each (tracked in `schema_migrations`). To add one, append a function to `MIGRATIONS`. Before moving to a managed cloud database, switch to Alembic.
