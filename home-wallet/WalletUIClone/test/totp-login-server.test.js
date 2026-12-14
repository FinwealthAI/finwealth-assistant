'use strict';
// Đăng nhập bằng mã Authenticator qua HTTP thật với Firefly GIẢ và SQLite tạm (không đụng Firefly / SQLite thật):
// lần đầu trên một thiết bị phải đăng nhập bằng mật khẩu (cookie thiết bị tin cậy), sau đó dùng mã được — cả trực tiếp lẫn qua Tailscale Serve
// (địa chỉ HTTPS để cài app lên điện thoại); Funnel / proxy khác vẫn bị chặn; "Mọi thiết bị" và email khác thì phải dùng mật khẩu lại.
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('http');
const fs=require('fs');
const os=require('os');
const path=require('path');
const {spawn}=require('child_process');
const {openDatabase}=require('../db');
const totp=require('../totp');
const {startFakeFirefly,OWNER,GIANG_EMAIL,PASSWORDS,T,P}=require('./fake-firefly');

const freePort=()=>new Promise(resolve=>{const probe=http.createServer();probe.listen(0,'127.0.0.1',()=>{const port=probe.address().port;probe.close(()=>resolve(port))})});
const SERVE={'X-Forwarded-For':'100.64.0.11','X-Forwarded-Proto':'https','X-Forwarded-Host':'may-chu.tailnet-mau.ts.net:8443'};

