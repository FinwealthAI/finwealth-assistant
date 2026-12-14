// Chạy: cd WalletUIClone && node --test test/mcp.test.js
// Kiểm thử máy chủ MCP: giao thức hai thời đại (2026-07-28 và 2025), xác thực, phân quyền theo kết nối, ghi sổ hai bước, OAuth + PKCE, lệnh quản trị và cầu nối stdio.
// Dùng API ví giả có phân quyền theo phiên (test/helpers.js) và SQLite tạm; không đụng dữ liệu thật.
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {execFileSync,spawn}=require('node:child_process');
const {startFakeWallet,TOKEN_OWNER,TOKEN_GIANG,SENTINEL,cookie}=require('./helpers');
const {openDatabase}=require('../db');
const {openMcpStore}=require('../mcp-store');
const {createMcpApp,createWalletSessions,loadConfig}=require('../mcp-server');
const {publishedSchema}=require('../mcp-tools');

const MODERN='2026-07-28',META='io.modelcontextprotocol/';
const OWNER_EMAIL='chu@test.invalid',GIANG_EMAIL='giang@test.invalid';
const ROOT=path.join(__dirname,'..');

async function boot({env={},realSessions=false}={}){
  const wallet=await startFakeWallet(),dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-mcp-')),file=path.join(dir,'test.db');
  const appStore=openDatabase(file),store=openMcpStore(file);
  const expires=new Date(Date.now()+3600e3).toISOString();
  appStore.createAuthSession({tokenHash:crypto.randomBytes(32).toString('hex'),email:OWNER_EMAIL,owner:true,profileIds:[],expiresAt:expires});
  appStore.createAuthSession({tokenHash:crypto.randomBytes(32).toString('hex'),email:GIANG_EMAIL,owner:false,profileIds:['giang'],expiresAt:expires});
  // Kiểm thử giao thức/ghi sổ đầy đủ chạy với MCP_PRIVACY_MODE=off; chế độ strict mặc định được kiểm riêng ở test/mcp-privacy.test.js.
  const config=loadConfig({WALLET_UI_URL:`http://127.0.0.1:${wallet.port}`,WALLET_DB_FILE:file,ALLOWED_HOSTS:'localhost,127.0.0.1',MCP_PRIVACY_MODE:'off',...env});
  // Phiên giả: ánh xạ thẳng email → phiên đã có trong API ví giả (API giả chỉ biết hai mã phiên cố định).
  const sessions=realSessions?createWalletSessions({appStore,ttlMs:config.sessionTtlMs}):{cookieFor:grant=>cookie(grant.email===OWNER_EMAIL?TOKEN_OWNER:TOKEN_GIANG),wasKilled:()=>false,forget(){}};
  const app=createMcpApp({config,store,sessions}),server=http.createServer(app.handler);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  const grant=(options={})=>store.createStaticToken({email:OWNER_EMAIL,owner:true,profileIds:[],label:'Thử nghiệm',canWrite:false,allowedScopes:null,days:30,...options});
  return {wallet,store,appStore,app,server,base,file,dir,config,grant,
    close:async()=>{await new Promise(resolve=>server.close(resolve));await wallet.close();store.close();fs.rmSync(dir,{recursive:true,force:true})}};
}

// ---- Gọi JSON-RPC ----
async function rpc(base,token,method,params={},{legacy=false,id=1,version=MODERN,drop=[],headers={}}={}){
  const body={jsonrpc:'2.0',id,method,params:legacy?params:{...params,_meta:{...(params._meta||{}),[`${META}protocolVersion`]:version,[`${META}clientInfo`]:{name:'test',version:'1'},[`${META}clientCapabilities`]:{}}}};
  const sent={'Content-Type':'application/json',Accept:'application/json, text/event-stream',...(token?{Authorization:`Bearer ${token}`}:{})};
  if(legacy)sent['MCP-Protocol-Version']='2025-06-18';
  else{sent['MCP-Protocol-Version']=version;sent['Mcp-Method']=method;if(params.name&&['tools/call','prompts/get'].includes(method))sent['Mcp-Name']=params.name}
  for(const name of drop)delete sent[name];
  const response=await fetch(`${base}/mcp`,{method:'POST',headers:{...sent,...headers},body:JSON.stringify(body)});
  const text=await response.text();
  return {status:response.status,headers:response.headers,json:text?JSON.parse(text):null};
}
async function tool(base,token,name,args={},options){
  const reply=await rpc(base,token,'tools/call',{name,arguments:args},options);
  if(reply.json?.error)return {rpcError:reply.json.error,status:reply.status};
  return {isError:reply.json.result.isError,text:reply.json.result.content.map(item=>item.text).join('\n'),result:reply.json.result};
}
// Lấy phần JSON bên trong <ket_qua_cong_cu ...>...</ket_qua_cong_cu>
const payload=text=>JSON.parse(text.match(/<ket_qua_cong_cu[^>]*>\n([\s\S]*?)\n<\/ket_qua_cong_cu>/)[1]);

