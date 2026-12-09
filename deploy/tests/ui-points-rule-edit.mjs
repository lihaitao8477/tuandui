import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SERVER_PORT = 8143;
const CDP_PORT = 9363;
const BASE = `http://127.0.0.1:${SERVER_PORT}`;
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const temp = path.join(os.tmpdir(), `codex-points-rule-${process.pid}-${Date.now()}`);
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
    try {
      this.ws.close();
    } catch {}
  }
}

async function navigate(cdp, url) {
  await cdp.send('Page.navigate', { url });
  await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', `加载 ${url}`);
}

async function main() {
  await fs.mkdir(temp, { recursive: true });
  await fs.mkdir(profile, { recursive: true });

  const source = new Database(path.join(ROOT, 'deploy', 'data', 'medical.sqlite'), { readonly: true });
  await source.backup(path.join(temp, 'medical.sqlite'));
  source.close();

  // Reproduce the production state: the points_rules table exists but contains no rows.
  const fixture = new Database(path.join(temp, 'medical.sqlite'));
  fixture.prepare('DELETE FROM points_rules').run();
  fixture.close();

  const server = spawn(process.execPath, ['deploy/server.js'], {
    cwd: ROOT,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(SERVER_PORT),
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
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--disable-gpu',
    '--window-size=1440,1000',
    'about:blank'
  ], { stdio: 'ignore', windowsHide: true });

  let cdp;
  try {
    await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, '测试服务启动');
    await waitFor(async () => {
      const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      return targets.find(target => target.type === 'page');
    }, '浏览器启动');

    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    cdp = new Cdp(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    await navigate(cdp, `${BASE}/admin-pc/index.html`);
    const login = await cdp.eval(`fetch('/api/auth/login', {
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({username:'admin',password:'12345'})
    }).then(async response => ({status:response.status,body:await response.json()}))`);
    assert(login.status === 200 && login.body.ok, '管理员登录失败');

    await navigate(cdp, `${BASE}/admin-pc/index.html`);
    await waitFor(async () => (await cdp.eval('window.__CLOUD_USER__')) === 'admin', '管理员会话');
    await cdp.eval(`window.__testNav('pointsRules', {})`);
    await waitFor(async () => {
      const page = await cdp.eval(`({
        heading:document.querySelector('.admin-content h1')?.textContent.trim() || '',
        rules:window.Store.get('pointsRules'),
        text:document.querySelector('.admin-content')?.innerText || ''
      })`);
      return page.heading === '积分规则' && page.rules.length === 1 &&
        page.rules[0].id === 'PR1' && page.text.includes('1元 = 1分');
    }, '空规则库自动补回 PR1');

    const opened = await cdp.eval(`(() => {
      const button = document.querySelector('.admin-content [data-nav^="pointsRules.detail"]');
      if (!button) return false;
      button.click();
      return true;
    })()`);
    assert(opened, '无法打开积分规则编辑页');
    await waitFor(async () => (await cdp.eval(`document.querySelector('.admin-content h1')?.textContent.trim()`)) === '编辑积分规则',
      '进入积分规则编辑页');

    const submitted = await cdp.eval(`(() => {
      const form = document.getElementById('rule-form');
      if (!form) return false;
      form.elements.earnRate.value = '3.5';
      form.elements.rounding.value = 'UP';
      form.elements.timing.value = 'APPROVED';
      form.elements.expireMonths.value = '6';
      form.elements.status.value = 'ACTIVE';
      form.requestSubmit();
      return true;
    })()`);
    assert(submitted, '积分规则表单无法提交');

    try {
      await waitFor(async () => {
        const page = await cdp.eval(`({
          heading:document.querySelector('.admin-content h1')?.textContent.trim() || '',
          hash:location.hash,
          text:document.querySelector('.admin-content')?.innerText || '',
          rules:window.Store.get('pointsRules')
        })`);
        return page.heading === '积分规则' && page.hash === '#pointsRules' &&
          page.text.includes('1元 = 3.5分') && page.text.includes('向上取整') &&
          page.text.includes('审核通过后') && page.text.includes('6 个月');
      }, '保存后返回积分规则列表并正确回显');
    } catch (error) {
      console.error('积分规则保存后页面状态:', JSON.stringify(await cdp.eval(`({
        heading:document.querySelector('.admin-content h1')?.textContent.trim() || '',
        hash:location.hash,
        text:document.querySelector('.admin-content')?.innerText || '',
        rules:window.Store.get('pointsRules'),
        toast:document.body.innerText.includes('积分比例必须大于 0')
      })`), null, 2));
      throw error;
    }

    await waitFor(async () => {
      const state = await cdp.eval(`fetch('/api/state', {cache:'no-store'}).then(response => response.json())`);
      const rule = (state.data && state.data.pointsRules || []).find(item => item.id === 'PR1');
      return rule && Number(rule.earnRate) === 3.5 && rule.rounding === 'UP' &&
        rule.timing === 'APPROVED' && Number(rule.expireMonths) === 6 &&
        rule.status === 'ACTIVE';
    }, '积分规则已同步服务端');

    await cdp.eval(`(() => {
      const button = document.querySelector('.admin-content [data-nav^="pointsRules.detail"]');
      button.click();
    })()`);
    await waitFor(async () => {
      const values = await cdp.eval(`(() => {
        const form = document.getElementById('rule-form');
        if (!form) return null;
        return {
          earnRate:form.elements.earnRate.value,
          rounding:form.elements.rounding.value,
          timing:form.elements.timing.value,
          expireMonths:form.elements.expireMonths.value,
          status:form.elements.status.value
        };
      })()`);
      return values && values.earnRate === '3.5' && values.rounding === 'UP' &&
        values.timing === 'APPROVED' && values.expireMonths === '6' && values.status === 'ACTIVE';
    }, '再次进入编辑页回显已保存值');

    console.log(JSON.stringify({
      ok: true,
      restoredDefaultRule: 'PR1',
      edited: { earnRate: 3.5, rounding: 'UP', timing: 'APPROVED', expireMonths: 6, status: 'ACTIVE' },
      pageReopenedWithSavedValues: true,
      serverPersisted: true
    }, null, 2));
  } finally {
    if (cdp) cdp.close();
    try { edge.kill(); } catch {}
    server.kill('SIGTERM');
    await waitFor(async () => server.exitCode !== null, '测试服务退出', 10000)
      .catch(() => server.kill('SIGKILL'));
    if (server.exitCode && server.exitCode !== 0 && logs) console.error(logs.slice(-4000));
    await sleep(300);
    try { await fs.rm(temp, { recursive: true, force: true }); } catch {}
  }
}

await main();