test('đăng nhập bằng mã: lần đầu dùng mật khẩu, qua Tailscale Serve được, proxy khác không',{timeout:60_000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-totp-login-')),dbFile=path.join(dir,'wallet.db'),profilesFile=path.join(dir,'profiles.json');
  fs.writeFileSync(profilesFile,JSON.stringify({profiles:[{id:P.bich,name:'Bích',token:T.bich},{id:P.giang,name:'Giang',token:T.giang}],groups:[]}));
  for(const name of ['gold-price.json','fx-rates.json'])fs.writeFileSync(path.join(dir,name),'{}');
  const secret=totp.generateSecret(),giangSecret=totp.generateSecret(),store=openDatabase(dbFile);
  store.saveSetting('totp_logins',{[OWNER]:{secret,enabledAt:new Date().toISOString()},[GIANG_EMAIL]:{secret:giangSecret,enabledAt:new Date().toISOString()}});
  const firefly=await startFakeFirefly(),port=await freePort();
  const server=spawn(process.execPath,[path.join(__dirname,'..','server.js')],{env:{...process.env,PORT:String(port),FIREFLY_URL:firefly.url,FIREFLY_TOKEN:T.bich,FIREFLY_PROFILES_FILE:profilesFile,WALLET_DB_FILE:dbFile,GOLD_PRICE_CACHE_FILE:path.join(dir,'gold-price.json'),FX_RATES_CACHE_FILE:path.join(dir,'fx-rates.json'),ALLOWED_HOSTS:'localhost,127.0.0.1,may-chu.tailnet-mau.ts.net',ANTHROPIC_API_KEY:'',MAIL_SINK_PORT:'',SMTP_HOST:''},stdio:['ignore','pipe','pipe']});
  let logs='';server.stdout.on('data',chunk=>logs+=chunk);server.stderr.on('data',chunk=>logs+=chunk);
  t.after(async()=>{server.kill();await firefly.close();fs.rmSync(dir,{recursive:true,force:true})});

  // Mỗi "thiết bị" là một hộp cookie riêng (như trình duyệt, hay app cài trên màn hình chính).
  const device=()=>({jar:new Map()});
  const call=(dev,method,url,{body,headers={}}={})=>new Promise((resolve,reject)=>{
    const payload=body?JSON.stringify(body):null,cookie=[...dev.jar].map(([k,v])=>`${k}=${v}`).join('; ');
    const req=http.request({host:'127.0.0.1',port,path:url,method,headers:{Host:'localhost',...(cookie?{Cookie:cookie}:{}),...(method!=='GET'?{'Content-Type':'application/json'}:{}),...(payload?{'Content-Length':Buffer.byteLength(payload)}:{}),...headers}},res=>{
      for(const line of res.headers['set-cookie']||[]){const [pair]=line.split(';'),eq=pair.indexOf('='),name=pair.slice(0,eq),value=pair.slice(eq+1);if(/Max-Age=0\b/.test(line)||!value)dev.jar.delete(name);else dev.jar.set(name,value)}
      let raw='';res.on('data',chunk=>raw+=chunk);res.on('end',()=>{let parsed=null;try{parsed=JSON.parse(raw)}catch{}resolve({status:res.statusCode,body:parsed,raw,cookies:res.headers['set-cookie']||[]})});
    });
    req.on('error',reject);if(payload)req.write(payload);req.end();
  });
  const ready=device();
  for(let i=0;i<100;i++){try{if((await call(ready,'GET','/manifest.webmanifest')).status===200)break}catch{}await new Promise(resolve=>setTimeout(resolve,100))}
  // Mã đúng cho lần đăng nhập kế tiếp: bước mới hơn bước đã dùng (mỗi mã một lần) và trong ±1 bước so với ĐỒNG HỒ LÚC GỬI. Tính ngay lúc dùng,
  // và nếu đang sát ranh giới 30 giây thì chờ qua ranh giới — tránh test chập chờn khi máy chủ kiểm mã đúng lúc vừa sang bước mới.
  const STEP_MS=totp.STEP_SECONDS*1000;let used=-Infinity;
  const nextCode=async(key=secret)=>{
    const into=Date.now()%STEP_MS;if(into>STEP_MS-1500)await new Promise(resolve=>setTimeout(resolve,STEP_MS-into+100));
    used=Math.max(used+1,totp.stepAt(Date.now())-1);return totp.codeAt(key,used);
  };
  const loginCode=async(dev,{email=OWNER,code,headers}={})=>call(dev,'POST','/api/auth/login-code',{body:{email,code:code??await nextCode()},headers});
  const loginPassword=(dev,{email=OWNER,password=PASSWORDS[OWNER],headers}={})=>call(dev,'POST','/api/auth/login',{body:{email,password},headers});

  const phone=device();
  await t.test('thiết bị mới: mã đúng vẫn bị từ chối, bảo dùng mật khẩu (không tốn lượt sai)',async()=>{
    const res=await loginCode(phone,{code:totp.codeAt(secret,totp.stepAt(Date.now())),headers:SERVE});
    assert.equal(res.status,403,res.raw);assert.equal(res.body.code,'device_untrusted');assert.match(res.body.message,/Lần đầu trên thiết bị này/);
    assert.ok(!phone.jar.has('homewallet_session'));
  });
  await t.test('mật khẩu sai không gắn thiết bị; mật khẩu đúng (qua Tailscale Serve) gắn cookie thiết bị tin cậy',async()=>{
    const wrong=await loginPassword(phone,{password:'sai-mat-khau-roi-nhe',headers:SERVE});
    assert.equal(wrong.status,401,wrong.raw);assert.ok(!phone.jar.has('homewallet_device'));
    const ok=await loginPassword(phone,{headers:SERVE});
    assert.equal(ok.status,200,ok.raw+logs);
    assert.ok(phone.jar.has('homewallet_session')&&phone.jar.has('homewallet_device'));
    assert.match(ok.cookies.find(line=>line.startsWith('homewallet_device=')),/HttpOnly; SameSite=Strict; Max-Age=34560000/);
    assert.match(logs,/Đăng nhập \(mật khẩu\): owner@example\.test .* từ 100\.64\.0\.11/,'nhật ký ghi IP Tailscale của điện thoại, không phải tailscaled');
    const info=await call(phone,'GET','/api/auth/totp',{headers:SERVE});
    assert.equal(info.status,200,info.raw);assert.equal(info.body.data.localNetwork,true);assert.equal(info.body.data.trustedDevice,true);
  });
  await t.test('thiết bị đã tin cậy: đăng nhập bằng mã qua Tailscale Serve và trực tiếp; mã dùng rồi bị từ chối',async()=>{
    await call(phone,'POST','/api/auth/logout',{headers:SERVE});assert.ok(!phone.jar.has('homewallet_session'));assert.ok(phone.jar.has('homewallet_device'),'đăng xuất thường vẫn nhớ thiết bị');
    const code=await nextCode(),viaServe=await loginCode(phone,{code,headers:SERVE});
    assert.equal(viaServe.status,200,viaServe.raw);assert.ok(phone.jar.has('homewallet_session'));
    assert.ok(!viaServe.cookies.some(line=>line.startsWith('homewallet_device=')),'đăng nhập bằng mã không tự gia hạn tin cậy bằng cookie mới');
    assert.equal((await loginCode(phone,{code,headers:SERVE})).status,401,'mỗi mã một lần');
    assert.equal((await loginCode(phone)).status,200,'trực tiếp (http://IP:8081) vẫn được');
  });
  await t.test('Funnel / proxy khác / thiết bị của email khác: vẫn phải dùng mật khẩu',async()=>{
    for(const headers of [{...SERVE,'X-Forwarded-For':'203.0.113.9'},{...SERVE,'Tailscale-Funnel-Request':'?1'},{'X-Forwarded-For':'100.64.0.11, 203.0.113.9'},{...SERVE,'X-Real-IP':'100.64.0.11'}]){
      const res=await loginCode(phone,{headers,code:'000000'});assert.equal(res.status,403,JSON.stringify(headers));assert.match(res.body.message,/chỉ dùng được qua Tailscale/);
    }
    const other=await loginCode(phone,{email:GIANG_EMAIL,code:totp.codeAt(giangSecret,totp.stepAt(Date.now()))});
    assert.equal(other.status,403);assert.equal(other.body.code,'device_untrusted','thiết bị tin cậy của chủ không dùng được cho Giang');
    const forged=device();forged.jar.set('homewallet_device','a'.repeat(64));
    assert.equal((await loginCode(forged,{code:'000000'})).body.code,'device_untrusted','cookie tự bịa');
  });
  await t.test('"Mọi thiết bị": xóa tin cậy, lần sau lại phải dùng mật khẩu',async()=>{
    const laptop=device();assert.equal((await loginPassword(laptop)).status,200);
    const out=await call(phone,'POST','/api/auth/logout-all',{headers:SERVE});assert.equal(out.status,200,out.raw);
    assert.ok(!phone.jar.has('homewallet_device'));
    assert.equal((await loginCode(laptop,{code:'000000'})).body?.code,'device_untrusted','cả các thiết bị khác của email này');
    assert.equal((await loginPassword(laptop)).status,200);
    assert.equal((await loginCode(laptop)).status,200,'đăng nhập lại bằng mật khẩu thì dùng mã được tiếp');
  });
});
