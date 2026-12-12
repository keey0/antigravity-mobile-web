import {
  $, el, svgIcon, shortWs, fmtSize, fmtTokens, fmtContextTokens, fmtContextLimit, fmtTps, fmtHitPercent, getConfigOption, activeModelName, shortModelName,
  openSheet, closeSheet, openAnimatedLayer, closeAnimatedLayer, shouldReduceMotion,
  saveSettings, settings, state, PRESET_WORKSPACES, AGY_DIR, LIGHT_THEMES, toast,
  fmtDuration, pickChineseSessionTitle
} from "./state.js";
import {
  fmtPct, fmtResetCountdown, fmtResetLocal, quotaTone, findQuotaForModel,
  activeMaxTokens, renderConsoleQuota, formatQuotaSummaryChip
} from "./quota.js";
import { openArtifactInSidebar, openDiffInSidebar, openFileInSidebar, openSidebar } from "./sidebar.js";
import { renderDesktopSettings, getDesktopPrefs, loadDesktopPrefs } from "./settings-desktop.js";
import { syncLiquidGlassTheme } from "./liquid-glass.js";

const THEME_META_COLOR = {
  "glacier-light": "#F4F8FB",
  "glacier-dark": "#080B10",
  "oled-ink": "#000000",
  "alabaster": "#F5F6F8",
  "graphite": "#111214",
};

const THEME_LABELS = {
  "glacier-light": "冰川净白",
  "glacier-dark": "黑曜夜幕",
  "oled-ink": "墨玉纯黑",
  "alabaster": "瓷白素净",
  "graphite": "阳极石墨",
  "auto": "跟随系统",
};

const ACCENT_LABELS = {
  "glacier": "冰川青",
  "sky": "晴空浅蓝",
  "cobalt": "钴蓝刻度",
  "verdigris": "松石青绿",
  "iris": "鸢尾靛紫",
  "mono": "无彩墨白",
};

const SETTINGS_CATS = {
  account: { title: "账户与订阅", pane: "setPaneAccount" },
  general: { title: "通用与权限", pane: "setPaneGeneral" },
  visual: { title: "外观与布局", pane: "setPaneVisual" },
  model: { title: "模型与配额", pane: "setPaneModel" },
  workspace: { title: "项目与工作区", pane: "setPaneWorkspace" },
  customizations: { title: "定制与扩展", pane: "setPaneCustomizations" },
  browser: { title: "浏览器与联网", pane: "setPaneBrowser" },
  notify: { title: "通知与保活", pane: "setPaneNotify" },
  system: { title: "应用与系统", pane: "setPaneSystem" },
  about: { title: "关于与桌面对照", pane: "setPaneAbout" },
};

const SETTINGS_RAIL = [
  { title: "设置", items: [["home", "设置主页", "settings"]] },
  { title: "账户与核心", items: [["account", "账户与订阅", "user"], ["general", "通用与权限", "shield"], ["visual", "外观与布局", "palette"], ["model", "模型与配额", "brain"], ["workspace", "项目与工作区", "workspace"]] },
  { title: "能力与扩展", items: [["customizations", "定制与扩展", "plug"], ["browser", "浏览器与联网", "globe"]] },
  { title: "运行与维护", items: [["notify", "通知与保活", "bell"], ["system", "应用与系统", "cpu"], ["about", "关于与桌面对照", "info"]] },
];

function renderSettingsRail() {
  const rail = $("settingsRail");
  if (!rail) return;
  rail.innerHTML = "";
  for (const group of SETTINGS_RAIL) {
    rail.appendChild(el("div", "settings-rail-title", group.title));
    for (const [key, label, icon] of group.items) {
      const b = el("button", "settings-rail-item" + (state.settingsTab === key ? " active" : ""));
      b.type = "button";
      b.innerHTML = svgIcon(icon, 15);
      b.appendChild(el("span", null, label));
      b.addEventListener("click", () => {
        if (key === "home") backToSettingsHome();
        else openSettingsCategory(key);
      });
      rail.appendChild(b);
    }
  }
}

const MODEL_PROFILE = {
  "gemini-4-neon": {
    badge: "旗舰",
    group: "core",
    brand: { img: "gemini" },
    order: 10,
  },
  "gemini-4-argon": {
    badge: "",
    group: "core",
    brand: { img: "gemini" },
    order: 20,
  },
  "gemini-4-carbon": {
    badge: "",
    group: "core",
    brand: { img: "gemini" },
    order: 30,
  },
  "gemini-4-hydrogen": {
    badge: "",
    group: "core",
    brand: { img: "gemini" },
    order: 40,
  },
  "gemini-3.8-flash": {
    badge: "",
    group: "core",
    brand: { img: "gemini" },
    order: 50,
  },
  "claude-opus-5-5": {
    badge: "",
    group: "third",
    brand: { img: "claude" },
    order: 10,
  },
  "claude-sonnet-5-5": {
    badge: "",
    group: "third",
    brand: { img: "claude" },
    order: 20,
  },
  "gpt-oss-120b-medium": {
    badge: "",
    group: "third",
    brand: { sym: "b-openai" },
    order: 30,
  },
  "gemini-pro-orchestrator-neon": {
    badge: "",
    group: "orch",
    brand: { sym: "i-layers", vb: "0 0 20 20" },
    order: 10,
  },
  "gemini-pro-orchestrator": {
    badge: "",
    group: "orch",
    brand: { sym: "i-layers", vb: "0 0 20 20" },
    order: 20,
  },
  "gemini-pro-orchestrator-argon": {
    badge: "",
    group: "orch",
    brand: { sym: "i-layers", vb: "0 0 20 20" },
    order: 30,
  },
};

const CTX_RING_C = 34.5575;
const THOUGHT_ZH = { auto: "自动", default: "默认", low: "低", medium: "中", high: "高", xhigh: "极高", max: "极高" };
const MODE_ZH = { default: "默认", "accept-edits": "自动编辑", plan: "规划模式" };
let telemetryPopKind = null;

let actions = {
  setConfigOption: () => {},
  newSession: () => {},
  loadSession: () => {},
  fetchQuota: () => {},
  fetchWorkspaceEnv: () => {},
  insertCommandText: () => {},
  compactSession: () => {},
  reconnectWs: () => {},
  restartBridge: () => {},
  clearSessionCache: () => {},
};

export function setModalActions(next) {
  actions = Object.assign(actions, next || {});
}

export function applySettings() {
  let theme = settings.theme || "glacier-light";
  if (theme === "auto") {
    theme = window.matchMedia?.("(prefers-color-scheme: light)").matches ? "glacier-light" : "glacier-dark";
  }
  document.body.setAttribute("data-theme", theme);
  document.body.classList.toggle("theme-light", LIGHT_THEMES.has(theme));
  const tc = $("themeColor");
  if (tc) tc.content = THEME_META_COLOR[theme] || "#F4F8FB";

  document.body.classList.remove("font-small", "font-large");
  if (settings.font === "small") document.body.classList.add("font-small");
  else if (settings.font === "large") document.body.classList.add("font-large");

  document.body.classList.toggle("density-compact", settings.density === "compact");
  document.body.classList.toggle("code-wrap", settings.wrap !== false);
  document.body.classList.remove("no-glass");
  document.body.classList.toggle("no-motion", settings.motionEffects === false);
  document.body.classList.toggle("layout-knowledge", settings.interfaceLayout === "knowledge");
  document.body.setAttribute("data-layout", settings.interfaceLayout || "software");
  document.body.setAttribute("data-conv-width", settings.conversationWidth || "default");
  document.body.setAttribute("data-artifact-width", settings.artifactWidth || "default");
  document.body.setAttribute("data-accent", settings.accent || "glacier");

  syncSettingsUI();
  syncLiquidGlassTheme();
}

export function getAllWorkspaceChoices() {
  const seen = new Set();
  const list = [];
  const add = (p) => {
    const clean = String(p || "").trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    list.push(clean);
  };
  PRESET_WORKSPACES.forEach(add);
  (settings.customWorkspaces || []).forEach(add);
  if (settings.defaultCwd) add(settings.defaultCwd);
  (state.workspaces || []).forEach(add);
  return list;
}

export function renderSettingsWorkspaces() {
  const box = $("cwdSeg");
  if (!box) return;
  box.innerHTML = "";
  const list = getAllWorkspaceChoices();
  list.forEach((w) => {
    const active = (settings.defaultCwd || AGY_DIR) === w;
    const btn = el("button", active ? "active" : "", shortWs(w));
    btn.type = "button";
    btn.setAttribute("data-v", w);
    btn.title = w;
    box.appendChild(btn);
  });
}

