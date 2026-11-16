# telemetry-ui

`telemetry-ui` is the Node/TypeScript + React operations console for RoboCIn SSL telemetry. It ingests robot feedback, SSL-Vision, and SSL Game Controller packets; serves a browser UI over HTTP/SSE; sends manual/test robot commands; records everything to `.rlog`; and replays logs into the same UI state.

## Architecture at a glance

```text
Robots / test fakes
  └─ UDP 224.0.1.99:19903 raw ssl.Feedback
       receiver.ts → parser.ts → alerts.ts → registry.ts

SSL-Vision
  └─ UDP 224.5.23.2:10006 SSL_WrapperPacket
       receiver.ts → visionProto.ts → field.ts

SSL Game Controller
  └─ UDP 224.5.23.1:10003 Referee
       receiver.ts → gcProto.ts → gc.ts

Browser UI
  └─ GET /stream SSE @ PUSH_HZ (10 Hz): latest state + every feedback sample since the last frame
       server.ts → serialize.ts → TelemetryProvider.jsx

Manual/testing commands
  └─ POST /api/control → sender.ts
       UDP 224.0.1.99:19901 WrapperMessage.command @ CONTROL_SEND_HZ (100 Hz)

External robot commands
  └─ UDP 224.0.1.99:19901 WrapperMessage.command
       receiver.ts → recorder.ts (self-loopback packets are deduplicated)

Recording
  └─ recorder.ts writes .rlog records:
       1 vision, 2 referee, 4 feedback, 5 command

Replay
  └─ replay.ts reads .rlog → same registries → same SSE/UI
```

`collector.ts` is the backend composition root. It owns the robot, field, GC, command sender, recorder, replay broadcaster, and replay engine. Keep cross-stream wiring there instead of scattering it through route handlers.

## Frontend pages

The React app is in `web/src` and uses client-side routing:

| Route | Purpose |
|---|---|
| `/` and `/game` | Match view: field, robot list, GC details comparison, latest GC events. |
| `/robot/:id` | Per-robot detail: stat tiles (incl. odometry pose, IMU, feedback period), body speed target × measured, odometry path vs integrated target (Reset before a test), motor charts, warnings, field highlight, manual control panel. |
| `/analysis` | Multi-robot motor telemetry charts. |
| `/testing` | Movement tests with commanded × real metrics. Built-in profiles (rest, forward_back, spin, square) or Import/Export of profiles as JSON; `Speed ×` scales speeds and divides durations (same path size); repetitions pause for the robot to be put back; optional 100 Hz feedback. The backend runs each test into its own log and the page shows the report and a mean ± sd session table; past runs can be loaded, saved as the robot's baseline and compared against it (Δ colored). Vision of the robot (team color from settings) is used when recorded. `/testing?log=<id>` (Log page → Metrics) reports any recording. |
| `/log` | Recording list, replay, trim/recover/export/download/delete. |
| `/settings` | Thresholds, scales, network endpoints, team mode, robot names. |

Shared shell components:

- `AppShell.jsx` lays out the fixed left rail and top bar.
- `RobotRail.jsx` holds navigation and robot status links.
- `TopBar.jsx` holds the GC readout, team color, fleet summary, recording pill, page actions, and GAME toggle.
- `TelemetryProvider.jsx` owns the single SSE connection and shared client state.
- `PageHeaderContext.jsx` lets pages set titles/right-side actions. TopBar intentionally does not render subtitles.

## Backend modules

