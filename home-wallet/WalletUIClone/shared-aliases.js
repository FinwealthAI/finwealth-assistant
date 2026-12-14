// Bảng bí danh CHUNG của cả 4 dự án, do comm-radar giữ (chủ sửa ở trang /aliases của comm-radar).
// Ở đây chỉ ĐỌC qua API GET /internal/aliases (token chỉ đọc ALIASES_READ_TOKEN bên comm-radar); KHÔNG đọc DB hay file
// của comm-radar. Giữ một bản sao (bộ nhớ + tệp quyền 600) để comm-radar tắt thì việc che tên vẫn chạy với bản cũ.
//
// Cấu hình đặt ở giao diện: Cài đặt › Bí danh (lưu trong wallet-ui.db, xem alias-links.js). Biến môi trường dưới đây chỉ là
// cách cũ, dùng khi trang Cài đặt chưa điền địa chỉ (để trống COMM_RADAR_ALIASES_URL = tắt):
//   COMM_RADAR_ALIASES_URL    vd. http://100.x.y.z:8710/internal/aliases (ví chạy trong Docker: dùng IP Tailscale của máy)
//   COMM_RADAR_ALIASES_TOKEN  = ALIASES_READ_TOKEN của comm-radar
//   COMM_RADAR_ALIASES_CACHE  tệp bản sao (mặc định: cạnh WALLET_DB_FILE, tên shared-aliases.json)
//   COMM_RADAR_ALIASES_TTL_S  bao lâu hỏi lại một lần (mặc định 60 giây)
// Log chỉ ghi trạng thái / số đếm, không ghi tên người.
'use strict';

const fs=require('node:fs');
const path=require('node:path');

class SharedAliasError extends Error{}

