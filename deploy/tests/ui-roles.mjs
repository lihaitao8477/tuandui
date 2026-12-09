import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SERVER_PORT = 8103;
const CDP_PORT = 9339;
const BASE = `http://127.0.0.1:${SERVER_PORT}`;
const temp = path.join(os.tmpdir(), `codex-roles-ui-${process.pid}-${Date.now()}`);
const profile = path.join(temp, 'browser');
const shots = path.join(os.tmpdir(), `codex-roles-ui-shots-${process.pid}-${Date.now()}`);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function assert(condition, message) { if (!condition) throw new Error(message); }
async function waitFor(fn, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try { const value = await fn(); if (value) return value; }
    catch (error) { last = error; }
    await sleep(120);
  }
  throw new Error(`${label}${last ? `: ${last.message}` : ''}`);
}
class Cdp {
  constructor(url) { this.url=url; this.nextId=1; this.pending=new Map(); this.listeners=new Map(); }
  async open() {
    this.ws=new WebSocket(this.url);
    await new Promise((resolve,reject)=>{this.ws.addEventListener('open',resolve,{once:true});this.ws.addEventListener('error',reject,{once:true});});
    this.ws.addEventListener('message',event=>{
      const message=JSON.parse(String(event.data));
      if(message.id){const pending=this.pending.get(message.id);if(!pending)return;this.pending.delete(message.id);return message.error?pending.reject(new Error(message.error.message)):pending.resolve(message.result);}
      for(const listener of this.listeners.get(message.method)||[])listener(message.params);
    });
  }
  on(method,listener){if(!this.listeners.has(method))this.listeners.set(method,[]);this.listeners.get(method).push(listener);}
  send(method,params={}){const id=this.nextId++;return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params}));});}
  async eval(expression){const result=await this.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result.value;}
  close(){try{this.ws.close();}catch{}}
}
async function login(cdp){const result=await cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'12345'})}).then(async r=>({status:r.status,body:await r.json()}))`);assert(result.status===200&&result.body.ok,'管理员登录失败');}
async function click(cdp,selector,text){const ok=await cdp.eval(`(()=>{const nodes=Array.from(document.querySelectorAll(${JSON.stringify(selector)}));const node=${text?`nodes.find(el=>el.innerText.includes(${JSON.stringify(text)}))`:'nodes[0]'};if(!node)return false;node.click();return true;})()`);assert(ok,`点击失败: ${selector}`);await sleep(250);}
async function shot(cdp,name){const result=await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});const file=path.join(shots,name+'.png');await fs.writeFile(file,Buffer.from(result.data,'base64'));return file;}

async function main(){
  await fs.mkdir(temp,{recursive:true}); await fs.mkdir(profile,{recursive:true}); await fs.mkdir(shots,{recursive:true});
  const source=new Database(path.join(ROOT,'deploy','data','medical.sqlite'),{readonly:true}); await source.backup(path.join(temp,'medical.sqlite')); source.close();
  const server=spawn(process.execPath,['deploy/server.js'],{cwd:ROOT,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,PORT:String(SERVER_PORT),DATA_DIR:temp,DB_FILE:path.join(temp,'medical.sqlite'),UPLOAD_DIR:path.join(temp,'uploads'),LICENSE_FILE_DIR:path.join(temp,'license-files'),ADMIN_PASSWORD:'12345',COOKIE_SECURE:'0',NO_GZIP:'1'}});
  let logs=''; server.stdout.on('data',c=>{logs+=c;}); server.stderr.on('data',c=>{logs+=c;});
  const edge=spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new',`--remote-debugging-port=${CDP_PORT}`,`--user-data-dir=${profile}`,'--no-first-run','--disable-gpu','--window-size=1440,1000','about:blank'],{stdio:'ignore',windowsHide:true});
  let cdp; const errors=[];
  try{
    await waitFor(async()=>(await fetch(`${BASE}/api/health`)).ok,'测试服务启动');
    await waitFor(async()=>(await(await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()).find(x=>x.type==='page'),'浏览器启动');
    const targets=await(await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json(); cdp=new Cdp(targets.find(x=>x.type==='page').webSocketDebuggerUrl); await cdp.open(); await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); cdp.on('Runtime.exceptionThrown',e=>errors.push(e.exceptionDetails?.exception?.description||e.exceptionDetails?.text||'unknown'));
    await cdp.send('Page.navigate',{url:`${BASE}/admin-pc/index.html`}); await waitFor(async()=>(await cdp.eval('document.readyState'))==='complete','页面加载'); await login(cdp);
    await cdp.send('Page.navigate',{url:`${BASE}/admin-pc/index.html`}); await waitFor(async()=>{const s=await cdp.eval(`({user:window.__CLOUD_USER__,text:document.body.innerText})`);return s.user==='admin'&&s.text.includes('经营概览');},'登录');
    await click(cdp,'[data-nav="roles"]'); await waitFor(async()=>(await cdp.eval('document.body.innerText')).includes('运营人员'),'角色列表');
    const editButtons=await cdp.eval(`document.querySelectorAll('button[data-nav^="roles.detail"]').length`); assert(editButtons===4,'角色列表编辑按钮数量不正确');
    await click(cdp,'button[data-nav^="roles.detail"]','编辑');
    await waitFor(async()=>await cdp.eval(`document.querySelectorAll('[data-role-permission]').length===8`),'权限编辑页');
    const checked=await cdp.eval(`document.querySelectorAll('[data-role-permission]:checked').length`); assert(checked===8,'超级管理员应默认拥有全部权限');
    const disabled=await cdp.eval(`document.querySelectorAll('[data-role-permission]:disabled').length`); assert(disabled===8,'超级管理员权限应锁定');
    const editShot=await shot(cdp,'roles-edit-super-admin');
    await click(cdp,'[data-nav="roles"]'); await click(cdp,'[data-nav="roles.detail?code=operator&edit=1"]');
    await waitFor(async()=>await cdp.eval(`document.querySelectorAll('[data-role-permission]').length===8`),'运营人员权限编辑');
    const before=await cdp.eval(`document.querySelectorAll('[data-role-permission]:checked').length`); assert(before===4,'运营人员默认权限数不正确');
    await cdp.eval(`document.querySelector('[data-role-permission="products.manage"]').click()`);
    await cdp.eval(`document.getElementById('role-save').click()`);
    await sleep(1200);
    const saveText=await cdp.eval('document.body.innerText');
    assert(saveText.includes('3 / 8 项'),'权限保存结果: '+saveText.slice(0,800));
    const saved=await cdp.eval(`({text:document.body.innerText, role:window.Store.get('roles').find(r=>r.code==='operator')})`);
    assert(saved.role.permissions.length===3&&!saved.role.permissions.includes('products.manage'),'页面保存后权限数据不正确');
    const savedShot=await shot(cdp,'roles-saved-operator');
    assert(errors.length===0,`前端运行时异常: ${errors.join(' | ')}`);
    console.log(JSON.stringify({ok:true,editButtons,before,after:saved.role.permissions,editShot,savedShot},null,2));
  }finally{
    if(cdp){try{await cdp.send('Browser.close');}catch{}cdp.close();} try{edge.kill();}catch{} try{server.kill();}catch{} await sleep(500);
    const tmp=path.resolve(os.tmpdir()),target=path.resolve(temp); if(target.startsWith(tmp+path.sep)&&path.basename(target).startsWith('codex-roles-ui-'))await fs.rm(target,{recursive:true,force:true});
    if(server.exitCode&&server.exitCode!==0&&logs)process.stderr.write(logs.slice(-4000));
  }
}
main().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
