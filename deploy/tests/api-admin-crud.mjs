import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PORT = 8131;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `haotian-admin-crud-${process.pid}-${Date.now()}`);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFor(fn, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return;
    } catch (error) {
      last = error;
    }
    await sleep(100);
  }
  throw new Error(`${label}${last ? `: ${last.message}` : ''}`);
}

async function request(pathname, options = {}, cookie = '') {
  const response = await fetch(BASE + pathname, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(options.headers || {})
    }
  });
  const contentType = response.headers.get('content-type') || '';
  const body = contentType.includes('json') ? await response.json() : await response.text();
  return { response, body };
}

async function login(username, password) {
  const result = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password })
  });
  assert(result.response.status === 200 && result.body.ok, `${username} 登录失败`);
  return result.response.headers.get('set-cookie')?.split(';')[0] || '';
}

async function create(cookie, entity, body) {
  const result = await request(`/api/entities/${entity}`, { method: 'POST', body: JSON.stringify(body) }, cookie);
  assert(result.response.status === 201, `新增 ${entity} 失败：${JSON.stringify(result.body)}`);
  return result.body.id;
}

async function update(cookie, entity, id, body) {
  const result = await request(`/api/entities/${entity}/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify(body)
  }, cookie);
  assert(result.response.status === 200, `更新 ${entity} 失败：${JSON.stringify(result.body)}`);
}

async function remove(cookie, entity, id) {
  const result = await request(`/api/entities/${entity}/${encodeURIComponent(id)}`, { method: 'DELETE', body: '{}' }, cookie);
  assert(result.response.status === 200, `删除 ${entity} 失败：${JSON.stringify(result.body)}`);
}

await fs.mkdir(temp, { recursive: true });
const source = new Database(path.join(ROOT, 'deploy', 'data', 'medical.sqlite'), { readonly: true });
await source.backup(path.join(temp, 'medical.sqlite'));
source.close();

const server = spawn(process.execPath, ['deploy/server.js'], {
  cwd: ROOT,
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    NODE_ENV: 'development',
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

try {
  await waitFor(async () => (await fetch(BASE + '/api/health')).ok, 'CRUD 测试服务启动');
  const admin = await login('admin', '12345');
  const salesman = await login('salesman', '12345');
  const suffix = Date.now().toString().slice(-6);

  const warehouseId = await create(admin, 'warehouses', {
    name: '端到端测试仓' + suffix, address: '测试地址', manager: '测试员', phone: '13800000001', status: 'ACTIVE'
  });
  await update(admin, 'warehouses', warehouseId, { name: '端到端测试仓更新' + suffix, manager: '新测试员' });
  await remove(admin, 'warehouses', warehouseId);

  const shipperId = await create(admin, 'shippers', {
    name: '端到端物流' + suffix, serviceType: '常温', contact: '物流员', phone: '13800000002', status: 'ACTIVE'
  });
  await update(admin, 'shippers', shipperId, { serviceType: '冷链', contact: '新物流员' });
  await remove(admin, 'shippers', shipperId);

  const productId = await create(admin, 'products', {
    code: 'CRUD' + suffix, name: '端到端药品' + suffix, spec: '1盒', origin: '承德', maker: '测试药厂',
    price: 20, memberPrice: 18, stock: 20, cat: '中成药', status: 'ACTIVE', warehouse: '承德中心仓',
    shipper: '顺丰医药', delivery: '常温'
  });
  await update(admin, 'products', productId, { name: '端到端药品更新' + suffix, memberPrice: 17, status: 'OFFLINE' });

  const promotionId = await create(admin, 'promotions', {
    title: '端到端活动' + suffix, type: '满减', rule: '满100减10', productIds: [productId],
    priority: 5, start: new Date().toISOString().slice(0, 10), end: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
    status: 'DRAFT', summary: '测试摘要', description: '测试活动说明'
  });
  await update(admin, 'promotions', promotionId, { title: '端到端活动更新' + suffix, status: 'ACTIVE' });
  await remove(admin, 'promotions', promotionId);

  const paymentSubjectId = await create(admin, 'paymentSubjects', {
    channel: '微信', type: '个人', name: '测试收款主体' + suffix, account: 'test', bank: '测试银行', priority: 99, status: 'ACTIVE'
  });
  await update(admin, 'paymentSubjects', paymentSubjectId, {
    name: '测试收款主体更新' + suffix, priority: 8, status: 'INACTIVE'
  });

  const tempGiftId = await create(admin, 'giftProducts', {
    name: '临时兑换品' + suffix, spec: '测试', points: 1, stock: 2, limit: 1, status: 'ACTIVE'
  });
  await update(admin, 'giftProducts', tempGiftId, { name: '临时兑换品更新' + suffix, points: 2 });
  await remove(admin, 'giftProducts', tempGiftId);

  const reminderId = await create(admin, 'meetingReminders', {
    topic: '端到端会议' + suffix, title: '端到端会议提醒' + suffix, time: new Date(Date.now() + 3600000).toISOString().slice(0, 16),
    content: '请准时参加', scope: '全员', status: 'DRAFT'
  });
  await update(admin, 'meetingReminders', reminderId, { content: '请准时参加，会议内容已更新' });
  const sent = await request(`/api/reminders/${encodeURIComponent(reminderId)}/send`, {
    method: 'POST', body: '{}'
  }, admin);
  assert(sent.response.status === 200 && sent.body.reach > 0, '会议提醒发送失败');
  let salesmanState = await request('/api/state', {}, salesman);
  const notice = salesmanState.body.data.notifications.find(item => item.title === '端到端会议提醒' + suffix);
  assert(notice, '业务员未收到会议提醒');
  const read = await request(`/api/notifications/${encodeURIComponent(notice.id)}/read`, {
    method: 'POST', body: '{}'
  }, salesman);
  assert(read.response.status === 200, '通知已读失败');
  await remove(admin, 'meetingReminders', reminderId);

  const account = salesmanState.body.data.customerAccounts.find(item => item.owner === 'salesman' && item.status === 'ACTIVE');
  assert(account && account.points >= 100, '缺少可用于兑换积分的测试账户');
  const giftId = await create(admin, 'giftProducts', {
    name: '端到端兑换品' + suffix, spec: '测试兑换', points: 10, stock: 5, limit: 2, status: 'ACTIVE'
  });
  const redeemed = await request('/api/points/redeem', {
    method: 'POST', body: JSON.stringify({ giftId, accountId: account.id })
  }, salesman);
  assert(redeemed.response.status === 201 && redeemed.body.ok, '积分兑换失败：' + JSON.stringify(redeemed.body));
  const redemptionId = redeemed.body.redemptionId;
  const shipped = await request(`/api/redemptions/${encodeURIComponent(redemptionId)}`, {
    method: 'POST', body: JSON.stringify({ status: 'SHIPPED', trackingNo: 'CRUD-SHIP-' + suffix })
  }, admin);
  assert(shipped.response.status === 200, '兑换单发货失败');
  const completed = await request(`/api/redemptions/${encodeURIComponent(redemptionId)}`, {
    method: 'POST', body: JSON.stringify({ status: 'COMPLETED', trackingNo: 'CRUD-SHIP-' + suffix })
  }, admin);
  assert(completed.response.status === 200, '兑换单完成失败');

  const cartProduct = salesmanState.body.data.products.find(item => item.status === 'ACTIVE');
  assert(cartProduct, '缺少购物车测试药品');
  const cart = await request('/api/carts', {
    method: 'POST', body: JSON.stringify({ items: [{ productId: cartProduct.id, qty: 2 }], cartOwner: 'salesman#' + account.id })
  }, salesman);
  assert(cart.response.status === 200, '购物车保存失败');
  const settings = await request('/api/settings', {
    method: 'POST', body: JSON.stringify({ settings: { motion: false, notifyOrders: true } })
  }, salesman);
  assert(settings.response.status === 200, '个人设置保存失败');
  salesmanState = await request('/api/state', {}, salesman);
  assert(salesmanState.body.data.settings.salesman.motion === false, '个人设置未持久化');
  assert(Object.values(salesmanState.body.data.carts).some(items =>
    items.some(item => item.productId === cartProduct.id && item.qty === 2)), '购物车未持久化');

  const audit = await request('/api/state', {}, admin);
  assert(audit.body.data.auditLogs.some(item => item.action.includes('清理') || item.action.includes('新增')), '审计日志未记录 CRUD 操作');

  console.log(JSON.stringify({
    ok: true,
    productId,
    warehouseCrud: true,
    shipperCrud: true,
    promotionCrud: true,
    paymentSubjectCrud: true,
    giftCrud: true,
    reminderSendAndRead: true,
    redemptionId,
    redemptionCompleted: true,
    cartPersisted: true,
    settingsPersisted: true
  }, null, 2));
} finally {
  server.kill('SIGTERM');
  await waitFor(async () => server.exitCode !== null, 'CRUD 测试服务退出', 10000).catch(() => server.kill('SIGKILL'));
  if (server.exitCode && server.exitCode !== 0 && logs) console.error(logs.slice(-4000));
  await fs.rm(temp, { recursive: true, force: true });
}
