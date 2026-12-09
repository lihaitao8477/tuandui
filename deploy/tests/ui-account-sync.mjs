import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8118;
const CDP_PORT = 9353;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-account-sync-${process.pid}-${Date.now()}`);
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
    await sleep(150);
  }
  throw new Error(`${label}${last ? `: ${last.message}` : ''}`);
}

class Cdp {
  constructor(url) { this.url = url; this.nextId = 1; this.pending = new Map(); }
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
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

async function launchBrowser(port, profile) {
  await fs.mkdir(profile, { recursive: true });
  const proc = spawn(EDGE, [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--disable-gpu', '--window-size=430,900', 'about:blank'
  ], { stdio: 'ignore', windowsHide: true });
  await waitFor(async () => {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return targets.find(target => target.type === 'page');
  }, `浏览器 ${port} 启动`);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const cdp = new Cdp(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  return { proc, cdp };
}

async function loginApi(username, password = '12345') {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const body = await response.json();
  assert(response.ok && body.ok, `API 登录失败: ${JSON.stringify(body)}`);
  return response.headers.get('set-cookie').split(';')[0];
}

async function api(cookie, pathname, options = {}) {
  const response = await fetch(BASE + pathname, {
    ...options,
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie }
  });
  const body = await response.json();
  assert(response.ok, `接口失败: ${JSON.stringify(body)}`);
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
      ...process.env, PORT: String(PORT), DATA_DIR: path.join(temp, 'data'),
      DB_FILE: path.join(temp, 'data', 'medical.sqlite'), UPLOAD_DIR: path.join(temp, 'uploads'),
      LICENSE_FILE_DIR: path.join(temp, 'license-files'), ADMIN_PASSWORD: '12345',
      COOKIE_SECURE: '0', NO_GZIP: '1'
    }
  });
  let logs = '';
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  let salesmanBrowser;
  try {
    await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, '测试服务启动');
    const adminCookie = await loginApi('admin');
    const state = await api(adminCookie, '/api/state');
    const account = state.data.customerAccounts.find(item => item.owner === 'wangjg' && item.status === 'PENDING');
    const customer = account && state.data.customers.find(item => item.id === account.customerId);
    assert(account && customer, '测试数据中没有待激活的药店账户');

    salesmanBrowser = await launchBrowser(CDP_PORT, path.join(temp, 'salesman-browser'));
    await salesmanBrowser.cdp.send('Page.navigate', { url: `${BASE}/salesman/index.html` });
    await waitFor(async () => (await salesmanBrowser.cdp.eval('document.readyState')) === 'complete', '业务员页面加载');
    await salesmanBrowser.cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'wangjg',password:'12345'})}).then(r=>r.json())`);
    await salesmanBrowser.cdp.send('Page.navigate', { url: `${BASE}/salesman/index.html` });
    await waitFor(async () => {
      const value = await salesmanBrowser.cdp.eval(`({user:window.__CLOUD_USER__,text:document.body.innerText})`);
      return value.user === 'wangjg' && value.text.includes('快捷入口');
    }, '业务员登录');
    const before = await salesmanBrowser.cdp.eval(`window.Store.get('customerAccounts').find(item => item.id === ${JSON.stringify(account.id)})?.status || 'missing'`);
    assert(before === 'PENDING', `激活前业务员端状态错误: ${before}`);

    await salesmanBrowser.cdp.eval(`document.querySelector('[data-customer-switch-trigger]')?.click()`);
    await waitFor(async () => salesmanBrowser.cdp.eval(`(() => {
      const menu = document.getElementById('customer-switch-popover');
      return !!menu && ((menu.matches && menu.matches(':popover-open')) || menu.classList.contains('open'));
    })()`), '打开客户切换下拉菜单');
    const beforeVisible = await salesmanBrowser.cdp.eval(`document.getElementById('customer-switch-popover')?.innerText.includes(${JSON.stringify(customer.name)})`);
    assert(!beforeVisible, `激活前切换列表已错误显示 ${customer.name}`);

    await api(adminCookie, '/api/entities/customerAccounts/' + encodeURIComponent(account.id), {
      method: 'PATCH', body: JSON.stringify({ status: 'ACTIVE' })
    });
    const synced = await waitFor(async () => {
      const value = await salesmanBrowser.cdp.eval(`window.Store.get('customerAccounts').find(item => item.id === ${JSON.stringify(account.id)})?.status || 'missing'`);
      return value === 'ACTIVE' ? value : null;
    }, '业务员端自动同步激活状态', 12000);

    await waitFor(async () => {
      return salesmanBrowser.cdp.eval(`(() => {
        const menu = document.getElementById('customer-switch-popover');
        const open = !!menu && ((menu.matches && menu.matches(':popover-open')) || menu.classList.contains('open'));
        return open && menu.innerText.includes(${JSON.stringify(customer.name)});
      })()`);
    }, '已打开的客户切换下拉菜单自动更新');
    console.log(JSON.stringify({
      ok: true,
      user: 'wangjg',
      accountId: account.id,
      customer: customer.name,
      before,
      after: synced,
      autoRefreshedOpenSwitcher: true
    }, null, 2));
  } finally {
    if (salesmanBrowser) {
      try { await salesmanBrowser.cdp.send('Browser.close'); } catch {}
      salesmanBrowser.cdp.close();
      try { salesmanBrowser.proc.kill(); } catch {}
    }
    try { server.kill(); } catch {}
    await sleep(500);
    const tmp = path.resolve(os.tmpdir());
    const target = path.resolve(temp);
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-account-sync-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && logs) process.stderr.write(logs.slice(-4000));
  }
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
