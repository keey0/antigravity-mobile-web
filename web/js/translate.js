import { settings, state } from "./state.js";

// ============================================================================
// 1. Hashing & Text Normalization Helpers
// ============================================================================
const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const H256_INIT = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const utf8Enc = new TextEncoder();

export function sha256Hex32(str) {
  const bytes = utf8Enc.encode(str);
  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  const H = H256_INIT.slice();
  const W = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));

  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K256[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  let out = "";
  for (let i = 0; i < 4; i++) out += H[i].toString(16).padStart(8, "0");
  return out;
}

export function normalizeThinkText(raw) {
  return String(raw == null ? "" : raw)
    .replace(/<signature>[\s\S]*?(?:<\/signature>|$)/g, "")
    .replace(/\r\n/g, "\n")
    .trim();
}

export function normalizeToolText(raw) {
  return String(raw == null ? "" : raw)
    .replace(/\r\n/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function firstCleanLine(text, maxLen = 72) {
  const cleaned = String(text || "")
    .replace(/\*\*/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[-*+]\s+/gm, "");
  const line = cleaned.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || "";
  return line.length > maxLen ? line.slice(0, maxLen - 1) + "…" : line;
}

export function computeTranslateKey(kind, normalizedText) {
  const k = kind === "tool" ? "tool" : "think";
  return sha256Hex32(`${k}\0${normalizedText}`);
}

export function needsThinkTranslation(normalizedText) {
  const s = String(normalizedText || "").trim();
  if (!s) return false;
  const asciiWords = s.match(/[A-Za-z]{2,}/g) || [];
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  if (asciiWords.length < (cjk > 0 ? 3 : 2)) return false;
  const latinChars = asciiWords.join("").length;
  if (cjk >= 10 && cjk / Math.max(1, cjk + latinChars) > 0.42) return false;
  return true;
}

export function needsToolTranslation(normalizedText) {
  const s = normalizedText;
  if (!s || s.length > 300) return false;
  if (/[\u4e00-\u9fff]/.test(s)) return false;
  if (/^(?:\/|~\/|\.\.?\/|https?:\/\/)/.test(s)) return false;
  if (/[|&;$`<>]/.test(s)) return false;
  if (!/[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(s)) return false;
  return true;
}

export function splitThoughtDisplayParts(text) {
  if (!text) return [];
  const chunks = String(text).split(/(··· [^\n]{2,56} ···)/g);
  const out = [];
  for (const ch of chunks) {
    if (!ch) continue;
    out.push({
      text: ch,
      isSkip: /^··· [^\n]{2,56} ···$/.test(ch),
    });
  }
  return out;
}

// ============================================================================
// 2. Visibility & Lifecycle Management
// ============================================================================
export function isPageVisible() {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

let hiddenCycles = 0;
let foregroundEpoch = 0;
let lastHiddenAt = isPageVisible() ? 0 : Date.now();
let lastVisibleAt = isPageVisible() ? Date.now() : 0;
let wakeSyncPending = false;
let wakeSyncTimer = 0;
const activeControllers = new Set();

export function hasCrossedBackground() {
  return hiddenCycles > 0;
}

export function getForegroundEpoch() {
  return foregroundEpoch;
}

export function getLastHiddenAt() {
  return lastHiddenAt;
}

export function isWakeSyncPending() {
  return wakeSyncPending;
}

export function beginWakeSyncWait(maxWaitMs = 1800) {
  if (!isPageVisible()) return;
  wakeSyncPending = true;
  if (wakeSyncTimer) clearTimeout(wakeSyncTimer);
  wakeSyncTimer = setTimeout(() => {
    wakeSyncTimer = 0;
    if (wakeSyncPending) {
      wakeSyncPending = false;
      resumeTranslationsFromForeground();
    }
  }, Math.max(200, Math.round(maxWaitMs)));
}

export function finishWakeSync() {
  if (wakeSyncTimer) {
    clearTimeout(wakeSyncTimer);
    wakeSyncTimer = 0;
  }
  const wasPending = wakeSyncPending;
  wakeSyncPending = false;
  if (wasPending && isPageVisible()) {
    resumeTranslationsFromForeground();
  }
}

// ============================================================================
// 3. Batch Tool Translation & Memory Cache
// ============================================================================
const cache = new Map();
const MAX_MEM_CACHE = 800;
const pendingKeys = new Set();
const failedCooldown = new Map();
const listeners = new Set();
const queuedItems = new Map();
let flushTimer = 0;
let backendUnavailable = false;
let backendApiKeyMissing = false;
let streamEndpointUnsupported = false;
let globalRateLimitUntil = 0;
let activeLiveCount = 0;

export function isTranslateBackendUnavailable() {
  return backendUnavailable || backendApiKeyMissing;
}

export function resetTranslateBackendFlag() {
  backendUnavailable = false;
  backendApiKeyMissing = false;
  streamEndpointUnsupported = false;
  failedCooldown.clear();
}

export function onTranslationsUpdated(fn) {
  if (typeof fn === "function") listeners.add(fn);
  return () => listeners.delete(fn);
}

function emitUpdate(updatedKeys) {
  if (!updatedKeys || updatedKeys.length === 0) return;
  const set = new Set(updatedKeys);
  listeners.forEach((fn) => {
    try { fn(set); } catch {}
  });
}

function storeEntry(key, entry) {
  if (!key || !entry) return;
  failedCooldown.delete(key);
  cache.delete(key);
  cache.set(key, entry);
  if (cache.size > MAX_MEM_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
}

export function getCachedTranslation(key) {
  return key ? (cache.get(key) || null) : null;
}

export function isKeyPendingTranslation(key) {
  return Boolean(key && (pendingKeys.has(key) || queuedItems.has(key)));
}

export function handleTranslationPush(params) {
  if (!params || !params.key) return;
  const key = String(params.key);
  if (params.live) return;
  pendingKeys.delete(key);
  if (params.failed) {
    failedCooldown.set(key, Date.now() + 18000);
    emitUpdate([key]);
    return;
  }
  const tr = String(params.translation || params.summary || "").trim();
  const kind = params.kind === "tool" ? "tool" : "think";
  if (!tr) {
    emitUpdate([key]);
    return;
  }
  const prev = cache.get(key);
  if (prev && !prev.failed && prev.translation === tr) {
    return;
  }
  storeEntry(key, {
    key,
    kind,
    summary: kind === "tool" ? String(params.summary || tr).trim() : firstCleanLine(tr, 72),
    translation: tr,
    latencyMs: Number(params.latencyMs || 0),
    cached: Boolean(params.cached),
    failed: false,
  });
  emitUpdate([key]);
}

function scheduleBatchFlush() {
  if (flushTimer || !isPageVisible()) return;
  flushTimer = setTimeout(flushBatchQueue, 60);
}

async function flushBatchQueue() {
  flushTimer = 0;
  if (!isPageVisible() || queuedItems.size === 0 || settings.translateThinking === false || backendUnavailable || backendApiKeyMissing) {
    queuedItems.clear();
    return;
  }
  const sorted = Array.from(queuedItems.values())
    .sort((a, b) => (b.priority || 0) - (a.priority || 0))
    .slice(0, 24);
  sorted.forEach((it) => {
    queuedItems.delete(it.key);
    pendingKeys.add(it.key);
  });
  if (queuedItems.size > 0) scheduleBatchFlush();

  try {
    const resp = await fetch("/api/translate/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: state.sessionId || "",
        items: sorted.map((it) => ({ kind: it.kind, text: it.text, priority: it.priority })),
      }),
    });
    if (resp.status === 404) {
      backendUnavailable = true;
      sorted.forEach((it) => pendingKeys.delete(it.key));
      emitUpdate(sorted.map((it) => it.key));
      return;
    }
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    const data = await resp.json();
    if (data?.available === false) {
      backendApiKeyMissing = true;
      sorted.forEach((it) => pendingKeys.delete(it.key));
      emitUpdate(sorted.map((it) => it.key));
      return;
    }
    const updated = [];
    const hitSet = new Set();
    (data?.hits || []).forEach((h) => {
      if (!h?.key) return;
      hitSet.add(h.key);
      pendingKeys.delete(h.key);
      const tr = String(h.translation || h.summary || "").trim();
      const kind = h.kind === "tool" ? "tool" : "think";
      storeEntry(h.key, {
        key: h.key,
        kind,
        summary: kind === "tool" ? String(h.summary || tr).trim() : firstCleanLine(tr, 72),
        translation: tr,
        latencyMs: Number(h.latencyMs || 0),
        cached: Boolean(h.cached),
        failed: false,
      });
      updated.push(h.key);
    });
    const pendSet = new Set(data?.pendingKeys || []);
    sorted.forEach((it) => {
      if (!hitSet.has(it.key) && !pendSet.has(it.key)) pendingKeys.delete(it.key);
    });
    if (updated.length) emitUpdate(updated);
    if (pendSet.size > 0) {
      const watchKeys = Array.from(pendSet);
      setTimeout(() => {
        const expired = [];
        watchKeys.forEach((k) => {
          if (pendingKeys.has(k)) {
            pendingKeys.delete(k);
            failedCooldown.set(k, Date.now() + 15000);
            expired.push(k);
          }
        });
        if (expired.length) emitUpdate(expired);
      }, 60000);
    }
  } catch {
    const now = Date.now();
    sorted.forEach((it) => {
      pendingKeys.delete(it.key);
      failedCooldown.set(it.key, now + 15000);
    });
    emitUpdate(sorted.map((it) => it.key));
  }
}

export function requestTranslation(kind, rawText, priority = 20, force = false) {
  if (settings.translateThinking === false || backendUnavailable || backendApiKeyMissing) return null;
  if (kind === "tool" && settings.translateTools === false) return null;
  const norm = kind === "tool" ? normalizeToolText(rawText) : normalizeThinkText(rawText);
  if (!norm) return null;
  const needs = kind === "tool" ? needsToolTranslation(norm) : needsThinkTranslation(norm);
  if (!needs) return null;

  const key = computeTranslateKey(kind, norm);
  const hit = cache.get(key);
  if (hit) return { key, hit };
  if (!isPageVisible()) return { key, hit: null };

  const coolUntil = failedCooldown.get(key) || 0;
  if (!force && coolUntil > Date.now()) return { key, hit: null };
  if (force) failedCooldown.delete(key);

  if (!pendingKeys.has(key)) {
    const prev = queuedItems.get(key);
    if (!prev || priority > (prev.priority || 0)) {
      queuedItems.set(key, { key, kind, text: norm, priority });
      scheduleBatchFlush();
    }
  }
  return { key, hit: null };
}

// ============================================================================
// 4. Append-Only Step Selector (隔步抽样：入场前决定，已上屏永不消失)
// ============================================================================
export function isStepCheckpoint(idx) {
  if (idx === 0 || idx === 3 || idx === 7 || idx === 12) return true;
  return idx > 12 && (idx - 12) % 8 === 0;
}

/**
 * 严格只增不减的隔步抽样器：
 * - 运行中（busy=true）：仅固定里程碑（0, 3, 7, 12, 20, 28...）与已锁定的旧步骤入场，
 *   非里程碑步骤直接计入末尾「已隔步略过 N 步思考」，绝不先闪现再被踢掉。
 * - 回合结束（busy=false）：将最后一步纳入收尾（若尚未入场）并加入 lockedSet，
 *   后续即使回合恢复运行，已展示的步骤也绝不再消失。
 */
export function selectGroupReasoningSteps(steps, { showAll = false, busy = false, lockedSet = null, getKey = null } = {}) {
  const n = steps.length;
  if (n === 0) return { entries: [], skippedCount: 0 };

  const keyOf = (item, idx) => (typeof getKey === "function" ? getKey(item, idx) : item?.part || item);
  const markLocked = (item, idx) => {
    if (lockedSet) lockedSet.add(keyOf(item, idx));
  };
  const isLocked = (item, idx) => Boolean(lockedSet && lockedSet.has(keyOf(item, idx)));

  if (showAll) {
    return {
      entries: steps.map((item, index) => {
        markLocked(item, index);
        return { kind: "step", item, index, isCheckpoint: true, isLatest: index === n - 1 };
      }),
      skippedCount: 0,
    };
  }

  const kept = new Set();
  for (let i = 0; i < n; i++) {
    if (isStepCheckpoint(i) || isLocked(steps[i], i)) {
      kept.add(i);
    }
  }
  if (!busy) {
    kept.add(n - 1);
  }

  const sorted = Array.from(kept).sort((a, b) => a - b);
  const entries = [];
  let prevIdx = -1;
  let skippedTotal = 0;

  for (const idx of sorted) {
    if (prevIdx >= 0 && idx - prevIdx > 1) {
      const count = idx - prevIdx - 1;
      skippedTotal += count;
      entries.push({ kind: "skip", count, afterIdx: prevIdx });
    }
    markLocked(steps[idx], idx);
    entries.push({
      kind: "step",
      item: steps[idx],
      index: idx,
      isCheckpoint: true,
      isLatest: idx === n - 1,
    });
    prevIdx = idx;
  }

  if (prevIdx >= 0 && prevIdx < n - 1) {
    const trailingSkip = n - 1 - prevIdx;
    skippedTotal += trailingSkip;
    entries.push({ kind: "skip", count: trailingSkip, afterIdx: prevIdx, trailing: true });
  }

  return { entries, skippedCount: skippedTotal };
}

// ============================================================================
// 5. Paragraph Parsing & Append-Only Sampling Core
// ============================================================================
const FIRST_BEAT_MIN_CHARS = 70;
const FIRST_BEAT_FORCE_CHARS = 130;
const LIVE_PARAS_STEP = 4;
const LIVE_MIN_PACING_MS = 8000;
// 积压超过这个字数就无视 8s 节拍、连续追最新内容（从后台回来或模型高速思考时）
const CATCHUP_BACKLOG_CHARS = 700;
const LIVE_TIME_FALLBACK_MS = 10000;
const LIVE_UNBROKEN_MIN_CHARS = 260;
const SAMPLE_CHUNK_MAX_CHARS = 400;
const COMPACT_CHUNK_MAX_CHARS = 340;
const TAIL_MIN_CHARS = 56;
const DIRECT_MAX_PARAS = 2;
const DIRECT_MAX_CHARS = 450;
const HISTORY_MAX_SAMPLES = 4;
const COMPACT_MAX_SAMPLES = 2;
const HISTORY_CHUNK_SIZE = 1600;
const MAX_HISTORY_CONCURRENCY = 2;

function isRealParagraph(t) {
  const s = String(t || "").trim();
  if (s.length < 18) return false;
  if (/^#{1,6}\s+\S/.test(s) && s.length < 64 && !s.includes("\n")) return false;
  return true;
}

function extractParagraphSpans(text, fromOffset = 0) {
  const completed = [];
  let trailing = null;
  const sub = text.slice(fromOffset);
  if (!sub.trim()) return { completed, trailing };

  const re = /\n{2,}/g;
  let pos = 0;
  let m;
  while ((m = re.exec(sub)) !== null) {
    const raw = sub.slice(pos, m.index);
    const trimmed = raw.trim();
    if (trimmed) {
      const lead = raw.indexOf(trimmed);
      const start = fromOffset + pos + lead;
      const end = fromOffset + m.index + m[0].length;
      if (isRealParagraph(trimmed)) completed.push({ text: trimmed, start, end });
    }
    pos = m.index + m[0].length;
  }
  const remRaw = sub.slice(pos);
  const remTrim = remRaw.trim();
  if (remTrim) {
    const lead = remRaw.indexOf(remTrim);
    trailing = { text: remTrim, start: fromOffset + pos + lead, end: text.length };
  }
  return { completed, trailing };
}

function isInsideOldParagraph(norm, cursor) {
  if (cursor <= 0 || cursor >= norm.length) return false;
  if (/\n{2,}$/.test(norm.slice(0, cursor))) return false;
  if (/^\s*\n{2,}/.test(norm.slice(cursor))) return false;
  return true;
}

function findCleanCut(rawSlice, maxChars) {
  const head = rawSlice.slice(0, Math.min(rawSlice.length, maxChars));
  const minAccept = Math.min(60, Math.floor(head.length * 0.4));
  const pIdx = head.lastIndexOf("\n\n");
  if (pIdx >= minAccept) return pIdx + 2;
  const lIdx = head.lastIndexOf("\n");
  if (lIdx >= minAccept) return lIdx + 1;
  const sents = [...head.matchAll(/[.!?。！？](?=\s|$)/g)];
  for (let i = sents.length - 1; i >= 0; i--) {
    if ((sents[i].index ?? 0) >= minAccept) return sents[i].index + 1;
  }
  const sp = head.search(/\s+\S*$/);
  if (sp >= minAccept) return sp + 1;
  return head.length;
}

function findCleanStart(raw, approxStart) {
  if (approxStart <= 0) return 0;
  const minPos = Math.max(0, approxStart - 80);
  const maxPos = Math.min(raw.length, approxStart + 80);
  const win = raw.slice(minPos, maxPos);
  const m = win.match(/[.!?。！？\n]\s+/);
  if (m && m.index != null) return minPos + m.index + m[0].length;
  const sp = raw.indexOf(" ", approxStart);
  if (sp >= 0 && sp <= approxStart + 36) return sp + 1;
  return approxStart;
}

function formatPiece(text, clippedEnd) {
  const t = String(text || "").trim();
  if (!t) return "";
  if (!clippedEnd) return t;
  return t.replace(/[，,、；;：:\-–—]+$/, "").trimEnd() + "…";
}

function capTailSlice(text, maxChars = SAMPLE_CHUNK_MAX_CHARS) {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars + 60) {
    const cut = trimmed.length > maxChars ? findCleanCut(trimmed, maxChars) : trimmed.length;
    return { snippet: trimmed.slice(0, cut).trim(), clippedStart: false, clippedEnd: cut < trimmed.length };
  }
  const start = findCleanStart(trimmed, Math.max(0, trimmed.length - maxChars));
  const seg = trimmed.slice(start);
  const cut = seg.length > maxChars ? findCleanCut(seg, maxChars) : seg.length;
  return { snippet: seg.slice(0, cut).trim(), clippedStart: start > 0, clippedEnd: cut < seg.length };
}

function pickStaticIndices(total, maxCount) {
  const cap = total <= DIRECT_MAX_PARAS ? total : Math.min(maxCount, total <= 4 ? 2 : total <= 6 ? 3 : maxCount);
  if (total <= cap) return Array.from({ length: total }, (_, i) => i);
  const out = [0];
  const slots = cap - 2;
  for (let k = 1; k <= slots; k++) {
    const idx = Math.round((k * (total - 1)) / (slots + 1));
    if (idx > out[out.length - 1] && idx < total - 1) out.push(idx);
  }
  out.push(total - 1);
  return out;
}

function buildStaticSamples(norm, maxSamples, chunkMax) {
  const { completed, trailing } = extractParagraphSpans(norm, 0);
  let all = trailing ? [...completed, trailing] : completed;
  if (all.length <= 1) {
    const lines = norm.split(/\n+/).map((s) => s.trim()).filter(isRealParagraph);
    if (lines.length >= 4) all = lines.map((text) => ({ text }));
  }

  if (all.length <= DIRECT_MAX_PARAS && norm.length <= DIRECT_MAX_CHARS) {
    return { sampled: false, segments: [{ text: norm, gapBefore: "", clippedEnd: false }] };
  }

  if (all.length <= 1) {
    const headCut = findCleanCut(norm, Math.min(300, chunkMax));
    if (norm.length <= headCut + 140) {
      return { sampled: true, segments: [{ text: norm.slice(0, headCut).trim(), gapBefore: "", clippedEnd: true }] };
    }
    const tailStart = Math.max(headCut + 40, findCleanStart(norm, norm.length - Math.min(280, chunkMax)));
    return {
      sampled: true,
      segments: [
        { text: norm.slice(0, headCut).trim(), gapBefore: "", clippedEnd: true },
        { text: norm.slice(tailStart).trim(), gapBefore: "··· 已略过中段 ···", clippedEnd: false },
      ],
    };
  }

  const indices = pickStaticIndices(all.length, maxSamples);
  const segments = [];
  let prev = -1;
  let clippedAny = false;
  for (const idx of indices) {
    const p = all[idx].text;
    const clipped = p.length > chunkMax;
    const piece = clipped ? p.slice(0, findCleanCut(p, chunkMax)).trim() : p;
    if (clipped) clippedAny = true;
    const skip = prev >= 0 ? idx - prev - 1 : 0;
    segments.push({
      text: piece,
      gapBefore: skip > 0 ? `··· 已略过 ${skip} 段 ···` : "",
      clippedEnd: clipped,
    });
    prev = idx;
  }
  return { sampled: indices.length < all.length || clippedAny, segments };
}

function buildFullChunks(norm, chunkSize = HISTORY_CHUNK_SIZE) {
  if (norm.length <= chunkSize) return [norm];
  const chunks = [];
  let pos = 0;
  while (pos < norm.length) {
    if (norm.length - pos <= chunkSize) {
      const t = norm.slice(pos).trim();
      if (t) chunks.push(t);
      break;
    }
    const cut = findCleanCut(norm.slice(pos), chunkSize);
    const step = Math.max(200, cut);
    const t = norm.slice(pos, pos + step).trim();
    if (t) chunks.push(t);
    pos += step;
  }
  return chunks.length ? chunks : [norm];
}

function makeDigestKey(norm, compact = false) {
  const tag = compact ? "AGY_DIGEST_V5C" : "AGY_DIGEST_V5";
  return `[${tag} len=${norm.length}]\n${norm.slice(0, 120)}\n...\n${norm.slice(-120)}`;
}

// 兼容导出：用于静态原生中文一次性抽样（流式场景走控制器只增不减游标）
export function sampleNativeChinese(norm, _streaming = false, compact = false) {
  const res = buildStaticSamples(
    norm,
    compact ? COMPACT_MAX_SAMPLES : HISTORY_MAX_SAMPLES,
    compact ? COMPACT_CHUNK_MAX_CHARS : SAMPLE_CHUNK_MAX_CHARS,
  );
  const parts = [];
  for (const seg of res.segments) {
    if (seg.gapBefore) parts.push(seg.gapBefore);
    parts.push(formatPiece(seg.text, seg.clippedEnd));
  }
  return { text: parts.join("\n\n"), sampled: res.sampled };
}

function pickNextCursorSlice(norm, cursor, isLive, sinceStartMs, hasStartedOnce, forceLatest, chunkMax) {
  // 非流式收尾或增量补尾
  if (!isLive) {
    const rem = norm.slice(cursor).trim();
    const minTail = /[\u4e00-\u9fff]/.test(rem) ? 18 : TAIL_MIN_CHARS;
    if (rem.length < minTail) return { status: "done" };
    const inOld = isInsideOldParagraph(norm, cursor);
    const { completed, trailing } = extractParagraphSpans(norm, cursor);
    const all = trailing ? [...completed, trailing] : completed;
    if (!all.length) return { status: "done" };

    if (inOld && all.length === 1) {
      if (rem.length < 180) return { status: "done" };
      const sliced = capTailSlice(rem, chunkMax);
      return {
        status: "ready",
        snippet: sliced.snippet,
        nextCursor: norm.length,
        skipped: sliced.clippedStart || sliced.clippedEnd,
        gapBefore: sliced.clippedStart ? "··· 已略过中段 ···" : "",
        clippedEnd: sliced.clippedEnd,
      };
    }
    const fresh = inOld ? all.slice(1) : all;
    if (!fresh.length) return { status: "done" };
    const last = fresh[fresh.length - 1];
    const sliced = capTailSlice(last.text, chunkMax);
    const skippedParas = fresh.length - 1;
    const gapBefore = skippedParas > 0
      ? `··· ${forceLatest ? "后台已略过" : "已略过"} ${skippedParas} 段 ···`
      : (inOld || sliced.clippedStart ? "··· 已略过中间内容 ···" : "");
    return {
      status: "ready",
      snippet: sliced.snippet,
      nextCursor: norm.length,
      skipped: Boolean(gapBefore || sliced.clippedEnd),
      gapBefore,
      clippedEnd: sliced.clippedEnd,
    };
  }

  const gapTag = forceLatest ? "后台已略过" : "已略过";
  const backlog = norm.length - cursor;

  // 切回前台（forceLatest）或积压过多时无视节拍，直接追最新内容
  if (forceLatest || backlog >= CATCHUP_BACKLOG_CHARS) {
    const inOld = isInsideOldParagraph(norm, cursor);
    const { completed, trailing } = extractParagraphSpans(norm, cursor);
    const fresh = inOld ? completed.slice(1) : completed;
    if (trailing && trailing.text.length >= FIRST_BEAT_MIN_CHARS) {
      const sliced = capTailSlice(trailing.text, chunkMax);
      const gapBefore = fresh.length > 0
        ? `··· ${gapTag} ${fresh.length} 段，从最新处同步 ···`
        : (inOld || sliced.clippedStart ? `··· ${gapTag}前段，从最新处同步 ···` : "");
      return {
        status: "ready",
        snippet: sliced.snippet,
        nextCursor: norm.length,
        skipped: Boolean(gapBefore || sliced.clippedEnd),
        gapBefore,
        clippedEnd: sliced.clippedEnd,
      };
    }
    if (fresh.length >= 1) {
      const target = fresh[fresh.length - 1];
      const sliced = capTailSlice(target.text, chunkMax);
      const skippedParas = fresh.length - 1;
      const gapBefore = skippedParas > 0
        ? `··· ${gapTag} ${skippedParas} 段，从最新处同步 ···`
        : (inOld || sliced.clippedStart ? `··· ${gapTag}前段，从最新处同步 ···` : "");
      return {
        status: "ready",
        snippet: sliced.snippet,
        nextCursor: target.end,
        skipped: Boolean(gapBefore || sliced.clippedEnd),
        gapBefore,
        clippedEnd: sliced.clippedEnd,
      };
    }
    return { status: "wait_fallback", waitMs: 1200 };
  }

  // 开篇第 1 拍
  if (cursor === 0) {
    if (norm.length < FIRST_BEAT_MIN_CHARS) return { status: "wait_first" };
    if (norm.length < FIRST_BEAT_FORCE_CHARS && !/[.!?。！？\n]/.test(norm.slice(45))) {
      return { status: "wait_first" };
    }
    const { completed } = extractParagraphSpans(norm, 0);
    if (completed.length >= 1 && completed[0].text.length >= FIRST_BEAT_MIN_CHARS) {
      const p0 = completed[0];
      const cut = p0.text.length > chunkMax ? findCleanCut(p0.text, chunkMax) : p0.text.length;
      return {
        status: "ready",
        snippet: p0.text.slice(0, cut).trim(),
        nextCursor: p0.end,
        skipped: cut < p0.text.length,
        gapBefore: "",
        clippedEnd: cut < p0.text.length,
      };
    }
    const cut = findCleanCut(norm, Math.min(360, chunkMax));
    return {
      status: "ready",
      snippet: norm.slice(0, cut).trim(),
      nextCursor: cut,
      skipped: false,
      gapBefore: "",
      clippedEnd: false,
    };
  }

  // 中段节拍：满 8s 且攒够 4 段，或满 10s 兜底抽最新段
  if (hasStartedOnce && sinceStartMs < LIVE_MIN_PACING_MS) {
    return { status: "wait_pacing", waitMs: LIVE_MIN_PACING_MS - sinceStartMs + 40 };
  }

  const inOld = isInsideOldParagraph(norm, cursor);
  const { completed, trailing } = extractParagraphSpans(norm, cursor);
  const fresh = inOld ? completed.slice(1) : completed;

  // 刚从缓存/历史切换回流式（尚未启动过实时拍）：只要 cursor 后已有新段或新增长句，立刻续翻不空等 10s
  if (!hasStartedOnce && cursor > 0) {
    if (fresh.length >= 1) {
      const target = fresh[fresh.length - 1];
      const cut = target.text.length > chunkMax ? findCleanCut(target.text, chunkMax) : target.text.length;
      const skippedParas = fresh.length - 1;
      return {
        status: "ready",
        snippet: target.text.slice(0, cut).trim(),
        nextCursor: target.end,
        skipped: inOld || skippedParas > 0 || cut < target.text.length,
        gapBefore: skippedParas > 0 ? `··· 已略过 ${skippedParas} 段 ···` : "",
        clippedEnd: cut < target.text.length,
      };
    }
    if (trailing && trailing.text.length >= FIRST_BEAT_MIN_CHARS) {
      const sliced = capTailSlice(trailing.text, chunkMax);
      return {
        status: "ready",
        snippet: sliced.snippet,
        nextCursor: norm.length,
        skipped: Boolean(inOld || sliced.clippedStart || sliced.clippedEnd),
        gapBefore: sliced.clippedStart ? "··· 已略过中段 ···" : "",
        clippedEnd: sliced.clippedEnd,
      };
    }
  }

  if (fresh.length >= LIVE_PARAS_STEP) {
    const target = fresh[fresh.length - 1];
    const cut = target.text.length > chunkMax ? findCleanCut(target.text, chunkMax) : target.text.length;
    const skippedParas = fresh.length - 1;
    return {
      status: "ready",
      snippet: target.text.slice(0, cut).trim(),
      nextCursor: target.end,
      skipped: inOld || skippedParas > 0 || cut < target.text.length,
      gapBefore: skippedParas > 0 ? `··· 已略过 ${skippedParas} 段 ···` : (inOld ? "··· 已略过前段后半 ···" : ""),
      clippedEnd: cut < target.text.length,
    };
  }

  if (sinceStartMs >= LIVE_TIME_FALLBACK_MS) {
    if (fresh.length >= 1 && (!trailing || trailing.text.length < 160)) {
      const target = fresh[fresh.length - 1];
      const cut = target.text.length > chunkMax ? findCleanCut(target.text, chunkMax) : target.text.length;
      const skippedParas = fresh.length - 1;
      return {
        status: "ready",
        snippet: target.text.slice(0, cut).trim(),
        nextCursor: target.end,
        skipped: inOld || skippedParas > 0 || cut < target.text.length,
        gapBefore: skippedParas > 0 ? `··· 已略过 ${skippedParas} 段 ···` : (inOld ? "··· 已略过前段后半 ···" : ""),
        clippedEnd: cut < target.text.length,
      };
    }
    if (trailing && trailing.text.length >= 160) {
      const sliced = capTailSlice(trailing.text, chunkMax);
      const gapBefore = fresh.length > 0
        ? `··· 已略过 ${fresh.length} 段 ···`
        : (inOld || sliced.clippedStart ? "··· 已略过中段 ···" : "");
      return {
        status: "ready",
        snippet: sliced.snippet,
        nextCursor: norm.length,
        skipped: Boolean(gapBefore || sliced.clippedEnd),
        gapBefore,
        clippedEnd: sliced.clippedEnd,
      };
    }
    const rawTail = norm.slice(cursor);
    if (trailing && rawTail.length >= LIVE_UNBROKEN_MIN_CHARS) {
      const sliced = capTailSlice(rawTail, chunkMax);
      return {
        status: "ready",
        snippet: sliced.snippet,
        nextCursor: norm.length,
        skipped: Boolean(sliced.clippedStart || sliced.clippedEnd),
        gapBefore: sliced.clippedStart ? "··· 已略过中间内容 ···" : "",
        clippedEnd: sliced.clippedEnd,
      };
    }
  }

  return { status: "wait_fallback", waitMs: Math.max(1000, LIVE_TIME_FALLBACK_MS - sinceStartMs + 40) };
}

// ============================================================================
// 6. History Queue & Backend Stream Transport
// ============================================================================
const historyQueue = [];
let historyRunning = 0;
let historyResumeTimer = 0;

function scheduleHistoryDrain(delayMs = 0) {
  if (!isPageVisible()) return;
  if (historyResumeTimer) {
    if (delayMs > 0) return;
    clearTimeout(historyResumeTimer);
    historyResumeTimer = 0;
  }
  historyResumeTimer = setTimeout(() => {
    historyResumeTimer = 0;
    void drainHistoryQueue();
  }, Math.max(0, Math.round(delayMs)));
}

async function drainHistoryQueue() {
  while (historyRunning < MAX_HISTORY_CONCURRENCY && historyQueue.length > 0) {
    if (!isPageVisible()) return;
    if (activeLiveCount > 0) {
      scheduleHistoryDrain(900);
      return;
    }
    const wait = globalRateLimitUntil - Date.now();
    if (wait > 0) {
      scheduleHistoryDrain(wait + 80);
      return;
    }
    const job = historyQueue.shift();
    if (!job) return;
    historyRunning += 1;
    void (async () => {
      try {
        await job();
      } finally {
        historyRunning = Math.max(0, historyRunning - 1);
        if (historyQueue.length > 0 && isPageVisible()) {
          scheduleHistoryDrain(activeLiveCount > 0 ? 900 : 80);
        }
      }
    })();
  }
}

function enqueueHistoryJob(job) {
  if (!isPageVisible()) return;
  historyQueue.push(job);
  void drainHistoryQueue();
}

function abortAwareWait(ms, signal) {
  return new Promise((resolve) => {
    if (!ms || ms <= 0 || signal?.aborted) return resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const onAbort = () => {
      clearTimeout(t);
      finish();
    };
    const t = setTimeout(finish, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchCacheOnlyThink(text) {
  if (backendUnavailable || backendApiKeyMissing) return "";
  const norm = normalizeThinkText(text);
  if (!norm) return "";
  const memHit = cache.get(computeTranslateKey("think", norm));
  if (memHit?.translation) return memHit.translation;
  try {
    const resp = await fetch("/api/translate/think", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: norm, kind: "think", cacheOnly: true, sessionId: state.sessionId || "" }),
    });
    if (resp.status === 404) {
      backendUnavailable = true;
      return "";
    }
    if (!resp.ok) return "";
    const data = await resp.json();
    if (data?.error === "no_api_key") {
      backendApiKeyMissing = true;
      return "";
    }
    const tr = String(data?.translation || data?.summary || "").trim();
    if (tr && !data?.miss) {
      storeEntry(computeTranslateKey("think", norm), {
        key: computeTranslateKey("think", norm),
        kind: "think",
        summary: firstCleanLine(tr, 72),
        translation: tr,
        latencyMs: Number(data?.latencyMs || 0),
        cached: true,
        failed: false,
      });
      return tr;
    }
    return "";
  } catch {
    return "";
  }
}

async function streamSegment(text, contextZh, signal, onDelta) {
  if (backendUnavailable || backendApiKeyMissing || streamEndpointUnsupported) {
    return { ok: false, translation: "" };
  }
  try {
    const resp = await fetch("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, contextZh, sessionId: state.sessionId || "" }),
      signal,
    });
    if (resp.status === 404) {
      streamEndpointUnsupported = true;
      return { ok: false, translation: "" };
    }
    if (!resp.ok || !resp.body) return { ok: false, translation: "" };

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let full = "";
    let donePayload = null;

    const handleLine = (ln) => {
      const s = ln.trim();
      if (!s) return;
      try {
        const ev = JSON.parse(s);
        if (ev.delta) {
          full += ev.delta;
          onDelta(ev.delta);
        } else if (ev.done) {
          donePayload = ev;
        }
      } catch {}
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const ln of lines) handleLine(ln);
    }
    if (buf.trim()) handleLine(buf);

    if (donePayload?.error === "no_api_key") {
      backendApiKeyMissing = true;
      return { ok: false, translation: "" };
    }
    if (donePayload?.aborted) return { ok: false, translation: "", aborted: true };
    if (donePayload?.rateLimited) {
      return { ok: false, translation: "", rateLimited: true, retryAfterMs: Number(donePayload.retryAfterMs || 4500) };
    }
    const finalText = String(donePayload?.translation || full || "").trim();
    return { ok: Boolean(finalText), translation: finalText, latencyMs: Number(donePayload?.latencyMs || 0) };
  } catch (e) {
    if (signal?.aborted || e?.name === "AbortError") return { ok: false, translation: "", aborted: true };
    return { ok: false, translation: "" };
  }
}

const uploadedSharedSigs = new Map();

function saveToSharedCache(text, translation, latencyMs = 0) {
  if (!text || !translation || backendUnavailable || backendApiKeyMissing) return;
  const norm = normalizeThinkText(text);
  const tr = String(translation || "").trim();
  if (!norm || !tr) return;
  const key = computeTranslateKey("think", norm);
  if (uploadedSharedSigs.get(key) === tr) return;
  uploadedSharedSigs.set(key, tr);
  if (uploadedSharedSigs.size > 400) {
    const oldest = uploadedSharedSigs.keys().next().value;
    if (oldest) uploadedSharedSigs.delete(oldest);
  }
  storeEntry(key, {
    key,
    kind: "think",
    summary: firstCleanLine(tr, 72),
    translation: tr,
    latencyMs,
    cached: false,
    failed: false,
  });
  fetch("/api/translate/cache-put", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "think", text: norm, translation: tr, latencyMs, sessionId: state.sessionId || "" }),
  }).catch(() => {});
}

// ============================================================================
// 7. Single-Source-of-Truth Append-Only Controller
// ============================================================================
const partControllers = new WeakMap();

function createThinkController(part) {
  const ctrl = {
    part,
    // 单一真源展示状态：blocks 只追加（仅用户主动请求 100% 完整版完成后原子替换）
    blocks: [],
    livePrefix: "",
    liveDraft: "",
    streamingZh: false,
    pending: false,
    isSampled: false,
    bgSkipped: false,
    bgPartial: false,

    mode: "unknown", // "unknown" | "translate" | "native"
    cursor: 0,
    lastNativeLen: 0,
    latestRaw: "",
    latestActive: false,
    latestOpts: {},
    lastBeatStartedAt: 0,
    totalLatencyMs: 0,
    sawLive: false,
    sawHidden: false,
    pendingWakeCatchUp: false,
    bgCatchUpDone: false,
    bgCacheChecked: false,
    inFlight: false,
    historyQueued: false,
    historyJobGen: 0,
    fullRequested: false,
    fullCompleted: false,
    cooldownUntil: 0,
    historyCooldownUntil: 0,
    historyFailedLen: 0,
    lastFinalSig: "",
    sampleTimer: 0,
    timerMode: "",
    resumeTimer: 0,
    streamGen: 0,
    streamAbort: null,
    catchUpLatest: false,
    onUpdate: null,
    rafId: 0,

    composeDisplay() {
      const parts = ctrl.blocks.slice();
      if (ctrl.liveDraft) {
        if (ctrl.livePrefix) parts.push(ctrl.livePrefix);
        parts.push(ctrl.liveDraft);
      }
      if (parts.length > 0) return parts.join("\n\n");
      if (part.zhText && !ctrl.fullRequested) return String(part.zhText);
      return "";
    },

    syncPartSnapshot(markFinal = false) {
      const text = ctrl.composeDisplay();
      if (!text) return;
      part.zhText = text;
      part.zhSummary = firstCleanLine(text, 72);
      part.zhSampled = ctrl.isSampled;
      if (markFinal) {
        const sig = `${ctrl.isSampled ? 1 : 0}:${ctrl.latestRaw.length}:${text}`;
        if (ctrl.lastFinalSig === sig) return;
        ctrl.lastFinalSig = sig;
        const norm = normalizeThinkText(ctrl.latestRaw);
        if (norm) {
          const target = ctrl.isSampled ? makeDigestKey(norm, Boolean(ctrl.latestOpts.compact)) : norm;
          saveToSharedCache(target, text, ctrl.totalLatencyMs);
        }
      }
    },

    notifyUi() {
      if (typeof ctrl.onUpdate !== "function") return;
      if (ctrl.rafId) return;
      ctrl.rafId = requestAnimationFrame(() => {
        ctrl.rafId = 0;
        if (typeof ctrl.onUpdate === "function") ctrl.onUpdate();
      });
    },

    notifyImmediate() {
      if (ctrl.rafId) {
        cancelAnimationFrame(ctrl.rafId);
        ctrl.rafId = 0;
      }
      if (typeof ctrl.onUpdate === "function") ctrl.onUpdate();
    },

    clearTimer() {
      if (ctrl.sampleTimer) {
        clearTimeout(ctrl.sampleTimer);
        ctrl.sampleTimer = 0;
      }
      ctrl.timerMode = "";
    },

    scheduleSample(delayMs, mode = "pacing") {
      ctrl.clearTimer();
      if (!isPageVisible() || backendUnavailable || backendApiKeyMissing || streamEndpointUnsupported) return;
      ctrl.timerMode = mode;
      ctrl.sampleTimer = setTimeout(() => {
        ctrl.sampleTimer = 0;
        ctrl.timerMode = "";
        void ctrl.stepLiveOrTail();
      }, Math.max(80, Math.round(delayMs)));
    },

    appendBlock(gapBefore, piece) {
      if (gapBefore) ctrl.blocks.push(gapBefore);
      if (piece) ctrl.blocks.push(piece);
    },

    syncNativeChinese(norm, isActive) {
      const compact = Boolean(ctrl.latestOpts.compact);
      const chunkMax = compact ? COMPACT_CHUNK_MAX_CHARS : SAMPLE_CHUNK_MAX_CHARS;

      if (ctrl.fullRequested || ctrl.latestOpts.showRaw) {
        ctrl.blocks = [norm];
        ctrl.livePrefix = "";
        ctrl.liveDraft = "";
        ctrl.cursor = norm.length;
        ctrl.isSampled = false;
        ctrl.pending = false;
        ctrl.bgSkipped = false;
        return;
      }

      if (!isActive) {
        if (ctrl.blocks.length === 0) {
          const res = sampleNativeChinese(norm, false, compact);
          ctrl.blocks = res.text ? [res.text] : [];
          ctrl.livePrefix = "";
          ctrl.liveDraft = "";
          ctrl.cursor = norm.length;
          ctrl.isSampled = res.sampled;
          ctrl.pending = false;
          return;
        }
        // 已有锁定块：只追加 cursor 后的新增尾部，绝不改动已有块
        const picked = pickNextCursorSlice(norm, ctrl.cursor, false, 0, true, false, chunkMax);
        if (picked.status === "ready") {
          ctrl.appendBlock(picked.gapBefore, formatPiece(picked.snippet, picked.clippedEnd));
          ctrl.cursor = picked.nextCursor;
          if (picked.skipped || picked.gapBefore) ctrl.isSampled = true;
        } else {
          ctrl.cursor = norm.length;
        }
        ctrl.livePrefix = "";
        ctrl.liveDraft = "";
        ctrl.pending = false;
        return;
      }

      // 原生中文流式：仅第 1 段尚未完成且未超单段上限时在 liveDraft 实时生长；
      // 一旦第 1 段完成或超上限立刻冻结进 blocks，绝不先展示第 2 段再删掉，后续严格按游标只增不减
      if (ctrl.blocks.length === 0) {
        const { completed } = extractParagraphSpans(norm, 0);
        if (completed.length === 0 && norm.length <= Math.min(360, chunkMax)) {
          ctrl.lastNativeLen = norm.length;
          ctrl.livePrefix = "";
          ctrl.liveDraft = norm;
          ctrl.isSampled = false;
          return;
        }
        if (completed.length >= 1) {
          const p0 = completed[0];
          const cut = p0.text.length > chunkMax ? findCleanCut(p0.text, chunkMax) : p0.text.length;
          ctrl.blocks = [formatPiece(p0.text.slice(0, cut), cut < p0.text.length)];
          ctrl.livePrefix = "";
          ctrl.liveDraft = "";
          ctrl.cursor = p0.end;
          if (cut < p0.text.length) ctrl.isSampled = true;
        } else {
          const cut = findCleanCut(norm, Math.min(340, chunkMax));
          ctrl.blocks = [formatPiece(norm.slice(0, cut), cut < norm.length)];
          ctrl.livePrefix = "";
          ctrl.liveDraft = "";
          ctrl.cursor = cut;
          ctrl.isSampled = true;
        }
      }

      const inOld = isInsideOldParagraph(norm, ctrl.cursor);
      const { completed } = extractParagraphSpans(norm, ctrl.cursor);
      const fresh = inOld ? completed.slice(1) : completed;
      if (fresh.length >= LIVE_PARAS_STEP) {
        const target = fresh[fresh.length - 1];
        const cut = target.text.length > chunkMax ? findCleanCut(target.text, chunkMax) : target.text.length;
        const skippedParas = fresh.length - 1;
        const gap = skippedParas > 0 ? `··· 已略过 ${skippedParas} 段 ···` : (inOld ? "··· 已略过前段后半 ···" : "");
        ctrl.appendBlock(gap, formatPiece(target.text.slice(0, cut), cut < target.text.length));
        ctrl.cursor = target.end;
        ctrl.isSampled = true;
      } else if (norm.length - ctrl.cursor >= 600 && completed.length === 0) {
        const sliced = capTailSlice(norm.slice(ctrl.cursor), chunkMax);
        ctrl.appendBlock("··· 已略过中段 ···", formatPiece(sliced.snippet, sliced.clippedEnd));
        ctrl.cursor = norm.length;
        ctrl.isSampled = true;
      }
    },

    async runBatchSegments(segments, cacheTarget, markSampled, origLen, atomicReplace) {
      ctrl.streamAbort?.abort();
      const ac = new AbortController();
      ctrl.streamAbort = ac;
      const gen = ++ctrl.streamGen;
      ctrl.inFlight = true;
      ctrl.streamingZh = !atomicReplace;
      ctrl.pending = true;
      ctrl.bgSkipped = false;
      ctrl.bgPartial = false;
      ctrl.livePrefix = "";
      ctrl.liveDraft = "";
      ctrl.notifyUi();

      const staging = [];
      let completedCount = 0;

      try {
        for (let i = 0; i < segments.length; i++) {
          if (gen !== ctrl.streamGen || backendUnavailable || backendApiKeyMissing || !isPageVisible()) return "aborted";
          const wait = Math.max(ctrl.cooldownUntil, globalRateLimitUntil) - Date.now();
          if (wait > 0) await abortAwareWait(Math.min(wait + 80, 15000), ac.signal);
          if (gen !== ctrl.streamGen || !isPageVisible() || ac.signal.aborted) return "aborted";

          const seg = segments[i];
          if (!needsThinkTranslation(seg.text)) {
            const piece = formatPiece(seg.text, seg.clippedEnd);
            if (atomicReplace) {
              if (seg.gapBefore) staging.push(seg.gapBefore);
              staging.push(piece);
            } else {
              ctrl.appendBlock(seg.gapBefore, piece);
              ctrl.notifyUi();
            }
            completedCount += 1;
            continue;
          }

          if (!atomicReplace) {
            ctrl.livePrefix = seg.gapBefore || "";
            ctrl.liveDraft = "";
            ctrl.notifyUi();
          }

          const ctxSource = atomicReplace ? staging : ctrl.blocks;
          const prevCtx = ctxSource.length ? ctxSource[ctxSource.length - 1].slice(-200) : "";

          let got = await streamSegment(seg.text, prevCtx, ac.signal, (d) => {
            if (gen === ctrl.streamGen && !atomicReplace) {
              ctrl.liveDraft += d;
              ctrl.notifyUi();
            }
          });

          if (!got.ok && got.rateLimited && gen === ctrl.streamGen && !got.aborted) {
            const retryWait = Math.min(12000, got.retryAfterMs || 4500);
            globalRateLimitUntil = Math.max(globalRateLimitUntil, Date.now() + retryWait);
            if (!atomicReplace) {
              ctrl.liveDraft = "";
              ctrl.notifyUi();
            }
            await abortAwareWait(retryWait + 80, ac.signal);
            if (gen !== ctrl.streamGen || !isPageVisible() || ac.signal.aborted) return "aborted";
            got = await streamSegment(seg.text, prevCtx, ac.signal, (d) => {
              if (gen === ctrl.streamGen && !atomicReplace) {
                ctrl.liveDraft += d;
                ctrl.notifyUi();
              }
            });
          }

          if (gen !== ctrl.streamGen || got.aborted) return "aborted";

          if (got.ok && got.translation) {
            ctrl.totalLatencyMs += Number(got.latencyMs || 0);
            const piece = formatPiece(got.translation, seg.clippedEnd);
            if (atomicReplace) {
              if (seg.gapBefore) staging.push(seg.gapBefore);
              staging.push(piece);
            } else {
              ctrl.appendBlock(seg.gapBefore, piece);
              ctrl.livePrefix = "";
              ctrl.liveDraft = "";
              ctrl.notifyUi();
            }
            completedCount += 1;
          } else {
            break;
          }
        }

        if (gen === ctrl.streamGen) {
          const completeAll = completedCount === segments.length;
          if (atomicReplace && staging.length > 0 && (completeAll || staging.join("\n\n").length >= ctrl.composeDisplay().length)) {
            ctrl.blocks = staging;
          }
          if (ctrl.blocks.length > 0) {
            ctrl.isSampled = markSampled;
            ctrl.cursor = Math.max(ctrl.cursor, origLen);
            if (completeAll) {
              if (!markSampled) ctrl.fullCompleted = true;
              const combined = ctrl.blocks.join("\n\n");
              part.zhText = combined;
              part.zhSummary = firstCleanLine(combined, 72);
              part.zhSampled = markSampled;
              saveToSharedCache(cacheTarget, combined, ctrl.totalLatencyMs);
            } else {
              ctrl.syncPartSnapshot(false);
            }
          }
        }
        return completedCount === segments.length ? "done" : "failed";
      } finally {
        if (ctrl.streamAbort === ac) ctrl.streamAbort = null;
        if (gen === ctrl.streamGen) {
          ctrl.inFlight = false;
          ctrl.streamingZh = false;
          ctrl.pending = false;
          ctrl.livePrefix = "";
          ctrl.liveDraft = "";
          ctrl.notifyImmediate();
        }
      }
    },

    startHistoryTranslation(norm, forceFull = false) {
      if (backendUnavailable || backendApiKeyMissing || streamEndpointUnsupported || !isPageVisible()) return;
      if (!forceFull && (ctrl.historyQueued || ctrl.inFlight || ctrl.blocks.length > 0)) return;
      if (!forceFull && Date.now() < ctrl.historyCooldownUntil && norm.length <= ctrl.historyFailedLen) return;

      const atomicReplace = Boolean(forceFull && ctrl.blocks.length > 0);
      if (forceFull) {
        ctrl.streamGen += 1;
        ctrl.streamAbort?.abort();
        ctrl.inFlight = false;
        ctrl.fullRequested = true;
        ctrl.historyCooldownUntil = 0;
        ctrl.bgSkipped = false;
        ctrl.bgPartial = false;
      }

      const compact = Boolean(ctrl.latestOpts.compact);
      const jobGen = ++ctrl.historyJobGen;
      ctrl.historyQueued = true;
      ctrl.pending = true;
      ctrl.notifyUi();

      enqueueHistoryJob(async () => {
        try {
          if (backendUnavailable || backendApiKeyMissing || jobGen !== ctrl.historyJobGen || !isPageVisible()) return;
          const curNorm = normalizeThinkText(ctrl.latestRaw) || norm;

          const fullHit = await fetchCacheOnlyThink(curNorm);
          if (fullHit && jobGen === ctrl.historyJobGen) {
            ctrl.blocks = [fullHit];
            ctrl.cursor = curNorm.length;
            ctrl.isSampled = false;
            ctrl.fullCompleted = true;
            ctrl.pending = false;
            ctrl.historyCooldownUntil = 0;
            ctrl.syncPartSnapshot(false);
            ctrl.notifyImmediate();
            return;
          }

          if (forceFull) {
            const fullSegs = buildFullChunks(curNorm, HISTORY_CHUNK_SIZE).map((text) => ({
              text,
              gapBefore: "",
              clippedEnd: false,
            }));
            const st = await ctrl.runBatchSegments(fullSegs, curNorm, false, curNorm.length, atomicReplace);
            if (st === "failed" && ctrl.blocks.length === 0) {
              ctrl.historyCooldownUntil = Date.now() + 5000;
              ctrl.historyFailedLen = curNorm.length;
            }
            return;
          }

          const sampled = buildStaticSamples(
            curNorm,
            compact ? COMPACT_MAX_SAMPLES : HISTORY_MAX_SAMPLES,
            compact ? COMPACT_CHUNK_MAX_CHARS : SAMPLE_CHUNK_MAX_CHARS,
          );
          if (sampled.sampled) {
            const digestKey = makeDigestKey(curNorm, compact);
            const digestHit = await fetchCacheOnlyThink(digestKey);
            if (digestHit && jobGen === ctrl.historyJobGen) {
              ctrl.blocks = [digestHit];
              ctrl.cursor = curNorm.length;
              ctrl.isSampled = true;
              ctrl.pending = false;
              ctrl.historyCooldownUntil = 0;
              ctrl.syncPartSnapshot(false);
              ctrl.notifyImmediate();
              return;
            }
            const st = await ctrl.runBatchSegments(sampled.segments, digestKey, true, curNorm.length, false);
            if (st === "failed" && ctrl.blocks.length === 0) {
              ctrl.historyCooldownUntil = Date.now() + 5000;
              ctrl.historyFailedLen = curNorm.length;
            }
          } else {
            const st = await ctrl.runBatchSegments(sampled.segments, curNorm, false, curNorm.length, false);
            if (st === "failed" && ctrl.blocks.length === 0) {
              ctrl.historyCooldownUntil = Date.now() + 5000;
              ctrl.historyFailedLen = curNorm.length;
            }
          }
        } finally {
          if (jobGen === ctrl.historyJobGen) {
            ctrl.historyQueued = false;
            if (!ctrl.inFlight) ctrl.pending = false;
            ctrl.notifyUi();
          }
        }
      });
    },

    async stepLiveOrTail() {
      if (ctrl.inFlight || backendUnavailable || backendApiKeyMissing || streamEndpointUnsupported || !isPageVisible()) return;
      const norm = normalizeThinkText(ctrl.latestRaw);
      if (!norm) return;
      if (ctrl.mode === "native") {
        ctrl.syncNativeChinese(norm, ctrl.latestActive);
        ctrl.notifyUi();
        return;
      }

      const compact = Boolean(ctrl.latestOpts.compact);
      const chunkMax = compact ? COMPACT_CHUNK_MAX_CHARS : SAMPLE_CHUNK_MAX_CHARS;
      const isLive = ctrl.latestActive;
      const forceLatest = ctrl.catchUpLatest;
      ctrl.catchUpLatest = false;
      const sinceStart = ctrl.lastBeatStartedAt > 0 ? Date.now() - ctrl.lastBeatStartedAt : 0;

      const picked = pickNextCursorSlice(norm, ctrl.cursor, isLive, sinceStart, ctrl.lastBeatStartedAt > 0, forceLatest, chunkMax);
      if (picked.status === "done") {
        if (ctrl.blocks.length > 0) ctrl.syncPartSnapshot(true);
        return;
      }
      if (picked.status === "wait_pacing" || picked.status === "wait_fallback") {
        ctrl.scheduleSample(picked.waitMs, picked.status === "wait_pacing" ? "pacing" : "fallback");
        return;
      }
      if (picked.status !== "ready") return;

      const waitCooldown = Math.max(ctrl.cooldownUntil, globalRateLimitUntil) - Date.now();
      if (waitCooldown > 0) {
        ctrl.scheduleSample(waitCooldown + 80, "cooldown");
        return;
      }

      const { snippet, nextCursor, skipped, gapBefore, clippedEnd } = picked;
      if (!snippet || !needsThinkTranslation(snippet)) {
        if (snippet) {
          ctrl.appendBlock(gapBefore, formatPiece(snippet, clippedEnd));
          if (skipped || gapBefore) ctrl.isSampled = true;
          ctrl.syncPartSnapshot(false);
          ctrl.notifyImmediate();
        }
        ctrl.cursor = Math.max(ctrl.cursor, nextCursor);
        if (!ctrl.latestActive) {
          ctrl.syncPartSnapshot(true);
        } else {
          ctrl.scheduleSample(LIVE_TIME_FALLBACK_MS, "fallback");
        }
        return;
      }

      const gen = ++ctrl.streamGen;
      ctrl.historyJobGen += 1;
      ctrl.historyQueued = false;
      ctrl.inFlight = true;
      activeLiveCount += 1;
      ctrl.lastBeatStartedAt = Date.now();
      ctrl.streamingZh = true;
      ctrl.livePrefix = gapBefore || "";
      ctrl.liveDraft = "";
      ctrl.bgSkipped = false;
      ctrl.bgPartial = false;
      ctrl.streamAbort?.abort();
      const ac = new AbortController();
      ctrl.streamAbort = ac;
      ctrl.notifyImmediate();

      const prevCtx = ctrl.blocks.length ? ctrl.blocks[ctrl.blocks.length - 1].slice(-140) : "";
      const res = await streamSegment(snippet, prevCtx, ac.signal, (d) => {
        if (gen === ctrl.streamGen) {
          ctrl.liveDraft += d;
          ctrl.notifyUi();
        }
      });

      if (ctrl.streamAbort === ac) ctrl.streamAbort = null;
      activeLiveCount = Math.max(0, activeLiveCount - 1);
      if (gen !== ctrl.streamGen) return;

      ctrl.inFlight = false;
      ctrl.streamingZh = false;

      if (res.aborted) {
        ctrl.livePrefix = "";
        ctrl.liveDraft = "";
        ctrl.notifyImmediate();
        return;
      }

      if (res.ok && res.translation) {
        ctrl.appendBlock(gapBefore, formatPiece(res.translation, clippedEnd));
        ctrl.livePrefix = "";
        ctrl.liveDraft = "";
        ctrl.totalLatencyMs += Number(res.latencyMs || 0);
        ctrl.cursor = Math.max(ctrl.cursor, nextCursor);
        if (skipped || gapBefore) ctrl.isSampled = true;
        ctrl.syncPartSnapshot(false);
        ctrl.notifyImmediate();

        const latestNorm = normalizeThinkText(ctrl.latestRaw);
        if (!ctrl.latestActive) {
          const rem = latestNorm.length - ctrl.cursor;
          if (!ctrl.sawHidden && rem >= TAIL_MIN_CHARS) {
            ctrl.scheduleSample(80, "pacing");
          } else {
            ctrl.syncPartSnapshot(true);
          }
        } else {
          const inOld = isInsideOldParagraph(latestNorm, ctrl.cursor);
          const { completed } = extractParagraphSpans(latestNorm, ctrl.cursor);
          const freshCount = inOld ? Math.max(0, completed.length - 1) : completed.length;
          if (latestNorm.length - ctrl.cursor >= CATCHUP_BACKLOG_CHARS) {
            // 仍在追积压：不等 8s 节拍，尽快再拍
            ctrl.scheduleSample(160, "pacing");
          } else if (freshCount >= LIVE_PARAS_STEP) {
            const left = Math.max(160, LIVE_MIN_PACING_MS - (Date.now() - ctrl.lastBeatStartedAt));
            ctrl.scheduleSample(left, "pacing");
          } else {
            ctrl.scheduleSample(LIVE_TIME_FALLBACK_MS, "fallback");
          }
        }
      } else {
        ctrl.livePrefix = "";
        ctrl.liveDraft = "";
        const retryMs = res.rateLimited ? Math.min(14000, res.retryAfterMs || 4500) : 3500;
        if (res.rateLimited) globalRateLimitUntil = Math.max(globalRateLimitUntil, Date.now() + retryMs);
        else ctrl.cooldownUntil = Date.now() + retryMs;
        ctrl.notifyImmediate();
        ctrl.scheduleSample(retryMs + 80, "cooldown");
      }
    },

    pauseForBackground() {
      ctrl.clearTimer();
      if (ctrl.resumeTimer) {
        clearTimeout(ctrl.resumeTimer);
        ctrl.resumeTimer = 0;
      }
      if (ctrl.latestActive || ctrl.inFlight || (ctrl.sawLive && !ctrl.fullCompleted && !ctrl.bgSkipped)) {
        ctrl.sawHidden = true;
        ctrl.pendingWakeCatchUp = true;
      } else if (ctrl.historyQueued && ctrl.blocks.length === 0) {
        ctrl.sawHidden = true;
        ctrl.historyQueued = false;
        ctrl.pending = false;
      }
      ctrl.streamAbort?.abort();
      if (normalizeThinkText(ctrl.latestRaw) && !ctrl.latestActive && ctrl.blocks.length === 0) {
        part._zhFinishedWhileHidden = true;
      }
    },

    scheduleResume(delayMs = 80) {
      if (ctrl.resumeTimer) clearTimeout(ctrl.resumeTimer);
      ctrl.resumeTimer = setTimeout(() => {
        ctrl.resumeTimer = 0;
        if (!isPageVisible() || wakeSyncPending) return;
        if (ctrl.inFlight) {
          ctrl.scheduleResume(100);
          return;
        }
        ctrl.resumeFromBackground();
      }, Math.max(20, Math.round(delayMs)));
    },

    resumeFromBackground() {
      if (!isPageVisible() || wakeSyncPending) return;
      if (ctrl.inFlight) {
        ctrl.scheduleResume(100);
        return;
      }
      const norm = normalizeThinkText(ctrl.latestRaw);
      if (!norm || ctrl.mode === "native") return;
      if (ctrl.fullRequested && !ctrl.fullCompleted && !ctrl.historyQueued) {
        ctrl.clearTimer();
        ctrl.startHistoryTranslation(norm, true);
        return;
      }
      if (ctrl.fullCompleted) return;

      if (ctrl.latestActive) {
        ctrl.pendingWakeCatchUp = false;
        ctrl.bgSkipped = false;
        ctrl.bgPartial = false;
        if (norm.length <= ctrl.cursor) return;
        ctrl.clearTimer();
        ctrl.catchUpLatest = true;
        void ctrl.stepLiveOrTail();
        return;
      }

      const { isTurnRunning = false, isLatestThink = false } = ctrl.latestOpts;
      if (isTurnRunning && isLatestThink && !ctrl.bgCatchUpDone) {
        ctrl.pendingWakeCatchUp = false;
        ctrl.bgCatchUpDone = true;
        if (ctrl.blocks.length === 0 || norm.length - ctrl.cursor >= TAIL_MIN_CHARS) {
          ctrl.clearTimer();
          ctrl.catchUpLatest = true;
          void ctrl.stepLiveOrTail();
          return;
        }
        ctrl.syncPartSnapshot(true);
        return;
      }

      if (part._zhMissedInBg || part._zhFinishedWhileHidden || ctrl.sawHidden) {
        ctrl.pendingWakeCatchUp = false;
        ctrl.bgSkipped = true;
        ctrl.bgPartial = ctrl.blocks.length > 0;
        ctrl.pending = false;
        ctrl.notifyImmediate();
      }
    },

    sync(rawText, isActiveStep, opts = {}) {
      ctrl.latestRaw = rawText;
      ctrl.latestActive = Boolean(isActiveStep);
      ctrl.latestOpts = opts;
      if (typeof opts.onUpdate === "function") ctrl.onUpdate = opts.onUpdate;

      const norm = normalizeThinkText(rawText);
      if (!norm) return;

      if (opts.forceFull) {
        ctrl.fullRequested = true;
        ctrl.bgSkipped = false;
        ctrl.bgPartial = false;
      }

      const needTr = needsThinkTranslation(norm);
      if (needTr && ctrl.mode !== "translate") {
        // 若此前原生中文已展示在 liveDraft 中，绝不清空，直接冻结进 blocks 并推进 cursor
        if (ctrl.mode === "native" && ctrl.blocks.length === 0 && ctrl.liveDraft.trim()) {
          const keptCn = ctrl.liveDraft.trim();
          ctrl.blocks = [keptCn];
          ctrl.livePrefix = "";
          ctrl.liveDraft = "";
          ctrl.cursor = Math.max(ctrl.cursor, ctrl.lastNativeLen || keptCn.length);
        }
        ctrl.mode = "translate";
      } else if (!needTr && ctrl.mode === "unknown") {
        ctrl.mode = "native";
      }

      if (ctrl.mode === "native") {
        ctrl.syncNativeChinese(norm, Boolean(isActiveStep));
        return;
      }

      // 已锁定 translate 模式，即使后续中文增多使整体 !needTr，绝不回退覆盖成英文原文
      if (settings.translateThinking === false || backendUnavailable || backendApiKeyMissing || streamEndpointUnsupported) {
        return;
      }

      if (opts.forceFull && !ctrl.fullCompleted && !ctrl.historyQueued && !ctrl.inFlight) {
        ctrl.startHistoryTranslation(norm, true);
        return;
      }

      const memHit = cache.get(computeTranslateKey("think", norm));
      if (memHit?.translation && !isActiveStep && !ctrl.inFlight && ctrl.blocks.length === 0) {
        ctrl.blocks = [memHit.translation];
        ctrl.cursor = norm.length;
        ctrl.isSampled = false;
        ctrl.fullCompleted = true;
        ctrl.pending = false;
        ctrl.bgSkipped = false;
        ctrl.bgPartial = false;
        part.zhText = memHit.translation;
        part.zhSummary = memHit.summary || firstCleanLine(memHit.translation, 72);
        part.zhLatencyMs = memHit.latencyMs || 0;
        part.zhCached = Boolean(memHit.cached);
        part.zhSampled = false;
        return;
      }

      if (!isActiveStep && !ctrl.inFlight && ctrl.blocks.length === 0 && part.zhText && !ctrl.fullRequested) {
        const pre = String(part.zhText).trim();
        if (pre) {
          ctrl.blocks = [pre];
          ctrl.cursor = norm.length;
          ctrl.isSampled = Boolean(part.zhSampled);
          ctrl.fullCompleted = !part.zhSampled;
          ctrl.pending = false;
          return;
        }
      }

      if (!isPageVisible()) {
        ctrl.sawHidden = true;
        if (isActiveStep) {
          ctrl.sawLive = true;
          ctrl.pendingWakeCatchUp = true;
        } else if (ctrl.blocks.length === 0) {
          part._zhFinishedWhileHidden = true;
        }
        return;
      }

      if (wakeSyncPending) {
        if (isActiveStep) ctrl.sawLive = true;
        return;
      }

      if (isActiveStep) {
        ctrl.sawLive = true;
        part._zhFinishedWhileHidden = false;
        ctrl.bgSkipped = false;
        ctrl.bgPartial = false;
        if (!ctrl.inFlight) {
          if (ctrl.pendingWakeCatchUp) {
            if (norm.length - ctrl.cursor >= 60) {
              ctrl.pendingWakeCatchUp = false;
              ctrl.catchUpLatest = true;
              ctrl.clearTimer();
              void ctrl.stepLiveOrTail();
            }
          } else if (!ctrl.sampleTimer) {
            const need = ctrl.cursor === 0 ? FIRST_BEAT_MIN_CHARS : 80;
            if (norm.length - ctrl.cursor >= need) void ctrl.stepLiveOrTail();
          } else if ((ctrl.timerMode === "pacing" || ctrl.timerMode === "fallback") && ctrl.cursor > 0 && norm.length - ctrl.cursor >= CATCHUP_BACKLOG_CHARS) {
            // 积压过长：不等定时器，立即追最新
            ctrl.clearTimer();
            void ctrl.stepLiveOrTail();
          } else if (ctrl.timerMode === "fallback" && ctrl.cursor > 0) {
            const sinceStart = ctrl.lastBeatStartedAt > 0 ? Date.now() - ctrl.lastBeatStartedAt : 0;
            const inOld = isInsideOldParagraph(norm, ctrl.cursor);
            const { completed } = extractParagraphSpans(norm, ctrl.cursor);
            const freshCount = inOld ? Math.max(0, completed.length - 1) : completed.length;
            if (sinceStart >= LIVE_MIN_PACING_MS && freshCount >= LIVE_PARAS_STEP) {
              ctrl.clearTimer();
              void ctrl.stepLiveOrTail();
            }
          }
        }
        return;
      }

      // 非流式已完成步骤
      const missedInBg = Boolean((part._zhMissedInBg || part._zhFinishedWhileHidden || ctrl.sawHidden) && !ctrl.fullCompleted);
      if (missedInBg) {
        if (opts.isTurnRunning && opts.isLatestThink && !ctrl.bgCatchUpDone && !ctrl.inFlight) {
          ctrl.bgCatchUpDone = true;
          ctrl.pendingWakeCatchUp = false;
          if (ctrl.blocks.length === 0 || norm.length - ctrl.cursor >= TAIL_MIN_CHARS) {
            ctrl.clearTimer();
            ctrl.catchUpLatest = true;
            void ctrl.stepLiveOrTail();
            return;
          }
          ctrl.syncPartSnapshot(true);
          return;
        }
        if (!ctrl.bgCacheChecked && ctrl.blocks.length === 0) {
          ctrl.bgCacheChecked = true;
          void fetchCacheOnlyThink(norm).then((hit) => {
            if (hit && ctrl.blocks.length === 0) {
              ctrl.blocks = [hit];
              ctrl.cursor = norm.length;
              ctrl.isSampled = false;
              ctrl.fullCompleted = true;
              ctrl.bgSkipped = false;
              ctrl.bgPartial = false;
              ctrl.syncPartSnapshot(false);
              ctrl.notifyImmediate();
            }
          });
        }
        ctrl.pendingWakeCatchUp = false;
        ctrl.bgSkipped = true;
        ctrl.bgPartial = ctrl.blocks.length > 0;
        ctrl.pending = false;
        return;
      }

      if (ctrl.sawLive) {
        if (ctrl.timerMode === "fallback" || ctrl.timerMode === "pacing") ctrl.clearTimer();
        if (!ctrl.inFlight && !ctrl.sampleTimer && !ctrl.fullRequested) {
          const rem = norm.slice(ctrl.cursor).trim();
          if (rem.length >= TAIL_MIN_CHARS) {
            void ctrl.stepLiveOrTail();
          } else if (ctrl.blocks.length > 0) {
            ctrl.syncPartSnapshot(true);
          } else if (opts.allowHistoryAuto) {
            ctrl.startHistoryTranslation(norm, false);
          }
        }
        return;
      }

      if (opts.showRaw || !opts.allowHistoryAuto) return;

      // 非流式步骤原文继续增长：绝不清空 blocks，直接增量补尾
      if (!ctrl.inFlight && !ctrl.historyQueued) {
        if (ctrl.blocks.length > 0) {
          if (norm.length >= ctrl.cursor + TAIL_MIN_CHARS) {
            void ctrl.stepLiveOrTail();
          }
        } else {
          ctrl.startHistoryTranslation(norm, false);
        }
      }
    },

    requestFullTranslation() {
      const norm = normalizeThinkText(ctrl.latestRaw || part.text);
      if (!norm) return;
      ctrl.fullRequested = true;
      ctrl.bgSkipped = false;
      ctrl.bgPartial = false;
      part._zhMissedInBg = false;
      part._zhFinishedWhileHidden = false;
      if (!needsThinkTranslation(norm)) {
        ctrl.blocks = [norm];
        ctrl.livePrefix = "";
        ctrl.liveDraft = "";
        ctrl.cursor = norm.length;
        ctrl.isSampled = false;
        ctrl.fullCompleted = true;
        ctrl.pending = false;
        ctrl.notifyImmediate();
        return;
      }
      ctrl.isSampled = false;
      ctrl.startHistoryTranslation(norm, true);
      ctrl.notifyImmediate();
    },

    requestConclusionTranslation() {
      const norm = normalizeThinkText(ctrl.latestRaw || part.text);
      if (!norm) return;
      ctrl.bgSkipped = false;
      ctrl.bgPartial = false;
      part._zhMissedInBg = false;
      part._zhFinishedWhileHidden = false;
      if (!needsThinkTranslation(norm)) {
        ctrl.syncNativeChinese(norm, false);
        ctrl.notifyImmediate();
        return;
      }
      ctrl.clearTimer();
      ctrl.catchUpLatest = true;
      void ctrl.stepLiveOrTail();
    },

    destroy() {
      ctrl.clearTimer();
      if (ctrl.resumeTimer) {
        clearTimeout(ctrl.resumeTimer);
        ctrl.resumeTimer = 0;
      }
      if (ctrl.rafId) {
        cancelAnimationFrame(ctrl.rafId);
        ctrl.rafId = 0;
      }
      ctrl.streamAbort?.abort();
      ctrl.streamAbort = null;
      ctrl.streamGen += 1;
      ctrl.historyJobGen += 1;
    },
  };
  return ctrl;
}

function ensureThinkController(part) {
  let ctrl = partControllers.get(part);
  if (!ctrl) {
    ctrl = createThinkController(part);
    partControllers.set(part, ctrl);
  }
  activeControllers.add(ctrl);
  return ctrl;
}

export function clearThinkControllers() {
  for (const ctrl of activeControllers) ctrl.destroy();
  activeControllers.clear();
  queuedItems.clear();
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = 0;
  }
}

export function syncThinkPartShowcase(part, rawText, opts = {}) {
  if (!part) return;
  const ctrl = ensureThinkController(part);
  ctrl.sync(rawText, Boolean(opts.isActiveStep), opts);
}

export function getThinkUiState(part) {
  if (!part) {
    return { text: "", streamingZh: false, pending: false, isSampled: false, bgSkipped: false, bgPartial: false, latencyMs: 0, cached: false, isTranslateMode: false };
  }
  const ctrl = partControllers.get(part);
  if (!ctrl) {
    const zh = String(part.zhText || "").trim();
    return {
      text: zh,
      streamingZh: false,
      pending: false,
      isSampled: Boolean(part.zhSampled),
      bgSkipped: Boolean(part._zhFinishedWhileHidden && !zh),
      bgPartial: false,
      latencyMs: Number(part.zhLatencyMs || 0),
      cached: Boolean(part.zhCached),
      isTranslateMode: false,
    };
  }
  return {
    text: ctrl.composeDisplay(),
    streamingZh: ctrl.streamingZh,
    pending: ctrl.pending,
    isSampled: ctrl.isSampled,
    bgSkipped: ctrl.bgSkipped,
    bgPartial: ctrl.bgPartial,
    latencyMs: ctrl.totalLatencyMs || Number(part.zhLatencyMs || 0),
    cached: Boolean(part.zhCached && !ctrl.totalLatencyMs),
    isTranslateMode: ctrl.mode === "translate",
  };
}

export function requestFullThinkTranslation(part, onUpdate) {
  if (!part) return;
  const ctrl = ensureThinkController(part);
  if (typeof onUpdate === "function") ctrl.onUpdate = onUpdate;
  ctrl.requestFullTranslation();
}

export function requestLatestSliceTranslation(part, onUpdate) {
  if (!part) return;
  const ctrl = ensureThinkController(part);
  if (typeof onUpdate === "function") ctrl.onUpdate = onUpdate;
  ctrl.requestConclusionTranslation();
}

export function pauseTranslationsForBackground() {
  if (lastHiddenAt === 0 || lastHiddenAt < lastVisibleAt) {
    lastHiddenAt = Date.now();
    hiddenCycles += 1;
  }
  if (wakeSyncTimer) {
    clearTimeout(wakeSyncTimer);
    wakeSyncTimer = 0;
  }
  wakeSyncPending = false;
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = 0;
  }
  queuedItems.clear();
  if (historyResumeTimer) {
    clearTimeout(historyResumeTimer);
    historyResumeTimer = 0;
  }
  for (const ctrl of activeControllers) ctrl.pauseForBackground();
  try {
    fetch("/api/translate/pause", {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: state.sessionId || "" }),
    }).catch(() => {});
  } catch {}
}

export function resumeTranslationsFromForeground() {
  if (!isPageVisible()) return;
  lastVisibleAt = Date.now();
  foregroundEpoch += 1;
  if (wakeSyncPending) return;
  for (const ctrl of activeControllers) ctrl.scheduleResume(40);
  if (historyQueue.length > 0) scheduleHistoryDrain(180);
}

// 兼容旧版导出接口
export function getLiveThinkZh(part) {
  return getThinkUiState(part).text;
}

export function driveIncrementalThinkTranslation(part, rawText, isActiveThink, onUpdate) {
  if (!part) return false;
  syncThinkPartShowcase(part, rawText, {
    isActiveStep: isActiveThink,
    isTurnRunning: isActiveThink,
    isLatestThink: true,
    isCheckpoint: true,
    compact: false,
    forceFull: false,
    showRaw: false,
    allowHistoryAuto: true,
    onUpdate,
  });
  return true;
}
