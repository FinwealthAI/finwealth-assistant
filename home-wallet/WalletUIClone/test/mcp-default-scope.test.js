// Chạy: cd WalletUIClone && node --test test/mcp-default-scope.test.js
// MCP không có "hồ sơ đang xem": công cụ ĐỌC không truyền scope dùng phạm vi mặc định của kết nối (nhóm gia đình chứa hồ sơ riêng, không có quỹ riêng;
// đặt riêng bằng mcp-admin --default), công cụ GHI vẫn mặc định hồ sơ riêng. Rà soát 19/11/2026 mục E1.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');
const os=require('os');
const path=require('path');
const http=require('http');
const {DatabaseSync}=require('node:sqlite');
const {openDatabase}=require('../db');
const {openMcpStore}=require('../mcp-store');
const {createMcpApp,loadConfig}=require('../mcp-server');
const {autoDefaultScope}=require('../advisor-reader');
const {CATALOG}=require('../mcp-tools');
const {startFakeWallet,TOKEN_OWNER,TOKEN_GIANG,cookie}=require('./helpers');

const OWNER_EMAIL='chu@test.invalid',GIANG_EMAIL='giang@test.invalid';
const profile=(id,name,extra={})=>({id,name,kind:'profile',...extra});
const group=(id,name,members)=>({id,name,kind:'group',memberProfiles:members});
const BICH={id:'bich',name:'Bích'},GIANG={id:'giang',name:'Giang'},HOUSE={id:'bin-house',name:'Bin House'},FUND={id:'fund',name:'Quỹ dự trữ',fund:true};

test('chọn mặc định: nhóm chứa hồ sơ riêng, bỏ nhóm có quỹ riêng, nhiều nhóm thì đông thành viên nhất, không có nhóm thì hồ sơ riêng',()=>{
  const bichList=[profile('bich','Bích'),profile('bin-house','Bin House',{common:true}),{id:'fund',name:'Quỹ dự trữ',kind:'private-fund'},
    group('family','Cả nhà',[BICH,HOUSE,GIANG]),group('bich-fund','Bích + Quỹ dự trữ',[BICH,FUND]),group('all','Tất cả',[BICH,HOUSE,GIANG,FUND])];
  assert.equal(autoDefaultScope(bichList),'family','Bích → Cả nhà (Tất cả và Bích + Quỹ dự trữ có Quỹ dự trữ)');
  const giangList=[profile('giang','Giang'),{id:'bich',name:'Bích',kind:'shared-profile'},{id:'bin-house',name:'Bin House',kind:'shared-profile'},group('family','Cả nhà',[BICH,HOUSE,GIANG])];
  assert.equal(autoDefaultScope(giangList),'family','Giang → Cả nhà');
  assert.equal(autoDefaultScope([profile('bich','Bích'),group('bich-fund','Bích + Quỹ dự trữ',[BICH,FUND])]),'bich','chỉ có nhóm có quỹ riêng → hồ sơ riêng');
  assert.equal(autoDefaultScope([profile('bich','Bích')]),'bich','không có nhóm → hồ sơ riêng');
  assert.equal(autoDefaultScope([profile('bich','Bích'),group('small','Hai người',[BICH,GIANG]),group('family','Cả nhà',[BICH,HOUSE,GIANG])]),'family','đông thành viên nhất');
});

