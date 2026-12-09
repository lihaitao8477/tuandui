import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8120;
const CDP_PORT = 9355;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-salesman-register-${process.pid}-${Date.now()}`);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFor(fn, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(150);
  }
  throw new Error(`${label}${last ? `: ${last.message}` : ''}`);
}

class Cdp {
  constructor(url) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
  }

  async open() {
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', event => {
      const message = JSON.parse(String(event.data));
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, userGesture: true
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result.value;
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

async function loginApi(username, password = '12345') {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const body = await response.json();
  assert(response.ok && body.ok, `管理员登录失败: ${JSON.stringify(body)}`);
  return response.headers.get('set-cookie').split(';')[0];
}

async function api(cookie, pathname) {
  const response = await fetch(BASE + pathname, { headers: { Cookie: cookie } });
  const body = await response.json();
  assert(response.ok, `接口失败 ${pathname}: ${JSON.stringify(body)}`);
  return body;
}

async function main() {
  await fs.mkdir(path.join(temp, 'data'), { recursive: true });
  const source = new Database(path.join(ROOT, 'deploy', 'data', 'medical.sqlite'), { readonly: true });
  await source.backup(path.join(temp, 'data', 'medical.sqlite'));
  source.close();
  const server = spawn(process.execPath, ['deploy/server.js'], {
    cwd: ROOT,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR: path.join(temp, 'data'),
      DB_FILE: path.join(temp, 'data', 'medical.sqlite'),
      UPLOAD_DIR: path.join(temp, 'uploads'),
      LICENSE_FILE_DIR: path.join(temp, 'license-files'),
      TASK_FILE_DIR: path.join(temp, 'task-files'),
      ADMIN_PASSWORD: '12345',
      COOKIE_SECURE: '0',
      NO_GZIP: '1'
    }
  });
  let logs = '';
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });

  let edge;
  let cdp;
  try {
    await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, '测试服务启动');
    const adminCookie = await loginApi('admin');
    edge = spawn(EDGE, [
      '--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${path.join(temp, 'browser')}`,
      '--no-first-run', '--disable-gpu', '--window-size=430,900', 'about:blank'
    ], { stdio: 'ignore', windowsHide: true });
    await waitFor(async () => {
      const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      return targets.find(target => target.type === 'page');
    }, '浏览器启动');
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    cdp = new Cdp(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    await cdp.send('Page.navigate', { url: `${BASE}/salesman/index.html` });
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('注册申请'), '业务员登录页');
    await cdp.eval(`document.querySelector('[data-login-tab="up"]').click()`);
    await waitFor(async () => cdp.eval(`Boolean(document.getElementById('rg-btn'))`), '注册申请表单');

    const suffix = String(Date.now()).slice(-8);
    const name = '杨兴文';
    const username = 'yangxingwen' + suffix;
    const phone = '138' + suffix;
    await cdp.eval(`(() => {
      document.getElementById('rg-name').value = ${JSON.stringify(name)};
      document.getElementById('rg-user').value = ${JSON.stringify(username)};
      document.getElementById('rg-pwd').value = 'Secure!Pass2026';
      document.getElementById('rg-phone').value = ${JSON.stringify(phone)};
      const county = document.getElementById('rg-county');
      county.selectedIndex = 1;
      document.getElementById('rg-btn').click();
    })()`);
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('注册申请已提交到管理员后台'), '业务员端提交成功提示');

    const state = await api(adminCookie, '/api/state');
    const registration = state.data.registrations.find(item => item.name === name && item.phone === phone);
    assert(registration, '管理员状态中没有收到业务员注册申请');
    assert(registration.username === username && registration.status === 'PENDING', '注册申请字段或状态错误');
    const audit = state.data.auditLogs.find(item =>
      item.action === '提交县区经理注册申请' && item.target === name &&
      String(item.after?.registrationId || '') === registration.id
    );
    assert(audit, '工作日志没有记录注册申请');

    await cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'12345'})}).then(r=>r.json())`);
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => {
      const current = await cdp.eval(`({user:window.__CLOUD_USER__,text:document.body.innerText})`);
      return current.user === 'admin' && current.text.includes('经营概览');
    }, '管理员端登录');
    await cdp.eval(`window.__testNav('registrations')`);
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes(name), '管理员注册审核列表');
    await cdp.eval(`document.querySelector('[data-row="${registration.id}"]').click()`);
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('注册申请详情'), '管理员注册申请详情');
    await cdp.eval(`document.getElementById('appr').click()`);
    await waitFor(async () => {
      const page = await cdp.eval(`({
        heading: document.querySelector('.admin-content h1')?.textContent.trim() || '',
        active: document.querySelector('.nav-item.on')?.dataset.nav || ''
      })`);
      return page.heading === '县区经理注册审核' && page.active === 'registrations';
    }, '注册审核通过后返回审核列表');
    const statusOnList = await cdp.eval(`document.querySelector('[data-row="${registration.id}"]')?.innerText || ''`);
    assert(statusOnList.includes('已通过'), `返回列表后状态未即时更新: ${statusOnList}`);
    await cdp.eval(`window.__testNav('auditLogs')`);
    await waitFor(async () => {
      const text = await cdp.eval('document.body.innerText');
      return text.includes('提交县区经理注册申请') && text.includes(name);
    }, '管理员工作日志');

    await waitFor(async () => {
      return cdp.eval(`window.Store.get('users').some(item => item.username === ${JSON.stringify(username)})`);
    }, '审核通过账号同步到业务员列表');
    await cdp.eval(`window.__testNav('users.detail', {username:${JSON.stringify(username)}})`);
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('县区经理详情'), '县区经理详情');
    const userDetail = await cdp.eval(`(() => {
      const rows = Array.from(document.querySelectorAll('.admin-content .grid.c2 > div'));
      const values = {};
      rows.forEach(row => {
        const label = row.querySelector('.small.muted')?.textContent.trim();
        const value = row.querySelector('.mt1')?.innerText.trim();
        if (label && value) values[label] = value;
      });
      return values;
    })()`);
    assert(userDetail['系统角色'] === '县区经理', `系统角色未中文化: ${userDetail['系统角色']}`);
    assert(userDetail['状态'] === '已启用', `账号状态未中文化: ${userDetail['状态']}`);

    await cdp.eval(`window.__testNav('roles')`);
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('角色与权限'), '角色与权限列表');
    const roleText = await cdp.eval(`document.querySelector('.admin-content')?.innerText || ''`);
    assert(!/\b(?:ADMIN|COUNTY_ADMIN|FINANCE|OPERATOR)\b/.test(roleText), '角色列表仍显示英文角色标识');

    const ledgerId = await cdp.eval(`window.Store.get('pointsLedgers')[0]?.id || ''`);
    if (ledgerId) {
      await cdp.eval(`window.__testNav('pointsLedger.detail', {id:${JSON.stringify(ledgerId)}})`);
      await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('积分流水详情'), '积分流水详情');
      const ledgerText = await cdp.eval(`document.querySelector('.admin-content')?.innerText || ''`);
      assert(!/\b(?:EARN|REDEEM|REVERSE|REFUND)\b/.test(ledgerText), '积分流水详情仍显示英文类型代码');
    }

    console.log(JSON.stringify({
      ok: true,
      registrationId: registration.id,
      name,
      username,
      phone,
      status: registration.status,
      adminListVisible: true,
      returnedToRegistrationList: true,
      chineseRoleAndStatus: true,
      auditLogVisible: true
    }, null, 2));
  } finally {
    if (cdp) {
      try { await cdp.send('Browser.close'); } catch {}
      cdp.close();
    }
    try { edge?.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(500);
    const tmp = path.resolve(os.tmpdir());
    const target = path.resolve(temp);
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-salesman-register-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && logs) process.stderr.write(logs.slice(-5000));
  }
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
