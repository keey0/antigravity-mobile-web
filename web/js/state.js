export const HOME_DIR = "/data/data/com.termux/files/home";
export const AGY_DIR = HOME_DIR + "/workspace";
export const AGENT_UI_DIR = HOME_DIR + "/agent-ui";
export const PROJECTS_DIR = HOME_DIR + "/projects";
export const OPENCODE_MOBILE_DIR = HOME_DIR + "/opencode-mobile";
export const AI_DOCS_DIR = "/storage/emulated/0/AI相关文档";
export const PRESET_WORKSPACES = [AGY_DIR, PROJECTS_DIR, AGENT_UI_DIR, OPENCODE_MOBILE_DIR];

export const THEME_OPTIONS = ["glacier-light", "glacier-dark", "oled-ink", "alabaster", "graphite", "auto"];
export const LIGHT_THEMES = new Set(["glacier-light", "alabaster"]);
export const ACCENT_OPTIONS = ["glacier", "sky", "cobalt", "verdigris", "iris", "mono"];
export const ART_THEME_DEFAULT_ACCENT = {};

const LEGACY_THEME_MAP = {
  dark: "glacier-dark",
  "aurora-night": "glacier-dark",
  obsidian: "glacier-dark",
  "cyber-obsidian": "oled-ink",
  "warm-slate": "glacier-dark",
  "art-deco": "glacier-dark",
  light: "glacier-light",
  "aurora-day": "glacier-light",
  "warm-paper": "glacier-light",
  "liquid-glass": "glacier-light",
  linen: "glacier-light",
  morandi: "glacier-light",
  nordic: "glacier-light",
};

const LEGACY_ACCENT_MAP = {
  nebula: "glacier",
  indigo: "cobalt",
  cobalt: "cobalt",
  emerald: "verdigris",
  teal: "glacier",
  aurora: "glacier",
  "aurora-lime": "verdigris",
  sunset: "sky",
  amber: "glacier",
  "royal-gold": "glacier",
  brass: "glacier",
  champagne: "glacier",
  "mist-blue": "sky",
  cyber: "sky",
  sakura: "sky",
  rose: "sky",
  cinnabar: "cobalt",
  violet: "iris",
  holo: "iris",
  graphite: "mono",
  slate: "mono",
};

export const DEFAULT_SETTINGS = {
  theme: "glacier-light",
  font: "normal",
  density: "normal",
  accent: "glacier",
  wrap: true,
  expandThinking: false,
  translateThinking: true,
  translateTools: true,
  autoCollapseTools: true,
  insertMode: "direct",
  enterToSend: "auto",
  haptics: false,
  autoCompact: true,
  autoCompactPct: 45,
  bootRestore: true,
  autoApprove: true,
  interfaceLayout: "software",
  conversationWidth: "default",
  artifactWidth: "default",
  defaultCwd: AGY_DIR,
  customWorkspaces: [],
  pinnedSessions: [],
  favoriteModels: [],
  defaultModel: "",
  defaultModelName: "",
  defaultThoughtLevel: "",
  defaultMode: "",
  notifyAndroid: true,
  notifyWeb: false,
  notifyOnlyHidden: true,
  notifyMinSec: 10,
  notifySound: true,
  notifyVibrate: true,
  screenWakeLock: false,
  motionEffects: true,
  cwdMigrated: true,
  accentMigratedV2: true,
  cleanLayoutV3: true,
  prismThemeV4: true,
  datumThemeV5: true,
  glacierThemeV6: true,
};

