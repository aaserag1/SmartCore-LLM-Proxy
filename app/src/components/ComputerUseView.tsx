import { useEffect, useState } from "react";
import {
  Activity,
  AppWindow,
  Camera,
  Check,
  Cpu,
  Folder,
  FolderOpen,
  HardDrive,
  Keyboard,
  Monitor,
  MousePointerClick,
  Play,
  RefreshCw,
  ShieldAlert,
  Terminal,
  XCircle,
} from "lucide-react";
import { api, getApiBase } from "../api";
import type {
  ComputerDirResponse,
  ComputerScreenshotResponse,
  ComputerStatusResponse,
  WorkspaceAction,
} from "../types";
import { Panel, PanelHeader } from "./ui";

interface ComputerUseViewProps {
  t: Record<string, string>;
  onOpenFolderInChat?: (folderPath: string) => void;
}

const QUICK_COMMANDS = [
  { label: "Get-Date", cmd: "Get-Date" },
  { label: "WhoAmI / PWD", cmd: "whoami; Get-Location" },
  { label: "Top CPU Procs", cmd: "Get-Process | Sort-Object CPU -Descending | Select-Object -First 8 Name,Id,CPU | Format-Table -AutoSize" },
  { label: "Disk & IP", cmd: "ipconfig | Select-String IPv4" },
  { label: "Python / Node", cmd: "python --version; node --version" },
];

