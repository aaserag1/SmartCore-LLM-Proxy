# SmartCore Studio — Workspace Agent

> اقرأ [الدليل العربي](READMEar.md).

A local, OpenAI-compatible LLM gateway with a bilingual control plane. The gateway routes requests through [LiteLLM](https://docs.litellm.ai/), balances traffic across multi-key pools, retries transient failures, and falls back between providers (by default Gemini → DeepSeek) without changing your application's API integration. On top of the gateway, **SmartCore Studio** adds a dashboard, a key vault, multi-model chat, and a **Workspace Agent** that can explore a local folder and propose file edits and commands — every write or OS action waits for explicit human approval before it runs.

Everything runs on your own machine and binds to loopback (`127.0.0.1`) by default. Provider keys stay in your local `.env`; nothing is sent anywhere except to the providers you configure.

## Features

**Gateway**
- One OpenAI-compatible endpoint (`http://127.0.0.1:4000/v1`) for SDKs, scripts, and tools such as Cline, Roo Code, Continue.dev, and Open WebUI.
- Model groups with automatic fallback: `smart-core` (Gemini 2.5 Flash → DeepSeek Chat) for fast everyday work, `smart-reasoning` (Gemini 2.5 Pro → DeepSeek Reasoner) for deeper analysis.
- Retries, request timeouts, cooldowns, and context-window fallbacks, configured in `config.yaml`.
- Multi-key load balancing: set `GEMINI_API_KEYS=key1,key2` (or `GEMINI_API_KEY_1`, `GEMINI_API_KEY_2`) and deployments are expanded into a balanced pool — secrets stay as `os.environ/...` references, never raw values in YAML.
- Built-in routing presets: `default`, `free-tier` (adds Groq + OpenRouter free models to the fallback chain), and `coding` (adds a fast Groq model for coding agents).
- Master-key authentication (`LITELLM_MASTER_KEY`), localhost-only defaults, one-command `.env` initialization (`--init`), partial-provider startup (`--allow-partial-providers`), diagnostics (`--doctor`), and local usage stats with no prompts or keys stored (`--stats`).

**Studio (web UI + desktop app)**
- Bilingual interface: Arabic RTL / English LTR (React + TypeScript, built with Vite).
- Command-center dashboard with reliability charts and model-group analytics.
- Key Vault for managing provider keys locally, with live provider/key switching in chat.
- Multi-model chat with `/web` and `/image` commands.
- Integrations view, local diagnostics, and settings.
- Electron desktop shell with system tray; a Windows installer/portable build script is included (`desktop/build-win.ps1`).

**Workspace Agent & companions**
- Sandboxed local workspace explorer: browse and search a chosen folder, with sensitive paths (`.env`, `.ssh`, `.git`, …) excluded.
- Chat-driven file edits and shell commands go through an approval queue — nothing is written or executed until you approve it.
- Playwright-based browser agent and a computer-use agent, both behind the same approval model.
- Chrome/Edge Manifest V3 extension (`extension/`): side-panel companion for any webpage plus a pairing-token-protected Web Chat Bridge to the local Studio.
- Image Studio and Video Studio (bring your own provider key).

SmartCore improves resilience, but it cannot guarantee uptime: availability still depends on your network, provider accounts, quotas, and the models you configure.

## Architecture

```mermaid
flowchart TD
    subgraph Clients["Clients"]
        SDK["OpenAI-compatible apps\n(SDKs / Cline / Continue / Open WebUI)"]
        UI["Studio Web UI\n(app/ — React + TypeScript)"]
        Desk["Desktop App\n(desktop/ — Electron)"]
        Ext["Browser Extension\n(extension/ — MV3 side panel)"]
    end

    subgraph Local["Your machine (loopback only)"]
        Studio["Studio Backend\n(scripts/studio_api.py — FastAPI)"]
        Agent["Workspace / Browser / Computer Agents\n(scripts/workspace_agent.py et al.)"]
        Approval["Human Approval Queue\n(file edits & OS actions)"]
        Gateway["LLM Gateway\n(LiteLLM, config.yaml)"]
        State[("Local state\n.env + .smartcore/")]
    end

    subgraph Providers["Providers (your keys)"]
        Gemini["Gemini 2.5 Flash / Pro"]
        DeepSeek["DeepSeek Chat / Reasoner"]
        Other["Groq / OpenRouter\n(presets, optional)"]
    end

    SDK -->|"Bearer LITELLM_MASTER_KEY"| Gateway
    Desk --> UI
    UI --> Studio
    Ext -->|"pairing token"| Studio
    Studio --> Agent
    Agent --> Approval
    Studio --> Gateway
    Studio --- State
    Gateway -->|"primary"| Gemini
    Gateway -->|"fallback"| DeepSeek
    Gateway -->|"preset routes"| Other
```

How a request flows:

1. An OpenAI-compatible client sends a request to the local gateway (`/v1`) with the master key.
2. LiteLLM routes it to a configured deployment, balancing across the key pool and applying the retry/fallback rules from `config.yaml`.
3. Studio chat uses the same configured provider keys and records local conversation metadata; usage statistics are stored locally without persisting prompts.
4. Optional agents (workspace, browser, computer-use, media) run through separate backend modules and routes. File edits and OS actions are presented for your approval before execution.

Security boundaries: Studio is a local control plane with access to secrets, files, and OS actions, so it binds to loopback only, rejects remote peers and non-local Host/Origin values, and protects sensitive `/api/*` routes with a per-process session token. The gateway authenticates with `LITELLM_MASTER_KEY` and is also loopback-only. Do not expose either directly to a LAN or the internet.

## Quick start

### 1. Clone and install

```bash
git clone https://github.com/aaserag1/SmartCore-Studio-Workspace-Agent.git
cd SmartCore-Studio-Workspace-Agent
python -m venv .venv
```

Activate the environment:

```powershell
# Windows PowerShell
.\.venv\Scripts\Activate.ps1
```

```bash
# macOS / Linux
source .venv/bin/activate
```

Install the pinned dependency (Python 3.10+):

```bash
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

### 2. Initialize `.env` and secrets

```bash
python scripts/start_proxy.py --init
```

This creates `.env` from `.env.example` and generates a secure `LITELLM_MASTER_KEY`. Then open `.env` and add your provider credentials (see [Configuration](#configuration)). Never commit `.env` or real credentials.

### 3. Validate, diagnose, and run the gateway

```bash
python scripts/start_proxy.py --check-only
python scripts/start_proxy.py --doctor
python scripts/start_proxy.py
```

If you only have one provider key so far, start in partial-provider mode:

```bash
python scripts/start_proxy.py --allow-partial-providers
```

Platform shortcuts: `.\Run_LiteLLM.bat` or `.\run.ps1` on Windows, `./run.sh` on macOS/Linux. The default endpoint is `http://127.0.0.1:4000/v1`.

### 4. Run SmartCore Studio

```bash
# Build the React UI
cd app
npm install
npm run build

# Run in your browser via the Studio backend
cd ..
python scripts/studio_api.py --open
```

Or launch the Electron desktop app (with system tray):

```bash
cd desktop
npm install
npm start
```

Build a standalone Windows installer (`.exe`) and portable binary:

```powershell
.\desktop\build-win.ps1
```

### 5. Connect a client

| Setting | Value |
| --- | --- |
| Base URL | `http://127.0.0.1:4000/v1` |
| API key | The value of `LITELLM_MASTER_KEY` |
| Model | `smart-core` (fast) or `smart-reasoning` (deep reasoning) |

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:4000/v1",
    api_key="YOUR_LITELLM_MASTER_KEY",
)
resp = client.chat.completions.create(
    model="smart-core",
    messages=[{"role": "user", "content": "Hello!"}],
)
print(resp.choices[0].message.content)
```

### Presets, stats, and diagnostics

```bash
python scripts/presets.py --list
python scripts/start_proxy.py --preset free-tier --check-only
python scripts/start_proxy.py --init --preset coding

