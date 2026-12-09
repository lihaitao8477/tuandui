import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PORT = 8128;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `haotian-production-${process.pid}-${Date.now()}`);
const ADMIN_PASSWORD = 'Admin!Production#2026';
const NEW_PASSWORD = 'Admin!Rotated#2026';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFor(fn, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return;
    } catch (error) {
      last = error;
    }
    await sleep(100);
  }
  throw new Error(`${label}${last ? `: ${last.message}` : ''}`);
}

async function login(password) {
  const response = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password })
  });
  const body = await response.json();
  return { response, body, cookie: response.headers.get('set-cookie')?.split(';')[0] || '' };
}

async function main() {
  await fs.mkdir(temp, { recursive: true });
  const server = spawn(process.execPath, ['deploy/server.js'], {
    cwd: ROOT,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(PORT),
      DATA_DIR: temp,
      DB_FILE: path.join(temp, 'medical.sqlite'),
      BACKUP_DIR: path.join(temp, 'backups'),
      UPLOAD_DIR: path.join(temp, 'uploads'),
      IMAGES_DB: path.join(temp, 'images.json'),
      LICENSE_FILE_DIR: path.join(temp, 'license-files'),
      TASK_FILE_DIR: path.join(temp, 'task-files'),
      ADMIN_PASSWORD,
      PUBLIC_BASE_URL: BASE,
      SEED_DATA: '0',
      NO_GZIP: '1'
    }
  });
  let logs = '';
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });

  try {
    try {
      await waitFor(async () => {
        const response = await fetch(BASE + '/api/ready');
        return response.status === 200;
      }, '生产服务启动');
    } catch (error) {
      if (logs) console.error(logs.slice(-4000));
      throw error;
    }

    const health = await fetch(BASE + '/api/health', {
      headers: { 'X-Forwarded-Proto': 'https' }
    });
    assert(health.status === 200, '健康检查应返回 200');
    const headers = health.headers;
    assert(headers.get('strict-transport-security')?.includes('max-age='), '缺少 HSTS');
    assert(headers.get('content-security-policy')?.includes("frame-ancestors 'none'"), '缺少 CSP');
    assert(headers.get('x-frame-options') === 'DENY', '缺少 X-Frame-Options');
    assert(headers.get('x-content-type-options') === 'nosniff', '缺少 X-Content-Type-Options');
    assert(headers.get('referrer-policy') === 'no-referrer', '缺少 Referrer-Policy');
    const healthBody = await health.json();
    assert(healthBody.appVersion === '1.0.0', '版本号不是 V1.0.0');
    assert(healthBody.readiness?.database === 'ok', '数据库就绪检查失败');

    const guestState = await (await fetch(BASE + '/api/state')).json();
    assert(Array.isArray(guestState.data?.counties), '未登录页缺少县区目录');
    assert(!guestState.data?.users && !guestState.data?.products, '未登录接口泄露内部数据');

    const firstLogin = await login(ADMIN_PASSWORD);
    assert(firstLogin.response.status === 200 && firstLogin.body.ok, '管理员登录失败：' + JSON.stringify(firstLogin.body));
    const setCookie = firstLogin.response.headers.get('set-cookie') || '';
    assert(firstLogin.cookie.startsWith('__Host-hru='), '生产会话 Cookie 名称错误');
    assert(/HttpOnly/i.test(setCookie) && /Secure/i.test(setCookie) && /SameSite=Lax/i.test(setCookie), '会话 Cookie 安全属性不足');

    const adminStateResponse = await fetch(BASE + '/api/state', { headers: { Cookie: firstLogin.cookie } });
    assert(adminStateResponse.status === 200, '管理员状态读取失败');
    const adminState = await adminStateResponse.json();
    assert(JSON.stringify(adminState).indexOf('passwordHash') < 0, '状态接口泄露密码哈希');

    const changed = await fetch(BASE + '/api/auth/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: firstLogin.cookie },
      body: JSON.stringify({ oldPassword: ADMIN_PASSWORD, newPassword: NEW_PASSWORD })
    });
    assert(changed.status === 200, '管理员修改密码失败');
    const rotatedCookie = changed.headers.get('set-cookie')?.split(';')[0] || '';
    const oldSession = await fetch(BASE + '/api/auth/me', { headers: { Cookie: firstLogin.cookie } });
    const oldSessionBody = await oldSession.json();
    assert(oldSession.status === 200 && oldSessionBody.ok === false, '改密后旧会话仍然有效');
    const oldLogin = await login(ADMIN_PASSWORD);
    assert(oldLogin.response.status === 401, '改密后旧密码仍然可登录');
    const newLogin = await login(NEW_PASSWORD);
    assert(newLogin.response.status === 200, '新密码无法登录');
    assert(newLogin.cookie && rotatedCookie, '改密未签发新会话');

    const financeCreate = await fetch(BASE + '/api/entities/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: newLogin.cookie },
      body: JSON.stringify({
        username: 'financeqr', role: 'finance', name: '扫码财务测试',
        status: 'ACTIVE', password: 'Finance!QR2026', county: '', team: '财务'
      })
    });
    assert(financeCreate.status === 201, '创建财务测试账号失败');
    const financeResponse = await fetch(BASE + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'financeqr', password: 'Finance!QR2026' })
    });
    const financeCookie = financeResponse.headers.get('set-cookie')?.split(';')[0] || '';
    assert(financeResponse.status === 200 && financeCookie, '财务账号登录失败');
    const qr = await (await fetch(BASE + '/api/auth/qr', { headers: { Cookie: financeCookie } })).json();
    const confirmed = await fetch(BASE + '/api/auth/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: financeCookie },
      body: JSON.stringify({ qid: qr.qid })
    });
    assert(confirmed.status === 200, '财务账号扫码确认失败');
    const poll = await (await fetch(BASE + '/api/auth/poll?qid=' + encodeURIComponent(qr.qid))).json();
    const redeemed = await fetch(BASE + '/api/auth/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ qid: qr.qid, loginToken: poll.loginToken })
    });
    assert(redeemed.status === 200, '扫码登录兑换失败');
    const financeSessionCookie = redeemed.headers.get('set-cookie')?.split(';')[0] || '';
    const financeMe = await (await fetch(BASE + '/api/auth/me', {
      headers: { Cookie: financeSessionCookie }
    })).json();
    assert(financeMe.ok && financeMe.user === 'financeqr' && financeMe.role === 'finance', '扫码登录发生角色越权');

    const evil = await fetch(BASE + '/api/state', {
      headers: { Origin: 'https://evil.example', Cookie: newLogin.cookie }
    });
    assert(evil.status === 403, '恶意跨站请求未被拒绝');
    const nativeHealth = await fetch(BASE + '/api/health', {
      headers: { Origin: 'https://localhost' }
    });
    assert(nativeHealth.status === 200, '原生壳健康检查被误拦');
    assert(nativeHealth.headers.get('access-control-allow-origin') === 'https://localhost', '原生壳健康检查缺少受控 CORS');
    const options = await fetch(BASE + '/api/health', {
      method: 'OPTIONS',
      headers: { Origin: 'https://localhost' }
    });
    assert(options.status === 204, '原生壳预检失败');

    const weakRegister = await fetch(BASE + '/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '弱密码测试', username: 'weakpwd', password: '123456',
        county: '双桥区', phone: '13800009991'
      })
    });
    assert(weakRegister.status === 400, '生产环境弱密码注册未被拒绝');
    const registered = await fetch(BASE + '/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '安全注册测试', username: 'secureuser', password: 'Secure!Pass2026',
        county: '双桥区', phone: '13800009992'
      })
    });
    const registeredBody = await registered.json();
    assert(registered.status === 200 && registeredBody.ok, '安全注册失败：' + JSON.stringify(registeredBody));
    assert(!registeredBody.registration?.passwordHash, '注册响应泄露密码哈希');

    await fs.writeFile(path.join(temp, 'uploads', 'test-photo.bin'), 'backup-upload', 'utf8');
    const backupResponse = await fetch(BASE + '/api/admin/backup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: newLogin.cookie },
      body: '{}'
    });
    const backupBody = await backupResponse.json();
    assert(backupResponse.status === 200 && backupBody.ok, '备份创建失败：' + JSON.stringify(backupBody));
    const bundle = path.join(temp, 'backups', backupBody.backup);
    const manifest = JSON.parse(await fs.readFile(path.join(bundle, 'manifest.json'), 'utf8'));
    assert(manifest.database?.quickCheck === 'ok' && /^[a-f0-9]{64}$/.test(manifest.database.sha256), '备份清单不完整');
    assert(manifest.uploads?.files >= 1 && manifest.uploads.entries?.every(item => /^[a-f0-9]{64}$/.test(item.sha256)),
      '备份未完整登记产品图片或文件摘要');
    await fs.access(path.join(bundle, 'uploads', 'test-photo.bin'));

    const restoreTarget = path.join(temp, 'restore-target');
    await fs.mkdir(restoreTarget, { recursive: true });
    const restore = spawn(process.execPath, ['deploy/restore-backup.js', bundle, '--confirm'], {
      cwd: ROOT,
      windowsHide: true,
      env: { ...process.env, DATA_DIR: restoreTarget },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let restoreLog = '';
    restore.stdout.on('data', chunk => { restoreLog += chunk; });
    restore.stderr.on('data', chunk => { restoreLog += chunk; });
    const restoreCode = await new Promise(resolve => restore.on('exit', resolve));
    assert(restoreCode === 0, '恢复演练失败：' + restoreLog);
    const restored = new Database(path.join(restoreTarget, 'medical.sqlite'), { readonly: true });
    try {
      assert(restored.pragma('quick_check', { simple: true }) === 'ok', '恢复后的数据库校验失败');
      assert(restored.prepare("SELECT value FROM metadata WHERE key='initialized'").get()?.value, '恢复后的数据库缺少初始化记录');
    } finally {
      restored.close();
    }
    assert(restoreLog.includes('恢复完成'), '恢复脚本未报告成功');

    console.log('✓ 生产安全与备份回归通过');
  } finally {
    server.kill('SIGTERM');
    await waitFor(async () => server.exitCode !== null, '测试服务退出', 10000).catch(() => {
      server.kill('SIGKILL');
    });
    if (server.exitCode && server.exitCode !== 0 && logs) console.error(logs.slice(-4000));
    await fs.rm(temp, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.stack || error.message);
  process.exit(1);
});
