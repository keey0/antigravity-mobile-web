// 桌面级设置中心：通用/权限、账户、定制、浏览器、关于，以及外观扩展。
// 设计目标：结构对齐官方 Antigravity 桌面端，能力按 ACP 现状落地。
import {
  $, el, svgIcon, settings, saveSettings, toast, state, shortWs, fmtSize, openSheet, closeSheet
} from "./state.js";

const PANE_IDS = {
  account: "setPaneAccount",
  general: "setPaneGeneral",
  visual: "setPaneVisual",
  customizations: "setPaneCustomizations",
  browser: "setPaneBrowser",
  about: "setPaneAbout",
};

const hooks = {
  applySettings: () => {},
  syncSettingsUI: () => {},
  openQuotaModal: () => {},
  openFileInSidebar: () => {},
  fetchWorkspaceEnv: () => {},
  restartBridge: () => {},
  exportChat: () => {},
  syncScreenWakeLock: () => {},
};

let prefs = null;
let customs = null;
let prefsLoading = null;
let customsLoading = null;
let currentCat = "";
let customTab = "mcp";
let parityInfo = null;
let systemInfo = null;
let editorSheet = null;

const FALLBACK_PREFS = {
  permissionPreset: "turbo",
  allowRules: [],
  denyRules: [],
  askRules: [],
  interfaceLayout: "software",
  verboseAgentChat: false,
  conversationWidth: "default",
  artifactWidth: "default",
  autonomousMode: false,
  telemetry: true,
  autoCheckUpdates: true,
  keepAwake: true,
  queuedMessages: "queue",
  browserTools: true,
  browserJsPolicy: "ask",
  strictMode: false,
};

const PRESET_META = {
  request_review: {
    name: "请求审阅",
    sub: "Request Review",
    desc: "每条命令、每次写入都停下来等你确认。最稳，但最慢。",
    tone: "safe",
  },
  default: {
    name: "Default",
    sub: "默认",
    desc: "工作区内读取自动放行；写入、命令、联网仍询问。",
    tone: "balanced",
  },
  auto: {
    name: "Auto",
    sub: "自动",
    desc: "工作区内读写自动放行；命令与外网请求仍会询问。",
    tone: "fast",
  },
  turbo: {
    name: "Turbo",
    sub: "全速",
    desc: "全部放行，只保留你手写的拒绝规则。适合本机可信任务。",
    tone: "danger",
  },
};

export function initDesktopSettings(next) {
  Object.assign(hooks, next || {});
}

