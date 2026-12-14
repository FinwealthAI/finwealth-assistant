// Công cụ dữ liệu cho cố vấn tài chính. Mỗi công cụ đọc qua advisor-reader (tức qua API của ứng dụng bằng phiên của người hỏi) rồi nén về bản tóm tắt gọn:
// model không cần và không nên nhìn cả JSON thô hàng trăm KB. Con số nào cũng lấy từ hệ thống; cảnh báo ("findings") và phép tính tài chính do code làm, model chỉ giải thích.
const {ReaderError,maskIdentifiers,plain}=require('./advisor-reader');
const actions=require('./advisor-actions');
const goalsLib=require('./goals');
const freedomLib=require('./freedom');

const MAX_TOOL_CHARS=30_000;
const num=value=>Number.isFinite(Number(value))?Math.round(Number(value)):0;
const money2=value=>Number.isFinite(Number(value))?Math.round(Number(value)*100)/100:null;
const pct=fraction=>Number.isFinite(Number(fraction))&&fraction!==null?Math.round(Number(fraction)*1000)/10:null;
const day=value=>String(value||'').slice(0,10);
const text=(value,max=160)=>{const clean=maskIdentifiers(String(value??'').replace(/\[WALLET_[A-Z_]+\]\{.*?\}(?=\s|$)/gs,'').replace(/\s+/g,' ').trim());return clean.length>max?`${clean.slice(0,max)}…`:clean};
const NOISE_KEYS=new Set(['createdAt','updatedAt','notes','anchorDate','ids','items','monthItems']);
// Chỉ lấy các trường đơn giản (chuỗi, số, boolean) — chịu được việc API thêm trường, và loại các mảng/đối tượng lồng nhau nặng.
const scalars=(object,omit=[])=>Object.fromEntries(Object.entries(object||{}).filter(([key,value])=>!NOISE_KEYS.has(key)&&!omit.includes(key)&&(typeof value==='number'||typeof value==='boolean'||(typeof value==='string'&&value!==''))).map(([key,value])=>[key,typeof value==='string'?text(value):value]));
const topRows=(rows,max,order)=>{const sorted=order?[...rows].sort(order):rows;return {rows:sorted.slice(0,max),omitted:Math.max(0,sorted.length-max)}};
const ageOf=(birth,today)=>{const born=day(birth);if(!/^\d{4}-\d{2}-\d{2}$/.test(born))return null;let age=Number(today.slice(0,4))-Number(born.slice(0,4));if(today.slice(5)<born.slice(5))age-=1;return age};
const daysUntil=(date,today)=>Math.round((Date.parse(`${day(date)}T00:00:00Z`)-Date.parse(`${today}T00:00:00Z`))/86400000);
const finding=(code,severity,message,evidence={})=>({code,severity,text:message,evidence});

// ---- Kiểm tra tham số (tập con JSON Schema đủ cho các công cụ ở đây: chuỗi, số, boolean, enum, mảng và đối tượng lồng nhau) ----
function validateValue(rule,item,at){
  if(rule.type==='array'){
    if(!Array.isArray(item))return {error:`${at} phải là một danh sách.`};
    if(rule.maxItems&&item.length>rule.maxItems)return {error:`${at} tối đa ${rule.maxItems} phần tử.`};
    const value=[];
    for(const [index,element] of item.entries()){const checked=validateValue(rule.items,element,`${at}[${index+1}]`);if(checked.error)return checked;value.push(checked.value)}
    return {value};
  }
  if(rule.type==='object')return validateObject(rule,item,at);
  if(rule.type==='integer'||rule.type==='number'){
    const number=Number(item);
    if(!Number.isFinite(number)||(rule.type==='integer'&&!Number.isInteger(number)))return {error:`${at} phải là số${rule.type==='integer'?' nguyên':''}.`};
    if(rule.minimum!==undefined&&number<rule.minimum)return {error:`${at} phải ≥ ${rule.minimum}.`};
    if(rule.maximum!==undefined&&number>rule.maximum)return {error:`${at} phải ≤ ${rule.maximum}.`};
    return {value:number};
  }
  if(rule.type==='boolean'){if(typeof item!=='boolean')return {error:`${at} phải là true/false.`};return {value:item}}
  const textValue=String(item).normalize('NFC').trim();
  if(rule.maxLength&&textValue.length>rule.maxLength)return {error:`${at} quá dài.`};
  if(rule.pattern&&!new RegExp(rule.pattern).test(textValue))return {error:`${at} sai định dạng${rule.format?` (${rule.format})`:''}.`};
  if(rule.enum&&!rule.enum.includes(textValue))return {error:`${at} phải là một trong: ${rule.enum.join(', ')}.`};
  return {value:textValue};
}
function validateObject(schema,input,at=''){
  const source=input&&typeof input==='object'&&!Array.isArray(input)?input:{},value={},prefix=at?`${at}.`:'';
  for(const key of Object.keys(source))if(!schema.properties?.[key])return {error:`Tham số không hợp lệ: ${prefix}${key}.`};
  for(const key of schema.required||[])if(source[key]===undefined||source[key]===null||source[key]==='')return {error:`Thiếu tham số bắt buộc: ${prefix}${key}.`};
  for(const [key,rule] of Object.entries(schema.properties||{})){
    const item=source[key];if(item===undefined||item===null||item==='')continue;
    const checked=validateValue(rule,item,`${prefix}${key}`);if(checked.error)return checked;
    value[key]=checked.value;
  }
  return {value};
}
const validateInput=(schema,input)=>validateObject(schema,input,'');

// ---- Cảnh báo tất định (chỉ phát hiện theo ngưỡng cấu hình, không kết luận nguyên nhân) ----
function overviewFindings(health){
  const out=[],runway=health.runway||{},now=runway.now||{},flow=health.flow||{},debt=health.debt||{},budget=health.budget||{};
  const min=num(runway.min),target=num(runway.target);
  if(now.tier1Months<0)out.push(finding('liquid_negative','high','Tiền mặt/ngân hàng/tiết kiệm trừ đi dư nợ thẻ đang âm.',{tier1:num(now.tier1),liquid:num(now.liquid)}));
  else if(min&&now.tier1Months<min)out.push(finding('emergency_fund_below_min','high',`Quỹ khẩn cấp (tiền mặt, ngân hàng, tiết kiệm) chỉ đủ ${money2(now.tier1Months)} tháng sinh hoạt, dưới mức tối thiểu ${min} tháng.`,{months:money2(now.tier1Months),min,target}));
  else if(target&&now.tier1Months<target)out.push(finding('emergency_fund_below_target','info',`Quỹ khẩn cấp đủ ${money2(now.tier1Months)} tháng, trên mức tối thiểu ${min} nhưng dưới mục tiêu ${target} tháng.`,{months:money2(now.tier1Months),min,target}));
  if(Number.isFinite(flow.averageRate)&&flow.target&&flow.averageRate*100<flow.target)out.push(finding('savings_rate_below_target','warn',`Tỷ lệ tiết kiệm trung bình ${flow.window||''} tháng là ${pct(flow.averageRate)}%, dưới mục tiêu ${flow.target}%.`,{averageRatePct:pct(flow.averageRate),targetPct:flow.target}));
  const service=Number.isFinite(debt.serviceRatio)?debt.serviceRatio*100:null;
  if(service!==null&&debt.danger&&service>=debt.danger)out.push(finding('debt_service_danger','high',`Tiền trả nợ hằng tháng chiếm ${money2(service)}% thu nhập, vượt ngưỡng nguy hiểm ${debt.danger}%.`,{servicePct:money2(service),danger:debt.danger}));
  else if(service!==null&&debt.warn&&service>=debt.warn)out.push(finding('debt_service_warn','warn',`Tiền trả nợ hằng tháng chiếm ${money2(service)}% thu nhập, vượt ngưỡng cảnh báo ${debt.warn}%.`,{servicePct:money2(service),warn:debt.warn}));
  if((health.netWorth?.overdrawn||[]).length)out.push(finding('overdrawn_accounts','warn','Có tài khoản tiền đang âm số dư.',{count:health.netWorth.overdrawn.length}));
  if(budget.limit>0&&budget.percent>=100)out.push(finding('budget_exceeded','warn',`Đã chi ${money2(budget.percent)}% ngân sách tháng này.`,{limit:num(budget.limit),spent:num(budget.spent)}));
  else if(budget.limit>0&&budget.percent>=80)out.push(finding('budget_near_limit','info',`Đã chi ${money2(budget.percent)}% ngân sách tháng này.`,{limit:num(budget.limit),spent:num(budget.spent)}));
  if(num(debt.receivablesNet)>0)out.push(finding('receivables_unprovisioned','info','Có khoản cho vay chưa được trích dự phòng đủ.',{net:num(debt.receivablesNet)}));
  return out;
}

function overviewDigest(health,months=6){
  const groupLabels=new Map((health.categories?.groups||[]).map(item=>[item.key,item.label]));
  const flow=health.flow||{},runway=health.runway||{},now=runway.now||{},debt=health.debt||{},budget=health.budget||{},netWorth=health.netWorth||{},investments=health.investments||{};
  const monthRow=row=>({month:row.month,income:num(row.income),expense:num(row.expense),livingExpense:num(row.livingExpense),savingsExemptExpense:num(row.exemptExpense),debtRepaid:num(row.repay),saved:num(row.saved),savingRatePct:pct(row.rate),expenseByGroup:Object.fromEntries(Object.entries(row.groups||{}).map(([key,value])=>[groupLabels.get(key)||key,num(value)]))});
  return {
    asOf:health.asOf,currentMonth:health.month,currency:'VND',
    glossary:{savingRate:'(thu − chi + chi thuộc nhóm miễn trừ như đầu tư/bảo hiểm/khấu hao) / thu',runway:'số tháng sinh hoạt trang trải được: tier1 = tiền mặt + ngân hàng + tiết kiệm − dư nợ thẻ; tier2 = tier1 + đầu tư; tier3 = tier2 + tài sản khác',debtService:'trung bình tiền trả nợ mỗi tháng / thu nhập trung bình'},
    netWorth:{current:num(netWorth.current),assets:num(netWorth.assets),debt:num(netWorth.debt),composition:(netWorth.composition||[]).map(item=>({label:item.label,value:num(item.value)})),seriesNote:'monthlySeries: giá trị cuối mỗi tháng, điểm cuối cùng là hôm nay',monthlySeries:(netWorth.series||[]).slice(-13).map(item=>({date:item.date,value:num(item.value)}))},
    cashflow:{currentMonthSoFar:flow.currentMonth?monthRow(flow.currentMonth):null,recentMonths:(flow.rows||[]).slice(-months).map(monthRow),targetSavingRatePct:flow.target,averageSavingRatePct:pct(flow.averageRate),averageWindowMonths:flow.window,savingsExemptLabels:flow.exemptLabels},
    runway:{livingCostPerMonth:num(runway.livingCost),windowMonths:runway.window,liquid:num(now.liquid),savings:num(now.savings),investments:num(now.investments),otherAssets:num(now.others),monthsTier1:money2(now.tier1Months),monthsTier2:money2(now.tier2Months),monthsTier3:money2(now.tier3Months),minMonths:runway.min,targetMonths:runway.target,longTarget:health.runwayPlan?.target?{months:num(health.runwayPlan.target.months),tier:health.runwayPlan.target.tier}:null},
    debt:{total:num(debt.total),items:(debt.rows||[]).map(item=>({name:text(item.name,60),amount:num(item.amount),kind:item.kind})),receivablesLent:num(debt.receivables),receivablesAllowance:num(debt.allowance),debtToAssetsPct:pct(debt.toAssets),debtToYearIncomePct:pct(debt.toIncome),serviceRatioPct:pct(debt.serviceRatio),monthlyRepay:num(debt.monthlyRepay),monthlyIncomeAvg:num(debt.monthlyIncome),warnAtPct:debt.warn,dangerAtPct:debt.danger},
    budget:{limit:num(budget.limit),spent:num(budget.spent),percent:money2(budget.percent),categoriesWithoutBudget:budget.unbudgetedCount},
    investments:{savingsPrincipal:num(investments.savings?.principal),savingsRatePct:investments.savings?.rate==null?null:money2(investments.savings.rate),realizedInterest12m:num(investments.savings?.realized12m),securities:(investments.securities||[]).map(item=>({name:text(item.name,60),value:num(item.balance),totalProfit:num(item.totalProfit)})),gold:(investments.gold||[]).map(item=>({name:text(item.name,60),value:num(item.value??item.balance)})),forex:(investments.forex||[]).map(item=>({name:text(item.name,60),value:num(item.value),unrealized:num(item.unrealized),unrealizedPct:money2(item.unrealizedPct)}))},
    findings:overviewFindings(health),
    findingsNote:'Cảnh báo tính tự động theo ngưỡng cấu hình của ứng dụng; chỉ nêu dấu hiệu, chưa nói nguyên nhân.'
  };
}

function accountsDigest(list,kind){
  const live=list.filter(item=>item.active!==false||num(item.balance)!==0);
  const groups={};for(const item of live)if(item.includeNetWorth!==false){const key=item.group||item.typeLabel||item.type;groups[key]=(groups[key]||0)+num(item.balance)}
  const {rows,omitted}=topRows(live,70,(a,b)=>Math.abs(num(b.balance))-Math.abs(num(a.balance)));
  return {kind,count:live.length,totalsByGroup:groups,accounts:rows.map(item=>({id:item.id,name:text(item.name,60),group:item.group||item.typeLabel,balance:num(item.balance),active:item.active!==false,countsInNetWorth:item.includeNetWorth!==false,...(item.interest?{interestPct:item.interest,interestPeriod:item.interestPeriod}:{}),...(item.savingMeta?{saving:scalars(item.savingMeta,['settledTo'])}:{}),...(item.subOf?{subOf:item.subOf}:{}),...(item.funds?.length?{funds:item.funds.map(fund=>({id:fund.id,name:text(fund.name,60),balance:num(fund.balance)})),bankBalance:num(item.bankBalance)}:{}),...(item.fundOfName?{fundOf:text(item.fundOfName,60)}:{}),...(item.profileName?{profile:item.profileName}:{})})),omitted,
    note:'balance âm ở tài khoản tài sản = đang âm/thấu chi; ở tài khoản nợ = số dư nợ. Số tài khoản/thẻ được che, chỉ giữ 4 số cuối.'};
}

