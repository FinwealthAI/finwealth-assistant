'use strict';
// Cài đặt › Bí danh: cấu hình comm-radar và bí danh thành viên đặt trong giao diện (lưu ở SQLite tạm), không cần .env.
// Hồ sơ nối với MÃ NGƯỜI của comm-radar: đổi bí danh / gộp người ở comm-radar thì ví tự theo. Toàn bộ là dữ liệu giả.
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('http');
const fs=require('fs');
const os=require('os');
const path=require('path');
const {spawn}=require('child_process');
const {openDatabase}=require('../db');
const links=require('../alias-links');
const {PrivacyGuard}=require('../mcp-privacy');
const {startFakeFirefly,OWNER,GIANG_EMAIL,PASSWORDS,T,P}=require('./fake-firefly');

const TOKEN='doc-bang-bi-danh-gia-0000000000';
const ENTRIES=[
  {key:'ng-aaaaaaaaaaaa',alias:'Ông-N',names:['Ông Nội','Phan Văn Tý']},
  {key:'ng-bbbbbbbbbbbb',alias:'Mẹ',names:['Lê Thị Hoa']},
  {key:'ng-cccccccccccc',alias:'Sếp-D',names:['Trần Văn Dũng']}
];
const tempStore=()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-alias-'));return {dir,dbFile:path.join(dir,'wallet.db'),store:openDatabase(path.join(dir,'wallet.db'))}};

