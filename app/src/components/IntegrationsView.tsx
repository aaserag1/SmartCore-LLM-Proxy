import { useState } from "react";
import { Check, Copy, Plug, Stethoscope } from "lucide-react";
import { api } from "../api";
import type { DoctorResponse, IntegrationsResponse } from "../types";
import { Panel, PanelHeader } from "./ui";
import { McpServersPanel } from "./McpServersPanel";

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
      <McpServersPanel t={t} />

      <Panel className="space-y-4 p-5 sm:p-6">
        <PanelHeader
          icon={Stethoscope}
          title={t.doctorTitle}
          actions={
            <>
              <button
                type="button"
                onClick={() => void runCheck(true)}
                disabled={runningDoctor}
                className="min-h-9 rounded-xl border border-white/[0.08] bg-white/[0.025] px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:bg-white/[0.07] disabled:opacity-50"
              >
                {t.runOfflineDoctor}
              </button>
              <button
                type="button"
                onClick={() => void runCheck(false)}
                disabled={runningDoctor}
                className="min-h-9 rounded-xl bg-gradient-to-r from-emerald-400 to-teal-300 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:brightness-110 disabled:opacity-50"
              >
                {t.runLiveDoctor}
              </button>
            </>
          }
        />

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
      </Panel>

      <div className="space-y-4">
        <PanelHeader icon={Plug} tone="cyan" title={t.integrationsTitle} />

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
