// Hợp đồng bảo hiểm: lịch đóng phí và ân hạn, tổng phí/giá vốn theo từng hợp đồng (từ giao dịch Firefly đã gán), và dự báo thời gian còn bảo vệ
// của hợp đồng có tài khoản giá trị (liên kết chung, liên kết đơn vị): giá trị tài khoản bị trừ dần khoản khấu trừ hàng tháng
// (chi phí bảo hiểm rủi ro theo tuổi + phí quản lý hợp đồng) cho đến khi hết thì hợp đồng mất hiệu lực.
// Không gọi mạng và không đụng vào Firefly: nhận hợp đồng, giao dịch đã gán, sao kê giá trị rồi trả kết quả, nên dễ kiểm thử.
const {norm,num,day,addDays,dayDiff}=require('./invest');
const {addMonths}=require('./provision');

const LIMIT_TYPES=['year','visit','day','event','pool'],CLAIM_STATUSES=['approved','partial','rejected','pending'];
const KINDS=['life','health','vehicle','other'],STATUSES=['active','lapsed','ended'],LINK_KINDS=['premium','topup','withdraw','fee','mirror'];
const PERIOD_MONTHS={year:12,half:6,quarter:3,month:1},PERIODS=[...Object.keys(PERIOD_MONTHS),'single','none'];
const DEFAULTS={storageOnlyKinds:[],reminderDays:[30,7,1],earlyPayDays:45,staleMonths:13,coverWarnYears:3,coverDangerYears:1,projectionMonths:720,costGrowth:0.08,maxAge:100};
const settings=config=>({...DEFAULTS,...(config.insurance||{})});
const fail=message=>Object.assign(new Error(message),{status:400});
const isDay=value=>/^\d{4}-\d{2}-\d{2}$/.test(String(value||''))&&!Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const text=(value,max=200)=>String(value??'').trim().slice(0,max);
const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));
const round2=value=>Math.round(value*100)/100;
const isFiniteNumber=value=>value!==''&&value!==null&&value!==undefined&&Number.isFinite(Number(value));

// Danh sách số nhập tay ("5, 5, 4.5") hoặc mảng; bảng chi phí theo tuổi nhập mỗi dòng "tuổi số-tiền-năm" hoặc mảng [tuổi, số tiền].
function numberList(value){
  const items=Array.isArray(value)?value:String(value??'').split(/[\s,;]+/).filter(Boolean);
  const list=items.map(Number);if(list.some(item=>!Number.isFinite(item)||item<0))throw fail('Danh sách lãi suất cam kết chỉ gồm số không âm, cách nhau bằng dấu phẩy.');
  return list;
}
function schedule(value){
  const rows=Array.isArray(value)?value:String(value??'').split(/\n+/).map(line=>line.trim()).filter(Boolean).map(line=>line.split(/[\s:;,]+/));
  const list=rows.map(row=>Array.isArray(row)?[Number(row[0]),Number(row[1])]:[Number(row.age),Number(row.cost)]);
  if(list.some(([age,cost])=>!Number.isInteger(age)||age<0||age>120||!Number.isFinite(cost)||cost<0))throw fail('Bảng chi phí rủi ro: mỗi dòng gồm tuổi (số nguyên) và số tiền cả năm, ví dụ “35 2543000”.');
  return list.sort((a,b)=>a[0]-b[0]);
}

// Chuẩn hóa dữ liệu hợp đồng người dùng gửi lên (camelCase); ném lỗi 400 nếu sai.
function contractInput(input){
  const kind=KINDS.includes(input.kind)?input.kind:'life',name=text(input.name,120),insured=text(input.insured,80);
  if(!name)throw fail('Tên hợp đồng không được để trống.');
  if(!insured)throw fail('Cần ghi người được bảo hiểm.');
  const profileId=text(input.profileId,80);if(!profileId)throw fail('Thiếu hồ sơ ghi sổ.');
  const date=(value,label)=>{const raw=text(value,10);if(raw&&!isDay(raw))throw fail(`${label} không hợp lệ.`);return raw||null};
  const money=(value,label)=>{if(!isFiniteNumber(value))return 0;const amount=Number(value);if(amount<0)throw fail(`${label} không được âm.`);return Math.round(amount)};
  const optional=(value,min,max,label)=>{if(!isFiniteNumber(value))return null;const amount=Number(value);if(amount<min||amount>max)throw fail(`${label} phải từ ${min} đến ${max}.`);return amount};
  const premiumPeriod=PERIODS.includes(input.premiumPeriod)?input.premiumPeriod:'year',startDate=date(input.startDate,'Ngày hiệu lực'),anchorDate=date(input.anchorDate,'Ngày đến hạn đóng phí')||startDate;
  if(PERIOD_MONTHS[premiumPeriod]&&!anchorDate)throw fail('Hợp đồng đóng phí định kỳ cần ngày hiệu lực hoặc ngày đến hạn đóng phí.');
  const birth=date(input.insuredBirth,'Ngày sinh người được bảo hiểm');
  return {
    profileId,kind,name,insurer:text(input.insurer,80),policyNo:text(input.policyNo,60),policyholder:text(input.policyholder,80),insured,insuredBirth:birth,beneficiary:text(input.beneficiary,200),
    startDate,endDate:date(input.endDate,'Ngày hết hạn'),status:STATUSES.includes(input.status)?input.status:'active',
    premiumAmount:money(input.premiumAmount,'Phí bảo hiểm'),premiumPeriod,anchorDate,graceDays:Math.round(optional(input.graceDays,0,365,'Số ngày ân hạn')??0),
    mandatoryYears:optional(input.mandatoryYears,0,99,'Số năm đóng phí bắt buộc'),sumAssured:money(input.sumAssured,'Số tiền bảo hiểm'),
    asset:input.asset===false||input.asset===0||input.asset==='0'?0:1,accountId:/^\d+$/.test(String(input.accountId||''))?String(input.accountId):'',openingCost:money(input.openingCost,'Số dư đầu kỳ'),
    assumedRate:optional(input.assumedRate,0,30,'Lãi suất giả định'),adminFeeMonth:money(input.adminFeeMonth,'Phí quản lý hợp đồng'),
    guarantee:numberList(input.guarantee),initialFees:numberList(input.initialFees).map(value=>Math.min(100,value)),costSchedule:schedule(input.costSchedule),benefits:text(input.benefits,4000),notes:text(input.notes,2000)
  };
}
const valueInput=input=>{
  if(!isDay(input.asOf))throw fail('Ngày sao kê không hợp lệ.');
  const amount=Number(input.value);if(!isFiniteNumber(input.value)||amount<0)throw fail('Giá trị tài khoản phải là số không âm.');
  const extra=(value,label)=>{if(!isFiniteNumber(value))return null;const number=Number(value);if(number<0)throw fail(`${label} không được âm.`);return Math.round(number)};
  // Sao kê thường niên (không bắt buộc): kỳ sao kê và từng khoản phí/lãi để đối chiếu với điều khoản hợp đồng.
  const periodStart=input.periodStart?String(input.periodStart):null;
  if(periodStart&&(!isDay(periodStart)||periodStart>=String(input.asOf)))throw fail('Ngày bắt đầu kỳ sao kê phải trước ngày sao kê.');
  const riskCost=extra(input.riskCost,'Phí bảo hiểm rủi ro'),adminCost=extra(input.adminCost,'Phí quản lý hợp đồng');
  const chargesYear=extra(input.chargesYear,'Khoản khấu trừ trong năm')??(riskCost!==null&&adminCost!==null?riskCost+adminCost:null);
  return {asOf:String(input.asOf),value:Math.round(amount),chargesYear,creditedYear:extra(input.creditedYear,'Lãi ghi có trong năm'),note:text(input.note,200),
    periodStart,opening:extra(input.opening,'Số dư đầu kỳ'),premium:extra(input.premium,'Phí đã đóng trong kỳ'),initialFee:extra(input.initialFee,'Phí ban đầu'),allocated:extra(input.allocated,'Phí phân bổ vào tài khoản'),riskCost,adminCost,unpaid:extra(input.unpaid,'Khấu trừ chưa thanh toán')};
};

