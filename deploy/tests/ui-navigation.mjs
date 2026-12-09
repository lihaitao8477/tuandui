import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SERVER_PORT = 8111;
const CDP_PORT = 9347;
const BASE = `http://127.0.0.1:${SERVER_PORT}`;
const temp = path.join(os.tmpdir(), `codex-navigation-${process.pid}-${Date.now()}`);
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

async function login(cdp) {
  const result = await cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'12345'})}).then(async r=>({status:r.status,body:await r.json()}))`);
  assert(result.status === 200 && result.body.ok, '管理员登录失败');
}

async function click(cdp, selector) {
  const clicked = await cdp.eval(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});if(!node)return false;node.click();return true;})()`);
  assert(clicked, `点击失败: ${selector}`);
  await sleep(100);
}

async function pageState(cdp) {
  return cdp.eval(`({
    crumb: document.querySelector('.crumb b')?.textContent.trim() || '',
    heading: document.querySelector('.admin-content h1')?.textContent.trim() || '',
    active: document.querySelector('.nav-item.on')?.dataset.nav || '',
    activeCount: document.querySelectorAll('.nav-item.on').length,
    activeText: document.querySelector('.nav-item.on')?.textContent.trim() || ''
  })`);
}

async function checkStableClick(cdp, route, expectedHeading) {
  const selector = `.nav-item[data-nav="${route}"]`;
  await click(cdp, selector);
  await waitFor(async () => {
    return cdp.eval(`Boolean(document.querySelector('.nav-item[data-nav="${route}"].on')) &&
      document.querySelector('.admin-content h1')?.textContent.trim() === ${JSON.stringify(expectedHeading)}`);
  }, `${route} 首次进入`);
  const first = await pageState(cdp);
  await click(cdp, selector);
  await waitFor(async () => {
    return cdp.eval(`Boolean(document.querySelector('.nav-item[data-nav="${route}"].on')) &&
      document.querySelector('.admin-content h1')?.textContent.trim() === ${JSON.stringify(expectedHeading)}`);
  }, `${route} 再次点击`);
  const second = await pageState(cdp);
  assert(second.crumb === first.crumb, `${route} 再次点击后面包屑漂移: ${first.crumb} -> ${second.crumb}`);
  assert(second.activeCount === 1, `${route} 同时高亮 ${second.activeCount} 个导航项`);
  return second;
}

