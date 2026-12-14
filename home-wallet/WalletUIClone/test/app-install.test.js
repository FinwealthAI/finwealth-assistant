'use strict';
// App cài lên màn hình chính (Android / iPhone, PWA): manifest + icon đúng cỡ, service worker ở gốc tải được khi chưa đăng nhập
// và KHÔNG lưu số liệu vào máy, chỉ thay trang lỗi trống bằng hướng dẫn; trang đăng nhập và trang chính đều khai báo manifest + icon iPhone.
// Máy chủ thật chạy với Firefly GIẢ và SQLite tạm (không đụng dữ liệu thật).
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('http');
const fs=require('fs');
const os=require('os');
const path=require('path');
const vm=require('vm');
const crypto=require('crypto');
const {spawn}=require('child_process');
const {openDatabase}=require('../db');
const {startFakeFirefly,OWNER,T,P}=require('./fake-firefly');

const ROOT=path.join(__dirname,'..');
const read=file=>fs.readFileSync(path.join(ROOT,file),'utf8');
const pngSize=file=>{const data=fs.readFileSync(path.join(ROOT,file));assert.deepEqual([...data.subarray(0,8)],[0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a],file);return `${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`};
const freePort=()=>new Promise(resolve=>{const probe=http.createServer();probe.listen(0,'127.0.0.1',()=>{const port=probe.address().port;probe.close(()=>resolve(port))})});

