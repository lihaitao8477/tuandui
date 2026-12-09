'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const { COUNTY_DEFS, CHENGDE_AREAS, REGIONS, regionForCounty, areasForRegion } = require('./regions');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, 'medical.sqlite');
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(path.dirname(DB_FILE), 'backups');
const SCHEMA_FILE = path.join(__dirname, 'schema.sql');
const LEGACY_FILE = process.env.LEGACY_FILE || path.join(__dirname, 'data', 'db.json');
const SEED_FILE = process.env.SEED_FILE || path.join(__dirname, 'data', 'seed.json');
const IMAGES_DB = process.env.IMAGES_DB || path.join(DATA_DIR, 'images.json');
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(DATA_DIR, 'uploads');
const LICENSE_FILE_DIR = process.env.LICENSE_FILE_DIR || path.join(DATA_DIR, 'license-files');
const TASK_FILE_DIR = process.env.TASK_FILE_DIR || path.join(DATA_DIR, 'task-files');
const MAX_BACKUPS = Math.max(3, Math.min(100, Number(process.env.MAX_BACKUPS || 20) || 20));
const SEED_ENABLED = process.env.SEED_DATA === '1' ||
  (process.env.NODE_ENV !== 'production' && process.env.SEED_DATA !== '0');

const QUALIFICATION_TEMPLATES = {
  PHARMACY: {
    label: '药店',
    primaryLabel: '药品经营许可证编号',
    documents: [
      { category: 'BUSINESS_LICENSE', label: '营业执照', required: true },
      { category: 'DRUG_LICENSE', label: '药品经营许可证', required: true },
      { category: 'ID_FRONT', label: '负责人身份证复印件（人像面）', required: true },
      { category: 'ID_BACK', label: '负责人身份证复印件（国徽面）', required: true },
      { category: 'RECEIVING_AUTHORIZATION', label: '收货委托书/提货授权书', required: true },
      { category: 'INVOICE_INFO', label: '开票资料', required: false }
    ]
  },
  CLINIC: {
    label: '诊所',
    primaryLabel: '医疗机构执业许可证编号',
    documents: [
      { category: 'MEDICAL_LICENSE', label: '医疗机构执业许可证或诊所备案证', required: true },
      { category: 'ID_FRONT', label: '负责人身份证复印件（人像面）', required: true },
      { category: 'ID_BACK', label: '负责人身份证复印件（国徽面）', required: true },
      { category: 'RECEIVING_AUTHORIZATION', label: '收货委托书/提货授权书', required: true }
    ]
  }
};
const PRODUCT_CATEGORIES = ['抗微生物药（抗生素）', '解热镇痛抗炎药', '心血管系统用药', '消化系统用药', '降血糖药（内分泌系统用药）', '营养补充药', '中成药'];
const ROLE_PERMISSION_CATALOG = [
  { key: 'registrations.review', name: '县区经理注册审核', description: '审核县区经理注册申请' },
  { key: 'products.manage', name: '药品管理', description: '新增、编辑、上下架药品和图片' },
  { key: 'promotions.manage', name: '活动政策管理', description: '配置和启停活动政策' },
  { key: 'paymentSubjects.manage', name: '收款主体配置', description: '配置微信、支付宝和账户收款信息' },
  { key: 'orders.view', name: '采购单查看', description: '查看采购单、药品明细和金额' },
  { key: 'payments.confirm', name: '账户支付确认', description: '确认到账、驳回支付和退款' },
  { key: 'pointsRules.manage', name: '积分规则管理', description: '配置积分发放和有效期规则' },
  { key: 'gifts.manage', name: '积分兑换商品管理', description: '上架、编辑和调整兑换商品' }
];
const DEFAULT_ROLE_DEFINITIONS = [
  { code: 'super_admin', key: 'ADMIN', name: '超级管理员', duties: '全量配置与审核', sensitive: '全部', permissions: ROLE_PERMISSION_CATALOG.map(item => item.key) },
  { code: 'county_admin', key: 'COUNTY_ADMIN', name: '县区管理员', duties: '本县区经理、客户、订单、排名', sensitive: '本县区数据', permissions: ['registrations.review', 'orders.view'] },
  { code: 'finance', key: 'FINANCE', name: '财务审核员', duties: '账户支付确认、回款核销、对账', sensitive: '资金确认', permissions: ['paymentSubjects.manage', 'orders.view', 'payments.confirm', 'pointsRules.manage'] },
  { code: 'operator', key: 'OPERATOR', name: '运营人员', duties: '药品图片/活动/会议/兑换商品', sensitive: '不可审核资金', permissions: ['products.manage', 'promotions.manage', 'orders.view', 'gifts.manage'] }
];

function roleDefinitions() {
  let stored = null;
  try {
    const row = db.prepare("SELECT value FROM metadata WHERE key='rolePermissions'").get();
    stored = row ? JSON.parse(row.value) : null;
  } catch (e) { stored = null; }
  return DEFAULT_ROLE_DEFINITIONS.map(defaults => {
    const saved = Array.isArray(stored) ? stored.find(item => item && item.code === defaults.code) : null;
    const permissions = defaults.code === 'super_admin'
      ? ROLE_PERMISSION_CATALOG.map(item => item.key)
      : (saved && Array.isArray(saved.permissions) ? saved.permissions : defaults.permissions)
        .filter(key => ROLE_PERMISSION_CATALOG.some(item => item.key === key));
    return {
      code: defaults.code, key: defaults.key,
      name: s(saved && saved.name, defaults.name).slice(0, 60),
      duties: s(saved && saved.duties, defaults.duties).slice(0, 300),
      sensitive: s(saved && saved.sensitive, defaults.sensitive).slice(0, 300),
      permissions: permissions
    };
  });
}

function hasRolePermission(role, permission) {
  if (role === 'super_admin') return true;
  const definition = roleDefinitions().find(item => item.code === role);
  return !!(definition && definition.permissions.includes(permission));
}

