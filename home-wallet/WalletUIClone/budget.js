'use strict';
// Ngân sách chung của nhóm (hồ sơ tổng hợp, ví dụ "Cả nhà"): hạn mức theo tháng cho tổng "Chi phí sinh hoạt" (scope 'living') và từng hạng mục cha ('cat:<tên>').
// Số đã chi tính tự động từ giao dịch chi thật của mọi hồ sơ thành viên (bỏ vay/nợ, góp vốn, chuyển nội bộ), không phải gán tay từng giao dịch.
// Hạn mức gợi ý = chi bình quân tháng của 12 tháng gần nhất đã kết thúc (bỏ tháng đột biến, xem baseline), làm tròn lên 100.000.
// Hạn mức theo năm có hai loại: (1) hạng mục chỉ đặt hạn mức năm ('yearly:<tên>', vd. Trang phục, Đồ công nghệ, Bảo hiểm: cả hạng mục chi không đều);
// (2) "Chi đột xuất" (scope 'big'): khoản bất thường trong hạng mục vốn chi đều mỗi tháng (từ ngưỡng, mặc định 10 triệu, trở lên; khớp từ khóa một lần/năm như
// lì xì, Tết, đăng kiểm; hoặc gắn thẻ "chi lớn năm"). Cả hai không tính vào ngân sách tháng.
const LIVING='living',CAT='cat:',BIG='big',THRESHOLD='threshold',BIG_DEFAULT=10_000_000;
const STEP=100_000,WARN_PERCENT=80,PACE_MIN_ELAPSED=0.2,PACE_TOLERANCE=1.05,MIN_CATEGORY_AVERAGE=50_000,SPIKE_RATIO=2,SPIKE_MIN_REGULAR_MONTHS=6;
// Nhóm hạng mục (Cài đặt › Nhóm hạng mục) không phải chi tiêu nên không đặt hạn mức năm được: đầu tư, khấu hao, vay/trả nợ.
// Hạng mục ngoài nhóm sinh hoạt (vd. Bảo hiểm) chỉ vào ngân sách khi được chọn theo dõi theo năm.
const NOT_SPENDING_GROUPS=new Set(['investment','depreciation','debt']);
const yearlyAllowed=group=>!NOT_SPENDING_GROUPS.has(group);
const catScope=name=>`${CAT}${name}`,yearlyScope=name=>`yearly:${name}`;
// Bảng đăng ký các loại "mục" lưu trong ngân sách của một nhóm (group_budgets: scope -> số). Thêm một loại mới = thêm một dòng ở đây;
// limit: số là hạn mức tiền; setting: số chỉ là cờ/cấu hình (ngưỡng, hạng mục luôn tính tháng, từ khóa) nên "đặt lại theo gợi ý" không xóa.
const SCOPE_KINDS={
  living:{exact:LIVING,limit:true},big:{exact:BIG,limit:true},
  threshold:{exact:THRESHOLD,setting:true},
  cat:{prefix:CAT,limit:true},member:{prefix:'member:',limit:true},
  // Hạng mục cha chỉ đặt hạn mức theo NĂM (vd. Trang phục: mua dồn dịp Tết, khuyến mãi): mọi khoản chi của hạng mục ra khỏi ngân sách tháng
  // và khỏi "Chi lớn một lần", gom riêng theo năm dương lịch. Số lưu là hạn mức cả năm.
  yearly:{prefix:'yearly:',limit:true},
  regular:{prefix:'regular:',setting:true},annual:{prefix:'annual:',setting:true}
};
function parseScope(scope){
  const text=String(scope||'');if(text.length>120)return null;
  for(const [kind,def] of Object.entries(SCOPE_KINDS)){
    if(def.exact&&text===def.exact)return {kind,key:'',...def};
    if(def.prefix&&text.startsWith(def.prefix)&&text.length>def.prefix.length)return {kind,key:text.slice(def.prefix.length),...def};
  }
  return null;
}
const isSetting=scope=>Boolean(parseScope(scope)?.setting);
// Chuẩn hóa để so từ khóa: chữ thường, bỏ dấu, dấu câu thành khoảng trắng. Khớp theo cụm từ nguyên vẹn ("tết" không dính vào chữ khác).
const plain=value=>String(value||'').toLowerCase().replace(/đ/g,'d').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim();
// Khoản chi "một lần trong năm" (lì xì, Tết, tất niên, đăng kiểm, gia hạn...): nhận ra bằng từ khóa trong diễn giải/hạng mục, do người dùng quản lý ở trang ngân sách.
function annualMatcher(keywords){
  const list=[...keywords].map(word=>({word,key:` ${plain(word)} `})).filter(item=>item.key.trim());
  return item=>{const text=` ${plain(`${item.description||''} ${item.subcategory||''} ${item.category||''} ${[].concat(item.tags||[]).join(' ')}`)} `;return list.find(entry=>text.includes(entry.key))?.word||''};
}
const scopeName=scope=>scope===LIVING?'Chi phí sinh hoạt':scope.startsWith(CAT)?scope.slice(CAT.length):scope;
const roundUp=value=>value>1?Math.ceil(value/STEP-1e-9)*STEP:0;

