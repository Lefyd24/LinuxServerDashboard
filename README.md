# Server Desk

A small, self-hosted web dashboard for managing Linux servers over **SSH**. Connect with password or private key, browse files (with upload/download), open a **persistent web terminal**, inspect **cron** and **systemd** services, define **folder shortcuts**, and optionally chat with a local **Ollama** model about files and services—all from the browser.

Built with **FastAPI**, **AsyncSSH**, **Tailwind CSS** (CLI v4), and vanilla JavaScript.

---

## Features

- **SSH sessions** — Password or PEM/OpenSSH key; optional **jump host / bastion**; configurable connect timeout (helpful on VPN).
- **Files** — Directory navigation, breadcrumbs, previews (head/tail/auto for logs), **SFTP upload** (including drag-and-drop) and **download**.
- **Terminal** — Full interactive shell over WebSocket; survives tab switches; copy/paste (Ctrl+Shift+C/V, right-click paste).
- **Cron & services** — Read user crontab; list systemd units with cards; view unit files (`systemctl cat`).
- **Custom shortcuts** — User-defined tabs that open the file browser at fixed paths (e.g. Nginx sites).
- **Assistant (optional)** — Floating chat backed by **Ollama**; attach **file snippets** (right-click) or **service unit** content; Markdown replies rendered as safe HTML; optional streaming.
- **UX** — Light/dark theme, collapsible connection sidebar, session restore in the same browser tab (`sessionStorage`) until sign-out or server restart.

---

## Requirements

- **Python** 3.13+ (see `pyproject.toml`; `uv` or `pip` recommended)
- **Node.js** 18+ (for Tailwind CLI, esbuild, and chat Markdown bundles)
- A reachable **SSH** server (Linux)
- Optional: **[Ollama](https://ollama.com/)** for the assistant (`/api/chat/...`)

---

## Quick start

### 1. Clone and install Python dependencies

```bash
git clone <your-repo-url> server-desk
cd server-desk
uv sync
# or: pip install -e .
```

### 2. Install frontend dependencies and build assets

```bash
npm install
npm run build
```

This generates:

- `static/css/output.css` (Tailwind)
- `static/js/terminal.bundle.js` (xterm + fit addon)
- `static/js/chat.bundle.js` (marked + DOMPurify + chat UI)

`postinstall` runs the JS bundles automatically after `npm install`.

### 3. Run the app

```bash
uv run uvicorn app.main:app --reload --port 8100
```

Open [http://127.0.0.1:8100](http://127.0.0.1:8100), enter host/port/user and password **or** key, then **Connect**.

> Use the same interpreter/environment where dependencies are installed (e.g. `uv run …`), not a global Python missing `asyncssh`.

---

## Configuration (environment)

All settings use the prefix **`LINUX_DASHBOARD_`** (see `app/config.py`).

| Variable | Default | Purpose |
|----------|---------|---------|
| `LINUX_DASHBOARD_MAX_FILE_BYTES` | `512000` | Max bytes for file preview reads |
| `LINUX_DASHBOARD_MAX_UPLOAD_BYTES` | `52428800` | Max upload size per file (~50 MiB) |
| `LINUX_DASHBOARD_MAX_DIR_ENTRIES` | `500` | Max directory listing entries |
| `LINUX_DASHBOARD_SSH_CONNECT_TIMEOUT` | `45` | SSH TCP/handshake timeout (seconds) |
| `LINUX_DASHBOARD_SSH_COMMAND_TIMEOUT` | `30` | Timeout for remote commands |
| `LINUX_DASHBOARD_OLLAMA_BASE_URL` | `http://127.0.0.1:11434` | Ollama API base |
| `LINUX_DASHBOARD_OLLAMA_MODEL` | `minimax-m2.7:cloud` * | Model name for `/api/chat/ollama` |
| `LINUX_DASHBOARD_OLLAMA_TIMEOUT` | `120` | HTTP timeout for Ollama calls |
| `LINUX_DASHBOARD_OLLAMA_STREAM` | `true` | Server default for streaming (UI can override) |
| `LINUX_DASHBOARD_CHAT_SNIPPET_MAX_BYTES` | `262144` | Max bytes read for “Add to chat” snippets |

\*The default in the repo may differ; override `LINUX_DASHBOARD_OLLAMA_MODEL` for your setup (e.g. `llama3.2`).

Example (PowerShell):

```powershell
$env:LINUX_DASHBOARD_OLLAMA_MODEL = "llama3.2"
$env:LINUX_DASHBOARD_OLLAMA_STREAM = "true"
uv run uvicorn app.main:app --reload --port 8100
```

---

## Development

- **Tailwind watch:** `npm run watch:css`
- **Rebuild JS only:** `npm run build:js` / `npm run build:chat`
- **Full build:** `npm run build`

Source entry points:

- `src/input.css` — Tailwind + custom components (e.g. chat Markdown, sidebar)
- `static/js/terminal.src.js` → `terminal.bundle.js`
- `static/js/chat.src.js` → `chat.bundle.js` (imports `./api.js` at runtime, not bundled)

---

## Project layout

```
app/
  main.py              # FastAPI app, static mount, routers
  config.py            # Pydantic settings / env
  models/schemas.py    # Request/response models
  routers/
    api.py             # SSH connection, files, cron, services
    terminal.py        # WebSocket shell
    chat.py            # Ollama proxy (+ stream SSE)
  services/
    connection_manager.py
    ssh_client.py
    linux_ops.py       # SFTP + remote commands
static/                # Built CSS/JS + xterm.css
templates/index.html
pyproject.toml
package.json
```

---

## Security notes

This tool is aimed at **trusted operators** on trusted networks.

- SSH credentials are held **in server memory** for the session; they are **not** written to disk by the app.
- The UI can read files and run commands **as the connected SSH user**; protect the web app (bind to localhost, reverse proxy with auth, VPN, etc.).
- **Host key verification** is relaxed in the MVP-style client (`known_hosts` not enforced)—harden for production if needed.
- The assistant sends **context you attach** to Ollama; do not paste secrets into chat. Sanitized HTML is used for Markdown rendering in the UI.

---

## Assistant (Ollama)

1. Install and run [Ollama](https://ollama.com/), pull a model, and ensure it matches `LINUX_DASHBOARD_OLLAMA_MODEL`.
2. The dashboard proxies chat to your Ollama server’s `POST /api/chat` endpoint via **`POST /api/chat/ollama`** (JSON) and **`POST /api/chat/ollama/stream`** (SSE).
3. In the UI: optional **Stream** toggle and **Default** (follow server env). Context persists in `sessionStorage` until **Clear chat** / tab close.

---

## Contributing

Issues and pull requests are welcome. Please:

- Keep changes focused and consistent with existing style.
- Run `npm run build` after editing `chat.src.js`, `terminal.src.js`, or `src/input.css`.
- Run the app with `uv run uvicorn` and smoke-test connect, files, terminal, and (if applicable) chat.

---

## License

MIT — see [LICENSE](LICENSE).

---

## Acknowledgements

- [FastAPI](https://fastapi.tiangolo.com/), [AsyncSSH](https://github.com/ronf/asyncssh), [xterm.js](https://xtermjs.org/), [Tailwind CSS](https://tailwindcss.com/), [marked](https://marked.js.org/), [DOMPurify](https://github.com/cure53/DOMPurify), [Ollama](https://ollama.com/).
