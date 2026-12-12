import {
  $, el, esc, svgIcon, shortWs, fmtSize, copyText, toast, shouldReduceMotion,
  openSheet, closeSheet,
  state, settings, HOME_DIR, AGY_DIR, AGENT_UI_DIR, AI_DOCS_DIR
} from "./state.js";
import { mdWithHeadings, markdownToPlainText, renderDiffHtml } from "./markdown.js";
import { openImageViewer } from "./modals.js";
import { fmtResetLocal } from "./quota.js";

const sb = {
  open: false,
  maximized: false,
  activeTabId: "browse",
  tabs: [], // { id, kind: 'artifact'|'file'|'diff'|'message', title, subtitle, path, diskPath, sessionId, cwd, content, isImage, rawUrl, fileSize, imgW, imgH, imgZoom, cacheBust, rawMode, headings, loading, error, mtime }
  browseRoot: "",
  browseCwd: "",
  onlyMd: false,
  filesLoading: false,
  filesError: "",
  files: [],
  extTarget: null,
  hooks: {
    quoteFile: () => {},
  },
};

export function setSidebarHooks(next) {
  sb.hooks = Object.assign(sb.hooks, next || {});
}

function dirName(p) {
  const s = String(p || "").replace(/\/+$/, "");
  const idx = s.lastIndexOf("/");
  return idx > 0 ? s.slice(0, idx) : "";
}

function isDoclibRelPath(s) {
  return /^(?:_AI工作区|0\d_[^/]+)\//.test(s);
}

export function resolveDocPath(raw, fromPath = "") {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s.startsWith("file://")) {
    const stripped = s.replace(/^file:\/\//i, "").split("#")[0];
    try { return decodeURIComponent(stripped); } catch { return stripped; }
  }
  if (s === "~") return HOME_DIR;
  if (s.startsWith("~/")) return HOME_DIR + s.slice(1);
  if (s.startsWith("/")) return s;
  const rel = s.replace(/^\.\//, "");
  if (isDoclibRelPath(rel)) return AI_DOCS_DIR.replace(/\/+$/, "") + "/" + rel;
  if (fromPath) {
    const fd = dirName(fromPath);
    if (fd) return fd + "/" + rel;
  }
  const base = (state.sessionCwd || settings.defaultCwd || AGY_DIR).replace(/\/+$/, "");
  return base + "/" + rel;
}

function baseName(p) {
  const s = String(p || "").replace(/\/+$/, "");
  const idx = s.lastIndexOf("/");
  return idx >= 0 ? s.slice(idx + 1) : s;
}

function isMdName(p) {
  return /\.(md|markdown)$/i.test(String(p || ""));
}

function isImageName(p) {
  return /\.(png|jpe?g|webp|gif|bmp|ico|avif|svg)$/i.test(String(p || ""));
}

function isSvgName(p) {
  return /\.svg$/i.test(String(p || ""));
}

function isBackupFile(name) {
  return /\.bak(?:[-_.\d]|$)/i.test(String(name || "")) || /~$/.test(String(name || ""));
}

function getTabDiskPath(tab) {
  if (!tab) return "";
  if (tab.diskPath) return tab.diskPath;
  if (tab.kind === "file") return tab.path || "";
  if (tab.kind === "diff" && tab.cwd && tab.path) {
    return String(tab.cwd).replace(/\/+$/, "") + "/" + String(tab.path).replace(/^\/+/, "");
  }
  if (tab.kind === "artifact" && tab.sessionId && tab.path) {
    return `${HOME_DIR}/.gemini/antigravity-cli/brain/${tab.sessionId}/${tab.path}`;
  }
  return "";
}

function buildRowActions(target) {
  const acts = el("div", "rs-row-acts");
  if (target.path) {
    const cpBtn = el("button", "rs-row-act");
    cpBtn.type = "button";
    cpBtn.title = "复制路径";
    cpBtn.setAttribute("aria-label", "复制路径");
    cpBtn.innerHTML = svgIcon("copy", 13);
    cpBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      copyText(target.path, cpBtn, "已复制路径");
    });
    acts.appendChild(cpBtn);

    const extBtn = el("button", "rs-row-act");
    extBtn.type = "button";
    extBtn.title = target.isDir ? "用 MT 管理器打开此目录" : "外部打开 / MT 定位";
    extBtn.setAttribute("aria-label", extBtn.title);
    extBtn.innerHTML = svgIcon("external", 13);
    extBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openExternalSheet(target);
    });
    acts.appendChild(extBtn);
  }
  return acts;
}

export function openExternalSheet(target) {
  if (!target || (!target.path && !target.artifactFile)) return;
  sb.extTarget = target;
  const isDir = Boolean(target.isDir);
  const titleEl = $("extOpenTitle");
  const pathEl = $("extOpenPath");
  if (titleEl) titleEl.textContent = target.name || baseName(target.path) || (isDir ? "文件夹" : "文件");
  if (pathEl) pathEl.textContent = target.path || target.artifactFile || "";

  const mtTitle = $("extActMtTitle");
  const mtDesc = $("extActMtDesc");
  if (mtTitle) mtTitle.textContent = isDir ? "用 MT 管理器打开此目录" : "用 MT 管理器打开";
  if (mtDesc) mtDesc.textContent = isDir ? "在 MT 管理器中直接定位到该文件夹" : "直接唤起 MT 管理器打开或定位此文件";

  $("extActMtDir")?.classList.toggle("hidden", isDir);
  $("extActChooser")?.classList.toggle("hidden", isDir);
  $("extActSystem")?.classList.toggle("hidden", isDir);
  $("extActShare")?.classList.toggle("hidden", isDir);

  openSheet($("extOpenSheet"));
}

