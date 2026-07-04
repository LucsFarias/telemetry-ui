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

SSL Game-Controller  ──UDP multicast (Referee proto, 224.5.23.1:10003)──▶
  collector (gc receiver → protobuf decode → gc registry) ──/stream──▶

telemetry-ui ──UDP multicast (WrapperMessage.command, 224.0.1.99:19901)──▶ robot
  (only when GAME OFF; ~30 Hz per active id; auto-stop after 500 ms silence)

collector → recorder ──.rlog file (ssl-go-tools format)──▶ logs/
replay engine ──.rlog file──▶ same registries → SSE
```

Four pages (client-side routing):
- **`/` Overview** — fixed 4×4 grid of robot cards.
- **`/robot/:id` Detail** — hero identity (in TopBar) + stat tiles, per-motor
  line charts, warnings panel, **SSL-Vision field view**, and a **manual
  keyboard control panel** (arrows for vx/vy, `<`/`>` for w, Space to arm,
  C=charge, D=dribbler, Z=kick, X=chip, kick-strength slider). Whole page fits
  in one viewport.
- **`/log` Recordings** — start/stop recording every packet stream to a `.rlog`
  file (ssl-go-tools compatible), browse past recordings, download / delete /
  **replay**.
- **`/settings` Settings** — thresholds, scales, network endpoints, robot names.

A persistent left **rail** lists every robot (pattern + id, colored by status)
plus Home / Recordings / Settings shortcuts. A fixed **TopBar** appears on every
page with:
- the current page's title + subtitle on the left,
- an **SSL Game-Controller readout** in the middle (score, stage, command,
  time-left),
- a **REC pill** (while recording), page-specific actions, and a global
  **GAME ON/OFF toggle** on the right. GAME ON greys out the control panel
  and the backend refuses to forward any Speed command — safe to leave on
  during a real match.

When a recording is being replayed, a **playback bar** appears just below the
TopBar with play/pause, ±5s jump, scrubbable timeline, and speed selector
(0.25× → 8×).

The SSL protocol `.proto` files under `proto/vision/` and `proto/gc/` are
vendored from
[RoboCup-SSL/ssl-vision-client](https://github.com/RoboCup-SSL/ssl-vision-client)
so this project has **no runtime dependency** on ssl-vision-client,
ssl-game-controller, or ssl-go-tools — telemetry-ui speaks all four wire
protocols itself and writes/reads the standard SSL log format.

## Requirements
- Node 18+ (uses `dgram`, built-in `fetch` not needed). Tested on Node 25.
- For test data: Python 3 with the repo's `telemetry_monitor` (protobuf installed).

## Run it

### First-time setup / rebuild
Install dependencies and build the React app when you have internet:
```bash
cd telemetry-ui
npm install
npm run install:web
npm run build:web
```

### Offline/local-network serve — recommended for games
Serves the already-built UI + API on **one port** without running `npm install`
or reaching the internet:
```bash
cd telemetry-ui
npm run serve        # http://localhost:8080
```
Open **http://localhost:8080**.

`npm start` is an alias for `npm run serve`.

### Dev (hot reload, two ports)
Runs the backend (with watch) and the Vite dev server together:
```bash
cd telemetry-ui
npm install
npm run install:web
npm run dev          # api on :8080, UI on http://localhost:5173 (proxies to :8080)
```
Open **http://localhost:5173**.

### Generate test data (no hardware)
```bash
# from repo root, with the telemetry_monitor venv active
python telemetry_monitor/test/fake_robot.py --robots 16 --hz 10
# scenarios: normal | bateria_critica | sobrecorrente | alta_velocidade | caos
python telemetry_monitor/test/fake_robot.py --robots 8 --scenario caos --hz 10

