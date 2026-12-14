// Thẻ tín dụng: cấu hình nằm trong ghi chú tài khoản Firefly (dấu [WALLET_CARD]); kỳ sao kê, hạn thanh toán, phí thường niên, hoàn tiền và điểm
// được tính lại từ giao dịch mỗi lần xem, nên không có số liệu nào bị lưu lệch với sổ.
const {norm,num,day,sum,dayDiff,addDays}=require('./invest');
const CARD_TAG='WALLET_CARD',ENTRY_TAG='WALLET_CARD_ENTRY';
// Loại khoản phát sinh trên thẻ: ghi bằng nút trong tab Thẻ tín dụng (có dấu trong ghi chú giao dịch), giao dịch cũ được nhận theo diễn giải.
const ENTRY_KINDS=['annualFee','penalty','otherFee','reward','feeRefund'],FEE_KINDS=['annualFee','penalty','otherFee'];
const POINT_HISTORY=24,STATEMENT_HISTORY=24,REWARD_CYCLES=12,TOLERANCE=1000;

const markerPattern=tag=>new RegExp(`\\[${tag}\\](\\{[^\\n]*\\})`);
function readMarker(notes,tag){const match=String(notes||'').match(markerPattern(tag));if(!match)return null;try{return JSON.parse(match[1])}catch{return null}}
const parseCardMeta=notes=>{const meta=readMarker(notes,CARD_TAG);return meta&&typeof meta==='object'&&!Array.isArray(meta)?meta:null};
const parseEntry=notes=>{const entry=readMarker(notes,ENTRY_TAG);return entry&&ENTRY_KINDS.includes(entry.kind)?entry:null};
const plainNotes=notes=>String(notes||'').replace(markerPattern(CARD_TAG),'').replace(markerPattern(ENTRY_TAG),'').replace(/\n{2,}/g,'\n').trim();
const withMarker=(notes,tag,value)=>[plainNotes(notes),`[${tag}]${JSON.stringify(value)}`].filter(Boolean).join('\n');

// ===== Ngày tháng: ngày chốt/đến hạn lớn hơn số ngày của tháng thì lấy ngày cuối tháng (31 = cuối tháng). =====
const pad=value=>String(value).padStart(2,'0');
const daysInMonth=(year,month)=>new Date(Date.UTC(year,month,0)).getUTCDate();
const clampDate=(year,month,dayOfMonth)=>`${year}-${pad(month)}-${pad(Math.min(dayOfMonth,daysInMonth(year,month)))}`;
function monthDate(ref,offset,dayOfMonth){const index=Number(ref.slice(0,4))*12+Number(ref.slice(5,7))-1+offset;return clampDate(Math.floor(index/12),index%12+1,dayOfMonth)}
const closeOnOrBefore=(statementDay,ref)=>{const here=monthDate(ref,0,statementDay);return here<=ref?here:monthDate(ref,-1,statementDay)};
const nextClose=(close,statementDay)=>monthDate(close,1,statementDay);
const prevClose=(close,statementDay)=>monthDate(close,-1,statementDay);
// Hạn thanh toán của một kỳ sao kê: ngày đến hạn đầu tiên sau ngày chốt.
const dueAfter=(close,dueDay)=>{const same=monthDate(close,0,dueDay);return same>close?same:monthDate(close,1,dueDay)};
// Có thẻ ghi hạn theo "N ngày sau ngày sao kê" (VIB: 25 ngày) thay vì một ngày cố định trong tháng.
const dueDate=(meta,close)=>{
  if(!(meta.dueOffset>0))return dueAfter(close,meta.dueDay);
  const due=addDays(close,meta.dueOffset);
  return new Date(`${due}T00:00:00Z`).getUTCDay()===0?addDays(due,1):due;
};

// ===== Nhận diện khoản phát sinh: dấu trong ghi chú thắng; giao dịch cũ nhận theo diễn giải (chỉ đọc, không sửa dữ liệu). =====
function entryKind(item,id,config){
  const marked=parseEntry(item.notes);if(marked)return marked.kind;
  const text=norm(item.description),out=item.type==='withdrawal'&&String(item.sourceId)===id,into=item.type==='deposit'&&String(item.destinationId)===id;
  if(out){
    if(/thường niên/.test(text))return 'annualFee';
    if(/lãi phạt|phí phạt|phí lãi|lãi tín dụng|lãi trả chậm|lãi quá hạn|phạt trả chậm|chậm thanh toán/.test(text))return 'penalty';
    if(/(^|\s)phí (rút tiền|chuyển đổi|trả góp|sms|dịch vụ|giao dịch|thẻ|cấp lại)|^phí(\s|$)/.test(text))return 'otherFee';
    if((config.cardFeeCategories||[]).some(name=>norm(name)===norm(item.category)))return 'otherFee';
  }
  if(into){
    if(/hoàn phí/.test(text))return 'feeRefund';
    if(/hoàn tiền|cashback|hoàn thưởng|quy đổi điểm/.test(text))return 'reward';
  }
  return null;
}
// Mô tả giao dịch sẽ ghi cho từng loại khoản phát sinh (gửi lên Firefly ở server).
function entryPlan(kind,config,cardName){
  const fee={annualFee:`Phí thường niên thẻ ${cardName}`,penalty:`Lãi/phí phạt trả chậm thẻ ${cardName}`,otherFee:`Phí thẻ ${cardName}`};
  if(FEE_KINDS.includes(kind))return {type:'withdrawal',category:config.cardFeeCategory,description:fee[kind]};
  if(kind==='feeRefund')return {type:'deposit',category:config.cardRewardCategory,description:`Hoàn phí thẻ ${cardName}`};
  if(kind==='reward')return {type:'deposit',category:config.cardRewardCategory,description:`Hoàn tiền thẻ ${cardName}`};
  return null;
}

