import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = 'http://127.0.0.1:8080';
const PORT = 9356;
const profile = path.join(os.tmpdir(), `codex-all-routes-${process.pid}-${Date.now()}`);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFor(fn, label, timeout = 20000) {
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
  close() { try { this.ws.close(); } catch {} }
}

async function navigate(cdp, url) {
  await cdp.send('Page.navigate', { url });
  await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', `加载 ${url}`);
}

async function login(cdp, username, password) {
  const result = await cdp.eval(`fetch('/api/auth/login', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({username:${JSON.stringify(username)},password:${JSON.stringify(password)}})
  }).then(async response => ({status:response.status,body:await response.json()}))`);
  assert(result.status === 200 && result.body.ok, `${username} 登录失败：${JSON.stringify(result.body)}`);
}

async function runRoutes(cdp, casesExpression, shellSelector, label) {
  const result = await cdp.eval(`(async () => {
    const params = ${casesExpression.params};
    const cases = ${casesExpression.cases};
    const out = [];
    for (const item of cases) {
      try {
        window.__testNav(item.route, typeof item.params === 'function' ? item.params(params) : (item.params || {}));
        await new Promise(resolve => setTimeout(resolve, 90));
        const shell = document.querySelector(${JSON.stringify(shellSelector)});
        const text = document.body ? document.body.innerText : '';
        const invalid = /undefined|NaN/.test(text);
        out.push({ route:item.route, ok:Boolean(shell) && text.trim().length > 10 && !invalid, chars:text.trim().length, invalid });
      } catch (error) {
        out.push({ route:item.route, ok:false, error:String(error && error.message || error) });
      }
    }
    return out;
  })()`);
  const failed = result.filter(item => !item.ok);
  assert(!failed.length, `${label} 路由失败：${JSON.stringify(failed)}`);
  return result;
}