export function syncSettingsUI() {
  const markSeg = (id, val) => {
    const box = $(id);
    if (!box) return;
    box.querySelectorAll("button[data-v]").forEach((b) => {
      const on = b.getAttribute("data-v") === val;
      b.classList.toggle("active", on);
      if (b.getAttribute("role") === "radio") b.setAttribute("aria-checked", on ? "true" : "false");
    });
  };
  markSeg("themeSeg", settings.theme || "glacier-light");
  if ($("vlpThemeBadge")) {
    $("vlpThemeBadge").textContent = THEME_LABELS[settings.theme || "glacier-light"] || "Glacier";
  }
  markSeg("fontSeg", settings.font || "normal");
  markSeg("densitySeg", settings.density || "normal");
  markSeg("accentSeg", settings.accent || "glacier");
  renderSettingsWorkspaces();
  markSeg("cwdSeg", settings.defaultCwd || AGY_DIR);
  markSeg("defaultThoughtSeg", settings.defaultThoughtLevel || "");
  markSeg("defaultModeSeg", settings.defaultMode || "");
  markSeg("insertModeSeg", settings.insertMode || "direct");
  markSeg("enterSendSeg", settings.enterToSend || "auto");
  markSeg("autoCompactPctSeg", String(settings.autoCompactPct || 45));

  if ($("defaultModelSettingVal")) {
    $("defaultModelSettingVal").textContent = settings.defaultModel
      ? shortModelName(settings.defaultModelName || settings.defaultModel)
      : "跟随后端";
  }
  if ($("btnResetDefaultModel")) {
    $("btnResetDefaultModel").classList.toggle("hidden", !settings.defaultModel);
  }

  const markSwitch = (id, on) => {
    const b = $(id);
    if (!b) return;
    b.setAttribute("aria-checked", on ? "true" : "false");
    b.classList.toggle("on", !!on);
  };
  markSwitch("bootRestoreToggle", settings.bootRestore !== false);
  markSwitch("autoApproveToggle", settings.autoApprove !== false);
  markSwitch("hapticsToggle", Boolean(settings.haptics));
  markSwitch("wrapToggle", settings.wrap !== false);
  markSwitch("expandThinkingToggle", Boolean(settings.expandThinking));
  markSwitch("translateThinkingToggle", settings.translateThinking !== false);
  markSwitch("translateToolsToggle", settings.translateTools !== false);
  if ($("translateToolsToggle")) {
    $("translateToolsToggle").classList.toggle("is-disabled", settings.translateThinking === false);
  }
  if ($("translateThinkingDesc")) {
    const tr = state.translateStatus || state.health?.translate;
    if (state.health && !tr) {
      $("translateThinkingDesc").textContent = "前端已就绪 · 请在「系统与生态」重启 ACP 桥接后启用 OpenCode Go 翻译";
    } else if (tr && !tr.available) {
      $("translateThinkingDesc").textContent = "未检测到 ~/.config/opencode-go/api_key，暂无法翻译";
    } else if (tr?.stats?.apiCalls > 0 || tr?.cacheCount > 0) {
      const avgSec = tr?.stats?.avgLatencyMs ? (tr.stats.avgLatencyMs / 1000).toFixed(1) : "—";
      const rlHint = tr?.cooldownMs > 0 ? ` · 限流冷却 ${(tr.cooldownMs / 1000).toFixed(0)}s` : "";
      $("translateThinkingDesc").textContent = `OpenCode Go (${tr.model || "deepseek-v4.1-flash"}) · 均耗 ${avgSec}s · 缓存 ${tr.cacheCount || 0} 条${rlHint}`;
    } else {
      $("translateThinkingDesc").textContent = "默认增量流式直译思考过程为中文，折叠行直接显示中文首行预览（OpenCode Go · DeepSeek V4.1 Flash）";
    }
  }
  markSwitch("collapseToolsToggle", settings.autoCollapseTools !== false);
  markSwitch("motionEffectsToggle", settings.motionEffects !== false);
  markSwitch("notifyAndroidToggle", settings.notifyAndroid !== false);
  markSwitch("notifyWebToggle", Boolean(settings.notifyWeb));
  markSwitch("notifyOnlyHiddenToggle", settings.notifyOnlyHidden !== false);
  markSwitch("notifySoundToggle", settings.notifySound !== false);
  markSwitch("screenWakeLockToggle", Boolean(settings.screenWakeLock));
  markSwitch("autoCompactToggle", settings.autoCompact !== false);
  markSeg("notifyMinSeg", String(settings.notifyMinSec ?? 10));
  const pct = Math.min(95, Math.max(15, Math.round(Number(settings.autoCompactPct) || 45)));
  if ($("autoCompactPctRow")) {
    $("autoCompactPctRow").classList.toggle("is-disabled", settings.autoCompact === false);
  }
  if ($("autoCompactPctVal")) {
    const approx = Math.round(activeMaxTokens() * pct / 100);
    $("autoCompactPctVal").textContent = settings.autoCompact === false
      ? "自动压缩已关闭"
      : `${pct}% · 约 ${Math.round(approx / 1000)}k`;
  }
  if ($("customAutoCompactPctInput")) {
    const inp = $("customAutoCompactPctInput");
    inp.placeholder = `自定义 15–95（当前 ${pct}%）`;
    if (document.activeElement !== inp) inp.value = "";
  }
  if ($("sessNewLabel")) $("sessNewLabel").textContent = "新建对话";
  refreshSettingsSummary();
}

export function refreshSettingsSummary() {
  const dp = getDesktopPrefs() || {};
  if ($("catSummaryAccount")) {
    const email = state.quota?.account?.email || "";
    const tier = state.quota?.tier?.name || "ACP";
    $("catSummaryAccount").textContent = email ? `${email} · ${tier}` : `${tier} · 账号与数据共享`;
  }
  if ($("catSummaryGeneral")) {
    const presetName = {
      request_review: "请求审阅",
      default: "Default",
      auto: "Auto",
      turbo: "Turbo",
    }[dp.permissionPreset] || "Turbo";
    const layout = (settings.interfaceLayout || dp.interfaceLayout) === "knowledge" ? "知识工作" : "软件工程";
    const rules = (dp.allowRules?.length || 0) + (dp.askRules?.length || 0) + (dp.denyRules?.length || 0);
    $("catSummaryGeneral").textContent = `${presetName} · ${layout} · ${rules} 条规则`;
  }
  if ($("catSummaryVisual")) {
    const th = THEME_LABELS[settings.theme || "glacier-light"] || settings.theme;
    const ac = ACCENT_LABELS[settings.accent || "glacier"] || settings.accent;
    $("catSummaryVisual").textContent = `${th} · ${ac}`;
  }
  if ($("catSummaryModel")) {
    const defM = settings.defaultModel ? shortModelName(settings.defaultModelName || settings.defaultModel) : "跟随后端";
    const compact = settings.autoCompact === false ? "自动压缩 关" : `自动压缩 ${Math.min(95, Math.max(15, Math.round(Number(settings.autoCompactPct) || 45)))}%`;
    $("catSummaryModel").textContent = `默认 ${defM} · ${compact}`;
  }
  if ($("catSummaryCustomizations")) {
    const env = state.env;
    const parts = [];
    if (env?.mcpServers) parts.push(`MCP ${env.mcpServers.length}`);
    if (env?.skills) parts.push(`Skills ${env.skills.length}`);
    if (env?.rules) parts.push(`Rules ${env.rules.length}`);
    $("catSummaryCustomizations").textContent = parts.length ? parts.join(" · ") : "MCP · Skills · 自定义 Agent · Rules";
  }
  if ($("catSummaryBrowser")) {
    const js = { deny: "拒绝", ask: "询问", allow: "允许" }[dp.browserJsPolicy] || "询问";
    $("catSummaryBrowser").textContent = `JS ${js} · CDP 9223 · agent-browser`;
  }
  if ($("catSummaryAbout")) {
    $("catSummaryAbout").textContent = "桌面功能地图 · 快捷键 · 版本与来源";
  }
  if ($("catSummaryWorkspace")) {
    $("catSummaryWorkspace").textContent = `默认工作区：${shortWs(settings.defaultCwd || AGY_DIR)}`;
  }
  if ($("catSummaryNotify")) {
    const channels = [];
    if (settings.notifyAndroid !== false) channels.push("Android 推送");
    if (settings.notifyWeb) channels.push("浏览器通知");
    $("catSummaryNotify").textContent = channels.length ? `已开启 ${channels.join(" + ")}` : "通知已关闭";
  }
  if ($("catSummarySystem")) {
    const h = state.health;
    $("catSummarySystem").textContent = h
      ? (h.keepalive ? "保活守护中 · 查看服务与生态" : "单进程运行 · 查看服务与生态")
      : "桥接状态 · Git · MCP 与 Skills";
  }
}

