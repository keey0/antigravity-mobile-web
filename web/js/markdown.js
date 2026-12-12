import { esc, svgIcon } from "./state.js";

const LANGS = new Set([
  "js", "ts", "javascript", "typescript", "jsx", "tsx", "json", "bash", "sh", "shell", "zsh",
  "python", "py", "html", "css", "yaml", "yml", "sql", "go", "rust", "java", "c", "cpp",
  "txt", "text", "diff", "http", "markdown", "md", "xml", "toml", "ini", "powershell", "ps1",
  "console", "log", "terminal"
]);

function codeLabel(lang) {
  const l = String(lang || "").trim().toLowerCase();
  if (!l) return "CODE";
  const map = { javascript: "JS", typescript: "TS", python: "PY", yaml: "YAML", yml: "YAML", markdown: "MD" };
  return map[l] || l.toUpperCase();
}

export function highlightCode(code, lang) {
  const src = code == null ? "" : String(code);
  try {
    const l = String(lang || "").toLowerCase();
    const mode = /^(bash|sh|shell|zsh|console|terminal|log|diff|powershell|ps1)$/.test(l) ? "bash"
      : /^(js|javascript|ts|typescript|jsx|tsx|json|html|css|xml|yaml|yml|toml|ini|sql|py|python|go|rust)$/.test(l) ? "js" : "";
    if (!mode) return esc(src);
    const KW_BASH = new Set(["if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while", "case", "esac", "function", "return", "export", "local", "source", "set", "echo", "cd", "exit", "read", "sudo", "rm", "ps", "kill", "node", "npm", "git"]);
    const KW_JS = new Set(["const", "let", "var", "function", "return", "if", "else", "for", "while", "new", "class", "extends", "import", "export", "from", "await", "async", "true", "false", "null", "undefined", "this", "typeof", "of", "try", "catch", "finally", "def", "func", "fn"]);
    let out = "";
    const span = (cls, text) => { out += `<span class="tok-${cls}">${esc(text)}</span>`; };
    let i = 0;
    const n = src.length;
    while (i < n) {
      const c = src.charAt(i);
      if (mode === "bash" && c === "#" && (i === 0 || /[\s;|&()]/.test(src.charAt(i - 1)))) {
        let e = src.indexOf("\n", i); if (e < 0) e = n;
        span("c", src.slice(i, e)); i = e; continue;
      }
      if (mode === "js" && c === "/" && src.charAt(i + 1) === "/") {
        let e = src.indexOf("\n", i); if (e < 0) e = n;
        span("c", src.slice(i, e)); i = e; continue;
      }
      if (mode === "js" && c === "/" && src.charAt(i + 1) === "*") {
        let e = src.indexOf("*/", i + 2); e = e < 0 ? n : e + 2;
        span("c", src.slice(i, e)); i = e; continue;
      }
      if (c === '"' || c === "'" || (mode === "js" && c === "`")) {
        const q = c;
        let j = i + 1;
        while (j < n) {
          const ch = src.charAt(j);
          if (ch === "\\") { j += 2; continue; }
          if (ch === q) { j++; break; }
          if (mode !== "js" && ch === "\n") break;
          j++;
        }
        span("s", src.slice(i, Math.min(j, n))); i = Math.min(j, n); continue;
      }
      if (/[0-9]/.test(c) && (i === 0 || /[^A-Za-z0-9_$]/.test(src.charAt(i - 1)))) {
        const mnum = /^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)/.exec(src.slice(i));
        if (mnum) { span("n", mnum[0]); i += mnum[0].length; continue; }
      }
      if (/[A-Za-z_$]/.test(c)) {
        const wm = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i));
        if (wm) {
          const w = wm[0];
          const kw = mode === "bash" ? KW_BASH : KW_JS;
          if (kw.has(w)) span("k", w); else out += esc(w);
          i += w.length; continue;
        }
      }
      if (mode === "bash" && c === "$" && (i === 0 || src.charAt(i - 1) === "\n")) { span("p", "$"); i++; continue; }
      if (mode === "bash" && c === "-" && /[A-Za-z]/.test(src.charAt(i + 1) || "")) {
        const fm = /^-[A-Za-z][A-Za-z0-9-]*/.exec(src.slice(i));
        if (fm) { span("s", fm[0]); i += fm[0].length; continue; }
      }
      out += esc(c); i++;
    }
    return out;
  } catch {
    return esc(code);
  }
}

