'use strict';
// Cố vấn chạy bằng MÔ HÌNH AI NỘI BỘ (Ollama, llama.cpp, vLLM, LM Studio… qua API tương thích OpenAI) — dùng máy chủ mô hình GIẢ và API ví giả.
// Kiểm: dịch định dạng Messages ↔ chat/completions (công cụ, kết quả công cụ, ảnh), stream từng đoạn, lọc <think>, gom tham số công cụ bị cắt
// giữa các đoạn, không gửi tham số riêng của Claude, không tính tiền, lỗi kết nối / khóa / giữa stream báo đúng, nhập tệp mục tiêu bằng AI nội bộ.
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {startFakeWallet,TOKEN_OWNER,cookie}=require('./helpers');
const advisorLib=require('../advisor');
const llm=require('../advisor-llm');
const goalImport=require('../goal-import');

// Máy chủ mô hình giả: script(body,index) → {text, think, calls:[{id,name,args}], finish, usage, httpError, streamError}.
// Trả SSE khi body.stream, JSON khi không; chữ và tham số công cụ bị chia nhỏ để kiểm việc gom lại.
async function startMockLocal(script){
  const requests=[];
  const server=http.createServer((req,res)=>{
    let raw='';req.on('data',chunk=>raw+=chunk);
    req.on('end',()=>{
      const body=JSON.parse(raw||'{}');requests.push({url:req.url,headers:req.headers,body});
      const reply=script(body,requests.length-1);
      if(reply.httpError){res.writeHead(reply.httpError,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:{message:`lỗi ${reply.httpError}`}}))}
      const content=`${reply.think?`<think>${reply.think}</think>`:''}${reply.text||''}`,usage={prompt_tokens:1200,completion_tokens:80};
      const calls=(reply.calls||[]).map((call,index)=>({index,id:call.id,type:'function',function:{name:call.name,arguments:JSON.stringify(call.args)}}));
      const finish=reply.finish||(calls.length?'tool_calls':'stop');
      if(!body.stream){
        res.writeHead(200,{'Content-Type':'application/json'});
        return res.end(JSON.stringify({choices:[{index:0,message:{role:'assistant',content:content||null,...(calls.length?{tool_calls:calls}:{})},finish_reason:finish}],usage}));
      }
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      const send=data=>res.write(`data: ${JSON.stringify(data)}\n\n`),chunk=delta=>send({choices:[{index:0,delta,finish_reason:null}]});
      for(const part of content.match(/.{1,5}/gs)||[])chunk({content:part});            // thẻ <think> bị cắt ngang giữa các đoạn
      for(const call of calls){
        const args=call.function.arguments,half=Math.ceil(args.length/2);
        chunk({tool_calls:[{index:call.index,id:call.id,type:'function',function:{name:call.function.name,arguments:args.slice(0,half)}}]});
        chunk({tool_calls:[{index:call.index,function:{arguments:args.slice(half)}}]});
      }
      if(reply.streamError){send({error:{message:reply.streamError}});return res.end()}
      send({choices:[{index:0,delta:{},finish_reason:finish}]});
      send({choices:[],usage});
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {requests,url:`http://127.0.0.1:${server.address().port}/v1`,close:()=>new Promise(resolve=>server.close(resolve))};
}
const systemOf=body=>body.messages.find(message=>message.role==='system')?.content||'';
const localConfig=(url,env={})=>advisorLib.loadConfig({ADVISOR_LOCAL_URL:url,ADVISOR_MODEL:'qwen3:14b',...env});

test('hỏi đáp bằng mô hình nội bộ: điều phối → chuyên gia → công cụ → trả lời, đúng định dạng OpenAI, stream không lộ <think>',async()=>{
  const mock=await startMockLocal((body,index)=>{
    const specialist=/Bạn là chuyên gia "/.test(systemOf(body)),turn=body.messages.filter(message=>message.role==='tool').length;
    if(specialist)return turn?{text:'Báo cáo: ăn uống tháng này 150.000 ₫.'}:{calls:[{id:'call_s1',name:'search_transactions',args:{start:'2026-11-01',end:'2026-11-09',group_by:'category'}}],finish:'stop'};   // Ollama: "stop" cả khi gọi công cụ
    return turn?{think:'Người dùng hỏi chi ăn uống; báo cáo nói 150.000.',text:'Tháng này bạn chi ăn uống **150.000 ₫**.'}:{calls:[{id:'call_o1',name:'ask_specialist',args:{specialist:'spending',question:'Tháng 11/2026 chi ăn uống bao nhiêu?'}}]};
  });
  const wallet=await startFakeWallet();
  try{
    const config=localConfig(mock.url);
    assert.deepEqual([config.enabled,config.provider,config.decision.enabled],[true,'local',false]);
    const advisor=advisorLib.createAdvisor({config,port:wallet.port}),events=[];
    const result=await advisor.ask({messages:[{role:'user',content:'Tháng này mình chi ăn uống bao nhiêu?'}],today:'2026-11-09',cookieHeader:cookie(TOKEN_OWNER,'primary'),emit:event=>events.push(event),email:'chu@test.invalid'});
    assert.equal(result.text,'Tháng này bạn chi ăn uống **150.000 ₫**.');
    assert.equal(result.usd,0,'mô hình nội bộ không tính tiền theo token');
    const streamed=events.filter(event=>event.type==='delta').map(event=>event.text).join('');
    assert.equal(streamed,'Tháng này bạn chi ăn uống **150.000 ₫**.','stream tới giao diện không có phần <think>');
    assert.ok(wallet.log.some(entry=>entry.path==='/api/transactions'||entry.path.startsWith('/api/')),'công cụ của chuyên gia đọc dữ liệu qua API ví bằng phiên người hỏi');
    // Định dạng gửi đi: chuẩn chat/completions, không có tham số riêng của Claude
    for(const request of mock.requests){
      assert.equal(request.url,'/v1/chat/completions');
      assert.equal(request.body.model,'qwen3:14b');assert.equal(request.body.stream,true);assert.equal(request.body.max_tokens,8192);
      assert.equal(request.body.messages[0].role,'system');
      for(const key of ['system','cache_control','output_config','betas','fallbacks','thinking'])assert.equal(request.body[key],undefined,key);
      assert.ok(request.body.tools.every(tool=>tool.type==='function'&&tool.function.name&&tool.function.parameters?.type==='object'));
      assert.equal(request.headers.authorization,undefined,'không có ADVISOR_LOCAL_API_KEY thì không gửi khóa');
    }
    // Vòng công cụ: lượt sau có assistant.tool_calls rồi message role "tool" đúng id; tham số bị cắt đôi đã được gom lại đúng
    const specialistSecond=mock.requests.find(request=>/Bạn là chuyên gia "/.test(systemOf(request.body))&&request.body.messages.some(message=>message.role==='tool'));
    const call=specialistSecond.body.messages.find(message=>message.role==='assistant').tool_calls[0];
    assert.deepEqual([call.id,call.function.name,JSON.parse(call.function.arguments).group_by],['call_s1','search_transactions','category']);
    const toolMessage=specialistSecond.body.messages.find(message=>message.role==='tool');
    assert.equal(toolMessage.tool_call_id,'call_s1');assert.match(toolMessage.content,/<ket_qua_cong_cu/);
    const orchestratorSecond=mock.requests.at(-1).body.messages;
    assert.match(orchestratorSecond.find(message=>message.role==='tool').content,/Báo cáo: ăn uống tháng này 150\.000/);
  }finally{await mock.close();await wallet.close()}
});

test('tự kiểm tra (advisor-selftest) với mô hình nội bộ: gọi công cụ calculate rồi trả lời; có khóa thì gửi Bearer',async()=>{
  const mock=await startMockLocal((body)=>body.messages.some(message=>message.role==='tool')?{text:'Sau 10 năm khoảng 196,7 triệu.'}:{calls:[{id:'c1',name:'calculate',args:{kind:'compound',principal:100000000,annual_rate_pct:7,years:10}}]});
  try{
    const result=await advisorLib.createAdvisor({config:localConfig(mock.url,{ADVISOR_LOCAL_API_KEY:'local-secret'}),port:0}).selfTest();
    assert.deepEqual(result.tools,['calculate']);assert.equal(result.usd,0);assert.match(result.text,/196,7 triệu/);
    assert.equal(mock.requests[0].headers.authorization,'Bearer local-secret');
  }finally{await mock.close()}
});

test('lỗi của mô hình nội bộ báo rõ bằng tiếng Việt: chưa bật máy, sai khóa, lỗi giữa stream, model không hỗ trợ',async()=>{
  const wallet=await startFakeWallet();
  const ask=config=>advisorLib.createAdvisor({config,port:wallet.port}).ask({messages:[{role:'user',content:'Chào'}],today:'2026-11-09',cookieHeader:cookie(TOKEN_OWNER,'primary'),emit:()=>{},email:'chu@test.invalid'});
  try{
    await assert.rejects(()=>ask(localConfig('http://127.0.0.1:9/v1')),error=>error.code==='network'&&/Không kết nối được tới mô hình AI nội bộ \(http:\/\/127\.0\.0\.1:9\/v1\)/.test(error.message));
    for(const [reply,code] of [[{httpError:401},'auth'],[{httpError:400},'bad_request'],[{httpError:500},'upstream'],[{text:'nửa câu',streamError:'model hết bộ nhớ'},'upstream']]){
      const mock=await startMockLocal(()=>reply);
      try{await assert.rejects(()=>ask(localConfig(mock.url)),error=>{assert.equal(error.code,code,JSON.stringify(reply));return true})}finally{await mock.close()}
    }
    const slow=http.createServer(()=>{});await new Promise(resolve=>slow.listen(0,'127.0.0.1',resolve));
    try{await assert.rejects(()=>ask(localConfig(`http://127.0.0.1:${slow.address().port}/v1`,{ADVISOR_LOCAL_TIMEOUT_SECONDS:'1'})),error=>error.code==='timeout'&&/quá 1 giây/.test(error.message))}
    finally{slow.closeAllConnections?.();await new Promise(resolve=>slow.close(resolve))}
  }finally{await wallet.close()}
});

test('createLlm kiểm lại chính sách ngay lúc gọi: cấu hình bị sửa tay sang địa chỉ ngoài vẫn không gửi được',()=>{
  const config={...localConfig('http://ollama:11434/v1'),baseURL:'https://openrouter.ai/api/v1'};
  assert.throws(()=>llm.createLlm(config),error=>error.code==='not_configured'&&/OpenRouter/.test(error.message));
  assert.throws(()=>llm.createLlm({...config,baseURL:'https://api.example.com/v1'}),/ngoài mạng riêng/);
  assert.throws(()=>llm.createLlm(advisorLib.loadConfig({})),error=>error.code==='not_configured');
});

test('dịch định dạng: ảnh, lỗi công cụ, lượt có nhiều kết quả công cụ; ép gọi công cụ; lọc <think> bị cắt giữa đoạn',()=>{
  const body=llm.toOpenAI({model:'m',max_tokens:100,system:[{type:'text',text:'Hệ thống',cache_control:{type:'ephemeral'}}],tool_choice:{type:'tool',name:'submit'},
    tools:[{name:'submit',description:'Nộp',input_schema:{type:'object',properties:{a:{type:'number'}}}}],
    messages:[{role:'user',content:[{type:'text',text:'Đọc ảnh'},{type:'image',source:{type:'base64',media_type:'image/png',data:'AAAA'}}]},
      {role:'assistant',content:[{type:'thinking',thinking:'bỏ'},{type:'text',text:'Gọi hai công cụ'},{type:'tool_use',id:'a',name:'submit',input:{a:1}},{type:'tool_use',id:'b',name:'submit',input:{a:2}}]},
      {role:'user',content:[{type:'tool_result',tool_use_id:'a',content:'ok'},{type:'tool_result',tool_use_id:'b',content:[{type:'text',text:'sai'}],is_error:true},{type:'text',text:'[Hệ thống] trả lời ngay'}]}]});
  assert.deepEqual(body.messages.map(message=>message.role),['system','user','assistant','tool','tool','user']);
  assert.equal(body.messages[0].content,'Hệ thống');
  assert.deepEqual(body.messages[1].content[1],{type:'image_url',image_url:{url:'data:image/png;base64,AAAA'}});
  assert.equal(body.messages[2].content,'Gọi hai công cụ');assert.equal(body.messages[2].tool_calls.length,2);
  assert.equal(body.messages[4].content,'[LỖI] sai');assert.equal(body.messages[5].content,'[Hệ thống] trả lời ngay');
  assert.deepEqual(body.tool_choice,{type:'function',function:{name:'submit'}});
  assert.equal(llm.toOpenAI({model:'m',messages:[],tools:[{name:'x',input_schema:{type:'object'}}],tool_choice:{type:'none'}}).tool_choice,'none');
  const filter=llm.createThinkFilter();
  const out=['Chào <th','ink>bí ','mật</thi','nk> bạn <','b>đậm</b>'].map(part=>filter.push(part)).join('')+filter.flush();
  assert.equal(out,'Chào  bạn <b>đậm</b>');
});

test('nhập tệp mục tiêu bằng AI nội bộ: ép gọi công cụ; model không nhận thì xin JSON thuần',async()=>{
  const output={isGoalPlan:true,goal:{name:'Học phí con'},baseYear:2026,amountUnit:1000000,rates:[],warnings:[],params:[],
    stages:[{name:'Đại học',startYear:2043,startMonth:9,years:4,items:[{name:'Học phí',amount:300,per:'year'}],fileTotalPerYear:300}]};
  const csv='Kế hoạch,Năm,Tiền (triệu)\nĐại học,2043,300\n',input={fileName:'ke-hoach.csv',data:Buffer.from(csv).toString('base64')};
  const growth={general:4,indices:[]};
  const mock=await startMockLocal((body,index)=>index===0?{httpError:400}:{text:`Đây là bảng: \`\`\`json\n${JSON.stringify(output)}\n\`\`\``});
  try{
    const result=await goalImport.importGoalFile({input,config:localConfig(mock.url),user:'local-test',today:'2026-11-23',growth});
    assert.equal(result.method,'ai');assert.equal(result.breakdown.stages[0].items[0].amount,300e6);
    assert.equal(mock.requests[0].body.stream,false);
    assert.deepEqual(mock.requests[0].body.tool_choice,{type:'function',function:{name:'submit_breakdown'}});
    assert.equal(mock.requests[1].body.tools,undefined,'lần thử lại không ép công cụ, xin JSON thuần');
  }finally{await mock.close()}
  const direct=await startMockLocal(()=>({calls:[{id:'s1',name:'submit_breakdown',args:output}]}));
  try{
    const result=await goalImport.importGoalFile({input,config:localConfig(direct.url),user:'local-test-2',today:'2026-11-23',growth});
    assert.equal(result.breakdown.stages[0].name,'Đại học');assert.equal(direct.requests.length,1);
  }finally{await direct.close()}
  await assert.rejects(goalImport.importGoalFile({input,config:advisorLib.loadConfig({ADVISOR_COMPAT:'openrouter',OPENROUTER_API_KEY:'x'}),user:'u3',today:'2026-11-23',growth}),error=>error.code==='ai_disabled');
});
