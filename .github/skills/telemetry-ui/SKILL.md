---
name: telemetry-ui
description: Use when changing telemetry-ui, including robot feedback, SSL-Vision, Game Controller, recordings, replay, movement testing scripts, command logging, or .rlog analysis/conversion/playback.
---

# telemetry-ui

Use this skill when changing, debugging, documenting, or extending this repository.

Start by reading `docs/DEVELOPMENT.md` (developer guide; `README.md` is the short user guide). It is the source of truth for architecture, log format, replay decisions, safety behavior, and validation.

## Triggers

- telemetry-ui, telemetry UI, monitor UI
- recordings, replay, `.rlog`, SSL logs, log conversion/export
- robot feedback, SSL-Vision, Game Controller, GC events
- command sender, manual control, movement testing page, vx/vy/w scripts
- requests to read, convert, trim, recover, export, replay, play, or analyze logs from UI/tests/games

## Architecture map

Backend:

- `src/collector.ts` is the composition root. Put cross-stream wiring here.
- `src/server.ts` owns HTTP/SSE routes. Keep it thin.
- `src/receiver.ts` owns multicast socket binding.
- `src/parser.ts` decodes robot feedback; capacitor values from robots are normalized from `0..1` to percent. ~75 % is the firmware's normal charged state (ready to kick): never treat a high charge as a warning; only `capacitorOver` alerts.
- `src/registry.ts`, `field.ts`, `gc.ts` hold robot, SSL-Vision, and Game Controller state.
- `src/commandLog.ts` holds the last robot command per id (local sender, other PCs, replay), display only.
- `src/sender.ts` emits `WrapperMessage.command` at `CONTROL_SEND_HZ = 100` and exposes a packet tap for recording actual outbound commands.
- `src/collector.ts` also listens on the configured control multicast endpoint and records valid commands from other computers while deduplicating this backend's loopback packets.
- `src/recorder.ts` owns `.rlog` writes, list/rename/trim/recover/export/delete, and packet counts.
- `src/replay.ts` indexes and plays `.rlog` records into registries.
- `src/replayBroadcast.ts` optionally re-broadcasts replay vision/referee packets to multicast endpoints.
- `src/serialize.ts` shapes backend state for the browser.
- `src/settings.ts` persists `settings.json` and detects live network rebinds.

Frontend:

- `web/src/TelemetryProvider.jsx` owns the single SSE connection.
- `AppShell.jsx`, `RobotRail.jsx`, `TopBar.jsx`, and `ReplayBar.jsx` define global layout.
- Pages: `Game.jsx`, `RobotDetail.jsx`, `Analysis.jsx`, `Testing.jsx`, `Log.jsx`, `Settings.jsx`.
- Charts: `PlotlyChart.jsx` uses `Plotly.react`; never purge on every tick.
- Manual control: `ControlPanel.jsx`. Respect GAME ON and replay locks.
- Styling is centralized in `web/src/styles.css`.

## Safety invariants

- GAME ON must block robot control in the UI, `/api/control`, and `sender.ts`.
- Replay active must block `POST /api/control`; keep `DELETE /api/control` available for clear-all.
- `collector.loadReplay()` must clear active commands before replay starts.
- Testing scripts must refuse to run while GAME is on or replay is active.
- Command records (`type = 5`) are recorded/countable for debugging commands observed on the robot network. Replay must never re-send them to robots or touch `sender.ts`; it only feeds the display-only `commandLog.ts`.
- Replay registries use the recording clock (`now`/`t` = ms into the log); live uses `performance.now()` / `Date.now()`. Don't reintroduce wall-clock freshness in replay.
- Chart history is full-rate (SSE `samples` from the registry ring). Window charts by time (`recentHistory`), never by sample count.
- Active recordings must not be renamed, trimmed, restored, exported, or deleted.
- Delete is permanent in the backend; UI must require explicit confirmation.
- With `TELEMETRY_TOKEN` set, every non-GET `/api/*` route needs `X-Telemetry-Token` (`src/auth.ts`, checked once at the top of the `server.ts` handler). New mutating routes are covered automatically; never make one a GET. Frontend calls must go through `apiFetch` (`web/src/api.js`), not bare `fetch`.

## Log format rules

Raw telemetry-ui `.rlog` files use `SSL_LOG_FILE` framing but telemetry-ui-local record types:

- `1`: SSL-Vision `SSL_WrapperPacket`
- `2`: SSL Game Controller `Referee`
- `4`: telemetry-ui robot `ssl.Feedback`
- `5`: telemetry-ui robot command `ssl.WrapperMessage.command`

Official SSL LogPlayer / ssl-go-tools compatibility requires `POST /api/log/export-ssl/:id` or `exportLogForSslLogTools()` to create `logs/ssl-logtools/<id>.log.gz`.

Tournament/official logs may not contain local PC command records. Readers must tolerate missing command records and show command count `0`.

Command records are captured from the `sender.ts` packet tap for this backend and from a control multicast receiver for other computers. The receiver accepts valid `WrapperMessage.command` packets and ignores this sender's own loopback source address/port to prevent duplicates.

Official SSL LogPlayer / ssl-log-tools `.log.gz` files can be imported through `POST /api/log/import-ssl`; this converts supported vision/referee records into telemetry-ui `.rlog` records with feedback/command counts at `0`.

Do not break:

- `trimLogToGameProgress`
- `restoreLogBackup`
- `exportLogForSslLogTools`
- replay of old root/trimmed/backup logs
- logs with only vision/referee