function updateRoleDefinition(code, body, actor, req) {
  const roles = roleDefinitions();
  const current = roles.find(item => item.code === code);
  if (!current) throw Object.assign(new Error('角色不存在'), { status: 404 });
  const allowed = ROLE_PERMISSION_CATALOG.map(item => item.key);
  const permissions = current.code === 'super_admin'
    ? allowed
    : (Array.isArray(body.permissions) ? body.permissions : current.permissions).filter((key, index, all) =>
      allowed.includes(key) && all.indexOf(key) === index);
  const next = {
    code: current.code,
    name: s(body.name, current.name).trim().slice(0, 60) || current.name,
    duties: s(body.duties, current.duties).trim().slice(0, 300),
    sensitive: s(body.sensitive, current.sensitive).trim().slice(0, 300),
    permissions: permissions
  };
  const idx = roles.findIndex(item => item.code === code);
  roles[idx] = next;
  db.prepare(`INSERT INTO metadata(key,value) VALUES('rolePermissions',?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(JSON.stringify(roles));
  addAudit(actor, '修改角色权限', current.key, req,
    { permissions: current.permissions, duties: current.duties, sensitive: current.sensitive },
    { permissions: next.permissions, duties: next.duties, sensitive: next.sensitive });
  bumpVersion();
  return next;
}

function normalizeProductCategory(value) {
  const text = s(value).trim();
  const aliases = {
    '抗微生物药': PRODUCT_CATEGORIES[0], '抗生素': PRODUCT_CATEGORIES[0], '抗菌药': PRODUCT_CATEGORIES[0],
    '解热镇痛': PRODUCT_CATEGORIES[1], '解热镇痛抗炎': PRODUCT_CATEGORIES[1],
    '心脑血管': PRODUCT_CATEGORIES[2], '心血管': PRODUCT_CATEGORIES[2], '输液': PRODUCT_CATEGORIES[2],
    '消化系统': PRODUCT_CATEGORIES[3], '慢病用药': PRODUCT_CATEGORIES[4],
    '降血糖药': PRODUCT_CATEGORIES[4], '内分泌系统用药': PRODUCT_CATEGORIES[4],
    '营养补充': PRODUCT_CATEGORIES[5], '中成药': PRODUCT_CATEGORIES[6]
  };
  if (PRODUCT_CATEGORIES.includes(text)) return text;
  if (aliases[text]) return aliases[text];
  if (/(?:胰岛素|格列|双胍|降糖)/.test(text)) return PRODUCT_CATEGORIES[4];
  if (/(?:维生素|钙片|营养|氨基酸)/.test(text)) return PRODUCT_CATEGORIES[5];
  if (/(?:心|血压|血脂|丹参|硝苯)/.test(text)) return PRODUCT_CATEGORIES[2];
  if (/(?:胃|肠|拉唑|消化)/.test(text)) return PRODUCT_CATEGORIES[3];
  if (/(?:痛|热|炎|布洛芬)/.test(text)) return PRODUCT_CATEGORIES[1];
  if (/(?:霉素|西林|头孢|沙星|抗微生物|抗菌)/.test(text)) return PRODUCT_CATEGORIES[0];
  return PRODUCT_CATEGORIES[6];
}

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(LICENSE_FILE_DIR, { recursive: true });
fs.mkdirSync(TASK_FILE_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const db = new Database(DB_FILE);
db.exec(fs.readFileSync(SCHEMA_FILE, 'utf8'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');
function ensureSchemaColumns() {
  const redemptionColumns = db.pragma('table_info(point_redemptions)').map(column => column.name);
  if (!redemptionColumns.includes('gift_id')) {
    db.exec("ALTER TABLE point_redemptions ADD COLUMN gift_id TEXT NOT NULL DEFAULT ''");
  }
}
ensureSchemaColumns();

const DEFAULT_WAREHOUSES = [
  { id: 'W1', name: '承德中心仓', address: '承德市双桥区物流园', manager: '刘仓管', phone: '138****8101', status: 'ACTIVE' },
  { id: 'W2', name: '承德双滦仓', address: '承德市双滦区医药产业园', manager: '王仓管', phone: '138****8102', status: 'ACTIVE' },
  { id: 'W3', name: '承德平泉仓', address: '承德市平泉市医药产业园', manager: '赵仓管', phone: '138****8103', status: 'ACTIVE' }
];
const COUNTY_MIGRATION = {
  历下区: '双桥区',
  市中区: '双滦区',
  槐荫区: '鹰手营子矿区',
  天桥区: '承德县',
  历城区: '兴隆县',
  长清区: '滦平县',
  章丘区: '隆化县',
  济阳区: '丰宁满族自治县',
  莱芜区: '宽城满族自治县',
  钢城区: '围场满族蒙古族自治县',
  平阴县: '平泉市',
  商河县: '双桥区'
};
const DEFAULT_SHIPPERS = [
  { id: 'S1', name: '顺丰医药', serviceType: '冷链/常温', contact: '顺丰客户经理', phone: '95338', status: 'ACTIVE' },
  { id: 'S2', name: '京东医药', serviceType: '常温配送', contact: '京东医药客户经理', phone: '950616', status: 'ACTIVE' },
  { id: 'S3', name: '海涛团队自有配送', serviceType: '区域配送', contact: '配送调度中心', phone: '400-800-1001', status: 'ACTIVE' },
  { id: 'S4', name: '华北冷链专线', serviceType: '冷链专线', contact: '冷链调度中心', phone: '400-800-1002', status: 'ACTIVE' }
];

function now() { return new Date().toISOString(); }
function today() { return new Date().toISOString().slice(0, 10); }
function id(prefix) {
  return String(prefix || 'ID') + Date.now().toString(36).toUpperCase() +
    crypto.randomBytes(3).toString('hex').toUpperCase();
}
function json(v, fallback) {
  if (v == null || v === '') return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch (e) { return fallback; }
}
function s(v, fallback) { return v == null ? (fallback == null ? '' : fallback) : String(v); }
function n(v, fallback) { const x = Number(v); return Number.isFinite(x) ? x : (fallback || 0); }
function i(v, fallback) { return Math.trunc(n(v, fallback)); }
function productLogistics(warehouseName, shipperName) {
  const warehouse = db.prepare("SELECT * FROM warehouses WHERE name=? AND status='ACTIVE'").get(s(warehouseName));
  const shipper = db.prepare("SELECT * FROM shippers WHERE name=? AND status='ACTIVE'").get(s(shipperName));
  if (!warehouse || !shipper) {
    throw Object.assign(new Error('请先在仓储与发货方管理中新增并启用仓储和发货方'), { status: 400 });
  }
  return {
    warehouse: warehouse.name,
    shipper: shipper.name,
    delivery: shipper.service_type || '常温'
  };
}

function qualificationType(value) {
  const type = s(value).toUpperCase();
  if (QUALIFICATION_TEMPLATES[type]) return type;
  return /(?:诊所|门诊|卫生室|卫生院|医疗中心)/.test(s(value)) ? 'CLINIC' : 'PHARMACY';
}
function qualificationTemplate(type) {
  const key = qualificationType(type);
  return { type: key, label: QUALIFICATION_TEMPLATES[key].label, primaryLabel: QUALIFICATION_TEMPLATES[key].primaryLabel, documents: QUALIFICATION_TEMPLATES[key].documents };
}
function customerExtra(body) {
  const extra = {};
  extra.customerType = qualificationType(body.customerType || body.name);
  if (body.legalRepresentative != null) extra.legalRepresentative = s(body.legalRepresentative).slice(0, 80);
  return extra;
}
function normalizeQualificationDocuments(body, customerType) {
  const template = qualificationTemplate(customerType);
  const categories = new Map(template.documents.map(doc => [doc.category, doc]));
  const seen = new Set();
  return (Array.isArray(body.documents) ? body.documents : []).map(doc => {
    const category = s(doc && doc.category);
    const definition = categories.get(category);
    if (!definition) return null;
    const fileId = s(doc.id);
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(fileId) || seen.has(category)) return null;
    seen.add(category);
    return {
      id: fileId,
      category: category,
      label: definition.label,
      required: !!definition.required,
      fileName: s(doc.fileName).replace(/[\r\n<>"]/g, '_').slice(0, 160),
      mimeType: s(doc.mimeType).slice(0, 80),
      size: Math.max(0, i(doc.size)),
      uploadedAt: s(doc.uploadedAt),
      url: '/api/license-files/' + encodeURIComponent(fileId)
    };
  }).filter(Boolean);
}
function licenseExtra(body) {
  const customerType = qualificationType(body.customerType || body.customerName);
  const documents = normalizeQualificationDocuments(body, customerType);
  return {
    customerType: customerType,
    legalRepresentative: s(body.legalRepresentative).slice(0, 80),
    documents: documents,
    documentsComplete: qualificationTemplate(customerType).documents
      .filter(doc => doc.required)
      .every(doc => documents.some(item => item.category === doc.category))
  };
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return 'scrypt$' + salt + '$' + hash;
}
function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const got = crypto.scryptSync(String(password), parts[1], 32);
    const want = Buffer.from(parts[2], 'hex');
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  } catch (e) { return false; }
}

function bumpVersion() {
  const row = db.prepare("SELECT value FROM metadata WHERE key='version'").get();
  const version = row ? i(row.value) + 1 : 1;
  db.prepare("INSERT INTO metadata(key,value) VALUES('version',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(String(version));
  db.prepare("INSERT INTO metadata(key,value) VALUES('updatedAt',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(now());
  return version;
}
function getVersion() {
  const row = db.prepare("SELECT value FROM metadata WHERE key='version'").get();
  return row ? i(row.value) : 0;
}
function getUpdatedAt() {
  const row = db.prepare("SELECT value FROM metadata WHERE key='updatedAt'").get();
  return row ? row.value : null;
}

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let read;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function directoryManifest(dir) {
  if (!fs.existsSync(dir)) return { files: 0, bytes: 0, entries: [] };
  let files = 0;
  let bytes = 0;
  const entries = [];
  const walk = current => {
    fs.readdirSync(current, { withFileTypes: true }).forEach(entry => {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        files++;
        const size = fs.statSync(full).size;
        bytes += size;
        entries.push({
          path: path.relative(dir, full).split(path.sep).join('/'),
          bytes: size,
          sha256: sha256File(full)
        });
      }
    });
  };
  walk(dir);
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return { files, bytes, entries };
}

function verifyDatabase(file) {
  const check = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const result = check.pragma('quick_check', { simple: true });
    if (result !== 'ok') throw new Error('SQLite quick_check 未通过：' + result);
    return true;
  } finally {
    check.close();
  }
}

async function backupNow(label) {
  const dir = BACKUP_DIR;
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const bundle = path.join(dir, 'backup-' + (label || 'manual') + '-' + stamp);
  fs.mkdirSync(bundle, { recursive: false });
  const target = path.join(bundle, 'medical.sqlite');
  try {
    await db.backup(target);
    verifyDatabase(target);
    if (fs.existsSync(IMAGES_DB)) fs.copyFileSync(IMAGES_DB, path.join(bundle, 'images.json'));
    if (fs.existsSync(UPLOAD_DIR)) {
      fs.cpSync(UPLOAD_DIR, path.join(bundle, 'uploads'), { recursive: true, force: false });
    }
    if (fs.existsSync(LICENSE_FILE_DIR)) {
      fs.cpSync(LICENSE_FILE_DIR, path.join(bundle, 'license-files'), { recursive: true, force: false });
    }
    if (fs.existsSync(TASK_FILE_DIR)) {
      fs.cpSync(TASK_FILE_DIR, path.join(bundle, 'task-files'), { recursive: true, force: false });
    }
    const manifest = {
      format: 'haotian-medical-backup-v1',
      label: String(label || 'manual'),
      createdAt: now(),
      appVersion: process.env.APP_VERSION || '1.0.0',
      database: {
        file: 'medical.sqlite',
        bytes: fs.statSync(target).size,
        sha256: sha256File(target),
        quickCheck: 'ok'
      },
      images: fs.existsSync(IMAGES_DB) ? {
        bytes: fs.statSync(IMAGES_DB).size,
        sha256: sha256File(IMAGES_DB)
      } : null,
      uploads: directoryManifest(UPLOAD_DIR),
      licenseFiles: directoryManifest(LICENSE_FILE_DIR),
      taskFiles: directoryManifest(TASK_FILE_DIR)
    };
    fs.writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

    const bundles = fs.readdirSync(dir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^backup-/.test(entry.name))
      .map(entry => {
        const full = path.join(dir, entry.name);
        return { full, time: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.time - a.time);
    while (bundles.length > MAX_BACKUPS) {
      const oldest = bundles.pop();
      try { fs.rmSync(oldest.full, { recursive: true, force: true }); } catch (e) {}
    }
    return bundle;
  } catch (error) {
    try { fs.rmSync(bundle, { recursive: true, force: true }); } catch (e) {}
    throw error;
  }
}

const stmt = {
  insertUser: db.prepare(`INSERT INTO users
    (username,role,name,phone,county,team,status,password_hash,avatar,created_at,updated_at,extra)
    VALUES (@username,@role,@name,@phone,@county,@team,@status,@password_hash,@avatar,@created_at,@updated_at,@extra)
    ON CONFLICT(username) DO UPDATE SET role=excluded.role,name=excluded.name,phone=excluded.phone,
      county=excluded.county,team=excluded.team,status=excluded.status,password_hash=excluded.password_hash,
      avatar=excluded.avatar,updated_at=excluded.updated_at,extra=excluded.extra`),
  insertRegistration: db.prepare(`INSERT INTO registrations
    (id,username,password_hash,name,phone,county,team,status,ip,owner,note,submitted_at,first_submitted_at,extra)
    VALUES (@id,@username,@password_hash,@name,@phone,@county,@team,@status,@ip,@owner,@note,@submitted_at,@first_submitted_at,@extra)`),
  insertCustomer: db.prepare(`INSERT OR REPLACE INTO customers
    (id,owner,name,county,contact,phone,level,license_status,credit,address,status,created_at,extra)
    VALUES (@id,@owner,@name,@county,@contact,@phone,@level,@license_status,@credit,@address,@status,@created_at,@extra)`),
  insertAccount: db.prepare(`INSERT OR REPLACE INTO customer_accounts
    (id,customer_id,owner,login,password_hash,account_no,status,points,total_earned,total_redeemed,total_reversed,county,created_at,extra)
    VALUES (@id,@customer_id,@owner,@login,@password_hash,@account_no,@status,@points,@total_earned,@total_redeemed,@total_reversed,@county,@created_at,@extra)`),
  insertLicense: db.prepare(`INSERT OR REPLACE INTO licenses
    (id,customer_id,owner,customer_name,type,no,expire,files,status,submitted_at,reviewed_at,note,extra)
    VALUES (@id,@customer_id,@owner,@customer_name,@type,@no,@expire,@files,@status,@submitted_at,@reviewed_at,@note,@extra)`),
  insertProduct: db.prepare(`INSERT OR REPLACE INTO products
    (id,code,name,spec,origin,maker,price,member_price,stock,stock_reserved,cat,rx,img,status,warehouse,shipper,delivery,created_at,updated_at,extra)
    VALUES (@id,@code,@name,@spec,@origin,@maker,@price,@member_price,@stock,@stock_reserved,@cat,@rx,@img,@status,@warehouse,@shipper,@delivery,@created_at,@updated_at,@extra)`),
  insertWarehouse: db.prepare(`INSERT OR REPLACE INTO warehouses
    (id,name,address,manager,phone,status,extra)
    VALUES (@id,@name,@address,@manager,@phone,@status,@extra)`),
  insertShipper: db.prepare(`INSERT OR REPLACE INTO shippers
    (id,name,service_type,contact,phone,status,extra)
    VALUES (@id,@name,@service_type,@contact,@phone,@status,@extra)`),
  insertPromotion: db.prepare(`INSERT OR REPLACE INTO promotions
    (id,title,type,rule,product_ids,priority,start_date,end_date,status,extra)
    VALUES (@id,@title,@type,@rule,@product_ids,@priority,@start_date,@end_date,@status,@extra)`),
  insertOrder: db.prepare(`INSERT INTO orders
    (id,order_no,customer_id,salesman,county,status,payment_status,total_amount,discount,payable,promotion,channel,note,created_at,reviewed_at,paid_at,stock_state,version,extra)
    VALUES (@id,@order_no,@customer_id,@salesman,@county,@status,@payment_status,@total_amount,@discount,@payable,@promotion,@channel,@note,@created_at,@reviewed_at,@paid_at,@stock_state,@version,@extra)`),
  insertOrderItem: db.prepare(`INSERT INTO order_items
    (order_id,product_id,name,spec,origin,img,price,qty,subtotal)
    VALUES (@order_id,@product_id,@name,@spec,@origin,@img,@price,@qty,@subtotal)`),
  insertPayment: db.prepare(`INSERT INTO payments
    (id,payment_no,order_id,order_no,channel,subject,amount,status,provider,provider_trade_no,paid_at,created_at,updated_at,extra)
    VALUES (@id,@payment_no,@order_id,@order_no,@channel,@subject,@amount,@status,@provider,@provider_trade_no,@paid_at,@created_at,@updated_at,@extra)`),
  insertPaymentSubject: db.prepare(`INSERT OR REPLACE INTO payment_subjects
    (id,channel,type,name,account,bank,priority,status,extra)
    VALUES (@id,@channel,@type,@name,@account,@bank,@priority,@status,@extra)`),
  insertReminder: db.prepare(`INSERT OR REPLACE INTO meeting_reminders
    (id,topic,title,time,content,scope,status,sent_at,reach,read_count,extra)
    VALUES (@id,@topic,@title,@time,@content,@scope,@status,@sent_at,@reach,@read_count,@extra)`),
  insertNotification: db.prepare(`INSERT OR REPLACE INTO notifications
    (id,user_id,title,content,type,read,created_at,extra)
    VALUES (@id,@user_id,@title,@content,@type,@read,@created_at,@extra)`),
  insertPointsRule: db.prepare(`INSERT OR REPLACE INTO points_rules
    (id,earn_rate,rounding,timing,expire_months,status,extra)
    VALUES (@id,@earn_rate,@rounding,@timing,@expire_months,@status,@extra)`),
  insertLedger: db.prepare(`INSERT INTO points_ledgers
    (id,account_id,type,points,balance_after,order_no,redemption_id,note,created_at)
    VALUES (@id,@account_id,@type,@points,@balance_after,@order_no,@redemption_id,@note,@created_at)`),
  insertGift: db.prepare(`INSERT OR REPLACE INTO gift_products
    (id,name,spec,points,stock,img,limit_count,status,extra)
    VALUES (@id,@name,@spec,@points,@stock,@img,@limit_count,@status,@extra)`),
  insertRedemption: db.prepare(`INSERT INTO point_redemptions
    (id,no,account_id,gift_id,customer_name,product_name,points,qty,status,operator,created_at,tracking_no,extra)
    VALUES (@id,@no,@account_id,@gift_id,@customer_name,@product_name,@points,@qty,@status,@operator,@created_at,@tracking_no,@extra)`),
  insertAudit: db.prepare(`INSERT INTO audit_logs
    (id,actor,action,target,at,ip,before_json,after_json)
    VALUES (@id,@actor,@action,@target,@at,@ip,@before_json,@after_json)`),
  insertTask: db.prepare(`INSERT OR REPLACE INTO tasks
    (id,title,type,owner,customer,date,status,note,extra)
    VALUES (@id,@title,@type,@owner,@customer,@date,@status,@note,@extra)`)
};

function addAudit(actor, action, target, req, before, after) {
  stmt.insertAudit.run({
    id: id('A'), actor: actor || 'system', action: action, target: target || '',
    at: now(), ip: req && req.socket && req.socket.remoteAddress || '',
    before_json: before == null ? null : JSON.stringify(before),
    after_json: after == null ? null : JSON.stringify(after)
  });
}

function notifyActiveSalesmen(title, content, type, scope) {
  let users = db.prepare("SELECT * FROM users WHERE role='salesman' AND status='ACTIVE'").all();
  if (scope && scope !== '全员') users = users.filter(u => u.county === scope);
  users.forEach(user => stmt.insertNotification.run({
    id: id('N'),
    user_id: user.username,
    title: title,
    content: content,
    type: type,
    read: 0,
    created_at: now(),
    extra: '{}'
  }));
  return users.length;
}

function ensureAdmin(password) {
  const current = findUser('admin');
  const forceRotate = process.env.ADMIN_PASSWORD_FORCE_ROTATE === '1';
  if (current && !forceRotate) return current;
  const nowValue = now();
  stmt.insertUser.run({
    username: 'admin', role: 'super_admin', name: '系统管理员', phone: '',
    county: '', team: '运营中心', status: 'ACTIVE',
    password_hash: hashPassword(password), avatar: '管',
    created_at: nowValue, updated_at: nowValue, extra: '{}'
  });
}

function ensureDefaultPointsRule() {
  const rows = db.prepare('SELECT * FROM points_rules ORDER BY id').all();
  if (!rows.length) {
    stmt.insertPointsRule.run({
      id: 'PR1', earn_rate: 1, rounding: 'DOWN', timing: 'PAID',
      expire_months: 0, status: 'ACTIVE', extra: '{}'
    });
    return true;
  }
  if (!rows.some(row => row.status === 'ACTIVE')) {
    db.prepare("UPDATE points_rules SET status='ACTIVE' WHERE id=?").run(rows[0].id);
    return true;
  }
  return false;
}

function findUser(username) {
  return db.prepare('SELECT * FROM users WHERE username=?').get(username) || null;
}
function verifyUser(username, password) {
  const user = findUser(username);
  return user && verifyPassword(password, user.password_hash) ? user : null;
}
function setUserPassword(username, password) {
  db.prepare('UPDATE users SET password_hash=?,updated_at=? WHERE username=?')
    .run(hashPassword(password), now(), username);
  bumpVersion();
}

function promotionExtra(body) {
  body = body || {};
  var extra = {};
  if (body.summary != null) extra.summary = s(body.summary).slice(0, 200);
  if (body.description != null) extra.description = s(body.description).slice(0, 4000);
  if (body.imageTemplate != null) extra.imageTemplate = s(body.imageTemplate, 'emerald').slice(0, 24);
  var image = String(body.image || '');
  if (/^(data:image\/|https?:\/\/|\/uploads\/)/.test(image)) extra.image = image.slice(0, 500000);
  return extra;
}

function taskExtra(body) {
  body = body || {};
  const extra = {};
  ['customerId', 'county', 'scheduledAt', 'assignedBy', 'assignedAt',
    'arrivedAt', 'submittedAt', 'submittedBy', 'reviewedAt', 'reviewer'].forEach(key => {
    if (body[key] != null) extra[key] = s(body[key]).slice(0, 80);
  });
  if (body.customerType != null) {
    extra.customerType = ['PHARMACY', 'CLINIC'].includes(String(body.customerType).toUpperCase())
      ? String(body.customerType).toUpperCase()
      : '';
  }
  if (body.report != null) extra.report = s(body.report).slice(0, 4000);
  if (body.reviewNote != null) extra.reviewNote = s(body.reviewNote).slice(0, 1000);
  if (Array.isArray(body.photos)) {
    extra.photos = body.photos.slice(0, 3).map(photo => ({
      id: s(photo && photo.id).slice(0, 80),
      url: /^\/api\/task-files\/[A-Za-z0-9_-]{8,80}\?inline=1$/.test(s(photo && photo.url))
        ? s(photo.url)
        : '',
      fileName: s(photo && photo.fileName).slice(0, 160),
      mimeType: s(photo && photo.mimeType).slice(0, 80),
      size: i(photo && photo.size),
      uploadedAt: s(photo && photo.uploadedAt).slice(0, 80)
    })).filter(photo => photo.id && photo.url);
  }
  return extra;
}

function taskView(row) {
  if (!row) return null;
  return Object.assign(json(row.extra, {}), {
    id: row.id, title: row.title, type: row.type, owner: row.owner,
    customer: row.customer, date: row.date, status: row.status, note: row.note
  });
}

function userExtra(body) {
  body = body || {};
  const extra = {};
  if (body.authorizedRegion != null) extra.authorizedRegion = '承德地区';
  if (Array.isArray(body.authorizedAreas)) {
    extra.authorizedAreas = body.authorizedAreas.map(item => s(item).slice(0, 80))
      .filter(item => CHENGDE_AREAS.includes(item)).slice(0, 100);
  }
  return extra;
}

function mappedCounty(value) {
  const county = String(value || '').trim();
  if (!county) return '';
  if (CHENGDE_AREAS.includes(county)) return county;
  return COUNTY_MIGRATION[county] || '双桥区';
}

function mappedTeam(value) {
  return String(value || '').replace(/济南/g, '承德');
}

function mappedWarehouse(value) {
  const name = String(value || '');
  if (name === '济南中心仓') return '承德双滦仓';
  if (name === '北京中心仓') return '承德平泉仓';
  return name.replace(/济南|北京/g, '承德');
}

function mappedAddress(value, county) {
  let address = String(value || '')
    .replace(/济南市|北京市/g, '承德市')
    .replace(/济南|北京/g, '承德')
    .replace(/经十路/g, '迎宾路');
  if (county && !CHENGDE_AREAS.includes(county)) address = address.replace(county, mappedCounty(county));
  return address;
}

function normalizeCountyDirectory() {
  const allowed = COUNTY_DEFS.map(item => item.name);
  const existing = db.prepare('SELECT name FROM counties ORDER BY sort_order,name').all().map(row => row.name);
  if (existing.length !== allowed.length || existing.some(name => !allowed.includes(name))) {
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM counties').run();
      COUNTY_DEFS.forEach(item => db.prepare('INSERT INTO counties(name,sort_order) VALUES(?,?)')
        .run(item.name, item.sort));
    });
    tx();
    return true;
  }
  return false;
}

function migrateChengdeRegion() {
  let changed = 0;
  const tx = db.transaction(() => {
    db.prepare('SELECT username,county,team,extra FROM users').all().forEach(row => {
      const county = mappedCounty(row.county);
      const team = mappedTeam(row.team);
      const extra = json(row.extra, {});
      let extraChanged = false;
      if (extra.authorizedRegion && extra.authorizedRegion !== '承德地区') {
        extra.authorizedRegion = '承德地区';
        extraChanged = true;
      }
      if (Array.isArray(extra.authorizedAreas)) {
        const areas = extra.authorizedAreas.map(mappedCounty).filter((name, index, all) =>
          CHENGDE_AREAS.includes(name) && all.indexOf(name) === index);
        if (JSON.stringify(areas) !== JSON.stringify(extra.authorizedAreas)) {
          extra.authorizedAreas = areas;
          extraChanged = true;
        }
      }
      if (county !== row.county || team !== row.team || extraChanged) {
        db.prepare('UPDATE users SET county=?,team=?,extra=?,updated_at=? WHERE username=?')
          .run(county, team, JSON.stringify(extra), now(), row.username);
        changed++;
      }
    });
    db.prepare('SELECT id,county,team FROM registrations').all().forEach(row => {
      const county = mappedCounty(row.county);
      const team = mappedTeam(row.team);
      if (county !== row.county || team !== row.team) {
        db.prepare('UPDATE registrations SET county=?,team=? WHERE id=?').run(county, team, row.id);
        changed++;
      }
    });
    db.prepare('SELECT id,county,address FROM customers').all().forEach(row => {
      const county = mappedCounty(row.county);
      const address = mappedAddress(row.address, row.county);
      if (county !== row.county || address !== row.address) {
        db.prepare('UPDATE customers SET county=?,address=? WHERE id=?').run(county, address, row.id);
        changed++;
      }
    });
    db.prepare('SELECT id,county FROM customer_accounts').all().forEach(row => {
      const county = mappedCounty(row.county);
      if (county !== row.county) {
        db.prepare('UPDATE customer_accounts SET county=? WHERE id=?').run(county, row.id);
        changed++;
      }
    });
    db.prepare('SELECT id,county FROM orders').all().forEach(row => {
      const county = mappedCounty(row.county);
      if (county !== row.county) {
        db.prepare('UPDATE orders SET county=? WHERE id=?').run(county, row.id);
        changed++;
      }
    });
    db.prepare("SELECT id,scope,title,content FROM meeting_reminders").all().forEach(row => {
      const scope = row.scope === '全员' ? row.scope : mappedCounty(row.scope);
      const title = String(row.title || '').replace(/济南/g, '承德');
      const content = String(row.content || '').replace(/济南/g, '承德');
      if (scope !== row.scope || title !== row.title || content !== row.content) {
        db.prepare('UPDATE meeting_reminders SET scope=?,title=?,content=? WHERE id=?')
          .run(scope, title, content, row.id);
        changed++;
      }
    });
    db.prepare('SELECT id,name,address FROM warehouses').all().forEach(row => {
      const name = mappedWarehouse(row.name);
      const address = row.id === 'W2'
        ? '承德市双滦区医药产业园'
        : row.id === 'W3'
          ? '承德市平泉市医药产业园'
          : mappedAddress(row.address);
      if (name !== row.name || address !== row.address) {
        db.prepare('UPDATE warehouses SET name=?,address=? WHERE id=?').run(name, address, row.id);
        changed++;
      }
    });
    db.prepare('SELECT id,warehouse FROM products').all().forEach(row => {
      const warehouse = mappedWarehouse(row.warehouse);
      if (warehouse !== row.warehouse) {
        db.prepare('UPDATE products SET warehouse=?,updated_at=? WHERE id=?')
          .run(warehouse, now(), row.id);
        changed++;
      }
    });
    db.prepare('SELECT id,name,account,bank FROM payment_subjects').all().forEach(row => {
      const name = String(row.name || '').replace(/济南/g, '承德');
      const account = String(row.account || '').replace(/jn/gi, 'cd');
      const bank = String(row.bank || '').replace(/济南/g, '承德');
      if (name !== row.name || account !== row.account || bank !== row.bank) {
        db.prepare('UPDATE payment_subjects SET name=?,account=?,bank=? WHERE id=?')
          .run(name, account, bank, row.id);
        changed++;
      }
    });
    db.prepare('SELECT username,settings_json FROM user_settings').all().forEach(row => {
      const settings = json(row.settings_json, {});
      let localChanged = false;
      if (settings.county) {
        const county = mappedCounty(settings.county);
        if (county !== settings.county) { settings.county = county; localChanged = true; }
      }
      if (settings.team) {
        const team = mappedTeam(settings.team);
        if (team !== settings.team) { settings.team = team; localChanged = true; }
      }
      if (localChanged) {
        db.prepare('UPDATE user_settings SET settings_json=? WHERE username=?')
          .run(JSON.stringify(settings), row.username);
        changed++;
      }
    });
  });
  tx();
  return changed;
}

function migrateBrandName() {
  let changed = 0;
  const legacyBrand = String.fromCharCode(0x8862, 0x4ec1);
  const legacyDelivery = legacyBrand + '自有配送';
  const newBrand = '海涛团队订货系统';
  const newDelivery = '海涛团队自有配送';
  const updates = [
    ['shippers', 'name'],
    ['payment_subjects', 'name'],
    ['payments', 'subject'],
    ['notifications', 'title'],
    ['notifications', 'content'],
    ['meeting_reminders', 'title'],
    ['meeting_reminders', 'content'],
    ['audit_logs', 'action'],
    ['audit_logs', 'target']
  ];
  const tx = db.transaction(() => {
    updates.forEach(([table, column]) => {
      const result = db.prepare(`UPDATE ${table} SET ${column}=
        REPLACE(REPLACE(REPLACE(${column},?,?),?,?),?,?)
        WHERE ${column} LIKE ?`).run(
          legacyDelivery, newDelivery,
          legacyBrand + '医药', newBrand,
          legacyBrand, '海涛团队',
          '%' + legacyBrand + '%'
        );
      changed += result.changes;
    });
  });
  tx();
  return changed;
}

function migrateProductCategories() {
  let changed = 0;
  const tx = db.transaction(() => {
    db.prepare('SELECT id,cat FROM products').all().forEach(row => {
      const cat = normalizeProductCategory(row.cat);
      if (cat !== row.cat) {
        db.prepare('UPDATE products SET cat=?,updated_at=? WHERE id=?').run(cat, now(), row.id);
        changed++;
      }
    });
  });
  tx();
  return changed;
}

function migrateRegistrationPhonesFromSeed() {
  if (!fs.existsSync(SEED_FILE)) return 0;
  let seed;
  try { seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8')); } catch (e) { return 0; }
  const contacts = new Map();
  (seed.registrations || []).forEach(item => {
    const phone = s(item.phone);
    if (/^1[3-9]\d{9}$/.test(phone)) {
      if (item.id) contacts.set('id:' + item.id, phone);
      if (item.username) contacts.set('user:' + item.username, phone);
    }
  });
  let changed = 0;
  const tx = db.transaction(() => {
    db.prepare('SELECT id,username,phone FROM registrations').all().forEach(row => {
      if (row.phone && row.phone.indexOf('*') < 0) return;
      const phone = contacts.get('id:' + row.id) || contacts.get('user:' + row.username);
      if (!phone) return;
      db.prepare('UPDATE registrations SET phone=? WHERE id=?').run(phone, row.id);
      changed++;
    });
    db.prepare("SELECT username,phone FROM users WHERE role='salesman'").all().forEach(row => {
      if (row.phone && row.phone.indexOf('*') < 0) return;
      const phone = contacts.get('user:' + row.username);
      if (!phone) return;
      db.prepare('UPDATE users SET phone=?,updated_at=? WHERE username=?').run(phone, now(), row.username);
      changed++;
    });
  });
  tx();
  return changed;
}

function migrateOrderWorkflowStatuses() {
  const result = db.prepare(`UPDATE orders
    SET status='REGISTERED',version=version+1
    WHERE status IN ('PENDING_REVIEW','APPROVED','PAID')`).run();
  if (result.changes) {
    console.log(`订单流程迁移：${result.changes} 张旧订单已转为待仓库配货`);
  }
  return result.changes > 0;
}

function backfillRedemptionGiftIds() {
  return db.prepare(`UPDATE point_redemptions
    SET gift_id=COALESCE((SELECT id FROM gift_products WHERE name=point_redemptions.product_name LIMIT 1),'')
    WHERE gift_id='' OR gift_id IS NULL`).run().changes;
}

function importObject(data) {
  if (!data || typeof data !== 'object') return;
  const tx = db.transaction(() => {
    (data.users || []).forEach(u => {
      const at = s(u.createdAt, now());
      const hasCredential = !!(u.passwordHash || u.password);
      const productionSeed = process.env.NODE_ENV === 'production' && !hasCredential;
      const authorizedRegion = u.authorizedRegion || regionForCounty(u.county);
      const authorizedAreas = u.authorizedAreas || areasForRegion(authorizedRegion);
      stmt.insertUser.run({
        username: s(u.username, id('U')), role: s(u.role, 'salesman'), name: s(u.name), phone: s(u.phone, u.username),
        county: s(u.county), team: s(u.team),
        status: productionSeed ? 'DISABLED' : s(u.status, 'ACTIVE'),
        password_hash: s(u.passwordHash || (u.password ? hashPassword(u.password) :
          hashPassword(productionSeed ? crypto.randomBytes(24).toString('hex') : '12345'))),
        avatar: s(u.avatar), created_at: at, updated_at: at,
        extra: JSON.stringify(userExtra({ authorizedRegion, authorizedAreas }))
      });
    });
    (data.registrations || []).forEach(r => {
      try {
        stmt.insertRegistration.run({
          id: s(r.id, id('R')), username: s(r.username, r.phone),
          password_hash: s(r.passwordHash || hashPassword(r.password || crypto.randomBytes(24).toString('hex'))),
          name: s(r.name), phone: s(r.phone, r.username), county: s(r.county), team: s(r.team),
          status: s(r.status, 'PENDING'), ip: s(r.ip), owner: s(r.owner, 'guest'), note: s(r.note),
          submitted_at: s(r.submittedAt, today()), first_submitted_at: r.firstSubmittedAt || null, extra: '{}'
        });
      } catch (e) {}
    });
    (data.customers || []).forEach(c => stmt.insertCustomer.run({
      id: s(c.id, id('C')), owner: s(c.owner), name: s(c.name), county: s(c.county),
      contact: s(c.contact), phone: s(c.phone), level: s(c.level), license_status: s(c.licenseStatus, 'PENDING'),
      credit: n(c.credit), address: s(c.address), status: s(c.status, 'ACTIVE'), created_at: s(c.createdAt, today()),
      extra: JSON.stringify(customerExtra(c))
    }));
    (data.customerAccounts || []).forEach(a => stmt.insertAccount.run({
      id: s(a.id, id('CA')), customer_id: s(a.customerId), owner: s(a.owner), login: s(a.login),
      password_hash: s(a.passwordHash || hashPassword(a.password || crypto.randomBytes(24).toString('hex'))),
      account_no: s(a.accountNo),
      status: s(a.status, 'PENDING'), points: i(a.points), total_earned: i(a.totalEarned),
      total_redeemed: i(a.totalRedeemed), total_reversed: i(a.totalReversed), county: s(a.county),
      created_at: s(a.createdAt, today()), extra: '{}'
    }));
    (data.licenses || []).forEach(l => stmt.insertLicense.run({
      id: s(l.id, id('L')), customer_id: s(l.customerId), owner: s(l.owner || (data.customers || []).find(c => c.id === l.customerId)?.owner),
      customer_name: s(l.customerName), type: s(l.type), no: s(l.no), expire: s(l.expire), files: i(l.files),
      status: s(l.status, 'PENDING'), submitted_at: s(l.submittedAt, today()), reviewed_at: l.reviewedAt || null,
      note: s(l.note), extra: JSON.stringify(licenseExtra(l))
    }));
    (data.products || []).forEach(p => {
      const created = s(p.createdAt, today());
      stmt.insertProduct.run({
        id: s(p.id, id('P')), code: s(p.code), name: s(p.name), spec: s(p.spec), origin: s(p.origin),
        maker: s(p.maker), price: n(p.price), member_price: n(p.memberPrice), stock: i(p.stock),
        stock_reserved: i(p.stockReserved), cat: normalizeProductCategory(p.cat), rx: p.rx ? 1 : 0, img: s(p.img),
        status: s(p.status, 'ACTIVE'), warehouse: s(p.warehouse), shipper: s(p.shipper),
        delivery: s(p.delivery), created_at: created, updated_at: created, extra: '{}'
      });
    });
    (data.warehouses || []).forEach(w => stmt.insertWarehouse.run({
      id: s(w.id, id('W')), name: s(w.name), address: s(w.address), manager: s(w.manager),
      phone: s(w.phone), status: s(w.status, 'ACTIVE'), extra: s(w.extraJson, '{}')
    }));
    (data.shippers || []).forEach(ship => stmt.insertShipper.run({
      id: s(ship.id, id('S')), name: s(ship.name), service_type: s(ship.serviceType),
      contact: s(ship.contact), phone: s(ship.phone), status: s(ship.status, 'ACTIVE'), extra: s(ship.extraJson, '{}')
    }));
    (data.promotions || []).forEach(p => stmt.insertPromotion.run({
      id: s(p.id, id('PM')), title: s(p.title), type: s(p.type), rule: s(p.rule),
      product_ids: JSON.stringify(p.productIds || []), priority: i(p.priority, 99),
      start_date: p.start || null, end_date: p.end || null, status: s(p.status, 'DRAFT'),
      extra: JSON.stringify(promotionExtra(p))
    }));
    (data.orders || []).forEach(o => {
      try {
        stmt.insertOrder.run({
          id: s(o.id, id('O')), order_no: s(o.orderNo, id('CG')), customer_id: s(o.customerId),
          salesman: s(o.salesman), county: s(o.county), status: s(o.status, 'PENDING_REVIEW'),
          payment_status: s(o.paymentStatus, 'PENDING'), total_amount: n(o.totalAmount), discount: n(o.discount),
          payable: n(o.payable), promotion: s(o.promotion, '无'), channel: s(o.channel), note: s(o.note),
          created_at: s(o.createdAt, today()), reviewed_at: o.reviewedAt || null, paid_at: o.paidAt || null,
          stock_state: s(o.stockState, 'LEGACY'), version: i(o.version, 1), extra: JSON.stringify({ salesmanName: o.salesmanName || '' })
        });
        (o.items || []).forEach(it => stmt.insertOrderItem.run({
          order_id: s(o.id), product_id: s(it.productId), name: s(it.name), spec: s(it.spec),
          origin: s(it.origin), img: s(it.img), price: n(it.price), qty: i(it.qty), subtotal: n(it.subtotal)
        }));
      } catch (e) {}
    });
    (data.payments || []).forEach(p => {
      const o = (data.orders || []).find(x => x.orderNo === p.orderNo);
      if (!o) return;
      try {
        stmt.insertPayment.run({
          id: s(p.id, id('PY')), payment_no: s(p.paymentNo, id('PAY')), order_id: s(o.id),
          order_no: s(p.orderNo), channel: s(p.channel), subject: s(p.subject), amount: n(p.amount),
          status: s(p.status, 'PENDING'), provider: s(p.provider), provider_trade_no: p.providerTradeNo || null,
          paid_at: p.paidAt || null, created_at: s(p.createdAt, today()), updated_at: now(), extra: '{}'
        });
      } catch (e) {}
    });
    (data.paymentSubjects || []).forEach(p => stmt.insertPaymentSubject.run({
      id: s(p.id, id('PS')), channel: s(p.channel), type: s(p.type), name: s(p.name), account: s(p.account),
      bank: s(p.bank), priority: i(p.priority, 99), status: s(p.status, 'ACTIVE'), extra: '{}'
    }));
    (data.meetingReminders || []).forEach(m => stmt.insertReminder.run({
      id: s(m.id, id('M')), topic: s(m.topic), title: s(m.title), time: s(m.time), content: s(m.content),
      scope: s(m.scope, '全员'), status: s(m.status, 'DRAFT'), sent_at: m.sentAt || null,
      reach: i(m.reach), read_count: i(m.read), extra: '{}'
    }));
    (data.notifications || []).forEach(x => stmt.insertNotification.run({
      id: s(x.id, id('N')), user_id: s(x.userId), title: s(x.title), content: s(x.content),
      type: s(x.type), read: x.read ? 1 : 0, created_at: s(x.createdAt, today()), extra: '{}'
    }));
    (data.pointsRules || []).forEach(r => stmt.insertPointsRule.run({
      id: s(r.id, id('PR')), earn_rate: n(r.earnRate, 1), rounding: s(r.rounding, 'DOWN'),
      timing: s(r.timing, 'PAID'), expire_months: i(r.expireMonths), status: s(r.status, 'ACTIVE'), extra: '{}'
    }));
    (data.pointsLedgers || []).forEach(l => {
      try {
        stmt.insertLedger.run({
          id: s(l.id, id('PL')), account_id: s(l.customerAccountId), type: s(l.type), points: i(l.points),
          balance_after: i(l.balanceAfter), order_no: l.orderNo || null, redemption_id: l.redemptionId || null,
          note: s(l.note), created_at: s(l.createdAt, today())
        });
      } catch (e) {}
    });
    (data.giftProducts || []).forEach(g => stmt.insertGift.run({
      id: s(g.id, id('G')), name: s(g.name), spec: s(g.spec), points: i(g.points), stock: i(g.stock),
      img: s(g.img), limit_count: i(g.limit, 1), status: s(g.status, 'ACTIVE'), extra: '{}'
    }));
    (data.pointRedemptions || []).forEach(r => {
      const gift = (data.giftProducts || []).find(g => g.name === r.productName);
      stmt.insertRedemption.run({
        id: s(r.id, id('RD')), no: s(r.no, id('DH')), account_id: s(r.customerAccountId),
        gift_id: s(r.giftId || (gift && gift.id)), customer_name: s(r.customerName),
        product_name: s(r.productName), points: i(r.points), qty: i(r.qty, 1),
        status: s(r.status, 'PENDING_FULFILL'), operator: s(r.operator),
        created_at: s(r.createdAt, today()), tracking_no: r.trackingNo || null, extra: '{}'
      });
    });
    (data.auditLogs || []).forEach(a => stmt.insertAudit.run({
      id: s(a.id, id('A')), actor: s(a.actor), action: s(a.action), target: s(a.target),
      at: s(a.at, today()), ip: s(a.ip), before_json: null, after_json: null
    }));
    (data.tasks || []).forEach(t => stmt.insertTask.run({
      id: s(t.id, id('T')), title: s(t.title), type: s(t.type), owner: s(t.owner),
      customer: s(t.customer), date: s(t.date), status: s(t.status, '待执行'), note: s(t.note),
      extra: JSON.stringify(taskExtra(t))
    }));
    (data.counties || []).forEach((c, idx) => {
      const name = s(c && typeof c === 'object' ? c.name : c);
      if (name) db.prepare('INSERT OR IGNORE INTO counties(name,sort_order) VALUES(?,?)').run(name, idx);
    });
    Object.keys(data.settings || {}).forEach(k => db.prepare(`INSERT INTO user_settings(username,settings_json)
      VALUES(?,?) ON CONFLICT(username) DO UPDATE SET settings_json=excluded.settings_json`)
      .run(k, JSON.stringify(data.settings[k])));
    bumpVersion();
  });
  tx();
}

function initialize(adminPassword) {
  const initialized = db.prepare("SELECT value FROM metadata WHERE key='initialized'").get();
  if (!initialized) {
    let data = null;
    try {
      const legacy = JSON.parse(fs.readFileSync(LEGACY_FILE, 'utf8'));
      data = legacy && legacy.data;
    } catch (e) {}
    let seed = null;
    if (SEED_ENABLED && fs.existsSync(SEED_FILE)) {
      try { seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8')); } catch (e) {}
    }
    if (seed && (!data || !(data.products || []).length || !(data.users || []).length)) {
      importObject(seed);
    }
    if (data) importObject(data);
    db.prepare("INSERT INTO metadata(key,value) VALUES('initialized',?)").run(now());
    if (data && fs.existsSync(LEGACY_FILE)) {
      try {
        fs.renameSync(LEGACY_FILE, LEGACY_FILE + '.imported-' + Date.now());
      } catch (e) {}
    }
  }
  if (SEED_ENABLED) {
    DEFAULT_WAREHOUSES.forEach(w => db.prepare(`INSERT OR IGNORE INTO warehouses
      (id,name,address,manager,phone,status,extra) VALUES(?,?,?,?,?,?,?)`)
      .run(w.id, w.name, w.address, w.manager, w.phone, w.status, '{}'));
    DEFAULT_SHIPPERS.forEach(ship => db.prepare(`INSERT OR IGNORE INTO shippers
      (id,name,service_type,contact,phone,status,extra) VALUES(?,?,?,?,?,?,?)`)
      .run(ship.id, ship.name, ship.serviceType, ship.contact, ship.phone, ship.status, '{}'));
  }
  const countyDirectoryChanged = normalizeCountyDirectory();
  const regionChanged = migrateChengdeRegion();
  const brandChanged = migrateBrandName();
  const productCategoriesChanged = migrateProductCategories();
  const registrationPhonesChanged = migrateRegistrationPhonesFromSeed();
  const orderWorkflowChanged = migrateOrderWorkflowStatuses();
  const redemptionLinksChanged = backfillRedemptionGiftIds();
  ensureAdmin(adminPassword || process.env.ADMIN_PASSWORD);
  const pointsRuleChanged = ensureDefaultPointsRule();
  if (countyDirectoryChanged || regionChanged || brandChanged || productCategoriesChanged || registrationPhonesChanged || orderWorkflowChanged || redemptionLinksChanged || pointsRuleChanged) bumpVersion();
}

function userView(row, includeSecrets) {
  const out = Object.assign(json(row.extra, {}), {
    username: row.username, role: row.role, name: row.name, phone: row.phone,
    county: row.county, team: row.team, status: row.status, avatar: row.avatar,
    createdAt: row.created_at
  });
  if (includeSecrets) out.passwordHash = row.password_hash;
  return out;
}
function registrationView(row, includeSecrets) {
  const out = Object.assign(json(row.extra, {}), {
    id: row.id, username: row.username, name: row.name, phone: row.phone, county: row.county,
    team: row.team, status: row.status, ip: row.ip, owner: row.owner, note: row.note,
    submittedAt: row.submitted_at, firstSubmittedAt: row.first_submitted_at
  });
  if (includeSecrets) out.passwordHash = row.password_hash;
  return out;
}

function bootstrap(includeSecrets) {
  const products = db.prepare('SELECT * FROM products ORDER BY created_at,name').all().map(p => Object.assign(json(p.extra, {}), {
    id: p.id, code: p.code, name: p.name, spec: p.spec, origin: p.origin, maker: p.maker,
    price: p.price, memberPrice: p.member_price, stock: p.stock, stockReserved: p.stock_reserved,
    cat: p.cat, rx: !!p.rx, img: p.img, status: p.status, warehouse: p.warehouse,
    shipper: p.shipper, delivery: p.delivery, createdAt: p.created_at
  }));
  const customers = db.prepare('SELECT * FROM customers ORDER BY created_at').all().map(c => Object.assign(json(c.extra, {}), {
    id: c.id, owner: c.owner, name: c.name, county: c.county, contact: c.contact, phone: c.phone,
    level: c.level, licenseStatus: c.license_status, credit: c.credit, address: c.address,
    status: c.status, createdAt: c.created_at
  }));
  const accounts = db.prepare('SELECT * FROM customer_accounts ORDER BY created_at').all().map(a => Object.assign(json(a.extra, {}), {
    id: a.id, customerId: a.customer_id, owner: a.owner, login: a.login, accountNo: a.account_no,
    status: a.status, points: a.points, totalEarned: a.total_earned, totalRedeemed: a.total_redeemed,
    totalReversed: a.total_reversed, county: a.county, createdAt: a.created_at
  }));
  const orders = db.prepare('SELECT * FROM orders ORDER BY created_at DESC,id DESC').all().map(o => {
    const extra = json(o.extra, {});
    return Object.assign(extra, {
      id: o.id, orderNo: o.order_no, customerId: o.customer_id, customerName: extra.customerName || '',
      county: o.county, salesman: o.salesman, salesmanName: extra.salesmanName || o.salesman,
      status: o.status, paymentStatus: o.payment_status, totalAmount: o.total_amount, discount: o.discount,
      payable: o.payable, promotion: o.promotion, channel: o.channel, note: o.note,
      createdAt: o.created_at, reviewedAt: o.reviewed_at, paidAt: o.paid_at, stockState: o.stock_state,
      items: db.prepare('SELECT * FROM order_items WHERE order_id=? ORDER BY id').all(o.id).map(it => ({
        productId: it.product_id, name: it.name, spec: it.spec, origin: it.origin, img: it.img,
        price: it.price, qty: it.qty, subtotal: it.subtotal
      }))
    });
  });
  const orderById = Object.fromEntries(orders.map(o => [o.id, o]));
  orders.forEach(o => {
    const c = customers.find(x => x.id === o.customerId);
    o.customerName = o.customerName || (c && c.name) || '';
    if (!o.county && c) o.county = c.county;
  });
  const carts = {};
  db.prepare('SELECT * FROM carts ORDER BY id').all().forEach(r => {
    const key = 'cart_' + r.username;
    (carts[key] = carts[key] || []).push({ productId: r.product_id, qty: r.qty });
  });
  const settings = {};
  db.prepare('SELECT * FROM user_settings').all().forEach(r => { settings[r.username] = json(r.settings_json, {}); });
  return {
    users: db.prepare('SELECT * FROM users ORDER BY username').all().map(u => userView(u, includeSecrets)),
    roles: roleDefinitions(),
    permissionCatalog: ROLE_PERMISSION_CATALOG.map(item => Object.assign({}, item)),
    registrations: db.prepare('SELECT * FROM registrations ORDER BY submitted_at DESC').all()
      .map(row => registrationView(row, includeSecrets)),
    customers: customers,
    customerAccounts: accounts,
    licenses: db.prepare('SELECT * FROM licenses ORDER BY submitted_at DESC').all().map(l => Object.assign(json(l.extra, {}), {
      id: l.id, customerId: l.customer_id, owner: l.owner, customerName: l.customer_name, type: l.type,
      no: l.no, expire: l.expire, files: l.files, status: l.status, submittedAt: l.submitted_at,
      reviewedAt: l.reviewed_at, note: l.note
    })),
    products: products,
    warehouses: db.prepare('SELECT * FROM warehouses ORDER BY name').all().map(w => Object.assign(json(w.extra, {}), {
      id: w.id, name: w.name, address: w.address, manager: w.manager, phone: w.phone, status: w.status
    })),
    shippers: db.prepare('SELECT * FROM shippers ORDER BY name').all().map(ship => Object.assign(json(ship.extra, {}), {
      id: ship.id, name: ship.name, serviceType: ship.service_type, contact: ship.contact,
      phone: ship.phone, status: ship.status
    })),
    promotions: db.prepare('SELECT * FROM promotions ORDER BY priority,id').all().map(p => Object.assign(json(p.extra, {}), {
      id: p.id, title: p.title, type: p.type, rule: p.rule, productIds: json(p.product_ids, []),
      priority: p.priority, start: p.start_date || '', end: p.end_date || '', status: p.status
    })),
    carts: carts,
    orders: orders,
    payments: db.prepare('SELECT * FROM payments ORDER BY created_at DESC').all().map(p => Object.assign(json(p.extra, {}), {
      id: p.id, paymentNo: p.payment_no, orderId: p.order_id, orderNo: p.order_no, channel: p.channel,
      subject: p.subject, amount: p.amount, status: p.status, provider: p.provider,
      providerTradeNo: p.provider_trade_no, paidAt: p.paid_at, createdAt: p.created_at
    })),
    paymentSubjects: db.prepare('SELECT * FROM payment_subjects ORDER BY priority,id').all().map(p => Object.assign(json(p.extra, {}), {
      id: p.id, channel: p.channel, type: p.type, name: p.name, account: p.account, bank: p.bank,
      priority: p.priority, status: p.status
    })),
    meetingReminders: db.prepare('SELECT * FROM meeting_reminders ORDER BY time').all().map(m => Object.assign(json(m.extra, {}), {
      id: m.id, topic: m.topic, title: m.title, time: m.time, content: m.content, scope: m.scope,
      status: m.status, sentAt: m.sent_at, reach: m.reach, read: m.read_count
    })),
    notifications: db.prepare('SELECT * FROM notifications ORDER BY created_at DESC').all().map(x => Object.assign(json(x.extra, {}), {
      id: x.id, userId: x.user_id, title: x.title, content: x.content, type: x.type,
      read: !!x.read, createdAt: x.created_at
    })),
    pointsRules: db.prepare('SELECT * FROM points_rules ORDER BY id').all().map(r => Object.assign(json(r.extra, {}), {
      id: r.id, earnRate: r.earn_rate, rounding: r.rounding, timing: r.timing,
      expireMonths: r.expire_months, status: r.status
    })),
    pointsLedgers: db.prepare('SELECT * FROM points_ledgers ORDER BY created_at DESC').all().map(l => ({
      id: l.id, customerAccountId: l.account_id, type: l.type, points: l.points,
      balanceAfter: l.balance_after, orderNo: l.order_no, redemptionId: l.redemption_id,
      note: l.note, createdAt: l.created_at
    })),
    giftProducts: db.prepare('SELECT * FROM gift_products ORDER BY points,id').all().map(g => Object.assign(json(g.extra, {}), {
      id: g.id, name: g.name, spec: g.spec, points: g.points, stock: g.stock, img: g.img,
      limit: g.limit_count, status: g.status
    })),
    pointRedemptions: db.prepare(`SELECT r.*,ca.owner AS account_owner,ca.county AS account_county,
        c.name AS account_customer_name,u.name AS owner_name
      FROM point_redemptions r
      LEFT JOIN customer_accounts ca ON ca.id=r.account_id
      LEFT JOIN customers c ON c.id=ca.customer_id
      LEFT JOIN users u ON u.username=ca.owner
      ORDER BY r.created_at DESC`).all().map(r => Object.assign(json(r.extra, {}), {
      id: r.id, no: r.no, customerAccountId: r.account_id, giftId: r.gift_id || '',
      customerName: r.customer_name || r.account_customer_name || '',
      productName: r.product_name, points: r.points, qty: r.qty, status: r.status,
      operator: r.operator, county: r.account_county || '',
      salesman: r.account_owner || '', salesmanName: r.owner_name || r.account_owner || '',
      createdAt: r.created_at, trackingNo: r.tracking_no
    })),
    auditLogs: db.prepare('SELECT * FROM audit_logs ORDER BY at DESC').all().map(a => ({
      id: a.id, actor: a.actor, action: a.action, target: a.target, at: a.at, ip: a.ip,
      before: json(a.before_json, null), after: json(a.after_json, null)
    })),
    tasks: db.prepare('SELECT * FROM tasks ORDER BY date,id').all().map(taskView),
    counties: db.prepare('SELECT name FROM counties ORDER BY sort_order,name').all()
      .map(x => COUNTY_DEFS.find(item => item.name === x.name) || { name: x.name, status: 'ACTIVE' }),
    regions: REGIONS,
    settings: settings,
    shipments: db.prepare('SELECT * FROM shipments ORDER BY shipped_at DESC').all().map(x => ({
      id: x.id, orderId: x.order_id, carrier: x.carrier, trackingNo: x.tracking_no,
      status: x.status, shippedAt: x.shipped_at, deliveredAt: x.delivered_at
    })),
    refunds: db.prepare('SELECT * FROM refunds ORDER BY created_at DESC').all().map(x => ({
      id: x.id, refundNo: x.refund_no, paymentId: x.payment_id, orderId: x.order_id,
      amount: x.amount, pointsReversed: x.points_reversed, restocked: !!x.restocked,
      status: x.status, reason: x.reason, operator: x.operator, createdAt: x.created_at,
      processedAt: x.processed_at
    })),
    meta: { lastSync: today(), orderById: Object.keys(orderById).length }
  };
}

function setCart(username, items, cartOwner) {
  let owner = username;
  if (cartOwner && cartOwner !== username) {
    const prefix = username + '#';
    if (String(cartOwner).indexOf(prefix) !== 0) throw Object.assign(new Error('购物车账号无权访问'), { status: 403 });
    const accountId = String(cartOwner).slice(prefix.length);
    const account = db.prepare('SELECT * FROM customer_accounts WHERE id=? AND owner=?').get(accountId, username);
    if (!account) throw Object.assign(new Error('药店账户不存在'), { status: 403 });
    if (account.status !== 'ACTIVE') throw Object.assign(new Error('药店账号尚未审核通过'), { status: 409 });
    owner = cartOwner;
  }
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM carts WHERE username=?').run(owner);
    items.forEach(item => db.prepare('INSERT INTO carts(username,product_id,qty,updated_at) VALUES(?,?,?,?)')
      .run(owner, s(item.productId), Math.max(1, i(item.qty, 1)), now()));
    bumpVersion();
  });
  tx();
}
function setSettings(username, value) {
  db.prepare(`INSERT INTO user_settings(username,settings_json) VALUES(?,?)
    ON CONFLICT(username) DO UPDATE SET settings_json=excluded.settings_json`)
    .run(username, JSON.stringify(value || {}));
  bumpVersion();
}

function markNotificationRead(username, notificationId) {
  const row = db.prepare('SELECT * FROM notifications WHERE id=?').get(notificationId);
  if (!row || row.user_id !== username) throw Object.assign(new Error('通知不存在'), { status: 404 });
  db.prepare('UPDATE notifications SET read=1 WHERE id=?').run(notificationId);
  bumpVersion();
}

function sendReminder(reminderId, actor, req) {
  const reminder = db.prepare('SELECT * FROM meeting_reminders WHERE id=?').get(reminderId);
  if (!reminder) throw Object.assign(new Error('提醒不存在'), { status: 404 });
  let users = db.prepare("SELECT * FROM users WHERE role='salesman' AND status='ACTIVE'").all();
  if (reminder.scope && reminder.scope !== '全员') users = users.filter(u => u.county === reminder.scope);
  const tx = db.transaction(() => {
    users.forEach(user => stmt.insertNotification.run({
      id: id('N'), user_id: user.username, title: reminder.title, content: reminder.content,
      type: 'MEETING', read: 0, created_at: now(), extra: '{}'
    }));
    db.prepare('UPDATE meeting_reminders SET status=?,sent_at=?,reach=? WHERE id=?')
      .run('SENT', now(), users.length, reminder.id);
    addAudit(actor, '发送会议提醒', reminder.title, req, { status: reminder.status }, { reach: users.length });
    bumpVersion();
    return users.length;
  });
  return tx();
}

function createRegistration(body, ip) {
  const username = s(body.username || body.phone);
  const phone = s(body.phone || body.username);
  const duplicate = db.prepare(`SELECT 1 FROM users WHERE username=? OR phone=?
    UNION SELECT 1 FROM registrations WHERE (username=? OR phone=?) AND status NOT IN (?,?)`)
    .get(username, phone, username, phone, 'REJECTED', 'NEED_MORE_INFO');
  if (duplicate) {
    const err = new Error('该登录账号或手机号已注册或已提交过申请');
    err.status = 409;
    err.code = 'DUPLICATE';
    throw err;
  }
  const existing = db.prepare('SELECT * FROM registrations WHERE username=? OR phone=? ORDER BY submitted_at DESC LIMIT 1')
    .get(username, phone);
  const rec = {
    id: existing ? existing.id : (body.id && /^[A-Za-z0-9_-]{4,32}$/.test(body.id) ? body.id : id('R')),
    username: username, password_hash: hashPassword(body.password), name: s(body.name), phone: phone,
    county: s(body.county), team: s(body.team, '新团队'), status: 'PENDING', ip: s(ip, '—'),
    owner: 'guest', note: '', submitted_at: today(), first_submitted_at: existing ? (existing.first_submitted_at || existing.submitted_at) : null,
    extra: '{}'
  };
  if (existing) db.prepare('DELETE FROM registrations WHERE id=?').run(existing.id);
  stmt.insertRegistration.run(rec);
  bumpVersion();
  return registrationView(rec);
}

function createCustomerRegistration(body, actor, req) {
  const type = qualificationType(body.customerType || body.name);
  const template = qualificationTemplate(type);
  const name = s(body.name).trim().slice(0, 80);
  const county = s(body.county).trim().slice(0, 40);
  const contact = s(body.contact).trim().slice(0, 40);
  const phone = s(body.phone).trim().slice(0, 30);
  const documents = normalizeQualificationDocuments(body, type);

  if (!QUALIFICATION_TEMPLATES[type]) throw Object.assign(new Error('请选择客户类型'), { status: 400 });
  if (!name) throw Object.assign(new Error('请填写药店或诊所名称'), { status: 400 });
  if (!contact) throw Object.assign(new Error('请填写联系人'), { status: 400 });
  if (!phone) throw Object.assign(new Error('请填写联系电话'), { status: 400 });
  const allowed = authorizedAreasForUser(actor);
  if (!county || (allowed.length && !allowed.includes(county))) {
    throw Object.assign(new Error('所选地区不在当前县区经理授权范围内'), { status: 403 });
  }
  const have = new Set(documents.map(doc => doc.category));
  const missing = template.documents.filter(doc => doc.required && !have.has(doc.category));
  if (missing.length) {
    throw Object.assign(new Error('资料不完整，请补充：' + missing.map(doc => doc.label).join('、')), { status: 400 });
  }

  const at = now();
  const customerId = id('C');
  const accountId = id('CA');
  const licenseId = id('L');
  let login;
  do {
    login = 'AC' + crypto.randomBytes(6).toString('hex').toUpperCase();
  } while (db.prepare('SELECT 1 FROM customer_accounts WHERE login=?').get(login));
  const extra = { customerType: type };
  const tx = db.transaction(() => {
    stmt.insertCustomer.run({
      id: customerId, owner: actor, name: name, county: county, contact: contact, phone: phone,
      level: 'C', license_status: 'PENDING', credit: 5000, address: '',
      status: 'ACTIVE', created_at: at, extra: JSON.stringify(extra)
    });
    stmt.insertAccount.run({
      id: accountId, customer_id: customerId, owner: actor, login: login,
      password_hash: hashPassword(crypto.randomBytes(18).toString('hex')),
      account_no: 'PH' + Date.now().toString().slice(-6), status: 'PENDING', points: 0,
      total_earned: 0, total_redeemed: 0, total_reversed: 0, county: county,
      created_at: at, extra: '{}'
    });
    stmt.insertLicense.run({
      id: licenseId, customer_id: customerId, owner: actor, customer_name: name,
      type: template.label + '资质资料包', no: '', expire: '', files: documents.length,
      status: 'PENDING', submitted_at: today(), reviewed_at: null, note: '',
      extra: JSON.stringify(licenseExtra({
        customerType: type,
        customerName: name,
        documents: documents
      }))
    });
    addAudit(actor, '提交客户资质资料', name, req, null, {
      customerType: type,
      licenseId: licenseId,
      documentCount: documents.length
    });
    bumpVersion();
  });
  tx();
  return { customerId: customerId, accountId: accountId, licenseId: licenseId, version: getVersion() };
}

function reviewRegistration(regId, status, note, actor, req) {
  const reg = db.prepare('SELECT * FROM registrations WHERE id=?').get(regId);
  if (!reg) throw Object.assign(new Error('申请不存在'), { status: 404 });
  const tx = db.transaction(() => {
    db.prepare('UPDATE registrations SET status=?,note=? WHERE id=?').run(status, s(note), regId);
    if (status === 'APPROVED' && !findUser(reg.username)) {
      const at = now();
      stmt.insertUser.run({
        username: reg.username, role: 'salesman', name: reg.name, phone: reg.phone,
        county: reg.county, team: reg.team, status: 'ACTIVE', password_hash: reg.password_hash,
        avatar: reg.name.slice(0, 1), created_at: at, updated_at: at,
        extra: JSON.stringify(userExtra({
          authorizedRegion: regionForCounty(reg.county),
          authorizedAreas: areasForRegion(regionForCounty(reg.county))
        }))
      });
    }
    addAudit(actor, '审核县区经理注册', reg.name, req, { status: reg.status }, { status: status });
    bumpVersion();
  });
  tx();
}

function pricing(items) {
  const list = items.map(it => {
    const p = db.prepare('SELECT * FROM products WHERE id=?').get(it.productId);
    if (!p || p.status !== 'ACTIVE') throw Object.assign(new Error('药品不存在或已下架'), { status: 400 });
    return { p, qty: i(it.qty) };
  });
  const total = list.reduce((sum, x) => sum + x.p.member_price * x.qty, 0);
  const current = today();
  let discount = 0;
  const labels = [];
  const promos = db.prepare('SELECT * FROM promotions WHERE status=? ORDER BY priority,id').all('ACTIVE');
  promos.forEach(pm => {
    if (pm.start_date && pm.start_date > current) return;
    if (pm.end_date && pm.end_date < current) return;
    const pids = json(pm.product_ids, []);
    const matched = list.reduce((sum, x) => sum + (pids.includes(x.p.id) ? x.p.member_price * x.qty : 0), 0);
    if (!matched) return;
    if (pm.type === '满减') {
      const nums = String(pm.rule).match(/(\d+(?:\.\d+)?)/g) || [];
      const threshold = n(nums[0]), reduce = n(nums[1]);
      if (threshold && reduce && matched >= threshold) {
        discount += Math.min(reduce, matched);
        labels.push(pm.title);
      }
    } else if (pm.type === '会员价') {
      const m = String(pm.rule).match(/(\d+(?:\.\d+)?)\s*折/);
      const rate = m ? n(m[1]) / 10 : 1;
      if (rate > 0 && rate < 1) {
        discount += matched * (1 - rate);
        labels.push(pm.title);
      }
    }
  });
  discount = Math.round(Math.min(total, discount) * 100) / 100;
  return { total: Math.round(total * 100) / 100, discount, payable: Math.round((total - discount) * 100) / 100, promotion: labels.join(' + ') || '无', items: list };
}

function createOrder(username, body, req) {
  const customerId = s(body.customerId);
  const customer = db.prepare('SELECT * FROM customers WHERE id=?').get(customerId);
  if (!customer || customer.owner !== username) throw Object.assign(new Error('客户不存在或不属于当前县区经理'), { status: 403 });
  if (customer.status !== 'ACTIVE') throw Object.assign(new Error('客户已停用'), { status: 409 });
  if (customer.license_status !== 'ACTIVE') throw Object.assign(new Error('客户资质未通过审核'), { status: 409 });
  const account = db.prepare("SELECT * FROM customer_accounts WHERE customer_id=? AND owner=? AND status='ACTIVE' ORDER BY created_at LIMIT 1").get(customer.id, username);
  if (!account) throw Object.assign(new Error('药店账号尚未通过管理员审核'), { status: 409 });
  const cartOwner = username + '#' + account.id;
  let cart = db.prepare('SELECT product_id,qty FROM carts WHERE username=?').all(cartOwner);
  if (!cart.length) cart = db.prepare('SELECT product_id,qty FROM carts WHERE username=?').all(username);
  if (!cart.length) throw Object.assign(new Error('购物车为空'), { status: 400 });
  const priced = pricing(cart.map(x => ({ productId: x.product_id, qty: x.qty })));
  const tx = db.transaction(() => {
    const orderId = id('O');
    const orderNo = 'CG' + today().replace(/-/g, '') + crypto.randomBytes(3).toString('hex').toUpperCase();
    const registeredAt = now();
    priced.items.forEach(x => {
      const r = db.prepare(`UPDATE products SET stock=stock-?,updated_at=?
        WHERE id=? AND stock>=?`).run(x.qty, now(), x.p.id, x.qty);
      if (!r.changes) throw Object.assign(new Error(x.p.name + ' 库存不足'), { status: 409 });
      db.prepare(`INSERT INTO inventory_movements
        (id,product_id,order_id,type,qty,before_stock,after_stock,before_reserved,after_reserved,operator,created_at,note)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        id('IM'), x.p.id, orderId, 'SALE', x.qty, x.p.stock, x.p.stock - x.qty,
        x.p.stock_reserved, x.p.stock_reserved, username, now(), '提交订货单扣减库存');
    });
    stmt.insertOrder.run({
      id: orderId, order_no: orderNo, customer_id: customer.id, salesman: username, county: customer.county,
      status: 'REGISTERED', payment_status: 'NOT_REQUIRED', total_amount: priced.total, discount: priced.discount,
      payable: priced.payable, promotion: priced.promotion, channel: '', note: s(body.note),
      created_at: registeredAt, reviewed_at: registeredAt, paid_at: null, stock_state: 'CONSUMED', version: 1,
      extra: JSON.stringify({
        customerName: customer.name, customerAccountId: account.id,
        salesmanName: (findUser(username) || {}).name || username,
        registrationSource: '客户下单自动登记', registeredAutomatically: true
      })
    });
    priced.items.forEach(x => stmt.insertOrderItem.run({
      order_id: orderId, product_id: x.p.id, name: x.p.name, spec: x.p.spec, origin: x.p.origin,
      img: x.p.img, price: x.p.member_price, qty: x.qty, subtotal: x.p.member_price * x.qty
    }));
    db.prepare('DELETE FROM carts WHERE username IN (?,?)').run(cartOwner, username);
    awardOrderPoints({
      customer_id: customer.id, order_no: orderNo, payable: priced.payable
    }, '提交订货单后按积分规则发放');
    addAudit(username, '客户下单自动登记', orderNo, req, null, {
      payable: priced.payable, itemCount: priced.items.length,
      registrationSource: '客户下单自动登记', registeredAt: registeredAt
    });
    bumpVersion();
    return orderId;
  });
  return tx();
}

