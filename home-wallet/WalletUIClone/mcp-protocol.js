// Giao thức MCP (JSON-RPC 2.0) cho Streamable HTTP, không phụ thuộc thư viện ngoài. Hỗ trợ cả hai "thời đại" của đặc tả cùng lúc, trên cùng một endpoint:
//   - Hiện đại (2026-07-28): không có initialize/phiên; mỗi request mang phiên bản + thông tin client trong params._meta, kèm header MCP-Protocol-Version / Mcp-Method / Mcp-Name
//     (server PHẢI đối chiếu header với nội dung, lệch thì 400 + lỗi -32020).
//   - Cũ (2025-03-26 … 2025-11-25): mở đầu bằng initialize. Máy chủ này không giữ phiên (không cấp Mcp-Session-Id) vì mọi request đã tự mang đủ thông tin xác thực.
// Lớp này không biết gì về tài chính: công cụ, lời nhắc và cách chạy được truyền vào qua `context` (xem mcp-server.js).
const MODERN='2026-07-28',LEGACY=['2025-11-25','2025-06-18','2025-03-26'],SUPPORTED=[MODERN,...LEGACY];
const META='io.modelcontextprotocol/';
const CODE={parse:-32700,request:-32600,method:-32601,params:-32602,internal:-32603,headerMismatch:-32020,unsupportedVersion:-32022};
const CACHE={ttlMs:300_000,cacheScope:'private'};

class RpcError extends Error{
  constructor(code,message,{status=200,data}={}){super(message);this.code=code;this.status=status;this.data=data}
}
const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const failure=(id,code,message,data)=>({jsonrpc:'2.0',id:id??null,error:{code,message,...(data!==undefined?{data}:{})}});
// Mcp-Name có thể được mã hóa Base64 khi chứa ký tự ngoài ASCII: =?base64?...?=
const decodeHeader=value=>{const match=/^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(String(value));return match?Buffer.from(match[1],'base64').toString('utf8'):String(value)};

