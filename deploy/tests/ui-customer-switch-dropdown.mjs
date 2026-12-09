import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8133;
const CDP_PORT = 9360;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `haotian-customer-switch-${process.pid}-${Date.now()}`);
const profile = path.join(temp, 'browser');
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
    await sleep(100);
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
  close() { try { this.ws.close(); } catch {} }
}

async function navigate(cdp, url) {
  await cdp.send('Page.navigate', { url });
  await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '页面加载');
}

await fs.mkdir(profile, { recursive: true });
const source = new Database(path.join(ROOT, 'deploy', 'data', 'medical.sqlite'), { readonly: true });
await source.backup(path.join(temp, 'medical.sqlite'));
source.close();

const server = spawn(process.execPath, ['deploy/server.js'], {
  cwd: ROOT,
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    PORT: String(PORT),
    DATA_DIR: temp,
    DB_FILE: path.join(temp, 'medical.sqlite'),
    BACKUP_DIR: path.join(temp, 'backups'),
    UPLOAD_DIR: path.join(temp, 'uploads'),
    IMAGES_DB: path.join(temp, 'images.json'),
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
const edge = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--disable-gpu', '--window-size=430,900', 'about:blank'
], { stdio: 'ignore', windowsHide: true });
let cdp;

try {
  await waitFor(async () => (await fetch(BASE + '/api/health')).ok, '服务启动');
  await waitFor(async () => (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json())
    .find(item => item.type === 'page'), '浏览器启动');
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  cdp = new Cdp(targets.find(item => item.type === 'page').webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 430, height: 900, deviceScaleFactor: 1, mobile: true
  });

  await navigate(cdp, `${BASE}/salesman/index.html`);
  const login = await cdp.eval(`fetch('/api/auth/login', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({username:'salesman',password:'12345'})
  }).then(async response => ({status:response.status,body:await response.json()}))`);
  assert(login.status === 200 && login.body.ok, '业务员登录失败');
  await navigate(cdp, `${BASE}/salesman/index.html`);
  await waitFor(async () => await cdp.eval(`Boolean(document.querySelector('[data-customer-switch-trigger]'))`), '首页客户切换');

  const initial = await cdp.eval(`(() => {
    const trigger = document.querySelector('[data-customer-switch-trigger]');
    const accounts = window.Store.get('customerAccounts').filter(a => a.owner === window.__CLOUD_USER__ && a.status === 'ACTIVE');
    return {
      triggerText: trigger.innerText.trim(),
      avatarInHero: Boolean(document.querySelector('.hero .avatar')),
      accountContextVisible: Boolean(document.querySelector('.account-context')),
      accounts: accounts.map(a => ({id:a.id, customer:window.Store.find('customers', a.customerId)}))
    };
  })()`);
  assert(initial.triggerText.includes('客户切换'), '右上角未显示客户切换');
  assert(!initial.avatarInHero, '右上角姓名头像仍存在');
  assert(!initial.accountContextVisible, '顶部药店账户上下文栏仍然存在');
  assert(initial.accounts.length >= 2, '客户切换样本不足');

  await cdp.eval(`document.querySelector('[data-customer-switch-trigger]').click()`);
  await waitFor(async () => await cdp.eval(`(() => {
    const pop=document.getElementById('customer-switch-popover');
    return Boolean(pop && (pop.matches(':popover-open') || pop.classList.contains('open')));
  })()`), '客户切换下拉菜单');
  const menu = await cdp.eval(`({
    options:document.querySelectorAll('[data-customer-switch-view]').length,
    text:document.getElementById('customer-switch-popover').innerText
  })`);
  assert(menu.options === initial.accounts.length + 1, '客户下拉菜单数量不正确');
  assert(menu.text.includes('县区经理主页'), '下拉菜单缺少经理主页入口');
  await cdp.eval(`document.querySelector('[data-customer-switch-register]').click()`);
  await waitFor(async () => {
    const page = await cdp.eval(`({
      form:Boolean(document.getElementById('reg-form')),
      title:document.querySelector('.appbar h2')?.innerText || ''
    })`);
    return page.form && (page.title.includes('客户注册') || page.title.includes('药店注册'));
  }, '客户切换中的新客户注册入口');
  await cdp.eval(`window.__testNav('home')`);
  await waitFor(async () => await cdp.eval(`Boolean(document.querySelector('[data-customer-switch-trigger]'))`), '返回首页');

  const target = initial.accounts[1];
  await cdp.eval(`document.querySelector('[data-customer-switch-trigger]').click()`);
  await waitFor(async () => await cdp.eval(`document.getElementById('customer-switch-popover').matches(':popover-open')`), '重新打开客户切换');
  await cdp.eval(`document.querySelector('[data-customer-switch-view="${target.id}"]').click()`);
  await waitFor(async () => {
    const title = await cdp.eval(`document.querySelector('.hero-account-title').innerText.trim()`);
    return title === target.customer.name;
  }, '切换客户界面');
  const switched = await cdp.eval(`({
    title:document.querySelector('.hero-account-title').innerText.trim(),
    current:localStorage.getItem('hr-account-' + window.__CLOUD_USER__),
    mode:localStorage.getItem('hr-view-mode-' + window.__CLOUD_USER__)
  })`);
  assert(switched.title === target.customer.name, '切换后未显示对应药店/诊所名称');
  assert(switched.current === target.id && switched.mode === 'store', '客户切换状态未持久化');

  await cdp.eval(`window.__testNav('orders')`);
  await waitFor(async () => (await cdp.eval(`document.querySelector('.appbar h2')?.innerText || ''`)).includes('订货单'), '子页面加载');
  assert(!(await cdp.eval(`Boolean(document.querySelector('.account-context'))`)), '子页面仍显示顶部账户上下文栏');
  await cdp.eval(`window.__testNav('home')`);
  await waitFor(async () => await cdp.eval(`Boolean(document.querySelector('[data-customer-switch-trigger]'))`), '返回首页');
  await cdp.eval(`document.querySelector('[data-customer-switch-trigger]').click()`);
  await waitFor(async () => await cdp.eval(`document.getElementById('customer-switch-popover').matches(':popover-open')`), '再次打开客户切换');
  await cdp.eval(`document.querySelector('[data-customer-switch-view="__manager__"]').click()`);
  await waitFor(async () => (await cdp.eval(`document.querySelector('.hero-account-title').innerText`)).includes('县区经理'), '切回经理主页');

  console.log(JSON.stringify({
    ok: true,
    trigger: initial.triggerText,
    accountOptions: initial.accounts.length,
    selectedCustomer: target.customer.name,
    managerSwitchBack: true
  }, null, 2));
} finally {
  if (cdp) cdp.close();
  try { edge.kill(); } catch {}
  server.kill('SIGTERM');
  await waitFor(async () => server.exitCode !== null, '服务退出', 10000).catch(() => server.kill('SIGKILL'));
  if (server.exitCode && server.exitCode !== 0 && logs) console.error(logs.slice(-3000));
  await sleep(500);
  await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
}