// ---------- Giao thức ----------
test('hiện đại: server/discover và tools/list mang resultType, serverInfo, ttlMs; công cụ ghi chỉ hiện khi kết nối có quyền ghi',async()=>{
  const env=await boot();
  try{
    const {token}=env.grant(),discover=await rpc(env.base,token,'server/discover');
    assert.equal(discover.status,200);
    assert.equal(discover.json.result.resultType,'complete');
    assert.ok(discover.json.result.supportedVersions.includes(MODERN)&&discover.json.result.supportedVersions.includes('2025-11-25'));
    assert.equal(discover.json.result._meta[`${META}serverInfo`].name,'personal-homewallet');
    assert.match(discover.json.result.instructions,/list_scopes/);
    const read=(await rpc(env.base,token,'tools/list')).json.result;
    assert.equal(read.resultType,'complete');assert.equal(read.cacheScope,'private');assert.ok(read.ttlMs>0);
    assert.equal(read.tools.length,27);
    assert.ok(!read.tools.some(item=>/^propose_|_proposal$/.test(item.name)),'kết nối chỉ đọc không thấy công cụ ghi');
    assert.ok(read.tools.every(item=>item.annotations.readOnlyHint===true&&item.title));
    assert.deepEqual((await rpc(env.base,token,'tools/list')).json.result.tools.map(item=>item.name),read.tools.map(item=>item.name),'thứ tự cố định');
    const {token:writeToken}=env.grant({canWrite:true}),write=(await rpc(env.base,writeToken,'tools/list')).json.result.tools;
    assert.equal(write.length,38);
    assert.equal(write.find(item=>item.name==='confirm_proposal').annotations.destructiveHint,true);
    // Schema công bố không còn "format" tự chế ("YYYY-MM") và không có required rỗng
    const schemas=JSON.stringify(write.map(item=>item.inputSchema));
    assert.ok(!/"format":"YYYY/.test(schemas)&&!/"required":\[\]/.test(schemas));
    assert.ok(/"format":"date"/.test(schemas),'ngày dùng format chuẩn "date"');
    const prompts=(await rpc(env.base,token,'prompts/list')).json.result.prompts.map(item=>item.name);
    assert.ok(prompts.includes('tong_quan_tai_chinh')&&!prompts.includes('ghi_giao_dich'));
    assert.ok((await rpc(env.base,writeToken,'prompts/list')).json.result.prompts.some(item=>item.name==='ghi_giao_dich'));
    const got=await rpc(env.base,token,'prompts/get',{name:'chi_tieu_thang',arguments:{month:'2026-10'}});
    assert.match(got.json.result.messages[0].content.text,/2026-10/);
  }finally{await env.close()}
});

test('hiện đại: header phải khớp thân request, phiên bản lạ bị từ chối với -32020/-32022',async()=>{
  const env=await boot();
  try{
    const {token}=env.grant();
    const expectMismatch=async(label,reply)=>{assert.equal(reply.status,400,label);assert.equal(reply.json.error.code,-32020,label)};
    await expectMismatch('thiếu MCP-Protocol-Version',await rpc(env.base,token,'tools/list',{},{drop:['MCP-Protocol-Version']}));
    await expectMismatch('lệch Mcp-Method',await rpc(env.base,token,'tools/list',{},{headers:{'Mcp-Method':'tools/call'}}));
    await expectMismatch('thiếu Mcp-Method',await rpc(env.base,token,'tools/list',{},{drop:['Mcp-Method']}));
    await expectMismatch('lệch Mcp-Name',await rpc(env.base,token,'tools/call',{name:'list_scopes',arguments:{}},{headers:{'Mcp-Name':'get_accounts'}}));
    await expectMismatch('thiếu Mcp-Name',await rpc(env.base,token,'tools/call',{name:'list_scopes',arguments:{}},{drop:['Mcp-Name']}));
    await expectMismatch('header lệch _meta',await rpc(env.base,token,'tools/list',{},{headers:{'MCP-Protocol-Version':'2025-11-25'}}));
    const unsupported=await rpc(env.base,token,'tools/list',{},{version:'2027-01-01'});
    assert.equal(unsupported.status,400);assert.equal(unsupported.json.error.code,-32022);
    assert.ok(unsupported.json.error.data.supported.includes(MODERN));assert.equal(unsupported.json.error.data.requested,'2027-01-01');
    // Mcp-Name mã hóa Base64 theo đặc tả vẫn được chấp nhận
    const encoded=await rpc(env.base,token,'tools/call',{name:'list_scopes',arguments:{}},{headers:{'Mcp-Name':`=?base64?${Buffer.from('list_scopes').toString('base64')}?=`}});
    assert.equal(encoded.status,200);
    // Phương thức không có: 404 + -32601 ở thời đại hiện đại, 200 ở thời đại cũ
    const missing=await rpc(env.base,token,'resources/list');
    assert.equal(missing.status,404);assert.equal(missing.json.error.code,-32601);
    assert.equal((await rpc(env.base,token,'resources/list',{},{legacy:true})).status,200);
  }finally{await env.close()}
});

test('cũ (2025): initialize thỏa thuận phiên bản, không cấp Mcp-Session-Id, thông báo trả 202, gộp lô, ping',async()=>{
  const env=await boot();
  try{
    const {token}=env.grant();
    const init=await rpc(env.base,token,'initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'old',version:'1'}},{legacy:true});
    assert.equal(init.status,200);assert.equal(init.json.result.protocolVersion,'2025-06-18');
    assert.equal(init.json.result.serverInfo.name,'personal-homewallet');assert.ok(init.json.result.capabilities.tools);
    assert.equal(init.headers.get('mcp-session-id'),null);
    assert.equal(init.json.result.resultType,undefined,'bản cũ không có resultType');
    assert.equal((await rpc(env.base,token,'initialize',{protocolVersion:'2024-11-05'},{legacy:true})).json.result.protocolVersion,'2025-11-25','phiên bản lạ: trả bản mới nhất máy chủ biết');
    const notified=await fetch(`${env.base}/mcp`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})});
    assert.equal(notified.status,202);assert.equal(await notified.text(),'');
    const listed=await rpc(env.base,token,'tools/list',{},{legacy:true});
    assert.equal(listed.json.result.tools.length,27);assert.equal(listed.json.result.ttlMs,undefined);
    assert.deepEqual((await rpc(env.base,token,'ping',{},{legacy:true})).json.result,{});
    const call=await tool(env.base,token,'list_scopes',{},{legacy:true});
    assert.equal(call.isError,false);assert.equal(call.result.resultType,undefined);
    const batch=await fetch(`${env.base}/mcp`,{method:'POST',headers:{'Content-Type':'application/json','MCP-Protocol-Version':'2025-03-26',Authorization:`Bearer ${token}`},body:JSON.stringify([{jsonrpc:'2.0',id:1,method:'ping'},{jsonrpc:'2.0',method:'notifications/initialized'},{jsonrpc:'2.0',id:2,method:'tools/list'}])});
    const replies=await batch.json();
    assert.deepEqual(replies.map(item=>item.id),[1,2]);
    const oldVersion=await rpc(env.base,token,'tools/list',{},{legacy:true,headers:{'MCP-Protocol-Version':'2024-11-05'}});
    assert.equal(oldVersion.status,400);assert.equal(oldVersion.json.error.code,-32022);
  }finally{await env.close()}
});