function releaseOrderStock(order, actor, req, reason) {
  const items = db.prepare('SELECT * FROM order_items WHERE order_id=?').all(order.id);
  items.forEach(it => {
    const p = db.prepare('SELECT * FROM products WHERE id=?').get(it.product_id);
    if (!p) return;
    const nextReserved = Math.max(0, p.stock_reserved - it.qty);
    db.prepare('UPDATE products SET stock_reserved=?,updated_at=? WHERE id=?').run(nextReserved, now(), p.id);
    db.prepare(`INSERT INTO inventory_movements
      (id,product_id,order_id,type,qty,before_stock,after_stock,before_reserved,after_reserved,operator,created_at,note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id('IM'), p.id, order.id, 'RELEASE', it.qty, p.stock, p.stock, p.stock_reserved,
      nextReserved, actor, now(), reason || '释放库存锁定');
  });
  db.prepare("UPDATE orders SET stock_state='RELEASED',version=version+1 WHERE id=?").run(order.id);
  addAudit(actor, '释放订单库存', order.order_no, req, { stockState: order.stock_state }, { stockState: 'RELEASED' });
}

function reviewOrder(orderId, status, actor, req) {
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(orderId);
  if (!order) throw Object.assign(new Error('订单不存在'), { status: 404 });
  if (order.status !== 'PENDING_REVIEW') throw Object.assign(new Error('订单当前状态不能审核'), { status: 409 });
  if (!['APPROVED', 'REJECTED'].includes(status)) throw Object.assign(new Error('审核状态无效'), { status: 400 });
  const tx = db.transaction(() => {
    db.prepare('UPDATE orders SET status=?,reviewed_at=?,version=version+1 WHERE id=?').run(status, now(), orderId);
    if (status === 'REJECTED') releaseOrderStock(order, actor, req, '订单驳回释放库存');
    if (status === 'APPROVED') {
      const activeRule = db.prepare("SELECT * FROM points_rules WHERE status='ACTIVE' ORDER BY id LIMIT 1").get();
      if (activeRule && activeRule.timing === 'APPROVED') {
        awardOrderPoints(order, '审核通过后按积分规则自动发放');
      }
    }
    addAudit(actor, status === 'APPROVED' ? '审核通过采购单' : '驳回采购单', order.order_no, req, { status: order.status }, { status: status });
    bumpVersion();
  });
  tx();
}

function createPayment(username, body) {
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(s(body.orderId));
  if (!order) throw Object.assign(new Error('订单不存在'), { status: 404 });
  if (order.salesman !== username) throw Object.assign(new Error('无权支付该订单'), { status: 403 });
  if (order.payment_status === 'NOT_REQUIRED') throw Object.assign(new Error('该订货单无需付款'), { status: 409 });
  if (!['APPROVED', 'REGISTERED'].includes(order.status)) throw Object.assign(new Error('订单未登记完成'), { status: 409 });
  if (order.payment_status === 'PAID' || order.payment_status === 'REFUNDED') throw Object.assign(new Error('订单已支付或已退款'), { status: 409 });
  const subject = body.subjectId ? db.prepare('SELECT * FROM payment_subjects WHERE id=? AND status=?').get(body.subjectId, 'ACTIVE') : null;
  const channel = s(body.channel);
  if (!['微信支付', '支付宝', '账户支付'].includes(channel)) throw Object.assign(new Error('支付渠道无效'), { status: 400 });
  const existing = db.prepare("SELECT * FROM payments WHERE order_id=? AND status='PENDING' ORDER BY created_at DESC LIMIT 1").get(order.id);
  if (existing) return { id: existing.id, existing: true };
  const paymentId = id('PY');
  const paymentNo = 'PAY' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString('hex').toUpperCase();
  stmt.insertPayment.run({
    id: paymentId, payment_no: paymentNo, order_id: order.id, order_no: order.order_no,
    channel: channel, subject: subject ? subject.name : '', amount: order.payable, status: 'PENDING',
    provider: channel === '账户支付' ? 'account' : (channel === '微信支付' ? 'wechatpay' : 'alipay'),
    provider_trade_no: null, paid_at: null, created_at: now(), updated_at: now(), extra: '{}'
  });
  bumpVersion();
  return { id: paymentId, existing: false };
}

function pointsForOrder(order) {
  const rule = db.prepare('SELECT * FROM points_rules WHERE status=? ORDER BY id LIMIT 1').get('ACTIVE');
  const rate = rule ? rule.earn_rate : 1;
  const raw = Number(order.payable || 0) * Number(rate || 1);
  const rounding = rule ? rule.rounding : 'DOWN';
  if (rounding === 'UP') return Math.ceil(raw);
  if (rounding === 'ROUND') return Math.round(raw);
  return Math.floor(raw);
}

function awardOrderPoints(order, note) {
  if (!order) return 0;
  const exists = db.prepare("SELECT 1 AS found FROM points_ledgers WHERE order_no=? AND type='EARN' LIMIT 1").get(order.order_no);
  if (exists) return 0;
  const account = db.prepare('SELECT * FROM customer_accounts WHERE customer_id=?').get(order.customer_id);
  if (!account) return 0;
  const pts = pointsForOrder(order);
  if (pts <= 0) return 0;
  const nextPoints = account.points + pts;
  db.prepare('UPDATE customer_accounts SET points=?,total_earned=total_earned+? WHERE id=?')
    .run(nextPoints, pts, account.id);
  stmt.insertLedger.run({
    id: id('PL'), account_id: account.id, type: 'EARN', points: pts, balance_after: nextPoints,
    order_no: order.order_no, redemption_id: null, note: note || '订单按积分规则自动发放', created_at: now()
  });
  return pts;
}

function confirmPayment(paymentId, actor, req, providerTradeNo, provider) {
  const payment = db.prepare('SELECT * FROM payments WHERE id=?').get(paymentId);
  if (!payment) throw Object.assign(new Error('支付单不存在'), { status: 404 });
  if (payment.status === 'PAID') return { alreadyPaid: true, payment: payment };
  if (payment.status !== 'PENDING') throw Object.assign(new Error('支付单状态不可确认'), { status: 409 });
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(payment.order_id);
  const account = db.prepare('SELECT * FROM customer_accounts WHERE customer_id=?').get(order.customer_id);
  const tx = db.transaction(() => {
    db.prepare("UPDATE payments SET status='PAID',paid_at=?,updated_at=?,provider_trade_no=?,provider=? WHERE id=?")
      .run(now(), now(), providerTradeNo || payment.provider_trade_no, provider || payment.provider, payment.id);
    db.prepare("UPDATE orders SET payment_status='PAID',channel=?,paid_at=?,version=version+1 WHERE id=?")
      .run(payment.channel, now(), order.id);
    const items = db.prepare('SELECT * FROM order_items WHERE order_id=?').all(order.id);
    items.forEach(it => {
      const p = db.prepare('SELECT * FROM products WHERE id=?').get(it.product_id);
      const nextStock = Math.max(0, p.stock - it.qty);
      const nextReserved = Math.max(0, p.stock_reserved - it.qty);
      db.prepare('UPDATE products SET stock=?,stock_reserved=?,updated_at=? WHERE id=?')
        .run(nextStock, nextReserved, now(), p.id);
      db.prepare(`INSERT INTO inventory_movements
        (id,product_id,order_id,type,qty,before_stock,after_stock,before_reserved,after_reserved,operator,created_at,note)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        id('IM'), p.id, order.id, 'SALE', it.qty, p.stock, nextStock, p.stock_reserved,
        nextReserved, actor, now(), '支付成功扣减库存');
    });
    db.prepare("UPDATE orders SET stock_state='CONSUMED',version=version+1 WHERE id=?").run(order.id);
    awardOrderPoints(order, '订单支付成功，服务端按积分规则自动发放');
    addAudit(actor, provider === 'callback' ? '支付回调确认' : '确认支付', payment.payment_no, req,
      { status: 'PENDING' }, { status: 'PAID', orderNo: payment.order_no });
    bumpVersion();
  });
  tx();
  return db.prepare('SELECT * FROM payments WHERE id=?').get(paymentId);
}

