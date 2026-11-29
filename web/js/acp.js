import { $, el, shortWs, haptic, toast, activeModelName, getConfigOption, state, settings, saveSettings, resetTurnSync, resetLiveTurnTelemetry, recordLiveTurnChunk, pickChineseSessionTitle, loadDraft, saveDraft, PRESET_WORKSPACES, AGY_DIR } from "./state.js";
import { activeMaxTokens } from "./quota.js";
import {
  nextId, ensureNode as ensureNodeDirect, getActiveAssistant, setActiveAssistant, getNode, registerMsg,
  appendAssistantTextPart, appendAssistantToolPart, syncTimelineParts,
  syncAssistantVisibility, extractToolOutput, extractToolInput, extractToolSummary, extractToolDiff,
  markStreamDirty, flushStream, finalizeAssistantMessage, renderAll, syncTyping,
  forceFollow, maybeFollow, showPermissionCard, renderTray, updateCompactMsg, isCompactText, removeMsgDOM
} from "./chat.js";
import { refreshHeader, renderModelSheet, renderAttachMenu, renderQuotaView, renderSettingsSystem, renderSessionFilters, renderSessionsDrawer, syncSettingsUI, renderUsageStrip } from "./modals.js";
import { refreshSidebarIfOpen, updateSidebarBadge } from "./sidebar.js";

let ws = null;
let rpcSeq = 0;
const pendingRpc = new Map();
let reconnectAttempt = 0;
let reconnectTimer = null;
let connBannerTimer = null;
let pongWatchTimer = null;
let wakeDebounceTimer = null;
let lastWsMsgAt = Date.now();
let turnSyncInFlight = null;
let turnReplayLoop = false;
let telemetryThrottleTimer = 0;
let replayAssistant = null;
let replayUser = null;
let suggestTimer = null;
let turnStartedAt = 0;
let screenWakeLockSentinel = null;
let promptSeq = 0;
const inFlightPrompts = new Map(); // sessionId -> Set<number>

function getInFlightCount(sid) {
  return sid && inFlightPrompts.has(sid) ? inFlightPrompts.get(sid).size : 0;
}

function addInFlightPrompt(sid, token) {
  if (!sid) return;
  let set = inFlightPrompts.get(sid);
  if (!set) { set = new Set(); inFlightPrompts.set(sid, set); }
  set.add(token);
}

function delInFlightPrompt(sid, token) {
  const set = sid ? inFlightPrompts.get(sid) : null;
  if (!set) return;
  set.delete(token);
  if (set.size === 0) inFlightPrompts.delete(sid);
}

function getSessionQueue(sid = state.sessionId) {
  return sid ? (state.queuedPrompts.get(sid) || null) : null;
}

function setSessionQueue(sid, q) {
  if (!sid) return;
  if (q) state.queuedPrompts.set(sid, q);
  else state.queuedPrompts.delete(sid);
  if (sid === state.sessionId) state.queuedPrompt = q || null;
}

function syncCurrentQueueState() {
  state.queuedPrompt = getSessionQueue(state.sessionId);
  renderQueueBar();
  updateComposerState();
}

function clearUnreadBadge() {
  if (state.unreadDone > 0 || document.title !== "Antigravity") {
    state.unreadDone = 0;
    document.title = "Antigravity";
  }
}

export async function syncScreenWakeLock() {
  const want = Boolean(
    settings.screenWakeLock &&
    (state.busy || state.bgWaiting || state.bgRunning) &&
    document.visibilityState === "visible" &&
    "wakeLock" in navigator
  );
  if (want) {
    if (!screenWakeLockSentinel) {
      try {
        screenWakeLockSentinel = await navigator.wakeLock.request("screen");
        screenWakeLockSentinel.addEventListener("release", () => { screenWakeLockSentinel = null; });
      } catch {
        screenWakeLockSentinel = null;
      }
    }
  } else if (screenWakeLockSentinel) {
    try { await screenWakeLockSentinel.release(); } catch {}
    screenWakeLockSentinel = null;
  }
}

export function reportClientVisibility(visible) {
  const isVis = Boolean(visible);
  if (isVis) clearUnreadBadge();
  if (ws && ws.readyState === 1) {
    try {
      ws.send(JSON.stringify({
        jsonrpc: "2.0",
        method: "agy/client_state",
        params: { visible: isVis, sessionId: state.sessionId || "" },
      }));
    } catch {}
  }
  if (isVis && state.sessionId) {
    fetch("/api/notify/ack", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: state.sessionId }),
    }).catch(() => {});
  }
}

function notifyBrowserDone({ title, body, isError = false }) {
  const hidden = document.visibilityState !== "visible";
  if (hidden) {
    state.unreadDone = (state.unreadDone || 0) + 1;
    document.title = `${isError ? "⚠ 出错" : "● 完成"} - Antigravity`;
  }
  if (!settings.notifyWeb || !("Notification" in window) || Notification.permission !== "granted") return;
  if (settings.notifyOnlyHidden !== false && !hidden) return;
  const nTitle = title || (isError ? "Antigravity · 任务出错" : "Antigravity · 回复完成");
  const nOpts = {
    body: String(body || "请返回查看结果").slice(0, 120),
    icon: "/notify-icon-96.png",
    tag: "agy-done-" + (state.sessionId || "main").slice(0, 8),
    renotify: true,
    silent: settings.notifySound === false,
  };
  if (navigator.serviceWorker?.controller) {
    navigator.serviceWorker.ready
      .then((reg) => reg.showNotification(nTitle, nOpts))
      .catch(() => { try { new Notification(nTitle, nOpts); } catch {} });
  } else {
    try { new Notification(nTitle, nOpts); } catch {}
  }
}

export function fetchNotifyConfig() {
  return fetch("/api/notify/config", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (!data?.ok || !data.config) return null;
      const cfg = data.config;
      settings.notifyAndroid = Boolean(cfg.androidEnabled);
      settings.notifyOnlyHidden = Boolean(cfg.onlyWhenHidden);
      settings.notifyMinSec = Number(cfg.minDurationSec ?? 10);
      settings.notifySound = Boolean(cfg.sound);
      settings.notifyVibrate = Boolean(cfg.vibrate);
      saveSettings();
      syncSettingsUI();
      const desc = $("notifyStatusDesc");
      if (desc) {
        desc.textContent = data.termuxNotifyAvailable
          ? "Termux Android 原生通知可用 · 点击测试验证送达"
          : "未检测到 termux-notification（可改用浏览器内通知）";
      }
      return data;
    })
    .catch(() => null);
}

export function syncNotifyConfigToServer() {
  return fetch("/api/notify/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      androidEnabled: settings.notifyAndroid !== false,
      onlyWhenHidden: settings.notifyOnlyHidden !== false,
      minDurationSec: Number(settings.notifyMinSec ?? 10),
      sound: settings.notifySound !== false,
      vibrate: settings.notifyVibrate !== false,
    }),
  }).catch(() => null);
}

export async function sendTestNotification() {
  let androidOk = false;
  let webOk = false;
  let errMsg = "";
  if (settings.notifyAndroid !== false) {
    try {
      const r = await fetch("/api/notify/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: state.sessionId || "" }),
      });
      if (r.ok) {
        const d = await r.json().catch(() => ({}));
        androidOk = Boolean(d.ok);
        if (!androidOk) errMsg = d.error || "";
      } else if (r.status === 404) {
        errMsg = "后端桥接尚未重启，重启后即可使用 Android 通知";
      }
    } catch (e) {
      errMsg = e.message;
    }
  }
  if (settings.notifyWeb && "Notification" in window && Notification.permission === "granted") {
    try {
      new Notification("Antigravity · 测试通知", {
        body: "浏览器内通知通道正常",
        icon: "/notify-icon-96.png",
        tag: "agy-test",
      });
      webOk = true;
    } catch {}
  }
  if (androidOk && webOk) toast("已发送 Android 与浏览器测试通知");
  else if (androidOk) toast("已发送 Android 系统测试通知");
  else if (webOk) toast("已发送浏览器测试通知");
  else toast(errMsg || "未开启可用通知通道", "warn");
}

export function rpc(method, params, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!ws || ws.readyState !== 1) return reject(new Error("WebSocket 未连接"));
    const id = ++rpcSeq;
    let timer = null;
    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        pendingRpc.delete(id);
        reject(new Error(method + " 超时"));
      }, timeoutMs);
    }
    pendingRpc.set(id, { method, resolve, reject, timer });
    ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params: params || {} }));
  });
}

function sendRpcReply(id, result) {
  if (!ws || ws.readyState !== 1) return;
  ws.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
}

export function fetchQuota(force = false) {
  return fetch("/api/quota" + (force ? "?force=1" : ""), { cache: "no-store" })
    .then((r) => r.json())
    .then((data) => {
      state.quota = data;
      refreshHeader();
      if (!$("consoleSheet")?.classList.contains("hidden")) renderQuotaView();
      if (!$("sheet")?.classList.contains("hidden")) renderModelSheet();
      return data;
    })
    .catch(() => null);
}

export function fetchWorkspaceEnv(forceRefresh = false) {
  const cwd = state.sessionCwd || settings.defaultCwd || AGY_DIR;
  const sid = state.sessionId || "";
  const envP = fetch(`/api/workspace/env?cwd=${encodeURIComponent(cwd)}&sessionId=${encodeURIComponent(sid)}${forceRefresh ? "&t=" + Date.now() : ""}`, { cache: "no-store" })
    .then((r) => r.json()).catch(() => null);
  const healthP = fetch("/health", { cache: "no-store" }).then((r) => r.json()).catch(() => null);
  return Promise.all([envP, healthP]).then(([envData, healthData]) => {
    if (envData) state.env = envData;
    if (healthData) state.health = healthData;
    if (!$("appearance")?.classList.contains("hidden") && state.settingsTab === "system") {
      renderSettingsSystem();
    }
    refreshSidebarIfOpen();
    return state.env;
  });
}

