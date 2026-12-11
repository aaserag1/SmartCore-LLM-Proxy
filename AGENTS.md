# SmartCore-LLM-Proxy — Agent Guide & Recent Updates

## Project Overview
SmartCore-LLM-Proxy is a local-first, self-hosted LLM gateway and AI Studio workspace built with:
- **Backend (`scripts/`)**: Python 3.12, FastAPI, LiteLLM proxy routing with automatic retries, cooldowns, and fallback pools.
- **Frontend (`app/`)**: React, TypeScript, Vite, Tailwind CSS (full RTL/Arabic & LTR/English support).
- **Desktop (`desktop/`)**: Electron wrapper bundling the Studio UI and backend.
- **Browser Extension (`extension/`)**: Chrome Side Panel & Web Bridge companion.
- **Tests (`tests/`)**: `unittest` suite (`python -m unittest discover -s tests -v`).

## Key Architecture & Modules
- `scripts/studio_api.py` & `scripts/studio_*_routes.py`: Modular FastAPI routers for chat, admin, bridge, browser, computer-use, media, and workspace endpoints.
- `scripts/workspace_agent.py`: Local workspace sandbox agent with path traversal protection, secret blocking, approval-gated mutations (`write_file`, `edit_file`, `run_command`), and bounded tool loops.
- `scripts/agent_protocol.py`: Shared balanced JSON directive parser and tool schema formatter.
- `scripts/command_runner.py`: Streaming subprocess runner with live stdout/stderr output, bounded head/tail capture, timeouts, and cancellation.
- `scripts/browser_agent.py` & `scripts/computer_agent.py`: Playwright browser automation and local OS / screen-capture agent.
- `scripts/web_bridge.py`: Persistent web-chat bridge and extension WebSocket coordinator.
- `app/src/components/ChatView.tsx`: Main chat, workspace explorer, live command output, and approval workflow UI.
- `app/src/components/Markdown.tsx`: Safe Markdown renderer with mixed RTL/LTR (`dir="auto"`) support.

## Development & Verification Commands
- **Run Python unit tests**:
  ```bash
  python -m unittest discover -s tests -v
  ```
- **Build Frontend (TypeScript + Vite)**:
  ```bash
  npm --prefix app run build
  ```
- **Validate Proxy Config**:
  ```bash
  python scripts/check_config.py
  ```

## Coding Conventions
- Keep workspace security strict: never bypass `SENSITIVE_BASENAMES`, `SENSITIVE_SUFFIXES`, or `is_relative_to(root)` in `scripts/workspace_agent.py`.
- Every mutating workspace action (`write_file`, `edit_file`, `run_command`) requires explicit user approval.
- Preserve RTL/LTR parity in UI components (use logical properties like `start-0`, `border-e`, `dir="auto"`, and `rtl:-scale-x-100` for directional icons).

## Latest Updates Log (December 2026)
1. **Workspace Agent Loop & Read Improvements (`scripts/workspace_agent.py`)**:
   - Raised default `max_steps` from `6` to `12` to prevent premature loop termination on large files.
   - Widened default `read_file` window to `360` lines / `16,000` characters per step.
   - Added a **Final-Step Nudge** before the last iteration so the agent proposes an action or summarizes findings instead of exiting silently.
2. **Chat UI/UX & RTL Enhancements (`app/src/components/ChatView.tsx`, `Markdown.tsx`, `index.css`)**:
   - Added desktop collapsible conversation sidebar (`desktopHistoryOpen`) with RTL-aware toggle icons and quick New Chat access in the header when collapsed.
   - Improved mixed Arabic/English text rendering (`dir="auto"`), color contrast, and composer focus glow.
   - Added `StudioHome.tsx` and enhanced `DashboardView.tsx`, `WebBridgeView.tsx`, and `ui.tsx`.
3. **Streaming Command Runner & Shared Agent Protocol (`scripts/command_runner.py`, `scripts/agent_protocol.py`, `tests/test_command_runner.py`)**:
   - Added live streaming command execution with cancellation and bounded output.
   - Unified tool JSON parsing across workspace, browser, computer, and bridge agents.
4. **Verification**:
   - Python unit tests: `68 tests` ran (`OK`, 9 skipped in validation-only env without FastAPI/httpx).
   - Frontend production build (`npm --prefix app run build`): passed cleanly with zero TypeScript/Vite errors.
