import { connectSsh, disconnect, withConnectionId } from "./api.js";
import {
  addRemoteFileToChat,
  addServiceUnitToChat,
  initServerDeskChat,
} from "./chat.bundle.js";
import { basicSetup } from "codemirror";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { css as cssLanguage } from "@codemirror/lang-css";
import { html as htmlLanguage } from "@codemirror/lang-html";
import { javascript as javascriptLanguage } from "@codemirror/lang-javascript";
import { json as jsonLanguage } from "@codemirror/lang-json";
import { python as pythonLanguage } from "@codemirror/lang-python";
import { oneDark } from "@codemirror/theme-one-dark";
import DOMPurify from "dompurify";
import { marked } from "marked";
import Split from "split.js";
import { TabulatorFull as Tabulator } from "tabulator-tables";
import Toastify from "toastify-js";
import {
  connectTerminal,
  disconnectTerminal,
  fitTerminal,
  refreshTerminalTheme,
} from "./terminal.bundle.js";

const STORAGE_UTILITIES = "ld-custom-utilities";
const THEME_KEY = "ld-theme";
const SESSION_CONNECTION_KEY = "ld-connection-id";
const SESSION_BROWSE_PATHS_KEY = "ld-browse-paths";

/** @type {{ path: string, is_dir: boolean } | null} */
let selectedEntry = null;
let fileTable = null;
let currentDirectoryEntries = [];
let currentFilteredEntries = [];
let fileTableState = { kind: "idle", message: "" };
let codePreviewView = null;
let previewWrapCompartment = null;
let previewWrapEnabled = false;
let lastPreviewPath = "";
let activeToasts = [];
let imageZoomState = {
  scale: 1,
  minScale: 0.5,
  maxScale: 4,
  step: 0.2,
  img: null,
};
let filesPanelSplit = null;

marked.setOptions({
  gfm: true,
  breaks: false,
});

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

function loadPersistedBrowsePaths() {
  try {
    const raw = sessionStorage.getItem(SESSION_BROWSE_PATHS_KEY);
    if (!raw) return { main: "/" };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { main: "/" };
    }
    const entries = Object.entries(parsed).filter(
      ([key, value]) => typeof key === "string" && typeof value === "string",
    );
    return {
      main: "/",
      ...Object.fromEntries(entries),
    };
  } catch {
    return { main: "/" };
  }
}

function persistBrowsePaths() {
  try {
    sessionStorage.setItem(
      SESSION_BROWSE_PATHS_KEY,
      JSON.stringify(savedBrowsePaths),
    );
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
const savedBrowsePaths = loadPersistedBrowsePaths();
/** @type {string} */
let activeTabId = "files";
const PATH_SUGGESTION_DEBOUNCE_MS = 180;
let pathInputDebounceTimer = null;
let pathSuggestionRequestId = 0;
let pathSuggestionCommitSeq = 0;
const pathBarState = {
  committedPath: "/",
  suggestions: [],
  activeIndex: -1,
  isEditing: false,
};

const $ = (sel) => document.querySelector(sel);

function destroyFilesPanelSplit() {
  if (!filesPanelSplit) return;
  filesPanelSplit.destroy();
  filesPanelSplit = null;
  $("#files-dropzone")?.removeAttribute("style");
  $("#file-viewer-div")?.removeAttribute("style");
}

function syncFilesPanelSplit() {
  const panel = $("#panel-files");
  const dropzone = $("#files-dropzone");
  const viewer = $("#file-viewer-div");
  const isDesktop = window.matchMedia("(min-width: 1024px)").matches;
  const isVisible = panel && !panel.classList.contains("hidden");

  if (!panel || !dropzone || !viewer || !isDesktop || !isVisible) {
    destroyFilesPanelSplit();
    return;
  }

  if (filesPanelSplit) return;

  filesPanelSplit = Split(["#files-dropzone", "#file-viewer-div"], {
    direction: "horizontal",
    sizes: [35,65],
    minSize: [450, 500],
    gutterSize: 12,
    cursor: "col-resize",
    elementStyle: (_dimension, size, gutterSize) => ({
      flexBasis: `calc(${size}% - ${gutterSize}px)`,
    }),
    gutterStyle: (_dimension, gutterSize) => ({
      flexBasis: `${gutterSize}px`,
    }),
  });
}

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
  persistBrowsePaths();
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
      persistBrowsePaths();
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

function normalizePath(path) {
  const raw = String(path || "").trim();
  if (!raw) {
    return browseContext.kind === "custom" ? browseContext.root : "/";
  }
  const rooted = raw.startsWith("/") ? raw : `/${raw}`;
  const normalized = rooted.replace(/\/+/g, "/").replace(/\/$/, "") || "/";
  if (browseContext.kind === "custom" && browseContext.lock) {
    if (!isPathUnderRoot(normalized, browseContext.root)) {
      return browseContext.root;
    }
  }
  return normalized;
}

function getParentPath(path) {
  return parentPath(normalizePath(path));
}

function getPathQuery(path) {
  const normalized = normalizePath(path);
  if (normalized === "/") return "";
  if (normalized.endsWith("/")) return "";
  const idx = normalized.lastIndexOf("/");
  return idx < 0 ? normalized : normalized.slice(idx + 1);
}

function updatePathNavState(path) {
  const up = $("#nav-up");
  if (!up) return;
  if (browseContext.kind === "custom" && browseContext.lock) {
    const atRoot =
      normalizePath(path).replace(/\/+$/, "") ===
      browseContext.root.replace(/\/+$/, "");
    up.disabled = atRoot;
    return;
  }
  up.disabled = normalizePath(path) === "/";
}

function hidePathSuggestions() {
  const panel = $("#files-path-suggestions");
  if (!panel) return;
  panel.classList.add("hidden");
  panel.innerHTML = "";
  pathBarState.suggestions = [];
  pathBarState.activeIndex = -1;
}

function showPathSuggestionsLoading() {
  const box = $("#files-path-suggestions");
  if (!box) return;
  pathBarState.suggestions = [];
  pathBarState.activeIndex = -1;
  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="flex items-center gap-2 px-3 py-2 text-sm text-slate-500 dark:text-slate-400">
      <span class="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-300 border-t-sky-500 dark:border-slate-600 dark:border-t-sky-400"></span>
      <span>Loading folders...</span>
    </div>
  `;
}

function showPathSuggestionsMessage(message) {
  const box = $("#files-path-suggestions");
  if (!box) return;
  pathBarState.suggestions = [];
  pathBarState.activeIndex = -1;
  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="px-3 py-2 text-sm text-slate-500 dark:text-slate-400">
      ${escapeHtml(message)}
    </div>
  `;
}

function folderSuggestionIcon() {
  return `
    <svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
      <path stroke-linecap="round" stroke-linejoin="round" d="M3.75 7.5A2.25 2.25 0 016 5.25h4.19c.398 0 .78.158 1.06.44l1.56 1.56c.28.281.663.44 1.06.44H18A2.25 2.25 0 0120.25 9.75v6.75A2.25 2.25 0 0118 18.75H6a2.25 2.25 0 01-2.25-2.25V7.5Z" />
    </svg>`;
}

function renderPathSuggestions(suggestions) {
  const panel = $("#files-path-suggestions");
  if (!panel) return;
  pathBarState.suggestions = suggestions;
  if (!suggestions.length) {
    hidePathSuggestions();
    return;
  }
  if (pathBarState.activeIndex >= suggestions.length) {
    pathBarState.activeIndex = suggestions.length - 1;
  }
  panel.innerHTML = "";
  suggestions.forEach((suggestion, index) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.pathSuggestion = suggestion.path;
    btn.className = `flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition ${
      index === pathBarState.activeIndex
        ? "bg-sky-50 text-sky-900 dark:bg-sky-950/40 dark:text-sky-100"
        : "text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
    }`;
    btn.innerHTML = `
      <span class="shrink-0 text-amber-500 dark:text-amber-400">${folderSuggestionIcon()}</span>
      <span class="min-w-0 truncate font-mono">${escapeHtml(suggestion.path)}</span>
    `;
    btn.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      void commitPathInput(suggestion.path);
    });
    panel.appendChild(btn);
  });
  panel.classList.remove("hidden");
}

async function fetchFolderSuggestions(inputPath) {
  if (!api) return [];
  const normalized = normalizePath(inputPath);
  const endsWithSlash = /\/$/.test(String(inputPath || "").trim());
  const query = endsWithSlash ? "" : getPathQuery(normalized);
  const parent = endsWithSlash ? normalized : getParentPath(normalized);
  const data = await api.listDir(parent);
  return sortDirectoryEntries(data.entries || [])
    .filter((entry) => entry.is_dir)
    .filter((entry) =>
      !query
        ? true
        : entry.name.toLowerCase().startsWith(query.toLowerCase()),
    )
    .map((entry) => ({ name: entry.name, path: entry.path }));
}

async function refreshPathSuggestions(rawPath) {
  const requestId = ++pathSuggestionRequestId;
  const normalized = normalizePath(rawPath);
  if (!rawPath.trim()) {
    hidePathSuggestions();
    return;
  }
  showPathSuggestionsLoading();
  try {
    const suggestions = await fetchFolderSuggestions(rawPath);
    if (requestId !== pathSuggestionRequestId) return;
    const deduped = suggestions.filter(
      (suggestion) => suggestion.path !== normalized || /\/$/.test(rawPath.trim()),
    );
    if (!deduped.length) {
      showPathSuggestionsMessage("No matching folders");
      return;
    }
    pathBarState.activeIndex = 0;
    renderPathSuggestions(deduped);
  } catch {
    if (requestId !== pathSuggestionRequestId) return;
    showPathSuggestionsMessage("Could not load folders");
  }
}

function schedulePathSuggestions(rawPath) {
  if (pathInputDebounceTimer) {
    clearTimeout(pathInputDebounceTimer);
  }
  pathInputDebounceTimer = setTimeout(() => {
    pathInputDebounceTimer = null;
    void refreshPathSuggestions(rawPath);
  }, PATH_SUGGESTION_DEBOUNCE_MS);
}

async function commitPathInput(nextPath) {
  const input = $("#files-path-input");
  const path = normalizePath(nextPath);
  pathSuggestionCommitSeq += 1;
  pathBarState.committedPath = path;
  pathBarState.isEditing = false;
  if (input) {
    input.value = path;
  }
  hidePathSuggestions();
  await loadDirectory(path);
}

function getCompactCrumbs(crumbs, maxVisible = 4) {
  if (crumbs.length <= maxVisible) {
    return {
      visible: crumbs,
      hidden: [],
      hasEllipsis: false,
    };
  }

  const first = crumbs[0];
  const tail = crumbs.slice(-3);
  const hidden = crumbs.slice(1, -3);

  return {
    visible: [first, { label: "...", path: null, isEllipsis: true, hidden }, ...tail],
    hidden,
    hasEllipsis: true,
  };
}

function buildPathCrumbs(normalizedPath) {
  const parts = normalizedPath.split("/").filter(Boolean);
  const rootTarget =
    browseContext.kind === "custom" && browseContext.lock
      ? browseContext.root
      : "/";
  const crumbs = [{ label: "Root", path: rootTarget, isRoot: true }];
  let acc =
    browseContext.kind === "custom" && browseContext.lock
      ? browseContext.root.replace(/\/+$/, "") || "/"
      : "";

  if (browseContext.kind === "custom" && browseContext.lock) {
    const rootParts = browseContext.root.split("/").filter(Boolean);
    const currentParts = normalizedPath.split("/").filter(Boolean);
    const relativeParts = currentParts.slice(rootParts.length);
    for (const part of relativeParts) {
      acc += `/${part}`;
      crumbs.push({ label: part, path: acc, isRoot: false });
    }
    return crumbs;
  }

  for (const part of parts) {
    acc += `/${part}`;
    crumbs.push({ label: part, path: acc, isRoot: false });
  }
  return crumbs;
}

function createBreadcrumbButton(crumb, isCurrent) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = isCurrent
    ? "inline-flex min-w-0 shrink items-center gap-1 rounded-lg bg-sky-100 px-2 py-1 text-sm font-medium text-sky-800 dark:bg-sky-950/50 dark:text-sky-200"
    : "inline-flex min-w-0 shrink items-center gap-1 rounded-lg px-2 py-1 text-sm font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100";

  if (crumb.isRoot) {
    btn.innerHTML = `
      <svg class="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" d="M3 10.5 12 3l9 7.5M4.5 9.75V20.25h15V9.75M9.75 20.25v-6h4.5v6" />
      </svg>
      <span class="truncate">${escapeHtml(crumb.label)}</span>
    `;
  } else {
    btn.textContent = crumb.label;
    btn.classList.add("max-w-[11rem]", "truncate");
  }

  btn.title = crumb.path || crumb.label;
  btn.addEventListener("click", () => loadDirectory(crumb.path));
  return btn;
}

function createEllipsisCrumb(hiddenCrumbs) {
  const details = document.createElement("details");
  details.className = "relative shrink-0";

  const summary = document.createElement("summary");
  summary.className =
    "list-none inline-flex cursor-pointer items-center rounded-lg px-2 py-1 text-sm font-medium text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100";
  summary.textContent = "...";
  summary.title = "Show hidden folders";
  details.appendChild(summary);

  const menu = document.createElement("div");
  menu.className =
    "absolute left-0 top-full z-20 mt-2 min-w-[12rem] overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg dark:border-slate-700 dark:bg-slate-900";

  hiddenCrumbs.forEach((crumb) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className =
      "block w-full px-3 py-2 text-left text-sm text-slate-700 transition hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800";
    item.textContent = crumb.label;
    item.title = crumb.path;
    item.addEventListener("click", () => {
      details.open = false;
      void loadDirectory(crumb.path);
    });
    menu.appendChild(item);
  });

  details.appendChild(menu);
  return details;
}