| Module | Responsibility |
|---|---|
| `server.ts` | HTTP routing, static UI serving, SSE stream, APIs. No framework. |
| `collector.ts` | Long-lived pipeline orchestration and replay/live mode switching. |
| `receiver.ts` | UDP multicast socket binding and interface resolution. |
| `proto.ts`, `visionProto.ts`, `gcProto.ts` | Vendored protobuf loading with `keepCase` where needed. |
| `parser.ts` | Robot feedback protobuf → `RobotSnapshot`. Normalizes capacitor `0..1` to percent. The firmware stops charging at 75 % (`MAX_CHARGE`) and kicks from 65 % (`DEFAULT_MIN_CHARGE`): the UI shows ≥ `kickReady` (65) as ready/green and alerts only at ≥ `capacitorOver` (80, charge cut-off failed). |
| `alerts.ts` | Robot alert evaluation from thresholds. |
| `registry.ts` | Robot freshness and robot state, plus the per-robot sample ring that feeds full-rate chart history over SSE. |
| `commandLog.ts` | Display-only last command per robot (this UI, other PCs, replayed type-5 records); never sends anything. |
| `field.ts` | SSL-Vision geometry/ball/robot registry with freshness expiry. Replay passes replay-time here. Also estimates each robot's velocity and acceleration from consecutive sightings (vision `t_capture`, exponential filter, 150/250 ms), drawn as arrows in the field view (white = velocity, orange = acceleration), live and in replay. |
| `gc.ts` | Game Controller state, team cards/timers/fouls, action timer, and game events. |
| `sender.ts` | Outbound command sender at `CONTROL_SEND_HZ = 100`, with stale command fail-safe. |
| `recorder.ts` | `.rlog` writer/list/rename/trim/recover/export/delete. |
| `replay.ts` | `.rlog` indexer/player into registries. |
| `replayBroadcast.ts` | Optional replay re-broadcast to multicast endpoints. |
| `settings.ts` | Mutable `settings.json` persistence and live network rebind detection. |
| `testRunner.ts` | Backend movement test runner: 1 s zero warm-up, steps, 1 s recorded zero tail, 300 ms of zeros on stop, own recording + sidecar. Locked by GAME ON / replay. |
| `testLog.ts` | `.rlog` → metrics rows for one robot (one feedback packet per row, with the command in effect); test sidecars in `logs/tests/<id>.json` with exact step start times. |
| `metrics.ts` | Commanded × real metrics, definitions in ssl-embedded `docs/metrics.md` (levels 0–3 + IMU) plus level 3 with SSL-Vision: command × vision, odometry × vision (distance/rotation scale), real speed × wheels (slip) and yaw, with the vision delay estimated from the motion profile. `GET /api/log/metrics-csv/:id` exports the rows as CSV for offline analysis. |
| `baseline.ts` | Per-robot baselines (`logs/baselines/robot-<id>.json`, mean ± sd per profile × speed, saved from the Testing page) and the list of recorded test runs (`GET /api/test/runs`). |
| `serialize.ts` | Internal state → browser JSON shape. |
| `env.ts` | Loads `telemetry-ui/.env` before anything reads `process.env` (imported first by `server.ts`). |

## Network and control behavior

Defaults are in `src/config.ts` and editable in Settings:

| Stream | Default |
|---|---|
| Robot feedback in | `224.0.1.99:19903` |
| Robot command in/out | `224.0.1.99:19901` |
| SSL-Vision in | `224.5.23.2:10006` |
| Game Controller in | `224.5.23.1:10003` |
| HTTP/SSE | `localhost:8080` |
| Vite dev UI | `localhost:5173` |

Manual controls and test scripts send `POST /api/control` heartbeats. The backend stores the latest command per robot and emits `WrapperMessage.command.speed[]` at 100 Hz. Commands are dropped after `CONTROL_STALE_MS = 500` ms if the browser stops refreshing them.

Safety locks:

- `gameOn` blocks all control at `/api/control` and in `sender.ts`.
- Replay active blocks `POST /api/control` in the backend and locks the control panel in the UI so replay keyboard shortcuts do not conflict with robot control. `DELETE /api/control` remains allowed so stale commands can always be cleared.
- Testing page refuses to run when GAME is on or replay is active.

## Recording format

