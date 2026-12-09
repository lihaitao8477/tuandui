import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PORT = 8102;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-roles-${process.pid}-${Date.now()}`);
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
async function login(username, password = '12345') {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ username, password })
  });
  const body = await response.json();
  assert(response.ok && body.ok, `登录失败 ${username}: ${JSON.stringify(body)}`);
  return response.headers.get('set-cookie').split(';')[0];
}
async function api(cookie, pathname, options = {}) {
  const response = await fetch(BASE + pathname, {
    ...options,
    headers: { ...(options.body ? {'Content-Type':'application/json'} : {}), Cookie:cookie }
  });
  return { response, body: await response.json() };
}

async function main() {
  await fs.mkdir(temp, { recursive:true });
  const source = new Database(path.join(ROOT, 'deploy', 'data', 'medical.sqlite'), { readonly:true });
  await source.backup(path.join(temp, 'medical.sqlite'));
  source.close();
  const server = spawn(process.execPath, ['deploy/server.js'], {
    cwd:ROOT, windowsHide:true, stdio:['ignore','pipe','pipe'],
    env:{ ...process.env, PORT:String(PORT), DATA_DIR:temp, DB_FILE:path.join(temp,'medical.sqlite'),
      UPLOAD_DIR:path.join(temp,'uploads'), LICENSE_FILE_DIR:path.join(temp,'license-files'),
      ADMIN_PASSWORD:'12345', COOKIE_SECURE:'0', NO_GZIP:'1' }
  });
  let logs=''; server.stdout.on('data', c => { logs += c; }); server.stderr.on('data', c => { logs += c; });
  try {
    await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, '测试服务启动');
    const admin = await login('admin');
    let state = await api(admin, '/api/state');
    assert(state.body.data.roles.length === 4, '角色数量不正确');
    assert(state.body.data.permissionCatalog.length === 8, '权限目录不完整');
    const operatorRole = state.body.data.roles.find(role => role.code === 'operator');
    assert(operatorRole.permissions.includes('products.manage'), '运营人员默认缺少药品管理权限');

    const suffix = Date.now().toString().slice(-6);
    const createdUser = await api(admin, '/api/entities/users', {
      method:'POST',
      body: JSON.stringify({ username:'op' + suffix, role:'operator', name:'权限测试运营', phone:'13800001111', county:'双桥区', team:'测试团队', status:'ACTIVE', password:'Operator!2026' })
    });
    assert(createdUser.response.status === 201, `创建运营账号失败: ${JSON.stringify(createdUser.body)}`);
    const operator = await login('op' + suffix, 'Operator!2026');
    const product = {
      name:'权限测试药品' + suffix, code:'RP' + suffix, spec:'10片/盒', origin:'承德', maker:'测试药厂',
      price:10, memberPrice:9, stock:10, cat:'中成药', warehouse:'承德中心仓', shipper:'顺丰医药',
      delivery:'常温', status:'ACTIVE'
    };
    let result = await api(operator, '/api/entities/products', { method:'POST', body:JSON.stringify(product) });
    assert(result.response.status === 201, `有权限时新增药品失败: ${JSON.stringify(result.body)}`);

    result = await api(admin, '/api/roles/operator', {
      method:'POST',
      body:JSON.stringify({ name:'运营人员', duties:'仅查看订单', sensitive:'不可审核资金', permissions:['orders.view'] })
    });
    assert(result.response.ok && result.body.ok, `保存角色失败: ${JSON.stringify(result.body)}`);
    assert(result.body.role.permissions.length === 1 && result.body.role.permissions[0] === 'orders.view', '保存后的权限不正确');

    result = await api(operator, '/api/entities/products', {
      method:'POST', body:JSON.stringify({ ...product, code:'RPX' + suffix, name:'权限撤销测试' + suffix })
    });
    assert(result.response.status === 403, `移除权限后仍可新增药品: ${JSON.stringify(result.body)}`);
    result = await api(operator, '/api/roles/operator', {
      method:'POST', body:JSON.stringify({ name:'越权修改', permissions:['products.manage'] })
    });
    assert(result.response.status === 403, '普通角色仍可修改角色权限');
    state = await api(admin, '/api/state');
    const saved = state.body.data.roles.find(role => role.code === 'operator');
    assert(saved.permissions.length === 1 && saved.duties === '仅查看订单', '角色权限未持久化');
    console.log(JSON.stringify({ ok:true, roles:state.body.data.roles.length, permissions:state.body.data.permissionCatalog.length, operatorBefore:operatorRole.permissions, operatorAfter:saved.permissions }, null, 2));
  } finally {
    try { server.kill(); } catch {}
    await sleep(500);
    const tmp=path.resolve(os.tmpdir()), target=path.resolve(temp);
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-roles-')) await fs.rm(target,{recursive:true,force:true});
    if (server.exitCode && server.exitCode !== 0 && logs) process.stderr.write(logs.slice(-4000));
  }
}
main().catch(error => { console.error(error.stack || error); process.exitCode=1; });