export function refreshHeader() {
  const cwd = state.sessionCwd || settings.defaultCwd || AGY_DIR;
  const wsShort = shortWs(cwd);
  const isEmptyChat = state.messages.length === 0 && !state.loadingSession;
  document.body.classList.toggle("is-empty-chat", isEmptyChat);

  const firstUserText = (state.messages.find((m) => m.role === "user") || {}).text || "";
  const titleText = pickChineseSessionTitle(state.sessionTitle, firstUserText);
  const sessNameEl = $("sessName");
  const topSepEl = $("topProjectSep");
  if (sessNameEl) {
    sessNameEl.textContent = titleText;
    const showTitle = !isEmptyChat && titleText !== "新会话" && titleText !== "新对话";
    sessNameEl.classList.toggle("hidden", !showTitle);
    if (topSepEl) topSepEl.classList.toggle("hidden", !showTitle);
  }

  const connDot = $("conn");
  const running = Boolean(state.busy || state.bgWaiting || state.bgRunning);
  if (connDot) {
    connDot.className = "status-dot" + (state.connected ? (running ? " busy" : " on") : " off");
    connDot.title = !state.connected
      ? "未连接"
      : state.bgWaiting
        ? `后台任务运行中 (${state.bgTaskCount || 1})`
        : running
          ? "运行中"
          : "ACP 已连接";
  }
  const topCenter = document.querySelector(".topbar-center");
  if (topCenter) {
    const nextIdle = isEmptyChat && state.connected && !running;
    const prevIdle = topCenter.classList.contains("is-idle");
    if (nextIdle !== prevIdle) {
      topCenter.classList.toggle("is-idle", nextIdle);
      window.LiquidGlass?.refresh(topCenter);
    }
  }

  const mOpt = getConfigOption("model");
  const tOpt = getConfigOption("thought_level");
  let mLabel = activeModelName();
  if (mOpt) {
    const found = (mOpt.options || []).find((o) => o.value === mOpt.currentValue);
    if (found) mLabel = found.name;
  }
  if ($("modelPillLabel")) {
    $("modelPillLabel").textContent = state.connected ? shortModelName(mLabel) : "连接中…";
  }

  const tOpts = tOpt?.options || [];
  const showThought = Boolean(state.connected && tOpt && tOpts.length > 0);
  const thoughtBtn = $("thoughtPill");
  const thoughtLbl = $("thoughtPillLabel");
  if (thoughtBtn) {
    thoughtBtn.classList.toggle("hidden", !showThought);
    if (showThought) {
      const curT = tOpt.currentValue || "";
      const foundT = tOpts.find((o) => o.value === curT);
      const tText = THOUGHT_ZH[curT] || foundT?.name || curT || "自动";
      if (thoughtLbl) thoughtLbl.textContent = tText;
      thoughtBtn.classList.toggle("is-elevated", curT === "high" || curT === "xhigh" || curT === "max");
      thoughtBtn.title = `思考强度：${tText}（点击切换）`;
      thoughtBtn.setAttribute("aria-label", `思考强度：${tText}，点击切换`);
      const tMenu = $("thoughtMenu");
      if (tMenu && !tMenu.classList.contains("hidden")) {
        renderThoughtMenu();
        positionThoughtMenu();
      }
    } else {
      closeThoughtMenu();
    }
  }

  const greetEl = $("emptyGreeting");
  if (greetEl) {
    const hr = new Date().getHours();
    const hello = hr < 6 ? "夜深了" : hr < 12 ? "上午好" : hr < 18 ? "下午好" : "晚上好";
    greetEl.textContent = `${hello}，有什么想写的吗？`;
  }
  if ($("emptyMetaText")) {
    const tierName = state.quota?.tier?.name || "";
    const qChip = formatQuotaSummaryChip(state.quota);
    const segs = [tierName || wsShort];
    if (tierName) segs.push(wsShort);
    if (qChip) segs.push(qChip);
    $("emptyMetaText").textContent = segs.join(" · ");
  }

  if ($("drawerWsBadge")) {
    $("drawerWsBadge").textContent = wsShort;
    $("drawerWsBadge").classList.toggle("hidden", !wsShort);
  }
  const email = state.quota?.account?.email || "";
  if ($("drawerAccountName")) $("drawerAccountName").textContent = email || "本地工作区";
  if ($("drawerAvatarChar")) $("drawerAvatarChar").textContent = (email || "local").charAt(0).toUpperCase();
  if ($("drawerAccountTier")) $("drawerAccountTier").textContent = state.quota?.tier?.name || "ACP";
  const drawerBadge = $("drawerQuotaBadge");
  if (drawerBadge) {
    const qChip = formatQuotaSummaryChip(state.quota);
    drawerBadge.textContent = qChip;
    drawerBadge.classList.toggle("hidden", !qChip);
  }

  if ($("asheetWsVal")) $("asheetWsVal").textContent = wsShort;
  renderTelemetryBar();
  renderSettingsAccount();
  refreshSettingsSummary();
}

export function renderUsageStrip() {
  renderTelemetryBar();
}

// Merge backend usage telemetry with live in-session state.
function telemetryStats() {
  const u = state.usageStats || {};
  const live = state.telemetry || {};
  const t = (u.telemetry && Object.keys(u.telemetry).length ? u.telemetry : live) || {};
  const totals = u.totals || {};
  const messages = Array.isArray(state.messages) ? state.messages : [];
  let liveUserTurns = 0;
  let liveTools = 0;
  let liveToolMs = 0;
  messages.forEach((m) => {
    if (m?.role === "user") liveUserTurns += 1;
    const tools = Array.isArray(m?.tools) ? m.tools : [];
    liveTools += tools.length;
    tools.forEach((tool) => {
      const ms = Number(tool?.durationMs ?? tool?.elapsedMs ?? tool?.ms ?? 0);
      if (Number.isFinite(ms) && ms > 0) liveToolMs += ms;
    });
  });

  const inputTok = Number(totals.inputTokens) || 0;
  const cacheReadTok = Number(totals.cacheReadTokens) || 0;
  const cacheWriteTok = Number(totals.cacheWriteTokens) || 0;
  const outputTok = Number(totals.outputTokens) || 0;
  const totalTok = inputTok + cacheReadTok + cacheWriteTok + outputTok;
  const promptDenom = inputTok + cacheReadTok + cacheWriteTok;
  const hitText = typeof totals.hitRate === "number"
    ? (promptDenom > 0 ? fmtHitPercent(cacheReadTok, promptDenom) : `${Math.round(totals.hitRate * 100)}%`)
    : null;
  const ctxMax = Number(state.usage?.size) || activeMaxTokens();
  const ctxUsed = Number(u.contextLength) || Number(state.usage?.used) || 0;
  const ctxPct = ctxMax > 0 && ctxUsed > 0
    ? Math.max(1, Math.min(100, Math.round((ctxUsed / ctxMax) * 100))) : 0;
  const liveElapsedMs = live.liveFirstTokenMs ? Date.now() - live.liveFirstTokenMs : 0;
  let liveTps = 0;
  if (!t.tps && state.busy && !state.replaying && liveElapsedMs >= 1800 && live.liveOutputChars >= 80) {
    const est = Number(((live.liveOutputChars / 3.6) / (liveElapsedMs / 1000)).toFixed(1));
    if (est > 0 && est <= 400) liveTps = est;
  }

  return {
    steps: Number(u.steps) || 0,
    turns: Math.max(Number(t.turns) || 0, Number(live.localTurnCount) || 0, liveUserTurns),
    toolSteps: Math.max(Number(t.toolSteps) || 0, liveTools),
    modelMs: Number(t.llmMs) || 0,
    toolMs: Number(t.toolMs) || liveToolMs || 0,
    ttftAvgMs: Number(t.ttftAvgMs) || (live.liveTurnStartMs && live.liveFirstTokenMs && (live.liveFirstTokenMs - live.liveTurnStartMs) >= 100
      ? live.liveFirstTokenMs - live.liveTurnStartMs : null),
    tps: Number(t.tps) || liveTps || 0,
    inputTok,
    cacheReadTok,
    cacheWriteTok,
    outputTok,
    totalTok,
    hitRate: typeof totals.hitRate === "number" ? totals.hitRate : null,
    hitText,
    zeroCacheAlerts: Number(totals.zeroCacheAlerts) || 0,
    ctxUsed,
    ctxMax,
    ctxPct,
    last: u.last || null,
  };
}

export function renderTelemetryBar() {
  const bar = $("telemetryBar");
  if (!bar) return;
  const s = telemetryStats();
  bar.classList.toggle("hidden", !(state.messages.length > 0
    && (s.tps > 0 || s.totalTok > 0 || s.ctxUsed > 0)));

  const isUltraNarrow = window.innerWidth <= 360;
  const statsBtn = $("telStatsBtn");
  if (statsBtn) {
    const tpsStr = fmtTps(s.tps);
    statsBtn.classList.toggle("hidden", !tpsStr);
    const statsLabel = tpsStr ? `${tpsStr} tok/s` : "";
    statsBtn.title = `输出速度：${statsLabel}（${s.turns} 轮 ${s.steps} 步）`;
    statsBtn.setAttribute("aria-label", `会话统计：${statsLabel}`);
    if ($("telStatsText")) {
      $("telStatsText").textContent = statsLabel;
    }
  }

  const usageBtn = $("telUsageBtn");
  if (usageBtn) {
    usageBtn.classList.toggle("hidden", s.totalTok <= 0);
    const totalStr = `${fmtTokens(s.totalTok, true)} tok`;
    const cacheLabel = isUltraNarrow ? "命中" : "缓存命中";
    const usageTitle = `Token 用量：${s.totalTok.toLocaleString()} tok`
      + (s.hitText ? ` · 缓存命中 ${s.hitText}` : "")
      + (s.zeroCacheAlerts > 0 ? ` · 异常缓存警告 ${s.zeroCacheAlerts} 次` : "");
    usageBtn.title = usageTitle;
    usageBtn.setAttribute("aria-label", usageTitle);
    const usageEl = $("telUsageText");
    if (usageEl) {
      usageEl.textContent = "";
      usageEl.appendChild(document.createTextNode(totalStr));
      if (s.hitText) {
        const sep = el("span", "tel-sep", "·");
        sep.setAttribute("aria-hidden", "true");
        usageEl.appendChild(sep);
        usageEl.appendChild(document.createTextNode(`${cacheLabel} ${s.hitText}`));
      }
    }
    if ($("telUsageAlert")) {
      $("telUsageAlert").textContent = `⚠${s.zeroCacheAlerts}`;
      $("telUsageAlert").classList.toggle("hidden", s.zeroCacheAlerts <= 0);
    }
  }

  const ctxBtn = $("telCtxBtn");
  if (ctxBtn) {
    ctxBtn.classList.toggle("hidden", s.ctxUsed <= 0);
    const usedPrecise = fmtContextTokens(s.ctxUsed);
    const limitShort = fmtContextLimit(s.ctxMax);
    const ctxDisplay = `${usedPrecise}${limitShort ? `/${limitShort}` : ""} ${s.ctxPct}%`;
    const ctxTitle = `上下文已用 ${s.ctxPct}%（${s.ctxUsed.toLocaleString()} / ${s.ctxMax.toLocaleString()}）`;
    ctxBtn.title = ctxTitle;
    ctxBtn.setAttribute("aria-label", ctxTitle);
    if ($("telCtxText")) $("telCtxText").textContent = ctxDisplay;
    const ring = $("telCtxRingFill");
    if (ring) {
      ring.style.strokeDasharray = `${(CTX_RING_C * s.ctxPct / 100).toFixed(4)} ${CTX_RING_C}`;
      ring.style.strokeDashoffset = "0";
      ring.style.stroke = s.ctxPct >= 90 ? "var(--err)" : s.ctxPct >= 75 ? "var(--warn)" : "";
    }
  }

  const comp = $("composer");
  if (comp) document.documentElement.style.setProperty("--composer-h", comp.offsetHeight + "px");

  const pop = $("telemetryPopover");
  if (telemetryPopKind && pop && !pop.classList.contains("hidden")) {
    renderTelemetryPopoverBody(telemetryPopKind, s);
  }
}

