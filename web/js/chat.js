import { $, el, esc, svgIcon, fmtSize, fmtDuration, haptic, toast, copyText, shouldReduceMotion, state, settings } from "./state.js";
import { md, markdownToPlainText, renderDiffHtml, buildUnifiedDiff, isUnifiedDiffText } from "./markdown.js";
import {
  clearThinkControllers, computeTranslateKey, firstCleanLine, getCachedTranslation,
  getForegroundEpoch, getThinkUiState, isKeyPendingTranslation, isPageVisible,
  isTranslateBackendUnavailable, needsThinkTranslation, needsToolTranslation,
  normalizeThinkText, normalizeToolText, onTranslationsUpdated, requestFullThinkTranslation,
  requestLatestSliceTranslation, requestTranslation, selectGroupReasoningSteps,
  splitThoughtDisplayParts, syncThinkPartShowcase
} from "./translate.js";

const nodes = new Map();
let loadingHintTimer = 0;
let msgById = Object.create(null);
let activeAssistant = null;
let msgIdSeq = 0;
let hooks = {
  openImageViewer: () => {},
  updateComposerState: () => {},
  syncViewport: () => {},
  onReusePrompt: () => {},
  onRegenerate: () => {},
  onRefreshHeader: () => {},
  openDocPath: () => {},
  openMsgInSidebar: () => {},
};

export function setChatHooks(next) {
  hooks = Object.assign(hooks, next || {});
}

export function nextId(prefix = "m") {
  return `${prefix}_${++msgIdSeq}_${Date.now()}`;
}

export function getActiveAssistant() { return activeAssistant; }
export function setActiveAssistant(a) { activeAssistant = a; }
export function getNode(id) { return nodes.get(id); }
export function registerMsg(msg) { msgById[msg.id] = msg; }
export function removeMsgDOM(id) {
  const n = nodes.get(id);
  if (n?.el) n.el.remove();
  nodes.delete(id);
  delete msgById[id];
  if (activeAssistant && activeAssistant.id === id) activeAssistant = null;
}

// ---------- Scroll Following ----------
const FOLLOW_RESTORE_PX = 28;
const FOLLOW_LEAVE_PX = 64;
const FOLLOW_SHOW_PX = 120;
let programmaticScroll = false;
let userScrollUntil = 0;
let smoothScrollRaf = 0;

function cancelSmoothScroll() {
  if (smoothScrollRaf) {
    cancelAnimationFrame(smoothScrollRaf);
    smoothScrollRaf = 0;
  }
}

