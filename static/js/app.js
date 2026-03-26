import { connectSsh, disconnect, withConnectionId } from "./api.js";
import {
  addRemoteFileToChat,
  addServiceUnitToChat,
  initServerDeskChat,
} from "./chat.bundle.js";
import {
  connectTerminal,
  disconnectTerminal,
  fitTerminal,
  refreshTerminalTheme,
} from "./terminal.bundle.js";

const STORAGE_UTILITIES = "ld-custom-utilities";
const THEME_KEY = "ld-theme";
const SESSION_CONNECTION_KEY = "ld-connection-id";

/** @type {{ path: string, is_dir: boolean } | null} */
let selectedEntry = null;

function persistConnectionId(id) {
  try {
    sessionStorage.setItem(SESSION_CONNECTION_KEY, id);
  } catch {
    /* ignore */
  }
}

function clearPersistedConnection() {
  try {
    sessionStorage.removeItem(SESSION_CONNECTION_KEY);
  } catch {
    /* ignore */
  }
}

async function tryRestoreSession() {
  let id = null;
  try {
    id = sessionStorage.getItem(SESSION_CONNECTION_KEY);
  } catch {
    return;
  }
  if (!id?.trim()) return;
  try {
    const c = withConnectionId(id);
    await c.health();
    connectionId = id;
    api = c;
    setConnected(true);
    renderUtilityTabButtons();
    browseContext = { kind: "main" };
    currentPath = savedBrowsePaths.main ?? "/";
    activeTabId = "files";
    await refreshHealth();
    activateTab("files");
  } catch {
    clearPersistedConnection();
  }
}

/** @type {string | null} */
let connectionId = null;
/** @type {ReturnType<withConnectionId> | null} */
let api = null;

/** @type {{ kind: 'main' } | { kind: 'custom', id: string, root: string, lock: boolean, label: string }} */
let browseContext = { kind: "main" };
let currentPath = "/";
/** @type {Record<string, string>} */
const savedBrowsePaths = { main: "/" };
/** @type {string} */
let activeTabId = "files";

const $ = (sel) => document.querySelector(sel);

/** @type {string | null} */
let contextMenuFilePath = null;

const SIDEBAR_COLLAPSED_KEY = "ld-sidebar-collapsed";

function applySidebarCollapsedUI(collapsed) {
  const aside = $("#app-sidebar");
  if (!aside) return;
  aside.dataset.sidebar = collapsed ? "collapsed" : "expanded";
  const cBtn = $("#sidebar-collapse-btn");
  const eBtn = $("#sidebar-expand-btn");
  if (cBtn) cBtn.setAttribute("aria-expanded", (!collapsed).toString());
  if (eBtn) eBtn.setAttribute("aria-expanded", collapsed.toString());
  syncSidebarRailStatus();
}

function persistSidebarCollapsed(collapsed) {
  try {
    if (collapsed) {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, "1");
    } else {
      localStorage.removeItem(SIDEBAR_COLLAPSED_KEY);
    }
  } catch {
    /* ignore */
  }
}

function setSidebarCollapsed(collapsed) {
  applySidebarCollapsedUI(collapsed);
  persistSidebarCollapsed(collapsed);
}

function initSidebar() {
  let collapsed = false;
  try {
    collapsed = localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
  } catch {
    /* ignore */
  }
  applySidebarCollapsedUI(collapsed);
}

function syncSidebarRailStatus() {
  const dot = $("#sidebar-rail-status");
  if (!dot) return;
  const collapsed = $("#app-sidebar")?.dataset.sidebar === "collapsed";
  dot.classList.toggle("hidden", !connectionId || !collapsed);
}

/** @typedef {{ id: string, label: string, path: string, lockRoot: boolean }} UtilityTab */

