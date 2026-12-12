import type {
  BridgeAdapter,
  BridgeStatusResponse,
  BrowserState,
  BrowserTaskResult,
  CapabilityModule,
  ComputerDirResponse,
  ComputerScreenshotResponse,
  ComputerStatusResponse,
  ConversationDetail,
  ConversationSummary,
  DoctorCheck,
  DoctorResponse,
  GatewayStatus,
  HealthResponse,
  IntegrationsResponse,
  KeyInventoryResponse,
  McpServerConfigPayload,
  McpServerStatus,
  McpServersResponse,
  McpToolCallResult,
  MediaAsset,
  PresetItem,
  StatsResponse,
  StudioSettings,
  WorkspaceAction,
  ActionOutputEvent,
  SkillDetail,
  SkillSavePayload,
  SkillSummary,
  WorkspaceFileReadResponse,
  WorkspaceRecentFolder,
  WorkspaceTreeResponse,
} from "./types";

declare global {
  interface Window {
    smartcoreDesktop?: {
      apiBase?: string;
      platform?: string;
      isDesktop?: boolean;
      selectFolder?: () => Promise<string | null>;
      openExtensionFolder?: () => Promise<string | null>;
    };
  }
}

export function getApiBase(): string {
  const fromDesktop = window.smartcoreDesktop?.apiBase;
  if (fromDesktop) return fromDesktop.replace(/\/$/, "");
  if (window.location.protocol === "file:") return "http://127.0.0.1:4010";
  return "";
}

let studioTokenPromise: Promise<string> | null = null;