// ===== Cấu hình thẻ: kiểm tra dữ liệu người dùng nhập. =====
const fail=message=>{throw Object.assign(new Error(message),{status:400})};
function bounded(value,min,max,label,{integer=true,fallback}={}){
  if((value===''||value===null||value===undefined)&&fallback!==undefined)return fallback;
  const number=integer?Math.round(Number(value)):Math.round(Number(value)*1e4)/1e4;
  if(!Number.isFinite(number)||number<min||number>max)fail(`${label} phải từ ${min} đến ${max}.`);
  return number;
}
const nameList=(value,label,limit)=>{
  const list=(Array.isArray(value)?value:String(value||'').split(',')).map(item=>String(item).trim().slice(0,60)).filter(Boolean);
  if(list.length>limit)fail(`${label} tối đa ${limit} mục.`);
  return [...new Set(list)];
};
function cardMetaInput(input,previous){
  const meta={bank:String(input.bank||'').trim().slice(0,40),limit:bounded(input.limit,0,1e11,'Hạn mức',{fallback:0}),
    statementDay:bounded(input.statementDay,1,31,'Ngày chốt sao kê'),
    minPayPct:bounded(input.minPayPct,0,100,'Tỷ lệ thanh toán tối thiểu',{integer:false,fallback:0}),apr:bounded(input.apr,0,100,'Lãi suất',{integer:false,fallback:0})};
  // Hạn trả: một ngày cố định trong tháng, hoặc số ngày sau ngày chốt (nếu có thì ưu tiên).
  const dueDay=bounded(input.dueDay,1,31,'Ngày đến hạn',{fallback:0}),dueOffset=bounded(input.dueOffset,0,90,'Số ngày đến hạn sau ngày chốt',{fallback:0});
  if(!dueDay&&!dueOffset)fail('Nhập ngày đến hạn trong tháng hoặc số ngày đến hạn sau ngày chốt sao kê.');
  if(dueDay)meta.dueDay=dueDay;
  if(dueOffset)meta.dueOffset=dueOffset;
  if(num(input.lateFeePct)>0){
    meta.lateFee={pct:bounded(input.lateFeePct,0,100,'Phí chậm thanh toán (%)',{integer:false}),min:bounded(input.lateFeeMin,0,1e9,'Phí chậm thanh toán tối thiểu',{fallback:0}),max:bounded(input.lateFeeMax,0,1e9,'Phí chậm thanh toán tối đa',{fallback:0})};
    if(meta.lateFee.max>0&&meta.lateFee.min>meta.lateFee.max)fail('Phí chậm thanh toán tối thiểu không được lớn hơn tối đa.');
  }
  if(/^\d+$/.test(String(input.payFromId||'')))meta.payFromId=String(input.payFromId);
  if(num(input.minPayFloor)>0)meta.minPayFloor=bounded(input.minPayFloor,0,1e9,'Thanh toán tối thiểu cố định');
  // Các thẻ cùng một nhóm dùng chung một hạn mức tín dụng (dư nợ cộng lại so với hạn mức).
  const limitGroup=String(input.limitGroup||'').trim().slice(0,30);
  if(limitGroup)meta.limitGroup=limitGroup;
  const fee=input.annualFee;
  if(fee&&(num(fee.amount)>0||num(fee.waiveSpend)>0)){
    meta.annualFee={amount:bounded(fee.amount,0,1e9,'Phí thường niên',{fallback:0}),month:bounded(fee.month,1,12,'Tháng thu phí thường niên'),day:bounded(fee.day,1,31,'Ngày thu phí thường niên',{fallback:1}),waiveSpend:bounded(fee.waiveSpend,0,1e12,'Chi tiêu để miễn phí',{fallback:0})};
  }
  const parseRules=(list,points)=>{
    if(list.length>12)fail('Tối đa 12 quy tắc hoàn tiền.');
    return list.map((rule,index)=>({name:String(rule.name||'').trim().slice(0,40)||`Quy tắc ${index+1}`,categories:nameList(rule.categories,'Hạng mục của quy tắc',20),keywords:nameList(rule.keywords,'Từ khóa của quy tắc',40),rate:bounded(rule.rate,0,points?1000:100,points?'Số điểm':'Tỷ lệ hoàn tiền',{integer:false}),cap:bounded(rule.cap,0,1e12,'Mức tối đa mỗi kỳ',{fallback:0})}));
  };
  const reward=input.reward;
  if(reward&&((Array.isArray(reward.rules)&&reward.rules.length)||(Array.isArray(reward.tiers)&&reward.tiers.length))){
    const points=reward.mode==='points';
    const rules=Array.isArray(reward.rules)&&reward.rules.length?parseRules(reward.rules,points):[];
    let tiers=null;
    if(Array.isArray(reward.tiers)&&reward.tiers.length){
      if(reward.tiers.length>6)fail('Tối đa 6 bậc hoàn tiền.');
      tiers=reward.tiers.map((tier,index)=>{
        const tierRules=Array.isArray(tier.rules)&&tier.rules.length?parseRules(tier.rules,points):rules;
        if(!tierRules.length)fail(`Bậc hoàn tiền #${index+1} cần ít nhất một quy tắc.`);
        return {minSpend:bounded(tier.minSpend,0,1e12,`Ngưỡng chi tiêu bậc ${index+1}`,{fallback:0}),...(tier.cap!==undefined&&tier.cap!==null&&tier.cap!==''?{cap:bounded(tier.cap,0,1e12,`Trần bậc ${index+1}`,{fallback:0})}:{}),rules:tierRules};
      }).sort((a,b)=>a.minSpend-b.minSpend);
    }
    meta.reward={mode:points?'points':'cashback',minSpend:bounded(reward.minSpend,0,1e12,'Chi tiêu tối thiểu mỗi kỳ',{fallback:0}),cap:bounded(reward.cap,0,1e12,'Mức tối đa mỗi kỳ của cả thẻ',{fallback:0}),excluded:nameList(reward.excluded,'Hạng mục không được hoàn',30),excludedKeywords:nameList(reward.excludedKeywords,'Từ khóa không được hoàn',40),excludedMcc:nameList(reward.excludedMcc,'Mã ngành không được hoàn',30),rules:rules.length?rules:tiers[0].rules,...(tiers?{tiers}:{})};
    if(points){meta.reward.unit=bounded(reward.unit,1,1e9,'Số đồng cho mỗi lần tích điểm',{fallback:10000});meta.reward.pointValue=bounded(reward.pointValue,0,1e6,'Giá trị mỗi điểm',{integer:false,fallback:0});if(reward.rounding==='round')meta.reward.rounding='round'}
  }
  const ref={...(previous?.ref||{})};
  if(input.last4!==undefined||input.ref?.last4!==undefined){const val=String(input.last4??input.ref?.last4??'').trim().slice(0,8);if(val)ref.last4=val;else delete ref.last4}
  if(input.accountNo!==undefined||input.ref?.accountNo!==undefined){const val=String(input.accountNo??input.ref?.accountNo??'').trim().slice(0,40);if(val)ref.accountNo=val;else delete ref.accountNo}
  if(Object.keys(ref).length)meta.ref=ref;
  if(previous?.points)meta.points=previous.points;
  if(previous?.statements)meta.statements=previous.statements;
  return meta;
}
// Số điểm do người dùng chụp từ app ngân hàng; mỗi ngày một số, giữ 24 lần gần nhất.
function setPoints(meta,{date,value,expiring},today){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date||'')||date>today)fail('Ngày cập nhật điểm không hợp lệ.');
  const points=bounded(value,0,1e9,'Số điểm',{integer:false});
  const entry={date,value:points};
  if(expiring!==''&&expiring!==null&&expiring!==undefined&&Number(expiring)>0)entry.expiring=bounded(expiring,0,1e9,'Điểm sắp hết hạn',{integer:false});
  return {...meta,points:[...(meta.points||[]).filter(item=>item.date!==date),entry].sort((a,b)=>a.date.localeCompare(b.date)).slice(-POINT_HISTORY)};
}
// Sao kê thực tế của ngân hàng thay cho số ước tính; amount rỗng thì xóa.
function setStatement(meta,{close,amount,minDue},today){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(close||'')||close>today)fail('Ngày chốt sao kê không hợp lệ.');
  const rest=(meta.statements||[]).filter(item=>item.close!==close);
  if(amount===''||amount===null||amount===undefined)return {...meta,statements:rest};
  const entry={close,amount:bounded(amount,0,1e12,'Số tiền sao kê')};
  if(minDue!==''&&minDue!==null&&minDue!==undefined)entry.minDue=bounded(minDue,0,1e12,'Thanh toán tối thiểu');
  return {...meta,statements:[...rest,entry].sort((a,b)=>a.close.localeCompare(b.close)).slice(-STATEMENT_HISTORY)};
}