function telPopGrid(rows) {
  const dl = el("dl", "tel-pop-grid");
  rows.forEach(([key, value]) => {
    dl.appendChild(el("dt", null, key));
    dl.appendChild(el("dd", null, value == null || value === "" ? "—" : String(value)));
  });
  return dl;
}

function renderTelemetryPopoverBody(kind, s) {
  const headIcon = $("telemetryPopIcon");
  const headTitle = $("telemetryPopTitle");
  const headValue = $("telemetryPopValue");
  const body = $("telemetryPopBody");
  if (!body) return;
  if (headIcon) {
    headIcon.innerHTML = svgIcon(kind === "stats" ? "gauge" : kind === "usage" ? "db" : "maximize", 15);
  }
  body.innerHTML = "";

  if (kind === "stats") {
    const tOpt = getConfigOption("thought_level");
    const thought = tOpt ? (THOUGHT_ZH[tOpt.currentValue] || tOpt.currentValue) : "";
    if (headTitle) headTitle.textContent = "会话统计";
    if (headValue) headValue.textContent = `${s.turns} 轮 ${s.steps} 步`;
    body.appendChild(telPopGrid([
      ["当前模型", shortModelName(activeModelName())],
      ["思考强度", thought],
      ["模型用时", s.modelMs > 0 ? fmtDuration(s.modelMs) : "—"],
      ["工具用时", s.toolMs > 0 ? fmtDuration(s.toolMs) : "—"],
      ["首 token 平均", s.ttftAvgMs != null && s.ttftAvgMs > 0 ? fmtDuration(s.ttftAvgMs) : "—"],
      ["输出速度", s.tps ? `${s.tps} tok/s` : "—"],
    ]));
    return;
  }

  if (kind === "usage") {
    if (headTitle) headTitle.textContent = "Token 用量";
    if (headValue) headValue.textContent = s.totalTok.toLocaleString() + " tok";
    body.appendChild(telPopGrid([
      ["缓存命中", s.hitRate != null ? fmtPct(s.hitRate) : "—"],
      ["未缓存输入", fmtTokens(s.inputTok)],
      ["缓存读取", fmtTokens(s.cacheReadTok)],
      ...(s.cacheWriteTok > 0 ? [["缓存写入", fmtTokens(s.cacheWriteTok)]] : []),
      ["输出（含思考）", fmtTokens(s.outputTok)],
      ...(s.zeroCacheAlerts > 0 ? [["掉缓存警告", `累计 ${s.zeroCacheAlerts} 次`]] : []),
      ["账户额度摘要", formatQuotaSummaryChip(state.quota)],
    ]));
    const quotaBtn = el("button", "tel-pop-cta", "查看完整额度详情");
    quotaBtn.type = "button";
    quotaBtn.addEventListener("click", () => {
      closeTelemetryPopover();
      openQuotaModal();
    });
    body.appendChild(quotaBtn);
    return;
  }

  if (headTitle) headTitle.textContent = `上下文已用 ${s.ctxPct}%`;
  if (headValue) headValue.textContent = `~${fmtTokens(s.ctxUsed)} / ${fmtTokens(s.ctxMax)}`;
  const last = s.last || {};
  const cached = Number(last.cacheReadTokens) || 0;
  const fresh = Number(last.inputTokens) || 0;
  const justOut = Number(last.outputTokens) || 0;
  const total = cached + fresh + justOut;
  const bar = el("div", "ctx-bar");
  if (total > 0) {
    [
      ["ctx-seg tone-ok", cached],
      ["ctx-seg", fresh],
      ["ctx-seg tone-warn", justOut],
    ].forEach(([cls, value]) => {
      const seg = el("span", cls);
      seg.style.width = ((value / total) * 100) + "%";
      bar.appendChild(seg);
    });
  } else {
    const seg = el("span", "ctx-seg");
    seg.style.width = Math.max(4, s.ctxPct) + "%";
    bar.appendChild(seg);
  }
  body.appendChild(bar);
  const legend = el("div", "ctx-legend");
  if (total > 0) {
    legend.appendChild(el("span", null, `缓存上下文 ${fmtTokens(cached)}`));
    legend.appendChild(el("span", null, `新增输入 ${fmtTokens(fresh)}`));
    legend.appendChild(el("span", null, `本步输出 ${fmtTokens(justOut)}`));
  } else {
    legend.appendChild(el("span", null, `当前上下文占位约 ${fmtTokens(s.ctxUsed)} / ${fmtTokens(s.ctxMax)}`));
  }
  body.appendChild(legend);
  if (s.ctxUsed > 0) {
    const compactBtn = el("button", "tel-pop-cta", "压缩早期上下文");
    compactBtn.type = "button";
    compactBtn.addEventListener("click", () => {
      closeTelemetryPopover();
      actions.compactSession();
    });
    body.appendChild(compactBtn);
  }
}

function positionTelemetryPopover(anchorEl) {
  const pop = $("telemetryPopover");
  if (!pop) return;
  const compTop = $("composer")?.getBoundingClientRect().top ?? window.innerHeight;
  pop.style.top = "auto";
  pop.style.bottom = Math.max(88, window.innerHeight - compTop + 8) + "px";
  const w = pop.offsetWidth || 312;
  if (window.innerWidth <= 640) {
    pop.style.left = "50%";
    pop.style.transform = "translateX(-50%)";
    return;
  }
  pop.style.transform = "";
  const rect = anchorEl?.getBoundingClientRect?.();
  const center = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
  const left = Math.max(12, Math.min(window.innerWidth - w - 12, center - w / 2));
  pop.style.left = left + "px";
}

export function toggleTelemetryPopover(kind, anchorEl) {
  const pop = $("telemetryPopover");
  if (!pop) return;
  if (telemetryPopKind === kind && !pop.classList.contains("hidden")) {
    closeTelemetryPopover();
    return;
  }
  telemetryPopKind = ["stats", "usage", "ctx"].includes(kind) ? kind : "stats";
  renderTelemetryPopoverBody(telemetryPopKind, telemetryStats());
  pop.classList.remove("hidden");
  positionTelemetryPopover(anchorEl);
}

export function closeTelemetryPopover() {
  const pop = $("telemetryPopover");
  if (!pop) return;
  pop.classList.add("hidden");
  telemetryPopKind = null;
}

// ---------- External Thought Intensity Pill & Popover Menu ----------
function renderThoughtMenu() {
  const list = $("thoughtMenuList");
  if (!list) return;
  list.innerHTML = "";
  const tOpt = getConfigOption("thought_level");
  const tOpts = tOpt?.options || [];
  if (!tOpts.length) return;
  const curT = tOpt.currentValue || "";
  tOpts.forEach((opt) => {
    const active = opt.value === curT;
    const label = THOUGHT_ZH[opt.value] || opt.name || opt.value;
    const btn = el("button", "thought-menu-item" + (active ? " active" : ""));
    btn.type = "button";
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", active ? "true" : "false");
    btn.appendChild(el("span", null, label));
    const chk = el("span", "thought-menu-check");
    chk.innerHTML = svgIcon("check", 14);
    btn.appendChild(chk);
    btn.addEventListener("click", () => {
      closeThoughtMenu();
      actions.setConfigOption("thought_level", opt.value);
    });
    list.appendChild(btn);
  });
}

function positionThoughtMenu() {
  const menu = $("thoughtMenu");
  const btn = $("thoughtPill");
  if (!menu || !btn) return;
  const rect = btn.getBoundingClientRect();
  const w = menu.offsetWidth || 156;
  const left = Math.max(12, Math.min(window.innerWidth - w - 12, rect.left));
  const bottom = Math.max(12, window.innerHeight - rect.top + 8);
  menu.style.top = "auto";
  menu.style.left = left + "px";
  menu.style.bottom = bottom + "px";
}