test('kết nối: lưu trong DB, không trả token, token trống giữ token cũ, trang Cài đặt thắng biến môi trường',()=>{
  const {dir,dbFile,store}=tempStore();
  try{
    const env={COMM_RADAR_ALIASES_URL:'http://127.0.0.1:1/internal/aliases',COMM_RADAR_ALIASES_TOKEN:'bien-moi-truong-cu-000000000000'};
    assert.equal(links.sharedConfig(store,{env,dbFile}).source,'env');
    assert.equal(links.sharedConfig(store,{env:{},dbFile}).source,'');
    assert.throws(()=>links.saveConnection(store,{url:'file:///etc/passwd',token:TOKEN}),/http/);
    assert.throws(()=>links.saveConnection(store,{url:'http://127.0.0.1:8710/internal/aliases',token:'ngan'}),/24 ký tự/);
    const shown=links.saveConnection(store,{url:'http://127.0.0.1:8710/internal/aliases',token:TOKEN});
    assert.deepEqual(shown,{url:'http://127.0.0.1:8710/internal/aliases',hasToken:true,tokenTail:'0000'});
    assert.ok(!JSON.stringify(links.connection(store)).includes(TOKEN));
    links.saveConnection(store,{url:'http://127.0.0.2:8710/internal/aliases',token:''});
    const {config,source}=links.sharedConfig(store,{env,dbFile});
    assert.equal(source,'settings');
    assert.equal(config.url,'http://127.0.0.2:8710/internal/aliases');
    assert.equal(config.token,TOKEN);
    assert.equal(config.cacheFile,path.join(dir,'shared-aliases.json'));
    links.saveConnection(store,{clear:true});
    assert.equal(links.sharedConfig(store,{env,dbFile}).source,'env');
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('chọn bí danh: mã đã nối → tên trùng bảng chung → bí danh riêng → biến cũ → tên thật; mã cũ chuyển hướng',()=>{
  const {dir,store}=tempStore();
  try{
    const members=[{id:'p1',name:'Ông Bảy'},{id:'p2',name:'Lê Thị Hoa'},{id:'p3',name:'Phạm Quốc Bảo'},{id:'p4',name:'Đỗ Minh Khang'},{id:'p5',name:'Ngô Văn Tư'},{id:'p6',name:'Lý Thị Mai'}];
    links.setLink(store,'p1','ng-old');          // mã đã bị gộp ở comm-radar
    links.setLink(store,'p2','ng-cccccccccccc'); // nối tay thắng tên trùng
    links.setOwn(store,'p3','Bố');
    links.setLink(store,'p6','ng-da-xoa');       // người đã bị xoá
    assert.throws(()=>links.setOwn(store,'p3','a,b'),/dấu phẩy/);
    assert.throws(()=>links.setLink(store,'p3','bad key!'),/không hợp lệ/);
    const out=links.choose(members,links.memberRows(store),ENTRIES,{'ng-old':'ng-aaaaaaaaaaaa'},{'Đỗ Minh Khang':'Út'});
    assert.deepEqual(out.p1,{alias:'Ông-N',source:'link',key:'ng-aaaaaaaaaaaa',lost:false});
    assert.equal(out.p2.alias,'Sếp-D');
    assert.equal(out.p3.source,'own');
    assert.equal(out.p4.source,'env');
    assert.equal(out.p5.source,'');
    assert.equal(out.p6.lost,true);
    assert.equal(links.follow('a',new Map(),{a:'b',b:'a'}),null,'vòng lặp chuyển hướng không treo');
    // gợi ý: trùng nguyên tên trước, rồi ≥ 2 chữ trùng
    assert.deepEqual(links.suggest('phan van ty',ENTRIES),['ng-aaaaaaaaaaaa']);
    assert.deepEqual(links.suggest('Trần Dũng',ENTRIES),['ng-cccccccccccc']);
    assert.deepEqual(links.suggest('Dũng',ENTRIES),[]);
    // bỏ nối và xoá bí danh riêng thì hồ sơ biến mất khỏi bảng
    links.setOwn(store,'p3','');
    assert.ok(!('p3' in links.memberRows(store)));
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('MCP: hồ sơ đã nối dùng bí danh hiện tại của người đó ở comm-radar, thắng cả tên trùng và bí danh riêng',()=>{
  const {dir,store}=tempStore();
  try{
    links.setLink(store,'aaaa1111','ng-old');
    links.setOwn(store,'bbbb2222','Bố');
    const snap={entries:ENTRIES,moved:{'ng-old':'ng-aaaaaaaaaaaa'}};
    const {linked,own}=links.guardInputs(store,snap);
    assert.deepEqual(linked,{aaaa1111:'Ông-N'});
    assert.deepEqual(own,{bbbb2222:'Bố'});
    const guard=new PrivacyGuard({
      scopes:{list:[{id:'aaaa1111',name:'Lê Thị Hoa',kind:'profile'},{id:'bbbb2222',name:'Phạm Quốc Bảo',kind:'profile'}]},
      linkedAliases:linked,sharedAliases:{'Lê Thị Hoa':'Mẹ'},customAliases:{...own}
    });
    const text=guard.scrubText('Lê Thị Hoa nhận lương; Phạm Quốc Bảo trả nợ');
    assert.match(text,/Ông-N nhận lương/);
    assert.match(text,/Bố trả nợ/);
    assert.ok(!text.includes('Lê Thị Hoa')&&!text.includes('Phạm Quốc Bảo'),text);
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('người liên quan (vay nợ, hiếu hỉ): gợi ý từ comm-radar, Đúng mới nối, Không phải thì thôi gợi ý; MCP dùng bí danh đã nối',()=>{
  const {dir,store}=tempStore();
  try{
    const people=[{name:'Phan Tý',sources:['debt']},{name:'Chú Dũng',sources:['gift']},{name:'Lê Thị Hoa',sources:['gift','debt']},{name:'Cô Bảy',sources:['gift']}];
    const matches={[links.fold('Phan Tý')]:{key:'ng-aaaaaaaaaaaa',by:'code'},[links.fold('Chú Dũng')]:{key:'ng-old',by:'llm'},[links.fold('Cô Bảy')]:{key:'',by:'pending'}};
    let view=links.relatedView(people,links.relatedRows(store),ENTRIES,{'ng-old':'ng-cccccccccccc'},matches);
    assert.deepEqual(view.map(item=>[item.name,item.suggestion?.key||'',item.suggestion?.by||'',item.pending]),[
      ['Phan Tý','ng-aaaaaaaaaaaa','code',false],
      ['Chú Dũng','ng-cccccccccccc','llm',false],      // mã cũ chuyển hướng
      ['Lê Thị Hoa','ng-bbbbbbbbbbbb','name',false],   // comm-radar chưa trả lời: trùng tên ở bảng chung
      ['Cô Bảy','','',true]]);
    assert.deepEqual(links.guardInputs(store,{entries:ENTRIES}).linked,{},'gợi ý chưa phải là nối');
    links.setRelated(store,'Phan Tý','ng-aaaaaaaaaaaa');
    links.rejectRelated(store,'Chú Dũng','ng-cccccccccccc');
    assert.throws(()=>links.setRelated(store,'Phan Tý','bad key!'),/không hợp lệ/);
    assert.throws(()=>links.setRelated(store,'','ng-aaaaaaaaaaaa'),/Thiếu tên/);
    view=links.relatedView(people,links.relatedRows(store),ENTRIES,{'ng-old':'ng-cccccccccccc'},matches);
    assert.equal(view[0].alias,'Ông-N');
    assert.equal(view[1].suggestion,null,'đã bấm Không phải thì không gợi ý lại người đó');
    const related=links.relatedGuard(store,{entries:ENTRIES,moved:{},giftPeople:[{name:'phan ty',aliases:['Tý Phan']}]});
    assert.deepEqual(related,{'Phan Tý':'Ông-N','Tý Phan':'Ông-N'});
    const guard=new PrivacyGuard({scopes:{list:[{id:'aaaa1111',name:'Ngô Văn Tư',kind:'profile'}]},sharedAliases:{'Phan Tý':'Sai'},relatedAliases:related});
    const text=guard.scrubText('Phan Tý trả nợ; mừng cưới Tý Phan');
    assert.equal(text,'Ông-N trả nợ; mừng cưới Ông-N');
    assert.equal(guard.aliasForName('phan ty').alias,'Ông-N');
    links.setRelated(store,'Phan Tý','');
    assert.deepEqual(links.relatedGuard(store,{entries:ENTRIES}),{});
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('shared-aliases: hỏi gợi ý qua POST …/match, nhớ kết quả, tên chờ LLM thì hỏi lại sau một phút',async()=>{
  const {createSharedAliases}=require('../shared-aliases');
  let clock=0;const asked=[];
  const fetchImpl=async(url,options)=>{
    assert.equal(url,'http://radar.test/internal/aliases/match');
    assert.equal(options.method,'POST');
    const names=JSON.parse(options.body).names;asked.push(names);
    return {ok:true,status:200,json:async()=>({matches:names.map(name=>name==='Phan Tý'?{name,key:'ng-aaaaaaaaaaaa',alias:'Ông-N',by:'code'}:name==='Cô Bảy'?{name,key:'',alias:'',by:'pending'}:{name,key:'',alias:'',by:''})})};
  };
  const shared=createSharedAliases({url:'http://radar.test/internal/aliases',token:TOKEN,fetchImpl,now:()=>clock,log:{}});
  let out=await shared.match(['Phan Tý','Cô Bảy','Mai','phan ty']);
  assert.deepEqual(asked,[['Phan Tý','Cô Bảy','Mai']]);
  assert.deepEqual(out[links.fold('Phan Tý')],{key:'ng-aaaaaaaaaaaa',alias:'Ông-N',by:'code'});
  assert.equal(out[links.fold('Cô Bảy')].by,'pending');
  clock=30_000;await shared.match(['Phan Tý','Cô Bảy']);
  assert.equal(asked.length,1,'còn mới thì không hỏi lại');
  clock=61_000;await shared.match(['Phan Tý','Cô Bảy']);
  assert.deepEqual(asked[1],['Cô Bảy'],'chỉ hỏi lại tên đang chờ LLM');
  const down=createSharedAliases({url:'http://radar.test/internal/aliases',token:TOKEN,fetchImpl:async()=>{throw new Error('x')},log:{}});
  assert.deepEqual(await down.match(['Phan Tý']),{},'comm-radar tắt: không có gợi ý, không lỗi');
});

const freePort=()=>new Promise(resolve=>{const probe=http.createServer();probe.listen(0,'127.0.0.1',()=>{const port=probe.address().port;probe.close(()=>resolve(port))})});

test('trang Cài đặt › Bí danh qua HTTP: quản trị kết nối, nối hồ sơ, đặt bí danh riêng; thành viên không vào được',{timeout:60_000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-alias-http-')),dbFile=path.join(dir,'wallet.db'),profilesFile=path.join(dir,'profiles.json');
  fs.writeFileSync(profilesFile,JSON.stringify({profiles:[{id:P.bich,name:'Bích',token:T.bich},{id:P.giang,name:'Giang',token:T.giang}],groups:[]}));
  for(const name of ['gold-price.json','fx-rates.json'])fs.writeFileSync(path.join(dir,name),'{}');
  const radarState={calls:0};
  const radar=http.createServer((req,res)=>{
    radarState.calls++;
    if(req.headers.authorization!==`Bearer ${TOKEN}`){res.writeHead(401);return res.end('{}')}
    res.writeHead(200,{'content-type':'application/json'});
    if(req.method==='POST'&&req.url==='/internal/aliases/match'){
      let raw='';req.on('data',chunk=>raw+=chunk);
      return req.on('end',()=>{const names=JSON.parse(raw).names;radarState.asked=names;res.end(JSON.stringify({matches:names.map(name=>name==='Anh Sang'?{name,key:'ng-111111111111',alias:'Sếp',by:'llm'}:{name,key:'',alias:'',by:''})}))});
    }
    res.end(JSON.stringify({entries:[{key:'ng-111111111111',alias:'Sếp',names:['Bích','Anh Bích']},{key:'ng-222222222222',alias:'Bà xã',names:['Vợ yêu']}],moved:{},version:7}));
  });
  await new Promise(resolve=>radar.listen(0,'127.0.0.1',resolve));
  const radarUrl=`http://127.0.0.1:${radar.address().port}/internal/aliases`;
  const firefly=await startFakeFirefly(),port=await freePort();
  firefly.accounts.set('700',{token:T.bich,id:'700',name:'Anh Sang',balance:5e6,type:'liabilities',liabilityType:'debt',liabilityDirection:'credit',interest:'0',interestPeriod:'monthly',notes:'',active:true});
  {const seed=openDatabase(dbFile);seed.upsertGiftPerson(P.bich,{name:'Cô Bảy',groupLabel:'Họ hàng'})}
  const server=spawn(process.execPath,[path.join(__dirname,'..','server.js')],{env:{...process.env,PORT:String(port),FIREFLY_URL:firefly.url,FIREFLY_TOKEN:T.bich,FIREFLY_PROFILES_FILE:profilesFile,WALLET_DB_FILE:dbFile,GOLD_PRICE_CACHE_FILE:path.join(dir,'gold-price.json'),FX_RATES_CACHE_FILE:path.join(dir,'fx-rates.json'),ALLOWED_HOSTS:'localhost,127.0.0.1',ANTHROPIC_API_KEY:'',MAIL_SINK_PORT:'',SMTP_HOST:'',COMM_RADAR_ALIASES_URL:'',COMM_RADAR_ALIASES_TOKEN:'',MCP_MEMBER_ALIASES:''},stdio:['ignore','pipe','pipe']});
  let logs='';server.stdout.on('data',chunk=>logs+=chunk);server.stderr.on('data',chunk=>logs+=chunk);
  t.after(async()=>{server.kill();await firefly.close();await new Promise(resolve=>radar.close(resolve));fs.rmSync(dir,{recursive:true,force:true})});

  const device=()=>({jar:new Map()});
  const call=(dev,method,url,body)=>new Promise((resolve,reject)=>{
    const payload=body?JSON.stringify(body):null,cookie=[...dev.jar].map(([k,v])=>`${k}=${v}`).join('; ');
    const req=http.request({host:'127.0.0.1',port,path:url,method,headers:{Host:'localhost',Origin:`http://localhost`,...(cookie?{Cookie:cookie}:{}),...(method!=='GET'?{'Content-Type':'application/json'}:{}),...(payload?{'Content-Length':Buffer.byteLength(payload)}:{})}},res=>{
      for(const line of res.headers['set-cookie']||[]){const [pair]=line.split(';'),eq=pair.indexOf('='),name=pair.slice(0,eq),value=pair.slice(eq+1);if(/Max-Age=0\b/.test(line)||!value)dev.jar.delete(name);else dev.jar.set(name,value)}
      let raw='';res.on('data',chunk=>raw+=chunk);res.on('end',()=>{let parsed=null;try{parsed=JSON.parse(raw)}catch{}resolve({status:res.statusCode,body:parsed,raw})});
    });
    req.on('error',reject);if(payload)req.write(payload);req.end();
  });
  const probe=device();
  for(let i=0;i<100;i++){try{if((await call(probe,'GET','/manifest.webmanifest')).status===200)break}catch{}await new Promise(resolve=>setTimeout(resolve,100))}
  const owner=device(),giang=device();
  assert.equal((await call(owner,'POST','/api/auth/login',{email:OWNER,password:PASSWORDS[OWNER]})).status,200,logs);
  assert.equal((await call(giang,'POST','/api/auth/login',{email:GIANG_EMAIL,password:PASSWORDS[GIANG_EMAIL]})).status,200,logs);

  const empty=await call(owner,'GET','/api/settings/aliases');
  assert.equal(empty.status,200,empty.raw+logs);
  assert.equal(empty.body.data.source,'');
  assert.equal(empty.body.data.members.length,2);

  assert.equal((await call(giang,'GET','/api/settings/aliases')).status,403);
  assert.equal((await call(giang,'POST','/api/settings/aliases',{action:'off'})).status,403);

  const bad=await call(owner,'POST','/api/settings/aliases',{action:'connection',url:radarUrl,token:'ngan'});
  assert.equal(bad.status,400);
  const saved=await call(owner,'POST','/api/settings/aliases',{action:'connection',url:radarUrl,token:TOKEN});
  assert.equal(saved.status,200,saved.raw+logs);
  assert.ok(!saved.raw.includes(TOKEN),'không bao giờ trả token về trình duyệt');
  const data=saved.body.data,boss=data.members.find(item=>item.id===P.bich);
  assert.equal(data.source,'settings');
  assert.equal(data.radar.ok,true);
  assert.equal(data.people.length,2);
  assert.deepEqual(boss.suggestions,['ng-111111111111']);
  assert.equal(boss.aliasSource,'shared','tên trùng bảng chung đã dùng được ngay');

  const sang=data.related.find(item=>item.name==='Anh Sang'),bay=data.related.find(item=>item.name==='Cô Bảy');
  assert.deepEqual(sang.sources,['debt']);
  assert.deepEqual(sang.suggestion,{key:'ng-111111111111',by:'llm'});
  assert.deepEqual(bay.sources,['gift']);
  assert.equal(bay.suggestion,null);
  assert.ok(radarState.asked.includes('Anh Sang')&&radarState.asked.includes('Cô Bảy'));
  const relLinked=await call(owner,'POST','/api/settings/aliases',{action:'related-link',name:'Anh Sang',key:'ng-111111111111'});
  assert.equal(relLinked.status,200,relLinked.raw);
  assert.equal(relLinked.body.data.related.find(item=>item.name==='Anh Sang').alias,'Sếp');
  assert.equal((await call(giang,'POST','/api/settings/aliases',{action:'related-link',name:'Anh Sang',key:''})).status,403);
  assert.equal((await call(owner,'POST','/api/settings/aliases',{action:'related-reject',name:'Cô Bảy',key:'bad key'})).status,400);

  const giangId=P.giang;
  const linked=await call(owner,'POST','/api/settings/aliases',{action:'link',profileId:giangId,key:'ng-222222222222'});
  assert.equal(linked.status,200,linked.raw);
  const giangRow=linked.body.data.members.find(item=>item.id===giangId);
  assert.equal(giangRow.alias,'Bà xã');
  assert.equal(giangRow.aliasSource,'link');

  const own=await call(owner,'POST','/api/settings/aliases',{action:'own',profileId:P.bich,alias:'Chồng'});
  assert.equal(own.body.data.members.find(item=>item.id===P.bich).aliasSource,'shared','bảng chung vẫn đứng trước bí danh riêng');
  assert.equal((await call(owner,'POST','/api/settings/aliases',{action:'link',profileId:'khong-co',key:'ng-111111111111'})).status,400);

  // Lưu ở DB của ví, dịch vụ MCP đọc cùng chỗ.
  const store=openDatabase(dbFile);
  assert.equal(links.memberRows(store)[giangId].key,'ng-222222222222');
  assert.equal(links.relatedRows(store)[links.fold('Anh Sang')].key,'ng-111111111111');
  assert.equal(links.sharedConfig(store,{env:{},dbFile}).source,'settings');
  assert.ok(!/Bích|Giang|Bà xã|Sếp|Anh Sang|Cô Bảy/.test(logs.split('\n').filter(line=>/shared-aliases/.test(line)).join('\n')),'log không ghi tên');

  const off=await call(owner,'POST','/api/settings/aliases',{action:'off'});
  assert.equal(off.body.data.source,'');
});
