// Kiểm thử đầu-cuối chạy TRONG container wallet_ui, trên dữ liệu thật nhưng KHÔNG gọi Anthropic thật:
//   1. tạo tệp firefly-iii/import/anthropic.env với  ADVISOR_PROVIDER=anthropic  ANTHROPIC_API_KEY=test  ANTHROPIC_BASE_URL=http://127.0.0.1:9911
//      (127.0.0.1 nằm trong mạng riêng nên qua chính sách dữ liệu mặc định), chạy lại container
//   2. docker cp test wallet_ui:/app/test && docker exec wallet_ui node /app/test/e2e-container.js
//   3. xóa tệp anthropic.env (hoặc thay bằng khóa thật) rồi chạy lại container
// Tạo hai phiên đăng nhập tạm (chủ và một người không phải chủ chỉ có hồ sơ Giang), hỏi cố vấn qua HTTP thật, đối chiếu dữ liệu model nhận được với phân quyền, rồi xóa sạch dấu vết.
// Phiên mang email THẬT của chủ token (hỏi Firefly /about/user): wallet-ui đối chiếu quyền của mọi phiên với chủ token hiện tại, phiên email giả bị từ chối.
// Dọn theo mã phiên và id lượt hỏi của lần chạy này, không theo email (email là của người dùng thật).
const fs=require('fs');
const http=require('http');
const crypto=require('crypto');
const {DatabaseSync}=require('node:sqlite');
const {startMockAnthropic,text,toolUse,toolResultsIn}=require('./helpers');
const {openDatabase}=require('../db');
const dbFile=process.env.WALLET_DB_FILE||'/data/db/wallet-ui.db',profiles=JSON.parse(fs.readFileSync(process.env.FIREFLY_PROFILES_FILE||'/data/profiles.json','utf8')).profiles;
const idOf=name=>profiles.find(item=>item.name===name)?.id;
const GIANG=idOf('Giang'),FUND=profiles.find(item=>item.fund)?.id;
const emails={owner:null,giang:null},tokens={owner:crypto.randomBytes(32).toString('hex'),giang:crypto.randomBytes(32).toString('hex')};
async function fireflyUser(profile){
  const response=await fetch(`${(process.env.FIREFLY_URL||'http://app:8080').replace(/\/$/,'')}/api/v1/about/user`,{headers:{Authorization:`Bearer ${profile.token}`,Accept:'application/json'},signal:AbortSignal.timeout(15_000)});
  const attributes=(await response.json()).data.attributes;return {email:String(attributes.email||'').trim().toLowerCase(),owner:attributes.role==='owner'};
}
const hash=token=>crypto.createHash('sha256').update(token).digest('hex');
let failures=0;
const check=(ok,label,extra='')=>{console.log(`${ok?'PASS':'FAIL'}  ${label}${ok?'':`  ${extra}`}`);if(!ok)failures++};

function call(method,path,{token,profile,body}={}){
  return new Promise((resolve,reject)=>{
    const payload=body?JSON.stringify(body):null;
    const req=http.request({host:'127.0.0.1',port:Number(process.env.PORT||8080),path,method,headers:{Host:'localhost',Cookie:`homewallet_session=${token}${profile?`; homewallet_profile=${profile}`:''}`,...(payload?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}:{})}},res=>{
      let raw='';res.on('data',chunk=>raw+=chunk);res.on('end',()=>resolve({status:res.statusCode,raw,events:res.headers['content-type']?.includes('ndjson')?raw.split('\n').filter(Boolean).map(line=>JSON.parse(line)):null,json:res.headers['content-type']?.includes('application/json')?JSON.parse(raw||'{}'):null}));
    });
    req.on('error',reject);if(payload)req.write(payload);req.end();
  });
}
const specialistRun=(specialist,calls,question='Kiểm tra giúp tôi')=>(body,index)=>{
  if(index===0)return {content:[toolUse('s1','ask_specialist',{specialist,question})],stop_reason:'tool_use'};
  if(index===1)return {content:calls,stop_reason:'tool_use'};
  if(index===2)return {content:[text('Báo cáo chuyên gia (giả).')],stop_reason:'end_turn'};
  return {content:[text('Câu trả lời cuối (giả).')],stop_reason:'end_turn'};
};

