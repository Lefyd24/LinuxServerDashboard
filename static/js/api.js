function connectionPathPrefix(urlPath) {
  return /^\/api\/connections\/[^/]+(\/|$)/.test(urlPath.split("?")[0]);
}

/**
 * @param {string} path
 * @param {RequestInit} [init]
 */
export async function apiFetch(path, init = {}) {
  const isForm =
    typeof FormData !== "undefined" && init.body instanceof FormData;
  const headers = { ...(init.headers || {}) };
  if (!isForm && !headers["Content-Type"] && !headers["content-type"]) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(path, {
    ...init,
    headers,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { detail: text || res.statusText };
  }
  if (!res.ok) {
    if (res.status === 404 && connectionPathPrefix(path)) {
      window.dispatchEvent(new CustomEvent("ld-session-lost"));
    }
    const msg =
      (data && (data.detail || data.message)) ||
      `HTTP ${res.status}`;
    const err = new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
    err.status = res.status;
    err.body = data;
    throw err;
  }
  return data;
}

/**
 * @param {string} path
 * @param {RequestInit} [init]
 */
export async function rawApiFetch(path, init = {}) {
  const res = await fetch(path, { ...init });
  if (!res.ok) {
    if (res.status === 404 && connectionPathPrefix(path)) {
      window.dispatchEvent(new CustomEvent("ld-session-lost"));
    }
    const text = await res.text();
    let detail = text;
    try {
      const j = JSON.parse(text);
      if (j && typeof j.detail === "string") {
        detail = j.detail;
      }
    } catch {
      /* keep text */
    }
    const err = new Error(detail || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

export function withConnectionId(connectionId) {
  const prefix = `/api/connections/${encodeURIComponent(connectionId)}`;
  return {
    health: () => apiFetch(`${prefix}/health`),
    listDir: (path) =>
      apiFetch(`${prefix}/files/list?path=${encodeURIComponent(path)}`),
    readFile: (path, mode = "auto") =>
      apiFetch(
        `${prefix}/files/read?path=${encodeURIComponent(path)}&mode=${encodeURIComponent(mode)}`,
      ),
    fileSnippet: (path, maxLines = 100) =>
      apiFetch(
        `${prefix}/files/snippet?path=${encodeURIComponent(path)}&max_lines=${maxLines}`,
      ),
    /** @param {string} remotePath */
    downloadFile: async (remotePath) => {
      const url = `${prefix}/files/download?path=${encodeURIComponent(remotePath)}`;
      const res = await rawApiFetch(url);
      const blob = await res.blob();
      const cd = res.headers.get("Content-Disposition") || "";
      const m = /filename\*=UTF-8''([^;]+)|filename="([^"]+)"/i.exec(cd);
      let name = "";
      if (m) {
        name = decodeURIComponent(m[1] || m[2] || "").trim();
      }
      if (!name) {
        name = remotePath.split("/").filter(Boolean).pop() || "download";
      }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(a.href);
    },
    /**
     * @param {string} remoteDir absolute directory on server
     * @param {File} file
     */
    uploadFile: async (remoteDir, file) => {
      const fd = new FormData();
      fd.set("remote_dir", remoteDir);
      fd.set("upload", file);
      return apiFetch(`${prefix}/files/upload`, {
        method: "POST",
        body: fd,
      });
    },
    cron: () => apiFetch(`${prefix}/cron`),
    services: () => apiFetch(`${prefix}/services`),
    serviceCat: (unit) =>
      apiFetch(`${prefix}/services/cat?unit=${encodeURIComponent(unit)}`),
  };
}

export async function connectSsh(payload) {
  return apiFetch("/api/connections", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function disconnect(connectionId) {
  return apiFetch(`/api/connections/${encodeURIComponent(connectionId)}`, {
    method: "DELETE",
  });
}

/**
 * @param {{ role: string, content: string }[]} messages
 */
export async function ollamaChat(messages) {
  return apiFetch("/api/chat/ollama", {
    method: "POST",
    body: JSON.stringify({ messages }),
  });
}

/**
 * @param {{ role: string, content: string }[]} messages
 * @param {{ signal?: AbortSignal, onToken: (t: string) => void }} opts
 */
export async function ollamaChatStream(messages, opts) {
  const { signal, onToken } = opts;
  const res = await fetch("/api/chat/ollama/stream", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify({ messages }),
    signal,
  });
  if (!res.ok) {
    const text = await res.text();
    let detail = text;
    try {
      const j = JSON.parse(text);
      if (j.detail != null) {
        detail =
          typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail);
      }
    } catch {
      /* keep text */
    }
    throw new Error(detail || `HTTP ${res.status}`);
  }
  const reader = res.body?.getReader();
  if (!reader) {
    throw new Error("No response body");
  }
  const dec = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    for (;;) {
      const idx = buf.indexOf("\n\n");
      if (idx < 0) break;
      const block = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 2);
      if (!block.startsWith("data: ")) continue;
      const raw = block.slice(6).trim();
      if (!raw) continue;
      let j;
      try {
        j = JSON.parse(raw);
      } catch {
        continue;
      }
      if (j.error) {
        throw new Error(
          typeof j.error === "string" ? j.error : JSON.stringify(j.error),
        );
      }
      if (j.done) {
        return;
      }
      if (typeof j.t === "string" && j.t) {
        onToken(j.t);
      }
    }
  }
}