// ===== Bảng quyền lợi =====
const BENEFIT_CATEGORIES=['death','accident','critical','medical','investment','bonus','support','other'];
// Người được bảo hiểm dưới 4 tuổi bảo hiểm (tính tại ngày kỷ niệm năm hợp đồng gần nhất) chỉ được chi trả theo tỷ lệ này.
const CHILD_FACTORS=[0.2,0.4,0.6,0.8];
function benefitInput(input){
  const name=text(input.name,200);if(!name)throw fail('Tên quyền lợi không được để trống.');
  const date=(value,label)=>{const raw=text(value,10);if(raw&&!isDay(raw))throw fail(`${label} không hợp lệ.`);return raw||null};
  const amount=isFiniteNumber(input.amount)?Math.round(Number(input.amount)):null;if(amount!==null&&amount<0)throw fail('Số tiền quyền lợi không được âm.');
  const count=(value,label)=>{if(!isFiniteNumber(value))return null;const number=Number(value);if(!Number.isInteger(number)||number<0||number>999)throw fail(`${label} phải là số nguyên từ 0 đến 999.`);return number};
  const maxCount=count(input.maxCount,'Số lần tối đa'),usedCount=count(input.usedCount,'Số lần đã dùng')??0;
  if(maxCount!==null&&usedCount>maxCount)throw fail('Số lần đã dùng không được vượt số lần tối đa.');
  const flag=value=>value===true||value===1||value==='1'||value==='true';
  return {product:text(input.product,120),insured:text(input.insured,80),insuredBirth:date(input.insuredBirth,'Ngày sinh'),category:BENEFIT_CATEGORIES.includes(input.category)?input.category:'other',name,amount,basis:text(input.basis,400),conditions:text(input.conditions,1200),waitingDays:count(input.waitingDays,'Thời gian chờ'),endDate:date(input.endDate,'Ngày hết hiệu lực quyền lợi'),maxCount,usedCount,childAdjust:flag(input.childAdjust),headline:flag(input.headline),sort:Number.isFinite(Number(input.sort))?Number(input.sort):0,notes:text(input.notes,1200),limitType:LIMIT_TYPES.includes(input.limitType)?input.limitType:null,poolId:Number.isInteger(Number(input.poolId))&&Number(input.poolId)>0?Number(input.poolId):null};
}
// ===== Hồ sơ bồi thường và hạn mức còn lại =====
// Loại hạn mức của quyền lợi: year (tổng cả năm hợp đồng), pool (hạn mức chung chứa các quyền lợi khác qua poolId), day (số tiền mỗi ngày, kèm số ngày tối đa ở maxCount),
// visit (mỗi lần khám) và event (mỗi ca/lần). Chỉ year và pool có "còn lại" bằng tiền; số ngày tối đa (maxCount) còn lại tính từ số ngày ghi trên dòng hồ sơ.
function claimInput(input,benefits){
  const date=(value,label,required)=>{const raw=text(value,10);if(!raw){if(required)throw fail(`${label} là bắt buộc.`);return null}if(!isDay(raw))throw fail(`${label} không hợp lệ.`);return raw};
  const money=(value,label)=>{if(!isFiniteNumber(value))return 0;const amount=Number(value);if(amount<0)throw fail(`${label} không được âm.`);return Math.round(amount)};
  const treatmentDate=date(input.treatmentDate,'Ngày khám hoặc nhập viện',true),endDate=date(input.endDate,'Ngày kết thúc điều trị'),approvedDate=date(input.approvedDate,'Ngày duyệt bồi thường');
  if(endDate&&endDate<treatmentDate)throw fail('Ngày kết thúc điều trị không được trước ngày khám.');
  const claimed=money(input.claimed,'Số tiền yêu cầu'),approved=money(input.approved,'Số tiền được duyệt');
  const status=CLAIM_STATUSES.includes(input.status)?input.status:(approved<=0?'rejected':approved<claimed?'partial':'approved');
  const ids=new Set(benefits.map(benefit=>benefit.id));
  const lines=(Array.isArray(input.lines)?input.lines:[]).map(line=>{
    const benefitId=Number(line.benefitId);if(!ids.has(benefitId))throw fail(`Quyền lợi #${line.benefitId} không thuộc hợp đồng này.`);
    const days=line.days===null||line.days===undefined||line.days===''?null:Number(line.days);
    if(days!==null&&(!Number.isInteger(days)||days<0||days>366))throw fail('Số ngày phải là số nguyên từ 0 đến 366.');
    return {benefitId,amount:money(line.amount,'Số tiền phân bổ'),days,note:text(line.note,200)};
  });
  const allocated=lines.reduce((total,line)=>total+line.amount,0);
  if(allocated>approved+1)throw fail(`Tổng số tiền phân bổ vào quyền lợi (${allocated}) vượt số tiền được duyệt (${approved}).`);
  return {contractId:Number(input.contractId),claimNo:text(input.claimNo,60),treatmentDate,endDate,approvedDate,facility:text(input.facility,120),diagnosis:text(input.diagnosis,200),claimed,approved,status,note:text(input.note,800),source:text(input.source,200),lines};
}
// Hạn mức còn lại của từng quyền lợi trong năm hợp đồng, từ các hồ sơ đã duyệt (approved, partial) có ngày khám nằm trong hiệu lực hợp đồng.
// Năm hợp đồng chứa ngày `asOf`, tính từ ngày hiệu lực: hợp đồng gia hạn nhiều năm (cùng điều khoản) vẫn làm mới hạn mức mỗi năm.
// `asOf` ngoài kỳ hợp đồng thì lấy năm gần nhất trong kỳ; hợp đồng không có ngày hiệu lực thì tính cả kỳ.
function policyYear(contract,asOf){
  const start=contract.startDate,end=contract.endDate||null;
  if(!start)return {from:null,to:end};
  let ref=asOf||start;if(ref<start)ref=start;if(end&&ref>end)ref=end;
  let years=0;while(addMonths(start,12*(years+1))<=ref)years++;
  const to=addDays(addMonths(start,12*(years+1)),-1);
  return {from:addMonths(start,12*years),to:end&&end<to?end:to};
}
const todayVN=()=>new Date(Date.now()+7*3600e3).toISOString().slice(0,10);
// Hạn mức còn lại của từng quyền lợi trong năm hợp đồng chứa `asOf` (mặc định hôm nay): chỉ hồ sơ được duyệt có ngày khám trong năm đó mới trừ.
function limits(contract,benefits,claims,lines,asOf=todayVN()){
  const year=policyYear(contract,asOf);
  const counted=claims.filter(claim=>claim.contractId===contract.id&&['approved','partial'].includes(claim.status)&&(!year.from||claim.treatmentDate>=year.from)&&(!year.to||claim.treatmentDate<=year.to));
  const claimIds=new Set(counted.map(claim=>claim.id)),own=new Map();
  for(const line of lines){
    if(!claimIds.has(line.claimId))continue;
    const entry=own.get(line.benefitId)||{amount:0,days:0,count:0};entry.amount+=line.amount;entry.days+=num(line.days);entry.count+=1;own.set(line.benefitId,entry);
  }
  const sum=(ids,key)=>ids.reduce((total,id)=>total+(own.get(id)?.[key]||0),0),result=new Map();
  for(const benefit of benefits){
    const ids=[benefit.id,...benefits.filter(item=>item.poolId===benefit.id).map(item=>item.id)];
    const entry={type:benefit.limitType||null,pooled:ids.length>1,hasClaims:ids.some(id=>own.has(id)),usedAmount:sum(ids,'amount'),usedDays:sum(ids,'days'),usedCount:sum(ids,'count')};
    if(['year','pool'].includes(benefit.limitType)&&benefit.amount!==null&&benefit.amount!==undefined){entry.limit=benefit.amount;entry.remaining=Math.max(0,benefit.amount-entry.usedAmount)}
    if(benefit.limitType&&benefit.maxCount!==null&&benefit.maxCount!==undefined){entry.maxDays=benefit.maxCount;entry.remainingDays=Math.max(0,benefit.maxCount-entry.usedDays)}
    result.set(benefit.id,entry);
  }
  // Còn dùng được thực tế = nhỏ nhất giữa hạn mức riêng và hạn mức chung chứa quyền lợi đó.
  for(const benefit of benefits){
    const entry=result.get(benefit.id),pool=benefit.poolId?result.get(benefit.poolId):null,smallest=values=>{const list=values.filter(value=>value!==null&&value!==undefined);return list.length?Math.min(...list):undefined};
    if(pool){entry.poolRemaining=pool.remaining;entry.poolRemainingDays=pool.remainingDays}
    entry.available=smallest([entry.remaining,entry.poolRemaining]);entry.availableDays=smallest([entry.remainingDays,entry.poolRemainingDays]);
  }
  return result;
}
// Gắn hồ sơ bồi thường, hạn mức còn lại từng quyền lợi và tổng đã được bồi thường vào hợp đồng đã mô tả (describe).
function attachClaims(item,claims,lines){
  const own=claims.filter(claim=>claim.contractId===item.id),map=limits(item,item.benefits,claims,lines),names=new Map(item.benefits.map(benefit=>[benefit.id,benefit.name]));
  const benefits=item.benefits.map(benefit=>{
    const limit=map.get(benefit.id),tracked=limit.hasClaims&&benefit.maxCount!==null&&benefit.maxCount!==undefined,usedCount=tracked?limit.usedDays:benefit.usedCount;
    const remaining=benefit.maxCount===null||benefit.maxCount===undefined?null:benefit.maxCount-num(usedCount);
    return {...benefit,limit,usedCount,remaining,status:benefit.status==='active'&&remaining!==null&&remaining<=0?'exhausted':benefit.status};
  });
  const approvedClaims=own.filter(claim=>['approved','partial'].includes(claim.status));
  return {...item,benefits,claims:own.map(claim=>({...claim,lines:lines.filter(line=>line.claimId===claim.id).map(line=>({...line,benefitName:names.get(line.benefitId)||'(quyền lợi đã xóa)'}))})),
    claimTotals:{count:own.length,claimed:approvedClaims.reduce((total,claim)=>total+claim.claimed,0),approved:approvedClaims.reduce((total,claim)=>total+claim.approved,0)}};
}
// Đối chiếu một hồ sơ sắp ghi với hạn mức còn lại TRƯỚC hồ sơ này và với giới hạn mỗi lần/ngày/ca của quyền lợi: lệch nghĩa là công ty bảo hiểm duyệt vượt điều khoản hoặc số theo dõi chưa đủ.
function claimChecks(contract,benefits,data,claims,lines,selfId=null){
  const others=claims.filter(claim=>claim.id!==selfId),otherIds=new Set(others.map(claim=>claim.id)),before=limits(contract,benefits,others,lines.filter(line=>otherIds.has(line.claimId)),data.treatmentDate),byId=new Map(benefits.map(benefit=>[benefit.id,benefit])),checks=[];
  const add=(level,textValue)=>checks.push({level,text:textValue}),fmt=value=>Math.round(value).toLocaleString('vi-VN');
  if((contract.startDate&&data.treatmentDate<contract.startDate)||(contract.endDate&&data.treatmentDate>contract.endDate))add('danger',`Ngày khám ${data.treatmentDate} nằm ngoài hiệu lực hợp đồng (${contract.startDate||'?'} đến ${contract.endDate||'?'}): hồ sơ không tính vào hạn mức của hợp đồng này.`);
  if(data.approved<data.claimed&&!data.note)add('info','Số được duyệt thấp hơn số yêu cầu: ghi lý do giảm hoặc từ chối vào ghi chú.');
  for(const line of data.lines){
    const benefit=byId.get(line.benefitId),entry=before.get(line.benefitId);
    if(benefit.limitType==='visit'&&benefit.amount&&line.amount>benefit.amount)add('warn',`${benefit.name}: duyệt ${fmt(line.amount)} vượt giới hạn mỗi lần ${fmt(benefit.amount)}.`);
    if(benefit.limitType==='event'&&benefit.amount&&line.amount>benefit.amount)add('warn',`${benefit.name}: duyệt ${fmt(line.amount)} vượt giới hạn mỗi lần ${fmt(benefit.amount)}.`);
    if(benefit.limitType==='day'&&benefit.amount&&line.days&&line.amount>benefit.amount*line.days)add('warn',`${benefit.name}: duyệt ${fmt(line.amount)} cho ${line.days} ngày, vượt ${fmt(benefit.amount)}/ngày.`);
    if(entry&&entry.available!==undefined&&line.amount>entry.available+1)add('warn',`${benefit.name}: duyệt ${fmt(line.amount)} nhưng hạn mức còn lại trước hồ sơ này chỉ ${fmt(entry.available)}${entry.poolRemaining!==undefined&&entry.poolRemaining<(entry.remaining??Infinity)?' (bị giới hạn bởi hạn mức chung)':''}.`);
    if(entry&&entry.availableDays!==undefined&&line.days&&line.days>entry.availableDays)add('warn',`${benefit.name}: ${line.days} ngày vượt số ngày còn lại ${entry.availableDays}.`);
  }
  return checks;
}
// Hệ số chi trả cho trẻ em tại thời điểm `today`, kèm ngày hệ số tăng lên lần kế tiếp.
function childFactor(birth,startDate,today){
  if(!birth||!startDate)return {factor:1,age:null,nextDate:null,nextFactor:null};
  let years=0;for(let year=1;year<200;year++){if(addMonths(startDate,12*year)>today)break;years=year}
  const age=Math.max(0,ageAt(birth,addMonths(startDate,12*years)));
  if(age>=CHILD_FACTORS.length)return {factor:1,age,nextDate:null,nextFactor:null};
  // Mỗi ngày kỷ niệm năm hợp đồng tuổi bảo hiểm tăng đúng một, nên hệ số đổi ở ngày kỷ niệm kế tiếp.
  return {factor:CHILD_FACTORS[age],age,nextDate:addMonths(startDate,12*(years+1)),nextFactor:age+1>=CHILD_FACTORS.length?1:CHILD_FACTORS[age+1]};
}
function describeBenefit(benefit,contract,today){
  const birth=benefit.insuredBirth||(benefit.insured===contract.insured?contract.insuredBirth:null),child=benefit.childAdjust?childFactor(birth,contract.startDate,today):null;
  const amountNow=benefit.amount===null||benefit.amount===undefined?null:Math.round(benefit.amount*(child?child.factor:1));
  const waitEnd=benefit.waitingDays&&contract.startDate?addDays(contract.startDate,benefit.waitingDays):null;
  const remaining=benefit.maxCount===null||benefit.maxCount===undefined?null:benefit.maxCount-num(benefit.usedCount);
  const status=benefit.endDate&&benefit.endDate<today?'expired':contract.status!=='active'?'inactive':waitEnd&&waitEnd>today?'waiting':remaining!==null&&remaining<=0?'exhausted':'active';
  return {...benefit,insured:benefit.insured||contract.insured,amountNow,child,waitEnd,remaining,status};
}
// Tổng hợp mức bảo vệ theo người: cộng các quyền lợi đánh dấu "chính" của hợp đồng đang hiệu lực, theo nhóm quyền lợi.
function coverage(items){
  const people=new Map();
  for(const item of items){
    if(item.status!=='active')continue;
    for(const benefit of item.benefits){
      if(!benefit.headline||benefit.amountNow===null||['expired','inactive'].includes(benefit.status))continue;
      if(!people.has(benefit.insured))people.set(benefit.insured,{insured:benefit.insured,totals:{},waiting:0,contracts:new Set()});
      const entry=people.get(benefit.insured);entry.totals[benefit.category]=(entry.totals[benefit.category]||0)+benefit.amountNow;entry.contracts.add(item.name);
      if(benefit.status==='waiting')entry.waiting+=1;
    }
  }
  return [...people.values()].map(entry=>({...entry,contracts:[...entry.contracts]}));
}

