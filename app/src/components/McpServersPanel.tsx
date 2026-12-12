import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  FileJson,
  Pencil,
  Play,
  Plus,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Unplug,
} from "lucide-react";
import { api } from "../api";
import type {
  McpServerConfigPayload,
  McpServerState,
  McpServerStatus,
  McpToolCallResult,
  McpToolInfo,
  McpTransport,
} from "../types";
import { Badge, Button, EmptyState, Panel, PanelHeader, Skeleton, type StatusTone } from "./ui";
import { Modal } from "./SkillsView";

const FIELD =
  "w-full rounded-lg border border-line bg-canvas px-3 py-2 text-[13px] text-fg placeholder:text-fg-subtle focus:border-line-strong focus:outline-none";
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;

const STATE_TONE: Record<McpServerState, StatusTone> = {
  idle: "neutral",
  connecting: "warning",
  connected: "success",
  disconnected: "neutral",
  error: "danger",
  disabled: "neutral",
  untrusted: "warning",
  invalid: "danger",
};

function stateLabel(state: McpServerState, t: Record<string, string>): string {
  const key = `mcpStatus${state.charAt(0).toUpperCase()}${state.slice(1)}`;
  return t[key] ?? state;
}

interface Draft {
  name: string;
  previousName: string | null;
  type: McpTransport;
  command: string;
  args: string;
  cwd: string;
  env: string;
  url: string;
  headers: string;
  timeout: string;
  description: string;
  alwaysAllow: string[];
  disabled: boolean;
}

const EMPTY_DRAFT: Draft = {
  name: "",
  previousName: null,
  type: "stdio",
  command: "",
  args: "",
  cwd: "",
  env: "",
  url: "",
  headers: "",
  timeout: "",
  description: "",
  alwaysAllow: [],
  disabled: false,
};

function mapToLines(map: Record<string, string>, sep: string): string {
  return Object.entries(map)
    .map(([k, v]) => `${k}${sep}${v}`)
    .join("\n");
}

function linesToMap(text: string, sep: "=" | ":"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const idx = line.indexOf(sep);
    if (idx <= 0) continue;
    out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return out;
}

function draftFromServer(server: McpServerStatus): Draft {
  return {
    name: server.name,
    previousName: server.name,
    type: server.type === "invalid" ? "stdio" : server.type,
    command: server.command,
    args: server.args.join("\n"),
    cwd: server.cwd,
    env: mapToLines(server.env, "="),
    url: server.url,
    headers: mapToLines(server.headers, ": "),
    timeout: server.timeout ? String(server.timeout) : "",
    description: server.description,
    alwaysAllow: server.always_allow,
    disabled: server.disabled,
  };
}

function draftToConfig(draft: Draft): McpServerConfigPayload {
  const config: McpServerConfigPayload = {
    type: draft.type,
    description: draft.description.trim() || undefined,
    disabled: draft.disabled || undefined,
    alwaysAllow: draft.alwaysAllow.length ? draft.alwaysAllow : undefined,
  };
  const timeout = Number(draft.timeout);
  if (draft.timeout.trim() && Number.isFinite(timeout)) config.timeout = timeout;
  if (draft.type === "stdio") {
    config.command = draft.command.trim();
    config.args = draft.args.split("\n").map((a) => a.trim()).filter(Boolean);
    config.env = linesToMap(draft.env, "=");
    if (draft.cwd.trim()) config.cwd = draft.cwd.trim();
  } else {
    config.url = draft.url.trim();
    config.headers = linesToMap(draft.headers, ":");
  }
  return config;
}

/** Exact launch line shown before saving / trusting a server. */
export function launchLine(server: Pick<McpServerStatus, "type" | "command" | "args" | "url">): string {
  if (server.type === "stdio") {
    return [server.command, ...server.args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a))].join(" ");
  }
  return server.url;
}

