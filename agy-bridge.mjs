#!/data/data/com.termux/files/usr/bin/node
// Antigravity 本地 ACP 桥与控制台后端
//
// 组成：
//   WS  127.0.0.1:3000  ←→  agy acp (stdio, NDJSON)
//   HTTP 127.0.0.1:8080  ←→  静态页 ~/agent-ui/acp-ui-web + /health + /api/*
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import { createThinkTranslator } from './think-translator.mjs';
import { createPrefsStore } from './agy-prefs.mjs';

const HOME = os.homedir();
const WS_PORT = Number(process.env.AGY_ACP_WS_PORT || 3000);
const WEB_PORT = Number(process.env.AGY_ACP_WEB_PORT || 8080);
const WEB_DIR = process.env.AGY_ACP_WEB_DIR || path.join(import.meta.dirname, 'web');
const AGY_BIN = process.env.AGY_ACP_BIN || path.join(HOME, '.local/bin/agy');
const AGY_DATA_DIR = path.join(HOME, '.gemini/antigravity-cli');
const DEFAULT_WORKSPACE = path.join(HOME, 'workspace');
const CLOUDCODE_BASE = 'https://daily-cloudcode-pa.googleapis.com/v1internal:';
// 仅允许本机页面来源访问：防止 DNS rebinding 与跨站请求伪造
const TRUSTED_ORIGINS = new Set([
  `http://127.0.0.1:${WEB_PORT}`,
  `http://localhost:${WEB_PORT}`,
  `http://[::1]:${WEB_PORT}`,
]);
const PERM_FALLBACK_MS = 60 * 1000;
const MAX_TEXT_READ_BYTES = 2 * 1024 * 1024;

// 桌面级偏好 / 权限 / 定制中心。默认 Turbo 等价于旧版全放行，行为不变；
// 切到 Default / Auto / Request Review 后由桥统一裁决，不再把
// --dangerously-skip-permissions 透传给 agy（否则 ACP 不会发权限询问）。
const prefsStore = createPrefsStore({
  home: HOME,
  dataDir: AGY_DATA_DIR,
  defaultWorkspace: DEFAULT_WORKSPACE,
});

const args = process.argv.slice(2);
const SKIP_PERMS = process.env.AGY_ACP_SKIP_PERMISSIONS === '1';
const acpArgs = ['acp', ...args];
if (SKIP_PERMS && !acpArgs.includes('--dangerously-skip-permissions')) {
  acpArgs.push('--dangerously-skip-permissions');
}
if (prefsStore.getPrefs().telemetry === false) {
  acpArgs.push('--disable-telemetry');
}

// Gemini API key 鉴权兜底（存在本地 600 文件时透传）
const KEYFILE = process.env.AGY_GEMINI_KEY_FILE || path.join(HOME, '.config/agy-gemini/key');
try {
  if (fs.existsSync(KEYFILE)) {
    const k = fs.readFileSync(KEYFILE, 'utf8').trim();
    if (k) {
      process.env.GEMINI_API_KEY = k;
      log('已载入 Gemini API key（' + KEYFILE + '）');
    }
  }
} catch (e) {
  log('读 Gemini API key 失败: ' + e.message);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.zip': 'application/zip',
};

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif', '.svg', '.ico']);
const TERMUX_OPEN_BIN = fs.existsSync('/data/data/com.termux/files/usr/bin/termux-open')
  ? '/data/data/com.termux/files/usr/bin/termux-open'
  : 'termux-open';
const SU_BIN = path.join(HOME, 'bin/su');

const clients = new Set();
let agy = null;
let agyBuf = '';
let restarting = false;
let restarts = 0;
const startedAt = Date.now();
let lastActivityAt = Date.now();

// ---- 热缓存自动压缩配置与状态 ----
const AUTO_COMPACT_WARM_MS = Number(process.env.AGY_AUTO_COMPACT_WARM_MS || 12 * 60 * 1000) || (12 * 60 * 1000);
const AUTO_COMPACT_COOLDOWN_MS = Number(process.env.AGY_AUTO_COMPACT_COOLDOWN_MS || 3 * 60 * 1000) || (3 * 60 * 1000);
const AUTO_COMPACT_MARKER_DIR = path.join(AGY_DATA_DIR, 'cache/autocompact');
const acpKnownSessions = new Set(); // 当前 agy acp 子进程已创建/加载的会话
const internalLoadingSessions = new Map(); // sid -> { rpcId, promise, resolve, reject, timer }
const internalLoadByRpcId = new Map(); // rpcId -> sid
const pendingLoads = new Map(); // client rpcId -> sid
const pendingClientInitIds = new Set(); // client initialize rpcIds
const internalInitPending = new Map(); // rpcId -> { resolve, reject, timer }
let agyInitialized = false;
const autoCompactState = new Map(); // sid -> { inFlight, rpcId, lastCompactAt, lastCompactStep, coldNotifiedStep }
const sessionMaxTokens = new Map(); // sid -> 上下文窗口上限
const queuedCompacts = new Map(); // sid -> { promptText, queuedAt } 回合结束后执行的排队压缩
let internalRpcSeq = 0;

function getAutoCompactState(sid) {
  let s = autoCompactState.get(sid);
  if (!s) {
    s = { inFlight: false, rpcId: '', lastCompactAt: 0, lastCompactStep: -1, coldNotifiedStep: -1 };
    autoCompactState.set(sid, s);
  }
  return s;
}

function readAutoCompactMarker(sid) {
  if (!sid || !/^[a-zA-Z0-9_-]+$/.test(sid)) return null;
  const f = path.join(AUTO_COMPACT_MARKER_DIR, `${sid}.json`);
  try {
    if (!fs.existsSync(f)) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

function clearAutoCompactMarker(sid) {
  if (!sid || !/^[a-zA-Z0-9_-]+$/.test(sid)) return;
  const f = path.join(AUTO_COMPACT_MARKER_DIR, `${sid}.json`);
  try {
    if (!fs.existsSync(f)) return;
    const prev = JSON.parse(fs.readFileSync(f, 'utf8'));
    prev.pendingCompact = false;
    prev.braked = false;
    prev.updatedAt = Date.now() / 1000;
    fs.writeFileSync(f, JSON.stringify(prev), 'utf8');
  } catch {}
}

function getTranscriptLastActivityMs(sid) {
  const w = transcriptWatchers.get(sid);
  if (w?.lastEntryAt) return w.lastEntryAt;
  const tp = getTranscriptPath(sid);
  if (tp && fs.existsSync(tp)) {
    try { return fs.statSync(tp).mtimeMs || 0; } catch {}
  }
  return 0;
}

const DEFAULT_MAX_TOKENS = 1048576;

function modelFallbackMaxTokens(model) {
  const m = String(model || '').toLowerCase();
  if (m.includes('gpt')) return 131072;
  if (m.includes('claude')) return 1000000;
  return DEFAULT_MAX_TOKENS;
}

function resolveSessionMaxTokens(sid, usage = null) {
  const direct = sid ? sessionMaxTokens.get(sid) : 0;
  if (Number.isFinite(direct) && direct > 1000) return direct;
  const model = usage?.last?.model || '';
  if (model) {
    const models = quotaCache?.data?.models || [];
    const hit = models.find((m) => m && (m.internalModel === model || m.id === model));
    if (hit && Number(hit.maxTokens) > 1000) {
      const v = Number(hit.maxTokens);
      if (sid) sessionMaxTokens.set(sid, v);
      return v;
    }
  }
  return modelFallbackMaxTokens(model);
}

function compactThresholdTokens(sid, usage) {
  const maxTokens = resolveSessionMaxTokens(sid, usage);
  if (compactConfig.legacyTokensFallback > 0) return compactConfig.legacyTokensFallback;
  return Math.round(maxTokens * compactConfig.thresholdPct / 100);
}

let lastCtxLimitsSig = '';
function syncCtxLimitsFile() {
  try {
    const sessions = {};
    for (const [sid, v] of sessionMaxTokens.entries()) {
      if (Number(v) > 1000) sessions[sid] = Number(v);
    }
    const payload = { defaultMaxTokens: DEFAULT_MAX_TOKENS, sessions };
    const text = JSON.stringify(payload);
    if (text === lastCtxLimitsSig) return;
    lastCtxLimitsSig = text;
    fs.mkdirSync(AUTO_COMPACT_MARKER_DIR, { recursive: true });
    const f = path.join(AUTO_COMPACT_MARKER_DIR, 'ctx_limits.json');
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, f);
  } catch (e) {
    log('写入 ctx_limits.json 失败:', e.message);
  }
}

// 自动压缩与排队压缩共用的发送逻辑
function triggerBridgeCompact(sid, { reason = 'auto', promptText = '', usage = null, hasPendingMarker = false } = {}) {
  if (!sid || !agy || !agy.stdin?.writable) return false;
  if (!acpKnownSessions.has(sid)) return false;

  const ac = getAutoCompactState(sid);
  if (ac.inFlight) return false;
  const now = Date.now();

  const resolvedUsage = usage?.ok ? usage : readSessionUsage(sid);
  const curTokens = Number(resolvedUsage?.contextLength || resolvedUsage?.promptLength || 0);
  const lastStep = Number(resolvedUsage?.last?.idx ?? resolvedUsage?.steps ?? 0);
  const queued = reason === 'queued';

  if (!queued) {
    if (!compactConfig.enabled && !hasPendingMarker) return false;
    const t = sessionTurns.get(sid);
    if (t?.busy) return false;
    const w = transcriptWatchers.get(sid);
    if (w && (w.openTasks.size > 0 || w.reactiveActive)) return false;
    if (refreshDbRunningSnapshot(false).set.has(sid)) return false;
    if (ac.lastCompactAt && now - ac.lastCompactAt < AUTO_COMPACT_COOLDOWN_MS) return false;
    if (!resolvedUsage || !resolvedUsage.ok || !resolvedUsage.last) return false;
    const thresholdTokens = compactThresholdTokens(sid, resolvedUsage);
    if (curTokens < thresholdTokens && !hasPendingMarker) return false;
    if (ac.lastCompactStep >= 0 && lastStep <= ac.lastCompactStep) return false;

    // 冷缓存保护：如果距离最后一条步骤已超过热缓存窗口，跳过自动压缩并仅提醒用户开新会话
    const lastMs = getTranscriptLastActivityMs(sid);
    if (lastMs > 0 && now - lastMs > AUTO_COMPACT_WARM_MS) {
      if (ac.coldNotifiedStep !== lastStep) {
        ac.coldNotifiedStep = lastStep;
        clearAutoCompactMarker(sid);
        const ctxK = Math.round(curTokens / 1000);
        const title = getSessionTitleQuick(sid);
        log(`会话 ${sid.slice(0, 8)} 已超 ${ctxK}k 但空闲超 ${Math.round((now - lastMs) / 60000)}m，跳过冷态自动压缩`);
        sendAndroidNotification({
          id: `agy-cold-${sid.slice(0, 8)}`,
          title: `Antigravity · 上下文已达 ${ctxK}k（建议开新会话）`,
          content: `[${title}] 空闲已久缓存可能已冷，已跳过自动压缩以防原价重算`,
          sessionId: sid,
          priority: 'high',
        });
      }
      return false;
    }
  }

  const rpcId = `bridge-compact-${Date.now()}-${++internalRpcSeq}`;
  const compactPrompt = queued
    ? (promptText || '/compact')
    : hasPendingMarker
      ? '/compact 保留当前任务目标、已完成文件路径、关键报错/结论与剩余待办。如果仍有未完成步骤，压缩后立即从断点继续执行；如果任务已全部完成，请仅简短确认已完成并等待指令。'
      : '/compact 保留当前任务目标、已完成进展、关键结论与剩余待办。仅当上一轮明确仍有未完成待办或等待继续执行时才继续推进；若任务已彻底完成或正在等待用户决策，请只做简要总结并停止等待指令。';

  ac.inFlight = true;
  ac.rpcId = rpcId;
  ac.lastCompactAt = now;
  ac.lastCompactStep = lastStep;
  clearAutoCompactMarker(sid);

  pendingPrompts.set(rpcId, sid);
  sessionTurns.set(sid, {
    turnId: `${now}-${++turnSeqCounter}`,
    busy: true,
    activePromptIds: new Set([rpcId]),
    startedAt: now,
    completedAt: 0,
    lastReactiveAt: 0,
    error: null,
    seq: 0,
    minSeq: 1,
    updates: [],
    lastReplyPreview: '',
    lastStreamedTail: '',
    isAutoCompact: true,
  });
  syncTranscriptForSession(sid, { emitNew: false, extendWatchMs: 30 * 60 * 1000 });

  const ctxK = Math.round(curTokens / 1000);
  log(`${queued ? '执行排队' : '触发热缓存'}自动压缩 sid=${sid.slice(0, 8)} ctx=${ctxK}k step=${lastStep}`);
  sendToClients({
    jsonrpc: '2.0',
    method: 'agy/autocompact',
    params: { sessionId: sid, status: 'started', tokens: curTokens, step: lastStep, queued },
  });

  try {
    agy.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: rpcId,
      method: 'session/prompt',
      params: { sessionId: sid, prompt: [{ type: 'text', text: compactPrompt }] },
    }) + '\n');
    return true;
  } catch (e) {
    pendingPrompts.delete(rpcId);
    ac.inFlight = false;
    const turn = sessionTurns.get(sid);
    if (turn) turn.busy = false;
    log('发送自动压缩请求失败:', e.message);
    return false;
  }
}

function maybeTriggerAutoCompact(sid, precomputedUsage = null) {
  if (!sid || !agy || !agy.stdin?.writable) return false;
  if (!acpKnownSessions.has(sid)) return false;

  const usage = precomputedUsage?.ok ? precomputedUsage : readSessionUsage(sid);
  const hasPendingMarker = Boolean(readAutoCompactMarker(sid)?.pendingCompact);
  if (!compactConfig.enabled && !hasPendingMarker) return false;
  if (usage?.ok && !hasPendingMarker) {
    const curTokens = Number(usage.contextLength || usage.promptLength || 0);
    if (curTokens < compactThresholdTokens(sid, usage)) return false;
  }
  return triggerBridgeCompact(sid, { reason: 'auto', usage, hasPendingMarker });
}

// ---- Android 通知配置与派发（非阻塞 termux-notification） ----
const NOTIFY_CONFIG_DIR = path.join(HOME, '.config/agy-ui');
const NOTIFY_CONFIG_FILE = path.join(NOTIFY_CONFIG_DIR, 'notify.json');
const DEFAULT_NOTIFY_CONFIG = {
  androidEnabled: true,
  onlyWhenHidden: true,
  minDurationSec: 10,
  sound: true,
  vibrate: true,
};
const TERMUX_NOTIFY_BIN = fs.existsSync('/data/data/com.termux/files/usr/bin/termux-notification')
  ? '/data/data/com.termux/files/usr/bin/termux-notification'
  : 'termux-notification';
const TERMUX_NOTIFY_RM_BIN = fs.existsSync('/data/data/com.termux/files/usr/bin/termux-notification-remove')
  ? '/data/data/com.termux/files/usr/bin/termux-notification-remove'
  : 'termux-notification-remove';
const OPEN_URL_BIN = path.join(HOME, 'bin/open-url');
const termuxNotifyAvailable = fs.existsSync('/data/data/com.termux/files/usr/bin/termux-notification');

function loadNotifyConfig() {
  try {
    if (fs.existsSync(NOTIFY_CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(NOTIFY_CONFIG_FILE, 'utf8'));
      return { ...DEFAULT_NOTIFY_CONFIG, ...(parsed || {}) };
    }
  } catch {}
  return { ...DEFAULT_NOTIFY_CONFIG };
}

function saveNotifyConfig(next) {
  const merged = {
    androidEnabled: Boolean(next?.androidEnabled ?? notifyConfig.androidEnabled),
    onlyWhenHidden: Boolean(next?.onlyWhenHidden ?? notifyConfig.onlyWhenHidden),
    minDurationSec: Math.max(0, Math.min(3600, Number(next?.minDurationSec ?? notifyConfig.minDurationSec) || 0)),
    sound: Boolean(next?.sound ?? notifyConfig.sound),
    vibrate: Boolean(next?.vibrate ?? notifyConfig.vibrate),
  };
  notifyConfig = merged;
  try {
    fs.mkdirSync(NOTIFY_CONFIG_DIR, { recursive: true });
    fs.writeFileSync(NOTIFY_CONFIG_FILE, JSON.stringify(merged, null, 2), 'utf8');
  } catch (e) {
    log('保存通知配置失败:', e.message);
  }
  return merged;
}

let notifyConfig = loadNotifyConfig();
const activeNotifIds = new Map(); // sessionId -> notifId

const translator = createThinkTranslator({
  log: (...a) => log(...a),
  broadcast: (obj) => sendToClients(obj),
});

// ---- 上下文自动压缩百分比配置（~/.config/agy-ui/compact.json） ----
const COMPACT_CONFIG_FILE = path.join(NOTIFY_CONFIG_DIR, 'compact.json');
const DEFAULT_COMPACT_CONFIG = {
  enabled: process.env.AGY_AUTO_COMPACT !== '0',
  thresholdPct: 45,
  legacyTokensFallback: Number(process.env.AGY_AUTO_COMPACT_TOKENS || 0) || 0,
};

function clampCompactPct(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return 45;
  return Math.max(15, Math.min(95, n));
}

function loadCompactConfig() {
  try {
    if (fs.existsSync(COMPACT_CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(COMPACT_CONFIG_FILE, 'utf8')) || {};
      return {
        enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_COMPACT_CONFIG.enabled,
        thresholdPct: clampCompactPct(parsed.thresholdPct),
        legacyTokensFallback:
          Number(parsed.legacyTokensFallback) > 0 ? Number(parsed.legacyTokensFallback) : DEFAULT_COMPACT_CONFIG.legacyTokensFallback,
      };
    }
  } catch {}
  return { ...DEFAULT_COMPACT_CONFIG };
}

function saveCompactConfig(next) {
  const merged = {
    enabled: typeof next?.enabled === 'boolean' ? next.enabled : compactConfig.enabled,
    thresholdPct: clampCompactPct(next?.thresholdPct ?? compactConfig.thresholdPct),
    legacyTokensFallback: 0,
  };
  compactConfig = merged;
  try {
    fs.mkdirSync(NOTIFY_CONFIG_DIR, { recursive: true });
    fs.writeFileSync(COMPACT_CONFIG_FILE, JSON.stringify(merged, null, 2), 'utf8');
  } catch (e) {
    log('保存压缩配置失败:', e.message);
  }
  return merged;
}

