// Tính chỉ số "Sức khỏe tài chính" từ dữ liệu Firefly đã chuẩn hóa (không gọi mạng, dễ kiểm thử).
const invest=require('./invest');
const budgetLib=require('./budget');
const internalLoanLib=require('./internal-loan');
const {norm,num,day,sum,dayDiff,addDays,effects}=invest;
const DEBT_TAGS=new Set(['wallet-ui:lend','wallet-ui:borrow','wallet-ui:collect','wallet-ui:repay','homewallet-provision',internalLoanLib.INTERNAL_LOAN_FLAG]);
const ratio=(part,whole)=>whole>0?part/whole:null;
function shiftMonth(month,offset){const date=new Date(`${month}-01T00:00:00Z`);date.setUTCMonth(date.getUTCMonth()+offset);return date.toISOString().slice(0,7)}
function monthEnd(month){const date=new Date(`${month}-01T00:00:00Z`);date.setUTCMonth(date.getUTCMonth()+1);date.setUTCDate(0);return date.toISOString().slice(0,10)}
const monthsBetween=(from,to)=>(Number(to.slice(0,4))-Number(from.slice(0,4)))*12+Number(to.slice(5,7))-Number(from.slice(5,7));
// Lãi đơn theo số ngày thực gửi / 365, giống cách tính ở màn Sổ tiết kiệm.
const simpleInterest=(principal,rate,days)=>Math.max(0,num(principal))*num(rate)/100*Math.max(0,days)/365;

// Số dư cuối ngày tại các mốc `dates`, suy ngược từ số dư hiện tại bằng cách hoàn tác giao dịch sau mốc đó.
function balanceSnapshots(accounts,transactions,dates){
  const running=new Map(accounts.map(item=>[String(item.id),num(item.balance)])),sorted=[...transactions].sort((a,b)=>day(b.date).localeCompare(day(a.date))),result=new Map();
  let index=0;
  for(const date of [...dates].sort().reverse()){
    while(index<sorted.length&&day(sorted[index].date)>date){for(const [id,delta] of effects(sorted[index]))if(running.has(id))running.set(id,running.get(id)-delta);index++}
    // Tài khoản có số dư đầu kỳ ghi sau mốc này thì lúc đó chưa tồn tại (Firefly tính 0), phần dư suy ngược chính là số dư đầu kỳ.
    const snapshot=new Map(running);for(const item of accounts)if(item.openingDate&&item.openingDate>date)snapshot.set(String(item.id),0);
    result.set(date,snapshot);
  }
  return result;
}

// Tài sản ròng cuối mỗi tháng từ tháng có dữ liệu đầu tiên (tối đa HISTORY_MAX_MONTHS tháng) tới hôm nay, kèm cơ cấu theo loại.
// Mỗi số dư rơi vào đúng một phần nên tổng các phần luôn bằng tài sản ròng của mốc đó (cùng cách gom với cơ cấu hiện tại; ví đang âm gộp vào "nợ và ví âm").
const HISTORY_MAX_MONTHS=120,HISTORY_MIN_MONTHS=12;
const HISTORY_PARTS=['cash','savings','securities','gold','forex','realEstate','fixed','earmarked','receivables','debt'];
function netWorthHistory({counted,liabilities,groupOf,transactions,today}){
  const month=today.slice(0,7),floor=shiftMonth(month,-HISTORY_MAX_MONTHS);
  const firsts=[...transactions.map(item=>day(item.date)),...counted.map(item=>item.openingDate)].filter(value=>/^\d{4}-\d{2}-\d{2}$/.test(value||'')).sort();
  const startMonth=(firsts[0]||today).slice(0,7),from=[startMonth<floor?floor:startMonth,shiftMonth(month,-HISTORY_MIN_MONTHS)].sort()[0];
  const months=[];for(let cursor=from;cursor<month;cursor=shiftMonth(cursor,1))months.push(cursor);
  const dates=[...months.map(monthEnd),today],snapshots=balanceSnapshots(counted,transactions,dates),byId=new Map(counted.map(item=>[String(item.id),item])),debtOwners=new Set(liabilities);
  const points=dates.map(date=>{
    const parts=Object.fromEntries(HISTORY_PARTS.map(key=>[key,0]));
    for(const [id,balance] of snapshots.get(date)){
      const item=byId.get(id);if(!item)continue;
      const group=debtOwners.has(item)?'liability':groupOf(item);
      if(group==='provision')parts.receivables+=balance;
      else if(group==='liability')parts[balance>=0?'receivables':'debt']+=balance;
      else if(balance<0)parts.debt+=balance;
      else parts[HISTORY_PARTS.includes(group)&&group!=='debt'?group:'fixed']+=balance;
    }
    for(const key of HISTORY_PARTS)parts[key]=Math.round(parts[key]);
    return {date,value:HISTORY_PARTS.reduce((total,key)=>total+parts[key],0),parts};
  });
  return {parts:HISTORY_PARTS,points};
}