// ===== Sao kê =====
function cardFlow(id,transactions){
  return transactions.flatMap(item=>{
    const into=String(item.destinationId)===id,out=String(item.sourceId)===id;
    return into===out?[]:[{item,date:day(item.date),delta:into?num(item.amount):-num(item.amount)}];
  });
}
// Dư nợ cuối ngày chốt = dư nợ hiện tại trừ đi mọi biến động sau ngày đó. Sao kê ngân hàng đã nhập thay cho số ước tính.
function statementAt(meta,flow,balance,close,today){
  const due=dueDate(meta,close),recorded=(meta.statements||[]).find(item=>item.close===close);
  const amount=recorded?Math.round(num(recorded.amount)):Math.round(Math.max(0,-(balance-sum(flow.filter(entry=>entry.date>close),entry=>entry.delta))));
  const credits=(from,to)=>Math.round(sum(flow.filter(entry=>entry.delta>0&&entry.date>from&&entry.date<=to),entry=>entry.delta));
  const paid=credits(close,today),paidByDue=credits(close,due<today?due:today),remaining=Math.max(0,amount-paid);
  const computedMin=meta.minPayPct>0||meta.minPayFloor>0?Math.max(Math.round(amount*(meta.minPayPct||0)/100),amount>0?num(meta.minPayFloor):0):null;
  const minDue=recorded&&recorded.minDue!==undefined?num(recorded.minDue):computedMin;
  const settled=paidByDue>=amount-TOLERANCE;
  return {close,due,amount,estimated:!recorded,paid,paidByDue,remaining,minDue:minDue===null?null:Math.min(minDue,amount),onTime:settled?true:due>=today?null:false};
}