function handleIncoming(msg) {
  lastWsMsgAt = Date.now();
  clearTimeout(pongWatchTimer);
  if (msg.method === "agy/pong") return;

  if (msg.id != null && !msg.method) {
    const p = pendingRpc.get(msg.id);
    if (p) {
      pendingRpc.delete(msg.id);
      if (p.timer) clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    }
    return;
  }

  if (msg.id != null && msg.method === "session/request_permission") {
    const opts = msg.params?.options || [];
    const allow = opts.find((o) => o.kind === "allow_always") ||
      opts.find((o) => String(o.kind || "").includes("allow")) || opts[0];
    if (settings.autoApprove !== false && allow) {
      sendRpcReply(msg.id, { outcome: { outcome: "selected", optionId: allow.optionId } });
    } else if (opts.length) {
      showPermissionCard(msg.params, (optionId) => {
        sendRpcReply(msg.id, { outcome: { outcome: "selected", optionId } });
      });
    }
    return;
  }

  if (msg.method === "agy/usage_update") {
    const up = msg.params || {};
    if (up.sessionId && state.sessionId && up.sessionId !== state.sessionId) return;
    applyUsageStats(up);
    return;
  }

  if (msg.method === "agy/bg_status") {
    const bp = msg.params || {};
    if (bp.sessionId && state.sessionId && bp.sessionId !== state.sessionId) return;
    state.bgWaiting = Boolean(bp.bgWaiting);
    state.bgRunning = Boolean(bp.bgRunning);
    state.bgTaskCount = Number(bp.bgTaskCount || 0);
    state.bgTasks = Array.isArray(bp.tasks) ? bp.tasks : [];
    syncTyping();
    syncScreenWakeLock();
    return;
  }

  if (msg.method === "agy/turn_done") {
    const tp = msg.params || {};
    if (tp.sessionId && state.sessionId && tp.sessionId !== state.sessionId) {
      updateCachedSessionOnDone(tp.sessionId, { error: tp.error, usage: tp.usage, usageStats: tp.usageStats });
      if (!tp.bgWaiting && !tp.error && getSessionQueue(tp.sessionId) && getInFlightCount(tp.sessionId) === 0) {
        const bgSid = tp.sessionId;
        setTimeout(() => flushQueuedPrompt(bgSid), 120);
      }
      return;
    }
    const active = getActiveAssistant();
    const pendingCompact = [...state.messages].reverse().find((m) => m.kind === "compact" && m.compactStatus === "running");
    const isReactive = Boolean(tp.reactive);
    const hasBgWait = Boolean(tp.bgWaiting);
    const stillInFlight = getInFlightCount(state.sessionId) > 1;

    if (isReactive || !hasBgWait) {
      state.bgWaiting = hasBgWait;
      state.bgRunning = false;
      if (!hasBgWait) {
        state.bgTaskCount = 0;
        state.bgTasks = [];
      }
    } else {
      state.bgWaiting = true;
      state.bgTaskCount = Number(tp.bgTaskCount || state.bgTaskCount || 1);
    }

    if (state.busy || active || pendingCompact || isReactive) {
      const durSec = turnStartedAt ? Math.round((Date.now() - turnStartedAt) / 1000) : 0;
      if (!stillInFlight) {
        state.busy = false;
        state.disconnectedWhileBusy = false;
      }
      let replyPreview = "";
      if (active) {
        if (tp.error && !active.text) active.text = "执行出错：" + tp.error;
        replyPreview = String(active.text || "").trim().slice(0, 100);
        finalizeAssistantMessage(active);
        setActiveAssistant(null);
      }
      if (pendingCompact) {
        if (tp.error) {
          pendingCompact.compactStatus = "error";
          pendingCompact.compactError = tp.error;
        } else {
          pendingCompact.compactStatus = "done";
          toast("上下文已压缩");
        }
        updateCompactMsg(pendingCompact);
        saveCurrentSessionCache();
      }
      if (tp.usageStats) {
        applyUsageStats(tp.usageStats);
      } else if (tp.usage?.totalTokens && !state.usage) {
        state.usage = { used: tp.usage.totalTokens, size: activeMaxTokens() };
      }
      if (state.sessionId) fetchSessionUsage(state.sessionId);
      syncTyping();
      syncScreenWakeLock();
      refreshHeader();
      haptic(15);
      if (tp.error || isReactive || (!hasBgWait && durSec >= Number(settings.notifyMinSec ?? 10))) {
        notifyBrowserDone({
          title: tp.error
            ? "Antigravity · 任务出错"
            : isReactive
              ? "Antigravity · 后台任务完成"
              : "Antigravity · 回复完成",
          body: tp.error || replyPreview || (state.sessionTitle || "已完成回复"),
          isError: Boolean(tp.error),
        });
      }
      setTimeout(() => fetchQuota(true), 1000);
      fetchWorkspaceEnv(true);
      if (!state.busy && !state.bgRunning) setTimeout(() => flushQueuedPrompt(state.sessionId), 120);
    }
    return;
  }

  if (msg.method === "session/update") {
    const p2 = msg.params || {};
    if (p2.sessionId && state.sessionId && p2.sessionId !== state.sessionId) return;
    handleSessionUpdate(p2.update || {}, p2._seq, p2._turnId);
  }
}

function enqueueOrApplySeq(u, seq, turnId) {
  if (seq == null || !Number.isFinite(Number(seq))) {
    applySessionUpdateBody(u);
    return;
  }
  const nSeq = Number(seq);
  if (nSeq <= 0) return;
  if (turnId && state.turnId && state.turnId !== turnId) {
    state.turnId = turnId;
    state.turnSeq = 0;
    state.appliedSeqs.clear();
    state.pendingSeqMap.clear();
  }
  if (turnId) state.turnId = turnId;
  if (state.appliedSeqs.has(nSeq) || nSeq <= state.turnSeq) return;

  // 若出现跳号（例如重连瞬间漏包），先暂存高序号事件并触发增量补拉，严格保序
  if (state.turnSeq > 0 && nSeq > state.turnSeq + 1) {
    state.pendingSeqMap.set(nSeq, u);
    if (!turnSyncInFlight && state.sessionId) {
      state.disconnectedWhileBusy = true;
      syncTurnAfterReconnect();
    }
    return;
  }

  state.appliedSeqs.add(nSeq);
  state.turnSeq = nSeq;
  applySessionUpdateBody(u);

  while (state.pendingSeqMap.has(state.turnSeq + 1)) {
    const nextSeq = state.turnSeq + 1;
    const nextUpd = state.pendingSeqMap.get(nextSeq);
    state.pendingSeqMap.delete(nextSeq);
    if (!state.appliedSeqs.has(nextSeq)) {
      state.appliedSeqs.add(nextSeq);
      state.turnSeq = nextSeq;
      applySessionUpdateBody(nextUpd);
    }
  }
}

function handleSessionUpdate(u, seq, turnId) {
  if (state.replaying) {
    bumpReplaySettle();
    handleReplayUpdate(u);
    return;
  }
  enqueueOrApplySeq(u, seq, turnId);
}

// 复用用量条渲染作为轻量遥测条刷新：流式 chunk 期间每 ~500ms 至多重绘一次
let lastTelemetryBarRender = 0;
function renderTelemetryBar() {
  const now = Date.now();
  if (now - lastTelemetryBarRender < 500) return;
  lastTelemetryBarRender = now;
  renderUsageStrip();
}

function applySessionUpdateBody(u) {
  const kind = u.sessionUpdate;
  if (kind === "config_option_update") {
    if (u.configOptions) state.configOptions = u.configOptions;
    refreshHeader();
    if (!$("sheet").classList.contains("hidden")) renderModelSheet();
    if (!$("attachSheet").classList.contains("hidden")) renderAttachMenu();
    return;
  }
  if (kind === "current_mode_update") {
    if (state.modes) state.modes.currentModeId = u.currentModeId;
    refreshHeader();
    if (!$("attachSheet").classList.contains("hidden")) renderAttachMenu();
    return;
  }
  if (kind === "available_commands_update") {
    state.commands = u.availableCommands || [];
    return;
  }
  if (kind === "usage_update") {
    state.usage = { used: u.used || 0, size: u.size || activeMaxTokens() };
    refreshHeader();
    return;
  }

  if (kind === "agent_thought_chunk" || kind === "agent_message_chunk") {
    let active = getActiveAssistant();
    if (!active) {
      active = { id: nextId("a"), role: "assistant", text: "", thinking: "", tools: [], parts: [], streaming: true, modelName: activeModelName() };
      setActiveAssistant(active);
      state.messages.push(active);
      registerMsg(active);
      ensureNodeDirect(active, true);
      $("empty").classList.add("hidden");
      syncTyping();
    }
    const txt = u.content?.text || "";
    if (!turnReplayLoop && !state.replaying) {
      recordLiveTurnChunk(kind === "agent_thought_chunk" ? "think" : "text", txt.length);
      if (!telemetryThrottleTimer) {
        telemetryThrottleTimer = setTimeout(() => {
          telemetryThrottleTimer = 0;
          renderTelemetryBar();
        }, 400);
      }
    }
    if (kind === "agent_thought_chunk") {
      appendAssistantTextPart(active, "think", txt);
      markStreamDirty(active.id, "think");
    } else {
      appendAssistantTextPart(active, "text", txt);
      markStreamDirty(active.id, "text");
    }
    return;
  }

  if (kind === "tool_call" || kind === "tool_call_update") {
    let active = getActiveAssistant();
    if (!active) {
      active = { id: nextId("a"), role: "assistant", text: "", thinking: "", tools: [], parts: [], streaming: true, modelName: activeModelName() };
      setActiveAssistant(active);
      state.messages.push(active);
      registerMsg(active);
      $("empty").classList.add("hidden");
      syncTyping();
    }
    const n = getNode(active.id) || ensureNodeDirect(active, true);
    const tid = u.toolCallId || nextId("t");
    let existing = active.tools.find((t) => t.id === tid);
    const output = extractToolOutput(u);
    const summary = extractToolSummary(u);
    const tInput = extractToolInput(u);
    const tDiff = extractToolDiff(u);
    const rawArgs = (u.rawInput && typeof u.rawInput === "object" ? u.rawInput : (u.args && typeof u.args === "object" ? u.args : null));
    if (!existing) {
      existing = {
        id: tid,
        name: u.name || u.kind || "tool",
        kind: u.kind || "",
        status: u.status || "running",
        summary,
        input: tInput,
        rawArgs: rawArgs,
        output,
        diff: tDiff,
        startedAt: turnReplayLoop || state.replaying ? 0 : Date.now(),
      };
      active.tools.push(existing);
      appendAssistantToolPart(active, existing);
    } else {
      if (u.name) existing.name = u.name;
      if (u.kind) existing.kind = u.kind;
      if (u.status) existing.status = u.status;
      if (summary) existing.summary = summary;
      if (tInput) existing.input = tInput;
      if (rawArgs) existing.rawArgs = rawArgs;
      if (output) existing.output = output;
      if (tDiff) existing.diff = tDiff;
      if (!turnReplayLoop && !state.replaying && existing.status !== "running" && existing.durationMs == null && existing.startedAt) {
        existing.durationMs = Date.now() - existing.startedAt;
      }
    }
    syncTimelineParts(n, active, false);
    syncAssistantVisibility(n, active);
    maybeFollow();
  }
}