function loadUtilities() {
  try {
    const raw = localStorage.getItem(STORAGE_UTILITIES);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveUtilities(list) {
  localStorage.setItem(STORAGE_UTILITIES, JSON.stringify(list));
}

const TAB_ON =
  "bg-sky-100 text-sky-900 shadow-sm dark:bg-sky-950/60 dark:text-sky-100";
const TAB_OFF =
  "text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800";

function renderUtilityTabButtons() {
  const tabs = $("#tabs");
  if (!tabs) return;
  tabs.querySelectorAll("[data-dynamic-tab]").forEach((el) => el.remove());
  const list = loadUtilities();
  for (const u of list) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.tab = `custom:${u.id}`;
    btn.dataset.dynamicTab = "1";
    btn.innerHTML = `
      <svg class="h-4 w-4 opacity-70" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" stroke-linejoin="round" d="M2.25 12.75V12A2.25 2.25 0 014.5 9.75h15A2.25 2.25 0 0121.75 12v.75m-8.69-6.44l-2.12-2.12a1.5 1.5 0 00-1.061-.44H4.5A2.25 2.25 0 002.25 6v12a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18V9a2.25 2.25 0 00-2.25-2.25h-5.379a1.5 1.5 0 01-1.06-.44z" />
      </svg>
      ${escapeHtml(u.label)}`;
    btn.className = `tab-btn inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition ${TAB_OFF}`;
    btn.disabled = !connectionId;
    tabs.appendChild(btn);
  }
}

function getUtilityByTabId(tabId) {
  const id = tabId.startsWith("custom:") ? tabId.slice(7) : "";
  return loadUtilities().find((u) => u.id === id);
}

function stashBrowsePath() {
  const key =
    browseContext.kind === "main" ? "main" : `c:${browseContext.id}`;
  savedBrowsePaths[key] = currentPath;
}

function applyBrowseContextForTab(tabId) {
  if (tabId === "files") {
    browseContext = { kind: "main" };
    currentPath = savedBrowsePaths.main ?? "/";
    return;
  }
  if (tabId.startsWith("custom:")) {
    const u = getUtilityByTabId(tabId);
    if (!u) return;
    browseContext = {
      kind: "custom",
      id: u.id,
      root: u.path.replace(/\/+$/, "") || "/",
      lock: !!u.lockRoot,
      label: u.label,
    };
    const key = `c:${u.id}`;
    if (!savedBrowsePaths[key]) {
      savedBrowsePaths[key] = browseContext.root;
    }
    currentPath = savedBrowsePaths[key];
  }
}

function isPathUnderRoot(path, root) {
  const p = (path.replace(/\/+$/, "") || "/").toLowerCase();
  const r = (root.replace(/\/+$/, "") || "/").toLowerCase();
  if (r === "/") return true;
  return p === r || p.startsWith(`${r}/`);
}

function parentPath(p) {
  if (!p || p === "/") return "/";
  const trimmed = p.replace(/\/+$/, "") || "/";
  if (trimmed === "/") return "/";
  const i = trimmed.lastIndexOf("/");
  const par = i <= 0 ? "/" : trimmed.slice(0, i) || "/";
  if (browseContext.kind === "custom" && browseContext.lock) {
    const root = browseContext.root;
    if (!isPathUnderRoot(par, root)) {
      return root;
    }
  }
  return par;
}

function showBanner(type, message) {
  const el = $("#banner");
  if (!el) return;
  el.classList.remove(
    "hidden",
    "bg-rose-100",
    "text-rose-800",
    "dark:bg-rose-950/60",
    "dark:text-rose-100",
    "bg-emerald-100",
    "text-emerald-900",
    "dark:bg-emerald-950/50",
    "dark:text-emerald-100",
  );
  el.classList.add("block");
  if (type === "error") {
    el.classList.add(
      "bg-rose-100",
      "text-rose-800",
      "dark:bg-rose-950/60",
      "dark:text-rose-100",
    );
  } else {
    el.classList.add(
      "bg-emerald-100",
      "text-emerald-900",
      "dark:bg-emerald-950/50",
      "dark:text-emerald-100",
    );
  }
  el.textContent = message;
  if (type !== "error") {
    setTimeout(() => {
      el.classList.add("hidden");
      el.classList.remove("block");
    }, 4000);
  }
}

function hideBanner() {
  const el = $("#banner");
  if (el) {
    el.classList.add("hidden");
    el.classList.remove("block");
  }
}

function setDownloadEnabled(on) {
  const b = $("#btn-download-selected");
  if (b) b.disabled = !on;
}

function clearFileSelection() {
  selectedEntry = null;
  setDownloadEnabled(false);
  document.querySelectorAll("tr.file-row-selected").forEach((tr) => {
    tr.classList.remove(
      "file-row-selected",
      "bg-sky-50",
      "dark:bg-sky-950/40",
    );
  });
}

function setConnected(connected) {
  const session = $("#session-panel");
  const empty = $("#empty-state");
  const tabs = $("#tabs");
  if (!connected) {
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
    disconnectTerminal();
    clearFileSelection();
  }
  if (session) session.classList.toggle("hidden", !connected);
  if (empty) empty.classList.toggle("hidden", connected);
  if (tabs) {
    tabs.classList.toggle("opacity-40", !connected);
    tabs.querySelectorAll("button.tab-btn[data-tab]").forEach((b) => {
      b.disabled = !connected;
    });
  }
  syncSidebarRailStatus();
}

function activateTab(tabId) {
  activeTabId = tabId;
  document.querySelectorAll("#tabs .tab-btn").forEach((btn) => {
    const on = btn.dataset.tab === tabId;
    btn.className = `tab-btn inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition ${
      on ? TAB_ON : TAB_OFF
    }`;
  });
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
  if (!connectionId) return;

  if (tabId === "terminal") {
    $("#panel-terminal")?.classList.remove("hidden");
    const host = $("#terminal-host");
    if (host && connectionId) {
      connectTerminal(connectionId, host);
      requestAnimationFrame(() => {
        fitTerminal();
        requestAnimationFrame(() => fitTerminal());
      });
    }
    return;
  }

  if (tabId === "files" || tabId.startsWith("custom:")) {
    applyBrowseContextForTab(tabId);
    $("#panel-files")?.classList.remove("hidden");
    const up = $("#nav-up");
    if (up && browseContext.kind === "custom" && browseContext.lock) {
      const atRoot =
        currentPath.replace(/\/+$/, "") ===
        browseContext.root.replace(/\/+$/, "");
      up.disabled = atRoot;
    } else if (up) {
      up.disabled = false;
    }
    loadDirectory(currentPath);
    return;
  }

  const panel = document.getElementById(`panel-${tabId}`);
  if (panel) panel.classList.remove("hidden");
}

function applyTheme(dark) {
  document.documentElement.classList.toggle("dark", dark);
  try {
    localStorage.setItem(THEME_KEY, dark ? "dark" : "light");
  } catch {
    /* ignore */
  }
  refreshTerminalTheme();
}

function toggleTheme() {
  applyTheme(!document.documentElement.classList.contains("dark"));
}

async function refreshHealth() {
  if (!api) return;
  const healthEl = $("#session-health");
  try {
    const h = await api.health();
    if (healthEl) {
      healthEl.textContent = `${h.whoami}\n${h.uname}`;
    }
  } catch (e) {
    if (healthEl) healthEl.textContent = String(e.message || e);
  }
}

function formatBytes(n) {
  if (n == null || Number.isNaN(n)) return "—";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n;
  let i = -1;
  do {
    v /= 1024;
    i += 1;
  } while (v >= 1024 && i < units.length - 1);
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatMtime(ts) {
  if (ts == null) return "—";
  try {
    return new Date(ts * 1000).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  } catch {
    return "—";
  }
}

function renderBreadcrumb(absPath) {
  const nav = $("#files-breadcrumb");
  if (!nav) return;
  nav.innerHTML = "";
  const prefix =
    browseContext.kind === "custom"
      ? browseContext.label
      : "This server";
  const span = document.createElement("span");
  span.className = "mr-2 text-xs font-medium text-slate-400 dark:text-slate-500";
  span.textContent = prefix;
  nav.appendChild(span);

  const parts = (absPath || "/").split("/").filter(Boolean);
  const crumbs = [{ label: "Root", path: "/" }];
  let acc = "";
  for (const p of parts) {
    acc += `/${p}`;
    crumbs.push({ label: p, path: acc });
  }

  crumbs.forEach((c, idx) => {
    if (idx > 0) {
      const sep = document.createElement("span");
      sep.className = "mx-1 text-slate-300 dark:text-slate-600";
      sep.textContent = "/";
      nav.appendChild(sep);
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className =
      "rounded-md px-1.5 py-0.5 text-sm font-medium text-sky-700 transition hover:bg-sky-100 dark:text-sky-300 dark:hover:bg-sky-950/50";
    btn.textContent = c.label;
    btn.addEventListener("click", () => loadDirectory(c.path));
    nav.appendChild(btn);
  });
}

function escapeHtml(s) {
  const d = document.createElement("div");
  d.textContent = s;
  return d.innerHTML;
}

async function loadDirectory(path) {
  if (!api) return;
  hideBanner();
  const listEl = $("#dir-list");
  renderBreadcrumb(path);
  currentPath = path;
  const key =
    browseContext.kind === "main" ? "main" : `c:${browseContext.id}`;
  savedBrowsePaths[key] = path;
  clearFileSelection();

  if (listEl) {
    listEl.innerHTML =
      '<tr><td colspan="3" class="px-4 py-6 text-center text-slate-500">Loading…</td></tr>';
  }
  try {
    const data = await api.listDir(path);
    if (listEl) {
      listEl.innerHTML = "";
      if (!data.entries.length) {
        listEl.innerHTML =
          '<tr><td colspan="3" class="px-4 py-8 text-center text-slate-500">This folder is empty</td></tr>';
      }
      for (const ent of data.entries) {
        const tr = document.createElement("tr");
        tr.className =
          "cursor-pointer transition hover:bg-slate-50 dark:hover:bg-slate-800/50";
        tr.dataset.path = ent.path;
        tr.dataset.isDir = ent.is_dir ? "1" : "0";

        const iconFolder = `<svg class="h-5 w-5 shrink-0 text-amber-500" fill="currentColor" viewBox="0 0 24 24"><path d="M19.5 21a1.5 1.5 0 001.5-1.5v-9A1.5 1.5 0 0019.5 9h-6.636l-1.5-2.25H4.5A1.5 1.5 0 003 8.25v11.25A1.5 1.5 0 004.5 21h15z"/></svg>`;
        const iconFile = `<svg class="h-5 w-5 shrink-0 text-slate-400 dark:text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.75"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"/></svg>`;

        tr.innerHTML = `
          <td class="px-4 py-2.5">
            <div class="flex items-center gap-2 min-w-0">
              ${ent.is_dir ? iconFolder : iconFile}
              <span class="truncate font-medium text-slate-800 dark:text-slate-100">${escapeHtml(ent.name)}${ent.is_dir ? "" : ""}</span>
            </div>
          </td>
          <td class="hidden px-4 py-2.5 text-slate-600 dark:text-slate-400 sm:table-cell">${ent.is_dir ? "—" : formatBytes(ent.size)}</td>
          <td class="hidden px-4 py-2.5 text-slate-500 dark:text-slate-500 md:table-cell">${formatMtime(ent.mtime)}</td>`;

        tr.addEventListener("click", (ev) => {
          if (ent.is_dir) {
            loadDirectory(ent.path);
            return;
          }
          clearFileSelection();
          selectedEntry = { path: ent.path, is_dir: false };
          tr.classList.add(
            "file-row-selected",
            "bg-sky-50",
            "dark:bg-sky-950/40",
          );
          setDownloadEnabled(true);
          loadFilePreview(ent.path);
        });

        tr.addEventListener("dblclick", () => {
          if (ent.is_dir) loadDirectory(ent.path);
        });

        if (!ent.is_dir) {
          tr.addEventListener("contextmenu", (ev) => {
            ev.preventDefault();
            contextMenuFilePath = ent.path;
            const menu = $("#file-context-menu");
            if (!menu) return;
            menu.classList.remove("hidden");
            menu.style.left = `${ev.clientX}px`;
            menu.style.top = `${ev.clientY}px`;
          });
        }

        listEl.appendChild(tr);
      }
    }
  } catch (e) {
    showBanner("error", e.message || String(e));
    if (listEl) {
      listEl.innerHTML = `<tr><td colspan="3" class="px-4 py-4 text-rose-600 dark:text-rose-300">${escapeHtml(e.message)}</td></tr>`;
    }
  }
}

function getPreviewMode() {
  const sel = $("#file-preview-mode");
  if (!sel) return "auto";
  return sel.value || "auto";
}

async function loadFilePreview(path) {
  if (!api) return;
  const pre = $("#file-preview");
  if (pre) {
    pre.dataset.lastPath = path;
    pre.textContent = "Loading…";
  }
  const mode = getPreviewMode();
  try {
    const data = await api.readFile(path, mode);
    let text = data.content;
    if (data.truncated) {
      text += "\n\n… truncated (server byte limit)";
    }
    const hint =
      data.preview_mode === "tail"
        ? "[Showing end of file — typical for logs]\n\n"
        : "[Showing start of file]\n\n";
    if (pre) pre.textContent = hint + text;
  } catch (e) {
    if (pre) pre.textContent = e.message || String(e);
  }
}

async function loadCron() {
  if (!api) return;
  const pre = $("#cron-out");
  if (pre) pre.textContent = "Loading…";
  try {
    const data = await api.cron();
    let out = data.stdout || "";
    if (data.stderr) {
      out += (out ? "\n" : "") + data.stderr;
    }
    if (!out.trim()) {
      out = "(No scheduled jobs for this user, or crontab is empty.)";
    }
    if (pre) pre.textContent = out;
  } catch (e) {
    if (pre) pre.textContent = e.message || String(e);
  }
}

/** @type {any[]} */
let servicesCache = [];

function serviceBadgeClasses(u) {
  const sub = (u.sub || "").toLowerCase();
  const active = (u.active || "").toLowerCase();
  if (active === "active" && sub === "running") {
    return "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200";
  }
  if (
    sub.includes("dead") ||
    sub.includes("fail") ||
    active === "failed" ||
    active === "inactive"
  ) {
    return "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200";
  }
  return "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200";
}

function renderServices(filter) {
  const grid = $("#services-grid");
  const cat = $("#service-cat");
  if (!grid) return;
  const q = (filter || "").toLowerCase().trim();
  grid.innerHTML = "";
  const rows = servicesCache.filter((u) => {
    if (!q) return true;
    return (
      u.unit.toLowerCase().includes(q) ||
      (u.description || "").toLowerCase().includes(q)
    );
  });
  if (!rows.length) {
    grid.innerHTML =
      '<p class="col-span-full py-8 text-center text-sm text-slate-500">No services match your search.</p>';
    return;
  }
  for (const u of rows) {
    const card = document.createElement("div");
    card.className =
      "flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-sky-200 hover:shadow-md dark:border-slate-800 dark:bg-slate-900/80 dark:hover:border-sky-900";
    const badge = serviceBadgeClasses(u);
    card.innerHTML = `
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <p class="truncate font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">${escapeHtml(u.unit)}</p>
          <p class="mt-1 line-clamp-2 text-xs leading-relaxed text-slate-500 dark:text-slate-400">${escapeHtml(u.description || "—")}</p>
        </div>
        <span class="shrink-0 rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${badge}">${escapeHtml(u.sub || u.active || "—")}</span>
      </div>
      <div class="flex flex-wrap gap-2 text-[11px] text-slate-500 dark:text-slate-500">
        <span class="rounded-md bg-slate-100 px-2 py-0.5 dark:bg-slate-800">Load: <strong class="text-slate-700 dark:text-slate-300">${escapeHtml(u.load)}</strong></span>
        <span class="rounded-md bg-slate-100 px-2 py-0.5 dark:bg-slate-800">Active: <strong class="text-slate-700 dark:text-slate-300">${escapeHtml(u.active)}</strong></span>
      </div>
      <div class="mt-auto flex flex-wrap gap-2">
      <button type="button" class="cat-btn inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800 transition hover:bg-white dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:bg-slate-800">
        <svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m6.75 12H12m6.75 0H12m0 0v-3.75m0 3.75h-3.75" /></svg>
        View unit file
      </button>
      <button type="button" class="svc-chat-btn inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-800 transition hover:bg-sky-100 dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-200 dark:hover:bg-sky-950">
        <svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4.5v15m7.5-7.5h-15" /></svg>
        Add to chat
      </button>
      </div>`;
    const btn = card.querySelector(".cat-btn");
    btn?.addEventListener("click", async () => {
      if (!api || !cat) return;
      cat.textContent = "Loading…";
      try {
        const data = await api.serviceCat(u.unit);
        let t = data.stdout || "";
        if (data.stderr) t += "\n" + data.stderr;
        if (data.exit_code != null && data.exit_code !== 0) {
          t += `\n(exit ${data.exit_code})`;
        }
        cat.textContent = t || "(empty)";
      } catch (e) {
        cat.textContent = e.message || String(e);
      }
    });
    const chatBtn = card.querySelector(".svc-chat-btn");
    chatBtn?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void addServiceUnitToChat(u.unit, 100).catch((e) => {
        showBanner("error", e.message || String(e));
      });
    });
    grid.appendChild(card);
  }
}

async function loadServices() {
  if (!api) return;
  const grid = $("#services-grid");
  if (grid) {
    grid.innerHTML =
      '<p class="col-span-full py-8 text-center text-slate-500">Loading services…</p>';
  }
  try {
    const data = await api.services();
    servicesCache = data.units || [];
    const filterEl = $("#service-filter");
    renderServices(filterEl ? filterEl.value : "");
  } catch (e) {
    if (grid) {
      grid.innerHTML = `<p class="col-span-full py-8 text-center text-rose-600 dark:text-rose-300">${escapeHtml(e.message)}</p>`;
    }
  }
}

async function uploadFiles(fileList) {
  if (!api || !connectionId) return;
  const files = Array.from(fileList || []).filter(Boolean);
  if (!files.length) return;
  hideBanner();
  try {
    for (const f of files) {
      await api.uploadFile(currentPath, f);
    }
    showBanner("ok", `Uploaded ${files.length} file(s) to ${currentPath}`);
    await loadDirectory(currentPath);
  } catch (e) {
    showBanner("error", e.message || String(e));
  }
}

function openUtilitiesModal() {
  const m = $("#modal-utilities");
  if (!m) return;
  m.classList.remove("hidden");
  m.classList.add("flex", "items-center", "justify-center");
  renderUtilitiesList();
}

function closeUtilitiesModal() {
  const m = $("#modal-utilities");
  if (!m) return;
  m.classList.add("hidden");
  m.classList.remove("flex", "items-center", "justify-center");
}

function renderUtilitiesList() {
  const host = $("#utilities-list");
  if (!host) return;
  const list = loadUtilities();
  if (!list.length) {
    host.innerHTML =
      '<p class="text-sm text-slate-500 dark:text-slate-500">No shortcuts yet.</p>';
    return;
  }
  host.innerHTML = "";
  for (const u of list) {
    const row = document.createElement("div");
    row.className =
      "flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-4 py-3 dark:border-slate-700";
    row.innerHTML = `<div class="min-w-0"><div class="font-medium text-slate-800 dark:text-slate-200">${escapeHtml(u.label)}</div><div class="truncate font-mono text-xs text-slate-500">${escapeHtml(u.path)}${u.lockRoot ? " · locked" : ""}</div></div>`;
    const del = document.createElement("button");
    del.type = "button";
    del.className =
      "shrink-0 rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-300 dark:hover:bg-rose-950/40";
    del.textContent = "Remove";
    del.addEventListener("click", () => {
      saveUtilities(list.filter((x) => x.id !== u.id));
      renderUtilitiesList();
      renderUtilityTabButtons();
    });
    row.appendChild(del);
    host.appendChild(row);
  }
}

$("#connect-form")?.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const form = ev.target;
  const fd = new FormData(form);
  const host = (fd.get("host") || "").toString().trim();
  const port = parseInt((fd.get("port") || "22").toString(), 10) || 22;
  const username = (fd.get("username") || "").toString().trim();
  const password = (fd.get("password") || "").toString();
  const private_key = (fd.get("private_key") || "").toString().trim() || null;
  const passphrase = (fd.get("passphrase") || "").toString() || null;

  if (!password && !private_key) {
    showBanner("error", "Enter a password or paste a private key.");
    return;
  }

  hideBanner();
  try {
    const body = {
      mode: "ssh",
      host,
      port,
      username,
      password: password || null,
      private_key,
      passphrase: passphrase || null,
    };
    const timeoutRaw = (fd.get("connect_timeout_seconds") || "").toString().trim();
    if (timeoutRaw !== "") {
      const t = parseFloat(timeoutRaw);
      if (!Number.isNaN(t)) {
        body.connect_timeout_seconds = t;
      }
    }
    const jumpHost = (fd.get("jump_host") || "").toString().trim();
    if (jumpHost) {
      body.jump_host = jumpHost;
      body.jump_port =
        parseInt((fd.get("jump_port") || "22").toString(), 10) || 22;
      const ju = (fd.get("jump_username") || "").toString().trim();
      if (ju) {
        body.jump_username = ju;
      }
      const jp = (fd.get("jump_password") || "").toString();
      if (jp) {
        body.jump_password = jp;
      }
      const jk = (fd.get("jump_private_key") || "").toString().trim();
      if (jk) {
        body.jump_private_key = jk;
      }
      const jphrase = (fd.get("jump_passphrase") || "").toString();
      if (jphrase) {
        body.jump_passphrase = jphrase;
      }
    }
    const res = await connectSsh(body);
    disconnectTerminal();
    connectionId = res.connection_id;
    persistConnectionId(connectionId);
    api = withConnectionId(connectionId);
    setConnected(true);
    renderUtilityTabButtons();
    browseContext = { kind: "main" };
    currentPath = savedBrowsePaths.main ?? "/";
    activeTabId = "files";
    await refreshHealth();
    activateTab("files");
    showBanner("ok", "You're connected.");
  } catch (e) {
    showBanner("error", e.message || String(e));
    connectionId = null;
    api = null;
    clearPersistedConnection();
    setConnected(false);
  }
});