function createProtocol({serverInfo,instructions,capabilities={tools:{listChanged:false},prompts:{listChanged:false}}}){
  const modernOnlyResult=(result,modern)=>modern?{resultType:'complete',...result,_meta:{...(result._meta||{}),[`${META}serverInfo`]:{name:serverInfo.name,version:serverInfo.version}}}:result;

  function mismatch(message){return new RpcError(CODE.headerMismatch,message,{status:400})}
  function unsupported(requested){return new RpcError(CODE.unsupportedVersion,'Phiên bản giao thức không được hỗ trợ.',{status:400,data:{supported:SUPPORTED,requested:String(requested)}})}

  // Kiểm request hiện đại: header phải có, khớp _meta và khớp phương thức/tên trong thân.
  function validateModern(message,params,headers){
    const header=headers['mcp-protocol-version'],declared=params._meta?.[`${META}protocolVersion`];
    if(!header)throw mismatch('Thiếu header MCP-Protocol-Version.');
    if(declared===undefined)throw new RpcError(CODE.params,`Thiếu _meta["${META}protocolVersion"].`,{status:400});
    if(String(declared)!==String(header))throw mismatch(`MCP-Protocol-Version "${header}" không khớp phiên bản trong _meta "${declared}".`);
    if(declared!==MODERN)throw unsupported(declared);
    if(headers['mcp-method']!==message.method)throw mismatch(`Mcp-Method "${headers['mcp-method']??''}" không khớp phương thức "${message.method}".`);
    if(['tools/call','prompts/get','resources/read'].includes(message.method)){
      const body=message.method==='resources/read'?params.uri:params.name,named=headers['mcp-name'];
      if(named===undefined||decodeHeader(named)!==String(body))throw mismatch(`Mcp-Name không khớp "${body}".`);
    }
  }

  async function dispatch(message,params,modern,context){
    const activeInstructions=typeof context?.instructions==='function'?context.instructions():instructions;
    switch(message.method){
      case 'initialize':{
        const requested=String(params.protocolVersion||'');
        return {protocolVersion:LEGACY.includes(requested)?requested:LEGACY[0],capabilities,serverInfo,...(activeInstructions?{instructions:activeInstructions}:{})};
      }
      case 'ping':return {};
      case 'server/discover':return modernOnlyResult({supportedVersions:SUPPORTED,capabilities,...(activeInstructions?{instructions:activeInstructions}:{}),...CACHE},modern);
      case 'tools/list':return modernOnlyResult({tools:context.tools(),...(modern?CACHE:{})},modern);
      case 'prompts/list':return modernOnlyResult({prompts:context.prompts(),...(modern?CACHE:{})},modern);
      case 'tools/call':{
        if(typeof params.name!=='string'||!params.name)throw new RpcError(CODE.params,'Thiếu tên công cụ.');
        if(!context.hasTool(params.name))throw new RpcError(CODE.params,`Không có công cụ "${params.name.slice(0,80)}".`);
        if(params.arguments!==undefined&&!isObject(params.arguments))throw new RpcError(CODE.params,'arguments phải là một đối tượng.');
        const result=await context.callTool(params.name,params.arguments||{});
        return modernOnlyResult({content:[{type:'text',text:String(result.content)}],isError:Boolean(result.isError)},modern);
      }
      case 'prompts/get':{
        if(typeof params.name!=='string'||!params.name)throw new RpcError(CODE.params,'Thiếu tên lời nhắc.');
        const prompt=context.getPrompt(params.name,isObject(params.arguments)?params.arguments:{});
        if(!prompt)throw new RpcError(CODE.params,`Không có lời nhắc "${params.name.slice(0,80)}".`);
        return modernOnlyResult(prompt,modern);
      }
      default:
        // Đặc tả hiện đại: phương thức không có thì HTTP 404 kèm -32601 (để phân biệt với máy chủ HTTP+SSE cũ).
        throw new RpcError(CODE.method,`Phương thức "${String(message.method).slice(0,80)}" không được hỗ trợ.`,{status:modern?404:200});
    }
  }

  async function handleOne(message,headers,context){
    if(!isObject(message)||message.jsonrpc!=='2.0')return {status:400,body:failure(null,CODE.request,'Không phải thông điệp JSON-RPC 2.0.')};
    // Thông điệp không có method là phản hồi từ client (máy chủ này không gửi yêu cầu nào cho client): nhận và bỏ qua.
    if(typeof message.method!=='string')return {status:202};
    const params=isObject(message.params)?message.params:{},isNotification=message.id===undefined;
    // Thông báo (vd. notifications/initialized, notifications/cancelled): nhận, không làm gì.
    if(isNotification)return {status:202};
    try{
      let modern=false;
      if(message.method!=='initialize'){
        const header=headers['mcp-protocol-version'],declared=params._meta?.[`${META}protocolVersion`];
        modern=declared!==undefined||(typeof header==='string'&&header>=MODERN);
        if(modern)validateModern(message,params,headers);
        else if(header!==undefined&&!LEGACY.includes(String(header)))throw unsupported(header);
      }
      const result=await dispatch(message,params,modern,context);
      return {status:200,body:{jsonrpc:'2.0',id:message.id,result}};
    }catch(error){
      if(error instanceof RpcError)return {status:error.status,body:failure(message.id,error.code,error.message,error.data)};
      console.error(`mcp: ${message.method}: ${error.stack||error.message}`);
      return {status:500,body:failure(message.id,CODE.internal,'Lỗi nội bộ của máy chủ MCP.')};
    }
  }

  // body: JSON đã parse (một thông điệp, hoặc mảng — chỉ bản 2025-03-26 cho phép gộp). Trả {status, body?}.
  async function handle({body,headers,context}){
    if(Array.isArray(body)){
      if(!body.length)return {status:400,body:failure(null,CODE.request,'Mảng thông điệp rỗng.')};
      const out=[];
      for(const item of body){const reply=await handleOne(item,headers,context);if(reply.body)out.push(reply.body)}
      return out.length?{status:200,body:out}:{status:202};
    }
    return handleOne(body,headers,context);
  }
  return {handle};
}

module.exports={createProtocol,RpcError,failure,CODE,MODERN,LEGACY,SUPPORTED,META};