async function triggerExternalOpen(mode) {
  const target = sb.extTarget;
  if (!target) return;
  closeSheet($("extOpenSheet"));
  const payload = target.sessionId && target.artifactFile
    ? { sessionId: target.sessionId, artifactFile: target.artifactFile, mode }
    : { path: target.path, mode };
  try {
    const r = await fetch("/api/workspace/open-external", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const res = await r.json().catch(() => null);
    if (!r.ok || !res?.ok) {
      toast(res?.error || "外部打开失败，请确认服务已重启", "warn");
      return;
    }
    toast(res.message || "已唤起外部应用");
  } catch {
    toast("无法连接本地桥接服务", "warn");
  }
}

export function extractSessionDocs() {
  const seen = new Set();
  const docs = [];
  const add = (pathOrName, source, isArtifact = false, fullPath = "") => {
    const clean = String(pathOrName || "").trim();
    if (!clean) return;
    const resolved = isArtifact ? clean : resolveDocPath(clean);
    const key = (isArtifact ? "art:" : "file:") + resolved;
    if (seen.has(key)) return;
    seen.add(key);
    docs.push({
      name: baseName(resolved) || resolved,
      path: resolved,
      diskPath: isArtifact
        ? (fullPath || (state.sessionId ? `${HOME_DIR}/.gemini/antigravity-cli/brain/${state.sessionId}/${resolved}` : ""))
        : resolved,
      isArtifact,
      source,
    });
  };

  (state.env?.artifacts || []).forEach((a) => {
    add(a.relPath || a.name, "会话产物", true, a.fullPath || "");
  });

  const pathRe = /(?:file:\/\/([^\s)>`"'\]#]+)|`((?:\/|~\/|\.\.?\/)?[A-Za-z0-9_.\u4e00-\u9fff-][A-Za-z0-9_./\u4e00-\u9fff-]*\.(?:md|markdown|txt|json|ya?ml|mjs|js|ts|py|html|css|sh|png|jpe?g|webp|gif|bmp|ico|avif|svg))`)/gi;
  const msgs = state.messages || [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role !== "assistant") continue;
    (m.tools || []).forEach((t) => {
      const sum = t.summary || "";
      if (sum && !/\s/.test(sum) && sum.includes("/") && /\.[A-Za-z0-9]{1,8}$/.test(sum)) {
        add(sum, t.name || "工具文件", false);
      }
    });
    const txt = String(m.text || "");
    let match;
    while ((match = pathRe.exec(txt)) !== null) {
      const candidate = match[1] ? ("file://" + match[1]) : match[2];
      if (!candidate || candidate.includes("..")) continue;
      if (!match[1] && !candidate.includes("/")) continue;
      add(candidate, "对话提及", false);
    }
  }
  return docs;
}

export function updateSidebarBadge() {
  const badge = $("sidebarBadge");
  if (!badge) return;
  const artCount = (state.env?.artifacts || []).length;
  const gitCount = (state.env?.git?.files || []).length;
  const tabCount = sb.tabs.length;
  const count = tabCount || artCount || gitCount;
  if (count > 0) {
    badge.textContent = count > 9 ? "9+" : String(count);
    badge.classList.remove("hidden");
  } else {
    badge.classList.add("hidden");
  }
}

let sidebarCloseTimer = 0;

function syncSidebarLayoutState() {
  const elSidebar = $("rightSidebar");
  if (!elSidebar) return;
  elSidebar.classList.toggle("is-max", sb.open && sb.maximized);
  document.body.classList.toggle("sidebar-open", sb.open);
  document.body.classList.toggle("sidebar-max", sb.open && sb.maximized);
  const btn = $("btnSidebar");
  if (btn) btn.classList.toggle("active", sb.open);
  const maxBtn = $("rsMaximize");
  if (maxBtn) {
    maxBtn.title = sb.maximized ? "还原侧边栏" : "全屏阅读";
    maxBtn.classList.toggle("active", sb.maximized);
  }
}

export function openSidebar(tabId) {
  const elSidebar = $("rightSidebar");
  clearTimeout(sidebarCloseTimer);
  sb.open = true;
  if (tabId) sb.activeTabId = tabId;
  if (elSidebar) {
    const wasHidden = elSidebar.classList.contains("hidden") || elSidebar.classList.contains("is-closing");
    elSidebar.classList.remove("hidden", "is-closing");
    syncSidebarLayoutState();
    if (wasHidden) {
      elSidebar.classList.remove("is-open");
      void elSidebar.offsetWidth;
      requestAnimationFrame(() => {
        if (sb.open) elSidebar.classList.add("is-open");
      });
    } else {
      elSidebar.classList.add("is-open");
    }
  } else {
    syncSidebarLayoutState();
  }
  if (!sb.browseRoot) {
    sb.browseRoot = state.sessionCwd || settings.defaultCwd || AGY_DIR;
    sb.browseCwd = sb.browseRoot;
    fetchBrowseFiles();
  } else if (sb.activeTabId === "browse") {
    renderBrowseView();
  }
  renderSidebarTabs();
  renderSidebarBody();
}

export function closeSidebar() {
  const elSidebar = $("rightSidebar");
  clearTimeout(sidebarCloseTimer);
  sb.open = false;
  sb.maximized = false;
  syncSidebarLayoutState();
  if (!elSidebar || elSidebar.classList.contains("hidden")) return;
  elSidebar.classList.remove("is-open");
  if (shouldReduceMotion()) {
    elSidebar.classList.remove("is-closing");
    elSidebar.classList.add("hidden");
    return;
  }
  elSidebar.classList.add("is-closing");
  sidebarCloseTimer = setTimeout(() => {
    sidebarCloseTimer = 0;
    if (!sb.open) {
      elSidebar.classList.remove("is-closing");
      elSidebar.classList.add("hidden");
    }
  }, 260);
}

export function toggleSidebar() {
  if (sb.open) closeSidebar();
  else openSidebar();
}

export function toggleSidebarMax() {
  sb.maximized = !sb.maximized;
  syncSidebarLayoutState();
}

export function refreshSidebarIfOpen() {
  updateSidebarBadge();
  if (!sb.open) return;
  if (sb.activeTabId === "browse") {
    renderBrowseView();
  }
}

function getRootPresets() {
  const curWs = state.sessionCwd || settings.defaultCwd || AGY_DIR;
  const presets = [
    { label: "当前工作区", path: curWs },
    { label: "AI相关文档", path: AI_DOCS_DIR },
    { label: "~/workspace", path: AGY_DIR },
    { label: "~/projects", path: HOME_DIR + "/projects" },
    { label: "~/agent-ui", path: AGENT_UI_DIR },
  ];
  const seen = new Set();
  return presets.filter((p) => {
    if (!p.path || seen.has(p.path)) return false;
    seen.add(p.path);
    return true;
  });
}

export function fetchBrowseFiles(targetDir) {
  const dir = targetDir || sb.browseCwd || state.sessionCwd || settings.defaultCwd || AGY_DIR;
  sb.browseCwd = dir;
  sb.filesLoading = true;
  sb.filesError = "";
  renderBrowseView();
  const q = ($("rsSearch")?.value || "").trim();
  fetch(`/api/workspace/files?cwd=${encodeURIComponent(dir)}&q=${encodeURIComponent(q)}`, { cache: "no-store" })
    .then((r) => r.json())
    .then((res) => {
      sb.filesLoading = false;
      if (!res?.ok) {
        sb.files = [];
        sb.filesError = res?.error || "目录读取失败";
      } else {
        sb.files = Array.isArray(res.files) ? res.files : [];
      }
      renderBrowseView();
    })
    .catch(() => {
      sb.filesLoading = false;
      sb.filesError = "网络错误，无法读取目录";
      renderBrowseView();
    });
}

function renderBrowseView() {
  const rootsBox = $("rsRootChips");
  if (rootsBox) {
    rootsBox.innerHTML = "";
    getRootPresets().forEach((r) => {
      const active = sb.browseRoot === r.path;
      const b = el("button", "rs-root-chip" + (active ? " active" : ""), r.label);
      b.type = "button";
      b.addEventListener("click", () => {
        sb.browseRoot = r.path;
        sb.browseCwd = r.path;
        fetchBrowseFiles(r.path);
      });
      rootsBox.appendChild(b);
    });
  }

  const mdBtn = $("rsFilterMd");
  if (mdBtn) {
    mdBtn.classList.toggle("active", sb.onlyMd);
    mdBtn.setAttribute("aria-pressed", sb.onlyMd ? "true" : "false");
  }

  const curDir = sb.browseCwd || sb.browseRoot || state.sessionCwd || settings.defaultCwd || AGY_DIR;
  const curPathText = $("rsCurPathText");
  if (curPathText) {
    curPathText.textContent = curDir;
    curPathText.title = curDir;
  }

  const bcEl = $("rsBreadcrumbs");
  if (bcEl) {
    const root = (sb.browseRoot || "").replace(/\/+$/, "");
    const cur = (sb.browseCwd || root).replace(/\/+$/, "");
    if (root && cur && cur !== root && cur.startsWith(root + "/")) {
      bcEl.innerHTML = "";
      bcEl.classList.remove("hidden");
      const relParts = cur.slice(root.length + 1).split("/").filter(Boolean);
      const rootBtn = el("button", "rs-bc-btn", baseName(root) || shortWs(root));
      rootBtn.type = "button";
      rootBtn.addEventListener("click", () => fetchBrowseFiles(root));
      bcEl.appendChild(rootBtn);
      let acc = root;
      relParts.forEach((part, idx) => {
        acc += "/" + part;
        const target = acc;
        bcEl.appendChild(el("span", "rs-bc-sep", "/"));
        const btn = el("button", "rs-bc-btn" + (idx === relParts.length - 1 ? " current" : ""), part);
        btn.type = "button";
        btn.addEventListener("click", () => fetchBrowseFiles(target));
        bcEl.appendChild(btn);
      });
    } else {
      bcEl.classList.add("hidden");
    }
  }

  const body = $("rsBrowseBody");
  if (!body) return;
  body.innerHTML = "";
  const q = ($("rsSearch")?.value || "").trim().toLowerCase();

  // 1. Session Docs & Artifacts
  const sessionDocs = extractSessionDocs().filter((d) => {
    if (sb.onlyMd && !isMdName(d.name)) return false;
    if (q && !d.name.toLowerCase().includes(q) && !d.path.toLowerCase().includes(q)) return false;
    return true;
  });
  if (sessionDocs.length) {
    const sec = el("section", "rs-sec");
    const head = el("div", "rs-sec-head");
    head.appendChild(el("span", null, "本会话产物与文档"));
    head.appendChild(el("span", "tnum", String(sessionDocs.length)));
    sec.appendChild(head);
    sessionDocs.forEach((d) => {
      const isImg = isImageName(d.name);
      const row = el("div", "rs-file-row");
      const hit = el("button", "rs-file-hit");
      hit.type = "button";
      const ico = el("span", "rs-file-ico" + (isImg ? " img" : isMdName(d.name) ? " md" : ""));
      ico.innerHTML = svgIcon(isImg ? "image" : "file-text", 14);
      const main = el("div", "rs-file-main");
      main.appendChild(el("div", "rs-file-name", d.name));
      main.appendChild(el("div", "rs-file-sub", d.isArtifact ? "会话产物" : shortWs(d.path)));
      hit.appendChild(ico);
      hit.appendChild(main);
      hit.appendChild(el("span", "rs-file-tag" + (isImg ? " img" : ""), isImg ? "IMG" : d.source));
      hit.addEventListener("click", () => {
        if (d.isArtifact) openArtifactInSidebar(state.sessionId, d.path);
        else openFileInSidebar(d.name, d.path);
      });
      row.appendChild(hit);
      row.appendChild(buildRowActions({
        path: d.diskPath || d.path,
        name: d.name,
        isDir: false,
        sessionId: d.isArtifact ? state.sessionId : "",
        artifactFile: d.isArtifact ? d.path : "",
      }));
      sec.appendChild(row);
    });
    body.appendChild(sec);
  }

  // 2. Directory Files
  const dirSec = el("section", "rs-sec");
  const dirHead = el("div", "rs-sec-head");
  dirHead.appendChild(el("span", null, "目录浏览 · " + shortWs(sb.browseCwd || sb.browseRoot)));
  if (sb.files.length) dirHead.appendChild(el("span", "tnum", sb.files.length + " 项"));
  dirSec.appendChild(dirHead);

  if (sb.filesLoading) {
    dirSec.appendChild(el("div", "rs-empty", "正在读取目录…"));
  } else if (sb.filesError) {
    dirSec.appendChild(el("div", "rs-empty", sb.filesError));
  } else {
    const filtered = sb.files.filter((f) => {
      if (!f || !f.path) return false;
      if (!f.isDir && isBackupFile(f.path) && !q) return false;
      if (sb.onlyMd && !f.isDir && !isMdName(f.path)) return false;
      if (q && !f.path.toLowerCase().includes(q)) return false;
      return true;
    });
    // Sort: directories first, then markdown, then rest
    filtered.sort((a, b) => {
      if (Boolean(a.isDir) !== Boolean(b.isDir)) return a.isDir ? -1 : 1;
      const am = isMdName(a.path), bm = isMdName(b.path);
      if (am !== bm) return am ? -1 : 1;
      return a.path.localeCompare(b.path);
    });

    if (!filtered.length) {
      dirSec.appendChild(el("div", "rs-empty", q || sb.onlyMd ? "当前筛选下无匹配文件" : "目录为空"));
    } else {
      filtered.forEach((f) => {
        const cleanRel = f.path.replace(/\/+$/, "");
        const fullPath = (sb.browseCwd || "").replace(/\/+$/, "") + "/" + cleanRel;
        const isImg = !f.isDir && isImageName(cleanRel);
        const row = el("div", "rs-file-row");
        const hit = el("button", "rs-file-hit");
        hit.type = "button";
        const ico = el("span", "rs-file-ico" + (f.isDir ? " dir" : isImg ? " img" : isMdName(cleanRel) ? " md" : ""));
        ico.innerHTML = svgIcon(f.isDir ? "folder" : isImg ? "image" : "file-text", 14);
        const main = el("div", "rs-file-main");
        main.appendChild(el("div", "rs-file-name", cleanRel));
        hit.appendChild(ico);
        hit.appendChild(main);
        if (f.isDir) {
          hit.appendChild(el("span", "rs-file-tag", "目录"));
          hit.addEventListener("click", () => fetchBrowseFiles(fullPath));
        } else {
          if (isMdName(cleanRel)) hit.appendChild(el("span", "rs-file-tag md", "MD"));
          else if (isImg) hit.appendChild(el("span", "rs-file-tag img", "IMG"));
          hit.addEventListener("click", () => openFileInSidebar(baseName(cleanRel), fullPath));
        }
        row.appendChild(hit);
        row.appendChild(buildRowActions({
          path: fullPath,
          name: baseName(cleanRel) || cleanRel,
          isDir: Boolean(f.isDir),
        }));
        dirSec.appendChild(row);
      });
    }
  }
  body.appendChild(dirSec);

  // 3. Git Changes
  const gitFiles = (state.env?.git?.files || []).filter((g) => !q || g.path.toLowerCase().includes(q));
  if (gitFiles.length) {
    const gSec = el("section", "rs-sec");
    const gHead = el("div", "rs-sec-head");
    gHead.appendChild(el("span", null, "工作区 Git 变更"));
    gHead.appendChild(el("span", "tnum", String(gitFiles.length)));
    gSec.appendChild(gHead);
    const gitBase = (state.sessionCwd || settings.defaultCwd || AGY_DIR).replace(/\/+$/, "");
    gitFiles.forEach((g) => {
      const fullPath = gitBase + "/" + g.path.replace(/^\/+/, "");
      const row = el("div", "rs-file-row");
      const hit = el("button", "rs-file-hit");
      hit.type = "button";
      const ico = el("span", "rs-file-ico");
      ico.innerHTML = svgIcon("pen", 14);
      const main = el("div", "rs-file-main");
      main.appendChild(el("div", "rs-file-name", g.path));
      hit.appendChild(ico);
      hit.appendChild(main);
      hit.appendChild(el("span", "rs-file-tag", g.status || "M"));
      hit.addEventListener("click", () => openDiffInSidebar(state.sessionCwd || settings.defaultCwd, g.path));
      row.appendChild(hit);
      row.appendChild(buildRowActions({ path: fullPath, name: baseName(g.path) || g.path, isDir: false }));
      gSec.appendChild(row);
    });
    body.appendChild(gSec);
  }

  // 4. Rules
  const rules = (state.env?.rules || []).filter((r) => {
    if (sb.onlyMd && !isMdName(r.path)) return false;
    if (q && !r.label.toLowerCase().includes(q) && !r.path.toLowerCase().includes(q)) return false;
    return true;
  });
  if (rules.length) {
    const rSec = el("section", "rs-sec");
    const rHead = el("div", "rs-sec-head");
    rHead.appendChild(el("span", null, "规则与记忆文件"));
    rHead.appendChild(el("span", "tnum", String(rules.length)));
    rSec.appendChild(rHead);
    rules.forEach((ru) => {
      const row = el("div", "rs-file-row");
      const hit = el("button", "rs-file-hit");
      hit.type = "button";
      const ico = el("span", "rs-file-ico md");
      ico.innerHTML = svgIcon("file-text", 14);
      const main = el("div", "rs-file-main");
      main.appendChild(el("div", "rs-file-name", ru.label));
      main.appendChild(el("div", "rs-file-sub tnum", `${shortWs(ru.path)} · ${fmtSize(ru.size)}`));
      hit.appendChild(ico);
      hit.appendChild(main);
      hit.appendChild(el("span", "rs-file-tag", ru.scope === "global" ? "全局" : "工作区"));
      hit.addEventListener("click", () => openFileInSidebar(ru.label, ru.path));
      row.appendChild(hit);
      row.appendChild(buildRowActions({ path: ru.path, name: ru.label, isDir: false }));
      rSec.appendChild(row);
    });
    body.appendChild(rSec);
  }
}

function renderSidebarTabs() {
  const tabList = $("rsTabList");
  if (!tabList) return;
  const browseBtn = $("rsTabBrowse");
  tabList.innerHTML = "";
  if (browseBtn) {
    browseBtn.classList.toggle("active", sb.activeTabId === "browse");
    browseBtn.setAttribute("aria-selected", sb.activeTabId === "browse" ? "true" : "false");
    tabList.appendChild(browseBtn);
  }

  sb.tabs.forEach((tab) => {
    const active = sb.activeTabId === tab.id;
    const chip = el("div", "rs-tab-wrap" + (active ? " active" : ""));
    const btn = el("button", "rs-tab" + (active ? " active" : ""));
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", active ? "true" : "false");
    btn.title = tab.subtitle || tab.title;
    btn.appendChild(el("span", "rs-tab-label", tab.title));
    btn.addEventListener("click", () => {
      sb.activeTabId = tab.id;
      renderSidebarTabs();
      renderSidebarBody();
    });
    const closeBtn = el("button", "rs-tab-close");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "关闭标签 " + tab.title);
    closeBtn.innerHTML = svgIcon("x", 11);
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeSidebarTab(tab.id);
    });
    chip.appendChild(btn);
    chip.appendChild(closeBtn);
    tabList.appendChild(chip);
  });
}

function closeSidebarTab(tabId) {
  const idx = sb.tabs.findIndex((t) => t.id === tabId);
  if (idx < 0) return;
  sb.tabs.splice(idx, 1);
  if (sb.activeTabId === tabId) {
    const fallback = sb.tabs[idx] || sb.tabs[idx - 1];
    sb.activeTabId = fallback ? fallback.id : "browse";
  }
  updateSidebarBadge();
  renderSidebarTabs();
  renderSidebarBody();
}

function flashSidebarView(elView) {
  if (!elView || shouldReduceMotion()) return;
  elView.classList.remove("rs-view-enter");
  void elView.offsetWidth;
  elView.classList.add("rs-view-enter");
}

function renderSidebarBody() {
  const browseView = $("rsBrowseView");
  const docView = $("rsDocView");
  if (!browseView || !docView) return;
  if (sb.activeTabId === "browse") {
    const switched = browseView.classList.contains("hidden");
    browseView.classList.remove("hidden");
    docView.classList.add("hidden");
    if (switched) flashSidebarView(browseView);
    renderBrowseView();
    return;
  }
  const tab = sb.tabs.find((t) => t.id === sb.activeTabId);
  if (!tab) {
    sb.activeTabId = "browse";
    const switched = browseView.classList.contains("hidden");
    browseView.classList.remove("hidden");
    docView.classList.add("hidden");
    if (switched) flashSidebarView(browseView);
    renderBrowseView();
    return;
  }
  browseView.classList.add("hidden");
  docView.classList.remove("hidden");
  flashSidebarView(docView);
  renderDocTab(tab);
}

function formatDocMeta(tab) {
  const metaParts = [];
  if (tab.loading) metaParts.push("加载中…");
  else if (tab.error) {
    metaParts.push(tab.error);
    if (tab.subtitle) metaParts.push(tab.subtitle);
  } else {
    if (tab.subtitle) metaParts.push(tab.subtitle);
    if (tab.isImage && tab.imgW && tab.imgH) metaParts.push(`${tab.imgW} × ${tab.imgH}`);
    if (tab.fileSize) metaParts.push(fmtSize(tab.fileSize));
    else if (tab.content) metaParts.push(fmtSize(tab.content.length));
  }
  return metaParts.join(" · ");
}

function renderDocTab(tab) {
  $("rsDocTitle").textContent = tab.title;
  $("rsDocMeta").textContent = formatDocMeta(tab);

  const isSvg = isSvgName(tab.path || tab.title);
  const showImageView = Boolean(tab.isImage) && !(isSvg && tab.rawMode);
  const isMarkdown = !tab.isImage && (tab.kind === "message" || (tab.kind !== "diff" && isMdName(tab.path || tab.title)));
  const diskPath = getTabDiskPath(tab);

  const toggleBtn = $("rsToggleMode");
  if (toggleBtn) {
    const canToggle = (isMarkdown || isSvg) && !tab.loading && !tab.error;
    toggleBtn.classList.toggle("hidden", !canToggle);
    const lbl = toggleBtn.querySelector(".lbl");
    if (lbl) lbl.textContent = tab.rawMode ? (isSvg ? "预览" : "渲染") : "源码";
  }
  const imgFsBtn = $("rsImgFullscreen");
  if (imgFsBtn) imgFsBtn.classList.toggle("hidden", !showImageView || tab.loading || !!tab.error);
  const imgZoomBtn = $("rsImgZoom");
  if (imgZoomBtn) {
    imgZoomBtn.classList.toggle("hidden", !showImageView || tab.loading || !!tab.error);
    imgZoomBtn.classList.toggle("active", Boolean(tab.imgZoom));
    const lbl = imgZoomBtn.querySelector(".lbl");
    if (lbl) lbl.textContent = tab.imgZoom ? "适应" : "1:1";
  }
  const copyMdBtn = $("rsDocCopyMd");
  if (copyMdBtn) copyMdBtn.classList.toggle("hidden", showImageView);
  const copyPlainBtn = $("rsDocCopyPlain");
  if (copyPlainBtn) copyPlainBtn.classList.toggle("hidden", showImageView);
  const copyPathBtn = $("rsDocCopyPath");
  if (copyPathBtn) copyPathBtn.classList.toggle("hidden", !diskPath);
  const openExtBtn = $("rsDocOpenExt");
  if (openExtBtn) openExtBtn.classList.toggle("hidden", !diskPath);

  const quoteBtn = $("rsDocQuote");
  if (quoteBtn) {
    quoteBtn.classList.toggle("hidden", tab.kind !== "file" || !tab.path);
  }
  const refBtn = $("rsDocRefresh");
  if (refBtn) {
    refBtn.classList.toggle("hidden", tab.kind === "message");
  }

  const body = $("rsDocBody");
  const tocEl = $("rsToc");
  const tocBtn = $("rsToggleToc");
  body.innerHTML = "";
  if (tocEl) {
    tocEl.innerHTML = "";
    tocEl.classList.add("hidden");
  }
  if (tocBtn) tocBtn.classList.add("hidden");

  if (tab.loading) {
    body.appendChild(el("div", "rs-empty", tab.isImage ? "正在加载图片…" : "正在读取文档内容…"));
    return;
  }
  if (tab.error) {
    body.appendChild(el("div", "rs-empty", tab.error));
    return;
  }

  if (showImageView && tab.rawUrl) {
    const src = tab.rawUrl + (tab.cacheBust ? `&_t=${tab.cacheBust}` : "");
    const stage = el("div", "rs-img-stage" + (tab.imgZoom ? " is-actual" : ""));
    const img = document.createElement("img");
    img.className = "rs-img-el";
    img.alt = tab.title || "图片预览";
    img.src = src;
    img.addEventListener("load", () => {
      tab.imgW = img.naturalWidth || 0;
      tab.imgH = img.naturalHeight || 0;
      if (sb.activeTabId === tab.id) {
        $("rsDocMeta").textContent = formatDocMeta(tab);
      }
    });
    img.addEventListener("error", () => {
      if (sb.activeTabId === tab.id) {
        stage.innerHTML = '<div class="rs-empty">图片加载失败（如刚更新服务，请重启桥接服务后刷新）</div>';
      }
    });
    img.addEventListener("click", () => {
      if (tab.imgZoom) {
        tab.imgZoom = false;
        renderDocTab(tab);
      } else {
        openImageViewer(src);
      }
    });
    stage.appendChild(img);
    body.appendChild(stage);
    body.appendChild(el("div", "rs-img-hint", "点击图片可全屏查看 · 顶栏可切换 1:1、复制路径或用 MT 打开"));
    return;
  }

  const text = tab.content || "";
  if (tab.kind === "diff") {
    body.innerHTML = text ? renderDiffHtml(text) : '<div class="rs-empty">无文本差异</div>';
    return;
  }

  if (isMarkdown && !tab.rawMode) {
    const { html, headings } = mdWithHeadings(text);
    const wrap = el("div", "rs-md-article content");
    wrap.innerHTML = html || '<div class="rs-empty">文档内容为空</div>';
    body.appendChild(wrap);

    if (headings.length >= 2 && tocBtn && tocEl) {
      tocBtn.classList.remove("hidden");
      tocBtn.classList.toggle("active", Boolean(tab.tocOpen));
      tocEl.classList.toggle("hidden", !tab.tocOpen);
      headings.forEach((h) => {
        const item = el("button", `rs-toc-item lv-${h.level}`, h.text);
        item.type = "button";
        item.addEventListener("click", () => {
          const target = body.querySelector("#" + h.id);
          if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
          if (window.innerWidth < 960) {
            tab.tocOpen = false;
            tocEl.classList.add("hidden");
            tocBtn.classList.remove("active");
          }
        });
        tocEl.appendChild(item);
      });
    }
    return;
  }

  const pre = document.createElement("pre");
  pre.className = "rs-raw-pre";
  pre.textContent = text;
  body.appendChild(pre);
}

function upsertAndOpenTab(spec) {
  let existing = sb.tabs.find((t) => t.id === spec.id);
  if (!existing) {
    existing = {
      ...spec,
      rawMode: false,
      tocOpen: false,
      loading: spec.content == null,
      error: "",
      content: spec.content ?? "",
    };
    sb.tabs.push(existing);
  } else {
    Object.assign(existing, {
      title: spec.title || existing.title,
      subtitle: spec.subtitle || existing.subtitle,
    });
    if (spec.content != null) {
      existing.content = spec.content;
      existing.loading = false;
      existing.error = "";
    }
  }
  updateSidebarBadge();
  openSidebar(existing.id);
  return existing;
}

function loadTabContent(tab) {
  if (!tab || tab.kind === "message") return;
  tab.loading = true;
  tab.error = "";
  tab.cacheBust = Date.now();
  const isSvgRaw = isSvgName(tab.path) && tab.rawMode;
  if (isImageName(tab.path)) tab.isImage = true;
  if (sb.activeTabId === tab.id) renderDocTab(tab);

  if (tab.kind === "artifact") {
    const qs = `sessionId=${encodeURIComponent(tab.sessionId)}&file=${encodeURIComponent(tab.path)}` + (isSvgRaw ? "&rawText=1" : "");
    fetch(`/api/artifact?${qs}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((res) => {
        tab.loading = false;
        if (!res?.ok) tab.error = res?.error || "读取失败";
        else {
          if (res.path) tab.diskPath = res.path;
          if (res.size != null) tab.fileSize = res.size;
          if (res.isImage) {
            tab.isImage = true;
            tab.rawUrl = res.rawUrl || `/api/artifact/raw?sessionId=${encodeURIComponent(tab.sessionId)}&file=${encodeURIComponent(tab.path)}`;
          } else {
            tab.content = res.content || "";
            if (!isSvgRaw && isImageName(tab.path)) {
              tab.isImage = true;
              tab.rawUrl = `/api/artifact/raw?sessionId=${encodeURIComponent(tab.sessionId)}&file=${encodeURIComponent(tab.path)}`;
            }
          }
        }
        if (sb.activeTabId === tab.id) renderDocTab(tab);
      })
      .catch(() => {
        tab.loading = false;
        tab.error = "网络错误";
        if (sb.activeTabId === tab.id) renderDocTab(tab);
      });
    return;
  }

  if (tab.kind === "diff") {
    fetch(`/api/workspace/diff?cwd=${encodeURIComponent(tab.cwd)}&file=${encodeURIComponent(tab.path)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((res) => {
        tab.loading = false;
        if (!res?.ok) tab.error = res?.error || "读取 Diff 失败";
        else tab.content = res.diff || "";
        if (sb.activeTabId === tab.id) renderDocTab(tab);
      })
      .catch(() => {
        tab.loading = false;
        tab.error = "网络错误";
        if (sb.activeTabId === tab.id) renderDocTab(tab);
      });
    return;
  }

  const rawHint = (tab.rawPath && !tab.rawPath.startsWith("/") && !tab.rawPath.startsWith("~/") && !/^file:\/\//i.test(tab.rawPath))
    ? tab.rawPath : "";
  const curCwd = state.sessionCwd || settings.defaultCwd || AGY_DIR;
  const buildQs = (p) => {
    let qs = `path=${encodeURIComponent(p)}` + (isSvgRaw ? "&rawText=1" : "");
    if (rawHint) qs += `&raw=${encodeURIComponent(rawHint)}`;
    if (tab.fromPath) qs += `&from=${encodeURIComponent(tab.fromPath)}`;
    if (curCwd) qs += `&cwd=${encodeURIComponent(curCwd)}`;
    return qs;
  };
  const fallbackPaths = [];
  if (rawHint && !rawHint.includes("..")) {
    const rel = rawHint.replace(/^\.\//, "");
    const bases = [
      tab.fromPath ? dirName(tab.fromPath) : "",
      curCwd,
      AI_DOCS_DIR,
      HOME_DIR,
      AGY_DIR,
    ];
    const seen = new Set([tab.path]);
    bases.forEach((b) => {
      if (!b) return;
      const cand = b.replace(/\/+$/, "") + "/" + rel;
      if (!seen.has(cand)) {
        seen.add(cand);
        fallbackPaths.push(cand);
      }
    });
  }
  const tryRead = (paths, idx) => {
    const p = paths[idx];
    fetch(`/api/workspace/read?${buildQs(p)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((res) => {
        if (!res?.ok && idx + 1 < paths.length) {
          tryRead(paths, idx + 1);
          return;
        }
        tab.loading = false;
        if (!res?.ok) tab.error = res?.error || "文件不可访问或不存在";
        else {
          if (res.path) {
            tab.path = res.path;
            tab.diskPath = res.path;
            tab.subtitle = shortWs(res.path);
          }
          if (res.size != null) tab.fileSize = res.size;
          if (res.isImage) {
            tab.isImage = true;
            tab.rawUrl = res.rawUrl || `/api/workspace/raw?path=${encodeURIComponent(tab.diskPath || tab.path)}`;
          } else {
            tab.content = res.content || "";
            if (!isSvgRaw && isImageName(tab.path)) {
              tab.isImage = true;
              tab.rawUrl = `/api/workspace/raw?path=${encodeURIComponent(tab.diskPath || tab.path)}`;
            }
          }
        }
        if (sb.activeTabId === tab.id) renderDocTab(tab);
      })
      .catch(() => {
        tab.loading = false;
        tab.error = "网络错误";
        if (sb.activeTabId === tab.id) renderDocTab(tab);
      });
  };
  tryRead([tab.path, ...fallbackPaths], 0);
}

export function openArtifactInSidebar(sessionId, file) {
  const tab = upsertAndOpenTab({
    id: `art:${sessionId}:${file}`,
    kind: "artifact",
    title: baseName(file) || file,
    subtitle: "会话产物",
    path: file,
    sessionId,
  });
  loadTabContent(tab);
}

export function openFileInSidebar(title, rawPath, opts = {}) {
  const fromPath = opts?.fromPath || "";
  const resolved = resolveDocPath(rawPath, fromPath);
  if (!resolved) return;
  const artHit = (state.env?.artifacts || []).find((a) => a.name === rawPath || a.relPath === rawPath);
  if (artHit && !String(rawPath).includes("/") && state.sessionId) {
    openArtifactInSidebar(state.sessionId, artHit.relPath);
    return;
  }
  const tab = upsertAndOpenTab({
    id: `file:${resolved}`,
    kind: "file",
    title: title || baseName(resolved) || resolved,
    subtitle: shortWs(resolved),
    path: resolved,
    rawPath: String(rawPath || "").trim(),
    fromPath,
  });
  loadTabContent(tab);
}

export function openDiffInSidebar(cwd, file) {
  const useCwd = cwd || state.sessionCwd || settings.defaultCwd || AGY_DIR;
  const tab = upsertAndOpenTab({
    id: `diff:${useCwd}:${file}`,
    kind: "diff",
    title: (baseName(file) || file) + " · Diff",
    subtitle: shortWs(useCwd) + "/" + file,
    path: file,
    cwd: useCwd,
  });
  loadTabContent(tab);
}

export function openMessageInSidebar(msg, textOverride) {
  if (!msg) return;
  const text = textOverride != null ? textOverride : (msg.text || "");
  if (!String(text).trim()) { toast("该消息无文本内容"); return; }
  const firstHeading = String(text).match(/^#{1,3}\s+(.+)$/m)?.[1]?.replace(/[*_`]/g, "").trim();
  const title = (firstHeading || "AI 回复").slice(0, 22);
  upsertAndOpenTab({
    id: `msg:${msg.id}`,
    kind: "message",
    title,
    subtitle: (msg.modelName || "Antigravity") + " · 单条消息阅读",
    path: `${title}.md`,
    content: text,
  });
}

export function initSidebar() {
  $("btnSidebar")?.addEventListener("click", toggleSidebar);
  $("rsClose")?.addEventListener("click", closeSidebar);
  $("rsScrim")?.addEventListener("click", closeSidebar);
  $("rsMaximize")?.addEventListener("click", toggleSidebarMax);

  $("rsTabBrowse")?.addEventListener("click", () => {
    sb.activeTabId = "browse";
    renderSidebarTabs();
    renderSidebarBody();
  });

  $("rsSearch")?.addEventListener("input", () => {
    if (sb.activeTabId === "browse") fetchBrowseFiles(sb.browseCwd);
  });
  $("rsFilterMd")?.addEventListener("click", () => {
    sb.onlyMd = !sb.onlyMd;
    renderBrowseView();
  });
  $("rsRefreshBrowse")?.addEventListener("click", () => fetchBrowseFiles(sb.browseCwd));

  $("rsCopyCurDir")?.addEventListener("click", () => {
    const dir = sb.browseCwd || sb.browseRoot || state.sessionCwd || settings.defaultCwd || AGY_DIR;
    if (dir) copyText(dir, $("rsCopyCurDir"), "已复制文件夹路径");
  });
  $("rsOpenCurDir")?.addEventListener("click", () => {
    const dir = sb.browseCwd || sb.browseRoot || state.sessionCwd || settings.defaultCwd || AGY_DIR;
    if (dir) openExternalSheet({ path: dir, name: baseName(dir) || dir, isDir: true });
  });

  $("rsToggleMode")?.addEventListener("click", () => {
    const tab = sb.tabs.find((t) => t.id === sb.activeTabId);
    if (!tab) return;
    tab.rawMode = !tab.rawMode;
    if (isSvgName(tab.path) && tab.rawMode && !tab.content) {
      loadTabContent(tab);
      return;
    }
    renderDocTab(tab);
  });

  $("rsImgFullscreen")?.addEventListener("click", () => {
    const tab = sb.tabs.find((t) => t.id === sb.activeTabId);
    if (!tab || !tab.rawUrl) return;
    openImageViewer(tab.rawUrl + (tab.cacheBust ? `&_t=${tab.cacheBust}` : ""));
  });

  $("rsImgZoom")?.addEventListener("click", () => {
    const tab = sb.tabs.find((t) => t.id === sb.activeTabId);
    if (!tab) return;
    tab.imgZoom = !tab.imgZoom;
    renderDocTab(tab);
  });

  $("rsToggleToc")?.addEventListener("click", () => {
    const tab = sb.tabs.find((t) => t.id === sb.activeTabId);
    if (!tab) return;
    tab.tocOpen = !tab.tocOpen;
    $("rsToc")?.classList.toggle("hidden", !tab.tocOpen);
    $("rsToggleToc")?.classList.toggle("active", tab.tocOpen);
  });

  $("rsDocCopyMd")?.addEventListener("click", () => {
    const tab = sb.tabs.find((t) => t.id === sb.activeTabId);
    if (!tab || !tab.content) return;
    copyText(tab.content, $("rsDocCopyMd"), "已复制文档原文");
  });

  $("rsDocCopyPlain")?.addEventListener("click", () => {
    const tab = sb.tabs.find((t) => t.id === sb.activeTabId);
    if (!tab || !tab.content) return;
    const plain = tab.kind === "diff" ? tab.content : markdownToPlainText(tab.content);
    copyText(plain, $("rsDocCopyPlain"), "已复制纯文本");
  });

  $("rsDocCopyPath")?.addEventListener("click", () => {
    const tab = sb.tabs.find((t) => t.id === sb.activeTabId);
    const p = getTabDiskPath(tab);
    if (p) copyText(p, $("rsDocCopyPath"), "已复制文件路径");
  });

  $("rsDocOpenExt")?.addEventListener("click", () => {
    const tab = sb.tabs.find((t) => t.id === sb.activeTabId);
    const p = getTabDiskPath(tab);
    if (!p) return;
    openExternalSheet({
      path: p,
      name: tab.title || baseName(p),
      isDir: false,
      sessionId: tab.kind === "artifact" ? tab.sessionId : "",
      artifactFile: tab.kind === "artifact" ? tab.path : "",
    });
  });

  $("rsDocDownload")?.addEventListener("click", () => {
    const tab = sb.tabs.find((t) => t.id === sb.activeTabId);
    if (!tab) return;
    if (tab.isImage && tab.rawUrl) {
      const a = document.createElement("a");
      a.href = tab.rawUrl + "&download=1";
      a.download = baseName(tab.path) || tab.title || "image.png";
      a.click();
      toast("开始下载 " + a.download);
      return;
    }
    if (!tab.content) return;
    const fname = (baseName(tab.path) || tab.title || "document.md").replace(/[/\\?%*:|"<>]/g, "_");
    const blob = new Blob([tab.content], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = /\.[a-z0-9]+$/i.test(fname) ? fname : fname + ".md";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast("已下载 " + a.download);
  });

  // External open action sheet bindings
  $("extOpenClose")?.addEventListener("click", () => closeSheet($("extOpenSheet")));
  $("extOpenSheet")?.addEventListener("click", (e) => {
    if (e.target === $("extOpenSheet")) closeSheet($("extOpenSheet"));
  });
  $("extActCopy")?.addEventListener("click", () => {
    const p = sb.extTarget?.path || "";
    if (p) copyText(p, null, "已复制路径");
    closeSheet($("extOpenSheet"));
  });
  $("extActMt")?.addEventListener("click", () => triggerExternalOpen("mt"));
  $("extActMtDir")?.addEventListener("click", () => triggerExternalOpen("mt-dir"));
  $("extActChooser")?.addEventListener("click", () => triggerExternalOpen("chooser"));
  $("extActSystem")?.addEventListener("click", () => triggerExternalOpen("system"));
  $("extActShare")?.addEventListener("click", () => triggerExternalOpen("share"));

  $("rsDocQuote")?.addEventListener("click", () => {
    const tab = sb.tabs.find((t) => t.id === sb.activeTabId);
    if (!tab || !tab.path) return;
    sb.hooks.quoteFile(tab.path);
    if (window.innerWidth < 960) closeSidebar();
  });

  $("rsDocRefresh")?.addEventListener("click", () => {
    const tab = sb.tabs.find((t) => t.id === sb.activeTabId);
    if (tab) loadTabContent(tab);
  });

  // Code copy & inline doc links inside sidebar reader
  $("rsDocBody")?.addEventListener("click", (e) => {
    const copyBtn = e.target.closest(".copycode");
    if (copyBtn) {
      const code = copyBtn.closest(".codeblock")?.querySelector("code");
      if (code) copyText(code.textContent || "", copyBtn);
      return;
    }
    const docBtn = e.target.closest("[data-doc-path]");
    if (docBtn) {
      const p = docBtn.getAttribute("data-doc-path");
      const curTab = sb.tabs.find((t) => t.id === sb.activeTabId);
      const fromPath = curTab ? getTabDiskPath(curTab) : "";
      if (p) openFileInSidebar(baseName(p), p, { fromPath });
    }
  });
}
