/**
 * zgzcw.ts —— 中国足彩网「欧亚指数」数据源（替代 vip.titan007.com 流水）
 * ==================================================================
 * 背景：titan 的逐次流水接口 `vip.titan007.com/changeDetail/handicap.aspx` 对机房出口
 *   做了 TLS 指纹级反爬（Node/curl 直接被断连接），而 `odds.zgzcw.com` 的 ajax 接口
 *   在任意网络下都稳定返回 JSON。因此把「流水」的数据来源整体换到 zgzcw。
 *
 * 接口（页面 https://odds.zgzcw.com/odds/oyzs/ 背后的 ajax）：
 *   POST https://odds.zgzcw.com/odds/oyzs_ajax.action
 *   form: type=jc|bd|qb|jqc|bqc|sfc  issue=YYYY-MM-DD  date=YYYY-MM-DD  companys=2,3,7,...
 *   返回：JSON 数组，每场含 CC_ID（竞彩编号，如 周一002）、队名、开赛时间、listOdds[]
 *
 * listOdds 单家公司的字段（全部为「初盘 + 即时」两档，没有逐次历史）：
 *   欧赔：FIRST_WIN/FIRST_SAME/FIRST_LOST → WIN/SAME/LOST
 *   亚盘：FIRST_HANDICAP/HANDICAP（**正数=主队受让**）、FIRST_HOST/HOST、FIRST_GUEST/GUEST
 *   大小：DW_FIRST_HANDICAP/DW_HANDICAP（盘口线）、FIRST_BIG/BIG、FIRST_SMALL/SMALL
 *   → 逐次流水由「每 5 分钟轮询 + 变化去重」累积而成，见 odds-flow.ts
 *
 * 公司 id（页面「公司选择」共 17 家，接口不限制 10 家前端上限）：
 *   2=36*(Bet365 遮罩) 3=ＳＢ/* 4=10b* 5=立* 6=*陞 7=澳* 8=S*A* 9=威*
 *   10=易* 11=韦* 13=Int*en 14=12b* 15=利* 16=盈* 17=18B* 22=平* 136=香港马*
 */

const ZGW_AJAX = 'https://odds.zgzcw.com/odds/oyzs_ajax.action';
const REFERER = 'https://odds.zgzcw.com/odds/oyzs/';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/** 彩种代号（页面标签 → cz() 映射） */
export type ZgwType = 'jc' | 'bd' | 'qb' | 'jqc' | 'bqc' | 'sfc';

/** zgzcw 全部 17 家公司（顺序与页面一致） */
export const ZGW_COMPANY_IDS: readonly number[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 22, 136];

/** zgzcw 公司名（源站原文，带遮罩星号，用于解析兜底与对账） */
export const ZGW_COMPANY_NAMES: Readonly<Record<number, string>> = {
  2: '36*', 3: 'ＳＢ/*', 4: '10b*', 5: '立*', 6: '*陞', 7: '澳*', 8: 'S*A*',
  9: '威*', 10: '易*', 11: '韦*', 13: 'Int*en', 14: '12b*', 15: '利*',
  16: '盈*', 17: '18B*', 22: '平*', 136: '香港马*',
};

/**
 * 17 家公司的完整名称（按 zgzcw 的 SOURCE_COMPANY_ID 索引）
 * 说明：源站出于合规把这些名字做了遮罩（36* / ＳＢ/* / 平* 等），这里补回业内通用称谓，
 *   展示时再按「前 4 字 + 星号」二次遮罩（见 maskCompanyName），既能认出来也不整名外露。
 *   若某个称谓与你的习惯叫法不同，改这张表一处即可，全站生效。
 */
export const ZGW_COMPANY_FULL: Readonly<Record<number, string>> = {
  2: 'Bet365', 3: 'SBOBET', 4: '10BET', 5: '立博', 6: '明陞', 7: '澳门', 8: '沙巴',
  9: '威廉希尔', 10: '易胜博', 11: '韦德', 13: 'Interwetten', 14: '12BET',
  15: '利记', 16: '盈禾', 17: '18BET', 22: '平博', 136: '香港马会',
};

/**
 * 展示名：只露前 keep 个字（默认 4），其余字符按原长补星号。
 *   Interwetten → Inte*******   Bet365 → Bet3**   威廉希尔 → 威廉希尔（正好 4 字，不打码）
 */