function handleReplayUpdate(u) {
  const kind = u.sessionUpdate;
  if (kind === "available_commands_update") {
    state.commands = u.availableCommands || [];
    return;
  }
  if (kind === "usage_update") {
    state.usage = { used: u.used || 0, size: u.size || activeMaxTokens() };
    return;
  }
  if (kind === "user_message_chunk") {
    replayAssistant = null;
    const chunkText = u.content?.type === "text" ? String(u.content.text || "") : "";
    const isImg = u.content?.type === "image" && u.content.data;
    if (replayUser && !isImg && chunkText) {
      const prevIsCompact = isCompactText(replayUser.text);
      const nextIsCompact = isCompactText(chunkText);
      const isCompactContinuation = prevIsCompact && replayUser.text.trim() === "/compact" && /^\s+/.test(chunkText) && !nextIsCompact;
      // /compact 与相邻用户消息之间无助手回复，绝不能合并到同一个用户消息对象中
      if (!isCompactContinuation && (prevIsCompact || nextIsCompact || replayUser.text)) {
        replayUser = null;
      }
    }
    if (!replayUser) {
      replayUser = { id: nextId("u"), role: "user", text: "", thumbs: [] };
      state.messages.push(replayUser);
    }
    if (isImg) {
      replayUser.thumbs.push(`data:${u.content.mimeType || "image/jpeg"};base64,${u.content.data}`);
    } else if (chunkText) {
      replayUser.text += chunkText;
    }
    return;
  }
  if (kind === "agent_thought_chunk" || kind === "agent_message_chunk" || kind === "tool_call" || kind === "tool_call_update") {
    replayUser = null;
    if (!replayAssistant) {
      replayAssistant = { id: nextId("a"), role: "assistant", text: "", thinking: "", tools: [], parts: [], streaming: false };
      state.messages.push(replayAssistant);
    }
    if (kind === "agent_thought_chunk") {
      appendAssistantTextPart(replayAssistant, "think", u.content?.text || "");
    } else if (kind === "agent_message_chunk") {
      appendAssistantTextPart(replayAssistant, "text", u.content?.text || "");
    } else {
      const tid = u.toolCallId || nextId("t");
      let ex = replayAssistant.tools.find((t) => t.id === tid);
      const out = extractToolOutput(u);
      const sum = extractToolSummary(u);
      const tin = extractToolInput(u);
      const td = extractToolDiff(u);
      const rawArgs = (u.rawInput && typeof u.rawInput === "object" ? u.rawInput : (u.args && typeof u.args === "object" ? u.args : null));
      if (!ex) {
        ex = { id: tid, name: u.name || u.kind || "tool", kind: u.kind || "", status: u.status || "completed", summary: sum, input: tin, rawArgs: rawArgs, output: out, diff: td };
        replayAssistant.tools.push(ex);
        appendAssistantToolPart(replayAssistant, ex);
      } else {
        if (u.name) ex.name = u.name;
        if (u.kind) ex.kind = u.kind;
        if (u.status) ex.status = u.status;
        if (sum) ex.summary = sum;
        if (tin) ex.input = tin;
        if (rawArgs) ex.rawArgs = rawArgs;
        if (out) ex.output = out;
        if (td) ex.diff = td;
      }
    }
  }
}

function applyUsageStats(u) {
  if (!u || !u.ok) return;
  if (u.sessionId && state.sessionId && u.sessionId !== state.sessionId) return;
  state.usageStats = u;
  if (u.contextLength > 0) {
    state.usage = { used: u.contextLength, size: activeMaxTokens() };
  }
  if (u.compacted && !state.loadingSession && !state.replaying) {
    const runningCompact = !state.busy
      ? [...state.messages].reverse().find((m) => m.kind === "compact" && m.compactStatus === "running")
      : null;
    if (runningCompact) {
      runningCompact.compactStatus = "done";
      updateCompactMsg(runningCompact);
      saveCurrentSessionCache();
    } else if (state.messages.length > 0) {
      const tail = state.messages[state.messages.length - 1];
      const hasTailCompact = tail && (tail.kind === "compact" || isCompactText(tail.text));
      if (!hasTailCompact) {
        const cMsg = { id: nextId("u"), role: "user", kind: "compact", compactStatus: "done", text: "/compact", thumbs: [] };
        state.messages.push(cMsg);
        registerMsg(cMsg);
        ensureNodeDirect(cMsg, false);
        saveCurrentSessionCache();
      }
    }
  }
  renderUsageStrip();
  if (!$("consoleSheet")?.classList.contains("hidden")) {
    renderQuotaView();
  }
}

