#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build_league_profiles.py — 联赛画像 v2（纯 DuckDB 实证 → 本地 JSON 查表）

主键：**联赛名称**（competitions.name，duckdb 实际名称），不再使用 competition_id。
重名消歧：同名联赛按「名称 (国家)」区分（如 bundesliga (Germany) / bundesliga (Austria)）。

输出目录：<repo>/data/profiles/league/
  _meta.json / index.json / by_name/{name}.json
  extensions/names.json  （外挂：展示名/中文，重训时只补洞不覆盖手改）

用法（在仓库根目录）：
  python modules/profiles/train/build_league_profiles.py
  python modules/profiles/train/build_league_profiles.py --days 730 --min-games 80
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from typing import Any

try:
    import duckdb
except ImportError as e:
    raise SystemExit("需要 duckdb：pip install duckdb") from e

HERE = os.path.dirname(os.path.abspath(__file__))
# modules/profiles/train -> modules/profiles -> modules -> repo root
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
DEFAULT_OUT = os.path.join(REPO_ROOT, "data", "profiles", "league")

# 候选 duckdb 路径（按优先级）
DB_CANDIDATES = [
    os.environ.get("DC_DB_PATH"),
    os.path.join(REPO_ROOT, ".data", "transfermarkt-datasets.duckdb"),
]

SCHEMA_VERSION = "2.0.0"
GOAL_BUCKETS = ["0-15", "16-30", "31-45", "46-60", "61-75", "76-90+"]

# 外挂种子（仅写入 extensions/names.json；核心 by_id 不含）
SEED_ZH = {
    "GB1": "英超",
    "ES1": "西甲",
    "IT1": "意甲",
    "L1": "德甲",
    "FR1": "法甲",
    "NL1": "荷甲",
    "PO1": "葡超",
    "BE1": "比甲",
    "TR1": "土超",
    "RU1": "俄超",
    "SC1": "苏超",
    "DK1": "丹超",
    "SE1": "瑞超",
    "NO1": "挪超",
    "JAP1": "日职",
    "RSK1": "韩职",
    "BRA1": "巴甲",
    "MLS1": "美职",
    "AUS1": "澳超",
    "GR1": "希超",
    "UKR1": "乌超",
    "SA1": "沙特联",
    "MEX1": "墨西联",
    "ARG1": "阿甲",
    "A1": "奥甲",
    "C1": "瑞士超",
    "PL1": "波超",
    "RO1": "罗超",
    "SER1": "塞超",
    "TS1": "捷甲",
    "KR1": "克亚甲",
}
SEED_ALIASES = {
    "GB1": ["英超", "Premier League", "England Premier League"],
    "ES1": ["西甲", "La Liga"],
    "IT1": ["意甲", "Serie A"],
    "L1": ["德甲", "Bundesliga"],
    "FR1": ["法甲", "Ligue 1"],
    "NL1": ["荷甲", "Eredivisie"],
    "PO1": ["葡超", "Liga Portugal"],
    "SE1": ["瑞超", "Allsvenskan"],
    "NO1": ["挪超", "Eliteserien"],
    "JAP1": ["日职", "J1"],
    "RSK1": ["韩职", "K League 1"],
    "BRA1": ["巴甲", "Brasileirão"],
}


def resolve_db(cli_db: str | None) -> str:
    if cli_db:
        if not os.path.isfile(cli_db):
            raise SystemExit(f"duckdb 不存在: {cli_db}")
        return cli_db
    for p in DB_CANDIDATES:
        if p and os.path.isfile(p):
            return p
    raise SystemExit("未找到 transfermarkt-datasets.duckdb，请设 DC_DB_PATH 或 --db")


def safe_filename(name: str | None) -> str:
    """文件名安全化（仅用于落盘，不改变主键本身）。"""
    if not name:
        return "__unnamed__"
    s = re.sub(r'[\\/:*?"<>|]', "-", name)
    s = s.strip()
    return s if s else "__unnamed__"


