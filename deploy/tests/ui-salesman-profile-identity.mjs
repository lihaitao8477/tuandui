import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8125;
const CDP_PORT = 9360;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-profile-identity-${process.pid}-${Date.now()}`);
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

async function api(pathname, options = {}, cookie = '') {
  const response = await fetch(BASE + pathname, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {})
    }
  });
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch (error) {
    throw new Error(`接口返回非 JSON ${pathname} (${response.status}): ${text.slice(0, 300)}`);
  }
  assert(response.ok, `接口失败 ${pathname}: ${JSON.stringify(body)}`);
  return { response, body };
}

async function login(username, password) {
  const result = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password })
  });
  return result.response.headers.get('set-cookie').split(';')[0];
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
    const adminCookie = await login('admin', '12345');
    const suffix = String(Date.now()).slice(-7);
    const username = `profile${suffix}`;
    const password = 'ProfileTest!2026';
    const person = {
      username,
      password,
      name: '赵审核',
      phone: `139${suffix}10`.slice(0, 11),
      county: '兴隆县',
      team: '兴隆审核组'
    };

    const registered = await api('/api/register', {
      method: 'POST',
      body: JSON.stringify(person)
    });
    const registrationId = registered.body.registration.id;
    await api(`/api/registrations/${encodeURIComponent(registrationId)}/review`, {
      method: 'POST',
      body: JSON.stringify({ status: 'APPROVED', note: '资料审核通过' })
    }, adminCookie);

    const userCookie = await login(username, password);
    const state = await api('/api/state', {}, userCookie);
    const approvedUser = state.body.data.users.find(item => item.username === username);
    assert(approvedUser && approvedUser.status === 'ACTIVE', '审核通过的业务员账号未生效');
    assert(approvedUser.name === person.name && approvedUser.county === person.county,
      `服务器账号资料与注册资料不一致: ${JSON.stringify(approvedUser)}`);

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
    await cdp.send('Page.navigate', { url: `${BASE}/salesman/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '业务员端加载');
    await cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:${JSON.stringify(username)},password:${JSON.stringify(password)}})}).then(r=>r.json())`);
    await cdp.send('Page.navigate', { url: `${BASE}/salesman/index.html` });
    await waitFor(async () => {
      const value = await cdp.eval(`({user:window.__CLOUD_USER__,text:document.body.innerText})`);
      return value.user === username && value.text.includes('快捷入口');
    }, '审核通过账号登录');

    await cdp.eval(`window.__testNav('profile')`);
    await waitFor(async () => (await cdp.eval('document.body.innerText')).includes('账号设置'), '我的页面');
    const profileView = await cdp.eval(`(() => {
      const hero = document.querySelector('.hero');
      return {
        text: hero?.innerText || '',
        avatar: hero?.querySelector('.avatar')?.textContent || ''
      };
    })()`);
    assert(profileView.text.includes(person.name), `我的页面姓名不是当前审核通过账号: ${profileView.text}`);
    assert(profileView.text.includes(username), `我的页面登录账号错误: ${profileView.text}`);
    assert(profileView.text.includes(person.county) && profileView.text.includes(person.team),
      `我的页面县区或团队错误: ${profileView.text}`);
    assert(profileView.avatar.trim() === person.name.slice(0, 1),
      `我的页面头像不是当前账号姓名首字: ${profileView.avatar}`);
    assert(!profileView.text.includes('张明远'), '我的页面仍显示演示业务员张明远');

    await cdp.eval(`window.__testNav('profile.settings')`);
    await waitFor(async () => !!(await cdp.eval(`document.getElementById('set-profile')`)), '个人资料页面');
    const settings = await cdp.eval(`(() => {
      const form = document.getElementById('set-profile');
      return {
        name: form.elements.namedItem('name').value,
        phone: form.elements.namedItem('phone').value,
        team: form.elements.namedItem('team').value
      };
    })()`);
    assert(settings.name === person.name && settings.phone === person.phone && settings.team === person.team,
      `个人资料表单未使用当前账号资料: ${JSON.stringify(settings)}`);

    console.log(JSON.stringify({
      ok: true,
      username,
      displayedName: person.name,
      county: person.county,
      team: person.team,
      avatar: profileView.avatar.trim(),
      settingsMatchApprovedAccount: true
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
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-profile-identity-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && logs) process.stderr.write(logs.slice(-4000));
  }
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