async function main() {
  await fs.mkdir(profile, { recursive: true });
  const edge = spawn(EDGE, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--disable-gpu', '--window-size=1440,1000', 'about:blank'
  ], { stdio: 'ignore', windowsHide: true });
  let cdp;
  const runtimeErrors = [];
  try {
    await waitFor(async () => (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json())
      .find(item => item.type === 'page'), '浏览器启动');
    const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    cdp = new Cdp(targets.find(item => item.type === 'page').webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    cdp.on('Runtime.exceptionThrown', event => {
      runtimeErrors.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text || 'unknown');
    });

    await navigate(cdp, `${BASE}/admin-pc/index.html`);
    await login(cdp, 'admin', '12345');
    await navigate(cdp, `${BASE}/admin-pc/index.html`);
    await waitFor(async () => (await cdp.eval(`window.__CLOUD_USER__`)) === 'admin', '管理员会话');
    const adminRoutes = await runRoutes(cdp, {
      params: `(() => {
        const S = window.Store;
        return {
          reg:S.get('registrations')[0]?.id || '',
          user:(S.get('users').find(x => x.role === 'salesman') || {}).username || 'salesman',
          account:S.get('customerAccounts')[0]?.id || '',
          customer:S.get('customers')[0]?.id || '',
          license:S.get('licenses')[0]?.id || '',
          product:S.get('products')[0]?.id || '',
          promotion:S.get('promotions')[0]?.id || '',
          order:S.get('orders')[0]?.id || '',
          task:S.get('tasks')[0]?.id || '',
          paymentSubject:S.get('paymentSubjects')[0]?.id || '',
          payment:S.get('payments')[0]?.id || '',
          rule:S.get('pointsRules')[0]?.id || 'PR1',
          gift:S.get('giftProducts')[0]?.id || '',
          redemption:S.get('pointRedemptions')[0]?.id || '',
          ledger:S.get('pointsLedgers')[0]?.id || '',
          reminder:S.get('meetingReminders')[0]?.id || '',
          audit:S.get('auditLogs')[0]?.id || ''
        };
      })()`,
      cases: `[
        {route:'dashboard'}, {route:'dashboard.todo'}, {route:'dashboard.stats'},
        {route:'registrations'}, {route:'registrations.detail',params:p=>({id:p.reg})},
        {route:'users'}, {route:'users.detail',params:p=>({username:p.user})},
        {route:'customerAccounts'}, {route:'customerAccounts.detail',params:p=>({id:p.account})},
        {route:'roles'}, {route:'roles.detail',params:{code:'super_admin'}},
        {route:'customers'}, {route:'customers.detail',params:p=>({id:p.customer})},
        {route:'licenses'}, {route:'licenses.detail',params:p=>({id:p.license})},
        {route:'products'}, {route:'products.detail',params:p=>({id:p.product})},
        {route:'products.edit',params:{mode:'new'}}, {route:'products.edit',params:p=>({id:p.product})},
        {route:'logistics'}, {route:'promotions'}, {route:'promotions.detail',params:p=>({id:p.promotion})},
        {route:'promotions.edit',params:{mode:'new'}}, {route:'promotions.edit',params:p=>({id:p.promotion})},
        {route:'orders'}, {route:'orders.detail',params:p=>({id:p.order})},
        {route:'tasks'}, {route:'tasks.detail',params:p=>({id:p.task})},
        {route:'paymentSubjects'}, {route:'paymentSubjects.detail',params:p=>({id:p.paymentSubject})},
        {route:'payments'}, {route:'payments.detail',params:p=>({id:p.payment})}, {route:'reconcile'},
        {route:'pointsRules'}, {route:'pointsRules.detail',params:p=>({id:p.rule})},
        {route:'gifts'}, {route:'gifts.detail',params:p=>({id:p.gift})},
        {route:'gifts.edit',params:{mode:'new'}}, {route:'gifts.edit',params:p=>({id:p.gift})},
        {route:'redemptions'}, {route:'redemptions.detail',params:p=>({id:p.redemption})},
        {route:'pointsLedger'}, {route:'pointsLedger.detail',params:p=>({id:p.ledger})}, {route:'pointsReports'},
        {route:'ranking'}, {route:'ranking.detail',params:p=>({user:p.user})},
        {route:'reminders'}, {route:'reminders.detail',params:p=>({id:p.reminder})},
        {route:'reminders.edit',params:{mode:'new'}}, {route:'reminders.edit',params:p=>({id:p.reminder})},
        {route:'auditLogs'}, {route:'auditLogs.detail',params:p=>({id:p.audit})}
      ]`
    }, '.admin-content', '管理员 PC');

    await navigate(cdp, `${BASE}/admin-mobile/index.html`);
    await waitFor(async () => (await cdp.eval(`window.__CLOUD_USER__`)) === 'admin', '手机管理端会话');
    const mobileRoutes = await runRoutes(cdp, {
      params: `(() => {
        const S = window.Store;
        return {
          reg:S.get('registrations')[0]?.id || '', account:S.get('customerAccounts')[0]?.id || '',
          license:S.get('licenses')[0]?.id || '', payment:S.get('payments')[0]?.id || '',
          order:S.get('orders')[0]?.id || '', product:S.get('products')[0]?.id || '',
          promotion:S.get('promotions')[0]?.id || '', gift:S.get('giftProducts')[0]?.id || '',
          user:(S.get('users').find(x => x.role === 'salesman') || {}).username || 'salesman',
          reminder:S.get('meetingReminders')[0]?.id || ''
        };
      })()`,
      cases: `[
        {route:'home'}, {route:'approvals'}, {route:'approvals.reg'},
        {route:'approvals.reg.detail',params:p=>({id:p.reg})}, {route:'approvals.customer'},
        {route:'approvals.customer.detail',params:p=>({id:p.account})}, {route:'approvals.license'},
        {route:'approvals.license.detail',params:p=>({id:p.license})}, {route:'approvals.payment'},
        {route:'approvals.payment.detail',params:p=>({id:p.payment})}, {route:'orders'},
        {route:'orders.detail',params:p=>({id:p.order})}, {route:'data'}, {route:'data.products'},
        {route:'data.products.detail',params:p=>({id:p.product})}, {route:'data.promotions'},
        {route:'data.promotions.detail',params:p=>({id:p.promotion})}, {route:'data.gifts'},
        {route:'data.gifts.detail',params:p=>({id:p.gift})}, {route:'data.gifts.edit',params:{mode:'new'}},
        {route:'data.gifts.edit',params:p=>({id:p.gift})}, {route:'data.rules'}, {route:'ranking'},
        {route:'ranking.detail',params:p=>({user:p.user})}, {route:'reminders'},
        {route:'reminders.detail',params:p=>({id:p.reminder})}, {route:'reminders.edit',params:{mode:'new'}},
        {route:'reminders.edit',params:p=>({id:p.reminder})}, {route:'notices'}, {route:'profile'},
        {route:'profile.audit'}
      ]`
    }, '.mobile-shell', '管理员手机');

    await navigate(cdp, `${BASE}/salesman/index.html`);
    await login(cdp, 'salesman', '12345');
    await navigate(cdp, `${BASE}/salesman/index.html`);
    await waitFor(async () => (await cdp.eval(`window.__CLOUD_USER__`)) === 'salesman', '业务员会话');
    const salesmanRoutes = await runRoutes(cdp, {
      params: `(() => {
        const S = window.Store, user = window.__CLOUD_USER__;
        const account = S.get('customerAccounts').find(x => x.owner === user && x.status === 'ACTIVE') || S.get('customerAccounts')[0] || {};
        const customer = S.get('customers').find(x => x.owner === user) || S.get('customers')[0] || {};
        const license = S.get('licenses').find(x => x.owner === user || x.customerId === customer.id) || S.get('licenses')[0] || {};
        const order = S.get('orders').find(x => x.salesman === user) || S.get('orders')[0] || {};
        const redemption = S.get('pointRedemptions').find(x => x.customerAccountId === account.id) || S.get('pointRedemptions')[0] || {};
        const task = S.get('tasks').find(x => x.owner === user) || S.get('tasks')[0] || {};
        return {
          user, account:account.id || '', customer:customer.id || '', license:license.id || '',
          product:(S.get('products').find(x => x.status === 'ACTIVE') || {}).id || '',
          promotion:(S.get('promotions')[0] || {}).id || '', order:order.id || '',
          task:task.id || '', reminder:(S.get('meetingReminders')[0] || {}).id || '',
          gift:(S.get('giftProducts')[0] || {}).id || '', redemption:redemption.id || ''
        };
      })()`,
      cases: `[
        {route:'home'}, {route:'home.quick'}, {route:'home.ranking'}, {route:'home.ranking.detail',params:p=>({user:p.user})},
        {route:'home.reminders'}, {route:'home.reminders.detail',params:p=>({id:p.reminder})},
        {route:'home.notifications'}, {route:'home.tasks'}, {route:'home.tasks.detail',params:p=>({id:p.task})},
        {route:'plaza'}, {route:'plaza.category',params:{cat:'全部'}},
        {route:'plaza.detail',params:p=>({id:p.product})}, {route:'plaza.activity'},
        {route:'plaza.activity.detail',params:p=>({id:p.promotion})}, {route:'cart'}, {route:'cart.checkout'},
        {route:'orders'}, {route:'orders.detail',params:p=>({id:p.order})}, {route:'orders.track',params:p=>({id:p.order})},
        {route:'customers'}, {route:'customers.detail',params:p=>({id:p.customer})},
        {route:'customers.license'}, {route:'customers.license.add'},
        {route:'customers.license.detail',params:p=>({id:p.license})}, {route:'customers.register'},
        {route:'customers.register.detail',params:{mode:'new'}},
        {route:'customers.register.detail',params:p=>({id:p.account})},
        {route:'customers.points',params:p=>({account:p.account})},
        {route:'customers.points.ledger',params:p=>({account:p.account})},
        {route:'points'}, {route:'points.plaza'}, {route:'points.plaza.detail',params:p=>({id:p.gift})},
        {route:'points.redeem',params:p=>({id:p.gift})}, {route:'points.redeem.orders'},
        {route:'points.redeem.orders.detail',params:p=>({id:p.redemption})}, {route:'profile'},
        {route:'profile.settings'}, {route:'profile.register'}, {route:'profile.help'},
        {route:'profile.security'}, {route:'profile.about'}
      ]`
    }, '.mobile-shell', '业务员');

    assert(runtimeErrors.length === 0, '路由巡检出现运行时异常：' + runtimeErrors.join('\n'));
    console.log(JSON.stringify({
      ok: true,
      adminPcRoutes: adminRoutes.length,
      adminMobileRoutes: mobileRoutes.length,
      salesmanRoutes: salesmanRoutes.length,
      totalRoutes: adminRoutes.length + mobileRoutes.length + salesmanRoutes.length
    }, null, 2));
  } finally {
    if (cdp) cdp.close();
    try { edge.kill(); } catch {}
    const target = path.resolve(profile);
    const root = path.resolve(os.tmpdir());
    if (target.startsWith(root + path.sep) && path.basename(target).startsWith('codex-all-routes-')) {
      await sleep(500);
      try { await fs.rm(target, { recursive: true, force: true }); } catch {}
    }
  }
}

main().catch(error => {
  console.error(error.stack || error.message);
  process.exit(1);
});
