import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8119;
const CDP_PORT = 9354;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-visit-task-${process.pid}-${Date.now()}`);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const photoDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zq3sAAAAASUVORK5CYII=';

function localDateTime(date) {
  const pad = value => String(value).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    'T' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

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
    await sleep(150);
  }
  throw new Error(`${label}${last ? `: ${last.message}` : ''}`);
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
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result.value;
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

async function loginApi(username, password = '12345') {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const body = await response.json();
  assert(response.ok && body.ok, `API 登录失败 ${username}: ${JSON.stringify(body)}`);
  return response.headers.get('set-cookie').split(';')[0];
}

async function api(cookie, pathname) {
  const response = await fetch(BASE + pathname, { headers: { Cookie: cookie } });
  const body = await response.json();
  assert(response.ok, `接口失败 ${pathname}: ${JSON.stringify(body)}`);
  return body;
}

async function apiPost(cookie, pathname, data) {
  const response = await fetch(BASE + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(data)
  });
  const body = await response.json();
  assert(response.ok && body.ok, `接口失败 ${pathname}: ${JSON.stringify(body)}`);
  return body;
}

async function browserLogin(cdp, username, pagePath, readyText) {
  await cdp.send('Page.navigate', { url: BASE + pagePath });
  await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', `${pagePath} 加载`);
  const login = await cdp.eval(`fetch('/api/auth/login',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({username:${JSON.stringify(username)},password:'12345'})
  }).then(async response=>({status:response.status,body:await response.json()}))`);
  assert(login.status === 200 && login.body.ok, `${username} 浏览器登录失败`);
  await cdp.send('Page.navigate', { url: BASE + pagePath });
  await waitFor(async () => {
    const state = await cdp.eval(`({user:window.__CLOUD_USER__||'',text:document.body.innerText,ready:document.readyState})`);
    return state.ready === 'complete' && state.user === username && state.text.includes(readyText);
  }, `${username} 页面就绪`);
}

async function logout(cdp) {
  await cdp.eval(`fetch('/api/auth/logout',{method:'POST'}).then(response=>response.json())`);
}

async function main() {
  await fs.mkdir(path.join(temp, 'data'), { recursive: true });
  const source = new Database(path.join(ROOT, 'deploy', 'data', 'medical.sqlite'), { readonly: true });
  await source.backup(path.join(temp, 'data', 'medical.sqlite'));
  source.close();

  const server = spawn(process.execPath, ['deploy/server.js'], {
    cwd: ROOT,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR: path.join(temp, 'data'),
      DB_FILE: path.join(temp, 'data', 'medical.sqlite'),
      UPLOAD_DIR: path.join(temp, 'uploads'),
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

  let edge;
  let cdp;
  const runtimeErrors = [];
  try {
    await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, '测试服务启动');
    const adminCookie = await loginApi('admin');
    const initial = await api(adminCookie, '/api/state');
    const customers = initial.data.customers.filter(customer => customer.status !== 'INACTIVE');
    const salesmen = initial.data.users.filter(user =>
      user.role === 'salesman' && user.status !== 'DISABLED' &&
      customers.some(customer => customer.county === user.county)
    );
    const known = new Set(['salesman', 'wangjg', 'chenli', 'liuwei', 'zhaomin']);
    const owner = salesmen.find(user => known.has(user.username)) || salesmen[0];
    const customer = owner && customers.find(item => item.county === owner.county);
    assert(owner && customer, '没有可用于测试的业务经理和同县区药店/诊所');

    edge = spawn(EDGE, [
      '--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${path.join(temp, 'browser')}`,
      '--no-first-run', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,1000', 'about:blank'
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
    cdp.on('Runtime.exceptionThrown', event => {
      runtimeErrors.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text || 'unknown');
    });

    await browserLogin(cdp, 'admin', '/admin-pc/index.html', '经营概览');
    await cdp.eval(`window.__testNav('tasks')`);
    await waitFor(async () => cdp.eval(`Boolean(document.getElementById('task-assign'))`), '拜访任务页面');
    await cdp.eval(`document.getElementById('task-assign').click()`);
    await waitFor(async () => cdp.eval(`Boolean(document.querySelector('#global-modal #task-owner'))`), '派单弹窗');
    const note = '自动化拜访任务-' + Date.now();
    await cdp.eval(`(() => {
      const owner = document.querySelector('#task-owner');
      owner.value = ${JSON.stringify(owner.username)};
      owner.dispatchEvent(new Event('change', {bubbles:true}));
      const customer = document.querySelector('#task-customer');
      customer.value = ${JSON.stringify(customer.id)};
      customer.dispatchEvent(new Event('change', {bubbles:true}));
      document.querySelector('#task-note').value = ${JSON.stringify(note)};
    })()`);
    await cdp.eval(`document.querySelector('#global-modal [data-ok]').click()`);
    const created = await waitFor(async () => {
      const state = await api(adminCookie, '/api/state');
      return state.data.tasks.find(task => task.note === note);
    }, '后台派发拜访任务');
    assert(created.owner === owner.username, '任务负责人不正确');
    assert(created.customer === customer.name && created.customerId === customer.id, '任务拜访对象不正确');
    assert(created.scheduledAt, '任务没有指定到达时间');

    await logout(cdp);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 430, height: 900, deviceScaleFactor: 1, mobile: true
    });
    await browserLogin(cdp, owner.username, '/salesman/index.html', '工作台');
    await cdp.eval(`window.__testNav('home.tasks')`);
    await waitFor(async () => cdp.eval(`Boolean(document.querySelector('[data-nav*="${created.id}"]'))`), '业务员收到拜访任务');
    const liveTitle = '实时派单验证-' + Date.now();
    const liveScheduledAt = localDateTime(new Date());
    const liveCreate = await apiPost(adminCookie, '/api/entities/tasks', {
      title: liveTitle,
      type: '到店拜访',
      owner: owner.username,
      customer: customer.name,
      customerId: customer.id,
      customerType: customer.customerType || 'PHARMACY',
      county: customer.county,
      date: liveScheduledAt.replace('T', ' '),
      scheduledAt: liveScheduledAt,
      status: '待执行',
      note: '验证无需刷新即可收到新任务'
    });
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes(liveTitle), '业务员页面实时收到后台新任务', 12000);
    const reminderState = await cdp.eval(`(() => {
      const dock = document.querySelector('.salesman-reminder-dock');
      return {
        text: dock?.innerText || '',
        hasVisitTrack: !!dock?.querySelector('.salesman-reminder-row.visit .salesman-reminder-track'),
        hasMeetingTrack: !!dock?.querySelector('.salesman-reminder-row.meeting .salesman-reminder-track'),
        visitScrolling: !!dock?.querySelector('.salesman-reminder-row.visit .salesman-reminder-track.scrolling')
      };
    })()`);
    assert(reminderState.hasVisitTrack && reminderState.hasMeetingTrack, '业务员底部缺少拜访或开会提醒');
    assert(reminderState.text.includes(liveTitle), '新拜访任务没有进入底部滚动提醒: ' + JSON.stringify(reminderState));
    assert(reminderState.visitScrolling, '多条拜访提醒没有启用滚动');
    const liveState = await api(adminCookie, '/api/state');
    const liveTask = liveState.data.tasks.find(task => task.id === liveCreate.id || task.title === liveTitle);
    assert(liveTask, '实时派发任务没有保存');
    const earlyCreate = await apiPost(adminCookie, '/api/entities/tasks', {
      title: '提前汇报拦截-' + Date.now(),
      type: '到店拜访',
      owner: owner.username,
      customer: customer.name,
      customerId: customer.id,
      customerType: customer.customerType || 'PHARMACY',
      county: customer.county,
      date: localDateTime(new Date(Date.now() + 60 * 1000)).replace('T', ' '),
      scheduledAt: localDateTime(new Date(Date.now() + 60 * 1000)),
      status: '待执行',
      note: '验证不能早于计划到达时间提交'
    });
    const earlySession = await loginApi(owner.username);
    const earlyResponse = await fetch(`${BASE}/api/tasks/${encodeURIComponent(earlyCreate.id)}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: earlySession },
      body: JSON.stringify({ report: '提前汇报', photos: [photoDataUrl] })
    });
    const earlyBody = await earlyResponse.json();
    assert(earlyResponse.status === 409 && /提前|指定/.test(earlyBody.error || ''), '服务端没有拦截提前到店汇报');
    await cdp.eval(`window.__testNav(${JSON.stringify('home.tasks.detail?id=' + liveTask.id)})`);
    await waitFor(async () => cdp.eval(`Boolean(document.getElementById('task-photo'))`), '业务员到店汇报表单');
    await cdp.eval(`(() => {
      const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zq3sAAAAASUVORK5CYII=';
      const bytes = Uint8Array.from(atob(base64), value => value.charCodeAt(0));
      const file = new File([bytes], 'visit-proof.png', {type:'image/png'});
      const transfer = new DataTransfer();
      transfer.items.add(file);
      const input = document.getElementById('task-photo');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', {bubbles:true}));
      document.getElementById('task-report').value = '已到达门店，核实陈列和库存，店主确认近期有订货需求。';
    })()`);
    await waitFor(async () => cdp.eval(`Boolean(document.querySelector('#task-photo-preview img'))`), '现场照片预览');
    const photoFrame = await cdp.eval(`(() => {
      const frame = document.getElementById('task-photo-preview');
      const remove = document.getElementById('task-photo-remove');
      return {height:frame.getBoundingClientRect().height, hasRemove:!!remove};
    })()`);
    assert(photoFrame.height >= 220, `现场照片框太小: ${photoFrame.height}`);
    assert(photoFrame.hasRemove, '现场照片旁没有删除按钮');
    await cdp.eval(`document.getElementById('task-photo-remove').click()`);
    await waitFor(async () => {
      const state = await cdp.eval(`({
        hasImage:!!document.querySelector('#task-photo-preview img'),
        hasDelete:!!document.getElementById('task-photo-remove'),
        status:document.getElementById('task-photo-status').innerText
      })`);
      return !state.hasImage && !state.hasDelete && state.status.includes('重新拍照') ? state : null;
    }, '删除现场照片并恢复大取景框');
    await cdp.eval(`(() => {
      const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zq3sAAAAASUVORK5CYII=';
      const bytes = Uint8Array.from(atob(base64), value => value.charCodeAt(0));
      const file = new File([bytes], 'visit-proof-retake.png', {type:'image/png'});
      const transfer = new DataTransfer();
      transfer.items.add(file);
      const input = document.getElementById('task-photo');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', {bubbles:true}));
    })()`);
    await waitFor(async () => cdp.eval(`Boolean(document.querySelector('#task-photo-preview img'))`), '删除后重新拍照');
    await cdp.eval(`document.getElementById('task-submit').click()`);
    const submitted = await waitFor(async () => {
      const state = await api(adminCookie, '/api/state');
      const task = state.data.tasks.find(item => item.id === liveTask.id);
      return task && task.status === '待审核' && task.photos?.length ? task : null;
    }, '业务员提交到店汇报和照片');
    assert(submitted.report.includes('已到达门店'), '拜访汇报没有同步');
    assert(submitted.arrivedAt && submitted.submittedAt, '到达或提交时间没有登记');
    await waitFor(async () => {
      return cdp.eval(`(() => {
        const image = document.querySelector('.mobile-scroll img[alt="拜访现场照片1"]');
        return !!image && image.complete && image.naturalWidth > 0;
      })()`);
    }, '业务员端重新加载已提交现场照片');

    const salesmanCookie = await loginApi(owner.username);
    const imageResponse = await fetch(BASE + submitted.photos[0].url, { headers: { Cookie: salesmanCookie } });
    assert(imageResponse.ok && /^image\//.test(imageResponse.headers.get('content-type') || ''), '现场照片无法通过权限校验读取');

    await logout(cdp);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false
    });
    await browserLogin(cdp, 'admin', '/admin-pc/index.html', '经营概览');
    await cdp.eval(`window.__testNav(${JSON.stringify('tasks.detail?id=' + liveTask.id)})`);
    await waitFor(async () => {
      return cdp.eval(`(() => {
        const image = document.querySelector('.admin-content img[alt="现场照片1"]');
        return !!image && image.complete && image.naturalWidth > 0;
      })()`);
    }, '后台加载现场照片');
    const detailText = await cdp.eval(`document.querySelector('.admin-content').innerText`);
    assert(detailText.includes(submitted.report) && detailText.includes('现场照片凭证'), '后台没有显示汇报或照片凭证');
    await cdp.eval(`document.getElementById('task-complete').click()`);
    await waitFor(async () => cdp.eval(`Boolean(document.querySelector('#global-modal #task-review-note'))`), '管理员审核弹窗');
    await cdp.eval(`document.querySelector('#task-review-note').value='照片和汇报已核验'; document.querySelector('#global-modal [data-ok]').click()`);
    const completed = await waitFor(async () => {
      const state = await api(adminCookie, '/api/state');
      const task = state.data.tasks.find(item => item.id === liveTask.id);
      return task && task.status === '已完成' ? task : null;
    }, '管理员确认拜访完成');
    assert(completed.reviewNote === '照片和汇报已核验', '管理员审核意见没有保存');
    await waitFor(async () => {
      return cdp.eval(`document.querySelector('.admin-content h1')?.textContent.trim() === '拜访与任务' &&
        document.querySelector('.nav-item.on')?.dataset.nav === 'tasks'`);
    }, '任务审核后返回任务列表');
    await waitFor(async () => cdp.eval(`Boolean(document.querySelector('[data-task-delete="${liveTask.id}"]'))`), '任务列表删除按钮');
    await cdp.eval(`document.querySelector('[data-task-delete="${liveTask.id}"]').click()`);
    await waitFor(async () => cdp.eval(`Boolean(document.querySelector('#global-modal [data-ok]'))`), '删除任务确认框');
    await cdp.eval(`document.querySelector('#global-modal [data-ok]').click()`);
    await waitFor(async () => {
      const state = await api(adminCookie, '/api/state');
      return !state.data.tasks.some(task => task.id === liveTask.id);
    }, '后台删除拜访任务');
    const deletedPhoto = await fetch(BASE + completed.photos[0].url, { headers: { Cookie: adminCookie } });
    assert(deletedPhoto.status === 404, '删除任务后现场照片文件仍然存在');
    assert(runtimeErrors.length === 0, `页面运行时异常: ${runtimeErrors.join(' | ')}`);

    console.log(JSON.stringify({
      ok: true,
      taskId: liveTask.id,
      owner: owner.username,
      customer: customer.name,
      scheduledAt: created.scheduledAt,
      status: completed.status,
      photos: completed.photos.length,
      arrivedAt: completed.arrivedAt,
      reviewedAt: completed.reviewedAt,
      earlySubmissionBlocked: true,
      deletedWithPhotoCleanup: true
    }, null, 2));
  } finally {
    if (cdp) {
      try { await cdp.send('Browser.close'); } catch {}
      cdp.close();
    }
    try { edge?.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(500);
    const tmp = path.resolve(os.tmpdir());
    const target = path.resolve(temp);
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-visit-task-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && logs) process.stderr.write(logs.slice(-5000));
  }
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