function bottomGap() {
  const chat = $("chat");
  return chat.scrollHeight - chat.scrollTop - chat.clientHeight;
}
let lastToBottomShow = false;
function updateToBottom() {
  const show = !state.follow && bottomGap() > FOLLOW_SHOW_PX;
  if (show === lastToBottomShow) return;
  lastToBottomShow = show;
  const btn = $("toBottom");
  if (!btn) return;
  if (show) btn.classList.remove("hidden");
  btn.classList.toggle("is-visible", show);
  btn.setAttribute("aria-hidden", show ? "false" : "true");
  window.LiquidGlass?.refresh(btn);
}
function setChatScroll(top) {
  cancelSmoothScroll();
  programmaticScroll = true;
  $("chat").scrollTop = top;
  setTimeout(() => { programmaticScroll = false; }, 90);
}
export function maybeFollow() {
  if (!state.follow || Date.now() < userScrollUntil) { updateToBottom(); return; }
  requestAnimationFrame(() => {
    if (!state.follow) return;
    setChatScroll($("chat").scrollHeight);
    updateToBottom();
  });
}
export function forceFollow() {
  state.follow = true;
  userScrollUntil = 0;
  requestAnimationFrame(() => {
    setChatScroll($("chat").scrollHeight);
    updateToBottom();
  });
}
export function smoothScrollToBottom() {
  if (shouldReduceMotion()) { forceFollow(); return; }
  const chat = $("chat");
  if (!chat) return;
  cancelSmoothScroll();
  state.follow = true;
  userScrollUntil = 0;
  updateToBottom();
  const startTop = chat.scrollTop;
  const maxTop = Math.max(0, chat.scrollHeight - chat.clientHeight);
  const dist = maxTop - startTop;
  if (dist <= 4) { setChatScroll(chat.scrollHeight); return; }
  const duration = Math.min(380, Math.max(220, dist * 0.25));
  const t0 = performance.now();
  const step = (now) => {
    const p = Math.min(1, (now - t0) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    programmaticScroll = true;
    chat.scrollTop = startTop + (Math.max(0, chat.scrollHeight - chat.clientHeight) - startTop) * eased;
    if (p < 1) {
      smoothScrollRaf = requestAnimationFrame(step);
    } else {
      smoothScrollRaf = 0;
      setTimeout(() => { programmaticScroll = false; }, 60);
      updateToBottom();
    }
  };
  smoothScrollRaf = requestAnimationFrame(step);
}

export function initChatScroll() {
  const chat = $("chat");
  let lastChatTop = chat.scrollTop;
  let chatTouchY = 0;
  let chatPointerDown = false;
  chat.addEventListener("scroll", () => {
    const cur = chat.scrollTop;
    if (programmaticScroll) {
      lastChatTop = cur;
      updateToBottom();
      return;
    }
    const gap = bottomGap();
    if (cur < lastChatTop - 3) {
      state.follow = false;
    } else if (!chatPointerDown && gap <= FOLLOW_RESTORE_PX) {
      state.follow = true;
    } else if (gap > FOLLOW_LEAVE_PX) {
      state.follow = false;
    }
    lastChatTop = cur;
    updateToBottom();
  }, { passive: true });
  chat.addEventListener("touchstart", (e) => {
    chatPointerDown = true;
    chatTouchY = e.touches?.[0]?.clientY ?? 0;
    cancelSmoothScroll();
    userScrollUntil = Date.now() + 700;
  }, { passive: true });
  chat.addEventListener("touchmove", (e) => {
    const y = e.touches?.[0]?.clientY ?? 0;
    if (chatTouchY && y - chatTouchY > 4) state.follow = false;
    cancelSmoothScroll();
    userScrollUntil = Date.now() + 700;
    updateToBottom();
  }, { passive: true });
  const endChatTouch = () => {
    chatPointerDown = false;
    if (bottomGap() <= FOLLOW_RESTORE_PX && !state.follow) {
      state.follow = true;
      updateToBottom();
    }
  };
  chat.addEventListener("touchend", endChatTouch, { passive: true });
  chat.addEventListener("touchcancel", endChatTouch, { passive: true });
  chat.addEventListener("wheel", (e) => {
    if (e.deltaY < 0) { cancelSmoothScroll(); state.follow = false; userScrollUntil = Date.now() + 700; updateToBottom(); }
  }, { passive: true });
  $("toBottom").addEventListener("click", smoothScrollToBottom);
}

// ---------- Tool Cards ----------
function toolKind(name, rawKind) {
  const n = String(name == null ? "" : name).trim().toLowerCase();
  const rk = String(rawKind == null ? "" : rawKind).trim().toLowerCase();
  if (rk === "edit" || rk === "write") return "write";
  if (/^(bash|shell|sh|zsh|exec|command|terminal|run|process)/.test(n)) return "bash";
  if (/^(read|cat|view|open_file|view_file)/.test(n)) return "read";
  if (/^(write|edit|patch|apply|create|mkdir|mv|cp|remove|rm|replace|multi_replace)/.test(n)) return "write";
  if (/^(glob|ls|list|find)/.test(n)) return "glob";
  if (/^(grep|rg|search|findstr)/.test(n)) return "search";
  if (/^(web|fetch|http|browse|curl|url)/.test(n)) return "web";
  return "other";
}
const TOOL_ICONS = { bash: "terminal", read: "file-text", write: "pen", glob: "folder", search: "search", web: "globe", other: "tool" };

function normalizeToolStatus(st) {
  const s = String(st || "").toLowerCase();
  if (s === "completed" || s === "done" || s === "succeeded") return "done";
  if (s === "failed" || s === "error") return "error";
  if (s === "cancelled" || s === "canceled") return "cancelled";
  return "running";
}

export function extractToolOutput(u) {
  if (!u) return "";
  if (u.rawOutput && typeof u.rawOutput.output === "string") return u.rawOutput.output;
  if (typeof u.rawOutput === "string") return u.rawOutput;
  if (Array.isArray(u.content) && u.content.length) {
    const parts = u.content.map((c) => {
      if (c?.type === "diff") return "";
      if (c?.content && typeof c.content.text === "string") return c.content.text;
      if (c && typeof c.text === "string") return c.text;
      return JSON.stringify(c);
    }).filter(Boolean);
    return parts.join("\n");
  }
  if (u.rawOutput) return JSON.stringify(u.rawOutput, null, 2);
  return "";
}

export function extractToolInput(u) {
  if (!u) return "";
  const src = u.rawInput || u.args;
  if (!src) return "";
  if (typeof src === "string") return src;
  try { return JSON.stringify(src, null, 2); } catch { return ""; }
}

export function extractToolSummary(u) {
  if (!u) return "";
  if (u.args?.toolSummary) return u.args.toolSummary;
  if (u.title) return u.title;
  if (u.args?.CommandLine) return u.args.CommandLine;
  if (u.args?.Path) return u.args.Path;
  if (u.rawInput?.CommandLine) return u.rawInput.CommandLine;
  if (u.rawInput?.Path) return u.rawInput.Path;
  if (u.rawInput?.TargetFile) return u.rawInput.TargetFile;
  if (u.rawInput?.file_path) return u.rawInput.file_path;
  if (u.rawInput?.path) return u.rawInput.path;
  if (Array.isArray(u.content)) {
    const d = u.content.find((c) => c?.type === "diff" && (c.path || c.file));
    if (d) return d.path || d.file;
  }
  return "";
}

export function extractToolDiff(u) {
  if (!u) return "";
  const src = u.rawInput || u.args || {};
  const filePath = src.Path || src.TargetFile || src.file_path || src.path || u.title || "file";

  if (Array.isArray(u.content)) {
    const diffs = u.content
      .filter((c) => c && c.type === "diff" && (c.oldText != null || c.newText != null))
      .map((c) => buildUnifiedDiff(c.oldText, c.newText, c.path || c.file || filePath))
      .filter(Boolean);
    if (diffs.length) return diffs.join("\n\n");
  }

  const rawOutStr = typeof u.rawOutput === "string"
    ? u.rawOutput
    : (typeof u.rawOutput?.diff === "string" ? u.rawOutput.diff : (typeof u.rawOutput?.output === "string" ? u.rawOutput.output : ""));
  if (isUnifiedDiffText(rawOutStr)) return rawOutStr;

  if (typeof src.diff === "string" && isUnifiedDiffText(src.diff)) return src.diff;
  if (typeof src.patch === "string" && isUnifiedDiffText(src.patch)) return src.patch;

  if (Array.isArray(src.ReplacementChunks) && src.ReplacementChunks.length) {
    const chunkDiffs = src.ReplacementChunks
      .map((ch) => buildUnifiedDiff(ch.TargetContent ?? "", ch.ReplacementContent ?? "", filePath))
      .filter(Boolean);
    if (chunkDiffs.length) return chunkDiffs.join("\n");
  }

  const pair = [
    [src.Target, src.Replacement],
    [src.TargetContent, src.ReplacementContent],
    [src.old_string, src.new_string],
    [src.oldString, src.newString],
    [src.oldText, src.newText],
  ].find(([a, b]) => a != null && b != null);
  if (pair) return buildUnifiedDiff(pair[0], pair[1], filePath);

  if (toolKind(u.name || u.kind, u.kind) === "write") {
    const written = src.CodeContent ?? src.Content ?? src.content ?? src.text;
    if (typeof written === "string" && written.length) {
      return buildUnifiedDiff(null, written, filePath);
    }
  }
  return "";
}

function toolStatusLabel(st) {
  return st === "running" ? "运行中" : st === "done" ? "完成" : st === "cancelled" ? "已停止" : "失败";
}

// ---------- Pure helpers for compact timeline rows ----------
export function humanizeToolVerb(name, kind) {
  const n = String(name == null ? "" : name).trim().toLowerCase();
  const k = String(kind == null ? "" : kind).trim().toLowerCase();
  if (/subagent|sub_agent|task|agent/.test(n) || k === "agent") return "子代理";
  if (/web|fetch|http|browse|curl|url/.test(n) || k === "web") return "网页检索";
  if (/grep|rg|search|findstr/.test(n) || k === "search") return "搜索内容";
  if (/glob|ls|list|folder|directory/.test(n) || k === "glob") return "浏览文件";
  if (/edit|patch|replace|apply|mv|rm|delete|remove/.test(n)) return "编辑文件";
  if (/write|create|mkdir|cp|touch|save/.test(n) || k === "write") return "写入文件";
  if (/read|cat|view|open_file|view_file/.test(n) || k === "read") return "读取文件";
  if (/bash|shell|sh|zsh|exec|command|terminal|run|process/.test(n) || k === "bash") return "执行命令";
  return "工具调用";
}

export function shortenToolPath(p) {
  let s = String(p == null ? "" : p).trim().replace(/^["'`]+|["'`]+$/g, "").trim();
  if (!s) return "";
  const home = "/data/data/com.termux/files/home";
  if (s === home) s = "~";
  else if (s.startsWith(home + "/")) s = "~" + s.slice(home.length);
  s = s.replace(/(?:\s+|\s*[:：]\s*|\s*[（(]\s*)(?:L|line\s*)?\d+(?:[-–:]\d+)?\s*[)）]?\s*$/i, "").trim();
  const segs = s.split("/").filter(Boolean);
  if ((s.startsWith("/") || s.startsWith("~")) && segs.length > 3) return segs.slice(-2).join("/");
  return s;
}

function toolLineSuffix(v) {
  const m = String(v == null ? "" : v).match(/(\d+)\s*(?:[-–:]\s*(\d+))?/);
  if (!m) return "";
  return ` (L${m[1]}${m[2] && m[2] !== m[1] ? `-${m[2]}` : ""})`;
}

// ---------- Lazy Viewport Observer for Historical Translations ----------
const RECENT_AUTO_TRANSLATE_MSGS = 8;
let lazyTrObserver = null;
const lazyTrCallbacks = new WeakMap();

function getLazyTrObserver() {
  if (lazyTrObserver || typeof IntersectionObserver === "undefined") return lazyTrObserver;
  const root = $("chat") || null;
  lazyTrObserver = new IntersectionObserver((entries) => {
    for (const ent of entries) {
      if (!ent.isIntersecting) continue;
      const target = ent.target;
      target.dataset.trVisible = "1";
      lazyTrObserver.unobserve(target);
      const cb = lazyTrCallbacks.get(target);
      lazyTrCallbacks.delete(target);
      if (typeof cb === "function") cb();
    }
  }, { root, rootMargin: "450px 0px" });
  return lazyTrObserver;
}

function observeLazyTranslate(elNode, cb) {
  if (!elNode || elNode.dataset.trVisible === "1") return;
  const obs = getLazyTrObserver();
  if (!obs) {
    elNode.dataset.trVisible = "1";
    cb();
    return;
  }
  if (!lazyTrCallbacks.has(elNode)) {
    lazyTrCallbacks.set(elNode, cb);
    obs.observe(elNode);
  }
}

function shouldAutoTranslateNow(msg, elNode) {
  if (!msg || msg.streaming) return true;
  if (elNode?.dataset?.trVisible === "1") return true;
  const idx = state.messages.indexOf(msg);
  if (idx < 0) return true;
  return idx >= state.messages.length - RECENT_AUTO_TRANSLATE_MSGS;
}

export function formatToolPurpose(tool, msg = null, elNode = null) {
  if (!tool) return "";
  const idx = msg ? state.messages.indexOf(msg) : -1;
  const toolPrio = msg?.streaming ? 10 : (1 + Math.min(8, Math.max(0, idx) * 0.1));
  const raw = tool.rawArgs && typeof tool.rawArgs === "object" ? tool.rawArgs : null;
  const preferred = raw && (raw.toolSummary || raw.Description || raw.description);
  if (typeof preferred === "string" && preferred.trim()) {
    const cleanPref = preferred.trim().split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 120) || "";
    const normPref = normalizeToolText(cleanPref);
    if (settings.translateThinking !== false && settings.translateTools !== false && !isTranslateBackendUnavailable() && needsToolTranslation(normPref)) {
      const key = computeTranslateKey("tool", normPref);
      tool._zhPurposeKey = key;
      const hit = getCachedTranslation(key);
      if (hit?.summary) return hit.summary;
      if (shouldAutoTranslateNow(msg, elNode)) {
        requestTranslation("tool", normPref, toolPrio);
      } else if (elNode) {
        observeLazyTranslate(elNode, () => requestTranslation("tool", normPref, toolPrio));
      }
    }
    return cleanPref;
  }
  let args = raw;
  if (!args) {
    const input = tool.input || tool.args;
    if (input && typeof input === "object") args = input;
    else if (typeof input === "string") {
      try { args = JSON.parse(input); } catch { args = null; }
    }
  }
  const src = args && typeof args === "object" ? args : {};
  const pick = (...keys) => {
    for (const key of keys) {
      const v = src[key];
      if (v != null && String(v).trim()) return String(v).trim();
    }
    return "";
  };
  const command = pick("CommandLine", "command", "cmd", "Command", "script");
  if (command) {
    const cleaned = command.replace(/\s+/g, " ")
      .replace(/^(?:cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*&&\s*)+/i, "").trim();
    return (cleaned || command).slice(0, 120);
  }
  const path = pick("Path", "path", "TargetFile", "file_path", "filePath", "file", "filename");
  if (path) {
    const line = pick("StartLine", "startLine", "Line", "line", "row", "L", "Range", "range");
    return shortenToolPath(path) + toolLineSuffix(line);
  }
  const query = pick("Query", "query", "pattern", "Pattern", "needle");
  if (query) return `“${query.replace(/\s+/g, " ").slice(0, 100)}”`;
  const summary = String(tool.summary || "").trim().replace(/\s+/g, " ");
  if (!summary) return "";
  const normSum = normalizeToolText(summary);
  if (settings.translateThinking !== false && settings.translateTools !== false && !isTranslateBackendUnavailable() && needsToolTranslation(normSum)) {
    const key = computeTranslateKey("tool", normSum);
    tool._zhPurposeKey = key;
    const hit = getCachedTranslation(key);
    if (hit?.summary) return hit.summary;
    if (shouldAutoTranslateNow(msg, elNode)) {
      requestTranslation("tool", normSum, toolPrio);
    } else if (elNode) {
      observeLazyTranslate(elNode, () => requestTranslation("tool", normSum, toolPrio));
    }
  }
  if (summary.length <= 120) return summary;
  return summary.slice(0, 117) + "…";
}

export function parseDiffCounts(diff) {
  let add = 0;
  let del = 0;
  const text = typeof diff === "string" ? diff : "";
  for (const line of text.split(/\r?\n/)) {
    if (/^\+\+\+/.test(line) || /^---/.test(line)) continue;
    if (line.startsWith("+")) add++;
    else if (line.startsWith("-")) del++;
  }
  return { add, del };
}

function toolCard(n, tool, container, isActiveRunning = false) {
  if (!n || !container) return;
  if (n.tools.has(tool.id)) {
    const cur = n.tools.get(tool.id);
    if (cur.el && cur.el.parentNode !== container) container.appendChild(cur.el);
    if (cur._ref) cur._ref.update(tool, isActiveRunning);
    return;
  }
  const kind = toolKind(tool.name || tool.kind, tool.kind);
  const det = el("div", "tool-item");
  det.setAttribute("data-kind", kind);
  const row = el("button", "tool-row");
  row.type = "button";
  row.setAttribute("aria-expanded", "false");
  const ico = el("span", "tool-ico");
  ico.innerHTML = svgIcon(TOOL_ICONS[kind] || "tool", 14);
  const act = el("span", "tool-act", humanizeToolVerb(tool.name || tool.kind, tool.kind));
  const sep = el("span", "tool-sep");
  const purpose = el("span", "tool-purpose", formatToolPurpose(tool, n?.msg, det));
  const diffStat = el("span", "tool-diff-stat tnum hidden");
  const dur = el("span", "tool-dur tnum", "");
  const chev = el("span", "tool-chev");
  chev.innerHTML = svgIcon("chev-down", 12);
  row.appendChild(ico); row.appendChild(act); row.appendChild(sep); row.appendChild(purpose);
  row.appendChild(diffStat); row.appendChild(dur); row.appendChild(chev);
  det.appendChild(row);

  const body = el("div", "tool-body hidden");
  const bodyBar = el("div", "tool-body-bar hidden");
  const toolCopyBtn = el("button", "tool-mini-btn");
  toolCopyBtn.type = "button";
  toolCopyBtn.innerHTML = svgIcon("copy", 12) + '<span class="lbl">复制输出</span>';
  const toolOpenBtn = el("button", "tool-mini-btn hidden");
  toolOpenBtn.type = "button";
  toolOpenBtn.innerHTML = svgIcon("file-text", 12) + '<span>侧栏查看</span>';
  bodyBar.appendChild(toolOpenBtn);
  bodyBar.appendChild(toolCopyBtn);

  const diffWrap = el("div", "tool-diff-wrap hidden");
  const inPre = document.createElement("pre");
  inPre.className = "tool-in-pre hidden";
  const pre = document.createElement("pre");
  pre.className = "tool-out-pre hidden";
  body.appendChild(bodyBar);
  body.appendChild(diffWrap);
  body.appendChild(inPre);
  body.appendChild(pre);
  det.appendChild(body);

  let latestToolRef = tool;
  toolCopyBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const txt = latestToolRef?.diff || latestToolRef?.output || latestToolRef?.input || "";
    if (txt) copyText(txt, toolCopyBtn);
  });
  toolOpenBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const p = toolOpenBtn.getAttribute("data-doc-path");
    if (p) hooks.openDocPath(p);
  });

  row.addEventListener("click", () => {
    const open = body.classList.contains("hidden");
    body.classList.toggle("hidden", !open);
    det.classList.toggle("is-open", open);
    row.setAttribute("aria-expanded", open ? "true" : "false");
  });

  const startedAt = tool.startedAt || Date.now();
  let lastDiff = "";
  const ref = {
    update(t, activeFlag = false) {
      latestToolRef = t;
      const entry = n.tools.get(t.id);
      if (entry) {
        entry._tool = t;
        entry._activeFlag = activeFlag;
      }
      act.textContent = humanizeToolVerb(t.name || t.kind, t.kind);
      const nextKind = toolKind(t.name || t.kind, t.kind);
      det.setAttribute("data-kind", nextKind);
      const st = normalizeToolStatus(t.status);
      det.setAttribute("data-status", st);
      det.classList.toggle("is-running", st === "running");
      det.classList.toggle("is-done", st === "done");
      det.classList.toggle("is-error", st === "error");
      det.classList.toggle("is-active-running", Boolean(activeFlag && st === "running"));

      const purposeText = formatToolPurpose(t, n?.msg, det);
      purpose.textContent = purposeText;
      sep.classList.toggle("hidden", !purposeText);
      purpose.classList.toggle("hidden", !purposeText);

      const hasDiff = Boolean(t.diff && t.diff.trim());
      if (hasDiff) {
        if (lastDiff !== t.diff) {
          diffWrap.innerHTML = renderDiffHtml(t.diff);
          lastDiff = t.diff;
        }
        const { add, del } = parseDiffCounts(t.diff);
        diffStat.textContent = `+${add} −${del}`;
        diffStat.classList.toggle("hidden", !add && !del);
        diffWrap.classList.remove("hidden");
        inPre.classList.add("hidden");
      } else {
        diffStat.classList.add("hidden");
        diffWrap.classList.add("hidden");
        if (t.input && t.input.trim()) {
          inPre.textContent = "入参:\n" + t.input;
          inPre.classList.remove("hidden");
        } else {
          inPre.classList.add("hidden");
        }
      }

      if (t.output != null && t.output !== "") {
        pre.textContent = t.output;
        pre.classList.remove("hidden");
      } else {
        pre.classList.add("hidden");
      }

      const copyTarget = t.diff || t.output || t.input || "";
      const rawPath = t.rawArgs?.TargetFile || t.rawArgs?.file_path || t.rawArgs?.Path || t.rawArgs?.path || "";
      const fileCandidate = (rawPath && !/\s/.test(rawPath) && /\.[A-Za-z0-9]{1,8}$/.test(rawPath))
        ? rawPath
        : ((t.summary && !/\s/.test(t.summary) && /\.[A-Za-z0-9]{1,8}$/.test(t.summary)) ? t.summary : "");
      if (fileCandidate) {
        toolOpenBtn.setAttribute("data-doc-path", fileCandidate);
        toolOpenBtn.classList.remove("hidden");
      } else {
        toolOpenBtn.classList.add("hidden");
      }
      const lblEl = toolCopyBtn.querySelector(".lbl");
      if (lblEl && !toolCopyBtn.classList.contains("copied")) {
        lblEl.textContent = hasDiff ? "复制 Diff" : (t.output ? "复制输出" : "复制入参");
      }
      toolCopyBtn.classList.toggle("hidden", !copyTarget);
      bodyBar.classList.toggle("hidden", !copyTarget && !fileCandidate);
      if (st === "running") {
        const refStart = t.startedAt || startedAt;
        const s = Math.max(0, Math.round((Date.now() - refStart) / 1000));
        dur.textContent = s >= 1 ? `运行中 · ${s}s` : "运行中";
      } else {
        if (t.durationMs != null) dur.textContent = fmtDuration(t.durationMs);
        else if (!dur.textContent) dur.textContent = (state.replaying || !t.startedAt) ? "" : fmtDuration(Date.now() - startedAt);
      }
    },
    tick() {
      if (det.getAttribute("data-status") !== "running") return;
      const s = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
      dur.textContent = s >= 1 ? `运行中 · ${s}s` : "运行中";
    },
  };
  det._ref = ref;
  n.tools.set(tool.id, { el: det, _ref: ref, _tool: tool, _activeFlag: isActiveRunning });
  container.appendChild(det);
  ref.update(tool, isActiveRunning);
}

