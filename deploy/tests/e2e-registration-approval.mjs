import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8114;
const CDP_PORT = 9349;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-registration-approval-${process.pid}-${Date.now()}`);
const dataDir = path.join(temp, 'data');
const uploadDir = path.join(temp, 'uploads');
const licenseDir = path.join(temp, 'license-files');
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
  return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0] || '', body: await response.json() };
}

async function loginAs(username, password = '12345') {
  const result = await loginRequest(username, password);
  assert(result.status === 200 && result.body.ok, `登录失败 ${username}: ${JSON.stringify(result.body)}`);
  return result.cookie;
}

async function api(cookie, pathname, options = {}) {
  const response = await fetch(BASE + pathname, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      Cookie: cookie,
      ...(options.headers || {})
    }
  });
  return { response, body: await response.json() };
}

async function upload(cookie, customerType, category, dataUrl) {
  const result = await api(cookie, '/api/license-files', {
    method: 'POST',
    body: JSON.stringify({ customerType, category, fileName: `${customerType}-${category}.png`, dataUrl })
  });
  assert(result.response.status === 201 && result.body.ok, `${category} 上传失败: ${JSON.stringify(result.body)}`);
  return result.body.document;
}

async function createCustomer(cookie, type, suffix, dataUrl) {
  const isClinic = type === 'CLINIC';
  const categories = isClinic
    ? ['MEDICAL_LICENSE', 'ID_FRONT', 'ID_BACK', 'RECEIVING_AUTHORIZATION']
    : ['BUSINESS_LICENSE', 'DRUG_LICENSE', 'ID_FRONT', 'ID_BACK', 'RECEIVING_AUTHORIZATION'];
  const documents = [];
  for (const category of categories) documents.push(await upload(cookie, type, category, dataUrl));

  const requestedLogin = (isClinic ? 'e2eclinic' : 'e2epharm') + suffix;
  const password = '123456';
  const payload = {
    customerType: type,
    name: isClinic ? '承德端到端测试诊所' : '承德端到端测试药房',
    county: '双桥区',
    login: requestedLogin,
    contact: isClinic ? '诊所测试联系人' : '药房测试联系人',
    phone: isClinic ? '13800007772' : '13800007771',
    documents
  };
  const created = await api(cookie, '/api/customer-registrations', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
  assert(created.response.status === 201 && created.body.ok, `${type} 注册失败: ${JSON.stringify(created.body)}`);
  return {
    type,
    name: payload.name,
    login: created.body.account.login || requestedLogin,
    password,
    customerId: created.body.customerId,
    accountId: created.body.accountId,
    licenseId: created.body.licenseId,
    documentCount: created.body.license.documents.length
  };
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

async function approveCustomerAccount(cdp, account) {
  await click(cdp, '[data-nav="customerAccounts"]');
  await waitFor(async () => (await cdp.eval('document.body.innerText')).includes(account.name), `药店账户列表缺少 ${account.name}`);
  await click(cdp, `[data-nav="customerAccounts.detail?id=${account.accountId}"]`);
  await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('药店账户详情'), '药店账户详情');
  await click(cdp, '#appr');
  await waitFor(async () => {
    return cdp.eval(`document.querySelector('.admin-content h1')?.textContent.trim() === '药店账户审核' &&
      document.querySelector('.nav-item.on')?.dataset.nav === 'customerAccounts'`);
  }, '药店账户审核后返回账户列表');
}

async function approveLicense(cdp, customer) {
  await click(cdp, '[data-nav="licenses"]');
  await waitFor(async () => (await cdp.eval('document.body.innerText')).includes(customer.name), `资质列表缺少 ${customer.name}`);
  await click(cdp, `[data-nav="licenses.detail?id=${customer.licenseId}"]`);
  await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('资质审核详情'), '资质审核详情');
  await click(cdp, '#l-appr');
  await waitFor(async () => {
    return cdp.eval(`document.querySelector('.admin-content h1')?.textContent.trim() === '资质审核' &&
      document.querySelector('.nav-item.on')?.dataset.nav === 'licenses'`);
  }, '资质审核后返回资质列表');
}

async function main() {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(uploadDir, { recursive: true });
  await fs.mkdir(licenseDir, { recursive: true });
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
      UPLOAD_DIR: uploadDir,
      LICENSE_FILE_DIR: licenseDir,
      ADMIN_PASSWORD: '12345',
      COOKIE_SECURE: '0',
      NO_GZIP: '1'
    }
  });
  let serverLogs = '';
  server.stdout.on('data', chunk => { serverLogs += chunk; });
  server.stderr.on('data', chunk => { serverLogs += chunk; });

  let edge;
  let cdp;
  const stages = [];
  try {
    await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, '测试服务启动');
    const salesmanCookie = await loginAs('salesman');
    const adminCookie = await loginAs('admin');
    const png = await fs.readFile(path.join(ROOT, 'deploy', 'public', 'salesman', 'icons', 'icon-192.png'));
    const dataUrl = 'data:image/png;base64,' + png.toString('base64');
    const suffix = Date.now().toString().slice(-7);

    const pharmacy = await createCustomer(salesmanCookie, 'PHARMACY', suffix, dataUrl);
    stages.push({ stage: 'pharmacy_registration', ok: true, documents: pharmacy.documentCount });
    const clinic = await createCustomer(salesmanCookie, 'CLINIC', suffix, dataUrl);
    stages.push({ stage: 'clinic_registration', ok: true, documents: clinic.documentCount });

    let beforePharmacy = await loginRequest(pharmacy.login, pharmacy.password);
    let beforeClinic = await loginRequest(clinic.login, clinic.password);
    stages.push({
      stage: 'customer_login_disabled',
      ok: beforePharmacy.status >= 400 && beforeClinic.status >= 400,
      pharmacyStatus: beforePharmacy.status,
      clinicStatus: beforeClinic.status
    });

    edge = spawn(EDGE, [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--disable-gpu',
      '--window-size=1440,1000',
      'about:blank'
    ], { stdio: 'ignore', windowsHide: true });
    await waitFor(async () => {
      const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      return targets.find(target => target.type === 'page');
    }, '无头浏览器启动');
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    cdp = new Cdp(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '管理端加载');
    const browserLogin = await cdp.eval(`fetch('/api/auth/login',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({username:'admin',password:'12345'})
    }).then(async r=>({status:r.status,body:await r.json()}))`);
    assert(browserLogin.status === 200 && browserLogin.body.ok, '浏览器管理员登录失败');
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => {
      const state = await cdp.eval(`({user:window.__CLOUD_USER__,text:document.body.innerText})`);
      return state.user === 'admin' && state.text.includes('经营概览');
    }, '管理端登录');

    await approveCustomerAccount(cdp, pharmacy);
    await approveCustomerAccount(cdp, clinic);
    await waitFor(async () => {
      const state = await api(adminCookie, '/api/state');
      return [pharmacy.accountId, clinic.accountId].every(id =>
        state.body.data.customerAccounts.find(item => item.id === id)?.status === 'ACTIVE');
    }, '两个客户账号审核通过');
    stages.push({ stage: 'admin_customer_account_approval', ok: true, accounts: 2 });

    await approveLicense(cdp, pharmacy);
    await approveLicense(cdp, clinic);
    await waitFor(async () => {
      const state = await api(adminCookie, '/api/state');
      return [pharmacy.licenseId, clinic.licenseId].every(id =>
        state.body.data.licenses.find(item => item.id === id)?.status === 'ACTIVE') &&
        [pharmacy.customerId, clinic.customerId].every(id =>
          state.body.data.customers.find(item => item.id === id)?.licenseStatus === 'ACTIVE');
    }, '两个客户资质审核通过');
    stages.push({ stage: 'admin_license_approval', ok: true, licenses: 2 });

    const approvedState = await api(salesmanCookie, '/api/state');
    const approvedData = approvedState.body.data;
    const approvedAccounts = [pharmacy, clinic].map(customer => approvedData.customerAccounts.find(item => item.id === customer.accountId));
    assert(approvedAccounts.every(item => item && item.status === 'ACTIVE'), '业务员端未同步已通过账号');
    stages.push({ stage: 'salesman_sync', ok: true, accounts: approvedAccounts.length });

    const product = approvedData.products.find(item => item.status === 'ACTIVE');
    assert(product, '没有可用于下单的药品');
    const createdOrders = [];
    for (const customer of [pharmacy, clinic]) {
      const cart = await api(salesmanCookie, '/api/carts', {
        method: 'POST',
        body: JSON.stringify({
          cartOwner: `salesman#${customer.accountId}`,
          items: [{ productId: product.id, qty: 1 }]
        })
      });
      assert(cart.response.ok && cart.body.ok, `${customer.type} 保存购物车失败: ${JSON.stringify(cart.body)}`);
      const order = await api(salesmanCookie, '/api/orders', {
        method: 'POST',
        body: JSON.stringify({ customerId: customer.customerId, note: '注册审核端到端测试' })
      });
      assert(order.response.status === 201 && order.body.ok, `${customer.type} 下单失败: ${JSON.stringify(order.body)}`);
      assert(order.body.order.paymentStatus === 'NOT_REQUIRED', `${customer.type} 订货单仍要求付款`);
      assert(order.body.order.items.length === 1, `${customer.type} 订货单药品明细不完整`);
      assert(Number(order.body.order.items[0].price) === Number(product.memberPrice), `${customer.type} 订单未使用参考价`);
      assert(Number(order.body.order.totalAmount) === Number(product.memberPrice), `${customer.type} 订单合计未使用参考价`);
      createdOrders.push(order.body.order);
    }
    stages.push({ stage: 'reference_price_order_submitted', ok: true, orders: 2 });

    const pointsState = await api(salesmanCookie, '/api/state');
    const pointsAwarded = [pharmacy.accountId, clinic.accountId].every(accountId => {
      const account = pointsState.body.data.customerAccounts.find(item => item.id === accountId);
      const order = createdOrders.find(item => item.customerAccountId === accountId);
      return account && account.points > 0 && order &&
        pointsState.body.data.pointsLedgers.some(item => item.orderNo === order.orderNo && item.type === 'EARN');
    });
    assert(pointsAwarded, '提交订货单后药店积分未发放');
    stages.push({ stage: 'points_awarded_on_order_submission', ok: true });

    const afterPharmacy = await loginRequest(pharmacy.login, pharmacy.password);
    const afterClinic = await loginRequest(clinic.login, clinic.password);
    const customerLoginOk = afterPharmacy.status === 200 && afterPharmacy.body.ok &&
      afterClinic.status === 200 && afterClinic.body.ok;
    stages.push({
      stage: 'customer_login_still_disabled_after_approval',
      ok: !customerLoginOk,
      pharmacyStatus: afterPharmacy.status,
      clinicStatus: afterClinic.status,
      pharmacyError: afterPharmacy.body.error || '',
      clinicError: afterClinic.body.error || ''
    });

    console.log(JSON.stringify({
      ok: !customerLoginOk,
      message: '药店、诊所注册、管理员审核、业务员参考价下单、积分发放和管理员后台同步均通过；客户保持不可登录',
      stages,
      pharmacy,
      clinic
    }, null, 2));
    if (customerLoginOk) process.exitCode = 1;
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
    if (resolved.startsWith(resolvedTmp + path.sep) && path.basename(resolved).startsWith('codex-registration-approval-')) {
      await fs.rm(resolved, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && serverLogs) process.stderr.write(serverLogs.slice(-4000));
  }
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