function renderBreadcrumbEditMode(nav, normalizedPath, prefix) {
  const wrapper = document.createElement("div");
  wrapper.className = "relative w-full";
  wrapper.innerHTML = `
    <div class="flex w-full min-w-0 items-center gap-3 overflow-hidden rounded-xl border border-slate-200 bg-white px-3 py-2 shadow-sm transition focus-within:border-sky-400 focus-within:ring-2 focus-within:ring-sky-500/10 dark:border-slate-700 dark:bg-slate-900">
      <input
        id="files-path-input"
        type="text"
        class="min-w-0 flex-1 bg-transparent font-mono text-sm text-slate-700 outline-none placeholder:text-slate-400 dark:text-slate-200 dark:placeholder:text-slate-500"
        value="${escapeHtml(normalizedPath)}"
        spellcheck="false"
        autocomplete="off"
        aria-label="Current path"
      />
      <button
        id="files-path-go"
        type="button"
        class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        title="Go to path"
        aria-label="Go to path"
      >
        <svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round" d="M5 12h14m-5.25-5.25L19 12l-5.25 5.25" />
        </svg>
      </button>
    </div>
    <div
      id="files-path-suggestions"
      class="absolute left-0 right-0 top-full z-30 mt-2 hidden overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg dark:border-slate-700 dark:bg-slate-900"
    ></div>
  `;
  nav.appendChild(wrapper);

  const input = $("#files-path-input");
  const go = $("#files-path-go");
  if (!input || !go) return;

  go.addEventListener("click", () => {
    const activeSuggestion = pathBarState.suggestions[pathBarState.activeIndex];
    void commitPathInput(activeSuggestion?.path || input.value);
  });
  input.addEventListener("focus", () => {
    schedulePathSuggestions(input.value);
  });
  input.addEventListener("input", () => {
    pathBarState.activeIndex = -1;
    schedulePathSuggestions(input.value);
  });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown") {
      if (!pathBarState.suggestions.length) return;
      ev.preventDefault();
      pathBarState.activeIndex =
        (pathBarState.activeIndex + 1) % pathBarState.suggestions.length;
      renderPathSuggestions(pathBarState.suggestions);
      return;
    }
    if (ev.key === "ArrowUp") {
      if (!pathBarState.suggestions.length) return;
      ev.preventDefault();
      pathBarState.activeIndex =
        pathBarState.activeIndex <= 0
          ? pathBarState.suggestions.length - 1
          : pathBarState.activeIndex - 1;
      renderPathSuggestions(pathBarState.suggestions);
      return;
    }
    if (ev.key === "Enter") {
      ev.preventDefault();
      const activeSuggestion = pathBarState.suggestions[pathBarState.activeIndex];
      void commitPathInput(activeSuggestion?.path || input.value);
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      pathBarState.isEditing = false;
      hidePathSuggestions();
      renderBreadcrumb(pathBarState.committedPath);
    }
  });
  input.addEventListener("blur", () => {
    const commitSeq = pathSuggestionCommitSeq;
    setTimeout(() => {
      if (commitSeq === pathSuggestionCommitSeq) {
        pathBarState.isEditing = false;
        hidePathSuggestions();
        renderBreadcrumb(pathBarState.committedPath);
      }
    }, 120);
  });
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

function showBanner(type, message) {
  const normalizedType =
    type === "ok"
      ? "success"
      : ["success", "error", "warning", "info"].includes(type)
        ? type
        : "info";
  const isError = normalizedType === "error";
  const toast = Toastify({
    text: message,
    duration: isError ? 8000 : 4000,
    gravity: "top",
    position: "right",
    close: true,
    stopOnFocus: true,
    className: `ld-toast app-toast app-toast-${normalizedType}`,
    onClick: () => toast.hideToast(),
    callback: () => {
      activeToasts = activeToasts.filter((entry) => entry !== toast);
    },
  });
  activeToasts.push(toast);
  toast.showToast();
}

function hideBanner() {
  activeToasts.forEach((toast) => toast.hideToast());
  activeToasts = [];
}

function setDownloadEnabled(on) {
  const b = $("#btn-download-selected");
  if (b) b.disabled = !on;
}

function clearFileSelection() {
  selectedEntry = null;
  setDownloadEnabled(false);
  document.querySelectorAll(".file-row-selected").forEach((row) => {
    row.classList.remove("file-row-selected", "bg-sky-50", "dark:bg-sky-950/40");
  });
  syncSelectedFileRow();
  renderEmptyPreview();
}

function setConnected(connected) {
  const session = $("#session-panel");
  const empty = $("#empty-state");
  const tabs = $("#tabs");
  const connectBtn = $("#connect-btn");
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
  if (connectBtn) {
    connectBtn.disabled = connected;
    connectBtn.classList.toggle("cursor-not-allowed", connected);
    connectBtn.classList.toggle("opacity-60", connected);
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
    updatePathNavState(currentPath);
    requestAnimationFrame(() => syncFilesPanelSplit());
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

function oldFormatBytes(n) {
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

function oldFormatMtime(ts) {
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
  const normalizedPath = normalizePath(absPath);
  pathBarState.committedPath = normalizedPath;
  const prefix =
    browseContext.kind === "custom"
      ? browseContext.label
      : "This server";

  if (pathBarState.isEditing) {
    renderBreadcrumbEditMode(nav, normalizedPath, prefix);
    return;
  }

  const crumbs = buildPathCrumbs(normalizedPath);
  const compact = getCompactCrumbs(crumbs);

  const shell = document.createElement("div");
  shell.className =
    "flex w-full min-w-0 items-center gap-3 overflow-hidden rounded-xl border border-slate-200 bg-white px-3 py-2 shadow-sm dark:border-slate-700 dark:bg-slate-900";

  const prefixEl = document.createElement("span");
  prefixEl.className =
    "shrink-0 rounded-md bg-slate-100 px-2 py-1 text-xs font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400";
  prefixEl.textContent = prefix;
  // shell.appendChild(prefixEl);

  const crumbWrap = document.createElement("div");
  crumbWrap.className = "min-w-0 flex-1 overflow-hidden";

  const crumbRow = document.createElement("div");
  crumbRow.className =
    "flex min-w-0 flex-nowrap items-center gap-1 overflow-hidden whitespace-nowrap";

  compact.visible.forEach((crumb, idx) => {
    if (idx > 0) {
      const sep = document.createElement("span");
      sep.className = "shrink-0 text-sm text-slate-300 dark:text-slate-600";
      sep.textContent = "/";
      crumbRow.appendChild(sep);
    }

    if (crumb.isEllipsis) {
      crumbRow.appendChild(createEllipsisCrumb(crumb.hidden));
      return;
    }

    const isCurrent = idx === compact.visible.length - 1;
    crumbRow.appendChild(createBreadcrumbButton(crumb, isCurrent));
  });

  crumbWrap.appendChild(crumbRow);
  shell.appendChild(crumbWrap);

  nav.appendChild(shell);
}

function escapeHtml(s) {
  const d = document.createElement("div");
  d.textContent = s;
  return d.innerHTML;
}

const LARGE_PREVIEW_BYTES = 1024 * 1024;
const TEXTUAL_EXTENSIONS = new Set([
  "py",
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "tsx",
  "html",
  "htm",
  "css",
  "scss",
  "json",
  "txt",
  "md",
  "markdown",
  "log",
  "env",
  "conf",
  "cfg",
  "ini",
  "service",
  "sh",
  "bash",
  "yml",
  "yaml",
  "toml",
  "xml",
  "csv",
]);
const CONFIG_EXTENSIONS = new Set([
  "conf",
  "cfg",
  "ini",
  "service",
  "env",
  "yml",
  "yaml",
  "toml",
  "xml",
]);

function getFileName(path) {
  return String(path || "")
    .split("/")
    .filter(Boolean)
    .pop() || path || "";
}

function basename(path) {
  return getFileName(path);
}

const FILE_ICON_IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "bmp",
]);

const FILE_ICON_KEY_BY_EXTENSION = {
  py: "py",
  js: "js",
  mjs: "js",
  cjs: "js",
  jsx: "js",
  ts: "ts",
  tsx: "ts",
  html: "html",
  htm: "html",
  css: "css",
  scss: "css",
  json: "json",
  log: "log",
  out: "log",
  err: "log",
  trace: "log",
  env: "env",
  service: "service",
  conf: "config",
  cfg: "config",
  ini: "config",
  yml: "config",
  yaml: "config",
  sh: "shell",
  bash: "shell",
  txt: "text",
  md: "md",
  markdown: "md",
  pdf: "pdf",
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
  svg: "image",
  bmp: "image",
};

const FILE_ICON_COLOR_CLASS = {
  folder:
    "bg-amber-100/90 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
  py: "bg-blue-100/90 text-blue-700 dark:bg-blue-950/45 dark:text-blue-300",
  js: "bg-yellow-100/90 text-yellow-700 dark:bg-yellow-950/45 dark:text-yellow-300",
  ts: "bg-sky-100/90 text-sky-700 dark:bg-sky-950/45 dark:text-sky-300",
  html: "bg-orange-100/90 text-orange-700 dark:bg-orange-950/45 dark:text-orange-300",
  css: "bg-indigo-100/90 text-indigo-700 dark:bg-indigo-950/45 dark:text-indigo-300",
  json:
    "bg-emerald-100/90 text-emerald-700 dark:bg-emerald-950/45 dark:text-emerald-300",
  log: "bg-cyan-100/90 text-cyan-700 dark:bg-cyan-950/45 dark:text-cyan-300",
  env: "bg-lime-100/90 text-lime-700 dark:bg-lime-950/45 dark:text-lime-300",
  service:
    "bg-cyan-100/90 text-cyan-700 dark:bg-cyan-950/45 dark:text-cyan-300",
  config:
    "bg-violet-100/90 text-violet-700 dark:bg-violet-950/45 dark:text-violet-300",
  shell:
    "bg-slate-200/90 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  text: "bg-slate-200/90 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  md: "bg-zinc-200/90 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  pdf: "bg-red-100/90 text-red-700 dark:bg-red-950/45 dark:text-red-300",
  image: "bg-teal-100/90 text-teal-700 dark:bg-teal-950/45 dark:text-teal-300",
  file: "bg-slate-200/90 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
};

function createFileIconSvg(paths) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true" class="h-[18px] w-[18px] fill-current">${paths}</svg>`;
}

