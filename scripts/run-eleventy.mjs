// 构建辅助：`node scripts/run-eleventy.mjs [detail]`
// - 无参数：全量构建（详情页 + 首页）
// - detail：PASS=detail 环境变量，.eleventy.js 据此忽略首页模板（先生成比赛 html）
// 用法（两步构建，保证先生成比赛页再生成首页）：
//   node scripts/run-eleventy.mjs detail && node scripts/run-eleventy.mjs
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cmd = join(__dirname, '..', 'node_modules', '@11ty', 'eleventy', 'cmd.cjs');

const env = { ...process.env };
if (process.argv[2] === 'detail') env.PASS = 'detail';

execSync(`${process.execPath} "${cmd}"`, { stdio: 'inherit', env });