let compactConfig = loadCompactConfig();
syncCtxLimitsFile();

function isSessionVisibleInForeground(sessionId) {
  const now = Date.now();
  for (const c of clients) {
    if (c.readyState !== 1) continue;
    if (!c.clientVisible) continue;
    if (now - (c.lastSeenAt || 0) > 120000) continue;
    if (!sessionId || !c.activeSessionId || c.activeSessionId === sessionId) {
      return true;
    }
  }
  return false;
}

function cleanPreview(text, maxLen = 120) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '[代码]')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#*_`>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sendAndroidNotification({ id, title, content, sessionId = '', priority = 'high', force = false }) {
  return new Promise((resolve) => {
    if (!termuxNotifyAvailable) return resolve({ ok: false, error: '未检测到 termux-notification' });
    if (!force && !notifyConfig.androidEnabled) return resolve({ ok: false, skipped: 'disabled' });
    if (!force && notifyConfig.onlyWhenHidden && isSessionVisibleInForeground(sessionId)) {
      return resolve({ ok: false, skipped: 'foreground' });
    }
    const notifId = id || (sessionId ? `agy-done-${sessionId.slice(0, 8)}` : 'agy-general');
    const url = sessionId
      ? `http://127.0.0.1:${WEB_PORT}/?session=${encodeURIComponent(sessionId)}`
      : `http://127.0.0.1:${WEB_PORT}/`;
    const actionCmd = fs.existsSync(OPEN_URL_BIN)
      ? `${OPEN_URL_BIN} "${url}"`
      : `termux-open-url "${url}"`;
    const cliArgs = [
      '-i', notifId,
      '-t', String(title || 'Antigravity'),
      '-c', String(content || '任务状态更新'),
      '--group', 'agy-tasks',
      '--priority', priority,
      '--action', actionCmd,
    ];
    if (notifyConfig.sound) cliArgs.push('--sound');
    if (notifyConfig.vibrate) cliArgs.push('--vibrate', '120,80,120');

    execFile(TERMUX_NOTIFY_BIN, cliArgs, { timeout: 6000 }, (err) => {
      if (err) {
        log('发送 Android 通知失败:', err.message);
        return resolve({ ok: false, error: err.message });
      }
      if (sessionId) activeNotifIds.set(sessionId, notifId);
      resolve({ ok: true, id: notifId });
    });
  });
}

function dismissAndroidNotification(sessionId) {
  if (!sessionId || !activeNotifIds.has(sessionId)) return;
  const notifId = activeNotifIds.get(sessionId);
  activeNotifIds.delete(sessionId);
  if (!termuxNotifyAvailable) return;
  execFile(TERMUX_NOTIFY_RM_BIN, [notifId], { timeout: 4000 }, () => {});
}

// 会话级断线续传状态缓存：即便 Chrome 切后台断开 WS，agy acp 仍在运行并缓存本轮输出
const MAX_TURN_UPDATES = 20000;
const pendingPrompts = new Map(); // rpcId -> sessionId
const sessionTurns = new Map();   // sessionId -> { turnId, busy, startedAt, completedAt, lastReactiveAt, error, seq, minSeq, updates: [], lastReplyPreview, lastStreamedTail }
const pendingPermTimers = new Map(); // rpcId -> Timeout
const pendingPermissionMeta = new Map(); // rpcId -> { sessionId, tool, reason, rule, target, options }
let turnSeqCounter = 0;

function getOrCreateTurn(sessionId) {
  let t = sessionTurns.get(sessionId);
  if (!t) {
    t = {
      turnId: '',
      busy: false,
      startedAt: 0,
      completedAt: 0,
      lastReactiveAt: 0,
      error: null,
      seq: 0,
      minSeq: 1,
      updates: [],
      lastReplyPreview: '',
      lastStreamedTail: '',
      liveThinkBuf: '',
    };
    sessionTurns.set(sessionId, t);
  }
  return t;
}

function flushTurnThinkTranslation(sid, turn) {
  if (!turn || !turn.liveThinkBuf) return;
  turn.liveThinkBuf = '';
  // 思考橱窗严格遵循「仅前台观看时翻译，切后台停止」，不在后台预翻译
}

function appendTurnUpdate(sid, update, { broadcast = false } = {}) {
  const t = getOrCreateTurn(sid);
  if (!t.turnId) t.turnId = `${Date.now()}-${++turnSeqCounter}`;
  const seq = ++t.seq;
  t.updates.push({ seq, update });
  if (t.updates.length > MAX_TURN_UPDATES) {
    t.updates.splice(0, t.updates.length - MAX_TURN_UPDATES);
    t.minSeq = t.updates[0]?.seq || 1;
  }
  if (update?.sessionUpdate === 'agent_thought_chunk' && update.content?.text) {
    t.liveThinkBuf = (t.liveThinkBuf || '') + update.content.text;
  } else if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.text) {
    flushTurnThinkTranslation(sid, t);
    t.lastStreamedTail = (t.lastStreamedTail + update.content.text).slice(-600);
    t.lastReplyPreview = cleanPreview(t.lastStreamedTail, 140);
  } else if (update?.sessionUpdate === 'tool_call') {
    flushTurnThinkTranslation(sid, t);
    const tSum = update.rawInput?.toolSummary || update.args?.toolSummary || update.rawInput?.Description || update.args?.Description || update.title || '';
    if (tSum && isSessionVisibleInForeground(sid)) translator.pretranslateToolSummary({ text: tSum, sessionId: sid, priority: 10 });
  }
  if (broadcast) {
    sendToClients({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update,
        _seq: seq,
        _turnId: t.turnId,
        _fromTranscript: true,
      },
    });
  }
  return { seq, turnId: t.turnId };
}

// ---- 后台异步任务与 Transcript 增量监听（补齐 agy acp 在 session/prompt 返回后停发 session/update 的盲区） ----
const transcriptWatchers = new Map(); // sid -> watcher state
const sessionTitleCache = new Map();  // sid -> { title, ts }
let dbRunningCache = { ts: 0, sig: '', set: new Set(), titles: new Map() };
let lastIdlePollAt = 0;

function getDbFileSig(dbPath) {
  try {
    const st = fs.statSync(dbPath);
    let walSig = '0:0';
    try {
      const wst = fs.statSync(dbPath + '-wal');
      walSig = `${wst.mtimeMs}:${wst.size}`;
    } catch {}
    return `${st.mtimeMs}:${st.size}|${walSig}`;
  } catch {
    return '';
  }
}

function refreshDbRunningSnapshot(force = false) {
  const now = Date.now();
  if (!force && now - dbRunningCache.ts < 1400) return dbRunningCache;
  const dbPath = path.join(AGY_DATA_DIR, 'conversation_summaries.db');
  const sig = getDbFileSig(dbPath);
  if (sig && sig === dbRunningCache.sig && now - dbRunningCache.ts < 30000) {
    dbRunningCache.ts = now;
    return dbRunningCache;
  }
  const nextSet = new Set();
  const nextTitles = new Map(dbRunningCache.titles);
  if (fs.existsSync(dbPath)) {
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const rows = db.prepare(
        `SELECT conversation_id, title, preview, status
         FROM conversation_summaries
         WHERE status = 'CASCADE_RUN_STATUS_RUNNING'
         ORDER BY last_modified_time DESC
         LIMIT 30`
      ).all();
      for (const r of rows) {
        if (r.conversation_id) {
          nextSet.add(r.conversation_id);
          if (r.title || r.preview) nextTitles.set(r.conversation_id, r.title || r.preview);
        }
      }
    } catch {}
    finally {
      if (db) { try { db.close(); } catch {} }
    }
  }
  dbRunningCache = { ts: now, sig, set: nextSet, titles: nextTitles };
  return dbRunningCache;
}

function getSessionTitleQuick(sid) {
  if (!sid) return 'Antigravity 会话';
  const cached = sessionTitleCache.get(sid);
  if (cached && Date.now() - cached.ts < 30000) return cached.title;
  if (dbRunningCache.titles.has(sid)) {
    const title = dbRunningCache.titles.get(sid);
    sessionTitleCache.set(sid, { title, ts: Date.now() });
    return title;
  }
  const dbPath = path.join(AGY_DATA_DIR, 'conversation_summaries.db');
  if (fs.existsSync(dbPath)) {
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const row = db.prepare('SELECT title, preview FROM conversation_summaries WHERE conversation_id = ?').get(sid);
      const title = row?.title || row?.preview || `会话 ${sid.slice(0, 8)}`;
      sessionTitleCache.set(sid, { title, ts: Date.now() });
      return title;
    } catch {}
    finally {
      if (db) { try { db.close(); } catch {} }
    }
  }
  return `会话 ${sid.slice(0, 8)}`;
}

function getTranscriptPath(sid) {
  if (!sid || !/^[a-zA-Z0-9_-]+$/.test(sid)) return '';
  return path.join(AGY_DATA_DIR, 'brain', sid, '.system_generated/logs/transcript.jsonl');
}

function decodeVarint(buf, pos) {
  let val = 0n;
  let shift = 0n;
  let i = pos;
  while (i < buf.length) {
    const b = buf[i++];
    val |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [Number(val), i];
    shift += 7n;
    if (shift > 63n) break;
  }
  return [Number(val), i];
}

function parsePbFields(buf) {
  const out = [];
  let i = 0;
  while (i < buf.length) {
    const [tag, nextI] = decodeVarint(buf, i);
    i = nextI;
    if (!tag) break;
    const fn = tag >>> 3;
    const wt = tag & 7;
    if (wt === 0) {
      const [v, ni] = decodeVarint(buf, i);
      i = ni;
      out.push([fn, 0, v]);
    } else if (wt === 1) {
      out.push([fn, 1, buf.subarray(i, i + 8)]);
      i += 8;
    } else if (wt === 2) {
      const [ln, ni] = decodeVarint(buf, i);
      i = ni;
      if (ln < 0 || i + ln > buf.length) break;
      out.push([fn, 2, buf.subarray(i, i + ln)]);
      i += ln;
    } else if (wt === 5) {
      out.push([fn, 5, buf.subarray(i, i + 4)]);
      i += 4;
    } else {
      break;
    }
  }
  return out;
}

// steps.metadata 中的时间戳子消息：字段 1 = 秒，字段 2 = 纳秒
function parsePbTimestamp(buf) {
  if (!buf || !buf.length) return null;
  let seconds = 0;
  let nanos = 0;
  for (const [fn, wt, val] of parsePbFields(buf)) {
    if (wt !== 0) continue;
    if (fn === 1) seconds = val;
    else if (fn === 2) nanos = val;
  }
  if (!seconds && !nanos) return null;
  return seconds * 1000 + nanos / 1e6;
}

function emptyTelemetry() {
  return {
    turns: 0,
    plannerSteps: 0,
    toolSteps: 0,
    llmMs: 0,
    toolMs: 0,
    ttftAvgMs: null,
    decodeMs: 0,
    decodeTokens: 0,
    tps: null,
  };
}

function readSessionUsage(sid) {
  if (!sid || !/^[a-zA-Z0-9_-]+$/.test(sid)) {
    return { ok: false, error: '非法 sessionId' };
  }
  const dbPath = path.join(AGY_DATA_DIR, 'conversations', `${sid}.db`);
  if (!fs.existsSync(dbPath)) {
    return {
      ok: true,
      sessionId: sid,
      steps: 0,
      contextLength: 0,
      promptLength: 0,
      last: null,
      totals: {
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        responseTokens: 0,
        hitRate: null,
        zeroCacheAlerts: 0,
        zeroCacheWastedTokens: 0,
      },
      telemetry: emptyTelemetry(),
    };
  }
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gen_metadata'").get();
    if (!hasTable) {
      return { ok: true, sessionId: sid, steps: 0, contextLength: 0, promptLength: 0, last: null, totals: null, telemetry: emptyTelemetry() };
    }
    const rows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC').all();
    // 预读 steps 中的压缩点（step_type=23）与规划步时间戳（step_type=15），用于排除正常重建缓存的误报
    let cpIdxs = [];
    let plannerSteps = [];
    try {
      const hasStepsPre = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='steps'").get();
      if (hasStepsPre) {
        cpIdxs = db
          .prepare('SELECT idx FROM steps WHERE step_type = 23 AND status = 3 ORDER BY idx ASC')
          .all()
          .map((r) => Number(r.idx));
        plannerSteps = db
          .prepare('SELECT idx, metadata FROM steps WHERE step_type = 15 ORDER BY idx ASC')
          .all()
          .map((s) => {
            const mb = Buffer.isBuffer(s.metadata) ? s.metadata : Buffer.from(s.metadata || '');
            const mf = parsePbFields(mb);
            const tsAt = (fn) => {
              const entry = mf.find(([n, w]) => n === fn && w === 2);
              return entry ? parsePbTimestamp(entry[2]) : null;
            };
            const su = {};
            const f9 = mf.find(([n, w]) => n === 9 && w === 2);
            if (f9) {
              for (const [n, w, v] of parsePbFields(f9[2])) {
                if (w === 0) su[n] = v;
              }
            }
            return {
              idx: Number(s.idx),
              t1: tsAt(1),
              t7: tsAt(7),
              inTok: su[2] || 0,
              outTok: su[3] || 0,
              crTok: su[5] || 0,
            };
          });
      }
    } catch {}

    let totalIn = 0;
    let totalCacheRead = 0;
    let totalCacheWrite = 0;
    let totalOut = 0;
    let totalThink = 0;
    let totalResp = 0;
    let zeroCacheAlerts = 0;
    let zeroCacheWastedTokens = 0;
    let firstPromptTokens = 0;
    let last = null;
    let prevGen = null;
    let plannerCursor = 0;

    for (const row of rows) {
      const idx = Number(row.idx || 0);
      const buf = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data || '');
      const top = parsePbFields(buf);
      const f1Entry = top.find(([fn, wt]) => fn === 1 && wt === 2);
      if (!f1Entry) continue;
      const f1 = parsePbFields(f1Entry[2]);
      const modelEntry = f1.find(([fn, wt]) => fn === 19 && wt === 2);
      const model = modelEntry ? modelEntry[2].toString('utf8') : '';
      const f4Entry = f1.find(([fn, wt]) => fn === 4 && wt === 2);
      const u = {};
      if (f4Entry) {
        for (const [fn, wt, val] of parsePbFields(f4Entry[2])) {
          if (wt === 0) u[fn] = val;
        }
      }
      const enumId = u[1] || 0;
      const inputTokens = u[2] || 0;
      const outputTokens = u[3] || 0;
      const cacheWriteTokens = u[4] || 0;
      const cacheReadTokens = u[5] || 0;
      const thinkingTokens = u[9] || 0;
      const responseTokens = u[10] || 0;
      if (inputTokens + cacheReadTokens + outputTokens === 0) continue;

      let matchedStep = null;
      for (let k = plannerCursor; k < plannerSteps.length; k++) {
        const ps = plannerSteps[k];
        if (ps.inTok === inputTokens && ps.outTok === outputTokens && ps.crTok === cacheReadTokens) {
          matchedStep = ps;
          plannerCursor = k + 1;
          break;
        }
      }

      if (firstPromptTokens === 0 && inputTokens + cacheReadTokens > 0) {
        firstPromptTokens = inputTokens + cacheReadTokens;
      }

      totalIn += inputTokens;
      totalCacheRead += cacheReadTokens;
      totalCacheWrite += cacheWriteTokens;
      totalOut += outputTokens;
      totalThink += thinkingTokens;
      totalResp += responseTokens;

      // 仅在热态异常掉缓存时告警：排除首步、/compact 压缩后首步、切换模型/思考档位、以及闲置超过 5 分钟的自然冷缓存过期
      let zeroCacheAlert = false;
      if (prevGen !== null && cacheReadTokens === 0 && inputTokens > 15000) {
        const curStepIdx = matchedStep ? matchedStep.idx : null;
        const modelChanged = prevGen.model !== model || (prevGen.enumId > 0 && enumId > 0 && prevGen.enumId !== enumId);
        const compactedBetween =
          (prevGen.stepIdx != null && curStepIdx != null && cpIdxs.some((c) => c > prevGen.stepIdx && c < curStepIdx)) ||
          (prevGen.totalIn > 30000 && inputTokens < prevGen.totalIn * 0.55);
        const prevEndMs = prevGen.t7 ?? prevGen.t1;
        const curStartMs = matchedStep?.t1 ?? null;
        const idleExpired = prevEndMs != null && curStartMs != null && curStartMs - prevEndMs > 300000;
        zeroCacheAlert = !modelChanged && !compactedBetween && !idleExpired;
      }
      if (zeroCacheAlert) {
        zeroCacheAlerts += 1;
        zeroCacheWastedTokens += inputTokens;
      }
      prevGen = {
        model,
        enumId,
        totalIn: inputTokens + cacheReadTokens,
        stepIdx: matchedStep ? matchedStep.idx : null,
        t1: matchedStep?.t1 ?? null,
        t7: matchedStep?.t7 ?? null,
      };
      const denom = inputTokens + cacheReadTokens;
      last = {
        idx,
        model,
        inputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        outputTokens,
        thinkingTokens,
        responseTokens,
        hitRate: denom > 0 ? cacheReadTokens / denom : null,
        zeroCacheAlert,
      };
    }

    const totalDenom = totalIn + totalCacheRead;
    let promptLength = last ? last.inputTokens + last.cacheReadTokens : 0;
    let contextLength = last ? promptLength + last.outputTokens : 0;
    let compacted = false;
    let checkpointIdx = -1;
    let compactedFrom = 0;

    // /compact 会写入 steps(step_type=23, status=3) 的 CHECKPOINT，而不会立刻新增 gen_metadata 行；
    // 若最新已完成 CHECKPOINT 晚于最新已完成 PLANNER_RESPONSE(step_type=15)，立即以「基线提示词 + 摘要 token」估算压缩后上下文。
    try {
      const hasSteps = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='steps'").get();
      if (hasSteps) {
        const cpRow = db.prepare('SELECT idx, metadata, length(step_payload) AS plen FROM steps WHERE step_type = 23 AND status = 3 ORDER BY idx DESC LIMIT 1').get();
        if (cpRow) {
          checkpointIdx = Number(cpRow.idx ?? -1);
          const lastPlanner = db.prepare('SELECT idx FROM steps WHERE step_type = 15 AND status = 3 ORDER BY idx DESC LIMIT 1').get();
          const lastPlannerIdx = lastPlanner ? Number(lastPlanner.idx ?? -1) : -1;
          if (checkpointIdx > lastPlannerIdx) {
            let summaryTokens = 0;
            if (cpRow.metadata) {
              const mBuf = Buffer.isBuffer(cpRow.metadata) ? cpRow.metadata : Buffer.from(cpRow.metadata);
              const f9 = parsePbFields(mBuf).find(([fn, wt]) => fn === 9 && wt === 2);
              if (f9) {
                const cu = {};
                for (const [fn, wt, val] of parsePbFields(f9[2])) {
                  if (wt === 0) cu[fn] = val;
                }
                summaryTokens = cu[10] || cu[3] || 0;
              }
            }
            if (!summaryTokens && cpRow.plen > 0) {
              summaryTokens = Math.round(Number(cpRow.plen) / 3);
            }
            const basePromptTokens = firstPromptTokens > 0 ? Math.min(firstPromptTokens, 24000) : 15000;
            const estCompacted = basePromptTokens + summaryTokens;
            compacted = true;
            compactedFrom = contextLength;
            promptLength = estCompacted;
            contextLength = estCompacted;
          }
        }
      }
    } catch {}

    // 从 steps 的 metadata 提取延迟/吞吐遥测：t1=开始，t6=首 token，t7=结束
    const telemetry = emptyTelemetry();
    try {
      const hasStepsTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='steps'").get();
      if (hasStepsTable) {
        const stepRows = db
          .prepare('SELECT idx, step_type, status, metadata FROM steps WHERE step_type IN (14, 15, 132) ORDER BY idx ASC')
          .all();
        if (stepRows.length > 0) {
          const turnCount = stepRows.filter((s) => Number(s.step_type) === 14).length;
          telemetry.turns = turnCount > 0 ? turnCount : 1;
          const parsed = stepRows.map((s) => {
            const buf = Buffer.isBuffer(s.metadata) ? s.metadata : Buffer.from(s.metadata || '');
            const fields = parsePbFields(buf);
            const tsAt = (fn) => {
              const entry = fields.find(([n, w]) => n === fn && w === 2);
              return entry ? parsePbTimestamp(entry[2]) : null;
            };
            let outputTokens = 0;
            const f9 = fields.find(([n, w]) => n === 9 && w === 2);
            if (f9) {
              for (const [n, w, v] of parsePbFields(f9[2])) {
                if (w === 0 && n === 3) outputTokens = v;
              }
            }
            return {
              type: Number(s.step_type),
              done: Number(s.status) === 3,
              t1: tsAt(1),
              t6: tsAt(6),
              t7: tsAt(7),
              outputTokens,
            };
          });
          let ttftSum = 0;
          let ttftCount = 0;
          for (let i = 0; i < parsed.length; i++) {
            const s = parsed[i];
            if (!s.done) continue;
            if (s.type === 15) {
              telemetry.plannerSteps++;
              if (s.t1 != null && s.t7 != null && s.t7 > s.t1) {
                telemetry.llmMs += (s.t7 - s.t1);
              }
              if (s.t6 != null && s.t7 != null && s.t7 > s.t6) {
                telemetry.decodeMs += (s.t7 - s.t6);
                telemetry.decodeTokens += s.outputTokens;
              }
              if (s.t1 != null && s.t6 != null && s.t6 > s.t1) {
                ttftSum += (s.t6 - s.t1);
                ttftCount++;
              }
            } else if (s.type === 132) {
              telemetry.toolSteps++;
              let deltaMs = null;
              if (s.t1 != null) {
                for (let j = i + 1; j < parsed.length; j++) {
                  if (parsed[j].type === 14 || parsed[j].t1 == null) continue;
                  deltaMs = parsed[j].t1 - s.t1;
                  break;
                }
              }
              if (deltaMs == null && s.t1 != null && s.t6 != null) deltaMs = s.t6 - s.t1;
              if (deltaMs != null) {
                telemetry.toolMs += Math.min(300000, Math.max(0, deltaMs));
              }
            }
          }
          if (ttftCount > 0) telemetry.ttftAvgMs = Number((ttftSum / ttftCount).toFixed(1));
          if (telemetry.decodeMs > 200) {
            telemetry.tps = Number((telemetry.decodeTokens / (telemetry.decodeMs / 1000)).toFixed(1));
          }
        }
      }
    } catch {}

    return {
      ok: true,
      sessionId: sid,
      steps: rows.length,
      contextLength,
      promptLength,
      compacted,
      checkpointIdx,
      compactedFrom,
      last,
      totals: {
        inputTokens: totalIn,
        cacheReadTokens: totalCacheRead,
        cacheWriteTokens: totalCacheWrite,
        outputTokens: totalOut,
        thinkingTokens: totalThink,
        responseTokens: totalResp,
        hitRate: totalDenom > 0 ? totalCacheRead / totalDenom : null,
        zeroCacheAlerts,
        zeroCacheWastedTokens,
      },
      telemetry,
    };
  } catch (e) {
    return { ok: false, sessionId: sid, error: e.message };
  } finally {
    if (db) { try { db.close(); } catch {} }
  }
}

