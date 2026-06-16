/**
 * Crontab Page - Tailwind Dashboard UI
 * Parses crontab content and renders a structured, filterable dashboard
 */

/**
 * Parse crontab content into structured job objects
 * @param {string} content - Raw crontab content
 * @returns {Array} Array of job objects
 */
function parseCrontab(content) {
  const lines = content.split(/\r?\n/);
  const jobs = [];
  let currentGroup = "Ungrouped";

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line) continue;

    if (line.startsWith("#")) {
      const title = line.replace(/^#+\s*/, "").trim();

      if (title && !title.toLowerCase().startsWith("run ")) {
        currentGroup = title;
      }

      continue;
    }

    const match = line.match(
      /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.+)$/
    );

    if (!match) {
      jobs.push({
        group: currentGroup,
        valid: false,
        raw: rawLine,
      });
      continue;
    }

    const [, minute, hour, dayOfMonth, month, dayOfWeek, rest] = match;

    const [commandPart, ...commentParts] = rest.split(/\s+#\s*/);

    const expression = `${minute} ${hour} ${dayOfMonth} ${month} ${dayOfWeek}`;
    const command = commandPart.trim();

    jobs.push({
      group: currentGroup,
      valid: true,
      enabled: true,
      minute,
      hour,
      dayOfMonth,
      month,
      dayOfWeek,
      expression,
      command,
      comment: commentParts.join(" # ").trim(),
      usesFlock: command.includes("flock"),
      lockFile: extractLockFile(command),
      scriptPath: extractScriptPath(command),
    });
  }

  return jobs;
}

/**
 * Extract lock file path from flock command
 * @param {string} command - Command string
 * @returns {string|null} Lock file path or null
 */
function extractLockFile(command) {
  const match = command.match(/flock\s+-n\s+(\S+)/);
  return match ? match[1] : null;
}

/**
 * Extract script path from command
 * @param {string} command - Command string
 * @returns {string} Script path or full command
 */
function extractScriptPath(command) {
  const parts = command.trim().split(/\s+/);
  return parts.find((part) => part.endsWith(".sh")) || command;
}

/**
 * Get basename from path
 * @param {string} path - File path
 * @returns {string} Basename
 */
function basename(path) {
  return path.split("/").pop() || path;
}

/**
 * Escape HTML special characters
 * @param {string} value - Text to escape
 * @returns {string} Escaped HTML
 */
function escapeHtml(value) {
  if (!value) return "";
  const div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}

/**
 * Group array items by a key
 * @param {Array} items - Items to group
 * @param {string} key - Key to group by
 * @returns {Object} Grouped items
 */
function groupBy(items, key) {
  return items.reduce((acc, item) => {
    const group = item[key];
    if (!acc[group]) acc[group] = [];
    acc[group].push(item);
    return acc;
  }, {});
}

/**
 * Convert cron expression to human-readable description
 * @param {Object} job - Parsed job object
 * @returns {string} Human-readable description
 */
function describeCron(job) {
  const hour = String(job.hour).padStart(2, "0");
  const minute = String(job.minute).padStart(2, "0");
  const time = `${hour}:${minute}`;

  if (
    job.minute === "*" &&
    job.hour === "*" &&
    job.dayOfMonth === "*" &&
    job.month === "*" &&
    job.dayOfWeek === "*"
  ) {
    return "Every minute";
  }

  if (
    job.minute === "*/5" &&
    job.hour === "*" &&
    job.dayOfMonth === "*" &&
    job.month === "*" &&
    job.dayOfWeek === "*"
  ) {
    return "Every 5 minutes";
  }

  if (
    job.dayOfMonth === "*" &&
    job.month === "*" &&
    job.dayOfWeek === "1-5"
  ) {
    return `Monday to Friday at ${time}`;
  }

  if (
    job.dayOfMonth === "*" &&
    job.month === "*" &&
    job.dayOfWeek === "*"
  ) {
    return `Every day at ${time}`;
  }

  if (job.dayOfMonth === "*" && job.month === "*") {
    const dayMap = {
      "0": "Sunday",
      "1": "Monday",
      "2": "Tuesday",
      "3": "Wednesday",
      "4": "Thursday",
      "5": "Friday",
      "6": "Saturday",
    };

    if (dayMap[job.dayOfWeek]) {
      return `${dayMap[job.dayOfWeek]}s at ${time}`;
    }
  }

  return job.expression;
}

/**
 * Render mobile label
 * @param {string} label
 * @returns {string}
 */
