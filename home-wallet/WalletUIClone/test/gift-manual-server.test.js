'use strict';
// Sổ hiếu hỉ: khoản mình đã đi GHI TAY (không có trong sổ thu chi) qua HTTP thật với Firefly GIẢ và SQLite tạm (không gọi Firefly thật, không đụng SQLite thật).
// Kiểm: thêm/sửa/xóa một người, ghi một lượt cho nhiều người, kiểm dữ liệu vào, chặn người của sổ khác, không bao giờ ghi gì vào Firefly.
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('http');
const fs=require('fs');
const os=require('os');
const path=require('path');
const crypto=require('crypto');
const {spawn}=require('child_process');
const {openDatabase}=require('../db');
const {startFakeFirefly,OWNER,T,P}=require('./fake-firefly');

const freePort=()=>new Promise(resolve=>{const probe=http.createServer();probe.listen(0,'127.0.0.1',()=>{const port=probe.address().port;probe.close(()=>resolve(port))})});

test('Sổ hiếu hỉ: khoản mình đã đi ghi tay',{timeout:120_000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-gift-manual-')),dbFile=path.join(dir,'wallet.db'),profilesFile=path.join(dir,'profiles.json');
  fs.writeFileSync(profilesFile,JSON.stringify({profiles:[
    {id:P.bich,name:'Bích',token:T.bich,contributor:'Bích'},{id:P.house,name:'Bin House',token:T.house,common:true},
    {id:P.fund,name:'Quỹ dự trữ',token:T.fund,fund:true,fundOwner:P.bich},{id:P.giang,name:'Giang',token:T.giang,contributor:'Giang'}
  ],groups:[{id:P.family,name:'Cả nhà',members:[P.bich,P.house,P.giang]}]}));
  for(const name of ['gold-price.json','fx-rates.json'])fs.writeFileSync(path.join(dir,name),'{}');
  const firefly=await startFakeFirefly(),port=await freePort();
  const store=openDatabase(dbFile);
  const hash=token=>crypto.createHash('sha256').update(token).digest('hex'),sessions={owner:crypto.randomBytes(32).toString('hex')};
  const expiresAt=new Date(Date.now()+3600_000).toISOString();
  store.createAuthSession({tokenHash:hash(sessions.owner),email:OWNER,owner:true,profileIds:[],expiresAt});
  const event=store.saveGiftEvent(P.family,{kind:'cuoi',title:'Đám cưới',date:'2023-03'});
  const an=store.upsertGiftPerson(P.family,{name:'An',groupLabel:'Bạn ĐH'}),binh=store.upsertGiftPerson(P.family,{name:'Bình',groupLabel:'Nội'}),cuong=store.upsertGiftPerson(P.family,{name:'Cường',groupLabel:'Nội'});
  const stranger=store.upsertGiftPerson('another-book',{name:'Người sổ khác',groupLabel:''});
  for(const id of [an,binh,cuong])store.upsertGiftReceived(id,event,{cash:1_000_000,gold:0,confirmed:true,source:'import'});

  const server=spawn(process.execPath,[path.join(__dirname,'..','server.js')],{env:{...process.env,PORT:String(port),FIREFLY_URL:firefly.url,FIREFLY_TOKEN:T.bich,FIREFLY_PROFILES_FILE:profilesFile,WALLET_DB_FILE:dbFile,GOLD_PRICE_CACHE_FILE:path.join(dir,'gold-price.json'),FX_RATES_CACHE_FILE:path.join(dir,'fx-rates.json'),ALLOWED_HOSTS:'localhost,127.0.0.1',ANTHROPIC_API_KEY:'',MAIL_SINK_PORT:'',SMTP_HOST:''},stdio:['ignore','pipe','pipe']});
  let logs='';server.stdout.on('data',chunk=>logs+=chunk);server.stderr.on('data',chunk=>logs+=chunk);
  t.after(async()=>{server.kill();await firefly.close();fs.rmSync(dir,{recursive:true,force:true})});
  const call=(method,url,{session='owner',profile=P.bich,body}={})=>new Promise((resolve,reject)=>{
    const payload=body?JSON.stringify(body):null;
    const req=http.request({host:'127.0.0.1',port,path:url,method,headers:{Host:'localhost',Cookie:`homewallet_session=${sessions[session]}; homewallet_profile=${profile}`,...(method!=='GET'?{'Content-Type':'application/json'}:{}),...(payload?{'Content-Length':Buffer.byteLength(payload)}:{})}},res=>{
      let raw='';res.on('data',chunk=>raw+=chunk);res.on('end',()=>{let parsed=null;try{parsed=JSON.parse(raw)}catch{}resolve({status:res.statusCode,body:parsed,raw})});
    });
    req.on('error',reject);if(payload)req.write(payload);req.end();
  });
  for(let i=0;i<100;i++){try{const res=await call('GET','/api/profiles');if(res.status===200)break}catch{}await new Promise(resolve=>setTimeout(resolve,100))}
  const person=async(name,opts)=>{const res=await call('GET','/api/gifts',opts);assert.equal(res.status,200,res.raw+logs);return res.body.data.people.find(row=>row.name===name)};

  await t.test('một người: không nhớ số → đã đáp lễ, không so; sửa thành 1 chỉ vàng; xóa',async()=>{
    assert.equal((await person('An')).status,'chua_dap_le');
    const add=await call('POST',`/api/gifts/people/${an}/given`,{body:{known:false,reason:'truoc_so',date:''}});
    assert.equal(add.status,201,add.raw);
    let row=await person('An');
    assert.deepEqual([row.status,row.givenUnknown,row.balance,row.compare],['da_dap_le',1,null,null]);
    assert.deepEqual([row.given[0].manual,row.given[0].known,row.given[0].dateText],[true,false,null]);
    const edit=await call('PUT',`/api/gifts/people/${an}/given/${add.body.data.id}`,{body:{known:true,gold:'1',cash:0,date:'12/2019',reason:'ngoai_so',note:'vàng cưới'}});
    assert.equal(edit.status,200,edit.raw);
    row=await person('An');
    assert.deepEqual([row.status,row.givenGold,row.given[0].dateText,row.given[0].note,row.given[0].reason],['minh_di_truoc',1,'2019-12','vàng cưới','ngoai_so']);
    assert.equal((await call('PUT',`/api/gifts/people/${binh}/given/${add.body.data.id}`,{body:{known:false}})).status,404,'khoản của người khác');
    const removed=await call('DELETE',`/api/gifts/people/${an}/given/${add.body.data.id}`);assert.equal(removed.status,200,removed.raw);
    assert.equal((await person('An')).status,'chua_dap_le');
  });

  await t.test('kiểm dữ liệu: thiếu số, ngày sau hôm nay, ngày sai dạng, người của sổ khác',async()=>{
    const bad=async(body,pattern)=>{const res=await call('POST',`/api/gifts/people/${binh}/given`,{body});assert.equal(res.status,400,res.raw);assert.match(res.body.message,pattern)};
    await bad({known:true,cash:0,gold:0},/không nhớ số/i);
    await bad({known:true,cash:500000,date:'2099'},/sau hôm nay/);
    await bad({known:true,cash:500000,date:'hôm qua'},/năm \(2019\)/);
    await bad({known:true,cash:-5},/Tiền không hợp lệ/);
    assert.equal((await call('POST',`/api/gifts/people/${stranger}/given`,{body:{known:false}})).status,404);
    assert.equal(store.giftManual(P.family).length,0,'không lưu gì');
  });

  await t.test('ghi một lượt cho nhiều người; không ghi gì vào Firefly',async()=>{
    const res=await call('POST','/api/gifts/given',{body:{personIds:[binh,cuong,binh],known:false,reason:'truoc_so',date:'2020'}});
    assert.equal(res.status,201,res.raw);assert.equal(res.body.data.saved,2,'trùng id chỉ ghi một lần');
    assert.deepEqual([(await person('Bình')).status,(await person('Cường')).status],['minh_di_truoc','minh_di_truoc']);
    assert.equal((await call('POST','/api/gifts/given',{body:{personIds:[binh,stranger],known:false}})).status,404,'có người của sổ khác: không ghi ai');
    assert.equal((await call('POST','/api/gifts/given',{body:{personIds:[],known:false}})).status,400);
    assert.equal(store.giftManual(P.family).length,2);
    // Đang xem nhóm Cả nhà (hồ sơ tổng hợp chỉ để xem) vẫn ghi được vào sổ.
    assert.equal((await call('POST',`/api/gifts/people/${an}/given`,{profile:P.family,body:{known:true,cash:'700000'}})).status,201);
    assert.equal((await person('An',{profile:P.family})).givenCash,700_000);
    assert.equal(firefly.requests.length,0,'không gọi Firefly ghi');
  });
});