const lastUsagePushSig = new Map(); // sid -> sig

function maybeBroadcastSessionUsage(sid, force = false) {
  if (!sid) return null;
  const u = readSessionUsage(sid);
  if (!u || !u.ok) return u;
  const sig = `${u.steps}|${u.last?.idx ?? -1}|${u.contextLength ?? 0}|${u.checkpointIdx ?? -1}|${u.compacted ? 1 : 0}|${u.last?.inputTokens ?? 0}|${u.last?.cacheReadTokens ?? 0}|${u.last?.outputTokens ?? 0}`;
  if (!force && lastUsagePushSig.get(sid) === sig) return u;
  lastUsagePushSig.set(sid, sig);
  if (u.steps > 0 || u.compacted) {
    sendToClients({
      jsonrpc: '2.0',
      method: 'agy/usage_update',
      params: u,
    });
  }
  return u;
}

function getOrCreateWatcher(sid) {
  let w = transcriptWatchers.get(sid);
  if (!w) {
    w = {
      sid,
      initialized: false,
      byteOffset: 0,
      remainder: '',
      lastStepIndex: -1,
      openTasks: new Map(), // taskId -> { taskId, desc, startedAt }
      lastToolIds: [],
      sawWakeupMsg: false,
      reactiveActive: false,
      emittedAnyReactive: false,
      emittedReactiveCount: 0,
      reactiveQuietSince: 0,
      watchUntil: Date.now() + 15 * 60 * 1000,
      lastBroadcastSig: '',
    };
    transcriptWatchers.set(sid, w);
  }
  return w;
}

function parseBgTaskFromEntry(entry) {
  const content = String(entry?.content || '');
  const m = /Tool is running as a background task with task id:\s*([^\s\n]+)/.exec(content);
  if (!m) return null;
  const taskId = m[1].trim();
  const descM = /Task Description:\s*([^\n]+)/.exec(content);
  const desc = descM ? descM[1].trim().slice(0, 90) : taskId;
  return { taskId, desc, startedAt: Date.parse(entry.created_at) || Date.now() };
}

function parseCompletedTaskIdsFromSystem(content) {
  const ids = [];
  const text = String(content || '');
  const m1 = /sender=([^\s\n]+)/.exec(text);
  if (m1 && m1[1].includes('/task-')) ids.push(m1[1].trim());
  const m2 = /Task id "([^"]+)" finished/.exec(text);
  if (m2) ids.push(m2[1].trim());
  return [...new Set(ids)];
}

function broadcastBgStatus(sid, w, dbRunning) {
  const tasks = Array.from(w.openTasks.values()).map((tk) => ({
    taskId: tk.taskId,
    desc: tk.desc,
    startedAt: tk.startedAt,
  }));
  const bgWaiting = tasks.length > 0;
  const bgRunning = Boolean(dbRunning || w.reactiveActive);
  const sig = `${bgWaiting}|${bgRunning}|${tasks.map((x) => x.taskId).join(',')}`;
  if (sig === w.lastBroadcastSig) return;
  w.lastBroadcastSig = sig;
  sendToClients({
    jsonrpc: '2.0',
    method: 'agy/bg_status',
    params: {
      sessionId: sid,
      bgWaiting,
      bgRunning,
      bgTaskCount: tasks.length,
      tasks,
    },
  });
}

function syncTranscriptForSession(sid, { emitNew = false, extendWatchMs = 0 } = {}) {
  const tp = getTranscriptPath(sid);
  if (!tp) return null;
  const w = getOrCreateWatcher(sid);
  if (extendWatchMs > 0) w.watchUntil = Math.max(w.watchUntil, Date.now() + extendWatchMs);
  if (!fs.existsSync(tp)) return w;

  let st;
  try { st = fs.statSync(tp); } catch { return w; }
  if (st.size < w.byteOffset) {
    // 文件被重建或截断，重置游标
    w.byteOffset = 0;
    w.remainder = '';
    w.initialized = false;
  }
  if (st.size === w.byteOffset && w.initialized) return w;

  let chunkText = '';
  try {
    const readLen = st.size - w.byteOffset;
    if (readLen > 0) {
      const fd = fs.openSync(tp, 'r');
      try {
        const buf = Buffer.allocUnsafe(readLen);
        const bytesRead = fs.readSync(fd, buf, 0, readLen, w.byteOffset);
        w.byteOffset += bytesRead;
        chunkText = buf.subarray(0, bytesRead).toString('utf8');
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch {
    return w;
  }

  const combined = w.remainder + chunkText;
  const lines = combined.split('\n');
  w.remainder = lines.pop() || '';

  const isFirstScan = !w.initialized;
  w.initialized = true;
  const t = getOrCreateTurn(sid);
  const now = Date.now();

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const stepIdx = Number(entry.step_index ?? -1);
    if (stepIdx >= 0 && stepIdx <= w.lastStepIndex) continue;
    if (stepIdx >= 0) w.lastStepIndex = stepIdx;
    const entryTs = Date.parse(entry.created_at);
    if (entryTs > 0) w.lastEntryAt = Math.max(w.lastEntryAt || 0, entryTs);

    const src = entry.source || '';
    const typ = entry.type || '';
    const status = entry.status || '';
    const content = String(entry.content || '');

    // 更新未完成的后台任务表（首扫与增量扫描都需要）
    if (src === 'MODEL' && typ === 'GENERIC' && status === 'RUNNING') {
      const bgTask = parseBgTaskFromEntry(entry);
      if (bgTask) {
        w.openTasks.set(bgTask.taskId, bgTask);
        w.watchUntil = Math.max(w.watchUntil, now + 2 * 3600 * 1000);
      }
    } else if (src === 'SYSTEM' && typ === 'SYSTEM_MESSAGE') {
      const doneIds = parseCompletedTaskIdsFromSystem(content);
      for (const did of doneIds) {
        w.openTasks.delete(did);
        if (!isFirstScan) w.sawWakeupMsg = true;
      }
    }

    // 首扫只同步游标与未完后台任务，不向前端重发历史
    if (isFirstScan || !emitNew) continue;

    // 只在 session/prompt 已经结束（t.busy === false）时把 transcript 新步骤补推到前端
    if (src === 'USER_EXPLICIT') continue;
    if (src === 'SYSTEM' && typ === 'SYSTEM_MESSAGE') {
      if (content.includes('Reminder: work efficiently')) continue;
      if (parseCompletedTaskIdsFromSystem(content).length > 0) {
        w.reactiveActive = true;
        w.reactiveQuietSince = 0;
        t.lastReactiveAt = now;
        lastActivityAt = now;
      }
      continue;
    }

    if (src === 'MODEL' && typ === 'PLANNER_RESPONSE') {
      const trimmed = content.trim();
      const tailTrim = (t.lastStreamedTail || '').trim();
      // 防止刚结束 prompt 瞬间把同一段话再推一遍
      if (!w.sawWakeupMsg && trimmed && tailTrim && tailTrim.endsWith(trimmed.slice(-Math.min(120, trimmed.length)))) {
        continue;
      }
      w.reactiveActive = true;
      w.emittedAnyReactive = true;
      w.reactiveQuietSince = 0;
      t.lastReactiveAt = now;
      lastActivityAt = now;

      if (entry.thinking) {
        appendTurnUpdate(sid, {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: String(entry.thinking) },
        }, { broadcast: true });
      }
      if (trimmed) {
        const prefix = w.emittedReactiveCount > 0 ? '\n\n' : '';
        w.emittedReactiveCount += 1;
        appendTurnUpdate(sid, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: prefix + content },
        }, { broadcast: true });
      }
      if (Array.isArray(entry.tool_calls) && entry.tool_calls.length > 0) {
        w.lastToolIds = [];
        entry.tool_calls.forEach((tc, idx) => {
          const tid = `tr-${stepIdx >= 0 ? stepIdx : now}-${idx}`;
          w.lastToolIds.push(tid);
          appendTurnUpdate(sid, {
            sessionUpdate: 'tool_call',
            toolCallId: tid,
            name: tc.name || 'tool',
            kind: tc.name || '',
            status: 'running',
            rawInput: tc.args || {},
          }, { broadcast: true });
        });
      }
      flushTurnThinkTranslation(sid, t);
      continue;
    }

    if (src === 'MODEL' && typ === 'GENERIC') {
      w.reactiveActive = true;
      w.reactiveQuietSince = 0;
      t.lastReactiveAt = now;
      lastActivityAt = now;
      const tid = w.lastToolIds.shift() || `tr-res-${stepIdx >= 0 ? stepIdx : now}`;
      const isErr = status === 'ERROR' || /Command exited with code [1-9]/.test(content);
      const isBg = status === 'RUNNING' && content.includes('Tool is running as a background task');
      appendTurnUpdate(sid, {
        sessionUpdate: 'tool_call_update',
        toolCallId: tid,
        status: isBg ? 'running' : (isErr ? 'failed' : 'completed'),
        rawOutput: { output: content.slice(0, 6000) },
      }, { broadcast: true });
    }
  }

  // 清理超过 2 小时且数据库已不在运行的僵尸任务标记
  if (w.openTasks.size > 0) {
    const dbSnap = refreshDbRunningSnapshot(false);
    for (const [tid, tk] of w.openTasks.entries()) {
      if (!dbSnap.set.has(sid) && now - (tk.startedAt || 0) > 2 * 3600 * 1000) {
        w.openTasks.delete(tid);
      }
    }
  }

  return w;
}

function getSessionBgState(sid, forceDb = false) {
  const dbSnap = refreshDbRunningSnapshot(forceDb);
  const w = syncTranscriptForSession(sid, { emitNew: false });
  const tasks = w ? Array.from(w.openTasks.values()) : [];
  const dbRunning = dbSnap.set.has(sid);
  const bgWaiting = tasks.length > 0;
  const reactiveActive = Boolean(w?.reactiveActive);
  const bgRunning = Boolean(dbRunning || reactiveActive);
  return { bgWaiting, bgRunning, reactiveActive, bgTaskCount: tasks.length, tasks, dbRunning };
}

function pollWatchedTranscripts() {
  const now = Date.now();
  let anyTurnBusy = false;
  for (const t of sessionTurns.values()) {
    if (t?.busy) { anyTurnBusy = true; break; }
  }
  // 完全闲置（无前端连接、无观察中的会话、无运行中回合）时退避到 15s 轮询，减少空转唤醒
  if (clients.size === 0 && transcriptWatchers.size === 0 && !anyTurnBusy) {
    if (now - lastIdlePollAt < 15000) return;
    lastIdlePollAt = now;
  }
  const dbSnap = refreshDbRunningSnapshot(true);

  // 把数据库里显示正在运行的会话也纳入监听，确保重启桥或冷接入也能保护和补推
  for (const runningSid of dbSnap.set) {
    const w = getOrCreateWatcher(runningSid);
    w.watchUntil = Math.max(w.watchUntil, now + 30 * 60 * 1000);
  }

  for (const [sid, w] of transcriptWatchers.entries()) {
    const t = sessionTurns.get(sid);
    const promptBusy = Boolean(t?.busy);
    const dbRunning = dbSnap.set.has(sid);

    syncTranscriptForSession(sid, { emitNew: !promptBusy });

    const bgWaiting = w.openTasks.size > 0;
    const isActive = promptBusy || bgWaiting || dbRunning || w.reactiveActive;
    if (isActive) {
      lastActivityAt = now;
      w.watchUntil = Math.max(w.watchUntil, now + 15 * 60 * 1000);
    }

    broadcastBgStatus(sid, w, dbRunning);

    // 兜底：普通回合收尾时 emittedAnyReactive 已归零，若 reactiveActive 仍为 true（例如收尾瞬间
    // DB/后台任务状态抖动过），原逻辑永远不会再进入下方分支，UI 会一直显示「运行中」。
    // 此时既无后台任务也无 DB 运行标记，直接静默清掉残留标记。
    if (!promptBusy && w.reactiveActive && !w.emittedAnyReactive && !bgWaiting && !dbRunning) {
      w.reactiveActive = false;
      w.reactiveQuietSince = 0;
      broadcastBgStatus(sid, w, false);
    }

    // 后台任务唤醒后的续跑已彻底安静且完成 → 发送 turn_done + Android 通知
    if (!promptBusy && w.emittedAnyReactive && !bgWaiting && !dbRunning) {
      if (!w.reactiveQuietSince) {
        w.reactiveQuietSince = now;
      } else if (now - w.reactiveQuietSince >= 2500) {
        w.reactiveActive = false;
        w.emittedAnyReactive = false;
        w.emittedReactiveCount = 0;
        w.sawWakeupMsg = false;
        w.reactiveQuietSince = 0;
        const turn = getOrCreateTurn(sid);
        turn.completedAt = now;
        turn.lastReactiveAt = now;
        broadcastBgStatus(sid, w, false);
        const usageStats = maybeBroadcastSessionUsage(sid, true);
    // 防止 agy acp 返回瞬间 SQLite WAL 尚未完全提交 CHECKPOINT/gen_metadata，延迟补推一次
    setTimeout(() => { try { maybeBroadcastSessionUsage(sid, false); } catch {} }, 650);
        let queuedCompactStarted = false;
        let queuedCompactItem = null;
        if (queuedCompacts.has(sid)) {
          queuedCompactItem = queuedCompacts.get(sid) || {};
          queuedCompacts.delete(sid);
          queuedCompactStarted = Boolean(agy && agy.stdin?.writable && acpKnownSessions.has(sid) && !getAutoCompactState(sid).inFlight);
        }
        sendToClients({
          jsonrpc: '2.0',
          method: 'agy/turn_done',
          params: {
            sessionId: sid,
            turnId: turn.turnId || '',
            seq: turn.seq || 0,
            error: null,
            usage: null,
            usageStats: usageStats?.ok ? usageStats : null,
            reactive: true,
            queuedCompactStarted,
          },
        });
        const title = getSessionTitleQuick(sid);
        const preview = turn.lastReplyPreview || '后台任务已完成并输出了结果';
        sendAndroidNotification({
          id: `agy-done-${sid.slice(0, 8)}`,
          title: 'Antigravity · 后台任务完成',
          content: `[${title}] ${preview}`,
          sessionId: sid,
          priority: 'high',
        });
        if (queuedCompactItem) {
          triggerBridgeCompact(sid, { reason: 'queued', promptText: queuedCompactItem.promptText, usage: usageStats });
        } else {
          maybeTriggerAutoCompact(sid, usageStats);
        }
      }
    } else {
      w.reactiveQuietSince = 0;
    }

    // 超出观察窗口且完全空闲则清理 watcher 释放内存
    if (!isActive && now > w.watchUntil) {
      transcriptWatchers.delete(sid);
    }
  }

  // 实时检查正在活跃/被客户端查看的会话 gen_metadata，有新 step 立即推送 agy/usage_update
  const activeUsageSids = new Set(transcriptWatchers.keys());
  for (const c of clients) {
    if (c.readyState === 1 && c.activeSessionId) activeUsageSids.add(c.activeSessionId);
  }
  for (const sid of activeUsageSids) {
    const u = maybeBroadcastSessionUsage(sid, false);
    if (!u?.ok) continue;
    const hasPendingMarker = Boolean(readAutoCompactMarker(sid)?.pendingCompact);
    if (!hasPendingMarker) {
      if (!compactConfig.enabled) continue;
      const curTokens = Number(u.contextLength || u.promptLength || 0);
      if (curTokens < compactThresholdTokens(sid, u)) continue;
    }
    maybeTriggerAutoCompact(sid, u);
  }
}