export function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem("agy_settings_v1") || "{}");
    const merged = Object.assign({}, DEFAULT_SETTINGS, raw || {});
    if (!raw || !raw.cwdMigrated) {
      if (!raw || !raw.defaultCwd || raw.defaultCwd === HOME_DIR || raw.defaultCwd === DSH_DIR) {
        merged.defaultCwd = AGY_DIR;
      }
      merged.cwdMigrated = true;
    }
    if (!raw || !raw.glacierThemeV6) {
      if (raw && raw.theme && !raw.prevThemeBeforeGlacier) {
        merged.prevThemeBeforeGlacier = raw.theme;
      }
      if (raw && raw.accent && !raw.prevAccentBeforeGlacier) {
        merged.prevAccentBeforeGlacier = raw.accent;
      }
      merged.theme = "glacier-light";
      merged.accent = "glacier";
      merged.glacierThemeV6 = true;
    }
    merged.theme = LEGACY_THEME_MAP[merged.theme] || merged.theme || "glacier-light";
    merged.accent = LEGACY_ACCENT_MAP[merged.accent] || merged.accent || "glacier";
    delete merged.liquidGlass;
    if (!THEME_OPTIONS.includes(merged.theme)) merged.theme = "glacier-light";
    if (!ACCENT_OPTIONS.includes(merged.accent)) merged.accent = "glacier";
    if (!Array.isArray(merged.customWorkspaces)) merged.customWorkspaces = [];
    if (!Array.isArray(merged.pinnedSessions)) merged.pinnedSessions = [];
    merged.favoriteModels = Array.isArray(merged.favoriteModels)
      ? Array.from(new Set(merged.favoriteModels.filter((x) => typeof x === "string" && x.trim())))
      : [];
    if (!["direct", "queue"].includes(merged.insertMode)) merged.insertMode = "direct";
    if (!["auto", "button", "always"].includes(merged.enterToSend)) merged.enterToSend = "auto";
    if (!["software", "knowledge"].includes(merged.interfaceLayout)) merged.interfaceLayout = "software";
    if (!["narrow", "default", "wide"].includes(merged.conversationWidth)) merged.conversationWidth = "default";
    if (!["default", "wide", "fill"].includes(merged.artifactWidth)) merged.artifactWidth = "default";
    if (typeof merged.translateThinking !== "boolean") merged.translateThinking = true;
    if (typeof merged.translateTools !== "boolean") merged.translateTools = true;
    if (typeof merged.autoCompact !== "boolean") merged.autoCompact = true;
    {
      const pct = Math.round(Number(merged.autoCompactPct));
      merged.autoCompactPct = Number.isFinite(pct) ? Math.min(95, Math.max(15, pct)) : 45;
    }
    merged.accentMigratedV2 = true;
    merged.cleanLayoutV3 = true;
    merged.prismThemeV4 = true;
    try { localStorage.setItem("agy_settings_v1", JSON.stringify(merged)); } catch {}
    return merged;
  } catch {
    return Object.assign({}, DEFAULT_SETTINGS);
  }
}

export const settings = loadSettings();

export function saveSettings() {
  settings.favoriteModels = Array.isArray(settings.favoriteModels)
    ? Array.from(new Set(settings.favoriteModels.filter((x) => typeof x === "string" && x.trim())))
    : [];
  settings.cwdMigrated = true;
  settings.accentMigratedV2 = true;
  settings.cleanLayoutV3 = true;
  settings.prismThemeV4 = true;
  settings.datumThemeV5 = true;
  settings.glacierThemeV6 = true;
  try { localStorage.setItem("agy_settings_v1", JSON.stringify(settings)); } catch {}
}

export function resetSettingsToDefault() {
  const keepPins = Array.isArray(settings.pinnedSessions) ? settings.pinnedSessions.slice() : [];
  Object.assign(settings, DEFAULT_SETTINGS, { pinnedSessions: keepPins });
  saveSettings();
}

