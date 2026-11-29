import {
  $, settings, saveSettings, resetSettingsToDefault, saveDraft, state,
  openSheet, closeSheet, openAnimatedLayer, closeAnimatedLayer,
  closeTopOverlayFromBack, setBackIntercept, copyText, toast, getConfigOption, shortModelName
} from "./state.js";
import {
  setChatHooks, initChatScroll, addImageFiles, addTextFiles,
  runFind, stepFind, exportCurrentChatMarkdown
} from "./chat.js";
import {
  setModalActions, applySettings, refreshHeader, renderModelSheet, renderAttachMenu,
  openQuotaModal, renderQuotaView, openSettings, openSettingsCategory, backToSettingsHome,
  renderSettingsSystem, openWorkspaceSidebar, renderSessionFilters, renderSessionsDrawer,
  renderSlashSheet, openImageViewer, syncSettingsUI,
  renderTelemetryBar, toggleTelemetryPopover, closeTelemetryPopover
} from "./modals.js";
import {
  initSidebar, setSidebarHooks, openFileInSidebar, openMessageInSidebar, openSidebar
} from "./sidebar.js";
import {
  connect, wakeReconnect, reportClientVisibility, fetchQuota, fetchWorkspaceEnv, refreshSessionsList,
  newSession, loadSession, setConfigOption, sendPrompt, compactSession, stopTurn,
  cancelQueuedPrompt, clearLocalSessionCache, restartBridgeServer,
  updateComposerState, autoResizeInput, hideSuggestMenu, checkSuggestTrigger,
  syncNotifyConfigToServer, fetchNotifyConfig, sendTestNotification, syncScreenWakeLock
} from "./acp.js";

function syncViewport() {
  const h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  if (h > 100) document.documentElement.style.setProperty("--vvh", Math.round(h) + "px");
  const comp = $("composer");
  if (comp) document.documentElement.style.setProperty("--composer-h", comp.offsetHeight + "px");
}
if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", syncViewport);
  window.visualViewport.addEventListener("scroll", syncViewport);
}
window.addEventListener("resize", syncViewport);
window.addEventListener("popstate", () => { closeTopOverlayFromBack(); });
setBackIntercept((topId) => {
  if (topId === "appearance" && state.settingsTab && state.settingsTab !== "home") {
    backToSettingsHome();
    return true;
  }
  return false;
});

setChatHooks({
  openImageViewer,
  updateComposerState,
  syncViewport,
  onReusePrompt: (text, msg) => {
    state.pendingRefillMsgId = msg?.id ? String(msg.id) : "";
    $("input").value = text;
    $("input").focus();
    autoResizeInput();
    syncViewport();
    updateComposerState();
  },
  onRegenerate: (assistantMsg) => {
    if (state.busy) { toast("当前有任务运行中，请先等待完成", "warn"); return; }
    const idx = state.messages.indexOf(assistantMsg);
    if (idx <= 0) { toast("未找到对应的提问", "warn"); return; }
    let prevUser = null;
    for (let i = idx - 1; i >= 0; i--) {
      if (state.messages[i]?.role === "user" && state.messages[i].kind !== "compact" && state.messages[i].text) {
        prevUser = state.messages[i];
        break;
      }
    }
    if (!prevUser) { toast("未找到可重新发送的文本提问", "warn"); return; }
    sendPrompt(prevUser.text, { bypassInput: true });
  },
  onRefreshHeader: refreshHeader,
  openDocPath: (p) => openFileInSidebar("", p),
  openMsgInSidebar: (msg, text) => openMessageInSidebar(msg, text),
});

setSidebarHooks({
  quoteFile: (filePath) => {
    const inp = $("input");
    if (!inp) return;
    inp.value = (inp.value ? inp.value + " " : "") + "@" + filePath + " ";
    inp.focus();
    autoResizeInput();
    syncViewport();
    updateComposerState();
    toast("已插入文件引用");
  },
});

setModalActions({
  setConfigOption,
  newSession,
  loadSession,
  fetchQuota,
  fetchWorkspaceEnv,
  compactSession,
  reconnectWs: () => connect(true),
  restartBridge: () => restartBridgeServer(false),
  clearSessionCache: clearLocalSessionCache,
  insertCommandText: (txt) => {
    $("input").value = txt;
    $("input").focus();
    autoResizeInput();
    syncViewport();
    updateComposerState();
  },
});