setInterval(() => {
  const msgsEl = $("msgs");
  if (!msgsEl) return;
  const cards = msgsEl.querySelectorAll('.tool-item[data-status="running"]');
  cards.forEach((c) => c._ref?.tick?.());
  const procs = msgsEl.querySelectorAll('.proc-card.is-running');
  procs.forEach((p) => p._tick?.());
}, 1000);

// ---------- Chronological Assistant Parts ----------
export function ensureAssistantParts(msg) {
  if (Array.isArray(msg.parts)) return msg.parts;
  msg.parts = [];
  if (msg.thinking && msg.thinking.trim()) msg.parts.push({ type: "think", text: msg.thinking });
  if (msg.tools && msg.tools.length) msg.parts.push({ type: "tools", tools: msg.tools.slice() });
  if (msg.text && msg.text.trim()) msg.parts.push({ type: "text", text: msg.text });
  return msg.parts;
}

export function appendAssistantTextPart(msg, kind, txt) {
  if (!txt) return;
  const parts = ensureAssistantParts(msg);
  const pType = kind === "think" ? "think" : "text";
  if (pType === "think") msg.thinking += txt;
  else msg.text += txt;
  const last = parts[parts.length - 1];
  if (last && last.type === pType) {
    last.text += txt;
  } else {
    // 连续工具调用之间若模型只输出空白换行，不打断工具组连续性
    if (last && last.type === "tools" && !/\S/.test(txt)) return;
    parts.push({ type: pType, text: txt });
  }
}

export function appendAssistantToolPart(msg, tool) {
  const parts = ensureAssistantParts(msg);
  const last = parts[parts.length - 1];
  if (last && last.type === "tools") last.tools.push(tool);
  else parts.push({ type: "tools", tools: [tool] });
}

export function extractLiveThinkLine(rawText, streaming) {
  const cleaned = String(rawText == null ? "" : rawText)
    .replace(/<signature>[\s\S]*?(?:<\/signature>|$)/g, "")
    .replace(/\*\*/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[-*+]\s+/gm, "");
  const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return "";
  let idx = lines.length - 1;
  const tail = lines[idx];
  if (streaming && idx > 0 && tail.length <= 1 && /^[^\p{L}\p{N}]+$/u.test(tail)) idx--;
  return lines[idx];
}

// ---------- Process Showcase (Unified Thought Stream + Live Action Ribbon) ----------
function groupTimelineSegments(parts) {
  const segs = [];
  let curProc = null;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    if (p.type === "think" || p.type === "tools") {
      if (!curProc) {
        curProc = { type: "process", thinkParts: [], tools: [], lastPartIdx: i, lastPartType: p.type };
        segs.push(curProc);
      }
      if (p.type === "think") curProc.thinkParts.push({ part: p, partIdx: i });
      else if (Array.isArray(p.tools)) curProc.tools.push(...p.tools);
      curProc.lastPartIdx = i;
      curProc.lastPartType = p.type;
    } else {
      curProc = null;
      segs.push({ type: "text", part: p, partIdx: i });
    }
  }
  return segs;
}

function getProcState(msg, segIdx) {
  if (!msg._procState) msg._procState = Object.create(null);
  if (!msg._procState[segIdx]) {
    msg._procState[segIdx] = {
      toolsOpen: false,
      showRaw: false,
      expandAllSteps: false,
      forceFullAll: false,
      startedAt: Date.now(),
      endedAt: 0,
    };
  }
  return msg._procState[segIdx];
}

function renderThoughtRichText(container, text) {
  const segs = splitThoughtDisplayParts(text);
  const frag = document.createDocumentFragment();
  for (const seg of segs) {
    if (seg.isSkip) {
      const span = document.createElement("span");
      span.className = "proc-skip-marker";
      span.textContent = seg.text;
      frag.appendChild(span);
    } else {
      frag.appendChild(document.createTextNode(seg.text));
    }
  }
  container.replaceChildren(frag);
}

function stopAutoFollow(ref) {
  if (ref.autoScrollRaf) {
    cancelAnimationFrame(ref.autoScrollRaf);
    ref.autoScrollRaf = 0;
  }
  ref.autoScrolling = false;
}

function syncViewportScrollState(ref) {
  const vp = ref.viewport;
  if (!vp) return;
  const expanded = Boolean(ref.isExpanded);
  const maxScroll = Math.max(0, vp.scrollHeight - vp.clientHeight);
  const scrollable = !expanded && maxScroll > 4;
  const canUp = scrollable && vp.scrollTop > 4;
  const canDown = scrollable && (maxScroll - vp.scrollTop) > 4;
  vp.classList.toggle("can-scroll-up", canUp);
  vp.classList.toggle("can-scroll-down", canDown);
  if (ref.jumpBtn) {
    const showJump = Boolean(ref.isRunning && ref.userScrolledThoughts && canDown);
    ref.jumpBtn.classList.toggle("is-visible", showJump);
  }
  if (ref.scrollHint) {
    ref.scrollHint.classList.toggle("hidden", !scrollable);
  }
  if (ref.footer) {
    ref.footer.classList.toggle(
      "hidden",
      ref.scrollHint.classList.contains("hidden") &&
      ref.rawBtn.classList.contains("hidden") &&
      !ref.metaEl.textContent
    );
  }
}

function snapThoughtsBottomInstant(ref) {
  const vp = ref.viewport;
  if (!vp || ref.isExpanded || ref.userScrolledThoughts) return;
  stopAutoFollow(ref);
  const target = Math.max(0, vp.scrollHeight - vp.clientHeight);
  ref.lastProgrammaticAt = performance.now();
  vp.scrollTop = target;
  ref.lastScrollTop = vp.scrollTop;
  ref.lastMaxScroll = target;
  if (target > 4) ref.hasSnappedInitial = true;
  ref.lastFgEpoch = getForegroundEpoch();
  syncViewportScrollState(ref);
}

function followThoughtsBottom(ref, fast = false) {
  const vp = ref.viewport;
  if (!vp || ref.isExpanded || ref.userScrolledThoughts) return;
  if (!fast && (ref.pointerActive || Date.now() < ref.userHoldUntil)) return;
  const curEpoch = getForegroundEpoch();
  const curTarget = Math.max(0, vp.scrollHeight - vp.clientHeight);
  const curDiff = curTarget - vp.scrollTop;
  // 首次进场、切回前台、或者跨度过大时直接落到最新底部，绝不从第一条飞速滑到底
  if (shouldReduceMotion() || !ref.hasSnappedInitial || ref.lastFgEpoch !== curEpoch || (!fast && curDiff > 220)) {
    snapThoughtsBottomInstant(ref);
    return;
  }
  if (fast) stopAutoFollow(ref);
  if (ref.autoScrollRaf) return;
  ref.autoScrolling = true;
  const tick = () => {
    ref.autoScrollRaf = 0;
    if (ref.isExpanded || ref.userScrolledThoughts || (!fast && (ref.pointerActive || Date.now() < ref.userHoldUntil))) {
      ref.autoScrolling = false;
      syncViewportScrollState(ref);
      return;
    }
    const target = Math.max(0, vp.scrollHeight - vp.clientHeight);
    const diff = target - vp.scrollTop;
    if (diff <= 1.2) {
      ref.lastProgrammaticAt = performance.now();
      vp.scrollTop = target;
      ref.lastScrollTop = vp.scrollTop;
      ref.autoScrolling = false;
      syncViewportScrollState(ref);
      return;
    }
    // 温和匀速推进（不闪过眼），点击固定到底按钮时加速追底
    const step = fast
      ? Math.min(36, Math.max(4.5, diff * 0.28))
      : Math.min(11, Math.max(1.2, diff * 0.14));
    ref.lastProgrammaticAt = performance.now();
    vp.scrollTop = Math.min(target, vp.scrollTop + step);
    ref.lastScrollTop = vp.scrollTop;
    syncViewportScrollState(ref);
    ref.autoScrollRaf = requestAnimationFrame(tick);
  };
  ref.autoScrollRaf = requestAnimationFrame(tick);
}

