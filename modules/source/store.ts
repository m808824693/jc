/**
 * 数据存储层（Data Store）—— 按 titan 比赛 id 分目录存放原始数据
 * ==================================================================
 * 设计原则（用户定稿 2026-08-13）：
 *   1. 比赛按 titan id 按目录划分存放，不揉进单一大文件（方便增量补充/调整）
 *   2. 尽可能存放原始数据（接口返回原样），应用层自写消费函数处理
 *
 * 目录结构：
 *   data/matches/{matchId}/
 *     info.json        — 比赛基本信息（网易/titan 列表原始字段）
 *     eu_raw.json      — 欧赔原始（1x2.js 解析后的 companies，含 init/latest/points）
 *     ah_raw.json      — 亚盘原始（Bet365/平博等逐次变化流水，pre 数组）
 *     ou_raw.json      — 大小球原始（逐次变化流水）
 *   data/matches/_index/{date}.json — 日期索引（当日 matchId 列表，轻量）
 *
 * 消费函数：
 *   loadMatch(matchId)       → 读取整场原始数据（info+eu+ah+ou）
 *   loadMatchByNo(date, no)  → 按日期+番号找场次（index + 目录）
 *   listMatchIds(date)       → 某日全部 matchId
 *   listDates()              → 全部有数据的日期
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

const DATA_ROOT = join("data", "matches");
const INDEX_ROOT = join(DATA_ROOT, "_index");

/* ---------- 路径 ---------- */
export const matchDir = (matchId: string | number) => join(DATA_ROOT, String(matchId));
export const matchFile = (matchId: string | number, name: string) => join(matchDir(matchId), name);
export const indexFile = (date: string) => join(INDEX_ROOT, `${date}.json`);

/* ---------- 写入（原始数据落盘） ---------- */
export function saveMatchInfo(matchId: string | number, info: any): string {
  const p = matchFile(matchId, "info.json");
  mkdirSync(matchDir(matchId), { recursive: true });
  writeFileSync(p, JSON.stringify(info, null, 1));
  return p;
}
export function saveMatchEu(matchId: string | number, eu: any): string {
  const p = matchFile(matchId, "eu_raw.json");
  mkdirSync(matchDir(matchId), { recursive: true });
  writeFileSync(p, JSON.stringify(eu, null, 1));
  return p;
}
export function saveMatchAh(matchId: string | number, ah: any): string {
  const p = matchFile(matchId, "ah_raw.json");
  mkdirSync(matchDir(matchId), { recursive: true });
  writeFileSync(p, JSON.stringify(ah, null, 1));
  return p;
}
export function saveMatchOu(matchId: string | number, ou: any): string {
  const p = matchFile(matchId, "ou_raw.json");
  mkdirSync(matchDir(matchId), { recursive: true });
  writeFileSync(p, JSON.stringify(ou, null, 1));
  return p;
}

/** 更新日期索引（追加 matchId，幂等） */
export function addToIndex(date: string, matchId: string | number): void {
  const ids = listMatchIds(date);
  const s = String(matchId);
  if (!ids.includes(s)) {
    ids.push(s);
    mkdirSync(INDEX_ROOT, { recursive: true });
    writeFileSync(indexFile(date), JSON.stringify({ date, matchIds: ids.sort() }, null, 1));
  }
}

/* ---------- 读取（消费函数） ---------- */
export function hasMatch(matchId: string | number): boolean {
  return existsSync(matchFile(matchId, "info.json"));
}

export function loadMatchInfo(matchId: string | number): any | null {
  const p = matchFile(matchId, "info.json");
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
}
export function loadMatchEu(matchId: string | number): any | null {
  const p = matchFile(matchId, "eu_raw.json");
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
}
export function loadMatchAh(matchId: string | number): any | null {
  const p = matchFile(matchId, "ah_raw.json");
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
}
export function loadMatchOu(matchId: string | number): any | null {
  const p = matchFile(matchId, "ou_raw.json");
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
}

/** 整场原始数据（任一缺失字段为 null，由调用方处理） */
export function loadMatch(matchId: string | number): {
  matchId: string;
  info: any | null;
  eu: any | null;
  ah: any | null;
  ou: any | null;
} {
  return { matchId: String(matchId), info: loadMatchInfo(matchId), eu: loadMatchEu(matchId), ah: loadMatchAh(matchId), ou: loadMatchOu(matchId) };
}

/** 某日全部 matchId（读日期索引，索引缺失则扫描目录兜底） */
export function listMatchIds(date: string): string[] {
  const p = indexFile(date);
  if (existsSync(p)) {
    try {
      const idx = JSON.parse(readFileSync(p, "utf8"));
      if (Array.isArray(idx.matchIds)) return idx.matchIds;
    } catch { /* 索引损坏走扫描 */ }
  }
  // 兜底：扫描全部目录，按 info.json 的 kickoff/date 归属
  const out: string[] = [];
  if (existsSync(DATA_ROOT)) {
    for (const id of readdirSync(DATA_ROOT)) {
      if (id === "_index" || !/^\d+$/.test(id)) continue;
      const info = loadMatchInfo(id);
      const kd = String(info?.kickoff ?? "").slice(0, 10);
      if (kd === date) out.push(id);
    }
  }
  return out.sort();
}

/** 某日全部场次（含原始数据） */
export function loadMatchesByDate(date: string): ReturnType<typeof loadMatch>[] {
  return listMatchIds(date).map((id) => loadMatch(id));
}

/** 全部有数据的日期（按 info.json kickoff 聚合） */
export function listDates(): string[] {
  const dates = new Set<string>();
  if (existsSync(DATA_ROOT)) {
    for (const id of readdirSync(DATA_ROOT)) {
      if (id === "_index" || !/^\d+$/.test(id)) continue;
      const info = loadMatchInfo(id);
      const kd = String(info?.kickoff ?? "").slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(kd)) dates.add(kd);
    }
  }
  return [...dates].sort();
}
