const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("smartcoreDesktop", {
  apiBase: process.env.SMARTCORE_API_BASE || "",
  platform: process.platform,
  isDesktop: true,
  selectFolder: () => ipcRenderer.invoke("smartcore:select-folder"),
  openExtensionFolder: () => ipcRenderer.invoke("smartcore:open-extension-folder"),
});
