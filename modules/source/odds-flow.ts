/**
 * odds-flow.ts —— 赔率变化流水仓库（zgzcw 快照累积）
 * ==================================================================
 * zgzcw 的 oyzs 接口只给「初盘 + 即时」两档，没有逐次历史。
 * 因此由 `scripts/fetch-odds-flow.mjs` 每 5 分钟轮询一次，把「即时」值按时间追加，
 * 与上一点完全相同则丢弃 → 天然得到一条「只在赔率真的动了才记一笔」的变化流水，
 * 等价于原 vip.titan007.com 的逐次变化表，且覆盖全部 17 家公司。
 *
 * 落盘（已被 .gitignore 忽略，不进仓库）：
 *   data/odds-flow/{date}/{jcNo}.json
 *     { date, jcNo, matchId, league, home, away, kickoff, createdAt, updatedAt,
 *       companies: { "<zgzcwCid>": { name, titanCid, first:{eu,ah,ou}, points:[{t,eu,ah,ou}] } } }
 *
 * 消费：
 *   loadFlow(date, jcNo)              → 单场流水
 *   listFlows(date)                   → 某日全部流水
 *   collectFlows()                    → 全部日期全部流水
 *   flowToAhChanges(points)           → 亚盘流水（AhChange[]，供 signals 直接吃）
 *   findFlow({ date, jcNo, home, away }) → 按竞彩编号（优先）/队名匹配
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ZgwMatch, ZgwEu, ZgwAh, ZgwOu } from './zgzcw.js';
import { lineToText, type AhChange } from './handicap-detail.js';

const FLOW_ROOT = join('data', 'odds-flow');
/** 每家公司最多保留的变化点（一天满打满算 288 个，留 500 足够） */
const MAX_POINTS = 500;

export interface FlowPoint {
  /** 抓取时刻（ISO，带 +08:00） */
  t: string;
  eu: ZgwEu | null;
  ah: ZgwAh | null;
  ou: ZgwOu | null;
}

export interface FlowCompany {
  name: string;
  titanCid: number | null;
  /** 初盘（源站会修正，随抓取刷新） */
  first: { eu: ZgwEu | null; ah: ZgwAh | null; ou: ZgwOu | null };
  /** 变化点（首点=抓取时的即时值，之后每次真实变化追加一点） */
  points: FlowPoint[];
}

export interface MatchFlow {
  date: string;
  jcNo: string;
  matchId: string;
  league: string;
  home: string;
  away: string;
  kickoff: string;
  createdAt: string;
  updatedAt: string;
  companies: Record<string, FlowCompany>;
}

export const flowDir = (date: string) => join(FLOW_ROOT, date);
export const flowFile = (date: string, jcNo: string) => join(flowDir(date), `${sanitize(jcNo)}.json`);

function sanitize(s: string): string {
  return String(s || '').replace(/[\\/:*?"<>|]/g, '_').trim() || 'unknown';
}

/** 北京时间 ISO（带 +08:00），便于人读与对账 */
function cnIso(d: Date = new Date()): string {
  const cn = new Date(d.getTime() + 8 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `${cn.getUTCFullYear()}-${p(cn.getUTCMonth() + 1)}-${p(cn.getUTCDate())}` +
    `T${p(cn.getUTCHours())}:${p(cn.getUTCMinutes())}:${p(cn.getUTCSeconds())}+08:00`
  );
}

/** 稳定序列化（字段顺序固定，用于判断「有没有真的变」） */
function sig(q: { eu: ZgwEu | null; ah: ZgwAh | null; ou: ZgwOu | null }): string {
  const f = (v: unknown) => (v === null || v === undefined ? '-' : String(v));
  return [
    f(q.eu?.h), f(q.eu?.d), f(q.eu?.a),
    f(q.ah?.line), f(q.ah?.home), f(q.ah?.away),
    f(q.ou?.line), f(q.ou?.big), f(q.ou?.small),
  ].join('|');
}

function readFlow(date: string, jcNo: string): MatchFlow | null {
  const f = flowFile(date, jcNo);
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, 'utf8')) as MatchFlow;
  } catch {
    return null;
  }
}

export function loadFlow(date: string, jcNo: string): MatchFlow | null {
  return readFlow(date, jcNo);
}

/** 某日全部流水（文件名即竞彩编号） */
export function listFlows(date: string): MatchFlow[] {
  const dir = flowDir(date);
  if (!existsSync(dir)) return [];
  const out: MatchFlow[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      out.push(JSON.parse(readFileSync(join(dir, name), 'utf8')) as MatchFlow);
    } catch {
      /* 坏文件跳过 */
    }
  }
  return out;
}

/** 全部日期（升序） */
export function listFlowDates(): string[] {
  if (!existsSync(FLOW_ROOT)) return [];
  return readdirSync(FLOW_ROOT)
    .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n) && statSync(join(FLOW_ROOT, n)).isDirectory())
    .sort();
}

export interface AppendStat {
  /** 场次数 */
  matches: number;
  /** 新增变化点 */
  appended: number;
  /** 更新的公司数（有变化的） */
  touched: number;
  /** 跳过的公司数（值没变） */
  unchanged: number;
}

/**
 * 把一次抓取结果并入流水（幂等：同样的值重复写入不会产生新点）
 * @param matches fetchZgzcwOdds 的结果
 * @param now 抓取时刻（默认当前）
 */