python scripts/start_proxy.py --stats
python scripts/stats.py --hours 24 --json
python scripts/doctor.py --offline --allow-partial-providers
```

### Docker Compose (gateway only)

```bash
docker compose up -d
docker compose ps
docker compose logs -f smartcore
docker compose down
```

The container port is published only on `127.0.0.1` by default.

## Configuration

All secrets live in `.env` (created from `.env.example`); `config.yaml` only holds `os.environ/...` references.

| Variable | Required | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | Yes (default config) | Google AI Studio key for the primary models |
| `DEEPSEEK_API_KEY` | Yes (default config) | DeepSeek key for the fallback models |
| `GEMINI_API_KEYS` / `DEEPSEEK_API_KEYS` | No | Comma-separated multi-key pools for load balancing |
| `GROQ_API_KEY` | No | Groq models in the `free-tier` / `coding` presets |
| `OPENROUTER_API_KEY` | No | OpenRouter free models in the `free-tier` preset |
| `OPENAI_API_KEY` | No | Optional provider / Image & Video Studio |
| `FAL_KEY` | No | Optional media provider for Image & Video Studio |
| `LITELLM_MASTER_KEY` | Yes | Gateway authentication key (auto-generated by `--init`, starts with `sk-`) |
| `HOST` / `PORT` | No | Local listener for `scripts/start_proxy.py` (default `127.0.0.1` / `4000`) |

To customize routing, edit `config.yaml`: deployments sharing the same `model_name` form a load-balanced pool, and `router_settings.fallbacks` / `context_window_fallbacks` define the fallback chains. Validate after every change:

```bash
python scripts/check_config.py config.yaml --check-versions
python scripts/check_config.py config.yaml --env-file .env --check-env
```

Local runtime state (settings, conversations, metrics, media metadata, bridge/workspace state) lives in `.smartcore/` and should not be committed.

## Project structure

```text
.
├── app/                  # Studio web UI (React + TypeScript + Vite, Arabic RTL / English LTR)
│   └── src/
│       ├── components/   # Dashboard, Chat, Key Vault, Browser, Computer Use, Media, …
│       ├── api.ts        # HTTP API client for the Studio backend
│       └── i18n.ts       # Arabic/English strings
├── desktop/              # Electron shell (tray, Windows packaging via build-win.ps1)
├── extension/            # Chrome/Edge MV3 side-panel companion + Web Chat Bridge
├── scripts/              # Python backend and tooling
│   ├── start_proxy.py    # Gateway launcher (--init / --doctor / --stats / --preset)
│   ├── studio_api.py     # Studio backend (FastAPI app composition)
│   ├── studio_*_routes.py# Focused route modules (chat, workspace, browser, media, …)
│   ├── workspace_agent.py# Sandboxed workspace explorer + approval queue
│   ├── browser_agent.py  # Playwright browser agent
│   ├── computer_agent.py # Computer-use agent
│   ├── web_bridge.py     # Extension bridge manager
│   ├── media_studio.py   # Image/Video Studio (BYOK)
│   ├── presets.py        # Routing presets (default / free-tier / coding)
│   ├── check_config.py   # Config validation
│   ├── doctor.py         # Diagnostics
│   └── stats.py          # Local usage statistics
├── tests/                # Backend test suite (unittest)
├── docs/architecture.md  # Maintained architecture notes
├── config.yaml           # Gateway model deployments + fallback routing
├── docker-compose.yml    # Gateway container (loopback-published)
├── .env.example          # Environment template (no real secrets)
├── run.sh / run.ps1 / Run_LiteLLM.bat
└── requirements.txt      # Pinned LiteLLM proxy dependency
```

## Development

```bash
python -m pip install -r requirements-dev.txt
python -m unittest discover -s tests -v
python scripts/check_config.py config.yaml --check-versions
cd app && npm run build
```

## Security notes

- Keep the default `127.0.0.1` host unless you intentionally add TLS, firewall rules, and proper access controls.
- Do not reuse a provider API key as `LITELLM_MASTER_KEY`, and rotate any key that has been printed, committed, or shared accidentally.
- Treat browser-bridge pairing tokens as secrets, and keep human approval enabled for workspace writes and computer/terminal actions.
- Read [SECURITY.md](SECURITY.md) before reporting a vulnerability.

## License

Released under the [MIT License](LICENSE).

Created by Ahmed Adel (Abo Adel) and open to community contributions.
