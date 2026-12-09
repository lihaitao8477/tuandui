import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PORT = 8099;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-qualification-${process.pid}-${Date.now()}`);
const dataDir = path.join(temp, 'data');
const uploadDir = path.join(temp, 'uploads');
const licenseDir = path.join(temp, 'license-files');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFor(fn, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      const result = await fn();
      if (result) return result;
    } catch (error) {
      last = error;
    }
    await sleep(120);
  }
  throw new Error(`${label}${last ? `: ${last.message}` : ''}`);
}

async function login(username, password) {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const body = await response.json();
  assert(response.ok && body.ok, `登录失败 ${username}: ${JSON.stringify(body)}`);
  return response.headers.get('set-cookie').split(';')[0];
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
  const type = response.headers.get('content-type') || '';
  const body = type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer());
  return { response, body };
}

async function upload(cookie, type, category, dataUrl, fileName) {
  const result = await api(cookie, '/api/license-files', {
    method: 'POST',
    body: JSON.stringify({ customerType: type, category, fileName, dataUrl })
  });
  assert(result.response.status === 201 && result.body.ok, `上传 ${category} 失败: ${JSON.stringify(result.body)}`);
  return result.body.document;
}

async function main() {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(uploadDir, { recursive: true });
  await fs.mkdir(licenseDir, { recursive: true });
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
      UPLOAD_DIR: uploadDir,
      LICENSE_FILE_DIR: licenseDir,
      ADMIN_PASSWORD: '12345',
      COOKIE_SECURE: '0',
      NO_GZIP: '1'
    }
  });
  let logs = '';
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });

  try {
    await waitFor(async () => {
      const response = await fetch(`${BASE}/api/health`);
      return response.ok;
    }, '测试服务启动');

    const salesmanCookie = await login('salesman', '12345');
    const adminCookie = await login('admin', '12345');
    const png = await fs.readFile(path.join(ROOT, 'deploy', 'public', 'salesman', 'icons', 'icon-192.png'));
    const dataUrl = 'data:image/png;base64,' + png.toString('base64');

    const pharmacyCategories = ['BUSINESS_LICENSE', 'DRUG_LICENSE', 'ID_FRONT', 'ID_BACK', 'RECEIVING_AUTHORIZATION'];
    const pharmacyDocs = [];
    for (const category of pharmacyCategories) {
      pharmacyDocs.push(await upload(salesmanCookie, 'PHARMACY', category, dataUrl, `${category}.png`));
    }
    const suffix = Date.now().toString().slice(-7);
    const pharmacyLogin = 'pharmtest' + suffix;
    let created = await api(salesmanCookie, '/api/customer-registrations', {
      method: 'POST',
      body: JSON.stringify({
        customerType: 'PHARMACY',
        name: '承德测试大药房',
        county: '双桥区',
        login: pharmacyLogin,
        password: '123456',
        contact: '测试联系人',
        phone: '13800001234',
        legalRepresentative: '测试负责人',
        licenseNo: '冀药监TEST0001',
        expire: '2028-12-31',
        address: '承德市双桥区测试路1号',
        documents: pharmacyDocs
      })
    });
    assert(created.response.status === 201 && created.body.ok, `药店注册失败: ${JSON.stringify(created.body)}`);
    assert(created.body.license.documents.length === 5, '药店电子资料未完整保存');
    assert(created.body.customer.customerType === 'PHARMACY', '药店主体类型未保存');

    const adminState = await api(adminCookie, '/api/state');
    const pharmacyLicense = adminState.body.data.licenses.find(item => item.id === created.body.licenseId);
    assert(pharmacyLicense && pharmacyLicense.documents.length === 5, '管理员端未同步药店资料包');
    assert(pharmacyLicense.documents.every(item => item.url.startsWith('/api/license-files/')), '资料下载地址缺失');

    const download = await api(adminCookie, pharmacyLicense.documents[0].url);
    assert(download.response.status === 200, '管理员下载药店资料失败');
    assert(download.response.headers.get('content-type') === 'image/png', '下载文件类型不正确');
    assert((download.response.headers.get('content-disposition') || '').startsWith('attachment;'), '下载响应未使用附件模式');
    assert(download.body.equals(png), '下载文件内容与上传文件不一致');
    const inline = await api(adminCookie, pharmacyLicense.documents[0].url + '?inline=1');
    assert((inline.response.headers.get('content-disposition') || '').startsWith('inline;'), '预览响应未使用内联模式');

    const anonymousDownload = await fetch(BASE + pharmacyLicense.documents[0].url);
    assert(anonymousDownload.status === 401, '未登录用户仍可下载客户资料');
    const reviewed = await api(adminCookie, '/api/entities/licenses/' + encodeURIComponent(pharmacyLicense.id), {
      method: 'PATCH',
      body: JSON.stringify({ status: 'ACTIVE', reviewedAt: new Date().toISOString(), note: '资料齐全' })
    });
    assert(reviewed.response.ok && reviewed.body.ok, '管理员审核药店资料失败');
    const reviewedState = await api(adminCookie, '/api/state');
    const reviewedLicense = reviewedState.body.data.licenses.find(item => item.id === pharmacyLicense.id);
    assert(reviewedLicense.status === 'ACTIVE', '审核状态未更新');
    assert(reviewedLicense.documents.length === 5, '审核后资质文件丢失');

    const clinicCategories = ['MEDICAL_LICENSE', 'ID_FRONT', 'ID_BACK', 'RECEIVING_AUTHORIZATION'];
    const clinicDocs = [];
    for (const category of clinicCategories) {
      clinicDocs.push(await upload(salesmanCookie, 'CLINIC', category, dataUrl, `clinic-${category}.png`));
    }
    const clinicLogin = 'clintest' + suffix;
    created = await api(salesmanCookie, '/api/customer-registrations', {
      method: 'POST',
      body: JSON.stringify({
        customerType: 'CLINIC',
        name: '承德测试诊所',
        county: '双流区',
        login: clinicLogin,
        password: '123456',
        contact: '诊所联系人',
        phone: '13800005678',
        legalRepresentative: '诊所负责人',
        licenseNo: '冀医执TEST0001',
        expire: '2029-06-30',
        address: '承德市双流区测试路2号',
        documents: clinicDocs
      })
    });
    assert(created.response.status !== 201, '非承德地区应被拒绝');

    created = await api(salesmanCookie, '/api/customer-registrations', {
      method: 'POST',
      body: JSON.stringify({
        customerType: 'CLINIC',
        name: '承德测试诊所',
        county: '双桥区',
        login: clinicLogin,
        password: '123456',
        contact: '诊所联系人',
        phone: '13800005678',
        legalRepresentative: '诊所负责人',
        licenseNo: '冀医执TEST0001',
        expire: '2029-06-30',
        address: '承德市双桥区测试路2号',
        documents: clinicDocs
      })
    });
    assert(created.response.status === 201 && created.body.ok, `诊所注册失败: ${JSON.stringify(created.body)}`);
    assert(created.body.license.customerType === 'CLINIC', '诊所主体类型未保存');
    assert(created.body.license.documents.length === 4, '诊所电子资料未完整保存');

    console.log(JSON.stringify({
      ok: true,
      pharmacyLicenseId: pharmacyLicense.id,
      pharmacyDocuments: pharmacyLicense.documents.length,
      clinicLicenseId: created.body.licenseId,
      clinicDocuments: created.body.license.documents.length,
      adminDownloadBytes: download.body.length,
      anonymousDownloadStatus: anonymousDownload.status
    }, null, 2));
  } finally {
    try { server.kill(); } catch {}
    await sleep(500);
    const resolvedTmp = path.resolve(os.tmpdir());
    const resolved = path.resolve(temp);
    if (resolved.startsWith(resolvedTmp + path.sep) && path.basename(resolved).startsWith('codex-qualification-')) {
      await fs.rm(resolved, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && logs) process.stderr.write(logs.slice(-4000));
  }
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