Recordings live under `telemetry-ui/logs/recordings/` and are gitignored. Imported official SSL logs are converted to `.rlog` and stored there with native recordings. Raw telemetry-ui `.rlog` files use `SSL_LOG_FILE` framing, but include telemetry-ui-local record types. Use **Export SSL** / `exportLogForSslLogTools()` to create `logs/ssl-logtools/<id>.log.gz` for official SSL LogPlayer / ssl-go-tools consumption.

The file header and record envelope are:

```text
Header:
  char[12] "SSL_LOG_FILE"
  int32    version = 1

Record:
  int64 timestamp_ns
  int32 type
  int32 message_size
  byte[] payload
```

Record types used by telemetry-ui:

| Type | Payload | Notes |
|---:|---|---|
| `1` | SSL-Vision `SSL_WrapperPacket` | Local `.rlog` vision type. |
| `2` | SSL Game Controller `Referee` | Local `.rlog` referee type. |
| `4` | Robot `ssl.Feedback` | telemetry-ui extension. |
| `5` | Robot `ssl.WrapperMessage.command` | telemetry-ui extension for commands observed on the configured robot control network. |

Official SSL logs and tournament exports usually contain only vision/referee and no local PC command records; telemetry-ui must continue to read those as `command = 0`.

### Supported log sources

| Source | Typical contents | Supported? | Notes |
|---|---|---:|---|
| telemetry-ui game/test `.rlog` | vision/referee/feedback/command | Yes | Native format in `logs/recordings/`. Created by Recordings or Testing `Run + record`. |
| telemetry-ui old `.rlog` | vision/referee/feedback, no command | Yes | Command count appears as `0`. |
| telemetry-ui trimmed `.rlog` | active game intervals from a telemetry-ui log | Yes | Stored in `logs/trimmed/`; original is kept in `logs/backups/`. |
| telemetry-ui backup `.rlog` | original untrimmed telemetry-ui log | Yes | Used by Recover. |
| telemetry-ui exported `.log.gz` | official SSL vision/referee records only | Yes for external tools | Created in `logs/ssl-logtools/` for SSL LogPlayer / ssl-go-tools. It intentionally drops feedback/command extensions. |
| tournament / official game logs | usually vision/referee only | Yes | Import `.log.gz` from Recordings. The converted `.rlog` is stored in `logs/recordings/`; feedback and command counts will be `0`. |

Both **Testing** logs and real **Game** logs are compatible with the same replay/list/trim/export flows as long as the file uses the SSL log envelope. The difference is which packet types are present:

- Testing and live game logs recorded from this UI include observed command records (`type = 5`) plus whatever vision/referee/feedback streams are available.
- Official tournament logs usually do **not** include robot command records and may also lack robot feedback.
- Old logs and official logs must stay readable even without command/feedback extensions.

### Command recording

telemetry-ui records commands sent by this backend through `/api/control` and the Testing page, and listens to the configured control multicast endpoint for commands sent by other computers. The default matches `ssl-unification`: `224.0.1.99:19901`.

Only valid `WrapperMessage.command` datagrams received on that multicast group/interface are recorded. Multicast loopback packets from telemetry-ui's own sender are identified by source address/port and ignored by the receiver because the sender tap already recorded them. Commands sent as unicast to another machine are not visible to telemetry-ui.

Important operations:

- `POST /api/log/start` starts recording all incoming streams plus local and externally observed command packets.
- `POST /api/log/stop` closes the file.
- `POST /api/log/trim-progress/:id` creates `logs/trimmed/<id>.rlog` and preserves the original in `logs/backups/<id>.rlog`.
- `POST /api/log/restore-backup/:id` restores the backup.
- `POST /api/log/export-ssl/:id` writes `logs/ssl-logtools/<id>.log.gz` with official vision/referee record types for SSL LogPlayer tooling.
- `POST /api/log/import-ssl` uploads an official SSL LogPlayer / ssl-log-tools `.log.gz` or raw `.log` and converts supported vision/referee records into `logs/recordings/<id>.rlog`.
- `DELETE /api/log/:id` permanently deletes matching recording/trimmed/backup/export files. The UI requires a two-click `Delete` → `Confirm delete`.