// Nhóm của hạng mục chi: chỉ nhóm "Chi phí sinh hoạt" tính vào chi phí sinh hoạt (mẫu số của số tháng sống được).
const CATEGORY_GROUPS=[
  {key:'living',label:'Chi phí sinh hoạt'},
  {key:'investment',label:'Đầu tư'},
  {key:'depreciation',label:'Khấu hao'},
  {key:'insurance',label:'Bảo hiểm'},
  {key:'finance',label:'Tài chính (phí, lãi vay)'},
  {key:'debt',label:'Vay / trả nợ'},
  {key:'other',label:'Khác (không tính sinh hoạt)'}
];
const CATEGORY_GROUP_KEYS=new Set(CATEGORY_GROUPS.map(group=>group.key));
// Tiền chi vào các nhóm này là chuyển tiền sang tài sản/chi phí không bằng tiền/bảo hiểm nên không bị trừ khi tính tỷ lệ tiết kiệm (vẫn là khoản chi trong dòng tiền).
const SAVINGS_EXEMPT_GROUPS=new Set(['investment','depreciation','insurance']);
// Mặc định khi người dùng chưa phân nhóm: theo danh sách trong health-config.json, rồi theo tên, còn lại là sinh hoạt.
function defaultCategoryGroup(name,config){
  const key=norm(name);if(!key)return 'living';
  for(const [group,names] of Object.entries(config.categoryGroupDefaults||{}))if(names.some(item=>norm(item)===key))return group;
  if(key.includes('khấu hao'))return 'depreciation';
  if(key.includes('bảo hiểm'))return 'insurance';
  if(key.includes('đầu tư'))return 'investment';
  return 'living';
}

// Thu/chi theo tháng, bỏ giao dịch vay/nợ kể cả khi chưa gắn thẻ (nhập từ Excel chỉ có hạng mục). Chi tiêu còn được cộng theo nhóm hạng mục;
// tỷ lệ tiết kiệm không trừ phần chi thuộc nhóm đầu tư, khấu hao, bảo hiểm (SAVINGS_EXEMPT_GROUPS).
// Chi sinh hoạt: living gom theo HẠNG MỤC CHA (parentOf, giống ngân sách nhóm: "Thờ cúng" đặt làm hạng mục chính vẫn vào "Lễ nghĩa"),
// tách phần "chi lớn một lần" (livingBig, bigItems) bằng bigOf — cùng quy tắc ngưỡng/từ khóa/hạng mục luôn tính tháng với ngân sách nhóm (budget.bigReason).
// byMember: chi sinh hoạt theo hồ sơ thành viên (chỉ có ở hồ sơ nhóm) để cảnh báo thành viên nhập thiếu.
function monthlyFlow(transactions,months,config,groupOfCategory=name=>defaultCategoryGroup(name,config),{parentOf=name=>name,bigOf=()=>'',internalMemberIds=null}={}){
  // Hạng mục chuyển vốn (capitalCategories) loại khỏi thu/chi, trừ khi server đã gắn cờ capital=false cho giao dịch (tiền nhận từ quỹ riêng là thu nhập).
  const debtCategories=new Set((config.debtCategories||[]).map(norm)),capitalCategories=new Set((config.capitalCategories||[]).map(norm)),repayCategories=new Set((config.repayCategories||[]).map(norm));
  const rows=new Map(months.map(month=>[month,{month,income:0,expense:0,livingExpense:0,livingBig:0,bigItems:[],exemptExpense:0,repay:0,groups:{},living:{},byMember:{}}]));
  for(const item of transactions){
    const row=rows.get(day(item.date).slice(0,7));if(!row||!['deposit','withdrawal'].includes(item.type))continue;
    const category=norm(item.category),amount=num(item.amount),internalRepay=Boolean(item.internalLoanInGroup||(internalMemberIds&&internalLoanLib.isInternalTxnInGroup(item,internalMemberIds)));
    const isRepay=!internalRepay&&((item.tags||[]).includes('wallet-ui:repay')||repayCategories.has(category));
    if(item.type==='withdrawal'&&isRepay)row.repay+=amount;
    if((item.tags||[]).some(tag=>DEBT_TAGS.has(String(tag)))||debtCategories.has(category)||(item.capital===undefined?capitalCategories.has(category):item.capital))continue;
    if(item.type==='deposit')row.income+=amount;
    else{
      const group=groupOfCategory(item.category);row.expense+=amount;row.groups[group]=(row.groups[group]||0)+amount;
      if(group==='living'){
        row.livingExpense+=amount;const name=parentOf(String(item.category||'').trim())||'(Chưa phân loại)';row.living[name]=(row.living[name]||0)+amount;
        const member=item.profileName||'';if(member)row.byMember[member]=(row.byMember[member]||0)+amount;
        const reason=bigOf(item,name,amount);if(reason){row.livingBig+=amount;row.bigItems.push({date:day(item.date),amount,description:String(item.description||'').slice(0,120),category:name,member,reason})}
      }
      if(SAVINGS_EXEMPT_GROUPS.has(group))row.exemptExpense+=amount;
    }
  }
  return months.map(month=>{const row=rows.get(month);return {...row,livingRegular:row.livingExpense-row.livingBig,net:row.income-row.expense,saved:row.income-row.expense+row.exemptExpense,rate:row.income>0?(row.income-row.expense+row.exemptExpense)/row.income:null}});
}

