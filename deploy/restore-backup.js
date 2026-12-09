'use strict';
/*
 * Restore a backup bundle created by db.backupNow().
 * The service must be stopped before restore. Existing data is moved aside.
 *
 * Usage:
 *   node deploy/restore-backup.js /data/backups/backup-scheduled-... --confirm
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const source = process.argv[2] ? path.resolve(process.argv[2]) : '';
const confirmed = process.argv.includes('--confirm');
const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));

function fail(message) {
  console.error('恢复中止：' + message);
  process.exit(1);
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

if (!source) fail('请提供备份目录');
if (!confirmed) fail('恢复会覆盖当前数据，请确认服务已停止并追加 --confirm');
if (!fs.existsSync(path.join(source, 'manifest.json'))) fail('备份目录缺少 manifest.json');

const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
if (manifest.format !== 'haotian-medical-backup-v1') fail('不支持的备份格式');
const databaseFile = path.join(source, manifest.database.file);
if (!fs.existsSync(databaseFile)) fail('备份数据库不存在');
if (sha256File(databaseFile) !== manifest.database.sha256) fail('备份数据库 SHA-256 校验失败');
if (manifest.images) {
  const imagesFile = path.join(source, 'images.json');
  if (!fs.existsSync(imagesFile) || sha256File(imagesFile) !== manifest.images.sha256) {
    fail('images.json 校验失败');
  }
}
function verifyFiles(group, folder) {
  const entries = group && Array.isArray(group.entries) ? group.entries : [];
  entries.forEach(entry => {
    const file = path.join(source, folder, entry.path);
    if (!fs.existsSync(file) || fs.statSync(file).size !== entry.bytes || sha256File(file) !== entry.sha256) {
      fail(folder + '/' + entry.path + ' 校验失败');
    }
  });
}
verifyFiles(manifest.uploads, 'uploads');
verifyFiles(manifest.licenseFiles, 'license-files');
verifyFiles(manifest.taskFiles, 'task-files');
const check = new Database(databaseFile, { readonly: true, fileMustExist: true });
try {
  const quick = check.pragma('quick_check', { simple: true });
  if (quick !== 'ok') fail('备份数据库 quick_check 失败：' + quick);
} finally {
  check.close();
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const aside = path.join(dataDir, '_pre-restore-' + stamp);
fs.mkdirSync(aside, { recursive: true });

function moveIfExists(name) {
  const current = path.join(dataDir, name);
  if (fs.existsSync(current)) fs.renameSync(current, path.join(aside, name));
}

function copyIfExists(name) {
  const from = path.join(source, name);
  if (fs.existsSync(from)) fs.cpSync(from, path.join(dataDir, name), { recursive: true, force: true });
}

[
  'medical.sqlite', 'medical.sqlite-wal', 'medical.sqlite-shm',
  'images.json', 'uploads', 'license-files', 'task-files'
].forEach(moveIfExists);
fs.copyFileSync(databaseFile, path.join(dataDir, 'medical.sqlite'));
copyIfExists('images.json');
copyIfExists('uploads');
copyIfExists('license-files');
copyIfExists('task-files');

console.log('恢复完成。数据库 quick_check=ok。');
console.log('恢复前数据已移动到：' + aside);
