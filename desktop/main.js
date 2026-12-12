const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, shell } = require("electron");
const { spawn, execFileSync } = require("child_process");
const { createHash } = require("crypto");
const fs = require("fs");
const http = require("http");
const net = require("net");
const path = require("path");

let mainWindow = null;
let tray = null;
let backendProcess = null;
let isQuitting = false;
let activeApiBase = "";

function findFreePort(preferred = 4010) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", () => {
      const fallback = net.createServer();
      fallback.unref();
      fallback.on("error", reject);
      fallback.listen(0, "127.0.0.1", () => {
        const addr = fallback.address();
        fallback.close(() => resolve(addr.port));
      });
    });
    server.listen(preferred, "127.0.0.1", () => {
      const addr = server.address();
      server.close(() => resolve(addr.port));
    });
  });
}

function resolvePaths() {
  if (!app.isPackaged) {
    const repoRoot = path.resolve(__dirname, "..");
    return {
      backendScript: path.join(repoRoot, "scripts", "studio_api.py"),
      dataRoot: repoRoot,
      distDir: path.join(repoRoot, "app", "dist"),
      templateConfig: path.join(repoRoot, "config.yaml"),
      templateEnv: path.join(repoRoot, ".env.example"),
      venvPython:
        process.platform === "win32"
          ? path.join(repoRoot, ".venv", "Scripts", "python.exe")
          : path.join(repoRoot, ".venv", "bin", "python"),
      extensionDir: path.join(repoRoot, "extension"),
      skillsDir: path.join(repoRoot, "skills"),
      bundledExe: null,
    };
  }

  const resDir = process.resourcesPath;
  const userWorkspace = path.join(app.getPath("userData"), "workspace");
  fs.mkdirSync(userWorkspace, { recursive: true });

  const targetConfig = path.join(userWorkspace, "config.yaml");
  const templateConfig = path.join(resDir, "backend", "config.yaml");
  if (!fs.existsSync(targetConfig) && fs.existsSync(templateConfig)) {
    fs.copyFileSync(templateConfig, targetConfig);
  }

  const targetEnvExample = path.join(userWorkspace, ".env.example");
  const templateEnv = path.join(resDir, "backend", ".env.example");
  if (!fs.existsSync(targetEnvExample) && fs.existsSync(templateEnv)) {
    fs.copyFileSync(templateEnv, targetEnvExample);
  }

  const candidates = [
    path.join(resDir, "backend", "smartcore-backend", "smartcore-backend.exe"),
    path.join(resDir, "backend", "smartcore-backend.exe"),
  ];
  const bundledExe = candidates.find((p) => fs.existsSync(p)) || null;
  return {
    backendScript: path.join(resDir, "backend", "scripts", "studio_api.py"),
    dataRoot: userWorkspace,
    distDir: path.join(resDir, "app_dist"),
    templateConfig,
    templateEnv,
    venvPython: null,
    extensionDir: path.join(resDir, "extension"),
    skillsDir: path.join(resDir, "backend", "skills"),
    bundledExe,
  };
}

function resolvePythonExecutable(paths) {
  if (paths.venvPython && fs.existsSync(paths.venvPython)) {
    return { cmd: paths.venvPython, prefixArgs: [] };
  }
  if (process.platform === "win32") {
    const launcher = path.join(
      process.env.LocalAppData || "",
      "Programs",
      "Python",
      "Launcher",
      "py.exe"
    );
    if (fs.existsSync(launcher)) {
      return { cmd: launcher, prefixArgs: ["-3"] };
    }
    return { cmd: "python", prefixArgs: [] };
  }
  return { cmd: "python3", prefixArgs: [] };
}

function waitForHealth(url, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = () => {
      if (backendProcess && backendProcess.exitCode !== null) {
        reject(new Error(`Studio backend exited early with code ${backendProcess.exitCode}`));
        return;
      }
      const req = http.get(`${url}/api/health`, (res) => {
        res.resume();
        if (res.statusCode === 200) {
          resolve();
        } else if (Date.now() < deadline) {
          setTimeout(check, 250);
        } else {
          reject(new Error(`Health check returned HTTP ${res.statusCode}`));
        }
      });
      req.on("error", () => {
        if (Date.now() < deadline) {
          setTimeout(check, 250);
        } else {
          reject(new Error("Timed out waiting for SmartCore Studio backend."));
        }
      });
    };
    check();
  });
}

