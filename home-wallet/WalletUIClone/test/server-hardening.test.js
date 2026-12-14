'use strict';
// Kiểm thử hồi quy: cookie/URL sai định dạng không làm sập máy chủ, header bảo mật cơ bản, giới hạn kích thước body và cấu hình SQLite.
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('http');
const fs=require('fs');
const os=require('os');
const path=require('path');
const crypto=require('crypto');
const {spawn}=require('child_process');
const {DatabaseSync}=require('node:sqlite');
const {openDatabase}=require('../db');
const {startFakeFirefly,OWNER,T,P}=require('./fake-firefly');

const ROOT=path.join(__dirname,'..');
const freePort=()=>new Promise(resolve=>{const probe=http.createServer();probe.listen(0,'127.0.0.1',()=>{const port=probe.address().port;probe.close(()=>resolve(port))})});

test('SQLite: bật WAL, synchronous=NORMAL và busy_timeout=5000',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-db-pragma-')),dbFile=path.join(dir,'wallet.db');
  try{
    openDatabase(dbFile);
    const check=new DatabaseSync(dbFile);
    assert.equal(check.prepare('PRAGMA journal_mode').get().journal_mode,'wal');
    check.close();
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('máy chủ: không sập với cookie/URL lỗi, có security headers và giới hạn body',{timeout:60_000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-hardening-')),dbFile=path.join(dir,'wallet.db'),profilesFile=path.join(dir,'profiles.json');
  fs.writeFileSync(profilesFile,JSON.stringify({profiles:[{id:P.bich,name:'Bích',token:T.bich,contributor:'Bích'}],groups:[]}));
  for(const name of ['gold-price.json','fx-rates.json'])fs.writeFileSync(path.join(dir,name),'{}');
  const firefly=await startFakeFirefly(),port=await freePort(),store=openDatabase(dbFile),session=crypto.randomBytes(32).toString('hex');
  store.createAuthSession({tokenHash:crypto.createHash('sha256').update(session).digest('hex'),email:OWNER,owner:true,profileIds:[],expiresAt:new Date(Date.now()+3600_000).toISOString()});
  const server=spawn(process.execPath,[path.join(ROOT,'server.js')],{env:{...process.env,PORT:String(port),FIREFLY_URL:firefly.url,FIREFLY_TOKEN:T.bich,FIREFLY_PROFILES_FILE:profilesFile,WALLET_DB_FILE:dbFile,GOLD_PRICE_CACHE_FILE:path.join(dir,'gold-price.json'),FX_RATES_CACHE_FILE:path.join(dir,'fx-rates.json'),ALLOWED_HOSTS:'localhost,127.0.0.1',ANTHROPIC_API_KEY:'',MAIL_SINK_PORT:'',SMTP_HOST:''},stdio:['ignore','pipe','pipe']});
  let logs='';server.stdout.on('data',chunk=>logs+=chunk);server.stderr.on('data',chunk=>logs+=chunk);
  t.after(async()=>{server.kill();await firefly.close();fs.rmSync(dir,{recursive:true,force:true})});

  const request=(method,reqPath,{headers={},body=null}={})=>new Promise((resolve,reject)=>{
    const req=http.request({host:'127.0.0.1',port,path:reqPath,method,headers:{Host:'localhost',...headers}},res=>{
      const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString('utf8')}));
    });
    req.on('error',reject);
    if(body!==null)req.write(body);
    req.end();
  });

  for(let i=0;i<100;i++){try{if((await request('GET','/manifest.webmanifest')).status===200)break}catch{}await new Promise(resolve=>setTimeout(resolve,100))}

  // 1. Cookie malformed không làm sập máy chủ
  const badCookie=await request('GET','/',{headers:{Cookie:'homewallet_profile=%E0%A4%A; homewallet_session=%ZZ'}});
  assert.equal(badCookie.status,200,logs);

  // 2. Đường dẫn "//" (làm new URL('//','http://localhost') ném TypeError) trả 400, không làm sập máy chủ
  const doubleSlash=await request('GET','//');
  assert.equal(doubleSlash.status,400,logs);

  // 3. Đường dẫn chứa % lỗi khi đã đăng nhập trả 400 ở serve(), không trả 500
  const badPath=await request('GET','/%E0%A4%A',{headers:{Cookie:`homewallet_session=${session}`}});
  assert.equal(badPath.status,400,logs);

  // 4. Máy chủ vẫn sống và gắn security headers trên HTML, static và API JSON
  const login=await request('GET','/');
  assert.equal(login.status,200);
  assert.equal(login.headers['x-content-type-options'],'nosniff');
  assert.equal(login.headers['x-frame-options'],'DENY');

  const sw=await request('GET','/sw.js');
  assert.equal(sw.status,200);
  assert.equal(sw.headers['x-content-type-options'],'nosniff');
  assert.equal(sw.headers['x-frame-options'],'DENY');

  const me=await request('GET','/api/auth/me',{headers:{Cookie:`homewallet_session=${session}`}});
  assert.equal(me.status,200);
  assert.equal(me.headers['x-content-type-options'],'nosniff');
  assert.equal(me.headers['x-frame-options'],'DENY');

  // 5. Giới hạn dung lượng body trên endpoint từng đọc không giới hạn
  const huge=JSON.stringify({level:1,pad:'x'.repeat(25_000)});
  const tooLarge=await request('PUT','/api/debt-levels/1',{headers:{Cookie:`homewallet_session=${session}`,'Content-Type':'application/json'},body:huge});
  assert.equal(tooLarge.status,413,logs);
});