def league_key(name: str | None, country_name: str | None) -> str:
    """联赛主键：competitions.name；重名时按名称 (国家) 消歧（duckdb 内 name 不唯一）。"""
    if not name:
        return "__unnamed__"
    # 重名集合由调用方判断：同 name 出现多次才加国家后缀
    return name


def roundf(x: float | None, n: int = 4) -> float | None:
    if x is None:
        return None
    if isinstance(x, float) and (math.isnan(x) or math.isinf(x)):
        return None
    return round(float(x), n)


def safe_div(a: float, b: float) -> float | None:
    if b <= 0:
        return None
    return a / b


def minute_bucket(m: int | None) -> str | None:
    if m is None or m < 0:
        return None
    if m <= 15:
        return "0-15"
    if m <= 30:
        return "16-30"
    if m <= 45:
        return "31-45"
    if m <= 60:
        return "46-60"
    if m <= 75:
        return "61-75"
    return "76-90+"


def is_back3_or_5(formation: str | None) -> bool:
    if not formation:
        return False
    f = formation.strip()
    # 3-x-x / 5-x-x / 3-4-1-2 etc.
    return bool(re.match(r"^[35]\b", f) or re.match(r"^[35]-", f))


def entropy(shares: list[float]) -> float | None:
    s = 0.0
    for p in shares:
        if p > 0:
            s -= p * math.log(p + 1e-15)
    return s


