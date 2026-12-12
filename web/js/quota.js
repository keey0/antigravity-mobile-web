import { $, el, fmtTokens, getConfigOption, activeModelId, state } from "./state.js";

export function quotaTone(frac) {
  if (typeof frac !== "number" || Number.isNaN(frac)) return "";
  if (frac >= 0.5) return "tone-ok";
  if (frac >= 0.2) return "tone-warn";
  return "tone-err";
}

export function fmtPct(frac) {
  if (typeof frac !== "number" || Number.isNaN(frac)) return "—";
  return Math.max(0, Math.min(100, Math.round(frac * 100))) + "%";
}

export function fmtResetCountdown(iso) {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const diff = t - Date.now();
  if (diff <= 0) return "即将重置";
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return mins + "m 后";
  const hrs = Math.floor(mins / 60);
  const remM = mins % 60;
  if (hrs < 24) return hrs + "h" + (remM ? remM + "m" : "") + " 后";
  const days = Math.floor(hrs / 24);
  const remH = hrs % 24;
  return days + "d" + (remH ? remH + "h" : "") + " 后";
}

export function fmtResetLocal(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return "今天 " + hh + ":" + mm;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

function guessWindow(bucket) {
  const ts = Date.parse(bucket?.resetTime || "");
  // 5 小时窗口不可能隔天才重置；拿不准时沿用旧的 5h 归类。
  if (!Number.isFinite(ts)) return "5h";
  return ts - Date.now() > 6 * 3600 * 1000 ? "weekly" : "5h";
}

export function normalizePools(q) {
  if (!q || !q.ok) return { gemini: null, argon: null, thirdParty: null };

  const groups = Array.isArray(q.summary?.groups) ? q.summary.groups : [];
  const hasPrefix = (g, pfx) => (g?.buckets || []).some((b) => String(b?.bucketId || "").startsWith(pfx));
  const gGrp = groups.find((g) => hasPrefix(g, "gemini-") && !hasPrefix(g, "gemini-argon"))
    || groups.find((g) => /^gemini\s+models$/i.test(String(g?.displayName || "")))
    || null;
  const rawAGrp = groups.find((g) => hasPrefix(g, "gemini-argon"))
    || groups.find((g) => /argon/i.test(String(g?.displayName || "")))
    || null;
  const aGrp = rawAGrp && rawAGrp !== gGrp ? rawAGrp : null;
  const tGrp = groups.find((g) => hasPrefix(g, "3p-"))
    || groups.find((g) => /claude|gpt/i.test(String(g?.displayName || "")))
    || null;

  const pickWin = (grp, win) => (grp?.buckets || []).find((b) => b.window === win || String(b.bucketId || "").endsWith("-" + win)) || null;

  const models = Array.isArray(q.models) ? q.models : [];
  const gCand = models.filter((m) => m.family === "gemini" && typeof m.remainingFraction === "number");
  const gPri = gCand.find((m) => !m.isInternal) || gCand[0] || null;

  let g5 = q.pools?.gemini?.fiveHour || pickWin(gGrp, "5h") || null;
  let gw = q.pools?.gemini?.weekly || pickWin(gGrp, "weekly") || null;
  if (!g5 && !gw) {
    // 后端拿不到 summary（例如账号待验证）时，用模型 quotaInfo 兜底并按重置距离归窗。
    const fallback = q.pools?.gemini?.remainingFraction != null
      ? { remainingFraction: q.pools.gemini.remainingFraction, resetTime: q.pools.gemini.resetTime || null }
      : gPri ? { remainingFraction: gPri.remainingFraction, resetTime: gPri.resetTime || null } : null;
    if (fallback) {
      if (guessWindow(fallback) === "weekly") gw = fallback;
      else g5 = fallback;
    }
  }

  // 仅当服务端 summary.groups 仍返回独立 Argon 池（或完全无 summary.groups 时沿用桥接返回值）才渲染 Argon 独立池
  const aw = aGrp
    ? (pickWin(aGrp, "weekly") || aGrp?.buckets?.[0] || q.pools?.argon?.weekly || null)
    : (!groups.length ? (q.pools?.argon?.weekly || null) : null);

  const t5 = q.pools?.thirdParty?.fiveHour || pickWin(tGrp, "5h") || null;
  const tw = q.pools?.thirdParty?.weekly || pickWin(tGrp, "weekly") || null;

  return {
    gemini: (g5 || gw) ? {
      id: "gemini-1p",
      name: q.pools?.gemini?.name || gGrp?.displayName || "Gemini 1P 模型池",
      description: gGrp?.description || q.pools?.gemini?.description || "覆盖 Gemini 4 Neon / Argon / Carbon / Hydrogen / 3.8 Flash",
      remainingFraction: (g5 || gw).remainingFraction,
      resetTime: (g5 || gw).resetTime || null,
      fiveHour: g5 ? { remainingFraction: g5.remainingFraction, resetTime: g5.resetTime || null, estimated: Boolean(g5.estimated) } : null,
      weekly: gw ? { remainingFraction: gw.remainingFraction, resetTime: gw.resetTime || null, estimated: Boolean(gw.estimated) } : null,
    } : null,
    argon: aw ? {
      id: "gemini-argon",
      name: aGrp?.displayName || q.pools?.argon?.name || "Gemini 4 Argon 独立池",
      description: aGrp?.description || q.pools?.argon?.description || "",
      weekly: { remainingFraction: aw.remainingFraction, resetTime: aw.resetTime || null },
    } : null,
    thirdParty: (t5 || tw) ? {
      id: "third-party-3p",
      name: q.pools?.thirdParty?.name || tGrp?.displayName || "Claude & GPT 3P 模型池",
      description: tGrp?.description || q.pools?.thirdParty?.description || "",
      fiveHour: t5 ? { remainingFraction: t5.remainingFraction, resetTime: t5.resetTime || null, estimated: Boolean(t5.estimated) } : null,
      weekly: tw ? { remainingFraction: tw.remainingFraction, resetTime: tw.resetTime || null, estimated: Boolean(tw.estimated) } : null,
    } : null,
  };
}

export function formatQuotaSummaryChip(q) {
  if (!q || !q.ok) return "";
  const pools = normalizePools(q);
  const parts = [];
  const g5 = pools.gemini?.fiveHour?.remainingFraction;
  const gw = pools.gemini?.weekly?.remainingFraction;
  const t5 = pools.thirdParty?.fiveHour?.remainingFraction;
  const tw = pools.thirdParty?.weekly?.remainingFraction;
  if (typeof g5 === "number") {
    parts.push("G " + fmtPct(g5) + (typeof gw === "number" ? "/周" + fmtPct(gw) : ""));
  } else if (typeof gw === "number") {
    parts.push("G 周" + fmtPct(gw));
  }
  const tMin = [t5, tw].filter((x) => typeof x === "number").sort((a, b) => a - b)[0];
  if (typeof tMin === "number") parts.push("3P " + fmtPct(tMin));
  return parts.join(" · ");
}

export function findQuotaForModel(acpModelId) {
  const q = state.quota;
  if (!q || !q.ok) return null;
  const models = Array.isArray(q.models) ? q.models : [];
  const id = String(acpModelId || "").toLowerCase();
  if (!id) return null;

  const pools = normalizePools(q);
  const isArgon = Boolean(pools.argon?.weekly) && id.includes("argon");
  const fam = id.includes("claude") ? "claude"
    : id.includes("gpt") ? "gpt"
    : (id.includes("gemini") || id.includes("orchestrator")) ? "gemini"
    : "other";
  const poolName = isArgon ? "Argon 周池" : (fam === "claude" || fam === "gpt") ? "3P 池" : fam === "gemini" ? "Gemini 1P" : "";

  const exact = models.find((m) => String(m.id || "").toLowerCase() === id);
  if (exact && exact.remainingFraction != null) return { ...exact, poolName };

  const base = id.replace(/-(low|medium|high|xhigh)$/, "");
  const pref = models.find((m) => {
    const mid = String(m.id || "").toLowerCase();
    return (mid === base || mid.startsWith(base + "-") || base.startsWith(mid)) && m.remainingFraction != null;
  });
  if (pref) return { ...pref, poolName };

  if (isArgon && pools.argon?.weekly) {
    return {
      remainingFraction: pools.argon.weekly.remainingFraction,
      resetTime: pools.argon.weekly.resetTime,
      maxTokens: 1048576,
      supportsThinking: true,
      supportsImages: true,
      isPool: true,
      poolName: "Argon 周池",
    };
  }

  if ((fam === "claude" || fam === "gpt") && pools.thirdParty) {
    const f5 = pools.thirdParty.fiveHour;
    const fw = pools.thirdParty.weekly;
    const minFrac = [f5?.remainingFraction, fw?.remainingFraction]
      .filter((x) => typeof x === "number")
      .sort((a, b) => a - b)[0];
    const refBucket = (f5 && (minFrac === undefined || f5.remainingFraction <= (fw?.remainingFraction ?? 1))) ? f5 : (fw || f5);
    if (refBucket) {
      return {
        remainingFraction: refBucket.remainingFraction,
        resetTime: refBucket.resetTime,
        maxTokens: fam === "gpt" ? 131072 : 1000000,
        supportsThinking: true,
        supportsImages: fam === "claude",
        isPool: true,
        poolName: "3P 池",
      };
    }
  }

  if (fam === "gemini" && pools.gemini) {
    const g5 = pools.gemini.fiveHour;
    const gw = pools.gemini.weekly;
    const refBucket = (g5 && (!gw || g5.remainingFraction <= gw.remainingFraction)) ? g5 : (gw || g5 || pools.gemini);
    return {
      remainingFraction: refBucket.remainingFraction,
      resetTime: refBucket.resetTime,
      maxTokens: 1048576,
      supportsThinking: true,
      supportsImages: true,
      isPool: true,
      poolName: "Gemini 1P",
    };
  }

  const fallback = models.find((m) => m.family === fam && !m.isInternal && m.remainingFraction != null)
    || models.find((m) => m.family === fam && m.remainingFraction != null);
  return fallback ? { ...fallback, poolName } : null;
}

export function activeMaxTokens() {
  const qHit = findQuotaForModel(activeModelId());
  if (qHit && qHit.maxTokens) return qHit.maxTokens;
  if (state.usage && state.usage.size) return state.usage.size;
  return 1048576;
}

export function renderConsoleQuota(hooks = {}) {
  const box = $("consolePaneQuota");
  if (!box) return;
  box.innerHTML = "";
  const q = state.quota;
  if (!q) {
    box.appendChild(el("div", "c-card", "正在从 Google Cloud Code 拉取最新账号与配额…"));
    return;
  }
  const validation = q.validation || null;
  const quotaIssue = q.issues?.summary || q.issues?.quota || null;
  if (validation?.required) {
    const warn = el("div", "c-warn-box");
    warn.appendChild(el("div", null, "Google 配额接口要求先完成账号验证（VALIDATION_REQUIRED）。对话不受影响；官方 5 小时 / 每周分项暂时读不到，当前显示的是模型额度推算值。重启桥接不会解决这个问题。"));
    if (validation.url) {
      const verifyBtn = el("button", "c-inline-action", "去验证 Google 账号");
      verifyBtn.type = "button";
      verifyBtn.addEventListener("click", () => window.open(validation.url, "_blank", "noopener"));
      warn.appendChild(verifyBtn);
      warn.appendChild(el("div", "c-sub", "验证页若出现「使用您的手机自拍」，优先选它：不需要扫码、短信或插件。"));
    } else if (quotaIssue?.message) {
      warn.appendChild(el("div", "c-sub", quotaIssue.message));
    }
    box.appendChild(warn);
  } else if (q.degraded) {
    const status = quotaIssue?.endpointStatus ? "（HTTP " + quotaIssue.endpointStatus + "）" : "";
    box.appendChild(el("div", "c-warn-box", `Google 配额分项接口暂时不可用${status}；当前展示模型级额度，重启桥接不会修复上游问题。`));
  } else if (q.warning || (!q.ok && q.error)) {
    box.appendChild(el("div", "c-warn-box", q.warning || q.error));
  }

  // 1. Account & Tier
  const accSec = el("section", "c-section");
  const accHead = el("div", "c-section-head");
  accHead.appendChild(el("span", null, "Google 账号与订阅"));
  if (q.fetchedAt) accHead.appendChild(el("span", "tnum", "更新于 " + fmtResetLocal(q.fetchedAt)));
  accSec.appendChild(accHead);

  const accCard = el("div", "c-card");
  const accRow = el("div", "c-account-row");
  const accLeft = el("div");
  accLeft.appendChild(el("div", "c-email", q.account?.email || "未登录"));
  const expStr = q.account?.expiry ? ` · 凭据有效至 ${fmtResetLocal(q.account.expiry)}` : "";
  accLeft.appendChild(el("div", "c-sub", `方式：${q.account?.authMethod || "oauth"}${q.tier?.project ? " · 项目：" + q.tier.project : ""}${expStr}`));
  accRow.appendChild(accLeft);
  const tierLabel = q.tier?.name || q.tier?.id || "Antigravity";
  accRow.appendChild(el("span", "c-tier-pill" + (q.tier?.isPaid ? " paid" : ""), tierLabel + (q.tier && !q.tier.isPaid ? " · Free" : "")));
  accCard.appendChild(accRow);

  if (q.tier?.credits != null) {
    const fmtCredits = (cr) => {
      if (Array.isArray(cr)) {
        return cr.map((c) => {
          const name = c?.creditType === "GOOGLE_ONE_AI" ? "Google One AI" : (c?.creditType || "Credits");
          if (c?.creditAmount != null) return `${name} ${c.creditAmount}`;
          if (c?.minimumCreditAmountForUsage != null) return `${name}（最低可用门槛 ${c.minimumCreditAmountForUsage}）`;
          return name;
        }).join(" · ");
      }
      return typeof cr === "string" ? cr : JSON.stringify(cr);
    };
    const crTxt = fmtCredits(q.tier.credits);
    if (crTxt) accCard.appendChild(el("div", "c-sub", "AI 积分 (Credits)：" + crTxt));
  }
  if (q.tier?.upgradeText) {
    const up = el("div", "c-upgrade-note");
    up.textContent = q.tier.upgradeText + " ";
    if (q.tier.upgradeUri) {
      const a = el("a", null, "升级方案");
      a.href = q.tier.upgradeUri;
      a.target = "_blank";
      a.rel = "noreferrer";
      up.appendChild(a);
    }
    accCard.appendChild(up);
  }
  accSec.appendChild(accCard);
  box.appendChild(accSec);
  if (!q.ok) return;

  // 2. Multi-Pool Quota Overview (Gemini 1P 5h/Weekly + optional Argon Weekly + 3P 5h/Weekly)
  const pools = normalizePools(q);
  const poolSec = el("section", "c-section");
  poolSec.appendChild(el("div", "c-section-head", "配额池总览（5 小时周期 & 每周总限额）"));

  if (pools.gemini) {
    const gCard = el("div", "c-card is-pool");
    const gHead = el("div", "c-pool-head");
    gHead.appendChild(el("div", "c-bucket-name", "Gemini 1P 模型池"));
    gHead.appendChild(el("span", "c-pool-tag", "1P 共享池"));
    gCard.appendChild(gHead);
    gCard.appendChild(el("div", "c-sub", pools.gemini.description || "覆盖 Gemini 4 Neon / Argon / Carbon / Hydrogen / Gemini 3.8 Flash"));
    const list = el("div", "c-bucket-list");
    if (pools.gemini.fiveHour) {
      list.appendChild(buildPoolBucketRow("5 小时滚动限额", "5h", pools.gemini.fiveHour.remainingFraction, pools.gemini.fiveHour.resetTime, false));
    }
    if (pools.gemini.weekly) {
      list.appendChild(buildPoolBucketRow("每周总限额", "Weekly", pools.gemini.weekly.remainingFraction, pools.gemini.weekly.resetTime, true));
    } else {
      const warnNote = el("div", "c-warn-box", validation?.required
        ? "Google 尚未返回 Gemini 周额度分项，需先完成账号验证。"
        : "Google 暂未返回 Gemini 周额度字段。");
      warnNote.style.marginTop = "4px";
      warnNote.style.marginBottom = "0";
      list.appendChild(warnNote);
      if (validation?.url) {
        const verifyBtn = el("button", "c-inline-action", "去验证 Google 账号");
        verifyBtn.type = "button";
        verifyBtn.addEventListener("click", () => window.open(validation.url, "_blank", "noopener"));
        list.appendChild(verifyBtn);
      }
    }
    if (!pools.gemini.fiveHour) {
      const fiveNote = el("div", "c-sub", validation?.required
        ? (pools.gemini.weekly?.estimated
          ? "5 小时额度暂不可读；上方周额度由模型 quotaInfo 推算，完成 Google 账号验证后恢复官方分项。"
          : "5 小时额度暂不可读：完成 Google 账号验证后自动恢复。")
        : "5 小时额度暂不可读。");
      fiveNote.style.marginTop = "6px";
      list.appendChild(fiveNote);
    } else if (pools.gemini.weekly?.estimated) {
      const estNote = el("div", "c-sub", "周额度由模型 quotaInfo 推算，完成账号验证后可读取官方分项。");
      estNote.style.marginTop = "6px";
      list.appendChild(estNote);
    }
    gCard.appendChild(list);
    poolSec.appendChild(gCard);
  }

  if (pools.argon) {
    const aCard = el("div", "c-card is-pool pool-argon");
    const aHead = el("div", "c-pool-head");
    aHead.appendChild(el("div", "c-bucket-name", pools.argon.name || "Gemini 4 Argon 独立池"));
    aHead.appendChild(el("span", "c-pool-tag", "Argon 独立"));
    aCard.appendChild(aHead);
    if (pools.argon.description) aCard.appendChild(el("div", "c-sub", pools.argon.description));
    const list = el("div", "c-bucket-list");
    list.appendChild(buildPoolBucketRow("每周独立限额", "Weekly", pools.argon.weekly.remainingFraction, pools.argon.weekly.resetTime, true));
    aCard.appendChild(list);
    poolSec.appendChild(aCard);
  }

  if (pools.thirdParty) {
    const tCard = el("div", "c-card is-pool pool-3p");
    const tHead = el("div", "c-pool-head");
    tHead.appendChild(el("div", "c-bucket-name", pools.thirdParty.name || "Claude & GPT 3P 模型池"));
    tHead.appendChild(el("span", "c-pool-tag", "3P 共享池"));
    tCard.appendChild(tHead);
    if (pools.thirdParty.description) tCard.appendChild(el("div", "c-sub", pools.thirdParty.description));
    const list = el("div", "c-bucket-list");
    if (pools.thirdParty.fiveHour) {
      list.appendChild(buildPoolBucketRow("5 小时滚动限额", "5h", pools.thirdParty.fiveHour.remainingFraction, pools.thirdParty.fiveHour.resetTime, false));
    }
    if (pools.thirdParty.weekly) {
      list.appendChild(buildPoolBucketRow("每周总限额", "Weekly", pools.thirdParty.weekly.remainingFraction, pools.thirdParty.weekly.resetTime, true));
    }
    if (pools.thirdParty.fiveHour?.estimated || pools.thirdParty.weekly?.estimated) {
      const estNote = el("div", "c-sub", "该池数据由模型 quotaInfo 推算，完成账号验证后可读取官方分项。");
      estNote.style.marginTop = "6px";
      list.appendChild(estNote);
    }
    tCard.appendChild(list);
    poolSec.appendChild(tCard);
  }

  if (q.summary?.description) {
    const note = el("div", "c-sub", q.summary.description);
    note.style.marginTop = "6px";
    poolSec.appendChild(note);
  }
  box.appendChild(poolSec);

  // 3. Current Session Context Usage
  const maxTok = activeMaxTokens();
  const usedTok = state.usage?.used || 0;
  const ctxSec = el("section", "c-section");
  const ctxHead = el("div", "c-section-head");
  ctxHead.appendChild(el("span", null, "当前会话上下文用量"));
  ctxHead.appendChild(el("span", "tnum", `${fmtTokens(usedTok)} / ${fmtTokens(maxTok)}`));
  ctxSec.appendChild(ctxHead);
  const ctxCard = el("div", "c-card");
  const ctxFrac = maxTok > 0 ? Math.max(0, 1 - usedTok / maxTok) : 1;
  const ctxBar = el("div", "qbar");
  const ctxFill = el("span", "tone-accent");
  ctxFill.style.width = Math.min(100, Math.round((usedTok / Math.max(1, maxTok)) * 100)) + "%";
  ctxBar.appendChild(ctxFill);
  ctxCard.appendChild(ctxBar);
  const ctxSub = el("div", "c-sub tnum", `剩余可用空间约 ${fmtPct(ctxFrac)} · 对话过长时可点击压缩上下文`);
  ctxCard.appendChild(ctxSub);
  if (typeof hooks.onCompact === "function" && state.messages.length > 0 && !state.busy) {
    const cBtn = el("button", "c-inline-action", "立即压缩当前会话上下文 (/compact)");
    cBtn.type = "button";
    cBtn.addEventListener("click", hooks.onCompact);
    ctxCard.appendChild(cBtn);
  }
  ctxSec.appendChild(ctxCard);
  box.appendChild(ctxSec);

  // 4. Read-only Quota Breakdown by Model
  const mOpt = getConfigOption("model");
  const acpModels = mOpt?.options || [];
  if (acpModels.length) {
    const modSec = el("section", "c-section");
    const modHead = el("div", "c-section-head");
    modHead.appendChild(el("span", null, "各模型配额明细"));
    modHead.appendChild(el("span", "tnum", acpModels.length + " 个"));
    modSec.appendChild(modHead);

    const curModelVal = mOpt?.currentValue || "";
    acpModels.forEach((opt) => {
      const qInfo = findQuotaForModel(opt.value);
      const row = el("div", "c-model-row" + (opt.value === curModelVal ? " active" : ""));
      const info = el("div", "c-model-info");
      info.appendChild(el("div", "c-model-title", opt.name));
      const subParts = [];
      if (qInfo?.poolName) subParts.push(qInfo.poolName);
      if (qInfo?.maxTokens) subParts.push("上下文 " + fmtTokens(qInfo.maxTokens));
      if (qInfo?.resetTime) subParts.push("重置 " + fmtResetLocal(qInfo.resetTime));
      info.appendChild(el("div", "c-model-sub tnum", subParts.join(" · ") || opt.value));
      row.appendChild(info);

      const stat = el("div", "c-model-stat");
      const frac = qInfo ? qInfo.remainingFraction : null;
      stat.appendChild(el("div", "model-q-pct tnum " + quotaTone(frac), fmtPct(frac)));
      if (typeof frac === "number") {
        const bar = el("div", "model-q-bar");
        const fill = el("span", quotaTone(frac));
        fill.style.width = Math.max(0, Math.min(100, Math.round(frac * 100))) + "%";
        bar.appendChild(fill);
        stat.appendChild(bar);
      }
      row.appendChild(stat);
      modSec.appendChild(row);
    });
    box.appendChild(modSec);
  }
}

function buildPoolBucketRow(label, badgeText, frac, resetIso, isWeekly = false) {
  const row = el("div");
  const bHead = el("div", "c-bucket-head");
  const titleRow = el("span", "c-bucket-title-row");
  titleRow.appendChild(el("span", "c-bucket-meta", label));
  if (badgeText) titleRow.appendChild(el("span", "c-win-chip" + (isWeekly ? " weekly" : ""), badgeText));
  bHead.appendChild(titleRow);

  const right = el("span", "c-bucket-meta tnum");
  const resetTxt = resetIso ? `${fmtResetLocal(resetIso)} (${fmtResetCountdown(resetIso)})` : "";
  right.textContent = resetTxt ? resetTxt + " " : "";
  right.appendChild(el("span", "c-bucket-pct " + quotaTone(frac), fmtPct(frac)));
  bHead.appendChild(right);

  const bar = el("div", "qbar");
  const fill = el("span", quotaTone(frac));
  fill.style.width = (typeof frac === "number" ? Math.max(0, Math.min(100, Math.round(frac * 100))) : 0) + "%";
  bar.appendChild(fill);
  row.appendChild(bHead);
  row.appendChild(bar);
  return row;
}