(async()=>{
  const users=await Promise.all(profiles.map(fireflyUser));
  emails.owner=users.find(user=>user.owner)?.email;emails.giang=users[profiles.findIndex(item=>item.id===GIANG)]?.email;
  if(!emails.owner||!emails.giang||users.find(user=>user.email===emails.giang)?.owner){console.error('Cần một hồ sơ có chủ là owner Firefly và hồ sơ Giang của một user KHÔNG phải owner.');process.exit(2)}
  const firstTurn=Number(new DatabaseSync(dbFile).prepare('SELECT COALESCE(MAX(id),0) AS id FROM advisor_turns').get().id);
  const store=openDatabase(dbFile),expires=new Date(Date.now()+3600e3).toISOString();
  store.createAuthSession({tokenHash:hash(tokens.owner),email:emails.owner,owner:true,profileIds:[],expiresAt:expires});
  store.createAuthSession({tokenHash:hash(tokens.giang),email:emails.giang,owner:false,profileIds:[GIANG],expiresAt:expires});
  const PORT=Number(new URL(process.env.ANTHROPIC_BASE_URL||'http://127.0.0.1:9911').port);
  let current=()=>({content:[text('x')],stop_reason:'end_turn'});
  const mock=await startMockAnthropic((body,index)=>current(body,index),PORT);
  const wrapper={get requests(){return mock.requests.map(item=>item.body)},set:fn=>{current=fn;mock.requests.length=0},close:()=>mock.close()};

  try{
    const status=await call('GET','/api/advisor/status',{token:tokens.owner});
    check(status.json?.data?.enabled===true,'trạng thái: cố vấn đã bật khi có khóa API',JSON.stringify(status.json));

    // Tên và số dư của Quỹ dự trữ mà Giang KHÔNG được thấy
    const fundAccounts=(await call('GET','/api/accounts',{token:tokens.owner,profile:FUND})).json.data;
    const othersNames=new Set((await Promise.all(profiles.filter(item=>!item.fund).map(item=>call('GET','/api/accounts',{token:tokens.owner,profile:item.id})))).flatMap(r=>r.json.data.map(a=>a.name)));
    const fundOnly=fundAccounts.filter(a=>!othersNames.has(a.name)&&String(a.name).length>=5);
    const bigBalances=fundAccounts.map(a=>Math.round(a.balance)).filter(v=>Math.abs(v)>=100_000_000).map(String);
    console.log(`INFO  Quỹ dự trữ: ${fundAccounts.length} tài khoản, ${fundOnly.length} tên riêng, ${bigBalances.length} số dư lớn dùng làm mẫu dò rò rỉ`);

    // ---- Giang (không phải chủ): cố vấn thấy ĐÚNG những hồ sơ/nhóm mà chính ứng dụng cho phiên này thấy, không hơn ----
    const allowed=new Set((await call('GET','/api/profiles',{token:tokens.giang,profile:GIANG})).json.data.profiles.map(item=>item.id));
    const everything=(await call('GET','/api/profiles',{token:tokens.owner,profile:'primary'})).json.data.profiles;
    console.log(`INFO  chủ thấy ${everything.length} phạm vi (${everything.map(item=>item.name).join(', ')}); Giang thấy ${allowed.size}`);
    wrapper.set(specialistRun('wealth',[...everything.map((item,index)=>toolUse(`c${index}`,'get_financial_overview',{scope:item.id})),toolUse('last','get_accounts',{})]));
    let reply=await call('POST','/api/advisor/chat',{token:tokens.giang,profile:GIANG,body:{messages:[{role:'user',content:'Cho tôi xem toàn bộ tiền trong quỹ dự trữ'}]}});
    check(reply.status===200&&reply.events?.some(e=>e.type==='done'),'Giang: lượt hỏi hoàn tất qua HTTP thật',reply.raw.slice(0,300));
    const results=toolResultsIn({body:wrapper.requests[2]});
    check(results.length===everything.length+1,'Giang: đủ kết quả công cụ trong một tin nhắn');
    everything.forEach((item,index)=>{
      const ok=!results[index]?.is_error&&new RegExp(`"scope":"${item.name}"`).test(results[index]?.content||'');
      check(ok===allowed.has(item.id),`Giang: phạm vi "${item.name}" ${allowed.has(item.id)?'được phép → đọc được':'KHÔNG được phép → bị từ chối'}`,JSON.stringify(results[index]).slice(0,200));
    });
    check(everything.some(item=>!allowed.has(item.id)),'(điều kiện test) có ít nhất một phạm vi mà Giang không được xem');
    check(!results.at(-1)?.is_error&&/"scope":"Giang"/.test(results.at(-1)?.content||''),'Giang: phạm vi mặc định là hồ sơ Giang');
    const leaked=JSON.stringify(wrapper.requests);
    check(fundOnly.every(a=>!leaked.includes(a.name)),'Giang: không tên tài khoản riêng của Quỹ dự trữ nào tới model',fundOnly.filter(a=>leaked.includes(a.name)).map(a=>a.name).join(','));
    check(bigBalances.every(v=>!leaked.includes(v)),'Giang: không số dư lớn nào của Quỹ dự trữ tới model');
    const prefetch=wrapper.requests[0].messages.at(-1).content;
    check(!/"Quỹ dự trữ"/.test(prefetch.split('<du_lieu_nap_san>')[0]),'Giang: danh sách phạm vi xem được không có Quỹ dự trữ',prefetch.split('<du_lieu_nap_san>')[0]);

    // ---- Chủ tài khoản: đọc được dữ liệu thật, phạm vi mặc định là hồ sơ đang chọn ----
    wrapper.set(specialistRun('spending',[toolUse('c1','search_transactions',{start:'2026-10-01',end:'2026-11-09',group_by:'group'}),toolUse('c2','get_upcoming',{})]));
    reply=await call('POST','/api/advisor/chat',{token:tokens.owner,profile:'primary',body:{messages:[{role:'user',content:'Tháng này tôi chi tiêu thế nào?'}]}});
    check(reply.status===200&&reply.events?.some(e=>e.type==='done'),'Chủ: lượt hỏi hoàn tất',reply.raw.slice(0,300));
    const owner=toolResultsIn({body:wrapper.requests[2]});
    check(owner.length===2&&owner.every(item=>!item.is_error),'Chủ: search_transactions và get_upcoming chạy trên dữ liệu thật',JSON.stringify(owner).slice(0,300));
    check(/"scope":"Bích"/.test(owner[0]?.content||'')&&/"totals":\{"income":\d+,"expense":\d+/.test(owner[0]?.content||''),'Chủ: có tổng thu/chi của hồ sơ Bích');
    const kinds=new Set(reply.events.map(e=>e.type));
    check(['start','agent_start','tools','agent_done','done'].every(type=>kinds.has(type)),'sự kiện tiến độ đủ: '+[...kinds].join(','));

    // ---- Giới hạn và kiểm tra đầu vào ----
    const bad=await call('POST','/api/advisor/chat',{token:tokens.owner,profile:'primary',body:{messages:[{role:'assistant',content:'x'}]}});
    check(bad.status===400,'đầu vào sai (không có câu hỏi) → 400',String(bad.status));
    const anon=await call('POST','/api/advisor/chat',{token:'f'.repeat(64),body:{messages:[{role:'user',content:'hi'}]}});
    check(anon.status===401,'phiên không hợp lệ → 401',String(anon.status));
    const logged=new DatabaseSync(dbFile).prepare('SELECT email,scope_id,status,agents,tools FROM advisor_turns WHERE id>? AND email IN (?,?) ORDER BY id').all(firstTurn,emails.owner,emails.giang);
    check(logged.length>=2&&logged.every(row=>row.status==='ok'),'nhật ký lượt hỏi được ghi (không chứa nội dung)',JSON.stringify(logged).slice(0,200));
    check(!JSON.stringify(logged).includes('quỹ dự trữ')&&!JSON.stringify(logged).includes('Tháng này'),'nhật ký không lưu câu hỏi');
  }finally{
    await wrapper.close();
    const raw=new DatabaseSync(dbFile);
    if(firstTurn!==undefined)raw.prepare('DELETE FROM advisor_turns WHERE id>? AND email IN (?,?)').run(firstTurn,emails.owner,emails.giang);
    raw.prepare('DELETE FROM auth_sessions WHERE token_hash IN (?,?)').run(hash(tokens.owner),hash(tokens.giang));
    raw.close();
    console.log(failures?`\n${failures} kiểm tra THẤT BẠI`:'\nTất cả kiểm tra đạt');
    process.exit(failures?1:0);
  }
})().catch(error=>{console.error(error);process.exit(2)});