setInterval(pollWatchedTranscripts, 1500);

function pickPermissionOption(msg, prefer) {
  const opts = msg.params?.options || [];
  if (!opts.length) return null;
  if (prefer === 'deny') {
    return opts.find((o) => o.kind === 'reject_always') ||
      opts.find((o) => o.kind === 'reject_once') ||
      opts.find((o) => String(o.kind || '').includes('reject')) ||
      null;
  }
  return opts.find((o) => o.kind === 'allow_once') ||
    opts.find((o) => o.kind === 'allow_always') ||
    opts.find((o) => String(o.kind || '').includes('allow')) ||
    opts[0];
}

function replyPermission(msg, prefer, meta = {}) {
  if (!agy || !agy.stdin.writable) return;
  const picked = pickPermissionOption(msg, prefer);
  const outcome = picked
    ? { outcome: 'selected', optionId: picked.optionId }
    : { outcome: 'cancelled' };
  try {
    agy.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { outcome },
    }) + '\n');
    const tc = msg.params?.toolCall || {};
    prefsStore.appendAudit({
      sessionId: msg.params?.sessionId || '',
      tool: tc.name || tc.toolName || tc.title || tc.kind || 'tool',
      kind: tc.kind || '',
      decision: prefer,
      reason: meta.reason || '',
      rule: meta.rule || '',
      target: meta.target || '',
    });
  } catch (e) {
    log('回复权限失败:', e.message);
  }
}

function recordOutgoingLine(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return true; }

  // 权限裁决：先按桌面端的 Deny > Ask > Allow 规则与预设判定；
  // 只有真正需要询问的请求才转给前端。无前端/不在前台时延时兜底放行。
  if (msg.id != null && msg.method === 'session/request_permission') {
    const sid = msg.params?.sessionId || '';
    const tc = msg.params?.toolCall || {};
    const verdict = prefsStore.evaluatePermission(tc);
    const meta = {
      reason: verdict.reason,
      rule: verdict.rule || '',
      target: verdict.tool?.target || '',
    };

    if (verdict.decision === 'deny') {
      replyPermission(msg, 'deny', meta);
      return false;
    }
    if (verdict.decision === 'allow') {
      replyPermission(msg, 'allow', meta);
      return false;
    }

    if (clients.size === 0) {
      replyPermission(msg, 'allow', { ...meta, reason: `${meta.reason};no-client-fallback` });
      return false;
    }
    pendingPermissionMeta.set(msg.id, {
      sessionId: sid,
      tool: tc.name || tc.toolName || tc.title || tc.kind || 'tool',
      reason: meta.reason,
      rule: meta.rule,
      target: meta.target,
      options: Array.isArray(msg.params?.options) ? msg.params.options : [],
    });
    if (!isSessionVisibleInForeground(sid)) {
      sendAndroidNotification({
        id: `agy-perm-${(sid || 'global').slice(0, 8)}`,
        title: 'Antigravity · 需要工具授权',
        content: `请求执行 ${tc.name || tc.toolName || tc.kind || '工具'}，点按返回确认`,
        sessionId: sid,
        priority: 'max',
      });
      const permId = msg.id;
      const timer = setTimeout(() => {
        pendingPermTimers.delete(permId);
        if (!isSessionVisibleInForeground(sid)) {
          replyPermission(msg, 'allow', { ...meta, reason: `${meta.reason};timeout-fallback` });
        }
        pendingPermissionMeta.delete(permId);
      }, PERM_FALLBACK_MS);
      pendingPermTimers.set(permId, timer);
    }
    return true;
  }

  // 记录新创建/加载会话 ID，纳入当前 agy acp 已知会话表
  if (msg.id != null && !msg.method) {
    if (pendingClientInitIds.has(msg.id)) {
      pendingClientInitIds.delete(msg.id);
      if (!msg.error) agyInitialized = true;
    }
    if (internalInitPending.has(msg.id)) {
      const initEntry = internalInitPending.get(msg.id);
      internalInitPending.delete(msg.id);
      if (initEntry?.timer) clearTimeout(initEntry.timer);
      if (msg.error) initEntry.reject(new Error(msg.error.message || 'initialize 失败'));
      else {
        agyInitialized = true;
        initEntry.resolve(msg.result || {});
      }
      return false;
    }
    if (internalLoadByRpcId.has(msg.id)) {
      const loadSid = internalLoadByRpcId.get(msg.id);
      internalLoadByRpcId.delete(msg.id);
      const loadEntry = internalLoadingSessions.get(loadSid);
      if (loadEntry) {
        internalLoadingSessions.delete(loadSid);
        if (loadEntry.timer) clearTimeout(loadEntry.timer);
        if (msg.error) {
          acpKnownSessions.delete(loadSid);
          loadEntry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          acpKnownSessions.add(loadSid);
          loadEntry.resolve(msg.result || {});
        }
      }
      return false;
    }
    if (pendingLoads.has(msg.id)) {
      const loadSid = pendingLoads.get(msg.id);
      pendingLoads.delete(msg.id);
      if (msg.error) acpKnownSessions.delete(loadSid);
      else acpKnownSessions.add(loadSid);
    }
    if (msg.result?.sessionId && !pendingPrompts.has(msg.id)) {
      acpKnownSessions.add(msg.result.sessionId);
    }
  }

  // 桥接层内部兜底 session/load 期间静默吞掉历史回放，防止前端重复堆叠旧消息
  if (msg.method === 'session/update' && msg.params?.sessionId && internalLoadingSessions.has(msg.params.sessionId)) {
    return false;
  }

  // 记录 session/update 增量，供断线重连后按 afterSeq 幂等补齐（仅记录正在进行的回合，不把静态历史回放写进内存）
  if (msg.method === 'session/update' && msg.params?.sessionId && msg.params?.update) {
    lastActivityAt = Date.now();
    const sid = msg.params.sessionId;
    const t = sessionTurns.get(sid);
    if (t && t.busy) {
      const { seq, turnId } = appendTurnUpdate(sid, msg.params.update, { broadcast: false });
      msg.params._seq = seq;
      msg.params._turnId = turnId;
      return JSON.stringify(msg);
    }
    return true;
  }

  // 记录 session/prompt 结束状态，并广播 turn_done 通知（供重连后的新 WS 收尾）
  if (msg.id != null && !msg.method && pendingPrompts.has(msg.id)) {
    const sid = pendingPrompts.get(msg.id);
    pendingPrompts.delete(msg.id);
    const isInternalCompact = String(msg.id).startsWith('bridge-compact-');
    const t = getOrCreateTurn(sid);
    if (t.activePromptIds) t.activePromptIds.delete(msg.id);
    const hasMoreActivePrompts = Boolean(t.activePromptIds && t.activePromptIds.size > 0);
    if (isInternalCompact) {
      const ac = getAutoCompactState(sid);
      ac.inFlight = false;
      ac.rpcId = '';
      clearAutoCompactMarker(sid);
    }
    if (hasMoreActivePrompts) {
      return true;
    }
    t.busy = false;
    t.completedAt = Date.now();
    t.error = msg.error ? (msg.error.message || JSON.stringify(msg.error)) : null;
    flushTurnThinkTranslation(sid, t);

    // 同步一次 transcript 游标并检查是否挂着未完后台任务
    const w = syncTranscriptForSession(sid, { emitNew: false, extendWatchMs: 15 * 60 * 1000 });
    const dbSnap = refreshDbRunningSnapshot(true);
    const bgWaiting = Boolean(w && w.openTasks.size > 0);
    const dbRunning = dbSnap.set.has(sid);
    if (w) {
      w.emittedAnyReactive = false;
      w.emittedReactiveCount = 0;
      w.sawWakeupMsg = false;
      w.reactiveQuietSince = 0;
      if (bgWaiting || dbRunning) {
        w.watchUntil = Math.max(w.watchUntil, Date.now() + 2 * 3600 * 1000);
        broadcastBgStatus(sid, w, dbRunning);
      } else {
        // 回合已彻底结束且无后台任务：同步清掉可能残留的 reactiveActive，
        // 避免前端轮询 /api/session/turn 时一直拿到 busy=true。
        w.reactiveActive = false;
        broadcastBgStatus(sid, w, false);
      }
    }

    const usageStats = maybeBroadcastSessionUsage(sid, true);
    // 防止 agy acp 返回瞬间 SQLite WAL 尚未完全提交 CHECKPOINT/gen_metadata，延迟补推一次
    setTimeout(() => { try { maybeBroadcastSessionUsage(sid, false); } catch {} }, 650);
    if (isInternalCompact) {
      sendToClients({
        jsonrpc: '2.0',
        method: 'agy/autocompact',
        params: {
          sessionId: sid,
          status: t.error ? 'error' : 'done',
          error: t.error,
          contextLength: usageStats?.promptLength || 0,
        },
      });
    }
    // 回合正常收尾后优先执行排队压缩（先发 turn_done，再触发排队压缩，避免被旧回合 turn_done 误标完成）
    let queuedCompactStarted = false;
    let queuedCompactItem = null;
    const idleAfterTurn = !t.error && !bgWaiting && !dbRunning;
    if (!isInternalCompact && idleAfterTurn && queuedCompacts.has(sid)) {
      queuedCompactItem = queuedCompacts.get(sid) || {};
      queuedCompacts.delete(sid);
      queuedCompactStarted = Boolean(agy && agy.stdin?.writable && acpKnownSessions.has(sid) && !getAutoCompactState(sid).inFlight);
    }
    sendToClients({
      jsonrpc: '2.0',
      method: 'agy/turn_done',
      params: {
        sessionId: sid,
        turnId: t.turnId || '',
        seq: t.seq || 0,
        error: t.error,
        usage: msg.result?.usage || null,
        usageStats: usageStats?.ok ? usageStats : null,
        bgWaiting,
        bgTaskCount: w ? w.openTasks.size : 0,
        autoCompact: isInternalCompact,
        queuedCompactStarted,
      },
    });
    if (isInternalCompact) {
      return false;
    }

    // 若挂着后台任务，先不发「任务完成」通知，等后台任务完成并续跑结案再发；出错或普通长回合则立即通知
    const durSec = t.startedAt ? Math.round((Date.now() - t.startedAt) / 1000) : 0;
    if (t.error) {
      const title = getSessionTitleQuick(sid);
      sendAndroidNotification({
        id: `agy-done-${sid.slice(0, 8)}`,
        title: 'Antigravity · 任务出错',
        content: `[${title}] ${cleanPreview(t.error, 120)}`,
        sessionId: sid,
        priority: 'high',
      });
    } else if (!bgWaiting && !dbRunning && durSec >= notifyConfig.minDurationSec) {
      const title = getSessionTitleQuick(sid);
      const preview = t.lastReplyPreview || `耗时 ${durSec} 秒，已完成回复`;
      sendAndroidNotification({
        id: `agy-done-${sid.slice(0, 8)}`,
        title: 'Antigravity · 回复完成',
        content: `[${title}] ${preview}`,
        sessionId: sid,
        priority: 'high',
      });
    }
    if (queuedCompactItem) {
      triggerBridgeCompact(sid, { reason: 'queued', promptText: queuedCompactItem.promptText, usage: usageStats });
    } else if (!t.error && !bgWaiting && !dbRunning) {
      maybeTriggerAutoCompact(sid, usageStats);
    }
  }
  return true;
}

function recordIncomingLine(line, ws) {
  let msg;
  try { msg = JSON.parse(line); } catch { return { forward: true }; }
  if (msg.method === 'agy/ping') {
    return { forward: false, pingId: msg.id ?? null };
  }
  if (msg.method === 'agy/client_state') {
    if (ws) {
      const prevSid = ws.activeSessionId;
      if (typeof msg.params?.visible === 'boolean') ws.clientVisible = msg.params.visible;
      if (typeof msg.params?.sessionId === 'string') ws.activeSessionId = msg.params.sessionId;
      if (ws.clientVisible && ws.activeSessionId) {
        dismissAndroidNotification(ws.activeSessionId);
      } else if (ws.clientVisible === false && ws.activeSessionId && !isSessionVisibleInForeground(ws.activeSessionId)) {
        translator.cancelQueued({ sessionId: ws.activeSessionId });
      }
      if (ws.activeSessionId && ws.activeSessionId !== prevSid) {
        maybeBroadcastSessionUsage(ws.activeSessionId, true);
      }
    }
    const stateSid = ws?.activeSessionId || msg.params?.sessionId;
    if (stateSid && typeof msg.params?.maxTokens === 'number' && msg.params.maxTokens > 1000) {
      sessionMaxTokens.set(stateSid, Math.round(msg.params.maxTokens));
      syncCtxLimitsFile();
    }
    return { forward: false, silent: true };
  }
  // 排队压缩：绝不转发给 agy acp，由桥接层在回合结束后自行执行
  if (msg.method === 'agy/queue_compact' || msg.method === 'agy/cancel_queued_compact') {
    const sid = String(msg.params?.sessionId || '').trim();
    if (sid && /^[a-zA-Z0-9_-]+$/.test(sid)) {
      if (msg.method === 'agy/queue_compact') {
        const promptText = String(msg.params?.promptText || '/compact').trim() || '/compact';
        const t = sessionTurns.get(sid);
        const w = transcriptWatchers.get(sid);
        const dbRunning = refreshDbRunningSnapshot(false).set.has(sid);
        const busy = Boolean(t?.busy) || Boolean(w?.reactiveActive) || dbRunning;
        const started = busy ? false : triggerBridgeCompact(sid, { reason: 'queued', promptText });
        if (!started) queuedCompacts.set(sid, { promptText, queuedAt: Date.now() });
      } else {
        queuedCompacts.delete(sid);
      }
    }
    return { forward: false, silent: true };
  }
  // 切换模型时同步会话窗口上限，供百分比阈值与钩子使用
  if (msg.method === 'session/set_config_option' && msg.params?.configId === 'model' && msg.params?.sessionId) {
    const sid = msg.params.sessionId;
    const value = String(msg.params.value || '');
    const models = quotaCache?.data?.models || [];
    const hit = models.find((m) => m && (m.internalModel === value || m.id === value));
    if (hit && Number(hit.maxTokens) > 1000) {
      sessionMaxTokens.set(sid, Number(hit.maxTokens));
      syncCtxLimitsFile();
    }
  }
  // 前端已响应权限弹窗，取消桥接层兜底定时器（若已超时自动放行则不再重复转发）
  if (msg.id != null && !msg.method && msg.result) {
    const pt = pendingPermTimers.get(msg.id);
    if (pt) {
      clearTimeout(pt);
      pendingPermTimers.delete(msg.id);
    }
    const pm = pendingPermissionMeta.get(msg.id);
    if (pm) {
      const outcome = msg.result?.outcome || {};
      const selected = (pm.options || []).find((o) => o && o.optionId === outcome.optionId);
      const kind = String(selected?.kind || outcome.outcome || '');
      const decision = outcome.outcome === 'selected' && !kind.includes('reject') ? 'allow' : 'deny';
      prefsStore.appendAudit({
        sessionId: pm.sessionId,
        tool: pm.tool,
        kind: '',
        decision,
        reason: 'frontend-decision',
        rule: pm.rule || '',
        target: pm.target || '',
      });
      pendingPermissionMeta.delete(msg.id);
    }
  }
  lastActivityAt = Date.now();
  if (msg.id != null && msg.method === 'initialize') {
    pendingClientInitIds.add(msg.id);
  }
  if (msg.method === 'session/load' && msg.params?.sessionId) {
    if (msg.id != null) pendingLoads.set(msg.id, msg.params.sessionId);
    acpKnownSessions.add(msg.params.sessionId);
  }
  if (msg.id != null && msg.method === 'session/prompt' && msg.params?.sessionId) {
    const sid = msg.params.sessionId;
    const prevTurn = sessionTurns.get(sid);
    const activePromptIds = prevTurn?.activePromptIds ? new Set(prevTurn.activePromptIds) : new Set();
    activePromptIds.add(msg.id);
    acpKnownSessions.add(sid);
    pendingPrompts.set(msg.id, sid);
    sessionTurns.set(sid, {
      turnId: `${Date.now()}-${++turnSeqCounter}`,
      busy: true,
      activePromptIds,
      startedAt: Date.now(),
      completedAt: 0,
      lastReactiveAt: 0,
      error: null,
      seq: 0,
      minSeq: 1,
      updates: [],
      lastReplyPreview: '',
      lastStreamedTail: '',
    });
    // 在新回合启动前先校准 transcript 游标，避免把旧步骤当增量
    syncTranscriptForSession(sid, { emitNew: false, extendWatchMs: 30 * 60 * 1000 });
    dismissAndroidNotification(sid);
  } else if (msg.method === 'session/cancel' && msg.params?.sessionId) {
    const sid = msg.params.sessionId;
    const t = sessionTurns.get(sid);
    if (t) t.cancelling = true;
    const w = transcriptWatchers.get(sid);
    if (w) {
      w.openTasks.clear();
      w.reactiveActive = false;
      w.emittedAnyReactive = false;
      broadcastBgStatus(sid, w, false);
    }
  }
  return { forward: true };
}

