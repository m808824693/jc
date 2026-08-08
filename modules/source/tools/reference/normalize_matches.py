# -*- coding: utf-8 -*-
"""比赛列表归一化：竞彩 / 网易 / titan007 → 统一 NormalizedMatch。

Schema 见 scheme/match_schema.md。
每个适配器只做「源字段 → 统一字段」映射，不丢信息（raw 保留原始记录）。
合并规则：同 match_no 取优先级 网易 > 竞彩 > titan；时间/玩法取高优先级源。
"""
import datetime


# ────────────────────────────────────────────────────────────
# 工具
# ────────────────────────────────────────────────────────────
def _to_float(v):
    """str/float/int -> float；None/空/非法 -> None。"""
    if v is None:
        return None
    try:
        f = float(str(v).strip())
        return f
    except (TypeError, ValueError):
        return None


def _to_goal_line(v):
    """让球数：'-1'=主让1球，'+1'=主受让1球；可正可负。"""
    f = _to_float(v)
    return int(f) if f is not None else None


def _ms_to_cn(ms):
    """毫秒时间戳 -> 'YYYY-MM-DD HH:MM'（北京时间）。"""
    if ms is None:
        return ""
    try:
        return datetime.datetime.fromtimestamp(int(ms) / 1000).strftime("%Y-%m-%d %H:%M")
    except (TypeError, ValueError, OSError):
        return ""


def _cn_to_ms(s):
    """'YYYY-MM-DD HH:MM[:SS]' -> 毫秒时间戳（北京时间）；失败返回 None。"""
    if not s:
        return None
    s = str(s).strip()
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
        try:
            return int(datetime.datetime.strptime(s, fmt).timestamp() * 1000)
        except ValueError:
            continue
    return None


def _base_match(source, source_id, match_no, match_no_source):
    return {
        "match_no": match_no or "",
        "match_no_source": match_no_source,
        "source": source,
        "source_id": str(source_id or ""),
        "league": "", "home": "", "away": "",
        "kickoff_ms": None, "kickoff_cn": "",
        "odds": {}, "raw": None,
    }


# ────────────────────────────────────────────────────────────
# ① 网易（netease）· data[] 扁平结构
#    matchTime = 毫秒；playMap = {HDA,FBF,HHDA,FJQ,FBQC}
# ────────────────────────────────────────────────────────────
def normalize_netease(raw_list):
    out = []
    for m in raw_list or []:
        if not isinstance(m, dict):
            continue
        r = _base_match("netease", m.get("matchInfoId"), m.get("jcNum"), "netease")
        r["league"] = (m.get("leagueMatch") or {}).get("leagueName") or ""
        r["home"] = (m.get("homeTeam") or {}).get("teamName") or ""
        r["away"] = (m.get("guestTeam") or {}).get("teamName") or ""
        r["kickoff_ms"] = m.get("matchTime")
        r["kickoff_cn"] = _ms_to_cn(r["kickoff_ms"])

        pm = m.get("playMap") or {}
        # HDA 胜平负
        hda = {}
        for it in (pm.get("HDA") or {}).get("playItemList") or []:
            if it.get("playItemName") in ("主胜", "平", "客胜"):
                hda[it["playItemName"]] = it.get("odds")
        if hda:
            r["odds"]["hda"] = {k: _to_float(v) for k, v in hda.items()}
        # HHDA 让球胜平负（concede=让球数，正=主受让）
        hhad = {}
        for it in (pm.get("HHDA") or {}).get("playItemList") or []:
            if it.get("playItemName") in ("主胜", "平", "客胜"):
                hhad[it["playItemName"]] = it.get("odds")
        if hhad:
            gl = _to_goal_line((pm.get("HHDA") or {}).get("concede"))
            r["odds"]["hhad"] = {k: _to_float(v) for k, v in hhad.items()}
            if gl is not None:
                r["odds"]["hhad"]["goal_line"] = gl
        # FBF 比分（playItemName 即 "1:0"/"胜其他"）
        crs = {it.get("playItemName"): _to_float(it.get("odds"))
               for it in (pm.get("FBF") or {}).get("playItemList") or []}
        if crs:
            r["odds"]["crs"] = {k: v for k, v in crs.items() if v is not None}
        # FJQ 总进球（playItemName "0".."7+"）
        fjq = {it.get("playItemName"): _to_float(it.get("odds"))
               for it in (pm.get("FJQ") or {}).get("playItemList") or []}
        if fjq:
            r["odds"]["fjq"] = {k: v for k, v in fjq.items() if v is not None}
        # FBQC 半全场（"胜胜".."负负"）
        fbqc = {it.get("playItemName"): _to_float(it.get("odds"))
                for it in (pm.get("FBQC") or {}).get("playItemList") or []}
        if fbqc:
            r["odds"]["fbqc"] = {k: v for k, v in fbqc.items() if v is not None}

        r["raw"] = m
        out.append(r)
    return out


