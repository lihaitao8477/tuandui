import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8116;
const CDP_PORT = 9351;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-logistics-delete-${process.pid}-${Date.now()}`);
const profile = path.join(temp, 'browser');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function assert(condition, message) { if (!condition) throw new Error(message); }
async function waitFor(fn, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) { last = error; }
    await sleep(120);
  }
  throw new Error(`${label}${last ? `: ${last.message}` : ''}`);
}

class Cdp {
  constructor(url) { this.url = url; this.nextId = 1; this.pending = new Map(); this.listeners = new Map(); }
  async open() {
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', event => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
        return;
      }
      for (const listener of this.listeners.get(message.method) || []) listener(message.params);
    });
  }
  on(method, listener) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(listener);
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
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

async function click(cdp, selector) {
  const clicked = await cdp.eval(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node) return false;
    node.click(); return true;
  })()`);
  assert(clicked, `点击失败: ${selector}`);
  await sleep(120);
}

async function loginRequest(username, password) {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const body = await response.json();
  assert(response.ok && body.ok, `登录失败: ${JSON.stringify(body)}`);
  return response.headers.get('set-cookie').split(';')[0];
}

async function api(cookie, pathname) {
  const response = await fetch(BASE + pathname, { headers: { Cookie: cookie } });
  const body = await response.json();
  assert(response.ok, `接口失败: ${JSON.stringify(body)}`);
  return body;
}

async function deleteOne(cdp, adminCookie, kind, label) {
  const target = await cdp.eval(`(() => {
    const button = document.querySelector('[data-delete-logistics="${kind}"]');
    if (!button) return null;
    const row = button.closest('tr');
    return { id:button.getAttribute('data-id'), name:row.querySelector('td b').innerText.trim(), index:Array.from(document.querySelectorAll('[data-delete-logistics="${kind}"]')).indexOf(button) };
  })()`);
  assert(target, `${label}没有删除按钮`);
  await cdp.eval(`document.querySelectorAll('[data-delete-logistics="${kind}"]')[${target.index}].click()`);
  await waitFor(async () => cdp.eval(`Boolean(document.querySelector('#global-modal [data-ok]'))`), `${label}删除确认框`);
  await click(cdp, '#global-modal [data-ok]');
  await waitFor(async () => {
    const state = await api(adminCookie, '/api/state');
    return !state.data[kind].some(item => item.id === target.id);
  }, `${label}后台删除`);
  await waitFor(async () => !(await cdp.eval(`document.body.innerText`)).includes(target.name), `${label}列表移除`);
  return target;
}

async function main() {
  await fs.mkdir(path.join(temp, 'data'), { recursive: true });
  await fs.mkdir(profile, { recursive: true });
  const source = new Database(path.join(ROOT, 'deploy', 'data', 'medical.sqlite'), { readonly: true });
  await source.backup(path.join(temp, 'data', 'medical.sqlite'));
  source.close();
  const server = spawn(process.execPath, ['deploy/server.js'], {
    cwd: ROOT,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, PORT: String(PORT), DATA_DIR: path.join(temp, 'data'),
      DB_FILE: path.join(temp, 'data', 'medical.sqlite'), UPLOAD_DIR: path.join(temp, 'uploads'),
      LICENSE_FILE_DIR: path.join(temp, 'license-files'), ADMIN_PASSWORD: '12345',
      COOKIE_SECURE: '0', NO_GZIP: '1'
    }
  });
  let logs = '';
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  let edge;
  let cdp;
  const errors = [];
  try {
    await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, '测试服务启动');
    const adminCookie = await loginRequest('admin', '12345');
    edge = spawn(EDGE, [
      '--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`,
      '--no-first-run', '--disable-gpu', '--window-size=1440,1000', 'about:blank'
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
    cdp.on('Runtime.exceptionThrown', event => {
      errors.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text || 'unknown');
    });
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '页面加载');
    await cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'12345'})}).then(r=>r.json())`);
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => {
      const value = await cdp.eval(`({user:window.__CLOUD_USER__,text:document.body.innerText})`);
      return value.user === 'admin' && value.text.includes('经营概览');
    }, '管理员登录');
    await click(cdp, '[data-nav="logistics"]');
    await waitFor(async () => cdp.eval(`document.querySelectorAll('[data-delete-logistics]').length > 0`), '物流删除按钮');
    await click(cdp, '[data-add-logistics="shippers"]');
    await waitFor(async () => cdp.eval(`Boolean(document.querySelector('#global-modal'))`), '新增发货方弹窗');
    const actionButtons = await cdp.eval(`(() => {
      const buttons = Array.from(document.querySelectorAll('#global-modal button')).map(button => button.innerText.trim());
      return { save:buttons.filter(text => text === '保存').length, cancel:buttons.filter(text => text === '取消').length };
    })()`);
    assert(actionButtons.save === 1 && actionButtons.cancel === 1,
      `新增发货方弹窗操作按钮重复: ${JSON.stringify(actionButtons)}`);
    await click(cdp, '#global-modal [data-close]');
    const buttonCounts = await cdp.eval(`({
      warehouses:document.querySelectorAll('[data-delete-logistics="warehouses"]').length,
      shippers:document.querySelectorAll('[data-delete-logistics="shippers"]').length
    })`);
    const shipper = await deleteOne(cdp, adminCookie, 'shippers', '发货方');
    const warehouse = await deleteOne(cdp, adminCookie, 'warehouses', '仓储');
    await cdp.send('Page.reload');
    await waitFor(async () => {
      const text = await cdp.eval('document.body.innerText');
      return text.includes('仓储与发货方');
    }, '刷新物流页面');
    const afterReload = await cdp.eval('document.body.innerText');
    assert(!afterReload.includes(shipper.name) && !afterReload.includes(warehouse.name), '刷新后被删除单位重新出现');
    assert(errors.length === 0, `前端运行时异常: ${errors.join(' | ')}`);
    console.log(JSON.stringify({
      ok: true,
      actionButtons,
      buttonCounts,
      deletedShipper: shipper,
      deletedWarehouse: warehouse,
      persistedAfterReload: true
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
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-logistics-delete-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && logs) process.stderr.write(logs.slice(-4000));
  }
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
