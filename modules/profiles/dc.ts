/**
 * modules/profiles/dc.ts —— Dixon–Coles 模型查询
 * 读 data/profiles/dc/model.json（football-model train/dc_dixon_coles 训练产物），
 * 按 duckdb 球队名对齐：期望进球 λ → DC 比分矩阵 → 胜平负概率 + 比分 Top5。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
let cache: any = null;

export function getDcModel(): any {
  if (cache !== null) return cache;
  const candidates = [
    join(here, "../../../data/profiles/dc/model.json"),
    join(process.cwd(), "data/profiles/dc/model.json"),
  ];
  for (const p of candidates) {
    if (!existsSync(p)) continue;
    try {
      cache = JSON.parse(readFileSync(p, "utf-8"));
      return cache;
    } catch {
      /* 下一条候选 */
    }
  }
  cache = null;
  return null;
}

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const pois = (k: number, lam: number): number => Math.pow(lam, k) * Math.exp(-lam) / FACT[k];

export type DcMatchup = {
  league: string;
  leagueName: string;
  n: number;
  lh: number;
  la: number;
  homeWin: number;
  draw: number;
  awayWin: number;
  scores: { score: string; p: number }[];
  goals: { goals: number; p: number }[]; // 总进球概率 Top5
};

export function dcMatchup(homeKey: string | null, awayKey: string | null): DcMatchup | null {
  const model = getDcModel();
  if (!model) return null;
  const h = homeKey ? model.teams[homeKey] : null;
  const a = awayKey ? model.teams[awayKey] : null;
  if (!h || !a || h.league !== a.league) return null;
  const lg = model.leagues[h.league];
  if (!lg) return null;

  const lh = Math.exp(lg.home_adv + h.att - a.def);
  const la = Math.exp(a.att - h.def);
  const rho = lg.rho;
  const tau = (i: number, j: number): number => {
    if (i === 0 && j === 0) return 1 - lh * la * rho;
    if (i === 0 && j === 1) return 1 + lh * rho;
    if (i === 1 && j === 0) return 1 + la * rho;
    if (i === 1 && j === 1) return 1 - rho;
    return 1;
  };

  const MAX = 10;
  const cells: { i: number; j: number; p: number }[] = [];
  let homeWin = 0, draw = 0, awayWin = 0;
  for (let i = 0; i <= MAX; i++) {
    for (let j = 0; j <= MAX; j++) {
      const p = tau(i, j) * pois(i, lh) * pois(j, la);
      if (p <= 0 || !Number.isFinite(p)) continue;
      cells.push({ i, j, p });
      if (i > j) homeWin += p;
      else if (i === j) draw += p;
      else awayWin += p;
    }
  }
  const sum = homeWin + draw + awayWin || 1;
  homeWin /= sum;
  draw /= sum;
  awayWin /= sum;
  const scores = cells.sort((x, y) => y.p - x.p).slice(0, 5).map((c) => ({ score: `${c.i}:${c.j}`, p: c.p / sum }));
  // 总进球概率（0..10 聚合 → Top5）
  const goalAgg = new Map<number, number>();
  for (const c of cells) goalAgg.set(c.i + c.j, (goalAgg.get(c.i + c.j) ?? 0) + c.p);
  const goals = [...goalAgg.entries()]
    .map(([g, p]) => ({ goals: g, p: p / sum }))
    .sort((x, y) => y.p - x.p)
    .slice(0, 5);
  return { league: h.league, leagueName: lg.name, n: lg.n, lh, la, homeWin, draw, awayWin, scores, goals };
}