export function openThoughtMenu() {
  const menu = $("thoughtMenu");
  const btn = $("thoughtPill");
  const tOpt = getConfigOption("thought_level");
  if (!menu || !btn || !state.connected || !(tOpt?.options || []).length) return false;
  renderThoughtMenu();
  menu.classList.remove("hidden");
  btn.classList.add("is-open");
  btn.setAttribute("aria-expanded", "true");
  positionThoughtMenu();
  window.LiquidGlass?.refresh(menu);
  return true;
}

export function closeThoughtMenu() {
  const menu = $("thoughtMenu");
  const btn = $("thoughtPill");
  if (menu) menu.classList.add("hidden");
  if (btn) {
    btn.classList.remove("is-open");
    btn.setAttribute("aria-expanded", "false");
  }
}

export function toggleThoughtMenu() {
  const menu = $("thoughtMenu");
  if (!menu) return false;
  if (!menu.classList.contains("hidden")) {
    closeThoughtMenu();
    return false;
  }
  return openThoughtMenu();
}

export function cycleThoughtLevel() {
  const tOpt = getConfigOption("thought_level");
  const tOpts = tOpt?.options || [];
  if (!state.connected || tOpts.length < 2) return false;
  const curIdx = tOpts.findIndex((o) => o.value === tOpt.currentValue);
  const next = tOpts[(curIdx + 1) % tOpts.length];
  if (!next) return false;
  closeThoughtMenu();
  actions.setConfigOption("thought_level", next.value);
  return true;
}

// ---------- Unified '+' Menu Dynamic State ----------
export function renderAttachMenu() {
  const modeSeg = $("asheetModeSeg");
  if (modeSeg) {
    modeSeg.innerHTML = "";
    const modeOpt = getConfigOption("mode");
    const mOpts = modeOpt?.options || (state.modes?.availableModes || []).map((x) => ({ value: x.id, name: x.name }));
    const fallback = [
      { value: "default", name: "默认" },
      { value: "accept-edits", name: "自动编辑" },
      { value: "plan", name: "规划模式" },
    ];
    const items = mOpts.length ? mOpts : fallback;
    const curMode = modeOpt?.currentValue || state.modes?.currentModeId || "default";
    const modeZh = { "default": "默认", "accept-edits": "自动编辑", "plan": "规划模式" };
    items.forEach((opt) => {
      const active = opt.value === curMode;
      const b = el("button", "mode-pill" + (active ? " active" : ""), modeZh[opt.value] || opt.name);
      b.type = "button";
      b.addEventListener("click", () => {
        actions.setConfigOption("mode", opt.value);
        closeAnimatedLayer($("attachSheet"), 220);
      });
      modeSeg.appendChild(b);
    });
  }

  const permSeg = $("asheetPermSeg");
  if (permSeg) {
    permSeg.innerHTML = "";
    const dp = getDesktopPrefs() || {};
    const cur = dp.permissionPreset || "turbo";
    const items = [
      ["request_review", "请求审阅"],
      ["default", "Default"],
      ["auto", "Auto"],
      ["turbo", "Turbo"],
    ];
    items.forEach(([key, label]) => {
      const b = el("button", "mode-pill" + (key === cur ? " active" : ""), label);
      b.type = "button";
      b.addEventListener("click", async () => {
        try {
          const r = await fetch("/api/prefs", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ permissionPreset: key }),
          });
          const data = await r.json().catch(() => ({}));
          if (!r.ok || data.ok === false) throw new Error(data.error || "保存失败");
          permSeg.querySelectorAll(".mode-pill").forEach((x) => x.classList.toggle("active", x === b));
          await loadDesktopPrefs(true);
          toast("权限预设：" + label);
        } catch (e) {
          toast(e.message || "保存失败", "error");
        }
      });
      permSeg.appendChild(b);
    });
  }

  const wsSeg = $("asheetWsSeg");
  if (wsSeg) {
    wsSeg.innerHTML = "";
    const curWs = state.sessionCwd || settings.defaultCwd || AGY_DIR;
    getAllWorkspaceChoices().forEach((w) => {
      const active = w === curWs;
      const b = el("button", "ws-pill" + (active ? " active" : ""), shortWs(w));
      b.type = "button";
      b.title = w;
      b.addEventListener("click", () => {
        closeAnimatedLayer($("attachSheet"), 220);
        if (w === state.sessionCwd) {
          toast("当前已在 " + shortWs(w));
          return;
        }
        settings.defaultCwd = w;
        saveSettings();
        syncSettingsUI();
        actions.newSession(w);
        toast("已在 " + shortWs(w) + " 新建会话");
      });
      wsSeg.appendChild(b);
    });
  }

  if ($("asheetWsVal")) {
    $("asheetWsVal").textContent = shortWs(state.sessionCwd || settings.defaultCwd || AGY_DIR);
  }

  const desc = $("asheetCompactDesc");
  if (desc) {
    const qCompact = state.queuedCompacts?.get(state.sessionId) || null;
    const used = state.usage?.used || 0;
    const sz = state.usage?.size || activeMaxTokens();
    if (qCompact) {
      desc.textContent = "已排队，回答完成后将自动压缩上下文";
    } else {
      desc.textContent = used > 0
        ? `压缩早期对话释放上下文 · 已用 ${fmtTokens(used)} / ${fmtTokens(sz)}`
        : "压缩早期对话释放上下文空间";
    }
  }
}

// ---------- Focused Model Selector Sheet ----------
function buildBrandIcon(spec, size = 18) {
  if (spec?.img) {
    const img = document.createElement("img");
    img.className = "brand-svg";
    img.src = `/icons/brands/${spec.img}.svg`;
    img.alt = "";
    img.width = size;
    img.height = size;
    img.draggable = false;
    return img;
  }
  const wrap = document.createElement("span");
  wrap.className = "brand-sym";
  const vb = spec?.vb || "0 0 24 24";
  const sym = spec?.sym || "i-cpu";
  const useVb = spec?.vb || (sym.startsWith("i-") ? "0 0 20 20" : vb);
  wrap.innerHTML = `<svg width="${size}" height="${size}" viewBox="${useVb}" aria-hidden="true"><use href="#${sym}"/></svg>`;
  return wrap;
}

function inferModelMeta(opt) {
  const id = String(opt?.value || "");
  const hit = MODEL_PROFILE[id];
  if (hit) return { ...hit };

  const low = id.toLowerCase();
  if (low.includes("orchestrator")) {
    return { badge: "", group: "orch", brand: { sym: "i-layers", vb: "0 0 20 20" }, order: 99 };
  }
  if (low.includes("claude")) {
    return { badge: "", group: "third", brand: { img: "claude" }, order: 99 };
  }
  if (low.includes("gpt") || low.includes("o3") || low.includes("codex")) {
    return { badge: "", group: "third", brand: { sym: "b-openai" }, order: 99 };
  }
  if (low.includes("deepseek")) {
    return { badge: "", group: "third", brand: { img: "deepseek" }, order: 99 };
  }
  if (low.includes("qwen")) {
    return { badge: "", group: "third", brand: { img: "qwen" }, order: 99 };
  }
  if (low.includes("grok")) {
    return { badge: "", group: "third", brand: { sym: "b-grok" }, order: 99 };
  }
  if (low.includes("mistral")) {
    return { badge: "", group: "third", brand: { img: "mistral" }, order: 99 };
  }
  if (low.includes("llama") || low.includes("meta")) {
    return { badge: "", group: "third", brand: { img: "meta" }, order: 99 };
  }
  return { badge: "", group: "core", brand: { img: "gemini" }, order: 99 };
}