function api(url, opts) {
  return fetch(url, { cache: "no-store", ...(opts || {}) }).then(async (r) => {
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${r.status}`);
    return data;
  });
}

function postJson(url, body) {
  return api(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
}

export async function loadDesktopPrefs(force = false) {
  if (prefs && !force) return prefs;
  if (prefsLoading) return prefsLoading;
  prefsLoading = (async () => {
    try {
      const [p, a] = await Promise.all([
        api("/api/prefs"),
        api("/api/permissions/audit?limit=12").catch(() => ({ items: [] })),
      ]);
      prefs = { ...FALLBACK_PREFS, ...(p.prefs || {}) };
      prefs.recentAudit = Array.isArray(a.items) ? a.items : [];
    } catch (e) {
      prefs = { ...FALLBACK_PREFS, recentAudit: [] };
      toast("读取桌面偏好失败：" + e.message, "warn");
    } finally {
      prefsLoading = null;
    }
    hooks.syncSettingsUI();
    return prefs;
  })();
  return prefsLoading;
}

export async function loadCustomizations(force = false) {
  if (customs && !force) return customs;
  if (customsLoading) return customsLoading;
  customsLoading = (async () => {
    const cwd = state.sessionCwd || settings.defaultCwd || "";
    try {
      customs = await api(`/api/customizations?cwd=${encodeURIComponent(cwd)}`);
      customs.recentAudit = prefs?.recentAudit || customs.recentAudit || [];
    } catch (e) {
      customs = null;
      toast("读取定制中心失败：" + e.message, "warn");
    } finally {
      customsLoading = null;
    }
    return customs;
  })();
  return customsLoading;
}

async function savePrefs(patch, opts = {}) {
  const data = await postJson("/api/prefs", patch);
  prefs = { ...(prefs || FALLBACK_PREFS), ...(data.prefs || {}) };
  hooks.syncSettingsUI();
  if (opts.rerender !== false && currentCat) renderDesktopSettings(currentCat);
  return prefs;
}

function paneFor(cat) {
  const id = PANE_IDS[cat];
  return id ? $(id) : null;
}

function section(title, desc) {
  const sec = el("section", "set-group sd-group");
  if (title) sec.appendChild(el("div", "set-group-title", title));
  if (desc) sec.appendChild(el("div", "sd-section-desc", desc));
  return sec;
}

function card(cls = "") {
  return el("div", "set-card sd-card" + (cls ? " " + cls : ""));
}

function stateBadge(text, tone = "") {
  return el("span", "sd-badge" + (tone ? " " + tone : ""), text);
}

function iconBox(name, tone = "") {
  const box = el("span", "sd-icon-box" + (tone ? " tone-" + tone : ""));
  box.innerHTML = svgIcon(name, 17);
  return box;
}

function switchRow(label, desc, checked, onToggle) {
  const b = el("button", "set-row switch-row");
  b.type = "button";
  b.setAttribute("role", "switch");
  b.setAttribute("aria-checked", checked ? "true" : "false");
  b.classList.toggle("on", !!checked);
  const main = el("span", "set-row-main");
  main.appendChild(el("span", "set-row-label", label));
  if (desc) main.appendChild(el("span", "set-row-desc", desc));
  b.appendChild(main);
  const t = el("span", "toggle");
  t.setAttribute("aria-hidden", "true");
  t.appendChild(el("i"));
  b.appendChild(t);
  b.addEventListener("click", async () => {
    const next = b.getAttribute("aria-checked") !== "true";
    b.setAttribute("aria-checked", next ? "true" : "false");
    b.classList.toggle("on", next);
    try { await onToggle(next); } catch (e) {
      b.setAttribute("aria-checked", next ? "false" : "true");
      b.classList.toggle("on", !next);
      toast(e.message || "保存失败", "error");
    }
  });
  return b;
}

function segRow(label, desc, options, value, onChange) {
  const wrap = el("div", "set-row col");
  const main = el("span", "set-row-main");
  main.appendChild(el("span", "set-row-label", label));
  if (desc) main.appendChild(el("span", "set-row-desc", desc));
  wrap.appendChild(main);
  const seg = el("div", "seg-pill wrap");
  for (const opt of options) {
    const b = el("button", opt.value === value ? "active" : "", opt.label);
    b.type = "button";
    b.setAttribute("data-v", opt.value);
    b.addEventListener("click", async () => {
      seg.querySelectorAll("button[data-v]").forEach((x) => x.classList.toggle("active", x === b));
      try { await onChange(opt.value); } catch (e) { toast(e.message || "保存失败", "error"); }
    });
    seg.appendChild(b);
  }
  wrap.appendChild(seg);
  return wrap;
}

function actionRow(title, desc, tag, onClick, opts = {}) {
  const b = el("button", "set-row sd-action-row" + (opts.danger ? " danger" : ""));
  b.type = "button";
  const main = el("span", "set-row-main");
  main.appendChild(el("span", "set-row-label", title));
  if (desc) main.appendChild(el("span", "set-row-desc", desc));
  b.appendChild(main);
  if (tag) b.appendChild(el("span", "c-tag", tag));
  const chev = el("span", "sd-chev");
  chev.innerHTML = svgIcon("chev-right", 14);
  b.appendChild(chev);
  b.addEventListener("click", onClick);
  return b;
}

function loadingBlock(text) {
  const box = el("div", "sd-loading");
  box.appendChild(el("span", "sd-spinner"));
  box.appendChild(el("span", null, text));
  return box;
}

function emptyBlock(text) {
  return el("div", "sd-empty", text);
}

/* ============================== General ============================== */

function renderLayoutSection() {
  const sec = section("界面布局", "对齐桌面端 General → Interface Layout：知识工作隐藏开发者控件，软件工程保留完整工具链。");
  const grid = el("div", "sd-layout-grid");
  const items = [
    {
      value: "knowledge",
      icon: "workspace",
      name: "知识工作",
      en: "Knowledge Work",
      desc: "研究、写作、日常任务。突出文档、产物与对话，收起 Git、终端和代码差异。",
    },
    {
      value: "software",
      icon: "code",
      name: "软件工程",
      en: "Software Engineering",
      desc: "编码与 Agent 管理。保留工具调用、Git 变更、代码块与完整开发者视图。",
    },
  ];
  const current = settings.interfaceLayout || prefs.interfaceLayout || "software";
  for (const item of items) {
    const b = el("button", "sd-layout-card" + (current === item.value ? " active" : ""));
    b.type = "button";
    const top = el("div", "sd-layout-top");
    top.appendChild(iconBox(item.icon, item.value === "knowledge" ? "model" : "workspace"));
    top.appendChild(el("span", "sd-layout-check", current === item.value ? "✓" : ""));
    b.appendChild(top);
    b.appendChild(el("div", "sd-layout-name", item.name));
    b.appendChild(el("div", "sd-layout-en", item.en));
    b.appendChild(el("div", "sd-layout-desc", item.desc));
    b.addEventListener("click", async () => {
      settings.interfaceLayout = item.value;
      saveSettings();
      hooks.applySettings();
      hooks.syncSettingsUI();
      try { await savePrefs({ interfaceLayout: item.value }, { rerender: false }); } catch (e) { toast(e.message, "warn"); }
      renderDesktopSettings("general");
      toast(item.value === "knowledge" ? "已切换到知识工作布局" : "已切换到软件工程布局");
    });
    grid.appendChild(b);
  }
  const c = card();
  c.appendChild(grid);
  sec.appendChild(c);
  return sec;
}

function renderPermissionPreset() {
  const sec = section("全局权限", "Deny（拒绝）> Ask（询问）> Allow（允许）> 预设。规则永远优先于预设，与桌面端一致。");
  const grid = el("div", "sd-preset-grid");
  const current = prefs.permissionPreset || "turbo";
  for (const [key, meta] of Object.entries(PRESET_META)) {
    const b = el("button", "sd-preset-card tone-" + meta.tone + (current === key ? " active" : ""));
    b.type = "button";
    const head = el("div", "sd-preset-head");
    head.appendChild(el("span", "sd-preset-name", meta.name));
    head.appendChild(el("span", "sd-preset-sub", meta.sub));
    b.appendChild(head);
    b.appendChild(el("div", "sd-preset-desc", meta.desc));
    if (current === key) b.appendChild(stateBadge("当前", "accent"));
    b.addEventListener("click", async () => {
      try {
        await savePrefs({ permissionPreset: key }, { rerender: false });
        renderDesktopSettings("general");
        toast("权限预设已切换为 " + meta.name);
      } catch (e) { toast(e.message, "error"); }
    });
    grid.appendChild(b);
  }
  const c = card();
  c.appendChild(grid);
  sec.appendChild(c);
  return sec;
}

function renderRuleList(key, title, desc, placeholder) {
  const sec = section(title, desc);
  const c = card();
  const list = el("div", "sd-rule-list");
  const rules = Array.isArray(prefs[key]) ? prefs[key] : [];
  if (!rules.length) list.appendChild(el("div", "sd-rule-empty", "暂无规则"));
  for (const rule of rules) {
    const chip = el("span", "sd-rule-chip");
    chip.appendChild(el("code", null, rule));
    const x = el("button", "sd-rule-x", "×");
    x.type = "button";
    x.setAttribute("aria-label", "删除规则 " + rule);
    x.addEventListener("click", async () => {
      try { await savePrefs({ [key]: rules.filter((r) => r !== rule) }); } catch (e) { toast(e.message, "error"); }
    });
    chip.appendChild(x);
    list.appendChild(chip);
  }
  c.appendChild(list);

  const add = el("div", "sd-rule-add");
  const inp = el("input", "sd-input");
  inp.type = "text";
  inp.placeholder = placeholder;
  inp.autocomplete = "off";
  inp.spellcheck = false;
  const btn = el("button", "sd-small-btn", "添加");
  btn.type = "button";
  const submit = async () => {
    const v = inp.value.trim();
    if (!/^[a-z_]+\(.+\)$/i.test(v)) {
      toast("规则格式应为 action(target)，例如 command(git)", "warn");
      return;
    }
    if (rules.includes(v)) { inp.value = ""; return; }
    try {
      await savePrefs({ [key]: [...rules, v] });
      toast("规则已添加");
    } catch (e) { toast(e.message, "error"); }
  };
  btn.addEventListener("click", submit);
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } });
  add.appendChild(inp);
  add.appendChild(btn);
  c.appendChild(add);
  sec.appendChild(c);
  return sec;
}

function renderExecution() {
  const sec = section("执行与交互", "对齐桌面端 Execution / Queued Messages 与安全模式。");
  const c = card();
  const queueValue = prefs.queuedMessages === "immediate" ? "immediate" : "queue";
  c.appendChild(segRow(
    "对话中插入消息",
    "模型回复期间再发一条消息：排队到本轮结束，或立即打断。",
    [{ value: "queue", label: "排队" }, { value: "immediate", label: "立即发送" }],
    queueValue,
    async (v) => {
      settings.insertMode = v === "immediate" ? "direct" : "queue";
      saveSettings();
      hooks.syncSettingsUI();
      await savePrefs({ queuedMessages: v });
      toast(v === "immediate" ? "新消息将立即打断当前回合" : "新消息将排队到本轮结束");
    }
  ));
  c.appendChild(switchRow(
    "自主模式 Autonomous",
    "开启后不再请求新的工具权限；拒绝与询问规则仍然生效，模型仍可能在正文中提问。",
    Boolean(prefs.autonomousMode),
    (on) => savePrefs({ autonomousMode: on })
  ));
  c.appendChild(switchRow(
    "严格模式 Strict",
    "额外阻断 rm -rf、sudo，以及 ~/.ssh、~/.aws 的读写；适合长期挂机。",
    Boolean(prefs.strictMode),
    (on) => savePrefs({ strictMode: on })
  ));
  c.appendChild(switchRow(
    "保留完整思考过程",
    "对齐桌面端 Verbose Agent Chat：显示并保留中间思考步骤。",
    Boolean(settings.expandThinking || prefs.verboseAgentChat),
    async (on) => {
      settings.expandThinking = on;
      saveSettings();
      hooks.applySettings();
      hooks.syncSettingsUI();
      await savePrefs({ verboseAgentChat: on });
    }
  ));
  sec.appendChild(c);
  return sec;
}

function renderAudit() {
  const sec = section("最近授权", "桥接层实际裁决记录。只有被判定为 Ask 的请求才会送到前端确认。");
  const c = card();
  const items = prefs.recentAudit || [];
  if (!items.length) {
    c.appendChild(el("div", "sd-rule-empty", "暂无记录。运行一次需要授权的工具后会出现。"));
  } else {
    for (const item of items.slice(0, 8)) {
      const row = el("div", "sd-audit-row");
      const main = el("div", "sd-audit-main");
      main.appendChild(el("div", "sd-audit-title", item.tool || "tool"));
      main.appendChild(el("div", "sd-audit-sub", `${item.reason || ""}${item.rule ? " · " + item.rule : ""}`));
      row.appendChild(main);
      row.appendChild(stateBadge(
        item.decision === "deny" ? "拒绝" : item.decision === "allow" ? "放行" : "询问",
        item.decision === "deny" ? "danger" : item.decision === "allow" ? "ok" : "warn"
      ));
      c.appendChild(row);
    }
  }
  sec.appendChild(c);
  return sec;
}

async function renderGeneralPane() {
  const p = paneFor("general");
  if (!p) return;
  p.innerHTML = "";
  p.appendChild(loadingBlock("正在读取权限与执行偏好…"));
  await loadDesktopPrefs(true);
  if (currentCat !== "general") return;
  p.innerHTML = "";
  p.appendChild(renderLayoutSection());
  p.appendChild(renderPermissionPreset());
  p.appendChild(renderRuleList(
    "allowRules",
    "允许规则 Allow",
    "命中后不再询问。命令按空格分词前缀匹配；文件按目录递归；域名含子域。",
    "例如 command(git) 或 read_file(/data/data/com.termux/files/home/workspace)"
  ));
  p.appendChild(renderRuleList(
    "askRules",
    "询问规则 Ask",
    "命中后强制停下来问你，即使预设是 Turbo。",
    "例如 command(regex:curl .*) 或 mcp(context7/*)"
  ));
  p.appendChild(renderRuleList(
    "denyRules",
    "拒绝规则 Deny",
    "命中后立即阻断，优先级最高。",
    "例如 command(rm -rf) 或 write_file(/data/data/com.termux/files/home/.ssh)"
  ));
  p.appendChild(renderExecution());
  p.appendChild(renderAudit());
}

/* ============================== Account ============================== */

function renderAccountPane() {
  const p = paneFor("account");
  if (!p) return;
  p.innerHTML = "";
  const sec = section("账户与订阅", "与桌面端 Account 对齐：账号、配额、遥测和远程访问。");
  const c = card();
  const q = state.quota || {};
  const row = el("div", "sd-account-hero");
  const avatar = el("div", "sd-account-avatar", (q?.account?.email || "A").charAt(0).toUpperCase());
  avatar.setAttribute("aria-hidden", "true");
  row.appendChild(avatar);
  const main = el("div", "sd-account-main");
  main.appendChild(el("div", "sd-account-email", q?.account?.email || "本地工作区"));
  main.appendChild(el("div", "sd-account-sub", `${q?.tier?.name || "ACP"} · ${q?.account?.name || "Antigravity"}`));
  row.appendChild(main);
  row.appendChild(stateBadge(q?.tier?.name || "ACP", "accent"));
  c.appendChild(row);

  const actions = el("div", "sd-btn-row");
  const qb = el("button", "sd-btn primary", "使用额度详情");
  qb.type = "button";
  qb.addEventListener("click", () => hooks.openQuotaModal());
  const eb = el("button", "sd-btn", "导出对话 .md");
  eb.type = "button";
  eb.addEventListener("click", () => hooks.exportChat());
  actions.appendChild(qb);
  actions.appendChild(eb);
  c.appendChild(actions);
  sec.appendChild(c);
  p.appendChild(sec);

  const dataSec = section("数据与隐私");
  const dc = card();
  dc.appendChild(switchRow(
    "共享交互日志用于改进模型",
    "对齐桌面端 Account → Telemetry。关闭后桥接会在重启时给 agy 加 --disable-telemetry。",
    Boolean(prefs?.telemetry !== false),
    async (on) => {
      await savePrefs({ telemetry: on });
      toast(on ? "遥测已开启（重启桥接后生效）" : "遥测已关闭（重启桥接后生效）");
    }
  ));
  dataSec.appendChild(dc);
  p.appendChild(dataSec);

  const remoteSec = section("远程访问", "桌面端用官方 Companion Website + Remote Control；Termux 下官方 WebRTC 走不通，本机用 ACP Web + 可选隧道替代。");
  const rc = card();
  const r1 = el("div", "sd-info-line");
  r1.appendChild(el("span", "sd-info-k", "本机入口"));
  r1.appendChild(el("code", null, location.origin));
  rc.appendChild(r1);
  const r2 = el("div", "sd-info-line");
  r2.appendChild(el("span", "sd-info-k", "官方 Remote Control"));
  r2.appendChild(el("span", "sd-info-v", "Termux 非 root 不可用（WebRTC 需读 netlink）"));
  rc.appendChild(r2);
  const r3 = el("div", "sd-info-line");
  r3.appendChild(el("span", "sd-info-k", "替代方案"));
  r3.appendChild(el("span", "sd-info-v", "Cloudflare 隧道 / Termux 内网访问 / 本机浏览器"));
  rc.appendChild(r3);
  remoteSec.appendChild(rc);
  p.appendChild(remoteSec);
}

/* ============================== Customizations ============================== */

function renderTabs(counts) {
  const tabs = el("div", "sd-tabs");
  const defs = [
    ["mcp", `MCP ${counts.mcp || 0}`],
    ["skills", `Skills ${counts.skills || 0}`],
    ["agents", `Agents ${counts.agents || 0}`],
    ["plugins", `Plugins ${counts.plugins || 0}`],
    ["rules", `Rules ${counts.rules || 0}`],
  ];
  for (const [key, label] of defs) {
    const b = el("button", "sd-tab" + (customTab === key ? " active" : ""), label);
    b.type = "button";
    b.addEventListener("click", () => {
      customTab = key;
      renderDesktopSettings("customizations");
    });
    tabs.appendChild(b);
  }
  return tabs;
}

function mcpSummary(mc) {
  if (mc.url) return `HTTP · ${mc.url}`;
  return `stdio · ${mc.command || "未配置命令"}${mc.args?.length ? " " + mc.args.slice(0, 3).join(" ") : ""}`;
}

function renderMcpList(cwd) {
  const wrap = el("div", "sd-list");
  if (!customs?.mcpServers?.length) {
    wrap.appendChild(emptyBlock("未发现 MCP Server。可从下方添加，或从桌面端导入 ~/.gemini/config/mcp_config.json。"));
  }
  for (const mc of customs?.mcpServers || []) {
    const item = el("div", "sd-list-item" + (mc.disabled ? " disabled" : ""));
    const head = el("div", "sd-list-head");
    head.appendChild(el("span", "sd-list-title", mc.name));
    head.appendChild(stateBadge(mc.scope === "workspace" ? "工作区" : "全局", "muted"));
    if (mc.disabled) head.appendChild(stateBadge("已禁用", "warn"));
    item.appendChild(head);
    item.appendChild(el("div", "sd-list-desc", mcpSummary(mc)));
    item.appendChild(el("div", "sd-list-path", mc.source || mc.path || ""));
    const actions = el("div", "sd-list-actions");
    const toggle = el("button", "sd-mini-btn", mc.disabled ? "启用" : "禁用");
    toggle.type = "button";
    toggle.addEventListener("click", async () => {
      try {
        await postJson("/api/customizations/mcp", { cwd, scope: mc.scope, name: mc.name, toggle: true });
        await loadCustomizations(true);
        renderDesktopSettings("customizations");
        toast(mc.disabled ? "已启用 " + mc.name : "已禁用 " + mc.name);
      } catch (e) { toast(e.message, "error"); }
    });
    const edit = el("button", "sd-mini-btn", "编辑");
    edit.type = "button";
    edit.addEventListener("click", () => openMcpEditor(cwd, mc));
    const del = el("button", "sd-mini-btn danger", "删除");
    del.type = "button";
    del.addEventListener("click", async () => {
      if (!window.confirm(`删除 MCP Server「${mc.name}」？只改配置文件，不会删除程序。`)) return;
      try {
        await postJson("/api/customizations/mcp", { cwd, scope: mc.scope, name: mc.name, remove: true });
        await loadCustomizations(true);
        renderDesktopSettings("customizations");
        toast("已删除 " + mc.name);
      } catch (e) { toast(e.message, "error"); }
    });
    actions.appendChild(toggle);
    actions.appendChild(edit);
    actions.appendChild(del);
    item.appendChild(actions);
    wrap.appendChild(item);
  }
  const add = el("button", "sd-add-card", "＋ 添加 MCP Server");
  add.type = "button";
  add.addEventListener("click", () => openMcpEditor(cwd, null));
  wrap.appendChild(add);
  return wrap;
}

function openMcpEditor(cwd, mc) {
  const content = mc ? JSON.stringify(mc.config || {}, null, 2) : JSON.stringify({
    command: "node",
    args: ["/path/to/server.js"],
    timeoutSeconds: 60
  }, null, 2);
  openEditor({
    title: mc ? "编辑 " + mc.name : "添加 MCP Server",
    subtitle: "配置会写入 ~/.gemini/config/mcp_config.json 或工作区 .agents/mcp_config.json。带 •••••• 的密钥不会被覆盖。",
    fields: mc ? [] : [{ key: "name", label: "名称", placeholder: "例如 context7", value: "" }],
    content,
    contentLabel: "MCP JSON 配置",
    saveLabel: mc ? "保存配置" : "添加 Server",
    onSave: async (values) => {
      let config;
      try { config = JSON.parse(values.content); } catch (e) { throw new Error("JSON 格式错误：" + e.message); }
      const name = mc ? mc.name : String(values.name || "").trim();
      if (!name) throw new Error("请填写 MCP 名称");
      await postJson("/api/customizations/mcp", {
        cwd,
        scope: mc?.scope || "global",
        name,
        config,
      });
      await loadCustomizations(true);
      renderDesktopSettings("customizations");
      toast(mc ? "MCP 配置已保存" : "MCP Server 已添加");
    },
  });
}

function renderSkillList() {
  const wrap = el("div", "sd-list");
  if (!customs?.skills?.length) wrap.appendChild(emptyBlock("未发现 Skills。支持 ~/.gemini/config/skills、~/.agents/skills 和工作区 .agents/skills。"));
  for (const sk of customs?.skills || []) {
    const item = el("button", "sd-list-item sd-clickable");
    item.type = "button";
    const head = el("div", "sd-list-head");
    head.appendChild(el("span", "sd-list-title", "/" + sk.name));
    head.appendChild(stateBadge(sk.scope === "builtin" ? "内置" : sk.scope === "workspace" ? "工作区" : "用户", "muted"));
    item.appendChild(head);
    if (sk.description) item.appendChild(el("div", "sd-list-desc", sk.description));
    item.appendChild(el("div", "sd-list-path", shortWs(sk.path) + ` · ${fmtSize(sk.size)}`));
    item.addEventListener("click", () => hooks.openFileInSidebar("Skill · " + sk.name, sk.path));
    wrap.appendChild(item);
  }
  return wrap;
}

function renderAgentList(cwd) {
  const wrap = el("div", "sd-list");
  if (!customs?.agents?.length) wrap.appendChild(emptyBlock("未发现自定义 Agent。桌面端在 Customizations → Custom Agents 创建；这里支持写入 ~/.gemini/config/agents/*.md。"));
  for (const ag of customs?.agents || []) {
    const item = el("button", "sd-list-item sd-clickable");
    item.type = "button";
    const head = el("div", "sd-list-head");
    head.appendChild(el("span", "sd-list-title", ag.name));
    head.appendChild(stateBadge(ag.scope === "workspace" ? "工作区" : "用户", "muted"));
    item.appendChild(head);
    if (ag.description) item.appendChild(el("div", "sd-list-desc", ag.description));
    item.appendChild(el("div", "sd-list-path", shortWs(ag.path)));
    item.addEventListener("click", () => hooks.openFileInSidebar("Agent · " + ag.name, ag.path));
    wrap.appendChild(item);
  }
  const add = el("button", "sd-add-card", "＋ 新建自定义 Agent");
  add.type = "button";
  add.addEventListener("click", () => openAgentEditor(cwd));
  wrap.appendChild(add);
  return wrap;
}

function openAgentEditor(cwd) {
  openEditor({
    title: "新建自定义 Agent",
    subtitle: "写入 ~/.gemini/config/agents/<slug>.md，带 YAML frontmatter；重启会话后生效。",
    fields: [
      { key: "name", label: "名称", placeholder: "例如 reviewer", value: "" },
      { key: "description", label: "一句话描述", placeholder: "例如 只读代码审查，不改文件", value: "" },
    ],
    content: "你是一名严格的代码审查员。先阅读相关文件，再给出按严重程度排序的问题清单；不要修改文件。",
    contentLabel: "Agent 指令",
    saveLabel: "创建 Agent",
    onSave: async (values) => {
      await postJson("/api/customizations/agent", {
        cwd,
        scope: "user",
        name: values.name,
        description: values.description,
        content: values.content,
      });
      await loadCustomizations(true);
      renderDesktopSettings("customizations");
      toast("自定义 Agent 已创建");
    },
  });
}

function renderPluginList() {
  const wrap = el("div", "sd-list");
  if (!customs?.plugins?.length) wrap.appendChild(emptyBlock("未发现 Plugins。支持 ~/.gemini/config/plugins/<plugin>/plugin.json。"));
  for (const pl of customs?.plugins || []) {
    const item = el("div", "sd-list-item");
    const head = el("div", "sd-list-head");
    head.appendChild(el("span", "sd-list-title", pl.name));
    head.appendChild(stateBadge(pl.scope === "workspace" ? "工作区" : "用户", "muted"));
    if (pl.version) head.appendChild(stateBadge("v" + pl.version, "muted"));
    item.appendChild(head);
    if (pl.description) item.appendChild(el("div", "sd-list-desc", pl.description));
    item.appendChild(el("div", "sd-list-path", shortWs(pl.path)));
    wrap.appendChild(item);
  }
  return wrap;
}

function renderRuleManager(cwd) {
  const wrap = el("div", "sd-list");
  if (!customs?.rules?.length) wrap.appendChild(emptyBlock("未发现 GEMINI.md / AGENTS.md。"));
  for (const ru of customs?.rules || []) {
    const item = el("div", "sd-list-item");
    const head = el("div", "sd-list-head");
    head.appendChild(el("span", "sd-list-title", ru.label));
    head.appendChild(stateBadge(ru.scope === "workspace" ? "工作区" : "全局", "muted"));
    item.appendChild(head);
    item.appendChild(el("div", "sd-list-path", `${shortWs(ru.path)} · ${fmtSize(ru.size)}`));
    const actions = el("div", "sd-list-actions");
    const read = el("button", "sd-mini-btn", "阅读");
    read.type = "button";
    read.addEventListener("click", () => hooks.openFileInSidebar(ru.label, ru.path));
    const edit = el("button", "sd-mini-btn", "编辑");
    edit.type = "button";
    edit.addEventListener("click", () => openRuleEditor(cwd, ru));
    actions.appendChild(read);
    actions.appendChild(edit);
    item.appendChild(actions);
    wrap.appendChild(item);
  }
  return wrap;
}

async function openRuleEditor(cwd, ru) {
  let content = "";
  try {
    const data = await api(`/api/workspace/read?path=${encodeURIComponent(ru.path)}&rawText=1`);
    content = data.content || "";
  } catch (e) {
    toast("读取规则失败：" + e.message, "error");
    return;
  }
  openEditor({
    title: "编辑 " + ru.label,
    subtitle: shortWs(ru.path),
    fields: [],
    content,
    contentLabel: "Markdown",
    saveLabel: "保存规则",
    onSave: async (values) => {
      await postJson("/api/customizations/rule", { cwd, file: ru.path, content: values.content });
      await loadCustomizations(true);
      renderDesktopSettings("customizations");
      toast("规则已保存");
    },
  });
}

async function renderCustomizationsPane() {
  const p = paneFor("customizations");
  if (!p) return;
  p.innerHTML = "";
  p.appendChild(loadingBlock("正在扫描 MCP / Skills / Agents / Plugins / Rules…"));
  const cwd = state.sessionCwd || settings.defaultCwd || "";
  await loadCustomizations(true);
  await loadDesktopPrefs(true);
  if (currentCat !== "customizations") return;
  p.innerHTML = "";

  const head = section("定制与扩展", "对齐桌面端左侧栏「Customizations」：MCP、Skills、自定义 Agent、插件、规则。改动直接落盘，重启会话后生效。");
  const toolbar = el("div", "sd-toolbar");
  toolbar.appendChild(el("span", "sd-toolbar-text", "当前工作区：" + shortWs(customs?.cwd || cwd)));
  const refresh = el("button", "sd-small-btn", "刷新");
  refresh.type = "button";
  refresh.addEventListener("click", async () => {
    await loadCustomizations(true);
    renderDesktopSettings("customizations");
  });
  toolbar.appendChild(refresh);
  head.appendChild(toolbar);
  p.appendChild(head);

  p.appendChild(renderTabs({
    mcp: customs?.mcpServers?.length,
    skills: customs?.skills?.length,
    agents: customs?.agents?.length,
    plugins: customs?.plugins?.length,
    rules: customs?.rules?.length,
  }));

  const body = el("div", "sd-custom-body");
  if (!customs) {
    body.appendChild(emptyBlock("定制中心暂不可用。请确认桥接服务在线。"));
  } else if (customTab === "mcp") {
    body.appendChild(renderMcpList(cwd));
  } else if (customTab === "skills") {
    body.appendChild(renderSkillList());
  } else if (customTab === "agents") {
    body.appendChild(renderAgentList(cwd));
  } else if (customTab === "plugins") {
    body.appendChild(renderPluginList());
  } else if (customTab === "rules") {
    body.appendChild(renderRuleManager(cwd));
  }
  p.appendChild(body);
}

/* ============================== Browser ============================== */

function renderBrowserPane() {
  const p = paneFor("browser");
  if (!p) return;
  p.innerHTML = "";
  const sec = section("浏览器与联网", "桌面端的 Browser 设置针对内置浏览器子 Agent；本机改用独立无头 Chromium（agent-browser / CDP 9223）。");
  const c = card();
  c.appendChild(switchRow(
    "启用浏览器工具",
    "允许 Agent 打开网页、读取页面与执行浏览器操作。关闭后仍可使用网页检索，但不会启动浏览器自动化。",
    prefs.browserTools !== false,
    (on) => savePrefs({ browserTools: on })
  ));
  c.appendChild(segRow(
    "网页 JavaScript 执行策略",
    "控制 Agent 在浏览器里运行自定义 JS 的权限。Deny 最稳，Ask 每次确认，Allow 直接执行。",
    [{ value: "deny", label: "拒绝" }, { value: "ask", label: "询问" }, { value: "allow", label: "允许" }],
    prefs.browserJsPolicy || "ask",
    (v) => savePrefs({ browserJsPolicy: v })
  ));
  sec.appendChild(c);
  p.appendChild(sec);

  const net = section("网络读取规则", "快捷添加 read_url 允许规则；与通用权限里的规则是同一份数据。");
  const nc = card();
  const row = el("div", "sd-rule-add");
  const inp = el("input", "sd-input");
  inp.type = "text";
  inp.placeholder = "例如 google.com 或 mcp.context7.com";
  const btn = el("button", "sd-small-btn", "允许");
  btn.type = "button";
  btn.addEventListener("click", async () => {
    const host = inp.value.trim().replace(/^https?:\/\//, "").split("/")[0];
    if (!host) { toast("请输入域名", "warn"); return; }
    try {
      const next = Array.from(new Set([...(prefs.allowRules || []), `read_url(${host})`]));
      await savePrefs({ allowRules: next });
      inp.value = "";
      toast("已允许读取 " + host);
    } catch (e) { toast(e.message, "error"); }
  });
  row.appendChild(inp);
  row.appendChild(btn);
  nc.appendChild(row);
  net.appendChild(nc);
  p.appendChild(net);

  const info = section("本机浏览器通道");
  const ic = card();
  const l1 = el("div", "sd-info-line");
  l1.appendChild(el("span", "sd-info-k", "CDP"));
  l1.appendChild(el("code", null, "http://127.0.0.1:9223"));
  ic.appendChild(l1);
  const l2 = el("div", "sd-info-line");
  l2.appendChild(el("span", "sd-info-k", "启动"));
  l2.appendChild(el("code", null, "~/bin/asst-browser start"));
  ic.appendChild(l2);
  const l3 = el("div", "sd-info-line");
  l3.appendChild(el("span", "sd-info-k", "桌面端差异"));
  l3.appendChild(el("span", "sd-info-v", "桌面端内置浏览器子 Agent；本机需先启动 asst-browser，再让 Agent 通过 chrome-devtools MCP 操作。"));
  ic.appendChild(l3);
  const copy = el("button", "sd-btn", "复制启动命令");
  copy.type = "button";
  copy.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText("~/bin/asst-browser start"); toast("已复制"); } catch { toast("复制失败", "warn"); }
  });
  ic.appendChild(copy);
  info.appendChild(ic);
  p.appendChild(info);
}

/* ============================== Application extras ============================== */

function renderSystemExtras() {
  const host = $("desktopSystemExtras");
  if (!host) return;
  host.innerHTML = "";
  const sec = section("应用行为", "对齐桌面端 App / Application：防休眠、更新入口与运行时版本。");
  const c = card();
  c.appendChild(switchRow(
    "任务期间保持亮屏",
    "仅前台运行任务时申请 Screen Wake Lock，空闲自动释放；后台仍由 Termux 保活锁守护。",
    Boolean(settings.screenWakeLock),
    async (on) => {
      settings.screenWakeLock = on;
      saveSettings();
      hooks.syncScreenWakeLock();
      await savePrefs({ keepAwake: on }, { rerender: false });
    }
  ));
  c.appendChild(switchRow(
    "自动检查更新",
    "记录你的偏好；Web 端不会静默升级，建议在维护区手动检查。",
    prefs.autoCheckUpdates !== false,
    (on) => savePrefs({ autoCheckUpdates: on })
  ));
  c.appendChild(actionRow(
    "检查 agy 更新",
    "运行官方 agy update。更新期间当前 ACP 会话可能短暂断开。",
    "检查",
    async () => {
      if (!window.confirm("现在运行 agy update 吗？更新完成后建议重启 Antigravity 桥接。")) return;
      toast("正在检查 agy 更新…");
      try {
        const r = await postJson("/api/system/update", {});
        const first = String(r.output || "").split("\n").filter(Boolean).slice(-2).join(" · ");
        toast(r.ok ? ("agy 更新完成" + (first ? "：" + first.slice(0, 120) : "")) : ("更新失败：" + (first || "未知错误")), r.ok ? "ok" : "error");
      } catch (e) {
        toast("更新失败：" + e.message, "error");
      }
    }
  ));
  sec.appendChild(c);
  host.appendChild(sec);

  const info = section("运行时");
  const ic = card();
  const l1 = el("div", "sd-info-line");
  l1.appendChild(el("span", "sd-info-k", "agy"));
  l1.appendChild(el("span", "sd-info-v", systemInfo?.agyVersion || "读取中…"));
  ic.appendChild(l1);
  const l2 = el("div", "sd-info-line");
  l2.appendChild(el("span", "sd-info-k", "桥接"));
  l2.appendChild(el("span", "sd-info-v", systemInfo ? `pid ${systemInfo.bridge?.pid || "—"} · 运行 ${systemInfo.bridge?.uptimeSec || 0}s · 重启 ${systemInfo.bridge?.restarts || 0} 次` : "读取中…"));
  ic.appendChild(l2);
  const l3 = el("div", "sd-info-line");
  l3.appendChild(el("span", "sd-info-k", "默认工作区"));
  l3.appendChild(el("span", "sd-info-v", shortWs(settings.defaultCwd || "~/workspace")));
  ic.appendChild(l3);
  info.appendChild(ic);
  host.appendChild(info);

  if (!systemInfo) {
    api("/api/system/info").then((d) => {
      systemInfo = d;
      if (currentCat === "system") renderSystemExtras();
    }).catch(() => {});
  }
}

/* ============================== About ============================== */

const PARITY_ROWS = [
  ["通用 / 权限预设 / Allow-Ask-Deny", "已迁移", "ok"],
  ["界面布局：知识工作 / 软件工程", "已迁移", "ok"],
  ["模型选择 / 思考强度 / 配额", "已迁移", "ok"],
  ["MCP / Skills / 自定义 Agent / Rules", "已迁移", "ok"],
  ["通知 / 保活 / 遥测 / 更新入口", "已适配", "accent"],
  ["命令面板与 Web 全局快捷键", "已适配", "accent"],
  ["浏览器工具（agent-browser + CDP）", "已适配", "accent"],
  ["自定义快捷键 / Hooks 编辑 / 插件市场", "适配中", "warn"],
  ["远程控制（官方 Companion）", "桌面专属", "muted"],
  ["VS Code 编辑器 / Tab 补全 / 行内 Diff", "桌面专属", "muted"],
  ["终端沙箱 / 命令预演", "桌面专属", "muted"],
  ["Orchestrator / Project 4K 企业布局", "桌面专属", "muted"],
  ["Remote SSH / WSL / Dev Containers", "桌面专属", "muted"],
];

function renderAboutPane() {
  const p = paneFor("about");
  if (!p) return;
  p.innerHTML = "";
  const sec = section("关于 Antigravity Web", "这个前端不是桌面端的截图复刻，而是按官方设置结构重建的 ACP 工作台。");
  const c = card();
  const l1 = el("div", "sd-info-line");
  l1.appendChild(el("span", "sd-info-k", "前端版本"));
  l1.appendChild(el("span", "sd-info-v", "ACP Web · UI v22 · Datum"));
  c.appendChild(l1);
  const l2 = el("div", "sd-info-line");
  l2.appendChild(el("span", "sd-info-k", "桥接"));
  l2.appendChild(el("span", "sd-info-v", systemInfo ? `pid ${systemInfo.bridge?.pid || "—"} · 运行 ${systemInfo.bridge?.uptimeSec || 0}s` : "读取中…"));
  c.appendChild(l2);
  const l3 = el("div", "sd-info-line");
  l3.appendChild(el("span", "sd-info-k", "agy"));
  l3.appendChild(el("span", "sd-info-v", systemInfo?.agyVersion || "读取中…"));
  c.appendChild(l3);
  sec.appendChild(c);
  p.appendChild(sec);

  const parity = section("桌面端功能对照", "状态来自官方 Antigravity 2.38 Hub + IDE 1.107 的设置注册表；不是猜测。");
  const pc = card();
  if (parityInfo?.ok) {
    const stats = el("div", "sd-parity-stats");
    stats.appendChild(stateBadge(`${parityInfo.settingCount} 条已解析设置`, "accent"));
    stats.appendChild(stateBadge(`${parityInfo.preferenceKeyCount} 个偏好键`, "muted"));
    stats.appendChild(stateBadge(`桌面 ${parityInfo.desktopVersion || "—"}`, "muted"));
    pc.appendChild(stats);
  } else {
    pc.appendChild(el("div", "sd-rule-empty", parityInfo?.error || "桌面端目录尚未生成。运行 ~/agent-ui/desktop-parity/extract-desktop-catalog.cjs 后刷新。"));
  }
  for (const [name, status, tone] of PARITY_ROWS) {
    const row = el("div", "sd-parity-row");
    row.appendChild(el("span", "sd-parity-name", name));
    row.appendChild(stateBadge(status, tone));
    pc.appendChild(row);
  }
  parity.appendChild(pc);
  p.appendChild(parity);

  const shortcuts = section("快捷键", "桌面端有 43 个命令、38 组快捷键；Web 端保留最常用的全局操作。");
  const sc = card();
  const keys = [
    ["Ctrl / ⌘ + K", "命令面板"],
    ["Ctrl / ⌘ + B", "会话侧栏"],
    ["Ctrl / ⌘ + J", "右侧文档栏"],
    ["Ctrl / ⌘ + N", "新建会话"],
    ["Ctrl / ⌘ + ,", "打开设置"],
    ["Esc", "关闭弹层 / 权限卡"],
  ];
  for (const [k, label] of keys) {
    const row = el("div", "sd-info-line");
    row.appendChild(el("span", "sd-info-k", k));
    row.appendChild(el("span", "sd-info-v", label));
    sc.appendChild(row);
  }
  shortcuts.appendChild(sc);
  p.appendChild(shortcuts);

  const actions = section("维护");
  const ac = card();
  ac.appendChild(actionRow("查看桌面端设置清单", "打开自动生成的 desktop-settings.md（官方注册表解析结果）", "Markdown", () => {
    closeSheet($("appearance"));
    hooks.openFileInSidebar("Antigravity 桌面设置地图", "/data/data/com.termux/files/home/agent-ui/desktop-parity/desktop-settings.md");
  }));
  ac.appendChild(actionRow("打开官方设置文档", "antigravity.google/docs/settings", "外部", () => {
    window.open("https://antigravity.google/docs/settings", "_blank", "noopener");
  }));
  ac.appendChild(actionRow("重启 Antigravity 桥接", "应用权限/遥测等需要重启的改动", "重启", () => hooks.restartBridge(), { danger: true }));
  actions.appendChild(ac);
  p.appendChild(actions);
}

/* ============================== Appearance extras ============================== */

function renderAppearanceExtras() {
  const host = $("desktopAppearanceExtras");
  if (!host) return;
  host.innerHTML = "";
  const sec = section("布局宽度", "桌面端 Appearance → Conversation Width / Markdown Artifact Width 的 Web 适配。");
  const c = card();
  c.appendChild(segRow(
    "对话宽度",
    "窄屏更聚焦，宽屏适合平板/桌面阅读长代码。",
    [{ value: "narrow", label: "窄" }, { value: "default", label: "默认" }, { value: "wide", label: "宽" }],
    settings.conversationWidth || "default",
    async (v) => {
      settings.conversationWidth = v;
      saveSettings();
      hooks.applySettings();
      await savePrefs({ conversationWidth: v }, { rerender: false });
    }
  ));
  c.appendChild(segRow(
    "产物 / 文档宽度",
    "右侧文档与 Markdown 产物的默认阅读宽度。",
    [{ value: "default", label: "默认" }, { value: "wide", label: "宽" }, { value: "fill", label: "铺满" }],
    settings.artifactWidth || "default",
    async (v) => {
      settings.artifactWidth = v;
      saveSettings();
      hooks.applySettings();
      await savePrefs({ artifactWidth: v }, { rerender: false });
    }
  ));
  sec.appendChild(c);
  host.appendChild(sec);
}

/* ============================== Editor sheet ============================== */

function ensureEditorSheet() {
  if (editorSheet) return editorSheet;
  const layer = el("div", "sheet sd-editor-layer hidden");
  layer.id = "sdEditorSheet";
  layer.setAttribute("role", "dialog");
  layer.setAttribute("aria-modal", "true");
  const panel = el("div", "sheet-panel sd-editor-panel lg-glass");
  panel.setAttribute("data-lg", "sheet");
  const head = el("div", "sheet-head");
  const copy = el("div", "sheet-head-copy");
  copy.appendChild(el("div", "sheet-title", "编辑"));
  copy.appendChild(el("div", "sheet-sub", ""));
  head.appendChild(copy);
  const close = el("button", "sheet-close", "×");
  close.type = "button";
  close.setAttribute("aria-label", "关闭");
  head.appendChild(close);
  panel.appendChild(head);
  const body = el("div", "sheet-body sd-editor-body");
  const fields = el("div", "sd-editor-fields");
  const contentWrap = el("div", "sd-field");
  const contentLabel = el("label", "sd-field-label", "内容");
  const textarea = el("textarea", "sd-textarea");
  textarea.spellcheck = false;
  contentWrap.appendChild(contentLabel);
  contentWrap.appendChild(textarea);
  body.appendChild(fields);
  body.appendChild(contentWrap);
  panel.appendChild(body);
  const foot = el("div", "sheet-footer sd-editor-foot");
  const cancel = el("button", "btn-secondary", "取消");
  cancel.type = "button";
  const save = el("button", "btn-primary", "保存");
  save.type = "button";
  foot.appendChild(cancel);
  foot.appendChild(save);
  panel.appendChild(foot);
  layer.appendChild(panel);
  document.body.appendChild(layer);
  close.addEventListener("click", () => closeSheet(layer));
  cancel.addEventListener("click", () => closeSheet(layer));
  layer.addEventListener("click", (e) => { if (e.target === layer) closeSheet(layer); });
  layer.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheet(layer); });
  editorSheet = { layer, title: copy.querySelector(".sheet-title"), sub: copy.querySelector(".sheet-sub"), fields, contentLabel, textarea, save, cancel };
  return editorSheet;
}

function openEditor({ title, subtitle, fields = [], content = "", contentLabel = "内容", saveLabel = "保存", onSave }) {
  const s = ensureEditorSheet();
  s.title.textContent = title || "编辑";
  s.sub.textContent = subtitle || "";
  s.fields.innerHTML = "";
  s.contentLabel.textContent = contentLabel;
  s.textarea.value = content;
  s.save.textContent = saveLabel;
  for (const f of fields) {
    const wrap = el("div", "sd-field");
    const label = el("label", "sd-field-label", f.label || f.key);
    const input = el("input", "sd-input");
    input.type = "text";
    input.placeholder = f.placeholder || "";
    input.value = f.value || "";
    input.setAttribute("data-key", f.key);
    wrap.appendChild(label);
    wrap.appendChild(input);
    s.fields.appendChild(wrap);
  }
  s.save.onclick = async () => {
    const values = { content: s.textarea.value };
    s.fields.querySelectorAll("input[data-key]").forEach((inp) => { values[inp.getAttribute("data-key")] = inp.value; });
    s.save.disabled = true;
    const old = s.save.textContent;
    s.save.textContent = "保存中…";
    try {
      await onSave(values);
      closeSheet(s.layer);
    } catch (e) {
      toast(e.message || "保存失败", "error");
    } finally {
      s.save.disabled = false;
      s.save.textContent = old;
    }
  };
  openSheet(s.layer);
  setTimeout(() => s.textarea.focus(), 60);
}

/* ============================== Entry ============================== */

export function renderDesktopSettings(cat) {
  currentCat = cat;
  if (cat === "general") renderGeneralPane();
  else if (cat === "account" || cat === "browser") {
    if (!prefs) {
      const p = paneFor(cat);
      if (p) {
        p.innerHTML = "";
        p.appendChild(loadingBlock("正在读取桌面偏好…"));
      }
      loadDesktopPrefs(false).then(() => { if (currentCat === cat) renderDesktopSettings(cat); });
      return;
    }
    if (cat === "account") renderAccountPane();
    else renderBrowserPane();
  } else if (cat === "customizations") renderCustomizationsPane();
  else if (cat === "system") {
    if (!prefs) {
      loadDesktopPrefs(false).then(() => { if (currentCat === "system") renderDesktopSettings("system"); });
      return;
    }
    renderSystemExtras();
  } else if (cat === "about") {
    loadDesktopPrefs(false).then(() => {});
    renderAboutPane();
    Promise.all([
      api("/api/desktop-parity").catch((e) => ({ ok: false, error: e.message })),
      api("/api/system/info").catch(() => null),
    ]).then(([p, sys]) => {
      parityInfo = p;
      systemInfo = sys;
      if (currentCat === "about") renderAboutPane();
    });
  } else if (cat === "visual") {
    loadDesktopPrefs(false).then(() => renderAppearanceExtras()).catch(() => renderAppearanceExtras());
  }
}

export function getDesktopPrefs() {
  return prefs;
}
