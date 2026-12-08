import { useEffect, useState } from "react";
import {
  Camera,
  Eye,
  EyeOff,
  Globe,
  MousePointerClick,
  PowerOff,
  Sparkles,
} from "lucide-react";
import { api, getApiBase } from "../api";
import type { BrowserState, BrowserTaskResult } from "../types";

interface BrowserViewProps {
  t: Record<string, string>;
  models: string[];
}

export function BrowserView({ t, models }: BrowserViewProps) {
  const [state, setState] = useState<BrowserState | null>(null);
  const [urlInput, setUrlInput] = useState("https://example.com");
  const [headless, setHeadless] = useState(true);
  const [taskInput, setTaskInput] = useState("");
  const [selectedModel, setSelectedModel] = useState(models[0] || "smart-core");
  const [clickSelector, setClickSelector] = useState("");
  const [fillSelector, setFillSelector] = useState("");
  const [fillValue, setFillValue] = useState("");
  const [taskResult, setTaskResult] = useState<BrowserTaskResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api.browserStatus().then(setState).catch(() => undefined);
  }, []);

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Browser action failed.");
    } finally {
      setBusy(false);
    }
  };

  const screenshotSrc = state?.screenshot_url
    ? `${getApiBase()}${state.screenshot_url}`
    : "";

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Globe className="h-5 w-5 text-cyan-400" />
            <h2 className="text-base font-semibold text-white">{t.browserTitle}</h2>
            {state?.active && (
              <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs text-emerald-300">
                {state.engine || "chromium"}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setHeadless((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
            >
              {headless ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5 text-emerald-400" />}
              {headless ? t.browserHeadless : t.browserVisible}
            </button>
            <button
              onClick={() => void runAction(async () => setState(await api.browserScreenshot()))}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              <Camera className="h-3.5 w-3.5" />
              {t.browserScreenshot}
            </button>
            <button
              onClick={() =>
                void runAction(async () => {
                  setState(await api.browserClose());
                  setTaskResult(null);
                })
              }
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-500/15 px-3 py-1.5 text-xs text-rose-300 ring-1 ring-rose-500/30 hover:bg-rose-500/25 disabled:opacity-50"
            >
              <PowerOff className="h-3.5 w-3.5" />
              {t.browserClose}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <input
            dir="ltr"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                void runAction(async () =>
                  setState(await api.browserNavigate(urlInput, headless))
                );
              }
            }}
            placeholder={t.browserUrlPlaceholder}
            className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
          />
          <button
            onClick={() =>
              void runAction(async () =>
                setState(await api.browserNavigate(urlInput, headless))
              )
            }
            disabled={busy}
            className="rounded-xl bg-cyan-500 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
          >
            {t.browserOpen}
          </button>
        </div>

        <div className="flex flex-wrap gap-2 border-t border-slate-800 pt-4">
          <select
            value={selectedModel}
            onChange={(e) => setSelectedModel(e.target.value)}
            className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200"
          >
            {(models.length > 0 ? models : ["smart-core", "smart-reasoning"]).map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <input
            value={taskInput}
            onChange={(e) => setTaskInput(e.target.value)}
            placeholder={t.browserAiTaskPlaceholder}
            className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
          />
          <button
            onClick={() =>
              void runAction(async () => {
                const res = await api.browserTask({
                  task: taskInput,
                  start_url: urlInput || undefined,
                  model: selectedModel,
                  headless,
                });
                setTaskResult(res);
                setState(res.state);
              })
            }
            disabled={busy || !taskInput.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            <Sparkles className="h-4 w-4" />
            {t.browserRunTask}
          </button>
        </div>

        <div className="grid gap-2 md:grid-cols-2">
          <div className="flex gap-2">
            <input
              dir="ltr"
              value={clickSelector}
              onChange={(e) => setClickSelector(e.target.value)}
              placeholder={t.browserClickPlaceholder}
              className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-200"
            />
            <button
              onClick={() =>
                void runAction(async () => setState(await api.browserClick(clickSelector)))
              }
              disabled={busy || !clickSelector.trim()}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              <MousePointerClick className="h-3.5 w-3.5" />
              Click
            </button>
          </div>
          <div className="flex gap-2">
            <input
              dir="ltr"
              value={fillSelector}
              onChange={(e) => setFillSelector(e.target.value)}
              placeholder={t.browserFillPlaceholder}
              className="w-40 rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-200"
            />
            <input
              value={fillValue}
              onChange={(e) => setFillValue(e.target.value)}
              placeholder={t.browserFillValuePlaceholder}
              className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-200"
            />
            <button
              onClick={() =>
                void runAction(async () =>
                  setState(await api.browserFill(fillSelector, fillValue, true))
                )
              }
              disabled={busy || !fillSelector.trim()}
              className="rounded-xl border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              Fill
            </button>
          </div>
        </div>

        {error && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}
      </div>

      {taskResult && (
        <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-5 space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wide text-emerald-400">
            AI Browser Agent Result ({taskResult.steps.length} steps)
          </div>
          <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-100">
            {taskResult.answer}
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 lg:col-span-7">
          <div className="mb-2 flex items-center justify-between text-xs text-slate-400">
            <span className="truncate font-medium text-slate-200">
              {state?.title || "No page loaded"}
            </span>
            <span dir="ltr" className="truncate text-cyan-300">
              {state?.url}
            </span>
          </div>
          {screenshotSrc ? (
            <img
              src={screenshotSrc}
              alt="Browser preview"
              className="w-full rounded-xl border border-slate-800 object-contain"
            />
          ) : (
            <div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-slate-800 text-xs text-slate-500">
              Open a URL or run an AI task to see the live browser viewport.
            </div>
          )}
        </div>

        <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-4 lg:col-span-5">
          <div>
            <h3 className="mb-1.5 text-xs font-semibold uppercase text-slate-400">
              Observed Page Text
            </h3>
            <div className="h-44 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs leading-relaxed text-slate-300">
              {state?.text_excerpt || "—"}
            </div>
          </div>
          <div>
            <h3 className="mb-1.5 text-xs font-semibold uppercase text-slate-400">
              Links ({state?.links.length ?? 0})
            </h3>
            <div dir="ltr" className="max-h-36 space-y-1 overflow-y-auto text-xs">
              {(state?.links ?? []).map((l, i) => (
                <button
                  key={i}
                  onClick={() => {
                    setUrlInput(l.href);
                    void runAction(async () =>
                      setState(await api.browserNavigate(l.href, headless))
                    );
                  }}
                  className="block w-full truncate rounded-lg px-2 py-1 text-left text-cyan-300 hover:bg-slate-800"
                >
                  {l.text || l.href}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
