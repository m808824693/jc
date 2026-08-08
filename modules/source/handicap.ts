/**
 * 亚盘让球赔率 API（titan007 HandicapDataInterface）。
 *
 * GET https://m.titan007.com/HandicapDataInterface.ashx?scheid={tid}&type=1&oddskind=0&isHalf=0&flesh={ts}
 *
 * 返回 JSON：
 *   scheduleId 比赛 id
 *   companies[]  各博彩公司
 *     companyId / nameCn / nameEn
 *     details[]  该公司的多个让球盘（每家公司可能开多个盘，各盘让球档位不同、水位不同）
 *       num                   盘序号
 *       firstHomeOdds / firstDrawOdds / firstAwayOdds  该盘初盘（开盘时）水位/盘口
 *       homeOdds / drawOdds / awayOdds                 该盘即时（当前）水位/盘口
 *       oddsId / modifyTime / isStopLive
 *
 * 字段语义（已确认）：
 *   drawOdds = 让球数（带符号）：正值 = 主队让球（主队 -X 球），负值 = 主队受让（客队让球），
 *             null = 0（平手盘，双方不让球）。
 *   示例：drawOdds=0.75 → 主队让 0.75 球；drawOdds=-0.5 → 主队受让 0.5 球；drawOdds=null → 平手盘。
 *   homeOdds / awayOdds = 对应让球盘的主/客水位（0~2 区间，非胜平负赔率）。
 *   同一盘初盘→即时，盘口与水位都可能变动（first* → *）。
 */
import { get, UA_IPHONE } from "./http.js";

/** 单家公司的一个让球盘（字段与接口原始命名一致）
 *  - 每家公司 details[] = 多个并列让球盘（各盘让球档位不同、水位不同）
 *  - first*Odds = 该盘初盘（开盘时）；*Odds = 即时（当前）；同一盘初盘→即时盘口/水位都可能变
 *  - drawOdds：让球数（带符号）：正 = 主队让球，负 = 主队受让，null = 0（平手盘）
 *  - homeOdds / awayOdds：该盘主/客水位 */
export interface HandicapDetail {
  oddsId: number;
  num: number;
  firstHomeOdds: number | null;
  firstDrawOdds: number | null;
  firstAwayOdds: number | null;
  homeOdds: number | null;
  drawOdds: number | null;
  awayOdds: number | null;
  modifyTime: string;
  isStopLive: boolean;
}

/** 单家公司（多档位） */
export interface HandicapCompany {
  companyId: number;
  nameCn: string;
  nameEn: string;
  details: HandicapDetail[];
}

/** 整场亚盘让球数据 */
export interface HandicapData {
  scheduleId: number;
  companies: HandicapCompany[];
  fetched_at: string;
}

const EP = "https://m.titan007.com/HandicapDataInterface.ashx";

const numOrNull = (v: unknown): number | null =>
  typeof v === "number" ? v : typeof v === "string" && v !== "" ? Number(v) : null;

/** 解析接口 JSON → HandicapData（字段忠实映射，缺失项置 null） */
export function parseHandicapJson(raw: unknown): HandicapData {
  if (!raw || typeof raw !== "object") throw new Error("亚盘接口返回非对象");
  const d = raw as Record<string, unknown>;
  if (!Array.isArray(d.companies)) throw new Error("亚盘接口缺少 companies 数组");
  const companies: HandicapCompany[] = d.companies.map((c) => {
    const co = c as Record<string, unknown>;
    const details = Array.isArray(co.details) ? co.details : [];
    return {
      companyId: Number(co.companyId ?? 0),
      nameCn: String(co.nameCn ?? ""),
      nameEn: String(co.nameEn ?? ""),
      details: details.map((x) => {
        const it = x as Record<string, unknown>;
        return {
          oddsId: Number(it.oddsId ?? 0),
          num: Number(it.num ?? 0),
          firstHomeOdds: numOrNull(it.firstHomeOdds),
          firstDrawOdds: numOrNull(it.firstDrawOdds),
          firstAwayOdds: numOrNull(it.firstAwayOdds),
          homeOdds: numOrNull(it.homeOdds),
          drawOdds: numOrNull(it.drawOdds),
          awayOdds: numOrNull(it.awayOdds),
          modifyTime: String(it.modifyTime ?? ""),
          isStopLive: Boolean(it.isStopLive),
        };
      }),
    };
  });
  return {
    scheduleId: Number(d.scheduleId ?? 0),
    companies,
    fetched_at: new Date().toISOString(),
  };
}

/**
 * 拉取单场亚盘让球赔率。
 * @param tid  titan007 比赛 id（与 getTrend 同源，可由 resolveTitanId 获得）
 * @param opts.timeoutMs 超时（毫秒），默认 20000
 */
export async function getHandicap(
  tid: string,
  opts: { timeoutMs?: number } = {}
): Promise<HandicapData> {
  const url = `${EP}?scheid=${encodeURIComponent(tid)}&type=1&oddskind=0&isHalf=0&flesh=${Date.now()}`;
  const text = await get(url, {
    headers: {
      "User-Agent": UA_IPHONE,
      Referer: "https://m.titan007.com/",
      Origin: "https://m.titan007.com",
    },
    timeoutMs: opts.timeoutMs,
  });
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`亚盘接口返回非 JSON：${text.slice(0, 120)}`);
  }
  return parseHandicapJson(raw);
}

// ── 归一化（供 pipeline 落盘 _handicap.json，亚盘分析手册的输入格式） ──

/** 归一化后某档位桶内的一家公司记录 */
export interface HandicapLineItem {
  company: string;
  first: { home: number | null; away: number | null };
  now: { home: number | null; away: number | null };
  stopped: boolean;
}

/** 归一化后的亚盘语义数据：按让球档位（line）分桶 */
export interface HandicapNormalized {
  match_no: string;
  home: string | null;
  away: string | null;
  league: string | null;
  fetched_at: string;
  /** key = 让球数（字符串）：0=平手，正=主队让球，负=主队受让（客队让球） */
  by_line: Record<string, HandicapLineItem[]>;
}

/**
 * 归一化：把原始亚盘数据按【即时让球档位（line）】分桶。
 * 桶内每家公司一条：first=初盘水位，now=即时水位，stopped=是否封盘。
 * drawOdds=null 视为 0（平手盘）。
 */
export function normalizeHandicap(
  data: HandicapData,
  meta: { match_no?: string; home?: string | null; away?: string | null; league?: string | null } = {}
): HandicapNormalized {
  const byLine: Record<string, HandicapLineItem[]> = {};
  for (const c of data.companies) {
    for (const d of c.details) {
      const line = d.drawOdds ?? 0;
      const key = String(line);
      (byLine[key] ??= []).push({
        company: c.nameCn || c.nameEn || String(c.companyId),
        first: { home: d.firstHomeOdds, away: d.firstAwayOdds },
        now: { home: d.homeOdds, away: d.awayOdds },
        stopped: d.isStopLive,
      });
    }
  }
  // key 数值升序（负值在前），便于阅读
  const ordered: Record<string, HandicapLineItem[]> = {};
  for (const k of Object.keys(byLine).sort((a, b) => Number(a) - Number(b))) {
    ordered[k] = byLine[k];
  }
  return {
    match_no: meta.match_no ?? '',
    home: meta.home ?? null,
    away: meta.away ?? null,
    league: meta.league ?? null,
    fetched_at: data.fetched_at,
    by_line: ordered,
  };
}
