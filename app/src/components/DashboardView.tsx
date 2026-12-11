import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Check,
  Copy,
  Download,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  KeyRound,
  Pause,
  Play,
  Puzzle,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Zap,
} from "lucide-react";
import { api } from "../api";
import type {
  BridgeStatusResponse,
  BrowserState,
  GatewayStatus,
  KeyInventoryResponse,
  PresetItem,
  StatsResponse,
  TabId,
  WorkspaceRecentFolder,
} from "../types";

interface DashboardViewProps {
  t: Record<string, string>;
  gateway: GatewayStatus;
  activePreset: string;
  presets: PresetItem[];
  keys: KeyInventoryResponse | null;
  bridgeStatus: BridgeStatusResponse | null;
  browserState: BrowserState | null;
  recentWorkspaces: WorkspaceRecentFolder[];
  stats: StatsResponse | null;
  logs: string[];
  busy: boolean;
  onStart: () => void;
  onStop: () => void;
  onRestart: () => void;
  onResetStats: () => void;
  onApplyPreset: (preset: string) => void;
  onNavigateTab: (tab: TabId) => void;
  onOpenFolderInChat: (folderPath?: string) => void;
  onOpenQuickAddon: (subTab?: "companion" | "install") => void;
}

export function DashboardView({
  t,
  gateway,
  activePreset,
  presets,
  keys,
  bridgeStatus,
  browserState,
  recentWorkspaces,
  stats,
  logs,
  busy,
  onStart,
  onStop,
  onRestart,
  onResetStats,
  onApplyPreset,
  onNavigateTab,
  onOpenFolderInChat,
  onOpenQuickAddon,
}: DashboardViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [logFilter, setLogFilter] = useState("");
  const [pauseScroll, setPauseScroll] = useState(false);
  const logsEndRef = useRef<HTMLDivElement | null>(null);

  const total = stats?.total_requests ?? 0;
  const successes = stats?.successful_requests ?? 0;
  const fallbacks = stats?.fallback_requests ?? 0;
  const failures = stats?.failed_requests ?? 0;
  const successRate = total > 0 ? Math.round((successes / total) * 100) : 0;
  const directRate =
    total > 0 ? Math.max(0, Math.round(((successes - fallbacks) / total) * 100)) : 0;
  const fallbackRate =
    total > 0 ? Math.min(100 - directRate, Math.round((fallbacks / total) * 100)) : 0;

  const isRunning = gateway.status === "running";
  const isStarting = gateway.status === "starting";

  useEffect(() => {
    if (!pauseScroll) {
      logsEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs.length, pauseScroll]);

  const filteredLogs = useMemo(() => {
    const q = logFilter.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter((line) => line.toLowerCase().includes(q));
  }, [logs, logFilter]);

  const copyValue = async (id: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const statusMeta = {
    running: {
      label: t.gatewayRunning,
      dot: "bg-emerald-400 animate-pulse",
      pill: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
    },
    starting: {
      label: t.gatewayStarting,
      dot: "bg-amber-400 animate-pulse",
      pill: "bg-amber-500/15 text-amber-300 border-amber-500/30",
    },
    stopped: {
      label: t.gatewayStopped,
      dot: "bg-slate-400",
      pill: "bg-slate-800/80 text-slate-300 border-slate-700",
    },
    error: {
      label: t.gatewayError,
      dot: "bg-rose-400",
      pill: "bg-rose-500/15 text-rose-300 border-rose-500/30",
    },
  }[gateway.status];

  const ringRadius = 40;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const directDash = (directRate / 100) * ringCircumference;
  const fallbackDash = (fallbackRate / 100) * ringCircumference;

  const configuredProviders = (keys?.providers ?? []).filter((p) => p.configured);

  return (
    <div className="space-y-6">
      {/* Hero Gateway Control Strip */}
      <div className="glass-card relative overflow-hidden rounded-3xl p-6">
        <div className="pointer-events-none absolute -end-16 -top-16 h-52 w-52 rounded-full bg-emerald-500/10 blur-3xl" />
        <div className="relative flex flex-wrap items-center justify-between gap-5">
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-400/20 to-cyan-500/20 text-emerald-300 ring-1 ring-emerald-400/30">
                <Server className="h-5 w-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-lg font-bold tracking-tight text-white">
                    {t.commandCenterTitle}
                  </h2>
                  <span
                    className={`inline-flex items-center gap-2 rounded-full border px-3 py-0.5 text-xs font-medium ${statusMeta.pill}`}
                  >
                    <span className={`h-2 w-2 rounded-full ${statusMeta.dot}`} />
                    {statusMeta.label}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  <button
                    onClick={() => void copyValue("gw-url", gateway.url)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-950/70 px-2 py-0.5 font-mono text-emerald-300 hover:border-emerald-500/40"
                  >
                    <span dir="ltr">{gateway.url}</span>
                    {copiedId === "gw-url" ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3 text-slate-400" />
                    )}
                  </button>
                  {keys?.master_key.value && (
                    <button
                      onClick={() => void copyValue("master-key", keys.master_key.value)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-950/70 px-2 py-0.5 font-mono text-cyan-300 hover:border-cyan-500/40"
                    >
                      <KeyRound className="h-3 w-3" />
                      <span dir="ltr">{keys.master_key.masked}</span>
                      {copiedId === "master-key" ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3 text-slate-400" />
                      )}
                    </button>
                  )}
                  {gateway.pid && <span className="font-mono">PID {gateway.pid}</span>}
                </div>
              </div>
            </div>
            {gateway.last_error && (
              <p className="rounded-lg bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300">
                {gateway.last_error}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {presets.length > 0 && (
              <select
                value={activePreset}
                onChange={(e) => onApplyPreset(e.target.value)}
                disabled={busy}
                className="rounded-xl border border-slate-700 bg-slate-950/90 px-3 py-2 text-xs font-medium text-slate-200 focus:border-emerald-500 focus:outline-none"
              >
                {presets.map((p) => (
                  <option key={p.name} value={p.name}>
                    {t.dashboardPresetLabel}: {p.name}
                  </option>
                ))}
              </select>
            )}

            {!isRunning && !isStarting ? (
              <button
                onClick={onStart}
                disabled={busy}
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 px-4 py-2 text-sm font-semibold text-slate-950 shadow-lg shadow-emerald-500/20 transition hover:brightness-110 disabled:opacity-50"
              >
                <Play className="h-4 w-4" />
                {t.startGateway}
              </button>
            ) : (
              <>
                <button
                  onClick={onRestart}
                  disabled={busy}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800/90 px-3.5 py-2 text-sm font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
                >
                  <RefreshCw className="h-4 w-4" />
                  {t.restartGateway}
                </button>
                <button
                  onClick={onStop}
                  disabled={busy}
                  className="inline-flex items-center gap-2 rounded-xl bg-rose-500/20 px-3.5 py-2 text-sm font-medium text-rose-300 ring-1 ring-rose-500/30 transition hover:bg-rose-500/30 disabled:opacity-50"
                >
                  <Square className="h-4 w-4" />
                  {t.stopGateway}
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Quick Launch Command Dock */}
      <div>
        <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
          <Zap className="h-3.5 w-3.5 text-emerald-400" />
          <span>{t.quickActionsDock}</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          <QuickActionCard
            icon={<Terminal className="h-5 w-5 text-emerald-300" />}
            title={t.navComputer}
            subtitle={t.quickComputerSubtitle}
            accent="hover:border-emerald-500/40"
            onClick={() => onNavigateTab("computer")}
          />
          <QuickActionCard
            icon={<FolderOpen className="h-5 w-5 text-emerald-300" />}
            title={t.openFolderChat}
            subtitle={recentWorkspaces[0]?.name || t.workspaceApprovalsSubtitle}
            accent="hover:border-emerald-500/40"
            onClick={() => onOpenFolderInChat()}
          />
          <QuickActionCard
            icon={<Puzzle className="h-5 w-5 text-cyan-300" />}
            title={t.quickExtensionTitle}
            subtitle={`${bridgeStatus?.connected_extensions ?? 0} ${t.connectedCount}`}
            accent="hover:border-cyan-500/40"
            onClick={() => onOpenQuickAddon("install")}
          />
          <QuickActionCard
            icon={<Radio className="h-5 w-5 text-indigo-300" />}
            title={t.navBridge}
            subtitle={`${bridgeStatus?.targets.length ?? 0} ${t.activeTabsCount}`}
            accent="hover:border-indigo-500/40"
            onClick={() => onNavigateTab("bridge")}
          />
          <QuickActionCard
            icon={<Globe className="h-5 w-5 text-sky-300" />}
            title={t.navBrowser}
            subtitle={browserState?.active ? browserState.engine : t.browserReady}
            accent="hover:border-sky-500/40"
            onClick={() => onNavigateTab("browser")}
          />
          <QuickActionCard
            icon={<ImageIcon className="h-5 w-5 text-amber-300" />}
            title={t.navImages}
            subtitle={t.mediaProvidersShort}
            accent="hover:border-amber-500/40"
            onClick={() => onNavigateTab("images")}
          />
        </div>
      </div>

      {/* KPI + SVG Ring + Breakdown Bento Grid */}
      <div className="grid gap-5 lg:grid-cols-12">
        {/* SVG Reliability Donut + KPIs */}
        <div className="glass-card flex flex-col justify-between rounded-2xl p-5 lg:col-span-5">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">{t.successRingTitle}</h3>
            {total > 0 && (
              <button
                onClick={onResetStats}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                <RotateCcw className="h-3 w-3" />
                {t.resetStats}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-6">
            <div className="relative h-28 w-28 shrink-0">
              <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90">
                <circle
                  cx="50"
                  cy="50"
                  r={ringRadius}
                  fill="none"
                  stroke="rgba(30, 41, 59, 0.9)"
                  strokeWidth="10"
                />
                {total > 0 && (
                  <>
                    <circle
                      cx="50"
                      cy="50"
                      r={ringRadius}
                      fill="none"
                      stroke="#10b981"
                      strokeWidth="10"
                      strokeDasharray={`${directDash} ${ringCircumference}`}
                      strokeLinecap="round"
                    />
                    {fallbackDash > 0 && (
                      <circle
                        cx="50"
                        cy="50"
                        r={ringRadius}
                        fill="none"
                        stroke="#f59e0b"
                        strokeWidth="10"
                        strokeDasharray={`${fallbackDash} ${ringCircumference}`}
                        strokeDashoffset={-directDash}
                        strokeLinecap="round"
                      />
                    )}
                  </>
                )}
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-xl font-bold text-white">
                  {total > 0 ? `${successRate}%` : "—"}
                </span>
                <span className="text-[10px] text-slate-400">{t.successShort}</span>
              </div>
            </div>

            <div className="grid flex-1 grid-cols-2 gap-3 text-xs">
              <MetricTile label={t.totalRequests} value={String(total)} />
              <MetricTile
                label={t.fallbacksSaved}
                value={String(fallbacks)}
                accent="text-amber-300"
              />
              <MetricTile
                label={t.avgLatency}
                value={total > 0 ? `${stats?.avg_latency_ms ?? 0} ms` : "—"}
                accent="text-cyan-300"
              />
              <MetricTile
                label={t.totalTokens}
                value={(stats?.total_tokens ?? 0).toLocaleString()}
                accent="text-emerald-300"
              />
            </div>
          </div>

          <div className="mt-4 flex flex-wrap gap-4 border-t border-slate-800/80 pt-3 text-[11px] text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              {t.directOk}: {Math.max(0, successes - fallbacks)}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-amber-500" />
              {t.fallbackSavedShort}: {fallbacks}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-rose-500" />
              {t.failedShort}: {failures}
            </span>
          </div>
        </div>

        {/* Provider & Model Group Analytics */}
        <div className="glass-card rounded-2xl p-5 lg:col-span-7">
          <div className="mb-4 flex items-center gap-2">
            <Activity className="h-4 w-4 text-cyan-400" />
            <h3 className="text-sm font-semibold text-white">
              {t.providerBreakdown} · {t.modelGroupsChartTitle}
            </h3>
          </div>

          {!stats || (stats.by_provider.length === 0 && stats.by_model_group.length === 0) ? (
            <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-slate-800 px-4 text-center text-xs text-slate-500">
              {t.noRequestsYet}
            </div>
          ) : (
            <div className="grid gap-5 md:grid-cols-2">
              <div className="space-y-2.5">
                {stats.by_provider.map((item) => {
                  const pct = total > 0 ? Math.round((item.requests / total) * 100) : 0;
                  return (
                    <div key={item.provider} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold uppercase text-slate-200">
                          {item.provider}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {item.requests} {t.requestsShort} · {item.avg_latency_ms}ms
                        </span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-slate-800/90">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-cyan-400"
                          style={{ width: `${Math.max(5, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-2">
                {stats.by_model_group.map((mg) => (
                  <div
                    key={mg.model_group}
                    className="flex items-center justify-between rounded-xl border border-slate-800/80 bg-slate-950/60 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-mono font-medium text-emerald-300">
                        {mg.model_group}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {mg.requests} {t.requestsShort} · {mg.fallbacks} {t.fallbacksShort}
                      </div>
                    </div>
                    <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-200">
                      {mg.total_tokens.toLocaleString()} tok
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* System Matrix + Quick Extension Card + Recent Workspaces */}
      <div className="grid gap-5 lg:grid-cols-3">
        {/* Configured Providers Matrix */}
        <div className="glass-card rounded-2xl p-5">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-white">{t.systemMatrixTitle}</h3>
            </div>
            <button
              onClick={() => onNavigateTab("keys")}
              className="text-xs text-cyan-300 hover:underline"
            >
              {t.navKeys}
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {(keys?.providers ?? []).map((p) => (
              <div
                key={p.provider}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs ${
                  p.configured
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                    : "border-slate-800 bg-slate-950/70 text-slate-500"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    p.configured ? "bg-emerald-400" : "bg-slate-600"
                  }`}
                />
                <span>{p.label}</span>
                {p.configured && (
                  <span className="rounded bg-slate-950/60 px-1 text-[10px]">
                    {p.key_count}
                  </span>
                )}
              </div>
            ))}
          </div>
          {configuredProviders.length === 0 && (
            <p className="mt-3 text-xs text-amber-300/90">
              {t.noKeysWarn} — or attach a Web Chat Bridge tab.
            </p>
          )}
        </div>

        {/* One-Click Chrome/Edge Extension Quick Install */}
        <div className="glass-card flex flex-col justify-between rounded-2xl p-5">
          <div>
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Puzzle className="h-4 w-4 text-cyan-400" />
                <h3 className="text-sm font-semibold text-white">
                  {t.quickExtensionTitle}
                </h3>
              </div>
              <span className="rounded-full bg-cyan-500/15 px-2 py-0.5 text-[10px] text-cyan-300">
                Chrome / Edge
              </span>
            </div>
            <p className="text-xs leading-relaxed text-slate-400">
              Side Panel AI companion + Web Chat Bridge. Install once or use the built-in quick add-on anywhere inside SmartCore.
            </p>
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            {window.smartcoreDesktop?.openExtensionFolder && (
              <button
                onClick={() => void window.smartcoreDesktop?.openExtensionFolder?.()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {t.openExtFolderBtn}
              </button>
            )}
            <a
              href={api.extensionZipUrl()}
              download="smartcore-extension.zip"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              {t.downloadExtZipBtn}
            </a>
            <button
              onClick={() => onOpenQuickAddon("companion")}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-300 hover:bg-emerald-500/20"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {t.quickAddonBtn}
            </button>
          </div>
        </div>

        {/* Recent Local Workspace Folders */}
        <div className="glass-card flex flex-col justify-between rounded-2xl p-5">
          <div>
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FolderOpen className="h-4 w-4 text-emerald-400" />
                <h3 className="text-sm font-semibold text-white">{t.workspaceFolder}</h3>
              </div>
              <button
                onClick={() => onOpenFolderInChat()}
                className="text-xs text-emerald-300 hover:underline"
              >
                + {t.selectFolder}
              </button>
            </div>

            {recentWorkspaces.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-800 p-4 text-xs text-slate-500">
                {t.noFolderAttached}
              </p>
            ) : (
              <div className="space-y-1.5">
                {recentWorkspaces.slice(0, 4).map((w) => (
                  <button
                    key={w.path}
                    onClick={() => onOpenFolderInChat(w.path)}
                    className="flex w-full items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-start text-xs hover:border-emerald-500/40 hover:bg-slate-900"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-slate-200">{w.name}</div>
                      <div dir="ltr" className="truncate font-mono text-[10px] text-slate-500">
                        {w.path}
                      </div>
                    </div>
                    <span className="ms-2 shrink-0 text-emerald-400">{t.openShort} →</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Color-Coded Searchable Gateway Telemetry Log */}
      <div className="glass-card rounded-2xl p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-white">{t.gatewayLogs}</h3>
            <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-400">
              {filteredLogs.length}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute start-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
              <input
                value={logFilter}
                onChange={(e) => setLogFilter(e.target.value)}
                placeholder={t.filterLogsPlaceholder}
                className="rounded-lg border border-slate-700 bg-slate-950 py-1 pe-3 ps-8 text-xs text-slate-200 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
              />
            </div>
            <button
              onClick={() => setPauseScroll((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
            >
              {pauseScroll ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
              {pauseScroll ? t.resumeScroll : t.pauseScroll}
            </button>
            <button
              onClick={() => void copyValue("logs", filteredLogs.join("\n"))}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
            >
              {copiedId === "logs" ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              {copiedId === "logs" ? t.copied : t.copy}
            </button>
          </div>
        </div>

        <div
          dir="ltr"
          className="h-52 overflow-y-auto rounded-xl border border-slate-800/90 bg-slate-950/90 p-3 font-mono text-xs leading-relaxed"
        >
          {filteredLogs.length === 0 ? (
            <span className="text-slate-600">{t.noMatchingLogs}</span>
          ) : (
            filteredLogs.map((line, i) => {
              const lower = line.toLowerCase();
              const colorClass =
                lower.includes("error") || lower.includes("fail") || lower.includes("traceback")
                  ? "text-rose-300"
                  : lower.includes("warn") || lower.includes("429")
                  ? "text-amber-300"
                  : lower.includes("info") || lower.includes(" 200")
                  ? "text-emerald-300/90"
                  : "text-slate-300";
              return (
                <div key={i} className={`whitespace-pre-wrap break-all ${colorClass}`}>
                  {line}
                </div>
              );
            })
          )}
          <div ref={logsEndRef} />
        </div>
      </div>
    </div>
  );
}

function QuickActionCard({
  icon,
  title,
  subtitle,
  accent,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  accent: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`glass-card flex flex-col items-start gap-2 rounded-2xl p-4 text-start transition hover:-translate-y-0.5 ${accent}`}
    >
      <div className="rounded-xl bg-slate-900/90 p-2 ring-1 ring-slate-800">{icon}</div>
      <div>
        <div className="text-sm font-semibold text-white">{title}</div>
        <div className="mt-0.5 truncate text-[11px] text-slate-400">{subtitle}</div>
      </div>
    </button>
  );
}

function MetricTile({
  label,
  value,
  accent = "text-white",
}: {
  label: string;
  value: string;
  accent?: string;
}) {
  return (
    <div className="rounded-xl border border-slate-800/80 bg-slate-950/60 p-3">
      <div className="text-[11px] text-slate-400">{label}</div>
      <div className={`mt-1 text-lg font-bold tracking-tight ${accent}`}>{value}</div>
    </div>
  );
}