function createProcessShowcaseRef(n, msg, segIdx) {
  const card = el("div", "proc-card");

  const header = el("div", "proc-header");
  const statusLeft = el("div", "proc-status-left");
  const dot = el("span", "proc-dot");
  const actIcon = el("span", "proc-act-ico hidden");
  const tickerWrap = el("div", "proc-ticker");
  const statusText = el("span", "proc-status-text", "正在思考…");
  tickerWrap.appendChild(statusText);
  statusLeft.appendChild(dot);
  statusLeft.appendChild(actIcon);
  statusLeft.appendChild(tickerWrap);

  const statusRight = el("div", "proc-status-right");
  const durEl = el("span", "proc-dur tnum");
  const toolsBtn = el("button", "proc-tools-btn hidden");
  toolsBtn.type = "button";
  toolsBtn.setAttribute("aria-expanded", "false");
  const toolsBtnLbl = el("span", "proc-tools-lbl");
  const toolsBtnChev = el("span", "proc-tools-chev");
  toolsBtnChev.innerHTML = svgIcon("chev-down", 12);
  toolsBtn.appendChild(toolsBtnLbl);
  toolsBtn.appendChild(toolsBtnChev);
  statusRight.appendChild(durEl);
  statusRight.appendChild(toolsBtn);

  header.appendChild(statusLeft);
  header.appendChild(statusRight);
  card.appendChild(header);

  // Editorial thought stream showcase window (always scrollable)
  const thoughtsWrap = el("div", "proc-thoughts-wrap hidden");
  const stage = el("div", "proc-thoughts-stage");
  const viewport = el("div", "proc-thoughts-viewport");
  const thoughtsList = el("div", "proc-thoughts-list");
  viewport.appendChild(thoughtsList);
  const jumpBtn = el("button", "proc-jump-btn", "固定底部 ↓");
  jumpBtn.type = "button";
  stage.appendChild(viewport);
  stage.appendChild(jumpBtn);
  thoughtsWrap.appendChild(stage);

  const footer = el("div", "proc-footer hidden");
  const footerLeft = el("div", "proc-footer-left");
  const scrollHint = el("span", "proc-scroll-hint hidden", "↕ 滑动查看");
  const metaEl = el("span", "proc-tr-meta");
  footerLeft.appendChild(scrollHint);
  footerLeft.appendChild(metaEl);
  const rawBtn = el("button", "proc-raw-btn hidden", "查看原文");
  rawBtn.type = "button";
  footer.appendChild(footerLeft);
  footer.appendChild(rawBtn);
  thoughtsWrap.appendChild(footer);
  card.appendChild(thoughtsWrap);

  // Collapsible vertical rail drawer for raw tool calls
  const toolsDrawer = el("div", "proc-tools-drawer hidden");
  const toolsList = el("div", "proc-tools-list");
  toolsDrawer.appendChild(toolsList);
  card.appendChild(toolsDrawer);

  const ref = {
    type: "process",
    segIdx,
    el: card,
    header,
    dot,
    actIcon,
    statusText,
    durEl,
    toolsBtn,
    toolsBtnLbl,
    thoughtsWrap,
    viewport,
    thoughtsList,
    jumpBtn,
    footer,
    scrollHint,
    metaEl,
    rawBtn,
    toolsDrawer,
    toolsList,
    stepRefs: new Map(), // part -> { el, dot, bodyEl, textEl, bgActionsEl, ... }
    lockedThinks: new Set(), // 一旦上屏展示过的 think part 永久锁定，绝不回溯消失
    skipDividers: [],
    fullCardBtn: null,
    lastTickerKey: "",
    userScrolledThoughts: false,
    pointerActive: false,
    userHoldUntil: 0,
    touchStartY: 0,
    draggedUp: false,
    lastScrollTop: 0,
    lastProgrammaticAt: 0,
    autoScrolling: false,
    autoScrollRaf: 0,
    overflowTimer: 0,
    isRunning: false,
    isLatestCard: false,
    hasSnappedInitial: false,
    lastFgEpoch: getForegroundEpoch(),
    isExpanded: Boolean(settings.expandThinking),
  };

  const detachThoughtsFollow = () => {
    ref.userScrolledThoughts = true;
    stopAutoFollow(ref);
    card.dataset.trVisible = "1";
    syncViewportScrollState(ref);
  };

  viewport.addEventListener("touchstart", (e) => {
    ref.pointerActive = true;
    ref.draggedUp = false;
    ref.touchStartY = e.touches?.[0]?.clientY ?? 0;
    ref.userHoldUntil = Date.now() + 600;
    stopAutoFollow(ref);
    card.dataset.trVisible = "1";
  }, { passive: true });

  viewport.addEventListener("touchmove", (e) => {
    const y = e.touches?.[0]?.clientY ?? 0;
    ref.userHoldUntil = Date.now() + 600;
    // 手指向下拖 = 向上翻看前文：超过 2px 立刻脱离自动跟随
    if (ref.touchStartY && y - ref.touchStartY > 2) {
      ref.draggedUp = true;
      detachThoughtsFollow();
    } else if (ref.touchStartY && ref.touchStartY - y > 4) {
      ref.draggedUp = false;
    }
    ref.touchStartY = y;
  }, { passive: true });

  const endTouch = () => {
    ref.pointerActive = false;
    ref.touchStartY = 0;
    const gap = Math.max(0, viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight);
    if (!ref.draggedUp && gap <= 6) {
      ref.userScrolledThoughts = false;
      ref.userHoldUntil = 0;
      syncViewportScrollState(ref);
    } else {
      ref.userHoldUntil = Date.now() + 450;
    }
  };
  viewport.addEventListener("touchend", endTouch, { passive: true });
  viewport.addEventListener("touchcancel", endTouch, { passive: true });

  viewport.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "touch") return;
    ref.pointerActive = true;
    ref.draggedUp = false;
    ref.userHoldUntil = Date.now() + 600;
    stopAutoFollow(ref);
    card.dataset.trVisible = "1";
  }, { passive: true });
  const endPointer = (e) => {
    if (e.pointerType === "touch") return;
    ref.pointerActive = false;
    const gap = Math.max(0, viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight);
    if (!ref.draggedUp && gap <= 6) {
      ref.userScrolledThoughts = false;
      ref.userHoldUntil = 0;
      syncViewportScrollState(ref);
    }
  };
  viewport.addEventListener("pointerup", endPointer, { passive: true });
  viewport.addEventListener("pointercancel", endPointer, { passive: true });

  viewport.addEventListener("wheel", (e) => {
    if (e.deltaY < 0) {
      ref.draggedUp = true;
      ref.userHoldUntil = Date.now() + 500;
      detachThoughtsFollow();
    } else if (e.deltaY > 0) {
      const gap = Math.max(0, viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight);
      if (gap <= 6) {
        ref.draggedUp = false;
        ref.userScrolledThoughts = false;
        ref.userHoldUntil = 0;
        syncViewportScrollState(ref);
      }
    }
  }, { passive: true });

  viewport.addEventListener("scroll", () => {
    const curTop = viewport.scrollTop;
    const gap = Math.max(0, viewport.scrollHeight - curTop - viewport.clientHeight);
    const inProgrammatic = ref.autoScrolling || (performance.now() - ref.lastProgrammaticAt < 70);
    // 只要检测到 scrollTop 往上减，不论任何情况立刻脱离自动滚动
    if (curTop < ref.lastScrollTop - 1) {
      ref.draggedUp = true;
      ref.userScrolledThoughts = true;
      stopAutoFollow(ref);
    } else if (!inProgrammatic && curTop > ref.lastScrollTop + 1) {
      ref.draggedUp = false;
      if (!ref.pointerActive && gap <= 6) {
        ref.userScrolledThoughts = false;
        ref.userHoldUntil = 0;
      } else if (gap > 14) {
        ref.userScrolledThoughts = true;
      }
    } else if (!inProgrammatic && Math.abs(curTop - ref.lastScrollTop) > 1 && gap > 14) {
      ref.userScrolledThoughts = true;
    }
    ref.lastScrollTop = curTop;
    syncViewportScrollState(ref);
  }, { passive: true });

  jumpBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    ref.userScrolledThoughts = false;
    ref.draggedUp = false;
    ref.pointerActive = false;
    ref.userHoldUntil = 0;
    followThoughtsBottom(ref, true);
  });

  toolsBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const st = getProcState(msg, segIdx);
    st.toolsOpen = !st.toolsOpen;
    syncTimelineParts(n, msg, !msg.streaming);
  });

  header.addEventListener("click", () => {
    if (toolsBtn.classList.contains("hidden")) return;
    const st = getProcState(msg, segIdx);
    st.toolsOpen = !st.toolsOpen;
    syncTimelineParts(n, msg, !msg.streaming);
  });

  rawBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const st = getProcState(msg, segIdx);
    st.showRaw = !st.showRaw;
    syncTimelineParts(n, msg, !msg.streaming);
  });

  card._tick = () => {
    const st = getProcState(msg, segIdx);
    if (!st.endedAt) {
      const sec = Math.max(0, Math.round((Date.now() - st.startedAt) / 1000));
      if (sec >= 1) durEl.textContent = `${sec}s`;
    }
  };

  return ref;
}

function scheduleOverflowCheck(ref) {
  if (ref.overflowTimer) cancelAnimationFrame(ref.overflowTimer);
  ref.overflowTimer = requestAnimationFrame(() => {
    ref.overflowTimer = 0;
    const curEpoch = getForegroundEpoch();
    const vp = ref.viewport;
    if (vp) {
      const curMax = Math.max(0, vp.scrollHeight - vp.clientHeight);
      const prevMax = Number(ref.lastMaxScroll || 0);
      const wasPinned = prevMax <= 4 || vp.scrollTop >= prevMax - 12 || ref.lastScrollTop >= prevMax - 12;
      const needSnap =
        !ref.hasSnappedInitial ||
        ref.lastFgEpoch !== curEpoch ||
        (!ref.isRunning && curMax > prevMax && wasPinned);
      if (!ref.isExpanded && !ref.userScrolledThoughts && needSnap) {
        if (curMax > 4) {
          snapThoughtsBottomInstant(ref);
          return;
        }
      }
      ref.lastMaxScroll = curMax;
    }
    syncViewportScrollState(ref);
  });
}

