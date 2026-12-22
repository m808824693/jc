/**
 * fetch-odds-flow-titan.mjs —— 赔率变化流水（titan007 版，替代 zgzcw）
 * ==================================================================
 * 背景：odds.zgzcw.com / m.zgzcw.com 对本机 IP 长期返回 HTTP 418（CloudWAF 拦截），
 *   zgzcw 版 `fetch-odds-flow.mjs` 已无法稳定抓取。改用 titan007 三个端点：
 *     · 欧赔   GET https://txt.titan007.com/1x2/{tid}.js            （含每家公司初盘/即时）
 *     · 亚盘   GET https://m.titan007.com/HandicapDataInterface.ashx?oddskind=0
 *     · 大小球 GET 同上 oddskind=1
 *   端点与 scripts/pipeline.ts 同源，今天 pipeline 每小时/每天跑都成功，可用性有保障。
 *
 * 输出仍写 data/odds-flow/{开赛日}/{竞彩编号}.json（与 zgzcw 版完全同 schema），
 *   因此前端「实时赔率变化」卡片、signals 的亚盘流水建模都不需要改动。
 *
 * 用法：
 *   tsx scripts/fetch-odds-flow-titan.mjs                # 今天 + 明天
 *   tsx scripts/fetch-odds-flow-titan.mjs --date 2026-12-22 --days 1
 *   tsx scripts/fetch-odds-flow-titan.mjs --quiet
 * 退出码：0 正常（含无比赛）；1 全部场次失败。
 */
import { mkdirSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { post, get } from '../modules/source/http.ts';
import { parseTitanList, parseTrendJs } from '../modules/source/titan.ts';
import { getHandicap } from '../modules/source/handicap.ts';
import { appendSnapshot } from '../modules/source/odds-flow.ts';
import { TITAN_TO_ZGW_CID } from '../modules/source/zgzcw.ts';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const QUIET = process.argv.includes('--quiet');
const LOCK = join('data', 'odds-flow', '.lock');
const STOP_AFTER_MS = 4 * 3600_000;

/** 竞彩 17 家公司（与 zgzcw 版一致，保证页面/信号口径不变） */
const ZGW_IDS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 22, 136];
const ZGW_NAME = {
  2: 'Bet365', 3: 'SBOBET', 4: '10BET', 5: '立博', 6: '明陞', 7: '澳门', 8: '沙巴', 9: '威廉希尔',
  10: '易胜博', 11: '韦德', 13: 'Interwetten', 14: '12BET', 15: '利记', 16: '盈禾', 17: '18BET',
  22: '平博', 136: '香港马会',
};

/** titan 欧赔公司名（归一化后）→ zgzcw 公司 id */
const EU_NAME_TO_ZGW = {
  bet365: 2, 立博: 5, 明陞: 6, 澳门: 7, 沙巴: 8, 威廉希尔: 9, 易胜博: 10, 伟德: 11, 韦德: 11,
  interwetten: 13, '12bet': 14, 利记: 15, 盈禾: 16, '18bet': 17, 平博: 22, 香港马会: 136, sbobet: 3,
};

/**
 * titan 亚盘/大小球 companyId → zgzcw 公司 id
 *   前 6 条与 ZGW_TO_TITAN_CID 一致（signals 只用这 6 家）；
 *   其余为展示扩展（titanCid 仍置 null，不参与信号计算）。
 */
const AH_CID_TO_ZGW = {
  8: 2, 47: 22, 1: 7, 31: 15, 48: 136, 9: 9,
  12: 10, 14: 11, 17: 6, 24: 14, 35: 16, 42: 17, 19: 13,
};

function log(...a) { if (!QUIET) console.log(...a); }
const norm = (s) => String(s || '').toLowerCase().replace(/[\s._-]/g, '');
const numOrNull = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

function addDays(date, n) {
  const d = new Date(`${date}T00:00:00+08:00`);
  const x = new Date(d.getTime() + n * 24 * 3600_000 + 8 * 3600_000);
  const p = (v) => String(v).padStart(2, '0');
  return `${x.getUTCFullYear()}-${p(x.getUTCMonth() + 1)}-${p(x.getUTCDate())}`;
}

