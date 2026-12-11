import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  KeyRound,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Terminal,
} from "lucide-react";
import type {
  GatewayStatus,
  KeyInventoryResponse,
  PresetItem,
  StatsResponse,
  TabId,
} from "../types";
import { Badge, Button, Card, EmptyState, IconButton, SectionTitle, Stat, gatewayTone } from "./ui";

interface DashboardViewProps {
  t: Record<string, string>;
  gateway: GatewayStatus;
  activePreset: string;
  presets: PresetItem[];
  keys: KeyInventoryResponse | null;
  stats: StatsResponse | null;
  logs: string[];
  busy: boolean;
  onStart: () => void;
  onStop: () => void;
  onRestart: () => void;
  onResetStats: () => void;
  onApplyPreset: (preset: string) => void;
  onNavigateTab: (tab: TabId) => void;
}

const nf = new Intl.NumberFormat("en-US");
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

function formatUptime(seconds: number): string {
  if (!seconds) return "—";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${Math.floor(seconds)}s`;
}

function formatClock(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function DashboardView({
  t,
  gateway,
  activePreset,
  presets,
  keys,
  stats,
  logs,
  busy,
  onStart,
  onStop,
  onRestart,
  onResetStats,
  onApplyPreset,
  onNavigateTab,
}: DashboardViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const total = stats?.total_requests ?? 0;
  const successes = stats?.successful_requests ?? 0;
  const fallbacks = stats?.fallback_requests ?? 0;
  const failures = stats?.failed_requests ?? 0;
  const successRate = total > 0 ? (successes / total) * 100 : null;

  const isRunning = gateway.status === "running";
  const isStarting = gateway.status === "starting";
  const statusLabel =
    gateway.status === "running"
      ? t.gatewayRunning
      : gateway.status === "starting"
        ? t.gatewayStarting
        : gateway.status === "error"
          ? t.gatewayError
          : t.gatewayStopped;

  const copyValue = async (id: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <div className="space-y-6">
      {/* ── Page header: gateway identity + controls ───────────────────── */}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-fg">{t.navGatewayStats}</h1>
            <Badge tone={gatewayTone(gateway.status)} dot>
              {statusLabel}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-fg-muted">
            <CopyChip
              id="gw-url"
              copiedId={copiedId}
              value={gateway.url}
              display={gateway.url}
              onCopy={copyValue}
            />
            {keys?.master_key.value && (
              <CopyChip
                id="master-key"
                copiedId={copiedId}
                value={keys.master_key.value}
                display={keys.master_key.masked}
                icon={<KeyRound className="h-3 w-3" />}
                onCopy={copyValue}
              />
            )}
            {isRunning && (
              <span>
                {t.uptimeLabel} <span className="tabular text-fg">{formatUptime(gateway.uptime_seconds)}</span>
              </span>
            )}
            {gateway.pid && <span className="tabular font-mono text-fg-subtle">PID {gateway.pid}</span>}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {presets.length > 0 && (
            <label className="relative inline-flex items-center">
              <span className="sr-only">{t.dashboardPresetLabel}</span>
              <select
                value={activePreset}
                onChange={(e) => onApplyPreset(e.target.value)}
                disabled={busy}
                className="h-9 appearance-none rounded-lg border border-line-strong bg-surface-2 pe-8 ps-3 text-[13px] text-fg hover:bg-surface-3 focus:outline-none disabled:opacity-45"
              >
                {presets.map((p) => (
                  <option key={p.name} value={p.name}>
                    {t.dashboardPresetLabel}: {p.name}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute end-2.5 h-3.5 w-3.5 text-fg-subtle" />
            </label>
          )}
          {!isRunning && !isStarting ? (
            <Button variant="primary" onClick={onStart} disabled={busy} icon={<Play className="h-3.5 w-3.5" />}>
              {t.startGateway}
            </Button>
          ) : (
            <>
              <Button onClick={onRestart} disabled={busy} icon={<RefreshCw className="h-3.5 w-3.5" />}>
                {t.restartGateway}
              </Button>
              <Button variant="danger" onClick={onStop} disabled={busy} icon={<Square className="h-3.5 w-3.5" />}>
                {t.stopGateway}
              </Button>
            </>
          )}
        </div>
      </header>

      {gateway.last_error && (
        <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-danger/25 bg-danger/10 px-4 py-3 text-[13px] text-danger">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 break-words">{gateway.last_error}</span>
        </div>
      )}

      {/* ── KPI strip ──────────────────────────────────────────────────── */}
      {/* gap-px over a line-coloured background draws direction-agnostic hairlines */}
      <div className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-line">
        <div className="grid grid-cols-2 gap-px md:grid-cols-5 [&>div]:bg-surface [&>div]:p-5">
          <div>
            <Stat label={t.totalRequests} value={nf.format(total)} />
          </div>
          <div>
            <Stat
              label={t.successRate}
              value={successRate === null ? "—" : successRate.toFixed(successRate >= 99.95 || successRate === 0 ? 0 : 1)}
              unit={successRate === null ? undefined : "%"}
              tone={successRate !== null && successRate < 90 ? "danger" : undefined}
              hint={failures > 0 ? `${nf.format(failures)} ${t.failedShort}` : undefined}
            />
          </div>
          <div>
            <Stat
              label={t.avgLatency}
              value={total > 0 ? nf.format(Math.round(stats?.avg_latency_ms ?? 0)) : "—"}
              unit={total > 0 ? "ms" : undefined}
            />
          </div>
          <div>
            <Stat
              label={t.fallbacksSaved}
              value={nf.format(fallbacks)}
              tone={fallbacks > 0 ? "warning" : undefined}
            />
          </div>
          <div className="col-span-2 md:col-span-1">
            <Stat label={t.totalTokens} value={compact.format(stats?.total_tokens ?? 0)} />
          </div>
        </div>
      </div>

      {/* ── Traffic + recent issues ───────────────────────────────────── */}
      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="flex flex-col xl:col-span-2">
          <TrafficChart t={t} timeline={stats?.timeline ?? []} />
        </Card>
        <Card>
          <SectionTitle title={t.recentIssuesTitle} />
          <RecentIssues t={t} issues={(stats?.recent_issues ?? []).slice(0, 6)} />
        </Card>
      </div>

      {/* ── Providers + model groups ──────────────────────────────────── */}
      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="min-w-0 xl:col-span-2">
          <SectionTitle
            title={t.providersTableTitle}
            actions={
              <>
                {total > 0 && (
                  <Button size="sm" variant="subtle" onClick={onResetStats} icon={<RotateCcw className="h-3.5 w-3.5" />}>
                    {t.resetStats}
                  </Button>
                )}
                <Button size="sm" variant="subtle" onClick={() => onNavigateTab("keys")} icon={<KeyRound className="h-3.5 w-3.5" />}>
                  {t.manageKeys}
                </Button>
              </>
            }
          />
          <ProvidersTable t={t} stats={stats} keys={keys} />
        </Card>
        <Card>
          <SectionTitle title={t.modelGroupsChartTitle} />
          {!stats || stats.by_model_group.length === 0 ? (
            <EmptyState title={t.noRequestsYet} />
          ) : (
            <ul className="space-y-3">
              {stats.by_model_group.slice(0, 8).map((mg) => {
                const pct = total > 0 ? (mg.requests / total) * 100 : 0;
                return (
                  <li key={mg.model_group}>
                    <div className="mb-1.5 flex items-baseline justify-between gap-3 text-[13px]">
                      <span className="truncate font-mono text-fg" dir="ltr">
                        {mg.model_group}
                      </span>
                      <span className="tabular shrink-0 text-xs text-fg-muted">
                        {mg.fallbacks > 0 && (
                          <span className="text-warning">
                            {mg.fallbacks} {t.fallbacksShort}
                            <span className="text-fg-subtle"> · </span>
                          </span>
                        )}
                        {nf.format(mg.requests)}
                      </span>
                    </div>
                    <div className="h-1 overflow-hidden rounded-full bg-surface-3">
                      <div className="h-full rounded-full bg-fg-muted" style={{ width: `${Math.max(2, pct)}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>

      {/* ── Logs (collapsed by default; open automatically on error) ─────── */}
      <GatewayLogs t={t} logs={logs} defaultOpen={gateway.status === "error"} copiedId={copiedId} onCopy={copyValue} />
    </div>
  );
}

