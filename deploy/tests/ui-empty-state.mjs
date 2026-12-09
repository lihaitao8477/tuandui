import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = (process.env.E2E_BASE_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const PORT = Number(process.env.E2E_CDP_PORT || 9357);
const username = process.env.E2E_ADMIN_USER || 'admin';
const password = process.env.E2E_ADMIN_PASSWORD || '';
const profile = path.join(os.tmpdir(), `codex-empty-state-${process.pid}-${Date.now()}`);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFor(fn, label, timeout = 20000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(120);
  }
  throw new Error(`${label}${last ? `: ${last.message}` : ''}`);
}

class Cdp {
  constructor(url) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }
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
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

async function navigate(cdp, url) {
  await cdp.send('Page.navigate', { url });
  await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', `加载 ${url}`);
}

async function verifyRoutes(cdp, routes, shell, label) {
  const result = await cdp.eval(`(async () => {
    const out = [];
    for (const route of ${JSON.stringify(routes)}) {
      try {
        window.__testNav(route, {});
        await new Promise(resolve => setTimeout(resolve, 80));
        const text = document.body ? document.body.innerText : '';
        out.push({
          route,
          ok:Boolean(document.querySelector(${JSON.stringify(shell)})) && text.trim().length > 5 &&
            !/undefined|NaN/.test(text),
          chars:text.trim().length
        });
      } catch (error) {
        out.push({ route, ok:false, error:String(error && error.message || error) });
      }
    }
    return out;
  })()`);
  const failed = result.filter(item => !item.ok);
  assert(!failed.length, `${label} 空库页面失败：${JSON.stringify(failed)}`);
  return result.length;
}

assert(password, '请通过 E2E_ADMIN_PASSWORD 提供管理员密码');
await fs.mkdir(profile, { recursive: true });
const edge = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--disable-gpu', '--window-size=1440,1000', 'about:blank'
], { stdio: 'ignore', windowsHide: true });
let cdp;
const runtimeErrors = [];

try {
  await waitFor(async () => (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json())
    .find(item => item.type === 'page'), '浏览器启动');
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  cdp = new Cdp(targets.find(item => item.type === 'page').webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  cdp.on('Runtime.exceptionThrown', event => {
    runtimeErrors.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text || 'unknown');
  });

  await navigate(cdp, `${BASE}/admin-pc/index.html`);
  const login = await cdp.eval(`fetch('/api/auth/login', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({username:${JSON.stringify(username)},password:${JSON.stringify(password)}})
  }).then(async response => ({status:response.status,body:await response.json()}))`);
  assert(login.status === 200 && login.body.ok, '管理员登录失败');
  await navigate(cdp, `${BASE}/admin-pc/index.html`);
  await waitFor(async () => (await cdp.eval('window.__CLOUD_USER__')) === 'admin', '管理员会话');
  const pcRoutes = [
    'dashboard', 'dashboard.todo', 'dashboard.stats', 'registrations', 'users',
    'customerAccounts', 'roles', 'customers', 'licenses', 'products', 'logistics',
    'promotions', 'orders', 'tasks', 'paymentSubjects', 'payments', 'reconcile',
    'pointsRules', 'gifts', 'redemptions', 'pointsLedger', 'pointsReports',
    'ranking', 'reminders', 'auditLogs'
  ];
  const pcCount = await verifyRoutes(cdp, pcRoutes, '.admin-content', '管理员 PC');

  await navigate(cdp, `${BASE}/admin-mobile/index.html`);
  await waitFor(async () => (await cdp.eval('window.__CLOUD_USER__')) === 'admin', '手机管理员会话');
  const mobileRoutes = [
    'home', 'approvals', 'approvals.reg', 'approvals.customer', 'approvals.license',
    'approvals.payment', 'orders', 'data', 'data.products', 'data.promotions',
    'data.gifts', 'data.rules', 'ranking', 'reminders', 'notices', 'profile', 'profile.audit'
  ];
  const mobileCount = await verifyRoutes(cdp, mobileRoutes, '.mobile-shell', '管理员手机');
  assert(runtimeErrors.length === 0, '空库页面出现运行时异常：' + runtimeErrors.join('\n'));
  console.log(JSON.stringify({ ok:true, base:BASE, adminPcRoutes:pcCount, adminMobileRoutes:mobileCount }, null, 2));
} finally {
  if (cdp) cdp.close();
  try { edge.kill(); } catch {}
  await sleep(500);
  try { await fs.rm(profile, { recursive: true, force: true }); } catch {}
}