function acquireLock() {
  mkdirSync(join('data', 'odds-flow'), { recursive: true });
  if (existsSync(LOCK)) {
    try {
      const age = Date.now() - Number(readFileSync(LOCK, 'utf8').trim() || 0);
      if (age < 4 * 60_000) return false;
    } catch { /* 坏锁忽略 */ }
    rmSync(LOCK, { force: true });
  }
  writeFileSync(LOCK, String(Date.now()));
  return true;
}
const releaseLock = () => rmSync(LOCK, { force: true });
/** process.exit 不触发 finally，退出前必须显式解锁 */
const finish = (code) => { releaseLock(); process.exit(code); };

/** 某天的 titan 列表（kind=2 = 竞彩） */
async function fetchDayList(date) {
  const body = new URLSearchParams({ date, kind: '2', type: '1' }).toString();
  const text = await post('https://m.titan007.com/ChangeDate.ashx', body, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15',
      Referer: 'https://m.titan007.com/',
      Origin: 'https://m.titan007.com',
      'X-Requested-With': 'XMLHttpRequest',
    },
    timeoutMs: 20_000,
  });
  return parseTitanList(text);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 列表请求带一次重试（titan 偶发限流/抖动） */
async function fetchDayListRetry(date) {
  try {
    return await fetchDayList(date);
  } catch (e) {
    await sleep(3000);
    return await fetchDayList(date);
  }
}

/** 主盘：优先 num===1，否则取第一条有效 detail */
function pickDetail(details) {
  if (!Array.isArray(details) || !details.length) return null;
  const valid = details.filter((d) => d && (d.homeOdds !== null || d.drawOdds !== null || d.awayOdds !== null));
  if (!valid.length) return null;
  return valid.find((d) => Number(d.num) === 1) ?? valid[0];
}

/** 单场：抓 trend + 亚盘 + 大小球 → 拼 ZgwMatch */
async function buildMatch(rec, date) {
  const tid = rec.id;
  const [trendRaw, ah, ou] = await Promise.all([
    get(`https://txt.titan007.com/1x2/${tid}.js`, {
      headers: { Referer: 'https://www.titan007.com/' },
      timeoutMs: 20_000,
    }),
    getHandicap(tid, { oddskind: 0, timeoutMs: 20_000 }),
    getHandicap(tid, { oddskind: 1, timeoutMs: 20_000 }),
  ]);
  const trend = parseTrendJs(trendRaw, { tid, matchNo: rec.jc_no }, { maxPoints: 0 });

  /** cid → quote */
  const quotes = new Map();
  const ensure = (cid) => {
    if (!quotes.has(cid)) {
      quotes.set(cid, {
        cid,
        name: ZGW_NAME[cid] ?? `c${cid}`,
        titanCid: null,
        eu: { first: { h: null, d: null, a: null }, now: { h: null, d: null, a: null } },
        ah: { first: { line: null, home: null, away: null }, now: { line: null, home: null, away: null } },
        ou: { first: { line: null, big: null, small: null }, now: { line: null, big: null, small: null } },
      });
    }
    return quotes.get(cid);
  };

  // 欧赔（titan 1x2）
  for (const c of trend.companies ?? []) {
    const cid = EU_NAME_TO_ZGW[norm(c.name)] ?? EU_NAME_TO_ZGW[norm(c.name_en)];
    if (!cid) continue;
    const q = ensure(cid);
    q.eu = {
      first: { h: numOrNull(c.init?.h), d: numOrNull(c.init?.d), a: numOrNull(c.init?.a) },
      now: { h: numOrNull(c.latest?.h), d: numOrNull(c.latest?.d), a: numOrNull(c.latest?.a) },
    };
  }
  // 亚盘（主让为正，titan 的 drawOdds 已是该口径）
  for (const c of ah.companies ?? []) {
    const cid = AH_CID_TO_ZGW[c.companyId];
    if (!cid) continue;
    const d = pickDetail(c.details);
    if (!d) continue;
    const q = ensure(cid);
    if (TITAN_TO_ZGW_CID[c.companyId] === cid) q.titanCid = c.companyId;
    q.ah = {
      first: { line: numOrNull(d.firstDrawOdds) ?? 0, home: numOrNull(d.firstHomeOdds), away: numOrNull(d.firstAwayOdds) },
      now: { line: numOrNull(d.drawOdds) ?? 0, home: numOrNull(d.homeOdds), away: numOrNull(d.awayOdds) },
    };
  }
  // 大小球（drawOdds = 线，homeOdds = 大球，awayOdds = 小球）
  for (const c of ou.companies ?? []) {
    const cid = AH_CID_TO_ZGW[c.companyId];
    if (!cid) continue;
    const d = pickDetail(c.details);
    if (!d) continue;
    const q = ensure(cid);
    q.ou = {
      first: { line: numOrNull(d.firstDrawOdds), big: numOrNull(d.firstHomeOdds), small: numOrNull(d.firstAwayOdds) },
      now: { line: numOrNull(d.drawOdds), big: numOrNull(d.homeOdds), small: numOrNull(d.awayOdds) },
    };
  }

  const m = trend.match ?? {};
  const kickoff = (() => {
    const k = String(m.kickoff_cn || rec.kickoff || '');
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(k)) return `${k}:00`;
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(k)) return k;
    const mmdd = k.match(/^(\d{2})-(\d{2}) (\d{2}:\d{2})$/);
    if (mmdd) return `${date.slice(0, 4)}-${mmdd[1]}-${mmdd[2]} ${mmdd[3]}:00`;
    return `${date} 00:00:00`;
  })();

  return {
    id: String(tid),
    jcNo: rec.jc_no,
    league: m.league ?? '',
    home: m.home ?? rec.home,
    away: m.away ?? rec.away,
    kickoff,
    kickoffTs: Math.floor(new Date(`${kickoff.replace(' ', 'T')}+08:00`).getTime() / 1000) || null,
    status: 0,
    homeGoal: null,
    guestGoal: null,
    companies: [...quotes.values()].filter(
      (q) => q.eu.now.h !== null || q.ah.now.line !== null || q.ou.now.line !== null
    ),
  };
}