function buildSavings(books,transactions,today,config){
  const categories=new Set((config.savingsInterestCategories||[]).map(norm)),yearAgo=addDays(today,-365);
  const rows=books.filter(item=>item.active).map(item=>{
    const meta=item.savingMeta||{},principal=Math.max(0,num(item.balance)),rate=num(item.interest);
    const elapsed=meta.startDate?Math.min(Math.max(0,dayDiff(meta.startDate,today)),meta.maturityDate?dayDiff(meta.startDate,meta.maturityDate):Infinity):null;
    return {id:item.id,name:item.name,bank:meta.bank||'',principal,rate,startDate:meta.startDate||null,maturityDate:meta.maturityDate||null,accrued:elapsed===null?null:simpleInterest(principal,rate,elapsed),yearly:principal*rate/100};
  });
  const rated=rows.filter(item=>item.rate>0&&item.principal>0),ratedPrincipal=sum(rated,item=>item.principal);
  const realized12m=sum(transactions.filter(item=>item.type==='deposit'&&categories.has(norm(item.category))&&day(item.date)>yearAgo&&day(item.date)<=today),item=>item.amount);
  return {rows,principal:sum(rows,item=>item.principal),rate:ratedPrincipal?sum(rated,item=>item.principal*item.rate)/ratedPrincipal:null,accrued:sum(rows,item=>item.accrued),yearly:sum(rows,item=>item.yearly),realized12m};
}