const svgIcons = {
  folder: createFileIconSvg(
    `<path d="M19.5 21a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 19.5 9h-6.64l-1.5-2.25H4.5A1.5 1.5 0 0 0 3 8.25v11.25A1.5 1.5 0 0 0 4.5 21h15Z"/>`,
  ),
  py: createFileIconSvg(
    `<path d="M12 2c-3 0-5 .7-5 3.2V8h6v1H5.2C3.5 9 2 10.4 2 12.8v2.4C2 17.6 3.7 19 5.6 19H8v-3.2C8 13.8 9.6 12 12 12h5c2 0 3-1.4 3-3.2V5.2C20 2.7 15 2 12 2ZM9 4.5a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z"/><path d="M12 22c3 0 5-.7 5-3.2V16h-6v-1h7.8c1.7 0 3.2-1.4 3.2-3.8V8.8C22 6.4 20.3 5 18.4 5H16v3.2c0 2-1.6 3.8-4 3.8H7c-2 0-3 1.4-3 3.2v3.6C4 21.3 9 22 12 22Zm3-2.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"/>`,
  ),
  js: createFileIconSvg(
    `<path d="M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z"/><path d="M8.2 17.6c.4.7.9 1.1 1.8 1.1 1 0 1.6-.5 1.6-1.9V9.8h2.1v7.1c0 2.2-1.3 3.6-3.5 3.6-1.9 0-3-1-3.6-2.2l1.6-.7Zm6.6-.2c.6.9 1.3 1.3 2.4 1.3 1 0 1.6-.5 1.6-1.2 0-.9-.7-1.2-1.9-1.7l-.6-.3c-1.9-.8-3.1-1.8-3.1-3.8 0-1.9 1.4-3.3 3.7-3.3 1.6 0 2.7.5 3.5 2l-1.6 1c-.4-.8-.9-1.1-1.8-1.1-.8 0-1.4.5-1.4 1.1 0 .8.5 1.1 1.7 1.6l.6.3c2.2 1 3.4 1.9 3.4 4.1 0 2.3-1.8 3.5-4.1 3.5-2.3 0-3.8-1.1-4.5-2.5l1.5-1Z"/>`,
  ),
  ts: createFileIconSvg(
    `<path d="M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z"/><path d="M6.5 9h8v1.8h-3v9H9.5v-9h-3V9Zm9.2 8.1c.5.8 1.2 1.2 2.2 1.2.9 0 1.5-.4 1.5-1.1 0-.8-.6-1-1.7-1.5l-.6-.2c-1.7-.7-2.8-1.6-2.8-3.4 0-1.7 1.3-3 3.3-3 1.4 0 2.5.5 3.2 1.8l-1.5 1c-.4-.7-.8-1-1.6-1s-1.2.4-1.2 1c0 .7.4.9 1.5 1.4l.6.2c2 .9 3 1.7 3 3.6 0 2.1-1.6 3.2-3.8 3.2-2.1 0-3.5-1-4.1-2.3l1.5-.9Z"/>`,
  ),
  html: createFileIconSvg(
    `<path d="M4 3h16l-1.5 17L12 22l-6.5-2L4 3Z"/><path d="M8 7h8l-.2 2H10l.1 2h5.5l-.5 6-3.1.9-3.1-.9-.2-2.5h2l.1 1 1.2.3 1.2-.3.2-2.4H8.6L8 7Z"/>`,
  ),
  css: createFileIconSvg(
    `<path d="M4 3h16l-1.5 17L12 22l-6.5-2L4 3Z"/><path d="M8 7h8l-.2 2H10l.1 2h5.4l-.5 6-3 1-3-1-.2-2.4h2l.1 1 1.1.3 1.2-.3.2-2.5H8.6L8 7Z"/>`,
  ),
  json: createFileIconSvg(
    `<path d="M8 5c-2 0-3 1-3 3v1c0 1-.4 1.5-1.3 1.8v2.4C4.6 13.5 5 14 5 15v1c0 2 1 3 3 3h1v-2H8c-.7 0-1-.3-1-1v-1.3c0-1.3-.5-2.1-1.4-2.7.9-.6 1.4-1.4 1.4-2.7V8c0-.7.3-1 1-1h1V5H8Zm8 0h-1v2h1c.7 0 1 .3 1 1v1.3c0 1.3.5 2.1 1.4 2.7-.9.6-1.4 1.4-1.4 2.7V16c0 .7-.3 1-1 1h-1v2h1c2 0 3-1 3-3v-1c0-1 .4-1.5 1.3-1.8v-2.4C19.4 10.5 19 10 19 9V8c0-2-1-3-3-3Z"/>`,
  ),
  log: createFileIconSvg(
    `<path d="M6 3h9l5 5v13H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm8 1.5V9h4.5L14 4.5ZM8 12v1.6h8V12H8Zm0 3v1.6h8V15H8Zm0-6v1.6h4V9H8Z"/>`,
  ),
  env: createFileIconSvg(
    `<path d="M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm2 4v2h10V8H7Zm0 4v2h6v-2H7Zm0 4v2h8v-2H7Z"/>`,
  ),
  service: createFileIconSvg(
    `<path d="M6 4h12a2 2 0 0 1 2 2v4H4V6a2 2 0 0 1 2-2Zm-2 8h16v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-6Zm3 3v2h2v-2H7Zm4 0v2h6v-2h-6ZM7 7v1h2V7H7Zm4 0v1h6V7h-6Z"/>`,
  ),
  config: createFileIconSvg(
    `<path d="M19.4 13.5c.1-.5.1-1 .1-1.5s0-1-.1-1.5l2-1.5-2-3.4-2.4 1a8 8 0 0 0-2.6-1.5L14 2.5h-4l-.4 2.6A8 8 0 0 0 7 6.6l-2.4-1-2 3.4 2 1.5c-.1.5-.1 1-.1 1.5s0 1 .1 1.5l-2 1.5 2 3.4 2.4-1a8 8 0 0 0 2.6 1.5l.4 2.6h4l.4-2.6a8 8 0 0 0 2.6-1.5l2.4 1 2-3.4-2-1.5ZM12 15.5A3.5 3.5 0 1 1 12 8a3.5 3.5 0 0 1 0 7.5Z"/>`,
  ),
  shell: createFileIconSvg(
    `<path d="M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm3 4 3 3-3 3 1.4 1.4L12.8 12 8.4 7.6 7 9Zm6 6v2h6v-2h-6Z"/>`,
  ),
  text: createFileIconSvg(
    `<path d="M6 3h9l5 5v13H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm8 1.5V9h4.5L14 4.5ZM8 12h8v1.7H8V12Zm0 3h8v1.7H8V15Zm0-6h4v1.7H8V9Z"/>`,
  ),
  md: createFileIconSvg(
    `<path d="M3 6h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Zm3 9h2V9l2.5 3 2.5-3v6h2V9h-2.2l-2.3 2.8L8.2 9H6v6Zm11-6v3h-2l3 3.5L21 12h-2V9h-2Z"/>`,
  ),
  pdf: createFileIconSvg(
    `<path d="M6 3h9l5 5v13H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm8 1.5V9h4.5L14 4.5ZM7 17h2v-2h1c1.3 0 2.2-.8 2.2-2s-.9-2-2.2-2H7v6Zm2-3.7v-1h.8c.4 0 .6.2.6.5s-.2.5-.6.5H9Zm4 3.7h2c1.8 0 3-1.1 3-3s-1.2-3-3-3h-2v6Zm1.8-1.5v-3h.2c.7 0 1.2.5 1.2 1.5s-.5 1.5-1.2 1.5h-.2Z"/>`,
  ),
  image: createFileIconSvg(
    `<path d="M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm1 13h12l-3.5-4.5-2.7 3.2-1.9-2.3L6 17Zm10.5-6.5A1.5 1.5 0 1 0 16.5 7a1.5 1.5 0 0 0 0 3.5Z"/>`,
  ),
  file: createFileIconSvg(
    `<path d="M6 3h9l5 5v13H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm8 1.5V9h4.5L14 4.5ZM8 12h8v1.7H8V12Zm0 3h6v1.7H8V15Z"/>`,
  ),
};

function getFileExtension(value = "") {
  const fileName = getFileName(value).toLowerCase();
  if (!fileName) return "";
  if (fileName === ".env" || fileName.endsWith(".env")) return "env";
  if (fileName === ".service" || fileName.endsWith(".service")) return "service";
  const idx = fileName.lastIndexOf(".");
  if (idx <= 0 || idx === fileName.length - 1) return "";
  return fileName.slice(idx + 1);
}

function getEntryMeta(path) {
  return (
    currentDirectoryEntries.find((entry) => entry.path === path) ||
    selectedEntry ||
    null
  );
}

function getPreviewDownloadUrl(path) {
  if (!connectionId || !path) return "";
  return `/api/connections/${encodeURIComponent(connectionId)}/files/download?path=${encodeURIComponent(path)}`;
}

function getPreviewFileUrl(path) {
  if (!connectionId || !path) return "";
  return `/api/connections/${encodeURIComponent(connectionId)}/files/preview?path=${encodeURIComponent(path)}`;
}

function getFileTypeLabel(ent) {
  if (!ent) return "File";
  if (ent.is_dir) return "Folder";
  const ext = getFileExtension(ent.name || ent.path);
  if (ext === "md" || ext === "markdown") return "Markdown";
  if (ext === "log" || ext === "out" || ext === "err" || ext === "trace") {
    return "Log";
  }
  if (ext === "py") return "Python";
  if (ext === "js" || ext === "mjs" || ext === "cjs" || ext === "jsx") return "JavaScript";
  if (ext === "ts" || ext === "tsx") return "TypeScript";
  if (ext === "html" || ext === "htm") return "HTML";
  if (ext === "css" || ext === "scss") return "CSS";
  if (ext === "json") return "JSON";
  if (ext === "env") return "ENV";
  if (ext === "service") return "Service";
  if (CONFIG_EXTENSIONS.has(ext)) return "Config";
  if (ext === "sh" || ext === "bash") return "Shell";
  if (ext === "txt") return "Text";
  if (ext === "pdf") return "PDF";
  if (FILE_ICON_IMAGE_EXTENSIONS.has(ext)) return "Image";
  return "File";
}

function getFileTone(ent) {
  const type = getFileTypeLabel(ent);
  if (type === "Folder") return "folder";
  if (type === "Log") return "log";
  if (
    ["Python", "JavaScript", "TypeScript", "HTML", "CSS", "JSON"].includes(type)
  ) {
    return "code";
  }
  if (["Image", "PDF"].includes(type)) return "asset";
  if (["ENV", "Service", "Config", "Shell", "Text"].includes(type)) {
    return "config";
  }
  return "default";
}

function getFileIcon(ent) {
  const ext = getFileExtension(ent?.name || ent?.path || "");
  const iconKey = ent?.is_dir ? "folder" : FILE_ICON_KEY_BY_EXTENSION[ext] || "file";
  const colorClass = FILE_ICON_COLOR_CLASS[iconKey] || FILE_ICON_COLOR_CLASS.file;
  return `<span class="file-entry-iconbox inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${colorClass}">${svgIcons[iconKey] || svgIcons.file}</span>`;
}

function sortDirectoryEntries(entries) {
  return [...(entries || [])].sort((a, b) => {
    if (!!a.is_dir !== !!b.is_dir) return a.is_dir ? -1 : 1;
    return String(a.name || "").localeCompare(String(b.name || ""), undefined, {
      sensitivity: "base",
      numeric: true,
    });
  });
}

function isImageFile(path) {
  return FILE_ICON_IMAGE_EXTENSIONS.has(getFileExtension(path));
}

function isPdfFile(path) {
  return getFileExtension(path) === "pdf";
}

function isMarkdownFile(path) {
  const ext = getFileExtension(path);
  return ext === "md" || ext === "markdown";
}

function isLogFile(path, content = "") {
  return isLikelyLogPath(path) || isLikelyLogContent(content);
}

function isTextPreviewable(path) {
  const ext = getFileExtension(path);
  return !isImageFile(path) && !isPdfFile(path) && (!ext || TEXTUAL_EXTENSIONS.has(ext));
}

function maskEnvSecrets(content) {
  return String(content || "").replace(
    /^([A-Z0-9_]*(?:SECRET|PASSWORD|TOKEN|API_KEY|KEY|CREDENTIAL)[A-Z0-9_]*\s*=\s*)(.*)$/gim,
    (_, prefix) => `${prefix}********`,
  );
}

function formatJsonContent(content) {
  try {
    return JSON.stringify(JSON.parse(content), null, 2);
  } catch {
    return String(content || "");
  }
}

function isProbablyBinaryContent(content) {
  const text = String(content || "");
  if (!text) return false;
  const nullBytes = (text.match(/\u0000/g) || []).length;
  return nullBytes > 0;
}

function detectPreviewType(path, content, metadata = {}) {
  const ext = getFileExtension(path);
  const type = getFileTypeLabel({
    ...metadata,
    path,
    name: metadata.name || getFileName(path),
  });
  if (isImageFile(path)) {
    return { kind: "image", type };
  }
  if (isPdfFile(path)) {
    return { kind: "pdf", type };
  }
  if (isMarkdownFile(path)) {
    return { kind: "markdown", type: "Markdown", content: String(content || "") };
  }
  if (isLogFile(path, content)) {
    return { kind: "log", type: "Log", content: String(content || "") };
  }
  if (!isTextPreviewable(path) && isProbablyBinaryContent(content)) {
    return { kind: "unsupported", type: "Binary" };
  }
  if (ext === "json") {
    return {
      kind: "code",
      type,
      language: jsonLanguage(),
      content: formatJsonContent(content),
    };
  }
  if (ext === "py") {
    return { kind: "code", type, language: pythonLanguage(), content };
  }
  if (ext === "ts") {
    return {
      kind: "code",
      type,
      language: javascriptLanguage({ typescript: true }),
      content,
    };
  }
  if (["js", "mjs", "cjs"].includes(ext)) {
    return { kind: "code", type, language: javascriptLanguage(), content };
  }
  if (["html", "htm"].includes(ext)) {
    return { kind: "code", type, language: htmlLanguage(), content };
  }
  if (ext === "css") {
    return { kind: "code", type, language: cssLanguage(), content };
  }
  if (ext === "env") {
    return { kind: "code", type, language: null, content: maskEnvSecrets(content) };
  }
  if (
    ["service", "conf", "cfg", "ini", "yml", "yaml", "sh", "txt", ""].includes(
      ext,
    )
  ) {
    return { kind: "code", type, language: null, content };
  }
  if (isProbablyBinaryContent(content)) {
    return { kind: "unsupported", type: "Binary" };
  }
  return { kind: "code", type: type === "File" ? "Text" : type, language: null, content };
}

function compareNullable(a, b) {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { sensitivity: "base" });
}

