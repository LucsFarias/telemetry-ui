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
npm run install:web
npm run dev        # http://localhost:5173
```

No robots? Send fake data (from the repository root):

```bash
python telemetry_monitor/test/fake_robot.py --robots 16 --hz 10
python telemetry_monitor/test/fake_vision.py --robots 6 --hz 30
python telemetry_monitor/test/fake_gc.py --hz 2
```

`npm run serve` runs API + built UI in one process on http://localhost:8080.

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

One machine runs telemetry-ui; everyone else opens `http://<host-ip>:8080` (the address is printed at start and shown in the top bar). The host needs the field cable and the robot Wi-Fi; pick each interface in **Settings → Network**.

First, copy `.env.example` to `.env` and set `TELEMETRY_TOKEN` (the team password).

**Linux (Docker):**

```bash
docker compose -f telemetry-ui/compose.live.yml up -d --build
```

**Windows** (Docker Desktop does not pass multicast, so run Node directly):

```powershell
powershell -ExecutionPolicy Bypass -File telemetry-ui\scripts\start-live.ps1
```

Mark the team Wi-Fi as a **Private** network, or other devices cannot connect.

To control robots from the UI, click **🔒 LOCKED** in the top bar and enter the password. Watching needs no password.

## Offline analyzer

Read-only log viewer: no multicast, no robot commands.

```bash
docker compose -f telemetry-ui/compose.yml up -d --build   # http://<host>:8090
```

Put `.rlog` files in `telemetry-ui/logs/recordings/` or upload official logs with **Import SSL log**.

> [!WARNING]
> The offline analyzer has no authentication. Expose it only on a trusted network or behind a VPN/proxy.

## More

Architecture, log format, replay internals, API, environment variables and contributing rules: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