function createRefund(paymentId, amount, reason, actor, req) {
  const payment = db.prepare('SELECT * FROM payments WHERE id=?').get(paymentId);
  if (!payment || payment.status !== 'PAID') throw Object.assign(new Error('仅已支付订单可退款'), { status: 409 });
  const refunded = n(db.prepare("SELECT COALESCE(SUM(amount),0) AS x FROM refunds WHERE payment_id=? AND status='SUCCESS'").get(paymentId).x);
  const refundAmount = Math.min(n(amount, payment.amount - refunded), payment.amount - refunded);
  if (refundAmount <= 0) throw Object.assign(new Error('退款金额无效'), { status: 400 });
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(payment.order_id);
  const full = Math.abs(refunded + refundAmount - payment.amount) < 0.01;
  const account = db.prepare('SELECT * FROM customer_accounts WHERE customer_id=?').get(order.customer_id);
  const ledger = db.prepare("SELECT * FROM points_ledgers WHERE order_no=? AND type='EARN' ORDER BY created_at DESC LIMIT 1").get(order.order_no);
  const pointsReverse = full && ledger && account ? Math.min(ledger.points, account.points) : Math.floor(refundAmount);
  const tx = db.transaction(() => {
    const refundId = id('RF');
    db.prepare(`INSERT INTO refunds
      (id,refund_no,payment_id,order_id,amount,points_reversed,restocked,status,reason,operator,provider_refund_no,created_at,processed_at,extra)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      refundId, 'RF' + Date.now().toString(36).toUpperCase(), paymentId, order.id, refundAmount,
      pointsReverse, full ? 1 : 0, 'SUCCESS', s(reason), actor, 'LOCAL-' + refundId, now(), now(), '{}');
    if (pointsReverse && account) {
      const next = Math.max(0, account.points - pointsReverse);
      db.prepare('UPDATE customer_accounts SET points=?,total_reversed=total_reversed+? WHERE id=?')
        .run(next, pointsReverse, account.id);
      stmt.insertLedger.run({
        id: id('PL'), account_id: account.id, type: 'REVERSE', points: -pointsReverse, balance_after: next,
        order_no: order.order_no, redemption_id: null, note: '退款冲回积分', created_at: now()
      });
    }
    if (full) {
      const items = db.prepare('SELECT * FROM order_items WHERE order_id=?').all(order.id);
      items.forEach(it => {
        const p = db.prepare('SELECT * FROM products WHERE id=?').get(it.product_id);
        const next = p.stock + it.qty;
        db.prepare('UPDATE products SET stock=?,updated_at=? WHERE id=?').run(next, now(), p.id);
        db.prepare(`INSERT INTO inventory_movements
          (id,product_id,order_id,type,qty,before_stock,after_stock,before_reserved,after_reserved,operator,created_at,note)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          id('IM'), p.id, order.id, 'REFUND_RETURN', it.qty, p.stock, next, p.stock_reserved,
          p.stock_reserved, actor, now(), '退款回库');
      });
      db.prepare("UPDATE payments SET status='REFUNDED',updated_at=? WHERE id=?").run(now(), payment.id);
      db.prepare("UPDATE orders SET payment_status='REFUNDED',version=version+1 WHERE id=?").run(order.id);
    }
    addAudit(actor, '退款处理', payment.payment_no, req, { status: payment.status }, { amount: refundAmount, full: full });
    bumpVersion();
    return refundId;
  });
  return tx();
}

