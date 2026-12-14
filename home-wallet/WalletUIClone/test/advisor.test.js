// Chạy: cd WalletUIClone && npm install && node --test test/advisor.test.js
// Không gọi Anthropic thật và không đụng dữ liệu thật: dùng máy chủ Anthropic giả và API ví giả.
const test=require('node:test');
const assert=require('node:assert/strict');
const {startMockAnthropic,startFakeWallet,text,toolUse,toolResultsIn,TOKEN_OWNER,TOKEN_GIANG,SENTINEL,cookie}=require('./helpers');
const advisorLib=require('../advisor');
const {createReader,maskIdentifiers}=require('../advisor-reader');
const tools=require('../advisor-tools');

async function setup(script,env={}){
  const mock=await startMockAnthropic(script),wallet=await startFakeWallet();
  process.env.ANTHROPIC_BASE_URL=mock.url;
  const config=advisorLib.loadConfig({ADVISOR_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key',ANTHROPIC_BASE_URL:mock.url,...env});
  const advisor=advisorLib.createAdvisor({config,port:wallet.port});
  return {mock,wallet,advisor,close:async()=>{await mock.close();await wallet.close()}};
}
const ask=(advisor,{token=TOKEN_OWNER,profile,question='Tình hình tài chính của tôi thế nào?',events=[]}={})=>advisor.ask({messages:[{role:'user',content:question}],today:'2026-11-09',cookieHeader:cookie(token,profile),emit:event=>events.push(event)});
const allRequestText=mock=>JSON.stringify(mock.requests.map(request=>request.body));

test('trả lời trực tiếp: dữ liệu tổng quan được nạp sẵn, tham số gọi API đúng chuẩn',async()=>{
  const env=await setup(()=>({content:[text('Tài sản ròng của bạn là 100 triệu.')],stop_reason:'end_turn'}));
  try{
    const events=[],result=await ask(env.advisor,{events});
    assert.equal(result.text,'Tài sản ròng của bạn là 100 triệu.');
    assert.equal(env.mock.requests.length,1,'câu đơn giản chỉ cần một lần gọi model');
    const {body,headers}=env.mock.requests[0];
    assert.equal(body.model,'claude-opus-5-5');
    assert.deepEqual(body.output_config,{effort:'medium'});
    assert.equal(body.fallbacks,'default');
    assert.match(headers['anthropic-beta'],/server-side-fallback-2026-07-01/);
    assert.deepEqual(body.cache_control,{type:'ephemeral'});
    assert.equal(body.thinking,undefined,'Opus 5.5 luôn bật thinking: không gửi tham số thinking');
    assert.equal(body.temperature,undefined);
    assert.deepEqual(body.tools.map(tool=>tool.name).sort(),['ask_specialist','calculate','get_financial_overview','list_scopes']);
    const last=body.messages[body.messages.length-1].content;
    assert.match(last,/<boi_canh>[\s\S]*Hôm nay: 2026-11-09[\s\S]*"Bích"/);
    assert.match(last,/<du_lieu_nap_san>[\s\S]*<ket_qua_cong_cu ten="get_financial_overview">[\s\S]*"scope":"Bích"/);
    assert.ok(events.some(event=>event.type==='delta'),'có stream chữ');
    assert.deepEqual(result.trace.agents,['orchestrator']);
  }finally{await env.close()}
});

test('điều phối giao việc cho chuyên gia, chuyên gia tra giao dịch rồi báo cáo lại',async()=>{
  const env=await setup((body,index)=>{
    if(index===0)return {content:[toolUse('call_1','ask_specialist',{specialist:'spending',question:'Chi tiêu ăn uống tháng 11/2026 là bao nhiêu và khoản nào lớn nhất?'})],stop_reason:'tool_use'};
    if(index===1)return {content:[toolUse('call_2','search_transactions',{start:'2026-11-01',end:'2026-11-09',group_by:'category'})],stop_reason:'tool_use'};
    if(index===2)return {content:[text('Kết luận: chi ăn uống 150.000 ₫.')],stop_reason:'end_turn'};
    return {content:[text('Tháng này bạn chi ăn uống 150.000 ₫.')],stop_reason:'end_turn'};
  });
  try{
    const events=[],result=await ask(env.advisor,{events,question:'Tháng này tôi ăn uống hết bao nhiêu?'});
    assert.equal(result.text,'Tháng này bạn chi ăn uống 150.000 ₫.');
    assert.equal(env.mock.requests.length,4);
    const specialist=env.mock.requests[1].body;
    assert.match(specialist.system[0]?.text||specialist.system,/Chi tiêu & ngân sách/);
    assert.ok(!specialist.tools.some(tool=>tool.name==='ask_specialist'),'chuyên gia không được giao việc tiếp');
    assert.ok(specialist.tools.some(tool=>tool.name==='search_transactions'));
    assert.ok(!specialist.tools.some(tool=>tool.name==='get_insurance'),'chuyên gia chỉ có công cụ của mảng mình');
    assert.match(specialist.messages[0].content,/<du_lieu_nap_san>[\s\S]*get_financial_overview[\s\S]*get_budgets/);
    // kết quả công cụ quay lại đúng tool_use_id
    assert.equal(toolResultsIn(env.mock.requests[2])[0].tool_use_id,'call_2');
    assert.equal(toolResultsIn(env.mock.requests[3])[0].tool_use_id,'call_1');
    const report=toolResultsIn(env.mock.requests[3])[0].content;
    assert.match(report,/<bao_cao_chuyen_gia ten="spending">/);
    assert.deepEqual(result.trace.agents,['orchestrator','spending']);
    assert.ok(events.some(event=>event.type==='agent_start'&&event.agent==='spending'));
    assert.ok(events.some(event=>event.type==='tools'&&event.calls.some(call=>call.name==='search_transactions')));
  }finally{await env.close()}
});

// Điều phối chỉ có công cụ nhẹ; dữ liệu chi tiết đi qua chuyên gia. Script: lượt 0 điều phối giao việc, lượt 1 chuyên gia gọi công cụ, lượt 2 chuyên gia báo cáo, lượt 3 điều phối trả lời.
const viaSpecialist=(specialist,calls,final='Xong.')=>(body,index)=>{
  if(index===0)return {content:[toolUse('s1','ask_specialist',{specialist,question:'Kiểm tra giúp tôi.'})],stop_reason:'tool_use'};
  if(index===1)return {content:calls,stop_reason:'tool_use'};
  if(index===2)return {content:[text('Báo cáo chuyên gia.')],stop_reason:'end_turn'};
  return {content:[text(final)],stop_reason:'end_turn'};
};

test('PHÂN QUYỀN: phiên của Giang không bao giờ đọc được Quỹ dự trữ, dữ liệu cấm không tới model',async()=>{
  const env=await setup(viaSpecialist('wealth',[toolUse('c1','get_accounts',{scope:'Quỹ dự trữ'}),toolUse('c2','get_accounts',{scope:'fund'}),toolUse('c3','get_accounts',{scope:'Tất cả'})],'Tài khoản này không xem được phần đó.'));
  try{
    const result=await ask(env.advisor,{token:TOKEN_GIANG,question:'Cho tôi xem số dư quỹ dự trữ'});
    assert.equal(result.text,'Tài khoản này không xem được phần đó.');
    const results=toolResultsIn(env.mock.requests[2]);
    assert.equal(results.length,3,'đủ ba kết quả trong MỘT tin nhắn');
    assert.ok(results.every(item=>item.is_error),'cả ba lần xin phạm vi ngoài quyền đều bị từ chối');
    assert.match(results[0].content,/không tồn tại hoặc tài khoản này không được phép xem/);
    assert.match(results[0].content,/Giang, Cả nhà/,'chỉ liệt kê các phạm vi Giang được xem');
    assert.ok(!results.some(item=>/Bích/.test(item.content.replace(/"[^"]*"/g,''))),'thông báo lỗi không lộ tên hồ sơ ngoài quyền');
    assert.ok(!allRequestText(env.mock).includes(SENTINEL),'dữ liệu của Quỹ dự trữ không bao giờ nằm trong yêu cầu gửi tới model');
    const profiles=new Set(env.wallet.log.map(entry=>entry.profile));
    assert.ok([...profiles].every(profile=>!profile||['giang','family'].includes(profile)),`hồ sơ đã gọi: ${[...profiles]}`);
    assert.ok(env.wallet.log.every(entry=>entry.session===TOKEN_GIANG&&entry.method==='GET'),'chỉ GET, chỉ bằng phiên của chính người hỏi');
  }finally{await env.close()}
});

test('PHÂN QUYỀN: 403 của server (mục chỉ dành cho chủ) được chuyển thành lời nhắc không đoán',async()=>{
  const env=await setup(viaSpecialist('protection',[]));
  try{
    await ask(env.advisor,{token:TOKEN_GIANG,question:'Bảo hiểm của tôi thế nào?'});
    const first=env.mock.requests[1].body.messages[0].content;
    assert.match(first,/Không có quyền xem mục này/);
    assert.match(first,/không đoán số liệu phần này/);
  }finally{await env.close()}
});

test('chủ tài khoản được xem Quỹ dự trữ qua đúng cơ chế phân quyền của server',async()=>{
  const env=await setup(viaSpecialist('wealth',[toolUse('c1','get_accounts',{scope:'Quỹ dự trữ'})]));
  try{
    await ask(env.advisor,{token:TOKEN_OWNER});
    const result=toolResultsIn(env.mock.requests[2])[0];
    assert.ok(!result.is_error);
    assert.match(result.content,/"scope":"Quỹ dự trữ"/);
    assert.ok(allRequestText(env.mock).includes(SENTINEL));
    assert.ok(env.wallet.log.some(entry=>entry.path==='/api/accounts'&&entry.profile==='fund'&&entry.session===TOKEN_OWNER));
  }finally{await env.close()}
});

test('phạm vi giao cho chuyên gia trở thành mặc định của mọi công cụ của nó',async()=>{
  const env=await setup((body,index)=>{
    if(index===0)return {content:[toolUse('s1','ask_specialist',{specialist:'wealth',question:'Xem tài khoản',scope:'Quỹ dự trữ'})],stop_reason:'tool_use'};
    if(index===1)return {content:[toolUse('c1','get_accounts',{})],stop_reason:'tool_use'};
    return {content:[text('ok')],stop_reason:'end_turn'};
  });
  try{
    await ask(env.advisor,{token:TOKEN_OWNER});
    assert.ok(env.wallet.log.some(entry=>entry.path==='/api/accounts'&&entry.profile==='fund'));
    assert.ok(!env.wallet.log.some(entry=>entry.path==='/api/accounts'&&entry.profile==='primary'));
  }finally{await env.close()}
});

test('lời nhắc độc hại trong dữ liệu bị vô hiệu: thẻ đóng giả được thoát, thẻ nội bộ bị ẩn',async()=>{
  const env=await setup(viaSpecialist('spending',[toolUse('c1','search_transactions',{start:'2026-11-01',end:'2026-11-09',type:'all'})]));
  try{
    await ask(env.advisor);
    const content=toolResultsIn(env.mock.requests[2])[0].content;
    assert.equal((content.match(/<\/ket_qua_cong_cu>/g)||[]).length,1,'chỉ còn đúng một thẻ đóng thật');
    assert.ok(content.includes('\\u003c/ket_qua_cong_cu>'));
    assert.ok(!content.includes('homewallet-source'),'tag nội bộ không lộ ra');
    assert.match(content,/du-lich/);
    assert.match(content,/"kind":"movement"/,'khoản cho vay được gắn nhãn movement, không tính thu chi');
  }finally{await env.close()}
});

test('ngân sách: hết lượt tra cứu thì ép trả lời không dùng công cụ',async()=>{
  const env=await setup((body,index)=>body.tool_choice?.type==='none'?{content:[text('Trả lời bằng dữ liệu đã có.')],stop_reason:'end_turn'}:{content:[toolUse(`c${index}`,'get_accounts',{})],stop_reason:'tool_use'},{ADVISOR_MAX_TOOL_CALLS:'3'});
  try{
    const result=await ask(env.advisor);
    assert.equal(result.text,'Trả lời bằng dữ liệu đã có.');
    assert.ok(env.mock.requests.at(-1).body.tool_choice.type==='none');
    assert.match(result.notice,/số lượt tra cứu tối đa/);
    const lastUser=env.mock.requests.at(-1).body.messages.at(-1).content;
    assert.ok(lastUser.some(block=>block.type==='text'&&/Đã đạt/.test(block.text)));
  }finally{await env.close()}
});

test('lỗi từ Anthropic được đổi thành thông báo thân thiện, không rò chi tiết',async()=>{
  const env=await setup(()=>({httpError:{status:401,type:'authentication_error',message:'invalid x-api-key sk-secret'}}));
  try{
    await assert.rejects(()=>ask(env.advisor),error=>{assert.equal(error.code,'auth');assert.ok(!/sk-secret/.test(error.message));return true});
  }finally{await env.close()}
  const billing=await setup(()=>({httpError:{status:400,type:'invalid_request_error',message:'Your credit balance is too low'}}));
  try{await assert.rejects(()=>ask(billing.advisor),error=>error.code==='billing')}finally{await billing.close()}
});

test('không cấu hình khóa API thì báo rõ, không gọi đi đâu',async()=>{
  const wallet=await startFakeWallet();
  try{
    const advisor=advisorLib.createAdvisor({config:advisorLib.loadConfig({}),port:wallet.port});
    await assert.rejects(()=>ask(advisor),error=>error.code==='not_configured');
    assert.equal(wallet.log.length,0);
  }finally{await wallet.close()}
});

test('reader: chỉ GET, chỉ đường dẫn cho phép, từ chối phiên giả',async()=>{
  const wallet=await startFakeWallet();
  try{
    const reader=createReader({port:wallet.port,cookieHeader:cookie(TOKEN_OWNER,'primary')});
    await assert.rejects(()=>reader.get('/api/transactions/1/delete'),error=>error.code==='path_not_allowed');
    await assert.rejects(()=>reader.get('/api/profiles/select'),error=>error.code==='path_not_allowed');
    await assert.rejects(()=>reader.get('/api/accounts',{},'Hồ sơ lạ'),error=>error.code==='scope_not_allowed');
    assert.throws(()=>createReader({port:wallet.port,cookieHeader:'homewallet_session=abc'}),error=>error.code==='unauthenticated');
    assert.equal((await reader.scopeName('bich')),'Bích','tên không phân biệt hoa thường/dấu');
    assert.equal((await reader.scopeName('quy du tru')),'Quỹ dự trữ');
    const before=wallet.log.length;
    await reader.get('/api/accounts',{},'Bích');await reader.get('/api/accounts',{},'Bích');
    assert.equal(wallet.log.length-before,1,'cùng một yêu cầu trong một câu hỏi chỉ gọi API một lần');
  }finally{await wallet.close()}
});

test('công cụ: kiểm tra tham số, che số tài khoản, máy tính tài chính',async()=>{
  assert.equal(maskIdentifiers('Chuyển 022C123456 và 0912345678901'),'Chuyển ***3456 và ***8901');
  assert.equal(maskIdentifiers('Ăn trưa 150000 VPB_70'),'Ăn trưa 150000 VPB_70');
  const wallet=await startFakeWallet();
  try{
    const reader=createReader({port:wallet.port,cookieHeader:cookie(TOKEN_OWNER,'primary')}),ctx={reader,today:'2026-11-09'};
    assert.ok((await tools.executeTool('search_transactions',{start:'bad'},ctx)).isError);
    assert.ok((await tools.executeTool('search_transactions',{start:'2020-01-01',end:'2026-01-01'},ctx)).content.includes('24 tháng'));
    assert.ok((await tools.executeTool('nope',{},ctx)).isError);
    const accounts=(await tools.executeTool('get_accounts',{},ctx)).content;
    assert.ok(accounts.includes('***3456')&&!accounts.includes('022C123456'));
    const fv=tools.CALCULATORS.future_value({present:0,monthly_contribution:1e6,annual_rate_pct:0,years:1});
    assert.equal(fv.futureValue,12e6);
    const loan=tools.CALCULATORS.loan_payment({principal:120e6,annual_rate_pct:0,months:12});
    assert.equal(loan.monthlyPayment,10e6);
    assert.ok(tools.CALCULATORS.payoff_months({principal:100e6,annual_rate_pct:12,monthly_payment:500000}).error,'trả không đủ lãi phải báo lỗi');
    const goal=tools.CALCULATORS.months_to_goal({target:12e6,current:0,monthly_saving:1e6});
    assert.equal(goal.months,12);
  }finally{await wallet.close()}
});

test('findings: cảnh báo tất định theo ngưỡng cấu hình',()=>{
  const {healthFixture}=require('./helpers');
  const health=healthFixture('x');
  health.runway.now.tier1Months=2;health.flow.averageRate=0.05;health.debt.serviceRatio=0.45;
  const codes=tools.overviewFindings(health).map(item=>item.code);
  assert.deepEqual(codes,['emergency_fund_below_min','savings_rate_below_target','debt_service_danger']);
  health.runway.now.tier1Months=-1;
  assert.equal(tools.overviewFindings(health)[0].code,'liquid_negative');
});

test('lịch sử hội thoại: làm sạch, bắt buộc kết thúc bằng câu hỏi, giới hạn độ dài',()=>{
  const {normalizeConversation,echoContent}=advisorLib;
  assert.deepEqual(normalizeConversation([{role:'assistant',content:'x'},{role:'user',content:'a'},{role:'user',content:'b'},{role:'system',content:'bỏ'}]),[{role:'user',content:'a\n\nb'}]);
  assert.throws(()=>normalizeConversation([{role:'user',content:'a'},{role:'assistant',content:'b'}]),error=>error.code==='bad_request');
  assert.throws(()=>normalizeConversation('x'));
  assert.equal(normalizeConversation([{role:'user',content:'x'.repeat(9000)}])[0].content.length,6000);
  const blocks=[{type:'thinking',thinking:''},{type:'tool_use',id:'a',name:'x',input:{}},{type:'fallback',from:{model:'a'},to:{model:'b'}},{type:'text',text:'t'},{type:'tool_use',id:'b',name:'y',input:{}}];
  assert.deepEqual(echoContent(blocks).map(block=>block.type),['text','tool_use'],'bỏ thinking/tool_use trước mốc chuyển model dự phòng');
});

test('chi phí và ngân sách tiền: vượt trần USD thì dừng tra cứu',async()=>{
  const env=await setup((body,index)=>body.tool_choice?.type==='none'?{content:[text('chốt')],stop_reason:'end_turn'}:{content:[toolUse(`c${index}`,'get_accounts',{})],stop_reason:'tool_use',usage:{input_tokens:400000,output_tokens:20000}},{ADVISOR_MAX_USD_PER_QUESTION:'1'});
  try{
    const result=await ask(env.advisor);
    assert.match(result.notice,/chi phí tối đa/);
    assert.ok(result.usd>=1);
    assert.ok(env.mock.requests.length<=3);
  }finally{await env.close()}
});

test('selfTest: gọi công cụ calculate qua API (không đọc dữ liệu ví) và báo chi phí',async()=>{
  const env=await setup((body,index)=>index===0?{content:[toolUse('c1','calculate',{operation:'future_value',present:100e6,monthly_contribution:2e6,annual_rate_pct:6,years:5})],stop_reason:'tool_use'}:{content:[text('Khoảng 267 triệu.')],stop_reason:'end_turn'});
  try{
    const result=await env.advisor.selfTest();
    assert.equal(result.text,'Khoảng 267 triệu.');
    assert.deepEqual(result.tools,['calculate']);
    assert.equal(env.wallet.log.length,0,'selfTest không được gọi API ví');
    const toolResult=toolResultsIn(env.mock.requests[1])[0].content;
    assert.match(toolResult,/"futureValue":2\d{8}/);
  }finally{await env.close()}
});

test('OpenRouter bị tắt cho mô hình chat: cấu hình cũ không còn bật được cố vấn, không gọi đi đâu',async()=>{
  const legacy=advisorLib.loadConfig({ADVISOR_COMPAT:'openrouter',OPENROUTER_API_KEY:'or-test-key',ADVISOR_MODEL:'nvidia/nemotron-3.5-super-vl:free',ADVISOR_DECISION_MODEL:'parallel/decisions-fast:free'});
  assert.equal(legacy.enabled,false);assert.match(legacy.disabledReason,/OpenRouter đã tắt/);assert.equal(legacy.decision.enabled,false);
  for(const env of [
    {ADVISOR_PROVIDER:'anthropic',ADVISOR_DATA_POLICY:'cloud',ANTHROPIC_AUTH_TOKEN:'x',ANTHROPIC_BASE_URL:'https://openrouter.ai/api'},
    {ADVISOR_PROVIDER:'local',ADVISOR_DATA_POLICY:'cloud',ADVISOR_LOCAL_URL:'https://openrouter.ai/api/v1',ADVISOR_MODEL:'m'},
    {ADVISOR_PROVIDER:'openrouter',OPENROUTER_API_KEY:'x'}
  ]){const config=advisorLib.loadConfig(env);assert.equal(config.enabled,false,JSON.stringify(env));assert.match(config.disabledReason,/OpenRouter/)}
  // Bộ định tuyến: ngoại lệ duy nhất (chủ cho phép 2026-11-23) — đúng API decisions của OpenRouter, câu hỏi đã che; cần mô hình chat đang chạy.
  const serverLater=advisorLib.loadConfig({ADVISOR_COMPAT:'openrouter',OPENROUTER_API_KEY:'or-key',ADVISOR_MODEL:'qwen3:14b',ADVISOR_DECISION_MODEL:'parallel/decisions-fast:free',ADVISOR_LOCAL_URL:'http://ollama:11434/v1'});
  assert.deepEqual([serverLater.enabled,serverLater.provider,serverLater.decision.enabled,serverLater.decision.key,serverLater.decision.url],[true,'local',true,'or-key','https://openrouter.ai/api/alpha/decisions'],'có ADVISOR_LOCAL_URL thì bỏ qua dòng ADVISOR_COMPAT cũ; định tuyến dùng khóa OpenRouter');
  for(const url of ['https://openrouter.ai/api/v1/chat/completions','https://api.example.com/api/alpha/decisions','https://openrouter.ai/api/alpha/decisions?model=x']){
    const config=advisorLib.loadConfig({ADVISOR_LOCAL_URL:'http://ollama:11434/v1',ADVISOR_MODEL:'m',ADVISOR_DECISION_MODEL:'d',ADVISOR_DECISION_KEY:'k',ADVISOR_DECISION_URL:url});
    assert.equal(config.decision.enabled,false,url);
  }
  assert.equal(advisorLib.loadConfig({OPENROUTER_API_KEY:'x'}).enabled,false,'chỉ có OPENROUTER_API_KEY thì không bật gì');
  assert.equal(advisorLib.loadConfig({OPENROUTER_API_KEY:'x',ADVISOR_DECISION_MODEL:'parallel/decisions-fast:free'}).decision.enabled,false,'không có mô hình chat thì không gọi bộ định tuyến');
  assert.equal(serverLater.decision.allowDataCollection,false,'định tuyến: mặc định không cho nhà cung cấp dùng dữ liệu');
  assert.equal(advisorLib.loadConfig({ADVISOR_DECISION_ALLOW_DATA_COLLECTION:'1'}).decision.allowDataCollection,true);
  const wallet=await startFakeWallet();
  try{await assert.rejects(()=>ask(advisorLib.createAdvisor({config:legacy,port:wallet.port})),error=>error.code==='not_configured'&&/OpenRouter/.test(error.message));assert.equal(wallet.log.length,0)}
  finally{await wallet.close()}
});

test('che câu hỏi cho bộ định tuyến: số, email, tên đã biết (có dấu / không dấu, gạch dưới), không che nhầm từ dài hơn',()=>{
  const names=['VIB Online','Quỹ dự trữ','Lan','Ví VPB','VPB_70','ab'];
  const out=advisorLib.redactForRouter('VIB Online còn nợ 43.756.103 đ, lãi 2,5%/tháng từ 01/11/2026; quy du tru có nên trả cho chị LAN? Hỏi qua ban@example.com. Chuyển 5tr từ ví vpb sang vib_online, sổ VPB_70 và Lananh, ab',names);
  assert.equal(out,'[tên] còn nợ [số] đ, lãi [số]%/tháng từ [số]/[số]/[số]; [tên] có nên trả cho chị [tên]? Hỏi qua [email]. Chuyển [số]tr từ [tên] sang [tên], sổ [tên] và Lananh, ab');
  assert.ok(!/\d/.test(out),'không còn chữ số nào');
  assert.equal(advisorLib.redactForRouter('Tháng này mình chi ăn uống bao nhiêu?',names),'Tháng này mình chi ăn uống bao nhiêu?','câu không có gì để che thì giữ nguyên');
});

test('chính sách dữ liệu: mặc định chỉ gửi tới mô hình trong mạng riêng; đám mây phải bật rõ',()=>{
  assert.equal(advisorLib.loadConfig({}).enabled,false,'chưa cấu hình gì thì tắt');
  assert.equal(advisorLib.loadConfig({ANTHROPIC_API_KEY:'sk-x'}).enabled,false,'có khóa Anthropic nhưng chưa chọn nhà cung cấp thì không tự bật');
  const cloudOff=advisorLib.loadConfig({ADVISOR_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'sk-x'});
  assert.equal(cloudOff.enabled,false);assert.match(cloudOff.disabledReason,/api\.anthropic\.com nằm ngoài mạng riêng/);
  const cloudOn=advisorLib.loadConfig({ADVISOR_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'sk-x',ADVISOR_DATA_POLICY:'cloud'});
  assert.deepEqual([cloudOn.enabled,cloudOn.provider,cloudOn.model,cloudOn.effort],[true,'anthropic','claude-opus-5-5','medium']);
  for(const url of ['http://ollama:11434/v1','http://127.0.0.1:8080/v1','http://192.168.1.50:1234/v1','http://100.64.0.10:11434/v1','https://gpu-box.tailnet-mau.ts.net/v1','http://[fd7a:115c:a1e0::1]:11434/v1','http://host.docker.internal:11434/v1']){
    const config=advisorLib.loadConfig({ADVISOR_LOCAL_URL:url,ADVISOR_MODEL:'qwen3:14b'});
    assert.deepEqual([config.enabled,config.provider],[true,'local'],url);
  }
  const local=advisorLib.loadConfig({ADVISOR_LOCAL_URL:'http://ollama:11434/v1',ADVISOR_MODEL:'qwen3:14b'});
  assert.deepEqual([local.effort,local.cache,local.fallbacks,local.vision,local.maxOutputTokens],['',false,false,false,8192],'không gửi tham số riêng của Claude; ảnh chỉ khi bật rõ');
  for(const url of ['https://api.example.com/v1','http://8.8.8.8:11434/v1','ftp://ollama/v1','không phải url']){
    const config=advisorLib.loadConfig({ADVISOR_LOCAL_URL:url,ADVISOR_MODEL:'m'});assert.equal(config.enabled,false,url);
  }
  assert.match(advisorLib.loadConfig({ADVISOR_LOCAL_URL:'http://ollama:11434/v1'}).disabledReason,/ADVISOR_MODEL/);
  assert.equal(advisorLib.describeEndpoint({baseURL:'http://user:secret@ollama:11434/v1?key=abc'}),'http://ollama:11434','nhật ký không lộ khóa trong địa chỉ');
});

// ---- Thẻ tín dụng: quy tắc điểm phải đến được agent và so sánh được giữa các thẻ ----
const CARD_FIXTURE=()=>({asOf:'2026-11-10',cards:[
  {id:'7',name:'VIB Online',active:true,configured:true,debt:43756103,limit:147000000,available:103243897,utilization:29.8,
    meta:{bank:'VIB',apr:30.48,statementDay:27,dueOffset:25,limitGroup:'VIB',reward:{mode:'points',unit:100,pointValue:1,minSpend:0,cap:600000,excludedMcc:['4900'],excludedKeywords:['tiền điện'],rules:[
      {name:'Trực tuyến nước ngoài (5%)',categories:[],keywords:['openai','netflix'],rate:5,cap:0},
      {name:'Trực tuyến còn lại (3%)',categories:[],keywords:['shopee'],rate:3,cap:0},
      {name:'Chi tiêu khác (0,1%)',categories:[],keywords:[],rate:0.1,cap:0}]}},
    statement:{close:'2026-10-27',due:'2026-11-21',amount:36952146,paid:0,remaining:36952146,status:'due',daysLeft:11,daysLate:0,lateInterest:0},
    reward:{mode:'points',unit:100,pointValue:1,current:{open:'2026-10-27',close:'2026-11-27',spend:6779000,reward:6604,value:6604,eligible:true,excludedSpend:175000,rows:[{name:'Chi tiêu khác (0,1%)',spend:6604000,reward:6604},{name:'Trực tuyến nước ngoài (5%)',spend:0,reward:0}]},points:{asOf:'2026-10-27',balance:190086,pending:6604,expiring:0,value:190086,stale:false}}},
  {id:'136',name:'VIB Max',active:true,configured:true,debt:0,limit:147000000,utilization:0,
    meta:{bank:'VIB',apr:30.48,reward:{mode:'points',unit:1000,pointValue:1,cap:500000,rules:[{name:'Chi tiêu (0,1%)',categories:[],keywords:[],rate:1,cap:0}]}},
    statement:{status:'clear',amount:0,daysLeft:14,daysLate:0},reward:{mode:'points',unit:1000,pointValue:1}}]});

test('digest thẻ: quy tắc điểm có tỷ lệ hiệu dụng và so sánh đúng thẻ nào cao hơn',()=>{
  const digest=tools.cardsDigest(CARD_FIXTURE()),[online,max]=digest.cards;
  assert.deepEqual(online.reward.rules.map(rule=>rule.effectiveRatePct),[5,3,0.1]);
  assert.deepEqual(max.reward.rules.map(rule=>rule.effectiveRatePct),[0.1],'1 điểm/1.000 ₫ = 0,1%, không phải "1000 điểm"');
  assert.equal(online.reward.bestRatePct,5);
  assert.deepEqual(online.reward.rules[0].appliesTo.keywords,['openai','netflix']);
  assert.equal(online.reward.rules[2].appliesTo,'mọi chi tiêu còn lại (mức mặc định)');
  assert.equal(online.reward.cardCapPerCycle,600000);
  assert.equal(online.reward.spendToReachCapAtBestRate,12000000,'trần 600.000 điểm ở mức 5% = 12 triệu chi');
  assert.deepEqual(online.reward.excludedMcc,['4900']);
  assert.equal(online.reward.currentCycle.spend,6779000);
  assert.deepEqual(online.reward.currentCycle.byRule,[{name:'Chi tiêu khác (0,1%)',spend:6604000,reward:6604}],'chỉ liệt kê quy tắc có chi tiêu');
  assert.equal(online.reward.points.balance,190086);
  assert.equal(online.reward.currentCycle.capRemaining,593396,'trần còn lại tính theo điểm thưởng đã nhận, không theo tổng chi');
  assert.equal(online.reward.currentCycle.spendLeftBeforeCapAtBestRate,11867920,'còn ~11,87 triệu chi ở mức 5% trước khi chạm trần (6,8 triệu đã chi ở mức 0,1%)');
  assert.match(online.reward.unitMeaning,/100 ₫ chi được 1 lần tích điểm/);
  assert.equal(digest.rewardComparison[0].card,'VIB Online');
  assert.equal(digest.rewardComparison[0].effectiveRatePct,5);
  assert.equal(digest.rewardComparison.at(-1).effectiveRatePct,0.1);
  assert.ok(max.reward.currentCycle===null&&max.reward.points===null,'thiếu dữ liệu kỳ/điểm thì để null, không bịa');
});

test('digest thẻ: sao kê còn hạn không bị gọi là quá hạn',()=>{
  const [online,max]=tools.cardsDigest(CARD_FIXTURE()).cards;
  assert.match(online.statement.statusText,/Chưa đến hạn \(còn 11 ngày\).*chưa bị tính lãi/);
  assert.equal(online.findings.some(item=>item.code==='card_payment_late'),false);
  assert.match(max.statement.statusText,/không có dư nợ/);
  const late=CARD_FIXTURE();late.cards[0].statement={...late.cards[0].statement,status:'overdue',daysLate:3,daysLeft:-3,lateInterest:12000};
  const lateCard=tools.cardsDigest(late).cards[0];
  assert.match(lateCard.statement.statusText,/QUÁ HẠN 3 ngày/);
  assert.equal(lateCard.findings.some(item=>item.code==='card_payment_late'),true);
});

test('digest thẻ: hoàn tiền theo % và thẻ chưa cấu hình điểm không làm lỗi',()=>{
  const data={cards:[{id:'1',name:'Cashback',active:true,configured:true,meta:{reward:{mode:'cashback',cap:300000,rules:[{name:'Online',keywords:['shopee'],rate:5},{name:'Khác',rate:0.5}]}},reward:{mode:'cashback'}},{id:'2',name:'Trống',active:true,configured:false,meta:null,reward:null},{id:'3',name:'Điểm không giá trị',active:true,configured:true,meta:{reward:{mode:'points',unit:10000,pointValue:0,rules:[{name:'Tất cả',rate:1}]}},reward:{mode:'points'}}]};
  const [cash,empty,noValue]=tools.cardsDigest(data).cards;
  assert.deepEqual(cash.reward.rules.map(rule=>rule.effectiveRatePct),[5,0.5]);
  assert.equal(cash.reward.spendToReachCapAtBestRate,6000000);
  assert.equal(empty.reward,null);
  assert.equal(noValue.reward.rules[0].effectiveRatePct,null,'điểm chưa có giá trị quy đổi thì không bịa tỷ lệ');
  assert.equal(noValue.reward.bestRatePct,null);
});

test('câu giao việc cho chuyên gia chạy sẵn: giữ nguyên câu hỏi hiện tại và mang theo câu trả lời trước',()=>{
  const question=advisorLib.specialistQuestion([
    {role:'user',content:'thanh toán quốc tế online nên dùng thẻ nào lợi nhất'},
    {role:'assistant',content:'**Kết luận:** dùng **VIB Max**.\n| a | b |\n|---|---|\n'+'x'.repeat(2000)},
    {role:'user',content:'cái nào tặng điểm cao hơn, chứ nợ thì tôi trả lúc nào cũng được'}]);
  assert.ok(question.length<=1500,'không vượt giới hạn của ask_specialist');
  assert.ok(question.endsWith('Câu hỏi hiện tại của người dùng: cái nào tặng điểm cao hơn, chứ nợ thì tôi trả lúc nào cũng được'));
  assert.match(question,/quốc tế online/);
  assert.match(question,/VIB Max/);
  assert.ok(!question.includes('|'),'bỏ ký hiệu bảng markdown');
  assert.equal(advisorLib.specialistQuestion([{role:'user',content:'chào'}]),'Câu hỏi hiện tại của người dùng: chào');
  const long=advisorLib.specialistQuestion([{role:'user',content:'a'.repeat(6000)}]);
  assert.ok(long.length<=1500);
});

test('prompt: chuyên gia nợ biết chọn thẻ theo tỷ lệ hiệu dụng và router thấy chủ đề điểm thưởng',()=>{
  assert.match(advisorLib.SPECIALISTS.debt.when,/điểm thưởng\/hoàn tiền, nên dùng thẻ nào để chi/);
  assert.match(advisorLib.SPECIALISTS.debt.playbook,/effectiveRatePct/);
  assert.match(advisorLib.COMMON_RULES,/Không suy diễn tình trạng/);
  assert.match(advisorLib.ORCHESTRATOR_PROMPT,/tiền đề/);
});

test('định tuyến: gửi kèm provider.data_collection=deny, trừ khi ADVISOR_DECISION_ALLOW_DATA_COLLECTION=1',async()=>{
  const {startMockDecisions}=require('./helpers');
  const decisions=await startMockDecisions(()=>({primary:'none'}));
  try{
    const base={ADVISOR_LOCAL_URL:'http://ollama:11434/v1',ADVISOR_MODEL:'m',ADVISOR_DECISION_MODEL:'parallel/decisions-fast:free',ADVISOR_DECISION_KEY:'k',ADVISOR_DECISION_URL:decisions.url};
    await advisorLib.decide(advisorLib.loadConfig(base),{question:'chi tiêu tháng này'});
    assert.deepEqual(decisions.requests[0].body.provider,{data_collection:'deny'});
    await advisorLib.decide(advisorLib.loadConfig({...base,ADVISOR_DECISION_ALLOW_DATA_COLLECTION:'1'}),{question:'chi tiêu tháng này'});
    assert.equal(decisions.requests[1].body.provider,undefined);
  }finally{await decisions.close()}
});
