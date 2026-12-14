// Lớp đọc dữ liệu của cố vấn tài chính.
// Nguyên tắc phân quyền: cố vấn KHÔNG có token Firefly, không mở SQLite và không gọi hàm nội bộ của server. Mọi số liệu đi qua
// chính API của ứng dụng (loopback) bằng phiên đăng nhập của NGƯỜI ĐANG HỎI, nên quyền xem (hồ sơ, nhóm, hồ sơ quỹ riêng, chủ/không chủ...)
// do server.js quyết định ở một chỗ duy nhất; thêm quy tắc phân quyền mới ở đó là cố vấn tự tuân theo, không phải sửa lại ở đây.
// Ở đây chỉ thêm các chốt chặn thu hẹp hơn: chỉ GET, chỉ các đường dẫn trong danh sách cho phép, và chỉ hồ sơ nằm trong /api/profiles của phiên.
const http=require('http');

const SESSION_COOKIE='homewallet_session',PROFILE_COOKIE='homewallet_profile';
// Chỉ đọc. Không có đường nào ghi, nên lời nhắc độc hại nằm trong dữ liệu (diễn giải giao dịch, ghi chú...) cũng không làm gì được ngoài việc đọc thêm.
const READ_PATHS=new Set(['/api/profiles','/api/health','/api/health/runway-scenario','/api/accounts','/api/transactions','/api/categories','/api/category-taxonomy','/api/category-rules','/api/budgets','/api/group-budget','/api/group/breakdown','/api/capital-report','/api/debt-report','/api/cards','/api/investments','/api/insurance','/api/insurance/health-export','/api/social-insurance','/api/upcoming','/api/bills','/api/goals','/api/goals/capacity','/api/goals/reservations','/api/goals/plan','/api/gifts/lookup']);
// Đường đọc có tham số trong đường dẫn (chi tiết một mục tiêu / giao dịch).
const READ_PATTERNS=[/^\/api\/goals\/\d+$/,/^\/api\/transactions\/\d+$/];
// POST chỉ-đọc: gửi nội dung dài (sao kê, hồ sơ) để app đối chiếu/kiểm tra mà KHÔNG ghi gì (dùng được trong công cụ của agent).
// /api/goals/import: chỉ ĐỌC tệp bảng bóc tách và trả bản nháp (không lưu gì), dùng để kiểm và xem trước đề xuất propose_goal_breakdown.
const READ_POST_ROUTES=[/^\/api\/goals\/import$/,/^\/api\/cards\/\d+\/audit$/,/^\/api\/insurance\/contracts\/\d+\/values\/preview$/,/^\/api\/insurance\/claims\/preview$/];
// Đường GHI: chỉ chạy khi người dùng bấm xác nhận một đề xuất (advisor-actions.executeProposal). Công cụ của agent KHÔNG có hàm write.
const WRITE_ROUTES=[/^\/api\/goals$/,/^\/api\/goals\/\d+\/entries$/,/^\/api\/transactions$/,/^\/api\/debt-accounts$/,/^\/api\/cards$/,/^\/api\/cards\/\d+\/(setup|statement|points|entry)$/,/^\/api\/insurance\/contracts\/\d+\/values$/,/^\/api\/insurance\/claims$/];
// Ghi bằng PUT (sửa bản ghi có sẵn): gắn bảng bóc tách vào mục tiêu hoặc sửa giao dịch; nội dung gửi do advisor-actions dựng, agent không chọn đường dẫn.
const WRITE_PUT_ROUTES=[/^\/api\/goals\/\d+$/,/^\/api\/transactions\/\d+$/];
// Xóa bằng DELETE: chỉ xóa giao dịch đã qua đề xuất & xác nhận.
const WRITE_DELETE_ROUTES=[/^\/api\/transactions\/\d+$/];
// Ghi được cả khi đang xem NHÓM: khoản góp tay vào mục tiêu của nhóm. Máy chủ vẫn tự kiểm quyền (chỉ chủ tài khoản sửa mục tiêu của nhóm).
const GROUP_WRITE_ROUTES=[/^\/api\/goals$/,/^\/api\/goals\/\d+$/,/^\/api\/goals\/\d+\/entries$/];
const MAX_BYTES=8*1024*1024;

// Phạm vi mặc định cho kết nối không có "hồ sơ đang xem" (MCP): nhóm (kind=group) có chứa hồ sơ RIÊNG của người dùng (hồ sơ của chính họ, không phải hồ sơ chung
// hay hồ sơ quỹ), KHÔNG chứa hồ sơ quỹ riêng nào, nhiều nhóm thì nhóm đông thành viên nhất; không có nhóm nào thì hồ sơ riêng. Vd. Bích → "Cả nhà" (bỏ "Tất cả",
// "Bích + Quỹ dự trữ" vì có Quỹ dự trữ); Giang → "Cả nhà".
function autoDefaultScope(list){
  const own=list.filter(item=>item.kind==='profile'),personal=own.filter(item=>!item.common),mine=new Set((personal.length?personal:own).map(item=>item.id));
  const groups=list.filter(item=>item.kind==='group'&&(item.memberProfiles||[]).some(member=>mine.has(member.id))&&!(item.memberProfiles||[]).some(member=>member.fund))
    .sort((a,b)=>(b.memberProfiles||[]).length-(a.memberProfiles||[]).length);
  return groups[0]?.id||personal[0]?.id||own[0]?.id||null;
}

