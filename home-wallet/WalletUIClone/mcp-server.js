// Máy chủ MCP của Home Wallet (Streamable HTTP + OAuth), chạy như một dịch vụ riêng cạnh wallet-ui. Chạy: node mcp-server.js
//
// Phân quyền (giống cố vấn): máy chủ này KHÔNG có token Firefly và không tự đọc dữ liệu tài chính. Mỗi kết nối (grant) gắn với một email Home Wallet; khi cần dữ liệu, nó gọi API của wallet-ui
// bằng một phiên đăng nhập RIÊNG (hết hạn sau vài giờ, tự cấp lại) mang đúng quyền xem đã chụp lúc cấp kết nối, nên chủ/không chủ, hồ sơ, nhóm, quỹ riêng... vẫn do server.js quyết ở một chỗ.
// Token MCP gửi cho nền tảng chat KHÔNG phải phiên web: lộ token chỉ cho phép làm những gì các công cụ MCP cho phép (mặc định chỉ đọc), thu hồi bằng `mcp-admin.js revoke`.
// Mạng: giống wallet-ui, chỉ nghe trên 127.0.0.1 và địa chỉ Tailscale (xem docker-compose). Đưa ra internet cho claude.ai/ChatGPT là quyết định riêng của chủ máy, xem MCP.md.
const http=require('http');
const {openDatabase}=require('./db');
const auth=require('./auth');
const {openMcpStore}=require('./mcp-store');
const {createProtocol,failure,CODE}=require('./mcp-protocol');
const tools=require('./mcp-tools');
const {createOAuth}=require('./mcp-oauth');
const {createReader,plain}=require('./advisor-reader');
const actions=require('./advisor-actions');
const {parsePrivacyConfig,resolvePrivacy,loadDbSecrets}=require('./mcp-privacy');
const {createSharedAliasPool,parseSharedAliasConfig}=require('./shared-aliases');
const aliasLinks=require('./alias-links');

const SERVER_INFO={name:'personal-homewallet',title:'Home Wallet',version:'1.0.0'};
const LOOPBACK=new Set(['localhost','127.0.0.1','[::1]']);
const list=value=>String(value||'').split(',').map(item=>item.trim()).filter(Boolean);

function loadConfig(env=process.env){
  const wallet=new URL(env.WALLET_UI_URL||'http://wallet-ui:8080');
  const dbFile=env.WALLET_DB_FILE||'/data/db/wallet-ui.db';
  return {
    // Chạy trực tiếp ngoài Docker thì chỉ nghe loopback; docker-compose đặt MCP_BIND=0.0.0.0 (trong container) và tự giới hạn cổng công bố ra máy chủ.
    port:Number(env.PORT)||8090,bind:env.MCP_BIND||'127.0.0.1',walletHost:wallet.hostname,walletPort:Number(wallet.port)||80,walletHostHeader:env.WALLET_UI_HOST_HEADER||'localhost',
    dbFile,
    allowedHosts:new Set(list(env.ALLOWED_HOSTS||'localhost,127.0.0.1,[::1]').map(item=>item.toLowerCase())),
    allowedOrigins:new Set(list(env.MCP_ALLOWED_ORIGINS||'https://claude.ai,https://claude.com,https://chatgpt.com').map(item=>item.toLowerCase())),
    publicUrl:(env.MCP_PUBLIC_URL||'').replace(/\/+$/,'')||null,redirectUris:list(env.MCP_REDIRECT_URIS),
    ratePerMinute:Number(env.MCP_RATE_PER_MINUTE)||60,sessionTtlMs:6*3600_000,timeZone:env.TZ||'Asia/Ho_Chi_Minh',
    // Có proxy tin cậy đứng trước (vd. Tailscale Funnel, Caddy) và proxy đó ghi X-Forwarded-For: đặt MCP_TRUST_PROXY=1 để giới hạn số lần nhập sai mã ghép nối theo IP thật của người gọi.
    // Không đặt thì dùng địa chỉ kết nối TCP; sau cổng Docker đó thường là một địa chỉ chung cho mọi người gọi, nên giới hạn theo địa chỉ thực chất thành giới hạn chung.
    trustProxy:env.MCP_TRUST_PROXY==='1',
    privacy:parsePrivacyConfig(env),
    // Bảng bí danh chung của comm-radar: cấu hình chính ở Cài đặt › Bí danh (wallet-ui.db, xem alias-links.js).
    // Đây là cách cũ bằng biến môi trường, chỉ dùng khi trang Cài đặt chưa điền; null = không có.
    sharedAliases:parseSharedAliasConfig(env,{dbFile})
  };
}

