/**
 * 球队画像查询：主键 = 球队名称（duckdb games.club_name / clubs.name，如 "AC Milan"）。
 * 不再使用 club_id。中文/别名 → 名称见 data/identity/aliases.json 与 modules/profiles/team_name_map.json。
 */
import { loadProfileJson, profileExists } from './load.js';

export type TeamProfile = Record<string, unknown> & {
  schema_version?: string;
  team?: { name?: string | null; league?: string | null };
  meta?: { n_games?: number; status?: string };
};

export type TeamIndexEntry = {
  name: string | null;
  file: string;
  league?: string | null;
  n_games: number;
  status: string;
};

export type TeamIndex = {
  schema_version: string;
  profile_kind: string;
  n_teams: number;
  teams: TeamIndexEntry[];
};

export type TeamNameExt = {
  name?: string | null;
  name_display?: string | null;
  zh?: string | null;
  aliases?: string[];
};

let indexCache: TeamIndex | null = null;
let namesCache: { teams?: Record<string, TeamNameExt> } | null = null;
const profileCache = new Map<string, TeamProfile | null>();

export function getTeamIndex(): TeamIndex {
  if (!indexCache) {
    indexCache = loadProfileJson<TeamIndex>('team', 'index.json');
  }
  return indexCache;
}

export function getTeamNameExt(teamName: string): TeamNameExt | null {
  if (!teamName) return null;
  if (!namesCache) {
    try {
      namesCache = loadProfileJson('team', 'extensions', 'names.json');
    } catch {
      namesCache = { teams: {} };
    }
  }
  return namesCache?.teams?.[String(teamName)] ?? null;
}

/** 按球队名称取画像；不存在返回 null */
export function getTeamProfile(teamName: string): TeamProfile | null {
  if (!teamName) return null;
  const id = String(teamName);
  if (profileCache.has(id)) return profileCache.get(id)!;
  if (!profileExists('team', 'by_name', `${id}.json`)) {
    profileCache.set(id, null);
    return null;
  }
  try {
    const p = loadProfileJson<TeamProfile>('team', 'by_name', `${id}.json`);
    profileCache.set(id, p);
    return p;
  } catch {
    profileCache.set(id, null);
    return null;
  }
}

/** 列出 index 中全部球队名称 */
export function listTeamNames(): string[] {
  return getTeamIndex().teams.map((t) => t.name ?? '').filter(Boolean);
}