function stopBackend() {
  if (!backendProcess || backendProcess.exitCode !== null) {
    backendProcess = null;
    return;
  }
  const pid = backendProcess.pid;
  backendProcess = null;
  if (process.platform === "win32" && pid) {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
      });
      return;
    } catch {
      // ignore if process already exited
    }
  }
  try {
    process.kill(pid);
  } catch {
    // ignore
  }
}

async function startBackend() {
  const port = await findFreePort(4010);
  activeApiBase = `http://127.0.0.1:${port}`;
  process.env.SMARTCORE_API_BASE = activeApiBase;

  const paths = resolvePaths();
  const env = {
    ...process.env,
    PYTHONUNBUFFERED: "1",
    SMARTCORE_DIST_DIR: paths.distDir,
    SMARTCORE_EXTENSION_DIR: paths.extensionDir,
    SMARTCORE_SKILLS_DIR: paths.skillsDir,
    SMARTCORE_STUDIO_PORT: String(port),
    NO_PROXY: `127.0.0.1,localhost,${process.env.NO_PROXY || ""}`.replace(/,$/, ""),
  };

  const backendArgs = [
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "--config",
    path.join(paths.dataRoot, "config.yaml"),
    "--env-file",
    path.join(paths.dataRoot, ".env"),
    "--data-dir",
    paths.dataRoot,
    "--dist-dir",
    paths.distDir,
  ];

  if (paths.bundledExe) {
    backendProcess = spawn(paths.bundledExe, backendArgs, {
      cwd: paths.dataRoot,
      env,
      stdio: "pipe",
    });
  } else {
    const py = resolvePythonExecutable(paths);
    backendProcess = spawn(py.cmd, [...py.prefixArgs, paths.backendScript, ...backendArgs], {
      cwd: paths.dataRoot,
      env,
      stdio: "pipe",
    });
  }

  backendProcess.stdout.on("data", (chunk) => {
    process.stdout.write(`[backend] ${chunk}`);
  });
  backendProcess.stderr.on("data", (chunk) => {
    process.stderr.write(`[backend] ${chunk}`);
  });

  await waitForHealth(activeApiBase);
  return paths.distDir;
}

function createTray() {
  const iconPath = path.join(__dirname, "assets", "icon.png");
  const icon = fs.existsSync(iconPath)
    ? nativeImage.createFromPath(iconPath)
    : nativeImage.createEmpty();
  tray = new Tray(icon);
  tray.setToolTip("SmartCore Studio");

  const menu = Menu.buildFromTemplate([
    {
      label: "Open SmartCore Studio",
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    { type: "separator" },
    {
      label: "Quit",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on("double-click", () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function createWindow(distDir) {
  const iconPath = path.join(__dirname, "assets", "icon.png");
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: "#020617",
    title: "SmartCore Studio",
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://127.0.0.1")) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });

  const devUrl = process.env.SMARTCORE_DEV_URL;
  const targetUrl = new URL(devUrl || activeApiBase);
  const indexPath = path.join(distDir, "index.html");
  if (!devUrl && fs.existsSync(indexPath)) {
    // Each built entry page points to its own set of hashed assets.
    const revision = createHash("sha256").update(fs.readFileSync(indexPath)).digest("hex").slice(0, 16);
    targetUrl.searchParams.set("ui", revision);
  }
  mainWindow.loadURL(targetUrl.href);

  mainWindow.on("close", (event) => {
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

// A second launch (e.g. while the window is hidden to the tray) would start a
// second backend on the same data directory. Hand off to the running instance.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  ipcMain.handle("smartcore:select-folder", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openDirectory"],
      title: "Select Project or Workspace Folder",
    });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  });

  ipcMain.handle("smartcore:open-extension-folder", async () => {
    const paths = resolvePaths();
    if (!fs.existsSync(paths.extensionDir)) return null;
    await shell.openPath(paths.extensionDir);
    return paths.extensionDir;
  });

  try {
    const distDir = await startBackend();
    createTray();
    createWindow(distDir);
  } catch (err) {
    console.error("Failed to start SmartCore Studio:", err);
    stopBackend();
    app.exit(1);
  }
});

app.on("before-quit", () => {
  isQuitting = true;
  stopBackend();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    isQuitting = true;
    stopBackend();
    app.quit();
  }
});