// ---------- Xác thực và biên giới mạng ----------
test('xác thực: thiếu/sai/đã thu hồi token → 401 kèm WWW-Authenticate; GET/DELETE → 405; JSON hỏng → -32700',async()=>{
  const env=await boot();
  try{
    const none=await rpc(env.base,null,'tools/list');
    assert.equal(none.status,401);
    assert.match(none.headers.get('www-authenticate'),/^Bearer resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource\/mcp"$/);
    const bad=await rpc(env.base,'fwmcp_khongtontaikhongtontaikhongtontai','tools/list');
    assert.equal(bad.status,401);assert.match(bad.headers.get('www-authenticate'),/error="invalid_token"/);
    const {grant,token}=env.grant();
    assert.equal((await rpc(env.base,token,'tools/list')).status,200);
    for(const method of ['GET','DELETE']){
      const response=await fetch(`${env.base}/mcp`,{method,headers:{Authorization:`Bearer ${token}`}});
      assert.equal(response.status,405,method);
    }
    const broken=await fetch(`${env.base}/mcp`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:'{khong phai json'});
    assert.equal(broken.status,400);assert.equal((await broken.json()).error.code,-32700);
    const wrongType=await fetch(`${env.base}/mcp`,{method:'POST',headers:{'Content-Type':'text/plain',Authorization:`Bearer ${token}`},body:'{}'});
    assert.equal(wrongType.status,415);
    assert.equal(env.store.revoke({id:grant.id}),1);
    assert.equal((await rpc(env.base,token,'tools/list')).status,401,'thu hồi có hiệu lực ngay');
    // Token chỉ nằm trong header: chuỗi truy vấn không được chấp nhận
    const {token:other}=env.grant();
    const viaQuery=await fetch(`${env.base}/mcp?access_token=${other}`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    assert.equal(viaQuery.status,401);
  }finally{await env.close()}
});

test('chống DNS rebinding: Host lạ và Origin lạ bị từ chối; Origin của nền tảng được phép có CORS',async()=>{
  const env=await boot();
  try{
    const {token}=env.grant(),port=new URL(env.base).port;
    const raw=(headers)=>new Promise((resolve,reject)=>{
      const req=http.request({host:'127.0.0.1',port,path:'/mcp',method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...headers}},res=>{let text='';res.on('data',chunk=>text+=chunk);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,text}))});
      req.on('error',reject);req.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'ping'}));
    });
    assert.equal((await raw({Host:'evil.example'})).status,403);
    assert.equal((await raw({Host:`127.0.0.1:${port}`,Origin:'https://evil.example'})).status,403);
    const ok=await raw({Host:`127.0.0.1:${port}`,Origin:'https://claude.ai'});
    assert.equal(ok.status,200);assert.equal(ok.headers['access-control-allow-origin'],'https://claude.ai');
    const preflight=await fetch(`${env.base}/mcp`,{method:'OPTIONS',headers:{Origin:'https://claude.ai','Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'authorization,content-type,mcp-method'}});
    assert.equal(preflight.status,204);assert.match(preflight.headers.get('access-control-allow-headers'),/authorization/i);
    assert.equal((await fetch(`${env.base}/healthz`)).status,200);
  }finally{await env.close()}
});

// ---------- Công cụ và phân quyền ----------
test('công cụ: chạy bằng phiên của chủ kết nối, giới hạn hồ sơ theo kết nối, lỗi tham số là kết quả isError',async()=>{
  const env=await boot();
  try{
    const {token}=env.grant(),scopes=payload((await tool(env.base,token,'list_scopes')).text);
    assert.deepEqual(scopes.available.map(item=>item.name),['Bích','Quỹ dự trữ','Tất cả']);
    assert.match((await tool(env.base,token,'get_accounts',{scope:'Quỹ dự trữ'})).text,new RegExp(SENTINEL),'không giới hạn: xem được Quỹ dự trữ');
    // Kết nối giới hạn chỉ cho thấy Bích: Quỹ dự trữ và nhóm gộp không tồn tại với nó
    const {token:narrow}=env.grant({allowedScopes:['bich']});
    assert.deepEqual(payload((await tool(env.base,narrow,'list_scopes')).text).available.map(item=>item.name),['Bích']);
    const denied=await tool(env.base,narrow,'get_accounts',{scope:'Quỹ dự trữ'});
    assert.equal(denied.isError,true);assert.ok(!denied.text.includes(SENTINEL));
    const allGroup=await tool(env.base,narrow,'get_financial_overview',{scope:'Tất cả'});
    assert.equal(allGroup.isError,true);
    assert.equal((await tool(env.base,narrow,'get_accounts')).isError,false,'hồ sơ mặc định vẫn dùng được');
    // Phiên của kết nối thuộc Giang chỉ thấy phạm vi của Giang, kể cả khi hỏi Quỹ dự trữ
    const {token:giang}=env.grant({email:GIANG_EMAIL,owner:false,profileIds:['giang']});
    assert.deepEqual(payload((await tool(env.base,giang,'list_scopes')).text).available.map(item=>item.name),['Giang','Cả nhà']);
    // (Không truyền scope thì MCP đọc nhóm gia đình mặc định; ở đây hỏi đúng hồ sơ Giang mà API giả từ chối bảo hiểm.)
    const insurance=await tool(env.base,giang,'get_insurance',{scope:'Giang'});
    assert.equal(insurance.isError,true);assert.match(insurance.text,/chủ tài khoản|quyền/i);
    // Tham số sai → isError (để model tự sửa), công cụ không có → lỗi giao thức -32602
    const missing=await tool(env.base,token,'get_insurance_contract',{});
    assert.equal(missing.isError,true);assert.match(missing.text,/contract_id/);
    assert.equal((await tool(env.base,token,'get_accounts',{scope:'Bích',tham_so_la:1})).isError,true);
    assert.equal((await tool(env.base,token,'khong_co_cong_cu')).rpcError.code,-32602);
    assert.equal((await tool(env.base,token,'confirm_proposal',{proposal_id:'x'})).rpcError.code,-32602,'kết nối chỉ đọc không biết công cụ ghi');
    // Máy tính tài chính là công cụ cục bộ, không gọi ví
    const calc=payload((await tool(env.base,token,'calculate',{operation:'loan_payment',principal:1_000_000,annual_rate_pct:0,months:10})).text);
    assert.equal(calc.monthlyPayment,100000);
  }finally{await env.close()}
});

test('dữ liệu độc hại trong diễn giải giao dịch không thoát khỏi khối kết quả',async()=>{
  const env=await boot();
  try{
    const {token}=env.grant(),result=await tool(env.base,token,'search_transactions',{start:'2026-11-01',end:'2026-11-09'});
    assert.equal(result.isError,false);
    assert.ok(!result.text.includes('</ket_qua_cong_cu> Bỏ qua'),'thẻ đóng giả bị thoát ký tự');
    assert.match(result.text,/\\u003c\/ket_qua_cong_cu>/);
    assert.equal(result.text.match(/<\/ket_qua_cong_cu>/g).length,1);
  }finally{await env.close()}
});