# ────────────────────────────────────────────────────────────
# ② 竞彩 sporttery · matchInfoList[].subMatchList[]
#    matchDate(2026-08-07) + matchTime(07:00:00)；had/hhad/crs/ttg/hafu 散列
# ────────────────────────────────────────────────────────────
def _jc_pick(sub, keys):
    """从散列里取 {主胜,平,客胜}（h/d/a 键）或 None。"""
    pool = sub.get(keys) if isinstance(sub.get(keys), dict) else None
    if not pool:
        return None
    o = {"主胜": _to_float(pool.get("h")), "平": _to_float(pool.get("d")),
         "客胜": _to_float(pool.get("a"))}
    if not any(o.values()):
        return None
    return o


def _jc_crs(sub):
    """crs 散列 → {主:客: 赔率}；s01s00=0:1，s00s00=0:0，s1sh/s1sd/s1sa=胜/平/负其他。"""
    pool = sub.get("crs") if isinstance(sub.get("crs"), dict) else None
    if not pool:
        return None
    out = {}
    for k, v in pool.items():
        if k.endswith("f") or k in ("goalLine", "goalLineValue", "updateDate", "updateTime"):
            continue
        f = _to_float(v)
        if f is None:
            continue
        if k == "s1sh":
            out["胜其他"] = f
        elif k == "s1sd":
            out["平其他"] = f
        elif k == "s1sa":
            out["负其他"] = f
        elif k.startswith("s") and len(k) == 6:
            try:
                hs, as_ = int(k[1:3]), int(k[4:6])
                out["%d:%d" % (hs, as_)] = f
            except ValueError:
                continue
    return out or None


def _jc_fjq(sub):
    """ttg 散列 → {进球数: 赔率}，s0..s7（s7=7+）。"""
    pool = sub.get("ttg") if isinstance(sub.get("ttg"), dict) else None
    if not pool:
        return None
    out = {}
    for k, v in pool.items():
        if k.endswith("f") or k in ("goalLine", "goalLineValue", "updateDate", "updateTime"):
            continue
        f = _to_float(v)
        if f is None or not k.startswith("s"):
            continue
        try:
            n = int(k[1:])
        except ValueError:
            continue
        out["%d" % n if n < 7 else "7+"] = f
    return out or None


def _jc_fbqc(sub):
    """hafu 散列 → {胜胜..负负}。hh=胜胜 hd=胜平 hl=胜负 dh=平胜 dd=平平 dl=平负
    lh=负胜 ld=负平 ll=负负。"""
    pool = sub.get("hafu") if isinstance(sub.get("hafu"), dict) else None
    if not pool:
        return None
    map_ = {"hh": "胜胜", "hd": "胜平", "hl": "胜负",
            "dh": "平胜", "dd": "平平", "dl": "平负",
            "lh": "负胜", "ld": "负平", "ll": "负负"}
    out = {}
    for k, v in pool.items():
        if k in map_:
            f = _to_float(v)
            if f is not None:
                out[map_[k]] = f
    return out or None


