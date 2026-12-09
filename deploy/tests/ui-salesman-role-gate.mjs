import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8132;
const CDP_PORT = Number(process.env.E2E_CDP_PORT || 9358);
const externalBase = process.env.E2E_BASE_URL || '';
const BASE = (externalBase || `http://127.0.0.1:${PORT}`).replace(/\/+$/, '');
const runLocalServer = !externalBase;
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || '12345';
const SALES_USER = process.env.E2E_SALESMAN_USER || 'salesman';
const SALES_PASSWORD = process.env.E2E_SALESMAN_PASSWORD || (runLocalServer ? '12345' : '');
const temp = path.join(os.tmpdir(), `haotian-role-gate-${process.pid}-${Date.now()}`);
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
let server = null;
if (runLocalServer) {
  const source = new Database(path.join(ROOT, 'deploy', 'data', 'medical.sqlite'), { readonly: true });
  await source.backup(path.join(temp, 'medical.sqlite'));
  source.close();
  server = spawn(process.execPath, ['deploy/server.js'], {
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
      ADMIN_PASSWORD,
      COOKIE_SECURE: '0',
      NO_GZIP: '1'
    }
  });
}
let logs = '';
if (server) {
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
}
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

  await navigate(cdp, `${BASE}/salesman/index.html`);
  const adminLogin = await cdp.eval(`fetch('/api/auth/login', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({username:'admin',password:${JSON.stringify(ADMIN_PASSWORD)}})
  }).then(async response => ({status:response.status,body:await response.json()}))`);
  assert(adminLogin.status === 200 && adminLogin.body.role === 'super_admin', '管理员登录失败');

  await navigate(cdp, `${BASE}/salesman/index.html`);
  await waitFor(async () => await cdp.eval(`Boolean(document.getElementById('lg-user'))`), '业务员登录页');
  const adminView = await cdp.eval(`({
    text:document.body.innerText,
    role:window.__CLOUD_ROLE__,
    user:window.__CLOUD_USER__,
    loginVisible:Boolean(document.getElementById('lg-user')),
    registrationVisible:Boolean(document.querySelector('[data-login-tab="up"]'))
  })`);
  assert(adminView.role === 'guest' && adminView.user === 'guest',
    '管理员会话不应注入业务员端');
  assert(adminView.loginVisible && adminView.registrationVisible, '管理员进入业务员端时未显示登录注册页');
  assert(!adminView.text.includes('张明远'), '管理员会话仍显示演示业务员姓名');

  await cdp.eval(`document.querySelector('[data-login-tab="up"]').click()`);
  await waitFor(async () => await cdp.eval(`Boolean(document.getElementById('rg-name'))`), '注册页');
  const registration = await cdp.eval(`({
    name:document.getElementById('rg-name').value,
    user:document.getElementById('rg-user').value,
    county:document.getElementById('rg-county').value,
    phone:document.getElementById('rg-phone').value
  })`);
  assert(!registration.name && !registration.user && !registration.county && !registration.phone, '注册页存在预填业务员资料');

  let salesmanLoginWorks = null;
  if (SALES_PASSWORD) {
    await navigate(cdp, `${BASE}/salesman/index.html`);
    await waitFor(async () => await cdp.eval(`Boolean(document.getElementById('lg-user'))`), '业务员登录页');
    await cdp.eval(`document.getElementById('lg-user').value=${JSON.stringify(SALES_USER)};document.getElementById('lg-pwd').value=${JSON.stringify(SALES_PASSWORD)};document.getElementById('lg-btn').click()`);
    await waitFor(async () => {
      const state = await cdp.eval(`({user:window.__CLOUD_USER__,role:window.__CLOUD_ROLE__,text:document.body.innerText})`);
      return state.user === SALES_USER && state.role === 'salesman' && state.text.includes('工作台');
    }, '业务员登录后首页');
    salesmanLoginWorks = true;
  }

  console.log(JSON.stringify({
    ok: true,
    adminSessionShowsLogin: true,
    demoNameHidden: true,
    registrationFieldsEmpty: registration,
    salesmanLoginWorks
  }, null, 2));
} finally {
  if (cdp) cdp.close();
  try { edge.kill(); } catch {}
  if (server) {
    server.kill('SIGTERM');
    await waitFor(async () => server.exitCode !== null, '服务退出', 10000).catch(() => server.kill('SIGKILL'));
    if (server.exitCode && server.exitCode !== 0 && logs) console.error(logs.slice(-3000));
  }
  await sleep(500);
  await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
}
