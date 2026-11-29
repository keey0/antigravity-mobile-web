import { $, el, esc, svgIcon, fmtSize, fmtDuration, haptic, toast, copyText, shouldReduceMotion, state, settings } from "./state.js";
import { md, markdownToPlainText, renderDiffHtml, buildUnifiedDiff, isUnifiedDiffText } from "./markdown.js";

const nodes = new Map();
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
function updateToBottom() {
  const show = !state.follow && bottomGap() > FOLLOW_SHOW_PX;
  const btn = $("toBottom");
  if (!btn) return;
  btn.classList.remove("hidden");
  btn.classList.toggle("is-visible", show);
  btn.setAttribute("aria-hidden", show ? "false" : "true");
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
  chat.addEventListener("scroll", () => {
    if (programmaticScroll) { updateToBottom(); return; }
    const gap = bottomGap();
    if (gap <= FOLLOW_RESTORE_PX) state.follow = true;
    else if (gap > FOLLOW_LEAVE_PX) state.follow = false;
    updateToBottom();
  }, { passive: true });
  chat.addEventListener("touchstart", () => { cancelSmoothScroll(); }, { passive: true });
  chat.addEventListener("touchmove", () => { cancelSmoothScroll(); userScrollUntil = Date.now() + 700; }, { passive: true });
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

export function formatToolPurpose(tool) {
  if (!tool) return "";
  const raw = tool.rawArgs && typeof tool.rawArgs === "object" ? tool.rawArgs : null;
  const preferred = raw && (raw.toolSummary || raw.Description || raw.description);
  if (typeof preferred === "string" && preferred.trim()) {
    return preferred.trim().split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 120) || "";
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
  const purpose = el("span", "tool-purpose", formatToolPurpose(tool));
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
      act.textContent = humanizeToolVerb(t.name || t.kind, t.kind);
      const nextKind = toolKind(t.name || t.kind, t.kind);
      det.setAttribute("data-kind", nextKind);
      const st = normalizeToolStatus(t.status);
      det.setAttribute("data-status", st);
      det.classList.toggle("is-running", st === "running");
      det.classList.toggle("is-done", st === "done");
      det.classList.toggle("is-error", st === "error");
      det.classList.toggle("is-active-running", Boolean(activeFlag && st === "running"));

      const purposeText = formatToolPurpose(t);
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
  n.tools.set(tool.id, { el: det, _ref: ref });
  container.appendChild(det);
  ref.update(tool, isActiveRunning);
}

setInterval(() => {
  const msgsEl = $("msgs");
  if (!msgsEl) return;
  const cards = msgsEl.querySelectorAll('.tool-item[data-status="running"]');
  cards.forEach((c) => c._ref?.tick?.());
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

function renderToolsPart(n, part, ref, finalizeAll) {
  const list = Array.isArray(part.tools) ? part.tools : [];
  const running = [];
  const finished = [];
  for (const t of list) {
    if (!finalizeAll && normalizeToolStatus(t.status) === "running") running.push(t);
    else finished.push(t);
  }
  const latestRunning = running.length ? running[running.length - 1] : null;
  const useGroup = settings.autoCollapseTools !== false && finished.length >= 3;

  if (!useGroup) {
    ref.groupPill.classList.add("hidden");
    ref.groupBody.classList.add("hidden");
    for (const t of list) {
      toolCard(n, t, ref.activeSlot, t === latestRunning);
    }
    return;
  }

  const collapsedTools = finished.concat(running.slice(0, Math.max(0, running.length - 1)));
  for (const t of collapsedTools) {
    toolCard(n, t, ref.groupBody, false);
  }
  if (latestRunning) {
    toolCard(n, latestRunning, ref.activeSlot, true);
  }

  const errCount = finished.filter((t) => {
    const st = normalizeToolStatus(t.status);
    return st === "error" || st === "cancelled";
  }).length;
  const extraRun = running.length > 1 ? running.length - 1 : 0;
  const open = Boolean(part.groupOpen);

  ref.groupPill.classList.remove("hidden");
  ref.groupPill.classList.toggle("open", open);
  ref.groupPill.classList.toggle("has-err", errCount > 0);
  ref.groupPill.setAttribute("aria-expanded", open ? "true" : "false");
  ref.groupBody.classList.toggle("hidden", !open);

  const icoName = errCount > 0 ? "alert" : "check";
  let label = `已完成 ${finished.length} 步操作`;
  if (errCount > 0) label += `（${errCount} 异常）`;
  if (extraRun > 0) label += ` · +${extraRun} 并行`;
  const hint = open ? "点击收起" : "点击展开";
  ref.groupPillIco.innerHTML = svgIcon(icoName, 13);
  ref.groupPillLabel.textContent = label;
  ref.groupPillHint.textContent = hint;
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

export function syncTimelineParts(n, msg, finalizeAll) {
  if (!n || !n.timelineEl) return;
  const parts = ensureAssistantParts(msg);
  if (!n.partRefs) n.partRefs = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    let ref = n.partRefs[i];
    if (!ref || ref.type !== part.type) {
      ref = { type: part.type, renderedLen: 0, finalized: false };
      if (part.type === "think") {
        const think = el("div", "thinking-wrap hidden");
        if (settings.expandThinking) think.classList.add("is-open");
        const row = el("button", "thinking-row");
        row.type = "button";
        row.setAttribute("aria-expanded", think.classList.contains("is-open") ? "true" : "false");
        const icoEl = el("span", "think-ico");
        icoEl.innerHTML = svgIcon("brain", 14);
        const label = el("span", "think-label", "思考中");
        const dot = el("span", "think-dot");
        const preview = el("span", "think-preview");
        const dur = el("span", "think-dur tnum");
        const chev = el("span", "think-chev");
        chev.innerHTML = svgIcon("chev-down", 12);
        row.appendChild(icoEl); row.appendChild(label); row.appendChild(dot);
        row.appendChild(preview); row.appendChild(dur); row.appendChild(chev);
        const tbody = el("div", "think-body");
        think.appendChild(row);
        think.appendChild(tbody);
        row.addEventListener("click", () => {
          const open = !think.classList.contains("is-open");
          think.classList.toggle("is-open", open);
          row.setAttribute("aria-expanded", open ? "true" : "false");
        });
        n.timelineEl.appendChild(think);
        ref.el = think;
        ref.row = row;
        ref.label = label;
        ref.preview = preview;
        ref.dur = dur;
        ref.body = tbody;
      } else if (part.type === "tools") {
        const toolsBox = el("div", "tools");
        const pill = el("button", "tools-group-pill hidden");
        pill.type = "button";
        pill.setAttribute("aria-expanded", "false");
        const pillIco = el("span", "tools-group-ico");
        const pillLabel = el("span", "tools-group-label");
        const pillHint = el("span", "tools-group-hint");
        const pillChev = el("span", "tools-group-chev");
        pillChev.innerHTML = svgIcon("chev-down", 12);
        pill.appendChild(pillIco);
        pill.appendChild(pillLabel);
        pill.appendChild(pillHint);
        pill.appendChild(pillChev);
        const groupBody = el("div", "tools-group-body hidden");
        const activeSlot = el("div", "tools-active-slot");
        toolsBox.appendChild(pill);
        toolsBox.appendChild(groupBody);
        toolsBox.appendChild(activeSlot);
        pill.addEventListener("click", () => {
          part.groupOpen = !part.groupOpen;
          renderToolsPart(n, part, ref, !msg.streaming);
        });
        n.timelineEl.appendChild(toolsBox);
        ref.el = toolsBox;
        ref.groupPill = pill;
        ref.groupPillIco = pillIco;
        ref.groupPillLabel = pillLabel;
        ref.groupPillHint = pillHint;
        ref.groupBody = groupBody;
        ref.activeSlot = activeSlot;
      } else {
        const bubbleA = el("div", "bubble bubble-ai is-empty");
        const content = el("div", "content");
        const partFoot = el("div", "part-actions hidden");
        const partCopy = el("button", "part-copy-btn");
        partCopy.type = "button";
        partCopy.innerHTML = svgIcon("copy", 12) + '<span class="lbl">复制此段</span>';
        partCopy.addEventListener("click", () => copyText(part.text || "", partCopy));
        partFoot.appendChild(partCopy);
        bubbleA.appendChild(content);
        bubbleA.appendChild(partFoot);
        n.timelineEl.appendChild(bubbleA);
        ref.el = bubbleA;
        ref.contentEl = content;
        ref.partFoot = partFoot;
      }
      n.partRefs[i] = ref;
    }

    if (part.type === "think") {
      const tt = part.text || "";
      const isActiveThink = !finalizeAll && !!msg.streaming && i === parts.length - 1;
      ref.el.classList.toggle("hidden", !tt.trim());
      ref.el.classList.toggle("is-running", isActiveThink);
      if (part.thinkStartedAt == null) part.thinkStartedAt = Date.now();
      if (ref.wasActive && !isActiveThink && part.thinkDurationMs == null) {
        part.thinkDurationMs = Date.now() - part.thinkStartedAt;
      }
      ref.wasActive = isActiveThink;
      ref.label.textContent = isActiveThink ? "思考中" : "已思考";
      ref.preview.textContent = extractLiveThinkLine(tt, isActiveThink);
      ref.dur.textContent = !isActiveThink && part.thinkDurationMs != null ? fmtDuration(part.thinkDurationMs) : "";
      if (!ref.textNode) {
        ref.body.textContent = tt;
        ref.textNode = ref.body.firstChild;
        ref.renderedLen = tt.length;
      } else if (ref.renderedLen < tt.length) {
        ref.textNode.appendData(tt.slice(ref.renderedLen));
        ref.renderedLen = tt.length;
      }
    } else if (part.type === "tools") {
      renderToolsPart(n, part, ref, finalizeAll);
    } else {
      const full = part.text || "";
      const hasPartText = !!full.trim();
      ref.el.classList.toggle("is-empty", !hasPartText);
      const isStreamingTail = !finalizeAll && !!msg.streaming && i === parts.length - 1;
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
  const textRefs = (n.partRefs || []).filter((r, idx) => r && r.type === "text" && parts[idx] && String(parts[idx].text || "").trim());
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
    syncTimelineParts(n, msg, false);
    syncAssistantVisibility(n, msg);
  }
  maybeFollow();
}

export function finalizeAssistantMessage(msg) {
  if (!msg) return;
  msg.streaming = false;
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

// ---------- In-App Permission Card ----------
export function showPermissionCard(params, onDecide) {
  const bar = $("approvalBar");
  if (!bar) return;
  bar.innerHTML = "";
  const head = el("div", "approval-head");
  head.innerHTML = svgIcon("alert", 15);
  const tc = params?.toolCall || {};
  head.appendChild(el("span", null, "请求执行工具：" + (tc.name || tc.kind || "工具")));
  bar.appendChild(head);

  const detail = JSON.stringify(tc.rawInput || tc.args || tc, null, 2).slice(0, 600);
  if (detail) bar.appendChild(el("pre", "approval-pre", detail));

  const opts = params?.options || [];
  const row = el("div", "approval-opts");
  const allowOnce = opts.find((o) => o.kind === "allow_once") || opts.find((o) => String(o.kind || "").includes("allow"));
  const allowAlways = opts.find((o) => o.kind === "allow_always");
  const reject = opts.find((o) => String(o.kind || "").includes("reject"));

  if (reject) {
    const b = el("button", "abtn danger", "拒绝");
    b.type = "button";
    b.addEventListener("click", () => { bar.classList.add("hidden"); onDecide(reject.optionId); });
    row.appendChild(b);
  }
  if (allowAlways) {
    const b = el("button", "abtn", "始终允许");
    b.type = "button";
    b.addEventListener("click", () => { bar.classList.add("hidden"); onDecide(allowAlways.optionId); });
    row.appendChild(b);
  }
  if (allowOnce || opts[0]) {
    const opt = allowOnce || opts[0];
    const b = el("button", "abtn primary", "允许本次");
    b.type = "button";
    b.addEventListener("click", () => { bar.classList.add("hidden"); onDecide(opt.optionId); });
    row.appendChild(b);
  }
  bar.appendChild(row);
  bar.classList.remove("hidden");
  forceFollow();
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
        if (p.type === "think" && p.text) lines.push("", "<details><summary>思考过程</summary>", "", p.text, "", "</details>");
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