$("#disconnect-btn")?.addEventListener("click", async () => {
  if (!connectionId) return;
  clearPersistedConnection();
  try {
    await disconnect(connectionId);
  } catch {
    /* ignore */
  }
  connectionId = null;
  api = null;
  setConnected(false);
  activeTabId = "files";
  activateTab("files");
  hideBanner();
  $("#file-preview").textContent = "";
  $("#cron-out").textContent = "";
  $("#services-grid").innerHTML = "";
  $("#service-cat").textContent = "";
  servicesCache = [];
  renderUtilityTabButtons();
});

$("#nav-up")?.addEventListener("click", () => {
  loadDirectory(parentPath(currentPath));
});

$("#refresh-dir")?.addEventListener("click", () => {
  loadDirectory(currentPath);
});

$("#refresh-cron")?.addEventListener("click", () => {
  loadCron();
});

$("#refresh-services")?.addEventListener("click", () => {
  loadServices();
});

$("#service-filter")?.addEventListener("input", (ev) => {
  renderServices(ev.target.value);
});

$("#file-preview-mode")?.addEventListener("change", () => {
  const pre = $("#file-preview");
  const path = pre?.dataset.lastPath;
  if (path && api) {
    loadFilePreview(path);
  }
});

$("#btn-theme")?.addEventListener("click", () => {
  toggleTheme();
});

