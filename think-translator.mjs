// OpenCode Go (DeepSeek V4.1 Flash) 思考过程与工具简述自动翻译服务
// 特性：SQLite 持久化缓存 + 思考/工具合批调用 + 429 指数退避重试 + 优先级调度 + 延迟统计
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const HOME = os.homedir();
const DEFAULT_ENDPOINT = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
const DEFAULT_KEY_FILE = process.env.OPENCODE_GO_KEY_FILE || path.join(HOME, '.config/opencode-go/api_key');
const DEFAULT_CONFIG_DIR = path.join(HOME, '.config/agy-ui');
const DEFAULT_CONFIG_FILE = path.join(DEFAULT_CONFIG_DIR, 'translate.json');
const DEFAULT_CACHE_DIR = path.join(HOME, '.cache/agy-ui');
const DEFAULT_DB_FILE = path.join(DEFAULT_CACHE_DIR, 'translations.db');

const MAX_CONCURRENCY = 2;
const MIN_DISPATCH_GAP_MS = 220;
const BATCH_COALESCE_MS = 140;
const MAX_TOOL_BATCH = 14;
const MAX_THINK_BATCH = 5;
const MAX_THINK_BATCH_CHARS = 3200;
const MAX_RETRIES_429 = 4;
const MAX_QUEUE_LEN = 120;
const MAX_CACHE_ROWS = 6000;
const MAX_THINK_CHARS = 16000;
const MAX_TOOL_CHARS = 300;
const LIVE_PRIORITY_HOLD_MS = 1800;

const DEFAULT_CONFIG = {
  enabled: process.env.AGY_TRANSLATE_THINK !== '0',
  translateTools: process.env.AGY_TRANSLATE_TOOLS !== '0',
  provider: 'opencode-go',
  model: 'deepseek-v4.1-flash',
  timeoutMs: 18000,
};

const THINK_SINGLE_PROMPT = [
  '直接将以下英文思考过程翻译为自然流畅的简体中文。',
  '要求：忠实完整翻译，保留代码标识符、文件名、路径、命令与版本号原文；只输出译文正文，不要加前言、引号或额外总结。',
].join('\n');

const THINK_INCREMENTAL_PROMPT = [
  '你是连续思考过程的增量中译器。仅将 <new> 标签内的新增英文内容翻译为自然流畅的简体中文，使其与 <prev_zh> 中的上文译文在术语和语气上自然衔接。',
  '严格要求：',
  '1. 只输出 <new> 对应的中文译文，绝对不要重复输出 <prev_zh> 中的任何内容。',
  '2. 保留代码标识符、文件名、路径、命令与版本号原文；不要加前言、XML 标签、引号或额外总结。',
].join('\n');

const THINK_BATCH_PROMPT = [
  '将输入的 JSON 字符串数组中的每一段英文思考过程逐条翻译为自然流畅的简体中文。',
  '要求：忠实完整翻译，保留代码标识符、文件名、路径、命令与版本号原文，不要合并、拆分或增删条数。',
  '只输出合法 JSON 对象：{"items":["第1条中文译文","第2条中文译文",...]}，数组长度必须与输入完全一致。',
].join('\n');

const TOOL_SINGLE_PROMPT = [
  '将以下英文开发工具操作简述译为简短自然的中文动作短语（4-18 字），保留文件名、插件名、命令或标识符原文。',
  '只输出中文短语本身，不要加引号或多余解释。',
].join('\n');

const TOOL_BATCH_PROMPT = [
  '将输入的 JSON 字符串数组中的英文开发工具操作简述逐条译为简短自然的中文动作短语（4-18 字），保留文件名、插件名、命令或标识符原文。',
  '只输出合法 JSON 对象：{"items":["第1条中文短语","第2条中文短语",...]}，数组长度必须与输入完全一致。',
].join('\n');

export function normalizeThinkText(raw) {
  return String(raw == null ? '' : raw)
    .replace(/<signature>[\s\S]*?(?:<\/signature>|$)/g, '')
    .replace(/\r\n/g, '\n')
    .trim();
}

