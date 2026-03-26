import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";

/** @param {Uint8Array} u8 */
function bytesToTerminalString(u8) {
  let s = "";
  for (let i = 0; i < u8.length; i += 1) {
    s += String.fromCharCode(u8[i]);
  }
  return s;
}

function isDarkTheme() {
  return document.documentElement.classList.contains("dark");
}

function getXtermTheme() {
  if (isDarkTheme()) {
    return {
      background: "#020617",
      foreground: "#e2e8f0",
      cursor: "#22d3ee",
      black: "#020617",
      red: "#f87171",
      green: "#4ade80",
      yellow: "#facc15",
      blue: "#38bdf8",
      magenta: "#e879f9",
      cyan: "#22d3ee",
      white: "#f1f5f9",
      brightBlack: "#475569",
      brightRed: "#fca5a5",
      brightGreen: "#86efac",
      brightYellow: "#fde047",
      brightBlue: "#7dd3fc",
      brightMagenta: "#f0abfc",
      brightCyan: "#67e8f9",
      brightWhite: "#ffffff",
    };
  }
  return {
    background: "#ffffff",
    foreground: "#0f172a",
    cursor: "#0891b2",
    black: "#0f172a",
    red: "#b91c1c",
    green: "#15803d",
    yellow: "#a16207",
    blue: "#1d4ed8",
    magenta: "#a21caf",
    cyan: "#0e7490",
    white: "#f8fafc",
    brightBlack: "#64748b",
    brightRed: "#dc2626",
    brightGreen: "#16a34a",
    brightYellow: "#ca8a04",
    brightBlue: "#2563eb",
    brightMagenta: "#c026d3",
    brightCyan: "#0891b2",
    brightWhite: "#ffffff",
  };
}

let term = null;
let fitAddon = null;
let ws = null;
let ro = null;
/** @type {string | null} */
let lastConnectionId = null;

function sendResize() {
  if (!term || !ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(
    JSON.stringify({
      type: "resize",
      cols: term.cols,
      rows: term.rows,
    }),
  );
}

export function fitTerminal() {
  if (fitAddon && term) {
    try {
      fitAddon.fit();
      sendResize();
    } catch {
      /* ignore */
    }
  }
}

export function disconnectTerminal() {
  lastConnectionId = null;
  if (ro) {
    ro.disconnect();
    ro = null;
  }
  if (ws) {
    try {
      ws.close();
    } catch {
      /* ignore */
    }
    ws = null;
  }
  if (term) {
    try {
      term.dispose();
    } catch {
      /* ignore */
    }
    term = null;
  }
  fitAddon = null;
}

export function refreshTerminalTheme() {
  if (!term) return;
  term.options.theme = getXtermTheme();
  term.refresh(0, term.rows - 1);
}

/**
 * @param {string} connectionId
 * @param {HTMLElement} hostEl
 */
export function connectTerminal(connectionId, hostEl) {
  if (
    term &&
    ws &&
    ws.readyState === WebSocket.OPEN &&
    lastConnectionId === connectionId
  ) {
    requestAnimationFrame(() => {
      fitTerminal();
      try {
        term?.focus();
      } catch {
        /* ignore */
      }
    });
    return;
  }

  disconnectTerminal();
  hostEl.innerHTML = "";

  const isMac =
    /Mac|iPod|iPhone|iPad/i.test(navigator.platform || "") ||
    navigator.userAgent.includes("Mac");

  term = new Terminal({
    cursorBlink: true,
    fontSize: 13,
    fontFamily: "ui-monospace, Consolas, monospace",
    theme: getXtermTheme(),
    rightClickSelectsWord: true,
  });
  fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.open(hostEl);
  fitAddon.fit();

  term.attachCustomKeyEventHandler((domEvent) => {
    if (domEvent.type !== "keydown") return true;
    const mod = isMac ? domEvent.metaKey : domEvent.ctrlKey;
    if (!mod || !domEvent.shiftKey) return true;
    const k = (domEvent.key || "").toLowerCase();
    if (k === "c") {
      const sel = term.getSelection();
      if (sel) {
        void navigator.clipboard.writeText(sel);
      }
      domEvent.preventDefault();
      return false;
    }
    if (k === "v") {
      domEvent.preventDefault();
      void navigator.clipboard.readText().then((t) => {
        if (t && ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "stdin", data: t }));
        }
      });
      return false;
    }
    return true;
  });

  hostEl.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    void navigator.clipboard.readText().then((t) => {
      if (t && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "stdin", data: t }));
      }
    });
  });

  const proto = location.protocol === "https:" ? "wss" : "ws";
  const url = `${proto}://${location.host}/api/connections/${encodeURIComponent(connectionId)}/terminal/ws`;
  ws = new WebSocket(url);

  ws.onopen = () => {
    lastConnectionId = connectionId;
    fitAddon.fit();
    sendResize();
    try {
      term?.focus();
    } catch {
      /* ignore */
    }
  };

  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === "stdout" && msg.b && term) {
        const bin = atob(msg.b);
        const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) {
          u8[i] = bin.charCodeAt(i);
        }
        term.write(bytesToTerminalString(u8));
      }
      if (msg.type === "error" && term) {
        term.writeln(`\r\n\x1b[31m${msg.message || "error"}\x1b[0m`);
      }
      if (msg.type === "exit" && term) {
        term.writeln("\r\n\x1b[33m[session ended]\x1b[0m");
      }
    } catch {
      /* ignore */
    }
  };

  ws.onerror = () => {
    if (term) {
      term.writeln("\r\n\x1b[31m[websocket error]\x1b[0m");
    }
  };

  ws.onclose = () => {
    lastConnectionId = null;
  };

  term.onData((data) => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "stdin", data }));
    }
  });

  ro = new ResizeObserver(() => {
    if (fitAddon && term) {
      fitAddon.fit();
      sendResize();
    }
  });
  ro.observe(hostEl);
}
