// Lớp bảo mật PII (4 lớp) cho máy chủ MCP của Home Wallet (MCP_PRIVACY_MODE=strict).
// Không phụ thuộc thư viện ngoài (thuần Node.js 22+). Chỉ áp dụng cho luồng MCP, không ảnh hưởng giao diện web hay Cố vấn nội bộ.
//
// Nguyên tắc:
// 1. Bí danh hoá CHỈ TÊN THÀNH VIÊN (hồ sơ cá nhân, người được bảo hiểm, con cái… → bí danh + id mờ p1, p2…);
//    KHÔNG đặt bí danh cho nhóm/quỹ (vd. "Cả nhà", "Quỹ dự trữ", hồ sơ chung) — chỉ che tên thành viên nếu xuất hiện bên trong.
// 2. Cắt / che trường định danh tài chính & hành chính: ngày sinh chính xác (giữ tuổi), email, số hợp đồng BH,
//    mã bồi thường, số tài khoản/thẻ/last4, tên chủ hợp đồng/người thụ hưởng, tên file nội bộ, tên đối tác vay/cho vay.
// 3. Quét & che PII đệ quy trên mọi dữ liệu trả về (JSON/text) và mọi thông báo lỗi: họ tên thành viên (có/không dấu),
//    ngày sinh thành viên, chuỗi bí mật đã biết từ DB, email, BHYT, CCCD/CMND, SĐT VN, địa chỉ có nhãn, STK/số thẻ.
//    Giữ nguyên toàn bộ số liệu tài chính (số dư, số tiền, tỷ lệ %, ngày giao dịch, tên cửa hàng PAYOO-…).
// 4. Chặn công cụ nhạy cảm & cập nhật hướng dẫn model (áp dụng tại mcp-tools.js / mcp-server.js).
'use strict';

const {DatabaseSync}=require('node:sqlite');
const {ReaderError}=require('./advisor-reader');

const VN_CHAR_CLASSES={
  a:'[aàáảãạăằắẳẵặâầấẩẫậ]',
  d:'[dđ]',
  e:'[eèéẻẽẹêềếểễệ]',
  i:'[iìíỉĩị]',
  o:'[oòóỏõọôồốổỗộơờớởỡợ]',
  u:'[uùúủũụưừứửữự]',
  y:'[yỳýỷỹỵ]'
};

// Các từ tài chính/thông dụng tiếng Việt không bao giờ coi là tên ngắn khi quét văn bản tự do.
const FINANCE_WORDS=new Set([
  'binh','thuong','cao','thap','nam','nu','chi','thu','tien','mat','ngan','hang','the','tin','dung',
  'bao','hiem','muc','tieu','lai','suat','dau','tu','tiet','kiem','chuyen','khoan','thanh','toan',
  'no','vay','tra','gop','von','quy','chung','nha','con','thang','ngay','an','uong','mua','sam',
  'di','y','te','giao','duc','luong','phi','thue','vang','dat','xe','so','du','tai','san','rong',
  'nhom','ho','gia','dinh','den','tat','ca','cong','ty','khach','gui','rut','chot','han','ky'
]);