function rejectPayment(paymentId, actor, req) {
  const payment = db.prepare('SELECT * FROM payments WHERE id=?').get(paymentId);
  if (!payment) throw Object.assign(new Error('支付单不存在'), { status: 404 });
  if (payment.status !== 'PENDING') throw Object.assign(new Error('支付单当前状态不可驳回'), { status: 409 });
  db.prepare("UPDATE payments SET status='FAILED',updated_at=? WHERE id=?").run(now(), paymentId);
  addAudit(actor, '驳回支付单', payment.payment_no, req, { status: 'PENDING' }, { status: 'FAILED' });
  bumpVersion();
}

function pickOrder(orderId, actor, req) {
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(orderId);
  if (!order) throw Object.assign(new Error('订单不存在'), { status: 404 });
  if (order.status !== 'REGISTERED') throw Object.assign(new Error('订货单当前状态不能配货'), { status: 409 });
  const pickedAt = now();
  const extra = Object.assign(json(order.extra, {}), {
    warehousePickedAt: pickedAt,
    warehouseOperator: actor
  });
  const tx = db.transaction(() => {
    db.prepare("UPDATE orders SET status='PICKED',extra=?,version=version+1 WHERE id=?")
      .run(JSON.stringify(extra), orderId);
    addAudit(actor, '仓库确认配货', order.order_no, req, { status: order.status }, {
      status: 'PICKED', pickedAt
    });
    bumpVersion();
  });
  tx();
}

function shipOrder(orderId, carrier, trackingNo, actor, req) {
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(orderId);
  if (!order) throw Object.assign(new Error('订单不存在'), { status: 404 });
  if (order.status !== 'PICKED') throw Object.assign(new Error('请先完成仓库配货再发货'), { status: 409 });
  const carrierValue = s(carrier).trim();
  const trackingValue = s(trackingNo).trim();
  if (!carrierValue || !trackingValue) throw Object.assign(new Error('请填写物流公司和物流单号'), { status: 400 });
  const duplicate = db.prepare('SELECT 1 FROM shipments WHERE carrier=? AND tracking_no=?').get(carrierValue, trackingValue);
  if (duplicate) throw Object.assign(new Error('该物流单号已经使用'), { status: 409 });
  const shipmentId = id('SH');
  const shippedAt = now();
  const extra = Object.assign(json(order.extra, {}), {
    carrier: carrierValue,
    trackingNo: trackingValue,
    shippedAt
  });
  const tx = db.transaction(() => {
    db.prepare(`INSERT INTO shipments(id,order_id,carrier,tracking_no,status,shipped_at,delivered_at,extra)
      VALUES(?,?,?,?,?,?,?,?)`).run(
      shipmentId, orderId, carrierValue, trackingValue, 'SHIPPED', shippedAt, null,
      JSON.stringify({ orderNo: order.order_no })
    );
    db.prepare("UPDATE orders SET status='SHIPPED',extra=?,version=version+1 WHERE id=?")
      .run(JSON.stringify(extra), orderId);
    stmt.insertNotification.run({
      id: id('N'), user_id: order.salesman, title: '订货单已发货',
      content: order.order_no + ' 已由 ' + carrierValue + ' 发货，物流单号 ' + trackingValue + '，请跟进客户收货。',
      type: 'ORDER', read: 0, created_at: shippedAt, extra: JSON.stringify({ orderId })
    });
    addAudit(actor, '物流确认发货', order.order_no, req, { status: order.status }, {
      status: 'SHIPPED', carrier: carrierValue, trackingNo: trackingValue, shippedAt
    });
    bumpVersion();
  });
  tx();
  return shipmentId;
}