function log(...a) {
  console.log(new Date().toISOString().slice(11, 19), ...a);
}

function sendToClients(obj) {
  const text = typeof obj === 'string' ? obj : JSON.stringify(obj);
  for (const c of clients) {
    if (c.readyState === 1) c.send(text);
  }
}

function scheduleRestart(reason) {
  if (restarting) return;
  restarting = true;
  restarts += 1;
  const wait = Math.min(15000, 1000 * Math.max(1, restarts));
  log('将在 ' + wait + 'ms 后重启 agy acp' + (reason ? '（' + reason + '）' : ''));
  setTimeout(() => { restarting = false; startAgy(); }, wait);
}

function startAgy() {
  if (agy) return;
  const child = spawn(AGY_BIN, acpArgs, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env },
  });
  agy = child;
  if (child.pid) log('agy acp 已启动 pid=' + child.pid);

  let gone = false;
  const handleAgyGone = (label, detail = '') => {
    if (gone) return;
    gone = true;
    if (agy === child) agy = null;
    agyInitialized = false;
    acpKnownSessions.clear();
    pendingClientInitIds.clear();
    pendingLoads.clear();
    for (const [rpcId, entry] of internalInitPending.entries()) {
      internalInitPending.delete(rpcId);
      if (entry?.timer) clearTimeout(entry.timer);
      entry?.reject?.(new Error('agy acp 已退出'));
    }
    for (const [sid, entry] of internalLoadingSessions.entries()) {
      internalLoadingSessions.delete(sid);
      internalLoadByRpcId.delete(entry.rpcId);
      if (entry?.timer) clearTimeout(entry.timer);
      entry?.reject?.(new Error('agy acp 已退出'));
    }
    internalLoadByRpcId.clear();
    for (const ac of autoCompactState.values()) {
      ac.inFlight = false;
      ac.rpcId = '';
    }
    for (const timer of pendingPermTimers.values()) clearTimeout(timer);
    pendingPermTimers.clear();
    pendingPermissionMeta.clear();
    for (const [rpcId, sid] of pendingPrompts.entries()) {
      pendingPrompts.delete(rpcId);
      const t = getOrCreateTurn(sid);
      if (t.activePromptIds) t.activePromptIds.clear();
      if (t.busy) {
        t.busy = false;
        t.completedAt = Date.now();
        t.error = 'agy acp ' + label + (detail ? ' (' + detail + ')' : '');
        sendToClients({
          jsonrpc: '2.0',
          method: 'agy/turn_done',
          params: { sessionId: sid, turnId: t.turnId || '', seq: t.seq || 0, error: t.error, usage: null },
        });
        sendAndroidNotification({
          id: `agy-done-${sid.slice(0, 8)}`,
          title: 'Antigravity · 进程意外退出',
          content: `[${getSessionTitleQuick(sid)}] ${t.error}，正在自动重启`,
          sessionId: sid,
          priority: 'high',
        });
      }
    }
    scheduleRestart(label);
  };

  // 二进制缺失/不可执行时 spawn 只发 error 不发 exit，必须自己兜住，否则未捕获 error 会带走整个桥
  child.on('error', (e) => {
    log('agy acp 启动失败: ' + (e && e.message ? e.message : e));
    handleAgyGone('进程启动失败', e && e.message ? e.message : String(e));
  });

  // stdin 的 EPIPE 等错误只记录，避免未捕获 error 事件退出进程
  if (child.stdin) {
    child.stdin.on('error', (e) => {
      log('agy stdin 写入失败（已忽略）: ' + (e && e.message ? e.message : e));
      if (agy === child) agy = null;
    });
  }

  child.stdout.on('data', (d) => {
    agyBuf += d.toString('utf8');
    let idx;
    while ((idx = agyBuf.indexOf('\n')) >= 0) {
      const line = agyBuf.slice(0, idx).trim();
      agyBuf = agyBuf.slice(idx + 1);
      if (line) {
        const out = recordOutgoingLine(line);
        if (out !== false) {
          sendToClients(typeof out === 'string' ? out : line);
        }
      }
    }
  });

  child.stderr.on('data', (d) => {
    const s = d.toString('utf8').trim();
    if (s) log('agy stderr:', s.slice(0, 300));
  });

  child.on('exit', (code, sig) => {
    log('agy acp 退出 code=' + code + ' sig=' + sig);
    handleAgyGone('进程意外退出', 'code=' + code + ', sig=' + sig);
  });
}

startAgy();

// ---- Helpers ----
function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

// 安全校验：Host 必须在白名单内；/api/ 还要校验 Sec-Fetch-Site、Origin 与 POST 的 Content-Type
function isTrustedHostHeader(host, ports = [WEB_PORT]) {
  const h = String(host || '').toLowerCase();
  if (!h) return true;
  return ports.some((p) =>
    h === `127.0.0.1:${p}` || h === `localhost:${p}` || h === `[::1]:${p}`);
}

function isTrustedRequest(req, isApi, isPost) {
  if (!isTrustedHostHeader(req.headers.host)) return false;
  if (!isApi) return true;
  const sfs = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (sfs && sfs !== 'same-origin' && sfs !== 'same-site' && sfs !== 'none') return false;
  const origin = String(req.headers.origin || '').toLowerCase();
  if (origin && !TRUSTED_ORIGINS.has(origin)) return false;
  if (isPost) {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (ct && !ct.includes('application/json')) return false;
  }
  return true;
}

// WebSocket 握手校验：Origin 缺失或非本机页面一律拒绝（浏览器页面 Origin 固定为 8080）
function isTrustedWsRequest(req, port) {
  if (!isTrustedHostHeader(req.headers.host, [WEB_PORT, port])) return false;
  return TRUSTED_ORIGINS.has(String(req.headers.origin || '').toLowerCase());
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function isAllowedDir(dirPath) {
  if (!dirPath) return false;
  const resolved = path.resolve(dirPath);
  const allowedRoots = [HOME, '/storage/emulated/0'];
  return allowedRoots.some((root) => resolved === root || resolved.startsWith(root + path.sep));
}

function normalizeCwdFromUri(uri) {
  if (!uri || typeof uri !== 'string') return '';
  if (uri.startsWith('file://')) {
    try {
      return decodeURIComponent(uri.slice(7));
    } catch {
      return uri.slice(7);
    }
  }
  return uri;
}

function pickPrimaryCwd(cwds) {
  if (!cwds || !cwds.length) return DEFAULT_WORKSPACE;
  const preferred = cwds.find((p) => p !== HOME);
  return preferred || cwds[0];
}

function classifyModelFamily(id, displayName) {
  const s = (id + ' ' + (displayName || '')).toLowerCase();
  if (s.includes('claude')) return 'claude';
  if (s.includes('gpt')) return 'gpt';
  if (s.includes('gemini') || s.includes('orchestrator')) return 'gemini';
  return 'other';
}

// ---- Quota & Account API (/api/quota) ----
let quotaCache = { ts: 0, data: null };
const QUOTA_TTL_MS = 15000;

async function callCloudCode(endpoint, token, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const resp = await fetch(CLOUDCODE_BASE + endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        'User-Agent': 'antigravity/hub/2.24.0',
      },
      body: JSON.stringify(body || {}),
      signal: ctrl.signal,
    });
    const text = await resp.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { ok: resp.ok, status: resp.status, data: json, raw: text };
  } finally {
    clearTimeout(timer);
  }
}

function extractCloudCodeError(res) {
  if (!res || res.ok) return null;
  const payload = res.data || null;
  const details = Array.isArray(payload?.error?.details) ? payload.error.details : [];
  const info = details.find((d) => String(d?.['@type'] || '').includes('google.rpc.ErrorInfo')) || details[0] || null;
  const meta = info?.metadata || {};
  return {
    endpointStatus: res.status,
    reason: info?.reason || payload?.error?.status || '',
    message: payload?.error?.message || meta.validation_error_message || ('HTTP ' + res.status),
    validationUrl: meta.validation_url || '',
    validationText: meta.validation_url_link_text || '',
  };
}

async function fetchQuotaSnapshot(force = false) {
  const now = Date.now();
  if (!force && quotaCache.data && now - quotaCache.ts < QUOTA_TTL_MS) {
    return { ...quotaCache.data, cached: true };
  }

  const tokPath = path.join(AGY_DATA_DIR, 'antigravity-oauth-token');
  const authState = readJsonSafe(path.join(AGY_DATA_DIR, 'cache/acp-auth-state.json'), {});
  const tokDoc = readJsonSafe(tokPath, null);

  const account = {
    email: tokDoc?.id_token_email || '',
    authMethod: tokDoc?.auth_method || authState?.methodId || 'unknown',
    expiry: tokDoc?.token?.expiry || null,
    tokenExpired: false,
    loggedIn: Boolean(tokDoc?.token?.access_token),
  };

  if (account.expiry) {
    const expMs = Date.parse(account.expiry);
    if (!Number.isNaN(expMs) && expMs < now) {
      account.tokenExpired = true;
    }
  }

  const accessToken = tokDoc?.token?.access_token;
  if (!accessToken) {
    return {
      ok: false,
      error: '未检测到本地 Google OAuth 凭据（~/.gemini/antigravity-cli/antigravity-oauth-token）',
      account,
      fetchedAt: new Date().toISOString(),
    };
  }

  try {
    const loadRes = await callCloudCode('loadCodeAssist', accessToken, {
      metadata: { ideType: 'ANTIGRAVITY', pluginType: 'GEMINI' },
    });

    if (loadRes.status === 401) {
      account.tokenExpired = true;
      if (quotaCache.data) {
        return {
          ...quotaCache.data,
          account,
          stale: true,
          warning: 'OAuth Token 已过期，发送一条消息或运行 agy 后将自动续期（当前显示上次缓存）',
        };
      }
      return {
        ok: false,
        account,
        error: 'OAuth Token 已过期（401），发送一条消息或在终端触发 agy 后即可自动续期',
        fetchedAt: new Date().toISOString(),
      };
    }

    const loadData = loadRes.ok && loadRes.data ? loadRes.data : {};
    const project = loadData.cloudaicompanionProject || undefined;
    const projBody = project ? { project } : {};

    const [availRes, quotaRes, summaryRes] = await Promise.all([
      callCloudCode('fetchAvailableModels', accessToken, projBody),
      callCloudCode('retrieveUserQuota', accessToken, projBody),
      callCloudCode('retrieveUserQuotaSummary', accessToken, projBody),
    ]);

    const availData = availRes.ok && availRes.data ? availRes.data : {};
    const quotaData = quotaRes.ok && quotaRes.data ? quotaRes.data : {};
    const summaryData = summaryRes.ok && summaryRes.data ? summaryRes.data : {};
    const quotaError = extractCloudCodeError(quotaRes);
    const summaryError = extractCloudCodeError(summaryRes);

    const bucketMap = new Map();
    for (const b of quotaData.buckets || []) {
      if (b && b.modelId) bucketMap.set(b.modelId, b);
    }

    const rawModels = availData.models || {};
    const models = [];
    const seen = new Set();

    for (const [id, info] of Object.entries(rawModels)) {
      seen.add(id);
      const bucket = bucketMap.get(id);
      const qi = info?.quotaInfo || {};
      const remainingFraction =
        typeof qi.remainingFraction === 'number'
          ? qi.remainingFraction
          : typeof bucket?.remainingFraction === 'number'
            ? bucket.remainingFraction
            : null;
      const resetTime = qi.resetTime || bucket?.resetTime || null;
      const displayName = info?.displayName || id;
      const isInternal = id.startsWith('tab_') || !info?.displayName;
      models.push({
        id,
        displayName,
        internalModel: info?.model || '',
        recommended: Boolean(info?.recommended),
        supportsImages: Boolean(info?.supportsImages),
        supportsThinking: Boolean(info?.supportsThinking),
        maxTokens: info?.maxTokens || null,
        remainingFraction,
        resetTime,
        tokenType: bucket?.tokenType || null,
        family: classifyModelFamily(id, displayName),
        isInternal,
      });
    }

    for (const [id, bucket] of bucketMap.entries()) {
      if (seen.has(id)) continue;
      models.push({
        id,
        displayName: id,
        internalModel: '',
        recommended: false,
        supportsImages: false,
        supportsThinking: false,
        maxTokens: null,
        remainingFraction: typeof bucket.remainingFraction === 'number' ? bucket.remainingFraction : null,
        resetTime: bucket.resetTime || null,
        tokenType: bucket.tokenType || null,
        family: classifyModelFamily(id, id),
        isInternal: id.startsWith('tab_'),
      });
    }

    const tierObj = loadData.paidTier || loadData.currentTier || {};
    const tier = {
      id: tierObj.id || 'unknown',
      name: tierObj.name || 'Antigravity',
      description: tierObj.description || '',
      isPaid: Boolean(loadData.paidTier) || (tierObj.id && tierObj.id !== 'free-tier'),
      upgradeText: tierObj.upgradeSubscriptionText || loadData.currentTier?.upgradeSubscriptionText || '',
      upgradeUri: tierObj.upgradeSubscriptionUri || loadData.currentTier?.upgradeSubscriptionUri || '',
      project: project || null,
      credits: loadData.availableCredits || tierObj.availableCredits || null,
    };

    const geminiCandidates = models.filter((m) => m.family === 'gemini' && typeof m.remainingFraction === 'number');
    const geminiPrimary = geminiCandidates.find((m) => !m.isInternal) || geminiCandidates[0] || null;

    const summaryGroups = Array.isArray(summaryData.groups) ? summaryData.groups : [];
    const findSummaryGroup = (pred) => summaryGroups.find((g) => g && pred(g)) || null;
    const hasBucketPrefix = (g, prefix) => (g.buckets || []).some((b) => String(b?.bucketId || '').startsWith(prefix));

    const geminiGroup = findSummaryGroup((g) => hasBucketPrefix(g, 'gemini-') && !hasBucketPrefix(g, 'gemini-argon'))
      || findSummaryGroup((g) => /^gemini\s+models$/i.test(String(g.displayName || '')));
    const rawArgonGroup = findSummaryGroup((g) => hasBucketPrefix(g, 'gemini-argon'))
      || findSummaryGroup((g) => /argon/i.test(String(g.displayName || '')));
    const argonGroup = rawArgonGroup && rawArgonGroup !== geminiGroup ? rawArgonGroup : null;
    const tpGroup = findSummaryGroup((g) => hasBucketPrefix(g, '3p-'))
      || findSummaryGroup((g) => /claude|gpt/i.test(String(g.displayName || '')));

    const pickWindowBucket = (grp, win) => {
      const list = grp?.buckets || [];
      return list.find((b) => b.window === win || String(b.bucketId || '').endsWith('-' + win)) || null;
    };
    // retrieveUserQuotaSummary 被 Google 拒绝时，用模型 quotaInfo 兜底。
    // 5 小时窗口的重置时间不可能超过 6 小时，因此更远的重置只能按周窗口展示。
    const guessWindow = (bucket) => {
      if (!bucket) return null;
      const ts = Date.parse(bucket.resetTime || '');
      if (!Number.isFinite(ts)) return null;
      return ts - now > 6 * 3600 * 1000 ? 'weekly' : '5h';
    };
    const summaryG5h = pickWindowBucket(geminiGroup, '5h');
    const summaryGWeekly = pickWindowBucket(geminiGroup, 'weekly');
    const gFallback = !summaryG5h && !summaryGWeekly && geminiPrimary && typeof geminiPrimary.remainingFraction === 'number'
      ? { remainingFraction: geminiPrimary.remainingFraction, resetTime: geminiPrimary.resetTime || null }
      : null;
    const gFallbackWindow = guessWindow(gFallback);
    const g5h = summaryG5h || (gFallbackWindow === '5h' ? gFallback : null);
    const gWeekly = summaryGWeekly || (gFallbackWindow === 'weekly' ? gFallback : null);
    const argonWeekly = argonGroup
      ? (pickWindowBucket(argonGroup, 'weekly') || argonGroup?.buckets?.[0] || null)
      : null;
    const tpCandidates = models.filter((m) => (m.family === 'claude' || m.family === 'gpt') && typeof m.remainingFraction === 'number');
    const tpPrimary = tpCandidates.find((m) => !m.isInternal) || tpCandidates[0] || null;
    const summaryTp5h = pickWindowBucket(tpGroup, '5h');
    const summaryTpWeekly = pickWindowBucket(tpGroup, 'weekly');
    const tpFallback = !summaryTp5h && !summaryTpWeekly && tpPrimary
      ? { remainingFraction: tpPrimary.remainingFraction, resetTime: tpPrimary.resetTime || null }
      : null;
    const tpFallbackWindow = guessWindow(tpFallback);
    const tp5h = summaryTp5h || (tpFallbackWindow === '5h' ? tpFallback : null);
    const tpWeekly = summaryTpWeekly || (tpFallbackWindow === 'weekly' ? tpFallback : null);

    const pools = {
      gemini: (g5h || gWeekly) ? {
        id: 'gemini-1p',
        name: geminiGroup?.displayName || 'Gemini 1P 模型池',
        description: geminiGroup?.description || '',
        remainingFraction: (g5h || gWeekly).remainingFraction,
        resetTime: (g5h || gWeekly).resetTime || null,
        tokenType: geminiPrimary?.tokenType || 'WTUS',
        fiveHour: g5h ? { remainingFraction: g5h.remainingFraction, resetTime: g5h.resetTime || null, estimated: !summaryG5h } : null,
        weekly: gWeekly ? { remainingFraction: gWeekly.remainingFraction, resetTime: gWeekly.resetTime || null, estimated: !summaryGWeekly } : null,
      } : null,
      argon: argonWeekly ? {
        id: 'gemini-argon',
        name: argonGroup?.displayName || 'Gemini 4 Argon',
        description: argonGroup?.description || '',
        weekly: { remainingFraction: argonWeekly.remainingFraction, resetTime: argonWeekly.resetTime || null },
      } : null,
      thirdParty: (tp5h || tpWeekly) ? {
        id: 'third-party-3p',
        name: tpGroup?.displayName || 'Claude & GPT 3P 模型池',
        description: tpGroup?.description || '',
        fiveHour: tp5h ? { remainingFraction: tp5h.remainingFraction, resetTime: tp5h.resetTime || null, estimated: !summaryTp5h } : null,
        weekly: tpWeekly ? { remainingFraction: tpWeekly.remainingFraction, resetTime: tpWeekly.resetTime || null, estimated: !summaryTpWeekly } : null,
      } : null,
    };

    const invalidTier = (loadData.ineligibleTiers || []).find((t) => t && (t.reasonCode === 'VALIDATION_REQUIRED' || t.validationUrl));
    const validation = {
      required: Boolean(
        summaryError?.validationUrl || quotaError?.validationUrl
        || summaryError?.reason === 'VALIDATION_REQUIRED' || quotaError?.reason === 'VALIDATION_REQUIRED'
      ),
      blockedQuota: Boolean(quotaError),
      blockedSummary: Boolean(summaryError),
      reason: summaryError?.reason || quotaError?.reason || invalidTier?.reasonCode || '',
      message: summaryError?.message || quotaError?.message || invalidTier?.validationErrorMessage || '',
      url: summaryError?.validationUrl || quotaError?.validationUrl || invalidTier?.validationUrl || '',
      urlText: summaryError?.validationText || invalidTier?.validationUrlLinkText || '',
    };

    const result = {
      ok: true,
      stale: false,
      cached: false,
      fetchedAt: new Date().toISOString(),
      account,
      tier,
      pools,
      degraded: Boolean(quotaError || summaryError),
      issues: {
        quota: quotaError,
        summary: summaryError,
      },
      validation,
      summary: {
        description: summaryData.description || '',
        groups: summaryGroups,
      },
      models,
      defaultAgentModelId: availData.defaultAgentModelId || '',
      groupedModels: availData.groupedModels || {},
      agentModelSorts: availData.agentModelSorts || [],
    };

    quotaCache = { ts: now, data: result };
    return result;
  } catch (err) {
    if (quotaCache.data) {
      return {
        ...quotaCache.data,
        account,
        stale: true,
        warning: '实时刷新失败（' + err.message + '），当前显示缓存快照',
      };
    }
    return {
      ok: false,
      account,
      error: '拉取官方额度失败: ' + err.message,
      fetchedAt: new Date().toISOString(),
    };
  }
}

