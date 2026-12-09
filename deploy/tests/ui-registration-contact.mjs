import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = 'http://127.0.0.1:8080';
const PORT = 9338;
const profile = path.join(os.tmpdir(), `codex-registration-contact-${process.pid}-${Date.now()}`);
const shots = path.join(os.tmpdir(), `codex-registration-contact-shots-${process.pid}-${Date.now()}`);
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
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({username:'admin',password:'12345'})
  }).then(async r => ({status:r.status, body:await r.json()}))`);
  assert(result.status === 200 && result.body.ok, '管理员登录失败');
}
async function click(cdp, selector, text) {
  const ok = await cdp.eval(`(() => {
    const nodes = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
    const node = ${text ? `nodes.find(el => el.innerText.includes(${JSON.stringify(text)}))` : 'nodes[0]'};
    if (!node) return false;
    node.click(); return true;
  })()`);
  assert(ok, `点击失败: ${selector}`);
  await sleep(250);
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
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,1000', 'about:blank'], { stdio:'ignore', windowsHide:true });
  let cdp;
  try {
    await waitFor(async () => (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(x => x.type === 'page'), '浏览器启动');
    const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    cdp = new Cdp(targets.find(x => x.type === 'page').webSocketDebuggerUrl);
    await cdp.open(); await cdp.send('Page.enable'); await cdp.send('Runtime.enable');

    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '电脑端加载');
    await login(cdp);
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => {
      const state = await cdp.eval(`({user:window.__CLOUD_USER__, text:document.body.innerText})`);
      return state.user === 'admin' && state.text.includes('经营概览');
    }, '电脑端登录');
    await click(cdp, '[data-nav="registrations"]');
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('18731434433'), '电脑端审核列表完整电话');
    await click(cdp, 'table.tbl tbody tr', '周霞');
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('联系电话'), '电脑端申请详情');
    let text = await cdp.eval('document.body.innerText');
    assert(text.includes('18731434433') && !text.includes('187****4433'), '电脑端联系电话仍被掩码');
    assert(text.includes('待审核') && !text.includes('PENDING'), '电脑端状态没有全部中文化');
    const pcShot = await screenshot(cdp, 'pc-registration-detail');

    await cdp.send('Emulation.setDeviceMetricsOverride', { width:430, height:900, deviceScaleFactor:1, mobile:true });
    await cdp.send('Page.navigate', { url: `${BASE}/admin-mobile/index.html` });
    await waitFor(async () => {
      const state = await cdp.eval(`({user:window.__CLOUD_USER__, text:document.body.innerText})`);
      return state.user === 'admin' && state.text.includes('快捷审批');
    }, '手机端加载');
    await click(cdp, '[data-nav="approvals.reg"]');
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('周霞'), '手机端待审核列表');
    await click(cdp, '[data-nav^="approvals.reg.detail"]', '周霞');
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('联系电话'), '手机端申请详情');
    text = await cdp.eval('document.body.innerText');
    assert(text.includes('18731434433') && !text.includes('187****4433'), '手机端联系电话仍被掩码');
    assert(text.includes('待审核') && !text.includes('PENDING'), '手机端状态没有全部中文化');
    const mobileShot = await screenshot(cdp, 'mobile-registration-detail');
    console.log(JSON.stringify({ ok:true, pcShot, mobileShot, phone:'18731434433', status:'待审核' }, null, 2));
  } finally {
    if (cdp) { try { await cdp.send('Browser.close'); } catch {} cdp.close(); }
    try { edge.kill(); } catch {}
    await sleep(500);
    const tmp = path.resolve(os.tmpdir());
    const target = path.resolve(profile);
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-registration-contact-')) {
      await fs.rm(target, { recursive:true, force:true });
    }
  }
}
main().catch(error => { console.error(error.stack || error); process.exitCode=1; });
