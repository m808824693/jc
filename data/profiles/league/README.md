# 联赛画像

- 主键：`competition_id`（如 GB1）
- 窗口：近 730 天 domestic_league
- 核心：`by_id/{id}.json` 原始统计
- 名称外挂：`extensions/names.json`
- **不含 tags / summary**（业务层）

重建：`python train/profiles_league/build_league_profiles.py`
