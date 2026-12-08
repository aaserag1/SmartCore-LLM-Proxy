export type Language = "ar" | "en";

export type TabId =
  | "dashboard"
  | "chat"
  | "browser"
  | "images"
  | "videos"
  | "keys"
  | "integrations"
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