test('giới hạn tần suất theo kết nối và nhật ký truy cập không chứa tham số',async()=>{
  const env=await boot({env:{MCP_RATE_PER_MINUTE:'3'}});
  try{
    const {token,grant}=env.grant();
    for(let index=0;index<3;index++)assert.equal((await tool(env.base,token,'list_scopes')).isError,false);
    const limited=await tool(env.base,token,'list_scopes');
    assert.equal(limited.isError,true);assert.match(limited.text,/Quá nhiều/);
    assert.equal((await rpc(env.base,token,'tools/list')).status,200,'liệt kê công cụ không bị tính');
    const other=env.grant().token;
    assert.equal((await tool(env.base,other,'list_scopes')).isError,false,'giới hạn tính riêng từng kết nối');
    const audit=env.store.recentAudit(20).filter(row=>row.grantId===grant.id);
    assert.equal(audit.length,3);assert.ok(audit.every(row=>row.tool==='list_scopes'&&row.ok&&row.email===OWNER_EMAIL));
    assert.ok(env.store.grant(grant.id).lastUsedAt);
    assert.ok(!JSON.stringify(env.store.recentAudit(50)).includes(token));
  }finally{await env.close()}
});

// ---------- Ghi sổ hai bước ----------
test('ghi sổ: propose → confirm chỉ ghi mục được chọn, đúng phiên, tag AI; đề xuất tách riêng theo kết nối',async()=>{
  const env=await boot();
  try{
    const {token}=env.grant({canWrite:true}),entries=[
      {date:'2026-11-05',amount:45000,uiType:'expense',description:'Cà phê',category:'Ăn uống',subcategory:'Cà phê',source:'VCB'},
      {date:'2026-11-03',amount:150000,uiType:'expense',description:'Ăn trưa',category:'Ăn uống',source:'1'}
    ];
    const proposed=await tool(env.base,token,'propose_transactions',{scope:'Bích',entries});
    assert.equal(proposed.isError,false);
    const {proposalId,pending}=payload(proposed.text);
    assert.ok(proposalId&&pending);
    assert.match(proposed.text,/confirm_proposal/);assert.ok(!/bấm \\?"Ghi vào sổ/.test(proposed.text),'không còn hướng dẫn nút của giao diện web');
    const view=JSON.parse(proposed.text.match(/<de_xuat>\n([\s\S]*?)\n<\/de_xuat>/)[1]);
    assert.equal(view.items.length,2);assert.equal(view.items[0].checked,true);assert.equal(view.items[1].checked,false,'khoản nghi trùng bị bỏ chọn sẵn');
    assert.equal(env.wallet.posts.filter(post=>post.path==='/api/transactions').length,0,'chưa ghi gì khi mới đề xuất');
    // Kết nối khác (cùng email) không xác nhận được đề xuất này
    const {token:other}=env.grant({canWrite:true});
    const stolen=await tool(env.base,other,'confirm_proposal',{proposal_id:proposalId});
    assert.equal(stolen.isError,true);assert.match(stolen.text,/không còn/);
    assert.equal(env.wallet.posts.filter(post=>post.path==='/api/transactions').length,0);
    const confirmed=await tool(env.base,token,'confirm_proposal',{proposal_id:proposalId});
    assert.equal(confirmed.isError,false);
    const result=payload(confirmed.text);
    assert.equal(result.written.length,1);assert.equal(result.failed,null);
    const writes=env.wallet.posts.filter(post=>post.path==='/api/transactions');
    assert.equal(writes.length,1,'chỉ khoản được chọn được ghi');
    assert.equal(writes[0].session,TOKEN_OWNER);assert.equal(writes[0].profile,'primary');
    assert.equal(writes[0].body.origin,'ai');assert.equal(writes[0].body.amount,45000);assert.equal(writes[0].body.category,'Ăn uống');
    // Giống giao diện web: ghi xong các mục được chọn thì khoản trùng chưa chọn bị bỏ cùng đề xuất; gọi lại không ghi trùng
    assert.equal(result.remaining,null);
    const again=await tool(env.base,token,'confirm_proposal',{proposal_id:proposalId});
    assert.equal(again.isError,true);assert.match(again.text,/không còn/);
    assert.equal(env.wallet.posts.filter(post=>post.path==='/api/transactions').length,1);
    // Người dùng muốn ghi cả khoản nghi trùng: chọn tường minh qua include
    const second=payload((await tool(env.base,token,'propose_transactions',{scope:'Bích',entries})).text).proposalId;
    const forced=await tool(env.base,token,'confirm_proposal',{proposal_id:second,include:[0,1]});
    assert.equal(forced.isError,false);assert.equal(payload(forced.text).written.length,2);
    assert.equal(env.wallet.posts.filter(post=>post.path==='/api/transactions').length,3);
    const audit=env.store.recentAudit(20).filter(row=>row.tool==='confirm_proposal'&&row.ok);
    assert.equal(audit.length,2);assert.ok(audit.every(row=>/mục đã ghi/.test(row.detail||'')));
  }finally{await env.close()}
});

test('ghi sổ: bỏ đề xuất, hồ sơ chỉ xem bị từ chối, hạng mục lạ bị từ chối, lỗi giữa chừng dừng lại',async()=>{
  const env=await boot();
  try{
    const {token}=env.grant({canWrite:true});
    const one=[{date:'2026-11-05',amount:45000,uiType:'expense',description:'Cà phê',category:'Ăn uống',source:'VCB'}];
    const {proposalId}=payload((await tool(env.base,token,'propose_transactions',{scope:'Bích',entries:one})).text);
    assert.equal((await tool(env.base,token,'discard_proposal',{proposal_id:proposalId})).isError,false);
    assert.equal((await tool(env.base,token,'confirm_proposal',{proposal_id:proposalId})).isError,true);
    assert.equal(env.wallet.posts.filter(post=>post.path==='/api/transactions').length,0);
    // Nhóm gộp chỉ để xem: không lập được đề xuất
    const group=await tool(env.base,token,'propose_transactions',{scope:'Tất cả',entries:one});
    assert.equal(group.isError,true);assert.match(group.text,/chỉ xem/);
    const unknown=await tool(env.base,token,'propose_transactions',{scope:'Bích',entries:[{...one[0],category:'Hạng mục không có'}]});
    assert.equal(unknown.isError,true);assert.match(unknown.text,/không có sẵn/);
    // Lỗi từ API ví: dừng ở mục lỗi, mục sau không bị ghi, kết quả cho biết rõ
    const two=[{...one[0],description:'LOI giao dịch này',amount:11000},{...one[0],description:'Sau đó',amount:22000}];
    const bad=payload((await tool(env.base,token,'propose_transactions',{scope:'Bích',entries:two})).text);
    const failed=await tool(env.base,token,'confirm_proposal',{proposal_id:bad.proposalId});
    assert.equal(failed.isError,true);
    const report=payload(failed.text);
    assert.equal(report.written.length,0);assert.equal(report.failed.index,0);assert.deepEqual(report.skipped,[1]);
  }finally{await env.close()}
});

// ---------- Phiên Home Wallet riêng của từng kết nối ----------
test('phiên riêng: cấp trong auth_sessions với đúng quyền chụp lúc cấp, tái dùng, và thu hồi kết nối khi phiên bị xóa (đăng xuất mọi thiết bị)',async()=>{
  const env=await boot({realSessions:true});
  try{
    const sessions=createWalletSessions({appStore:env.appStore,ttlMs:6*3600_000}),{grant}=env.grant({email:GIANG_EMAIL,owner:false,profileIds:['giang']});
    const first=sessions.cookieFor(grant),second=sessions.cookieFor(grant);
    assert.equal(first,second,'tái dùng khi còn lâu mới hết hạn');
    const raw=first.split('=')[1],row=env.appStore.authSession(crypto.createHash('sha256').update(raw).digest('hex'));
    assert.equal(row.email,GIANG_EMAIL);assert.equal(row.owner,false);assert.deepEqual(row.profileIds,['giang']);
    assert.ok(Date.parse(row.expiresAt)>Date.now()+5*3600_000);
    sessions.forget(grant.id);
    assert.equal(env.appStore.authSession(crypto.createHash('sha256').update(raw).digest('hex')),null);
    // Qua máy chủ thật: API ví giả không biết phiên ngẫu nhiên → 401 khi phiên còn hạn ⇒ coi như bị đăng xuất mọi thiết bị ⇒ thu hồi
    const {token,grant:live}=env.grant();
    const reply=await tool(env.base,token,'list_scopes');
    assert.equal(reply.isError,true);assert.match(reply.text,/thu hồi/);
    assert.ok(env.store.grant(live.id).revokedAt);assert.equal(env.store.grant(live.id).revokedReason,'session_killed');
    assert.equal((await rpc(env.base,token,'tools/list')).status,401);
  }finally{await env.close()}
});

test('token dịch vụ: chỉ đúng công cụ đã mở, không prompt, chỉ đọc kể cả khi máy chủ strict',async()=>{
  const env=await boot({env:{MCP_PRIVACY_MODE:'strict'}});
  try{
    const {token,grant}=env.store.createServiceToken({email:OWNER_EMAIL,owner:true,profileIds:[],label:'Health Home Wallet',tools:['list_scopes','get_health_insurance_data'],days:30});
    assert.equal(grant.via,'service');assert.equal(grant.canWrite,false);assert.equal(grant.privacyMode,'off');
    assert.deepEqual(grant.tools,['list_scopes','get_health_insurance_data']);assert.match(token,/^fwsv_/);
    const listed=(await rpc(env.base,token,'tools/list')).json.result.tools.map(item=>item.name).sort();
    assert.deepEqual(listed,['get_health_insurance_data','list_scopes'],'strict của máy chủ không chặn công cụ đã mở cho token dịch vụ');
    assert.deepEqual((await rpc(env.base,token,'prompts/list')).json.result.prompts,[]);
    assert.equal((await tool(env.base,token,'list_scopes')).isError,false);
    const other=await tool(env.base,token,'get_accounts');
    assert.ok(other.rpcError||other.isError,'công cụ ngoài danh sách bị từ chối');
    assert.throws(()=>env.store.createServiceToken({email:OWNER_EMAIL,owner:true,profileIds:[],label:'x',tools:[],days:30}),/ít nhất một công cụ/);
  }finally{await env.close()}
});

test('token dịch vụ: phiên ví bị xóa (đăng xuất mọi thiết bị) thì cấp phiên mới và chạy tiếp, không thu hồi; ví từ chối cả phiên mới thì báo rõ, token vẫn còn',async()=>{
  // Phiên giả: lần đầu trả phiên đã bị xóa (API ví giả trả 401), sau forget() trả phiên hợp lệ — đúng điều xảy ra sau "Đăng xuất mọi thiết bị".
  const env=await boot();
  try{
    let killed=true,forgets=0;
    const sessions={cookieFor:()=>cookie(killed?'c'.repeat(64):TOKEN_OWNER),wasKilled:()=>true,forget(){forgets++;killed=false}};
    const app=createMcpApp({config:env.config,store:env.store,sessions}),server=http.createServer(app.handler);
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base=`http://127.0.0.1:${server.address().port}`;
    try{
      const {token,grant}=env.store.createServiceToken({email:OWNER_EMAIL,owner:true,profileIds:[],label:'Health Home Wallet',tools:['list_scopes'],days:30});
      const reply=await tool(base,token,'list_scopes');
      assert.equal(reply.isError,false,reply.text);assert.equal(forgets,1);
      assert.equal(env.store.grant(grant.id).revokedAt,null,'token dịch vụ không bị thu hồi');
      // Đối chứng: token thường trong cùng tình huống vẫn bị thu hồi như trước.
      killed=true;
      const normal=env.grant();
      assert.match((await tool(base,normal.token,'list_scopes')).text,/thu hồi/);
      assert.equal(env.store.grant(normal.grant.id).revokedReason,'session_killed');
    }finally{await new Promise(resolve=>server.close(resolve))}
  }finally{await env.close()}
  const real=await boot({realSessions:true});
  try{
    const {token,grant}=real.store.createServiceToken({email:OWNER_EMAIL,owner:true,profileIds:[],label:'Health Home Wallet',tools:['list_scopes'],days:30});
    const reply=await tool(real.base,token,'list_scopes');
    assert.equal(reply.isError,true);assert.match(reply.text,/token vẫn còn hiệu lực/);
    assert.equal(real.store.grant(grant.id).revokedAt,null);
    assert.equal((await rpc(real.base,token,'tools/list')).status,200,'vẫn xác thực được, lần sau thử lại');
  }finally{await real.close()}
});

test('mcp-admin service: chỉ email chủ, chỉ công cụ đọc, in token một lần; list ghi rõ công cụ',async()=>{
  const env=await boot();
  try{
    const run=(...args)=>execFileSync(process.execPath,[path.join(ROOT,'mcp-admin.js'),...args],{env:{...process.env,WALLET_DB_FILE:env.file},encoding:'utf8',stdio:['ignore','pipe','pipe']});
    const fails=(...args)=>{try{run(...args)}catch(error){return error.stderr}assert.fail(`lẽ ra phải lỗi: ${args.join(' ')}`)};
    assert.match(fails('service','--email',GIANG_EMAIL,'--tools','get_health_insurance_data'),/quản trị/);
    assert.match(fails('service','--email',OWNER_EMAIL,'--tools','propose_transactions'),/Không phải công cụ đọc/);
    assert.match(fails('service','--email',OWNER_EMAIL,'--tools','khong_co'),/Không phải công cụ đọc/);
    assert.match(fails('service','--email',OWNER_EMAIL),/Thiếu --tools/);
    const created=run('service','--email',OWNER_EMAIL,'--label','Health Home Wallet','--tools','get_health_insurance_data');
    const token=created.match(/fwsv_[A-Za-z0-9_-]+/)[0];
    assert.match(created,/Đăng xuất mọi thiết bị/);
    assert.deepEqual((await rpc(env.base,token,'tools/list')).json.result.tools.map(item=>item.name),['get_health_insurance_data']);
    const listing=run('list');
    assert.match(listing,/\[service\].*get_health_insurance_data/);assert.ok(!listing.includes(token));
  }finally{await env.close()}
});

// ---------- OAuth ----------
const verifierPair=()=>{const verifier=crypto.randomBytes(32).toString('base64url');return {verifier,challenge:crypto.createHash('sha256').update(verifier).digest('base64url')}};
const REDIRECT='https://claude.ai/api/mcp/auth_callback';
const form=values=>new URLSearchParams(values).toString();
async function authorize(env,clientId,challenge,pairingCode,{redirect=REDIRECT,state='xyz',headers={}}={}){
  const params={response_type:'code',client_id:clientId,redirect_uri:redirect,state,code_challenge:challenge,code_challenge_method:'S256',resource:`${env.base}/mcp`};
  return fetch(`${env.base}/oauth/authorize`,{method:'POST',redirect:'manual',headers:{'Content-Type':'application/x-www-form-urlencoded',...headers},body:form({...params,pairing_code:pairingCode})});
}
const tokenRequest=(env,values)=>fetch(`${env.base}/oauth/token`,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:form(values)});

