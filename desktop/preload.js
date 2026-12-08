const { contextBridge } = require("electron");

contextBridge.exposeInMainWorld("smartcoreDesktop", {
  apiBase: process.env.SMARTCORE_API_BASE || "",
  platform: process.platform,
});