export const state = {
  connected: false,
  busy: false,
  historyDeferred: false,
  bgWaiting: false,
  bgRunning: false,
  bgTaskCount: 0,
  bgTasks: [],
  unreadDone: 0,
  disconnectedWhileBusy: false,
  replaying: false,
  loadingSession: false,
  sessionId: "",
  sessionCwd: settings.defaultCwd || AGY_DIR,
  sessionTitle: "新会话",
  messages: [],
  sessions: [],
  workspaces: PRESET_WORKSPACES.slice(),
  configOptions: [],
  models: null,
  modes: null,
  commands: [],
  usage: null,
  quota: null,
  env: null,
  health: null,
  agentInfo: null,
  agentCapabilities: null,
  settingsTab: "home",
  follow: true,
  filterWs: "all",
  pendingAttachments: [],
  queuedPrompt: null, // 当前会话正在排队的发送载荷（与 queuedPrompts 同步）
  queuedPrompts: new Map(), // sessionId -> { rawText, fullText, promptBlocks, thumbs, isCompact }
  queuedCompacts: new Map(), // sessionId -> { rawText, fullText, promptBlocks, thumbs, isCompact } 排队压缩
  queuedCompact: null, // 当前会话正在排队的压缩载荷（与 queuedCompacts 同步）
  pendingRefillMsgId: "",
  currentArtifactText: "",
  modelSheetMode: "session",
  modelGroupFilter: "all",
  turnId: "",
  turnSeq: 0,
  appliedSeqs: new Set(),
  pendingSeqMap: new Map(),
  telemetry: {
    liveTurnStartMs: 0,
    liveFirstTokenMs: 0,
    liveOutputChars: 0,
    localTurnCount: 0,
  },
};

