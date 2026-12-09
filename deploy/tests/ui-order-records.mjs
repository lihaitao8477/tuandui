import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = 'http://127.0.0.1:8080';
const PORT = 9333;
const profile = path.join(os.tmpdir(), `codex-order-ui-${process.pid}-${Date.now()}`);
const screenshots = path.join(os.tmpdir(), `codex-order-ui-shots-${process.pid}`);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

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

  async eval(expression, awaitPromise = true) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true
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

async function waitFor(fn, message, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(150);
  }
  throw new Error(`${message}${lastError ? `: ${lastError.message}` : ''}`);
}

async function getJson(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`${url} -> HTTP ${response.status}`);
  return response.json();
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertNoPaymentStage(text, label) {
  for (const forbidden of ['待支付', '已支付', '支付状态', '支付方式']) {
    assert(!text.includes(forbidden), `${label}仍显示“${forbidden}”`);
  }
}

async function waitForApp(cdp, expected) {
  await waitFor(async () => {
    const state = await cdp.eval(`({
      ready: document.readyState,
      text: document.body ? document.body.innerText : '',
      user: window.__CLOUD_USER__ || ''
    })`);
    return state.ready === 'complete' && state.user === 'admin' && state.text.includes(expected) ? state : null;
  }, `等待页面“${expected}”加载`);
}

async function clickNav(cdp, nav) {
  const clicked = await cdp.eval(`(() => {
    const nodes = Array.from(document.querySelectorAll('[data-nav="${nav}"]'));
    const node = nodes.find(el => el.offsetParent !== null) || nodes[0];
    if (!node) return false;
    node.click();
    return true;
  })()`);
  assert(clicked, `找不到导航入口 ${nav}`);
  await sleep(300);
}

async function openOrder(cdp, orderNo) {
  const clicked = await cdp.eval(`(() => {
    const nodes = Array.from(document.querySelectorAll('[data-nav^="orders.detail"]'));
    const node = nodes.find(el => el.innerText.includes(${JSON.stringify(orderNo)}));
    if (!node) return false;
    node.click();
    return true;
  })()`);
  assert(clicked, `找不到订单 ${orderNo}`);
  await waitFor(async () => {
    const text = await cdp.eval('document.body.innerText');
    return text.includes(orderNo) && text.includes('药品明细');
  }, `等待订单 ${orderNo} 详情`);
}

async function screenshot(cdp, name) {
  const result = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const file = path.join(screenshots, `${name}.png`);
  await fs.writeFile(file, Buffer.from(result.data, 'base64'));
  return file;
}

