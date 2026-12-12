// Desktop harness: shell breakpoint, command palette, shortcuts, breadcrumb,
// rail persistence and chat overflow guard. No third-party dependencies.
import {
  $, el, svgIcon, shortWs, settings, state, openSheet, closeSheet, pickChineseSessionTitle, getConfigOption
} from "./state.js";
import { newSession, loadSession, autoResizeInput, updateComposerState } from "./acp.js";
import { openSettings, openQuotaModal, openWorkspaceSidebar, openThoughtMenu, cycleThoughtLevel } from "./modals.js";
import { syncLiquidGlassTheme } from "./liquid-glass.js";
import {
  toggleSidebar, openDiffInSidebar, openArtifactInSidebar, openFileInSidebar
} from "./sidebar.js";
import { exportCurrentChatMarkdown } from "./chat.js";

const DESKTOP_MQ = window.matchMedia("(min-width: 1024px)");
const RAIL_KEY = "harness_rail_collapsed_v1";

let wasDesktop = DESKTOP_MQ.matches;
let paletteEntries = [];
let paletteActive = -1;

const sessCloseDefaultHtml = $("sessClose")?.innerHTML || "";
const btnMenuDefaultTitle = $("btnMenu")?.getAttribute("title") || "会话列表";

function shortTime(value) {
  const s = String(value || "").replace("T", " ");
  return s.length >= 16 ? s.slice(5, 16) : s;
}

function isPaletteOpen() {
  return Boolean($("palette") && !$("palette").classList.contains("hidden"));
}

function isHelpOpen() {
  return Boolean($("harnessHelp") && !$("harnessHelp").classList.contains("hidden"));
}

// ---------- Shell breakpoint & persistent rail ----------
function setRailCollapsed(collapsed) {
  document.body.classList.toggle("rail-collapsed", collapsed);
  try { localStorage.setItem(RAIL_KEY, collapsed ? "1" : "0"); } catch {}
  syncRailButtons();
}

export function toggleRail(expand) {
  if (!DESKTOP_MQ.matches) return false;
  const collapsed = typeof expand === "boolean"
    ? !expand
    : !document.body.classList.contains("rail-collapsed");
  setRailCollapsed(collapsed);
  return !collapsed;
}

function syncRailButtons() {
  const desktop = DESKTOP_MQ.matches;
  const sessClose = $("sessClose");
  const btnMenu = $("btnMenu");
  if (sessClose) {
    if (desktop) {
      sessClose.setAttribute("title", "收起会话栏");
      sessClose.setAttribute("aria-label", "收起会话栏");
      sessClose.innerHTML = '<svg width="15" height="15" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-arrow-left"/></svg>';
    } else {
      sessClose.setAttribute("title", "关闭");
      sessClose.setAttribute("aria-label", "关闭");
      sessClose.innerHTML = sessCloseDefaultHtml;
    }
  }
  if (btnMenu) {
    const title = desktop ? "展开/收起会话栏" : btnMenuDefaultTitle;
    btnMenu.setAttribute("title", title);
    btnMenu.setAttribute("aria-label", title);
  }
}

function applyShellMode() {
  const desktop = DESKTOP_MQ.matches;
  document.body.classList.toggle("shell-desktop", desktop);
  const sessions = $("sessions");
  if (sessions) {
    if (desktop) {
      sessions.classList.remove("hidden", "closing");
      sessions.setAttribute("aria-modal", "false");
      let collapsed = false;
      try { collapsed = localStorage.getItem(RAIL_KEY) === "1"; } catch {}
      document.body.classList.toggle("rail-collapsed", collapsed);
    } else {
      if (wasDesktop) {
        closeSheet(sessions, true);
        sessions.classList.add("hidden");
        sessions.classList.remove("is-open", "closing");
      }
      sessions.setAttribute("aria-modal", "true");
      document.body.classList.remove("rail-collapsed");
    }
  }
  syncRailButtons();
  updateProjectCrumb();
  wasDesktop = desktop;
  syncLiquidGlassTheme();
}

function updateProjectCrumb() {
  const crumb = $("topProject");
  if (!crumb) return;
  const cwd = state.sessionCwd || settings.defaultCwd || "";
  const text = shortWs(cwd);
  if (crumb.textContent !== text) crumb.textContent = text;
  crumb.setAttribute("title", cwd);
}

function installObservers() {
  const obs = new MutationObserver(() => updateProjectCrumb());
  ["sessName", "modelPillLabel", "thoughtPillLabel"].forEach((id) => {
    const node = $(id);
    if (node) obs.observe(node, { childList: true, characterData: true, subtree: true });
  });
}

