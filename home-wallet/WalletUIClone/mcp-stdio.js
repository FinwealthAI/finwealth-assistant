#!/usr/bin/env node
// Cầu nối stdio → MCP HTTP, cho ứng dụng chỉ chạy được máy chủ MCP cục bộ qua stdio (Claude Desktop, Cursor, Windsurf, Zed, Cline...).
// Không chứa logic tài chính và không có phụ thuộc: đọc từng dòng JSON-RPC từ stdin, POST tới máy chủ MCP kèm token, ghi phản hồi ra stdout (log ở stderr).
//   WALLET_MCP_TOKEN  (bắt buộc) token tạo bằng `mcp-admin.js token`
//   WALLET_MCP_URL    mặc định http://127.0.0.1:8082/mcp
// Hỗ trợ cả hai kiểu giao thức: client hiện đại (siêu dữ liệu trong _meta) và client cũ (initialize); bổ sung giúp các header MCP-Protocol-Version/Mcp-Method/Mcp-Name mà HTTP yêu cầu.
const readline=require('readline');

const URL_=process.env.WALLET_MCP_URL||'http://127.0.0.1:8082/mcp',TOKEN=process.env.WALLET_MCP_TOKEN||'';
const META='io.modelcontextprotocol/';
let negotiated=null; // phiên bản cũ đã thỏa thuận qua initialize, để gắn header cho các request sau
if(!TOKEN){console.error('Thiếu WALLET_MCP_TOKEN (tạo bằng: docker exec -it wallet_mcp node mcp-admin.js token --email ...).');process.exit(2)}

const write=message=>process.stdout.write(`${JSON.stringify(message)}\n`);
const rpcError=(id,message)=>({jsonrpc:'2.0',id:id??null,error:{code:-32603,message}});
// Giá trị header phải là ASCII in được; nếu không (hoặc trùng dấu hiệu mã hóa) thì mã hóa Base64 theo đặc tả.
const headerValue=value=>/^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(value)&&!/^=\?base64\?.*\?=$/.test(value)?value:`=?base64?${Buffer.from(value,'utf8').toString('base64')}?=`;

function headersFor(message){
  const headers={'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:`Bearer ${TOKEN}`};
  if(!message||typeof message.method!=='string')return headers;
  const params=message.params&&typeof message.params==='object'?message.params:{},declared=params._meta?.[`${META}protocolVersion`];
  if(declared){
    headers['MCP-Protocol-Version']=String(declared);headers['Mcp-Method']=message.method;
    const name=message.method==='resources/read'?params.uri:['tools/call','prompts/get'].includes(message.method)?params.name:undefined;
    if(name!==undefined)headers['Mcp-Name']=headerValue(String(name));
  }else if(message.method!=='initialize'&&negotiated)headers['MCP-Protocol-Version']=negotiated;
  return headers;
}
// Phản hồi có thể là JSON hoặc luồng SSE (máy chủ này luôn trả JSON, nhưng cầu nối không nên hỏng nếu sau này đổi).
function parseBody(contentType,text){
  if(!text.trim())return null;
  if(/text\/event-stream/.test(contentType)){
    const messages=[...text.matchAll(/^data: ?(.*)$/gm)].map(match=>{try{return JSON.parse(match[1])}catch{return null}}).filter(Boolean);
    return messages.find(item=>item&&(item.result!==undefined||item.error!==undefined))||null;
  }
  return JSON.parse(text);
}

async function forward(line){
  let message;
  try{message=JSON.parse(line)}catch{return write(rpcError(null,'Dòng không phải JSON hợp lệ.'))}
  const first=Array.isArray(message)?message[0]:message,id=Array.isArray(message)?null:message?.id;
  try{
    const response=await fetch(URL_,{method:'POST',headers:headersFor(first),body:line,signal:AbortSignal.timeout(180_000)});
    if(response.status===202)return;
    const text=await response.text();
    let body;try{body=parseBody(response.headers.get('content-type')||'',text)}catch{body=null}
    if(response.status===401)return id!==undefined&&write(rpcError(id,'Máy chủ Home Wallet MCP từ chối token (sai, hết hạn hoặc đã bị thu hồi). Tạo token mới bằng mcp-admin.js.'));
    if(!body)return id!==undefined&&write(rpcError(id,`Máy chủ Home Wallet MCP trả HTTP ${response.status} không có nội dung hợp lệ.`));
    if(first?.method==='initialize'&&body.result?.protocolVersion)negotiated=body.result.protocolVersion;
    write(body);
  }catch(error){
    console.error(`homewallet-mcp: ${error.message}`);
    if(id!==undefined)write(rpcError(id,`Không kết nối được máy chủ Home Wallet MCP (${URL_}): ${error.message}`));
  }
}

const pending=new Set();
const input=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
input.on('line',line=>{if(!line.trim())return;const task=forward(line).finally(()=>pending.delete(task));pending.add(task)});
input.on('close',()=>Promise.allSettled([...pending]).then(()=>process.exit(0)));
