/**
 * 比赛列表 API（当前唯一来源：网易竞彩）。
 *
 * 接口：POST https://sports.163.com/caipiao/api/web/match/list/jingcai/matchList/1
 *       ?days=<销售日 12:00:00>&date=<销售日>
 * 返回 { code, data:[扁平比赛], message }。
 *
 * 日期语义（关键）：
 *   - `days`/`date` 是「销售日 / 业务日」，接口据此返回该销售日「可购买」的竞彩场次；
 *   - 这些场次的开赛时间可能是销售日当天或次日，绝不按开赛日二次过滤；
 *   - 只按竞彩在售状态 jinCaiStatus===1 剔除未开售/停售/非竞彩场次。
 *
 * 赛况（充分利用网易接口）：
 *   - 以顶层 `matchStatus` 为准：1=未开赛，3=完赛；
 *   - `footballLiveScore` 给出全场比分(homeScore/guestScore)与半场比分(homeHalfScore/guestHalfScore)；
 *   - 未开赛场次 footballLiveScore 里的 0:0 是占位——只有完赛才把比分写入 score/half_score。
 */
import { post } from "./http.js";
import {
  parseMatchList,
  type NormalizedMatch,
  type Odds,
} from "./scheme/match.schema.js";

const ENDPOINT = "https://sports.163.com/caipiao/api/web/match/list/jingcai/matchList/1";

/** 北京时间可读串（ms 为 UTC 毫秒；加 8h 用 UTC getter 得到北京时间墙面钟） */
function msToCn(ms: number): string {
  const d = new Date(ms + 8 * 3600 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(
    d.getUTCHours()
  )}:${p(d.getUTCMinutes())}`;
}

function num(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** 抽 data[]，只保留在售竞彩场次（jinCaiStatus===1）；销售日由接口 days 决定 */
export function extractInSale(data: any): any[] {
  const arr = Array.isArray(data?.data) ? data.data : [];
  return arr.filter((m: any) => Number(m?.jinCaiStatus) === 1);
}

/** 从 playMap 的某个玩法抽 {playItemName: odds}（过滤 NaN） */
function pickItems(playMap: any, play: string): Record<string, number> {
  const out: Record<string, number> = {};
  const list = playMap?.[play]?.playItemList;
  if (!Array.isArray(list)) return out;
  for (const it of list) {
    const name = it?.playItemName;
    const o = num(it?.odds);
    if (typeof name !== "string" || !name || o === null) continue;
    out[name] = o;
  }
  return out;
}

/** playMap → Odds（HDA 三键 / HHDA 让球+goal_line / FBF 比分 / FJQ 总进球 / FBQC 半全场） */
function playMapToOdds(playMap: any): Odds {
  const odds: Odds = {};
  const hda = pickItems(playMap, "HDA");
  if (Object.keys(hda).length) odds.hda = hda as any;
  const hhad = pickItems(playMap, "HHDA");
  if (Object.keys(hhad).length) {
    const gl = num(playMap?.HHDA?.concede);
    const h: any = { ...hhad };
    if (gl !== null) h.goal_line = gl;
    odds.hhad = h;
  }
  const crs = pickItems(playMap, "FBF");
  if (Object.keys(crs).length) odds.crs = crs as any;
  const fjq = pickItems(playMap, "FJQ");
  if (Object.keys(fjq).length) odds.fjq = fjq as any;
  const fbqc = pickItems(playMap, "FBQC");
  if (Object.keys(fbqc).length) odds.fbqc = fbqc as any;
  return odds;
}

/** 网易原始比赛记录 → NormalizedMatch */
export function parseNeteaseMatches(data: any): NormalizedMatch[] {
  const out: NormalizedMatch[] = [];
  for (const m of extractInSale(data)) {
    const fl = m?.footballLiveScore ?? {};
    const kickoffMs = num(m?.matchTime);
    const ms = num(m?.matchStatus);
    const matchStatus = ms === null ? 1 : ms;
    const finished = matchStatus === 3;
    const scoreOf = (h: unknown, a: unknown) =>
      finished && num(h) !== null && num(a) !== null
        ? { home: num(h) as number, away: num(a) as number }
        : null;

    out.push({
      match_no: String(m?.jcNum ?? ""),
      source: "netease",
      source_id: String(m?.matchInfoId ?? ""),
      league: String(m?.leagueMatch?.leagueName ?? ""),
      home: String(m?.homeTeam?.teamName ?? ""),
      away: String(m?.guestTeam?.teamName ?? ""),
      kickoff_ms: kickoffMs,
      kickoff_cn: kickoffMs === null ? "" : msToCn(kickoffMs),
      match_status: matchStatus,
      finished,
      score: scoreOf(fl?.homeScore, fl?.guestScore),
      half_score: scoreOf(fl?.homeHalfScore, fl?.guestHalfScore),
      odds: playMapToOdds(m?.playMap),
    });
  }
  return parseMatchList(out);
}

/**
 * 拉取某销售日的比赛列表（标准 NormalizedMatch[]）。
 * @param date 销售日 / 业务日 YYYY-MM-DD（开赛可能跨日）
 */
export async function getMatches(
  date: string,
  opts: { timeoutMs?: number } = {}
): Promise<NormalizedMatch[]> {
  const qs = new URLSearchParams({ days: `${date} 12:00:00`, date });
  const url = `${ENDPOINT}?${qs.toString()}`;
  const raw = await post(url, "", {
    headers: { Referer: "https://sports.163.com/caipiao/" },
    timeoutMs: opts.timeoutMs,
  });
  return parseNeteaseMatches(JSON.parse(raw));
}