// ===== Hoàn tiền / tích điểm =====
const categoryNames=item=>[norm(item.category),norm(item.subcategory)].filter(Boolean);
// Quy tắc gắn hạng mục hoặc từ khóa (trong diễn giải) được xét trước theo thứ tự khai báo; quy tắc không gắn gì là mức mặc định cho phần còn lại.
// Từ khóa là cách nhận ra chi tiêu trực tuyến/nước ngoài vì giao dịch trong sổ không có mã ngành của đơn vị chấp nhận thẻ.
const hasMatcher=rule=>rule.categories.length>0||(rule.keywords||[]).length>0;
const mentions=(text,keywords)=>(keywords||[]).some(keyword=>norm(keyword)&&text.includes(norm(keyword)));
function ruleFor(rules,item){
  const names=categoryNames(item),text=norm(item.description);
  return rules.find(rule=>hasMatcher(rule)&&(rule.categories.some(category=>names.includes(norm(category)))||mentions(text,rule.keywords)))||rules.find(rule=>!hasMatcher(rule))||null;
}
function computeReward(reward,items){
  const spend=Math.round(sum(items,item=>item.amount));
  if(!reward)return {spend,reward:0,value:0,eligible:false,rows:[],excludedSpend:0};
  let activeRules=reward.rules||[],effectiveCap=num(reward.cap),activeTier=null;
  if(Array.isArray(reward.tiers)&&reward.tiers.length){
    const sorted=[...reward.tiers].sort((a,b)=>num(a.minSpend)-num(b.minSpend));
    activeTier=sorted.filter(tier=>spend>=num(tier.minSpend)).at(-1)||null;
    if(activeTier){activeRules=activeTier.rules?.length?activeTier.rules:activeRules;if(activeTier.cap!==undefined)effectiveCap=num(activeTier.cap)}
    else{activeRules=sorted[0].rules?.length?sorted[0].rules:activeRules}
  }
  const points=reward.mode==='points',unit=num(reward.unit)||10000,excluded=new Set((reward.excluded||[]).map(norm));
  const rows=activeRules.map(rule=>({name:rule.name,categories:rule.categories,keywords:rule.keywords||[],rate:rule.rate,cap:rule.cap,spend:0,raw:0}));
  let excludedSpend=0;
  for(const item of items){
    if(categoryNames(item).some(name=>excluded.has(name))||mentions(norm(item.description),reward.excludedKeywords)||(item.mcc&&(reward.excludedMcc||[]).includes(String(item.mcc)))){excludedSpend+=num(item.amount);continue}
    const rule=ruleFor(activeRules,item);if(!rule)continue;
    const row=rows[activeRules.indexOf(rule)];
    row.spend+=num(item.amount);row.raw+=points?(reward.rounding==='round'?Math.round(num(item.amount)*rule.rate/unit):Math.floor(num(item.amount)/unit)*rule.rate):num(item.amount)*rule.rate/100;
  }
  const eligible=spend>=num(reward.minSpend)&&(!reward.tiers?.length||Boolean(activeTier));
  for(const row of rows){row.spend=Math.round(row.spend);row.capped=row.cap>0&&row.raw>row.cap;row.reward=eligible?Math.floor(row.cap>0?Math.min(row.raw,row.cap):row.raw):0;row.raw=Math.floor(row.raw)}
  const uncapped=sum(rows,row=>row.reward),cap=effectiveCap,total=cap>0?Math.min(uncapped,cap):uncapped;
  return {spend,reward:total,value:Math.round(points?total*num(reward.pointValue):total),eligible,minSpend:num(reward.minSpend),cap,totalCapped:cap>0&&uncapped>cap,uncapped,rows,excludedSpend:Math.round(excludedSpend),...(activeTier?{activeTier:{minSpend:num(activeTier.minSpend),cap}}:{})};
}
// Kỳ đang mở rồi tới 12 kỳ đã chốt, mỗi kỳ tính riêng vì mức tối đa áp dụng theo kỳ sao kê.
function rewardCycles(meta,spending,lastClose){
  const cycles=[{open:lastClose,close:nextClose(lastClose,meta.statementDay),closed:false}];
  let close=lastClose;
  for(let index=0;index<REWARD_CYCLES;index++){const open=prevClose(close,meta.statementDay);cycles.push({open,close,closed:true});close=open}
  return cycles.map(cycle=>{
    const items=spending.filter(entry=>entry.date>cycle.open&&entry.date<=cycle.close);
    return {...cycle,count:items.length,...computeReward(meta.reward,items.map(entry=>entry.item))};
  });
}
// Điểm = số điểm ngân hàng báo ở lần cập nhật gần nhất + điểm ước tính của các kỳ đã chốt sau đó. Kỳ nằm vắt qua ngày cập nhật chỉ tính phần chi tiêu sau ngày đó.
function pointsEstimate(meta,cycles,spending){
  const anchor=(meta.points||[]).at(-1);if(!anchor||meta.reward?.mode!=='points')return null;
  let credited=0,pending=0;
  for(const cycle of cycles){
    if(cycle.close<=anchor.date)continue;
    const after=cycle.open>=anchor.date?cycle.spend:sum(spending.filter(entry=>entry.date>anchor.date&&entry.date>cycle.open&&entry.date<=cycle.close),entry=>entry.item.amount);
    const part=cycle.spend>0?cycle.reward*after/cycle.spend:0;
    if(cycle.closed)credited+=part;else pending+=part;
  }
  const oldest=cycles.at(-1).open;
  return {asOf:anchor.date,reported:anchor.value,credited:Math.floor(credited),pending:Math.floor(pending),balance:anchor.value+Math.floor(credited),expiring:anchor.expiring||0,value:Math.round((anchor.value+Math.floor(credited))*num(meta.reward.pointValue)),stale:anchor.date<oldest,history:meta.points.slice(-6).reverse()};
}