// ---- Giao dịch ----
const INTERNAL_TAG=/^(homewallet-|wallet-ui:)/;
const MOVEMENT_TAGS=new Set(['wallet-ui:lend','wallet-ui:borrow','wallet-ui:collect','wallet-ui:repay','homewallet-provision']);
function classify(item,groupOf){
  if(item.capital||(item.tags||[]).some(tag=>MOVEMENT_TAGS.has(String(tag)))||groupOf(item.category)==='debt')return {kind:'movement',movement:item.capital?'internal':'debt'};
  if(item.type==='deposit')return {kind:'income'};
  if(item.type==='withdrawal')return {kind:'expense'};
  return {kind:'transfer'};
}
function transactionsDigest(rows,{categoryMap={},groupLabels=new Map(),filters={},top=15,groupBy='none'}){
  const groupOf=name=>categoryMap[name]||'other',needle=plain(filters.text),cat=plain(filters.category),acct=plain(filters.account),min=Number(filters.min_amount)||0;
  const all=rows.map(item=>({item,...classify(item,groupOf)}));
  const wanted=filters.type||'default';
  const kindKept=kind=>wanted==='all'||(wanted==='default'?kind==='income'||kind==='expense'||(kind==='movement'&&Boolean(filters.include_movements)):kind===wanted);
  const items=all.filter(({item,kind})=>{
    if(!kindKept(kind))return false;
    if(cat&&!plain(`${item.category} ${item.subcategory}`).includes(cat))return false;
    if(needle&&!plain(item.description).includes(needle))return false;
    if(acct&&!(String(item.sourceId)===acct||String(item.destinationId)===acct||plain(`${item.sourceName} ${item.destinationName}`).includes(acct)))return false;
    return Math.abs(Number(item.amount)||0)>=min;
  });
  const bucketOf=kind=>kind==='income'?'income':kind==='expense'?'expense':'other';
  const totals={income:0,expense:0,other:0,incomeCount:0,expenseCount:0,otherCount:0};
  for(const {item,kind} of items){const bucket=bucketOf(kind);totals[bucket]+=num(item.amount);totals[`${bucket}Count`]++}
  const keyOf={category:({item})=>item.category||'(chưa phân loại)',subcategory:({item})=>`${item.category||'(chưa phân loại)'} › ${item.subcategory||'(không có)'}`,month:({item})=>day(item.date).slice(0,7),account:({item,kind})=>text(kind==='income'?item.destinationName:item.sourceName,60),type:({kind})=>kind,group:({item})=>groupLabels.get(groupOf(item.category))||groupOf(item.category)}[groupBy];
  let breakdown=null;
  if(keyOf){
    const buckets=new Map();
    for(const entry of items){const key=keyOf(entry),bucket=buckets.get(key)||{key,income:0,expense:0,other:0,count:0};bucket[bucketOf(entry.kind)]+=num(entry.item.amount);bucket.count++;buckets.set(key,bucket)}
    const list=[...buckets.values()];
    list.sort(groupBy==='month'?(a,b)=>a.key.localeCompare(b.key):(a,b)=>(b.expense+b.income+b.other)-(a.expense+a.income+a.other));
    breakdown={by:groupBy,...topRows(list,30)};
  }
  const biggest=topRows(items,top,(a,b)=>Math.abs(Number(b.item.amount))-Math.abs(Number(a.item.amount)));
  const hidden=wanted==='default'&&!filters.include_movements?all.filter(entry=>entry.kind==='movement'):[];
  return {
    totals:{income:totals.income,expense:totals.expense,net:totals.income-totals.expense,incomeCount:totals.incomeCount,expenseCount:totals.expenseCount,...(totals.otherCount?{other:totals.other,otherCount:totals.otherCount}:{})},
    breakdown,
    transactions:biggest.rows.map(({item,kind,movement})=>({id:item.id,date:day(item.date),kind,...(movement?{movement}:{}),amount:num(item.amount),category:item.category||'',subcategory:item.subcategory||'',description:text(item.description,100),from:text(item.sourceName,40),to:text(item.destinationName,40),tags:(item.tags||[]).filter(tag=>!INTERNAL_TAG.test(String(tag))).slice(0,4),...(item.profileName?{profile:item.profileName}:{})})),
    matched:items.length,notListed:biggest.omitted,
    excludedMovements:wanted==='default'&&!filters.include_movements?{count:hidden.length,total:hidden.reduce((sum,{item})=>sum+num(item.amount),0),note:'Chuyển nội bộ, vay/cho vay/thu nợ/trả nợ, góp vốn: không tính là thu/chi (giống báo cáo của ứng dụng).'}:undefined
  };
}

// ---- Nợ, thẻ, đầu tư, bảo hiểm, sắp tới ----
function debtsDigest(report,health){
  const lending=report?.lending||{},owing=report?.owing||{};
  const side=part=>({outstanding:num(part.outstanding),issued:num(part.issued),settled:num(part.settled),progressPct:money2(part.progress)});
  const byBalance=(a,b)=>num(b.balance)-num(a.balance);
  const owingRows=topRows(owing.rows||[],20,byBalance),lendingRows=topRows(lending.rows||[],25,byBalance);
  return {
    iOwe:{total:num(health.debt?.total),items:(health.debt?.rows||[]).map(item=>({name:text(item.name,60),amount:num(item.amount),kind:item.kind})),debtToAssetsPct:pct(health.debt?.toAssets),serviceRatioPct:pct(health.debt?.serviceRatio),monthlyRepay:num(health.debt?.monthlyRepay),warnAtPct:health.debt?.warn,dangerAtPct:health.debt?.danger,
      borrowedFromPeople:{...side(owing),rows:owingRows.rows.map(row=>({name:text(row.name,60),balance:num(row.balance)})),omitted:owingRows.omitted}},
    owedToMe:{...side(lending),provisionRequired:num(lending.provision),provisionBooked:num(lending.booked),byRecoveryLevel:lending.byLevel,policy:lending.policy?scalars(lending.policy):null,policyRates:lending.policy?.rates,
      rows:lendingRows.rows.map(row=>({name:text(row.name,60),balance:num(row.balance),issued:num(row.issued),settled:num(row.settled),recoveryLevel:row.level,oldest:day(row.oldest),provision:num(row.provision)})),omitted:lendingRows.omitted},
    glossary:'recoveryLevel: nhóm thu hồi 1 (tốt) → 2 → 3 → 5 (khó/không thể thu hồi); provision = dự phòng nợ phải thu khó đòi theo chính sách.'
  };
}

// Điểm thưởng/hoàn tiền của thẻ: quy tắc từng loại chi tiêu kèm TỶ LỆ HIỆU DỤNG do code tính sẵn (giá trị hoàn lại trên mỗi đồng chi), để model so thẻ mà không phải đoán ý nghĩa của `unit` (số đồng chi cho mỗi lần tích điểm: unit càng lớn thì điểm càng ít).
const effectiveRatePct=(reward,rate)=>{
  const value=Number(rate)||0;
  if(reward.mode!=='points')return Math.round(value*1000)/1000;
  const unit=Number(reward.unit)||0,pointValue=Number(reward.pointValue)||0;
  return unit>0&&pointValue>0?Math.round(value*pointValue/unit*100*1000)/1000:null;
};
function rewardDigest(card){
  const config=card.meta?.reward,api=card.reward;
  if(!config&&!api)return null;
  const reward={...(api||{}),...(config||{}),mode:config?.mode||api?.mode,unit:config?.unit??api?.unit,pointValue:config?.pointValue??api?.pointValue};
  const points=reward.mode==='points',unitName=points?'điểm':'₫',valueOfCap=points?Number(reward.pointValue)||0:1;
  const mapRule=rule=>{
    const matcher=(rule.keywords||[]).length>0||(rule.categories||[]).length>0;
    return {name:text(rule.name,60),effectiveRatePct:effectiveRatePct(reward,rule.rate),appliesTo:matcher?{keywords:(rule.keywords||[]).slice(0,30).map(item=>text(item,30)),categories:(rule.categories||[]).slice(0,10).map(item=>text(item,40))}:'mọi chi tiêu còn lại (mức mặc định)',...(rule.cap>0?{capPerCycle:num(rule.cap),capUnit:unitName}:{})};
  };
  const rules=(config?.rules||[]).map(mapRule);
  const tiers=(config?.tiers||[]).map(tier=>({minSpend:num(tier.minSpend),...(tier.cap!==undefined?{capPerCycle:num(tier.cap),capUnit:unitName}:{}),rules:(tier.rules||[]).map(mapRule)}));
  const allRates=[...rules,...tiers.flatMap(tier=>tier.rules)].map(rule=>rule.effectiveRatePct).filter(rate=>rate!==null),best=allRates.length?Math.max(...allRates):null;
  const capValue=num(config?.cap)>0&&valueOfCap>0?num(config.cap)*valueOfCap:0;
  const current=api?.current,previous=api?.previous,pointsInfo=api?.points;
  return {
    mode:reward.mode,
    unitMeaning:points?`Mỗi ${num(reward.unit)} ₫ chi được 1 lần tích điểm (không phải số điểm); 1 điểm ≈ ${money2(reward.pointValue)} ₫.`:'Hoàn tiền theo % giá trị giao dịch.',
    rules,...(tiers.length?{tiers}:{}),bestRatePct:best,
    ...(config?{cardCapPerCycle:num(config.cap)||null,capUnit:unitName,...(capValue&&best?{spendToReachCapAtBestRate:Math.round(capValue/(best/100))}:{}),minSpendPerCycle:num(config.minSpend)||null,excludedMcc:(config.excludedMcc||[]).slice(0,20),excludedKeywords:(config.excludedKeywords||[]).slice(0,20).map(item=>text(item,30)),excludedCategories:(config.excluded||[]).slice(0,10).map(item=>text(item,40))}:{}),
    currentCycle:current?{open:day(current.open),close:day(current.close),spend:num(current.spend),reward:num(current.reward),rewardValueVnd:num(current.value),eligible:current.eligible,excludedSpend:num(current.excludedSpend),...(current.activeTier?{activeTier:current.activeTier}:{}),...(capValue?{capRemaining:Math.max(0,num(config.cap)-num(current.reward)),capUnit:unitName,...(best?{spendLeftBeforeCapAtBestRate:Math.max(0,Math.round((capValue-num(current.reward)*valueOfCap)/(best/100)))}:{})}:{}),byRule:(current.rows||[]).filter(row=>num(row.spend)>0).map(row=>({name:text(row.name,60),spend:num(row.spend),reward:num(row.reward)}))}:null,
    previousCycle:previous?{close:day(previous.close),spend:num(previous.spend),reward:num(previous.reward),rewardValueVnd:num(previous.value)}:null,
    points:pointsInfo?{asOf:day(pointsInfo.asOf),balance:num(pointsInfo.balance),pendingThisCycle:num(pointsInfo.pending),expiringWithin30Days:num(pointsInfo.expiring),valueVnd:num(pointsInfo.value),stale:Boolean(pointsInfo.stale)}:null,
    caveat:'Quy tắc nhận diện chi tiêu theo từ khóa/hạng mục trong sổ (sổ không có mã ngành của đơn vị chấp nhận thẻ), nên tỷ lệ thực tế do ngân hàng tính theo loại giao dịch có thể khác. Trần tính theo số điểm/tiền THƯỞNG đã nhận (reward), không phải theo tổng chi: chi ở mức 0,1% chỉ tốn rất ít trần. Tỷ lệ phí giao dịch ngoại tệ không có trong cấu hình thẻ.'
  };
}
// Nhãn trạng thái sao kê bằng lời, để model không hiểu "due" (còn trong hạn) thành "quá hạn".
function statementStatusText(statement){
  const days=Number(statement.daysLeft);
  if(statement.status==='clear')return 'Sao kê không có dư nợ phải trả.';
  if(statement.status==='paid')return 'Đã trả đủ sao kê.';
  if(statement.status==='overdue')return `QUÁ HẠN ${num(statement.daysLate)} ngày, chưa trả đủ.`;
  if(statement.status==='due')return days>0?`Chưa đến hạn (còn ${days} ngày), chưa trả đủ; chưa bị tính lãi hay phí phạt.`:days===0?'Hạn thanh toán là hôm nay, chưa trả đủ.':'';
  return '';
}
function cardsDigest(data){
  const cards=(data.cards||[]).map(card=>{
    const utilization=Number(card.utilization),statement=card.statement||{},fee=card.fee||{};
    return {id:card.id,name:text(card.name,60),active:card.active,configured:card.configured,debt:num(card.debt),limit:num(card.limit),available:num(card.available),utilizationPct:Number.isFinite(utilization)?utilization:null,
      ...(card.meta?.ref?{ref:scalars(card.meta.ref)}:{}),
      terms:card.meta?scalars({bank:card.meta.bank,apr:card.meta.apr,minPayPct:card.meta.minPayPct,lateFee:card.meta.lateFee,annualFee:card.meta.annualFee,statementDay:card.meta.statementDay,dueOffset:card.meta.dueOffset,limitGroup:card.meta.limitGroup}):null,
      cycle:card.cycle?scalars(card.cycle):null,statement:{...scalars(statement),statusText:statementStatusText(statement)},recentStatements:(card.statements||[]).slice(-4).map(item=>scalars(item)),annualFee:scalars(fee),reward:rewardDigest(card),payFrom:card.payFrom?{name:text(card.payFrom.name,50),balance:num(card.payFrom.balance)}:null,sharedLimit:card.limitShared?scalars(card.limitShared):null,
      recentEntries:(card.entries||[]).slice(0,8).map(entry=>({date:day(entry.date),kind:entry.kind,amount:num(entry.amount),description:text(entry.description,60)})),
      findings:[...(utilization>=70?[finding('card_utilization_high','warn',`Đang dùng ${utilization}% hạn mức thẻ.`,{utilization})]:utilization>=30?[finding('card_utilization_moderate','info',`Đang dùng ${utilization}% hạn mức thẻ (mức thường được khuyến nghị là dưới 30%).`,{utilization})]:[]),...(statement.daysLate>0?[finding('card_payment_late','high','Sao kê đã quá hạn thanh toán.',{daysLate:statement.daysLate})]:[])]};
  });
  // So thẻ nào cho điểm/hoàn tiền cao hơn: mọi quy tắc của mọi thẻ xếp theo tỷ lệ hiệu dụng (cùng một thang, không phụ thuộc cách mỗi thẻ khai `unit`).
  const rewardComparison=cards.flatMap(card=>(card.reward?.rules||[]).filter(rule=>rule.effectiveRatePct!==null).map(rule=>({card:card.name,rule:rule.name,effectiveRatePct:rule.effectiveRatePct,appliesTo:rule.appliesTo,...(rule.capPerCycle?{capPerCycle:rule.capPerCycle,capUnit:rule.capUnit}:{})}))).sort((a,b)=>b.effectiveRatePct-a.effectiveRatePct).slice(0,12);
  return {asOf:data.asOf,cards,...(rewardComparison.length?{rewardComparison}:{}),alerts:(data.alerts||[]).slice(0,10).map(alert=>typeof alert==='string'?text(alert,200):scalars(alert)),note:'utilizationPct tính theo hạn mức riêng của từng thẻ; thẻ chung hạn mức xem sharedLimit. So điểm/hoàn tiền giữa các thẻ bằng effectiveRatePct (rewardComparison), không so trực tiếp `unit`.'};
}