async function main() {
  await fs.mkdir(screenshots, { recursive: true });
  const edge = spawn(EDGE, [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--disable-gpu',
    '--hide-scrollbars',
    '--window-size=1280,900',
    'about:blank'
  ], { stdio: 'ignore', windowsHide: true });

  let cdp;
  const runtimeErrors = [];
  try {
    await waitFor(() => getJson(`http://127.0.0.1:${PORT}/json/list`), '等待无头浏览器启动');
    const targets = await getJson(`http://127.0.0.1:${PORT}/json/list`);
    const target = targets.find(item => item.type === 'page');
    assert(target, '无头浏览器没有页面目标');
    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    cdp.on('Runtime.exceptionThrown', event => {
      runtimeErrors.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text || 'unknown');
    });

    await cdp.send('Page.navigate', { url: `${BASE}/admin-mobile/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '等待手机端页面');
    const login = await cdp.eval(`fetch('/api/auth/login', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({username: 'admin', password: '12345'})
    }).then(async response => ({status: response.status, body: await response.json()}))`);
    assert(login.status === 200 && login.body.ok, `管理员登录失败: ${JSON.stringify(login)}`);

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 430,
      height: 900,
      deviceScaleFactor: 1,
      mobile: true
    });
    await cdp.send('Page.navigate', { url: `${BASE}/admin-mobile/index.html` });
    await waitForApp(cdp, '工作台');
    await clickNav(cdp, 'orders');
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('订货单记录'), '等待手机端订货单记录');
    let text = await cdp.eval('document.body.innerText');
    assertNoPaymentStage(text, '手机端订货单列表');
    for (const expected of ['康泰医药连锁', '订货金额']) {
      assert(text.includes(expected), `手机端订单列表缺少“${expected}”`);
    }
    const sampleOrderNos = await cdp.eval(`window.Store.get('orders').slice(0, 2).map(item => item.orderNo)`);
    assert(sampleOrderNos.length >= 2, '订单测试样本不足两条');
    const mobileListShot = await screenshot(cdp, 'mobile-orders');

    await openOrder(cdp, sampleOrderNos[0]);
    text = await cdp.eval('document.body.innerText');
    assertNoPaymentStage(text, '手机端 O5002 详情');
    assert(text.includes('药品明细') && text.includes('订货金额'), '手机端 O5002 详情缺少订货信息');
    assert(!(await cdp.eval('Boolean(document.querySelector("#o-appr, #o-rej"))')), '手机端订单详情仍存在审核按钮');
    const mobileDetailShot = await screenshot(cdp, 'mobile-order-detail-O5002');

    await clickNav(cdp, 'home');
    await clickNav(cdp, 'orders');
    await openOrder(cdp, sampleOrderNos[1]);
    text = await cdp.eval('document.body.innerText');
    assertNoPaymentStage(text, '手机端 O5005 详情');
    assert(text.includes('药品明细'), '手机端 O5005 详情缺少药品明细');

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false
    });
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitForApp(cdp, '经营概览');
    await clickNav(cdp, 'orders');
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('订货单记录'), '等待电脑端订货单记录');
    text = await cdp.eval('document.body.innerText');
    assertNoPaymentStage(text, '电脑端订货单列表');
    assert(text.includes('康泰医药连锁'), '电脑端订单列表缺少历史订单');
    const pcListShot = await screenshot(cdp, 'pc-orders');

    await openOrder(cdp, sampleOrderNos[0]);
    text = await cdp.eval('document.body.innerText');
    assertNoPaymentStage(text, '电脑端 O5002 详情');
    assert(text.includes('药品明细') && text.includes('订货金额'), '电脑端 O5002 详情缺少订货信息');
    const pcDetailShot = await screenshot(cdp, 'pc-order-detail-O5002');

    await clickNav(cdp, 'orders');
    await openOrder(cdp, sampleOrderNos[1]);
    text = await cdp.eval('document.body.innerText');
    assertNoPaymentStage(text, '电脑端 O5005 详情');
    assert(text.includes('药品明细'), '电脑端 O5005 详情缺少药品明细');

    await clickNav(cdp, 'dashboard.todo');
    text = await cdp.eval('document.body.innerText');
    assert(!text.includes('待支付') && !text.includes('账户支付确认'), '电脑端待办仍显示付款事项');

    await clickNav(cdp, 'dashboard');
    await cdp.eval(`window.UI.exportCsv = function (name, rows) { window.__ORDER_EXPORT__ = {name: name, rows: rows}; }`);
    const exported = await cdp.eval(`(() => {
      const button = document.getElementById('export-report');
      if (!button) return false;
      button.click();
      return window.__ORDER_EXPORT__ || false;
    })()`);
    assert(exported, '电脑端报表未生成');
    const csv = JSON.stringify(exported.rows);
    assertNoPaymentStage(csv, '电脑端导出报表');

    assert(runtimeErrors.length === 0, `页面运行时异常: ${runtimeErrors.join(' | ')}`);
    console.log(JSON.stringify({
      ok: true,
      checked: [
        'mobile order list',
        'mobile O5002 detail',
        'mobile O5005 detail',
        'pc order list',
        'pc O5002 detail',
        'pc O5005 detail',
        'pc todo',
        'pc export'
      ],
      screenshots: [mobileListShot, mobileDetailShot, pcListShot, pcDetailShot],
      exportedHeaders: exported.rows[0]
    }, null, 2));
  } finally {
    if (cdp) {
      try { await cdp.send('Browser.close'); } catch {}
      cdp.close();
    }
    try { edge.kill(); } catch {}
    await sleep(500);
    const resolvedTmp = path.resolve(os.tmpdir());
    const resolvedProfile = path.resolve(profile);
    if (resolvedProfile.startsWith(resolvedTmp + path.sep) && path.basename(resolvedProfile).startsWith('codex-order-ui-')) {
      await fs.rm(resolvedProfile, { recursive: true, force: true });
    }
  }
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