const CJK_RE = /[\u4e00-\u9fff]/;
const BOILERPLATE_TITLES = new Map([
  ["new session", "新对话"],
  ["new conversation", "新对话"],
  ["new chat", "新对话"],
  ["hello", "日常对话"],
  ["hi", "日常对话"],
  ["hey", "日常对话"],
  ["greeting", "日常对话"],
  ["greetings", "日常对话"],
  ["untitled", "未命名对话"],
  ["untitled session", "未命名对话"],
  ["untitled conversation", "未命名对话"],
  ["untitled chat", "未命名对话"],
]);
const PREVIEW_NOISE_RE = /<[^>]*>|\[引用[^\]]*\]|[`*#>]/g;

function tidyTitle(value) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
}

export function pickChineseSessionTitle(title, preview) {
  const cleanTitle = tidyTitle(title);
  const key = cleanTitle.toLowerCase();
  if (BOILERPLATE_TITLES.has(key)) return BOILERPLATE_TITLES.get(key);
  if (CJK_RE.test(cleanTitle)) return cleanTitle;

  const rawPreview = String(preview == null ? "" : preview);
  if (CJK_RE.test(rawPreview)) {
    const cleaned = tidyTitle(rawPreview.replace(PREVIEW_NOISE_RE, " "));
    if (cleaned) {
      const chars = Array.from(cleaned);
      return chars.length > 26 ? chars.slice(0, 26).join("") + "…" : cleaned;
    }
  }
  return cleanTitle || "新对话";
}

export function resetTurnSync() {
  state.turnId = "";
  state.turnSeq = 0;
  state.appliedSeqs.clear();
  state.pendingSeqMap.clear();
}

export function resetLiveTurnTelemetry() {
  state.telemetry.liveTurnStartMs = 0;
  state.telemetry.liveFirstTokenMs = 0;
  state.telemetry.liveOutputChars = 0;
  state.telemetry.localTurnCount = 0;
}

export function recordLiveTurnChunk(kind, textLen) {
  const t = state.telemetry;
  const now = Date.now();
  const k = String(kind || "").toLowerCase();
  if (k === "start" || k === "turn") {
    t.liveTurnStartMs = now;
    t.liveFirstTokenMs = 0;
    t.liveOutputChars = 0;
    t.localTurnCount += 1;
    return t;
  }
  if (!t.liveTurnStartMs) t.liveTurnStartMs = now;
  const first = k === "first" || k === "first_token" || k === "firsttoken" || k === "first-token";
  if (first || !t.liveFirstTokenMs) t.liveFirstTokenMs = now;
  const n = Math.max(0, Number(textLen) || 0);
  if (n > 0) t.liveOutputChars += n;
  return t;
}

export function loadDraft(sessionId) {
  try {
    const map = JSON.parse(localStorage.getItem("agy_drafts_v1") || "{}");
    const key = sessionId || "__new__";
    return typeof map[key] === "string" ? map[key] : "";
  } catch {
    return "";
  }
}

export function saveDraft(sessionId, text) {
  try {
    const map = JSON.parse(localStorage.getItem("agy_drafts_v1") || "{}");
    const key = sessionId || "__new__";
    const val = String(text || "");
    if (val) map[key] = val.slice(0, 12000);
    else delete map[key];
    const keys = Object.keys(map);
    if (keys.length > 25) delete map[keys[0]];
    localStorage.setItem("agy_drafts_v1", JSON.stringify(map));
  } catch {}
}

export const $ = (id) => document.getElementById(id);

export function el(tag, cls, text) {
  const d = document.createElement(tag);
  if (cls) d.className = cls;
  if (text != null) d.textContent = text;
  return d;
}

export function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;"
  );
}

export function svgIcon(name, size = 16) {
  return `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

export function shortWs(p) {
  if (!p) return "~/workspace";
  if (p === HOME_DIR) return "~";
  if (p.startsWith(HOME_DIR + "/")) return "~/" + p.slice(HOME_DIR.length + 1);
  return p;
}

export function fmtSize(n) {
  if (n == null) return "";
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KB";
  return (n / 1048576).toFixed(1) + " MB";
}

export function fmtTokens(n, compact = false) {
  if (!n && n !== 0) return "—";
  if (compact && n >= 999500) {
    const m = n / 1000000;
    return (m >= 10 ? Math.round(m) : Number(m.toFixed(1))) + "M";
  }
  if (n >= 1000000) return (n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 1) + "M";
  if (n >= 1000) return Math.round(n / 1000) + "k";
  return String(n);
}

/** Format context usage with thousand-level decimal precision (e.g. 302.4k, 1.05M). */
export function fmtContextTokens(n) {
  if (n == null || !Number.isFinite(n)) return "—";
  const v = Math.max(0, n);
  if (v >= 1000000) return (v / 1000000).toFixed(2).replace(/\.?0+$/, "") + "M";
  if (v >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, "") + "k";
  return String(Math.round(v));
}

/** Format context window limit cleanly (e.g. 1048576 / 1000000 -> 1M, 200000 -> 200k). */
export function fmtContextLimit(n) {
  if (!n || !Number.isFinite(n)) return "";
  if (n >= 1000000 && n < 1050000) return "1M";
  if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1000) return Math.round(n / 1000) + "k";
  return String(Math.round(n));
}

/** Format DSH-style throughput without trailing decimal at >= 10 tok/s. */
export function fmtTps(tps) {
  if (tps == null || !Number.isFinite(tps) || tps <= 0) return "";
  return tps >= 10 ? String(Math.round(tps)) : String(Math.round(tps * 10) / 10);
}

/** Format cache hit percentage without rounding a partial hit up to 100%. */
export function fmtHitPercent(cacheRead, promptDenom) {
  if (!promptDenom || promptDenom <= 0) return null;
  const ratio = Math.max(0, Math.min(1, cacheRead / promptDenom));
  if (cacheRead >= promptDenom) return "100%";
  const pct = ratio * 100;
  const rounded = Math.round(pct);
  if (rounded < 100) return `${rounded}%`;
  const oneDec = Math.floor(pct * 10) / 10;
  if (oneDec < 100) return `${oneDec}%`;
  const twoDec = Math.floor(pct * 100) / 100;
  return `${Math.min(twoDec, 99.99)}%`;
}