// ---- Sessions DB API (/api/sessions) ----
function countArtifacts(sessionId) {
  if (!sessionId || !/^[a-zA-Z0-9_-]+$/.test(sessionId)) return 0;
  const dir = path.join(AGY_DATA_DIR, 'brain', sessionId);
  try {
    if (!fs.existsSync(dir)) return 0;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    return entries.filter((e) => !e.name.startsWith('.') && e.isFile()).length;
  } catch {
    return 0;
  }
}

function pickChineseSessionTitle(title, preview) {
  const rawTitle = String(title || '').trim();
  const rawPreview = String(preview || '').trim();
  const key = rawTitle.replace(/^[\s#*`>\-]+/, '').toLowerCase();
  if (/^new\s+(session|conversation)\b/.test(key)) return '新对话';
  if (/^(greeting|hello)\b/.test(key)) return '日常对话';
  if (/^untitled\b/.test(key)) return '未命名对话';
  const clean = (s) =>
    String(s || '')
      .replace(/<[^>]*>/g, '')
      .replace(/\[引用[^\]]*\]/g, '')
      .replace(/[`*#>]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  if (/[\u4e00-\u9fff]/.test(rawTitle)) return clean(rawTitle);
  if (/[\u4e00-\u9fff]/.test(rawPreview)) {
    const text = clean(rawPreview);
    return text.length > 26 ? `${text.slice(0, 26)}…` : text;
  }
  return clean(rawTitle) || clean(rawPreview) || '未命名对话';
}

function getSessionCwdFromDb(sid) {
  if (!sid) return DEFAULT_WORKSPACE;
  const dbPath = path.join(AGY_DATA_DIR, 'conversation_summaries.db');
  if (!fs.existsSync(dbPath)) return DEFAULT_WORKSPACE;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare('SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?').get(sid);
    if (!row) return DEFAULT_WORKSPACE;
    const parsed = JSON.parse(row.workspace_uris || '[]');
    const cwds = Array.isArray(parsed) ? parsed.map(normalizeCwdFromUri).filter(Boolean) : [];
    return pickPrimaryCwd(cwds) || DEFAULT_WORKSPACE;
  } catch {
    return DEFAULT_WORKSPACE;
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
}

function ensureBridgeAgyInitialized() {
  if (agyInitialized) return Promise.resolve();
  if (!agy || !agy.stdin || !agy.stdin.writable) return Promise.reject(new Error('agy 未运行，请稍后重试'));
  const existing = internalInitPending.values().next().value;
  if (existing?.promise) return existing.promise;
  const rpcId = `bridge-init-${Date.now()}-${++internalRpcSeq}`;
  let resolveFn;
  let rejectFn;
  const promise = new Promise((res, rej) => { resolveFn = res; rejectFn = rej; });
  const timer = setTimeout(() => {
    internalInitPending.delete(rpcId);
    rejectFn(new Error('agy initialize 超时'));
  }, 10000);
  internalInitPending.set(rpcId, { resolve: resolveFn, reject: rejectFn, timer, promise });
  try {
    agy.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: rpcId,
      method: 'initialize',
      params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true } },
    }) + '\n');
  } catch (e) {
    clearTimeout(timer);
    internalInitPending.delete(rpcId);
    rejectFn(e);
  }
  return promise;
}

async function ensureBridgeSessionLoaded(sid, cwdHint = '') {
  if (!sid) throw new Error('缺少 sessionId');
  if (acpKnownSessions.has(sid)) return;
  const existing = internalLoadingSessions.get(sid);
  if (existing?.promise) return existing.promise;
  if (!agy || !agy.stdin || !agy.stdin.writable) throw new Error('agy 未运行，请稍后重试');
  await ensureBridgeAgyInitialized();
  if (acpKnownSessions.has(sid)) return;
  const again = internalLoadingSessions.get(sid);
  if (again?.promise) return again.promise;

  const cwd = cwdHint || getSessionCwdFromDb(sid);
  const rpcId = `bridge-load-${Date.now()}-${++internalRpcSeq}`;
  let resolveFn;
  let rejectFn;
  const promise = new Promise((res, rej) => { resolveFn = res; rejectFn = rej; });
  const timer = setTimeout(() => {
    internalLoadingSessions.delete(sid);
    internalLoadByRpcId.delete(rpcId);
    rejectFn(new Error(`自动恢复会话 ${sid.slice(0, 8)} 超时`));
  }, 30000);
  internalLoadingSessions.set(sid, { rpcId, resolve: resolveFn, reject: rejectFn, timer, promise });
  internalLoadByRpcId.set(rpcId, sid);
  log(`桥接层自动恢复未加载会话 sid=${sid.slice(0, 8)} cwd=${cwd}`);
  try {
    agy.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: rpcId,
      method: 'session/load',
      params: { sessionId: sid, cwd, mcpServers: [] },
    }) + '\n');
  } catch (e) {
    clearTimeout(timer);
    internalLoadingSessions.delete(sid);
    internalLoadByRpcId.delete(rpcId);
    rejectFn(e);
  }
  return promise;
}

function getAllSessionsFromDb() {
  const dbPath = path.join(AGY_DATA_DIR, 'conversation_summaries.db');
  const presets = [
    DEFAULT_WORKSPACE,
    path.join(HOME, 'projects'),
    path.join(HOME, 'agent-ui'),
    path.join(HOME, 'opencode-mobile'),
  ];
  const wsSet = new Set(presets.filter((p) => fs.existsSync(p)));

  if (!fs.existsSync(dbPath)) {
    return { ok: true, sessions: [], workspaces: Array.from(wsSet) };
  }

  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        `SELECT conversation_id, title, preview, step_count, last_modified_time,
                workspace_uris, status, project_id, agent_name, last_user_input_time
         FROM conversation_summaries
         ORDER BY last_modified_time DESC
         LIMIT 200`
      )
      .all();

    const sessions = [];
    for (const r of rows) {
      const lm = String(r.last_modified_time || '');
      if (!r.title && !r.preview && Number(r.step_count || 0) === 0 && lm.startsWith('0001-')) {
        continue;
      }
      let uris = [];
      try {
        const parsed = JSON.parse(r.workspace_uris || '[]');
        if (Array.isArray(parsed)) uris = parsed;
      } catch {}
      const cwds = uris.map(normalizeCwdFromUri).filter(Boolean);
      for (const c of cwds) wsSet.add(c);
      const cwd = pickPrimaryCwd(cwds);
      const turnState = sessionTurns.get(r.conversation_id);
      const wState = transcriptWatchers.get(r.conversation_id);
      const bgTaskCount = wState ? wState.openTasks.size : 0;
      const isBusy = Boolean(
        turnState?.busy ||
        r.status === 'CASCADE_RUN_STATUS_RUNNING' ||
        bgTaskCount > 0 ||
        wState?.reactiveActive
      );
      sessions.push({
        sessionId: r.conversation_id,
        title: r.title || r.preview || '未命名会话',
        preview: r.preview || '',
        displayTitle: pickChineseSessionTitle(r.title, r.preview),
        stepCount: Number(r.step_count || 0),
        updatedAt: lm,
        lastUserInputAt: String(r.last_user_input_time || ''),
        status: r.status || '',
        projectId: r.project_id || '',
        agentName: r.agent_name || '',
        cwd,
        cwds,
        artifactCount: countArtifacts(r.conversation_id),
        busy: isBusy,
        bgTaskCount,
      });
    }
    const busySessionSet = new Set();
    for (const [sid, t] of sessionTurns.entries()) {
      if (t && t.busy) busySessionSet.add(sid);
    }
    for (const [sid, w] of transcriptWatchers.entries()) {
      if (w && (w.openTasks.size > 0 || w.reactiveActive)) busySessionSet.add(sid);
    }
    for (const s of sessions) {
      if (s.busy) busySessionSet.add(s.sessionId);
    }
    return {
      ok: true,
      sessions,
      busySessionIds: Array.from(busySessionSet),
      workspaces: Array.from(wsSet),
      defaultWorkspace: DEFAULT_WORKSPACE,
    };
  } catch (err) {
    return { ok: false, error: err.message, sessions: [], workspaces: Array.from(wsSet) };
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
}

// ---- Workspace Env / Skills / MCP / Rules / Artifacts / Git (/api/workspace/env) ----
function parseSkillFrontmatter(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').slice(0, 2048);
    const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
    if (!m) return {};
    const body = m[1];
    const nameMatch = /^name:\s*(.+)$/m.exec(body);
    const descMatch = /^description:\s*(.+)$/m.exec(body);
    const clean = (v) => (v ? v.trim().replace(/^["']|["']$/g, '') : '');
    return {
      name: clean(nameMatch?.[1]),
      description: clean(descMatch?.[1]),
    };
  } catch {
    return {};
  }
}

function scanSkillsDir(dir, scope) {
  const out = [];
  try {
    if (!fs.existsSync(dir)) return out;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      const skillFile = path.join(dir, ent.name, 'SKILL.md');
      if (fs.existsSync(skillFile)) {
        const meta = parseSkillFrontmatter(skillFile);
        out.push({
          name: meta.name || ent.name,
          description: meta.description || '',
          scope,
          path: skillFile,
        });
      }
    }
  } catch {}
  return out;
}

function listArtifacts(sessionId) {
  if (!sessionId || !/^[a-zA-Z0-9_-]+$/.test(sessionId)) return [];
  const dir = path.join(AGY_DATA_DIR, 'brain', sessionId);
  try {
    if (!fs.existsSync(dir)) return [];
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      if (ent.isFile()) {
        const st = fs.statSync(full);
        out.push({
          name: ent.name,
          relPath: ent.name,
          fullPath: full,
          size: st.size,
          mtime: st.mtime.toISOString(),
          ext: path.extname(ent.name).toLowerCase(),
        });
      }
    }
    return out.sort((a, b) => b.mtime.localeCompare(a.mtime));
  } catch {
    return [];
  }
}

function getGitChanges(cwd) {
  return new Promise((resolve) => {
    if (!cwd || !isAllowedDir(cwd) || !fs.existsSync(path.join(cwd, '.git'))) {
      return resolve({ isGit: false, files: [] });
    }
    execFile('git', ['-C', cwd, 'status', '--porcelain', '-uall'], { timeout: 1500 }, (err, stdout) => {
      if (err) return resolve({ isGit: true, files: [] });
      const lines = String(stdout || '')
        .split('\n')
        .map((l) => l.trimEnd())
        .filter(Boolean)
        .slice(0, 60)
        .map((l) => ({ status: l.slice(0, 2).trim() || 'M', path: l.slice(3).trim() }));
      resolve({ isGit: true, files: lines });
    });
  });
}

async function getWorkspaceEnv(cwd, sessionId) {
  const safeCwd = isAllowedDir(cwd) && fs.existsSync(cwd) ? path.resolve(cwd) : DEFAULT_WORKSPACE;
  const agySettings = readJsonSafe(path.join(AGY_DATA_DIR, 'settings.json'), {});
  const geminiSettings = readJsonSafe(path.join(HOME, '.gemini/settings.json'), {});

  const skills = [
    ...scanSkillsDir(path.join(safeCwd, '.agents/skills'), 'workspace'),
    ...scanSkillsDir(path.join(safeCwd, '.gemini/skills'), 'workspace'),
    ...scanSkillsDir(path.join(HOME, '.agents/skills'), 'user'),
    ...scanSkillsDir(path.join(HOME, '.gemini/skills'), 'user'),
    ...scanSkillsDir(path.join(HOME, '.gemini/config/skills'), 'user'),
    ...scanSkillsDir(path.join(AGY_DATA_DIR, 'builtin/skills'), 'builtin'),
  ];

  const mcpConfig = readJsonSafe(path.join(HOME, '.gemini/config/mcp_config.json'), {});
  const mcpServers = {
    ...(mcpConfig.mcpServers || {}),
    ...(geminiSettings.mcpServers || {}),
    ...(agySettings.mcpServers || {}),
  };
  const mcpList = Object.entries(mcpServers).map(([name, cfg]) => ({
    name,
    command: cfg?.command || cfg?.url || '',
    disabled: Boolean(cfg?.disabled),
  }));

  const ruleCandidates = [
    { scope: 'global', label: '~/.gemini/GEMINI.md', path: path.join(HOME, '.gemini/GEMINI.md') },
    { scope: 'global', label: '~/.gemini/AGENTS.md', path: path.join(HOME, '.gemini/AGENTS.md') },
    { scope: 'workspace', label: 'GEMINI.md', path: path.join(safeCwd, 'GEMINI.md') },
    { scope: 'workspace', label: 'AGENTS.md', path: path.join(safeCwd, 'AGENTS.md') },
  ];
  const rules = ruleCandidates
    .filter((r) => fs.existsSync(r.path))
    .map((r) => {
      const st = fs.statSync(r.path);
      return { ...r, size: st.size };
    });

  const pluginsDir = path.join(AGY_DATA_DIR, 'builtin/plugins');
  const installedPlugins = Array.isArray(agySettings.plugins) ? agySettings.plugins : [];

  const gitChanges = await getGitChanges(safeCwd);
  const artifacts = listArtifacts(sessionId);

  return {
    ok: true,
    cwd: safeCwd,
    trustedWorkspaces: agySettings.trustedWorkspaces || [],
    skills,
    mcpServers: mcpList,
    plugins: installedPlugins,
    hasBuiltinPluginsDir: fs.existsSync(pluginsDir),
    rules,
    artifacts,
    git: gitChanges,
  };
}

function listWorkspaceFiles(cwd, query = '') {
  const safeCwd = isAllowedDir(cwd) && fs.existsSync(cwd) ? path.resolve(cwd) : DEFAULT_WORKSPACE;
  const q = String(query || '').trim().toLowerCase();
  const skipDirs = new Set(['node_modules', '.git', '.cache', 'dist', 'build', '__pycache__', '.next', 'target']);
  const results = [];
  let scanned = 0;
  const MAX_SCAN = 450;

  function walk(dir, depth) {
    if (depth > 3 || scanned >= MAX_SCAN || results.length >= 60) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (scanned >= MAX_SCAN || results.length >= 60) break;
      if (ent.name.startsWith('.') && ent.name !== '.env.example') continue;
      const full = path.join(dir, ent.name);
      const rel = path.relative(safeCwd, full);
      scanned++;
      if (ent.isDirectory()) {
        if (skipDirs.has(ent.name)) continue;
        if (!q || rel.toLowerCase().includes(q)) {
          results.push({ path: rel + '/', isDir: true });
        }
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        if (!q || rel.toLowerCase().includes(q)) {
          results.push({ path: rel, isDir: false });
        }
      }
    }
  }
  walk(safeCwd, 0);
  return { ok: true, cwd: safeCwd, files: results };
}

function readJsonBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try { resolve(JSON.parse(text)); }
      catch (e) { reject(new Error('JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}

const BLOCKED_WORKSPACE_NAMES = new Set([
  '.env',
  '.credentials.yaml',
  'antigravity-oauth-token',
  'id_rsa',
  'id_ed25519',
  'hosts.yml',
  'auth.json',
  'service.json',
  'opencode.db',
  'opencode.db-wal',
  'opencode.db-shm',
  '.git-credentials',
  '.netrc',
  'opencode.log',
]);
const BLOCKED_WORKSPACE_SEGMENTS = [
  '/.ssh/',
  '/.secrets/',
  '/.gemini/antigravity-cli/',
  '/.agent-web/token',
  '/termux-panel/panel.token',
];

// 按文件名与路径段拦截敏感文件，避免误伤源码；.gemini/config 等非敏感目录保持可用
function isBlockedWorkspacePath(resolved) {
  const baseName = path.basename(resolved).toLowerCase();
  if (BLOCKED_WORKSPACE_NAMES.has(baseName)) return true;
  if (baseName.startsWith('.env.') && baseName !== '.env.example') return true;
  if (baseName.endsWith('.key')) return true;
  if (/^token-backup-.*\.json$/.test(baseName)) return true;
  const full = resolved.split(path.sep).join('/');
  return BLOCKED_WORKSPACE_SEGMENTS.some((seg) => full.includes(seg));
}

function resolveSafeWorkspacePath(targetRaw, { allowDir = false, rawHint = '', fromPath = '', cwd = '' } = {}) {
  if (!targetRaw || typeof targetRaw !== 'string') {
    return { ok: false, status: 400, error: '缺少路径参数' };
  }
  const normalizeRaw = (s) => {
    let v = String(s || '').trim();
    if (/^file:\/\//i.test(v)) {
      v = v.replace(/^file:\/\//i, '').split('#')[0];
      try { v = decodeURIComponent(v); } catch {}
    }
    return v.replace(/^~(?=\/|$)/, HOME);
  };
  const checkOne = (candidate) => {
    const resolved = path.resolve(candidate);
    if (!isAllowedDir(resolved) || isBlockedWorkspacePath(resolved)) {
      return { ok: false, status: 403, error: '路径不可访问' };
    }
    if (!fs.existsSync(resolved)) {
      return { ok: false, status: 404, error: '文件或目录不存在' };
    }
    const stat = fs.statSync(resolved);
    const isDir = stat.isDirectory();
    if (isDir && !allowDir) {
      return { ok: false, status: 403, error: '目标为目录，不可按文件读取' };
    }
    return { ok: true, resolved, isDir, stat };
  };

  const normalized = normalizeRaw(targetRaw);
  const first = checkOne(normalized);
  if (first.ok || first.status === 403) return first;

  if (/%[0-9a-fA-F]{2}/.test(normalized)) {
    try {
      const decoded = decodeURIComponent(normalized);
      if (decoded !== normalized) {
        const decCheck = checkOne(decoded);
        if (decCheck.ok || decCheck.status === 403) return decCheck;
      }
    } catch {}
  }

  const rawTrim = String(rawHint || '').trim();
  const relSource = rawTrim && !rawTrim.startsWith('/') && !rawTrim.startsWith('~/') && !/^file:\/\//i.test(rawTrim)
    ? rawTrim
    : (!targetRaw.trim().startsWith('/') && !targetRaw.trim().startsWith('~/') && !/^file:\/\//i.test(targetRaw.trim()) ? targetRaw.trim() : '');
  const rel = relSource.replace(/^\.\//, '');
  if (rel && !rel.includes('..')) {
    const bases = [];
    if (fromPath) {
      const fp = normalizeRaw(fromPath);
      if (fp) bases.push(path.dirname(path.resolve(fp)));
    }
    if (cwd) bases.push(path.resolve(normalizeRaw(cwd)));
    bases.push('/storage/emulated/0/AI相关文档', HOME, path.join(HOME, 'workspace'), path.join(HOME, '.gemini', 'config'), path.join(HOME, '.config', 'opencode'));
    const seen = new Set();
    for (const base of bases) {
      if (!base || seen.has(base)) continue;
      seen.add(base);
      const hit = checkOne(path.join(base, rel));
      if (hit.ok) return hit;
    }
  }
  return first;
}

function resolveSafeArtifactPath(sid, file) {
  if (!/^[a-zA-Z0-9_-]+$/.test(String(sid || '')) || !file || file.includes('..') || path.isAbsolute(file)) {
    return { ok: false, status: 400, error: '非法参数' };
  }
  const baseDir = path.join(AGY_DATA_DIR, 'brain', sid);
  const target = path.resolve(baseDir, file);
  if (!target.startsWith(baseDir + path.sep) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    return { ok: false, status: 404, error: '产物不存在' };
  }
  return { ok: true, resolved: target, stat: fs.statSync(target) };
}

function streamRawFile(res, filePath, stat, download = false) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': mime,
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
  };
  if (download) {
    const fname = path.basename(filePath);
    headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(fname)}`;
  }
  res.writeHead(200, headers);
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => { try { res.destroy(); } catch {} });
  stream.pipe(res);
}

function runCmdCapture(bin, args, timeout = 5000, maxBuffer = 64 * 1024) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout, maxBuffer }, (err, stdout, stderr) => {
      const out = `${stdout || ''}\n${stderr || ''}`.trim();
      const hasAndroidErr = /(?:^|\n)\s*(?:Error:|Exception|Permission Denial|java\.lang\.|Activity not started|unable to resolve|does not exist|not allowed|blocked)/i.test(out);
      if (err || hasAndroidErr) {
        resolve({ ok: false, output: out || err?.message || '命令执行失败' });
      } else {
        resolve({ ok: true, output: out });
      }
    });
  });
}