export function appendSnapshot(matches: readonly ZgwMatch[], now: Date = new Date()): AppendStat {
  const stat: AppendStat = { matches: 0, appended: 0, touched: 0, unchanged: 0 };
  const t = cnIso(now);
  for (const m of matches) {
    if (!m.jcNo) continue; // 没有竞彩编号（如北单外场次）无法稳定落盘
    const date = m.kickoff.slice(0, 10) || t.slice(0, 10);
    mkdirSync(flowDir(date), { recursive: true });
    const cur: MatchFlow =
      readFlow(date, m.jcNo) ??
      {
        date,
        jcNo: m.jcNo,
        matchId: m.id,
        league: m.league,
        home: m.home,
        away: m.away,
        kickoff: m.kickoff,
        createdAt: t,
        updatedAt: t,
        companies: {},
      };
    cur.matchId = m.id;
    cur.league = m.league || cur.league;
    cur.home = m.home || cur.home;
    cur.away = m.away || cur.away;
    cur.kickoff = m.kickoff || cur.kickoff;

    for (const q of m.companies) {
      const key = String(q.cid);
      const slot: FlowCompany =
        cur.companies[key] ?? { name: q.name, titanCid: q.titanCid, first: { eu: null, ah: null, ou: null }, points: [] };
      slot.name = q.name || slot.name;
      slot.titanCid = q.titanCid;
      slot.first = { eu: q.eu.first, ah: q.ah.first, ou: q.ou.first };
      const point: FlowPoint = { t, eu: q.eu.now, ah: q.ah.now, ou: q.ou.now };
      const last = slot.points[slot.points.length - 1];
      if (last && sig(last) === sig(point)) {
        stat.unchanged++;
      } else {
        slot.points.push(point);
        if (slot.points.length > MAX_POINTS) slot.points.splice(0, slot.points.length - MAX_POINTS);
        stat.appended++;
        stat.touched++;
      }
      cur.companies[key] = slot;
    }
    cur.updatedAt = t;
    writeFileSync(flowFile(date, m.jcNo), JSON.stringify(cur));
    stat.matches++;
  }
  return stat;
}

/* ---------------- 派生：流水 → signals 能吃的形态 ---------------- */

/** ISO 抓取时刻 → 'YYYY-MM-DD HH:mm'（与 titan 流水时间同格式） */
function isoToCnMinute(iso: string): string {
  const s = String(iso || '');
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}` : s;
}

/** 亚盘流水点 → AhChange[]（时间正序：首点即初盘当时值，末点即最新） */
export function flowToAhChanges(points: readonly FlowPoint[]): AhChange[] {
  const out: AhChange[] = [];
  for (const p of points) {
    if (!p.ah) continue;
    if (p.ah.line === null && p.ah.home === null && p.ah.away === null) continue;
    out.push({
      time: isoToCnMinute(p.t),
      home: p.ah.home,
      line: p.ah.line,
      lineText: lineToText(p.ah.line),
      away: p.ah.away,
      state: '即',
    });
  }
  out.sort((a, b) => a.time.localeCompare(b.time));
  return out;
}

/** 取某公司在某场流水里的亚盘序列（titan cid 口径；不存在返回 null） */
export function ahChangesForTitanCid(flow: MatchFlow | null, titanCid: number): AhChange[] | null {
  if (!flow) return null;
  for (const [key, c] of Object.entries(flow.companies)) {
    const isTarget = c.titanCid === titanCid || Number(key) === titanCid;
    if (!isTarget) continue;
    const pre = flowToAhChanges(c.points);
    if (pre.length) return pre;
  }
  return null;
}

/* ---------------- 匹配 ---------------- */

const tidy = (s: string): string =>
  String(s || '')
    .replace(/\s+/g, '')
    .replace(/[（(].*?[)）]/g, '')
    .replace(/(FC|fc|队|足球俱乐部)$/g, '')
    .toLowerCase();

/** 队名相似：完全相同 / 互相包含 / 首 2 字相同 */
function teamLike(a: string, b: string): boolean {
  const x = tidy(a), y = tidy(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.includes(y) || y.includes(x)) return true;
  return x.slice(0, 2) === y.slice(0, 2) && Math.min(x.length, y.length) >= 2;
}

/**
 * 找一场比赛对应的流水：优先竞彩编号（唯一可信），再退队名+日期
 * @param opts.date 主查日期（开赛日）；跨夜场会顺带查前一天
 */
export function findFlow(opts: {
  date?: string;
  jcNo?: string;
  home?: string;
  away?: string;
}): MatchFlow | null {
  const { date, jcNo, home, away } = opts;
  // 流水目录按「开赛日」落盘，而竞彩编号按「销售日」，跨夜场两者差一天 → 前后各查一天
  const dates: string[] = [];
  if (date) {
    dates.push(date);
    const d = new Date(`${date}T00:00:00+08:00`);
    if (!Number.isNaN(d.getTime())) {
      const p = (n: number) => String(n).padStart(2, '0');
      for (const off of [24, -24]) {
        const x = new Date(d.getTime() + off * 3600_000 + 8 * 3600_000);
        dates.push(`${x.getUTCFullYear()}-${p(x.getUTCMonth() + 1)}-${p(x.getUTCDate())}`);
      }
    }
  } else {
    dates.push(...listFlowDates().slice(-7).reverse());
  }
  const seen = new Set<string>();
  const ordered = dates.filter((d) => (seen.has(d) ? false : (seen.add(d), true)));

  if (jcNo) {
    for (const d of ordered) {
      const f = readFlow(d, jcNo);
      if (f) return f;
    }
  }
  if (home && away) {
    for (const d of ordered) {
      for (const f of listFlows(d)) {
        if (teamLike(f.home, home) && teamLike(f.away, away)) return f;
      }
    }
  }
  return null;
}