function livingCategories(rows,window){
  const totals={};for(const row of rows)for(const [name,amount] of Object.entries(row.living||{}))totals[name]=(totals[name]||0)+amount;
  return Object.entries(totals).map(([name,amount])=>({name,amount:amount/window})).filter(item=>item.amount>0.5).sort((a,b)=>b.amount-a.amount);
}
// Cảnh báo dữ liệu thành viên chưa đủ (chỉ ở hồ sơ nhóm): chi sinh hoạt bình quân của một thành viên trong cửa sổ tính chi phí
// dưới MEMBER_LOW_RATIO mức bình quân của chính họ ở cùng số tháng ngay trước đó, hoặc gần bằng 0 trong khi trước đó có chi đều.
const MEMBER_LOW_RATIO=0.2,MEMBER_MIN_PREVIOUS=1_000_000,MEMBER_NEAR_ZERO=200_000;
function memberWarnings(rows,previousRows,members){
  const out=[];
  for(const member of members){
    const recent=rows.length?sum(rows,row=>row.byMember[member]||0)/rows.length:0,before=previousRows.length?sum(previousRows,row=>row.byMember[member]||0)/previousRows.length:0;
    if(!(before>=MEMBER_MIN_PREVIOUS))continue;
    if(recent<before*MEMBER_LOW_RATIO||recent<MEMBER_NEAR_ZERO)out.push({member,recent,previous:before,months:rows.length,emptyMonths:rows.filter(row=>!(row.byMember[member]>0)).length});
  }
  return out;
}
// living (tùy chọn): {parentOf, threshold, regular:Set hạng mục cha luôn tính tháng, annual: hàm từ khóa một lần/năm} — cùng thiết lập với ngân sách nhóm.
// members (tùy chọn): tên hồ sơ thành viên khi đang xem hồ sơ nhóm.
function buildHealth({today,config,assets,liabilities,transactions,budgets,prices,categoryGroups=new Map(),living:livingSettings={},members=null,memberIds=null}){
  const month=today.slice(0,7),window=config.windowMonths||6,livingWindow=config.livingWindowMonths||12;
  const groupOfCategory=name=>{const saved=categoryGroups.get(norm(name));return CATEGORY_GROUP_KEYS.has(saved)?saved:defaultCategoryGroup(name,config)};
  const groupOf=item=>item.group||invest.accountGroup(item.name,item.typeLabel,item.notes,config);
  // Hồ sơ tổng hợp: loại trừ các tài khoản nợ nội bộ giữa thành viên cùng nhóm để không làm phồng Tổng tài sản (phải thu) và Tổng nợ phải trả.
  const internalMemberIds=Array.isArray(memberIds)&&memberIds.length>1?new Set(memberIds.map(String)):null;
  const effectiveLiabilities=internalMemberIds?liabilities.filter(item=>!internalLoanLib.isInternalInGroup(item,internalMemberIds)):liabilities;
  const counted=[...assets,...effectiveLiabilities].filter(item=>item.active&&item.includeNetWorth);
  const parentOf=livingSettings.parentOf||(name=>name),regular=livingSettings.regular||new Set(),annual=livingSettings.annual||(()=>'');
  const threshold=Number(livingSettings.threshold)>0?Number(livingSettings.threshold):budgetLib.BIG_DEFAULT;
  const bigOf=(item,name,amount)=>budgetLib.bigReason({item,name,amount,threshold,regular,annual});
  // Đủ tháng cho điểm diễn biến cũ nhất (12 tháng trước) cộng cửa sổ chi phí sinh hoạt kết thúc ở điểm đó.
  const flowMonths=Array.from({length:12+livingWindow},(_,index)=>shiftMonth(month,index-(12+livingWindow-1)));
  const flow=monthlyFlow(transactions,flowMonths,config,groupOfCategory,{parentOf,bigOf,internalMemberIds}),previous=flow.filter(row=>row.month<month).slice(-window),lastYear=flow.filter(row=>row.month<month).slice(-12);
  const incomeTotal=sum(previous,row=>row.income),expenseTotal=sum(previous,row=>row.expense),exemptTotal=sum(previous,row=>row.exemptExpense),incomeAverage=incomeTotal/window;
  // Chi phí sinh hoạt = chi thường xuyên bình quân + chi lớn một lần bình quân, cùng cửa sổ livingWindow tháng đã kết thúc (mặc định 12).
  // Dữ liệu chưa đủ livingWindow tháng (hồ sơ mới) thì chia theo số tháng thực có, tính từ tháng có giao dịch đầu tiên.
  const firstMonth=transactions.reduce((first,item)=>{const value=day(item.date).slice(0,7);return /^\d{4}-\d{2}$/.test(value)&&(!first||value<first)?value:first},'')||month;
  const divisorAt=endMonth=>Math.max(1,Math.min(livingWindow,monthsBetween(firstMonth,endMonth)+1));
  const livingRows=flow.filter(row=>row.month<month).slice(-livingWindow),livingDivisor=divisorAt(shiftMonth(month,-1));
  const livingRegular=sum(livingRows,row=>row.livingRegular)/livingDivisor,livingBig=sum(livingRows,row=>row.livingBig)/livingDivisor,livingCost=livingRegular+livingBig;
  const bigItems=livingRows.flatMap(row=>row.bigItems).sort((a,b)=>b.amount-a.amount);
  const memberNames=Array.isArray(members)&&members.length>1?members:[];
  const earlierRows=memberNames.length?monthlyFlow(transactions,Array.from({length:livingWindow},(_,index)=>shiftMonth(month,index-2*livingWindow)),config,groupOfCategory,{parentOf,internalMemberIds}).filter(row=>row.month>=firstMonth):[];

  // Tài sản ròng: 12 cuối tháng gần nhất + hôm nay.
  const dates=[...Array.from({length:12},(_,index)=>monthEnd(shiftMonth(month,index-12))),today],snapshots=balanceSnapshots(counted,transactions,dates);
  const netWorthSeries=dates.map(date=>({date,value:sum([...snapshots.get(date).values()])}));
  const netWorthHistoryData=netWorthHistory({counted,liabilities:effectiveLiabilities,groupOf,transactions,today});

  // Gom số dư hiện tại theo nhóm. Số dư âm của ví/tài khoản thường không phải nợ vay nên tách riêng, không trừ vào quỹ.
  const totals={cash:0,savings:0,securities:0,gold:0,forex:0,realEstate:0,fixed:0,earmarked:0,receivables:0},overdrawn=[],cardDebts=[],loanDebts=[];let allowance=0;
  for(const item of counted){
    const balance=num(item.balance),group=effectiveLiabilities.includes(item)?'liability':groupOf(item);
    // Tài khoản đối trừ "Dự phòng phải thu khó đòi" (số dư âm) trừ thẳng vào khoản phải thu, nên cho vay hiển thị theo giá trị thuần.
    if(group==='provision'){totals.receivables+=balance;allowance-=balance}
    else if(group==='liability'){if(balance>0)totals.receivables+=balance;else if(balance<0)loanDebts.push({name:item.name,amount:-balance,kind:'loan'})}
    else if(group==='card'){if(balance<0)cardDebts.push({name:item.name,amount:-balance,kind:'card'});else totals.fixed+=balance}
    else if(balance<0)overdrawn.push({name:item.name,amount:-balance});
    else totals[group]=(totals[group]||0)+balance;
  }
  const debtRows=[...loanDebts,...cardDebts].sort((a,b)=>b.amount-a.amount),debtTotal=sum(debtRows,item=>item.amount),assetTotal=sum(Object.values(totals));

  const holdings=invest.buildInvestments({accounts:counted.filter(item=>!effectiveLiabilities.includes(item)),transactions,prices:prices||{},today,config});
  const goldValue=sum(holdings.gold,item=>item.value),forexValue=sum(holdings.forex,item=>item.value),savings=buildSavings(counted.filter(item=>groupOf(item)==='savings'),transactions,today,config);

  // Số tháng sống được = tài sản chia chi phí sinh hoạt TB 6 tháng, theo 3 nhóm tài sản:
  // nhóm 1: tài khoản thanh khoản (đã trừ dư nợ thẻ tín dụng) + sổ tiết kiệm; nhóm 2: thêm tài khoản đầu tư; nhóm 3: toàn bộ (thêm tài sản khác, cho vay, trừ nợ vay).
  // Ví/tài khoản bị âm (chi hộ chưa ghi nguồn tiền) không tính, vì không phải nợ thật.
  // Nhà đang ở (bất động sản đánh dấu "Nhà đang ở" ở trang Đầu tư) và tài sản cố định đặt theo tên ở accountGroups.fixed chỉ tính vào nhóm 3:
  // không phải tiền để sống. Căn nhà vẫn là bất động sản ở trang Đầu tư và trong tài sản ròng; cho thuê / đầu tư thì bỏ đánh dấu là về lại nhóm 2.
  const fixedNames=new Set((config.accountGroups?.fixed||[]).map(norm));
  const tierGroupOf=item=>fixedNames.has(norm(item.name))||(item.invest||invest.parseInvestMeta(item.notes))?.residence?'fixed':groupOf(item);
  // realEstate: phần bất động sản trong từng nhóm (nhóm 2: BĐS đầu tư/cho thuê; nhóm 3: thêm nhà đang ở) — kịch bản về hưu cảnh báo khi BĐS chiếm phần lớn,
  // vì phép tính coi mọi tài sản như tiền rút dần được.
  const tiersOf=(accounts,balanceOf,goldForex)=>{
    let liquid=0,card=0,savingsSum=0,investments=goldForex,others=0,estateInvest=0,estateHome=0;
    for(const item of accounts){
      const balance=num(balanceOf(item)),group=effectiveLiabilities.includes(item)?'liability':tierGroupOf(item);
      if(group==='realEstate')estateInvest+=balance;else if(group==='fixed'&&groupOf(item)==='realEstate')estateHome+=Math.max(0,balance);
      if(group==='cash'||group==='earmarked')liquid+=Math.max(0,balance);
      else if(group==='card')card+=balance;
      else if(group==='savings')savingsSum+=Math.max(0,balance);
      else if(group==='securities'||group==='realEstate')investments+=balance;
      else if(group==='fixed')others+=Math.max(0,balance);
      else if(group==='liability'||group==='provision')others+=balance;
    }
    const tier1=liquid+card+savingsSum,tier2=tier1+investments,tier3=tier2+others;
    return {liquid:liquid+card,savings:savingsSum,investments,others,tier1,tier2,tier3,realEstate:{tier1:0,tier2:estateInvest,tier3:estateInvest+estateHome}};
  };
  const withMonths=(values,living)=>({...values,living,tier1Months:ratio(values.tier1,living),tier2Months:ratio(values.tier2,living),tier3Months:ratio(values.tier3,living)});
  const goldForexNow=goldValue+forexValue,runwayNow=withMonths(tiersOf(counted,item=>item.balance,goldForexNow),livingCost);

  // Diễn biến theo tháng: tại mỗi cuối tháng, tài sản khi đó chia chi phí sinh hoạt TB 6 tháng kết thúc ở tháng đó.
  // Dùng cả tài khoản nay đã tắt (khi đó còn tiền); vàng và ngoại tệ định giá theo giá đã lưu gần nhất trước ngày đó (chưa có thì giá hiện tại).
  const historic=[...assets,...effectiveLiabilities].filter(item=>item.includeNetWorth),historicSnapshots=balanceSnapshots(historic,transactions,dates),goldHistory=prices?.gold?.history||[];
  const goldAt=date=>{const base=prices?.gold;if(!base)return null;let found=goldHistory[0]?{price:goldHistory[0][1]}:{price:base.price};for(const [day,price] of goldHistory){if(day<=date)found={price};else break}return {...base,price:found.price}};
  const fxAt=date=>{const base=prices?.fx;if(!base)return null;const rates={...base.rates};for(const [code,history] of Object.entries(base.history||{})){let found=null;for(const [day,rate] of history){if(day<=date)found=rate;else break}if(found&&rates[code])rates[code]={...rates[code],rate:found}}return {...base,rates}};
  const livingAt=date=>{const index=flow.findIndex(row=>row.month===date.slice(0,7)),rows=flow.slice(Math.max(0,index-livingWindow+1),index+1);return rows.length?sum(rows,row=>row.livingExpense)/divisorAt(date.slice(0,7)):0};
  const runwaySeries=dates.map(date=>{
    if(date===today)return {date,...runwayNow,gold:goldValue,forex:forexValue,divisor:livingDivisor};
    const snapshot=historicSnapshots.get(date),datedPrices={gold:goldAt(date),fx:fxAt(date)};
    let goldThen=0,forexThen=0;
    for(const item of historic){
      const group=effectiveLiabilities.includes(item)?'liability':groupOf(item);if(group!=='gold'&&group!=='forex')continue;
      const known=(group==='gold'?holdings.gold:holdings.forex).find(entry=>String(entry.id)===String(item.id));
      const value=num(invest.buildPosition({...item,balance:num(snapshot.get(String(item.id))),invest:item.invest},group,transactions,datedPrices,config,{asOf:date,assumeConfigured:Boolean(known?.configured)}).value);
      if(group==='gold')goldThen+=value;else forexThen+=value;
    }
    return {date,...withMonths(tiersOf(historic,item=>snapshot.get(String(item.id)),goldThen+forexThen),livingAt(date)),gold:goldThen,forex:forexThen,divisor:divisorAt(date.slice(0,7))};
  });
  const groupTotals={};for(const row of livingRows)for(const [group,amount] of Object.entries(row.groups))groupTotals[group]=(groupTotals[group]||0)+amount;

  // Bảng tra hạng mục chi → nhóm để màn Báo cáo gom chi tiêu và tính tỷ lệ tiết kiệm đúng như ở đây.
  const categoryMap={};for(const item of transactions)if(item.type==='withdrawal'&&item.category&&!(item.category in categoryMap))categoryMap[item.category]=groupOfCategory(item.category);

  return {
    asOf:today,month,
    categories:{groups:CATEGORY_GROUPS,map:categoryMap,exempt:[...SAVINGS_EXEMPT_GROUPS]},
    flow:{rows:flow.slice(-12).map(({bigItems,byMember,...row})=>row),target:config.savingsRateTarget,
      currentMonth:(({bigItems,byMember,...row})=>row)(flow.find(row=>row.month===month)),
      averageRate:ratio(incomeTotal-expenseTotal+exemptTotal,incomeTotal),exemptTotal,exemptLabels:CATEGORY_GROUPS.filter(group=>SAVINGS_EXEMPT_GROUPS.has(group.key)).map(group=>group.label),window},
    budget:budgets?{scopeName:budgets.scopeName||null,limit:budgets.totals.limit,spent:budgets.totals.spent,percent:budgets.totals.percent,unbudgetedCount:budgets.totals.unbudgetedCount,withLimit:budgets.rows.filter(row=>row.limit>0).length,top:budgets.rows.filter(row=>row.limit>0).slice(0,5)}:null,
    netWorth:{series:netWorthSeries,history:netWorthHistoryData,current:netWorthSeries.at(-1).value,
      composition:[['cash','Tiền mặt & ngân hàng'],['savings','Tiết kiệm'],['securities','Chứng khoán'],['gold','Vàng'],['forex','Ngoại tệ'],['realEstate','Bất động sản'],['fixed','Tài sản khác'],['earmarked','Quỹ có mục đích riêng'],['receivables','Cho vay (phải thu)']].map(([key,label])=>({key,label,value:totals[key]||0})).filter(item=>item.value>0),
      assets:assetTotal,debt:debtTotal,overdrawn},
    // categories: chi phí sinh hoạt trung bình theo từng hạng mục CHA (cùng cửa sổ, gồm cả chi lớn) — để báo cáo trừ đúng các hạng mục sẽ không còn khi về già.
    // livingMonths: chi sinh hoạt theo hạng mục cha từng tháng — để báo cáo tính chi phí của từng mức tự do tài chính tại mỗi điểm diễn biến (chia cho divisor của điểm đó).
    // regular/big: hai phần của livingCost (chi thường xuyên + chi lớn một lần bình quân); bigItems: các khoản chi lớn trong cửa sổ.
    runway:{livingCost,window:livingWindow,divisor:livingDivisor,regular:livingRegular,big:livingBig,threshold,bigItems:bigItems.slice(0,30),bigCount:bigItems.length,
      months:livingRows.map(row=>({month:row.month,value:row.livingExpense,regular:row.livingRegular,big:row.livingBig})),categories:livingCategories(livingRows,livingDivisor),
      livingMonths:flow.map(row=>({month:row.month,living:Object.fromEntries(Object.entries(row.living).map(([name,amount])=>[name,Math.round(amount)]))})),
      groups:CATEGORY_GROUPS.map(group=>({...group,amount:(groupTotals[group.key]||0)/livingDivisor})),
      memberWarnings:memberNames.length?memberWarnings(livingRows.filter(row=>row.month>=firstMonth),earlierRows,memberNames):[],
      now:runwayNow,series:runwaySeries,overdrawn,
      min:config.emergencyMonths.min,target:config.emergencyMonths.target},
    debt:{total:debtTotal,rows:debtRows,receivables:totals.receivables+allowance,allowance,receivablesNet:totals.receivables,assets:assetTotal,
      toAssets:ratio(debtTotal,assetTotal),
      toIncome:ratio(debtTotal,sum(lastYear,row=>row.income)),
      serviceRatio:ratio(sum(previous,row=>row.repay)/window,incomeAverage),
      monthlyRepay:sum(previous,row=>row.repay)/window,monthlyIncome:incomeAverage,
      warn:config.debtServiceLimit.warn,danger:config.debtServiceLimit.danger},
    investments:{savings,securities:holdings.securities,gold:holdings.gold,forex:holdings.forex,realEstate:holdings.realEstate,prices:{gold:prices?.gold?{...prices.gold,history:undefined}:null,fx:prices?.fx?{fetchedOn:prices.fx.fetchedOn,date:prices.fx.date}:null}}
  };
}

module.exports={buildHealth,netWorthHistory,balanceSnapshots,CATEGORY_GROUPS,defaultCategoryGroup};
