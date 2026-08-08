/**
 * profiles 模块冒烟（v2 主键=名称）
 */
import {
  getTeamProfile,
  getTeamIndex,
  getLeagueProfile,
  resolveLeagueKey,
  resolveTeamKey,
  getProfileJsonSchema,
  REPO_ROOT,
} from '../modules/profiles/index.js';

function assert(c: unknown, m: string) {
  if (!c) throw new Error('FAIL: ' + m);
  console.log('  ok -', m);
}

console.log('REPO_ROOT', REPO_ROOT);

// 联赛：可读名主键 + 中文 resolve
assert(getLeagueProfile('England Premier League') !== null, 'league England Premier League');
assert(resolveLeagueKey('英超') === 'England Premier League', 'resolveLeagueKey 英超');
assert(resolveLeagueKey('德甲') === 'Germany Bundesliga', 'resolveLeagueKey 德甲');

// 球队：名称主键 + 中文 resolve
const idx = getTeamIndex();
assert(idx.n_teams > 0, 'team index');
const t = idx.teams.find((x) => x.name && x.n_games >= 15) ?? idx.teams[0];
assert(!!t.name, 'team index has name');
assert(getTeamProfile(t.name!) !== null, `team ${t.name}`);
assert(resolveTeamKey('AC米兰') === 'AC Milan', 'resolveTeamKey AC米兰');
assert(resolveTeamKey('__no_such__') === null, 'team miss');
assert(getProfileJsonSchema('team').title === 'TeamProfile', 'schema');

console.log('smoke-profiles OK');
