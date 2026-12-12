export type Language = "ar" | "en";

export type TabId =
  | "home"
  | "dashboard"
  | "chat"
  | "computer"
  | "browser"
  | "bridge"
  | "images"
  | "videos"
  | "keys"
  | "integrations"
  | "skills"
  | "settings";

export interface GatewayStatus {
  status: "stopped" | "starting" | "running" | "error";
  pid: number | null;
  host: string;
  port: number;
  url: string;
  allow_partial_providers: boolean;
  uptime_seconds: number;
  last_error: string | null;
}

export interface StudioSettings {
  language: Language;
  auto_start_gateway: boolean;
  allow_partial_providers: boolean;
  host: string;
  port: number;
}

export interface HealthResponse {
  ok: boolean;
  version: string;
  gateway: GatewayStatus;
  active_preset: string;
  settings: StudioSettings;
  models: string[];
  bridge_models?: string[];
}

export interface KeySlot {
  index: number;
  masked: string;
}

export interface ProviderKeys {
  provider: string;
  env_var: string;
  pool_var: string;
  label: string;
  configured: boolean;
  key_count: number;
  keys: KeySlot[];
}

export interface KeyInventoryResponse {
  env_exists: boolean;
  master_key: {
    configured: boolean;
    valid: boolean;
    masked: string;
    value: string;
  };
  providers: ProviderKeys[];
  available_models: string[];
}

export interface PresetItem {
  name: string;
  summary: string;
  summary_ar: string;
  models: string[];
  env_vars: string[];
}

export interface StatsResponse {
  database: string;
  exists: boolean;
  total_requests: number;
  successful_requests: number;
  failed_requests: number;
  fallback_requests: number;
  avg_latency_ms: number;
  total_tokens: number;
  by_provider: Array<{
    provider: string;
    requests: number;
    successes: number;
    failures: number;
    avg_latency_ms: number;
    total_tokens: number;
  }>;
  by_model_group: Array<{
    model_group: string;
    requests: number;
    fallbacks: number;
    total_tokens: number;
  }>;
  /** Hourly buckets for the rolling 24-hour window, oldest first. */
  timeline?: Array<{
    hour: string;
    requests: number;
    failures: number;
    /** Requests that succeeded after a fallback. */
    fallbacks: number;
    avg_latency_ms: number;
  }>;
  recent_issues?: Array<{
    timestamp: string;
    model_group: string;
    provider: string;
    status: string;
    is_fallback: boolean;
    error_type: string;
    latency_ms: number;
  }>;
}

export interface DoctorCheck {
  name: string;
  status: "ok" | "warn" | "fail";
  detail: string;
}

export interface DoctorResponse {
  healthy: boolean;
  checks: DoctorCheck[];
}

export interface IntegrationClient {
  id: string;
  name: string;
  description: string;
  config?: Record<string, string>;
  snippet?: string;
}

export interface IntegrationsResponse {
  base_url: string;
  master_key_masked: string;
  clients: IntegrationClient[];
}

export interface ConversationSummary {
  id: string;
  title: string;
  model: string;
  created_at: string;
  updated_at: string;
  message_count: number;
}

export interface ChatMessage {
  id: string;
  conversation_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  model_requested: string;
  model_used: string;
  provider: string;
  key_label: string;
  is_fallback: number;
  latency_ms: number;
  total_tokens: number;
  meta?: {
    workspace_root?: string;
    tool_trace?: Array<{ step: number; tool: string; summary: string }>;
    pending_actions?: WorkspaceAction[];
    resumed_action_id?: string;
    skill?: string;
    mcp_servers?: string[];
  };
  created_at: string;
}

export interface ConversationDetail extends ConversationSummary {
  messages: ChatMessage[];
}

export interface CapabilityModule {
  id: string;
  name: string;
  status: "ready" | "planned_phase_2";
}

export interface BrowserState {
  active: boolean;
  engine: string;
  headless: boolean;
  url: string;
  title: string;
  text_excerpt: string;
  links: Array<{ text: string; href: string }>;
  inputs: Array<{
    tag: string;
    type: string;
    id: string;
    name: string;
    placeholder: string;
    text: string;
  }>;
  screenshot_file: string;
  screenshot_url: string;
  updated_at?: string;
}

export interface BrowserTaskResult {
  answer: string;
  state: BrowserState;
  steps: Array<{
    step: number;
    action: string;
    target: string;
    reason?: string;
    screenshot_url?: string;
  }>;
}

export interface MediaAsset {
  id: string;
  kind: "image" | "video";
  prompt: string;
  provider: string;
  model: string;
  status: "queued" | "running" | "completed" | "failed";
  file_name: string;
  file_url: string;
  mime_type: string;
  aspect_ratio: string;
  duration_seconds: number;
  key_label: string;
  operation_name: string;
  error: string;
  created_at: string;
  updated_at: string;
}

export interface BridgeAdapter {
  id: string;
  name: string;
  url: string;
  host_patterns: string[];
  input_selectors: string[];
  send_selectors: string[];
  response_selectors: string[];
  stop_selectors: string[];
  attachment_input_selectors?: string[];
  attachment_button_selectors?: string[];
  attachment_ready_selectors?: string[];
  submit_on_enter: boolean;
  builtin?: boolean;
}

export interface BridgeTarget {
  id: string;
  model_id: string;
  source: "extension" | "playwright";
  tab_id: string;
  conn_id: string;
  title: string;
  url: string;
  adapter_id: string;
  enabled: boolean;
  status: string;
  last_error: string;
  updated_at: string;
}

