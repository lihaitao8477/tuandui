/* ============================================================
   Railway 部署服务 · Node.js
   静态托管三端 H5 + 共享状态 REST API + 产品图片上传 + 自动备份
   启动：node server.js
   环境变量：PORT / HOST / DEPLOY_TOKEN / POLL_MS / NO_GZIP
   ============================================================ */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const APP_VERSION = process.env.APP_VERSION || require('../package.json').version || '1.0.0';
const envFile = require('path').join(__dirname, 'production.env');
if (require('fs').existsSync(envFile)) {
  require('fs').readFileSync(envFile, 'utf8').split(/\r?\n/).forEach(line => {
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  });
}
const store = require('./db');
const { REGIONS, regionForCounty, areasForRegion } = require('./regions');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(PUBLIC, 'uploads');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const LICENSE_FILE_DIR = process.env.LICENSE_FILE_DIR || path.join(DATA_DIR, 'license-files');
const TASK_FILE_DIR = process.env.TASK_FILE_DIR || path.join(DATA_DIR, 'task-files');
const DB = path.join(DATA_DIR, 'db.json');
const IMAGES_DB = process.env.IMAGES_DB || path.join(DATA_DIR, 'images.json');
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups');
const ADAPTER = path.join(ROOT, 'cloud-adapter.js');
const IMAGE_LAYER = path.join(ROOT, 'image-layer.js');
const AUTH_LAYER = path.join(ROOT, 'auth-layer.js');
const REGIONS_FILE = path.join(ROOT, 'regions.js');
const UPLOAD_PAGE = path.join(ROOT, 'upload-page.html');
const SCAN_PAGE = path.join(ROOT, 'scan.html');
const CHECK_PAGE = path.join(ROOT, 'check.html');
const DOWNLOAD_PAGE = path.join(ROOT, 'download.html');
const DOWNLOAD_DIR = path.join(ROOT, 'download');
const QR_DIR = path.join(ROOT, 'qr');

/* 版本指纹：服务端文件一改，BUILD 就变。
   页面里注入同一个值，客户端发现「自己的 BUILD ≠ 服务器的 BUILD」就自动刷新，
   实现县区经理端无需重装 APK / 重新扫码的自动升级。 */
function computeBuild() {
  const files = [path.join(ROOT, 'server.js'), path.join(ROOT, 'db.js'), path.join(ROOT, 'schema.sql'),
    ADAPTER, IMAGE_LAYER, AUTH_LAYER, REGIONS_FILE];
  ['salesman', 'admin-pc', 'admin-mobile'].forEach(d => files.push(path.join(PUBLIC, d, 'index.html')));
  const h = crypto.createHash('sha1');
  files.forEach(f => {
    try { const st = fs.statSync(f); h.update(f + ':' + st.size + ':' + Math.floor(st.mtimeMs)); }
    catch (e) { h.update(f + ':-'); }
  });
  return h.digest('hex').slice(0, 10);
}
const BUILD = process.env.BUILD_ID || computeBuild();

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const TOKEN = process.env.DEPLOY_TOKEN || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const REQUIRE_DEPLOY_TOKEN = process.env.REQUIRE_DEPLOY_TOKEN === '1';
if (process.env.NODE_ENV === 'production' &&
    (!ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12 ||
     /^(?:12345|123456|admin|password|qwerty)$/i.test(ADMIN_PASSWORD))) {
  console.error('生产模式 ADMIN_PASSWORD 缺失或过弱，至少 12 位且不得使用常见默认密码，拒绝启动');
  process.exit(1);
}
const POLL_MS = Math.min(30000, Math.max(2000, Number(process.env.POLL_MS || 5000) || 5000));
const NO_GZIP = process.env.NO_GZIP === '1';
const ALLOW_LEGACY_IDENTITY = process.env.ALLOW_LEGACY_IDENTITY === '1';
const MAX_BACKUPS = 20;
const MAX_BODY = 12 * 1024 * 1024;
const MAX_THUMB = 120 * 1024;
const MAX_FULL = 800 * 1024;
const PASSWORD_MIN = process.env.PASSWORD_MIN_LENGTH
  ? Math.max(8, Number(process.env.PASSWORD_MIN_LENGTH))
  : (process.env.NODE_ENV === 'production' ? 10 : 6);
const SESSION_COOKIE = process.env.NODE_ENV === 'production' ? '__Host-hru' : 'hru';
const PORTAL_SESSION_COOKIES = {
  admin: process.env.NODE_ENV === 'production' ? '__Host-hru_admin' : 'hru_admin',
  salesman: process.env.NODE_ENV === 'production' ? '__Host-hru_salesman' : 'hru_salesman'
};
const PUBLIC_ORIGIN = (() => {
  try { return new URL(process.env.PUBLIC_BASE_URL || '').origin; } catch (e) { return ''; }
})();
const NATIVE_HEALTH_ORIGINS = new Set([
  'https://localhost', 'http://localhost', 'capacitor://localhost', 'ionic://localhost'
]);

/* 扫码登录：qid -> 会话，内存态（演示级，重启后二维码全部失效、需重新扫码） */
const QR_TTL = 5 * 60 * 1000;
const SESSION_TTL = 12 * 60 * 60 * 1000;
const qrState = new Map();
const qrUsed = new Set();
const sessions = new Map();
const loginAttempts = new Map();
const registerAttempts = new Map();
const ADMIN_ROLES = new Set(['super_admin', 'county_admin', 'finance', 'operator']);

function isAdminRole(role) { return ADMIN_ROLES.has(role); }
function requireRoles(req, res, roles) {
  const session = sessionOf(req);
  if (!session) {
    json(req, res, 401, { ok: false, error: '请先登录' });
    return null;
  }
  if (roles && roles.length && !roles.includes(session.role)) {
    json(req, res, 403, { ok: false, error: '当前角色无此操作权限' });
    return null;
  }
  return session;
}
function requirePermission(req, res, permission) {
  const session = sessionOf(req);
  if (!session) {
    json(req, res, 401, { ok: false, error: '请先登录' });
    return null;
  }
  if (!isAdminRole(session.role) || !store.hasRolePermission(session.role, permission)) {
    json(req, res, 403, { ok: false, error: '当前角色无此操作权限' });
    return null;
  }
  return session;
}

function passwordProblem(password, username) {
  const value = String(password || '');
  if (value.length < PASSWORD_MIN) return '密码至少 ' + PASSWORD_MIN + ' 位';
  if (value.length > 128) return '密码不能超过 128 位';
  if (username && value.toLowerCase() === String(username).toLowerCase()) return '密码不能与登录账号相同';
  if (/^(.)\1+$/.test(value) || /^(?:12345|123456|1234567|12345678|password|qwerty|admin)$/i.test(value)) {
    return '密码过于简单，请使用包含字母、数字和符号的组合';
  }
  return '';
}

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(LICENSE_FILE_DIR, { recursive: true });
fs.mkdirSync(TASK_FILE_DIR, { recursive: true });
store.initialize(ADMIN_PASSWORD);
const BACKUP_HOURS = Math.max(1, Number(process.env.BACKUP_INTERVAL_HOURS || 24));
setTimeout(() => {
  store.backupNow('scheduled').catch(e => console.error('[sqlite backup]', e.message));
}, 5000);
setInterval(() => {
  store.backupNow('scheduled').catch(e => console.error('[sqlite backup]', e.message));
}, BACKUP_HOURS * 60 * 60 * 1000).unref();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.apk': 'application/vnd.android.package-archive'
};

/* ---------------- 共享状态 ---------------- */
function readState() {
  try {
    return {
      version: store.getVersion(),
      updatedAt: store.getUpdatedAt(),
      data: store.bootstrap(false)
    };
  } catch (e) {
    console.error('[sqlite bootstrap]', e);
    return { version: 0, updatedAt: null, data: null };
  }
}

function writeState(data) {
  throw Object.assign(new Error('整份 JSON 状态写入已停用，请调用业务动作接口'), { status: 410 });
}

/* ---------------- 账号与会话 ---------------- */
function safeEqual(a, b) {
  const aa = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}

function usernameValid(username) {
  return /^[A-Za-z0-9_-]{1,32}$/.test(String(username || ''));
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return 'scrypt$' + salt + '$' + hash;
}

function verifyPassword(password, rec) {
  if (!rec) return false;
  if (rec.passwordHash) {
    const parts = String(rec.passwordHash).split('$');
    if (parts.length === 3 && parts[0] === 'scrypt') {
      try {
        const got = crypto.scryptSync(String(password), parts[1], 32);
        const want = Buffer.from(parts[2], 'hex');
        return got.length === want.length && crypto.timingSafeEqual(got, want);
      } catch (e) { return false; }
    }
  }
  /* 兼容旧数据：首次成功登录后立即迁移为 scrypt 哈希。 */
  return !!rec.password && safeEqual(password, rec.password);
}

function scrubUser(u) {
  const out = Object.assign({}, u);
  delete out.password;
  delete out.passwordHash;
  return out;
}

function cookieOf(req, name) {
  const item = (req.headers.cookie || '').split(';').map(s => s.trim())
    .find(s => s.startsWith(name + '='));
  if (!item) return '';
  try { return decodeURIComponent(item.slice(name.length + 1)); }
  catch (e) { return ''; }
}

function portalOf(req) {
  const hinted = String(req.headers['x-portal'] || '').toLowerCase();
  if (hinted === 'admin' || hinted === 'salesman') return hinted;
  const pathname = String(req.url || '').split('?')[0];
  if (/^\/(?:admin-pc|admin-mobile)(?:\/|$)/.test(pathname)) return 'admin';
  if (/^\/salesman(?:\/|$)/.test(pathname)) return 'salesman';
  const referer = String(req.headers.referer || '');
  if (/\/admin-(?:pc|mobile)(?:\/|$)/.test(referer)) return 'admin';
  if (/\/salesman(?:\/|$)/.test(referer)) return 'salesman';
  return '';
}

function sessionCookieName(portal) {
  return PORTAL_SESSION_COOKIES[portal] || SESSION_COOKIE;
}

function sessionCookieNames(req) {
  const portal = portalOf(req);
  if (portal) return [sessionCookieName(portal), SESSION_COOKIE, 'hru'];
  return [SESSION_COOKIE, 'hru', PORTAL_SESSION_COOKIES.admin, PORTAL_SESSION_COOKIES.salesman];
}

function currentSessionId(req) {
  const names = sessionCookieNames(req);
  for (const name of names) {
    const sid = cookieOf(req, name);
    if (sid) return sid;
  }
  return '';
}