export async function fetchSessionUsage(sessionId) {
  const sid = sessionId || state.sessionId;
  if (!sid) return null;
  try {
    const res = await fetch(`/api/session/usage?sessionId=${encodeURIComponent(sid)}`, { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    if (sid !== state.sessionId) return null;
    applyUsageStats(data);
    return data;
  } catch {
    return null;
  }
}

function applySessionResult(res, sid, cwd, title) {
  state.sessionId = res?.sessionId || sid || "";
  if (cwd) state.sessionCwd = cwd;
  if (title) {
    const preview = state.sessions.find((s) => s.sessionId === state.sessionId)?.preview || title;
    state.sessionTitle = keepBetterTitle(state.sessionTitle, pickChineseSessionTitle(title, preview));
  }
  if (res?.configOptions) state.configOptions = res.configOptions;
  if (res?.models) state.models = res.models;
  if (res?.modes) state.modes = res.modes;
  try {
    localStorage.setItem("agy_last_session_v1", JSON.stringify({ id: state.sessionId, cwd: state.sessionCwd, title: state.sessionTitle }));
  } catch {}
  const inp = $("input");
  if (inp && !inp.value) {
    const savedDraft = loadDraft(state.sessionId);
    if (savedDraft) {
      inp.value = savedDraft;
      autoResizeInput();
      updateComposerState();
    }
  }
  reportClientVisibility(document.visibilityState === "visible");
  refreshHeader();
  fetchSessionUsage(state.sessionId);
  updateSidebarBadge();
  refreshSidebarIfOpen();
}

const TITLE_CJK_RE = /[\u4e00-\u9fff]/;
const PLACEHOLDER_TITLES = new Set(["新会话", "新对话", "历史会话"]);

// 本地已有的中文标题优先于纯英文自动摘要，避免切换/刷新会话时被覆盖
function isMeaningfulChineseTitle(value) {
  const t = String(value == null ? "" : value).trim();
  return TITLE_CJK_RE.test(t) && !PLACEHOLDER_TITLES.has(t);
}

function keepBetterTitle(current, candidate) {
  const cur = String(current == null ? "" : current).trim();
  const next = String(candidate == null ? "" : candidate).trim();
  if (!next) return cur;
  if (isMeaningfulChineseTitle(cur) && !isMeaningfulChineseTitle(next)) return cur;
  return next;
}

function sessionDisplayTitle(s, localTitle) {
  const hasSource = Boolean(s?.displayTitle || s?.title || s?.preview);
  const picked = hasSource ? pickChineseSessionTitle(s.displayTitle || s.title, s.preview) : "历史会话";
  return keepBetterTitle(localTitle, picked);
}

function sessionTitleFromList(sid) {
  const s = state.sessions.find((item) => item.sessionId === sid);
  if (!s) return "历史会话";
  const local = state.sessionId === sid ? state.sessionTitle : "";
  return sessionDisplayTitle(s, local);
}

export function refreshSessionsList() {
  const dbReq = fetch("/api/sessions", { cache: "no-store" })
    .then((r) => r.json())
    .catch(() => ({ sessions: [], workspaces: PRESET_WORKSPACES }));

  // agy acp 的 session/list 跨 cwd 返回同一份会话列表，仅请求一次避免并发扫描风暴
  const acpReq = rpc("session/list", { cwd: state.sessionCwd || AGY_DIR }, 6000)
    .then((r) => r?.sessions || [])
    .catch(() => []);

  return Promise.all([dbReq, acpReq]).then(([dbData, acpList]) => {
    const map = Object.create(null);
    const prevTitles = Object.create(null);
    state.sessions.forEach((s) => { if (s?.sessionId) prevTitles[s.sessionId] = s.displayTitle || s.title || ""; });
    const busySet = new Set(Array.isArray(dbData?.busySessionIds) ? dbData.busySessionIds : []);
    (dbData?.sessions || []).forEach((s) => {
      if (!s?.sessionId) return;
      if (s.busy) busySet.add(s.sessionId);
      const local = prevTitles[s.sessionId] || (s.sessionId === state.sessionId ? state.sessionTitle : "");
      map[s.sessionId] = { ...s, displayTitle: sessionDisplayTitle(s, local) };
    });
    (acpList || []).forEach((s) => {
      if (!s?.sessionId) return;
      if (!map[s.sessionId]) {
        const local = prevTitles[s.sessionId] || (s.sessionId === state.sessionId ? state.sessionTitle : "");
        map[s.sessionId] = { ...s, busy: busySet.has(s.sessionId), displayTitle: sessionDisplayTitle(s, local) };
      } else {
        if (s.title && !map[s.sessionId].title) map[s.sessionId].title = s.title;
        if (s.updatedAt && String(s.updatedAt) > String(map[s.sessionId].updatedAt || "")) {
          map[s.sessionId].updatedAt = s.updatedAt;
        }
        if (busySet.has(s.sessionId)) map[s.sessionId].busy = true;
        const merged = map[s.sessionId];
        const local = prevTitles[merged.sessionId] || (merged.sessionId === state.sessionId ? state.sessionTitle : "");
        merged.displayTitle = sessionDisplayTitle({ ...merged, preview: s.preview || merged.preview }, local);
      }
    });

    const wsSet = new Set(PRESET_WORKSPACES);
    (dbData?.workspaces || []).forEach((w) => { if (w) wsSet.add(w); });
    state.workspaces = Array.from(wsSet);
    state.sessions = Object.values(map).sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
    renderSessionFilters();
    renderSessionsDrawer();
    return state.sessions;
  });
}

let loadToken = 0;
let replaySettling = false;
let replaySettleTimer = null;
let replaySettleMaxTimer = null;
let replaySettleResolve = null;

function bumpReplaySettle() {
  if (!replaySettling || !replaySettleResolve) return;
  clearTimeout(replaySettleTimer);
  replaySettleTimer = setTimeout(finishReplaySettle, 160);
}

function finishReplaySettle() {
  clearTimeout(replaySettleTimer);
  clearTimeout(replaySettleMaxTimer);
  replaySettleTimer = null;
  replaySettleMaxTimer = null;
  replaySettling = false;
  const done = replaySettleResolve;
  replaySettleResolve = null;
  if (done) done();
}

function waitReplaySettle(myToken) {
  return new Promise((resolve) => {
    if (myToken !== loadToken) return resolve();
    replaySettling = true;
    replaySettleResolve = resolve;
    replaySettleTimer = setTimeout(finishReplaySettle, 160);
    replaySettleMaxTimer = setTimeout(finishReplaySettle, 1500);
  });
}

const sessionCache = new Map();
const MAX_SESSION_CACHE = 15;

function cloneMessagesForCache(msgs) {
  return (msgs || []).map((m) => {
    const tools = (m.tools || []).map((t) => ({ ...t }));
    const toolById = new Map(tools.map((t) => [t.id, t]));
    const parts = (m.parts || []).map((p) => (
      p.type === "tools"
        ? { type: "tools", groupOpen: Boolean(p.groupOpen), tools: (p.tools || []).map((t) => toolById.get(t.id) || { ...t }) }
        : { ...p }
    ));
    return {
      ...m,
      streaming: false,
      thumbs: m.thumbs ? m.thumbs.slice() : [],
      tools,
      parts,
    };
  });
}

function saveCurrentSessionCache() {
  const sid = state.sessionId;
  if (!sid || state.replaying || state.loadingSession) return;
  const meta = state.sessions.find((s) => s.sessionId === sid);
  const entry = {
    sessionId: sid,
    cwd: state.sessionCwd,
    title: state.sessionTitle,
    agyPid: state.health?.agy?.pid || null,
    metaUpdatedAt: meta?.updatedAt || "",
    metaStepCount: meta?.stepCount ?? null,
    cachedAt: Date.now(),
    turnId: state.turnId || "",
    turnSeq: state.turnSeq || 0,
    usage: state.usage ? { ...state.usage } : null,
    usageStats: state.usageStats ? { ...state.usageStats } : null,
    configOptions: state.configOptions ? state.configOptions.map((o) => ({ ...o })) : null,
    models: state.models || null,
    modes: state.modes || null,
    messages: cloneMessagesForCache(state.messages),
  };
  sessionCache.delete(sid);
  sessionCache.set(sid, entry);
  if (sessionCache.size > MAX_SESSION_CACHE) {
    const oldest = sessionCache.keys().next().value;
    if (oldest) sessionCache.delete(oldest);
  }
}

function updateCachedSessionOnDone(sid, { error = null, usage = null, usageStats = null, msgId = "" } = {}) {
  const cached = sid ? sessionCache.get(sid) : null;
  if (!cached || !Array.isArray(cached.messages)) return;
  let changed = false;
  cached.messages.forEach((m) => {
    if (!m) return;
    if (m.role === "assistant" && m.streaming) {
      m.streaming = false;
      if (error && !m.text) m.text = "执行出错：" + error;
      changed = true;
    }
    if (m.kind === "compact" && (m.compactStatus === "running" || (msgId && m.id === msgId))) {
      m.compactStatus = error ? "error" : "done";
      if (error) m.compactError = error;
      changed = true;
    }
  });
  if (usageStats?.ok) {
    cached.usageStats = { ...usageStats };
    if (usageStats.contextLength > 0) cached.usage = { used: usageStats.contextLength, size: activeMaxTokens() };
  } else if (usage?.totalTokens && !cached.usage) {
    cached.usage = { used: usage.totalTokens, size: activeMaxTokens() };
  }
  if (changed) cached.cachedAt = Date.now();
}

function restoreFromSessionCache(cached, sessionId, targetCwd, title) {
  state.sessionId = sessionId;
  state.sessionCwd = targetCwd || cached.cwd || AGY_DIR;
  state.sessionTitle = title || cached.title || sessionTitleFromList(sessionId);
  state.messages = cloneMessagesForCache(cached.messages);
  state.usage = cached.usage ? { ...cached.usage } : null;
  state.usageStats = cached.usageStats ? { ...cached.usageStats } : null;
  if (cached.configOptions) state.configOptions = cached.configOptions;
  if (cached.models) state.models = cached.models;
  if (cached.modes) state.modes = cached.modes;
  resetTurnSync();
  if (cached.turnId) state.turnId = cached.turnId;
  if (cached.turnSeq > 0) {
    state.turnSeq = cached.turnSeq;
    for (let i = 1; i <= cached.turnSeq; i++) state.appliedSeqs.add(i);
  }
  applySessionResult({ sessionId }, sessionId, state.sessionCwd, state.sessionTitle);
}

export async function loadSession(sessionId, cwd, title) {
  if (!sessionId) return;
  state.pendingRefillMsgId = "";
  const inp = $("input");
  if (inp && state.sessionId) saveDraft(state.sessionId, inp.value);
  if (inp && state.sessionId !== sessionId) {
    inp.value = loadDraft(sessionId);
    autoResizeInput();
  }
  saveCurrentSessionCache();
  finishReplaySettle();
  const myToken = ++loadToken;
  const targetCwd = cwd || AGY_DIR;
  const metaForTitle = state.sessions.find((s) => s.sessionId === sessionId);
  const pickedTitle = title ? pickChineseSessionTitle(title, metaForTitle?.preview || title) : "";
  const localTitle = state.sessionId === sessionId ? state.sessionTitle : "";
  const targetTitle = keepBetterTitle(localTitle, pickedTitle) || sessionTitleFromList(sessionId);

  // 先切 sessionId：agy 回放的 session/update 带的是目标会话 id，
  // 若仍是旧 id，handleIncoming 的会话过滤会把整段历史丢掉（旧会话的实时增量反而混进来）
  state.sessionId = sessionId;
  state.sessionCwd = targetCwd;
  if (targetTitle) state.sessionTitle = targetTitle;
  syncCurrentQueueState();
  // busy 属于上一个会话（除非本会话本地仍有在途 direct/queue prompt）；防止旧会话状态触发误重放
  state.busy = getInFlightCount(sessionId) > 0;
  state.bgWaiting = false;
  state.bgRunning = false;
  state.bgTaskCount = 0;
  state.bgTasks = [];
  state.disconnectedWhileBusy = false;
  state.replaying = false;
  state.loadingSession = true;
  state.messages = [];
  state.usage = null;
  state.usageStats = null;
  resetTurnSync();
  replayAssistant = null;
  replayUser = null;
  setActiveAssistant(null);
  renderAll();

  const turn = await fetch(`/api/session/turn?sessionId=${encodeURIComponent(sessionId)}&afterSeq=999999999`, { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  if (myToken !== loadToken) return;

  const cached = sessionCache.get(sessionId);
  const curAgyPid = state.health?.agy?.pid || null;
  const meta = state.sessions.find((s) => s.sessionId === sessionId);
  const cachedTailCompact = Boolean(
    cached?.messages?.length &&
    (cached.messages[cached.messages.length - 1]?.kind === "compact" ||
      isCompactText(cached.messages[cached.messages.length - 1]?.text))
  );

  // 目标会话正在后台运行或挂着未完成的后台任务：严禁调 session/load（agy acp 会 ForceStopCascadeTree 杀掉运行中的任务与子任务）
  const turnActive = Boolean(turn?.ok && turn.found && (turn.busy || turn.bgWaiting || turn.bgRunning));
  if (turnActive) {
    state.loadingSession = false;
    state.bgWaiting = Boolean(turn.bgWaiting);
    state.bgRunning = Boolean(turn.bgRunning);
    state.bgTaskCount = Number(turn.bgTaskCount || 0);
    state.bgTasks = Array.isArray(turn.bgTasks) ? turn.bgTasks : [];
    if (cached && (!curAgyPid || !cached.agyPid || cached.agyPid === curAgyPid)) {
      restoreFromSessionCache(cached, sessionId, targetCwd, targetTitle);
      const last = state.messages[state.messages.length - 1];
      if (last && last.role === "assistant" && (turn.promptBusy || turn.bgRunning)) {
        last.streaming = true;
        setActiveAssistant(last);
        registerMsg(last);
      }
      state.busy = Boolean(turn.promptBusy || getInFlightCount(sessionId) > 0);
      state.disconnectedWhileBusy = true;
      renderAll();
      syncTyping();
      syncScreenWakeLock();
      fetchSessionUsage(sessionId);
      fetchWorkspaceEnv(true);
      return syncTurnAfterReconnect({ fromReload: false, silent: true });
    }
    state.busy = Boolean(turn.promptBusy || getInFlightCount(sessionId) > 0);
    state.disconnectedWhileBusy = true;
    renderAll();
    syncTyping();
    syncScreenWakeLock();
    fetchSessionUsage(sessionId);
    fetchWorkspaceEnv(true);
    return syncTurnAfterReconnect({ fromReload: true, silent: true });
  }

  // 空闲且本地缓存新鲜、同 agy 进程：毫秒级秒切，无需重走 session/load
  const sameAgy = !curAgyPid || !cached?.agyPid || cached.agyPid === curAgyPid;
  const latestTurnTs = Math.max(turn?.completedAt || 0, turn?.lastReactiveAt || 0);
  const noNewTurn = !turn?.found || (
    (!latestTurnTs || (cached && latestTurnTs <= cached.cachedAt)) &&
    (!turn.seq || (cached && turn.seq <= (cached.turnSeq || 0)))
  );
  const metaUnchanged = !meta || !cached?.metaUpdatedAt ||
    (meta.updatedAt === cached.metaUpdatedAt && meta.stepCount === cached.metaStepCount);
  if (cached && cached.messages.length > 0 && sameAgy && noNewTurn && metaUnchanged) {
    state.loadingSession = false;
    restoreFromSessionCache(cached, sessionId, targetCwd, targetTitle);
    // 若离开期间压缩已完成，修正缓存里遗留的 running 状态
    state.messages.forEach((m) => {
      if (m?.kind === "compact" && m.compactStatus === "running") {
        m.compactStatus = turn?.error ? "error" : "done";
        if (turn?.error) m.compactError = turn.error;
      }
    });
    renderAll();
    fetchSessionUsage(sessionId);
    fetchWorkspaceEnv(true);
    return;
  }

  state.replaying = true;
  return rpc("session/load", { sessionId, cwd: targetCwd, mcpServers: [] }, 45000).then(async (res) => {
    if (myToken !== loadToken) return; // 已被更新的一次切换取代
    await waitReplaySettle(myToken);
    if (myToken !== loadToken) return;
    state.replaying = false;
    state.loadingSession = false;
    state.messages.forEach((m) => { if (m.role === "assistant") m.streaming = false; });
    if (cachedTailCompact && state.messages.length > 0) {
      const tail = state.messages[state.messages.length - 1];
      if (!(tail && (tail.kind === "compact" || isCompactText(tail.text)))) {
        state.messages.push({ id: nextId("u"), role: "user", kind: "compact", compactStatus: "done", text: "/compact", thumbs: [] });
      }
    }
    if (turn?.ok && turn.found && !turn.busy && !turn.bgWaiting && !turn.bgRunning) {
      if (turn.turnId) state.turnId = turn.turnId;
      if (turn.seq > 0) state.turnSeq = turn.seq;
    }
    applySessionResult(res, sessionId, targetCwd, targetTitle);
    renderAll();
    saveCurrentSessionCache();
    fetchWorkspaceEnv(true);
    if (turn?.ok && turn.found && turn.busy) {
      const last = state.messages[state.messages.length - 1];
      if (last && last.role === "assistant") {
        last.streaming = true;
        setActiveAssistant(last);
        registerMsg(last);
      }
      state.busy = true;
      state.disconnectedWhileBusy = true;
      syncTyping();
      return syncTurnAfterReconnect({ fromReload: true });
    }
  }).catch((err) => {
    if (myToken !== loadToken) return;
    finishReplaySettle();
    state.replaying = false;
    state.loadingSession = false;
    toast("加载会话失败: " + err.message, "error");
    return newSession(targetCwd);
  });
}

async function applyDefaultModelIfNeeded(sessionId) {
  if (!sessionId) return;
  try {
    if (settings.defaultModel) {
      const mOpt = getConfigOption("model");
      const mExists = (mOpt?.options || []).some((o) => o.value === settings.defaultModel);
      if (mExists && mOpt.currentValue !== settings.defaultModel) {
        const r = await rpc("session/set_config_option", { sessionId, configId: "model", value: settings.defaultModel }, 8000);
        if (r?.configOptions) state.configOptions = r.configOptions;
      }
    }
    if (settings.defaultThoughtLevel) {
      const tOpt = getConfigOption("thought_level");
      const tExists = (tOpt?.options || []).some((o) => o.value === settings.defaultThoughtLevel);
      if (tExists && tOpt.currentValue !== settings.defaultThoughtLevel) {
        const r = await rpc("session/set_config_option", { sessionId, configId: "thought_level", value: settings.defaultThoughtLevel }, 8000);
        if (r?.configOptions) state.configOptions = r.configOptions;
      }
    }
    if (settings.defaultMode) {
      const modeOpt = getConfigOption("mode");
      const modeExists = (modeOpt?.options || []).some((o) => o.value === settings.defaultMode);
      if (modeExists && modeOpt.currentValue !== settings.defaultMode) {
        const r = await rpc("session/set_config_option", { sessionId, configId: "mode", value: settings.defaultMode }, 8000);
        if (r?.configOptions) state.configOptions = r.configOptions;
      }
    }
    refreshHeader();
    if (!$("sheet").classList.contains("hidden")) renderModelSheet();
  } catch {}
}

export function newSession(cwd) {
  state.pendingRefillMsgId = "";
  const inp = $("input");
  if (inp && state.sessionId) saveDraft(state.sessionId, inp.value);
  if (inp) {
    inp.value = "";
    autoResizeInput();
  }
  saveCurrentSessionCache();
  state.queuedPrompt = null;
  renderQueueBar();
  updateComposerState();
  finishReplaySettle();
  const myToken = ++loadToken;
  const targetCwd = cwd || settings.defaultCwd || AGY_DIR;
  state.replaying = false;
  state.loadingSession = false;
  state.messages = [];
  state.usage = null;
  state.usageStats = null;
  resetTurnSync();
  setActiveAssistant(null);
  state.busy = false;
  state.bgWaiting = false;
  state.bgRunning = false;
  state.bgTaskCount = 0;
  state.bgTasks = [];
  state.disconnectedWhileBusy = false;
  syncScreenWakeLock();
  state.sessionTitle = "新会话";
  state.sessionCwd = targetCwd;
  renderAll();
  updateSidebarBadge();
  return rpc("session/new", { cwd: targetCwd, mcpServers: [] }, 10000).then(async (res) => {
    if (myToken !== loadToken) return;
    applySessionResult(res, res.sessionId, targetCwd, "新会话");
    syncCurrentQueueState();
    await applyDefaultModelIfNeeded(res.sessionId);
    if (myToken !== loadToken) return;
    refreshSessionsList();
    fetchWorkspaceEnv(true);
  }).catch((err) => toast("新建会话失败: " + err.message, "error"));
}

export function setConfigOption(configId, value) {
  if (!state.sessionId) return;
  rpc("session/set_config_option", { sessionId: state.sessionId, configId, value }).then((res) => {
    if (res?.configOptions) state.configOptions = res.configOptions;
    refreshHeader();
    if (!$("sheet").classList.contains("hidden")) renderModelSheet();
    if (!$("attachSheet").classList.contains("hidden")) renderAttachMenu();
    if (!$("consoleSheet")?.classList.contains("hidden")) renderQuotaView();
    toast("已切换");
  }).catch((err) => toast("切换失败: " + (err?.message || err), "error"));
}

export function clearLocalSessionCache() {
  sessionCache.clear();
  try { localStorage.removeItem("agy_drafts_v1"); } catch {}
  toast("已清理前端会话缓存与草稿");
}

export async function restartBridgeServer(force = false) {
  try {
    const r = await fetch("/api/server/restart", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force }),
    });
    const d = await r.json().catch(() => ({}));
    if (r.status === 409 && !force) {
      if (window.confirm(`${d.error || "仍有进行中任务"}，确定强制重启桥接服务吗？`)) {
        return restartBridgeServer(true);
      }
      return false;
    }
    if (!r.ok || !d.ok) {
      toast(d.error || `当前运行中的桥接暂不支持远程重启 (HTTP ${r.status})，请在桌面组件「维护与重置」点「重启 Antigravity」`, "warn");
      return false;
    }
    toast("正在重启 ACP 桥接，约 3 秒后自动重连…");
    setTimeout(() => {
      connect(true);
      setTimeout(() => { fetchQuota(true); fetchWorkspaceEnv(true); }, 1500);
    }, 2600);
    return true;
  } catch (e) {
    toast("触发重启失败: " + e.message, "error");
    return false;
  }
}

export function syncTurnAfterReconnect(opts = {}) {
  if (!state.sessionId) return Promise.resolve();
  if (turnSyncInFlight) return turnSyncInFlight;
  const fromReload = Boolean(opts && opts.fromReload);
  const silent = Boolean(opts && opts.silent);
  const reqAfterSeq = state.turnSeq > 0 ? state.turnSeq : 0;
  turnSyncInFlight = fetch(`/api/session/turn?sessionId=${encodeURIComponent(state.sessionId)}&afterSeq=${reqAfterSeq}`, { cache: "no-store" })
    .then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(async (turn) => {
      if (!turn?.ok || !turn.found) {
        if (state.disconnectedWhileBusy || state.busy) {
          state.disconnectedWhileBusy = false;
          state.busy = false;
          state.bgWaiting = false;
          state.bgRunning = false;
          state.bgTaskCount = 0;
          state.bgTasks = [];
          syncTyping();
          syncScreenWakeLock();
          return loadSession(state.sessionId, state.sessionCwd, state.sessionTitle);
        }
        return;
      }
      let effectiveTurn = turn;
      if (effectiveTurn.turnId && state.turnId && effectiveTurn.turnId !== state.turnId && reqAfterSeq > 0) {
        resetTurnSync();
        state.turnId = effectiveTurn.turnId;
        const r2 = await fetch(`/api/session/turn?sessionId=${encodeURIComponent(state.sessionId)}&afterSeq=0`, { cache: "no-store" });
        if (r2.ok) effectiveTurn = await r2.json();
      }
      const isRunningOrBg = Boolean(effectiveTurn.busy || effectiveTurn.bgWaiting || effectiveTurn.bgRunning);
      state.bgWaiting = Boolean(effectiveTurn.bgWaiting);
      state.bgRunning = Boolean(effectiveTurn.bgRunning);
      state.bgTaskCount = Number(effectiveTurn.bgTaskCount || 0);
      state.bgTasks = Array.isArray(effectiveTurn.bgTasks) ? effectiveTurn.bgTasks : [];

      // 仅在完全空闲且增量被截断时才允许走 session/load 全量重建；运行中或有后台任务时绝不调 session/load 以防 ForceStopCascadeTree
      if (effectiveTurn.truncated && !isRunningOrBg) {
        state.disconnectedWhileBusy = false;
        return loadSession(state.sessionId, state.sessionCwd, state.sessionTitle);
      }

      // 兜底防重：空闲会话且前端尚未建立 turnSeq 基线（如刚从历史加载或旧缓存恢复），
      // 桥接里残留的只是已完结的上一轮增量，不应再次追加到已有消息下方，直接对齐水位即可
      if (
        reqAfterSeq === 0 &&
        !state.turnId &&
        !fromReload &&
        !state.busy &&
        !state.disconnectedWhileBusy &&
        !isRunningOrBg &&
        !effectiveTurn.lastReactiveAt &&
        state.messages.length > 0
      ) {
        if (effectiveTurn.turnId) state.turnId = effectiveTurn.turnId;
        if (effectiveTurn.seq > 0) state.turnSeq = effectiveTurn.seq;
        saveCurrentSessionCache();
        return;
      }

      const hasUpdates = Array.isArray(effectiveTurn.updates) && effectiveTurn.updates.length > 0;
      if (state.disconnectedWhileBusy || state.busy || hasUpdates || isRunningOrBg) {
        // 仅在冷加载进入进行中回合且此前无实时 seq 时替换盘面草稿；常规断线重连严格走增量追加，绝不清空 timelineEl
        if (fromReload && reqAfterSeq === 0 && hasUpdates) {
          const active = getActiveAssistant();
          if (active) {
            active.text = "";
            active.thinking = "";
            active.tools = [];
            active.parts = [];
            const node = getNode(active.id);
            if (node) {
              node.tools.clear();
              node.partRefs = [];
              if (node.timelineEl) node.timelineEl.innerHTML = "";
            }
          }
        }
        const sorted = [...(effectiveTurn.updates || [])].sort((a, b) => (a.seq || 0) - (b.seq || 0));
        turnReplayLoop = true;
        try {
          sorted.forEach((item) => {
            if (item?.update) handleSessionUpdate(item.update, item.seq, effectiveTurn.turnId || state.turnId);
          });
        } finally {
          turnReplayLoop = false;
        }
        flushStream();
        state.disconnectedWhileBusy = false;

        const promptBusy = effectiveTurn.promptBusy != null ? Boolean(effectiveTurn.promptBusy) : Boolean(effectiveTurn.busy);
        if (!promptBusy && !effectiveTurn.bgRunning) {
          state.busy = false;
          const nowActive = getActiveAssistant();
          if (nowActive) {
            if (effectiveTurn.error && !nowActive.text) nowActive.text = "执行出错：" + effectiveTurn.error;
            finalizeAssistantMessage(nowActive);
            setActiveAssistant(null);
          }
          const pendingCompact = [...state.messages].reverse().find((m) => m.kind === "compact" && m.compactStatus === "running");
          if (pendingCompact) {
            if (effectiveTurn.error) {
              pendingCompact.compactStatus = "error";
              pendingCompact.compactError = effectiveTurn.error;
            } else {
              pendingCompact.compactStatus = "done";
              toast("上下文已压缩");
            }
            updateCompactMsg(pendingCompact);
          }
          syncTyping();
          syncScreenWakeLock();
          refreshHeader();
          if (hasUpdates && !silent) {
            setTimeout(() => fetchQuota(true), 800);
            fetchWorkspaceEnv(true);
          }
        } else {
          state.busy = promptBusy;
          syncTyping();
          syncScreenWakeLock();
        }
      }
    })
    .catch(() => {
      if (state.disconnectedWhileBusy || state.busy) {
        state.disconnectedWhileBusy = false;
        state.busy = false;
        syncTyping();
        syncScreenWakeLock();
      }
    })
    .finally(() => { turnSyncInFlight = null; });
  return turnSyncInFlight;
}

export function connect(forceRestart = false) {
  if (forceRestart && ws) { try { ws.close(); } catch {} ws = null; }
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
  if (ws) { try { ws.close(); } catch {} ws = null; }
  const proto = location.protocol === "https:" ? "wss://" : "ws://";
  ws = new WebSocket(proto + location.host + "/acp");
  ws.onopen = () => {
    reconnectAttempt = 0;
    lastWsMsgAt = Date.now();
    clearTimeout(connBannerTimer);
    clearTimeout(pongWatchTimer);
    rpc("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true },
    }, 8000).then((res) => {
      state.connected = true;
      state.agentInfo = res?.agentInfo || null;
      state.agentCapabilities = res?.agentCapabilities || null;
      clearTimeout(connBannerTimer);
      $("connBanner")?.classList.add("hidden");
      if (res?.agentInfo && $("engineInfo")) {
        $("engineInfo").textContent = `${res.agentInfo.name} ${res.agentInfo.version || ""}`;
      }
      reportClientVisibility(document.visibilityState === "visible");
      refreshHeader();
      fetchQuota(false);

      const urlParams = new URLSearchParams(location.search);
      const urlSession = urlParams.get("session");
      if (urlSession) {
        try { history.replaceState(null, "", location.pathname); } catch {}
      }

      if (state.sessionId && state.messages.length > 0 && (!urlSession || urlSession === state.sessionId)) {
        syncTurnAfterReconnect({ silent: true });
        return refreshSessionsList();
      }
      return refreshSessionsList().then(() => {
        if (urlSession) {
          const hit = state.sessions.find((s) => s.sessionId === urlSession);
          return loadSession(urlSession, hit?.cwd || settings.defaultCwd, hit?.title || "");
        }
        if (state.sessionId && state.messages.length > 0) return syncTurnAfterReconnect({ silent: true });
        const urlAction = urlParams.get("action");
        if (urlAction === "new") return newSession(settings.defaultCwd);
        if (settings.bootRestore) {
          try {
            const last = JSON.parse(localStorage.getItem("agy_last_session_v1") || "null");
            if (last?.id && state.sessions.some((s) => s.sessionId === last.id)) {
              return loadSession(last.id, last.cwd, last.title);
            }
          } catch {}
        }
        return newSession(settings.defaultCwd);
      });
    }).catch((err) => toast("ACP 初始化失败: " + err.message, "error"));
  };
  ws.onmessage = (ev) => {
    lastWsMsgAt = Date.now();
    clearTimeout(pongWatchTimer);
    for (const rawLine of String(ev.data || "").split("\n")) {
      const line = rawLine.trim();
      if (!line) continue;
      try { handleIncoming(JSON.parse(line)); } catch {}
    }
  };
  ws.onclose = () => {
    clearTimeout(pongWatchTimer);
    ws = null;
    state.connected = false;
    if (state.busy || state.bgWaiting || state.bgRunning) state.disconnectedWhileBusy = true;
    pendingRpc.forEach((p, id) => {
      if (p.timer) clearTimeout(p.timer);
      if (p.method === "session/prompt") pendingRpc.delete(id);
      else { p.reject(new Error("连接断开")); pendingRpc.delete(id); }
    });
    syncTyping();
    refreshHeader();
    clearTimeout(connBannerTimer);
    // 切后台短断连在 5 秒内静默自愈，仅在前台真正失联超过 5 秒时才展示顶部重连条
    connBannerTimer = setTimeout(() => {
      if (state.connected || document.visibilityState !== "visible" || !$("connBanner")) return;
      const cbt = $("connBanner").querySelector(".cbtext");
      if (cbt) {
        cbt.textContent = reconnectAttempt <= 2
          ? "正在静默恢复本地连接…"
          : "连不上本地 ACP 桥 · 请在 Termux 运行 ./scripts/antigravity-mobile";
      }
      $("connBanner").classList.remove("hidden");
    }, 5000);
    clearTimeout(reconnectTimer);
    const wait = Math.min(8000, 500 * Math.pow(1.4, reconnectAttempt++));
    reconnectTimer = setTimeout(() => connect(), wait);
  };
  ws.onerror = () => {};
}

