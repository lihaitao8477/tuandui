import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8134;
const CDP_PORT = 9361;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `haotian-product-logistics-${process.pid}-${Date.now()}`);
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

async function jsonRequest(pathname, options = {}, cookie = '') {
  const response = await fetch(BASE + pathname, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(options.headers || {})
    }
  });
  return { response, body: await response.json() };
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
  '--no-first-run', '--disable-gpu', '--window-size=1440,1000', 'about:blank'
], { stdio: 'ignore', windowsHide: true });
let cdp;

try {
  await waitFor(async () => (await fetch(BASE + '/api/health')).ok, '服务启动');
  const adminLogin = await jsonRequest('/api/auth/login', {
    method: 'POST', body: JSON.stringify({ username: 'admin', password: '12345' })
  });
  const adminCookie = adminLogin.response.headers.get('set-cookie')?.split(';')[0] || '';
  assert(adminLogin.response.status === 200 && adminCookie, '管理员登录失败');

  await waitFor(async () => (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json())
    .find(item => item.type === 'page'), '浏览器启动');
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  cdp = new Cdp(targets.find(item => item.type === 'page').webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await navigate(cdp, `${BASE}/admin-pc/index.html`);
  const browserLogin = await cdp.eval(`fetch('/api/auth/login', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({username:'admin',password:'12345'})
  }).then(async response => ({status:response.status,body:await response.json()}))`);
  assert(browserLogin.status === 200, '浏览器管理员登录失败');
  await navigate(cdp, `${BASE}/admin-pc/index.html`);
  await waitFor(async () => (await cdp.eval('window.__CLOUD_USER__')) === 'admin', '管理员会话');

  const sample = await cdp.eval(`(() => {
    const product=window.Store.get('products')[0];
    const warehouses=window.Store.get('warehouses').filter(x=>x.status==='ACTIVE');
    const shippers=window.Store.get('shippers').filter(x=>x.status==='ACTIVE');
    return {product,warehouses,shippers};
  })()`);
  assert(sample.product && sample.warehouses.length && sample.shippers.length, '缺少物流同步测试数据');
  const targetWarehouse = sample.warehouses.find(item => item.name !== sample.product.warehouse) || sample.warehouses[0];
  const targetShipper = sample.shippers.find(item => item.name !== sample.product.shipper) || sample.shippers[0];

  await cdp.eval(`window.__testNav('products.edit',{id:${JSON.stringify(sample.product.id)}})`);
  await waitFor(async () => await cdp.eval(`Boolean(document.querySelector('#prod-form select[name="warehouse"]'))`), '药品物流编辑字段');
  const fields = await cdp.eval(`({
    warehouseVisible:Boolean(document.querySelector('#prod-form select[name="warehouse"]')),
    shipperVisible:Boolean(document.querySelector('#prod-form select[name="shipper"]')),
    deliveryReadonly:document.querySelector('#prod-form input[name="delivery"]').readOnly
  })`);
  assert(fields.warehouseVisible && fields.shipperVisible && fields.deliveryReadonly, '仓储/发货方/配送方式字段不正确');

  await cdp.eval(`(() => {
    const form=document.getElementById('prod-form');
    const warehouse=form.elements.warehouse;
    const shipper=form.elements.shipper;
    warehouse.value=${JSON.stringify(targetWarehouse.name)};
    shipper.value=${JSON.stringify(targetShipper.name)};
    shipper.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  const delivery = await cdp.eval(`document.querySelector('#prod-form input[name="delivery"]').value`);
  assert(delivery === targetShipper.serviceType, '配送方式未跟随发货方');
  await cdp.eval(`document.querySelector('#prod-form button[type="submit"]').click()`);
  await waitFor(async () => (await cdp.eval(`document.querySelector('.admin-content h1')?.innerText || ''`)).includes('药品详情'), '药品保存');

  let state = await jsonRequest('/api/state', {}, adminCookie);
  let savedProduct = state.body.data.products.find(item => item.id === sample.product.id);
  assert(savedProduct.warehouse === targetWarehouse.name, '仓储未同步到后端');
  assert(savedProduct.shipper === targetShipper.name, '发货方未同步到后端');
  assert(savedProduct.delivery === targetShipper.serviceType, '配送方式未同步到后端');

  const renamedShipper = targetShipper.name + '（同步测试）';
  const renamedDelivery = '同步测试温控';
  const renamed = await jsonRequest(`/api/entities/shippers/${encodeURIComponent(targetShipper.id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ name: renamedShipper, serviceType: renamedDelivery })
  }, adminCookie);
  assert(renamed.response.status === 200, '发货方更新失败');
  state = await jsonRequest('/api/state', {}, adminCookie);
  savedProduct = state.body.data.products.find(item => item.id === sample.product.id);
  assert(savedProduct.shipper === renamedShipper && savedProduct.delivery === renamedDelivery, '发货方改名或服务类型未级联到药品');

  await navigate(cdp, `${BASE}/salesman/index.html`);
  const salesmanLogin = await cdp.eval(`fetch('/api/auth/login', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({username:'salesman',password:'12345'})
  }).then(async response => ({status:response.status,body:await response.json()}))`);
  assert(salesmanLogin.status === 200, '业务员登录失败');
  await navigate(cdp, `${BASE}/salesman/index.html`);
  await waitFor(async () => (await cdp.eval('window.__CLOUD_USER__')) === 'salesman', '业务员会话');
  await cdp.eval(`window.__testNav('plaza.detail',{id:${JSON.stringify(sample.product.id)}})`);
  await waitFor(async () => await cdp.eval(`Boolean(document.getElementById('detail-add'))`), '业务员药品详情');
  const salesmanText = await cdp.eval('document.body.innerText');
  assert(salesmanText.includes(targetWarehouse.name), '业务员详情未显示后台仓储');
  assert(salesmanText.includes(renamedShipper), '业务员详情未显示后台发货方');
  assert(salesmanText.includes(renamedDelivery), '业务员详情未显示后台配送方式');

  console.log(JSON.stringify({
    ok: true,
    productId: sample.product.id,
    warehouse: targetWarehouse.name,
    shipper: renamedShipper,
    delivery: renamedDelivery,
    adminAndSalesmanSynced: true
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
