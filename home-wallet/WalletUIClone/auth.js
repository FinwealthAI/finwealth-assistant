// Đăng nhập Home Wallet bằng tài khoản Firefly. Firefly không có API kiểm tra mật khẩu nên email/mật khẩu được thử qua trang đăng nhập web của nó;
// Home Wallet chỉ lấy kết quả đúng/sai rồi tự cấp phiên riêng, không lưu mật khẩu.
const crypto=require('crypto');

const SESSION_COOKIE='homewallet_session';
const SESSION_MS=30*24*3600_000;
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const newSessionToken=()=>crypto.randomBytes(32).toString('hex');
const sessionCookie=(token,maxAgeSeconds)=>`${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}`;

// Đếm số lần thất bại theo khóa (địa chỉ, email...) trong cửa sổ trượt windowMs; quá max thì khóa tới khi lần thất bại cũ nhất hết hạn.
function createFailureLimiter({max,windowMs}){
  const failures=new Map();
  const recent=(list,now)=>list.filter(time=>now-time<windowMs);
  return {
    // Số giây phải chờ trước khi được thử tiếp; 0 là được thử.
    wait(key,now=Date.now()){
      const mine=recent(failures.get(key)||[],now);
      if(mine.length)failures.set(key,mine);else failures.delete(key);
      return mine.length>=max?Math.max(1,Math.ceil((mine[0]+windowMs-now)/1000)):0;
    },
    fail(key,now=Date.now()){
      if(failures.size>500)for(const [name,list] of failures)if(!recent(list,now).length)failures.delete(name);
      failures.set(key,[...recent(failures.get(key)||[],now),now]);
    },
    reset(key){failures.delete(key)}
  };
}

// Trả {ok:true}, {ok:false} (sai thông tin), {ok:false,mfa:true} (tài khoản bật xác thực 2 lớp) hoặc {ok:false,locked:true}; ném lỗi nếu không nói chuyện được với Firefly.
// Firefly tự khóa một email sau vài lần sai và khi đó cố ý "ngủ" tới hết thời gian khóa mới trả lời, nên POST /login quá timeoutMs được coi là bị khóa.
async function verifyFireflyLogin(fireflyUrl,email,password,timeoutMs=10000){
  const jar=new Map();
  const remember=response=>{for(const line of response.headers.getSetCookie()){const [pair]=line.split(';'),eq=pair.indexOf('=');if(eq>0)jar.set(pair.slice(0,eq).trim(),pair.slice(eq+1).trim())}};
  const call=async(target,options={})=>{
    const response=await fetch(fireflyUrl+target,{redirect:'manual',signal:AbortSignal.timeout(timeoutMs),...options,headers:{Accept:'text/html',Cookie:[...jar].map(([name,value])=>`${name}=${value}`).join('; '),...(options.headers||{})}});
    remember(response);return response;
  };
  const redirectTarget=response=>{const location=response.headers.get('location');if(response.status<300||response.status>=400||!location)return null;const parsed=new URL(location,fireflyUrl);return parsed.pathname+parsed.search};
  const unavailable=status=>Object.assign(new Error(`Firefly không phản hồi đúng (HTTP ${status}).`),{status:502});

  const form=await call('/login');
  if(form.status!==200)throw unavailable(form.status);
  const csrf=(await form.text()).match(/<input[^>]*name="_token"[^>]*value="([^"]+)"/)?.[1];
  if(!csrf)throw Object.assign(new Error('Không đọc được biểu mẫu đăng nhập của Firefly.'),{status:502});
  let posted;
  try{posted=await call('/login',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({_token:csrf,email,password}).toString()})}
  catch(error){if(error.name==='TimeoutError')return {ok:false,locked:true};throw error}
  if(posted.status>=500)throw unavailable(posted.status);
  const after=redirectTarget(posted);
  // Sai thông tin hoặc bị Firefly khóa tạm: Firefly đưa người dùng về lại trang đăng nhập.
  if(!after||/^\/login\b/.test(after))return {ok:false};
  if(/two-factor/.test(after))return {ok:false,mfa:true};
  // Đã qua bước mật khẩu; vào thử trang chủ để chắc là phiên đã đăng nhập thật, không còn bị chặn ở bước xác thực 2 lớp.
  const home=await call(after);
  if(home.status>=500)throw unavailable(home.status);
  const next=redirectTarget(home);
  if(next&&/two-factor/.test(next))return {ok:false,mfa:true};
  if(home.status===401||home.status===403||(next&&/^\/login\b/.test(next)))return {ok:false};
  return {ok:true};
}