function openSlashSheet() {
  if ($("slashSearch")) $("slashSearch").value = "";
  renderSlashSheet();
  openSheet($("slash"));
}

function triggerAtMenu() {
  const input = $("input");
  input.value = (input.value ? input.value + " " : "") + "@";
  input.focus();
  autoResizeInput();
  syncViewport();
  updateComposerState();
  checkSuggestTrigger();
}

// Navigation & Drawer
$("btnMenu").addEventListener("click", () => {
  renderSessionFilters();
  renderSessionsDrawer();
  openSheet($("sessions"));
  refreshSessionsList();
});
$("btnNew").addEventListener("click", () => newSession(settings.defaultCwd));
$("sessNew").addEventListener("click", () => { closeSheet($("sessions")); newSession(settings.defaultCwd); });
$("sessRefresh").addEventListener("click", () => refreshSessionsList());
$("sessClose").addEventListener("click", () => closeSheet($("sessions")));
$("sessSearch").addEventListener("input", renderSessionsDrawer);
$("sessFilters").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-w]");
  if (!btn) return;
  state.filterWs = btn.getAttribute("data-w");
  $("sessFilters").querySelectorAll("button[data-w]").forEach((b) => b.classList.toggle("active", b === btn));
  renderSessionsDrawer();
});
$("sessAppearance").addEventListener("click", () => { closeSheet($("sessions")); openSettings(); });
$("sessConsole").addEventListener("click", () => { closeSheet($("sessions")); openQuotaModal(); });
$("sessExport").addEventListener("click", () => { closeSheet($("sessions")); exportCurrentChatMarkdown(); });
$("sessFind").addEventListener("click", () => {
  closeSheet($("sessions"));
  $("findbar").classList.remove("hidden");
  $("findInput").focus();
});
$("drawerAccountBtn")?.addEventListener("click", () => { closeSheet($("sessions")); openSettings(); });

// Dedicated Model Pill (Topbar) & Empty Meta Pill
$("modelPill").addEventListener("click", () => {
  state.modelSheetMode = "session";
  state.modelGroupFilter = "all";
  if ($("modelSearch")) $("modelSearch").value = "";
  renderModelSheet();
  openSheet($("sheet"));
});
$("btnSetCurrentDefault")?.addEventListener("click", () => {
  const mOpt = getConfigOption("model");
  const tOpt = getConfigOption("thought_level");
  if (!mOpt?.currentValue) return;
  const opt = (mOpt.options || []).find((o) => o.value === mOpt.currentValue);
  settings.defaultModel = mOpt.currentValue;
  settings.defaultModelName = opt?.name || mOpt.currentValue;
  if (tOpt?.currentValue) settings.defaultThoughtLevel = tOpt.currentValue;
  saveSettings();
  syncSettingsUI();
  renderModelSheet();
  toast("已设为新会话默认：" + shortModelName(settings.defaultModelName));
});
$("btnClearDefault")?.addEventListener("click", () => {
  settings.defaultModel = "";
  settings.defaultModelName = "";
  settings.defaultThoughtLevel = "";
  saveSettings();
  syncSettingsUI();
  renderModelSheet();
  toast("已恢复跟随服务端默认模型");
});
$("emptyMetaPill")?.addEventListener("click", () => openQuotaModal());
$("emptyWsBtn")?.addEventListener("click", () => openWorkspaceSidebar());
$("emptyModeBtn")?.addEventListener("click", () => openAttachSheet());

// Telemetry Bar & Popover
$("telStatsBtn")?.addEventListener("click", () => toggleTelemetryPopover("stats", $("telStatsBtn")));
$("telUsageBtn")?.addEventListener("click", () => toggleTelemetryPopover("usage", $("telUsageBtn")));
$("telCtxBtn")?.addEventListener("click", () => toggleTelemetryPopover("ctx", $("telCtxBtn")));
document.addEventListener("pointerdown", (e) => {
  const pop = $("telemetryPopover");
  if (!pop || pop.classList.contains("hidden")) return;
  const t = e.target;
  if (pop.contains(t) || $("telemetryBar")?.contains(t)) return;
  closeTelemetryPopover();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeTelemetryPopover();
});