function receiveOrder(orderId, actor, req) {
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(orderId);
  if (!order) throw Object.assign(new Error('订单不存在'), { status: 404 });
  if (order.salesman !== actor) throw Object.assign(new Error('无权确认该订货单收货'), { status: 403 });
  if (order.status !== 'SHIPPED') throw Object.assign(new Error('订货单尚未发货，不能确认收货'), { status: 409 });
  const shipment = db.prepare("SELECT * FROM shipments WHERE order_id=? AND status='SHIPPED' ORDER BY shipped_at DESC LIMIT 1").get(orderId);
  if (!shipment) throw Object.assign(new Error('未找到发货记录'), { status: 409 });
  const receivedAt = now();
  const extra = Object.assign(json(order.extra, {}), {
    customerReceivedAt: receivedAt,
    customerReceiver: (findUser(actor) || {}).name || actor
  });
  const tx = db.transaction(() => {
    db.prepare("UPDATE orders SET status='RECEIVED',extra=?,version=version+1 WHERE id=?")
      .run(JSON.stringify(extra), orderId);
    db.prepare("UPDATE shipments SET status='DELIVERED',delivered_at=? WHERE id=?")
      .run(receivedAt, shipment.id);
    addAudit(actor, '客户确认收货', order.order_no, req, { status: order.status }, {
      status: 'RECEIVED', receivedAt
    });
    bumpVersion();
  });
  tx();
}

function reconcile() {
  const paid = db.prepare("SELECT p.*,o.id AS order_id FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.status='PAID'").all();
  const issues = [];
  paid.forEach(p => {
    const ledger = db.prepare("SELECT 1 FROM points_ledgers WHERE order_no=? AND type='EARN' LIMIT 1").get(p.order_no);
    if (!ledger) issues.push({ type: 'PAID_WITHOUT_POINTS', paymentNo: p.payment_no, orderNo: p.order_no });
  });
  db.prepare("SELECT o.* FROM orders o LEFT JOIN payments p ON p.order_id=o.id AND p.status='PAID' WHERE o.payment_status='PAID' AND p.id IS NULL").all()
    .forEach(o => issues.push({ type: 'ORDER_WITHOUT_PAYMENT', orderNo: o.order_no }));
  db.prepare('SELECT * FROM products WHERE stock_reserved>stock').all()
    .forEach(p => issues.push({ type: 'INVALID_STOCK_LOCK', productId: p.id }));
  db.prepare("SELECT * FROM orders WHERE payment_status='PAID' AND stock_state!='CONSUMED'").all()
    .forEach(o => issues.push({ type: 'PAID_STOCK_NOT_CONSUMED', orderNo: o.order_no }));
  return {
    paidCount: paid.length,
    earnedLedgerCount: db.prepare("SELECT COUNT(*) AS c FROM points_ledgers WHERE type='EARN'").get().c,
    refundCount: db.prepare("SELECT COUNT(*) AS c FROM refunds WHERE status='SUCCESS'").get().c,
    issueCount: issues.length,
    consistency: paid.length ? Math.round((1 - issues.length / paid.length) * 10000) / 100 : 100,
    issues
  };
}

function redeemGift(username, giftId, accountId, req) {
  const tx = db.transaction(() => {
    const account = db.prepare('SELECT * FROM customer_accounts WHERE id=? AND owner=?').get(s(accountId), username);
    if (!account) throw Object.assign(new Error('客户账号不存在'), { status: 403 });
    const gift = db.prepare('SELECT * FROM gift_products WHERE id=? AND status=?').get(s(giftId), 'ACTIVE');
    if (!gift) throw Object.assign(new Error('礼品不存在或已下架'), { status: 404 });
    const limit = Math.max(1, i(gift.limit_count, 1));
    const used = i(db.prepare(`SELECT COALESCE(SUM(qty),0) AS used FROM point_redemptions
      WHERE account_id=? AND COALESCE(gift_id,'')=? AND status<>'CANCELLED'`)
      .get(account.id, gift.id).used);
    if (used + 1 > limit) {
      throw Object.assign(new Error('该礼品每人限购 ' + limit + ' 件，当前账号已兑换 ' + used + ' 件'), { status: 409 });
    }
    if (account.points < gift.points) throw Object.assign(new Error('积分不足'), { status: 409 });
    const accountUpdate = db.prepare(`UPDATE customer_accounts
      SET points=points-?, total_redeemed=total_redeemed+? WHERE id=? AND points>=?`)
      .run(gift.points, gift.points, account.id, gift.points);
    if (accountUpdate.changes !== 1) throw Object.assign(new Error('积分不足'), { status: 409 });
    const stockUpdate = db.prepare(`UPDATE gift_products SET stock=stock-1
      WHERE id=? AND status='ACTIVE' AND stock>0`).run(gift.id);
    if (stockUpdate.changes !== 1) throw Object.assign(new Error('礼品库存不足'), { status: 409 });
    const nextPoints = account.points - gift.points;
    const rdId = id('RD');
    const no = 'DH' + today().replace(/-/g, '') + crypto.randomBytes(3).toString('hex').toUpperCase();
    stmt.insertLedger.run({
      id: id('PL'), account_id: account.id, type: 'REDEEM', points: -gift.points,
      balance_after: nextPoints, order_no: null, redemption_id: rdId, note: '兑换 ' + gift.name, created_at: now()
    });
    stmt.insertRedemption.run({
      id: rdId, no: no, account_id: account.id, gift_id: gift.id, customer_name: '', product_name: gift.name,
      points: gift.points, qty: 1, status: 'PENDING_FULFILL', operator: username, created_at: now(),
      tracking_no: null, extra: '{}'
    });
    addAudit(username, '积分兑换', gift.name, req, { points: account.points }, { points: nextPoints });
    bumpVersion();
    return {
      id: rdId, giftId: gift.id, pointsSpent: gift.points, remainingPoints: nextPoints,
      remainingStock: Math.max(0, gift.stock - 1), usedCount: used + 1, limit: limit
    };
  });
  return tx.immediate();
}

function updateRedemption(idValue, status, trackingNo, actor, req) {
  const row = db.prepare('SELECT * FROM point_redemptions WHERE id=?').get(idValue);
  if (!row) throw Object.assign(new Error('兑换单不存在'), { status: 404 });
  db.prepare('UPDATE point_redemptions SET status=?,tracking_no=? WHERE id=?')
    .run(status, trackingNo || row.tracking_no, idValue);
  addAudit(actor, '更新兑换履约', row.no, req, { status: row.status }, { status: status, trackingNo: trackingNo });
  bumpVersion();
}

function cancelRedemption(idValue, actor, req) {
  const row = db.prepare('SELECT * FROM point_redemptions WHERE id=?').get(idValue);
  if (!row) throw Object.assign(new Error('兑换单不存在'), { status: 404 });
  if (row.status === 'CANCELLED') return;
  const account = db.prepare('SELECT * FROM customer_accounts WHERE id=?').get(row.account_id);
  if (!account) throw Object.assign(new Error('积分账号不存在'), { status: 404 });
  const gift = row.gift_id
    ? db.prepare('SELECT * FROM gift_products WHERE id=?').get(row.gift_id)
    : db.prepare('SELECT * FROM gift_products WHERE name=?').get(row.product_name);
  const tx = db.transaction(() => {
    const next = account.points + row.points;
    db.prepare('UPDATE customer_accounts SET points=?,total_reversed=total_reversed+? WHERE id=?')
      .run(next, row.points, account.id);
    if (gift) db.prepare('UPDATE gift_products SET stock=stock+? WHERE id=?').run(row.qty, gift.id);
    stmt.insertLedger.run({
      id: id('PL'), account_id: account.id, type: 'REFUND', points: row.points,
      balance_after: next, order_no: null, redemption_id: row.id,
      note: '兑换取消返还积分', created_at: now()
    });
    db.prepare('UPDATE point_redemptions SET status=? WHERE id=?').run('CANCELLED', row.id);
    addAudit(actor, '取消积分兑换', row.no, req, { status: row.status }, { status: 'CANCELLED' });
    bumpVersion();
  });
  tx();
}

const ENTITY_PERMISSIONS = {
  products: ['super_admin', 'operator'],
  warehouses: ['super_admin', 'operator'],
  shippers: ['super_admin', 'operator'],
  promotions: ['super_admin', 'operator'],
  paymentSubjects: ['super_admin', 'finance'],
  meetingReminders: ['super_admin', 'operator'],
  giftProducts: ['super_admin', 'operator'],
  pointsRules: ['super_admin', 'finance'],
  customers: ['super_admin', 'county_admin', 'operator'],
  customerAccounts: ['super_admin', 'county_admin'],
  licenses: ['super_admin', 'county_admin'],
  users: ['super_admin'],
  tasks: ['super_admin', 'county_admin', 'operator']
};
const CONFIGURABLE_ENTITY_PERMISSIONS = {
  products: 'products.manage',
  promotions: 'promotions.manage',
  paymentSubjects: 'paymentSubjects.manage',
  giftProducts: 'gifts.manage',
  pointsRules: 'pointsRules.manage'
};

function requireEntityRole(entity, role) {
  if (role === 'super_admin') return;
  const configurable = CONFIGURABLE_ENTITY_PERMISSIONS[entity];
  if (configurable) {
    if (!hasRolePermission(role, configurable)) {
      throw Object.assign(new Error('当前角色无此数据操作权限'), { status: 403 });
    }
    return;
  }
  const allowed = ENTITY_PERMISSIONS[entity];
  if (!allowed || !allowed.includes(role)) {
    throw Object.assign(new Error('当前角色无此数据操作权限'), { status: 403 });
  }
}

function authorizedAreasForUser(username) {
  const user = findUser(username);
  if (!user) return [];
  const extra = json(user.extra, {});
  const region = extra.authorizedRegion || regionForCounty(user.county);
  return areasForRegion(region, extra.authorizedAreas || []);
}

function bulkImportProducts(rows, actor, req) {
  if (!Array.isArray(rows) || !rows.length) throw Object.assign(new Error('Excel 中没有可导入的药品'), { status: 400 });
  if (rows.length > 500) throw Object.assign(new Error('单次最多导入 500 种药品'), { status: 400 });
  const defaultWarehouse = db.prepare("SELECT name FROM warehouses WHERE status='ACTIVE' ORDER BY name LIMIT 1").get();
  const defaultShipper = db.prepare("SELECT name FROM shippers WHERE status='ACTIVE' ORDER BY name LIMIT 1").get();
  if (!defaultWarehouse || !defaultShipper) {
    throw Object.assign(new Error('请先在仓储与发货方管理中新增并启用仓储和发货方'), { status: 400 });
  }
  const at = now();
  const normalized = rows.map((row, index) => {
    const line = index + 2;
    const code = s(row.code).trim().slice(0, 60);
    const name = s(row.name).trim().slice(0, 120);
    const spec = s(row.spec).trim().slice(0, 100);
    const origin = s(row.origin).trim().slice(0, 100);
    const statusText = s(row.status).trim().toUpperCase();
    const status = /已下架|OFFLINE|下架/.test(statusText) ? 'OFFLINE' : 'ACTIVE';
    if (!name) throw Object.assign(new Error(`第 ${line} 行缺少药品名称`), { status: 400 });
    if (!code) throw Object.assign(new Error(`第 ${line} 行缺少药品编码`), { status: 400 });
    if (!spec) throw Object.assign(new Error(`第 ${line} 行缺少规格`), { status: 400 });
    if (!origin) throw Object.assign(new Error(`第 ${line} 行缺少产地`), { status: 400 });
    const logistics = productLogistics(row.warehouse || defaultWarehouse.name, row.shipper || defaultShipper.name);
    return {
      id: id('P'), code: code, name: name, spec: spec, origin: origin,
      maker: s(row.maker).trim().slice(0, 100),
      price: Math.max(0, n(row.price)),
      member_price: Math.max(0, n(row.memberPrice, n(row.price))),
      stock: Math.max(0, i(row.stock)),
      stock_reserved: 0,
      cat: normalizeProductCategory(row.cat),
      rx: /^(?:是|处方药|TRUE|1)$/i.test(s(row.rx).trim()) ? 1 : 0,
      img: '',
      status: status,
      warehouse: logistics.warehouse,
      shipper: logistics.shipper,
      delivery: logistics.delivery,
      created_at: at,
      updated_at: at,
      extra: '{}'
    };
  });
  const seen = new Set();
  normalized.forEach((item, index) => {
    if (seen.has(item.code)) throw Object.assign(new Error(`第 ${index + 2} 行药品编码重复：${item.code}`), { status: 400 });
    seen.add(item.code);
  });
  const placeholders = normalized.map(() => '?').join(',');
  const existing = db.prepare(`SELECT code FROM products WHERE code IN (${placeholders})`).all(...normalized.map(item => item.code));
  if (existing.length) {
    throw Object.assign(new Error('以下药品编码已存在：' + existing.map(item => item.code).join('、')), { status: 409 });
  }
  const tx = db.transaction(() => {
    normalized.forEach(item => stmt.insertProduct.run(item));
    addAudit(actor, '批量导入药品', normalized.length + ' 种', req, null, {
      count: normalized.length,
      codes: normalized.map(item => item.code)
    });
    bumpVersion();
  });
  tx();
  return normalized.map(item => ({
    id: item.id, code: item.code, name: item.name, spec: item.spec, origin: item.origin,
    maker: item.maker, price: item.price, memberPrice: item.member_price, stock: item.stock,
    stockReserved: 0, cat: item.cat, rx: !!item.rx, img: '', status: item.status,
    warehouse: item.warehouse, shipper: item.shipper, delivery: item.delivery, createdAt: item.created_at
  }));
}

function getTask(taskId) {
  return taskView(db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId));
}

function taskLocalDay(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
}

