import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  Download,
  FolderOpen,
  Puzzle,
  RefreshCw,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import { api } from "../api";
import type { BridgeStatusResponse, BrowserState, WorkspaceTreeResponse } from "../types";

interface QuickExtensionDrawerProps {
  open: boolean;
  initialTab?: "companion" | "install";
  t: Record<string, string>;
  models: string[];
  bridgeStatus: BridgeStatusResponse | null;
  browserState: BrowserState | null;
  activeWorkspace: WorkspaceTreeResponse | null;
  onClose: () => void;
  onRefreshBridge: () => void;
}

export function QuickExtensionDrawer({
  open,
  initialTab = "companion",
  t,
  models,
  bridgeStatus,
  browserState,
  activeWorkspace,
  onClose,
  onRefreshBridge,
}: QuickExtensionDrawerProps) {
  const [subTab, setSubTab] = useState<"companion" | "install">(initialTab);
  const [selectedModel, setSelectedModel] = useState(models[0] || "smart-core");
  const [contextSource, setContextSource] = useState<"auto" | "browser" | "workspace" | "none">("auto");
  const [prompt, setPrompt] = useState("");
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) setSubTab(initialTab);
  }, [open, initialTab]);

  useEffect(() => {
    if ((bridgeStatus?.bridge_models.length ?? 0) > 0 && !selectedModel.startsWith("bridge/")) {
      const hasBridge = bridgeStatus?.bridge_models[0];
      if (hasBridge && !models.some((m) => !m.startsWith("bridge/"))) {
        setSelectedModel(hasBridge);
      }
    }
  }, [bridgeStatus?.bridge_models, models, selectedModel]);

  if (!open) return null;

  const copyValue = async (id: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1400);
  };

  const buildContextPayload = () => {
    const wantBrowser =
      contextSource === "browser" || (contextSource === "auto" && Boolean(browserState?.text_excerpt));
    const wantWorkspace =
      contextSource === "workspace" ||
      (contextSource === "auto" && !wantBrowser && Boolean(activeWorkspace));

    if (wantBrowser && browserState) {
      return {
        page_title: browserState.title || "Browser Page",
        page_url: browserState.url || "",
        page_text: browserState.text_excerpt || "",
      };
    }
    if (wantWorkspace && activeWorkspace) {
      return {
        page_title: `Workspace: ${activeWorkspace.name}`,
        page_url: activeWorkspace.root,
        page_text: activeWorkspace.entries
          .slice(0, 60)
          .map((e) => `${e.kind === "dir" ? "[D]" : "[F]"} ${e.path}`)
          .join("\n"),
      };
    }
    return { page_title: "", page_url: "", page_text: "" };
  };

  const runQuickPrompt = async (mode: string, customText?: string) => {
    const text = (customText ?? prompt).trim();
    if (!text && mode === "ask") return;
    setBusy(true);
    setError(null);
    setAnswer("");

    const ctx = buildContextPayload();
    let acc = "";
    try {
      await api.streamCompanion(
        {
          mode,
          prompt: text,
          ...ctx,
          model: selectedModel || models[0] || "smart-core",
          save_to_chat: true,
        },
        (ev) => {
          if (ev.type === "delta" && typeof ev.content === "string") {
            acc += ev.content;
            setAnswer(acc);
          } else if (ev.type === "replace" && typeof ev.content === "string") {
            acc = ev.content;
            setAnswer(acc);
          } else if (ev.type === "done" && typeof ev.content === "string") {
            setAnswer(ev.content);
          } else if (ev.type === "error" && typeof ev.message === "string") {
            setError(ev.message);
          }
        }
      );
      if (customText === undefined) setPrompt("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Quick companion failed.");
    } finally {
      setBusy(false);
    }
  };

  const studioHttpUrl =
    bridgeStatus?.ws_url.replace(/^ws/, "http").replace(/\/api\/bridge\/ws$/, "") ||
    "http://127.0.0.1:4010";

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/60 backdrop-blur-sm">
      <div className="flex h-full w-full max-w-md flex-col border-s border-slate-800 bg-slate-950 p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-400 to-cyan-500 text-slate-950">
              <Puzzle className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">{t.quickAddonBtn}</h3>
              <p className="text-[11px] text-slate-400">
                SmartCore In-App Side Panel & Browser Add-on
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg border border-slate-800 p-1.5 text-slate-400 hover:bg-slate-900 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-4 grid grid-cols-2 gap-2">
          <button
            onClick={() => setSubTab("companion")}
            className={`rounded-xl px-3 py-2 text-xs font-semibold transition ${
              subTab === "companion"
                ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30"
                : "bg-slate-900 text-slate-400 hover:text-slate-200"
            }`}
          >
            {t.companionTabQuick}
          </button>
          <button
            onClick={() => setSubTab("install")}
            className={`rounded-xl px-3 py-2 text-xs font-semibold transition ${
              subTab === "install"
                ? "bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-500/30"
                : "bg-slate-900 text-slate-400 hover:text-slate-200"
            }`}
          >
            {t.companionTabInstall}
          </button>
        </div>

        {subTab === "companion" ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="grid grid-cols-2 gap-2 text-xs">
              <select
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
                className="rounded-xl border border-slate-700 bg-slate-900 px-2.5 py-2 text-slate-200"
              >
                {(models.length > 0 ? models : ["smart-core"]).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
              <select
                value={contextSource}
                onChange={(e) =>
                  setContextSource(e.target.value as "auto" | "browser" | "workspace" | "none")
                }
                className="rounded-xl border border-slate-700 bg-slate-900 px-2.5 py-2 text-slate-200"
              >
                <option value="auto">Context: Auto</option>
                <option value="browser">Browser Page</option>
                <option value="workspace">Workspace Tree</option>
                <option value="none">No Context</option>
              </select>
            </div>

            <div className="flex flex-wrap gap-1.5">
              <button
                onClick={() => void runQuickPrompt("summarize", "")}
                disabled={busy}
                className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3 py-1 text-[11px] text-cyan-200 hover:bg-cyan-500/20"
              >
                Summarize Context
              </button>
              <button
                onClick={() => void runQuickPrompt("key_points", "")}
                disabled={busy}
                className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-[11px] text-emerald-200 hover:bg-emerald-500/20"
              >
                Extract Key Points
              </button>
            </div>

            <div className="flex-1 overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5 text-xs leading-relaxed text-slate-200">
              {error ? (
                <div className="text-rose-300">{error}</div>
              ) : answer ? (
                <div className="whitespace-pre-wrap">{answer}</div>
              ) : (
                <div className="flex h-full flex-col items-center justify-center text-center text-slate-500">
                  <Sparkles className="mb-2 h-6 w-6 text-emerald-400/60" />
                  <p>Ask anything quickly using your API keys or connected Browser Bridge.</p>
                </div>
              )}
            </div>

            <div className="flex items-end gap-2">
              <textarea
                rows={2}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void runQuickPrompt("ask");
                  }
                }}
                placeholder={t.chatPlaceholder}
                className="flex-1 resize-none rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              />
              <button
                onClick={() => void runQuickPrompt("ask")}
                disabled={busy || !prompt.trim()}
                className="rounded-xl bg-emerald-500 p-2.5 text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4 overflow-y-auto text-xs">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">Extension Status</span>
                <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] text-emerald-300">
                  {bridgeStatus?.connected_extensions ?? 0} Connected
                </span>
              </div>

              <div className="flex flex-wrap gap-2">
                {window.smartcoreDesktop?.openExtensionFolder && (
                  <button
                    onClick={() => void window.smartcoreDesktop?.openExtensionFolder?.()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-3 py-2 font-semibold text-slate-950 hover:bg-cyan-400"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    {t.openExtFolderBtn}
                  </button>
                )}
                <a
                  href={api.extensionZipUrl()}
                  download="smartcore-extension.zip"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-200 hover:bg-slate-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  {t.downloadExtZipBtn}
                </a>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-2.5">
              <div>
                <div className="mb-1 text-slate-400">Studio URL</div>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5">
                  <code dir="ltr" className="truncate font-mono text-cyan-300">
                    {studioHttpUrl}
                  </code>
                  <button onClick={() => void copyValue("q-url", studioHttpUrl)}>
                    {copiedId === "q-url" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5 text-slate-400" />}
                  </button>
                </div>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between text-slate-400">
                  <span>Pairing Token</span>
                  <button
                    onClick={() => void api.rotateBridgeToken().then(() => onRefreshBridge())}
                    className="inline-flex items-center gap-1 text-[11px] text-cyan-300 hover:underline"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Rotate
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5">
                  <code dir="ltr" className="truncate font-mono text-emerald-300">
                    {bridgeStatus?.pairing_token || "—"}
                  </code>
                  <button
                    onClick={() =>
                      bridgeStatus?.pairing_token &&
                      void copyValue("q-tok", bridgeStatus.pairing_token)
                    }
                  >
                    {copiedId === "q-tok" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5 text-slate-400" />}
                  </button>
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4 text-[11px] leading-relaxed text-slate-300 space-y-1">
              <div className="font-semibold text-white">Install in Chrome / Edge (30 sec):</div>
              <div>1. Open <code dir="ltr">chrome://extensions</code> or <code dir="ltr">edge://extensions</code></div>
              <div>2. Enable <strong>Developer mode</strong></div>
              <div>3. Click <strong>Load unpacked</strong> & choose the opened/extracted extension folder, then paste URL & Token in the Side Panel.</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
