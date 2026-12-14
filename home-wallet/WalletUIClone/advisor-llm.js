'use strict';
// Cổng gọi mô hình AI DUY NHẤT của app (cố vấn tài chính, nhập tệp mục tiêu bằng AI). Hai việc:
//
// 1) CHÍNH SÁCH DỮ LIỆU (checkEndpoint): mặc định chỉ gửi tới máy chủ trong MẠNG RIÊNG — máy này, mạng nội bộ, Tailscale (100.64/10, *.ts.net),
//    tên dịch vụ trong mạng Docker (vd. http://ollama:11434). Muốn dùng mô hình trên đám mây (Anthropic) phải bật rõ ADVISOR_DATA_POLICY=cloud.
//    OpenRouter bị CHẶN HẲN cho mô hình chat, kể cả khi bật cloud (chủ quyết định 2026-11-23: số liệu tài chính không đi qua dịch vụ trung gian / model free
//    có thể lưu lời nhắc). Muốn mở lại phải sửa code ở BLOCKED_HOSTS, không bật được bằng biến môi trường. Ngoại lệ duy nhất: checkRouterEndpoint.
//
// 2) MỘT ĐỊNH DẠNG cho cả app: advisor.js / goal-import.js nói định dạng Messages của Anthropic (system, messages có tool_use / tool_result, tools có
//    input_schema). Nhà cung cấp "local" dịch sang API tương thích OpenAI (POST {ADVISOR_LOCAL_URL}/chat/completions) mà Ollama, llama.cpp
//    (llama-server), vLLM, LM Studio, LocalAI đều có, rồi dịch kết quả về đúng hình Messages (content text/tool_use, stop_reason, usage).
//    Nhờ vậy vòng agent, công cụ, phân quyền giữ nguyên khi đổi model; thêm nhà cung cấp mới chỉ cần thêm một client ở đây.
const net=require('net');

// ---------- Chính sách: dữ liệu chỉ đi tới đâu ----------
const BLOCKED_HOSTS=[/(^|\.)openrouter\.ai$/i];

function isPrivateHost(hostname){
  const host=String(hostname||'').replace(/^\[|\]$/g,'').toLowerCase();
  if(!host)return false;
  if(host==='localhost'||host.endsWith('.localhost')||host==='host.docker.internal'||host.endsWith('.ts.net'))return true;
  if(net.isIP(host)===4){
    const [a,b]=host.split('.').map(Number);
    return a===127||a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127);
  }
  if(net.isIP(host)===6)return host==='::1'||/^f[cd][0-9a-f]{2}:/.test(host);   // fc00::/7 (gồm cả Tailscale fd7a:115c:a1e0::/48)
  return !host.includes('.');   // tên một chữ = dịch vụ trong mạng Docker / máy trong LAN, không phân giải ra Internet
}

// {ok, local, reason}: ok=false thì KHÔNG được gửi gì tới địa chỉ này.
function checkEndpoint(url,{allowCloud=false}={}){
  let parsed;
  try{parsed=new URL(String(url||''))}catch{return {ok:false,local:false,reason:`Địa chỉ mô hình AI không hợp lệ: "${String(url||'').slice(0,120)}".`}}
  if(!/^https?:$/.test(parsed.protocol))return {ok:false,local:false,reason:`Địa chỉ mô hình AI phải là http(s): "${parsed.href.slice(0,120)}".`};
  if(BLOCKED_HOSTS.some(pattern=>pattern.test(parsed.hostname)))return {ok:false,local:false,reason:'OpenRouter đã bị tắt: số liệu tài chính không gửi qua dịch vụ trung gian.'};
  if(isPrivateHost(parsed.hostname))return {ok:true,local:true,reason:''};
  if(allowCloud)return {ok:true,local:false,reason:''};
  return {ok:false,local:false,reason:`${parsed.hostname} nằm ngoài mạng riêng. Chính sách hiện tại chỉ gửi dữ liệu tới mô hình AI chạy nội bộ (ADVISOR_DATA_POLICY=local).`};
}

