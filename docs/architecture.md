# SmartCore LLM Proxy — Architecture

## Overview

SmartCore is a local OpenAI-compatible LLM gateway with a bilingual desktop/web control plane. The gateway routes requests through LiteLLM; SmartCore Studio manages local configuration and adds chat, provider-key management, diagnostics, browser integration, media tools, and optional computer/workspace agents.

## Main components

- **Gateway configuration** (`config.yaml`, `scripts/start_proxy.py`, `scripts/check_config.py`, `scripts/presets.py`): defines model deployments, provider environment-variable references, retries, and fallback routes. Presets generate/select routing configurations without placing provider secrets in YAML.
- **Studio backend** (`scripts/studio_api.py`): FastAPI app composition and Studio routes for settings, keys, diagnostics, stats, chats, browser/extension bridge, media, workspace, and computer-use features. Request schemas are in `scripts/studio_models.py`; gateway process management and local settings persistence are in `scripts/studio_runtime.py`; gateway, provider-key, settings, diagnostics, presets, and stats endpoints are in `scripts/studio_admin_routes.py`; chat/tool routing, workspace, computer, browser, media, extension bridge, WebSocket, and Studio `/v1` routes are registered from focused route modules (`scripts/studio_chat_routes.py`, `scripts/studio_workspace_routes.py`, `scripts/studio_computer_routes.py`, `scripts/studio_browser_routes.py`, `scripts/studio_media_routes.py`, and `scripts/studio_bridge_routes.py`); the built-in OpenAI-compatible gateway app and response formatting are in `scripts/studio_gateway_api.py`; domain services live in their own modules under `scripts/`.
- **Web UI** (`app/src/`): React + TypeScript interface built with Vite into `app/dist/`; `app/src/api.ts` is its HTTP API client. The UI supports Arabic RTL and English LTR.
- **Desktop shell** (`desktop/`): Electron launches the Studio backend on loopback and opens the built UI. The packaged Windows app uses a bundled backend and stores writable user data in the application workspace.
- **Browser extension** (`extension/`): Chrome/Edge Manifest V3 side panel and page bridge. Pairing tokens protect the extension-to-Studio bridge; bridge model calls can use configured local models or paired web tabs.

## Request flow

1. An OpenAI-compatible client sends a request to the local gateway (`/v1`).
2. LiteLLM routes it to a configured deployment, balancing deployments in a pool and applying configured retry/fallback behavior.
3. Studio chat uses the configured provider keys and records local conversation metadata; usage statistics are stored locally without persisting prompts in the metrics database.
4. Optional Studio agents provide browser, workspace, media, or computer-use capabilities through separate modules and API routes. File edits and OS actions are presented for user approval before execution.

## Configuration and local data

- Keep provider credentials and the gateway master key in the local `.env`; `config.yaml` should reference secrets via `os.environ/...`, never contain actual keys.
- `.smartcore/` holds local runtime state such as settings, conversations, metrics, media metadata, and bridge/workspace state; it should not be committed.
- For the packaged desktop app, writable configuration and state are kept in its user-data workspace rather than inside packaged resources.
- `MINDGATE_CONTEXT.md` is generated local agent context and is intentionally excluded from version control. Shared, maintained architecture belongs in this document.

## Security boundaries

- Studio is a local control plane with access to secrets, files, and OS actions. It must bind to loopback only; current Studio startup rejects non-loopback binding and its middleware rejects remote peers and non-local Host/Origin values. Sensitive `/api/*` routes, including media and extension downloads, require a per-process Studio session token bootstrapped by the local UI (sent as a request header and a host/port-scoped HttpOnly SameSite=Strict cookie). Health polling remains public for extension liveness; the bridge companion has separate pairing-token/local-Origin checks. Do not expose Studio directly to a LAN or the internet.
- The Studio-managed OpenAI-compatible gateway authenticates requests with `LITELLM_MASTER_KEY` and is restricted to loopback binding. Do not expose it directly to a LAN or the internet; a separate intentional deployment needs independent network controls and TLS.
- Treat browser bridge pairing tokens as secrets. Preserve explicit human approval for workspace writes and computer/terminal actions; never bypass login or CAPTCHA checks.

## Development and verification

- Backend tests: `python -m unittest discover -s tests`
- Frontend production build: from `app/`, run `npm run build`
- Windows desktop packaging: see `desktop/build-win.ps1`

Update this document when component boundaries, data locations, or security assumptions change. Keep generated context, personal machine paths, credentials, and unrelated project notes out of this file.