function taskLocalMinute(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return taskLocalDay(date) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

function submitTaskReport(taskId, actor, body, req) {
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  if (!task) throw Object.assign(new Error('拜访任务不存在'), { status: 404 });
  if (task.owner !== actor) throw Object.assign(new Error('无权提交该拜访任务'), { status: 403 });
  if (task.status !== '待执行') {
    throw Object.assign(new Error('该拜访任务已经提交，不能重复汇报'), { status: 409 });
  }
  const submittedAt = now();
  const submittedTime = new Date(submittedAt);
  const extraData = json(task.extra, {});
  if (extraData.assignedAt) {
    const assignedTime = new Date(extraData.assignedAt);
    if (Number.isFinite(assignedTime.getTime()) && taskLocalDay(assignedTime) !== taskLocalDay(submittedTime)) {
      throw Object.assign(new Error('只能在任务发布当天完成到店汇报'), { status: 409 });
    }
  }
  const scheduledValue = extraData.scheduledAt || task.date;
  if (scheduledValue) {
    const scheduledTime = new Date(String(scheduledValue).replace(' ', 'T'));
    if (Number.isFinite(scheduledTime.getTime()) && submittedTime.getTime() < scheduledTime.getTime()) {
      throw Object.assign(new Error('尚未到达任务指定的到店时间，不能提前提交'), { status: 409 });
    }
  }
  const report = s(body && body.report).trim();
  if (!report || report.length < 2) throw Object.assign(new Error('请填写拜访汇报内容'), { status: 400 });
  const photos = Array.isArray(body && body.photos) ? body.photos : [];
  if (!photos.length) throw Object.assign(new Error('请至少上传一张现场照片'), { status: 400 });
  const at = submittedAt;
  const extra = Object.assign(json(task.extra, {}), {
    report: report.slice(0, 4000),
    photos: photos.slice(0, 3),
    arrivedAt: at,
    submittedAt: at,
    submittedBy: actor
  });
  db.prepare("UPDATE tasks SET status='待审核',extra=? WHERE id=?")
    .run(JSON.stringify(extra), taskId);
  addAudit(actor, '提交拜访汇报', task.title, req, { status: task.status }, {
    status: '待审核', customer: task.customer, photos: photos.length
  });
  bumpVersion();
  return getTask(taskId);
}

function reviewTask(taskId, status, note, actor, req) {
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  if (!task) throw Object.assign(new Error('拜访任务不存在'), { status: 404 });
  if (task.status !== '待审核') throw Object.assign(new Error('该任务当前不能审核'), { status: 409 });
  if (!['已完成', '待执行'].includes(status)) throw Object.assign(new Error('审核状态无效'), { status: 400 });
  const at = now();
  const currentExtra = json(task.extra, {});
  if (status === '已完成' && (!currentExtra.report || !(currentExtra.photos || []).length)) {
    throw Object.assign(new Error('业务员尚未提交完整拜访凭证'), { status: 409 });
  }
  const extra = Object.assign(currentExtra, {
    reviewedAt: at,
    reviewer: actor,
    reviewNote: s(note).slice(0, 1000)
  });
  db.prepare('UPDATE tasks SET status=?,extra=? WHERE id=?')
    .run(status, JSON.stringify(extra), taskId);
  stmt.insertNotification.run({
    id: id('N'), user_id: task.owner,
    title: status === '已完成' ? '拜访任务已确认完成' : '拜访任务需要重新处理',
    content: task.title + (status === '已完成' ? '，管理员已确认现场汇报和照片。' : '，请补充或重新提交汇报。'),
    type: 'TASK_REVIEW', read: 0, created_at: at,
    extra: JSON.stringify({ taskId: task.id })
  });
  addAudit(actor, status === '已完成' ? '确认拜访完成' : '退回拜访任务', task.title, req,
    { status: task.status }, { status: status, note: s(note).slice(0, 1000) });
  bumpVersion();
  return getTask(taskId);
}

function createEntity(entity, body, actor, role, req) {
  const ownSalesmanEntity = role === 'salesman' &&
    ['tasks', 'customers', 'customerAccounts', 'licenses'].includes(entity);
  if (ownSalesmanEntity) {
    if (entity === 'tasks') actor = body.owner || actor;
  } else requireEntityRole(entity, role);
  const at = now();
  if (entity === 'products') {
    const logistics = productLogistics(body.warehouse, body.shipper);
    const value = {
      id: s(body.id, id('P')), code: s(body.code), name: s(body.name), spec: s(body.spec),
      origin: s(body.origin), maker: s(body.maker), price: n(body.price), member_price: n(body.memberPrice),
      stock: i(body.stock), stock_reserved: 0, cat: normalizeProductCategory(body.cat), rx: body.rx ? 1 : 0,
      img: s(body.img), status: s(body.status, 'DRAFT'), warehouse: logistics.warehouse,
      shipper: logistics.shipper, delivery: logistics.delivery, created_at: at, updated_at: at, extra: '{}'
    };
    stmt.insertProduct.run(value);
    addAudit(actor, '新增药品', value.name, req, null, value);
    bumpVersion();
    return value.id;
  }
  if (entity === 'warehouses') {
    const value = {
      id: s(body.id, id('W')), name: s(body.name), address: s(body.address),
      manager: s(body.manager), phone: s(body.phone), status: s(body.status, 'ACTIVE'), extra: '{}'
    };
    if (!value.name) throw Object.assign(new Error('仓储名称不能为空'), { status: 400 });
    stmt.insertWarehouse.run(value);
    addAudit(actor, '新增仓储', value.name, req, null, value);
    bumpVersion();
    return value.id;
  }
  if (entity === 'shippers') {
    const value = {
      id: s(body.id, id('S')), name: s(body.name), service_type: s(body.serviceType),
      contact: s(body.contact), phone: s(body.phone), status: s(body.status, 'ACTIVE'), extra: '{}'
    };
    if (!value.name) throw Object.assign(new Error('发货方名称不能为空'), { status: 400 });
    stmt.insertShipper.run(value);
    addAudit(actor, '新增发货方', value.name, req, null, value);
    bumpVersion();
    return value.id;
  }
  if (entity === 'promotions') {
    const value = {
      id: s(body.id, id('PM')), title: s(body.title), type: s(body.type), rule: s(body.rule),
      product_ids: JSON.stringify(body.productIds || []), priority: i(body.priority, 99),
      start_date: body.start || null, end_date: body.end || null, status: s(body.status, 'DRAFT'),
      extra: JSON.stringify(promotionExtra(body))
    };
    stmt.insertPromotion.run(value);
    if (value.status === 'ACTIVE') {
      notifyActiveSalesmen('活动发布：' + value.title, value.rule, 'ACTIVITY');
    }
    addAudit(actor, '新增活动', value.title, req, null, value);
    bumpVersion();
    return value.id;
  }
  if (entity === 'paymentSubjects') {
    const value = {
      id: s(body.id, id('PS')), channel: s(body.channel), type: s(body.type), name: s(body.name),
      account: s(body.account), bank: s(body.bank), priority: i(body.priority, 99),
      status: s(body.status, 'ACTIVE'), extra: '{}'
    };
    stmt.insertPaymentSubject.run(value);
    bumpVersion();
    return value.id;
  }
  if (entity === 'meetingReminders') {
    const value = {
      id: s(body.id, id('M')), topic: s(body.topic), title: s(body.title), time: s(body.time),
      content: s(body.content), scope: s(body.scope, '全员'), status: s(body.status, 'DRAFT'),
      sent_at: body.sentAt || null, reach: i(body.reach), read_count: i(body.read), extra: '{}'
    };
    stmt.insertReminder.run(value);
    bumpVersion();
    return value.id;
  }
  if (entity === 'giftProducts') {
    const value = {
      id: s(body.id, id('G')), name: s(body.name), spec: s(body.spec), points: i(body.points),
      stock: i(body.stock), img: s(body.img), limit_count: i(body.limit, 1),
      status: s(body.status, 'ACTIVE'), extra: '{}'
    };
    stmt.insertGift.run(value);
    bumpVersion();
    return value.id;
  }
  if (entity === 'pointsRules') {
    const value = {
      id: s(body.id, id('PR')), earn_rate: n(body.earnRate, 1), rounding: s(body.rounding, 'DOWN'),
      timing: s(body.timing, 'PAID'), expire_months: i(body.expireMonths),
      status: s(body.status, 'ACTIVE'), extra: '{}'
    };
    stmt.insertPointsRule.run(value);
    bumpVersion();
    return value.id;
  }
  if (entity === 'customers') {
    if (role === 'salesman') {
      const allowed = authorizedAreasForUser(actor);
      if (allowed.length && !allowed.includes(s(body.county))) {
        throw Object.assign(new Error('药店地区不在当前授权区域内'), { status: 403 });
      }
    }
    const value = {
      id: s(body.id, id('C')), owner: role === 'salesman' ? actor : s(body.owner, actor), name: s(body.name),
      county: s(body.county), contact: s(body.contact), phone: s(body.phone), level: s(body.level, 'C'),
      license_status: role === 'salesman' ? 'PENDING' : s(body.licenseStatus, 'PENDING'),
      credit: n(body.credit), address: s(body.address),
      status: s(body.status, 'ACTIVE'), created_at: s(body.createdAt, at),
      extra: JSON.stringify(customerExtra(body))
    };
    stmt.insertCustomer.run(value);
    bumpVersion();
    return value.id;
  }
  if (entity === 'customerAccounts') {
    const customer = db.prepare('SELECT * FROM customers WHERE id=?').get(s(body.customerId));
    if (role === 'salesman' && (!customer || customer.owner !== actor)) {
      throw Object.assign(new Error('客户不属于当前县区经理'), { status: 403 });
    }
    if (role === 'salesman') {
      const allowed = authorizedAreasForUser(actor);
      if (allowed.length && customer && !allowed.includes(customer.county)) {
        throw Object.assign(new Error('药店地区不在当前授权区域内'), { status: 403 });
      }
    }
    const value = {
      id: s(body.id, id('CA')), customer_id: s(body.customerId),
      owner: role === 'salesman' ? customer.owner : s(body.owner, actor),
      login: s(body.login), password_hash: hashPassword(body.password || crypto.randomBytes(24).toString('hex')),
      account_no: s(body.accountNo, 'PH' + Date.now().toString().slice(-6)),
      status: role === 'salesman' ? 'PENDING' : s(body.status, 'PENDING'),
      points: role === 'salesman' ? 0 : i(body.points), total_earned: role === 'salesman' ? 0 : i(body.totalEarned),
      total_redeemed: i(body.totalRedeemed), total_reversed: i(body.totalReversed),
      county: s(body.county), created_at: s(body.createdAt, at), extra: '{}'
    };
    stmt.insertAccount.run(value);
    bumpVersion();
    return value.id;
  }
  if (entity === 'licenses') {
    const customer = db.prepare('SELECT * FROM customers WHERE id=?').get(s(body.customerId));
    if (role === 'salesman' && (!customer || customer.owner !== actor)) {
      throw Object.assign(new Error('客户不属于当前县区经理'), { status: 403 });
    }
    const value = {
      id: s(body.id, id('L')), customer_id: s(body.customerId), owner: s(body.owner, customer && customer.owner || actor),
      customer_name: s(body.customerName, customer && customer.name), type: s(body.type), no: s(body.no), expire: s(body.expire),
      files: i(body.files), status: role === 'salesman' ? 'PENDING' : s(body.status, 'PENDING'),
      submitted_at: s(body.submittedAt, today()),
      reviewed_at: body.reviewedAt || null, note: s(body.note), extra: JSON.stringify(licenseExtra(body))
    };
    stmt.insertLicense.run(value);
    bumpVersion();
    return value.id;
  }
  if (entity === 'users') {
    const password = s(body.password);
    const minimum = process.env.NODE_ENV === 'production'
      ? Math.max(10, Number(process.env.PASSWORD_MIN_LENGTH || 10))
      : Math.max(6, Number(process.env.PASSWORD_MIN_LENGTH || 6));
    if (password.length < minimum || password.length > 128) {
      throw Object.assign(new Error('新增账号必须设置符合安全要求的初始密码'), { status: 400 });
    }
    const authorizedRegion = body.authorizedRegion || regionForCounty(body.county);
    const value = {
      username: s(body.username), role: s(body.role, 'salesman'), name: s(body.name),
      phone: s(body.phone, body.username), county: s(body.county), team: s(body.team),
      status: s(body.status, 'ACTIVE'),
      password_hash: hashPassword(password),
      avatar: s(body.avatar, s(body.name).slice(0, 1)), created_at: at, updated_at: at,
      extra: JSON.stringify(userExtra({
        authorizedRegion: authorizedRegion,
        authorizedAreas: body.authorizedAreas || areasForRegion(authorizedRegion)
      }))
    };
    if (!value.username) throw Object.assign(new Error('账号不能为空'), { status: 400 });
    stmt.insertUser.run(value);
    bumpVersion();
    return value.username;
  }
  if (entity === 'tasks') {
    if (!s(body.title).trim()) throw Object.assign(new Error('任务标题不能为空'), { status: 400 });
    if (!s(body.owner).trim()) throw Object.assign(new Error('请选择负责的业务经理'), { status: 400 });
    const ownerUser = findUser(s(body.owner));
    if (!ownerUser || ownerUser.role !== 'salesman' || ownerUser.status === 'DISABLED') {
      throw Object.assign(new Error('负责的业务经理账号不存在或已停用'), { status: 400 });
    }
    const assignedTime = new Date(at);
    const scheduledValue = body.scheduledAt || body.date;
    if (scheduledValue) {
      const scheduledTime = new Date(String(scheduledValue).replace(' ', 'T'));
      if (!Number.isFinite(scheduledTime.getTime())) {
        throw Object.assign(new Error('指定到达时间格式无效'), { status: 400 });
      }
      if (taskLocalDay(scheduledTime) !== taskLocalDay(assignedTime)) {
        throw Object.assign(new Error('拜访任务只能安排在发布任务的当天'), { status: 400 });
      }
      if (taskLocalMinute(scheduledTime) < taskLocalMinute(assignedTime)) {
        throw Object.assign(new Error('指定到达时间不能早于任务发布时间'), { status: 400 });
      }
    }
    const value = {
      id: s(body.id, id('T')), title: s(body.title), type: s(body.type), owner: s(body.owner, actor),
      customer: s(body.customer), date: s(body.date), status: s(body.status, '待执行'),
      note: s(body.note), extra: JSON.stringify(taskExtra(Object.assign({
        assignedBy: actor, assignedAt: at
      }, body)))
    };
    stmt.insertTask.run(value);
    stmt.insertNotification.run({
      id: id('N'), user_id: value.owner, title: '新的拜访任务',
      content: value.customer + ' · 计划到达 ' + value.date + (value.note ? ' · ' + value.note : ''),
      type: 'TASK', read: 0, created_at: at,
      extra: JSON.stringify({ taskId: value.id })
    });
    addAudit(actor, '派发拜访任务', value.title, req, null, {
      owner: value.owner, customer: value.customer, date: value.date
    });
    bumpVersion();
    return value.id;
  }
  throw Object.assign(new Error('不支持的数据实体'), { status: 400 });
}

function updateEntity(entity, idValue, patch, actor, role, req) {
  patch = Object.assign({}, patch || {});
  if (entity === 'users' && String(idValue) === 'admin') {
    if (patch.status && patch.status !== 'ACTIVE') {
      throw Object.assign(new Error('主管理员账号不可停用'), { status: 400 });
    }
    if (patch.role && patch.role !== 'super_admin') {
      throw Object.assign(new Error('主管理员账号不可降级'), { status: 400 });
    }
  }
  if (entity === 'products' && Object.prototype.hasOwnProperty.call(patch, 'cat')) {
    patch.cat = normalizeProductCategory(patch.cat);
  }
  if (entity === 'products' && ['warehouse', 'shipper', 'delivery'].some(key => Object.prototype.hasOwnProperty.call(patch, key))) {
    const currentProduct = db.prepare('SELECT * FROM products WHERE id=?').get(idValue);
    if (currentProduct) {
      const logistics = productLogistics(
        patch.warehouse != null ? patch.warehouse : currentProduct.warehouse,
        patch.shipper != null ? patch.shipper : currentProduct.shipper
      );
      patch.warehouse = logistics.warehouse;
      patch.shipper = logistics.shipper;
      patch.delivery = logistics.delivery;
    }
  }
  if (role === 'salesman') {
    delete patch.owner;
    if (entity === 'customerAccounts') throw Object.assign(new Error('客户账号状态仅管理员可修改'), { status: 403 });
    if (entity === 'customers') {
      patch = Object.fromEntries(Object.entries(patch).filter(([k]) =>
        ['name','county','contact','phone','level','credit','address','customerType','legalRepresentative'].includes(k)));
    }
    if (entity === 'licenses') {
      patch = Object.fromEntries(Object.entries(patch).filter(([k]) =>
        ['type','no','expire','files','note','documents','customerType','legalRepresentative'].includes(k)));
      patch.status = 'PENDING';
    }
  }
  if (role === 'salesman' && ['tasks', 'customers', 'customerAccounts', 'licenses'].includes(entity)) {
    const current = entity === 'customers'
      ? db.prepare('SELECT * FROM customers WHERE id=?').get(idValue)
      : entity === 'customerAccounts'
        ? db.prepare('SELECT * FROM customer_accounts WHERE id=?').get(idValue)
        : entity === 'licenses'
          ? db.prepare('SELECT * FROM licenses WHERE id=?').get(idValue)
          : db.prepare('SELECT * FROM tasks WHERE id=?').get(idValue);
    if (!current || current.owner !== actor) throw Object.assign(new Error('无权修改该记录'), { status: 403 });
    if (entity === 'customers' && patch.county) {
      const allowed = authorizedAreasForUser(actor);
      if (allowed.length && !allowed.includes(String(patch.county))) {
        throw Object.assign(new Error('药店地区不在当前授权区域内'), { status: 403 });
      }
    }
  } else {
    requireEntityRole(entity, role);
  }
  const before = {};
  const after = patch;
  const sets = [];
  const args = [];
  const map = {
    products: { name: 'name', code: 'code', spec: 'spec', origin: 'origin', maker: 'maker', price: 'price', memberPrice: 'member_price', cat: 'cat', status: 'status', stock: 'stock', img: 'img', warehouse: 'warehouse', shipper: 'shipper', delivery: 'delivery' },
    warehouses: { name: 'name', address: 'address', manager: 'manager', phone: 'phone', status: 'status' },
    shippers: { name: 'name', serviceType: 'service_type', contact: 'contact', phone: 'phone', status: 'status' },
    promotions: { title: 'title', type: 'type', rule: 'rule', priority: 'priority', start: 'start_date', end: 'end_date', status: 'status' },
    paymentSubjects: { channel: 'channel', type: 'type', name: 'name', account: 'account', bank: 'bank', priority: 'priority', status: 'status' },
    meetingReminders: { topic: 'topic', title: 'title', time: 'time', content: 'content', scope: 'scope', status: 'status', sentAt: 'sent_at', reach: 'reach', read: 'read_count' },
    giftProducts: { name: 'name', spec: 'spec', points: 'points', stock: 'stock', img: 'img', limit: 'limit_count', status: 'status' },
    pointsRules: { earnRate: 'earn_rate', rounding: 'rounding', timing: 'timing', expireMonths: 'expire_months', status: 'status' },
    customers: { name: 'name', county: 'county', contact: 'contact', phone: 'phone', level: 'level', licenseStatus: 'license_status', credit: 'credit', address: 'address', status: 'status' },
    customerAccounts: { status: 'status', points: 'points', owner: 'owner', county: 'county' },
    licenses: { status: 'status', note: 'note', reviewedAt: 'reviewed_at', expire: 'expire', type: 'type', no: 'no', files: 'files' },
    users: { role: 'role', name: 'name', phone: 'phone', county: 'county', team: 'team', status: 'status', avatar: 'avatar' },
    tasks: { title: 'title', type: 'type', owner: 'owner', customer: 'customer', date: 'date', status: 'status', note: 'note' }
  };
  const tableMap = {
    products: ['products', 'id'], warehouses: ['warehouses', 'id'], shippers: ['shippers', 'id'],
    promotions: ['promotions', 'id'], paymentSubjects: ['payment_subjects', 'id'],
    meetingReminders: ['meeting_reminders', 'id'], giftProducts: ['gift_products', 'id'],
    pointsRules: ['points_rules', 'id'], customers: ['customers', 'id'], customerAccounts: ['customer_accounts', 'id'],
    licenses: ['licenses', 'id'], users: ['users', 'username'], tasks: ['tasks', 'id']
  };
  const spec = map[entity], table = tableMap[entity];
  if (!spec || !table) throw Object.assign(new Error('不支持的数据实体'), { status: 400 });
  Object.keys(spec).forEach(key => {
    if (!(key in patch)) return;
    sets.push(spec[key] + '=?');
    args.push(typeof patch[key] === 'boolean' ? (patch[key] ? 1 : 0) : patch[key]);
  });
  if (entity === 'promotions' && Array.isArray(patch.productIds)) {
    sets.push('product_ids=?');
    args.push(JSON.stringify(patch.productIds));
  }
  const promotionExtraKeys = ['summary', 'description', 'image', 'imageTemplate'];
  const hasPromotionExtra = entity === 'promotions' && promotionExtraKeys.some(k => k in patch);
  const hasUserExtra = entity === 'users' && ['authorizedRegion', 'authorizedAreas'].some(k => k in patch);
  const hasCustomerExtra = entity === 'customers' && ['customerType', 'legalRepresentative'].some(k => k in patch);
  const hasLicenseExtra = entity === 'licenses' && ['documents', 'customerType', 'legalRepresentative'].some(k => k in patch);
  const passwordPatch = ((entity === 'users' || entity === 'customerAccounts') && patch.password)
    ? String(patch.password)
    : '';
  if (entity === 'users' && passwordPatch) {
    const minimum = process.env.NODE_ENV === 'production'
      ? Math.max(10, Number(process.env.PASSWORD_MIN_LENGTH || 10))
      : Math.max(6, Number(process.env.PASSWORD_MIN_LENGTH || 6));
    if (passwordPatch.length < minimum || passwordPatch.length > 128) {
      throw Object.assign(new Error('密码长度不符合安全要求'), { status: 400 });
    }
  }
  if (!sets.length && !passwordPatch && !hasPromotionExtra && !hasUserExtra && !hasCustomerExtra && !hasLicenseExtra) return;
  const current = db.prepare(`SELECT * FROM ${table[0]} WHERE ${table[1]}=?`).get(idValue);
  if (!current) throw Object.assign(new Error('记录不存在'), { status: 404 });
  if (hasPromotionExtra) {
    const extra = Object.assign(json(current.extra, {}), promotionExtra(patch));
    sets.push('extra=?');
    args.push(JSON.stringify(extra));
  }
  if (hasUserExtra) {
    const extra = Object.assign(json(current.extra, {}), userExtra(patch));
    sets.push('extra=?');
    args.push(JSON.stringify(extra));
  }
  if (hasCustomerExtra) {
    const currentExtra = json(current.extra, {});
    const extra = Object.assign(currentExtra, customerExtra(Object.assign({
      customerType: currentExtra.customerType,
      name: current.name
    }, patch)));
    sets.push('extra=?');
    args.push(JSON.stringify(extra));
  }
  if (hasLicenseExtra) {
    const currentExtra = json(current.extra, {});
    const licenseBody = Object.assign({
      customerType: patch.customerType || currentExtra.customerType || current.type,
      customerName: current.customer_name,
      legalRepresentative: patch.legalRepresentative || currentExtra.legalRepresentative
    }, patch);
    if (!Object.prototype.hasOwnProperty.call(patch, 'documents')) licenseBody.documents = currentExtra.documents || [];
    const extra = Object.assign(currentExtra, licenseExtra(licenseBody));
    sets.push('extra=?');
    args.push(JSON.stringify(extra));
  }
  if (entity === 'users' && passwordPatch) {
    sets.push('password_hash=?');
    args.push(hashPassword(passwordPatch));
  }
  if (entity === 'customerAccounts' && passwordPatch) {
    sets.push('password_hash=?');
    args.push(hashPassword(passwordPatch));
  }
  args.push(idValue);
  db.prepare(`UPDATE ${table[0]} SET ${sets.join(',')} WHERE ${table[1]}=?`).run(...args);
  if (entity === 'warehouses' && patch.name && patch.name !== current.name) {
    db.prepare('UPDATE products SET warehouse=? WHERE warehouse=?').run(patch.name, current.name);
  }
  if (entity === 'shippers') {
    const nextName = patch.name || current.name;
    const nextDelivery = patch.serviceType != null ? String(patch.serviceType) : current.service_type;
    if (nextName !== current.name) {
      db.prepare('UPDATE products SET shipper=?,delivery=?,updated_at=? WHERE shipper=?')
        .run(nextName, nextDelivery, now(), current.name);
    } else if (nextDelivery !== current.service_type) {
      db.prepare('UPDATE products SET delivery=?,updated_at=? WHERE shipper=?')
        .run(nextDelivery, now(), current.name);
    }
  }
  if (entity === 'pointsRules' && patch.status === 'ACTIVE') {
    db.prepare("UPDATE points_rules SET status='DRAFT' WHERE id<>?").run(idValue);
  }
  if (entity === 'customerAccounts' && patch.status === 'ACTIVE' && current.status !== 'ACTIVE') {
    const customer = db.prepare('SELECT * FROM customers WHERE id=?').get(current.customer_id);
    if (current.owner) {
      stmt.insertNotification.run({
        id: id('N'), user_id: current.owner, title: '药店注册成功通知',
        content: (customer ? customer.name : '药店') + '（' + current.county + '）已通过管理员审核，业务员现在可以选择该药店账户选品下单。',
        type: 'CUSTOMER_APPROVED', read: 0, created_at: now(), extra: '{}'
      });
    }
  }
  if (entity === 'promotions' && patch.status === 'ACTIVE') {
    const promotion = db.prepare('SELECT * FROM promotions WHERE id=?').get(idValue);
    if (promotion) {
      notifyActiveSalesmen('活动发布：' + promotion.title, promotion.rule, 'ACTIVITY');
    }
  }
  addAudit(actor, '更新' + entity, String(idValue), req, before, after);
  bumpVersion();
}

function removeTaskPhotoFiles(extra) {
  const photos = json(extra, {}).photos;
  if (!Array.isArray(photos)) return;
  photos.forEach(photo => {
    const fileId = s(photo && photo.id);
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(fileId)) return;
    const base = path.join(TASK_FILE_DIR, fileId);
    try {
      const meta = JSON.parse(fs.readFileSync(base + '.json', 'utf8'));
      const storageName = path.basename(s(meta.storageName));
      if (storageName) {
        try { fs.unlinkSync(path.join(TASK_FILE_DIR, storageName)); } catch (e) {}
      }
    } catch (e) {}
    try { fs.unlinkSync(base + '.json'); } catch (e) {}
  });
}

