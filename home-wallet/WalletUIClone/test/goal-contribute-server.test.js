'use strict';
// Nút Góp tiền qua HTTP thật: chạy server.js với một Firefly GIẢ (máy chủ HTTP trong bộ test, không gọi Firefly thật, không ghi giao dịch thật)
// và SQLite tạm. Kiểm: gắn sổ, chuyển khoản cùng hồ sơ, góp vốn khác hồ sơ (hai chân), tách quỹ riêng (tạo tài khoản + chuyển, lỗi thì xóa tài khoản),
// cộng phần chia khi chuyển vào link một phần, giữ chỗ, danh sách tài khoản cộng gộp quỹ con, và phân quyền (không phải chủ, được chia sẻ).
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('http');
const fs=require('fs');
const os=require('os');
const path=require('path');
const crypto=require('crypto');
const {spawn}=require('child_process');
const {openDatabase}=require('../db');

const {startFakeFirefly,OWNER,GIANG_EMAIL,T,P}=require('./fake-firefly');

const freePort=()=>new Promise(resolve=>{const probe=http.createServer();probe.listen(0,'127.0.0.1',()=>{const port=probe.address().port;probe.close(()=>resolve(port))})});

test('Góp tiền qua API: gắn sổ, chuyển khoản, góp vốn, tách quỹ, giữ chỗ, phân quyền',{timeout:120_000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-contribute-')),dbFile=path.join(dir,'wallet.db'),profilesFile=path.join(dir,'profiles.json');
  fs.writeFileSync(profilesFile,JSON.stringify({profiles:[
    {id:P.bich,name:'Bích',token:T.bich,contributor:'Bích'},{id:P.house,name:'Bin House',token:T.house,common:true},
    {id:P.fund,name:'Quỹ dự trữ',token:T.fund,fund:true,fundOwner:P.bich},{id:P.giang,name:'Giang',token:T.giang,contributor:'Giang'}
  ],groups:[{id:P.family,name:'Cả nhà',members:[P.bich,P.house,P.giang]}]}));
  for(const name of ['gold-price.json','fx-rates.json'])fs.writeFileSync(path.join(dir,name),'{}');
  const firefly=await startFakeFirefly(),port=await freePort();
  const store=openDatabase(dbFile);
  const hash=token=>crypto.createHash('sha256').update(token).digest('hex'),sessions={owner:crypto.randomBytes(32).toString('hex'),giang:crypto.randomBytes(32).toString('hex')};
  const expiresAt=new Date(Date.now()+3600_000).toISOString();
  store.createAuthSession({tokenHash:hash(sessions.owner),email:OWNER,owner:true,profileIds:[],expiresAt});
  store.createAuthSession({tokenHash:hash(sessions.giang),email:GIANG_EMAIL,owner:false,profileIds:[P.giang],expiresAt});
  const base={kind:'save',startDate:'2026-01-01',targetDate:'2027-12-31',monthlyPlan:10e6,annualRate:null,tier:null,inflation:null,priceDate:null,priority:2,icon:'life-buoy',color:'red',note:'',status:'active',breakdown:null,completedAt:null};
  const familyGoal=store.saveGoal(P.family,null,{...base,name:'Bổ sung quỹ khẩn cấp',target:300e6,startValue:60e6,links:[{profileId:P.house,accountId:'135',mode:'all',amount:0}]});
  const bichGoal=store.saveGoal(P.bich,null,{...base,name:'Du lịch',target:100e6,startValue:0,links:[{profileId:P.bich,accountId:'249',mode:'amount',amount:20e6}]});
  const sharedGoal=store.saveGoal(P.bich,null,{...base,name:'Mua xe chung',target:500e6,startValue:0,links:[]});
  store.setGoalShare(P.bich,sharedGoal,[GIANG_EMAIL]);

  const server=spawn(process.execPath,[path.join(__dirname,'..','server.js')],{env:{...process.env,PORT:String(port),FIREFLY_URL:firefly.url,FIREFLY_TOKEN:T.bich,FIREFLY_PROFILES_FILE:profilesFile,WALLET_DB_FILE:dbFile,GOLD_PRICE_CACHE_FILE:path.join(dir,'gold-price.json'),FX_RATES_CACHE_FILE:path.join(dir,'fx-rates.json'),ALLOWED_HOSTS:'localhost,127.0.0.1',ANTHROPIC_API_KEY:'',MAIL_SINK_PORT:'',SMTP_HOST:''},stdio:['ignore','pipe','pipe']});
  let logs='';server.stdout.on('data',chunk=>logs+=chunk);server.stderr.on('data',chunk=>logs+=chunk);
  t.after(async()=>{server.kill();await firefly.close();fs.rmSync(dir,{recursive:true,force:true})});
  const call=(method,url,{session='owner',profile=P.family,body}={})=>new Promise((resolve,reject)=>{
    const payload=body?JSON.stringify(body):null;
    const req=http.request({host:'127.0.0.1',port,path:url,method,headers:{Host:'localhost',Cookie:`homewallet_session=${sessions[session]}; homewallet_profile=${profile}`,...(payload?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}:{})}},res=>{
      let raw='';res.on('data',chunk=>raw+=chunk);res.on('end',()=>{let parsed=null;try{parsed=JSON.parse(raw)}catch{}resolve({status:res.statusCode,body:parsed,raw})});
    });
    req.on('error',reject);if(payload)req.write(payload);req.end();
  });
  for(let i=0;i<100;i++){try{const res=await call('GET','/api/profiles');if(res.status===200)break}catch{}await new Promise(resolve=>setTimeout(resolve,100))}
  const transfers=()=>firefly.requests.filter(item=>item.method==='POST'&&item.route==='/transactions');
  const goalOf=(scope,id)=>store.goal(scope,id);

  await t.test('Danh sách "Tiền nằm ở đâu?" của mục tiêu nhóm',async()=>{
    const res=await call('GET',`/api/goals/${familyGoal}/contribute`);
    assert.equal(res.status,200,res.raw);
    const sources=res.body.data.sources,names=sources.map(row=>row.name);
    assert.equal(names[0],'VIB 6 tháng','đã gắn lên đầu');
    assert.ok(names.includes('VPB_70')&&names.includes('Ví VPB')&&names.includes('Sổ Giang'));
    assert.equal(sources.find(row=>row.name==='VPB_70').way,'link');
    const wallet=sources.find(row=>row.name==='Ví VPB');
    assert.equal(wallet.way,'move');
    assert.deepEqual(wallet.targets.map(item=>[item.name,item.route]),[['VIB 6 tháng','capital']],'Bích → hồ sơ chung đi bằng Góp vốn');
    assert.equal(res.body.data.current,60e6);
    // Phần mục tiêu khác (Du lịch của hồ sơ Bích giữ 20tr trên Sổ VIB Bích 30tr) được trừ sẵn.
    const book=sources.find(row=>row.name==='Sổ VIB Bích');
    assert.equal(book.free,10e6);assert.equal(book.status,'đã dành 20tr cho “Du lịch” (Bích)');assert.equal(book.exhausted,false);
  });

  await t.test('Case người dùng: gắn cả sổ VPB_70 (không tạo giao dịch), gắn lại bị chặn',async()=>{
    const before=transfers().length;
    const res=await call('POST',`/api/goals/${familyGoal}/contribute`,{body:{way:'link',source:`${P.bich}:248`,mode:'all'}});
    assert.equal(res.status,200,res.raw);
    assert.equal(transfers().length,before,'gắn sổ không ghi giao dịch Firefly');
    assert.deepEqual(goalOf(P.family,familyGoal).links.at(-1),{profileId:P.bich,accountId:'248',mode:'all',amount:0,name:'VPB_70'},'lưu kèm tên sổ để biết khi sổ bị xóa');
    const events=store.goalEvents(P.family).filter(event=>event.goalId===familyGoal);
    assert.deepEqual(events.map(event=>[event.kind,event.mode,event.amount,event.accountName]),[['link','all',70e6,'VPB_70']]);
    const again=await call('POST',`/api/goals/${familyGoal}/contribute`,{body:{way:'link',source:`${P.bich}:248`,mode:'amount',amount:1e6}});
    assert.equal(again.status,400);assert.match(again.body.message,/đã gắn cả số dư/);
    const detail=await call('GET',`/api/goals/${familyGoal}`);
    assert.equal(detail.body.data.view.current,130e6);
    assert.equal(detail.body.data.events[0].kind,'link');
    // Ví dùng hằng ngày không gắn thẳng được (giữ chỗ mềm đã bỏ khỏi form).
    const cash=await call('POST',`/api/goals/${familyGoal}/contribute`,{body:{way:'link',source:`${P.bich}:10`,mode:'amount',amount:1e6}});
    assert.equal(cash.status,400);
  });

  await t.test('Chuyển từ ví Bích vào sổ của hồ sơ chung: Góp vốn hai chân, link cả sổ giữ nguyên',async()=>{
    const before=transfers().length;
    const res=await call('POST',`/api/goals/${familyGoal}/contribute`,{body:{way:'move',source:`${P.bich}:10`,target:`${P.house}:135`,amount:2e6,date:'2026-11-18'}});
    assert.equal(res.status,200,res.raw);assert.equal(res.body.data.route,'capital');
    const legs=transfers().slice(before);
    assert.deepEqual(legs.map(item=>[item.token===T.bich?'bich':item.token===T.house?'house':'?',item.body.transactions[0].type]),[['bich','withdrawal'],['house','deposit']]);
    assert.equal(firefly.accounts.get('10').balance,10e6);assert.equal(firefly.accounts.get('135').balance,62e6);
    assert.equal(goalOf(P.family,familyGoal).links.length,2);
  });

  let fundId;
  await t.test('Tách quỹ riêng từ ví: tạo tài khoản quỹ con, chuyển khoản, gắn cả số dư',async()=>{
    const before=transfers().length;
    const res=await call('POST',`/api/goals/${familyGoal}/contribute`,{body:{way:'move',source:`${P.bich}:10`,target:'new-fund',amount:4e6,fundName:'Ví VPB · Quỹ khẩn cấp'}});
    assert.equal(res.status,200,res.raw);
    fundId=res.body.data.fund.id;
    const created=firefly.requests.find(item=>item.method==='POST'&&item.route==='/accounts');
    assert.equal(created.token,T.bich,'quỹ nằm cùng hồ sơ với ví');
    assert.match(created.body.notes,/\[WALLET_SUBACCOUNT\]\{"parent":"10","fund":true,"goal":/);
    const [move]=transfers().slice(before);
    assert.equal(move.body.transactions[0].type,'transfer');assert.equal(move.body.transactions[0].source_id,'10');assert.equal(move.body.transactions[0].destination_id,fundId);
    assert.ok(move.body.transactions[0].tags.includes('homewallet-source:manual'));
    assert.deepEqual(goalOf(P.family,familyGoal).links.at(-1),{profileId:P.bich,accountId:fundId,mode:'all',amount:0});
    // Danh sách tài khoản của Bích: ví mang quỹ con và số dư như sao kê ngân hàng; quỹ thuộc nhóm Quỹ có mục đích riêng.
    const list=(await call('GET','/api/accounts',{profile:P.bich})).body.data;
    const wallet=list.find(item=>item.id==='10'),fund=list.find(item=>item.id===fundId);
    assert.equal(wallet.bankBalance,10e6);assert.equal(wallet.funds[0].name,'Ví VPB · Quỹ khẩn cấp');
    assert.equal(fund.group,'earmarked');assert.equal(fund.fundOfName,'Ví VPB');
    // Tiến độ: 60 + 70 + 2 (góp vốn vào sổ gắn cả sổ) + 4 (quỹ) = 136tr.
    assert.equal((await call('GET',`/api/goals/${familyGoal}`)).body.data.view.current,136e6);
  });

  await t.test('Tách quỹ mà chuyển khoản lỗi: xóa tài khoản quỹ vừa tạo, không gắn gì',async()=>{
    const links=goalOf(P.family,familyGoal).links.length;
    const res=await call('POST',`/api/goals/${familyGoal}/contribute`,{body:{way:'move',source:`${P.bich}:10`,target:'new-fund',amount:1e6,fundName:'Quỹ LỖI'}});
    assert.equal(res.status,422);
    const created=firefly.requests.filter(item=>item.route==='/accounts'&&item.body?.name==='Quỹ LỖI');
    assert.equal(created.length,1);
    assert.ok(firefly.requests.some(item=>item.method==='DELETE'&&/^\/accounts\/\d+$/.test(item.route)),'đã xóa tài khoản quỹ');
    assert.ok(![...firefly.accounts.values()].some(item=>item.name==='Quỹ LỖI'));
    assert.equal(goalOf(P.family,familyGoal).links.length,links);
  });

  await t.test('Chuyển vào sổ gắn một phần (cùng hồ sơ): một giao dịch chuyển khoản, phần chia được cộng',async()=>{
    const before=transfers().length;
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    const res=await call('POST',`/api/goals/${bichGoal}/contribute`,{profile:P.bich,body:{way:'move',source:`${P.bich}:10`,target:`${P.bich}:249`,amount:5e6,date:today,note:'thưởng'}});
    assert.equal(res.status,200,res.raw);assert.equal(res.body.data.route,'same');
    assert.equal(transfers().length,before+1);
    assert.equal(goalOf(P.bich,bichGoal).links[0].amount,25e6);
    const detail=(await call('GET',`/api/goals/${bichGoal}`,{profile:P.bich})).body.data;
    assert.equal(detail.events[0].kind,'move');assert.equal(detail.events[0].txId,res.body.data.txId);
    assert.equal(detail.inflows.at(-1).amount,5e6,'tính vào tiền góp tháng này');
  });

  await t.test('Giữ chỗ: phần chia một phần hiện ở /goals/reservations của hồ sơ chứa tài khoản',async()=>{
    const res=await call('GET','/api/goals/reservations',{profile:P.bich});
    assert.equal(res.status,200,res.raw);
    assert.deepEqual(res.body.data,[{accountId:'249',amount:25e6,goals:[{name:'Du lịch',amount:25e6}]}]);
    const giang=await call('GET','/api/goals/reservations',{session:'giang',profile:P.giang});
    assert.deepEqual(giang.body.data,[]);
  });

  await t.test('Phân quyền: không phải chủ không góp vào mục tiêu nhóm; được chia sẻ chỉ gắn tài khoản của mình',async()=>{
    const denied=await call('POST',`/api/goals/${familyGoal}/contribute`,{session:'giang',profile:P.giang,body:{way:'link',source:`${P.giang}:301`,mode:'all'}});
    assert.ok([403,404].includes(denied.status),denied.raw);
    const options=await call('GET',`/api/goals/${sharedGoal}/contribute`,{session:'giang',profile:P.giang});
    assert.equal(options.status,200,options.raw);
    assert.ok(options.body.data.sources.length&&options.body.data.sources.every(row=>row.profileId===P.giang),'chỉ tài khoản của Giang');
    assert.equal(options.body.data.sharedEditor,true);
    const foreign=await call('POST',`/api/goals/${sharedGoal}/contribute`,{session:'giang',profile:P.giang,body:{way:'link',source:`${P.bich}:248`,mode:'amount',amount:1e6}});
    assert.equal(foreign.status,400);
    const move=await call('POST',`/api/goals/${sharedGoal}/contribute`,{session:'giang',profile:P.giang,body:{way:'move',source:`${P.giang}:300`,target:'new-fund',amount:1e6}});
    assert.equal(move.status,403);
    const ok=await call('POST',`/api/goals/${sharedGoal}/contribute`,{session:'giang',profile:P.giang,body:{way:'link',source:`${P.giang}:301`,mode:'amount',amount:10e6}});
    assert.equal(ok.status,200,ok.raw);
    assert.deepEqual(goalOf(P.bich,sharedGoal).links,[{profileId:P.giang,accountId:'301',mode:'amount',amount:10e6,name:'Sổ Giang'}]);
  });
  assert.ok(!/TypeError|ReferenceError/.test(logs),logs.slice(-2000));
});
