import { useEffect, useState } from "react";
import {
  Command,
  Cpu,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  KeyRound,
  LayoutDashboard,
  Menu,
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
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [busyGateway, setBusyGateway] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const lang: Language = health?.settings.language === "en" ? "en" : "ar";
  const t = STRINGS[lang];

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  }, [lang]);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setCmdOpen(false);
        setMobileNavOpen(false);
      }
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
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Gateway action failed");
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

  const navGroups = [
    { label: t.navGroupWorkspace, ids: ["dashboard", "chat"] as TabId[] },
    { label: t.navGroupTools, ids: ["computer", "browser", "bridge"] as TabId[] },
    { label: t.navGroupStudio, ids: ["images", "videos"] as TabId[] },
    { label: t.navGroupManage, ids: ["keys", "integrations", "settings"] as TabId[] },
  ];

  const defaultSettings: StudioSettings = health?.settings ?? {
    language: "ar",
    auto_start_gateway: false,
    allow_partial_providers: true,
    host: "127.0.0.1",
    port: 4000,
  };

  const activeNav = navItems.find((n) => n.id === tab);
  const shortcutLabel =
    window.smartcoreDesktop?.platform === "darwin" || navigator.platform.toLowerCase().includes("mac")
      ? "⌘K"
      : "Ctrl K";

  return (
    <div className="bg-command-surface flex min-h-dvh bg-slate-950 text-slate-100">
      {mobileNavOpen && (
        <button
          type="button"
          aria-label={t.closeMenu}
          onClick={() => setMobileNavOpen(false)}
          className="fixed inset-0 z-40 bg-slate-950/70 backdrop-blur-sm lg:hidden"
        />
      )}

      <aside
        aria-label={t.mobileMenu}
        className={`app-sidebar fixed inset-y-0 start-0 z-50 flex w-[18rem] max-w-[86vw] shrink-0 flex-col border-e p-4 transition-transform duration-200 lg:sticky lg:top-0 lg:h-dvh lg:max-w-none lg:translate-x-0 ${
          mobileNavOpen ? "translate-x-0" : lang === "ar" ? "translate-x-full" : "-translate-x-full"
        }`}
      >
        <div className="mb-7 flex items-center justify-between gap-3 px-1">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-300 to-cyan-400 text-slate-950 shadow-lg shadow-emerald-500/15 ring-1 ring-white/20">
              <Cpu className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-bold tracking-tight text-white">SmartCore Studio</h1>
              <p className="mt-0.5 line-clamp-1 text-[11px] leading-4 text-slate-500">{t.brandSubtitle}</p>
            </div>
          </div>
          <button
            type="button"
            aria-label={t.closeMenu}
            onClick={() => setMobileNavOpen(false)}
            className="rounded-xl p-2 text-slate-400 transition hover:bg-white/5 hover:text-white lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav aria-label={t.mobileMenu} className="min-h-0 flex-1 space-y-6 overflow-y-auto px-1">
          {navGroups.map((group) => (
            <section key={group.label}>
              <h2 className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-600">
                {group.label}
              </h2>
              <div className="space-y-1">
                {navItems.filter((item) => group.ids.includes(item.id)).map((item) => {
                  const Icon = item.icon;
                  const active = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={active ? "page" : undefined}
                      onClick={() => {
                        setTab(item.id);
                        setMobileNavOpen(false);
                      }}
                      className={`nav-link flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium ${
                        active ? "nav-link-active" : "text-slate-400 hover:bg-white/[0.04] hover:text-slate-100"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-3">
                        <Icon className={`h-[17px] w-[17px] shrink-0 ${active ? "text-emerald-300" : "text-slate-500"}`} />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.badge && (
                        <span className="ms-2 max-w-[74px] truncate rounded-lg border border-white/[0.06] bg-slate-950/70 px-2 py-0.5 text-[10px] font-semibold text-slate-400">
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </nav>

        <div className="mt-5 space-y-3 border-t border-white/[0.07] pt-4">
          <div className="rounded-2xl border border-white/[0.07] bg-white/[0.025] p-3.5">
            <div className="flex items-center gap-2.5">
              <span className={`h-2 w-2 rounded-full ${health?.gateway.status === "running" ? "bg-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.6)]" : health?.gateway.status === "error" ? "bg-rose-400" : "bg-slate-500"}`} />
              <span className="text-xs font-medium text-slate-200">
                {health?.gateway.status === "running" ? t.gatewayRunning : health?.gateway.status === "starting" ? t.gatewayStarting : health?.gateway.status === "error" ? t.gatewayError : t.gatewayStopped}
              </span>
              <span className="ms-auto text-[10px] text-slate-500">{t.connectedLocal}</span>
            </div>
            <div className="mt-3 flex items-center justify-between gap-3 border-t border-white/[0.06] pt-3 text-[11px]">
              <span className="text-slate-500">SmartCore v{health?.version ?? "2.0.0"}</span>
              <span className="max-w-24 truncate rounded-lg bg-emerald-400/10 px-2 py-1 font-medium text-emerald-300">
                {health?.active_preset ?? "default"}
              </span>
            </div>
          </div>
        </div>
      </aside>

      <div className="flex min-h-dvh min-w-0 flex-1 flex-col">
        <header className="app-topbar sticky top-0 z-30 flex min-h-[68px] items-center justify-between gap-3 border-b px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              aria-label={t.mobileMenu}
              aria-expanded={mobileNavOpen}
              onClick={() => setMobileNavOpen(true)}
              className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-white/[0.08] bg-white/[0.03] text-slate-300 transition hover:bg-white/[0.07] lg:hidden"
            >
              <Menu className="h-[18px] w-[18px]" />
            </button>
            <div className="min-w-0">
              <div className="hidden text-[10px] font-medium uppercase tracking-[0.14em] text-slate-500 sm:block">
                SmartCore Studio <span className="mx-1 text-slate-700">/</span> {activeNav?.label}
              </div>
              <h2 className="truncate text-sm font-semibold text-white sm:mt-1">{activeNav?.label}</h2>
            </div>
            {activeWorkspace && (
              <button
                type="button"
                onClick={() => setTab("chat")}
                title={activeWorkspace.name}
                className="hidden max-w-48 items-center gap-1.5 truncate rounded-full border border-emerald-400/15 bg-emerald-400/[0.07] px-3 py-1.5 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-400/[0.12] md:inline-flex"
              >
                <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{activeWorkspace.name}</span>
              </button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {health && (
              <span className="hidden items-center gap-2 rounded-xl border border-white/[0.07] bg-white/[0.025] px-3 py-2 text-[11px] text-slate-300 md:inline-flex">
                <span className={`h-1.5 w-1.5 rounded-full ${health.gateway.status === "running" ? "bg-emerald-400" : health.gateway.status === "error" ? "bg-rose-400" : "bg-slate-500"}`} />
                {health.gateway.status === "running" ? t.gatewayRunning : health.gateway.status === "starting" ? t.gatewayStarting : health.gateway.status === "error" ? t.gatewayError : t.gatewayStopped}
              </span>
            )}
            <button
              type="button"
              aria-label={t.commandPaletteBtn}
              aria-keyshortcuts="Control+K Meta+K"
              onClick={() => setCmdOpen(true)}
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 text-xs text-slate-300 transition hover:border-white/[0.14] hover:bg-white/[0.06] hover:text-white"
            >
              <Command className="h-4 w-4 text-slate-400" />
              <span className="hidden sm:inline">{t.commandPaletteBtn}</span>
              <kbd className="hidden rounded-md border border-white/[0.08] bg-black/20 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 lg:inline">{shortcutLabel}</kbd>
            </button>
            <button
              type="button"
              aria-label={t.quickAddonBtn}
              onClick={() => {
                setQuickAddonTab("companion");
                setQuickAddonOpen(true);
              }}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-gradient-to-br from-cyan-400 to-emerald-400 px-3 text-xs font-semibold text-slate-950 shadow-lg shadow-emerald-500/10 transition hover:brightness-110 active:scale-[0.98] sm:px-3.5"
            >
              <Puzzle className="h-4 w-4" />
              <span className="hidden sm:inline">{t.quickAddonBtn}</span>
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1680px] flex-1 overflow-y-auto px-4 py-5 sm:px-6 sm:py-6 lg:px-8 lg:py-7">
          {apiError && (
            <div role="alert" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-400/20 bg-rose-400/[0.07] px-4 py-3.5 text-sm text-rose-200">
              <span className="min-w-0">{apiError}</span>
              <button type="button" onClick={() => void refreshAll()} className="rounded-lg border border-rose-300/20 px-3 py-1.5 text-xs font-semibold transition hover:bg-rose-300/10">
                {t.retryConnection}
              </button>
            </div>
          )}
          {!health && !apiError && (
            <div className="glass-card mx-auto mt-12 max-w-xl rounded-3xl p-8 text-center sm:mt-20">
              <div className="mx-auto mb-5 grid h-14 w-14 place-items-center rounded-2xl bg-emerald-400/10 text-emerald-300 ring-1 ring-emerald-300/15">
                <Cpu className="h-6 w-6 animate-pulse" />
              </div>
              <h2 className="text-base font-semibold text-white">SmartCore Studio</h2>
              <p className="mt-2 text-sm text-slate-400">{t.loadingStudio}</p>
              <div className="mx-auto mt-6 h-1.5 max-w-48 overflow-hidden rounded-full bg-white/[0.06]">
                <div className="h-full w-2/3 animate-pulse rounded-full bg-gradient-to-r from-emerald-400 to-cyan-400" />
              </div>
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
        <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-slate-950/70 px-4 pb-8 pt-[12vh] backdrop-blur-sm">
          <button
            type="button"
            aria-label={t.closeMenu}
            onClick={() => setCmdOpen(false)}
            className="absolute inset-0 cursor-default"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t.commandPaletteBtn}
            onClick={(e) => e.stopPropagation()}
            className="glass-card relative z-10 w-full max-w-xl rounded-2xl p-4 shadow-2xl sm:p-5"
          >
            <div className="mb-3 flex items-center gap-2 border-b border-slate-800 pb-2.5">
              <Command className="h-4 w-4 text-emerald-400" />
              <input
                autoFocus
                value={cmdQuery}
                onChange={(e) => setCmdQuery(e.target.value)}
                placeholder={t.palettePlaceholder}
                aria-label={t.palettePlaceholder}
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