function investmentsDigest(data,health){
  const holding=item=>({id:item.id,name:text(item.name,60),kind:item.kind,bookBalance:num(item.balance),...scalars(item,['id','name','kind','balance','defaultKey','configured','years','entries','moves','trades','pendingYear']),...(item.lots?{lots:item.lots.slice(0,12).map(lot=>scalars(lot))}:{}),...(item.moves?{recentMoves:item.moves.slice(0,3).map(move=>({date:move.date,amount:num(move.amount),description:text(move.description,60)}))}:{})});
  const holdings=data.holdings||{},savings=health.investments?.savings||{};
  return {
    asOf:data.asOf,
    prices:{gold:data.prices?.gold?scalars(data.prices.gold):null,fx:data.prices?.fx?{date:data.prices.fx.date,rates:Object.fromEntries(Object.entries(data.prices.fx.rates||{}).slice(0,12))}:null},
    securities:(holdings.securities||[]).map(holding),gold:(holdings.gold||[]).map(holding),forex:(holdings.forex||[]).map(holding),realEstate:(holdings.realEstate||[]).map(holding),
    termDeposits:{principal:num(savings.principal),avgRatePct:savings.rate==null?null:money2(savings.rate),accruedInterest:num(savings.accrued),interestPerYear:num(savings.yearly),realizedInterest12m:num(savings.realized12m),items:(savings.rows||[]).slice(0,20).map(row=>scalars(row))},
    note:'Giá vàng/ngoại tệ là giá tham chiếu cập nhật theo nguồn ghi kèm, không phải giá khớp lệnh. Đây là số liệu ghi sổ của người dùng, không dự báo thị trường.'
  };
}

const insuranceRow=(contract,today)=>({...scalars(contract,['policyNo','insuredBirth','beneficiary','accountId','graceDays','bookGap','valueGap','recordedFees','expensed','openingCost','assumedRate','adminFeeMonth','mandatoryYears','projectionAssumesPremiums','benefitsText']),policyNo:contract.policyNo?text(contract.policyNo,40):undefined,insuredAge:ageOf(contract.insuredBirth,today),latestValue:contract.latestValue?scalars(contract.latestValue):undefined,due:contract.due?scalars(contract.due):undefined,cover:contract.cover?scalars(contract.cover):undefined,claimTotals:contract.claimTotals,benefitCount:(contract.benefits||[]).length,attention:(contract.attention||[]).slice(0,5).map(item=>scalars(item)),note:contract.notes?text(contract.notes,300):undefined});
function insuranceDigest(data,today){
  return {
    asOf:data.asOf,scopeNote:data.group?'Nhóm: gồm hợp đồng của các thành viên mà tài khoản này được xem.':undefined,
    summary:{...scalars(data.summary),attention:(data.summary?.attention||[]).slice(0,10).map(item=>scalars(item))},
    contracts:(data.contracts||[]).map(contract=>insuranceRow(contract,today)),
    coverageByPerson:(data.coverage||[]).map(item=>({insured:text(item.insured,60),totals:item.totals,contracts:(item.contracts||[]).map(name=>text(name,60))})),
    warnings:(data.warnings||[]).slice(0,10).map(item=>typeof item==='string'?text(item,200):scalars(item)),
    note:'Hợp đồng loại "health" chỉ lưu thông tin, không tính vào tài sản/báo cáo chi phí. Xem chi tiết quyền lợi bằng get_insurance_contract.'
  };
}
function insuranceContractDigest(contract,today){
  return {...insuranceRow(contract,today),note:contract.notes?text(contract.notes,1500):undefined,
    benefits:(contract.benefits||[]).slice(0,45).map(benefit=>({product:text(benefit.product,60),category:benefit.category,name:text(benefit.name,100),amount:benefit.amount,basis:text(benefit.basis,140),conditions:text(benefit.conditions,140),waitingDays:benefit.waitingDays,endDate:day(benefit.endDate)})),
    claims:(contract.claims||[]).slice(0,25).map(claim=>scalars(claim)),statements:(contract.statements||[]).slice(-3).map(item=>scalars(item)),audit:(contract.audit||[]).slice(0,5).map(item=>scalars(item))};
}

function socialDigest(data,today){
  return {available:data.available,group:data.group,people:(data.people||[]).map(person=>({profile:person.profileName,configured:person.configured,age:ageOf(person.person?.birth,today),sex:person.person?.sex,paid:person.paid?scalars(person.paid):null,conditions:person.conditions?scalars(person.conditions):null,pension:person.pension?scalars(person.pension):null,contribution:person.contribution?scalars(person.contribution):null,salaryHistory:(person.salaries||[]).slice(-6).map(item=>scalars(item)),params:person.params?scalars(person.params,['sources']):null,notes:(person.notes||[]).slice(0,5).map(item=>text(typeof item==='string'?item:JSON.stringify(item),200))})),
    note:'Ước tính lương hưu BHXH theo quy định đã cấu hình trong ứng dụng; không phải xác nhận của cơ quan BHXH.'};
}

// Mục tiêu tài chính người dùng đã đặt trong tab Mục tiêu (goals.js): tiến độ, số cần góp mỗi tháng, ngày dự kiến đạt, cảnh báo chậm tiến độ và so với khả năng tiết kiệm.
function goalsDigest(data,capacity){
  const goals=(data.goals||[]).filter(goal=>['active','paused','done'].includes(goal.status)).slice(0,30).map(goal=>{
    const view=goal.view||{};
    const months=view.unit==='months',amount=value=>months?Math.round((Number(value)||0)*10)/10:num(value);
    // Góp đều (đặt mức góp mỗi tháng / góp tự động) hay không: mục tiêu không góp đều (góp khi phát sinh, chờ tài sản tăng giá) không có "cần góp mỗi tháng" thực sự;
    // con số của nó là "nếu không góp thêm, đến hạn thiếu bao nhiêu" (đã tính lãi / tăng giá kỳ vọng nếu người dùng đặt).
    const idle=view.idle||null;
    return {id:goal.id,name:text(goal.name,60),kind:goal.kind,contributes:view.regular?'góp đều hằng tháng':'góp khi phát sinh / chờ tài sản tăng giá',
      shortfallIfNoMoreContribution:idle?amount(idle.shortfall):undefined,valueAtDeadlineIfNoMoreContribution:idle?amount(idle.atDeadline):undefined,unit:months?'tháng sống được (chi phí sinh hoạt)':undefined,tier:months?goal.tier:undefined,status:goal.status==='active'?view.status:goal.status,percent:Math.round((Number(view.percent)||0)*10)/10,current:amount(view.current),goalAmount:amount(view.goalAmount),remaining:amount(view.remaining),
      targetDate:goal.targetDate||undefined,daysLeft:Number.isFinite(view.daysLeft)?view.daysLeft:undefined,requiredMonthly:view.requiredMonthly===null||view.requiredMonthly===undefined?undefined:num(view.requiredMonthly),plannedMonthly:goal.monthlyPlan?num(goal.monthlyPlan):undefined,
      paceMonthly:Number.isFinite(view.pace)?num(view.pace):undefined,projectedDate:view.projected?.date||undefined,projectedOnTime:view.projected?.onTime,priority:goal.priority,annualRatePct:goal.annualRate||undefined,inflationPct:view.inflation?.rate??undefined,todayPriceAmount:view.inflation?num(view.inflation.baseAmount):undefined,owner:goal.owner?.label||undefined,
       autoContribution:goal.contribution?.mode==='auto'?{amountMonthly:num(goal.contribution.amount),day:goal.contribution.day,from:text(goal.contribution.sourceName,50),to:text(goal.contribution.targetName,50)}:undefined,
       sharedWith:(goal.sharedWith||[]).length?goal.sharedWith.map(item=>text(item.label||item.email,40)):undefined,sharedWithMe:goal.access==='shared'?true:undefined,
       linkedAccounts:(goal.links||[]).length?goal.links.slice(0,6).map(link=>`${text(link.name,40)}${link.profileLabel?` (${text(link.profileLabel,20)})`:''}${link.mode==='amount'?` · ${num(link.amount).toLocaleString('vi-VN')}₫`:''}${link.missing?` · KHÔNG CÒN${link.lostName?` (sổ cũ: ${text(link.lostName,40)})`:''}`:''}${link.othersText?` · ${link.over?'TÍNH TRÙNG, ':''}cũng dành ${text(link.othersText,120)}`:''}`):undefined,
       contributions:(goal.contributions?.rows||[]).slice(0,6).map(row=>({who:row.label||'chưa rõ nguồn',amount:num(row.amount),percent:Math.round(row.percent)})),savingsNotes:(goal.advice?.notes||[]).filter(note=>note.level==='warn').slice(0,4).map(note=>({account:text(note.account,50),maturityDate:note.maturityDate,code:note.code,gapDays:note.gapDays}))};
  });
  const summary=data.summary||{},cap=capacity&&Number.isFinite(capacity.capacity)?num(capacity.capacity):null,findings=[];
  for(const goal of goals){
    if(goal.status==='behind')findings.push(finding('goal_behind','warn',`Mục tiêu “${goal.name}” đang chậm tiến độ so với kế hoạch đến hạn ${goal.targetDate}${goal.contributes!=='góp đều hằng tháng'?(goal.shortfallIfNoMoreContribution>0?`; người dùng không góp đều (góp khi phát sinh / chờ tài sản tăng giá), nếu không góp thêm thì đến hạn còn thiếu khoảng ${goal.shortfallIfNoMoreContribution.toLocaleString('vi-VN')}${goal.unit?' tháng sống':'₫'}`:''):goal.requiredMonthly?`; cần góp khoảng ${goal.requiredMonthly.toLocaleString('vi-VN')}₫/tháng`:''}.`,{id:goal.id}));
    else if(goal.status==='overdue')findings.push(finding('goal_overdue','warn',`Mục tiêu “${goal.name}” đã quá hạn ${goal.targetDate}, còn thiếu ${goal.unit?`${goal.remaining.toLocaleString('vi-VN')} tháng sống`:`${goal.remaining.toLocaleString('vi-VN')}₫`}.`,{id:goal.id}));
    else if(goal.status==='short'&&goal.shortfallIfNoMoreContribution>0)findings.push(finding('goal_short_at_deadline','info',`Mục tiêu “${goal.name}” không góp đều (góp khi phát sinh / chờ tài sản tăng giá); nếu không góp thêm${goal.annualRatePct?` và tài sản tăng ${goal.annualRatePct}%/năm như người dùng đặt`:' và không tính tăng giá (chưa đặt mức kỳ vọng)'} thì đến hạn ${goal.targetDate} còn thiếu khoảng ${goal.shortfallIfNoMoreContribution.toLocaleString('vi-VN')}${goal.unit?' tháng sống':'₫'}.`,{id:goal.id}));
    else if(goal.status==='achieved')findings.push(finding('goal_achieved','info',`Mục tiêu “${goal.name}” đã đạt, chưa được đánh dấu hoàn thành.`,{id:goal.id}));
    for(const note of goal.savingsNotes||[])findings.push(finding('goal_saving_maturity','warn',note.code==='matured'?`Sổ tiết kiệm ${note.account} (gắn với mục tiêu “${goal.name}”) đã đáo hạn ${note.maturityDate} nhưng chưa tất toán.`:`Sổ tiết kiệm ${note.account} (gắn với mục tiêu “${goal.name}”) đáo hạn ${note.maturityDate}, sau hạn mục tiêu ${goal.targetDate} ${Math.abs(note.gapDays)} ngày.`,{id:goal.id}));
    if(goal.plannedMonthly&&goal.requiredMonthly&&goal.plannedMonthly<goal.requiredMonthly&&['ahead','on_track','behind'].includes(goal.status))findings.push(finding('goal_plan_below_required','info',`Mức dự định góp của “${goal.name}” (${goal.plannedMonthly.toLocaleString('vi-VN')}₫/tháng) thấp hơn mức cần để kịp hạn (${goal.requiredMonthly.toLocaleString('vi-VN')}₫/tháng).`,{id:goal.id}));
  }
  if(cap!==null&&num(summary.requiredMonthly)>0&&cap<num(summary.requiredMonthly))findings.push(finding('goals_exceed_saving_capacity','warn',`Tổng số cần góp mỗi tháng cho các mục tiêu góp đều (${num(summary.requiredMonthly).toLocaleString('vi-VN')}₫) lớn hơn khả năng tiết kiệm trung bình (${cap.toLocaleString('vi-VN')}₫/tháng): cân nhắc kéo dài hạn, giảm số tiền hoặc ưu tiên mục tiêu quan trọng nhất.`,{required:num(summary.requiredMonthly),capacity:cap}));
  for(const item of (data.allocation||[]).slice(0,5))findings.push(finding('goal_account_over_allocated','warn',`Tài khoản ${text(item.name,50)} đang được chia ${num(item.allocated).toLocaleString('vi-VN')}₫ cho nhiều mục tiêu nhưng chỉ có ${num(item.balance).toLocaleString('vi-VN')}₫.`,{over:num(item.over)}));
  return {asOf:data.today,summary:scalars(summary,['capacity','capacityGap']),savingCapacityMonthly:cap===null?undefined:cap,goals,findings};
}

