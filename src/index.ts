// football-report 入口（占位）
//
// 后续在此组织「拉取比赛 → DC 模型预测 → 生成报告」主流程。
// 当前仅作为 TS 工程的可编译入口，避免 `pnpm build` 无输入报错。

export function main(): void {
  // TODO: 实现报告生成主流程
}

// 便于 `node dist/index.js` 直接运行
if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
