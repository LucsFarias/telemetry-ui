# telemetry-ui

Self-contained **Node + TypeScript** monitor and **React** web UI for SSL robot
telemetry. It listens to the same UDP multicast `Feedback` protobuf packets as the
Python `telemetry_monitor`, decodes them, evaluates alerts, and shows up to **16 robots**
live in the browser. It also joins the standard SSL-Vision multicast group to
render a live top-down **field view** on the per-robot page.

```
robot / fake_robot ──UDP multicast (raw Feedback proto, 224.0.1.99:19903)──▶
  collector (receiver → protobuf decode → alerts → registry)
    └─ HTTP + SSE server (:8080)  ──/stream JSON @10Hz──▶  React app

SSL-Vision  ──UDP multicast (SSL_WrapperPacket proto, 224.5.23.2:10006)──▶
  collector (vision receiver → protobuf decode → field registry) ──/stream──▶
```

Two pages (client-side routing):
- **`/` Overview** — fixed 4×4 grid of robot cards.
- **`/robot/:id` Detail** — enlarged pattern, stat tiles (with sparklines), live
  per-motor line charts (current/desired speed, speed error, current, pwm), a
  reduced **field view** from SSL-Vision showing every detected robot
  (blue & yellow) + ball with the currently selected robot highlighted, and a
  **manual control panel** with keyboard driving (arrows for vx/vy, `<`/`>`
  for w, Space to arm/disarm — see below). Whole page fits in one viewport.
A persistent left **rail** lists every robot (pattern + id, colored by status) for
one-click navigation.

The SSL-Vision `.proto` files under `proto/vision/` are vendored from
[RoboCup-SSL/ssl-vision-client](https://github.com/RoboCup-SSL/ssl-vision-client)
so this project has **no runtime dependency** on ssl-vision-client — telemetry-ui
speaks the wire protocol itself. If no vision packets arrive, the field view
simply says "waiting for SSL-Vision…" and the rest of the UI is unaffected.

## Requirements
- Node 18+ (uses `dgram`, built-in `fetch` not needed). Tested on Node 25.
- For test data: Python 3 with the repo's `telemetry_monitor` (protobuf installed).

## Run it

### One command (production single-process) — recommended
Builds the React app and serves everything from the Node server on **one port**:
```bash
cd telemetry-ui
npm install
npm start            # builds web/ then serves UI + API on http://localhost:8080
```
Open **http://localhost:8080**.

### Dev (hot reload, two ports)
Runs the backend (with watch) and the Vite dev server together:
```bash
cd telemetry-ui
npm install
npm run dev          # api on :8080, UI on http://localhost:5173 (proxies to :8080)
```
Open **http://localhost:5173**.

### Generate test data (no hardware)
```bash
# from repo root, with the telemetry_monitor venv active
python telemetry_monitor/test/fake_robot.py --robots 16 --hz 10
# scenarios: normal | bateria_critica | sobrecorrente | alta_velocidade | caos
python telemetry_monitor/test/fake_robot.py --robots 8 --scenario caos --hz 10

# to also exercise the field view, run the fake SSL-Vision emitter in parallel:
python telemetry_monitor/test/fake_vision.py --robots 6 --hz 30
```

### Console monitor (no browser)
```bash
npm run monitor      # prints the live telemetry table in the terminal
```

## Ports
| Port  | What |
|-------|------|
| 19903 | UDP multicast in (telemetry) |
| 19901 | UDP multicast out (control — WrapperMessage.command → the raspberry pi) |
| 10006 | UDP multicast in (SSL-Vision, standard `224.5.23.2:10006`) |
| 8080  | HTTP + SSE (API and, in prod, the UI) |
| 5173  | Vite dev server (dev only) |

> macOS note: only one process can bind each UDP port at a time (19903 for
> telemetry, 10006 for vision). Stop other listeners before starting.

## HTTP API
- `GET /api/state` — one-shot JSON snapshot of all robots.
- `GET /api/config` — thresholds + multicast info (the UI colors itself from this).
- `GET /stream` — Server-Sent Events: a JSON snapshot pushed at `PUSH_HZ` (10 Hz).
- `POST /api/control` — manual-drive one robot. Body `{id, vx, vy, w, active?}`
  (m/s, m/s, rad/s). The backend keeps the last-set velocity per robot and
  re-emits it as `WrapperMessage{command:{speed:[Speed{...}]}}` on
  `224.0.1.99:19901` at 30 Hz (matches `ssl-embedded/python/scripts/test.py`).
  A command not refreshed in 500 ms is auto-dropped (fail-safe stop).
- `DELETE /api/control` — stop **all** robots (clears every active command).
- `GET /` — the React UI (built) or a tiny dev probe page if `web/dist` isn't built.

## Layout
```
telemetry-ui/
├── proto/
│   ├── SSLMessage.proto            # robot Feedback proto (source of truth)
│   └── vision/                     # vendored SSL-Vision protos (from
│       ├── ssl_vision_wrapper.proto        #   RoboCup-SSL/ssl-vision-client)
│       ├── ssl_vision_detection.proto
│       └── ssl_vision_geometry.proto
├── src/                            # Node/TS backend
│   ├── config.ts   types.ts   proto.ts   visionProto.ts
│   ├── parser.ts   alerts.ts   receiver.ts   registry.ts   field.ts
│   ├── sender.ts                          # outbound WrapperMessage.command
│   ├── collector.ts   serialize.ts   settings.ts
│   ├── server.ts   (npm run serve / start)
│   └── monitor.ts  (npm run monitor)
└── web/                            # React (Vite) frontend
    ├── public/standard2010_16.png   # SSL team patterns sprite (4x4, cropped)
    └── src/
        ├── main.jsx  AppShell.jsx  RobotRail.jsx  TelemetryProvider.jsx
        ├── Overview.jsx  RobotCard.jsx  Bar.jsx  RobotPattern.jsx
        ├── RobotDetail.jsx  StatTile.jsx  Sparkline.jsx
        ├── MotorChartCard.jsx  LineChart.jsx  FieldView.jsx
        ├── ControlPanel.jsx                    # keyboard driving
        ├── Settings.jsx
        └── colors.js  defaults.js  status.js  styles.css
```

## Notes
- **Robot IDs are 0-based (#0–#15)** to match SSL convention and the pattern sprite
  order. The test emitter `fake_robot.py` is **1-based**, so `--robots 16` lights up
  cards #1–#15 and leaves #0 empty (real robots use 0–15).
- Cards are **fixed-size**: the alert list scrolls inside, so a card never resizes as
  data/alerts change.