## Replay decisions

Replay suspends live packet ingestion in `collector.ts` so log state does not mix with live state. It writes decoded packets into the same registries the live pipeline uses, which keeps the UI simple.

Replay-specific details:

- Goal markers are computed when a replay is loaded from explicit `GOAL` Game Controller events, with score-increment fallback when a trimmed/imported log has score changes but no matching goal event.
- `ReplayEngine.open()` indexes records once, then lazily decodes packets during play/seek.
- `seek(ms)` resets registries and rebuilds the state at the cursor from a bounded window instead of the whole file: robot feedback/commands from the last 10 s plus each robot's last feedback before that, vision from the freshness window plus the last geometry packet, and the last Referee packet (each one carries the full GC state). The per-log index of referee/geometry/per-robot feedback records is built on the first seek by wire-level field scans (no decode). The result matches a full rebuild; seek cost no longer grows with log length.
- Field freshness uses replay time, not wall time, so one-frame false SSL-Vision detections expire correctly while paused or replaying at speed.
- Robot, GC and command registries take an injected clock: replay passes the recording time (ms into the log) for ingest and view, so ages and online/offline follow the recording (paused replay holds naturally; after a seek a robot that went silent earlier shows offline; 0.25× / 8× ages are correct). Live uses `performance.now()`.
- `ReplayStatus.epoch` is bumped on open/seek/stop. Clients restart their chart history when it changes so two moments of the recording never mix. `ReplayStatus.startedAtMs` is the wall-clock start of the recording (ReplayBar time tooltip).
- Paused `currentMs` is the position set by pause/seek (not the next packet's timestamp), so seeking into a gap reports the requested position.
- Command records (`type = 5`) are never re-sent to robots and never touch `sender.ts`. They feed the display-only `commandLog.ts` (last command per robot, stale after 500 ms), exactly like live commands from this UI (sender tap) and from other computers (control receiver). The UI shows it as `robot.command` (Robot detail Command tile, Body speed command line) and each history sample carries the command in effect when that feedback arrived.
- `collector.loadReplay()` clears active commands before replay starts so old live/test commands cannot leak into replay.
- `replayBroadcast.ts` is the multicast re-broadcast side of replay; check it whenever changing playback, paused keepalive, or replay endpoints.

## UI performance decisions

- `TelemetryProvider` owns one SSE connection for the whole app.
- Live histories are refs (`historyRef`) so charts can read rolling data without duplicating SSE streams.
- History is full-rate: `registry.ts` keeps a per-robot ring of samples with a global sequence number and each SSE client receives every sample newer than its last frame (`state.samples`, at most 100 per robot per frame, evenly thinned beyond that). `TelemetryProvider` keeps the last 30 s per robot; charts pick time windows (`recentHistory`) instead of sample counts, and `PlotlyChart` thins each series to ~600 points with min/max buckets so spikes survive. `/stream?samples=0` opts out (latest state only, ~10 Hz history fallback). Cost: ~1 KB per feedback packet per viewer (≈100 KB/s per robot at 100 Hz).
- Plotly charts use `Plotly.react` and only purge on unmount/no-data; do not purge every tick.
- Control panel is memoized and receives explicit lock props instead of subscribing directly to the hot telemetry context.

## Live on the team network

One machine runs telemetry-ui live; everyone else just opens `http://<host-ip>:8080` in a browser (laptop or phone). The host prints the addresses at start, and the top bar shows them under **SHARE** / **LOCKED**.

The host needs the field cable (SSL-Vision / Game Controller) and the robot Wi-Fi. After starting, set the interfaces in **Settings → Network**: the cable for Vision / Game Controller, the Wi-Fi for Telemetry / Control.

### Team password

Set `TELEMETRY_TOKEN` (in `telemetry-ui/.env`, see `.env.example`). With it, every request that changes state (anything but GET on `/api/*`: robot control, GAME ON, team color, replay, recordings, tests, settings, network rescan/ping) needs the `X-Telemetry-Token` header. Watching (`/stream`, `/api/state`, log list, downloads) stays open. In the UI, click **🔒 LOCKED** in the top bar and enter the password once per device; the control panel stays locked until then. `GET /api/auth` reports `{required, ok}`.

Without `TELEMETRY_TOKEN` nothing is checked (local dev), and the server warns at start in live mode. CORS is off by default (the UI is same-origin, Vite proxies `/api` in dev); `TELEMETRY_CORS_ANY=1` re-enables `*` for external tools.

### Linux host (Docker)

```bash
cp telemetry-ui/.env.example telemetry-ui/.env   # set TELEMETRY_TOKEN
docker compose -f telemetry-ui/compose.live.yml up -d --build
docker compose -f telemetry-ui/compose.live.yml logs -f   # shows the share URLs
```

`compose.live.yml` uses `network_mode: host`, which multicast needs. Recordings go to `telemetry-ui/logs/`, settings to the `telemetry-ui-live-settings` volume. It restarts with the machine.

### Windows host

Docker Desktop does not pass multicast to containers, so run Node directly:

```powershell
copy telemetry-ui\.env.example telemetry-ui\.env   # set TELEMETRY_TOKEN
powershell -ExecutionPolicy Bypass -File telemetry-ui\scripts\start-live.ps1
```

The script installs dependencies if missing, rebuilds `web/dist` when `web/src` changed, offers a firewall rule for the port (Private/Domain networks, admin once) and runs `npm start`. Mark the team Wi-Fi as a **Private** network in Windows, or other devices cannot connect.

### Notes for match day

- Prefer viewers on the field cable or a separate network: each open tab gets the SSE stream at 10 Hz and should not compete with robot commands on the robot Wi-Fi.
- Replay is global: loading one pauses live for every viewer (that is why it needs the password).
- From outside the venue: install Tailscale on the host and open `http://<tailscale-ip>:8080`; no ports to open. It depends on the venue internet.

## Docker offline analyzer

The included Compose service runs telemetry-ui as a log visualizer/analyzer without joining multicast groups, sending robot commands, or allowing live recordings. Log import, replay, trim/recover, CSV/SSL export, download, rename, and delete remain available.

From the repository root:

```bash
mkdir -p telemetry-ui/logs
docker compose -f telemetry-ui/compose.yml up -d --build
```

Open `http://<ubuntu-host>:8090`. Native `.rlog` files placed in `telemetry-ui/logs/recordings/` appear in Recordings; legacy `.rlog` files at the logs root remain supported. Official SSL `.log`/`.log.gz` files can be uploaded with **Import SSL log**.

Useful commands:

```bash
docker compose -f telemetry-ui/compose.yml logs -f
docker compose -f telemetry-ui/compose.yml down

# Publish on a different host port:
TELEMETRY_UI_PORT=8091 docker compose -f telemetry-ui/compose.yml up -d
```

The logs directory is a writable host bind mount so imports, trims, exports, and deletes persist. Container settings use the `telemetry-ui-settings` named volume. The service has no built-in authentication; expose it only on a trusted network or behind an authenticated reverse proxy/VPN.

For the remote deployment, use the repository checkout on the host:

```bash
cd ~/homelab/ssl-pi
git pull --ff-only
sudo docker compose -f telemetry-ui/compose.remote.yml up -d --build
```

`compose.remote.yml` joins the existing external `proxy` network and exposes port `8090` only within that network. It does not publish the application port on the host.
Recordings are stored in `/mnt/ssl-logs` by default so the container can use network-backed storage instead of the Docker host disk. Override the host path with `TELEMETRY_LOGS_HOST_DIR` when needed.

Runtime environment variables:

| Variable | Container default | Purpose |
|---|---|---|
| `TELEMETRY_MODE` | `offline` | `offline` skips all live sockets/senders; `live` keeps normal behavior. |
| `TELEMETRY_HTTP_PORT` | `8090` | HTTP/SSE port inside the container. |
| `TELEMETRY_LOGS_DIR` | `/data/logs` | Writable recording/import/export directory. |
| `TELEMETRY_SETTINGS_PATH` | `/data/settings/settings.json` | Persistent settings file. |

## Development commands

From `telemetry-ui/`:

```bash
npm install
npm run install:web
npm run dev       # backend watch + Vite
npm run serve     # single-process API + built UI on :8080
npm run build:web
npx tsc --noEmit
```

If dependencies are missing, run `npm install` in `telemetry-ui/` and `npm run install:web` before build/type-check commands.

From repo root, fake data:

```bash
python telemetry_monitor/test/fake_robot.py --robots 16 --hz 10
python telemetry_monitor/test/fake_vision.py --robots 6 --hz 30
python telemetry_monitor/test/fake_gc.py --hz 2
```

## Useful log scripts

Use these from `telemetry-ui/`. They avoid adding ad-hoc source files for one-off analysis.

List logs with packet counts:

```bash
npx tsx -e "import { listLogs } from './src/recorder.ts'; console.table(listLogs().map(l => ({ id: l.id, vision: l.packets?.vision ?? 0, referee: l.packets?.referee ?? 0, feedback: l.packets?.feedback ?? 0, command: l.packets?.command ?? 0, bytes: l.bytes })));"
```

Smoke-test command recording:

```bash
npx tsx -e "import { Recorder, REC_TYPE } from './src/recorder.ts'; import fs from 'node:fs'; const r = new Recorder(); const s = r.start('command-recorder-smoke'); r.append(REC_TYPE.command, Buffer.from([1,2,3,4])); const stopped = r.stop(); if (stopped.packets.command !== 1) throw new Error('missing command'); if (stopped.path) fs.unlinkSync(stopped.path); console.log('ok');"
```

Decode crash-like GC events:

```bash
npx tsx -e "import fs from 'node:fs'; import path from 'node:path'; import protobuf from 'protobufjs'; const root = new protobuf.Root(); root.resolvePath = (_o,t) => path.resolve('proto', t); root.loadSync('gc/ssl_gc_referee_message.proto', { keepCase: true }); root.resolveAll(); const Ref = root.lookupType('Referee'); const file = process.argv[1]; const b = fs.readFileSync(file); let off = 16, first = null; while (off + 16 <= b.length) { const ts = b.readBigInt64BE(off), type = b.readInt32BE(off+8), size = b.readInt32BE(off+12), po = off+16; if (size < 0 || po + size > b.length) break; first ??= ts; if (type === 2) { const obj = Ref.toObject(Ref.decode(b.subarray(po, po+size)), { defaults: true, enums: String, longs: Number }); for (const e of obj.game_events ?? []) if (String(e.type).includes('CRASH')) console.log(Number((ts-first)/1000000n), e.type, JSON.stringify(e)); } off = po + size; }" logs/trimmed/<id>.rlog
```

## Editing guidance

- Keep backend cross-stream state in `collector.ts`; keep HTTP concerns in `server.ts`.
- Reuse protobuf loaders; do not duplicate schema parsing in UI code.
- Preserve old log compatibility. New telemetry-ui record types must be optional and counted as `0` for old logs.
- Preserve active-recording guards in `server.ts` routes: active recordings must not be renamed, trimmed, restored, exported, or deleted.
- Preserve log-id/path safety. Use existing `logPath`, `exportedSslLogPath`, `safeLogName`, and related helpers instead of accepting arbitrary paths.
- Keep tournament safety defaults: GAME ON and replay should block controls.
- Prefer small targeted validation:
  - backend changes: `cd telemetry-ui && npx tsc --noEmit`
  - frontend changes: `npm --prefix telemetry-ui/web run build`
  - log/recording changes: add a small `npx tsx -e ...` smoke test.
- Do not commit `telemetry-ui/logs/`, `settings.json`, generated `web/dist/`, or temporary analysis output.
