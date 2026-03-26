import { marked } from "marked";
import DOMPurify from "dompurify";
import { ollamaChat, ollamaChatStream } from "./api.js";

const OPEN_KEY = "ld-chat-panel-open";
const TRANSCRIPT_KEY = "ld-chat-session-transcript";
const CONTEXT_KEY = "ld-chat-session-context";
const STREAM_PREF_KEY = "ld-chat-stream-pref";

marked.use({
  gfm: true,
  breaks: true,
});

/**
 * @param {string} md
 */
export function markdownToSafeHtml(md) {
  const raw = marked.parse(md || "", { async: false });
  return DOMPurify.sanitize(String(raw), {
    USE_PROFILES: { html: true },
    ADD_ATTR: ["target"],
  });
}

/**
 * @typedef {{ id: string, kind: "file" | "service", label: string, text: string, lines_returned: number, truncated: boolean, path?: string, unit?: string }} CtxItem
 */

/** @type {() => any | null} */
let getApi = () => null;
/** @type {(type: string, msg: string) => void} */
let notify = () => {};

/** @type {CtxItem[]} */
let contextItems = [];

/** @type {{ role: "user" | "assistant"; content: string }[]} */
let transcript = [];

/** @type {boolean} */
let serverStreamDefault = true;

/** @type {AbortController | null} */
let streamAbort = null;

function $(id) {
  return document.getElementById(id);
}

function saveOpenState(open) {
  try {
    localStorage.setItem(OPEN_KEY, open ? "1" : "0");
  } catch {
    /* ignore */
  }
}

