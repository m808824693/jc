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
import { getReadableDirective, getFinalAction, convertToJingcai, convertToJingcaiFull } from "../modules/signals/readable.ts";

const TITAN_LIST_EP = "https://m.titan007.com/ChangeDate.ashx";

// ===== 稀有度映射 =====
const RARITY = {
  SSS_VETO: { r: "SSR", name: "定盘星背离", acc: 82 },
  SSS_GLOBAL_DRIFT: { r: "SSR", name: "弱势崩塌", acc: 80 },
  A_UNDERDOG_QUAKE: { r: "R", name: "准冷门震荡", acc: 62 },
  A_DRAW_MAGNET: { r: "N", name: "低平赔·平局引力", acc: 36 },
  S5_AWAY_CATALYST: { r: "N", name: "客胜催化·博胆", acc: 66 },
  S23_BLOCKED: { r: "SSR", name: "上盘阻挡", acc: 80 },
  S22_BAIT: { r: "SR", name: "溢价诱多", acc: 71 },
  S23_WEAK: { r: "R", name: "位移弱版", acc: 67 },
  S_GOAL_BED: { r: "UR", name: "温床大球", acc: 98 },
  SSS_ELITE_SNIPER: { r: "UR", name: "精英提纯", acc: 93 },
  A_ELITE_BREAK: { r: "SR", name: "高水破格", acc: 78 },
  A_MACAU_FLOOR: { r: "SR", name: "澳定盘", acc: 77 },
  A_GLOBAL_FLOW: { r: "SSR", name: "共识流", acc: 81 },
  TRAP: { r: "N", name: "禁区拦截", acc: 0 },
  TRAP_BIG_SCORE: { r: "N", name: "大爆预警", acc: 0 },
};
const rk = (lv) => (RARITY[lv] ? { ...RARITY[lv], level: lv } : null);

function refereeV7(eu, ah) {
  const euStrong = eu.level === "SSS_VETO" || eu.level === "SSS_GLOBAL_DRIFT";
  if (euStrong) return { verdict: "ISLAND", judgment: "🔍 欧赔核心·" + (eu.level === "SSS_VETO" ? "定盘背离" : "弱势弃守"), action: "FLOW_BET", confidence: eu.level === "SSS_VETO" ? 82 : 80, detail: `欧赔看${eu.prediction}` };
  if (ah.level === "S23_BLOCKED") return { verdict: "ISLAND", judgment: "🎯 欧亚偏差·上盘价值", action: "FLOW_BET", confidence: 80, detail: `欧赔沉默时捕捉上盘（Δp=${ah.diff} 残差=${ah.residual}）` };
  if (ah.level === "S22_BAIT") return { verdict: "ISLAND", judgment: "🎯 欧亚偏差·溢价诱多", action: "FLOW_BET", confidence: 71, detail: `欧赔看弱却强挂门槛（avgH=${ah.avgH} 主水=${ah.homeW}）` };
  if (ah.level === "S23_WEAK") return { verdict: "WEAK", judgment: "⚡ 欧亚偏差·弱版", action: "WATCH", confidence: 67, detail: "hShift 位移版" };
  return { verdict: "IDLE", judgment: "观望", action: "NONE", confidence: 0, detail: "" };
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
    const eu = quantEuropeanSniperV4(cleanEu(r));
    const ou = quantFinalV12({ companies: r.ou?.companies ?? [] }, league, { forceElite: true });
    const ah = quantAsianDeviationV14({ companies: r.asian?.companies ?? [] }, cleanEu(r), league, r.asian?.matchTime, { forceElite: true });
    const ref = refereeV7(eu, ah);
    const topLevel = ref.verdict !== "IDLE"
      ? (eu.level === "SSS_VETO" ? "SSS_VETO" : eu.level === "SSS_GLOBAL_DRIFT" ? "SSS_GLOBAL_DRIFT" : ah.level === "S23_BLOCKED" ? "S23_BLOCKED" : ah.level === "S22_BAIT" ? "S22_BAIT" : ah.level === "S23_WEAK" ? "S23_WEAK" : null)
      : null;
    const finalAction = getFinalAction(eu, ah, ou);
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
      const action = `买${ah.prediction}（${side}）`;
      ahHuman.dir = action;
      ahHuman.note = ahHuman.note.replace(/买主队上盘/g, action).replace(/买客队下盘/g, action);
    }
    // 亚盘 AH → 竞彩 JC 指令（覆盖检查用竞彩官方让球盘 + 市场平局隐含概率防平）
    const jcGoal = jcOddsMap[x.no]?.goal_line ?? null;
    const drawProb = jcOddsMap[x.no]?.drawProb ?? null;
    const jcCmd = convertToJingcai(ah.prediction, ah.avgLine ?? null);
    const jcFull = convertToJingcaiFull(ah.prediction, ah.avgLine ?? null, jcGoal, drawProb);
    rows.push({
      jc_no: x.no, league, home: r.home, away: r.away, kickoff: r.kickoff ?? "",
      actual_date: actualDateOf(x.no, r.kickoff, date),
      finished: isFinished(r, now), score_h: r.score_h ?? null, score_a: r.score_a ?? null,
      ou: { level: ou.level, prediction: ou.prediction, rk: rk(ou.level), info: ou.info ?? "", avgFirstLine: ou.avgFirstLine ?? null, avgCurrLine: ou.avgCurrLine ?? null, human: humanOf(ou.level) },
      eu: { level: eu.level, prediction: eu.prediction, rk: rk(eu.level), info: eu.info ?? "", avgH: eu.avgH ?? null, hShift: eu.hShift ?? null, human: humanOf(eu.level) },
      ah: { level: ah.level, prediction: ah.prediction, rk: rk(ah.level), info: ah.info ?? "", avgLine: ah.avgLine ?? null, homeW: ah.homeW ?? null, diff: ah.diff ?? null, residual: ah.residual ?? null, human: ahHuman, jc: jcCmd, jcFull, jcGoal },
      ref,
      refHuman: topLevel && ["S23_BLOCKED", "S22_BAIT", "S23_WEAK"].includes(topLevel) ? ahHuman : humanOf(topLevel),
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