// Phiên Home Wallet riêng cho từng kết nối: cấp trong bảng auth_sessions của wallet-ui, giữ trong bộ nhớ, tự cấp lại khi gần hết hạn.
function createWalletSessions({appStore,ttlMs}){
  const live=new Map();
  return {
    cookieFor(grant){
      const hit=live.get(grant.id);
      if(hit&&hit.expiresAt-Date.now()>10*60_000)return `homewallet_session=${hit.raw}`;
      const raw=auth.newSessionToken(),expiresAt=Date.now()+ttlMs;
      appStore.createAuthSession({tokenHash:auth.hash(raw),email:grant.email,owner:grant.owner,profileIds:grant.profileIds,expiresAt:new Date(expiresAt).toISOString()});
      if(hit)appStore.deleteAuthSession(auth.hash(hit.raw));
      live.set(grant.id,{raw,expiresAt});
      return `homewallet_session=${raw}`;
    },
    // wallet-ui từ chối một phiên CHƯA hết hạn nghĩa là có người đã xóa nó (vd. "Đăng xuất mọi thiết bị" xóa mọi phiên của email).
    wasKilled(grant){const hit=live.get(grant.id);return Boolean(hit)&&hit.expiresAt>Date.now()},
    forget(grantId){const hit=live.get(grantId);if(hit){try{appStore.deleteAuthSession(auth.hash(hit.raw))}catch{}live.delete(grantId)}}
  };
}

function createRateLimiter(perMinute){
  const hits=new Map();
  return {take(key,now=Date.now()){
    const recent=(hits.get(key)||[]).filter(time=>now-time<60_000);
    if(recent.length>=perMinute){hits.set(key,recent);return false}
    recent.push(now);hits.set(key,recent);return true;
  }};
}