# to also exercise the field view + game-controller bar, run these in parallel:
python telemetry_monitor/test/fake_vision.py --robots 6 --hz 30
python telemetry_monitor/test/fake_gc.py --hz 2
```

### Console monitor (no browser)
```bash
npm run monitor      # prints the live telemetry table in the terminal
```

## Ports
| Port  | What |
|-------|------|
| 19903 | UDP multicast in — telemetry (Feedback proto, `224.0.1.99`) |
| 10006 | UDP multicast in — SSL-Vision (`224.5.23.2:10006`) |
| 10003 | UDP multicast in — SSL Game-Controller (`224.5.23.1:10003`) |
| 19901 | UDP multicast out — control (WrapperMessage.command → raspberry pi) |
| 8080  | HTTP + SSE (API and, in prod, the UI) |
| 5173  | Vite dev server (dev only) |

> macOS note: only one process can bind each UDP port at a time. Stop other
> listeners before starting. All four multicast endpoints are also editable
> live from **Settings → Network**; the backend re-binds without restarting.

## HTTP API
### State + config
- `GET /api/state` — one-shot JSON snapshot of every robot + field + GC +
  recording/replay status.
- `GET /api/config` — thresholds, scales, robot names, `gameOn` flag, and
  every network endpoint. The UI colors itself from this.
- `POST /api/config` — updates persisted settings. Multicast endpoint changes
  apply live (backend re-binds). `gameOn` toggle: while true the backend
  refuses to forward any Speed command (safe to leave on during matches).
- `GET /stream` — Server-Sent Events: a JSON snapshot pushed at `PUSH_HZ` (10 Hz).

### Control (manual drive)
- `POST /api/control` — manual-drive one robot. Body
  `{id, vx, vy, w, active?, charge?, dribbler?, kickStrength?, front?, chip?}`.
  Backend keeps last-set values per robot and re-emits at 30 Hz on
  `224.0.1.99:19901` as `WrapperMessage{command:{speed:[Speed{...}]}}` (matches
  `ssl-embedded/python/scripts/test.py`). `front`/`chip` are one-shot pulses.
  Not-refreshed-in-500ms → auto-drop (fail-safe stop).
- `DELETE /api/control` — stop all robots.

### Recording (`.rlog` files, ssl-go-tools compatible)
- `POST /api/log/start` — body `{name?}`. Starts writing every incoming
  telemetry/vision/referee packet to `logs/<iso>_<name>.rlog`.
- `POST /api/log/stop` — closes the current file.
- `GET  /api/log/status`, `GET /api/log/list`,
  `GET /api/log/download/:id`, `DELETE /api/log/:id`

### Replay
- `POST /api/replay/load` — body `{id, name?, autoplay?=true}`. Suspends the
  live pipeline and drives the same registries from the recorded packets.
- `POST /api/replay/unload` — return to live.
- `POST /api/replay/play`, `POST /api/replay/pause`,
  `POST /api/replay/seek` `{ms}`, `POST /api/replay/speed` `{speed}` (0.25..8),
  `GET /api/replay/status`.

- `GET /` — the React UI (built) or a tiny dev probe page if `web/dist` isn't built.

## Layout
```
telemetry-ui/
├── proto/
│   ├── SSLMessage.proto            # robot Feedback + Speed + WrapperMessage
│   ├── vision/                     # vendored SSL-Vision protos
│   │   ├── ssl_vision_wrapper.proto
│   │   ├── ssl_vision_detection.proto
│   │   └── ssl_vision_geometry.proto
│   └── gc/                         # vendored SSL Game-Controller referee protos
│       ├── ssl_gc_referee_message.proto
│       ├── ssl_gc_common.proto
│       ├── ssl_gc_geometry.proto
│       └── ssl_gc_game_event.proto
├── src/                            # Node/TS backend
│   ├── config.ts   types.ts   proto.ts   visionProto.ts   gcProto.ts
│   ├── parser.ts   alerts.ts   receiver.ts   registry.ts
│   ├── field.ts   gc.ts
│   ├── sender.ts                          # outbound WrapperMessage.command
│   ├── recorder.ts   replay.ts             # ssl-go-tools compatible .rlog
│   ├── collector.ts   serialize.ts   settings.ts
│   ├── server.ts   (npm run serve / start)
│   └── monitor.ts  (npm run monitor)
├── logs/                           # recorded .rlog files (gitignored)
└── web/                            # React (Vite) frontend
    ├── public/standard2010_16.png   # SSL team patterns sprite (4x4, cropped)
    └── src/
        ├── main.jsx  AppShell.jsx  RobotRail.jsx
        ├── TelemetryProvider.jsx  PageHeaderContext.jsx
        ├── TopBar.jsx  GameControllerBar.jsx  ReplayBar.jsx
        ├── Overview.jsx  RobotCard.jsx  Bar.jsx  RobotPattern.jsx
        ├── RobotDetail.jsx  StatTile.jsx  Sparkline.jsx
        ├── MotorChartCard.jsx  LineChart.jsx  FieldView.jsx
        ├── ControlPanel.jsx                    # keyboard driving
        ├── Log.jsx                             # recordings + replay page
        ├── Settings.jsx
        └── colors.js  defaults.js  status.js  styles.css
```

## Notes
- **Robot IDs are 0-based (#0–#15)** to match SSL convention and the pattern sprite
  order. `fake_robot.py` is also 0-based.
- Cards are **fixed-size**: the alert list scrolls inside, so a card never resizes.
- **GAME lock**: flipping the top-bar GAME toggle to ON greys the control panel
  and stops the backend from forwarding any Speed command until it's flipped off
  again. Use during matches so a mis-click can't move a robot.
- **Recording** streams every incoming vision + referee + telemetry packet to
  disk in the `SSL_LOG_FILE` binary format used by
  [ssl-go-tools](https://github.com/RoboCup-SSL/ssl-go-tools). Vision and
  referee records are readable by ssl-go-tools directly; the extra Feedback
  record type (4) is telemetry-ui-specific and is silently skipped by ssl-go-tools.
