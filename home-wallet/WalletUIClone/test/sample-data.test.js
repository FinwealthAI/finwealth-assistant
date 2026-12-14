'use strict';
// Dữ liệu mẫu (scripts/sample-data.js) phải luôn chạy được với server.js hiện tại: tạo DB giả + Firefly giả, gọi vài API chính, đăng nhập bằng mật khẩu giả.
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('http');
const fs=require('fs');
const os=require('os');
const path=require('path');
const {spawn}=require('child_process');
const sample=require('../scripts/sample-data');

const freePort=()=>new Promise(resolve=>{const probe=http.createServer();probe.listen(0,'127.0.0.1',()=>{const port=probe.address().port;probe.close(()=>resolve(port))})});

test('Dữ liệu mẫu: server.js đọc được DB mẫu và Firefly giả',{timeout:120_000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-sample-')),firefly=await sample.startSampleFirefly(),port=await freePort();
  const {env}=sample.writeSample(dir,{fireflyPort:firefly.port});
  assert.throws(()=>sample.seedDatabase(env.WALLET_DB_FILE),/đã có/,'không ghi đè database có sẵn');
  const server=spawn(process.execPath,[path.join(__dirname,'..','server.js')],{env:{...process.env,...env,PORT:String(port)},stdio:['ignore','pipe','pipe']});
  let logs='';server.stdout.on('data',chunk=>logs+=chunk);server.stderr.on('data',chunk=>logs+=chunk);
  t.after(async()=>{server.kill();await firefly.close();fs.rmSync(dir,{recursive:true,force:true})});
  const call=(method,url,{profile,body,session=sample.SESSION_TOKENS.a}={})=>new Promise((resolve,reject)=>{
    const payload=body?JSON.stringify(body):null;
    const req=http.request({host:'127.0.0.1',port,path:url,method,headers:{Host:'localhost',...(session?{Cookie:`homewallet_session=${session}${profile?`; homewallet_profile=${profile}`:''}`}:{}),...(payload?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}:{})}},res=>{
      let raw='';res.on('data',chunk=>raw+=chunk);res.on('end',()=>{let parsed=null;try{parsed=JSON.parse(raw)}catch{}resolve({status:res.statusCode,body:parsed,raw,headers:res.headers})});
    });
    req.on('error',reject);if(payload)req.write(payload);req.end();
  });
  for(let i=0;i<100;i++){try{if((await call('GET','/api/profiles')).status===200)break}catch{}await new Promise(resolve=>setTimeout(resolve,100))}
  const {P,G}=sample;
  for(const [url,profile] of [['/api/health',G.nha1],['/api/dashboard?month=2026-11',P.a],['/api/insurance',G.nha1],['/api/social-insurance',P.a],['/api/goals',G.nha1],['/api/upcoming?days=60',G.nha1],['/api/cards',P.a],['/api/debt-report',G.nha1],['/api/gifts',G.nha1],['/api/budgets?month=2026-11',P.a]]){
    const res=await call('GET',url,{profile});assert.equal(res.status,200,`${url}: ${res.raw.slice(0,200)}\n${logs}`);
  }
  const debts=(await call('GET','/api/debt-report',{profile:G.nha1})).body.data;
  assert.deepEqual(debts.internal.pairs.map(pair=>[pair.lenderLabel,pair.borrowerLabel,pair.amount,pair.matched]),[['A','B',10e6,true]],'vay nội bộ A → B khớp hai chân');
  const login=await call('POST','/api/auth/login',{session:null,body:{email:sample.USERS.b,password:sample.PASSWORDS[sample.USERS.b]}});
  assert.equal(login.status,200,login.raw);assert.deepEqual(login.body.data,{email:sample.USERS.b,owner:false});
  assert.equal((await call('POST','/api/auth/login',{session:null,body:{email:sample.USERS.b,password:'sai-mat-khau-0000'}})).status,401);
});
