/* ============================================================
   自包含构建脚本 · node build-standalone.js
   将 shared 的 CSS/JS 内联进各端 index.html，
   生成无需跨目录资源的单文件版本，彻底规避 file:// 协议下的
   浏览器安全策略拦截（预览面板 / 双击打开均可正常登录使用）。
   说明：原始分文件源码保留在 *.src.html，便于继续开发。
   ============================================================ */
const fs = require('fs');
const path = require('path');

const BASE = __dirname;
const read = p => fs.readFileSync(path.join(BASE, p), 'utf8');
const write = (p, s) => fs.writeFileSync(path.join(BASE, p), s, 'utf8');

const CSS = read('shared/app.css');
const STORE = read('shared/store.js');
const UI = read('shared/ui.js');

const TARGETS = [
  { html: 'salesman/index.html', js: 'salesman/app.js' },
  { html: 'admin-pc/index.html', js: 'admin-pc/app.js' },
  { html: 'admin-mobile/index.html', js: 'admin-mobile/app.js' }
];

TARGETS.forEach(t => {
  let html = read(t.html);
  // 首次构建时备份分文件源码
  const srcPath = path.join(BASE, t.html.replace('index.html', 'index.src.html'));
  if (!fs.existsSync(srcPath)) write(t.html.replace('index.html', 'index.src.html'), html);

  // 已内联过则先还原到 src 版本，保证幂等（兼容新旧两种标记）
  var inlined = html.indexOf('<!-- ===[INLINED APP.CSS]=== -->') > -1 ||
                html.indexOf('/* ===[INLINED APP.CSS]=== */') > -1 ||
                html.indexOf('/* ===INLINED APP.CSS=== */') > -1;
  if (inlined) html = read(t.html.replace('index.html', 'index.src.html'));

  // 兼容旧版可见标记：清除历史遗留的 /* ===...=== */ 文本
  html = html.replace(/^\/\* ===\[INLINED (APP\.CSS|STORE\.JS|UI\.JS|APP\.JS)\]=== \*\/\n/gm, '');

  // 内部登记模式（2026-12-06）：不再挂载任何支付界面补丁
  const appjs = read(t.js);

  // 1) CSS 内联（标记放在 style 标签内，作为 CSS 注释，绝不会显示在页面）
  html = html.replace(
    /<link rel="stylesheet" href="\.\.\/shared\/app\.css">/,
    '<!-- ===[INLINED APP.CSS]=== -->\n<style>\n/* ===INLINED APP.CSS=== */\n' + CSS + '\n</style>'
  );
  // 2) 三个外部脚本内联（保留原顺序：store → ui → app）
  html = html.replace(
    /<script src="\.\.\/shared\/store\.js"><\/script>\s*<script src="\.\.\/shared\/ui\.js"><\/script>\s*<script src="app\.js"><\/script>/,
    '<!-- ===[INLINED STORE.JS]=== -->\n<script>\n' + STORE + '\n</script>\n' +
    '<!-- ===[INLINED UI.JS]=== -->\n<script>\n' + UI + '\n</script>\n' +
    '<!-- ===[INLINED APP.JS]=== -->\n<script>\n' + appjs + '\n</script>'
  );

  write(t.html, html);
  const stillExternal = /<script src=|<link rel="stylesheet"/.test(html);
  console.log('✓ ' + t.html + ' (' + html.length + ' 字符) ' + (stillExternal ? '⚠ 仍有外部资源' : '完全自包含'));
});

// 统一入口页同样内联 store.js（用于重置数据按钮）
let entry = read('index.html');
const entrySrc = path.join(BASE, 'index.src.html');
if (!fs.existsSync(entrySrc)) write('index.src.html', entry);
if (entry.indexOf('<!-- ===[INLINED APP.CSS]=== -->') > -1 || entry.indexOf('/* ===[INLINED APP.CSS]=== */') > -1 || entry.indexOf('/* ===INLINED APP.CSS=== */') > -1) entry = read('index.src.html');
entry = entry.replace(/^\/\* ===\[INLINED (APP\.CSS|STORE\.JS)\]=== \*\/\n/gm, '');
entry = entry.replace(/<link rel="stylesheet" href="shared\/app\.css">/, '<!-- ===[INLINED APP.CSS]=== -->\n<style>\n/* ===INLINED APP.CSS=== */\n' + CSS + '\n</style>');
entry = entry.replace(/<script src="shared\/store\.js"><\/script>/, '<!-- ===[INLINED STORE.JS]=== -->\n<script>\n' + STORE + '\n</script>');
write('index.html', entry);
console.log('✓ index.html (' + entry.length + ' 字符) 完全自包含');
console.log('\n构建完成：三端可直接双击 / 预览面板打开，无需本地服务器。');
