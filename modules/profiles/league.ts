/**
 * 联赛画像查询：主键 = 联赛可读名（duckdb competitions country + title(name)，
 * 如 "England Premier League"）。不再使用 competition_id（GB1 等）。
 * 中文/别名 → 名称见 data/identity/aliases.json 与 modules/profiles/league_name_map.json。
 */
import { loadProfileJson, profileExists } from './load.js';

export type LeagueProfile = Record<string, unknown> & {
  schema_version?: string;
  league?: {
    name?: string | null;
    country_name?: string | null;
    type?: string | null;
  };
  meta?: { n_games?: number; status?: string };
};

export type LeagueIndexEntry = {
  name: string;
  file: string;
  country_name?: string | null;
  n_games: number;
  status: string;
};

export type LeagueIndex = {
  schema_version: string;
  profile_kind: string;
  n_leagues: number;
  leagues: LeagueIndexEntry[];
};

export type LeagueNameExt = {
  name?: string | null;
  country_name?: string | null;
  name_display?: string | null;
  zh?: string | null;
  aliases?: string[];
};

let indexCache: LeagueIndex | null = null;
let namesCache: { leagues?: Record<string, LeagueNameExt> } | null = null;
const profileCache = new Map<string, LeagueProfile | null>();

export function getLeagueIndex(): LeagueIndex {
  if (!indexCache) {
    indexCache = loadProfileJson<LeagueIndex>('league', 'index.json');
  }
  return indexCache;
}

export function getLeagueNameExt(leagueName: string): LeagueNameExt | null {
  if (!leagueName) return null;
  if (!namesCache) {
    try {
      namesCache = loadProfileJson('league', 'extensions', 'names.json');
    } catch {
      namesCache = { leagues: {} };
    }
  }
  return namesCache?.leagues?.[String(leagueName)] ?? null;
}

/** 按联赛可读名取画像 */
export function getLeagueProfile(leagueName: string): LeagueProfile | null {
  if (!leagueName) return null;
  const id = String(leagueName);
  if (profileCache.has(id)) return profileCache.get(id)!;
  if (!profileExists('league', 'by_name', `${id}.json`)) {
    profileCache.set(id, null);
    return null;
  }
  try {
    const p = loadProfileJson<LeagueProfile>('league', 'by_name', `${id}.json`);
    profileCache.set(id, p);
    return p;
  } catch {
    profileCache.set(id, null);
    return null;
  }
}

/**
 * 用别名/中文名反查联赛可读名（读 extensions/names + index.name）。
 * 精确匹配，大小写不敏感。
 */
export function resolveLeagueName(nameOrAlias: string): string | null {
  if (!nameOrAlias) return null;
  const q = nameOrAlias.trim().toLowerCase();
  const idx = getLeagueIndex();
  for (const L of idx.leagues) {
    if ((L.name || '').toLowerCase() === q) return L.name;
  }
  // ensure names loaded
  getLeagueNameExt('England Premier League');
  const leagues = namesCache?.leagues || {};
  for (const [id, ext] of Object.entries(leagues)) {
    if ((ext.zh || '').toLowerCase() === q) return id;
    if ((ext.name_display || '').toLowerCase() === q) return id;
    if ((ext.name || '').toLowerCase() === q) return id;
    for (const a of ext.aliases || []) {
      if (a.toLowerCase() === q) return id;
    }
  }
  return null;
}

export function listLeagueNames(): string[] {
  return getLeagueIndex().leagues.map((l) => l.name);
}
