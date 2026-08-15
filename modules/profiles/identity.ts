/**
 * 业务映射：中文名/别名 → duckdb 实际名称（画像主键）
 *
 * 数据源：
 *   - modules/profiles/team_name_map.json   中文 → 英文（球队）
 *   - modules/profiles/league_name_map.json 中文 → 英文（联赛）
 *   - data/identity/aliases.json            补充别名（手改；netease_team_id 等）
 *
 * 链路：中文名 → 英文名 →（归一化对齐）→ duckdb 实际名称 → getTeamProfile(name)
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { identityPath } from './load.js';
import { getTeamIndex } from './team.js';
import { getLeagueIndex } from './league.js';

export type ResolveKind = 'team' | 'league';

export type IdentityFile = {
  schema_version?: string;
  note?: string;
  teams?: Record<string, { club_id?: string; key?: string; name?: string; status?: string; league_hint?: string } | string>;
  leagues?: Record<string, { competition_id?: string; key?: string; name?: string; status?: string } | string>;
  netease_team_id?: Record<string, { club_id?: string; key?: string; name?: string; status?: string } | string>;
};

let cache: IdentityFile | null = null;
let cacheMtime = 0;

// ── 两个 name_map（模块内人工维护真相源）──
const here = dirname(fileURLToPath(import.meta.url));
const MODULES_DIR = join(here, '..'); // modules/
let teamNameMap: Record<string, string> | null = null;
let leagueNameMap: Record<string, string> | null = null;

function loadNameMap(kind: 'team' | 'league'): Record<string, string> {
  if (kind === 'team' && teamNameMap) return teamNameMap;
  if (kind === 'league' && leagueNameMap) return leagueNameMap;
  const p = join(MODULES_DIR, 'profiles', `${kind}_name_map.json`);
  try {
    const raw = JSON.parse(readFileSync(p, 'utf-8')) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k.startsWith('_')) continue;
      if (typeof v === 'string' && v.trim()) out[k] = v.trim();
    }
    if (kind === 'team') teamNameMap = out;
    else leagueNameMap = out;
    return out;
  } catch {
    const empty: Record<string, string> = {};
    if (kind === 'team') teamNameMap = empty;
    else leagueNameMap = empty;
    return empty;
  }
}

/** 归一化：小写 + 去 fc/sg 等前后缀，用于模糊对齐 duckdb 实际名 */
function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/\b(fc|cf|afc|sc|sfc|fk|ifk|ffc|bk|djk|ka|ks|sk|if|ac|as|ss|ud|cd|rc|sv|sg|club|football|calcio|sporting|deportivo|fotballklubb|idrettslag|idrottsförening|idrottsföreningen|sportklub|sportklubb)\b/g, ' ')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

let teamNameNormIndex: { name: string; norm: string }[] | null = null;
function teamNormIndex(): { name: string; norm: string }[] {
  if (!teamNameNormIndex) {
    teamNameNormIndex = getTeamIndex()
      .teams.map((t) => ({ name: t.name ?? '', norm: t.name ? norm(t.name) : '' }))
      .filter((x) => x.name);
  }
  return teamNameNormIndex;
}

/** 英文名/别名 → duckdb 球队实际名称（精确 → 归一化单解 → null） */
function alignTeamName(en: string): string | null {
  if (!en) return null;
  const idx = getTeamIndex();
  const exact = idx.teams.find((t) => t.name?.toLowerCase() === en.toLowerCase());
  if (exact?.name) return exact.name;
  const n = norm(en);
  const hits = teamNormIndex().filter((x) => x.norm === n && x.name);
  const uniq = new Set(hits.map((x) => x.name));
  return uniq.size === 1 ? [...uniq][0] : null;
}

