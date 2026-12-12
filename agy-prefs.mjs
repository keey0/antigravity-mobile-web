// Antigravity Web 桌面级偏好 / 权限 / 定制中心
// 独立于持久化会话，供 agy-bridge.mjs 引入。
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_PREFS = {
  permissionPreset: 'turbo',
  allowRules: [],
  denyRules: [],
  askRules: [],
  interfaceLayout: 'software',
  verboseAgentChat: false,
  conversationWidth: 'default',
  artifactWidth: 'default',
  autonomousMode: false,
  telemetry: true,
  autoCheckUpdates: true,
  keepAwake: true,
  queuedMessages: 'queue',
  browserTools: true,
  browserJsPolicy: 'ask',
  strictMode: false,
};

const PRESETS = new Set(['request_review', 'default', 'auto', 'turbo']);
const LAYOUTS = new Set(['software', 'knowledge']);
const WIDTHS = new Set(['narrow', 'default', 'wide', 'fill']);
const QUEUE_MODES = new Set(['queue', 'immediate']);

export function createPrefsStore({ home, dataDir, defaultWorkspace }) {
  const configDir = path.join(home, '.config/agy-ui');
  const prefsFile = path.join(configDir, 'preferences.json');
  const auditFile = path.join(configDir, 'permission-audit.jsonl');
  const backupDir = path.join(configDir, 'backups');
  const mcpFile = path.join(home, '.gemini/config/mcp_config.json');
  const skillsDirs = [
    { dir: path.join(home, '.gemini/config/skills'), scope: 'user' },
    { dir: path.join(home, '.gemini/skills'), scope: 'user' },
    { dir: path.join(home, '.agents/skills'), scope: 'user' },
    { dir: path.join(dataDir, 'builtin/skills'), scope: 'builtin' },
  ];
  const agentDirs = [
    { dir: path.join(home, '.gemini/config/agents'), scope: 'user' },
    { dir: path.join(home, '.agents/agents'), scope: 'user' },
  ];
  const pluginDirs = [
    { dir: path.join(home, '.gemini/config/plugins'), scope: 'user' },
    { dir: path.join(home, '.agents/plugins'), scope: 'workspace' },
  ];

  function readJsonSafe(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
  }

  function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  function atomicWrite(file, text, mode = 0o600) {
    ensureDir(path.dirname(file));
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, mode); } catch {}
  }

  function backupOnce(file) {
    try {
      if (!fs.existsSync(file)) return null;
      ensureDir(backupDir);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const dest = path.join(backupDir, `${path.basename(file)}.${stamp}.json`);
      fs.copyFileSync(file, dest);
      try { fs.chmodSync(dest, 0o600); } catch {}
      const keep = fs.readdirSync(backupDir)
        .filter((f) => f.startsWith(path.basename(file) + '.'))
        .sort();
      while (keep.length > 10) {
        try { fs.unlinkSync(path.join(backupDir, keep.shift())); } catch {}
      }
      return dest;
    } catch { return null; }
  }

  function cleanStringArray(v, max = 200, maxLen = 600) {
    if (!Array.isArray(v)) return [];
    return v.map((x) => String(x || '').trim()).filter(Boolean).slice(0, max).map((x) => x.slice(0, maxLen));
  }

  function normalizePrefs(raw) {
    const merged = { ...DEFAULT_PREFS, ...(raw && typeof raw === 'object' ? raw : {}) };
    if (!PRESETS.has(merged.permissionPreset)) merged.permissionPreset = DEFAULT_PREFS.permissionPreset;
    if (!LAYOUTS.has(merged.interfaceLayout)) merged.interfaceLayout = DEFAULT_PREFS.interfaceLayout;
    if (!WIDTHS.has(merged.conversationWidth)) merged.conversationWidth = DEFAULT_PREFS.conversationWidth;
    if (!WIDTHS.has(merged.artifactWidth)) merged.artifactWidth = DEFAULT_PREFS.artifactWidth;
    if (!QUEUE_MODES.has(merged.queuedMessages)) merged.queuedMessages = DEFAULT_PREFS.queuedMessages;
    if (!['allow', 'ask', 'deny'].includes(merged.browserJsPolicy)) merged.browserJsPolicy = DEFAULT_PREFS.browserJsPolicy;
    merged.allowRules = cleanStringArray(merged.allowRules);
    merged.denyRules = cleanStringArray(merged.denyRules);
    merged.askRules = cleanStringArray(merged.askRules);
    for (const k of ['verboseAgentChat', 'autonomousMode', 'telemetry', 'autoCheckUpdates', 'keepAwake', 'browserTools', 'strictMode']) {
      merged[k] = Boolean(merged[k]);
    }
    merged.updatedAt = Number(merged.updatedAt) || 0;
    return merged;
  }

  let prefs = normalizePrefs(readJsonSafe(prefsFile, {}));

  function getPrefs() { return { ...prefs, allowRules: [...prefs.allowRules], denyRules: [...prefs.denyRules], askRules: [...prefs.askRules] }; }

  function savePrefs(patch) {
    const next = normalizePrefs({ ...prefs, ...(patch || {}), updatedAt: Date.now() });
    prefs = next;
    atomicWrite(prefsFile, JSON.stringify(next, null, 2));
    return getPrefs();
  }

  // ---------- 权限规则 ----------
  function parseRule(rule) {
    const s = String(rule || '').trim();
    if (!s) return null;
    const m = s.match(/^([a-z_]+)\((.+)\)$/i);
    if (!m) return null;
    let target = m[2].trim();
    let regex = null;
    if (target.startsWith('regex:')) {
      try { regex = new RegExp(target.slice(6)); } catch { return null; }
    }
    return { raw: s, action: m[1].toLowerCase(), target, regex };
  }

  function normalizePath(p) {
    let s = String(p || '').replace(/\\/g, '/').replace(/\/+/g, '/');
    if (s.length > 1) s = s.replace(/\/$/, '');
    return s;
  }

  function pathCovers(ruleTarget, target) {
    const rt = normalizePath(ruleTarget);
    const t = normalizePath(target);
    if (rt === '*' || rt === '/*') return true;
    if (rt.endsWith('/*')) {
      const base = rt.slice(0, -2);
      return t === base || t.startsWith(base + '/');
    }
    return t === rt || t.startsWith(rt.endsWith('/') ? rt : rt + '/');
  }

  function hostMatches(ruleTarget, url) {
    const rt = String(ruleTarget || '').toLowerCase().trim();
    if (!rt || rt === '*') return true;
    let host = '';
    let port = '';
    let isLoopback = false;
    try {
      const u = new URL(url);
      host = u.hostname.toLowerCase();
      port = u.port || '';
      isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    } catch {
      host = String(url || '').toLowerCase().split('/')[0];
    }
    if (!host) return false;
    if (rt === host) return true;
    // 本地端口按端口隔离：localhost:3000 与 localhost:8080 不等价
    if (isLoopback && rt.includes(':')) {
      const [rHost, rPort] = rt.split(':');
      if ((rHost === host || (rHost === 'localhost' && host === '127.0.0.1')) && rPort === port) return true;
    }
    if (rt.startsWith('*.')) {
      const base = rt.slice(2);
      return host === base || host.endsWith('.' + base);
    }
    return host.endsWith('.' + rt);
  }

  function commandMatches(rule, command) {
    const cmd = String(command || '').trim();
    if (!cmd) return false;
    if (rule.regex) return rule.regex.test(cmd);
    if (rule.target === '*' || rule.target === '') return true;
    // 命令替换/进程替换/非字面量命令名可能把任意命令藏在看似安全的前缀后：
    // 与桌面端一致，此时只允许整行精确匹配（或用户显式写 regex）。
    if (/\$\(|`|<\(|>\(/.test(cmd)) return cmd === rule.target;
    const tokens = cmd.split(/\s+/);
    const rt = rule.target.split(/\s+/).filter(Boolean);
    if (rt.length > tokens.length) return false;
    for (let i = 0; i < rt.length; i++) {
      if (tokens[i] !== rt[i]) return false;
    }
    return true;
  }

  function mcpMatches(ruleTarget, target) {
    const rt = String(ruleTarget || '').trim();
    if (!rt || rt === '*') return true;
    const t = String(target || '').trim();
    if (rt.endsWith('/*')) return t === rt.slice(0, -2) || t.startsWith(rt.slice(0, -1));
    return t === rt;
  }

  function ruleMatches(rule, tool) {
    if (!rule) return false;
    if (rule.action !== '*' && rule.action !== tool.action) return false;
    if (!rule.target || rule.target === '*') return true;
    switch (tool.action) {
      case 'command': return commandMatches(rule, tool.target);
      case 'read_file':
      case 'write_file': return pathCovers(rule.target, tool.target) || (rule.regex ? rule.regex.test(tool.target) : false);
      case 'read_url':
      case 'execute_url':
      case 'download_url': return hostMatches(rule.target, tool.target);
      case 'mcp': return mcpMatches(rule.target, tool.target);
      default: return String(tool.target || '').startsWith(rule.target) || (rule.regex ? rule.regex.test(String(tool.target || '')) : false);
    }
  }

  function firstMatch(rules, tool) {
    for (const raw of rules) {
      const rule = parseRule(raw);
      if (rule && ruleMatches(rule, tool)) return rule;
    }
    return null;
  }

  function insideWorkspace(p, workspace) {
    const target = normalizePath(p);
    const ws = normalizePath(workspace || defaultWorkspace);
    return target === ws || target.startsWith(ws.endsWith('/') ? ws : ws + '/');
  }

  function normalizeToolCall(toolCall) {
    const tc = toolCall || {};
    const raw = tc.rawInput || tc.input || tc.arguments || {};
    const name = String(tc.toolName || tc.name || tc.title || tc.kind || 'tool').toLowerCase();
    const kind = String(tc.kind || '').toLowerCase();
    const command = raw.command ?? raw.CommandLine ?? raw.commandLine ?? raw.cmd ?? raw.shell_command ?? raw.input;
    const filePath = raw.path ?? raw.file_path ?? raw.filePath ?? raw.absolute_path ?? raw.absolutePath ?? raw.AbsolutePath ?? raw.FilePath ?? raw.filename ?? raw.file;
    const url = raw.url ?? raw.Url ?? raw.URL ?? raw.uri ?? raw.Uri ?? raw.address;
    let action = 'tool';
    let target = '';
    if (typeof command === 'string' && command.trim()) {
      action = 'command';
      target = command.trim();
    } else if (typeof url === 'string' && url.trim()) {
      action = /execute|open|browser|navigate/.test(name + ' ' + kind) ? 'execute_url' : 'read_url';
      target = url.trim();
    } else if (typeof filePath === 'string' && filePath.trim()) {
      action = /write|edit|create|delete|move|rename/.test(name + ' ' + kind) ? 'write_file' : 'read_file';
      target = filePath.trim();
    } else if (name.startsWith('mcp__')) {
      const parts = name.split('__');
      action = 'mcp';
      target = `${parts[1] || name}/${parts.slice(2).join('__') || name}`;
    } else if (name.startsWith('mcp') || raw.server || raw.mcp_server || raw.ServerName) {
      action = 'mcp';
      const server = raw.server || raw.mcp_server || raw.ServerName || raw.serverName || name;
      const toolName = raw.tool || raw.mcp_tool || raw.ToolName || raw.toolName || name;
      target = `${server}/${toolName}`;
    } else if (kind.includes('execute') || /run_command|shell|terminal/.test(name)) {
      action = 'command';
      target = String(raw.toolSummary || tc.toolSummary || tc.title || name);
    }
    return {
      action,
      target,
      name,
      kind,
      raw,
      workspace: raw.cwd || raw.Cwd || raw.workspace || raw.Workspace || raw.workspace_path || raw.WorkspacePath || defaultWorkspace,
      isRead: action === 'read_file' || action === 'read_url' || /read|search|list|glob|grep|think/.test(name + ' ' + kind),
    };
  }

  function prefsDecision(tool) {
    const preset = prefs.permissionPreset;
    if (prefs.autonomousMode || preset === 'turbo') {
      return { decision: 'allow', reason: prefs.autonomousMode ? 'autonomous' : 'preset:turbo' };
    }
    if (preset === 'request_review') {
      if (tool.action === 'read_file' && insideWorkspace(tool.target, tool.workspace || defaultWorkspace)) {
        return { decision: 'allow', reason: 'preset:workspace-read' };
      }
      return { decision: 'ask', reason: 'preset:request_review' };
    }
    const ws = tool.workspace || defaultWorkspace;
    if (tool.action === 'read_file') {
      if (insideWorkspace(tool.target, ws)) return { decision: 'allow', reason: 'preset:workspace-read' };
      return { decision: 'ask', reason: `preset:${preset}` };
    }
    if (tool.action === 'read_url') {
      return { decision: 'ask', reason: `preset:${preset}` };
    }
    if (tool.action === 'mcp' || tool.action === 'execute_url' || tool.action === 'download_url') {
      return { decision: 'ask', reason: `preset:${preset}` };
    }
    if (tool.action === 'write_file') {
      return { decision: preset === 'auto' && insideWorkspace(tool.target, ws) ? 'allow' : 'ask', reason: `preset:${preset}` };
    }
    if (tool.action === 'command') {
      return { decision: 'ask', reason: `preset:${preset}` };
    }
    return { decision: preset === 'auto' ? 'allow' : 'ask', reason: `preset:${preset}` };
  }

  function evaluatePermission(toolCall) {
    const tool = normalizeToolCall(toolCall);
    if (!prefs.browserTools && (
      tool.action === 'execute_url' ||
      tool.action === 'download_url' ||
      /browser|navigate|click|screenshot|tab/.test(tool.name + ' ' + tool.kind)
    )) {
      return { decision: 'deny', reason: 'browser-disabled', rule: null, tool };
    }
    if (prefs.strictMode) {
      const strictRules = [
        'command(rm -rf)',
        'command(sudo)',
        `read_file(${path.join(home, '.ssh')})`,
        `write_file(${path.join(home, '.ssh')})`,
        `read_file(${path.join(home, '.aws')})`,
        `write_file(${path.join(home, '.aws')})`,
      ];
      const strictDeny = firstMatch(strictRules, tool);
      if (strictDeny) return { decision: 'deny', reason: 'strict-mode', rule: strictDeny.raw, tool };
    }
    const deny = firstMatch(prefs.denyRules, tool) ||
      (tool.action === 'write_file' ? firstMatch(prefs.denyRules, { ...tool, action: 'read_file' }) : null);
    if (deny) return { decision: 'deny', reason: 'deny-rule', rule: deny.raw, tool };
    const ask = firstMatch(prefs.askRules, tool);
    if (ask) return { decision: 'ask', reason: 'ask-rule', rule: ask.raw, tool };
    let allow = firstMatch(prefs.allowRules, tool);
    if (!allow && tool.action === 'read_file') {
      allow = firstMatch(prefs.allowRules, { ...tool, action: 'write_file' });
    }
    if (allow) return { decision: 'allow', reason: 'allow-rule', rule: allow.raw, tool };
    if (tool.action === 'execute_url' || tool.action === 'download_url') {
      if (prefs.browserJsPolicy === 'deny') return { decision: 'deny', reason: 'browser-policy', rule: null, tool };
      if (prefs.browserJsPolicy === 'allow') return { decision: 'allow', reason: 'browser-policy', rule: null, tool };
    }
    const d = prefsDecision(tool);
    return { ...d, rule: null, tool };
  }

  function appendAudit(entry) {
    try {
      ensureDir(configDir);
      const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n';
      fs.appendFileSync(auditFile, line, { encoding: 'utf8', mode: 0o600 });
      // 只保留最近 300 行，避免文件无限膨胀
      const lines = fs.readFileSync(auditFile, 'utf8').split('\n').filter(Boolean);
      if (lines.length > 300) {
        atomicWrite(auditFile, lines.slice(-300).join('\n') + '\n');
      }
    } catch {}
  }

  function recentAudit(limit = 30) {
    try {
      const lines = fs.readFileSync(auditFile, 'utf8').split('\n').filter(Boolean);
      return lines.slice(-limit).reverse().map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch { return []; }
  }

  // ---------- 定制中心 ----------
  function walkDirs(root, maxDepth = 3) {
    const out = [];
    const walk = (dir, depth) => {
      if (depth > maxDepth) return;
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const ent of ents) {
        if (ent.name.startsWith('.')) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          out.push({ type: 'dir', name: ent.name, path: full });
          walk(full, depth + 1);
        } else {
          out.push({ type: 'file', name: ent.name, path: full });
        }
      }
    };
    walk(root, 0);
    return out;
  }

  function readFrontmatter(text) {
    const m = String(text || '').match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
    if (!m) return { meta: {}, body: String(text || '') };
    const meta = {};
    for (const line of m[1].split('\n')) {
      const hit = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
      if (hit) meta[hit[1]] = hit[2].replace(/^["']|["']$/g, '').trim();
    }
    return { meta, body: String(text || '').slice(m[0].length) };
  }

  function scanSkills(cwd) {
    const dirs = [
      ...skillsDirs,
      { dir: path.join(cwd, '.agents/skills'), scope: 'workspace' },
      { dir: path.join(cwd, '.gemini/skills'), scope: 'workspace' },
    ];
    const seen = new Set();
    const out = [];
    for (const { dir, scope } of dirs) {
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const ent of ents) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
        const base = path.join(dir, ent.name);
        const skillFile = ['SKILL.md', 'skill.md', 'README.md'].map((f) => path.join(base, f)).find((f) => fs.existsSync(f));
        if (!skillFile) continue;
        const key = `${scope}:${ent.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        let text = '';
        try { text = fs.readFileSync(skillFile, 'utf8'); } catch {}
        const { meta, body } = readFrontmatter(text);
        const desc = meta.description || (body.split('\n').find((l) => l.trim() && !l.trim().startsWith('#')) || '').trim();
        out.push({ name: meta.name || ent.name, description: desc.slice(0, 240), scope, path: skillFile, dir: base, size: text.length });
      }
    }
    return out;
  }

  function scanAgents(cwd) {
    const dirs = [...agentDirs, { dir: path.join(cwd, '.agents/agents'), scope: 'workspace' }];
    const seen = new Set();
    const out = [];
    for (const { dir, scope } of dirs) {
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const ent of ents) {
        if (!ent.isFile() || !/\.(md|markdown)$/i.test(ent.name)) continue;
        const full = path.join(dir, ent.name);
        let text = '';
        try { text = fs.readFileSync(full, 'utf8'); } catch {}
        const { meta, body } = readFrontmatter(text);
        const key = `${scope}:${ent.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          name: meta.name || ent.name.replace(/\.(md|markdown)$/i, ''),
          description: (meta.description || body.split('\n').find((l) => l.trim() && !l.trim().startsWith('#')) || '').slice(0, 240),
          scope,
          path: full,
          size: text.length,
        });
      }
    }
    return out;
  }

  function scanPlugins(cwd) {
    const dirs = [...pluginDirs, { dir: path.join(cwd, '.agents/plugins'), scope: 'workspace' }];
    const out = [];
    for (const { dir, scope } of dirs) {
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const ent of ents) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
        const full = path.join(dir, ent.name);
        const manifest = path.join(full, 'plugin.json');
        let meta = {};
        try { meta = JSON.parse(fs.readFileSync(manifest, 'utf8')); } catch {}
        out.push({ name: meta.name || ent.name, description: String(meta.description || '').slice(0, 240), scope, path: full, version: meta.version || '' });
      }
    }
    return out;
  }

  function scanRules(cwd) {
    const candidates = [
      { scope: 'global', label: '~/.gemini/AGENTS.md', path: path.join(home, '.gemini/AGENTS.md') },
      { scope: 'global', label: '~/.gemini/GEMINI.md', path: path.join(home, '.gemini/GEMINI.md') },
      { scope: 'global', label: '~/.gemini/config/rules', path: path.join(home, '.gemini/config/rules') },
      { scope: 'workspace', label: '.agents/rules', path: path.join(cwd, '.agents/rules') },
      { scope: 'workspace', label: 'AGENTS.md', path: path.join(cwd, 'AGENTS.md') },
      { scope: 'workspace', label: 'GEMINI.md', path: path.join(cwd, 'GEMINI.md') },
    ];
    const out = [];
    for (const c of candidates) {
      if (!fs.existsSync(c.path)) continue;
      const st = fs.statSync(c.path);
      if (st.isDirectory()) {
        for (const f of walkDirs(c.path, 1).filter((x) => x.type === 'file' && /\.(md|markdown|txt)$/i.test(x.name))) {
          out.push({ scope: c.scope, label: `${c.label}/${f.name}`, path: f.path, size: fs.statSync(f.path).size });
        }
      } else {
        out.push({ scope: c.scope, label: c.label, path: c.path, size: st.size });
      }
    }
    return out;
  }

  function redact(value, key = '') {
    if (Array.isArray(value)) return value.map((v) => redact(v, key));
    if (value && typeof value === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(value)) out[k] = redact(v, k);
      return out;
    }
    if (typeof value === 'string' && /(key|token|secret|password|authorization|cookie|credential)/i.test(key) && value) return '••••••';
    return value;
  }

  function readMcpServers(cwd) {
    const sources = [
      { scope: 'global', file: mcpFile, label: '~/.gemini/config/mcp_config.json' },
      { scope: 'global', file: path.join(home, '.gemini/settings.json'), label: '~/.gemini/settings.json' },
      { scope: 'workspace', file: path.join(cwd, '.agents/mcp_config.json'), label: '.agents/mcp_config.json' },
    ];
    const out = [];
    const seen = new Set();
    for (const src of sources) {
      const cfg = readJsonSafe(src.file, null);
      const servers = cfg?.mcpServers || cfg?.mcp?.servers || null;
      if (!servers || typeof servers !== 'object') continue;
      for (const [name, conf] of Object.entries(servers)) {
        const dedupeKey = `${src.scope}:${name}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        out.push({
          name,
          scope: src.scope,
          source: src.label,
          path: src.file,
          disabled: Boolean(conf?.disabled),
          transport: conf?.url ? 'http' : 'stdio',
          command: conf?.command || '',
          args: Array.isArray(conf?.args) ? conf.args : [],
          url: conf?.url || '',
          timeoutSeconds: conf?.timeoutSeconds || null,
          config: redact(conf),
        });
      }
    }
    return out;
  }

  function readCustomizations(cwd) {
    const safeCwd = cwd && fs.existsSync(cwd) ? cwd : defaultWorkspace;
    return {
      ok: true,
      cwd: safeCwd,
      skills: scanSkills(safeCwd),
      agents: scanAgents(safeCwd),
      plugins: scanPlugins(safeCwd),
      rules: scanRules(safeCwd),
      mcpServers: readMcpServers(safeCwd),
      prefs: getPrefs(),
      recentAudit: recentAudit(20),
    };
  }

  function mergePreservingSecrets(oldValue, nextValue) {
    if (!nextValue || typeof nextValue !== 'object' || Array.isArray(nextValue)) return nextValue;
    const out = { ...nextValue };
    if (oldValue && typeof oldValue === 'object' && !Array.isArray(oldValue)) {
      for (const [k, v] of Object.entries(oldValue)) {
        if (!(k in out)) {
          // 界面只拿到脱敏后的配置：未出现的键保留原值，避免把 token 等误删。
          out[k] = v;
        } else if (out[k] === '••••••' || out[k] === '••••••••') {
          out[k] = v;
        } else if (out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
          out[k] = mergePreservingSecrets(v, out[k]);
        }
      }
    }
    return out;
  }

  function updateMcpServer({ cwd, scope = 'global', name, config, remove = false, toggle = false }) {
    const serverName = String(name || '').trim();
    if (!serverName || !/^[A-Za-z0-9_.-]{1,80}$/.test(serverName)) throw new Error('MCP 名称不合法');
    const safeCwd = cwd && fs.existsSync(cwd) ? cwd : defaultWorkspace;
    const file = scope === 'workspace' ? path.join(safeCwd, '.agents/mcp_config.json') : mcpFile;
    const current = readJsonSafe(file, { mcpServers: {} });
    if (!current.mcpServers || typeof current.mcpServers !== 'object') current.mcpServers = {};
    if (remove) {
      delete current.mcpServers[serverName];
    } else if (toggle) {
      const existing = current.mcpServers[serverName];
      if (!existing || typeof existing !== 'object') throw new Error('MCP Server 不存在：' + serverName);
      existing.disabled = !existing.disabled;
    } else {
      if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('MCP 配置必须是 JSON 对象');
      const clean = { ...config };
      delete clean.name;
      const existing = current.mcpServers[serverName];
      current.mcpServers[serverName] = mergePreservingSecrets(existing, clean);
    }
    backupOnce(file);
    atomicWrite(file, JSON.stringify(current, null, 2));
    return { ok: true, file, name: serverName, remove: Boolean(remove), disabled: Boolean(current.mcpServers[serverName]?.disabled) };
  }

  function saveRuleFile({ cwd, file, content }) {
    const safeCwd = cwd && fs.existsSync(cwd) ? cwd : defaultWorkspace;
    const allowed = [
      path.join(home, '.gemini/AGENTS.md'),
      path.join(home, '.gemini/GEMINI.md'),
      path.join(safeCwd, 'AGENTS.md'),
      path.join(safeCwd, 'GEMINI.md'),
    ].map((p) => path.resolve(p));
    const allowedDirs = [
      path.join(home, '.gemini/config/rules'),
      path.join(safeCwd, '.agents/rules'),
    ].map((p) => path.resolve(p) + path.sep);
    const target = path.resolve(String(file || ''));
    const inAllowedDir = allowedDirs.some((d) => target.startsWith(d)) && /\.(md|markdown|txt)$/i.test(target);
    if (!allowed.includes(target) && !inAllowedDir) {
      throw new Error('只允许编辑全局/工作区规则文件（AGENTS.md、GEMINI.md 或 rules/*.md）');
    }
    const text = String(content ?? '');
    if (Buffer.byteLength(text, 'utf8') > 512 * 1024) throw new Error('规则文件超过 512KB');
    backupOnce(target);
    atomicWrite(target, text);
    return { ok: true, file: target, size: Buffer.byteLength(text, 'utf8') };
  }

  function saveCustomAgent({ cwd, scope = 'user', name, description = '', content = '' }) {
    const safeCwd = cwd && fs.existsSync(cwd) ? cwd : defaultWorkspace;
    const base = scope === 'workspace' ? path.join(safeCwd, '.agents/agents') : path.join(home, '.gemini/config/agents');
    const slug = String(name || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    if (!slug) throw new Error('自定义 Agent 名称不合法');
    ensureDir(base);
    const file = path.join(base, `${slug}.md`);
    const body = String(content || '').trim();
    const text = `---\nname: ${slug}\ndescription: ${String(description || '').replace(/\n/g, ' ').slice(0, 300)}\n---\n\n${body}\n`;
    backupOnce(file);
    atomicWrite(file, text);
    return { ok: true, file, name: slug };
  }

  function getSystemInfo() {
    return {
      prefs: getPrefs(),
      paths: { prefsFile, mcpFile, configDir, defaultWorkspace },
      recentAudit: recentAudit(10),
    };
  }

  return {
    getPrefs,
    savePrefs,
    evaluatePermission,
    appendAudit,
    recentAudit,
    readCustomizations,
    updateMcpServer,
    saveRuleFile,
    saveCustomAgent,
    getSystemInfo,
    normalizeToolCall,
    parseRule,
    // 便于测试
    _internal: { ruleMatches, normalizeToolCall, readFrontmatter, prefsDecision },
  };
}