// ===== Phí thường niên: tính theo ngày thu danh nghĩa mỗi năm; chi tiêu từ lần thu trước tới nay so với điều kiện miễn phí. =====
function feeInfo(meta,entries,spending,today){
  const fee=meta.annualFee,history=entries.filter(entry=>entry.kind==='annualFee'||entry.kind==='feeRefund').slice(0,8);
  if(!fee)return {configured:false,history};
  const year=Number(today.slice(0,4)),nominal=value=>clampDate(value,fee.month,fee.day||1),thisYear=nominal(year);
  const previous=thisYear<=today?thisYear:nominal(year-1),next=thisYear>today?thisYear:nominal(year+1);
  const spend=Math.round(sum(spending.filter(entry=>entry.date>previous&&entry.date<=today),entry=>entry.item.amount)),required=num(fee.waiveSpend),need=Math.max(0,required-spend);
  return {configured:true,amount:num(fee.amount),month:fee.month,day:fee.day||1,next,daysToNext:dayDiff(today,next),periodStart:previous,waiveSpend:required,spend,met:required>0&&spend>=required,need,perMonth:Math.ceil(need/Math.max(1,Math.ceil(dayDiff(today,next)/30))),history};
}

// ===== Tổng hợp một thẻ =====
function buildCard(account,transactions,today,config){
  const id=String(account.id),meta=account.card||parseCardMeta(account.notes),balance=num(account.balance),debt=Math.max(0,-balance);
  const base={id:account.id,name:account.name,active:account.active,balance,debt,configured:Boolean(meta)};
  const flow=cardFlow(id,transactions);for(const entry of flow)entry.kind=entryKind(entry.item,id,config);
  const entries=flow.filter(entry=>entry.kind).sort((a,b)=>b.date.localeCompare(a.date)||String(b.item.id).localeCompare(String(a.item.id),undefined,{numeric:true}))
    .map(entry=>({id:entry.item.id,date:entry.date,kind:entry.kind,amount:Math.abs(entry.delta),description:entry.item.description||''}));
  // Ngày thu phí thường niên gần nhất trong sổ: gợi ý khi thiết lập thẻ chưa khai báo.
  const lastFee=entries.find(entry=>entry.kind==='annualFee');
  if(!meta||!(meta.statementDay>0)||!(meta.dueDay>0||meta.dueOffset>0))return {...base,configured:false,meta,feeHint:lastFee?{date:lastFee.date,amount:lastFee.amount}:null};
  const spending=flow.filter(entry=>entry.delta<0&&entry.item.type==='withdrawal'&&!entry.kind);
  const limit=num(meta.limit),lastClose=closeOnOrBefore(meta.statementDay,today),upcomingClose=nextClose(lastClose,meta.statementDay);
  const statements=[];let close=lastClose;
  for(let index=0;index<6;index++){statements.push(statementAt(meta,flow,balance,close,today));close=prevClose(close,meta.statementDay)}
  const latest=statements[0],status=latest.amount<=TOLERANCE?'clear':latest.remaining<=TOLERANCE?'paid':latest.due<today?'overdue':'due';
  const daysLate=status==='overdue'?dayDiff(latest.due,today):0;
  const cycles=rewardCycles(meta,spending,lastClose),current=cycles[0],closed=cycles.slice(1);
  const since=addDays(today,-365),recent=entries.filter(entry=>entry.date>since),total=kinds=>Math.round(sum(recent.filter(entry=>kinds.includes(entry.kind)),entry=>entry.amount));
  const fees=total(FEE_KINDS),refunds=total(['feeRefund']),received=total(['reward']),estimated=sum(closed,cycle=>cycle.value);
  return {
    ...base,meta,limit,available:limit>0?limit-debt:null,utilization:limit>0?Math.round(debt/limit*1000)/10:null,
    cycle:{statementDay:meta.statementDay,dueDay:meta.dueDay||null,dueOffset:meta.dueOffset||null,lastClose,nextClose:upcomingClose,nextDue:dueDate(meta,upcomingClose),daysToClose:dayDiff(today,upcomingClose),spend:current.spend},
    statement:{...latest,status,daysLeft:dayDiff(today,latest.due),daysLate,lateInterest:status==='overdue'&&meta.apr>0?Math.round(latest.remaining*meta.apr/100*daysLate/365):0,lateFee:status==='overdue'&&meta.lateFee?Math.round(Math.min(meta.lateFee.max>0?meta.lateFee.max:Infinity,Math.max(meta.lateFee.min||0,latest.remaining*meta.lateFee.pct/100))):0},
    statements,fee:feeInfo(meta,entries,spending,today),
    reward:meta.reward?{mode:meta.reward.mode,unit:meta.reward.unit||null,pointValue:meta.reward.pointValue||0,current,previous:closed[0],history:closed.map(cycle=>({close:cycle.close,spend:cycle.spend,reward:cycle.reward,value:cycle.value})),points:pointsEstimate(meta,cycles,spending)}:null,
    summary:{fees,refunds,received,estimated,net:received-fees+refunds,netEstimated:estimated-fees+refunds},
    entries:entries.slice(0,12)
  };
}
// ===== Đối chiếu sao kê ngân hàng với sổ =====
// Ngày trong sổ thường là ngày ghi chép (nhiều giao dịch có thể gộp vào một ngày), không phải ngày giao dịch, nên ghép theo số tiền rồi mới xét ngày.
const FEE_LINE=/^(phí|lãi|phạt)(\s|$)/;
const stripVerb=text=>norm(text).replace(/^mua hàng\s*\/\s*/,'');
function pairLines(lines,rows,window){
  const pairs=new Map(),used=new Set(),gap=(line,row)=>Math.abs(dayDiff(line.postDate||line.date,row.date));
  const pass=accept=>{
    for(const line of lines){
      if(pairs.has(line))continue;
      const found=rows.filter(row=>!used.has(row)&&accept(line,row)).sort((a,b)=>gap(line,a)-gap(line,b)||Math.abs(a.amount-line.amount)-Math.abs(b.amount-line.amount))[0];
      if(found){pairs.set(line,found);used.add(found)}
    }
  };
  pass((line,row)=>Math.abs(row.amount-line.amount)<1);
  pass((line,row)=>Math.abs(row.amount-line.amount)<=Math.max(1000,line.amount*0.015)&&gap(line,row)<=window);
  return {pairs,used};
}
function auditStatement(statement,account,transactions,config){
  const id=String(account.id),meta=account.card||parseCardMeta(account.notes)||{},close=statement.statementDate;
  const flow=cardFlow(id,transactions);for(const entry of flow)entry.kind=entryKind(entry.item,id,config);
  const start=statement.periodStart||monthDate(close,-1,Number(close.slice(8,10))),from=addDays(start,-20),to=addDays(close,20);
  const rowOf=entry=>({id:entry.item.id,date:entry.date,amount:Math.abs(entry.delta),description:entry.item.description||'',category:entry.item.category||'',kind:entry.kind,type:entry.item.type});
  const near=flow.filter(entry=>entry.date>from&&entry.date<=to),out=near.filter(entry=>entry.delta<0).map(rowOf),into=near.filter(entry=>entry.delta>0).map(rowOf);
  const lines=statement.transactions.map((line,index)=>({...line,index})),charges=lines.filter(line=>line.amount>0),payments=lines.filter(line=>line.amount<0).map(line=>({...line,amount:-line.amount}));
  const isFee=line=>FEE_LINE.test(stripVerb(line.description)),purchases=charges.filter(line=>!isFee(line)),feeLines=charges.filter(isFee);
  const spendRows=out.filter(row=>!FEE_KINDS.includes(row.kind)),feeRows=out.filter(row=>FEE_KINDS.includes(row.kind));
  const spendPairs=pairLines(purchases,spendRows,45),feePairs=pairLines(feeLines,feeRows,45),payPairs=pairLines(payments,into,45);
  const result=(line,pair)=>{const row=pair.pairs.get(line)||null;return {index:line.index,date:line.date,postDate:line.postDate,description:line.description,mcc:line.mcc||null,amount:Math.abs(line.amount),status:!row?'missing':Math.abs(row.amount-Math.abs(line.amount))<1?'ok':'amountDiff',ledger:row,diff:row?Math.round(row.amount-Math.abs(line.amount)):null}};
  const spend=purchases.map(line=>result(line,spendPairs)),fees=feeLines.map(line=>result(line,feePairs)),paid=payments.map(line=>({...result(line,payPairs),driftDays:payPairs.pairs.has(line)?dayDiff(line.postDate||line.date,payPairs.pairs.get(line).date):null}));
  const inCycle=row=>row.date>start&&row.date<=close;
  const extras=spendRows.filter(row=>!spendPairs.used.has(row)&&inCycle(row)).concat(feeRows.filter(row=>!feePairs.used.has(row)&&inCycle(row)));
  const ledgerOnlyCredits=into.filter(row=>!payPairs.used.has(row)&&inCycle(row)); 
  // Sổ thường ghi bù cả loạt giao dịch vào cuối tháng; khoản ghi sát ngày chốt kỳ trước có thể thuộc kỳ trước nên tách riêng.
  const early=addDays(start,7),isEarly=row=>row.date<=early;for(const row of [...extras,...ledgerOnlyCredits])row.maybePrevious=isEarly(row);
  const ledgerDebt=Math.round(-(num(account.balance)-sum(flow.filter(entry=>entry.date>close),entry=>entry.delta))),end=num(statement.endBalance);
  // Điểm dự kiến theo quy tắc của thẻ, áp lên chính các dòng sao kê (có mã ngành nên loại trừ được chính xác hơn sổ).
  const items=purchases.map(line=>({description:line.description,amount:line.amount,mcc:line.mcc,category:null}));
  const expected=computeReward(meta.reward,items),perLine=items.map(item=>computeReward(meta.reward,[item]).reward);
  const taken=new Set(),pointLines=(statement.pointLines||[]).map(line=>{const index=purchases.findIndex((entry,at)=>!taken.has(at)&&Math.abs(entry.amount-line.amount)<1);if(index>=0)taken.add(index);const expectedPoints=index>=0?perLine[index]:null;return {...line,expected:expectedPoints,diff:expectedPoints===null?null:Math.round(line.points-expectedPoints)}});
  const pts=statement.points||{},reported=pts.earned,pointsDiff=reported===undefined?null:Math.round(reported-expected.reward);
  const findings=[],add=(level,text)=>findings.push({level,text}),money=value=>`${Math.round(value).toLocaleString('vi-VN')} đ`;
  const missing=[...spend,...fees].filter(line=>line.status==='missing'),different=[...spend,...fees].filter(line=>line.status==='amountDiff');
  for(const line of missing)add('warn',`Sao kê có ${line.description} (${money(line.amount)}, ${line.date}) nhưng sổ không có khoản nào cùng số tiền.`);
  for(const line of different)add(Math.abs(line.diff)>Math.max(1000,line.amount*0.015)?'warn':'info',`${line.description} (${line.date}): sao kê ${money(line.amount)}, sổ ghi ${money(line.ledger.amount)} ("${line.ledger.description}"), lệch ${money(line.diff)}.`);
  for(const row of extras.filter(row=>!row.maybePrevious))add('warn',`Sổ ghi ${row.type==='transfer'?'chuyển ra khỏi thẻ':'chi'} ${money(row.amount)} "${row.description}" (${row.date}) trong kỳ nhưng sao kê không có khoản này.`);
  const early_=extras.filter(row=>row.maybePrevious);
  if(early_.length)add('info',`${early_.length} khoản chi trong sổ (tổng ${money(sum(early_,row=>row.amount))}) ghi từ ${start} đến ${early} không có trong sao kê này: nhiều khả năng thuộc kỳ trước (sổ ghi bù ngay sau ngày chốt). Đối chiếu bằng sao kê kỳ trước.`);
  for(const row of ledgerOnlyCredits)add('info',`Sổ có khoản chuyển vào thẻ ${money(row.amount)} "${row.description}" (${row.date}) mà sao kê không có (thường là bút toán cấn bù).`);
  for(const line of paid)if(line.status==='missing')add('warn',`Sao kê ghi nhận thanh toán ${money(line.amount)} ngày ${line.postDate||line.date} nhưng sổ không có khoản chuyển vào thẻ cùng số tiền.`);else if(Math.abs(line.driftDays)>3)add('info',`Thanh toán ${money(line.amount)}: ngân hàng ghi ${line.postDate||line.date}, sổ ghi ${line.ledger.date} (lệch ${Math.abs(line.driftDays)} ngày).`);
  if(Math.abs(ledgerDebt-end)>TOLERANCE)add('warn',`Dư nợ cuối ngày ${close} theo sổ là ${money(ledgerDebt)}, sao kê là ${money(end)} (sổ ${ledgerDebt>end?'cao':'thấp'} hơn ${money(Math.abs(ledgerDebt-end))}).`);
  else add('ok',`Dư nợ cuối ngày ${close} khớp: sổ ${money(ledgerDebt)}, sao kê ${money(end)}.`);
  if(pointsDiff!==null){
    if(Math.abs(pointsDiff)>Math.max(5,expected.reward*0.001))add('warn',`Điểm tích kỳ này: sao kê ${Math.round(reported).toLocaleString('vi-VN')}, quy tắc của thẻ cho ${expected.reward.toLocaleString('vi-VN')} (lệch ${pointsDiff.toLocaleString('vi-VN')}). Xem từng dòng để chỉnh từ khóa, mã ngành hoặc tỷ lệ.`);
    else add('ok',`Điểm tích kỳ này khớp quy tắc: sao kê ${Math.round(reported).toLocaleString('vi-VN')}, quy tắc ${expected.reward.toLocaleString('vi-VN')}.`);
  }
  for(const line of pointLines)if(line.diff!==null&&Math.abs(line.diff)>1)add('warn',`Điểm dòng ${line.description} (${money(line.amount)}): ngân hàng cộng ${line.points.toLocaleString('vi-VN')}, quy tắc cho ${line.expected.toLocaleString('vi-VN')}.`);
  if(pts.expiring>0)add('warn',`${Math.round(pts.expiring).toLocaleString('vi-VN')} điểm sẽ hết hạn trong 30 ngày tới: dùng hoặc quy đổi trước hạn.`);
  return {close,periodStart:start,totals:{statementEnd:end,ledgerDebt,diff:ledgerDebt-end,missing:Math.round(sum(missing,line=>line.amount)),extra:Math.round(sum(extras,row=>row.amount)),amountDiff:Math.round(sum(different,line=>line.diff))},spend,fees,payments:paid,extras,ledgerOnlyCredits,
    points:{reported:reported??null,expected:expected.reward,diff:pointsDiff,perLine:purchases.map((line,at)=>({description:line.description,amount:line.amount,mcc:line.mcc||null,expected:perLine[at]})),pointLines,available:pts.available??null,expiring:pts.expiring||0},findings};
}

