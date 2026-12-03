# telemetry-ui

Live browser dashboard for RoboCIn SSL: robot feedback, SSL-Vision and the Game Controller on one screen, plus manual control, movement tests, recording and replay.

<!-- TODO: add a screenshot of the match view, e.g. ![Match view](docs/match-view.png) -->

## Features

- **Live view:** field with robots and ball, battery, capacitor, motors, IMU, odometry, alerts and full Game Controller state.
- **Manual control:** drive one robot from the browser at 100 Hz; it stops if the browser goes quiet.
- **Movement tests:** run motion profiles and compare commanded × real metrics against a per-robot baseline.
- **Record & replay:** everything goes into one `.rlog`; replay uses the same UI, with seek and speed control.
- **Official logs:** import tournament `.log.gz`, export to SSL LogPlayer / ssl-go-tools.
- **Safe by default:** GAME ON and replay lock robot control; an optional team password protects state changes.

## Quick start

```bash
cd telemetry-ui
npm install
npm run dev        # http://localhost:5173 (backend on :8080)
```

No robots? Send fake data (needs `pip install -r tools/requirements.txt`):

```bash
python tools/fake_robot.py --robots 16 --hz 10
python tools/fake_vision.py --robots 6 --hz 30
python tools/fake_gc.py --hz 2
```

To run API + UI in one process, as in production, on http://localhost:8080:

```bash
npm run build      # frontend/dist + build/server.mjs
npm start
```

## Project layout

| Path | What |
|---|---|
| `electron/` | Desktop app: splash, starts the bundled server, update window |
| `backend/` | Node/TypeScript server (entry point: `backend/api/server.ts`) |
| `backend/api/` | HTTP API, SSE stream, auth, JSON serialization |
| `backend/benchmark/` | Movement tests: runner, metrics, baselines |
| `backend/config/` | Constants, `.env`, disk paths, runtime mode, settings |
| `backend/connection/` | Multicast receivers, Pi monitor, robot table |
| `backend/controllers/` | Robot command sender |
| `backend/core/` | Live state: robots, field, Game Controller, alerts, command log |
| `backend/logs/` | Recording (`.rlog`) and replay |
| `backend/proto/` | Protobuf loading and packet parsing |
| `frontend/` | React UI (Vite) |
| `frontend/src/components/` | Generic UI pieces: charts, tiles |
| `frontend/src/context/` | React context providers (telemetry stream, page header) |
| `frontend/src/features/` | Feature blocks: field, replay, robot, benchmark |
| `frontend/src/layout/` | App shell, top bar, robot rail |
| `frontend/src/lib/` | API client and helpers |
| `frontend/src/pages/` | One file per route |
| `proto/` | Protobuf definitions |
| `scripts/` | Build and start-up scripts |
| `tools/` | Python fake data emitters |

| Script | Does |
|---|---|
| `npm run dev` | Backend (watch) + Vite dev server |
| `npm run build` | Builds the frontend and bundles the backend |
| `npm start` | Runs the bundled server (`build/server.mjs`) |
| `npm run serve` | Runs the backend from source with `tsx`, serving `frontend/dist` |
| `npm run typecheck` | Type-checks the backend |
| `npm run desktop` | Builds and opens the desktop app (Electron) |
| `npm run dist:win` | Builds the Windows installer into `release/` |
| `npm run dist:linux` | Builds the AppImage and `.deb` into `release/` (run on Linux) |

## Desktop app

Teammates who only use the telemetry download it from the [Releases](https://github.com/LucsFarias/telemetry-ui/releases) page: no Node, npm or clone needed.

- **Windows:** `RoboCIn-Telemetry-Setup-x.y.z.exe`, an installer.
- **Linux:** `RoboCIn-Telemetry-x.y.z-x86_64.AppImage` (make it executable and run it; Ubuntu 22.04+ needs `sudo apt install libfuse2`, or `libfuse2t64` on 24.04) or the `.deb`.

The app opens a splash while the server starts, keeps settings and logs in its data folder and, when a newer release is published, shows its notes and offers to update (with the `.deb`, Linux asks for the admin password to install it).

To release a version:

1. `npm version 0.1.0` (or `0.1.0-beta.1` for a beta): sets the version, commits and tags `v0.1.0`.
2. `git push --follow-tags`: pushes the commit and the tag.
3. The **Release desktop app** workflow builds the Windows and Linux packages and uploads them to a draft release. Wait until it is green.
4. Write the release notes on that draft and publish it. Installed apps pick it up on their next start.

The installer is not code-signed, so Windows SmartScreen warns on first install (**More info → Run anyway**).

## Pages

| Route | Page |
|---|---|
| `/` | Match view: field, robot list, Game Controller |
| `/robot/:id` | Robot detail: stats, charts, manual control |
| `/analysis` | Motor telemetry for several robots |
| `/testing` | Movement tests and metrics |
| `/log` | Recordings: replay, trim, export, delete |
| `/settings` | Thresholds, network, team, robot names |

## Match day

One machine runs the desktop app (see [Desktop app](#desktop-app)); everyone else opens `http://<host-ip>:8080` (the address is shown in the top bar under **SHARE**). The host needs the field cable and the robot Wi-Fi; pick each interface in **Settings → Network**.

To set the team password, put `TELEMETRY_TOKEN=...` in a `.env` file in the app's data folder (`%APPDATA%\RoboCIn Telemetry` on Windows, `~/.config/RoboCIn Telemetry` on Linux) and restart the app.

Mark the team Wi-Fi as a **Private** network, or other devices cannot connect.

To control robots from the UI, click **🔒 LOCKED** in the top bar and enter the password. Watching needs no password.

## Offline analyzer

Read-only log viewer: no multicast, no robot commands.

```bash
docker compose -f compose.yml up -d --build   # http://<host>:8090
```

Put `.rlog` files in `logs/recordings/` or upload official logs with **Import SSL log**.

> [!WARNING]
> The offline analyzer has no authentication. Expose it only on a trusted network or behind a VPN/proxy.
