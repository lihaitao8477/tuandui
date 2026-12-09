import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8127;
const CDP_PORT = 9362;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-quick-all-${process.pid}-${Date.now()}`);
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
    await cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'salesman',password:'12345'})}).then(r=>r.json())`);
    await cdp.send('Page.navigate', { url: `${BASE}/salesman/index.html` });
    await waitFor(async () => {
      const value = await cdp.eval(`({user:window.__CLOUD_USER__,text:document.body.innerText})`);
      return value.user === 'salesman' && value.text.includes('快捷入口');
    }, '业务员登录');

    const homeQuick = await cdp.eval(`(() => {
      const section = Array.from(document.querySelectorAll('.sec')).find(el => el.innerText.includes('快捷入口'));
      const more = section?.querySelector('.sec-more');
      return {
        target: more?.getAttribute('data-nav') || '',
        label: more?.textContent.trim() || '',
        cards: section?.querySelectorAll('.qi').length || 0
      };
    })()`);
    assert(homeQuick.target === 'home.quick' && homeQuick.label.includes('全部'),
      `首页全部入口未指向完整快捷入口页: ${JSON.stringify(homeQuick)}`);
    assert(homeQuick.cards === 4, `首页快捷入口应用保留 4 个常用入口，实际 ${homeQuick.cards}`);

    await cdp.eval(`document.querySelector('[data-nav="home.quick"]').click()`);
    await waitFor(async () => (await cdp.eval(`document.querySelector('.appbar h2')?.textContent`)) === '全部快捷入口', '完整快捷入口页');
    const all = await cdp.eval(`(() => ({
      cards: Array.from(document.querySelectorAll('.quick .qi')).map(node => ({
        target: node.getAttribute('data-nav') || '',
        text: node.innerText.trim()
      })),
      groups: document.querySelectorAll('.quick').length,
      text: document.body.innerText
    }))()`);
    assert(all.cards.length === 16 && all.groups === 2, `全部快捷入口数量或分组错误: ${JSON.stringify(all)}`);
    assert(all.cards.every(item => item.target), '全部快捷入口中存在无跳转目标的项目');
    for (const label of ['客户注册', '客户资质', '客户管理', '购物广场', '活动政策', '订货单', '拜访任务', '会员积分', '积分广场', '销售排名', '通知中心', '开会提醒', '个人资料', '账号安全', '注册申请', '帮助说明']) {
      assert(all.cards.some(item => item.text.includes(label)), `全部快捷入口缺少 ${label}`);
    }

    await cdp.eval(`document.querySelector('.qi[data-nav="customers"]').click()`);
    await waitFor(async () => (await cdp.eval(`document.querySelector('.appbar h2')?.textContent`)) === '客户管理', '快捷入口跳转客户管理');
    await cdp.eval(`window.__testNav('home.quick')`);
    await waitFor(async () => !!(await cdp.eval(`document.querySelector('.qi[data-nav="profile.help"]')`)), '返回全部快捷入口');
    await cdp.eval(`document.querySelector('.qi[data-nav="profile.help"]').click()`);
    await waitFor(async () => (await cdp.eval(`document.querySelector('.appbar h2')?.textContent`)) === '帮助与说明', '快捷入口跳转帮助说明');

    console.log(JSON.stringify({
      ok: true,
      homeCards: homeQuick.cards,
      allCards: all.cards.length,
      groups: all.groups,
      customerNavigation: true,
      helpNavigation: true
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
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-quick-all-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && logs) process.stderr.write(logs.slice(-4000));
  }
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
