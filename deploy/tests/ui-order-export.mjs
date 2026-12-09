import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = 'http://127.0.0.1:8080';
const PORT = 9337;
const profile = path.join(os.tmpdir(), `codex-order-export-${process.pid}-${Date.now()}`);
const output = path.join(os.tmpdir(), `codex-order-export-${process.pid}-${Date.now()}.xlsx`);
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
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({username: 'admin', password: '12345'})
  }).then(async r => ({status: r.status, body: await r.json()}))`);
  assert(result.status === 200 && result.body.ok, '管理员登录失败');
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

async function main() {
  await fs.mkdir(profile, { recursive: true });
  const edge = spawn(EDGE, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,1000', 'about:blank'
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

    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '电脑端加载');
    await login(cdp);
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => {
      const state = await cdp.eval(`({user: window.__CLOUD_USER__, text: document.body.innerText})`);
      return state.user === 'admin' && state.text.includes('经营概览');
    }, '电脑端登录');
    await click(cdp, '[data-nav="orders"]');
    await waitFor(async () => await cdp.eval(`Boolean(document.getElementById('orders-export'))`), '电脑端导出按钮');

    const exported = await cdp.eval(`(() => {
      const sheets = window.UI.orderExportSheets(window.Store.get('orders'));
      const bytes = window.UI.buildExcelPackage(sheets);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      }
      return {
        base64: btoa(binary),
        sheetNames: sheets.map(sheet => sheet.name),
        detailHeaders: sheets[0].rows[0],
        detailRows: sheets[0].rows.length,
        sample: sheets[0].rows.find((row, index) => index > 0 && row[3] && row[6]),
        summaryRows: sheets[1].rows.length
      };
    })()`);
    await fs.writeFile(output, Buffer.from(exported.base64, 'base64'));
    assert(exported.sheetNames.join('|') === '订单药品明细|订单汇总', 'Excel 工作表名称不正确');
    for (const header of ['业务经理','客户/药店','药品名称','参考单价（元）','数量','小计（元）']) {
      assert(exported.detailHeaders.includes(header), `Excel 缺少字段: ${header}`);
    }
    assert(exported.detailRows > 1 && exported.summaryRows > 1, 'Excel 中没有订单明细');
    assert(exported.sample && exported.sample[3] && exported.sample[6] && Number(exported.sample[9]) >= 0 && Number(exported.sample[10]) > 0, '业务经理、药品或价格明细不完整');

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 1, mobile: true });
    await cdp.send('Page.navigate', { url: `${BASE}/admin-mobile/index.html` });
    await waitFor(async () => {
      const state = await cdp.eval(`({user: window.__CLOUD_USER__, text: document.body.innerText})`);
      return state.user === 'admin' && state.text.includes('快捷审批');
    }, '手机端加载');
    await click(cdp, '[data-nav="orders"]');
    await waitFor(async () => await cdp.eval(`Boolean(document.getElementById('orders-export'))`), '手机端导出按钮');
    assert(errors.length === 0, `前端运行时异常: ${errors.join(' | ')}`);
    console.log(JSON.stringify({
      ok: true,
      output,
      sheetNames: exported.sheetNames,
      detailRows: exported.detailRows,
      summaryRows: exported.summaryRows,
      sample: exported.sample,
      pcButton: true,
      mobileButton: true
    }, null, 2));
  } finally {
    if (cdp) {
      try { await cdp.send('Browser.close'); } catch {}
      cdp.close();
    }
    try { edge.kill(); } catch {}
    await sleep(500);
    const tmp = path.resolve(os.tmpdir());
    const target = path.resolve(profile);
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-order-export-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
  }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