function ageAt(birth,date){
  if(!birth||!date)return null;
  const [by,bm,bd]=birth.split('-').map(Number),[y,m,d]=date.split('-').map(Number);
  return y-by-((m<bm||(m===bm&&d<bd))?1:0);
}
const monthsBetween=(from,to)=>{const [fy,fm,fd]=from.split('-').map(Number),[ty,tm,td]=to.split('-').map(Number);return (ty-fy)*12+(tm-fm)-(td<fd?1:0)};

// Ngày đến hạn đóng phí từ ngày neo, mỗi kỳ cộng từ chính ngày neo để tháng ngắn không làm lệch các kỳ sau.
function dueDates(contract,until){
  const months=PERIOD_MONTHS[contract.premiumPeriod],anchor=contract.anchorDate||contract.startDate;
  if(!months||!anchor)return [];
  const dues=[];
  for(let step=0;step<2400;step++){const date=addMonths(anchor,step*months);if(date>until||(contract.endDate&&date>contract.endDate))break;dues.push(date)}
  return dues;
}
// Kỳ phí bắt buộc: toàn bộ thời hạn nếu không khai số năm bắt buộc, nếu có thì chỉ các kỳ trước mốc đó (sau đó đóng linh hoạt, không ai nhắc).
const mandatoryUntil=contract=>contract.mandatoryYears===null||contract.mandatoryYears===undefined||!contract.startDate?null:addMonths(contract.startDate,12*Number(contract.mandatoryYears));
const enforced=(contract,due)=>{const end=mandatoryUntil(contract);return end===null||due<end};
// Mỗi lần đóng phí chỉ khớp một kỳ: kỳ đến hạn D được khớp bởi lần đóng trong [D − earlyPayDays, D + ân hạn].
function matchDues(dues,payments,cfg,grace){
  const used=new Set(),matched=new Map();
  for(const due of dues){
    const from=addDays(due,-cfg.earlyPayDays),to=addDays(due,grace),hit=payments.find(payment=>!used.has(payment.id)&&payment.date>=from&&payment.date<=to);
    if(hit){used.add(hit.id);matched.set(due,hit)}
  }
  return matched;
}