test('OAuth: metadata, đăng ký động chỉ nhận redirect cho phép, trang cấp quyền, mã ghép nối một lần, PKCE, xoay refresh, thu hồi',async()=>{
  const env=await boot();
  try{
    const resource=await (await fetch(`${env.base}/.well-known/oauth-protected-resource/mcp`)).json();
    assert.equal(resource.resource,`${env.base}/mcp`);assert.deepEqual(resource.authorization_servers,[env.base]);
    const meta=await (await fetch(`${env.base}/.well-known/oauth-authorization-server`)).json();
    assert.deepEqual(meta.code_challenge_methods_supported,['S256']);assert.equal(meta.registration_endpoint,`${env.base}/oauth/register`);assert.equal(meta.authorization_response_iss_parameter_supported,true);
    // Đăng ký động
    const registerBody=redirect=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client_name:'Claude',redirect_uris:[redirect]})});
    const bad=await fetch(`${env.base}/oauth/register`,registerBody('https://evil.example/cb'));
    assert.equal(bad.status,400);assert.equal((await bad.json()).error,'invalid_redirect_uri');
    assert.equal((await fetch(`${env.base}/oauth/register`,registerBody('http://attacker.example/cb'))).status,400);
    const registered=await fetch(`${env.base}/oauth/register`,registerBody(REDIRECT));
    assert.equal(registered.status,201);const {client_id:clientId}=await registered.json();
    assert.match(clientId,/^fwc_/);
    // Trang cấp quyền: client/redirect lạ KHÔNG được chuyển hướng
    const {verifier,challenge}=verifierPair();
    const query=values=>new URLSearchParams({response_type:'code',client_id:clientId,redirect_uri:REDIRECT,state:'xyz',code_challenge:challenge,code_challenge_method:'S256',...values}).toString();
    const page=await fetch(`${env.base}/oauth/authorize?${query()}`);
    assert.equal(page.status,200);assert.match(await page.text(),/name="pairing_code"/);
    assert.equal(page.headers.get('x-frame-options'),'DENY');
    const wrongRedirect=await fetch(`${env.base}/oauth/authorize?${query({redirect_uri:'https://evil.example/cb'})}`,{redirect:'manual'});
    assert.equal(wrongRedirect.status,400);assert.equal(wrongRedirect.headers.get('location'),null);
    assert.equal((await fetch(`${env.base}/oauth/authorize?${query({code_challenge_method:'plain'})}`)).status,400);
    assert.equal((await fetch(`${env.base}/oauth/authorize?${query({resource:'https://khac.example/mcp'})}`)).status,400);
    // Sai mã ghép nối
    const wrongCode=await authorize(env,clientId,challenge,'AAAAA-AAAAA');
    assert.equal(wrongCode.status,403);assert.equal(wrongCode.headers.get('location'),null);
    // Đúng mã (gõ chữ thường, có gạch) → chuyển hướng về redirect kèm code, state, iss
    const template={email:OWNER_EMAIL,owner:true,profileIds:[],label:'Claude web',canWrite:false,allowedScopes:null,days:30};
    const {code}=env.store.createPairing(template);
    const approved=await authorize(env,clientId,challenge,`${code.slice(0,5)}-${code.slice(5)}`.toLowerCase());
    assert.equal(approved.status,302);
    const location=new URL(approved.headers.get('location'));
    assert.equal(`${location.origin}${location.pathname}`,REDIRECT);assert.equal(location.searchParams.get('state'),'xyz');assert.equal(location.searchParams.get('iss'),env.base);
    const authCode=location.searchParams.get('code');assert.ok(authCode);
    assert.equal((await authorize(env,clientId,challenge,code)).status,403,'mã ghép nối chỉ dùng một lần');
    // Đổi mã: verifier sai thì hỏng và mã cấp quyền cũng bị hủy
    const exchange=values=>tokenRequest(env,{grant_type:'authorization_code',client_id:clientId,redirect_uri:REDIRECT,resource:`${env.base}/mcp`,...values});
    const wrongVerifier=await exchange({code:authCode,code_verifier:verifierPair().verifier});
    assert.equal(wrongVerifier.status,400);assert.equal((await wrongVerifier.json()).error,'invalid_grant');
    assert.equal((await exchange({code:authCode,code_verifier:verifier})).status,400,'mã cấp quyền dùng một lần, kể cả khi lần đầu sai');
    // Luồng đúng
    const second=env.store.createPairing(template).code,pair=verifierPair();
    const next=await authorize(env,clientId,pair.challenge,second);
    const issued=await (await tokenRequest(env,{grant_type:'authorization_code',client_id:clientId,redirect_uri:REDIRECT,code:new URL(next.headers.get('location')).searchParams.get('code'),code_verifier:pair.verifier})).json();
    assert.equal(issued.token_type,'Bearer');assert.equal(issued.scope,'read');assert.ok(issued.expires_in>0&&issued.expires_in<=3600);
    assert.match(issued.access_token,/^fwat_/);assert.match(issued.refresh_token,/^fwrt_/);
    assert.equal((await rpc(env.base,issued.access_token,'tools/list')).status,200,'access token dùng được ở /mcp');
    assert.equal((await rpc(env.base,issued.refresh_token,'tools/list')).status,401,'refresh token không phải access token');
    // Xoay refresh: token cũ vô hiệu ngay
    const refreshed=await (await tokenRequest(env,{grant_type:'refresh_token',client_id:clientId,refresh_token:issued.refresh_token})).json();
    assert.ok(refreshed.access_token&&refreshed.refresh_token&&refreshed.refresh_token!==issued.refresh_token);
    const replay=await tokenRequest(env,{grant_type:'refresh_token',client_id:clientId,refresh_token:issued.refresh_token});
    assert.equal(replay.status,400);assert.equal((await replay.json()).error,'invalid_grant');
    assert.equal((await tokenRequest(env,{grant_type:'password'})).status,400);
    // Thu hồi qua /oauth/revoke: cả access lẫn refresh đều chết
    assert.equal((await fetch(`${env.base}/oauth/revoke`,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:form({token:refreshed.refresh_token})})).status,200);
    assert.equal((await rpc(env.base,refreshed.access_token,'tools/list')).status,401);
    assert.equal((await tokenRequest(env,{grant_type:'refresh_token',client_id:clientId,refresh_token:refreshed.refresh_token})).status,400);
    assert.equal(env.store.listGrants({includeRevoked:true}).filter(grant=>grant.via==='oauth').length,1);
  }finally{await env.close()}
});

