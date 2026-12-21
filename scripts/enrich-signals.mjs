/**
 * enrich-signals.mjs：线上 pipeline = 竞彩比赛（网易接口）+ titan 赔率信号
 * 主列表：temp/jc-map.json（竞彩销售日场次，含 match_no）
 * 对每场竞彩：跨日期（date-1/date/date+1）在 data/raw/ 匹配 titan 场次（队名+别名）→ 计算三盘信号
 * 输出 .data/pipeline-<date>.json（{meta, matches[]}，线上 daily 页只渲染竞彩场次）
 * 线下训练/回测仍用全量 data/raw（本脚本不删 raw）
 * 用法：tsx scripts/enrich-signals.mjs [date...]（缺省=全部有竞彩的日期）
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { post } from "../modules/source/http.ts";
import { parseTitanList } from "../modules/source/titan.ts";
import { getMatches } from "../modules/source/index.ts";
import { quantFinalV12, isEliteLeague } from "../modules/signals/ou-v6.ts";
import { quantEuropeanSniperV4, cleanEu } from "../modules/signals/eu/eu-v4.ts";
import { quantAsianDeviationV14 } from "../modules/signals/asian/ah-v14.ts";
import { quantAsianFinal } from "../modules/signals/asian/ah-final.ts";
import { quantAsianSniperV18 } from "../modules/signals/asian/ah-v18.ts";
import { findFlow, ahChangesForTitanCid, appendSnapshot } from "../modules/source/odds-flow.ts";
import { fetchZgzcwOdds, todayCn } from "../modules/source/zgzcw.ts";
import { getReadableDirective, getFinalAction, convertToJingcai, convertToJingcaiFull } from "../modules/signals/readable.ts";
import { detectStrongTeamTrap, gateSignal, tierOf } from "../modules/signals/referee.ts";
import { calculateFactorAlpha, factorCn } from "../modules/signals/factor.ts";

const TITAN_LIST_EP = "https://m.titan007.com/ChangeDate.ashx";

// ===== 稀有度映射 =====
const RARITY = {
  SSS_VETO: { r: "SSR", name: "定盘星背离", acc: 82 },
  SSS_GLOBAL_DRIFT: { r: "SSR", name: "弱势崩塌", acc: 80 },
  A_UNDERDOG_QUAKE: { r: "R", name: "准冷门震荡", acc: 62 },
  A_DRAW_MAGNET: { r: "N", name: "低平赔·平局引力", acc: 36 },
  S5_AWAY_CATALYST: { r: "N", name: "客胜催化·博胆", acc: 66 },
  // S23 实测（2026-08-13 全量 27 场）：主不败 78% ≈ 基线、赢盘仅 55.6%——80% 为 10 场小样本虚标，降级 SR
  S23_BLOCKED: { r: "SR", name: "上盘阻挡", acc: 78 },
  S22_BAIT: { r: "SR", name: "溢价诱多", acc: 71 },
  S23_WEAK: { r: "R", name: "位移弱版", acc: 67 },
  S_GOAL_BED: { r: "UR", name: "温床大球", acc: 98 },
  SSS_ELITE_SNIPER: { r: "UR", name: "精英提纯", acc: 93 },
  A_ELITE_BREAK: { r: "SR", name: "高水破格", acc: 78 },
  A_MACAU_FLOOR: { r: "SR", name: "澳定盘", acc: 77 },
  A_GLOBAL_FLOW: { r: "SSR", name: "共识流", acc: 81 },
  TRAP: { r: "N", name: "禁区拦截", acc: 0 },
  TRAP_BIG_SCORE: { r: "N", name: "大爆预警", acc: 0 },
  // 双轨猎手（v-final 生产信号，374 场回测定型）
  SSR_B365_SNIPER: { r: "SSR", name: "猎手核武", acc: 83 },
  SR_EU_FLOW: { r: "SR", name: "欧亚联动", acc: 81 },
  // V18 外科手术版（2026-08-13 验证）
  SSR_S16_PIVOT: { r: "SSR", name: "职业偷跑", acc: 89 },
  SR_S1_PURGE: { r: "SR", name: "升盘提纯", acc: 78 },
};
const rk = (lv) => (RARITY[lv] ? { ...RARITY[lv], level: lv } : null);

// 【V18 外科手术剔除】374 场验证命中率 <70% 的信号一律归档 IDLE（页面不显示、不参与任何裁定）
const SURGICAL_DROP = new Set([
  "S5_AWAY_CATALYST",   // 客胜催化 0/3 = 0%
  "A_UNDERDOG_QUAKE",   // 准冷门震荡 37.5%
  "A_DRAW_MAGNET",      // 平局引力 42.9%
  "S23_WEAK",           // 位移弱版 0/3 = 0%
]);
const dropLow = (sig) => (SURGICAL_DROP.has(sig.level) ? { ...sig, level: "IDLE", prediction: "观望", info: "", rk: null } : sig);

function refereeV8(eu, ah, ou, euTrap) {
  // ═══ Tier 1 · 核武（CORE）直接触发，忽略后续所有信号 ═══
  if (ah.level === "SSR_B365_SNIPER") return { verdict: "ISLAND", source: "CORE", tier: 1, judgment: "🛡️ 核武·365钉死", action: "FLOW_BET", confidence: 83, detail: `365 钉死+24h 降水 ${ah.waterDrop?.toFixed(2) ?? "?"} 压至 ${ah.currentWater?.toFixed(2) ?? "?"} 超压区` };
  if (ah.level === "SR_EU_FLOW") return { verdict: "ISLAND", source: "CORE", tier: 1, judgment: "🎯 核武·欧亚联动", action: "FLOW_BET", confidence: 81, detail: `欧赔主胜升 ${ah.euHShift?.toFixed(2) ?? "?"} + 亚盘滞后，概率坍塌博冷` };
  if (ah.level === "SSR_S16_PIVOT") return { verdict: "ISLAND", source: "CORE", tier: 1, judgment: "🎯 核武·职业偷跑", action: "FLOW_BET", confidence: 89, detail: `盘口钉死，平博主水降 ${ah.pinDrop?.toFixed(2) ?? "?"}（先行者背离）` };
  if (ah.level === "SR_S1_PURGE") return { verdict: "ISLAND", source: "CORE", tier: 1, judgment: "🛡️ 核武·升盘提纯", action: "FLOW_BET", confidence: 78, detail: `浅盘升盘+主水降至 ${ah.hW?.toFixed(2) ?? "?"}，真实升盘资金涌入` };
  if (ou.level === "S_GOAL_BED") return { verdict: "ISLAND", source: "CORE", tier: 1, judgment: "🟡 核武·温床大球", action: "FLOW_BET", confidence: 98, detail: `温床联赛+顺势升盘，大球必杀（${ou.info ?? ""}）` };
  if (ou.level === "SSS_ELITE_SNIPER") return { verdict: "ISLAND", source: "CORE", tier: 1, judgment: "🟡 核武·精英狙击", action: "FLOW_BET", confidence: 93, detail: `精英降盘狙击，买小（${ou.info ?? ""}）` };
  if (eu.level === "SSS_VETO") return { verdict: "ISLAND", source: "CORE", tier: 1, judgment: "🔍 核武·定盘背离", action: "FLOW_BET", confidence: 82, detail: `欧赔看${eu.prediction}（${eu.info ?? ""}）` };
  if (eu.level === "SSS_GLOBAL_DRIFT") return { verdict: "ISLAND", source: "CORE", tier: 1, judgment: "🔍 核武·弱势弃守", action: "FLOW_BET", confidence: 80, detail: `欧赔看${eu.prediction}（${eu.info ?? ""}）` };

  // ═══ 异常标记 · 强队受疑（V18：不再驳回，提示盘口脱离统计学常态，改 1X2 欧赔单独处理）═══
  if (euTrap?.trap) {
    return { verdict: "WEAK", source: "NONE", tier: 0, judgment: "⚠️ 场次异常·强队受疑", action: "WATCH", confidence: 0, detail: euTrap.reason + "（盘口脱离常态，停止亚盘/大小球联动，仅欧赔参考）" };
  }

  // ═══ Tier 2 · 低保（FALLBACK）兜底：仅保留 >70% 验证信号 ═══
  // S23 实测（2026-08-13 全量 27 场）：主不败 78% ≈ 基线、赢盘仅 55.6%——原 80% 为 10 场小样本虚标，按主不败口径定 78%
  if (ah.level === "S23_BLOCKED") return { verdict: "ISLAND", source: "FALLBACK", tier: 2, judgment: "🎯 兜底·上盘价值", action: "FLOW_BET", confidence: 78, detail: `欧赔沉默时捕捉上盘（Δp=${ah.diff} 残差=${ah.residual}；实测主不败78%赢盘56%，T2低保轻仓）` };
  if (ah.level === "S22_BAIT") return { verdict: "ISLAND", source: "FALLBACK", tier: 2, judgment: "🎯 兜底·溢价诱多", action: "FLOW_BET", confidence: 71, detail: `欧赔看弱却强挂门槛（avgH=${ah.avgH} 主水=${ah.homeW}）` };
  return { verdict: "IDLE", source: "NONE", tier: 0, judgment: "观望", action: "NONE", confidence: 0, detail: "" };
}

// ===== 实际开赛日 =====
// 竞彩番号「周X」= 竞彩开售日（销售日），实际开赛 = 番号周的次一自然日（X 当天晚 ~ X+1 凌晨）。
// 网易购买日 D 返回的场次含两组番号：前一天番号（D 当天凌晨开赛）、当天番号（D+1 凌晨开赛）。
// 因此按番号过滤：只保留「购买日星期」对应的番号场次（与 pipeline.ts 二次筛选一致），
// 跨日场次（前一天番号）归其自身购买日，不混入本日页面。
const WD_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const pad2 = (n) => String(n).padStart(2, '0');
function targetWeekdayOf(date) {
  return WD_CN[new Date(date + 'T12:00:00').getDay()];
}
function actualDateOf(jcNo, kickoff, buyDate) {
  // ① kickoff 日期（titan 返回北京时间 YYYY-MM-DD HH:mm）
  const km = String(kickoff || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (km) return `${km[1]}-${km[2]}-${km[3]}`;
  // ② 番号推断：开赛日星期 = 番号周 + 1；与购买日取最近（数据上恒为 0 或 1 天）
  const prefix = String(jcNo || '').slice(0, 2);
  const wi = WD_CN.indexOf(prefix);
  if (wi < 0) return buyDate;
  const d = new Date(buyDate + 'T12:00:00');
  const wdBuy = d.getDay();
  let diff = (wi + 1 - wdBuy + 7) % 7;
  if (diff > 3) diff -= 7;
  d.setDate(d.getDate() + diff);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

const isFinished = (m, now) => {
  if (m.score_h == null) return false;
  const t = m.kickoff ? new Date(m.kickoff.replace(" ", "T")).getTime() : NaN;
  if (!Number.isNaN(t)) return t + 120 * 60000 < now;
  return true;
};

// ===== 竞彩→titan 队名匹配 =====
const norm = (s) => String(s || "").replace(/\s+/g, "");
// 竞彩简称 → titan 全称片段（人工维护，增量补充）
const ALIAS = {
  "圣吉联合": "圣吉罗斯", "圣吉": "圣吉罗斯", "索列夫": "索非亚列夫斯基",
  "布拉迪斯": "布拉迪斯拉发", "格风暴": "格拉茨风暴", "布斯巴达": "布拉格斯巴达",
  "亚拉腊": "阿拉特亚美尼亚", "奥林匹亚": "奥林匹亚科斯", "帕梅拉斯": "帕尔梅拉斯",
  "普拉滕斯": "普拉腾斯", "科金博联": "科金博", "波特诺": "波特诺山丘",
  "巴黎圣曼": "巴黎圣日耳曼", "维拉": "阿斯顿维拉", "里独立": "门多萨独立",
  "弗鲁米嫩": "弗鲁米嫩塞", "长崎航海": "长崎成功丸", "鹿斯巴达": "鹿特丹斯巴达",
  "国际图尔": "图尔库国际", "摩雷伦斯": "摩里伦斯", "阿尔维卡": "艾华卡",
  "巴竞技": "巴拉纳竞技", "利勒斯特": "利勒斯特罗姆", "艾路卡": "艾华卡",
  "兹沃勒": "泽沃勒", "圣克拉拉": "圣塔克拉拉", "皇社": "皇家社会", "马竞技": "马德里竞技",
  "国米": "国际米兰", "AC米兰": "AC米兰", "尤文": "尤文图斯", "那不勒斯": "拿玻里",
};
function matchTitan(jcHome, jcAway, raws) {
  const jh = norm(ALIAS[jcHome] || jcHome);
  const ja = norm(ALIAS[jcAway] || jcAway);
  for (const raw of raws) {
    if (!raw) continue;
    for (const m of raw.matches) {
      if (m.error) continue;
      const h = norm(m.home), a = norm(m.away);
      // 双向包含（竞彩别名后 vs titan 名）
      if ((h.includes(jh) || jh.includes(h) || jh.startsWith(h.slice(0, 2))) && (a.includes(ja) || ja.includes(a) || ja.startsWith(a.slice(0, 2)))) return m;
      if ((h.includes(ja) || ja.includes(h) || ja.startsWith(h.slice(0, 2))) && (a.includes(jh) || jh.includes(a) || jh.startsWith(a.slice(0, 2)))) return m;
    }
  }
  return null;
}

/** 按番号反查 titan 竞彩 id（titan 竞彩列表 kind=2 每条带 jc_no）→ raw 按 id 找场次 */
async function resolveTitanIdMap(date) {
  const body = new URLSearchParams({ date, kind: "2", type: "1" }).toString();
  const text = await post(TITAN_LIST_EP, body, {
    headers: {
      "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15",
      Referer: "https://m.titan007.com/",
      Origin: "https://m.titan007.com",
      "X-Requested-With": "XMLHttpRequest",
    },
  });
  const list = parseTitanList(text);
  const map = new Map();
  for (const m of list) if (m.jc_no) map.set(m.jc_no, m);
  return map;
}