/* ====================================================================== */

function CopyChip({
  id,
  copiedId,
  value,
  display,
  icon,
  onCopy,
}: {
  id: string;
  copiedId: string | null;
  value: string;
  display: string;
  icon?: React.ReactNode;
  onCopy: (id: string, value: string) => Promise<void>;
}) {
  const copied = copiedId === id;
  return (
    <button
      type="button"
      onClick={() => void onCopy(id, value)}
      className="group inline-flex items-center gap-1.5 rounded-md font-mono text-xs text-fg-muted transition-colors hover:text-fg"
    >
      {icon}
      <span dir="ltr">{display}</span>
      {copied ? (
        <Check className="h-3 w-3 text-success" />
      ) : (
        <Copy className="h-3 w-3 text-fg-subtle opacity-60 group-hover:opacity-100" />
      )}
    </button>
  );
}

/* ---------------------------------------------------------- Traffic chart */

function TrafficChart({ t, timeline }: { t: Record<string, string>; timeline: NonNullable<StatsResponse["timeline"]> }) {
  const [hover, setHover] = useState<number | null>(null);
  const totalReq = timeline.reduce((a, b) => a + b.requests, 0);
  const totalFail = timeline.reduce((a, b) => a + b.failures, 0);
  const max = Math.max(1, ...timeline.map((b) => b.requests));
  // Round the axis max up to a "nice" number so gridlines read cleanly.
  const niceMax = (() => {
    const pow = 10 ** Math.floor(Math.log10(max));
    const n = max / pow;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
  })();
  const active = hover !== null ? timeline[hover] : null;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-[13px] font-semibold text-fg">{t.trafficTitle}</h3>
          <p className="text-xs text-fg-subtle">{t.last24h}</p>
        </div>
        {/* Readout: hovered hour, or 24h totals */}
        <div className="tabular text-end text-xs" aria-live="polite">
          {active ? (
            <>
              <div className="font-medium text-fg">
                {formatClock(active.hour)} · {nf.format(active.requests)} {t.requestsUnit}
              </div>
              <div className="text-fg-muted">
                {active.failures > 0 && <span className="text-danger">{active.failures} {t.failedShort} · </span>}
                {active.fallbacks > 0 && <span className="text-warning">{active.fallbacks} {t.fallbacksShort} · </span>}
                {active.requests > 0 ? `${nf.format(Math.round(active.avg_latency_ms))} ms` : "—"}
              </div>
            </>
          ) : (
            <>
              <div className="font-medium text-fg">
                {nf.format(totalReq)} {t.requestsUnit}
              </div>
              <div className={totalFail > 0 ? "text-danger" : "text-fg-subtle"}>
                {nf.format(totalFail)} {t.failedShort}
              </div>
            </>
          )}
        </div>
      </div>

      {timeline.length === 0 || totalReq === 0 ? (
        <EmptyState title={t.noTrafficYet} className="h-44" />
      ) : (
        // Time axes read left→right regardless of UI direction. The plot area
        // grows to fill the card so it lines up with the neighbouring panel.
        <div dir="ltr" className="flex flex-1 flex-col">
          <div className="relative min-h-44 flex-1">
            <div className="pointer-events-none absolute inset-0">
              {[1, 0.5, 0].map((f) => (
                <div key={f} className="absolute inset-x-0 border-t border-dashed border-line" style={{ top: `${(1 - f) * 100}%` }}>
                  <span className="tabular absolute -top-2 end-0 bg-surface ps-1.5 text-[10px] text-fg-subtle">
                    {compact.format(niceMax * f)}
                  </span>
                </div>
              ))}
            </div>
            <div className="absolute inset-0 flex items-end gap-[3px] pe-8" onMouseLeave={() => setHover(null)}>
            {timeline.map((b, i) => {
              const h = (b.requests / niceMax) * 100;
              const failH = b.requests ? (b.failures / b.requests) * h : 0;
              const fbH = b.requests ? (b.fallbacks / b.requests) * h : 0;
              const dim = hover !== null && hover !== i;
              return (
                <button
                  key={b.hour}
                  type="button"
                  aria-label={`${formatClock(b.hour)}: ${b.requests}`}
                  onMouseEnter={() => setHover(i)}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                  className="group relative flex h-full flex-1 flex-col justify-end focus:outline-none"
                >
                  <span className="absolute inset-0 rounded-sm bg-surface-2 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" />
                  <span
                    className={`relative flex w-full flex-col justify-end overflow-hidden rounded-[3px] transition-opacity ${dim ? "opacity-40" : ""}`}
                    style={{ height: `${b.requests ? Math.max(h, 2) : 0}%` }}
                  >
                    <span className="w-full flex-1 bg-accent" />
                    {fbH > 0 && <span className="w-full bg-warning" style={{ height: `${(fbH / h) * 100}%` }} />}
                    {failH > 0 && <span className="w-full bg-danger" style={{ height: `${(failH / h) * 100}%` }} />}
                  </span>
                </button>
              );
            })}
            </div>
          </div>
          <div className="mt-2 flex pe-8 text-[10px] text-fg-subtle">
            {timeline.map((b, i) => (
              <span key={b.hour} className="tabular flex-1 text-center">
                {i % 6 === 0 ? formatClock(b.hour) : ""}
              </span>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-4 text-[11px] text-fg-muted">
            <Legend className="bg-accent" label={t.directOk} />
            <Legend className="bg-warning" label={t.fallbackSavedShort} />
            <Legend className="bg-danger" label={t.failedShort} />
          </div>
        </div>
      )}
    </>
  );
}

function Legend({ className, label }: { className: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={`h-2 w-2 rounded-sm ${className}`} />
      {label}
    </span>
  );
}

/* ---------------------------------------------------------- Recent issues */

function RecentIssues({ t, issues }: { t: Record<string, string>; issues: NonNullable<StatsResponse["recent_issues"]> }) {
  if (issues.length === 0) {
    return <EmptyState icon={Check} title={t.noIssues} className="h-44" />;
  }
  return (
    <ul className="-mx-1 divide-y divide-line">
      {issues.map((issue, i) => {
        const failed = issue.status === "failure";
        return (
          <li key={`${issue.timestamp}-${i}`} className="flex items-start gap-3 px-1 py-2.5">
            <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${failed ? "bg-danger" : "bg-warning"}`} />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate text-[13px] text-fg">
                  <span className="font-medium">{issue.provider || "—"}</span>
                  <span className="text-fg-subtle"> · </span>
                  <span className="font-mono text-xs text-fg-muted" dir="ltr">
                    {issue.model_group}
                  </span>
                </span>
                <span className="tabular shrink-0 text-[11px] text-fg-subtle">{formatClock(issue.timestamp)}</span>
              </div>
              <div className="mt-0.5 truncate text-xs text-fg-muted">
                <span className={failed ? "text-danger" : "text-warning"}>{failed ? t.issueFailure : t.issueFallback}</span>
                {issue.error_type && (
                  <>
                    <span className="text-fg-subtle"> · </span>
                    {/* bdi isolates the Latin error name inside RTL text */}
                    <bdi>{issue.error_type}</bdi>
                  </>
                )}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/* --------------------------------------------------------- Providers table */

function ProvidersTable({
  t,
  stats,
  keys,
}: {
  t: Record<string, string>;
  stats: StatsResponse | null;
  keys: KeyInventoryResponse | null;
}) {
  const rows = useMemo(() => {
    const keyMap = new Map((keys?.providers ?? []).map((p) => [p.provider, p]));
    const seen = new Set<string>();
    const out: Array<{
      id: string;
      label: string;
      configured: boolean;
      keyCount: number;
      requests: number;
      successRate: number | null;
      latency: number | null;
    }> = [];
    for (const s of stats?.by_provider ?? []) {
      const k = keyMap.get(s.provider);
      seen.add(s.provider);
      out.push({
        id: s.provider,
        label: k?.label ?? s.provider,
        configured: k ? k.configured : true,
        keyCount: k?.key_count ?? 0,
        requests: s.requests,
        successRate: s.requests > 0 ? (s.successes / s.requests) * 100 : null,
        latency: s.requests > 0 ? s.avg_latency_ms : null,
      });
    }
    // Configured providers with no traffic yet, then unconfigured ones last.
    for (const k of keys?.providers ?? []) {
      if (seen.has(k.provider)) continue;
      out.push({
        id: k.provider,
        label: k.label,
        configured: k.configured,
        keyCount: k.configured ? k.key_count : 0,
        requests: 0,
        successRate: null,
        latency: null,
      });
    }
    return out.sort(
      (a, b) => Number(b.configured) - Number(a.configured) || b.requests - a.requests,
    );
  }, [stats, keys]);

  if (rows.length === 0) {
    return <EmptyState icon={KeyRound} title={t.noKeysWarn} />;
  }

  return (
    <div className="-mx-5 overflow-x-auto">
      <table className="w-full min-w-[520px] text-[13px]">
        <thead>
          <tr className="border-b border-line text-xs text-fg-subtle">
            <th className="px-5 pb-2 text-start font-medium">{t.colProvider}</th>
            <th className="px-3 pb-2 text-end font-medium">{t.colRequests}</th>
            <th className="px-3 pb-2 text-start font-medium">{t.colSuccess}</th>
            <th className="px-3 pb-2 text-end font-medium">{t.colLatency}</th>
            <th className="px-5 pb-2 text-end font-medium">{t.colKeys}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => {
            const tone =
              r.successRate === null ? "bg-fg-subtle" : r.successRate >= 95 ? "bg-success" : r.successRate >= 85 ? "bg-warning" : "bg-danger";
            return (
              <tr key={r.id} className={r.configured ? "" : "text-fg-subtle"}>
                <td className="px-5 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className={`h-1.5 w-1.5 rounded-full ${r.configured ? tone : "bg-surface-3"}`} />
                    <span className={r.configured ? "text-fg" : ""}>{r.label}</span>
                  </div>
                </td>
                <td className="tabular px-3 py-2.5 text-end text-fg-muted">{r.requests ? nf.format(r.requests) : "—"}</td>
                <td className="px-3 py-2.5">
                  {r.successRate === null ? (
                    <span className="text-fg-subtle">{r.configured ? "—" : t.notConfigured}</span>
                  ) : (
                    <div className="flex items-center gap-2">
                      <div className="h-1 w-16 overflow-hidden rounded-full bg-surface-3">
                        <div className={`h-full rounded-full ${tone}`} style={{ width: `${r.successRate}%` }} />
                      </div>
                      <span className="tabular text-xs text-fg-muted">{r.successRate.toFixed(r.successRate === 100 ? 0 : 1)}%</span>
                    </div>
                  )}
                </td>
                <td className="tabular px-3 py-2.5 text-end text-fg-muted">
                  {r.latency === null ? "—" : `${nf.format(Math.round(r.latency))} ms`}
                </td>
                <td className="tabular px-5 py-2.5 text-end text-fg-muted">{r.keyCount || "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------ Gateway logs */

function GatewayLogs({
  t,
  logs,
  defaultOpen,
  copiedId,
  onCopy,
}: {
  t: Record<string, string>;
  logs: string[];
  defaultOpen: boolean;
  copiedId: string | null;
  onCopy: (id: string, value: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [filter, setFilter] = useState("");
  const [pauseScroll, setPauseScroll] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? logs.filter((line) => line.toLowerCase().includes(q)) : logs;
  }, [logs, filter]);

  useEffect(() => {
    // Scroll only the log box, never the page.
    const el = scrollRef.current;
    if (open && !pauseScroll && el) el.scrollTop = el.scrollHeight;
  }, [filtered.length, pauseScroll, open]);

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="inline-flex items-center gap-2 text-[13px] font-semibold text-fg"
        >
          <Terminal className="h-4 w-4 text-fg-subtle" />
          {t.gatewayLogs}
          <span className="tabular text-xs font-normal text-fg-subtle">{logs.length}</span>
          <ChevronDown className={`h-3.5 w-3.5 text-fg-subtle transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
        {open && (
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t.filterLogsPlaceholder}
                className="h-8 w-52 rounded-lg border border-line bg-canvas pe-3 ps-8 text-xs text-fg placeholder:text-fg-subtle focus:border-line-strong focus:outline-none"
              />
            </div>
            <IconButton label={pauseScroll ? t.resumeScroll : t.pauseScroll} onClick={() => setPauseScroll((v) => !v)}>
              {pauseScroll ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            </IconButton>
            <IconButton label={copiedId === "logs" ? t.copied : t.copy} onClick={() => void onCopy("logs", filtered.join("\n"))}>
              {copiedId === "logs" ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
            </IconButton>
          </div>
        )}
      </div>

      {open && (
        <div
          ref={scrollRef}
          dir="ltr"
          className="mt-4 h-64 overflow-y-auto rounded-lg border border-line bg-canvas p-3 font-mono text-xs leading-relaxed"
        >
          {filtered.length === 0 ? (
            <span className="text-fg-subtle">{t.noMatchingLogs}</span>
          ) : (
            filtered.map((line, i) => {
              const lower = line.toLowerCase();
              const color =
                lower.includes("error") || lower.includes("fail") || lower.includes("traceback")
                  ? "text-danger"
                  : lower.includes("warn") || lower.includes("429")
                    ? "text-warning"
                    : "text-fg-muted";
              return (
                <div key={i} className={`whitespace-pre-wrap break-all ${color}`}>
                  {line}
                </div>
              );
            })
          )}
        </div>
      )}
    </Card>
  );
}