test('manifest cài được, icon đúng cỡ đã khai báo',()=>{
  const m=JSON.parse(read('manifest.webmanifest'));
  assert.deepEqual([m.id,m.start_url,m.scope,m.display],['/','/','/','standalone']);
  assert.ok(m.name&&m.short_name.length>0&&m.short_name.length<=12,'nhãn dưới icon không bị cắt');
  const purposes=new Set();
  for(const icon of m.icons){
    assert.ok(fs.existsSync(path.join(ROOT,icon.src)),icon.src);
    if(icon.type==='image/png'){assert.equal(pngSize(icon.src),icon.sizes,icon.src);purposes.add(`${icon.sizes} ${icon.purpose}`)}
  }
  // Android cần 192 + 512, và một icon "maskable" để máy tự cắt theo hình của launcher
  for(const need of ['192x192 any','512x512 any','512x512 maskable'])assert.ok(purposes.has(need),need);
  assert.equal(pngSize('icons/apple-touch-icon.png'),'180x180');
  // Trong repo: Dockerfile phải copy sw.js. Khi tự deploy, test chạy TRONG image (không có Dockerfile): sw.js có mặt là đủ.
  if(fs.existsSync(path.join(ROOT,'Dockerfile')))assert.match(read('Dockerfile'),/COPY manifest\.webmanifest sw\.js \.\//,'sw.js phải có trong image');
  else assert.ok(fs.existsSync(path.join(ROOT,'sw.js')),'sw.js phải có trong image');
});

test('service worker: không lưu gì vào máy, chỉ thay trang lỗi khi không tới được máy chủ',async()=>{
  const source=read('sw.js');
  for(const word of ['caches','indexedDB','localStorage','cache.put'])assert.ok(!source.includes(word),`sw.js không được dùng ${word}`);
  const listeners={},sandbox={self:{addEventListener:(type,fn)=>listeners[type]=fn,skipWaiting(){},clients:{claim(){}}},Response,fetch:null};
  vm.runInNewContext(source,sandbox);
  const navigate=async(fetchImpl,{mode='navigate',method='GET'}={})=>{
    sandbox.fetch=fetchImpl;let responded=null;
    listeners.fetch({request:{mode,method},respondWith:promise=>responded=promise});
    return responded&&await responded;
  };
  const offline=await navigate(()=>Promise.reject(new TypeError('Failed to fetch')));
  assert.equal(offline.status,503);assert.match(await offline.text(),/Chưa kết nối được[\s\S]*Tailscale/);
  const restarting=await navigate(()=>Promise.resolve(new Response('Bad Gateway',{status:502})));
  assert.match(await restarting.text(),/đang khởi động lại/);
  const ok=new Response('<html>ví</html>',{status:200}),login=await navigate(()=>Promise.resolve(ok));
  assert.equal(login,ok,'trang bình thường đi thẳng, không chỉnh sửa');
  const notFound=await navigate(()=>Promise.resolve(new Response('',{status:404})));
  assert.equal(notFound.status,404);
  assert.equal(await navigate(()=>{throw new Error('không được gọi')},{mode:'cors'}),null,'API/ảnh không qua service worker');
  assert.equal(await navigate(()=>{throw new Error('không được gọi')},{method:'POST'}),null);
});

test('màn hình khởi động + thanh tải: có sẵn trong trang, tắt khi dữ liệu trang đầu về, tự tắt nếu quá lâu',()=>{
  const html=read('index.html'),js=read('script.js');
  assert.ok(html.indexOf('id="bootSplash"')>0&&html.indexOf('id="bootSplash"')<html.indexOf('class="app-shell"'),'màn hình khởi động nằm trước khung app');
  assert.match(html,/splash\.classList\.add\('done'\)[\s\S]*?25000/,'quá 25 giây thì tự tắt (lỗi tải script)');
  assert.match(html,/id="loadBar"/);
  assert.match(js,/Promise\.allSettled\(\[profilesReady,firstLoad\]\)\.then\(bootDone\)/,'tắt khi hồ sơ + dữ liệu trang đầu về (kể cả lỗi)');
  assert.match(js,/async function api\(path, options = \{\}\) \{\n    loadBarStart\(\);\n    try \{[\s\S]*?\} finally \{ loadBarEnd\(\); \}/,'mọi lần gọi api đều bật/tắt thanh tải');
});

test('máy chủ: sw.js + icon tải được khi chưa đăng nhập, trang nào cũng khai báo app',{timeout:60_000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-app-install-')),dbFile=path.join(dir,'wallet.db'),profilesFile=path.join(dir,'profiles.json');
  fs.writeFileSync(profilesFile,JSON.stringify({profiles:[{id:P.bich,name:'Bích',token:T.bich,contributor:'Bích'}],groups:[]}));
  for(const name of ['gold-price.json','fx-rates.json'])fs.writeFileSync(path.join(dir,name),'{}');
  const firefly=await startFakeFirefly(),port=await freePort(),store=openDatabase(dbFile),session=crypto.randomBytes(32).toString('hex');
  store.createAuthSession({tokenHash:crypto.createHash('sha256').update(session).digest('hex'),email:OWNER,owner:true,profileIds:[],expiresAt:new Date(Date.now()+3600_000).toISOString()});
  const server=spawn(process.execPath,[path.join(ROOT,'server.js')],{env:{...process.env,PORT:String(port),FIREFLY_URL:firefly.url,FIREFLY_TOKEN:T.bich,FIREFLY_PROFILES_FILE:profilesFile,WALLET_DB_FILE:dbFile,GOLD_PRICE_CACHE_FILE:path.join(dir,'gold-price.json'),FX_RATES_CACHE_FILE:path.join(dir,'fx-rates.json'),ALLOWED_HOSTS:'localhost,127.0.0.1',ANTHROPIC_API_KEY:'',MAIL_SINK_PORT:'',SMTP_HOST:''},stdio:['ignore','pipe','pipe']});
  let logs='';server.stdout.on('data',chunk=>logs+=chunk);server.stderr.on('data',chunk=>logs+=chunk);
  t.after(async()=>{server.kill();await firefly.close();fs.rmSync(dir,{recursive:true,force:true})});
  const get=(url,cookie)=>new Promise((resolve,reject)=>{
    http.get({host:'127.0.0.1',port,path:url,headers:{Host:'localhost',...(cookie?{Cookie:`homewallet_session=${cookie}`}:{})}},res=>{
      const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));
    }).on('error',reject);
  });
  for(let i=0;i<100;i++){try{if((await get('/manifest.webmanifest')).status===200)break}catch{}await new Promise(resolve=>setTimeout(resolve,100))}

  const sw=await get('/sw.js');
  assert.equal(sw.status,200,logs);
  assert.equal(sw.body.toString('utf8'),read('sw.js'));
  assert.match(sw.headers['content-type'],/^text\/javascript/);
  assert.equal(sw.headers['cache-control'],'no-cache','bản sw.js mới có hiệu lực ngay sau deploy');
  for(const icon of JSON.parse(read('manifest.webmanifest')).icons.map(icon=>icon.src).concat('icons/apple-touch-icon.png')){
    const res=await get(`/${icon}`);assert.equal(res.status,200,icon);
  }
  assert.equal((await get('/script.js')).status,401,'mã giao diện vẫn cần đăng nhập');

  const needles=['rel="manifest"','rel="apple-touch-icon"','name="theme-color"','apple-mobile-web-app-capable','icons/icon.svg'];
  const loginPage=(await get('/')).body.toString('utf8');
  for(const needle of [...needles,"register('/sw.js')"])assert.ok(loginPage.includes(needle),`trang đăng nhập thiếu ${needle}`);
  const home=await get('/',session);
  assert.equal(home.status,200);
  for(const needle of needles)assert.ok(home.body.toString('utf8').includes(needle),`trang chính thiếu ${needle}`);
  assert.ok((await get('/script.js',session)).body.toString('utf8').includes("register('/sw.js')"),'script.js đăng ký service worker');
});