function renderMobileLabel(label) {
  return `
    <span class="mb-1 block text-[11px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400 xl:hidden">
      ${label}
    </span>
  `;
}

/**
 * Render a single cron job row
 * @param {Object} job - Parsed job object
 * @returns {string} HTML string
 */
function renderCronRow(job) {
  if (!job.valid) {
    return `
      <div
      class="grid grid-cols-1 gap-3 items-center border-b border-slate-200 px-4 py-3 transition-colors hover:bg-slate-50 dark:border-slate-800/70 dark:hover:bg-slate-900/90 xl:grid-cols-[130px_240px_1.5fr_1.7fr_140px]"
        data-cron-row
      >
        <div>
          ${renderMobileLabel("Status")}
          <span class="mr-1 mb-1 inline-flex items-center rounded-full bg-red-100 px-[9px] py-1 text-[11px] font-bold text-red-700 dark:bg-red-500/10 dark:text-red-300">
            Invalid
          </span>
        </div>

        <div class="xl:col-span-4">
          ${renderMobileLabel("Raw Line")}
          <code class="break-words text-xs text-slate-700 dark:text-slate-200">${escapeHtml(job.raw)}</code>
        </div>
      </div>
    `;
  }

  const scriptName = basename(job.scriptPath);
  const scheduleText = describeCron(job);
  return `
    <div
      class="grid grid-cols-1 gap-[14px] items-start border-b border-slate-200 px-4 py-[14px] transition-colors hover:bg-slate-50 dark:border-slate-800/70 dark:hover:bg-slate-900/90 xl:grid-cols-[130px_240px_1.5fr_1.7fr_140px]"
      data-cron-row
    >
      <div>
        ${renderMobileLabel("Status")}

        <span class="mr-1 mb-1 inline-flex items-center rounded-full bg-emerald-100 px-[9px] py-1 text-[11px] font-bold text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
          Active
        </span>

        ${
          job.usesFlock
            ? `
              <span class="mr-1 mb-1 inline-flex items-center rounded-full bg-sky-100 px-[9px] py-1 text-[11px] font-bold text-sky-700 dark:bg-sky-500/10 dark:text-sky-300">
                Protected
              </span>
            `
            : ""
        }
      </div>

      <div>
        ${renderMobileLabel("Schedule")}

        <code class="inline-block rounded-[7px] border border-indigo-200 bg-indigo-50 px-[7px] py-1 text-xs text-indigo-700 dark:border-indigo-400/20 dark:bg-indigo-500/10 dark:text-indigo-200">
          ${escapeHtml(job.expression)}
        </code>

        <div class="mt-1.5 text-xs text-sky-700 dark:text-sky-300">
          ${escapeHtml(scheduleText)}
        </div>
      </div>

      <div class="text-[13px] leading-[1.5] text-slate-700 dark:text-slate-300">
        ${renderMobileLabel("Description")}
        ${escapeHtml(job.comment || scheduleText)}
      </div>

      <div>
        ${renderMobileLabel("Command")}

        <strong class="mb-[5px] block text-[13px] font-semibold text-slate-900 dark:text-slate-50">
          ${escapeHtml(scriptName)}
        </strong>

        <code class="block break-words text-xs text-slate-500 dark:text-slate-400" data-command-code>
          ${escapeHtml(job.command)}
        </code>

        ${
          job.lockFile
            ? `
              <small class="mt-[7px] inline-block rounded-full bg-sky-100 px-[7px] py-[3px] text-xs text-sky-700 dark:bg-sky-500/10 dark:text-sky-300">
                🔒 ${escapeHtml(basename(job.lockFile))}
              </small>
            `
            : ""
        }
      </div>

      <div class="flex gap-2">
        ${renderMobileLabel("Actions")}

        <button
          type="button"
          class="cron-action-btn h-[34px] w-[34px] cursor-pointer rounded-[9px] border border-slate-200 bg-white text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-50"
          data-action="copy"
          title="Copy command"
          aria-label="Copy command"
        >
          ⧉
        </button>

        <button
          type="button"
          class="cron-action-btn h-[34px] w-[34px] cursor-not-allowed rounded-[9px] border border-slate-200 bg-slate-100 text-slate-400 opacity-60 transition-colors dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-500"
          data-action="run"
          title="Run job unavailable"
          aria-label="Run job unavailable"
          disabled
        >
          ▶
        </button>

        <button
          type="button"
          class="cron-action-btn h-[34px] w-[34px] cursor-not-allowed rounded-[9px] border border-slate-200 bg-slate-100 text-slate-400 opacity-60 transition-colors dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-500"
          data-action="edit"
          title="Edit job unavailable"
          aria-label="Edit job unavailable"
          disabled
        >
          ✎
        </button>
      </div>
    </div>
  `;
}