// Thẻ cần nhắc ở Trang chủ: còn nợ sao kê và quá hạn hoặc sắp tới hạn.
function cardAlerts(cards,reminderDays){
  return cards.filter(card=>card.active&&card.statement&&['due','overdue'].includes(card.statement.status)&&(card.statement.status==='overdue'||card.statement.daysLeft<=reminderDays))
    .map(card=>({id:card.id,name:card.name,status:card.statement.status,remaining:card.statement.remaining,due:card.statement.due,days:card.statement.status==='overdue'?card.statement.daysLate:card.statement.daysLeft,lateInterest:card.statement.lateInterest,lateFee:card.statement.lateFee}))
    .sort((a,b)=>(a.status==='overdue'?-1:0)-(b.status==='overdue'?-1:0)||a.due.localeCompare(b.due));
}

// ===== Sao kê đọc từ tài liệu (PDF/ảnh): chuẩn hóa và tự kiểm. =====
// Lỗi định dạng ném 400; lệch số học (các dòng không cộng ra tổng in trên sao kê, sao kê không cân) trả trong warnings để người gọi quyết định có chặn hay không.
function statementInput(input,today){
  input=input&&typeof input==='object'?input:{};
  const text=(value,max)=>String(value??'').replace(/\s+/g,' ').trim().slice(0,max);
  const date=(value,label,{required=false,future=false}={})=>{
    const raw=text(value,10);
    if(!raw){if(required)fail(`${label} là bắt buộc.`);return undefined}
    if(!/^\d{4}-\d{2}-\d{2}$/.test(raw)||Number.isNaN(Date.parse(`${raw}T00:00:00Z`)))fail(`${label} không hợp lệ (cần dạng YYYY-MM-DD).`);
    if(!future&&raw>today)fail(`${label} không được ở tương lai.`);
    return raw;
  };
  const money=(value,label,{required=false,signed=false}={})=>{
    if(value===undefined||value===null||value===''){if(required)fail(`${label} là bắt buộc.`);return undefined}
    const amount=Number(value);
    if(!Number.isFinite(amount)||Math.abs(amount)>1e12||(!signed&&amount<0))fail(`${label} không hợp lệ.`);
    return Math.round(amount);
  };
  const statementDate=date(input.statementDate,'Ngày chốt sao kê',{required:true}),endBalance=money(input.endBalance,'Dư nợ cuối kỳ',{required:true,signed:true});
  const lines=(Array.isArray(input.transactions)?input.transactions:[]).slice(0,300).map((line,index)=>{
    const at=`dòng ${index+1}`,amount=money(line?.amount,`Số tiền ${at}`,{required:true,signed:true});
    if(!amount)fail(`Số tiền ${at} bằng 0.`);
    const lineDate=date(line.date,`Ngày ${at}`,{required:true});
    return {date:lineDate,postDate:date(line.postDate,`Ngày hạch toán ${at}`)||lineDate,description:text(line.description,200)||'(không có diễn giải)',mcc:text(line.mcc,8)||undefined,amount};
  });
  const pointLines=(Array.isArray(input.pointLines)?input.pointLines:[]).slice(0,300).map((line,index)=>({description:text(line?.description,200),amount:money(line?.amount,`Số tiền dòng điểm ${index+1}`,{required:true}),points:money(line?.points,`Điểm dòng ${index+1}`,{required:true})}));
  const pointInput=input.points&&typeof input.points==='object'?input.points:{};
  const points={earned:money(pointInput.earned,'Điểm tích trong kỳ'),available:money(pointInput.available,'Điểm còn lại'),expiring:money(pointInput.expiring,'Điểm sắp hết hạn'),date:date(pointInput.date,'Ngày sao kê điểm')};
  const statement={statementDate,dueDate:date(input.dueDate,'Hạn thanh toán',{future:true}),periodStart:date(input.periodStart,'Ngày đầu kỳ'),endBalance,minPayment:money(input.minPayment,'Thanh toán tối thiểu'),limit:money(input.limit,'Hạn mức'),interestMonthly:input.interestMonthly===undefined||input.interestMonthly===null||input.interestMonthly===''?undefined:bounded(input.interestMonthly,0,20,'Lãi suất tháng',{integer:false}),accountNo:text(input.accountNo,40)||undefined,last4:text(input.last4,8)||undefined,transactions:lines,pointLines,points:Object.fromEntries(Object.entries(points).filter(([,value])=>value!==undefined))};
  const debits=sum(lines.filter(line=>line.amount>0),line=>line.amount),credits=sum(lines.filter(line=>line.amount<0),line=>-line.amount);
  const opening=money(input.openingBalance,'Dư nợ đầu kỳ',{signed:true}),totalDebits=money(input.totalDebits,'Tổng phát sinh nợ'),totalCredits=money(input.totalCredits,'Tổng phát sinh có');
  const warnings=[],fmt=value=>Math.round(value).toLocaleString('vi-VN');
  if(totalDebits!==undefined&&Math.abs(debits-totalDebits)>1)warnings.push(`Các dòng chi cộng ra ${fmt(debits)} đ nhưng tổng phát sinh nợ in trên sao kê là ${fmt(totalDebits)} đ.`);
  if(totalCredits!==undefined&&Math.abs(credits-totalCredits)>1)warnings.push(`Các dòng thanh toán/hoàn cộng ra ${fmt(credits)} đ nhưng tổng phát sinh có in trên sao kê là ${fmt(totalCredits)} đ.`);
  if(opening!==undefined){
    const expectedEnd=opening+(totalDebits??debits)-(totalCredits??credits);
    if(Math.abs(expectedEnd-endBalance)>TOLERANCE)warnings.push(`Sao kê không cân: kỳ trước ${fmt(opening)} đ + nợ − có = ${fmt(expectedEnd)} đ, nhưng dư nợ cuối kỳ ghi ${fmt(endBalance)} đ.`);
  }
  if(!lines.length)warnings.push('Không có dòng giao dịch nào nên không đối chiếu được từng khoản.');
  return {statement,warnings};
}

module.exports={CARD_TAG,ENTRY_TAG,ENTRY_KINDS,FEE_KINDS,parseCardMeta,parseEntry,plainNotes,withMarker,entryKind,entryPlan,cardMetaInput,setPoints,setStatement,buildCard,cardAlerts,closeOnOrBefore,nextClose,prevClose,dueAfter,dueDate,computeReward,auditStatement,statementInput};