// ---------- Chat horizontal overflow guard ----------
function installChatScrollGuard() {
  const chat = $("chat");
  if (!chat) return;
  const reset = () => { if (chat.scrollLeft !== 0) chat.scrollLeft = 0; };
  chat.addEventListener("scroll", reset, { passive: true });
  window.addEventListener("resize", reset);
  reset();
}

// ---------- Command palette ----------
function ensurePalette() {
  if ($("palette")) return;
  const layer = el("div", "sheet palette-layer hidden");
  layer.id = "palette";
  layer.setAttribute("role", "dialog");
  layer.setAttribute("aria-modal", "true");
  layer.setAttribute("aria-label", "命令面板");
  layer.innerHTML = `
    <div class="sheet-panel palette-panel lg-glass" data-lg="sheet" tabindex="-1">
      <div class="sheet-grab" aria-hidden="true"></div>
      <div class="palette-search">
        <svg width="17" height="17" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-search"/></svg>
        <input id="paletteInput" type="text" autocomplete="off" spellcheck="false" placeholder="搜索会话、命令与操作…" aria-label="搜索会话与命令">
        <span class="palette-esc" aria-hidden="true">Esc</span>
      </div>
      <div id="paletteList" class="palette-list" role="listbox" aria-label="命令结果"></div>
      <div class="palette-foot">↑↓ 选择 · Enter 执行 · Esc 关闭</div>
    </div>`;
  document.body.appendChild(layer);
  layer.addEventListener("click", (e) => { if (e.target === layer) closePalette(); });
  const input = $("paletteInput");
  input.addEventListener("input", renderPalette);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); movePalette(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); movePalette(-1); }
    else if (e.key === "Enter") { e.preventDefault(); runPaletteEntry(paletteActive); }
  });
}

function actionEntries() {
  return [
    {
      label: "新建会话", meta: "操作 · 开始一个新对话", icon: "plus",
      keywords: "new session 新建 新会话 对话",
      run: () => newSession(settings.defaultCwd),
    },
    {
      label: "打开设置", meta: "操作 · 外观 / 模型 / 工作区", icon: "settings",
      keywords: "settings 设置 偏好 配置",
      run: () => openSettings(),
    },
    {
      label: "权限与安全", meta: "设置 · 权限预设 / Allow / Ask / Deny", icon: "shield",
      keywords: "permission 权限 安全 allow deny ask 预设 turbo",
      run: () => openSettings("general"),
    },
    {
      label: "定制与扩展", meta: "设置 · MCP / Skills / Agent / Rules", icon: "plug",
      keywords: "mcp skills agent rules 定制 扩展 插件",
      run: () => openSettings("customizations"),
    },
    {
      label: "桌面功能对照", meta: "设置 · 已迁移 / 已适配 / 桌面专属", icon: "info",
      keywords: "desktop parity 桌面 对照 功能 地图 设置",
      run: () => openSettings("about"),
    },
    {
      label: "切换右侧栏", meta: "操作 · 文档与产物", icon: "sidebar",
      keywords: "sidebar 右侧栏 侧边栏 文档 产物",
      run: () => toggleSidebar(),
    },
    {
      label: "在对话中查找", meta: "操作 · 当前会话内搜索", icon: "search",
      keywords: "find search 查找 搜索 会话 对话",
      run: () => {
        $("findbar")?.classList.remove("hidden");
        $("findInput")?.focus();
      },
    },
    {
      label: "导出 Markdown", meta: "操作 · 保存当前对话", icon: "download",
      keywords: "export markdown 导出 保存",
      run: () => exportCurrentChatMarkdown(),
    },
    {
      label: "供应商与用量", meta: "操作 · 配额与上下文", icon: "gauge",
      keywords: "quota usage provider 用量 额度 供应商 上下文",
      run: () => openQuotaModal(),
    },
    {
      label: "切换工作区", meta: "操作 · 打开右侧工作区栏", icon: "workspace",
      keywords: "workspace cwd 工作区 目录",
      run: () => openWorkspaceSidebar(),
    },
    {
      label: "切换思考强度", meta: "操作 · 自动 / 低 / 中 / 高 / 极高", icon: "brain",
      keywords: "mode thought effort 模式 思考 强度",
      run: () => {
        if (getConfigOption("thought_level")?.options?.length) openThoughtMenu();
        else $("attach")?.click();
      },
    },
    {
      label: "快捷键帮助", meta: "操作 · 键盘快捷键一览", icon: "info",
      keywords: "help shortcuts 快捷键 帮助",
      run: () => openHelp(),
    },
  ];
}