/** 番号 → tid → raw 场次（跨日期） */
function matchTitanByNo(jcNo, noToTid, raws) {
  const rec = noToTid.get(jcNo);
  if (!rec) return null;
  for (const raw of raws) {
    if (!raw) continue;
    const m = raw.matches.find((x) => x && !x.error && String(x.id) === String(rec.id));
    if (m) return m;
  }
  return null;
}

// ===== 亚盘 pre 数据源统一 =====
// 5 家公司（8/47/1/31/48）逐次流水 → 双轨猎手(365) / V18(365+平博) / V14(5 家同源)
// 数据源优先级：data/matches store → .train/titan → .train/titan-other
//              → zgzcw 5 分钟流水（当前主源，替代 vip.titan007.com）
const AH_PRE_CIDS = ["8", "47", "1", "31", "48"];

/** 流水缺失时兜底实时抓一次 zgzcw（一次请求拿全 17 家 × 全部场次） */
async function ensureFlow(ctx) {
  let f = findFlow(ctx);
  if (f) return f;
  try {
    const date = ctx?.date || todayCn();
    appendSnapshot(await fetchZgzcwOdds({ date }));
    f = findFlow(ctx);
  } catch { /* 在线失败忽略 */ }
  return f;
}

async function loadPre(tid, cid, allowOnline, ctx = null) {
  const storeAh = join("data", "matches", tid, "ah_raw.json");
  if (existsSync(storeAh)) {
    const raw = JSON.parse(readFileSync(storeAh, "utf8"));
    const p = raw.companies?.[cid]?.pre;
    if (p?.length) return p;
  }
  for (const root of [join(".train", "titan", tid), join(".train", "titan-other", tid)]) {
    const f = join(root, `${tid}_ah_${cid}.json`);
    if (existsSync(f)) {
      const p = JSON.parse(readFileSync(f, "utf8")).pre;
      if (p?.length) return p;
    }
  }
  if (ctx && (ctx.jcNo || (ctx.home && ctx.away))) {
    try {
      const flow = allowOnline ? await ensureFlow(ctx) : findFlow(ctx);
      const pre = flow ? ahChangesForTitanCid(flow, Number(cid)) : null;
      if (pre?.length) return pre;
    } catch { /* 流水读取失败忽略 */ }
  }
  return null;
}
/** pre 流水 → V14 companies（details 包装：first=pre 首条、临盘=pre 末条；modifyTime=0 跳过 180s 清洗，pre 天然赛前） */
function buildAhCompanies(preByCid) {
  const companies = [];
  for (const cid of AH_PRE_CIDS) {
    const pre = preByCid[cid];
    if (!pre?.length) continue;
    const first = pre[0], last = pre[pre.length - 1];
    if (last.line == null || last.home == null) continue;
    companies.push({
      companyId: Number(cid),
      details: [{
        num: 1,
        firstDrawOdds: first.line ?? last.line,
        drawOdds: last.line,
        firstHomeOdds: first.home ?? last.home,
        homeOdds: last.home,
        firstAwayOdds: first.away ?? last.away,
        awayOdds: last.away,
        modifyTime: 0,
        isStopLive: false,
      }],
    });
  }
  return companies;
}