function renderProcessShowcase(n, msg, seg, ref, isActiveSeg, finalizeAll) {
  const st = getProcState(msg, ref.segIdx);
  const parts = ensureAssistantParts(msg);
  const runningTools = [];
  const finishedTools = [];
  for (const t of seg.tools) {
    if (!finalizeAll && normalizeToolStatus(t.status) === "running") runningTools.push(t);
    else finishedTools.push(t);
  }
  const latestRunningTool = runningTools.length ? runningTools[runningTools.length - 1] : null;
  const errCount = seg.tools.filter((t) => {
    const ts = normalizeToolStatus(t.status);
    return ts === "error" || ts === "cancelled";
  }).length;

  const isRunning = !finalizeAll && isActiveSeg && (Boolean(msg.streaming) || runningTools.length > 0);
  const lastStateMsg = state.messages[state.messages.length - 1];
  const isLatestCard = Boolean(isActiveSeg && lastStateMsg === msg);
  if (!isRunning && !st.endedAt) st.endedAt = Date.now();
  if (isRunning && st.endedAt) st.endedAt = 0;

  const nonEmptyThinks = seg.thinkParts.filter(({ part }) => Boolean(normalizeThinkText(part.text || "")));
  const hasThinks = nonEmptyThinks.length > 0;
  const toolCount = seg.tools.length;

  const expandedThoughts = Boolean(settings.expandThinking);
  ref.isRunning = isRunning;
  ref.isLatestCard = isLatestCard;
  ref.isExpanded = expandedThoughts;

  ref.el.classList.toggle("hidden", !hasThinks && toolCount === 0);
  ref.el.classList.toggle("is-running", isRunning);
  ref.el.classList.toggle("has-err", errCount > 0 && !isRunning);
  ref.el.classList.toggle("has-tools", toolCount > 0);
  ref.el.classList.toggle("is-tools-only", !hasThinks && toolCount > 0);
  ref.el.classList.toggle("is-expanded", expandedThoughts);

  // ---- 1. Top Live Action Ribbon ----
  let tickerText = "";
  let tickerTone = "";
  let tickerIcon = "";
  if (latestRunningTool) {
    const verb = humanizeToolVerb(latestRunningTool.name || latestRunningTool.kind, latestRunningTool.kind);
    const purpose = formatToolPurpose(latestRunningTool, msg, ref.el);
    tickerText = purpose ? `正在${verb} · ${purpose}` : `正在${verb}…`;
    tickerTone = toolKind(latestRunningTool.name || latestRunningTool.kind, latestRunningTool.kind);
    tickerIcon = TOOL_ICONS[tickerTone] || "tool";
  } else if (isRunning && seg.lastPartType === "think") {
    tickerText = nonEmptyThinks.length > 1 ? `正在思考第 ${nonEmptyThinks.length} 段思路…` : "正在思考思路…";
    tickerTone = "think";
    tickerIcon = "brain";
  } else if (isRunning && toolCount > 0) {
    const lastTool = seg.tools[seg.tools.length - 1];
    const verb = humanizeToolVerb(lastTool.name || lastTool.kind, lastTool.kind);
    const purpose = formatToolPurpose(lastTool, msg, ref.el);
    tickerText = purpose ? `刚完成${verb} · ${purpose}` : `已完成 ${finishedTools.length} 步操作，继续推进…`;
    tickerTone = toolKind(lastTool.name || lastTool.kind, lastTool.kind);
    tickerIcon = TOOL_ICONS[tickerTone] || "tool";
  } else {
    if (hasThinks && toolCount > 0) {
      tickerText = `思考 ${nonEmptyThinks.length} 段 · ${toolCount} 步操作` + (errCount > 0 ? `（${errCount} 异常）` : "");
    } else if (hasThinks) {
      tickerText = nonEmptyThinks.length > 1 ? `思考过程 · ${nonEmptyThinks.length} 段` : "思考过程";
    } else {
      tickerText = `已完成 ${toolCount} 步操作` + (errCount > 0 ? `（${errCount} 异常）` : "");
    }
    tickerTone = errCount > 0 ? "err" : (hasThinks ? "think" : "done");
    tickerIcon = errCount > 0 ? "alert" : (hasThinks ? "brain" : "check");
  }

  const nextTickerKey = `${tickerTone}:${tickerText}`;
  if (ref.lastTickerKey !== nextTickerKey) {
    ref.statusText.textContent = tickerText;
    if (ref.lastTickerKey && isRunning && !shouldReduceMotion()) {
      ref.statusText.classList.remove("is-swap");
      void ref.statusText.offsetWidth;
      ref.statusText.classList.add("is-swap");
    }
    ref.lastTickerKey = nextTickerKey;
  }
  ref.el.setAttribute("data-tone", tickerTone);
  if (tickerIcon) {
    ref.actIcon.innerHTML = svgIcon(tickerIcon, 13);
    ref.actIcon.classList.remove("hidden");
  } else {
    ref.actIcon.classList.add("hidden");
  }

  // Duration label
  if (isRunning) {
    const sec = Math.max(0, Math.round((Date.now() - st.startedAt) / 1000));
    ref.durEl.textContent = sec >= 1 ? `${sec}s` : "";
  } else if (st.endedAt && st.endedAt > st.startedAt + 400 && !state.replaying) {
    ref.durEl.textContent = fmtDuration(st.endedAt - st.startedAt);
  } else {
    ref.durEl.textContent = "";
  }

  // Tools toggle pill
  if (toolCount > 0) {
    ref.toolsBtn.classList.remove("hidden");
    ref.toolsBtn.classList.toggle("is-open", st.toolsOpen);
    ref.toolsBtn.setAttribute("aria-expanded", st.toolsOpen ? "true" : "false");
    ref.toolsBtnLbl.textContent = runningTools.length > 0
      ? `第 ${toolCount} 步`
      : `${toolCount} 步操作`;
  } else {
    ref.toolsBtn.classList.add("hidden");
  }

  // ---- 2. Editorial Thought Showcase Window ----
  ref.thoughtsWrap.classList.toggle("hidden", !hasThinks);
  if (hasThinks) {
    const selection = selectGroupReasoningSteps(nonEmptyThinks, {
      showAll: expandedThoughts || Boolean(st.expandAllSteps) || Boolean(st.showRaw),
      busy: isRunning,
      lockedSet: ref.lockedThinks,
      getKey: (x) => x.part,
    });
    const keptEntries = selection.entries;
    const keptSteps = keptEntries.filter((e) => e.kind === "step");
    ref.thoughtsList.classList.toggle("is-multi", keptSteps.length > 1 || selection.skippedCount > 0);

    let anyZh = false;
    let anyNeedsTranslate = false;
    let anyStreamingZh = false;
    let anyPending = false;
    let anySampled = selection.skippedCount > 0;
    let anyBgSkipped = false;
    let totalZhLatency = 0;
    let allCached = true;
    let zhCount = 0;
    let textGrew = false;

    const allowAutoHistory = expandedThoughts || shouldAutoTranslateNow(msg, ref.el);
    if (!allowAutoHistory && isPageVisible() && !isRunning) {
      observeLazyTranslate(ref.el, () => {
        ref.el.dataset.trVisible = "1";
        syncTimelineParts(n, msg, !msg.streaming);
      });
    }

    const desiredNodes = [];
    const lastThinkIndex = nonEmptyThinks.length - 1;
    let skipPoolIdx = 0;

    for (const entry of keptEntries) {
      if (entry.kind === "skip") {
        let div = ref.skipDividers[skipPoolIdx];
        if (!div) {
          div = el("div", "proc-step-skip-divider");
          const lbl = document.createElement("span");
          div.appendChild(lbl);
          ref.skipDividers[skipPoolIdx] = div;
        }
        skipPoolIdx += 1;
        const txt = entry.trailing && isRunning
          ? `已隔步略过 ${entry.count} 步思考 · 正在推进…`
          : `已隔步略过 ${entry.count} 步思考`;
        if (div.firstChild && div.firstChild.textContent !== txt) {
          div.firstChild.textContent = txt;
        }
        desiredNodes.push(div);
        continue;
      }

      const { part, partIdx } = entry.item;
      const isLatestThink = entry.index === lastThinkIndex;
      const isActiveStep = !finalizeAll && Boolean(msg.streaming) && partIdx === parts.length - 1;
      const tt = part.text || "";
      const norm = normalizeThinkText(tt);
      const needsTr = needsThinkTranslation(norm);
      if (needsTr) anyNeedsTranslate = true;
      const wantTranslate = settings.translateThinking !== false && !isTranslateBackendUnavailable() && needsTr;
      const key = wantTranslate ? computeTranslateKey("think", norm) : "";
      part.zhKey = key;

      let stepRef = ref.stepRefs.get(part);
      if (!stepRef) {
        const stepEl = el("div", "proc-thought-step");
        const stepRail = el("div", "proc-step-rail");
        const stepDot = el("span", "proc-step-dot");
        stepRail.appendChild(stepDot);
        const stepBody = el("div", "proc-step-body");
        const stepText = el("div", "proc-step-text");
        const bgActions = el("div", "proc-bg-actions hidden");
        const btnConclusion = el("button", "proc-full-tr-btn", "翻译最新结论");
        btnConclusion.type = "button";
        const btnFullStep = el("button", "proc-full-tr-btn", "补齐 100% 完整译文");
        btnFullStep.type = "button";
        bgActions.appendChild(btnConclusion);
        bgActions.appendChild(btnFullStep);
        stepBody.appendChild(stepText);
        stepBody.appendChild(bgActions);
        stepEl.appendChild(stepRail);
        stepEl.appendChild(stepBody);

        const triggerSync = () => syncTimelineParts(n, msg, !msg.streaming);
        btnConclusion.addEventListener("click", (e) => {
          e.stopPropagation();
          requestLatestSliceTranslation(part, triggerSync);
          triggerSync();
        });
        btnFullStep.addEventListener("click", (e) => {
          e.stopPropagation();
          requestFullThinkTranslation(part, triggerSync);
          triggerSync();
        });

        stepRef = {
          el: stepEl,
          dot: stepDot,
          bodyEl: stepBody,
          textEl: stepText,
          bgActionsEl: bgActions,
          btnConclusion,
          btnFullStep,
          textNode: null,
          renderedMode: "",
          renderedZh: "",
          renderedLen: 0,
        };
        ref.stepRefs.set(part, stepRef);
      }
      desiredNodes.push(stepRef.el);

      if (wantTranslate && key && !part.zhText) {
        const cached = getCachedTranslation(key);
        if (cached && (cached.translation || cached.summary)) {
          part.zhText = cached.translation || cached.summary;
          part.zhSummary = firstCleanLine(part.zhText, 72);
          part.zhLatencyMs = cached.latencyMs || 0;
          part.zhCached = Boolean(cached.cached);
        }
      }

      syncThinkPartShowcase(part, tt, {
        isActiveStep,
        isTurnRunning: isRunning,
        isLatestThink,
        isCheckpoint: entry.isCheckpoint,
        compact: nonEmptyThinks.length >= 3 && !st.expandAllSteps && !st.showRaw,
        forceFull: Boolean(st.forceFullAll),
        showRaw: Boolean(st.showRaw),
        allowHistoryAuto: allowAutoHistory,
        onUpdate: () => syncTimelineParts(n, msg, !msg.streaming),
      });

      const ui = getThinkUiState(part);
      const effectiveWantTranslate = wantTranslate || Boolean(settings.translateThinking !== false && !isTranslateBackendUnavailable() && ui.isTranslateMode);
      if (effectiveWantTranslate) anyNeedsTranslate = true;
      const bodyZh = st.showRaw ? "" : ui.text;
      const streamingZh = Boolean(effectiveWantTranslate && ui.streamingZh);
      const pendingFinal = Boolean(effectiveWantTranslate && ui.pending && !streamingZh && !bodyZh);
      const isBgSkipped = Boolean(effectiveWantTranslate && !st.showRaw && ui.bgSkipped && !streamingZh);

      if (ui.isSampled) anySampled = true;
      if (isBgSkipped) anyBgSkipped = true;
      if (bodyZh && effectiveWantTranslate) {
        anyZh = true;
        zhCount++;
        if (ui.latencyMs) totalZhLatency += ui.latencyMs;
        if (!ui.cached) allCached = false;
      }
      if (streamingZh || (isActiveStep && effectiveWantTranslate && !bodyZh && !isBgSkipped)) anyStreamingZh = true;
      if (pendingFinal) anyPending = true;

      const showingZh = Boolean(bodyZh && !st.showRaw);
      const waitingPlaceholder = Boolean(effectiveWantTranslate && !st.showRaw && !bodyZh && !isBgSkipped && (isActiveStep || streamingZh || pendingFinal));

      stepRef.el.classList.toggle("is-active", isActiveStep || streamingZh);
      stepRef.textEl.classList.toggle("is-zh-streaming", Boolean((showingZh && streamingZh) || (waitingPlaceholder && isActiveStep)));
      stepRef.textEl.classList.toggle("is-placeholder", waitingPlaceholder || (isBgSkipped && !showingZh));

      if (showingZh) {
        const displayZh = (isBgSkipped && ui.bgPartial && !/已停止续翻/.test(bodyZh))
          ? `${bodyZh}\n\n··· 切到后台后已停止续翻 ···`
          : bodyZh;
        if (stepRef.renderedMode !== "zh" || stepRef.renderedZh !== displayZh) {
          renderThoughtRichText(stepRef.textEl, displayZh);
          stepRef.textNode = null;
          stepRef.renderedMode = "zh";
          stepRef.renderedZh = displayZh;
          stepRef.renderedLen = 0;
          textGrew = true;
        }
      } else if (isBgSkipped) {
        const bgMsg = "后台运行期间已完成此步思考（切到后台时已暂停翻译）";
        if (stepRef.renderedMode !== "bg" || stepRef.renderedZh !== bgMsg) {
          stepRef.textEl.textContent = bgMsg;
          stepRef.textNode = stepRef.textEl.firstChild;
          stepRef.renderedMode = "bg";
          stepRef.renderedZh = bgMsg;
          stepRef.renderedLen = 0;
        }
      } else if (waitingPlaceholder) {
        const waitTxt = isActiveStep ? "正在同步中文思路…" : "正在翻译思考过程…";
        if (stepRef.renderedMode !== "wait" || stepRef.renderedZh !== waitTxt) {
          stepRef.textEl.textContent = waitTxt;
          stepRef.textNode = stepRef.textEl.firstChild;
          stepRef.renderedMode = "wait";
          stepRef.renderedZh = waitTxt;
          stepRef.renderedLen = 0;
        }
      } else {
        const rawDisplay = norm || tt;
        if (stepRef.renderedMode !== "raw" || !stepRef.textNode || stepRef.renderedLen > rawDisplay.length) {
          stepRef.textEl.textContent = rawDisplay;
          stepRef.textNode = stepRef.textEl.firstChild;
          stepRef.renderedLen = rawDisplay.length;
          stepRef.renderedMode = "raw";
          stepRef.renderedZh = "";
          textGrew = true;
        } else if (stepRef.renderedLen < rawDisplay.length) {
          stepRef.textNode.appendData(rawDisplay.slice(stepRef.renderedLen));
          stepRef.renderedLen = rawDisplay.length;
          textGrew = true;
        }
      }

      if (isBgSkipped) {
        stepRef.bgActionsEl.classList.remove("hidden");
        stepRef.btnConclusion.classList.toggle("hidden", Boolean(ui.bgPartial));
      } else {
        stepRef.bgActionsEl.classList.add("hidden");
      }
    }

    const showCardFullBtn = Boolean(
      !st.showRaw && !st.forceFullAll && !isRunning && !anyStreamingZh && !anyPending && (selection.skippedCount > 0 || (anySampled && !anyBgSkipped))
    );
    if (showCardFullBtn) {
      if (!ref.fullCardBtn) {
        ref.fullCardBtn = el("button", "proc-full-tr-btn");
        ref.fullCardBtn.type = "button";
        ref.fullCardBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          const curSt = getProcState(msg, ref.segIdx);
          curSt.expandAllSteps = true;
          curSt.forceFullAll = true;
          syncTimelineParts(n, msg, !msg.streaming);
        });
      }
      ref.fullCardBtn.textContent = selection.skippedCount > 0
        ? (anyNeedsTranslate
            ? `当前为隔步抽样（${keptSteps.length}/${nonEmptyThinks.length} 步） · 点击补齐 100% 完整译文`
            : `当前为隔步抽样（${keptSteps.length}/${nonEmptyThinks.length} 步） · 点击展开 100% 完整思考`)
        : (anyNeedsTranslate ? "当前为隔段抽样思路 · 点击补齐 100% 完整译文" : "当前为隔段抽样思路 · 点击展开 100% 完整思考");
      desiredNodes.push(ref.fullCardBtn);
    }

    const curChildren = ref.thoughtsList.children;
    let sameChildren = curChildren.length === desiredNodes.length;
    if (sameChildren) {
      for (let i = 0; i < desiredNodes.length; i++) {
        if (curChildren[i] !== desiredNodes[i]) {
          sameChildren = false;
          break;
        }
      }
    }
    if (!sameChildren) {
      ref.thoughtsList.replaceChildren(...desiredNodes);
    }

    // Auto-scroll showcase window smoothly like a teleprompter while streaming unless user scrolled up
    if (textGrew && isRunning && !expandedThoughts && !ref.userScrolledThoughts) {
      followThoughtsBottom(ref);
    }

    // Footer status + raw toggle
    if (anyZh || anyNeedsTranslate || anySampled || st.showRaw) {
      ref.rawBtn.classList.remove("hidden");
      ref.rawBtn.textContent = st.showRaw ? (anyNeedsTranslate ? "查看中文" : "查看抽样") : (anyNeedsTranslate ? "查看原文" : "查看完整");
    } else {
      ref.rawBtn.classList.add("hidden");
    }

    let metaTxt = "";
    if (st.showRaw) {
      metaTxt = anyNeedsTranslate ? "英文原文" : "完整思考";
    } else if (anyStreamingZh) {
      metaTxt = "隔段抽样同步中";
    } else if (anyPending) {
      metaTxt = "正在翻译思考过程…";
    } else if (anyBgSkipped) {
      metaTxt = "切后台期间已暂停翻译";
    } else if (anySampled) {
      metaTxt = selection.skippedCount > 0
        ? `隔步抽样 ${keptSteps.length}/${nonEmptyThinks.length} 步`
        : "隔段抽样思路";
    } else if (anyZh) {
      if (allCached && zhCount > 0) metaTxt = "中文译文 · 缓存";
      else if (totalZhLatency > 0) metaTxt = `中文译文 · ${(totalZhLatency / 1000).toFixed(1)}s`;
      else metaTxt = "中文译文";
    }
    ref.metaEl.textContent = metaTxt;
    scheduleOverflowCheck(ref);
  }

  // ---- 3. Collapsible Tool Drawer ----
  ref.toolsDrawer.classList.toggle("hidden", !st.toolsOpen || toolCount === 0);
  if (st.toolsOpen && toolCount > 0) {
    for (const t of seg.tools) {
      toolCard(n, t, ref.toolsList, t === latestRunningTool);
    }
  }
}