export function renderModelSheet() {
  const mOpt = getConfigOption("model");
  const isPick = state.modelSheetMode === "pickDefault";

  if ($("modelSheetTitle")) $("modelSheetTitle").textContent = isPick ? "选择默认模型" : "选择模型";
  if ($("modelSheetSub")) {
    $("modelSheetSub").textContent = isPick ? "点击模型设为新建会话的默认模型" : "";
    $("modelSheetSub").classList.toggle("hidden", !isPick);
  }

  const modelList = $("modelList");
  const mList = mOpt?.options || [];
  const q = ($("modelSearch")?.value || "").trim().toLowerCase();
  const groupFilter = state.modelGroupFilter || "all";
  if ($("modelSearchClear")) $("modelSearchClear").classList.toggle("hidden", !q);
  const groupTabs = $("modelGroupTabs");
  if (groupTabs) {
    groupTabs.querySelectorAll("button[data-mg]").forEach((btn) => {
      const active = btn.getAttribute("data-mg") === groupFilter;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
  }
  const curM = isPick ? (settings.defaultModel || "") : (mOpt ? mOpt.currentValue : "");

  if (modelList) {
    modelList.innerHTML = "";
    const enriched = mList
      .map((opt) => ({ opt, meta: inferModelMeta(opt) }))
      .filter(({ opt, meta }) => {
        if (groupFilter !== "all" && meta.group !== groupFilter) return false;
        if (!q) return true;
        return opt.name.toLowerCase().includes(q)
          || opt.value.toLowerCase().includes(q)
          || (meta.badge || "").toLowerCase().includes(q);
      });
    if ($("modelCount")) $("modelCount").textContent = String(enriched.length);

    if (!enriched.length) {
      modelList.appendChild(el("div", "sess-empty", mList.length ? "无匹配模型" : "正在加载模型列表…"));
      return;
    }

    const favList = Array.isArray(settings.favoriteModels) ? settings.favoriteModels : [];
    const favSet = new Set(favList);
    const favOrder = new Map(favList.map((id, idx) => [id, idx]));

    const favItems = enriched
      .filter((x) => favSet.has(x.opt.value))
      .sort((a, b) => (favOrder.get(a.opt.value) ?? 999) - (favOrder.get(b.opt.value) ?? 999));

    if (favItems.length) {
      const favHead = el("div", "model-group-head is-fav");
      const favTitle = el("span", "model-group-title");
      favTitle.innerHTML = svgIcon("star-fill", 11);
      favTitle.appendChild(el("span", null, "收藏"));
      favHead.appendChild(favTitle);
      favHead.appendChild(el("span", "tnum", String(favItems.length)));
      modelList.appendChild(favHead);

      const favWrap = el("div", "model-list");
      favItems.forEach(({ opt, meta }) => favWrap.appendChild(buildModelCard(opt, meta, opt.value === curM, isPick)));
      modelList.appendChild(favWrap);
    }

    const remaining = enriched.filter((x) => !favSet.has(x.opt.value));
    const groups = [
      { key: "core", title: "Gemini" },
      { key: "third", title: "Claude & 开源" },
      { key: "orch", title: "Orchestrator" },
    ];

    groups.forEach((g) => {
      const items = remaining
        .filter((x) => x.meta.group === g.key)
        .sort((a, b) => a.meta.order - b.meta.order);
      if (!items.length) return;
      if (groupFilter === "all" || favItems.length > 0) {
        const head = el("div", "model-group-head");
        head.appendChild(el("span", "model-group-title", g.title));
        head.appendChild(el("span", "tnum", String(items.length)));
        modelList.appendChild(head);
      }
      const wrap = el("div", "model-list");
      items.forEach(({ opt, meta }) => wrap.appendChild(buildModelCard(opt, meta, opt.value === curM, isPick)));
      modelList.appendChild(wrap);
    });
  }
}

function buildModelCard(opt, meta, isActive, isPick = false) {
  const isDefault = Boolean(settings.defaultModel && settings.defaultModel === opt.value);
  const isFav = Array.isArray(settings.favoriteModels) && settings.favoriteModels.includes(opt.value);
  const row = el("div", "model-item" + (isActive ? " active" : ""));
  row.setAttribute("role", "button");
  row.tabIndex = 0;

  const avatar = el("div", "model-avatar");
  avatar.setAttribute("aria-hidden", "true");
  avatar.appendChild(buildBrandIcon(meta.brand, 15));
  row.appendChild(avatar);

  const main = el("div", "model-item-main");
  const titleRow = el("div", "model-item-title-row");
  titleRow.appendChild(el("span", "model-item-name", opt.name));
  if (isDefault) titleRow.appendChild(el("span", "m-badge def", "默认"));
  if (meta.badge) titleRow.appendChild(el("span", "m-badge" + (meta.badge === "旗舰" ? " flagship" : ""), meta.badge));
  if (isActive) {
    const chk = el("span", "model-item-check");
    chk.setAttribute("aria-label", "当前选中");
    chk.innerHTML = svgIcon("check", 14);
    titleRow.appendChild(chk);
  }
  main.appendChild(titleRow);
  row.appendChild(main);

  const qInfo = findQuotaForModel(opt.value);
  const frac = qInfo ? qInfo.remainingFraction : null;
  const right = el("div", "model-item-right");
  if (qInfo?.maxTokens || typeof frac === "number") {
    const metaBox = el("div", "model-item-meta tnum");
    if (qInfo?.maxTokens) metaBox.appendChild(el("span", "model-meta-ctx", fmtTokens(qInfo.maxTokens)));
    if (qInfo?.maxTokens && typeof frac === "number") metaBox.appendChild(el("span", "model-meta-sep", "·"));
    if (typeof frac === "number") metaBox.appendChild(el("span", "model-q-pct " + quotaTone(frac), fmtPct(frac)));
    right.appendChild(metaBox);
  }

  const favBtn = el("button", "model-fav-btn" + (isFav ? " is-fav" : ""));
  favBtn.type = "button";
  favBtn.title = isFav ? "取消收藏" : "收藏模型";
  favBtn.setAttribute("aria-label", favBtn.title);
  favBtn.setAttribute("aria-pressed", isFav ? "true" : "false");
  favBtn.innerHTML = svgIcon(isFav ? "star-fill" : "star", 14);
  favBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const list = Array.isArray(settings.favoriteModels) ? settings.favoriteModels.slice() : [];
    const idx = list.indexOf(opt.value);
    if (idx >= 0) {
      list.splice(idx, 1);
      toast("已取消收藏：" + shortModelName(opt.name));
    } else {
      list.push(opt.value);
      toast("已收藏：" + shortModelName(opt.name));
    }
    settings.favoriteModels = list;
    saveSettings();
    renderModelSheet();
  });
  right.appendChild(favBtn);
  row.appendChild(right);

  const choose = () => {
    if (isPick) {
      settings.defaultModel = opt.value;
      settings.defaultModelName = opt.name;
      saveSettings();
      syncSettingsUI();
      closeSheet($("sheet"));
      toast("新会话默认模型：" + shortModelName(opt.name));
    } else {
      actions.setConfigOption("model", opt.value);
      closeSheet($("sheet"));
    }
  };
  row.addEventListener("click", choose);
  row.addEventListener("keydown", (e) => {
    if (e.target.closest(".model-fav-btn")) return;
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(); }
  });
  return row;
}

// ---------- Focused Quota Modal ----------
export function openQuotaModal() {
  renderQuotaView();
  openSheet($("consoleSheet"));
  actions.fetchQuota(false);
}

export function renderQuotaView() {
  renderConsoleQuota({
    onOpenSystem: () => {
      closeSheet($("consoleSheet"));
      openSettings("system");
    },
    onCompact: () => {
      closeSheet($("consoleSheet"));
      actions.compactSession();
    },
  });
}

// ---------- Settings (Two-level: Home Categories -> Detail Pane) ----------
function replayViewEnter(node) {
  if (!node || shouldReduceMotion()) return;
  node.classList.remove("view-enter");
  void node.offsetWidth;
  node.classList.add("view-enter");
}

export function backToSettingsHome() {
  state.settingsTab = "home";
  $("settingsHome")?.classList.remove("hidden");
  $("settingsDetail")?.classList.add("hidden");
  $("settingsBack")?.classList.add("hidden");
  if ($("settingsTitle")) $("settingsTitle").textContent = "设置";
  Object.values(SETTINGS_CATS).forEach((c) => $(c.pane)?.classList.add("hidden"));
  document.querySelectorAll(".settings-scroll, .settings-inner").forEach((el) => { el.scrollTop = 0; });
  renderSettingsAccount();
  refreshSettingsSummary();
  renderSettingsRail();
  replayViewEnter($("settingsHome"));
}

export function openSettingsCategory(cat) {
  const cfg = SETTINGS_CATS[cat];
  if (!cfg) {
    backToSettingsHome();
    return;
  }
  state.settingsTab = cat;
  $("settingsHome")?.classList.add("hidden");
  $("settingsDetail")?.classList.remove("hidden");
  $("settingsBack")?.classList.remove("hidden");
  if ($("settingsTitle")) $("settingsTitle").textContent = cfg.title;
  Object.entries(SETTINGS_CATS).forEach(([key, item]) => {
    $(item.pane)?.classList.toggle("hidden", key !== cat);
  });
  document.querySelectorAll(".settings-scroll, .settings-inner").forEach((el) => { el.scrollTop = 0; });
  renderSettingsRail();
  replayViewEnter($("settingsDetail"));
  if (cat === "system") {
    renderSettingsSystem();
    actions.fetchWorkspaceEnv(true);
  }
  if (["account", "general", "visual", "customizations", "browser", "system", "about"].includes(cat)) {
    renderDesktopSettings(cat);
  }
}

export function openSettings(tabName) {
  renderSettingsAccount();
  refreshSettingsSummary();
  if (tabName && SETTINGS_CATS[tabName]) {
    openSettingsCategory(tabName);
  } else {
    backToSettingsHome();
  }
  openSheet($("appearance"));
}

export function switchSettingsTab(tab) {
  openSettingsCategory(tab);
}

export function initSettingsScrollSpy() {
  // No-op: replaced by 2-level categorized settings navigation.
}

export function renderSettingsAccount() {
  const email = state.quota?.account?.email || "";
  if ($("setAccAvatar")) $("setAccAvatar").textContent = (email || "A").charAt(0).toUpperCase();
  if ($("setAccEmail")) $("setAccEmail").textContent = email || "本地工作区";
  if ($("setAccTier")) $("setAccTier").textContent = state.quota?.tier?.name || "ACP";
  if ($("setAccQuotaSummary")) {
    $("setAccQuotaSummary").textContent = formatQuotaSummaryChip(state.quota) || "暂无额度信息";
  }
}