export function normalizeToolText(raw) {
  return String(raw == null ? '' : raw)
    .replace(/\r\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function hashTranslateKey(kind, normalizedText) {
  const k = kind === 'tool' ? 'tool' : 'think';
  return crypto.createHash('sha256').update(`${k}\0${normalizedText}`).digest('hex').slice(0, 32);
}

export function firstCleanLine(text, maxLen = 72) {
  const cleaned = String(text || '')
    .replace(/\*\*/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[-*+]\s+/gm, '');
  const line = cleaned.split('\n').map((l) => l.trim()).find(Boolean) || '';
  return line.length > maxLen ? line.slice(0, maxLen - 1) + '…' : line;
}

export function needsThinkTranslation(normalizedText) {
  const s = normalizedText;
  if (!s) return false;
  const asciiWords = s.match(/[A-Za-z]{2,}/g) || [];
  if (asciiWords.length < 2) return false;
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinChars = asciiWords.join('').length;
  if (cjk >= 10 && cjk / Math.max(1, cjk + latinChars) > 0.42) return false;
  return true;
}

export function needsToolTranslation(normalizedText) {
  const s = normalizedText;
  if (!s || s.length > MAX_TOOL_CHARS) return false;
  if (/[\u4e00-\u9fff]/.test(s)) return false;
  if (/^(?:\/|~\/|\.\.?\/|https?:\/\/)/.test(s)) return false;
  if (/[|&;$`<>]/.test(s)) return false;
  if (!/[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(s)) return false;
  return true;
}

function stripCodeFence(raw) {
  let s = String(raw || '').trim();
  const m = s.match(/^```(?:json|markdown|text)?\s*([\s\S]*?)\s*```$/i);
  if (m) s = m[1].trim();
  return s;
}

function parsePlainThinkOutput(rawText) {
  let cleaned = stripCodeFence(rawText).trim();
  if (!cleaned) return null;
  // 兼容模型偶发返回 JSON
  if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
    try {
      const obj = JSON.parse(cleaned);
      if (obj && typeof obj === 'object') {
        const t = String(obj.translation || obj.text || obj.summary || '').trim();
        if (t) cleaned = t;
      }
    } catch {}
  }
  return {
    summary: firstCleanLine(cleaned, 72),
    translation: cleaned,
  };
}

function parsePlainToolOutput(rawText, fallbackRaw) {
  let cleaned = stripCodeFence(rawText).trim();
  if (!cleaned) return null;
  if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
    try {
      const obj = JSON.parse(cleaned);
      const t = String(obj?.summary || obj?.translation || obj?.item || '').trim();
      if (t) cleaned = t;
    } catch {}
  }
  cleaned = cleaned.replace(/^["'“”「」]+|["'“”「」]+$/g, '').trim();
  const single = firstCleanLine(cleaned, 48);
  if (single && single !== fallbackRaw) return { summary: single, translation: single };
  return null;
}

function parseBatchOutput(rawText, expectedLen) {
  const cleaned = stripCodeFence(rawText);
  try {
    const parsed = JSON.parse(cleaned);
    const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.items) ? parsed.items : null);
    if (arr && arr.length === expectedLen) {
      const out = arr.map((x) => String(x == null ? '' : x).trim());
      if (out.every(Boolean)) return out;
    }
  } catch {}
  return null;
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return 0;
  const num = Number(headerVal);
  if (Number.isFinite(num) && num > 0) return Math.min(30000, Math.round(num * 1000));
  const ts = Date.parse(headerVal);
  if (Number.isFinite(ts)) return Math.max(0, Math.min(30000, ts - Date.now()));
  return 0;
}

function isRateLimitError(err) {
  if (!err) return false;
  if (err.status === 429 || err.isRateLimit) return true;
  return /rate\s*limit|too\s*many\s*requests|429/i.test(String(err.message || ''));
}

export function createThinkTranslator({
  log = console.log,
  broadcast = () => {},
  keyFile = DEFAULT_KEY_FILE,
  configFile = DEFAULT_CONFIG_FILE,
  dbFile = DEFAULT_DB_FILE,
  endpoint = process.env.OPENCODE_GO_ENDPOINT || DEFAULT_ENDPOINT,
} = {}) {
  let config = loadConfig();
  let db = openCacheDb();
  let keyCache = { mtimeMs: -1, checkedAt: 0, key: '' };

  const inflight = new Map(); // inflightKey -> Promise
  const queue = [];           // { cacheKey, inflightKey, kind, text, sessionId, live, priority, broadcastOnDone, retries, resolve }
  let activeWorkers = 0;
  let activeLiveStreams = 0;
  let lastLiveStreamAt = 0;
  let pumpTimer = 0;
  let lastDispatchAt = 0;
  let rateLimitUntil = 0;
  let consecutiveRateLimits = 0;

  const stats = {
    cacheHits: 0,
    apiCalls: 0,
    batchedItems: 0,
    rateLimits: 0,
    errors: 0,
    lastLatencyMs: 0,
    avgLatencyMs: 0,
    totalLatencyMs: 0,
    lastAllowance: 0,
    totalAllowance: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    lastError: '',
    lastErrorAt: 0,
  };

  function recordUsage(usage) {
    if (!usage || typeof usage !== 'object') return;
    const allowance = Number(usage?.opencode?.allowance);
    if (Number.isFinite(allowance) && allowance > 0) {
      stats.lastAllowance = allowance;
      stats.totalAllowance += allowance;
    }
    const inTok = Number(usage?.opencode?.tokens?.input ?? usage?.prompt_tokens ?? 0);
    const outTok = Number(usage?.opencode?.tokens?.output ?? usage?.completion_tokens ?? 0);
    if (Number.isFinite(inTok) && inTok > 0) stats.totalInputTokens += inTok;
    if (Number.isFinite(outTok) && outTok > 0) stats.totalOutputTokens += outTok;
  }

  function loadConfig() {
    try {
      if (fs.existsSync(configFile)) {
        const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8')) || {};
        return {
          enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_CONFIG.enabled,
          translateTools: typeof parsed.translateTools === 'boolean' ? parsed.translateTools : DEFAULT_CONFIG.translateTools,
          provider: 'opencode-go',
          model: typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : DEFAULT_CONFIG.model,
          timeoutMs: clampTimeout(parsed.timeoutMs),
        };
      }
    } catch (e) {
      log('读取翻译配置失败:', e.message);
    }
    return { ...DEFAULT_CONFIG };
  }

  function clampTimeout(v) {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return DEFAULT_CONFIG.timeoutMs;
    return Math.max(4000, Math.min(45000, n));
  }

  function saveConfig(next) {
    const merged = {
      enabled: typeof next?.enabled === 'boolean' ? next.enabled : config.enabled,
      translateTools: typeof next?.translateTools === 'boolean' ? next.translateTools : config.translateTools,
      provider: 'opencode-go',
      model: typeof next?.model === 'string' && next.model.trim() ? next.model.trim() : config.model,
      timeoutMs: next?.timeoutMs != null ? clampTimeout(next.timeoutMs) : config.timeoutMs,
    };
    config = merged;
    try {
      fs.mkdirSync(path.dirname(configFile), { recursive: true });
      fs.writeFileSync(configFile, JSON.stringify(merged, null, 2), 'utf8');
    } catch (e) {
      log('保存翻译配置失败:', e.message);
    }
    return { ...config };
  }

  function readApiKey() {
    const envKey = String(process.env.OPENCODE_GO_API_KEY || '').trim();
    if (envKey) return envKey;
    const now = Date.now();
    if (now - keyCache.checkedAt < 5000 && keyCache.key) return keyCache.key;
    keyCache.checkedAt = now;
    try {
      if (!fs.existsSync(keyFile)) {
        keyCache.key = '';
        keyCache.mtimeMs = -1;
        return '';
      }
      const st = fs.statSync(keyFile);
      if (st.mtimeMs === keyCache.mtimeMs && keyCache.key) return keyCache.key;
      const raw = fs.readFileSync(keyFile, 'utf8').trim();
      keyCache.key = raw;
      keyCache.mtimeMs = st.mtimeMs;
      return raw;
    } catch {
      return '';
    }
  }

  function openCacheDb() {
    try {
      fs.mkdirSync(path.dirname(dbFile), { recursive: true });
      const inst = new DatabaseSync(dbFile);
      inst.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
      inst.exec(`
        CREATE TABLE IF NOT EXISTS translations (
          hash TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          summary TEXT NOT NULL,
          translation TEXT NOT NULL,
          latency_ms INTEGER DEFAULT 0,
          created_at INTEGER NOT NULL,
          last_used_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_translations_used ON translations(last_used_at);
      `);
      return inst;
    } catch (e) {
      log('初始化翻译缓存库失败:', e.message);
      return null;
    }
  }

  function getCached(hash) {
    if (!db || !hash) return null;
    try {
      const row = db.prepare('SELECT hash, kind, summary, translation, latency_ms FROM translations WHERE hash = ?').get(hash);
      if (!row) return null;
      db.prepare('UPDATE translations SET last_used_at = ? WHERE hash = ?').run(Date.now(), hash);
      stats.cacheHits += 1;
      const tr = row.translation || row.summary || '';
      const sum = row.kind === 'tool' ? (row.summary || tr) : firstCleanLine(tr, 72);
      return {
        key: row.hash,
        kind: row.kind,
        summary: sum,
        translation: tr,
        latencyMs: row.latency_ms || 0,
        cached: true,
      };
    } catch {
      return null;
    }
  }

  function putCached(hash, kind, summary, translation, latencyMs) {
    if (!db || !hash || (!summary && !translation)) return;
    const now = Date.now();
    try {
      db.prepare(`
        INSERT INTO translations (hash, kind, summary, translation, latency_ms, created_at, last_used_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(hash) DO UPDATE SET
          summary = excluded.summary,
          translation = excluded.translation,
          latency_ms = excluded.latency_ms,
          last_used_at = excluded.last_used_at
      `).run(hash, kind, summary || '', translation || '', Math.round(latencyMs || 0), now, now);

      const cnt = db.prepare('SELECT COUNT(*) AS c FROM translations').get()?.c || 0;
      if (cnt > MAX_CACHE_ROWS + 200) {
        db.prepare(`
          DELETE FROM translations WHERE hash IN (
            SELECT hash FROM translations ORDER BY last_used_at ASC LIMIT ?
          )
        `).run(cnt - MAX_CACHE_ROWS);
      }
    } catch {}
  }

  function getCacheCount() {
    if (!db) return 0;
    try {
      return db.prepare('SELECT COUNT(*) AS c FROM translations').get()?.c || 0;
    } catch {
      return 0;
    }
  }

  async function requestCompletion({ systemPrompt, userContent, sessionId, maxTokens, jsonMode = false }) {
    const key = readApiKey();
    if (!key) {
      throw new Error('未配置 ~/.config/opencode-go/api_key');
    }
    const body = {
      model: config.model || 'deepseek-v4.1-flash',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
      ],
      reasoning_effort: 'none',
      temperature: 0.2,
      max_tokens: maxTokens,
    };
    if (jsonMode) body.response_format = { type: 'json_object' };

    const t0 = Date.now();
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${key}`,
        'User-Agent': 'agy-bridge/1.0',
        'x-opencode-session': sessionId ? `agy-tr-${sessionId}` : 'agy-tr-default',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.timeoutMs || 18000),
    });
    const raw = await resp.text();
    if (!resp.ok) {
      let msg = `HTTP ${resp.status}`;
      try {
        const j = JSON.parse(raw);
        msg = j?.error?.message || j?.message || msg;
      } catch {}
      const err = new Error(msg);
      err.status = resp.status;
      err.retryAfterMs = parseRetryAfterMs(resp.headers.get('retry-after'));
      err.isRateLimit = resp.status === 429 || /rate\s*limit|too\s*many\s*requests/i.test(msg);
      throw err;
    }
    const data = JSON.parse(raw);
    const content = data?.choices?.[0]?.message?.content || '';
    const latencyMs = Date.now() - t0;

    consecutiveRateLimits = 0;
    rateLimitUntil = 0;
    stats.apiCalls += 1;
    stats.lastLatencyMs = latencyMs;
    stats.totalLatencyMs += latencyMs;
    stats.avgLatencyMs = Math.round(stats.totalLatencyMs / stats.apiCalls);
    recordUsage(data?.usage);

    return { content, latencyMs };
  }

  async function callSingleTask(task) {
    const isTool = task.kind === 'tool';
    const input = isTool ? task.text.slice(0, MAX_TOOL_CHARS) : task.text.slice(0, MAX_THINK_CHARS);
    const { content, latencyMs } = await requestCompletion({
      systemPrompt: isTool ? TOOL_SINGLE_PROMPT : THINK_SINGLE_PROMPT,
      userContent: input,
      sessionId: task.sessionId,
      maxTokens: isTool ? 80 : 2800,
      jsonMode: false,
    });
    const parsed = isTool ? parsePlainToolOutput(content, input) : parsePlainThinkOutput(content);
    if (!parsed) throw new Error('翻译返回格式异常');
    return { ...parsed, latencyMs };
  }

  async function callBatchedTasks(tasks) {
    const isTool = tasks[0].kind === 'tool';
    const inputs = tasks.map((t) => (isTool ? t.text.slice(0, MAX_TOOL_CHARS) : t.text.slice(0, MAX_THINK_CHARS)));
    const { content, latencyMs } = await requestCompletion({
      systemPrompt: isTool ? TOOL_BATCH_PROMPT : THINK_BATCH_PROMPT,
      userContent: JSON.stringify(inputs),
      sessionId: tasks[0].sessionId,
      maxTokens: isTool ? Math.min(900, tasks.length * 48 + 80) : 3200,
      jsonMode: true,
    });
    const arr = parseBatchOutput(content, tasks.length);
    if (!arr) {
      const err = new Error('batch_parse_mismatch');
      err.isBatchMismatch = true;
      throw err;
    }
    stats.batchedItems += tasks.length;
    return {
      latencyMs,
      results: arr.map((raw, i) => {
        const clean = isTool
          ? firstCleanLine(raw.replace(/^["'“”「」]+|["'“”「」]+$/g, '').trim(), 48)
          : raw.trim();
        return {
          summary: isTool ? (clean || inputs[i]) : firstCleanLine(clean, 72),
          translation: clean || inputs[i],
        };
      }),
    };
  }

  function insertIntoQueue(item) {
    let inserted = false;
    for (let i = 0; i < queue.length; i++) {
      if ((queue[i].priority || 0) < (item.priority || 0)) {
        queue.splice(i, 0, item);
        inserted = true;
        break;
      }
    }
    if (!inserted) queue.push(item);
  }

  function finishTaskOk(task, out, latencyMs) {
    const res = {
      ok: true,
      key: task.cacheKey,
      kind: task.kind,
      summary: out.summary,
      translation: out.translation,
      latencyMs,
      cached: false,
      live: Boolean(task.live),
    };
    if (!task.live) {
      putCached(task.cacheKey, task.kind, out.summary, out.translation, latencyMs);
    }
    if (task.broadcastOnDone) {
      broadcast({
        jsonrpc: '2.0',
        method: 'agy/translation',
        params: {
          sessionId: task.sessionId || '',
          key: task.cacheKey,
          kind: task.kind,
          summary: out.summary,
          translation: out.translation,
          latencyMs,
          cached: false,
          live: Boolean(task.live),
        },
      });
    }
    inflight.delete(task.inflightKey);
    task.resolve(res);
  }

  function finishTaskFail(task, errorMsg) {
    if (task.broadcastOnDone) {
      broadcast({
        jsonrpc: '2.0',
        method: 'agy/translation',
        params: {
          sessionId: task.sessionId || '',
          key: task.cacheKey,
          kind: task.kind,
          failed: true,
          error: errorMsg,
          live: Boolean(task.live),
        },
      });
    }
    inflight.delete(task.inflightKey);
    task.resolve({ ok: false, key: task.cacheKey, kind: task.kind, error: errorMsg });
  }

  function takeNextWorkUnit() {
    if (queue.length === 0) return null;
    const head = queue.shift();

    // 实时单条或高优新思考（priority >= 90）单独直出，延迟最低
    if (head.live || (head.kind === 'think' && (head.priority || 0) >= 90)) {
      return [head];
    }

    if (head.kind === 'tool') {
      const batch = [head];
      for (let i = 0; i < queue.length && batch.length < MAX_TOOL_BATCH; ) {
        if (queue[i].kind === 'tool' && !queue[i].live) {
          batch.push(queue.splice(i, 1)[0]);
        } else {
          i += 1;
        }
      }
      return batch;
    }

    // 历史/队列中积压的多条短思考可合批减少 RPM
    if (head.kind === 'think' && head.text.length <= 1000) {
      const batch = [head];
      let totalChars = head.text.length;
      for (let i = 0; i < queue.length && batch.length < MAX_THINK_BATCH; ) {
        const cand = queue[i];
        if (
          cand.kind === 'think' &&
          !cand.live &&
          (cand.priority || 0) < 90 &&
          cand.text.length <= 1000 &&
          totalChars + cand.text.length <= MAX_THINK_BATCH_CHARS
        ) {
          batch.push(queue.splice(i, 1)[0]);
          totalChars += cand.text.length;
        } else {
          i += 1;
        }
      }
      return batch;
    }

    return [head];
  }

  function schedulePump(delayMs = 0) {
    if (pumpTimer) {
      if (delayMs > 0) return;
      clearTimeout(pumpTimer);
      pumpTimer = 0;
    }
    const ms = Math.max(0, Math.round(delayMs));
    pumpTimer = setTimeout(() => {
      pumpTimer = 0;
      pumpQueue();
    }, ms);
  }

  function pumpQueue() {
    if (queue.length === 0) return;
    const now = Date.now();

    // 限流冷却中：暂停发请求，等冷却结束自动恢复
    if (rateLimitUntil > now) {
      schedulePump(rateLimitUntil - now + 40);
      return;
    }

    // 实时思路流式翻译优先：当有实时流正在进行或刚结束 1.8s 内，让低优先级历史/工具队列避让，绝不抢占配额
    const head = queue[0];
    const headPrio = head?.priority || 0;
    if (headPrio < 50 && (activeLiveStreams > 0 || now - lastLiveStreamAt < LIVE_PRIORITY_HOLD_MS)) {
      const holdWait = activeLiveStreams > 0 ? 600 : Math.max(200, LIVE_PRIORITY_HOLD_MS - (now - lastLiveStreamAt) + 40);
      schedulePump(holdWait);
      return;
    }

    // 限流刚恢复期间先降为单并发探路
    const maxWorkers = consecutiveRateLimits > 0 ? 1 : MAX_CONCURRENCY;
    if (activeWorkers >= maxWorkers) return;

    // 请求间最小节流间隔，避免瞬间 burst 触发 429
    const sinceLast = now - lastDispatchAt;
    if (sinceLast < MIN_DISPATCH_GAP_MS) {
      schedulePump(MIN_DISPATCH_GAP_MS - sinceLast + 15);
      return;
    }

    // 非高优的批量项（工具或短历史思路）稍等 140ms 凑齐同批再合并发送，大幅降低 RPM
    const canCoalesceTool = head.kind === 'tool' && !head.live && queue.length < MAX_TOOL_BATCH;
    const canCoalesceThink = head.kind === 'think' && !head.live && headPrio < 90 && head.text.length <= 1000 && queue.length < MAX_THINK_BATCH;
    if (canCoalesceTool || canCoalesceThink) {
      const age = now - (head.enqueuedAt || now);
      if (age < BATCH_COALESCE_MS) {
        schedulePump(BATCH_COALESCE_MS - age + 10);
        return;
      }
    }

    const tasks = takeNextWorkUnit();
    if (!tasks || tasks.length === 0) return;

    activeWorkers += 1;
    lastDispatchAt = Date.now();

    (async () => {
      try {
        if (tasks.length === 1) {
          const out = await callSingleTask(tasks[0]);
          finishTaskOk(tasks[0], out, out.latencyMs);
        } else {
          const out = await callBatchedTasks(tasks);
          for (let i = 0; i < tasks.length; i++) {
            finishTaskOk(tasks[i], out.results[i], out.latencyMs);
          }
        }
      } catch (e) {
        if (e?.isBatchMismatch && tasks.length > 1) {
          // 批量 JSON 返回条数不匹配时，安全拆回单条（提升优先级以免丢单）
          for (const t of tasks) {
            t.priority = Math.max(t.priority || 0, 92);
            insertIntoQueue(t);
          }
        } else if (isRateLimitError(e)) {
          stats.rateLimits += 1;
          consecutiveRateLimits = Math.min(6, consecutiveRateLimits + 1);
          const backoffMs = e.retryAfterMs || Math.min(25000, 3000 * Math.pow(2, consecutiveRateLimits - 1));
          rateLimitUntil = Math.max(rateLimitUntil, Date.now() + backoffMs);
          stats.lastError = `限流退避 ${(backoffMs / 1000).toFixed(1)}s (${e.message || '429'})`;
          stats.lastErrorAt = Date.now();

          for (const t of tasks) {
            if (!t.live && (t.retries || 0) < MAX_RETRIES_429) {
              t.retries = (t.retries || 0) + 1;
              insertIntoQueue(t);
            } else {
              stats.errors += 1;
              finishTaskFail(t, e?.message || 'Rate limit exceeded');
            }
          }
        } else {
          stats.errors += 1;
          stats.lastError = e?.message || '翻译失败';
          stats.lastErrorAt = Date.now();
          for (const t of tasks) {
            finishTaskFail(t, stats.lastError);
          }
        }
      } finally {
        activeWorkers -= 1;
        if (queue.length > 0) {
          const wait = Math.max(
            rateLimitUntil > Date.now() ? rateLimitUntil - Date.now() + 40 : 0,
            MIN_DISPATCH_GAP_MS
          );
          schedulePump(wait);
        }
      }
    })();

    // 如果还能继续并发且队列非空，按节流间隔再泵一次
    if (activeWorkers < maxWorkers && queue.length > 0) {
      schedulePump(MIN_DISPATCH_GAP_MS);
    }
  }

  function enqueueTranslation({ cacheKey, kind, text, sessionId, live = false, priority = 0, broadcastOnDone = false }) {
    const inflightKey = live ? `live:${cacheKey}` : cacheKey;
    if (inflight.has(inflightKey)) {
      // 如果已在队列中等待且本次请求优先级更高，顺便提升其优先级
      const queued = queue.find((q) => q.inflightKey === inflightKey);
      if (queued && priority > (queued.priority || 0)) {
        queued.priority = priority;
        queue.sort((a, b) => (b.priority || 0) - (a.priority || 0));
      }
      return inflight.get(inflightKey);
    }

    const p = new Promise((resolve) => {
      if (queue.length >= MAX_QUEUE_LEN) {
        let dropIdx = -1;
        for (let i = queue.length - 1; i >= 0; i--) {
          if ((queue[i].priority || 0) <= priority) {
            dropIdx = i;
            break;
          }
        }
        if (dropIdx >= 0) {
          const dropped = queue.splice(dropIdx, 1)[0];
          finishTaskFail(dropped, 'queued_evicted');
        } else {
          inflight.delete(inflightKey);
          return resolve({ ok: false, key: cacheKey, kind, error: 'queue_full' });
        }
      }
      const item = {
        cacheKey,
        inflightKey,
        kind,
        text,
        sessionId,
        live,
        priority,
        broadcastOnDone,
        retries: 0,
        enqueuedAt: Date.now(),
        resolve,
      };
      insertIntoQueue(item);
      pumpQueue();
    });

    inflight.set(inflightKey, p);
    return p;
  }

  async function translateSingle({ text, kind = 'think', sessionId = '', live = false, cacheOnly = false, priority = 90, broadcastOnDone = false } = {}) {
    const k = kind === 'tool' ? 'tool' : 'think';
    const norm = k === 'tool' ? normalizeToolText(text) : normalizeThinkText(text);
    if (!norm) return { ok: true, key: '', kind: k, summary: '', translation: '', skipped: 'empty' };

    const cacheKey = hashTranslateKey(k, norm);
    const shouldTranslate = k === 'tool' ? needsToolTranslation(norm) : needsThinkTranslation(norm);
    if (!shouldTranslate) {
      return {
        ok: true,
        key: cacheKey,
        kind: k,
        summary: firstCleanLine(norm, 72),
        translation: norm,
        skipped: 'already_zh_or_non_text',
      };
    }

    if (!config.enabled || (k === 'tool' && !config.translateTools)) {
      return { ok: false, key: cacheKey, kind: k, error: 'disabled' };
    }
    if (!readApiKey()) {
      return { ok: false, key: cacheKey, kind: k, error: 'no_api_key' };
    }

    if (!live) {
      const hit = getCached(cacheKey);
      if (hit) return { ok: true, ...hit };
    }
    if (cacheOnly) {
      return { ok: true, key: cacheKey, kind: k, miss: true, cached: false };
    }

    return enqueueTranslation({ cacheKey, kind: k, text: norm, sessionId, live, priority, broadcastOnDone });
  }

  function translateBatch({ items = [], sessionId = '' } = {}) {
    const list = Array.isArray(items) ? items.slice(0, 60) : [];
    const hits = [];
    const pendingKeys = [];
    const seen = new Set();

    const available = Boolean(readApiKey());
    for (const rawItem of list) {
      const k = rawItem?.kind === 'tool' ? 'tool' : 'think';
      const norm = k === 'tool' ? normalizeToolText(rawItem?.text) : normalizeThinkText(rawItem?.text);
      if (!norm) continue;
      const cacheKey = hashTranslateKey(k, norm);
      if (seen.has(cacheKey)) continue;
      seen.add(cacheKey);

      const shouldTranslate = k === 'tool' ? needsToolTranslation(norm) : needsThinkTranslation(norm);
      if (!shouldTranslate) {
        hits.push({
          key: cacheKey,
          kind: k,
          summary: firstCleanLine(norm, 72),
          translation: norm,
          skipped: 'already_zh_or_non_text',
        });
        continue;
      }

      const cached = getCached(cacheKey);
      if (cached) {
        hits.push(cached);
        continue;
      }

      if (!config.enabled || (k === 'tool' && !config.translateTools) || !available) {
        continue;
      }

      const prio = Number(rawItem?.priority ?? (k === 'think' ? 20 : 2)) || (k === 'think' ? 20 : 2);
      pendingKeys.push(cacheKey);
      enqueueTranslation({
        cacheKey,
        kind: k,
        text: norm,
        sessionId,
        live: false,
        priority: prio,
        broadcastOnDone: true,
      });
    }

    return { ok: true, available, enabled: config.enabled, hits, pendingKeys };
  }

  function pretranslateThink({ text, sessionId = '', priority = 100 } = {}) {
    if (!config.enabled || !readApiKey()) return;
    const norm = normalizeThinkText(text);
    if (!norm || !needsThinkTranslation(norm)) return;
    const cacheKey = hashTranslateKey('think', norm);
    if (getCached(cacheKey)) return;
    enqueueTranslation({
      cacheKey,
      kind: 'think',
      text: norm,
      sessionId,
      live: false,
      priority,
      broadcastOnDone: true,
    });
  }

  function pretranslateToolSummary({ text, sessionId = '', priority = 10 } = {}) {
    if (!config.enabled || !config.translateTools || !readApiKey()) return;
    const norm = normalizeToolText(text);
    if (!norm || !needsToolTranslation(norm)) return;
    const cacheKey = hashTranslateKey('tool', norm);
    if (getCached(cacheKey)) return;
    enqueueTranslation({
      cacheKey,
      kind: 'tool',
      text: norm,
      sessionId,
      live: false,
      priority,
      broadcastOnDone: true,
    });
  }

  function getStatus() {
    const cooldownMs = Math.max(0, rateLimitUntil - Date.now());
    return {
      enabled: config.enabled,
      translateTools: config.translateTools,
      available: Boolean(readApiKey()),
      provider: config.provider,
      model: config.model,
      timeoutMs: config.timeoutMs,
      cacheCount: getCacheCount(),
      inFlight: activeWorkers,
      queued: queue.length,
      cooldownMs,
      stats: {
        cacheHits: stats.cacheHits,
        apiCalls: stats.apiCalls,
        batchedItems: stats.batchedItems,
        rateLimits: stats.rateLimits,
        errors: stats.errors,
        lastLatencyMs: stats.lastLatencyMs,
        avgLatencyMs: stats.avgLatencyMs,
        lastAllowance: stats.lastAllowance,
        totalAllowance: Number(stats.totalAllowance.toFixed(6)),
        totalInputTokens: stats.totalInputTokens,
        totalOutputTokens: stats.totalOutputTokens,
        lastError: stats.lastError,
        lastErrorAt: stats.lastErrorAt,
      },
    };
  }

  async function streamTranslateSegment({ text, contextZh = '', sessionId = '', signal, onDelta } = {}) {
    const norm = normalizeThinkText(text);
    if (!norm) return { ok: true, translation: '', summary: '', latencyMs: 0, skipped: 'empty' };
    if (!needsThinkTranslation(norm)) {
      if (typeof onDelta === 'function') onDelta(norm);
      return { ok: true, translation: norm, summary: firstCleanLine(norm, 72), latencyMs: 0, skipped: 'already_zh' };
    }
    if (!config.enabled) return { ok: false, error: 'disabled' };
    const key = readApiKey();
    if (!key) return { ok: false, error: 'no_api_key' };

    if (signal?.aborted) return { ok: false, aborted: true, error: 'aborted' };

    // 若全局处于限流冷却期，短等待（<=2.5s）直接续发，长冷却立刻告知前端调度退避避免挂死连接
    const waitMs = rateLimitUntil - Date.now();
    if (waitMs > 0) {
      if (waitMs > 2500) {
        return { ok: false, rateLimited: true, retryAfterMs: waitMs, error: `限流冷却中 (${(waitMs / 1000).toFixed(1)}s)` };
      }
      await new Promise((r) => {
        if (!signal) {
          setTimeout(r, waitMs);
          return;
        }
        const onAbort = () => {
          clearTimeout(t);
          r();
        };
        const t = setTimeout(() => {
          signal.removeEventListener('abort', onAbort);
          r();
        }, waitMs);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      if (signal?.aborted) return { ok: false, aborted: true, error: 'aborted' };
    }

    const input = norm.slice(0, MAX_THINK_CHARS);
    const prevCtx = String(contextZh || '').trim().slice(-240);
    const systemPrompt = prevCtx ? THINK_INCREMENTAL_PROMPT : THINK_SINGLE_PROMPT;
    const userContent = prevCtx ? `<prev_zh>\n${prevCtx}\n</prev_zh>\n<new>\n${input}\n</new>` : input;

    const body = {
      model: config.model || 'deepseek-v4.1-flash',
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
      ],
      reasoning_effort: 'none',
      temperature: 0.2,
      max_tokens: 2400,
    };

    const t0 = Date.now();
    const timeoutSig = AbortSignal.timeout(Math.max(26000, config.timeoutMs || 18000));
    const combinedSig = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;

    activeLiveStreams += 1;
    lastLiveStreamAt = Date.now();
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`,
          'User-Agent': 'agy-bridge/1.0',
          'x-opencode-session': sessionId ? `agy-tr-${sessionId}` : 'agy-tr-default',
        },
        body: JSON.stringify(body),
        signal: combinedSig,
      });

      if (!resp.ok || !resp.body) {
        const raw = await resp.text().catch(() => '');
        let msg = `HTTP ${resp.status}`;
        try {
          const j = JSON.parse(raw);
          msg = j?.error?.message || j?.message || msg;
        } catch {}
        const rl = resp.status === 429 || /rate\s*limit|too\s*many\s*requests/i.test(msg);
        if (rl) {
          stats.rateLimits += 1;
          consecutiveRateLimits = Math.min(6, consecutiveRateLimits + 1);
          const backoffMs = parseRetryAfterMs(resp.headers.get('retry-after')) || Math.min(20000, 2500 * Math.pow(2, consecutiveRateLimits - 1));
          rateLimitUntil = Math.max(rateLimitUntil, Date.now() + backoffMs);
          stats.lastError = `限流退避 ${(backoffMs / 1000).toFixed(1)}s (${msg})`;
          stats.lastErrorAt = Date.now();
          return { ok: false, rateLimited: true, retryAfterMs: backoffMs, error: msg };
        }
        stats.errors += 1;
        stats.lastError = msg;
        stats.lastErrorAt = Date.now();
        return { ok: false, error: msg };
      }

      const decoder = new TextDecoder();
      let buf = '';
      let full = '';
      for await (const rawChunk of resp.body) {
        lastLiveStreamAt = Date.now();
        buf += decoder.decode(rawChunk, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const j = JSON.parse(payload);
            if (j?.usage) recordUsage(j.usage);
            const delta = j?.choices?.[0]?.delta?.content || '';
            if (delta) {
              full += delta;
              if (typeof onDelta === 'function') onDelta(delta);
            }
          } catch {}
        }
      }

      const cleaned = stripCodeFence(full).trim();
      const latencyMs = Date.now() - t0;
      consecutiveRateLimits = 0;
      rateLimitUntil = 0;
      stats.apiCalls += 1;
      stats.lastLatencyMs = latencyMs;
      stats.totalLatencyMs += latencyMs;
      stats.avgLatencyMs = Math.round(stats.totalLatencyMs / stats.apiCalls);

      return {
        ok: true,
        translation: cleaned,
        summary: firstCleanLine(cleaned, 72),
        latencyMs,
      };
    } catch (e) {
      if (signal?.aborted || e?.name === 'AbortError' && signal?.aborted) {
        return { ok: false, aborted: true, error: 'aborted' };
      }
      stats.errors += 1;
      stats.lastError = e?.message || '流式翻译失败';
      stats.lastErrorAt = Date.now();
      return { ok: false, error: stats.lastError };
    } finally {
      activeLiveStreams = Math.max(0, activeLiveStreams - 1);
      lastLiveStreamAt = Date.now();
      if (queue.length > 0 && activeLiveStreams === 0) {
        schedulePump(LIVE_PRIORITY_HOLD_MS);
      }
    }
  }

  function saveFinalizedTranslation({ kind = 'think', text = '', translation = '', latencyMs = 0, sessionId = '', broadcastOnDone = true } = {}) {
    const k = kind === 'tool' ? 'tool' : 'think';
    const norm = k === 'tool' ? normalizeToolText(text) : normalizeThinkText(text);
    const tr = String(translation || '').trim();
    if (!norm || !tr) return { ok: false, error: 'empty' };
    const cacheKey = hashTranslateKey(k, norm);
    const summary = k === 'tool' ? firstCleanLine(tr, 48) : firstCleanLine(tr, 72);
    putCached(cacheKey, k, summary, tr, latencyMs);
    if (broadcastOnDone) {
      broadcast({
        jsonrpc: '2.0',
        method: 'agy/translation',
        params: {
          sessionId: sessionId || '',
          key: cacheKey,
          kind: k,
          summary,
          translation: tr,
          latencyMs: Math.round(latencyMs || 0),
          cached: false,
          live: false,
        },
      });
    }
    return { ok: true, key: cacheKey, kind: k, summary, translation: tr };
  }

  function cancelQueued({ sessionId = '', kinds = ['think', 'tool'] } = {}) {
    const kindSet = new Set(Array.isArray(kinds) ? kinds : ['think', 'tool']);
    let cancelled = 0;
    for (let i = queue.length - 1; i >= 0; i--) {
      const item = queue[i];
      if (sessionId && item.sessionId && item.sessionId !== sessionId) continue;
      if (!kindSet.has(item.kind)) continue;
      queue.splice(i, 1);
      inflight.delete(item.inflightKey);
      cancelled += 1;
      try {
        item.resolve({ ok: false, aborted: true, key: item.cacheKey, kind: item.kind, error: 'background_paused' });
      } catch {}
    }
    return { ok: true, cancelled };
  }

  function close() {
    if (pumpTimer) {
      clearTimeout(pumpTimer);
      pumpTimer = 0;
    }
    try { if (db) db.close(); } catch {}
    db = null;
  }

  return {
    getConfig: () => ({ ...config }),
    saveConfig,
    getStatus,
    translateSingle,
    translateBatch,
    streamTranslateSegment,
    saveFinalizedTranslation,
    pretranslateThink,
    pretranslateToolSummary,
    cancelQueued,
    close,
  };
}