// ===== 主流程：按竞彩销售日 =====
const jcMapPath = "temp/jc-map.json";
const JC_MAP = existsSync(jcMapPath) ? JSON.parse(readFileSync(jcMapPath, "utf8")) : {};
const dates = process.argv.slice(2).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x));
const allDates = dates.length ? dates : Object.keys(JC_MAP).sort();

const now = Date.now();
const rawCache = {};
function loadRaw(date) {
  if (!rawCache[date]) {
    const p = join("data/raw", `${date}.json`);
    rawCache[date] = existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
  }
  return rawCache[date];
}

let totalSig = 0, totalJc = 0;
for (const date of allDates) {
  const list0 = JC_MAP[date] ?? [];
  // 番号二次筛选：只保留购买日星期对应的番号（如购买日周三 → 仅「周三*」），跨日场次归其自身购买日
  const tw = targetWeekdayOf(date);
  const list = list0.filter((x) => String(x.no || '').startsWith(tw));
  const dropped = list0.length - list.length;
  if (!list.length) { console.log(`${date}(${tw}): 无「${tw}*」场次（跨日 ${dropped} 场），跳过`); continue; }
  if (dropped) console.log(`${date}(${tw}): 番号过滤剔除跨日场次 ${dropped} 场，保留「${tw}*」${list.length} 场`);
  // 竞彩官方让球盘（网易接口，用于 AH→JC 覆盖检查；历史日期若停售拿不到则跳过）
  const jcOddsMap = {};
  try {
    const jcList = await getMatches(date);
    for (const jm of jcList) {
      const hda = jm.odds.hda ?? null;
      let drawProb = null;
      if (hda && hda["平"] > 0 && hda["主胜"] > 0 && hda["客胜"] > 0) {
        const invH = 1 / hda["主胜"], invD = 1 / hda["平"], invA = 1 / hda["客胜"];
        drawProb = (invD / (invH + invD + invA)) * 100;
      }
      jcOddsMap[jm.match_no] = { goal_line: jm.odds.hhad?.goal_line ?? null, hda, drawProb };
    }
  } catch { /* 网易接口失败不影响主流程 */ }
  // 竞彩场次开赛跨 raw 日期：date-1（凌晨归前日）、date、date+1
  const prev = new Date(date); prev.setDate(prev.getDate() - 1);
  const next = new Date(date); next.setDate(next.getDate() + 1);
  const dPrev = prev.toISOString().slice(0, 10), dNext = next.toISOString().slice(0, 10);
  const raws = [loadRaw(dPrev), loadRaw(date), loadRaw(dNext)];
  const rows = [];
  let sigCnt = 0;
  // 按番号反查 titan 竞彩 id（主匹配；失败则退队名匹配）
  let noToTid = new Map();
  try {
    noToTid = await resolveTitanIdMap(date);
    if (!noToTid.size) console.log(`${date}: titan 竞彩列表为空，退队名匹配`);
  } catch (e) {
    console.log(`${date}: 番号反查失败（${e?.message ?? e}），退队名匹配`);
  }
  for (const x of list) {
    let r = matchTitanByNo(x.no, noToTid, raws);
    if (!r) r = matchTitan(x.home, x.away, raws);
    if (!r) {
      rows.push({ jc_no: x.no, league: x.league, home: x.home, away: x.away, kickoff: "", finished: false, score_h: null, score_a: null, noOdds: true, actual_date: actualDateOf(x.no, "", date) });
      continue;
    }
    const league = r.eu?.league ?? x.league;
    const eu = dropLow(quantEuropeanSniperV4(cleanEu(r)));
    const ou = quantFinalV12({ companies: r.ou?.companies ?? [] }, league, { forceElite: true });
    // ═══ 亚盘：统一 pre 数据源（2026-08-13 解封·无兜底）═══
    // 5 家公司（8/47/1/31/48）逐次流水 → 双轨猎手(365) / V18(365+平博) / V14(5 家，与双轨同源)
    // V14 无 pre（或有效公司<3）→ 直接 NONE「公司数不足」，不做任何即时接口回退
    let ahFinal = { level: "IDLE", prediction: "观望", info: "", line: null, waterDrop: 0, currentWater: 0, euHShift: null };
    let ahV18 = { level: "IDLE", prediction: "观望", info: "", line: null };
    let ahV14 = { level: "IDLE", prediction: "观望", info: "" };
    try {
      const tid = String(r.id);
      const preByCid = {};
      const flowCtx = {
        date: actualDateOf(x.no, r.kickoff, date),
        jcNo: r.jc_no || x.no,
        home: x.home || r.home,
        away: x.away || r.away,
      };
      for (const cid of AH_PRE_CIDS) preByCid[cid] = await loadPre(tid, cid, true, flowCtx);
      const b365Pre = preByCid["8"], pinPre = preByCid["47"];
      ahV14 = dropLow(quantAsianDeviationV14({ companies: buildAhCompanies(preByCid) }, cleanEu(r), league, null, { forceElite: true }));
      if (b365Pre?.length >= 5) {
        const euComps = cleanEu(r);
        const res = quantAsianFinal({ 8: { pre: b365Pre } }, euComps, league, { kickoff: r.kickoff });
        ahFinal = {
          level: res.level,
          prediction: res.level === "SSR_B365_SNIPER" ? "上盘" : res.level === "SR_EU_FLOW" ? "下盘" : "观望",
          info: res.info ?? "", line: b365Pre[b365Pre.length - 1]?.line ?? null,
          waterDrop: res.waterDrop, currentWater: res.currentWater, euHShift: res.euHShift,
        };
        // 【V18 外科手术版】S16 职业偷跑 / S1 升盘提纯（365+平博）
        const v18 = quantAsianSniperV18({ 8: { pre: b365Pre }, 47: { pre: pinPre } });
        if (v18.level !== "IDLE") {
          ahV18 = {
            level: v18.level,
            prediction: v18.prediction,
            info: v18.info ?? "", line: v18.line ?? null,
            pinDrop: v18.pinDrop, hW: v18.hW,
          };
        }
      }
    } catch { /* 亚盘数据源失败：保持 IDLE（无兜底） */ }
    // 亚盘优先级：双轨猎手(v-final) → V18 外科手术(S16/S1) → V14 兜底
    const ah = ahFinal.level !== "IDLE" ? ahFinal : ahV18.level !== "IDLE" ? ahV18 : ahV14;
    // 【分层门控 V18】强队受疑 → 异常标记（不再驳回）；三盘分层标注（Tier1 核武 / Tier2 兜底）
    const euTrap = detectStrongTeamTrap(eu);
    const ahGate = gateSignal(ah.level, euTrap, "ah");
    const euGate = gateSignal(eu.level, euTrap, "eu");
    const ouGate = gateSignal(ou.level, euTrap, "ou");
    const ref = refereeV8(eu, ah, ou, euTrap);
    // 亚盘 AH → 竞彩 JC 指令（覆盖检查用竞彩官方让球盘 + 市场平局隐含概率防平）
    const jcGoal = jcOddsMap[x.no]?.goal_line ?? null;
    const drawProb = jcOddsMap[x.no]?.drawProb ?? null;
    const jcCmd = convertToJingcai(ah.prediction, ah.avgLine ?? null);
    const jcFull = convertToJingcaiFull(ah.prediction, ah.avgLine ?? null, jcGoal, drawProb);
    // 禁区驳回：被驳回的维度不参与最终执行指令（finalAction），页面保留标签但标注驳回
    const gatedEu = euGate.source === "REJECTED" ? { ...eu, level: "IDLE" } : eu;
    const gatedAh = ahGate.source === "REJECTED" ? { ...ah, level: "IDLE" } : ah;
    const gatedOu = ouGate.source === "REJECTED" ? { ...ou, level: "IDLE" } : ou;
    const finalAction = getFinalAction(gatedEu, gatedAh, gatedOu);
    if (ref.verdict !== "IDLE") sigCnt++;
    const humanOf = (lv) => {
      const d = getReadableDirective("", lv);
      return { dir: d.dir, ball: d.ball, star: d.star, starStr: "★".repeat(d.star) + "☆".repeat(5 - d.star), note: d.note };
    };
    // 亚盘指令动态带上盘口：买上盘（主队-0.46胜）/ 买下盘（客队+0.46）
    const ahHuman = humanOf(ah.level);
    if (ah.prediction && ah.avgLine != null && ["S23_BLOCKED", "S22_BAIT", "S23_WEAK"].includes(ah.level)) {
      const fmtLine = String(Number(ah.avgLine).toFixed(2)).replace(/\.?0+$/, "");
      const side = ah.prediction === "上盘" ? `主队-${fmtLine}胜` : `客队+${fmtLine}`;
      // S23 实测主不败 78%（赢盘仅 56%）——执行改为「主队上盘·轻仓，防平」，盘口附在注解
      if (ah.level === "S23_BLOCKED") {
        ahHuman.dir = "主队上盘·轻仓，防平";
        ahHuman.note = ahHuman.note + `（盘口：${side}）`;
      } else {
        const action = `买${ah.prediction}（${side}）`;
        ahHuman.dir = action;
        ahHuman.note = ahHuman.note.replace(/买主队上盘/g, action).replace(/买客队下盘/g, action);
      }
    } else if (["SSR_B365_SNIPER", "SR_EU_FLOW", "SSR_S16_PIVOT", "SR_S1_PURGE"].includes(ah.level)) {
      ahHuman.dir = ah.prediction === "上盘" ? "买入主队（上盘）" : "博冷（客队）";
      // 【盘口指标】双轨/V18 带实际让球数：主让为正 → 上盘=主队-g胜 / 下盘=客队+g；客让为负 → 对称
      const g = ah.line ?? null;
      if (g != null && Number.isFinite(Number(g))) {
        const n = Number(g), abs = Math.abs(n);
        const txt = String(Math.round(abs * 100) / 100).replace(/\.?0+$/, "");
        const upSide = n > 0 ? `主队-${txt}胜` : n < 0 ? `主队+${txt}胜` : "主队胜";
        const dnSide = n > 0 ? `客队+${txt}` : n < 0 ? `客队-${txt}` : "客队胜";
        ahHuman.dir = ah.prediction === "上盘" ? `买入主队（上盘 · ${upSide}）` : `博冷（客队 · ${dnSide}）`;
      }
      ahHuman.note = ah.info;
    }
    const topLevel = ref.source === "CORE"
      ? (["SSR_B365_SNIPER", "SR_EU_FLOW", "SSR_S16_PIVOT", "SR_S1_PURGE"].includes(ah.level) ? ah.level : ou.level === "S_GOAL_BED" || ou.level === "SSS_ELITE_SNIPER" ? ou.level : eu.level === "SSS_VETO" || eu.level === "SSS_GLOBAL_DRIFT" ? eu.level : null)
      : ref.source === "FALLBACK"
        ? (ah.level === "S23_BLOCKED" || ah.level === "S22_BAIT" ? ah.level : null)
        : null;
    // 【V20 因子库打分】全量 825 场验证：≥60 主不败 87%（介入）· 30-60 观察 · <30 观望（55%≈基线）
    const alpha = calculateFactorAlpha({
      line: ah.avgLine ?? ah.line ?? ahV14.avgLine ?? null,
      homeW: ahV14.homeW ?? ah.homeW ?? null,
      diff: ahV14.diff ?? ah.diff ?? null,
      residual: ahV14.residual ?? ah.residual ?? null,
      hShift: ahV14.hShift ?? null,
    });
    alpha.factorNamesCn = (alpha.factors ?? []).filter((f) => f.hit).map((f) => factorCn(f.name)).join("+");
    // 【异常门控·强队受疑】referee WEAK（盘口脱离统计学常态）→ alpha 因子分作废，禁止介入/观察
    if (euTrap?.trap) {
      alpha.score = 0;
      alpha.decision = "观望";
      alpha.bias = null;
      alpha.kelly = 0;
      alpha.info = "场次异常·强队受疑（盘口脱离常态），因子分作废，禁止介入";
      alpha.factorNamesCn = "异常拦截";
    }
    // 胜平负欧赔 + 隐含胜率（titan 源，多公司均值；与竞彩源无关）
    const invSum = eu.avgH > 0 && eu.avgD > 0 && eu.avgA > 0 ? 1 / eu.avgH + 1 / eu.avgD + 1 / eu.avgA : 0;
    const pH = invSum ? (1 / eu.avgH) / invSum : null;
    const pD = invSum ? (1 / eu.avgD) / invSum : null;
    const pA = invSum ? (1 / eu.avgA) / invSum : null;
    // 裁判组行文案：亚盘类复用 ahHuman（带盘口），其余用 readable 字典
    const refHuman = topLevel && ["S23_BLOCKED", "S22_BAIT", "S23_WEAK", "SSR_B365_SNIPER", "SR_EU_FLOW", "SSR_S16_PIVOT", "SR_S1_PURGE"].includes(topLevel) ? ahHuman : humanOf(topLevel);
    // 【禁区优先】TRAP/TRAP_BIG_SCORE：覆盖球数，禁止输出任何"小球/≤N"（与"勿买小/严禁入场"矛盾）
    if (ou.level === "TRAP_BIG_SCORE" || ou.level === "TRAP") {
      refHuman.ball = ou.level === "TRAP_BIG_SCORE" ? "大爆预警·勿买小" : "禁区·勿入场";
      if (ou.info) refHuman.note = (refHuman.note ? refHuman.note + "；" : "") + ou.info;
    }
    rows.push({
      jc_no: x.no, league, home: r.home, away: r.away, kickoff: r.kickoff ?? "",
      actual_date: actualDateOf(x.no, r.kickoff, date),
      finished: isFinished(r, now), score_h: r.score_h ?? null, score_a: r.score_a ?? null,
      alpha,
      ou: { level: ou.level, prediction: ou.prediction, rk: rk(ou.level), info: ou.info ?? "", avgFirstLine: ou.avgFirstLine ?? null, avgCurrLine: ou.avgCurrLine ?? null, human: humanOf(ou.level), tier: ouGate.tier, source: ouGate.source, rejectReason: ouGate.reason ?? null },
      eu: { level: eu.level, prediction: eu.prediction, rk: rk(eu.level), info: eu.info ?? "", avgH: eu.avgH ?? null, avgD: eu.avgD ?? null, avgA: eu.avgA ?? null, hShift: eu.hShift ?? null, pH, pD, pA, human: humanOf(eu.level), tier: euGate.tier, source: euGate.source, rejectReason: euGate.reason ?? null },
      ah: { level: ah.level, prediction: ah.prediction, rk: rk(ah.level), info: ah.info ?? "", line: ah.line ?? null, avgLine: ah.avgLine ?? null, homeW: ah.homeW ?? null, diff: ah.diff ?? null, residual: ah.residual ?? null, waterDrop: ah.waterDrop ?? null, currentWater: ah.currentWater ?? null, euHShift: ah.euHShift ?? null, pinDrop: ah.pinDrop ?? null, human: ahHuman, jc: jcCmd, jcFull, jcGoal, tier: ahGate.tier, source: ahGate.source, rejectReason: ahGate.reason ?? null },
      ref,
      refHuman,
      finalAction,
      topRarity: rk(topLevel),
    });
  }
  // 按竞彩番号排序（周日001 < 周一001 < … < 周六999）；不用 localeCompare（中文按 Unicode 会错乱）
  const WD_ORDER = { 周日: 0, 周一: 1, 周二: 2, 周三: 3, 周四: 4, 周五: 5, 周六: 6 };
  const jcRank = (no) => {
    const m = String(no || "").match(/^(周[一二三四五六日])(\d+)$/);
    return m ? [WD_ORDER[m[1]] ?? 7, Number(m[2])] : [7, 0];
  };
  rows.sort((a, b) => {
    const [wa, na] = jcRank(a.jc_no), [wb, nb] = jcRank(b.jc_no);
    return wa - wb || na - nb;
  });
  writeFileSync(join(".data", `pipeline-${date}.json`), JSON.stringify({ meta: { model: "jc-triple-play", jcOnly: true, enrichedAt: new Date().toISOString() }, matches: rows }, null, 1));
  totalJc += rows.length; totalSig += sigCnt;
  const noOdds = rows.filter((m) => m.noOdds).length;
  console.log(`${date}: 竞彩 ${rows.length} 场（titan 匹配 ${rows.length - noOdds}，无赔率 ${noOdds}，信号 ${sigCnt}）`);
}
console.log(`\n完成：${allDates.length} 天 | 竞彩 ${totalJc} | 信号 ${totalSig}`);