setInterval(() => {
  if (document.visibilityState !== "visible") return;
  if (ws && ws.readyState === 1) {
    try { ws.send(JSON.stringify({ jsonrpc: "2.0", method: "agy/ping" })); } catch {}
  }
  if ((state.busy || state.bgWaiting || state.bgRunning) && state.sessionId && Date.now() - lastWsMsgAt > 10000) {
    syncTurnAfterReconnect({ silent: true });
  }
}, 15000);

export function wakeReconnect() {
  clearTimeout(wakeDebounceTimer);
  wakeDebounceTimer = setTimeout(() => {
    if (document.visibilityState !== "visible") return;
    if (!ws || ws.readyState === 3 || ws.readyState === 2) {
      clearTimeout(reconnectTimer);
      reconnectAttempt = 0;
      connect();
      return;
    }
    if (ws.readyState === 1) {
      clearTimeout(pongWatchTimer);
      try {
        ws.send(JSON.stringify({ jsonrpc: "2.0", method: "agy/ping" }));
        // Android Chrome 从后台解冻时主线程与本地 socket 恢复可能需要 2~4 秒，放宽至 6 秒避免误杀健康连接
        pongWatchTimer = setTimeout(() => {
          if (ws && ws.readyState === 1 && document.visibilityState === "visible") {
            if (state.busy || state.bgWaiting || state.bgRunning) state.disconnectedWhileBusy = true;
            try { ws.close(); } catch {}
          }
        }, 6000);
      } catch {
        try { ws.close(); } catch {}
      }
      if (state.sessionId && (state.disconnectedWhileBusy || state.busy || state.bgWaiting || state.bgRunning || state.messages.length > 0)) {
        syncTurnAfterReconnect({ silent: true });
      }
    }
  }, 400);
}