def normalize_jc(submatch_list):
    out = []
    for sm in submatch_list or []:
        if not isinstance(sm, dict):
            continue
        r = _base_match("jc", sm.get("matchId"), sm.get("matchNumStr"), "jc")
        r["league"] = sm.get("leagueAbbName") or sm.get("leagueName") or ""
        r["home"] = sm.get("homeTeamAbbName") or sm.get("homeTeamAllName") or ""
        r["away"] = sm.get("awayTeamAbbName") or sm.get("awayTeamAllName") or ""
        # 开赛时间 = matchDate + ' ' + matchTime
        md, mt = sm.get("matchDate"), sm.get("matchTime")
        if md and mt:
            r["kickoff_ms"] = _cn_to_ms("%s %s" % (md, mt))
        elif md:
            r["kickoff_ms"] = _cn_to_ms(md)
        r["kickoff_cn"] = _ms_to_cn(r["kickoff_ms"])

        hda = _jc_pick(sm, "had")
        if hda:
            r["odds"]["hda"] = hda
        hhad = _jc_pick(sm, "hhad")
        if hhad:
            gl = _to_goal_line((sm.get("hhad") or {}).get("goalLine"))
            r["odds"]["hhad"] = hhad
            if gl is not None:
                r["odds"]["hhad"]["goal_line"] = gl
        crs = _jc_crs(sm)
        if crs:
            r["odds"]["crs"] = crs
        fjq = _jc_fjq(sm)
        if fjq:
            r["odds"]["fjq"] = fjq
        fbqc = _jc_fbqc(sm)
        if fbqc:
            r["odds"]["fbqc"] = fbqc

        r["raw"] = sm
        out.append(r)
    return out


# ────────────────────────────────────────────────────────────
# ③ titan007 · matches[]（仅列表信息，无玩法赔率）
#    kickoff='MM-DD HH:MM' 北京时间；id / jc_no
# ────────────────────────────────────────────────────────────
def normalize_titan(matches):
    out = []
    for m in matches or []:
        if not isinstance(m, dict):
            continue
        r = _base_match("titan", m.get("id"), m.get("jc_no") or "", "titan")
        r["league"] = ""  # titan 列表只有 league_id 无名字
        r["home"] = m.get("home") or ""
        r["away"] = m.get("away") or ""
        # '08-06 23:00' 无年份 → 补当前年（跨年场次可能偏差，标注用途：展示/匹配）
        ko = str(m.get("kickoff") or "").strip()
        if len(ko) == 11 and ko[2] == "-":
            try:
                y = datetime.date.today().year
                r["kickoff_ms"] = _cn_to_ms("%04d-%s" % (y, ko))
            except Exception:
                r["kickoff_ms"] = None
        r["kickoff_cn"] = ko
        r["raw"] = m
        out.append(r)
    return out


# ────────────────────────────────────────────────────────────
# 合并：同 match_no 多源 → 优先级 网易 > 竞彩 > titan
# ────────────────────────────────────────────────────────────
PRIORITY = {"netease": 0, "jc": 1, "titan": 2}


def merge_matches(groups):
    """groups: {"netease": [..], "jc": [..], "titan": [..]} → 合并后的 NormalizedMatch[]。

    合并策略：
    - 有 match_no 的比赛按编号合并；无编号的（titan 常无）按 (home, away, kickoff_ms 相近) 兜底，仍无则独立保留
    - 同场比赛多源时：字段取优先级最高源（网易 > 竞彩 > titan），低优先级只补充缺失项
    """
    buckets = {}
    for src, items in (groups or {}).items():
        for it in items:
            key = it.get("match_no") or ""
            if not key:
                # titan 无编号：尝试用 home/away 找已有 bucket
                key = "~%s|%s" % (it.get("home"), it.get("away"))
            b = buckets.setdefault(key, {})
            b.setdefault(src, it)
            # 同源多条（如 titan 重名队）取第一条，不覆盖
    out = []
    for key, b in buckets.items():
        if key.startswith("~"):
            # 无编号比赛：按优先级取第一个源
            for src in ("netease", "jc", "titan"):
                if src in b:
                    out.append(b[src])
                    break
            continue
        # 有编号：取优先级最高源为基底，低优先级补缺
        base_src = min(b, key=lambda s: PRIORITY.get(s, 99))
        base = dict(b[base_src])
        for src in ("netease", "jc", "titan"):
            if src == base_src or src not in b:
                continue
            other = b[src]
            for fld in ("league", "home", "away"):
                if not base.get(fld) and other.get(fld):
                    base[fld] = other[fld]
            if base.get("kickoff_ms") is None and other.get("kickoff_ms") is not None:
                base["kickoff_ms"] = other["kickoff_ms"]
                base["kickoff_cn"] = other["kickoff_cn"]
            for play, odds in (other.get("odds") or {}).items():
                base["odds"].setdefault(play, odds)
        out.append(base)
    return out