export function maskCompanyName(full: string, keep = 4): string {
  const s = String(full || '').trim();
  if (!s) return '';
  if (s.length <= keep) return s;
  return s.slice(0, keep) + '*'.repeat(s.length - keep);
}

/** 17 家公司的展示名（已按 4 字 + 星号遮罩） */
export const ZGW_COMPANY_DISPLAY: Readonly<Record<number, string>> = Object.fromEntries(
  Object.entries(ZGW_COMPANY_FULL).map(([cid, name]) => [cid, maskCompanyName(name)])
);

/** 取某公司的展示名（未知 id 回退到源站名再遮罩） */
export function displayNameOf(cid: number, fallback = ''): string {
  return ZGW_COMPANY_DISPLAY[cid] ?? maskCompanyName(fallback || `c${cid}`);
}

/**
 * zgzcw 公司 → titan 亚盘公司 id（仅映射能确定对应的核心 6 家，供 signals 复用）
 *   2  36*      → 8   Bet365
 *   22 平*      → 47  平博 Pinnacle
 *   7  澳*      → 1   澳彩
 *   15 利*      → 31  利记
 *   136 香港马* → 48  香港马会
 *   9  威*      → 9   威廉希尔
 * 其余（立博/易胜博/韦德/Interwetten/12bet/10bet/18bet/盈禾/SBOBET）在 titan 亚盘体系内
 * 无同名档，保留 zgzcw 自身 id，不强行合并。
 */
export const ZGW_TO_TITAN_CID: Readonly<Record<number, number>> = {
  2: 8, 22: 47, 7: 1, 15: 31, 136: 48, 9: 9,
};

/** 反向：titan cid → zgzcw cid */
export const TITAN_TO_ZGW_CID: Readonly<Record<number, number>> = Object.fromEntries(
  Object.entries(ZGW_TO_TITAN_CID).map(([z, t]) => [t, Number(z)])
);

export interface ZgwEu {
  /** 主胜 */
  h: number | null;
  /** 平局 */
  d: number | null;
  /** 客胜 */
  a: number | null;
}

export interface ZgwAh {
  /** 盘口（**主让为正**，已由 zgzcw 的「正=受让」翻转） */
  line: number | null;
  /** 主队水位 */
  home: number | null;
  /** 客队水位 */
  away: number | null;
}

export interface ZgwOu {
  /** 盘口线（如 2.75） */
  line: number | null;
  /** 大球水位 */
  big: number | null;
  /** 小球水位 */
  small: number | null;
}

/** 单家公司的一组报价（初盘 + 即时） */
export interface ZgwQuote {
  /** zgzcw 公司 id */
  cid: number;
  name: string;
  /** 对应的 titan 亚盘公司 id（无对应为 null） */
  titanCid: number | null;
  eu: { first: ZgwEu; now: ZgwEu };
  ah: { first: ZgwAh; now: ZgwAh };
  ou: { first: ZgwOu; now: ZgwOu };
}

