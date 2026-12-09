import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8129;
const CDP_PORT = 9364;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-reminder-picker-${process.pid}-${Date.now()}`);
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

async function login() {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: '12345' })
  });
  const body = await response.json();
  assert(response.ok && body.ok, `管理员登录失败: ${JSON.stringify(body)}`);
  return response.headers.get('set-cookie').split(';')[0];
}

async function state(cookie) {
  const response = await fetch(`${BASE}/api/state`, { headers: { Cookie: cookie } });
  const body = await response.json();
  assert(response.ok, `状态读取失败: ${JSON.stringify(body)}`);
  return body.data;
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

async function main() {
  await fs.mkdir(path.join(temp, 'data'), { recursive: true });
  await fs.mkdir(profile, { recursive: true });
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
  try {
    await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, '测试服务启动');
    const adminCookie = await login();
    edge = spawn(EDGE, [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--disable-gpu',
      '--window-size=430,900',
      'about:blank'
    ], { stdio: 'ignore', windowsHide: true });
    await waitFor(async () => {
      const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      return targets.find(target => target.type === 'page');
    }, '浏览器启动');
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    cdp = new Cdp(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 430, height: 900, deviceScaleFactor: 1, mobile: true
    });
    await cdp.send('Page.navigate', { url: `${BASE}/admin-mobile/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '手机管理端加载');
    await cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'12345'})}).then(r=>r.json())`);
    await cdp.send('Page.navigate', { url: `${BASE}/admin-mobile/index.html` });
    await waitFor(async () => {
      return cdp.eval(`document.readyState === 'complete' && window.__CLOUD_USER__ === 'admin' &&
        typeof window.__testNav === 'function'`);
    }, '手机管理端登录');

    await cdp.eval(`window.__testNav('reminders.edit', {mode:'new'})`);
    await waitFor(async () => !!(await cdp.eval(`document.getElementById('rm-form')`)), '新建提醒表单');
    let controls = await cdp.eval(`(() => {
      const form = document.getElementById('rm-form');
      const date = form.querySelector('[name="meetingDate"]');
      const clock = form.querySelector('[name="meetingClock"]');
      return {
        dateType: date?.type || '',
        dateValue: date?.value || '',
        clockTag: clock?.tagName || '',
        clockValue: clock?.value || '',
        clockOptions: clock?.options.length || 0,
        hasLegacyTime: !!form.querySelector('[name="time"]')
      };
    })()`);
    assert(controls.dateType === 'date', `会议日期不是日期选择器: ${JSON.stringify(controls)}`);
    assert(controls.clockTag === 'SELECT' && controls.clockOptions >= 48,
      `会议时间不是时间下拉选择: ${JSON.stringify(controls)}`);
    assert(!controls.hasLegacyTime, '仍存在旧的自由输入时间字段');
    const mobileClockOptions = controls.clockOptions;

    const dateValue = '2026-12-20';
    const clockValue = '09:30';
    const title = '时间选择器测试 ' + Date.now();
    await cdp.eval(`(() => {
      const form = document.getElementById('rm-form');
      form.querySelector('[name="topic"]').value = '会议测试';
      form.querySelector('[name="title"]').value = ${JSON.stringify(title)};
      form.querySelector('[name="meetingDate"]').value = ${JSON.stringify(dateValue)};
      form.querySelector('[name="meetingClock"]').value = ${JSON.stringify(clockValue)};
      form.querySelector('[name="content"]').value = '验证会议日期和时间均通过选择方式填写。';
      form.requestSubmit();
    })()`);
    const created = await waitFor(async () => {
      const data = await state(adminCookie);
      return data.meetingReminders.find(item => item.title === title);
    }, '保存会议提醒');
    assert(created.time === `${dateValue} ${clockValue}`, `保存后的会议时间错误: ${created.time}`);

    await cdp.eval(`window.__testNav('reminders.edit', {id:${JSON.stringify(created.id)}})`);
    await waitFor(async () => !!(await cdp.eval(`document.getElementById('rm-form')`)), '编辑提醒表单');
    controls = await cdp.eval(`(() => {
      const form = document.getElementById('rm-form');
      return {
        date: form.querySelector('[name="meetingDate"]').value,
        clock: form.querySelector('[name="meetingClock"]').value,
        selectedLabel: form.querySelector('[name="meetingClock"]').selectedOptions[0]?.textContent || ''
      };
    })()`);
    assert(controls.date === dateValue && controls.clock === clockValue && controls.selectedLabel === clockValue,
      `编辑时日期时间没有正确回显: ${JSON.stringify(controls)}`);

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false
    });
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => {
      return cdp.eval(`document.readyState === 'complete' && window.__CLOUD_USER__ === 'admin' &&
        typeof window.__testNav === 'function'`);
    }, '电脑管理端加载');
    await cdp.eval(`window.__testNav('reminders.edit', {mode:'new'})`);
    await waitFor(async () => !!(await cdp.eval(`document.getElementById('rm-form')`)), '电脑端新建提醒表单');
    const pcControls = await cdp.eval(`(() => {
      const form = document.getElementById('rm-form');
      return {
        dateType: form.querySelector('[name="meetingDate"]')?.type || '',
        clockTag: form.querySelector('[name="meetingClock"]')?.tagName || '',
        clockOptions: form.querySelector('[name="meetingClock"]')?.options.length || 0
      };
    })()`);
    assert(pcControls.dateType === 'date' && pcControls.clockTag === 'SELECT' && pcControls.clockOptions >= 48,
      `电脑端会议时间不是选择式: ${JSON.stringify(pcControls)}`);

    console.log(JSON.stringify({
      ok: true,
      mobileDatePicker: true,
      mobileTimeOptions: mobileClockOptions,
      savedTime: created.time,
      editValueRestored: true,
      desktopPickerMatches: true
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
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-reminder-picker-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && logs) process.stderr.write(logs.slice(-4000));
  }
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
