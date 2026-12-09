import { useEffect, useState } from "react";
import {
  Command,
  Cpu,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  KeyRound,
  LayoutDashboard,
  MessageSquare,
  Monitor,
  Plug,
  Puzzle,
  Radio,
  Settings,
  Video,
  X,
} from "lucide-react";
import { api } from "./api";
import { BrowserView } from "./components/BrowserView";
import { ChatView } from "./components/ChatView";
import { ComputerUseView } from "./components/ComputerUseView";
import { DashboardView } from "./components/DashboardView";
import { IntegrationsView } from "./components/IntegrationsView";
import { KeyVaultView } from "./components/KeyVaultView";
import { MediaStudioView } from "./components/MediaStudioView";
import { QuickExtensionDrawer } from "./components/QuickExtensionDrawer";
import { SettingsView } from "./components/SettingsView";
import { WebBridgeView } from "./components/WebBridgeView";
import { STRINGS } from "./i18n";
import type {
  BridgeStatusResponse,
  BrowserState,
  CapabilityModule,
  HealthResponse,
  IntegrationsResponse,
  KeyInventoryResponse,
  Language,
  PresetItem,
  StatsResponse,
  StudioSettings,
  TabId,
  WorkspaceRecentFolder,
  WorkspaceTreeResponse,
} from "./types";