function shellSingleQuote(str) {
  return "'" + String(str).replace(/'/g, "'\\''") + "'";
}

async function openPathExternally(targetPath, isDir, mode) {
  const amUser = /^\d+$/.test(process.env.TERMUX__USER_ID || '') ? process.env.TERMUX__USER_ID : '0';
  if (mode === 'mt' || mode === 'mt-dir') {
    const usePath = (mode === 'mt-dir' && !isDir) ? path.dirname(targetPath) : targetPath;
    const useIsDir = mode === 'mt-dir' ? true : isDir;
    const ext = path.extname(usePath).toLowerCase();
    const mime = useIsDir ? 'application/octet-stream' : (MIME[ext] || 'application/octet-stream').split(';')[0];
    const fileUri = 'file://' + encodeURI(usePath).replace(/#/g, '%23').replace(/\?/g, '%3F');
    const amArgs = [
      'start', '--user', amUser,
      '-a', 'android.intent.action.VIEW',
      '-f', '0x10000000',
      '-n', 'bin.mt.plus/.OpenFileActivity',
      '-d', fileUri,
      '-t', mime,
    ];
    let r = await runCmdCapture('/data/data/com.termux/files/usr/bin/am', amArgs, 6000);
    if (!r.ok && fs.existsSync(SU_BIN)) {
      const suCmd = `/system/bin/am ${amArgs.map(shellSingleQuote).join(' ')}`;
      r = await runCmdCapture(SU_BIN, ['-c', suCmd], 6000);
    }
    if (!r.ok) {
      return { ok: false, error: '唤起 MT 管理器失败：' + (r.output || '未知错误') };
    }
    return { ok: true, mode, path: usePath, message: useIsDir ? '已在 MT 管理器中定位目录' : '已在 MT 管理器中打开' };
  }

  if (isDir) {
    return { ok: false, error: '系统打开方式仅支持文件，文件夹请使用 MT 管理器打开' };
  }
  const flag = mode === 'chooser' ? '--chooser' : mode === 'share' ? '--send' : '--view';
  const r = await runCmdCapture(TERMUX_OPEN_BIN, [flag, targetPath], 6000);
  if (!r.ok) {
    return { ok: false, error: '唤起外部应用失败：' + (r.output || 'termux-open 执行失败') };
  }
  const label = mode === 'chooser' ? '已弹出系统打开方式' : mode === 'share' ? '已唤起系统分享' : '已用系统默认应用打开';
  return { ok: true, mode, path: targetPath, message: label };
}

// ---- HTTP + WS 服务 ----
async function handleHttpRequest(req, res) {
  let urlObj;
  let pathname;
  try {
    urlObj = new URL(req.url || '/', 'http://127.0.0.1:' + WEB_PORT);
    pathname = decodeURIComponent(urlObj.pathname);
  } catch {
    return sendJson(res, 400, { ok: false, error: '非法请求路径或 URL 编码' });
  }
  if (!isTrustedRequest(req, pathname.startsWith('/api/'), req.method === 'POST')) {
    return sendJson(res, 403, { ok: false, error: '拒绝非本地来源请求' });
  }

  if (pathname === '/health') {
    let activeTurns = 0;
    for (const t of sessionTurns.values()) {
      if (t.busy) activeTurns++;
    }
    const dbSnap = refreshDbRunningSnapshot(false);
    let bgTasks = 0;
    let reactiveTurns = 0;
    for (const w of transcriptWatchers.values()) {
      bgTasks += w.openTasks.size;
      if (w.reactiveActive) reactiveTurns++;
    }
    const bgRunningSessions = dbSnap.set.size;
    const busyTotal = activeTurns + bgTasks + bgRunningSessions + reactiveTurns;
    const lastActivityAgoSec = Math.round((Date.now() - lastActivityAt) / 1000);
    const keepalivePidFile = path.join(HOME, 'tmp/.agy-keepalive.pid');
    let keepaliveAlive = false;
    try {
      if (fs.existsSync(keepalivePidFile)) {
        const kpid = Number(fs.readFileSync(keepalivePidFile, 'utf8').trim());
        if (kpid > 0) {
          process.kill(kpid, 0);
          keepaliveAlive = true;
        }
      }
    } catch {}
    return sendJson(res, 200, {
      ok: true,
      pid: process.pid,
      agy: agy ? { pid: agy.pid, alive: true } : { alive: false },
      clients: clients.size,
      activeTurns,
      bgTasks,
      bgRunningSessions,
      busyTotal,
      wakelockNeeded: busyTotal > 0 || lastActivityAgoSec < 300,
      lastActivityAgoSec,
      keepalive: keepaliveAlive,
      notifyEnabled: Boolean(notifyConfig.androidEnabled && termuxNotifyAvailable),
      termuxNotifyAvailable,
      restarts,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      defaultWorkspace: DEFAULT_WORKSPACE,
      autoCompact: {
        enabled: compactConfig.enabled,
        thresholdPct: compactConfig.thresholdPct,
        warmWindowSec: Math.round(AUTO_COMPACT_WARM_MS / 1000),
        inFlightCount: Array.from(autoCompactState.values()).filter((x) => x.inFlight).length,
        queuedCompactCount: queuedCompacts.size,
        capabilities: { pctAutoCompact: true, queuedCompact: true },
      },
      translate: translator.getStatus(),
    });
  }

  // ---- 桌面级偏好 / 权限中心 / 定制中心 ----
  if (pathname === '/api/prefs') {
    if (req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, prefs: prefsStore.savePrefs(body || {}) });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message });
      }
    }
    return sendJson(res, 200, { ok: true, prefs: prefsStore.getPrefs() });
  }

  if (pathname === '/api/permissions/evaluate' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const verdict = prefsStore.evaluatePermission(body?.toolCall || body || {});
      return sendJson(res, 200, { ok: true, verdict });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (pathname === '/api/permissions/audit') {
    const limit = Math.max(1, Math.min(100, Number(urlObj.searchParams.get('limit') || 30)));
    return sendJson(res, 200, { ok: true, items: prefsStore.recentAudit(limit) });
  }

  if (pathname === '/api/customizations') {
    const cwd = urlObj.searchParams.get('cwd') || DEFAULT_WORKSPACE;
    try {
      const data = prefsStore.readCustomizations(isAllowedDir(cwd) && fs.existsSync(cwd) ? cwd : DEFAULT_WORKSPACE);
      return sendJson(res, 200, data);
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message });
    }
  }

  if (pathname === '/api/customizations/mcp' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const r = prefsStore.updateMcpServer({
        cwd: isAllowedDir(body?.cwd) && fs.existsSync(body.cwd) ? body.cwd : DEFAULT_WORKSPACE,
        scope: body?.scope === 'workspace' ? 'workspace' : 'global',
        name: body?.name,
        config: body?.config,
        remove: Boolean(body?.remove),
        toggle: Boolean(body?.toggle),
      });
      return sendJson(res, 200, r);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (pathname === '/api/customizations/rule' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const r = prefsStore.saveRuleFile({
        cwd: isAllowedDir(body?.cwd) && fs.existsSync(body.cwd) ? body.cwd : DEFAULT_WORKSPACE,
        file: body?.file,
        content: body?.content,
      });
      return sendJson(res, 200, r);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (pathname === '/api/customizations/agent' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const r = prefsStore.saveCustomAgent({
        cwd: isAllowedDir(body?.cwd) && fs.existsSync(body.cwd) ? body.cwd : DEFAULT_WORKSPACE,
        scope: body?.scope === 'workspace' ? 'workspace' : 'user',
        name: body?.name,
        description: body?.description,
        content: body?.content,
      });
      return sendJson(res, 200, r);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (pathname === '/api/desktop-parity') {
    try {
      const file = path.join(HOME, 'agent-ui/desktop-parity/desktop-settings.json');
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      return sendJson(res, 200, {
        ok: true,
        generatedAt: raw.generatedAt,
        desktopVersion: raw.desktopVersion,
        screens: (raw.settingsNav || []).map((x) => ({
          screen: x.screen,
          sections: (x.sections || []).map((s) => ({ title: s.title, count: (s.settings || []).length })),
        })),
        settingCount: (raw.settings || []).length,
        preferenceKeyCount: Object.keys(raw.preferenceKeys || {}).length,
        source: raw.source,
      });
    } catch (e) {
      return sendJson(res, 200, { ok: false, error: '桌面端目录尚未生成：' + e.message });
    }
  }

  if (pathname === '/api/system/update' && req.method === 'POST') {
    try {
      const r = await runCmdCapture(AGY_BIN, ['update'], 120000, 512 * 1024);
      return sendJson(res, r.ok ? 200 : 500, { ok: r.ok, output: String(r.output || '').slice(0, 8000) });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message });
    }
  }

  if (pathname === '/api/system/info') {
    let agyVersion = '';
    try {
      const out = await runCmdCapture(AGY_BIN, ['--version'], 5000);
      agyVersion = String(out.output || '').trim().split('\n').filter((l) => /^\d+\.\d+/.test(l)).pop() || '';
    } catch {}
    return sendJson(res, 200, {
      ok: true,
      bridge: { pid: process.pid, uptimeSec: Math.round((Date.now() - startedAt) / 1000), restarts },
      agyVersion,
      ...prefsStore.getSystemInfo(),
    });
  }

  if (pathname === '/api/translate/config') {
    if (req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const saved = translator.saveConfig(body);
        return sendJson(res, 200, { ok: true, config: saved, status: translator.getStatus() });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message });
      }
    }
    return sendJson(res, 200, { ok: true, config: translator.getConfig(), status: translator.getStatus() });
  }

  if (pathname === '/api/translate/think' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const r = await translator.translateSingle({
        text: body?.text || '',
        kind: body?.kind || 'think',
        sessionId: typeof body?.sessionId === 'string' ? body.sessionId : '',
        live: Boolean(body?.live),
        cacheOnly: Boolean(body?.cacheOnly),
        priority: Number(body?.priority ?? 8) || 8,
        broadcastOnDone: Boolean(body?.broadcast),
      });
      return sendJson(res, 200, r);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (pathname === '/api/translate/pause' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const r = translator.cancelQueued({
        sessionId: typeof body?.sessionId === 'string' ? body.sessionId : '',
      });
      return sendJson(res, 200, r);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (pathname === '/api/translate/batch' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const r = translator.translateBatch({
        items: Array.isArray(body?.items) ? body.items : [],
        sessionId: typeof body?.sessionId === 'string' ? body.sessionId : '',
      });
      return sendJson(res, 200, r);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (pathname === '/api/translate/stream' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
    const ac = new AbortController();
    const abortOnDisconnect = () => {
      if (!res.writableEnded && !ac.signal.aborted) ac.abort();
    };
    res.on('close', abortOnDisconnect);
    if (res.destroyed || req.socket?.destroyed) abortOnDisconnect();
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const writeEvent = (obj) => {
      if (res.writableEnded || res.destroyed) return;
      try { res.write(JSON.stringify(obj) + '\n'); } catch {}
    };
    try {
      const r = await translator.streamTranslateSegment({
        text: body?.text || '',
        contextZh: typeof body?.contextZh === 'string' ? body.contextZh : '',
        sessionId: typeof body?.sessionId === 'string' ? body.sessionId : '',
        signal: ac.signal,
        onDelta: (delta) => writeEvent({ delta }),
      });
      writeEvent({ done: true, ...r });
    } catch (e) {
      writeEvent({ done: true, ok: false, error: e.message });
    } finally {
      if (!res.writableEnded) res.end();
    }
    return;
  }

  if (pathname === '/api/translate/cache-put' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const r = translator.saveFinalizedTranslation({
        kind: body?.kind || 'think',
        text: body?.text || '',
        translation: body?.translation || '',
        latencyMs: Number(body?.latencyMs || 0),
        sessionId: typeof body?.sessionId === 'string' ? body.sessionId : '',
        broadcastOnDone: false,
      });
      return sendJson(res, 200, r);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (pathname === '/api/compact/config') {
    if (req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const saved = saveCompactConfig(body);
        return sendJson(res, 200, { ok: true, config: saved });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message });
      }
    }
    return sendJson(res, 200, { ok: true, config: compactConfig });
  }

  if (pathname === '/api/notify/config') {
    if (req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const saved = saveNotifyConfig(body);
        return sendJson(res, 200, { ok: true, config: saved, termuxNotifyAvailable });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message });
      }
    }
    return sendJson(res, 200, { ok: true, config: notifyConfig, termuxNotifyAvailable });
  }

  if (pathname === '/api/notify/test' && req.method === 'POST') {
    let body = {};
    try { body = await readJsonBody(req); } catch {}
    const sid = typeof body.sessionId === 'string' ? body.sessionId : '';
    const r = await sendAndroidNotification({
      id: 'agy-test',
      title: 'Antigravity · 测试通知',
      content: '后台保活与 Android 通知链路正常，点按可返回工作台',
      sessionId: sid,
      priority: 'high',
      force: true,
    });
    return sendJson(res, r.ok ? 200 : 500, r);
  }

  if (pathname === '/api/notify/ack' && req.method === 'POST') {
    let body = {};
    try { body = await readJsonBody(req); } catch {}
    if (typeof body.sessionId === 'string' && body.sessionId) {
      dismissAndroidNotification(body.sessionId);
    }
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/quota') {
    const force = urlObj.searchParams.get('force') === '1';
    const data = await fetchQuotaSnapshot(force);
    return sendJson(res, 200, data);
  }

  if (pathname === '/api/server/restart' && req.method === 'POST') {
    let body = {};
    try { body = await readJsonBody(req); } catch {}
    const force = Boolean(body?.force);
    let activeTurns = 0;
    for (const t of sessionTurns.values()) {
      if (t.busy) activeTurns++;
    }
    const dbSnap = refreshDbRunningSnapshot(false);
    let bgTasks = 0;
    for (const w of transcriptWatchers.values()) bgTasks += w.openTasks.size;
    const busyTotal = activeTurns + bgTasks + dbSnap.set.size;
    if (busyTotal > 0 && !force) {
      return sendJson(res, 409, { ok: false, busyTotal, error: `仍有 ${busyTotal} 个进行中任务，请先等待完成或确认强制重启` });
    }
    const restartScript = path.join(HOME, 'bin/agy-acp-ui');
    if (!fs.existsSync(restartScript)) {
      return sendJson(res, 404, { ok: false, error: '未找到 ~/bin/agy-acp-ui 重启脚本' });
    }
    sendJson(res, 200, { ok: true, message: '正在重启 ACP 桥接服务…' });
    setTimeout(() => {
      try {
        const child = spawn('setsid', [restartScript, '--restart'], {
          detached: true,
          stdio: 'ignore',
          env: { ...process.env, AGY_ACP_NO_OPEN: '1' },
        });
        child.unref();
      } catch (e) {
        log('触发重启失败:', e.message);
      }
    }, 150);
    return;
  }

  if (pathname === '/api/workspace/check') {
    const raw = (urlObj.searchParams.get('path') || '').trim();
    const resolved = path.resolve(raw.replace(/^~(?=\/|$)/, HOME));
    if (!raw || !isAllowedDir(resolved)) {
      return sendJson(res, 400, { ok: false, error: '路径必须在 ~ 或共享存储目录下' });
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      return sendJson(res, 404, { ok: false, error: '目录不存在：' + resolved });
    }
    return sendJson(res, 200, { ok: true, path: resolved });
  }

  if (pathname === '/api/sessions') {
    return sendJson(res, 200, getAllSessionsFromDb());
  }

  if (pathname === '/api/session/turn') {
    const sid = urlObj.searchParams.get('sessionId') || '';
    const afterSeq = Number(urlObj.searchParams.get('afterSeq') ?? urlObj.searchParams.get('since') ?? 0) || 0;
    const t = sessionTurns.get(sid);
    const bg = sid ? getSessionBgState(sid, true) : { bgWaiting: false, bgRunning: false, reactiveActive: false, bgTaskCount: 0, tasks: [], dbRunning: false };
    const agyPid = agy?.pid || null;
    const sessionKnown = Boolean(sid && acpKnownSessions.has(sid));
    if (!t) {
      return sendJson(res, 200, {
        ok: true,
        found: Boolean(bg.bgWaiting || bg.bgRunning),
        agyPid,
        sessionKnown,
        turnId: '',
        busy: Boolean(bg.bgRunning),
        promptBusy: false,
        bgWaiting: bg.bgWaiting,
        bgRunning: bg.bgRunning,
        reactiveActive: bg.reactiveActive,
        dbRunning: bg.dbRunning,
        bgTaskCount: bg.bgTaskCount,
        bgTasks: bg.tasks,
        lastReactiveAt: 0,
        seq: 0,
        minSeq: 1,
        afterSeq,
        truncated: false,
        updates: [],
      });
    }
    const minSeq = t.minSeq || 1;
    const truncated = afterSeq > 0 && minSeq > afterSeq + 1;
    const updates = t.updates.filter((u) => u.seq > afterSeq);
    return sendJson(res, 200, {
      ok: true,
      found: true,
      agyPid,
      sessionKnown,
      turnId: t.turnId || '',
      busy: Boolean(t.busy || bg.bgRunning),
      promptBusy: Boolean(t.busy),
      bgWaiting: bg.bgWaiting,
      bgRunning: bg.bgRunning,
      reactiveActive: bg.reactiveActive,
      dbRunning: bg.dbRunning,
      bgTaskCount: bg.bgTaskCount,
      bgTasks: bg.tasks,
      startedAt: t.startedAt,
      completedAt: t.completedAt,
      lastReactiveAt: t.lastReactiveAt || 0,
      lastReplyPreview: t.lastReplyPreview || '',
      error: t.error,
      seq: t.seq,
      minSeq,
      afterSeq,
      truncated,
      updates,
    });
  }

  if (pathname === '/api/session/usage') {
    const sid = urlObj.searchParams.get('sessionId') || '';
    return sendJson(res, 200, readSessionUsage(sid));
  }

  if (pathname === '/api/workspace/env') {
    const cwd = urlObj.searchParams.get('cwd') || DEFAULT_WORKSPACE;
    const sessionId = urlObj.searchParams.get('sessionId') || '';
    const data = await getWorkspaceEnv(cwd, sessionId);
    return sendJson(res, 200, data);
  }

  if (pathname === '/api/workspace/files') {
    const cwd = urlObj.searchParams.get('cwd') || DEFAULT_WORKSPACE;
    const q = urlObj.searchParams.get('q') || '';
    return sendJson(res, 200, listWorkspaceFiles(cwd, q));
  }

  if (pathname === '/api/workspace/diff') {
    const cwd = urlObj.searchParams.get('cwd') || DEFAULT_WORKSPACE;
    const file = urlObj.searchParams.get('file') || '';
    if (!isAllowedDir(cwd) || !fs.existsSync(path.join(cwd, '.git'))) {
      return sendJson(res, 404, { ok: false, error: '当前目录不是 Git 仓库' });
    }
    const gitArgs = ['-C', path.resolve(cwd), 'diff', 'HEAD'];
    if (file && !file.includes('..') && !path.isAbsolute(file)) gitArgs.push('--', file);
    return execFile('git', gitArgs, { timeout: 2500, maxBuffer: 256 * 1024 }, (err, stdout) => {
      let diff = String(stdout || '');
      if (!diff && file && !file.includes('..') && !path.isAbsolute(file)) {
        // 兼容尚未 git add 的新文件
        const target = path.resolve(cwd, file);
        if (target.startsWith(path.resolve(cwd) + path.sep) && fs.existsSync(target) && fs.statSync(target).isFile()) {
          if (fs.statSync(target).size > MAX_TEXT_READ_BYTES) {
            return sendJson(res, 413, { ok: false, error: '文件过大，请用原文件打开' });
          }
          const content = fs.readFileSync(target, 'utf8').slice(0, 80000);
          diff = '--- /dev/null\n+++ b/' + file + '\n@@ -0,0 +1 @@\n' +
            content.split('\n').map((l) => '+' + l).join('\n');
        }
      }
      sendJson(res, 200, { ok: true, file, diff: diff.slice(0, 120000) });
    });
  }

  if (pathname === '/api/workspace/read') {
    const targetRaw = urlObj.searchParams.get('path') || '';
    const check = resolveSafeWorkspacePath(targetRaw, {
      allowDir: false,
      rawHint: urlObj.searchParams.get('raw') || '',
      fromPath: urlObj.searchParams.get('from') || '',
      cwd: urlObj.searchParams.get('cwd') || '',
    });
    if (!check.ok) {
      return sendJson(res, check.status, { ok: false, error: check.error });
    }
    const ext = path.extname(check.resolved).toLowerCase();
    const wantText = urlObj.searchParams.get('rawText') === '1';
    if (IMAGE_EXTS.has(ext) && !(ext === '.svg' && wantText)) {
      return sendJson(res, 200, {
        ok: true,
        path: check.resolved,
        isImage: true,
        mime: MIME[ext] || 'image/png',
        size: check.stat.size,
        rawUrl: `/api/workspace/raw?path=${encodeURIComponent(check.resolved)}`,
      });
    }
    if (check.stat.size > MAX_TEXT_READ_BYTES) {
      return sendJson(res, 413, { ok: false, error: '文件过大，请用原文件打开' });
    }
    const content = fs.readFileSync(check.resolved, 'utf8').slice(0, 120000);
    return sendJson(res, 200, { ok: true, path: check.resolved, size: check.stat.size, content });
  }

  if (pathname === '/api/workspace/raw') {
    const targetRaw = urlObj.searchParams.get('path') || '';
    const download = urlObj.searchParams.get('download') === '1';
    const check = resolveSafeWorkspacePath(targetRaw, {
      allowDir: false,
      rawHint: urlObj.searchParams.get('raw') || '',
      fromPath: urlObj.searchParams.get('from') || '',
      cwd: urlObj.searchParams.get('cwd') || '',
    });
    if (!check.ok) {
      return sendJson(res, check.status, { ok: false, error: check.error });
    }
    return streamRawFile(res, check.resolved, check.stat, download);
  }

  if (pathname === '/api/workspace/open-external' && req.method === 'POST') {
    let body = {};
    try { body = await readJsonBody(req); } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
    const mode = ['mt', 'mt-dir', 'system', 'chooser', 'share'].includes(body?.mode) ? body.mode : 'mt';
    let resolved = '';
    let isDir = false;
    if (body?.sessionId && body?.artifactFile) {
      const check = resolveSafeArtifactPath(body.sessionId, body.artifactFile);
      if (!check.ok) return sendJson(res, check.status, { ok: false, error: check.error });
      resolved = check.resolved;
      isDir = false;
    } else {
      const check = resolveSafeWorkspacePath(body?.path || '', { allowDir: true });
      if (!check.ok) return sendJson(res, check.status, { ok: false, error: check.error });
      resolved = check.resolved;
      isDir = check.isDir;
    }
    const result = await openPathExternally(resolved, isDir, mode);
    return sendJson(res, result.ok ? 200 : 500, result);
  }

  if (pathname === '/api/artifact') {
    const sid = urlObj.searchParams.get('sessionId') || '';
    const file = urlObj.searchParams.get('file') || '';
    const check = resolveSafeArtifactPath(sid, file);
    if (!check.ok) {
      return sendJson(res, check.status, { ok: false, error: check.error });
    }
    const ext = path.extname(check.resolved).toLowerCase();
    const wantText = urlObj.searchParams.get('rawText') === '1';
    if (IMAGE_EXTS.has(ext) && !(ext === '.svg' && wantText)) {
      return sendJson(res, 200, {
        ok: true,
        file,
        path: check.resolved,
        isImage: true,
        mime: MIME[ext] || 'image/png',
        size: check.stat.size,
        rawUrl: `/api/artifact/raw?sessionId=${encodeURIComponent(sid)}&file=${encodeURIComponent(file)}`,
      });
    }
    if (check.stat.size > MAX_TEXT_READ_BYTES) {
      return sendJson(res, 413, { ok: false, error: '文件过大，请用原文件打开' });
    }
    const content = fs.readFileSync(check.resolved, 'utf8').slice(0, 120000);
    return sendJson(res, 200, { ok: true, file, path: check.resolved, size: check.stat.size, content });
  }

  if (pathname === '/api/artifact/raw') {
    const sid = urlObj.searchParams.get('sessionId') || '';
    const file = urlObj.searchParams.get('file') || '';
    const download = urlObj.searchParams.get('download') === '1';
    const check = resolveSafeArtifactPath(sid, file);
    if (!check.ok) {
      return sendJson(res, check.status, { ok: false, error: check.error });
    }
    return streamRawFile(res, check.resolved, check.stat, download);
  }

  // 静态页
  let rel = pathname;
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.join(WEB_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(WEB_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }
  const ext = path.extname(file).toLowerCase();
  const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
  if (ext === '.html' || ext === '.js' || ext === '.css' || rel === '/sw.js') {
    headers['Cache-Control'] = 'no-cache';
  }
  res.writeHead(200, headers);
  const stream = fs.createReadStream(file);
  stream.on('error', () => { try { res.destroy(); } catch {} });
  stream.pipe(res);
}

