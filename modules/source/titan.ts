/**
 * 欧赔走势 API（titan007，底座）。
 *
 * 两步：
 *   1. 用 titan007 列表（POST ChangeDate.ashx）按 (销售日, 竞彩编号) 反查 titan007 比赛 id；
 *   2. GET https://txt.titan007.com/1x2/{id}.js（JS 变量文件）→ 解析 → NormalizedTrend。
 *
 * 注意：jcEuropeOddsDetail 是让球盘/亚盘系，方向可能与胜平负相反，不可用。
 */
import { get, post } from "./http.js";
import {
  type NormalizedTrend,
  type TrendCompany,
  type TrendPoint,
} from "./scheme/trend.schema.js";

const LIST_EP = "https://m.titan007.com/ChangeDate.ashx";
const TREND_EP = "https://txt.titan007.com/1x2/";
/** 竞彩编号正则（用于 titan 文本记录里提取 jc_no） */
const JC_NO_RE = /周[一二三四五六日]\d{3}/;

/** titan 列表单条（内部结构） */
export interface TitanListMatch {
  id: string;
  league_id: string;
  kickoff: string;
  home: string;
  away: string;
  jc_no: string;
}

/**
 * 解析 titan 列表文本协议（"!" 分隔记录、"^" 分隔字段）。
 * f[0]=id f[1]=league_id f[3]=kickoff(YYYYMMDDHHMMSS) f[5]=主 f[6]=客；竞彩编号按正则提取。
 * WAF 命中（含"非法访问"/"WAF"）抛错。
 */
export function parseTitanList(text: string): TitanListMatch[] {
  if (text.includes("非法访问") || text.includes("WAF")) {
    throw new Error("titan007 WAF 拦截，请稍后重试或更换 UA");
  }
  const out: TitanListMatch[] = [];
  for (const rec of text.split("!")) {
    const f = rec.split("^");
    if (f.length < 7 || !/^\d+$/.test(f[0].trim())) continue;
    let jcNo = "";
    for (const x of f) {
      const m = JC_NO_RE.exec(x);
      if (m) {
        jcNo = m[0];
        break;
      }
    }
    out.push({
      id: f[0].trim(),
      league_id: f[1],
      kickoff: kickoffCn(f[3]),
      home: f[5],
      away: f[6],
      jc_no: jcNo,
    });
  }
  return out;
}

/** '20260805020000' → '08-05 02:00'（北京时间，无年份） */
function kickoffCn(s: string): string {
  if (!s || s.length < 12 || !/^\d+$/.test(s)) return s;
  return `${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(8, 10)}:${s.slice(10, 12)}`;
}

/** 日级列表缓存：同一天只请求一次（竞彩编号跨日回查会重复命中同一天） */
const listCache = new Map<string, TitanListMatch[]>();

/** 拉取某一天的 titan 列表（带缓存） */
async function fetchList(date: string): Promise<TitanListMatch[]> {
  const cached = listCache.get(date);
  if (cached) return cached;
  const body = new URLSearchParams({ date, kind: "2", type: "1" }).toString();
  const text = await post(LIST_EP, body, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15",
      Referer: "https://m.titan007.com/",
      Origin: "https://m.titan007.com",
      "X-Requested-With": "XMLHttpRequest",
    },
  });
  const list = parseTitanList(text);
  listCache.set(date, list);
  return list;
}

function shiftDate(iso: string, days: number): string {
  const dt = new Date(`${iso}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/**
 * 在 titan 列表里按 (销售日, 竞彩编号) 反查 titan007 比赛 id。
 *
 * 注意：titan 列表按「比赛日（跨夜场归前一日）」归组，而竞彩编号的星期是销售日口径，
 * 两者相差 0~2 天很常见（例如「周日012」在竞彩某周一仍可售）。因此这里按
 * date → date-1 → date-2 依次回查，命中即返回；同一天列表只请求一次。
 */
export async function resolveTitanId(
  date: string,
  matchNo: string
): Promise<{ tid: string; home: string; away: string }> {
  const tried: string[] = [];
  for (const offset of [0, -1, -2]) {
    const d = shiftDate(date, offset);
    tried.push(d);
    const rec = (await fetchList(d)).find((m) => m.jc_no === matchNo);
    if (rec) return { tid: rec.id, home: rec.home, away: rec.away };
  }
  throw new Error(`在 ${tried.join(" / ")} 的 titan 列表里都找不到 ${matchNo}`);
}

// ── 1x2 JS 文件解析（移植自 football-master/scripts/fetch_titan_odds.py） ──
function parseVar(raw: string, name: string): string {
  const m = new RegExp(`var ${name}="([^"]*)";`, "s").exec(raw);
  return m ? m[1] : "";
}
function parseArrayVar(raw: string, name: string): string[] {
  const m = new RegExp(`var ${name}=Array\\((.*?)\\);`, "s").exec(raw);
  if (!m) return [];
  return m[1].split('","').map((x) => x.trim().replace(/^"|"$/g, ""));
}

