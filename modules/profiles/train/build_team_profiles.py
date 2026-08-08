#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build_team_profiles.py — 球队画像 v2（纯 DuckDB → 本地 JSON 查表）

主键：**球队名称**（clubs.name，duckdb 实际名称），不再使用 club_id。
窗口：最近 N 场完赛（默认 50，config）
解读：原始计数/比率进 by_name；tags 由业务层做

用法（在仓库根目录）：
  python modules/profiles/train/build_team_profiles.py
  python modules/profiles/train/build_team_profiles.py --db path.duckdb --limit 20
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone

try:
    import duckdb
except ImportError as e:
    raise SystemExit("需要 duckdb：pip install duckdb") from e

HERE = os.path.dirname(os.path.abspath(__file__))
# modules/profiles/train -> repo root
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
DEFAULT_OUT = os.path.join(REPO_ROOT, "data", "profiles", "team")
DEFAULT_CFG = os.path.join(DEFAULT_OUT, "config", "team_profile.json")

DB_CANDIDATES = [
    os.environ.get("DC_DB_PATH"),
    os.path.join(REPO_ROOT, ".data", "transfermarkt-datasets.duckdb"),
]

SCHEMA_VERSION = "2.0.0"


def resolve_db(cli: str | None) -> str:
    if cli:
        if not os.path.isfile(cli):
            raise SystemExit(f"duckdb 不存在: {cli}")
        return cli
    for p in DB_CANDIDATES:
        if p and os.path.isfile(p):
            return p
    raise SystemExit("未找到 duckdb，请 --db 或 DC_DB_PATH")


def safe_filename(name: str | None) -> str:
    """主键=球队名称；文件名做非法字符安全化（仅用于落盘，不改变主键本身）。"""
    if not name:
        return "__unnamed__"
    s = re.sub(r'[\\/:*?"<>|]', "-", name)
    s = s.strip()
    return s if s else "__unnamed__"


def roundf(x: float | None, n: int = 4) -> float | None:
    if x is None:
        return None
    if isinstance(x, float) and (math.isnan(x) or math.isinf(x)):
        return None
    return round(float(x), n)


def safe_div(a: float, b: float) -> float | None:
    if not b:
        return None
    return a / b


def rate(a: int, b: int) -> float | None:
    return roundf(safe_div(a, b))


def minute_bucket(m: int | None, buckets: list[dict]) -> str | None:
    if m is None or m < 0:
        return None
    for b in buckets:
        if b["min"] <= m <= b["max"]:
            return b["key"]
    return None


def over_key(line: float) -> str:
    # 1.5 -> over15
    return "over" + str(line).replace(".", "")


def is_back3_or_5(formation: str | None, prefixes: list[str]) -> bool:
    if not formation:
        return False
    f = formation.strip()
    for p in prefixes:
        if f.startswith(p + "-") or f.startswith(p + " "):
            return True
        if f == p:
            return True
    return bool(re.match(r"^[35](-|\b)", f))


def desc_hit(desc: str, keywords: list[str]) -> bool:
    if not desc:
        return False
    for k in keywords:
        if k in desc:
            return True
    return False


def empty_split() -> dict:
    return {
        "n": 0,
        "wins": 0,
        "draws": 0,
        "losses": 0,
        "ppg": None,
        "goals_for": 0,
        "goals_against": 0,
        "avg_gf": None,
        "avg_ga": None,
        "clean_sheets": 0,
        "clean_sheet_rate": None,
        "btts": 0,
        "btts_rate": None,
        "avg_total_goals": None,
        "over_rate": {},
    }


def finalize_split(s: dict, over_lines: list[float]) -> dict:
    n = s["n"]
    if n <= 0:
        s["over_rate"] = {over_key(L): None for L in over_lines}
        return s
    pts = s["wins"] * 3 + s["draws"]
    s["ppg"] = roundf(pts / n)
    s["avg_gf"] = roundf(s["goals_for"] / n)
    s["avg_ga"] = roundf(s["goals_against"] / n)
    s["clean_sheet_rate"] = rate(s["clean_sheets"], n)
    s["btts_rate"] = rate(s["btts"], n)
    tot = s["goals_for"] + s["goals_against"]
    s["avg_total_goals"] = roundf(tot / n)
    # over counts stored temporarily
    oc = s.pop("_over_counts", Counter())
    s["over_rate"] = {over_key(L): rate(oc.get(L, 0), n) for L in over_lines}
    return s


