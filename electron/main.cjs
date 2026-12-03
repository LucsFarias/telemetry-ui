/**
 * main.cjs
 * Desktop shell: shows a splash while the bundled backend (build/server.mjs)
 * starts in a utility process, then opens the UI it serves. In an installed
 * build it also checks GitHub Releases for a new version and offers it with
 * its release notes.
 *
 * Installed layout (resources/ is process.resourcesPath):
 *   resources/build/server.mjs, resources/proto/, resources/frontend/dist/
 * User data (settings, logs, robot table, .env) goes to %APPDATA%/<productName>
 * so it survives updates.
 */

const { app, BrowserWindow, utilityProcess, ipcMain, shell, dialog } = require("electron");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { autoUpdater } = require("electron-updater");

const RESOURCES_DIR = app.isPackaged ? process.resourcesPath : path.join(__dirname, "..");
const SERVER_ENTRY = path.join(RESOURCES_DIR, "build", "server.mjs");
const HTTP_PORT = Number(process.env.TELEMETRY_HTTP_PORT) || 8080;
const APP_URL = `http://localhost:${HTTP_PORT}`;
const ICON = path.join(__dirname, "assets", "icon.png");
const PRELOAD = path.join(__dirname, "preload.cjs");
const BACKEND_TIMEOUT_MS = 30_000;
const UPDATE_CHECK_TIMEOUT_MS = 6_000;

let splash = null;
let mainWindow = null;
let updateWindow = null;
let backend = null;
let quitting = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const win = mainWindow ?? splash;
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(start);
}

// ---------- splash ----------

function createSplash() {
  splash = new BrowserWindow({
    width: 420,
    height: 300,
    frame: false,
    resizable: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: false,
    show: false,
    icon: ICON,
    webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true },
  });
  splash.loadFile(path.join(__dirname, "splash.html"), { query: { version: app.getVersion() } });
  splash.once("ready-to-show", () => splash.show());
  splash.on("closed", () => { splash = null; });
}

function progress(percent, text) {
  splash?.webContents.send("splash:progress", { percent, text });
}

// ---------- backend ----------

function logFile() {
  const dir = path.join(app.getPath("userData"), "logs");
  fs.mkdirSync(dir, { recursive: true });
  return fs.createWriteStream(path.join(dir, "desktop.log"), { flags: "w" });
}

function startBackend() {
  const env = {
    ...process.env,
    TELEMETRY_RESOURCES_DIR: RESOURCES_DIR,
    TELEMETRY_HTTP_PORT: String(HTTP_PORT),
  };
  // Dev runs (npm run desktop) keep using the repository's settings and logs.
  if (app.isPackaged) env.TELEMETRY_DATA_DIR = app.getPath("userData");

  const log = logFile();
  backend = utilityProcess.fork(SERVER_ENTRY, [], { env, stdio: "pipe", serviceName: "telemetry-backend" });
  backend.stdout?.on("data", (d) => log.write(d));
  backend.stderr?.on("data", (d) => log.write(d));
  backend.on("exit", (code) => {
    backend = null;
    log.end();
    if (!quitting) backendDied(code);
  });
}

function backendDied(code) {
  const logPath = path.join(app.getPath("userData"), "logs", "desktop.log");
  let tail = "";
  try { tail = fs.readFileSync(logPath, "utf8").split("\n").slice(-12).join("\n"); } catch { /* no log */ }
  const portHint = /EADDRINUSE/.test(tail)
    ? `\n\nA porta ${HTTP_PORT} já está em uso. Feche o outro programa (ou outro telemetry-ui rodando) e abra de novo.`
    : "";
  dialog.showErrorBox(
    "O servidor de telemetria parou",
    `Código de saída: ${code}.${portHint}\n\nLog: ${logPath}\n\n${tail}`,
  );
  app.quit();
}

function ping() {
  return new Promise((resolve) => {
    const req = http.get(`${APP_URL}/api/config`, (res) => {
      res.resume();
      resolve(res.statusCode !== undefined && res.statusCode < 500);
    });
    req.on("error", () => resolve(false));
    req.setTimeout(1000, () => { req.destroy(); resolve(false); });
  });
}

async function waitForBackend() {
  const started = Date.now();
  while (Date.now() - started < BACKEND_TIMEOUT_MS) {
    if (!backend) throw new Error("backend exited");
    if (await ping()) return;
    const elapsed = (Date.now() - started) / BACKEND_TIMEOUT_MS;
    progress(25 + Math.min(45, elapsed * 200), "Iniciando servidor…");
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`backend did not answer on ${APP_URL} within ${BACKEND_TIMEOUT_MS / 1000}s`);
}

// ---------- main window ----------

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    icon: ICON,
    autoHideMenuBar: true,
    backgroundColor: "#111111",
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  // Links that leave the app (docs, GitHub) open in the browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(APP_URL)) {
      shell.openExternal(url);
      return { action: "deny" };
    }
    return { action: "allow" };
  });
  mainWindow.on("closed", () => { mainWindow = null; });
  return mainWindow.loadURL(APP_URL).then(() => mainWindow);
}