// Quota Sheet & Viewer
$("consoleRefresh")?.addEventListener("click", () => {
  toast("正在刷新最新额度…");
  fetchQuota(true);
});
$("consoleClose")?.addEventListener("click", () => closeSheet($("consoleSheet")));
$("consoleDone")?.addEventListener("click", () => closeSheet($("consoleSheet")));
$("consoleToSystem")?.addEventListener("click", () => {
  closeSheet($("consoleSheet"));
  openSettings("system");
});
$("artifactClose")?.addEventListener("click", () => closeSheet($("artifactSheet")));
$("artifactCopy")?.addEventListener("click", () => copyText(state.currentArtifactText));

// Model Sheet
$("sheetClose")?.addEventListener("click", () => closeSheet($("sheet")));
$("modelGroupTabs")?.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-mg]");
  if (!btn) return;
  state.modelGroupFilter = btn.getAttribute("data-mg") || "all";
  renderModelSheet();
});
$("modelSearch")?.addEventListener("input", renderModelSheet);
$("modelSearchClear")?.addEventListener("click", () => { $("modelSearch").value = ""; renderModelSheet(); });

// Settings Navigation & Controls
$("settingsHome")?.addEventListener("click", (e) => {
  const row = e.target.closest("button[data-scat]");
  if (row) openSettingsCategory(row.getAttribute("data-scat"));
});
$("settingsBack")?.addEventListener("click", () => backToSettingsHome());
$("appearanceClose")?.addEventListener("click", () => closeSheet($("appearance")));
$("appearanceDone")?.addEventListener("click", () => closeSheet($("appearance")));
$("btnSettingsQuotaDetail")?.addEventListener("click", () => { closeSheet($("appearance")); openQuotaModal(); });
$("btnSettingsExportMd")?.addEventListener("click", () => { closeSheet($("appearance")); exportCurrentChatMarkdown(); });
$("btnSettingsInfo")?.addEventListener("click", () => toast("Antigravity ACP Web · UI v21"));
function bindSeg(id, key, onChange) {
  const box = $(id);
  if (!box) return;
  box.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-v]");
    if (!btn) return;
    settings[key] = btn.getAttribute("data-v");
    saveSettings();
    applySettings();
    if (onChange) onChange(settings[key]);
  });
}
bindSeg("artThemeSeg", "theme", (val) => {
  const paired = {
    "morandi": "mist-blue",
    "nordic": "champagne",
    "liquid-glass": "cobalt",
    "art-deco": "champagne",
  }[val];
  if (paired && settings.accent !== paired) {
    settings.accent = paired;
    saveSettings();
    applySettings();
  }
});
bindSeg("themeSeg", "theme");
bindSeg("fontSeg", "font");
bindSeg("densitySeg", "density");
bindSeg("accentSeg", "accent");
bindSeg("cwdSeg", "defaultCwd");
bindSeg("defaultThoughtSeg", "defaultThoughtLevel");
bindSeg("defaultModeSeg", "defaultMode");
bindSeg("insertModeSeg", "insertMode", () => updateComposerState());
bindSeg("enterSendSeg", "enterToSend");