function removeEntity(entity, idValue, actor, role, req) {
  requireEntityRole(entity, role);
  const tableMap = {
    tasks: ['tasks', 'id'], giftProducts: ['gift_products', 'id'],
    promotions: ['promotions', 'id'], meetingReminders: ['meeting_reminders', 'id'],
    warehouses: ['warehouses', 'id'], shippers: ['shippers', 'id']
  };
  const table = tableMap[entity];
  if (!table) throw Object.assign(new Error('该实体不支持删除'), { status: 400 });
  const taskBeforeDelete = entity === 'tasks'
    ? db.prepare('SELECT * FROM tasks WHERE id=?').get(idValue)
    : null;
  const logisticsBeforeDelete = (entity === 'warehouses' || entity === 'shippers')
    ? db.prepare(`SELECT * FROM ${table[0]} WHERE ${table[1]}=?`).get(idValue)
    : null;
  const r = db.prepare(`DELETE FROM ${table[0]} WHERE ${table[1]}=?`).run(idValue);
  if (!r.changes) throw Object.assign(new Error('记录不存在'), { status: 404 });
  if (entity === 'warehouses' && logisticsBeforeDelete) {
    db.prepare("UPDATE products SET warehouse='',updated_at=? WHERE warehouse=?")
      .run(now(), logisticsBeforeDelete.name);
  }
  if (entity === 'shippers' && logisticsBeforeDelete) {
    db.prepare("UPDATE products SET shipper='',delivery='',updated_at=? WHERE shipper=?")
      .run(now(), logisticsBeforeDelete.name);
  }
  if (taskBeforeDelete) removeTaskPhotoFiles(taskBeforeDelete.extra);
  addAudit(actor, '删除' + entity, String(idValue), req, null, null);
  bumpVersion();
}

function demoSeedSets() {
  const seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
  const ids = (items, key) => new Set((Array.isArray(items) ? items : []).map(item => s(item && item[key])).filter(Boolean));
  return {
    users: ids(seed.users, 'username'),
    registrations: ids(seed.registrations, 'id'),
    customers: ids(seed.customers, 'id'),
    customerAccounts: ids(seed.customerAccounts, 'id'),
    licenses: ids(seed.licenses, 'id'),
    products: ids(seed.products, 'id'),
    warehouses: ids(seed.warehouses, 'id'),
    shippers: ids(seed.shippers, 'id'),
    promotions: ids(seed.promotions, 'id'),
    orders: ids(seed.orders, 'id'),
    orderNos: ids(seed.orders, 'orderNo'),
    payments: ids(seed.payments, 'id'),
    giftProducts: ids(seed.giftProducts, 'id'),
    redemptions: ids(seed.pointRedemptions, 'id'),
    meetingReminders: ids(seed.meetingReminders, 'id'),
    notifications: ids(seed.notifications, 'id'),
    paymentSubjects: ids(seed.paymentSubjects, 'id')
  };
}

function cleanDemoData(actor, req, apply) {
  const demo = demoSeedSets();
  const all = table => db.prepare(`SELECT * FROM ${table}`).all();
  const customers = all('customers');
  const customerAccounts = all('customer_accounts');
  const products = all('products');
  const orders = all('orders');
  const redemptions = all('point_redemptions');

  const demoCustomerIds = new Set(customers.filter(row => demo.customers.has(row.id)).map(row => row.id));
  const demoAccountIds = new Set(customerAccounts
    .filter(row => demo.customerAccounts.has(row.id) || demoCustomerIds.has(row.customer_id))
    .map(row => row.id));
  const demoOrderRows = orders.filter(row =>
    demo.orders.has(row.id) || demo.orderNos.has(row.order_no) ||
    demoCustomerIds.has(row.customer_id) || demo.users.has(row.salesman));
  const demoOrderIds = new Set(demoOrderRows.map(row => row.id));
  const demoOrderNos = new Set(demoOrderRows.map(row => row.order_no));
  const demoRedemptionIds = new Set(redemptions
    .filter(row => demo.redemptions.has(row.id) || demoAccountIds.has(row.account_id))
    .map(row => row.id));

  const candidates = {
    customers: customers.filter(row => demoCustomerIds.has(row.id)),
    customerAccounts: customerAccounts.filter(row => demoAccountIds.has(row.id)),
    licenses: all('licenses').filter(row => demo.licenses.has(row.id) || demoCustomerIds.has(row.customer_id)),
    products: products.filter(row => demo.products.has(row.id)),
    warehouses: all('warehouses').filter(row => demo.warehouses.has(row.id)),
    shippers: all('shippers').filter(row => demo.shippers.has(row.id)),
    promotions: all('promotions').filter(row => demo.promotions.has(row.id)),
    orders: demoOrderRows,
    payments: all('payments').filter(row => demo.payments.has(row.id) || demoOrderIds.has(row.order_id) || demoOrderNos.has(row.order_no)),
    shipments: all('shipments').filter(row => demoOrderIds.has(row.order_id)),
    refunds: all('refunds').filter(row => demoOrderIds.has(row.order_id)),
    inventoryMovements: all('inventory_movements').filter(row => demoOrderIds.has(row.order_id) || demo.products.has(row.product_id)),
    pointsLedgers: all('points_ledgers').filter(row =>
      demoAccountIds.has(row.account_id) || demoOrderNos.has(row.order_no) || demoRedemptionIds.has(row.redemption_id)),
    pointRedemptions: redemptions.filter(row => demoRedemptionIds.has(row.id)),
    notifications: all('notifications').filter(row => demo.notifications.has(row.id) || demo.users.has(row.user_id)),
    tasks: all('tasks').filter(row => {
      if (demo.users.has(row.owner)) return true;
      const extra = json(row.extra, {});
      return extra.customerId ? demoCustomerIds.has(extra.customerId) : false;
    }),
    meetingReminders: all('meeting_reminders').filter(row => demo.meetingReminders.has(row.id)),
    giftProducts: all('gift_products').filter(row => demo.giftProducts.has(row.id) && !redemptions.some(r => r.gift_id === row.id && !demoRedemptionIds.has(r.id))),
    paymentSubjects: all('payment_subjects').filter(row => demo.paymentSubjects.has(row.id)),
    registrations: all('registrations').filter(row => demo.registrations.has(row.id)),
    users: all('users').filter(row => demo.users.has(row.username) && row.username !== 'admin')
  };

  /* 如果剩余真实数据仍归属某个初始账号，则保留该账号，避免产生孤儿数据。 */
  const protectedUsers = new Set();
  const remainingCustomers = customers.filter(row => !demoCustomerIds.has(row.id));
  const remainingAccounts = customerAccounts.filter(row => !demoAccountIds.has(row.id));
  const remainingOrders = orders.filter(row => !demoOrderIds.has(row.id));
  const remainingTasks = candidates.tasks ? all('tasks').filter(row => !candidates.tasks.some(x => x.id === row.id)) : all('tasks');
  remainingCustomers.forEach(row => { if (demo.users.has(row.owner)) protectedUsers.add(row.owner); });
  remainingAccounts.forEach(row => { if (demo.users.has(row.owner)) protectedUsers.add(row.owner); });
  remainingOrders.forEach(row => { if (demo.users.has(row.salesman)) protectedUsers.add(row.salesman); });
  remainingTasks.forEach(row => { if (demo.users.has(row.owner)) protectedUsers.add(row.owner); });
  candidates.users = candidates.users.filter(row => !protectedUsers.has(row.username));

  const counts = Object.fromEntries(Object.entries(candidates).map(([key, rows]) => [key, rows.length]));
  const report = {
    mode: apply ? 'apply' : 'dry-run',
    counts,
    total: Object.values(counts).reduce((sum, count) => sum + count, 0),
    protectedUsers: Array.from(protectedUsers).sort(),
    preserved: {
      users: all('users').length - counts.users,
      customers: customers.length - counts.customers,
      customerAccounts: customerAccounts.length - counts.customerAccounts,
      orders: orders.length - counts.orders
    }
  };
  if (!apply) return report;

  const deleted = {};
  const tx = db.transaction(() => {
    const del = (table, key, rows, idKey) => {
      const ids = rows.map(row => row[idKey || 'id']).filter(Boolean);
      deleted[table] = 0;
      ids.forEach(itemId => {
        deleted[table] += db.prepare(`DELETE FROM ${table} WHERE ${key || 'id'}=?`).run(itemId).changes;
      });
    };
    del('shipments', 'order_id', candidates.shipments, 'order_id');
    del('refunds', 'order_id', candidates.refunds, 'order_id');
    del('payments', 'id', candidates.payments);
    del('inventory_movements', 'id', candidates.inventoryMovements);
    del('points_ledgers', 'id', candidates.pointsLedgers);
    del('point_redemptions', 'id', candidates.pointRedemptions);
    del('notifications', 'id', candidates.notifications);
    del('tasks', 'id', candidates.tasks);
    del('orders', 'id', candidates.orders);
    del('customer_accounts', 'id', candidates.customerAccounts);
    del('licenses', 'id', candidates.licenses);
    del('customers', 'id', candidates.customers);
    del('carts', 'username', all('carts').filter(row => demo.users.has(row.username)), 'username');
    del('user_settings', 'username', all('user_settings').filter(row => demo.users.has(row.username)), 'username');
    del('products', 'id', candidates.products);
    del('warehouses', 'id', candidates.warehouses);
    del('shippers', 'id', candidates.shippers);
    del('promotions', 'id', candidates.promotions);
    del('gift_products', 'id', candidates.giftProducts);
    del('meeting_reminders', 'id', candidates.meetingReminders);
    del('payment_subjects', 'id', candidates.paymentSubjects);
    del('registrations', 'id', candidates.registrations);
    del('users', 'username', candidates.users, 'username');
    addAudit(actor, '清理生产演示数据', 'demo-seed', req, report, deleted);
    bumpVersion();
  });
  tx();
  return Object.assign(report, { deleted });
}

function cleanAllBusinessData(actor, req, apply) {
  const businessTables = [
    'shipments', 'refunds', 'payments', 'payment_events', 'points_ledgers',
    'point_redemptions', 'notifications', 'tasks', 'inventory_movements',
    'order_items', 'orders', 'carts', 'user_settings', 'customer_accounts',
    'licenses', 'customers', 'products', 'warehouses', 'shippers',
    'promotions', 'gift_products',
    'meeting_reminders', 'payment_subjects', 'points_rules', 'registrations',
    'audit_logs'
  ];
  const counts = {};
  businessTables.forEach(table => {
    counts[table] = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
  });
  counts.users = db.prepare("SELECT COUNT(*) AS count FROM users WHERE username<>'admin'").get().count;

  const fileCounts = {};
  const countDir = dir => {
    if (!fs.existsSync(dir)) return 0;
    let count = 0;
    const walk = current => {
      fs.readdirSync(current, { withFileTypes: true }).forEach(entry => {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) count++;
      });
    };
    walk(dir);
    return count;
  };
  fileCounts.uploads = countDir(UPLOAD_DIR);
  fileCounts.licenseFiles = countDir(LICENSE_FILE_DIR);
  fileCounts.taskFiles = countDir(TASK_FILE_DIR);
  fileCounts.imagesIndex = fs.existsSync(IMAGES_DB) ? 1 : 0;

  const report = {
    mode: apply ? 'apply' : 'dry-run',
    scope: 'all-business',
    counts,
    files: fileCounts,
    total: Object.values(counts).reduce((sum, count) => sum + count, 0)
  };
  if (!apply) return report;

  const emptyDirectory = dir => {
    if (!fs.existsSync(dir)) return;
    fs.readdirSync(dir, { withFileTypes: true }).forEach(entry => {
      fs.rmSync(path.join(dir, entry.name), { recursive: true, force: true });
    });
  };

  const tx = db.transaction(() => {
    businessTables.forEach(table => db.prepare(`DELETE FROM ${table}`).run());
    db.prepare("DELETE FROM users WHERE username<>'admin'").run();
  });
  tx();

  emptyDirectory(UPLOAD_DIR);
  emptyDirectory(LICENSE_FILE_DIR);
  emptyDirectory(TASK_FILE_DIR);
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  fs.mkdirSync(LICENSE_FILE_DIR, { recursive: true });
  fs.mkdirSync(TASK_FILE_DIR, { recursive: true });
  const tempImages = IMAGES_DB + '.tmp';
  fs.writeFileSync(tempImages, '{}\n', 'utf8');
  fs.renameSync(tempImages, IMAGES_DB);

  addAudit(actor, '初始化生产业务数据', 'all-business', req, report, { ok: true });
  bumpVersion();
  return Object.assign(report, { cleared: true });
}

module.exports = {
  db, DB_FILE, now, today, id, hashPassword, verifyPassword, initialize, bootstrap,
  getVersion, getUpdatedAt, backupNow, bumpVersion, findUser, verifyUser, setUserPassword, addAudit,
  createRegistration, reviewRegistration, createOrder, reviewOrder, createPayment,
  createCustomerRegistration, qualificationTemplate,
  roleDefinitions, updateRoleDefinition, hasRolePermission, ROLE_PERMISSION_CATALOG,
  bulkImportProducts,
  confirmPayment, createRefund, rejectPayment, pickOrder, shipOrder, receiveOrder, reconcile, redeemGift, updateRedemption,
  setCart, setSettings, markNotificationRead, sendReminder, pricing, createEntity, updateEntity, removeEntity, cancelRedemption,
  getTask, submitTaskReport, reviewTask,
  ENTITY_PERMISSIONS, cleanDemoData, cleanAllBusinessData
};
