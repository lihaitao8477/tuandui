import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8133;
const CDP_PORT = 9368;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-redemption-detail-${process.pid}-${Date.now()}`);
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

async function loginApi() {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: '12345' })
  });
  const body = await response.json();
  assert(response.ok && body.ok, `管理员登录失败: ${JSON.stringify(body)}`);
  return response.headers.get('set-cookie').split(';')[0];
}

async function getState(cookie) {
  const response = await fetch(`${BASE}/api/state`, { headers: { Cookie: cookie } });
  const body = await response.json();
  assert(response.ok, `状态读取失败: ${JSON.stringify(body)}`);
  return body.data;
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
    const adminCookie = await loginApi();
    const data = await getState(adminCookie);
    const redemption = data.pointRedemptions[0];
    assert(redemption, '测试数据没有积分兑换单');
    assert(redemption.county && redemption.salesman, `兑换单缺少县区或业务员: ${JSON.stringify(redemption)}`);

    edge = spawn(EDGE, [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--disable-gpu',
      '--window-size=1440,1000',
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
    await waitFor(async () => await cdp.eval(`window.__CLOUD_USER__ === 'admin' && typeof window.__testNav === 'function'`), '管理端登录');

    await cdp.eval(`window.__testNav('redemptions')`);
    await waitFor(async () => (await cdp.eval(`document.querySelector('.admin-content h1')?.textContent.trim()`)) === '兑换单管理', '兑换单列表');
    const list = await cdp.eval(`(() => {
      const content = document.querySelector('.admin-content');
      const headers = Array.from(content.querySelectorAll('thead th')).map(th => th.textContent.trim());
      const buttons = Array.from(content.querySelectorAll('tbody [data-nav^="redemptions.detail?id="]'));
      return {
        subtitle: content.querySelector('.page-head p')?.textContent || '',
        headers,
        buttonCount: buttons.length,
        firstButtonText: buttons[0]?.textContent.trim() || '',
        body: content.innerText
      };
    })()`);
    assert(list.subtitle.includes('已创建') && list.subtitle.includes('待发货') && list.subtitle.includes('已完成'),
      `兑换流程未中文化: ${list.subtitle}`);
    assert(!/CREATED|PENDING_FULFILL|SHIPPED|COMPLETED|CANCELLED/.test(list.subtitle),
      `兑换流程仍含英文代码: ${list.subtitle}`);
    assert(list.headers.includes('县区') && list.headers.includes('业务员') && list.headers.includes('操作'),
      `兑换单列表缺少县区、业务员或详单列: ${JSON.stringify(list.headers)}`);
    assert(list.buttonCount === data.pointRedemptions.length && list.firstButtonText === '详单',
      `每条兑换单没有独立详单按钮: ${JSON.stringify(list)}`);
    assert(list.body.includes(redemption.county) && list.body.includes(redemption.salesmanName || redemption.salesman),
      '兑换单列表没有显示县区或业务员');

    await cdp.eval(`document.querySelector('[data-nav="redemptions.detail?id=${redemption.id}"]').click()`);
    await waitFor(async () => (await cdp.eval(`document.querySelector('.admin-content h1')?.textContent.trim()`)) === '兑换详单', '兑换详单');
    const detail = await cdp.eval(`(() => {
      const rows = Array.from(document.querySelectorAll('.admin-content .grid.c2 > div'));
      const fields = {};
      rows.forEach(row => {
        const label = row.querySelector('.small.muted')?.textContent.trim();
        const value = row.querySelector('.mt1')?.innerText.trim();
        if (label && value) fields[label] = value;
      });
      return fields;
    })()`);
    assert(detail['兑换单号'] === redemption.no, '兑换详单单号错误');
    assert(detail['县区'] === redemption.county, `兑换详单县区错误: ${detail['县区']}`);
    assert(detail['业务员'] === (redemption.salesmanName || redemption.salesman),
      `兑换详单业务员错误: ${detail['业务员']}`);
    assert(detail['商品'] === redemption.productName && detail['数量'] === String(redemption.qty),
      '兑换详单商品或数量错误');

    console.log(JSON.stringify({
      ok: true,
      redemptionNo: redemption.no,
      county: redemption.county,
      salesman: redemption.salesmanName || redemption.salesman,
      detailButtonCount: list.buttonCount,
      chineseFlow: true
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
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-redemption-detail-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && logs) process.stderr.write(logs.slice(-4000));
  }
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