export function ComputerUseView({ t, onOpenFolderInChat }: ComputerUseViewProps) {
  const [status, setStatus] = useState<ComputerStatusResponse | null>(null);
  const [screenshot, setScreenshot] = useState<ComputerScreenshotResponse | null>(null);
  const [dirView, setDirView] = useState<ComputerDirResponse | null>(null);

  const [cmdInput, setCmdInput] = useState("");
  const [cmdCwd, setCmdCwd] = useState("");
  const [terminalOutput, setTerminalOutput] = useState<string>("");

  const [customTarget, setCustomTarget] = useState("");
  const [mouseX, setMouseX] = useState(400);
  const [mouseY, setMouseY] = useState(300);
  const [mouseAction, setMouseAction] = useState<"click" | "double_click" | "right_click" | "move">("click");
  const [keyText, setKeyText] = useState("");
  const [keyCombo, setKeyCombo] = useState("");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadAll = async () => {
    try {
      const [st, dir] = await Promise.all([
        api.computerStatus(),
        api.computerDir().catch(() => null),
      ]);
      setStatus(st);
      if (!cmdCwd && st.system.user_dirs.home) {
        setCmdCwd(st.system.user_dirs.home);
      }
      if (dir) setDirView(dir);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not inspect PC state.");
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const refreshStatusOnly = async () => {
    const st = await api.computerStatus();
    setStatus(st);
  };

  const handleRunCommand = async (overrideCmd?: string) => {
    const cmd = (overrideCmd ?? cmdInput).trim();
    if (!cmd || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.runComputerTerminal({
        command: cmd,
        cwd: cmdCwd.trim() || null,
      });
      if (!overrideCmd) setCmdInput("");
      setTerminalOutput(res.output || res.error || "(done)");
      await refreshStatusOnly();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Terminal command failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleLaunchApp = async (appId: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.launchComputerTarget({ app: appId });
      await refreshStatusOnly();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Launch failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleLaunchCustomTarget = async () => {
    const raw = customTarget.trim();
    if (!raw || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (/^https?:\/\//i.test(raw)) {
        await api.launchComputerTarget({ url: raw });
      } else if (raw.includes("\\") || raw.includes("/") || raw.includes(":")) {
        await api.launchComputerTarget({ path: raw });
      } else {
        await api.launchComputerTarget({ app: raw });
      }
      await refreshStatusOnly();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Target launch failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleCaptureScreen = async () => {
    setBusy(true);
    setError(null);
    try {
      const snap = await api.captureScreen();
      setScreenshot(snap);
      await refreshStatusOnly();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Screen capture failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleScreenClickPick = (ev: React.MouseEvent<HTMLImageElement>) => {
    const img = ev.currentTarget;
    const rect = img.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const naturalW = img.naturalWidth || screenshot?.width || rect.width;
    const naturalH = img.naturalHeight || screenshot?.height || rect.height;
    const ox = screenshot?.origin_x ?? 0;
    const oy = screenshot?.origin_y ?? 0;
    const scaledX = Math.round(ox + ((ev.clientX - rect.left) / rect.width) * naturalW);
    const scaledY = Math.round(oy + ((ev.clientY - rect.top) / rect.height) * naturalH);
    setMouseX(scaledX);
    setMouseY(scaledY);
  };

  const handleRunMouse = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.computerMouse({ action: mouseAction, x: mouseX, y: mouseY, button: "left" });
      await refreshStatusOnly();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Mouse control failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleRunKeyboard = async () => {
    if (!keyText.trim() && !keyCombo.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.computerKeyboard({
        text: keyText || null,
        keys: keyCombo.trim() || null,
      });
      setKeyText("");
      setKeyCombo("");
      await refreshStatusOnly();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Keyboard input failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleActionDecision = async (act: WorkspaceAction, approve: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const updated = approve
        ? await api.approveComputerAction(act.id)
        : await api.rejectComputerAction(act.id);
      if (updated.output || updated.error) {
        setTerminalOutput(updated.output || updated.error);
      }
      await refreshStatusOnly();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action update failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleBrowseDir = async (dirPath: string) => {
    try {
      const next = await api.computerDir(dirPath);
      setDirView(next);
      setCmdCwd(next.root);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read directory.");
    }
  };

  const sys = status?.system;
  const activeSnapUrl = screenshot?.file_url || status?.last_screenshot_url || "";
  const ramUsedPct =
    sys?.total_ram_mb && sys.available_ram_mb !== null
      ? Math.round(((sys.total_ram_mb - sys.available_ram_mb) / sys.total_ram_mb) * 100)
      : null;

  return (
    <div className="space-y-6">
      <Panel className="p-5 sm:p-6">
        <PanelHeader
          icon={Monitor}
          tone="emerald"
          title={t.computerTitle}
          description={t.computerSubtitle}
          actions={
            <>
              <button
                type="button"
                onClick={() => void handleCaptureScreen()}
                disabled={busy}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-400 to-teal-300 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:brightness-110 disabled:opacity-50"
              >
                <Camera className="h-3.5 w-3.5" />
                {t.captureScreenBtn}
              </button>
              <button
                type="button"
                aria-label={t.refresh}
                title={t.refresh}
                onClick={() => void loadAll()}
                disabled={busy}
                className="grid h-9 w-9 place-items-center rounded-xl border border-white/[0.08] bg-white/[0.025] text-slate-300 transition hover:bg-white/[0.07] disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
              </button>
            </>
          }
        />
      </Panel>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* System Telemetry Row */}
      {sys && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="glass-card rounded-2xl p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>OS / Host</span>
              <Cpu className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="mt-2 text-sm font-bold text-white">
              {sys.os} {sys.os_release}
            </div>
            <div className="mt-0.5 truncate text-[11px] text-slate-400">
              {sys.hostname} · {sys.cpu_count} CPU · {sys.machine}
            </div>
          </div>

          <div className="glass-card rounded-2xl p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>RAM</span>
              <Activity className="h-4 w-4 text-cyan-400" />
            </div>
            <div className="mt-2 text-sm font-bold text-white">
              {ramUsedPct !== null ? `${ramUsedPct}% Used` : "Active"}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400">
              {sys.available_ram_mb ?? "?"} MB free / {sys.total_ram_mb ?? "?"} MB
            </div>
          </div>

          <div className="glass-card rounded-2xl p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Storage</span>
              <HardDrive className="h-4 w-4 text-amber-400" />
            </div>
            <div className="mt-2 flex flex-wrap gap-2 text-xs font-semibold text-white">
              {sys.drives.slice(0, 3).map((d) => (
                <span key={d.mount} dir="ltr" className="rounded bg-slate-900 px-2 py-0.5">
                  {d.mount} {d.free_gb}G free
                </span>
              ))}
            </div>
          </div>

          <div className="glass-card rounded-2xl p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>CLI Tools</span>
              <Terminal className="h-4 w-4 text-indigo-400" />
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
              {sys.tools.map((tool) => (
                <span
                  key={tool}
                  className="rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-cyan-300"
                >
                  {tool}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Terminal Console & Quick App Launcher */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="glass-card flex flex-col rounded-2xl p-5 lg:col-span-7">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
              <Terminal className="h-4 w-4 text-emerald-400" />
              {t.terminalConsoleTitle}
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {sys &&
                Object.entries(sys.user_dirs).map(([name, dir]) => (
                  <button
                    key={name}
                    onClick={() => setCmdCwd(dir)}
                    className={`rounded-md px-2 py-0.5 text-[10px] font-medium transition ${
                      cmdCwd === dir
                        ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/30"
                        : "bg-slate-900 text-slate-400 hover:text-white"
                    }`}
                  >
                    {name}
                  </button>
                ))}
            </div>
          </div>

          <div className="mb-2 flex items-center gap-2 text-xs">
            <span className="shrink-0 text-slate-500">cwd:</span>
            <input
              dir="ltr"
              value={cmdCwd}
              onChange={(e) => setCmdCwd(e.target.value)}
              className="flex-1 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] text-cyan-200 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div className="flex gap-2">
            <input
              dir="ltr"
              value={cmdInput}
              onChange={(e) => setCmdInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleRunCommand();
              }}
              placeholder="Get-ChildItem Desktop | Select-Object Name"
              className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
            />
            <button
              onClick={() => void handleRunCommand()}
              disabled={busy || !cmdInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              {t.runTerminalBtn}
            </button>
          </div>

          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {QUICK_COMMANDS.map((q) => (
              <button
                key={q.label}
                onClick={() => void handleRunCommand(q.cmd)}
                className="rounded-lg border border-slate-800 bg-slate-900/90 px-2.5 py-1 text-[11px] text-slate-300 hover:border-emerald-500/40 hover:text-emerald-200"
              >
                {q.label}
              </button>
            ))}
          </div>

          <pre
            dir="ltr"
            className="mt-3 h-56 flex-1 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-emerald-200"
          >
            {terminalOutput || "# Output from approved & console commands will appear here."}
          </pre>
        </div>

        {/* Quick App & Target Launcher + OS Explorer */}
        <div className="space-y-5 lg:col-span-5">
          <div className="glass-card rounded-2xl p-5">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
              <AppWindow className="h-4 w-4 text-cyan-400" />
              {t.quickAppsTitle}
            </h3>

            <div className="grid grid-cols-3 gap-2">
              {(status?.quick_apps ?? []).map((appItem) => (
                <button
                  key={appItem.id}
                  onClick={() => void handleLaunchApp(appItem.id)}
                  disabled={busy}
                  title={appItem.description}
                  className="rounded-xl border border-slate-800 bg-slate-900/80 px-2.5 py-2 text-start transition hover:border-cyan-500/40 hover:bg-slate-800"
                >
                  <div className="truncate text-xs font-semibold text-white">{appItem.name}</div>
                  <div className="truncate font-mono text-[10px] text-slate-400">{appItem.id}</div>
                </button>
              ))}
            </div>

            <div className="mt-3 flex gap-2">
              <input
                dir="ltr"
                value={customTarget}
                onChange={(e) => setCustomTarget(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleLaunchCustomTarget();
                }}
                placeholder="C:\Users\...\file.txt or https://... or calc"
                className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
              />
              <button
                onClick={() => void handleLaunchCustomTarget()}
                disabled={busy || !customTarget.trim()}
                className="rounded-xl border border-cyan-500/30 bg-cyan-500/15 px-3 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
              >
                Open
              </button>
            </div>
          </div>

          {/* Quick PC Folder Explorer */}
          <div className="glass-card rounded-2xl p-5">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
                <FolderOpen className="h-4 w-4 text-emerald-400" />
                {t.osFilesTitle}
              </h3>
              {dirView && onOpenFolderInChat && (
                <button
                  onClick={() => onOpenFolderInChat(dirView.root)}
                  className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20"
                >
                  {t.openFolderChat}
                </button>
              )}
            </div>
            {dirView && (
              <>
                <div dir="ltr" className="mb-2 truncate font-mono text-[11px] text-cyan-300">
                  {dirView.root}
                </div>
                <div className="max-h-44 space-y-1 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/70 p-2 text-xs">
                  <button
                    onClick={() => {
                      const sep = dirView.root.includes("\\") ? "\\" : "/";
                      const parts = dirView.root.replace(/[\\/]+$/, "").split(/[\\/]/);
                      let parent = parts.slice(0, -1).join(sep) || dirView.root;
                      if (/^[A-Za-z]:$/.test(parent)) {
                        parent = `${parent}\\`;
                      }
                      void handleBrowseDir(parent);
                    }}
                    className="flex w-full items-center gap-2 rounded px-2 py-1 font-mono text-[11px] text-slate-400 hover:bg-slate-800"
                  >
                    <Folder className="h-3 w-3" /> ..
                  </button>
                  {dirView.entries.map((entry) => (
                    <div
                      key={entry.path}
                      className="flex items-center justify-between gap-2 rounded px-2 py-1 hover:bg-slate-900"
                    >
                      <button
                        onClick={() => {
                          if (entry.kind === "dir") {
                            void handleBrowseDir(entry.path);
                          } else {
                            void api
                              .launchComputerTarget({ path: entry.path })
                              .then(() => refreshStatusOnly())
                              .catch((err) =>
                                setError(err instanceof Error ? err.message : "Could not open file.")
                              );
                          }
                        }}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-start text-slate-200 hover:text-cyan-300"
                      >
                        <Folder
                          className={`h-3 w-3 shrink-0 ${
                            entry.kind === "dir" ? "text-amber-300" : "text-slate-500"
                          }`}
                        />
                        <span className="truncate font-mono text-[11px]">{entry.name}</span>
                      </button>
                      {entry.kind === "file" && (
                        <span className="text-[10px] text-slate-500">
                          {Math.max(1, Math.round(entry.size / 1024))}KB
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Screen Viewer & Pointer/Keyboard Controls */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="glass-card rounded-2xl p-5 lg:col-span-7">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
              <Camera className="h-4 w-4 text-emerald-400" />
              {t.screenViewTitle}
            </h3>
            {screenshot && (
              <span className="font-mono text-[11px] text-slate-400">
                {screenshot.width}x{screenshot.height}
              </span>
            )}
          </div>
          {activeSnapUrl ? (
            <div className="space-y-2">
              <p className="text-[11px] text-slate-400">
                Click anywhere on the screenshot to target `(x, y)` coordinates below:
              </p>
              <img
                src={`${getApiBase()}${activeSnapUrl}?t=${encodeURIComponent(screenshot?.created_at || "")}`}
                alt="Desktop Screen"
                onClick={handleScreenClickPick}
                className="max-h-80 w-full cursor-crosshair rounded-xl border border-slate-700 bg-slate-950 object-contain"
              />
            </div>
          ) : (
            <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-slate-800 text-xs text-slate-500">
              Click "{t.captureScreenBtn}" to view live display coordinates.
            </div>
          )}

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <MousePointerClick className="h-3.5 w-3.5 text-cyan-400" />
                Pointer Control
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={mouseAction}
                  onChange={(e) =>
                    setMouseAction(e.target.value as "click" | "double_click" | "right_click" | "move")
                  }
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                >
                  <option value="click">Click</option>
                  <option value="double_click">Double Click</option>
                  <option value="right_click">Right Click</option>
                  <option value="move">Move Only</option>
                </select>
                <input
                  type="number"
                  value={mouseX}
                  onChange={(e) => setMouseX(Number(e.target.value))}
                  className="w-20 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                  placeholder="X"
                />
                <input
                  type="number"
                  value={mouseY}
                  onChange={(e) => setMouseY(Number(e.target.value))}
                  className="w-20 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                  placeholder="Y"
                />
                <button
                  onClick={() => void handleRunMouse()}
                  disabled={busy}
                  className="rounded-lg bg-cyan-500/20 px-3 py-1 font-semibold text-cyan-200 hover:bg-cyan-500/30"
                >
                  Send
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <Keyboard className="h-3.5 w-3.5 text-emerald-400" />
                Keyboard & Hotkeys
              </div>
              <div className="space-y-2 text-xs">
                <div className="flex gap-2">
                  <input
                    value={keyText}
                    onChange={(e) => setKeyText(e.target.value)}
                    placeholder="Text to type (supports Arabic & English)..."
                    className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                  />
                  <input
                    dir="ltr"
                    value={keyCombo}
                    onChange={(e) => setKeyCombo(e.target.value)}
                    placeholder="ctrl+c / enter"
                    className="w-28 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                  />
                  <button
                    onClick={() => void handleRunKeyboard()}
                    disabled={busy || (!keyText.trim() && !keyCombo.trim())}
                    className="rounded-lg bg-emerald-500/20 px-3 py-1 font-semibold text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40"
                  >
                    Send
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Running Processes + Approval Queue / Audit Feed */}
        <div className="space-y-5 lg:col-span-5">
          <div className="glass-card rounded-2xl p-5">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
              <ShieldAlert className="h-4 w-4 text-amber-400" />
              Pending & Recent PC Actions
            </h3>
            <div className="max-h-56 space-y-2 overflow-y-auto text-xs">
              {(status?.actions ?? []).length === 0 ? (
                <p className="text-slate-500">No PC actions recorded yet.</p>
              ) : (
                (status?.actions ?? []).map((act) => (
                  <div
                    key={act.id}
                    className={`rounded-xl border p-2.5 ${
                      act.risk_level === "high"
                        ? "border-rose-500/40 bg-rose-950/20"
                        : "border-slate-800 bg-slate-950/70"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-cyan-300">{act.tool}</span>
                      <div className="flex items-center gap-1.5">
                        {act.risk_level === "high" && (
                          <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] text-rose-300">
                            {t.highRiskBadge}
                          </span>
                        )}
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                          {act.status}
                        </span>
                      </div>
                    </div>
                    <pre dir="ltr" className="mt-1 truncate font-mono text-[10px] text-slate-300">
                      {act.preview}
                    </pre>
                    {act.status === "pending" && (
                      <div className="mt-2 flex gap-2">
                        <button
                          onClick={() => void handleActionDecision(act, true)}
                          className="inline-flex items-center gap-1 rounded bg-emerald-500 px-2 py-1 text-[11px] font-semibold text-slate-950 hover:bg-emerald-400"
                        >
                          <Check className="h-3 w-3" /> {t.approveActionBtn}
                        </button>
                        <button
                          onClick={() => void handleActionDecision(act, false)}
                          className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                        >
                          <XCircle className="h-3 w-3 text-rose-400" /> {t.rejectActionBtn}
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="glass-card rounded-2xl p-5">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
              <Activity className="h-4 w-4 text-sky-400" />
              {t.processesTitle}
            </h3>
            <div className="max-h-52 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/70">
              <table dir="ltr" className="w-full text-left font-mono text-[11px]">
                <thead className="sticky top-0 bg-slate-900 text-slate-400">
                  <tr>
                    <th className="px-2.5 py-1.5">Name</th>
                    <th className="px-2.5 py-1.5">PID</th>
                    <th className="px-2.5 py-1.5 text-right">Mem</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-slate-300">
                  {(status?.processes ?? []).map((p) => (
                    <tr key={`${p.pid}-${p.name}`} className="hover:bg-slate-900/70">
                      <td className="max-w-[140px] truncate px-2.5 py-1">{p.name}</td>
                      <td className="px-2.5 py-1 text-slate-400">{p.pid}</td>
                      <td className="px-2.5 py-1 text-right text-cyan-300">{p.memory_mb} MB</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