// Bước ĐỊNH TUYẾN (chọn chuyên gia) — ngoại lệ DUY NHẤT với OpenRouter, chủ quyết định 2026-11-23 (nhanh, không cần GPU): chỉ đúng API /alpha/decisions,
// và advisor.redactForRouter luôn che mọi con số, email và tên đã biết (hồ sơ, tài khoản, thẻ, khoản nợ, người trong sổ hiếu hỉ) trước khi gửi;
// không có số liệu nào từ sổ. Máy chủ trong mạng riêng cùng API cũng được. Mọi địa chỉ đám mây khác bị từ chối.
const ROUTER_CLOUD_ENDPOINTS=new Set(['https://openrouter.ai/api/alpha/decisions']);
function checkRouterEndpoint(url){
  let parsed;
  try{parsed=new URL(String(url||''))}catch{return {ok:false,local:false,reason:'Địa chỉ bộ định tuyến không hợp lệ.'}}
  if(!/^https?:$/.test(parsed.protocol))return {ok:false,local:false,reason:'Địa chỉ bộ định tuyến phải là http(s).'};
  if(isPrivateHost(parsed.hostname))return {ok:true,local:true,reason:''};
  if(!parsed.search&&!parsed.username&&ROUTER_CLOUD_ENDPOINTS.has(`${parsed.origin}${parsed.pathname.replace(/\/+$/,'')}`))return {ok:true,local:false,reason:''};
  return {ok:false,local:false,reason:`Bộ định tuyến chỉ được gọi máy trong mạng riêng hoặc ${[...ROUTER_CLOUD_ENDPOINTS].join(', ')}.`};
}

// ---------- Lỗi chung cho mọi nhà cung cấp ----------
class LlmError extends Error{
  constructor(message,{status=0,code='upstream'}={}){super(message);this.name='LlmError';this.status=status;this.code=code}
}
function httpError(status,detail){
  const brief=String(detail||'').replace(/\s+/g,' ').slice(0,200);
  const code=status===401||status===403?'auth':status===429?'rate_limit':[400,404,413,422].includes(status)?'bad_request':'upstream';
  return new LlmError(`Mô hình AI trả lỗi HTTP ${status}${brief?`: ${brief}`:''}`,{status,code});
}

// ---------- Anthropic (đám mây; chỉ khi chính sách cho phép) ----------
function anthropicClient(config){
  const Anthropic=require('@anthropic-ai/sdk');
  let client=null;
  const get=()=>client||(client=new Anthropic({apiKey:config.apiKey||undefined,authToken:config.authToken||undefined,...(config.baseURL?{baseURL:config.baseURL}:{}),maxRetries:2,timeout:240_000}));
  return {
    provider:'anthropic',
    // Đường beta chỉ cần khi dùng fallback phía máy chủ (params.betas); còn lại dùng đường Messages thường.
    stream:(params,{signal}={})=>(params.betas?get().beta.messages:get().messages).stream(params,{signal}),
    create:(params,{signal}={})=>get().messages.create(params,{signal})
  };
}

// ---------- Local LLM qua API tương thích OpenAI ----------
const textOf=content=>typeof content==='string'?content:(Array.isArray(content)?content:[]).filter(block=>block?.type==='text').map(block=>block.text).join('\n');

// Messages (Anthropic) → chat/completions (OpenAI). Bỏ các tham số riêng của Claude (cache_control, output_config, betas, fallbacks, thinking).
function toOpenAI(params){
  const messages=[],system=textOf(params.system);
  if(system)messages.push({role:'system',content:system});
  for(const message of params.messages||[]){
    if(typeof message.content==='string'){messages.push({role:message.role,content:message.content});continue}
    const blocks=Array.isArray(message.content)?message.content:[];
    if(message.role==='assistant'){
      const calls=blocks.filter(block=>block.type==='tool_use').map(block=>({id:block.id,type:'function',function:{name:block.name,arguments:JSON.stringify(block.input??{})}}));
      messages.push({role:'assistant',content:blocks.filter(block=>block.type==='text').map(block=>block.text).join(''),...(calls.length?{tool_calls:calls}:{})});
      continue;
    }
    // Lượt user: kết quả công cụ trước (OpenAI yêu cầu nằm ngay sau lượt gọi công cụ), rồi chữ / ảnh.
    for(const block of blocks.filter(item=>item.type==='tool_result'))messages.push({role:'tool',tool_call_id:block.tool_use_id,content:`${block.is_error?'[LỖI] ':''}${textOf(block.content)}`});
    const parts=blocks.filter(block=>block.type==='text'||block.type==='image').map(block=>block.type==='text'?{type:'text',text:block.text}:{type:'image_url',image_url:{url:`data:${block.source?.media_type};base64,${block.source?.data}`}});
    if(parts.length)messages.push({role:'user',content:parts.every(part=>part.type==='text')?parts.map(part=>part.text).join('\n'):parts});
  }
  const body={model:params.model,messages,max_tokens:params.max_tokens};
  if(params.tools?.length){
    body.tools=params.tools.map(tool=>({type:'function',function:{name:tool.name,description:tool.description||'',parameters:tool.input_schema||{type:'object',properties:{}}}}));
    const choice=params.tool_choice;
    if(choice?.type==='tool')body.tool_choice={type:'function',function:{name:choice.name}};
    else if(choice?.type==='none')body.tool_choice='none';
    else if(choice?.type==='any')body.tool_choice='required';
  }
  return body;
}