export function App() {
  const [tab, setTab] = useState<TabId>("dashboard");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [keys, setKeys] = useState<KeyInventoryResponse | null>(null);
  const [presets, setPresets] = useState<PresetItem[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationsResponse | null>(null);
  const [capabilities, setCapabilities] = useState<CapabilityModule[]>([]);
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatusResponse | null>(null);
  const [browserState, setBrowserState] = useState<BrowserState | null>(null);
  const [recentWorkspaces, setRecentWorkspaces] = useState<WorkspaceRecentFolder[]>([]);
  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceTreeResponse | null>(null);
  const [quickAddonOpen, setQuickAddonOpen] = useState(false);
  const [quickAddonTab, setQuickAddonTab] = useState<"companion" | "install">("companion");
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState("");
  const [busyGateway, setBusyGateway] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const lang: Language = health?.settings.language ?? "ar";
  const t = STRINGS[lang];

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  }, [lang]);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const refreshAll = async () => {
    try {
      const [h, s, l, k, p, i, c, b, br, rw] = await Promise.all([
        api.health(),
        api.getStats(),
        api.gatewayLogs(),
        api.getKeys(),
        api.getPresets(),
        api.getIntegrations(),
        api.capabilities(),
        api.getBridgeStatus().catch(() => null),
        api.browserStatus().catch(() => null),
        api.recentWorkspaces().catch(() => ({ recent_folders: [] })),
      ]);
      setHealth(h);
      setStats(s);
      setLogs(l.lines);
      setKeys(k);
      setPresets(p.presets);
      setIntegrations(i);
      setCapabilities(c.modules);
      if (b) setBridgeStatus(b);
      if (br) setBrowserState(br);
      setRecentWorkspaces(rw.recent_folders);
      setApiError(null);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Backend unavailable");
    }
  };

  useEffect(() => {
    void refreshAll();
    const timer = setInterval(() => {
      void Promise.all([
        api.health(),
        api.gatewayLogs(),
        api.getStats(),
        api.getBridgeStatus().catch(() => null),
      ])
        .then(([h, l, s, b]) => {
          setHealth(h);
          setLogs(l.lines);
          setStats(s);
          if (b) setBridgeStatus(b);
        })
        .catch(() => undefined);
    }, 3500);
    return () => clearInterval(timer);
  }, []);

  const handleGatewayAction = async (action: "start" | "stop" | "restart") => {
    setBusyGateway(true);
    try {
      if (action === "start") {
        await api.startGateway({
          allow_partial_providers: health?.settings.allow_partial_providers ?? true,
        });
      } else if (action === "stop") {
        await api.stopGateway();
      } else {
        await api.restartGateway({
          allow_partial_providers: health?.settings.allow_partial_providers ?? true,
        });
      }
      await refreshAll();
    } finally {
      setBusyGateway(false);
    }
  };

  const handleAttachWorkspace = async (folderPath: string) => {
    const res = await api.openWorkspace(folderPath);
    setActiveWorkspace(res);
    if (res.recent_folders) setRecentWorkspaces(res.recent_folders);
  };

  const handleOpenFolderFromDashboard = async (folderPath?: string) => {
    if (folderPath) {
      await handleAttachWorkspace(folderPath).catch(() => undefined);
      setTab("chat");
      return;
    }
    if (window.smartcoreDesktop?.selectFolder) {
      const picked = await window.smartcoreDesktop.selectFolder();
      if (picked) {
        await handleAttachWorkspace(picked).catch(() => undefined);
      }
    }
    setTab("chat");
  };

  const configuredKeyCount =
    keys?.providers.reduce((acc, p) => acc + (p.configured ? p.key_count : 0), 0) ?? 0;

  const navItems: Array<{
    id: TabId;
    label: string;
    icon: typeof LayoutDashboard;
    badge?: string;
  }> = [
    {
      id: "dashboard",
      label: t.navDashboard,
      icon: LayoutDashboard,
      badge: health?.gateway.status === "running" ? "LIVE" : undefined,
    },
    {
      id: "chat",
      label: t.navChat,
      icon: MessageSquare,
      badge: activeWorkspace ? activeWorkspace.name : undefined,
    },
    { id: "computer", label: t.navComputer, icon: Monitor },
    { id: "browser", label: t.navBrowser, icon: Globe },
    {
      id: "bridge",
      label: t.navBridge,
      icon: Radio,
      badge:
        (bridgeStatus?.targets.length ?? 0) > 0
          ? String(bridgeStatus?.targets.length)
          : undefined,
    },
    { id: "images", label: t.navImages, icon: ImageIcon },
    { id: "videos", label: t.navVideos, icon: Video },
    {
      id: "keys",
      label: t.navKeys,
      icon: KeyRound,
      badge: configuredKeyCount > 0 ? String(configuredKeyCount) : undefined,
    },
    { id: "integrations", label: t.navIntegrations, icon: Plug },
    { id: "settings", label: t.navSettings, icon: Settings },
  ];

  const defaultSettings: StudioSettings = health?.settings ?? {
    language: "ar",
    auto_start_gateway: false,
    allow_partial_providers: true,
    host: "127.0.0.1",
    port: 4000,
  };

  const activeNav = navItems.find((n) => n.id === tab);

  return (
    <div className="bg-command-surface flex min-h-screen bg-slate-950 text-slate-100">
      <aside className="flex w-64 shrink-0 flex-col border-e border-slate-800/80 bg-slate-950/90 p-4 backdrop-blur-md">
        <div className="mb-6 flex items-center gap-3 px-2">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-400 to-cyan-500 text-slate-950 shadow-lg shadow-emerald-500/20">
            <Cpu className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-sm font-bold tracking-tight text-white">
              SmartCore Studio
            </h1>
            <p className="text-[11px] text-slate-400">{t.brandSubtitle}</p>
          </div>
        </div>

        <nav className="flex-1 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                  active
                    ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30"
                    : "text-slate-400 hover:bg-slate-900 hover:text-slate-100"
                }`}
              >
                <span className="flex min-w-0 items-center gap-3">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge && (
                  <span className="ms-2 max-w-[74px] truncate rounded-md bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-300 ring-1 ring-slate-800">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-xs text-slate-400">
          <div className="flex items-center justify-between">
            <span>SmartCore v{health?.version ?? "2.0.0"}</span>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-emerald-300">
              {health?.active_preset ?? "default"}
            </span>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Global Top Command Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-slate-950/75 px-6 py-3 backdrop-blur-md">
          <div className="flex items-center gap-3">
            <h2 className="text-sm font-bold text-white">{activeNav?.label}</h2>
            {activeWorkspace && (
              <button
                onClick={() => setTab("chat")}
                className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] text-emerald-300"
              >
                <FolderOpen className="h-3 w-3" />
                {activeWorkspace.name}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setCmdOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/90 px-3 py-1.5 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
            >
              <Command className="h-3.5 w-3.5 text-slate-400" />
              <span>{t.commandPaletteBtn}</span>
            </button>

            <button
              onClick={() => {
                setQuickAddonTab("companion");
                setQuickAddonOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-500/30 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
            >
              <Puzzle className="h-3.5 w-3.5" />
              <span>{t.quickAddonBtn}</span>
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-6">
          {apiError && (
            <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
              {apiError}
            </div>
          )}

          {tab === "dashboard" && health && (
            <DashboardView
              t={t}
              gateway={health.gateway}
              activePreset={health.active_preset}
              presets={presets}
              keys={keys}
              bridgeStatus={bridgeStatus}
              browserState={browserState}
              recentWorkspaces={recentWorkspaces}
              stats={stats}
              logs={logs}
              busy={busyGateway}
              onStart={() => void handleGatewayAction("start")}
              onStop={() => void handleGatewayAction("stop")}
              onRestart={() => void handleGatewayAction("restart")}
              onResetStats={async () => {
                setStats(await api.resetStats());
              }}
              onApplyPreset={(presetName) =>
                void api.applyPreset(presetName).then(() => refreshAll())
              }
              onNavigateTab={(next) => setTab(next)}
              onOpenFolderInChat={(p) => void handleOpenFolderFromDashboard(p)}
              onOpenQuickAddon={(sub) => {
                setQuickAddonTab(sub || "companion");
                setQuickAddonOpen(true);
              }}
            />
          )}

          {tab === "chat" && (
            <ChatView
              t={t}
              models={health?.models ?? []}
              keyInventory={keys}
              activeWorkspace={activeWorkspace}
              recentWorkspaces={recentWorkspaces}
              onAttachWorkspace={handleAttachWorkspace}
              onClearWorkspace={() => setActiveWorkspace(null)}
              onStatsRefresh={() => void api.getStats().then(setStats)}
            />
          )}

          {tab === "computer" && (
            <ComputerUseView
              t={t}
              onOpenFolderInChat={(p) => void handleOpenFolderFromDashboard(p)}
            />
          )}

          {tab === "browser" && (
            <BrowserView t={t} models={health?.models ?? []} />
          )}

          {tab === "bridge" && (
            <WebBridgeView t={t} onRefreshAll={() => void refreshAll()} />
          )}

          {tab === "images" && (
            <MediaStudioView mode="image" t={t} />
          )}

          {tab === "videos" && (
            <MediaStudioView mode="video" t={t} />
          )}

          {tab === "keys" && (
            <KeyVaultView
              t={t}
              lang={lang}
              inventory={keys}
              presets={presets}
              activePreset={health?.active_preset ?? "default"}
              onRefresh={() => void refreshAll()}
            />
          )}

          {tab === "integrations" && (
            <IntegrationsView t={t} integrations={integrations} />
          )}

          {tab === "settings" && (
            <SettingsView
              t={t}
              settings={defaultSettings}
              capabilities={capabilities}
              onSaved={(next) => {
                setHealth((prev) => (prev ? { ...prev, settings: next } : prev));
              }}
            />
          )}
        </main>
      </div>

      {/* In-App Quick Companion & Extension Add-on Drawer */}
      <QuickExtensionDrawer
        open={quickAddonOpen}
        initialTab={quickAddonTab}
        t={t}
        models={health?.models ?? []}
        bridgeStatus={bridgeStatus}
        browserState={browserState}
        activeWorkspace={activeWorkspace}
        onClose={() => setQuickAddonOpen(false)}
        onRefreshBridge={() => void refreshAll()}
      />

      {/* Command Palette (Ctrl+K) */}
      {cmdOpen && (
        <div
          onClick={() => setCmdOpen(false)}
          className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/70 pt-24 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="glass-card w-full max-w-lg rounded-2xl p-4 shadow-2xl"
          >
            <div className="mb-3 flex items-center gap-2 border-b border-slate-800 pb-2.5">
              <Command className="h-4 w-4 text-emerald-400" />
              <input
                autoFocus
                value={cmdQuery}
                onChange={(e) => setCmdQuery(e.target.value)}
                placeholder="Jump to tab or action..."
                className="flex-1 bg-transparent text-sm text-white placeholder-slate-500 focus:outline-none"
              />
              <button onClick={() => setCmdOpen(false)} className="text-slate-400 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-72 space-y-1 overflow-y-auto text-xs">
              {navItems
                .filter((n) => n.label.toLowerCase().includes(cmdQuery.toLowerCase()) || n.id.includes(cmdQuery.toLowerCase()))
                .map((n) => {
                  const Icon = n.icon;
                  return (
                    <button
                      key={n.id}
                      onClick={() => {
                        setTab(n.id);
                        setCmdOpen(false);
                        setCmdQuery("");
                      }}
                      className="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-slate-200 hover:bg-slate-800/80"
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon className="h-4 w-4 text-emerald-400" />
                        <span>{n.label}</span>
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">{n.id}</span>
                    </button>
                  );
                })}
              <button
                onClick={() => {
                  setCmdOpen(false);
                  void handleOpenFolderFromDashboard();
                }}
                className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-emerald-300 hover:bg-emerald-500/10"
              >
                <FolderOpen className="h-4 w-4" />
                <span>{t.openFolderChat}</span>
              </button>
              <button
                onClick={() => {
                  setCmdOpen(false);
                  setQuickAddonTab("install");
                  setQuickAddonOpen(true);
                }}
                className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-cyan-300 hover:bg-cyan-500/10"
              >
                <Puzzle className="h-4 w-4" />
                <span>{t.quickExtensionTitle}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