/**
 * 1x2 走势接口（txt.titan007.com/1x2/{tid}.js）的公司 id → 中文名。
 * 源站把「中文名」做了遮罩（36*(英国) / 澳* / 威*(英国) / 香港马*(中国香港)…），
 * 但同一行的英文名（f[2]）是完整的（Bet 365 / Macauslot / William Hill…），
 * 因此这里按 titan 1x2 体系（与亚盘接口 1=澳彩、8=Bet365 是两套 id，勿混用）补回中文名；
 * 表里没有的公司回退到英文全名。
 */
export const TITAN_1X2_CN: Readonly<Record<number, string>> = {
  1129: "竞彩官方",
  281: "Bet365",
  80: "澳门",
  432: "香港马会",
  115: "威廉希尔",
  82: "立博",
  173: "Bet-at-home",
  81: "伟德",
  90: "易胜博",
  71: "Eurobet",
  104: "Interwetten",
  16: "10BET",
  18: "12BET",
  976: "18BET",
  255: "Bwin",
  88: "Coral",
  545: "皇冠",
  158: "Gamebookers",
  649: "沙巴",
  370: "Oddset",
  177: "平博",
  422: "博天堂",
  474: "利记",
  517: "明陞",
  659: "盈禾",
  1017: "BetVictor",
  2: "Betfair",
  110: "SNAI",
  386: "Unibet",
  665: "Betsson",
  352: "Matchbook",
  841: "Smarkets",
  800: "Marathon",
  616: "888Sport",
  156: "Betfred",
  482: "Betway",
  798: "Dafabet",
  73: "Fonbet",
  657: "iddaa",
  826: "Paddy Power",
  751: "PMU",
  791: "Sisal",
  1080: "Partypoker",
  1069: "Winamax",
  1212: "PokerStars",
  1229: "22BET",
  1047: "1xBet",
};

/**
 * 公司展示名（优先中文全名，其次接口里的英文全名，最后才用被遮罩的中文名）。
 * @param id     1x2 公司 id（字符串或数字）
 * @param nameEn 接口 f[2] 英文名（完整）
 * @param raw    接口 f[21] 中文名（被遮罩）
 */
export function titanCompanyName(id: string | number, nameEn = "", raw = ""): string {
  const cn = TITAN_1X2_CN[Number(id)];
  if (cn) return cn;
  const en = (nameEn || "").trim();
  if (en) return en;
  return (raw || "").trim() || `公司${id}`;
}

/**
 * 解析 titan game.update（UTC）：形如 '2026,08-1,09,08,27,00'。
 * 实测字段含义：年=2026、月=08、日=09（"-1" 为日段残留标记，忽略）、时=08、分=27、秒=00
 * （对应走势点 time '08-09 17:01' 与列表行 '20260809170000' 均为 UTC，该解析=UTC 08-09 08:27 = 北京 16:27）。
 * 返回「北京时间墙钟」Date：解析出的 UTC 时刻 +8h 存储，fmtCn 按 UTC getter 显示即北京时间。
 * 防御：字段越界（格式变体导致错位，如 '08-9,23' 曾误解析出 08-25）→ 返回 null，不参与时间过滤。
 */
function parseTitanUtc(s: string): Date | null {
  const m = /(\d{4}),(\d{1,2})-\d{1,2},(\d{1,2}),(\d{1,2}),(\d{1,2}),?(\d{2})?/.exec(s ?? "");
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const hh = Number(m[4]);
  const mm = Number(m[5]);
  const ss = Number(m[6] ?? "0");
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59) {
    return null;
  }
  const utc = Date.UTC(y, mo - 1, d, hh, mm, ss);
  return Number.isNaN(utc) ? null : new Date(utc + 8 * 3600 * 1000);
}