function sessionOf(req) {
  const sid = currentSessionId(req);
  if (!sid) return null;
  const s = sessions.get(sid);
  if (!s) return null;
  if (Date.now() - s.createdAt >= SESSION_TTL) { sessions.delete(sid); return null; }
  const account = store.findUser(s.user);
  if (!account || account.status !== 'ACTIVE' || account.role !== s.role ||
      authTag(account.password_hash) !== s.authTag) {
    sessions.delete(sid);
    return null;
  }
  return s;
}

function authTag(passwordHash) {
  return crypto.createHash('sha256').update(String(passwordHash || '')).digest('hex').slice(0, 20);
}

function createSession(res, account, portal) {
  if (!account) throw new Error('无法为用户建立会话');
  const sid = crypto.randomBytes(24).toString('hex');
  sessions.set(sid, {
    createdAt: Date.now(), user: account.username, role: account.role,
    authTag: authTag(account.password_hash)
  });
  const secure = process.env.COOKIE_SECURE === '1' || process.env.NODE_ENV === 'production' ? '; Secure' : '';
  const cookieName = sessionCookieName(portal);
  const cookie = cookieName + '=' + sid + '; Path=/; Max-Age=' + Math.floor(SESSION_TTL / 1000) +
    '; HttpOnly; SameSite=Lax' + secure;
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', (prev ? [].concat(prev) : []).concat(cookie));
  return sid;
}

function clearSession(req, res) {
  const sid = currentSessionId(req);
  if (sid) sessions.delete(sid);
  const prev = res.getHeader('Set-Cookie');
  const secure = process.env.COOKIE_SECURE === '1' || process.env.NODE_ENV === 'production' ? '; Secure' : '';
  const portal = portalOf(req);
  const names = portal ? [sessionCookieName(portal), SESSION_COOKIE, 'hru'] :
    [SESSION_COOKIE, 'hru', PORTAL_SESSION_COOKIES.admin, PORTAL_SESSION_COOKIES.salesman];
  res.setHeader('Set-Cookie', (prev ? [].concat(prev) : []).concat(names.map(name =>
    name + '=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax' + secure
  )));
}

function invalidateUserSessions(username, keepSid) {
  sessions.forEach((session, sid) => {
    if (session.user === username && sid !== keepSid) sessions.delete(sid);
  });
}

function loginRateKey(req, username) {
  const ip = String(req.socket && req.socket.remoteAddress || '');
  return ip + '|' + username;
}

function loginBlocked(req, username) {
  const key = loginRateKey(req, username);
  const item = loginAttempts.get(key);
  if (!item) return false;
  if (Date.now() - item.firstAt > 15 * 60 * 1000) {
    loginAttempts.delete(key);
    return false;
  }
  return item.count >= 5;
}

function noteLoginFailure(req, username) {
  const key = loginRateKey(req, username);
  const item = loginAttempts.get(key);
  if (!item || Date.now() - item.firstAt > 15 * 60 * 1000) {
    loginAttempts.set(key, { count: 1, firstAt: Date.now() });
  } else {
    item.count++;
  }
}

function registerRateKey(req) {
  return String(req.socket && req.socket.remoteAddress || '');
}

function registerBlocked(req) {
  const key = registerRateKey(req);
  const item = registerAttempts.get(key);
  if (!item) return false;
  if (Date.now() - item.firstAt > 60 * 60 * 1000) {
    registerAttempts.delete(key);
    return false;
  }
  return item.count >= 10;
}

function noteRegisterAttempt(req) {
  const key = registerRateKey(req);
  const item = registerAttempts.get(key);
  if (!item || Date.now() - item.firstAt > 60 * 60 * 1000) {
    registerAttempts.set(key, { count: 1, firstAt: Date.now() });
  } else {
    item.count++;
  }
}

function normalizePasswords(data) {
  (data.users || []).forEach(u => {
    if (u && u.password && !u.passwordHash) u.passwordHash = hashPassword(u.password);
    if (u) delete u.password;
  });
  (data.registrations || []).forEach(r => {
    if (r && r.password && !r.passwordHash) r.passwordHash = hashPassword(r.password);
    if (r) delete r.password;
  });
  return data;
}

/* ---------------- 县区经理数据隔离 ----------------
   共享（管理员发布，所有县区经理可见）：药品、活动政策、积分规则、会议提醒、礼品、县区、账号名册
   私有（各县区经理独立）：客户、客户账号、资质、注册申请、购物车、订单、支付、通知、积分流水、兑换、任务、个人设置
   管理员（user = admin）读写全量，不做过滤。
   ------------------------------------------------- */
const SHARED_KEYS = ['products', 'warehouses', 'shippers', 'promotions', 'giftProducts', 'meetingReminders',
  'pointsRules', 'counties', 'paymentSubjects', 'users', 'meta'];
const PERSONAL_KEYS = ['customers', 'customerAccounts', 'licenses', 'registrations',
  'orders', 'payments', 'notifications', 'pointsLedgers', 'pointRedemptions', 'tasks', 'auditLogs'];

function indexOwners(data) {
  const accountOwner = {};
  (data.customerAccounts || []).forEach(a => { accountOwner[a.id] = a.owner || ''; });
  return { accountOwner };
}

function regionalPerformance(data, areas) {
  const allowed = new Set(areas || []);
  const salesmen = (data.users || [])
    .filter(u => u.role === 'salesman' && allowed.has(u.county))
    .map(u => ({
      username: u.username, name: u.name, county: u.county, team: u.team,
      status: u.status, avatar: u.avatar
    }));
  const usernames = new Set(salesmen.map(u => u.username));
  const orders = (data.orders || [])
    .filter(o => usernames.has(o.salesman) && allowed.has(o.county))
    .map(o => ({
      salesman: o.salesman, salesmanName: o.salesmanName || o.salesman, county: o.county,
      status: o.status, paymentStatus: o.paymentStatus, payable: Number(o.payable || 0),
      createdAt: o.createdAt, paidAt: o.paidAt
    }));
  return { salesmen, orders };
}

function ownerOf(key, rec, data, idx) {
  if (!rec) return '';
  switch (key) {
    case 'customers': return rec.owner || '';
    case 'customerAccounts': return rec.owner || '';
    case 'registrations': return rec.owner || rec.username || '';
    case 'orders': return rec.salesman || '';
    case 'notifications': return rec.userId || '';
    case 'tasks': return rec.owner || '';
    case 'licenses': {
      if (rec.owner) return rec.owner;
      const c = (data.customers || []).find(x => x.id === rec.customerId);
      return (c && c.owner) || '';
    }
    case 'payments': {
      if (rec.salesman) return rec.salesman;
      const o = (data.orders || []).find(x => x.orderNo === rec.orderNo);
      return (o && o.salesman) || '';
    }
    case 'pointsLedgers':
    case 'pointRedemptions':
      return idx.accountOwner[rec.customerAccountId] || '';
    case 'auditLogs': return rec.owner || '';
  }
  return '';
}

function stampOwner(key, rec, user) {
  const out = Object.assign({}, rec);
  if (key === 'orders' || key === 'payments') out.salesman = user;
  else if (key === 'notifications') out.userId = user;
  else out.owner = user;
  return out;
}

/* 首次播种：服务端还没有数据时，允许客户端整份提交（其中含各县区经理的演示数据） */
function forUser(data, user) {
  if (!data) return null;
  const account = user === 'admin' ? { role: 'super_admin' } : store.findUser(user);
  if (user === 'guest' || !account) {
    return {
      counties: data.counties || [],
      regions: REGIONS,
      meta: { appVersion: APP_VERSION, registrationEnabled: true }
    };
  }
  function authorizationFor(row) {
    if (!row || row.role === 'super_admin') return { region: '', county: '', areas: [] };
    let extra = {};
    try { extra = JSON.parse(row.extra || '{}') || {}; } catch (e) {}
    const region = extra.authorizedRegion || regionForCounty(row.county);
    return {
      region: region,
      county: row.county || '',
      areas: areasForRegion(region, extra.authorizedAreas || [])
    };
  }
  const authorization = authorizationFor(account);
  const allowedAreas = authorization.areas || [];
  if (account && isAdminRole(account.role)) {
    const adminView = JSON.parse(JSON.stringify(data));
    adminView.regions = REGIONS;
    adminView.authorization = authorization;
    adminView.users = (adminView.users || []).map(u => {
      const out = Object.assign({}, u);
      delete out.password;
      return out;
    });
    if (account.role === 'county_admin') {
      const countyUsers = new Set((adminView.users || []).filter(u => u.county === account.county).map(u => u.username));
      adminView.users = (adminView.users || []).filter(u =>
        u.username === 'admin' || u.username === account.username ||
        (u.role === 'salesman' && u.county === account.county));
      const customers = (adminView.customers || []).filter(c => c.county === account.county);
      const customerIds = new Set(customers.map(c => c.id));
      const accounts = (adminView.customerAccounts || []).filter(a => customerIds.has(a.customerId));
      const accountIds = new Set(accounts.map(a => a.id));
      adminView.customers = customers;
      adminView.customerAccounts = accounts;
      adminView.licenses = (adminView.licenses || []).filter(l => customerIds.has(l.customerId));
      adminView.registrations = (adminView.registrations || []).filter(r => r.county === account.county);
      adminView.orders = (adminView.orders || []).filter(o => o.county === account.county);
      const orderNos = new Set(adminView.orders.map(o => o.orderNo));
      adminView.payments = (adminView.payments || []).filter(p => orderNos.has(p.orderNo));
      adminView.pointsLedgers = (adminView.pointsLedgers || []).filter(l => accountIds.has(l.customerAccountId));
      adminView.pointRedemptions = (adminView.pointRedemptions || []).filter(r => accountIds.has(r.customerAccountId));
      adminView.tasks = (adminView.tasks || []).filter(t => countyUsers.has(t.owner));
      adminView.notifications = (adminView.notifications || []).filter(n => countyUsers.has(n.userId));
      adminView.shipments = (adminView.shipments || []).filter(s => adminView.orders.some(o => o.id === s.orderId));
      adminView.refunds = (adminView.refunds || []).filter(r => adminView.orders.some(o => o.id === r.orderId));
    } else if (account.role === 'finance') {
      adminView.users = (adminView.users || []).filter(u => u.username === 'admin' || u.username === account.username);
      adminView.customers = [];
      adminView.customerAccounts = [];
      adminView.licenses = [];
      adminView.registrations = [];
      adminView.tasks = [];
    } else if (account.role === 'operator') {
      adminView.users = (adminView.users || []).filter(u => u.username === 'admin' || u.username === account.username);
      adminView.customerAccounts = [];
      adminView.registrations = [];
      adminView.auditLogs = [];
    }
    return adminView;
  }
  const idx = indexOwners(data);
  const out = {};
  SHARED_KEYS.forEach(k => { if (k in data) out[k] = data[k]; });
  out.regions = REGIONS;
  out.authorization = authorization;
  const performance = regionalPerformance(data, allowedAreas);
  out.regionalSalesmen = performance.salesmen;
  out.regionalOrders = performance.orders;
  if (out.users) out.users = out.users.map(scrubUser);
  PERSONAL_KEYS.forEach(k => {
    if (!(k in data)) return;
    if (k === 'auditLogs') { out[k] = []; return; }        // 审计日志仅管理员可见
    // 注册申请：登录页（guest）不下发任何申请（避免互相看到手机号）；
    // 县区经理登录后只能看到自己手机号那条
    if (k === 'registrations') {
      if (user === 'guest') { out[k] = []; return; }
      out[k] = (data[k] || [])
        .filter(r => ownerOf(k, r, data, idx) === user || r.username === user)
        .map(r => {
          const safe = Object.assign({}, r);
          delete safe.password;
          delete safe.passwordHash;
          return safe;
        });
      return;
    }
    out[k] = (data[k] || []).filter(r => ownerOf(k, r, data, idx) === user);
    if (allowedAreas.length && (k === 'customers' || k === 'customerAccounts')) {
      out[k] = out[k].filter(r => allowedAreas.includes(r.county));
    }
    if (allowedAreas.length && k === 'licenses') {
      const allowedCustomers = new Set((data.customers || [])
        .filter(c => allowedAreas.includes(c.county)).map(c => c.id));
      out[k] = out[k].filter(r => allowedCustomers.has(r.customerId));
    }
    if (k === 'customerAccounts') {
      out[k] = out[k].map(a => {
        const safe = Object.assign({}, a);
        delete safe.password;
        return safe;
      });
    }
  });
  out.carts = {};
  Object.keys(data.carts || {}).forEach(k => {
    if (k === 'cart_' + user || k.indexOf('cart_' + user + '#') === 0) out.carts[k] = data.carts[k];
  });
  out.settings = {};
  Object.keys(data.settings || {}).forEach(k => { if (k === user) out.settings[k] = data.settings[k]; });
  return out;
}