export function fmtDuration(ms) {
  if (ms == null || ms < 0) return "";
  if (ms < 1000) return Math.round(ms) + "ms";
  return (ms / 1000).toFixed(1) + "s";
}

export function haptic(ms = 12) {
  if (!settings.haptics) return;
  try { if (navigator.vibrate) navigator.vibrate(ms); } catch {}
}

let toastTimer = null;
let toastHideTimer = null;
export function toast(text, level = "") {
  const toastEl = $("toast");
  if (!toastEl) return;
  clearTimeout(toastTimer);
  clearTimeout(toastHideTimer);
  toastEl.textContent = text || "";
  toastEl.className = "toast lg-glass" + (level ? " " + level : "");
  void toastEl.offsetWidth;
  toastEl.classList.add("is-open");
  window.LiquidGlass?.refresh(toastEl);
  toastTimer = setTimeout(() => {
    if (shouldReduceMotion()) {
      toastEl.classList.remove("is-open", "closing");
      toastEl.classList.add("hidden");
      window.LiquidGlass?.refresh(toastEl);
      return;
    }
    toastEl.classList.remove("is-open");
    toastEl.classList.add("closing");
    toastHideTimer = setTimeout(() => {
      toastEl.classList.remove("closing");
      toastEl.classList.add("hidden");
      window.LiquidGlass?.refresh(toastEl);
    }, 220);
  }, 2600);
}

export function copyText(text, btn, feedbackText = "已复制到剪贴板") {
  const val = String(text == null ? "" : text);
  const done = () => {
    haptic(10);
    if (btn) {
      const lbl = btn.querySelector(".lbl");
      const old = lbl ? lbl.textContent : "";
      if (lbl) lbl.textContent = "已复制";
      else toast(feedbackText);
      btn.classList.add("copied");
      setTimeout(() => {
        if (lbl) lbl.textContent = old || "复制";
        btn.classList.remove("copied");
      }, 1400);
    } else {
      toast(feedbackText);
    }
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(val).then(done).catch(() => { fallbackCopy(val); done(); });
  } else {
    fallbackCopy(val);
    done();
  }
}

function fallbackCopy(val) {
  const ta = document.createElement("textarea");
  ta.value = val;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand("copy"); } catch {}
  document.body.removeChild(ta);
}

export function getConfigOption(id) {
  return (state.configOptions || []).find((o) => o.id === id) || null;
}

export function activeModelId() {
  const cfg = getConfigOption("model");
  if (cfg && cfg.currentValue) return cfg.currentValue;
  if (state.models && state.models.currentModelId) return state.models.currentModelId;
  return "";
}

export function activeModelName() {
  const cfg = getConfigOption("model");
  if (cfg) {
    const opt = (cfg.options || []).find((o) => o.value === cfg.currentValue);
    if (opt) return opt.name;
  }
  if (state.models && state.models.currentModelId) {
    const m = (state.models.availableModels || []).find((x) => x.modelId === state.models.currentModelId);
    if (m) return m.name;
    return state.models.currentModelId;
  }
  return "Antigravity";
}

export function shortModelName(name) {
  return String(name || "Antigravity")
    .replace(/\s*\([^)]+\)\s*$/, "")
    .trim();
}

export function shouldReduceMotion() {
  if (settings.motionEffects === false) return true;
  try { return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches); } catch { return false; }
}

const openStack = [];
const closingTimers = new WeakMap();
let handlingPopstate = false;
let backInterceptFn = null;

export function setBackIntercept(fn) {
  backInterceptFn = typeof fn === "function" ? fn : null;
}

function clearClosingTimer(el) {
  const t = closingTimers.get(el);
  if (t) {
    clearTimeout(t);
    closingTimers.delete(el);
  }
}

export function openAnimatedLayer(el) {
  if (!el) return;
  clearClosingTimer(el);
  el.classList.remove("hidden", "closing", "is-open");
  window.LiquidGlass?.refresh(el);
  void el.offsetWidth;
  requestAnimationFrame(() => el.classList.add("is-open"));
}