// Chi phí bảo hiểm rủi ro cả năm theo tuổi từ bảng minh họa; ngoài bảng thì giữ mức gần nhất, quá tuổi cuối tăng 12%/năm.
function tableCost(table,age){
  if(!table.length||age===null)return null;
  if(age<=table[0][0])return table[0][1];
  const last=table[table.length-1];if(age>=last[0])return last[1]*1.12**(age-last[0]);
  // Giữa hai mốc tuổi trong bảng minh họa thì nội suy theo tỷ lệ nhân (bảng thưa như 52, 57, 62, 67 không bị bậc thang).
  let lower=table[0],upper=table[table.length-1];for(const row of table){if(row[0]<=age)lower=row;if(row[0]>=age){upper=row;break}}
  if(lower[0]===upper[0]||lower[1]<=0||upper[1]<=0)return lower[1];
  return lower[1]*(upper[1]/lower[1])**((age-lower[0])/(upper[0]-lower[0]));
}
// Chiết khấu giá trị hợp đồng đến hết hiệu lực: mỗi tháng cộng lãi, trừ chi phí rủi ro (1/12 mức cả năm theo tuổi) và phí quản lý; đóng thêm vào mỗi lần tròn 12 tháng.
// Có sao kê ghi "khấu trừ trong năm" thì bảng chi phí được nhân hệ số để khớp mức thực tế; không có bảng thì lấy khoản khấu trừ đó tăng dần theo costGrowth.
function project(contract,statement,options={}){
  if(!statement||!Number.isFinite(num(statement.value)))return null;
  const cfg=options.settings||DEFAULTS,admin=num(contract.adminFeeMonth)*12,table=contract.costSchedule||[],start=statement.asOf,birth=contract.insuredBirth;
  const startAge=ageAt(birth,start),base=table.length&&startAge!==null?tableCost(table,startAge):null;
  let scale=1,source='bảng minh họa';
  if(base&&num(statement.chargesYear)>0){scale=clamp((num(statement.chargesYear)-admin)/base,0.3,3);source='sao kê (hiệu chỉnh bảng minh họa)'}
  const usable=Boolean(base)||num(statement.chargesYear)>0;
  if(!usable)return {asOf:start,startValue:num(statement.value),scenarios:[],calibration:null,error:'Cần bảng chi phí rủi ro theo tuổi hoặc khoản khấu trừ trong năm của sao kê để dự báo.'};
  if(!base)source='sao kê (tăng dần theo giả định)';
  const yearlyCost=(age,months)=>base?scale*tableCost(table,age):Math.max(0,num(statement.chargesYear)-admin)*(1+cfg.costGrowth)**(months/12);
  // Phí bắt buộc sắp đóng (đã trừ phí ban đầu) cộng vào tài khoản đúng ngày đến hạn; dùng khi hợp đồng còn trong giai đoạn đóng phí bắt buộc.
  const scheduled=[...(options.scheduled||[])].filter(item=>item&&item.date&&num(item.amount)>0).sort((a,b)=>a.date.localeCompare(b.date));
  const topup=Math.max(0,num(options.topupYear)),assumed=isFiniteNumber(options.rate)?Number(options.rate):(contract.assumedRate??3);
  const guarantee=contract.guarantee||[];
  // Lãi cam kết tối thiểu theo năm hợp đồng của từng tháng dự báo (năm cuối của danh sách lặp lại); hợp đồng không cam kết thì kịch bản thấp là 0%.
  const rateOf={low:months=>{const year=Math.floor(monthsBetween(contract.startDate||start,addMonths(start,months))/12)+1;return guarantee.length?guarantee[clamp(year-1,0,guarantee.length-1)]:0},assumed:()=>assumed};
  const scenario=(key,label)=>{
    // Khoản đóng thêm mỗi năm được nộp ngay từ hôm nay rồi lặp lại mỗi 12 tháng.
    let value=num(statement.value)+topup,lapse=null,lastsToEnd=false,pointer=0;const rows=[],horizon=cfg.projectionMonths;
    for(let step=1;step<=horizon;step++){
      const date=addMonths(start,step),age=ageAt(birth,date);
      if((contract.endDate&&date>contract.endDate)||(age!==null&&age>=cfg.maxAge)){lastsToEnd=true;break}
      const rate=rateOf[key](step),cost=(yearlyCost(age,step)+admin)/12;
      while(pointer<scheduled.length&&scheduled[pointer].date<=date){value+=num(scheduled[pointer].amount);pointer++}
      value+=value*rate/100/12-cost+(step%12===0?topup:0);
      if(step%12===0)rows.push({date,age,value:Math.max(0,Math.round(value)),annualCost:Math.round(yearlyCost(age,step)+admin),rate});
      if(value<=0){lapse={date,months:step,years:step/12,age};if(step%12!==0)rows.push({date,age,value:0,annualCost:Math.round(yearlyCost(age,step)+admin),rate});break}
    }
    if(!lapse&&!lastsToEnd)lastsToEnd=true;
    return {key,label,rate:key==='assumed'?assumed:null,lapse,lastsToEnd,rows};
  };
  return {asOf:start,startValue:num(statement.value),topupYear:topup,scheduledCount:scheduled.length,calibration:{scale:round2(scale),source},scenarios:[scenario('low',guarantee.length?'Lãi cam kết tối thiểu':'Không sinh lãi (0%)'),scenario('assumed',`Lãi giả định ${assumed}%/năm`)],error:null};
}