// Model suy luận chạy nội bộ (Qwen3, DeepSeek-R1…) hay viết <think>…</think> ngay trong câu trả lời: lọc bỏ, kể cả khi thẻ bị cắt giữa hai đoạn stream.
function createThinkFilter(){
  const OPEN='<think>',CLOSE='</think>';
  const tailOf=(text,tag)=>{for(let size=Math.min(tag.length-1,text.length);size>0;size--)if(tag.startsWith(text.slice(-size)))return size;return 0};
  let buffer='',inside=false;
  return {
    push(chunk){
      buffer+=chunk;let out='';
      for(;;){
        if(inside){const end=buffer.indexOf(CLOSE);if(end<0){buffer=buffer.slice(-(CLOSE.length-1));return out}buffer=buffer.slice(end+CLOSE.length);inside=false;continue}
        const start=buffer.indexOf(OPEN);
        if(start<0){const keep=tailOf(buffer,OPEN);out+=buffer.slice(0,buffer.length-keep);buffer=buffer.slice(buffer.length-keep);return out}
        out+=buffer.slice(0,start);buffer=buffer.slice(start+OPEN.length);inside=true;
      }
    },
    flush(){const rest=inside?'':buffer;buffer='';return rest}
  };
}

// Gom các đoạn stream (hoặc một câu trả lời trọn) thành một message dạng Anthropic.
function createAccumulator(){
  const think=createThinkFilter(),calls=[];let text='',finish=null,usage=null;
  const addCall=(call,fallbackIndex)=>{
    const index=Number.isInteger(call.index)?call.index:fallbackIndex,slot=calls[index]||(calls[index]={id:'',name:'',args:''});
    if(call.id)slot.id=call.id;
    if(call.function?.name&&!slot.name)slot.name=call.function.name;
    const args=call.function?.arguments;
    if(args!==undefined&&args!==null)slot.args+=typeof args==='string'?args:JSON.stringify(args);
  };
  return {
    addChunk(chunk){
      if(chunk.error)throw new LlmError(`Mô hình AI báo lỗi: ${String(chunk.error.message||chunk.error).slice(0,200)}`,{code:'upstream'});
      if(chunk.usage)usage=chunk.usage;
      const choice=chunk.choices?.[0];if(!choice)return '';
      if(choice.finish_reason)finish=choice.finish_reason;
      const delta=choice.delta||{};
      (delta.tool_calls||[]).forEach((call,index)=>addCall(call,calls.length+index));
      if(typeof delta.content!=='string'||!delta.content)return '';
      const visible=think.push(delta.content);text+=visible;return visible;
    },
    addWhole(data){
      if(data.error)throw new LlmError(`Mô hình AI báo lỗi: ${String(data.error.message||data.error).slice(0,200)}`,{code:'upstream'});
      const choice=data.choices?.[0]||{},message=choice.message||{};
      usage=data.usage||null;finish=choice.finish_reason||null;
      (message.tool_calls||[]).forEach((call,index)=>addCall({...call,index},index));
      if(typeof message.content==='string')text+=think.push(message.content);
    },
    message(model){
      text+=think.flush();
      const content=[],visible=text.trim();
      if(visible)content.push({type:'text',text:visible});
      calls.filter(Boolean).forEach((call,index)=>{
        let input={};try{input=call.args?JSON.parse(call.args):{}}catch{input={}}
        if(!input||typeof input!=='object'||Array.isArray(input))input={};
        if(call.name)content.push({type:'tool_use',id:call.id||`call_${index}`,name:call.name,input});
      });
      // Ollama trả finish_reason "stop" cả khi có gọi công cụ: có tool_use là tool_use.
      const stop=content.some(block=>block.type==='tool_use')?'tool_use':finish==='length'?'max_tokens':'end_turn';
      return {role:'assistant',model,content,stop_reason:stop,usage:{input_tokens:usage?.prompt_tokens||0,output_tokens:usage?.completion_tokens||0,cache_read_input_tokens:0}};
    }
  };
}

