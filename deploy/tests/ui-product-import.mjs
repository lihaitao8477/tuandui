import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT=path.resolve(import.meta.dirname,'..','..');
const SERVER_PORT=8104;
const CDP_PORT=9340;
const BASE=`http://127.0.0.1:${SERVER_PORT}`;
const temp=path.join(os.tmpdir(),`codex-product-import-${process.pid}-${Date.now()}`);
const profile=path.join(temp,'browser');
const shots=path.join(os.tmpdir(),`codex-product-import-shots-${process.pid}-${Date.now()}`);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function assert(c,m){if(!c)throw new Error(m);}
async function waitFor(fn,label,timeout=20000){const deadline=Date.now()+timeout;let last;while(Date.now()<deadline){try{const v=await fn();if(v)return v;}catch(e){last=e;}await sleep(120);}throw new Error(`${label}${last?`: ${last.message}`:''}`);}
class Cdp{
  constructor(url){this.url=url;this.nextId=1;this.pending=new Map();this.listeners=new Map();}
  async open(){this.ws=new WebSocket(this.url);await new Promise((r,j)=>{this.ws.addEventListener('open',r,{once:true});this.ws.addEventListener('error',j,{once:true});});this.ws.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.id){const p=this.pending.get(m.id);if(!p)return;this.pending.delete(m.id);return m.error?p.reject(new Error(m.error.message)):p.resolve(m.result);}for(const fn of this.listeners.get(m.method)||[])fn(m.params);});}
  on(method,fn){if(!this.listeners.has(method))this.listeners.set(method,[]);this.listeners.get(method).push(fn);}
  send(method,params={}){const id=this.nextId++;return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params}));});}
  async eval(expression){const r=await this.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
  close(){try{this.ws.close();}catch{}}
}
async function login(cdp){const r=await cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'12345'})}).then(async x=>({status:x.status,body:await x.json()}))`);assert(r.status===200&&r.body.ok,'管理员登录失败');}
async function click(cdp,selector){const ok=await cdp.eval(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});if(!n)return false;n.click();return true;})()`);assert(ok,`点击失败: ${selector}`);await sleep(250);}
async function shot(cdp,name){const r=await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});const f=path.join(shots,name+'.png');await fs.writeFile(f,Buffer.from(r.data,'base64'));return f;}
async function main(){
  await fs.mkdir(temp,{recursive:true});await fs.mkdir(profile,{recursive:true});await fs.mkdir(shots,{recursive:true});
  const source=new Database(path.join(ROOT,'deploy','data','medical.sqlite'),{readonly:true});await source.backup(path.join(temp,'medical.sqlite'));source.close();
  const server=spawn(process.execPath,['deploy/server.js'],{cwd:ROOT,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,PORT:String(SERVER_PORT),DATA_DIR:temp,DB_FILE:path.join(temp,'medical.sqlite'),UPLOAD_DIR:path.join(temp,'uploads'),LICENSE_FILE_DIR:path.join(temp,'license-files'),ADMIN_PASSWORD:'12345',COOKIE_SECURE:'0',NO_GZIP:'1'}});
  let logs='';server.stdout.on('data',c=>{logs+=c;});server.stderr.on('data',c=>{logs+=c;});
  const edge=spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new',`--remote-debugging-port=${CDP_PORT}`,`--user-data-dir=${profile}`,'--no-first-run','--disable-gpu','--window-size=1440,1000','about:blank'],{stdio:'ignore',windowsHide:true});
  let cdp;const errors=[];
  try{
    await waitFor(async()=>(await fetch(`${BASE}/api/health`)).ok,'测试服务启动');
    await waitFor(async()=>(await(await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()).find(x=>x.type==='page'),'浏览器启动');
    const targets=await(await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();cdp=new Cdp(targets.find(x=>x.type==='page').webSocketDebuggerUrl);await cdp.open();await cdp.send('Page.enable');await cdp.send('Runtime.enable');cdp.on('Runtime.exceptionThrown',e=>errors.push(e.exceptionDetails?.exception?.description||e.exceptionDetails?.text||'unknown'));
    await cdp.send('Page.navigate',{url:`${BASE}/admin-pc/index.html`});await waitFor(async()=>(await cdp.eval('document.readyState'))==='complete','页面加载');await login(cdp);
    await cdp.send('Page.navigate',{url:`${BASE}/admin-pc/index.html`});await waitFor(async()=>{const s=await cdp.eval(`({user:window.__CLOUD_USER__,text:document.body.innerText})`);return s.user==='admin'&&s.text.includes('经营概览');},'登录');
    await click(cdp,'[data-nav="products"]');await click(cdp,'#import');
    await waitFor(async()=>await cdp.eval(`Boolean(document.getElementById('product-template-download'))`),'导入弹窗');
    assert((await cdp.eval('document.body.innerText')).includes('下载 Excel 模板'),'缺少模板下载按钮');
    const suffix=Date.now().toString().slice(-7);
    const parsed=await cdp.eval(`(async()=>{
      const sheets=window.UI.productImportTemplateSheets();
      sheets[0].rows.push(['导入测试药品${suffix}','IMP${suffix}','10片/盒','承德','测试药厂',19.8,18.5,88,'抗生素','已上架','处方药']);
      const bytes=window.UI.buildExcelPackage(sheets);
      const file=new File([bytes],'药品批量导入-测试.xlsx',{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
      const rows=await window.UI.readSpreadsheetRows(file);
      const input=document.getElementById('product-excel-file');const dt=new DataTransfer();dt.items.add(file);input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));
      return {headers:rows[0],data:rows[1]};
    })()`);
    assert(parsed.headers[0]==='药品名称'&&parsed.data[1]==='IMP'+suffix,'Excel 解析结果不正确');
    await waitFor(async()=>(await cdp.eval('document.body.innerText')).includes('已识别 1 种药品'),'Excel 预览');
    const previewShot=await shot(cdp,'product-import-preview');
    await click(cdp,'#product-import-submit');
    await waitFor(async()=>(await cdp.eval('document.body.innerText')).includes('导入测试药品'+suffix),'导入完成');
    const product=await cdp.eval(`window.Store.get('products').find(p=>p.code==='IMP${suffix}')`);
    assert(product&&product.cat==='抗微生物药（抗生素）'&&product.price===19.8&&product.stock===88&&product.rx===true,'导入后的药品数据不正确');
    const finalShot=await shot(cdp,'product-import-result');
    assert(errors.length===0,`前端运行时异常: ${errors.join(' | ')}`);
    console.log(JSON.stringify({ok:true,code:product.code,category:product.cat,price:product.price,stock:product.stock,previewShot,finalShot},null,2));
  }finally{
    if(cdp){try{await cdp.send('Browser.close');}catch{}cdp.close();}try{edge.kill();}catch{}try{server.kill();}catch{}await sleep(500);
    const tmp=path.resolve(os.tmpdir()),target=path.resolve(temp);if(target.startsWith(tmp+path.sep)&&path.basename(target).startsWith('codex-product-import-'))await fs.rm(target,{recursive:true,force:true});
    if(server.exitCode&&server.exitCode!==0&&logs)process.stderr.write(logs.slice(-4000));
  }
}
main().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
