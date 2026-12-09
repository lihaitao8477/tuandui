import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8131;
const CDP_PORT = 9366;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = path.join(os.tmpdir(), `codex-gift-image-${process.pid}-${Date.now()}`);
const profile = path.join(temp, 'browser');
const uploadFile = path.join(ROOT, 'deploy', 'public', 'salesman', 'icons', 'icon-192.png');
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
    await cdp.send('DOM.enable');
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => (await cdp.eval('document.readyState')) === 'complete', '管理端加载');
    await cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'12345'})}).then(r=>r.json())`);
    await cdp.send('Page.navigate', { url: `${BASE}/admin-pc/index.html` });
    await waitFor(async () => await cdp.eval(`window.__CLOUD_USER__ === 'admin' && typeof window.__testNav === 'function'`), '管理端登录');

    await cdp.eval(`window.__testNav('gifts.edit', {mode:'new'})`);
    await waitFor(async () => !!(await cdp.eval(`document.getElementById('gift-image-upload')`)), '兑换商品表单');
    const initial = await cdp.eval(`(() => {
      const form = document.getElementById('gift-form');
      const status = form.querySelector('[name="status"]');
      return {
        uploadButton: !!document.getElementById('gift-image-upload'),
        preview: !!document.querySelector('#gift-image-preview .gift-media'),
        status: status.value,
        statusText: status.selectedOptions[0]?.textContent || '',
        statusOptions: Array.from(status.options).map(option => option.textContent)
      };
    })()`);
    assert(initial.uploadButton && initial.preview, `商品图片上传区缺失: ${JSON.stringify(initial)}`);
    assert(initial.status === 'ACTIVE' && initial.statusText === '已启用', `状态未中文化: ${JSON.stringify(initial)}`);
    assert(initial.statusOptions.join(',') === '已启用,已下架', `状态下拉选项不正确: ${JSON.stringify(initial.statusOptions)}`);

    await cdp.eval(`document.getElementById('gift-image-upload').click()`);
    await waitFor(async () => !!(await cdp.eval(`document.querySelector('#global-modal #product-image-file')`)), '商品图片上传弹窗');
    const cameraCapture = await cdp.eval(`document.querySelector('#product-image-camera')?.getAttribute('capture') || ''`);
    assert(cameraCapture === 'environment', '手机拍照入口没有调用后置摄像头');
    const doc = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const input = await cdp.send('DOM.querySelector', {
      nodeId: doc.root.nodeId,
      selector: '#product-image-file'
    });
    assert(input.nodeId, '未找到本地图片上传控件');
    await cdp.send('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [uploadFile] });
    await waitFor(async () => {
      const preview = await cdp.eval(`document.querySelector('#product-upload-preview img')?.src || ''`);
      return preview.startsWith('data:image/');
    }, '上传弹窗图片预览');
    const previewSize = await cdp.eval(`(() => {
      const box = document.querySelector('#product-upload-preview');
      const media = box?.querySelector('.gift-media');
      const image = media?.querySelector('img');
      const b = box?.getBoundingClientRect();
      const m = media?.getBoundingClientRect();
      const i = image?.getBoundingClientRect();
      return {
        boxWidth:Math.round(b?.width || 0), boxHeight:Math.round(b?.height || 0),
        mediaWidth:Math.round(m?.width || 0), mediaHeight:Math.round(m?.height || 0),
        imageWidth:Math.round(i?.width || 0), imageHeight:Math.round(i?.height || 0)
      };
    })()`);
    assert(previewSize.mediaWidth >= previewSize.boxWidth * 0.95 &&
      previewSize.mediaHeight >= previewSize.boxHeight * 0.95 &&
      previewSize.imageWidth >= previewSize.boxWidth * 0.95 &&
      previewSize.imageHeight >= previewSize.boxHeight * 0.95 &&
      previewSize.imageWidth <= previewSize.boxWidth + 2 &&
      previewSize.imageHeight <= previewSize.boxHeight + 2,
      `上传图片未铺满预览区域: ${JSON.stringify(previewSize)}`);
    await cdp.eval(`document.querySelector('#global-modal [data-ok]').click()`);
    const applied = await waitFor(async () => {
      const value = await cdp.eval(`(() => ({
        hidden: document.querySelector('#gift-form [name="img"]').value,
        preview: document.querySelector('#gift-image-preview img')?.src || '',
        status: document.getElementById('gift-image-status')?.textContent || ''
      }))()`);
      return value.hidden.startsWith('data:image/') && value.preview === value.hidden ? value : null;
    }, '商品图片应用并预览');
    assert(applied.status.includes('保存后同步'), `图片上传后没有预览提示: ${applied.status}`);

    const title = '图片上传测试商品 ' + Date.now();
    await cdp.eval(`(() => {
      const form = document.getElementById('gift-form');
      form.querySelector('[name="name"]').value = ${JSON.stringify(title)};
      form.querySelector('[name="spec"]').value = '测试规格';
      form.querySelector('[name="points"]').value = '100';
      form.querySelector('[name="stock"]').value = '5';
      form.querySelector('[name="limit"]').value = '1';
      form.requestSubmit();
    })()`);
    const saved = await waitFor(async () => {
      const data = await getState(adminCookie);
      return data.giftProducts.find(item => item.name === title);
    }, '保存兑换商品');
    assert(saved.img.startsWith('data:image/'), '服务端没有保存上传的图片');
    assert(saved.status === 'ACTIVE', `商品状态保存错误: ${saved.status}`);

    await cdp.eval(`window.__testNav('gifts.edit', {id:${JSON.stringify(saved.id)}})`);
    await waitFor(async () => !!(await cdp.eval(`document.getElementById('gift-form')`)), '编辑兑换商品');
    const restored = await cdp.eval(`(() => {
      const form = document.getElementById('gift-form');
      const status = form.querySelector('[name="status"]');
      return {
        image: form.querySelector('[name="img"]').value,
        preview: document.querySelector('#gift-image-preview img')?.src || '',
        statusText: status.selectedOptions[0]?.textContent || ''
      };
    })()`);
    assert(restored.image.startsWith('data:image/') && restored.preview === restored.image, '编辑时未恢复商品图片预览');
    assert(restored.statusText === '已启用', `编辑时状态未显示中文: ${restored.statusText}`);

    console.log(JSON.stringify({
      ok: true,
      localUpload: true,
      cameraCapture: true,
      imagePreview: true,
      previewSize,
      savedImage: true,
      statusLabels: initial.statusOptions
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
    if (target.startsWith(tmp + path.sep) && path.basename(target).startsWith('codex-gift-image-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
    if (server.exitCode && server.exitCode !== 0 && logs) process.stderr.write(logs.slice(-4000));
  }
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
