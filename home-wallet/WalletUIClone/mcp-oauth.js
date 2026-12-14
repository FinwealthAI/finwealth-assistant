// OAuth 2.1 cho các nền tảng chat chỉ nối được MCP từ xa bằng OAuth (claude.ai, ChatGPT...): metadata (RFC 9728 + RFC 8414), đăng ký động (RFC 7591), mã cấp quyền + PKCE S256,
// access token 1 giờ + refresh token xoay vòng, thu hồi (RFC 7009), tham số iss (RFC 9207) và tham số resource (RFC 8707).
//
// Khác biệt có chủ đích so với một máy chủ OAuth thông thường: KHÔNG có đăng nhập bằng mật khẩu trên mạng. Trang cấp quyền chỉ chấp nhận "mã ghép nối" dùng một lần, 10 phút,
// do chủ máy chủ tạo bằng lệnh `node mcp-admin.js pair ...` (quyền ghi, danh sách hồ sơ được xem... được chọn lúc tạo mã). Nên dù URL này được đưa ra internet, người lạ không có gì để thử mật khẩu,
// chỉ có thể đoán mã 50-bit trong 10 phút dưới giới hạn số lần thử.
const crypto=require('crypto');
const auth=require('./auth');

const DEFAULT_REDIRECTS=['https://claude.ai/api/mcp/auth_callback','https://claude.com/api/mcp/auth_callback','https://chatgpt.com/connector_platform_oauth_redirect','https://platform.openai.com/apps-manage/oauth'];
const DEFAULT_CLIENT_ID_HOSTS=['claude.ai','claude.com','chatgpt.com','openai.com'];
const LOOPBACK=new Set(['localhost','127.0.0.1','[::1]']);
const CODE_TTL_MS=120_000;
const b64url=buffer=>buffer.toString('base64url');
const sha256=value=>crypto.createHash('sha256').update(value).digest();
const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