// Đối chiếu sao kê thường niên của công ty bảo hiểm với điều khoản hợp đồng: sao kê có cân không, phí ban đầu, phí quản lý, phí rủi ro và lãi ghi có có đúng hợp đồng không.
// Mỗi kiểm tra trả {level: ok|info|warn|danger, code, text}. Phí rủi ro so với bảng minh họa theo cả hai cách tính tuổi (đầu kỳ và theo sinh nhật) vì mỗi sản phẩm tính một kiểu.
const dots=value=>String(Math.round(num(value))).replace(/\B(?=(\d{3})+(?!\d))/g,'.');
const pct=value=>String(round2(value)).replace('.',','),dayMs=86400000,periodMonths=(from,to)=>Math.max(1,Math.round((Date.parse(`${to}T00:00:00Z`)-Date.parse(`${from}T00:00:00Z`))/dayMs/30.4375));
function auditStatement(contract,row,previous){
  const checks=[],add=(level,code,message)=>checks.push({level,code,text:message}),has=field=>row[field]!==null&&row[field]!==undefined;
  const months=periodMonths(row.periodStart,row.asOf),year=Math.floor(Math.max(0,monthsBetween(contract.startDate||row.periodStart,row.periodStart))/12)+1;
  const opening=num(row.opening),value=num(row.value);
  const costs=has('riskCost')&&has('adminCost')?num(row.riskCost)+num(row.adminCost):has('chargesYear')?num(row.chargesYear):null;
  const allocated=has('allocated')?num(row.allocated):has('premium')&&has('initialFee')?num(row.premium)-num(row.initialFee):has('premium')&&num(row.premium)===0?0:null;
  if(previous&&Math.abs(opening-num(previous.value))>1000)add('danger','continuity',`Số dư đầu kỳ ${dots(opening)} không khớp số dư cuối kỳ trước (${dots(previous.value)} ngày ${previous.asOf}).`);
  else if(previous)add('ok','continuity',`Số dư đầu kỳ khớp số dư cuối kỳ trước (${previous.asOf}).`);
  if(costs!==null&&allocated!==null){
    if(has('creditedYear')){
      const diff=opening+allocated-costs+num(row.creditedYear)-value;
      if(Math.abs(diff)<=1000)add('ok','balance',`Sao kê cân: đầu kỳ ${dots(opening)} + phân bổ ${dots(allocated)} − chi phí ${dots(costs)} + lãi ${dots(row.creditedYear)} = cuối kỳ ${dots(value)}.`);
      else add('danger','balance',`Sao kê không cân: các khoản cộng trừ ra ${dots(value+diff)} nhưng số cuối kỳ là ${dots(value)} (lệch ${dots(Math.abs(diff))}). Kiểm tra lại số đã nhập hoặc hỏi công ty bảo hiểm.`);
    }else{
      const result=value-opening-allocated+costs;
      add('info','result',`Kết quả đầu tư trong kỳ ${result<0?'−':'+'}${dots(Math.abs(result))}${opening>0?` (${pct(result/opening*100)}% số dư đầu kỳ)`:''}. Quỹ liên kết đơn vị không có lãi cam kết: đối chiếu với giá đơn vị quỹ trên website công ty.`);
    }
  }
  if(has('premium')&&num(row.premium)>0&&has('initialFee')){
    const list=contract.initialFees||[],actual=num(row.initialFee)/num(row.premium)*100;
    if(list.length){
      const expected=list[clamp(year-1,0,list.length-1)];
      if(Math.abs(actual-expected)<=0.5)add('ok','initialFee',`Phí ban đầu ${pct(actual)}% đúng hợp đồng (năm đóng phí ${year}: ${pct(expected)}%).`);
      else add('danger','initialFee',`Phí ban đầu ${pct(actual)}% khác hợp đồng (năm đóng phí ${year}: ${pct(expected)}%), chênh ${dots(Math.abs(num(row.initialFee)-num(row.premium)*expected/100))}.`);
    }else add('info','initialFee',`Phí ban đầu ${pct(actual)}%; hợp đồng chưa nhập bảng phí ban đầu nên chưa đối chiếu.`);
    if(has('allocated')&&Math.abs(num(row.premium)-num(row.initialFee)-num(row.allocated))>1000)add('danger','allocated',`Phí phân bổ ${dots(row.allocated)} khác phí đóng trừ phí ban đầu (${dots(num(row.premium)-num(row.initialFee))}).`);
  }
  if(has('adminCost')&&num(contract.adminFeeMonth)>0){
    const monthly=num(row.adminCost)/months,contractual=num(contract.adminFeeMonth);
    if(Math.abs(monthly-contractual)<=contractual*0.01)add('ok','admin',`Phí quản lý ${dots(monthly)}/tháng đúng hợp đồng.`);
    else if(monthly>contractual)add('warn','admin',`Phí quản lý ${dots(monthly)}/tháng cao hơn mức ghi trong hợp đồng (${dots(contractual)}). Hợp đồng cho điều chỉnh khi công ty thông báo trước (thường 3 tháng) và không vượt mức tối đa: kiểm tra bạn đã nhận thông báo.`);
    else add('info','admin',`Phí quản lý ${dots(monthly)}/tháng thấp hơn mức ghi trong hợp đồng (${dots(contractual)}).`);
  }
  const table=contract.costSchedule||[];
  if(has('riskCost')&&table.length&&contract.insuredBirth){
    const flat=tableCost(table,ageAt(contract.insuredBirth,row.periodStart));let varying=0;
    for(let step=0;step<months;step++)varying+=tableCost(table,ageAt(contract.insuredBirth,addMonths(row.periodStart,step)))/12;
    const low=Math.min(flat,varying),high=Math.max(flat,varying),charged=num(row.riskCost),short=num(row.unpaid)>0||value<=0;
    if(charged>high*1.03)add('danger','risk',`Phí bảo hiểm rủi ro ${dots(charged)} cao hơn bảng minh họa (tối đa ${dots(high)}, +${pct((charged/high-1)*100)}%). Hỏi công ty bảo hiểm lý do tăng.`);
    else if(charged<low*0.97)add('info','risk',short?`Phí rủi ro đã trừ ${dots(charged)} thấp hơn bảng (${dots(low)}) vì tài khoản không đủ để trừ; phần thiếu nằm trong khoản khấu trừ chưa thanh toán.`:`Phí rủi ro ${dots(charged)} thấp hơn bảng minh họa (${dots(low)}), có lợi cho bạn.`);
    else add('ok','risk',`Phí bảo hiểm rủi ro ${dots(charged)} khớp bảng minh họa (${dots(low)}–${dots(high)}).`);
  }
  const guarantee=contract.guarantee||[];
  if(has('creditedYear')&&guarantee.length&&costs!==null){
    if(opening>0&&value>0){
      const floor=guarantee[clamp(year-1,0,guarantee.length-1)],monthly=costs/months,credited=num(row.creditedYear);let balance=opening,minimum=0;
      for(let step=0;step<months;step++){const interest=balance*floor/100/12;minimum+=interest;balance+=interest-monthly}
      if(credited+Math.max(1000,minimum*0.02)>=minimum)add('ok','interest',`Lãi ghi có ${dots(credited)} không thấp hơn mức tối thiểu theo cam kết ${pct(floor)}%/năm (≈ ${dots(minimum)}); lãi thực nhận khoảng ${pct(credited/minimum*floor)}%/năm.`);
      else add('danger','interest',`Lãi ghi có ${dots(credited)} thấp hơn mức tối thiểu hợp đồng cam kết (${pct(floor)}%/năm ≈ ${dots(minimum)}). Yêu cầu công ty bảo hiểm giải trình.`);
    }else add('info','interest','Chưa kiểm tra được lãi cam kết vì số dư đầu kỳ hoặc cuối kỳ bằng 0 nên lãi rất nhỏ.');
  }
  if(has('unpaid')&&num(row.unpaid)>0){
    const end=mandatoryUntil(contract),after=end!==null&&row.asOf>=end;
    add(after?'danger':'warn','unpaid',`Còn khoản khấu trừ chưa thanh toán ${dots(row.unpaid)}: tài khoản không đủ trừ phí hàng tháng. ${after?'Hợp đồng đã qua giai đoạn đóng phí bắt buộc nên có nguy cơ mất hiệu lực nếu không đóng thêm.':'Khoản này được trừ khi bạn đóng phí kỳ tới; trong giai đoạn bắt buộc hợp đồng vẫn còn hiệu lực.'}`);
  }
  return checks;
}
// Chỉ đối chiếu các sao kê có kỳ và số dư đầu kỳ; mới nhất trước.
function audit(contract,statements){
  return statements.filter(row=>row.periodStart&&row.opening!==null&&row.opening!==undefined).sort((a,b)=>b.asOf.localeCompare(a.asOf)).map(row=>{
    const previous=statements.find(item=>item.id!==row.id&&item.asOf<row.asOf&&Math.abs(Date.parse(row.periodStart)-Date.parse(item.asOf))<=4*dayMs)||null;
    return {asOf:row.asOf,periodStart:row.periodStart,checks:auditStatement(contract,row,previous)};
  });
}

