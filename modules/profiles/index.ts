/**
 * profiles 模块 · 本仓内部模块（非独立 npm 包）
 *
 *   import {
 *     getTeamProfile, getLeagueProfile,
 *     resolveTeamKey, resolveLeagueKey,
 *     getProfileJsonSchema,
 *   } from './modules/profiles/index.js';
 *
 * 主键 = duckdb 实际名称：
 *   - 球队：clubs.name / games.club_name（如 "AC Milan"）
 *   - 联赛：country + title(name)（如 "England Premier League"）
 * 中文 → 英文：modules/profiles/team_name_map.json / league_name_map.json
 *
 * 数据：data/profiles/  +  data/identity/
 * 重建：python modules/profiles/train/build_*.py
 */

export {
  DATA_DIR,
  REPO_ROOT,
  loadJson,
  loadProfileJson,
  profilePath,
  profileExists,
  identityPath,
} from './load.js';

export {
  getTeamProfile,
  getTeamIndex,
  getTeamNameExt,
  listTeamNames,
  type TeamProfile,
  type TeamIndex,
  type TeamIndexEntry,
  type TeamNameExt,
} from './team.js';

export {
  getLeagueProfile,
  getLeagueIndex,
  getLeagueNameExt,
  resolveLeagueName,
  listLeagueNames,
  type LeagueProfile,
  type LeagueIndex,
  type LeagueIndexEntry,
  type LeagueNameExt,
} from './league.js';

export {
  loadIdentity,
  resolveTeamKey,
  resolveLeagueKey,
  resolveKey,
  appendPending,
  type IdentityFile,
  type ResolveKind,
} from './identity.js';

export {
  LeagueProfileSchema,
  TeamProfileSchema,
  ProfileSchemas,
  getProfileJsonSchema,
  listProfileJsonSchemas,
  type ProfileSchemaKind,
} from './scheme/index.js';

export {
  getTeamTags,
  type TeamTag,
} from './tags.js';