const FROM = arg('--date', '');
const DAYS = Math.max(1, Number(arg('--days', '2')) || 1);
const today = (() => {
  const cn = new Date(Date.now() + 8 * 3600_000);
  const p = (v) => String(v).padStart(2, '0');
  return `${cn.getUTCFullYear()}-${p(cn.getUTCMonth() + 1)}-${p(cn.getUTCDate())}`;
})();
const base = FROM || today;

if (!acquireLock()) {
  log('上一轮抓取仍在进行，本轮跳过');
  finish(0);
}

try {
  const matches = [];
  let seen = 0;
  let skippedStarted = 0;
  for (let i = 0; i < DAYS; i++) {
    const date = addDays(base, i);
    let list = [];
    try {
      list = await fetchDayListRetry(date);
    } catch (e) {
      console.error(`[${new Date().toISOString()}] ${date}: titan 列表失败 ${e?.message ?? e}`);
      continue;
    }
    for (const rec of list) {
      if (!rec.jc_no) continue;
      seen++;
      // 开赛超过 4 小时不再累积（赛果已出，赔率无意义）
      const ko = rec.kickoff ? new Date(`${date.slice(0, 4)}-${rec.kickoff.replace(' ', 'T')}:00+08:00`) : null;
      if (ko && Number.isFinite(ko.getTime()) && Date.now() - ko.getTime() > STOP_AFTER_MS) {
        skippedStarted++;
        continue;
      }
      try {
        matches.push(await buildMatch(rec, date));
      } catch (e1) {
        await sleep(2000);
        try {
          matches.push(await buildMatch(rec, date));
        } catch (e2) {
          console.error(`[${new Date().toISOString()}] ${rec.jc_no}: 抓取失败 ${e2?.message ?? e2}（首次 ${e1?.message ?? e1}）`);
        }
      }
    }
  }

  if (!matches.length) {
    console.error(`[${new Date().toISOString()}] titan 竞彩场次 ${seen} 场，全部抓取失败或已开赛（跳过 ${skippedStarted}）`);
    finish(1);
  }

  const stat = appendSnapshot(matches);
  log(`titan 流水：场次 ${stat.matches}，新增变化点 ${stat.appended}，未变 ${stat.unchanged}`);
  finish(0);
} catch (e) {
  console.error('titan 流水抓取异常:', e?.message ?? e);
  finish(1);
}