$("#btn-utilities")?.addEventListener("click", () => {
  openUtilitiesModal();
});

$("#modal-utilities-close")?.addEventListener("click", () => {
  closeUtilitiesModal();
});

$("#modal-utilities")?.addEventListener("click", (ev) => {
  if (ev.target.id === "modal-utilities") {
    closeUtilitiesModal();
  }
});

$("#utility-add-form")?.addEventListener("submit", (ev) => {
  ev.preventDefault();
  const form = ev.target;
  const fd = new FormData(form);
  const label = (fd.get("label") || "").toString().trim();
  const path = (fd.get("path") || "").toString().trim();
  const lockRoot = fd.get("lockRoot") === "on";
  if (!label || !path) return;
  const list = loadUtilities();
  list.push({
    id: crypto.randomUUID(),
    label,
    path: path.startsWith("/") ? path : `/${path}`,
    lockRoot,
  });
  saveUtilities(list);
  form.reset();
  renderUtilitiesList();
  renderUtilityTabButtons();
  if (connectionId) {
    setConnected(true);
  }
});

const uploadInput = $("#file-upload-input");
$("#btn-upload")?.addEventListener("click", () => {
  uploadInput?.click();
});

uploadInput?.addEventListener("change", () => {
  if (!uploadInput?.files?.length) return;
  void uploadFiles(uploadInput.files);
  uploadInput.value = "";
});