$("btnAddCustomCwd")?.addEventListener("click", async () => {
  const inp = $("customCwdInput");
  const raw = (inp?.value || "").trim();
  if (!raw) { toast("请输入工作区路径", "warn"); return; }
  try {
    const r = await fetch(`/api/workspace/check?path=${encodeURIComponent(raw)}`, { cache: "no-store" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok || !d.path) {
      toast(d.error || "目录校验失败", "warn");
      return;
    }
    const list = new Set(settings.customWorkspaces || []);
    list.add(d.path);
    settings.customWorkspaces = Array.from(list);
    settings.defaultCwd = d.path;
    saveSettings();
    applySettings();
    if (inp) inp.value = "";
    toast("已添加并设为默认工作区");
  } catch {
    toast("无法校验目录，请检查桥接是否在线", "error");
  }
});

$("btnPickDefaultModel")?.addEventListener("click", () => {
  state.modelSheetMode = "pickDefault";
  state.modelGroupFilter = "all";
  if ($("modelSearch")) $("modelSearch").value = "";
  renderModelSheet();
  openSheet($("sheet"));
});
$("btnResetDefaultModel")?.addEventListener("click", () => {
  settings.defaultModel = "";
  settings.defaultModelName = "";
  saveSettings();
  syncSettingsUI();
  toast("已恢复跟随服务端默认模型");
});

function bindSwitch(id, key) {
  const b = $(id);
  if (!b) return;
  b.addEventListener("click", () => {
    settings[key] = settings[key] === false ? true : !settings[key];
    saveSettings();
    applySettings();
  });
}
bindSwitch("bootRestoreToggle", "bootRestore");
bindSwitch("autoApproveToggle", "autoApprove");
bindSwitch("hapticsToggle", "haptics");
bindSwitch("wrapToggle", "wrap");
bindSwitch("expandThinkingToggle", "expandThinking");
bindSwitch("collapseToolsToggle", "autoCollapseTools");
bindSwitch("liquidGlassToggle", "liquidGlass");
bindSwitch("motionEffectsToggle", "motionEffects");

$("btnRestartBridgeFromGeneral")?.addEventListener("click", () => restartBridgeServer(false));
$("btnClearLocalCache")?.addEventListener("click", () => clearLocalSessionCache());
$("btnResetSettings")?.addEventListener("click", () => {
  if (!window.confirm("确定恢复所有外观、对话和通知偏好为默认值吗？")) return;
  resetSettingsToDefault();
  applySettings();
  toast("已恢复默认设置");
});

function bindNotifySwitch(id, key) {
  const b = $(id);
  if (!b) return;
  b.addEventListener("click", () => {
    settings[key] = settings[key] === false ? true : !settings[key];
    if (key === "notifySound") settings.notifyVibrate = settings.notifySound;
    saveSettings();
    applySettings();
    syncNotifyConfigToServer();
  });
}
bindNotifySwitch("notifyAndroidToggle", "notifyAndroid");
bindNotifySwitch("notifyOnlyHiddenToggle", "notifyOnlyHidden");
bindNotifySwitch("notifySoundToggle", "notifySound");

$("notifyWebToggle")?.addEventListener("click", async () => {
  if (!settings.notifyWeb) {
    if (!("Notification" in window)) {
      toast("当前浏览器不支持网页通知（请开启 Android 系统通知）", "warn");
      return;
    }
    let perm = Notification.permission;
    if (perm === "default") {
      try { perm = await Notification.requestPermission(); } catch {}
    }
    if (perm !== "granted") {
      toast("浏览器通知权限未授予（Android 后台仍可走 Termux 系统通知）", "warn");
      return;
    }
    settings.notifyWeb = true;
  } else {
    settings.notifyWeb = false;
  }
  saveSettings();
  applySettings();
});

$("notifyMinSeg")?.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-v]");
  if (!btn) return;
  settings.notifyMinSec = Number(btn.getAttribute("data-v") || 0);
  saveSettings();
  applySettings();
  syncNotifyConfigToServer();
});

$("screenWakeLockToggle")?.addEventListener("click", () => {
  settings.screenWakeLock = !settings.screenWakeLock;
  saveSettings();
  applySettings();
  syncScreenWakeLock();
  if (settings.screenWakeLock && !("wakeLock" in navigator)) {
    toast("当前浏览器不支持 Screen Wake Lock，仍由 Termux 保活锁守护", "warn");
  }
});

$("btnTestNotify")?.addEventListener("click", () => sendTestNotification());

[$("sheet"), $("appearance"), $("slash"), $("sessions"), $("consoleSheet"), $("artifactSheet")].forEach((sh) => {
  sh?.addEventListener("click", (e) => { if (e.target === sh) closeSheet(sh); });
});

// Unified '+' Menu (Attachments + Extended Actions)
function openAttachSheet() {
  renderAttachMenu();
  openAnimatedLayer($("attachSheet"));
}
$("attach").addEventListener("click", openAttachSheet);
$("btnQuickSlash")?.addEventListener("click", openSlashSheet);
const closeAttach = () => closeAnimatedLayer($("attachSheet"), 220);
$("asheetClose").addEventListener("click", closeAttach);
$("attachSheet").querySelector(".ap-scrim").addEventListener("click", closeAttach);
$("asheetCam").addEventListener("click", () => { closeAttach(); $("fileCam").click(); });
$("asheetLib").addEventListener("click", () => { closeAttach(); $("fileLib").click(); });
$("asheetDoc").addEventListener("click", () => { closeAttach(); $("fileDoc").click(); });
$("asheetWs")?.addEventListener("click", () => { closeAttach(); openWorkspaceSidebar(); });
$("asheetAt")?.addEventListener("click", () => { closeAttach(); triggerAtMenu(); });
$("asheetCompact")?.addEventListener("click", () => { closeAttach(); compactSession(); });
$("asheetSlash")?.addEventListener("click", () => { closeAttach(); openSlashSheet(); });
$("fileCam").addEventListener("change", (e) => { addImageFiles(e.target.files); e.target.value = ""; });
$("fileLib").addEventListener("change", (e) => { addImageFiles(e.target.files); e.target.value = ""; });
$("fileDoc").addEventListener("change", (e) => { addTextFiles(e.target.files); e.target.value = ""; });

