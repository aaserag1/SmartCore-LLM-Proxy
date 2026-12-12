# SmartCore Studio & LLM Proxy

[![CI](https://github.com/aaserag1/SmartCore-Studio-Workspace-Agent/actions/workflows/ci.yml/badge.svg)](https://github.com/aaserag1/SmartCore-Studio-Workspace-Agent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776AB.svg)](https://www.python.org/)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

SmartCore Studio is a bilingual desktop AI workspace for chat, local projects, and browser automation. Its OpenAI-compatible gateway routes requests through LiteLLM, balances traffic across multiple API keys, retries transient failures, and supports provider fallbacks.

> اقرأ [الدليل العربي](READMEar.md).

## Download SmartCore Studio for Windows

**[Download the Windows x64 installer](https://github.com/aaserag1/SmartCore-Studio-Workspace-Agent/releases/latest/download/SmartCore-Studio-Setup-x64.exe)** · [Release notes and SHA-256 checksum](https://github.com/aaserag1/SmartCore-Studio-Workspace-Agent/releases/latest)

Run the installer and open **SmartCore Studio** from Start. The installer includes the desktop UI, local backend, and browser extension files. To upgrade an existing installation, quit Studio from its system tray menu and run the installer in the existing installation location. Studio keeps conversations and settings in its user data folder.

Configure an API provider in **Key Vault**, or connect an existing browser chat through **Web Bridge & Extension**.

## Architecture & Routing Flow

```mermaid
flowchart LR
    Client["Client App\n(Hermes AI / Open WebUI / Cline / SDK)"]
    Gateway["SmartCore Gateway\nhttp://127.0.0.1:4000/v1"]

    subgraph FastRoute ["Model: smart-core"]
        GFlash["Primary: Gemini 2.5 Flash\n(Single or Multi-Key Pool)"]
        DSChat["Fallback: DeepSeek Chat"]
        GFlash -->|"Retry / Timeout / 429 / Context"| DSChat
    end

    subgraph ReasonRoute ["Model: smart-reasoning"]
        GPro["Primary: Gemini 2.5 Pro\n(Single or Multi-Key Pool)"]
        DSReason["Fallback: DeepSeek Reasoner"]
        GPro -->|"Retry / Timeout / 429 / Context"| DSReason
    end

    Client -->|"Bearer LITELLM_MASTER_KEY"| Gateway
    Gateway --> FastRoute
    Gateway --> ReasonRoute
```

## Why SmartCore?

- One OpenAI-compatible endpoint for Hermes AI, Open WebUI, Cline, Roo Code, Continue.dev, scripts, and backend services.
- Automatic retries, request timeouts, context-window fallbacks, and provider fallback (`smart-core` for fast chat, `smart-reasoning` for deep reasoning).
- Multi-key load balancing out of the box (`GEMINI_API_KEYS=key1,key2`, `DEEPSEEK_API_KEYS=key1,key2`) without writing raw secrets into YAML.
- Built-in routing presets (`default`, `free-tier`, `coding`), one-command `.env` initialization (`--init`), partial-provider startup (`--allow-partial-providers`), gateway diagnostics (`--doctor`), and zero-DB local usage stats (`--stats`).
- Localhost-only defaults (`127.0.0.1:4000`) and master-key authentication.
- Windows, macOS, Linux, and Docker Compose launch options with CI-checked LiteLLM version parity.

SmartCore improves resilience, but it cannot guarantee uptime: availability still depends on your network, provider accounts, quotas, and the models you configure.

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

Install the pinned dependency:

```bash
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

### 2. Initialize `.env` and secrets

Initialize `.env` automatically (creates `.env` from `.env.example` and generates a secure `LITELLM_MASTER_KEY`):

```bash
python scripts/start_proxy.py --init
```

Then open `.env` and add your provider credentials:

- `GEMINI_API_KEY`: your Google AI Studio API key (or `GEMINI_API_KEYS=k1,k2` for multi-key load balancing).
- `DEEPSEEK_API_KEY`: your DeepSeek API key (or `DEEPSEEK_API_KEYS=k1,k2`).
- `LITELLM_MASTER_KEY`: auto-generated private gateway key beginning with `sk-`.

The tracked [`config.yaml`](config.yaml) contains only `os.environ/...` references. Never commit `.env` or real credentials.

### 3. Validate, diagnose, and run

```bash
python scripts/start_proxy.py --check-only
python scripts/start_proxy.py --doctor
python scripts/start_proxy.py
```

If you only have one provider key configured so far, start in partial-provider mode:

```bash
python scripts/start_proxy.py --allow-partial-providers
```

Platform shortcuts are also available:

```powershell
# Windows
.\Run_LiteLLM.bat
# or
.\run.ps1
```

```bash
# macOS / Linux
./run.sh
```

The default endpoint is `http://127.0.0.1:4000/v1`.

### SmartCore Studio features

- Work in an Arabic RTL or English LTR interface with chat history, local project browsing, Key Vault, and diagnostics.
- Attach a project folder to chat for file inspection, approved edits, and terminal commands. Approving a terminal command also sends its exit status, `stdout`, and `stderr` back to the conversation automatically.
- Use **Skills** to run reusable workflows from chat. Add a `SKILL.md` under `.smartcore/skills/<name>/` in an attached project to share a project skill.
- Add and inspect **MCP** servers in **Integrations & Doctor**. Studio supports local stdio servers and HTTP/SSE transports, and asks for approval when a tool requires it.
- Use screenshots as image attachments with compatible vision models and supported Web Bridge adapters. Studio also includes a Playwright browser agent and image and video tools.

### Connect a browser chat

1. In Studio, open **Web Bridge & Extension** and open the bundled extension folder.
2. In Chrome or Edge, open the browser's Extensions page, enable **Developer mode**, and select **Load unpacked**. Choose the folder from Studio.
3. Open the SmartCore side panel. Copy the **Studio / Side Panel URL** and **Local Pairing Token** from Studio into the extension and select **Save & Connect**.
4. Open a signed-in chat such as Gemini, select **Web Bridge** in the side panel, and attach the tab. Select the attached tab as the model in Studio chat.

### Run or build Studio from source

From the repository root, build the UI and launch Studio. Use either launch command.

```powershell
npm --prefix app ci
npm --prefix app run build
python scripts/studio_api.py --open

npm --prefix desktop ci
npm --prefix desktop start
```

Run `.\desktop\build-win.ps1` from PowerShell to build the Windows installer and portable executable from source.

### 4. Routing presets & multi-key pooling

Inspect or switch built-in presets at any time:

```bash
python scripts/presets.py --list
python scripts/start_proxy.py --preset free-tier --check-only
python scripts/start_proxy.py --init --preset coding
```

| Preset | Models Included | Best For |
| --- | --- | --- |
| `default` | `smart-core`, `smart-reasoning` | Gemini primary + DeepSeek fallback |
| `free-tier` | `smart-core`, `smart-reasoning`, `groq-fast`, `openrouter-free` | Free/low-cost multi-provider fallback chain |
| `coding` | `smart-fast`, `smart-core`, `smart-reasoning` | Coding agents (`Hermes AI`, `Cline`, `Roo Code`, `Continue`) |

To balance load across multiple keys for any provider (for example `GEMINI_API_KEY`), define `GEMINI_API_KEYS=key1,key2` (or `GEMINI_API_KEY_1`, `GEMINI_API_KEY_2`) in `.env`. SmartCore expands them into load-balanced deployments in memory/temporary `.smartcore/runtime_config.yaml` using environment references only.

### 5. Local usage stats & diagnostics

Check local request counts, provider split, fallback rate, latency, and token totals (no prompts or API keys are stored):

```bash
python scripts/start_proxy.py --stats
python scripts/stats.py --hours 24 --json
python scripts/start_proxy.py --reset-stats
```

Run the standalone doctor check (add `--offline` to skip upstream API probes):

```bash
python scripts/doctor.py
python scripts/doctor.py --offline --allow-partial-providers
```

### 6. Connect a client (Hermes AI, Cline, Continue, Open WebUI, SDKs)

Use these values in any OpenAI-compatible client:

| Setting | Value |
| --- | --- |
| Base URL | `http://127.0.0.1:4000/v1` |
| API key | The value of `LITELLM_MASTER_KEY` |
| Model | `smart-core` (fast) or `smart-reasoning` (deep reasoning) |

#### Client snippets

- **OpenAI Python SDK:**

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

- **cURL test:**

```bash
curl http://127.0.0.1:4000/v1/chat/completions \
  -H "Authorization: Bearer YOUR_LITELLM_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"smart-core","messages":[{"role":"user","content":"Hello!"}]}'
```

- **Cline / Roo Code / Continue.dev / Open WebUI:** Select **OpenAI Compatible**, set Base URL to `http://127.0.0.1:4000/v1`, API Key to your `LITELLM_MASTER_KEY`, and Model ID to `smart-core` or `smart-reasoning`.

| Model Group | Primary Model | Fallback Model | Use Case |
| --- | --- | --- | --- |
| `smart-core` | `gemini/gemini-2.5-flash` | `deepseek/deepseek-chat` | Fast everyday chat & coding |
| `smart-reasoning` | `gemini/gemini-2.5-pro` | `deepseek/deepseek-reasoner` | Complex analysis & reasoning |

## Docker Compose

Docker Compose uses the same `.env` and `config.yaml`:

```bash
docker compose up -d
docker compose ps
docker compose logs -f smartcore
```

Stop it with:

```bash
docker compose down
```

The container port is published only on `127.0.0.1` by default, and the image tag is kept synchronized with `requirements.txt` and verified in CI.

## Customize routing & validation

Edit `config.yaml` to add a provider or deployment. Keep every credential as an `os.environ/VARIABLE_NAME` reference.

Deployments sharing the same `model_name` form a load-balanced pool. A different model group can be placed in `router_settings.fallbacks` or `router_settings.context_window_fallbacks`. Run this after every change:

```bash
python scripts/check_config.py config.yaml --check-versions
```

Use `--check-env` to also verify that all referenced variables are populated:

```bash
python scripts/check_config.py config.yaml --env-file .env --check-env
```

See the [LiteLLM provider documentation](https://docs.litellm.ai/docs/providers) for supported provider prefixes and parameters.

## Security notes

- Keep the default `127.0.0.1` host unless you intentionally add TLS, firewall rules, and proper access controls.
- Do not reuse a provider API key as `LITELLM_MASTER_KEY`.
- Rotate any key that has been printed, committed, or shared accidentally.
- Dependencies and the Docker image are pinned intentionally and verified to match in CI. Review release notes before upgrading them.
- Read [SECURITY.md](SECURITY.md) before reporting a vulnerability.

## Contributing

Issues and pull requests are welcome! Check the [open issues](https://github.com/aaserag1/SmartCore-LLM-Proxy/issues) for `good first issue` tasks, read [CONTRIBUTING.md](CONTRIBUTING.md), follow the [Code of Conduct](CODE_OF_CONDUCT.md), and run:

```bash
python -m pip install -r requirements-dev.txt
python -m unittest discover -s tests -v
python scripts/check_config.py config.yaml --check-versions
```

## License

Released under the [MIT License](LICENSE).

Created by Ahmed Adel (Abo Adel) and open to community contributions.
