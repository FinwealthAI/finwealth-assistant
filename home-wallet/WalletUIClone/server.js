const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const {AsyncLocalStorage} = require('async_hooks');

const port = Number(process.env.PORT || 8080);
const fireflyUrl = (process.env.FIREFLY_URL || 'http://app:8080').replace(/\/$/, '');
const tokenFile = process.env.FIREFLY_TOKEN_FILE;
const defaultToken = (process.env.FIREFLY_TOKEN || (tokenFile && fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, 'utf8') : '')).trim().replace(/^Bearer\s+/i, '');
const profilesFile = process.env.FIREFLY_PROFILES_FILE || path.join(__dirname,'profiles.json');
const root = __dirname;
const categoryTaxonomyFile=path.join(__dirname,'category-taxonomy.json');
const categoryTaxonomy=JSON.parse(fs.readFileSync(categoryTaxonomyFile,'utf8'));
const taxonomyByParent=new Map((categoryTaxonomy.categories||[]).map(item=>[item.name,new Set((item.children||[]).map(child=>child.name))]));
const health=require('./health');
const invest=require('./invest');
const {openDatabase}=require('./db');
const topup=require('./topup');
const capitalLib=require('./capital');
const internalLoanLib=require('./internal-loan');
const contributionLib=require('./contribution');
const billsLib=require('./bills');
const provision=require('./provision');
const insuranceLib=require('./insurance');
const socialLib=require('./social');
const cardLib=require('./card');
const upcomingLib=require('./upcoming');
const subaccount=require('./subaccount');
const budgetLib=require('./budget');
const goalsLib=require('./goals');
const goalImport=require('./goal-import');
const auth=require('./auth');
const mailer=require('./mailer');
const mailSink=require('./mailsink');
const totp=require('./totp');
const qrcode=require('./qrcode');
const advisorLib=require('./advisor');
const advisorFiles=require('./advisor-files');
const advisorActions=require('./advisor-actions');
const {createReader:createAdvisorReader}=require('./advisor-reader');
// Mặc định dùng chung + phần riêng của người dùng ở WALLET_CONFIG_DIR/health-config.local.json (xem local-config.js).
const healthConfig=require('./local-config').loadConfig('health-config.json');
const categoriesLib=require('./categories');
const giftsLib=require('./gifts');
const aliasLinks=require('./alias-links');
const {createSharedAliasPool}=require('./shared-aliases');
// Luật chọn hạng mục dùng chung (category-rules.json) và bộ kiểm hạng mục hợp lệ khi ghi.
// Dựng lại mỗi lần dùng vì phụ thuộc phân nhóm hạng mục người dùng đổi ở Cài đặt (rẻ: vài chục regex).
const categoryRulesData=categoriesLib.loadRules();
const categoryRules=()=>categoriesLib.createCategoryRules({taxonomy:categoryTaxonomy,rules:categoryRulesData,config:healthConfig,savedGroups:store.globalCategoryGroups()});
// Chuẩn hóa hạng mục của một khoản thu/chi trước khi ghi: tên hạng mục con → hạng mục cha + hạng mục con, tên cũ (aliases) → tên đúng.
// Hạng mục không hợp lệ: báo lỗi 400 kèm gợi ý, TRỪ khi đang sửa giao dịch cũ và giữ nguyên hạng mục cũ (existing) thì vẫn cho lưu như cũ.
function checkedCategory(category,subcategory,{existing,description,forbidDebt=false}={}){
  const name=String(category||'').trim(),sub=String(subcategory||'').trim();
  if(!name)return {category:'',subcategory:sub};
  if(existing!==undefined&&existing!==null&&invest.norm(existing)===invest.norm(name))return {category:name,subcategory:sub};
  const rules=categoryRules(),resolved=rules.resolve(name,sub);
  if(forbidDebt&&isDebtCategory(resolved.category))throw badRequest(`Hạng mục “${resolved.category}” thuộc nghiệp vụ vay/nợ, không ghi ở tab Chi/Thu. Hãy chuyển sang tab Cho vay / Đi vay / Thu nợ / Trả nợ.`);
  if(resolved.valid)return {category:resolved.category,subcategory:resolved.subcategory,changed:resolved.changed};
  if(resolved.changed==='child'||rules.isValid(resolved.category))throw badRequest(`Hạng mục con “${sub}” không thuộc hạng mục “${resolved.category}”.`);
  const near=rules.nearestParent(name,description);
  throw badRequest(`Hạng mục “${name}” không nằm trong danh sách hạng mục cha.${near?` Gợi ý: “${near}”.`:''} Hãy chọn hạng mục cha trong danh sách (hạng mục cũ chỉ giữ được khi sửa giao dịch đã có).`);
}
const SUBCATEGORY_TAG_PREFIX='homewallet-subcategory:';
const PROPERTY_TAG_PREFIX='homewallet-property:';
const DEBT_UI_TYPES=['lend','borrow','collect','repay'];
const DEBT_UI_TAGS=new Set(DEBT_UI_TYPES.map(item=>`wallet-ui:${item}`));
// Bút toán dự phòng nợ phải thu là điều chỉnh định giá không bằng tiền, loại khỏi thu/chi như các giao dịch vay/nợ.
const CAPITAL_CATEGORIES=new Set((healthConfig.capitalCategories||[]).map(name=>String(name).normalize('NFC').trim().toLowerCase()));
const isCapitalCategory=name=>CAPITAL_CATEGORIES.has(String(name||'').normalize('NFC').trim().toLowerCase());
const DEBT_CATEGORIES=new Set((healthConfig.debtCategories||[]).map(name=>String(name).normalize('NFC').trim().toLowerCase()));
const isDebtCategory=name=>DEBT_CATEGORIES.has(String(name||'').normalize('NFC').trim().toLowerCase());
// Góp vốn (chuyển tài sản giữa các hồ sơ trong một gia đình) cũng chỉ dời tài sản, không phải thu/chi, nên loại như vay/nợ.
const isDebtMovement=item=>(item.capital===undefined?isCapitalCategory(item.category):item.capital)||(item.tags||[]).some(tag=>DEBT_UI_TAGS.has(String(tag))||tag===provision.PROVISION_FLAG||tag===internalLoanLib.INTERNAL_LOAN_FLAG);
const requestContext=new AsyncLocalStorage(),categoryCaches=new Map(),categoryTypeCaches=new Map(),debtReportCaches=new Map(),dataCaches=new Map(),inflightRequests=new Map(),cacheGenerations=new Map();
function readProfiles(){try{const parsed=JSON.parse(fs.readFileSync(profilesFile,'utf8'));return Array.isArray(parsed.profiles)?parsed.profiles.filter(item=>item&&item.id&&item.name&&item.token):[]}catch{return []}}
let profiles=readProfiles();
// Hồ sơ tổng hợp (vd. "Cả nhà"): chỉ xem, gộp dữ liệu của các hồ sơ thành viên; thêm thành viên mới (vd. hồ sơ vợ) là thêm id vào danh sách members.
function readGroups(){try{const parsed=JSON.parse(fs.readFileSync(profilesFile,'utf8'));return Array.isArray(parsed.groups)?parsed.groups.filter(item=>item&&item.id&&item.name&&Array.isArray(item.members)):[]}catch{return []}}
let groups=readGroups();
function saveProfiles(){fs.writeFileSync(profilesFile,JSON.stringify({profiles,groups},null,2),{mode:0o600})}
if(!profiles.length&&defaultToken){profiles=[{id:'primary',name:'Tài khoản chính',token:defaultToken}];try{saveProfiles()}catch(error){console.error(`Không lưu được hồ sơ mặc định: ${error.message}`)}}
const profileKey=()=>requestContext.getStore()?.profileId||'primary';
const groupMembers=()=>requestContext.getStore()?.members||null;
const inMember=(member,work)=>requestContext.run({...requestContext.getStore(),profileId:member.id,token:member.token,members:null},work);
const eachMember=work=>Promise.all(groupMembers().map(member=>inMember(member,()=>work(member))));
// Nhóm thu hồi thủ công (vd. nợ xấu) lưu theo hồ sơ nơi người dùng chọn. Hồ sơ tổng hợp không có ghi đè riêng nên gộp của mọi thành viên (id tài khoản Firefly là duy nhất), nếu không báo cáo tổng sẽ bỏ qua lựa chọn đó và quay về phân nhóm tự động.
const debtOverrides=()=>{const members=groupMembers();return members?new Map(members.flatMap(member=>[...store.debtOverrides(member.id)])):store.debtOverrides(profileKey())};
// Xóa riêng đệm có khóa bắt đầu bằng prefix của hồ sơ đang xem (không làm nguội dữ liệu Firefly): dùng khi chỉ dữ liệu cục bộ thay đổi, ví dụ mục tiêu.
const dropDataCache=prefix=>{const full=`${profileKey()}:${prefix}`;for(const key of [...dataCaches.keys()])if(key.startsWith(full))dataCaches.delete(key)};
// Mỗi lần xóa đệm tăng "thế hệ" của hồ sơ; lần tải bắt đầu trước đó không được ghi kết quả (đã cũ) trở lại đệm.
const cacheGeneration=key=>cacheGenerations.get(key)||0;
function clearProfileCaches(selectedKey=profileKey(),cascade=true){
  cacheGenerations.set(selectedKey,cacheGeneration(selectedKey)+1);
  categoryCaches.delete(selectedKey);
  for(const cacheKey of debtReportCaches.keys())if(cacheKey.startsWith(`${selectedKey}:`))debtReportCaches.delete(cacheKey);
  for(const cacheKey of dataCaches.keys())if(cacheKey.startsWith(`${selectedKey}:`))dataCaches.delete(cacheKey);
  for(const cacheKey of inflightRequests.keys())if(cacheKey.startsWith(`${selectedKey}:`))inflightRequests.delete(cacheKey);
  // Hồ sơ tổng hợp đọc lại từ thành viên: thành viên đổi thì tổng hợp chứa nó phải đọc lại, và làm mới tổng hợp thì làm mới cả thành viên.
  if(cascade)for(const group of groups){
    if(group.id===selectedKey)group.members.forEach(id=>clearProfileCaches(id,false));
    else if(group.members.includes(selectedKey))clearProfileCaches(group.id,false);
  }
}

// Phản hồi JSON lớn (dashboard, báo cáo hàng trăm KB) được nén gzip khi trình duyệt cho phép: nhẹ đi khoảng 6 lần, đáng kể khi truy cập qua điện thoại.
const SECURITY_HEADERS={'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'};
const acceptsGzip=req=>/\bgzip\b/.test(String(req?.headers?.['accept-encoding']||''));
function json(res, status, body) {
  const text=JSON.stringify(body),headers={...SECURITY_HEADERS,'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'};
  if(text.length>1024&&acceptsGzip(res.req)){res.writeHead(status,{...headers,'Content-Encoding':'gzip','Vary':'Accept-Encoding'});return res.end(zlib.gzipSync(text,{level:4}))}
  res.writeHead(status,headers);res.end(text);
}
const FIREFLY_TIMEOUT_MS=30_000;
async function fireflyWithToken(endpoint, selectedToken, options = {}) {
  if (!selectedToken) throw Object.assign(new Error('Hồ sơ chưa có token Firefly.'), {status:503});
  const {timeoutMs,...fetchOptions}=options;
  let response;
  try {
    response = await fetch(`${fireflyUrl}/api/v1${endpoint}`, {
      signal:fetchOptions.signal||AbortSignal.timeout(timeoutMs||FIREFLY_TIMEOUT_MS),
      ...fetchOptions,
      headers:{Accept:'application/vnd.api+json',Authorization:`Bearer ${selectedToken}`,'Content-Type':'application/json',...(fetchOptions.headers||{})}
    });
  } catch (error) {
    if (error?.name==='TimeoutError') throw Object.assign(new Error('Firefly không phản hồi kịp.'), {status:504});
    throw error;
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const details = body.errors ? Object.values(body.errors).flat().join(' ') : body.message;
    throw Object.assign(new Error(details || `Firefly HTTP ${response.status}`), {status:response.status});
  }
  return body;
}
async function firefly(endpoint, options = {}) {
  // Hồ sơ tổng hợp không có token; không để rơi về token mặc định vì sẽ đọc/ghi nhầm dữ liệu của một hồ sơ.
  if(groupMembers())throw Object.assign(new Error('Mục này chưa hỗ trợ xem tổng hợp. Hãy chọn một hồ sơ cụ thể.'),{status:501});
  return fireflyWithToken(endpoint,requestContext.getStore()?.token||defaultToken,options);
}
// Trang đầu cho biết tổng số trang; các trang còn lại tải song song (tối đa 4) thay vì lần lượt: đọc cả lịch sử giao dịch nhanh hơn khoảng 2,5 lần.
async function allPages(endpoint, limit=100) {
  const join=endpoint.includes('?')?'&':'?',first = await firefly(`${endpoint}${join}limit=${limit}`),pages=Number(first.meta?.pagination?.total_pages)||0;
  if(pages>1){
    const rest=new Array(pages-1);let nextIndex=0;
    await Promise.all(Array.from({length:Math.min(4,pages-1)},async()=>{while(nextIndex<rest.length){const index=nextIndex++;rest[index]=(await firefly(`${endpoint}${join}limit=${limit}&page=${index+2}`)).data||[]}}));
    return (first.data||[]).concat(...rest);
  }
  if(pages===1)return first.data||[];
  let data = first.data || [], next = first.links?.next;
  while (next) {
    const url = new URL(next); const page = await firefly(`${url.pathname.replace('/api/v1','')}${url.search}`);
    data = data.concat(page.data || []); next = page.links?.next;
  }
  return data;
}
// Hết hạn đệm nhưng chưa quá STALE_WINDOW thì trả ngay dữ liệu cũ và làm mới ngầm: người dùng không phải chờ Firefly đọc lại cả lịch sử (vài giây).
// Ghi từ giao diện luôn xóa đệm (clearProfileCaches) nên không bao giờ thấy dữ liệu cũ sau khi tự sửa; chỉ sửa ngoài app mới chậm tối đa vài phút (bấm Làm mới để lấy ngay).
const STALE_WINDOW=5*60_000;
async function cached(key,ttl,loader,staleWindow=STALE_WINDOW){
  const profile=profileKey(),scopedKey=`${profile}:${key}`,now=Date.now(),current=dataCaches.get(scopedKey),generation=cacheGeneration(profile);
  if(current&&current.expires>now)return current.data;
  const refresh=()=>{
    if(inflightRequests.has(scopedKey))return inflightRequests.get(scopedKey);
    const promise=Promise.resolve().then(loader).then(data=>{if(cacheGeneration(profile)===generation)dataCaches.set(scopedKey,{data,expires:Date.now()+ttl});return data}).finally(()=>{if(inflightRequests.get(scopedKey)===promise)inflightRequests.delete(scopedKey)});
    inflightRequests.set(scopedKey,promise);
    return promise;
  };
  const effectiveStale=requestContext.getStore()?.noStale?0:staleWindow;
  if(current&&effectiveStale>0&&now-current.expires<effectiveStale){refresh().catch(error=>console.error(`Làm mới ngầm thất bại (${scopedKey}): ${error.message}`));return current.data}
  return refresh();
}
const account = item => {const attributes=item.attributes,match=String(attributes.notes||'').match(/\[WALLET_SAVING\](\{.*\})/s);let savingMeta=null;try{if(match)savingMeta=JSON.parse(match[1])}catch{}return {id:item.id,name:attributes.name,balance:Number(attributes.current_balance||0),active:attributes.active!==false,includeNetWorth:attributes.include_net_worth!==false,type:attributes.type,typeLabel:attributes.account_role||attributes.type,liabilityDirection:attributes.liability_direction,interest:attributes.interest,interestPeriod:attributes.interest_period,savingMeta,openingDate:String(attributes.opening_balance_date||'').slice(0,10)||null,notes:attributes.notes||'',sponsor:attributes.type==='asset'?topup.sponsorOf(attributes.name,healthConfig):null,invest:invest.parseInvestMeta(attributes.notes),card:attributes.account_role==='ccAsset'?cardLib.parseCardMeta(attributes.notes):null,subOf:subaccount.parse(attributes.notes)?.parent||null,fund:subaccount.isFund(attributes.notes),counterpartyProfileId:attributes.type==='asset'?null:(internalLoanLib.parseAccountMarker(attributes.notes)?.profileId||null),group:attributes.type==='asset'?invest.accountGroup(attributes.name,attributes.account_role,attributes.notes,healthConfig):'liability'}};
function cookieValue(req,name){const match=String(req.headers.cookie||'').split(';').map(item=>item.trim()).find(item=>item.startsWith(`${name}=`));if(!match)return null;try{return decodeURIComponent(match.slice(name.length+1))}catch{return null}}
// Phiên đăng nhập không phải chủ (owner) Firefly chỉ thấy các hồ sơ của chính user Firefly đó; chủ thấy tất cả.
function visibleProfiles(session){return session&&session.profileIds?profiles.filter(item=>session.profileIds.has(item.id)):profiles}
// Nhóm ở chế độ "members" (openMembers): ai vào được ít nhất một hồ sơ thành viên của nhóm thì xem thêm được từng hồ sơ thành viên khác (chỉ đọc). Hồ sơ quỹ riêng (fund) không bao giờ được chia sẻ kiểu này.
function sharedProfiles(session){
  if(!session||!session.profileIds)return [];
  const own=new Set(visibleProfiles(session).map(item=>item.id)),shared=new Map();
  for(const group of groups){
    if(!group.openMembers)continue;
    if(!group.members.some(id=>own.has(id)&&!profiles.find(item=>item.id===id)?.fund))continue;
    for(const id of group.members){const profile=profiles.find(item=>item.id===id);if(profile&&!profile.fund&&!own.has(id))shared.set(id,profile)}
  }
  return [...shared.values()];
}
// Chỉ thấy hồ sơ tổng hợp khi thấy được mọi thành viên của nó.
// Hồ sơ tổng hợp có danh sách viewers (email) thì chỉ đúng những người đó xem được; có anyMember thì ai thấy ít nhất một thành viên cũng xem được (chỉ đọc); không có gì thì xem được khi thấy mọi thành viên của nó.
function groupAllowed(group,session,visibleIds){
  if(!group.members.length||group.members.some(id=>!profiles.some(item=>item.id===id)))return false;
  if(Array.isArray(group.viewers)&&group.viewers.length)return Boolean(session?.email)&&group.viewers.some(email=>String(email).trim().toLowerCase()===String(session.email).trim().toLowerCase());
  return group.anyMember?group.members.some(id=>visibleIds.has(id)):group.members.every(id=>visibleIds.has(id));
}
function visibleGroups(session){
  const ids=new Set(visibleProfiles(session).map(item=>item.id));
  return groups.filter(group=>groupAllowed(group,session,ids)).map(group=>({id:group.id,name:group.name,group:true,members:group.members.map(id=>profiles.find(item=>item.id===id))}));
}
function selectedProfile(req,session){const list=[...visibleProfiles(session),...sharedProfiles(session),...visibleGroups(session)],id=cookieValue(req,'homewallet_profile');return list.find(item=>item.id===id)||list[0]||null}
// Quyền của phiên được chụp lúc đăng nhập (chủ hay không, hồ sơ nào). Phiên sống lâu (web 30 ngày; phiên của kết nối MCP được cấp lại liên tục theo quyền chụp lúc tạo kết nối)
// nên mỗi lần dùng, quyền được đối chiếu lại với chủ token hiện tại của từng hồ sơ (làm mới tối đa 10 phút một lần): rút quyền trong profiles.json/Firefly có hiệu lực ngay.
// Chỉ THU HẸP, không mở rộng: hồ sơ chưa xác định được chủ (Firefly lỗi, hồ sơ mới thêm) giữ nguyên quyền đã chụp; được giao thêm hồ sơ thì phải đăng nhập lại.
const OWNER_CHECK_MS=10*60_000;
let ownerCheck={at:0,list:null,pending:null};
function rememberOwners(list){ownerCheck={at:Date.now(),list,pending:null}}
function refreshOwnerCheck(){
  if(ownerCheck.pending||Date.now()-ownerCheck.at<OWNER_CHECK_MS)return;
  ownerCheck.pending=profileOwners().then(rememberOwners).catch(error=>{console.error(`Không đối chiếu được chủ hồ sơ: ${error.message}`);ownerCheck={...ownerCheck,at:Date.now(),pending:null}});
}
function sessionRights(row){
  refreshOwnerCheck();
  const list=ownerCheck.list,stored={owner:row.owner,profileIds:row.owner?null:new Set(row.profileIds)};
  if(!list)return stored;
  const known=new Map(list.filter(item=>!item.failed).map(item=>[item.id,item])),unknown=id=>!known.has(id);
  const mine=[...known.values()].filter(item=>item.email===row.email);
  if(row.owner&&(mine.some(item=>item.owner)||list.some(item=>item.failed)))return stored;
  const ids=row.owner?mine.map(item=>item.id):row.profileIds.filter(id=>unknown(id)||mine.some(item=>item.id===id));
  return ids.length?{owner:false,profileIds:new Set(ids)}:null;
}
function currentSession(req){
  const token=cookieValue(req,auth.SESSION_COOKIE);if(!/^[0-9a-f]{64}$/.test(token||''))return null;
  const row=store.authSession(auth.hash(token));if(!row)return null;
  if(Date.parse(row.expiresAt)<=Date.now()){store.deleteAuthSession(row.tokenHash);return null}
  const rights=sessionRights(row);if(!rights)return null;
  return {hash:row.tokenHash,email:row.email,...rights};
}
function selectProfileCookie(res,id){res.setHeader('Set-Cookie',`homewallet_profile=${encodeURIComponent(id)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`)}
async function readJsonBody(req,limit=20000){let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>limit)throw Object.assign(new Error('Dữ liệu quá lớn.'),{status:413})}return JSON.parse(raw||'{}')}
function transactionSubcategory(transaction){
  const tag=(transaction.tags||[]).map(String).find(item=>item.startsWith(SUBCATEGORY_TAG_PREFIX));
  if(tag)return tag.slice(SUBCATEGORY_TAG_PREFIX.length).trim();
  const match=String(transaction.notes||'').match(/(?:^|\n)Hạng mục con:\s*(.+?)(?:\n|$)/);
  return match?match[1].trim():'';
}
// Tiền nhận từ quỹ riêng (chân "in" của Chuyển nội bộ do app tạo, chân "out" nằm ở hồ sơ quỹ): với hồ sơ nhận (Bích, gia đình) đó là nguồn thu nên tính vào thu nhập.
// Các chân chuyển nội bộ khác vẫn là dời tiền giữa hai hồ sơ, không phải thu/chi. Hồ sơ tổng hợp có cả hai hồ sơ thì chân này là nội bộ (xem getGroupTransactions).
function fundIncomeFrom(t){
  if(t.type!=='deposit')return '';
  const info=capitalLib.parseMarker(t.notes);
  if(!info||info.kind!=='fund'||info.leg!=='in')return '';
  return profiles.some(item=>item.id===info.from&&item.fund)&&!profiles.some(item=>item.id===info.to&&item.fund)?info.from:'';
}
const transaction = (group,t) => ({id:group.id,journalId:t.transaction_journal_id,type:t.type,date:t.date,amount:Number(t.amount),description:t.description,category:t.category_name,subcategory:transactionSubcategory(t),sourceId:t.source_id,destinationId:t.destination_id,sourceName:t.source_name,destinationName:t.destination_name,tags:t.tags||[],budgetId:t.budget_id||null,budgetName:t.budget_name||null,billId:t.bill_id||null,billName:t.bill_name||null,notes:t.notes||'',capital:isCapitalCategory(t.category_name)&&!fundIncomeFrom(t),fundFrom:fundIncomeFrom(t),internalLoan:internalLoanLib.parseTxnMarker(t.notes)});
// "Hôm nay" theo giờ Việt Nam; toISOString() là UTC nên trước 7h sáng sẽ bị lùi một ngày.
const appTimeZone=process.env.TZ||'Asia/Ho_Chi_Minh',localDateFormat=new Intl.DateTimeFormat('en-CA',{timeZone:appTimeZone,year:'numeric',month:'2-digit',day:'2-digit'});
const todayLocal=()=>localDateFormat.format(new Date());
const validDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(value||'');
const validMonth=value=>/^\d{4}-\d{2}$/.test(value||'');
function monthEnd(month){const date=new Date(`${month}-01T00:00:00Z`);date.setUTCMonth(date.getUTCMonth()+1);date.setUTCDate(0);return date.toISOString().slice(0,10)}
function shiftMonth(month,offset){const date=new Date(`${month}-01T00:00:00Z`);date.setUTCMonth(date.getUTCMonth()+offset);return date.toISOString().slice(0,7)}
function monthWindow(endMonth,count){const months=[];for(let offset=count-1;offset>=0;offset--)months.push(shiftMonth(endMonth,-offset));return {months,start:`${months[0]}-01`,end:monthEnd(months.at(-1))}}
function inRange(item,start,end){const date=String(item.date||'').slice(0,10);return date>=start&&date<=end}
async function getAccounts(requested){
  if(groupMembers())return subaccount.fold((await eachMember(async member=>(await getAccounts(requested)).map(item=>({...item,profileId:member.id,profileName:member.name,profileLabel:contributorOf(member)})))).flat());
  const type=requested==='liabilities'?'liabilities':'asset';
  // Quỹ tách từ ví cho mục tiêu (cùng hồ sơ): ví cha mang danh sách quỹ con và số dư ngân hàng gộp, để đối chiếu sao kê (subaccount.attachFunds).
  const data=await cached(`accounts:${type}`,30_000,async()=>subaccount.attachFunds((await allPages(`/accounts?type=${type}`)).map(account)));
  return requested==='savings'?data.filter(item=>item.typeLabel==='savingAsset'):data;
}
// Loại thu/chi của hạng mục buộc Firefly cộng dồn toàn bộ lịch sử (~5s), nên giữ lâu và làm mới ngầm.
// Không xóa khi ghi giao dịch: lượt dùng 12 tháng gần nhất đã bù cho hạng mục vừa được dùng lần đầu.
const CATEGORY_TYPES_TTL=12*3600_000;
function categoryTypes(){
  const key=profileKey(),entry=categoryTypeCaches.get(key)||{};categoryTypeCaches.set(key,entry);
  if(!entry.promise&&!(entry.expires>Date.now())){
    entry.promise=allPages(`/categories?start=1970-01-03&end=${todayLocal()}`).then(items=>{entry.data=new Map(items.map(item=>{const attributes=item.attributes||{};return [String(item.id),[...(attributes.spent?.length?['expense']:[]),...(attributes.earned?.length?['income']:[])]]}));entry.expires=Date.now()+CATEGORY_TYPES_TTL;return entry.data}).finally(()=>{entry.promise=null});
  }
  if(entry.data){entry.promise?.catch(error=>console.error(`Không làm mới được loại hạng mục: ${error.message}`));return Promise.resolve(entry.data)}
  return entry.promise;
}
async function getTransactions(start,end,accountId=null){
  if(groupMembers())return getGroupTransactions(start,end,accountId);
  const safeAccount=/^\d+$/.test(String(accountId||''))?String(accountId):'',base=safeAccount?`/accounts/${safeAccount}/transactions`:'/transactions';
  return cached(`transactions:${safeAccount||'all'}:${start}:${end}`,45_000,async()=>{
    const groups=await allPages(`${base}?start=${start}&end=${end}`,1000);
    return groups.flatMap(group=>(group.attributes.transactions||[]).map(item=>transaction(group,item)));
  });
}
// Giao dịch của mọi thành viên. Tài khoản thuộc đúng một thành viên nên chỉ hỏi thành viên đó.
async function getGroupTransactions(start,end,accountId){
  let members=groupMembers(),idOf=()=>accountId;const memberIds=new Set(members.map(member=>member.id));
  const accounts=(await Promise.all(['asset','liabilities'].map(getAccounts))).flat();
  if(accountId){
    // Tài khoản gộp (có tiểu khoản) hỏi từng hồ sơ bằng đúng id tài khoản của hồ sơ đó.
    const row=accounts.find(item=>String(item.id)===String(accountId)||(item.parts||[]).some(part=>String(part.id)===String(accountId))),own=new Map((row?(row.parts||[row]):[]).map(part=>[part.profileId,String(part.id)]));
    members=members.filter(member=>own.has(member.id));idOf=member=>own.get(member.id);
  }
  const redirects=subaccount.redirects(accounts);
  const parts=await Promise.all(members.map(member=>inMember(member,async()=>{
    const label=contributorOf(member);
    return (await getTransactions(start,end,idOf(member))).map(item=>({...item,profileId:member.id,profileName:member.name,profileLabel:label}));
  })));
  // Tiền nhận từ quỹ riêng mà quỹ cũng nằm trong nhóm: hai chân cùng nhóm nên là dời tiền nội bộ, không tính thu.
  // Ghép theo từng hồ sơ thì Bích hết rồi mới tới Quỹ dự trữ; phải xếp lại mới → cũ như Firefly, nếu không dòng của hồ sơ sau bị đẩy xuống cuối danh sách
  // và số dư từng dòng (tính ngược từ số dư hiện tại) sai trên tài khoản gộp. Sắp xếp ổn định: cùng thời điểm thì giữ thứ tự cũ.
  return subaccount.remap(parts.flat().map(item=>{const next=item.fundFrom&&memberIds.has(item.fundFrom)?{...item,capital:true}:item;return internalLoanLib.isInternalTxnInGroup(next,memberIds)?{...next,internalLoanInGroup:true}:next}),redirects).sort((a,b)=>(Date.parse(b.date)||0)-(Date.parse(a.date)||0));
}
async function getSummary(month){
  if(groupMembers()){const parts=await eachMember(()=>getSummary(month));return {netWorth:parts.reduce((sum,item)=>sum+item.netWorth,0),formatted:null,currency:parts[0]?.currency||'VND'}}
  const today=todayLocal(),end=month===today.slice(0,7)?today:monthEnd(month);
  return cached(`summary:${month}:${end}`,60_000,async()=>{
    const data=await firefly(`/summary/basic?start=${month}-01&end=${end}`),netWorth=Object.values(data).find(item=>item.key?.startsWith('net-worth-in-'));
    return {netWorth:Number(netWorth?.monetary_value||0),formatted:netWorth?.value_parsed||null,currency:netWorth?.currency_code||'VND'};
  });
}
function aggregateCashflow(transactions,months){
  const rows=new Map(months.map(month=>[month,{month,income:0,expense:0}]));
  for(const item of transactions){if(isDebtMovement(item))continue;const row=rows.get(String(item.date||'').slice(0,7));if(!row)continue;if(item.type==='deposit')row.income+=Number(item.amount)||0;else if(item.type==='withdrawal')row.expense+=Number(item.amount)||0}
  return months.map(month=>rows.get(month));
}
async function getCashflow(endMonth,count){
  const window=monthWindow(endMonth,count),transactions=await getTransactions(window.start,window.end);
  return aggregateCashflow(transactions,window.months);
}
const BILL_FREQUENCIES=['weekly','monthly','quarterly','half-year','yearly'];
const BILL_FREQUENCY_LABELS={weekly:'Hàng tuần',monthly:'Hàng tháng',quarterly:'Hàng quý','half-year':'Nửa năm',yearly:'Hàng năm'};
async function getBudgets(month){
  const start=`${month}-01`,end=monthEnd(month);
  return cached(`budgets:${month}`,30_000,async()=>{
    const [items,limits,withoutBudget]=await Promise.all([
      allPages(`/budgets?start=${start}&end=${end}`),
      allPages(`/budget-limits?start=${start}&end=${end}`),
      firefly(`/budgets/transactions-without-budget?start=${start}&end=${end}&limit=1`).catch(()=>null)
    ]);
    const limitByBudget=new Map();
    for(const item of limits){const attributes=item.attributes||{};limitByBudget.set(String(attributes.budget_id),{id:item.id,amount:Math.abs(Number(attributes.amount)||0)})}
    const rows=items.map(item=>{
      const attributes=item.attributes||{},limit=limitByBudget.get(String(item.id))||null,amount=limit?limit.amount:0;
      const spent=Math.abs((attributes.spent||[]).reduce((sum,entry)=>sum+(Number(entry.sum)||0),0));
      return {id:item.id,name:attributes.name||'',active:attributes.active!==false,notes:attributes.notes||null,limitId:limit?.id||null,limit:amount,spent,remaining:amount-spent,percent:amount>0?spent/amount*100:0};
    }).filter(item=>item.name).sort((a,b)=>(b.limit>0)-(a.limit>0)||b.percent-a.percent||b.spent-a.spent||a.name.localeCompare(b.name,'vi'));
    const unbudgeted=Number(withoutBudget?.meta?.pagination?.total||0);
    const totalLimit=rows.reduce((sum,item)=>sum+item.limit,0),totalSpent=rows.reduce((sum,item)=>sum+item.spent,0);
    return {month,start,end,rows,totals:{limit:totalLimit,spent:totalSpent,remaining:totalLimit-totalSpent,percent:totalLimit>0?totalSpent/totalLimit*100:0,unbudgetedCount:unbudgeted}};
  });
}
// ---- Ngân sách chung của nhóm (budget.js): hạn mức tháng cho tổng chi sinh hoạt và từng hạng mục, tính tự động từ chi thật của mọi hồ sơ thành viên.
const categoryParent=new Map();for(const parent of categoryTaxonomy.categories||[])for(const child of parent.children||[])categoryParent.set(child.name,parent.name);
const parentCategoryOf=name=>{const value=String(name||'').trim();return value?(categoryParent.get(value)||value):''};
const groupOfCategoryFor=profileId=>{
  const saved=new Map([...store.categoryGroups(profileId)].map(([name,group])=>[invest.norm(name),group]));
  return name=>{const group=saved.get(invest.norm(name));return health.CATEGORY_GROUPS.some(item=>item.key===group)?group:health.defaultCategoryGroup(name,healthConfig)};
};
// Thiết lập tách "chi lớn một lần" cho báo cáo Tự do tài chính: dùng đúng ngưỡng, từ khóa một lần/năm và hạng mục luôn tính tháng của ngân sách nhóm.
// Hồ sơ nhóm dùng thiết lập của chính nó; hồ sơ thường dùng của nhóm chứa nó đã có ngân sách (ưu tiên nhóm không có hồ sơ quỹ riêng, đông thành viên nhất); không có thì mặc định.
function livingSettingsFor(profileId){
  const fundIds=new Set(profiles.filter(item=>item.fund).map(item=>item.id));
  const own=groups.find(group=>group.id===profileId),candidates=groups.filter(group=>group.members.includes(profileId)&&store.groupBudgets(group.id).size>0)
    .sort((a,b)=>a.members.some(id=>fundIds.has(id))-b.members.some(id=>fundIds.has(id))||b.members.length-a.members.length);
  const source=own||candidates[0],saved=source?store.groupBudgets(source.id):new Map();
  const regular=new Set([...saved.keys()].filter(scope=>scope.startsWith('regular:')).map(scope=>scope.slice('regular:'.length)));
  const annual=budgetLib.annualMatcher([...saved.keys()].filter(scope=>scope.startsWith('annual:')).map(scope=>scope.slice('annual:'.length)));
  return {parentOf:parentCategoryOf,threshold:saved.get(budgetLib.THRESHOLD)||budgetLib.BIG_DEFAULT,regular,annual};
}
const inGroup=(group,work)=>requestContext.run({...requestContext.getStore(),profileId:group.id,token:null,members:group.members},work);
// Nhóm có ngân sách mà hồ sơ đang chọn thuộc về (hoặc chính nhóm đang xem) và người dùng được thấy.
const budgetGroupsFor=session=>{
  const id=profileKey(),viewing=Boolean(groupMembers());
  return visibleGroups(session).filter(group=>viewing?group.id===id:group.members.some(member=>member.id===id)).filter(group=>store.groupBudgets(group.id).size>0);
};
// Các nhóm dùng được cho ngân sách: chủ thấy mọi nhóm (để thiết lập), người khác chỉ nhóm được phép xem. Mỗi phần tử có sẵn hồ sơ thành viên.
function budgetGroupPool(session){
  if(!session?.owner)return visibleGroups(session);
  return groups.map(group=>({id:group.id,name:group.name,group:true,members:group.members.map(id=>profiles.find(item=>item.id===id))})).filter(group=>group.members.length&&group.members.every(Boolean));
}
// Nhóm đang thao tác: ?group=<id> (Cài đặt, Báo cáo chọn nhóm) hoặc nhóm đang xem; run() chạy việc trong ngữ cảnh của nhóm đó.
function budgetTarget(session,url){
  const wanted=url.searchParams.get('group');
  if(!wanted){if(!groupMembers())return null;return {id:profileKey(),memberIds:groupMembers().map(member=>member.id),run:work=>work()}}
  const group=budgetGroupPool(session).find(item=>item.id===wanted);if(!group)throw Object.assign(new Error('Không tìm thấy nhóm.'),{status:404});
  return {id:group.id,memberIds:group.members.map(member=>member.id),run:work=>inGroup(group,work)};
}
// Báo cáo ngân sách của nhóm đang xem cho một tháng (cần ngữ cảnh nhóm). Hạn mức lấy từ SQLite; chưa có hạn mức thì kèm gợi ý theo chi bình quân 12 tháng.
async function groupBudgetReport(month){
  const members=groupMembers();if(!members)throw badRequest('Ngân sách chung chỉ có ở hồ sơ tổng hợp (ví dụ Cả nhà).');
  const groupId=profileKey(),today=todayLocal(),currentMonth=today.slice(0,7),monthKey=validMonth(month)?month:currentMonth;
  return cached(`groupbudget:${monthKey}:${today}`,30_000,async()=>{
    const yearMonths=monthWindow(shiftMonth(currentMonth,-1),12).months,year=monthKey.slice(0,4),saved=store.groupBudgets(groupId),threshold=saved.get(budgetLib.THRESHOLD)||budgetLib.BIG_DEFAULT;
    const from=[`${yearMonths[0]}-01`,`${monthKey}-01`,`${year}-01-01`].sort()[0],to=[monthEnd(yearMonths.at(-1)),monthEnd(monthKey),`${year}-12-31`].sort().at(-1);
    const regular=new Set([...saved.keys()].filter(scope=>scope.startsWith('regular:')).map(scope=>scope.slice('regular:'.length))),annualKeywords=[...saved.keys()].filter(scope=>scope.startsWith('annual:')).map(scope=>scope.slice('annual:'.length)).sort((a,b)=>a.localeCompare(b,'vi'));
    const yearlyNames=[...saved.keys()].filter(scope=>budgetLib.parseScope(scope)?.kind==='yearly').map(scope=>budgetLib.parseScope(scope).key).sort((a,b)=>a.localeCompare(b,'vi')),yearlySet=new Set(yearlyNames);
    const transactions=await getTransactions(from,to),groupOf=groupOfCategoryFor(groupId);
    const {months:buckets,big,yearly:yearlyItems}=budgetLib.bucket({transactions,counted:item=>!isDebtMovement(item),groupOf,parentOf:parentCategoryOf,threshold,regular,annual:budgetLib.annualMatcher(annualKeywords),yearly:yearlySet});
    // Hạng mục cha có chi trong 12 tháng gần nhất mà chưa theo năm: để chọn thêm ở Cài đặt (kể cả hạng mục ngoài sinh hoạt như Bảo hiểm).
    const candidateTotals=new Map();
    for(const item of transactions){
      const monthOf=String(item.date).slice(0,7),name=parentCategoryOf(item.category);
      if(item.type!=='withdrawal'||isDebtMovement(item)||!name||yearlySet.has(name)||monthOf<yearMonths[0]||monthOf>yearMonths.at(-1)||!budgetLib.yearlyAllowed(groupOf(item.category||'')))continue;
      candidateTotals.set(name,(candidateTotals.get(name)||0)+(Number(item.amount)||0));
    }
    const yearlyCandidates=[...candidateTotals].map(([name,last12])=>({name,last12:Math.round(last12)})).sort((a,b)=>b.last12-a.last12);
    const average=budgetLib.averages(buckets,yearMonths),suggested=budgetLib.suggestions(average),memberAverage=budgetLib.memberAverages(buckets,yearMonths);
    const context={current:monthKey===currentMonth,day:Number(today.slice(8,10)),days:Number(monthEnd(monthKey).slice(8,10))},row=buckets.get(monthKey)||{total:0,categories:new Map(),members:{},ids:[]};
    const line=(scope,limit,spent,extra={})=>({scope,name:budgetLib.scopeName(scope),...budgetLib.status({...context,limit,spent}),suggested:scope===budgetLib.LIVING?suggested.living:(suggested.categories.get(scope)||0),average:scope===budgetLib.LIVING?average.livingAverage:(average.categories.get(budgetLib.scopeName(scope))||0),rawAverage:scope===budgetLib.LIVING?average.livingRaw:(average.raw.get(budgetLib.scopeName(scope))||0),spike:scope===budgetLib.LIVING?average.livingSpike:(average.spikes.get(budgetLib.scopeName(scope))||null),...extra});
    const scopes=new Set([...saved.keys()].filter(scope=>scope.startsWith(budgetLib.CAT)));for(const name of row.categories.keys())scopes.add(budgetLib.catScope(name));for(const scope of suggested.categories.keys())scopes.add(scope);
    const categories=[...scopes].filter(scope=>!yearlySet.has(budgetLib.scopeName(scope))).map(scope=>line(scope,saved.get(scope)||0,row.categories.get(budgetLib.scopeName(scope))?.amount||0,{members:row.categories.get(budgetLib.scopeName(scope))?.members||{},ids:row.categories.get(budgetLib.scopeName(scope))?.ids||[],regular:regular.has(budgetLib.scopeName(scope))}))
      .sort((a,b)=>(b.limit>0)-(a.limit>0)||b.percent-a.percent||b.spent-a.spent||a.name.localeCompare(b.name,'vi'));
    // Chi đột xuất theo NĂM dương lịch của tháng đang xem (khoản bất thường trong hạng mục chi đều tháng); hạn mức gợi ý = tổng của 12 tháng gần nhất đã kết thúc.
    const inYear=big.filter(item=>item.date.startsWith(year)).sort((a,b)=>b.amount-a.amount),lastYear=big.filter(item=>item.date.slice(0,7)>=yearMonths[0]&&item.date.slice(0,7)<=yearMonths.at(-1)).reduce((sum,item)=>sum+item.amount,0);
    const bigLine={scope:budgetLib.BIG,name:`Chi đột xuất · năm ${year}`,...budgetLib.status({limit:saved.get(budgetLib.BIG)||0,spent:inYear.reduce((sum,item)=>sum+item.amount,0),current:false,day:1,days:1}),suggested:budgetLib.roundUp(lastYear),average:lastYear,year,threshold,count:inYear.length,ids:inYear.map(item=>item.key),items:inYear.slice(0,60),monthItems:big.filter(item=>item.date.startsWith(monthKey)).sort((a,b)=>b.amount-a.amount)};
    // Hạng mục theo dõi theo NĂM dương lịch của tháng đang xem; gợi ý = chi 12 tháng gần nhất đã kết thúc. Không dự báo theo nhịp ngày:
    // hạng mục theo năm vốn chi dồn (mua máy, đóng phí bảo hiểm) nên nhân đều số đã chi ra cả năm sẽ báo động sai. Mức chỉ theo % đã chi, như Chi đột xuất.
    const yearContext={current:false,day:1,days:1};
    const yearlyLines=yearlyNames.map(name=>{
      const all=yearlyItems.filter(item=>item.category===name),inYearItems=all.filter(item=>item.date.startsWith(year)).sort((a,b)=>String(b.date).localeCompare(String(a.date))),last=all.filter(item=>item.date.slice(0,7)>=yearMonths[0]&&item.date.slice(0,7)<=yearMonths.at(-1)).reduce((sum,item)=>sum+item.amount,0);
      const membersSpent={};for(const item of inYearItems)membersSpent[item.member]=(membersSpent[item.member]||0)+item.amount;
      const scope=budgetLib.yearlyScope(name);
      return {scope,category:name,name:`${name} · năm ${year}`,year,yearly:true,...budgetLib.status({...yearContext,limit:saved.get(scope)||0,spent:inYearItems.reduce((sum,item)=>sum+item.amount,0)}),suggested:budgetLib.roundUp(last),average:last,count:inYearItems.length,members:membersSpent,ids:inYearItems.map(item=>item.key),items:inYearItems.slice(0,40),monthSpent:inYearItems.filter(item=>item.date.startsWith(monthKey)).reduce((sum,item)=>sum+item.amount,0)};
    });
    // Hạn mức từng thành viên (hồ sơ con): phần của mỗi người trong quỹ chung; quỹ chung vẫn là giới hạn thật.
    const memberLines=members.map(profile=>{
      const label=contributorOf(profile),found=memberAverage.get(label),limit=saved.get(`member:${profile.id}`)||0;
      return {scope:`member:${profile.id}`,id:profile.id,label,profileName:profile.name,name:`Phần của ${label}`,...budgetLib.status({...context,limit,spent:row.members[label]||0}),suggested:budgetLib.roundUp(found?.average||0),average:found?.average||0,rawAverage:found?.raw||0,spike:found?.spike?{month:yearMonths[found.spike.index],amount:found.spike.amount}:null,ids:row.memberIds?.[label]||[]};
    });
    return {groupId,groupName:groups.find(item=>item.id===groupId)?.name||'',big:bigLine,yearly:yearlyLines,yearlyCandidates,members:memberLines,allocated:memberLines.reduce((sum,item)=>sum+item.limit,0),threshold,regular:[...regular],annualKeywords,month:monthKey,today,current:context.current,day:context.day,days:context.days,hasBudget:saved.size>0,memberLabels:members.map(contributorOf),
      living:line(budgetLib.LIVING,saved.get(budgetLib.LIVING)||0,row.total,{members:row.members,ids:row.ids}),categories,byMember:row.members,averageMonths:yearMonths.length,spikes:[...average.spikes].map(([name,spike])=>({name,...spike})).sort((a,b)=>b.amount-a.amount),suggested:{living:suggested.living,categories:Object.fromEntries(suggested.categories),members:Object.fromEntries(memberLines.map(item=>[item.scope,item.suggested]))}};
  });
}
// Tóm tắt dạng ngân sách Firefly để tổng quan sức khỏe (ô "Ngân sách tháng này") dùng chung.
function budgetSummaryForHealth(report){
  const rows=[report.living,...report.categories].filter(item=>item.limit>0);
  return {month:report.month,rows:rows.map(item=>({name:item.name,limit:item.limit,spent:item.spent,percent:item.percent})),scopeName:report.groupName,totals:{limit:report.living.limit,spent:report.living.spent,remaining:report.living.remaining,percent:report.living.percent,unbudgetedCount:0}};
}
// Ô ngân sách của tổng quan: ở hồ sơ tổng hợp dùng ngân sách chung của nhóm; ở hồ sơ thành viên, nếu chưa đặt ngân sách Firefly thì dùng ngân sách của nhóm mở cho mọi thành viên (anyMember) mà hồ sơ thuộc về.
async function healthBudgets(month){
  const viewing=groupMembers(),id=profileKey();
  const open=viewing?groups.filter(group=>group.id===id):groups.filter(group=>group.anyMember&&!(group.viewers||[]).length&&group.members.includes(id));
  const group=open.find(item=>store.groupBudgets(item.id).size>0&&store.groupBudgets(item.id).has(budgetLib.LIVING));
  if(!viewing){const own=await getBudgets(month).catch(()=>null);if(own&&own.totals.limit>0)return own;if(!group)return own}
  if(!group)return null;
  const target={id:group.id,name:group.name,members:group.members.map(memberId=>profiles.find(item=>item.id===memberId)).filter(Boolean)};
  return budgetSummaryForHealth(await (viewing?groupBudgetReport(month):inGroup(target,()=>groupBudgetReport(month))));
}
async function getBills(month){
  const start=`${month}-01`,end=monthEnd(month);
  if(groupMembers()){
    const parts=await eachMember(async member=>(await getBills(month)).rows.map(row=>({...row,profileId:member.id,profileName:member.name,profileLabel:contributorOf(member)})));
    const rows=parts.flat().sort((a,b)=>(b.active-a.active)||String(a.nextDate).localeCompare(String(b.nextDate))||a.name.localeCompare(b.name,'vi'));
    const expected=rows.filter(item=>item.active).reduce((sum,item)=>sum+(item.amountAvg||(item.amountMin+item.amountMax)/2),0);
    return {month,start,end,rows,summary:{total:rows.length,active:rows.filter(item=>item.active).length,paid:rows.filter(item=>item.paid).length,unpaid:rows.filter(item=>item.active&&!item.paid).length,expected}};
  }
  return cached(`bills:${month}`,30_000,async()=>{
    const items=await allPages(`/bills?start=${start}&end=${end}`);
    const rows=items.map(item=>{
      const attributes=item.attributes||{};
      const paidDates=(attributes.paid_dates||[]).map(entry=>({date:String(entry.date||'').slice(0,10),transactionId:entry.transaction_group_id||null,journalId:entry.transaction_journal_id||null}));
      return {
        id:item.id,name:attributes.name||'',
        amountMin:Math.abs(Number(attributes.amount_min||0)),amountMax:Math.abs(Number(attributes.amount_max||0)),amountAvg:Math.abs(Number(attributes.amount_avg||0)),
        repeatFreq:attributes.repeat_freq||'monthly',repeatLabel:BILL_FREQUENCY_LABELS[attributes.repeat_freq]||attributes.repeat_freq||'',
        skip:Number(attributes.skip||0),active:attributes.active!==false,notes:billsLib.plainBillNotes(attributes.notes),rule:billsLib.parseBillRule(attributes.notes),date:String(attributes.date||'').slice(0,10),endDate:String(attributes.end_date||'').slice(0,10)||null,
        nextDate:String(attributes.next_expected_match||'').slice(0,10)||billsLib.nextDue({first:String(attributes.date||'').slice(0,10),freq:attributes.repeat_freq||'monthly',skip:Number(attributes.skip||0),from:todayLocal(),endDate:String(attributes.end_date||'').slice(0,10)||null}),
        payDates:(attributes.pay_dates||[]).map(value=>String(value).slice(0,10)),
        paidDates,paid:paidDates.length>0
      };
    }).filter(item=>item.name).sort((a,b)=>(b.active-a.active)||String(a.nextDate).localeCompare(String(b.nextDate))||a.name.localeCompare(b.name,'vi'));
    const accountNames=new Map((await getAccounts('asset')).map(item=>[item.id,item.name]));
    for(const row of rows)if(row.rule)row.rule={...row.rule,accountName:accountNames.get(row.rule.accountId)||'(tài khoản đã xóa)',...(row.rule.targetId?{targetName:accountNames.get(row.rule.targetId)||'(tài khoản đã xóa)'}:{})};
    // Kỳ nào đã trả: Firefly chỉ coi giao dịch chi gắn hóa đơn là trả cho các kỳ đến hạn TRƯỚC ngày giao dịch (ghi trước hạn vẫn bị nhắc quá hạn kỳ tới),
    // và không biết giao dịch thu/chuyển khoản. Nên tự gán từng giao dịch vào kỳ nó trả (bills.settleBill), nhìn lùi một chu kỳ để thấy cả khoản ghi từ tháng trước.
    const active=rows.filter(row=>row.active);
    if(active.length){
      const lookback=Math.max(...active.map(row=>billsLib.periodMonths(row.repeatFreq,row.skip)));
      try{
        const transactions=await getTransactions(`${shiftMonth(month,-lookback)}-01`,end);
        for(const row of active){
          const settled=billsLib.settleBill(row,transactions,{start,end});
          row.paidDates=settled.paidDates;row.paid=row.paidDates.length>0;row.nextDate=settled.nextDate;
        }
      }catch(error){console.error(`Hóa đơn định kỳ: không đọc được giao dịch để đối chiếu kỳ đã trả: ${error.message}`)}
    }
    const expected=rows.filter(item=>item.active).reduce((sum,item)=>sum+(item.amountAvg||(item.amountMin+item.amountMax)/2),0);
    const paid=rows.filter(item=>item.paid).length;
    return {month,start,end,rows,summary:{total:rows.length,active:rows.filter(item=>item.active).length,paid,unpaid:rows.filter(item=>item.active&&!item.paid).length,expected}};
  });
}
function billInput(input,rule=null){
  const name=String(input.name||'').trim().slice(0,255),amountMin=Number(input.amountMin),amountMax=Number(input.amountMax);
  const repeatFreq=BILL_FREQUENCIES.includes(input.repeatFreq)?input.repeatFreq:'monthly',skip=Number(input.skip)||0;
  if(!name)throw Object.assign(new Error('Tên hóa đơn không được để trống.'),{status:400});
  if(!Number.isFinite(amountMin)||amountMin<=0||!Number.isFinite(amountMax)||amountMax<amountMin)throw Object.assign(new Error('Số tiền hóa đơn không hợp lệ (tối thiểu phải lớn hơn 0 và không lớn hơn tối đa).'),{status:400});
  if(!validDate(input.date))throw Object.assign(new Error('Ngày đến hạn phải đúng định dạng.'),{status:400});
  if(skip<0||skip>31)throw Object.assign(new Error('Số kỳ bỏ qua không hợp lệ.'),{status:400});
  const payload={name,amount_min:String(amountMin),amount_max:String(amountMax),date:input.date,repeat_freq:repeatFreq,skip,active:input.active!==false,currency_code:'VND'};
  payload.notes=billsLib.withBillRule(typeof input.notes==='string'?input.notes.slice(0,900):'',rule);
  return payload;
}
// Cấu hình tự ghi chép từ giao diện: kiểm tra tài khoản, giữ ngày bắt đầu nếu hóa đơn đã bật tự động từ trước.
async function billRuleInput(input,existingNotes=''){
  const raw=input.rule;if(!raw||raw.auto===false&&!raw.accountId)return null;
  const direction=['income','invest'].includes(raw.direction)?raw.direction:'expense',accountId=String(raw.accountId||''),targetId=String(raw.targetId||'');
  if(!/^\d+$/.test(accountId))throw Object.assign(new Error('Vui lòng chọn tài khoản để tự ghi chép.'),{status:400});
  const account=(await firefly(`/accounts/${accountId}`)).data?.attributes||{};
  if(account.type!=='asset'||account.active===false||account.account_role==='savingAsset'||!['cash','card','earmarked'].includes(invest.accountGroup(account.name,account.account_role,account.notes,healthConfig)))throw Object.assign(new Error('Chỉ tự ghi chép với tài khoản thanh khoản đang hoạt động (tiền mặt, ngân hàng, ví, thẻ).'),{status:400});
  if(direction==='invest'){
    if(!/^\d+$/.test(targetId)||targetId===accountId)throw Object.assign(new Error('Vui lòng chọn tài khoản đầu tư nhận tiền, khác tài khoản nguồn.'),{status:400});
    const target=(await firefly(`/accounts/${targetId}`)).data?.attributes||{};
    if(target.type!=='asset'||target.active===false||!['securities','realEstate'].includes(invest.accountGroup(target.name,target.account_role,target.notes,healthConfig)))throw Object.assign(new Error('Chỉ tự chuyển vào tài khoản chứng khoán hoặc bất động sản đã thiết lập ở tab Đầu tư (vàng và ngoại tệ cần nhập số lượng và giá nên ghi tay).'),{status:400});
  }
  const amount=Math.round(Number(raw.amount))||0;if(raw.amount&&(!Number.isFinite(Number(raw.amount))||Number(raw.amount)<0))throw Object.assign(new Error('Số tiền ghi mỗi kỳ không hợp lệ.'),{status:400});
  const previous=billsLib.parseBillRule(existingNotes),auto=raw.auto!==false;
  let category=direction==='invest'?'':String(raw.category||'').trim().slice(0,100),subcategory=direction==='invest'?'':String(raw.subcategory||'').trim();
  if(category)({category,subcategory}=checkedCategory(category,subcategory,{existing:previous?.category??null,description:input.name}));
  if(subcategory&&(!category||!taxonomyByParent.get(category)?.has(subcategory)))throw Object.assign(new Error('Hạng mục con không thuộc hạng mục cha đã chọn.'),{status:400});
  return {auto,direction,accountId,...(direction==='invest'?{targetId}:{}),category,subcategory,amount,since:auto?(previous?.auto&&previous.since)||todayLocal():previous?.since||null};
}
// Giá thị trường (vàng từ API dự án homewallet, tỷ giá từ Vietcombank rồi tới open.er-api.com) mỗi nguồn gọi tối đa 1 lần/ngày,
// lưu ra file để không gọi lại sau khi khởi động lại; lỗi thì dùng dữ liệu đã lưu và thử lại sau 1 giờ.
function dailyFetcher(file,load,onSave){
  let saved=(()=>{try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return null}})(),request=null,retryAt=0;
  const valid=value=>value&&value.fetchedOn;
  const keep=data=>{try{onSave?.(data)}catch(error){console.error(`Không ghi được ${path.basename(file)} vào cơ sở dữ liệu: ${error.message}`)}};
  if(!valid(saved))saved=null;else keep(saved);
  return ()=>{
    const today=todayLocal();
    if(saved?.fetchedOn===today)return Promise.resolve(saved);
    if(request)return request;
    if(Date.now()<retryAt)return Promise.resolve(saved);
    request=Promise.resolve().then(load).then(data=>{
      saved={fetchedOn:today,...data};
      try{fs.writeFileSync(file,JSON.stringify(saved))}catch(error){console.error(`Không lưu được ${path.basename(file)}: ${error.message}`)}
      keep(saved);
      return saved;
    }).catch(error=>{console.error(`Không lấy được ${path.basename(file)}: ${error.message}`);retryAt=Date.now()+3600_000;return saved}).finally(()=>{request=null});
    return request;
  };
}
async function fetchJson(url,headers={}){
  const response=await fetch(url,{signal:AbortSignal.timeout(15_000),headers:{Accept:'application/json',...headers}});
  if(!response.ok)throw new Error(`HTTP ${response.status}`);
  return response.json();
}
const dataDir=path.dirname(profilesFile);
const walletDbFile=process.env.WALLET_DB_FILE||path.join(dataDir,'db','wallet-ui.db');
const store=openDatabase(walletDbFile);
// Bảng bí danh chung (comm-radar) cho trang Cài đặt › Bí danh: đọc qua API, dùng chung bản sao với dịch vụ MCP.
const sharedAliasPool=createSharedAliasPool();
const sharedAliasesNow=()=>{const {config,source}=aliasLinks.sharedConfig(store,{dbFile:walletDbFile});return {shared:sharedAliasPool.forConfig(config),source}};
const recordGold=data=>store.recordPrices((data.history||[[data.date,data.price]]).map(([day,value])=>({day,kind:'gold',code:'SJC',value,source:data.source})));
const recordFx=data=>store.recordPrices(Object.entries(data.rates||{}).map(([code,item])=>({day:item.date||data.date,kind:'fx',code,value:item.rate,source:item.source})));
const getGoldPrice=dailyFetcher(process.env.GOLD_PRICE_CACHE_FILE||path.join(dataDir,'gold-price.json'),async()=>{
  const body=await fetchJson(healthConfig.goldPriceUrl),point=(body.points||[]).filter(item=>Number(item.value)>0).at(-1);
  if(!point)throw new Error('API không trả về giá nào.');
  return {date:String(point.date).slice(0,10),price:Number(point.value),source:body.title||'Giá vàng SJC',unit:'lượng',history:(body.points||[]).filter(item=>Number(item.value)>0).map(item=>[String(item.date).slice(0,10),Number(item.value)])};
},recordGold);
// Tỷ giá VND cho 1 đơn vị ngoại tệ. Ưu tiên giá Vietcombank mua tiền mặt (giá ngân hàng trả khi mình bán), thiếu thì giá chuyển khoản, thiếu mã nữa thì lấy giá trung bình thị trường.
function parseVietcombankRates(xml){
  const rates={},stamp=String(xml).match(/<DateTime>\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/),date=stamp?`${stamp[3]}-${stamp[1].padStart(2,'0')}-${stamp[2].padStart(2,'0')}`:null;
  const number=value=>Number(String(value||'').replace(/,/g,''))||0;
  for(const match of String(xml).matchAll(/<Exrate\s+CurrencyCode="([A-Z]{3})"[^>]*?Buy="([^"]*)"\s+Transfer="([^"]*)"/g)){
    const cash=number(match[2]),transfer=number(match[3]);
    if(cash>0)rates[match[1]]={rate:cash,source:'Vietcombank mua tiền mặt',date};
    else if(transfer>0)rates[match[1]]={rate:transfer,source:'Vietcombank mua chuyển khoản',date};
  }
  return {rates,date};
}
const getFxRates=dailyFetcher(process.env.FX_RATES_CACHE_FILE||path.join(dataDir,'fx-rates.json'),async()=>{
  const rates={},errors=[];let date=todayLocal();
  try{const response=await fetch(healthConfig.fxUrl,{signal:AbortSignal.timeout(15_000),headers:{'User-Agent':'Mozilla/5.0'}});if(!response.ok)throw new Error(`HTTP ${response.status}`);const parsed=parseVietcombankRates(await response.text());Object.assign(rates,parsed.rates);if(parsed.date)date=parsed.date}catch(error){errors.push(`Vietcombank: ${error.message}`)}
  try{
    const body=await fetchJson(healthConfig.fxFallbackUrl),vnd=Number(body.rates?.VND);
    if(vnd>0)for(const [code,perDollar] of Object.entries(body.rates||{})){if(code!=='VND'&&Number(perDollar)>0&&!rates[code])rates[code]={rate:vnd/Number(perDollar),source:'Tỷ giá trung bình thị trường',date}}
  }catch(error){errors.push(`open.er-api: ${error.message}`)}
  if(!Object.keys(rates).length)throw new Error(errors.join('; ')||'Không có tỷ giá.');
  return {date,rates};
},recordFx);
const getPrices=async()=>{const [gold,fx]=await Promise.all([getGoldPrice(),getFxRates()]);return {gold,fx}};
async function getHealth(){
  const today=todayLocal(),month=today.slice(0,7),profileId=profileKey();
  return cached(`health:${today}`,60_000,async()=>{
    const [assets,liabilities,transactions,budgets,prices]=await Promise.all([getAccounts('asset'),getAccounts('liabilities'),getTransactions('2000-01-01',today),healthBudgets(month).catch(()=>null),getPrices()]);
    const currencies=[...new Set(assets.filter(item=>item.invest?.kind==='forex').map(item=>item.invest.currency))];
    const priced={gold:prices.gold?{...prices.gold,history:store.priceHistory('gold','SJC')}:null,fx:prices.fx?{...prices.fx,history:Object.fromEntries(currencies.map(code=>[code,store.priceHistory('fx',code)]))}:null};
    const categoryGroups=new Map([...store.categoryGroups(profileId)].map(([name,group])=>[invest.norm(name),group]));
    const members=groupMembers();
    return persistHealth(profileId,health.buildHealth({today,config:healthConfig,assets,liabilities,transactions,budgets,prices:priced,categoryGroups,living:livingSettingsFor(profileId),members:members?members.map(member=>member.name):null,memberIds:members?members.map(member=>member.id):null}),today);
  });
}
// Lưu ảnh chụp: hôm nay là số liệu ghi nhận thật; các cuối tháng trước là bản suy ngược (tính lại mỗi lần) trừ khi đã có bản ghi nhận đúng ngày đó.
function persistHealth(profileId,result,today){
  const series=result.runway.series,netWorth=new Map(result.netWorth.series.map(point=>[point.date,point.value]));
  store.saveSnapshots(profileId,series.map(point=>({day:point.date,source:point.date===today?'recorded':'reconstructed',net_worth:netWorth.get(point.date),living_cost:point.living,cash:point.liquid,savings:point.savings,gold:point.gold,forex:point.forex,investments:point.investments,others:point.others,tier1:point.tier1,tier2:point.tier2,tier3:point.tier3,tier1_months:point.tier1Months,tier2_months:point.tier2Months,tier3_months:point.tier3Months})));
  const stored=new Map(store.snapshots(profileId,series[0].date).map(row=>[row.day,row]));
  result.runway.series=series.map(point=>{
    const row=stored.get(point.date);
    if(!row||row.tier1===null)return {...point,source:point.date===today?'recorded':'reconstructed'};
    // Số dư/giá tài sản lấy từ bản chụp (không dựng lại được); chi phí sinh hoạt tính lại từ giao dịch theo phân nhóm HIỆN TẠI (Cài đặt › Phân nhóm),
    // để đổi phân nhóm thì cả các tháng trước của "Diễn biến theo tháng" cũng đổi theo, cùng cách chia với số hôm nay.
    const living=Number(point.living)||0,months=value=>living>0&&value!==null&&value!==undefined?Number(value)/living:null;
    return {date:point.date,source:row.source,living,divisor:point.divisor,liquid:row.cash,savings:row.savings,gold:row.gold,forex:row.forex,investments:row.investments,others:row.others,tier1:row.tier1,tier2:row.tier2,tier3:row.tier3,tier1Months:months(row.tier1),tier2Months:months(row.tier2),tier3Months:months(row.tier3)};
  });
  return result;
}
// Ví nguồn góp (health-config.json sponsorWallets): kế hoạch góp quỹ theo tháng cho hồ sơ đang xem, và ghi/sửa/xóa khoản góp tự động.
async function sponsorPlans(){
  const today=todayLocal(),plans=[];
  for(const wallet of (await getAccounts('asset')).filter(item=>item.active&&item.sponsor)){
    const transactions=await getTransactions('2000-01-01',today,wallet.id);
    plans.push({wallet:{id:wallet.id,name:wallet.name,balance:wallet.balance},person:wallet.sponsor,steps:topup.planTopUps({walletId:wallet.id,balance:wallet.balance,transactions,today})});
  }
  return plans;
}
async function applySponsorTopUps(){
  let changed=0;
  for(const plan of await sponsorPlans())for(const step of plan.steps){
    if(step.action==='none')continue;
    if(step.action==='create')await postTransactions([topup.topUpTransaction(step,plan.wallet,plan.person,healthConfig)]);
    else if(step.action==='update')await firefly(`/transactions/${step.existing.id}`,{method:'PUT',body:JSON.stringify({apply_rules:false,fire_webhooks:false,transactions:[{transaction_journal_id:String(step.existing.journalId),amount:String(step.needed),date:step.date}]})});
    else if(step.action==='delete')await firefly(`/transactions/${step.existing.id}`,{method:'DELETE'});
    console.log(`Góp quỹ ${plan.person} tháng ${step.month}: ${step.action} ${step.needed}`);changed++;
  }
  if(changed)clearProfileCaches();
  return changed;
}
// Ghi chép mới/sửa/xóa có thể làm ví nguồn góp âm: chờ vài giây rồi cân lại (gộp nhiều thao tác liền nhau).
const topUpTimers=new Map();
function scheduleSponsorTopUp(){
  if(!healthConfig.sponsorTopUp&&!provision.settings(healthConfig).enabled)return;
  const context=requestContext.getStore();if(!context)return;
  clearTimeout(topUpTimers.get(context.profileId));
  topUpTimers.set(context.profileId,setTimeout(()=>requestContext.run(context,async()=>{if(healthConfig.sponsorTopUp)await applySponsorTopUps();await applyProvisions()}).catch(error=>console.error(`Không ghi bút toán tự động được: ${error.message}`)),5000));
}
// Dự phòng nợ phải thu khó đòi (provision.js): mỗi khách nợ mỗi tháng một bút toán chênh lệch trên tài khoản đối trừ "Dự phòng phải thu khó đòi".
// Chỉ ghi khi bật debtProvision.enabled trong health-config.json; luôn có thể xem trước kế hoạch qua /api/debt-provisions.
const provisionRunning=new Set();
async function provisionPlan(){
  const today=todayLocal(),cfg=provision.settings(healthConfig),[liabilities,transactions]=await Promise.all([getAccounts('liabilities'),getTransactions('2000-01-01',today)]),overrides=debtOverrides();
  const debtors=liabilities.map(item=>({id:String(item.id),name:item.name,active:item.active,balance:Number(item.balance)||0,counterpartyProfileId:item.counterpartyProfileId||null,events:provision.timeline(item,transactions),override:overrides.get(String(item.id))||null}));
  const existing=provision.existingEntries(transactions);
  return {today,cfg,debtors,existing,steps:provision.planProvisions({debtors,existing,today,cfg})};
}
async function ensureAllowanceAccount(cfg){
  const found=(await getAccounts('asset')).find(item=>invest.norm(item.name)===invest.norm(cfg.allowanceAccount));
  if(found)return found;
  const result=await firefly('/accounts',{method:'POST',body:JSON.stringify({name:cfg.allowanceAccount,type:'asset',account_role:'defaultAsset',currency_code:'VND',active:true,include_net_worth:true,notes:'Tài khoản đối trừ do Wallet UI tự quản lý: số dư âm là dự phòng phải thu khó đòi của các khoản cho vay. Không ghi chép thủ công vào tài khoản này.'})});
  clearProfileCaches();
  return {id:result.data.id,name:cfg.allowanceAccount};
}
async function applyProvisions(){
  const cfg=provision.settings(healthConfig),key=profileKey();
  if(!cfg.enabled||provisionRunning.has(key))return 0;
  provisionRunning.add(key);
  try{
    // Quyết định xóa/sửa bút toán chỉ dựa trên dữ liệu vừa tải mới, không dùng đệm.
    clearProfileCaches();
    const plan=await provisionPlan();if(!plan.steps.length)return 0;
    let allowance=null;
    for(const step of plan.steps){
      if(step.action==='create'){allowance=allowance||await ensureAllowanceAccount(cfg);await firefly('/transactions',{method:'POST',body:JSON.stringify({error_if_duplicate_hash:false,apply_rules:false,fire_webhooks:false,transactions:[provision.transaction(step,allowance.id,cfg)]})})}
      else if(step.action==='update')await firefly(`/transactions/${step.existing.id}`,{method:'PUT',body:JSON.stringify({apply_rules:false,fire_webhooks:false,transactions:[{transaction_journal_id:String(step.existing.journalId),amount:String(Math.abs(step.amount)),date:step.date}]})});
      else if(step.action==='delete')await firefly(`/transactions/${step.existing.id}`,{method:'DELETE'});
      console.log(`Dự phòng nợ phải thu ${step.name||step.debtor} tháng ${step.month}: ${step.action} ${step.amount}`);
    }
    clearProfileCaches();
    return plan.steps.length;
  }finally{provisionRunning.delete(key)}
}
// Hóa đơn định kỳ tự ghi chép: mỗi kỳ đến hạn (từ ngày bật tự động) tạo đúng một giao dịch, dựa vào dấu trong ghi chú để không ghi trùng.
const billRunning=new Set();
async function runDueBills(){
  const key=profileKey(),today=todayLocal();
  if(billRunning.has(key))return [];
  billRunning.add(key);
  try{
    const bills=(await allPages('/bills')).map(item=>{const a=item.attributes||{};return {id:item.id,name:a.name||'',amountMin:Math.abs(Number(a.amount_min||0)),amountMax:Math.abs(Number(a.amount_max||0)),repeatFreq:a.repeat_freq||'monthly',skip:Number(a.skip||0),active:a.active!==false,date:String(a.date||'').slice(0,10),rule:billsLib.parseBillRule(a.notes)}});
    if(!bills.some(item=>item.rule?.auto))return [];
    const planned=billsLib.plannedRuns({bills,transactions:await getTransactions('2000-01-01',today),today}),posted=[];
    for(const run of planned){
      try{await postTransactions([billsLib.runTransaction(run)]);posted.push({bill:run.name,due:run.due,amount:run.amount,direction:run.rule.direction});console.log(`Hóa đơn tự ghi: ${run.name} ${run.due} ${run.amount}`)}
      catch(error){console.error(`Không tự ghi được hóa đơn "${run.name}" kỳ ${run.due}: ${error.message}`)}
    }
    if(posted.length){clearProfileCaches();scheduleSponsorTopUp()}
    return posted;
  }finally{billRunning.delete(key)}
}
function scheduleBillRun(){
  const context=requestContext.getStore();if(!context)return;
  setTimeout(()=>requestContext.run(context,()=>runDueBills()).catch(error=>console.error(`Không chạy hóa đơn định kỳ được: ${error.message}`)),3000);
}
async function runBillsForAllProfiles(){
  for(const profile of profiles)await requestContext.run({profileId:profile.id,token:profile.token},()=>runDueBills()).catch(error=>console.error(`Không chạy hóa đơn định kỳ được (${profile.name}): ${error.message}`));
}
// Mỗi ngày tự chụp chỉ số cho mọi hồ sơ, kể cả khi không ai mở trang, để có điểm cuối tháng ghi nhận thật.
// Hạng mục KHÔNG phải chi phí — không phân nhóm, không vào chi tiêu/chi phí sinh hoạt/ngân sách ở bất kỳ báo cáo nào:
// chuyển vốn / nội bộ (capitalCategories), vay / nợ (debtCategories), khoản thu (tiền góp quỹ, được cho/tặng; và hạng mục chỉ dùng cho thu).
const NON_EXPENSE_LABELS={capital:'Chuyển vốn / nội bộ',debt:'Vay / nợ',income:'Khoản thu'};
function nonExpenseReason(name){
  const key=invest.norm(name),has=list=>(list||[]).some(item=>invest.norm(item)===key);
  if(has(healthConfig.capitalCategories))return 'capital';
  if(has(healthConfig.debtCategories))return 'debt';
  if(has([healthConfig.sponsorCategory,healthConfig.giftCategory].filter(Boolean)))return 'income';
  return null;
}
// list: hồ sơ được tính (chủ: mọi hồ sơ; người khác: chỉ hồ sơ của chính họ, không lộ chi tiêu của hồ sơ khác hay quỹ riêng).
async function categoryGroupOverview(list=profiles){
  const today=todayLocal(),month=today.slice(0,7),window=healthConfig.windowMonths||6,from=`${shiftMonth(month,-window)}-01`,to=monthEnd(shiftMonth(month,-1)),yearStart=`${shiftMonth(month,-12)}-01`;
  const debtCategories=new Set([...(healthConfig.debtCategories||[]),...(healthConfig.capitalCategories||[])].map(invest.norm)),savedByName=store.globalCategoryGroups(),saved=new Map([...savedByName].map(([name,group])=>[invest.norm(name),group]));
  const rows=new Map(),incomeOnly=new Map(),uncategorized={},errors=[];
  const rowOf=name=>{const key=invest.norm(name);if(!rows.has(key))rows.set(key,{name,usage:{}});return rows.get(key)};
  await Promise.all(list.map(profile=>requestContext.run({profileId:profile.id,token:profile.token},async()=>{
    try{
      const [categoryItems,transactions,longTermTypes]=await Promise.all([allPages('/categories'),getTransactions(yearStart,today),categoryTypes()]);
      const spent=new Map(),earned=new Set();let none=0;
      for(const item of transactions){
        if(isDebtMovement(item))continue;
        const name=item.category||'';
        if(item.type==='deposit'&&name){earned.add(invest.norm(name));continue}
        if(item.type!=='withdrawal'||debtCategories.has(invest.norm(name)))continue;
        const date=String(item.date).slice(0,10),inWindow=date>=from&&date<=to,amount=inWindow?Number(item.amount)||0:0;
        if(!name){none+=amount;continue}
        const entry=spent.get(name)||{amount:0,count:0};entry.count++;entry.amount+=amount;spent.set(name,entry);
      }
      uncategorized[profile.id]=none/window;
      for(const [name,entry] of spent)rowOf(name).usage[profile.id]={amount:entry.amount/window,count:entry.count};
      for(const item of categoryItems){
        const name=item.attributes?.name;if(!name)continue;
        const known=longTermTypes.get(String(item.id))||[],hasExpense=known.includes('expense')||spent.has(name),hasIncome=known.includes('income')||earned.has(invest.norm(name));
        if(hasIncome&&!hasExpense)incomeOnly.set(invest.norm(name),name);else rowOf(name);
      }
    }catch(error){errors.push({profile:profile.name,message:error.message})}
  })));
  for(const name of savedByName.keys())if(!rows.has(invest.norm(name)))rowOf(name);
  for(const key of rows.keys())incomeOnly.delete(key);
  // Tách hạng mục không phải chi phí ra khỏi danh sách phân nhóm. Hạng mục mặc định là thu (Lương, Thưởng...) mà chưa từng bị chi thì cũng là khoản thu.
  const incomeDefaults=new Set((healthConfig.categoryTypeDefaults?.income||[]).map(invest.norm)),excluded=new Map();
  for(const [key,row] of [...rows]){
    const used=Object.values(row.usage).some(entry=>entry.count>0||entry.amount>0);
    const reason=nonExpenseReason(row.name)||(!used&&incomeDefaults.has(key)?'income':null);
    if(reason){excluded.set(key,{name:row.name,reason});rows.delete(key)}
  }
  for(const [key,name] of incomeOnly)if(!excluded.has(key))excluded.set(key,{name,reason:nonExpenseReason(name)||'income'});
  const rowsOut=[...rows].map(([key,row])=>({name:row.name,usage:row.usage,total:Object.values(row.usage).reduce((sum,entry)=>sum+entry.amount,0),group:saved.get(key)||health.defaultCategoryGroup(row.name,healthConfig),custom:saved.has(key)}))
    .sort((a,b)=>b.total-a.total||a.name.localeCompare(b.name,'vi'));
  const nonExpense=[...excluded.values()].map(item=>({...item,label:NON_EXPENSE_LABELS[item.reason]})).sort((a,b)=>a.reason.localeCompare(b.reason)||a.name.localeCompare(b.name,'vi'));
  return {groups:health.CATEGORY_GROUPS,rows:rowsOut,profiles:list.map(item=>({id:item.id,name:item.name})),uncategorized,nonExpense,window,from,to,errors};
}
async function warmProfileCaches(){
  const today=todayLocal();
  for(const profile of profiles)await requestContext.run({profileId:profile.id,token:profile.token,noStale:true},async()=>{
    // Làm mới dữ liệu gốc trước để getHealth()/getCards() tính trên dữ liệu mới thay vì bản stale cũ.
    await Promise.all([getAccounts('asset'),getAccounts('liabilities'),getTransactions('2000-01-01',today)]);
    await Promise.all([getHealth(),getCards()]);
  }).catch(error=>console.error(`Không làm nóng đệm được (${profile.name}): ${error.message}`));
}
async function snapshotProfiles(){
  for(const profile of profiles){
    if(healthConfig.sponsorTopUp)await requestContext.run({profileId:profile.id,token:profile.token},()=>applySponsorTopUps()).catch(error=>console.error(`Không góp quỹ tự động được (${profile.name}): ${error.message}`));
    await requestContext.run({profileId:profile.id,token:profile.token},()=>applyProvisions()).catch(error=>console.error(`Không lập dự phòng tự động được (${profile.name}): ${error.message}`));
    if(store.hasRecorded(profile.id,todayLocal()))continue;
    await requestContext.run({profileId:profile.id,token:profile.token},()=>getHealth()).catch(error=>console.error(`Không chụp được chỉ số (${profile.name}): ${error.message}`));
  }
}
// Trang Đầu tư: tài khoản đã thiết lập loại đầu tư cùng vị thế; tài khoản còn lại có tên giống gợi ý thì đưa vào danh sách chờ thiết lập.
// Thu/chi gắn thẻ bất động sản có thể ghi ở hồ sơ khác nên tính ngoài lớp đệm của hồ sơ này (giao dịch từng hồ sơ có đệm riêng và được xóa khi ghi).
async function getInvestments(){
  const data=await getInvestmentsCached();
  if(!data.holdings.realEstate.length)return data;
  const flows=await propertyFlows(new Set(data.holdings.realEstate.map(item=>String(item.id))));
  return {...data,holdings:{...data.holdings,realEstate:data.holdings.realEstate.map(item=>({...item,flows:flows.get(String(item.id))||[]}))}};
}
async function getInvestmentsCached(){
  const today=todayLocal();
  return cached(`investments:${today}`,60_000,async()=>{
    const [assets,transactions,prices]=await Promise.all([getAccounts('asset'),getTransactions('2000-01-01',today),getPrices()]);
    const active=assets.filter(item=>item.active),configured=active.filter(item=>item.invest);
    const holdings=invest.buildInvestments({accounts:configured,transactions,prices,today,config:healthConfig});
    if(holdings.realEstate.length){
      // Mỗi bất động sản: ai đã góp bao nhiêu và các khoản thu/chi gắn thẻ bất động sản (có thể ghi ở hồ sơ khác).
      const composition=contributionLib.attribute({accountIds:assets.map(item=>item.id),transactions,isContribution:item=>item.type==='deposit'&&isCapitalCategory(item.category)});
      for(const item of holdings.realEstate){
        const contributors={};for(const [who,value] of composition.get(String(item.id))||[])if(who&&Math.round(value)>0)contributors[who]=Math.round(value);
        item.contributors=contributors;
      }
    }
    const suggestions=active.filter(item=>!item.invest&&invest.suggestedKind(item.name,healthConfig)).map(item=>{const kind=invest.suggestedKind(item.name,healthConfig);const found=kind==='gold'?invest.tradeCandidates(item,kind,'',transactions):[];return {id:item.id,name:item.name,kind,balance:item.balance,candidates:found.length?{count:found.length,quantity:found.reduce((total,entry)=>total+entry.quantity,0),amount:found.reduce((total,entry)=>total+entry.amount,0)}:null}});
    return {asOf:today,prices:{gold:prices.gold?{...prices.gold,history:undefined}:null,fx:prices.fx?{fetchedOn:prices.fx.fetchedOn,date:prices.fx.date,rates:prices.fx.rates}:null},holdings,suggestions,goldTypes:healthConfig.goldTypes};
  });
}
// Thu/chi gắn thẻ bất động sản: quét giao dịch của mọi hồ sơ người dùng thấy được (hoặc các thành viên của hồ sơ tổng hợp).
async function propertyFlows(ids){
  const today=todayLocal(),list=groupMembers()||visibleProfiles(requestContext.getStore()?.session),byProperty=new Map();
  const parts=await Promise.all(list.map(profile=>inProfile(profile.id,async()=>(await getTransactions('2000-01-01',today)).filter(item=>(item.tags||[]).some(tag=>tag.startsWith(PROPERTY_TAG_PREFIX))).map(item=>({id:item.id,profileId:profile.id,profileLabel:contributorOf(profile),date:invest.day(item.date),type:item.type,amount:Number(item.amount)||0,description:item.description||'',category:item.category||'',propertyId:item.tags.find(tag=>tag.startsWith(PROPERTY_TAG_PREFIX)).slice(PROPERTY_TAG_PREFIX.length)})))));
  for(const row of parts.flat())if(ids.has(row.propertyId)&&['deposit','withdrawal'].includes(row.type)){if(!byProperty.has(row.propertyId))byProperty.set(row.propertyId,[]);byProperty.get(row.propertyId).push(row)}
  for(const rows of byProperty.values())rows.sort((a,b)=>b.date.localeCompare(a.date));
  return byProperty;
}
// Danh sách bất động sản (mọi hồ sơ) để chọn trong biểu mẫu ghi chép.
async function propertyOptions(session){
  const list=groupMembers()||visibleProfiles(session);
  return (await Promise.all(list.map(profile=>inProfile(profile.id,async()=>(await getAccounts('asset')).filter(item=>item.active&&item.group==='realEstate').map(item=>({id:item.id,name:item.name,profileId:profile.id,profileLabel:contributorOf(profile)})))))).flat();
}
// Bảo hiểm: hợp đồng dùng chung cả hộ, nhưng phí và giá vốn đọc từ giao dịch của hồ sơ ghi sổ nên có khi phải gọi Firefly của hồ sơ khác hồ sơ đang xem.
const inProfile=(profileId,work)=>{const profile=profiles.find(item=>item.id===profileId);return profile?requestContext.run({profileId:profile.id,token:profile.token},work):Promise.resolve(null)};
const notFound=message=>Object.assign(new Error(message),{status:404});
// Mỗi hợp đồng thuộc một hồ sơ quản lý: chỉ hiện hợp đồng của hồ sơ đang xem (all=true để xem tất cả).
async function getInsurance({all=false}={}){
  // Người không phải chủ chỉ thấy tên các hồ sơ của chính họ trong danh sách hồ sơ gửi kèm (không lộ hồ sơ khác như Quỹ dự trữ).
  const session=requestContext.getStore().session,shown=session&&!session.owner?new Set(visibleProfiles(session).map(item=>item.id)):null,listed=profiles.filter(item=>!shown||shown.has(item.id));
  const today=todayLocal(),cfg=insuranceLib.settings(healthConfig),allContracts=store.insuranceContracts(),members=groupMembers(),memberIds=members?new Set(members.map(member=>member.id)):null,contracts=allContracts.filter(item=>all||(memberIds?memberIds.has(item.profileId):item.profileId===profileKey())),contractIds=new Set(contracts.map(item=>item.id));
  const links=store.insuranceLinks().filter(link=>contractIds.has(link.contractId)),values=store.insuranceValues().filter(value=>contractIds.has(value.contractId)),benefits=store.insuranceBenefits().filter(benefit=>contractIds.has(benefit.contractId)),warnings=[];
  const otherProfiles=listed.filter(item=>item.id!==profileKey()).map(item=>({id:item.id,name:item.name,count:allContracts.filter(contract=>contract.profileId===item.id).length})).filter(item=>item.count&&!all&&!memberIds);
  const profileIds=[...new Set([...contracts.map(item=>item.profileId),...links.map(item=>item.profileId)])];
  const loaded=new Map(await Promise.all(profileIds.map(async id=>{
    try{return [id,await inProfile(id,async()=>({transactions:new Map((await getTransactions('2000-01-01',today)).map(item=>[String(item.id),item])),accounts:await getAccounts('asset')}))]}
    catch(error){warnings.push(`Không đọc được giao dịch của hồ sơ ${profiles.find(item=>item.id===id)?.name||id}: ${error.message}`);return [id,null]}
  })));
  const claims=store.insuranceClaims(),claimLines=store.insuranceClaimLines();
  const items=contracts.map(contract=>{
    const payments=links.filter(link=>link.contractId===contract.id).map(link=>{
      const txn=loaded.get(link.profileId)?.transactions.get(link.txnId);
      return {id:link.txnId,linkId:link.id,profileId:link.profileId,kind:link.kind,type:txn?.type||null,found:Boolean(txn),date:txn?invest.day(txn.date):null,amount:txn?invest.num(txn.amount):0,description:txn?.description||'',sourceId:txn?.sourceId,destinationId:txn?.destinationId,sourceName:txn?.sourceName||'',destinationName:txn?.destinationName||''};
    });
    return insuranceLib.attachClaims(insuranceLib.describe(contract,{today,payments,statements:values.filter(value=>value.contractId===contract.id),benefits:benefits.filter(benefit=>benefit.contractId===contract.id),settings:cfg}),claims,claimLines);
  });
  // Loại hợp đồng chỉ lưu trữ (cấu hình insurance.storageOnlyKinds, ví dụ sức khỏe) vẫn hiện trong danh sách nhưng không vào tổng hợp, mức bảo vệ, báo cáo chi phí và đối chiếu sổ.
  const storageOnly=new Set(cfg.storageOnlyKinds||[]),counted=items.filter(item=>!storageOnly.has(item.kind));
  return {asOf:today,contracts:items,summary:insuranceLib.summarize(counted),coverage:insuranceLib.coverage(counted),report:insuranceLib.report(counted),reconciliation:insuranceLib.reconcile(counted,profileId=>loaded.get(profileId)?.accounts||[]),settings:cfg,warnings,
    profiles:listed.map(item=>({id:item.id,name:item.name})),currentProfileId:profileKey(),group:memberIds?{name:groups.find(group=>group.id===profileKey())?.name||'',members:members.map(member=>member.name)}:null,otherProfiles,people:[...new Set(contracts.map(item=>item.insured))]};
}
// Bảo hiểm xã hội: hồ sơ cụ thể trả về một người; hồ sơ gộp trả về từng thành viên đã có dữ liệu BHXH (chỉ xem, ghi vẫn phải ở hồ sơ cụ thể).
// options.stopMonth: ngừng đóng từ tháng đó (kịch bản nghỉ làm sớm của báo cáo số tháng sống được);
// options.stops: {profileId: 'YYYY-MM' | null} tháng ngừng đóng riêng từng người (null = đóng tới tuổi nghỉ hưu), người không có trong đó dùng stopMonth.
function socialOf(profile,options={}){
  const stopMonth=options.stops&&Object.hasOwn(options.stops,profile.id)?options.stops[profile.id]:options.stopMonth||null;
  const data=socialLib.compute({person:store.socialPerson(profile.id),salaries:store.socialSalaries(profile.id),today:todayLocal(),config:healthConfig,stopMonth});
  return {profileId:profile.id,profileName:profile.name||'',...data};
}
function getSocialInsurance(options={}){
  const members=groupMembers();
  if(!members)return {available:true,group:false,people:[socialOf(profiles.find(item=>item.id===profileKey())||{id:profileKey(),name:''},options)]};
  const people=members.map(member=>socialOf(member,options)).filter(item=>item.needs!=='person');
  return {available:people.length>0,group:true,people};
}
// ----- Báo cáo số tháng sống được (Sức khỏe): mốc dài hạn + tạm tính nếu đóng đủ BHXH -----
// Trước 16/11/2026 là mục tiêu "Số tháng sống được"; nay là báo cáo Tự do tài chính theo hồ sơ/nhóm đang xem (xem "Tất cả" thì gồm cả Quỹ dự trữ).
// Kế hoạch theo hồ sơ/nhóm: app_settings 'runway_targets' = {scopeId: {target, costChanges, children, retire}} (goals.normalizeRunwayPlan đọc cả bản cũ {months, tier} và costDrop);
// người sửa được phạm vi mới lưu được.
const runwayTargets=()=>store.setting('runway_targets')||{};
const pensionPerson=person=>({
  profileId:person.profileId,label:person.profileName,monthly:person.pension.monthly||0,startDate:person.pension.startDate,startIn:person.pension.monthsUntilStart,until:person.pension.until,
  eligibleNow:person.pension.eligibleNow,reason:person.pension.reason||null,rate:person.pension.rate,paid:person.paid?{years:person.paid.years,months:person.paid.months}:null,
  minYears:person.params?.minYears??null,atRetirement:person.pension.contributionYears,retireMonth:person.pension.retireMonth,birth:person.person?.birth||null,
  // Kịch bản về hưu: người còn đi làm khi người khác đã nghỉ có thu nhập ước từ lương đóng BHXH trừ phần người lao động đóng (chưa trừ thuế TNCN).
  netSalaries:(person.salaries||[]).map(row=>({fromMonth:row.fromMonth,net:Math.max(row.salary-row.employee,0)}))});
// Lương hưu ước tính của MỌI người trong hồ sơ/nhóm đang xem đã nhập BHXH (vd. Cả nhà: Bích và Giang, mỗi người nhập ở hồ sơ của mình), cùng giả định,
// ai xem được hồ sơ/nhóm đều thấy như nhau — cùng phạm vi với trang BHXH. Người không thuộc nhóm (hồ sơ/user riêng ngoài nhóm) không được tính.
// Kế hoạch Tự do tài chính (mức, khoản mơ ước, kịch bản về hưu, mốc dài hạn) là kế hoạch chung của gia đình: ai xem được nhóm thì lưu được kế hoạch
// của nhóm đó (user chọn 2026-11-18, vd. Giang lưu cho Cả nhà). Chỉ nới cho báo cáo này; ngân sách, mục tiêu nhóm vẫn theo scopeEditable (chủ tài khoản).
// Hồ sơ: chỉ hồ sơ của chính mình (hồ sơ thành viên chỉ được xem qua nhóm thì không).
function runwayPlanEditable(session,scopeId){
  if(groups.some(group=>group.id===scopeId))return visibleGroups(session).some(group=>group.id===scopeId);
  return scopeEditable(session,scopeId);
}
function runwayPlan(session){
  const scopeId=profileKey(),people=(getSocialInsurance().people||[]).filter(person=>person.configured&&person.pension).map(pensionPerson);
  return {...goalsLib.normalizeRunwayPlan(runwayTargets()[scopeId]),canEdit:runwayPlanEditable(session,scopeId),pension:{people},inflation:inflationSteps(),lifestyleDefaults:{wants:healthConfig.livingWantDefaults||[]}};
}
// Một lần lúc khởi động (lặp lại vô hại): mục tiêu "Số tháng sống được" còn theo dõi → mốc của nó thành mốc dài hạn của hồ sơ/nhóm (nếu chưa đặt), mục tiêu chuyển lưu trữ.
function retireRunwayGoals(){
  const targets=runwayTargets();let moved=0;
  for(const scopeId of new Set([...profiles.map(profile=>profile.id),...groups.map(group=>group.id)]))for(const goal of store.goals(scopeId)){
    if(goal.kind!=='runway'||!['active','paused'].includes(goal.status))continue;
    if(!targets[scopeId])targets[scopeId]={target:{months:goal.target,tier:goal.tier||'tier1'},costDrop:null,retire:null,fromGoal:goal.id};
    store.saveGoal(scopeId,goal.id,{...goal,status:'archived'});moved++;
  }
  if(moved){store.saveSetting('runway_targets',targets);console.log(`Đã chuyển ${moved} mục tiêu số tháng sống được sang báo cáo (mốc dài hạn), mục tiêu đã lưu trữ.`)}
}
async function insuranceCandidates(){
  const today=todayLocal(),[transactions,accounts]=await Promise.all([getTransactions('2000-01-01',today),getAccounts('asset')]);
  const linked=new Set(store.insuranceLinks().filter(link=>link.profileId===profileKey()).map(link=>link.txnId));
  return insuranceLib.candidates(transactions,linked,{config:healthConfig,accounts});
}
// Tab Thẻ tín dụng: mọi tài khoản có loại ccAsset; thẻ chưa có dấu cấu hình chỉ hiện số dư và nút thiết lập.
async function getCards(){
  const today=todayLocal();
  return cached(`cards:${today}`,60_000,async()=>{
    const [assets,transactions]=await Promise.all([getAccounts('asset'),getTransactions('2000-01-01',today)]);
    const cards=assets.filter(item=>item.typeLabel==='ccAsset').map(item=>{const card=cardLib.buildCard(item,transactions,today,healthConfig),source=card.configured&&card.meta.payFromId?assets.find(account=>String(account.id)===card.meta.payFromId):null;return source?{...card,payFrom:{id:source.id,name:source.name,balance:source.balance}}:card});
    // Thẻ cùng nhóm hạn mức: hạn mức khả dụng tính trên tổng dư nợ của cả nhóm.
    const groups=new Map();
    for(const card of cards)if(card.active&&card.configured&&card.meta.limitGroup)groups.set(card.meta.limitGroup,[...(groups.get(card.meta.limitGroup)||[]),card]);
    for(const members of groups.values())if(members.length>1){
      const debt=members.reduce((total,card)=>total+card.debt,0);
      for(const card of members){const limit=Math.max(...members.map(item=>item.limit));Object.assign(card,{limit,available:limit>0?limit-debt:null,utilization:limit>0?Math.round(debt/limit*1000)/10:null,limitShared:{group:card.meta.limitGroup,debt,with:members.filter(item=>item!==card).map(item=>item.name)}})}
    }
    return {asOf:today,cards,alerts:cardLib.cardAlerts(cards,healthConfig.cardReminderDays??7),categories:{fee:healthConfig.cardFeeCategory,reward:healthConfig.cardRewardCategory},presets:healthConfig.cardPresets||[]};
  });
}
// Lịch "Sắp tới" ở Trang chủ: mỗi nguồn (thẻ, hóa đơn, bảo hiểm, sổ tiết kiệm) tải độc lập, nguồn lỗi chỉ bị liệt kê trong `errors` chứ không làm hỏng cả lịch.
// ===== Mục tiêu tài chính (goals.js): lưu ở SQLite theo hồ sơ/nhóm đang xem; số tiền đã có đọc từ tài khoản Firefly gắn kèm và từ các khoản góp ghi tay =====
const MAX_GOALS=60;
// Các mốc lạm phát chung (Cài đặt › Lạm phát) cho mọi mục tiêu bật "Tính lạm phát". Đọc mỗi lần dùng (một dòng SQLite), bản ghi hỏng coi như chưa đặt.
const inflationSteps=()=>{try{return goalsLib.cleanInflationSteps(store.setting('inflation')?.steps||[])}catch{return []}};
// Mức tăng giá riêng dùng chung (vd. Học phí đại học 8%/năm): cùng bản ghi app_settings 'inflation' = {steps, indices}. Mục tiêu chỉ chọn mức, không đặt % riêng.
const priceIndices=()=>{try{return goalsLib.cleanPriceIndices(store.setting('inflation')?.indices||[])}catch{return []}};
const goalGrowth=()=>({steps:inflationSteps(),indices:priceIndices()});
// Mục tiêu (mọi hồ sơ/nhóm) đang dùng từng mức riêng trong bảng bóc tách: Cài đặt không cho xóa mức đang dùng.
function priceIndexUsage(){
  const usage=new Map();
  for(const goal of store.goalsWithBreakdown())for(const id of goalsLib.breakdownRateIds(goal.breakdown))usage.set(id,[...(usage.get(id)||[]),goal.name]);
  return usage;
}
// Xóa đệm có khóa bắt đầu bằng prefix ở MỌI hồ sơ/nhóm (cài đặt chung đổi, vd. mốc lạm phát làm đổi số trong lịch Sắp tới của mọi hồ sơ).
const dropDataCacheEverywhere=prefix=>{for(const key of [...dataCaches.keys()])if(key.includes(`:${prefix}`))dataCaches.delete(key)};
const goalMoney=value=>`${Math.round(Number(value)||0).toLocaleString('vi-VN')} đ`;
// Giá trị theo giá thị trường của tài khoản vàng và ngoại tệ đã thiết lập số lượng (khóa "hồ sơ:id"). Tài khoản chưa thiết lập, hoặc chưa có giá, giữ số dư sổ sách.
// Chứng khoán và bất động sản đã ghi nhận lãi/lỗ vào chính số dư tài khoản nên số dư sổ sách là giá trị hiện tại.
async function goalMarketValues(){
  const map=new Map(),members=groupMembers();
  const parts=members?await eachMember(async member=>({id:member.id,data:await getInvestmentsCached()})):[{id:profileKey(),data:await getInvestmentsCached()}];
  for(const part of parts)for(const kind of ['gold','forex'])for(const position of part.data.holdings[kind]||[]){
    if(!position.configured||position.value===null||position.value===undefined||!Number.isFinite(position.value))continue;
    map.set(goalsLib.linkKey({profileId:part.id,accountId:position.id}),{kind,value:Math.round(position.value),cost:Math.round(position.cost),unrealized:position.unrealized===null||position.unrealized===undefined?null:Math.round(position.unrealized),quantity:position.quantity,price:position.price,priceDate:position.priceDate,priceSource:position.priceSource});
  }
  return map;
}
// Tài khoản có thể gắn với mục tiêu của hồ sơ/nhóm đang xem, khóa "hồ sơ:id". Ở nhóm mỗi dòng mang profileId của thành viên sở hữu (tiểu khoản đã gộp vào tài khoản cha).
// Vàng và ngoại tệ tính theo giá thị trường (balance = giá trị thị trường, book = số dư sổ sách); sổ tiết kiệm chưa tất toán mang ngày đáo hạn để so với hạn mục tiêu.
// Ghi nhớ trong một yêu cầu: danh sách mục tiêu, trang chọn tài khoản, sửa mục tiêu... cùng cần bảng này nhiều lần cho cùng hồ sơ/nhóm.
function goalAccounts(){
  const memo=requestContext.getStore()?.memo,key=`goalAccounts:${profileKey()}`;
  if(memo?.has(key))return memo.get(key);
  const promise=loadGoalAccounts();
  if(memo){memo.set(key,promise);promise.catch(()=>memo.delete(key))}
  return promise;
}
// marketFailed: không lấy được giá vàng/ngoại tệ lần này, các tài khoản đó tạm tính theo số dư sổ sách (không được ghi vào ảnh chụp tiến độ).
async function loadGoalAccounts(){
  let marketFailed=false;
  const here=profileKey(),map=new Map(),[assets,liabilities,market]=await Promise.all([getAccounts('asset'),getAccounts('liabilities'),goalMarketValues().catch(error=>{marketFailed=true;console.error(`Không lấy được giá thị trường cho mục tiêu: ${error.message}`);return new Map()})]);
  for(const [type,list] of [['asset',assets],['liability',liabilities]])for(const item of list){
    const profileId=item.profileId||here,key=goalsLib.linkKey({profileId,accountId:item.id}),live=type==='asset'?market.get(key):null,meta=item.savingMeta;
    const saving=type==='asset'&&item.typeLabel==='savingAsset'&&meta&&!meta.settledDate&&/^\d{4}-\d{2}-\d{2}$/.test(meta.maturityDate||'')?{bank:meta.bank||'',termMonths:meta.termMonths||null,startDate:meta.startDate||null,maturityDate:meta.maturityDate,rate:Number(item.interest)||0}:null;
    map.set(key,{id:String(item.id),profileId,name:item.name,balance:live?live.value:item.balance,book:live?item.balance:undefined,market:live||null,saving,active:item.active,group:type==='asset'?item.group:'liability',profileLabel:item.profileLabel||'',type,card:Boolean(item.card)});
  }
  map.marketFailed=marketFailed;
  return map;
}
function goalCheckLinks(kind,links,accounts){
  for(const link of links){
    const account=accounts.get(goalsLib.linkKey(link));
    if(!account)throw badRequest('Có tài khoản gắn với mục tiêu không còn tồn tại hoặc không thuộc hồ sơ này.');
    if(kind==='debt'&&account.type!=='liability')throw badRequest(`“${account.name}” không phải khoản nợ. Mục tiêu trả nợ chỉ gắn với các khoản nợ.`);
    if(goalsLib.isSaving(kind)&&account.type!=='asset')throw badRequest(`“${account.name}” là khoản nợ/khoản cho vay, không phải tài khoản tiền. Mục tiêu tiết kiệm và cho vay chỉ gắn với tài khoản tiền.`);
    if(goalsLib.isSaving(kind)&&(account.card||account.group==='provision'))throw badRequest(`“${account.name}” là thẻ tín dụng hoặc quỹ dự phòng, không gắn được với mục tiêu.`);
  }
}
// Ai góp bao nhiêu vào mục tiêu của nhóm. Tài khoản của hồ sơ chung (gia đình) có thành phần góp vốn theo người (xem contribution.js); phần chưa rõ nguồn tính riêng.
// Tài khoản của hồ sơ cá nhân thuộc về chính người đó. Khóa kết quả "hồ sơ:id", giá trị [{who,value}].
async function goalComposition(){
  const today=todayLocal(),map=new Map();
  await eachMember(async member=>{
    if(!member.common)return;
    const [assets,transactions]=await Promise.all([getAccounts('asset'),getTransactions('2000-01-01',today)]);
    const composition=contributionLib.attribute({accountIds:assets.map(item=>item.id),transactions,isContribution:item=>item.type==='deposit'&&isCapitalCategory(item.category)});
    for(const item of assets){const parts=composition.get(String(item.id));if(parts)map.set(goalsLib.linkKey({profileId:member.id,accountId:item.id}),[...parts.entries()].map(([who,value])=>({who,value})))}
  });
  return map;
}
function goalContributions(linkRows,entries,composition,members){
  const byId=new Map(members.map(member=>[member.id,member])),parts=[];
  for(const link of linkRows){
    if(link.missing||!(link.counted>0))continue;
    // Tài khoản ngoài nhóm (người được chia sẻ gắn tài khoản của họ): tính cho chủ hồ sơ đó.
    const member=byId.get(link.profileId);if(!member){parts.push({label:link.profileLabel||profiles.find(item=>item.id===link.profileId)?.name||'',amount:link.counted,source:'link'});continue}
    const given=member.common?composition.get(link.key):null;
    if(!given){parts.push({label:contributorOf(member),amount:link.counted,source:'link'});continue}
    const scale=link.held>0?link.counted/link.held:0;let known=0;
    for(const {who,value} of given){if(!who||!(value>0))continue;known+=value*scale;parts.push({label:who,amount:value*scale,source:'link'})}
    if(link.counted-known>0.5)parts.push({label:'',amount:link.counted-known,source:'link'});
  }
  for(const entry of entries){const member=byId.get(entry.contributor);parts.push({label:member?contributorOf(member):'',amount:entry.amount,source:'manual'})}
  return goalsLib.contributions(parts);
}
// Mục tiêu của một hồ sơ (không phải nhóm) có tài khoản gắn từ nhiều hồ sơ (được chia sẻ): ai góp bao nhiêu theo chủ tài khoản; khoản góp tay là của chủ hồ sơ.
function linkOwnersBreakdown(linkRows,entries){
  const counted=linkRows.filter(link=>!link.missing&&link.counted>0);
  if(new Set(counted.map(link=>link.profileId)).size<2)return null;
  const nameOf=id=>profiles.find(item=>item.id===id)?.name||'';
  return goalsLib.contributions([...counted.map(link=>({label:link.profileLabel||nameOf(link.profileId),amount:link.counted,source:'link'})),...entries.map(entry=>({label:nameOf(profileKey()),amount:entry.amount,source:'manual'}))]);
}
// ----- Góp tự động hằng tháng: một hóa đơn định kỳ "chuyển khoản" của Firefly (bills.js, hướng invest) tự chuyển tiền từ tài khoản nguồn sang tài khoản đã gắn với mục tiêu -----
// Tiền vào tài khoản gắn (toàn bộ số dư) nên tiến độ mục tiêu tự tăng theo sổ Firefly; mỗi kỳ là giao dịch chuyển khoản thật, có dấu để không ghi trùng.
// Hóa đơn nằm ở hồ sơ chứa hai tài khoản (ở nhóm: hồ sơ thành viên). Góp tay thì xóa hóa đơn này.
const CONTRIBUTION_SOURCE_GROUPS=['cash','earmarked'],CONTRIBUTION_TARGET_GROUPS=['cash','earmarked','securities','realEstate'];
const contributionBillName=goal=>`Góp mục tiêu: ${goal.name}`.slice(0,255);
function contributionBillBody(goal,config,previousSince=null){
  const today=todayLocal(),first=goalsLib.contributionAnchor(config.day,today);
  const rule={auto:true,direction:'invest',accountId:config.sourceId,targetId:config.targetId,category:'',subcategory:'',amount:config.amount,since:previousSince||today};
  return billInput({name:contributionBillName(goal),amountMin:config.amount,amountMax:config.amount,date:first,repeatFreq:'monthly',skip:0,active:goal.status==='active',notes:`Tự tạo từ mục tiêu “${goal.name}” (#${goal.id}). Sửa hoặc tắt ở trang Mục tiêu.`},rule);
}
// Chạy trong ngữ cảnh hồ sơ chứa tài khoản. Trả về cấu hình lưu cho mục tiêu.
async function saveContributionBill(goal,config){
  const [source,target]=(await Promise.all([firefly(`/accounts/${config.sourceId}`),firefly(`/accounts/${config.targetId}`)])).map(result=>result.data?.attributes||{});
  const groupOf=attributes=>invest.accountGroup(attributes.name,attributes.account_role,attributes.notes,healthConfig);
  if(source.type!=='asset'||source.active===false||!CONTRIBUTION_SOURCE_GROUPS.includes(groupOf(source)))throw badRequest('Tài khoản nguồn phải là tiền mặt, ngân hàng hoặc quỹ riêng đang hoạt động.');
  if(target.type!=='asset'||target.active===false||!CONTRIBUTION_TARGET_GROUPS.includes(groupOf(target)))throw badRequest('Tự động chỉ chuyển vào tiền mặt/ngân hàng, quỹ riêng, chứng khoán hoặc bất động sản. Sổ tiết kiệm có kỳ hạn, vàng và ngoại tệ cần ghi tay.');
  const previous=goal.contribution?.mode==='auto'&&goal.contribution.profileId===config.profileId?goal.contribution:null;
  let billId=previous?.billId||null;
  if(billId){
    try{
      const current=(await firefly(`/bills/${billId}`)).data?.attributes||{};
      await firefly(`/bills/${billId}`,{method:'PUT',body:JSON.stringify(contributionBillBody(goal,config,billsLib.parseBillRule(current.notes)?.since))});
    }catch(error){if(error.status!==404)throw error;billId=null}
  }
  if(!billId)billId=(await firefly('/bills',{method:'POST',body:JSON.stringify(contributionBillBody(goal,config))})).data?.id;
  clearProfileCaches();scheduleBillRun();
  return {mode:'auto',profileId:config.profileId,billId:String(billId),sourceId:config.sourceId,targetId:config.targetId,sourceName:source.name,targetName:target.name,amount:config.amount,day:config.day};
}
// Xóa hóa đơn góp tự động (khi chuyển sang góp tay hoặc xóa mục tiêu) hoặc bật/tắt theo trạng thái mục tiêu. Lỗi chỉ ghi nhật ký: mục tiêu vẫn phải thao tác được.
async function withContributionBill(session,contribution,work){
  if(contribution?.mode!=='auto'||!contribution.billId)return null;
  const scope=goalScope(session,contribution.profileId);if(!scope){console.error(`Không tìm thấy hồ sơ ${contribution.profileId} của hóa đơn góp mục tiêu.`);return null}
  try{return await scope.run(work)}catch(error){if(error.status!==404)console.error(`Hóa đơn góp tự động #${contribution.billId}: ${error.message}`);return null}
}
const removeContributionBill=(session,contribution)=>withContributionBill(session,contribution,async()=>{await firefly(`/bills/${contribution.billId}`,{method:'DELETE'});clearProfileCaches()});
const setContributionBillActive=(session,contribution,active)=>withContributionBill(session,contribution,async()=>{
  const bill=(await firefly(`/bills/${contribution.billId}`)).data?.attributes||{};if((bill.active!==false)===active)return;
  await firefly(`/bills/${contribution.billId}`,{method:'PUT',body:JSON.stringify({name:bill.name,amount_min:bill.amount_min,amount_max:bill.amount_max,date:String(bill.date).slice(0,10),repeat_freq:bill.repeat_freq,skip:bill.skip,active,currency_code:'VND',notes:bill.notes})});
  clearProfileCaches();scheduleBillRun();
});
// Tình trạng cấu hình góp tự động của mục tiêu: hóa đơn còn không, tài khoản nhận còn gắn (toàn bộ số dư) không, ngày góp kế tiếp.
async function contributionStatus(session,goal,links){
  const config=goal.contribution;if(config?.mode!=='auto')return null;
  const problems=[],today=todayLocal();
  const link=links.find(item=>item.profileId===config.profileId&&item.accountId===config.targetId);
  if(!link||link.missing)problems.push('Tài khoản nhận tiền không còn gắn với mục tiêu: các khoản tự chuyển sẽ không tính vào tiến độ.');
  else if(link.mode!=='all')problems.push('Tài khoản nhận đang chỉ chia một phần số dư cho mục tiêu: các khoản tự chuyển sẽ không tính đủ. Đổi sang “Toàn bộ số dư” ở phần Sửa.');
  const bill=await withContributionBill(session,config,async()=>(await firefly(`/bills/${config.billId}`)).data?.attributes||null);
  if(!bill)problems.push('Hóa đơn tự chuyển tiền đã bị xóa hoặc không đọc được: mục tiêu không còn tự góp. Thiết lập lại ở “Góp tiền”.');
  else if(bill.active===false&&goal.status==='active')problems.push('Hóa đơn tự chuyển tiền đang bị tắt trong tab Hóa đơn.');
  return {...config,next:goal.status==='active'?goalsLib.contributionNext(config.day,today):null,problems};
}
// Tiền thực tế vào các tài khoản gắn (toàn bộ số dư) của mục tiêu tiết kiệm/cho vay trong 3 tháng gần nhất (goals.monthlyInflows), để mục tiêu góp đều mà người dùng
// tự chuyển (Góp vốn, chuyển khoản tay) thấy tháng nào đã góp. Mỗi tài khoản đọc trong hồ sơ sở hữu nó; hồ sơ phiên không được xem thì bỏ qua. Lỗi đọc thì null (mục này là phụ).
async function goalInflows(session,goal,links,today,months=3,events=[]){
  if(!goalsLib.isSaving(goal.kind)||!['active','paused'].includes(goal.status))return null;
  // Khoản chuyển vào tài khoản gắn MỘT PHẦN qua nút Góp tiền (đã cộng vào phần chia): tính là tiền góp của tháng đó. Gắn thêm một sổ có sẵn thì không (không phải tiền mới).
  const amountKeys=new Set(links.filter(link=>link.mode==='amount').map(link=>link.key)),extra=events.filter(event=>event.kind==='move'&&amountKeys.has(goalsLib.linkKey({profileId:event.profileId,accountId:event.accountId})));
  const counted=links.filter(link=>link.mode==='all'&&!link.missing);if(!counted.length)return extra.length?goalsLib.monthlyInflows({links:[],transactionsByAccount:new Map(),today,months,extra}):null;
  const start=`${goalsLib.addMonths(`${today.slice(0,7)}-01`,-(months-1))}`;
  try{
    const entries=await Promise.all(counted.map(async link=>{const scope=goalScope(session,link.profileId);return [link.key,scope?await scope.run(()=>getTransactions(start,today,link.accountId)):[]]}));
    return goalsLib.monthlyInflows({links:counted,transactionsByAccount:new Map(entries),today,months,extra});
  }catch(error){console.error(`Không đọc được tiền vào tài khoản gắn của mục tiêu #${goal.id}: ${error.message}`);return null}
}
// ----- Chia sẻ mục tiêu -----
// Mục tiêu vẫn thuộc phạm vi (hồ sơ/nhóm) của người tạo; goals.shared_with là email những người dùng được chia sẻ. Quyền:
//   owner  — sửa được phạm vi chứa mục tiêu (cùng quy tắc goalsCanEdit): toàn quyền, kể cả xóa, góp tay, góp tự động, đổi danh sách chia sẻ.
//   shared — được chia sẻ: sửa thông tin, tạm dừng/tiếp tục, gắn/bỏ tài khoản trong hồ sơ của CHÍNH họ (mergeSharedLinks); không xóa, không hoàn thành/lưu trữ, không chia sẻ tiếp.
// Người được chia sẻ thấy tên và số dư các tài khoản gắn với mục tiêu (kể cả của người tạo): đó là điều kiện để cùng theo dõi tiến độ; tiền vào từng tháng (goalInflows) thì vẫn chỉ đọc tài khoản họ được xem.
function scopeEditable(session,scopeId){
  if(groups.some(group=>group.id===scopeId))return Boolean(session?.owner)&&visibleGroups(session).some(group=>group.id===scopeId);
  return visibleProfiles(session).some(profile=>profile.id===scopeId);
}
function goalAccess(session,goal){
  if(!session||!goal)return null;
  if(scopeEditable(session,goal.scopeId))return 'owner';
  return session.email&&(goal.sharedWith||[]).includes(String(session.email).toLowerCase())?'shared':null;
}
// Người xem thấy được mục tiêu này không (phạm vi họ xem/sửa được, hoặc được chia sẻ). Không thấy thì mọi chỗ báo phân bổ chỉ ghi "một mục tiêu khác": không tên, không hồ sơ.
function goalVisible(session,goal){return Boolean(goalAccess(session,goal))||visibleGroups(session).some(group=>group.id===goal.scopeId)||visibleProfiles(session).some(profile=>profile.id===goal.scopeId)}
const goalScopeLabel=scopeId=>profiles.find(item=>item.id===scopeId)?.name||groups.find(item=>item.id===scopeId)?.name||'';
// Các mục tiêu đang theo đuổi ở MỌI hồ sơ/nhóm (SQLite) có gắn tài khoản nằm trong `accounts` (Map khóa → tài khoản có số dư), trừ `exclude` (id):
// dạng [{goal,rows}] cho goals.allocationsByAccount / allocationReport. Phạm vi người xem không thấy vẫn được tính tiền, nhưng tên bị ẩn.
function otherGoalItems(session,accounts,exclude=new Set()){
  return store.followingGoals().filter(goal=>!exclude.has(goal.id)&&goalsLib.isSaving(goal.kind)&&goal.links.some(link=>accounts.has(goalsLib.linkKey(link)))).map(goal=>{
    const visible=Boolean(session)&&goalVisible(session,goal);
    return {goal:{...goal,hidden:!visible,scopeLabel:visible?goalScopeLabel(goal.scopeId):''},rows:goalsLib.resolveLinks(goal.links,accounts,goal.kind).rows};
  });
}
const otherAllocations=(session,accounts,exclude)=>goalsLib.allocationsByAccount(otherGoalItems(session,accounts,exclude));
// Số dư (phần tính cho mục tiêu) của các tài khoản đang gắn với những dòng mục tiêu đã tính: để cộng thêm phần mục tiêu ở phạm vi khác dành trên cùng tài khoản.
function heldOfRows(rows){
  const held=new Map();
  for(const row of rows)if(goalsLib.isSaving(row.goal.kind))for(const link of row.links||[])if(!link.missing)held.set(link.key,{name:link.name,balance:link.held,profileLabel:link.profileLabel});
  return held;
}
// Cảnh báo chia vượt số dư của trang mục tiêu: các mục tiêu đang hiện + mục tiêu ở mọi phạm vi khác đang dành trên cùng tài khoản.
function goalAllocation(rows){
  const session=requestContext.getStore()?.session,mine=rows.map(row=>({goal:{...row.goal,scopeLabel:row.owner?.label||''},rows:row.links}));
  return goalsLib.allocationReport([...mine,...otherGoalItems(session,heldOfRows(rows),new Set(rows.map(row=>row.goal.id)))]);
}
// Ghi vào từng dòng tài khoản gắn của mỗi mục tiêu: các mục tiêu KHÁC (mọi phạm vi) đang dành trên tài khoản đó (others, theo quy tắc ẩn tên), có bị chia vượt/trùng không (over);
// và với tài khoản không còn: tên lúc gắn (lostName: link.name đã lưu, không có thì lấy từ lịch sử gắn/chuyển của mục tiêu).
function annotateGoalLinks(rows){
  const session=requestContext.getStore()?.session,mine=rows.map(row=>({goal:{...row.goal,scopeLabel:row.owner?.label||''},rows:row.links}));
  const map=goalsLib.allocationsByAccount([...mine,...otherGoalItems(session,heldOfRows(rows),new Set(rows.map(row=>row.goal.id)))]);
  for(const row of rows){
    const events=row.events||[];
    row.links=(row.links||[]).map(link=>{
      if(link.missing){const event=[...events].reverse().find(item=>item.profileId===link.profileId&&String(item.accountId)===String(link.accountId)&&item.accountName);return {...link,lostName:link.lostName||event?.accountName||''}}
      if(!goalsLib.holdsLinks(row.goal))return link;
      const others=(map.get(link.key)?.goals||[]).filter(item=>item.hidden||item.id!==row.goal.id);if(!others.length)return link;
      const otherAmount=others.reduce((total,item)=>total+item.amount,0),mine=link.mode==='all'?link.held:Number(link.amount)||0;
      return {...link,others,otherAmount,othersText:goalsLib.allocationText(others),over:link.mode==='all'||others.some(item=>item.mode==='all')||mine+otherAmount>link.held+0.5};
    });
  }
  return rows;
}
// Link tới tài khoản không còn của MỌI mục tiêu đang theo đuổi (mọi hồ sơ/nhóm), cho ô "Cần xem lại" của chủ. Đọc danh sách tài khoản (không giá) của từng hồ sơ có link;
// hồ sơ đọc lỗi thì bỏ qua (không báo nhầm), hồ sơ đã bị xóa khỏi app thì mọi link vào đó đều là mất.
async function missingGoalLinks(){
  const goals=store.followingGoals().filter(goal=>!['networth','runway'].includes(goal.kind)&&goal.links.length);
  const ids=[...new Set(goals.flatMap(goal=>goal.links.map(link=>link.profileId)))],byProfile=new Map();
  await Promise.all(ids.map(async id=>{
    const scope=scopeById(id);
    if(!scope||scope.group){if(!profiles.some(item=>item.id===id))byProfile.set(id,new Set());return}
    try{const [assets,liabilities]=await scope.run(()=>Promise.all([getAccounts('asset'),getAccounts('liabilities')]));byProfile.set(id,new Set([...assets,...liabilities].map(item=>String(item.id))))}
    catch(error){console.error(`Không đọc được tài khoản của hồ sơ ${scope.name} (kiểm link mục tiêu): ${error.message}`)}
  }));
  const eventName=(goal,link)=>{const event=store.goalEvents(goal.scopeId).filter(item=>item.goalId===goal.id&&item.profileId===link.profileId&&String(item.accountId)===String(link.accountId)&&item.accountName).at(-1);return event?.accountName||''};
  return goalsLib.missingLinks(goals,byProfile).map(({goal,link,key})=>({goalId:goal.id,goalName:goal.name,scopeId:goal.scopeId,scopeLabel:goalScopeLabel(goal.scopeId),scopeGroup:groups.some(item=>item.id===goal.scopeId),
    key,profileId:link.profileId,profileLabel:goalScopeLabel(link.profileId)||'(hồ sơ đã xóa)',accountId:String(link.accountId),accountName:link.name||eventName(goal,link),mode:link.mode,amount:Number(link.amount)||0}));
}
// Bất kỳ hồ sơ/nhóm nào theo id, KHÔNG xét phiên: chỉ dùng nội bộ để tính mục tiêu/tài khoản gắn nằm ngoài phạm vi đang xem, SAU khi đã kiểm quyền bằng goalAccess.
function scopeById(id){
  const profile=profiles.find(item=>item.id===id);
  if(profile)return {id,name:profile.name,group:false,run:work=>requestContext.run({...requestContext.getStore(),profileId:profile.id,token:profile.token,members:null},work)};
  const group=groups.find(item=>item.id===id);
  if(group){const members=group.members.map(member=>profiles.find(item=>item.id===member)).filter(Boolean);return {id,name:group.name,group:true,run:work=>inGroup({...group,members},work)}}
  return null;
}
// Tài khoản gắn với mục tiêu nhưng nằm ở hồ sơ ngoài phạm vi (người được chia sẻ gắn tài khoản của họ): đọc trong hồ sơ sở hữu, ghi rõ tên hồ sơ.
async function foreignLinkAccounts(profileIds){
  const merged=new Map();let marketFailed=false;
  await Promise.all(profileIds.map(async id=>{
    const scope=scopeById(id);if(!scope||scope.group)return;
    try{const map=await scope.run(()=>goalAccounts());if(map.marketFailed)marketFailed=true;for(const [key,item] of map)merged.set(key,{...item,profileLabel:item.profileLabel||scope.name})}
    catch(error){console.error(`Không đọc được tài khoản của hồ sơ ${scope.name} (gắn với mục tiêu): ${error.message}`)}
  }));
  merged.marketFailed=marketFailed;
  return merged;
}
const scopeProfileIds=()=>new Set(groupMembers()?groupMembers().map(member=>member.id):[profileKey()]);
// Người có thể được chia sẻ: user Firefly đang giữ token của ít nhất một hồ sơ (cùng nguồn với đối chiếu quyền phiên), trừ chính người chia sẻ. Nhãn = tên các hồ sơ của họ.
async function shareCandidates(session){
  const list=ownerCheck.list&&Date.now()-ownerCheck.at<OWNER_CHECK_MS?ownerCheck.list:await profileOwners().then(owners=>{rememberOwners(owners);return owners});
  const byEmail=new Map();
  for(const item of list){if(item.failed||!item.email||item.email===String(session?.email||'').toLowerCase())continue;const profile=profiles.find(entry=>entry.id===item.id);if(!byEmail.has(item.email))byEmail.set(item.email,[]);if(profile)byEmail.get(item.email).push(profile.name)}
  return [...byEmail].map(([email,names])=>({email,label:names.join(', ')||email})).sort((a,b)=>a.label.localeCompare(b.label,'vi'));
}
const shareLabelOf=email=>{const names=(ownerCheck.list||[]).filter(item=>item.email===email).map(item=>profiles.find(profile=>profile.id===item.id)?.name).filter(Boolean);return names.length?names.join(', '):email};
// Mục tiêu người khác chia sẻ với người đang xem, nằm ở phạm vi họ không tự thấy trong trang hiện tại (exclude): tính trong phạm vi người tạo.
async function sharedGoalRows(exclude){
  const session=requestContext.getStore()?.session;if(!session?.email)return [];
  const byScope=new Map();
  for(const goal of store.goalsSharedWith(session.email)){if(exclude.has(goal.scopeId)||goalAccess(session,goal)!=='shared')continue;if(!byScope.has(goal.scopeId))byScope.set(goal.scopeId,new Set());byScope.get(goal.scopeId).add(goal.id)}
  const parts=await Promise.all([...byScope].map(async([scopeId,ids])=>{
    const scope=scopeById(scopeId);if(!scope)return [];
    try{return (await scope.run(goalsOverviewOwn)).rows.filter(row=>ids.has(row.goal.id)).map(row=>({...row,owner:{id:scopeId,label:scope.name,shared:true}}))}
    catch(error){console.error(`Không đọc được mục tiêu được chia sẻ (${scope.name}): ${error.message}`);return []}
  }));
  return parts.flat();
}
// Sửa một mục tiêu, chạy trong ngữ cảnh phạm vi chứa nó. sharedEditor: người được chia sẻ (không hoàn thành/lưu trữ; chỉ đổi được tài khoản gắn của chính họ).
async function updateGoal({session,scopeId,existing,input,today,sharedEditor=false}){
  const steps=inflationSteps();
  const indices=priceIndices();
  let data=goalsLib.clean(input,{existing,today,inflationSteps:steps,priceIndices:indices});
  if(goalsLib.KINDS[existing.kind]?.retired&&['active','paused'].includes(data.status)&&!['active','paused'].includes(existing.status))throw badRequest('Số tháng sống được nay là báo cáo (Báo cáo › Tự do tài chính), không khôi phục thành mục tiêu được.');
  if(sharedEditor){
    if(data.status!==existing.status&&!['active','paused'].includes(data.status))throw Object.assign(new Error('Chỉ người tạo mục tiêu mới hoàn thành hoặc lưu trữ được.'),{status:403});
    data={...data,links:goalsLib.mergeSharedLinks({existing:existing.links,submitted:data.links,editorProfileIds:visibleProfiles(session).map(profile=>profile.id)})};
  }
  if(data.startDate>today)throw badRequest('Ngày bắt đầu không được ở tương lai.');
  if(data.kind==='debt'&&!data.links.length)throw badRequest('Chọn ít nhất một khoản nợ để theo dõi.');
  // Chỉ kiểm tài khoản MỚI gắn (xem linkChanges); mốc lúc bắt đầu đi theo khi đổi khoản nợ theo dõi hoặc nhóm tài sản, nếu người dùng không tự sửa mốc (rebasedStart).
  const {added,removed}=goalsLib.linkChanges(existing.links,data.links);
  let accounts=added.length||(data.kind==='debt'&&removed.length)?await goalAccounts():new Map();
  const covered=scopeProfileIds(),foreign=[...new Set([...added,...removed].map(link=>link.profileId).filter(id=>!covered.has(id)))];
  if(foreign.length&&(sharedEditor||removed.some(link=>!covered.has(link.profileId))))accounts=new Map([...accounts,...await foreignLinkAccounts(foreign)]);
  if(added.length)goalCheckLinks(data.kind,added,accounts);
  // Kiểm trùng trên MỌI mục tiêu đang theo đuổi (mọi hồ sơ/nhóm), không chỉ phạm vi đang xem: link mới, đổi sang cả số dư hoặc tăng phần chia không được vượt phần còn trống.
  if(goalsLib.holdsLinks(data)){
    const changed=goalsLib.allocationChanges(existing.links,data.links,!goalsLib.holdsLinks(existing));
    if(changed.some(link=>!accounts.has(goalsLib.linkKey(link)))){
      const outside=[...new Set(changed.map(link=>link.profileId).filter(id=>!covered.has(id)))];
      accounts=new Map([...await goalAccounts(),...(outside.length?await foreignLinkAccounts(outside):[]),...accounts]);
    }
    if(changed.length)goalsLib.checkAllocations({links:changed,accounts,allocations:otherAllocations(session,accounts,new Set([existing.id]))});
  }
  data={...data,links:goalsLib.nameLinks(data.links,accounts,existing.links)};
  const startKept=input.startValue===undefined||input.startValue===null||input.startValue===''||Number(input.startValue)===existing.startValue;
  const runwayNow=startKept&&data.kind==='runway'&&data.tier!==(existing.tier||'tier1')?(await getHealth()).runway.now||null:null;
  const startValue=goalsLib.rebasedStart({existing,data,startKept,added,removed,accounts,runwayNow});
  if(startValue!==data.startValue)data={...goalsLib.clean({...input,startValue,links:data.links},{existing,today,inflationSteps:steps,priceIndices:indices}),links:data.links};
  store.saveGoal(scopeId,existing.id,{...data,completedAt:data.status==='done'?(existing.status==='done'&&existing.completedAt?existing.completedAt:today):null});
  if(existing.contribution?.mode==='auto'&&data.status!==existing.status)await setContributionBillActive(session,existing.contribution,data.status==='active');
  dropDataCacheEverywhere('upcoming:');
}
// Ghi lên mục tiêu được chia sẻ (đi trước mọi kiểm tra ghi theo hồ sơ đang xem): chỉ sửa; góp tay, tự động, xóa, chia sẻ là của người tạo.
async function sharedGoalWrite(req,res,session,goal,partText){
  // Góp tiền: người được chia sẻ chỉ GẮN tài khoản của chính họ (không chuyển tiền, không tách quỹ, không ghi tay).
  if(partText==='/contribute'){
    const scope=scopeById(goal.scopeId);if(!scope)throw notFound('Không tìm thấy mục tiêu.');
    if(req.method==='GET')return json(res,200,{data:await scope.run(()=>goalContributeOptions(session,goal.id,{sharedEditor:true}))});
    if(req.method==='POST'){const input=await readJsonBody(req);return json(res,200,{data:await scope.run(()=>goalContribute(session,goal.id,input,{sharedEditor:true}))})}
  }
  if(req.method==='PUT'&&!partText){
    const scope=scopeById(goal.scopeId);if(!scope)throw notFound('Không tìm thấy mục tiêu.');
    const input=await readJsonBody(req,200_000);
    await scope.run(()=>updateGoal({session,scopeId:goal.scopeId,existing:store.goal(goal.scopeId,goal.id),input,today:todayLocal(),sharedEditor:true}));
    return json(res,200,{data:{id:goal.id}});
  }
  throw Object.assign(new Error(partText==='/entries'||partText==='/contribution'?'Mục tiêu được chia sẻ: bạn góp bằng cách gắn tài khoản của bạn (Sửa › Tài khoản gắn với mục tiêu).':'Chỉ người tạo mục tiêu mới làm được việc này.'),{status:403});
}
// ===== Góp tiền (một form, câu hỏi chính "Tiền nằm ở đâu?") — xem goals.contributeSources =====
// Chạy trong ngữ cảnh phạm vi chứa mục tiêu. way 'link': gắn tài khoản (không tạo giao dịch); 'move': chuyển khoản thật từ ví vào tài khoản đã gắn
// (khác hồ sơ thì đi đúng cơ chế hai chân đang có: Chuyển nội bộ quỹ dự trữ ↔ chủ quỹ, Góp vốn cá nhân → gia đình); target 'new-fund': tách quỹ riêng từ ví.
// Ghi tay vẫn là POST /goals/:id/entries.
const GOAL_FUND_TAG='homewallet-goal';
// Đường chuyển tiền giữa hai hồ sơ cho nút Góp tiền: cùng hồ sơ, quỹ dự trữ ↔ chủ quỹ, hoặc góp vốn vào hồ sơ chung. null = chưa có cơ chế (không chuyển chéo user Firefly).
function goalMoveRoute(session,fromId,toId){
  if(fromId===toId)return {route:'same'};
  const from=profiles.find(item=>item.id===fromId),to=profiles.find(item=>item.id===toId);
  if(!from||!to)return {route:null,reason:'Không tìm thấy hồ sơ.'};
  if(fundPartners(from,session).some(item=>item.id===to.id))return {route:'fund',label:'Chuyển nội bộ'};
  if(!from.common&&!from.fund&&to.common&&visibleProfiles(session).some(item=>item.id===to.id))return {route:'capital',label:'Góp vốn'};
  return {route:null,reason:`Chưa chuyển thẳng được từ ${from.name} sang ${to.name}`};
}
async function goalContributeContext(session,goalId,sharedEditor){
  const scopeId=profileKey(),goal=store.goal(scopeId,goalId);if(!goal)throw notFound('Không tìm thấy mục tiêu.');
  if(!goalsLib.isSaving(goal.kind))throw badRequest('Chỉ mục tiêu tiết kiệm và cho vay mới góp tiền.');
  if(['done','archived'].includes(goal.status))throw badRequest('Mở lại mục tiêu trước khi góp thêm.');
  let accounts=await goalAccounts();
  const covered=scopeProfileIds(),mine=sharedEditor?visibleProfiles(session).map(profile=>profile.id):null;
  const foreign=[...new Set([...(mine||[]),...goal.links.map(link=>link.profileId)].filter(id=>!covered.has(id)))];
  if(foreign.length){const extra=await foreignLinkAccounts(foreign);accounts=new Map([...accounts,...extra])}
  // Phần các mục tiêu KHÁC đang giữ trên từng tài khoản: xét mọi mục tiêu đang theo đuổi ở mọi hồ sơ/nhóm (một tài khoản có thể gắn với mục tiêu
  // của nhóm khác), tên mục tiêu chỉ hiện khi phiên thấy được mục tiêu đó.
  const allocations=otherAllocations(session,accounts,new Set([goal.id]));
  const list=[...accounts.entries()].map(([key,item])=>({...item,key,accountId:item.id}));
  const sources=goalsLib.contributeSources({goal,accounts:list,allocations,editorProfileIds:mine});
  const resolved=goalsLib.resolveLinks(goal.links,accounts,goal.kind);
  return {scopeId,goal,accounts,sources,resolved};
}
async function goalContributeOptions(session,goalId,{sharedEditor=false}={}){
  const {goal,sources,resolved,accounts}=await goalContributeContext(session,goalId,sharedEditor);
  const entries=store.goalEntries(profileKey()).filter(entry=>entry.goalId===goal.id),manual=entries.reduce((total,entry)=>total+entry.amount,0);
  const view=goalsLib.evaluate(goal,{inflationSteps:inflationSteps(),priceIndices:priceIndices(),entries,linked:resolved.total},todayLocal());
  const receivers=goalsLib.contributeReceivers(resolved.rows);
  // Ví (way 'move'): các tài khoản nhận được tiền, mỗi cái kèm đường chuyển; tách quỹ riêng luôn cùng hồ sơ với ví.
  const out=sources.map(row=>row.way!=='move'||sharedEditor?row:{...row,targets:receivers.filter(target=>target.key!==row.key).map(target=>({key:target.key,name:target.name,profileLabel:target.profileLabel,group:target.group,mode:target.mode,amount:target.amount,...goalMoveRoute(session,row.profileId,target.profileId)}))});
  return {goal:{id:goal.id,name:goal.name,kind:goal.kind,links:goal.links},current:view.current,target:view.presentTarget,goalAmount:view.goalAmount,split:view.split,manual,
    accounts:[...accounts.entries()].map(([key,item])=>({key,balance:item.balance,group:item.group})),
    sources:out,sharedEditor,canMove:!sharedEditor,members:sharedEditor?[]:goalContributors().map(member=>({id:member.id,label:contributorOf(member)})),today:todayLocal()};
}
async function goalContribute(session,goalId,input,{sharedEditor=false}={}){
  const way=String(input.way||'');
  if(!['link','move'].includes(way))throw badRequest('Cách góp không hợp lệ.');
  if(sharedEditor&&way!=='link')throw Object.assign(new Error('Mục tiêu được chia sẻ: bạn góp bằng cách gắn tài khoản của bạn.'),{status:403});
  const {scopeId,goal,sources,resolved,accounts}=await goalContributeContext(session,goalId,sharedEditor);
  const source=sources.find(row=>row.key===String(input.source||''));
  if(!source)throw badRequest('Tài khoản giữ tiền không hợp lệ hoặc không thuộc phạm vi mục tiêu.');
  const today=todayLocal(),who=session?.email||'',save=links=>store.saveGoal(scopeId,goal.id,{...goal,links});
  const done=result=>{dropDataCacheEverywhere('upcoming:');return result};
  if(way==='link'){
    if(source.way!=='link')throw badRequest(`“${source.name}” là ví / tài khoản dùng hằng ngày: chuyển tiền vào tài khoản của mục tiêu hoặc tách quỹ riêng.`);
    const mode=input.mode==='amount'?'amount':'all',links=goalsLib.nameLinks(goalsLib.planLink({links:goal.links,source,mode,amount:input.amount}),accounts,goal.links);
    save(links);
    const amount=mode==='all'?source.held:Math.round(Number(input.amount));
    store.addGoalEvent(goal.id,{date:today,kind:'link',mode,amount,profileId:source.profileId,accountId:source.accountId,accountName:source.name,note:String(input.note||'').slice(0,200),createdBy:who});
    return done({way,mode,amount,account:source.name});
  }
  // Chuyển tiền thật từ ví.
  if(source.way!=='move')throw badRequest(`“${source.name}” không phải ví / tài khoản dùng hằng ngày.`);
  if(source.exhausted)throw badRequest(`“${source.name}” ${source.status}: chuyển tiền đi sẽ lấy bớt của mục tiêu đó. Chọn ví khác.`);
  const amount=Math.round(Number(input.amount));if(!Number.isFinite(amount)||amount<=0||amount>1e13)throw badRequest('Nhập số tiền chuyển (lớn hơn 0).');
  const date=validDate(input.date)?input.date:today;if(date>today)throw badRequest('Ngày chuyển không được ở tương lai.');
  const note=String(input.note||'').trim().slice(0,200),scope=goalScope(session,source.profileId);
  if(!scope)throw Object.assign(new Error('Bạn không ghi được vào hồ sơ của ví này.'),{status:403});
  const transferIn=(destinationId,description)=>scope.run(async()=>{
    const result=await firefly('/transactions',{method:'POST',body:JSON.stringify({apply_rules:false,fire_webhooks:true,error_if_duplicate_hash:false,transactions:[{type:'transfer',date,amount:String(amount),description:description.slice(0,255),source_id:source.accountId,destination_id:String(destinationId),tags:[`${SOURCE_TAG_PREFIX}manual`,GOAL_FUND_TAG],notes:`Góp vào mục tiêu “${goal.name}” (#${goal.id}) bằng nút Góp tiền.${note?`\n${note}`:''}`}]})});
    clearProfileCaches();return String(result.data?.id||'');
  });
  if(String(input.target||'')==='new-fund'){
    // Tách quỹ riêng: tài khoản mới cùng hồ sơ với ví, dấu quỹ con của ví (đối chiếu sao kê cộng gộp), chuyển tiền vào, gắn cả số dư với mục tiêu.
    const name=String(input.fundName||'').replace(/\s+/g,' ').trim().slice(0,120)||`${source.name} · ${goal.name}`.slice(0,120);
    if(goal.links.length>=20)throw badRequest('Gắn tối đa 20 tài khoản cho một mục tiêu.');
    const created=await scope.run(async()=>{const result=await firefly('/accounts',{method:'POST',body:JSON.stringify({name,type:'asset',account_role:'defaultAsset',currency_code:'VND',active:true,include_net_worth:true,notes:subaccount.withParent(`Quỹ riêng cho mục tiêu “${goal.name}”, tách từ ${source.name}.`,source.accountId,{fund:true,goal:goal.id})})});clearProfileCaches();return String(result.data?.id||'')});
    if(!created)throw new Error('Firefly không trả id tài khoản quỹ mới.');
    let txId;
    try{txId=await transferIn(created,`Tách quỹ ${name}`)}
    catch(error){await scope.run(()=>firefly(`/accounts/${created}`,{method:'DELETE'})).catch(()=>{});scope.run(()=>clearProfileCaches());throw error}
    save([...goal.links,{profileId:source.profileId,accountId:created,mode:'all',amount:0}]);
    store.addGoalEvent(goal.id,{date,kind:'fund',mode:'all',amount,profileId:source.profileId,accountId:created,accountName:name,fromProfileId:source.profileId,fromAccountId:source.accountId,fromName:source.name,txId,note,createdBy:who});
    return done({way,target:'new-fund',amount,fund:{id:created,name},txId});
  }
  const target=goalsLib.contributeReceivers(resolved.rows).find(row=>row.key===String(input.target||''));
  if(!target||target.key===source.key)throw badRequest('Chọn tài khoản nhận (một tài khoản đã gắn với mục tiêu, nhận được tiền).');
  const route=goalMoveRoute(session,source.profileId,target.profileId),description=`Góp mục tiêu: ${goal.name}`;
  let txId;
  if(route.route==='same')txId=await transferIn(target.accountId,description);
  else if(route.route==='fund')txId=String((await scope.run(()=>postFundTransfer(session,{fromAccountId:source.accountId,toProfileId:target.profileId,toAccountId:target.accountId,amount,date,description}))).from.id);
  else if(route.route==='capital')txId=String((await scope.run(()=>postCapital(session,{fromAccountId:source.accountId,toProfileId:target.profileId,toAccountId:target.accountId,amount,date,description}))).from.id);
  else throw badRequest(`${route.reason}. Chọn tài khoản nhận cùng hồ sơ với ví, hoặc tách quỹ riêng.`);
  if(target.mode==='amount')save(goalsLib.linksAfterMove(goal.links,target.key,amount,target.held));
  store.addGoalEvent(goal.id,{date,kind:'move',mode:target.mode,amount,profileId:target.profileId,accountId:target.accountId,accountName:target.name,fromProfileId:source.profileId,fromAccountId:source.accountId,fromName:source.name,txId,note,createdBy:who});
  return done({way,amount,target:target.name,route:route.route,txId});
}
// Phần đang giữ chỗ (link một phần) cho các mục tiêu trên tài khoản của hồ sơ `profileId`, ở mọi phạm vi. Tên mục tiêu chỉ hiện khi phiên thấy được mục tiêu đó.
function goalReservations(session,profileId){
  const items=store.followingGoals().map(goal=>({goal:{...goal,name:goalVisible(session,goal)?goal.name:'một mục tiêu khác'},links:goal.links.filter(link=>link.profileId===profileId)}));
  return [...goalsLib.reservedByAccount(items).values()].map(entry=>({accountId:entry.accountId,amount:entry.amount,goals:entry.goals.map(item=>({name:item.name,amount:item.amount}))}));
}
// Phạm vi (hồ sơ hoặc nhóm) mà phiên được thấy, để thao tác một mục tiêu nằm ngoài hồ sơ đang xem (popup nhắc hạn): run() chạy việc trong ngữ cảnh phạm vi đó và giữ nguyên phiên.
function goalScope(session,id){
  const profile=[...visibleProfiles(session),...sharedProfiles(session)].find(item=>item.id===id);
  if(profile)return {id:profile.id,name:profile.name,group:false,run:work=>requestContext.run({...requestContext.getStore(),profileId:profile.id,token:profile.token,members:null},work)};
  const group=visibleGroups(session).find(item=>item.id===id);
  if(group)return {id:group.id,name:group.name,group:true,run:work=>inGroup(group,work)};
  return null;
}
// Mục tiêu đến hạn cần xử lý của MỌI hồ sơ/nhóm người dùng được ghi (chủ: tất cả hồ sơ và nhóm; người khác: hồ sơ của mình): hạn trong `days` ngày tới, đến hạn hôm nay, hoặc đã quá hạn mà chưa xử lý.
// Số ngày nhìn trước: mặc định 5, tối đa 30, 0 = chỉ đến hạn hôm nay và quá hạn.
const dueDays=value=>value===null||value===''?5:Math.min(30,Math.max(0,Math.round(Number(value))||0));
async function goalsDue(session,days){
  const today=todayLocal(),horizon=goalsLib.addDays(today,days),scopes=[];
  for(const profile of visibleProfiles(session))scopes.push({id:profile.id,name:profile.name,group:false,run:work=>requestContext.run({...requestContext.getStore(),profileId:profile.id,token:profile.token,members:null},work)});
  if(session.owner)for(const group of budgetGroupPool(session))scopes.push({id:group.id,name:group.name,group:true,run:work=>inGroup(group,work)});
  // Các phạm vi đọc song song (mỗi phạm vi tự gọi Firefly); phạm vi không có mục tiêu sắp đến hạn thì bỏ qua, không tải số liệu.
  const parts=await Promise.all(scopes.filter(scope=>store.goals(scope.id).some(goal=>goal.status==='active'&&goal.targetDate&&goal.targetDate<=horizon)).map(async scope=>{
    try{
      const overview=await scope.run(goalsOverviewOwn);
      return goalsLib.dueSoon(overview.rows,today,days).map(({goal,view,links})=>({id:goal.id,scopeId:scope.id,scopeName:scope.name,scopeGroup:scope.group,name:goal.name,kind:goal.kind,icon:goal.icon,color:goal.color,targetDate:goal.targetDate,daysLeft:view.daysLeft,percent:view.percent,current:view.current,goalAmount:view.goalAmount,presentTarget:view.presentTarget,remaining:view.remaining,unit:view.unit,status:view.status,statusLabel:view.statusLabel,achieved:view.achieved,
        links:links.filter(link=>!link.missing).map(link=>({profileId:link.profileId,accountId:link.accountId,name:link.name,held:link.held}))}));
    }catch(error){console.error(`Không đọc được mục tiêu đến hạn của ${scope.name}: ${error.message}`);return []}
  }));
  const items=parts.flat();
  return {today,days,items:items.sort((a,b)=>a.targetDate.localeCompare(b.targetDate)||a.name.localeCompare(b.name,'vi'))};
}
const goalsCanEdit=session=>groupMembers()?Boolean(session?.owner):!(!session?.owner&&sharedProfiles(session).some(item=>item.id===profileKey()&&!item.common));
// Đọc mục tiêu của hồ sơ/nhóm đang xem và đánh giá từng mục tiêu. Mỗi lần xem ghi một ảnh chụp tiến độ trong ngày (để vẽ lịch sử và tính đà).
async function goalsOverviewOwn(){
  const scopeId=profileKey(),today=todayLocal(),goals=store.goals(scopeId),entries=new Map(),snapshots=new Map(),events=new Map();
  for(const entry of store.goalEntries(scopeId)){if(!entries.has(entry.goalId))entries.set(entry.goalId,[]);entries.get(entry.goalId).push(entry)}
  for(const event of store.goalEvents(scopeId)){if(!events.has(event.goalId))events.set(event.goalId,[]);events.get(event.goalId).push(event)}
  for(const row of store.goalSnapshots(scopeId)){if(!snapshots.has(row.goalId))snapshots.set(row.goalId,[]);snapshots.get(row.goalId).push({day:row.day,amount:row.amount})}
  const live=goals.filter(goal=>goal.status!=='archived');
  let accounts=live.some(goal=>goal.kind!=='networth'&&goal.links.length)?await goalAccounts():new Map();
  // Tài khoản gắn nằm ở hồ sơ ngoài phạm vi (người được chia sẻ gắn tài khoản của họ): đọc trong hồ sơ sở hữu, không thì tính như "không còn".
  const covered=scopeProfileIds(),foreignIds=[...new Set(live.flatMap(goal=>goal.kind==='networth'?[]:goal.links.map(link=>link.profileId)).filter(id=>!covered.has(id)))];
  if(foreignIds.length){const extra=await foreignLinkAccounts(foreignIds),merged=new Map([...accounts,...extra]);merged.marketFailed=Boolean(accounts.marketFailed||extra.marketFailed);accounts=merged}
  const health=live.some(goal=>['networth','runway'].includes(goal.kind))?await getHealth().catch(()=>null):null,netWorth=health?.netWorth?.current;
  const members=groupMembers(),composition=members&&members.some(member=>member.common)&&live.some(goal=>goalsLib.isSaving(goal.kind)&&goal.links.length)?await goalComposition().catch(error=>{console.error(`Không tính được ai góp vào mục tiêu: ${error.message}`);return new Map()}):new Map();
  const steps=inflationSteps(),indices=priceIndices();
  // Chi phí sinh hoạt dùng cho mục tiêu số tháng sống được: trung bình window tháng đã qua (health.js), kèm khoảng tháng để trang chi tiết ghi rõ.
  const livingInfo=health?.runway?{cost:health.runway.livingCost,window:health.runway.window,from:health.runway.months?.[0]?.month||null,to:health.runway.months?.at(-1)?.month||null}:null;
  const rows=goals.map(goal=>{
    const resolved=goalsLib.resolveLinks(goal.links,accounts,goal.kind),own=entries.get(goal.id)||[],shots=snapshots.get(goal.id)||[];
    const fallback=shots.length?shots.at(-1).amount:goal.startValue;
    // Số tháng sống được theo nhóm tài sản của mục tiêu (tier1/2/3 của trang Sức khỏe); không tính được (chưa có chi phí sinh hoạt, hoặc lỗi đọc) thì giữ số chụp gần nhất.
    const months=goal.kind==='runway'?health?.runway?.now?.[`${goal.tier||'tier1'}Months`]:null,runwayMonths=Number.isFinite(months)?Math.round(months*100)/100:fallback;
    const view=goalsLib.evaluate(goal,{inflationSteps:steps,priceIndices:indices,entries:own,linked:goalsLib.isSaving(goal.kind)?resolved.total:0,debt:goal.kind==='debt'?resolved.total:0,netWorth:Number.isFinite(netWorth)?Math.round(netWorth):fallback,runwayMonths,livingCost:health?.runway?.livingCost,snapshots:shots},today);
    return {goal,view,living:goal.kind==='runway'?livingInfo:null,links:resolved.rows,entries:own,events:events.get(goal.id)||[],advice:goalsLib.savingsAdvice({goal,view,links:resolved.rows,today}),contributions:!goalsLib.isSaving(goal.kind)?null:members?goalContributions(resolved.rows,own,composition,members):linkOwnersBreakdown(resolved.rows,own)};
  });
  // Không ghi ảnh chụp khi nguồn số liệu của mục tiêu lỗi lần này (giá vàng/ngoại tệ, trang Sức khỏe): số tạm thay thế (giá sổ sách, số chụp cũ) sẽ nằm lại trong lịch sử và làm sai đà, ngày dự kiến đạt, tình trạng.
  const unreliable=row=>(['networth','runway'].includes(row.goal.kind)&&!health)||(accounts.marketFailed&&row.links.some(link=>!link.missing&&['gold','forex'].includes(link.group)));
  const record=rows.filter(row=>['active','paused'].includes(row.goal.status)&&(!goalsLib.isSaving(row.goal.kind)||row.goal.links.length)&&!unreliable(row)).map(row=>({goalId:row.goal.id,day:today,amount:row.goal.kind==='runway'?Math.round(row.view.current*100)/100:Math.round(row.view.current)}));
  try{if(record.length)store.recordGoalSnapshots(record)}catch(error){console.error(`Không ghi được ảnh chụp mục tiêu: ${error.message}`)}
  return {rows:goalsLib.sortRows(rows),today,allocation:goalsLib.allocationReport(rows.map(row=>({goal:row.goal,rows:row.links})))};
}
// Danh sách mục tiêu của phạm vi đang xem; cảnh báo phân bổ và ghi chú từng tài khoản gắn tính trên MỌI mục tiêu đang theo đuổi ở mọi phạm vi (goalAllocation, annotateGoalLinks).
async function goalsOverview(){
  const result=await goalsOverviewRows();
  return {...result,rows:annotateGoalLinks(result.rows),allocation:goalAllocation(result.rows)};
}
// Hồ sơ tổng hợp (Cả nhà...): gồm mục tiêu chung của chính nhóm (chủ ghi được) và mục tiêu của từng thành viên, chỉ xem, kèm owner để biết của ai. Sửa mục tiêu của thành viên phải chuyển sang hồ sơ đó.
async function goalsOverviewRows(){
  const own=await goalsOverviewOwn(),members=groupMembers();
  if(!members){
    const shared=await sharedGoalRows(new Set([profileKey()]));
    if(!shared.length)return own;
    const rows=goalsLib.sortRows([...own.rows,...shared]);
    return {rows,today:own.today,allocation:goalsLib.allocationReport(rows.map(row=>({goal:row.goal,rows:row.links})))};
  }
  const parts=await eachMember(async member=>{
    try{return {member,result:await goalsOverviewOwn()}}
    catch(error){console.error(`Không đọc được mục tiêu của ${member.name}: ${error.message}`);return null}
  });
  const memberRows=parts.filter(Boolean).flatMap(({member,result})=>result.rows.map(row=>({...row,owner:{id:member.id,label:contributorOf(member)}})));
  // Nhóm nằm trọn trong nhóm đang xem (vd. "Cả nhà" nằm trong "Tất cả"): mục tiêu chung của nhóm đó cũng hiện ở đây, chỉ xem, ghi rõ tên nhóm.
  const nestedRows=(await Promise.all(nestedGoalGroups().map(async group=>{
    try{return (await inGroup(group,goalsOverviewOwn)).rows.map(row=>({...row,owner:{id:group.id,label:group.name,group:true}}))}
    catch(error){console.error(`Không đọc được mục tiêu của nhóm ${group.name}: ${error.message}`);return []}
  }))).flat();
  const shared=await sharedGoalRows(new Set([profileKey(),...members.map(member=>member.id),...nestedGoalGroups().map(group=>group.id)]));
  const rows=goalsLib.sortRows([...own.rows,...memberRows,...nestedRows,...shared]);
  return {rows,today:own.today,allocation:goalsLib.allocationReport(rows.map(row=>({goal:row.goal,rows:row.links})))};
}
// Một mục tiêu theo id (trang chi tiết): chỉ tính phạm vi chứa nó (hồ sơ/nhóm đang xem, một thành viên, hoặc một nhóm con), không tính lại mọi phạm vi như danh sách.
async function goalRowById(goalId){const row=await goalRowFind(goalId);if(row)annotateGoalLinks([row]);return row}
async function goalRowFind(goalId){
  const pick=result=>result.rows.find(row=>row.goal.id===goalId)||null;
  if(store.goal(profileKey(),goalId))return pick(await goalsOverviewOwn());
  for(const member of groupMembers()||[])if(store.goal(member.id,goalId)){const row=await inMember(member,async()=>pick(await goalsOverviewOwn()));return row&&{...row,owner:{id:member.id,label:contributorOf(member)}}}
  for(const group of nestedGoalGroups())if(store.goal(group.id,goalId)){const row=await inGroup(group,async()=>pick(await goalsOverviewOwn()));return row&&{...row,owner:{id:group.id,label:group.name,group:true}}}
  const goal=store.goalById(goalId),scope=goal&&goalAccess(requestContext.getStore()?.session,goal)==='shared'?scopeById(goal.scopeId):null;
  if(scope){const row=await scope.run(async()=>pick(await goalsOverviewOwn()));return row&&{...row,owner:{id:scope.id,label:scope.name,shared:true}}}
  return null;
}
// Các nhóm khác (người dùng được thấy) có mọi thành viên đều thuộc nhóm đang xem: xem nhóm lớn thì thấy cả mục tiêu của nhóm con. Chỉ có nghĩa khi đang xem một nhóm.
function nestedGoalGroups(){
  const members=groupMembers(),session=requestContext.getStore()?.session;if(!members||!session)return [];
  const ids=new Set(members.map(member=>member.id)),current=profileKey();
  return visibleGroups(session).filter(group=>group.id!==current&&group.members.length&&group.members.every(member=>ids.has(member.id)));
}
// Có mục tiêu đang theo đuổi và có hạn ở hồ sơ đang xem (hoặc ở một thành viên khi xem nhóm) hay không: để khỏi tải số liệu khi không cần.
const goalsHaveDeadlines=()=>[profileKey(),...(groupMembers()||[]).map(member=>member.id),...nestedGoalGroups().map(group=>group.id)].some(id=>store.goals(id).some(goal=>goal.status==='active'&&goal.targetDate));
function goalPayload(row,detail=false){
  const {goal,view}=row,{series,ideal,...rest}=view,access=goalAccess(requestContext.getStore()?.session,goal);
  // Danh sách chỉ cần vài con số của bảng bóc tách; trang chi tiết nhận cả bảng (goal.breakdown) và lịch chi đã tính (view.breakdown).
  const bd=rest.breakdown,light=bd?{...rest,breakdown:{totals:bd.totals,required:bd.required,firstMonth:bd.firstMonth,lastMonth:bd.lastMonth,stageCount:bd.stages.length,future:bd.future,idle:bd.idle,plan:bd.plan}}:rest;
  return {access,living:row.living||null,sharedWith:access==='owner'?(goal.sharedWith||[]).map(email=>({email,label:shareLabelOf(email)})):[],id:goal.id,kind:goal.kind,name:goal.name,target:goal.target,startValue:goal.startValue,startDate:goal.startDate,targetDate:goal.targetDate,monthlyPlan:goal.monthlyPlan,contribution:goal.contribution?.mode==='auto'?goal.contribution:null,annualRate:goal.annualRate,inflation:goal.inflation,priceDate:goal.priceDate,tier:goal.tier,priority:goal.priority,icon:goal.icon,color:goal.color,note:goal.note,status:goal.status,completedAt:goal.completedAt,links:row.links,owner:row.owner||null,advice:row.advice||{notes:[],suggestion:null},contributions:row.contributions||null,
    hasBreakdown:Boolean(goal.breakdown),view:detail?view:light,...(detail?{entries:[...row.entries].reverse(),events:[...(row.events||[])].reverse().map(({createdBy,...event})=>event),breakdown:goal.breakdown||null}:{})};
}
// Khả năng tiết kiệm trung bình, chi phí sinh hoạt tháng và tài sản ròng từ trang Sức khỏe (gọi riêng vì trang này có thể tải chậm khi đệm nguội).
async function goalsCapacity(){
  const health=await getHealth();
  const now=health.runway.now||{};
  return {capacity:goalsLib.savingCapacity(health.flow,health.month),window:health.flow.window,livingCost:health.runway.livingCost,netWorth:health.netWorth.current,runway:{tier1:now.tier1Months??null,tier2:now.tier2Months??null,tier3:now.tier3Months??null,min:health.runway.min,target:health.runway.target}};
}
// Tháng này cần góp: mỗi mục tiêu góp đều góp bao nhiêu, đã góp được bao nhiêu trong tháng (tiền vào tài khoản gắn + khoản góp tay), góp tự động thì ngày chạy.
// Số để dành trung bình (trang Sức khỏe) chỉ dùng để cảnh báo khi tổng góp đều vượt nó.
async function goalsPlan(){
  const session=requestContext.getStore()?.session,today=todayLocal(),month=today.slice(0,7);
  const [overview,health]=await Promise.all([goalsOverview(),goalsCapacity().catch(()=>null)]);
  const regular=new Set(overview.rows.filter(row=>row.goal.status==='active'&&!row.view.achieved&&goalsLib.contributesMonthly(row.goal)).map(row=>row.goal.id));
  const rows=await Promise.all(overview.rows.map(async row=>{
    if(!regular.has(row.goal.id))return {goal:row.goal,view:row.view,owner:row.owner||null,paid:0};
    const inflow=(await goalInflows(session,row.goal,row.links,today,1))?.[0]?.amount||0;
    const manual=(row.entries||[]).filter(entry=>String(entry.date).startsWith(month)&&entry.amount>0).reduce((total,entry)=>total+entry.amount,0);
    return {goal:row.goal,view:row.view,owner:row.owner||null,paid:inflow+manual};
  }));
  const capacity=health&&Number.isFinite(health.capacity)?Math.max(Math.round(health.capacity),0):null;
  return {...goalsLib.monthPlan(rows,today,capacity),window:health?.window??null};
}
// Người có thể được ghi là người góp: thành viên là một người (hồ sơ chung của gia đình là quỹ, không phải người góp).
const goalContributors=()=>(groupMembers()||[]).filter(member=>!member.common);
const goalMeta=()=>({inflation:goalGrowth(),kinds:goalsLib.KINDS,tiers:goalsLib.TIERS,statusLabels:goalsLib.STATUS_LABELS,milestones:goalsLib.MILESTONES,members:goalContributors().map(member=>({id:member.id,label:contributorOf(member)}))});
async function getUpcoming(days){
  const today=todayLocal(),horizon=Math.min(120,Math.max(1,Math.round(Number(days))||30)),until=new Date(Date.parse(`${today}T00:00:00Z`)+horizon*86400000).toISOString().slice(0,10);
  return cached(`upcoming:${horizon}:${today}`,60_000,async()=>{
    const [cardsResult,billsResult,insuranceResult,accountsResult,assetsResult,goalsResult]=await Promise.allSettled([
      getCards(),
      getBills(today.slice(0,7)),
      getInsurance(),
      getAccounts('savings'),
      groupMembers()?getAccounts('asset'):Promise.resolve([]),
      goalsHaveDeadlines()?goalsOverview():Promise.resolve(null)
    ]);
    const errors=[],pick=(result,label)=>{if(result.status==='fulfilled')return result.value;errors.push(label);console.error(`Lịch sắp tới: không đọc được ${label}: ${result.reason?.message||result.reason}`);return null};
    const cards=pick(cardsResult,'thẻ tín dụng'),billMonths=pick(billsResult,'hóa đơn'),insurance=pick(insuranceResult,'bảo hiểm'),accounts=pick(accountsResult,'sổ tiết kiệm'),goalRows=pick(goalsResult,'mục tiêu');
    // Sổ tiết kiệm gắn với mục tiêu có hạn: nhắc cả hạn mục tiêu để biết sổ đáo hạn có kịp không.
    const savingGoals=new Map();
    for(const row of goalRows?.rows||[]){
      if(row.goal.status!=='active'||!row.goal.targetDate||!goalsLib.isSaving(row.goal.kind))continue;
      for(const link of row.links)if(!link.missing){const list=savingGoals.get(link.key)||[];list.push({name:row.goal.name,targetDate:row.goal.targetDate});savingGoals.set(link.key,list)}
    }
    // Chỉ lấy hóa đơn của tháng này: Firefly trả "kỳ chưa trả kế tiếp" theo tháng đang xem; các kỳ sau đó tính theo lịch của hóa đơn.
    const billRows=billMonths?billMonths.rows:null;
    // Xem tổng hợp: ghi rõ mỗi mốc thuộc thành viên nào (thẻ lấy theo tài khoản, hợp đồng bảo hiểm theo hồ sơ chứa nó).
    const ownerOf=new Map(((assetsResult.status==='fulfilled'?assetsResult.value:[])).map(item=>[String(item.id),item.profileName||''])),profileNames=new Map(profiles.map(item=>[item.id,item.name]));
    const viewing=Boolean(groupMembers());
    return upcomingLib.build({today,days:horizon,
      cards:cards?.cards.map(card=>({...card,profileName:viewing?ownerOf.get(String(card.id))||'':''})),
      bills:billRows,
      insurance:insurance?.contracts.map(contract=>({...contract,profileName:viewing?profileNames.get(contract.profileId)||'':''})),
      accounts:accounts?.map(item=>({...item,goals:savingGoals.get(goalsLib.linkKey({profileId:item.profileId||profileKey(),accountId:item.id}))||[]})),goals:goalRows?.rows.map(row=>({id:row.goal.id,name:row.goal.name,status:row.goal.status,achieved:row.view.achieved,targetDate:row.goal.targetDate,percent:row.view.percent,remaining:row.view.remaining,unit:row.view.unit,requiredMonthly:row.view.requiredMonthly,regular:row.view.regular,who:viewing?row.owner?.label||'':''})),errors});
  });
}
// Nguồn ghi của giao dịch: thao tác của người dùng trên giao diện (có phiên) gắn "nhập tay"; tác vụ nền (hóa đơn tự ghi…) không gắn vì đã có dấu riêng trong ghi chú.
const SOURCE_TAG_PREFIX='homewallet-source:',SOURCE_ORIGINS=['manual','ai','bill'];
const withInteractiveSource=txn=>requestContext.getStore()?.session?{...txn,tags:[...new Set([...(txn.tags||[]),`${SOURCE_TAG_PREFIX}manual`])]}:txn;
async function postTransactions(list){
  const created=[];
  try{for(const txn of list){const result=await firefly('/transactions',{method:'POST',body:JSON.stringify({error_if_duplicate_hash:false,apply_rules:true,fire_webhooks:true,transactions:[withInteractiveSource(txn)]})});created.push(result.data?.id)}}
  catch(error){await Promise.allSettled(created.filter(Boolean).map(id=>firefly(`/transactions/${id}`,{method:'DELETE'})));throw error}
  return created;
}
const badRequest=message=>Object.assign(new Error(message),{status:400});
const round=(value,digits)=>Math.round(value*10**digits)/10**digits;
async function investAccount(id){
  const response=await firefly(`/accounts/${id}`),attributes=response.data?.attributes||{};
  if(attributes.type!=='asset'||attributes.active===false)throw badRequest('Tài khoản không tồn tại hoặc đã tắt.');
  return {attributes,item:account(response.data)};
}
async function counterpartAccount(counterpartId,id){
  if(!/^\d+$/.test(String(counterpartId||''))||String(counterpartId)===String(id))throw badRequest('Vui lòng chọn tài khoản đối ứng khác tài khoản đầu tư.');
  const attributes=(await firefly(`/accounts/${counterpartId}`)).data?.attributes||{};
  if(attributes.type!=='asset'||attributes.active===false||attributes.account_role==='savingAsset')throw badRequest('Tài khoản đối ứng không hợp lệ.');
  return attributes;
}
async function writeAccountNotes(id,attributes,notes){
  const payload={name:attributes.name,type:attributes.type,active:attributes.active!==false,notes};
  if(attributes.account_role)payload.account_role=attributes.account_role;
  if(attributes.currency_code)payload.currency_code=attributes.currency_code;
  if(typeof attributes.include_net_worth==='boolean')payload.include_net_worth=attributes.include_net_worth;
  return firefly(`/accounts/${id}`,{method:'PUT',body:JSON.stringify(payload)});
}
async function cardAccount(id){
  const found=await investAccount(id);
  if(found.attributes.account_role!=='ccAsset')throw badRequest('Đây không phải thẻ tín dụng.');
  return found;
}
// Firefly bắt buộc ccAsset có kiểu thanh toán và ngày thanh toán, nên luôn gửi kèm khi ghi ghi chú; ngày thanh toán lấy theo hạn của kỳ sao kê gần nhất.
function writeCardNotes(id,attributes,notes,meta){
  const dueDate=meta?.statementDay&&(meta?.dueDay||meta?.dueOffset)?cardLib.dueDate(meta,cardLib.closeOnOrBefore(meta.statementDay,todayLocal())):String(attributes.monthly_payment_date||todayLocal()).slice(0,10);
  return firefly(`/accounts/${id}`,{method:'PUT',body:JSON.stringify({name:attributes.name,type:attributes.type,active:attributes.active!==false,account_role:'ccAsset',credit_card_type:attributes.credit_card_type||'monthlyFull',monthly_payment_date:dueDate,currency_code:attributes.currency_code||'VND',include_net_worth:attributes.include_net_worth!==false,notes})});
}
function investMetaInput(input,previous){
  const kind=String(input.kind||'');
  if(!invest.INVEST_KINDS.includes(kind))throw badRequest('Loại tài khoản đầu tư không hợp lệ.');
  if(previous&&previous.kind!==kind)throw badRequest('Không đổi được loại của tài khoản đầu tư đã thiết lập.');
  const meta={kind};
  if(kind==='gold'){meta.goldType=healthConfig.goldTypes.includes(input.goldType)?input.goldType:healthConfig.goldTypes[0]}
  if(kind==='forex'){meta.currency=String(input.currency||'').trim().toUpperCase();if(!/^[A-Z]{3}$/.test(meta.currency))throw badRequest('Mã ngoại tệ gồm 3 chữ cái, ví dụ USD.')}
  // Bất động sản là nhà đang ở (không phải tiền để sống: Số tháng sống được chỉ tính ở nhóm 3). Không gửi thì giữ như cũ.
  if(kind==='realEstate'&&(input.residence===undefined?previous?.residence:input.residence===true))meta.residence=true;
  if(!['securities','realEstate'].includes(kind)&&input.opening){
    // Một khoản hoặc danh sách khoản (vàng nhiều loại); một khoản vẫn lưu dạng đối tượng như trước.
    const list=[].concat(input.opening).slice(0,10).map(entry=>{
      const quantity=round(Number(entry?.quantity),6),cost=Math.round(Number(entry?.cost));
      if(!(quantity>0)||!Number.isFinite(cost)||cost<0||!validDate(entry?.date))throw badRequest('Vị thế ban đầu không hợp lệ (số lượng phải lớn hơn 0, giá vốn không âm).');
      const opening={date:entry.date,quantity,cost};
      if(kind==='gold')opening.goldType=healthConfig.goldTypes.includes(entry.goldType)?entry.goldType:meta.goldType;
      return opening;
    });
    meta.opening=list.length===1?list[0]:list;
  }else if(previous?.opening&&input.opening!==null)meta.opening=previous.opening;
  return meta;
}

async function getDashboard(month,historyStart,historyEnd){
  const previousMonth=shiftMonth(month,-1),flowWindow=monthWindow(month,12),currentStart=`${month}-01`,currentEnd=monthEnd(month),previousStart=`${previousMonth}-01`,previousEnd=monthEnd(previousMonth);
  const combinedStart=[flowWindow.start,previousStart,historyStart].sort()[0],combinedEnd=[flowWindow.end,currentEnd,historyEnd].sort().at(-1);
  return cached(`dashboard:${month}:${historyStart}:${historyEnd}`,30_000,async()=>{
    const [assets,liabilities,transactions,summary,previousSummary]=await Promise.all([getAccounts('asset'),getAccounts('liabilities'),getTransactions(combinedStart,combinedEnd),getSummary(month),getSummary(previousMonth)]);
    return {
      assets,
      liabilities,
      savings:assets.filter(item=>item.typeLabel==='savingAsset'),
      monthTransactions:transactions.filter(item=>inRange(item,currentStart,currentEnd)),
      historyTransactions:transactions.filter(item=>inRange(item,historyStart,historyEnd)),
      previousTransactions:transactions.filter(item=>inRange(item,previousStart,previousEnd)),
      summary,
      previousSummary,
      cashflow:aggregateCashflow(transactions,flowWindow.months)
    };
  });
}
// Số dư ban đầu của tài khoản là bút toán đặc biệt của Firefly (nguồn là tài khoản "Số dư ban đầu cho ..."). Gửi lại như một khoản chuyển khoản thì Firefly báo không có tài khoản nguồn hợp lệ,
// nên chỉ gửi các trường được phép sửa (ngày, số tiền, diễn giải, ghi chú); Firefly giữ nguyên loại và hai tài khoản.
function openingBalanceInput(input,journal){
  if(!Number.isFinite(Number(input.amount))||Number(input.amount)<=0)throw badRequest('Dữ liệu giao dịch không hợp lệ.');
  const txn={transaction_journal_id:String(journal.transaction_journal_id),amount:String(input.amount),description:String(input.description||journal.description).slice(0,255)};
  if(input.date)txn.date=input.date;if(typeof input.notes==='string')txn.notes=input.notes.slice(0,1000);
  return txn;
}
// existingCategory: hạng mục hiện tại của giao dịch đang sửa (PUT), để giữ được hạng mục cũ không còn trong danh sách.
function transactionInput(input,{existingCategory}={}){
  const allowed=['expense','income','transfer','lend','borrow','collect','repay'];
  if(!allowed.includes(input.uiType)||!Number.isFinite(Number(input.amount))||Number(input.amount)<=0)throw Object.assign(new Error('Dữ liệu giao dịch không hợp lệ.'),{status:400});
  const type=['expense','lend','repay'].includes(input.uiType)?'withdrawal':['income','borrow','collect'].includes(input.uiType)?'deposit':'transfer',txn={type,date:input.date,amount:String(input.amount),description:String(input.description||'Giao dịch Wallet UI').slice(0,255)};
  let category=String(input.category||'').trim(),subcategory=String(input.subcategory||'').trim();
  if(['expense','income'].includes(input.uiType))({category,subcategory}=checkedCategory(category,subcategory,{existing:existingCategory,description:input.description,forbidDebt:true}));
  if(subcategory&&(!category||!taxonomyByParent.get(category)?.has(subcategory)))throw Object.assign(new Error('Hạng mục con không thuộc hạng mục cha đã chọn.'),{status:400});
  if(input.journalId)txn.transaction_journal_id=String(input.journalId);if(input.sourceId)txn.source_id=String(input.sourceId);else if(input.sourceName)txn.source_name=String(input.sourceName);if(input.destinationId)txn.destination_id=String(input.destinationId);else if(input.destinationName)txn.destination_name=String(input.destinationName);if(category)txn.category_name=category;if(input.budgetId)txn.budget_id=String(input.budgetId);else if(input.budgetId==='')txn.budget_id=null;if(input.billId)txn.bill_id=String(input.billId);else if(input.billId==='')txn.bill_id=null;if(typeof input.notes==='string')txn.notes=input.notes.slice(0,1000);
  const tags=(Array.isArray(input.tags)?input.tags:[]).map(String).map(item=>item.trim()).filter(Boolean).filter(item=>!item.startsWith(SUBCATEGORY_TAG_PREFIX)&&!item.startsWith('wallet-ui:')&&!item.startsWith('homewallet-scope:')&&!item.startsWith(SOURCE_TAG_PREFIX)&&!item.startsWith(PROPERTY_TAG_PREFIX));
  // Nguồn ghi do giao diện gửi lên: tạo mới là nhập tay, sửa thì giữ nguồn cũ (giao dịch cũ chưa có nguồn thì vẫn để trống).
  if(SOURCE_ORIGINS.includes(input.origin))tags.push(`${SOURCE_TAG_PREFIX}${input.origin}`);
  // Gắn khoản thu/chi với một bất động sản (id tài khoản bất động sản, duy nhất trên mọi hồ sơ) để trang chi tiết bất động sản gom lại.
  if(['expense','income'].includes(input.uiType)&&/^\d+$/.test(String(input.propertyId||'')))tags.push(`${PROPERTY_TAG_PREFIX}${input.propertyId}`);
  if(DEBT_UI_TYPES.includes(input.uiType))tags.push(`wallet-ui:${input.uiType}`);if(subcategory)tags.push(`${SUBCATEGORY_TAG_PREFIX}${subcategory}`);if(tags.length)txn.tags=[...new Set(tags)];return txn;
}

// Người liên quan cho Cài đặt › Bí danh: tên khoản vay nợ (tài khoản nợ của mọi hồ sơ, trừ vay nội bộ giữa thành viên) và
// người trong sổ hiếu hỉ. Trả [{name, sources:['debt'|'gift']}], không trùng tên (bỏ dấu), tên thành viên bỏ qua.
async function relatedPeople(){
  const byName=new Map(),memberNames=new Set(profiles.map(item=>aliasLinks.fold(item.name)));
  const add=(name,source)=>{const clean=String(name||'').trim(),k=aliasLinks.fold(clean);if(!clean||clean.length>100||!k||memberNames.has(k))return;const item=byName.get(k)||{name:clean,sources:[]};if(!item.sources.includes(source))item.sources.push(source);byName.set(k,item)};
  const debtLists=await Promise.all(profiles.filter(item=>item.token&&!item.fund).map(profile=>requestContext.run({profileId:profile.id,token:profile.token},()=>getAccounts('liabilities')).catch(()=>[])));
  for(const list of debtLists)for(const item of list)if(!item.counterpartyProfileId)add(item.name,'debt');
  try{for(const person of store.giftPeopleAll())add(person.name,'gift')}catch(error){console.error(`Không đọc được sổ hiếu hỉ cho bí danh: ${error.message}`)}
  return [...byName.values()].sort((a,b)=>a.name.localeCompare(b.name,'vi'));
}
// Dữ liệu cho Cài đặt › Bí danh: kết nối comm-radar, người trong bảng chung, và từng hồ sơ thành viên với bí danh đang dùng.
async function aliasSettings(){
  const {shared,source}=sharedAliasesNow();
  const snap=shared?await shared.snapshot():{aliases:{},entries:[],moved:{}};
  const members=profiles.filter(item=>!item.fund&&!item.common).map(item=>({id:item.id,name:item.name}));
  const rows=aliasLinks.memberRows(store);
  const envOwn=require('./mcp-privacy').parsePrivacyConfig({MCP_PRIVACY_MODE:'strict',MCP_MEMBER_ALIASES:process.env.MCP_MEMBER_ALIASES}).aliases;
  const chosen=aliasLinks.choose(members,rows,snap.entries,snap.moved,envOwn);
  const related=await relatedPeople(),relatedRows=aliasLinks.relatedRows(store);
  // Chỉ hỏi comm-radar các tên chưa nối (code khớp trước, tên khó thì LLM trên máy xét khi rảnh).
  let matches={};
  if(shared?.match){try{matches=await shared.match(related.filter(person=>!relatedRows[aliasLinks.fold(person.name)]?.key).map(person=>person.name))}catch{matches={}}}
  return {
    connection:aliasLinks.connection(store),source,
    related:aliasLinks.relatedView(related,relatedRows,snap.entries,snap.moved,matches),
    radar:shared?shared.status():null,
    people:snap.entries.filter(entry=>entry.key).map(entry=>({key:entry.key,alias:entry.alias,names:entry.names.slice(0,6)})),
    members:members.map(member=>{
      const row=rows[member.id]||{key:'',own:''},pick=chosen[member.id];
      return {...member,linkedKey:row.key,own:row.own,alias:pick.alias,aliasSource:pick.source,aliasKey:pick.key,lost:pick.lost,
        suggestions:row.key&&!pick.lost?[]:aliasLinks.suggest(member.name,snap.entries)};
    })
  };
}
// Tên người góp (nhãn Bích/Giang, nguồn của khoản Góp vốn) và cờ hồ sơ chung (nơi nhận góp vốn). Để trống thì bỏ khỏi file.
function profileFlags(input){const contributor=String(input.contributor||'').trim().slice(0,30);return {contributor:contributor||undefined,common:input.common?true:undefined}}
// ---- Cấu hình nhóm (hồ sơ tổng hợp) và vai trò hồ sơ: chỉ chủ (admin) chỉnh, lưu vào profiles.json.
// Chế độ xem của nhóm: all = ai thấy đủ mọi thành viên; any = ai thấy ít nhất một thành viên (chỉ đọc); viewers = chỉ các email chỉ định.
const GROUP_MODES=['all','any','members','viewers'];
const groupMode=group=>Array.isArray(group.viewers)&&group.viewers.length?'viewers':group.openMembers?'members':group.anyMember?'any':'all';
async function profileGroupSettings(){
  const owners=new Map((await profileOwners()).map(item=>[item.id,item]));
  return {
    profiles:profiles.map(item=>({id:item.id,name:item.name,contributor:item.contributor||'',common:Boolean(item.common),fund:Boolean(item.fund),fundOwner:item.fundOwner||'',email:owners.get(item.id)?.email||'',owner:Boolean(owners.get(item.id)?.owner)})),
    groups:groups.map(group=>({id:group.id,name:group.name,members:[...group.members],mode:groupMode(group),viewers:[...(group.viewers||[])]}))
  };
}
function groupFromInput(input,existing){
  const name=String(input.name||'').trim().slice(0,60);if(!name)throw badRequest('Tên nhóm không được để trống.');
  if(groups.some(item=>item.id!==existing?.id&&item.name.trim().toLowerCase()===name.toLowerCase())||profiles.some(item=>item.name.trim().toLowerCase()===name.toLowerCase()))throw badRequest('Tên này đã được dùng cho một nhóm hoặc hồ sơ khác.');
  const members=[...new Set((Array.isArray(input.members)?input.members:[]).map(String))];
  if(members.length<2)throw badRequest('Nhóm cần ít nhất hai hồ sơ thành viên.');
  if(members.some(id=>!profiles.some(item=>item.id===id)))throw badRequest('Có hồ sơ thành viên không tồn tại.');
  const mode=GROUP_MODES.includes(input.mode)?input.mode:'all';
  const viewers=[...new Set((Array.isArray(input.viewers)?input.viewers:[]).map(item=>String(item).trim().toLowerCase()).filter(Boolean))];
  if(viewers.some(email=>email.length>200||!/^[^\s@]+@[^\s@]+$/.test(email)))throw badRequest('Email người xem không hợp lệ.');
  if(mode==='viewers'&&!viewers.length)throw badRequest('Chọn ít nhất một người xem hoặc đổi chế độ xem.');
  return {id:existing?.id||`group-${crypto.randomUUID()}`,name,members,...(mode==='any'||mode==='members'?{anyMember:true}:{}),...(mode==='members'?{openMembers:true}:{}),...(mode==='viewers'?{viewers}:{})};
}
function clearAllProfileCaches(){for(const item of [...profiles,...groups])clearProfileCaches(item.id,false)}
function roleFromInput(profile,input){
  const contributor=String(input.contributor||'').trim().slice(0,30),role=['personal','common','fund'].includes(input.role)?input.role:'personal';
  if(role==='fund'){
    const owner=profiles.find(item=>item.id===String(input.fundOwner||''));
    if(!owner||owner.id===profile.id||owner.fund)throw badRequest('Hồ sơ quỹ phải gắn với một hồ sơ chủ quỹ khác (không phải hồ sơ quỹ).');
    if(!contributor)throw badRequest('Hồ sơ quỹ cần có tên hiển thị (tên người góp).');
    return {contributor,common:undefined,fund:true,fundOwner:owner.id};
  }
  const funds=profiles.filter(item=>item.fund&&item.fundOwner===profile.id);
  if(funds.length&&role==='common')throw badRequest(`Hồ sơ này đang là chủ quỹ của ${funds.map(item=>item.name).join(', ')} nên không đặt là hồ sơ chung được.`);
  return {contributor:contributor||undefined,common:role==='common'?true:undefined,fund:undefined,fundOwner:undefined};
}
// "Chủ tài khoản Firefly" dễ hiểu nhầm là chủ của chính tài khoản đang đăng nhập: đây là tài khoản QUẢN TRỊ (user Firefly có vai trò owner) của cả nhà.
// Tên hồ sơ của tài khoản quản trị (owner Firefly) để câu báo nói rõ ai sửa được; lấy từ lần đối chiếu chủ hồ sơ gần nhất, chưa có thì để trống.
function adminProfileName(){
  const owner=(ownerCheck.list||[]).find(item=>item.owner&&!profiles.find(profile=>profile.id===item.id)?.fund);
  return owner?profiles.find(profile=>profile.id===owner.id)?.name||'':'';
}
const OWNER_ONLY='Chỉ tài khoản quản trị (người quản lý chung của cả nhà) mới sửa được thiết lập dùng chung này.';
// Ghi bảo hiểm của người không phải chủ: chỉ ở hồ sơ của CHÍNH họ (không phải nhóm, không phải hồ sơ thành viên khác xem nhờ nhóm),
// và mọi bản ghi phụ (sao kê, quyền lợi, bồi thường, giao dịch gán) phải thuộc một hợp đồng của hồ sơ đó. Ném lỗi nếu không được phép.
function memberInsuranceWrite(session,req,url){
  const own=!groupMembers()&&(visibleProfiles(session).some(profile=>profile.id===profileKey())||sharedProfiles(session).some(profile=>profile.id===profileKey()&&profile.common));
  if(url.searchParams.get('all')==='1')throw Object.assign(new Error(OWNER_ONLY),{status:403});
  if(!own)throw Object.assign(new Error('Chỉ ghi được hợp đồng bảo hiểm ở hồ sơ của chính bạn hoặc hồ sơ chung gia đình. Hãy chọn đúng hồ sơ.'),{status:403});
  const pathname=url.pathname,id=pattern=>{const match=pathname.match(pattern);return match?Number(match[1]):null};
  if((req.method==='GET'&&pathname==='/api/insurance/candidates')||(req.method==='POST'&&['/api/insurance/contracts','/api/insurance/claims','/api/insurance/claims/preview'].includes(pathname)))return;
  let contractId=id(/^\/api\/insurance\/contracts\/(\d+)(?:\/(?:values|values\/preview|benefits|links))?$/);
  if(contractId===null){
    const benefit=id(/^\/api\/insurance\/benefits\/(\d+)$/),claim=id(/^\/api\/insurance\/claims\/(\d+)$/),value=id(/^\/api\/insurance\/values\/(\d+)$/),link=id(/^\/api\/insurance\/links\/(\d+)$/);
    if(benefit!==null)contractId=store.insuranceBenefit(benefit)?.contractId??-1;
    else if(claim!==null)contractId=store.insuranceClaims().find(item=>item.id===claim)?.contractId??-1;
    else if(value!==null)contractId=store.insuranceValues().find(item=>item.id===value)?.contractId??-1;
    else if(link!==null){const row=store.insuranceLinks().find(item=>item.id===link);if(row&&row.profileId!==profileKey())throw notFound('Không tìm thấy giao dịch đã gán.');contractId=row?.contractId??-1}
    else throw Object.assign(new Error(OWNER_ONLY),{status:403});
  }
  if(store.insuranceContract(contractId)?.profileId!==profileKey())throw notFound('Không tìm thấy hợp đồng bảo hiểm.');
}
// Đăng nhập, đăng xuất, đăng xuất mọi thiết bị: không cần phiên (trừ hai thao tác đăng xuất/me).
async function handleAuth(req,res,url,session){
  if(req.method==='GET'&&url.pathname==='/api/auth/me'){if(!session)throw Object.assign(new Error('Cần đăng nhập.'),{status:401});if(!ownerCheck.list)await profileOwners().then(rememberOwners).catch(()=>null);return json(res,200,{data:{email:session.email,owner:session.owner,adminName:adminProfileName()}})}
  if(req.method==='POST'&&url.pathname==='/api/auth/logout'){if(session)store.deleteAuthSession(session.hash);res.setHeader('Set-Cookie',auth.sessionCookie('',0));return json(res,200,{data:{loggedOut:true}})}
  // Đăng xuất mọi nơi: xóa luôn các thiết bị tin cậy của email này (lần sau trên mọi thiết bị phải đăng nhập bằng mật khẩu trước khi dùng mã).
  if(req.method==='POST'&&url.pathname==='/api/auth/logout-all'){if(!session)throw Object.assign(new Error('Cần đăng nhập.'),{status:401});const count=store.deleteAuthSessionsOf(session.email);forgetDevicesOf(session.email);res.setHeader('Set-Cookie',[auth.sessionCookie('',0),deviceCookie('',0)]);return json(res,200,{data:{loggedOut:count}})}
  if(req.method==='POST'&&url.pathname==='/api/auth/login'){
    const address=totp.clientAddress(req.socket.remoteAddress,req.headers),input=await readJsonBody(req),email=String(input.email||'').trim().toLowerCase(),password=String(input.password||'');
    if(!email||!password||email.length>200||password.length>500)throw Object.assign(new Error('Nhập email và mật khẩu Firefly.'),{status:400});
    // Chặn tại đây, không chuyển tiếp cho Firefly: Firefly "ngủ" tới hết thời gian khóa nên mỗi lần thử thừa sẽ giữ một worker của nó.
    const wait=Math.max(loginLimiters.address.wait(address),loginLimiters.everyone.wait('*'),loginLimiters.email.wait(email));
    if(wait){res.setHeader('Retry-After',String(wait));throw Object.assign(new Error(wait>=90?`Nhập sai quá nhiều lần. Thử lại sau ${Math.ceil(wait/60)} phút.`:`Nhập sai quá nhiều lần. Thử lại sau ${wait} giây.`),{status:429})}
    const failed=()=>{loginLimiters.address.fail(address);loginLimiters.everyone.fail('*');loginLimiters.email.fail(email)};
    let verdict;
    try{verdict=await auth.verifyFireflyLogin(fireflyUrl,email,password)}catch(error){failed();throw error}
    if(verdict.mfa)throw Object.assign(new Error('Tài khoản Firefly này bật xác thực 2 lớp, Home Wallet chưa hỗ trợ đăng nhập kiểu đó.'),{status:501});
    if(verdict.locked){failed();console.error(`Firefly đang khóa đăng nhập: ${email} từ ${address}`);throw Object.assign(new Error('Firefly đang tạm khóa đăng nhập cho email này. Thử lại sau khoảng 1 phút.'),{status:429})}
    if(!verdict.ok){failed();console.error(`Đăng nhập sai: ${email} từ ${address}`);throw Object.assign(new Error('Email hoặc mật khẩu Firefly không đúng.'),{status:401})}
    // Mật khẩu đúng; chỉ cho vào nếu user Firefly này sở hữu token của ít nhất một hồ sơ (cũng là cách biết có phải chủ không).
    const result=await startLoginSession(res,email,address,'mật khẩu',{trustDevice:req});
    loginLimiters.address.reset(address);loginLimiters.email.reset(email);
    return json(res,200,{data:result});
  }
  // Đăng nhập bằng mã Authenticator: chỉ qua máy này / mạng nội bộ / Tailscale (kể cả địa chỉ HTTPS của Tailscale Serve), và chỉ trên thiết bị
  // đã từng đăng nhập bằng mật khẩu với đúng email này (cookie thiết bị tin cậy, xem trustedDevices); sai thì cùng một câu (không lộ email nào đã bật).
  if(req.method==='POST'&&url.pathname==='/api/auth/login-code'){
    const address=totp.clientAddress(req.socket.remoteAddress,req.headers);
    if(!totp.isLocalNetwork(req.socket.remoteAddress,req.headers))throw Object.assign(new Error('Đăng nhập bằng mã chỉ dùng được qua Tailscale hoặc mạng nội bộ. Hãy dùng mật khẩu.'),{status:403});
    const input=await readJsonBody(req),email=String(input.email||'').trim().toLowerCase(),code=String(input.code||'').replace(/\s/g,'');
    if(!email||email.length>200||!/^\d{6}$/.test(code))throw badRequest('Nhập email và mã 6 số trong ứng dụng Authenticator.');
    const wait=Math.max(codeLimiters.address.wait(address),codeLimiters.everyone.wait('*'),codeLimiters.email.wait(email));
    if(wait){res.setHeader('Retry-After',String(wait));throw Object.assign(new Error(`Nhập sai quá nhiều lần. Thử lại sau ${Math.ceil(wait/60)} phút.`),{status:429})}
    const device=deviceOf(req);
    if(device?.email!==email)return json(res,403,{message:'Lần đầu trên thiết bị này hãy đăng nhập bằng mật khẩu. Từ lần sau mới dùng được mã Authenticator.',code:'device_untrusted'});
    const entry=totpLogins()[email],step=entry?totp.verify(entry.secret,code,{lastStep:entry.lastStep??null}):null;
    if(step===null){codeLimiters.address.fail(address);codeLimiters.everyone.fail('*');codeLimiters.email.fail(email);console.error(`Đăng nhập bằng mã sai: ${email} từ ${address}`);throw Object.assign(new Error('Email hoặc mã không đúng (hoặc email này chưa bật đăng nhập bằng mã).'),{status:401})}
    saveTotpLogin(email,{...entry,lastStep:step,lastUsedAt:new Date().toISOString()});touchDevice(device);
    const result=await startLoginSession(res,email,address,'mã Authenticator');
    codeLimiters.address.reset(address);codeLimiters.email.reset(email);
    return json(res,200,{data:result});
  }
  // Cài đặt đăng nhập bằng mã (cho chính email đang đăng nhập).
  if(url.pathname.startsWith('/api/auth/totp')){
    if(!session)throw Object.assign(new Error('Cần đăng nhập.'),{status:401});
    const email=session.email,entry=totpLogins()[email],localNetwork=totp.isLocalNetwork(req.socket.remoteAddress,req.headers);
    if(req.method==='GET'&&url.pathname==='/api/auth/totp')return json(res,200,{data:{email,enabled:Boolean(entry),enabledAt:entry?.enabledAt||null,lastUsedAt:entry?.lastUsedAt||null,localNetwork,trustedDevice:deviceOf(req)?.email===email}});
    if(req.method==='POST'&&url.pathname==='/api/auth/totp/setup'){
      const secret=totp.generateSecret();store.saveSetting('totp_pending',{...totpPending(),[email]:{secret,at:Date.now()}});
      const uri=totp.otpauthUri({secret,account:email});
      return json(res,200,{data:{secret:totp.formatSecret(secret),uri,qrSvg:qrcode.toSvg(uri,{label:'Mã QR thêm tài khoản vào ứng dụng Authenticator'})}});
    }
    if(req.method==='POST'&&url.pathname==='/api/auth/totp/confirm'){
      const pending=totpPending()[email];if(!pending)throw badRequest('Khóa cài đặt đã hết hạn (15 phút). Bấm "Bật" để tạo khóa mới.');
      const step=totp.verify(pending.secret,(await readJsonBody(req)).code);
      if(step===null)throw badRequest('Mã không đúng. Kiểm tra giờ trên điện thoại và nhập mã đang hiện trong ứng dụng.');
      saveTotpLogin(email,{secret:pending.secret,enabledAt:new Date().toISOString(),lastStep:step});
      const rest=totpPending();delete rest[email];store.saveSetting('totp_pending',rest);
      console.log(`Bật đăng nhập bằng mã Authenticator: ${email}`);
      return json(res,200,{data:{enabled:true}});
    }
    if(req.method==='POST'&&url.pathname==='/api/auth/totp/disable'){
      if(!entry)return json(res,200,{data:{enabled:false}});
      if(totp.verify(entry.secret,(await readJsonBody(req)).code)===null)throw badRequest('Mã không đúng: cần mã hiện tại trong ứng dụng để tắt.');
      saveTotpLogin(email,null);console.log(`Tắt đăng nhập bằng mã Authenticator: ${email}`);
      return json(res,200,{data:{enabled:false}});
    }
  }
  // Quên mật khẩu: Firefly không có API đổi mật khẩu nên dùng luồng "quên mật khẩu" của chính Firefly. Firefly gửi thư đặt lại vào hộp thư nội bộ
  // (mailsink.js) → handleFireflyMail gửi email tiếng Việt qua SMTP thật, link về trang đặt lại của app ví. Luôn trả cùng một câu (không lộ email
  // nào có tài khoản); chỉ email đang sở hữu hồ sơ trong app mới được chuyển cho Firefly.
  if(req.method==='POST'&&url.pathname==='/api/auth/forgot'){
    const address=totp.clientAddress(req.socket.remoteAddress,req.headers),input=await readJsonBody(req),email=String(input.email||'').trim().toLowerCase();
    if(!email||email.length>200||!/^[^@\s]+@[^@\s]+$/.test(email))throw badRequest('Nhập email của tài khoản.');
    if(!smtp||!mailSinkPort||!walletPublicUrl)throw Object.assign(new Error('App chưa cấu hình gửi email nên chưa đặt lại mật khẩu được.'),{status:503});
    const wait=Math.max(forgotLimiters.address.wait(address),forgotLimiters.email.wait(email));
    if(wait){res.setHeader('Retry-After',String(wait));throw Object.assign(new Error(`Đã yêu cầu nhiều lần. Thử lại sau ${Math.ceil(wait/60)} phút.`),{status:429})}
    forgotLimiters.address.fail(address);forgotLimiters.email.fail(email);
    const owners=await profileOwners().catch(()=>[]);
    if(owners.some(item=>item.email===email)){
      try{await auth.requestFireflyReset(fireflyUrl,email,{hostHeader:fireflyHostHeader});console.log(`[mail] Yêu cầu đặt lại mật khẩu: ${email} từ ${address}`)}
      catch(error){console.error(`[mail] Firefly không nhận yêu cầu đặt lại cho ${email}: ${error.message} ${error.detail||''}`)}
    }else console.log(`[mail] Yêu cầu đặt lại cho email không có hồ sơ trong app: ${email} từ ${address}`);
    return json(res,200,{data:{message:'Nếu email này có tài khoản, bạn sẽ nhận được email hướng dẫn trong vài phút. Link dùng được 15 phút.'}});
  }
  // Đặt mật khẩu mới bằng mã trong link: Firefly kiểm mã và tự băm mật khẩu. Xong thì đăng xuất mọi phiên cũ của email này rồi đăng nhập luôn.
  if(req.method==='POST'&&url.pathname==='/api/auth/reset'){
    const address=totp.clientAddress(req.socket.remoteAddress,req.headers),input=await readJsonBody(req);
    const email=String(input.email||'').trim().toLowerCase(),token=String(input.token||''),password=String(input.password||'');
    if(!email||!/^[A-Za-z0-9]{20,128}$/.test(token))throw badRequest('Link đặt lại không hợp lệ. Hãy yêu cầu link mới.');
    // Firefly giữ mã 60 phút; app ví chỉ nhận link trong 15 phút kể từ lúc gửi email (và chỉ link do chính app ví gửi).
    const issued=resetLinks()[auth.hash(token)];
    if(!issued||Date.now()-issued>RESET_LINK_MS)throw badRequest('Link đặt lại đã quá 15 phút hoặc đã dùng rồi. Hãy yêu cầu link mới.');
    if(password.length<16||password.length>500)throw badRequest('Mật khẩu phải có ít nhất 16 ký tự.');
    const wait=forgotLimiters.reset.wait(address);
    if(wait){res.setHeader('Retry-After',String(wait));throw Object.assign(new Error(`Thử sai nhiều lần. Thử lại sau ${Math.ceil(wait/60)} phút.`),{status:429})}
    const result=await auth.resetFireflyPassword(fireflyUrl,{email,token,password},{hostHeader:fireflyHostHeader});
    if(!result.ok){forgotLimiters.reset.fail(address);throw Object.assign(new Error(result.errors.join(' ')),{status:400})}
    forgetResetLink(token);
    const closed=store.deleteAuthSessionsOf(email);forgetDevicesOf(email);
    console.log(`[mail] Đã đặt lại mật khẩu Firefly: ${email} từ ${address} (đăng xuất ${closed} phiên cũ)`);
    const started=await startLoginSession(res,email,address,'đặt lại mật khẩu',{trustDevice:req}).catch(error=>{if(error.status===403)return null;throw error});
    return json(res,200,{data:{reset:true,loggedIn:Boolean(started)}});
  }
  throw Object.assign(new Error('Không tìm thấy.'),{status:404});
}
// Tạo phiên cho email đã xác thực (mật khẩu Firefly đúng, hoặc vừa đặt lại mật khẩu). Chỉ user Firefly giữ token của ít nhất một hồ sơ mới được vào.
// trustDevice (yêu cầu đăng nhập bằng mật khẩu): ghi nhớ thiết bị này cho email (cookie homewallet_device) để lần sau đăng nhập được bằng mã.
async function startLoginSession(res,email,address,how,{trustDevice=null}={}){
  const owners=await profileOwners();rememberOwners(owners);
  const mine=owners.filter(item=>item.email===email);
  if(!mine.length)throw Object.assign(new Error('Tài khoản Firefly này chưa được gắn với hồ sơ nào trong Home Wallet.'),{status:403});
  const owner=mine.some(item=>item.owner),token=auth.newSessionToken();
  store.createAuthSession({tokenHash:auth.hash(token),email,owner,profileIds:owner?[]:mine.map(item=>item.id),expiresAt:new Date(Date.now()+auth.SESSION_MS).toISOString()});
  console.log(`Đăng nhập (${how}): ${email} (${owner?'chủ':'chỉ hồ sơ riêng'}) từ ${address}`);
  res.setHeader('Set-Cookie',[auth.sessionCookie(token,auth.SESSION_MS/1000),...(trustDevice?[rememberDevice(trustDevice,email)]:[])]);
  return {email,owner};
}
// Chủ của từng hồ sơ là user Firefly đang giữ token đó.
function profileOwners(){
  return Promise.all(profiles.map(async profile=>{
    try{const user=(await fireflyWithToken('/about/user',profile.token)).data.attributes;return {id:profile.id,email:String(user.email||'').trim().toLowerCase(),owner:user.role==='owner'}}
    catch(error){console.error(`Không xác định được chủ của hồ sơ ${profile.name}: ${error.message}`);return {id:profile.id,email:'',owner:false,failed:true}}
  }));
}
// ---- Thành phần theo thành viên của hồ sơ tổng hợp: tài sản riêng của từng người và phần mỗi người đã góp vào tài sản chung
async function groupBreakdown(){
  const members=groupMembers();if(!members)throw badRequest('Chỉ có ở hồ sơ tổng hợp.');
  const today=todayLocal(),month=today.slice(0,7),round=value=>Math.round(value);
  const parts=await eachMember(async member=>{
    const summary=await getSummary(month),common=Boolean(member.common);
    let accounts=[];
    if(common){
      const [assets,transactions]=await Promise.all([getAccounts('asset'),getTransactions('2000-01-01',today)]);
      const composition=contributionLib.attribute({accountIds:assets.map(item=>item.id),transactions,isContribution:item=>item.type==='deposit'&&isCapitalCategory(item.category)});
      accounts=assets.filter(item=>item.active).map(item=>{
        const contributors={};for(const [who,value] of composition.get(String(item.id)))if(who&&round(value)>0)contributors[who]=round(value);
        const given=Object.values(contributors).reduce((sum,value)=>sum+value,0),balance=round(item.balance);
        return {id:item.id,name:item.name,group:item.group,balance,contributors,other:balance-given};
      }).filter(row=>row.balance!==0||Object.keys(row.contributors).length).sort((a,b)=>b.balance-a.balance);
    }
    return {id:member.id,name:member.name,label:contributorOf(member),common,netWorth:round(summary.netWorth),accounts};
  });
  const contributors=new Map();
  for(const part of parts)for(const row of part.accounts)for(const [who,value] of Object.entries(row.contributors))contributors.set(who,(contributors.get(who)||0)+value);
  const common=parts.filter(part=>part.common),commonTotal=common.reduce((sum,part)=>sum+part.netWorth,0),given=[...contributors.values()].reduce((sum,value)=>sum+value,0);
  const people=parts.filter(part=>!part.common).map(part=>({label:part.label,own:part.netWorth,contributed:round(contributors.get(part.label)||0)}));
  return {asOf:today,members:parts.map(({id,name,label,common,netWorth})=>({id,name,label,common,netWorth})),people,commonTotal,unattributed:round(commonTotal-given),accounts:common.flatMap(part=>part.accounts.map(row=>({...row,profile:part.label}))),total:parts.reduce((sum,part)=>sum+part.netWorth,0)};
}

// ---- Báo cáo Góp vốn: ai đã góp bao nhiêu vào tài sản chung, theo tháng, theo tài sản và từng khoản (hồ sơ chung hoặc hồ sơ tổng hợp)
async function capitalReport(start,end){
  const members=groupMembers(),current=profiles.find(item=>item.id===profileKey()),commons=members?members.filter(item=>item.common):(current?.common?[current]:[]);
  if(!commons.length)throw badRequest('Báo cáo Góp vốn xem ở hồ sơ gia đình hoặc Cả nhà.');
  const today=todayLocal(),round=value=>Math.round(value),inRangeDay=day=>day>=start&&day<=end;
  const parts=await Promise.all(commons.map(profile=>inProfile(profile.id,async()=>{
    const [assets,transactions]=await Promise.all([getAccounts('asset'),getTransactions('2000-01-01',today)]),names=new Map(assets.map(item=>[String(item.id),item]));
    const composition=contributionLib.attribute({accountIds:assets.map(item=>item.id),transactions,isContribution:item=>item.type==='deposit'&&isCapitalCategory(item.category)});
    const entries=transactions.filter(item=>item.type==='deposit'&&isCapitalCategory(item.category)).map(item=>{const account=names.get(String(item.destinationId));return {id:item.id,date:invest.day(item.date),who:item.sourceName,toAccount:account?.name||item.destinationName,passThrough:account?.typeLabel==='cashWalletAsset',amount:Number(item.amount)||0,description:item.description||''}});
    const accounts=assets.filter(item=>item.active).map(item=>{const contributors={};for(const [who,value] of composition.get(String(item.id)))if(who&&round(value)>0)contributors[who]=round(value);const given=Object.values(contributors).reduce((sum,value)=>sum+value,0),balance=round(item.balance);return {id:item.id,name:item.name,balance,contributors,other:balance-given}}).filter(row=>row.balance!==0||Object.keys(row.contributors).length).sort((a,b)=>b.balance-a.balance);
    return {entries,accounts};
  })));
  const entries=parts.flatMap(part=>part.entries).sort((a,b)=>b.date.localeCompare(a.date)),accounts=parts.flatMap(part=>part.accounts);
  const people=[...new Set(entries.map(item=>item.who))].sort((a,b)=>a.localeCompare(b,'vi'));
  const totalOf=rows=>Object.fromEntries(people.map(who=>[who,round(rows.filter(item=>item.who===who).reduce((sum,item)=>sum+item.amount,0))]));
  const inPeriod=entries.filter(item=>inRangeDay(item.date)),monthly=new Map();
  for(const item of inPeriod){const month=item.date.slice(0,7),row=monthly.get(month)||{month,byPerson:{}};row.byPerson[item.who]=(row.byPerson[item.who]||0)+item.amount;monthly.set(month,row)}
  return {start,end,people,totalAll:totalOf(entries),totalPeriod:totalOf(inPeriod),monthly:[...monthly.values()].sort((a,b)=>a.month.localeCompare(b.month)),accounts,entries:inPeriod.slice(0,300),entryCount:inPeriod.length};
}

// ---- Góp vốn vào tài sản chung (hai chân ở hai hồ sơ)
// "Tài khoản cá nhân" -> "cá nhân"; tên khác giữ nguyên.
const memberLabel=name=>String(name||'').replace(/^Tài khoản\s+/i,'').trim()||String(name||'');
const contributorOf=profile=>profile.contributor||memberLabel(profile.name);
const capitalCategory=()=>(healthConfig.capitalCategories||[])[0]||'Góp vốn';
const accountOption=item=>({id:item.id,name:item.name,balance:item.balance,group:item.group});
async function capitalOptions(session){
  const current=profiles.find(item=>item.id===profileKey());if(!current)throw badRequest('Chưa chọn hồ sơ.');
  const mine=(await getAccounts('asset')).filter(capitalLib.canGiveFrom).map(accountOption);
  if(current.common)return {profileName:current.name,contributor:contributorOf(current),from:[],targets:[],message:'Hồ sơ gia đình là nơi nhận góp vốn. Hãy chọn hồ sơ cá nhân của một thành viên để góp vào.'};
  if(current.fund)return {profileName:current.name,contributor:contributorOf(current),from:[],targets:[],message:'Quỹ riêng không góp vốn vào tài sản chung. Hãy chuyển nội bộ về hồ sơ chủ quỹ rồi góp từ hồ sơ đó.'};
  const targets=await Promise.all(visibleProfiles(session).filter(item=>item.id!==current.id&&item.common).map(async profile=>({profileId:profile.id,profileName:profile.name,common:Boolean(profile.common),accounts:(await inProfile(profile.id,()=>getAccounts('asset'))).filter(capitalLib.canReceiveTo).map(accountOption)})));
  return {profileName:current.name,contributor:contributorOf(current),from:mine,targets};
}
async function postCapital(session,input){
  const current=profiles.find(item=>item.id===profileKey());if(!current)throw badRequest('Chưa chọn hồ sơ.');
  const target=visibleProfiles(session).find(item=>item.id===String(input.toProfileId||''));
  if(current.common||current.fund)throw badRequest('Chỉ góp từ hồ sơ cá nhân (chồng hoặc vợ) vào hồ sơ chung của gia đình.');
  if(!target||target.id===current.id||!target.common)throw badRequest('Chỉ góp vào hồ sơ chung của gia đình.');
  const amount=Math.round(Number(input.amount));if(!Number.isFinite(amount)||amount<=0||amount>1e13)throw badRequest('Số tiền góp không hợp lệ.');
  if(!validDate(input.date))throw badRequest('Ngày góp không hợp lệ.');
  const fromId=String(input.fromAccountId||''),toId=String(input.toAccountId||'');if(!/^\d+$/.test(fromId)||!/^\d+$/.test(toId))throw badRequest('Chọn tài khoản góp và tài sản nhận.');
  const [fromRaw,toRaw]=await Promise.all([firefly(`/accounts/${fromId}`),inProfile(target.id,()=>firefly(`/accounts/${toId}`))]);
  const from=account(fromRaw.data),to=account(toRaw.data);
  if(from.type!=='asset'||!capitalLib.canGiveFrom(from))throw badRequest('Không góp được từ tài khoản này (vàng, ngoại tệ, thẻ tín dụng hoặc tài khoản đã tắt).');
  if(to.type!=='asset'||!capitalLib.canReceiveTo(to))throw badRequest('Không góp được vào tài khoản này (vàng, ngoại tệ, ví tiền mặt, thẻ hoặc tài khoản đã tắt).');
  const pair=crypto.randomUUID(),category=capitalCategory(),contributor=contributorOf(current),description=String(input.description||'').trim().slice(0,200)||`Góp vốn vào ${to.name}`;
  const body=(leg,fields)=>JSON.stringify({apply_rules:false,fire_webhooks:false,error_if_duplicate_hash:false,transactions:[{date:input.date,amount:String(amount),description,category_name:category,tags:['homewallet-capital'],external_id:capitalLib.externalId(pair,leg),notes:capitalLib.marker({pair,leg,from:current.id,to:target.id,contributor}),...fields}]});
  const out=await firefly('/transactions',{method:'POST',body:body('out',{type:'withdrawal',source_id:from.id,destination_name:'Chi tiêu khác'})});
  let received;
  try{received=await inProfile(target.id,()=>firefly('/transactions',{method:'POST',body:body('in',{type:'deposit',source_name:contributor,destination_id:to.id})}))}
  catch(error){await firefly(`/transactions/${out.data.id}`,{method:'DELETE'}).catch(()=>{});clearProfileCaches(current.id);throw error}
  clearProfileCaches(current.id);clearProfileCaches(target.id);
  return {pair,amount,from:{profile:current.name,account:from.name,id:out.data.id},to:{profile:target.name,account:to.name,id:received.data.id},contributor};
}
// Nạp tiền vào tài khoản đầu tư của hồ sơ chung: ngoài tài khoản của chính hồ sơ, được lấy tiền từ hồ sơ cá nhân (ghi thành Góp vốn hai chân).
async function investCashSources(session){
  const current=profiles.find(item=>item.id===profileKey());if(!current?.common)return [];
  const list=await Promise.all(visibleProfiles(session).filter(item=>item.id!==current.id&&!item.common&&!item.fund).map(async profile=>({profileId:profile.id,profileName:profile.name,
    accounts:(await inProfile(profile.id,()=>getAccounts('asset'))).filter(item=>capitalLib.canGiveFrom(item)&&!['realEstate','savings'].includes(item.group)).map(accountOption)})));
  return list.filter(item=>item.accounts.length);
}
// ---- Chuyển nội bộ giữa Bích (hoặc Giang) và Quỹ dự trữ: hai chân, không tính thu chi. Chân ở hồ sơ không phải quỹ dự trữ ghi nhãn trung tính.
const FUND_CATEGORY='Chuyển nội bộ',FUND_NEUTRAL='Chuyển khoản nội bộ';
// Quỹ dự trữ (fund:true) gắn với đúng một chủ quỹ (fundOwner = id hồ sơ): chỉ hai hồ sơ đó chuyển cho nhau.
const fundPartners=(current,session)=>visibleProfiles(session).filter(item=>current.fund?item.id===current.fundOwner:item.fund&&item.fundOwner===current.id);
async function fundOptions(session){
  const current=profiles.find(item=>item.id===profileKey());if(!current)throw badRequest('Chưa chọn hồ sơ.');
  const partners=fundPartners(current,session);
  if(!partners.length)return {profileName:current.name,fundSide:Boolean(current.fund),from:[],targets:[],message:'Hồ sơ này không chuyển nội bộ với quỹ riêng.'};
  const from=(await getAccounts('asset')).filter(capitalLib.canMoveFund).map(accountOption);
  const targets=await Promise.all(partners.map(async profile=>({profileId:profile.id,profileName:profile.name,accounts:(await inProfile(profile.id,()=>getAccounts('asset'))).filter(capitalLib.canMoveFund).map(accountOption)})));
  return {profileName:current.name,fundSide:Boolean(current.fund),from,targets};
}
// ---- Cân bằng quỹ dự trữ, hai chiều:
// • toParent: tài khoản cha bên chủ quỹ đang âm mà tiểu khoản bên quỹ dự trữ đang dương thì chuyển nội bộ từ quỹ dự trữ về cho tài khoản cha (đích = mức đệm bên cha).
// • toSub: tiểu khoản bên quỹ dự trữ đang âm mà tài khoản cha đang dương thì chuyển nội bộ từ tài khoản cha sang tiểu khoản (đích = mức mong muốn bên quỹ dự trữ, mặc định 0).
// Đích không phải 0 mà một mức đệm: nửa tháng chi của tài khoản cha (chi trực tiếp + trả thẻ tín dụng, bình quân 3 tháng gần nhất), làm tròn lên 1 triệu.
// Một tháng chi thường vượt cả số dư quỹ dự trữ và rút cạn nó, nửa tháng thì đủ dùng mà quỹ vẫn giữ phần còn lại.
const BALANCE_BUFFER_MONTHS=3,BALANCE_BUFFER_SHARE=0.5,BALANCE_BUFFER_STEP=1_000_000;
async function monthlyOutflow(accountId,cardIds){
  const window=monthWindow(shiftMonth(todayLocal().slice(0,7),-1),BALANCE_BUFFER_MONTHS);
  let total=0;
  for(const item of await getTransactions(window.start,window.end,accountId)){
    if(isDebtMovement(item)||String(item.sourceId)!==String(accountId))continue;
    if(item.type==='withdrawal'||(item.type==='transfer'&&cardIds.has(String(item.destinationId))))total+=Number(item.amount)||0;
  }
  return total/BALANCE_BUFFER_MONTHS;
}
async function fundBalancePlan(session){
  const current=profiles.find(item=>item.id===profileKey()),owner=current?.fund?fundPartners(current,session)[0]:null;
  if(!owner)return {enabled:false,items:[]};
  const [mine,theirs]=await Promise.all([getAccounts('asset'),inProfile(owner.id,()=>getAccounts('asset'))]);
  const byId=new Map(theirs.map(item=>[String(item.id),item])),cardIds=new Set(theirs.filter(item=>item.group==='card').map(item=>String(item.id))),items=[];
  for(const sub of mine.filter(item=>item.subOf&&!item.fund&&item.active)){
    const parent=byId.get(String(sub.subOf));if(!parent||!parent.active)continue;
    const average=await inProfile(owner.id,()=>monthlyOutflow(parent.id,cardIds));
    items.push({subId:sub.id,subName:sub.name,subBalance:sub.balance,parentId:parent.id,parentName:parent.name,parentBalance:parent.balance,direction:balanceDirection(parent.balance,sub.balance),suggestedSubTarget:0,monthlyOutflow:Math.round(average),suggestedTarget:Math.max(BALANCE_BUFFER_STEP,Math.ceil(average*BALANCE_BUFFER_SHARE/BALANCE_BUFFER_STEP)*BALANCE_BUFFER_STEP)});
  }
  return {enabled:true,ownerId:owner.id,ownerName:owner.name,months:BALANCE_BUFFER_MONTHS,items};
}
// Chiều chuyển suy ra từ số dư thật: bên nào âm thì nhận tiền từ bên dương; cả hai cùng dương hoặc cùng âm thì không chuyển.
// Không chuyển quá số dư của bên cho (bên cho không bị kéo xuống âm). target = số dư mong muốn của bên nhận (toParent: tài khoản cha, toSub: tiểu khoản).
const balanceDirection=(parentBalance,subBalance)=>parentBalance<0&&subBalance>0?'toParent':subBalance<0&&parentBalance>0?'toSub':null;
const balanceAmount=(item,target)=>item.direction==='toParent'?Math.max(0,Math.min(Math.floor(item.subBalance),Math.floor(target-item.parentBalance))):item.direction==='toSub'?Math.max(0,Math.min(Math.floor(item.parentBalance),Math.ceil(target-item.subBalance))):0;
async function postFundBalance(session,input){
  const plan=await fundBalancePlan(session);
  if(!plan.enabled)throw badRequest('Chỉ hồ sơ quỹ mới cân bằng được với hồ sơ chủ quỹ.');
  const requested=Array.isArray(input.items)?input.items:[];
  if(!requested.length)throw badRequest('Chưa chọn tiểu khoản nào để cân bằng.');
  const fundId=profileKey(),byId=new Map(plan.items.map(item=>[String(item.subId),item])),date=validDate(input.date)?input.date:todayLocal(),results=[];
  for(const entry of requested){
    const item=byId.get(String(entry.subId));if(!item)throw badRequest('Tiểu khoản không hợp lệ.');
    const target=Number(entry.target);if(!Number.isFinite(target)||target<0||target>1e13)throw badRequest(`Mức cân bằng của ${item.parentName} không hợp lệ.`);
    const amount=balanceAmount(item,target);
    if(amount<=0){results.push({subName:item.subName,parentName:item.parentName,amount:0});continue}
    if(item.direction==='toParent')await postFundTransfer(session,{fromAccountId:item.subId,toProfileId:plan.ownerId,toAccountId:item.parentId,amount,date,description:`Cân bằng ${item.subName} → ${item.parentName}`});
    // Chiều Bích → quỹ dự trữ: chân đi ghi ở hồ sơ chủ quỹ, nên chạy trong hồ sơ đó (cặp chủ quỹ ↔ quỹ dự trữ vẫn là cặp duy nhất được chuyển cho nhau).
    else await inProfile(plan.ownerId,()=>postFundTransfer(session,{fromAccountId:item.parentId,toProfileId:fundId,toAccountId:item.subId,amount,date,description:`Cân bằng ${item.parentName} → ${item.subName}`}));
    results.push({subName:item.subName,parentName:item.parentName,amount,direction:item.direction});
  }
  return {results,total:results.reduce((sum,item)=>sum+item.amount,0)};
}
// Tiểu khoản (subaccount.js): chỉ hồ sơ quỹ có tiểu khoản, tài khoản cha phải nằm ở hồ sơ chủ quỹ và là tài khoản thanh khoản thường.
async function subaccountOptions(session){
  const current=profiles.find(item=>item.id===profileKey()),owner=current?.fund?fundPartners(current,session)[0]:null;
  if(!owner)return {enabled:false,parents:[]};
  const parents=(await inProfile(owner.id,()=>getAccounts('asset'))).filter(item=>item.type==='asset'&&item.group==='cash'&&capitalLib.canMoveFund(item)&&!item.subOf).map(accountOption);
  return {enabled:true,ownerName:owner.name,suffix:contributorOf(current).toLowerCase(),parents};
}
async function subaccountParent(session,parentId){
  const options=await subaccountOptions(session);
  if(!options.enabled)throw badRequest('Chỉ hồ sơ quỹ mới có tiểu khoản của tài khoản chủ quỹ.');
  const parent=options.parents.find(item=>String(item.id)===String(parentId));
  if(!parent)throw badRequest('Tài khoản cha không hợp lệ (phải là tài khoản thanh khoản đang hoạt động của hồ sơ chủ quỹ).');
  return {parent};
}
async function postFundTransfer(session,input){
  const current=profiles.find(item=>item.id===profileKey());if(!current)throw badRequest('Hồ sơ này không chuyển nội bộ với quỹ riêng.');
  const target=fundPartners(current,session).find(item=>item.id===String(input.toProfileId||''));
  if(!target)throw badRequest('Chỉ chuyển giữa quỹ riêng và hồ sơ chủ quỹ.');
  const amount=Math.round(Number(input.amount));if(!Number.isFinite(amount)||amount<=0||amount>1e13)throw badRequest('Số tiền không hợp lệ.');
  if(!validDate(input.date))throw badRequest('Ngày không hợp lệ.');
  const fromId=String(input.fromAccountId||''),toId=String(input.toAccountId||'');if(!/^\d+$/.test(fromId)||!/^\d+$/.test(toId))throw badRequest('Chọn tài khoản chuyển và tài khoản nhận.');
  const [fromRaw,toRaw]=await Promise.all([firefly(`/accounts/${fromId}`),inProfile(target.id,()=>firefly(`/accounts/${toId}`))]);
  const from=account(fromRaw.data),to=account(toRaw.data);
  if(from.type!=='asset'||!capitalLib.canMoveFund(from))throw badRequest('Không chuyển từ tài khoản này được (vàng, ngoại tệ, thẻ tín dụng hoặc tài khoản đã tắt).');
  if(to.type!=='asset'||!capitalLib.canMoveFund(to))throw badRequest('Không chuyển vào tài khoản này được (vàng, ngoại tệ, thẻ tín dụng hoặc tài khoản đã tắt).');
  const pair=crypto.randomUUID(),note=String(input.description||'').trim().slice(0,200);
  const legText=profile=>profile.fund?(note||`Chuyển nội bộ ${current.fund?'sang':'từ'} ${contributorOf(current.fund?target:current)}`):FUND_NEUTRAL;
  const body=(leg,profile,fields)=>JSON.stringify({apply_rules:false,fire_webhooks:false,error_if_duplicate_hash:false,transactions:[{date:input.date,amount:String(amount),description:legText(profile),category_name:FUND_CATEGORY,tags:['homewallet-fund'],external_id:capitalLib.externalId(pair,leg,'fund'),notes:capitalLib.marker({pair,leg,kind:'fund',from:current.id,to:target.id}),...fields}]});
  const out=await firefly('/transactions',{method:'POST',body:body('out',current,{type:'withdrawal',source_id:from.id,destination_name:FUND_NEUTRAL})});
  let received;
  try{received=await inProfile(target.id,()=>firefly('/transactions',{method:'POST',body:body('in',target,{type:'deposit',source_name:FUND_NEUTRAL,destination_id:to.id})}))}
  catch(error){await firefly(`/transactions/${out.data.id}`,{method:'DELETE'}).catch(()=>{});clearProfileCaches(current.id);throw error}
  clearProfileCaches(current.id);clearProfileCaches(target.id);
  return {pair,amount,from:{profile:current.name,account:from.name,id:out.data.id},to:{profile:target.name,account:to.name,id:received.data.id}};
}
// Đọc giao dịch trước khi sửa/xóa: nếu là một chân Góp vốn thì chân kia ở hồ sơ khác phải đi cùng.
async function capitalLeg(id){
  const data=(await firefly(`/transactions/${id}`)).data,journal=data?.attributes?.transactions?.[0]||{};
  const parsed=capitalLib.parseExternalId(journal.external_id),info=capitalLib.parseMarker(journal.notes);
  return parsed&&info?{parsed,info,partnerExternalId:capitalLib.partnerExternalId(journal.external_id)}:null;
}
async function deleteCapitalPartner(leg){
  const partnerProfileId=leg.parsed.leg==='out'?leg.info.to:leg.info.from;
  return inProfile(partnerProfileId,async()=>{
    const found=await firefly(`/search/transactions?query=${encodeURIComponent(`external_id_is:"${leg.partnerExternalId}"`)}&limit=5`);
    const group=(found.data||[]).find(item=>(item.attributes?.transactions||[]).some(entry=>entry.external_id===leg.partnerExternalId));
    if(group)await firefly(`/transactions/${group.id}`,{method:'DELETE'});
    clearProfileCaches(partnerProfileId);return Boolean(group);
  });
}
// ---- Vay nội bộ giữa các hồ sơ cùng nhóm mà user đang đăng nhập được phép xem (nhập 1 lần, ghi 2 chân đồng bộ; tự tạo tài khoản nợ ở 2 bên).
const validDateTime=value=>/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)?)?$/.test(String(value||''));
function internalLoanPartners(current,session){
  if(!current)return [];
  const ownIds=new Set(visibleProfiles(session).map(item=>item.id));
  const connected=new Map();
  for(const group of visibleGroups(session)){
    if(!group.members.some(member=>member.id===current.id))continue;
    for(const member of group.members){
      if(member.id===current.id)continue;
      // Quỹ dự trữ (fund:true) chỉ hiện với chính người sở hữu quỹ (ownIds), không bao giờ lộ sang thành viên khác.
      if(member.fund&&!ownIds.has(member.id))continue;
      connected.set(member.id,member);
    }
  }
  return [...connected.values()];
}
function findInternalDebtAccount(liabilities,partnerProfile){
  const byMarker=liabilities.find(item=>item.counterpartyProfileId===partnerProfile.id);
  if(byMarker)return byMarker;
  const names=new Set([contributorOf(partnerProfile),partnerProfile.name].map(invest.norm).filter(Boolean));
  return liabilities.find(item=>!item.counterpartyProfileId&&names.has(invest.norm(item.name)))||null;
}
async function internalLoanOptions(session){
  if(groupMembers())return {profileId:null,profileName:'',profileLabel:'',partners:[]};
  const current=profiles.find(item=>item.id===profileKey());
  if(!current)return {profileId:null,profileName:'',profileLabel:'',partners:[]};
  const partnersList=internalLoanPartners(current,session);
  if(!partnersList.length)return {profileId:current.id,profileName:current.name,profileLabel:contributorOf(current),partners:[]};
  const myDebts=await getAccounts('liabilities');
  const partners=await Promise.all(partnersList.map(async partner=>{
    const accounts=(await inProfile(partner.id,()=>getAccounts('asset'))).filter(internalLoanLib.canLoanAsset).map(accountOption);
    const existing=findInternalDebtAccount(myDebts,partner);
    return {
      profileId:partner.id,
      profileName:partner.name,
      label:contributorOf(partner),
      common:Boolean(partner.common),
      fund:Boolean(partner.fund),
      existingDebtId:existing?String(existing.id):null,
      existingDebtName:existing?existing.name:null,
      existingDebtBalance:existing?Number(existing.balance)||0:0,
      accounts
    };
  }));
  return {profileId:current.id,profileName:current.name,profileLabel:contributorOf(current),partners};
}
async function ensureInternalLoanDebtAccount(targetProfile,counterpartyProfile,direction){
  return inProfile(targetProfile.id,async()=>{
    const all=(await allPages('/accounts?type=liabilities')).map(account);
    const existing=findInternalDebtAccount(all,counterpartyProfile);
    if(existing){
      if(!existing.counterpartyProfileId||!existing.active){
        const notes=internalLoanLib.appendAccountMarker(existing.notes,counterpartyProfile.id);
        await firefly(`/accounts/${existing.id}`,{method:'PUT',body:JSON.stringify({name:existing.name,type:'liability',liability_type:'debt',liability_direction:existing.liabilityDirection||direction,currency_code:'VND',active:true,include_net_worth:true,notes})});
      }
      return {id:String(existing.id),name:existing.name,created:false};
    }
    const name=contributorOf(counterpartyProfile);
    const created=await firefly('/accounts',{method:'POST',body:JSON.stringify({name,type:'liability',liability_type:'debt',liability_direction:direction,interest:'0',interest_period:'monthly',currency_code:'VND',active:true,include_net_worth:true,notes:internalLoanLib.accountMarker(counterpartyProfile.id)})});
    return {id:String(created.data.id),name,created:true};
  });
}
async function postInternalLoan(session,input){
  if(groupMembers())throw badRequest('Hãy chọn một hồ sơ cụ thể để ghi khoản vay nội bộ.');
  const current=profiles.find(item=>item.id===profileKey());if(!current)throw badRequest('Chưa chọn hồ sơ.');
  const uiType=String(input.uiType||'');
  if(!internalLoanLib.ACTIONS[uiType])throw badRequest('Loại giao dịch vay nội bộ không hợp lệ.');
  const partner=internalLoanPartners(current,session).find(item=>item.id===String(input.partnerProfileId||''));
  if(!partner)throw badRequest('Đối tượng vay nội bộ không thuộc cùng nhóm hoặc bạn không có quyền xem hồ sơ này.');
  const amount=Math.round(Number(input.amount)*100)/100;
  if(!Number.isFinite(amount)||amount<=0||amount>1e13)throw badRequest('Số tiền vay nội bộ không hợp lệ.');
  if(!validDateTime(input.date))throw badRequest('Ngày giao dịch không hợp lệ.');
  const localAccountId=String(input.localAccountId||''),partnerAccountId=String(input.partnerAccountId||'');
  if(!/^\d+$/.test(localAccountId)||!/^\d+$/.test(partnerAccountId))throw badRequest('Vui lòng chọn đủ tài khoản ở cả hai hồ sơ.');
  const [localRaw,partnerRaw]=await Promise.all([firefly(`/accounts/${localAccountId}`),inProfile(partner.id,()=>firefly(`/accounts/${partnerAccountId}`))]);
  const localAccount=account(localRaw.data),partnerAccount=account(partnerRaw.data);
  if(!internalLoanLib.canLoanAsset(localAccount))throw badRequest('Tài khoản ở hồ sơ hiện tại không dùng cho vay/trả nợ được.');
  if(!internalLoanLib.canLoanAsset(partnerAccount))throw badRequest(`Tài khoản bên ${contributorOf(partner)} không dùng cho vay/trả nợ được.`);
  const spec=internalLoanLib.ACTIONS[uiType];
  const [localDebt,partnerDebt]=await Promise.all([
    ensureInternalLoanDebtAccount(current,partner,spec.direction),
    ensureInternalLoanDebtAccount(partner,current,spec.mirrorDirection)
  ]);
  const pair=crypto.randomUUID();
  const origin=SOURCE_ORIGINS.includes(input.origin)?input.origin:'manual';
  const {local,partner:partnerTxn}=internalLoanLib.buildLegs({
    pair,uiType,amount,date:input.date,description:input.description,notes:input.notes,
    currentProfile:{id:current.id,name:current.name,label:contributorOf(current)},
    partnerProfile:{id:partner.id,name:partner.name,label:contributorOf(partner)},
    localAccount,partnerAccount,localDebt,partnerDebt,origin
  });
  const leg1=await firefly('/transactions',{method:'POST',body:JSON.stringify({apply_rules:false,fire_webhooks:false,error_if_duplicate_hash:false,transactions:[local]})});
  let leg2;
  try{
    leg2=await inProfile(partner.id,()=>firefly('/transactions',{method:'POST',body:JSON.stringify({apply_rules:false,fire_webhooks:false,error_if_duplicate_hash:false,transactions:[partnerTxn]})}));
  }catch(error){
    await firefly(`/transactions/${leg1.data.id}`,{method:'DELETE'}).catch(()=>{});
    clearProfileCaches(current.id);clearProfileCaches(partner.id);
    throw error;
  }
  clearProfileCaches(current.id);clearProfileCaches(partner.id);
  scheduleSponsorTopUp();
  return {
    pair,uiType,amount,
    from:{profile:current.name,label:contributorOf(current),account:localAccount.name,debtId:localDebt.id,debtName:localDebt.name,id:String(leg1.data.id)},
    to:{profile:partner.name,label:contributorOf(partner),account:partnerAccount.name,debtId:partnerDebt.id,debtName:partnerDebt.name,id:String(leg2.data.id)}
  };
}
async function internalLoanLeg(id){
  const data=(await firefly(`/transactions/${id}`)).data,journal=data?.attributes?.transactions?.[0]||{};
  const parsed=internalLoanLib.parseExternalId(journal.external_id),info=internalLoanLib.parseTxnMarker(journal.notes);
  return parsed&&info?{parsed,info,partnerExternalId:internalLoanLib.partnerExternalId(journal.external_id)}:null;
}
async function deleteInternalLoanPartner(leg){
  const partnerProfileId=leg.info.partner;
  return inProfile(partnerProfileId,async()=>{
    const found=await firefly(`/search/transactions?query=${encodeURIComponent(`external_id_is:"${leg.partnerExternalId}"`)}&limit=5`);
    const group=(found.data||[]).find(item=>(item.attributes?.transactions||[]).some(entry=>entry.external_id===leg.partnerExternalId));
    if(group)await firefly(`/transactions/${group.id}`,{method:'DELETE'});
    clearProfileCaches(partnerProfileId);return Boolean(group);
  });
}
async function getInternalLoanDetail(session,id){
  if(groupMembers())throw badRequest('Chỉ xem chi tiết vay nội bộ trên một hồ sơ cụ thể.');
  const leg=await internalLoanLeg(id);
  if(!leg)return {isInternalLoan:false};
  const current=profiles.find(item=>item.id===profileKey());
  const partner=internalLoanPartners(current,session).find(item=>item.id===leg.info.partner);
  let partnerAccountId='';
  if(partner){
    partnerAccountId=await inProfile(partner.id,async()=>{
      const found=await firefly(`/search/transactions?query=${encodeURIComponent(`external_id_is:"${leg.partnerExternalId}"`)}&limit=5`);
      const group=(found.data||[]).find(item=>(item.attributes?.transactions||[]).some(entry=>entry.external_id===leg.partnerExternalId));
      const entry=(group?.attributes?.transactions||[]).find(item=>item.external_id===leg.partnerExternalId);
      if(!entry)return '';
      return String(entry.type==='withdrawal'?entry.source_id:entry.destination_id||'');
    }).catch(()=>'');
  }
  return {isInternalLoan:true,partnerProfileId:leg.info.partner,partnerAccountId,action:leg.info.action||''};
}
async function updateInternalLoan(session,id,input){
  if(groupMembers())throw badRequest('Hãy chọn một hồ sơ cụ thể để sửa khoản vay nội bộ.');
  const capLeg=await capitalLeg(id);
  if(capLeg)throw Object.assign(new Error('Không thể chuyển khoản Góp vốn / Chuyển nội bộ sang vay nội bộ. Hãy xóa rồi ghi lại.'),{status:409});
  const existingLeg=await internalLoanLeg(id);
  const created=await postInternalLoan(session,input);
  await firefly(`/transactions/${id}`,{method:'DELETE'});
  if(existingLeg)await deleteInternalLoanPartner(existingLeg).catch(error=>console.error(`Không xóa được chân cũ của khoản vay nội bộ: ${error.message}`));
  clearProfileCaches(profileKey());
  if(existingLeg?.info?.partner&&existingLeg.info.partner!==String(input.partnerProfileId||''))clearProfileCaches(existingLeg.info.partner);
  return {...created,replacedId:String(id),upgradedFromLegacy:!existingLeg};
}
// Danh sách hạng mục của hồ sơ đang chọn (có cache 5 phút theo hồ sơ).
async function categoryList(){
  const cacheKey=profileKey(),categoryCache=categoryCaches.get(cacheKey);if(categoryCache&&categoryCache.expires>Date.now())return withCategoryFlags(categoryCache.data);
  // Cùng khoảng 12 tháng với dashboard nên thường dùng lại được giao dịch đã cache.
  const window=monthWindow(todayLocal().slice(0,7),12);
  const [categoryItems,transactions,longTermTypes]=await Promise.all([
    allPages('/categories'),
    getTransactions(window.start,window.end),
    categoryTypes()
  ]);
  const usage={expense:new Map(),income:new Map()};
  for(const item of transactions){if(isDebtMovement(item))continue;const type=item.type==='withdrawal'?'expense':item.type==='deposit'?'income':null,name=item.category;if(type&&name)usage[type].set(name,(usage[type].get(name)||0)+1)}
  // Hạng mục chưa từng có giao dịch (hồ sơ gia đình mới dọn) không biết là thu hay chi: theo danh sách chung trong health-config.json, còn lại coi là chi.
  const typeDefaults=healthConfig.categoryTypeDefaults||{},namesOf=list=>new Set((list||[]).map(invest.norm)),incomeNames=namesOf(typeDefaults.income),bothNames=namesOf(typeDefaults.both);
  const unknownTypes=name=>incomeNames.has(invest.norm(name))?['income']:bothNames.has(invest.norm(name))?['expense','income']:['expense'];
  const data=categoryItems.map(item=>{
    const attributes=item.attributes||{},known=longTermTypes.get(String(item.id))||[],hasExpense=known.includes('expense')||usage.expense.has(attributes.name),hasIncome=known.includes('income')||usage.income.has(attributes.name);
    return {
      id:item.id,
      name:attributes.name||'',
      notes:attributes.notes||null,
      types:hasExpense||hasIncome?[...(hasExpense?['expense']:[]),...(hasIncome?['income']:[])]:unknownTypes(attributes.name),
      capital:isCapitalCategory(attributes.name),
      debt:isDebtCategory(attributes.name),
      usage:{expense:usage.expense.get(attributes.name)||0,income:usage.income.get(attributes.name)||0}
    };
  }).filter(item=>item.name);
  // Hạng mục thu chung (ví dụ "Được cho/tặng") luôn có để chọn dù hồ sơ này chưa tạo: Firefly tự tạo hạng mục theo tên khi lưu giao dịch đầu tiên.
  const present=new Set(data.map(item=>invest.norm(item.name)));
  for(const name of typeDefaults.income||[])if(!present.has(invest.norm(name))&&!isDebtCategory(name)){present.add(invest.norm(name));data.push({id:null,name,notes:null,types:['income'],capital:isCapitalCategory(name),debt:false,usage:{expense:0,income:0}})}
  // Hạng mục cha chi trong taxonomy cũng luôn có để chọn (vd. "Từ thiện", "Đồ công nghệ" ở hồ sơ chưa dùng lần nào); trừ hạng mục vay/nợ (có tab riêng) và hạng mục thu.
  const debtNames=new Set((healthConfig.debtCategories||[]).map(invest.norm));
  for(const parent of categoryTaxonomy.categories||[]){const name=parent.name;if(!present.has(invest.norm(name))&&!debtNames.has(invest.norm(name))&&!incomeNames.has(invest.norm(name))){present.add(invest.norm(name));data.push({id:null,name,notes:null,types:['expense'],capital:false,debt:false,usage:{expense:0,income:0}})}}
  categoryCaches.set(cacheKey,{data,expires:Date.now()+5*60*1000});
  return withCategoryFlags(data);
}
// Cờ cho ô chọn hạng mục (form ghi chép, cố vấn, MCP): valid = hạng mục cha hợp lệ để ghi mới; parent = hạng mục cha đúng của một tên hạng mục con / tên cũ
// (để cộng dồn số lần dùng và tự chọn lại khi sửa giao dịch cũ); example = ví dụ ngắn từ category-rules.json. Tên cũ không hợp lệ vẫn trả về để lọc lịch sử.
function withCategoryFlags(list){
  const rules=categoryRules();
  return list.map(item=>{const parent=rules.parentOfChild(item.name)||rules.aliasOf(item.name);return {...item,valid:rules.isValid(item.name),...(parent?{parent}:{}),...(rules.example(item.name)?{example:rules.example(item.name)}:{})}});
}
// ---- Rà soát hạng mục hằng tháng (chỉ đọc, không bao giờ tự sửa): khoản chi của một tháng (mặc định tháng trước) trái luật category-rules.json —
// hạng mục cha khác gợi ý của luật, hạng mục là tên hạng mục con / tên cũ, hoặc "trả thẻ tín dụng" ghi như chi tiêu. "Giữ nguyên" được nhớ theo hồ sơ + mã bút toán
// (cài đặt category_review_kept) để lần sau không báo lại; "Sửa theo gợi ý" chỉ đổi hạng mục (và hạng mục con) của đúng bút toán đó.
const REVIEW_KEPT_KEY='category_review_kept';
const reviewKept=()=>store.setting(REVIEW_KEPT_KEY)||{};
async function categoryReview(month){
  const rules=categoryRules(),kept=reviewKept(),members=groupMembers(),range={start:`${month}-01`,end:monthEnd(month)};
  const items=[];
  for(const item of await getTransactions(range.start,range.end)){
    if(item.type!=='withdrawal'||isDebtMovement(item))continue;
    const profileId=item.profileId||profileKey();if((kept[profileId]||[]).includes(String(item.journalId)))continue;
    const category=String(item.category||'').trim(),resolved=rules.resolve(category,item.subcategory),rule=rules.suggest(item.description);
    let suggested=null,reason='';
    if(rule?.notExpense&&!(item.tags||[]).includes('wallet-ui:repay')&&invest.norm(category)!==invest.norm(rule.category)){suggested={category:rule.category,subcategory:'',notExpense:true};reason=rule.hint}
    else if(category&&resolved.valid&&resolved.changed){suggested={category:resolved.category,subcategory:resolved.subcategory};reason=resolved.changed==='child'?`“${category}” là hạng mục con của “${resolved.category}”.`:`“${category}” là tên cũ của “${resolved.category}”.`}
    else if(item.subcategory&&!resolved.valid&&rules.parentOfChild(item.subcategory)&&invest.norm(rules.parentOfChild(item.subcategory))!==invest.norm(category)){const parent=rules.parentOfChild(item.subcategory);suggested={category:parent,subcategory:item.subcategory};reason=`Hạng mục con “${item.subcategory}” nay thuộc “${parent}”.`}
    else if(rule&&!rule.notExpense&&!rule.weak&&rules.isValid(rule.category)&&invest.norm(resolved.category)!==invest.norm(rule.category)&&!rules.isSpecial(category)){suggested={category:rule.category,subcategory:rule.subcategory||''};reason=rule.hint||`Khoản giống vậy thường để ở ${rule.category}.`}
    if(!suggested)continue;
    items.push({id:item.id,journalId:String(item.journalId),profileId,profileName:item.profileName||'',date:invest.day(item.date),description:item.description||'',amount:Number(item.amount)||0,category,subcategory:item.subcategory||'',suggested,reason});
  }
  items.sort((a,b)=>b.date.localeCompare(a.date)||b.amount-a.amount);
  return {month,group:Boolean(members),items:items.slice(0,100),count:items.length};
}
// Hồ sơ người dùng được sửa/ghi nhớ trong rà soát: chủ (quản trị) mọi hồ sơ trong phạm vi đang xem, người khác chỉ hồ sơ của chính họ.
function reviewTarget(session,profileId){
  const members=groupMembers(),inScope=members?members.some(member=>member.id===profileId):profileId===profileKey();
  if(!inScope)throw notFound('Không tìm thấy hồ sơ của giao dịch này trong phạm vi đang xem.');
  if(!session.owner&&!visibleProfiles(session).some(profile=>profile.id===profileId))throw Object.assign(new Error('Chỉ sửa được giao dịch ở hồ sơ của chính bạn.'),{status:403});
  return profiles.find(profile=>profile.id===profileId);
}
// Gợi ý hạng mục cho một diễn giải: luật dùng chung trước, rồi lịch sử 12 tháng (diễn giải giống hệt, rồi gần giống) của hồ sơ/nhóm đang xem.
async function categorySuggestion(description,type='expense'){
  const rules=categoryRules(),text=rules.plain(description);if(!text)return null;
  const byRule=type==='expense'?rules.suggest(description):null;
  if(byRule)return {...byRule,source:'rule',example:rules.example(byRule.category)||byRule.example};
  const window=monthWindow(todayLocal().slice(0,7),12),kind=type==='income'?'deposit':'withdrawal';
  const history=(await getTransactions(window.start,window.end)).filter(item=>item.type===kind&&item.category&&!isDebtMovement(item));
  const words=value=>new Set(rules.plain(value).split(' ').filter(word=>word.length>1));
  const target=words(description),counts=new Map();
  for(const item of history){
    const resolved=rules.resolve(item.category,item.subcategory);if(!resolved.valid)continue;
    const other=words(item.description),exact=rules.plain(item.description)===text;
    let score=exact?10:0;if(!exact&&target.size){let shared=0;for(const word of target)if(other.has(word))shared++;const jaccard=shared/(target.size+other.size-shared);if(jaccard>=0.5)score=jaccard}
    if(!score)continue;
    const key=`${resolved.category}\u0000${resolved.subcategory}`,row=counts.get(key)||{category:resolved.category,subcategory:resolved.subcategory,score:0,count:0,sample:item.description};row.score+=score;row.count++;counts.set(key,row);
  }
  const best=[...counts.values()].sort((a,b)=>b.score-a.score)[0];
  return best?{category:best.category,subcategory:best.subcategory,source:'history',count:best.count,sample:String(best.sample||'').slice(0,80),hint:'',example:rules.example(best.category)}:null;
}
// Hồ sơ tổng hợp: gộp hạng mục của các thành viên theo tên (loại thu/chi hợp nhất, số lần dùng cộng dồn).
async function groupCategoryList(){
  const merged=new Map();
  for(const list of await eachMember(()=>categoryList()))for(const item of list){
    const key=invest.norm(item.name),row=merged.get(key);
    if(!row){merged.set(key,{...item,types:[...item.types],usage:{...item.usage}});continue}
    row.types=[...new Set([...row.types,...item.types])];row.capital=row.capital||item.capital;row.debt=row.debt||item.debt;
    row.usage={expense:row.usage.expense+item.usage.expense,income:row.usage.income+item.usage.income};
  }
  return [...merged.values()].sort((a,b)=>a.name.localeCompare(b.name,'vi'));
}
// ---- Sổ hiếu hỉ (gifts.js: mọi dịp hiếu hỉ — cưới, tang, thôi nôi, đầy tháng...): sổ thuộc NHÓM gia đình (không chứa hồ sơ quỹ riêng). Ai xem được nhóm đó (chủ, Giang...) thì xem và sửa được sổ;
// người không thấy nhóm thì không có sổ. Đang xem hồ sơ thường: sổ của nhóm chứa hồ sơ đó; đang xem nhóm có quỹ riêng ("Tất cả"): nhóm gia đình nằm trong nó.
function giftBook(session){
  const current=profileKey(),members=groupMembers(),visible=visibleGroups(session).filter(group=>!group.members.some(member=>member.fund));
  if(members){
    const own=visible.find(group=>group.id===current);if(own)return own;
    const inside=new Set(members.map(member=>member.id));
    return visible.filter(group=>group.members.every(member=>inside.has(member.id))).sort((a,b)=>b.members.length-a.members.length)[0]||null;
  }
  return visible.filter(group=>group.members.some(member=>member.id===current)).sort((a,b)=>b.members.length-a.members.length)[0]||null;
}
const GIFT_IGNORED_KEY='gift_ignored',giftIgnored=bookId=>(store.setting(GIFT_IGNORED_KEY)||{})[bookId]||[];
function requireGiftBook(session){const book=giftBook(session);if(!book)throw notFound('Sổ hiếu hỉ dùng chung cho nhóm gia đình (vd. Cả nhà): hồ sơ này chưa thuộc nhóm nào bạn xem được.');return book}
// Khoản chi của mọi thành viên nhóm (đọc lại số tiền/ngày của khoản đã liên kết, tìm khoản để ghép).
const giftTransactions=async book=>(await inGroup(book,()=>getTransactions('2000-01-01',todayLocal()))).filter(item=>item.type==='withdrawal');
async function giftBookData(book){
  const [transactions,gold]=await Promise.all([giftTransactions(book),getGoldPrice().catch(()=>null)]);
  const view=giftsLib.bookView({people:store.giftPeople(book.id),events:store.giftEvents(book.id),received:store.giftReceived(book.id),links:store.giftLinks(book.id),manual:store.giftManual(book.id),transactions,today:todayLocal(),
    gold:gold?.price?{price:gold.price,history:store.priceHistory('gold','SJC')}:null,inflationSteps:inflationSteps()});
  return {view,transactions};
}
// Ngày của dịp: "YYYY-MM-DD", "YYYY-MM", "MM/YYYY", "DD/MM/YYYY" → "YYYY-MM-DD" hoặc "YYYY-MM" (chỉ nhớ tháng).
function giftEventDate(value){
  const text=String(value||'').trim();if(!text)return null;
  let match=text.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);if(match)return match[3]?`${match[1]}-${match[2]}-${match[3]}`:`${match[1]}-${match[2]}`;
  match=text.match(/^(?:(\d{1,2})\/)?(\d{1,2})\/(\d{4})$/);if(match)return match[1]?`${match[3]}-${match[2].padStart(2,'0')}-${match[1].padStart(2,'0')}`:`${match[3]}-${match[2].padStart(2,'0')}`;
  throw badRequest('Ngày của dịp phải dạng tháng/năm (vd. 12/2019) hoặc ngày/tháng/năm.');
}
function giftPersonInput(input,existing={}){
  const name=String(input.name??existing.name??'').replace(/\s+/g,' ').trim().slice(0,120);if(!name)throw badRequest('Tên không được để trống.');
  const aliases=(Array.isArray(input.aliases)?input.aliases:String(input.aliases??'').split(/[;|]/)).map(item=>String(item).trim().slice(0,80)).filter(Boolean).slice(0,10);
  const side=['noi','ngoai','chong','vo','chung'].includes(input.side)?input.side:(input.side===undefined?existing.side:'');
  return {name,groupLabel:String(input.group??existing.groupLabel??'').replace(/\s+/g,' ').trim().slice(0,80),org:String(input.org??existing.org??'').trim().slice(0,80),side,
    plusOne:Number(existing.plusOne)||0,household:Boolean(existing.household),aliases:input.aliases===undefined?existing.aliases||[]:aliases,note:String(input.note??existing.note??'').trim().slice(0,300)};
}
const giftMoney=(value,label)=>{const number=Number(value??0);if(!Number.isFinite(number)||number<0||number>1e11)throw badRequest(`${label} không hợp lệ.`);return number};
// Khoản mình đã đi ghi tay (không có trong sổ thu chi): ngày tùy chọn, nhớ tới đâu ghi tới đó (năm, tháng/năm, ngày/tháng/năm); known=false: không nhớ số.
function giftManualInput(input){
  const text=String(input.date??'').trim();let date=null;
  if(/^\d{4}$/.test(text))date=text;else if(text){try{date=giftEventDate(text)}catch{throw badRequest('Ngày mình đi ghi dạng năm (2019), tháng/năm (12/2019) hoặc ngày/tháng/năm; không nhớ thì để trống.')}}
  if(date&&(date.slice(0,4)<'1950'||date>todayLocal()))throw badRequest('Ngày mình đi không hợp lệ (không được sau hôm nay).');
  const known=input.known!==false,cash=known?Math.round(giftMoney(input.cash,'Tiền')):0,gold=known?Math.round(giftMoney(input.gold,'Số chỉ vàng')*100)/100:0;
  if(known&&!(cash>0||gold>0))throw badRequest('Nhập số tiền hoặc số chỉ vàng đã đi, hoặc chọn “Không nhớ số”.');
  const reason=giftsLib.MANUAL_REASONS[input.reason]?input.reason:'khac';
  return {date,cash,gold,known,reason,note:String(input.note??'').replace(/\s+/g,' ').trim().slice(0,200)};
}
async function handleApi(req, res, url) {
  const session=requestContext.getStore().session;
  // Mục tiêu của hồ sơ/nhóm khác (?scope=<id>: popup nhắc hạn hiện ở mọi hồ sơ): chạy lại cả yêu cầu trong ngữ cảnh phạm vi đích TRƯỚC mọi kiểm tra quyền ghi bên dưới,
  // để các kiểm tra đó xét phạm vi đích chứ không phải hồ sơ đang xem (vd. đang xem hồ sơ chỉ-xem của thành viên khác mà bấm Hoàn thành mục tiêu của chính mình).
  // Ghi lên mục tiêu người khác chia sẻ với mình (nằm ở phạm vi người tạo): đi đường riêng với quyền hẹp hơn, không phụ thuộc hồ sơ đang xem.
  const sharedGoalMatch=req.method!=='GET'||/^\/api\/goals\/\d+\/contribute$/.test(url.pathname)?url.pathname.match(/^\/api\/goals\/(\d+)(\/entries|\/contribution|\/contribute|\/share)?(?:\/\d+)?$/):null,sharedGoal=sharedGoalMatch?store.goalById(Number(sharedGoalMatch[1])):null;
  if(sharedGoal&&goalAccess(session,sharedGoal)==='shared')return sharedGoalWrite(req,res,session,sharedGoal,sharedGoalMatch[2]||'');
  const goalScopeId=/^\/api\/goals(\/|$)/.test(url.pathname)?url.searchParams.get('scope'):null;
  if(goalScopeId&&goalScopeId!==profileKey()){
    const target=goalScope(session,goalScopeId);if(!target)throw notFound('Không tìm thấy hồ sơ hoặc nhóm.');
    return target.run(()=>handleApi(req,res,url));
  }
  // Mục dùng chung cả hộ (sửa phân nhóm hạng mục, nhóm/vai trò hồ sơ, quản lý kết nối Firefly) chỉ dành cho chủ; phân nhóm hạng mục thì ai cũng XEM được (chỉ đọc).
  // Bảo hiểm: thành viên xem (danh sách và dự báo) hợp đồng của hồ sơ/nhóm đang xem, và GHI được hợp đồng ở hồ sơ của CHÍNH mình (giống BHXH, memberInsuranceWrite);
  // hồ sơ nhóm, hồ sơ thành viên khác và ?all=1 chỉ dành cho chủ.
  // Health Home Wallet nhập dữ liệu bảo hiểm và BHXH từ đây (MCP get_health_insurance_data): dữ liệu thô của CẢ HỘ, nên chỉ chủ.
  if(req.method==='GET'&&url.pathname==='/api/insurance/health-export'){
    if(!session.owner)throw Object.assign(new Error(OWNER_ONLY),{status:403});
    return json(res,200,{data:{...store.healthExport(),social_config:healthConfig.socialInsurance||null}});
  }
  const insuranceRead=req.method==='GET'&&((url.pathname==='/api/insurance'&&url.searchParams.get('all')!=='1')||/^\/api\/insurance\/contracts\/\d+\/projection$/.test(url.pathname));
  if(!session.owner&&!insuranceRead&&/^\/api\/insurance(\/|$)/.test(url.pathname))memberInsuranceWrite(session,req,url);
  // BHXH: ai cũng ghi được BHXH của hồ sơ của CHÍNH mình (để tạm tính lương hưu cho mục tiêu chung); không ghi được ở hồ sơ người khác hay hồ sơ nhóm.
  if(!session.owner&&req.method!=='GET'&&/^\/api\/social-insurance(\/|$)/.test(url.pathname)&&(groupMembers()||!visibleProfiles(session).some(profile=>profile.id===profileKey())))throw Object.assign(new Error('Chỉ nhập được BHXH ở hồ sơ của chính bạn.'),{status:403});
  if(!session.owner&&((req.method!=='GET'&&/^\/api\/category-groups(\/|$)/.test(url.pathname))||/^\/api\/(profile-groups|profile-roles)(\/|$)/.test(url.pathname)||(req.method==='POST'&&url.pathname==='/api/profiles')||(req.method!=='GET'&&/^\/api\/profiles\/(?!select$)[^/]+$/.test(url.pathname))))throw Object.assign(new Error(OWNER_ONLY),{status:403});
  // Hồ sơ của thành viên khác (xem thêm nhờ nhóm chế độ "members") chỉ để xem; hồ sơ chung gia đình (common: true) cho phép thành viên cùng nhóm ghi sổ.
  if(!session.owner&&!groupMembers()&&req.method!=='GET'&&!/^\/api\/(refresh|profiles\/select)$/.test(url.pathname)&&sharedProfiles(session).some(item=>item.id===profileKey()&&!item.common))throw Object.assign(new Error('Đây là hồ sơ của thành viên khác trong nhóm, chỉ để xem. Hãy chọn hồ sơ của bạn hoặc hồ sơ chung gia đình để ghi chép.'),{status:403});
  // Hồ sơ tổng hợp chỉ để xem: ghi phải làm ở hồ sơ thành viên (làm mới và đổi hồ sơ thì được).
  if(groupMembers()&&req.method!=='GET'&&!/^\/api\/(refresh|profiles\/select|category-groups|profile-groups(\/[^/]+)?|profile-roles\/[^/]+|group-budget(\/(reset|clear))?|settings\/inflation|health\/runway-plan|goals(\/import|\/\d+(\/entries(\/\d+)?|\/contribution|\/contribute|\/share)?)?|category-review\/(keep|apply)|gifts\/(import|links|ignore|given|people(\/\d+(\/merge|\/given(\/\d+)?)?)?|events\/\d+))$/.test(url.pathname))throw Object.assign(new Error('Hồ sơ tổng hợp chỉ để xem. Hãy chọn hồ sơ cụ thể để ghi chép.'),{status:403});
  if(req.method==='GET'&&url.pathname==='/api/category-taxonomy')return json(res,200,{data:categoryTaxonomy});
  // Luật chọn hạng mục dùng chung (gợi ý khi nhập, cố vấn/MCP biết chọn đúng hạng mục) và gợi ý cho một diễn giải.
  if(req.method==='GET'&&url.pathname==='/api/category-rules'){const rules=categoryRules();return json(res,200,{data:{rules:rules.rules().map(({pattern,...rule})=>rule),examples:rules.examples(),parents:rules.parents().filter(name=>!rules.isSpecial(name)&&rules.isValid(name)),special:rules.parents().filter(name=>rules.isSpecial(name)),debt:healthConfig.debtCategories||[],aliases:categoryTaxonomy.aliases||{}}})}
  // ---- Sổ hiếu hỉ ----
  if(url.pathname==='/api/gifts/template'&&req.method==='GET'){const body=Buffer.from(giftsLib.templateCsv(),'utf8');res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':"attachment; filename=\"so-hieu-hi-mau.csv\"",'Content-Length':body.length,'Cache-Control':'no-store'});return res.end(body)}
  if(/^\/api\/gifts(\/|$)/.test(url.pathname)){
    const book=requireGiftBook(session);
    if(req.method==='GET'&&url.pathname==='/api/gifts'){const {view}=await giftBookData(book);return json(res,200,{data:{book:{id:book.id,name:book.name,members:book.members.map(member=>member.name)},canEdit:true,...view,template:giftsLib.TEMPLATE_COLUMNS,aiPrompt:giftsLib.AI_PROMPT}})}
    // Tra cứu theo tên (ô tìm, công cụ MCP) hoặc theo diễn giải đang gõ (thẻ gợi ý ở form ghi chép).
    if(req.method==='GET'&&url.pathname==='/api/gifts/lookup'){
      const {view}=await giftBookData(book),name=String(url.searchParams.get('name')||'').slice(0,80),description=String(url.searchParams.get('description')||'').slice(0,255);
      const people=name?giftsLib.findPeople(view.people,name,String(url.searchParams.get('group')||'').slice(0,80)):description?giftsLib.lookupDescription(view.people,description):[];
      return json(res,200,{data:{book:{id:book.id,name:book.name},events:view.events,gold:view.gold,people:people.slice(0,10),count:people.length}});
    }
    if(req.method==='GET'&&url.pathname==='/api/gifts/match-candidates'){
      const {view,transactions}=await giftBookData(book),linked=new Set([...store.giftLinks(book.id).map(link=>`${link.profileId}:${link.journalId}`),...giftIgnored(book.id)]);
      // Bỏ khoản vay/nợ, góp vốn (vd. "Cho Dì Thảo vay trả đám cưới"): không phải tiền mừng.
      const debtNames=new Set((healthConfig.debtCategories||[]).map(invest.norm));
      const pool=transactions.filter(item=>giftsLib.isGiftTransaction(item)&&!isDebtMovement(item)&&!debtNames.has(invest.norm(item.category))&&!linked.has(`${item.profileId}:${item.journalId}`)).map(item=>({id:item.id,journalId:String(item.journalId),profileId:item.profileId,profileName:item.profileName||'',date:String(item.date).slice(0,10),amount:Number(item.amount)||0,description:item.description||'',category:item.category||'',subcategory:item.subcategory||''}));
      const people=view.people.map(person=>({id:person.id,name:person.name,group:person.group,org:person.org,aliases:person.aliases}));
      const rows=giftsLib.matchCandidates(pool,people).sort((a,b)=>b.date.localeCompare(a.date));
      return json(res,200,{data:{rows,people,ignored:giftIgnored(book.id).length,counts:{sure:rows.filter(row=>row.class==='sure').length,ambiguous:rows.filter(row=>row.class==='ambiguous').length,none:rows.filter(row=>row.class==='none').length}}});
    }
    // Bỏ qua khoản không phải đi mừng (vd. chi phí đám cưới của chính nhà mình): không hiện lại trong danh sách ghép. restore=1 để hiện lại tất cả.
    if(req.method==='POST'&&url.pathname==='/api/gifts/ignore'){
      const input=await readJsonBody(req),all=store.setting(GIFT_IGNORED_KEY)||{};
      if(input.restore){delete all[book.id];store.saveSetting(GIFT_IGNORED_KEY,all);return json(res,200,{data:{ignored:0}})}
      const keys=(Array.isArray(input.items)?input.items:[]).slice(0,300).map(item=>`${item.profileId}:${item.journalId}`).filter(key=>/^[\w-]+:\d+$/.test(key));
      all[book.id]=[...new Set([...(all[book.id]||[]),...keys])].slice(-5000);store.saveSetting(GIFT_IGNORED_KEY,all);
      return json(res,200,{data:{ignored:all[book.id].length}});
    }
    // Liên kết khoản chi Firefly ↔ người trong sổ (người dùng xác nhận từng dòng hoặc cả loạt; không bao giờ tự liên kết). alias: lưu tên trong diễn giải làm tên gọi khác.
    if(req.method==='POST'&&url.pathname==='/api/gifts/links'){
      const input=await readJsonBody(req,200_000),items=Array.isArray(input.items)?input.items.slice(0,300):[];if(!items.length)throw badRequest('Chưa chọn khoản nào.');
      const memberIds=new Set(book.members.map(member=>member.id)),known=new Map((await giftTransactions(book)).map(item=>[`${item.profileId}:${item.journalId}`,item]));
      for(const item of items){
        const person=store.giftPerson(Number(item.personId));if(!person||person.ownerId!==book.id)throw notFound('Không tìm thấy người này trong sổ.');
        const key=`${item.profileId}:${item.journalId}`,txn=known.get(key);if(!memberIds.has(String(item.profileId))||!txn)throw badRequest('Khoản chi không thuộc các hồ sơ của nhóm.');
        store.linkGift({personId:person.id,profileId:item.profileId,journalId:item.journalId,transactionId:txn.id,kind:item.kind==='chi_phi_di'?'chi_phi_di':'mung'});
        const alias=String(item.alias||'').trim().slice(0,80);
        if(alias&&giftsLib.plain(alias)!==giftsLib.plain(person.name)&&!person.aliases.some(existing=>giftsLib.plain(existing)===giftsLib.plain(alias)))store.updateGiftPerson(person.id,{...person,aliases:[...person.aliases,alias].slice(0,10)});
      }
      return json(res,200,{data:{linked:items.length}});
    }
    if(req.method==='DELETE'&&url.pathname==='/api/gifts/links'){
      const person=store.giftPerson(Number(url.searchParams.get('personId')));if(!person||person.ownerId!==book.id)throw notFound('Không tìm thấy người này trong sổ.');
      return json(res,200,{data:{removed:store.unlinkGift({personId:person.id,profileId:url.searchParams.get('profileId'),journalId:url.searchParams.get('journalId')})}});
    }
    // Nhập danh sách theo mẫu: preview chỉ đọc tệp và đối chiếu với sổ; commit mới ghi (nhập lại cùng tệp thì cập nhật, không sinh bản trùng).
    if(req.method==='POST'&&url.pathname==='/api/gifts/import'){
      const input=await readJsonBody(req,3_200_000);let buffer;try{buffer=Buffer.from(String(input.data||''),'base64')}catch{throw badRequest('Không đọc được nội dung tệp.')}
      let parsed;try{parsed=giftsLib.parseGuestSheets(goalImport.readSheets(buffer,String(input.fileName||'').slice(0,120)))}
      catch(error){if(error instanceof goalImport.ImportError)return json(res,error.status,{message:error.message,code:error.code});throw error}
      if(!parsed.people.length)throw badRequest(parsed.sheets.find(sheet=>sheet.skipped)?.reason||'Không có dòng nào đúng mẫu.');
      const existing=new Map(store.giftPeople(book.id).map(person=>[`${person.groupLabel}\u0000${person.name}`,person]));
      const newCount=parsed.people.filter(person=>!existing.has(`${person.group}\u0000${person.name}`)).length;
      const kind=giftsLib.KINDS[input.event?.kind]?input.event.kind:'cuoi',title=String(input.event?.title||giftsLib.KINDS[kind]).trim().slice(0,120)||giftsLib.KINDS[kind],date=giftEventDate(input.event?.date);
      if(input.mode!=='commit')return json(res,200,{data:{...parsed,newPeople:newCount,updatedPeople:parsed.people.length-newCount,event:{title,kind,date}}});
      if(!date)throw badRequest('Nhập tháng/năm của dịp (vd. 12/2019) để tính trượt giá khi gợi ý.');
      const eventId=store.saveGiftEvent(book.id,{kind,title,date});
      for(const person of parsed.people){
        const id=store.upsertGiftPerson(book.id,{name:person.name,groupLabel:person.group,org:person.org||null,note:person.note||null,aliases:[]});
        if(person.aliases.length){const saved=store.giftPerson(id);store.updateGiftPerson(id,{...saved,aliases:[...new Set([...saved.aliases,...person.aliases])].slice(0,10)})}
        if(person.cash>0||person.gold>0)store.upsertGiftReceived(id,eventId,{cash:person.cash,gold:person.gold,attendees:person.attendees,confirmed:true,source:'import',note:null});
      }
      return json(res,200,{data:{saved:parsed.people.length,newPeople:newCount,eventId}});
    }
    if(req.method==='POST'&&url.pathname==='/api/gifts/people'){
      const input=await readJsonBody(req),person=giftPersonInput(input);
      if(store.giftPeople(book.id).some(item=>item.groupLabel===person.groupLabel&&giftsLib.plain(item.name)===giftsLib.plain(person.name)))throw badRequest('Nhóm này đã có người cùng tên. Thêm nơi quen hoặc ký hiệu vào tên để phân biệt.');
      const id=store.upsertGiftPerson(book.id,person);store.updateGiftPerson(id,person);
      return json(res,201,{data:{id}});
    }
    // Khoản mình đã đi ghi tay: một người (thêm/sửa/xóa) hoặc cả loạt người cùng một khoản (vd. đánh dấu nhiều người “đã đáp lễ, không nhớ số”).
    if(req.method==='POST'&&url.pathname==='/api/gifts/given'){
      const input=await readJsonBody(req,100_000),entry=giftManualInput(input),ids=[...new Set((Array.isArray(input.personIds)?input.personIds:[]).map(Number))].slice(0,500);
      if(!ids.length)throw badRequest('Chưa chọn người nào.');
      const people=ids.map(id=>store.giftPerson(id));if(people.some(person=>!person||person.ownerId!==book.id))throw notFound('Không tìm thấy người này trong sổ.');
      for(const person of people)store.saveGiftManual(person.id,entry);
      return json(res,201,{data:{saved:people.length}});
    }
    const manualRoute=url.pathname.match(/^\/api\/gifts\/people\/(\d+)\/given(?:\/(\d+))?$/);
    if(manualRoute&&((req.method==='POST'&&!manualRoute[2])||(['PUT','DELETE'].includes(req.method)&&manualRoute[2]))){
      const person=store.giftPerson(Number(manualRoute[1]));if(!person||person.ownerId!==book.id)throw notFound('Không tìm thấy người này trong sổ.');
      const id=Number(manualRoute[2])||null;
      if(id&&!store.giftManual(book.id).some(item=>item.id===id&&item.personId===person.id))throw notFound('Không tìm thấy khoản ghi tay này.');
      if(req.method==='DELETE')return json(res,200,{data:{deleted:store.deleteGiftManual(person.id,id)}});
      const saved=store.saveGiftManual(person.id,giftManualInput(await readJsonBody(req)),id);
      return json(res,id?200:201,{data:{id:saved}});
    }
    const mergeRoute=url.pathname.match(/^\/api\/gifts\/people\/(\d+)\/merge$/);
    if(mergeRoute&&req.method==='POST'){
      const input=await readJsonBody(req),from=store.giftPerson(Number(mergeRoute[1])),into=store.giftPerson(Number(input.into));
      if(!from||from.ownerId!==book.id||!into||into.ownerId!==book.id)throw notFound('Không tìm thấy người này trong sổ.');
      if(from.id===into.id)throw badRequest('Chọn một người khác để gộp vào.');
      return json(res,200,{data:{into:into.id,...store.mergeGiftPerson(from.id,into.id)}});
    }
    const personRoute=url.pathname.match(/^\/api\/gifts\/people\/(\d+)$/);
    if(personRoute&&['PUT','DELETE'].includes(req.method)){
      const existing=store.giftPerson(Number(personRoute[1]));if(!existing||existing.ownerId!==book.id)throw notFound('Không tìm thấy người này trong sổ.');
      if(req.method==='DELETE')return json(res,200,{data:{deleted:store.deleteGiftPerson(existing.id)}});
      const input=await readJsonBody(req);store.updateGiftPerson(existing.id,giftPersonInput(input,existing));
      // Khoản họ mừng nhà mình ở một dịp: sửa tay (0 cả tiền lẫn vàng = xóa).
      if(input.received){
        const event=store.giftEvents(book.id).find(item=>item.id===Number(input.received.eventId));if(!event)throw badRequest('Không tìm thấy dịp.');
        const cash=giftMoney(input.received.cash,'Tiền mừng'),gold=giftMoney(input.received.gold,'Số chỉ vàng');
        if(cash>0||gold>0)store.upsertGiftReceived(existing.id,event.id,{cash:Math.round(cash),gold:Math.round(gold*100)/100,attendees:input.received.attendees===''||input.received.attendees===undefined||input.received.attendees===null?null:giftMoney(input.received.attendees,'Số người đi'),confirmed:true,source:'manual',note:null});
        else store.deleteGiftReceived(existing.id,event.id);
      }
      return json(res,200,{data:{id:existing.id}});
    }
    const eventRoute=url.pathname.match(/^\/api\/gifts\/events\/(\d+)$/);
    if(eventRoute&&req.method==='PUT'){const input=await readJsonBody(req),title=String(input.title||'').trim().slice(0,120);if(!title)throw badRequest('Tiêu đề dịp không được để trống.');return json(res,200,{data:{updated:store.updateGiftEvent(book.id,Number(eventRoute[1]),{title,date:giftEventDate(input.date)})}})}
    throw notFound('API sổ hiếu hỉ không tồn tại.');
  }
  if(req.method==='GET'&&url.pathname==='/api/category-review'){const month=validMonth(url.searchParams.get('month'))?url.searchParams.get('month'):shiftMonth(todayLocal().slice(0,7),-1);return json(res,200,{data:await categoryReview(month)})}
  if(req.method==='POST'&&['/api/category-review/keep','/api/category-review/apply'].includes(url.pathname)){
    const input=await readJsonBody(req),profileId=String(input.profileId||''),journalId=String(input.journalId||''),transactionId=String(input.transactionId||'');
    if(!/^\d+$/.test(journalId)||!/^\d+$/.test(transactionId))throw badRequest('Thiếu mã giao dịch.');
    const profile=reviewTarget(session,profileId);
    if(url.pathname.endsWith('/keep')){const kept=reviewKept(),list=new Set(kept[profileId]||[]);list.add(journalId);kept[profileId]=[...list].slice(-2000);store.saveSetting(REVIEW_KEPT_KEY,kept);return json(res,200,{data:{kept:true}})}
    const {category,subcategory}=checkedCategory(String(input.category||''),String(input.subcategory||''));
    if(!category)throw badRequest('Thiếu hạng mục.');
    await inProfile(profile.id,async()=>{
      const group=(await firefly(`/transactions/${transactionId}`)).data,journal=(group?.attributes?.transactions||[]).find(item=>String(item.transaction_journal_id)===journalId);
      if(!journal||journal.type!=='withdrawal')throw notFound('Không tìm thấy khoản chi này.');
      const tags=(journal.tags||[]).map(String).filter(tag=>!tag.startsWith(SUBCATEGORY_TAG_PREFIX));if(subcategory)tags.push(`${SUBCATEGORY_TAG_PREFIX}${subcategory}`);
      await firefly(`/transactions/${transactionId}`,{method:'PUT',body:JSON.stringify({apply_rules:false,fire_webhooks:true,transactions:[{transaction_journal_id:journalId,category_name:category,tags}]})});
      clearProfileCaches(profile.id);
    });
    if(groupMembers())clearProfileCaches(profileKey(),false);
    return json(res,200,{data:{category,subcategory}});
  }
  if(req.method==='GET'&&url.pathname==='/api/category-suggest')return json(res,200,{data:await categorySuggestion(String(url.searchParams.get('description')||'').slice(0,255),url.searchParams.get('type')==='income'?'income':'expense')});
  if(req.method==='POST'&&url.pathname==='/api/refresh'){clearProfileCaches();return json(res,200,{data:{refreshed:true}})}
  // Ngân sách chung của nhóm: thiết lập ở Cài đặt (chủ), xem ở Báo cáo. Nhóm chọn bằng ?group=<id>; không có thì dùng nhóm đang xem.
  if(url.pathname==='/api/group-budgets'&&req.method==='GET'){
    const all=url.searchParams.get('all')==='1';if(all&&!session.owner)throw Object.assign(new Error(OWNER_ONLY),{status:403});
    const current=profileKey(),viewing=Boolean(groupMembers()),pool=all?budgetGroupPool(session):budgetGroupPool(session).filter(group=>viewing?group.id===current:group.members.some(member=>member.id===current));
    const rows=pool.filter(group=>all||viewing||store.groupBudgets(group.id).size>0||group.id===current).map(group=>({id:group.id,name:group.name,members:group.members.map(member=>contributorOf(member)),hasBudget:store.groupBudgets(group.id).size>0}));
    return json(res,200,{data:{groups:rows,canEdit:Boolean(session.owner),currentId:viewing?current:''}});
  }
  if(['/api/group-budget','/api/group-budget/reset','/api/group-budget/clear'].includes(url.pathname)){
    const target=budgetTarget(session,url);if(!target)throw badRequest('Chọn một nhóm (ví dụ Cả nhà) để xem hoặc thiết lập ngân sách.');
    if(req.method==='GET'&&url.pathname==='/api/group-budget')return json(res,200,{data:{...await target.run(()=>groupBudgetReport(url.searchParams.get('month'))),canEdit:Boolean(session.owner)}});
    if(!session.owner)throw Object.assign(new Error(OWNER_ONLY),{status:403});
    const groupId=target.id,done=()=>{clearProfileCaches(groupId,false);return json(res,200,{data:{ok:true}})};
    if(req.method==='PUT'&&url.pathname==='/api/group-budget'){
      const input=await readJsonBody(req),scope=String(input.scope||''),amount=Number(input.amount);
      const parsed=budgetLib.parseScope(scope);if(!parsed)throw badRequest('Mục ngân sách không hợp lệ.');
      if(parsed.kind==='annual'&&!budgetLib.plain(parsed.key))throw badRequest('Từ khóa không hợp lệ.');
      if(parsed.kind==='member'&&!target.memberIds.includes(parsed.key))throw badRequest('Thành viên không thuộc nhóm này.');
      if(scope===budgetLib.THRESHOLD&&amount>0&&amount<1_000_000)throw badRequest('Ngưỡng chi lớn tối thiểu là 1 triệu.');
      if(!Number.isFinite(amount)||amount<0||amount>1e11)throw badRequest('Hạn mức không hợp lệ.');
      store.setGroupBudget(groupId,scope,amount);return done();
    }
    if(req.method==='DELETE'&&url.pathname==='/api/group-budget'){store.setGroupBudget(groupId,String(url.searchParams.get('scope')||''),0);return done()}
    if(req.method==='POST'&&url.pathname==='/api/group-budget/clear'){store.replaceGroupBudgets(groupId,[]);return done()}
    if(req.method==='POST'&&url.pathname==='/api/group-budget/reset'){
      const report=await target.run(()=>groupBudgetReport(url.searchParams.get('month'))),kept=[...store.groupBudgets(groupId)].filter(([scope])=>budgetLib.isSetting(scope));
      // Hạng mục đã chọn theo dõi theo năm vẫn giữ chế độ năm (hạn mức đang đặt, chưa có thì theo gợi ý 12 tháng).
      const entries=[[budgetLib.LIVING,report.suggested.living],...Object.entries(report.suggested.categories),[budgetLib.BIG,report.big.suggested],...Object.entries(report.suggested.members),...report.yearly.map(item=>[item.scope,item.limit||item.suggested||1]),...kept];
      if(!(report.suggested.living>0))throw badRequest('Chưa có đủ dữ liệu chi 12 tháng để gợi ý hạn mức.');
      store.replaceGroupBudgets(groupId,entries);return done();
    }
  }
  // Cảnh báo ngân sách cho hồ sơ đang xem: các nhóm chứa nó (hoặc chính nhóm đang xem) đang ở mức chú ý trở lên trong tháng này.
  if(req.method==='GET'&&url.pathname==='/api/budget/alerts'){
    const month=todayLocal().slice(0,7),reports=await Promise.all(budgetGroupsFor(session).map(group=>(groupMembers()?groupBudgetReport(month):inGroup(group,()=>groupBudgetReport(month)))));
    return json(res,200,{data:reports.map(report=>{
      const lines=[report.living,...report.categories,report.big,...report.yearly,...report.members].filter(item=>item.limit>0&&['over','warn','pace'].includes(item.level));
      return {groupId:report.groupId,groupName:report.groupName,month:report.month,level:budgetLib.worst(lines.map(item=>item.level)),living:report.living,lines:lines.map(item=>({name:item.name,level:item.level,limit:item.limit,spent:item.spent,percent:item.percent,projected:item.projected}))};
    }).filter(item=>item.lines.length)});
  }
  // Kiểm tra khi nhập một khoản chi mới: nó làm các ngân sách chung liên quan thay đổi thế nào.
  if(req.method==='GET'&&url.pathname==='/api/budget/check'){
    const amount=Number(url.searchParams.get('amount')),category=String(url.searchParams.get('category')||''),description=String(url.searchParams.get('description')||'').slice(0,255),tags=String(url.searchParams.get('tags')||'').slice(0,255).split(',').map(item=>item.trim()).filter(Boolean),date=String(url.searchParams.get('date')||todayLocal()).slice(0,10);
    if(!(amount>0)||!validDate(date))return json(res,200,{data:[]});
    const month=date.slice(0,7),out=[];
    for(const group of budgetGroupsFor(session)){
      const categoryGroup=groupOfCategoryFor(group.id)(category);
      if(isCapitalCategory(category)||(categoryGroup!==budgetLib.LIVING&&!budgetLib.yearlyAllowed(categoryGroup)))continue;
      const report=await (groupMembers()?groupBudgetReport(month):inGroup(group,()=>groupBudgetReport(month))),context={current:report.current,day:report.day,days:report.days};
      const yearlyLine=report.yearly.find(item=>item.category===parentCategoryOf(category));
      if(categoryGroup!==budgetLib.LIVING&&!yearlyLine)continue;
      const isBig=!yearlyLine&&(Boolean(budgetLib.annualMatcher(report.annualKeywords)({description,category,tags}))||(amount>=report.threshold&&!report.regular.includes(parentCategoryOf(category)))),mine=!groupMembers()&&!isBig&&!yearlyLine?report.members.find(item=>item.id===profileKey()):null;
      const scopes=(yearlyLine?[yearlyLine]:isBig?[report.big]:[report.living,report.categories.find(item=>item.scope===budgetLib.catScope(parentCategoryOf(category))),mine]).filter(item=>item&&item.limit>0);
      if(scopes.length)out.push({groupId:group.id,groupName:group.name,month,items:scopes.map(item=>{const next=budgetLib.after(item,amount,yearlyLine||isBig?{current:false,day:1,days:1}:context);return {name:item.name,limit:item.limit,spentBefore:item.spent,spentAfter:next.spent,percentAfter:next.percent,remainingAfter:next.remaining,levelBefore:item.level,levelAfter:next.level}})});
    }
    return json(res,200,{data:out});
  }
  // Cài đặt › Lạm phát: các mốc dùng chung cho mọi mục tiêu bật "Tính lạm phát". Ai cũng xem được (để hộp thoại mục tiêu tính trước), chỉ chủ sửa.
  if(url.pathname==='/api/settings/inflation'){
    const withUsage=indices=>{const usage=priceIndexUsage();return indices.map(item=>({...item,usedBy:usage.get(item.id)||[]}))};
    if(req.method==='GET')return json(res,200,{data:{steps:inflationSteps(),indices:withUsage(priceIndices()),canEdit:Boolean(session.owner)}});
    if(req.method!=='PUT')throw Object.assign(new Error('Không hỗ trợ.'),{status:405});
    if(!session.owner)throw Object.assign(new Error(OWNER_ONLY),{status:403});
    // Gửi từng phần: steps (mốc lạm phát chung) và/hoặc indices (mức tăng giá riêng); phần không gửi giữ nguyên.
    const input=await readJsonBody(req),steps='steps' in input?goalsLib.cleanInflationSteps(input.steps):inflationSteps(),indices='indices' in input?goalsLib.cleanPriceIndices(input.indices):priceIndices();
    const kept=new Set(indices.map(item=>item.id)),usage=priceIndexUsage(),removed=priceIndices().filter(item=>!kept.has(item.id)&&usage.has(item.id));
    if(removed.length)throw badRequest(`Không xóa được ${removed.map(item=>`“${item.label}” (đang dùng ở mục tiêu ${usage.get(item.id).join(', ')})`).join('; ')}. Đổi các khoản đó sang mức khác trước.`);
    store.saveSetting('inflation',{steps,indices});dropDataCacheEverywhere('upcoming:');
    return json(res,200,{data:{steps,indices:withUsage(indices)}});
  }
  // Bí danh khi gửi dữ liệu ra AI (MCP): nối hồ sơ với người trong bảng chung của comm-radar, hoặc đặt bí danh riêng.
  // Chỉ quản trị: cấu hình này quyết tên của mọi thành viên khi gửi ra ngoài. Không bao giờ trả token về trình duyệt.
  if(url.pathname==='/api/settings/aliases'){
    if(!session.owner)throw Object.assign(new Error(OWNER_ONLY),{status:403});
    if(req.method==='POST'){
      const input=await readJsonBody(req),action=String(input.action||'');
      if(action==='connection')aliasLinks.saveConnection(store,{url:input.url,token:input.token});
      else if(action==='off')aliasLinks.saveConnection(store,{clear:true});
      else if(action==='check'){const {shared}=sharedAliasesNow();shared?.invalidate()}
      else if(action==='link'||action==='own'){
        const id=String(input.profileId||'');
        if(!profiles.some(item=>item.id===id&&!item.fund&&!item.common))throw badRequest('Không tìm thấy hồ sơ thành viên.');
        if(action==='link')aliasLinks.setLink(store,id,input.key);else aliasLinks.setOwn(store,id,input.alias);
      }else if(action==='related-link')aliasLinks.setRelated(store,input.name,input.key);
      else if(action==='related-reject')aliasLinks.rejectRelated(store,input.name,input.key);
      else throw badRequest('Thao tác không hợp lệ.');
    }else if(req.method!=='GET')throw Object.assign(new Error('Không hỗ trợ.'),{status:405});
    return json(res,200,{data:await aliasSettings()});
  }
  // Mục tiêu tài chính: mỗi hồ sơ/nhóm có danh sách riêng. Ở hồ sơ tổng hợp chỉ chủ được ghi (giống ngân sách chung), thành viên chỉ xem.
  const goalRoute=url.pathname.match(/^\/api\/goals(?:\/(options|capacity|due|plan|share-candidates|import|reservations|missing-links)|\/(\d+)(\/entries|\/contribution|\/contribute|\/share)?(?:\/(\d+))?)?$/);
  if(goalRoute){
    // (?scope=<id> đã được chuyển sang phạm vi đích ở đầu handleApi.)
    const [,special,idText,partText,entryIdText]=goalRoute,entriesPart=partText==='/entries'?partText:'',contributionPart=partText==='/contribution',contributePart=partText==='/contribute',sharePart=partText==='/share',scopeId=profileKey(),today=todayLocal(),canEdit=goalsCanEdit(session);
    if(req.method==='GET'&&special==='share-candidates'){if(!canEdit)throw Object.assign(new Error('Hồ sơ này chỉ để xem.'),{status:403});return json(res,200,{data:await shareCandidates(session)})}
    // Phần đang giữ chỗ cho mục tiêu trên các tài khoản của hồ sơ đang ghi (cảnh báo ở form giao dịch). Chỉ đọc SQLite.
    if(req.method==='GET'&&special==='reservations')return json(res,200,{data:goalReservations(session,scopeId)});
    // Ô "Cần xem lại" (trang Ngân sách) của chủ: mục tiêu có tài khoản gắn đã mất, trên mọi hồ sơ/nhóm. Người khác nhận danh sách rỗng.
    if(req.method==='GET'&&special==='missing-links')return json(res,200,{data:{items:session.owner?await missingGoalLinks():[]}});
    if(req.method!=='GET'&&!canEdit)throw Object.assign(new Error(groupMembers()?OWNER_ONLY:'Hồ sơ này chỉ để xem.'),{status:403});
    if(entryIdText&&!entriesPart)throw notFound('Không tìm thấy.');
    if(contributionPart&&req.method!=='PUT')throw Object.assign(new Error('Không hỗ trợ.'),{status:405});
    const goalId=idText?Number(idText):null,findGoal=()=>{
      const goal=goalId?store.goal(scopeId,goalId):null;
      if(!goal){
        if(goalId&&([...(groupMembers()||[]),...nestedGoalGroups()]).some(item=>store.goal(item.id,goalId)))throw Object.assign(new Error('Mục tiêu này thuộc hồ sơ hoặc nhóm khác. Chuyển sang hồ sơ hoặc nhóm đó để sửa.'),{status:403});
        throw notFound('Không tìm thấy mục tiêu.');
      }
      return goal;
    };
    if(contributePart){
      if(req.method==='GET'){if(!canEdit)throw Object.assign(new Error(groupMembers()?OWNER_ONLY:'Hồ sơ này chỉ để xem.'),{status:403});findGoal();return json(res,200,{data:await goalContributeOptions(session,goalId)})}
      if(req.method!=='POST')throw Object.assign(new Error('Không hỗ trợ.'),{status:405});
      findGoal();return json(res,200,{data:await goalContribute(session,goalId,await readJsonBody(req))});
    }
    if(sharePart){
      if(req.method!=='PUT')throw Object.assign(new Error('Không hỗ trợ.'),{status:405});
      const goal=findGoal(),allowed=new Set((await shareCandidates(session)).map(item=>item.email)),raw=(await readJsonBody(req)).emails;
      const wanted=[...new Set((Array.isArray(raw)?raw:[]).map(item=>String(item||'').trim().toLowerCase()).filter(Boolean))];
      if(wanted.length>20)throw badRequest('Chia sẻ tối đa 20 người.');
      if(wanted.some(email=>!allowed.has(email)&&!goal.sharedWith.includes(email)))throw badRequest('Chỉ chia sẻ được cho người dùng đã có hồ sơ trong app.');
      store.setGoalShare(scopeId,goalId,wanted);dropDataCacheEverywhere('upcoming:');
      return json(res,200,{data:{sharedWith:wanted.map(email=>({email,label:shareLabelOf(email)}))}});
    }
    if(contributionPart){
      const goal=findGoal();
      if(!goalsLib.isSaving(goal.kind))throw badRequest('Chỉ mục tiêu tiết kiệm và cho vay mới góp tiền.');
      if(['done','archived'].includes(goal.status))throw badRequest('Mở lại mục tiêu trước khi đổi cách góp.');
      const config=goalsLib.cleanContribution(await readJsonBody(req));
      if(config.mode==='manual'){
        await removeContributionBill(session,goal.contribution);store.setGoalContribution(scopeId,goalId,null);
        dropDataCache('upcoming:');return json(res,200,{data:{mode:'manual'}});
      }
      // Chỉ tài khoản đã gắn với mục tiêu (toàn bộ số dư) mới làm tiến độ tăng theo các khoản tự chuyển.
      const link=goal.links.find(item=>item.profileId===config.profileId&&item.accountId===config.targetId);
      if(!link)throw badRequest('Tài khoản nhận tiền phải là một tài khoản đã gắn với mục tiêu. Sửa mục tiêu để gắn trước.');
      if(link.mode!=='all')throw badRequest('Tài khoản nhận đang chỉ chia một phần số dư cho mục tiêu. Đổi sang “Toàn bộ số dư” ở phần Sửa để các khoản tự chuyển được tính đủ.');
      if(!groupMembers()&&config.profileId!==profileKey())throw badRequest('Tài khoản không thuộc hồ sơ này.');
      const target=goalScope(session,config.profileId);if(!target)throw notFound('Không tìm thấy hồ sơ của tài khoản.');
      const saved=await target.run(()=>saveContributionBill(goal,config));
      if(goal.contribution?.mode==='auto'&&goal.contribution.profileId!==config.profileId)await removeContributionBill(session,goal.contribution);
      store.setGoalContribution(scopeId,goalId,saved);dropDataCache('upcoming:');
      return json(res,200,{data:{...saved,next:goalsLib.contributionNext(saved.day,today)}});
    }
    // Nhập bảng bóc tách từ tệp (goal-import.js): chỉ đọc và trả bản nháp, không lưu gì. GET cho biết có đọc bằng AI được không.
    if(special==='import'){
      if(req.method==='GET')return json(res,200,{data:{ai:{enabled:advisorConfig.enabled,model:advisorConfig.enabled?advisorConfig.model:null},maxBytes:goalImport.MAX_FILE_BYTES,canEditSettings:Boolean(session.owner)}});
      if(req.method!=='POST')throw Object.assign(new Error('Không hỗ trợ.'),{status:405});
      try{return json(res,200,{data:await goalImport.importGoalFile({input:await readJsonBody(req,3_200_000),config:advisorConfig,user:session?.email||'anonymous',today,growth:goalGrowth()})})}
      catch(error){if(error instanceof goalImport.ImportError)return json(res,error.status,{message:error.message,code:error.code});throw error}
    }
    if(req.method==='GET'&&special==='capacity')return json(res,200,{data:await goalsCapacity()});
    if(req.method==='GET'&&special==='due')return json(res,200,{data:await goalsDue(session,dueDays(url.searchParams.get('days')))});
    if(req.method==='GET'&&special==='plan')return json(res,200,{data:await goalsPlan()});
    if(req.method==='GET'&&special==='options'){
      // allocated / allocatedTo: phần MỌI mục tiêu khác (mọi hồ sơ/nhóm, kể cả tạm dừng) đang dành trên tài khoản; mục tiêu người xem không thấy chỉ ghi "một mục tiêu khác".
      const exclude=Number(url.searchParams.get('exclude'))||null,accounts=await goalAccounts(),allocations=otherAllocations(session,accounts,new Set(exclude?[exclude]:[]));
      const share=key=>{const entry=allocations.get(key);return {allocated:entry?.amount||0,allocatedAll:Boolean(entry?.all),allocatedTo:entry?goalsLib.allocationText(entry.goals):''}};
      const pick=type=>[...accounts.entries()].filter(([,item])=>item.type===type&&item.active&&!(type==='asset'&&(item.card||item.group==='provision'))).map(([key,item])=>({key,profileId:item.profileId,accountId:item.id,name:item.name,balance:item.balance,group:item.group,profileLabel:item.profileLabel,...share(key),market:Boolean(item.market),maturityDate:item.saving?.maturityDate||null}))
        .sort((a,b)=>a.group.localeCompare(b.group)||a.name.localeCompare(b.name,'vi'));
      // Thay link hỏng (?lost=tên sổ cũ): tài khoản cùng tên ở các hồ sơ KHÁC mà người xem thấy được, kèm tình trạng phân bổ. Chỉ để biết (vd. sổ đã chuyển sang hồ sơ khác):
      // mục tiêu chỉ gắn được tài khoản trong phạm vi của nó.
      const lost=String(url.searchParams.get('lost')||'').trim().slice(0,120);let elsewhere=[];
      if(lost){
        const covered=scopeProfileIds(),others=visibleProfiles(session).map(profile=>profile.id).filter(id=>!covered.has(id)),extra=others.length?await foreignLinkAccounts(others):new Map(),spread=otherAllocations(session,extra,new Set(exclude?[exclude]:[]));
        elsewhere=[...extra.entries()].filter(([,item])=>item.type==='asset'&&goalsLib.plainLabel(item.name)===goalsLib.plainLabel(lost)).map(([key,item])=>{const entry=spread.get(key);return {key,profileId:item.profileId,accountId:item.id,name:item.name,profileLabel:item.profileLabel||goalScopeLabel(item.profileId),balance:item.balance,active:item.active!==false,allocated:entry?.amount||0,allocatedAll:Boolean(entry?.all),allocatedTo:entry?goalsLib.allocationText(entry.goals):''}});
      }
      return json(res,200,{data:{assets:pick('asset'),liabilities:pick('liability').filter(item=>item.balance<0),elsewhere,meta:{kinds:goalsLib.KINDS,tiers:goalsLib.TIERS,presets:goalsLib.PRESETS,colors:goalsLib.COLORS,icons:goalsLib.ICONS,inflation:goalGrowth()}}});
    }
    if(req.method==='GET'&&!goalId){
      const overview=await goalsOverview();
      return json(res,200,{data:{today,canEdit,goals:overview.rows.map(row=>goalPayload(row)),summary:goalsLib.summarize(overview.rows.map(row=>({goal:row.goal,view:row.view}))),allocation:overview.allocation,meta:goalMeta()}});
    }
    if(req.method==='GET'&&goalId&&!entriesPart){
      const row=await goalRowById(goalId);if(!row)throw notFound('Không tìm thấy mục tiêu.');
      const [contribution,inflows]=await Promise.all([row.owner?null:contributionStatus(session,row.goal,row.links),goalInflows(session,row.goal,row.links,today,3,row.events||[])]);
      return json(res,200,{data:{...goalPayload(row,true),contribution:contribution||(row.goal.contribution?.mode==='auto'?{...row.goal.contribution,problems:[]}:null),inflows,canEdit,today,meta:goalMeta()}});
    }
    if(req.method==='POST'&&!goalId){
      const input=await readJsonBody(req,200_000);
      if(store.goals(scopeId).length>=MAX_GOALS)throw badRequest(`Tối đa ${MAX_GOALS} mục tiêu cho mỗi hồ sơ.`);
      const steps=inflationSteps(),data=goalsLib.clean({...input,startValue:0},{today,inflationSteps:steps,priceIndices:priceIndices()});
      if(goalsLib.KINDS[data.kind]?.retired)throw badRequest('Số tháng sống được nay là báo cáo, không tạo thành mục tiêu: xem Báo cáo › Tự do tài chính và đặt mốc dài hạn ở đó.');
      if(data.startDate>today)throw badRequest('Ngày bắt đầu không được ở tương lai.');
      const accounts=data.links.length?await goalAccounts():new Map();goalCheckLinks(data.kind,data.links,accounts);
      if(goalsLib.holdsLinks(data)&&data.links.length)goalsLib.checkAllocations({links:data.links,accounts,allocations:otherAllocations(session,accounts,new Set())});
      data.links=goalsLib.nameLinks(data.links,accounts);
      const initial=goalsLib.isSaving(data.kind)?Math.max(0,Math.round(Number(input.initialAmount)||0)):0;
      if(initial>1e13)throw badRequest('Số tiền đã có không hợp lệ.');
      let startValue;
      if(goalsLib.isSaving(data.kind))startValue=initial+goalsLib.resolveLinks(data.links,accounts,'save').total;
      else if(data.kind==='debt'){if(!data.links.length)throw badRequest('Chọn ít nhất một khoản nợ để theo dõi.');startValue=goalsLib.resolveLinks(data.links,accounts,'debt').total}
      else startValue=Math.round((await getHealth()).netWorth.current);
      // Tiết kiệm có lạm phát: so với số tiền cần khi tới hạn (đã nhân lạm phát), cùng cách tính tiến độ.
      const monthsText=value=>`${(Math.round(value*10)/10).toLocaleString('vi-VN')} tháng`,goalTarget=goalsLib.inflatedTarget(data,steps);
      if(data.kind==='debt'?!(startValue>data.target):!(startValue<goalTarget))throw badRequest(data.kind==='debt'?`Dư nợ hiện tại (${goalMoney(startValue)}) chưa lớn hơn mức cần đạt (${goalMoney(data.target)}).`:data.kind==='runway'?`Số tháng sống được hiện tại (${monthsText(startValue)}) đã đạt hoặc vượt mục tiêu (${monthsText(data.target)}).`:`Số đang có (${goalMoney(startValue)}) đã đạt hoặc vượt mục tiêu (${goalMoney(goalTarget)}${goalTarget>data.target?' khi tới hạn, đã tính lạm phát':''}).`);
      const id=store.saveGoal(scopeId,null,{...data,startValue,completedAt:null});
      if(initial>0)store.addGoalEntry(id,{date:data.startDate,amount:initial,note:'Số đã có khi tạo mục tiêu'});
      dropDataCache('upcoming:');return json(res,201,{data:{id}});
    }
    if(req.method==='PUT'&&goalId&&!entriesPart){
      await updateGoal({session,scopeId,existing:findGoal(),input:await readJsonBody(req,200_000),today});
      return json(res,200,{data:{id:goalId}});
    }
    if(req.method==='DELETE'&&goalId&&!entriesPart){const goal=findGoal();await removeContributionBill(session,goal.contribution);store.deleteGoal(scopeId,goalId);dropDataCache('upcoming:');return json(res,200,{data:{ok:true}})}
    if(req.method==='POST'&&goalId&&entriesPart&&!entryIdText){
      const goal=findGoal();
      if(!goalsLib.isSaving(goal.kind))throw badRequest('Chỉ mục tiêu tiết kiệm và cho vay mới ghi khoản góp tay. Mục tiêu trả nợ, tài sản ròng và số tháng sống được tự tính.');
      if(['done','archived'].includes(goal.status))throw badRequest('Mở lại mục tiêu trước khi ghi thêm khoản góp.');
      const manual=store.goalEntries(scopeId).filter(item=>item.goalId===goalId).reduce((total,item)=>total+item.amount,0);
      const entry=goalsLib.cleanEntry(await readJsonBody(req),{today,manualTotal:manual,contributors:groupMembers()?goalContributors().map(member=>member.id):null});
      const id=store.addGoalEntry(goalId,entry);dropDataCache('upcoming:');
      return json(res,201,{data:{id}});
    }
    if(req.method==='DELETE'&&goalId&&entriesPart&&entryIdText){
      findGoal();const all=store.goalEntries(scopeId).filter(item=>item.goalId===goalId),entry=all.find(item=>item.id===Number(entryIdText));if(!entry)throw notFound('Không tìm thấy khoản góp.');
      if(all.reduce((total,item)=>total+item.amount,0)-entry.amount<0)throw badRequest('Xóa khoản này sẽ làm số đã góp bị âm. Hãy xóa các khoản rút liên quan trước.');
      store.deleteGoalEntry(goalId,entry.id);dropDataCache('upcoming:');return json(res,200,{data:{ok:true}});
    }
    throw Object.assign(new Error('Không hỗ trợ.'),{status:405});
  }
  if(req.method==='GET'&&url.pathname==='/api/profile-groups')return json(res,200,{data:await profileGroupSettings()});
  if(req.method==='POST'&&url.pathname==='/api/profile-groups'){const group=groupFromInput(await readJsonBody(req),null);groups.push(group);saveProfiles();clearAllProfileCaches();return json(res,201,{data:{id:group.id}})}
  const groupMatch=url.pathname.match(/^\/api\/profile-groups\/([^/]+)$/);
  if(groupMatch){
    const id=decodeURIComponent(groupMatch[1]),index=groups.findIndex(item=>item.id===id);if(index<0)throw Object.assign(new Error('Không tìm thấy nhóm.'),{status:404});
    if(req.method==='PUT'){groups[index]=groupFromInput(await readJsonBody(req),groups[index]);saveProfiles();clearAllProfileCaches();return json(res,200,{data:{id}})}
    if(req.method==='DELETE'){groups.splice(index,1);saveProfiles();clearAllProfileCaches();res.writeHead(204);return res.end()}
  }
  const roleMatch=url.pathname.match(/^\/api\/profile-roles\/([^/]+)$/);
  if(roleMatch&&req.method==='PUT'){
    const profile=profiles.find(item=>item.id===decodeURIComponent(roleMatch[1]));if(!profile)throw Object.assign(new Error('Không tìm thấy hồ sơ.'),{status:404});
    Object.assign(profile,roleFromInput(profile,await readJsonBody(req)));saveProfiles();clearAllProfileCaches();return json(res,200,{data:{id:profile.id}});
  }
  if(req.method==='GET'&&url.pathname==='/api/profiles'){const current=selectedProfile(req,session);return json(res,200,{data:{currentId:current?.id||null,profiles:[...visibleProfiles(session).map(item=>({id:item.id,name:item.name,common:Boolean(item.common),fund:Boolean(item.fund),fundOwner:item.fundOwner||'',contributor:item.contributor||''})),...sharedProfiles(session).map(item=>({id:item.id,name:item.name,shared:true,common:Boolean(item.common),fund:false,fundOwner:'',contributor:item.contributor||''})),...visibleGroups(session).map(item=>({id:item.id,name:item.name,group:true,hasCommon:item.members.some(member=>member.common),members:item.members.map(member=>member.name),memberProfiles:item.members.map(member=>({id:member.id,name:member.name,fund:Boolean(member.fund)}))}))]}})}
  if(req.method==='POST'&&url.pathname==='/api/profiles'){const input=await readJsonBody(req),name=String(input.name||'').trim().slice(0,60),newToken=String(input.token||'').trim().replace(/^Bearer\s+/i,'');if(!name||newToken.length<100)throw Object.assign(new Error('Tên kết nối hoặc token Firefly không hợp lệ.'),{status:400});await fireflyWithToken('/accounts?type=asset&limit=1',newToken);const profile={id:crypto.randomUUID(),name,token:newToken,...profileFlags(input)};profiles.push(profile);saveProfiles();selectProfileCookie(res,profile.id);return json(res,201,{data:{id:profile.id,name:profile.name}})}
  if(req.method==='POST'&&url.pathname==='/api/profiles/select'){const input=await readJsonBody(req),profile=[...visibleProfiles(session),...sharedProfiles(session),...visibleGroups(session)].find(item=>item.id===String(input.id||''));if(!profile)throw Object.assign(new Error('Không tìm thấy kết nối Firefly.'),{status:404});selectProfileCookie(res,profile.id);return json(res,200,{data:{id:profile.id,name:profile.name}})}
  const profileMatch=url.pathname.match(/^\/api\/profiles\/([^/]+)$/);
  if(profileMatch&&req.method==='PUT'){
    const id=decodeURIComponent(profileMatch[1]),profile=profiles.find(item=>item.id===id),input=await readJsonBody(req),name=String(input.name||'').trim().slice(0,60),newToken=String(input.token||'').trim().replace(/^Bearer\s+/i,'');
    if(!profile)throw Object.assign(new Error('Không tìm thấy kết nối Firefly.'),{status:404});
    if(!name)throw Object.assign(new Error('Tên kết nối không được để trống.'),{status:400});
    if(newToken&&newToken.length<100)throw Object.assign(new Error('Token Firefly không hợp lệ.'),{status:400});
    if(newToken)await fireflyWithToken('/accounts?type=asset&limit=1',newToken);
    profile.name=name;if(newToken)profile.token=newToken;if('contributor' in input||'common' in input)Object.assign(profile,profileFlags(input));saveProfiles();
    clearProfileCaches(id);if(newToken)categoryTypeCaches.delete(id);
    return json(res,200,{data:{id:profile.id,name:profile.name}});
  }
  const accountMatch=url.pathname.match(/^\/api\/accounts\/(\d+)$/);
  if (accountMatch && req.method === 'PUT') {
    const input=await readJsonBody(req),id=accountMatch[1],current=await firefly(`/accounts/${id}`),attributes=current.data?.attributes||{};
    const payload={name:String(input.name??attributes.name).trim(),type:attributes.type,active:typeof input.active==='boolean'?input.active:attributes.active};
    if(attributes.account_role)payload.account_role=attributes.account_role;
    if(attributes.liability_type)payload.liability_type=attributes.liability_type;
    if(attributes.liability_direction)payload.liability_direction=attributes.liability_direction;
    if(attributes.liability_type||attributes.liability_direction){payload.interest=attributes.interest!=null?String(attributes.interest):'0';payload.interest_period=attributes.interest_period||'monthly'}
    // Firefly bắt buộc hai trường này với thẻ tín dụng (ccAsset); thẻ tạo từ lâu có thể chưa có nên điền mặc định.
    if(attributes.account_role==='ccAsset'){payload.credit_card_type=attributes.credit_card_type||'monthlyFull';payload.monthly_payment_date=String(attributes.monthly_payment_date||'').slice(0,10)||new Date().toISOString().slice(0,10)}
    if(attributes.currency_code)payload.currency_code=attributes.currency_code;
    if(typeof input.includeNetWorth==='boolean')payload.include_net_worth=input.includeNetWorth;else if(typeof attributes.include_net_worth==='boolean')payload.include_net_worth=attributes.include_net_worth;
    if(input.saving===true){const interest=Number(input.interest),termMonths=Number(input.termMonths);if(!Number.isFinite(interest)||interest<0||![1,3,6,9,12,24].includes(termMonths)||!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate||'')||!/^\d{4}-\d{2}-\d{2}$/.test(input.maturityDate||'')||!String(input.bank||'').trim())throw Object.assign(new Error('Thông tin sổ tiết kiệm không hợp lệ.'),{status:400});payload.interest=String(interest);payload.interest_period='yearly';payload.notes=`[WALLET_SAVING]${JSON.stringify({bank:String(input.bank),termMonths,startDate:input.startDate,maturityDate:input.maturityDate})}`;}
    // Quỹ tách cho mục tiêu giữ nguyên dấu quỹ (ô tiểu khoản chỉ dành cho quỹ dự trữ ↔ chủ quỹ).
    if('parentId' in input&&!subaccount.isFund(attributes.notes)){
      const parentId=input.parentId?String(input.parentId):'',child=account(current.data);
      if(parentId){
        await subaccountParent(session,parentId);
        if(child.type!=='asset'||child.group!=='cash')throw badRequest('Chỉ tài khoản ngân hàng/ví thường mới làm tiểu khoản được (không phải vàng, ngoại tệ, thẻ, sổ tiết kiệm, đầu tư…).');
      }
      payload.notes=subaccount.withParent(attributes.notes,parentId);
    }
    if(!payload.name)throw Object.assign(new Error('Tên tài khoản không được để trống.'),{status:400});
    const result=await firefly(`/accounts/${id}`,{method:'PUT',body:JSON.stringify(payload)});clearProfileCaches();return json(res,200,{data:account(result.data)});
  }
  if (accountMatch && req.method === 'DELETE') {
    await firefly(`/accounts/${accountMatch[1]}`,{method:'DELETE'});clearProfileCaches();res.writeHead(204);return res.end();
  }
  const settleMatch=url.pathname.match(/^\/api\/accounts\/(\d+)\/settle$/);
  if(settleMatch&&req.method==='POST'){
    const input=await readJsonBody(req),id=settleMatch[1],destinationId=String(input.destinationId||''),interest=Math.round(Number(input.interest)),mode=['early','ontime','late','manual'].includes(input.mode)?input.mode:'manual',note=String(input.note||'').slice(0,500);
    if(!validDate(input.date)||!/^\d+$/.test(destinationId)||destinationId===id||!Number.isFinite(interest)||interest<0)throw Object.assign(new Error('Thông tin tất toán không hợp lệ.'),{status:400});
    const [current,destination]=await Promise.all([firefly(`/accounts/${id}`),firefly(`/accounts/${destinationId}`)]),attributes=current.data?.attributes||{},target=destination.data?.attributes||{};
    if(attributes.account_role!=='savingAsset'||attributes.active===false)throw Object.assign(new Error('Sổ tiết kiệm không tồn tại hoặc đã tất toán.'),{status:400});
    if(target.type!=='asset'||target.active===false)throw Object.assign(new Error('Tài khoản nhận tiền không hợp lệ.'),{status:400});
    const principal=Math.max(0,Number(attributes.current_balance||0)),created=[],post=txn=>firefly('/transactions',{method:'POST',body:JSON.stringify({error_if_duplicate_hash:false,apply_rules:true,fire_webhooks:true,transactions:[txn]})}).then(result=>created.push(result.data?.id));
    const meta={...(account(current.data).savingMeta||{}),settledDate:input.date,settledMode:mode,settledPrincipal:principal,settledInterest:interest,settledTo:target.name},plainNotes=String(attributes.notes||'').replace(/\[WALLET_SAVING\]\{.*\}/s,'').trim();
    try{
      if(principal>0)await post({type:'transfer',date:input.date,amount:String(principal),description:`Tất toán sổ tiết kiệm ${attributes.name}`,source_id:id,destination_id:destinationId});
      if(interest>0)await post({type:'deposit',date:input.date,amount:String(interest),description:`Tất toán tiền lãi từ ${attributes.name}`,source_name:'Thu nhập khác',destination_id:destinationId,category_name:'Lãi tiết kiệm',notes:note});
      const payload={name:attributes.name,type:attributes.type,account_role:attributes.account_role,active:false,notes:[plainNotes,`[WALLET_SAVING]${JSON.stringify(meta)}`].filter(Boolean).join('\n')};if(attributes.currency_code)payload.currency_code=attributes.currency_code;
      await firefly(`/accounts/${id}`,{method:'PUT',body:JSON.stringify(payload)});
    }catch(error){await Promise.allSettled(created.filter(Boolean).map(groupId=>firefly(`/transactions/${groupId}`,{method:'DELETE'})));clearProfileCaches();throw error}
    clearProfileCaches();return json(res,200,{data:{principal,interest,total:principal+interest,destination:target.name}});
  }
  // Hạch toán lãi/lỗ cho tài khoản chứng khoán chỉ bằng một số có dấu (âm là lỗ): lãi vào tài khoản từ "Thu nhập khác", lỗ ra "chi tiêu khác", cùng hạng mục để báo cáo đọc lại.
  const pnlMatch=url.pathname.match(/^\/api\/accounts\/(\d+)\/investment-pnl$/);
  if(pnlMatch&&req.method==='POST'){
    const input=await readJsonBody(req),id=pnlMatch[1],signed=Math.round(Number(input.amount)),note=String(input.note||'').trim();
    if(!validDate(input.date)||!Number.isFinite(signed)||signed===0)throw badRequest('Thông tin hạch toán lãi/lỗ không hợp lệ (số tiền khác 0, âm là lỗ).');
    const attributes=(await firefly(`/accounts/${id}`)).data?.attributes||{};
    if(!['securities','realEstate'].includes(invest.accountGroup(attributes.name,attributes.account_role,attributes.notes,healthConfig))||attributes.active===false)throw badRequest('Chỉ hạch toán lãi/lỗ cho tài khoản chứng khoán hoặc bất động sản đang hoạt động.');
    const profit=signed>0,description=`${profit?'Lãi':'Lỗ'} đầu tư ${input.date.slice(0,4)}${note?` – ${note}`:''}`.slice(0,255),base={date:input.date,amount:String(Math.abs(signed)),description,category_name:healthConfig.investmentPnlCategory};
    const txn=profit?{...base,type:'deposit',source_name:'Thu nhập khác',destination_id:id}:{...base,type:'withdrawal',source_id:id,destination_name:'chi tiêu khác'};
    const [created]=await postTransactions([txn]);
    clearProfileCaches();return json(res,201,{data:{id:created,amount:signed}});
  }
  // Bảo hiểm: hợp đồng, sao kê giá trị tài khoản và giao dịch Firefly gán vào hợp đồng (dữ liệu nằm trong wallet-ui.db, không sửa giao dịch Firefly).
  if(req.method==='GET'&&url.pathname==='/api/insurance')return json(res,200,{data:await getInsurance({all:url.searchParams.get('all')==='1'})});
  if(req.method==='GET'&&url.pathname==='/api/insurance/candidates')return json(res,200,{data:await insuranceCandidates()});
  // Bảo hiểm xã hội: chỉ lưu trong app (ngày sinh, giới tính, các mốc mức lương đóng); không đọc hay ghi giao dịch Firefly.
  if(req.method==='GET'&&url.pathname==='/api/social-insurance')return json(res,200,{data:getSocialInsurance()});
  if(req.method==='PUT'&&url.pathname==='/api/social-insurance/person'){store.saveSocialPerson(profileKey(),socialLib.personInput(await readJsonBody(req)));return json(res,200,{data:getSocialInsurance()})}
  if(req.method==='POST'&&url.pathname==='/api/social-insurance/salaries'){store.saveSocialSalary(profileKey(),socialLib.salaryInput(await readJsonBody(req)));return json(res,200,{data:getSocialInsurance()})}
  const socialSalary=url.pathname.match(/^\/api\/social-insurance\/salaries\/(\d+)$/);
  if(socialSalary&&req.method==='DELETE'){if(!store.deleteSocialSalary(profileKey(),Number(socialSalary[1])))throw notFound('Không tìm thấy mốc lương đóng.');return json(res,200,{data:getSocialInsurance()})}
  if(req.method==='POST'&&url.pathname==='/api/insurance/contracts'){const input=await readJsonBody(req),data=insuranceLib.contractInput({...input,profileId:session.owner?input.profileId||profileKey():profileKey()});return json(res,201,{data:{id:store.saveInsuranceContract(null,data)}})}
  const insuranceContract=url.pathname.match(/^\/api\/insurance\/contracts\/(\d+)$/);
  if(insuranceContract&&['PUT','DELETE'].includes(req.method)){
    const id=Number(insuranceContract[1]),existing=store.insuranceContract(id);if(!existing)throw notFound('Không tìm thấy hợp đồng bảo hiểm.');
    if(req.method==='DELETE'){store.deleteInsuranceContract(id);return json(res,200,{data:{deleted:true}})}
    store.saveInsuranceContract(id,insuranceLib.contractInput({...existing,...await readJsonBody(req),...(session.owner?{}:{profileId:existing.profileId})}));return json(res,200,{data:{id}});
  }
  // Xem trước sao kê giá trị tài khoản: chạy đúng phép đối chiếu của app nhưng chưa lưu.
  const insuranceValuePreview=url.pathname.match(/^\/api\/insurance\/contracts\/(\d+)\/values\/preview$/);
  if(insuranceValuePreview&&req.method==='POST'){
    const id=Number(insuranceValuePreview[1]),contract=store.insuranceContract(id);if(!contract)throw notFound('Không tìm thấy hợp đồng bảo hiểm.');
    const row=insuranceLib.valueInput(await readJsonBody(req)),others=store.insuranceValues().filter(item=>item.contractId===id);
    const audit=insuranceLib.audit(contract,others.filter(item=>item.asOf!==row.asOf).concat([{id:-1,contractId:id,...row}])).find(item=>item.asOf===row.asOf)||{asOf:row.asOf,periodStart:row.periodStart,checks:[]};
    return json(res,200,{data:{row,audit,replaces:others.some(item=>item.asOf===row.asOf)}});
  }
  // Hồ sơ bồi thường bảo hiểm sức khỏe: /preview chỉ kiểm tra và tính hạn mức còn lại, POST thật sự lưu.
  if(req.method==='POST'&&(url.pathname==='/api/insurance/claims'||url.pathname==='/api/insurance/claims/preview')){
    const dryRun=url.pathname.endsWith('/preview');
    return json(res,dryRun?200:201,{data:recordInsuranceClaim(await readBodyLimited(req,100_000),{dryRun,profileId:session.owner?null:profileKey()})});
  }
  const insuranceValue=url.pathname.match(/^\/api\/insurance\/contracts\/(\d+)\/values$/);
  if(insuranceValue&&req.method==='POST'){const id=Number(insuranceValue[1]);if(!store.insuranceContract(id))throw notFound('Không tìm thấy hợp đồng bảo hiểm.');store.saveInsuranceValue(id,insuranceLib.valueInput(await readJsonBody(req)));return json(res,201,{data:{saved:true}})}
  // Bảng quyền lợi của hợp đồng: thêm một dòng, sửa/xóa một dòng (kể cả cập nhật số lần đã dùng).
  const insuranceBenefitAdd=url.pathname.match(/^\/api\/insurance\/contracts\/(\d+)\/benefits$/);
  if(insuranceBenefitAdd&&req.method==='POST'){
    const id=Number(insuranceBenefitAdd[1]);if(!store.insuranceContract(id))throw notFound('Không tìm thấy hợp đồng bảo hiểm.');
    return json(res,201,{data:{id:store.saveInsuranceBenefit(null,{...insuranceLib.benefitInput(await readJsonBody(req)),contractId:id})}});
  }
  const insuranceBenefit=url.pathname.match(/^\/api\/insurance\/benefits\/(\d+)$/);
  if(insuranceBenefit&&['PUT','DELETE'].includes(req.method)){
    const id=Number(insuranceBenefit[1]),existing=store.insuranceBenefit(id);if(!existing)throw notFound('Không tìm thấy quyền lợi.');
    if(req.method==='DELETE'){store.deleteInsuranceBenefit(id);return json(res,200,{data:{deleted:true}})}
    store.saveInsuranceBenefit(id,{...insuranceLib.benefitInput({...existing,...await readJsonBody(req)}),contractId:existing.contractId});return json(res,200,{data:{id}});
  }
  // Hồ sơ bồi thường được ghi qua cố vấn (propose_insurance_claim, chủ tài khoản xác nhận); trên giao diện chỉ xem và xóa.
  const insuranceClaimDelete=url.pathname.match(/^\/api\/insurance\/claims\/(\d+)$/);
  if(insuranceClaimDelete&&req.method==='DELETE'){store.deleteInsuranceClaim(Number(insuranceClaimDelete[1]));return json(res,200,{data:{deleted:true}})}
  const insuranceValueDelete=url.pathname.match(/^\/api\/insurance\/values\/(\d+)$/);
  if(insuranceValueDelete&&req.method==='DELETE'){store.deleteInsuranceValue(Number(insuranceValueDelete[1]));return json(res,200,{data:{deleted:true}})}
  const insuranceLinks=url.pathname.match(/^\/api\/insurance\/contracts\/(\d+)\/links$/);
  if(insuranceLinks&&req.method==='POST'){
    const id=Number(insuranceLinks[1]),input=await readJsonBody(req);if(!store.insuranceContract(id))throw notFound('Không tìm thấy hợp đồng bảo hiểm.');
    const items=(Array.isArray(input.items)?input.items:[]).map(item=>({txnId:String(item.txnId||''),kind:String(item.kind||'premium')}));
    if(!items.length||items.length>200||items.some(item=>!/^\d+$/.test(item.txnId)||!insuranceLib.LINK_KINDS.includes(item.kind)))throw badRequest('Danh sách giao dịch gán vào hợp đồng không hợp lệ.');
    const known=new Set((await getTransactions('2000-01-01',todayLocal())).map(item=>String(item.id)));
    const missing=items.find(item=>!known.has(item.txnId));if(missing)throw badRequest(`Không tìm thấy giao dịch ${missing.txnId} trong hồ sơ đang xem.`);
    store.linkInsurance(id,profileKey(),items);return json(res,200,{data:{linked:items.length}});
  }
  const insuranceLinkDelete=url.pathname.match(/^\/api\/insurance\/links\/(\d+)$/);
  if(insuranceLinkDelete&&req.method==='DELETE'){store.unlinkInsurance(Number(insuranceLinkDelete[1]));return json(res,200,{data:{deleted:true}})}
  // Dự báo thử với lãi suất và số tiền đóng thêm mỗi năm do người dùng chọn.
  const insuranceProjection=url.pathname.match(/^\/api\/insurance\/contracts\/(\d+)\/projection$/);
  if(insuranceProjection&&req.method==='GET'){
    const id=Number(insuranceProjection[1]),contract=store.insuranceContract(id);if(!contract)throw notFound('Không tìm thấy hợp đồng bảo hiểm.');
    // Người không phải chủ chỉ dự báo được hợp đồng nằm trong hồ sơ/nhóm họ đang xem (giống danh sách ở getInsurance).
    if(!session.owner&&!(groupMembers()?groupMembers().some(member=>member.id===contract.profileId):contract.profileId===profileKey()))throw notFound('Không tìm thấy hợp đồng bảo hiểm.');
    const latest=store.insuranceValues().find(item=>item.contractId===id);if(!latest)throw badRequest('Chưa có sao kê giá trị tài khoản để dự báo.');
    const rate=url.searchParams.get('rate'),topupYear=url.searchParams.get('topup');
    return json(res,200,{data:insuranceLib.project(contract,latest,{rate:rate===null||rate===''?undefined:Number(rate),topupYear:Number(topupYear)||0,settings:insuranceLib.settings(healthConfig)})});
  }
  if(req.method==='GET'&&url.pathname==='/api/cards')return json(res,200,{data:await getCards()});
  if(req.method==='GET'&&url.pathname==='/api/upcoming')return json(res,200,{data:await getUpcoming(url.searchParams.get('days'))});
  if(req.method==='POST'&&url.pathname==='/api/cards'){
    const input=await readJsonBody(req),name=String(input.name||'').trim().slice(0,100);
    if(!name)throw badRequest('Tên thẻ không được để trống.');
    const meta=cardLib.cardMetaInput(input,null);
    const result=await firefly('/accounts',{method:'POST',body:JSON.stringify({name,type:'asset',account_role:'ccAsset',credit_card_type:'monthlyFull',monthly_payment_date:cardLib.dueDate(meta,cardLib.closeOnOrBefore(meta.statementDay,todayLocal())),currency_code:'VND',active:true,include_net_worth:true,notes:cardLib.withMarker('',cardLib.CARD_TAG,meta)})});
    clearProfileCaches();return json(res,201,{data:{id:result.data?.id,name}});
  }
  // Đối chiếu một sao kê (đã đọc từ PDF/ảnh) với sổ của thẻ: chỉ đọc, không ghi gì. Dùng POST vì sao kê có thể dài.
  const cardAudit=url.pathname.match(/^\/api\/cards\/(\d+)\/audit$/);
  if(cardAudit&&req.method==='POST'){
    const {item}=await cardAccount(cardAudit[1]),input=await readBodyLimited(req,400_000),today=todayLocal();
    const {statement,warnings}=cardLib.statementInput(input.statement||input,today);
    const audit=cardLib.auditStatement(statement,item,await getTransactions('2000-01-01',today,cardAudit[1]),healthConfig);
    return json(res,200,{data:{card:{id:item.id,name:item.name,configured:Boolean(item.card)},statement:{statementDate:statement.statementDate,dueDate:statement.dueDate,endBalance:statement.endBalance,minPayment:statement.minPayment,limit:statement.limit,lines:statement.transactions.length},warnings,audit}});
  }
  const cardMatch=url.pathname.match(/^\/api\/cards\/(\d+)\/(setup|unset|entry|pay|points|statement)$/);
  if(cardMatch&&req.method==='POST'){
    const [,id,action]=cardMatch,input=await readJsonBody(req),{attributes,item}=await cardAccount(id),meta=item.card,today=todayLocal();
    const save=next=>writeCardNotes(id,attributes,cardLib.withMarker(attributes.notes,cardLib.CARD_TAG,next),next);
    if(action==='setup'){await save(cardLib.cardMetaInput(input,meta));clearProfileCaches();return json(res,200,{data:{id}})}
    if(action==='unset'){
      if(!meta)throw badRequest('Thẻ này chưa được thiết lập.');
      await writeCardNotes(id,attributes,cardLib.plainNotes(attributes.notes),null);clearProfileCaches();return json(res,200,{data:{id}});
    }
    if(action==='points'||action==='statement'){
      if(!meta)throw badRequest('Hãy thiết lập thẻ trước.');
      await save(action==='points'?cardLib.setPoints(meta,input,today):cardLib.setStatement(meta,input,today));
      clearProfileCaches();return json(res,200,{data:{id}});
    }
    const amount=Math.round(Number(input.amount));
    if(!validDate(input.date)||input.date>today)throw badRequest('Ngày không hợp lệ.');
    if(!Number.isFinite(amount)||amount<=0)throw badRequest('Số tiền phải lớn hơn 0.');
    const note=String(input.note||'').trim().slice(0,255);
    if(action==='pay'){
      const from=await counterpartAccount(input.fromId,id);
      if(from.account_role==='ccAsset')throw badRequest('Không trả thẻ này bằng một thẻ tín dụng khác.');
      const [created]=await postTransactions([{type:'transfer',date:input.date,amount:String(amount),description:note||`Thanh toán thẻ ${attributes.name}`,source_id:String(input.fromId),destination_id:id}]);
      clearProfileCaches();return json(res,201,{data:{id:created,amount}});
    }
    // entry: phí thường niên, lãi/phí phạt, phí khác, hoàn tiền, hoàn phí; ghi kèm dấu để lần sau nhận đúng loại.
    const kind=String(input.kind||''),plan=cardLib.entryPlan(kind,healthConfig,attributes.name);
    if(!plan)throw badRequest('Loại khoản không hợp lệ.');
    const base={date:input.date,amount:String(amount),description:note||plan.description,category_name:plan.category,notes:cardLib.withMarker('',cardLib.ENTRY_TAG,{kind})};
    const [created]=await postTransactions([plan.type==='withdrawal'?{...base,type:'withdrawal',source_id:id,destination_name:'chi tiêu khác'}:{...base,type:'deposit',source_name:'Thu nhập khác',destination_id:id}]);
    clearProfileCaches();return json(res,201,{data:{id:created,kind,amount}});
  }
  if(req.method==='GET'&&url.pathname==='/api/investments')return json(res,200,{data:await getInvestments()});
  if(req.method==='POST'&&url.pathname==='/api/investments'){
    const input=await readJsonBody(req),name=String(input.name||'').trim().slice(0,100);
    if(!name)throw badRequest('Tên tài khoản đầu tư không được để trống.');
    const meta=investMetaInput({...input,opening:null},null);
    if(meta.kind==='forex'&&!(await getFxRates())?.rates?.[meta.currency])throw badRequest(`Chưa có tỷ giá cho ${meta.currency}.`);
    const result=await firefly('/accounts',{method:'POST',body:JSON.stringify({name,type:'asset',account_role:'defaultAsset',currency_code:'VND',active:true,include_net_worth:true,notes:invest.withMarker('',invest.INVEST_TAG,meta)})});
    clearProfileCaches();return json(res,201,{data:{id:result.data?.id,name,kind:meta.kind}});
  }
    // Lần mua cũ ghi số lượng trong diễn giải: xem trước, rồi gắn dấu mua vào giao dịch đã chọn để đưa vào sổ vị thế.
  const importMatch=url.pathname.match(/^\/api\/investments\/(\d+)\/import-candidates$/);
  if(importMatch&&req.method==='GET'){
    const {item}=await investAccount(importMatch[1]),kind=item.invest?.kind||String(url.searchParams.get('kind')||''),currency=item.invest?.currency||String(url.searchParams.get('currency')||'');
    if(!['gold','forex'].includes(kind))throw badRequest('Chỉ đọc lần mua của tài khoản vàng hoặc ngoại tệ.');
    return json(res,200,{data:invest.tradeCandidates(item,kind,currency,await getTransactions('2000-01-01',todayLocal()))});
  }
  const tradeDelete=url.pathname.match(/^\/api\/investments\/(\d+)\/trades\/(\d+)$/);
  if(tradeDelete&&req.method==='DELETE'){
    const [,id,tradeId]=tradeDelete,journal=(await firefly(`/transactions/${tradeId}`)).data?.attributes?.transactions?.[0]||{};
    if(!invest.parseTrade(journal.notes)||(String(journal.source_id)!==id&&String(journal.destination_id)!==id))throw badRequest('Không phải giao dịch mua/bán của tài khoản này.');
    const linked=(await getTransactions('2000-01-01',todayLocal())).filter(item=>invest.parseTradePnl(item.notes)===String(tradeId)).map(item=>item.id);
    await firefly(`/transactions/${tradeId}`,{method:'DELETE'});
    for(const linkedId of linked)await firefly(`/transactions/${linkedId}`,{method:'DELETE'});
    clearProfileCaches();return json(res,200,{data:{deleted:[tradeId,...linked]}});
  }
  if(req.method==='GET'&&url.pathname==='/api/investments/cash-sources')return json(res,200,{data:await investCashSources(session)});
  const investMatch=url.pathname.match(/^\/api\/investments\/(\d+)\/(setup|trade|cash|unset|import-trades)$/);
  if(investMatch&&req.method==='POST'){
    const [,id,action]=investMatch,input=await readJsonBody(req),{attributes,item}=await investAccount(id),meta=item.invest;
    if(action==='setup'){
      const next=investMetaInput(input,meta);
      if(next.kind==='forex'&&!(await getFxRates())?.rates?.[next.currency])throw badRequest(`Chưa có tỷ giá cho ${next.currency}.`);
      await writeAccountNotes(id,attributes,invest.withMarker(attributes.notes,invest.INVEST_TAG,next));
      clearProfileCaches();return json(res,200,{data:{id,kind:next.kind}});
    }
    if(action==='unset'){
      if(!meta)throw badRequest('Tài khoản này chưa thuộc nhóm đầu tư.');
      await writeAccountNotes(id,attributes,invest.plainNotes(attributes.notes));
      clearProfileCaches();return json(res,200,{data:{id}});
    }
    if(action==='import-trades'){
      if(!meta||!['gold','forex'].includes(meta.kind))throw badRequest('Chỉ nhập lần mua cho tài khoản vàng hoặc ngoại tệ đã thiết lập.');
      const items=Array.isArray(input.items)?input.items.slice(0,50):[],done=[];
      for(const entry of items){
        if(!/^\d+$/.test(String(entry.id)))throw badRequest('Mã giao dịch không hợp lệ.');
        const quantity=round(Number(entry.quantity),6),group=(await firefly(`/transactions/${entry.id}`)).data,journal=group?.attributes?.transactions?.[0]||{};
        if(!(quantity>0)||journal.type!=='transfer'||String(journal.destination_id)!==id||invest.parseTrade(journal.notes))throw badRequest(`Giao dịch ${entry.id} không nhập được (phải là chuyển khoản vào tài khoản, chưa có dấu mua/bán, số lượng lớn hơn 0).`);
        const trade={side:'buy',qty:quantity,price:round(Number(journal.amount)/quantity,2),...(meta.kind==='gold'?{goldType:healthConfig.goldTypes.includes(entry.goldType)?entry.goldType:meta.goldType}:{currency:meta.currency})};
        await firefly(`/transactions/${entry.id}`,{method:'PUT',body:JSON.stringify({apply_rules:false,fire_webhooks:false,transactions:[{transaction_journal_id:journal.transaction_journal_id,notes:invest.withMarker(journal.notes,invest.TRADE_TAG,trade)}]})});
        done.push({id:entry.id,quantity,price:trade.price});
      }
      clearProfileCaches();return json(res,200,{data:{imported:done}});
    }
    const kind=meta?.kind||invest.accountGroup(attributes.name,attributes.account_role,attributes.notes,healthConfig),date=input.date;
    if(!validDate(date))throw badRequest('Ngày không hợp lệ.');
    if(action==='cash'){
      const amount=Math.round(Number(input.amount)),direction=input.direction==='out'?'out':'in';
      if(!['securities','realEstate'].includes(kind))throw badRequest('Chỉ nạp/rút tiền cho tài khoản chứng khoán hoặc bất động sản.');
      if(!Number.isFinite(amount)||amount<=0)throw badRequest('Số tiền phải lớn hơn 0.');
      if(input.fromProfileId&&String(input.fromProfileId)!==profileKey()){
        const from=visibleProfiles(session).find(item=>item.id===String(input.fromProfileId)),toProfileId=profileKey();
        if(direction!=='in'||!from)throw badRequest('Chỉ góp vốn từ hồ sơ cá nhân bạn quản lý khi nạp tiền vào.');
        const result=await inProfile(from.id,()=>postCapital(session,{toProfileId,toAccountId:id,fromAccountId:input.counterpartId,amount,date,description:String(input.note||'').trim()}));
        clearProfileCaches();return json(res,201,{data:{id:result.to.id,direction,amount,capital:true,from:result.from}});
      }
      await counterpartAccount(input.counterpartId,id);
      const description=String(input.note||'').trim().slice(0,255)||(kind==='realEstate'?(direction==='in'?`Đầu tư thêm vào ${attributes.name}`:`Thu tiền về từ ${attributes.name}`):(direction==='in'?`Nạp tiền vào ${attributes.name}`:`Rút tiền từ ${attributes.name}`));
      const [created]=await postTransactions([{type:'transfer',date,amount:String(amount),description,source_id:direction==='in'?String(input.counterpartId):id,destination_id:direction==='in'?id:String(input.counterpartId)}]);
      clearProfileCaches();return json(res,201,{data:{id:created,direction,amount}});
    }
    // trade: mua/bán vàng hoặc ngoại tệ
    if(!meta||!['gold','forex'].includes(meta.kind))throw badRequest('Chỉ mua/bán cho tài khoản vàng hoặc ngoại tệ đã thiết lập.');
    // side gift = nhận tặng: khoản thu (không trả tiền) vào tài khoản, giá vốn = số lượng x giá trị lúc nhận; trong sổ vị thế vẫn là một lần mua.
    const side=['sell','gift'].includes(input.side)?input.side:'buy',quantity=round(Number(input.quantity),6),price=round(Number(input.price),2);
    if(!(quantity>0)||!(price>0))throw badRequest('Số lượng và giá phải lớn hơn 0.');
    if(side!=='gift')await counterpartAccount(input.counterpartId,id);
    const goldType=meta.kind==='gold'?(healthConfig.goldTypes.includes(input.goldType)?input.goldType:meta.goldType):null,noun=amount=>meta.kind==='gold'?`${round(amount,4)} lượng vàng ${goldType}`:`${round(amount,4)} ${meta.currency}`;
    const trade={side:side==='gift'?'buy':side,qty:quantity,price,...(goldType?{goldType}:{currency:meta.currency})},notes=invest.withMarker('',invest.TRADE_TAG,trade),proceeds=Math.round(quantity*price);
    if(side==='gift'){
      const note=String(input.note||'').trim().slice(0,150),description=(note?`${note} (${noun(quantity)})`:`Nhận tặng ${noun(quantity)}`).slice(0,255);
      const [created]=await postTransactions([{type:'deposit',date,amount:String(proceeds),description,source_name:'Thu nhập khác',destination_id:id,category_name:healthConfig.giftCategory||'Được cho/tặng',notes}]);
      clearProfileCaches();return json(res,201,{data:{id:created,side,amount:proceeds}});
    }
    if(side==='buy'){
      const [created]=await postTransactions([{type:'transfer',date,amount:String(proceeds),description:`Mua ${noun(quantity)}`.slice(0,255),source_id:String(input.counterpartId),destination_id:id,notes}]);
      clearProfileCaches();return json(res,201,{data:{id:created,side,amount:proceeds}});
    }
    // Bán: chuyển phần giá vốn bình quân ra khỏi tài khoản, phần chênh lệch với tiền thực nhận là lãi/lỗ ghi vào tài khoản nhận.
    const transactions=await getTransactions('2000-01-01',todayLocal()),position=invest.buildPosition(item,meta.kind,transactions,await getPrices(),healthConfig),lot=position.lots.find(entry=>entry.key===(goldType||meta.currency));
    const held=lot?.quantity||0;
    if(quantity>held+invest.EPSILON)throw badRequest(`Chỉ còn ${noun(held)} để bán.`);
    const costOut=Math.round(lot.cost*Math.min(quantity,held)/held),profit=proceeds-costOut;
    if(!(costOut>0))throw badRequest('Vị thế này chưa có giá vốn. Hãy thiết lập vị thế ban đầu trước khi bán.');
    const [transferId]=await postTransactions([{type:'transfer',date,amount:String(costOut),description:`Bán ${noun(quantity)}`.slice(0,255),source_id:id,destination_id:String(input.counterpartId),notes}]);
    if(profit!==0){
      const base={date,amount:String(Math.abs(profit)),description:`${profit>0?'Lãi':'Lỗ'} bán ${noun(quantity)}`.slice(0,255),category_name:healthConfig.investmentPnlCategory,notes:invest.withMarker('',invest.TRADE_PNL_TAG,{trade:transferId})};
      try{await postTransactions([profit>0?{...base,type:'deposit',source_name:'Thu nhập khác',destination_id:String(input.counterpartId)}:{...base,type:'withdrawal',source_id:String(input.counterpartId),destination_name:'chi tiêu khác'}])}
      catch(error){await firefly(`/transactions/${transferId}`,{method:'DELETE'}).catch(()=>{});throw error}
    }
    clearProfileCaches();return json(res,201,{data:{id:transferId,side,amount:proceeds,costOut,profit}});
  }
  // runwayPlan theo phiên (quyền xem lương hưu), không nằm trong đệm getHealth dùng chung.
  if(req.method==='GET'&&url.pathname==='/api/health')return json(res,200,{data:{...await getHealth(),runwayPlan:runwayPlan(session)}});
  // Kế hoạch số tháng sống được của phạm vi đang xem: cập nhật từng phần (months/tier/level = mốc dài hạn, costChanges, children, retire, lifestyle = các mức tự do tài chính).
  if(req.method==='PUT'&&url.pathname==='/api/health/runway-plan'){
    const scopeId=profileKey();
    if(!runwayPlanEditable(session,scopeId))throw Object.assign(new Error('Chỉ người quản lý hồ sơ/nhóm này mới lưu được kế hoạch.'),{status:403});
    const all=runwayTargets(),plan=goalsLib.cleanRunwayPlan(await readJsonBody(req),all[scopeId]);
    if(plan.target||plan.costChanges?.length||plan.children?.length||plan.retire||plan.lifestyle)all[scopeId]=plan;else delete all[scopeId];
    store.saveSetting('runway_targets',all);
    return json(res,200,{data:plan});
  }
  // Kịch bản về hưu: lương hưu ước tính khi NGỪNG đóng BHXH từ tháng nghỉ, cho mọi người trong phạm vi (cùng phạm vi với trang BHXH).
  // stop=profileId:YYYY-MM,profileId:none — tháng ngừng đóng riêng từng người (none = đóng tới tuổi nghỉ hưu); người không nêu dùng tháng chung retire.
  if(req.method==='GET'&&url.pathname==='/api/health/runway-scenario'){
    const retire=String(url.searchParams.get('retire')||''),monthOk=value=>/^\d{4}-(0[1-9]|1[0-2])$/.test(value);
    if(!monthOk(retire))throw badRequest('Tháng nghỉ làm không hợp lệ.');
    const stops={};
    for(const part of String(url.searchParams.get('stop')||'').split(',').filter(Boolean).slice(0,10)){
      const [id,month]=part.split(':');
      if(!/^[\w-]{1,80}$/.test(id||'')||!(month==='none'||monthOk(month||'')))throw badRequest('Tháng nghỉ làm của từng người không hợp lệ.');
      stops[id]=month==='none'?null:month;
    }
    return json(res,200,{data:{retire,people:(getSocialInsurance({stopMonth:retire,stops}).people||[]).filter(person=>person.configured&&person.pension).map(pensionPerson)}});
  }
  if(req.method==='GET'&&url.pathname==='/api/sponsor-topups')return json(res,200,{data:{enabled:Boolean(healthConfig.sponsorTopUp),plans:await sponsorPlans()}});
  // Phân nhóm hạng mục chi dùng chung cho mọi hồ sơ (lưu theo tên hạng mục trong cơ sở dữ liệu): liệt kê toàn bộ hạng mục chi của tất cả hồ sơ,
  // kèm chi TB/tháng của từng hồ sơ trong cửa sổ tính chi phí sinh hoạt. Hạng mục chỉ dùng cho thu không cần phân nhóm nên chỉ báo tên.
  // Nhóm thu hồi thủ công của một khách nợ (thay cho phân nhóm tự động theo tuổi nợ, từ hôm nay trở đi); level null = trở về tự động.
  const debtLevelMatch=url.pathname.match(/^\/api\/debt-levels\/(\d+)$/);
  if(debtLevelMatch&&req.method==='PUT'){
    const input=await readJsonBody(req),level=input.level===null||input.level==='auto'?null:Number(input.level);
    if(level!==null&&![1,2,3,5].includes(level))throw badRequest('Nhóm thu hồi phải là tự động, 1, 2, 3 hoặc 5 (không thể thu hồi).');
    const target=(await getAccounts('liabilities')).find(item=>String(item.id)===debtLevelMatch[1]);if(!target)throw badRequest('Không tìm thấy khoản nợ này.');
    store.setDebtOverride(profileKey(),target.id,level,todayLocal());clearProfileCaches();scheduleSponsorTopUp();
    return json(res,200,{data:{id:target.id,level}});
  }
  // Xem trước bút toán dự phòng sẽ ghi (chưa ghi gì); enabled cho biết tự động ghi đã bật chưa.
  if(req.method==='GET'&&url.pathname==='/api/debt-provisions'){
    const plan=await provisionPlan(),total=list=>list.reduce((sum,item)=>sum+item.amount,0);
    const rows=plan.debtors.map(debtor=>({debtor,analysis:provision.analyze(debtor.events,plan.today,provision.cfgFor(debtor.name,plan.cfg),debtor.override)})).filter(item=>item.analysis.gross>0||plan.existing.some(entry=>entry.debtor===item.debtor.id)).map(({debtor,analysis})=>({id:debtor.id,name:debtor.name,gross:analysis.gross,groups:analysis.byLevel,required:analysis.provision,booked:total(plan.existing.filter(entry=>entry.debtor===debtor.id)),oldest:analysis.oldest,override:debtor.override}));
    return json(res,200,{data:{enabled:plan.cfg.enabled,since:plan.cfg.since,today:plan.today,rates:plan.cfg.rates,level2Months:plan.cfg.level2Months,level3Months:plan.cfg.level3Months,debtors:rows,steps:plan.steps.map(step=>({action:step.action,debtor:step.debtor,name:step.name||plan.debtors.find(item=>item.id===step.debtor)?.name,month:step.month,date:step.date,amount:step.amount,existing:step.existing?step.existing.amount:null})),required:total(rows.map(row=>({amount:row.required}))),booked:total(rows.map(row=>({amount:row.booked})))}});
  }
  if(req.method==='GET'&&url.pathname==='/api/category-groups')return json(res,200,{data:{...await categoryGroupOverview(session.owner?profiles:visibleProfiles(session)),canEdit:Boolean(session.owner)}});
  if(req.method==='PUT'&&url.pathname==='/api/category-groups'){
    const input=await readJsonBody(req),category=String(input.category||'').trim().slice(0,255),group=input.group&&input.group!=='default'?String(input.group):null;
    if(!category)throw badRequest('Thiếu tên hạng mục.');
    if(group&&!health.CATEGORY_GROUPS.some(item=>item.key===group))throw badRequest('Nhóm hạng mục không hợp lệ.');
    const reason=nonExpenseReason(category);if(reason)throw badRequest(`“${category}” không phải chi phí (${NON_EXPENSE_LABELS[reason].toLowerCase()}) nên không phân nhóm.`);
    store.setGlobalCategoryGroup(category,group);for(const profile of profiles)clearProfileCaches(profile.id);
    return json(res,200,{data:{category,group}});
  }

  if(req.method==='GET'&&url.pathname==='/api/subaccount/options')return json(res,200,{data:await subaccountOptions(session)});
  if(req.method==='POST'&&url.pathname==='/api/subaccounts'){
    const input=await readJsonBody(req),{parent}=await subaccountParent(session,input.parentId),current=profiles.find(item=>item.id===profileKey());
    const name=String(input.name||'').trim().slice(0,255)||`${parent.name}_${contributorOf(current).toLowerCase()}`;
    if((await getAccounts('asset')).some(item=>invest.norm(item.name)===invest.norm(name)))throw badRequest('Đã có tài khoản trùng tên này.');
    const result=await firefly('/accounts',{method:'POST',body:JSON.stringify({name,type:'asset',account_role:'defaultAsset',currency_code:'VND',active:true,include_net_worth:true,notes:subaccount.withParent('',parent.id)})});
    clearProfileCaches();return json(res,201,{data:account(result.data)});
  }
  if(req.method==='POST'&&url.pathname==='/api/accounts'){
    const input=await readJsonBody(req),amount=Number(input.amount),interest=Number(input.interest),termMonths=Number(input.termMonths);
    if(!String(input.name||'').trim()||!Number.isFinite(amount)||amount<0||!Number.isFinite(interest)||interest<0||![1,3,6,9,12,24].includes(termMonths)||!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate||'')||!/^\d{4}-\d{2}-\d{2}$/.test(input.maturityDate||''))throw Object.assign(new Error('Thông tin sổ tiết kiệm không hợp lệ.'),{status:400});
    const sourceId=String(input.sourceId||'');
    if(sourceId){const source=/^\d+$/.test(sourceId)?(await firefly(`/accounts/${sourceId}`)).data?.attributes||{}:{};if(source.type!=='asset'||source.active===false||source.account_role==='savingAsset')throw Object.assign(new Error('Tài khoản nguồn không hợp lệ.'),{status:400})}
    const meta={bank:String(input.bank||''),termMonths,maturityDate:input.maturityDate,startDate:input.startDate};
    // Có ví nguồn thì tiền gốc vào sổ bằng chuyển khoản (trừ ví), không thì ghi làm số dư đầu kỳ như sổ mở từ trước.
    const payload={name:String(input.name).trim(),type:'asset',account_role:'savingAsset',currency_code:'VND',active:true,include_net_worth:true,...(sourceId?{}:{opening_balance:String(amount),opening_balance_date:input.startDate}),interest:String(interest),interest_period:'yearly',notes:`[WALLET_SAVING]${JSON.stringify(meta)}`};
    const result=await firefly('/accounts',{method:'POST',body:JSON.stringify(payload)});
    if(sourceId&&amount>0){try{await firefly('/transactions',{method:'POST',body:JSON.stringify({error_if_duplicate_hash:false,apply_rules:true,fire_webhooks:true,transactions:[{type:'transfer',date:input.startDate,amount:String(amount),description:`Gửi tiết kiệm ${payload.name}`,source_id:sourceId,destination_id:String(result.data.id)}]})})}catch(error){await firefly(`/accounts/${result.data.id}`,{method:'DELETE'}).catch(()=>{});clearProfileCaches();throw error}}
    clearProfileCaches();return json(res,201,{data:account(result.data)});
  }
  // Tạo tài khoản thanh khoản mới (ngân hàng/quỹ hoặc ví tiền mặt) cho hồ sơ hiện tại (kể cả hồ sơ chung của gia đình).
  if(req.method==='POST'&&url.pathname==='/api/asset-accounts'){
    const input=await readJsonBody(req),name=String(input.name||'').replace(/\s+/g,' ').trim().slice(0,100);
    const accountRole=['defaultAsset','cashWalletAsset'].includes(input.accountRole)?input.accountRole:'defaultAsset';
    const openingBalance=input.openingBalance===''||input.openingBalance===null||input.openingBalance===undefined?0:Number(input.openingBalance);
    const openingDate=validDate(input.openingDate)?input.openingDate:todayLocal();
    const includeNetWorth=input.includeNetWorth!==false;
    const notes=String(input.notes||'').trim().slice(0,500);
    if(!name)throw badRequest('Vui lòng nhập tên tài khoản.');
    if(!Number.isFinite(openingBalance)||Math.abs(openingBalance)>1e13)throw badRequest('Số dư ban đầu không hợp lệ.');
    if((await getAccounts('asset')).some(item=>item.name.trim().toLowerCase()===name.toLowerCase()))throw badRequest(`Đã có tài khoản tên “${name}”.`);
    const payload={name,type:'asset',account_role:accountRole,currency_code:'VND',active:true,include_net_worth:includeNetWorth,...(openingBalance!==0?{opening_balance:String(openingBalance),opening_balance_date:openingDate}:{}),...(notes?{notes}:{})};
    const result=await firefly('/accounts',{method:'POST',body:JSON.stringify(payload)});
    clearProfileCaches();return json(res,201,{data:account(result.data)});
  }
  // Tạo người vay / người cho vay ngay trong tab Cho vay / Đi vay. Giống các khoản nợ đang có: loại Debt, lãi 0, không có số dư đầu kỳ
  // (khoản vay đầu tiên ghi bằng giao dịch Cho vay / Đi vay để có ngày và nguồn tiền rõ ràng). direction: credit = người khác nợ mình, debit = mình nợ người khác.
  const isLiabilityAttributes=attributes=>['liability','liabilities','debt','loan','mortgage'].includes(String(attributes?.type||'').toLowerCase())||Boolean(attributes?.liability_type||attributes?.liability_direction);
  if(req.method==='POST'&&url.pathname==='/api/debt-accounts'){
    const input=await readJsonBody(req),name=String(input.name||'').replace(/\s+/g,' ').trim().slice(0,100),direction=input.direction;
    if(!name)throw badRequest('Vui lòng nhập tên.');
    if(!['credit','debit'].includes(direction))throw badRequest('Chiều khoản nợ không hợp lệ.');
    if((await getAccounts('liabilities')).some(item=>item.name.trim().toLowerCase()===name.toLowerCase()))throw badRequest(`Đã có khoản nợ tên “${name}”. Hãy chọn tài khoản đó trong danh sách.`);
    const result=await firefly('/accounts',{method:'POST',body:JSON.stringify({name,type:'liability',liability_type:'debt',liability_direction:direction,interest:'0',interest_period:'monthly',currency_code:'VND',active:true,include_net_worth:true})});
    clearProfileCaches();return json(res,201,{data:account(result.data)});
  }
  const debtAccountMatch=url.pathname.match(/^\/api\/debt-accounts\/(\d+)$/);
  if(debtAccountMatch&&req.method==='PUT'){
    const id=debtAccountMatch[1],input=await readJsonBody(req),name=String(input.name||'').replace(/\s+/g,' ').trim().slice(0,100);
    if(!name)throw badRequest('Vui lòng nhập tên.');
    const current=await firefly(`/accounts/${id}`),attributes=current.data?.attributes||{};
    if(!isLiabilityAttributes(attributes))throw badRequest('Tài khoản này không phải tài khoản nợ / cho vay.');
    if(internalLoanLib.parseAccountMarker(attributes.notes))throw badRequest('Đây là sổ công nợ nội bộ gắn với hồ sơ thành viên, không sửa tên thủ công.');
    if((await getAccounts('liabilities')).some(item=>String(item.id)!==id&&item.name.trim().toLowerCase()===name.toLowerCase()))throw badRequest(`Đã có khoản nợ tên “${name}”. Hãy chọn tên khác.`);
    const payload={
      name,
      type:attributes.type||'liability',
      currency_code:attributes.currency_code||'VND',
      liability_type:attributes.liability_type||'debt',
      liability_direction:attributes.liability_direction||'credit',
      interest:attributes.interest!=null?String(attributes.interest):'0',
      interest_period:attributes.interest_period||'monthly',
      active:attributes.active!==false,
      include_net_worth:attributes.include_net_worth!==false,
      ...(attributes.notes?{notes:attributes.notes}:{})
    };
    const result=await firefly(`/accounts/${id}`,{method:'PUT',body:JSON.stringify(payload)});
    clearProfileCaches();return json(res,200,{data:account(result.data)});
  }
  if(debtAccountMatch&&req.method==='DELETE'){
    const id=debtAccountMatch[1],current=await firefly(`/accounts/${id}`),attributes=current.data?.attributes||{};
    if(!isLiabilityAttributes(attributes))throw badRequest('Tài khoản này không phải tài khoản nợ / cho vay.');
    if(internalLoanLib.parseAccountMarker(attributes.notes))throw badRequest('Đây là sổ công nợ nội bộ gắn với hồ sơ thành viên, không xóa thủ công.');
    const txns=await firefly(`/accounts/${id}/transactions?limit=1`);
    const totalTxns=Number(txns.meta?.pagination?.total??(txns.data||[]).length)||0;
    if(totalTxns>0||Math.abs(Number(attributes.current_balance||0))>0.5){
      throw Object.assign(new Error(`Không thể xóa “${attributes.name}” vì đang có ${totalTxns>0?`${totalTxns} giao dịch`:'số dư'} liên quan. Hãy đổi tên trực tiếp, hoặc xóa các giao dịch liên quan trước rồi xóa.`),{status:409});
    }
    await firefly(`/accounts/${id}`,{method:'DELETE'});
    store.setDebtOverride(profileKey(),id,null,null);
    clearProfileCaches();res.writeHead(204);return res.end();
  }
  if (req.method === 'GET' && url.pathname === '/api/accounts') {
    const requested = url.searchParams.get('type');
    const data=await getAccounts(requested);
    return json(res,200,{data});
  }
  if (req.method === 'GET' && url.pathname === '/api/categories')return json(res,200,{data:groupMembers()?await groupCategoryList():await categoryList()});
  if(req.method==='GET'&&url.pathname==='/api/budgets'){
    const requested=url.searchParams.get('month'),month=validMonth(requested)?requested:todayLocal().slice(0,7);
    return json(res,200,{data:await getBudgets(month)});
  }
  if(req.method==='POST'&&url.pathname==='/api/budgets'){
    const input=await readJsonBody(req),name=String(input.name||'').trim().slice(0,100);
    if(!name)throw Object.assign(new Error('Tên ngân sách không được để trống.'),{status:400});
    const result=await firefly('/budgets',{method:'POST',body:JSON.stringify({name,active:true})});
    clearProfileCaches();return json(res,201,{data:{id:result.data?.id,name}});
  }
  const budgetMatch=url.pathname.match(/^\/api\/budgets\/(\d+)$/);
  if(budgetMatch&&req.method==='PUT'){
    const input=await readJsonBody(req),name=String(input.name||'').trim().slice(0,100);
    if(!name)throw Object.assign(new Error('Tên ngân sách không được để trống.'),{status:400});
    const payload={name};if(typeof input.active==='boolean')payload.active=input.active;
    const result=await firefly(`/budgets/${budgetMatch[1]}`,{method:'PUT',body:JSON.stringify(payload)});
    clearProfileCaches();return json(res,200,{data:{id:result.data?.id,name}});
  }
  if(budgetMatch&&req.method==='DELETE'){
    await firefly(`/budgets/${budgetMatch[1]}`,{method:'DELETE'});clearProfileCaches();res.writeHead(204);return res.end();
  }
  const budgetLimitMatch=url.pathname.match(/^\/api\/budgets\/(\d+)\/limit$/);
  if(budgetLimitMatch&&req.method==='PUT'){
    const budgetId=budgetLimitMatch[1],input=await readJsonBody(req),amount=Number(input.amount);
    const month=validMonth(input.month)?input.month:todayLocal().slice(0,7),start=`${month}-01`,end=monthEnd(month);
    if(!Number.isFinite(amount)||amount<0)throw Object.assign(new Error('Hạn mức không hợp lệ.'),{status:400});
    const existing=(await firefly(`/budgets/${budgetId}/limits?start=${start}&end=${end}`)).data||[];
    const current=existing.find(item=>String(item.attributes?.budget_id)===String(budgetId))||existing[0]||null;
    if(amount===0){if(current)await firefly(`/budgets/${budgetId}/limits/${current.id}`,{method:'DELETE'});clearProfileCaches();return json(res,200,{data:{budgetId,amount:0}})}
    const body=JSON.stringify({start,end,amount:String(amount)});
    const result=current
      ?await firefly(`/budgets/${budgetId}/limits/${current.id}`,{method:'PUT',body})
      :await firefly(`/budgets/${budgetId}/limits`,{method:'POST',body});
    clearProfileCaches();return json(res,200,{data:{budgetId,limitId:result.data?.id,amount}});
  }
  if(req.method==='GET'&&url.pathname==='/api/bills'){
    const requested=url.searchParams.get('month'),month=validMonth(requested)?requested:todayLocal().slice(0,7);
    return json(res,200,{data:await getBills(month)});
  }
  if(req.method==='POST'&&url.pathname==='/api/bills/run')return json(res,200,{data:{posted:await runDueBills()}});
  if(req.method==='POST'&&url.pathname==='/api/bills'){
    const input=await readJsonBody(req),rule=await billRuleInput(input);
    const result=await firefly('/bills',{method:'POST',body:JSON.stringify(billInput(input,rule))});
    clearProfileCaches();scheduleBillRun();return json(res,201,{data:{id:result.data?.id}});
  }
  const billMatch=url.pathname.match(/^\/api\/bills\/(\d+)$/);
  if(billMatch&&req.method==='PUT'){
    const input=await readJsonBody(req),current=(await firefly(`/bills/${billMatch[1]}`)).data?.attributes||{},rule=await billRuleInput(input,current.notes);
    const result=await firefly(`/bills/${billMatch[1]}`,{method:'PUT',body:JSON.stringify(billInput(input,rule))});
    clearProfileCaches();scheduleBillRun();return json(res,200,{data:{id:result.data?.id}});
  }
  if(billMatch&&req.method==='DELETE'){
    await firefly(`/bills/${billMatch[1]}`,{method:'DELETE'});clearProfileCaches();res.writeHead(204);return res.end();
  }
  if(req.method==='GET'&&url.pathname==='/api/search'){
    const query=String(url.searchParams.get('query')||'').trim().slice(0,200);
    if(query.length<2)throw Object.assign(new Error('Từ khóa tìm kiếm phải có ít nhất 2 ký tự.'),{status:400});
    const page=Math.min(200,Math.max(1,Number(url.searchParams.get('page'))||1));
    const result=await cached(`search:${query}:${page}`,15_000,()=>firefly(`/search/transactions?query=${encodeURIComponent(query)}&limit=50&page=${page}`),0);
    const groups=result.data||[],pagination=result.meta?.pagination||{};
    const data=groups.flatMap(group=>(group.attributes.transactions||[]).map(item=>transaction(group,item)));
    return json(res,200,{data,meta:{query,total:Number(pagination.total||data.length),page:Number(pagination.current_page||page),pages:Number(pagination.total_pages||1)}});
  }
  if (req.method === 'GET' && url.pathname === '/api/debt-report') {
    const requested=url.searchParams.get('period'),period=['all','year','12m'].includes(requested)?requested:'all',cacheKey=`${profileKey()}:${period}`,cached=debtReportCaches.get(cacheKey),refresh=url.searchParams.get('refresh')==='1';
    if(!refresh&&cached&&cached.expires>Date.now())return json(res,200,{data:cached.data});
    const reportGeneration=cacheGeneration(profileKey()),end=todayLocal(),startDate=new Date(`${end}T00:00:00Z`);
    if(period==='year')startDate.setUTCMonth(0,1);else if(period==='12m')startDate.setUTCFullYear(startDate.getUTCFullYear()-1);
    const start=period==='all'?'2000-01-01':startDate.toISOString().slice(0,10);
    const allLiabilities=await getAccounts('liabilities'),members=groupMembers(),memberIds=members?new Set(members.map(member=>member.id)):null;
    const internalAccounts=memberIds?allLiabilities.filter(item=>item.active&&internalLoanLib.isInternalInGroup(item,memberIds)):[];
    const accounts=allLiabilities.filter(item=>item.active&&(!memberIds||!internalLoanLib.isInternalInGroup(item,memberIds))),stats=new Map(accounts.map(item=>[String(item.id),{issued:0,settled:0}])),accountsById=new Map(accounts.map(item=>[String(item.id),item]));
    // Chỉ tải giao dịch của các tài khoản nợ (song song) thay vì toàn bộ lịch sử; bỏ trùng khi giao dịch nằm giữa hai tài khoản nợ.
    const seenJournals=new Set(),transactions=(await Promise.all(accounts.map(item=>getTransactions(start,end,item.id)))).flat().filter(item=>!seenJournals.has(item.journalId)&&seenJournals.add(item.journalId));
    // Xếp theo dấu số dư thực tế (dương: người khác nợ mình, âm: mình nợ) thay vì chiều lúc tạo tài khoản,
    // vì một tài khoản có thể đổi chiều, vd. thu hết khoản cho vay rồi đi vay lại từ cùng tài khoản.
    const side=item=>{const balance=Number(item.balance)||0;return balance>0?'credit':balance<0?'debit':item.liabilityDirection};
    for(const transaction of transactions){
      const amount=Number(transaction.amount)||0,source=accountsById.get(String(transaction.sourceId)),destination=accountsById.get(String(transaction.destinationId));
      if(source){const item=stats.get(String(source.id));if(side(source)==='credit')item.settled+=amount;else item.issued+=amount}
      if(destination){const item=stats.get(String(destination.id));if(side(destination)==='credit')item.issued+=amount;else item.settled+=amount}
    }
    // Tuổi nợ tính trên toàn bộ lịch sử (không theo bộ lọc kỳ): từng lần cho vay còn nợ được xếp nhóm 1/2/3, thu nợ trừ vào lần cho vay cũ nhất trước.
    const cfg=provision.settings(healthConfig),overrides=debtOverrides(),history=await getTransactions('2000-01-01',end),booked=new Map();
    for(const entry of provision.existingEntries(history))booked.set(entry.debtor,(booked.get(entry.debtor)||0)+entry.amount);
    const aging=new Map(accounts.map(item=>[String(item.id),provision.analyze(provision.timeline(item,history),end,provision.cfgFor(item,cfg),overrides.get(String(item.id))||null)]));
    // Diễn biến cuối 12 tháng gần nhất + hôm nay: phải thu theo nhóm tuổi nợ tại từng ngày (gồm cả khách nợ đã tất toán) và dự phòng đã ghi sổ đến ngày đó.
    const everyone=allLiabilities.filter(item=>!memberIds||!internalLoanLib.isInternalInGroup(item,memberIds)),entries=provision.existingEntries(history),timelines=everyone.map(item=>({item,events:provision.timeline(item,history),override:overrides.get(String(item.id))||null}));
    const trend=[...Array.from({length:12},(_,index)=>provision.monthEnd(provision.shiftMonth(end.slice(0,7),index-12))),end].map(date=>{
      const groups={1:0,2:0,3:0,5:0};
      for(const {item,events,override} of timelines){const analysis=provision.analyze(events,date,provision.cfgFor(item,cfg),override);for(const level of [1,2,3,5])groups[level]+=analysis.byLevel[level]}
      return {date,groups,booked:entries.filter(entry=>entry.date<=date).reduce((sum,entry)=>sum+entry.amount,0)};
    });
    const build=direction=>{
      const rows=accounts.filter(item=>side(item)===direction).map(item=>{
        const id=String(item.id),base={id:item.id,name:item.name,balance:Math.abs(Number(item.balance)||0),active:item.active,counterpartyProfileId:item.counterpartyProfileId||null,internal:Boolean(item.counterpartyProfileId),...(item.profileLabel?{profileLabel:item.profileLabel}:{}),...stats.get(id)};
        if(direction!=='credit')return base;
        const analysis=aging.get(id),override=overrides.get(id);
        return {...base,groups:analysis.byLevel,level:analysis.level,autoLevel:analysis.autoLevel,override:override?override.level:null,oldest:analysis.oldest,provision:analysis.provision,booked:booked.get(id)||0,excluded:provision.isExcluded(item,cfg)};
      }).sort((a,b)=>b.balance-a.balance),outstanding=rows.reduce((sum,item)=>sum+item.balance,0),settled=rows.reduce((sum,item)=>sum+item.settled,0),issued=rows.reduce((sum,item)=>sum+item.issued,0),total=Math.max(outstanding+settled,issued);
      const result={rows,outstanding,settled,issued,total,progress:total>0?Math.min(100,settled/total*100):0};
      if(direction==='credit'){
        const sumOf=pick=>rows.reduce((sum,item)=>sum+pick(item),0);
        Object.assign(result,{byLevel:{1:sumOf(item=>item.groups[1]),2:sumOf(item=>item.groups[2]),3:sumOf(item=>item.groups[3]),5:sumOf(item=>item.groups[5])},provision:sumOf(item=>item.provision),booked:sumOf(item=>item.booked),
          policy:{enabled:cfg.enabled,since:cfg.since,level2Months:cfg.level2Months,level3Months:cfg.level3Months,rates:cfg.rates},trend});
      }
      return result;
    };
    const internal=memberIds?internalLoanLib.reconcileGroupInternal(internalAccounts,new Map(members.map(member=>[member.id,contributorOf(member)]))):null;
    const data={period,start,end,lending:build('credit'),owing:build('debit'),internal};if(cacheGeneration(profileKey())===reportGeneration)debtReportCaches.set(cacheKey,{data,expires:Date.now()+5*60*1000});return json(res,200,{data});
  }
  if (req.method === 'GET' && url.pathname === '/api/dashboard') {
    const today=todayLocal(),month=validMonth(url.searchParams.get('month'))?url.searchParams.get('month'):today.slice(0,7),historyEnd=validDate(url.searchParams.get('historyEnd'))?url.searchParams.get('historyEnd'):today;
    const defaultStart=new Date(`${historyEnd}T00:00:00Z`);defaultStart.setUTCDate(defaultStart.getUTCDate()-29);
    const historyStart=validDate(url.searchParams.get('historyStart'))?url.searchParams.get('historyStart'):defaultStart.toISOString().slice(0,10);
    if(historyStart>historyEnd)throw Object.assign(new Error('Khoảng lịch sử không hợp lệ.'),{status:400});
    return json(res,200,{data:await getDashboard(month,historyStart,historyEnd)});
  }
  if (req.method === 'GET' && url.pathname === '/api/transactions') {
    const requestedStart=url.searchParams.get('start'), requestedEnd=url.searchParams.get('end'), month = /^\d{4}-\d{2}$/.test(url.searchParams.get('month')||'') ? url.searchParams.get('month') : todayLocal().slice(0,7);
    const monthEnd = new Date(`${month}-01T00:00:00Z`); monthEnd.setUTCMonth(monthEnd.getUTCMonth()+1); monthEnd.setUTCDate(0);
    const start=/^\d{4}-\d{2}-\d{2}$/.test(requestedStart||'')?requestedStart:`${month}-01`, end=/^\d{4}-\d{2}-\d{2}$/.test(requestedEnd||'')?requestedEnd:monthEnd.toISOString().slice(0,10);
    const accountId=/^\d+$/.test(url.searchParams.get('accountId')||'')?url.searchParams.get('accountId'):null;
    const data=await getTransactions(start,end,accountId);
    return json(res,200,{data});
  }
  if (req.method === 'GET' && url.pathname === '/api/cashflow') {
    const requested=url.searchParams.get('end'), endMonth=/^\d{4}-\d{2}$/.test(requested||'')?requested:todayLocal().slice(0,7);
    const count=Math.min(12,Math.max(1,Number(url.searchParams.get('months'))||12));
    return json(res,200,{data:await getCashflow(endMonth,count)});
  }
  if (req.method === 'POST' && url.pathname === '/api/transactions') {
    const input=await readJsonBody(req,1e6),txn=transactionInput(input);
    // Liên kết ngay với người trong sổ hiếu hỉ (chọn sẵn hoặc tạo mới): kiểm trước khi ghi để không tạo giao dịch rồi mới báo lỗi.
    let giftPerson=input.giftPersonId?store.giftPerson(Number(input.giftPersonId)):null;
    const giftName=String(input.giftPersonName||'').replace(/\s+/g,' ').trim().slice(0,80);
    const giftOwner=(input.giftPersonId||giftName)?giftBook(session):null;
    if(input.giftPersonId&&(!giftPerson||!giftOwner||giftPerson.ownerId!==giftOwner.id||!giftOwner.members.some(member=>member.id===profileKey())))throw badRequest('Không liên kết được với người này trong sổ hiếu hỉ.');
    if(!giftPerson&&giftName){
      if(!giftOwner||!giftOwner.members.some(member=>member.id===profileKey()))throw badRequest('Hồ sơ hiện tại không thuộc sổ hiếu hỉ.');
      const groupLabel=String(input.giftPersonGroup||'').trim().slice(0,80);
      const found=store.giftPeople(giftOwner.id).find(item=>giftsLib.plain(item.name)===giftsLib.plain(giftName)&&(!groupLabel||giftsLib.plain(item.groupLabel)===giftsLib.plain(groupLabel)));
      if(found)giftPerson=found;
      else{const personData=giftPersonInput({name:giftName,group:groupLabel});const createdId=store.upsertGiftPerson(giftOwner.id,personData);store.updateGiftPerson(createdId,personData);giftPerson=store.giftPerson(createdId)}
    }
    // Chi hộ (đồng thời ghi nhận cho vay): kiểm tra tài khoản nợ trước khi ghi bút toán chi tiêu.
    let lendTxn=null;
    if(input.uiType==='expense'&&input.reimburseDebtId){
      if(!input.sourceId)throw badRequest('Chi hộ cần có tài khoản nguồn.');
      const debts=await getAccounts('liabilities'),debt=debts.find(item=>String(item.id)===String(input.reimburseDebtId)&&item.active!==false);
      if(!debt)throw badRequest('Tài khoản đối tượng chi hộ không hợp lệ.');
      const reimburseAmount=input.reimburseAmount!==undefined&&input.reimburseAmount!==''&&input.reimburseAmount!==null?Number(input.reimburseAmount):Number(input.amount);
      if(!Number.isFinite(reimburseAmount)||reimburseAmount<=0||reimburseAmount>1e12)throw badRequest('Số tiền chi hộ không hợp lệ.');
      lendTxn=transactionInput({uiType:'lend',amount:reimburseAmount,date:input.date,description:String(input.reimburseDescription||`Chi hộ: ${input.description||input.category||'Giao dịch'}`).slice(0,255),sourceId:input.sourceId,destinationId:String(debt.id),notes:input.notes,origin:input.origin});
    }
    const result=await firefly('/transactions',{method:'POST',body:JSON.stringify({error_if_duplicate_hash:false,apply_rules:true,fire_webhooks:true,transactions:[txn]})});
    const journalId=result.data?.attributes?.transactions?.[0]?.transaction_journal_id;
    if(giftPerson&&journalId)store.linkGift({personId:giftPerson.id,profileId:profileKey(),journalId,transactionId:result.data.id,kind:'mung'});
    let lendTransactionId=null;
    if(lendTxn){
      const lendResult=await firefly('/transactions',{method:'POST',body:JSON.stringify({error_if_duplicate_hash:false,apply_rules:true,fire_webhooks:true,transactions:[lendTxn]})});
      lendTransactionId=lendResult.data?.id?String(lendResult.data.id):null;
    }
    clearProfileCaches();scheduleSponsorTopUp();
    return json(res,201,{data:{id:result.data?.id,journalId:journalId?String(journalId):null,giftLinked:Boolean(giftPerson&&journalId),giftPersonId:giftPerson?.id??null,lendTransactionId}});
  }
  if(req.method==='GET'&&url.pathname==='/api/capital-report'){const startDate=url.searchParams.get('start'),endDate=url.searchParams.get('end');return json(res,200,{data:await capitalReport(validDate(startDate)?startDate:'2000-01-01',validDate(endDate)?endDate:todayLocal())})}
  if(req.method==='GET'&&url.pathname==='/api/properties')return json(res,200,{data:await propertyOptions(session)});
  if(req.method==='GET'&&url.pathname==='/api/group/breakdown')return json(res,200,{data:await groupBreakdown()});
  if(req.method==='GET'&&url.pathname==='/api/fund/options')return json(res,200,{data:await fundOptions(session)});
  if(req.method==='POST'&&url.pathname==='/api/fund')return json(res,201,{data:await postFundTransfer(session,await readJsonBody(req))});
  if(req.method==='GET'&&url.pathname==='/api/fund/balance-plan')return json(res,200,{data:await fundBalancePlan(session)});
  if(req.method==='POST'&&url.pathname==='/api/fund/balance')return json(res,201,{data:await postFundBalance(session,await readJsonBody(req))});
  if(req.method==='GET'&&url.pathname==='/api/capital/options')return json(res,200,{data:await capitalOptions(session)});
  if(req.method==='POST'&&url.pathname==='/api/capital')return json(res,201,{data:await postCapital(session,await readJsonBody(req))});
  if(req.method==='GET'&&url.pathname==='/api/internal-loan/options')return json(res,200,{data:await internalLoanOptions(session)});
  if(req.method==='POST'&&url.pathname==='/api/internal-loan')return json(res,201,{data:await postInternalLoan(session,await readJsonBody(req))});
  const internalLoanMatch=url.pathname.match(/^\/api\/internal-loan\/(\d+)$/);
  if(internalLoanMatch&&req.method==='GET')return json(res,200,{data:await getInternalLoanDetail(session,internalLoanMatch[1])});
  if(internalLoanMatch&&req.method==='PUT')return json(res,200,{data:await updateInternalLoan(session,internalLoanMatch[1],await readJsonBody(req))});
  const transactionMatch=url.pathname.match(/^\/api\/transactions\/(\d+)$/);
  if(transactionMatch&&req.method==='GET'){if(groupMembers())throw badRequest('Xem chi tiết giao dịch theo id chỉ dùng trên một hồ sơ cụ thể.');const group=(await firefly(`/transactions/${transactionMatch[1]}`)).data,item=group?.attributes?.transactions?.[0];if(!item)throw notFound('Không tìm thấy giao dịch.');return json(res,200,{data:transaction(group,item)})}
  if(transactionMatch&&req.method==='PUT'){const leg=await capitalLeg(transactionMatch[1]);if(leg)throw Object.assign(new Error(leg.parsed.kind==='fund'?'Chuyển nội bộ gồm hai bút toán ở hai hồ sơ nên không sửa từng dòng. Hãy xóa rồi chuyển lại.':'Khoản Góp vốn gồm hai bút toán ở hai hồ sơ nên không sửa từng dòng. Hãy xóa rồi góp lại.'),{status:409});const loanLeg=await internalLoanLeg(transactionMatch[1]);if(loanLeg)throw Object.assign(new Error('Khoản vay nội bộ gồm hai bút toán ở hai hồ sơ nên không sửa từng dòng. Hãy xóa rồi ghi lại.'),{status:409});const input=await readJsonBody(req,1e6),journal=(await firefly(`/transactions/${transactionMatch[1]}`)).data?.attributes?.transactions?.[0],txn=journal?.type==='opening balance'?openingBalanceInput(input,journal):transactionInput(input,{existingCategory:journal?.category_name??null});const giftPerson=input.giftPersonId?store.giftPerson(Number(input.giftPersonId)):null,giftOwner=input.giftPersonId?giftBook(session):null;if(input.giftPersonId&&(!giftPerson||!giftOwner||giftPerson.ownerId!==giftOwner.id||!giftOwner.members.some(member=>member.id===profileKey())))throw badRequest('Không liên kết được với người này trong sổ hiếu hỉ.');const result=await firefly(`/transactions/${transactionMatch[1]}`,{method:'PUT',body:JSON.stringify({apply_rules:true,fire_webhooks:true,transactions:[txn]})});const jid=result.data?.attributes?.transactions?.[0]?.transaction_journal_id||journal?.transaction_journal_id;if(giftPerson&&jid)store.linkGift({personId:giftPerson.id,profileId:profileKey(),journalId:String(jid),transactionId:result.data?.id||transactionMatch[1],kind:'mung'});clearProfileCaches();scheduleSponsorTopUp();return json(res,200,{data:{id:result.data?.id,giftLinked:Boolean(giftPerson&&jid)}})}
  if(transactionMatch&&req.method==='DELETE'){const [leg,loanLeg]=await Promise.all([capitalLeg(transactionMatch[1]).catch(()=>null),internalLoanLeg(transactionMatch[1]).catch(()=>null)]);await firefly(`/transactions/${transactionMatch[1]}`,{method:'DELETE'});if(leg)await deleteCapitalPartner(leg).catch(error=>console.error(`Không xóa được chân còn lại của khoản hai chân (Góp vốn / Chuyển nội bộ): ${error.message}`));if(loanLeg)await deleteInternalLoanPartner(loanLeg).catch(error=>console.error(`Không xóa được chân còn lại của khoản vay nội bộ: ${error.message}`));clearProfileCaches();scheduleSponsorTopUp();res.writeHead(204);return res.end()}
  json(res,404,{message:'API không tồn tại.'});
}
// Chỉ phục vụ khi truy cập bằng tên máy cục bộ (chặn DNS rebinding) và chỉ nhận lệnh ghi do chính trang này gửi (chặn CSRF).
const allowedHosts=new Set((process.env.ALLOWED_HOSTS||'localhost,127.0.0.1,[::1]').split(',').map(item=>item.trim().toLowerCase()).filter(Boolean));
// Ghi (hoặc xem trước) một hồ sơ bồi thường: tìm hợp đồng sức khỏe theo số hợp đồng hoặc tên người được bảo hiểm, đổi tên quyền lợi thành id, rồi dùng đúng claimInput/claimChecks/limits của app.
// profileId: chỉ xét hợp đồng của hồ sơ này (người không phải chủ chỉ ghi được bồi thường cho hợp đồng của chính mình).
function recordInsuranceClaim(entry,{dryRun,profileId=null}){
  const norm=value=>String(value??'').normalize('NFC').trim().toLowerCase(),fail=message=>{throw badRequest(message)};
  const contracts=store.insuranceContracts().filter(item=>item.kind==='health'&&(!profileId||item.profileId===profileId)),ref=entry?.contract??entry?.contractId;
  if(ref===undefined||ref===null||ref==='')fail('Thiếu hợp đồng (số hợp đồng hoặc tên người được bảo hiểm).');
  const text=String(ref),byId=contracts.find(item=>String(item.id)===text),byName=contracts.filter(item=>norm(item.insured).includes(norm(text)));
  const contract=byId||(byName.length===1?byName[0]:null);
  if(!contract)fail(byName.length?`"${text}" khớp nhiều hợp đồng: ${byName.map(item=>`#${item.id} ${item.insured}`).join(', ')}. Dùng số hợp đồng.`:`Không tìm thấy hợp đồng sức khỏe "${text}".`);
  const claims=store.insuranceClaims(),claimLines=store.insuranceClaimLines(),benefits=store.insuranceBenefits().filter(item=>item.contractId===contract.id);
  const resolve=value=>{
    if(/^\d+$/.test(String(value))){const hit=benefits.find(item=>item.id===Number(value));if(!hit)fail(`Quyền lợi #${value} không thuộc hợp đồng #${contract.id}.`);return hit.id}
    const exact=benefits.filter(item=>norm(item.name)===norm(value));if(exact.length===1)return exact[0].id;
    const part=benefits.filter(item=>norm(item.name).includes(norm(value)));if(part.length===1)return part[0].id;
    fail(part.length?`Quyền lợi "${value}" khớp nhiều dòng: ${part.map(item=>`#${item.id} ${item.name}`).join(' | ')}.`:`Không có quyền lợi "${value}" trong hợp đồng #${contract.id}.`);
  };
  const lines=(Array.isArray(entry.lines)?entry.lines:[]).map(line=>({...line,benefitId:resolve(line.benefit??line.benefitId)}));
  const data=insuranceLib.claimInput({...entry,contractId:contract.id,lines},benefits);
  const existing=data.claimNo?claims.find(item=>item.contractId===contract.id&&item.claimNo===data.claimNo):null;
  const checks=insuranceLib.claimChecks(contract,benefits,data,claims,claimLines,existing?existing.id:null);
  const duplicate=claims.find(item=>item.contractId===contract.id&&item.id!==existing?.id&&item.treatmentDate===data.treatmentDate&&item.approved===data.approved&&item.facility===data.facility);
  if(duplicate)checks.push({level:'warn',text:`Có thể trùng hồ sơ #${duplicate.id} (cùng ngày khám, cơ sở và số tiền được duyệt). Nếu đúng là cùng một hồ sơ thì đừng ghi lại.`});
  let id=existing?existing.id:null;
  if(!dryRun)id=store.saveInsuranceClaim(id,data);
  const simClaims=claims.filter(item=>item.id!==existing?.id).concat([{id:id||-1,...data}]),simLines=claimLines.filter(line=>line.claimId!==existing?.id).concat(data.lines.map(line=>({claimId:id||-1,...line})));
  const touched=new Set(data.lines.flatMap(line=>{const benefit=benefits.find(item=>item.id===line.benefitId);return [benefit.id,benefit.poolId].filter(Boolean)}));
  const map=insuranceLib.limits(contract,benefits,simClaims.filter(item=>item.contractId===contract.id),simLines,data.treatmentDate);
  const after=benefits.filter(item=>item.limitType&&touched.has(item.id)).map(item=>({id:item.id,name:item.name,type:item.limitType,amount:item.amount,maxCount:item.maxCount,...map.get(item.id)}));
  return {contract:{id:contract.id,insured:contract.insured,name:contract.name,startDate:contract.startDate,endDate:contract.endDate},saved:!dryRun,id,updated:Boolean(existing),claim:{...data,lines:data.lines.map(line=>({...line,benefit:benefits.find(item=>item.id===line.benefitId)?.name}))},checks,after};
}
// ---- Cố vấn tài chính (advisor*.js) ----
// Cố vấn không có đường riêng tới dữ liệu: nó đọc lại chính các API ở trên (chỉ GET) bằng phiên đăng nhập của người hỏi, nên chủ/không chủ, hồ sơ, nhóm, hồ sơ quỹ riêng
// đều do code phân quyền sẵn có quyết định. Route này đứng TRƯỚC handleApi vì nó là POST nhưng không ghi dữ liệu nào, nên không bị chặn bởi quy tắc "hồ sơ tổng hợp chỉ để xem".
const advisorConfig=advisorLib.loadConfig(),proposalStore=advisorActions.createProposalStore(),attachmentStore=advisorFiles.createAttachmentStore();
// Tên đã biết để cố vấn CHE trước khi gửi câu hỏi cho bộ định tuyến (có thể là OpenRouter): tên mọi hồ sơ, tên mọi tài khoản / thẻ / khoản nợ đang có
// trong bộ nhớ đệm (mọi hồ sơ, kể cả hồ sơ người hỏi không xem được — danh sách chỉ dùng để che, không rời máy chủ), tên người trong sổ hiếu hỉ.
function routerNames(){
  const names=new Set(profiles.map(item=>item.name));
  for(const [key,entry] of dataCaches)if(/:accounts:/.test(key)&&Array.isArray(entry?.data))for(const item of entry.data){if(item?.name)names.add(item.name);for(const fund of item?.funds||[])if(fund?.name)names.add(fund.name)}
  try{for(const name of store.giftPeopleNames())names.add(name)}catch(error){console.error(`Không đọc được tên sổ hiếu hỉ để che: ${error.message}`)}
  return [...names];
}
// Một dòng nhật ký lúc khởi động: cố vấn đang gọi mô hình nào, dữ liệu có rời mạng riêng không (không in khóa).
console.log(advisorConfig.enabled?`Cố vấn AI: ${advisorConfig.provider} · model ${advisorConfig.model} · ${advisorLib.describeEndpoint(advisorConfig)} · chính sách dữ liệu ${advisorConfig.policy}${advisorConfig.decision.enabled?' · có bước định tuyến':''}`:`Cố vấn AI: tắt — ${advisorConfig.disabledReason}`);
const advisor=advisorLib.createAdvisor({config:advisorConfig,port,hostHeader:'localhost',proposalStore});
const advisorRunning=new Map(),ADVISOR_MAX_PARALLEL=4;
// Lưu lượt hỏi–đáp vào lịch sử của chính người hỏi. Lỗi lưu không bao giờ làm hỏng câu trả lời: chỉ ghi log và trả null.
const historyTitle=text=>{const line=String(text||'').replace(/\s+/g,' ').trim();return line.length>60?`${line.slice(0,59).trimEnd()}…`:line||'Cuộc trò chuyện'};
function saveAdvisorTurn({email,scope,conversationId,question,answer,attachments}){
  if(!advisorConfig.history.enabled||!scope||!answer?.text||!question)return null;
  try{
    const conversation=store.advisorConversationFor({id:conversationId,email,scopeId:scope.id,scopeName:scope.name,title:historyTitle(question)});
    store.appendAdvisorMessages(conversation.id,email,[
      {role:'user',content:question,extra:attachments?.length?{files:attachments.map(item=>item.name)}:{}},
      {role:'assistant',content:answer.text,extra:answer.scope?{scope:answer.scope}:{}}
    ]);
    return {id:conversation.id,created:conversation.created};
  }catch(error){console.error(`Không lưu được lịch sử cố vấn: ${error.message}`);return null}
}
// Giữ lịch sử đúng thời hạn: dọn khi khởi động rồi 6 giờ một lần; ADVISOR_HISTORY_DAYS=0 thì xóa sạch (tính năng đã tắt, không để dữ liệu cũ nằm lại).
function purgeAdvisorHistory(){
  try{
    const cutoff=advisorConfig.history.enabled?new Date(Date.now()-advisorConfig.history.days*86_400_000):new Date(Date.now()+60_000),removed=store.purgeAdvisorConversations(cutoff.toISOString());
    if(removed)console.log(`Đã dọn ${removed} cuộc trò chuyện cố vấn ${advisorConfig.history.enabled?`quá ${advisorConfig.history.days} ngày không hoạt động`:'(lịch sử đã tắt)'}.`);
  }catch(error){console.error(`Không dọn được lịch sử cố vấn: ${error.message}`)}
}
const readBodyLimited=(req,limit)=>readJsonBody(req,limit);
async function handleAdvisor(req,res,url,session){
  if(req.method==='GET'&&url.pathname==='/api/advisor/status')return json(res,200,{data:{enabled:advisorConfig.enabled,model:advisorConfig.enabled?advisorConfig.model:null,provider:advisorConfig.provider,policy:advisorConfig.policy,disabledReason:advisorConfig.disabledReason||null,decision:advisorConfig.decision.enabled?advisorConfig.decision.model:null,specialists:Object.entries(advisorLib.SPECIALISTS).map(([key,item])=>({key,title:item.title})),limits:advisorConfig.limits,history:advisorConfig.history}});
  // Lịch sử trò chuyện (lưu trên server theo email): chỉ trả cuộc của CHÍNH phiên này và của hồ sơ/nhóm đang chọn (đã được selectedProfile kiểm tra theo quyền xem),
  // nên đổi sang hồ sơ khác hay mất quyền xem hồ sơ thì cuộc cũ không lộ ra. Xóa luôn được phép, kể cả khi tính năng lưu đã tắt.
  if(url.pathname==='/api/advisor/conversations'||/^\/api\/advisor\/conversations\/[0-9a-f]{16}$/.test(url.pathname)){
    const scope=selectedProfile(req,session),conversationId=url.pathname.split('/')[4]||null;
    if(req.method==='GET'&&!conversationId)return json(res,200,{data:advisorConfig.history.enabled&&scope?store.advisorConversations(session.email,scope.id):[]});
    if(req.method==='GET'){
      const found=advisorConfig.history.enabled&&scope?store.advisorConversation(session.email,scope.id,conversationId):null;
      return found?json(res,200,{data:found}):json(res,404,{message:'Không tìm thấy cuộc trò chuyện (đã xóa hoặc thuộc hồ sơ khác).',code:'gone'});
    }
    if(req.method==='DELETE')return json(res,200,{data:{removed:conversationId?store.deleteAdvisorConversation(session.email,conversationId):store.deleteAdvisorConversationsOf(session.email)}});
    return json(res,405,{message:'Phương thức không được hỗ trợ.'});
  }
  // Tài liệu đính kèm (PDF/ảnh/văn bản, kể cả PDF có mật khẩu): đọc chữ ngay, giữ trong bộ nhớ vài giờ theo từng người dùng; mật khẩu không được lưu.
  if(req.method==='POST'&&url.pathname==='/api/advisor/attachments'){
    if(!advisorConfig.enabled)return json(res,503,{message:advisorConfig.disabledReason||'Cố vấn AI đang tắt.',code:'not_configured'});
    const input=await readBodyLimited(req,17_500_000);
    try{
      const result=await advisorFiles.extractFile({name:input.name,data:input.data,password:input.password});
      const item=attachmentStore.add(session.email,{...result,name:String(input.name||'tai-lieu').replace(/[\\/<>"]/g,'').slice(0,80)||'tai-lieu'});
      return json(res,201,{data:{id:item.id,name:item.name,kind:item.kind,pages:item.pages,chars:item.text.length,images:item.images.length,truncated:item.truncated}});
    }catch(error){
      if(error instanceof advisorFiles.FileError)return json(res,error.status,{message:error.message,code:error.code});
      throw error;
    }
  }
  const attachmentDelete=url.pathname.match(/^\/api\/advisor\/attachments\/([0-9a-f]{16})$/);
  if(attachmentDelete&&req.method==='DELETE')return json(res,200,{data:{removed:attachmentStore.remove(session.email,attachmentDelete[1])}});
  // Xác nhận hoặc bỏ một đề xuất ghi sổ. Ghi thật chạy bằng phiên của người bấm, qua API của app, nên app vẫn tự chặn nếu hồ sơ chỉ để xem hoặc mục chỉ dành cho chủ.
  const proposalAction=url.pathname.match(/^\/api\/advisor\/proposals\/([0-9a-f-]{36})\/(confirm|discard)$/);
  if(proposalAction&&req.method==='POST'){
    const proposal=proposalStore.get(proposalAction[1],session.email);
    if(!proposal||proposal.status!=='pending')return json(res,404,{message:'Đề xuất không còn (đã ghi, đã bỏ hoặc hết hạn). Hãy nhờ cố vấn lập lại.',code:'gone'});
    if(proposalAction[2]==='discard'){proposalStore.drop(proposal.id);return json(res,200,{data:{discarded:true}})}
    const input=await readBodyLimited(req,20_000),started=Date.now(),startedAt=new Date().toISOString();
    const writer=createAdvisorReader({port,cookieHeader:req.headers.cookie,hostHeader:'localhost'});
    let outcome;
    try{outcome=await advisorActions.executeProposal(proposal,input.include,writer)}
    catch(error){return json(res,error.status||400,{message:error.message,code:error.code||'bad_input'})}
    // Mục đã ghi bị gỡ khỏi đề xuất để bấm lại không ghi trùng; hết mục thì xóa đề xuất.
    const written=new Set(outcome.done.map(item=>item.index));
    proposal.items=proposal.items.filter((_,index)=>!written.has(index));
    if(!proposal.items.length||(!outcome.failed&&!proposal.items.some(item=>item.checked!==false)))proposalStore.drop(proposal.id);
    try{store.recordAdvisorTurn({email:session.email,scopeId:proposal.scopeId,startedAt,durationMs:Date.now()-started,status:outcome.failed?'write_partial':'write_ok',model:null,agents:['confirm'],tools:[{agent:'confirm',name:`write:${proposal.kind}`,scope:proposal.scopeName,ok:!outcome.failed,count:outcome.done.length}]})}catch(error){console.error(`Không ghi được nhật ký cố vấn: ${error.message}`)}
    // Ghi sổ xong thì thêm dòng xác nhận vào đúng cuộc trò chuyện đang mở (giống dòng giao diện tự thêm) để mở lại lịch sử vẫn thấy việc đã ghi.
    if(!outcome.failed&&advisorConfig.history.enabled&&/^[0-9a-f]{16}$/.test(String(input.conversationId||''))){
      try{store.appendAdvisorMessages(input.conversationId,session.email,[{role:'assistant',content:`✅ Đã ghi vào sổ ${outcome.done.length} mục của "${proposal.title}".`}])}catch(error){console.error(`Không lưu được lịch sử cố vấn: ${error.message}`)}
    }
    const remaining=proposalStore.get(proposal.id,session.email);
    return json(res,outcome.failed?207:200,{data:{...outcome,remaining:remaining?advisorActions.publicView(remaining):null}});
  }
  if(!(req.method==='POST'&&url.pathname==='/api/advisor/chat'))return json(res,404,{message:'Không tìm thấy.'});
  if(!advisorConfig.enabled)return json(res,503,{message:advisorConfig.disabledReason||'Cố vấn AI đang tắt.',code:'not_configured'});
  const email=session.email,input=await readBodyLimited(req,150_000);
  const hour=store.advisorUsageSince(email,new Date(Date.now()-3600_000).toISOString()),day=store.advisorUsageSince(email,new Date(Date.now()-24*3600_000).toISOString());
  if(hour.turns>=advisorConfig.limits.perHour)return json(res,429,{message:`Đã dùng hết ${advisorConfig.limits.perHour} câu hỏi trong giờ này. Hãy thử lại sau.`,code:'quota'});
  if(day.tokens>=advisorConfig.limits.tokensPerDay)return json(res,429,{message:'Đã dùng hết hạn mức AI của hôm nay. Hãy thử lại vào ngày mai.',code:'quota'});
  if(advisorRunning.has(email))return json(res,409,{message:'Cố vấn vẫn đang trả lời câu hỏi trước của bạn.',code:'busy'});
  if(advisorRunning.size>=ADVISOR_MAX_PARALLEL)return json(res,429,{message:'Cố vấn đang bận, hãy thử lại sau ít giây.',code:'busy'});
  let messages;try{messages=advisorLib.normalizeConversation(input.messages)}catch(error){return json(res,error.status||400,{message:error.message})}
  const attachments=attachmentStore.pick(session.email,input.attachments);
  const controller=new AbortController(),startedAt=new Date().toISOString(),started=Date.now(),profile=selectedProfile(req,session);
  advisorRunning.set(email,controller);
  res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store','X-Accel-Buffering':'no'});
  let finished=false;
  const emit=event=>{if(!res.writableEnded&&!res.destroyed)res.write(`${JSON.stringify(event)}\n`)};
  res.on('close',()=>{if(!finished)controller.abort()});
  const keepAlive=setInterval(()=>emit({type:'ping'}),15_000);
  let status='ok',usage={},trace={agents:[],tools:[]};
  try{
    const seenIds=new Set([...visibleProfiles(session),...sharedProfiles(session)].map(item=>item.id)),restrictedNames=profiles.filter(item=>!seenIds.has(item.id)).map(item=>item.name);
    const result=await advisor.ask({messages,today:todayLocal(),cookieHeader:req.headers.cookie,emit,signal:controller.signal,email,attachments,restrictedNames,knownNames:routerNames});
    usage=result.usage;trace=result.trace;
    const saved=saveAdvisorTurn({email,scope:profile,conversationId:typeof input.conversationId==='string'?input.conversationId:null,question:messages[messages.length-1].content,answer:result,attachments});
    emit({type:'done',conversation:saved?{id:saved.id,title:saved.created?historyTitle(messages[messages.length-1].content):null}:null,text:result.text,scope:result.scope,notice:result.notice||null,proposals:result.proposals||[],notices:result.notices||[],route:result.route||null,truncated:Boolean(result.truncated),usage:{input:usage.input,output:usage.output,cacheRead:usage.cacheRead},usd:Math.round(result.usd*10000)/10000});
  }catch(error){
    status=error.code||'error';usage=error.usage||usage;trace=error.trace||trace;
    if(status!=='aborted')console.error(`advisor (${email}): ${status}: ${error.message}`);
    emit({type:'error',message:error.message,code:status});
  }finally{
    finished=true;clearInterval(keepAlive);advisorRunning.delete(email);
    try{store.recordAdvisorTurn({email,scopeId:profile?.id||'',startedAt,durationMs:Date.now()-started,status,model:advisorConfig.model,usage,agents:trace.agents,tools:trace.tools})}catch(error){console.error(`Không ghi được nhật ký cố vấn: ${error.message}`)}
    res.end();
  }
}
function foreignRequestReason(req){
  const host=String(req.headers.host||'').toLowerCase();
  if(!allowedHosts.has(host.replace(/:\d+$/,'')))return 'Host không được phép.';
  if(['GET','HEAD'].includes(req.method))return null;
  if(req.headers.origin){let originHost='';try{originHost=new URL(req.headers.origin).host.toLowerCase()}catch{}if(originHost!==host)return 'Nguồn yêu cầu không hợp lệ.'}
  if(String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase()!=='application/json')return 'Yêu cầu ghi phải gửi dạng JSON.';
  return null;
}
// Chỉ phục vụ các file giao diện; mã nguồn server và file cấu hình trong cùng thư mục không bao giờ được tải về.
// Giao diện: có ETag (trình duyệt hỏi lại và nhận 304 nếu không đổi) và nén gzip; thư viện bên thứ ba đã ghim phiên bản nên cache vĩnh viễn.
const STATIC_FILES=new Map([['index.html','revalidate'],['style.css','revalidate'],['script.js','revalidate'],['goals.js','revalidate'],['goal-breakdown-ui.js','revalidate'],['gift-book-ui.js','revalidate'],['vendor/lucide-1.64.0.min.js','immutable'],['vendor/chart-4.6.1.umd.min.js','immutable'],['manifest.webmanifest','revalidate'],['sw.js','revalidate'],['icons/icon.svg','revalidate'],['icons/apple-touch-icon.png','revalidate'],['icons/icon-192.png','revalidate'],['icons/icon-512.png','revalidate'],['icons/icon-maskable-512.png','revalidate']]);
// App cài lên màn hình chính (Android / iPhone): trình duyệt lấy manifest, icon và service worker không kèm cookie nên phải tải được cả khi chưa đăng nhập
// (chỉ là logo và sw.js hiện trang "chưa kết nối", không có dữ liệu). sw.js ở gốc để có phạm vi cả app; Cache-Control no-cache nên bản mới có hiệu lực ngay.
const PUBLIC_FILES=new Set(['manifest.webmanifest','sw.js','icons/icon.svg','icons/apple-touch-icon.png','icons/icon-192.png','icons/icon-512.png','icons/icon-maskable-512.png']);
const staticCache=new Map();
function staticEntry(file){
  const modified=fs.statSync(file).mtimeMs,hit=staticCache.get(file);if(hit&&hit.modified===modified)return hit;
  const raw=fs.readFileSync(file),entry={modified,raw,gzip:zlib.gzipSync(raw,{level:9}),etag:`"${crypto.createHash('sha1').update(raw).digest('base64url').slice(0,24)}"`};
  staticCache.set(file,entry);return entry;
}
function serveLogin(res){res.writeHead(200,{...SECURITY_HEADERS,'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});fs.createReadStream(path.join(root,'login.html')).pipe(res)}
function serve(req, res, pathname) {
  let decoded;
  try{decoded=decodeURIComponent(pathname)}catch{return json(res,400,{message:'Đường dẫn không hợp lệ.'})}
  const relative=pathname==='/'?'index.html':decoded.replace(/^\/+/, '');
  const file=path.resolve(root,relative);
  if(!STATIC_FILES.has(relative)||!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()) return json(res,404,{message:'Không tìm thấy.'});
  const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.webmanifest':'application/manifest+json'},entry=staticEntry(file);
  const headers={...SECURITY_HEADERS,'Content-Type':types[path.extname(file)]||'application/octet-stream','ETag':entry.etag,'Vary':'Accept-Encoding','Cache-Control':STATIC_FILES.get(relative)==='immutable'?'public, max-age=31536000, immutable':'no-cache'};
  if(req.headers['if-none-match']===entry.etag){res.writeHead(304,headers);return res.end()}
  const gzip=acceptsGzip(req),body=gzip?entry.gzip:entry.raw;
  res.writeHead(200,{...headers,'Content-Length':body.length,...(gzip?{'Content-Encoding':'gzip'}:{})});res.end(req.method==='HEAD'?undefined:body);
}
// ----- Quên mật khẩu (xem /api/auth/forgot, /api/auth/reset, mailsink.js) -----
// smtp: tài khoản gửi thư thật (SMTP_*); MAIL_SINK_PORT: cổng hộp thư nội bộ trong mạng docker (Firefly gửi tới, KHÔNG mở ra ngoài);
// WALLET_PUBLIC_URL: địa chỉ app ví mở được từ mọi thiết bị (Tailscale) để dựng link; FIREFLY_HOST_HEADER: host trong APP_URL của Firefly.
const smtp=mailer.smtpConfig(),mailSinkPort=Number(process.env.MAIL_SINK_PORT)||0,walletPublicUrl=String(process.env.WALLET_PUBLIC_URL||'').replace(/\/$/,''),fireflyHostHeader=process.env.FIREFLY_HOST_HEADER||'localhost';
const forgotLimiters={address:auth.createFailureLimiter({max:5,windowMs:60*60_000}),email:auth.createFailureLimiter({max:3,windowMs:60*60_000}),reset:auth.createFailureLimiter({max:10,windowMs:15*60_000})};
// Link đặt lại do app ví gửi: lưu băm của mã + lúc gửi (app_settings 'reset_links'), quá 15 phút hoặc đã dùng thì từ chối.
const RESET_LINK_MS=15*60_000;
const resetLinks=()=>{const all=store.setting('reset_links')||{},now=Date.now();return Object.fromEntries(Object.entries(all).filter(([,at])=>now-at<=RESET_LINK_MS))};
const rememberResetLink=token=>store.saveSetting('reset_links',{...resetLinks(),[auth.hash(token)]:Date.now()});
const forgetResetLink=token=>{const all=resetLinks();delete all[auth.hash(token)];store.saveSetting('reset_links',all)};
// ----- Đăng nhập bằng mã Authenticator (TOTP, totp.js) -----
// Bật trong Cài đặt › Đăng nhập (đang đăng nhập; quét/nhập khóa rồi xác nhận một mã). Đăng nhập bằng email + mã 6 số CHỈ khi yêu cầu đến từ máy này,
// mạng nội bộ hoặc Tailscale và không qua proxy (totp.isLocalNetwork); từ nơi khác vẫn phải dùng mật khẩu. app_settings 'totp_logins' =
// {email: {secret, enabledAt, lastStep}} (lastStep chặn dùng lại một mã), 'totp_pending' = {email: {secret, at}} (khóa chờ xác nhận, 15 phút).
const totpLogins=()=>store.setting('totp_logins')||{};
// Thiết bị tin cậy cho đăng nhập bằng mã: lần đầu trên một thiết bị (mỗi trình duyệt; app cài trên màn hình chính có cookie riêng) phải đăng nhập
// bằng MẬT KHẨU; khi đó app gắn cookie homewallet_device (HttpOnly, SameSite=Strict, 400 ngày tính từ lần dùng cuối) với email đó. Đăng nhập bằng mã
// chỉ nhận khi thiết bị có cookie này của đúng email. "Đăng xuất mọi nơi" và đặt lại mật khẩu xóa các thiết bị của email.
// app_settings 'totp_devices' = {băm cookie: {email, at, lastUsedAt}} (chỉ lưu băm; quá 400 ngày không dùng thì bỏ; giữ tối đa 300 thiết bị gần nhất).
const DEVICE_COOKIE='homewallet_device',DEVICE_MS=400*24*3600_000;
const deviceCookie=(token,maxAgeSeconds)=>`${DEVICE_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
const trustedDevices=()=>{const now=Date.now();return Object.fromEntries(Object.entries(store.setting('totp_devices')||{}).filter(([,item])=>now-Date.parse(item.lastUsedAt||item.at)<=DEVICE_MS))};
const saveDevices=all=>store.saveSetting('totp_devices',Object.fromEntries(Object.entries(all).sort(([,a],[,b])=>Date.parse(b.lastUsedAt)-Date.parse(a.lastUsedAt)).slice(0,300)));
function deviceOf(req){const token=cookieValue(req,DEVICE_COOKIE);if(!/^[0-9a-f]{64}$/.test(token||''))return null;const key=auth.hash(token),item=trustedDevices()[key];return item?{key,...item}:null}
function rememberDevice(req,email){
  const all=trustedDevices(),old=deviceOf(req);if(old)delete all[old.key];   // cookie cũ (có thể của email khác) thay bằng cookie mới
  const token=auth.newSessionToken(),now=new Date().toISOString();
  all[auth.hash(token)]={email,at:now,lastUsedAt:now};saveDevices(all);
  return deviceCookie(token,DEVICE_MS/1000);
}
function touchDevice(device){const all=trustedDevices();if(!all[device.key])return;all[device.key].lastUsedAt=new Date().toISOString();saveDevices(all)}
function forgetDevicesOf(email){const all=trustedDevices();for(const [key,item] of Object.entries(all))if(item.email===email)delete all[key];saveDevices(all)}
const saveTotpLogin=(email,value)=>{const all=totpLogins();if(value)all[email]=value;else delete all[email];store.saveSetting('totp_logins',all)};
const totpPending=()=>{const all=store.setting('totp_pending')||{},now=Date.now();return Object.fromEntries(Object.entries(all).filter(([,item])=>now-item.at<=15*60_000))};
const codeLimiters={address:auth.createFailureLimiter({max:5,windowMs:15*60_000}),email:auth.createFailureLimiter({max:5,windowMs:15*60_000}),everyone:auth.createFailureLimiter({max:30,windowMs:15*60_000})};
const escapeHtml=text=>String(text).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
// Thư Firefly gửi vào hộp thư nội bộ: thư đặt lại mật khẩu → email tiếng Việt kèm link trang đặt lại của app ví; thư khác bỏ (chỉ ghi tiêu đề).
async function handleFireflyMail(message){
  const subject=mailSink.headerOf(message.raw,'Subject'),token=mailSink.resetTokenOf(message.raw);
  if(!token){console.log(`[mail-sink] Bỏ thư Firefly "${subject}" gửi ${message.to.join(', ')}`);return}
  for(const email of message.to){
    const link=`${walletPublicUrl}/#reset=${encodeURIComponent(token)}&email=${encodeURIComponent(email)}`;
    const text=`Xin chào,\n\nAi đó vừa yêu cầu đặt lại mật khẩu cho tài khoản ví Home Wallet (Firefly) dùng email ${email}.\nNếu đó là bạn, mở link dưới đây (cần đang bật Tailscale) để đặt mật khẩu mới. Link dùng được 15 phút và chỉ một lần:\n\n${link}\n\nNếu bạn không yêu cầu, hãy bỏ qua email này; mật khẩu hiện tại vẫn giữ nguyên.\n\nHome Wallet`;
    const html=`<div style="font-family:Inter,Arial,sans-serif;font-size:14px;line-height:1.6;color:#1f2937;max-width:520px"><p>Xin chào,</p><p>Ai đó vừa yêu cầu đặt lại mật khẩu cho tài khoản ví Home Wallet (Firefly) dùng email <b>${escapeHtml(email)}</b>.</p><p>Nếu đó là bạn, bấm nút dưới đây (cần đang bật Tailscale) để đặt mật khẩu mới. Link dùng được <b>15 phút</b> và chỉ một lần.</p><p><a href="${escapeHtml(link)}" style="display:inline-block;padding:11px 18px;background:#1a73e8;color:#fff;text-decoration:none;border-radius:8px;font-weight:600">Đặt mật khẩu mới</a></p><p style="color:#6b7280;font-size:12px">Hoặc mở link: ${escapeHtml(link)}</p><p>Nếu bạn không yêu cầu, hãy bỏ qua email này; mật khẩu hiện tại vẫn giữ nguyên.</p><p>Home Wallet</p></div>`;
    rememberResetLink(token);
    await mailer.sendMail(smtp,{to:email,subject:'Đặt lại mật khẩu ví Home Wallet',text,html});
    console.log(`[mail] Đã gửi link đặt lại mật khẩu tới ${email}`);
  }
}
const loginLimiters={address:auth.createFailureLimiter({max:5,windowMs:15*60_000}),everyone:auth.createFailureLimiter({max:30,windowMs:15*60_000}),email:auth.createFailureLimiter({max:2,windowMs:65_000})};
// Chưa đăng nhập: chỉ thấy trang đăng nhập; mọi thứ khác (API, mã giao diện) bị từ chối.
function denyAnonymous(req,res,url){
  if(['GET','HEAD'].includes(req.method)&&PUBLIC_FILES.has(url.pathname.replace(/^\/+/,'')))return serve(req,res,url.pathname);
  if(['GET','HEAD'].includes(req.method)&&(url.pathname==='/'||url.pathname==='/index.html'))return serveLogin(res);
  return json(res,401,{message:'Cần đăng nhập.',code:'unauthenticated'});
}
try{retireRunwayGoals()}catch(error){console.error(`Không chuyển được mục tiêu số tháng sống được sang báo cáo: ${error.message}`)}
http.createServer((req,res)=>{
  let url,session,profile;
  try{
    const rejected=foreignRequestReason(req);if(rejected)return json(res,403,{message:rejected});
    url=new URL(req.url,'http://localhost');
    session=currentSession(req);
    profile=selectedProfile(req,session);
  }catch(error){
    console.error(error.message);
    return json(res,error instanceof URIError||error instanceof TypeError?400:(error.status||500),{message:error instanceof URIError||error instanceof TypeError?'Yêu cầu không hợp lệ.':error.message});
  }
  requestContext.run({profileId:profile?.id||'none',token:profile?.group?null:(profile?.token||defaultToken),members:profile?.group?profile.members:null,session,memo:new Map()},async()=>{
    try{if(url.pathname.startsWith('/api/auth/'))await handleAuth(req,res,url,session);else if(!session)denyAnonymous(req,res,url);else if(url.pathname.startsWith('/api/advisor/'))await handleAdvisor(req,res,url,session);else if(url.pathname.startsWith('/api/'))await handleApi(req,res,url);else serve(req,res,url.pathname)}
    catch(error){console.error(error.message);if(!res.headersSent)json(res,error.status||500,{message:error instanceof SyntaxError?'JSON không hợp lệ.':error.message});else res.end()}
  });
}).listen(port,()=>{
  console.log(`Wallet UI listening on :${port}`);
  if(mailSinkPort){mailSink.startMailSink({port:mailSinkPort,onMessage:handleFireflyMail});console.log(`Hộp thư nội bộ cho Firefly: cổng ${mailSinkPort}${smtp?'':' (CHƯA cấu hình SMTP: không gửi được email đặt lại)'}`)}
  purgeAdvisorHistory();setInterval(purgeAdvisorHistory,6*3600_000).unref();
  setTimeout(snapshotProfiles,30_000);setInterval(snapshotProfiles,3*3600_000);
  // Giữ sẵn đệm nặng (tài khoản, toàn bộ lịch sử giao dịch qua báo cáo sức khỏe, thẻ) để lần mở trang đầu tiên sau khi khởi động hoặc để máy rảnh không phải chờ Firefly đọc lại.
  setTimeout(warmProfileCaches,1500);setInterval(warmProfileCaches,4*60_000);
  setTimeout(runBillsForAllProfiles,45_000);setInterval(runBillsForAllProfiles,30*60_000);
  // Tải trước loại hạng mục để lần mở "Thêm ghi chép" đầu tiên không phải chờ.
  for(const profile of profiles)requestContext.run({profileId:profile.id,token:profile.token},()=>categoryTypes()?.catch(error=>console.error(`Không tải trước được loại hạng mục (${profile.name}): ${error.message}`)));
});