$("#btn-download-selected")?.addEventListener("click", async () => {
  if (!api || !selectedEntry || selectedEntry.is_dir) return;
  hideBanner();
  try {
    await api.downloadFile(selectedEntry.path);
    showBanner("ok", "Download started.");
  } catch (e) {
    showBanner("error", e.message || String(e));
  }
});

const dropzone = $("#files-dropzone");
["dragenter", "dragover", "dragleave", "drop"].forEach((evName) => {
  dropzone?.addEventListener(evName, (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
  });
});
dropzone?.addEventListener("dragover", () => {
  dropzone.classList.add(
    "border-sky-400",
    "bg-sky-50/80",
    "dark:border-sky-600",
    "dark:bg-sky-950/40",
  );
});
dropzone?.addEventListener("dragleave", () => {
  dropzone.classList.remove(
    "border-sky-400",
    "bg-sky-50/80",
    "dark:border-sky-600",
    "dark:bg-sky-950/40",
  );
});
dropzone?.addEventListener("drop", (ev) => {
  dropzone?.classList.remove(
    "border-sky-400",
    "bg-sky-50/80",
    "dark:border-sky-600",
    "dark:bg-sky-950/40",
  );
  const dt = ev.dataTransfer;
  if (!dt?.files?.length) return;
  void uploadFiles(dt.files);
});

