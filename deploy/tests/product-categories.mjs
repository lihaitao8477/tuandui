import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PORT = 8101;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-product-categories-${process.pid}-${Date.now()}`);
const categories = ['抗微生物药（抗生素）', '解热镇痛抗炎药', '心血管系统用药', '消化系统用药', '降血糖药（内分泌系统用药）', '营养补充药', '中成药'];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function assert(condition, message) { if (!condition) throw new Error(message); }
async function waitFor(fn, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try { const value = await fn(); if (value) return value; }
    catch (error) { last = error; }
    await sleep(120);
  }
  throw new Error(`${label}${last ? `: ${last.message}` : ''}`);
}
async function api(cookie, pathname, options = {}) {
  const response = await fetch(BASE + pathname, {
    ...options,
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie }
  });
  return { response, body: await response.json() };
}

async function main() {
  await fs.mkdir(temp, { recursive: true });
  const source = new Database(path.join(ROOT, 'deploy', 'data', 'medical.sqlite'), { readonly: true });
  await source.backup(path.join(temp, 'medical.sqlite'));
  source.close();
  const server = spawn(process.execPath, ['deploy/server.js'], {
    cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, PORT: String(PORT), DATA_DIR: temp, DB_FILE: path.join(temp, 'medical.sqlite'),
      UPLOAD_DIR: path.join(temp, 'uploads'), LICENSE_FILE_DIR: path.join(temp, 'license-files'),
      ADMIN_PASSWORD: '12345', COOKIE_SECURE: '0', NO_GZIP: '1'
    }
  });
  let logs = '';
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  try {
    await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, '测试服务启动');
    const login = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: '12345' })
    });
    assert(login.ok, '管理员登录失败');
    const cookie = login.headers.get('set-cookie').split(';')[0];
    let state = await api(cookie, '/api/state');
    assert(state.response.ok, '读取药品失败');
    const migrated = [...new Set(state.body.data.products.map(item => item.cat))].sort();
    assert(migrated.every(cat => categories.includes(cat)), `数据库存在旧分类: ${migrated.join('、')}`);
    for (const category of categories) assert(migrated.includes(category), `迁移后缺少分类: ${category}`);

    const suffix = Date.now().toString().slice(-7);
    const created = await api(cookie, '/api/entities/products', {
      method: 'POST',
      body: JSON.stringify({
        name: '分类测试药品' + suffix, code: 'CAT' + suffix, spec: '10片/盒', origin: '承德',
        maker: '测试药厂', price: 10, memberPrice: 9, stock: 10, cat: '抗生素',
        warehouse: '承德中心仓', shipper: '顺丰医药', delivery: '常温', status: 'ACTIVE'
      })
    });
    assert(created.response.status === 201 && created.body.ok, `新增药品失败: ${JSON.stringify(created.body)}`);
    state = await api(cookie, '/api/state');
    const product = state.body.data.products.find(item => item.id === created.body.id);
    assert(product.cat === categories[0], `新增时旧分类未归一化: ${product.cat}`);

    const updated = await api(cookie, '/api/entities/products/' + encodeURIComponent(product.id), {
      method: 'PATCH', body: JSON.stringify({ cat: '心脑血管' })
    });
    assert(updated.response.ok, '更新药品分类失败');
    state = await api(cookie, '/api/state');
    assert(state.body.data.products.find(item => item.id === product.id).cat === categories[2], '更新时旧分类未归一化');
    console.log(JSON.stringify({ ok: true, categories, migratedCategories: migrated }, null, 2));
  } finally {
    try { server.kill(); } catch {}
    await sleep(500);
    const tmp = path.resolve(os.tmpdir());
    const target = path.resolve(temp);
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-product-categories-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && logs) process.stderr.write(logs.slice(-4000));
  }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
