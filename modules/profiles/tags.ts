/**
 * 球队风格标签推导（v2 画像 → tags）
 *
 * 输入：build_team_profiles.py 产出的画像对象（attack/defense/tactics/match_shape/splits/results/meta）
 * 输出：{ label, description, polarity, color }[]（颜色语义：绿=正向 红=负向 灰=中性）
 *
 * 阈值多数用「联盟基线 ± 偏移」或绝对占比，league 画像提供 gpg/gcg 基线。
 */
export type TeamTag = {
  label: string;
  description: string;
  polarity: 'positive' | 'negative' | 'neutral';
  color: string;
};

const GREEN = '#2e7d32';
const RED = '#c62828';
const GRAY = '#757575';

type P = any;

const share = (by: Record<string, { share?: number }> | undefined, key: string): number =>
  by?.[key]?.share ?? 0;

/** 从球队画像推导 tags（纯函数；league 基线可空） */
export function getTeamTags(p: P, leagueBase?: { gpg?: number; gcg?: number }): TeamTag[] {
  const tags: TeamTag[] = [];
  const att = p?.attack || {};
  const dfn = p?.defense || {};
  const tac = p?.tactics || {};
  const ms = p?.match_shape || {};
  const res = p?.results || {};
  const n = p?.meta?.n_games ?? res.n ?? 0;
  if (!n) return tags;

  const back35 = tac.back3_or_5_rate ?? 0;
  const b = (k: string) => share(att.by_bucket, k);
  const db = (k: string) => share(dfn.by_bucket, k);

  // 5后卫死守 / 三后卫体系
  if (back35 >= 0.6) {
    tags.push({
      label: '三/五后卫体系',
      description: '三/五后卫阵型占比高，偏防守收缩或边翼卫推进',
      polarity: 'neutral',
      color: GRAY,
    });
  }

  // 闪击型：0-15 进球占比
  if (b('0-15') >= 0.25 && att.goals_per_game >= 1.0) {
    tags.push({
      label: '闪击型',
      description: '开场15分钟内进球占比高，抢开局能力强',
      polarity: 'positive',
      color: GREEN,
    });
  }

  // 后程发力：76+ 进球占比
  if (b('76-90+') >= 0.25 && att.goals_per_game >= 1.0) {
    tags.push({
      label: '后程发力',
      description: '76分钟后进球占比高，体能或换人后冲击力强',
      polarity: 'positive',
      color: GREEN,
    });
  }

  // 晚节不保：76+ 失球占比
  if (db('76-90+') >= 0.25 && dfn.conceded_per_game >= 1.0) {
    tags.push({
      label: '晚节不保',
      description: '76分钟后失球占比高，比赛末段防守易松动',
      polarity: 'negative',
      color: RED,
    });
  }

  // 点球依赖
  if ((att.penalty_share ?? 0) >= 0.15 && (att.penalty_n ?? 0) >= 3) {
    tags.push({
      label: '点球依赖',
      description: '点球进球占比高，运动战破门能力有限',
      polarity: 'neutral',
      color: GRAY,
    });
  }

  // 定位球强（角球/任意球助攻占比）
  if ((att.set_piece_share ?? 0) >= 0.2 && (att.set_piece_n ?? 0) >= 3) {
    tags.push({
      label: '定位球战术强',
      description: '定位球进球占比高，擅长角球/任意球得分',
      polarity: 'positive',
      color: GREEN,
    });
  }

  // 头球威胁
  if ((att.header_share ?? 0) >= 0.25 && (att.header_n ?? 0) >= 3) {
    tags.push({
      label: '高空轰炸',
      description: '头球进球占比高，制空和传中威胁大',
      polarity: 'positive',
      color: GREEN,
    });
  }

  // 制空弱：头球失球占比
  if ((dfn.header_share ?? 0) >= 0.3) {
    tags.push({
      label: '制空弱',
      description: '头球失球占比高，空中防守薄弱',
      polarity: 'negative',
      color: RED,
    });
  }

  // 主场龙
  const hg = p?.splits?.home?.avg_gf ?? null;
  const ag = p?.splits?.away?.avg_gf ?? null;
  if (hg != null && ag != null && hg - ag >= 0.4) {
    tags.push({
      label: '主场龙',
      description: '主场场均进球显著高于客场，主场依赖度高',
      polarity: 'positive',
      color: GREEN,
    });
  }

  // 客场虫
  const hga = p?.splits?.home?.avg_ga ?? null;
  const aga = p?.splits?.away?.avg_ga ?? null;
  if (hga != null && aga != null && aga - hga >= 0.4) {
    tags.push({
      label: '客场虫',
      description: '客场场均失球显著高于主场，客场防线脆弱',
      polarity: 'negative',
      color: RED,
    });
  }

  // 进攻强 / 防守稳 / 大漏勺（依赖联赛基线）
  if (leagueBase?.gpg != null && att.goals_per_game >= leagueBase.gpg + 0.4) {
    tags.push({
      label: '进攻强',
      description: '场均进球显著高于联赛均值',
      polarity: 'positive',
      color: GREEN,
    });
  }
  if (leagueBase?.gcg != null && dfn.conceded_per_game <= leagueBase.gcg - 0.4) {
    tags.push({
      label: '防守稳',
      description: '场均失球显著低于联赛均值',
      polarity: 'positive',
      color: GREEN,
    });
  }
  if (leagueBase?.gcg != null && dfn.conceded_per_game >= leagueBase.gcg + 0.4) {
    tags.push({
      label: '大漏勺',
      description: '场均失球显著高于联赛均值，防线漏洞多',
      polarity: 'negative',
      color: RED,
    });
  }

  // 大球制造机 / 沉闷（全场总进球）
  if (ms.avg_total_goals != null && ms.avg_total_goals >= 3.2) {
    tags.push({
      label: '大球制造机',
      description: '场均总进球高，比赛进球数偏多',
      polarity: 'neutral',
      color: GRAY,
    });
  }
  if (ms.avg_total_goals != null && ms.avg_total_goals <= 2.0) {
    tags.push({
      label: '进球荒',
      description: '场均总进球低，比赛进球数偏少',
      polarity: 'neutral',
      color: GRAY,
    });
  }

  return tags;
}
