import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const EDGE='C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE='http://127.0.0.1:8080';
const PORT=9341;
const profile=path.join(os.tmpdir(),`codex-product-scan-${process.pid}-${Date.now()}`);
const shots=path.join(os.tmpdir(),`codex-product-scan-shots-${process.pid}-${Date.now()}`);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function assert(c,m){if(!c)throw new Error(m);}
async function waitFor(fn,label,timeout=120000){const d=Date.now()+timeout;let last;while(Date.now()<d){try{const v=await fn();if(v)return v;}catch(e){last=e;}await sleep(200);}throw new Error(`${label}${last?`: ${last.message}`:''}`);}
class Cdp{
  constructor(url){this.url=url;this.id=1;this.pending=new Map();this.listeners=new Map();}
  async open(){this.ws=new WebSocket(this.url);await new Promise((r,j)=>{this.ws.addEventListener('open',r,{once:true});this.ws.addEventListener('error',j,{once:true});});this.ws.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.id){const p=this.pending.get(m.id);if(!p)return;this.pending.delete(m.id);return m.error?p.reject(new Error(m.error.message)):p.resolve(m.result);}for(const fn of this.listeners.get(m.method)||[])fn(m.params);});}
  on(method,fn){if(!this.listeners.has(method))this.listeners.set(method,[]);this.listeners.get(method).push(fn);}
  send(method,params={}){const id=this.id++;return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params}));});}
  async eval(expression){const r=await this.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
  close(){try{this.ws.close();}catch{}}
}
async function login(cdp){const r=await cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'12345'})}).then(async x=>({status:x.status,body:await x.json()}))`);assert(r.status===200&&r.body.ok,'管理员登录失败');}
async function click(cdp,selector){const ok=await cdp.eval(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});if(!n)return false;n.click();return true;})()`);assert(ok,`点击失败: ${selector}`);await sleep(250);}
async function shot(cdp,name){const r=await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});const f=path.join(shots,name+'.png');await fs.writeFile(f,Buffer.from(r.data,'base64'));return f;}
async function main(){
  await fs.mkdir(profile,{recursive:true});await fs.mkdir(shots,{recursive:true});
  const edge=spawn(EDGE,['--headless=new',`--remote-debugging-port=${PORT}`,`--user-data-dir=${profile}`,'--no-first-run','--disable-gpu','--window-size=1280,1000','about:blank'],{stdio:'ignore',windowsHide:true});
  let cdp;const errors=[];
  try{
    await waitFor(async()=>(await(await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(x=>x.type==='page'),'浏览器启动',20000);
    const targets=await(await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();cdp=new Cdp(targets.find(x=>x.type==='page').webSocketDebuggerUrl);await cdp.open();await cdp.send('Page.enable');await cdp.send('Runtime.enable');cdp.on('Runtime.exceptionThrown',e=>errors.push(e.exceptionDetails?.exception?.description||e.exceptionDetails?.text||'unknown'));
    await cdp.send('Page.navigate',{url:`${BASE}/admin-pc/index.html`});await waitFor(async()=>(await cdp.eval('document.readyState'))==='complete','页面加载',20000);await login(cdp);
    await cdp.send('Page.navigate',{url:`${BASE}/admin-pc/index.html`});
    try {
      await waitFor(async()=>{const s=await cdp.eval(`({user:window.__CLOUD_USER__,text:(document.body&&document.body.innerText)||'',ready:document.readyState})`);return s.ready==='complete'&&s.user==='admin'&&s.text.includes('经营概览');},'登录',30000);
    } catch (error) {
      const debug=await cdp.eval(`({url:location.href,user:window.__CLOUD_USER__,role:window.__CLOUD_ROLE__,text:(document.body&&document.body.innerText)||'',html:(document.body&&document.body.innerHTML||'').slice(0,1000)})`);
      console.error(JSON.stringify({debug,errors},null,2));
      throw error;
    }
    await click(cdp,'[data-nav="products"]');await click(cdp,'[data-nav="products.edit?mode=new"]');
    await waitFor(async()=>await cdp.eval(`Boolean(document.getElementById('product-box-camera'))`),'新增药品页面');
    const formLabels=await cdp.eval(`Array.from(document.querySelectorAll('#prod-form .field label')).map(el=>el.innerText.trim())`);
    assert(!formLabels.includes('仓储')&&!formLabels.includes('发货方'),'新增药品表单仍显示仓储或发货方');
    assert(formLabels.includes('药品类别'),'新增药品表单缺少药品类别');
    const drugOptions=await cdp.eval(`Array.from(document.querySelectorAll('#prod-form [name="drugType"] option')).map(el=>el.value)`);
    assert(drugOptions.join('|')==='处方药|非处方药','药品类别选项不正确');
    const template=await cdp.eval(`(()=>{const s=window.UI.productImportTemplateSheets();return {headers:s[0].rows[0],instructions:s[1].rows};})()`);
    assert(template.headers.includes('药品类别')&&!template.headers.includes('仓储')&&!template.headers.includes('发货方'),'批量模板仍包含仓储/发货方或缺少药品类别');
    await click(cdp,'#product-image-upload');
    assert(await cdp.eval(`document.getElementById('product-image-camera').getAttribute('capture')==='environment'`),'药品图片未开启手机拍照');
    await cdp.eval(`document.querySelector('#global-modal [data-close]').click()`);
    await cdp.eval(`(async()=>{
      const canvas=document.createElement('canvas');canvas.width=1000;canvas.height=650;
      const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,1000,650);ctx.fillStyle='#102e2b';
      ctx.font='bold 58px Microsoft YaHei';ctx.fillText('阿莫西林胶囊',80,140);
      ctx.font='38px Microsoft YaHei';ctx.fillText('规格 0.25g×36粒/盒',80,245);ctx.fillText('产地 山东·济南',80,335);
      ctx.fillText('生产企业 济南永宁制药有限公司',80,425);ctx.font='bold 34px Arial';ctx.fillText('OTC  869000000001',80,530);
      const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));
      const file=new File([blob],'药品盒.png',{type:'image/png'});const input=document.getElementById('product-box-camera');const dt=new DataTransfer();dt.items.add(file);input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await waitFor(async()=>{
      const text=await cdp.eval(`document.getElementById('product-scan-result').innerText||''`);
      return text.includes('已自动填写')||text.includes('未识别到可用字段');
    },'药品盒OCR',120000);
    const fields=await cdp.eval(`(()=>{const d=document.querySelector('#product-scan-result details');if(d)d.open=true;return {name:document.querySelector('#prod-form [name="name"]').value,spec:document.querySelector('#prod-form [name="spec"]').value,origin:document.querySelector('#prod-form [name="origin"]').value,maker:document.querySelector('#prod-form [name="maker"]').value,status:document.getElementById('product-scan-status').innerText,result:document.getElementById('product-scan-result').innerText,raw:(document.querySelector('#product-scan-result pre')||{}).innerText||''};})()`);
    assert(fields.name.includes('阿莫西林'),'OCR未识别产品名称: '+JSON.stringify(fields));
    assert(fields.spec.includes('0.25g'),'OCR未识别规格: '+JSON.stringify(fields));
    assert(fields.origin.includes('山东'),'OCR未识别产地: '+JSON.stringify(fields));
    assert(fields.maker.includes('制药')||fields.maker.includes('药业'),'OCR未识别厂家: '+JSON.stringify(fields));
    const scanShot=await shot(cdp,'product-box-scan-result');
    assert(errors.length===0,`前端运行时异常: ${errors.join(' | ')}`);
    console.log(JSON.stringify({ok:true,fields,templateHeaders:template.headers,scanShot},null,2));
  }finally{
    if(cdp){try{await cdp.send('Browser.close');}catch{}cdp.close();}try{edge.kill();}catch{}await sleep(500);
    const tmp=path.resolve(os.tmpdir()),target=path.resolve(profile);if(target.startsWith(tmp+path.sep)&&path.basename(target).startsWith('codex-product-scan-'))await fs.rm(target,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
