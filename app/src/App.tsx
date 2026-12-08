import { useEffect, useState } from "react";
import {
  Cpu,
  Globe,
  Image as ImageIcon,
  KeyRound,
  LayoutDashboard,
  MessageSquare,
  Plug,
  Radio,
  Settings,
  Video,
} from "lucide-react";
import { api } from "./api";
import { BrowserView } from "./components/BrowserView";
import { ChatView } from "./components/ChatView";
import { DashboardView } from "./components/DashboardView";
import { IntegrationsView } from "./components/IntegrationsView";
import { KeyVaultView } from "./components/KeyVaultView";
import { MediaStudioView } from "./components/MediaStudioView";
import { SettingsView } from "./components/SettingsView";
import { WebBridgeView } from "./components/WebBridgeView";
import { STRINGS } from "./i18n";
import type {
  CapabilityModule,
  HealthResponse,
  IntegrationsResponse,
  KeyInventoryResponse,
  Language,
  PresetItem,
  StatsResponse,
  StudioSettings,
  TabId,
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
  const [busyGateway, setBusyGateway] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const lang: Language = health?.settings.language ?? "ar";
  const t = STRINGS[lang];

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  }, [lang]);

  const refreshAll = async () => {
    try {
      const [h, s, l, k, p, i, c] = await Promise.all([
        api.health(),
        api.getStats(),
        api.gatewayLogs(),
        api.getKeys(),
        api.getPresets(),
        api.getIntegrations(),
        api.capabilities(),
      ]);
      setHealth(h);
      setStats(s);
      setLogs(l.lines);
      setKeys(k);
      setPresets(p.presets);
      setIntegrations(i);
      setCapabilities(c.modules);
      setApiError(null);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Backend unavailable");
    }
  };

  useEffect(() => {
    void refreshAll();
    const timer = setInterval(() => {
      void Promise.all([api.health(), api.gatewayLogs(), api.getStats()])
        .then(([h, l, s]) => {
          setHealth(h);
          setLogs(l.lines);
          setStats(s);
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

  const navItems: Array<{ id: TabId; label: string; icon: typeof LayoutDashboard }> = [
    { id: "dashboard", label: t.navDashboard, icon: LayoutDashboard },
    { id: "chat", label: t.navChat, icon: MessageSquare },
    { id: "browser", label: t.navBrowser, icon: Globe },
    { id: "bridge", label: t.navBridge, icon: Radio },
    { id: "images", label: t.navImages, icon: ImageIcon },
    { id: "videos", label: t.navVideos, icon: Video },
    { id: "keys", label: t.navKeys, icon: KeyRound },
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

  return (
    <div className="flex min-h-screen bg-slate-950 text-slate-100">
      <aside className="flex w-64 shrink-0 flex-col border-e border-slate-800/80 bg-slate-950 p-4">
        <div className="mb-6 flex items-center gap-3 px-2">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-400 to-cyan-500 text-slate-950">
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
                className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                  active
                    ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30"
                    : "text-slate-400 hover:bg-slate-900 hover:text-slate-100"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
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
            stats={stats}
            logs={logs}
            busy={busyGateway}
            onStart={() => void handleGatewayAction("start")}
            onStop={() => void handleGatewayAction("stop")}
            onRestart={() => void handleGatewayAction("restart")}
            onResetStats={async () => {
              setStats(await api.resetStats());
            }}
          />
        )}

        {tab === "chat" && (
          <ChatView
            t={t}
            models={health?.models ?? []}
            keyInventory={keys}
            onStatsRefresh={() => void api.getStats().then(setStats)}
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
  );
}

export default App;
