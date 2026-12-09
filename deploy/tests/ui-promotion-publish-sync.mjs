import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8123;
const CDP_PORT = 9358;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-promotion-publish-${process.pid}-${Date.now()}`);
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
    await sleep(150);
  }
  throw new Error(`${label}${last ? `: ${last.message}` : ''}`);
}

async function login(username, password = '12345') {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const body = await response.json();
  assert(response.ok && body.ok, `登录失败: ${JSON.stringify(body)}`);
  return response.headers.get('set-cookie').split(';')[0];
}

async function api(cookie, pathname, options = {}) {
  const response = await fetch(BASE + pathname, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      Cookie: cookie
    }
  });
  const body = await response.json();
  assert(response.ok, `接口失败: ${JSON.stringify(body)}`);
  return body;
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
    const adminCookie = await login('admin');

    // Start from a clean activity list so the single/multiple display modes are deterministic.
    const initial = await api(adminCookie, '/api/state');
    for (const promotion of initial.data.promotions || []) {
      await api(adminCookie, '/api/entities/promotions/' + encodeURIComponent(promotion.id), {
        method: 'DELETE'
      });
    }

    edge = spawn(EDGE, [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--disable-gpu',
      '--window-size=1180,900',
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
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '管理端加载');
    await cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'12345'})}).then(r=>r.json())`);
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => {
      const value = await cdp.eval(`({user:window.__CLOUD_USER__,text:document.body.innerText})`);
      return value.user === 'admin' && value.text.includes('工作台');
    }, '管理员登录');

    const title = '发布同步自检活动 ' + Date.now();
    const rule = '满1000减50';
    await cdp.eval(`window.__testNav('promotions.edit', {mode:'new'})`);
    await waitFor(async () => !!(await cdp.eval(`document.getElementById('prom-form')`)), '活动表单');
    const formState = await cdp.eval(`(() => {
      const form = document.getElementById('prom-form');
      const set = (name, value) => {
        const input = form.elements.namedItem(name);
        input.value = value;
        input.dispatchEvent(new Event('input', {bubbles:true}));
        input.dispatchEvent(new Event('change', {bubbles:true}));
      };
      set('title', ${JSON.stringify(title)});
      set('summary', '用于验证管理员发布后业务员端自动同步');
      set('rule', ${JSON.stringify(rule)});
      set('description', '管理员保存后，业务员端应自动显示活动标题、规则和活动背景。');
      return {
        status: form.elements.namedItem('status').value,
        start: form.elements.namedItem('start').value,
        end: form.elements.namedItem('end').value
      };
    })()`);
    assert(formState.status === 'ACTIVE', `新建活动默认状态应为已启用，实际为 ${formState.status}`);

    await cdp.eval(`document.getElementById('prom-form').requestSubmit()`);
    const published = await waitFor(async () => {
      const state = await api(adminCookie, '/api/state');
      return (state.data.promotions || []).find(item => item.title === title);
    }, '管理员发布活动保存到服务器');
    assert(published.status === 'ACTIVE', `活动未按已启用状态保存: ${published.status}`);
    assert(published.rule === rule && published.summary.includes('自动同步'), '活动规则或摘要保存不完整');
    assert(published.image && /^(?:data:image\/|https?:\/\/|\/uploads\/)/.test(published.image), '活动主视觉未保存');

    // Switch the browser session to the salesman portal and verify the freshly published activity.
    await cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'salesman',password:'12345'})}).then(r=>r.json())`);
    await cdp.send('Page.navigate', { url: `${BASE}/salesman/index.html` });
    await waitFor(async () => {
      const value = await cdp.eval(`({user:window.__CLOUD_USER__,text:document.body.innerText})`);
      return value.user === 'salesman' && value.text.includes('快捷入口');
    }, '业务员登录');

    const single = await cdp.eval(`(() => {
      const card = document.querySelector('.home-promo-scroll-card');
      return {
        cards: document.querySelectorAll('.home-promo-scroll-card').length,
        single: !!document.querySelector('.home-promo-scroll.single'),
        tracks: document.querySelectorAll('.home-promo-scroll-track').length,
        title: card?.querySelector('h4')?.textContent || '',
        rule: card?.querySelector('p')?.textContent || '',
        src: card?.querySelector('img')?.src || ''
      };
    })()`);
    assert(single.cards === 1 && single.single && single.tracks === 0,
      `单个活动不应滚动: ${JSON.stringify(single)}`);
    assert(single.title === title && single.rule === rule, '业务员端活动标题或规则与管理员不一致');
    assert(single.src === published.image, '业务员端活动背景与管理员不一致');

    const secondTitle = '多活动滚动自检 ' + Date.now();
    await api(adminCookie, '/api/entities/promotions', {
      method: 'POST',
      body: JSON.stringify({
        title: secondTitle,
        summary: '用于验证多个活动自动连续滚动',
        type: '折扣',
        rule: '会员价9折',
        priority: 2,
        start: published.start,
        end: published.end,
        status: 'ACTIVE',
        productIds: [],
        description: '第二个活动保存后，业务员首页应无需刷新即可切换为滚动展示。',
        imageTemplate: 'blue'
      })
    });

    const multiple = await waitFor(async () => {
      const value = await cdp.eval(`(() => {
        const root = document.querySelector('.home-promo-scroll');
        const track = document.querySelector('.home-promo-scroll-track');
        return {
          cards: document.querySelectorAll('.home-promo-scroll-card').length,
          groups: document.querySelectorAll('.home-promo-scroll-group').length,
          multiple: !!root?.classList.contains('multiple'),
          animation: track ? getComputedStyle(track).animationName : '',
          text: document.querySelector('.home-promo-scroll')?.innerText || ''
        };
      })()`);
      return value.multiple && value.text.includes(secondTitle) ? value : null;
    }, '业务员端自动接收第二个活动', 12000);
    assert(multiple.cards === 4 && multiple.groups === 2, `多活动滚动结构不正确: ${JSON.stringify(multiple)}`);
    assert(multiple.animation === 'homePromoScroll', `多活动未启用连续滚动: ${multiple.animation}`);

    console.log(JSON.stringify({
      ok: true,
      adminUiPublished: true,
      serverStatus: published.status,
      salesmanSingleFixed: true,
      salesmanMultipleScrolling: true,
      backgroundMatchesAdmin: true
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
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-promotion-publish-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && logs) process.stderr.write(logs.slice(-4000));
  }
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