// payments: giao dịch đã gán, đã ghép với giao dịch Firefly {id,linkId,date,amount,kind,description,sourceId,destinationId,found}.
function describe(contract,{today,payments=[],statements=[],benefits=[],settings:cfg=DEFAULTS}){
  const live=payments.filter(item=>item.found&&item.kind!=='mirror'),grace=num(contract.graceDays);
  const premiums=live.filter(item=>['premium','topup'].includes(item.kind)).sort((a,b)=>a.date.localeCompare(b.date)||String(a.id).localeCompare(String(b.id),undefined,{numeric:true}));
  const paid=premiums.reduce((total,item)=>total+num(item.amount),0),yearAgo=addDays(today,-365);
  const accountId=String(contract.accountId||''),delta=item=>accountId?(String(item.destinationId)===accountId?num(item.amount):0)-(String(item.sourceId)===accountId?num(item.amount):0):0;
  const booked=num(contract.openingCost)+live.reduce((total,item)=>total+delta(item),0);
  const last12=premiums.filter(item=>item.date>yearAgo&&item.date<=today).reduce((total,item)=>total+num(item.amount),0);
  const active=contract.status==='active';
  const dues=active||contract.status==='lapsed'?dueDates(contract,addMonths(today,13)):[],matched=matchDues(dues,premiums,cfg,grace);
  const rows=dues.map(date=>({date,enforced:enforced(contract,date),payment:matched.get(date)||null}));
  const pending=active?rows.find(row=>row.enforced&&!row.payment&&addDays(row.date,grace)>=today):null;
  const missed=rows.filter(row=>row.enforced&&!row.payment&&addDays(row.date,grace)<today).map(row=>row.date);
  const planned=active?rows.filter(row=>row.enforced&&!row.payment&&row.date>=addDays(today,-grace)&&row.date<=addDays(today,365)).length*num(contract.premiumAmount):0;
  const flexibleFrom=mandatoryUntil(contract),isLife=contract.kind==='life',phase=!active?'inactive':!PERIOD_MONTHS[contract.premiumPeriod]?'none':isLife&&flexibleFrom&&today>=flexibleFrom?'flexible':isLife&&flexibleFrom?'mandatory':isLife?'regular':'renewal';
  const due=pending?{date:pending.date,daysLeft:dayDiff(today,pending.date),state:pending.date<today?'grace':dayDiff(today,pending.date)<=cfg.reminderDays[0]?'soon':'upcoming',lapseIn:dayDiff(today,addDays(pending.date,grace))}:null;
  const sorted=[...statements].sort((a,b)=>b.asOf.localeCompare(a.asOf)),latest=sorted[0]||null;
  // Trong giai đoạn bắt buộc, dự báo giả định bạn đóng đủ các kỳ phí còn lại (phí ban đầu trừ trước khi vào tài khoản); kỳ đã nộp sau ngày sao kê nhưng chưa vào sao kê cũng được cộng.
  const initialFee=date=>{const year=Math.floor(monthsBetween(contract.startDate||date,date)/12);const list=contract.initialFees||[];return list.length?clamp(num(list[Math.min(year,list.length-1)]),0,100)/100:0};
  const scheduled=phase==='mandatory'&&latest?[...rows.filter(row=>row.enforced&&!row.payment&&row.date>latest.asOf).map(row=>({date:row.date,amount:num(contract.premiumAmount)*(1-initialFee(row.date))})),...premiums.filter(item=>item.date>=latest.asOf).map(item=>({date:item.date,amount:num(item.amount)*(1-initialFee(item.date))}))]:[];
  const projection=isLife&&active&&latest?project(contract,latest,{settings:cfg,scheduled}):null,assumed=projection?.scenarios?.find(item=>item.key==='assumed')||null;
  const cover=assumed?{years:assumed.lapse?assumed.lapse.years:null,lapseDate:assumed.lapse?assumed.lapse.date:null,toEnd:assumed.lastsToEnd&&!assumed.lapse}:null;
  const stale=latest?monthsBetween(latest.asOf,today)>=cfg.staleMonths:false;
  // Tiền: đã đóng, rút về, chi phí công ty đã trừ (= đã đóng − rút − số dư hiện tại), phần đã ghi chi phí trong Firefly và độ lệch sổ.
  const withdrawn=live.filter(item=>item.kind==='withdraw').reduce((total,item)=>total+num(item.amount),0),recordedFees=live.filter(item=>item.kind==='fee').reduce((total,item)=>total+num(item.amount),0);
  const expensed=premiums.filter(item=>item.type==='withdrawal').reduce((total,item)=>total+num(item.amount),0)+recordedFees;
  // Chi phí công ty đã trừ chỉ tính trên tiền đóng và rút trước ngày sao kê: khoản nộp từ ngày sao kê trở đi chưa nằm trong số dư.
  const before=list=>list.filter(item=>!latest||item.date<latest.asOf).reduce((total,item)=>total+num(item.amount),0);
  const paidAtStatement=before(premiums),withdrawnAtStatement=before(live.filter(item=>item.kind==='withdraw'));
  const years=latest&&contract.startDate?Math.max(0,monthsBetween(contract.startDate,latest.asOf))/12:null,fees=latest?Math.max(0,paidAtStatement-withdrawnAtStatement-num(latest.value)):null;
  const money={withdrawn,recordedFees,expensed,years,paidAtStatement,paidAfterStatement:paid-paidAtStatement,fees,feeShare:fees!==null&&paidAtStatement>0?fees/paidAtStatement:null,feePerYear:fees!==null&&years>=0.5?fees/years:null,bookGap:expensed+booked+withdrawn-paid};
  const attention=[],add=(level,code,message)=>attention.push({contractId:contract.id,level,code,text:message});
  const audits=audit(contract,sorted);
  // Bảng kỳ phí: mỗi kỳ đến hạn một dòng. Lần đóng đã ghép (matchDues) nằm ở kỳ của nó; lần đóng còn lại (đóng thêm, đóng kỳ linh hoạt ngoài khung ghép) vào kỳ chứa ngày đóng.
  const periods=rows.map(row=>({date:row.date,enforced:row.enforced,graceEnd:addDays(row.date,grace),policyYear:Math.floor(Math.max(0,monthsBetween(contract.startDate||row.date,row.date))/12)+1,payments:row.payment?[row.payment]:[]}));
  const placed=new Set(rows.filter(row=>row.payment).map(row=>row.payment.linkId));
  for(const item of premiums)if(!placed.has(item.linkId)&&periods.length){let index=0;for(let i=0;i<periods.length;i++)if(periods[i].date<=item.date)index=i;periods[index].payments.push(item)}
  for(const period of periods){period.payments.sort((x,y)=>y.date.localeCompare(x.date));period.paid=period.payments.reduce((total,item)=>total+num(item.amount),0)}
  if(due?.state==='grace')add('danger','grace',`Đã quá hạn đóng phí ${due.date}, còn ${due.lapseIn} ngày ân hạn trước khi hợp đồng mất hiệu lực.`);
  else if(due?.state==='soon')add(due.daysLeft<=cfg.reminderDays[1]?'danger':'warn','due',`Đến hạn ${phase==='renewal'?'tái tục':'đóng phí'} ${due.date} (còn ${due.daysLeft} ngày).`);
  if(missed.length&&active)add('info','missed',`${missed.length} kỳ phí bắt buộc chưa có giao dịch đóng phí được gán (gần nhất ${missed[missed.length-1]}).`);
  if(isLife&&active&&contract.asset&&!latest)add('info','nostatement','Chưa có giá trị tài khoản theo sao kê nên chưa dự báo được thời gian còn bảo vệ.');
  if(stale)add('info','stale',`Sao kê giá trị cuối cùng đã ${monthsBetween(latest.asOf,today)} tháng (${latest.asOf}), nên cập nhật.`);
  if(cover&&cover.years!==null){
    if(cover.years<cfg.coverDangerYears)add('danger','cover',`Theo dự báo, giá trị tài khoản chỉ đủ khấu trừ khoảng ${Math.max(0,Math.round(cover.years*12))} tháng nữa (đến ${cover.lapseDate}). Cần đóng thêm hoặc xem lại hợp đồng.`);
    else if(cover.years<cfg.coverWarnYears)add('warn','cover',`Theo dự báo, hợp đồng còn bảo vệ khoảng ${(Math.round(cover.years*10)/10).toLocaleString('vi-VN')} năm (đến ${cover.lapseDate}).`);
  }
  if(audits.length)for(const check of audits[0].checks)if(check.level==='danger'||check.level==='warn')add(check.level,`audit-${check.code}`,`Sao kê ${audits[0].asOf}: ${check.text}`);
  return {
    ...money,...contract,phase,projectionAssumesPremiums:scheduled.length>0,policyYear:contract.startDate?Math.max(1,Math.floor(monthsBetween(contract.startDate,today)/12)+1):null,mandatoryUntil:flexibleFrom,
    paid,booked,last12,planned12:planned,payments:[...payments].sort((a,b)=>String(b.date||'').localeCompare(String(a.date||''))),periods,due,missed,
    latestValue:latest,statements:sorted,audit:audits,valueGap:latest&&contract.asset?num(latest.value)-booked:null,projection,cover,stale,attention,
    benefitsText:contract.benefits,benefits:benefits.map(benefit=>describeBenefit(benefit,contract,today)),coInsured:[...new Set(benefits.map(benefit=>benefit.insured).filter(name=>name&&name!==contract.insured))]
  };
}