// Gom chi sinh hoạt thường xuyên theo tháng: months = Map tháng -> {total, categories: Map hạng mục cha -> {amount, members:{nhãn: số tiền}}, members:{...}};
// big = danh sách khoản chi từ ngưỡng trở lên (không nằm trong months).
// regular = Set hạng mục cha luôn tính vào ngân sách tháng dù khoản lớn (vd. Con cái: chi cho con là sinh hoạt đều đặn, không phải "một lần"). Mỗi dòng kèm ids (mã giao dịch) để mở lại lịch sử đúng các khoản.
// Lý do một khoản chi sinh hoạt là "chi lớn một lần" (không tính vào mức chi tháng), '' nếu là chi thường xuyên. Dùng chung cho ngân sách nhóm
// và báo cáo Tự do tài chính (health.js) để hai nơi tách chi lớn giống hệt nhau:
// rồi từ khóa một lần/năm, rồi số tiền từ ngưỡng trở lên (trừ hạng mục cha luôn tính tháng, regular).
function bigReason({item,name,amount,threshold=BIG_DEFAULT,regular=new Set(),annual=()=>''}){
  const keyword=annual(item);if(keyword)return `một lần/năm: ${keyword}`;
  return amount>=threshold&&!regular.has(name)?'khoản lớn':'';
}
// yearly = Set hạng mục cha theo dõi theo năm: mọi khoản chi của chúng vào danh sách yearly (không vào months, không vào big), kể cả hạng mục
// ngoài nhóm sinh hoạt như Bảo hiểm; hạng mục ngoài nhóm sinh hoạt không chọn theo năm thì không thuộc ngân sách.
function bucket({transactions,counted,groupOf,parentOf,threshold=BIG_DEFAULT,regular=new Set(),annual=()=>'',yearly=new Set()}){
  const months=new Map(),big=[],yearlyItems=[];
  for(const item of transactions){
    if(item.type!=='withdrawal'||!counted(item))continue;
    const group=groupOf(item.category||''),name=parentOf(item.category)||'Chưa phân loại',isYearly=yearly.has(name)&&yearlyAllowed(group);
    if(group!==LIVING&&!isYearly)continue;
    const month=String(item.date||'').slice(0,7),amount=Number(item.amount)||0;if(!month||!(amount>0))continue;
    const label=item.profileLabel||item.profileName||'';
    const key=`${item.id}:${item.journalId}`;
    if(isYearly){yearlyItems.push({id:item.id,key,date:String(item.date).slice(0,10),amount,description:item.description||'',category:name,subcategory:item.subcategory||'',member:label});continue}
    const reason=bigReason({item,name,amount,threshold,regular,annual});
    if(reason){big.push({id:item.id,key,date:String(item.date).slice(0,10),amount,description:item.description||'',category:name,subcategory:item.subcategory||'',member:label,reason});continue}
    const row=months.get(month)||{total:0,categories:new Map(),members:{},memberIds:{},ids:[]};row.ids.push(key);(row.memberIds[label]=row.memberIds[label]||[]).push(key);
    row.total+=amount;row.members[label]=(row.members[label]||0)+amount;
    const category=row.categories.get(name)||{amount:0,members:{},ids:[]};category.ids.push(key);category.amount+=amount;category.members[label]=(category.members[label]||0)+amount;row.categories.set(name,category);
    months.set(month,row);
  }
  return {months,big,yearly:yearlyItems};
}
const median=values=>{const sorted=[...values].sort((a,b)=>a-b),middle=sorted.length>>1;return sorted.length?(sorted.length%2?sorted[middle]:(sorted[middle-1]+sorted[middle])/2):0};
// Mức chi tháng "thường" của một dãy chi theo tháng. Sự kiện một năm một lần (Tết, đám cưới lớn...) làm bình quân phình lên nên bị bỏ ra:
// tối đa MỘT tháng, và chỉ khi hạng mục đều đặn (có chi từ 6 tháng khác trở lên) mà tháng đó vượt hơn 2 lần mức giữa của các tháng còn lại.
function baseline(amounts){
  const count=amounts.length||1,sum=amounts.reduce((total,value)=>total+value,0),raw=sum/count;
  if(amounts.length<3)return {average:raw,raw,spike:null};
  const top=amounts.reduce((best,value,index)=>value>amounts[best]?index:best,0),others=amounts.filter((_,index)=>index!==top),typical=median(others);
  if(others.filter(value=>value>0).length<SPIKE_MIN_REGULAR_MONTHS||!(typical>0)||amounts[top]<=SPIKE_RATIO*typical)return {average:raw,raw,spike:null};
  return {average:(sum-amounts[top])/others.length,raw,spike:{index:top,amount:amounts[top]}};
}
// Chi bình quân tháng trong danh sách tháng (tháng không có chi vẫn tính là 0), đã bỏ tháng đột biến của từng hạng mục.
// Trả {total (tổng mức thường các hạng mục), rawTotal (chưa bỏ gì), categories: Map tên -> mức thường, raw: Map tên -> bình quân thô, spikes: Map tên -> {month, amount},
// livingAverage/livingRaw/livingSpike: mức thường của TỔNG chi mỗi tháng (bỏ tối đa một tháng đột biến). Hạn mức tổng dùng số này vì mỗi hạng mục đột biến vào một tháng khác nhau,
// nên cộng mức thường từng hạng mục sẽ thấp hơn tổng chi một tháng bình thường và gây cảnh báo gần như mỗi tháng.}
function averages(buckets,months){
  const names=new Set();for(const month of months)for(const name of buckets.get(month)?.categories.keys()||[])names.add(name);
  const categories=new Map(),raw=new Map(),spikes=new Map();let total=0,rawTotal=0;
  for(const name of names){
    const result=baseline(months.map(month=>buckets.get(month)?.categories.get(name)?.amount||0));
    categories.set(name,result.average);raw.set(name,result.raw);total+=result.average;rawTotal+=result.raw;
    if(result.spike)spikes.set(name,{month:months[result.spike.index],amount:result.spike.amount});
  }
  const monthly=baseline(months.map(month=>buckets.get(month)?.total||0));
  return {total,rawTotal,categories,raw,spikes,livingAverage:monthly.average,livingRaw:monthly.raw,livingSpike:monthly.spike?{month:months[monthly.spike.index],amount:monthly.spike.amount}:null};
}
// Mức chi thường của từng thành viên (hồ sơ con) trong nhóm: cùng cách bỏ tối đa một tháng đột biến. Trả Map nhãn -> {average, raw, spike}.
function memberAverages(buckets,months){
  const labels=new Set();for(const month of months)for(const label of Object.keys(buckets.get(month)?.members||{}))labels.add(label);
  return new Map([...labels].map(label=>[label,baseline(months.map(month=>buckets.get(month)?.members?.[label]||0))]));
}
// Gợi ý hạn mức: tổng sinh hoạt làm tròn từ tổng bình quân; hạng mục chỉ gợi ý khi bình quân từ 50.000/tháng (bỏ các khoản lặt vặt).
function suggestions(average){
  const categories=new Map();
  for(const [name,amount] of average.categories)if(amount>=MIN_CATEGORY_AVERAGE)categories.set(catScope(name),roundUp(amount));
  return {living:roundUp(average.livingAverage),categories};
}
// Trạng thái một hạn mức. current = tháng đang diễn ra (có thể dự báo theo đà chi); day/days = ngày hôm nay và số ngày của tháng.
function status({limit,spent,current,day,days}){
  const percent=limit>0?spent/limit*100:0,elapsed=current?Math.min(1,day/days):1;
  const projected=current?(elapsed>=PACE_MIN_ELAPSED?spent/elapsed:null):spent;
  let level='none';
  if(limit>0){
    level=percent>=100?'over':percent>=WARN_PERCENT?'warn':(current&&projected!==null&&projected>limit*PACE_TOLERANCE)?'pace':'ok';
  }
  return {limit,spent,remaining:limit-spent,percent,projected,level};
}
// Khoản chi mới (amount) làm trạng thái đổi thế nào: dùng cho cảnh báo lúc nhập.
function after(base,amount,context){return {...status({...context,limit:base.limit,spent:base.spent+amount}),before:base.level,spentBefore:base.spent}}
const worst=levels=>['over','warn','pace','ok','none'].find(level=>levels.includes(level))||'none';
module.exports={LIVING,CAT,BIG,THRESHOLD,BIG_DEFAULT,yearlyAllowed,STEP,SCOPE_KINDS,parseScope,isSetting,plain,annualMatcher,bigReason,memberAverages,WARN_PERCENT,catScope,yearlyScope,scopeName,roundUp,bucket,baseline,averages,suggestions,status,after,worst};
