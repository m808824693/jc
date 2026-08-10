/**
 * 剧本预测（signals/odds/script）
 *
 * 由欧赔信号派生比分剧本（纯脚本计算，无 AI）：
 *   稳   → 市场方向剧本（共识方向内赔率最低的 top3 比分）
 *   可疑 → 组合方向剧本（组合方向内赔率最低的 top3 比分）
 *   爆冷 → 冷门剧本（非市场方向 top3 比分，提示共识不可信）
 * 比分来源：竞彩 crs_odds（比分玩法赔率），赔率最低 = 市场最看好。
 */
import type { Dir3 } from "../shared/stats.js";

/** 剧本比分条目 */
export interface ScriptScore {
  /** 比分，如 "1:2" */
  score: string;
  /** 竞彩赔率 */
  odds: number;
  /** 去水隐含概率（%，相对全部比分） */
  p: number;
}

/** 剧本预测结果 */
export interface ScriptPrediction {
  /** 剧本类型：市场方向剧本 / 组合方向剧本 / 冷门剧本 */
  type: string;
  /** 一句话标签（含方向与概率） */
  label: string;
  /** 判定说明 */
  desc: string;
  /** 所属三档 */
  tier: "稳" | "爆冷" | "可疑";
  /** top3 比分 */
  top: ScriptScore[];
  /** 共识方向 */
  cons: Dir3;
  /** 共识概率（%） */
  cons_prob: number;
  /** 评分 */
  score: number;
}

/** 剧本预测输入：扁平信号（pipeline 预计算产物） */
export interface ScriptSigInput {
  tier: "稳" | "爆冷" | "可疑";
  cons: Dir3;
  cons_prob: number;
  score: number;
  combo: { dir: "主不败" | "客不败" | "分胜负"; prob: number };
}

/** 亚盘信号输入（组合预测用：胶着/爆冷档切换让球方向；Q4 强撑矛盾切回欧赔） */
export interface ScriptAsianInput {
  /** 亚盘象限：Q1..Q4 / M0..M2 / null=换边 */
  dom: string | null;
  /** 竞彩让球买卖方向：让主胜/让平 | 让平/让负 | null=无 */
  glBuy: string | null;
  /** 竞彩官方让球数（goal_line：正=主受让、负=主让球），让球结算条件过滤比分用 */
  gl?: number | null;
}

/** 比分方向归类：主胜比分 / 平局比分 / 客胜比分 */
export function scoreDir(score: string): Dir3 {
  const [h, a] = score.split(":").map((x) => +x);
  if (h > a) return "主胜";
  if (h < a) return "客胜";
  return "平";
}

/** 组合方向 → 允许的比分方向集合 */
function comboDirSet(dir: "主不败" | "客不败" | "分胜负"): Dir3[] {
  if (dir === "主不败") return ["主胜", "平"];
  if (dir === "客不败") return ["客胜", "平"];
  return ["主胜", "客胜"]; // 分胜负
}

/**
 * 从 crs_odds（{比分:赔率}）取指定方向集合内赔率最低的 topN 比分。
 * p 为去水隐含概率百分比（相对全部比分）。
 */
export function topScoresByDir(
  crsOdds: Record<string, number> | null | undefined,
  dirSet: Dir3[],
  n = 3
): ScriptScore[] {
  if (!crsOdds || typeof crsOdds !== "object") return [];
  const inv: Record<string, number> = {};
  let sum = 0;
  for (const [k, v] of Object.entries(crsOdds)) {
    if (typeof v === "number" && v > 0 && /^\d+:\d+$/.test(k)) {
      inv[k] = 1 / v;
      sum += 1 / v;
    }
  }
  if (!sum) return [];
  return Object.entries(inv)
    .filter(([k]) => dirSet.includes(scoreDir(k)))
    .map(([k, iv]) => ({ score: k, odds: crsOdds[k], p: +(iv / sum * 100).toFixed(1) }))
    .sort((a, b) => a.odds - b.odds)
    .slice(0, n);
}

/**
 * 让球玩法结算条件过滤 topN 比分（方案 A，2026-08-11 落地）：
 *   让主胜/让平 → 让球后 ≥0 → 主净胜 ≥ -goalLine（主让1 含 1:0/2:1 等主胜1球）
 *   让平/让负   → 让球后 ≤0 → 主净胜 ≤ -goalLine（主受让1 排除平局，只留客胜2球+）
 * 相比 dirSet 近似（客不败={客胜,平}），消除「平局无条件混入」的假命中：
 *   主让1 时平局=让负未中、主受让1 时平局=让主胜未中，均不应进候选。
 * 候选不足 n 个时按方向集合补足（保持 topN 恒有输出）。
 */