/* 写入合并：县区经理只能改自己的记录，共享数据与别人的记录一律保留服务端版本 */
function mergeFor(server, incoming, user) {
  if (!server) return incoming;
  if (user === 'admin') return incoming;
  // 未登录（登录页）只允许提交「县区经理注册申请」，其余一律以服务端为准
  if (user === 'guest') {
    const merged = JSON.parse(JSON.stringify(server));
    const have = new Set((merged.registrations || []).map(x => x.id));
    (incoming.registrations || []).forEach(r => {
      if (!have.has(r.id)) { merged.registrations = merged.registrations || []; merged.registrations.unshift(Object.assign({}, r, { owner: 'guest' })); }
    });
    return merged;
  }
  const merged = JSON.parse(JSON.stringify(server));
  const idxS = indexOwners(merged);
  const idxI = indexOwners(incoming);

  PERSONAL_KEYS.forEach(k => {
    if (!(k in incoming)) return;
    if (k === 'auditLogs') {
      const have = new Set((merged[k] || []).map(x => x.id));
      (incoming[k] || []).forEach(r => {
        if (!have.has(r.id)) { merged[k] = merged[k] || []; merged[k].unshift(stampOwner(k, r, user)); }
      });
      return;
    }
    const others = (merged[k] || []).filter(r => ownerOf(k, r, merged, idxS) !== user);
    const mine = (incoming[k] || [])
      .filter(r => { const o = ownerOf(k, r, incoming, idxI); return o === user || o === ''; })
      .map(r => stampOwner(k, r, user));
    merged[k] = others.concat(mine);
  });

  // 共享数据保持服务端版本（管理员发布的内容由管理员写）
  SHARED_KEYS.forEach(k => { if (k in server) merged[k] = server[k]; });

  merged.carts = Object.assign({}, server.carts || {});
  merged.carts['cart_' + user] = (incoming.carts || {})['cart_' + user] || [];
  merged.settings = Object.assign({}, server.settings || {});
  if (incoming.settings && incoming.settings[user]) merged.settings[user] = incoming.settings[user];

  return merged;
}

/* 当前身份：只认服务端会话。旧版 ?u= 仅可在显式开启兼容模式时用于迁移测试。 */
function userOf(req) {
  const session = sessionOf(req);
  if (session) return isAdminRole(session.role) && session.user === 'admin' ? 'admin' : session.user;
  if (ALLOW_LEGACY_IDENTITY) {
    const url = new URL(req.url, 'http://localhost');
    let u = url.searchParams.get('u') || '';
    if (!u) {
      const c = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('hru='));
      if (c) { try { u = decodeURIComponent(c.slice(4)); } catch (e) { u = ''; } }
    }
    u = String(u || '').trim().slice(0, 32);
    return /^[A-Za-z0-9_-]+$/.test(u) ? u : 'guest';
  }
  return 'guest';
}

function readImages() {
  try { return JSON.parse(fs.readFileSync(IMAGES_DB, 'utf8')); }
  catch (e) { return {}; }
}

function writeImages(obj) {
  const tmp = IMAGES_DB + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, IMAGES_DB);
}