$("#tabs")?.addEventListener("click", (ev) => {
  const btn = ev.target.closest("button.tab-btn[data-tab]");
  if (!btn || !connectionId) return;
  const name = btn.dataset.tab;
  if (!name) return;
  stashBrowsePath();
  activateTab(name);
  if (name === "cron") {
    loadCron();
  }
  if (name === "services") {
    loadServices();
  }
});

setConnected(false);
renderUtilityTabButtons();
activateTab("files");

window.addEventListener("ld-session-lost", () => {
  clearPersistedConnection();
  if (!connectionId) return;
  connectionId = null;
  api = null;
  disconnectTerminal();
  setConnected(false);
  activeTabId = "files";
  activateTab("files");
  hideBanner();
  const fp = $("#file-preview");
  if (fp) fp.textContent = "";
  $("#cron-out").textContent = "";
  $("#services-grid").innerHTML = "";
  $("#service-cat").textContent = "";
  servicesCache = [];
  renderUtilityTabButtons();
  showBanner("error", "Your session ended. Connect again to continue.");
});

void tryRestoreSession();

try {
  const t = localStorage.getItem(THEME_KEY);
  applyTheme(t !== "light");
} catch {
  applyTheme(true);
}

function hideFileContextMenu() {
  contextMenuFilePath = null;
  $("#file-context-menu")?.classList.add("hidden");
}

document.addEventListener("click", (ev) => {
  if (ev.target.closest("#file-context-menu")) return;
  hideFileContextMenu();
});

document.addEventListener(
  "keydown",
  (ev) => {
    if (ev.key === "Escape") hideFileContextMenu();
  },
  true,
);

$("#file-ctx-add-chat")?.addEventListener("click", (ev) => {
  ev.stopPropagation();
  const p = contextMenuFilePath;
  hideFileContextMenu();
  if (!p) return;
  void addRemoteFileToChat(p, 100).catch((e) => {
    showBanner("error", e.message || String(e));
  });
});

$("#sidebar-collapse-btn")?.addEventListener("click", () => {
  setSidebarCollapsed(true);
});

$("#sidebar-expand-btn")?.addEventListener("click", () => {
  setSidebarCollapsed(false);
});

initSidebar();

initServerDeskChat({
  getApi: () => api,
  notify: (type, msg) => showBanner(type, msg),
});