// ----- Đặt lại mật khẩu Firefly bằng chính luồng "quên mật khẩu" của Firefly (Firefly không có API đổi mật khẩu) -----
// Firefly kiểm Host của yêu cầu /password/email phải khớp host trong APP_URL; fetch() của Node không cho đặt Host nên dùng http.request.
// hostHeader: host trong APP_URL của Firefly (mặc định "localhost"). Firefly tự kiểm mã đặt lại và tự băm mật khẩu mới.
function fireflyBrowser(fireflyUrl,hostHeader,timeoutMs=15000){
  const base=new URL(fireflyUrl),client=base.protocol==='https:'?require('https'):require('http'),jar=new Map();
  const call=(target,{method='GET',form=null}={})=>new Promise((resolve,reject)=>{
    const body=form?new URLSearchParams(form).toString():null;
    const request=client.request({protocol:base.protocol,hostname:base.hostname,port:base.port||(base.protocol==='https:'?443:80),path:target,method,timeout:timeoutMs,
      headers:{Host:hostHeader,Accept:'text/html',Cookie:[...jar].map(([name,value])=>`${name}=${value}`).join('; '),...(body?{'Content-Type':'application/x-www-form-urlencoded','Content-Length':Buffer.byteLength(body)}:{})}},response=>{
      for(const line of [].concat(response.headers['set-cookie']||[])){const [pair]=line.split(';'),eq=pair.indexOf('=');if(eq>0)jar.set(pair.slice(0,eq).trim(),pair.slice(eq+1).trim())}
      const chunks=[];response.on('data',chunk=>chunks.push(chunk));response.on('end',()=>{
        const location=response.headers.location?new URL(response.headers.location,`${base.protocol}//${hostHeader}`).pathname:null;
        resolve({status:response.statusCode,location,text:Buffer.concat(chunks).toString('utf8')});
      });
    });
    request.on('timeout',()=>request.destroy(Object.assign(new Error('Firefly không phản hồi kịp.'),{status:504})));request.on('error',reject);
    if(body)request.write(body);request.end();
  });
  const csrfOf=page=>page.text.match(/<input[^>]*name="_token"[^>]*value="([^"]+)"/)?.[1]||null;
  return {call,csrfOf};
}
const fireflyUnavailable=status=>Object.assign(new Error(`Firefly không phản hồi đúng (HTTP ${status}).`),{status:502});
// Yêu cầu Firefly gửi thư đặt lại mật khẩu (thư tới hộp thư nội bộ mailsink.js). Firefly luôn trả cùng một kiểu dù email có tài khoản hay không.
async function requestFireflyReset(fireflyUrl,email,{hostHeader='localhost'}={}){
  const browser=fireflyBrowser(fireflyUrl,hostHeader),form=await browser.call('/password/reset');
  if(form.status!==200)throw fireflyUnavailable(form.status);
  const csrf=browser.csrfOf(form);if(!csrf)throw Object.assign(new Error('Không đọc được biểu mẫu quên mật khẩu của Firefly.'),{status:502});
  const posted=await browser.call('/password/email',{method:'POST',form:{_token:csrf,email}});
  if(posted.status>=500)throw Object.assign(fireflyUnavailable(posted.status),{detail:posted.text.match(/Host-header[^<]*/)?.[0]||''});
  return true;
}
// Lỗi Firefly trả về trên trang đặt lại (tiếng Anh) → câu tiếng Việt; câu lạ thì giữ nguyên.
const RESET_ERRORS=[
  [/at least 16/i,'Mật khẩu phải có ít nhất 16 ký tự.'],
  [/confirmation does not match/i,'Hai lần nhập mật khẩu không khớp.'],
  [/token is invalid|invalid token|reset token/i,'Link đặt lại đã hết hạn hoặc đã dùng rồi. Hãy yêu cầu link mới.'],
  [/not secure|secure password|haveibeenpwned|pwned|breach/i,'Mật khẩu này đã từng bị lộ trong các vụ rò rỉ dữ liệu. Hãy chọn mật khẩu khác.'],
  [/find a user with that (e-mail|email)/i,'Không tìm thấy tài khoản với email này.']
];
const pageErrors=html=>[...new Set([...html.matchAll(/<(?:span|div|strong|p|li)[^>]*class="[^"]*(?:invalid-feedback|help-block|text-danger|alert-danger|error)[^"]*"[^>]*>([\s\S]*?)<\/(?:span|div|strong|p|li)>/gi)]
  .map(match=>match[1].replace(/<[^>]+>/g,' ').replace(/&#039;|&#39;/g,"'").replace(/&quot;/g,'"').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim()).filter(Boolean))];
const translateResetError=text=>RESET_ERRORS.find(([pattern])=>pattern.test(text))?.[1]||text;
// Đặt mật khẩu mới bằng mã trong thư. Thành công: Firefly chuyển hướng ra ngoài trang đặt lại. Thất bại: quay lại trang đặt lại kèm lỗi.
async function resetFireflyPassword(fireflyUrl,{email,token,password},{hostHeader='localhost'}={}){
  const browser=fireflyBrowser(fireflyUrl,hostHeader),form=await browser.call(`/password/reset/${encodeURIComponent(token)}?email=${encodeURIComponent(email)}`);
  if(form.status>=500)throw fireflyUnavailable(form.status);
  const csrf=browser.csrfOf(form);if(!csrf)throw Object.assign(new Error('Không đọc được biểu mẫu đặt lại mật khẩu của Firefly.'),{status:502});
  const posted=await browser.call('/password/reset',{method:'POST',form:{_token:csrf,token,email,password,password_confirmation:password}});
  if(posted.status>=500)throw fireflyUnavailable(posted.status);
  if(posted.status>=300&&posted.status<400&&posted.location&&!/^\/password\/reset\b/.test(posted.location)&&!/^\/login\b/.test(posted.location))return {ok:true};
  // Quay lại trang cũ: đọc lỗi (Laravel lưu lỗi trong phiên, hiện ở lần tải trang kế tiếp).
  const back=posted.location?await browser.call(posted.location):posted;
  const errors=pageErrors(back.text).map(translateResetError);
  return {ok:false,errors:errors.length?[...new Set(errors)]:['Firefly không chấp nhận đặt lại mật khẩu. Hãy yêu cầu link mới.']};
}

module.exports={SESSION_COOKIE,SESSION_MS,hash,newSessionToken,sessionCookie,createFailureLimiter,verifyFireflyLogin,requestFireflyReset,resetFireflyPassword,pageErrors,translateResetError};