async function main() {
  await fs.mkdir(temp, { recursive: true });
  await fs.mkdir(profile, { recursive: true });
  const source = new Database(path.join(ROOT, 'deploy', 'data', 'medical.sqlite'), { readonly: true });
  await source.backup(path.join(temp, 'medical.sqlite'));
  source.close();

  const server = spawn(process.execPath, ['deploy/server.js'], {
    cwd: ROOT,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PORT: String(SERVER_PORT),
      DATA_DIR: temp,
      DB_FILE: path.join(temp, 'medical.sqlite'),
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

  const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--disable-gpu',
    '--window-size=1440,1000',
    'about:blank'
  ], { stdio: 'ignore', windowsHide: true });

  let cdp;
  const errors = [];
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
    cdp.on('Runtime.exceptionThrown', event => {
      errors.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text || 'unknown');
    });

    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '页面加载');
    await login(cdp);
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => {
      const state = await cdp.eval(`({user:window.__CLOUD_USER__,text:document.body.innerText})`);
      return state.user === 'admin' && state.text.includes('经营概览');
    }, '登录');

    const routes = [
      ['dashboard', '经营概览'],
      ['dashboard.todo', '待办事项'],
      ['dashboard.stats', '数据看板'],
      ['registrations', '县区经理注册审核'],
      ['users', '县区经理账号'],
      ['customerAccounts', '药店账户审核'],
      ['roles', '角色与权限'],
      ['customers', '客户与资质管理'],
      ['licenses', '资质审核'],
      ['products', '药品管理'],
      ['logistics', '仓储与发货方'],
      ['promotions', '活动政策'],
      ['orders', '订货单记录'],
      ['tasks', '拜访与任务'],
      ['pointsRules', '积分规则'],
      ['gifts', '积分兑换广场'],
      ['redemptions', '兑换单管理'],
      ['pointsLedger', '积分台账'],
      ['pointsReports', '积分报表'],
      ['ranking', '销售业绩排名'],
      ['reminders', '开会提醒'],
      ['auditLogs', '审计日志']
    ];
    const pendingNav = {
      registrations: 'registrations',
      customerAccounts: 'customerAccounts',
      licenses: 'licenses'
    };
    const checked = [];
    for (const [route, heading] of routes) {
      const current = await checkStableClick(cdp, route, heading);
      let pendingCount = null;
      if (pendingNav[route]) {
        const countState = await cdp.eval(`(() => {
          const expected = window.Store.get(${JSON.stringify(pendingNav[route])}).filter(item => item.status === 'PENDING').length;
          const badge = document.querySelector('.nav-item[data-nav="${route}"] .cnt')?.textContent.trim() || '0';
          const rows = Array.from(document.querySelectorAll('.admin-content tbody tr'));
          const pendingRows = rows.filter(row => row.innerText.includes('待审核')).length;
          return { expected, badge:Number(badge), pendingRows };
        })()`);
        assert(countState.badge === countState.expected,
          `${route} 导航数字 ${countState.badge} 与待审核数量 ${countState.expected} 不一致`);
        assert(countState.pendingRows === countState.expected,
          `${route} 页面待审核行 ${countState.pendingRows} 与导航数量 ${countState.expected} 不一致`);
        pendingCount = countState.expected;
      }
      checked.push({ route, heading: current.heading, active: current.active, pendingCount });
    }

    await click(cdp, '.nav-item[data-nav="orders"]');
    await click(cdp, '.nav-item[data-nav="orders"]');
    const ordersAgain = await pageState(cdp);
    assert(ordersAgain.active === 'orders' && ordersAgain.heading === '订货单记录',
      `订货单重复进入漂移: ${JSON.stringify(ordersAgain)}`);
    assert(ordersAgain.activeCount === 1, `订货单页面同时高亮 ${ordersAgain.activeCount} 个导航项`);
    const hashBeforeReload = await cdp.eval('location.hash');
    assert(hashBeforeReload === '#orders', `当前页面未写入地址栏: ${hashBeforeReload}`);
    const scrollStable = await cdp.eval(`(()=>{
      const side=document.querySelector('.side-nav');
      side.scrollTop=120;
      const before=side.scrollTop;
      document.querySelector('.nav-item[data-nav="orders"]').click();
      return {before,after:side.scrollTop};
    })()`);
    assert(scrollStable.before === scrollStable.after,
      `再次点击当前导航后侧边栏位置变化: ${scrollStable.before} -> ${scrollStable.after}`);
    await cdp.send('Page.reload');
    await waitFor(async () => {
      if ((await cdp.eval('document.readyState')) !== 'complete') return false;
      const current = await pageState(cdp);
      return current.active === 'orders' && current.heading === '订货单记录';
    }, '刷新后恢复订货单记录');
    const ordersAfterReload = await pageState(cdp);
    assert(errors.length === 0, `前端运行时异常: ${errors.join(' | ')}`);

    console.log(JSON.stringify({
      ok: true,
      checkedRoutes: checked.length,
      ordersAgain,
      scrollStable,
      hashBeforeReload,
      ordersAfterReload
    }, null, 2));
  } finally {
    if (cdp) {
      try { await cdp.send('Browser.close'); } catch {}
      cdp.close();
    }
    try { edge.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(500);
    const tmp = path.resolve(os.tmpdir());
    const target = path.resolve(temp);
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-navigation-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && logs) process.stderr.write(logs.slice(-4000));
  }
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