function latestBackupStatus() {
  try {
    const bundles = fs.readdirSync(BACKUP_DIR, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^backup-/.test(entry.name))
      .map(entry => {
        const full = path.join(BACKUP_DIR, entry.name);
        return { name: entry.name, full, modified: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.modified - a.modified);
    if (!bundles.length) return null;
    const latest = bundles[0];
    let manifest = null;
    try { manifest = JSON.parse(fs.readFileSync(path.join(latest.full, 'manifest.json'), 'utf8')); }
    catch (e) {}
    return {
      name: latest.name,
      createdAt: manifest && manifest.createdAt || new Date(latest.modified).toISOString(),
      sizeBytes: manifest && manifest.database && manifest.database.bytes || 0
    };
  } catch (e) {
    return null;
  }
}

function readinessStatus() {
  let database = false;
  let writable = false;
  let error = '';
  try {
    database = store.db.prepare('SELECT 1 AS ok').get().ok === 1;
    fs.accessSync(UPLOAD_DIR, fs.constants.R_OK | fs.constants.W_OK);
    writable = true;
  } catch (e) {
    error = String(e.message || e);
  }
  const backup = latestBackupStatus();
  return {
    ok: database && writable,
    ready: database && writable,
    checks: {
      database: database ? 'ok' : 'failed',
      uploadStorage: writable ? 'ok' : 'failed',
      backup: backup ? 'ok' : 'missing',
      error: error || undefined
    },
    backup
  };
}

/* ---------------- 安全响应头与同源校验 ---------------- */
function requestProtocol(req) {
  const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return forwarded || (req.socket && req.socket.encrypted ? 'https' : 'http');
}

function requestOrigin(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return host ? requestProtocol(req) + '://' + host : '';
}

function applySecurityHeaders(req, res) {
  const secure = requestProtocol(req) === 'https';
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; " +
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; " +
    "style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob: https:; " +
    "font-src 'self' data:; media-src 'self' blob:; " +
    "connect-src 'self'; worker-src 'self' blob:; manifest-src 'self'; " +
    "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

function originAllowed(req, pathname) {
  const origin = String(req.headers.origin || '');
  if (!origin) return true;
  const expected = requestOrigin(req);
  if (origin === expected || (PUBLIC_ORIGIN && origin === PUBLIC_ORIGIN)) return true;
  if (pathname === '/api/health' && (NATIVE_HEALTH_ORIGINS.has(origin) || origin === 'null')) return true;
  return false;
}

function applyCors(req, res, pathname) {
  const origin = String(req.headers.origin || '');
  if (!origin) return true;
  if (!originAllowed(req, pathname)) return false;
  const expected = requestOrigin(req);
  if (origin !== expected) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
  }
  return true;
}

/* ---------------- 统一响应（支持 gzip） ---------------- */
function send(req, res, code, body, opts) {
  opts = opts || {};
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  const accept = String(req.headers['accept-encoding'] || '');
  const canGzip = !NO_GZIP && !opts.noGzip && /\bgzip\b/i.test(accept) && buf.length > 1024;
  let out = buf, extra = {};
  if (canGzip) {
    out = zlib.gzipSync(buf, { level: 6 });
    extra['Content-Encoding'] = 'gzip';
    extra['Vary'] = 'Accept-Encoding';
  }
  const headers = Object.assign({
    'Content-Type': opts.type || 'application/json; charset=utf-8',
    'Cache-Control': opts.cache || 'no-store',
    'Content-Length': out.length,
    // 内部工具，禁止搜索引擎收录：避免内部选品记录被外部检索到
    'X-Robots-Tag': 'noindex, nofollow, noarchive'
  }, extra, opts.headers || {});
  res.writeHead(code, headers);
  res.end(out);
}

function json(req, res, code, obj) {
  send(req, res, code, JSON.stringify(obj), {
    type: 'application/json; charset=utf-8', cache: 'no-store'
  });
}

function authorized(req, res) {
  if (!TOKEN || !REQUIRE_DEPLOY_TOKEN) return true;
  const u = new URL(req.url, 'http://localhost');
  // 连接自检页不拦：县区经理连不上时要用它自查，那一刻通常没有口令
  if (u.pathname === '/check.html' || u.pathname === '/download.html' ||
      u.pathname === '/apk/latest' || u.pathname.indexOf('/apk/') === 0) return true;
  const q = u.searchParams.get('t');
  const cookie = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('dt='));
  if (q === TOKEN) {
    const secure = requestProtocol(req) === 'https' ? '; Secure' : '';
    res.setHeader('Set-Cookie', 'dt=' + TOKEN + '; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax' + secure);
    return true;
  }
  if (cookie === 'dt=' + TOKEN) return true;
  res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>访问验证 · 浩田医药订货</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;
background:linear-gradient(180deg,#0F4C46,#0B3B36 62%,#082E2A);
font:16px/1.7 -apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif;color:#173532}
.card{width:100%;max-width:390px;background:#fff;border-radius:20px;padding:30px 24px;
box-shadow:0 24px 60px rgba(0,0,0,.3)}.logo{width:60px;height:60px;margin:0 auto 16px;border-radius:17px;
display:grid;place-items:center;background:linear-gradient(135deg,#F5E6B8,#C9A84C);color:#134E4A;
font-size:24px;font-weight:800}h1{text-align:center;font-size:20px;margin:0 0 6px}
p{text-align:center;color:#6B7C79;font-size:13px;margin:0 0 20px}
label{display:block;font-size:13px;font-weight:600;margin-bottom:7px}
input{width:100%;padding:13px 14px;border:1px solid #DCE4E2;border-radius:10px;font:15px inherit;outline:none}
input:focus{border-color:#0F766E;box-shadow:0 0 0 3px rgba(15,118,110,.12)}
button{width:100%;margin-top:13px;border:0;border-radius:11px;padding:14px;background:#0F766E;
color:#fff;font:600 16px inherit;cursor:pointer}.err{min-height:22px;margin-top:10px;text-align:center;
font-size:12px;color:#B4443C}.link{margin-top:16px;text-align:center;font-size:12px;color:#7C8D8A}
.link a{color:#0F766E;text-decoration:none}
</style></head><body><div class="card">
<div class="logo">浩</div><h1>输入访问口令</h1>
<p>验证通过后将自动进入当前页面</p>
<form id="access-form"><label for="token">部署访问口令</label>
<input id="token" type="password" autocomplete="current-password" placeholder="请输入管理员提供的口令" autofocus>
<button type="submit">验证并进入</button><div class="err" id="err"></div></form>
<div class="link"><a href="/download.html">安卓应用下载</a> · <a href="/check.html">连接自检</a></div>
</div><script>
(function(){var f=document.getElementById('access-form'),i=document.getElementById('token'),e=document.getElementById('err');
f.onsubmit=function(ev){ev.preventDefault();var v=i.value.trim();if(!v){e.textContent='请输入访问口令';return;}
var u=new URL(location.href);u.searchParams.set('t',v);location.href=u.toString();};})();
</script></body></html>`);
  return false;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', c => {
      buf += c;
      if (buf.length > MAX_BODY) { reject(new Error('body too large')); req.destroy(); }
    });
    req.on('end', () => { try { resolve(buf ? JSON.parse(buf) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

/* ---------------- 页面注入 ---------------- */
function inject(html, req) {
  const state = readState();
  const who = req ? userOf(req) : 'guest';
  const session = req ? sessionOf(req) : null;
  const view = { version: state.version, updatedAt: state.updatedAt, data: forUser(state.data, who) };
  const safe = JSON.stringify(view).replace(/</g, '\\u003c');
  const boot = '<script>window.__CLOUD_INIT__=' + safe +
    ';window.__CLOUD_POLL_MS__=' + POLL_MS +
    ';window.__BUILD__=' + JSON.stringify(BUILD) +
    ';window.__CLOUD_USER__=' + JSON.stringify(who) +
    ';window.__CLOUD_ROLE__=' + JSON.stringify(session ? session.role : 'guest') + ';</script>';
  const tags = '\n' + boot +
    '\n<script src="/cloud-adapter.js"></script>' +
    '\n<script src="/image-layer.js"></script>' +
    '\n<script src="/auth-layer.js"></script>';
  return html.replace(/<head([^>]*)>/i, (m, attrs) => '<head' + attrs + '>' + tags);
}

function serveFile(req, res, rel) {
  let file = path.normalize(path.join(PUBLIC, rel));
  const inside = path.relative(PUBLIC, file);
  if (inside.startsWith('..') || path.isAbsolute(inside)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Forbidden');
  }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('404 Not Found: ' + rel); }
  const ext = path.extname(file).toLowerCase();
  if (ext === '.html') {
    return send(req, res, 200, inject(fs.readFileSync(file, 'utf8'), req), {
      type: MIME['.html'], cache: 'no-store'
    });
  }
  // 静态资源流式返回，避免把整张图片读进内存
  const isUpload = rel.replace(/^\/+/, '').startsWith('uploads/');
  const isShell = /(^|\/)sw\.js$/.test(rel) || ext === '.webmanifest';
  const stat = fs.statSync(file);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    // sw.js / manifest 必须短缓存，否则县区经理手机上永远拿不到新版
    'Cache-Control': isUpload ? 'public, max-age=31536000, immutable'
      : (isShell ? 'no-cache' : 'public, max-age=3600'),
    'Content-Length': stat.size,
    'X-Robots-Tag': 'noindex, nofollow, noarchive'
  });
  const stream = fs.createReadStream(file);
  stream.on('error', () => { try { res.destroy(); } catch (e) {} });
  stream.pipe(res);
}

/* ---------------- APK 下载 ---------------- */
function latestApk() {
  try {
    if (!fs.existsSync(DOWNLOAD_DIR)) return null;
    const list = fs.readdirSync(DOWNLOAD_DIR)
      .filter(n => /\.apk$/i.test(n))
      .map(n => ({ n, t: fs.statSync(path.join(DOWNLOAD_DIR, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    return list.length ? path.join(DOWNLOAD_DIR, list[0].n) : null;
  } catch (e) { return null; }
}

function streamApk(req, res, file, alwaysLatest) {
  const st = fs.statSync(file);
  const base = path.basename(file).replace(/[^A-Za-z0-9._-]/g, '_');
  const disp = (alwaysLatest ? 'attachment; filename="haotian-medical.apk"' : 'attachment; filename="' + base + '"');
  res.writeHead(200, {
    'Content-Type': MIME['.apk'],
    'Content-Length': st.size,
    'Content-Disposition': disp,
    'Cache-Control': 'no-store'
  });
  const stream = fs.createReadStream(file);
  stream.on('error', () => { try { res.destroy(); } catch (e) {} });
  if (req.method === 'HEAD') { stream.destroy(); return res.end(); }
  stream.pipe(res);
}

/* ---------------- 图片上传 ---------------- */
function parseDataUrl(s) {
  const m = /^data:image\/(webp|jpeg|png|gif);base64,([A-Za-z0-9+/=]+)$/.exec(s || '');
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length) return null;
  return { ext: m[1] === 'jpeg' ? 'jpg' : m[1], buf: buf };
}

async function handleUpload(req, res) {
  const body = await readBody(req);
  const key = String(body.key || '').trim();
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(key)) {
    return json(req, res, 400, { ok: false, error: 'invalid key' });
  }
  const thumb = parseDataUrl(body.thumb);
  const full = parseDataUrl(body.full);
  if (!thumb || !full) return json(req, res, 400, { ok: false, error: 'invalid image data' });
  if (thumb.buf.length > MAX_THUMB) return json(req, res, 400, { ok: false, error: 'thumb too large (max 120KB)' });
  if (full.buf.length > MAX_FULL) return json(req, res, 400, { ok: false, error: 'full too large (max 800KB)' });

  const thumbName = key + '_thumb.' + thumb.ext;
  const fullName = key + '.' + full.ext;
  fs.writeFileSync(path.join(UPLOAD_DIR, thumbName), thumb.buf);
  fs.writeFileSync(path.join(UPLOAD_DIR, fullName), full.buf);

  const images = readImages();
  images[key] = {
    thumb: '/uploads/' + thumbName,
    full: '/uploads/' + fullName,
    productId: String(body.productId || ''),
    name: String(body.name || ''),
    updatedAt: new Date().toISOString()
  };
  writeImages(images);
  return json(req, res, 200, {
    ok: true, key: key, thumb: images[key].thumb, full: images[key].full,
    bytes: thumb.buf.length + full.buf.length
  });
}

/* ---------------- 客户资质文件 ---------------- */
const LICENSE_FILE_MIMES = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'application/pdf': '.pdf'
};

function licenseFilePath(fileId) {
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(String(fileId || ''))) return null;
  return path.join(LICENSE_FILE_DIR, String(fileId));
}
function readLicenseFileMeta(fileId) {
  const base = licenseFilePath(fileId);
  if (!base) return null;
  try { return JSON.parse(fs.readFileSync(base + '.json', 'utf8')); }
  catch (e) { return null; }
}
function writeLicenseFileMeta(fileId, meta) {
  const base = licenseFilePath(fileId);
  if (!base) throw Object.assign(new Error('文件编号无效'), { status: 400 });
  const temp = base + '.json.tmp';
  fs.writeFileSync(temp, JSON.stringify(meta), { mode: 0o600 });
  fs.renameSync(temp, base + '.json');
}
function parseLicenseDataUrl(value) {
  const m = /^data:(image\/(?:jpeg|png|webp|gif)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/.exec(String(value || ''));
  if (!m || !LICENSE_FILE_MIMES[m[1]]) return null;
  const buf = Buffer.from(m[2], 'base64');
  return buf.length ? { mimeType: m[1], ext: LICENSE_FILE_MIMES[m[1]], buf: buf } : null;
}
function validFileSignature(mimeType, buf) {
  if (mimeType === 'application/pdf') return buf.subarray(0, 5).toString('ascii') === '%PDF-';
  if (mimeType === 'image/png') return buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A]));
  if (mimeType === 'image/jpeg') return buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF;
  if (mimeType === 'image/gif') return buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a';
  if (mimeType === 'image/webp') return buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  return false;
}
function cleanUploadName(value) {
  const base = path.basename(String(value || '证据材料')).replace(/[\r\n<>:"/\\|?*\u0000-\u001F]/g, '_');
  return (base || '证据材料').slice(0, 160);
}
async function handleLicenseFileUpload(req, res, session) {
  const body = await readBody(req);
  const type = String(body.customerType || '').toUpperCase();
  const template = store.qualificationTemplate(type);
  const category = String(body.category || '');
  const definition = template.documents.find(doc => doc.category === category);
  if (!definition) return json(req, res, 400, { ok: false, error: '资料类型无效' });
  const parsed = parseLicenseDataUrl(body.dataUrl);
  if (!parsed) return json(req, res, 400, { ok: false, error: '仅支持常见图片格式或文档文件' });
  const maxBytes = 6 * 1024 * 1024;
  if (parsed.buf.length > maxBytes) return json(req, res, 413, { ok: false, error: '单个文件不能超过 6MB' });
  if (!validFileSignature(parsed.mimeType, parsed.buf)) {
    return json(req, res, 400, { ok: false, error: '文件内容与格式不匹配，请重新选择' });
  }
  const fileId = 'LF' + crypto.randomBytes(14).toString('hex');
  const base = licenseFilePath(fileId);
  const storageName = fileId + parsed.ext;
  const tempFile = path.join(LICENSE_FILE_DIR, storageName + '.tmp');
  const finalFile = path.join(LICENSE_FILE_DIR, storageName);
  fs.writeFileSync(tempFile, parsed.buf, { mode: 0o600 });
  fs.renameSync(tempFile, finalFile);
  const meta = {
    id: fileId,
    owner: session.user,
    customerId: String(body.customerId || ''),
    customerType: template.type,
    category: category,
    label: definition.label,
    required: !!definition.required,
    fileName: cleanUploadName(body.fileName),
    mimeType: parsed.mimeType,
    size: parsed.buf.length,
    storageName: storageName,
    uploadedAt: new Date().toISOString()
  };
  writeLicenseFileMeta(fileId, meta);
  return json(req, res, 201, {
    ok: true,
    document: {
      id: fileId, category: category, label: definition.label, required: !!definition.required,
      fileName: meta.fileName, mimeType: meta.mimeType, size: meta.size, uploadedAt: meta.uploadedAt,
      url: '/api/license-files/' + encodeURIComponent(fileId)
    }
  });
}
function canAccessLicenseFile(session, meta) {
  if (!session || !meta) return false;
  if (session.role === 'salesman') return meta.owner === session.user;
  if (!['super_admin', 'county_admin', 'operator'].includes(session.role)) return false;
  if (session.role !== 'county_admin' || !meta.customerId) return true;
  const customer = store.bootstrap(false).customers.find(item => item.id === meta.customerId);
  const user = store.findUser(session.user);
  return !!(customer && user && customer.county === user.county);
}
function streamLicenseFile(req, res, meta) {
  const base = licenseFilePath(meta.id);
  const file = base && path.join(LICENSE_FILE_DIR, path.basename(meta.storageName || ''));
  if (!file || !fs.existsSync(file)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('文件不存在');
  }
  const stat = fs.statSync(file);
  const fallback = cleanUploadName(meta.fileName).replace(/[^\x20-\x7E]/g, '_') || ('license' + path.extname(file));
  const inline = /(?:\?|&)inline=1(?:&|$)/.test(String(req.url || ''));
  res.writeHead(200, {
    'Content-Type': meta.mimeType || 'application/octet-stream',
    'Content-Length': stat.size,
    'Content-Disposition': (inline ? 'inline' : 'attachment') + '; filename="' + fallback + '"; filename*=UTF-8\'\'' + encodeURIComponent(meta.fileName || fallback),
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  if (req.method === 'HEAD') return res.end();
  return fs.createReadStream(file).pipe(res);
}

/* ---------------- 拜访任务现场照片 ---------------- */
const TASK_FILE_MIMES = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp'
};
function taskFilePath(fileId) {
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(String(fileId || ''))) return null;
  return path.join(TASK_FILE_DIR, String(fileId));
}
function readTaskFileMeta(fileId) {
  const base = taskFilePath(fileId);
  if (!base) return null;
  try { return JSON.parse(fs.readFileSync(base + '.json', 'utf8')); }
  catch (e) { return null; }
}
function writeTaskFileMeta(fileId, meta) {
  const base = taskFilePath(fileId);
  if (!base) throw Object.assign(new Error('任务照片编号无效'), { status: 400 });
  const temp = base + '.json.tmp';
  fs.writeFileSync(temp, JSON.stringify(meta), { mode: 0o600 });
  fs.renameSync(temp, base + '.json');
}
function parseTaskDataUrl(value) {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(value || ''));
  if (!match) return null;
  const buf = Buffer.from(match[2], 'base64');
  if (!buf.length || !validFileSignature(match[1], buf)) return null;
  return { mimeType: match[1], ext: TASK_FILE_MIMES[match[1]], buf: buf };
}
function canAccessTaskFile(session, meta) {
  if (!session || !meta) return false;
  if (session.role === 'salesman') return meta.owner === session.user;
  if (!['super_admin', 'county_admin', 'operator'].includes(session.role)) return false;
  if (session.role !== 'county_admin' || !meta.county) return true;
  const user = store.findUser(session.user);
  return !!(user && user.county === meta.county);
}
function streamTaskFile(req, res, meta) {
  const base = taskFilePath(meta.id);
  const file = base && path.join(TASK_FILE_DIR, path.basename(meta.storageName || ''));
  if (!file || !fs.existsSync(file)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('照片不存在');
  }
  const stat = fs.statSync(file);
  const fallback = cleanUploadName(meta.fileName || 'visit-photo').replace(/[^\x20-\x7E]/g, '_');
  res.writeHead(200, {
    'Content-Type': meta.mimeType || 'application/octet-stream',
    'Content-Length': stat.size,
    'Content-Disposition': 'inline; filename="' + fallback + '"; filename*=UTF-8\'\'' + encodeURIComponent(meta.fileName || fallback),
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  if (req.method === 'HEAD') return res.end();
  return fs.createReadStream(file).pipe(res);
}
async function handleTaskReport(req, res, session, taskId) {
  const body = await readBody(req);
  const task = store.getTask(taskId);
  if (!task) return json(req, res, 404, { ok: false, error: '拜访任务不存在' });
  if (task.owner !== session.user) return json(req, res, 403, { ok: false, error: '无权提交该拜访任务' });
  if (task.status !== '待执行') return json(req, res, 409, { ok: false, error: '该任务已经提交，不能重复汇报' });
  const images = Array.isArray(body.photos) ? body.photos : [];
  if (!images.length || images.length > 3) {
    return json(req, res, 400, { ok: false, error: '请上传 1 至 3 张现场照片' });
  }
  const uploaded = [];
  const photos = [];
  try {
    images.forEach((dataUrl, index) => {
      const parsed = parseTaskDataUrl(dataUrl);
      if (!parsed) throw Object.assign(new Error('现场照片格式无效'), { status: 400 });
      if (parsed.buf.length > 2 * 1024 * 1024) {
        throw Object.assign(new Error('单张现场照片不能超过 2MB'), { status: 413 });
      }
      const fileId = 'TF' + crypto.randomBytes(14).toString('hex');
      const storageName = fileId + parsed.ext;
      const finalFile = path.join(TASK_FILE_DIR, storageName);
      const tempFile = finalFile + '.tmp';
      fs.writeFileSync(tempFile, parsed.buf, { mode: 0o600 });
      fs.renameSync(tempFile, finalFile);
      const meta = {
        id: fileId, owner: session.user, taskId: task.id, county: task.county || '',
        fileName: cleanUploadName('拜访现场-' + (index + 1) + parsed.ext),
        mimeType: parsed.mimeType, size: parsed.buf.length, storageName: storageName,
        uploadedAt: new Date().toISOString()
      };
      writeTaskFileMeta(fileId, meta);
      uploaded.push(finalFile);
      uploaded.push(taskFilePath(fileId) + '.json');
      photos.push({
        id: meta.id, url: '/api/task-files/' + encodeURIComponent(meta.id) + '?inline=1',
        fileName: meta.fileName, mimeType: meta.mimeType, size: meta.size, uploadedAt: meta.uploadedAt
      });
    });
    const result = store.submitTaskReport(taskId, session.user, {
      report: body.report,
      photos: photos
    }, req);
    return json(req, res, 200, { ok: true, task: result, version: store.getVersion() });
  } catch (error) {
    uploaded.forEach(file => { try { fs.unlinkSync(file); } catch (e) {} });
    return json(req, res, error.status || 400, { ok: false, error: String(error.message || error) });
  }
}

/* ---------------- 路由 ---------------- */
const handler = async (req, res) => {
  applySecurityHeaders(req, res);
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;
  const crossOriginAllowed = applyCors(req, res, p);
  if (!crossOriginAllowed) {
    return json(req, res, 403, { ok: false, error: '跨站请求已拒绝' });
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    return res.end();
  }
  if (!authorized(req, res)) return;

  /* ---------------- 账号登录 / 退出 / 修改密码 ---------------- */
  if (p === '/api/auth/login' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const username = String(body.username || '').trim().slice(0, 32);
      const password = String(body.password || '');
      if (!usernameValid(username) || !password) {
        return json(req, res, 400, { ok: false, error: '请输入账号和密码' });
      }
      if (loginBlocked(req, username)) {
        return json(req, res, 429, { ok: false, error: '密码错误次数过多，请 15 分钟后再试' });
      }
      const account = store.verifyUser(username, password);
      if (!account) {
        noteLoginFailure(req, username);
        return json(req, res, 401, { ok: false, error: '账号或密码错误' });
      }
      if (account.status === 'PENDING') {
        return json(req, res, 403, { ok: false, error: '账号待审核，审核通过后方可登录' });
      }
      if (account.status === 'DISABLED') {
        return json(req, res, 403, { ok: false, error: '账号已停用，请联系管理员' });
      }
      createSession(res, account, account.role === 'salesman' ? 'salesman' : 'admin');
      loginAttempts.delete(loginRateKey(req, username));
      return json(req, res, 200, {
        ok: true, user: username, role: account.role,
        county: account.county, name: account.name
      });
    } catch (e) {
      return json(req, res, 400, { ok: false, error: String(e.message || e) });
    }
  }
  if (p === '/api/auth/logout' && req.method === 'POST') {
    clearSession(req, res);
    return json(req, res, 200, { ok: true });
  }
  if (p === '/api/auth/password' && req.method === 'POST') {
    const session = sessionOf(req);
    if (!session) return json(req, res, 401, { ok: false, error: '请先登录' });
    try {
      const body = await readBody(req);
      const oldPassword = String(body.oldPassword || '');
      const newPassword = String(body.newPassword || '');
      const problem = passwordProblem(newPassword, session.user);
      if (problem) return json(req, res, 400, { ok: false, error: problem });
      const account = store.verifyUser(session.user, oldPassword);
      if (!account) {
        return json(req, res, 400, { ok: false, error: '当前密码错误' });
      }
      store.setUserPassword(session.user, newPassword);
      store.addAudit(session.user, '修改登录密码', session.user, req, null, { result: 'SUCCESS' });
      const oldSid = currentSessionId(req);
      sessions.delete(oldSid);
      invalidateUserSessions(session.user, oldSid);
      createSession(res, store.findUser(session.user), portalOf(req));
      return json(req, res, 200, { ok: true, version: store.getVersion() });
    } catch (e) {
      return json(req, res, 400, { ok: false, error: String(e.message || e) });
    }
  }

  /* ---------------- 扫码登录（管理员） ---------------- */
  if (p === '/api/auth/qr') {
    const now = Date.now();
    qrState.forEach((v, k) => { if (now - v.createdAt > QR_TTL) qrState.delete(k); });
    let pool = [];
    try {
      pool = fs.readdirSync(QR_DIR).filter(f => /^q\d+\.png$/.test(f)).map(f => f.replace(/\.png$/, ''));
    } catch (e) { pool = []; }
    if (!pool.length) return json(req, res, 503, { ok: false, error: '二维码池为空，请联系管理员补充二维码' });
    let qid = pool.find(q => !qrUsed.has(q));
    if (!qid) { qrUsed.clear(); qid = pool[0]; }
    qrUsed.add(qid);
    qrState.set(qid, { createdAt: now, status: 'pending', loginToken: null });
    return json(req, res, 200, { ok: true, qid: qid, img: '/qr/' + qid + '.png', ttl: QR_TTL / 1000 });
  }
  if (p === '/api/auth/confirm' && req.method === 'POST') {
    const session = sessionOf(req);
    if (!session || !isAdminRole(session.role)) {
      return json(req, res, 403, { ok: false, error: '请先在手机上登录管理员账号' });
    }
    try {
      const body = await readBody(req);
      const qid = String(body.qid || '');
      const s = qrState.get(qid);
      if (!s || Date.now() - s.createdAt > QR_TTL) {
        return json(req, res, 400, { ok: false, error: '二维码已过期，请回到电脑端刷新' });
      }
      s.status = 'confirmed';
      s.loginToken = crypto.randomBytes(16).toString('hex');
      s.user = session.user;
      s.role = session.role;
      return json(req, res, 200, { ok: true });
    } catch (e) {
      return json(req, res, 400, { ok: false, error: '参数错误' });
    }
  }
  if (p === '/api/auth/poll') {
    const qid = u.searchParams.get('qid') || '';
    const s = qrState.get(qid);
    if (!s) return json(req, res, 200, { status: 'expired' });
    if (Date.now() - s.createdAt > QR_TTL) {
      qrState.delete(qid);
      return json(req, res, 200, { status: 'expired' });
    }
    if (s.status === 'confirmed' && s.loginToken) {
      return json(req, res, 200, { status: 'confirmed', loginToken: s.loginToken });
    }
    return json(req, res, 200, { status: 'pending' });
  }
  if (p === '/api/auth/redeem' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const qid = String(body.qid || '');
      const s = qrState.get(qid);
      if (!s || s.status !== 'confirmed' || !s.loginToken || s.loginToken !== String(body.loginToken || '')) {
        return json(req, res, 400, { ok: false, error: '登录凭据无效或已使用' });
      }
      qrState.delete(qid);
      const account = store.findUser(s.user);
      if (!account || account.status !== 'ACTIVE' || account.role !== s.role) {
        return json(req, res, 403, { ok: false, error: '扫码账号已失效，请重新登录确认' });
      }
      createSession(res, account, portalOf(req));
      return json(req, res, 200, { ok: true, role: account.role });
    } catch (e) {
      return json(req, res, 400, { ok: false, error: '参数错误' });
    }
  }
  if (p === '/api/auth/me') {
    const s = sessionOf(req);
    if (s) return json(req, res, 200, { ok: true, role: s.role, user: s.user });
    return json(req, res, 200, { ok: false });
  }

  /* 县区经理注册申请：登录页无需登录即可提交，直接落库，避免整份 store 同步被过滤导致管理员看不到 */
  if (p === '/api/register' && req.method === 'POST') {
    try {
      if (registerBlocked(req)) {
        return json(req, res, 429, { ok: false, error: '注册提交过于频繁，请 1 小时后再试' });
      }
      noteRegisterAttempt(req);
      const body = await readBody(req);
      const name = String(body.name || '').trim().slice(0, 20);
      const username = String(body.username || '').trim().slice(0, 32);
      const phone = String(body.phone || '').trim();
      const pwd = String(body.password || '');
      const county = String(body.county || '').trim().slice(0, 20);
      const team = String(body.team || '新团队').trim().slice(0, 20);
      if (!name) return json(req, res, 400, { ok: false, error: '请填写姓名' });
      if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
        return json(req, res, 400, { ok: false, error: '登录账号需为 3-32 位字母、数字、点、横线或下划线' });
      }
      if (!/^1[3-9]\d{9}$/.test(phone)) return json(req, res, 400, { ok: false, error: '手机号格式不正确' });
      const problem = passwordProblem(pwd, username);
      if (problem) return json(req, res, 400, { ok: false, error: problem });
      /* 县域必须是管理员启用的承德市县区（停用的不允许新注册） */
      const validCounty = store.bootstrap(false).counties.some(c => {
        if (typeof c === 'string') return c === county;
        return c && c.name === county && c.status !== 'INACTIVE';
      });
      if (!county) return json(req, res, 400, { ok: false, error: '请选择所属县域' });
      if (!validCounty) return json(req, res, 400, { ok: false, error: '所选县域不可用，请重新选择' });
      const ip = String(req.socket && req.socket.remoteAddress || '').replace(/^::ffff:/, '');
      const rec = store.createRegistration({
        id: body.id, username: username, name: name, phone: phone, password: pwd, county: county, team: team
      }, ip);
      store.addAudit('guest', '提交县区经理注册申请', name, req, null, {
        registrationId: rec.id, username: rec.username, phone: rec.phone, county: rec.county, status: rec.status
      });
      return json(req, res, 200, {
        ok: true, id: rec.id, registration: rec, version: store.getVersion()
      });
    } catch (e) {
      return json(req, res, e.status || 400, {
        ok: false, duplicate: e.code === 'DUPLICATE',
        error: String(e.message || e)
      });
    }
  }

  if (p === '/api/license-files' && req.method === 'POST') {
    const session = requireRoles(req, res, ['salesman']);
    if (!session) return;
    try { return await handleLicenseFileUpload(req, res, session); }
    catch (e) { return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) }); }
  }
  let licenseFileMatch = p.match(/^\/api\/license-files\/([^/]+)$/);
  if (licenseFileMatch && (req.method === 'GET' || req.method === 'HEAD')) {
    const session = sessionOf(req);
    if (!session) return json(req, res, 401, { ok: false, error: '请先登录' });
    const meta = readLicenseFileMeta(decodeURIComponent(licenseFileMatch[1]));
    if (!meta || !canAccessLicenseFile(session, meta)) {
      return json(req, res, 404, { ok: false, error: '文件不存在或无权访问' });
    }
    if (req.method === 'GET') {
      store.addAudit(session.user, '查看资质文件', meta.id, req, null, {
        customerId: meta.customerId || '', category: meta.category || ''
      });
    }
    return streamLicenseFile(req, res, meta);
  }
  let taskActionMatch = p.match(/^\/api\/tasks\/([^/]+)\/report$/);
  if (taskActionMatch && req.method === 'POST') {
    const session = requireRoles(req, res, ['salesman']);
    if (!session) return;
    try { return await handleTaskReport(req, res, session, decodeURIComponent(taskActionMatch[1])); }
    catch (e) { return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) }); }
  }
  taskActionMatch = p.match(/^\/api\/tasks\/([^/]+)\/review$/);
  if (taskActionMatch && req.method === 'POST') {
    const session = requireRoles(req, res, ['super_admin', 'county_admin', 'operator']);
    if (!session) return;
    try {
      const body = await readBody(req);
      const task = store.reviewTask(
        decodeURIComponent(taskActionMatch[1]),
        String(body.status || ''),
        String(body.note || ''),
        session.user,
        req
      );
      return json(req, res, 200, { ok: true, task: task, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  const taskFileMatch = p.match(/^\/api\/task-files\/([^/]+)$/);
  if (taskFileMatch && (req.method === 'GET' || req.method === 'HEAD')) {
    const session = sessionOf(req);
    if (!session) return json(req, res, 401, { ok: false, error: '请先登录' });
    const meta = readTaskFileMeta(decodeURIComponent(taskFileMatch[1]));
    if (!meta || !canAccessTaskFile(session, meta)) {
      return json(req, res, 404, { ok: false, error: '照片不存在或无权访问' });
    }
    if (req.method === 'GET') {
      store.addAudit(session.user, '查看拜访现场照片', meta.id, req, null, {
        taskId: meta.taskId || '', county: meta.county || ''
      });
    }
    return streamTaskFile(req, res, meta);
  }
  if (p === '/api/customer-registrations' && req.method === 'POST') {
    const session = requireRoles(req, res, ['salesman']);
    if (!session) return;
    try {
      const body = await readBody(req);
      const type = String(body.customerType || '').toUpperCase();
      const template = store.qualificationTemplate(type);
      const definitions = new Map(template.documents.map(doc => [doc.category, doc]));
      const supplied = Array.isArray(body.documents) ? body.documents : [];
      const documents = supplied.map(item => {
        const meta = readLicenseFileMeta(String(item && item.id || ''));
        const definition = meta && definitions.get(meta.category);
        if (!meta || !definition || meta.owner !== session.user || meta.customerType !== template.type) {
          throw Object.assign(new Error('资质文件已失效或不属于当前提交人，请重新上传'), { status: 400 });
        }
        return {
          id: meta.id, category: meta.category, label: definition.label, required: !!definition.required,
          fileName: meta.fileName, mimeType: meta.mimeType, size: meta.size, uploadedAt: meta.uploadedAt
        };
      });
      const result = store.createCustomerRegistration(Object.assign({}, body, { documents: documents }), session.user, req);
      documents.forEach(doc => {
        const meta = readLicenseFileMeta(doc.id);
        if (meta) {
          meta.customerId = result.customerId;
          meta.licenseId = result.licenseId;
          meta.owner = session.user;
          writeLicenseFileMeta(doc.id, meta);
        }
      });
      const snapshot = store.bootstrap(false);
      return json(req, res, 201, {
        ok: true,
        customerId: result.customerId,
        accountId: result.accountId,
        licenseId: result.licenseId,
        customer: snapshot.customers.find(item => item.id === result.customerId),
        account: snapshot.customerAccounts.find(item => item.id === result.accountId),
        license: snapshot.licenses.find(item => item.id === result.licenseId),
        version: result.version
      });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  let roleMatch = p.match(/^\/api\/roles\/([^/]+)$/);
  if (roleMatch && req.method === 'POST') {
    const session = requireRoles(req, res, ['super_admin']);
    if (!session) return;
    try {
      const body = await readBody(req);
      const role = store.updateRoleDefinition(decodeURIComponent(roleMatch[1]), body, session.user, req);
      return json(req, res, 200, {
        ok: true, role: role, roles: store.roleDefinitions(),
        permissionCatalog: store.ROLE_PERMISSION_CATALOG, version: store.getVersion()
      });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  if (p === '/api/products/bulk-import' && req.method === 'POST') {
    const session = requirePermission(req, res, 'products.manage');
    if (!session) return;
    try {
      const body = await readBody(req);
      const products = store.bulkImportProducts(body.rows, session.user, req);
      return json(req, res, 201, {
        ok: true, count: products.length, products: products, version: store.getVersion()
      });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }

  /* ---------------- 服务端业务事务动作 ---------------- */
  if (p === '/api/orders' && req.method === 'POST') {
    const session = requireRoles(req, res, ['salesman']);
    if (!session) return;
    try {
      const body = await readBody(req);
      const orderId = store.createOrder(session.user, body, req);
      const order = store.bootstrap(false).orders.find(x => x.id === orderId);
      return json(req, res, 201, { ok: true, orderId: orderId, order: order, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  let match = p.match(/^\/api\/orders\/([^/]+)\/review$/);
  if (match && req.method === 'POST') {
    const session = requireRoles(req, res, ['super_admin', 'county_admin', 'operator']);
    if (!session) return;
    try {
      const body = await readBody(req);
      store.reviewOrder(decodeURIComponent(match[1]), String(body.status || ''), session.user, req);
      return json(req, res, 200, { ok: true, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  match = p.match(/^\/api\/orders\/([^/]+)\/pick$/);
  if (match && req.method === 'POST') {
    const session = requireRoles(req, res, ['super_admin', 'county_admin', 'operator']);
    if (!session) return;
    try {
      store.pickOrder(decodeURIComponent(match[1]), session.user, req);
      return json(req, res, 200, { ok: true, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  match = p.match(/^\/api\/orders\/([^/]+)\/ship$/);
  if (match && req.method === 'POST') {
    const session = requireRoles(req, res, ['super_admin', 'county_admin', 'operator']);
    if (!session) return;
    try {
      const body = await readBody(req);
      const shipmentId = store.shipOrder(decodeURIComponent(match[1]), body.carrier, body.trackingNo, session.user, req);
      return json(req, res, 201, { ok: true, shipmentId: shipmentId, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  match = p.match(/^\/api\/orders\/([^/]+)\/receive$/);
  if (match && req.method === 'POST') {
    const session = requireRoles(req, res, ['salesman']);
    if (!session) return;
    try {
      store.receiveOrder(decodeURIComponent(match[1]), session.user, req);
      return json(req, res, 200, { ok: true, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  if (p === '/api/payments' && req.method === 'POST') {
    const session = requireRoles(req, res, ['salesman']);
    if (!session) return;
    try {
      const body = await readBody(req);
      const created = store.createPayment(session.user, body);
      const payment = store.bootstrap(false).payments.find(x => x.id === created.id);
      let gateway = { configured: false };
      const gatewayUrl = String(process.env.PAYMENT_GATEWAY_URL || '').replace(/\/+$/, '');
      const gatewaySecret = process.env.PAYMENT_GATEWAY_SECRET || '';
      if (body.channel !== '账户支付' && (!gatewayUrl || !gatewaySecret) &&
          process.env.PAYMENT_DEMO_MODE !== '1') {
        return json(req, res, 503, { ok: false, error: '在线支付网关尚未配置，请联系管理员' });
      }
      if (gatewayUrl && gatewaySecret && !created.existing) {
        const requestBody = JSON.stringify({
          paymentNo: payment.paymentNo, amount: payment.amount, channel: payment.channel,
          subject: payment.subject,
          notifyUrl: String(process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '') +
            '/api/payments/callback/' + encodeURIComponent(payment.provider)
        });
        const ts = String(Date.now());
        const sig = crypto.createHmac('sha256', gatewaySecret).update(ts + '.' + requestBody).digest('hex');
        const gr = await fetch(gatewayUrl + '/payments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Pay-Timestamp': ts, 'X-Pay-Signature': sig },
          body: requestBody
        });
        const gj = await gr.json();
        if (!gr.ok || !gj.ok) throw Object.assign(new Error(gj.error || '支付网关创建支付失败'), { status: 502 });
        gateway = { configured: true, payUrl: gj.payUrl || '', providerOrderNo: gj.providerOrderNo || '' };
      }
      return json(req, res, 201, {
        ok: true, paymentId: created.id, payment: payment, gateway: gateway,
        existing: created.existing, version: store.getVersion()
      });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  match = p.match(/^\/api\/payments\/([^/]+)\/confirm$/);
  if (match && req.method === 'POST') {
    const session = requirePermission(req, res, 'payments.confirm');
    if (!session) return;
    try {
      const body = await readBody(req);
      const pending = store.db.prepare('SELECT * FROM payments WHERE id=?').get(decodeURIComponent(match[1]));
      if (!pending || pending.channel !== '账户支付') {
        return json(req, res, 409, { ok: false, error: '在线支付只能由已验签的渠道回调确认' });
      }
      const payment = store.confirmPayment(pending.id, session.user, req, body.providerTradeNo, 'admin');
      return json(req, res, 200, { ok: true, payment: payment, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  match = p.match(/^\/api\/payments\/([^/]+)\/reject$/);
  if (match && req.method === 'POST') {
    const session = requirePermission(req, res, 'payments.confirm');
    if (!session) return;
    try {
      store.rejectPayment(decodeURIComponent(match[1]), session.user, req);
      return json(req, res, 200, { ok: true, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  match = p.match(/^\/api\/payments\/callback\/([^/]+)$/);
  if (match && req.method === 'POST') {
    const provider = decodeURIComponent(match[1]);
    const secret = process.env.PAYMENT_CALLBACK_SECRET || '';
    if (!secret) return json(req, res, 503, { ok: false, error: '未配置 PAYMENT_CALLBACK_SECRET' });
    try {
      const body = await readBody(req);
      const timestamp = String(req.headers['x-pay-timestamp'] || '');
      const signature = String(req.headers['x-pay-signature'] || '');
      const expected = crypto.createHmac('sha256', secret).update(timestamp + '.' + JSON.stringify(body)).digest('hex');
      if (!timestamp || Math.abs(Date.now() - Number(timestamp)) > 5 * 60 * 1000 ||
          !safeEqual(signature, expected)) {
        return json(req, res, 401, { ok: false, error: '支付回调签名无效或已过期' });
      }
      const payment = store.db.prepare('SELECT * FROM payments WHERE payment_no=?').get(String(body.paymentNo || ''));
      if (!payment) return json(req, res, 404, { ok: false, error: '支付单不存在' });
      if (body.amount != null && Math.abs(Number(body.amount) - payment.amount) > 0.01) {
        return json(req, res, 400, { ok: false, error: '回调金额与支付单不一致' });
      }
      if (body.status === 'SUCCESS') {
        store.confirmPayment(payment.id, provider, req, String(body.providerTradeNo || ''), 'callback');
      }
      return json(req, res, 200, { ok: true, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  if (p === '/api/refunds' && req.method === 'POST') {
    const session = requireRoles(req, res, ['super_admin', 'finance']);
    if (!session) return;
    try {
      const body = await readBody(req);
      const refundId = store.createRefund(body.paymentId, body.amount, body.reason, session.user, req);
      return json(req, res, 201, { ok: true, refundId: refundId, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  if (p === '/api/reconciliation' && req.method === 'GET') {
    const session = requireRoles(req, res, ['super_admin', 'finance']);
    if (!session) return;
    return json(req, res, 200, { ok: true, reconciliation: store.reconcile() });
  }
  if (p === '/api/admin/backup' && req.method === 'POST') {
    const session = requireRoles(req, res, ['super_admin']);
    if (!session) return;
    try {
      const target = await store.backupNow('manual');
      return json(req, res, 200, {
        ok: true,
        backup: path.basename(target),
        createdAt: new Date().toISOString()
      });
    } catch (e) {
      return json(req, res, 500, { ok: false, error: String(e.message || e) });
    }
  }
  if (p === '/api/admin/clean-demo-data' && req.method === 'POST') {
    const session = requireRoles(req, res, ['super_admin']);
    if (!session) return;
    try {
      const body = await readBody(req);
      const apply = body.mode === 'apply';
      const allBusiness = body.scope === 'all-business';
      const expectedConfirmation = allBusiness
        ? 'RESET_ALL_DEMO_BUSINESS_V1_0_0'
        : 'CLEAN_DEMO_DATA_V1_0_0';
      if (apply && body.confirmation !== expectedConfirmation) {
        return json(req, res, 400, {
          ok: false,
          error: '执行清理需要确认口令 ' + expectedConfirmation
        });
      }
      let backup = null;
      if (apply) {
        const target = await store.backupNow(allBusiness ? 'pre-launch-reset' : 'pre-clean-demo');
        backup = path.basename(target);
      }
      const report = allBusiness
        ? store.cleanAllBusinessData(session.user, req, apply)
        : store.cleanDemoData(session.user, req, apply);
      return json(req, res, 200, Object.assign({ ok: true, backup }, report));
    } catch (e) {
      return json(req, res, e.status || 500, { ok: false, error: String(e.message || e) });
    }
  }
  if (p === '/api/points/redeem' && req.method === 'POST') {
    const session = requireRoles(req, res, ['salesman']);
    if (!session) return;
    try {
      const body = await readBody(req);
      const redeemed = store.redeemGift(session.user, body.giftId, body.accountId, req);
      return json(req, res, 201, Object.assign({ ok: true, redemptionId: redeemed.id, version: store.getVersion() }, redeemed));
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  match = p.match(/^\/api\/redemptions\/([^/]+)$/);
  if (match && req.method === 'POST') {
    const session = requireRoles(req, res, ['super_admin', 'county_admin', 'operator']);
    if (!session) return;
    try {
      const body = await readBody(req);
      store.updateRedemption(decodeURIComponent(match[1]), String(body.status || ''), body.trackingNo, session.user, req);
      return json(req, res, 200, { ok: true, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  match = p.match(/^\/api\/redemptions\/([^/]+)\/cancel$/);
  if (match && req.method === 'POST') {
    const session = requireRoles(req, res, ['super_admin', 'finance']);
    if (!session) return;
    try {
      store.cancelRedemption(decodeURIComponent(match[1]), session.user, req);
      return json(req, res, 200, { ok: true, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  match = p.match(/^\/api\/registrations\/([^/]+)\/review$/);
  if (match && req.method === 'POST') {
    const session = requirePermission(req, res, 'registrations.review');
    if (!session) return;
    try {
      const body = await readBody(req);
      store.reviewRegistration(decodeURIComponent(match[1]), String(body.status || ''), body.note, session.user, req);
      return json(req, res, 200, { ok: true, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  if (p === '/api/carts' && req.method === 'POST') {
    const session = requireRoles(req, res, ['salesman']);
    if (!session) return;
    try {
      const body = await readBody(req);
      store.setCart(session.user, Array.isArray(body.items) ? body.items : [], body.cartOwner);
      return json(req, res, 200, { ok: true, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  if (p === '/api/settings' && req.method === 'POST') {
    const session = requireRoles(req, res);
    if (!session) return;
    try {
      const body = await readBody(req);
      store.setSettings(session.user, body.settings || {});
      return json(req, res, 200, { ok: true, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  match = p.match(/^\/api\/notifications\/([^/]+)\/read$/);
  if (match && req.method === 'POST') {
    const session = requireRoles(req, res);
    if (!session) return;
    try {
      store.markNotificationRead(session.user, decodeURIComponent(match[1]));
      return json(req, res, 200, { ok: true, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  match = p.match(/^\/api\/reminders\/([^/]+)\/send$/);
  if (match && req.method === 'POST') {
    const session = requireRoles(req, res, ['super_admin', 'county_admin', 'operator']);
    if (!session) return;
    try {
      const reach = store.sendReminder(decodeURIComponent(match[1]), session.user, req);
      return json(req, res, 200, { ok: true, reach: reach, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  match = p.match(/^\/api\/entities\/([A-Za-z]+)$/);
  if (match && req.method === 'POST') {
    const session = requireRoles(req, res);
    if (!session) return;
    try {
      const body = await readBody(req);
      const entityId = store.createEntity(match[1], body, session.user, session.role, req);
      return json(req, res, 201, { ok: true, id: entityId, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  match = p.match(/^\/api\/entities\/([A-Za-z]+)\/([^/]+)$/);
  if (match && req.method === 'PATCH') {
    const session = requireRoles(req, res);
    if (!session) return;
    try {
      const body = await readBody(req);
      store.updateEntity(match[1], decodeURIComponent(match[2]), body, session.user, session.role, req);
      if (match[1] === 'users') invalidateUserSessions(decodeURIComponent(match[2]));
      return json(req, res, 200, { ok: true, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }
  if (match && req.method === 'DELETE') {
    const session = requireRoles(req, res);
    if (!session) return;
    try {
      store.removeEntity(match[1], decodeURIComponent(match[2]), session.user, session.role, req);
      return json(req, res, 200, { ok: true, version: store.getVersion() });
    } catch (e) {
      return json(req, res, e.status || 400, { ok: false, error: String(e.message || e) });
    }
  }

  if (p === '/api/ready') {
    const ready = readinessStatus();
    return json(req, res, ready.ok ? 200 : 503, Object.assign({
      appVersion: APP_VERSION,
      build: BUILD
    }, ready));
  }
  if (p === '/api/health') {
    const s = readState();
    const ready = readinessStatus();
    return json(req, res, ready.ok ? 200 : 503, {
      ok: ready.ok, appVersion: APP_VERSION, revision: s.version, updatedAt: s.updatedAt, hasData: !!s.data,
      tokenProtected: REQUIRE_DEPLOY_TOKEN && !!TOKEN,
      tokenRequired: REQUIRE_DEPLOY_TOKEN && !!TOKEN,
      pollMs: POLL_MS, gzip: !NO_GZIP,
      build: BUILD, images: Object.keys(readImages()).length,
      storage: 'sqlite', database: path.basename(store.DB_FILE),
      readiness: ready.checks,
      backup: ready.backup
    });
  }
  if (p === '/api/version') {
    const s = readState();
    return json(req, res, 200, { version: s.version, updatedAt: s.updatedAt, appVersion: APP_VERSION });
  }
  if (p === '/api/state' && req.method === 'GET') {
    const s = readState();
    const who = userOf(req);
    return json(req, res, 200, {
      version: s.version, updatedAt: s.updatedAt, user: who, data: forUser(s.data, who)
    });
  }
  if (p === '/api/state' && req.method === 'PUT') {
    return json(req, res, 410, {
      ok: false,
      error: '整份状态写入已停用，请使用订单、支付、库存等业务动作接口'
    });
  }
  if (p === '/api/images' && req.method === 'GET') {
    return json(req, res, 200, { images: readImages() });
  }
  if (p.indexOf('/uploads/') === 0) {
    const name = path.basename(p);
    if (!/^[A-Za-z0-9_.-]+$/.test(name)) { res.writeHead(404); return res.end('404'); }
    const file = path.join(UPLOAD_DIR, name);
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end('404'); }
    const stat = fs.statSync(file);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Length': stat.size
    });
    return fs.createReadStream(file).pipe(res);
  }
  if (p === '/api/upload' && req.method === 'POST') {
    const session = sessionOf(req);
    if (!session || ['super_admin', 'operator'].indexOf(session.role) < 0) {
      return json(req, res, 403, { ok: false, error: '仅管理员可上传产品图片' });
    }
    try { return await handleUpload(req, res); }
    catch (e) { return json(req, res, 400, { ok: false, error: String(e.message || e) }); }
  }
  if (p === '/cloud-adapter.js' || p === '/image-layer.js') {
    const f = p === '/cloud-adapter.js' ? ADAPTER : IMAGE_LAYER;
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end('missing ' + p); }
    return send(req, res, 200, fs.readFileSync(f), { type: MIME['.js'], cache: 'no-store' });
  }
  if (p === '/auth-layer.js') {
    if (!fs.existsSync(AUTH_LAYER)) { res.writeHead(404); return res.end('missing auth-layer.js'); }
    return send(req, res, 200, fs.readFileSync(AUTH_LAYER), { type: MIME['.js'], cache: 'no-store' });
  }
  if (p === '/scan.html') {
    if (!fs.existsSync(SCAN_PAGE)) { res.writeHead(404); return res.end('missing scan.html'); }
    return send(req, res, 200, fs.readFileSync(SCAN_PAGE), { type: MIME['.html'], cache: 'no-store' });
  }
  if (p.indexOf('/qr/') === 0) {
    const name = path.basename(p);
    if (!/^q\d+\.png$/.test(name)) { res.writeHead(404); return res.end('404'); }
    const f = path.join(QR_DIR, name);
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end('404'); }
    const st = fs.statSync(f);
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=3600',
      'Content-Length': st.size
    });
    return fs.createReadStream(f).pipe(res);
  }
  if (p === '/upload.html') {
    if (!fs.existsSync(UPLOAD_PAGE)) { res.writeHead(404); return res.end('upload page missing'); }
    return send(req, res, 200, fs.readFileSync(UPLOAD_PAGE, 'utf8'), { type: MIME['.html'], cache: 'no-store' });
  }
  if (p === '/check.html') {
    if (!fs.existsSync(CHECK_PAGE)) { res.writeHead(404); return res.end('check page missing'); }
    return send(req, res, 200, fs.readFileSync(CHECK_PAGE, 'utf8'), { type: MIME['.html'], cache: 'no-store' });
  }
  if (p === '/download.html') {
    if (!fs.existsSync(DOWNLOAD_PAGE)) { res.writeHead(404); return res.end('download page missing'); }
    return send(req, res, 200, fs.readFileSync(DOWNLOAD_PAGE, 'utf8'), { type: MIME['.html'], cache: 'no-store' });
  }
  if (p === '/apk/latest') {
    const f = latestApk();
    if (!f) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('还没有上传 APK'); }
    return streamApk(req, res, f, true);
  }
  if (p.indexOf('/apk/') === 0) {
    const name = path.basename(p);
    if (!/^[A-Za-z0-9._-]+\.apk$/.test(name)) { res.writeHead(404); return res.end('404'); }
    const f = path.join(DOWNLOAD_DIR, name);
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end('404'); }
    return streamApk(req, res, f, false);
  }
  if (p === '/salesman/' || p === '/admin-pc/' || p === '/admin-mobile/') {
    return serveFile(req, res, p + 'index.html');
  }
  return serveFile(req, res, p === '/' ? '/index.html' : p);
};

const server = http.createServer((req, res) => {
  const requestId = crypto.randomBytes(8).toString('hex');
  res.setHeader('X-Request-Id', requestId);
  Promise.resolve(handler(req, res)).catch(e => {
    console.error('[request error]', requestId, req.method, req.url, e && e.stack || e);
    if (!res.headersSent) {
      json(req, res, 500, { ok: false, error: '服务器内部错误', requestId: requestId });
    } else {
      try { res.end(); } catch (ignored) {}
    }
  });
});
server.requestTimeout = 30 * 1000;
server.headersTimeout = 15 * 1000;
server.keepAliveTimeout = 65 * 1000;
server.on('clientError', (error, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
});

server.listen(PORT, HOST, () => {
  console.log('===================================================');
  console.log(' Railway 共享服务已启动');
  console.log(' 本机访问   : http://127.0.0.1:' + PORT + '/');
  console.log(' 县区经理端   : http://127.0.0.1:' + PORT + '/salesman/index.html');
  console.log(' 管理端 PC  : http://127.0.0.1:' + PORT + '/admin-pc/index.html');
  console.log(' 图片上传   : http://127.0.0.1:' + PORT + '/upload.html');
  console.log(' 连接自检   : http://127.0.0.1:' + PORT + '/check.html');
  console.log(' 安卓下载   : http://127.0.0.1:' + PORT + '/download.html');
  console.log(' SQLite     : ' + store.DB_FILE);
  console.log(' 图片目录   : ' + UPLOAD_DIR + '（不写入 db.json）');
  console.log(' 轮询间隔   : ' + POLL_MS + ' ms   gzip: ' + (NO_GZIP ? '关闭' : '开启'));
  console.log(' 访问口令   : ' + (REQUIRE_DEPLOY_TOKEN && TOKEN ? '已启用' : '已关闭（直接使用账号密码登录）'));
  console.log('===================================================');
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('[shutdown] ' + signal + ' received');
  server.close(() => {
    try { store.db.pragma('wal_checkpoint(TRUNCATE)'); } catch (e) {}
    try { store.db.close(); } catch (e) {}
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 25000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