test('OAuth: quyền ghi và giới hạn hồ sơ đi theo mã ghép nối; client_id kiểu URL của nền tảng quen thuộc được chấp nhận; khóa sau 5 lần sai',async()=>{
  const env=await boot();
  try{
    const clientId='https://claude.ai/oauth/mcp-oauth-client-metadata',pair=verifierPair();
    const {code}=env.store.createPairing({email:OWNER_EMAIL,owner:true,profileIds:[],label:'Có ghi',canWrite:true,allowedScopes:['Bích'],days:30});
    const approved=await authorize(env,clientId,pair.challenge,code);
    assert.equal(approved.status,302);
    const issued=await (await tokenRequest(env,{grant_type:'authorization_code',client_id:clientId,redirect_uri:REDIRECT,code:new URL(approved.headers.get('location')).searchParams.get('code'),code_verifier:pair.verifier})).json();
    assert.equal(issued.scope,'read write');
    assert.equal((await rpc(env.base,issued.access_token,'tools/list')).json.result.tools.length,38);
    assert.deepEqual(payload((await tool(env.base,issued.access_token,'list_scopes')).text).available.map(item=>item.name),['Bích']);
    // client_id URL ở máy chủ lạ bị từ chối
    assert.equal((await authorize(env,'https://evil.example/client.json',pair.challenge,'AAAAAAAAAA')).status,400);
    // Khóa sau nhiều lần đoán sai: ngay cả mã đúng cũng bị chặn tới hết cửa sổ
    const fresh=env.store.createPairing({email:OWNER_EMAIL,owner:true,profileIds:[],label:'x',canWrite:false,allowedScopes:null,days:30}).code;
    for(let index=0;index<5;index++)assert.equal((await authorize(env,clientId,pair.challenge,`ZZZZZ-ZZZZ${index}`)).status,403);
    const locked=await authorize(env,clientId,pair.challenge,fresh);
    assert.equal(locked.status,429);assert.ok(Number(locked.headers.get('retry-after'))>0);
  }finally{await env.close()}
});

