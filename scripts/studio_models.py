"""Pydantic request schemas for the SmartCore Studio API."""

from __future__ import annotations

from typing import Any

try:
    from pydantic import BaseModel, Field
except ImportError:  # pragma: no cover - lightweight tools may run without API dependencies
    class BaseModel:  # type: ignore[no-redef]
        pass

    def Field(*_args: Any, **_kwargs: Any) -> Any:  # type: ignore[no-redef]
        return None


class GatewayStartBody(BaseModel):
    host: str | None = None
    port: int | None = None
    allow_partial_providers: bool | None = None


class KeyUpdateBody(BaseModel):
    env_var: str
    keys: list[str] | None = None
    raw_keys: str | None = None


class KeyActionBody(BaseModel):
    env_var: str
    index: int = Field(ge=1)


class KeyProbeBody(BaseModel):
    provider: str
    env_var: str
    index: int = Field(default=1, ge=1)


class PresetApplyBody(BaseModel):
    preset: str
    restart_if_running: bool = True


class SettingsBody(BaseModel):
    language: str | None = None
    auto_start_gateway: bool | None = None
    allow_partial_providers: bool | None = None
    host: str | None = None
    port: int | None = None


class ChatCreateBody(BaseModel):
    title: str = "New Chat"
    model: str = "smart-core"


class ChatMessageBody(BaseModel):
    content: str
    resume_action_id: str | None = None
    model: str = "smart-core"
    preferred_provider: str | None = None
    preferred_key_index: int | None = None
    temperature: float = 0.7
    stream: bool = True
    use_browser: bool = False
    use_computer: bool = False
    workspace_root: str | None = None
    allow_workspace_mutations: bool = True
    mcp_servers: list[str] | None = Field(default=None, max_length=12)


class BrowserNavigateBody(BaseModel):
    url: str
    headless: bool | None = None


class BrowserClickBody(BaseModel):
    selector: str


class BrowserFillBody(BaseModel):
    selector: str
    value: str
    submit: bool = False


class BrowserTaskBody(BaseModel):
    task: str
    start_url: str | None = None
    model: str = "smart-core"
    headless: bool = True
    max_steps: int = Field(default=5, ge=1, le=10)


class ImageGenerateBody(BaseModel):
    prompt: str
    provider: str = "auto"
    model: str = ""
    aspect_ratio: str = "1:1"


class VideoGenerateBody(BaseModel):
    prompt: str
    provider: str = "auto"
    model: str = ""
    aspect_ratio: str = "16:9"
    duration_seconds: int = Field(default=8, ge=2, le=16)


class BridgeSettingsBody(BaseModel):
    webhook_url: str | None = None
    webhook_secret: str | None = None
    rate_limit_ms: int | None = None
    send_history: bool | None = None


class BridgeAdapterBody(BaseModel):
    id: str
    name: str = ""
    url: str = "https://example.com"
    host_patterns: list[str] = Field(default_factory=list)
    input_selectors: list[str] = Field(default_factory=list)
    send_selectors: list[str] = Field(default_factory=list)
    response_selectors: list[str] = Field(default_factory=list)
    stop_selectors: list[str] = Field(default_factory=list)
    attachment_input_selectors: list[str] | None = None
    attachment_button_selectors: list[str] | None = None
    attachment_ready_selectors: list[str] | None = None
    single_container: bool | None = None
    submit_on_enter: bool = True


class BridgePlaywrightOpenBody(BaseModel):
    adapter_id: str = "deepseek"
    url: str | None = None


class BridgeTestBody(BaseModel):
    target_model: str = "bridge/auto"
    prompt: str


class BridgeTabToggleBody(BaseModel):
    enabled: bool = True


class BridgeCompanionBody(BaseModel):
    mode: str = "ask"
    prompt: str = ""
    page_title: str = ""
    page_url: str = ""
    selection: str = ""
    page_text: str = ""
    model: str = "smart-core"
    preferred_provider: str | None = None
    conversation_id: str | None = None
    save_to_chat: bool = True
    stream: bool = True


class WorkspaceOpenBody(BaseModel):
    path: str


class SkillSaveBody(BaseModel):
    description: str
    body: str
    mode: str | None = None
    allow_mutations: bool | None = None
    argument_hint: str = ""
    title_ar: str = ""
    description_ar: str = ""


class SkillEnabledBody(BaseModel):
    enabled: bool


class ComputerTerminalBody(BaseModel):
    command: str
    cwd: str | None = None
    timeout_s: int = 25


class ComputerLaunchBody(BaseModel):
    app: str | None = None
    path: str | None = None
    url: str | None = None


class ComputerMouseBody(BaseModel):
    action: str = "click"
    x: int = 0
    y: int = 0
    button: str = "left"
    scroll_delta: int = 0


class ComputerKeyboardBody(BaseModel):
    text: str | None = None
    keys: str | None = None


class McpServerSaveBody(BaseModel):
    config: dict[str, Any]
    previous_name: str | None = None


class McpImportBody(BaseModel):
    json_text: str = Field(max_length=200_000)


class McpEnabledBody(BaseModel):
    enabled: bool


class McpAlwaysAllowBody(BaseModel):
    allow: bool


class McpToolCallBody(BaseModel):
    arguments: dict[str, Any] = Field(default_factory=dict)