export function closeAnimatedLayer(el, duration = 220) {
  if (!el || el.classList.contains("hidden")) return;
  clearClosingTimer(el);
  el.classList.remove("is-open");
  if (shouldReduceMotion()) {
    el.classList.remove("closing");
    el.classList.add("hidden");
    window.LiquidGlass?.refresh(el);
    return;
  }
  el.classList.add("closing");
  closingTimers.set(el, setTimeout(() => {
    closingTimers.delete(el);
    el.classList.remove("closing");
    el.classList.add("hidden");
    window.LiquidGlass?.refresh(el);
  }, duration));
}

export function openSheet(sheetEl) {
  if (!sheetEl) return;
  if (sheetEl.id === "sessions" && document.body.classList.contains("shell-desktop")) {
    document.body.classList.remove("rail-collapsed");
    sheetEl.classList.remove("hidden", "closing");
    sheetEl.setAttribute("aria-modal", "false");
    return;
  }
  clearClosingTimer(sheetEl);
  const wasHidden = sheetEl.classList.contains("hidden") || sheetEl.classList.contains("closing");
  sheetEl.classList.remove("hidden", "closing");
  window.LiquidGlass?.refresh(sheetEl);
  if (wasHidden && sheetEl.id) {
    if (!openStack.includes(sheetEl.id)) openStack.push(sheetEl.id);
    try { history.pushState({ agySheet: sheetEl.id }, ""); } catch {}
  }
}

export function closeSheet(sheetEl, fromPop = false) {
  if (!sheetEl) return;
  if (sheetEl.id === "sessions" && document.body.classList.contains("shell-desktop")) return;
  if (sheetEl.classList.contains("hidden")) return;
  clearClosingTimer(sheetEl);
  const idx = sheetEl.id ? openStack.lastIndexOf(sheetEl.id) : -1;
  if (idx >= 0) openStack.splice(idx, 1);
  if (shouldReduceMotion()) {
    sheetEl.classList.add("hidden");
    sheetEl.classList.remove("closing");
    window.LiquidGlass?.refresh(sheetEl);
  } else {
    sheetEl.classList.add("closing");
    closingTimers.set(sheetEl, setTimeout(() => {
      closingTimers.delete(sheetEl);
      sheetEl.classList.add("hidden");
      sheetEl.classList.remove("closing");
      window.LiquidGlass?.refresh(sheetEl);
    }, 240));
  }
  if (!fromPop && history.state?.agySheet === sheetEl.id) {
    handlingPopstate = true;
    try { history.back(); } catch {}
    setTimeout(() => { handlingPopstate = false; }, 120);
  }
}

export function closeTopOverlayFromBack() {
  if (handlingPopstate) return false;
  const imgV = $("imgViewer");
  if (imgV && !imgV.classList.contains("hidden")) {
    closeAnimatedLayer(imgV, 240);
    return true;
  }
  const att = $("attachSheet");
  if (att && !att.classList.contains("hidden")) {
    closeAnimatedLayer(att, 220);
    return true;
  }
  const tm = $("thoughtMenu");
  if (tm && !tm.classList.contains("hidden")) {
    tm.classList.add("hidden");
    const tp = $("thoughtPill");
    if (tp) {
      tp.classList.remove("is-open");
      tp.setAttribute("aria-expanded", "false");
    }
    return true;
  }
  const pop = $("telemetryPopover");
  if (pop && !pop.classList.contains("hidden")) {
    pop.classList.add("hidden");
    return true;
  }
  const topId = openStack[openStack.length - 1];
  if (topId && $(topId) && !$(topId).classList.contains("hidden")) {
    if (backInterceptFn && backInterceptFn(topId)) {
      try { history.pushState({ agySheet: topId }, ""); } catch {}
      return true;
    }
    closeSheet($(topId), true);
    return true;
  }
  return false;
}
