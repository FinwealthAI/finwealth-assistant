'use strict';
// Kiểm tài khoản gắn mục tiêu trên MỌI hồ sơ/nhóm (F1) và link tới tài khoản đã xóa (F2), qua HTTP thật với Firefly GIẢ và SQLite tạm
// (không gọi Firefly thật, không đụng SQLite thật). Dựng lại sự cố 19/11: sổ VPB_70 (Bích 248) gắn cả sổ với "Bổ sung quỹ khẩn cấp" (Cả nhà),
// mục tiêu "Tự do tài chính" của Quỹ dự trữ còn link tới sổ cũ 185 đã xóa.
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('http');
const fs=require('fs');
const os=require('os');
const path=require('path');
const crypto=require('crypto');
const {spawn,execFile}=require('child_process');
const {openDatabase}=require('../db');
const {startFakeFirefly,OWNER,GIANG_EMAIL,T,P}=require('./fake-firefly');

const freePort=()=>new Promise(resolve=>{const probe=http.createServer();probe.listen(0,'127.0.0.1',()=>{const port=probe.address().port;probe.close(()=>resolve(port))})});

test('Tài khoản gắn mục tiêu: kiểm trùng mọi phạm vi, link tới tài khoản đã xóa, goal-links.js',{timeout:120_000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-goal-links-')),dbFile=path.join(dir,'wallet.db'),profilesFile=path.join(dir,'profiles.json');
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
  const base={kind:'save',startDate:'2026-01-01',targetDate:'2027-12-31',monthlyPlan:null,annualRate:null,tier:null,inflation:null,priceDate:null,priority:2,icon:'target',color:'blue',note:'',status:'active',breakdown:null,completedAt:null,startValue:0};
  const familyGoal=store.saveGoal(P.family,null,{...base,name:'Bổ sung quỹ khẩn cấp',target:300e6,links:[{profileId:P.bich,accountId:'248',mode:'all',amount:0}]});
  const fundGoal=store.saveGoal(P.fund,null,{...base,name:'Tự do tài chính',target:900e6,links:[{profileId:P.fund,accountId:'185',mode:'all',amount:0},{profileId:P.fund,accountId:'400',mode:'all',amount:0}]});
  store.addGoalEvent(fundGoal,{date:'2026-05-01',kind:'link',mode:'all',amount:70e6,profileId:P.fund,accountId:'185',accountName:'VPB_70',createdBy:OWNER});
  const secretGoal=store.saveGoal(P.fund,null,{...base,name:'Quà bí mật',target:50e6,links:[{profileId:P.giang,accountId:'301',mode:'amount',amount:10e6}]});
  const travelGoal=store.saveGoal(P.bich,null,{...base,name:'Du lịch',target:100e6,links:[{profileId:P.bich,accountId:'249',mode:'amount',amount:20e6}]});
  const giangGoal=store.saveGoal(P.giang,null,{...base,name:'Mua đàn',target:80e6,links:[]});

  const server=spawn(process.execPath,[path.join(__dirname,'..','server.js')],{env:{...process.env,PORT:String(port),FIREFLY_URL:firefly.url,FIREFLY_TOKEN:T.bich,FIREFLY_PROFILES_FILE:profilesFile,WALLET_DB_FILE:dbFile,GOLD_PRICE_CACHE_FILE:path.join(dir,'gold-price.json'),FX_RATES_CACHE_FILE:path.join(dir,'fx-rates.json'),ALLOWED_HOSTS:'localhost,127.0.0.1',ANTHROPIC_API_KEY:'',MAIL_SINK_PORT:'',SMTP_HOST:''},stdio:['ignore','pipe','pipe']});
  let logs='';server.stdout.on('data',chunk=>logs+=chunk);server.stderr.on('data',chunk=>logs+=chunk);
  t.after(async()=>{server.kill();await firefly.close();fs.rmSync(dir,{recursive:true,force:true})});
  const call=(method,url,{session='owner',profile=P.bich,body}={})=>new Promise((resolve,reject)=>{
    const payload=body?JSON.stringify(body):null;
    const req=http.request({host:'127.0.0.1',port,path:url,method,headers:{Host:'localhost',Cookie:`homewallet_session=${sessions[session]}; homewallet_profile=${profile}`,...(payload?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}:{})}},res=>{
      let raw='';res.on('data',chunk=>raw+=chunk);res.on('end',()=>{let parsed=null;try{parsed=JSON.parse(raw)}catch{}resolve({status:res.statusCode,body:parsed,raw})});
    });
    req.on('error',reject);if(payload)req.write(payload);req.end();
  });
  for(let i=0;i<100;i++){try{const res=await call('GET','/api/profiles');if(res.status===200)break}catch{}await new Promise(resolve=>setTimeout(resolve,100))}
  const writes=()=>firefly.requests.length;

  await t.test('F1: tài khoản đã gắn cả sổ ở nhóm Cả nhà không gắn được ở hồ sơ Bích (gọi API thẳng)',async()=>{
    const all=await call('PUT',`/api/goals/${travelGoal}`,{body:{links:[{profileId:P.bich,accountId:'249',mode:'amount',amount:20e6},{profileId:P.bich,accountId:'248',mode:'all'}]}});
    assert.equal(all.status,400,all.raw);
    assert.match(all.body.message,/VPB_70/);assert.match(all.body.message,/“Bổ sung quỹ khẩn cấp” \(Cả nhà\)/);assert.match(all.body.message,/Toàn bộ số dư/);
    const part=await call('PUT',`/api/goals/${travelGoal}`,{body:{links:[{profileId:P.bich,accountId:'249',mode:'amount',amount:20e6},{profileId:P.bich,accountId:'248',mode:'amount',amount:1e6}]}});
    assert.equal(part.status,400,'cả sổ đã dành hết: một phần cũng không còn chỗ');assert.match(part.body.message,/còn trống 0đ/);
    assert.equal(store.goal(P.bich,travelGoal).links.length,1,'không lưu gì');
  });

  await t.test('F1: "Một phần" chỉ tới phần còn trống, kể cả khi tạo mục tiêu ở phạm vi khác',async()=>{
    const goal={...base,name:'Sửa nhà',target:200e6,targetDate:'2028-12-31'};
    const over=await call('POST','/api/goals',{profile:P.family,body:{...goal,links:[{profileId:P.bich,accountId:'249',mode:'amount',amount:15e6}]}});
    assert.equal(over.status,400,over.raw);assert.match(over.body.message,/còn trống 10tr/);assert.match(over.body.message,/20tr cho “Du lịch” \(Bích\)/);
    const ok=await call('POST','/api/goals',{profile:P.family,body:{...goal,links:[{profileId:P.bich,accountId:'249',mode:'amount',amount:10e6}]}});
    assert.equal(ok.status,201,ok.raw);
    assert.equal(store.goal(P.family,ok.body.data.id).links[0].name,'Sổ VIB Bích','lưu kèm tên sổ');
    // Tăng phần chia của mục tiêu cũ vượt chỗ trống bị chặn; giảm thì được.
    const grow=await call('PUT',`/api/goals/${travelGoal}`,{body:{links:[{profileId:P.bich,accountId:'249',mode:'amount',amount:21e6}]}});
    assert.equal(grow.status,400,grow.raw);
    const shrink=await call('PUT',`/api/goals/${travelGoal}`,{body:{links:[{profileId:P.bich,accountId:'249',mode:'amount',amount:19e6}]}});
    assert.equal(shrink.status,200,shrink.raw);
  });

  await t.test('F1: danh sách chọn tài khoản ghi rõ phần đã dành, mục tiêu tạm dừng vẫn giữ tiền',async()=>{
    store.saveGoal(P.family,familyGoal,{...store.goal(P.family,familyGoal),status:'paused'});
    const res=await call('GET',`/api/goals/options?exclude=${travelGoal}`);
    assert.equal(res.status,200,res.raw);
    const vpb=res.body.data.assets.find(item=>item.name==='VPB_70');
    assert.equal(vpb.allocatedAll,true);assert.equal(vpb.allocated,70e6);
    assert.equal(vpb.allocatedTo,'cả số dư 70tr cho “Bổ sung quỹ khẩn cấp” (Cả nhà)');
    const blocked=await call('PUT',`/api/goals/${travelGoal}`,{body:{links:[{profileId:P.bich,accountId:'249',mode:'amount',amount:19e6},{profileId:P.bich,accountId:'248',mode:'all'}]}});
    assert.equal(blocked.status,400,'tạm dừng vẫn chặn');
    store.saveGoal(P.family,familyGoal,{...store.goal(P.family,familyGoal),status:'active'});
  });

  await t.test('F1 riêng tư: Giang chỉ thấy "một mục tiêu khác", không thấy tên mục tiêu hay hồ sơ Quỹ dự trữ',async()=>{
    const res=await call('GET','/api/goals/options',{session:'giang',profile:P.giang});
    assert.equal(res.status,200,res.raw);
    const book=res.body.data.assets.find(item=>item.name==='Sổ Giang');
    assert.equal(book.allocated,10e6);assert.equal(book.allocatedTo,'10tr cho một mục tiêu khác');
    assert.doesNotMatch(res.raw,/Quà bí mật|Quỹ dự trữ/);
    const all=await call('PUT',`/api/goals/${giangGoal}`,{session:'giang',profile:P.giang,body:{links:[{profileId:P.giang,accountId:'301',mode:'all'}]}});
    assert.equal(all.status,400,all.raw);assert.match(all.body.message,/một mục tiêu khác/);assert.doesNotMatch(all.raw,/Quà bí mật|Quỹ dự trữ/);
    const part=await call('PUT',`/api/goals/${giangGoal}`,{session:'giang',profile:P.giang,body:{links:[{profileId:P.giang,accountId:'301',mode:'amount',amount:40e6}]}});
    assert.equal(part.status,200,part.raw);
    // Chủ thì thấy tên.
    const owner=await call('GET','/api/goals/options',{profile:P.giang});
    assert.match(owner.body.data.assets.find(item=>item.name==='Sổ Giang').allocatedTo,/“Quà bí mật” \(Quỹ dự trữ\)/);
  });

  await t.test('F1: dữ liệu cũ đang trùng không tự sửa: cảnh báo trên cả hai mục tiêu, đổi tên vẫn lưu được',async()=>{
    const legacy=store.saveGoal(P.bich,null,{...base,name:'Mua xe cũ',target:500e6,links:[{profileId:P.bich,accountId:'248',mode:'all',amount:0}]});
    const list=await call('GET','/api/goals');
    assert.equal(list.status,200,list.raw);
    const entry=list.body.data.allocation.find(item=>item.key===`${P.bich}:248`);
    assert.ok(entry,'báo tính trùng dù mục tiêu kia ở nhóm Cả nhà');
    assert.deepEqual(entry.goals.map(item=>item.name).sort(),['Bổ sung quỹ khẩn cấp','Mua xe cũ']);
    const link=list.body.data.goals.find(goal=>goal.id===legacy).links[0];
    assert.equal(link.over,true);assert.match(link.othersText,/Bổ sung quỹ khẩn cấp/);
    const family=await call('GET',`/api/goals/${familyGoal}`,{profile:P.family});
    assert.equal(family.body.data.links[0].over,true,'cảnh báo cả ở mục tiêu kia');
    const rename=await call('PUT',`/api/goals/${legacy}`,{body:{name:'Mua xe (cũ)'}});
    assert.equal(rename.status,200,rename.raw);
    store.deleteGoal(P.bich,legacy);
  });

  await t.test('F2: link tới sổ đã xóa: tên sổ cũ, gợi ý cùng tên ở hồ sơ khác kèm tình trạng phân bổ, ô Cần xem lại',async()=>{
    const detail=await call('GET',`/api/goals/${fundGoal}`,{profile:P.fund});
    assert.equal(detail.status,200,detail.raw);
    const lost=detail.body.data.links.find(item=>item.accountId==='185');
    assert.equal(lost.missing,true);assert.equal(lost.lostName,'VPB_70','lấy từ lịch sử gắn');
    const options=await call('GET',`/api/goals/options?exclude=${fundGoal}&lost=VPB_70`,{profile:P.fund});
    const elsewhere=options.body.data.elsewhere;
    assert.equal(elsewhere.length,1);assert.equal(elsewhere[0].key,`${P.bich}:248`);assert.equal(elsewhere[0].profileLabel,'Bích');
    assert.equal(elsewhere[0].allocatedAll,true);assert.match(elsewhere[0].allocatedTo,/Bổ sung quỹ khẩn cấp/);
    const review=await call('GET','/api/goals/missing-links');
    assert.equal(review.status,200,review.raw);
    assert.deepEqual(review.body.data.items.map(item=>[item.goalId,item.accountId,item.accountName,item.scopeLabel]),[[fundGoal,'185','VPB_70','Quỹ dự trữ']]);
    const giang=await call('GET','/api/goals/missing-links',{session:'giang',profile:P.giang});
    assert.deepEqual(giang.body.data.items,[],'chỉ chủ');
  });

  await t.test('goal-links.js: liệt kê đúng mục tiêu mọi phạm vi và link hỏng, không ghi gì',async()=>{
    const before=fs.readFileSync(dbFile),count=writes();
    const env={...process.env,FIREFLY_URL:firefly.url,FIREFLY_PROFILES_FILE:profilesFile,WALLET_DB_FILE:dbFile};
    // Chạy bất đồng bộ: Firefly giả nằm trong chính tiến trình test, execFileSync sẽ chặn nó.
    const run=(...args)=>new Promise((resolve,reject)=>execFile(process.execPath,[path.join(__dirname,'..','goal-links.js'),...args,'--json'],{env,encoding:'utf8'},(error,stdout,stderr)=>error&&!stdout?reject(new Error(stderr||error.message)):resolve(JSON.parse(stdout))));
    const account=await run('--account',`${P.bich}:248`);
    assert.deepEqual(account.goals.map(item=>[item.goalId,item.scope,item.mode]),[[familyGoal,'Cả nhà','all']]);
    assert.deepEqual((await run('--account','301')).goals.map(item=>item.goal).sort(),['Mua đàn','Quà bí mật']);
    const missing=await run('--missing');
    assert.deepEqual(missing.missing.map(item=>[item.goalId,item.accountId,item.accountName]),[[fundGoal,'185','VPB_70']]);
    assert.deepEqual(missing.unchecked,[]);
    assert.equal(writes(),count,'không gọi Firefly ghi');
    assert.ok(fs.readFileSync(dbFile).equals(before),'không ghi SQLite');
  });

  await t.test('F2: bỏ link hỏng thì hết cảnh báo',async()=>{
    const res=await call('PUT',`/api/goals/${fundGoal}`,{profile:P.fund,body:{links:[{profileId:P.fund,accountId:'400',mode:'all'}]}});
    assert.equal(res.status,200,res.raw);
    assert.deepEqual((await call('GET','/api/goals/missing-links')).body.data.items,[]);
  });
  assert.doesNotMatch(logs,/TypeError|ReferenceError/);
});