// Queue Bar
$("queueEdit")?.addEventListener("click", () => cancelQueuedPrompt(true));
$("queueCancel")?.addEventListener("click", () => cancelQueuedPrompt(false));

// Slash, Viewer, Find, Copy Code, Input
$("slashClose").addEventListener("click", () => closeSheet($("slash")));
$("slashSearch")?.addEventListener("input", renderSlashSheet);
$("imgViewerClose").addEventListener("click", () => closeAnimatedLayer($("imgViewer"), 240));
$("imgViewerDone").addEventListener("click", () => closeAnimatedLayer($("imgViewer"), 240));
$("connRetry").addEventListener("click", () => connect(true));

$("findInput").addEventListener("input", runFind);
$("findPrev").addEventListener("click", () => stepFind(-1));
$("findNext").addEventListener("click", () => stepFind(1));
$("findClose").addEventListener("click", () => {
  $("findbar").classList.add("hidden");
  $("msgs").querySelectorAll(".find-hit").forEach((n) => n.classList.remove("find-hit"));
});

$("msgs").addEventListener("click", (e) => {
  const docTarget = e.target.closest("[data-doc-path]");
  if (docTarget) {
    const p = docTarget.getAttribute("data-doc-path");
    if (p) {
      e.preventDefault();
      openFileInSidebar("", p);
      return;
    }
  }
  const btn = e.target.closest(".copycode");
  if (!btn) return;
  const code = btn.closest(".codeblock")?.querySelector("code");
  if (code) copyText(code.textContent || "", btn);
});

let draftSaveTimer = null;
$("input").addEventListener("input", () => {
  if (!$("input").value.trim()) state.pendingRefillMsgId = "";
  autoResizeInput();
  syncViewport();
  updateComposerState();
  checkSuggestTrigger();
  clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(() => saveDraft(state.sessionId, $("input").value), 250);
});
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Escape") hideSuggestMenu();
  const mode = settings.enterToSend || "auto";
  const allowEnterSend = mode === "always" || (mode === "auto" && window.innerWidth >= 768);
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && allowEnterSend) {
    e.preventDefault();
    sendPrompt();
  }
});
$("input").addEventListener("paste", (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  const imgs = [];
  for (const item of items) {
    if (item.type?.startsWith("image/")) {
      const f = item.getAsFile();
      if (f) imgs.push(f);
    }
  }
  if (imgs.length) { e.preventDefault(); addImageFiles(imgs); }
});
$("send").addEventListener("click", () => sendPrompt());
$("stop").addEventListener("click", stopTurn);

document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => {
  e.preventDefault();
  if (e.dataTransfer?.files?.length) addImageFiles(e.dataTransfer.files);
});

document.addEventListener("visibilitychange", () => {
  reportClientVisibility(document.visibilityState === "visible");
  syncScreenWakeLock();
  if (document.visibilityState === "visible") wakeReconnect();
});
window.addEventListener("pageshow", () => {
  reportClientVisibility(true);
  wakeReconnect();
});
window.addEventListener("focus", () => {
  reportClientVisibility(true);
  wakeReconnect();
});
window.addEventListener("blur", () => {
  reportClientVisibility(false);
});
window.addEventListener("online", wakeReconnect);

window.matchMedia?.("(prefers-color-scheme: light)")?.addEventListener?.("change", () => {
  if (settings.theme === "auto") applySettings();
});

setInterval(() => {
  refreshHeader();
  renderTelemetryBar();
  if (!$("consoleSheet")?.classList.contains("hidden")) {
    renderQuotaView();
  }
}, 30000);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

initSidebar();
initChatScroll();
applySettings();
refreshHeader();
renderTelemetryBar();
syncViewport();
fetchQuota(false);
fetchNotifyConfig();
connect();
if (new URLSearchParams(location.search).get("action") === "attach") {
  setTimeout(() => openAttachSheet(), 350);
}