function createMcpApp({config=loadConfig(),store,sessions,proposalStore=actions.createProposalStore(),sharedAliases=null,appStore=null}){
  const protocol=createProtocol({serverInfo:SERVER_INFO,instructions:tools.INSTRUCTIONS});
  // Bộ đọc bảng chung: truyền sẵn (kiểm thử) hoặc theo cấu hình hiện tại (Cài đặt › Bí danh thắng biến môi trường cũ).
  const pool=createSharedAliasPool();
  const sharedNow=()=>sharedAliases||pool.forConfig(aliasLinks.sharedConfig(appStore,{dbFile:config.dbFile,envConfig:config.sharedAliases}).config);
  // Bí danh khi gửi ra AI: lớp 0 = hồ sơ / người liên quan đã nối mã người, 1 = bảng chung theo tên, 2 = bí danh riêng (trang Cài đặt thắng MCP_MEMBER_ALIASES), 3 = tên thật.
  async function aliasPrivacy(privacy){
    const shared=sharedNow();
    const snap=shared?(shared.snapshot?await shared.snapshot():{aliases:await shared.get(),entries:[],moved:{}}):{aliases:{},entries:[],moved:{}};
    let linked={},own={},related={};
    if(appStore){
      try{({linked,own}=aliasLinks.guardInputs(appStore,snap))}catch(error){console.error(`mcp aliases: ${error.message}`)}
      // Người liên quan (vay nợ, hiếu hỉ) đã nối mã người: dùng bí danh của người đó.
      try{related=aliasLinks.relatedGuard(appStore,{...snap,giftPeople:appStore.giftPeopleAll?.()||[]})}catch(error){console.error(`mcp related aliases: ${error.message}`)}
    }
    return {...privacy,sharedAliases:snap.aliases,linkedAliases:linked,relatedAliases:related,aliases:{...(privacy.aliases||{}),...own}};
  }
  const limiter=createRateLimiter(config.ratePerMinute);
  const dateFormat=new Intl.DateTimeFormat('en-CA',{timeZone:config.timeZone,year:'numeric',month:'2-digit',day:'2-digit'});
  const todayLocal=()=>dateFormat.format(new Date());

  // ---- HTTP tiện ích ----
  const allowedOrigin=(origin,req)=>{
    let url;try{url=new URL(origin)}catch{return false}
    return url.host.toLowerCase()===String(req.headers.host||'').toLowerCase()||LOOPBACK.has(url.hostname)||config.allowedOrigins.has(url.origin.toLowerCase());
  };
  function baseUrl(req){
    if(config.publicUrl)return config.publicUrl;
    const proto=String(req.headers['x-forwarded-proto']||'').split(',')[0].trim()==='https'?'https':'http';
    return `${proto}://${req.headers.host}`;
  }
  function send(res,status,contentType,body,headers={}){
    const payload=Buffer.from(body??'');
    res.writeHead(status,{'Content-Type':contentType,'Content-Length':payload.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers});
    res.end(payload);
  }
  const json=(res,status,body,headers)=>send(res,status,'application/json; charset=utf-8',JSON.stringify(body),headers);
  const html=(res,status,body)=>send(res,status,'text/html; charset=utf-8',body,{'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",'X-Frame-Options':'DENY','Referrer-Policy':'no-referrer'});
  async function readBody(req,limit){
    const chunks=[];let size=0;
    for await(const chunk of req){size+=chunk.length;if(size>limit)throw Object.assign(new Error('Dữ liệu quá lớn.'),{status:413});chunks.push(chunk)}
    return Buffer.concat(chunks).toString('utf8');
  }
  const readJson=async(req,limit=64_000)=>{try{const value=JSON.parse(await readBody(req,limit)||'{}');return value&&typeof value==='object'?value:{}}catch(error){throw error.status?error:Object.assign(new Error('JSON không hợp lệ.'),{status:400})}};
  async function readForm(req){
    const type=String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase();
    if(type==='application/json'){const body=await readJson(req);return Object.fromEntries(Object.entries(body).map(([key,value])=>[key,typeof value==='string'?value:String(value??'')]))}
    return Object.fromEntries(new URLSearchParams(await readBody(req,64_000)));
  }
  // Địa chỉ người gọi: phần tử CUỐI của X-Forwarded-For là địa chỉ do proxy tin cậy (chặng gần nhất) ghi; các phần tử trước do client tự khai nên không dùng.
  function clientAddress(req){
    if(config.trustProxy){const hops=String(req.headers['x-forwarded-for']||'').split(',').map(item=>item.trim()).filter(Boolean);if(hops.length)return hops.at(-1)}
    return req.socket.remoteAddress||'unknown';
  }
  const oauth=createOAuth({store,redirectUris:config.redirectUris});
  const helpers={json,html,readForm,readJson,baseUrl,address:clientAddress};

  // ---- Chạy công cụ cho một kết nối ----
  const scopeFilterFor=grant=>{
    if(!grant.allowedScopes)return null;
    const wanted=new Set(grant.allowedScopes.map(item=>plain(item)));
    return item=>wanted.has(plain(item.id))||wanted.has(plain(item.name));
  };
  async function callTool(grant,name,args,privacy){
    if(!limiter.take(grant.id))return {content:`Quá nhiều lượt gọi công cụ (tối đa ${config.ratePerMinute} mỗi phút). Hãy đợi một lát rồi thử lại.`,isError:true};
    const started=Date.now();
    let result;
    try{
      // Kết nối MCP không có "hồ sơ đang xem": công cụ đọc không truyền scope dùng phạm vi mặc định của kết nối (đặt bằng mcp-admin --default), mặc định là nhóm gia đình.
      // Chế độ riêng tư: hồ sơ đã nối mã → bảng bí danh chung (comm-radar) → bí danh riêng của ví → tên thật.
      if(privacy?.strict)privacy=await aliasPrivacy(privacy);
      const run=()=>{
        const reader=createReader({host:config.walletHost,port:config.walletPort,hostHeader:config.walletHostHeader,cookieHeader:sessions.cookieFor(grant),scopeFilter:scopeFilterFor(grant),defaultScope:grant.defaultScope||'auto'});
        const dbSecrets=privacy?.strict?loadDbSecrets(config.dbFile):null;
        return tools.runTool(name,args,{reader,today:todayLocal(),proposals:{store:proposalStore,email:grant.id},privacy,dbSecrets,grantEmail:grant.email});
      };
      result=await run();
      const service=grant.via==='service';
      // Token dịch vụ: phiên bị xóa (đăng xuất mọi thiết bị, đặt lại mật khẩu) thì cấp phiên mới và thử lại một lần, KHÔNG thu hồi token.
      if(service&&result.code==='unauthenticated'){
        sessions.forget(grant.id);
        result=await run();
        if(result.code==='unauthenticated'){
          sessions.forget(grant.id);
          result={isError:true,content:'Ví từ chối phiên của token dịch vụ này (phiên mới cũng bị từ chối). Kiểm tra email tạo token còn là tài khoản Home Wallet hợp lệ, rồi thử lại; token vẫn còn hiệu lực.',detail:'service_session_rejected'};
        }
      }else if(result.code==='unauthenticated'&&sessions.wasKilled(grant)){
        store.revoke({id:grant.id},'session_killed');sessions.forget(grant.id);
        result={isError:true,content:'Quyền truy cập của kết nối này đã bị thu hồi vì phiên Home Wallet của tài khoản đã bị đăng xuất. Hãy tạo kết nối mới (mcp-admin.js).'};
      }
    }catch(error){
      console.error(`mcp tool ${name}: ${error.message}`);
      result={isError:true,content:'Không chạy được công cụ lúc này. Thử lại sau.'};
    }
    try{store.audit({grant,tool:name,scope:result.scopeName,ok:!result.isError,ms:Date.now()-started,detail:result.detail});store.touch(grant.id)}catch(error){console.error(`mcp audit: ${error.message}`)}
    return result;
  }

  async function mcpEndpoint(req,res){
    const base=baseUrl(req),challenge=`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`;
    const bearer=/^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization||''))?.[1];
    const found=bearer?store.authenticate(bearer):null;
    if(!found)return json(res,401,failure(null,CODE.request,'Cần token hợp lệ (header Authorization: Bearer ...).'),{'WWW-Authenticate':`Bearer ${challenge}${bearer?', error="invalid_token"':''}`});
    // GET (luồng SSE do server khởi tạo) và DELETE (đóng phiên) không có nghĩa khi không giữ phiên: 405 theo đặc tả.
    if(req.method!=='POST')return json(res,405,failure(null,CODE.method,'Endpoint này chỉ nhận POST.'),{Allow:'POST'});
    if(String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase()!=='application/json')return json(res,415,failure(null,CODE.request,'Content-Type phải là application/json.'));
    let body;
    try{body=JSON.parse(await readBody(req,1_000_000))}
    catch(error){return json(res,error.status||400,failure(null,error.status===413?CODE.request:CODE.parse,error.status===413?'Dữ liệu quá lớn.':'JSON không hợp lệ.'))}
    const {grant}=found,privacy=resolvePrivacy(config.privacy,grant);
    const reply=await protocol.handle({body,headers:req.headers,context:{
      instructions:()=>tools.instructionsFor(privacy),
      tools:()=>tools.toolsFor(grant,privacy),hasTool:name=>tools.hasTool(grant,name,privacy),callTool:(name,args)=>callTool(grant,name,args,privacy),
      prompts:()=>tools.promptList(grant,privacy),getPrompt:(name,args)=>tools.promptGet(grant,name,args,privacy)
    }});
    if(!reply.body){res.writeHead(reply.status,{'Cache-Control':'no-store'});return res.end()}
    return json(res,reply.status,reply.body);
  }

  async function handler(req,res){
    try{
      const url=new URL(req.url,'http://localhost'),host=String(req.headers.host||'').toLowerCase().replace(/:\d+$/,'');
      // Chống DNS rebinding (đặc tả MCP bắt buộc): Host phải nằm trong danh sách và Origin (nếu có) phải hợp lệ.
      if(!config.allowedHosts.has(host))return json(res,403,{error:'forbidden_host',message:'Host không được phép (xem ALLOWED_HOSTS).'});
      const origin=req.headers.origin;
      if(origin){
        if(!allowedOrigin(origin,req))return json(res,403,failure(null,CODE.request,'Origin không được phép.'));
        res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');res.setHeader('Access-Control-Expose-Headers','WWW-Authenticate');
      }
      if(req.method==='OPTIONS'){
        res.writeHead(204,{'Access-Control-Allow-Methods':'GET, POST, DELETE, OPTIONS','Access-Control-Allow-Headers':String(req.headers['access-control-request-headers']||'Authorization, Content-Type, MCP-Protocol-Version, Mcp-Method, Mcp-Name'),'Access-Control-Max-Age':'600'});
        return res.end();
      }
      if(url.pathname==='/healthz'&&req.method==='GET')return json(res,200,{ok:true});
      if(url.pathname==='/mcp')return await mcpEndpoint(req,res);
      if(await oauth.handle(req,res,url,helpers))return;
      return json(res,404,{error:'not_found'});
    }catch(error){
      if(error.status&&error.status<500)return json(res,error.status,{error:'bad_request',message:error.message});
      console.error(`mcp: ${error.stack||error.message}`);
      if(!res.headersSent)return json(res,500,{error:'internal_error'});
      res.end();
    }
  }
  return {handler,oauth,proposalStore};
}

