/**
 * modules/profiles/attach.ts —— 画像挂载公共模块
 * 从 scripts/pipeline.ts 抽取（enrich-signals.mjs / build-jc-pages.mjs 共用）
 * 输入：home/away 中文队名 + league 中文联赛名 → row.team_profile / row.club_profile / row.matchup
 */
import { resolveTeamKey, resolveLeagueKey } from "./identity.js";
import { getTeamProfile } from "./team.js";
import { getLeagueProfile } from "./league.js";
import { getTeamTags } from "./tags.js";
import { dcMatchup } from "./dc.js";

export function attachProfiles(row: any, home: string, away: string, league: string): any {
  const leagueKey = resolveLeagueKey(league);
  row.league_name = leagueKey;
  const leagueProf: any = leagueKey ? getLeagueProfile(leagueKey) : null;

  const toTeamSide = (name: string) => {
    const key = resolveTeamKey(name);
    if (!key) return null;
    const p: any = getTeamProfile(key);
    if (!p?.results) return null;
    const r = p.results;
    const tac = p.tactics || {};
    const formRate = tac.formation_rate || {};
    let formation = "—";
    let best = -1;
    for (const [f, rate] of Object.entries(formRate)) {
      if (typeof rate === "number" && rate > best) { best = rate; formation = f; }
    }
    const lr = leagueProf?.results;
    const leagueBase = lr ? { gpg: lr.avg_home_goals ?? null, gcg: lr.avg_away_goals ?? null } : undefined;
    const tags = getTeamTags(p, leagueBase);
    const bucketPct = (by: Record<string, { share?: number }> | undefined) => {
      if (!by) return {};
      const o: Record<string, number> = {};
      for (const [k, v] of Object.entries(by)) if (v?.share != null) o[k] = +(v.share * 100).toFixed(1);
      return o;
    };
    const att = p.attack || {};
    const dfn = p.defense || {};
    const ms = p.match_shape || {};
    const sp = p.splits || {};
    const homeSplit = sp.home || {};
    const awaySplit = sp.away || {};
    const pct100 = (v: number | null | undefined) => (v == null ? null : +(v * 100).toFixed(1));
    return {
      team_name: key,
      name,
      formation,
      gpg: r.avg_gf,
      gcg: r.avg_ga,
      cs_pct: pct100(r.clean_sheet_rate),
      back5_pct: tac.back3_or_5_rate ?? null,
      n: p.meta?.n_games ?? r.n,
      attack_by_time: bucketPct(att.by_bucket),
      defense_by_time: bucketPct(dfn.by_bucket),
      tags,
      win_rate: pct100(r.win_rate),
      draw_rate: pct100(r.draw_rate),
      loss_rate: pct100(r.loss_rate),
      ppg: r.ppg,
      fts_rate: pct100(r.failed_to_score_rate),
      btts_rate: pct100(r.btts_rate),
      over25: ms.over_rate?.over25 != null ? +(ms.over_rate.over25 * 100).toFixed(1) : null,
      over35: ms.over_rate?.over35 != null ? +(ms.over_rate.over35 * 100).toFixed(1) : null,
      over45: ms.over_rate?.over45 != null ? +(ms.over_rate.over45 * 100).toFixed(1) : null,
      attack: {
        goals_per_game: att.goals_per_game ?? null,
        first_half_share: pct100(att.first_half_share),
        late_share: pct100(att.late_share),
        header_share: pct100(att.header_share),
        penalty_share: pct100(att.penalty_share),
        set_piece_share: pct100(att.set_piece_share),
        top1_share: pct100(att.goals_top1_share),
        top_scorers: (att.top_scorers ?? []).slice(0, 3).map((s: any) => ({
          name: s?.name ?? "—", goals: s?.goals ?? 0, share: pct100(s?.share),
        })),
      },
      defense: {
        conceded_per_game: dfn.conceded_per_game ?? null,
        late_share: pct100(dfn.late_share),
        header_share: pct100(dfn.header_share),
        penalty_share: pct100(dfn.penalty_share),
      },
      match_shape: {
        avg_total_goals: ms.avg_total_goals ?? null,
        over25: ms.over_rate?.over25 != null ? +(ms.over_rate.over25 * 100).toFixed(1) : null,
        over35: ms.over_rate?.over35 != null ? +(ms.over_rate.over35 * 100).toFixed(1) : null,
        one_goal_rate: pct100(ms.one_goal_games_rate),
        blowout_win_rate: pct100(ms.blowout_win_rate),
        top_scores: (ms.top_scores ?? []).slice(0, 5).map((s: any) => ({
          score: s?.score ?? "—", n: s?.n ?? 0, rate: pct100(s?.rate),
        })),
      },
      splits: {
        home: {
          n: homeSplit.n ?? null, ppg: homeSplit.ppg ?? null,
          win_rate: homeSplit.win_rate != null ? pct100(homeSplit.win_rate)
            : (homeSplit.n ? +(((homeSplit.wins ?? 0) / homeSplit.n) * 100).toFixed(1) : null),
          avg_gf: homeSplit.avg_gf ?? null, avg_ga: homeSplit.avg_ga ?? null,
        },
        away: {
          n: awaySplit.n ?? null, ppg: awaySplit.ppg ?? null,
          win_rate: awaySplit.win_rate != null ? pct100(awaySplit.win_rate)
            : (awaySplit.n ? +(((awaySplit.wins ?? 0) / awaySplit.n) * 100).toFixed(1) : null),
          avg_gf: awaySplit.avg_gf ?? null, avg_ga: awaySplit.avg_ga ?? null,
        },
      },
    };
  };

  row.home_c = resolveTeamKey(home);
  row.away_c = resolveTeamKey(away);
  row.team_profile = { home: toTeamSide(home), away: toTeamSide(away) };
  row.matchup = [];
  row.dc_model = dcMatchup(row.home_c, row.away_c);

  const lr = leagueProf?.results;
  const lt = leagueProf?.totals as any;
  const ls = leagueProf?.scorelines as any;
  const ltm = leagueProf?.timing as any;
  const lc = leagueProf?.competitiveness as any;
  row.club_profile = leagueProf && lr
    ? {
        league_name: leagueKey,
        n: leagueProf.meta?.n_games ?? null,
        home_win: lr.home_win ?? null,
        draw: lr.draw ?? null,
        away_win: lr.away_win ?? null,
        home_points_per_game: lr.home_points_per_game ?? null,
        avg_home_goals: lr.avg_home_goals ?? null,
        avg_away_goals: lr.avg_away_goals ?? null,
        avg_total_goals: lr.avg_total_goals ?? null,
        clean_sheet_home: lr.clean_sheet_home ?? null,
        clean_sheet_away: lr.clean_sheet_away ?? null,
        btts: lr.btts ?? null,
        over05: lt?.over05 ?? null,
        over15: lt?.over15 ?? null,
        over25: lt?.over25 ?? null,
        over35: lt?.over35 ?? null,
        over45: lt?.over45 ?? null,
        one_goal_games: ls?.one_goal_games ?? null,
        blowout_ge3: ls?.blowout_ge3 ?? null,
        top_scores: (ls?.top ?? []).slice(0, 5).map((s: any) => ({
          score: s?.score ?? "—", share: s?.share != null ? +(s.share * 100).toFixed(1) : null,
        })),
        goal_buckets: Object.entries((ltm?.goal_share_by_bucket as any) ?? {}).map(([label, v]: any) => ({
          label, v: v != null ? +(v * 100).toFixed(1) : null,
        })),
        first_half_goal_share: ltm?.first_half_goal_share != null ? +(ltm.first_half_goal_share * 100).toFixed(1) : null,
        late_goal_match_rate: ltm?.late_goal_match_rate != null ? +(ltm.late_goal_match_rate * 100).toFixed(1) : null,
        avg_position_gap: lc?.avg_position_gap ?? null,
        upset_rate: lc?.upset_rate != null ? +(lc.upset_rate * 100).toFixed(1) : null,
        avg_total_goals_2: lr.avg_total_goals ?? null,
      }
    : null;
  return row;
}