async function boot(){
  const wallet=await startFakeWallet(),dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-mcp-default-')),file=path.join(dir,'test.db');
  openDatabase(file);const store=openMcpStore(file);
  // Kiểm thử phạm vi mặc định & ghi sổ chạy ở chế độ off; chế độ strict mặc định kiểm ở test/mcp-privacy.test.js.
  const config=loadConfig({WALLET_UI_URL:`http://127.0.0.1:${wallet.port}`,WALLET_DB_FILE:file,ALLOWED_HOSTS:'localhost,127.0.0.1',MCP_PRIVACY_MODE:'off'});
  const sessions={cookieFor:grant=>cookie(grant.email===OWNER_EMAIL?TOKEN_OWNER:TOKEN_GIANG),wasKilled:()=>false,forget(){}};
  const server=http.createServer(createMcpApp({config,store,sessions}).handler);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  const grant=options=>store.createStaticToken({email:OWNER_EMAIL,owner:true,profileIds:[],label:'Thử',canWrite:false,allowedScopes:null,days:30,...options}).token;
  const call=async(token,name,args={})=>{
    const response=await fetch(`${base}/mcp`,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json',Authorization:`Bearer ${token}`,'MCP-Protocol-Version':'2025-06-18'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    const result=(await response.json()).result,text=result.content.map(item=>item.text).join('\n');
    return {isError:result.isError,text,data:(()=>{const match=text.match(/<ket_qua_cong_cu[^>]*>\n([\s\S]*?)\n<\/ket_qua_cong_cu>/);return match?JSON.parse(match[1]):null})()};
  };
  return {wallet,store,base,grant,call,close:async()=>{await new Promise(resolve=>server.close(resolve));await wallet.close();store.close();fs.rmSync(dir,{recursive:true,force:true})}};
}

test('MCP: đọc không truyền scope dùng nhóm gia đình; --default ghi đè; ghi sổ vẫn mặc định hồ sơ riêng',async()=>{
  const env=await boot();
  try{
    const giang=env.grant({email:GIANG_EMAIL,owner:false,profileIds:['giang'],canWrite:true});
    const scopes=(await env.call(giang,'list_scopes')).data;
    assert.equal(scopes.default.name,'Cả nhà');assert.equal(scopes.current.name,'Giang');
    assert.deepEqual(scopes.available.find(item=>item.name==='Cả nhà').members,[{name:'Bích'},{name:'Giang'}]);
    const overview=await env.call(giang,'get_financial_overview');
    assert.equal(overview.data.scope,'Cả nhà','công cụ đọc không truyền scope → nhóm');
    assert.equal((await env.call(giang,'get_financial_overview',{scope:'Giang'})).data.scope,'Giang','truyền scope thì theo scope');
    const proposal=await env.call(giang,'propose_transactions',{entries:[{uiType:'expense',date:'2026-11-01',amount:50000,description:'Ăn trưa',category:'Ăn uống',source:'VCB'}]});
    assert.equal(proposal.isError,false,proposal.text);assert.equal(proposal.data.scope,'Giang','ghi sổ không truyền scope → hồ sơ riêng, không phải nhóm');assert.match(proposal.text,/"scope":"Giang"/);
    // Chủ: nhóm duy nhất "Tất cả" có Quỹ dự trữ nên mặc định là hồ sơ riêng Bích; đặt --default thì theo đó.
    assert.equal((await env.call(env.grant({}),'list_scopes')).data.default.name,'Bích');
    assert.equal((await env.call(env.grant({defaultScope:'Tất cả'}),'list_scopes')).data.default.name,'Tất cả');
    assert.equal((await env.call(env.grant({defaultScope:'Không có'}),'list_scopes')).data.default.name,'Bích','mặc định không còn xem được → tự chọn');
    // Hạng mục con / tên cũ được đổi khi lập đề xuất, có cảnh báo; tên lạ bị từ chối.
    const renamed=await env.call(giang,'propose_transactions',{entries:[{uiType:'expense',date:'2026-11-01',amount:50000,description:'Cà phê',category:'Cà phê',source:'VCB'},{uiType:'expense',date:'2026-11-02',amount:60000,description:'Ăn',category:'Ăn ngoài',source:'VCB'}]});
    assert.equal(renamed.isError,false,renamed.text);assert.match(renamed.data.message,/Ăn uống › Cà phê/);assert.match(renamed.data.message,/hạng mục cũ "Ăn ngoài" ghi thành "Ăn uống"/);
  }finally{await env.close()}
});

test('mô tả công cụ MCP: scope đọc là "phạm vi mặc định của kết nối", scope ghi là hồ sơ riêng; có get_financial_freedom',()=>{
  assert.match(CATALOG.get('get_financial_overview').inputSchema.properties.scope.description,/phạm vi mặc định của kết nối/);
  assert.match(CATALOG.get('propose_transactions').inputSchema.properties.scope.description,/hồ sơ riêng/);
  for(const name of ['get_financial_freedom','get_group_breakdown','get_capital_report'])assert.ok(CATALOG.has(name),name);
  assert.equal(CATALOG.get('get_financial_freedom').annotations.readOnlyHint,true);
});

test('kho MCP: cột default_scope được thêm cho cơ sở dữ liệu cũ; mã ghép nối mang theo phạm vi mặc định',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-mcp-migrate-')),file=path.join(dir,'old.db');
  try{
    const old=new DatabaseSync(file);
    old.exec(`CREATE TABLE mcp_grants(id TEXT PRIMARY KEY, email TEXT NOT NULL, owner INTEGER NOT NULL, profile_ids TEXT NOT NULL, label TEXT NOT NULL, can_write INTEGER NOT NULL DEFAULT 0, allowed_scopes TEXT, via TEXT NOT NULL, client_id TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT, revoked_reason TEXT, last_used_at TEXT);
      CREATE TABLE mcp_pairings(code_hash TEXT PRIMARY KEY, email TEXT NOT NULL, owner INTEGER NOT NULL, profile_ids TEXT NOT NULL, label TEXT NOT NULL, can_write INTEGER NOT NULL DEFAULT 0, allowed_scopes TEXT, days INTEGER NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);
      INSERT INTO mcp_grants VALUES('g_old','a@b.c',1,'[]','Cũ',0,NULL,'token',NULL,'2026-01-01T00:00:00Z','2099-01-01T00:00:00Z',NULL,NULL,NULL);`);
    old.close();
    const store=openMcpStore(file);
    assert.equal(store.grant('g_old').defaultScope,null,'kết nối cũ: tự chọn');
    const {code}=store.createPairing({email:'a@b.c',owner:false,profileIds:['giang'],label:'Chat',canWrite:false,allowedScopes:null,defaultScope:'Cả nhà',days:30});
    assert.equal(store.consumePairing(code).defaultScope,'Cả nhà');
    assert.equal(store.createStaticToken({email:'a@b.c',owner:false,profileIds:[],label:'T',canWrite:false,allowedScopes:null,defaultScope:'Giang',days:1}).grant.defaultScope,'Giang');
    store.close();
    openMcpStore(file).close();// mở lại lần hai: không thêm cột trùng
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