/**
 * Render cron jobs grouped by section
 * @param {Array} jobs - Parsed job objects
 * @returns {string} HTML string
 */
function renderCronGroups(jobs) {
  const grouped = groupBy(jobs, "group");

  return Object.entries(grouped)
    .map(([groupName, groupJobs]) => {
      const displayName =
        groupName === "Ungrouped" ? "Scheduled Jobs" : groupName;

      const validJobs = groupJobs.filter((j) => j.valid);
      const invalidJobs = groupJobs.filter((j) => !j.valid);

      const counterText =
        invalidJobs.length > 0
          ? `${validJobs.length} valid / ${invalidJobs.length} invalid`
          : `${validJobs.length} jobs`;

      return `
        <section class="cron-group overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-950">
          <div class="flex items-center justify-between border-b border-slate-200 bg-slate-50/80 px-4 py-[14px] dark:border-slate-800 dark:bg-slate-900">
            <h3 class="m-0 text-[15px] font-semibold text-slate-900 dark:text-slate-50">
              ${escapeHtml(displayName)}
            </h3>

            <span class="rounded-full bg-sky-100 px-[9px] py-1 text-xs text-sky-700 dark:bg-sky-500/10 dark:text-sky-300">
              ${escapeHtml(counterText)}
            </span>
          </div>

          <div class="w-full">
            <div class="hidden items-center gap-3 border-b border-slate-200 px-4 py-3 text-[11px] font-bold uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400 xl:grid xl:grid-cols-[130px_240px_1.5fr_1.7fr_140px]">
              <div>Status</div>
              <div>Schedule</div>
              <div>Description</div>
              <div>Command</div>
              <div>Actions</div>
            </div>

            ${groupJobs.map(renderCronRow).join("")}
          </div>
        </section>
      `;
    })
    .join("");
}

/**
 * Render summary cards
 * @param {Array} jobs - Parsed job objects
 * @returns {string} HTML string
 */
function renderCronSummary(jobs) {
  const totalJobs = jobs.filter((j) => j.valid).length;
  const activeJobs = jobs.filter((j) => j.valid && j.enabled).length;
  const protectedJobs = jobs.filter((j) => j.valid && j.usesFlock).length;
  const invalidJobs = jobs.filter((j) => !j.valid).length;

return `
  <div class="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
    <div class="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div class="flex items-center justify-between">
        <div>
          <div class="text-xs font-medium text-slate-500 dark:text-slate-400">Total Jobs</div>
          <div class="mt-1 text-2xl font-bold text-slate-900 dark:text-slate-50">${totalJobs}</div>
        </div>
        <div class="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-800 text-sm">📊</div>
      </div>
    </div>

    <div class="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div class="flex items-center justify-between">
        <div>
          <div class="text-xs font-medium text-slate-500 dark:text-slate-400">Active Jobs</div>
          <div class="mt-1 text-2xl font-bold text-slate-900 dark:text-slate-50">${activeJobs}</div>
        </div>
        <div class="flex h-9 w-9 items-center justify-center rounded-lg bg-green-500/10 text-green-300 text-sm">✓</div>
      </div>
    </div>

    
    <div class="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div class="flex items-center justify-between">
        <div>
          <div class="text-xs font-medium text-slate-500 dark:text-slate-400">Protected</div>
          <div class="mt-1 text-2xl font-bold text-slate-900 dark:text-slate-50">${protectedJobs}</div>
        </div>
        <div class="flex h-9 w-9 items-center justify-center rounded-lg dark:bg-sky-500/10 text-sky-300 text-sm">🔒</div>
      </div>
    </div>

    ${
      invalidJobs > 0
        ? `
          <div class="rounded-xl border border-red-200 bg-red-50 px-4 py-3 shadow-sm dark:border-red-500/30 dark:bg-red-500/10">
            <div class="flex items-center justify-between">
              <div>
                <div class="text-xs font-medium text-red-700 dark:text-red-200/80">Invalid</div>
                <div class="mt-1 text-2xl font-bold text-red-800 dark:text-red-100">${invalidJobs}</div>
              </div>
              <div class="flex h-9 w-9 items-center justify-center rounded-lg bg-red-500/10 text-red-300 text-sm">⚠</div>
            </div>
          </div>
        `
        : ""
    }
  </div>
`;
}

/**
 * Render search/filter toolbar
 * @returns {string} HTML string
 */
