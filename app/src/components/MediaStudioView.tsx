import { useEffect, useState } from "react";
import { Download, Image as ImageIcon, Loader2, Sparkles, Video } from "lucide-react";
import { api, getApiBase } from "../api";
import type { MediaAsset } from "../types";

interface MediaStudioViewProps {
  mode: "image" | "video";
  t: Record<string, string>;
}

export function MediaStudioView({ mode, t }: MediaStudioViewProps) {
  const [items, setItems] = useState<MediaAsset[]>([]);
  const [prompt, setPrompt] = useState("");
  const [provider, setProvider] = useState("auto");
  const [model, setModel] = useState("");
  const [aspectRatio, setAspectRatio] = useState(mode === "image" ? "1:1" : "16:9");
  const [durationSeconds, setDurationSeconds] = useState(8);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadItems = async () => {
    const res = mode === "image" ? await api.listImages() : await api.listVideos();
    setItems(res.items);
  };

  useEffect(() => {
    setAspectRatio(mode === "image" ? "1:1" : "16:9");
    setProvider("auto");
    setModel("");
    setError(null);
    void loadItems();
  }, [mode]);

  // Poll running video jobs automatically
  useEffect(() => {
    if (mode !== "video") return;
    const hasRunning = items.some((i) => i.status === "running" || i.status === "queued");
    if (!hasRunning) return;
    const timer = setInterval(() => {
      void loadItems();
    }, 3500);
    return () => clearInterval(timer);
  }, [mode, items]);

  const handleGenerate = async () => {
    if (!prompt.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === "image") {
        await api.generateImage({
          prompt,
          provider,
          model,
          aspect_ratio: aspectRatio,
        });
      } else {
        await api.generateVideo({
          prompt,
          provider,
          model,
          aspect_ratio: aspectRatio,
          duration_seconds: durationSeconds,
        });
      }
      setPrompt("");
      await loadItems();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Generation failed.");
      await loadItems();
    } finally {
      setBusy(false);
    }
  };

  const providerOptions =
    mode === "image"
      ? [
          { value: "auto", label: "Auto (BYOK Pool)" },
          { value: "gemini", label: "Google Gemini (gemini-2.5-flash-image / Imagen)" },
          { value: "openai", label: "OpenAI (gpt-image-1)" },
          { value: "fal", label: "fal.ai (FLUX Schnell)" },
        ]
      : [
          { value: "auto", label: "Auto (BYOK Pool)" },
          { value: "gemini", label: "Google Veo (veo-3.1-generate-preview)" },
          { value: "fal", label: "fal.ai (LTX Video)" },
        ];

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          {mode === "image" ? (
            <ImageIcon className="h-5 w-5 text-amber-300" />
          ) : (
            <Video className="h-5 w-5 text-purple-300" />
          )}
          <h2 className="text-base font-semibold text-white">
            {mode === "image" ? t.imageStudioTitle : t.videoStudioTitle}
          </h2>
        </div>

        <textarea
          rows={3}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={t.mediaPromptPlaceholder}
          className="w-full resize-none rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
        />

        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap gap-3 text-xs">
            <label className="space-y-1">
              <span className="block text-slate-400">{t.providerLabel}</span>
              <select
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              >
                {providerOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="block text-slate-400">{t.aspectRatioLabel}</span>
              <select
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value)}
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              >
                <option value="1:1">1:1</option>
                <option value="16:9">16:9</option>
                <option value="9:16">9:16</option>
              </select>
            </label>

            {mode === "video" && (
              <label className="space-y-1">
                <span className="block text-slate-400">{t.durationLabel}</span>
                <select
                  value={durationSeconds}
                  onChange={(e) => setDurationSeconds(Number(e.target.value))}
                  className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                >
                  <option value={5}>5s</option>
                  <option value={8}>8s</option>
                </select>
              </label>
            )}
          </div>

          <button
            onClick={() => void handleGenerate()}
            disabled={busy || !prompt.trim()}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-medium text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {busy
              ? t.generating
              : mode === "image"
              ? t.generateImageBtn
              : t.generateVideoBtn}
          </button>
        </div>

        {error && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}
      </div>

      {items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 py-14 text-center text-sm text-slate-500">
          {t.noMediaYet}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => {
            const src = item.file_url ? `${getApiBase()}${item.file_url}` : "";
            return (
              <div
                key={item.id}
                className="flex flex-col justify-between overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/70"
              >
                <div className="bg-slate-950">
                  {item.status === "completed" && src ? (
                    mode === "image" ? (
                      <img
                        src={src}
                        alt={item.prompt}
                        className="h-56 w-full object-cover"
                      />
                    ) : (
                      <video
                        src={src}
                        controls
                        className="h-56 w-full object-cover"
                      />
                    )
                  ) : item.status === "running" || item.status === "queued" ? (
                    <div className="flex h-56 flex-col items-center justify-center gap-2 text-xs text-amber-300">
                      <Loader2 className="h-6 w-6 animate-spin" />
                      <span>Rendering ({item.provider}/{item.model})...</span>
                    </div>
                  ) : (
                    <div className="flex h-56 items-center justify-center p-4 text-center text-xs text-rose-400">
                      {item.error || "Failed"}
                    </div>
                  )}
                </div>

                <div className="space-y-2 p-4">
                  <p className="line-clamp-2 text-xs text-slate-200">{item.prompt}</p>
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>
                      {item.provider} · {item.aspect_ratio}
                    </span>
                    {src && (
                      <a
                        href={src}
                        download={item.file_name}
                        className="inline-flex items-center gap-1 text-emerald-400 hover:underline"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Save
                      </a>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