async function* sseData(body){
  const decoder=new TextDecoder();let buffer='';
  for await(const chunk of body){
    buffer+=decoder.decode(chunk,{stream:true});
    for(let index=buffer.indexOf('\n');index>=0;index=buffer.indexOf('\n')){
      const line=buffer.slice(0,index).replace(/\r$/,'');buffer=buffer.slice(index+1);
      if(line.startsWith('data:'))yield line.slice(5).trim();
    }
  }
  if(buffer.startsWith('data:'))yield buffer.slice(5).trim();
}

function localClient(config){
  const base=String(config.baseURL).replace(/\/+$/,''),timeoutMs=config.timeoutMs||300_000;
  const headers={'Content-Type':'application/json',...(config.apiKey?{Authorization:`Bearer ${config.apiKey}`}:{})};
  const failure=(error,signal)=>{
    if(error instanceof LlmError)return error;
    if(signal?.aborted||error?.name==='AbortError')return Object.assign(new Error('Đã hủy.'),{name:'AbortError'});
    if(error?.name==='TimeoutError')return new LlmError(`Mô hình AI nội bộ trả lời quá ${Math.round(timeoutMs/1000)} giây. Máy chạy mô hình có thể đang quá tải; thử câu hỏi ngắn hơn hoặc model nhỏ hơn.`,{code:'timeout'});
    return new LlmError(`Không kết nối được tới mô hình AI nội bộ (${base}). Kiểm tra máy chạy mô hình đã bật và cùng mạng với app.`,{code:'network'});
  };
  async function post(body,signal){
    const combined=AbortSignal.any([AbortSignal.timeout(timeoutMs),...(signal?[signal]:[])]);
    try{
      const response=await fetch(`${base}/chat/completions`,{method:'POST',headers,body:JSON.stringify(body),signal:combined});
      if(!response.ok)throw httpError(response.status,await response.text().catch(()=>''));
      return response;
    }catch(error){throw failure(error,signal)}
  }
  return {
    provider:'local',
    stream(params,{signal}={}){
      const listeners=[];
      const done=(async()=>{
        const response=await post({...toOpenAI(params),stream:true,stream_options:{include_usage:true}},signal),acc=createAccumulator();
        try{
          for await(const data of sseData(response.body)){
            if(!data||data==='[DONE]'){if(data==='[DONE]')break;continue}
            let chunk;try{chunk=JSON.parse(data)}catch{continue}
            const visible=acc.addChunk(chunk);
            if(visible)for(const listener of listeners)listener(visible);
          }
        }catch(error){throw failure(error,signal)}
        return acc.message(params.model);
      })();
      done.catch(()=>{});   // lỗi được báo qua finalMessage(); tránh "unhandled rejection" nếu chưa ai đợi
      const handle={on(event,listener){if(event==='text')listeners.push(listener);return handle},finalMessage:()=>done};
      return handle;
    },
    async create(params,{signal}={}){
      const response=await post({...toOpenAI(params),stream:false},signal),acc=createAccumulator();
      let data;try{data=await response.json()}catch(error){throw failure(error,signal)}
      acc.addWhole(data);return acc.message(params.model);
    }
  };
}

// Client theo cấu hình đã kiểm (advisor.loadConfig). Kiểm lại chính sách lần nữa ngay tại đây: không có đường nào gửi đi mà chưa qua checkEndpoint.
function createLlm(config){
  if(!config?.enabled)throw new LlmError(config?.disabledReason||'Cố vấn AI đang tắt.',{code:'not_configured',status:503});
  const allowed=checkEndpoint(config.baseURL,{allowCloud:config.policy==='cloud'});
  if(!allowed.ok)throw new LlmError(allowed.reason,{code:'not_configured',status:503});
  if(config.provider==='local')return localClient(config);
  if(config.provider==='anthropic')return anthropicClient(config);
  throw new LlmError(`Nhà cung cấp mô hình AI không hỗ trợ: ${config.provider}`,{code:'not_configured',status:503});
}

module.exports={createLlm,checkEndpoint,checkRouterEndpoint,isPrivateHost,LlmError,toOpenAI,createThinkFilter,createAccumulator,BLOCKED_HOSTS};
