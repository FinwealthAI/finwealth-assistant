'use strict';
// /api/bills qua HTTP thật với Firefly GIẢ và SQLite tạm (không gọi Firefly thật): khoản chi định kỳ ghi trước hạn từ tháng trước
// thì tháng sau không còn bị coi là chưa trả / quá hạn. Firefly giả trả "kỳ tới" đúng như Firefly 6.7 thật làm trong tình huống này
// (chỉ nhìn tháng đang xem nên vẫn báo kỳ 02/01). Tên, số tiền đều giả.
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

test('Hóa đơn ghi trước hạn từ tháng trước: /api/bills tháng sau coi kỳ đó là đã trả',{timeout:120_000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-bills-early-')),dbFile=path.join(dir,'wallet.db'),profilesFile=path.join(dir,'profiles.json');
  fs.writeFileSync(profilesFile,JSON.stringify({profiles:[{id:P.bich,name:'Bích',token:T.bich,contributor:'Bích'}],groups:[]}));
  for(const name of ['gold-price.json','fx-rates.json'])fs.writeFileSync(path.join(dir,name),'{}');
  const firefly=await startFakeFirefly(),port=await freePort();
  const store=openDatabase(dbFile);
  const hash=token=>crypto.createHash('sha256').update(token).digest('hex'),session=crypto.randomBytes(32).toString('hex');
  store.createAuthSession({tokenHash:hash(session),email:OWNER,owner:true,profileIds:[],expiresAt:new Date(Date.now()+3600_000).toISOString()});
  const bill=(id,name,nextDate,notes='')=>({id,token:T.bich,attributes:{name,amount_min:'800000',amount_max:'800000',amount_avg:'800000',repeat_freq:'monthly',skip:0,active:true,notes,date:'2026-01-02T00:00:00+07:00',end_date:null,
    next_expected_match:`${nextDate}T00:00:00+07:00`,pay_dates:[`${nextDate}T00:00:00+07:00`],paid_dates:[]}});
  firefly.bills.push(bill('7','Tiền điện','2027-01-02'),bill('8','Tiền nước','2027-01-02'));
  // Tiền điện: trả kỳ 02/12 ngày 03/12, ghi trước kỳ 02/01 ngày 28/12. Tiền nước: chỉ trả kỳ 02/12, kỳ 02/01 chưa trả.
  firefly.ledger.push(
    {id:'41',token:T.bich,date:'2026-12-03T09:00:00+07:00',amount:800000,bill_id:'7',source_id:'10'},
    {id:'42',token:T.bich,date:'2026-12-28T09:00:00+07:00',amount:800000,bill_id:'7',source_id:'10'},
    {id:'43',token:T.bich,date:'2026-12-02T09:00:00+07:00',amount:800000,bill_id:'8',source_id:'10'});

  const server=spawn(process.execPath,[path.join(__dirname,'..','server.js')],{env:{...process.env,PORT:String(port),FIREFLY_URL:firefly.url,FIREFLY_TOKEN:T.bich,FIREFLY_PROFILES_FILE:profilesFile,WALLET_DB_FILE:dbFile,GOLD_PRICE_CACHE_FILE:path.join(dir,'gold-price.json'),FX_RATES_CACHE_FILE:path.join(dir,'fx-rates.json'),ALLOWED_HOSTS:'localhost,127.0.0.1',ANTHROPIC_API_KEY:'',MAIL_SINK_PORT:'',SMTP_HOST:''},stdio:['ignore','pipe','pipe']});
  let logs='';server.stdout.on('data',chunk=>logs+=chunk);server.stderr.on('data',chunk=>logs+=chunk);
  t.after(async()=>{server.kill();await firefly.close();fs.rmSync(dir,{recursive:true,force:true})});
  const get=url=>new Promise((resolve,reject)=>{
    const req=http.request({host:'127.0.0.1',port,path:url,method:'GET',headers:{Host:'localhost',Cookie:`homewallet_session=${session}; homewallet_profile=${P.bich}`}},res=>{
      let raw='';res.on('data',chunk=>raw+=chunk);res.on('end',()=>{let parsed=null;try{parsed=JSON.parse(raw)}catch{}resolve({status:res.statusCode,body:parsed,raw})});
    });
    req.on('error',reject);req.end();
  });
  for(let i=0;i<100;i++){try{const res=await get('/api/profiles');if(res.status===200)break}catch{}await new Promise(resolve=>setTimeout(resolve,100))}

  const res=await get('/api/bills?month=2027-01');
  assert.equal(res.status,200,res.raw+logs);
  const rows=new Map(res.body.data.rows.map(row=>[row.name,row]));
  const electric=rows.get('Tiền điện'),water=rows.get('Tiền nước');
  assert.equal(electric.nextDate,'2027-02-02','kỳ 02/01 đã ghi trước ngày 28/12');
  assert.equal(electric.paid,true);
  assert.deepEqual(electric.paidDates.map(item=>[item.date,item.due]),[['2026-12-28','2027-01-02']]);
  assert.equal(water.nextDate,'2027-01-02','kỳ chưa trả vẫn là kỳ tới');
  assert.equal(water.paid,false);
  assert.equal(res.body.data.summary.unpaid,1);
});