function upcomingDigest(data,health){
  const liquid=num(health.runway?.now?.liquid),out=num(data.summary?.out);
  return {asOf:data.asOf,days:data.days,summary:scalars(data.summary),liquidNow:liquid,
    items:(data.items||[]).slice(0,40).map(item=>({date:item.date,daysLeft:item.daysLeft,status:item.status,kind:item.kind,direction:item.direction,title:text(item.title,80),detail:text(item.detail,100),amount:num(item.amount),estimated:Boolean(item.estimated),who:item.who||undefined})),
    findings:[...(out>0&&out>liquid?[finding('upcoming_outflow_exceeds_liquid','warn',`Khoản phải chi trong ${data.days} ngày (${out.toLocaleString('vi-VN')}₫) lớn hơn tiền mặt/ngân hàng hiện có sau khi trừ dư nợ thẻ (${liquid.toLocaleString('vi-VN')}₫).`,{out,liquid})]:[]),...((data.summary?.overdue||0)>0?[finding('overdue_items','high',`Có ${data.summary.overdue} khoản đã quá hạn.`,{overdue:data.summary.overdue})]:[])],
    errors:(data.errors||[]).slice(0,5).map(item=>text(typeof item==='string'?item:JSON.stringify(item),160))};
}

function billsDigest(data){
  return {month:data.month,summary:scalars(data.summary),bills:(data.rows||[]).filter(row=>row.active!==false).slice(0,40).map(row=>({name:text(row.name,60),amount:num(row.amountAvg),frequency:row.repeatLabel,nextDate:row.nextDate,paidThisMonth:Boolean(row.paid),autoPosted:Boolean(row.rule?.auto),category:row.rule?.category||undefined,from:text(row.rule?.accountName,40)||undefined,to:text(row.rule?.targetName,40)||undefined}))};
}

function budgetsDigest(data,groupData){
  if(groupData){
    const part=item=>item?scalars(item):null;
    return {group:groupData.groupName,month:groupData.month,hasBudget:groupData.hasBudget,living:part(groupData.living)&&{...part(groupData.living),byMember:groupData.living?.members},bigOneOffYear:part(groupData.big),spentByMember:groupData.byMember,suggestedLivingBudget:groupData.suggested?.living,categoriesSuggested:groupData.suggested?.categories,note:'Ngân sách chung của nhóm: percent = đã chi / hạn mức, projected = ước tính cuối tháng theo nhịp chi hiện tại, level ok/warn/over.'};
  }
  const rows=(data.rows||[]).filter(row=>num(row.limit)>0||num(row.spent)>0);
  return {month:data.month,totals:scalars(data.totals),budgets:topRows(rows,40,(a,b)=>num(b.spent)-num(a.spent)).rows.map(row=>({name:text(row.name,60),limit:num(row.limit),spent:num(row.spent),remaining:num(row.remaining),percent:money2(row.percent)})),note:'Chỉ liệt kê ngân sách có hạn mức hoặc đã phát sinh chi.'};
}

// Hạng mục hợp lệ để ghi (chỉ hạng mục cha hợp lệ + hạng mục con của nó; tên hạng mục con / tên cũ trong Firefly không liệt kê), kèm ví dụ, nhóm (sinh hoạt, đầu tư,
// bảo hiểm...) để giải thích vì sao một khoản có hay không có trong chi phí sinh hoạt, và luật chọn hạng mục theo diễn giải (category-rules.json).
function categoriesDigest(categories,taxonomy,rules=null,groupMap=null){
  const kids=new Map((taxonomy.categories||[]).map(item=>[plain(item.name),(item.children||[]).map(child=>child.name)]));
  const debt=new Set([...(categories||[]).filter(item=>item.debt).map(item=>plain(item.name)),...(rules?.debt||[]).map(plain),'cho vay','di vay','thu no','tra no','du phong no phai thu']);
  const valid=rules?new Set([...(rules.parents||[]),...(rules.special||[])].map(plain)):null,examples=rules?.examples||{};
  const groupOf=name=>groupMap?.map?.[name]?(groupMap.labels.get(groupMap.map[name])||groupMap.map[name]):undefined;
  const rows=(categories||[]).filter(item=>!item.capital&&!item.debt&&!debt.has(plain(item.name))&&(valid?valid.has(plain(item.name)):item.valid!==false)).map(item=>({name:item.name,types:item.types,children:kids.get(plain(item.name))||[],...(examples[item.name]?{example:examples[item.name]}:{}),...(groupOf(item.name)?{group:groupOf(item.name)}:{})}));
  const known=new Set(rows.map(item=>plain(item.name)));
  for(const item of taxonomy.categories||[])if(!known.has(plain(item.name))&&!debt.has(plain(item.name)))rows.push({name:item.name,types:[],children:(item.children||[]).map(child=>child.name),...(examples[item.name]?{example:examples[item.name]}:{})});
  const legacy=(categories||[]).filter(item=>item.valid===false&&!item.capital&&!item.debt).map(item=>item.parent?`${item.name} → ${item.parent}`:item.name);
  return {categories:rows.slice(0,120),
    ...(rules?.rules?{rules:rules.rules.map(rule=>({keywordsExample:rule.example,category:rule.category,...(rule.subcategory?{subcategory:rule.subcategory}:{}),...(rule.notExpense?{notExpense:true}:{}),hint:rule.hint}))}:{}),
    ...(legacy.length?{legacyNames:legacy.slice(0,60)}:{}),
    note:'Chỉ dùng đúng các tên trong categories cho category/subcategory khi ghi sổ expense/income (types rỗng = hạng mục chưa dùng lần nào). Hạng mục vay/nợ (Cho vay, Đi vay, Thu nợ, Trả nợ, Dự phòng nợ phải thu) KHÔNG ghi bằng expense/income — hãy dùng uiType="lend"/"borrow"/"collect"/"repay" kèm tài khoản nợ (với người mới chưa có trong sổ thì truyền createDebtIfMissing=true). rules: luật chọn hạng mục theo diễn giải, xét theo thứ tự (vd. đám cưới → Lễ nghĩa › Weddings; cả nhà đi ăn → Ăn tiệm; trả thẻ tín dụng không phải chi tiêu). legacyNames: tên cũ/hạng mục con còn trong sổ, KHÔNG dùng để ghi mới (tên → hạng mục cha đúng). group: nhóm hạng mục, chỉ nhóm "Chi phí sinh hoạt" tính vào chi phí sinh hoạt. Hạng mục chuyển vốn (Chuyển nội bộ, Góp vốn) không ghi bằng propose_transactions.'};
}
// Sổ hiếu hỉ (mọi dịp: cưới, tang, thôi nôi...): người khớp tên, khoản họ đi nhà mình, các khoản mình đã đi (giao dịch đã liên kết) và số gợi ý cho lần tới.
const GIFT_STATUS={chua_dap_le:'chưa đáp lễ (họ đã đi nhà mình, mình chưa đi lại)',da_dap_le:'đã đáp lễ',minh_di_truoc:'mình đi trước (mình đi họ trước khi họ đi nhà mình)',chi_minh_di:'mình đã đi, họ không có trong danh sách khách các dịp của nhà mình',chua_co:'chưa có khoản nào'};
function giftDigest(data){
  return {book:data.book?.name,events:(data.events||[]).map(event=>({title:event.title,kind:event.kindLabel,date:event.date})),goldPricePerChiToday:data.gold?.priceToday??null,matches:data.count,
    people:(data.people||[]).map(row=>({name:row.name,group:row.group||undefined,org:row.org||undefined,aliases:row.aliases?.length?row.aliases:undefined,
      received:row.received.map(item=>({event:item.event?.title,date:item.event?.date,cash:num(item.cash),goldChi:item.gold||undefined,goldValueThen:item.goldValueThen??undefined,goldValueToday:item.goldValueToday??undefined,attendees:item.attendees??undefined})),
      given:row.given.filter(item=>!item.missing).map(item=>item.manual?{date:item.dateText||'không nhớ ngày',description:`ghi tay, ngoài sổ thu chi (${item.reasonLabel})${item.note?`: ${text(item.note,80)}`:''}`,amount:item.known?num(item.amount):'không nhớ số',cash:item.known&&item.cash?num(item.cash):undefined,goldChi:item.known&&item.gold?item.gold:undefined,kind:'tiền đi (mừng/phúng)'}
        :{date:item.date,description:text(item.description,80),amount:num(item.amount),profile:item.profileName,kind:item.kind==='mung'?'tiền đi (mừng/phúng)':'chi phí đi lại (không tính)'}),
      givenTotal:num(row.givenTotal),status:GIFT_STATUS[row.status]||row.status,compare:row.compare||undefined,
      suggestionNextTime:row.suggestion?{cashFrom:num(row.suggestion.from)||undefined,cashTo:num(row.suggestion.to)||undefined,goldChi:row.suggestion.gold||undefined,goldValueToday:row.suggestion.goldValueToday??undefined,inflatedSince:row.suggestion.since,companions:row.suggestion.companions||undefined}:null})),
    note:'Sổ hiếu hỉ của nhóm gia đình, mọi dịp (cưới, hỏi, thôi nôi, đầy tháng, tân gia, mừng thọ, tang, giỗ). received = họ đi tiền các dịp của nhà mình (lưu trong sổ); given = khoản mình đã đi họ: khoản chi đã liên kết trong sổ thu chi, hoặc ghi tay ngoài sổ thu chi (trước khi bắt đầu ghi chép / vàng, tiền chưa ghi), có thể không nhớ số; gợi ý = số họ đi tới số đã tính trượt giá theo lạm phát chung (làm tròn lên 100.000), vàng thì đi lại cùng số chỉ. Trùng tên nhiều người thì hỏi lại người dùng là ai (dựa vào group/org).'};
}
// Thành phần của hồ sơ nhóm: tài sản ròng riêng của từng thành viên và phần mỗi người đã góp vào tài sản chung.
function groupBreakdownDigest(data){
  return {asOf:data.asOf,members:(data.members||[]).map(item=>({name:item.name,label:item.label,common:item.common||undefined,netWorth:num(item.netWorth)})),
    contributedToCommon:data.people,commonTotal:num(data.commonTotal),unattributed:num(data.unattributed),total:num(data.total),
    commonAccounts:(data.accounts||[]).slice(0,40).map(item=>({name:text(item.name,60),profile:item.profile,balance:num(item.balance),contributors:item.contributors,other:num(item.other)})),
    note:'contributedToCommon: mỗi người đã góp bao nhiêu vào tài sản chung (hồ sơ chung); unattributed: phần tài sản chung chưa rõ ai góp.'};
}
function capitalReportDigest(data){
  return {start:data.start,end:data.end,people:data.people,totalAll:data.totalAll,totalPeriod:data.totalPeriod,monthly:(data.monthly||[]).slice(-24),
    accounts:(data.accounts||[]).slice(0,40).map(item=>({name:text(item.name,60),balance:num(item.balance),contributors:item.contributors,other:num(item.other)})),
    entries:(data.entries||[]).slice(0,40).map(item=>({date:item.date,who:text(item.who,40),toAccount:text(item.toAccount,60),amount:num(item.amount),description:text(item.description,80)})),entryCount:data.entryCount,
    note:'Báo cáo góp vốn vào tài sản chung: theo tháng (monthly), theo tài sản (accounts) và từng khoản góp trong khoảng (entries, tối đa 40).'};
}
function cardAuditDigest(result,parsedWarnings){
  const audit=result.audit||{},line=item=>({date:item.date,postDate:item.postDate,description:text(item.description,70),amount:num(item.amount),status:item.status,...(item.ledger?{ledger:{id:item.ledger.id,date:item.ledger.date,amount:num(item.ledger.amount),description:text(item.ledger.description,50)}}:{}),...(item.diff?{diff:num(item.diff)}:{})});
  const problems=list=>(list||[]).filter(item=>item.status!=='ok').slice(0,40).map(line);
  return {card:result.card,statement:result.statement,inputWarnings:[...new Set([...(parsedWarnings||[]),...(result.warnings||[])])],
    totals:audit.totals,findings:(audit.findings||[]).slice(0,30).map(item=>({level:item.level,text:item.text})),
    spendLinesWithProblems:problems(audit.spend),feeLinesWithProblems:problems(audit.fees),paymentsWithProblems:problems(audit.payments),
    inLedgerButNotOnStatement:(audit.extras||[]).slice(0,25).map(row=>({id:row.id,date:row.date,amount:num(row.amount),description:text(row.description,60),maybePreviousCycle:Boolean(row.maybePrevious)})),
    counts:{spend:(audit.spend||[]).length,fees:(audit.fees||[]).length,payments:(audit.payments||[]).length,matchedSpend:(audit.spend||[]).filter(item=>item.status==='ok').length},
    points:audit.points?{reported:audit.points.reported,expectedByCardRules:audit.points.expected,diff:audit.points.diff,available:audit.points.available,expiring:audit.points.expiring}:null};
}

// ---- Máy tính tài chính tất định: model gọi thay vì tự tính nhẩm ----
const CALCULATORS={
  future_value({present=0,monthly_contribution=0,annual_rate_pct,years}){const r=annual_rate_pct/100/12,n=Math.round(years*12),growth=Math.pow(1+r,n),value=present*growth+(r===0?monthly_contribution*n:monthly_contribution*((growth-1)/r)),principal=present+monthly_contribution*n;return {futureValue:Math.round(value),totalPrincipal:Math.round(principal),interestEarned:Math.round(value-principal),assumptions:'lãi ghép hằng tháng, góp cuối mỗi tháng, lãi suất không đổi, chưa tính lạm phát/thuế'}},
  loan_payment({principal,annual_rate_pct,months}){const r=annual_rate_pct/100/12,payment=r===0?principal/months:principal*r/(1-Math.pow(1+r,-months));return {monthlyPayment:Math.round(payment),totalPaid:Math.round(payment*months),totalInterest:Math.round(payment*months-principal),assumptions:'trả đều gốc+lãi hằng tháng (annuity), lãi suất không đổi'}},
  payoff_months({principal,annual_rate_pct,monthly_payment}){const r=annual_rate_pct/100/12;if(monthly_payment<=principal*r)return {error:'Khoản trả hằng tháng không đủ trả lãi, dư nợ sẽ không giảm.',monthlyInterestOnly:Math.round(principal*r)};const months=r===0?principal/monthly_payment:-Math.log(1-principal*r/monthly_payment)/Math.log(1+r);return {months:Math.ceil(months),years:money2(months/12),totalInterest:Math.round(monthly_payment*months-principal),assumptions:'lãi tính hằng tháng trên dư nợ còn lại, trả cố định mỗi tháng'}},
  months_to_goal({target,current=0,monthly_saving,annual_rate_pct=0}){if(current>=target)return {months:0};const r=annual_rate_pct/100/12;if(monthly_saving<=0&&(r===0||current<=0))return {error:'Không có khoản tiết kiệm hằng tháng nên không bao giờ đạt mục tiêu.'};const months=r===0?(target-current)/monthly_saving:Math.log((target*r+monthly_saving)/(current*r+monthly_saving))/Math.log(1+r);return {months:Math.ceil(months),years:money2(months/12),assumptions:'góp cuối mỗi tháng, lãi ghép hằng tháng, lãi suất không đổi'}},
  required_monthly_saving({target,current=0,years,annual_rate_pct=0}){const r=annual_rate_pct/100/12,n=Math.round(years*12),growth=Math.pow(1+r,n),need=target-current*growth;if(need<=0)return {monthlySaving:0,note:'Số dư hiện tại tự tăng đã đủ đạt mục tiêu theo giả định lãi suất.'};return {monthlySaving:Math.round(r===0?need/n:need*r/(growth-1)),assumptions:'góp cuối mỗi tháng, lãi ghép hằng tháng, lãi suất không đổi'}},
  inflation_adjust({amount,inflation_pct,years}){const factor=Math.pow(1+inflation_pct/100,years);return {futureCostOfSameBasket:Math.round(amount*factor),todayValueOfFutureAmount:Math.round(amount/factor),factor:Math.round(factor*10000)/10000}},
  percent_change({from,to}){if(from===0)return {error:'Giá trị gốc bằng 0 nên không tính được phần trăm thay đổi.'};return {change:Math.round(to-from),changePct:money2((to-from)/Math.abs(from)*100)}}
};
const rate={type:'number',minimum:0,maximum:100,description:'Lãi suất/năm theo %, ví dụ 6.5'},money={type:'number',minimum:0,maximum:1e13};

