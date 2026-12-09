import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8100;
const CDP_PORT = 9334;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-qual-ui-${process.pid}-${Date.now()}`);
const dataDir = path.join(temp, 'data');
const uploadDir = path.join(temp, 'uploads');
const licenseDir = path.join(temp, 'license-files');
const profile = path.join(temp, 'browser');
const screenshots = path.join(os.tmpdir(), `codex-qual-ui-shots-${process.pid}-${Date.now()}`);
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

async function loginApi(username) {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: '12345' })
  });
  const body = await response.json();
  assert(response.ok && body.ok, `API 登录失败: ${username}`);
  return response.headers.get('set-cookie').split(';')[0];
}

async function upload(cookie, customerType, category, dataUrl) {
  const result = await api(cookie, '/api/license-files', {
    method: 'POST',
    body: JSON.stringify({ customerType, category, fileName: category + '.png', dataUrl })
  });
  assert(result.response.status === 201 && result.body.ok, `上传失败: ${category}`);
  return result.body.document;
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
      expression, awaitPromise: true, returnByValue: true, userGesture: true
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

async function clickNav(cdp, nav, text) {
  const clicked = await cdp.eval(`(() => {
    const nodes = Array.from(document.querySelectorAll('[data-nav="${nav}"]'));
    const visible = nodes.filter(el => el.offsetParent !== null);
    const node = ${text ? `visible.find(el => el.innerText.includes(${JSON.stringify(text)}))` : 'visible[0]'};
    if (!node) return false;
    node.click();
    return true;
  })()`);
  assert(clicked, `找不到导航 ${nav}${text ? ` / ${text}` : ''}`);
  await sleep(250);
}

async function loginPage(cdp, username) {
  const login = await cdp.eval(`fetch('/api/auth/login', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({username: ${JSON.stringify(username)}, password: '12345'})
  }).then(async r => ({status: r.status, body: await r.json()}))`);
  assert(login.status === 200 && login.body.ok, `页面登录失败: ${JSON.stringify(login)}`);
}

async function screenshot(cdp, name) {
  const result = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const file = path.join(screenshots, name + '.png');
  await fs.writeFile(file, Buffer.from(result.data, 'base64'));
  return file;
}

async function main() {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(uploadDir, { recursive: true });
  await fs.mkdir(licenseDir, { recursive: true });
  await fs.mkdir(profile, { recursive: true });
  await fs.mkdir(screenshots, { recursive: true });
  const source = new Database(path.join(ROOT, 'deploy', 'data', 'medical.sqlite'), { readonly: true });
  await source.backup(path.join(dataDir, 'medical.sqlite'));
  source.close();

  const server = spawn(process.execPath, ['deploy/server.js'], {
    cwd: ROOT,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, PORT: String(PORT), DATA_DIR: dataDir, UPLOAD_DIR: uploadDir,
      LICENSE_FILE_DIR: licenseDir, ADMIN_PASSWORD: '12345', COOKIE_SECURE: '0', NO_GZIP: '1'
    }
  });
  let serverLogs = '';
  server.stdout.on('data', chunk => { serverLogs += chunk; });
  server.stderr.on('data', chunk => { serverLogs += chunk; });
  let edge;
  let cdp;
  const runtimeErrors = [];

  try {
    await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, '测试服务启动');
    const salesCookie = await loginApi('salesman');
    const png = await fs.readFile(path.join(ROOT, 'deploy', 'public', 'salesman', 'icons', 'icon-192.png'));
    const dataUrl = 'data:image/png;base64,' + png.toString('base64');
    const suffix = Date.now().toString().slice(-7);

    const pharmacyDocs = [];
    for (const category of ['BUSINESS_LICENSE','DRUG_LICENSE','ID_FRONT','ID_BACK','RECEIVING_AUTHORIZATION']) {
      pharmacyDocs.push(await upload(salesCookie, 'PHARMACY', category, dataUrl));
    }
    let created = await api(salesCookie, '/api/customer-registrations', {
      method: 'POST',
      body: JSON.stringify({
        customerType: 'PHARMACY', name: '承德界面测试大药房', county: '双桥区',
        login: 'uipharm' + suffix, password: '123456', contact: '界面联系人',
        phone: '13800009991', legalRepresentative: '药店负责人', licenseNo: '冀药监UI0001',
        expire: '2028-11-30', address: '承德市双桥区界面路1号', documents: pharmacyDocs
      })
    });
    assert(created.response.status === 201, `界面测试药店创建失败: ${JSON.stringify(created.body)}`);
    const pharmacyId = created.body.licenseId;

    const clinicDocs = [];
    for (const category of ['MEDICAL_LICENSE','ID_FRONT','ID_BACK','RECEIVING_AUTHORIZATION']) {
      clinicDocs.push(await upload(salesCookie, 'CLINIC', category, dataUrl));
    }
    created = await api(salesCookie, '/api/customer-registrations', {
      method: 'POST',
      body: JSON.stringify({
        customerType: 'CLINIC', name: '承德界面测试诊所', county: '双桥区',
        login: 'uiclinic' + suffix, password: '123456', contact: '诊所联系人',
        phone: '13800009992', legalRepresentative: '诊所负责人', licenseNo: '冀医执UI0001',
        expire: '2029-10-31', address: '承德市双桥区界面路2号', documents: clinicDocs
      })
    });
    assert(created.response.status === 201, `界面测试诊所创建失败: ${JSON.stringify(created.body)}`);
    const clinicId = created.body.licenseId;

    edge = spawn(EDGE, [
      '--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`,
      '--no-first-run', '--disable-gpu', '--hide-scrollbars', '--window-size=1280,900', 'about:blank'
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

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 1, mobile: true });
    await cdp.send('Page.navigate', { url: `${BASE}/admin-mobile/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '手机管理端加载');
    await loginPage(cdp, 'admin');
    await cdp.send('Page.navigate', { url: `${BASE}/admin-mobile/index.html` });
    await waitFor(async () => {
      const state = await cdp.eval(`({user: window.__CLOUD_USER__, text: document.body.innerText})`);
      return state.user === 'admin' && state.text.includes('快捷审批');
    }, '手机管理端登录');
    await clickNav(cdp, 'approvals.license');
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('承德界面测试大药房'), '手机端资质列表');
    await clickNav(cdp, 'approvals.license.detail?id=' + pharmacyId);
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('收货委托书/提货授权书'), '手机端药店资料详情');
    let text = await cdp.eval('document.body.innerText');
    for (const expected of ['药店', '营业执照', '药品经营许可证', '身份证复印件', '收货委托书/提货授权书', '预览', '下载', '复制']) {
      assert(text.includes(expected), `手机端资质详情缺少“${expected}”`);
    }
    assert((await cdp.eval('document.querySelectorAll("[data-copy-doc]").length')) >= 5, '手机端复制链接按钮不足');
    const mobileShot = await screenshot(cdp, 'mobile-pharmacy-documents');
    await cdp.eval(`document.querySelector('[data-preview-trigger]').click()`);
    await waitFor(async () => await cdp.eval(`Boolean(document.querySelector('#global-modal .document-preview-image'))`), '手机端资料放大预览');
    await cdp.eval(`document.querySelector('[data-zoom-in]').click()`);
    assert((await cdp.eval(`document.querySelector('.document-preview-image').style.transform`)) === 'scale(1.25)', '资料放大按钮未生效');
    const previewShot = await screenshot(cdp, 'mobile-document-preview');
    await cdp.eval(`document.querySelector('#global-modal [data-close]').click()`);

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => {
      const state = await cdp.eval(`({user: window.__CLOUD_USER__, text: document.body.innerText})`);
      return state.user === 'admin' && state.text.includes('经营概览');
    }, '电脑管理端登录');
    await clickNav(cdp, 'licenses');
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('承德界面测试诊所'), '电脑端资质列表');
    text = await cdp.eval('document.body.innerText');
    assert(text.includes('诊所') && text.includes('4/4 必备'), '电脑端未正确显示诊所及资料完整度');
    await clickNav(cdp, 'licenses.detail?id=' + clinicId);
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('医疗机构执业许可证'), '电脑端诊所详情');
    text = await cdp.eval('document.body.innerText');
    for (const expected of ['诊所', '医疗机构执业许可证或诊所备案证', '负责人身份证复印件', '收货委托书/提货授权书', '预览', '下载', '复制']) {
      assert(text.includes(expected), `电脑端资质详情缺少“${expected}”`);
    }
    const pcShot = await screenshot(cdp, 'pc-clinic-documents');

    await cdp.eval(`fetch('/api/auth/logout', {method:'POST'}).then(r => r.json())`);
    await cdp.send('Page.navigate', { url: `${BASE}/salesman/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '业务员端加载');
    await loginPage(cdp, 'salesman');
    await cdp.send('Page.navigate', { url: `${BASE}/salesman/index.html` });
    await waitFor(async () => {
      const state = await cdp.eval(`({user: window.__CLOUD_USER__, text: document.body.innerText})`);
      return state.user === 'salesman' && state.text.includes('客户注册');
    }, '业务员端登录');
    await clickNav(cdp, 'customers.register');
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('药店 / 诊所注册'), '客户注册页');
    await cdp.eval(`document.getElementById('reg-new').click()`);
    await waitFor(async () => (await cdp.eval('document.getElementById("qualification-upload-root") !== null')), '资质上传区');
    text = await cdp.eval('document.body.innerText');
    const registrationLabels = await cdp.eval(`Array.from(document.querySelectorAll('#reg-form .field label')).map(el => el.innerText.trim())`);
    for (const removed of ['药店账户编号', '法定代表人或负责人', '主许可证编号', '证照有效期至', '经营地址', '初始登录密码']) {
      assert(!registrationLabels.includes(removed), `业务员端注册表单仍显示“${removed}”`);
    }
    assert(registrationLabels.some(label => label.startsWith('药店或诊所名称')) &&
      registrationLabels.some(label => label.startsWith('日常联系人')) &&
      registrationLabels.some(label => label.startsWith('联系电话')), '业务员端注册表单基础字段不完整');
    assert(text.includes('药店注册资料清单') && text.includes('收货委托书/提货授权书'), '业务员端未显示药店必备资料');
    const pharmacyInputs = await cdp.eval('document.querySelectorAll("[data-qdoc-input]").length');
    assert(pharmacyInputs === 6, `药店上传项数量错误: ${pharmacyInputs}`);
    await cdp.eval(`(() => {
      const s = document.querySelector('[name="customerType"]');
      s.value = 'CLINIC';
      s.dispatchEvent(new Event('change', {bubbles:true}));
    })()`);
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('诊所注册资料清单'), '诊所资料清单切换');
    text = await cdp.eval('document.body.innerText');
    assert(text.includes('医疗机构执业许可证') && text.includes('4 项必备'), '诊所资料清单或必备数量错误');
    const salesmanShot = await screenshot(cdp, 'salesman-qualification-upload');

    assert(runtimeErrors.length === 0, `前端运行时异常: ${runtimeErrors.join(' | ')}`);
    console.log(JSON.stringify({
      ok: true,
      mobileShot,
      previewShot,
      pcShot,
      salesmanShot,
      pharmacyUploadSlots: pharmacyInputs,
      adminDocumentsVerified: true,
      clinicChecklistVerified: true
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
    if (resolved.startsWith(resolvedTmp + path.sep) && path.basename(resolved).startsWith('codex-qual-ui-')) {
      await fs.rm(resolved, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && serverLogs) process.stderr.write(serverLogs.slice(-4000));
  }
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