function formatBytes(n) {
  if (n == null || Number.isNaN(n)) return "—";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = n;
  let index = -1;
  do {
    value /= 1024;
    index += 1;
  } while (value >= 1024 && index < units.length - 1);
  return `${value.toFixed(value >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
}

function formatMtime(ts) {
  if (ts == null) return "—";
  try {
    const value = typeof ts === "number" ? new Date(ts * 1000) : new Date(ts);
    if (Number.isNaN(value.getTime())) return "—";
    return value.toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  } catch {
    return "—";
  }
}

const LOG_LINE_RE =
  /^(?<level>[A-Z]+)\s+(?<date>\d{4}-\d{2}-\d{2})\s+(?<time>\d{2}:\d{2}:\d{2},\d{3})\s+\[(?<app>[^\]]+)\]\s+(?<module>\S+)\s+(?<pid>\d+)\s+(?<thread>\d+)\s+(?<message>.*)$/;
const SHORT_LOG_LINE_RE =
  /^(?<level>[A-Z]+)\s+(?<date>\d{4}-\d{2}-\d{2})\s+(?<time>\d{2}:\d{2}:\d{2},\d{3})\s+(?<app>\S+)\s+(?<pid>\d+)\s+(?<thread>\d+)\s+(?<message>.*)$/;
const ANSI_RE = /\u001b\[[0-9;]*m/g;
const ESCAPED_ANSI_RE = /\\x1b\[[0-9;]*m/gi;

/** @type {{
 * path: string,
 * lines: Array<{
 *   raw: string,
 *   level: string,
 *   date: string,
 *   time: string,
 *   app: string,
 *   module: string,
 *   pid: string,
 *   thread: string,
 *   message: string,
 *   isRaw: boolean,
 * }>,
 * query: string,
 * levelFilter: string,
 * showPause: boolean,
 * paused: boolean,
 * refs?: {
 *   search: HTMLInputElement | null,
 *   filter: HTMLSelectElement | null,
 *   summary: HTMLElement | null,
 *   stats: HTMLElement | null,
 *   rows: HTMLElement | null,
 *   pause: HTMLButtonElement | null,
 * }
 * } | null} */
let logViewerState = null;

function stripAnsi(text) {
  return String(text || "").replace(ANSI_RE, "").replace(ESCAPED_ANSI_RE, "");
}

function detectLevel(line) {
  const clean = stripAnsi(line).trim();
  const matched = clean.match(/^([A-Z]+)/);
  const level = matched ? matched[1] : "";
  if (["ERROR", "CRITICAL", "WARNING", "INFO", "DEBUG"].includes(level)) {
    return level;
  }
  return "RAW";
}

function parseLogLine(line) {
  const raw = String(line ?? "");
  const clean = stripAnsi(raw);
  const match = clean.match(LOG_LINE_RE) || clean.match(SHORT_LOG_LINE_RE);
  if (!match?.groups) {
    return {
      raw,
      level: detectLevel(clean),
      date: "",
      time: "",
      app: "",
      module: "",
      pid: "",
      thread: "",
      message: clean,
      isRaw: true,
    };
  }
  return {
    raw,
    level: match.groups.level,
    date: match.groups.date,
    time: match.groups.time,
    app: match.groups.app,
    module: match.groups.module || "",
    pid: match.groups.pid,
    thread: match.groups.thread,
    message: match.groups.message,
    isRaw: false,
  };
}

function isLikelyLogPath(path) {
  const p = String(path || "").toLowerCase();
  return (
    p.endsWith(".log") ||
    p.endsWith(".out") ||
    p.endsWith(".err") ||
    p.endsWith(".trace") ||
    p.includes("/log/") ||
    p.includes("/logs/")
  );
}

function isLikelyLogContent(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 30);
  if (!lines.length) return false;
  let structured = 0;
  let leveled = 0;
  for (const line of lines) {
    const parsed = parseLogLine(line);
    if (!parsed.isRaw) structured += 1;
    if (parsed.level !== "RAW") leveled += 1;
  }
  return structured >= 2 || leveled >= Math.max(3, Math.ceil(lines.length / 3));
}

function highlightMessage(message) {
  const text = String(message || "");
  const tokenRe =
    /\b(?:invoice|hotel_id|rows)=[^\s,]+|\breturned \d+ records\b|PDF file not found\b|\buser\s+[A-Za-z0-9_.@-]+\b/gi;
  let out = "";
  let lastIndex = 0;
  for (const match of text.matchAll(tokenRe)) {
    const index = match.index ?? 0;
    out += escapeHtml(text.slice(lastIndex, index));
    out += `<span class="log-chip">${escapeHtml(match[0])}</span>`;
    lastIndex = index + match[0].length;
  }
  out += escapeHtml(text.slice(lastIndex));
  return out;
}

function logLevelTheme(level, isRaw) {
  if (isRaw || level === "RAW") {
    return {
      row: "border-slate-300/80 bg-slate-100/65 dark:border-slate-800 dark:bg-slate-900/45",
      badge:
        "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
    };
  }
  if (level === "ERROR" || level === "CRITICAL") {
    return {
      row: "border-rose-400/70 bg-rose-50/80 dark:border-rose-900 dark:bg-rose-950/28",
      badge:
        "bg-rose-100 text-rose-800 dark:bg-rose-950/75 dark:text-rose-200",
    };
  }
  if (level === "WARNING") {
    return {
      row: "border-amber-400/70 bg-amber-50/75 dark:border-amber-900 dark:bg-amber-950/22",
      badge:
        "bg-amber-100 text-amber-800 dark:bg-amber-950/75 dark:text-amber-200",
    };
  }
  if (level === "INFO") {
    return {
      row: "border-sky-400/60 bg-sky-50/70 dark:border-sky-900 dark:bg-sky-950/24",
      badge: "bg-sky-100 text-sky-800 dark:bg-sky-950/75 dark:text-sky-200",
    };
  }
  return {
    row: "border-slate-400/60 bg-slate-100/70 dark:border-slate-700 dark:bg-slate-900/55",
    badge: "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  };
}

function renderLogRow(log, index) {
  const theme = logLevelTheme(log.level, log.isRaw);
  const messageHtml = highlightMessage(log.message);
  const timestampLabel = [log.date, log.time].filter(Boolean).join(" ") || "--";
  const appLabel = log.app || "raw";
  const moduleLabel = log.module || "--";
  const levelLabel = log.isRaw ? "RAW" : log.level;
  return `
    <div class="grid grid-cols-[3rem_5.5rem_11rem_minmax(8rem,1fr)_minmax(8rem,1fr)_minmax(16rem,3fr)] gap-3 border-l-4 px-4 py-3 ${theme.row}">
      <div class="text-right font-mono text-[11px] text-slate-500 dark:text-slate-500">${index + 1}</div>
      <div><span class="inline-flex min-w-[4.5rem] items-center justify-center rounded-full px-2 py-1 text-[10px] font-bold uppercase tracking-[0.08em] ${theme.badge}">${escapeHtml(levelLabel)}</span></div>
      <div class="font-mono text-[11px] text-slate-600 dark:text-slate-400">${escapeHtml(timestampLabel)}</div>
      <div class="truncate font-mono text-[11px] text-slate-700 dark:text-slate-300" title="${escapeHtml(appLabel)}">${escapeHtml(appLabel)}</div>
      <div class="truncate font-mono text-[11px] text-slate-600 dark:text-slate-400" title="${escapeHtml(moduleLabel)}">${escapeHtml(moduleLabel)}</div>
      <div class="min-w-0 text-[12px] leading-6 text-slate-800 dark:text-slate-100">${messageHtml || '<span class="text-slate-400 dark:text-slate-500">(empty)</span>'}</div>
    </div>`;
}

function updateLogStats(filteredLines) {
  if (!logViewerState?.refs) return;
  const total = logViewerState.lines.length;
  const visible = filteredLines.length;
  const counts = {
    ERROR: 0,
    WARNING: 0,
    INFO: 0,
    DEBUG: 0,
  };
  for (const line of logViewerState.lines) {
    if (counts[line.level] != null) counts[line.level] += 1;
  }
  if (logViewerState.refs.summary) {
    logViewerState.refs.summary.textContent = `${visible} visible / ${total} total`;
  }
  if (logViewerState.refs.stats) {
    logViewerState.refs.stats.innerHTML = `
      <span class="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700 dark:border-rose-900 dark:bg-rose-950/35 dark:text-rose-200">Errors <strong>${counts.ERROR}</strong></span>
      <span class="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-700 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">Warnings <strong>${counts.WARNING}</strong></span>
      <span class="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-semibold text-sky-700 dark:border-sky-900 dark:bg-sky-950/35 dark:text-sky-200">Info <strong>${counts.INFO}</strong></span>
      <span class="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">Debug <strong>${counts.DEBUG}</strong></span>`;
  }
}

function getFilteredLogs() {
  if (!logViewerState) return [];
  const q = logViewerState.query.trim().toLowerCase();
  const levelFilter = logViewerState.levelFilter;
  return logViewerState.lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => {
      const normalizedLevel = line.isRaw ? "raw" : line.level.toLowerCase();
      if (levelFilter !== "all" && normalizedLevel !== levelFilter) return false;
      if (!q) return true;
      const haystack = [
        line.level,
        line.date,
        line.time,
        line.app,
        line.module,
        line.message,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
}

function renderLogs() {
  if (!logViewerState?.refs?.rows) return;
  const filtered = getFilteredLogs();
  updateLogStats(filtered);
  if (!filtered.length) {
    logViewerState.refs.rows.innerHTML =
      '<div class="px-4 py-10 text-center text-sm text-slate-500 dark:text-slate-500">No log lines match the current filters.</div>';
    return;
  }
  logViewerState.refs.rows.innerHTML = filtered
    .map(({ line, index }) => renderLogRow(line, index))
    .join("");
}

function bindLogViewerEvents() {
  if (!logViewerState?.refs) return;
  logViewerState.refs.search?.addEventListener("input", (ev) => {
    logViewerState.query = ev.target.value || "";
    renderLogs();
  });
  logViewerState.refs.filter?.addEventListener("change", (ev) => {
    logViewerState.levelFilter = ev.target.value || "all";
    renderLogs();
  });
  logViewerState.refs.pause?.addEventListener("click", () => {
    if (!logViewerState) return;
    logViewerState.paused = !logViewerState.paused;
    if (logViewerState.refs?.pause) {
      logViewerState.refs.pause.textContent = logViewerState.paused
        ? "Resume"
        : "Pause";
    }
  });
}

function renderLogViewer(path, text, meta = {}) {
  const rawLines = String(text || "").split(/\r?\n/);
  if (rawLines.length > 1 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }
  const lines = rawLines.map(parseLogLine);
  const body = createPreviewShell({
    kind: "log",
    path,
    type: "Log",
    size: meta.size,
    notes: meta.notes || [
      {
        message:
          meta.previewMode === "tail"
            ? "Showing end of file for log context."
            : "Showing start of file.",
      },
    ],
  });
  if (!body) return;
  logViewerState = {
    path,
    lines,
    query: "",
    levelFilter: "all",
    showPause: !!meta.streaming,
    paused: false,
  };
  body.innerHTML = `
    <section class="flex h-full min-h-0 flex-col">
      <div class="border-b border-slate-200/80 px-4 py-3 dark:border-slate-800">
        <div class="flex flex-wrap items-center gap-3">
        <div
            id="log-stats"
            class="flex flex-wrap items-center gap-2 lg:ml-auto lg:justify-end"
          ></div>
          <div class="flex min-w-[18rem] flex-1 flex-wrap items-center gap-2">
            <input
              id="log-search"
              type="search"
              placeholder="Search logs..."
              class="min-w-[14rem] flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 shadow-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
            <select
              id="log-level-filter"
              class="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <option value="all">All</option>
              <option value="error">Error</option>
              <option value="warning">Warning</option>
              <option value="info">Info</option>
              <option value="debug">Debug</option>
              <option value="raw">Raw</option>
            </select>
            <button
              type="button"
              id="log-clear-filters"
              class="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              Clear
            </button>
            ${
              logViewerState.showPause
                ? `<button
              type="button"
              id="log-pause-toggle"
              class="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              Pause
            </button>`
                : ""
            }
          </div>
          <span id="log-summary" class="text-[11px] font-medium text-slate-500 dark:text-slate-400"></span>
        </div>
        <div class="mt-3 overflow-x-auto rounded-xl border border-slate-200/80 bg-white/70 dark:border-slate-800 dark:bg-slate-950/45">
          <div class="grid min-w-[58rem] grid-cols-[3rem_5.5rem_11rem_minmax(8rem,1fr)_minmax(8rem,1fr)_minmax(16rem,3fr)] gap-3 px-4 py-2 text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500 dark:text-slate-400">
            <div class="text-right">#</div>
            <div>Level</div>
            <div>Date</div>
            <div>App</div>
            <div>Module</div>
            <div>Message</div>
          </div>
        </div>
      </div>
      <div id="log-rows" class="min-h-0 flex-1 overflow-auto overscroll-contain"></div>
    </section>`;
  logViewerState.refs = {
    search: $("#log-search"),
    filter: $("#log-level-filter"),
    summary: $("#log-summary"),
    stats: $("#log-stats"),
    rows: $("#log-rows"),
    pause: $("#log-pause-toggle"),
  };
  bindLogViewerEvents();
  $("#log-clear-filters")?.addEventListener("click", () => {
    if (!logViewerState?.refs) return;
    logViewerState.query = "";
    logViewerState.levelFilter = "all";
    if (logViewerState.refs.search) logViewerState.refs.search.value = "";
    if (logViewerState.refs.filter) logViewerState.refs.filter.value = "all";
    renderLogs();
  });
  renderLogs();
}

function getFileTablePlaceholderHtml() {
  const kind = fileTableState.kind || "idle";
  const titleByKind = {
    loading: fileTableState.message || "Loading files...",
    error: fileTableState.message || "Unable to load files",
    "filtered-empty": fileTableState.message || "No files match your search",
    ready: "No files in this folder",
    idle: "No files in this folder",
  };
  const subtitleByKind = {
    loading: "Fetching directory contents",
    error: "Try refreshing or choose another directory",
    "filtered-empty": "Try a different keyword or clear the filter",
    ready: "Upload files or choose another directory",
    idle: "Upload files or choose another directory",
  };
  const title = titleByKind[kind] || "No files in this folder";
  const subtitle =
    subtitleByKind[kind] || "Upload files or choose another directory";
  const spinner =
    kind === "loading"
      ? '<span class="file-table-placeholder-spinner" aria-hidden="true"></span>'
      : "";
  return `
    <div class="file-table-placeholder ${kind === "loading" ? "is-loading" : ""} ${kind === "error" ? "is-error" : ""}">
      ${spinner}
      <div class="file-table-placeholder-card">
        <p class="file-table-placeholder-title">${escapeHtml(title)}</p>
        <p class="file-table-placeholder-subtitle">${escapeHtml(subtitle)}</p>
      </div>
    </div>`;
}

function openFileContextMenu(path, event) {
  contextMenuFilePath = path;
  const menu = $("#file-context-menu");
  if (!menu) return;
  menu.classList.remove("hidden");
  menu.style.left = `${event.clientX}px`;
  menu.style.top = `${event.clientY}px`;
}

function syncSelectedFileRow() {
  const rows = document.querySelectorAll("#file-table .tabulator-row");
  rows.forEach((row) => row.classList.remove("file-row-selected"));
  if (!selectedEntry?.path) return;
  rows.forEach((row) => {
    if (row.getAttribute("data-path") === selectedEntry.path) {
      row.classList.add("file-row-selected");
    }
  });
}

function applyFileSearch() {
  const query = ($("#file-search")?.value || "").trim().toLowerCase();
  currentFilteredEntries = currentDirectoryEntries.filter((entry) => {
    if (!query) return true;
    return [entry.name, getFileTypeLabel(entry), entry.path]
      .join(" ")
      .toLowerCase()
      .includes(query);
  });
  fileTableState = {
    kind: query && !currentFilteredEntries.length ? "filtered-empty" : "ready",
    message: query ? "No files match your search" : "This folder is empty",
  };
  const pill = $("#file-count-pill");
  if (pill) {
    const total = currentDirectoryEntries.length;
    const visible = currentFilteredEntries.length;
    pill.textContent = query ? `${visible} of ${total}` : `${total} item${total === 1 ? "" : "s"}`;
  }
  renderFileTable(currentFilteredEntries);
}

function directoryAwareSorter(field, fallback = "name") {
  return (a, b, aRow, bRow) => {
    const aData = aRow.getData();
    const bData = bRow.getData();
    if (!!aData.is_dir !== !!bData.is_dir) return aData.is_dir ? -1 : 1;
    if (field === "name") {
      return String(aData.name || "").localeCompare(String(bData.name || ""), undefined, {
        sensitivity: "base",
        numeric: true,
      });
    }
    const compare = compareNullable(aData[field], bData[field]);
    if (compare !== 0) return compare;
    return String(aData[fallback] || "").localeCompare(
      String(bData[fallback] || ""),
      undefined,
      { sensitivity: "base", numeric: true },
    );
  };
}

function initializeFileTable() {
  const tableEl = $("#file-table");
  if (!tableEl || fileTable) return;
  fileTable = new Tabulator(tableEl, {
    layout: "fitColumns",
    height: "100%",
    placeholder: getFileTablePlaceholderHtml(),
    initialSort: [{ column: "name", dir: "asc" }],
    selectableRows: false,
    headerSortTristate: false,
    rowHeight: 48,
    columnDefaults: {
      vertAlign: "middle",
      headerHozAlign: "left",
      resizable: true,
    },
    columns: [
      {
        title: "Name",
        field: "name",
        minWidth: 190,
        widthGrow: 3,
        sorter: directoryAwareSorter("name"),
        formatter: (cell) => {
          const ent = cell.getData();
          const subtitle = ent.is_dir
            ? `${ent.path || ""}`
            : `${getFileTypeLabel(ent)}${ent.size != null ? ` - ${formatBytes(ent.size)}` : ""}`;
          return `
            <div class="file-entry-shell">
              ${getFileIcon(ent)}
              <div class="file-entry-copy">
                <div class="file-entry-name truncate" title="${escapeHtml(ent.name)}">${escapeHtml(ent.name)}</div>
                <div class="file-entry-meta truncate" title="${escapeHtml(subtitle)}">${escapeHtml(subtitle)}</div>
              </div>
            </div>`;
        },
      },
      {
        title: "Size",
        field: "size",
        width: 112,
        hozAlign: "right",
        sorter: directoryAwareSorter("size"),
        formatter: (cell) => {
          const ent = cell.getData();
          return `<span class="file-entry-size">${ent.is_dir ? "Folder" : escapeHtml(formatBytes(ent.size))}</span>`;
        },
      },
      {
        title: "Modified",
        field: "mtime",
        minWidth: 168,
        widthGrow: 1.3,
        sorter: directoryAwareSorter("mtime"),
        formatter: (cell) =>
          `<span class="file-entry-modified">${escapeHtml(formatMtime(cell.getValue()))}</span>`,
      },
    ],
    rowFormatter: (row) => {
      const ent = row.getData();
      row.getElement().setAttribute("data-path", ent.path || "");
      if (selectedEntry?.path === ent.path && !ent.is_dir) {
        row.getElement().classList.add("file-row-selected");
      }
    },
  });

  fileTable.on("rowClick", (_event, row) => {
    const ent = row.getData();
    if (ent.is_dir) {
      void loadDirectory(ent.path);
      return;
    }
    clearFileSelection();
    selectedEntry = { ...ent, is_dir: false };
    setDownloadEnabled(true);
    syncSelectedFileRow();
    void loadFilePreview(ent.path);
  });

  fileTable.on("rowDblClick", (_event, row) => {
    const ent = row.getData();
    if (ent.is_dir) {
      void loadDirectory(ent.path);
    }
  });

  fileTable.on("rowContext", (event, row) => {
    const ent = row.getData();
    if (ent.is_dir) return;
    event.preventDefault();
    openFileContextMenu(ent.path, event);
  });

  $("#file-search")?.addEventListener("input", () => {
    applyFileSearch();
  });
}

function renderFileTable(entries) {
  initializeFileTable();
  if (!fileTable) return;
  fileTable.options.placeholder = getFileTablePlaceholderHtml();
  void fileTable.replaceData(
    entries.map((entry) => ({ ...entry, typeLabel: getFileTypeLabel(entry) })),
  );
  syncSelectedFileRow();
}

function createPreviewAction(label, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className =
    "inline-flex h-9 items-center justify-center rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-sky-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800 dark:focus:ring-sky-900/40";
  button.textContent = label;
  button.addEventListener("click", onClick);
  return button;
}

function copyPreviewPath(path) {
  return navigator.clipboard.writeText(path || "");
}

function getPreviewTypeBadgeLabel(typeLabel) {
  const normalized = String(typeLabel || "File").toLowerCase();
  if (normalized === "log") return "LOG";
  if (normalized === "pdf") return "PDF";
  if (normalized === "image") return "IMG";
  if (normalized === "markdown") return "MD";
  return "FILE";
}

function getPreviewStatusMeta(kind, notes = []) {
  if (kind === "empty") {
    return {
      label: notes.length ? notes[0].message : "No file selected",
      className:
        "bg-slate-100 text-slate-600 ring-1 ring-inset ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
      dotClassName: "bg-slate-400 dark:bg-slate-500",
    };
  }
  if (kind === "unsupported") {
    return {
      label: "Preview unavailable",
      className:
        "bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-100 dark:bg-rose-950/30 dark:text-rose-200 dark:ring-rose-900/60",
      dotClassName: "bg-rose-500 dark:bg-rose-400",
    };
  }
  const dangerNote = notes.find((note) => note.tone === "danger");
  if (dangerNote) {
    return {
      label: dangerNote.message,
      className:
        "bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-100 dark:bg-rose-950/30 dark:text-rose-200 dark:ring-rose-900/60",
      dotClassName: "bg-rose-500 dark:bg-rose-400",
    };
  }
  const warnNote = notes.find((note) => note.tone === "warn");
  if (warnNote) {
    return {
      label: warnNote.message,
      className:
        "bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-100 dark:bg-amber-950/30 dark:text-amber-200 dark:ring-amber-900/60",
      dotClassName: "bg-amber-500 dark:bg-amber-400",
    };
  }
  return {
    label: kind === "empty" ? "Loading preview..." : "Preview ready",
    className:
      "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-100 dark:bg-emerald-950/30 dark:text-emerald-200 dark:ring-emerald-900/60",
    dotClassName: "bg-emerald-500 dark:bg-emerald-400",
  };
}

function getPreviewHeaderIconMeta(path, typeLabel) {
  const entryMeta = getEntryMeta(path);
  if (entryMeta?.is_dir) {
    return {
      iconKey: "folder",
      className:
        "bg-amber-50 text-amber-600 ring-1 ring-inset ring-amber-100 dark:bg-amber-950/30 dark:text-amber-300 dark:ring-amber-900/50",
    };
  }
  const ext = getFileExtension(path);
  const normalized = String(typeLabel || "").toLowerCase();
  if (normalized === "log" || ["log", "out", "err", "trace"].includes(ext)) {
    return {
      iconKey: "log",
      className:
        "bg-sky-50 text-sky-600 ring-1 ring-inset ring-sky-100 dark:bg-sky-950/30 dark:text-sky-300 dark:ring-sky-900/50",
    };
  }
  if (normalized === "pdf" || ext === "pdf") {
    return {
      iconKey: "pdf",
      className:
        "bg-rose-50 text-rose-600 ring-1 ring-inset ring-rose-100 dark:bg-rose-950/30 dark:text-rose-300 dark:ring-rose-900/50",
    };
  }
  if (normalized === "image" || FILE_ICON_IMAGE_EXTENSIONS.has(ext)) {
    return {
      iconKey: "image",
      className:
        "bg-teal-50 text-teal-600 ring-1 ring-inset ring-teal-100 dark:bg-teal-950/30 dark:text-teal-300 dark:ring-teal-900/50",
    };
  }
  return {
    iconKey: "file",
    className:
      "bg-slate-100 text-slate-600 ring-1 ring-inset ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
  };
}

function createIconButton({
  label,
  icon,
  onClick,
  title = "",
  primary = false,
  iconOnly = false,
}) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = primary
    ? "inline-flex h-9 items-center justify-center gap-2 rounded-xl bg-sky-600 px-3 text-sm font-semibold text-white shadow-sm transition hover:bg-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-200 dark:focus:ring-sky-900/40"
    : iconOnly
      ? "inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 shadow-sm transition hover:bg-slate-50 hover:text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 dark:focus:ring-sky-900/40"
      : "inline-flex h-9 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-sky-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800 dark:focus:ring-sky-900/40";
  button.innerHTML = `${icon || ""}${iconOnly ? '<span class="sr-only"></span>' : `<span>${escapeHtml(label)}</span>`}`;
  if (iconOnly) {
    const sr = button.querySelector(".sr-only");
    if (sr) sr.textContent = label;
  }
  if (title) button.title = title;
  button.setAttribute("aria-label", label);
  button.addEventListener("click", onClick);
  return button;
}

function inferMimeType(path, typeLabel = "") {
  if (!path) return "—";
  const ext = getFileExtension(path);
  const normalized = String(typeLabel || "").toLowerCase();
  if (normalized === "folder") return "inode/directory";
  if (normalized === "python" || ext === "py") return "text/x-python";
  if (normalized === "javascript" || ["js", "mjs", "cjs", "jsx"].includes(ext)) return "text/javascript";
  if (normalized === "typescript" || ["ts", "tsx"].includes(ext)) return "text/typescript";
  if (normalized === "html" || ["html", "htm"].includes(ext)) return "text/html";
  if (normalized === "css" || ["css", "scss"].includes(ext)) return "text/css";
  if (normalized === "json" || ext === "json") return "application/json";
  if (normalized === "markdown" || ["md", "markdown"].includes(ext)) return "text/markdown";
  if (normalized === "pdf" || ext === "pdf") return "application/pdf";
  if (normalized === "image" || FILE_ICON_IMAGE_EXTENSIONS.has(ext)) return `image/${ext === "jpg" ? "jpeg" : ext || "*"}`;
  if (normalized === "log" || ["log", "out", "err", "trace"].includes(ext)) return "text/plain";
  if (["yml", "yaml"].includes(ext)) return "application/yaml";
  if (ext === "xml") return "application/xml";
  if (ext === "csv") return "text/csv";
  if (["txt", "env", "conf", "cfg", "ini", "service", "sh", "bash", "toml"].includes(ext)) return "text/plain";
  return "application/octet-stream";
}

function formatPreviewSubtitle(typeLabel, size, isDir = false) {
  const parts = [];
  if (typeLabel) {
    parts.push(isDir ? "Folder" : `${typeLabel} file`);
  }
  if (typeof size === "number" && !isDir) {
    parts.push(formatBytes(size));
  }
  return parts.join(" - ") || (isDir ? "Folder" : "File");
}

function getPreviewMeta(path, typeLabel, size, notes = []) {
  const entryMeta = getEntryMeta(path) || {};
  const resolvedType = typeLabel || getFileTypeLabel({ ...entryMeta, path });
  return {
    path: path || "—",
    typeLabel: resolvedType,
    sizeLabel:
      typeof size === "number"
        ? formatBytes(size)
        : typeof entryMeta.size === "number"
          ? formatBytes(entryMeta.size)
          : "—",
    modifiedLabel: entryMeta.mtime != null ? formatMtime(entryMeta.mtime) : "—",
    permissions: entryMeta.permissions || "—",
    owner: entryMeta.owner || "—",
    group: entryMeta.group || "—",
    mimeType: inferMimeType(path, resolvedType),
    sha256: entryMeta.sha256 || "",
    notes,
  };
}

function createCopyValueButton(value, successMessage) {
  return createIconButton({
    label: successMessage,
    iconOnly: true,
    title: successMessage,
    icon:
      '<svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8"><path stroke-linecap="round" stroke-linejoin="round" d="M8.25 7.5V6A1.5 1.5 0 0 1 9.75 4.5h8.25A1.5 1.5 0 0 1 19.5 6v8.25a1.5 1.5 0 0 1-1.5 1.5h-1.5"/><path stroke-linecap="round" stroke-linejoin="round" d="M6 9.75h8.25A1.5 1.5 0 0 1 15.75 11.25v8.25A1.5 1.5 0 0 1 14.25 21H6a1.5 1.5 0 0 1-1.5-1.5v-8.25A1.5 1.5 0 0 1 6 9.75Z"/></svg>',
    onClick: async () => {
      if (!String(value || "").trim()) return;
      try {
        await navigator.clipboard.writeText(String(value));
        showBanner("ok", successMessage);
      } catch {
        showBanner("error", "Couldn't copy to clipboard.");
      }
    },
  });
}

function createSidebarField(label, value, options = {}) {
  const row = document.createElement("div");
  row.className = "space-y-1.5";
  const dt = document.createElement("dt");
  dt.className =
    "text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-400 dark:text-slate-500";
  dt.textContent = label;
  const ddRow = document.createElement("div");
  ddRow.className = "flex items-start gap-2";
  const dd = document.createElement("dd");
  dd.className = `${options.mono ? "font-mono " : ""}min-w-0 flex-1 break-all text-sm text-slate-700 dark:text-slate-200`;
  dd.textContent = value || "—";
  ddRow.appendChild(dd);
  if (options.copyValue) {
    ddRow.appendChild(createCopyValueButton(options.copyValue, options.copyMessage || `${label} copied.`));
  }
  row.append(dt, ddRow);
  return row;
}

function createInfoSidebar(meta) {
  const aside = document.createElement("aside");
  aside.className =
    "border-t border-slate-200 bg-slate-50/70 p-5 dark:border-slate-700 dark:bg-slate-900/60 lg:border-l lg:border-t-0";
  const title = document.createElement("h3");
  title.className = "text-sm font-semibold text-slate-900 dark:text-slate-100";
  title.textContent = "Info";
  const list = document.createElement("dl");
  list.className = "mt-4 space-y-4";
  list.append(
    createSidebarField("Path", meta.path, {
      mono: true,
      copyValue: meta.path,
      copyMessage: "Path copied.",
    }),
    createSidebarField("Size", meta.sizeLabel),
    createSidebarField("Type", meta.typeLabel),
    createSidebarField("Modified", meta.modifiedLabel),
    createSidebarField("Permissions", meta.permissions, { mono: true }),
    createSidebarField("Owner", meta.owner),
    createSidebarField("Group", meta.group),
    createSidebarField("MIME type", meta.mimeType, { mono: true }),
  );
  if (meta.sha256) {
    list.appendChild(
      createSidebarField("SHA256", meta.sha256, {
        mono: true,
        copyValue: meta.sha256,
        copyMessage: "SHA256 copied.",
      }),
    );
  }
  aside.append(title, list);
  return aside;
}

function createInfoTabPanel(meta) {
  const panel = document.createElement("section");
  panel.className = "hidden h-full overflow-auto p-5";
  const card = document.createElement("div");
  card.className =
    "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-950";
  const heading = document.createElement("h3");
  heading.className = "text-sm font-semibold text-slate-900 dark:text-slate-100";
  heading.textContent = "File details";
  const list = document.createElement("dl");
  list.className = "mt-5 grid gap-4 md:grid-cols-2";
  [
    createSidebarField("Path", meta.path, {
      mono: true,
      copyValue: meta.path,
      copyMessage: "Path copied.",
    }),
    createSidebarField("Size", meta.sizeLabel),
    createSidebarField("Type", meta.typeLabel),
    createSidebarField("Modified", meta.modifiedLabel),
    createSidebarField("Permissions", meta.permissions, { mono: true }),
    createSidebarField("Owner", meta.owner),
    createSidebarField("Group", meta.group),
    createSidebarField("MIME type", meta.mimeType, { mono: true }),
    createSidebarField("SHA256", meta.sha256 || "—", {
      mono: true,
      copyValue: meta.sha256 || "",
      copyMessage: "SHA256 copied.",
    }),
  ].forEach((field) => list.appendChild(field));
  card.append(heading, list);
  panel.appendChild(card);
  return panel;
}

function createPlaceholderTabPanel(titleText, bodyText) {
  const panel = document.createElement("section");
  panel.className = "hidden h-full overflow-auto p-5";
  const card = document.createElement("div");
  card.className =
    "flex min-h-[320px] items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-slate-50 text-center dark:border-slate-700 dark:bg-slate-900";
  card.innerHTML = `
    <div class="max-w-sm px-6 py-10">
      <div class="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-slate-400 shadow-sm dark:bg-slate-800 dark:text-slate-500">
        ${svgIcons.file}
      </div>
      <h3 class="mt-4 text-sm font-semibold text-slate-900 dark:text-slate-100">${escapeHtml(titleText)}</h3>
      <p class="mt-2 text-sm text-slate-500 dark:text-slate-400">${escapeHtml(bodyText)}</p>
    </div>
  `;
  panel.appendChild(card);
  return panel;
}

function createPreviewBadge(text, className) {
  const badge = document.createElement("span");
  badge.className = `inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium ${className}`;
  badge.textContent = text;
  return badge;
}

function getPreviewModeControl() {
  const control = $("#file-preview-mode-control");
  if (!control) return null;
  control.className = "flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center";
  const label = control.querySelector("label");
  if (label) {
    label.className =
      "flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400";
  }
  const text = label?.querySelector("span");
  if (text) {
    text.className = "hidden sm:inline";
    text.textContent = "Preview mode";
  }
  const select = $("#file-preview-mode");
  if (select) {
    select.className =
      "h-9 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 shadow-sm outline-none transition hover:bg-slate-50 focus:border-sky-300 focus:ring-2 focus:ring-sky-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:focus:border-sky-500 dark:focus:ring-sky-900/40";
  }
  return control;
}

function renderPreviewHeader({
  path,
  typeLabel,
  typeClass = "config",
  size,
  kind = "code",
  notes = [],
  actions = [],
}) {
  const entryMeta = getEntryMeta(path) || {};
  const resolvedSize = typeof size === "number" ? size : entryMeta.size;
  const iconMeta = getPreviewHeaderIconMeta(path, typeLabel);
  const subtitle = formatPreviewSubtitle(typeLabel, resolvedSize, !!entryMeta.is_dir);
  const header = document.createElement("div");
  header.className =
    "shrink-0 border-b border-slate-200 px-5 py-4 dark:border-slate-700";
  const content = document.createElement("div");
  content.className =
    "flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between";
  const details = document.createElement("div");
  details.className = "min-w-0 flex-1";
  const identity = document.createElement("div");
  identity.className = "flex min-w-0 items-center gap-3";
  const iconWrap = document.createElement("div");
  iconWrap.className = `flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${iconMeta.className}`;
  iconWrap.innerHTML = svgIcons[iconMeta.iconKey] || svgIcons.file;
  const textWrap = document.createElement("div");
  textWrap.className = "min-w-0 flex-1";
  const title = document.createElement("h2");
  title.className =
    "truncate text-base font-semibold text-slate-900 dark:text-slate-50";
  title.textContent = basename(path) || "Preview";
  title.title = path || "";
  const subtitleEl = document.createElement("p");
  subtitleEl.className = "mt-0.5 truncate text-sm text-slate-500 dark:text-slate-400";
  subtitleEl.textContent = subtitle;
  subtitleEl.title = subtitle;
  textWrap.append(title, subtitleEl);
  identity.append(iconWrap, textWrap);
  details.appendChild(identity);

  const actionWrap = document.createElement("div");
  actionWrap.className = "flex flex-wrap items-center gap-2 xl:justify-end";
  actionWrap.dataset.previewActions = "1";
  const modeControl = getPreviewModeControl();
  if (modeControl) {
    actionWrap.appendChild(modeControl);
  }
  actionWrap.appendChild(
    createIconButton({
      label: "Open",
      primary: true,
      icon:
        '<svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8"><path stroke-linecap="round" stroke-linejoin="round" d="M13.5 6H19.5V12"/><path stroke-linecap="round" stroke-linejoin="round" d="M10.5 13.5 19.5 4.5"/><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 14.25v4.125A1.125 1.125 0 0 1 18.375 19.5H5.625A1.125 1.125 0 0 1 4.5 18.375V5.625A1.125 1.125 0 0 1 5.625 4.5H9.75"/></svg>',
      onClick: () => {
        if (!path) return;
        window.open(getPreviewFileUrl(path) || getPreviewDownloadUrl(path), "_blank", "noopener");
      },
    }),
  );
  actionWrap.appendChild(
    createIconButton({
      label: "Download",
      icon:
        '<svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8"><path stroke-linecap="round" stroke-linejoin="round" d="M12 3v11.25m0 0 4.5-4.5m-4.5 4.5-4.5-4.5"/><path stroke-linecap="round" stroke-linejoin="round" d="M4.5 15.75v2.625A1.125 1.125 0 0 0 5.625 19.5h12.75a1.125 1.125 0 0 0 1.125-1.125V15.75"/></svg>',
      onClick: async () => {
        if (!api || !path) return;
        try {
          await api.downloadFile(path);
          showBanner("ok", "Download started.");
        } catch (error) {
          showBanner("error", error.message || String(error));
        }
      },
    }),
  );
  const moreWrap = document.createElement("div");
  moreWrap.className = "relative";
  const menu = document.createElement("div");
  menu.className =
    "absolute right-0 top-11 z-20 hidden min-w-[11rem] rounded-2xl border border-slate-200 bg-white p-2 shadow-lg dark:border-slate-700 dark:bg-slate-900";
  menu.append(
    createPreviewAction("Copy path", async () => {
      try {
        await copyPreviewPath(path);
        showBanner("ok", "Path copied.");
      } catch {
        showBanner("error", "Couldn't copy the path.");
      }
      menu.classList.add("hidden");
    }),
    createPreviewAction("Refresh preview", () => {
      if (!path) return;
      menu.classList.add("hidden");
      void loadFilePreview(path);
    }),
  );
  moreWrap.append(
    createIconButton({
      label: "More",
      icon:
        '<svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8"><path stroke-linecap="round" stroke-linejoin="round" d="M12 6.75a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm0 6a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm0 6a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Z"/></svg>',
      onClick: (event) => {
        event.stopPropagation();
        menu.classList.toggle("hidden");
      },
    }),
    menu,
  );
  actionWrap.appendChild(moreWrap);
  actionWrap.appendChild(
    createIconButton({
      label: "Clear selection",
      title: "Clear selection",
      iconOnly: true,
      icon:
        '<svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12"/></svg>',
      onClick: () => {
        clearFileSelection();
      },
    }),
  );
  actions.forEach((action) => actionWrap.appendChild(action));
  header.addEventListener("click", (event) => {
    if (!moreWrap.contains(event.target)) {
      menu.classList.add("hidden");
    }
  });
  content.append(details, actionWrap);
  header.appendChild(content);
  return header;
}

function createPreviewShell({
  kind,
  path,
  type,
  typeClass = "config",
  size,
  notes = [],
  actions = [],
}) {
  const host = $("#file-preview");
  if (!host) return null;
  const meta = getPreviewMeta(path, type, size, notes);
  destroyCodeMirrorPreview();
  logViewerState = null;
  imageZoomState = { ...imageZoomState, scale: 1, img: null };
  host.dataset.previewKind = kind;
  host.dataset.lastPath = path || "";
  host.replaceChildren();
  host.classList.remove("overflow-y-auto");
  host.classList.add("overflow-hidden");

  const shell = document.createElement("section");
  shell.className =
    "flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900";
  shell.dataset.previewShell = "1";
  shell.appendChild(
    renderPreviewHeader({
      path,
      typeLabel: type,
      typeClass,
      size,
      kind,
      notes,
      actions,
    }),
  );
  const body = document.createElement("div");
  body.className = "min-h-0 flex-1";
  const tabs = document.createElement("div");
  tabs.className = "border-b border-slate-200 px-5 dark:border-slate-700";
  const nav = document.createElement("nav");
  nav.className = "-mb-px flex items-center gap-6 overflow-x-auto";
  const panels = {};
  const tabButtons = {};
  const setActiveTab = (tabId) => {
    Object.entries(tabButtons).forEach(([key, button]) => {
      button.className =
        key === tabId
          ? "border-b-2 border-sky-600 px-1 py-3 text-sm font-semibold text-sky-600"
          : "border-b-2 border-transparent px-1 py-3 text-sm font-medium text-slate-500 transition hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200";
    });
    Object.entries(panels).forEach(([key, panel]) => {
      panel.classList.toggle("hidden", key !== tabId);
    });
  };
  ["preview", "info", "permissions", "history"].forEach((tabId) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = tabId.charAt(0).toUpperCase() + tabId.slice(1);
    button.addEventListener("click", () => setActiveTab(tabId));
    tabButtons[tabId] = button;
    nav.appendChild(button);
  });
  tabs.appendChild(nav);
  shell.appendChild(tabs);
  const previewPanel = document.createElement("section");
  previewPanel.className = "grid h-full min-h-0";
  const previewPane = document.createElement("div");
  previewPane.className = "min-h-0 overflow-auto p-3 sm:p-5";
  const previewSurface = document.createElement("div");
  previewSurface.className =
    "relative min-h-[18rem] overflow-auto rounded-2xl border border-slate-200 bg-white shadow-sm xl:h-full xl:min-h-[420px] dark:border-slate-700 dark:bg-slate-950";
  previewPane.appendChild(previewSurface);
  previewPanel.append(previewPane);
  panels.preview = previewPanel;
  panels.info = createInfoTabPanel(meta);
  panels.permissions = createPlaceholderTabPanel(
    "Permissions",
    "Permission details are not available from the current API response yet.",
  );
  panels.history = createPlaceholderTabPanel(
    "History",
    "File activity history is not available yet in this workspace.",
  );
  Object.values(panels).forEach((panel) => body.appendChild(panel));
  shell.appendChild(body);
  host.appendChild(shell);
  setActiveTab("preview");
  return previewSurface;
}

function destroyCodeMirrorPreview() {
  if (codePreviewView) {
    codePreviewView.destroy();
    codePreviewView = null;
  }
  previewWrapCompartment = null;
  previewWrapEnabled = false;
}

function renderCodePreview({ path, content, language, type, size, notes = [] }) {
  const body = createPreviewShell({
    kind: "code",
    path,
    type,
    typeClass: "code",
    size,
    notes: [
      ...notes,
      { message: "Read-only preview. Use Ctrl/Cmd+F to search inside the file." },
    ],
    actions: [],
  });
  if (!body) return;
  previewWrapEnabled = false;
  previewWrapCompartment = new Compartment();
  const wrapButton = createPreviewAction("Wrap lines: Off", () => {
    if (!codePreviewView || !previewWrapCompartment) return;
    previewWrapEnabled = !previewWrapEnabled;
    codePreviewView.dispatch({
      effects: previewWrapCompartment.reconfigure(
        previewWrapEnabled ? EditorView.lineWrapping : [],
      ),
    });
    wrapButton.textContent = `Wrap lines: ${previewWrapEnabled ? "On" : "Off"}`;
  });
  const actionBar = body.closest('[data-preview-shell="1"]')?.querySelector('[data-preview-actions="1"]');
  if (actionBar) {
    actionBar.appendChild(wrapButton);
  }
  const editorHost = document.createElement("div");
  editorHost.className = "cm-theme-host h-full";
  const copyButton = createIconButton({
    label: "Copy contents",
    title: "Copy contents",
    iconOnly: true,
    icon:
      '<svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8"><path stroke-linecap="round" stroke-linejoin="round" d="M8.25 7.5V6A1.5 1.5 0 0 1 9.75 4.5h8.25A1.5 1.5 0 0 1 19.5 6v8.25a1.5 1.5 0 0 1-1.5 1.5h-1.5"/><path stroke-linecap="round" stroke-linejoin="round" d="M6 9.75h8.25A1.5 1.5 0 0 1 15.75 11.25v8.25A1.5 1.5 0 0 1 14.25 21H6a1.5 1.5 0 0 1-1.5-1.5v-8.25A1.5 1.5 0 0 1 6 9.75Z"/></svg>',
    onClick: async () => {
      try {
        await navigator.clipboard.writeText(String(content || ""));
        showBanner("ok", "Preview copied.");
      } catch {
        showBanner("error", "Couldn't copy the preview.");
      }
    },
  });
  const editorFrame = document.createElement("div");
  editorFrame.className = "relative h-full";
  copyButton.classList.add("absolute", "right-3", "top-3", "z-10", "backdrop-blur");
  editorFrame.append(copyButton, editorHost);
  body.appendChild(editorFrame);
  codePreviewView = new EditorView({
    state: EditorState.create({
      doc: String(content || ""),
      extensions: [
        basicSetup,
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        previewWrapCompartment.of([]),
        oneDark,
        EditorView.theme({
          "&": { height: "100%", backgroundColor: "#020617" },
          ".cm-scroller": { overflow: "auto" },
          ".cm-content": { padding: "0.9rem 0" },
        }),
        ...(language ? [language] : []),
      ],
    }),
    parent: editorHost,
  });
}

function renderPreviewUnavailable({
  path,
  type = "File",
  size,
  reason,
  tone = "warn",
}) {
  const body = createPreviewShell({
    kind: "unsupported",
    path,
    type,
    typeClass: "default",
    size,
    notes: reason ? [{ message: reason, tone }] : [],
  });
  if (!body) return;
  const empty = document.createElement("div");
  empty.className =
    "flex min-h-full flex-col items-center justify-center gap-3 px-6 py-12 text-center text-slate-500 dark:text-slate-300";
  empty.innerHTML = `
    <div class="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-slate-400 shadow-sm dark:bg-slate-800 dark:text-slate-500">${svgIcons.file}</div>
    <div class="text-sm font-semibold text-slate-900 dark:text-slate-100">Preview unavailable</div>
    <div class="max-w-lg text-sm text-slate-500 dark:text-slate-400">Download the file to view it locally.</div>
  `;
  body.appendChild(empty);
}

function renderEmptyPreview(message = "Select a file to preview.") {
  const host = $("#file-preview");
  if (!host) return;
  destroyCodeMirrorPreview();
  logViewerState = null;
  imageZoomState = { ...imageZoomState, scale: 1, img: null };
  host.dataset.previewKind = "empty";
  host.dataset.lastPath = "";
  host.replaceChildren();
  host.classList.remove("overflow-y-auto");
  host.classList.add("overflow-hidden");
  const empty = document.createElement("div");
  empty.className =
    "flex h-full min-h-[18rem] items-center justify-center rounded-2xl border border-slate-200 bg-white shadow-sm xl:min-h-[520px] dark:border-slate-700 dark:bg-slate-900";
  empty.innerHTML = `
    <div class="mx-auto max-w-md px-6 text-center">
      <div class="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500">
        ${svgIcons.file}
      </div>
      <h2 class="mt-5 text-lg font-semibold text-slate-900 dark:text-slate-100">No file selected</h2>
      <p class="mt-2 text-sm leading-6 text-slate-500 dark:text-slate-400">${escapeHtml(message)}</p>
      <div class="mt-6 rounded-2xl border border-slate-200 bg-slate-50/70 p-4 text-left shadow-sm dark:border-slate-700 dark:bg-slate-800/40">
        <div class="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
          <svg class="h-4 w-4 text-amber-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8"><path stroke-linecap="round" stroke-linejoin="round" d="M12 3.75a6.75 6.75 0 0 0-3.27 12.657c.212.117.345.34.345.582V18a.75.75 0 0 0 .75.75h4.344a.75.75 0 0 0 .75-.75v-1.01c0-.242.133-.465.345-.582A6.75 6.75 0 0 0 12 3.75Z"/><path stroke-linecap="round" stroke-linejoin="round" d="M9.75 21h4.5"/></svg>
          Tips
        </div>
        <ul class="space-y-2 text-sm text-slate-500 dark:text-slate-400">
          <li> • Click a file to preview its contents</li>
          <li> • Use the breadcrumb to navigate quickly</li>
          <li> • Upload files by dragging them to the left panel</li>
        </ul>
      </div>
    </div>
  `;
  host.appendChild(empty);
}

function applyImageZoom() {
  if (!imageZoomState.img) return;
  imageZoomState.img.style.transform = `scale(${imageZoomState.scale})`;
}

function zoomImage(delta) {
  if (!imageZoomState.img) return;
  const nextScale = Math.min(
    imageZoomState.maxScale,
    Math.max(imageZoomState.minScale, imageZoomState.scale + delta),
  );
  imageZoomState.scale = Number(nextScale.toFixed(2));
  applyImageZoom();
}

function resetImageZoom() {
  imageZoomState.scale = 1;
  applyImageZoom();
}

function fitImageToScreen() {
  resetImageZoom();
}

function renderMarkdownPreview({ path, content, metadata = {}, notes = [] }) {
  const body = createPreviewShell({
    kind: "markdown",
    path,
    type: "Markdown",
    typeClass: "markdown",
    size: metadata.size,
    notes,
    actions: [
      createPreviewAction("View raw", () => {
        window.open(getPreviewFileUrl(path), "_blank", "noopener");
      }),
    ],
  });
  if (!body) return;

  const shell = document.createElement("div");
  shell.className = "flex justify-center bg-slate-100 px-4 py-5 dark:bg-slate-900 sm:px-6";
  const article = document.createElement("article");
  article.className =
    "chat-md w-full max-w-[900px] rounded-2xl border border-slate-200 bg-white px-6 py-6 text-sm leading-7 text-slate-700 shadow-[0_14px_30px_rgba(15,23,42,0.08)] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200";
  const parsedHtml = marked.parse(String(content || ""));
  article.innerHTML = DOMPurify.sanitize(parsedHtml);
  shell.appendChild(article);
  body.appendChild(shell);
}

function renderImagePreview({ path, url, metadata = {} }) {
  const body = createPreviewShell({
    kind: "image",
    path,
    type: "Image",
    typeClass: "asset",
    size: metadata.size,
    actions: [
      createPreviewAction("Open in new tab", () => {
        window.open(url, "_blank", "noopener");
      }),
    ],
  });
  if (!body) return;
  const shell = document.createElement("div");
  shell.className = "flex min-h-full flex-col bg-slate-100 dark:bg-slate-900";
  const toolbar = document.createElement("div");
  toolbar.className =
    "flex flex-wrap gap-2 border-b border-slate-200 bg-slate-50/90 px-4 py-3 dark:border-slate-700 dark:bg-slate-800/85";
  toolbar.append(
    createPreviewAction("Zoom in", () => zoomImage(imageZoomState.step)),
    createPreviewAction("Zoom out", () => zoomImage(-imageZoomState.step)),
    createPreviewAction("Reset zoom", () => resetImageZoom()),
    createPreviewAction("Fit to screen", () => fitImageToScreen()),
  );
  shell.appendChild(toolbar);
  const frame = document.createElement("div");
  frame.className =
    "flex flex-1 items-center justify-center overflow-auto p-5";
  frame.style.backgroundColor = "#e2e8f0";
  frame.style.backgroundImage =
    "linear-gradient(45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(-45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(148,163,184,0.22) 75%), linear-gradient(-45deg, transparent 75%, rgba(148,163,184,0.22) 75%)";
  frame.style.backgroundSize = "24px 24px";
  frame.style.backgroundPosition = "0 0, 0 12px, 12px -12px, -12px 0";
  const img = document.createElement("img");
  img.src = url;
  img.alt = basename(path);
  img.className =
    "max-h-full max-w-full rounded-2xl border border-slate-300 bg-white object-contain shadow-[0_18px_40px_rgba(15,23,42,0.12)] dark:border-slate-600 dark:bg-slate-800";
  img.addEventListener("load", () => {
    imageZoomState = { ...imageZoomState, img, scale: 1 };
    applyImageZoom();
  });
  frame.appendChild(img);
  shell.appendChild(frame);
  body.appendChild(shell);
}

function renderPdfPreview({ path, url, metadata = {} }) {
  const body = createPreviewShell({
    kind: "pdf",
    path,
    type: "PDF",
    typeClass: "asset",
    size: metadata.size,
    notes: [
      { message: "PDF preview is rendered from the remote download endpoint." },
    ],
    actions: [
      createPreviewAction("Open in new tab", () => {
        window.open(url, "_blank", "noopener");
      }),
    ],
  });
  if (!body) return;
  const shell = document.createElement("div");
  shell.className = "flex h-full min-h-full flex-col bg-slate-100 dark:bg-slate-900";
  const frame = document.createElement("iframe");
  frame.className = "h-full min-h-[60vh] w-full flex-1 border-0 bg-white dark:bg-slate-800";
  frame.src = url;
  frame.title = `PDF preview for ${path}`;
  frame.loading = "eager";
  shell.append(frame);
  body.appendChild(shell);
}

async function oldLoadDirectory(path) {
  if (!api) return;
  hideBanner();
  renderBreadcrumb(path);
  currentPath = path;
  const key =
    browseContext.kind === "main" ? "main" : `c:${browseContext.id}`;
  savedBrowsePaths[key] = path;
  persistBrowsePaths();
  clearFileSelection();

  if (listEl) {
    listEl.innerHTML =
      '<tr><td colspan="3" class="px-4 py-6 text-center text-slate-500">Loading...</td></tr>';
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

function renderTextPreview(text, path) {
  if (!path && !text) {
    renderEmptyPreview();
    return;
  }
  renderCodePreview({
    path,
    content: text || "",
    language: null,
    type: "Text",
    size: getEntryMeta(path)?.size,
  });
}

async function loadDirectory(path) {
  if (!api) return;
  const normalizedPath = normalizePath(path);
  hideBanner();
  renderBreadcrumb(normalizedPath);
  currentPath = normalizedPath;
  updatePathNavState(normalizedPath);
  const key =
    browseContext.kind === "main" ? "main" : `c:${browseContext.id}`;
  savedBrowsePaths[key] = normalizedPath;
  persistBrowsePaths();
  clearFileSelection();
  fileTableState = { kind: "loading", message: "Loading files..." };
  renderFileTable([]);

  try {
    const data = await api.listDir(normalizedPath);
    currentDirectoryEntries = sortDirectoryEntries(data.entries || []);
    fileTableState = {
      kind: currentDirectoryEntries.length ? "ready" : "empty",
      message: "This folder is empty",
    };
    applyFileSearch();
  } catch (e) {
    currentDirectoryEntries = [];
    currentFilteredEntries = [];
    showBanner("error", e.message || String(e));
    fileTableState = {
      kind: "error",
      message: e.message || String(e),
    };
    renderFileTable([]);
  }
}

async function loadFilePreview(path) {
  if (!api) return;
  lastPreviewPath = path;
  const meta = getEntryMeta(path) || { path };
  const preliminaryType = detectPreviewType(path, "", meta);
  createPreviewShell({
    kind: "empty",
    path,
    type: getFileTypeLabel(meta),
    size: meta.size,
    notes: [{ message: "Loading preview..." }],
  });
  if (preliminaryType.kind === "image") {
    renderImagePreview({
      path,
      url: getPreviewFileUrl(path),
      metadata: meta,
    });
    return;
  }
  if (preliminaryType.kind === "pdf") {
    renderPdfPreview({
      path,
      url: getPreviewFileUrl(path),
      metadata: meta,
    });
    return;
  }
  const mode = getPreviewMode();
  try {
    const data = await api.readFile(path, mode);
    const preview = detectPreviewType(path, data.content, meta);
    const notes = [];
    if (typeof meta.size === "number" && meta.size > LARGE_PREVIEW_BYTES) {
      notes.push({
        tone: "warn",
        message:
          "Large file detected. Showing a partial preview to keep the browser responsive.",
      });
    }
    if (data.truncated) {
      notes.push({
        tone: "warn",
        message: "Preview is truncated by the server byte limit.",
      });
    }
    // notes.push({
    //   message:
    //     data.preview_mode === "tail"
    //       ? "Showing the end of the file."
    //       : "Showing the start of the file.",
    // });
    if (preview.kind === "markdown" && typeof meta.size === "number" && meta.size > LARGE_PREVIEW_BYTES) {
      notes.unshift({
        tone: "warn",
        message: "This Markdown file is large. Preview may be slow.",
      });
    }
    if (preview.kind === "markdown") {
      renderMarkdownPreview({
        path,
        content: preview.content,
        metadata: meta,
        notes,
      });
      return;
    }
    if (preview.kind === "log") {
      renderLogViewer(path, preview.content, {
        streaming: false,
        previewMode: data.preview_mode,
        size: meta.size,
        notes,
      });
      return;
    }
    if (preview.kind === "unsupported") {
      renderPreviewUnavailable({
        path,
        type: preview.type,
        size: meta.size,
        reason: "Preview not available for binary or unsupported content.",
      });
      return;
    }
    renderCodePreview({
      path,
      content: preview.content,
      language: preview.language,
      type: preview.type,
      size: meta.size,
      notes,
    });
  } catch (e) {
    renderPreviewUnavailable({
      path,
      type: getFileTypeLabel(meta),
      size: meta.size,
      reason: e.message || String(e),
      tone: "danger",
    });
  }
}

async function loadCron() {
  if (!api) return;
  const pre = $("#cron-out");
  if (pre) pre.textContent = "Loading...";
  try {
    const data = await api.cron();
    let out = data.stdout || "";
    if (data.stderr) {
      out += (out ? "\n" : "") + data.stderr;
    }
    if (!out.trim()) {
      out = "(No scheduled jobs for this user, or crontab is empty.)";
    }
    if (pre) {
      // Use new dashboard rendering if function is available
      if (typeof renderCronDashboard === "function") {
        renderCronDashboard(out, "cron-out");
      } else {
        // Fallback to raw text display
        pre.textContent = out;
      }
    }
  } catch (e) {
    if (pre) pre.textContent = e.message || String(e);
  }
}

/** @type {any[]} */
let servicesCache = [];
let activeServiceStatus = "all";
let selectedServiceUnit = "";

function getServiceState(u) {
  const sub = (u?.sub || "").toLowerCase();
  const active = (u?.active || "").toLowerCase();
  if (active === "active" && sub === "running") return "running";
  if (sub.includes("fail") || active === "failed") return "failed";
  if (sub.includes("dead") || sub.includes("exit") || active === "inactive") {
    return "exited";
  }
  return "other";
}

function getServiceStateLabel(u) {
  const state = getServiceState(u);
  if (state === "running") return "Running";
  if (state === "failed") return "Failed";
  if (state === "exited") return "Exited";
  return u.sub || u.active || "Unknown";
}

function updateServiceSummary() {
  const counts = servicesCache.reduce(
    (acc, unit) => {
      acc.total += 1;
      const state = getServiceState(unit);
      if (state === "running") acc.running += 1;
      if (state === "exited") acc.exited += 1;
      if (state === "failed") acc.failed += 1;
      return acc;
    },
    { total: 0, running: 0, exited: 0, failed: 0 },
  );

  const fields = [
    ["#services-total-count", counts.total],
    ["#services-running-count", counts.running],
    ["#services-exited-count", counts.exited],
    ["#services-failed-count", counts.failed],
  ];

  for (const [selector, value] of fields) {
    const el = $(selector);
    if (el) el.textContent = String(value);
  }
}

function updateServicesResultsLabel(count) {
  const label = $("#services-results-label");
  if (!label) return;
  label.textContent = `${count} service${count === 1 ? "" : "s"}`;
}

function updateServiceFilterChips() {
  document
    .querySelectorAll("#service-status-filters [data-service-status]")
    .forEach((btn) => {
      const active = btn.dataset.serviceStatus === activeServiceStatus;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
}

function setInspectorTitle(unit = "") {
  const title = $("#service-inspector-title");
  if (!title) return;
  title.textContent = unit || "Select a service";
}

function setServiceInspectorContent(content, unit = selectedServiceUnit) {
  const cat = $("#service-cat");
  if (!cat) return;
  if (unit) selectedServiceUnit = unit;
  setInspectorTitle(unit);
  cat.textContent = content;
}

function serviceBadgeClasses(u) {
  const state = getServiceState(u);
  if (state === "running") {
    return "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200";
  }
  if (state === "failed") {
    return "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200";
  }
  if (state === "exited") {
    return "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-200";
  }
  return "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200";
}

function renderServices(filter) {
  const grid = $("#services-grid");
  if (!grid) return;

  const q = (filter || "").toLowerCase().trim();
  grid.innerHTML = "";
  const rows = servicesCache.filter((u) => {
    const statusMatch =
      activeServiceStatus === "all" || getServiceState(u) === activeServiceStatus;
    if (!statusMatch) return false;
    if (!q) return true;
    return (
      u.unit.toLowerCase().includes(q) ||
      (u.description || "").toLowerCase().includes(q)
    );
  });

  updateServiceSummary();
  updateServiceFilterChips();
  updateServicesResultsLabel(rows.length);

  if (!rows.length) {
    grid.innerHTML = `
      <div class="col-span-full flex min-h-[18rem] flex-col items-center justify-center rounded-3xl border border-dashed border-slate-300/80 bg-slate-50/80 px-6 py-10 text-center dark:border-slate-700 dark:bg-slate-900/60">
        <div class="mb-4 inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-200/80 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
          <svg class="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8">
            <path stroke-linecap="round" stroke-linejoin="round" d="m21 21-4.35-4.35m1.85-5.4a7.25 7.25 0 11-14.5 0 7.25 7.25 0 0114.5 0z" />
          </svg>
        </div>
        <p class="text-sm font-semibold text-slate-700 dark:text-slate-200">No services match the current filter</p>
        <p class="mt-2 max-w-md text-sm text-slate-500 dark:text-slate-400">Try a broader search or switch the status chips to inspect a different group of units.</p>
      </div>`;
    return;
  }

  for (const u of rows) {
    const state = getServiceState(u);
    const card = document.createElement("div");
    card.className =
      "service-card flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition dark:border-slate-800 dark:bg-slate-900/80";
    card.dataset.serviceState = state;
    if (selectedServiceUnit === u.unit) {
      card.classList.add(
        "ring-2",
        "ring-sky-500/20",
        "border-sky-300",
        "dark:border-sky-700",
      );
    }
    const badge = serviceBadgeClasses(u);
    card.innerHTML = `
      <div class="flex items-start justify-between gap-3">
        <div class="flex min-w-0 items-start gap-3">
          <span class="service-status-dot mt-1.5 shrink-0" aria-hidden="true"></span>
          <div class="min-w-0">
            <p class="truncate font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">${escapeHtml(u.unit)}</p>
            <p class="mt-1 line-clamp-2 text-xs leading-relaxed text-slate-500 dark:text-slate-400">${escapeHtml(u.description || "-")}</p>
          </div>
        </div>
        <span class="shrink-0 rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${badge}">${escapeHtml(getServiceStateLabel(u))}</span>
      </div>
      <div class="flex flex-wrap gap-2 text-[11px] text-slate-500 dark:text-slate-400">
        <span class="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 dark:border-slate-700 dark:bg-slate-950/70">Load: <strong class="ml-1 text-slate-700 dark:text-slate-300">${escapeHtml(u.load || "-")}</strong></span>
        <span class="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 dark:border-slate-700 dark:bg-slate-950/70">Active: <strong class="ml-1 text-slate-700 dark:text-slate-300">${escapeHtml(u.active || "-")}</strong></span>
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
      if (!api) return;
      selectedServiceUnit = u.unit;
      renderServices(q);
      setServiceInspectorContent("Loading...", u.unit);
      try {
        const data = await api.serviceCat(u.unit);
        let t = data.stdout || "";
        if (data.stderr) t += "\n" + data.stderr;
        if (data.exit_code != null && data.exit_code !== 0) {
          t += `\n(exit ${data.exit_code})`;
        }
        setServiceInspectorContent(t || "(empty)", u.unit);
      } catch (e) {
        setServiceInspectorContent(e.message || String(e), u.unit);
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
  const refreshBtn = $("#refresh-services");
  if (grid) {
    grid.innerHTML = `
      <div class="col-span-full flex min-h-[18rem] flex-col items-center justify-center rounded-3xl border border-dashed border-slate-300/80 bg-slate-50/80 px-6 py-10 text-center dark:border-slate-700 dark:bg-slate-900/60">
        <span class="mb-4 h-10 w-10 animate-spin rounded-full border-2 border-slate-300 border-t-sky-500 dark:border-slate-700 dark:border-t-sky-400"></span>
        <p class="text-sm font-semibold text-slate-700 dark:text-slate-200">Loading services...</p>
        <p class="mt-2 text-sm text-slate-500 dark:text-slate-400">Refreshing the current systemd unit list from the connected host.</p>
      </div>`;
  }
  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.classList.add("opacity-70");
  }
  try {
    const data = await api.services();
    servicesCache = data.units || [];
    updateServiceSummary();
    const filterEl = $("#service-filter");
    renderServices(filterEl ? filterEl.value : "");
  } catch (e) {
    if (grid) {
      grid.innerHTML = `
        <div class="col-span-full flex min-h-[18rem] flex-col items-center justify-center rounded-3xl border border-rose-200 bg-rose-50/80 px-6 py-10 text-center dark:border-rose-900/50 dark:bg-rose-950/20">
          <div class="mb-4 inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-100 text-rose-600 dark:bg-rose-950/60 dark:text-rose-300">
            <svg class="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 6h.008v.008H12V18z" />
            </svg>
          </div>
          <p class="text-sm font-semibold text-rose-700 dark:text-rose-200">Could not load services</p>
          <p class="mt-2 max-w-md text-sm text-rose-600/80 dark:text-rose-300/80">${escapeHtml(e.message)}</p>
        </div>`;
    }
  } finally {
    if (refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.classList.remove("opacity-70");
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

async function openCronFileModal() {
  if (!api) {
    showBanner("error", "Connect to a server before opening the crontab.");
    return;
  }
  const modal = $("#modal-cron-file");
  const content = $("#cron-file-content");
  if (!modal || !content) return;

  modal.classList.remove("hidden");
  modal.classList.add("flex", "items-center", "justify-center");
  content.textContent = "Loading...";

  try {
    const data = await api.cron();
    let out = data.stdout || "";
    if (data.stderr) {
      out += (out ? "\n" : "") + data.stderr;
    }
    content.textContent =
      out.trim() || "(No scheduled jobs for this user, or crontab is empty.)";
  } catch (e) {
    content.textContent = e.message || String(e);
  }
}

function closeCronFileModal() {
  const modal = $("#modal-cron-file");
  if (!modal) return;
  modal.classList.add("hidden");
  modal.classList.remove("flex", "items-center", "justify-center");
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
  if (connectionId) {
    return;
  }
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
  renderTextPreview("", "");
  $("#cron-out").textContent = "";
  $("#services-grid").innerHTML = "";
  servicesCache = [];
  activeServiceStatus = "all";
  selectedServiceUnit = "";
  updateServiceFilterChips();
  updateServiceSummary();
  updateServicesResultsLabel(0);
  setServiceInspectorContent(
    'Select a service and click "View unit file" to inspect the loaded unit configuration.',
    "",
  );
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

$("#open-cron-file")?.addEventListener("click", () => {
  openCronFileModal();
});

$("#refresh-services")?.addEventListener("click", () => {
  loadServices();
});

$("#service-filter")?.addEventListener("input", (ev) => {
  renderServices(ev.target.value);
});

$("#service-status-filters")?.addEventListener("click", (ev) => {
  const btn = ev.target.closest("[data-service-status]");
  if (!btn) return;
  activeServiceStatus = btn.dataset.serviceStatus || "all";
  const filterEl = $("#service-filter");
  renderServices(filterEl ? filterEl.value : "");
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

$("#modal-cron-file-close")?.addEventListener("click", () => {
  closeCronFileModal();
});

$("#modal-cron-file")?.addEventListener("click", (ev) => {
  if (ev.target.id === "modal-cron-file") {
    closeCronFileModal();
  }
});

$("#modal-cron-file-copy")?.addEventListener("click", async () => {
  const text = $("#cron-file-content")?.textContent || "";
  try {
    await navigator.clipboard.writeText(text);
    showBanner("ok", "Crontab copied.");
  } catch {
    showBanner("error", "Couldn't copy the crontab.");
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

window.addEventListener("resize", syncFilesPanelSplit);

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
  if (fp) renderTextPreview("", "");
  $("#cron-out").textContent = "";
  $("#services-grid").innerHTML = "";
  servicesCache = [];
  activeServiceStatus = "all";
  selectedServiceUnit = "";
  updateServiceFilterChips();
  updateServiceSummary();
  updateServicesResultsLabel(0);
  setServiceInspectorContent(
    'Select a service and click "View unit file" to inspect the loaded unit configuration.',
    "",
  );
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
    if (ev.key !== "Escape") return;
    hideFileContextMenu();
    if (!$("#modal-cron-file")?.classList.contains("hidden")) {
      closeCronFileModal();
    }
    if (!$("#modal-utilities")?.classList.contains("hidden")) {
      closeUtilitiesModal();
    }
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