function decodeFileUrl(url) {
  const raw = String(url || "").replace(/^file:\/\//i, "").split("#")[0];
  try { return decodeURIComponent(raw); } catch { return raw; }
}

const DOC_EXT_RE = /^(?:\/|~\/|\.\.?\/)?[A-Za-z0-9_.\u4e00-\u9fff-][A-Za-z0-9_./\u4e00-\u9fff-]*\.(?:md|markdown|txt|json|ya?ml|mjs|js|ts|tsx|jsx|py|css|html|sh|png|jpe?g|webp|gif|bmp|ico|avif|svg)$/i;
const IMG_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp|ico|avif|svg)$/i;

function fmtInline(s) {
  let b = esc(s);
  b = b.replace(/`([^`\n]+)`/g, (_m, inner) => {
    const raw = inner.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    if (raw.includes("/") && DOC_EXT_RE.test(raw) && !raw.includes("..")) {
      return `<code class="doc-code-link" role="button" tabindex="0" data-doc-path="${esc(raw)}" title="在侧栏打开">${inner}</code>`;
    }
    return `<code>${inner}</code>`;
  });
  b = b.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  b = b.replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  b = b.replace(/!\[([^\]]*)\]\(((?:https?:\/\/|file:\/\/|\/|~\/)[^\s)]+)\)/g, (_m, alt, rawUrl) => {
    const cleanUrl = rawUrl.replace(/&amp;/g, "&");
    if (/^https?:\/\//i.test(cleanUrl)) {
      return `<span class="md-img-card"><img class="md-inline-img" src="${esc(cleanUrl)}" alt="${alt}" loading="lazy"></span>`;
    }
    const p = cleanUrl.startsWith("file://") ? decodeFileUrl(cleanUrl) : cleanUrl;
    const rawSrc = `/api/workspace/raw?path=${encodeURIComponent(p)}`;
    const cap = alt ? `<span class="md-img-cap">${alt}</span>` : "";
    return `<span class="md-img-card" role="button" tabindex="0" data-doc-path="${esc(p)}" title="点击在侧栏查看大图"><img class="md-inline-img" src="${esc(rawSrc)}" alt="${alt}" loading="lazy">${cap}</span>`;
  });
  b = b.replace(/\[([^\]]+)\]\(((?:https?|file):\/\/[^\s)]+)\)/g, (_m, label, url) => {
    if (url.startsWith("file://")) {
      const p = decodeFileUrl(url);
      const ico = IMG_EXT_RE.test(p) ? "image" : "file-text";
      return `<button type="button" class="doc-link" data-doc-path="${esc(p)}" title="${esc(p)}">${svgIcon(ico, 12)}<span>${label}</span></button>`;
    }
    return `<a href="${url}" target="_blank" rel="noreferrer">${label}</a>`;
  });
  return b;
}

function fmtText(lines) { return fmtInline(lines.join("\n")).replace(/\n/g, "<br>"); }

function tableHtml(lines) {
  const rows = lines.map((l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim()));
  const head = rows.shift() || [];
  rows.shift();
  let out = '<div class="tablewrap"><table><thead><tr>';
  head.forEach((c) => { out += `<th>${fmtInline(c)}</th>`; });
  out += "</tr></thead><tbody>";
  rows.forEach((r) => {
    out += "<tr>";
    for (let i = 0; i < head.length; i++) out += `<td>${fmtInline(r[i] || "")}</td>`;
    out += "</tr>";
  });
  return out + "</tbody></table></div>";
}

function codeBlock(lang, code) {
  return `<div class="codeblock"><div class="codehead"><span class="lang">${esc(codeLabel(lang))}</span>` +
    `<button class="copycode" type="button" aria-label="复制代码">${svgIcon("copy", 13)}<span class="lbl">复制</span></button>` +
    `</div><pre class="codebody"><code>${highlightCode(code, lang)}</code></pre></div>`;
}

function mdBlocks(text, headings) {
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  const out = [];
  let i = 0;
  const isTableSep = (l) => l.includes("|") && /^[\s:|-]+$/.test(l) && l.includes("-");
  const isBlockStart = (l) =>
    /^(#{1,6}\s|>\s?|\s*[-*]\s+\S|\s*\d+[.)]\s+\S)/.test(l) || /^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(l.trim()) || isTableSep(l);

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const lv = Math.min(6, h[1].length);
      if (headings && lv <= 4) {
        const hid = `md-h-${headings.length}`;
        headings.push({ id: hid, level: lv, text: h[2].replace(/[*_`~]/g, "").trim() });
        out.push(`<h${lv} id="${hid}">${fmtInline(h[2])}</h${lv}>`);
      } else {
        out.push(`<h${lv}>${fmtInline(h[2])}</h${lv}>`);
      }
      i++;
      continue;
    }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line.trim())) { out.push("<hr>"); i++; continue; }
    if (line.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const tbl = [line, lines[i + 1]]; i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) { tbl.push(lines[i]); i++; }
      out.push(tableHtml(tbl)); continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const q = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, "")); i++; }
      out.push(`<blockquote>${fmtText(q)}</blockquote>`); continue;
    }
    const task = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/;
    if (task.test(line)) {
      const items = [];
      while (i < lines.length) { const tm = lines[i].match(task); if (!tm) break; items.push({ done: tm[1].toLowerCase() === "x", text: tm[2] }); i++; }
      out.push('<ul class="tasks">' + items.map((it) =>
        `<li><input type="checkbox" disabled${it.done ? " checked" : ""}><span>${fmtInline(it.text)}</span></li>`
      ).join("") + "</ul>");
      continue;
    }
    const ul = /^\s*[-*]\s+(.*)$/;
    if (ul.test(line)) {
      const li = [];
      while (i < lines.length) { const um = lines[i].match(ul); if (!um) break; li.push(um[1]); i++; }
      out.push("<ul>" + li.map((x) => `<li>${fmtInline(x)}</li>`).join("") + "</ul>");
      continue;
    }
    const ol = /^\s*(\d+)[.)]\s+(.*)$/;
    if (ol.test(line)) {
      const oi = [];
      while (i < lines.length) { const om = lines[i].match(ol); if (!om) break; oi.push(om[2]); i++; }
      out.push("<ol>" + oi.map((x) => `<li>${fmtInline(x)}</li>`).join("") + "</ol>");
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) { para.push(lines[i]); i++; }
    if (!para.length) { para.push(line); i++; }
    out.push(`<p>${fmtText(para)}</p>`);
  }
  return out.join("");
}