// ---------- Sending, Queueing, Stopping & Autocomplete ----------
export function renderQueueBar() {
  const bar = $("queueBar");
  const txt = $("queueText");
  if (!bar || !txt) return;
  const q = getSessionQueue(state.sessionId);
  state.queuedPrompt = q;
  bar.classList.toggle("hidden", !q);
  if (q) txt.textContent = q.rawText || (q.thumbs?.length ? `[${q.thumbs.length} 张图片]` : "待发送消息");
}

export function cancelQueuedPrompt(restoreToInput = false) {
  const q = getSessionQueue(state.sessionId);
  setSessionQueue(state.sessionId, null);
  renderQueueBar();
  if (restoreToInput && q && $("input")) {
    if (q.refillMsgId) state.pendingRefillMsgId = q.refillMsgId;
    $("input").value = q.rawText || "";
    $("input").focus();
    autoResizeInput();
  }
  updateComposerState();
}

export function flushQueuedPrompt(targetSid = state.sessionId) {
  const sid = targetSid || state.sessionId;
  const q = getSessionQueue(sid);
  if (!q || !state.connected || !sid) return;
  if (sid === state.sessionId && (state.busy || state.bgRunning)) return;
  setSessionQueue(sid, null);
  if (sid === state.sessionId) {
    renderQueueBar();
    updateComposerState();
  }
  dispatchPromptPayload(q, sid);
}