const LEVEL_ORDER={danger:0,warn:1,info:2};
function summarize(items){
  const counted=items.filter(item=>item.status==='active');
  const attention=items.flatMap(item=>item.attention).sort((a,b)=>LEVEL_ORDER[a.level]-LEVEL_ORDER[b.level]);
  return {
    planned12:counted.reduce((total,item)=>total+item.planned12,0),last12:items.reduce((total,item)=>total+item.last12,0),
    paid:items.reduce((total,item)=>total+item.paid,0),value:counted.filter(item=>item.latestValue).reduce((total,item)=>total+num(item.latestValue.value),0),
    fees:counted.filter(item=>item.fees!==null).reduce((total,item)=>total+item.fees,0),withStatement:counted.filter(item=>item.latestValue).length,
    activeCount:counted.length,attention
  };
}
// Báo cáo chi phí bảo hiểm: tiền đã đóng, số dư và chi phí công ty đã trừ theo hợp đồng, theo người và theo năm; kèm đối chiếu với cách ghi sổ trong Firefly.
function report(items){
  const rows=items.map(item=>({id:item.id,name:item.name,insured:item.insured,coInsured:item.coInsured,kind:item.kind,status:item.status,startDate:item.startDate,sumAssured:item.sumAssured,paid:item.paid,paidAtStatement:item.paidAtStatement,paidAfterStatement:item.paidAfterStatement,withdrawn:item.withdrawn,value:item.latestValue?num(item.latestValue.value):null,valueDate:item.latestValue?.asOf||null,fees:item.fees,feeShare:item.feeShare,feePerYear:item.feePerYear,years:item.years,expensed:item.expensed,booked:item.booked,bookGap:item.bookGap,recordedFees:item.recordedFees,coverYears:item.cover?item.cover.years:undefined,lapseDate:item.cover?.lapseDate||null,paymentCount:item.payments.filter(payment=>payment.found&&['premium','topup'].includes(payment.kind)).length}));
  const people=new Map(),years=new Map();
  for(const row of rows){
    if(!people.has(row.insured))people.set(row.insured,{insured:row.insured,paid:0,value:0,fees:0,withStatement:0,count:0});
    const entry=people.get(row.insured);entry.paid+=row.paid;entry.count+=1;if(row.value!==null){entry.value+=row.value;entry.fees+=row.fees||0;entry.withStatement+=1;entry.paidAtStatement=(entry.paidAtStatement||0)+row.paidAtStatement}
  }
  for(const item of items)for(const payment of item.payments){
    if(!payment.found||!['premium','topup'].includes(payment.kind)||!payment.date)continue;
    const year=payment.date.slice(0,4);if(!years.has(year))years.set(year,{year,total:0,byPerson:{}});
    const entry=years.get(year);entry.total+=num(payment.amount);entry.byPerson[item.insured]=(entry.byPerson[item.insured]||0)+num(payment.amount);
  }
  const withStatement=rows.filter(row=>row.value!==null&&row.status==='active');
  return {
    totals:{paid:rows.reduce((total,row)=>total+row.paid,0),value:withStatement.reduce((total,row)=>total+row.value,0),fees:withStatement.reduce((total,row)=>total+row.fees,0),paidWithStatement:withStatement.reduce((total,row)=>total+row.paidAtStatement,0)},
    contracts:rows,people:[...people.values()],years:[...years.values()].sort((a,b)=>a.year.localeCompare(b.year))
  };
}
// Đối chiếu số dư tài khoản Firefly với tổng giá vốn ghi sổ của các hợp đồng dùng tài khoản đó.
function reconcile(items,accountsOf){
  const groups=new Map();
  for(const item of items){
    if(!item.accountId)continue;
    const key=`${item.profileId}:${item.accountId}`;if(!groups.has(key))groups.set(key,{profileId:item.profileId,accountId:item.accountId,booked:0,contracts:[]});
    const group=groups.get(key);group.booked+=item.booked;group.contracts.push(item.id);
  }
  return [...groups.values()].map(group=>{const account=accountsOf(group.profileId).find(entry=>String(entry.id)===group.accountId);const balance=account?num(account.balance):null;return {...group,name:account?.name||null,balance,diff:balance===null?null:Math.round(balance-group.booked)}});
}

