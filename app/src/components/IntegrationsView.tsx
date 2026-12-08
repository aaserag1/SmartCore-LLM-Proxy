import { useState } from "react";
import { Check, Copy, Plug, Stethoscope } from "lucide-react";
import { api } from "../api";
import type { DoctorResponse, IntegrationsResponse } from "../types";

interface IntegrationsViewProps {
  t: Record<string, string>;
  integrations: IntegrationsResponse | null;
}

export function IntegrationsView({ t, integrations }: IntegrationsViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [doctor, setDoctor] = useState<DoctorResponse | null>(null);
  const [runningDoctor, setRunningDoctor] = useState(false);

  const handleCopy = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const runCheck = async (offline: boolean) => {
    setRunningDoctor(true);
    try {
      setDoctor(await api.runDoctor(offline));
    } finally {
      setRunningDoctor(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Stethoscope className="h-5 w-5 text-emerald-400" />
            <h2 className="text-base font-semibold text-white">{t.doctorTitle}</h2>
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => void runCheck(true)}
              disabled={runningDoctor}
              className="rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              {t.runOfflineDoctor}
            </button>
            <button
              onClick={() => void runCheck(false)}
              disabled={runningDoctor}
              className="rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-medium text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              {t.runLiveDoctor}
            </button>
          </div>
        </div>

        {doctor && (
          <div className="space-y-2">
            {doctor.checks.map((check, idx) => (
              <div
                key={`${check.name}-${idx}`}
                className="flex items-start justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 text-xs"
              >
                <div className="flex items-center gap-2.5">
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                      check.status === "ok"
                        ? "bg-emerald-500/15 text-emerald-300"
                        : check.status === "warn"
                        ? "bg-amber-500/15 text-amber-300"
                        : "bg-rose-500/15 text-rose-300"
                    }`}
                  >
                    {check.status}
                  </span>
                  <span className="font-mono text-slate-300">{check.name}</span>
                </div>
                <span className="text-end text-slate-400">{check.detail}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Plug className="h-5 w-5 text-cyan-400" />
          <h2 className="text-base font-semibold text-white">{t.integrationsTitle}</h2>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          {(integrations?.clients ?? []).map((client) => {
            const copyText = client.snippet
              ? client.snippet
              : JSON.stringify(client.config ?? {}, null, 2);
            return (
              <div
                key={client.id}
                className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/70 p-5"
              >
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-white">{client.name}</h3>
                    <button
                      onClick={() => void handleCopy(client.id, copyText)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
                    >
                      {copiedId === client.id ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {copiedId === client.id ? t.copied : t.copy}
                    </button>
                  </div>
                  <p className="mb-3 text-xs text-slate-400">{client.description}</p>

                  {client.config && (
                    <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs">
                      {Object.entries(client.config).map(([k, v]) => (
                        <div key={k} className="flex items-center justify-between gap-2">
                          <span className="text-slate-400">{k}</span>
                          <code dir="ltr" className="truncate text-emerald-300">
                            {v}
                          </code>
                        </div>
                      ))}
                    </div>
                  )}

                  {client.snippet && (
                    <pre
                      dir="ltr"
                      className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-xs text-slate-300"
                    >
                      {client.snippet}
                    </pre>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
