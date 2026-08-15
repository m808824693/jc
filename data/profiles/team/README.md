# 球队画像（实证 · JSON 查表）

- 主键：**球队名称**（duckdb clubs.name），非 club_id
- 窗口：最近 N 场（默认 50，见 `config/team_profile.json`）
- 核心：`by_name/{team_name}.json` 原始计数/比率
- 标签：config 阈值推导 → `tags`
- 名称外挂：`extensions/names.json`
- 重建：`python modules/profiles/train/build_team_profiles.py`
