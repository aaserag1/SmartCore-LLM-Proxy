import {
  Activity,
  Play,
  RefreshCw,
  RotateCcw,
  Server,
  Square,
  Terminal,
} from "lucide-react";
import type { GatewayStatus, StatsResponse } from "../types";

interface DashboardViewProps {
  t: Record<string, string>;
  gateway: GatewayStatus;
  activePreset: string;
  stats: StatsResponse | null;
  logs: string[];
  busy: boolean;
  onStart: () => void;
  onStop: () => void;
  onRestart: () => void;
  onResetStats: () => void;
}

export function DashboardView({
  t,
  gateway,
  activePreset,
  stats,
  logs,
  busy,
  onStart,
  onStop,
  onRestart,
  onResetStats,
}: DashboardViewProps) {
  const total = stats?.total_requests ?? 0;
  const successes = stats?.successful_requests ?? 0;
  const successRate = total > 0 ? `${Math.round((successes / total) * 100)}%` : "—";
  const isRunning = gateway.status === "running";
  const isStarting = gateway.status === "starting";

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
      pill: "bg-slate-800 text-slate-300 border-slate-700",
    },
    error: {
      label: t.gatewayError,
      dot: "bg-rose-400",
      pill: "bg-rose-500/15 text-rose-300 border-rose-500/30",
    },
  }[gateway.status];

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-3">
              <Server className="h-5 w-5 text-emerald-400" />
              <h2 className="text-lg font-semibold text-white">SmartCore Gateway</h2>
              <span
                className={`inline-flex items-center gap-2 rounded-full border px-3 py-0.5 text-xs font-medium ${statusMeta.pill}`}
              >
                <span className={`h-2 w-2 rounded-full ${statusMeta.dot}`} />
                {statusMeta.label}
              </span>
            </div>
            <p className="text-sm text-slate-400">
              <code className="rounded bg-slate-800 px-1.5 py-0.5 text-emerald-300">
                {gateway.url}
              </code>{" "}
              · Preset:{" "}
              <span className="font-medium text-slate-200">{activePreset}</span>
              {gateway.pid ? ` · PID ${gateway.pid}` : ""}
            </p>
            {gateway.last_error && (
              <p className="text-xs text-rose-400">{gateway.last_error}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isRunning && !isStarting ? (
              <button
                onClick={onStart}
                disabled={busy}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-medium text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
              >
                <Play className="h-4 w-4" />
                {t.startGateway}
              </button>
            ) : (
              <>
                <button
                  onClick={onRestart}
                  disabled={busy}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-sm font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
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

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <StatCard label={t.totalRequests} value={String(total)} />
        <StatCard label={t.successRate} value={successRate} accent="text-emerald-400" />
        <StatCard
          label={t.fallbacksSaved}
          value={String(stats?.fallback_requests ?? 0)}
          accent="text-amber-300"
        />
        <StatCard
          label={t.avgLatency}
          value={total > 0 ? `${stats?.avg_latency_ms ?? 0} ms` : "—"}
          accent="text-cyan-300"
        />
        <StatCard
          label={t.totalTokens}
          value={(stats?.total_tokens ?? 0).toLocaleString()}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-cyan-400" />
              <h3 className="text-sm font-semibold text-white">
                {t.providerBreakdown}
              </h3>
            </div>
            {total > 0 && (
              <button
                onClick={onResetStats}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t.resetStats}
              </button>
            )}
          </div>

          {!stats || stats.by_provider.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-500">{t.noRequestsYet}</p>
          ) : (
            <div className="space-y-3">
              {stats.by_provider.map((item) => {
                const pct = total > 0 ? Math.round((item.requests / total) * 100) : 0;
                return (
                  <div key={item.provider} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium uppercase tracking-wide text-slate-200">
                        {item.provider}
                      </span>
                      <span className="text-slate-400">
                        {item.requests} req · {item.successes} ok · {item.failures} err ·{" "}
                        {item.avg_latency_ms} ms
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-slate-800">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-cyan-400"
                        style={{ width: `${Math.max(4, pct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="mb-3 flex items-center gap-2">
            <Terminal className="h-4 w-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-white">{t.gatewayLogs}</h3>
          </div>
          <div
            dir="ltr"
            className="h-56 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-300"
          >
            {logs.length === 0 ? (
              <span className="text-slate-600">No gateway logs yet.</span>
            ) : (
              logs.map((line, i) => (
                <div key={i} className="whitespace-pre-wrap break-all">
                  {line}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function StatCard({
  label,
  value,
  accent = "text-white",
}: {
  label: string;
  value: string;
  accent?: string;
}) {
  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="text-xs text-slate-400">{label}</div>
      <div className={`mt-1.5 text-2xl font-semibold tracking-tight ${accent}`}>
        {value}
      </div>
    </div>
  );
}