// Khoá tên bỏ dấu, chữ thường (giống fold của alias-links / mcp-privacy).
const foldName=text=>String(text??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').replace(/\s+/g,' ').toLowerCase().trim();

// {entries:[{alias, names:[…]}]} → {tên: bí danh}. Bỏ mục hỏng; một tên thuộc hai bí danh thì giữ cái đầu.
function toAliasMap(body){
  if(!body||!Array.isArray(body.entries))throw new SharedAliasError('dữ liệu bảng bí danh không đúng dạng');
  const out={};
  for(const item of body.entries){
    const alias=String(item?.alias||'').trim();
    if(!alias||alias.length>40||!Array.isArray(item.names))continue;
    for(const raw of item.names){
      const name=String(raw||'').trim();
      if(!name||name.length>100||name.includes(',')||name.includes('='))continue;
      if(!(name in out))out[name]=alias;
    }
  }
  return out;
}

// {entries:[{key, alias, names}]} → [{key, alias, names}] đã lọc như toAliasMap. key là mã người ổn định của comm-radar
// (bản comm-radar cũ không có key thì để '').
function toEntries(body){
  if(!body||!Array.isArray(body.entries))return [];
  const out=[];
  for(const item of body.entries){
    const alias=String(item?.alias||'').trim();
    if(!alias||alias.length>40||!Array.isArray(item.names))continue;
    const key=/^[A-Za-z0-9_-]{1,64}$/.test(String(item.key||''))?String(item.key):'';
    const names=item.names.map(raw=>String(raw||'').trim()).filter(name=>name&&name.length<=100&&!name.includes(',')&&!name.includes('='));
    out.push({key,alias,names});
  }
  return out;
}

// {moved:{mã cũ: mã mới}} → bảng chuyển hướng (khi comm-radar gộp hai người thì mã của người bị gộp trỏ sang người còn lại).
function toMoved(body){
  const out={};
  for(const [from,to] of Object.entries(body?.moved&&typeof body.moved==='object'?body.moved:{})){
    if(/^[A-Za-z0-9_-]{1,64}$/.test(from)&&/^[A-Za-z0-9_-]{1,64}$/.test(String(to||'')))out[from]=String(to);
  }
  return out;
}

function parseSharedAliasConfig(env=process.env,{dbFile=null}={}){
  const url=String(env.COMM_RADAR_ALIASES_URL||'').trim();
  if(!url)return null;
  let parsed;
  try{parsed=new URL(url)}catch{throw new Error('COMM_RADAR_ALIASES_URL không phải địa chỉ hợp lệ.')}
  if(parsed.protocol!=='http:'&&parsed.protocol!=='https:')throw new Error('COMM_RADAR_ALIASES_URL phải là http:// hoặc https://.');
  const token=String(env.COMM_RADAR_ALIASES_TOKEN||'').trim();
  if(token.length<24)throw new Error('Có COMM_RADAR_ALIASES_URL thì cần COMM_RADAR_ALIASES_TOKEN (ALIASES_READ_TOKEN của comm-radar, ≥ 24 ký tự).');
  const ttl=Number(env.COMM_RADAR_ALIASES_TTL_S);
  const cacheFile=String(env.COMM_RADAR_ALIASES_CACHE||'').trim()||(dbFile?path.join(path.dirname(dbFile),'shared-aliases.json'):null);
  return {url,token,cacheFile,ttlMs:(Number.isFinite(ttl)&&ttl>=5?ttl:60)*1000};
}

function createSharedAliases({url,token,cacheFile=null,ttlMs=60_000,timeoutMs=2_000,fetchImpl=globalThis.fetch,now=Date.now,log=console}){
  let current=null;      // {aliases, entries, moved, version}
  let checkedAt=0;
  let inflight=null;
  let lastState='';
  let lastOk=null;       // null = chưa hỏi lần nào; true/false = lần hỏi gần nhất được / không
  let lastError='';

  const note=state=>{if(state!==lastState){lastState=state;log.warn?.(`shared-aliases: ${state}`)}};

  function readCache(){
    if(!cacheFile)return null;
    try{
      const body=JSON.parse(fs.readFileSync(cacheFile,'utf8'));
      return {aliases:toAliasMap(body),entries:toEntries(body),moved:toMoved(body),version:body.version??null};
    }catch{return null}
  }

  function writeCache(body){
    if(!cacheFile)return;
    const tmp=`${cacheFile}.${process.pid}.tmp`;
    try{
      fs.writeFileSync(tmp,JSON.stringify({entries:body.entries,moved:toMoved(body),version:body.version??null}),{mode:0o600});
      fs.renameSync(tmp,cacheFile);
      fs.chmodSync(cacheFile,0o600);
    }catch(error){
      try{fs.unlinkSync(tmp)}catch{}
      note(`không ghi được bản sao (${error.code||'lỗi'})`);
    }
  }

  async function fetchTable(){
    const ctrl=new AbortController();
    const timer=setTimeout(()=>ctrl.abort(),timeoutMs);
    try{
      const res=await fetchImpl(url,{headers:{authorization:`Bearer ${token}`,accept:'application/json'},signal:ctrl.signal});
      if(res.status===404)throw new SharedAliasError('comm-radar chưa có bảng bí danh');
      if(!res.ok)throw new SharedAliasError(`comm-radar trả mã ${res.status}`);
      const body=await res.json();
      const aliases=toAliasMap(body);
      return {body,aliases};
    }finally{clearTimeout(timer)}
  }

  async function refresh(){
    try{
      const {body,aliases}=await fetchTable();
      current={aliases,entries:toEntries(body),moved:toMoved(body),version:body.version??null};
      writeCache(body);
      lastOk=true;lastError='';
      note(`đã nhận bảng (${Object.keys(aliases).length} tên, phiên bản ${current.version??'?'})`);
    }catch(error){
      if(!current)current=readCache();
      const reason=error instanceof SharedAliasError?error.message:(error.name==='AbortError'?'quá thời gian chờ':'không kết nối được');
      lastOk=false;lastError=reason;
      note(`${reason}; ${current?'dùng bản sao cũ':'chưa có bản sao, chỉ dùng MCP_MEMBER_ALIASES (không có thì tên thật)'}`);
    }finally{
      checkedAt=now();
    }
  }

  async function get(){
    if(now()-checkedAt>=ttlMs||!checkedAt){
      inflight=inflight||refresh().finally(()=>{inflight=null});
      await inflight;
    }
    return current?.aliases||{};
  }

  // Gợi ý bí danh cho tên trong sổ của ví (vay nợ, hiếu hỉ): POST <địa chỉ bảng>/match. comm-radar khớp bằng code, tên khó
  // thì LLM trên máy xét khi rảnh (by "pending" = hỏi lại sau). Nhớ kết quả: chờ LLM thì hỏi lại sau 1 phút, còn lại 10 phút.
  const matchUrl=String(url).replace(/\/+$/,'')+'/match';
  const matchCache=new Map();  // fold(tên) -> {result:{key, alias, by}, at}
  const matchFresh=item=>item&&now()-item.at<(item.result.by==='pending'?60_000:600_000);
  async function match(names){
    const byFold=new Map();
    for(const raw of names||[]){const name=String(raw||'').trim(),k=foldName(name);if(name&&name.length<=100&&k&&!byFold.has(k))byFold.set(k,name)}
    const unique=[...byFold.entries()];
    const ask=unique.filter(([k])=>!matchFresh(matchCache.get(k))).map(([,name])=>name);
    for(let start=0;start<ask.length;start+=100){
      const chunk=ask.slice(start,start+100);
      const ctrl=new AbortController();
      const timer=setTimeout(()=>ctrl.abort(),timeoutMs);
      try{
        const res=await fetchImpl(matchUrl,{method:'POST',headers:{authorization:`Bearer ${token}`,accept:'application/json','content-type':'application/json'},body:JSON.stringify({names:chunk}),signal:ctrl.signal});
        if(!res.ok)throw new SharedAliasError(`comm-radar trả mã ${res.status} khi hỏi gợi ý`);
        const body=await res.json();
        for(const item of Array.isArray(body?.matches)?body.matches:[]){
          if(!item||typeof item.name!=='string')continue;
          const key=typeof item.key==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(item.key)?item.key:'';
          const by=['code','llm','pending'].includes(item.by)?item.by:'';
          matchCache.set(foldName(item.name),{result:{key,alias:key?String(item.alias||''):'',by:key||by==='pending'?by:''},at:now()});
        }
      }catch(error){
        note(error instanceof SharedAliasError?error.message:'không hỏi được gợi ý bí danh');
        break;  // giữ kết quả cũ, lần sau hỏi lại
      }finally{clearTimeout(timer)}
    }
    const out={};
    for(const [k] of unique){const item=matchCache.get(k);if(item)out[k]=item.result}
    return out;
  }

  return {
    // {fold(tên): {key, alias, by}} cho các tên hỏi được (tên chưa hỏi được thì không có trong kết quả).
    match,
    // {tên: bí danh} — bản mới nếu hỏi được, không thì bản sao gần nhất, không có gì thì {}.
    get,
    // Cả bảng: {aliases:{tên: bí danh}, entries:[{key, alias, names}], moved:{mã cũ: mã mới}} (cùng nguồn với get()).
    async snapshot(){
      await get();
      return {aliases:current?.aliases||{},entries:current?.entries||[],moved:current?.moved||{}};
    },
    // Gọi khi cần lấy bản mới ngay (vd. sau khi sửa ở comm-radar).
    invalidate(){checkedAt=0},
    status(){return {ok:lastOk,error:lastError,version:current?.version??null,people:current?.entries?.length||0,names:current?Object.keys(current.aliases).length:0,state:lastState}}
  };
}

// Bảng chung + MCP_MEMBER_ALIASES theo khoá tên. Bảng chung thắng khi cùng một tên. (PrivacyGuard nhận hai bảng riêng
// để bảng chung thắng cả mục khoá theo id của MCP_MEMBER_ALIASES.)
function mergeAliases(shared,own){
  return {...(own||{}),...(shared||{})};
}

// Cấu hình đổi được lúc đang chạy (trang Cài đặt): giữ một bộ đọc cho mỗi cấu hình, đổi địa chỉ / token thì tạo bộ mới.
function createSharedAliasPool(options={}){
  let sig='',instance=null;
  return {
    forConfig(cfg){
      if(!cfg){sig='';instance=null;return null}
      const next=JSON.stringify([cfg.url,cfg.token,cfg.cacheFile||null,cfg.ttlMs||null]);
      if(next!==sig||!instance){sig=next;instance=createSharedAliases({...options,...cfg})}
      return instance;
    }
  };
}

module.exports={createSharedAliases,createSharedAliasPool,parseSharedAliasConfig,toAliasMap,toEntries,toMoved,mergeAliases,SharedAliasError};
