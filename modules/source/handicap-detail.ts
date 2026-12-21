/**
 * handicap-detail.ts —— titan PC 历史亚盘流水解析器
 * 接口：GET https://vip.titan007.com/changeDetail/handicap.aspx?id={matchId}&companyID={cid}&l=0
 * 返回：gb2312 编码 HTML「亚赔变化表」（单公司逐次变化流水，倒序：最新→初盘）
 *
 * 列数不固定（不同公司/场次）：
 *   - 5 列：[主水][盘][客水][变化时间][状态(早/即/滚)]          —— 赛前（无分钟/比分）
 *   - 7 列：[分钟][比分][主水][盘][客水][变化时间][状态]          —— 滚球
 *   - 封盘行：主水列=「封」（colspan 合并盘/客水）
 * 因此统一「从右往左」定位：状态(末列) ← 变化时间 ← 客水 ← 盘 ← 主水；首列分钟数+列数≥6 → 滚球。
 * 表头队名：找「盘」字列，前一列=主队、后一列=客队（列数自适应）。
 * 用户约定：只存 早/即（赛前），滚球丢弃仅计数；变化时间补 2026 年；盘口中文转数值（主让为正/受让为负）。
 */
import type { RequestOpts } from './http.js';

/** 中文盘口 → 让球数值（主让为正；titan 显示「受让X」= 主队受让 → 负值） */
const AH_LINES: Record<string, number> = {
  '平手': 0, '平手/半球': 0.25, '半球': 0.5, '半球/一球': 0.75, '一球': 1,
  '一球/球半': 1.25, '球半': 1.5, '球半/两球': 1.75, '两球': 2,
  '两球/两球半': 2.25, '两球半': 2.5, '两球半/三球': 2.75, '三球': 3,
  '三球/三球半': 3.25, '三球半': 3.5, '三球半/四球': 3.75, '四球': 4,
};
const RECEIVE_PREFIX = '受让';

/** 中文盘口 → 数值（平手=0、半球=0.5、受让半球=-0.5；无法识别返回 null） */
export function parseAhLine(lineText: string): number | null {
  const s = String(lineText || '').trim();
  if (!s) return null;
  if (s.startsWith(RECEIVE_PREFIX)) {
    const v = AH_LINES[s.slice(2).trim()];
    return v == null ? null : -v;
  }
  return AH_LINES[s] ?? null;
}

export interface AhChange {
  /** 变化时间（北京时间，补全年份） */
  time: string;
  /** 主队水位 */
  home: number | null;
  /** 盘口数值（主让为正/受让为负；无法识别为 null） */
  line: number | null;
  /** 盘口原文（如 平手/半球、受让半球） */
  lineText: string;
  /** 客队水位 */
  away: number | null;
  /** 状态：早 / 即 */
  state: '早' | '即' | string;
}

export interface HandicapDetail {
  matchId: string;
  companyId: number;
  home: string;
  away: string;
  /** 赛前流水（早/即，按时间正序：初盘→临场） */
  pre: AhChange[];
  /** 滚球变化条数（不存储） */
  liveCount: number;
  /** 封盘信息（若有） */
  closed: { minute: number | null; score: string; time: string } | null;
  /** 原始数据行总数（不含表头） */
  totalRows: number;
}

/** 补全年份：'8-11 20:14' → '2026-08-11 20:14'（接口缺少年份，按当前赛季 2026） */
function fillYear(t: string): string {
  const m = String(t || '').trim().match(/^(\d{1,2})-(\d{1,2})\s+(\d{2}:\d{2})$/);
  if (!m) return String(t || '').trim();
  return `2026-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')} ${m[3]}`;
}

function num(v: string): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** 提取行内 td 文本数组（保留顺序） */
function rowCells(rowHtml: string): string[] {
  return [...rowHtml.matchAll(/<T[Dd]([^>]*)>([\s\S]*?)<\/T[Dd]>/gi)].map((m) => m[2].replace(/<[^>]+>/g, '').trim());
}

/**
 * 解析亚赔变化表 HTML（gb2312 已解码为字符串）
 * @param html 页面文本
 * @param meta { matchId, companyId }
 */
export function parseHandicapDetail(html: string, meta: { matchId: string; companyId: number }): HandicapDetail {
  const out: HandicapDetail = {
    matchId: meta.matchId, companyId: meta.companyId, home: '', away: '',
    pre: [], liveCount: 0, closed: null, totalRows: 0,
  };
  const rows = [...html.matchAll(/<TR[^>]*>([\s\S]*?)<\/TR>/gi)].map((m) => m[1]);
  // 表头：找「盘」字列定位主/客队名（列数自适应）
  if (rows.length) {
    const h = rowCells(rows[0]);
    const panIdx = h.findIndex((c) => c === '盘');
    if (panIdx > 0) { out.home = h[panIdx - 1] ?? ''; out.away = h[panIdx + 1] ?? ''; }
  }
  for (const r of rows.slice(1)) {
    const cells = rowCells(r);
    if (cells.length < 3) continue;
    out.totalRows++;
    // 封盘行：含「封」
    const closeIdx = cells.indexOf('封');
    if (closeIdx >= 0) {
      out.closed = {
        minute: closeIdx >= 2 && /^\d+$/.test(cells[0]) ? Number(cells[0]) : null,
        score: closeIdx >= 2 ? cells[1] ?? '' : '',
        time: fillYear(cells[cells.length - 2] ?? ''),
      };
      continue;
    }
    // 滚球行：首列是分钟数且列数≥6；或末列状态=滚
    const lastState = cells[cells.length - 1];
    const firstIsMin = /^\d{1,3}$/.test(cells[0] ?? '') && cells.length >= 6;
    if (firstIsMin || lastState === '滚') { out.liveCount++; continue; }
    // 赛前行（早/即）：从右往左 [主水][盘][客水][变化时间][状态]
    const n = cells.length;
    out.pre.push({
      time: fillYear(cells[n - 2] ?? ''),
      home: num(cells[n - 5]),
      line: parseAhLine(cells[n - 4] ?? ''),
      lineText: cells[n - 4] ?? '',
      away: num(cells[n - 3]),
      state: lastState || '即',
    });
  }
  // 正序：初盘 → 临场
  out.pre.reverse();
  return out;
}

/** 拉取并解析单公司历史亚盘流水 */
export async function fetchHandicapDetail(
  matchId: string,
  companyId: number,
  opts: { timeoutMs?: number; ua?: string } = {}
): Promise<HandicapDetail> {
  const url = `https://vip.titan007.com/changeDetail/handicap.aspx?id=${encodeURIComponent(matchId)}&companyID=${companyId}&l=0`;
  const resp = await fetch(url, {
    headers: {
      'User-Agent': opts.ua ?? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
      'Referer': 'https://vip.titan007.com/',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Accept-Encoding': 'gzip, deflate, br',
    },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 20000),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const buf = new Uint8Array(await resp.arrayBuffer());
  const html = new TextDecoder('gbk').decode(buf);
  if (html.includes('非法访问') || html.includes('WAF')) throw new Error('titan007 WAF 拦截');
  return parseHandicapDetail(html, { matchId, companyId });
}
