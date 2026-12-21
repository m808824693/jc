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
 * 拉取单场让球/大小球赔率（titan007 HandicapDataInterface）。
 * @param tid  titan007 比赛 id（与 getTrend 同源，可由 resolveTitanId 获得）
 * @param opts.oddskind 盘口类型：0 = 亚盘让球（默认，drawOdds=让球数）；1 = 大小球/进球数（drawOdds=大小球线）
 * @param opts.timeoutMs 超时（毫秒），默认 20000
 *
 * 大小球（oddskind=1）语义：
 *   drawOdds          = 大小球盘口线（总进球数），如 2.25 / 2.5 / 2 / 1.75
 *   homeOdds          = 大球水位（上盘）
 *   awayOdds          = 小球水位（下盘）
 *   first*Odds        = 该盘口线初盘水位，*Odds = 即时水位（低水 = 该方向更被看好）
 *   details[]         = 该公司的多条大小球线（num 为线序号）
 */
export async function getHandicap(
  tid: string,
  opts: { timeoutMs?: number; oddskind?: 0 | 1 } = {}
): Promise<HandicapData> {
  const oddskind = opts.oddskind ?? 0;
  const url = `${EP}?scheid=${encodeURIComponent(tid)}&type=1&oddskind=${oddskind}&isHalf=0&flesh=${Date.now()}`;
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

/** 单条记录的盘口+水位（line=让球数/大小球线，home=主队/大球水，away=客队/小球水） */
export interface HandicapWater {
  /** 盘口/线值：让球数（正=主队让球，负=主队受让，0=平手）或大小球线 */
  line: number | null;
  home: number | null;
  away: number | null;
}

/** 归一化后某档位桶内的一家公司记录 */
export interface HandicapLineItem {
  company: string;
  /** 初盘（开盘时）盘口+水位 */
  first: HandicapWater;
  /** 即时（当前）盘口+水位：与 first.line 对比即可判定升盘/降盘 */
  now: HandicapWater;
  /** 该盘最后修改时间（titan modifyTime 原值，UTC；可做"更新落后"清洗） */
  modify_time: string;
  stopped: boolean;
}

/** 归一化后的亚盘语义数据：按【初盘档位（line）】分桶 */
export interface HandicapNormalized {
  match_no: string;
  home: string | null;
  away: string | null;
  league: string | null;
  fetched_at: string;
  /**
   * key = 初盘让球数/线值（字符串）：0=平手，正=主队让球，负=主队受让（客队让球）。
   * 桶内每条 first.line = 该桶档位（初盘），now.line = 即时档位（可能已升降）。
   */
  by_line: Record<string, HandicapLineItem[]>;
}

/**
 * 归一化：把原始亚盘数据按【初盘让球档位（firstDrawOdds）】分桶。
 * 桶内每家公司一条：first=初盘盘口+水位，now=即时盘口+水位，modify_time=最后修改时间，stopped=是否封盘。
 * firstDrawOdds=null 视为 0（平手盘）。
 *
 * 设计要点：按初盘分桶后，桶内对比 first.line（=桶 key）与 now.line 即可判定
 * 该公司盘口是升（now.line > first.line，让球加深）还是降（now.line < first.line，让球变浅）；
 * 水位变化看 first.home/away → now.home/away。
 *
 * 数据清洗（脏记录剔除，与欧赔 source 层过滤同级）：
 *   ① 无名公司（nameCn/nameEn/companyId 全空）→ 剔除（titan 返回的占位坏行，如水位 0.01/22）
 *   ② 水位合理性：任一有效数字水位超出 [WATER_MIN, WATER_MAX] → 剔除整条
 */
export function normalizeHandicap(
  data: HandicapData,
  meta: { match_no?: string; home?: string | null; away?: string | null; league?: string | null } = {}
): HandicapNormalized {
  // 港式水位合理窗口：正常 0.5~1.5，深盘受让方可低至 0.2，>3 视为坏数据
  const WATER_MIN = 0.2;
  const WATER_MAX = 3;
  const waterOk = (w: number | null): boolean =>
    w == null || Number.isNaN(w) || (w >= WATER_MIN && w <= WATER_MAX);
  const itemOk = (d: HandicapDetail): boolean =>
    !!d && waterOk(d.firstHomeOdds) && waterOk(d.firstAwayOdds) && waterOk(d.homeOdds) && waterOk(d.awayOdds);

  const byLine: Record<string, HandicapLineItem[]> = {};
  for (const c of data.companies) {
    const company = c.nameCn || c.nameEn || String(c.companyId);
    if (!company) continue; // ① 无名脏记录剔除
    for (const d of c.details) {
      if (!itemOk(d)) continue; // ② 水位越界剔除
      const key = String(d.firstDrawOdds ?? 0); // 按初盘档位分桶
      (byLine[key] ??= []).push({
        company,
        first: { line: d.firstDrawOdds ?? 0, home: d.firstHomeOdds, away: d.firstAwayOdds },
        now: { line: d.drawOdds ?? 0, home: d.homeOdds, away: d.awayOdds },
        modify_time: d.modifyTime ?? '',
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