function loadOpenState() {
  try {
    return localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

function saveTranscript() {
  try {
    sessionStorage.setItem(TRANSCRIPT_KEY, JSON.stringify(transcript));
  } catch {
    /* ignore */
  }
}

function loadTranscript() {
  try {
    const raw = sessionStorage.getItem(TRANSCRIPT_KEY);
    if (!raw) return;
    const arr = JSON.parse(raw);
    if (Array.isArray(arr)) {
      transcript = arr.filter(
        (m) =>
          m &&
          (m.role === "user" || m.role === "assistant") &&
          typeof m.content === "string",
      );
    }
  } catch {
    transcript = [];
  }
}

function saveContextItems() {
  try {
    sessionStorage.setItem(CONTEXT_KEY, JSON.stringify(contextItems));
  } catch {
    /* ignore */
  }
}

function loadContextItems() {
  try {
    const raw = sessionStorage.getItem(CONTEXT_KEY);
    if (!raw) return;
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return;
    contextItems = arr
      .filter((x) => x && x.id && x.text != null && x.label)
      .map((x) => ({
        ...x,
        kind: x.kind || (x.path ? "file" : "service"),
        lines_returned: Number(x.lines_returned) || 0,
        truncated: !!x.truncated,
      }));
  } catch {
    contextItems = [];
  }
}

function useStreaming() {
  try {
    const v = localStorage.getItem(STREAM_PREF_KEY);
    if (v === "1") return true;
    if (v === "0") return false;
  } catch {
    /* ignore */
  }
  return serverStreamDefault;
}

function setStreamingPref(value) {
  try {
    if (value === null) {
      localStorage.removeItem(STREAM_PREF_KEY);
    } else {
      localStorage.setItem(STREAM_PREF_KEY, value ? "1" : "0");
    }
  } catch {
    /* ignore */
  }
  syncStreamCheckbox();
}

function syncStreamCheckbox() {
  const el = $("chat-stream-toggle");
  if (!el) return;
  el.checked = useStreaming();
}

function buildSystemPrompt() {
  const mdRule =
    "Always answer in **GitHub-flavored Markdown** (headings, bullet/numbered lists, `inline code`, and fenced code blocks for commands or config). " +
    "Be concise unless detail is needed.";
  const base =
    "You are a concise assistant helping someone manage a Linux server over SSH. " +
    mdRule +
    " If excerpts are attached, ground your answers in them.";
  if (!contextItems.length) return base;
  const blocks = contextItems.map((c) => {
    if (c.kind === "service") {
      const u = c.unit || c.label.replace(/^systemd:/, "");
      return (
        `### systemd unit: \`${u}\`\n` +
        `(${c.lines_returned} lines${c.truncated ? ", truncated" : ""})\n\n` +
        "```\n" +
        c.text +
        "\n```"
      );
    }
    const p = c.path || c.label;
    return (
      `### File: \`${p}\`\n` +
      `(${c.lines_returned} lines${c.truncated ? ", truncated" : ""})\n\n` +
      "```\n" +
      c.text +
      "\n```"
    );
  });
  return `${base}\n\nAttached context:\n\n${blocks.join("\n\n")}`;
}

function renderContext() {
  const host = $("chat-context-list");
  if (!host) return;
  if (!contextItems.length) {
    host.innerHTML =
      '<p class="text-[11px] leading-snug text-slate-500 dark:text-slate-500">Files: right-click a file · Services: “Add to chat” on a card</p>';
    return;
  }
  host.innerHTML = "";
  for (const c of contextItems) {
    const row = document.createElement("div");
    row.className =
      "flex items-start gap-2 rounded-lg border border-slate-200 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-900";
    const label = document.createElement("span");
    label.className =
      "min-w-0 flex-1 truncate font-mono text-[11px] text-slate-700 dark:text-slate-300";
    label.textContent = c.label;
    label.title = c.label;
    row.appendChild(label);
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className =
      "shrink-0 rounded px-1 text-[11px] text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/50";
    rm.textContent = "×";
    rm.addEventListener("click", () => {
      contextItems = contextItems.filter((x) => x.id !== c.id);
      saveContextItems();
      renderContext();
    });
    row.appendChild(rm);
    host.appendChild(row);
  }
}

function renderMessages() {
  const box = $("chat-messages");
  if (!box) return;
  box.innerHTML = "";
  for (const m of transcript) {
    const wrap = document.createElement("div");
    if (m.role === "user") {
      wrap.className =
        "ml-4 rounded-lg bg-sky-600 px-2.5 py-1.5 text-[12px] leading-snug text-white shadow-sm";
      wrap.textContent = m.content;
    } else {
      wrap.className =
        "chat-md mr-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[12px] text-slate-800 dark:border-slate-700 dark:bg-slate-900/80 dark:text-slate-100";
      wrap.innerHTML = markdownToSafeHtml(m.content);
    }
    box.appendChild(wrap);
  }
  box.scrollTop = box.scrollHeight;
}

function setPanelOpen(open) {
  const panel = $("chat-panel");
  const fab = $("chat-fab");
  if (!panel || !fab) return;
  panel.classList.toggle("hidden", !open);
  fab.setAttribute("aria-expanded", open ? "true" : "false");
  saveOpenState(open);
}

export function openChatPanel() {
  setPanelOpen(true);
}

export function closeChatPanel() {
  setPanelOpen(false);
}

export function toggleChatPanel() {
  const panel = $("chat-panel");
  if (!panel) return;
  setPanelOpen(panel.classList.contains("hidden"));
}

async function loadChatConfig() {
  try {
    const r = await fetch("/api/chat/config");
    if (!r.ok) return;
    const c = await r.json();
    if (typeof c.ollama_stream_default === "boolean") {
      serverStreamDefault = c.ollama_stream_default;
    }
    const sub = $("chat-model-sub");
    if (sub && c.ollama_model) {
      sub.textContent = String(c.ollama_model);
    }
    syncStreamCheckbox();
  } catch {
    /* ignore */
  }
}

/**
 * @param {object} opts
 * @param {() => any | null} opts.getApi
 * @param {(type: string, msg: string) => void} [opts.notify]
 */
export function initServerDeskChat(opts) {
  getApi = opts.getApi;
  notify = opts.notify || (() => {});

  loadTranscript();
  loadContextItems();

  const fab = $("chat-fab");
  const closeBtn = $("chat-close");
  const sendBtn = $("chat-send");
  const input = $("chat-input");
  const streamToggle = $("chat-stream-toggle");
  const streamReset = $("chat-stream-reset");

  fab?.addEventListener("click", () => toggleChatPanel());
  closeBtn?.addEventListener("click", () => closeChatPanel());

  void loadChatConfig();

  streamToggle?.addEventListener("change", () => {
    setStreamingPref(streamToggle.checked);
  });
  streamReset?.addEventListener("click", () => {
    setStreamingPref(null);
  });

  const onSend = async () => {
    const text = (input?.value || "").trim();
    if (!text) return;
    const api = getApi();
    if (!api) {
      notify("error", "Connect to a server first.");
      return;
    }
    if (streamAbort) {
      streamAbort.abort();
      streamAbort = null;
    }
    input.value = "";
    transcript.push({ role: "user", content: text });
    saveTranscript();
    renderMessages();

    const messages = [
      { role: "system", content: buildSystemPrompt() },
      ...transcript.map((m) => ({ role: m.role, content: m.content })),
    ];

    const box = $("chat-messages");
    const pending = document.createElement("div");
    pending.className =
      "mr-2 rounded-lg border border-dashed border-slate-300 px-2.5 py-1.5 text-[11px] text-slate-500 dark:border-slate-600";
    pending.textContent = "Thinking…";
    box?.appendChild(pending);
    if (box) box.scrollTop = box.scrollHeight;

    const streamOn = useStreaming();

    try {
      if (streamOn) {
        streamAbort = new AbortController();
        pending.remove();
        const bubble = document.createElement("div");
        bubble.className =
          "chat-md mr-2 min-h-[1.5rem] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[12px] text-slate-800 dark:border-slate-700 dark:bg-slate-900/80 dark:text-slate-100";
        bubble.innerHTML =
          '<span class="text-slate-400 dark:text-slate-500">…</span>';
        box?.appendChild(bubble);

        let acc = "";
        let raf = 0;
        const flush = () => {
          raf = 0;
          bubble.innerHTML =
            acc.trim() === ""
              ? '<span class="text-slate-400">…</span>'
              : markdownToSafeHtml(acc);
          if (box) box.scrollTop = box.scrollHeight;
        };
        const schedule = () => {
          if (raf) return;
          raf = requestAnimationFrame(flush);
        };

        await ollamaChatStream(messages, {
          signal: streamAbort.signal,
          onToken(t) {
            acc += t;
            schedule();
          },
        });

        if (raf) cancelAnimationFrame(raf);
        flush();

        transcript.push({
          role: "assistant",
          content: acc.trim() || "(empty reply)",
        });
        saveTranscript();
        renderMessages();
      } else {
        const res = await ollamaChat(messages);
        pending.remove();
        transcript.push({
          role: "assistant",
          content: res.content || "(empty reply)",
        });
        saveTranscript();
        renderMessages();
      }
    } catch (e) {
      pending?.remove();
      const msg = e.name === "AbortError" ? "Stopped." : e.message || String(e);
      if (e.name !== "AbortError") {
        notify("error", msg);
      }
      transcript.push({
        role: "assistant",
        content:
          e.name === "AbortError"
            ? "_(generation cancelled)_"
            : `Sorry — ${msg}`,
      });
      saveTranscript();
      renderMessages();
    } finally {
      streamAbort = null;
    }
  };

  sendBtn?.addEventListener("click", () => void onSend());
  input?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      void onSend();
    }
  });

  $("chat-clear-transcript")?.addEventListener("click", () => {
    if (streamAbort) {
      streamAbort.abort();
      streamAbort = null;
    }
    transcript = [];
    try {
      sessionStorage.removeItem(TRANSCRIPT_KEY);
    } catch {
      /* ignore */
    }
    renderMessages();
  });

  $("chat-clear-context")?.addEventListener("click", () => {
    contextItems = [];
    saveContextItems();
    renderContext();
  });

  renderContext();
  renderMessages();
  syncStreamCheckbox();

  if (loadOpenState()) {
    setPanelOpen(true);
  }
}

