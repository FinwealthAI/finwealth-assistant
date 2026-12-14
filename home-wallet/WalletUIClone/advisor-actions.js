// Quyền NHẬP LIỆU của cố vấn: agent chỉ ĐỀ XUẤT (propose_*), không ghi. Đề xuất được giữ trong bộ nhớ của server tới khi chính người dùng bấm "Ghi vào sổ" trên giao diện;
// khi đó server gửi các yêu cầu ghi tới API của app bằng phiên đăng nhập của người đó, nên mọi quy tắc phân quyền ghi (nhóm tổng hợp chỉ xem, hồ sơ thành viên khác chỉ xem,
// bảo hiểm chỉ chủ tài khoản...) vẫn do server.js quyết định. Agent không tự chọn đường dẫn: đường dẫn và nội dung ghi do code ở đây dựng từ dữ liệu đã kiểm.
const crypto=require('crypto');
const cardLib=require('./card');
const goalsLib=require('./goals');
const {ReaderError,plain,maskIdentifiers}=require('./advisor-reader');

const TTL_MS=6*3600_000,MAX_ITEMS=200,MAX_PENDING_PER_USER=20,DEFAULT_CONCURRENCY=5;
const BULK_KINDS=new Set(['transactions','update_transactions','delete_transactions']);
const UI_TYPES=['expense','income','transfer','lend','borrow','collect','repay'];
const TYPE_LABEL={expense:'Chi',income:'Thu',transfer:'Chuyển khoản',lend:'Cho vay',borrow:'Đi vay',collect:'Thu nợ',repay:'Trả nợ'};
const FIRE_TYPE={expense:'withdrawal',lend:'withdrawal',repay:'withdrawal',income:'deposit',borrow:'deposit',collect:'deposit',transfer:'transfer'};
const bad=(message,code='bad_input')=>new ReaderError(message,400,code);
const money=value=>`${Math.round(Number(value)||0).toLocaleString('vi-VN')} đ`;
const day=value=>String(value||'').slice(0,10);
const clip=(value,max)=>String(value??'').replace(/\s+/g,' ').trim().slice(0,max);
const isDay=value=>/^\d{4}-\d{2}-\d{2}$/.test(String(value||''))&&!Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const addDays=(date,days)=>new Date(Date.parse(`${date}T00:00:00Z`)+days*86400000).toISOString().slice(0,10);

async function mapPool(list,limit,fn){
  const out=new Array(list.length);let cursor=0;
  const workers=Array.from({length:Math.min(limit,list.length)},async()=>{
    while(cursor<list.length){const i=cursor++;out[i]=await fn(list[i],i)}
  });
  await Promise.all(workers);
  return out;
}

function tokenSimilarity(a,b){
  const pa=plain(a),pb=plain(b);
  if(!pa||!pb)return {exact:false,jaccard:0,prefix:false};
  if(pa===pb)return {exact:true,jaccard:1,prefix:true};
  const ta=new Set(pa.split(' ').filter(Boolean)),tb=new Set(pb.split(' ').filter(Boolean));
  let inter=0;for(const token of ta)if(tb.has(token))inter++;
  const union=ta.size+tb.size-inter,jaccard=union?inter/union:0;
  const prefix=(ta.size>=2&&pb.startsWith(`${pa} `))||(tb.size>=2&&pa.startsWith(`${pb} `));
  return {exact:false,jaccard,prefix};
}
function duplicateLevel(entryDesc,entryCat,rowDesc,rowCat){
  const {exact,jaccard,prefix}=tokenSimilarity(entryDesc,rowDesc);
  const sameCat=Boolean(entryCat&&rowCat&&plain(entryCat)===plain(rowCat));
  if(exact||jaccard>=0.75)return 'likely_duplicate';
  if(sameCat&&(jaccard>=0.65||prefix))return 'likely_duplicate';
  if((!plain(entryDesc)||!plain(rowDesc))&&sameCat)return 'likely_duplicate';
  return 'same_day_same_amount';
}

// ---- Kho đề xuất (bộ nhớ, tự hết hạn; mất khi khởi động lại, người dùng chỉ cần hỏi lại) ----
function createProposalStore(){
  const map=new Map();
  const sweep=()=>{const now=Date.now();for(const [id,proposal] of map)if(now-proposal.createdAt>TTL_MS)map.delete(id)};
  return {
    add(proposal){
      sweep();
      const mine=[...map.values()].filter(item=>item.email===proposal.email&&item.status==='pending').sort((a,b)=>a.createdAt-b.createdAt);
      while(mine.length>=MAX_PENDING_PER_USER)map.delete(mine.shift().id);
      const id=crypto.randomUUID();map.set(id,{...proposal,id,createdAt:Date.now(),status:'pending'});return id;
    },
    get(id,email){sweep();const proposal=map.get(String(id));return proposal&&proposal.email===email?proposal:null},
    drop(id){map.delete(String(id))}
  };
}
// Bản gửi cho trình duyệt: không kèm nội dung yêu cầu ghi.
const publicView=proposal=>({id:proposal.id,kind:proposal.kind,title:proposal.title,scope:proposal.scopeName,warnings:proposal.warnings||[],findings:proposal.findings||[],items:proposal.items.map((item,index)=>({index,label:item.label,detail:item.detail||'',amount:item.amount??null,checked:item.checked!==false,duplicate:item.duplicate||null,flags:item.flags||[]}))});

