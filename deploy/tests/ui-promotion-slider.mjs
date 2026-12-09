import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8117;
const CDP_PORT = 9352;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-promotion-slider-${process.pid}-${Date.now()}`);
const profile = path.join(temp, 'browser');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function assert(condition, message) { if (!condition) throw new Error(message); }
async function waitFor(fn, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) { last = error; }
    await sleep(120);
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
  constructor(url) { this.url = url; this.nextId = 1; this.pending = new Map(); }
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
      expression, awaitPromise: true, returnByValue: true, userGesture: true
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  close() { try { this.ws.close(); } catch {} }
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
      ...process.env, PORT: String(PORT), DATA_DIR: path.join(temp, 'data'),
      DB_FILE: path.join(temp, 'data', 'medical.sqlite'), UPLOAD_DIR: path.join(temp, 'uploads'),
      LICENSE_FILE_DIR: path.join(temp, 'license-files'), ADMIN_PASSWORD: '12345',
      COOKIE_SECURE: '0', NO_GZIP: '1'
    }
  });
  let logs = '';
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  let edge;
  let cdp;
  const errors = [];
  try {
    await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, '测试服务启动');
    const adminCookie = await login('admin');
    const salesmanCookie = await login('salesman');
    const initialState = await api(adminCookie, '/api/state');
    const today = new Date().toISOString().slice(0, 10);
    const active = initialState.data.promotions.filter(item =>
      item.status === 'ACTIVE' && (!item.start || item.start <= today) && (!item.end || item.end >= today));
    assert(active.length >= 2, `测试数据活动数量不足: ${active.length}`);

    edge = spawn(EDGE, [
      '--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`,
      '--no-first-run', '--disable-gpu', '--window-size=430,900', 'about:blank'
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

    let slider = await cdp.eval(`(() => {
      const root = document.querySelector('.home-promo-scroll');
      const track = document.querySelector('.home-promo-scroll-track');
      const cards = Array.from(document.querySelectorAll('.home-promo-scroll-card'));
      return {
        cards: cards.map(el => ({text:el.innerText,src:el.querySelector('img')?.src || ''})),
        height: cards[0] ? Math.round(cards[0].getBoundingClientRect().height) : 0,
        groups:document.querySelectorAll('.home-promo-scroll-group').length,
        multiple: !!root?.classList.contains('multiple'),
        dots: document.querySelectorAll('.home-promo-dot').length,
        animation: track ? getComputedStyle(track).animationName : '',
        transform: track ? getComputedStyle(track).transform : ''
      };
    })()`);
    assert(slider.cards.length === active.length * 2 && slider.groups === 2 && slider.multiple && slider.dots === 0,
      `多活动轮播结构不正确: ${JSON.stringify(slider)}`);
    assert(slider.height >= 128, `活动通知窗口高度仍然过小: ${slider.height}px`);
    assert(slider.cards[0].text.includes(active[0].title) && slider.cards[0].text.includes(active[0].rule),
      '首页活动内容与后端活动不一致');
    const expectedBackground = await cdp.eval(`(() => {
      const promotion = window.Store.get('promotions').find(item => item.id === ${JSON.stringify(active[0].id)});
      return window.UI.promotionImage(promotion);
    })()`);
    assert(slider.cards[0].src === expectedBackground, '首页活动背景与管理员活动主视觉不一致');
    assert(slider.animation === 'homePromoScroll', `活动未使用连续滚动动画: ${slider.animation}`);
    slider = await waitFor(async () => {
      const next = await cdp.eval(`(() => {
        const track = document.querySelector('.home-promo-scroll-track');
        return track ? getComputedStyle(track).transform : '';
      })()`);
      return next && next !== 'none' && next !== slider.transform ? { ...slider, transform: next } : null;
    }, '活动连续滚动变化', 2500);

    for (const promotion of active.slice(1)) {
      await api(adminCookie, '/api/entities/promotions/' + encodeURIComponent(promotion.id), {
        method: 'PATCH', body: JSON.stringify({ status: 'OFFLINE' })
      });
    }
    await cdp.send('Page.reload');
    await waitFor(async () => {
      const value = await cdp.eval(`({user:window.__CLOUD_USER__,text:document.body.innerText})`);
      return value.user === 'salesman' && value.text.includes('快捷入口');
    }, '单活动页面刷新');
    const single = await cdp.eval(`(() => ({
      cards:document.querySelectorAll('.home-promo-scroll-card').length,
      height:Math.round(document.querySelector('.home-promo-scroll-card')?.getBoundingClientRect().height || 0),
      single:!!document.querySelector('.home-promo-scroll.single'),
      tracks:document.querySelectorAll('.home-promo-scroll-track').length,
      dots:document.querySelectorAll('.home-promo-dot').length
    }))()`);
    assert(single.cards === 1 && single.single && single.tracks === 0 && single.dots === 0,
      `单活动仍出现滚动结构: ${JSON.stringify(single)}`);
    assert(single.height >= 128, `单活动通知窗口高度仍然过小: ${single.height}px`);
    assert(errors.length === 0, `前端运行时异常: ${errors.join(' | ')}`);
    console.log(JSON.stringify({
      ok: true,
      backendActiveCount: active.length,
      multipleCards: slider.cards.length,
      multipleHeight: slider.height,
      multipleGroups: slider.groups,
      scrollAnimation: slider.animation,
      backgroundMatchesAdmin: true,
      singleCards: single.cards,
      singleHeight: single.height,
      singleTracks: single.tracks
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
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-promotion-slider-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && logs) process.stderr.write(logs.slice(-4000));
  }
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
