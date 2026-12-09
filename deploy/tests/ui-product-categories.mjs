import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = 'http://127.0.0.1:8080';
const PORT = 9336;
const profile = path.join(os.tmpdir(), `codex-product-category-ui-${process.pid}-${Date.now()}`);
const shots = path.join(os.tmpdir(), `codex-product-category-shots-${process.pid}-${Date.now()}`);
const categories = ['抗微生物药（抗生素）', '解热镇痛抗炎药', '心血管系统用药', '消化系统用药', '降血糖药（内分泌系统用药）', '营养补充药', '中成药'];
const expected = ['全部'].concat(categories);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function assert(condition, message) { if (!condition) throw new Error(message); }
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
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

async function login(cdp, username) {
  const result = await cdp.eval(`fetch('/api/auth/login', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({username: ${JSON.stringify(username)}, password: '12345'})
  }).then(async r => ({status: r.status, body: await r.json()}))`);
  assert(result.status === 200 && result.body.ok, `登录失败: ${username}`);
}

async function click(cdp, selector) {
  const ok = await cdp.eval(`(() => {
    const nodes = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
    const node = nodes.find(el => el.offsetParent !== null) || nodes[0];
    if (!node) return false;
    node.click();
    return true;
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
  const edge = spawn(EDGE, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,1000', 'about:blank'
  ], { stdio: 'ignore', windowsHide: true });
  let cdp;
  const runtimeErrors = [];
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
    cdp.on('Runtime.exceptionThrown', event => runtimeErrors.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text || 'unknown'));
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 1, mobile: true });

    await cdp.send('Page.navigate', { url: `${BASE}/admin-mobile/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '手机管理端加载');
    await login(cdp, 'admin');
    await cdp.send('Page.navigate', { url: `${BASE}/admin-mobile/index.html` });
    await waitFor(async () => {
      const state = await cdp.eval(`({user: window.__CLOUD_USER__, text: document.body.innerText})`);
      return state.user === 'admin' && state.text.includes('工作台');
    }, '手机管理端登录');
    await click(cdp, '[data-nav="data.products"]');
    await waitFor(async () => await cdp.eval(`document.querySelectorAll('[data-product-cat]').length >= 8`), '手机端分类按钮');
    const mobileCategories = await cdp.eval(`Array.from(document.querySelectorAll('[data-product-cat]')).map(el => el.innerText.trim())`);
    assert(same(mobileCategories, expected), `手机端分类不匹配: ${mobileCategories.join(' | ')}`);
    await click(cdp, '[data-product-cat="降血糖药（内分泌系统用药）"]');
    assert((await cdp.eval(`document.querySelectorAll('[data-product-row]').length`)) >= 1, '手机端分类筛选无结果');
    const mobileShot = await screenshot(cdp, 'mobile-categories');

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => {
      const state = await cdp.eval(`({user: window.__CLOUD_USER__, text: document.body.innerText})`);
      return state.user === 'admin' && state.text.includes('经营概览');
    }, '电脑管理端登录');
    await click(cdp, '[data-nav="products"]');
    await waitFor(async () => await cdp.eval(`document.querySelectorAll('[data-product-cat]').length >= 8`), '电脑端分类按钮');
    const pcCategories = await cdp.eval(`Array.from(document.querySelectorAll('[data-product-cat]')).map(el => el.innerText.trim())`);
    assert(same(pcCategories, expected), `电脑端分类不匹配: ${pcCategories.join(' | ')}`);
    await click(cdp, '[data-nav="products.edit?mode=new"]');
    const productOptions = await cdp.eval(`Array.from(document.querySelectorAll('#prod-form [name="cat"] option')).map(el => el.value)`);
    assert(same(productOptions, categories), `新增药品分类选项不匹配: ${productOptions.join(' | ')}`);
    const pcShot = await screenshot(cdp, 'pc-product-category-options');

    await cdp.eval(`fetch('/api/auth/logout', {method:'POST'}).then(r => r.json())`);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 1, mobile: true });
    await cdp.send('Page.navigate', { url: `${BASE}/salesman/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '业务员端加载');
    await login(cdp, 'salesman');
    await cdp.send('Page.navigate', { url: `${BASE}/salesman/index.html` });
    await waitFor(async () => {
      const state = await cdp.eval(`({user: window.__CLOUD_USER__, text: document.body.innerText})`);
      return state.user === 'salesman' && state.text.includes('购物广场');
    }, '业务员端登录');
    await click(cdp, '[data-tab="plaza"]');
    await waitFor(async () => await cdp.eval(`document.querySelectorAll('.fchip[data-cat]').length >= 8`), '业务员端分类');
    const salesmanCategories = await cdp.eval(`Array.from(document.querySelectorAll('.fchip[data-cat]')).map(el => el.innerText.trim())`);
    assert(same(salesmanCategories, expected), `业务员端分类不匹配: ${salesmanCategories.join(' | ')}`);
    await click(cdp, '.fchip[data-cat="心血管系统用药"]');
    const visibleCards = await cdp.eval(`Array.from(document.querySelectorAll('[data-product-row]')).map(el => el.innerText)`);
    assert(visibleCards.length >= 1 && visibleCards.every(text => text.includes('心血管系统用药')), '业务员端分类筛选结果不正确');
    const salesmanShot = await screenshot(cdp, 'salesman-product-categories');

    assert(runtimeErrors.length === 0, `前端运行时异常: ${runtimeErrors.join(' | ')}`);
    console.log(JSON.stringify({ ok: true, categories, mobileShot, pcShot, salesmanShot }, null, 2));
  } finally {
    if (cdp) {
      try { await cdp.send('Browser.close'); } catch {}
      cdp.close();
    }
    try { edge.kill(); } catch {}
    await sleep(500);
    const tmp = path.resolve(os.tmpdir());
    const target = path.resolve(profile);
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-product-category-ui-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
  }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