/** 中文名/别名 → 联赛可读名（精确 → 归一化单解 → null） */
function alignLeagueName(en: string): string | null {
  if (!en) return null;
  const idx = getLeagueIndex();
  const exact = idx.leagues.find((l) => l.name.toLowerCase() === en.toLowerCase());
  if (exact) return exact.name;
  const n = norm(en);
  const hits = idx.leagues.filter((l) => norm(l.name) === n);
  return hits.length === 1 ? hits[0].name : null;
}

function aliasesPath(): string {
  return identityPath('aliases.json');
}

function entryKey(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (typeof v === 'object') {
    const o = v as Record<string, string>;
    const k = o.name || o.club_id || o.competition_id || o.key;
    return k ? String(k) : null;
  }
  return null;
}

export function loadIdentity(force = false): IdentityFile {
  const p = aliasesPath();
  if (!existsSync(p)) {
    cache = { schema_version: '1.0.0', teams: {}, leagues: {}, netease_team_id: {} };
    return cache;
  }
  try {
    const mt = statSync(p).mtimeMs;
    if (!force && cache && mt === cacheMtime) return cache;
    cacheMtime = mt;
  } catch {
    /* ignore */
  }
  cache = JSON.parse(readFileSync(p, 'utf-8')) as IdentityFile;
  return cache;
}

/**
 * 球队：中文/别名/网易 teamId → duckdb 球队名称（画像主键）
 * 优先级：team_name_map > aliases.json(teams/netease) > 归一化对齐
 */
export function resolveTeamKey(alias: string): string | null {
  if (!alias?.trim()) return null;
  const raw = alias.trim();
  const map = loadNameMap('team');
  if (map[raw]) {
    const aligned = alignTeamName(map[raw]);
    if (aligned) return aligned;
    return map[raw]; // 有英文名但 duckdb 无画像 → 返回原值（查询会 miss）
  }

  const id = loadIdentity();
  if (/^\d+$/.test(raw) && id.netease_team_id?.[raw]) {
    const en = entryKey(id.netease_team_id[raw]);
    if (en) return alignTeamName(en) ?? en;
  }
  const teams = id.teams || {};
  if (teams[raw]) {
    const en = entryKey(teams[raw]);
    if (en) return alignTeamName(en) ?? en;
  }
  const lower = raw.toLowerCase();
  for (const [k, v] of Object.entries(teams)) {
    if (k.toLowerCase() === lower) {
      const en = entryKey(v);
      if (en) return alignTeamName(en) ?? en;
    }
  }
  // 直接拿英文名/别名尝试对齐（如 'AC Milan'）
  return alignTeamName(raw);
}

/** 联赛：中文名 → 联赛可读名（画像主键） */
export function resolveLeagueKey(alias: string): string | null {
  if (!alias?.trim()) return null;
  const raw = alias.trim();
  const map = loadNameMap('league');
  if (map[raw]) {
    const aligned = alignLeagueName(map[raw]);
    if (aligned) return aligned;
    return map[raw];
  }

  const id = loadIdentity();
  const leagues = id.leagues || {};
  if (leagues[raw]) {
    const en = entryKey(leagues[raw]);
    if (en) return alignLeagueName(en) ?? en;
  }
  const lower = raw.toLowerCase();
  for (const [k, v] of Object.entries(leagues)) {
    if (k.toLowerCase() === lower) {
      const en = entryKey(v);
      if (en) return alignLeagueName(en) ?? en;
    }
  }
  return alignLeagueName(raw);
}

export function resolveKey(kind: ResolveKind, alias: string): string | null {
  return kind === 'team' ? resolveTeamKey(alias) : resolveLeagueKey(alias);
}

/** miss 时追加 pending */
export function appendPending(payload: {
  raw: string;
  kind?: ResolveKind;
  league?: string;
  extra?: Record<string, unknown>;
}): void {
  const p = identityPath('pending.jsonl');
  mkdirSync(dirname(p), { recursive: true });
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    kind: payload.kind ?? 'team',
    raw: payload.raw,
    league: payload.league ?? null,
    ...payload.extra,
  });
  appendFileSync(p, line + '\n', 'utf-8');
}