const RE_EMAIL=/(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?![A-Za-z0-9.-])/gi;
const RE_BHYT_LABELED=/(?:số\s*thẻ\s*bhyt|thẻ\s*bhyt|mã\s*bhyt|bhyt)\s*[:#-]?\s*[A-Za-z]{2}[-\s]?\d[-\s]?\d{2}[-\s]?\d{10}\b/giu;
const RE_BHYT_BARE=/(?<![A-Za-z0-9])[A-Z]{2}[-\s]?\d[-\s]?\d{2}[-\s]?\d{10}(?![A-Za-z0-9])/g;
const RE_CCCD_LABELED=/(?:cccd\/cmnd|cmnd\/cccd|cccd|cmnd|căn\s*cước(?:\s*công\s*dân)?)\s*[:#-]?\s*\d[\d\s.-]{7,14}\d/giu;
const RE_CCCD_BARE=/(?<!\d)0\d{11}(?!\d)/g;
const RE_PHONE_LABELED=/(?:sđt|sdt|điện\s*thoại|dien\s*thoai|di\s*động|di\s*dong|tel|phone)\s*[:#-]?\s*\+?[\d\s.-]{9,15}\d/giu;
// Không có dấu chấm ngay sau số 0 → không bao giờ che nhầm số thập phân như 0.345678901.
const RE_PHONE_CANDIDATE=/(?<!\d)(?:\+84[\s.-]?|84[\s.-]?|0)[35789]\d(?:[\s.-]?\d){7}(?!\d)/g;
const RE_ADDRESS_LABELED=/(?:địa\s*chỉ|dia\s*chi|thường\s*trú|thuong\s*tru|chỗ\s*ở|cho\s*o)\s*:\s*[^\n;]+/giu;

// Số tài khoản ngân hàng / số thẻ / IBAN / mã TK chứng khoán / chuỗi ***1234 đã che 1 phần từ maskIdentifiers.
const RE_MASKED_LAST4=/\*{3}\d{4}\b/g;
const RE_STK_LABELED=/(?:số\s*(?:tài\s*khoản|tk|thẻ)|so\s*(?:tai\s*khoan|tk|the)|stk|account\s*(?:no|number)|iban)\s*[:#-]?\s*(?:[A-Z]{2}\d{2}[A-Z0-9]{8,26}|\d{2,4}[A-Za-z]\d{5,}|(?:\d[ -]?){6,19}\d|\*{2,4}\d{4})/giu;
const RE_TK_COLON=/(?<![\p{L}\p{N}_])tk\s*[:#-]\s*(?:\d{2,4}[A-Za-z]\d{5,}|(?:\d[ -]?){5,19}\d|\*{2,4}\d{4})/giu;
const RE_TK_SPACE=/(?<![\p{L}\p{N}_])tk\s+(?:\d{2,4}[A-Za-z]\d{5,}|(?:\d[ -]?){7,19}\d|\*{2,4}\d{4})(?![A-Za-z0-9])/giu;
const RE_CARD_GROUPED=/(?<![A-Za-z0-9])\d{4}(?:[ -]\d{4}){2,3}(?![A-Za-z0-9])/g;
const RE_SECURITIES_ACC=/(?<![A-Za-z0-9])\d{2,4}[A-Za-z]\d{5,}(?![A-Za-z0-9])/g;
// Chuỗi 10–19 chữ số trần không kề dấu phân cách thập phân/hàng nghìn và không gắn đơn vị tiền tệ (tránh đụng số tiền VND).
const RE_BANK_BARE=/(?<![A-Za-z0-9.,])\d{10,19}(?!\s*(?:₫|đ(?![\p{L}\p{N}])|vnd\b|dong\b|đồng\b))(?![A-Za-z0-9.,])/giu;

const VN_MOBILE_PREFIXES=new Set(['3','5','7','8','9']);

// Tên khoản vay tổ chức/ngân hàng/dự phòng được giữ nguyên (sau khi che tên thành viên & STK); khoản vay/cho vay cá nhân dùng bí danh nếu có cấu hình, không thì giữ tên.
const RE_INSTITUTIONAL_DEBT=/(?<![\p{L}\p{N}])(?:vay|ngân\s*hàng|ngan\s*hang|bank|vcb|tcb|bidv|acb|vpb|vpbank|vib|mbbank|mb|tpb|tpbank|msb|shb|ocb|hdbank|eximbank|sacombank|agribank|vietinbank|vietcombank|techcombank|seabank|lpbank|namabank|abbank|pvcombank|bacabank|hsbc|scb|uob|shinhan|woori|standard\s*chartered|citibank|fe\s*credit|home\s*credit|hd\s*saison|mirae|shinhan\s*finance|trả\s*góp|tra\s*gop|thế\s*chấp|the\s*chap|tín\s*chấp|tin\s*chap|mortgage|loan|thẻ|the\s*tin\s*dung|card|visa|mastercard|jcb|amex|dự\s*phòng|du\s*phong|provision|công\s*ty|cong\s*ty|cty|thuế|thue|bhxh|bảo\s*hiểm|bao\s*hiem)(?![\p{L}\p{N}])/iu;

// Khóa định danh bị xóa hoàn toàn ở chế độ strict.
const DROP_KEYS_STRICT=new Set([
  'birth','birth_date','insuredBirth','insured_birth',
  'policyNo','policy_no','claimNo','claim_no',
  'policyholder','beneficiary',
  'accountNo','account_no','last4',
  'email','member_key'
]);

// Khóa chứa tên thành viên đơn lẻ (ưu tiên tra thẳng bảng bí danh).
const PERSON_VALUE_KEYS=new Set(['profile','member','member_name','owner','who','contributor','insured','person']);
// Khóa chứa map có key là tên thành viên (vd. ages: {"Nguyễn Văn A": 65}, byMember, spentByMember, contributors).
const PERSON_MAP_KEYS=new Set(['ages','emptyAges','byMember','spentByMember','contributors','contributedToCommon','people']);

const escapeRegex=text=>String(text).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

function fold(text){
  return String(text??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').replace(/\s+/g,' ').toLowerCase().trim();
}

function envFlag(raw,defaultValue=false){
  if(raw===undefined||raw===null||String(raw).trim()==='')return defaultValue;
  const v=String(raw).trim().toLowerCase();
  if(['1','true','yes','on'].includes(v))return true;
  if(['0','false','no','off'].includes(v))return false;
  return defaultValue;
}

function parseAliases(raw){
  const out={};
  for(const item of String(raw||'').split(',')){
    const eq=item.indexOf('=');
    if(eq<0)continue;
    const key=item.slice(0,eq).trim(),value=item.slice(eq+1).trim();
    if(key&&value)out[key]=value;
  }
  return out;
}

function parsePrivacyConfig(env=process.env){
  const rawMode=env.MCP_PRIVACY_MODE===undefined||String(env.MCP_PRIVACY_MODE).trim()===''?'strict':String(env.MCP_PRIVACY_MODE).trim().toLowerCase();
  if(rawMode!=='strict'&&rawMode!=='off'){
    throw new Error(`MCP_PRIVACY_MODE phải là 'strict' hoặc 'off' (nhận: ${JSON.stringify(rawMode)}).`);
  }
  return {
    mode:rawMode,
    strict:rawMode!=='off',
    aliases:parseAliases(env.MCP_MEMBER_ALIASES),
    hideHieuHi:envFlag(env.MCP_PRIVACY_HIDE_HIEU_HI,true),
    hideFacility:envFlag(env.MCP_PRIVACY_HIDE_FACILITY,false),
    txSummaryOnly:envFlag(env.MCP_PRIVACY_TX_SUMMARY_ONLY,false)
  };
}

function resolvePrivacy(serverPrivacy,grant){
  const base=serverPrivacy||{mode:'off',strict:false,aliases:{},hideHieuHi:true,hideFacility:false,txSummaryOnly:false};
  const override=grant?.privacyMode;
  if(override==='strict'||override==='off')return {...base,mode:override,strict:override!=='off'};
  return base;
}

function vnPhraseRegex(phrase){
  const tokens=fold(phrase).split(' ').filter(Boolean);
  if(!tokens.length)return null;
  const parts=tokens.map(tok=>[...tok].map(ch=>VN_CHAR_CLASSES[ch]||escapeRegex(ch)).join(''));
  return new RegExp(`(?<![\\p{L}\\p{N}_])${parts.join('\\s+')}(?![\\p{L}\\p{N}_])`,'giu');
}

function birthDateRegex(birthDate){
  const s=String(birthDate||'').trim();
  const match=/^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if(!match)return null;
  const [,y,mo,d]=match;
  const moI=String(Number(mo)),dI=String(Number(d));
  const moPat=mo!==moI?`0?${moI}`:mo;
  const dPat=d!==dI?`0?${dI}`:d;
  return new RegExp(`(?<!\\d)(?:${y}[-/.]${moPat}[-/.]${dPat}|${dPat}[-/.]${moPat}[-/.]${y})(?!\\d)`,'g');
}

function secretRegex(secret){
  const s=String(secret||'').trim();
  if(s.length<5)return null;
  const parts=s.split(/[\s-]+/).filter(Boolean).map(escapeRegex);
  if(!parts.length)return null;
  return new RegExp(`(?<![A-Za-z0-9])${parts.join('[\\s-]*')}(?![A-Za-z0-9])`,'gi');
}

function replacePhone(raw){
  const digits=raw.replace(/\D/g,'');
  if(digits.startsWith('84')&&digits.length===11&&VN_MOBILE_PREFIXES.has(digits[2]))return '[SDT]';
  if(raw.startsWith('0')&&digits.length===10&&VN_MOBILE_PREFIXES.has(digits[1]))return '[SDT]';
  return raw;
}

function ageOf(birth,today){
  const born=String(birth||'').slice(0,10);
  const now=String(today||new Date().toISOString().slice(0,10)).slice(0,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(born)||!/^\d{4}-\d{2}-\d{2}$/.test(now))return null;
  let age=Number(now.slice(0,4))-Number(born.slice(0,4));
  if(now.slice(5)<born.slice(5))age-=1;
  return Math.max(0,age);
}

// Chỉ bí danh hoá hồ sơ cá nhân của thành viên — KHÔNG bí danh hoá nhóm (Cả nhà), quỹ riêng (Quỹ dự trữ), hay hồ sơ tài sản chung (common).
function isMemberScope(item){
  if(!item)return false;
  if(item.kind==='group'||item.kind==='private-fund')return false;
  if(item.common||item.fund)return false;
  return item.kind==='profile'||item.kind==='shared-profile';
}

// Đọc read-only các tên thật, ngày sinh, số hợp đồng, mã bồi thường và email từ SQLite wallet-ui.db để nạp động cho scrubber.
function loadDbSecrets(dbFile){
  const out={people:[],births:[],secrets:[],emails:[]};
  if(!dbFile)return out;
  let db;
  try{
    db=new DatabaseSync(dbFile,{open:true,readOnly:true});
  }catch{
    return out;
  }
  const safeAll=sql=>{try{return db.prepare(sql).all()}catch{return []}};
  try{
    const addPerson=(name,birth)=>{
      const n=String(name||'').trim(),b=String(birth||'').trim()||null;
      if(n)out.people.push({name:n,birth:b});
      if(b)out.births.push(b);
    };
    for(const row of safeAll('SELECT insured, insured_birth, policyholder, beneficiary, policy_no FROM insurance_contracts')){
      addPerson(row.insured,row.insured_birth);
      if(row.policyholder)addPerson(row.policyholder,null);
      if(row.beneficiary){
        for(const part of String(row.beneficiary).split(/[,;\/]+/))addPerson(part,null);
      }
      if(row.policy_no)out.secrets.push(String(row.policy_no));
    }
    for(const row of safeAll('SELECT insured, insured_birth FROM insurance_benefits')){
      addPerson(row.insured,row.insured_birth);
    }
    for(const row of safeAll("SELECT DISTINCT claim_no FROM insurance_claims WHERE claim_no IS NOT NULL AND claim_no <> ''")){
      out.secrets.push(String(row.claim_no));
    }
    for(const row of safeAll("SELECT DISTINCT birth FROM social_people WHERE birth IS NOT NULL AND birth <> ''")){
      out.births.push(String(row.birth));
    }
    for(const row of safeAll("SELECT DISTINCT email FROM auth_sessions WHERE email IS NOT NULL AND email <> ''")){
      out.emails.push(String(row.email));
    }
    for(const row of safeAll("SELECT value FROM app_settings WHERE key='runway_targets'")){
      try{
        const targets=JSON.parse(row.value||'{}');
        for(const plan of Object.values(targets||{})){
          for(const child of plan?.children||[])addPerson(child?.name,child?.birth);
        }
      }catch{}
    }
  }finally{
    try{db.close()}catch{}
  }
  return out;
}

class PrivacyGuard{
  constructor({scopes=null,dbSecrets=null,grantEmail=null,customAliases=null,sharedAliases=null,linkedAliases=null,relatedAliases=null,hideFacility=false,txSummaryOnly=false,today=null}={}){
    this.hideFacility=Boolean(hideFacility);
    this.txSummaryOnly=Boolean(txSummaryOnly);
    this.today=today||new Date().toISOString().slice(0,10);

    // Thứ tự bí danh: 0) hồ sơ đã NỐI với một người trong bảng chung (Cài đặt › Bí danh, khoá id hồ sơ → bí danh hiện tại
    // của người đó ở comm-radar); 1) bảng bí danh CHUNG (comm-radar, khoá là tên); 2) bí danh riêng của ví (trang Cài đặt,
    // hoặc MCP_MEMBER_ALIASES cũ; khoá id lowercase hoặc họ tên bỏ dấu); 3) không ai cấu hình → giữ TÊN THẬT. Các lớp che khác
    // (ngày sinh, email, số thẻ/tài khoản, chuỗi bí mật) vẫn giữ nguyên. Người liên quan (vay nợ, hiếu hỉ) đã nối mã người ở
    // Cài đặt › Bí danh (relatedAliases, khoá là tên) cùng lớp 0: thắng tên trùng trong bảng chung.
    this._sharedByName=new Map();
    for(const [k,v] of Object.entries(sharedAliases||{})){
      const alias=String(v||'').trim(),fk=fold(k);
      if(alias&&fk&&!this._sharedByName.has(fk))this._sharedByName.set(fk,alias);
    }
    this._cfgById=new Map();
    this._cfgByName=new Map();
    for(const [k,v] of Object.entries(customAliases||{})){
      const alias=String(v||'').trim();
      if(!alias)continue;
      this._cfgById.set(String(k).trim().toLowerCase(),alias);
      const fk=fold(k);
      if(fk)this._cfgByName.set(fk,alias);
    }
    for(const [fk,alias] of this._sharedByName)this._cfgByName.set(fk,alias);  // trùng tên: bảng chung thắng
    this._relatedByName=new Map();
    for(const [k,v] of Object.entries(relatedAliases||{})){
      const alias=String(v||'').trim(),fk=fold(k);
      if(alias&&fk){this._relatedByName.set(fk,alias);this._cfgByName.set(fk,alias)}  // đã nối mã: thắng bảng chung
    }
    this._linkedById=new Map();
    for(const [k,v] of Object.entries(linkedAliases||{})){
      const alias=String(v||'').trim();
      if(alias)this._linkedById.set(String(k).trim().toLowerCase(),alias);
    }
    const pick=(id,name)=>(id!=null?this._linkedById.get(String(id).toLowerCase()):undefined)||this._relatedByName.get(fold(name))||this._sharedByName.get(fold(name))||(id!=null?this._cfgById.get(String(id).toLowerCase()):undefined)||this._cfgByName.get(fold(name));

    this.scopeList=(scopes?.list||[]).slice();
    this.memberEntries=[];      // chỉ các thành viên cá nhân (profile + người ngoài profile như con cái, người được BH)
    this.byRealScopeId=new Map(); // realId -> memberEntry (chỉ cho member scopes)
    this.byFoldedName=new Map();  // fold(realName) -> memberEntry
    this.nonMemberScopes=[];      // nhóm, quỹ riêng, hồ sơ chung — giữ nguyên tên, không bí danh hoá

    // 1. Đăng ký các member profiles (ổn định theo thứ tự id).
    const memberScopes=this.scopeList.filter(isMemberScope).sort((a,b)=>String(a.id).localeCompare(String(b.id)));
    const memberScopeIds=new Set(memberScopes.map(s=>s.id));

    // Thu thập thêm memberProfiles nằm bên trong group mà không có trong top-level list (nếu có).
    const extraGroupMembers=[];
    for(const item of this.scopeList){
      if(item.kind==='group'){
        for(const mp of item.memberProfiles||[]){
          if(mp.fund)continue;
          const matchingTop=this.scopeList.find(s=>s.id===mp.id);
          if(matchingTop&&!isMemberScope(matchingTop))continue;
          if(!memberScopeIds.has(mp.id)){
            memberScopeIds.add(mp.id);
            extraGroupMembers.push({id:mp.id,name:mp.name,kind:'shared-profile'});
          }
        }
      }
    }
    const allMemberProfiles=[...memberScopes,...extraGroupMembers.sort((a,b)=>String(a.id).localeCompare(String(b.id)))];

    let profileIdx=1;
    for(const m of allMemberProfiles){
      const custom=pick(m.id,m.name);
      const alias=custom||String(m.name||'').trim()||`p${profileIdx}`;
      const entry={
        realId:m.id,
        realName:m.name,
        opaqueId:`p${profileIdx++}`,
        alias,
        isProfile:true
      };
      this.memberEntries.push(entry);
      this.byRealScopeId.set(entry.realId,entry);
      const fn=fold(entry.realName);
      if(fn&&!this.byFoldedName.has(fn))this.byFoldedName.set(fn,entry);
    }

    // 2. Đăng ký các phạm vi KHÔNG phải thành viên (nhóm, quỹ riêng, hồ sơ chung).
    for(const item of this.scopeList){
      if(!isMemberScope(item))this.nonMemberScopes.push(item);
    }

    // 3. Đăng ký người bổ sung từ DB (người được bảo hiểm, con cái…).
    this._births=new Set();
    for(const b of dbSecrets?.births||[]){
      if(b)this._births.add(String(b).trim());
    }
    for(const p of dbSecrets?.people||[]){
      this.registerPerson(p.name,p.birth,{recompile:false});
    }
    // Đăng ký thêm các tên thật khai trong MCP_MEMBER_ALIASES chưa có trong scopes/DB (vd. tên thật chỉ xuất hiện trong diễn giải giao dịch).
    const matchedProfileIds=new Set(allMemberProfiles.map(m=>String(m.id).toLowerCase()));
    const nonMemberIds=new Set(this.nonMemberScopes.map(s=>String(s.id).toLowerCase()));
    for(const [k,v] of [...Object.entries(relatedAliases||{}),...Object.entries(sharedAliases||{}),...Object.entries(customAliases||{})]){
      const rawKey=String(k||'').trim(),alias=String(v||'').trim();
      if(!rawKey||!alias)continue;
      const lower=rawKey.toLowerCase();
      if(matchedProfileIds.has(lower)||nonMemberIds.has(lower))continue;
      if(/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(rawKey))continue;
      this.registerPerson(rawKey,null,{recompile:false});
    }

    // 4. Chuỗi bí mật và email đã biết.
    this._knownEmails=new Set();
    if(grantEmail)this._knownEmails.add(String(grantEmail).trim().toLowerCase());
    for(const em of dbSecrets?.emails||[]){
      if(em)this._knownEmails.add(String(em).trim().toLowerCase());
    }
    this._knownSecrets=new Set();
    for(const s of dbSecrets?.secrets||[]){
      if(s&&String(s).trim().length>=5)this._knownSecrets.add(String(s).trim());
    }

    this._compilePatterns();
  }

  registerPerson(name,birth=null,{recompile=true}={}){
    const rawName=String(name||'').trim();
    if(birth)this._births.add(String(birth).trim());
    if(!rawName)return null;
    const fn=fold(rawName);
    if(!fn)return null;
    // Không tự động biến tên nhóm/quỹ/hồ sơ chung thành người.
    if(this.nonMemberScopes.some(s=>fold(s.name)===fn))return null;
    const existing=this.byFoldedName.get(fn);
    if(existing){
      if(recompile&&birth)this._compilePatterns();
      return existing;
    }
    const custom=this._cfgByName.get(fn);
    const alias=custom||rawName;  // không có bí danh → tên thật
    const entry={
      realId:null,
      realName:rawName,
      opaqueId:null,
      alias,
      isProfile:false
    };
    this.memberEntries.push(entry);
    this.byFoldedName.set(fn,entry);
    if(recompile)this._compilePatterns();
    return entry;
  }

  _compilePatterns(){
    // Tên dài đứng trước để tránh thay một phần.
    this._namePatterns=[];
    const seen=new Set();
    const sorted=[...this.memberEntries].sort((a,b)=>b.realName.length-a.realName.length);
    for(const entry of sorted){
      if(fold(entry.alias)===fold(entry.realName))continue;  // chưa có bí danh: để nguyên tên thật
      const parts=fold(entry.realName).split(' ').filter(Boolean);
      const candidates=[];
      if(parts.length>=2){
        candidates.push(parts.join(' '));
        candidates.push([...parts.slice(1),parts[0]].join(' '));
        candidates.push([parts.at(-1),...parts.slice(0,-1)].join(' '));
        if(parts.length>=3){
          const tail2=parts.slice(-2);
          if(tail2.join(' ').length>=6&&!tail2.every(w=>FINANCE_WORDS.has(w))){
            candidates.push(tail2.join(' '));
          }
        }
      }else if(parts.length===1&&parts[0].length>=4&&!FINANCE_WORDS.has(parts[0])){
        candidates.push(parts[0]);
      }
      for(const cand of candidates){
        if(seen.has(cand))continue;
        // Không thay nếu cụm từ trùng đúng tên một nhóm/quỹ không bí danh hoá (vd "ca nha", "quy du tru").
        if(this.nonMemberScopes.some(s=>fold(s.name)===cand))continue;
        seen.add(cand);
        const pat=vnPhraseRegex(cand);
        if(pat)this._namePatterns.push([pat,entry.alias]);
      }
    }

    this._dobPatterns=[];
    for(const b of this._births){
      const pat=birthDateRegex(b);
      if(pat)this._dobPatterns.push(pat);
    }

    this._emailPatterns=[];
    for(const em of [...this._knownEmails].sort((a,b)=>b.length-a.length)){
      const pat=secretRegex(em);
      if(pat)this._emailPatterns.push(pat);
    }

    this._secretPatterns=[];
    for(const s of [...this._knownSecrets].sort((a,b)=>b.length-a.length)){
      const pat=secretRegex(s);
      if(pat)this._secretPatterns.push(pat);
    }

    // Real ID của hồ sơ thành viên (UUID hoặc ID dài >= 8 ký tự) → đổi sang opaqueId nếu xuất hiện trong chuỗi.
    this._rawIdPatterns=[];
    for(const entry of this.memberEntries){
      if(entry.realId&&entry.opaqueId&&String(entry.realId).length>=8){
        this._rawIdPatterns.push([new RegExp(`(?<![A-Za-z0-9_-])${escapeRegex(entry.realId)}(?![A-Za-z0-9_-])`,'g'),entry.opaqueId]);
      }
    }
  }

  // ---- Tra bí danh & giải tham số đầu vào ----
  aliasForName(name){
    const fn=fold(name);
    if(!fn)return null;
    return this.byFoldedName.get(fn)||null;
  }

  publicScopeRef(item){
    if(!item)return null;
    const member=this.byRealScopeId.get(item.id);
    if(member)return {id:member.opaqueId,name:member.alias,kind:item.kind};
    return {id:item.id,name:this.scrubText(item.name),kind:item.kind};
  }

  publicScopeName(idOrName){
    if(!idOrName)return idOrName;
    const byId=this.byRealScopeId.get(idOrName);
    if(byId)return byId.alias;
    const scope=this.scopeList.find(s=>s.id===idOrName||fold(s.name)===fold(idOrName));
    if(scope){
      const m=this.byRealScopeId.get(scope.id);
      if(m)return m.alias;
      return this.scrubText(scope.name);
    }
    const byName=this.aliasForName(idOrName);
    if(byName)return byName.alias;
    return this.scrubText(idOrName);
  }

  availablePublicLabels(){
    return this.scopeList.map(item=>{
      const m=this.byRealScopeId.get(item.id);
      return m?`${m.alias} (${m.opaqueId})`:this.scrubText(item.name);
    });
  }

  // Giải tham số scope từ MCP client:
  // - Hồ sơ thành viên: CHỈ khớp opaqueId (p1) hoặc tên hiển thị (bí danh, hoặc tên nếu chưa có bí danh) — từ chối id thật và tên thật đã có bí danh.
  // - Nhóm / quỹ riêng / hồ sơ chung: khớp theo id, tên gốc hoặc tên hiển thị (đã lọc tên thành viên).
  // Không lặp lại chuỗi đầu vào trong thông báo lỗi để tránh oracle dò tên thật ↔ bí danh.
  resolveScopeInput(requested){
    const raw=String(requested??'').trim();
    if(!raw)return '';
    const needle=fold(raw);
    const visibleScopeIds=new Set(this.scopeList.map(s=>s.id));

    // 1. Khớp chính xác opaqueId hoặc alias của hồ sơ thành viên.
    const visibleMembers=this.memberEntries.filter(e=>e.isProfile&&e.realId&&visibleScopeIds.has(e.realId));
    for(const e of visibleMembers){
      if(needle===fold(e.opaqueId)||needle===fold(e.alias))return e.realId;
    }

    // 2. Khớp phạm vi không phải thành viên (nhóm, quỹ riêng, hồ sơ chung).
    for(const item of this.nonMemberScopes){
      const displayName=this.scrubText(item.name);
      if(raw===item.id||needle===fold(displayName)||needle===fold(item.name))return item.id;
    }

    // 3. Khớp một phần duy nhất trên alias của hồ sơ thành viên (giống home-health).
    const aliasHits=visibleMembers.filter(e=>needle&&fold(e.alias).includes(needle));
    if(aliasHits.length===1)return aliasHits[0].realId;

    const shown=this.availablePublicLabels().join(', ')||'(không có)';
    if(aliasHits.length>1){
      const ambig=aliasHits.map(e=>`${e.alias} (${e.opaqueId})`).join(', ');
      throw new ReaderError(`Phạm vi khớp nhiều thành viên: ${ambig}. Hãy chọn chính xác một trong các phạm vi: ${shown}.`,403,'scope_not_allowed');
    }
    throw new ReaderError(`Không tìm thấy hồ sơ/nhóm khớp yêu cầu (chế độ riêng tư chỉ nhận bí danh/id mờ của thành viên hoặc tên nhóm). Các phạm vi xem được: ${shown}.`,403,'scope_not_allowed');
  }

  // ---- Quét & che PII trên văn bản ----
  scrubText(input){
    if(typeof input!=='string'||!input)return input;
    let out=input.normalize('NFC');
    for(const [pat,opaqueId] of this._rawIdPatterns)out=out.replace(pat,opaqueId);
    for(const pat of this._emailPatterns)out=out.replace(pat,'[EMAIL]');
    for(const pat of this._secretPatterns)out=out.replace(pat,'[MÃ_BH]');
    for(const [pat,alias] of this._namePatterns)out=out.replace(pat,alias);
    for(const pat of this._dobPatterns)out=out.replace(pat,'[NGÀY_SINH]');
    out=out.replace(RE_EMAIL,'[EMAIL]');
    out=out.replace(RE_BHYT_LABELED,'[BHYT]');
    out=out.replace(RE_BHYT_BARE,'[BHYT]');
    out=out.replace(RE_CCCD_LABELED,'[CCCD]');
    out=out.replace(RE_CCCD_BARE,'[CCCD]');
    out=out.replace(RE_PHONE_LABELED,'[SDT]');
    out=out.replace(RE_PHONE_CANDIDATE,replacePhone);
    out=out.replace(RE_ADDRESS_LABELED,'[ĐỊA_CHỈ]');
    out=out.replace(RE_STK_LABELED,'[STK]');
    out=out.replace(RE_TK_COLON,'[STK]');
    out=out.replace(RE_TK_SPACE,'[STK]');
    out=out.replace(RE_MASKED_LAST4,'[STK]');
    out=out.replace(RE_CARD_GROUPED,'[STK]');
    out=out.replace(RE_SECURITIES_ACC,'[STK]');
    out=out.replace(RE_BANK_BARE,'[STK]');
    return out;
  }

  _personText(value){
    if(typeof value!=='string'||!value)return value;
    const hit=this.aliasForName(value);
    if(hit)return hit.alias;
    const byScopeId=this.byRealScopeId.get(value);
    if(byScopeId)return byScopeId.alias;
    return this.scrubText(value);
  }

  _scrubMapKeys(obj){
    if(!obj||typeof obj!=='object'||Array.isArray(obj))return this.scrub(obj);
    const out={};
    for(const [k,v] of Object.entries(obj)){
      const cleanKey=this._personText(k);
      out[cleanKey]=this.scrub(v);
    }
    return out;
  }

  // Quét & che PII đệ quy trên mọi cấu trúc JSON.
  scrub(value){
    if(typeof value==='string')return this.scrubText(value);
    if(Array.isArray(value))return value.map(item=>this.scrub(item));
    if(value&&typeof value==='object'){
      const out={};
      for(const [k,v] of Object.entries(value)){
        if(DROP_KEYS_STRICT.has(k))continue;
        if(this.hideFacility&&k==='facility'){
          if(v)out[k]='[Cơ sở y tế]';
          continue;
        }
        if(PERSON_VALUE_KEYS.has(k)&&typeof v==='string'){
          out[k]=this._personText(v);
          continue;
        }
        if(PERSON_MAP_KEYS.has(k)&&v&&typeof v==='object'&&!Array.isArray(v)){
          out[k]=this._scrubMapKeys(v);
          continue;
        }
        out[k]=this.scrub(v);
      }
      return out;
    }
    return value;
  }

  // ---- Làm sạch cấu trúc đặc thù theo từng công cụ (Lớp 1 + Lớp 2) rồi chạy Lớp 3 ----
  sanitizeToolPayload(toolName,data){
    if(!data||typeof data!=='object')return this.scrub(data);
    let out={...data};
    if(typeof out.scope==='string')out.scope=this.publicScopeName(out.scope);

    if(toolName==='list_scopes'){
      const remapRef=ref=>ref?this.publicScopeRef(ref):null;
      out.default=remapRef(out.default);
      out.current=remapRef(out.current);
      if(Array.isArray(out.available)){
        out.available=out.available.map(item=>{
          const m=this.byRealScopeId.get(item.id);
          const next={...item,id:m?m.opaqueId:item.id,name:m?m.alias:this.scrubText(item.name)};
          if(Array.isArray(next.members)){
            next.members=next.members.map(member=>{
              if(typeof member==='string')return this._personText(member);
              if(member&&typeof member==='object'){
                // Quỹ riêng trong nhóm giữ nguyên nhãn, thành viên thì đổi sang bí danh.
                const cleanName=member.privateFund?this.scrubText(member.name):this._personText(member.name);
                return {...member,name:cleanName};
              }
              return member;
            });
          }
          return next;
        });
      }
      out.note='Chế độ riêng tư đang bật: hồ sơ thành viên dùng bí danh và id mờ (p1, p2…); tên nhóm/quỹ giữ nguyên. Chỉ dùng các phạm vi trong danh sách này cho tham số scope.';
      return this.scrub(out);
    }

    if(toolName==='get_financial_overview'){
      if(out.debt&&Array.isArray(out.debt.items)){
        const partyMap=new Map();
        const personalNames=out.debt.items.filter(item=>item&&item.kind!=='card'&&item.name&&!RE_INSTITUTIONAL_DEBT.test(item.name)).map(item=>item.name);
                for(const name of [...new Set(personalNames)].sort((a,b)=>fold(a).localeCompare(fold(b)))){
          const fn=fold(name);
          if(!fn||partyMap.has(fn))continue;
          const member=this.aliasForName(name);
          partyMap.set(fn,member?member.alias:name);
        }
        out.debt={...out.debt,items:out.debt.items.map(item=>item&&typeof item==='object'&&partyMap.has(fold(item.name))?{...item,name:partyMap.get(fold(item.name))}:item)};
      }
      return this.scrub(out);
    }

    if(toolName==='get_accounts'){
      if(out.kind==='liabilities'&&Array.isArray(out.accounts)){
        const partyMap=new Map();
        const personalNames=out.accounts.filter(item=>item&&item.name&&!RE_INSTITUTIONAL_DEBT.test(item.name)).map(item=>item.name);
                for(const name of [...new Set(personalNames)].sort((a,b)=>fold(a).localeCompare(fold(b)))){
          const fn=fold(name);
          if(!fn||partyMap.has(fn))continue;
          const member=this.aliasForName(name);
          partyMap.set(fn,member?member.alias:name);
        }
        out.accounts=out.accounts.map(item=>item&&typeof item==='object'&&partyMap.has(fold(item.name))?{...item,name:partyMap.get(fold(item.name))}:item);
      }
      out.note='balance âm ở tài khoản tài sản = đang âm/thấu chi; ở tài khoản nợ = số dư nợ. Số tài khoản/thẻ đã được ẩn.';
      return this.scrub(out);
    }

    if(toolName==='get_credit_cards'){
      if(Array.isArray(out.cards)){
        out.cards=out.cards.map(card=>{
          if(!card||typeof card!=='object')return card;
          const {ref,...rest}=card;
          return rest;
        });
      }
      return this.scrub(out);
    }

    if(toolName==='get_insurance'||toolName==='get_insurance_contract'){
      const sanitizeContract=c=>{
        if(!c||typeof c!=='object')return c;
        const {policyNo,policyholder,beneficiary,insuredBirth,...rest}=c;
        const next={...rest};
        if(policyNo)next.hasPolicyNo=true;
        if(typeof next.insured==='string')next.insured=this._personText(next.insured);
        if(Array.isArray(next.coInsured))next.coInsured=next.coInsured.map(n=>this._personText(n));
        if(Array.isArray(next.claims)){
          next.claims=next.claims.map(cl=>{
            if(!cl||typeof cl!=='object')return cl;
            const {claimNo,source,...clRest}=cl;
            return {...clRest,...(claimNo?{hasClaimNo:true}:{})};
          });
        }
        return next;
      };
      if(toolName==='get_insurance'){
        if(Array.isArray(out.contracts))out.contracts=out.contracts.map(sanitizeContract);
        if(Array.isArray(out.coverageByPerson)){
          out.coverageByPerson=out.coverageByPerson.map(item=>item&&typeof item==='object'?{...item,insured:this._personText(item.insured)}:item);
        }
      }else{
        out=sanitizeContract(out);
      }
      return this.scrub(out);
    }

    if(toolName==='get_financial_freedom'){
      // Nạp động tên + ngày sinh con cái ngay cả khi DB chưa có (vd. môi trường test/mock).
      let registeredAny=false;
      if(Array.isArray(out.children)){
        for(const child of out.children){
          if(child?.name||child?.birth){
            this.registerPerson(child.name,child.birth,{recompile:false});
            registeredAny=true;
          }
        }
        if(registeredAny)this._compilePatterns();
        out.children=out.children.map(child=>{
          const age=ageOf(child?.birth,out.asOf||this.today);
          return {name:this._personText(child?.name),...(age!==null?{age}:{})};
        });
      }
      if(out.retirement&&typeof out.retirement==='object'&&Array.isArray(out.retirement.people)){
        out.retirement={...out.retirement,people:out.retirement.people.map(p=>{
          if(!p||typeof p!=='object')return p;
          const {birth,...rest}=p;
          return {...rest,person:this._personText(rest.person)};
        })};
      }
      return this.scrub(out);
    }

    if(toolName==='get_goals'||toolName==='get_goal'){
      const cleanShared=list=>{
        if(!Array.isArray(list))return list;
        const cleaned=[];
        for(const item of list){
          if(typeof item!=='string')continue;
          const hit=this.aliasForName(item);
          if(hit){cleaned.push(hit.alias);continue}
          if(item.includes('@'))continue; // bỏ email chia sẻ
          cleaned.push(this.scrubText(item));
        }
        return cleaned.length?cleaned:undefined;
      };
      const cleanSource=source=>{
        if(typeof source!=='string')return source;
        if(source.includes('AI đọc'))return 'AI đọc từ tệp';
        if(source.includes('mẫu'))return 'Nhập từ tệp mẫu';
        return undefined;
      };
      if(toolName==='get_goals'&&Array.isArray(out.goals)){
        out.goals=out.goals.map(goal=>goal&&typeof goal==='object'?{...goal,sharedWith:cleanShared(goal.sharedWith)}:goal);
      }else if(toolName==='get_goal'){
        out.sharedWith=cleanShared(out.sharedWith)||[];
        if(out.breakdown&&typeof out.breakdown==='object'&&out.breakdown.source){
          out.breakdown={...out.breakdown,source:cleanSource(out.breakdown.source)};
        }
      }
      return this.scrub(out);
    }

    if(toolName==='get_group_breakdown'){
      if(Array.isArray(out.members)){
        out.members=out.members.map(item=>{
          if(!item||typeof item!=='object'||item.common)return item;
          const mapped=this.aliasForName(item.name)||this.aliasForName(item.label);
          return mapped?{...item,name:mapped.alias,...(item.label!==undefined?{label:mapped.alias}:{})}:item;
        });
      }
      if(Array.isArray(out.contributedToCommon)){
        out.contributedToCommon=out.contributedToCommon.map(item=>item&&typeof item==='object'?{...item,...(typeof item.name==='string'?{name:this._personText(item.name)}:{}),...(typeof item.label==='string'?{label:this._personText(item.label)}:{})}:item);
      }
      return this.scrub(out);
    }

    if(toolName==='get_capital_report'){
      if(Array.isArray(out.people)){
        out.people=out.people.map(item=>item&&typeof item==='object'?{...item,...(typeof item.name==='string'?{name:this._personText(item.name)}:{}),...(typeof item.label==='string'?{label:this._personText(item.label)}:{})}:typeof item==='string'?this._personText(item):item);
      }
      return this.scrub(out);
    }

    if(toolName==='get_debts'){
      // Tên đối tác cá nhân (người vay / cho vay): bí danh nếu bảng chung hoặc MCP_MEMBER_ALIASES có, không thì giữ tên.
      const counterpartyMap=new Map();
      const rawNames=[];
      for(const row of out.iOwe?.borrowedFromPeople?.rows||[])if(row?.name)rawNames.push(row.name);
      for(const row of out.owedToMe?.rows||[])if(row?.name)rawNames.push(row.name);
            for(const name of [...new Set(rawNames)].sort((a,b)=>fold(a).localeCompare(fold(b)))){
        const fn=fold(name);
        if(!fn||counterpartyMap.has(fn))continue;
        const member=this.aliasForName(name);
        counterpartyMap.set(fn,member?member.alias:name);
      }
      const anonParty=name=>counterpartyMap.get(fold(name))||this._personText(name);
      if(out.iOwe&&typeof out.iOwe==='object'){
        out.iOwe={...out.iOwe};
        if(out.iOwe.borrowedFromPeople&&Array.isArray(out.iOwe.borrowedFromPeople.rows)){
          out.iOwe.borrowedFromPeople={...out.iOwe.borrowedFromPeople,rows:out.iOwe.borrowedFromPeople.rows.map(row=>row&&typeof row==='object'?{...row,name:anonParty(row.name)}:row)};
        }
        if(Array.isArray(out.iOwe.items)){
          out.iOwe.items=out.iOwe.items.map(item=>item&&typeof item==='object'&&counterpartyMap.has(fold(item.name))?{...item,name:counterpartyMap.get(fold(item.name))}:item);
        }
      }
      if(out.owedToMe&&typeof out.owedToMe==='object'&&Array.isArray(out.owedToMe.rows)){
        out.owedToMe={...out.owedToMe,rows:out.owedToMe.rows.map(row=>row&&typeof row==='object'?{...row,name:anonParty(row.name)}:row)};
      }
      return this.scrub(out);
    }

    if(toolName==='search_transactions'&&this.txSummaryOnly){
      out.transactions=[];
      out.transactionsOmittedByPrivacy=true;
      return this.scrub(out);
    }

    return this.scrub(out);
  }
}

module.exports={
  PrivacyGuard,
  fold,
  envFlag,
  parseAliases,
  parsePrivacyConfig,
  resolvePrivacy,
  loadDbSecrets,
  isMemberScope,
  ageOf
};