def compute_league(
    league_name: str,
    games: list[dict],
    events_by_game: dict[str, list],
    date_from: date,
    date_to: date,
    min_games: int,
    window_days: int,
) -> dict:
    n = len(games)
    status = "empty" if n == 0 else ("thin" if n < min_games else "ok")

    home_w = draw = away_w = 0
    gh_sum = ga_sum = 0
    abs_diff = 0
    cs_home = cs_away = btts_n = 0
    home_pts = 0
    over = {k: 0 for k in ("over05", "over15", "over25", "over35", "over45")}
    exact_tot = Counter()
    score_c = Counter()
    one_goal = blowout = 0
    late_match = 0  # 场次：≥75′ 至少一球

    goal_buckets = Counter()
    total_goals_events = 0
    first_half_goals = 0

    att_sum = att_n = 0
    form_n = 0
    form_c = Counter()
    back35 = 0

    pos_n = 0
    upset_n = 0
    gap_sum = 0.0

    yellow = red = foul_yellow = 0

    for g in games:
        hg = int(g["home_goals"])
        ag = int(g["away_goals"])
        tot = hg + ag
        gh_sum += hg
        ga_sum += ag
        abs_diff += abs(hg - ag)
        if hg > ag:
            home_w += 1
            home_pts += 3
        elif hg == ag:
            draw += 1
            home_pts += 1
        else:
            away_w += 1
        if ag == 0:
            cs_home += 1
        if hg == 0:
            cs_away += 1
        if hg > 0 and ag > 0:
            btts_n += 1
        if tot >= 1:
            over["over05"] += 1
        if tot >= 2:
            over["over15"] += 1
        if tot >= 3:
            over["over25"] += 1
        if tot >= 4:
            over["over35"] += 1
        if tot >= 5:
            over["over45"] += 1
        if tot >= 7:
            exact_tot["7+"] += 1
        else:
            exact_tot[str(tot)] += 1
        score_c[f"{hg}-{ag}"] += 1
        if abs(hg - ag) == 1:
            one_goal += 1
        if abs(hg - ag) >= 3:
            blowout += 1

        if g.get("attendance") is not None:
            att_sum += int(g["attendance"])
            att_n += 1

        hf, af = g.get("home_formation"), g.get("away_formation")
        if hf:
            form_n += 1
            form_c[hf] += 1
            if is_back3_or_5(hf):
                back35 += 1
        if af:
            form_n += 1
            form_c[af] += 1
            if is_back3_or_5(af):
                back35 += 1

        hp, ap = g.get("home_pos"), g.get("away_pos")
        if hp is not None and ap is not None:
            pos_n += 1
            gap = abs(int(hp) - int(ap))
            gap_sum += gap
            # 名次数字更大 = 更差；弱队取胜且 gap>=3
            if gap >= 3:
                if int(hp) > int(ap) and hg > ag:  # 主更差却主胜
                    upset_n += 1
                elif int(ap) > int(hp) and ag > hg:  # 客更差却客胜
                    upset_n += 1

        # events
        gid = str(g["game_id"])
        evs = events_by_game.get(gid, [])
        match_late = False
        for e in evs:
            et = e["type"]
            minute = e["minute"]
            desc = (e["description"] or "") if e["description"] is not None else ""
            if et == "Goals":
                total_goals_events += 1
                b = minute_bucket(minute)
                if b:
                    goal_buckets[b] += 1
                if minute is not None and minute <= 45:
                    first_half_goals += 1
                if minute is not None and minute >= 75:
                    match_late = True
            elif et == "Cards":
                dl = desc.lower()
                if "red card" in dl or "second yellow" in dl:
                    red += 1
                elif "yellow" in dl:
                    yellow += 1
                    if "foul" in dl:
                        foul_yellow += 1
        if match_late:
            late_match += 1

    results = {
        "home_win": roundf(safe_div(home_w, n)),
        "draw": roundf(safe_div(draw, n)),
        "away_win": roundf(safe_div(away_w, n)),
        "avg_home_goals": roundf(safe_div(gh_sum, n)),
        "avg_away_goals": roundf(safe_div(ga_sum, n)),
        "avg_total_goals": roundf(safe_div(gh_sum + ga_sum, n)),
        "avg_goal_diff_abs": roundf(safe_div(abs_diff, n)),
        "clean_sheet_home": roundf(safe_div(cs_home, n)),
        "clean_sheet_away": roundf(safe_div(cs_away, n)),
        "btts": roundf(safe_div(btts_n, n)),
        "home_points_per_game": roundf(safe_div(home_pts, n)),
    }

    totals = {k: roundf(safe_div(over[k], n)) for k in over}
    exact_share = {}
    for k in ["0", "1", "2", "3", "4", "5", "6", "7+"]:
        exact_share[k] = roundf(safe_div(exact_tot.get(k, 0), n)) or 0.0
    totals["exact_total_share"] = exact_share

    top_scores = [
        {"score": sc, "share": roundf(safe_div(c, n))}
        for sc, c in score_c.most_common(8)
    ]
    shares = [c / n for c in score_c.values()] if n else []
    scorelines = {
        "top": top_scores,
        "top_k": 8,
        "entropy": roundf(entropy(shares)),
        "mode_score": top_scores[0]["score"] if top_scores else None,
        "one_goal_games": roundf(safe_div(one_goal, n)),
        "blowout_ge3": roundf(safe_div(blowout, n)),
    }

    bucket_share = {}
    for b in GOAL_BUCKETS:
        bucket_share[b] = roundf(safe_div(goal_buckets.get(b, 0), total_goals_events)) or 0.0
    timing = {
        "goal_share_by_bucket": bucket_share,
        "late_goal_share": bucket_share.get("76-90+"),
        "late_goal_match_rate": roundf(safe_div(late_match, n)),  # D2: 场次占比
        "first_half_goal_share": roundf(safe_div(first_half_goals, total_goals_events)),
        "n_goal_events": total_goals_events,
    }

    discipline = {
        "yellow_per_game": roundf(safe_div(yellow, n)),
        "red_per_game": roundf(safe_div(red, n)),
        "foul_yellow_share": roundf(safe_div(foul_yellow, yellow)),
    }

    venue = {
        "avg_attendance": roundf(safe_div(att_sum, att_n), 1) if att_n else None,
        "attendance_fill_rate": roundf(safe_div(att_n, n)),
    }

    top_form = [
        {"formation": f, "share": roundf(safe_div(c, form_n))}
        for f, c in form_c.most_common(6)
    ]
    tactics = {
        "formation_coverage": roundf(safe_div(form_n, 2 * n)) if n else None,  # two teams per game
        "top_formations": top_form,
        "back3_or_5_share": roundf(safe_div(back35, form_n)),
    }

    competitiveness = {
        "position_available_rate": roundf(safe_div(pos_n, n)),
        "upset_rate": roundf(safe_div(upset_n, pos_n)) if pos_n else None,
        "avg_position_gap": roundf(safe_div(gap_sum, pos_n)) if pos_n else None,
        "upset_definition": "worse_rank_wins_and_gap_ge_3",
    }

    profile = {
        "schema_version": SCHEMA_VERSION,
        "league": {
            "name": league_name,
            # 以下仅来自 competitions 表（duckdb 原生）
            "country_name": games[0]["country_name"] if games else None,
            "type": games[0]["comp_type"] if games else "domestic_league",
            "confederation": games[0]["confederation"] if games else None,
        },
        "meta": {
            "generated_at": datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds"),
            "window": {
                "mode": "rolling_days",
                "days": window_days,
                "date_from": date_from.isoformat(),
                "date_to": date_to.isoformat(),
                "min_games": min_games,
            },
            "n_games": n,
            "status": status,
            "notes": [],
        },
        "results": results,
        "totals": totals,
        "scorelines": scorelines,
        "timing": timing,
        "discipline": discipline,
        "venue": venue,
        "tactics": tactics,
        "competitiveness": competitiveness,
    }
    # tags / summary 由业务层做
    return profile