// ---- Tiện ích chung ----
// Hồ sơ đích phải ghi được: không phải nhóm tổng hợp, không phải hồ sơ của thành viên khác chỉ xem.
async function writableScope(reader,requested){
  const id=await reader.resolveScope(requested,{write:true}),found=(await reader.scopes()).list.find(item=>item.id===id);
  if(!found||found.kind==='group'||found.readOnly)throw new ReaderError(`Đang chọn "${found?.name||requested}" ở chế độ chỉ xem (nhóm tổng hợp hoặc hồ sơ thành viên khác), không ghi được. Hãy chọn hồ sơ có readOnly: false (hồ sơ riêng hoặc hồ sơ chung gia đình).`,403,'read_only_scope');
  return found;
}
const apiError=error=>error instanceof ReaderError?error:Object.assign(new ReaderError(error.message,error.status||400,'bad_input'));
const resolveByName=(list,ref,label)=>{
  const text=String(ref??'').trim();
  if(!text)return null;
  const byId=list.find(item=>String(item.id)===text);if(byId)return byId;
  const exact=list.filter(item=>plain(item.name)===plain(text));if(exact.length===1)return exact[0];
  const part=list.filter(item=>plain(item.name).includes(plain(text)));if(part.length===1)return part[0];
  throw bad(part.length||exact.length?`${label} "${text}" khớp nhiều dòng: ${(exact.length?exact:part).slice(0,6).map(item=>`#${item.id} ${maskIdentifiers(item.name)}`).join(' | ')}. Dùng id.`:`Không có ${label.toLowerCase()} "${text}". Xem danh sách bằng get_accounts.`);
};
const findByNameOptional=(list,ref,label)=>{
  const text=String(ref??'').trim();
  if(!text)return null;
  const byId=list.find(item=>String(item.id)===text);if(byId)return byId;
  const exact=list.filter(item=>plain(item.name)===plain(text));if(exact.length===1)return exact[0];
  const part=list.filter(item=>plain(item.name).includes(plain(text)));if(part.length===1)return part[0];
  if(part.length||exact.length)throw bad(`${label} "${text}" khớp nhiều dòng: ${(exact.length?exact:part).slice(0,6).map(item=>`#${item.id} ${maskIdentifiers(item.name)}`).join(' | ')}. Dùng id.`);
  return null;
};

function buildCategoryIndex(categories,taxonomy,rules){
  // Hạng mục chuyển vốn (Chuyển nội bộ, Góp vốn...) chỉ làm bằng nút riêng của app; hạng mục vay/nợ phải ghi bằng uiType lend/borrow/collect/repay.
  const capital=new Set([...categories.filter(item=>item.capital).map(item=>plain(item.name)),'chuyen noi bo','gop von']);
  const debtCategories=new Set([...categories.filter(item=>item.debt).map(item=>plain(item.name)),...(rules.debt||[]).map(plain),'cho vay','di vay','thu no','tra no','du phong no phai thu']);
  // Chỉ hạng mục cha HỢP LỆ (máy chủ quyết, /api/category-rules: cây hạng mục + hạng mục đặc biệt như Bảo hiểm, Khấu hao...), không phải mọi tên đang có trong Firefly.
  const categoryNames=[...new Set([...(rules.parents||[]),...(rules.special||[])])].filter(name=>!capital.has(plain(name))&&!debtCategories.has(plain(name)));
  const children=new Map((taxonomy.categories||[]).map(item=>[plain(item.name),new Set((item.children||[]).map(child=>child.name))]));
  const childParent=new Map((taxonomy.categories||[]).flatMap(item=>(item.children||[]).map(child=>[plain(child.name),{parent:item.name,child:child.name}])));
  const aliasOf=new Map(Object.entries(rules.aliases||{}).map(([alias,target])=>[plain(alias),target]));
  return {capital,debtCategories,categoryNames,children,childParent,aliasOf};
}
function resolveCategory(rawCat,rawSub,at,index,warnings){
  const {capital,debtCategories,categoryNames,children,childParent,aliasOf}=index;
  let wanted=clip(rawCat,80),wantedSub=clip(rawSub,80);
  if(!wanted)return {category:'',subcategory:''};
  if(capital.has(plain(wanted)))throw bad(`${at}: hạng mục "${clip(wanted,40)}" dành cho chuyển nội bộ/góp vốn: hãy dùng nút "Chuyển nội bộ" hoặc "Góp vốn" của app, không ghi bằng đề xuất này.`);
  if(debtCategories.has(plain(wanted)))throw bad(`${at}: hạng mục "${clip(wanted,40)}" thuộc nghiệp vụ vay/nợ, KHÔNG ghi bằng expense/income. Hãy dùng uiType="lend" (cho vay), "borrow" (đi vay), "collect" (thu nợ) hoặc "repay" (trả nợ) kèm tài khoản nợ tương ứng (nếu người vay/cho vay mới chưa có trong sổ thì truyền createDebtIfMissing=true).`);
  const asChild=categoryNames.some(name=>plain(name)===plain(wanted))?null:childParent.get(plain(wanted));
  if(asChild){
    if(wantedSub&&plain(wantedSub)!==plain(asChild.child))throw bad(`${at}: "${asChild.child}" là hạng mục con của "${asChild.parent}", không đi kèm hạng mục con "${clip(wantedSub,40)}".`);
    warnings.push(`${at}: "${asChild.child}" là hạng mục con nên ghi thành "${asChild.parent} › ${asChild.child}".`);wanted=asChild.parent;wantedSub=asChild.child;
  }else if(aliasOf.has(plain(wanted))){warnings.push(`${at}: hạng mục cũ "${wanted}" ghi thành "${aliasOf.get(plain(wanted))}".`);wanted=aliasOf.get(plain(wanted))}
  if(debtCategories.has(plain(wanted)))throw bad(`${at}: hạng mục "${clip(wanted,40)}" thuộc nghiệp vụ vay/nợ, KHÔNG ghi bằng expense/income. Hãy dùng uiType="lend"/"borrow"/"collect"/"repay".`);
  const category=categoryNames.find(name=>plain(name)===plain(wanted))||'';
  if(!category)throw bad(`${at}: hạng mục "${clip(rawCat,40)}" không có sẵn trong danh sách hạng mục cha hợp lệ. Chọn một hạng mục cha trong get_categories (không tạo hạng mục mới, không dùng tên hạng mục cũ).`);
  let subcategory='';
  if(wantedSub){
    subcategory=[...(children.get(plain(category))||[])].find(name=>plain(name)===plain(wantedSub))||'';
    if(!subcategory)throw bad(`${at}: hạng mục con "${clip(wantedSub,40)}" không thuộc "${category}".`);
  }
  return {category,subcategory};
}

// ---- Đề xuất ghi giao dịch ----
async function proposeTransactions({reader,today,input,email}){
  const scope=await writableScope(reader,input.scope);
  const entries=Array.isArray(input.entries)?input.entries:[];
  if(!entries.length)throw bad('Danh sách entries trống.');
  if(entries.length>MAX_ITEMS)throw bad(`Tối đa ${MAX_ITEMS} khoản mỗi đề xuất; hãy chia nhỏ.`);
  const [assets,liabilities,categories,taxonomy,rules]=await Promise.all([reader.get('/api/accounts',{},scope.id),reader.get('/api/accounts',{type:'liabilities'},scope.id),reader.get('/api/categories',{},scope.id),reader.get('/api/category-taxonomy',{},scope.id),reader.get('/api/category-rules',{},scope.id)]);
  const assetList=assets.filter(item=>item.active!==false),debtList=liabilities.filter(item=>item.active!==false);
  const catIndex=buildCategoryIndex(categories,taxonomy,rules);
  const debtNamesText=debtList.map(item=>`#${item.id} ${maskIdentifiers(item.name)}`).join(', ')||'(chưa có)';
  const dates=entries.map(entry=>String(entry?.date||'')).filter(isDay).sort();
  const existing=dates.length?await reader.get('/api/transactions',{start:addDays(dates[0],-1),end:addDays(dates.at(-1),1)},scope.id):[];
  // Phần đang giữ chỗ cho mục tiêu trên từng ví (link một phần): đề xuất làm số dư xuống dưới phần đó thì gắn cờ nhắc (không bỏ chọn, không chặn).
  const reservations=await reader.get('/api/goals/reservations',{},scope.id).catch(()=>[]),outflow=new Map();
  const txItems=[],debtsToCreate=new Map(),seen=new Map(),warnings=[];
  for(const [index,entry] of entries.entries()){
    const at=`Khoản ${index+1}`,uiType=String(entry?.uiType||'');
    if(!UI_TYPES.includes(uiType))throw bad(`${at}: uiType phải là một trong ${UI_TYPES.join(', ')}.`);
    const date=String(entry.date||'');if(!isDay(date))throw bad(`${at}: ngày không hợp lệ (cần YYYY-MM-DD).`);
    if(date>today)throw bad(`${at}: ngày ${date} ở tương lai.`);
    const amount=Math.round(Number(entry.amount));if(!Number.isFinite(amount)||amount<=0||amount>1e12)throw bad(`${at}: số tiền phải là số nguyên dương (VND).`);
    const description=clip(entry.description,255)||`Giao dịch ${TYPE_LABEL[uiType].toLowerCase()}`;
    // Tài khoản nguồn/đích theo loại giao dịch (giống màn hình ghi chép của app).
    const wantsAsset={expense:'source',income:'destination',transfer:'both',lend:'source',borrow:'destination',collect:'destination',repay:'source'}[uiType];
    const wantsDebt={lend:'destination',borrow:'source',collect:'source',repay:'destination'}[uiType];
    let source=null,destination=null,pendingDebt=null;
    const asset=(ref,label)=>{const found=resolveByName(assetList,ref,label);if(!found)throw bad(`${at}: thiếu ${label.toLowerCase()}.`);return found};
    const resolveDebt=(ref,field,{allowCreateOverride=false,directionOverride=null}={})=>{
      const raw=String(ref??'').trim();
      if(!raw)throw bad(`${at}: thiếu trường ${field} (khoản nợ) cho giao dịch ${TYPE_LABEL[uiType]}. Khoản nợ đang có: ${debtNamesText}.`);
      const found=findByNameOptional(debtList,raw,'Khoản nợ');
      if(found)return {found,pending:null};
      const allowCreate=Boolean(entry.createDebtIfMissing??input.createDebtIfMissing);
      if(allowCreate&&(allowCreateOverride||['lend','borrow'].includes(uiType))){
        const inactiveMatch=liabilities.find(item=>item.active===false&&plain(item.name)===plain(raw));
        if(inactiveMatch)throw bad(`${at}: khoản nợ "${inactiveMatch.name}" đã có nhưng đang ngừng hoạt động.`);
        const debtName=clip(raw,100),debtKey=plain(debtName),direction=directionOverride||(uiType==='lend'?'credit':'debit');
        if(!debtsToCreate.has(debtKey))debtsToCreate.set(debtKey,{name:debtName,direction,key:debtKey});
        return {found:null,pending:{key:debtKey,name:debtName,field:field==='destination'||field==='reimburseFor'?'destinationId':'sourceId'}};
      }
      throw bad(`${at}: không thấy khoản nợ "${clip(raw,60)}" ở trường ${field}. Khoản nợ đang có: ${debtNamesText}.${allowCreateOverride||['lend','borrow'].includes(uiType)?' Có thể truyền createDebtIfMissing=true để tự đề xuất tạo khoản nợ mới.':''}`);
    };
    if(uiType==='expense')source=asset(entry.source,'Tài khoản nguồn');
    else if(uiType==='income')destination=asset(entry.destination,'Tài khoản nhận');
    else if(uiType==='transfer'){source=asset(entry.source,'Tài khoản nguồn');destination=asset(entry.destination,'Tài khoản đích');if(String(source.id)===String(destination.id))throw bad(`${at}: nguồn và đích trùng nhau.`)}
    else{
      if(wantsAsset==='source')source=asset(entry.source,'Tài khoản nguồn');else destination=asset(entry.destination,'Tài khoản nhận');
      if(wantsDebt==='destination'){const res=resolveDebt(entry.destination,'destination');destination=res.found;pendingDebt=res.pending}
      else{const res=resolveDebt(entry.source,'source');source=res.found;pendingDebt=res.pending}
    }
    let category='',subcategory='';
    if(['expense','income'].includes(uiType)&&clip(entry.category,80))({category,subcategory}=resolveCategory(entry.category,entry.subcategory,at,catIndex,warnings));
    // Đối tượng Sổ hiếu hỉ (cho khoản chi Lễ nghĩa): liên kết ngay khi ghi.
    let giftMeta=null;
    if(clip(entry.giftPerson,80)){
      if(uiType!=='expense')throw bad(`${at}: giftPerson chỉ dùng cho giao dịch chi tiêu (uiType="expense").`);
      const ref=clip(entry.giftPerson,80),idMatch=ref.match(/^#?(\d+)$/);
      const lookup=await reader.get('/api/gifts/lookup',{name:idMatch?'':ref},scope.id).catch(()=>({people:[]}));
      const people=lookup?.people||[];
      let hit=idMatch?people.find(person=>String(person.id)===idMatch[1]):null;
      if(!hit&&!idMatch){
        const exact=people.filter(person=>plain(person.name)===plain(ref));
        if(exact.length===1)hit=exact[0];
        else if(people.length===1)hit=people[0];
        else if(people.length>1)throw bad(`${at}: đối tượng Sổ hiếu hỉ "${ref}" khớp nhiều người: ${people.slice(0,6).map(person=>`#${person.id} ${person.name}${person.group?` (${person.group})`:''}`).join(' | ')}. Dùng tên đầy đủ hoặc #id.`);
      }
      if(hit)giftMeta={giftPersonId:hit.id,label:`Sổ hiếu hỉ: ${hit.name}`};
      else if(Boolean(entry.createGiftPersonIfMissing??input.createGiftPersonIfMissing)&&!idMatch)giftMeta={giftPersonName:ref,label:`Sổ hiếu hỉ: ${ref} (tạo mới)`};
      else throw bad(`${at}: không thấy đối tượng "${ref}" trong Sổ hiếu hỉ. Dùng tra_so_hieu_hi để kiểm tra hoặc truyền createGiftPersonIfMissing=true để tự tạo mới.`);
    }
    // Chi hộ (expense + đồng thời ghi nhận cho vay): tạo thêm bút toán lend đi kèm.
    let reimburse=null;
    if(clip(entry.reimburseFor,80)){
      if(uiType!=='expense')throw bad(`${at}: reimburseFor (chi hộ) chỉ dùng cho giao dịch chi tiêu (uiType="expense").`);
      const rAmount=entry.reimburseAmount!==undefined?Math.round(Number(entry.reimburseAmount)):amount;
      if(!Number.isFinite(rAmount)||rAmount<=0||rAmount>1e12)throw bad(`${at}: reimburseAmount phải là số nguyên dương (VND).`);
      const res=resolveDebt(entry.reimburseFor,'reimburseFor',{allowCreateOverride:true,directionOverride:'credit'});
      reimburse={debt:res.found,pending:res.pending,amount:rAmount};
    }
    // Nghi trùng 2 mức: likely_duplicate (bỏ chọn sẵn) vs same_day_same_amount (giữ chọn, chỉ cảnh báo nhẹ).
    const kind=FIRE_TYPE[uiType];
    const candidates=existing.filter(row=>day(row.date)===date&&Math.round(Number(row.amount))===amount&&row.type===kind&&(!source||!row.sourceId||String(row.sourceId)===String(source.id))&&(!destination||!row.destinationId||String(row.destinationId)===String(destination.id))&&!pendingDebt);
    let dup=null;
    for(const row of candidates){
      const level=duplicateLevel(description,category,row.description,row.category);
      if(!dup||level==='likely_duplicate'){dup={level,row};if(level==='likely_duplicate')break}
    }
    const signature=`${date}|${amount}|${uiType}|${source?.id||''}|${destination?.id||''}|${pendingDebt?.key||''}`;
    const prior=seen.get(signature)||[];
    let batchLevel=null;
    for(const prev of prior){
      const level=duplicateLevel(description,category,prev.description,prev.category);
      if(!batchLevel||level==='likely_duplicate'){batchLevel=level;if(level==='likely_duplicate')break}
    }
    prior.push({description,category});seen.set(signature,prior);
    const flags=[];
    if(dup?.level==='likely_duplicate')flags.push(`Có thể trùng giao dịch #${dup.row.id} "${clip(dup.row.description,40)}" đã có trong sổ`);
    else if(dup?.level==='same_day_same_amount')flags.push(`Cùng ngày, cùng số tiền với giao dịch #${dup.row.id} "${clip(dup.row.description,40)}" (vẫn giữ chọn)`);
    if(batchLevel==='likely_duplicate')flags.push('Giống hệt một khoản khác trong đề xuất này');
    else if(batchLevel==='same_day_same_amount')flags.push('Cùng ngày và số tiền với một khoản khác trong đề xuất này');
    if(source&&['expense','transfer','lend','repay'].includes(uiType)&&assetList.includes(source)){
      const spent=(outflow.get(String(source.id))||0)+amount;outflow.set(String(source.id),spent);
      const warning=goalsLib.spendWarning({accountName:maskIdentifiers(source.name),balance:Number(source.balance)||0,amount:spent,reserved:(reservations||[]).find(item=>String(item.accountId)===String(source.id))});
      if(warning)flags.push(warning.text);
    }
    const srcLabel=source?maskIdentifiers(source.name):pendingDebt?.field==='sourceId'?`${pendingDebt.name} (tạo mới)`:(uiType==='income'?'Thu nhập khác':'');
    const dstLabel=destination?maskIdentifiers(destination.name):pendingDebt?.field==='destinationId'?`${pendingDebt.name} (tạo mới)`:(uiType==='expense'?'chi tiêu khác':'');
    const route=[srcLabel,dstLabel].filter(Boolean).join(' → ');
    const likelyDup=dup?.level==='likely_duplicate'||batchLevel==='likely_duplicate';
    txItems.push({
      label:`${date} · ${TYPE_LABEL[uiType]} ${money(amount)} · ${description}`,detail:[category&&(subcategory?`${category} › ${subcategory}`:category),route,giftMeta?.label].filter(Boolean).join(' · '),amount,flags,
      checked:!likelyDup,duplicate:dup?{level:dup.level,id:dup.row.id,description:clip(dup.row.description,60)}:null,
      ...(pendingDebt?{needsDebtRef:{key:pendingDebt.key,field:pendingDebt.field,name:pendingDebt.name}}:{}),
      action:{path:'/api/transactions',body:{uiType,amount,date,description,category:category||null,subcategory:subcategory||null,sourceId:source?String(source.id):'',destinationId:destination?String(destination.id):'',sourceName:uiType==='income'?'Thu nhập khác':'',destinationName:uiType==='expense'?'chi tiêu khác':'',tags:[],notes:clip(entry.note,200),origin:'ai',...(giftMeta?.giftPersonId?{giftPersonId:giftMeta.giftPersonId}:{}),...(giftMeta?.giftPersonName?{giftPersonName:giftMeta.giftPersonName}:{})}}
    });
    if(reimburse){
      const rDstLabel=reimburse.debt?maskIdentifiers(reimburse.debt.name):`${reimburse.pending.name} (tạo mới)`;
      txItems.push({
        label:`${date} · Cho vay (chi hộ) ${money(reimburse.amount)} · Chi hộ: ${description}`,
        detail:`${maskIdentifiers(source.name)} → ${rDstLabel}`,amount:reimburse.amount,flags:[],checked:!likelyDup,duplicate:null,
        ...(reimburse.pending?{needsDebtRef:{key:reimburse.pending.key,field:'destinationId',name:reimburse.pending.name}}:{}),
        action:{path:'/api/transactions',body:{uiType:'lend',amount:reimburse.amount,date,description:clip(`Chi hộ: ${description}`,255),category:null,subcategory:null,sourceId:String(source.id),destinationId:reimburse.debt?String(reimburse.debt.id):'',sourceName:'',destinationName:'',tags:[],notes:clip(entry.note,200),origin:'ai'}}
      });
    }
  }
  const debtItems=[...debtsToCreate.values()].map(item=>({
    label:`Tạo khoản nợ mới "${item.name}" (${item.direction==='credit'?'người khác nợ mình':'mình nợ người khác'})`,
    detail:'Tài khoản công nợ mới (lãi 0%, không số dư đầu kỳ)',amount:null,flags:[],checked:true,createsDebtKey:item.key,
    action:{path:'/api/debt-accounts',body:{name:item.name,direction:item.direction}}
  }));
  const items=[...debtItems,...txItems];
  const flagged=txItems.filter(item=>!item.checked).length;
  const mild=txItems.filter(item=>item.checked&&item.duplicate?.level==='same_day_same_amount').length;
  if(flagged)warnings.push(`${flagged} khoản nghi trùng đã được bỏ chọn sẵn; người dùng quyết định.`);
  if(mild)warnings.push(`${mild} khoản cùng ngày và số tiền với giao dịch khác nhưng khác diễn giải/hạng mục (vẫn giữ chọn).`);
  if(debtItems.length)warnings.push(`Sẽ tạo ${debtItems.length} tài khoản công nợ mới trước khi ghi giao dịch: ${[...debtsToCreate.values()].map(item=>item.name).join(', ')}.`);
  const proposal={email,kind:'transactions',title:`Ghi ${txItems.length} giao dịch vào "${scope.name}"`,scopeId:scope.id,scopeName:scope.name,items,warnings};
  const renamed=warnings.filter(text=>/ghi thành/.test(text));
  const flaggedPreview=txItems.filter(item=>!item.checked).slice(0,15).map(item=>`${item.label} (${item.flags[0]})`).join('; ');
  return {proposal,text:`Đã lập đề xuất ghi ${txItems.length} giao dịch (tổng ${money(txItems.reduce((total,item)=>total+item.amount,0))})${debtItems.length?` kèm tạo ${debtItems.length} khoản nợ mới`:''} vào hồ sơ "${scope.name}". ${renamed.length?`Đã chỉnh hạng mục: ${renamed.map(text=>text.replace(/\.$/,'')).join('; ')}. `:''}${flagged?`${flagged} khoản nghi trùng sổ nên bỏ chọn sẵn: ${flaggedPreview}${flagged>15?'; ...':''}. `:''}Chưa ghi gì: người dùng phải xem bảng đề xuất và bấm "Ghi vào sổ".`};
}

// ---- Đề xuất sửa giao dịch hàng loạt theo id ----
const SOURCE_TAG_PREFIX='homewallet-source:',PROPERTY_TAG_PREFIX='homewallet-property:';
function inferUiType(tx){
  const tags=Array.isArray(tx.tags)?tx.tags.map(String):[];
  for(const kind of ['lend','borrow','collect','repay'])if(tags.includes(`wallet-ui:${kind}`))return kind;
  if(tx.type==='withdrawal')return 'expense';
  if(tx.type==='deposit')return 'income';
  return 'transfer';
}
async function proposeUpdateTransactions({reader,today,input,email}){
  const scope=await writableScope(reader,input.scope);
  const updates=Array.isArray(input.updates)?input.updates:[];
  if(!updates.length)throw bad('Danh sách updates trống.');
  if(updates.length>MAX_ITEMS)throw bad(`Tối đa ${MAX_ITEMS} giao dịch mỗi đề xuất; hãy chia nhỏ.`);
  const seenIds=new Set();
  for(const [index,entry] of updates.entries()){
    const id=String(entry?.id||'').trim();
    if(!/^\d+$/.test(id))throw bad(`Mục ${index+1}: id giao dịch không hợp lệ.`);
    if(seenIds.has(id))throw bad(`Giao dịch #${id} bị lặp trong cùng đề xuất.`);
    seenIds.add(id);
  }
  const [assets,liabilities,categories,taxonomy,rules,fetched]=await Promise.all([
    reader.get('/api/accounts',{},scope.id),reader.get('/api/accounts',{type:'liabilities'},scope.id),
    reader.get('/api/categories',{},scope.id),reader.get('/api/category-taxonomy',{},scope.id),reader.get('/api/category-rules',{},scope.id),
    mapPool(updates,DEFAULT_CONCURRENCY,entry=>reader.get(`/api/transactions/${String(entry.id).trim()}`,{},scope.id))
  ]);
  const assetList=assets.filter(item=>item.active!==false),debtList=liabilities.filter(item=>item.active!==false);
  const catIndex=buildCategoryIndex(categories,taxonomy,rules);
  const items=[],warnings=[];
  updates.forEach((entry,index)=>{
    const tx=fetched[index],id=String(entry.id).trim(),at=`Giao dịch #${id}`;
    if(!tx)throw bad(`${at}: không tìm thấy trong hồ sơ "${scope.name}".`);
    if(tx.capital)throw bad(`${at}: khoản chuyển nội bộ/góp vốn hai chân không sửa từng dòng được; hãy xóa rồi tạo lại.`);
    const uiType=inferUiType(tx);
    const changes=[];
    let date=day(tx.date);
    if(entry.date!==undefined){
      if(!isDay(entry.date))throw bad(`${at}: ngày không hợp lệ (cần YYYY-MM-DD).`);
      if(entry.date>today)throw bad(`${at}: ngày ${entry.date} ở tương lai.`);
      if(entry.date!==date)changes.push(`ngày: ${date} → ${entry.date}`);
      date=entry.date;
    }
    let amount=Math.round(Number(tx.amount));
    if(entry.amount!==undefined){
      const next=Math.round(Number(entry.amount));
      if(!Number.isFinite(next)||next<=0||next>1e12)throw bad(`${at}: số tiền phải là số nguyên dương (VND).`);
      if(next!==amount)changes.push(`số tiền: ${money(amount)} → ${money(next)}`);
      amount=next;
    }
    let description=String(tx.description||'');
    if(entry.description!==undefined){
      const next=clip(entry.description,255);
      if(!next)throw bad(`${at}: diễn giải không được trống.`);
      if(next!==description)changes.push(`diễn giải: "${clip(description,40)}" → "${clip(next,40)}"`);
      description=next;
    }
    let notes=String(tx.notes||'');
    if(entry.note!==undefined){
      const next=clip(entry.note,200);
      if(next!==notes)changes.push(`ghi chú cập nhật`);
      notes=next;
    }
    let sourceId=tx.sourceId?String(tx.sourceId):'',sourceName=tx.sourceName||'';
    let destinationId=tx.destinationId?String(tx.destinationId):'',destinationName=tx.destinationName||'';
    const wantsDebt={lend:'destination',borrow:'source',collect:'source',repay:'destination'}[uiType];
    if(entry.source!==undefined){
      const list=wantsDebt==='source'?debtList:assetList;
      const found=resolveByName(list,entry.source,wantsDebt==='source'?'Khoản nợ':'Tài khoản nguồn');
      if(String(found.id)!==sourceId)changes.push(`nguồn: ${maskIdentifiers(sourceName||sourceId)} → ${maskIdentifiers(found.name)}`);
      sourceId=String(found.id);sourceName='';
    }
    if(entry.destination!==undefined){
      const list=wantsDebt==='destination'?debtList:assetList;
      const found=resolveByName(list,entry.destination,wantsDebt==='destination'?'Khoản nợ':'Tài khoản đích');
      if(String(found.id)!==destinationId)changes.push(`đích: ${maskIdentifiers(destinationName||destinationId)} → ${maskIdentifiers(found.name)}`);
      destinationId=String(found.id);destinationName='';
    }
    if(uiType==='transfer'&&sourceId&&sourceId===destinationId)throw bad(`${at}: nguồn và đích trùng nhau.`);
    let category=tx.category||'',subcategory=tx.subcategory||'';
    if(entry.category!==undefined||entry.subcategory!==undefined){
      if(!['expense','income'].includes(uiType))throw bad(`${at}: chỉ giao dịch thu/chi mới đổi hạng mục.`);
      const nextCatRaw=entry.category!==undefined?entry.category:category;
      const keepSub=entry.category!==undefined&&entry.subcategory===undefined
        ?(catIndex.children.get(plain(nextCatRaw))?.has(subcategory)?subcategory:''):entry.subcategory;
      const resolved=resolveCategory(nextCatRaw,entry.subcategory!==undefined?entry.subcategory:keepSub,at,catIndex,warnings);
      const beforeCat=category?(subcategory?`${category} › ${subcategory}`:category):'(trống)';
      const afterCat=resolved.category?(resolved.subcategory?`${resolved.category} › ${resolved.subcategory}`:resolved.category):'(trống)';
      if(beforeCat!==afterCat)changes.push(`hạng mục: ${beforeCat} → ${afterCat}`);
      category=resolved.category;subcategory=resolved.subcategory;
    }
    if(!changes.length)throw bad(`${at}: chưa có trường nào thay đổi so với dữ liệu hiện tại.`);
    const tags=Array.isArray(tx.tags)?tx.tags.map(String):[];
    const origin=(tags.find(t=>t.startsWith(SOURCE_TAG_PREFIX))||'').slice(SOURCE_TAG_PREFIX.length)||undefined;
    const propertyId=(tags.find(t=>t.startsWith(PROPERTY_TAG_PREFIX))||'').slice(PROPERTY_TAG_PREFIX.length)||undefined;
    items.push({
      label:`Sửa #${id} · ${day(tx.date)} · ${money(tx.amount)} · ${clip(tx.description,60)}`,
      detail:changes.join(' · '),amount,checked:true,flags:[],
      action:{method:'PUT',path:`/api/transactions/${id}`,body:{uiType,journalId:tx.journalId,amount,date,description,category:category||null,subcategory:subcategory||null,sourceId,destinationId,sourceName:sourceId?'':sourceName,destinationName:destinationId?'':destinationName,tags,budgetId:tx.budgetId||'',billId:tx.billId||'',notes,...(origin?{origin}:{}),...(propertyId?{propertyId}:{})}}
    });
  });
  const proposal={email,kind:'update_transactions',title:`Sửa ${items.length} giao dịch trong "${scope.name}"`,scopeId:scope.id,scopeName:scope.name,items,warnings};
  return {proposal,text:`Đã lập đề xuất sửa ${items.length} giao dịch trong hồ sơ "${scope.name}". Chưa sửa gì: người dùng phải xem bảng đề xuất và bấm "Ghi vào sổ".`};
}

// ---- Đề xuất xóa giao dịch theo id ----
async function proposeDeleteTransactions({reader,input,email}){
  const scope=await writableScope(reader,input.scope);
  const rawIds=Array.isArray(input.ids)?input.ids:[];
  if(!rawIds.length)throw bad('Danh sách ids trống.');
  if(rawIds.length>MAX_ITEMS)throw bad(`Tối đa ${MAX_ITEMS} giao dịch mỗi đề xuất; hãy chia nhỏ.`);
  const ids=[...new Set(rawIds.map(item=>String(item||'').trim()))];
  for(const id of ids)if(!/^\d+$/.test(id))throw bad(`Id giao dịch "${id}" không hợp lệ.`);
  const fetched=await mapPool(ids,DEFAULT_CONCURRENCY,id=>reader.get(`/api/transactions/${id}`,{},scope.id));
  const items=[],warnings=[];
  ids.forEach((id,index)=>{
    const tx=fetched[index];
    if(!tx)throw bad(`Không tìm thấy giao dịch #${id} trong hồ sơ "${scope.name}".`);
    const route=[tx.sourceName?maskIdentifiers(tx.sourceName):'',tx.destinationName?maskIdentifiers(tx.destinationName):''].filter(Boolean).join(' → ');
    const cat=tx.category?(tx.subcategory?`${tx.category} › ${tx.subcategory}`:tx.category):'';
    const flags=tx.capital?['Khoản chuyển nội bộ/góp vốn hai chân: xóa sẽ xóa cả chân đối ứng ở hồ sơ còn lại']:[];
    items.push({
      label:`Xóa #${id} · ${day(tx.date)} · ${money(tx.amount)} · ${clip(tx.description,80)}`,
      detail:[cat,route].filter(Boolean).join(' · '),amount:Math.round(Number(tx.amount)||0),checked:true,flags,
      action:{method:'DELETE',path:`/api/transactions/${id}`}
    });
  });
  if(items.some(item=>item.flags.length))warnings.push('Có khoản chuyển nội bộ/góp vốn hai chân: xác nhận sẽ xóa cả hai bên.');
  const proposal={email,kind:'delete_transactions',title:`Xóa ${items.length} giao dịch trong "${scope.name}"`,scopeId:scope.id,scopeName:scope.name,items,warnings};
  return {proposal,text:`Đã lập đề xuất XÓA ${items.length} giao dịch (tổng ${money(items.reduce((total,item)=>total+item.amount,0))}) trong hồ sơ "${scope.name}". Chưa xóa gì: người dùng phải xem danh sách và bấm "Ghi vào sổ".`};
}

// ---- Sao kê thẻ tín dụng ----
async function locateCard({reader,scope,statement,ref}){
  const data=await reader.get('/api/cards',{},scope.id),cards=(data.cards||[]).filter(card=>card.active!==false);
  const text=String(ref??'').trim();
  let pick=text?cards.filter(card=>String(card.id)===text||plain(card.name).includes(plain(text))||card.meta?.ref?.last4===text||card.meta?.ref?.accountNo===text):[];
  if(!pick.length&&!text){
    pick=cards.filter(card=>(statement.accountNo&&card.meta?.ref?.accountNo===statement.accountNo)||(statement.last4&&card.meta?.ref?.last4===statement.last4));
    if(!pick.length&&cards.length===1)pick=cards;
  }
  if(pick.length!==1)throw bad(pick.length?`Có ${pick.length} thẻ phù hợp: ${pick.map(card=>`#${card.id} ${card.name}`).join('; ')}. Truyền card là id.`:`Không xác định được thẻ trong hồ sơ "${scope.name}". Thẻ đang có: ${cards.map(card=>`#${card.id} ${card.name}${card.configured?'':' (chưa thiết lập)'}`).join('; ')||'(chưa có thẻ nào)'}. Truyền card là id hoặc tên thẻ.`);
  return pick[0];
}
async function auditCardStatement({reader,today,input}){
  // Sao kê thuộc một tài khoản/thẻ cụ thể: không truyền scope thì dùng hồ sơ riêng (như khi ghi), không phải nhóm mặc định của MCP.
  const scope=await reader.resolveScope(input.scope,{write:true}).then(async id=>(await reader.scopes()).list.find(item=>item.id===id));
  let parsed;try{parsed=cardLib.statementInput(input,today)}catch(error){throw apiError(error)}
  const card=await locateCard({reader,scope,statement:parsed.statement,ref:input.card});
  const result=await reader.post(`/api/cards/${card.id}/audit`,{statement:parsed.statement},scope.id);
  return {scope,card,parsed,result};
}
const cardFindings=audit=>(audit.findings||[]).map(item=>({level:item.level,text:item.text}));
async function proposeCardStatement({reader,today,input,email}){
  const scope=await writableScope(reader,input.scope);
  let parsed;try{parsed=cardLib.statementInput(input,today)}catch(error){throw apiError(error)}
  if(parsed.warnings.length&&!input.acknowledge_mismatch)throw bad(`Số liệu đọc từ sao kê chưa khớp: ${parsed.warnings.join(' ')} Hãy đọc lại tài liệu và sửa số cho đúng. Chỉ khi chắc chắn số trên sao kê đúng như vậy mới gọi lại với acknowledge_mismatch=true.`,'mismatch');
  const {statement}=parsed,card=await locateCard({reader,scope,statement,ref:input.card});
  if(!card.configured)throw bad(`Thẻ "${card.name}" chưa được thiết lập trong app. Hãy thiết lập ở Tài khoản › Thẻ tín dụng (ngày chốt, hạn mức...) rồi đính kèm lại sao kê.`,'card_not_configured');
  const {audit}=await reader.post(`/api/cards/${card.id}/audit`,{statement},scope.id);
  const items=[],stamp=`sao kê ${statement.statementDate.slice(5,7)}/${statement.statementDate.slice(0,4)}`;
  items.push({label:`Lưu sao kê thực tế ngày chốt ${statement.statementDate}`,detail:`Dư nợ cuối kỳ ${money(statement.endBalance)}${statement.minPayment!==undefined?` · thanh toán tối thiểu ${money(statement.minPayment)}`:''}${statement.dueDate?` · hạn ${statement.dueDate}`:''}`,amount:statement.endBalance,checked:true,action:{path:`/api/cards/${card.id}/statement`,body:{close:statement.statementDate,amount:statement.endBalance,minDue:statement.minPayment??''}}});
  const points=statement.points||{};
  if(points.available!==undefined)items.push({label:`Lưu mốc điểm thưởng ngày ${points.date||statement.statementDate}`,detail:`Còn ${points.available.toLocaleString('vi-VN')} điểm${points.expiring?` · ${points.expiring.toLocaleString('vi-VN')} điểm sắp hết hạn`:''}`,checked:true,action:{path:`/api/cards/${card.id}/points`,body:{date:points.date||statement.statementDate,value:points.available,expiring:points.expiring??''}}});
  for(const line of (audit.fees||[]).filter(item=>item.status==='missing')){
    const kind=/thường niên/i.test(line.description)?'annualFee':/phạt|chậm|lãi/i.test(line.description)?'penalty':'otherFee',date=line.postDate||line.date;
    if(date>today)continue;
    items.push({label:`Ghi phí còn thiếu trong sổ: ${clip(line.description,60)}`,detail:`${date} · ${money(line.amount)} · thẻ ${card.name}`,amount:line.amount,checked:true,action:{path:`/api/cards/${card.id}/entry`,body:{kind,date,amount:line.amount,note:`${clip(line.description,200)} (${stamp})`}}});
  }
  const findings=cardFindings(audit);
  const proposal={email,kind:'card_statement',title:`Cập nhật thẻ ${card.name} theo sao kê ${statement.statementDate}`,scopeId:scope.id,scopeName:scope.name,items,findings,warnings:parsed.warnings};
  return {proposal,text:`Đã lập đề xuất cập nhật thẻ "${card.name}" gồm ${items.length} mục (lưu sao kê${points.available!==undefined?', mốc điểm':''}${items.length>1+(points.available!==undefined?1:0)?`, ${items.length-1-(points.available!==undefined?1:0)} khoản phí còn thiếu`:''}). Kết quả đối chiếu với sổ: ${findings.slice(0,12).map(item=>`[${item.level}] ${item.text}`).join(' | ')||'không có phát hiện'}. Chưa ghi gì: người dùng phải bấm "Ghi vào sổ". Khoản chi thiếu khác (không phải phí) cần propose_transactions nếu người dùng đồng ý.`};
}

// ---- Bảo hiểm ----
async function findContract(reader,scope,ref,{kind}={}){
  const data=await reader.get('/api/insurance',{},scope.id),list=(data.contracts||[]).filter(item=>!kind||item.kind===kind),text=String(ref??'').trim();
  if(!text)throw bad('Thiếu hợp đồng (id, số hợp đồng hoặc tên người được bảo hiểm).');
  const hit=list.find(item=>String(item.id)===text||(item.policyNo&&item.policyNo===text));if(hit)return hit;
  const part=list.filter(item=>plain(item.insured).includes(plain(text))||plain(item.name).includes(plain(text)));
  if(part.length!==1)throw bad(part.length?`"${text}" khớp nhiều hợp đồng: ${part.map(item=>`#${item.id} ${item.name} (${item.insured})`).join('; ')}. Dùng id.`:`Không thấy hợp đồng "${text}"${kind?` loại ${kind}`:''} trong phạm vi được xem.`);
  return part[0];
}
async function proposeInsuranceValue({reader,input,email}){
  const scope=await writableScope(reader,input.scope),contract=await findContract(reader,scope,input.contract);
  const {contract:_,scope:__,acknowledge_mismatch:___,...fields}=input;
  const body=Object.fromEntries(Object.entries(fields).filter(([,value])=>value!==undefined&&value!==null&&value!==''));
  let preview;try{preview=await reader.post(`/api/insurance/contracts/${contract.id}/values/preview`,body,scope.id)}catch(error){throw apiError(error)}
  const checks=(preview.audit?.checks||[]).map(item=>({level:item.level,text:item.text}));
  const row=preview.row,items=[{label:`Lưu sao kê giá trị ngày ${row.asOf} cho "${clip(contract.name,60)}"`,detail:`Giá trị tài khoản ${money(row.value)}${row.opening!=null?` · đầu kỳ ${money(row.opening)}`:''}${row.premium!=null?` · phí đóng ${money(row.premium)}`:''}${preview.replaces?' · ghi đè sao kê cùng ngày':''}`,amount:row.value,checked:true,flags:checks.filter(item=>['danger','warn'].includes(item.level)).map(item=>item.text),action:{path:`/api/insurance/contracts/${contract.id}/values`,body}}];
  const proposal={email,kind:'insurance_value',title:`Sao kê bảo hiểm ${row.asOf}: ${clip(contract.name,50)}`,scopeId:scope.id,scopeName:scope.name,items,findings:checks,warnings:[]};
  return {proposal,text:`Đã lập đề xuất lưu sao kê giá trị ngày ${row.asOf} cho hợp đồng #${contract.id}. Đối chiếu với điều khoản: ${checks.map(item=>`[${item.level}] ${item.text}`).join(' | ')||'không có phát hiện'}. Chưa lưu: người dùng phải bấm "Ghi vào sổ".`};
}
async function proposeInsuranceClaim({reader,input,email}){
  const scope=await writableScope(reader,input.scope);
  const {scope:_,...entry}=input;
  let preview;try{preview=await reader.post('/api/insurance/claims/preview',entry,scope.id)}catch(error){throw apiError(error)}
  const claim=preview.claim,checks=(preview.checks||[]).map(item=>({level:item.level,text:item.text}));
  const lines=(claim.lines||[]).map(line=>`${line.benefit||`#${line.benefitId}`}: ${money(line.amount)}${line.days?` (${line.days} ngày)`:''}`);
  const remaining=(preview.after||[]).map(row=>`${clip(row.name,50)}: còn ${row.remaining!=null?money(row.remaining):'?'}`);
  const items=[{label:`Hồ sơ ${claim.claimNo?`${claim.claimNo} `:''}${preview.contract.insured} · khám ${claim.treatmentDate}${claim.facility?` · ${clip(claim.facility,40)}`:''}`,detail:`Yêu cầu ${money(claim.claimed)} → duyệt ${money(claim.approved)} (${claim.status})${lines.length?` · ${lines.join('; ')}`:''}${preview.updated?' · cập nhật hồ sơ cùng số':''}`,amount:claim.approved,checked:true,flags:checks.filter(item=>['danger','warn'].includes(item.level)).map(item=>item.text),action:{path:'/api/insurance/claims',body:entry}}];
  const proposal={email,kind:'insurance_claim',title:`Hồ sơ bồi thường ${preview.contract.insured} ${claim.treatmentDate}`,scopeId:scope.id,scopeName:scope.name,items,findings:checks,warnings:[]};
  return {proposal,text:`Đã lập đề xuất ghi hồ sơ bồi thường. Kiểm tra: ${checks.map(item=>`[${item.level}] ${item.text}`).join(' | ')||'không có phát hiện'}. Hạn mức sau hồ sơ: ${remaining.join('; ')||'(không có quyền lợi có hạn mức)'}. Chưa ghi: người dùng phải bấm "Ghi vào sổ".`};
}

// ---- Mục tiêu: góp tay / rút (ghi vào sổ góp của mục tiêu, không tạo giao dịch Firefly) ----
const SAVING_GOAL_KINDS=new Set(['save','lend']);
async function findGoal(reader,scopeId,ref){
  const data=await reader.get('/api/goals',{},scopeId),list=data.goals||[],textRef=String(ref??'').trim();
  if(!textRef)throw bad('Thiếu mục tiêu (id hoặc tên).');
  const byId=list.find(goal=>String(goal.id)===textRef.replace(/^#/,''));if(byId)return {goal:byId,data};
  const exact=list.filter(goal=>plain(goal.name)===plain(textRef)),part=exact.length?exact:list.filter(goal=>plain(goal.name).includes(plain(textRef)));
  if(part.length!==1)throw bad(part.length?`"${textRef}" khớp nhiều mục tiêu: ${part.slice(0,8).map(goal=>`#${goal.id} ${goal.name}`).join(' | ')}. Dùng id.`:`Không thấy mục tiêu "${textRef}" trong phạm vi này. Xem danh sách bằng get_goals.`);
  return {goal:part[0],data};
}
async function proposeGoalEntry({reader,today,input,email}){
  const requested=await reader.resolveScope(input.scope),all=(await reader.scopes()).list;
  const {goal,data}=await findGoal(reader,requested,input.goal);
  // Mục tiêu của thành viên/nhóm con hiện trong nhóm đang xem: ghi vào đúng phạm vi chứa nó.
  const scopeId=goal.owner&&!goal.owner.shared?goal.owner.id:requested,scope=all.find(item=>item.id===scopeId);
  if(goal.access==='shared'||goal.owner?.shared)throw new ReaderError(`Mục tiêu “${goal.name}” do người khác tạo và chia sẻ với bạn: chỉ người tạo ghi được khoản góp tay.`,403,'read_only_scope');
  if(!scope||(scope.readOnly&&scope.kind!=='group'))throw new ReaderError(`Mục tiêu “${goal.name}” thuộc "${scope?.name||scopeId}", bạn chỉ được xem phần đó nên không ghi được.`,403,'read_only_scope');
  if(!SAVING_GOAL_KINDS.has(goal.kind))throw bad(`Mục tiêu “${goal.name}” tự tính tiến độ (trả nợ / tài sản ròng / số tháng sống), không ghi khoản góp tay.`);
  if(['done','archived'].includes(goal.status))throw bad(`Mục tiêu “${goal.name}” đã ${goal.status==='done'?'hoàn thành':'lưu trữ'}: mở lại trong tab Mục tiêu trước khi ghi thêm.`);
  const amount=Math.round(Number(input.amount));
  if(!Number.isFinite(amount)||amount===0||Math.abs(amount)>1e13)throw bad('Số tiền phải khác 0 (số dương = góp, số âm = rút).');
  const date=input.date||today;if(!isDay(date)||date>today)throw bad('Ngày góp không hợp lệ (YYYY-MM-DD, không ở tương lai).');
  const detail=await reader.get(`/api/goals/${goal.id}`,{},requested),manual=(detail.entries||[]).reduce((total,entry)=>total+(Number(entry.amount)||0),0);
  if(amount<0&&manual+amount<0)throw bad(`Chỉ rút được tối đa phần đã góp tay (${money(manual)}).`);
  const members=scope.kind==='group'?((goal.owner?(await reader.get('/api/goals',{},scopeId)).meta:data.meta)?.members||[]):[];
  let contributor='';
  if(input.contributor){
    if(!members.length)throw bad('Chỉ mục tiêu của nhóm mới ghi người góp.');
    const hit=resolveByName(members.map(member=>({id:member.id,name:member.label})),input.contributor,'Người góp');contributor=hit.id;
  }
  const label=contributor?members.find(member=>member.id===contributor)?.label:'';
  const view=goal.view||{},warnings=[];
  if(goal.contribution?.mode==='auto')warnings.push(`Mục tiêu đang góp tự động ${money(goal.contribution.amount)} ngày ${goal.contribution.day} hằng tháng (giao dịch chuyển khoản thật); khoản góp tay này là ghi thêm, đừng ghi trùng khoản tự động.`);
  if((goal.links||[]).some(link=>link.mode==='all'&&!link.missing))warnings.push('Mục tiêu có tài khoản gắn (toàn bộ số dư): tiền chuyển vào các tài khoản đó đã tự tính vào tiến độ. Chỉ ghi góp tay cho tiền để ngoài các tài khoản gắn, tránh tính hai lần.');
  const items=[{label:`${amount>0?'Góp':'Rút'} ${money(Math.abs(amount))} ${amount>0?'vào':'khỏi'} mục tiêu “${clip(goal.name,60)}”`,detail:`Ngày ${date}${label?` · người góp ${label}`:''}${input.note?` · ${clip(input.note,120)}`:''} · hiện có ${money(view.current)}/${money(view.goalAmount)}`,amount,checked:true,flags:[],action:{path:`/api/goals/${goal.id}/entries`,body:{amount,date,note:clip(input.note,200),contributor}}}];
  const proposal={email,kind:'goal_entry',title:`${amount>0?'Góp':'Rút'} mục tiêu ${clip(goal.name,50)}`,scopeId,scopeName:scope.name,items,warnings,findings:[]};
  return {proposal,text:`Đã lập đề xuất ${amount>0?'góp':'rút'} ${money(Math.abs(amount))} cho mục tiêu #${goal.id} “${goal.name}” (${scope.name}); đã góp tay trước đó ${money(manual)}.${warnings.length?` Lưu ý: ${warnings.join(' ')}`:''} Chưa ghi: người dùng phải đồng ý.`};
}

// ---- Mục tiêu: bảng bóc tách chi phí (tạo mục tiêu mới hoặc gắn bảng vào mục tiêu có sẵn) ----
// Agent đưa bảng theo cấu trúc (stages) hoặc nguyên văn CSV theo mẫu của app. Cả hai đều đổi thành CSV mẫu rồi đi qua đúng đường nhập tệp của giao diện
// (POST /api/goals/import, chỉ đọc): cùng bộ đọc, cùng cách ánh xạ mức tăng giá theo Cài đặt › Lạm phát, cùng kiểm tra; khác ở chỗ không bao giờ gọi AI.
const BREAKDOWN_CSV_MAX=200_000;
const csvFileName=name=>`bang-boc-tach-${String(name||'muc-tieu').normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').replace(/[^a-z0-9]+/gi,'-').replace(/^-|-$/g,'').toLowerCase().slice(0,60)||'muc-tieu'}.csv`;
const editableBreakdownGoals=data=>(data.goals||[]).filter(goal=>goal.kind==='save'&&['active','paused'].includes(goal.status)&&!goal.owner&&goal.access!=='shared');
// Các tên được phép ở "growth" (cột Mức tăng giá): lạm phát chung, không tăng, hoặc tên một mức riêng trong Cài đặt.
const growthChoices=growth=>[{label:goalsLib.GENERAL_LABEL,pctPerYear:growth?.steps?.length?Math.round((goalsLib.yearsFactor(growth.steps,new Date().getFullYear(),new Date().getFullYear()+1)-1)*10000)/100:null,note:'mặc định; theo các mốc trong Cài đặt › Lạm phát'},{label:goalsLib.NO_GROWTH_LABEL,pctPerYear:0,note:'giữ nguyên giá'},...(growth?.indices||[]).map(item=>({label:item.label,pctPerYear:item.rate,note:'mức riêng trong Cài đặt › Lạm phát'}))];

function breakdownCsvFromInput(input,{name,growth}){
  const stages=Array.isArray(input.stages)?input.stages:[];
  if(!stages.length)throw bad('Cần stages (các giai đoạn chi) hoặc csv.');
  const choices=growthChoices(growth),known=new Map(choices.map(item=>[plain(item.label),item.label]));
  const year=new Date().getFullYear(),rows=[['Bảng bóc tách mục tiêu (Home Wallet). Sửa các ô rồi nhập lại ở Mục tiêu › Nhập từ tệp. Giữ nguyên chữ ở cột đầu.'],
    ['Tên mục tiêu',name],['Năm gốc (giá hôm nay)',input.base_year??year],['Dự phòng phát sinh (%)',input.contingency_pct??0],['Lãi suất đầu tư kỳ vọng (%/năm)',input.annual_rate_pct??''],
    ...(input.initial_amount==null?[]:[['Đã tích lũy (đồng)',Math.round(Number(input.initial_amount)||0)]]),
    ...(input.assumptions||[]).map(item=>['Giả định',clip(item.label,80),clip(item.value,120)]),
    [],goalsLib.BREAKDOWN_HEADER];
  for(const [index,stage] of stages.entries()){
    const start=String(stage.start||'');
    if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(start))throw bad(`Giai đoạn thứ ${index+1} (“${clip(stage.name,40)}”): start phải dạng YYYY-MM (tháng bắt đầu chi).`);
    const items=Array.isArray(stage.items)?stage.items:[];
    if(!items.length)throw bad(`Giai đoạn “${clip(stage.name,40)}” chưa có khoản chi nào.`);
    items.forEach((item,itemIndex)=>{
      const label=item.growth?known.get(plain(item.growth)):goalsLib.GENERAL_LABEL;
      if(!label)throw bad(`Khoản “${clip(item.name,40)}”: mức tăng giá “${clip(item.growth,40)}” không có. Chỉ dùng: ${choices.map(choice=>choice.label).join(' | ')}. Muốn mức riêng mới thì người dùng thêm ở Cài đặt › Lạm phát trước.`);
      rows.push([clip(stage.name,80),Number(start.slice(0,4)),Number(start.slice(5,7)),stage.years,clip(item.name,80),Math.round(Number(item.amount)),label,itemIndex===0?clip(stage.note,200):clip(item.note,200)]);
    });
  }
  return goalsLib.rowsToCsv(rows);
}

async function proposeGoalBreakdown({reader,today,input,email}){
  const requested=await reader.resolveScope(input.scope),all=(await reader.scopes()).list,data=await reader.get('/api/goals',{},requested);
  const growth=data.meta?.inflation||{steps:[],indices:[]},editable=editableBreakdownGoals(data);
  const scope=all.find(item=>item.id===requested);
  if(!data.canEdit||!scope||(scope.readOnly&&scope.kind!=='group'))throw new ReaderError(`"${scope?.name||requested}" chỉ để xem (hoặc mục tiêu nhóm chỉ chủ tài khoản sửa được): không tạo/sửa mục tiêu ở đây.`,403,'read_only_scope');
  // Mục tiêu đích: id/tên chỉ rõ → cập nhật; không chỉ rõ mà tên trùng đúng một mục tiêu sửa được → cập nhật mục tiêu đó (như giao diện), trừ khi create_new.
  let target=null;
  if(input.goal){
    target=(await findGoal(reader,requested,input.goal)).goal;
    if(target.access==='shared'||target.owner)throw new ReaderError(`Mục tiêu “${target.name}” thuộc ${target.owner?.label?`"${target.owner.label}"`:'người khác'}: chuyển sang đúng hồ sơ/nhóm đó để gắn bảng.`,403,'read_only_scope');
    if(target.kind!=='save')throw bad(`Mục tiêu “${target.name}” không phải loại tiết kiệm: chỉ mục tiêu tiết kiệm mới có bảng bóc tách.`);
    if(!['active','paused'].includes(target.status))throw bad(`Mục tiêu “${target.name}” đã ${target.status==='done'?'hoàn thành':'lưu trữ'}: mở lại trong tab Mục tiêu trước.`);
  }
  if(!input.csv&&!clip(input.name,80)&&!target)throw bad('Cần name (tên mục tiêu mới) hoặc goal (mục tiêu có sẵn).');
  let csv;
  if(input.csv){csv=String(input.csv);if(csv.length>BREAKDOWN_CSV_MAX)throw bad('CSV quá dài.')}
  else csv=breakdownCsvFromInput(input,{name:clip(input.name,80)||target?.name||'',growth});
  const fileName=clip(input.file_name,100)||csvFileName(clip(input.name,80)||target?.name);
  const parsed=await reader.post('/api/goals/import',{fileName:/\.(csv|tsv|txt)$/i.test(fileName)?fileName:`${fileName}.csv`,data:Buffer.from(csv,'utf8').toString('base64'),useAi:false},requested);
  if(parsed.newIndices?.length)throw bad(`Bảng dùng mức tăng giá chưa có trong Cài đặt › Lạm phát: ${parsed.newIndices.map(item=>`“${item.label}” ${item.rate}%`).join(', ')}. Người dùng thêm mức đó trong Cài đặt trước, hoặc đổi sang: ${growthChoices(growth).map(choice=>choice.label).join(' | ')}.`);
  const name=clip(parsed.goal?.name||input.name||target?.name,80);
  const warnings=[...(parsed.warnings||[])];
  let matched=false;
  if(!target&&!input.create_new){const hit=goalsLib.matchGoalByName(editable,name);if(hit){target=hit;matched=true}}
  if(!target&&(data.goals||[]).some(goal=>plain(goal.name)===plain(name)))warnings.push(`Đã có mục tiêu tên “${name}”: đề xuất này tạo thêm một mục tiêu trùng tên.`);
  if(target?.hasBreakdown)warnings.push(`Mục tiêu “${target.name}” đã có bảng bóc tách: bảng mới sẽ THAY bảng cũ.`);
  const fields=parsed.fields||{},plan=parsed.plan||{},annualRate=parsed.goal?.annualRate;
  const summary=`Số tiền mục tiêu ${money(fields.target)} (giá hôm nay ${money(plan.totals?.base)} + tăng giá ${money(plan.totals?.growth)} + dự phòng ${money(plan.totals?.contingency)}); chi từ ${fields.firstMonth} tới ${fields.lastMonth}${plan.required?`; cần góp ${money(plan.required)}/tháng`:''}`;
  const stageLines=(parsed.breakdown?.stages||[]).slice(0,8).map(stage=>`${clip(stage.name,40)} từ ${stage.start} × ${stage.years} năm: ${stage.items.map(item=>`${clip(item.name,30)} ${money(item.amount)}/năm`).join(', ')}`);
  const action=target
    ?{method:'PUT',path:`/api/goals/${target.id}`,body:{breakdown:parsed.breakdown,...(annualRate===null||annualRate===undefined?{}:{annualRate})}}
    :{method:'POST',path:'/api/goals',body:{kind:'save',name,icon:parsed.goal?.icon||'target',color:'blue',priority:2,annualRate:annualRate??null,initialAmount:Math.max(0,Math.round(Number(parsed.goal?.initialAmount)||0)),links:[],breakdown:parsed.breakdown}};
  const items=[{label:target?`Gắn bảng bóc tách vào mục tiêu “${clip(target.name,60)}” (#${target.id})${matched?' (trùng tên trong bảng)':''}`:`Tạo mục tiêu mới “${clip(name,60)}” từ bảng bóc tách`,
    detail:`${summary}. ${stageLines.join(' | ')}${target?' · giữ nguyên tài khoản gắn, khoản đã góp và lịch sử; số tiền mục tiêu và hạn đổi theo bảng':''}`,action}];
  const proposal={email,kind:'goal_breakdown',title:target?`Bảng bóc tách cho ${clip(target.name,50)}`:`Mục tiêu mới ${clip(name,50)}`,scopeId:requested,scopeName:scope.name,items,warnings,findings:[]};
  return {proposal,csv:csv.replace(/^﻿/,''),fileName,
    text:`Đã lập đề xuất ${target?`gắn bảng vào mục tiêu #${target.id} “${target.name}”${matched?' (tên trong bảng trùng mục tiêu này; muốn tạo mục tiêu riêng thì gọi lại với create_new=true)':''}`:`tạo mục tiêu mới “${name}”`} (${scope.name}). ${summary}.${warnings.length?` Lưu ý: ${warnings.join(' ')}`:''} Chưa ghi: người dùng phải bấm "Ghi vào sổ". Nội dung tệp CSV (để người dùng lưu, sửa trong Excel rồi nhập lại ở Mục tiêu › Nhập từ tệp) nằm ở trường csv.`};
}

// Hướng dẫn lập bảng bóc tách cho agent: định dạng, các mức tăng giá dùng được, mẫu CSV, các mục tiêu gắn bảng được.
async function goalBreakdownGuide({reader,input}){
  const scopeId=await reader.resolveScope(input.scope),data=await reader.get('/api/goals',{},scopeId),growth=data.meta?.inflation||{steps:[],indices:[]};
  const sample=goalsLib.rowsToCsv(goalsLib.breakdownToRows({name:'Mua xe',annualRate:6,initialAmount:0},goalsLib.BREAKDOWN_SAMPLE,growth)).replace(/^﻿/,'');
  return {
    howTo:[
      'Bảng bóc tách = dự trù chi phí của MỘT mục tiêu tiết kiệm theo giai đoạn; app tự tính số tiền mục tiêu (giá hôm nay + tăng giá + dự phòng), hạn (tháng chi cuối) và mức cần góp mỗi tháng.',
      'Mỗi giai đoạn: name, start (YYYY-MM, tháng bắt đầu chi), years (số năm chi lặp lại hằng năm vào cùng tháng, 1 = chi một lần), items [{name, amount = số tiền MỖI NĂM theo giá năm gốc (giá hôm nay), growth}].',
      `growth là TÊN một mức tăng giá trong growthChoices (bỏ trống = ${goalsLib.GENERAL_LABEL}); % lấy theo Cài đặt › Lạm phát, không đặt riêng trong bảng. Muốn mức riêng mới thì người dùng thêm trong Cài đặt trước.`,
      'Các ô chung: base_year (năm của giá hôm nay, mặc định năm nay), contingency_pct (dự phòng phát sinh %), annual_rate_pct (lãi đầu tư kỳ vọng của quỹ), initial_amount (đã tích lũy, chỉ dùng khi tạo mới), assumptions [{label, value}] chỉ là ghi chú không tham gia tính (vd. năm sinh của con, năm vào đại học); năm gốc, dự phòng, lãi, % tăng giá đưa vào trường riêng, dòng ghi chú trùng các thông số này bị bỏ.',
      'Gửi bằng propose_goal_breakdown (stages hoặc nguyên văn csv theo mẫu dưới). Có goal = gắn vào mục tiêu đó (thay bảng cũ); không có goal mà name trùng đúng một mục tiêu sửa được thì cũng gắn vào mục tiêu đó, trừ khi create_new=true.',
      'Kết quả đề xuất trả kèm nội dung tệp CSV: đưa cho người dùng lưu nếu họ muốn sửa trong Excel rồi nhập lại (Mục tiêu › Nhập từ tệp).'
    ],
    limits:{stages:goalsLib.BREAKDOWN_LIMITS.stages,itemsPerStage:goalsLib.BREAKDOWN_LIMITS.items,assumptions:goalsLib.BREAKDOWN_LIMITS.params,yearsPerStage:goalsLib.BREAKDOWN_LIMITS.years},
    growthChoices:growthChoices(growth),
    csvColumns:goalsLib.BREAKDOWN_HEADER,
    sampleCsv:sample,
    canEdit:Boolean(data.canEdit),
    goalsAcceptingBreakdown:editableBreakdownGoals(data).map(goal=>({id:goal.id,name:clip(goal.name,80),target:Math.round(Number(goal.target)||0),hasBreakdown:Boolean(goal.hasBreakdown)}))
  };
}

// ---- Đối chiếu sao kê tài khoản ngân hàng / ví với sổ (chỉ đọc) ----
// lines: các dòng trên sao kê (số dương = tiền vào, số âm = tiền ra). Ghép với giao dịch trong sổ của đúng tài khoản theo số tiền và ngày lệch ≤ tolerance_days.
// Số dư cuối kỳ của sổ = số dư hiện tại − (tiền vào − tiền ra) sau ngày cuối kỳ, nên so được với số dư cuối kỳ trên sao kê dù sao kê đã cũ.
const MAX_STATEMENT_LINES=400;
async function auditAccountStatement({reader,today,input}){
  const scopeId=await reader.resolveScope(input.scope,{write:true});
  const [assets,liabilities]=await Promise.all([reader.get('/api/accounts',{},scopeId),reader.get('/api/accounts',{type:'liabilities'},scopeId)]);
  const account=resolveByName([...assets,...liabilities],input.account,'Tài khoản');
  if(!account)throw bad('Thiếu tài khoản (tên hoặc id, xem get_accounts).');
  const lines=(input.lines||[]).map((line,index)=>{
    const amount=Math.round(Number(line.amount)),date=String(line.date||'');
    if(!isDay(date))throw bad(`Dòng ${index+1}: ngày không hợp lệ (YYYY-MM-DD).`);
    if(!Number.isFinite(amount)||amount===0)throw bad(`Dòng ${index+1}: số tiền phải khác 0 (dương = vào, âm = ra).`);
    return {index:index+1,date,amount,description:clip(line.description,160)};
  });
  if(lines.length>MAX_STATEMENT_LINES)throw bad(`Tối đa ${MAX_STATEMENT_LINES} dòng mỗi lần; chia sao kê theo tháng.`);
  const dates=lines.map(line=>line.date).sort(),start=input.start||dates[0],end=input.end||dates.at(-1);
  if(!start||!end)throw bad('Cần start/end hoặc ít nhất một dòng sao kê.');
  if(start>end)throw bad('Ngày bắt đầu phải trước ngày kết thúc.');
  if(end>today)throw bad('Ngày cuối kỳ ở tương lai.');
  if((Date.parse(end)-Date.parse(start))/86400000>370)throw bad('Mỗi lần đối chiếu tối đa khoảng 12 tháng.');
  const tolerance=Number.isInteger(input.tolerance_days)?input.tolerance_days:3;
  // Ngân hàng chỉ báo MỘT số dư cho ví và các quỹ tách từ ví (Góp tiền › Tách quỹ riêng): đối chiếu cả nhóm; chuyển qua lại giữa ví và quỹ của nó không phải dòng sao kê.
  const ids=new Set([String(account.id),...(account.parts||[]).map(part=>String(part.id)),...(account.funds||[]).map(fund=>String(fund.id))]);
  const signed=row=>ids.has(String(row.destinationId))&&ids.has(String(row.sourceId))?0:ids.has(String(row.destinationId))?Number(row.amount):ids.has(String(row.sourceId))?-Number(row.amount):0;
  // Firefly ≥6.7 bắt buộc ngày đầu < ngày cuối: khoảng một ngày thì hỏi rộng thêm một ngày về trước rồi lọc lại.
  // Quỹ con có giao dịch riêng (chi thẳng từ quỹ): đọc từng tài khoản rồi bỏ trùng (khoản chuyển giữa ví và quỹ hiện ở cả hai).
  const accountIds=[String(account.id),...(account.funds||[]).map(fund=>String(fund.id))];
  const range=async(from,to)=>{const seen=new Set(),rows=[];for(const list of await Promise.all(accountIds.map(id=>reader.get('/api/transactions',{start:from<to?from:addDays(to,-1),end:to,accountId:id},scopeId))))for(const row of list){const key=String(row.journalId||row.id);if(!seen.has(key)){seen.add(key);rows.push(row)}}return rows.filter(row=>day(row.date)>=from&&day(row.date)<=to)};
  const [inRange,after]=await Promise.all([
    range(addDays(start,-tolerance),addDays(end,tolerance)<today?addDays(end,tolerance):today),
    end<today?range(addDays(end,1),today):Promise.resolve([])
  ]);
  const ledger=inRange.map(row=>({id:row.journalId||row.id,date:day(row.date),amount:Math.round(signed(row)),description:clip(row.description,120),category:row.category||''})).filter(row=>row.amount!==0);
  const used=new Set(),matched=[],missing=[];
  for(const line of [...lines].sort((a,b)=>a.date.localeCompare(b.date))){
    let best=null;
    for(const [i,row] of ledger.entries()){
      if(used.has(i)||row.amount!==line.amount)continue;
      const gap=Math.abs(Date.parse(row.date)-Date.parse(line.date))/86400000;
      if(gap<=tolerance&&(!best||gap<best.gap))best={i,gap};
    }
    if(best){used.add(best.i);matched.push({line:line.index,ledgerId:ledger[best.i].id,dayGap:best.gap})}
    else missing.push({...line,suggestedUiType:line.amount>0?'income':'expense'});
  }
  const onlyInLedger=ledger.filter((row,i)=>!used.has(i)&&row.date>=start&&row.date<=end);
  const sum=list=>list.reduce((total,item)=>total+item.amount,0);
  const netAfter=sum(after.map(row=>({amount:Math.round(signed(row))})));
  const ledgerEnd=Math.round(Number(account.bankBalance??account.balance)||0)-netAfter;
  const balance={ledgerAtEnd:ledgerEnd,statementEnd:Number.isFinite(Number(input.endBalance))?Math.round(Number(input.endBalance)):null};
  if(balance.statementEnd!==null)balance.difference=balance.statementEnd-ledgerEnd;
  if(Number.isFinite(Number(input.openingBalance)))balance.statementCheck=Math.round(Number(input.openingBalance))+sum(lines)-(balance.statementEnd??Math.round(Number(input.openingBalance))+sum(lines));
  const findings=[];
  if(missing.length)findings.push({level:'warn',text:`${missing.length} dòng trên sao kê chưa có trong sổ (tổng ${money(sum(missing))}).`});
  if(onlyInLedger.length)findings.push({level:'info',text:`${onlyInLedger.length} giao dịch trong sổ không thấy trên sao kê (tổng ${money(sum(onlyInLedger))}): có thể ghi nhầm tài khoản/ngày, hoặc sao kê thiếu trang.`});
  if(balance.difference)findings.push({level:'warn',text:`Số dư cuối kỳ trên sao kê ${money(balance.statementEnd)} khác sổ ${money(ledgerEnd)} (lệch ${money(balance.difference)}).`});
  if(balance.statementCheck)findings.push({level:'warn',text:`Sao kê không cân: số dư đầu kỳ + các dòng ≠ số dư cuối kỳ (lệch ${money(balance.statementCheck)}). Có thể đọc thiếu dòng.`});
  if(!findings.length)findings.push({level:'ok',text:'Sao kê khớp sổ.'});
  if(account.funds?.length)findings.push({level:'info',text:`Đã cộng gộp ${account.funds.map(fund=>`quỹ “${fund.name}”`).join(', ')} tách từ tài khoản này: ngân hàng chỉ báo một tổng.`});
  return {account:{id:account.id,name:account.name},start,end,toleranceDays:tolerance,statementLines:lines.length,matched:matched.length,missingInLedger:missing.slice(0,120),onlyInLedger:onlyInLedger.slice(0,120),totals:{statementNet:sum(lines),ledgerNetInRange:sum(ledger.filter(row=>row.date>=start&&row.date<=end))},balance,findings};
}

// ---- Đề xuất tạo mới / cập nhật cấu hình thẻ tín dụng ----
async function proposeCardConfig({reader,input,email}){
  const scope=await writableScope(reader,input.scope);
  const [cardsData,assets]=await Promise.all([reader.get('/api/cards',{},scope.id),reader.get('/api/accounts',{},scope.id)]);
  const cards=cardsData.cards||[],nonCardAssets=assets.filter(item=>item.active!==false&&item.typeLabel!=='ccAsset'&&item.account_role!=='ccAsset');
  let existing=null,cardName='';
  if(input.card){
    existing=await locateCard({reader,scope,statement:{},ref:input.card});
    cardName=existing.name;
  }else{
    cardName=clip(input.name,100);
    if(!cardName)throw bad('Cần truyền card (id/tên thẻ có sẵn để cập nhật) hoặc name (tên thẻ mới để tạo).');
    if(cards.some(card=>plain(card.name)===plain(cardName)))throw bad(`Thẻ "${cardName}" đã có trong hồ sơ "${scope.name}". Muốn cập nhật cấu hình, truyền card="${cardName}".`);
  }
  const prev=existing?.meta||{};
  let payFromId=prev.payFromId||'';
  let payFromLabel='';
  if(input.payFrom!==undefined){
    const raw=String(input.payFrom||'').trim();
    if(raw){
      const found=resolveByName(nonCardAssets,raw,'Tài khoản thanh toán thẻ');
      payFromId=String(found.id);payFromLabel=maskIdentifiers(found.name);
    }else payFromId='';
  }
  const merged={
    bank:input.bank!==undefined?input.bank:(prev.bank||''),
    limit:input.limit!==undefined?input.limit:(prev.limit??0),
    statementDay:input.statementDay!==undefined?input.statementDay:prev.statementDay,
    dueDay:input.dueDay!==undefined?input.dueDay:(input.dueOffset!==undefined?undefined:prev.dueDay),
    dueOffset:input.dueOffset!==undefined?input.dueOffset:(input.dueDay!==undefined?undefined:prev.dueOffset),
    minPayPct:input.minPayPct!==undefined?input.minPayPct:(prev.minPayPct??0),
    minPayFloor:input.minPayFloor!==undefined?input.minPayFloor:(prev.minPayFloor??0),
    apr:input.apr!==undefined?input.apr:(prev.apr??0),
    lateFeePct:input.lateFeePct!==undefined?input.lateFeePct:(prev.lateFee?.pct??0),
    lateFeeMin:input.lateFeeMin!==undefined?input.lateFeeMin:(prev.lateFee?.min??0),
    lateFeeMax:input.lateFeeMax!==undefined?input.lateFeeMax:(prev.lateFee?.max??0),
    limitGroup:input.limitGroup!==undefined?input.limitGroup:(prev.limitGroup||''),
    payFromId,
    annualFee:input.annualFee!==undefined?input.annualFee:prev.annualFee,
    reward:input.reward!==undefined?input.reward:prev.reward,
    last4:input.last4!==undefined?input.last4:prev.ref?.last4,
    accountNo:input.accountNo!==undefined?input.accountNo:prev.ref?.accountNo
  };
  let validated;
  try{validated=cardLib.cardMetaInput(merged,prev)}catch(error){throw apiError(error)}
  const summaryParts=[
    validated.bank?`ngân hàng ${validated.bank}`:'',
    validated.limit?`hạn mức ${money(validated.limit)}`:'',
    `chốt ngày ${validated.statementDay}`,
    validated.dueOffset?`hạn +${validated.dueOffset} ngày`:`hạn ngày ${validated.dueDay}`,
    validated.ref?.last4?`4 số cuối ${validated.ref.last4}`:'',
    validated.ref?.accountNo?`số TK thẻ ${validated.ref.accountNo}`:'',
    payFromLabel?`trả từ ${payFromLabel}`:'',
    validated.annualFee?`phí thường niên ${money(validated.annualFee.amount)} (tháng ${validated.annualFee.month})`:'',
    validated.reward?`hoàn tiền/điểm (${validated.reward.mode}${validated.reward.tiers?.length?`, ${validated.reward.tiers.length} bậc`:`, ${validated.reward.rules.length} quy tắc`})`:''
  ].filter(Boolean);
  const action=existing
    ?{method:'POST',path:`/api/cards/${existing.id}/setup`,body:merged}
    :{method:'POST',path:'/api/cards',body:{name:cardName,...merged}};
  const items=[{
    label:existing?`Cập nhật cấu hình thẻ "${cardName}" (#${existing.id})`:`Tạo mới thẻ tín dụng "${cardName}"`,
    detail:summaryParts.join(' · '),amount:validated.limit||null,checked:true,flags:[],action
  }];
  const proposal={email,kind:'card_config',title:existing?`Cấu hình thẻ ${cardName}`:`Tạo thẻ mới ${cardName}`,scopeId:scope.id,scopeName:scope.name,items,warnings:[],findings:[]};
  return {proposal,text:`Đã lập đề xuất ${existing?`cập nhật cấu hình thẻ #${existing.id} "${cardName}"`:`tạo mới thẻ tín dụng "${cardName}"`} (${scope.name}): ${summaryParts.join(', ')}. Chưa lưu gì: người dùng phải xem và bấm "Ghi vào sổ".`};
}

// ---- Thực thi khi người dùng xác nhận ----
// Ghi các mục phụ thuộc (tạo tài khoản nợ mới) trước; lô lớn (giao dịch) chạy song song có giới hạn (mặc định 5) sau khi thử mục đầu tiên để dừng sớm nếu API lỗi.
async function executeProposal(proposal,include,writer,options={}){
  const wanted=[...new Set((Array.isArray(include)?include:proposal.items.map((_,index)=>index)).map(Number))].filter(index=>Number.isInteger(index)&&index>=0&&index<proposal.items.length).sort((a,b)=>a-b);
  if(!wanted.length)throw bad('Chưa chọn mục nào để ghi.');
  const done=[],createdDebts=new Map();let failed=null;
  const runOne=async index=>{
    const item=proposal.items[index];
    let body=item.action.body;
    if(item.needsDebtRef){
      const debtId=createdDebts.get(item.needsDebtRef.key);
      if(!debtId)throw bad(`Chưa tạo khoản nợ "${item.needsDebtRef.name}" (hãy chọn cả mục tạo khoản nợ tương ứng).`);
      body={...body,[item.needsDebtRef.field]:debtId};
    }
    const data=await writer.write(item.action.path,body,proposal.scopeId,item.action.method||'POST');
    if(item.createsDebtKey&&data?.id)createdDebts.set(item.createsDebtKey,String(data.id));
    return {index,label:item.label,id:data?.id??null};
  };
  const prereqs=wanted.filter(index=>Boolean(proposal.items[index].createsDebtKey));
  const rest=wanted.filter(index=>!proposal.items[index].createsDebtKey);
  // Bước 1: chạy tuần tự các mục tạo tài khoản nợ trước.
  for(const index of prereqs){
    try{done.push(await runOne(index))}
    catch(error){failed={index,label:proposal.items[index].label,message:error.message,status:error.status||500};break}
  }
  // Bước 2: chạy các mục còn lại.
  if(!failed&&rest.length){
    const concurrency=Number.isInteger(options.concurrency)?Math.max(1,options.concurrency):(rest.length>3&&BULK_KINDS.has(proposal.kind)?DEFAULT_CONCURRENCY:1);
    if(concurrency<=1){
      for(const index of rest){
        try{done.push(await runOne(index))}
        catch(error){failed={index,label:proposal.items[index].label,message:error.message,status:error.status||500};break}
      }
    }else{
      // Chạy mục đầu tiên đơn lẻ (canary) để phát hiện sớm lỗi auth/scope/API trước khi mở song song.
      try{done.push(await runOne(rest[0]))}
      catch(error){failed={index:rest[0],label:proposal.items[rest[0]].label,message:error.message,status:error.status||500}}
      if(!failed&&rest.length>1){
        const queue=rest.slice(1);let cursor=0,stopped=false;
        const worker=async()=>{
          while(!stopped){
            const pos=cursor++;if(pos>=queue.length)return;
            const index=queue[pos];
            try{done.push(await runOne(index))}
            catch(error){
              if(!stopped){stopped=true;failed={index,label:proposal.items[index].label,message:error.message,status:error.status||500}}
              return;
            }
          }
        };
        await Promise.all(Array.from({length:Math.min(concurrency,queue.length)},worker));
      }
    }
  }
  done.sort((a,b)=>a.index-b.index);
  return {done,failed,skipped:wanted.filter(index=>!done.some(item=>item.index===index)&&index!==failed?.index)};
}

module.exports={createProposalStore,publicView,findGoal,proposeGoalEntry,proposeGoalBreakdown,goalBreakdownGuide,breakdownCsvFromInput,auditAccountStatement,proposeTransactions,proposeUpdateTransactions,proposeDeleteTransactions,proposeCardConfig,proposeCardStatement,auditCardStatement,cardFindings,proposeInsuranceValue,proposeInsuranceClaim,executeProposal,duplicateLevel,MAX_ITEMS,DEFAULT_CONCURRENCY,UI_TYPES};