// ---- Danh mục công cụ ----
const scopeProp={type:'string',maxLength:80,description:'Tùy chọn. Tên hoặc id hồ sơ/nhóm cần xem (lấy từ list_scopes). Bỏ trống = hồ sơ/nhóm người dùng đang xem.'};
const levelProp={type:'string',enum:goalsLib.LIFESTYLE_LEVELS.map(level=>level.key),description:'Mức tự do tài chính để tính kịch bản về hưu: security (An toàn), vitality (Tiện nghi), independence (Độc lập = mức sống hiện nay), freedom (Tự do), absolute (Tuyệt đối). Bỏ trống = mức của mốc dài hạn đã lưu, không có thì Độc lập.'};
const monthProp={type:'string',pattern:'^\\d{4}-\\d{2}$',format:'YYYY-MM',description:'Tháng dạng YYYY-MM. Bỏ trống = tháng hiện tại.'};
const dateProp=description=>({type:'string',pattern:'^\\d{4}-\\d{2}-\\d{2}$',format:'YYYY-MM-DD',description});
const schema=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});

const signedMoney={type:'number',minimum:-1e12,maximum:1e12};
const statementProps={
  card:{type:'string',maxLength:80,description:'Id hoặc tên thẻ (bỏ trống để tự nhận theo số thẻ trên sao kê).'},
  statementDate:dateProp('Ngày chốt sao kê.'),dueDate:{type:'string',pattern:'^\\d{4}-\\d{2}-\\d{2}$',format:'YYYY-MM-DD',description:'Hạn thanh toán.'},periodStart:dateProp('Ngày đầu kỳ (nếu có).'),
  openingBalance:{...signedMoney,description:'Dư nợ kỳ trước (đầu kỳ).'},endBalance:{...signedMoney,description:'Dư nợ cuối kỳ.'},totalDebits:{type:'number',minimum:0,maximum:1e12,description:'Tổng phát sinh nợ in trên sao kê.'},totalCredits:{type:'number',minimum:0,maximum:1e12,description:'Tổng phát sinh có in trên sao kê.'},
  minPayment:{type:'number',minimum:0,maximum:1e12},limit:{type:'number',minimum:0,maximum:1e12},interestMonthly:{type:'number',minimum:0,maximum:20,description:'Lãi suất mỗi tháng theo %.'},accountNo:{type:'string',maxLength:40},last4:{type:'string',maxLength:8},
  transactions:{type:'array',maxItems:300,description:'Từng dòng giao dịch: amount dương là chi/phí/lãi, âm là thanh toán/hoàn tiền.',items:{type:'object',properties:{date:dateProp('Ngày giao dịch.'),postDate:dateProp('Ngày hạch toán.'),description:{type:'string',maxLength:200},mcc:{type:'string',maxLength:8},amount:signedMoney},required:['date','description','amount']}},
  points:{type:'object',properties:{earned:{type:'number',minimum:0,maximum:1e9},available:{type:'number',minimum:0,maximum:1e9},expiring:{type:'number',minimum:0,maximum:1e9},date:dateProp('Ngày sao kê điểm.')}},
  pointLines:{type:'array',maxItems:300,items:{type:'object',properties:{description:{type:'string',maxLength:200},amount:{type:'number',minimum:0,maximum:1e12},points:{type:'number',minimum:0,maximum:1e9}},required:['amount','points']}}
};
const valueProps={contract:{type:'string',maxLength:80,description:'Id, số hợp đồng hoặc tên hợp đồng/người được bảo hiểm.'},asOf:dateProp('Ngày cuối kỳ/ngày kỷ niệm.'),periodStart:dateProp('Ngày đầu kỳ.'),value:{type:'number',minimum:0,maximum:1e13},opening:{type:'number',minimum:0,maximum:1e13},premium:{type:'number',minimum:0,maximum:1e13},initialFee:{type:'number',minimum:0,maximum:1e13},allocated:{type:'number',minimum:0,maximum:1e13},riskCost:{type:'number',minimum:0,maximum:1e13},adminCost:{type:'number',minimum:0,maximum:1e13},chargesYear:{type:'number',minimum:0,maximum:1e13},creditedYear:{type:'number',minimum:0,maximum:1e13},unpaid:{type:'number',minimum:0,maximum:1e13},note:{type:'string',maxLength:200}};
const claimProps={contract:{type:'string',maxLength:80,description:'Id hợp đồng sức khỏe hoặc tên người được bảo hiểm.'},claimNo:{type:'string',maxLength:60},treatmentDate:dateProp('Ngày khám hoặc nhập viện.'),endDate:dateProp('Ngày ra viện.'),approvedDate:dateProp('Ngày duyệt.'),facility:{type:'string',maxLength:120},diagnosis:{type:'string',maxLength:200},claimed:{type:'number',minimum:0,maximum:1e13},approved:{type:'number',minimum:0,maximum:1e13},status:{type:'string',enum:['approved','partial','rejected','pending']},note:{type:'string',maxLength:800},source:{type:'string',maxLength:200},lines:{type:'array',maxItems:40,items:{type:'object',properties:{benefit:{type:'string',maxLength:200,description:'Tên hoặc #id quyền lợi.'},amount:{type:'number',minimum:0,maximum:1e13},days:{type:'integer',minimum:0,maximum:366},note:{type:'string',maxLength:200}},required:['benefit','amount']}}};


