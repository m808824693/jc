/**
 * handicap-detail.ts —— 亚盘流水模型（数据源已换到 zgzcw）
 * ==================================================================
 * 历史：本文件原本实现 `vip.titan007.com/changeDetail/handicap.aspx`（「亚赔变化表」HTML）
 *   的抓取与解析。该域名对机房出口做了 TLS 指纹级反爬（Node/curl 直连被掐断，
 *   只有完整浏览器上下文能拿 200），线上跑不动。
 *
 * 现在：流水改由 `odds.zgzcw.com` 的欧亚指数接口 + 每 5 分钟轮询累积提供——
 *   - 抓取/解析：`modules/source/zgzcw.ts`
 *   - 快照落盘与「变化去重」：`modules/source/odds-flow.ts`（`appendSnapshot`）
 *   - 流水派生：`odds-flow.ts` 的 `flowToAhChanges()` → 本文件的 `AhChange[]`
 *
 * 本文件保留：`AhChange` 契约（signals 下 5 个亚盘模型直接依赖）、中文盘口换算。
 *   原 vip 的 `parseHandicapDetail` / `fetchHandicapDetail` 已删除。
 */

/** 中文盘口 → 让球数值（主让为正；「受让X」= 主队受让 → 负值） */
const AH_LINES: Readonly<Record<string, number>> = {
  '平手': 0, '平手/半球': 0.25, '半球': 0.5, '半球/一球': 0.75, '一球': 1,
  '一球/球半': 1.25, '球半': 1.5, '球半/两球': 1.75, '两球': 2,
  '两球/两球半': 2.25, '两球半': 2.5, '两球半/三球': 2.75, '三球': 3,
  '三球/三球半': 3.25, '三球半': 3.5, '三球半/四球': 3.75, '四球': 4,
};
const RECEIVE_PREFIX = '受让';

/** 数值 → 中文盘口（主让为正；负数加「受让」前缀；无法对齐返回空串） */
const LINE_TEXT: ReadonlyArray<readonly [number, string]> = [
  [0, '平手'], [0.25, '平手/半球'], [0.5, '半球'], [0.75, '半球/一球'],
  [1, '一球'], [1.25, '一球/球半'], [1.5, '球半'], [1.75, '球半/两球'],
  [2, '两球'], [2.25, '两球/两球半'], [2.5, '两球半'], [2.75, '两球半/三球'],
  [3, '三球'], [3.25, '三球/三球半'], [3.5, '三球半'], [3.75, '三球半/四球'], [4, '四球'],
];

/** 让球数值（主让为正）→ 中文盘口 */
export function lineToText(line: number | null): string {
  if (line === null || !Number.isFinite(line)) return '';
  const abs = Math.abs(line);
  const hit = LINE_TEXT.find(([v]) => Math.abs(v - abs) < 1e-9);
  const base = hit ? hit[1] : String(abs);
  return line < 0 ? `${RECEIVE_PREFIX}${base}` : base;
}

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

/** 单条盘口变化（时间正序：首条=初盘，末条=最新） */
export interface AhChange {
  /** 变化时间（北京时间 'YYYY-MM-DD HH:mm'） */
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
