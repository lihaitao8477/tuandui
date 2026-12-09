import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8115;
const CDP_PORT = 9350;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-order-no-payment-${process.pid}-${Date.now()}`);
const dataDir = path.join(temp, 'data');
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
    await sleep(120);
  }
  throw new Error(`${label}${last ? `: ${last.message}` : ''}`);
}

async function loginRequest(username, password) {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const body = await response.json();
  assert(response.ok && body.ok, `登录失败 ${username}: ${JSON.stringify(body)}`);
  return response.headers.get('set-cookie').split(';')[0];
}

async function api(cookie, pathname) {
  const response = await fetch(BASE + pathname, { headers: { Cookie: cookie } });
  const body = await response.json();
  assert(response.ok, `接口失败 ${pathname}: ${JSON.stringify(body)}`);
  return body;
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
      expression,
      awaitPromise: true,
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

async function click(cdp, selector) {
  const clicked = await cdp.eval(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node) return false;
    node.click();
    return true;
  })()`);
  assert(clicked, `点击失败: ${selector}`);
  await sleep(120);
}

async function main() {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(profile, { recursive: true });
  const source = new Database(path.join(ROOT, 'deploy', 'data', 'medical.sqlite'), { readonly: true });
  await source.backup(path.join(dataDir, 'medical.sqlite'));
  source.close();

  const server = spawn(process.execPath, ['deploy/server.js'], {
    cwd: ROOT,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR: dataDir,
      DB_FILE: path.join(dataDir, 'medical.sqlite'),
      UPLOAD_DIR: path.join(temp, 'uploads'),
      LICENSE_FILE_DIR: path.join(temp, 'license-files'),
      ADMIN_PASSWORD: '12345',
      COOKIE_SECURE: '0',
      NO_GZIP: '1'
    }
  });
  let logs = '';
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });

  let edge;
  let cdp;
  const runtimeErrors = [];
  try {
    await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, '测试服务启动');
    const salesmanCookie = await loginRequest('salesman', '12345');
    const adminCookie = await loginRequest('admin', '12345');
    const initial = await api(salesmanCookie, '/api/state');
    const adminInitial = await api(adminCookie, '/api/state');
    const legacyStatuses = ['PENDING_REVIEW', 'APPROVED', 'PAID'];
    assert(adminInitial.data.orders.every(item => !legacyStatuses.includes(item.status)), '历史订单状态没有完成迁移');
    const account = initial.data.customerAccounts.find(item => item.owner === 'salesman' && item.status === 'ACTIVE');
    const customer = account && initial.data.customers.find(item => item.id === account.customerId);
    const product = initial.data.products.find(item => item.status === 'ACTIVE' && Number(item.memberPrice) !== Number(item.price));
    assert(account && customer, '没有可用于测试的已审核药店账户');
    assert(product, '没有参考价与零售价不同的可售药品');
    const pointsBefore = Number(account.points || 0);

    edge = spawn(EDGE, [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--disable-gpu',
      '--hide-scrollbars',
      '--window-size=430,900',
      'about:blank'
    ], { stdio: 'ignore', windowsHide: true });
    await waitFor(async () => {
      const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      return targets.find(item => item.type === 'page');
    }, '无头浏览器启动');
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    cdp = new Cdp(targets.find(item => item.type === 'page').webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    cdp.on('Runtime.exceptionThrown', event => {
      runtimeErrors.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text || 'unknown');
    });

    await cdp.send('Page.navigate', { url: `${BASE}/salesman/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '业务员端加载');
    const login = await cdp.eval(`fetch('/api/auth/login',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({username:'salesman',password:'12345'})
    }).then(async r=>({status:r.status,body:await r.json()}))`);
    assert(login.status === 200 && login.body.ok, '业务员浏览器登录失败');
    await cdp.send('Page.navigate', { url: `${BASE}/salesman/index.html` });
    await waitFor(async () => {
      const state = await cdp.eval(`({user:window.__CLOUD_USER__,text:document.body.innerText})`);
      return state.user === 'salesman' && state.text.includes('购物广场');
    }, '业务员端登录');

    await click(cdp, '[data-customer-switch-trigger]');
    await waitFor(async () => cdp.eval(`Boolean(document.querySelector('[data-customer-switch-view="${account.id}"]'))`), '客户切换下拉菜单');
    await click(cdp, `[data-customer-switch-view="${account.id}"]`);
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes(customer.name), '切换药店账户');

    await click(cdp, '[data-tab="plaza"]');
    await waitFor(async () => cdp.eval(`Boolean(document.querySelector('[data-add="${product.id}"]'))`), '购物广场药品');
    await click(cdp, `[data-add="${product.id}"]`);
    await click(cdp, '[data-nav="cart"]');
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes(product.name), '购物车药品');
    const cartText = await cdp.eval('document.body.innerText');
    assert(cartText.includes(SYMBOL_MONEY(product.memberPrice)), `购物车未显示参考价 ${product.memberPrice}`);
    assert(!cartText.includes('支付方式') && !cartText.includes('去结算'), '购物车仍显示旧支付/结算入口');

    await click(cdp, '[data-nav="cart.checkout"]');
    await waitFor(async () => cdp.eval(`Boolean(document.getElementById('ck-submit'))`), '订货单确认页');
    const checkoutText = await cdp.eval('document.body.innerText');
    assert(checkoutText.includes('参考价合计') && checkoutText.includes('订货金额'), '订货确认页未显示参考价和订货金额');
    assert(!checkoutText.includes('支付方式') && !checkoutText.includes('确认支付'), '订货确认页仍要求付款');
    await cdp.eval(`document.getElementById('ck-note').value='UI无需付款测试'`);
    await click(cdp, '#ck-submit');
    await waitFor(async () => {
      const text = await cdp.eval('document.body.innerText');
      return text.includes('药品明细') && text.includes('查看进度');
    }, '订货单提交结果');
    const orderText = await cdp.eval('document.body.innerText');
    assert(orderText.includes(SYMBOL_MONEY(product.memberPrice)), '订货单详情金额不是参考价');
    assert(!orderText.includes('立即支付') && !orderText.includes('支付方式') && !orderText.includes('确认支付'), '订货单详情仍有支付入口');
    assert(!(await cdp.eval(`Boolean(document.querySelector('[data-nav^="cart.payment"]'))`)), '页面仍存在支付路由入口');

    const after = await api(adminCookie, '/api/state');
    const order = after.data.orders.find(item => item.note === 'UI无需付款测试');
    assert(order, '管理员后台没有收到新订货单');
    assert(order.paymentStatus === 'NOT_REQUIRED', `新订货单仍标记为 ${order.paymentStatus}`);
    assert(order.salesman === 'salesman' && order.customerName === customer.name, '订货单业务员或药店归属错误');
    assert(Number(order.items[0].price) === Number(product.memberPrice), '服务端订单未使用参考价');
    assert(Number(order.totalAmount) === Number(product.memberPrice), '服务端订单合计未使用参考价');
    const updatedAccount = after.data.customerAccounts.find(item => item.id === account.id);
    const ledger = after.data.pointsLedgers.find(item => item.orderNo === order.orderNo && item.type === 'EARN');
    assert(updatedAccount.points > pointsBefore && ledger, '提交订货单后积分没有同步发放');

    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '管理员端登录页加载');
    const adminLogin = await cdp.eval(`fetch('/api/auth/login',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({username:'admin',password:'12345'})
    }).then(async r=>({status:r.status,body:await r.json()}))`);
    assert(adminLogin.status === 200 && adminLogin.body.ok, '管理员浏览器登录失败');
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => {
      const state = await cdp.eval(`({user:window.__CLOUD_USER__,text:document.body.innerText})`);
      return state.user === 'admin' && state.text.includes('经营概览');
    }, '管理员端登录');
    const initialBadges = await waitFor(async () => {
      const badges = await cdp.eval(`({
        statuses: window.Store.get('orders').map(order => order.status),
        nav: Number(document.querySelector('[data-nav="orders"] .cnt')?.textContent || 0),
        ticker: Number((document.querySelector('.order-reminder-count')?.textContent || '0').match(/\\d+/)?.[0] || 0)
      })`);
      const pending = badges.statuses.filter(status =>
        ['REGISTERED', 'PENDING_REVIEW', 'APPROVED', 'PAID', 'PICKED'].includes(status)
      ).length;
      const open = badges.statuses.filter(status =>
        ['REGISTERED', 'PENDING_REVIEW', 'APPROVED', 'PAID', 'PICKED', 'SHIPPED'].includes(status)
      ).length;
      return badges.nav === pending && badges.ticker === open ? badges : null;
    }, '订货单菜单角标与底部提醒数量同步');
    await click(cdp, '#todo-ticker-pause');
    let pauseState = await cdp.eval(`({
      paused:document.querySelector('.todo-ticker')?.classList.contains('paused') || false,
      text:document.getElementById('todo-ticker-pause')?.innerText || ''
    })`);
    assert(pauseState.paused && pauseState.text.includes('继续'), '实时待办暂停按钮未生效');
    await cdp.eval(`window.dispatchEvent(new Event('cloud:state'))`);
    await waitFor(async () => cdp.eval(`document.querySelector('.todo-ticker')?.classList.contains('paused') || false`), '实时待办暂停状态重绘保持');
    await click(cdp, '#todo-ticker-pause');
    pauseState = await cdp.eval(`({
      paused:document.querySelector('.todo-ticker')?.classList.contains('paused') || false,
      text:document.getElementById('todo-ticker-pause')?.innerText || ''
    })`);
    assert(!pauseState.paused && pauseState.text.includes('暂停'), '实时待办继续按钮未恢复滚动');
    await click(cdp, '[data-nav="orders"]');
    await waitFor(async () => (await cdp.eval('document.querySelector(".admin-content").innerText')).includes(order.orderNo), '管理员订货单列表');
    await click(cdp, '#order-reminder-pause');
    let orderPauseState = await cdp.eval(`({
      paused:document.querySelector('.order-reminder-ticker')?.classList.contains('paused') || false,
      text:document.getElementById('order-reminder-pause')?.innerText || ''
    })`);
    assert(orderPauseState.paused && orderPauseState.text.includes('继续'), '订货提醒暂停按钮未生效: ' + JSON.stringify(orderPauseState));
    await cdp.eval(`window.dispatchEvent(new Event('cloud:state'))`);
    await waitFor(async () => cdp.eval(`document.querySelector('.order-reminder-ticker')?.classList.contains('paused') || false`), '订货提醒暂停状态重绘保持');
    await click(cdp, '#order-reminder-pause');
    orderPauseState = await cdp.eval(`({
      paused:document.querySelector('.order-reminder-ticker')?.classList.contains('paused') || false,
      text:document.getElementById('order-reminder-pause')?.innerText || ''
    })`);
    assert(!orderPauseState.paused && orderPauseState.text.includes('暂停'), '订货提醒继续按钮未恢复滚动');
    const adminListText = await cdp.eval('document.querySelector(".admin-content").innerText');
    assert(adminListText.includes(customer.name) && adminListText.includes(order.orderNo), '管理员列表缺少药店或订货单号');
    assert(!adminListText.includes('待支付') && !adminListText.includes('支付状态'), '管理员订货单列表仍显示支付要求');
    const pendingReminder = await cdp.eval(`(() => {
      const item = Array.from(document.querySelectorAll('.order-reminder-item.pending')).find(el => el.innerText.includes(${JSON.stringify(order.orderNo)}));
      const row = Array.from(document.querySelectorAll('tr.order-workflow-pending')).find(el => el.innerText.includes(${JSON.stringify(order.orderNo)}))?.querySelector('.order-no');
      return {
        exists: !!item,
        text: item?.innerText || '',
        rowPending: !!row,
        color: row ? getComputedStyle(row).color : ''
      };
    })()`);
    assert(pendingReminder.exists && pendingReminder.text.includes('待仓库配货'), '待配货滚动提醒没有显示');
    assert(pendingReminder.rowPending && pendingReminder.color === 'rgb(180, 35, 24)', '未发货订单没有显示红色工作状态');
    await click(cdp, `[data-nav="orders.detail?id=${order.id}"]`);
    await waitFor(async () => (await cdp.eval('document.querySelector(".admin-content").innerText')).includes('药品明细'), '管理员订货单详情');
    const adminDetailText = await cdp.eval('document.querySelector(".admin-content").innerText');
    assert(adminDetailText.includes(product.name) && adminDetailText.includes(SYMBOL_MONEY(product.memberPrice)), '管理员详情缺少药品或参考价');
    assert(!adminDetailText.includes('支付状态') && !adminDetailText.includes('待支付'), '管理员详情仍显示付款状态');

    await click(cdp, '#order-pick');
    await waitFor(async () => {
      const state = await api(adminCookie, '/api/state');
      return state.data.orders.find(item => item.id === order.id)?.status === 'PICKED';
    }, '仓库确认配货');
    await waitFor(async () => {
      const text = await cdp.eval(`document.querySelector('.order-reminder-item.pending')?.innerText || ''`);
      return text.includes(order.orderNo) && text.includes('待物流发货');
    }, '配货后滚动提醒');
    await waitFor(async () => cdp.eval(`Boolean(document.getElementById('order-ship'))`), '管理员发货操作区');
    await cdp.eval(`(() => {
      document.getElementById('order-carrier').value='顺丰医药';
      document.getElementById('order-tracking').value='SF-E2E-${Date.now()}';
    })()`);
    const trackingNo = await cdp.eval(`document.getElementById('order-tracking').value`);
    await click(cdp, '#order-ship');
    let workflowState;
    await waitFor(async () => {
      workflowState = await api(adminCookie, '/api/state');
      return workflowState.data.orders.find(item => item.id === order.id)?.status === 'SHIPPED';
    }, '物流确认发货');
    const shippedOrder = workflowState.data.orders.find(item => item.id === order.id);
    const shippedRecord = workflowState.data.shipments.find(item => item.orderId === order.id);
    assert(shippedOrder.warehousePickedAt && shippedOrder.shippedAt && shippedOrder.trackingNo === trackingNo, '配货或发货时间、物流单号未回写');
    assert(shippedRecord && shippedRecord.status === 'SHIPPED' && !shippedRecord.deliveredAt, '物流发货记录不完整');
    const shippedReminder = await waitFor(async () => {
      const item = await cdp.eval(`(() => {
        const el = Array.from(document.querySelectorAll('.order-reminder-item.shipped')).find(node => node.innerText.includes(${JSON.stringify(order.orderNo)}));
        return el ? {text:el.innerText,color:getComputedStyle(el).color} : null;
      })()`);
      return item && item.text.includes(trackingNo) ? item : null;
    }, '发货后绿色滚动提醒');
    assert(shippedReminder.text.includes('已发货') && shippedReminder.color === 'rgb(15, 118, 110)', '已发货提醒未变为绿色');

    await cdp.eval(`fetch('/api/auth/logout',{method:'POST'}).then(r=>r.json())`);
    await cdp.send('Page.navigate', { url: `${BASE}/salesman/index.html` });
    await waitFor(async () => {
      const current = await cdp.eval(`({user:window.__CLOUD_USER__,ready:document.readyState})`);
      return current.ready === 'complete' && current.user === 'salesman';
    }, '管理员退出后业务员会话仍保持');
    await cdp.eval(`window.__testNav(${JSON.stringify('orders.detail?id=' + order.id)})`);
    await waitFor(async () => {
      const text = await cdp.eval('document.body.innerText');
      return text.includes(order.orderNo) && text.includes('确认收货');
    }, '业务员确认收货入口');
    await click(cdp, '#order-receive');
    await waitFor(async () => cdp.eval(`Boolean(document.querySelector('#global-modal [data-ok]'))`), '确认收货弹窗');
    await click(cdp, '#global-modal [data-ok]');
    let receivedState;
    await waitFor(async () => {
      receivedState = await api(adminCookie, '/api/state');
      return receivedState.data.orders.find(item => item.id === order.id)?.status === 'RECEIVED';
    }, '客户确认收货');
    const receivedOrder = receivedState.data.orders.find(item => item.id === order.id);
    const deliveredShipment = receivedState.data.shipments.find(item => item.orderId === order.id);
    assert(receivedOrder.customerReceivedAt, '客户收货时间未记录');
    assert(deliveredShipment && deliveredShipment.status === 'DELIVERED' && deliveredShipment.deliveredAt, '物流签收状态未回写');
    await waitFor(async () => {
      const text = await cdp.eval('document.body.innerText');
      return text.includes('已收货') && text.includes('客户确认收货');
    }, '业务员端订单闭环完成');

    await cdp.eval(`fetch('/api/auth/logout',{method:'POST'}).then(r=>r.json())`);
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '管理员复查登录页加载');
    const adminLoginAgain = await cdp.eval(`fetch('/api/auth/login',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({username:'admin',password:'12345'})
    }).then(async r=>({status:r.status,body:await r.json()}))`);
    assert(adminLoginAgain.status === 200 && adminLoginAgain.body.ok, '管理员复查登录失败');
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => {
      const state = await cdp.eval(`({user:window.__CLOUD_USER__,text:document.body.innerText})`);
      return state.user === 'admin' && state.text.includes('经营概览');
    }, '管理员复查登录');
    await click(cdp, '[data-nav="orders"]');
    await waitFor(async () => (await cdp.eval('document.querySelector(".admin-content").innerText')).includes(order.orderNo), '完成订单列表');
    const finalUi = await cdp.eval(`(() => {
      const doneRow = Array.from(document.querySelectorAll('tr.order-workflow-done')).find(el => el.innerText.includes(${JSON.stringify(order.orderNo)}));
      const row = doneRow && doneRow.querySelector('.order-no');
      const reminder = Array.from(document.querySelectorAll('.order-reminder-item')).find(el => el.innerText.includes(${JSON.stringify(order.orderNo)}));
      return {
        rowDone: !!row,
        rowColor: row ? getComputedStyle(row).color : '',
        status: doneRow?.querySelector('.order-state')?.innerText || '',
        inReminder: !!reminder
      };
    })()`);
    assert(finalUi.rowDone && finalUi.rowColor === 'rgb(15, 118, 110)' && finalUi.status.includes('已完成'), '收货后订单列表未显示绿色完成状态');
    assert(!finalUi.inReminder, '订单收货后仍显示在底部滚动提醒中');
    assert(runtimeErrors.length === 0, `前端运行时异常: ${runtimeErrors.join(' | ')}`);

    console.log(JSON.stringify({
      ok: true,
      orderNo: order.orderNo,
      customer: customer.name,
      salesman: order.salesmanName || order.salesman,
      product: product.name,
      retailPrice: Number(product.price),
      referencePrice: Number(product.memberPrice),
      orderAmount: Number(order.payable),
      paymentStatus: order.paymentStatus,
      pointsBefore,
      pointsAfter: updatedAccount.points,
      paymentStageRemoved: true,
      adminSynced: true,
      portalSessionsIsolated: true,
      reminderColors: {
        pending: pendingReminder.color,
        shipped: shippedReminder.color,
        completed: finalUi.rowColor
      },
      workflow: {
        pickedAt: receivedOrder.warehousePickedAt,
        shippedAt: receivedOrder.shippedAt,
        receivedAt: receivedOrder.customerReceivedAt,
        carrier: receivedOrder.carrier,
        trackingNo: receivedOrder.trackingNo,
        shipmentStatus: deliveredShipment.status
      }
    }, null, 2));
  } finally {
    if (cdp) {
      try { await cdp.send('Browser.close'); } catch {}
      cdp.close();
    }
    try { edge?.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(500);
    const resolvedTmp = path.resolve(os.tmpdir());
    const resolved = path.resolve(temp);
    if (resolved.startsWith(resolvedTmp + path.sep) && path.basename(resolved).startsWith('codex-order-no-payment-')) {
      await fs.rm(resolved, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && logs) process.stderr.write(logs.slice(-4000));
  }
}

function SYMBOL_MONEY(value) {
  return '¥' + Number(value || 0).toFixed(2);
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
