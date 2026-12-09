import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PORT = 8129;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `haotian-clean-demo-${process.pid}-${Date.now()}`);
const ADMIN_PASSWORD = 'Cleanup!Production#2026';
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

await fs.mkdir(temp, { recursive: true });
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
    ADMIN_PASSWORD,
    SEED_DATA: '1',
    COOKIE_SECURE: '0',
    NO_GZIP: '1'
  }
});
let logs = '';
server.stdout.on('data', chunk => { logs += chunk; });
server.stderr.on('data', chunk => { logs += chunk; });

try {
  await waitFor(async () => (await fetch(BASE + '/api/ready')).status === 200, '清理测试服务启动');
  const login = await jsonRequest('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD })
  });
  const cookie = login.response.headers.get('set-cookie')?.split(';')[0] || '';
  assert(login.response.status === 200 && cookie, '管理员登录失败');

  const dryRun = await jsonRequest('/api/admin/clean-demo-data', {
    method: 'POST',
    body: JSON.stringify({ mode: 'dry-run' })
  }, cookie);
  assert(dryRun.response.status === 200 && dryRun.body.mode === 'dry-run', '演示数据预演失败');
  assert(dryRun.body.counts.products === 12, '预演未识别 12 个演示药品');
  assert(dryRun.body.counts.orders === 16, '预演未识别 16 个演示订单');

  const realUser = await jsonRequest('/api/entities/users', {
    method: 'POST',
    body: JSON.stringify({
      username: 'realsales', role: 'salesman', name: '真实业务员', county: '双桥区',
      team: '正式团队', status: 'ACTIVE', password: 'Real!Sales2026'
    })
  }, cookie);
  assert(realUser.response.status === 201, '创建真实测试业务员失败');

  const realCustomer = await jsonRequest('/api/entities/customers', {
    method: 'POST',
    body: JSON.stringify({
      name: '真实测试药店', county: '双桥区', owner: 'realsales', contact: '负责人',
      phone: '13800008888', level: 'A', status: 'ACTIVE'
    })
  }, cookie);
  assert(realCustomer.response.status === 201, '创建真实测试客户失败');

  const protectedCustomer = await jsonRequest('/api/entities/customers', {
    method: 'POST',
    body: JSON.stringify({
      name: '初始账号名下真实客户', county: '双桥区', owner: 'salesman', contact: '负责人',
      phone: '13800008889', level: 'A', status: 'ACTIVE'
    })
  }, cookie);
  assert(protectedCustomer.response.status === 201, '创建保护关系测试客户失败');

  const applied = await jsonRequest('/api/admin/clean-demo-data', {
    method: 'POST',
    body: JSON.stringify({ mode: 'apply', confirmation: 'CLEAN_DEMO_DATA_V1_0_0' })
  }, cookie);
  assert(applied.response.status === 200 && applied.body.mode === 'apply', '演示数据清理失败');
  assert(applied.body.backup, '清理前没有生成备份');
  assert(applied.body.total > 0, '清理报告为空');

  const state = await jsonRequest('/api/state', {}, cookie);
  const data = state.body.data;
  assert(data.products.length === 0, '演示药品未清理');
  assert(data.orders.length === 0, '演示订单未清理');
  assert(data.customers.some(item => item.name === '真实测试药店'), '真实客户被误删');
  assert(data.customers.some(item => item.name === '初始账号名下真实客户'), '受保护客户被误删');
  assert(data.users.some(item => item.username === 'realsales'), '真实业务员被误删');
  assert(data.users.some(item => item.username === 'salesman'), '被真实数据引用的初始账号应保留');
  assert(!data.users.some(item => item.username === 'wangjg'), '无关联演示账号未清理');

  await fs.writeFile(path.join(temp, 'uploads', 'launch-test.txt'), 'upload', 'utf8');
  await fs.writeFile(path.join(temp, 'license-files', 'launch-test.json'), '{}', 'utf8');
  await fs.writeFile(path.join(temp, 'task-files', 'launch-test.json'), '{}', 'utf8');
  await fs.writeFile(path.join(temp, 'images.json'), JSON.stringify({ demo: { full: '/uploads/x.png' } }), 'utf8');

  const allDryRun = await jsonRequest('/api/admin/clean-demo-data', {
    method: 'POST',
    body: JSON.stringify({ mode: 'dry-run', scope: 'all-business' })
  }, cookie);
  assert(allDryRun.response.status === 200 && allDryRun.body.scope === 'all-business', '全量业务预演失败');
  assert(allDryRun.body.counts.customers === 2, '全量业务预演客户数不正确');

  const allApplied = await jsonRequest('/api/admin/clean-demo-data', {
    method: 'POST',
    body: JSON.stringify({
      mode: 'apply', scope: 'all-business',
      confirmation: 'RESET_ALL_DEMO_BUSINESS_V1_0_0'
    })
  }, cookie);
  assert(allApplied.response.status === 200 && allApplied.body.cleared === true, '全量业务初始化失败');
  assert(allApplied.body.backup, '全量业务初始化前没有备份');
  const cleanState = await jsonRequest('/api/state', {}, cookie);
  const clean = cleanState.body.data;
  assert(clean.users.length === 1 && clean.users[0].username === 'admin', '全量初始化后应只保留管理员');
  for (const key of ['customers', 'customerAccounts', 'licenses', 'products', 'warehouses', 'shippers',
    'orders', 'payments', 'giftProducts', 'pointRedemptions', 'pointsLedgers', 'tasks',
    'meetingReminders', 'notifications', 'paymentSubjects', 'pointsRules']) {
    assert(clean[key].length === 0, `全量初始化未清空 ${key}`);
  }
  const uploadFiles = await fs.readdir(path.join(temp, 'uploads'));
  const licenseFiles = await fs.readdir(path.join(temp, 'license-files'));
  const taskFiles = await fs.readdir(path.join(temp, 'task-files'));
  assert(uploadFiles.length === 0 && licenseFiles.length === 0 && taskFiles.length === 0, '全量初始化未清空上传文件');
  assert((await fs.readFile(path.join(temp, 'images.json'), 'utf8')).trim() === '{}', '图片索引未清空');

  console.log(JSON.stringify({
    ok: true,
    dryRun: dryRun.body.counts,
    deleted: applied.body.deleted,
    protectedUsers: applied.body.protectedUsers,
    remaining: {
      users: data.users.map(item => item.username),
      customers: data.customers.map(item => item.name),
      products: data.products.length,
      orders: data.orders.length
    },
    allBusinessReset: {
      dryRun: allDryRun.body.counts,
      files: allDryRun.body.files,
      backup: allApplied.body.backup,
      remainingUsers: clean.users.map(item => item.username)
    }
  }, null, 2));
} finally {
  server.kill('SIGTERM');
  await waitFor(async () => server.exitCode !== null, '清理测试服务退出', 10000).catch(() => {
    server.kill('SIGKILL');
  });
  if (server.exitCode && server.exitCode !== 0 && logs) console.error(logs.slice(-4000));
  await fs.rm(temp, { recursive: true, force: true });
}