function start(){
  const config=loadConfig(),appStore=openDatabase(config.dbFile),store=openMcpStore(config.dbFile);
  const sessions=createWalletSessions({appStore,ttlMs:config.sessionTtlMs});
  store.purge();
  const app=createMcpApp({config,store,sessions,appStore}),server=http.createServer(app.handler);
  const timer=setInterval(()=>{try{store.purge()}catch(error){console.error(`mcp purge: ${error.message}`)}},6*3600_000);timer.unref();
  server.listen(config.port,config.bind,()=>console.log(`Home Wallet MCP listening on ${config.bind}:${config.port} (wallet-ui ${config.walletHost}:${config.walletPort}, privacy: ${config.privacy.mode}, bảng bí danh chung: ${aliasLinks.sharedConfig(appStore,{dbFile:config.dbFile,envConfig:config.sharedAliases}).source||'tắt'}, hosts: ${[...config.allowedHosts].join(', ')})`));
  const stop=()=>{clearInterval(timer);server.close(()=>{try{store.close()}catch{}process.exit(0)});setTimeout(()=>process.exit(0),3000).unref()};
  process.on('SIGTERM',stop);process.on('SIGINT',stop);
}

if(require.main===module)start();

module.exports={createMcpApp,createWalletSessions,createRateLimiter,loadConfig,SERVER_INFO};