export function refreshTimelineTranslations() {
  for (const n of nodes.values()) {
    const msg = n?.msg;
    if (!msg || msg.role !== "assistant") continue;
    syncTimelineParts(n, msg, !msg.streaming);
  }
}

onTranslationsUpdated((updatedKeys) => {
  for (const n of nodes.values()) {
    const msg = n?.msg;
    if (!msg || msg.role !== "assistant") continue;
    const parts = ensureAssistantParts(msg);
    let touched = false;
    for (const part of parts) {
      if (part.type === "think" && part.zhKey && updatedKeys.has(part.zhKey)) {
        touched = true;
        break;
      }
      if (part.type === "tools" && Array.isArray(part.tools)) {
        if (part.tools.some((t) => t._zhPurposeKey && updatedKeys.has(t._zhPurposeKey))) {
          touched = true;
          break;
        }
      }
    }
    if (touched) syncTimelineParts(n, msg, !msg.streaming);
  }
});

export function syncTimelineParts(n, msg, finalizeAll) {
  if (!n || !n.timelineEl) return;
  const parts = ensureAssistantParts(msg);
  const segs = groupTimelineSegments(parts);
  if (!n.segRefs) n.segRefs = [];

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    let ref = n.segRefs[i];
    if (!ref || ref.type !== seg.type) {
      if (ref?.el) ref.el.remove();
      if (seg.type === "process") {
        ref = createProcessShowcaseRef(n, msg, i);
        n.timelineEl.appendChild(ref.el);
      } else {
        ref = { type: "text", renderedLen: 0, finalized: false };
        const bubbleA = el("div", "bubble bubble-ai is-empty");
        const content = el("div", "content");
        const partFoot = el("div", "part-actions hidden");
        const partCopy = el("button", "part-copy-btn");
        partCopy.type = "button";
        partCopy.innerHTML = svgIcon("copy", 12) + '<span class="lbl">复制此段</span>';
        partCopy.addEventListener("click", () => copyText(seg.part.text || "", partCopy));
        partFoot.appendChild(partCopy);
        bubbleA.appendChild(content);
        bubbleA.appendChild(partFoot);
        n.timelineEl.appendChild(bubbleA);
        ref.el = bubbleA;
        ref.contentEl = content;
        ref.partFoot = partFoot;
      }
      n.segRefs[i] = ref;
    }

    if (seg.type === "process") {
      const isActiveSeg = !finalizeAll && Boolean(msg.streaming) && i === segs.length - 1;
      renderProcessShowcase(n, msg, seg, ref, isActiveSeg, finalizeAll);
    } else {
      const part = seg.part;
      const full = part.text || "";
      const hasPartText = !!full.trim();
      ref.el.classList.toggle("is-empty", !hasPartText);
      const isStreamingTail = !finalizeAll && !!msg.streaming && seg.partIdx === parts.length - 1;
      if (isStreamingTail) {
        ref.finalized = false;
        ref.contentEl.classList.add("streaming");
        if (!ref.streamText || ref.streamText.parentNode !== ref.contentEl) {
          ref.contentEl.textContent = "";
          ref.streamText = document.createTextNode(full);
          ref.cursorEl = el("span", "cursor");
          ref.contentEl.appendChild(ref.streamText);
          ref.contentEl.appendChild(ref.cursorEl);
          ref.renderedLen = full.length;
        } else if (ref.renderedLen < full.length) {
          ref.streamText.appendData(full.slice(ref.renderedLen));
          ref.renderedLen = full.length;
        }
      } else if (!ref.finalized || ref.renderedLen !== full.length) {
        ref.contentEl.classList.remove("streaming");
        ref.streamText = null;
        ref.cursorEl = null;
        ref.contentEl.innerHTML = hasPartText ? md(full) : "";
        ref.renderedLen = full.length;
        ref.finalized = true;
      }
    }
  }
  while (n.segRefs.length > segs.length) {
    const extra = n.segRefs.pop();
    if (extra?.el) extra.el.remove();
  }
  const textRefs = n.segRefs.filter((r, idx) => r && r.type === "text" && segs[idx]?.part && String(segs[idx].part.text || "").trim());
  const showPerPartCopy = textRefs.length > 1 && !msg.streaming;
  textRefs.forEach((r) => {
    if (r.partFoot) r.partFoot.classList.toggle("hidden", !showPerPartCopy);
  });
}

