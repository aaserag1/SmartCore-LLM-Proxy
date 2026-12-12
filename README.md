# SmartCore Studio — Workspace Agent

### Turn any web chat model into a local agent that works on your machine

> اقرأ [الدليل العربي](READMEar.md).

## Download for Windows

**[Download SmartCore Studio for Windows x64](https://github.com/aaserag1/SmartCore-Studio-Workspace-Agent/releases/latest/download/SmartCore-Studio-Setup-x64.exe)** · [Release notes and SHA-256 checksum](https://github.com/aaserag1/SmartCore-Studio-Workspace-Agent/releases/latest)

Run the installer and open **SmartCore Studio** from Start. To upgrade, quit Studio from the system tray and run the installer in the existing installation location. Studio keeps conversations and settings in its user data folder. The installer includes the desktop app, local backend, and browser extension files.

**The headline idea:** you already have powerful chat models open in your browser — Gemini, ChatGPT, Claude, DeepSeek. On their own they are trapped in the tab: the most you can do is upload a file, wait for an answer, and copy-paste it back yourself. **SmartCore Studio breaks that wall.** A browser extension connects the chat tab you are already signed in to, over a local WebSocket, to a harness running on your own device — and the plain chat model becomes a **workspace agent**: it sees your project folder, reads and searches your files, proposes edits, and runs actions on your machine, with every write or command waiting for your explicit approval first.

No API key needed for the bridged model — it uses the web session you already have open.

## Before / After

| | Chat model alone in the browser | Same model + SmartCore Studio |
| --- | --- | --- |
| Your files | Invisible — you upload one file at a time | Sees the workspace tree, lists, searches and reads files itself |
| Editing code | Gives you text to copy-paste | Proposes `edit_file` / `write_file` with a diff you approve |
| Running things | Impossible | Proposes shell commands; they run only after you approve |
| Your device | No access at all | Computer agent: system info, processes, screen capture, open apps, mouse/keyboard — approval-gated |
| Context | Whatever you paste | The agent loop feeds tool results back, step by step (up to 12 steps per turn) |

## How the bridge works

1. You open a supported chat site in Chrome/Edge and sign in as usual.
2. The **SmartCore Studio Companion & Web Bridge** extension (Manifest V3, `extension/`) attaches that tab and connects to the local Studio backend over WebSocket: `ws://127.0.0.1:4010/api/bridge/ws`, protected by a local **pairing token** you copy from Studio into the extension side panel.
3. The tab appears inside Studio as a model — `bridge/gemini`, `bridge/chatgpt`, `bridge/claude`, `bridge/deepseek`, … — selectable anywhere a model is used, including the Workspace Agent and Computer Agent.
4. When the agent needs the model, Studio sends the prompt through the WebSocket; the extension types it into the real chat tab, streams the reply back delta by delta, and the harness parses the model's tool directives (strict JSON) and executes them locally: read tools run immediately inside your chosen folder; edits and commands pause in the **human approval queue**.
5. Tool results are sent back to the model through the same bridge, so the web model keeps working with real, current state from your machine until the task is done.

**Built-in site adapters:** Gemini (`gemini.google.com`), ChatGPT (`chatgpt.com`), Claude (`claude.ai`), DeepSeek (`chat.deepseek.com`), Qwen Chat, HuggingChat, plus a generic adapter for other chat UIs — and adapters are editable, so new sites can be added with selectors. A persistent Playwright session is also available as an alternative transport. The extension additionally provides a side-panel AI companion for any webpage.

The bridge depends on the chat site's layout, your signed-in session, and the site's rate limits. Complete sign-in or CAPTCHA prompts in the browser. The connection between Studio and the extension stays on loopback. The selected chat site receives the prompts, file excerpts, tool outputs, and images you send through the bridge.

## Architecture

```mermaid
flowchart TD
    subgraph Browser["Your browser (signed in as you)"]
        Chat["Web chat model<br/>Gemini / ChatGPT / Claude / DeepSeek / Qwen"]
        Ext["SmartCore Extension<br/>extension/ — MV3 + content script"]
        Chat <-->|"types prompt, streams reply"| Ext
    end

    subgraph Local["Your machine (loopback only)"]
        Studio["Studio Backend<br/>scripts/studio_api.py — FastAPI :4010"]
        Bridge["Web Chat Bridge<br/>scripts/web_bridge.py"]
        Agent["Workspace / Computer Agents<br/>scripts/workspace_agent.py, computer_agent.py"]
        Approval["Human Approval Queue<br/>edits & commands pause here"]
        Files[("Your workspace folder<br/>+ OS actions")]
        Gateway["LLM Gateway (optional)<br/>LiteLLM, config.yaml :4000"]
        UI["Studio UI / Desktop App<br/>app/ React + desktop/ Electron"]
    end

    Ext <-->|"WebSocket /api/bridge/ws<br/>pairing token"| Bridge
    Bridge --- Studio
    Studio --> Agent
    Agent -->|"read/search tools"| Files
    Agent -->|"write/edit/run proposals"| Approval
    Approval -->|"only after you approve"| Files
    UI --> Studio
    Studio --> Gateway
    Gateway -->|"your API keys, if configured"| Providers["Gemini / DeepSeek / Groq / OpenRouter APIs"]
```

## Supporting features

**Studio (web UI + desktop app)**

- Bilingual interface: Arabic RTL / English LTR (React + TypeScript, built with Vite), Electron desktop shell with system tray and a Windows build script (`desktop/build-win.ps1`).
- Multi-model chat (API models and bridged web models side by side), Key Vault for local provider keys, dashboard with reliability charts, Image/Video Studio (bring your own key).
- Use **Skills** for reusable workflows. Add a project skill at `.smartcore/skills/<name>/SKILL.md` in an attached workspace.
- Connect **MCP** servers from **Integrations & Doctor** over local stdio or HTTP/SSE. Studio requests approval when an MCP tool requires it.

**Workspace & computer agents**

- Sandboxed explorer for a folder you choose; sensitive paths (`.env`, `.ssh`, `.git`, …) are excluded.
- Approval queue for every file write and shell/OS action — nothing executes silently.
- After you approve a terminal command, Studio sends its exit status, `stdout`, and `stderr` back to the same conversation automatically.
- Screen captures are passed as image inputs to compatible vision models and supported Web Bridge adapters.
- Playwright browser agent (`/web`) and computer-use agent (`/pc`) behind the same approval model.

**LLM gateway (optional, for API models)**
- Local OpenAI-compatible endpoint (`http://127.0.0.1:4000/v1`) over LiteLLM: model groups with fallback (Gemini → DeepSeek by default), multi-key load balancing, retries/cooldowns, presets (`default`, `free-tier`, `coding`), master-key auth, `--init` / `--doctor` / `--stats` tooling. See Configuration below.

Everything binds to loopback (`127.0.0.1`) by default. SmartCore improves resilience, but it cannot guarantee uptime: availability still depends on your network, provider accounts, quotas, and the models you configure.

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


### 4.5. Connect a browser chat

1. Open **Web Bridge & Extension** in Studio and open the bundled extension folder. From a source checkout, use `extension/`.
2. In Chrome or Edge, open the browser's Extensions page, enable **Developer mode**, select **Load unpacked**, and choose the extension folder.
3. Open the SmartCore side panel, copy the **Studio / Side Panel URL** and **Local Pairing Token** from Studio, then select **Save & Connect**.
4. Open a signed-in chat such as Gemini, attach its tab in the side panel, and select the attached tab as the model in Studio.

### 5. Connect an API client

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
