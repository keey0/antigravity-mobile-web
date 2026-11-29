export const HOME_DIR = "/data/data/com.termux/files/home";
export const AGY_DIR = HOME_DIR;
export const STORAGE_DIR = "/storage/emulated/0";
export const PRESET_WORKSPACES = [HOME_DIR];

export const THEME_OPTIONS = ["morandi", "nordic", "liquid-glass", "art-deco", "graphite", "oled-ink", "warm-slate", "alabaster", "linen", "auto"];
export const LIGHT_THEMES = new Set(["alabaster", "linen", "morandi", "nordic", "liquid-glass"]);
export const ACCENT_OPTIONS = ["champagne", "mist-blue", "cobalt", "verdigris", "brass", "cinnabar", "iris", "mono"];
export const ART_THEME_DEFAULT_ACCENT = {
  "morandi": "mist-blue",
  "nordic": "champagne",
  "liquid-glass": "cobalt",
  "art-deco": "champagne",
};

const LEGACY_THEME_MAP = {
  dark: "graphite",
  "aurora-night": "graphite",
  obsidian: "graphite",
  "cyber-obsidian": "oled-ink",
  light: "alabaster",
  "aurora-day": "alabaster",
  "warm-paper": "linen",
};

const LEGACY_ACCENT_MAP = {
  nebula: "cobalt",
  indigo: "cobalt",
  cobalt: "cobalt",
  emerald: "verdigris",
  teal: "verdigris",
  aurora: "verdigris",
  "aurora-lime": "verdigris",
  sunset: "brass",
  amber: "brass",
  "royal-gold": "brass",
  cyber: "cinnabar",
  sakura: "cinnabar",
  rose: "cinnabar",
  violet: "iris",
  holo: "iris",
  graphite: "mono",
  slate: "mono",
};

export const DEFAULT_SETTINGS = {
  theme: "graphite",
  font: "normal",
  density: "normal",
  accent: "cobalt",
  wrap: true,
  expandThinking: false,
  autoCollapseTools: true,
  insertMode: "direct",
  enterToSend: "auto",
  haptics: false,
  bootRestore: true,
  autoApprove: true,
  defaultCwd: AGY_DIR,
  customWorkspaces: [],
  pinnedSessions: [],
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
  liquidGlass: false,
  motionEffects: true,
  cwdMigrated: true,
  accentMigratedV2: true,
  cleanLayoutV3: true,
  prismThemeV4: true,
  datumThemeV5: true,
};

export function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem("agy_settings_v1") || "{}");
    const merged = Object.assign({}, DEFAULT_SETTINGS, raw || {});
    if (!raw || !raw.cwdMigrated) {
      if (!raw || !raw.defaultCwd) {
        merged.defaultCwd = AGY_DIR;
      }
      merged.cwdMigrated = true;
    }
    if (!raw || !raw.datumThemeV5) {
      merged.theme = LEGACY_THEME_MAP[merged.theme] || merged.theme || "graphite";
      merged.accent = LEGACY_ACCENT_MAP[merged.accent] || merged.accent || "cobalt";
      merged.liquidGlass = false;
      merged.datumThemeV5 = true;
    }
    if (!THEME_OPTIONS.includes(merged.theme)) merged.theme = "graphite";
    if (!ACCENT_OPTIONS.includes(merged.accent)) merged.accent = "cobalt";
    if (!Array.isArray(merged.customWorkspaces)) merged.customWorkspaces = [];
    if (!Array.isArray(merged.pinnedSessions)) merged.pinnedSessions = [];
    if (!["direct", "queue"].includes(merged.insertMode)) merged.insertMode = "direct";
    if (!["auto", "button", "always"].includes(merged.enterToSend)) merged.enterToSend = "auto";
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
  settings.cwdMigrated = true;
  settings.accentMigratedV2 = true;
  settings.cleanLayoutV3 = true;
  settings.prismThemeV4 = true;
  settings.datumThemeV5 = true;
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
  if (!p) return "~/antigravity";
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

export function fmtTokens(n) {
  if (!n && n !== 0) return "—";
  if (n >= 1000000) return (n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 1) + "M";
  if (n >= 1000) return Math.round(n / 1000) + "k";
  return String(n);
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
  toastEl.className = "toast" + (level ? " " + level : "");
  void toastEl.offsetWidth;
  toastEl.classList.add("is-open");
  toastTimer = setTimeout(() => {
    if (shouldReduceMotion()) {
      toastEl.classList.remove("is-open", "closing");
      toastEl.classList.add("hidden");
      return;
    }
    toastEl.classList.remove("is-open");
    toastEl.classList.add("closing");
    toastHideTimer = setTimeout(() => {
      toastEl.classList.remove("closing");
      toastEl.classList.add("hidden");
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
    return;
  }
  el.classList.add("closing");
  closingTimers.set(el, setTimeout(() => {
    closingTimers.delete(el);
    el.classList.remove("closing");
    el.classList.add("hidden");
  }, duration));
}

export function openSheet(sheetEl) {
  if (!sheetEl) return;
  clearClosingTimer(sheetEl);
  const wasHidden = sheetEl.classList.contains("hidden") || sheetEl.classList.contains("closing");
  sheetEl.classList.remove("hidden", "closing");
  if (wasHidden && sheetEl.id) {
    if (!openStack.includes(sheetEl.id)) openStack.push(sheetEl.id);
    try { history.pushState({ agySheet: sheetEl.id }, ""); } catch {}
  }
}

export function closeSheet(sheetEl, fromPop = false) {
  if (!sheetEl || sheetEl.classList.contains("hidden")) return;
  clearClosingTimer(sheetEl);
  const idx = sheetEl.id ? openStack.lastIndexOf(sheetEl.id) : -1;
  if (idx >= 0) openStack.splice(idx, 1);
  if (shouldReduceMotion()) {
    sheetEl.classList.add("hidden");
    sheetEl.classList.remove("closing");
  } else {
    sheetEl.classList.add("closing");
    closingTimers.set(sheetEl, setTimeout(() => {
      closingTimers.delete(sheetEl);
      sheetEl.classList.add("hidden");
      sheetEl.classList.remove("closing");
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
