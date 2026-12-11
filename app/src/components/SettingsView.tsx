import { useState } from "react";
import { Blocks, Check, FolderOpen, Globe, Image, Monitor, Radio, Settings, Video } from "lucide-react";
import { api } from "../api";
import type { CapabilityModule, Language, StudioSettings } from "../types";
import { Panel, PanelHeader } from "./ui";

interface SettingsViewProps {
  t: Record<string, string>;
  settings: StudioSettings;
  capabilities: CapabilityModule[];
  onSaved: (next: StudioSettings) => void;
}

export function SettingsView({
  t,
  settings,
  capabilities,
  onSaved,
}: SettingsViewProps) {
  const [form, setForm] = useState<StudioSettings>(settings);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    setError(null);
    try {
      const updated = await api.updateSettings(form);
      onSaved(updated);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save settings.");
    }
  };

  const moduleIcon = (id: string) => {
    if (id === "browser_agent") return <Globe className="h-4 w-4 text-cyan-300" />;
    if (id === "workspace_agent") return <FolderOpen className="h-4 w-4 text-emerald-300" />;
    if (id === "computer_use") return <Monitor className="h-4 w-4 text-emerald-300" />;
    if (id === "web_bridge") return <Radio className="h-4 w-4 text-emerald-300" />;
    if (id === "image_studio") return <Image className="h-4 w-4 text-amber-300" />;
    if (id === "video_studio") return <Video className="h-4 w-4 text-purple-300" />;
    return <Blocks className="h-4 w-4 text-emerald-400" />;
  };

  return (
    <div className="space-y-6">
      <Panel className="space-y-5 p-5 sm:p-6">
        <PanelHeader icon={Settings} title={t.settingsTitle} />

        <div className="grid gap-4 md:grid-cols-2">
          <label className="space-y-1.5 text-xs">
            <span className="text-slate-300">{t.languageLabel}</span>
            <select
              value={form.language}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, language: e.target.value as Language }))
              }
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
            >
              <option value="ar">العربية (RTL)</option>
              <option value="en">English (LTR)</option>
            </select>
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1.5 text-xs">
              <span className="text-slate-300">Host</span>
              <input
                dir="ltr"
                value={form.host}
                onChange={(e) => setForm((prev) => ({ ...prev, host: e.target.value }))}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
              />
            </label>
            <label className="space-y-1.5 text-xs">
              <span className="text-slate-300">Port</span>
              <input
                dir="ltr"
                type="number"
                value={form.port}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, port: Number(e.target.value) || 4000 }))
                }
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
              />
            </label>
          </div>
        </div>

        <div className="mt-4 space-y-3 text-sm">
          <label className="flex items-center gap-3 text-slate-200">
            <input
              type="checkbox"
              checked={form.auto_start_gateway}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, auto_start_gateway: e.target.checked }))
              }
              className="h-4 w-4 accent-emerald-500"
            />
            {t.autoStartLabel}
          </label>

          <label className="flex items-center gap-3 text-slate-200">
            <input
              type="checkbox"
              checked={form.allow_partial_providers}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  allow_partial_providers: e.target.checked,
                }))
              }
              className="h-4 w-4 accent-emerald-500"
            />
            {t.partialModeLabel}
          </label>
        </div>

        <button
          onClick={() => void handleSave()}
          className="mt-5 inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-emerald-400"
        >
          {saved && <Check className="h-4 w-4" />}
          {saved ? t.saved : t.saveSettings}
        </button>

        {error && (
          <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}
      </Panel>

      <Panel className="space-y-5 p-5 sm:p-6">
        <PanelHeader icon={Blocks} tone="cyan" title={t.capabilitiesTitle} />
        <div className="grid gap-3 md:grid-cols-2">
          {capabilities.map((mod) => (
            <div
              key={mod.id}
              className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-4 py-3"
            >
              <div className="flex items-center gap-2.5">
                {moduleIcon(mod.id)}
                <span className="text-sm text-slate-200">{mod.name}</span>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  mod.status === "ready"
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "bg-slate-800 text-slate-400"
                }`}
              >
                {mod.status === "ready" ? t.phaseReady : t.phasePlanned}
              </span>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}