export function mdWithHeadings(src) {
  if (!src) return { html: "", headings: [] };
  const lines = String(src).replace(/\r/g, "").split("\n");
  const headings = [];
  let out = "";
  let buf = [];
  let fence = null;
  const flushText = () => { if (buf.length) { out += mdBlocks(buf.join("\n"), headings); buf = []; } };
  for (const line of lines) {
    if (!fence) {
      const open = line.match(/^ {0,3}(`{3,})[ \t]*([^`]*)$/);
      if (open) {
        flushText();
        const info = (open[2] || "").trim().split(/\s+/)[0].toLowerCase();
        fence = { ticks: open[1].length, lang: LANGS.has(info) ? info : "", lines: [] };
        continue;
      }
      buf.push(line);
      continue;
    }
    const close = line.match(/^ {0,3}(`{3,})[ \t]*$/);
    if (close && close[1].length >= fence.ticks) {
      out += codeBlock(fence.lang, fence.lines.join("\n"));
      fence = null;
      continue;
    }
    fence.lines.push(line);
  }
  if (fence) out += codeBlock(fence.lang, fence.lines.join("\n"));
  flushText();
  return { html: out, headings };
}

export function md(src) {
  return mdWithHeadings(src).html;
}

export function markdownToPlainText(src) {
  if (!src) return "";
  const lines = String(src).replace(/\r/g, "").split("\n");
  const out = [];
  let fence = null;
  for (const line of lines) {
    if (!fence) {
      const open = line.match(/^ {0,3}(`{3,})[ \t]*([^`]*)$/);
      if (open) { fence = open[1].length; continue; }
    } else {
      const close = line.match(/^ {0,3}(`{3,})[ \t]*$/);
      if (close && close[1].length >= fence) { fence = null; continue; }
      out.push(line);
      continue;
    }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) { out.push("---"); continue; }
    let s = line
      .replace(/^#{1,6}\s+/, "")
      .replace(/^\s*>\s?/, "")
      .replace(/^\s*[-*]\s+\[[ xX]\]\s+/, "• ")
      .replace(/^\s*[-*]\s+/, "• ")
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, lbl, url) => (url.startsWith("file://") ? lbl : `${lbl} (${url})`))
      .replace(/\*\*([^*\n]+)\*\*/g, "$1")
      .replace(/__([^_\n]+)__/g, "$1")
      .replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1$2")
      .replace(/~~([^~\n]+)~~/g, "$1")
      .replace(/`([^`\n]+)`/g, "$1");
    out.push(s);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function isUnifiedDiffText(text) {
  const s = String(text || "");
  if (!s.trim()) return false;
  if (/^diff --git /m.test(s) || /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(s)) return true;
  return /^--- [^\n]+\n\+\+\+ [^\n]+/m.test(s);
}

export function buildUnifiedDiff(oldText, newText, filePath = "file") {
  const cleanPath = String(filePath || "file").replace(/^\/+/, "");
  const hasOld = oldText != null && String(oldText) !== "";
  const hasNew = newText != null;
  if (!hasOld && !hasNew) return "";

  const newLines = String(newText ?? "").replace(/\r/g, "").split("\n");
  if (!hasOld) {
    const capped = newLines.slice(0, 240);
    const lines = [
      "--- /dev/null",
      `+++ b/${cleanPath}`,
      `@@ -0,0 +1,${capped.length} @@`,
      ...capped.map((l) => "+" + l),
    ];
    if (newLines.length > capped.length) lines.push(`... (已省略后续 ${newLines.length - capped.length} 行)`);
    return lines.join("\n");
  }

  const oldLines = String(oldText).replace(/\r/g, "").split("\n");
  if (oldLines.length === newLines.length && oldLines.every((l, idx) => l === newLines[idx])) {
    return "";
  }

  // 对超大片段做线性降级，防止移动端主线程卡顿
  if (oldLines.length * newLines.length > 160000) {
    const lines = [
      `--- a/${cleanPath}`,
      `+++ b/${cleanPath}`,
      `@@ -1,${Math.min(oldLines.length, 120)} +1,${Math.min(newLines.length, 120)} @@`,
      ...oldLines.slice(0, 120).map((l) => "-" + l),
      ...newLines.slice(0, 120).map((l) => "+" + l),
    ];
    if (oldLines.length > 120 || newLines.length > 120) lines.push("... (差异过大，仅展示前 120 行)");
    return lines.join("\n");
  }

  const m = oldLines.length, n = newLines.length;
  const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = oldLines[i] === newLines[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const ops = [];
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ type: " ", line: oldLines[i], oldNo: i + 1, newNo: j + 1 });
      i++; j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: "-", line: oldLines[i], oldNo: i + 1, newNo: j + 1 });
      i++;
    } else {
      ops.push({ type: "+", line: newLines[j], oldNo: i + 1, newNo: j + 1 });
      j++;
    }
  }
  while (i < m) { ops.push({ type: "-", line: oldLines[i], oldNo: i + 1, newNo: j + 1 }); i++; }
  while (j < n) { ops.push({ type: "+", line: newLines[j], oldNo: i + 1, newNo: j + 1 }); j++; }

  const ctx = 3;
  const changed = ops.map((o, idx) => (o.type !== " " ? idx : -1)).filter((idx) => idx >= 0);
  if (!changed.length) return "";

  const hunks = [];
  let start = Math.max(0, changed[0] - ctx);
  let end = Math.min(ops.length - 1, changed[0] + ctx);
  for (let k = 1; k < changed.length; k++) {
    const s = Math.max(0, changed[k] - ctx);
    const e = Math.min(ops.length - 1, changed[k] + ctx);
    if (s <= end + 1) {
      end = Math.max(end, e);
    } else {
      hunks.push([start, end]);
      start = s; end = e;
    }
  }
  hunks.push([start, end]);

  const out = [`--- a/${cleanPath}`, `+++ b/${cleanPath}`];
  for (const [hs, he] of hunks) {
    const slice = ops.slice(hs, he + 1);
    const oldStart = slice[0].oldNo;
    const newStart = slice[0].newNo;
    const oldCnt = slice.filter((o) => o.type !== "+").length;
    const newCnt = slice.filter((o) => o.type !== "-").length;
    out.push(`@@ -${oldStart},${oldCnt} +${newStart},${newCnt} @@`);
    for (const o of slice) out.push(o.type + o.line);
  }
  return out.join("\n");
}

export function renderDiffHtml(diffText) {
  const lines = String(diffText || "").split("\n");
  return '<div class="diff-view">' + lines.map((line) => {
    let cls = "diff-line";
    if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ")) cls += " meta";
    else if (line.startsWith("@@")) cls += " hunk";
    else if (line.startsWith("+")) cls += " add";
    else if (line.startsWith("-")) cls += " del";
    return `<div class="${cls}">${esc(line || " ")}</div>`;
  }).join("") + "</div>";
}