export function topScoresByGl(
  crsOdds: Record<string, number> | null | undefined,
  glBuy: string,
  goalLine: number | null,
  dirSet: Dir3[],
  n = 3
): ScriptScore[] {
  if (!crsOdds || typeof crsOdds !== "object") return [];
  const inv: Record<string, number> = {};
  let sum = 0;
  for (const [k, v] of Object.entries(crsOdds)) {
    if (typeof v === "number" && v > 0 && /^\d+:\d+$/.test(k)) {
      inv[k] = 1 / v;
      sum += 1 / v;
    }
  }
  if (!sum) return [];
  const entries = Object.entries(inv).filter(([k]) => dirSet.includes(scoreDir(k)));
  let ok: [string, number][] = entries;
  let rest: [string, number][] = [];
  if (goalLine != null) {
    const cond = (k: string) => {
      const [h, a] = k.split(":").map((x) => +x);
      const net = h - a;
      return glBuy === "让主胜/让平" ? net >= -goalLine : net <= -goalLine;
    };
    ok = entries.filter(([k]) => cond(k));
    rest = entries.filter(([k]) => !cond(k));
  }
  const mk = ([k, iv]: [string, number]): ScriptScore => ({
    score: k,
    odds: crsOdds[k],
    p: +(iv / sum * 100).toFixed(1),
  });
  return [...ok.sort((a, b) => b[1] - a[1]), ...rest.sort((a, b) => b[1] - a[1])].slice(0, n).map(mk);
}

/**
 * 生成剧本预测（组合预测方案）：
 *   稳              → 欧赔方向剧本（共识方向）
 *   胶着/爆冷（含 Q4）→ 让球方向剧本（亚盘推导：主不败/客不败，历史 85%）
 * 细分验证（全历史 Q4 17 场）：Q4+稳 欧赔 70%>让球 50%（稳档信欧赔）；
 *   Q4+爆冷 让球 83%>欧赔 50% → 非稳档一律让球方向（2026-08-10 修正，原 Q4→欧赔方向被周六024 证伪）
 * @param sig 扁平信号（tier/cons/combo）
 * @param crsOdds 竞彩比分赔率 {比分:赔率}
 * @param asian 亚盘信号（可选；缺省回退旧逻辑）
 */
export function scriptPrediction(
  sig: ScriptSigInput,
  crsOdds: Record<string, number> | null | undefined,
  asian?: ScriptAsianInput | null
): ScriptPrediction | null {
  if (!sig || !crsOdds) return null;
  let type: string, label: string, dirSet: Dir3[], desc: string;
  const glBuy = asian?.glBuy ?? null;
  const gl = asian?.gl ?? null;

  if (sig.tier === "稳") {
    type = "市场方向剧本";
    label = `市场看好${sig.cons}（共识概率 ${sig.cons_prob}%）`;
    dirSet = [sig.cons];
    desc = "稳档：评分 ≥60 且共识概率 ≥45%，市场信号一致，按欧赔共识方向给出比分剧本（历史命中 67%）";
  } else if (sig.tier === "可疑" || sig.tier === "爆冷") {
    // 胶着/爆冷（含 Q4 强撑矛盾）→ 让球方向（亚盘推导买卖）
    // 细分验证（全历史）：Q4+稳 欧赔 70%>让球 50%；Q4+爆冷 让球 83%>欧赔 50% → 非稳档一律让球
    if (glBuy === "让主胜/让平") {
      type = "让球方向剧本";
      label = `让球看主不败（亚盘推导：${glBuy}）`;
      dirSet = ["主胜", "平"];
      desc = "胶着/爆冷档欧赔信号打架，切换亚盘让球方向（历史 85%）：看主不败，给出比分剧本";
    } else if (glBuy === "让平/让负") {
      type = "让球方向剧本";
      label = `让球看客不败（亚盘推导：${glBuy}）`;
      dirSet = ["客胜", "平"];
      desc = "胶着/爆冷档欧赔信号打架，切换亚盘让球方向（历史 85%）：看客不败，给出比分剧本";
    } else {
      // 无亚盘判定 → 回退旧逻辑
      if (sig.tier === "可疑") {
        type = "组合方向剧本";
        label = `组合判定：${sig.combo.dir}（组合概率 ${sig.combo.prob}%）`;
        dirSet = comboDirSet(sig.combo.dir);
        desc = "单方向无法判定，用组合方向（主不败/客不败/分胜负）给出比分剧本（历史命中 74%）";
      } else {
        const reverse: "主不败" | "客不败" | "分胜负" =
          sig.cons === "主胜" ? "客不败" : sig.cons === "客胜" ? "主不败" : "分胜负";
        type = "冷门剧本";
        label = `冷门剧本：市场看好${sig.cons}但信号打架，看${reverse}（${sig.cons}难出）`;
        dirSet = comboDirSet(reverse);
        desc = "评分 <60，市场看好方向打不出概率高（历史 69%），按非市场方向的组合（反向补集，含平局）给出比分剧本";
      }
    }
  } else {
    type = "市场方向剧本";
    label = `市场看好${sig.cons}（共识概率 ${sig.cons_prob}%）`;
    dirSet = [sig.cons];
    desc = "按欧赔共识方向给出比分剧本";
  }

  // 比分 top3：让球方向场按让球结算条件过滤（方案 A，含主胜1球/排除无效平局），其余按方向集合
  const top = glBuy ? topScoresByGl(crsOdds, glBuy, gl, dirSet, 3) : topScoresByDir(crsOdds, dirSet, 3);
  return {
    type,
    label,
    desc,
    tier: sig.tier,
    top: top.map((t) => ({ ...t, odds: +t.odds.toFixed(2) })),
    cons: sig.cons,
    cons_prob: sig.cons_prob,
    score: sig.score,
  };
}