class ReaderError extends Error{
  constructor(message,status=500,code='error'){super(message);this.status=status;this.code=code}
}

function cookieValue(header,name){
  const match=String(header||'').split(';').map(item=>item.trim()).find(item=>item.startsWith(`${name}=`));
  if(!match)return null;
  try{return decodeURIComponent(match.slice(name.length+1))}catch{return null}
}
const plain=text=>String(text||'').normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').replace(/\s+/g,' ').toLowerCase().trim();

// Số tài khoản, số thẻ, số điện thoại, số TK chứng khoán (vd 022C123456)... giữ 4 số cuối để còn phân biệt được.
// Không khớp chuỗi dính chữ cái phía trước (vd PAYOO-NTLONGCHAU58089, PAYOO-BACHHOAXANH36089) để không mất tên cửa hàng.
const maskIdentifiers=text=>String(text??'').replace(/(?<![A-Za-z0-9])(?:\d{4}(?:[ -]\d{4}){2,3}|\d{2,4}[A-Za-z]\d{5,}|\d{9,19})(?![A-Za-z0-9])/g,value=>`***${value.replace(/\D/g,'').slice(-4)}`);

// host: mặc định loopback (cố vấn chạy cùng tiến trình); máy chủ MCP chạy ở container riêng nên truyền tên dịch vụ wallet-ui.
// scopeFilter: tùy chọn, thu hẹp danh sách hồ sơ/nhóm được xem (hàm nhận mục {id,name,kind,...}, trả true nếu giữ). Chỉ THU HẸP thêm, không bao giờ mở rộng quyền của phiên.
// defaultScope: phạm vi khi công cụ ĐỌC không truyền scope. null = hồ sơ đang xem (cố vấn trong app); 'auto' = nhóm gia đình (autoDefaultScope, dùng cho MCP:
// kết nối MCP không có "hồ sơ đang xem"); tên/id cụ thể = phạm vi đó (không còn được xem thì quay về 'auto'). GHI luôn mặc định là hồ sơ riêng (currentId).
function createReader({port,cookieHeader,hostHeader='localhost',timeoutMs=60_000,host='127.0.0.1',scopeFilter=null,defaultScope=null}){
  const token=cookieValue(cookieHeader,SESSION_COOKIE);
  if(!/^[0-9a-f]{64}$/.test(token||''))throw new ReaderError('Cần đăng nhập.',401,'unauthenticated');
  const startProfile=cookieValue(cookieHeader,PROFILE_COOKIE)||'';
  let scopePromise=null;
  const cache=new Map();

  function request(pathWithQuery,profileId,{method='GET',body}={}){
    const payload=body===undefined?null:Buffer.from(JSON.stringify(body));
    return new Promise((resolve,reject)=>{
      const req=http.request({host,port,path:pathWithQuery,method,timeout:timeoutMs,headers:{
        Host:hostHeader,Accept:'application/json','Accept-Encoding':'identity',
        ...(payload?{'Content-Type':'application/json','Content-Length':payload.length}:method!=='GET'?{'Content-Type':'application/json'}:{}),
        Cookie:`${SESSION_COOKIE}=${token}; ${PROFILE_COOKIE}=${encodeURIComponent(profileId)}`
      }},res=>{
        const chunks=[];let size=0;
        res.on('data',chunk=>{size+=chunk.length;if(size>MAX_BYTES){req.destroy(new ReaderError('Dữ liệu quá lớn để đọc.',502,'too_large'));return}chunks.push(chunk)});
        res.on('end',()=>{
          if(res.statusCode===204)return resolve(null);
          let body=null;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{}
          if(res.statusCode>=200&&res.statusCode<300&&body)return resolve(body.data);
          const message=body?.message||`Máy chủ trả về HTTP ${res.statusCode}.`;
          if(res.statusCode===401)return reject(new ReaderError('Phiên đăng nhập đã hết hạn.',401,'unauthenticated'));
          if(res.statusCode===403)return reject(new ReaderError(`Không có quyền xem mục này: ${message}`,403,'forbidden'));
          reject(new ReaderError(message,res.statusCode,'upstream'));
        });
        res.on('error',reject);
      });
      req.on('timeout',()=>req.destroy(new ReaderError('Quá thời gian chờ dữ liệu.',504,'timeout')));
      req.on('error',error=>reject(error instanceof ReaderError?error:new ReaderError(`Không đọc được dữ liệu: ${error.message}`,502,'upstream')));
      req.end(payload||undefined);
    });
  }

  // Danh sách hồ sơ/nhóm mà phiên này được xem — chính danh sách giao diện hiển thị trong ô chọn hồ sơ.
  function scopes(){
    if(!scopePromise)scopePromise=request('/api/profiles',startProfile).then(data=>{
      const all=(data.profiles||[]).map(item=>({id:item.id,name:item.name,kind:item.group?'group':item.shared?'shared-profile':item.fund?'private-fund':'profile',...(item.common?{common:true}:{}),...(item.group?{members:item.members,memberProfiles:(item.memberProfiles||[]).map(member=>({id:member.id,name:member.name,fund:Boolean(member.fund)}))}:{}),readOnly:Boolean(item.group||(item.shared&&!item.common))}));
      const list=scopeFilter?all.filter(item=>scopeFilter(item)):all;
      const currentId=list.some(item=>item.id===data.currentId)?data.currentId:(list[0]?.id||null);
      return {currentId,list,defaultId:pickDefault(list,currentId)};
    });
    return scopePromise;
  }
  function pickDefault(list,currentId){
    if(!defaultScope)return currentId;
    if(defaultScope!=='auto'){const wanted=list.find(item=>item.id===defaultScope)||list.find(item=>plain(item.name)===plain(defaultScope));if(wanted)return wanted.id}
    return autoDefaultScope(list)||currentId;
  }

  // requested trống: đọc → phạm vi mặc định (defaultId); ghi ({write:true}) → hồ sơ riêng đang xem (currentId), không bao giờ là nhóm.
  async function resolveScope(requested,{write=false}={}){
    const {currentId,list,defaultId}=await scopes();
    const wanted=String(requested||'').trim();
    if(!wanted){
      const id=write?currentId:(defaultId||currentId);
      if(!id)throw new ReaderError('Phiên này chưa có hồ sơ nào để xem.',403,'no_scope');
      return id;
    }
    const found=list.find(item=>item.id===wanted)||list.filter(item=>plain(item.name)===plain(wanted))[0];
    if(!found)throw new ReaderError(`Hồ sơ/nhóm "${wanted}" không tồn tại hoặc tài khoản này không được phép xem. Các hồ sơ/nhóm xem được: ${list.map(item=>item.name).join(', ')||'(không có)'}.`,403,'scope_not_allowed');
    return found.id;
  }

  async function get(path,params={},scope){
    if(!READ_PATHS.has(path)&&!READ_PATTERNS.some(pattern=>pattern.test(path)))throw new ReaderError('Đường dẫn dữ liệu không được phép.',403,'path_not_allowed');
    const scopeId=path==='/api/profiles'?startProfile:await resolveScope(scope);
    const query=new URLSearchParams(Object.entries(params).filter(([,value])=>value!==undefined&&value!==null&&value!=='').map(([key,value])=>[key,String(value)])).toString();
    const target=query?`${path}?${query}`:path,key=`${scopeId}|${target}`;
    if(!cache.has(key)){
      const pending=request(target,scopeId);
      cache.set(key,pending);
      pending.catch(()=>cache.delete(key));
    }
    return cache.get(key);
  }
  // POST chỉ-đọc (đối chiếu/xem trước). Không cache vì nội dung gửi lên khác nhau mỗi lần.
  async function post(path,body,scope){
    if(!READ_POST_ROUTES.some(pattern=>pattern.test(path)))throw new ReaderError('Đường dẫn không được phép.',403,'path_not_allowed');
    return request(path,await resolveScope(scope),{method:'POST',body});
  }
  // GHI: chỉ cho hồ sơ không ở chế độ chỉ xem; dùng riêng cho bước xác nhận đề xuất.
  async function write(path,body,scope,method='POST'){
    const routes=method==='PUT'?WRITE_PUT_ROUTES:method==='DELETE'?WRITE_DELETE_ROUTES:method==='POST'?WRITE_ROUTES:[];
    if(!routes.some(pattern=>pattern.test(path)))throw new ReaderError('Đường dẫn ghi không được phép.',403,'path_not_allowed');
    const id=await resolveScope(scope,{write:true}),found=(await scopes()).list.find(item=>item.id===id);
    const groupOk=found?.kind==='group'&&GROUP_WRITE_ROUTES.some(pattern=>pattern.test(path));
    if(!found||(!groupOk&&(found.readOnly||found.kind==='group')))throw new ReaderError('Hồ sơ đang chọn chỉ để xem (nhóm tổng hợp hoặc hồ sơ của thành viên khác). Hãy chọn hồ sơ của chính bạn để ghi.',403,'read_only_scope');
    return request(path,id,{method,body});
  }
  async function scopeName(scope,options){const id=await resolveScope(scope,options),found=(await scopes()).list.find(item=>item.id===id);return found?.name||id}

  return {scopes,get,post,write,resolveScope,scopeName};
}

module.exports={createReader,ReaderError,maskIdentifiers,READ_PATHS,cookieValue,plain,autoDefaultScope};