function fmtCn(d: Date | null): string {
  if (!d) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(
    d.getUTCHours()
  )}:${p(d.getUTCMinutes())}`;
}

/**
 * 解析 1x2 JS 文件文本 → NormalizedTrend。
 * @param opts.maxPoints 每家公司走势保留的最大变动条数（取最新 N 条）；
 *                       undefined=默认 20；0 或 null=全量不截断；N>0=最新 N 条
 */
export function parseTrendJs(
  js: string,
  meta: { tid: string; matchNo: string },
  opts: { maxPoints?: number | null } = {}
): NormalizedTrend {
  const { maxPoints = 20 } = opts;
  const v = (name: string) => parseVar(js, name);
  const match = {
    league: v("matchname_cn") || v("matchname"),
    home: v("hometeam_cn") || v("hometeam"),
    away: v("guestteam_cn") || v("guestteam"),
    kickoff_cn: fmtCn(parseTitanUtc(v("MatchTime"))) || v("MatchTime"),
  };

  const game = parseArrayVar(js, "game");
  const gameDetail = parseArrayVar(js, "gameDetail");

  // 0) gameDetail → 公司 key → 完整走势（每家公司一条，不止竞彩官）
  //    记录形如 "156068971^3.25|3.18|1.97|08-06 14:27|0.94|0.89|0.85|2026;3.2|...;..."
  //    原始为「当前→早盘」倒序 → 反转成「早盘→当前」正序 →
  //    默认留最新 maxPoints 条（0/null=全量不截断）。
  const detailMap = new Map<string, TrendPoint[]>();
  for (const rec of gameDetail) {
    const sep = rec.indexOf("^");
    if (sep <= 0) continue;
    const key = rec.slice(0, sep);
    const points: TrendPoint[] = [];
    for (const seg of rec.slice(sep + 1).split(";")) {
      const f = seg.split("|");
      if (f.length >= 4 && /^\d/.test(f[0])) {
        points.push({ time: f[3], h: Number(f[0]), d: Number(f[1]), a: Number(f[2]) });
      }
    }
    const ordered = points.reverse();
    detailMap.set(key, maxPoints == null || maxPoints <= 0 ? ordered : ordered.slice(-maxPoints));
  }

  // 1) 各公司快照 + 走势（字段不足 21 的跳过）
  //    主要公司标记：接口自带 f[22]==="1"（权威，不硬编码名单）
  const companies: TrendCompany[] = [];
  for (const rec of game) {
    const f = rec.split("|");
    if (f.length < 21) continue;
    companies.push({
      id: f[0],
      name: titanCompanyName(f[0], f[2], f[21]),
      name_en: f[2],
      major: f[22] === "1",
      init: { h: Number(f[3]), d: Number(f[4]), a: Number(f[5]) },
      latest: { h: Number(f[10]), d: Number(f[11]), a: Number(f[12]) },
      keilly: [Number(f[17]), Number(f[18]), Number(f[19])],
      update: f[20],
      points: detailMap.get(f[1]) ?? [],
    });
  }

  // 2) 过滤（两条规则，先算锚点）：
  //    ① 以所有公司最新的更新记录为准（全部公司的 update 最大值 = 全局最新）
  //    ② 落后全局最新 1 天以上 → 剔除；非主要公司（f[22]!==1）→ 剔除
  let latest: Date | null = null;
  for (const c of companies) {
    const dt = parseTitanUtc(c.update);
    if (dt && (!latest || dt > latest)) latest = dt;
  }
  const kept: TrendCompany[] = [];
  const passed: TrendCompany[] = [];
  for (const c of companies) {
    const dt = parseTitanUtc(c.update);
    const stale = !dt || (latest !== null && latest.getTime() - dt.getTime() > 86400 * 1000);
    if (!c.major || stale) {
      passed.push(c);
    } else {
      kept.push(c);
    }
  }

  return {
    source: "titan",
    source_id: meta.tid,
    match_no: meta.matchNo,
    match,
    companies: kept,
    kept_n: kept.length,
    passed_n: passed.length,
    latest_update: fmtCn(latest),
  };
}

/**
 * 拉取单场欧赔（1x2）走势（标准 NormalizedTrend）。
 * @param date    销售日 YYYY-MM-DD
 * @param matchNo 竞彩编号（如 周三002）
 * @param opts.maxPoints 每家公司走势保留的最大变动条数（最新 N 条）；
 *                       undefined=默认 20；0 或 null=全量不截断；N>0=最新 N 条
 */
export async function getTrend(
  date: string,
  matchNo: string,
  opts: { timeoutMs?: number; maxPoints?: number | null } = {}
): Promise<NormalizedTrend> {
  const { tid } = await resolveTitanId(date, matchNo);
  const js = await get(`${TREND_EP}${tid}.js`, {
    headers: { Referer: "https://www.titan007.com/" },
    timeoutMs: opts.timeoutMs,
  });
  return parseTrendJs(js, { tid, matchNo }, { maxPoints: opts.maxPoints });
}