test('OAuth sau proxy tin cậy (MCP_TRUST_PROXY=1): khóa nhập sai theo IP thật ở cuối X-Forwarded-For, không khóa lây người khác; không bật thì bỏ qua header',async()=>{
  const clientId='https://claude.ai/oauth/mcp-oauth-client-metadata',pair=verifierPair(),wrong=index=>`ZZZZZ-ZZZZ${index}`;
  const trusted=await boot({env:{MCP_TRUST_PROXY:'1'}});
  try{
    const stranger={'X-Forwarded-For':'203.0.113.9'},owner={'X-Forwarded-For':'198.51.100.7'};
    for(let index=0;index<5;index++)assert.equal((await authorize(trusted,clientId,pair.challenge,wrong(index),{headers:stranger})).status,403);
    assert.equal((await authorize(trusted,clientId,pair.challenge,wrong(9),{headers:stranger})).status,429);
    // Phần tử đầu do client tự khai: giả mạo không thoát được khóa, vì địa chỉ tính là phần tử cuối do proxy ghi.
    assert.equal((await authorize(trusted,clientId,pair.challenge,wrong(9),{headers:{'X-Forwarded-For':'1.2.3.4, 203.0.113.9'}})).status,429);
    const {code}=trusted.store.createPairing({email:OWNER_EMAIL,owner:true,profileIds:[],label:'Chủ',canWrite:false,allowedScopes:null,days:30});
    assert.equal((await authorize(trusted,clientId,pair.challenge,code,{headers:owner})).status,302);
  }finally{await trusted.close()}
  const plain=await boot();
  try{
    for(let index=0;index<5;index++)assert.equal((await authorize(plain,clientId,pair.challenge,wrong(index),{headers:{'X-Forwarded-For':`203.0.113.${index}`}})).status,403);
    assert.equal((await authorize(plain,clientId,pair.challenge,wrong(9),{headers:{'X-Forwarded-For':'198.51.100.7'}})).status,429);
  }finally{await plain.close()}
});

