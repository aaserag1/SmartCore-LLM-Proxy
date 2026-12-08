import type {
  BridgeAdapter,
  BridgeStatusResponse,
  BrowserState,
  BrowserTaskResult,
  CapabilityModule,
  ConversationDetail,
  ConversationSummary,
  DoctorCheck,
  DoctorResponse,
  GatewayStatus,
  HealthResponse,
  IntegrationsResponse,
  KeyInventoryResponse,
  MediaAsset,
  PresetItem,
  StatsResponse,
  StudioSettings,
} from "./types";

declare global {
  interface Window {
    smartcoreDesktop?: {
      apiBase?: string;
      platform?: string;
    };
  }
}

export function getApiBase(): string {
  const fromDesktop = window.smartcoreDesktop?.apiBase;
  if (fromDesktop) return fromDesktop.replace(/\/$/, "");
  if (window.location.protocol === "file:") return "http://127.0.0.1:4010";
  return "";
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${getApiBase()}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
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

  async streamMessage(
    chatId: string,
    payload: {
      content: string;
      model: string;
      preferred_provider?: string | null;
      preferred_key_index?: number | null;
      temperature?: number;
      use_browser?: boolean;
    },
    onEvent: (ev: Record<string, unknown>) => void
  ): Promise<void> {
    const res = await fetch(`${getApiBase()}/api/chats/${chatId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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
};