/**
 * @param {string} text
 * @param {number} maxLines
 */
function limitLines(text, maxLines) {
  const lines = (text || "").split("\n");
  const truncated = lines.length > maxLines;
  const slice = lines.slice(0, maxLines);
  return {
    text: slice.join("\n"),
    lines_returned: slice.length,
    truncated,
  };
}

/**
 * @param {string} remotePath
 * @param {number} [maxLines]
 */
export async function addRemoteFileToChat(remotePath, maxLines = 100) {
  const api = getApi();
  if (!api) {
    notify("error", "Connect to a server first.");
    return;
  }
  const data = await api.fileSnippet(remotePath, maxLines);
  contextItems.push({
    id: crypto.randomUUID(),
    kind: "file",
    path: data.path,
    label: data.path,
    text: data.content,
    lines_returned: data.lines_returned,
    truncated: data.truncated,
  });
  saveContextItems();
  renderContext();
  openChatPanel();
}

/**
 * @param {string} unit
 * @param {number} [maxLines]
 */
export async function addServiceUnitToChat(unit, maxLines = 100) {
  const api = getApi();
  if (!api) {
    notify("error", "Connect to a server first.");
    return;
  }
  const data = await api.serviceCat(unit);
  let t = data.stdout || "";
  if (data.stderr) {
    t += (t ? "\n" : "") + data.stderr;
  }
  const lim = limitLines(t, maxLines);
  const badExit = data.exit_code != null && data.exit_code !== 0;
  contextItems.push({
    id: crypto.randomUUID(),
    kind: "service",
    unit,
    label: `systemd:${unit}`,
    text: lim.text,
    lines_returned: lim.lines_returned,
    truncated: lim.truncated || badExit,
  });
  saveContextItems();
  renderContext();
  openChatPanel();
}