// Giao dịch có vẻ là phí bảo hiểm mà chưa gán hợp đồng nào: theo hạng mục nhóm bảo hiểm, tài khoản bảo hiểm, hoặc từ khóa trong diễn giải. Bỏ qua thu nhập và giao dịch vay/nợ.
const WORDS=/bảo hiểm|bao hiem|\baia\b|manulife|prudential|dai-?ichi|bảo việt|fwd|generali|chubb|hanwha|hanwa|shinhan/iu;
function candidates(transactions,linked,{config,accounts}){
  const insuranceCategories=new Set((config.categoryGroupDefaults?.insurance||[]).map(norm)),debtCategories=new Set((config.debtCategories||[]).map(norm));
  const insuranceAccounts=new Set(accounts.filter(item=>WORDS.test(item.name)).map(item=>String(item.id)));
  const result=[];
  for(const item of transactions){
    if(!['withdrawal','transfer'].includes(item.type)||linked.has(String(item.id))||debtCategories.has(norm(item.category)))continue;
    const toAccount=insuranceAccounts.has(String(item.destinationId)),fromAccount=insuranceAccounts.has(String(item.sourceId));
    if(!(insuranceCategories.has(norm(item.category))||toAccount||fromAccount||WORDS.test(item.description||'')))continue;
    const suggest=toAccount?'premium':fromAccount?(item.type==='withdrawal'?'fee':'withdraw'):'premium';
    result.push({id:String(item.id),date:day(item.date),amount:num(item.amount),type:item.type,description:item.description||'',category:item.category||'',sourceName:item.sourceName||'',destinationName:item.destinationName||'',suggest});
  }
  return result.sort((a,b)=>b.date.localeCompare(a.date));
}

module.exports={claimInput,limits,policyYear,attachClaims,claimChecks,LIMIT_TYPES,CLAIM_STATUSES,audit,report,KINDS,STATUSES,LINK_KINDS,PERIODS,DEFAULTS,BENEFIT_CATEGORIES,CHILD_FACTORS,settings,contractInput,valueInput,benefitInput,childFactor,describeBenefit,coverage,ageAt,monthsBetween,dueDates,mandatoryUntil,matchDues,project,describe,summarize,reconcile,candidates};