export function getAssistantTextParts(msg) {
  const parts = Array.isArray(msg?.parts) ? msg.parts : [];
  return parts.filter((p) => p && p.type === "text" && String(p.text || "").trim());
}

export function getAssistantFullText(msg) {
  const tParts = getAssistantTextParts(msg);
  if (tParts.length) return tParts.map((p) => String(p.text || "").trim()).join("\n\n");
  return String(msg?.text || "");
}

export function getAssistantLastText(msg) {
  const tParts = getAssistantTextParts(msg);
  if (tParts.length) return String(tParts[tParts.length - 1].text || "").trim();
  return String(msg?.text || "");
}

function extractMessageDocRefs(msg) {
  const seen = new Set();
  const out = [];
  const add = (p) => {
    const clean = String(p || "").trim();
    if (!clean || clean.includes("..") || /\.bak(?:[-_.\d]|$)/i.test(clean) || seen.has(clean)) return;
    seen.add(clean);
    const slash = clean.lastIndexOf("/");
    out.push({ path: clean, label: slash >= 0 ? clean.slice(slash + 1) : clean });
  };
  (msg?.tools || []).forEach((t) => {
    const sum = String(t.summary || "").trim();
    if (sum && !/\s/.test(sum) && /\.(md|markdown|txt|json|ya?ml|mjs|js|ts|py|html|css|sh)$/i.test(sum)) {
      add(sum);
    }
  });
  const txt = getAssistantFullText(msg);
  const re = /(?:file:\/\/([^\s)>`"'\]#]+)|`((?:\/|~\/|\.\.?\/)?[A-Za-z0-9_.\u4e00-\u9fff-][A-Za-z0-9_./\u4e00-\u9fff-]*\.(?:md|markdown))`)/gi;
  let m;
  while ((m = re.exec(txt)) !== null) {
    const raw = m[1] || m[2];
    if (raw) {
      try { add(decodeURIComponent(raw)); } catch { add(raw); }
    }
  }
  return out.slice(0, 6);
}

export function syncAssistantVisibility(n, msg) {
  if (!n || !msg || msg.role === "user") return;
  const fullText = getAssistantFullText(msg);
  const hasText = !!fullText.trim();
  const hasThink = !!(msg.thinking && String(msg.thinking).trim());
  const hasTools = (msg.tools && msg.tools.length > 0) || (n.tools && n.tools.size > 0);
  const textParts = getAssistantTextParts(msg);

  if (n.copyLastBtn) n.copyLastBtn.classList.toggle("hidden", textParts.length <= 1);
  if (n.docChipsEl) {
    if (!msg.streaming && hasText) {
      const refs = extractMessageDocRefs(msg);
      const sig = refs.map((r) => r.path).join("|");
      if (n.docChipsSig !== sig) {
        n.docChipsSig = sig;
        n.docChipsEl.innerHTML = "";
        refs.forEach((r) => {
          const chip = el("button", "msg-doc-chip");
          chip.type = "button";
          chip.title = r.path;
          chip.innerHTML = svgIcon("file-text", 12) + `<span>${esc(r.label)}</span>`;
          chip.addEventListener("click", () => hooks.openDocPath(r.path));
          n.docChipsEl.appendChild(chip);
        });
      }
      n.docChipsEl.classList.toggle("hidden", refs.length === 0);
    } else {
      n.docChipsEl.classList.add("hidden");
    }
  }
  if (n.actionsEl) n.actionsEl.classList.toggle("hidden", !hasText || !!msg.streaming);
  n.el.classList.toggle("is-empty", !hasText && !hasThink && !hasTools);
}

export function isCompactText(t) {
  return /^\s*\/compact(?:\s+.*)?$/i.test(String(t == null ? "" : t));
}

function displayUserText(t) {
  return String(t == null ? "" : t)
    .replace(/(^|\n\n)【文件：([^】]*)】\n```\n[\s\S]*?\n```\n【\/文件】\n?/g, "$1【文件：$2】")
    .trim();
}

function renderCompactContent(wrap, msg) {
  wrap.className = "msg compact-msg";
  wrap.innerHTML = "";
  const st = msg.compactStatus || "done";
  const pill = el("span", "compact-pill " + st);
  if (st === "running") {
    pill.appendChild(el("span", "compact-dot"));
    pill.appendChild(el("span", null, "正在压缩上下文…"));
  } else if (st === "error") {
    pill.innerHTML = svgIcon("alert", 13);
    pill.appendChild(el("span", null, msg.compactError ? "压缩失败：" + msg.compactError : "压缩失败"));
  } else {
    pill.innerHTML = svgIcon("compress", 13);
    pill.appendChild(el("span", null, "已压缩上下文"));
  }
  wrap.appendChild(el("span", "compact-line"));
  wrap.appendChild(pill);
  wrap.appendChild(el("span", "compact-line"));
}

export function updateCompactMsg(msg) {
  if (!msg) return;
  const n = nodes.get(msg.id);
  if (n && n.el) renderCompactContent(n.el, msg);
}

export function ensureNode(msg, animate) {
  if (nodes.has(msg.id)) return nodes.get(msg.id);
  const isCompact = msg.role === "user" && !(msg.thumbs && msg.thumbs.length) && (msg.kind === "compact" || isCompactText(msg.text));
  const wrap = el("div", isCompact ? "msg compact-msg" : "msg " + (msg.role === "user" ? "user" : "assistant"));
  wrap.setAttribute("data-msg-id", String(msg.id));
  const n = { el: wrap, msg };

  if (isCompact) {
    renderCompactContent(wrap, msg);
  } else if (msg.role === "user") {
    const bubble = el("div", "bubble bubble-user");
    const shown = displayUserText(msg.text);
    if (shown) bubble.appendChild(el("span", "btext", shown));
    const thumbs = msg.thumbs || [];
    if (thumbs.length) {
      const grid = el("div", "bubble-imgs" + (thumbs.length === 1 ? " one" : ""));
      thumbs.forEach((src, i) => {
        const im = el("img", "bubble-img");
        im.src = src;
        im.alt = "图片 " + (i + 1);
        im.addEventListener("click", () => hooks.openImageViewer(im.src));
        grid.appendChild(im);
      });
      bubble.appendChild(grid);
    }
    if (!shown && !thumbs.length) bubble.textContent = "（图片）";
    wrap.appendChild(bubble);
    if (shown) {
      const uActs = el("div", "msg-actions");
      const uCopy = el("button", "act-btn");
      uCopy.type = "button";
      uCopy.innerHTML = svgIcon("copy", 13) + '<span class="lbl">复制</span>';
      uCopy.addEventListener("click", () => copyText(shown, uCopy));
      const uReuse = el("button", "act-btn");
      uReuse.type = "button";
      uReuse.innerHTML = svgIcon("pen", 13) + '<span class="lbl">重填</span>';
      uReuse.addEventListener("click", () => hooks.onReusePrompt(shown, msg));
      uActs.appendChild(uCopy);
      uActs.appendChild(uReuse);
      wrap.appendChild(uActs);
    }
  } else {
    const timeline = el("div", "msg-timeline");
    wrap.appendChild(timeline);

    const docChips = el("div", "msg-doc-chips hidden");
    wrap.appendChild(docChips);

    const actions = el("div", "msg-actions");
    const copyBtn = el("button", "act-btn");
    copyBtn.type = "button";
    copyBtn.innerHTML = svgIcon("copy", 14) + '<span class="lbl">复制</span>';
    copyBtn.addEventListener("click", () => copyText(getAssistantFullText(msg), copyBtn));

    const copyLastBtn = el("button", "act-btn hidden");
    copyLastBtn.type = "button";
    copyLastBtn.title = "仅复制最后一段结论消息";
    copyLastBtn.innerHTML = svgIcon("copy", 13) + '<span class="lbl">复制末段</span>';
    copyLastBtn.addEventListener("click", () => copyText(getAssistantLastText(msg), copyLastBtn));

    const copyPlainBtn = el("button", "act-btn");
    copyPlainBtn.type = "button";
    copyPlainBtn.title = "去除 Markdown 格式符号后复制纯文本";
    copyPlainBtn.innerHTML = svgIcon("text", 13) + '<span class="lbl">纯文本</span>';
    copyPlainBtn.addEventListener("click", () => copyText(markdownToPlainText(getAssistantFullText(msg)), copyPlainBtn));

    const readBtn = el("button", "act-btn");
    readBtn.type = "button";
    readBtn.title = "在侧边栏中阅读（支持大纲与源码切换）";
    readBtn.innerHTML = svgIcon("sidebar", 13) + '<span class="lbl">侧栏阅读</span>';
    readBtn.addEventListener("click", () => hooks.openMsgInSidebar(msg, getAssistantFullText(msg)));

    const retryBtn = el("button", "act-btn");
    retryBtn.type = "button";
    retryBtn.title = "重新发送上一条提问";
    retryBtn.innerHTML = svgIcon("refresh", 13) + '<span class="lbl">重试</span>';
    retryBtn.addEventListener("click", () => hooks.onRegenerate(msg));

    actions.appendChild(copyBtn);
    actions.appendChild(copyLastBtn);
    actions.appendChild(copyPlainBtn);
    actions.appendChild(readBtn);
    actions.appendChild(retryBtn);
    wrap.appendChild(actions);

    n.timelineEl = timeline;
    n.partRefs = [];
    n.docChipsEl = docChips;
    n.docChipsSig = "";
    n.copyLastBtn = copyLastBtn;
    n.actionsEl = actions;
    n.tools = new Map();

    ensureAssistantParts(msg);
    syncTimelineParts(n, msg, !msg.streaming);
    syncAssistantVisibility(n, msg);
  }

  nodes.set(msg.id, n);
  $("msgs").appendChild(wrap);
  if (animate) {
    wrap.classList.add("enter");
    setTimeout(() => wrap.classList.remove("enter"), 420);
  }
  return n;
}

let streamDirty = Object.create(null);
let streamRaf = 0;
export function markStreamDirty(id, kind) {
  if (!streamDirty[id]) streamDirty[id] = {};
  streamDirty[id][kind] = true;
  if (!streamRaf) streamRaf = requestAnimationFrame(flushStream);
}
export function flushStream() {
  streamRaf = 0;
  const dirty = streamDirty;
  streamDirty = Object.create(null);
  for (const id in dirty) {
    const msg = msgById[id];
    const n = nodes.get(id);
    if (!msg || !n) continue;
    syncTimelineParts(n, msg, !msg.streaming);
    syncAssistantVisibility(n, msg);
  }
  maybeFollow();
}

export function finalizeAssistantMessage(msg) {
  if (!msg) return;
  msg.streaming = false;
  delete streamDirty[msg.id];
  const n = nodes.get(msg.id);
  if (!n) return;
  syncTimelineParts(n, msg, true);
  syncAssistantVisibility(n, msg);
}

export function renderAll() {
  msgById = Object.create(null);
  state.messages.forEach((m) => { msgById[m.id] = m; });
  $("msgs").innerHTML = "";
  nodes.clear();
  state.messages.forEach((m) => ensureNode(m, false));
  const showLoading = Boolean(state.loadingSession) && state.messages.length === 0;
  if ($("sessionLoading")) $("sessionLoading").classList.toggle("hidden", !showLoading);
  const loadingText = $("sessionLoadingText");
  if (showLoading) {
    if (!loadingHintTimer) {
      if (loadingText) loadingText.textContent = "正在加载历史会话…";
      loadingHintTimer = setTimeout(() => {
        loadingHintTimer = 0;
        if (loadingText && state.loadingSession) {
          loadingText.textContent = "会话较大，正在恢复历史…（可取消并新建）";
        }
      }, 8000);
    }
  } else if (loadingHintTimer) {
    clearTimeout(loadingHintTimer);
    loadingHintTimer = 0;
    if (loadingText) loadingText.textContent = "正在加载历史会话…";
  }
  $("empty").classList.toggle("hidden", showLoading || state.messages.length > 0);
  document.body.classList.toggle("is-empty-chat", state.messages.length === 0 && !state.loadingSession);
  hooks.onRefreshHeader();
  syncTyping();
  if (state.messages.length > 0) forceFollow();
}

export function syncTyping() {
  const streaming = state.messages.some(
    (m) => m.role === "assistant" && m.streaming && (m.text || m.thinking || (m.tools && m.tools.length))
  );
  $("typing").classList.toggle("hidden", (!state.busy && !state.bgRunning) || streaming);
  $("stop").classList.toggle("hidden", !state.busy);
  hooks.updateComposerState();
  hooks.onRefreshHeader();
}

// ---------- In-App Permission Card (queued, never drops concurrent requests) ----------
const permissionQueue = [];
let activePermission = null;

function renderNextPermissionCard() {
  const bar = $("approvalBar");
  if (!bar) return;
  if (activePermission) return;
  const next = permissionQueue.shift();
  if (!next) {
    bar.classList.add("hidden");
    return;
  }
  activePermission = next;
  const { params, onDecide } = next;
  bar.innerHTML = "";
  const head = el("div", "approval-head");
  head.innerHTML = svgIcon("alert", 15);
  const tc = params?.toolCall || {};
  const qBadge = permissionQueue.length > 0 ? `（另有 ${permissionQueue.length} 项待审批）` : "";
  head.appendChild(el("span", null, "请求执行工具：" + (tc.name || tc.kind || "工具") + qBadge));
  bar.appendChild(head);

  const detail = JSON.stringify(tc.rawInput || tc.args || tc, null, 2).slice(0, 600);
  if (detail) bar.appendChild(el("pre", "approval-pre", detail));

  const opts = params?.options || [];
  const row = el("div", "approval-opts");
  const allowOnce = opts.find((o) => o.kind === "allow_once") || opts.find((o) => String(o.kind || "").includes("allow"));
  const allowAlways = opts.find((o) => o.kind === "allow_always");
  const reject = opts.find((o) => String(o.kind || "").includes("reject"));

  const decide = (optionId) => {
    activePermission = null;
    bar.classList.add("hidden");
    try { onDecide(optionId); } catch {}
    renderNextPermissionCard();
  };

  if (reject) {
    const b = el("button", "abtn danger", "拒绝");
    b.type = "button";
    b.addEventListener("click", () => decide(reject.optionId));
    row.appendChild(b);
  }
  if (allowAlways) {
    const b = el("button", "abtn", "始终允许");
    b.type = "button";
    b.addEventListener("click", () => decide(allowAlways.optionId));
    row.appendChild(b);
  }
  if (allowOnce || opts[0]) {
    const opt = allowOnce || opts[0];
    const b = el("button", "abtn primary", "允许本次");
    b.type = "button";
    b.addEventListener("click", () => decide(opt.optionId));
    row.appendChild(b);
  }
  bar.appendChild(row);
  bar.classList.remove("hidden");
  forceFollow();
}

export function showPermissionCard(params, onDecide) {
  permissionQueue.push({ params, onDecide });
  renderNextPermissionCard();
}

export function clearPermissionCards() {
  permissionQueue.length = 0;
  activePermission = null;
  const bar = $("approvalBar");
  if (bar) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
  }
}

// ---------- Attachments ----------
function compressImage(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => {
      try {
        let max = 1280, w = im.width, h = im.height;
        if (w > max || h > max) { const k = Math.min(max / w, max / h); w = Math.round(w * k); h = Math.round(h * k); }
        const c = document.createElement("canvas");
        c.width = w; c.height = h;
        c.getContext("2d").drawImage(im, 0, 0, w, h);
        const full = c.toDataURL("image/jpeg", 0.82);
        const tw = Math.min(160, w), th = Math.max(1, Math.round(h * tw / w));
        const tc = document.createElement("canvas");
        tc.width = tw; tc.height = th;
        tc.getContext("2d").drawImage(im, 0, 0, tw, th);
        const thumb = tc.toDataURL("image/jpeg", 0.7);
        URL.revokeObjectURL(url);
        resolve({ data: full, thumb });
      } catch {
        URL.revokeObjectURL(url);
        resolve(null);
      }
    };
    im.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    im.src = url;
  });
}

export function addImageFiles(files) {
  const imgs = Array.from(files || []).filter((f) => /^image\//.test(f.type || ""));
  if (!imgs.length) return;
  const slots = Math.max(0, 4 - state.pendingAttachments.length);
  const list = imgs.slice(0, slots);
  if (imgs.length > list.length) toast("最多 4 个附件，已忽略多余图片", "warn");
  list.forEach((f) => {
    const slot = { kind: "image", loading: true, file: f };
    state.pendingAttachments.push(slot);
    compressImage(f).then((img) => {
      const idx = state.pendingAttachments.indexOf(slot);
      if (idx < 0) return;
      if (!img) {
        state.pendingAttachments[idx] = { kind: "image", failed: true, file: f };
        toast("图片解码失败", "warn");
      } else {
        state.pendingAttachments[idx] = { kind: "image", data: img.data, thumb: img.thumb };
      }
      renderTray();
      hooks.updateComposerState();
    });
  });
  renderTray();
  hooks.updateComposerState();
}

export function addTextFiles(files) {
  const list = Array.from(files || []).slice(0, Math.max(0, 4 - state.pendingAttachments.length));
  list.forEach((f) => {
    if (f.size > 200 * 1024) { toast("文件超过 200KB，已忽略", "warn"); return; }
    if (!f.size) { toast("文件为空，已忽略", "warn"); return; }
    f.text().then((txt) => {
      if (txt.includes("\u0000")) { toast("不支持二进制文件，可改为发图或让 Agent 直接读路径", "warn"); return; }
      if (state.pendingAttachments.length >= 4) return;
      state.pendingAttachments.push({ kind: "file", name: f.name || "file.txt", size: f.size, text: txt });
      renderTray();
      hooks.updateComposerState();
    }).catch(() => toast("读取文件失败", "error"));
  });
}

export function renderTray() {
  const attachTray = $("attachTray");
  if (!attachTray) return;
  const tray = $("attachTrayScroll") || attachTray;
  tray.innerHTML = "";
  const n = state.pendingAttachments.length;
  attachTray.classList.toggle("hidden", n === 0);
  if ($("attachCount")) {
    $("attachCount").textContent = n ? `${n}/4` : "";
    $("attachCount").classList.toggle("hidden", n === 0);
  }
  state.pendingAttachments.forEach((a, idx) => {
    if (a.kind === "file") {
      const card = el("div", "attach-file");
      const ico = el("span", "file-ico");
      ico.innerHTML = svgIcon("file-text", 16);
      card.appendChild(ico);
      const meta = el("span", "file-meta");
      meta.appendChild(el("span", "file-name", a.name));
      meta.appendChild(el("span", "file-size", fmtSize(a.size)));
      card.appendChild(meta);
      const delF = el("button", "attach-del");
      delF.type = "button";
      delF.innerHTML = '<span class="del-dot">' + svgIcon("x", 10) + "</span>";
      delF.addEventListener("click", () => { state.pendingAttachments.splice(idx, 1); renderTray(); hooks.updateComposerState(); });
      card.appendChild(delF);
      tray.appendChild(card);
      return;
    }
    const chip = el("div", "attach-thumb");
    const frame = el("span", "thumb-img");
    if (a.thumb) {
      const img = el("img");
      img.src = a.thumb;
      img.alt = "待发送图片";
      img.addEventListener("click", () => hooks.openImageViewer(a.data || a.thumb));
      frame.appendChild(img);
    }
    chip.appendChild(frame);
    if (a.loading) chip.appendChild(el("span", "upload-mask", "处理中"));
    const del = el("button", "attach-del");
    del.type = "button";
    del.innerHTML = '<span class="del-dot">' + svgIcon("x", 10) + "</span>";
    del.addEventListener("click", () => { state.pendingAttachments.splice(idx, 1); renderTray(); hooks.updateComposerState(); });
    chip.appendChild(del);
    tray.appendChild(chip);
  });
  hooks.syncViewport();
}

// ---------- Find & Export ----------
let findHits = [], findIdx = -1;
export function runFind() {
  const q = ($("findInput").value || "").trim().toLowerCase();
  findHits = [];
  findIdx = -1;
  $("msgs").querySelectorAll(".msg").forEach((b) => {
    b.classList.remove("find-hit");
    if (q && b.textContent.toLowerCase().includes(q)) findHits.push(b);
  });
  if (findHits.length) jumpFind(0);
  else $("findCount").textContent = "0 / 0";
}
export function jumpFind(idx) {
  if (!findHits.length) return;
  findIdx = ((idx % findHits.length) + findHits.length) % findHits.length;
  findHits.forEach((n) => n.classList.remove("find-hit"));
  const target = findHits[findIdx];
  target.classList.add("find-hit");
  target.scrollIntoView({ block: "center", behavior: "smooth" });
  $("findCount").textContent = `${findIdx + 1} / ${findHits.length}`;
}
export function stepFind(delta) {
  jumpFind(findIdx + delta);
}

export function exportCurrentChatMarkdown() {
  if (!state.messages.length) { toast("当前会话为空"); return; }
  const lines = [`# ${state.sessionTitle || "Antigravity 会话"}`, "", `- 工作区: \`${state.sessionCwd || ""}\``, `- 会话 ID: \`${state.sessionId || ""}\``, ""];
  state.messages.forEach((m) => {
    lines.push("## " + (m.role === "user" ? "用户" : (m.modelName || "Antigravity")));
    if (m.role === "assistant" && Array.isArray(m.parts) && m.parts.length) {
      m.parts.forEach((p) => {
        if (p.type === "think" && p.text) {
          const title = p.zhSummary ? `思考过程：${p.zhSummary}` : "思考过程";
          lines.push("", `<details><summary>${title}</summary>`, "", p.zhText || p.text, "", "</details>");
        }
        else if (p.type === "text" && p.text) lines.push("", p.text);
        else if (p.type === "tools" && p.tools?.length) {
          lines.push("", "**工具调用：**");
          p.tools.forEach((t) => lines.push(`- \`${t.name}\` (${t.status || ""})${t.summary ? ": " + t.summary : ""}`));
        }
      });
    } else {
      if (m.thinking) lines.push("", "<details><summary>思考过程</summary>", "", m.thinking, "", "</details>");
      if (m.text) lines.push("", m.text);
      if (m.tools?.length) {
        lines.push("", "**工具调用：**");
        m.tools.forEach((t) => lines.push(`- \`${t.name}\` (${t.status || ""})${t.summary ? ": " + t.summary : ""}`));
      }
    }
    lines.push("");
  });
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `antigravity-${state.sessionId ? state.sessionId.slice(0, 8) : "chat"}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast("已导出 Markdown");
}