export function McpServersPanel({ t }: { t: Record<string, string> }) {
  const [data, setData] = useState<{ available: boolean; config_path: string; servers: McpServerStatus[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [draft, setDraft] = useState<Draft | null>(null);
  const [importText, setImportText] = useState<string | null>(null);
  const [trusting, setTrusting] = useState<McpServerStatus | null>(null);

  const refresh = async () => {
    try {
      setData(await api.listMcpServers());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const replaceServer = (server: McpServerStatus) =>
    setData((prev) =>
      prev ? { ...prev, servers: prev.servers.map((s) => (s.name === server.name ? server : s)) } : prev
    );

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const connect = (name: string) =>
    run(`connect:${name}`, async () => {
      replaceServer({ ...(data?.servers.find((s) => s.name === name) as McpServerStatus), status: "connecting", error: "" });
      const status = await api.connectMcpServer(name);
      replaceServer(status);
      if (status.status === "connected") setExpanded((prev) => ({ ...prev, [name]: true }));
    });

  const saveDraft = async () => {
    if (!draft) return;
    await run("save", async () => {
      await api.saveMcpServer(draft.name.trim(), draftToConfig(draft), draft.previousName);
      setDraft(null);
      await refresh();
    });
  };

  const importPreview = useMemo(() => {
    if (!importText?.trim()) return null;
    try {
      const parsed = JSON.parse(importText) as Record<string, unknown>;
      const servers = (parsed.mcpServers ?? parsed.servers ?? parsed) as Record<string, Record<string, unknown>>;
      return Object.entries(servers).map(([name, cfg]) => ({
        name,
        line: cfg?.command
          ? [String(cfg.command), ...((cfg.args as unknown[]) ?? []).map(String)].join(" ")
          : String(cfg?.url ?? "?"),
      }));
    } catch {
      return "invalid" as const;
    }
  }, [importText]);

  const doImport = async () => {
    if (!importText) return;
    await run("import", async () => {
      const res = await api.importMcpServers(importText);
      const failed = Object.entries(res.errors);
      setImportText(null);
      await refresh();
      if (failed.length) setError(failed.map(([k, v]) => `${k}: ${v}`).join("\n"));
    });
  };

  const draftValid =
    draft !== null &&
    NAME_RE.test(draft.name.trim()) &&
    (draft.type === "stdio" ? draft.command.trim() !== "" : /^https?:\/\/\S+$/i.test(draft.url.trim()));

  return (
    <Panel className="space-y-4 p-5 sm:p-6">
      <PanelHeader
        icon={PlugZap}
        title={t.mcpTitle}
        description={t.mcpDescription}
        actions={
          <>
            <Button size="sm" variant="subtle" onClick={() => void refresh()} icon={<RefreshCw className="h-3.5 w-3.5" />} aria-label="refresh" />
            <Button size="sm" variant="secondary" onClick={() => setImportText("")} icon={<FileJson className="h-3.5 w-3.5" />}>
              {t.mcpImport}
            </Button>
            <Button size="sm" variant="primary" onClick={() => setDraft({ ...EMPTY_DRAFT })} icon={<Plus className="h-3.5 w-3.5" />}>
              {t.mcpAddServer}
            </Button>
          </>
        }
      />

      {data && !data.available && (
        <div className="flex items-start gap-2 rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-xs text-warning">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{t.mcpNotInstalled}</span>
        </div>
      )}
      {error && (
        <pre dir="auto" className="whitespace-pre-wrap rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 text-xs text-danger">
          {error}
        </pre>
      )}

      {!data ? (
        <div className="space-y-2">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      ) : data.servers.length === 0 ? (
        <EmptyState icon={PlugZap} title={t.mcpEmpty} description={t.mcpEmptyHint} />
      ) : (
        <div className="space-y-2.5">
          {data.servers.map((server) => (
            <ServerRow
              key={server.name}
              server={server}
              t={t}
              busy={busy}
              expanded={Boolean(expanded[server.name])}
              onToggleExpand={() => setExpanded((prev) => ({ ...prev, [server.name]: !prev[server.name] }))}
              onConnect={() => void connect(server.name)}
              onDisconnect={() =>
                void run(`disconnect:${server.name}`, async () => replaceServer(await api.disconnectMcpServer(server.name)))
              }
              onToggleEnabled={() =>
                void run(`enable:${server.name}`, async () =>
                  replaceServer(await api.setMcpServerEnabled(server.name, server.disabled))
                )
              }
              onEdit={() => setDraft(draftFromServer(server))}
              onDelete={() => {
                if (!window.confirm(`${t.mcpDeleteConfirm}\n\n${server.name}`)) return;
                void run(`delete:${server.name}`, async () => {
                  await api.deleteMcpServer(server.name);
                  await refresh();
                });
              }}
              onTrust={() => setTrusting(server)}
              onAlwaysAllow={(tool, allow) =>
                void run(`allow:${server.name}`, async () =>
                  replaceServer(await api.setMcpToolAlwaysAllow(server.name, tool, allow))
                )
              }
            />
          ))}
        </div>
      )}

      {data && (
        <p className="text-[11px] text-fg-subtle">
          {t.mcpConfigPath}:{" "}
          <code dir="ltr" className="font-mono">
            {data.config_path}
          </code>
        </p>
      )}

      {trusting && (
        <Modal onClose={() => setTrusting(null)} closeLabel={t.mcpCancel}>
          <h3 className="mb-2 pe-8 text-[15px] font-semibold text-fg">{t.mcpTrust}</h3>
          <p className="mb-3 text-[13px] text-fg-muted">{t.mcpTrustConfirm}</p>
          <LaunchPreview server={trusting} />
          <div className="mt-4 flex justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={() => setTrusting(null)}>
              {t.mcpCancel}
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<ShieldCheck className="h-3.5 w-3.5" />}
              onClick={() =>
                void run(`trust:${trusting.name}`, async () => {
                  replaceServer(await api.trustMcpServer(trusting.name));
                  const name = trusting.name;
                  setTrusting(null);
                  await connect(name);
                })
              }
            >
              {t.mcpTrust}
            </Button>
          </div>
        </Modal>
      )}

      {importText !== null && (
        <Modal onClose={() => setImportText(null)} closeLabel={t.mcpCancel} wide>
          <h3 className="mb-1 pe-8 text-[15px] font-semibold text-fg">{t.mcpImport}</h3>
          <p className="mb-3 text-xs text-fg-muted">{t.mcpImportHint}</p>
          <textarea
            dir="ltr"
            rows={10}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder={'{\n  "mcpServers": {\n    "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "D:/notes"] }\n  }\n}'}
            className={`${FIELD} resize-y font-mono text-[12px]`}
          />
          {importPreview === "invalid" && <p className="mt-2 text-xs text-danger">Invalid JSON</p>}
          {Array.isArray(importPreview) && importPreview.length > 0 && (
            <div className="mt-3 space-y-1.5">
              <p className="text-xs text-fg-muted">{t.mcpSaveConfirm}</p>
              {importPreview.map((item) => (
                <div key={item.name} className="rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs">
                  <span className="font-semibold text-fg">{item.name}</span>{" "}
                  <code dir="ltr" className="break-all font-mono text-fg-muted">
                    {item.line}
                  </code>
                </div>
              ))}
            </div>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={() => setImportText(null)}>
              {t.mcpCancel}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!Array.isArray(importPreview) || importPreview.length === 0 || busy === "import"}
              onClick={() => void doImport()}
            >
              {t.mcpImportBtn}
            </Button>
          </div>
        </Modal>
      )}

      {draft && (
        <Modal onClose={() => setDraft(null)} closeLabel={t.mcpCancel} wide>
          <h3 className="mb-4 pe-8 text-[15px] font-semibold text-fg">
            {draft.previousName ? `${t.mcpEdit}: ${draft.previousName}` : t.mcpAddServer}
          </h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1.5 text-xs text-fg-muted">
              <span>{t.mcpFieldName}</span>
              <input
                dir="ltr"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="github"
                className={FIELD}
              />
            </label>
            <label className="space-y-1.5 text-xs text-fg-muted">
              <span>{t.mcpFieldTransport}</span>
              <select
                value={draft.type}
                onChange={(e) => setDraft({ ...draft, type: e.target.value as McpTransport })}
                className={FIELD}
              >
                <option value="stdio">{t.mcpTransportStdio}</option>
                <option value="http">{t.mcpTransportHttp}</option>
                <option value="sse">{t.mcpTransportSse}</option>
              </select>
            </label>
            {draft.type === "stdio" ? (
              <>
                <label className="space-y-1.5 text-xs text-fg-muted sm:col-span-2">
                  <span>{t.mcpFieldCommand}</span>
                  <input
                    dir="ltr"
                    value={draft.command}
                    onChange={(e) => setDraft({ ...draft, command: e.target.value })}
                    placeholder="npx"
                    className={`${FIELD} font-mono`}
                  />
                </label>
                <label className="space-y-1.5 text-xs text-fg-muted">
                  <span>{t.mcpFieldArgs}</span>
                  <textarea
                    dir="ltr"
                    rows={4}
                    value={draft.args}
                    onChange={(e) => setDraft({ ...draft, args: e.target.value })}
                    placeholder={"-y\n@modelcontextprotocol/server-github"}
                    className={`${FIELD} resize-y font-mono text-[12px]`}
                  />
                </label>
                <label className="space-y-1.5 text-xs text-fg-muted">
                  <span>{t.mcpFieldEnv}</span>
                  <textarea
                    dir="ltr"
                    rows={4}
                    value={draft.env}
                    onChange={(e) => setDraft({ ...draft, env: e.target.value })}
                    placeholder={"GITHUB_PERSONAL_ACCESS_TOKEN=${GITHUB_TOKEN}"}
                    className={`${FIELD} resize-y font-mono text-[12px]`}
                  />
                </label>
                <label className="space-y-1.5 text-xs text-fg-muted sm:col-span-2">
                  <span>{t.mcpFieldCwd}</span>
                  <input
                    dir="ltr"
                    value={draft.cwd}
                    onChange={(e) => setDraft({ ...draft, cwd: e.target.value })}
                    className={`${FIELD} font-mono`}
                  />
                </label>
              </>
            ) : (
              <>
                <label className="space-y-1.5 text-xs text-fg-muted sm:col-span-2">
                  <span>{t.mcpFieldUrl}</span>
                  <input
                    dir="ltr"
                    value={draft.url}
                    onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                    placeholder="https://example.com/mcp"
                    className={`${FIELD} font-mono`}
                  />
                </label>
                <label className="space-y-1.5 text-xs text-fg-muted sm:col-span-2">
                  <span>{t.mcpFieldHeaders}</span>
                  <textarea
                    dir="ltr"
                    rows={3}
                    value={draft.headers}
                    onChange={(e) => setDraft({ ...draft, headers: e.target.value })}
                    placeholder={"Authorization: Bearer ${MY_MCP_TOKEN}"}
                    className={`${FIELD} resize-y font-mono text-[12px]`}
                  />
                </label>
              </>
            )}
            <p className="text-[11px] leading-relaxed text-fg-subtle sm:col-span-2">{t.mcpSecretsHint}</p>
            <label className="space-y-1.5 text-xs text-fg-muted">
              <span>{t.mcpFieldTimeout}</span>
              <input
                dir="ltr"
                inputMode="numeric"
                value={draft.timeout}
                onChange={(e) => setDraft({ ...draft, timeout: e.target.value })}
                placeholder="120"
                className={FIELD}
              />
            </label>
            <label className="space-y-1.5 text-xs text-fg-muted">
              <span>{t.mcpFieldDescription}</span>
              <input
                dir="auto"
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                className={FIELD}
              />
            </label>
          </div>
          {draftValid && (
            <div className="mt-4 space-y-1.5">
              <p className="text-xs text-fg-muted">{t.mcpSaveConfirm}</p>
              <LaunchPreview
                server={{
                  type: draft.type,
                  command: draft.command.trim(),
                  args: draft.args.split("\n").map((a) => a.trim()).filter(Boolean),
                  url: draft.url.trim(),
                  cwd: draft.cwd.trim(),
                }}
              />
            </div>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={() => setDraft(null)}>
              {t.mcpCancel}
            </Button>
            <Button size="sm" variant="primary" disabled={!draftValid || busy === "save"} onClick={() => void saveDraft()}>
              {t.mcpSave}
            </Button>
          </div>
        </Modal>
      )}
    </Panel>
  );
}

function LaunchPreview({
  server,
}: {
  server: Pick<McpServerStatus, "type" | "command" | "args" | "url" | "cwd">;
}) {
  return (
    <pre dir="ltr" className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-[12px] text-fg">
      {server.type === "stdio" ? "$ " : ""}
      {launchLine(server)}
      {server.type === "stdio" && server.cwd ? `\n# cwd: ${server.cwd}` : ""}
    </pre>
  );
}

function ServerRow({
  server,
  t,
  busy,
  expanded,
  onToggleExpand,
  onConnect,
  onDisconnect,
  onToggleEnabled,
  onEdit,
  onDelete,
  onTrust,
  onAlwaysAllow,
}: {
  server: McpServerStatus;
  t: Record<string, string>;
  busy: string | null;
  expanded: boolean;
  onToggleExpand: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onToggleEnabled: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onTrust: () => void;
  onAlwaysAllow: (tool: string, allow: boolean) => void;
}) {
  const connecting = busy === `connect:${server.name}` || server.status === "connecting";
  const usable = !server.disabled && server.trusted;
  return (
    <div className={`rounded-lg border border-line bg-surface ${server.disabled ? "opacity-70" : ""}`}>
      <div className="flex flex-wrap items-start gap-3 p-3.5">
        <button
          type="button"
          onClick={onToggleExpand}
          aria-expanded={expanded}
          className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-surface-2"
        >
          <ChevronDown className={`h-4 w-4 transition-transform ${expanded ? "" : "-rotate-90 rtl:rotate-90"}`} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span dir="ltr" className="font-mono text-[13px] font-semibold text-fg">
              {server.name}
            </span>
            <Badge tone={STATE_TONE[server.status]} dot>
              {stateLabel(server.status, t)}
            </Badge>
            <Badge tone="neutral">{server.type}</Badge>
            {server.tools.length > 0 && (
              <Badge tone="info">
                {server.tools.length} {t.mcpTools}
              </Badge>
            )}
            {server.server_info?.name && (
              <span dir="ltr" className="text-[11px] text-fg-subtle">
                {server.server_info.name} {server.server_info.version}
              </span>
            )}
          </div>
          {server.description && <p className="mt-1 text-xs text-fg-muted" dir="auto">{server.description}</p>}
          <code dir="ltr" className="mt-1 block truncate font-mono text-[11.5px] text-fg-subtle">
            {launchLine(server)}
          </code>
          {server.status === "untrusted" && <p className="mt-1.5 text-xs text-warning">{t.mcpUntrustedHint}</p>}
          {server.error && (
            <pre dir="ltr" className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-md border border-danger/20 bg-danger/5 px-2.5 py-1.5 font-mono text-[11px] text-danger">
              {server.error}
            </pre>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {server.status === "untrusted" ? (
            <Button size="sm" variant="primary" onClick={onTrust} icon={<ShieldCheck className="h-3.5 w-3.5" />}>
              {t.mcpTrust}
            </Button>
          ) : (
            usable && (
              <Button
                size="sm"
                variant="secondary"
                disabled={connecting}
                onClick={onConnect}
                icon={<RefreshCw className={`h-3.5 w-3.5 ${connecting ? "animate-spin" : ""}`} />}
              >
                {t.mcpConnect}
              </Button>
            )
          )}
          {server.status === "connected" && (
            <Button size="sm" variant="subtle" onClick={onDisconnect} icon={<Unplug className="h-3.5 w-3.5" />}>
              {t.mcpDisconnect}
            </Button>
          )}
          {server.status !== "invalid" && (
            <Button size="sm" variant="subtle" onClick={onToggleEnabled}>
              {server.disabled ? t.mcpEnable : t.mcpDisable}
            </Button>
          )}
          <Button size="sm" variant="subtle" onClick={onEdit} icon={<Pencil className="h-3.5 w-3.5" />}>
            {t.mcpEdit}
          </Button>
          <Button size="sm" variant="subtle" onClick={onDelete} className="text-danger" icon={<Trash2 className="h-3.5 w-3.5" />}>
            {t.mcpDelete}
          </Button>
        </div>
      </div>
      {expanded && (
        <div className="space-y-2 border-t border-line px-3.5 py-3">
          {server.tools.length === 0 ? (
            <p className="text-xs text-fg-subtle">{t.mcpNoTools}</p>
          ) : (
            server.tools.map((tool) => (
              <ToolRow
                key={tool.name}
                server={server.name}
                tool={tool}
                t={t}
                onAlwaysAllow={(allow) => onAlwaysAllow(tool.name, allow)}
              />
            ))
          )}
        </div>
      )}
    </div>
  );
}

function exampleArgs(schema: Record<string, unknown>): string {
  const props = (schema?.properties ?? {}) as Record<string, { type?: string; default?: unknown }>;
  const sample: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(props)) {
    if (spec?.default !== undefined) sample[key] = spec.default;
    else if (spec?.type === "number" || spec?.type === "integer") sample[key] = 0;
    else if (spec?.type === "boolean") sample[key] = false;
    else if (spec?.type === "array") sample[key] = [];
    else if (spec?.type === "object") sample[key] = {};
    else sample[key] = "";
  }
  return JSON.stringify(sample, null, 2);
}

function ToolRow({
  server,
  tool,
  t,
  onAlwaysAllow,
}: {
  server: string;
  tool: McpToolInfo;
  t: Record<string, string>;
  onAlwaysAllow: (allow: boolean) => void;
}) {
  const [trying, setTrying] = useState(false);
  const [args, setArgs] = useState(() => exampleArgs(tool.input_schema));
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<McpToolCallResult | null>(null);
  const [callError, setCallError] = useState<string | null>(null);

  const runTool = async () => {
    setRunning(true);
    setCallError(null);
    setResult(null);
    try {
      const parsed = args.trim() ? (JSON.parse(args) as Record<string, unknown>) : {};
      setResult(await api.callMcpTool(server, tool.name, parsed));
    } catch (err) {
      setCallError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="rounded-md border border-line bg-canvas/60 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <code dir="ltr" className="font-mono text-[12.5px] font-semibold text-fg">
          {tool.name}
        </code>
        {tool.read_only ? (
          <Badge tone="success">{t.mcpReadOnly}</Badge>
        ) : (
          <Badge tone={tool.always_allow ? "info" : "warning"}>{tool.always_allow ? t.mcpAlwaysAllow : t.mcpNeedsApproval}</Badge>
        )}
        <div className="ms-auto flex items-center gap-2">
          {!tool.read_only && (
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-fg-muted">
              <input type="checkbox" checked={tool.always_allow} onChange={(e) => onAlwaysAllow(e.target.checked)} />
              {t.mcpAlwaysAllow}
            </label>
          )}
          <Button size="sm" variant="subtle" onClick={() => setTrying((v) => !v)} icon={<Play className="h-3 w-3" />}>
            {t.mcpTryTool}
          </Button>
        </div>
      </div>
      {tool.description && (
        <p dir="auto" className="mt-1 line-clamp-3 text-xs leading-relaxed text-fg-muted">
          {tool.description}
        </p>
      )}
      {trying && (
        <div className="mt-2 space-y-2">
          <label className="block space-y-1 text-[11px] text-fg-muted">
            <span>{t.mcpArguments}</span>
            <textarea
              dir="ltr"
              rows={Math.min(10, Math.max(3, args.split("\n").length))}
              value={args}
              onChange={(e) => setArgs(e.target.value)}
              className={`${FIELD} resize-y font-mono text-[12px]`}
            />
          </label>
          <Button size="sm" variant="primary" disabled={running} onClick={() => void runTool()}>
            {t.mcpRun}
          </Button>
          {callError && <pre className="whitespace-pre-wrap text-xs text-danger">{callError}</pre>}
          {result && (
            <div>
              <p className="mb-1 text-[11px] text-fg-muted">
                {t.mcpResult} · {result.duration_s}s
              </p>
              <pre
                dir="auto"
                className={`max-h-64 overflow-auto whitespace-pre-wrap rounded-md border px-2.5 py-1.5 font-mono text-[11.5px] ${
                  result.is_error ? "border-danger/25 text-danger" : "border-line text-fg"
                }`}
              >
                {result.text}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