/** 单场比赛（含全部公司报价） */
export interface ZgwMatch {
  /** zgzcw 内部比赛 id */
  id: string;
  /** 竞彩编号（周一001），与网易 match_no / titan jc_no 同源 */
  jcNo: string;
  league: string;
  home: string;
  away: string;
  /** 开赛时间 'YYYY-MM-DD HH:mm:ss'（北京时间，原文） */
  kickoff: string;
  /** 开赛时间戳（秒） */
  kickoffTs: number | null;
  /** zgzcw 状态位（0=未开赛；不依赖它判断，优先用时间） */
  status: number;
  homeGoal: number | null;
  guestGoal: number | null;
  companies: ZgwQuote[];
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** zgzcw 亚盘线（正=主受让）→ 内部线（主让为正） */
const flipLine = (v: unknown): number | null => {
  const n = num(v);
  if (n === null) return null;
  return Math.round(-n * 100) / 100;
};

/** 解析 oyzs_ajax 返回的 JSON（脏数据/字段缺失一律降级为 null，不抛错） */
export function parseZgzcwOdds(payload: unknown): ZgwMatch[] {
  if (!Array.isArray(payload)) return [];
  const out: ZgwMatch[] = [];
  for (const raw of payload) {
    if (!raw || typeof raw !== 'object') continue;
    const m = raw as Record<string, unknown>;
    const id = m.SOURCE_MATCH_ID ?? m.ID;
    if (id === null || id === undefined) continue;
    const listOdds = Array.isArray(m.listOdds) ? (m.listOdds as Record<string, unknown>[]) : [];
    const companies: ZgwQuote[] = [];
    for (const c of listOdds) {
      if (!c || typeof c !== 'object') continue;
      const cid = num(c.SOURCE_COMPANY_ID);
      if (cid === null) continue;
      companies.push({
        cid,
        name: String(c.COMPANY_NAME ?? ZGW_COMPANY_NAMES[cid] ?? `c${cid}`).trim(),
        titanCid: ZGW_TO_TITAN_CID[cid] ?? null,
        eu: {
          first: { h: num(c.FIRST_WIN), d: num(c.FIRST_SAME), a: num(c.FIRST_LOST) },
          now: { h: num(c.WIN), d: num(c.SAME), a: num(c.LOST) },
        },
        ah: {
          first: { line: flipLine(c.FIRST_HANDICAP), home: num(c.FIRST_HOST), away: num(c.FIRST_GUEST) },
          now: { line: flipLine(c.HANDICAP), home: num(c.HOST), away: num(c.GUEST) },
        },
        ou: {
          first: { line: num(c.DW_FIRST_HANDICAP), big: num(c.FIRST_BIG), small: num(c.FIRST_SMALL) },
          now: { line: num(c.DW_HANDICAP), big: num(c.BIG), small: num(c.SMALL) },
        },
      });
    }
    out.push({
      id: String(id),
      jcNo: String(m.CC_ID ?? '').trim(),
      league: String(m.LEAGUE_NAME_SIMPLY ?? '').trim(),
      home: String(m.HOST_NAME ?? '').trim(),
      away: String(m.GUEST_NAME ?? '').trim(),
      kickoff: String(m.MATCH_TIME ?? '').trim(),
      kickoffTs: num(m.MATCH_TIME_INTEGER),
      status: num(m.MATCH_STATUS) ?? 0,
      homeGoal: num(m.HOST_GOAL),
      guestGoal: num(m.GUEST_GOAL),
      companies,
    });
  }
  return out;
}

/**
 * 拉取某日某彩种的全部场次赔率（一次请求拿全 17 家 × 全部场次）
 * @param opts.date 日期 YYYY-MM-DD（北京时间）
 * @param opts.type 彩种，默认 jc（竞彩足球）
 * @param opts.companies 公司 id 列表，默认全部 17 家（传空数组会返回 0 家）
 * @param opts.timeoutMs 超时，默认 15s
 * @param opts.retries 失败重试次数，默认 2
 */
export async function fetchZgzcwOdds(opts: {
  date: string;
  type?: ZgwType;
  companies?: readonly number[];
  timeoutMs?: number;
  retries?: number;
}): Promise<ZgwMatch[]> {
  const { date, type = 'jc', companies = ZGW_COMPANY_IDS, timeoutMs = 15000, retries = 2 } = opts;
  const body = new URLSearchParams({
    type,
    issue: date,
    date,
    companys: companies.join(','),
  }).toString();

  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const resp = await fetch(ZGW_AJAX, {
        method: 'POST',
        headers: {
          'User-Agent': UA,
          'Referer': REFERER,
          'Origin': 'https://odds.zgzcw.com',
          'Accept': 'application/json, text/javascript, */*; q=0.01',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!resp.ok) throw new Error(`zgzcw HTTP ${resp.status}`);
      const text = await resp.text();
      const trimmed = text.trim();
      if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) {
        throw new Error(`zgzcw 返回非 JSON（前 80 字：${trimmed.slice(0, 80)}）`);
      }
      return parseZgzcwOdds(JSON.parse(trimmed));
    } catch (e) {
      lastErr = e;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** 北京时间「今天」的 YYYY-MM-DD */
export function todayCn(now: Date = new Date()): string {
  const cn = new Date(now.getTime() + 8 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${cn.getUTCFullYear()}-${p(cn.getUTCMonth() + 1)}-${p(cn.getUTCDate())}`;
}

/** 北京时间「明天」的 YYYY-MM-DD */
export function tomorrowCn(now: Date = new Date()): string {
  return todayCn(new Date(now.getTime() + 24 * 3600_000));
}
