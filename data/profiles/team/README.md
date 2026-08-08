# 球队画像

- 主键：`club_id`
- 窗口：最近 N 场（默认 50，见 `config/team_profile.json`）
- 核心：`by_id/{id}.json` 原始统计
- 名称外挂：`extensions/names.json`
- **不含 tags**（业务层推导）

重建：`python train/profiles_team/build_team_profiles.py`