export function renderSettingsSystem() {
  const box = $("settingsSystemBox");
  if (!box) return;
  box.innerHTML = "";

  // 1. Termux Bridge & Keepalive
  const h = state.health;
  const hSec = el("section", "set-group");
  hSec.appendChild(el("div", "set-group-title", "Termux 桥接与后台保活"));
  const hCard = el("div", "c-card");
  if (h) {
    const hRow = el("div", "c-account-row");
    const hLeft = el("div");
    hLeft.appendChild(el("div", "c-list-title", `桥接 pid=${h.pid || "—"} · agy pid=${h.agy?.pid || "—"}`));
    const bgCnt = h.bgTasks ?? 0;
    const wlText = h.wakelockNeeded ? "活跃保活锁" : "空闲省电";
    const notifText = h.notifyEnabled === false ? "通知已关" : (h.termuxNotifyAvailable === false ? "仅网页通知" : "Android通知就绪");
    hLeft.appendChild(el("div", "c-sub tnum", `运行 ${h.uptimeSec || 0}s · 活跃回合 ${h.activeTurns || 0} · 后台任务 ${bgCnt} · WS ${h.clients || 0} · 重启 ${h.restarts || 0}`));
    hLeft.appendChild(el("div", "c-sub", `${wlText} · ${notifText}`));
    if (h.translate) {
      const tr = h.translate;
      const st = tr.stats || {};
      const trStatus = !tr.available
        ? "缺少 api_key"
        : !tr.enabled
          ? "已关闭"
          : (st.apiCalls > 0 ? `均耗 ${(st.avgLatencyMs / 1000).toFixed(1)}s · 命中 ${st.cacheHits || 0}/${(st.cacheHits || 0) + (st.apiCalls || 0)}` : `就绪 · 缓存 ${tr.cacheCount || 0} 条`);
      hLeft.appendChild(el("div", "c-sub tnum", `思考翻译：${tr.model || "deepseek-v4.1-flash"} (${trStatus})`));
    } else {
      hLeft.appendChild(el("div", "c-sub", "思考翻译：等待重启桥接服务生效"));
    }
    hRow.appendChild(hLeft);
    hRow.appendChild(el("span", "c-tier-pill" + (h.keepalive ? " paid" : ""), h.keepalive ? "保活守护中" : "单进程"));
    hCard.appendChild(hRow);
  } else {
    hCard.appendChild(el("div", "c-sub", "暂未获取到 /health 状态"));
  }
  hSec.appendChild(hCard);
  box.appendChild(hSec);

  // 2. Maintenance Actions
  const actSec = el("section", "set-group");
  actSec.appendChild(el("div", "set-group-title", "服务维护与诊断操作"));

  const row1 = el("button", "c-list-row");
  row1.type = "button";
  row1.appendChild(el("div", "c-list-main")).appendChild(el("div", "c-list-title", "强制刷新 Google 配额与 OAuth 状态"));
  row1.appendChild(el("span", "c-tag", "刷新"));
  row1.addEventListener("click", () => { actions.fetchQuota(true); toast("已强制刷新配额"); });
  actSec.appendChild(row1);

  const row2 = el("button", "c-list-row");
  row2.type = "button";
  row2.appendChild(el("div", "c-list-main")).appendChild(el("div", "c-list-title", "更新 Service Worker 并重连 WebSocket"));
  row2.appendChild(el("span", "c-tag", "重连"));
  row2.addEventListener("click", () => {
    if (navigator.serviceWorker) {
      navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.update()));
    }
    actions.reconnectWs();
    toast("已触发重连与缓存校验");
  });
  actSec.appendChild(row2);

  const row3 = el("button", "c-list-row");
  row3.type = "button";
  const r3Main = el("div", "c-list-main");
  r3Main.appendChild(el("div", "c-list-title", "重启 ACP 桥接服务"));
  r3Main.appendChild(el("div", "c-list-desc", "应用后端配置或恢复异常进程（会断开当前连接约 3 秒）"));
  row3.appendChild(r3Main);
  row3.appendChild(el("span", "c-tag", "重启"));
  row3.addEventListener("click", () => actions.restartBridge());
  actSec.appendChild(row3);
  box.appendChild(actSec);

  // 3. Google ACP Capabilities
  const aSec = el("section", "set-group");
  aSec.appendChild(el("div", "set-group-title", "Google Antigravity ACP 服务器能力"));
  const aCard = el("div", "c-card");
  const info = state.agentInfo;
  aCard.appendChild(el("div", "c-list-title", info ? `${info.name} v${info.version || ""}` : "Antigravity ACP"));
  const caps = state.agentCapabilities || {};
  const capTags = [
    caps.loadSession ? "会话恢复" : null,
    caps.promptCapabilities?.image ? "多模态识图" : null,
    caps.promptCapabilities?.embeddedContext ? "内嵌上下文" : null,
    caps.sessionCapabilities?.additionalDirectories ? "多目录工作区" : null,
    caps._meta?.antigravity?.tier ? "Tier 同步" : null,
  ].filter(Boolean);
  aCard.appendChild(el("div", "c-sub", capTags.length ? "已协商能力：" + capTags.join(" · ") : "等待 ACP 握手能力列表"));
  const maxTok = activeMaxTokens();
  const used = state.usage?.used || 0;
  aCard.appendChild(el("div", "c-sub tnum", `当前模型上下文上限：${fmtTokens(maxTok)}（已用 ${fmtTokens(used)}）`));
  aSec.appendChild(aCard);
  box.appendChild(aSec);

  // 4. Quick Workspace Switch & Git Diff
  const env = state.env;
  const wsSec = el("section", "set-group");
  wsSec.appendChild(el("div", "set-group-title", "工作区切换与 Git 变更"));
  const wsCard = el("div", "c-card");
  wsCard.appendChild(el("div", "c-list-title", "当前目录：" + (state.sessionCwd || settings.defaultCwd)));
  wsCard.appendChild(el("div", "c-sub", "Session ID：" + (state.sessionId || "—")));
  const pills = el("div", "ws-pills");
  getAllWorkspaceChoices().forEach((w) => {
    const p = el("button", "ws-pill" + (w === state.sessionCwd ? " active" : ""), shortWs(w));
    p.type = "button";
    p.addEventListener("click", () => {
      settings.defaultCwd = w;
      saveSettings();
      syncSettingsUI();
      closeSheet($("appearance"));
      actions.newSession(w);
      toast("已在 " + shortWs(w) + " 新建会话");
    });
    pills.appendChild(p);
  });
  wsCard.appendChild(pills);
  wsSec.appendChild(wsCard);

  if (env?.git?.isGit) {
    const gFiles = env.git.files || [];
    if (!gFiles.length) {
      const cleanCard = el("div", "c-card c-sub", "Git 工作区干净，无未提交变更");
      cleanCard.style.marginTop = "8px";
      wsSec.appendChild(cleanCard);
    } else {
      gFiles.forEach((f) => {
        const r = el("button", "c-list-row");
        r.type = "button";
        r.style.marginTop = "6px";
        const m = el("div", "c-list-main");
        m.appendChild(el("div", "c-list-title", f.path));
        r.appendChild(m);
        r.appendChild(el("span", "c-tag", f.status));
        r.addEventListener("click", () => openDiffViewer(state.sessionCwd || settings.defaultCwd, f.path));
        wsSec.appendChild(r);
      });
    }
  }
  box.appendChild(wsSec);

  if (!env) return;

  // 5. Rules
  const rSec = el("section", "set-group");
  rSec.appendChild(el("div", "set-group-title", "规则与记忆文件（点击在侧栏阅读）"));
  if (!env.rules?.length) {
    rSec.appendChild(el("div", "c-card c-sub", "当前未发现 GEMINI.md / AGENTS.md"));
  } else {
    env.rules.forEach((ru) => {
      const row = el("button", "c-list-row");
      row.type = "button";
      const main = el("div", "c-list-main");
      main.appendChild(el("div", "c-list-title", ru.label));
      main.appendChild(el("div", "c-list-desc tnum", `${shortWs(ru.path)} · ${fmtSize(ru.size)}`));
      row.appendChild(main);
      row.appendChild(el("span", "c-tag", ru.scope === "global" ? "全局" : "工作区"));
      row.addEventListener("click", () => openFileViewer(ru.label, ru.path));
      rSec.appendChild(row);
    });
  }
  box.appendChild(rSec);

  // 6. MCP & Plugins
  const mSec = el("section", "set-group");
  mSec.appendChild(el("div", "set-group-title", "MCP Servers & Plugins"));
  if (!env.mcpServers?.length && !env.plugins?.length) {
    mSec.appendChild(el("div", "c-card c-sub", "暂无额外 MCP Server 或插件"));
  } else {
    (env.mcpServers || []).forEach((mc) => {
      const row = el("div", "c-list-row");
      const main = el("div", "c-list-main");
      main.appendChild(el("div", "c-list-title", mc.name));
      if (mc.command) main.appendChild(el("div", "c-list-desc", mc.command));
      row.appendChild(main);
      row.appendChild(el("span", "c-tag", mc.disabled ? "已禁用" : "MCP"));
      mSec.appendChild(row);
    });
    (env.plugins || []).forEach((pl) => {
      const row = el("div", "c-list-row");
      const main = el("div", "c-list-main");
      main.appendChild(el("div", "c-list-title", String(pl)));
      row.appendChild(main);
      row.appendChild(el("span", "c-tag", "Plugin"));
      mSec.appendChild(row);
    });
  }
  box.appendChild(mSec);

  // 7. Skills
  const sSec = el("section", "set-group");
  const skills = env.skills || [];
  const sHead = el("div", "c-section-head");
  sHead.appendChild(el("span", null, "已加载 Skills（点击插入命令）"));
  sHead.appendChild(el("span", "tnum", skills.length + " 个"));
  sSec.appendChild(sHead);
  skills.forEach((sk) => {
    const row = el("button", "c-list-row");
    row.type = "button";
    const main = el("div", "c-list-main");
    main.appendChild(el("div", "c-list-title", "/" + sk.name));
    if (sk.description) main.appendChild(el("div", "c-list-desc", sk.description));
    row.appendChild(main);
    row.appendChild(el("span", "c-tag", sk.scope === "builtin" ? "内置" : sk.scope === "workspace" ? "工作区" : "用户"));
    row.addEventListener("click", () => {
      closeSheet($("appearance"));
      actions.insertCommandText("/" + sk.name + " ");
    });
    sSec.appendChild(row);
  });
  box.appendChild(sSec);
}