export interface BridgeEvent {
  id: string;
  type: string;
  summary: string;
  ok: boolean;
  timestamp: string;
}

export interface BridgeStatusResponse {
  pairing_token: string;
  ws_url: string;
  extension_dir: string;
  webhook_url: string;
  webhook_secret_configured: boolean;
  rate_limit_ms: number;
  send_history: boolean;
  connected_extensions: number;
  targets: BridgeTarget[];
  bridge_models: string[];
  playwright: {
    active: boolean;
    engine: string;
    url: string;
    title: string;
    profile_dir: string;
    adapter_id: string;
    bridge_status: string;
    last_error: string;
    screenshot_url?: string;
  };
  adapters: BridgeAdapter[];
  recent_events: BridgeEvent[];
}

export interface WorkspaceEntry {
  path: string;
  name: string;
  kind: "dir" | "file";
  size: number;
  depth: number;
}

export interface WorkspaceRecentFolder {
  path: string;
  name: string;
  exists: boolean;
}

export interface WorkspaceTreeResponse {
  root: string;
  name: string;
  entries: WorkspaceEntry[];
  truncated: boolean;
  recent_folders?: WorkspaceRecentFolder[];
}

export interface WorkspaceFileReadResponse {
  path: string;
  total_lines: number;
  start_line: number;
  end_line: number;
  content: string;
  truncated: boolean;
}

export interface WorkspaceAction {
  id: string;
  scope?: "workspace" | "computer" | "mcp";
  conversation_id: string;
  workspace_root: string;
  tool:
    | "write_file"
    | "edit_file"
    | "run_command"
    | "run_terminal"
    | "open_app"
    | "mouse_action"
    | "keyboard_action"
    | "mcp_call";
  args: Record<string, unknown>;
  reason: string;
  preview: string;
  risk_level?: "normal" | "high" | string;
  status: "pending" | "running" | "executed" | "rejected" | "failed" | "cancelled";
  output: string;
  error: string;
  screenshot_url?: string;
  cancel_requested?: boolean;
  created_at: string;
  updated_at: string;
}

export interface ComputerSystemInfo {
  os: string;
  os_release: string;
  machine: string;
  hostname: string;
  cpu_count: number;
  total_ram_mb: number | null;
  available_ram_mb: number | null;
  cwd: string;
  user_dirs: Record<string, string>;
  drives: Array<{ mount: string; total_gb: number; free_gb: number }>;
  tools: string[];
}

export interface ComputerProcess {
  name: string;
  pid: number;
  session: string;
  memory_mb: number;
}

export interface ComputerQuickApp {
  id: string;
  name: string;
  command: string;
  description: string;
}

export interface ComputerDirResponse {
  root: string;
  entries: Array<{ name: string; path: string; kind: "dir" | "file"; size: number }>;
  truncated: boolean;
}

export interface ComputerScreenshotResponse {
  file_name: string;
  file_url: string;
  width: number;
  height: number;
  origin_x: number;
  origin_y: number;
  created_at: string;
}

export interface ComputerStatusResponse {
  system: ComputerSystemInfo;
  processes: ComputerProcess[];
  quick_apps: ComputerQuickApp[];
  actions: WorkspaceAction[];
  last_screenshot_url: string;
}

export type ActionOutputEvent =
  | { type: "started" }
  | { type: "output"; chunks: Array<{ stream: "stdout" | "stderr"; text: string }> }
  | { type: "exit"; returncode: number | null; cancelled: boolean; timed_out: boolean; duration_s: number }
  | { type: "final"; action: WorkspaceAction }
  | { type: "heartbeat" }
  | { type: "error"; message: string };

export type SkillMode = "workspace" | "computer" | "browser" | "chat";

export interface SkillSummary {
  name: string;
  description: string;
  description_ar: string;
  title_ar: string;
  mode: SkillMode | null;
  allow_mutations: boolean | null;
  argument_hint: string;
  source: "builtin" | "user" | "project";
  editable: boolean;
  enabled: boolean;
  path: string;
}

export interface SkillDetail extends SkillSummary {
  body: string;
}

export interface SkillSavePayload {
  description: string;
  body: string;
  mode: SkillMode | null;
  allow_mutations: boolean | null;
  argument_hint: string;
  title_ar: string;
  description_ar: string;
}

export type McpTransport = "stdio" | "http" | "sse";
export type McpServerState =
  | "idle"
  | "connecting"
  | "connected"
  | "disconnected"
  | "error"
  | "disabled"
  | "untrusted"
  | "invalid";

export interface McpToolInfo {
  name: string;
  title: string;
  description: string;
  input_schema: Record<string, unknown>;
  read_only: boolean;
  destructive: boolean;
  always_allow: boolean;
}

export interface McpServerStatus {
  name: string;
  type: McpTransport | "invalid";
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  url: string;
  headers: Record<string, string>;
  timeout: number | null;
  description: string;
  disabled: boolean;
  trusted: boolean;
  always_allow: string[];
  status: McpServerState;
  error: string;
  server_info: { name?: string; version?: string; protocol_version?: string; instructions?: string };
  tools: McpToolInfo[];
}

export interface McpServersResponse {
  available: boolean;
  config_path: string;
  servers: McpServerStatus[];
}

export interface McpServerConfigPayload {
  type?: McpTransport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  timeout?: number;
  description?: string;
  disabled?: boolean;
  alwaysAllow?: string[];
}

export interface McpToolCallResult {
  server: string;
  tool: string;
  text: string;
  is_error: boolean;
  duration_s: number;
}
