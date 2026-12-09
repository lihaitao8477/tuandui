/* ============================================================
   构建 Railway 部署包：从项目根目录复制自包含页面到 deploy/public/
   不改根目录任何文件，现有 116 页原型与回归测试完全不受影响。
   ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

const BASE = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'public');
const UPLOADS = path.join(OUT, 'uploads');
const UPLOAD_TMP = path.join(__dirname, 'uploads.build-tmp');
const read = p => fs.readFileSync(path.join(BASE, p), 'utf8');

// 重建 public/ 时保留已上传的产品图片（图片不写入 db.json，不能随构建被清空）
if (fs.existsSync(UPLOADS)) {
  fs.rmSync(UPLOAD_TMP, { recursive: true, force: true });
  fs.renameSync(UPLOADS, UPLOAD_TMP);
}
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const PAGES = ['index.html', 'salesman/index.html', 'admin-pc/index.html', 'admin-mobile/index.html'];
PAGES.forEach(p => {
  // 保留 Service Worker 注册：PWA 安装（添加到桌面/独立窗口）必须有 SW + manifest + HTTPS
  // 云端版的缓存安全由 sw.js 的 network-first 策略保证，不再删除注册代码
  let html = read(p);
  const dest = path.join(OUT, p);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, html, 'utf8');
  console.log('✓ 页面 ' + p + ' (' + html.length + ' 字符)');
});

// 手机药品盒识别所需本地资源（Tesseract OCR + 中文语言包）
const vendor = path.join(BASE, 'vendor');
if (fs.existsSync(vendor)) {
  fs.cpSync(vendor, path.join(OUT, 'vendor'), { recursive: true });
  console.log('✓ 本地 OCR 与供应商资源');
}

// PWA 清单、Service Worker、离线兜底页
[['salesman/manifest.webmanifest', 'salesman/manifest.webmanifest'],
 ['salesman/sw.js', 'salesman/sw.js'],
 ['salesman/offline.html', 'salesman/offline.html']].forEach(([src, dst]) => {
  const from = path.join(BASE, src);
  if (!fs.existsSync(from)) return;
  const to = path.join(OUT, dst);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  console.log('✓ 资源 ' + dst);
});

const icons = path.join(BASE, 'salesman/icons');
if (fs.existsSync(icons)) {
  const dest = path.join(OUT, 'salesman/icons');
  fs.mkdirSync(dest, { recursive: true });
  fs.readdirSync(icons).forEach(f => {
    fs.copyFileSync(path.join(icons, f), path.join(dest, f));
    console.log('✓ 图标 ' + f);
  });
}

const uploadsDest = path.join(OUT, 'uploads');
if (fs.existsSync(UPLOAD_TMP)) {
  fs.renameSync(UPLOAD_TMP, uploadsDest);
  console.log('✓ 保留已上传产品图片 ' + fs.readdirSync(uploadsDest).length + ' 个文件');
} else {
  fs.mkdirSync(uploadsDest, { recursive: true });
  console.log('✓ 创建空的产品图片目录 public/uploads/');
}

console.log('\n构建完成 → deploy/public/');
console.log('启动：node deploy/server.js');