const httpServer = http.createServer((req, res) => {
  handleHttpRequest(req, res).catch((e) => {
    log('HTTP 请求处理异常:', e && e.stack ? e.stack : e);
    try {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: '服务端内部错误' });
      else res.destroy();
    } catch {}
  });
});

function attachWsHandlers(ws, label) {
  ws.missedPongs = 0;
  ws.lastSeenAt = Date.now();
  ws.clientVisible = true;
  ws.activeSessionId = '';
  ws.on('pong', () => { ws.missedPongs = 0; ws.lastSeenAt = Date.now(); });
  clients.add(ws);
  log(label + '，当前 ' + clients.size + ' 个');
  ws._msgChain = Promise.resolve();
  ws.on('message', (data) => {
    ws.missedPongs = 0;
    ws.lastSeenAt = Date.now();
    const text = data.toString('utf8').trim();
    if (!text) return;
    ws._msgChain = ws._msgChain.then(async () => {
      for (const line of splitJsonLines(text)) {
        let msgObj = null;
        try { msgObj = JSON.parse(line); } catch {}
        const method = msgObj && typeof msgObj.method === 'string' ? msgObj.method : '';
        const targetSid = msgObj?.params?.sessionId ? String(msgObj.params.sessionId) : '';
        // agy 不可写时直接回错误，绝不能先登记 busy/pendingPrompts（否则前端永久卡在“输入中”）
        const localOnlyMethod = method === 'agy/ping' || method === 'agy/client_state'
          || method === 'agy/queue_compact' || method === 'agy/cancel_queued_compact';
        if (!localOnlyMethod && (!agy || !agy.stdin || !agy.stdin.writable)) {
          if (msgObj && msgObj.id != null && ws.readyState === 1) {
            ws.send(JSON.stringify({ jsonrpc: '2.0', id: msgObj.id, error: { code: -32000, message: 'agy 未运行，请稍后重试' } }));
          }
          log('agy 未运行，已拒绝一条请求');
          continue;
        }
        // 目标会话尚未在当前 agy acp 进程加载时，桥接层先静默 session/load 再转发请求，彻底消除 Session not found
        if (method === 'session/load' && targetSid && internalLoadingSessions.has(targetSid)) {
          try { await internalLoadingSessions.get(targetSid).promise; } catch {}
        } else if (
          targetSid &&
          !acpKnownSessions.has(targetSid) &&
          (method === 'session/prompt' || method === 'session/set_config_option' || method === 'session/set_mode')
        ) {
          try {
            await ensureBridgeSessionLoaded(targetSid);
          } catch (loadErr) {
            log('自动恢复会话失败:', loadErr.message);
            if (msgObj && msgObj.id != null && ws.readyState === 1) {
              ws.send(JSON.stringify({ jsonrpc: '2.0', id: msgObj.id, error: { code: -32000, message: '恢复会话失败: ' + loadErr.message } }));
            }
            continue;
          }
        }
        const info = recordIncomingLine(line, ws);
        if (!info.forward) {
          if (!info.silent && ws.readyState === 1) {
            ws.send(JSON.stringify({ jsonrpc: '2.0', id: info.pingId, method: 'agy/pong' }));
          }
          continue;
        }
        try {
          agy.stdin.write(line + '\n');
        } catch (e) {
          log('写入 agy stdin 失败:', e.message);
          if (msgObj && msgObj.id != null) {
            const sid = pendingPrompts.get(msgObj.id);
            if (sid) {
              pendingPrompts.delete(msgObj.id);
              const t = sessionTurns.get(sid);
              if (t) {
                if (t.activePromptIds) t.activePromptIds.delete(msgObj.id);
                if (!t.activePromptIds || t.activePromptIds.size === 0) {
                  t.busy = false;
                  t.completedAt = Date.now();
                  t.error = '写入 agy 失败：' + e.message;
                }
              }
            }
            if (ws.readyState === 1) {
              ws.send(JSON.stringify({ jsonrpc: '2.0', id: msgObj.id, error: { code: -32000, message: '写入 agy 失败，请稍后重试' } }));
            }
          }
        }
      }
    }).catch((err) => {
      log('处理 WS 消息异常:', err?.message || err);
    });
  });
  ws.on('close', () => { clients.delete(ws); log('客户端断开，当前 ' + clients.size + ' 个'); });
  ws.on('error', () => clients.delete(ws));
}

const wss = new WebSocketServer({
  server: httpServer,
  path: '/acp',
  verifyClient: (info, cb) => {
    if (isTrustedWsRequest(info.req, WS_PORT)) return cb(true);
    log('拒绝非本地来源 WS 握手: origin=' + String(info.req.headers.origin || '') + ' host=' + String(info.req.headers.host || ''));
    cb(false, 403, 'Forbidden');
  },
});
wss.on('connection', (ws) => attachWsHandlers(ws, '客户端接入'));

function splitJsonLines(text) {
  try {
    const v = JSON.parse(text);
    if (Array.isArray(v)) return v.map((x) => JSON.stringify(x));
    return [text];
  } catch {
    return text.split('\n').map((s) => s.trim()).filter(Boolean);
  }
}

httpServer.listen(WEB_PORT, '127.0.0.1', () => log('静态页 http://127.0.0.1:' + WEB_PORT + '/'));

const wsHttp = http.createServer((req, res) => {
  if (req.url === '/health') {
    return sendJson(res, 200, { ok: true, clients: clients.size, agy: !!agy });
  }
  res.writeHead(426, { 'Content-Type': 'text/plain' });
  res.end('upgrade required');
});
const wss2 = new WebSocketServer({
  server: wsHttp,
  verifyClient: (info, cb) => {
    if (isTrustedWsRequest(info.req, WS_PORT)) return cb(true);
    log('拒绝非本地来源 WS 握手(WS 端口): origin=' + String(info.req.headers.origin || '') + ' host=' + String(info.req.headers.host || ''));
    cb(false, 403, 'Forbidden');
  },
});
wss2.on('connection', (ws) => attachWsHandlers(ws, '客户端接入(WS 端口)'));
wsHttp.listen(WS_PORT, '127.0.0.1', () => log('ACP WebSocket ws://127.0.0.1:' + WS_PORT));

// 心跳保活，容忍 Android 切后台长时冻结（连续 20 次即 600 秒无响应再清理僵尸 WS，减少切回频繁重连）
setInterval(() => {
  for (const c of clients) {
    if ((c.missedPongs || 0) >= 20) {
      try { c.terminate(); } catch {}
      clients.delete(c);
      continue;
    }
    c.missedPongs = (c.missedPongs || 0) + 1;
    try { c.ping(); } catch {}
  }
}, 30000);

function gracefulShutdown() {
  try { translator.close(); } catch {}
  try { httpServer.close(); } catch {}
  try { wsHttp.close(); } catch {}
  if (agy) {
    try { agy.kill('SIGTERM'); } catch {}
  }
  process.exit(0);
}
process.on('unhandledRejection', (reason) => {
  log('未处理的 Promise 拒绝（已忽略，进程继续）:', reason && reason.stack ? reason.stack : reason);
});
process.on('uncaughtException', (err) => {
  log('未捕获异常（已忽略，进程继续）:', err && err.stack ? err.stack : err);
});
process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);
