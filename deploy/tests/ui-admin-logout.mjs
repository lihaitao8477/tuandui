import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = 'http://127.0.0.1:8080';
const PORT = 9335;
const profile = path.join(os.tmpdir(), `codex-admin-logout-${process.pid}-${Date.now()}`);
const shots = path.join(os.tmpdir(), `codex-admin-logout-shots-${process.pid}-${Date.now()}`);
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
        return message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result);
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
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

async function login(cdp) {
  const result = await cdp.eval(`fetch('/api/auth/login', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({username: 'admin', password: '12345'})
  }).then(async r => ({status: r.status, body: await r.json()}))`);
  assert(result.status === 200 && result.body.ok, '管理员登录失败');
}

async function screenshot(cdp, name) {
  const result = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const file = path.join(shots, name + '.png');
  await fs.writeFile(file, Buffer.from(result.data, 'base64'));
  return file;
}

async function main() {
  await fs.mkdir(profile, { recursive: true });
  await fs.mkdir(shots, { recursive: true });
  const edge = spawn(EDGE, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--disable-gpu', '--hide-scrollbars', '--window-size=1280,900', 'about:blank'
  ], { stdio: 'ignore', windowsHide: true });
  let cdp;
  const errors = [];
  try {
    await waitFor(async () => {
      const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      return targets.find(item => item.type === 'page');
    }, '浏览器启动');
    const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    cdp = new Cdp(targets.find(item => item.type === 'page').webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    cdp.on('Runtime.exceptionThrown', event => errors.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text || 'unknown'));
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 1, mobile: true });

    await cdp.send('Page.navigate', { url: `${BASE}/admin-mobile/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '手机端加载');
    await login(cdp);
    await cdp.send('Page.navigate', { url: `${BASE}/admin-mobile/index.html` });
    await waitFor(async () => {
      const state = await cdp.eval(`({user: window.__CLOUD_USER__, text: document.body.innerText})`);
      return state.user === 'admin' && state.text.includes('工作台');
    }, '手机端登录');
    const tabs = await cdp.eval(`Array.from(document.querySelectorAll('[data-tab]')).map(el => el.innerText.trim())`);
    assert(tabs.includes('我的'), '手机端底部没有“我的”按键');
    await cdp.eval(`document.querySelector('[data-tab="profile"]').click()`);
    await waitFor(async () => await cdp.eval(`Boolean(document.getElementById('admin-logout'))`), '手机端我的页面');
    const mobileProfileText = await cdp.eval('document.body.innerText');
    assert(mobileProfileText.includes('退出登录'), '手机端没有退出按钮');
    assert(mobileProfileText.includes('前往电脑管理控制台') && !mobileProfileText.includes('前往 PC'),
      '手机管理端仍有英文 PC 文案');
    const mobile = await screenshot(cdp, 'mobile-profile');
    await cdp.eval(`document.getElementById('admin-logout').click()`);
    await waitFor(async () => await cdp.eval(`Boolean(document.querySelector('#global-modal [data-ok]'))`), '手机端退出确认');
    await cdp.eval(`document.querySelector('#global-modal [data-ok]').click()`);
    await waitFor(async () => await cdp.eval(`Boolean(document.getElementById('ad-user'))`), '手机端退出到登录页');
    const mobileSession = await cdp.eval(`fetch('/api/auth/me').then(r => r.json())`);
    assert(mobileSession && mobileSession.ok === false, '手机端退出后服务端会话仍然有效');

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '电脑端加载');
    await login(cdp);
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => await cdp.eval(`Boolean(document.getElementById('pc-account'))`), '电脑端登录');
    await cdp.eval(`document.getElementById('pc-account').click()`);
    await waitFor(async () => await cdp.eval(`Boolean(document.querySelector('#global-modal [data-ok]'))`), '电脑端退出确认');
    await cdp.eval(`document.querySelector('#global-modal [data-ok]').click()`);
    await waitFor(async () => await cdp.eval(`Boolean(document.getElementById('ad-user'))`), '电脑端退出到登录页');
    const pcSession = await cdp.eval(`fetch('/api/auth/me').then(r => r.json())`);
    assert(pcSession && pcSession.ok === false, '电脑端退出后服务端会话仍然有效');
    assert(errors.length === 0, `前端运行时异常: ${errors.join(' | ')}`);
    console.log(JSON.stringify({ ok: true, tabs, mobileShot: mobile, mobileLogoutVerified: true, pcLogoutVerified: true }, null, 2));
  } finally {
    if (cdp) {
      try { await cdp.send('Browser.close'); } catch {}
      cdp.close();
    }
    try { edge.kill(); } catch {}
    await sleep(500);
    const tmp = path.resolve(os.tmpdir());
    const target = path.resolve(profile);
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-admin-logout-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
  }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
