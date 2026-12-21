/**
 * 11ty 站点构建配置
 * input: src/site（模板+数据） output: output-prediction（纯静态产物，file:// 可开）
 * 说明：竞彩赛程站（scripts/build-jc-site.mjs）也写 output/，两套站产物必须分开，避免互相覆盖。
 * 两步构建：`eleventy --env.pass=detail` 只生成比赛详情页（跳过首页），
 * 再跑一次 `eleventy` 生成首页（此时详情页已存在，保证首页链接指向真实文件）。
 */
export default function (eleventyConfig) {
  eleventyConfig.setTemplateFormats(['njk', 'html', '11ty.js']);
  // 两步构建第一步：PASS=detail（scripts/run-eleventy.mjs detail）→ 只生成比赛 html，跳过首页
  if (process.env.PASS === 'detail') {
    eleventyConfig.ignores.add('src/site/index.njk');
  }
  return {
    dir: {
      input: 'src/site',
      output: 'output-prediction',
      includes: '_includes',
      layouts: '_includes/layouts',
      data: '_data',
    },
  };
}