// ---------- updates ----------

/** Update checks fail silently on screen, so they leave a trail in logs/updater.log. */
function updaterLogger() {
  const file = path.join(app.getPath("userData"), "logs", "updater.log");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const write = (level) => (msg) => {
    try {
      fs.appendFileSync(file, `${new Date().toISOString()} ${level} ${msg instanceof Error ? msg.stack : msg}\n`);
    } catch { /* logging must never break the app */ }
  };
  return { info: write("info"), warn: write("warn"), error: write("error"), debug: () => {} };
}

function setupUpdater() {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = updaterLogger();
  autoUpdater.logger.info(`app ${app.getVersion()} starting`);
  // Lets a test point the app at a local folder instead of GitHub Releases.
  if (process.env.TELEMETRY_UPDATE_URL) {
    autoUpdater.setFeedURL({ provider: "generic", url: process.env.TELEMETRY_UPDATE_URL });
  }
  autoUpdater.on("download-progress", (p) => {
    updateWindow?.webContents.send("update:progress", p.percent);
  });
  autoUpdater.on("update-downloaded", () => {
    quitting = true;
    autoUpdater.quitAndInstall(true, true);
  });
  autoUpdater.on("error", (e) => {
    updateWindow?.webContents.send("update:error", e?.message ?? String(e));
  });
}

/** Resolves to UpdateInfo when a newer version exists, else null. Never rejects. */
async function checkForUpdate() {
  const canCheck = app.isPackaged || process.env.TELEMETRY_UPDATE_URL;
  if (!canCheck) return null;
  if (!app.isPackaged) autoUpdater.forceDevUpdateConfig = true;
  try {
    const result = await autoUpdater.checkForUpdates();
    return result?.isUpdateAvailable ? result.updateInfo : null;
  } catch (e) {
    autoUpdater.logger.error(e); // offline, GitHub unreachable, release without files: just start
    return null;
  }
}

/** releaseNotes is a string, or one entry per skipped version when fullChangelog is on. */
function joinNotes(notes) {
  if (!notes) return "";
  if (Array.isArray(notes)) {
    return notes.map((n) => `## ${n.version}\n\n${n.note ?? ""}`).join("\n\n");
  }
  return notes;
}

function showUpdateWindow(info) {
  updateWindow = new BrowserWindow({
    width: 560,
    height: 520,
    parent: mainWindow ?? undefined,
    modal: Boolean(mainWindow),
    resizable: false,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    show: false,
    icon: ICON,
    title: "Atualização disponível",
    webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true },
  });
  updateWindow.loadFile(path.join(__dirname, "update.html"));
  updateWindow.webContents.once("did-finish-load", () => {
    updateWindow?.webContents.send("update:info", {
      current: app.getVersion(),
      version: info.version,
      date: info.releaseDate,
      notes: joinNotes(info.releaseNotes),
    });
  });
  // Links inside the release notes open in the browser, never in this window.
  updateWindow.webContents.on("will-navigate", (e, url) => { e.preventDefault(); shell.openExternal(url); });
  updateWindow.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: "deny" }; });
  updateWindow.once("ready-to-show", () => updateWindow.show());
  updateWindow.on("closed", () => { updateWindow = null; });
}

ipcMain.on("update:install", () => {
  autoUpdater.downloadUpdate().catch((e) => {
    updateWindow?.webContents.send("update:error", e?.message ?? String(e));
  });
});
ipcMain.on("update:later", () => updateWindow?.close());

// ---------- startup ----------

async function start() {
  createSplash();
  setupUpdater();
  progress(10, "Verificando atualizações…");
  const updateCheck = checkForUpdate();

  progress(25, "Iniciando servidor…");
  startBackend();
  try {
    await waitForBackend();
  } catch (e) {
    if (backend) {
      dialog.showErrorBox("Não foi possível iniciar", String(e.message ?? e));
      app.quit();
    }
    return; // backendDied already reported it
  }

  // Wait a little for the check so the update shows right away, but never hold
  // the app on a slow network: a late answer still opens the update window.
  progress(75, "Verificando atualizações…");
  const late = Symbol("late");
  const timeout = new Promise((r) => setTimeout(() => r(late), UPDATE_CHECK_TIMEOUT_MS));
  const update = await Promise.race([updateCheck, timeout]);

  progress(90, "Abrindo interface…");
  await createMainWindow();
  progress(100, "Pronto");
  mainWindow.maximize();
  mainWindow.show();
  splash?.close();

  if (update === late) {
    autoUpdater.logger.info("update check still running after the splash; will show its answer when it comes");
    updateCheck.then((info) => { if (info && mainWindow) showUpdateWindow(info); });
  } else if (update) {
    showUpdateWindow(update);
  }
}

app.on("before-quit", () => {
  quitting = true;
  backend?.kill();
});

app.on("window-all-closed", () => app.quit());