function renderCronToolbar() {
  return `
    <div class="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
      <input
        type="search"
        class="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none placeholder:text-slate-400 focus:border-sky-500/70 focus:ring-2 focus:ring-sky-500/20 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 lg:max-w-[420px]"
        id="cron-search"
        placeholder="Search by group, schedule, command, or comment…"
        aria-label="Search cron jobs"
      />

      <div class="flex flex-wrap gap-2">
        <button
          type="button"
          class="cron-filter-btn h-9 rounded-xl border border-sky-300 bg-sky-50 px-3 text-xs font-semibold text-sky-700 transition-colors hover:bg-sky-100 hover:text-sky-800 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-200 dark:hover:bg-slate-800 dark:hover:text-slate-50"
          data-filter="all"
        >
          All Jobs
        </button>

        <button
          type="button"
          class="cron-filter-btn h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-50"
          data-filter="protected"
        >
          Protected
        </button>

        <button
          type="button"
          class="cron-filter-btn h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-50"
          data-filter="invalid"
        >
          Invalid
        </button>
      </div>
    </div>
  `;
}

/**
 * Render footer legend
 * @returns {string} HTML string
 */
function renderCronFooter() {
  return `
    <div class="mt-5 flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-500 shadow-sm dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400 lg:flex-row lg:items-center lg:justify-between">
      <div class="flex flex-wrap items-center gap-3">
        <div class="flex items-center gap-2">
          <span class="mr-1 inline-flex items-center rounded-full bg-emerald-100 px-[9px] py-1 text-[11px] font-bold text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
            Active
          </span>
          <span>Job is enabled</span>
        </div>

        <div class="flex items-center gap-2">
          <span class="mr-1 inline-flex items-center rounded-full bg-sky-100 px-[9px] py-1 text-[11px] font-bold text-sky-700 dark:bg-sky-500/10 dark:text-sky-300">
            Protected
          </span>
          <span>Uses flock, so overlapping runs are prevented</span>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-3">
        <div class="flex items-center gap-2">
          <span class="font-bold text-slate-700 dark:text-slate-300">Timezone:</span>
          <span>Europe/Athens</span>
        </div>
      </div>
    </div>
  `;
}

/**
 * Render empty state
 * @returns {string} HTML string
 */
function renderEmptyState() {
  return `
    <div class="h-full overflow-auto bg-slate-50 p-[18px] text-slate-700 dark:bg-slate-950 dark:text-slate-200">
      <div class="min-h-[240px] flex flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white px-6 py-10 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div class="text-4xl mb-3">📭</div>
        <p class="text-sm text-slate-500 dark:text-slate-400">
          No scheduled jobs for this user, or crontab is empty.
        </p>
      </div>
    </div>
  `;
}

/**
 * Render complete professional cron dashboard
 * @param {string} content - Raw crontab content
 * @param {string} containerId - Container element ID
 */
function renderCronDashboard(content, containerId = "cron-out") {
  const container = document.getElementById(containerId);
  if (!container) return;

  const jobs = parseCrontab(content);

  if (jobs.length === 0) {
    container.innerHTML = renderEmptyState();
    attachCronHeaderEvents(containerId);
    return;
  }

  const html = `
  <div class="h-full overflow-auto bg-slate-50 p-4 font-sans whitespace-normal text-slate-800 dark:bg-slate-950 dark:text-slate-100">
      ${renderCronSummary(jobs)}
      ${renderCronToolbar()}

      <div class="space-y-4" id="cron-groups">
        ${renderCronGroups(jobs)}
      </div>

      ${renderCronFooter()}
    </div>
  `;

  container.innerHTML = html;
container.classList.remove("font-mono");
container.style.whiteSpace = "normal";
container.style.fontFamily = "inherit";
  attachCronEvents(jobs, containerId);
  attachCronHeaderEvents(containerId);
}

/**
 * Attach event listeners for header buttons
 * @param {string} containerId - Container element ID
 */
function attachCronHeaderEvents(containerId = "cron-out") {
  const container = document.getElementById(containerId);
  if (!container) return;

  const editBtn = container.querySelector("#cron-edit-btn");
  if (editBtn) {
    editBtn.addEventListener("click", () => {
      if (window.editCron && typeof window.editCron === "function") {
        window.editCron();
      } else if (
        window.loadCronEditor &&
        typeof window.loadCronEditor === "function"
      ) {
        window.loadCronEditor();
      } else {
        showNotification("Edit functionality requires backend support", "info");
      }
    });
  }

  const reloadBtn = container.querySelector("#cron-reload-btn");
  if (reloadBtn) {
    reloadBtn.addEventListener("click", () => {
      if (window.loadCron && typeof window.loadCron === "function") {
        window.loadCron();
      } else {
        showNotification("Reload functionality requires backend support", "info");
      }
    });
  }
}