export function updateComposerState() {
  const hasText = $("input").value.trim().length > 0;
  const hasReadyAtt = state.pendingAttachments.some((a) => !a.loading && !a.failed);
  const anyLoading = state.pendingAttachments.some((a) => a.loading);
  const canSendNow = Boolean(state.connected && !anyLoading && (hasText || hasReadyAtt));
  const curQ = getSessionQueue(state.sessionId);
  state.queuedPrompt = curQ;
  const queueMode = settings.insertMode === "queue";
  const sendBtn = $("send");
  if (sendBtn) {
    if (state.busy) {
      if (queueMode) {
        const showDuringBusy = Boolean(!curQ && (hasText || hasReadyAtt));
        sendBtn.classList.toggle("hidden", !showDuringBusy);
        sendBtn.classList.toggle("is-queued", showDuringBusy);
        sendBtn.setAttribute("aria-label", showDuringBusy ? "排队发送" : "发送");
        sendBtn.title = showDuringBusy ? "本轮完成后自动发送" : "发送";
        sendBtn.disabled = !canSendNow || Boolean(curQ);
      } else {
        const showDuringBusy = Boolean(hasText || hasReadyAtt);
        sendBtn.classList.toggle("hidden", !showDuringBusy);
        sendBtn.classList.toggle("is-queued", false);
        sendBtn.setAttribute("aria-label", "直接插入");
        sendBtn.title = "直接插入当前对话发送";
        sendBtn.disabled = !canSendNow;
      }
    } else {
      sendBtn.classList.remove("hidden", "is-queued");
      sendBtn.setAttribute("aria-label", "发送");
      sendBtn.title = "发送";
      sendBtn.disabled = !canSendNow;
    }
  }
}

export function autoResizeInput() {
  const input = $("input");
  input.style.height = "auto";
  input.style.height = Math.min(160, Math.max(24, input.scrollHeight)) + "px";
}

export function compactSession() {
  if (!state.connected || !state.sessionId) {
    toast("尚未连接到后端", "warn");
    return false;
  }
  if (state.busy) {
    toast("当前有任务正在运行，请稍后再压缩", "warn");
    return false;
  }
  if (!state.messages.length) {
    toast("当前会话暂无可压缩的历史对话", "warn");
    return false;
  }
  return sendPrompt("/compact", { bypassInput: true });
}

function consumeRefillMessage(refillMsgId) {
  if (!refillMsgId) return;
  const idx = state.messages.findIndex((m) => m && m.id === refillMsgId);
  if (idx < 0) return;
  // 仅当该用户消息后没有新的普通用户提问时移除旧误发消息与紧随其后的中断回复
  const hasLaterUser = state.messages.slice(idx + 1).some((m) => m && m.role === "user" && m.kind !== "compact");
  if (hasLaterUser) return;
  const removed = state.messages.splice(idx);
  removed.forEach((m) => { if (m?.id) removeMsgDOM(m.id); });
  saveCurrentSessionCache();
  refreshHeader();
}

export function sendPrompt(overrideText, opts = {}) {
  if (!state.connected || !state.sessionId) return false;
  hideSuggestMenu();
  const bypassInput = Boolean(opts && opts.bypassInput && typeof overrideText === "string");
  const input = $("input");
  const rawText = bypassInput ? String(overrideText || "").trim() : input.value.trim();
  const readyAtts = bypassInput ? [] : state.pendingAttachments.filter((a) => !a.loading && !a.failed);
  if (!rawText && !readyAtts.length) return false;

  const isCompact = !readyAtts.length && isCompactText(rawText);
  if (isCompact && !state.messages.length) {
    toast("当前会话暂无可压缩的历史对话", "warn");
    return false;
  }

  const refillMsgId = bypassInput ? "" : (state.pendingRefillMsgId || "");
  if (!bypassInput) state.pendingRefillMsgId = "";

  const promptBlocks = [];
  let fullText = rawText;
  const thumbs = [];
  readyAtts.forEach((a) => {
    if (a.kind === "file") {
      fullText += `\n\n【文件：${a.name}】\n\`\`\`\n${a.text}\n\`\`\`\n【/文件】\n`;
    } else if (a.kind === "image" && a.data) {
      thumbs.push(a.data);
      const m = /^data:([^;]+);base64,(.*)$/.exec(a.data);
      if (m) promptBlocks.push({ type: "image", mimeType: m[1], data: m[2] });
    }
  });
  if (fullText.trim()) promptBlocks.unshift({ type: "text", text: fullText });
  if (!promptBlocks.length) return false;

  if (state.busy) {
    if (bypassInput || isCompact) {
      toast("当前有任务运行中，请等待完成", "warn");
      return false;
    }
    if (settings.insertMode === "queue") {
      if (getSessionQueue(state.sessionId)) {
        toast("当前会话已有 1 条排队消息，可先编辑或取消", "warn");
        return false;
      }
      setSessionQueue(state.sessionId, { rawText, fullText, promptBlocks, thumbs, isCompact: false, refillMsgId });
      input.value = "";
      saveDraft(state.sessionId, "");
      autoResizeInput();
      state.pendingAttachments = [];
      renderTray();
      renderQueueBar();
      updateComposerState();
      haptic(8);
      toast("已排队，当前回答完成后自动发送");
      return true;
    }
  }

  if (!bypassInput) {
    input.value = "";
    saveDraft(state.sessionId, "");
    autoResizeInput();
    state.pendingAttachments = [];
    renderTray();
  }
  return dispatchPromptPayload({ rawText, fullText, promptBlocks, thumbs, isCompact, refillMsgId }, state.sessionId);
}