function buildPaletteGroups() {
  const groups = [];

  const recent = (state.sessions || []).slice(0, 8).map((s) => {
    const title = pickChineseSessionTitle(s.displayTitle || s.title, s.preview) || String(s.sessionId || "").slice(0, 8);
    return {
      label: title,
      meta: shortWs(s.cwd) + (s.updatedAt ? " · " + shortTime(s.updatedAt) : ""),
      keywords: `会话 对话 ${s.preview || ""} ${s.cwd || ""} ${s.sessionId || ""}`,
      icon: "list",
      run: () => loadSession(s.sessionId, s.cwd, title),
    };
  });
  if (recent.length) groups.push({ title: "最近会话", items: recent });

  const commands = (state.commands || []).slice(0, 8).map((c) => ({
    label: "/" + c.name,
    meta: c.description || "命令与技能",
    keywords: `${c.name || ""} ${c.description || ""} 命令`,
    icon: "slash",
    run: () => {
      const input = $("input");
      if (!input) return;
      input.value = "/" + c.name + " ";
      input.focus();
      autoResizeInput();
      updateComposerState();
    },
  }));
  if (commands.length) groups.push({ title: "命令", items: commands });

  groups.push({ title: "操作", items: actionEntries() });

  const cwd = state.sessionCwd || settings.defaultCwd || "";
  const files = [];
  (state.env?.git?.files || []).slice(0, 8).forEach((f) => {
    files.push({
      label: f.path,
      meta: "Git 变更" + (f.status ? " · " + f.status : ""),
      keywords: f.path,
      icon: "code",
      run: () => openDiffInSidebar(cwd, f.path),
    });
  });
  (state.env?.artifacts || []).slice(0, 8).forEach((a) => {
    const rel = a.relPath || a.name;
    files.push({
      label: a.name || rel,
      meta: "会话产物",
      keywords: `${a.name || ""} ${rel || ""}`,
      icon: "file-text",
      run: () => openArtifactInSidebar(state.sessionId, rel),
    });
  });
  (state.env?.rules || []).slice(0, 8).forEach((r) => {
    files.push({
      label: r.label,
      meta: "规则 · " + shortWs(r.path),
      keywords: r.path,
      icon: "text",
      run: () => openFileInSidebar(r.label, r.path),
    });
  });
  if (files.length) groups.push({ title: "文件与产物", items: files });

  return groups;
}

function paletteMatches(item, query) {
  const hay = `${item.label || ""} ${item.meta || ""} ${item.keywords || ""}`.toLowerCase();
  return hay.includes(query);
}

function renderPalette() {
  const list = $("paletteList");
  if (!list) return;
  const query = ($("paletteInput")?.value || "").trim().toLowerCase();
  list.innerHTML = "";
  paletteEntries = [];
  buildPaletteGroups().forEach((group) => {
    const items = query ? group.items.filter((it) => paletteMatches(it, query)) : group.items;
    if (!items.length) return;
    list.appendChild(el("div", "palette-group-label", group.title));
    items.forEach((item) => {
      const row = el("button", "palette-item");
      row.type = "button";
      row.setAttribute("role", "option");
      const ico = el("span", "palette-item-ico");
      ico.innerHTML = svgIcon(item.icon || "chev-right", 14);
      row.appendChild(ico);
      const copy = el("span", "palette-item-copy");
      copy.appendChild(el("span", "palette-item-label", item.label || ""));
      if (item.meta) copy.appendChild(el("span", "palette-item-meta", item.meta));
      row.appendChild(copy);
      const index = paletteEntries.length;
      paletteEntries.push({ el: row, run: item.run });
      row.addEventListener("click", () => runPaletteEntry(index));
      row.addEventListener("mousemove", () => { if (paletteActive !== index) setPaletteActive(index); });
      list.appendChild(row);
    });
  });
  if (!paletteEntries.length) list.appendChild(el("div", "palette-empty", "没有匹配结果"));
  setPaletteActive(0);
}

function setPaletteActive(index) {
  if (!paletteEntries.length) { paletteActive = -1; return; }
  const next = Math.max(0, Math.min(index, paletteEntries.length - 1));
  paletteActive = next;
  paletteEntries.forEach((entry, i) => {
    entry.el.setAttribute("aria-selected", i === next ? "true" : "false");
  });
  const active = paletteEntries[next];
  if (active) active.el.scrollIntoView({ block: "nearest" });
}

function movePalette(delta) {
  if (!paletteEntries.length) return;
  setPaletteActive((paletteActive + delta + paletteEntries.length) % paletteEntries.length);
}