## Common edit patterns

### Add backend data to the UI

1. Decode/store it in the relevant registry (`gc.ts`, `field.ts`, `registry.ts`).
2. Add it to serialized types in `serialize.ts` if needed.
3. Consume it from `TelemetryProvider.jsx`.
4. Render it in the page/component.
5. Validate with `npx tsc --noEmit` and `npm --prefix web run build`.

### Add a page

1. Create `web/src/<Page>.jsx`.
2. Add the route in `web/src/main.jsx`.
3. Add a rail link in `RobotRail.jsx` if globally accessible.
4. Add CSS in `styles.css`.
5. Use `usePageHeader({ title: "..." })`; TopBar intentionally does not render subtitles.

### Change controls or movement testing

- UI sends command heartbeats to `/api/control`; backend repeats latest command at 100 Hz.
- Keep GAME ON and replay lock behavior in UI and backend.
- Stop commands on unmount/stop/error with `{ active:false }` and `DELETE /api/control` when appropriate.
- If recording is expected, preserve both the `sender.ts` packet tap and the external control receiver with self-packet deduplication.

### Change recording or replay

- Add new record types only as optional telemetry-ui extensions.
- Update `Log.jsx` packet chips and `scanLogMeta`.
- Ensure replay ignores unknown types and continues.
- Check `replayBroadcast.ts` when changing replay playback, paused keepalive, or replay endpoints.
- Preserve log ID/path safety: use `logPath`, `exportedSslLogPath`, `safeLogName`, and related helpers instead of arbitrary paths.
- Use small `npx tsx -e` smoke scripts instead of committing one-off analysis scripts.

## Useful one-off scripts

Run from the repository root.

List logs:

```bash
npx tsx -e "import { listLogs } from './src/recorder.ts'; console.table(listLogs().map(l => ({ id: l.id, vision: l.packets?.vision ?? 0, referee: l.packets?.referee ?? 0, feedback: l.packets?.feedback ?? 0, command: l.packets?.command ?? 0, bytes: l.bytes })));"
```

Smoke-test command recording:

```bash
npx tsx -e "import { Recorder, REC_TYPE } from './src/recorder.ts'; import fs from 'node:fs'; const r = new Recorder(); const s = r.start('command-recorder-smoke'); r.append(REC_TYPE.command, Buffer.from([1,2,3,4])); const stopped = r.stop(); if (stopped.packets.command !== 1) throw new Error('missing command'); if (stopped.path) fs.unlinkSync(stopped.path); console.log('ok');"
```

Inspect referee crash events:

```bash
npx tsx -e "import fs from 'node:fs'; import path from 'node:path'; import protobuf from 'protobufjs'; const root = new protobuf.Root(); root.resolvePath = (_o,t) => path.resolve('proto', t); root.loadSync('gc/ssl_gc_referee_message.proto', { keepCase: true }); root.resolveAll(); const Ref = root.lookupType('Referee'); const file = process.argv[1]; const b = fs.readFileSync(file); let off = 16, first = null; while (off + 16 <= b.length) { const ts = b.readBigInt64BE(off), type = b.readInt32BE(off+8), size = b.readInt32BE(off+12), po = off+16; if (size < 0 || po + size > b.length) break; first ??= ts; if (type === 2) { const obj = Ref.toObject(Ref.decode(b.subarray(po, po+size)), { defaults: true, enums: String, longs: Number }); for (const e of obj.game_events ?? []) if (String(e.type).includes('CRASH')) console.log(Number((ts-first)/1000000n), e.type, JSON.stringify(e)); } off = po + size; }" logs/trimmed/<id>.rlog
```

Inspect raw SSL-Vision robot IDs around a log window:

```bash
npx tsx -e "import fs from 'node:fs'; import path from 'node:path'; import protobuf from 'protobufjs'; const file = process.argv[1], start = Number(process.argv[2]), end = Number(process.argv[3]); const root = new protobuf.Root(); root.resolvePath = (_o,t) => path.resolve('proto', t); root.loadSync('vision/ssl_vision_wrapper.proto', { keepCase: true }); root.resolveAll(); const Vision = root.lookupType('SSL_WrapperPacket'); const b = fs.readFileSync(file); let off = 16, first = null; while (off + 16 <= b.length) { const ts = b.readBigInt64BE(off), type = b.readInt32BE(off+8), size = b.readInt32BE(off+12), po = off+16; if (size < 0 || po + size > b.length) break; first ??= ts; const rel = Number((ts-first)/1000000n); if (type === 1 && rel >= start && rel <= end) { const obj = Vision.toObject(Vision.decode(b.subarray(po, po+size)), { defaults: true }); const d = obj.detection; if (d) for (const [team, list] of [['blue', d.robots_blue ?? []], ['yellow', d.robots_yellow ?? []]]) for (const r of list) console.log(rel, team, r.robot_id, d.camera_id, r.x, r.y, r.confidence); } off = po + size; }" logs/trimmed/<id>.rlog 96000 99000
```

## Validation

Commands are repo-root relative unless they explicitly `cd telemetry-ui`:

- Backend/type changes: `npx tsc --noEmit`
- Frontend changes: `npm --prefix web run build`
- Recorder/log changes: include a `npx tsx -e` smoke script.

If dependencies are missing:

```bash

npm install
npm run install:web
```

Never commit `logs/`, `settings.json`, `web/dist/`, or generated scratch files.
