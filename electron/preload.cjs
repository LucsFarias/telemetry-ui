// Bridge for the splash and update windows only (the main UI gets no preload).
const { contextBridge, ipcRenderer } = require("electron");

const on = (channel) => (cb) => ipcRenderer.on(channel, (_e, data) => cb(data));

contextBridge.exposeInMainWorld("desktop", {
  onSplashProgress: on("splash:progress"),
  onUpdateInfo: on("update:info"),
  onUpdateProgress: on("update:progress"),
  onUpdateError: on("update:error"),
  installUpdate: () => ipcRenderer.send("update:install"),
  later: () => ipcRenderer.send("update:later"),
});