def load_existing_names(path: str) -> dict:
    if not os.path.isfile(path):
        return {"schema_version": SCHEMA_VERSION, "kind": "league_name_extension", "leagues": {}}
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def main():
    ap = argparse.ArgumentParser(description="Build pure-DuckDB league profiles JSON")
    ap.add_argument("--db", default=None, help="duckdb path")
    ap.add_argument("--out", default=DEFAULT_OUT, help="output dir")
    ap.add_argument("--days", type=int, default=730, help="rolling window days")
    ap.add_argument("--min-games", type=int, default=80, help="status=ok threshold")
    ap.add_argument("--as-of", default=None, help="YYYY-MM-DD end date (default=max date in db)")
    args = ap.parse_args()

    db_path = resolve_db(args.db)
    out_dir = args.out
    by_name_dir = os.path.join(out_dir, "by_name")
    ext_dir = os.path.join(out_dir, "extensions")
    os.makedirs(by_name_dir, exist_ok=True)
    os.makedirs(ext_dir, exist_ok=True)

    con = duckdb.connect(db_path, read_only=True)
    ver = None
    try:
        ver = con.execute("select commit_hash from version").fetchone()
        ver = ver[0] if ver else None
    except Exception:
        ver = None

    max_d = con.execute("select max(date) from games").fetchone()[0]
    if args.as_of:
        date_to = date.fromisoformat(args.as_of)
    else:
        date_to = max_d if isinstance(max_d, date) else date.fromisoformat(str(max_d)[:10])
    date_from = date_to - timedelta(days=args.days)

    print(f"duckdb: {db_path}")
    print(f"window: {date_from} .. {date_to} ({args.days}d), min_games={args.min_games}")
    print(f"out: {out_dir}")

    # competitions domestic_league
    comps = con.execute(
        """
        select competition_id, name, country_name, type, confederation
        from competitions
        where type = 'domestic_league'
        order by competition_id
        """
    ).fetchall()
    print(f"domestic_league competitions: {len(comps)}")

    # games in window
    games_rows = con.execute(
        """
        select
          cast(g.game_id as varchar) as game_id,
          g.date,
          g.competition_id,
          g.home_club_goals,
          g.away_club_goals,
          g.home_club_position,
          g.away_club_position,
          g.attendance,
          g.home_club_formation,
          g.away_club_formation,
          c.name as comp_name,
          c.country_name,
          c.type as comp_type,
          c.confederation
        from games g
        join competitions c on c.competition_id = g.competition_id
        where c.type = 'domestic_league'
          and g.date >= ?
          and g.date <= ?
          and g.home_club_goals is not null
          and g.away_club_goals is not null
        """,
        [date_from, date_to],
    ).fetchall()
    print(f"games in window: {len(games_rows)}")

    games_by_comp: dict[str, list[dict]] = defaultdict(list)
    game_ids = []
    for r in games_rows:
        (
            game_id, gdate, competition_id, hg, ag, hp, ap, att, hf, af,
            comp_name, country_name, comp_type, confederation,
        ) = r
        games_by_comp[competition_id].append(
            {
                "game_id": game_id,
                "date": gdate,
                "home_goals": hg,
                "away_goals": ag,
                "home_pos": hp,
                "away_pos": ap,
                "attendance": att,
                "home_formation": hf,
                "away_formation": af,
                "comp_name": comp_name,
                "country_name": country_name,
                "comp_type": comp_type,
                "confederation": confederation,
            }
        )
        game_ids.append(game_id)

    # events for these games (Goals + Cards)
    events_by_game: dict[str, list] = defaultdict(list)
    if game_ids:
        # chunk to avoid huge IN lists
        chunk = 5000
        for i in range(0, len(game_ids), chunk):
            part = game_ids[i : i + chunk]
            placeholders = ",".join(["?"] * len(part))
            rows = con.execute(
                f"""
                select cast(game_id as varchar), minute, type, description
                from game_events
                where cast(game_id as varchar) in ({placeholders})
                  and type in ('Goals', 'Cards')
                """,
                part,
            ).fetchall()
            for gid, minute, typ, desc in rows:
                events_by_game[gid].append(
                    {"minute": minute, "type": typ, "description": desc}
                )
    print(f"event rows loaded for {len(events_by_game)} games")

    # ensure all comps appear (even empty)
    comp_meta = {
        cid: {
            "name": name,
            "country_name": country,
            "type": typ,
            "confederation": conf,
        }
        for cid, name, country, typ, conf in comps
    }

    # ── v2 主键：联赛可读名 = "Country Title Name"（重名自动消歧）──
    def readable_name(name: str | None, country: str | None) -> str:
        if not name:
            return "__unnamed__"
        title = " ".join(p.capitalize() for p in re.split(r"[- ]", name) if p)
        return f"{country} {title}" if country else title

    # 统计同可读名出现次数（用于冲突标记；一般 country+name 天然唯一）
    readable_count: dict[str, int] = defaultdict(int)
    for cid, name, country, *_ in comps:
        readable_count[readable_name(name, country)] += 1
    comp_key: dict[str, str] = {}  # competition_id -> 可读名主键
    for cid, name, country, *_ in comps:
        base = readable_name(name, country)
        # 理论上 country+title(name) 已唯一；若仍冲突，追加 competition_id 消歧（罕见兜底）
        comp_key[cid] = base if readable_count[base] == 1 else f"{base} ({cid})"

    index_leagues = []
    n_ok = n_thin = n_empty = 0
    names_path = os.path.join(ext_dir, "names.json")
    names_ext = load_existing_names(names_path)
    if "leagues" not in names_ext:
        names_ext["leagues"] = {}

    # SEED 中文名按主键（可读名）建索引
    seed_zh_by_key = {readable_name(k, None): v for k, v in SEED_ZH.items()}

    for cid in sorted(comp_meta.keys()):
        glist = games_by_comp.get(cid, [])
        league_key = comp_key[cid]
        if not glist:
            # empty shell from competitions only
            profile = {
                "schema_version": SCHEMA_VERSION,
                "league": {
                    "name": league_key,
                    "country_name": comp_meta[cid]["country_name"],
                    "type": comp_meta[cid]["type"],
                    "confederation": comp_meta[cid]["confederation"],
                },
                "meta": {
                    "generated_at": datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds"),
                    "window": {
                        "mode": "rolling_days",
                        "days": args.days,
                        "date_from": date_from.isoformat(),
                        "date_to": date_to.isoformat(),
                        "min_games": args.min_games,
                    },
                    "n_games": 0,
                    "status": "empty",
                    "notes": ["no games in window"],
                },
                "results": {},
                "totals": {},
                "scorelines": {},
                "timing": {},
                "discipline": {},
                "venue": {},
                "tactics": {},
                "competitiveness": {},
            }
            n_empty += 1
        else:
            profile = compute_league(
                league_key, glist, events_by_game, date_from, date_to, args.min_games, args.days
            )
            # fill league fields from comp if missing
            profile["league"]["name"] = league_key
            profile["league"]["country_name"] = (
                profile["league"].get("country_name") or comp_meta[cid]["country_name"]
            )
            st = profile["meta"]["status"]
            if st == "ok":
                n_ok += 1
            elif st == "thin":
                n_thin += 1
            else:
                n_empty += 1

        safe = safe_filename(league_key)
        out_path = os.path.join(by_name_dir, f"{safe}.json")
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(profile, f, ensure_ascii=False, indent=2)
            f.write("\n")

        index_leagues.append(
            {
                "name": league_key,
                "file": f"by_name/{safe}.json",
                "country_name": profile["league"].get("country_name"),
                "n_games": profile["meta"]["n_games"],
                "status": profile["meta"]["status"],
            }
        )

        # 外挂 names：只补洞，不覆盖已有 display/zh/aliases
        slot = names_ext["leagues"].setdefault(league_key, {})
        # duckdb 原生字段可每次刷新（非手改）
        slot["name"] = league_key
        slot["country_name"] = profile["league"].get("country_name")
        if not slot.get("name_display"):
            slot["name_display"] = None
        if not slot.get("zh"):
            slot["zh"] = seed_zh_by_key.get(league_key) or SEED_ZH.get(cid)
        if not slot.get("aliases"):
            seed = SEED_ALIASES.get(cid, [])
            slot["aliases"] = list(seed) if seed else []

    # sort index by n_games desc
    index_leagues.sort(key=lambda x: (-x["n_games"], x["name"] or ""))

    index = {
        "schema_version": SCHEMA_VERSION,
        "profile_kind": "league_empirical",
        "generated_at": datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds"),
        "n_leagues": len(index_leagues),
        "leagues": index_leagues,
        "key_scheme": "league_readable_name",
        # aliases 仅作索引提示：真正别名在 extensions/names.json
        "alias_source": "extensions/names.json",
    }
    with open(os.path.join(out_dir, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, indent=2)
        f.write("\n")

    meta = {
        "schema_version": SCHEMA_VERSION,
        "profile_kind": "league_empirical",
        "generated_at": datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds"),
        "duckdb_path": db_path,
        "duckdb_version_commit": ver,
        "window_default": {
            "mode": "rolling_days",
            "days": args.days,
            "min_games": args.min_games,
            "date_from": date_from.isoformat(),
            "date_to": date_to.isoformat(),
        },
        "includes": ["domestic_league"],
        "excludes": [
            "dc_calibration",
            "model_contrast",
            "betting_signals",
            "display_names_in_core",
        ],
        "extensions": ["extensions/names.json"],
        "bucket_goals": GOAL_BUCKETS,
        "n_leagues_ok": n_ok,
        "n_leagues_thin": n_thin,
        "n_leagues_empty": n_empty,
        "n_games_window": len(games_rows),
    }
    with open(os.path.join(out_dir, "_meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
        f.write("\n")

    names_ext["schema_version"] = SCHEMA_VERSION
    names_ext["kind"] = "league_name_extension"
    names_ext["note"] = (
        "外挂属性：name_display / zh / aliases 可手改。"
        "重训时 build 脚本只 setdefault 补洞，不覆盖已有非空 display/zh/aliases。"
    )
    names_ext["updated_at"] = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")
    # 真正覆盖保护：上面 setdefault 已实现；若 aliases 被写成空列表保留
    with open(names_path, "w", encoding="utf-8") as f:
        json.dump(names_ext, f, ensure_ascii=False, indent=2)
        f.write("\n")

    print(f"\n写完: ok={n_ok} thin={n_thin} empty={n_empty} total={len(index_leagues)}")
    print(f"  {out_dir}/_meta.json")
    print(f"  {out_dir}/index.json")
    print(f"  {by_name_dir}/*.json")
    print(f"  {names_path}")


if __name__ == "__main__":
    main()