const GOAL_STATE_LABELS={todo:'chưa góp',partial:'đã góp một phần',scheduled:'góp tự động, chưa tới ngày',done:'đã góp đủ'};
const GOAL_STATUS_LABELS={covered:'tự đủ khi tới hạn',short:'còn thiếu khi tới hạn',ahead:'vượt tiến độ',on_track:'đúng tiến độ',behind:'chậm tiến độ',overdue:'quá hạn',open:'không đặt hạn',achieved:'đã đạt, chưa đánh dấu hoàn thành',done:'hoàn thành',paused:'tạm dừng',archived:'lưu trữ'};
// Chi tiết một mục tiêu (trang chi tiết trong tab Mục tiêu): tài khoản gắn (sổ sách / giá thị trường, sổ tiết kiệm), các lần góp tay, góp tự động và lỗi của nó,
// tiền thực vào tài khoản gắn 3 tháng gần nhất, diễn biến giá trị (thưa ra tối đa 12 điểm), gợi ý kỳ hạn gửi.
function goalDetailDigest(data){
  const view=data.view||{},months=view.unit==='months',amount=value=>months?Math.round((Number(value)||0)*10)/10:num(value);
  const status=data.status==='active'?view.status:data.status,series=view.series||[];
  const step=Math.max(1,Math.ceil(series.length/12)),trend=series.filter((_,index)=>index%step===0||index===series.length-1).map(point=>({date:point.day,value:amount(point.value)}));
  const contribution=data.contribution;
  return {id:data.id,name:text(data.name,80),kind:data.kind,status,statusLabel:GOAL_STATUS_LABELS[status]||status,note:data.note?text(data.note,200):undefined,owner:data.owner?.label||undefined,access:data.access,
    unit:months?'tháng sống được':'VND',target:amount(data.target),goalAmount:amount(view.goalAmount),current:amount(view.current),remaining:amount(view.remaining),percent:Math.round((Number(view.percent)||0)*10)/10,
    startDate:data.startDate,startValue:amount(data.startValue),targetDate:data.targetDate||undefined,daysLeft:Number.isFinite(view.daysLeft)?view.daysLeft:undefined,
    plannedMonthly:data.monthlyPlan?num(data.monthlyPlan):undefined,requiredMonthly:view.requiredMonthly==null?undefined:num(view.requiredMonthly),paceMonthly:Number.isFinite(view.pace)?num(view.pace):undefined,
    projectedDate:view.projected?.date||undefined,projectedOnTime:view.projected?.onTime,annualRatePct:data.annualRate||undefined,
    inflation:view.inflation?{ratePct:view.inflation.rate,priceDate:view.inflation.priceDate,todayPrice:num(view.inflation.baseAmount),extraFromInflation:num(view.inflation.extra)}:undefined,
    // Bảng bóc tách chi phí: căn cứ của số tiền mục tiêu (giá hôm nay + tăng giá + dự phòng), lịch chi theo giai đoạn, mức cần góp theo bậc.
    breakdown:view.breakdown?(bd=>({targetBasis:{todayPrices:num(bd.totals.base),priceGrowth:num(bd.totals.growth),contingency:num(bd.totals.contingency),contingencyPct:bd.contingencyPct,target:num(bd.totals.target),baseYear:bd.baseYear},
      spending:{from:bd.firstMonth,to:bd.lastMonth,payments:bd.paymentCount,remaining:num(bd.future.amount),pastPayments:bd.future.pastCount||undefined,next:bd.future.next?{month:bd.future.next.month,stage:text(bd.future.next.stage,60),amount:num(bd.future.next.amount)}:undefined},
      requiredMonthlySteps:(bd.steps||[]).map(step=>({monthly:num(step.monthly),until:step.until})),lumpSumNeededToday:num(bd.lumpToday),
      withCurrentPlan:bd.plan?{monthly:num(bd.plan.monthly),enough:bd.plan.ok,shortfall:num(bd.plan.short),firstShortMonth:bd.plan.firstShort?.month}:undefined,
      ifNoMoreContribution:bd.idle?{enough:bd.idle.ok,shortfall:num(bd.idle.short),firstShortMonth:bd.idle.firstShort?.month}:undefined,
      priceGrowth:{source:'Cài đặt › Lạm phát (dùng chung, không đặt theo mục tiêu)',generalInflation:bd.growth?.inflation?.text,specificRates:(bd.growth?.indices||[]).map(rate=>({label:text(rate.label,60),pctPerYear:rate.rate}))},
      stages:bd.stages.map(stage=>({name:text(stage.name,60),from:stage.start,to:stage.end,years:stage.years,perYearTodayPrice:num(stage.perYear),totalWhenPaid:num(stage.amount),sharePct:Math.round(stage.share),
        items:stage.items.map(item=>({name:text(item.name,60),perYearTodayPrice:num(item.amount),growth:`${item.rateLabel} (${item.rateText})`}))})),
      assumptions:(data.breakdown?.params||[]).filter(param=>!goalsLib.isCalcParam(param.label)).slice(0,15).map(param=>`${text(param.label,60)}: ${text(param.value,60)}`),
      source:data.breakdown?.source?.file?`${data.breakdown.source.method==='ai'?'AI đọc':'mẫu'} từ tệp ${text(data.breakdown.source.file,60)}`:undefined}))(view.breakdown):undefined,
    accounts:(data.links||[]).map(link=>({name:text(link.name,60),profile:link.profileLabel||undefined,group:link.group||undefined,mode:link.mode==='amount'?`chia ${num(link.amount).toLocaleString('vi-VN')}₫`:'toàn bộ số dư',counted:num(link.counted),balance:num(link.balance),
      bookValue:link.book!=null&&link.market?num(link.book):undefined,unrealizedGain:link.market?num(link.market.unrealized):undefined,savingMaturity:link.saving?.maturityDate||undefined,missing:link.missing||undefined,lostAccountName:link.missing&&link.lostName?text(link.lostName,60):undefined,short:link.short||undefined,
      alsoReservedFor:link.othersText?text(link.othersText,200):undefined,doubleCounted:link.over||undefined})),
    manualEntries:(data.entries||[]).slice(0,20).map(entry=>({date:entry.date,amount:num(entry.amount),note:entry.note?text(entry.note,80):undefined,contributor:entry.contributor?(data.meta?.members||[]).find(member=>member.id===entry.contributor)?.label||entry.contributor:undefined})),
    autoContribution:contribution?.mode==='auto'?{amountMonthly:num(contribution.amount),day:contribution.day,from:text(contribution.sourceName,50),to:text(contribution.targetName,50),next:contribution.next||undefined,problems:contribution.problems?.length?contribution.problems:undefined}:undefined,
    inflowsByMonth:(data.inflows||[]).map(row=>({month:row.month,amount:num(row.amount),transfers:row.count})),
    contributions:(data.contributions?.rows||[]).map(row=>({who:row.label||'chưa rõ nguồn',amount:num(row.amount),percent:Math.round(row.percent)})),
    savingsAdvice:data.advice?.notes?.length||data.advice?.suggestion?{notes:(data.advice.notes||[]).map(note=>({level:note.level,code:note.code,account:text(note.account,50),maturityDate:note.maturityDate,text:note.text?text(note.text,200):undefined})),suggestion:data.advice.suggestion||undefined}:undefined,
    sharedWith:(data.sharedWith||[]).map(item=>text(item.label||item.email,40)),
    trend};
}
function goalPlanDigest(plan){
  return {month:plan.month,totalPlanned:num(plan.total),paid:num(plan.paid),stillToContribute:num(plan.toDo),scheduledAuto:num(plan.scheduled),savingCapacityMonthly:plan.capacity??undefined,overCapacity:plan.overCapacity||undefined,capacityWindowMonths:plan.window??undefined,
    goalsWithoutRegularContribution:plan.adhoc||0,
    rows:(plan.rows||[]).map(row=>({id:row.id,name:text(row.name,60),owner:row.owner?.label||undefined,planned:num(row.amount),paid:num(row.paid),left:num(row.left),state:GOAL_STATE_LABELS[row.state]||row.state,autoDay:row.autoDay||undefined}))};
}
const statementLineProps={type:'array',maxItems:400,items:{type:'object',properties:{date:dateProp('Ngày giao dịch trên sao kê.'),amount:{type:'number',minimum:-1e12,maximum:1e12,description:'Số dương = tiền vào tài khoản, số âm = tiền ra.'},description:{type:'string',maxLength:200}},required:['date','amount']}};
const TOOLS=[
  {name:'list_scopes',description:'Liệt kê hồ sơ và nhóm mà người đang hỏi ĐƯỢC PHÉP xem, cùng hồ sơ đang xem và ngày hôm nay. Không trả số liệu tài chính.',input_schema:schema({}),
    async run({reader,today}){
      const {currentId,list,defaultId}=await reader.scopes(),pick=id=>{const item=list.find(entry=>entry.id===id);return item?{id:item.id,name:item.name,kind:item.kind}:null};
      return {today,default:pick(defaultId||currentId),current:pick(currentId),available:list.map(({memberProfiles,members,...item})=>({...item,...(memberProfiles?{members:memberProfiles.map(member=>({name:member.name,...(member.fund?{privateFund:true}:{})}))}:members?{members}:{})})),
        note:'Chỉ được dùng dữ liệu của các hồ sơ/nhóm trong danh sách này. default: phạm vi các công cụ đọc dùng khi bỏ trống scope; current: hồ sơ riêng dùng khi ghi sổ nếu bỏ trống scope. Các hồ sơ có readOnly: false (hồ sơ riêng và hồ sơ chung gia đình có common: true) đều ghi được khi truyền scope; nhóm (kind=group) và hồ sơ thành viên khác chỉ để xem.'};
    }},
  {name:'get_financial_overview',description:'Bức tranh tài chính: tài sản ròng và cơ cấu, thu chi và tỷ lệ tiết kiệm các tháng gần đây (kèm chi theo nhóm hạng mục), số tháng sinh hoạt trang trải được (quỹ khẩn cấp), nợ và tỷ lệ trả nợ, ngân sách tháng, đầu tư, cùng các cảnh báo tính sẵn (findings). Nên gọi đầu tiên cho câu hỏi tổng quan.',
    input_schema:schema({scope:scopeProp,months:{type:'integer',minimum:1,maximum:12,description:'Số tháng thu chi gần nhất, mặc định 6.'}}),
    async run({input,health}){return overviewDigest(await health(input.scope),input.months||6)}},
  {name:'get_networth_history',description:'Tài sản ròng theo thời gian (điểm cuối mỗi tháng) kèm cơ cấu ở điểm mới nhất.',input_schema:schema({scope:scopeProp,months:{type:'integer',minimum:2,maximum:120,description:'Số tháng gần nhất, mặc định 24.'}}),
    async run({input,health}){const data=await health(input.scope),history=data.netWorth?.history||{},points=(history.points||[]).slice(-(input.months||24));return {asOf:data.asOf,parts:history.parts,points:points.map((point,index)=>({date:point.date,value:num(point.value),...(index===points.length-1?{parts:point.parts}:{})}))}}},
  {name:'get_accounts',description:'Danh sách tài khoản (tiền mặt, ngân hàng, tiết kiệm, chứng khoán, vàng/ngoại tệ, bất động sản, thẻ, khoản nợ) với số dư hiện tại, nhóm và lãi suất.',input_schema:schema({scope:scopeProp,kind:{type:'string',enum:['assets','liabilities'],description:'assets (mặc định) hoặc liabilities (tài khoản nợ).'}}),
    async run({reader,input}){const kind=input.kind==='liabilities'?'liabilities':'assets';return accountsDigest(await reader.get('/api/accounts',kind==='liabilities'?{type:'liabilities'}:{},input.scope),kind)}},
  {name:'search_transactions',description:'Tra cứu và tổng hợp giao dịch trong một khoảng ngày (tối đa 24 tháng): tổng thu/chi, phân rã theo hạng mục/tháng/tài khoản/nhóm, và các giao dịch lớn nhất. Mặc định loại chuyển nội bộ/vay nợ/góp vốn khỏi thu chi như báo cáo của ứng dụng.',
    input_schema:schema({scope:scopeProp,start:dateProp('Ngày bắt đầu. Mặc định 30 ngày trước.'),end:dateProp('Ngày kết thúc. Mặc định hôm nay.'),type:{type:'string',enum:['all','income','expense','transfer','movement'],description:'Lọc loại giao dịch. Mặc định chỉ thu và chi.'},category:{type:'string',maxLength:80,description:'Lọc theo hạng mục hoặc hạng mục con (khớp một phần, không phân biệt dấu).'},text:{type:'string',maxLength:80,description:'Từ khóa trong diễn giải.'},account:{type:'string',maxLength:80,description:'Tên hoặc id tài khoản.'},min_amount:{type:'number',minimum:0},group_by:{type:'string',enum:['none','category','subcategory','month','account','type','group'],description:'Cách phân rã tổng. Mặc định none.'},top:{type:'integer',minimum:0,maximum:50,description:'Số giao dịch lớn nhất cần liệt kê, mặc định 15.'},limit:{type:'integer',minimum:0,maximum:50,description:'Alias của top: số giao dịch lớn nhất cần liệt kê, mặc định 15.'},include_movements:{type:'boolean',description:'true = tính cả chuyển nội bộ/vay nợ/góp vốn.'}}),
    async run({reader,input,today,health}){
      const end=input.end||today,startDefault=new Date(`${end}T00:00:00Z`);startDefault.setUTCDate(startDefault.getUTCDate()-29);
      const start=input.start||startDefault.toISOString().slice(0,10);
      if(start>end)throw new ReaderError('Ngày bắt đầu phải trước ngày kết thúc.',400,'bad_input');
      if((Date.parse(end)-Date.parse(start))/86400000>731)throw new ReaderError('Khoảng ngày tối đa 24 tháng; hãy chia nhỏ hoặc dùng group_by=month.',400,'bad_input');
      const [rows,data]=await Promise.all([reader.get('/api/transactions',{start,end},input.scope),health(input.scope)]);
      const groupLabels=new Map((data.categories?.groups||[]).map(item=>[item.key,item.label]));
      return {start,end,...transactionsDigest(rows,{categoryMap:data.categories?.map||{},groupLabels,filters:input,top:input.top??input.limit??15,groupBy:input.group_by||'none'})};
    }},
  {name:'get_budgets',description:'Ngân sách: hồ sơ cá nhân → hạn mức/đã chi từng hạng mục trong tháng; nhóm (như "Cả nhà") → ngân sách chung sinh hoạt và chi lớn, chi theo thành viên, mức đề xuất.',input_schema:schema({scope:scopeProp,month:monthProp}),
    async run({reader,input}){const id=await reader.resolveScope(input.scope),kind=(await reader.scopes()).list.find(item=>item.id===id)?.kind;return kind==='group'?budgetsDigest(null,await reader.get('/api/group-budget',{month:input.month},input.scope)):budgetsDigest(await reader.get('/api/budgets',{month:input.month},input.scope))}},
  {name:'get_debts',description:'Nợ: khoản mình đang nợ (thẻ, vay, ...) với tỷ lệ nợ/tài sản và tỷ lệ trả nợ/thu nhập; khoản cho vay người khác với nhóm thu hồi và dự phòng.',input_schema:schema({scope:scopeProp}),
    async run({reader,input,health}){const [report,data]=await Promise.all([reader.get('/api/debt-report',{period:'all'},input.scope),health(input.scope)]);return debtsDigest(report,data)}},
  {name:'get_credit_cards',description:'Thẻ tín dụng: dư nợ, hạn mức, tỷ lệ sử dụng, sao kê gần nhất (ngày chốt, hạn thanh toán, số phải trả, tối thiểu), phí thường niên, điểm thưởng, giao dịch gần đây.',input_schema:schema({scope:scopeProp}),
    async run({reader,input}){return cardsDigest(await reader.get('/api/cards',{},input.scope))}},
  {name:'get_investments',description:'Đầu tư: chứng khoán/quỹ, vàng, ngoại tệ, bất động sản (giá vốn, giá trị thị trường, lãi lỗ), tiền gửi có kỳ hạn (lãi suất, lãi tích lũy), giá vàng và tỷ giá tham chiếu.',input_schema:schema({scope:scopeProp}),
    async run({reader,input,health}){const [data,overview]=await Promise.all([reader.get('/api/investments',{},input.scope),health(input.scope)]);return investmentsDigest(data,overview)}},
  {name:'get_insurance',description:'Bảo hiểm: các hợp đồng (nhân thọ, liên kết, sức khỏe...), phí đóng, giá trị tài khoản, mức bảo vệ theo người được bảo hiểm, cảnh báo.',input_schema:schema({scope:scopeProp}),
    async run({reader,input,today}){return insuranceDigest(await reader.get('/api/insurance',{},input.scope),today)}},
  {name:'get_insurance_contract',description:'Chi tiết một hợp đồng bảo hiểm: quyền lợi và hạn mức, điều kiện/thời gian chờ, hồ sơ bồi thường, sao kê, đối chiếu.',input_schema:schema({scope:scopeProp,contract_id:{type:'integer',minimum:1,description:'id hợp đồng lấy từ get_insurance.'}},['contract_id']),
    async run({reader,input,today}){const data=await reader.get('/api/insurance',{},input.scope),contract=(data.contracts||[]).find(item=>Number(item.id)===input.contract_id);if(!contract)throw new ReaderError(`Không thấy hợp đồng ${input.contract_id} trong phạm vi được xem.`,404,'not_found');return insuranceContractDigest(contract,today)}},
  // Chỉ cho MCP (không có trong danh sách công cụ của cố vấn): Health Home Wallet gọi bằng token chỉ đọc của chủ để tự nhập dữ liệu
  // bảo hiểm và BHXH, thay cho việc mở thẳng file wallet-ui.db. Trả dữ liệu thô của cả hộ; máy chủ chặn tài khoản không phải chủ,
  // và chế độ riêng tư strict không có công cụ này (mcp-tools.js STRICT_BLOCKED_READ_TOOLS).
  {name:'get_health_insurance_data',description:'Dữ liệu thô bảo hiểm con người (bỏ bảo hiểm xe) và BHXH của cả hộ để app Health Home Wallet tự nhập: hợp đồng, hồ sơ bồi thường, quyền lợi, số duyệt phân bổ vào quyền lợi, giá trị tài khoản mới nhất, mốc lương đóng BHXH và tham số luật BHXH. Chỉ tài khoản chủ; không dùng để trả lời người dùng (đã có get_insurance, get_social_insurance).',input_schema:schema({}),
    local:true,maxChars:2_000_000,async run({reader}){return reader.get('/api/insurance/health-export')}},
  {name:'get_social_insurance',description:'Ước tính lương hưu BHXH: số tháng đã đóng, điều kiện hưởng, mức lương hưu ước tính, mức đóng hiện tại.',input_schema:schema({scope:scopeProp}),
    async run({reader,input,today}){return socialDigest(await reader.get('/api/social-insurance',{},input.scope),today)}},
  {name:'get_upcoming',description:'Các khoản sắp đến hạn (thanh toán thẻ, hóa đơn định kỳ, phí bảo hiểm, tiết kiệm đáo hạn...) trong N ngày tới.',input_schema:schema({scope:scopeProp,days:{type:'integer',minimum:7,maximum:180,description:'Số ngày tới, mặc định 30.'}}),
    async run({reader,input,health}){const [data,overview]=await Promise.all([reader.get('/api/upcoming',{days:input.days||30},input.scope),health(input.scope)]);return upcomingDigest(data,overview)}},
  {name:'get_goals',description:'Mục tiêu tài chính người dùng đã đặt (tiết kiệm đạt số tiền X trước ngày Y, trả nợ, tài sản ròng): tiến độ %, số đã có/còn thiếu, số cần góp mỗi tháng để kịp hạn, ngày dự kiến đạt, tình trạng so với kế hoạch (vượt/đúng/chậm/quá hạn), so với khả năng tiết kiệm trung bình mỗi tháng. Dùng khi hỏi về mục tiêu hoặc khi lập kế hoạch tiết kiệm.',input_schema:schema({scope:scopeProp}),
    async run({reader,input}){const [data,capacity]=await Promise.all([reader.get('/api/goals',{},input.scope),reader.get('/api/goals/capacity',{},input.scope).catch(()=>null)]);return goalsDigest(data,capacity)}},
  {name:'get_goal',description:'Chi tiết MỘT mục tiêu (id hoặc tên, lấy từ get_goals): bảng bóc tách chi phí nếu có (số tiền đích = giá hôm nay + tăng giá + dự phòng, từng giai đoạn chi, mức cần góp theo bậc), tài khoản gắn (số tính vào mục tiêu, giá sổ sách/giá thị trường của vàng-ngoại tệ, sổ tiết kiệm đáo hạn), các lần góp tay (ai góp), góp tự động hằng tháng và lỗi của nó, tiền thực vào tài khoản gắn 3 tháng gần nhất, ai đã góp bao nhiêu, lạm phát, gợi ý kỳ hạn gửi, diễn biến giá trị.',
    input_schema:schema({scope:scopeProp,goal:{type:'string',maxLength:80,description:'Id (vd 15) hoặc tên mục tiêu.'}},['goal']),
    async run({reader,input}){const scopeId=await reader.resolveScope(input.scope),{goal}=await actions.findGoal(reader,scopeId,input.goal);return goalDetailDigest(await reader.get(`/api/goals/${goal.id}`,{},scopeId))}},
  {name:'get_goal_plan',description:'Kế hoạch góp tháng này cho các mục tiêu góp đều (mức đặt hằng tháng hoặc góp tự động): mỗi mục tiêu cần góp bao nhiêu, đã góp được bao nhiêu trong tháng (tiền vào tài khoản gắn + góp tay), còn thiếu, góp tự động chạy ngày nào; so tổng với khả năng tiết kiệm trung bình.',
    input_schema:schema({scope:scopeProp}),
    async run({reader,input}){return goalPlanDigest(await reader.get('/api/goals/plan',{},input.scope))}},
  {name:'get_recurring_bills',description:'Hóa đơn/khoản chi định kỳ đã khai báo: số tiền, tần suất, ngày tới hạn, đã trả tháng này chưa.',input_schema:schema({scope:scopeProp,month:monthProp}),
    async run({reader,input}){return billsDigest(await reader.get('/api/bills',{month:input.month},input.scope))}},
  {name:'calculate',description:'Máy tính tài chính chính xác (không tự tính nhẩm các phép lãi ghép/trả góp): future_value, loan_payment, payoff_months, months_to_goal, required_monthly_saving, inflation_adjust, percent_change. Trả kèm giả định.',
    input_schema:schema({operation:{type:'string',enum:Object.keys(CALCULATORS)},present:money,monthly_contribution:money,annual_rate_pct:rate,years:{type:'number',minimum:0,maximum:80},principal:{type:'number',minimum:1,maximum:1e13},months:{type:'integer',minimum:1,maximum:960},monthly_payment:money,target:{type:'number',minimum:0,maximum:1e13},current:money,monthly_saving:money,amount:money,inflation_pct:{type:'number',minimum:-50,maximum:200},from:{type:'number'},to:{type:'number'}},['operation']),
    async run({input}){
      const needs={future_value:['annual_rate_pct','years'],loan_payment:['principal','annual_rate_pct','months'],payoff_months:['principal','annual_rate_pct','monthly_payment'],months_to_goal:['target','monthly_saving'],required_monthly_saving:['target','years'],inflation_adjust:['amount','inflation_pct','years'],percent_change:['from','to']}[input.operation];
      const missing=needs.filter(key=>input[key]===undefined);if(missing.length)throw new ReaderError(`${input.operation} cần thêm: ${missing.join(', ')}.`,400,'bad_input');
      return {operation:input.operation,inputs:input,...CALCULATORS[input.operation](input)};
    },local:true},
  {name:'get_categories',description:'Danh sách hạng mục thu/chi và hạng mục con hợp lệ của hồ sơ (dùng khi ghi sổ; không được tạo hạng mục mới).',input_schema:schema({scope:scopeProp}),
    async run({reader,input,health}){
      const [categories,taxonomy,rules,data]=await Promise.all([reader.get('/api/categories',{},input.scope),reader.get('/api/category-taxonomy',{},input.scope),reader.get('/api/category-rules',{},input.scope).catch(()=>null),health(input.scope).catch(()=>null)]);
      const groupMap=data?.categories?{map:data.categories.map||{},labels:new Map((data.categories.groups||[]).map(item=>[item.key,item.label]))}:null;
      return categoriesDigest(categories,taxonomy,rules,groupMap);
    }},
  {name:'get_financial_freedom',description:'Báo cáo Tự do tài chính: chi phí sinh hoạt (chi thường xuyên + chi lớn một lần bình quân 12 tháng, các khoản chi lớn), chi theo hạng mục cha kèm phân loại thiết yếu/hưởng thụ, chi phí 5 mức tự do tài chính (An toàn, Tiện nghi, Độc lập, Tự do, Tuyệt đối) và số tháng sống được của mỗi mức theo 3 nhóm tài sản, khoản mơ ước, mốc dài hạn, chi phí thay đổi theo thời gian, lương hưu ước tính, và kịch bản về hưu đã lưu kèm kết quả (đủ hay hết tiền từ tháng nào). Dùng cho câu hỏi về tự do tài chính, về hưu, sống được bao lâu.',
    input_schema:schema({scope:scopeProp,level:levelProp,tier:{type:'string',enum:['tier1','tier2','tier3'],description:'Nhóm tài sản tính số tháng: tier1 thanh khoản + tiết kiệm, tier2 thêm đầu tư, tier3 toàn bộ tài sản ròng. Bỏ trống = theo mốc dài hạn, không có thì tier3.'}}),
    async run({reader,input,health}){
      const data=await health(input.scope),query=freedomLib.scenarioQuery(data.runwayPlan,data.asOf);
      const [goals,scenario]=query?await Promise.all([reader.get('/api/goals',{},input.scope).catch(()=>null),reader.get('/api/health/runway-scenario',query,input.scope).catch(()=>null)]):[null,null];
      return freedomLib.freedomReport({health:data,goals,scenarioPeople:scenario?.people||null,level:input.level,tier:input.tier});
    }},
  {name:'tra_so_hieu_hi',description:'Sổ hiếu hỉ (mọi dịp: cưới, hỏi, thôi nôi, đầy tháng, tân gia, mừng thọ, tang, giỗ): tra một người theo tên: họ đã đi tiền các dịp của nhà mình bao nhiêu (tiền/vàng), mình đã đi lại họ bao nhiêu, trạng thái đáp lễ và số gợi ý cho lần tới. Dùng cho câu hỏi kiểu "Tiên đi đám cưới mình bao nhiêu?", "đi đám tang ba của X nên phúng bao nhiêu?".',
    input_schema:schema({name:{type:'string',minLength:1,maxLength:80,description:'Tên người cần tra (không cần dấu).'},group:{type:'string',maxLength:80,description:'Tùy chọn: nhóm hoặc nơi quen để phân biệt người trùng tên (vd. Bạn ĐH, UEL).'},scope:scopeProp},['name']),
    async run({reader,input}){return giftDigest(await reader.get('/api/gifts/lookup',{name:input.name,group:input.group},input.scope))}},
  {name:'get_group_breakdown',description:'Chỉ cho NHÓM (vd. Cả nhà): tài sản ròng riêng của từng thành viên và phần mỗi người đã góp vào tài sản chung.',input_schema:schema({scope:scopeProp}),
    async run({reader,input}){
      const id=await reader.resolveScope(input.scope),kind=(await reader.scopes()).list.find(item=>item.id===id)?.kind;
      if(kind!=='group')throw new ReaderError('get_group_breakdown chỉ dùng cho nhóm (kind=group trong list_scopes).',400,'bad_input');
      return groupBreakdownDigest(await reader.get('/api/group/breakdown',{},id));
    }},
  {name:'get_capital_report',description:'Báo cáo góp vốn vào tài sản chung (hồ sơ chung hoặc nhóm): ai góp bao nhiêu theo tháng và theo tài sản, các khoản góp trong khoảng ngày.',
    input_schema:schema({scope:scopeProp,start:dateProp('Từ ngày (YYYY-MM-DD). Bỏ trống = từ đầu.'),end:dateProp('Đến ngày (YYYY-MM-DD). Bỏ trống = hôm nay.')}),
    async run({reader,input}){return capitalReportDigest(await reader.get('/api/capital-report',{start:input.start,end:input.end},input.scope))}},
  {name:'audit_card_statement',description:'Đối chiếu một sao kê thẻ tín dụng (số liệu bạn đọc từ tài liệu đính kèm) với sổ: dòng thiếu/lệch, khoản chỉ có trong sổ, dư nợ cuối kỳ, điểm thưởng so với quy tắc của thẻ. Chỉ đọc, không ghi gì. Công cụ tự kiểm các dòng có cộng ra đúng tổng và sao kê có cân không.',
    input_schema:schema({scope:scopeProp,...statementProps},['statementDate','endBalance']),
    async run({reader,input,today}){const {parsed,result}=await actions.auditCardStatement({reader,today,input});return cardAuditDigest(result,parsed.warnings)}},
  {name:'audit_account_statement',description:'Đối chiếu sao kê TÀI KHOẢN ngân hàng / ví (số liệu bạn đọc từ tài liệu người dùng đưa) với sổ của đúng tài khoản đó: dòng có trên sao kê mà sổ chưa có, giao dịch trong sổ không thấy trên sao kê, số dư cuối kỳ của sổ so với sao kê, sao kê có cân không. Chỉ đọc. Sau đó dùng propose_transactions cho các dòng còn thiếu (đặt hạng mục phù hợp). Thẻ tín dụng thì dùng audit_card_statement.',
    input_schema:schema({scope:scopeProp,account:{type:'string',maxLength:80,description:'Tên hoặc id tài khoản trong sổ (get_accounts).'},start:dateProp('Ngày đầu kỳ sao kê (mặc định ngày sớm nhất trong lines).'),end:dateProp('Ngày cuối kỳ sao kê (mặc định ngày muộn nhất).'),openingBalance:{type:'number',minimum:-1e13,maximum:1e13,description:'Số dư đầu kỳ trên sao kê (để kiểm sao kê có cân).'},endBalance:{type:'number',minimum:-1e13,maximum:1e13,description:'Số dư cuối kỳ trên sao kê.'},tolerance_days:{type:'integer',minimum:0,maximum:10,description:'Ngày lệch tối đa khi ghép dòng, mặc định 3.'},lines:statementLineProps},['account','lines']),
    async run({reader,input,today}){return actions.auditAccountStatement({reader,today,input})}},
  {name:'propose_transactions',description:`LẬP ĐỀ XUẤT ghi các giao dịch vào sổ (chưa ghi gì). Người dùng xem bảng đề xuất và bấm "Ghi vào sổ" thì app mới ghi. Tối đa ${actions.MAX_ITEMS} khoản; khoản nghi trùng sổ được bỏ chọn sẵn. Hạng mục expense/income phải có sẵn (get_categories), tài khoản phải có thật (get_accounts). Vay/nợ (cho vay, đi vay, thu nợ, trả nợ) BẮT BUỘC dùng uiType="lend"/"borrow"/"collect"/"repay", KHÔNG ghi bằng expense/income với hạng mục Cho vay/Đi vay/Thu nợ/Trả nợ. Với Lễ nghĩa, truyền giftPerson (tên/#id Sổ hiếu hỉ, kèm createGiftPersonIfMissing=true nếu cần tạo mới) để ghép nối ngay. Với chi hộ, truyền reimburseFor (tên/id đối tượng nợ) để tự lập đủ 2 bút toán Chi tiêu + Cho vay. Với lend/borrow/chi hộ, truyền createDebtIfMissing=true để tự đề xuất tạo khoản nợ mới đúng chuẩn. Không dùng cho chuyển nội bộ giữa hồ sơ/góp vốn.`,
    input_schema:schema({scope:scopeProp,createDebtIfMissing:{type:'boolean',description:'true = tự đề xuất tạo khoản nợ mới nếu người vay/cho vay/chi hộ chưa có trong sổ.'},createGiftPersonIfMissing:{type:'boolean',description:'true = tự tạo đối tượng mới trong Sổ hiếu hỉ nếu giftPerson chưa có.'},entries:{type:'array',maxItems:actions.MAX_ITEMS,items:{type:'object',properties:{date:dateProp('Ngày giao dịch (không ở tương lai).'),amount:{type:'number',minimum:1,maximum:1e12,description:'Số tiền VND, số nguyên dương.'},uiType:{type:'string',enum:actions.UI_TYPES},description:{type:'string',maxLength:255},category:{type:'string',maxLength:80},subcategory:{type:'string',maxLength:80},source:{type:'string',maxLength:80,description:'Tên hoặc id tài khoản nguồn.'},destination:{type:'string',maxLength:80,description:'Tên hoặc id tài khoản nhận/đích.'},note:{type:'string',maxLength:200},createDebtIfMissing:{type:'boolean',description:'true = tự đề xuất tạo khoản nợ mới cho riêng dòng này nếu chưa có.'},giftPerson:{type:'string',maxLength:80,description:'Tên hoặc #id đối tượng trong Sổ hiếu hỉ (cho khoản chi Lễ nghĩa để liên kết ngay).'},createGiftPersonIfMissing:{type:'boolean',description:'true = tự tạo đối tượng mới trong Sổ hiếu hỉ nếu chưa có.'},reimburseFor:{type:'string',maxLength:80,description:'Tên hoặc id đối tượng chi hộ (khoản nợ): tự lập đủ 2 bút toán Chi tiêu + Cho vay đối tượng này.'},reimburseAmount:{type:'number',minimum:1,maximum:1e12,description:'Số tiền cho vay khi chi hộ (bỏ trống = bằng toàn bộ amount).'}},required:['date','amount','uiType']}}},['entries']),
    async run({reader,input,today,proposals}){return propose(proposals,await actions.proposeTransactions({reader,today,input,email:proposals?.email}))}},
  {name:'propose_update_transactions',description:`LẬP ĐỀ XUẤT sửa hàng loạt giao dịch đã ghi theo id (tối đa ${actions.MAX_ITEMS} giao dịch; chưa sửa gì tới khi người dùng xác nhận). Chỉ cần truyền các trường muốn đổi (date, amount, category, subcategory, description, note, source, destination); các trường bỏ trống được giữ nguyên.`,
    input_schema:schema({scope:scopeProp,updates:{type:'array',maxItems:actions.MAX_ITEMS,items:{type:'object',properties:{id:{type:'string',pattern:'^\\d+$',description:'Id giao dịch cần sửa (lấy từ search_transactions).'},date:dateProp('Ngày mới (YYYY-MM-DD, không ở tương lai).'),amount:{type:'number',minimum:1,maximum:1e12,description:'Số tiền mới (VND, số nguyên dương).'},category:{type:'string',maxLength:80,description:'Hạng mục cha mới (get_categories).'},subcategory:{type:'string',maxLength:80,description:'Hạng mục con mới.'},description:{type:'string',maxLength:255},note:{type:'string',maxLength:200},source:{type:'string',maxLength:80,description:'Tên hoặc id tài khoản nguồn mới.'},destination:{type:'string',maxLength:80,description:'Tên hoặc id tài khoản đích/nhận mới.'}},required:['id']}}},['updates']),
    async run({reader,input,today,proposals}){return propose(proposals,await actions.proposeUpdateTransactions({reader,today,input,email:proposals?.email}))}},
  {name:'propose_delete_transactions',description:`LẬP ĐỀ XUẤT xóa các giao dịch đã ghi theo danh sách id (tối đa ${actions.MAX_ITEMS} giao dịch; chưa xóa gì tới khi người dùng xác nhận).`,
    input_schema:schema({scope:scopeProp,ids:{type:'array',maxItems:actions.MAX_ITEMS,items:{type:'string',pattern:'^\\d+$',description:'Id giao dịch cần xóa.'}}},['ids']),
    async run({reader,input,proposals}){return propose(proposals,await actions.proposeDeleteTransactions({reader,input,email:proposals?.email}))}},
  {name:'propose_card_config',description:'LẬP ĐỀ XUẤT tạo mới hoặc cập nhật cấu hình thẻ tín dụng (chưa lưu gì tới khi người dùng xác nhận). Truyền card (id hoặc tên thẻ có sẵn) để cập nhật (tự gộp với cấu hình cũ, chỉ cần truyền các trường muốn bổ sung/sửa); bỏ trống card và truyền name để tạo thẻ mới. Hỗ trợ đầy đủ hạn mức, ngày chốt, hạn trả, last4, accountNo, payFrom, annualFee, và cấu trúc reward (rules hoặc tiers theo ngưỡng chi tiêu + cap theo nhóm ngành).',
    input_schema:schema({scope:scopeProp,
      card:{type:'string',maxLength:80,description:'Id hoặc tên thẻ có sẵn cần cập nhật (bỏ trống nếu tạo thẻ mới).'},
      name:{type:'string',maxLength:100,description:'Tên thẻ mới (bắt buộc khi tạo mới).'},
      bank:{type:'string',maxLength:40},limit:{type:'number',minimum:0,maximum:1e11},
      statementDay:{type:'integer',minimum:1,maximum:31},dueDay:{type:'integer',minimum:1,maximum:31},dueOffset:{type:'integer',minimum:0,maximum:90,description:'Số ngày đến hạn sau ngày chốt (ưu tiên hơn dueDay nếu > 0).'},
      minPayPct:{type:'number',minimum:0,maximum:100},minPayFloor:{type:'number',minimum:0,maximum:1e9},apr:{type:'number',minimum:0,maximum:100},
      lateFeePct:{type:'number',minimum:0,maximum:100},lateFeeMin:{type:'number',minimum:0,maximum:1e9},lateFeeMax:{type:'number',minimum:0,maximum:1e9},
      limitGroup:{type:'string',maxLength:30,description:'Tên nhóm dùng chung hạn mức.'},
      payFrom:{type:'string',maxLength:80,description:'Tên hoặc id tài khoản ngân hàng dùng để trả thẻ.'},
      last4:{type:'string',maxLength:8,description:'4 số cuối thẻ.'},accountNo:{type:'string',maxLength:40,description:'Số tài khoản thẻ trên sao kê.'},
      annualFee:{type:'object',properties:{amount:{type:'number',minimum:0,maximum:1e9},month:{type:'integer',minimum:1,maximum:12},day:{type:'integer',minimum:1,maximum:31},waiveSpend:{type:'number',minimum:0,maximum:1e12}}},
      reward:{type:'object',properties:{
        mode:{type:'string',enum:['cashback','points']},minSpend:{type:'number',minimum:0,maximum:1e12},cap:{type:'number',minimum:0,maximum:1e12},
        unit:{type:'number',minimum:1,maximum:1e9},pointValue:{type:'number',minimum:0,maximum:1e6},rounding:{type:'string',enum:['floor','round']},
        excluded:{type:'array',maxItems:30,items:{type:'string',maxLength:60}},excludedKeywords:{type:'array',maxItems:40,items:{type:'string',maxLength:60}},excludedMcc:{type:'array',maxItems:30,items:{type:'string',maxLength:16}},
        rules:{type:'array',maxItems:12,items:{type:'object',properties:{name:{type:'string',maxLength:40},categories:{type:'array',maxItems:20,items:{type:'string',maxLength:60}},keywords:{type:'array',maxItems:40,items:{type:'string',maxLength:60}},rate:{type:'number',minimum:0,maximum:1000},cap:{type:'number',minimum:0,maximum:1e12}},required:['rate']}},
        tiers:{type:'array',maxItems:6,description:'Các bậc hoàn tiền theo tổng chi tiêu kỳ (vd bậc 0đ và bậc >= 15tr).',items:{type:'object',properties:{minSpend:{type:'number',minimum:0,maximum:1e12},cap:{type:'number',minimum:0,maximum:1e12},rules:{type:'array',maxItems:12,items:{type:'object',properties:{name:{type:'string',maxLength:40},categories:{type:'array',maxItems:20,items:{type:'string',maxLength:60}},keywords:{type:'array',maxItems:40,items:{type:'string',maxLength:60}},rate:{type:'number',minimum:0,maximum:1000},cap:{type:'number',minimum:0,maximum:1e12}},required:['rate']}}},required:['minSpend']}}
      }}
    }),
    async run({reader,input,proposals}){return propose(proposals,await actions.proposeCardConfig({reader,input,email:proposals?.email}))}},
  {name:'propose_card_statement',description:'LẬP ĐỀ XUẤT cập nhật thẻ tín dụng theo sao kê: lưu sao kê thực tế (dư nợ, thanh toán tối thiểu), mốc điểm thưởng và các khoản phí còn thiếu trong sổ (chưa ghi gì; người dùng bấm "Ghi vào sổ"). Thẻ phải đã thiết lập trong app. Số liệu không khớp (các dòng không cộng ra tổng, sao kê không cân) sẽ bị từ chối để bạn đọc lại.',
    input_schema:schema({scope:scopeProp,...statementProps,acknowledge_mismatch:{type:'boolean',description:'Chỉ đặt true sau khi đã đọc lại và chắc số trên sao kê đúng như vậy dù không khớp.'}},['statementDate','endBalance']),
    async run({reader,input,today,proposals}){return propose(proposals,await actions.proposeCardStatement({reader,today,input,email:proposals?.email}))}},
  {name:'propose_insurance_value',description:'LẬP ĐỀ XUẤT lưu sao kê giá trị tài khoản của một hợp đồng bảo hiểm (chưa ghi; người dùng chỉ ghi được hợp đồng ở hồ sơ của chính mình, tài khoản quản trị ghi được mọi hồ sơ). Kết quả kèm đối chiếu với điều khoản hợp đồng.',
    input_schema:schema({scope:scopeProp,...valueProps},['contract','asOf','value']),
    async run({reader,input,proposals}){return propose(proposals,await actions.proposeInsuranceValue({reader,input,email:proposals?.email}))}},
  {name:'propose_insurance_claim',description:'LẬP ĐỀ XUẤT ghi một hồ sơ bồi thường bảo hiểm sức khỏe và tính hạn mức còn lại (chưa ghi; người dùng chỉ ghi được hợp đồng ở hồ sơ của chính mình, tài khoản quản trị ghi được mọi hồ sơ). Phân bổ số được duyệt vào quyền lợi qua lines.',
    input_schema:schema({scope:scopeProp,...claimProps},['contract','treatmentDate','approved']),
    async run({reader,input,proposals}){return propose(proposals,await actions.proposeInsuranceClaim({reader,input,email:proposals?.email}))}},
  {name:'propose_goal_entry',description:'LẬP ĐỀ XUẤT ghi một khoản góp tay (số dương) hoặc rút (số âm) vào mục tiêu tiết kiệm / cho vay (chưa ghi gì). Đây là sổ góp của mục tiêu, KHÔNG tạo giao dịch Firefly. Không dùng cho tiền đã chuyển vào tài khoản gắn với mục tiêu (đã tự tính) hay khoản góp tự động.',
    input_schema:schema({scope:scopeProp,goal:{type:'string',maxLength:80,description:'Id hoặc tên mục tiêu (get_goals).'},amount:{type:'number',minimum:-1e13,maximum:1e13,description:'VND; dương = góp, âm = rút.'},date:dateProp('Ngày góp, mặc định hôm nay.'),note:{type:'string',maxLength:200},contributor:{type:'string',maxLength:60,description:'Chỉ mục tiêu của nhóm: tên thành viên đã góp.'}},['goal','amount']),
    async run({reader,input,today,proposals}){return propose(proposals,await actions.proposeGoalEntry({reader,today,input,email:proposals?.email}))}},
  {name:'get_goal_breakdown_template',description:'Hướng dẫn lập BẢNG BÓC TÁCH CHI PHÍ cho mục tiêu tiết kiệm (vd học phí cho con theo cấp học, mua xe rồi nuôi xe): định dạng giai đoạn/khoản chi, các mức tăng giá dùng được (theo Cài đặt › Lạm phát), mẫu tệp CSV của app, giới hạn, và các mục tiêu đang gắn bảng được. Đọc trước khi gọi propose_goal_breakdown. Chỉ đọc.',
    input_schema:schema({scope:scopeProp}),
    async run({reader,input}){return actions.goalBreakdownGuide({reader,input})}},
  {name:'propose_goal_breakdown',description:'LẬP ĐỀ XUẤT tạo mục tiêu tiết kiệm mới từ bảng bóc tách chi phí, hoặc gắn/thay bảng bóc tách cho mục tiêu có sẵn (chưa ghi gì; người dùng bấm "Ghi vào sổ"). App tự tính số tiền mục tiêu, hạn và mức cần góp từ bảng. Đưa bảng bằng stages (khuyên dùng) hoặc nguyên văn csv theo mẫu (get_goal_breakdown_template). Có goal → gắn vào mục tiêu đó; không có goal mà tên trùng đúng một mục tiêu có sẵn → cũng gắn vào mục tiêu đó (tránh tạo trùng), trừ khi create_new=true. Kết quả trả kèm nội dung tệp CSV để người dùng lưu/sửa.',
    input_schema:schema({scope:scopeProp,goal:{type:'string',maxLength:80,description:'Id hoặc tên mục tiêu tiết kiệm có sẵn để gắn bảng (bỏ trống = tạo mới hoặc tự khớp theo tên).'},name:{type:'string',maxLength:80,description:'Tên mục tiêu (bắt buộc khi tạo mới bằng stages).'},create_new:{type:'boolean',description:'true = luôn tạo mục tiêu mới dù trùng tên mục tiêu có sẵn.'},
      base_year:{type:'integer',minimum:2000,maximum:2100,description:'Năm của giá hôm nay (mặc định năm nay).'},contingency_pct:{type:'number',minimum:0,maximum:100,description:'Dự phòng phát sinh %.'},annual_rate_pct:{type:'number',minimum:0,maximum:30,description:'Lãi đầu tư kỳ vọng của quỹ %/năm.'},initial_amount:{type:'number',minimum:0,maximum:1e13,description:'Đã tích lũy (VND), chỉ dùng khi tạo mới.'},
      assumptions:{type:'array',maxItems:30,items:{type:'object',properties:{label:{type:'string',maxLength:80},value:{type:'string',maxLength:120}},required:['label']}},
      stages:{type:'array',maxItems:30,description:'Các giai đoạn chi.',items:{type:'object',properties:{name:{type:'string',maxLength:80},start:{type:'string',pattern:'^\\d{4}-(0[1-9]|1[0-2])$',description:'Tháng bắt đầu chi YYYY-MM.'},years:{type:'integer',minimum:1,maximum:50,description:'Số năm chi (mỗi năm một lần vào cùng tháng; 1 = chi một lần).'},note:{type:'string',maxLength:200},
        items:{type:'array',maxItems:25,items:{type:'object',properties:{name:{type:'string',maxLength:80},amount:{type:'number',minimum:0,maximum:1e12,description:'VND MỖI NĂM theo giá năm gốc.'},growth:{type:'string',maxLength:80,description:'Tên mức tăng giá trong growthChoices; bỏ trống = Lạm phát chung.'},note:{type:'string',maxLength:200}},required:['name','amount']}}},required:['name','start','years','items']}},
      csv:{type:'string',maxLength:200000,description:'Thay cho stages: nguyên văn tệp CSV theo mẫu của app.'},file_name:{type:'string',maxLength:100,description:'Tên tệp ghi vào nguồn của bảng (mặc định bang-boc-tach-<tên>.csv).'}}),
    async run({reader,input,today,proposals}){return propose(proposals,await actions.proposeGoalBreakdown({reader,today,input,email:proposals?.email}))}}
];
// Lưu đề xuất vào kho và trả cho model biết mã; bản xem trước đi tiếp tới giao diện qua proposals.list.
function propose(proposals,built){
  if(!proposals)throw new ReaderError('Không lập được đề xuất ở đây.',500,'internal');
  const id=proposals.store.add(built.proposal),saved={...built.proposal,id};
  proposals.list.push(actions.publicView({...saved,createdAt:Date.now(),status:'pending'}));
  // Bảng bóc tách: trả kèm nội dung tệp CSV để agent đưa cho người dùng lưu/sửa.
  return {proposalId:id,pending:true,message:built.text,...(built.csv?{fileName:built.fileName,csv:built.csv}:{})};
}
const BY_NAME=new Map(TOOLS.map(tool=>[tool.name,tool]));
const toolDefinitions=names=>names.map(name=>{const {description,input_schema}=BY_NAME.get(name);return {name,description,input_schema}});