function dispatchPromptPayload({ rawText, fullText, promptBlocks, thumbs, isCompact, refillMsgId }, targetSid = state.sessionId) {
  const sid = targetSid || state.sessionId;
  if (!sid) return false;
  const isCurrent = () => state.sessionId === sid;
  const uMsg = isCompact
    ? { id: nextId("u"), role: "user", kind: "compact", compactStatus: "running", text: rawText, thumbs: [] }
    : { id: nextId("u"), role: "user", text: fullText, thumbs };

  if (isCurrent()) {
    if (refillMsgId) consumeRefillMessage(refillMsgId);
    // 若在模型输出中直接插入新消息，先收口上一条流式助手块，让新回复自然接在插话下方
    const prevActive = getActiveAssistant();
    if (prevActive) {
      finalizeAssistantMessage(prevActive);
      setActiveAssistant(null);
    }
    if (!isCompact && state.sessionTitle === "新会话" && rawText) state.sessionTitle = rawText.slice(0, 26);
    state.messages.push(uMsg);
    registerMsg(uMsg);
    ensureNodeDirect(uMsg, true);
    $("empty").classList.add("hidden");
    state.busy = true;
    turnStartedAt = Date.now();
    resetTurnSync();
    setActiveAssistant(null);
    syncTyping();
    syncScreenWakeLock();
    refreshHeader();
    saveCurrentSessionCache();
    forceFollow();
    haptic(10);
  } else {
    const cached = sessionCache.get(sid);
    if (cached && Array.isArray(cached.messages)) {
      cached.messages.push({ ...uMsg, thumbs: thumbs ? thumbs.slice() : [], tools: [], parts: [] });
      cached.cachedAt = Date.now();
    }
  }

  const promptToken = ++promptSeq;
  addInFlightPrompt(sid, promptToken);

  rpc("session/prompt", { sessionId: sid, prompt: promptBlocks }, 0).then((res) => {
    delInFlightPrompt(sid, promptToken);
    const stillBusy = getInFlightCount(sid) > 0;
    if (!isCurrent()) {
      updateCachedSessionOnDone(sid, { isCompact, msgId: uMsg.id, usage: res?.usage });
      if (!stillBusy) setTimeout(() => flushQueuedPrompt(sid), 120);
      return;
    }
    const wasBusy = state.busy;
    const durSec = turnStartedAt ? Math.round((Date.now() - turnStartedAt) / 1000) : 0;
    if (!stillBusy) state.busy = false;
    const active = getActiveAssistant();
    let replyPreview = "";
    if (active && !stillBusy) {
      replyPreview = String(active.text || "").trim().slice(0, 100);
      finalizeAssistantMessage(active);
      setActiveAssistant(null);
    }
    if (isCompact) {
      uMsg.compactStatus = "done";
      updateCompactMsg(uMsg);
      toast("上下文已压缩");
    }
    if (res?.usage?.totalTokens && !state.usage) {
      state.usage = { used: res.usage.totalTokens, size: activeMaxTokens() };
    }
    saveCurrentSessionCache();
    syncTyping();
    syncScreenWakeLock();
    refreshHeader();
    if (wasBusy && !stillBusy) {
      haptic(15);
      if (!state.bgWaiting && !state.bgRunning && durSec >= Number(settings.notifyMinSec ?? 10)) {
        notifyBrowserDone({
          title: "Antigravity · 回复完成",
          body: replyPreview || (state.sessionTitle || "已完成回复"),
        });
      }
      setTimeout(() => fetchQuota(true), 1200);
      fetchWorkspaceEnv(true);
      if (state.sessionId) {
        fetchSessionUsage(state.sessionId);
        if (isCompact) {
          const cSid = state.sessionId;
          setTimeout(() => { if (state.sessionId === cSid) fetchSessionUsage(cSid); }, 700);
        }
      }
      if (!state.bgRunning) setTimeout(() => flushQueuedPrompt(sid), 120);
    }
  }).catch((err) => {
    delInFlightPrompt(sid, promptToken);
    const stillBusy = getInFlightCount(sid) > 0;
    if (!isCurrent()) {
      updateCachedSessionOnDone(sid, { isCompact, msgId: uMsg.id, error: err?.message || "请求中断" });
      return;
    }
    if (!stillBusy) state.busy = false;
    const active = getActiveAssistant();
    const uStillPresent = state.messages.includes(uMsg);
    if (active && !stillBusy) {
      if (!active.text) active.text = "请求中断或出错：" + err.message;
      finalizeAssistantMessage(active);
      setActiveAssistant(null);
    } else if (isCompact) {
      uMsg.compactStatus = "error";
      uMsg.compactError = err.message;
      updateCompactMsg(uMsg);
      toast("压缩失败: " + err.message, "error");
    } else if (/waiting for a permission/i.test(String(err?.message || ""))) {
      toast("当前正在等待授权或提问确认，请先处理后再插入消息", "warn");
    } else if (uStillPresent) {
      toast("发送失败: " + err.message, "error");
    }
    saveCurrentSessionCache();
    syncTyping();
    syncScreenWakeLock();
    if (!stillBusy) {
      notifyBrowserDone({
        title: "Antigravity · 任务出错",
        body: err?.message || "请求中断或出错",
        isError: true,
      });
    }
  });
  return true;
}

export function stopTurn() {
  if (!state.busy || !state.sessionId) return;
  rpc("session/cancel", { sessionId: state.sessionId }, 4000).catch(() => {});
  toast("已发送停止指令");
}

export function hideSuggestMenu() {
  $("suggestMenu")?.classList.add("hidden");
}

function showSlashSuggest(query) {
  const cmds = state.commands || [];
  const q = String(query || "").toLowerCase();
  const hits = cmds.filter((c) => !q || String(c.name || "").toLowerCase().includes(q) || String(c.description || "").toLowerCase().includes(q)).slice(0, 12);
  if (!hits.length) { hideSuggestMenu(); return; }
  const menu = $("suggestMenu"), list = $("suggestList");
  $("suggestHead").firstChild.textContent = "斜杠命令与技能 (/ 命令)";
  $("suggestCount").textContent = `${hits.length}/${cmds.length}`;
  list.innerHTML = "";
  hits.forEach((c) => {
    const item = el("button", "suggest-item");
    item.type = "button";
    item.appendChild(el("span", "suggest-key", "/" + c.name));
    item.appendChild(el("span", "suggest-desc", c.description || ""));
    item.addEventListener("click", () => {
      hideSuggestMenu();
      if (c.name === "compact") {
        $("input").value = "";
        autoResizeInput();
        updateComposerState();
        compactSession();
        return;
      }
      $("input").value = "/" + c.name + " ";
      $("input").focus();
      autoResizeInput();
      updateComposerState();
    });
    list.appendChild(item);
  });
  menu.classList.remove("hidden");
}

function showAtSuggest(query) {
  clearTimeout(suggestTimer);
  suggestTimer = setTimeout(() => {
    const cwd = state.sessionCwd || settings.defaultCwd || AGY_DIR;
    const qLower = String(query || "").toLowerCase();
    fetch(`/api/workspace/files?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(query || "")}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((res) => {
        const files = res?.files || [];
        const sessHits = (state.sessions || []).filter((s) =>
          s.sessionId && s.sessionId !== state.sessionId && (!qLower || String(s.title || "").toLowerCase().includes(qLower))
        ).slice(0, 3);
        const ruleHits = (state.env?.rules || []).filter((r) => !qLower || r.label.toLowerCase().includes(qLower)).slice(0, 3);
        const mcpHits = (state.env?.mcpServers || []).filter((m) => !m.disabled && (!qLower || m.name.toLowerCase().includes(qLower))).slice(0, 3);
        const artHits = (state.env?.artifacts || []).filter((a) => !qLower || a.name.toLowerCase().includes(qLower)).slice(0, 3);

        const total = files.length + sessHits.length + ruleHits.length + mcpHits.length + artHits.length;
        if (!total) { hideSuggestMenu(); return; }
        const menu = $("suggestMenu"), list = $("suggestList");
        $("suggestHead").firstChild.textContent = `@ 上下文引用 (${shortWs(cwd)})`;
        $("suggestCount").textContent = total + " 项";
        list.innerHTML = "";

        const insertRef = (replacement) => {
          $("input").value = $("input").value.replace(/@([^\s@]*)$/, replacement);
          hideSuggestMenu();
          $("input").focus();
          autoResizeInput();
          updateComposerState();
        };

        files.slice(0, 12).forEach((f) => {
          const item = el("button", "suggest-item");
          item.type = "button";
          item.appendChild(el("span", "suggest-key", "@" + f.path));
          item.appendChild(el("span", "suggest-desc", f.isDir ? "目录" : "文件"));
          item.addEventListener("click", () => insertRef("@" + f.path + " "));
          list.appendChild(item);
        });
        ruleHits.forEach((r) => {
          const item = el("button", "suggest-item");
          item.type = "button";
          item.appendChild(el("span", "suggest-key", "规则: " + r.label));
          item.appendChild(el("span", "suggest-desc", r.scope === "global" ? "全局规则" : "工作区规则"));
          item.addEventListener("click", () => insertRef(`@${r.path} `));
          list.appendChild(item);
        });
        mcpHits.forEach((m) => {
          const item = el("button", "suggest-item");
          item.type = "button";
          item.appendChild(el("span", "suggest-key", "MCP: " + m.name));
          item.appendChild(el("span", "suggest-desc", "使用 MCP 服务"));
          item.addEventListener("click", () => insertRef(`[使用 MCP: ${m.name}] `));
          list.appendChild(item);
        });
        artHits.forEach((a) => {
          const item = el("button", "suggest-item");
          item.type = "button";
          item.appendChild(el("span", "suggest-key", "产物: " + a.name));
          item.appendChild(el("span", "suggest-desc", "当前会话产物"));
          item.addEventListener("click", () => insertRef(`[参考产物: ${a.name}] `));
          list.appendChild(item);
        });
        sessHits.forEach((s) => {
          const item = el("button", "suggest-item");
          item.type = "button";
          item.appendChild(el("span", "suggest-key", "会话: " + (s.title || s.sessionId.slice(0, 8))));
          item.appendChild(el("span", "suggest-desc", shortWs(s.cwd)));
          item.addEventListener("click", () => insertRef(`[参考会话 ${s.title || ""} (ID: ${s.sessionId})] `));
          list.appendChild(item);
        });
        menu.classList.remove("hidden");
      })
      .catch(() => {});
  }, 130);
}

export function checkSuggestTrigger() {
  const v = $("input").value;
  if (/^\/([^\s]*)$/.test(v)) { showSlashSuggest(RegExp.$1); return; }
  const mAt = /(?:^|\s)@([^\s@]*)$/.exec(v);
  if (mAt) { showAtSuggest(mAt[1]); return; }
  hideSuggestMenu();
}
