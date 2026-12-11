import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  Eye,
  ExternalLink,
  PowerOff,
  Radio,
  RefreshCw,
  Send,
  Settings2,
  Webhook,
} from "lucide-react";
import { api } from "../api";
import type { BridgeAdapter, BridgeStatusResponse } from "../types";
import { Panel, PanelHeader } from "./ui";

interface WebBridgeViewProps {
  t: Record<string, string>;
  onRefreshAll: () => void;
}

export function WebBridgeView({ t, onRefreshAll }: WebBridgeViewProps) {
  const [status, setStatus] = useState<BridgeStatusResponse | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [customUrl, setCustomUrl] = useState("");
  const [selectedPwSite, setSelectedPwSite] = useState("deepseek");
  const [testModel, setTestModel] = useState("bridge/auto");
  const [testPrompt, setTestPrompt] = useState("Reply with one short sentence confirming the bridge works.");
  const [testReply, setTestReply] = useState<string | null>(null);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [rateLimitMs, setRateLimitMs] = useState(1500);
  const [sendHistory, setSendHistory] = useState(true);
  const [selectedAdapterId, setSelectedAdapterId] = useState("custom");
  const [adapterForm, setAdapterForm] = useState<BridgeAdapter | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const loadBridge = async (syncForms = false) => {
    try {
      const data = await api.getBridgeStatus();
      setStatus(data);
      if (syncForms) {
        setWebhookUrl(data.webhook_url || "");
        setRateLimitMs(data.rate_limit_ms || 1500);
        setSendHistory(Boolean(data.send_history));
        const chosen =
          data.adapters.find((a) => a.id === selectedAdapterId) || data.adapters[0] || null;
        setAdapterForm(chosen);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load bridge status");
    }
  };

  useEffect(() => {
    void loadBridge(true);
    const timer = setInterval(() => void loadBridge(false), 3000);
    return () => clearInterval(timer);
  }, []);

  const copyText = async (id: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const handleOpenPlaywright = async (adapterId: string, urlOverride?: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.openPlaywrightBridge(adapterId, urlOverride);
      await loadBridge(false);
      onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open persistent browser.");
    } finally {
      setBusy(false);
    }
  };

  const handleClosePlaywright = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.closePlaywrightBridge();
      await loadBridge(false);
      onRefreshAll();
    } finally {
      setBusy(false);
    }
  };

  const handleRunTest = async () => {
    if (!testPrompt.trim()) return;
    setBusy(true);
    setError(null);
    setTestReply(null);
    try {
      const res = await api.testBridgePrompt(testModel, testPrompt);
      setTestReply(String(res.content || JSON.stringify(res)));
      await loadBridge(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Bridge test failed");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSettings = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await api.updateBridgeSettings({
        webhook_url: webhookUrl.trim(),
        webhook_secret: webhookSecret ? webhookSecret : undefined,
        rate_limit_ms: rateLimitMs,
        send_history: sendHistory,
      });
      setStatus(next);
      setWebhookSecret("");
      setSavedNotice(t.saved);
      setTimeout(() => setSavedNotice(null), 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save bridge settings");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveAdapter = async () => {
    if (!adapterForm) return;
    setBusy(true);
    setError(null);
    try {
      await api.saveBridgeAdapter(adapterForm);
      await loadBridge(false);
      setSavedNotice(t.saved);
      setTimeout(() => setSavedNotice(null), 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save adapter");
    } finally {
      setBusy(false);
    }
  };

  const quickLaunchSites = [
    { id: "deepseek", label: "DeepSeek Web" },
    { id: "gemini", label: "Gemini Web" },
    { id: "chatgpt", label: "ChatGPT Web" },
    { id: "claude", label: "Claude Web" },
    { id: "qwen", label: "Qwen Chat" },
    { id: "huggingchat", label: "HuggingChat" },
  ];

  return (
    <div className="space-y-6">
      <Panel className="space-y-4 p-5 sm:p-6">
        <PanelHeader
          icon={Radio}
          title={t.bridgeTitle}
          description={t.bridgeSubtitle}
          actions={
            <>
              <span className="rounded-xl border border-white/[0.07] bg-white/[0.025] px-3 py-2 text-[11px] text-slate-300">
                {t.bridgeExtensionsLabel}: <strong className="text-emerald-300">{status?.connected_extensions ?? 0}</strong>
              </span>
              <span className="rounded-xl border border-white/[0.07] bg-white/[0.025] px-3 py-2 text-[11px] text-slate-300">
                {t.bridgeTargetsLabel}: <strong className="text-cyan-300">{status?.targets.length ?? 0}</strong>
              </span>
            </>
          }
        />

        {error && (
          <div className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
            {error}
          </div>
        )}
        {savedNotice && (
          <div className="mt-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-300">
            {savedNotice}
          </div>
        )}
      </Panel>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Extension Pairing Card */}
        <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">{t.bridgePairingTitle}</h3>
            <button
              onClick={() =>
                void api.rotateBridgeToken().then(() => loadBridge(false))
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t.bridgeRotateToken}
            </button>
          </div>

          <div className="space-y-2.5 text-xs">
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-3">
              <div className="mb-1 text-slate-400">Studio / Side Panel URL</div>
              <div className="flex items-center justify-between gap-2">
                <code dir="ltr" className="truncate font-mono text-cyan-300">
                  {status?.ws_url.replace(/^ws/, "http").replace(/\/api\/bridge\/ws$/, "") ||
                    "http://127.0.0.1:4010"}
                </code>
                <button
                  onClick={() =>
                    void copyText(
                      "studio-url",
                      status?.ws_url.replace(/^ws/, "http").replace(/\/api\/bridge\/ws$/, "") ||
                        "http://127.0.0.1:4010"
                    )
                  }
                  className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                >
                  {copiedId === "studio-url" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950 p-3">
              <div className="mb-1 text-slate-400">Local Pairing Token</div>
              <div className="flex items-center justify-between gap-2">
                <code dir="ltr" className="truncate font-mono text-emerald-300">
                  {status?.pairing_token || "—"}
                </code>
                <button
                  onClick={() => status?.pairing_token && void copyText("token", status.pairing_token)}
                  className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                >
                  {copiedId === "token" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950 p-3">
              <div className="mb-1 text-slate-400">Chrome / Edge Extension Folder (Load Unpacked)</div>
              <div className="flex items-center justify-between gap-2">
                <code dir="ltr" className="truncate font-mono text-slate-200">
                  {status?.extension_dir || "extension/"}
                </code>
                <button
                  onClick={() => status?.extension_dir && void copyText("ext-dir", status.extension_dir)}
                  className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                >
                  {copiedId === "ext-dir" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                </button>
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
                1) Open <code dir="ltr">chrome://extensions</code> or <code dir="ltr">edge://extensions</code> & enable Developer Mode.
                2) Click <strong>Load unpacked</strong> and select this folder.
                3) Open the Side Panel icon to summarize any tab or attach an AI chat tab.
              </p>
            </div>
          </div>
        </div>

        {/* Persistent Playwright Launcher Card */}
        <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">{t.bridgePwTitle}</h3>
            {status?.playwright.active && (
              <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] text-emerald-300">
                Active • bridge/pw:{status.playwright.adapter_id}
              </span>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {quickLaunchSites.map((site) => (
              <button
                key={site.id}
                onClick={() => {
                  setSelectedPwSite(site.id);
                  void handleOpenPlaywright(site.id);
                }}
                disabled={busy}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs transition ${
                  selectedPwSite === site.id && status?.playwright.active
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : "border-slate-700 bg-slate-950 text-slate-200 hover:border-cyan-500/40 hover:text-cyan-300"
                }`}
              >
                <ExternalLink className="h-3 w-3" />
                {site.label}
              </button>
            ))}
          </div>

          <div className="flex gap-2">
            <input
              dir="ltr"
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              placeholder="Custom AI Web Chat URL (https://...)"
              className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            />
            <button
              onClick={() => void handleOpenPlaywright("custom", customUrl)}
              disabled={busy || !customUrl.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-3 py-2 text-xs font-medium text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
            >
              <Eye className="h-3.5 w-3.5" />
              {t.bridgeOpenPw}
            </button>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs text-slate-400 space-y-1.5">
            <div>
              Status:{" "}
              <strong className="text-slate-200">
                {status?.playwright.active
                  ? `${status.playwright.bridge_status} (${status.playwright.engine})`
                  : "Closed"}
              </strong>
            </div>
            {status?.playwright.url && (
              <div dir="ltr" className="truncate text-cyan-300">
                {status.playwright.url}
              </div>
            )}
            <div dir="ltr" className="truncate text-[11px] text-slate-500">
              Profile dir: {status?.playwright.profile_dir}
            </div>
            {status?.playwright.active && (
              <button
                onClick={() => void handleClosePlaywright()}
                disabled={busy}
                className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-rose-500/15 px-3 py-1.5 text-xs text-rose-300 ring-1 ring-rose-500/30 hover:bg-rose-500/25"
              >
                <PowerOff className="h-3.5 w-3.5" />
                {t.bridgeClosePw}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Connected Tabs + Live Test */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <h3 className="text-sm font-semibold text-white">{t.bridgeTabsTitle}</h3>
          {(status?.targets ?? []).length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-800 p-4 text-xs text-slate-500">
              {t.bridgeNoTabs}
            </p>
          ) : (
            <div className="space-y-2">
              {status?.targets.map((target) => (
                <div
                  key={target.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-slate-100">{target.title}</div>
                    <div dir="ltr" className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-400">
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-cyan-300">
                        {target.model_id}
                      </span>
                      <span>{target.adapter_id}</span>
                      <span
                        className={
                          target.status === "needs_human_action"
                            ? "text-amber-300"
                            : target.status === "error"
                            ? "text-rose-300"
                            : "text-emerald-300"
                        }
                      >
                        {target.status}
                      </span>
                    </div>
                  </div>
                  {target.source === "extension" && (
                    <button
                      onClick={() =>
                        void api
                          .toggleBridgeTab(target.id, !target.enabled)
                          .then(() => loadBridge(false))
                      }
                      className={`rounded-lg px-2.5 py-1 text-[11px] ${
                        target.enabled
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-slate-800 text-slate-400"
                      }`}
                    >
                      {target.enabled ? "Active" : "Paused"}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <h3 className="text-sm font-semibold text-white">{t.bridgeTestTitle}</h3>
          <div className="flex gap-2">
            <select
              value={testModel}
              onChange={(e) => setTestModel(e.target.value)}
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            >
              {(status?.bridge_models.length ? status.bridge_models : ["bridge/auto"]).map(
                (m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                )
              )}
            </select>
            <input
              value={testPrompt}
              onChange={(e) => setTestPrompt(e.target.value)}
              className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            />
            <button
              onClick={() => void handleRunTest()}
              disabled={busy || !testPrompt.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-medium text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              Test
            </button>
          </div>
          {testReply && (
            <div className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-xl border border-emerald-500/20 bg-slate-950 p-3 text-xs leading-relaxed text-slate-200">
              {testReply}
            </div>
          )}
        </div>
      </div>

      {/* Outbound Webhook + Site Adapter Editor */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-5 text-xs">
          <div className="flex items-center gap-2">
            <Webhook className="h-4 w-4 text-cyan-400" />
            <h3 className="text-sm font-semibold text-white">{t.bridgeWebhookTitle}</h3>
          </div>
          <label className="block space-y-1">
            <span className="text-slate-400">Outbound Webhook URL (optional, http/https)</span>
            <input
              dir="ltr"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="http://127.0.0.1:5678/webhook/smartcore"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-slate-400">HMAC Secret (optional)</span>
              <input
                dir="ltr"
                type="password"
                value={webhookSecret}
                onChange={(e) => setWebhookSecret(e.target.value)}
                placeholder={status?.webhook_secret_configured ? "Configured (leave empty to keep)" : "whsec_..."}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-slate-400">Min Pacing (ms)</span>
              <input
                dir="ltr"
                type="number"
                value={rateLimitMs}
                onChange={(e) => setRateLimitMs(Number(e.target.value) || 1500)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              />
            </label>
          </div>
          <label className="flex items-center gap-2 text-slate-200">
            <input
              type="checkbox"
              checked={sendHistory}
              onChange={(e) => setSendHistory(e.target.checked)}
              className="accent-emerald-500"
            />
            Send condensed chat history context to web chat tabs
          </label>
          <button
            onClick={() => void handleSaveSettings()}
            disabled={busy}
            className="rounded-xl bg-emerald-500 px-4 py-2 font-medium text-slate-950 hover:bg-emerald-400"
          >
            {t.bridgeSaveSettings}
          </button>
        </div>

        <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Settings2 className="h-4 w-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-white">{t.bridgeAdaptersTitle}</h3>
            </div>
            <select
              value={selectedAdapterId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedAdapterId(nextId);
                const found = status?.adapters.find((a) => a.id === nextId) || null;
                setAdapterForm(found ? { ...found } : null);
              }}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-slate-200"
            >
              {(status?.adapters ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.id})
                </option>
              ))}
            </select>
          </div>

          {adapterForm && (
            <div className="space-y-2">
              <input
                dir="ltr"
                value={adapterForm.url}
                onChange={(e) => setAdapterForm({ ...adapterForm, url: e.target.value })}
                placeholder="Site URL"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-slate-100"
              />
              <input
                dir="ltr"
                value={adapterForm.input_selectors.join(", ")}
                onChange={(e) =>
                  setAdapterForm({
                    ...adapterForm,
                    input_selectors: e.target.value.split(",").map((s) => s.trim()).filter(Boolean),
                  })
                }
                placeholder="Input CSS Selectors (comma-separated)"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-[11px] text-slate-200"
              />
              <input
                dir="ltr"
                value={adapterForm.response_selectors.join(", ")}
                onChange={(e) =>
                  setAdapterForm({
                    ...adapterForm,
                    response_selectors: e.target.value.split(",").map((s) => s.trim()).filter(Boolean),
                  })
                }
                placeholder="Response CSS Selectors (comma-separated)"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-[11px] text-slate-200"
              />
              {([
                ["attachment_button_selectors", t.bridgeAttachmentButton],
                ["attachment_input_selectors", t.bridgeAttachmentInput],
                ["attachment_ready_selectors", t.bridgeAttachmentReady],
              ] as const).map(([field, label]) => (
                <label key={field} className="block space-y-1">
                  <span className="text-slate-300">{label}</span>
                  <input
                    dir="ltr"
                    aria-label={label}
                    value={(adapterForm[field] ?? []).join(", ")}
                    onChange={(e) => setAdapterForm({ ...adapterForm, [field]: [e.target.value] })}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-[11px] text-slate-200"
                  />
                </label>
              ))}
              <button
                onClick={() => void handleSaveAdapter()}
                disabled={busy}
                className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 font-medium text-slate-100 hover:bg-slate-700"
              >
                {t.bridgeSaveAdapter}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Recent Events */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <h3 className="mb-3 text-sm font-semibold text-white">Bridge Activity</h3>
        {(status?.recent_events ?? []).length === 0 ? (
          <div className="text-xs text-slate-500">No bridge events recorded yet.</div>
        ) : (
          <div className="max-h-48 space-y-1.5 overflow-y-auto text-xs">
            {status?.recent_events.map((ev) => (
              <div
                key={ev.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-slate-800/80 bg-slate-950 px-3 py-2"
              >
                <span className={ev.ok ? "text-emerald-300" : "text-amber-300"}>{ev.summary}</span>
                <span className="shrink-0 font-mono text-[10px] text-slate-500">{ev.type}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