// ---------- Artifact / Diff / Rule Viewer ----------
export function openArtifactViewer(sessionId, file) {
  closeSheet($("appearance"));
  closeSheet($("consoleSheet"));
  openArtifactInSidebar(sessionId, file);
}

export function openDiffViewer(cwd, file) {
  closeSheet($("appearance"));
  closeSheet($("consoleSheet"));
  openDiffInSidebar(cwd, file);
}

export function openFileViewer(title, filePath) {
  closeSheet($("appearance"));
  closeSheet($("consoleSheet"));
  openFileInSidebar(title, filePath);
}

export function openWorkspaceSidebar() {
  openSidebar("browse");
}

// ---------- Sessions Drawer & Slash Sheet ----------
export function renderSessionFilters() {
  const box = $("sessFilters");
  if (!box) return;
  box.innerHTML = "";
  const chips = [{ key: "all", label: "全部" }];
  (state.workspaces || PRESET_WORKSPACES).forEach((w) => chips.push({ key: w, label: shortWs(w) }));
  chips.forEach((c) => {
    const b = el("button", "filter-chip" + (state.filterWs === c.key ? " active" : ""), c.label);
    b.type = "button";
    b.setAttribute("data-w", c.key);
    box.appendChild(b);
  });
}

const COLLAPSED_PROJECTS_KEY = "harness_collapsed_projects_v1";

function loadCollapsedProjects() {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_PROJECTS_KEY) || "[]");
    return new Set(Array.isArray(raw) ? raw.filter((x) => typeof x === "string") : []);
  } catch { return new Set(); }
}

function saveCollapsedProjects(set) {
  try { localStorage.setItem(COLLAPSED_PROJECTS_KEY, JSON.stringify(Array.from(set))); } catch {}
}

function sessionProjectCwd(s) {
  return (Array.isArray(s.cwds) && s.cwds.length ? s.cwds[0] : s.cwd) || "";
}

function sessionUpdatedKey(s) {
  return String(s.updatedAt || "");
}

export function renderSessionsDrawer() {
  const listEl = $("sessList");
  if (!listEl) return;
  const q = ($("sessSearch")?.value || "").trim().toLowerCase();
  const pinnedSet = new Set(settings.pinnedSessions || []);
  const filtered = state.sessions.filter((s) => {
    if (state.filterWs !== "all") {
      const cwds = Array.isArray(s.cwds) && s.cwds.length ? s.cwds : [s.cwd];
      if (!cwds.includes(state.filterWs)) return false;
    }
    if (q) {
      const hay = `${s.title || ""} ${s.preview || ""} ${s.cwd || ""} ${s.sessionId || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  if ($("sessCount")) $("sessCount").textContent = " · " + filtered.length;
  listEl.innerHTML = "";
  if (!filtered.length) {
    listEl.appendChild(el("div", "sess-empty", "暂无匹配的会话"));
    return;
  }

  // Searching always reveals matches, even inside collapsed project groups.
  const collapsed = q ? new Set() : loadCollapsedProjects();

  const renderItem = (s) => {
    const title = pickChineseSessionTitle(s.displayTitle || s.title, s.preview);
    const wrap = el("div", "drawer-item-wrap");
    const item = el("button", "drawer-item-btn" + (s.sessionId === state.sessionId ? " active" : ""));
    item.type = "button";
    item.appendChild(el("div", "drawer-item-title", title || s.sessionId.slice(0, 8)));
    if (s.preview && s.preview !== title) item.appendChild(el("div", "drawer-item-preview", s.preview));
    const meta = el("div", "drawer-item-meta");
    if (s.busy) meta.appendChild(el("span", "drawer-busy-tag", "运行中"));
    meta.appendChild(el("span", "drawer-cwd-tag", shortWs(s.cwd)));
    if (s.stepCount) meta.appendChild(el("span", "tnum", s.stepCount + "步"));
    if (s.artifactCount) meta.appendChild(el("span", "tnum", s.artifactCount + "产物"));
    const timeStr = s.updatedAt ? (fmtResetLocal(s.updatedAt) || String(s.updatedAt).replace("T", " ").slice(5, 16)) : "";
    if (timeStr) meta.appendChild(el("span", "tnum", timeStr));
    item.appendChild(meta);
    item.addEventListener("click", () => {
      closeSheet($("sessions"));
      actions.loadSession(s.sessionId, s.cwd, title);
    });

    const isPinned = pinnedSet.has(s.sessionId);
    const pinBtn = el("button", "drawer-pin-btn" + (isPinned ? " pinned" : ""));
    pinBtn.type = "button";
    pinBtn.title = isPinned ? "取消置顶" : "置顶会话";
    pinBtn.setAttribute("aria-label", pinBtn.title);
    pinBtn.innerHTML = svgIcon(isPinned ? "star-fill" : "star", 13);
    pinBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const cur = new Set(settings.pinnedSessions || []);
      if (cur.has(s.sessionId)) cur.delete(s.sessionId);
      else cur.add(s.sessionId);
      settings.pinnedSessions = Array.from(cur);
      saveSettings();
      renderSessionsDrawer();
    });

    wrap.appendChild(item);
    wrap.appendChild(pinBtn);
    listEl.appendChild(wrap);
  };

  const addGroup = (key, label, icon, items) => {
    const running = items.filter((s) => s.busy).length;
    const head = el("button", "sess-project-head" + (collapsed.has(key) ? " collapsed" : ""));
    head.type = "button";
    head.setAttribute("aria-expanded", String(!collapsed.has(key)));
    const chev = svgIcon("chev-down", 11).replace('class="ico"', 'class="ico sess-project-chev"');
    head.innerHTML = chev + svgIcon(icon, 12);
    head.appendChild(el("span", "sess-project-name", label));
    head.appendChild(el("span", "sess-project-count tnum", String(items.length)));
    if (running) head.appendChild(el("span", "sess-project-busy", running + " 运行中"));
    head.addEventListener("click", () => {
      const next = loadCollapsedProjects();
      if (next.has(key)) next.delete(key);
      else next.add(key);
      saveCollapsedProjects(next);
      renderSessionsDrawer();
    });
    listEl.appendChild(head);
    if (collapsed.has(key)) return;
    items.forEach(renderItem);
  };

  const pinnedItems = filtered
    .filter((s) => pinnedSet.has(s.sessionId))
    .sort((a, b) => sessionUpdatedKey(b).localeCompare(sessionUpdatedKey(a)));
  if (pinnedItems.length) addGroup("__pinned__", "置顶", "star-fill", pinnedItems);

  const projectGroups = new Map();
  filtered.filter((s) => !pinnedSet.has(s.sessionId)).forEach((s) => {
    const cwd = sessionProjectCwd(s);
    const key = cwd || "__none__";
    let group = projectGroups.get(key);
    if (!group) {
      group = { key, cwd, items: [] };
      projectGroups.set(key, group);
    }
    group.items.push(s);
  });

  Array.from(projectGroups.values())
    .sort((a, b) => {
      const latestA = a.items.reduce((m, s) => (sessionUpdatedKey(s) > m ? sessionUpdatedKey(s) : m), "");
      const latestB = b.items.reduce((m, s) => (sessionUpdatedKey(s) > m ? sessionUpdatedKey(s) : m), "");
      return latestB.localeCompare(latestA) || (a.cwd || "").localeCompare(b.cwd || "");
    })
    .forEach((group) => {
      group.items.sort((a, b) => sessionUpdatedKey(b).localeCompare(sessionUpdatedKey(a)));
      addGroup(group.key, group.cwd ? shortWs(group.cwd) : "未指定项目", "folder", group.items);
    });
}

export function renderSlashSheet() {
  const list = $("slashList");
  const q = ($("slashSearch")?.value || "").trim().toLowerCase();
  list.innerHTML = "";
  const cmds = state.commands?.length ? state.commands : [
    { name: "goal", description: "持续执行直到达成目标" },
    { name: "compact", description: "压缩上下文释放空间" },
    { name: "plan", description: "先制定步骤计划再实施" },
    { name: "grill-me", description: "交互式对齐关键设计决策" },
  ];
  const filtered = cmds.filter((c) =>
    !q || String(c.name || "").toLowerCase().includes(q) || String(c.description || "").toLowerCase().includes(q)
  );
  if ($("slashSub")) $("slashSub").textContent = `共 ${cmds.length} 个命令与技能 · 点击插入输入框`;
  filtered.forEach((c) => {
    const row = el("button", "slash-item");
    row.type = "button";
    row.appendChild(el("span", "slash-cmd", "/" + c.name));
    row.appendChild(el("span", "slash-desc", c.description || ""));
    row.addEventListener("click", () => {
      closeSheet($("slash"));
      if (c.name === "compact") actions.compactSession();
      else actions.insertCommandText("/" + c.name + " ");
    });
    list.appendChild(row);
  });
}

export function openImageViewer(src) {
  if (!src) return;
  $("imgViewerImg").src = src;
  $("imgViewerSave").href = src;
  openAnimatedLayer($("imgViewer"));
}
