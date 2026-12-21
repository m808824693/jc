// GitHub Pages 部署：output/ → docs/（独立 git 仓库），推送 jc-daily-report
// 用法：
//   node scripts/deploy-pages.mjs          # 复制产物 + 自动 commit（不推送）
//   node scripts/deploy-pages.mjs --push   # 复制 + commit + push 到 jc-daily-report
// Pages 配置：jc-daily-report 仓库 → Settings → Pages → Deploy from a branch → main / "/"
import { execSync } from 'node:child_process';
import { writeFileSync, existsSync, mkdirSync, readdirSync, rmSync, cpSync } from 'node:fs';
import { join } from 'node:path';

const REPO = 'https://github.com/chinjiaqing/jc-daily-report.git';
const PUSH = process.argv.includes('--push');
// CI（GitHub Actions）跨仓库推送：存在 DEPLOY_TOKEN 时用 token URL；本地保持原样走本机凭据
const PUSH_URL = process.env.DEPLOY_TOKEN
  ? `https://x-access-token:${process.env.DEPLOY_TOKEN}@github.com/chinjiaqing/jc-daily-report.git`
  : REPO;
const run = (cmd, opts = {}) => execSync(cmd, { stdio: 'inherit', ...opts });

// 1. 复制构建产物（保留 docs/.git 历史，只清空其余内容）
console.log('[deploy:pages] 复制 output/ → docs/ ...');
mkdirSync('docs', { recursive: true });
for (const e of readdirSync('docs')) {
  if (e !== '.git') rmSync(join('docs', e), { recursive: true, force: true });
}
cpSync('output', 'docs', { recursive: true });
writeFileSync('docs/.nojekyll', '');
// 1b. 写入仓库 README（来自项目根模板，避免每次重建丢失）
if (existsSync('README.pages.md')) {
  run('cp README.pages.md docs/README.md');
}

// 2. 一次性初始化 docs 独立仓库（remote 指向 jc-daily-report）
if (!existsSync('docs/.git')) {
  console.log('[deploy:pages] 初始化 docs 独立仓库 → ' + REPO);
  run('git init -b main', { cwd: 'docs' });
  run(`git remote add origin ${REPO}`, { cwd: 'docs' });
}

// 3. commit（CI 模式：先注入 git 身份，否则 commit 报 "Author identity unknown"）
if (process.env.DEPLOY_TOKEN) {
  run('git config user.email "actions@github.com" && git config user.name "GitHub Actions"', { cwd: 'docs' });
}
run('git add -A', { cwd: 'docs' });
const date = new Date().toISOString().slice(0, 10);
run(`git commit -m "build: ${date} 每日报告" --allow-empty`, { cwd: 'docs' });

// 4. push（仅 --push；首次需已配置 GitHub 凭据）
if (PUSH) {
  if (process.env.DEPLOY_TOKEN) {
    // CI 模式：token URL 覆盖 push 远端（fetch 仍用公开 URL）+ force（每次全新 init，历史分叉）
    run(`git remote set-url --push origin ${PUSH_URL}`, { cwd: 'docs' });
    console.log('[deploy:pages] CI 模式：force 推送（产物快照覆盖）→ jc-daily-report ...');
    run('git push -u origin main --force', { cwd: 'docs' });
  } else {
    console.log('[deploy:pages] 推送 → jc-daily-report ...');
    run('git push -u origin main', { cwd: 'docs' });
  }
  console.log('[deploy:pages] 完成，Pages 将自动更新。');
} else {
  console.log('[deploy:pages] 已 commit，未推送。确认无误后执行：pnpm deploy:pages --push');
}