function runPaletteEntry(index) {
  const entry = paletteEntries[index];
  if (!entry) return;
  closePalette();
  setTimeout(() => {
    try { entry.run(); } catch (err) { console.error(err); }
  }, 70);
}

function togglePalette() {
  if (isPaletteOpen()) closePalette();
  else openPalette();
}

export function openPalette() {
  ensurePalette();
  const input = $("paletteInput");
  if (input) input.value = "";
  renderPalette();
  openSheet($("palette"));
  setTimeout(() => $("paletteInput")?.focus(), 40);
}

export function closePalette() {
  const palette = $("palette");
  if (palette) closeSheet(palette);
}

// ---------- Shortcut help ----------
function ensureHelp() {
  if ($("harnessHelp")) return;
  const layer = el("div", "sheet hidden");
  layer.id = "harnessHelp";
  layer.setAttribute("role", "dialog");
  layer.setAttribute("aria-modal", "true");
  layer.setAttribute("aria-label", "快捷键帮助");
  const rows = [
    ["命令面板", ["Ctrl", "K"]],
    ["展开 / 收起会话栏（桌面）", ["Ctrl", "B"]],
    ["右侧栏开关", ["Ctrl", "J"]],
    ["新建会话", ["Ctrl", "N"]],
    ["切换模式 / 思考强度（输入框内）", ["Shift", "Tab"]],
    ["关闭面板", ["Esc"]],
  ];
  layer.innerHTML = `
    <div class="sheet-panel help-panel lg-glass" data-lg="sheet" tabindex="-1">
      <div class="sheet-grab" aria-hidden="true"></div>
      <div class="sheet-head">
        <div class="sheet-head-copy">
          <div class="sheet-title">快捷键</div>
          <div class="sheet-sub">桌面与触屏通用；⌘ 键位对应 macOS</div>
        </div>
        <button id="harnessHelpClose" class="sheet-close" type="button" aria-label="关闭">
          <svg width="15" height="15" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-x"/></svg>
        </button>
      </div>
      <div class="sheet-body last">
        <div class="help-list"></div>
      </div>
    </div>`;
  const list = layer.querySelector(".help-list");
  rows.forEach(([label, keys]) => {
    const row = el("div", "help-row");
    row.appendChild(el("span", "help-label", label));
    const keyWrap = el("span", "help-keys");
    keys.forEach((k) => keyWrap.appendChild(el("kbd", "help-kbd", k)));
    row.appendChild(keyWrap);
    list.appendChild(row);
  });
  document.body.appendChild(layer);
  layer.addEventListener("click", (e) => { if (e.target === layer) closeSheet(layer); });
  layer.querySelector("#harnessHelpClose")?.addEventListener("click", () => closeSheet(layer));
}

export function openHelp() {
  ensureHelp();
  openSheet($("harnessHelp"));
}

// ---------- Global shortcuts ----------
function bindShortcuts() {
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (isPaletteOpen()) { e.preventDefault(); closePalette(); return; }
      if (isHelpOpen()) { e.preventDefault(); closeSheet($("harnessHelp")); return; }
    }
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || e.altKey) return;
    const key = String(e.key || "").toLowerCase();
    if (key === "k" && !e.shiftKey) {
      e.preventDefault();
      togglePalette();
      return;
    }
    if (key === "b" && !e.shiftKey) {
      if (DESKTOP_MQ.matches) { e.preventDefault(); toggleRail(); }
      return;
    }
    if (key === "j" && !e.shiftKey) {
      e.preventDefault();
      toggleSidebar();
      return;
    }
    if (key === "n" && !e.shiftKey) {
      e.preventDefault();
      newSession(settings.defaultCwd);
      return;
    }
    if (key === "," && !e.shiftKey) {
      e.preventDefault();
      openSettings();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || !e.shiftKey) return;
    const input = $("input");
    if (!input || document.activeElement !== input) return;
    e.preventDefault();
    if (!cycleThoughtLevel()) $("attach")?.click();
  });
}

function bindTopbar() {
  $("btnPalette")?.addEventListener("click", togglePalette);
}

export function initHarness() {
  if (window.__harnessReady) return;
  ensurePalette();
  ensureHelp();
  bindTopbar();
  bindShortcuts();
  installObservers();
  installChatScrollGuard();
  applyShellMode();
  DESKTOP_MQ.addEventListener?.("change", applyShellMode);
  window.__harness = { openPalette, closePalette, toggleRail, toggleSidebar };
  window.__harnessReady = true;
}