async function getStudioToken(forceRefresh = false): Promise<string> {
  if (forceRefresh) {
    studioTokenPromise = null;
  }
  if (!studioTokenPromise) {
    studioTokenPromise = fetch(`${getApiBase()}/api/session`, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Studio session bootstrap failed (HTTP ${res.status})`);
        const data = (await res.json()) as { token?: string };
        if (!data.token) throw new Error("Studio session token was not returned.");
        return data.token;
      })
      .catch((error) => {
        studioTokenPromise = null;
        throw error;
      });
  }
  return studioTokenPromise!;
}

async function fetchWithStudioAuth(path: string, init?: RequestInit): Promise<Response> {
  let studioToken = await getStudioToken();
  const buildInit = (token: string): RequestInit => ({
    ...init,
    headers: {
      "Content-Type": "application/json",
      "X-SmartCore-Studio-Token": token,
      ...(init?.headers ?? {}),
    },
  });
  let res = await fetch(`${getApiBase()}${path}`, buildInit(studioToken));
  if (res.status === 401 && !init?.signal?.aborted) {
    studioToken = await getStudioToken(true);
    res = await fetch(`${getApiBase()}${path}`, buildInit(studioToken));
  }
  return res;
}

async function readSseStream(
  res: Response,
  onEvent: (ev: Record<string, unknown>) => void
): Promise<void> {
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || `HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    for (const block of blocks) {
      const line = block
        .split("\n")
        .find((entry) => entry.startsWith("data:"));
      if (!line) continue;
      try {
        onEvent(JSON.parse(line.slice(5).trim()));
      } catch {
        // ignore partial JSON chunks
      }
    }
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetchWithStudioAuth(path, init);
  if (!res.ok) {
    const body = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(body.detail || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () => requestJson<HealthResponse>("/api/health"),
  capabilities: () =>
    requestJson<{ phase: number; modules: CapabilityModule[] }>("/api/capabilities"),

  startGateway: (body?: { allow_partial_providers?: boolean }) =>
    requestJson<GatewayStatus>("/api/gateway/start", {
      method: "POST",
      body: JSON.stringify(body ?? {}),
    }),
  stopGateway: () => requestJson<GatewayStatus>("/api/gateway/stop", { method: "POST" }),
  restartGateway: (body?: { allow_partial_providers?: boolean }) =>
    requestJson<GatewayStatus>("/api/gateway/restart", {
      method: "POST",
      body: JSON.stringify(body ?? {}),
    }),
  gatewayLogs: () => requestJson<{ lines: string[] }>("/api/gateway/logs"),

  getKeys: () => requestJson<KeyInventoryResponse>("/api/keys"),
  addKeys: (env_var: string, raw_keys: string) =>
    requestJson<KeyInventoryResponse>("/api/keys/add", {
      method: "POST",
      body: JSON.stringify({ env_var, raw_keys }),
    }),
  updateKeys: (env_var: string, keys: string[]) =>
    requestJson<KeyInventoryResponse>("/api/keys", {
      method: "PUT",
      body: JSON.stringify({ env_var, keys }),
    }),
  promoteKey: (env_var: string, index: number) =>
    requestJson<KeyInventoryResponse>("/api/keys/promote", {
      method: "POST",
      body: JSON.stringify({ env_var, index }),
    }),
  removeKey: (env_var: string, index: number) =>
    requestJson<KeyInventoryResponse>("/api/keys/remove", {
      method: "POST",
      body: JSON.stringify({ env_var, index }),
    }),
  probeKey: (provider: string, env_var: string, index: number) =>
    requestJson<DoctorCheck>("/api/keys/probe", {
      method: "POST",
      body: JSON.stringify({ provider, env_var, index }),
    }),
  rotateMasterKey: () =>
    requestJson<KeyInventoryResponse>("/api/keys/master/rotate", { method: "POST" }),

  getPresets: () =>
    requestJson<{ active: string; presets: PresetItem[] }>("/api/presets"),
  applyPreset: (preset: string) =>
    requestJson<{ ok: boolean; active: string; gateway: GatewayStatus }>(
      "/api/presets/apply",
      {
        method: "POST",
        body: JSON.stringify({ preset, restart_if_running: true }),
      }
    ),

  getStats: (hours?: number) =>
    requestJson<StatsResponse>(hours ? `/api/stats?hours=${hours}` : "/api/stats"),
  resetStats: () => requestJson<StatsResponse>("/api/stats/reset", { method: "POST" }),

  runDoctor: (offline = true) =>
    requestJson<DoctorResponse>(`/api/doctor?offline=${offline}&allow_partial=true`),

  getIntegrations: () => requestJson<IntegrationsResponse>("/api/integrations"),
  updateSettings: (patch: Partial<StudioSettings>) =>
    requestJson<StudioSettings>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(patch),
    }),

  listChats: () =>
    requestJson<{ conversations: ConversationSummary[] }>("/api/chats"),
  createChat: (title = "New Chat", model = "smart-core") =>
    requestJson<ConversationSummary>("/api/chats", {
      method: "POST",
      body: JSON.stringify({ title, model }),
    }),
  getChat: (id: string) => requestJson<ConversationDetail>(`/api/chats/${id}`),
  deleteChat: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/chats/${id}`, { method: "DELETE" }),
  approveTerminalAction: (chatId: string, actionId: string) =>
    requestJson<{ action: WorkspaceAction; continuation_error: string }>(
      `/api/chats/${encodeURIComponent(chatId)}/terminal-actions/${encodeURIComponent(actionId)}/approve`,
      { method: "POST" }
    ),

  async streamMessage(
    chatId: string,
    payload: {
      content: string;
      resume_action_id?: string;
      model: string;
      preferred_provider?: string | null;
      preferred_key_index?: number | null;
      temperature?: number;
      use_browser?: boolean;
      use_computer?: boolean;
      workspace_root?: string | null;
      allow_workspace_mutations?: boolean;
      mcp_servers?: string[];
    },
    onEvent: (ev: Record<string, unknown>) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const res = await fetchWithStudioAuth(`/api/chats/${chatId}/messages`, {
      method: "POST",
      body: JSON.stringify({ ...payload, stream: true }),
      signal,
    });
    await readSseStream(res, onEvent);
  },

  /** Live stdout/stderr of an approved run_command / run_terminal action (SSE). */
  async streamActionOutput(
    scope: "workspace" | "computer",
    actionId: string,
    onEvent: (ev: ActionOutputEvent) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const res = await fetchWithStudioAuth(
      `/api/${scope}/actions/${encodeURIComponent(actionId)}/output`,
      { method: "GET", signal }
    );
    await readSseStream(res, (ev) => onEvent(ev as unknown as ActionOutputEvent));
  },

  browserStatus: () => requestJson<BrowserState>("/api/browser/status"),
  browserNavigate: (url: string, headless?: boolean) =>
    requestJson<BrowserState>("/api/browser/navigate", {
      method: "POST",
      body: JSON.stringify({ url, headless }),
    }),
  browserClick: (selector: string) =>
    requestJson<BrowserState>("/api/browser/click", {
      method: "POST",
      body: JSON.stringify({ selector }),
    }),
  browserFill: (selector: string, value: string, submit = false) =>
    requestJson<BrowserState>("/api/browser/fill", {
      method: "POST",
      body: JSON.stringify({ selector, value, submit }),
    }),
  browserScreenshot: () =>
    requestJson<BrowserState>("/api/browser/screenshot", { method: "POST" }),
  browserClose: () =>
    requestJson<BrowserState>("/api/browser/close", { method: "POST" }),
  browserTask: (body: {
    task: string;
    start_url?: string;
    model: string;
    headless: boolean;
  }) =>
    requestJson<BrowserTaskResult>("/api/browser/task", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  listImages: () => requestJson<{ items: MediaAsset[] }>("/api/media/images"),
  generateImage: (body: {
    prompt: string;
    provider: string;
    model: string;
    aspect_ratio: string;
  }) =>
    requestJson<MediaAsset>("/api/media/images", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  listVideos: () => requestJson<{ items: MediaAsset[] }>("/api/media/videos"),
  generateVideo: (body: {
    prompt: string;
    provider: string;
    model: string;
    aspect_ratio: string;
    duration_seconds: number;
  }) =>
    requestJson<MediaAsset>("/api/media/videos", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getMediaJob: (id: string) => requestJson<MediaAsset>(`/api/media/jobs/${id}`),

  getBridgeStatus: () => requestJson<BridgeStatusResponse>("/api/bridge/status"),
  rotateBridgeToken: () =>
    requestJson<{ pairing_token: string }>("/api/bridge/token/rotate", { method: "POST" }),
  updateBridgeSettings: (body: {
    webhook_url?: string;
    webhook_secret?: string;
    rate_limit_ms?: number;
    send_history?: boolean;
  }) =>
    requestJson<BridgeStatusResponse>("/api/bridge/settings", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  saveBridgeAdapter: (body: Partial<BridgeAdapter> & { id: string }) =>
    requestJson<{ adapters: BridgeAdapter[] }>("/api/bridge/adapters", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  openPlaywrightBridge: (adapter_id: string, url?: string) =>
    requestJson<Record<string, unknown>>("/api/bridge/playwright/open", {
      method: "POST",
      body: JSON.stringify({ adapter_id, url: url || null }),
    }),
  closePlaywrightBridge: () =>
    requestJson<Record<string, unknown>>("/api/bridge/playwright/close", { method: "POST" }),
  toggleBridgeTab: (targetId: string, enabled: boolean) =>
    requestJson<Record<string, unknown>>(`/api/bridge/tabs/${encodeURIComponent(targetId)}/toggle`, {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),
  testBridgePrompt: (target_model: string, prompt: string) =>
    requestJson<Record<string, unknown>>("/api/bridge/test", {
      method: "POST",
      body: JSON.stringify({ target_model, prompt }),
    }),
  streamCompanion: async (
    payload: {
      mode: string;
      prompt: string;
      page_title?: string;
      page_url?: string;
      selection?: string;
      page_text?: string;
      model: string;
      save_to_chat?: boolean;
    },
    onEvent: (ev: Record<string, unknown>) => void
  ): Promise<void> => {
    const res = await fetchWithStudioAuth("/api/bridge/companion", {
      method: "POST",
      body: JSON.stringify({ ...payload, stream: true }),
    });
    if (!res.ok || !res.body) {
      const err = await res.json().catch(() => ({ detail: res.statusText }));
      throw new Error(err.detail || `HTTP ${res.status}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        const line = block.split("\n").find((entry) => entry.startsWith("data:"));
        if (!line) continue;
        try {
          onEvent(JSON.parse(line.slice(5).trim()));
        } catch {
          // ignore partial chunks
        }
      }
    }
  },
  extensionZipUrl: () => `${getApiBase()}/api/bridge/extension.zip`,

  recentWorkspaces: () =>
    requestJson<{ recent_folders: WorkspaceRecentFolder[] }>("/api/workspace/recent"),
  openWorkspace: (path: string) =>
    requestJson<WorkspaceTreeResponse>("/api/workspace/open", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  getWorkspaceTree: (path: string, subpath = ".") =>
    requestJson<WorkspaceTreeResponse>(
      `/api/workspace/tree?path=${encodeURIComponent(path)}&subpath=${encodeURIComponent(subpath)}`
    ),
  readWorkspaceFile: (root: string, path: string, startLine = 1, endLine = 250) =>
    requestJson<WorkspaceFileReadResponse>(
      `/api/workspace/file?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}&start_line=${startLine}&end_line=${endLine}`
    ),
  listWorkspaceActions: (conversationId?: string) =>
    requestJson<{ actions: WorkspaceAction[] }>(
      conversationId
        ? `/api/workspace/actions?conversation_id=${encodeURIComponent(conversationId)}`
        : "/api/workspace/actions"
    ),
  approveWorkspaceAction: (actionId: string) =>
    requestJson<WorkspaceAction>(
      `/api/workspace/actions/${encodeURIComponent(actionId)}/approve`,
      { method: "POST" }
    ),
  cancelWorkspaceAction: (actionId: string) =>
    requestJson<WorkspaceAction>(
      `/api/workspace/actions/${encodeURIComponent(actionId)}/cancel`,
      { method: "POST" }
    ),
  rejectWorkspaceAction: (actionId: string) =>
    requestJson<WorkspaceAction>(
      `/api/workspace/actions/${encodeURIComponent(actionId)}/reject`,
      { method: "POST" }
    ),

  listMcpServers: () => requestJson<McpServersResponse>("/api/mcp/servers"),
  saveMcpServer: (name: string, config: McpServerConfigPayload, previousName?: string | null) =>
    requestJson<McpServerStatus>(`/api/mcp/servers/${encodeURIComponent(name)}`, {
      method: "PUT",
      body: JSON.stringify({ config, previous_name: previousName ?? null }),
    }),
  deleteMcpServer: (name: string) =>
    requestJson<{ ok: boolean }>(`/api/mcp/servers/${encodeURIComponent(name)}`, { method: "DELETE" }),
  importMcpServers: (jsonText: string) =>
    requestJson<{ imported: string[]; errors: Record<string, string> }>("/api/mcp/import", {
      method: "POST",
      body: JSON.stringify({ json_text: jsonText }),
    }),
  setMcpServerEnabled: (name: string, enabled: boolean) =>
    requestJson<McpServerStatus>(`/api/mcp/servers/${encodeURIComponent(name)}/enabled`, {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),
  trustMcpServer: (name: string) =>
    requestJson<McpServerStatus>(`/api/mcp/servers/${encodeURIComponent(name)}/trust`, { method: "POST" }),
  connectMcpServer: (name: string) =>
    requestJson<McpServerStatus>(`/api/mcp/servers/${encodeURIComponent(name)}/connect`, { method: "POST" }),
  disconnectMcpServer: (name: string) =>
    requestJson<McpServerStatus>(`/api/mcp/servers/${encodeURIComponent(name)}/disconnect`, { method: "POST" }),
  setMcpToolAlwaysAllow: (name: string, tool: string, allow: boolean) =>
    requestJson<McpServerStatus>(
      `/api/mcp/servers/${encodeURIComponent(name)}/tools/${encodeURIComponent(tool)}/always-allow`,
      { method: "POST", body: JSON.stringify({ allow }) }
    ),
  callMcpTool: (name: string, tool: string, args: Record<string, unknown>) =>
    requestJson<McpToolCallResult>(
      `/api/mcp/servers/${encodeURIComponent(name)}/tools/${encodeURIComponent(tool)}/call`,
      { method: "POST", body: JSON.stringify({ arguments: args }) }
    ),
  listMcpActions: (conversationId?: string) =>
    requestJson<{ actions: WorkspaceAction[] }>(
      conversationId ? `/api/mcp/actions?conversation_id=${encodeURIComponent(conversationId)}` : "/api/mcp/actions"
    ),
  approveMcpAction: (actionId: string) =>
    requestJson<WorkspaceAction>(`/api/mcp/actions/${encodeURIComponent(actionId)}/approve`, { method: "POST" }),
  rejectMcpAction: (actionId: string) =>
    requestJson<WorkspaceAction>(`/api/mcp/actions/${encodeURIComponent(actionId)}/reject`, { method: "POST" }),
  cancelMcpAction: (actionId: string) =>
    requestJson<WorkspaceAction>(`/api/mcp/actions/${encodeURIComponent(actionId)}/cancel`, { method: "POST" }),

  listSkills: (workspaceRoot?: string | null) =>
    requestJson<{ skills: SkillSummary[]; errors: Array<{ path: string; error: string }> }>(
      workspaceRoot ? `/api/skills?workspace_root=${encodeURIComponent(workspaceRoot)}` : "/api/skills"
    ),
  getSkill: (name: string, workspaceRoot?: string | null) =>
    requestJson<SkillDetail>(
      `/api/skills/${encodeURIComponent(name)}` +
        (workspaceRoot ? `?workspace_root=${encodeURIComponent(workspaceRoot)}` : "")
    ),
  saveSkill: (name: string, payload: SkillSavePayload) =>
    requestJson<SkillDetail>(`/api/skills/${encodeURIComponent(name)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteSkill: (name: string) =>
    requestJson<{ ok: boolean }>(`/api/skills/${encodeURIComponent(name)}`, { method: "DELETE" }),
  setSkillEnabled: (name: string, enabled: boolean) =>
    requestJson<{ name: string; enabled: boolean }>(`/api/skills/${encodeURIComponent(name)}/enabled`, {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),

  computerStatus: () => requestJson<ComputerStatusResponse>("/api/computer/status"),
  computerDir: (path?: string) =>
    requestJson<ComputerDirResponse>(
      path ? `/api/computer/dir?path=${encodeURIComponent(path)}` : "/api/computer/dir"
    ),
  captureScreen: () =>
    requestJson<ComputerScreenshotResponse>("/api/computer/screenshot", { method: "POST" }),
  runComputerTerminal: (body: { command: string; cwd?: string | null; timeout_s?: number }) =>
    requestJson<WorkspaceAction>("/api/computer/terminal", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  launchComputerTarget: (body: { app?: string | null; path?: string | null; url?: string | null }) =>
    requestJson<WorkspaceAction>("/api/computer/launch", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  computerMouse: (body: {
    action: string;
    x: number;
    y: number;
    button?: string;
    scroll_delta?: number;
  }) =>
    requestJson<WorkspaceAction>("/api/computer/mouse", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  computerKeyboard: (body: { text?: string | null; keys?: string | null }) =>
    requestJson<WorkspaceAction>("/api/computer/keyboard", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  listComputerActions: (conversationId?: string) =>
    requestJson<{ actions: WorkspaceAction[] }>(
      conversationId
        ? `/api/computer/actions?conversation_id=${encodeURIComponent(conversationId)}`
        : "/api/computer/actions"
    ),
  approveComputerAction: (actionId: string) =>
    requestJson<WorkspaceAction>(
      `/api/computer/actions/${encodeURIComponent(actionId)}/approve`,
      { method: "POST" }
    ),
  cancelComputerAction: (actionId: string) =>
    requestJson<WorkspaceAction>(
      `/api/computer/actions/${encodeURIComponent(actionId)}/cancel`,
      { method: "POST" }
    ),
  rejectComputerAction: (actionId: string) =>
    requestJson<WorkspaceAction>(
      `/api/computer/actions/${encodeURIComponent(actionId)}/reject`,
      { method: "POST" }
    ),
};
