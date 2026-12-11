import { useState } from "react";
import {
  ArrowUp,
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Layers,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { api } from "../api";
import type { DoctorCheck, KeyInventoryResponse, Language, PresetItem } from "../types";
import { Panel } from "./ui";

interface KeyVaultViewProps {
  t: Record<string, string>;
  lang: Language;
  inventory: KeyInventoryResponse | null;
  presets: PresetItem[];
  activePreset: string;
  onRefresh: () => void;
}

export function KeyVaultView({
  t,
  lang,
  inventory,
  presets,
  activePreset,
  onRefresh,
}: KeyVaultViewProps) {
  const [showMaster, setShowMaster] = useState(false);
  const [copiedMaster, setCopiedMaster] = useState(false);
  const [draftInputs, setDraftInputs] = useState<Record<string, string>>({});
  const [probeResults, setProbeResults] = useState<Record<string, DoctorCheck>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleCopyMaster = async () => {
    const val = inventory?.master_key.value;
    if (!val) return;
    await navigator.clipboard.writeText(val);
    setCopiedMaster(true);
    setTimeout(() => setCopiedMaster(false), 1500);
  };

  const handleRotateMaster = async () => {
    setBusyKey("master");
    setError(null);
    try {
      await api.rotateMasterKey();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to rotate master key.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddKey = async (envVar: string) => {
    const raw = (draftInputs[envVar] ?? "").trim();
    if (!raw) return;
    setBusyKey(envVar);
    setError(null);
    try {
      await api.addKeys(envVar, raw);
      setDraftInputs((prev) => ({ ...prev, [envVar]: "" }));
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add API key.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleProbe = async (provider: string, envVar: string, index: number) => {
    const id = `${envVar}:${index}`;
    setBusyKey(id);
    setError(null);
    try {
      const result = await api.probeKey(provider, envVar, index);
      setProbeResults((prev) => ({ ...prev, [id]: result }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to probe API key.");
    } finally {
      setBusyKey(null);
    }
  };

  const handlePromoteKey = async (envVar: string, index: number) => {
    setBusyKey(`${envVar}:promote:${index}`);
    setError(null);
    try {
      await api.promoteKey(envVar, index);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to promote key.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleRemoveKey = async (envVar: string, index: number) => {
    setBusyKey(`${envVar}:remove:${index}`);
    setError(null);
    try {
      await api.removeKey(envVar, index);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove key.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleApplyPreset = async (presetName: string) => {
    setBusyKey(`preset:${presetName}`);
    setError(null);
    try {
      await api.applyPreset(presetName);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply preset.");
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
          {error}
        </div>
      )}
      <Panel className="p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-emerald-400" />
              <h2 className="text-base font-semibold text-white">{t.masterKeyTitle}</h2>
            </div>
            <div dir="ltr" className="font-mono text-sm text-slate-300">
              {inventory?.master_key.configured
                ? showMaster
                  ? inventory.master_key.value
                  : inventory.master_key.masked
                : "Not generated"}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setShowMaster((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 px-3 py-2 text-xs text-slate-200 hover:bg-slate-800"
            >
              {showMaster ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
            <button
              onClick={() => void handleCopyMaster()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 px-3 py-2 text-xs text-slate-200 hover:bg-slate-800"
            >
              {copiedMaster ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedMaster ? t.copied : t.copy}
            </button>
            <button
              onClick={() => void handleRotateMaster()}
              disabled={busyKey === "master"}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 px-3 py-2 text-xs font-medium text-amber-300 ring-1 ring-amber-500/30 hover:bg-slate-700"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t.rotateMaster}
            </button>
          </div>
        </div>
      </Panel>

      <div className="grid gap-4 md:grid-cols-2">
        {(inventory?.providers ?? []).map((provider) => (
          <div
            key={provider.env_var}
            className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/70 p-5"
          >
            <div>
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-cyan-400" />
                  <div>
                    <h3 className="text-sm font-semibold text-white">{provider.label}</h3>
                    <p dir="ltr" className="font-mono text-[11px] text-slate-400">
                      {provider.env_var} / {provider.pool_var}
                    </p>
                  </div>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                    provider.configured
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-slate-800 text-slate-400"
                  }`}
                >
                  {provider.key_count} key(s)
                </span>
              </div>

              {provider.keys.length === 0 ? (
                <p className="mb-3 rounded-xl border border-dashed border-slate-800 py-4 text-center text-xs text-slate-500">
                  {t.noKeysWarn}
                </p>
              ) : (
                <div className="mb-3 space-y-2">
                  {provider.keys.map((slot) => {
                    const probe = probeResults[`${provider.env_var}:${slot.index}`];
                    return (
                      <div
                        key={slot.index}
                        className="rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-slate-400">#{slot.index}</span>
                            <code className="text-xs text-slate-200">{slot.masked}</code>
                            {slot.index === 1 && (
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                                {t.activePrimary}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() =>
                                void handleProbe(provider.provider, provider.env_var, slot.index)
                              }
                              disabled={busyKey === `${provider.env_var}:${slot.index}`}
                              className="rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-cyan-300 hover:bg-slate-800"
                            >
                              {t.testKey}
                            </button>
                            {slot.index > 1 && (
                              <button
                                onClick={() => void handlePromoteKey(provider.env_var, slot.index)}
                                title={t.promoteKey}
                                className="rounded-lg border border-slate-700 p-1 text-slate-300 hover:bg-slate-800"
                              >
                                <ArrowUp className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              onClick={() => void handleRemoveKey(provider.env_var, slot.index)}
                              title={t.removeKey}
                              className="rounded-lg border border-slate-700 p-1 text-rose-400 hover:bg-rose-500/10"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                        {probe && (
                          <div
                            className={`mt-1.5 text-[11px] ${
                              probe.status === "ok"
                                ? "text-emerald-400"
                                : probe.status === "warn"
                                ? "text-amber-300"
                                : "text-rose-400"
                            }`}
                          >
                            {probe.detail}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex gap-2">
              <input
                type="password"
                value={draftInputs[provider.env_var] ?? ""}
                onChange={(e) =>
                  setDraftInputs((prev) => ({
                    ...prev,
                    [provider.env_var]: e.target.value,
                  }))
                }
                placeholder={t.addKeyPlaceholder}
                className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
              />
              <button
                onClick={() => void handleAddKey(provider.env_var)}
                disabled={busyKey === provider.env_var}
                className="inline-flex items-center gap-1 rounded-xl bg-emerald-500 px-3 py-2 text-xs font-medium text-slate-950 hover:bg-emerald-400"
              >
                <Plus className="h-3.5 w-3.5" />
                {t.addKey}
              </button>
            </div>
          </div>
        ))}
      </div>

      <Panel className="p-5 sm:p-6">
        <div className="mb-4 flex items-center gap-2">
          <Layers className="h-5 w-5 text-emerald-400" />
          <h2 className="text-base font-semibold text-white">{t.routingPresets}</h2>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          {presets.map((preset) => {
            const isActive = preset.name === activePreset;
            return (
              <div
                key={preset.name}
                className={`flex flex-col justify-between rounded-2xl border p-4 ${
                  isActive
                    ? "border-emerald-500/50 bg-emerald-500/10"
                    : "border-slate-800 bg-slate-950/60"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white">{preset.name}</span>
                    {isActive && (
                      <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[11px] text-emerald-300">
                        {t.activePreset}
                      </span>
                    )}
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-slate-400">
                    {lang === "ar" ? preset.summary_ar : preset.summary}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-1">
                    {preset.models.map((m) => (
                      <span
                        key={m}
                        className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300"
                      >
                        {m}
                      </span>
                    ))}
                  </div>
                </div>
                <button
                  onClick={() => void handleApplyPreset(preset.name)}
                  disabled={isActive || busyKey === `preset:${preset.name}`}
                  className="mt-4 w-full rounded-xl border border-slate-700 bg-slate-900 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                >
                  {isActive ? t.activePreset : t.applyPreset}
                </button>
              </div>
            );
          })}
        </div>
      </Panel>
    </div>
  );
}