def add_to_split(s: dict, own: int, opp: int, over_lines: list[float]) -> None:
    s["n"] += 1
    if own > opp:
        s["wins"] += 1
    elif own == opp:
        s["draws"] += 1
    else:
        s["losses"] += 1
    s["goals_for"] += own
    s["goals_against"] += opp
    if opp == 0:
        s["clean_sheets"] += 1
    if own > 0 and opp > 0:
        s["btts"] += 1
    total = own + opp
    if "_over_counts" not in s:
        s["_over_counts"] = Counter()
    for L in over_lines:
        thr = int(math.floor(L)) + 1
        if total >= thr:
            s["_over_counts"][L] += 1


def compute_team(
    club_id: str,
    club_name: str | None,
    league_name: str | None,
    games: list[dict],
    events_by_game: dict[str, list],
    appearances_goals: dict[tuple, int],
    player_names: dict[int, str],
    cfg: dict,
) -> dict:
    over_lines = list(cfg["totals"]["over_lines"])
    buckets = cfg["goal_buckets"]
    blowout = int(cfg.get("blowout_goal_diff", 3))
    top_k = int(cfg.get("top_scores_k", 5))
    scorers_k = int(cfg.get("top_scorers_k", 5))
    parse = cfg.get("parse") or {}
    prefixes = cfg.get("back3_or_5_prefixes") or ["3", "5"]
    min_ok = int(cfg["status"]["min_games_ok"])
    min_thin = int(cfg["status"]["min_games_thin"])
    table_cfg = cfg.get("table_split") or {}
    min_gap = int(table_cfg.get("min_gap", 1))

    n = len(games)
    if n == 0:
        status = "empty"
    elif n < min_ok:
        status = "thin"
    else:
        status = "ok"

    wins = draws = losses = 0
    gf = ga = 0
    cs = fts = btts_n = 0
    over_c = Counter()
    exact_tot = Counter()
    score_c = Counter()
    one_goal = blow_w = blow_l = 0

    # attack / defense event stats
    gf_bucket = Counter()
    ga_bucket = Counter()
    gf_header = gf_pen = gf_sp = 0
    ga_header = ga_pen = 0
    n_gf_ev = n_ga_ev = 0
    late_key = "76-90+"

    form_c = Counter()
    form_home = Counter()
    form_away = Counter()
    form_n = form_home_n = form_away_n = 0
    back35 = 0

    cov_form = cov_ev = cov_line = cov_pos = 0

    split_home = empty_split()
    split_away = empty_split()
    split_dom = empty_split()
    vs_stronger = empty_split()
    vs_weaker = empty_split()

    dates = []
    scorer_goals = Counter()  # player_id -> goals in window via events or appearances

    for g in games:
        own, opp = int(g["own_goals"]), int(g["opp_goals"])
        total = own + opp
        dates.append(g["date"])
        if own > opp:
            wins += 1
            if own - opp >= blowout:
                blow_w += 1
        elif own == opp:
            draws += 1
        else:
            losses += 1
            if opp - own >= blowout:
                blow_l += 1
        gf += own
        ga += opp
        if opp == 0:
            cs += 1
        if own == 0:
            fts += 1
        if own > 0 and opp > 0:
            btts_n += 1
        for L in over_lines:
            thr = int(math.floor(L)) + 1
            if total >= thr:
                over_c[L] += 1
        if total >= 7:
            exact_tot["7+"] += 1
        else:
            exact_tot[str(total)] += 1
        score_c[f"{own}-{opp}"] += 1
        if abs(own - opp) == 1:
            one_goal += 1

        hosting = g["hosting"]
        if hosting == "Home":
            add_to_split(split_home, own, opp, over_lines)
        else:
            add_to_split(split_away, own, opp, over_lines)
        if g.get("comp_type") == "domestic_league":
            add_to_split(split_dom, own, opp, over_lines)

        op, oo = g.get("own_pos"), g.get("opp_pos")
        if table_cfg.get("enabled", True) and op is not None and oo is not None:
            cov_pos += 1
            gap = abs(int(op) - int(oo))
            if gap >= min_gap:
                # smaller position number = better
                if int(oo) < int(op):
                    add_to_split(vs_stronger, own, opp, over_lines)  # opp better rank
                elif int(op) < int(oo):
                    add_to_split(vs_weaker, own, opp, over_lines)

        # formation (this team's)
        form = g.get("own_formation")
        if form:
            cov_form += 1
            form_n += 1
            form_c[form] += 1
            if is_back3_or_5(form, prefixes):
                back35 += 1
            if hosting == "Home":
                form_home_n += 1
                form_home[form] += 1
            else:
                form_away_n += 1
                form_away[form] += 1

        # events
        gid = str(g["game_id"])
        evs = events_by_game.get(gid, [])
        if evs:
            cov_ev += 1
        for e in evs:
            if e["type"] != "Goals":
                continue
            minute = e["minute"]
            desc = e.get("description") or ""
            b = minute_bucket(minute, buckets)
            is_own = str(e.get("club_id")) == str(club_id)
            if is_own:
                n_gf_ev += 1
                if b:
                    gf_bucket[b] += 1
                if desc_hit(desc, parse.get("header") or []):
                    gf_header += 1
                if desc_hit(desc, parse.get("penalty") or []):
                    gf_pen += 1
                if desc_hit(desc, parse.get("set_piece_assist") or []):
                    gf_sp += 1
                pid = e.get("player_id")
                if pid is not None:
                    scorer_goals[int(pid)] += 1
            else:
                n_ga_ev += 1
                if b:
                    ga_bucket[b] += 1
                if desc_hit(desc, parse.get("header") or []):
                    ga_header += 1
                if desc_hit(desc, parse.get("penalty") or []):
                    ga_pen += 1

    # if event scorers empty, fallback appearances aggregation already passed in
    if not scorer_goals and appearances_goals:
        scorer_goals = appearances_goals

    def bucket_obj(counter: Counter, total: int) -> dict:
        out = {}
        for b in buckets:
            k = b["key"]
            c = int(counter.get(k, 0))
            out[k] = {"n": c, "share": rate(c, total) if total else None}
        return out

    date_from = min(dates) if dates else None
    date_to = max(dates) if dates else None
    if isinstance(date_from, datetime):
        date_from = date_from.date()
    if isinstance(date_to, datetime):
        date_to = date_to.date()

    n_home = split_home["n"]
    n_away = split_away["n"]
    n_dom = split_dom["n"]

    results = {
        "n": n,
        "wins": wins,
        "draws": draws,
        "losses": losses,
        "win_rate": rate(wins, n),
        "draw_rate": rate(draws, n),
        "loss_rate": rate(losses, n),
        "points": wins * 3 + draws,
        "ppg": roundf((wins * 3 + draws) / n) if n else None,
        "goals_for": gf,
        "goals_against": ga,
        "avg_gf": roundf(gf / n) if n else None,
        "avg_ga": roundf(ga / n) if n else None,
        "avg_gd": roundf((gf - ga) / n) if n else None,
        "clean_sheets": cs,
        "clean_sheet_rate": rate(cs, n),
        "failed_to_score": fts,
        "failed_to_score_rate": rate(fts, n),
        "btts": btts_n,
        "btts_rate": rate(btts_n, n),
        "vs_stronger": finalize_split(vs_stronger, over_lines) if vs_stronger["n"] else None,
        "vs_weaker": finalize_split(vs_weaker, over_lines) if vs_weaker["n"] else None,
    }

    late_gf = gf_bucket.get(late_key, 0)
    late_ga = ga_bucket.get(late_key, 0)
    first_keys = ["0-15", "16-30", "31-45"]
    first_gf = sum(gf_bucket.get(k, 0) for k in first_keys)

    top_scorers = []
    for pid, goals in scorer_goals.most_common(scorers_k):
        top_scorers.append(
            {
                "player_id": pid,
                "name": player_names.get(pid),
                "goals": goals,
                "share": rate(goals, n_gf_ev if n_gf_ev else sum(scorer_goals.values())),
            }
        )
    top1_share = None
    tot_sc = sum(scorer_goals.values()) or n_gf_ev
    if scorer_goals and tot_sc:
        top1_share = rate(scorer_goals.most_common(1)[0][1], tot_sc)

    attack = {
        "n_goal_events": n_gf_ev,
        "goals_per_game": roundf(n_gf_ev / n) if n else None,
        "by_bucket": bucket_obj(gf_bucket, n_gf_ev),
        "first_half_n": first_gf,
        "first_half_share": rate(first_gf, n_gf_ev),
        "late_n": late_gf,
        "late_share": rate(late_gf, n_gf_ev),
        "header_n": gf_header,
        "header_share": rate(gf_header, n_gf_ev),
        "penalty_n": gf_pen,
        "penalty_share": rate(gf_pen, n_gf_ev),
        "set_piece_n": gf_sp,
        "set_piece_share": rate(gf_sp, n_gf_ev),
        "top_scorers": top_scorers,
        "goals_top1_share": top1_share,
    }

    defense = {
        "n_conceded_events": n_ga_ev,
        "conceded_per_game": roundf(n_ga_ev / n) if n else None,
        "by_bucket": bucket_obj(ga_bucket, n_ga_ev),
        "late_n": late_ga,
        "late_share": rate(late_ga, n_ga_ev),
        "header_n": ga_header,
        "header_share": rate(ga_header, n_ga_ev),
        "penalty_n": ga_pen,
        "penalty_share": rate(ga_pen, n_ga_ev),
    }

    over_rate = {over_key(L): rate(over_c[L], n) for L in over_lines}
    exact_n = {k: int(exact_tot.get(k, 0)) for k in ["0", "1", "2", "3", "4", "5", "6", "7+"]}
    exact_rate = {k: rate(exact_n[k], n) for k in exact_n}
    top_scores = [
        {"score": sc, "n": c, "rate": rate(c, n)} for sc, c in score_c.most_common(top_k)
    ]

    match_shape = {
        "avg_total_goals": roundf((gf + ga) / n) if n else None,
        "exact_total": exact_n,
        "exact_total_rate": exact_rate,
        "over_rate": over_rate,
        "top_scores": top_scores,
        "one_goal_games_n": one_goal,
        "one_goal_games_rate": rate(one_goal, n),
        "blowout_win_n": blow_w,
        "blowout_win_rate": rate(blow_w, n),
        "blowout_loss_n": blow_l,
        "blowout_loss_rate": rate(blow_l, n),
    }

    def form_rate_map(counter: Counter, nn: int) -> dict:
        return {f: rate(c, nn) for f, c in counter.items()} if nn else {}

    tactics = {
        "formation_n": form_n,
        "formation_coverage": rate(form_n, n),
        "formation_counts": dict(form_c),
        "formation_rate": form_rate_map(form_c, form_n),
        "back3_or_5_n": back35,
        "back3_or_5_rate": rate(back35, form_n),
        "formation_home_counts": dict(form_home),
        "formation_home_rate": form_rate_map(form_home, form_home_n),
        "formation_away_counts": dict(form_away),
        "formation_away_rate": form_rate_map(form_away, form_away_n),
    }

    profile = {
        "schema_version": SCHEMA_VERSION,
        "team": {
            "name": club_name,
            "league": league_name,
        },
        "meta": {
            "generated_at": datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds"),
            "window": {
                "mode": "last_n_games",
                "n_games_requested": int(cfg["window"]["n_games"]),
                "n_games_used": n,
                "date_from": date_from.isoformat() if date_from else None,
                "date_to": date_to.isoformat() if date_to else None,
            },
            "n_games": n,
            "n_home": n_home,
            "n_away": n_away,
            "n_domestic_league": n_dom,
            "status": status,
            "coverage": {
                "formation": rate(cov_form, n),
                "events_goals": rate(cov_ev, n),
                "table_position": rate(cov_pos, n),
            },
        },
        "results": results,
        "attack": attack,
        "defense": defense,
        "match_shape": match_shape,
        "tactics": tactics,
        "splits": {
            "home": finalize_split(split_home, over_lines),
            "away": finalize_split(split_away, over_lines),
            "domestic_league": finalize_split(split_dom, over_lines),
        },
    }
    # tags 由业务层推导，本包不产出
    return profile


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=None)
    ap.add_argument("--out", default=DEFAULT_OUT)
    ap.add_argument("--config", default=DEFAULT_CFG)
    ap.add_argument("--limit", type=int, default=0, help="只构建前 N 个 club（调试）")
    ap.add_argument("--club-id", default=None, help="只构建一个 club_id（调试，仍输出为名称主键）")
    args = ap.parse_args()

    with open(args.config, encoding="utf-8") as f:
        cfg = json.load(f)
    cfg_raw = json.dumps(cfg, sort_keys=True, ensure_ascii=False)
    cfg_hash = hashlib.sha256(cfg_raw.encode()).hexdigest()[:16]

    n_req = int(cfg["window"]["n_games"])
    db_path = resolve_db(args.db)
    out_dir = args.out
    by_name = os.path.join(out_dir, "by_name")
    ext = os.path.join(out_dir, "extensions")
    os.makedirs(by_name, exist_ok=True)
    os.makedirs(ext, exist_ok=True)

    con = duckdb.connect(db_path, read_only=True)
    ver = None
    try:
        ver = con.execute("select commit_hash from version").fetchone()
        ver = ver[0] if ver else None
    except Exception:
        pass

    print(f"duckdb: {db_path}")
    print(f"config: {args.config} hash={cfg_hash}")
    print(f"window: last {n_req} games / team")
    print(f"out: {out_dir}")

    # ── 名称体系（v2）：主键 = duckdb 实际名称 ──
    # 1) 球队名称：优先 games.home_club_name/away_club_name（覆盖广），clubs.name 兜底
    # 2) 联赛可读名：country + title(name)，如 "England Premier League"（与 league_name_map value 一致）
    name_lookup: dict[str, str] = {}
    for cid, name in con.execute(
        """
        select cast(home_club_id as varchar), home_club_name from games where home_club_name is not null
        union
        select cast(away_club_id as varchar), away_club_name from games where away_club_name is not null
        """
    ).fetchall():
        name_lookup.setdefault(str(cid), name)
    for cid, name in con.execute("select cast(club_id as varchar), name from clubs where name is not null").fetchall():
        name_lookup.setdefault(str(cid), name)

    # 联赛可读名：competition_id → "Country Title Name"
    comp_readable: dict[str, str] = {}
    comp_meta_raw = con.execute(
        "select competition_id, name, country_name from competitions"
    ).fetchall()
    for cid_, name_, country_ in comp_meta_raw:
        if not name_:
            continue
        title = " ".join(p.capitalize() for p in re.split(r"[- ]", name_) if p)
        comp_readable[str(cid_)] = f"{country_} {title}" if country_ else title

    club_meta = {
        cid_: {"name": name_lookup.get(str(cid_), None), "league_key": None}
        for cid_, *_ in con.execute("select cast(club_id as varchar) from clubs").fetchall()
    }

    # all club-game rows with score
    print("loading club games...")
    rows = con.execute(
        """
        select
          cast(cg.game_id as varchar) as game_id,
          cast(cg.club_id as varchar) as club_id,
          cg.own_goals,
          cg.opponent_goals,
          cg.own_position,
          cg.opponent_position,
          cg.hosting,
          g.date,
          g.competition_id,
          g.competition_type,
          g.home_club_id,
          g.away_club_id,
          g.home_club_formation,
          g.away_club_formation,
          g.home_club_name,
          g.away_club_name,
          c.type as comp_type
        from club_games cg
        join games g on cast(g.game_id as varchar) = cast(cg.game_id as varchar)
        left join competitions c on c.competition_id = g.competition_id
        where cg.own_goals is not null and cg.opponent_goals is not null
        order by cg.club_id, g.date desc
        """
    ).fetchall()
    print(f"  club_game rows: {len(rows)}")

    by_club: dict[str, list[dict]] = defaultdict(list)
    for r in rows:
        (
            game_id, club_id, own_g, opp_g, own_pos, opp_pos, hosting, gdate,
            competition_id, competition_type, home_id, away_id, hf, af,
            home_name, away_name, comp_type,
        ) = r
        cid = str(club_id)
        # already ordered date desc globally per club_id due to order by
        if args.club_id and cid != str(args.club_id):
            continue
        if len(by_club[cid]) >= n_req:
            continue
        # own formation
        own_form = None
        try:
            if str(home_id) == cid:
                own_form = hf
            elif str(away_id) == cid:
                own_form = af
        except Exception:
            pass
        # 补充该 club 的名称（games 实态名优先）
        if cid not in name_lookup:
            name_lookup[cid] = (home_name if str(home_id) == cid else away_name) or None
        if cid not in club_meta or club_meta[cid] is None:
            club_meta[cid] = {"name": name_lookup.get(cid), "league_key": None}
        by_club[cid].append(
            {
                "game_id": str(game_id),
                "own_goals": own_g,
                "opp_goals": opp_g,
                "own_pos": own_pos,
                "opp_pos": opp_pos,
                "hosting": hosting,
                "date": gdate,
                "competition_id": competition_id,
                "comp_type": comp_type or competition_type,
                "own_formation": own_form,
            }
        )
    # 联赛关联：club 的主联赛（domestic_competition_id）→ 可读名
    for cid_, dom in con.execute(
        "select cast(club_id as varchar), cast(domestic_competition_id as varchar) from clubs"
    ).fetchall():
        cm = club_meta.setdefault(str(cid_), {"name": name_lookup.get(str(cid_)), "league_key": None})
        cm["league_key"] = comp_readable.get(str(dom)) if dom else None
    # 兜底：clubs 表中不存在的 club，按出现最多的联赛关联
    league_guess: dict[str, str] = {}
    for cid_, gs in by_club.items():
        if cid_ in club_meta and club_meta[cid_].get("league_key"):
            continue
        cnt: dict[str, int] = defaultdict(int)
        for g in gs:
            cid_comp = g.get("competition_id")
            if cid_comp and comp_readable.get(str(cid_comp)):
                cnt[comp_readable[str(cid_comp)]] += 1
        if cnt:
            league_guess[cid_] = max(cnt, key=cnt.get)
    for cid_, lk in league_guess.items():
        club_meta.setdefault(cid_, {"name": name_lookup.get(cid_), "league_key": None})["league_key"] = lk

    # filter clubs with at least 1 game
    club_ids = [c for c, gs in by_club.items() if gs]
    club_ids.sort(key=lambda c: (-len(by_club[c]), c))
    if args.limit and args.limit > 0:
        club_ids = club_ids[: args.limit]
    if args.club_id:
        club_ids = [str(args.club_id)] if str(args.club_id) in by_club else []

    print(f"clubs to build: {len(club_ids)}")

    # collect game ids
    all_gids = set()
    for cid in club_ids:
        for g in by_club[cid]:
            all_gids.add(g["game_id"])
    all_gids = list(all_gids)
    print(f"unique games: {len(all_gids)}")

    events_by_game: dict[str, list] = defaultdict(list)
    chunk = 4000
    for i in range(0, len(all_gids), chunk):
        part = all_gids[i : i + chunk]
        ph = ",".join(["?"] * len(part))
        ev = con.execute(
            f"""
            select cast(game_id as varchar), cast(club_id as varchar), minute, type,
                   description, player_id
            from game_events
            where cast(game_id as varchar) in ({ph})
              and type = 'Goals'
            """,
            part,
        ).fetchall()
        for gid, club_id, minute, typ, desc, player_id in ev:
            events_by_game[gid].append(
                {
                    "club_id": club_id,
                    "minute": minute,
                    "type": typ,
                    "description": desc,
                    "player_id": player_id,
                }
            )
    print(f"goal events loaded for {len(events_by_game)} games")

    # player names cache
    player_names = {}
    try:
        for pid, name in con.execute("select player_id, name from players").fetchall():
            player_names[int(pid)] = name
    except Exception:
        pass

    # names extension（key = 球队名称主键）
    names_path = os.path.join(ext, "names.json")
    if os.path.isfile(names_path):
        names_ext = json.load(open(names_path, encoding="utf-8"))
    else:
        names_ext = {
            "schema_version": SCHEMA_VERSION,
            "kind": "team_name_extension",
            "note": "外挂：name_display/zh/aliases 可手改；重训刷新 name，不覆盖非空 zh/aliases/display。主键=球队名称",
            "teams": {},
        }
    if "teams" not in names_ext:
        names_ext["teams"] = {}

    index = []
    n_ok = n_thin = n_empty = 0
    used_safe: set[str] = set()  # 文件名冲突消歧

    for i, cid in enumerate(club_ids, 1):
        games = by_club[cid][:n_req]
        meta = club_meta.get(cid, {}) or {}
        team_name = meta.get("name") or name_lookup.get(cid)
        league_name = meta.get("league_key")
        # appearances fallback scorers for these games
        app_goals: dict[tuple, int] = Counter()
        gids = [g["game_id"] for g in games]
        if gids:
            ph = ",".join(["?"] * len(gids))
            try:
                apps = con.execute(
                    f"""
                    select player_id, sum(goals)::int
                    from appearances
                    where cast(game_id as varchar) in ({ph})
                      and cast(player_club_id as varchar) = ?
                      and goals > 0
                    group by player_id
                    """,
                    gids + [cid],
                ).fetchall()
                for pid, gsum in apps:
                    if pid is not None:
                        app_goals[int(pid)] = int(gsum or 0)
            except Exception:
                pass

        profile = compute_team(
            cid,
            team_name,
            league_name,
            games,
            events_by_game,
            app_goals,
            player_names,
            cfg,
        )
        st = profile["meta"]["status"]
        if st == "ok":
            n_ok += 1
        elif st == "thin":
            n_thin += 1
        else:
            n_empty += 1

        team_key = team_name or cid  # 主键 = duckdb 实际名称
        safe = safe_filename(team_key)
        if safe in used_safe:  # 罕见重名：追加序号消歧
            base = safe
            k = 2
            while f"{base} ({k})" in used_safe:
                k += 1
            safe = f"{base} ({k})"
        used_safe.add(safe)
        with open(os.path.join(by_name, f"{safe}.json"), "w", encoding="utf-8") as f:
            json.dump(profile, f, ensure_ascii=False, indent=2)
            f.write("\n")

        index.append(
            {
                "name": team_name,
                "file": f"by_name/{safe}.json",
                "league": league_name,
                "n_games": profile["meta"]["n_games"],
                "status": st,
            }
        )

        slot = names_ext["teams"].setdefault(team_key, {})
        slot["name"] = team_name
        if not slot.get("name_display"):
            slot["name_display"] = None
        if not slot.get("zh"):
            slot["zh"] = None
        if not slot.get("aliases"):
            slot["aliases"] = []

        if i % 50 == 0 or i == len(club_ids):
            print(f"  built {i}/{len(club_ids)}")

    index.sort(key=lambda x: (-x["n_games"], x["name"] or ""))
    index_obj = {
        "schema_version": SCHEMA_VERSION,
        "profile_kind": "team_empirical",
        "generated_at": datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds"),
        "n_teams": len(index),
        "window": cfg["window"],
        "teams": index,
        "alias_source": "extensions/names.json",
        "note": "主键 = 球队名称（duckdb clubs.name），非 club_id",
    }
    with open(os.path.join(out_dir, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index_obj, f, ensure_ascii=False, indent=2)
        f.write("\n")

    meta = {
        "schema_version": SCHEMA_VERSION,
        "profile_kind": "team_empirical",
        "generated_at": datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds"),
        "duckdb_path": db_path,
        "duckdb_version_commit": ver,
        "config_path": args.config,
        "config_sha256_16": cfg_hash,
        "window": cfg["window"],
        "totals_over_lines": cfg["totals"]["over_lines"],
        "key_scheme": "team_name",  # v2：主键 = clubs.name
        "excludes": ["load_rotation", "under_rates", "market_odds", "dc_probs", "transfers_snapshot"],
        "extensions": ["extensions/names.json"],
        "n_teams_ok": n_ok,
        "n_teams_thin": n_thin,
        "n_teams_empty": n_empty,
        "n_teams_total": len(index),
    }
    with open(os.path.join(out_dir, "_meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
        f.write("\n")

    names_ext["schema_version"] = SCHEMA_VERSION
    names_ext["kind"] = "team_name_extension"
    names_ext["updated_at"] = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")
    names_ext.pop("leagues", None)
    with open(names_path, "w", encoding="utf-8") as f:
        json.dump(names_ext, f, ensure_ascii=False, indent=2)
        f.write("\n")

    # README short
    readme = os.path.join(out_dir, "README.md")
    if not os.path.isfile(readme):
        with open(readme, "w", encoding="utf-8") as f:
            f.write(
                "# 球队画像（实证 · JSON 查表）\n\n"
                "- 主键：**球队名称**（duckdb clubs.name），非 club_id\n"
                "- 窗口：最近 N 场（默认 50，见 `config/team_profile.json`）\n"
                "- 核心：`by_name/{team_name}.json` 原始计数/比率\n"
                "- 标签：config 阈值推导 → `tags`\n"
                "- 名称外挂：`extensions/names.json`\n"
                "- 重建：`python modules/profiles/train/build_team_profiles.py`\n"
            )

    print(f"\n完成: ok={n_ok} thin={n_thin} empty={n_empty} total={len(index)}")
    print(f"  {out_dir}")


if __name__ == "__main__":
    main()