/**
 * Attach event listeners for dashboard interactions
 * @param {Array} jobs - Parsed job objects
 * @param {string} containerId - Container element ID
 */
function attachCronEvents(jobs, containerId = "cron-out") {
  const container = document.getElementById(containerId);
  if (!container) return;

  const searchInput = container.querySelector("#cron-search");
  let activeFilter = "all";

  if (searchInput) {
    searchInput.addEventListener("input", (e) => {
      filterCronJobs(e.target.value, activeFilter, containerId);
    });
  }

  const filterButtons = container.querySelectorAll(".cron-filter-btn");

  filterButtons.forEach((btn) => {
    btn.addEventListener("click", (e) => {
      filterButtons.forEach((button) => {
        button.className =
          "cron-filter-btn h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-50";
      });

      e.currentTarget.className =
        "cron-filter-btn h-9 rounded-xl border border-sky-300 bg-sky-50 px-3 text-xs font-semibold text-sky-700 transition-colors hover:bg-sky-100 hover:text-sky-800 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-200 dark:hover:bg-slate-800 dark:hover:text-slate-50";

      activeFilter = e.currentTarget.dataset.filter || "all";

      const searchValue = searchInput?.value || "";
      filterCronJobs(searchValue, activeFilter, containerId);
    });
  });

  const actionButtons = container.querySelectorAll(".cron-action-btn");

  actionButtons.forEach((btn) => {
    btn.addEventListener("click", (e) => {
      if (e.currentTarget.disabled) return;

      const action = e.currentTarget.dataset.action;
      const row = e.currentTarget.closest("[data-cron-row]");
      if (!row) return;

      const commandCodeEl = row.querySelector("[data-command-code]");
      const command = commandCodeEl?.textContent?.trim() || "";

      switch (action) {
        case "copy":
          copyToClipboard(command);
          break;

        case "run":
          showNotification("Run functionality requires backend support", "info");
          break;

        case "edit":
          showNotification("Edit functionality requires backend support", "info");
          break;

        default:
          break;
      }
    });
  });
}

/**
 * Filter cron jobs by search and filter type
 * @param {string} searchValue - Search query
 * @param {string} filterType - Filter type: all, protected, invalid
 * @param {string} containerId - Container element ID
 */
function filterCronJobs(searchValue, filterType, containerId = "cron-out") {
  const container = document.getElementById(containerId);
  if (!container) return;

  const rows = container.querySelectorAll("[data-cron-row]");
  const q = searchValue.toLowerCase().trim();

  rows.forEach((row) => {
    let visible = true;

    if (q) {
      const text = row.textContent.toLowerCase();
      visible = text.includes(q);
    }

    if (visible && filterType !== "all") {
      const text = row.textContent.toLowerCase();

      if (filterType === "protected") {
        visible = text.includes("protected");
      } else if (filterType === "invalid") {
        visible = text.includes("invalid");
      }
    }

    row.style.display = visible ? "" : "none";
  });

  const groups = container.querySelectorAll(".cron-group");

  groups.forEach((group) => {
    const visibleRows = Array.from(
      group.querySelectorAll("[data-cron-row]")
    ).filter((row) => row.style.display !== "none");

    group.style.display = visibleRows.length > 0 ? "" : "none";
  });
}

/**
 * Copy text to clipboard
 * @param {string} text - Text to copy
 */
function copyToClipboard(text) {
  if (!text) {
    showNotification("Nothing to copy", "info");
    return;
  }

  if (!navigator.clipboard) {
    showNotification("Clipboard API is not available", "error");
    return;
  }

  navigator.clipboard
    .writeText(text)
    .then(() => {
      showNotification("Command copied to clipboard", "success");
    })
    .catch(() => {
      showNotification("Failed to copy command", "error");
    });
}

/**
 * Show a notification
 * @param {string} message - Message to display
 * @param {string} type - Notification type: success, info, error
 */
function showNotification(message, type = "info") {
  if (window.showNotification && typeof window.showNotification === "function") {
    window.showNotification(message, type);
    return;
  }

  console.log(`[${type.toUpperCase()}] ${message}`);
}

/**
 * Expose globally
 */
window.renderCronDashboard = renderCronDashboard;
window.parseCrontab = parseCrontab;