function createOAuth({store,redirectUris=[],clientIdHosts=DEFAULT_CLIENT_ID_HOSTS,resourcePath='/mcp'}){
  const allowedRedirects=new Set([...DEFAULT_REDIRECTS,...redirectUris]);
  const codes=new Map(); // băm mã cấp quyền -> bản ghi (trong bộ nhớ, 2 phút; khởi động lại giữa chừng thì người dùng chỉ cần kết nối lại)
  const limiters={address:auth.createFailureLimiter({max:5,windowMs:15*60_000}),everyone:auth.createFailureLimiter({max:30,windowMs:15*60_000}),register:auth.createFailureLimiter({max:30,windowMs:60*60_000})};

  // ---- Quy tắc redirect_uri: chỉ về nơi đã biết. Loopback (Claude Code, Cursor, MCP Inspector...) cho phép cổng bất kỳ theo RFC 8252. ----
  function parseRedirect(value){
    let url;try{url=new URL(String(value))}catch{return null}
    return url.hash?null:url;
  }
  function redirectAllowed(value){
    const url=parseRedirect(value);
    if(!url)return false;
    if(url.protocol==='http:')return LOOPBACK.has(url.hostname);
    return allowedRedirects.has(url.href);
  }
  const sameLoopbackOrExact=(registered,requested)=>{
    const a=parseRedirect(registered),b=parseRedirect(requested);
    if(!a||!b)return false;
    if(a.protocol==='http:'&&b.protocol==='http:'&&LOOPBACK.has(a.hostname)&&LOOPBACK.has(b.hostname))return a.hostname===b.hostname&&a.pathname===b.pathname&&a.search===b.search;
    return a.href===b.href;
  };

  // client_id: đã đăng ký động (DCR), hoặc là URL https của nền tảng quen thuộc (Client ID Metadata Document). Với loại sau ta không tải tài liệu từ URL đó
  // (tránh SSRF); an toàn vì redirect_uri vẫn phải nằm trong danh sách cố định ở trên và mã chỉ đổi được kèm PKCE.
  function resolveClient(clientId,redirectUri){
    if(!clientId||!redirectUri)return null;
    const registered=store.client(clientId);
    if(registered)return registered.redirectUris.some(item=>sameLoopbackOrExact(item,redirectUri))?{id:clientId,name:registered.name}:null;
    let url;try{url=new URL(clientId)}catch{return null}
    if(url.protocol!=='https:'||url.hash||!clientIdHosts.some(host=>url.hostname===host||url.hostname.endsWith(`.${host}`)))return null;
    return redirectAllowed(redirectUri)?{id:clientId,name:url.hostname}:null;
  }

  // ---- Metadata ----
  const resourceUrl=base=>`${base}${resourcePath}`;
  const protectedResourceMetadata=base=>({resource:resourceUrl(base),authorization_servers:[base],bearer_methods_supported:['header'],resource_name:'Home Wallet'});
  const authorizationServerMetadata=base=>({
    issuer:base,authorization_endpoint:`${base}/oauth/authorize`,token_endpoint:`${base}/oauth/token`,registration_endpoint:`${base}/oauth/register`,revocation_endpoint:`${base}/oauth/revoke`,
    response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],response_modes_supported:['query'],code_challenge_methods_supported:['S256'],
    token_endpoint_auth_methods_supported:['none'],client_id_metadata_document_supported:true,authorization_response_iss_parameter_supported:true
  });

  // ---- Trang cấp quyền ----
  function page(title,body,status=200){
    const html=`<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title>
<style>:root{color-scheme:light dark;--bg:#f5f6f8;--card:#fff;--ink:#14171c;--muted:#5d6672;--line:#d9dde3;--accent:#0f6e5a}@media(prefers-color-scheme:dark){:root{--bg:#101316;--card:#181c21;--ink:#eceff3;--muted:#98a2ae;--line:#2b323a;--accent:#4cc3a6}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
main{width:100%;max-width:440px;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:24px}h1{margin:0 0 6px;font-size:1.25rem}p{margin:8px 0;color:var(--muted)}
code{background:var(--bg);padding:2px 6px;border-radius:6px;font-size:.88em;color:var(--ink)}label{display:block;margin:18px 0 6px;font-weight:600}
input[type=text]{width:100%;padding:12px;font:inherit;font-size:1.2rem;letter-spacing:.12em;text-transform:uppercase;text-align:center;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink)}
button{margin-top:16px;width:100%;padding:12px;font:inherit;font-weight:600;border:0;border-radius:10px;background:var(--accent);color:#fff;cursor:pointer}.err{color:#c0392b;font-weight:600}</style></head><body><main>${body}</main></body></html>`;
    return {status,html};
  }
  const errorPage=message=>page('Không cấp quyền được',`<h1>Không cấp quyền được</h1><p class="err">${escapeHtml(message)}</p><p>Hãy đóng trang này và thử kết nối lại từ nền tảng chat.</p>`,400);
  function formPage(params,client,message){
    const hidden=['response_type','client_id','redirect_uri','state','code_challenge','code_challenge_method','resource','scope'].filter(key=>params[key]!==undefined).map(key=>`<input type="hidden" name="${key}" value="${escapeHtml(params[key])}">`).join('');
    return page('Kết nối Home Wallet',`<h1>Kết nối với Home Wallet</h1><p><strong>${escapeHtml(client.name||client.id)}</strong> muốn đọc dữ liệu tài chính của bạn.</p>
<p>Nhập <strong>mã ghép nối</strong> tạo trên máy chủ bằng lệnh <code>mcp-admin.js pair</code>. Mã dùng một lần và hết hạn sau 10 phút; quyền (chỉ đọc hay có ghi sổ, hồ sơ nào xem được) đã được chọn lúc tạo mã.</p>
${message?`<p class="err">${escapeHtml(message)}</p>`:''}<form method="post" action="/oauth/authorize" autocomplete="off">${hidden}<label for="code">Mã ghép nối</label><input id="code" name="pairing_code" type="text" inputmode="text" autocapitalize="characters" autocomplete="off" spellcheck="false" maxlength="14" placeholder="XXXXX-XXXXX" autofocus required><button type="submit">Cho phép</button></form>`,message?403:200);
  }

  // Kiểm tra tham số cấp quyền; trả {error} (không chuyển hướng: client/redirect chưa tin được) hoặc {client,redirectUri,...}.
  function validateAuthorize(params,base){
    if(params.response_type!=='code')return {error:'response_type phải là "code".'};
    const client=resolveClient(params.client_id,params.redirect_uri);
    if(!client)return {error:'client_id hoặc redirect_uri không hợp lệ/không được phép.'};
    if(!/^[A-Za-z0-9_-]{43}$/.test(params.code_challenge||'')||params.code_challenge_method!=='S256')return {error:'Cần PKCE: code_challenge (S256, 43 ký tự).'};
    if(params.resource&&params.resource.replace(/\/+$/,'')!==resourceUrl(base))return {error:'Tham số resource không phải máy chủ MCP này.'};
    if(params.state&&params.state.length>2000)return {error:'state quá dài.'};
    return {client,redirectUri:params.redirect_uri};
  }

  function redirect(res,target,query){
    const url=new URL(target);
    for(const [key,value] of Object.entries(query))if(value!==undefined&&value!==null)url.searchParams.set(key,value);
    res.writeHead(302,{Location:url.href,'Cache-Control':'no-store'});res.end();
  }

  // ---- Điểm cuối ----
  const tokenError=(helpers,res,status,error,description)=>helpers.json(res,status,{error,error_description:description},{'Cache-Control':'no-store'});

  async function authorizeGet(req,res,url,helpers){
    const params=Object.fromEntries(url.searchParams),checked=validateAuthorize(params,helpers.baseUrl(req));
    const out=checked.error?errorPage(checked.error):formPage(params,checked.client);
    return helpers.html(res,out.status,out.html);
  }
  async function authorizePost(req,res,helpers){
    const params=await helpers.readForm(req),base=helpers.baseUrl(req),checked=validateAuthorize(params,base);
    if(checked.error){const out=errorPage(checked.error);return helpers.html(res,out.status,out.html)}
    const address=helpers.address?helpers.address(req):(req.socket.remoteAddress||'unknown'),wait=Math.max(limiters.address.wait(address),limiters.everyone.wait('*'));
    if(wait){res.setHeader('Retry-After',String(wait));const out=formPage(params,checked.client,`Nhập sai quá nhiều lần. Thử lại sau ${wait>=90?`${Math.ceil(wait/60)} phút`:`${wait} giây`}.`);return helpers.html(res,429,out.html)}
    const template=store.consumePairing(params.pairing_code);
    if(!template){
      limiters.address.fail(address);limiters.everyone.fail('*');
      console.error(`mcp oauth: mã ghép nối sai/hết hạn từ ${address}`);
      const out=formPage(params,checked.client,'Mã ghép nối không đúng, đã dùng hoặc đã hết hạn.');return helpers.html(res,out.status,out.html);
    }
    limiters.address.reset(address);
    const code=b64url(crypto.randomBytes(32));
    for(const [key,entry] of codes)if(entry.expires<=Date.now())codes.delete(key);
    codes.set(auth.hash(code),{clientId:checked.client.id,redirectUri:checked.redirectUri,challenge:params.code_challenge,resource:params.resource||null,template,expires:Date.now()+CODE_TTL_MS});
    console.log(`mcp oauth: ${template.email} cấp quyền "${template.label}" cho ${checked.client.name||checked.client.id}`);
    return redirect(res,checked.redirectUri,{code,state:params.state,iss:base});
  }

  async function token(req,res,helpers){
    const body=await helpers.readForm(req),base=helpers.baseUrl(req),grantType=body.grant_type;
    if(body.resource&&body.resource.replace(/\/+$/,'')!==resourceUrl(base))return tokenError(helpers,res,400,'invalid_target','Tham số resource không phải máy chủ MCP này.');
    const reply=issued=>helpers.json(res,200,{access_token:issued.accessToken,token_type:'Bearer',expires_in:issued.expiresIn,refresh_token:issued.refreshToken,scope:issued.grant.canWrite?'read write':'read'},{'Cache-Control':'no-store',Pragma:'no-cache'});
    if(grantType==='authorization_code'){
      const key=auth.hash(body.code||''),entry=codes.get(key);
      codes.delete(key); // một lần duy nhất, kể cả khi sai
      if(!entry||entry.expires<=Date.now())return tokenError(helpers,res,400,'invalid_grant','Mã cấp quyền không đúng hoặc đã hết hạn.');
      if(entry.clientId!==body.client_id||entry.redirectUri!==body.redirect_uri)return tokenError(helpers,res,400,'invalid_grant','client_id hoặc redirect_uri không khớp lúc cấp quyền.');
      const verifier=String(body.code_verifier||'');
      if(!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)||!crypto.timingSafeEqual(Buffer.from(b64url(sha256(verifier))),Buffer.from(entry.challenge)))return tokenError(helpers,res,400,'invalid_grant','code_verifier không khớp (PKCE).');
      return reply(store.createOAuthGrant(entry.template,entry.clientId));
    }
    if(grantType==='refresh_token'){
      const issued=store.rotateRefresh(String(body.refresh_token||''),body.client_id||null);
      return issued?reply(issued):tokenError(helpers,res,400,'invalid_grant','Refresh token không đúng, đã dùng hoặc đã bị thu hồi.');
    }
    return tokenError(helpers,res,400,'unsupported_grant_type','Chỉ hỗ trợ authorization_code và refresh_token.');
  }

  async function register(req,res,helpers){
    const address=helpers.address?helpers.address(req):(req.socket.remoteAddress||'unknown');
    if(limiters.register.wait(address))return tokenError(helpers,res,429,'temporarily_unavailable','Đăng ký quá nhiều lần.');
    limiters.register.fail(address); // mỗi lần đăng ký tính một lượt: tối đa 30/giờ
    const body=await helpers.readJson(req),uris=Array.isArray(body.redirect_uris)?body.redirect_uris.map(String):[];
    if(!uris.length||uris.length>5||uris.some(uri=>!redirectAllowed(uri)))return tokenError(helpers,res,400,'invalid_redirect_uri','redirect_uris phải thuộc danh sách nền tảng được phép (xem MCP_REDIRECT_URIS) hoặc là địa chỉ loopback.');
    const id=store.registerClient({name:body.client_name,redirectUris:uris});
    return helpers.json(res,201,{client_id:id,client_id_issued_at:Math.floor(Date.now()/1000),client_name:String(body.client_name||'').slice(0,80)||undefined,redirect_uris:uris,token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']},{'Cache-Control':'no-store'});
  }

  async function revoke(req,res,helpers){
    const body=await helpers.readForm(req);
    if(body.token)store.revokeToken(String(body.token),'oauth_revoke');
    return helpers.json(res,200,{}); // RFC 7009: luôn 200, không tiết lộ token có thật hay không
  }

  // Trả true nếu đã xử lý. helpers: {json, html, readForm, readJson, baseUrl, address}.
  async function handle(req,res,url,helpers){
    const base=helpers.baseUrl(req);
    if(req.method==='GET'&&(url.pathname==='/.well-known/oauth-protected-resource'||url.pathname===`/.well-known/oauth-protected-resource${resourcePath}`)){helpers.json(res,200,protectedResourceMetadata(base));return true}
    if(req.method==='GET'&&(url.pathname==='/.well-known/oauth-authorization-server'||url.pathname==='/.well-known/openid-configuration'||url.pathname===`/.well-known/oauth-authorization-server${resourcePath}`)){helpers.json(res,200,authorizationServerMetadata(base));return true}
    if(url.pathname==='/oauth/authorize'&&req.method==='GET'){await authorizeGet(req,res,url,helpers);return true}
    if(url.pathname==='/oauth/authorize'&&req.method==='POST'){await authorizePost(req,res,helpers);return true}
    if(url.pathname==='/oauth/token'&&req.method==='POST'){await token(req,res,helpers);return true}
    if(url.pathname==='/oauth/register'&&req.method==='POST'){await register(req,res,helpers);return true}
    if(url.pathname==='/oauth/revoke'&&req.method==='POST'){await revoke(req,res,helpers);return true}
    return false;
  }
  return {handle,redirectAllowed,resolveClient,protectedResourceMetadata,authorizationServerMetadata,codes};
}

module.exports={createOAuth,DEFAULT_REDIRECTS,DEFAULT_CLIENT_ID_HOSTS};