// Chạy một công cụ: kiểm tham số → chạy → bọc kết quả là DỮ LIỆU (không phải chỉ thị) và ghi rõ thuộc hồ sơ/nhóm nào. Lỗi (kể cả 403) trả về dạng văn bản để model nói lại cho người dùng.
async function executeTool(name,rawInput,{reader,today,proposals}){
  const tool=BY_NAME.get(name);
  if(!tool)return {isError:true,content:`Không có công cụ "${name}".`};
  const checked=validateInput(tool.input_schema,rawInput);
  if(checked.error)return {isError:true,content:checked.error};
  const health=scope=>reader.get('/api/health',{},scope);
  try{
    const result=await tool.run({reader,input:checked.value,today,health,proposals});
    // Công cụ ghi sổ và đối chiếu sao kê không truyền scope thì làm trên hồ sơ riêng (không phải nhóm mặc định của MCP): ghi đúng tên đó vào kết quả và nhật ký.
    const scopeName=tool.local||name==='list_scopes'?undefined:await reader.scopeName(checked.value.scope,{write:/^(propose_|audit_)/.test(name)});
    const body=JSON.stringify(scopeName?{scope:scopeName,...result}:result).replace(/</g,'\\u003c');
    if(body.length>(tool.maxChars||MAX_TOOL_CHARS))return {isError:true,content:`Kết quả quá lớn (${body.length} ký tự). Hãy thu hẹp khoảng thời gian, thêm bộ lọc hoặc giảm top.`};
    return {isError:false,content:`<ket_qua_cong_cu ten="${name}">\n${body}\n</ket_qua_cong_cu>`,scopeName};
  }catch(error){
    if(error instanceof ReaderError)return {isError:true,content:`${error.message}${error.code==='forbidden'||error.code==='scope_not_allowed'?' (Đây là giới hạn quyền xem của tài khoản đang hỏi: không đoán số liệu phần này.)':''}`,code:error.code};
    console.error(`advisor tool ${name}: ${error.message}`);
    return {isError:true,content:'Công cụ gặp lỗi khi đọc dữ liệu. Có thể thử lại hoặc báo người dùng chưa lấy được phần này.'};
  }
}

module.exports={TOOLS,BY_NAME,toolDefinitions,executeTool,validateInput,overviewDigest,overviewFindings,transactionsDigest,cardsDigest,accountsDigest,upcomingDigest,goalsDigest,CALCULATORS,scalars,text};