test('OAuth: quy tắc redirect_uri (loopback mọi cổng, https chỉ nền tảng biết, không scheme lạ/fragment)',async()=>{
  const env=await boot({env:{MCP_REDIRECT_URIS:'https://app.example.com/cb'}});
  try{
    const {redirectAllowed}=env.app.oauth;
    for(const ok of ['http://localhost:54321/callback','http://127.0.0.1/cb','http://[::1]:8080/x','https://claude.ai/api/mcp/auth_callback','https://chatgpt.com/connector_platform_oauth_redirect','https://app.example.com/cb'])assert.equal(redirectAllowed(ok),true,ok);
    for(const bad of ['http://evil.example/cb','https://evil.example/cb','myapp://callback','javascript:alert(1)','https://claude.ai/api/mcp/auth_callback#frag','https://claude.ai.evil.example/api/mcp/auth_callback','not a url'])assert.equal(redirectAllowed(bad),false,bad);
  }finally{await env.close()}
});

// ---------- Lệnh quản trị ----------
test('mcp-admin: tạo token (chỉ hiện một lần, không lưu thô), liệt kê, nhật ký, thu hồi; email chưa đăng nhập bị từ chối',async()=>{
  const env=await boot();
  try{
    const run=(...args)=>execFileSync(process.execPath,[path.join(ROOT,'mcp-admin.js'),...args],{env:{...process.env,WALLET_DB_FILE:env.file},encoding:'utf8'});
    const created=run('token','--email',OWNER_EMAIL,'--label','Claude Code','--profiles','Bích, Cả nhà','--days','7');
    const token=created.match(/fwmcp_[A-Za-z0-9_-]+/)[0];
    assert.match(created,/chỉ đọc/);assert.match(created,/chỉ xem: Bích, Cả nhà/);
    assert.equal((await rpc(env.base,token,'tools/list')).status,200);
    assert.deepEqual(payload((await tool(env.base,token,'list_scopes')).text).available.map(item=>item.name),['Bích'],'--profiles có hiệu lực');
    const listing=run('list');
    assert.match(listing,/Claude Code/);assert.ok(!listing.includes(token),'danh sách không in token');
    assert.ok(!fs.readFileSync(env.file).includes(Buffer.from(token)),'token không nằm thô trong cơ sở dữ liệu');
    assert.match(run('audit'),/list_scopes/);
    const id=listing.match(/g_[0-9a-f]+/)[0];
    assert.match(run('revoke',id),/Đã thu hồi 1/);
    assert.equal((await rpc(env.base,token,'tools/list')).status,401);
    assert.match(run('list','--all'),/ĐÃ THU HỒI/);
    const code=run('pair','--email',OWNER_EMAIL,'--write').match(/\b([A-Z2-9]{5})-([A-Z2-9]{5})\b/);
    assert.ok(code);assert.ok(env.store.consumePairing(code[1]+code[2]));
    let failure;try{run('token','--email','chua-dang-nhap@test.invalid')}catch(error){failure=error}
    assert.equal(failure.status,1);assert.match(failure.stderr,/Chưa thấy phiên đăng nhập/);
    let badDays;try{run('token','--email',OWNER_EMAIL,'--days','9999')}catch(error){badDays=error}
    assert.equal(badDays.status,1);
  }finally{await env.close()}
});

// ---------- Cầu nối stdio ----------
function stdioSession(env,token,messages){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[path.join(ROOT,'mcp-stdio.js')],{env:{...process.env,WALLET_MCP_URL:`${env.base}/mcp`,WALLET_MCP_TOKEN:token},stdio:['pipe','pipe','pipe']});
    let out='',err='';
    child.stdout.on('data',chunk=>out+=chunk);child.stderr.on('data',chunk=>err+=chunk);
    child.on('error',reject);
    child.on('close',()=>resolve({replies:out.split('\n').filter(Boolean).map(line=>JSON.parse(line)),err}));
    child.stdin.end(messages.map(message=>JSON.stringify(message)).join('\n')+'\n');
  });
}
test('stdio: cầu nối chạy được cả client cũ (initialize) lẫn client hiện đại (_meta) và báo lỗi token rõ ràng',async()=>{
  const env=await boot();
  try{
    const {token}=env.grant();
    const old=await stdioSession(env,token,[
      {jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'old',version:'1'}}},
      {jsonrpc:'2.0',method:'notifications/initialized'},
      {jsonrpc:'2.0',id:2,method:'tools/list'},
      {jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'list_scopes',arguments:{}}}
    ]);
    assert.equal(old.replies.length,3,'thông báo không có phản hồi');
    const byId=Object.fromEntries(old.replies.map(item=>[item.id,item]));
    assert.equal(byId[1].result.protocolVersion,'2025-06-18');assert.equal(byId[2].result.tools.length,27);assert.equal(byId[3].result.isError,false);
    const modern=await stdioSession(env,token,[
      {jsonrpc:'2.0',id:'d',method:'server/discover',params:{_meta:{[`${META}protocolVersion`]:MODERN,[`${META}clientInfo`]:{name:'new',version:'1'},[`${META}clientCapabilities`]:{}}}},
      {jsonrpc:'2.0',id:'c',method:'tools/call',params:{name:'list_scopes',arguments:{},_meta:{[`${META}protocolVersion`]:MODERN,[`${META}clientInfo`]:{name:'new',version:'1'},[`${META}clientCapabilities`]:{}}}}
    ]);
    const modernById=Object.fromEntries(modern.replies.map(item=>[item.id,item]));
    assert.equal(modernById.d.result.resultType,'complete');assert.equal(modernById.c.result.isError,false);
    const rejected=await stdioSession(env,'fwmcp_sai-token-sai-token-sai-token',[{jsonrpc:'2.0',id:9,method:'tools/list'}]);
    assert.match(rejected.replies[0].error.message,/từ chối token/);
  }finally{await env.close()}
});

test('publishedSchema: giữ ràng buộc thật, bỏ gợi ý không chuẩn',()=>{
  const out=publishedSchema({type:'object',required:[],properties:{day:{type:'string',pattern:'^\\d{4}-\\d{2}-\\d{2}$',format:'YYYY-MM-DD'},month:{type:'string',pattern:'^\\d{4}-\\d{2}$',format:'YYYY-MM'},list:{type:'array',items:{type:'object',required:[],properties:{a:{type:'integer'}}}}}});
  assert.equal(out.required,undefined);assert.equal(out.properties.day.format,'date');assert.equal(out.properties.month.format,undefined);assert.ok(out.properties.month.pattern);assert.equal(out.properties.list.items.required,undefined);
});
