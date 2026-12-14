'use strict';
// Mục tiêu tài chính của một hồ sơ hoặc nhóm. Ba loại:
//   save     tiết kiệm đạt số tiền X trước ngày Y (mua nhà, xe, du lịch, học phí, quỹ khẩn cấp...). Tiền đã có = các khoản góp ghi tay + số dư các tài khoản gắn với mục tiêu.
//   debt     trả nợ xuống còn X (thường 0). Tiến độ = nợ lúc bắt đầu trừ nợ hiện tại của các khoản nợ gắn với mục tiêu.
//   networth tài sản ròng đạt X (độc lập tài chính). Tiến độ lấy thẳng từ tài sản ròng hiện tại.
//   lend     chuẩn bị đủ một khoản tiền để cho người khác vay/mượn trước một ngày (xoay vốn giúp người thân, bạn bè). Tiền đã chuẩn bị tính y hệt mục tiêu tiết kiệm; khi hoàn thành, ghi bút toán cho vay.
//   runway   số tháng sống được đạt X tháng (ví dụ quỹ khẩn cấp 6 tháng chi phí sinh hoạt). Số hiện tại lấy từ trang Sức khỏe theo nhóm tài sản chọn (tier). Mục tiêu và tiến độ tính bằng THÁNG;
//            số tiền cần góp mỗi tháng = số tháng còn thiếu × chi phí sinh hoạt trung bình mỗi tháng.
// Mô-đun thuần: không đọc Firefly hay SQLite. Dùng chung cho máy chủ (require) và trình duyệt (script.js đọc window.HomeWalletGoals), để công thức chỉ nằm một chỗ. Nhận số liệu đã tính sẵn và trả về tiến độ, số tiền cần góp mỗi tháng, ngày dự kiến đạt và tình trạng so với kế hoạch.
// Cách tính theo thông lệ của Firefly III (heo đất: tiền còn thiếu chia cho số tháng còn lại), YNAB (cần góp mỗi tháng) và Monarch (số tiền góp kế hoạch, lãi kỳ vọng, ngày dự kiến đạt, trạng thái vượt/đúng/chậm tiến độ).
const DAY=86400000,MONTH_DAYS=30.4375;
const PACE_WINDOW_DAYS=90,PACE_MIN_DAYS=14,MAX_YEARS=50,ROUND_STEP=1000;
// Tiến độ so với đường kế hoạch thẳng từ lúc bắt đầu đến hạn, đo bằng "số tháng góp": nhanh hơn từ 1 tháng là vượt, chậm hơn từ 1 tháng là chậm.
const AHEAD_MONTHS=1,BEHIND_MONTHS=-1;
const MILESTONES=[25,50,75,100];
const MAX_AMOUNT=1e13;

const KINDS={
  save:{label:'Tiết kiệm / mua sắm',hint:'Dành đủ một số tiền trước một ngày. Tiền đã có tính từ các khoản góp bạn ghi và số dư các tài khoản gắn với mục tiêu.'},
  lend:{label:'Cho người khác vay / mượn',hint:'Chuẩn bị đủ một khoản để cho người khác vay/mượn trước một ngày. Tiền đã chuẩn bị tính từ các khoản góp bạn ghi và số dư tài khoản gắn kèm, như mục tiêu tiết kiệm. Đến hạn bấm Hoàn thành để ghi bút toán cho vay.'},
  debt:{label:'Trả nợ',hint:'Giảm dư nợ các khoản vay xuống một mức. Tiến độ tự tính từ dư nợ trong Firefly.'},
  networth:{label:'Tài sản ròng',hint:'Đạt một mức tài sản ròng (tài sản trừ nợ). Số hiện tại lấy tự động từ trang Sức khỏe.'},
  // Ngừng tạo mới từ 16/11/2026: số tháng sống được là báo cáo (Báo cáo › Tự do tài chính, có mốc dài hạn), không góp thẳng vào được.
  // Giữ để mục tiêu cũ (đã lưu trữ) vẫn hiện đúng.
  runway:{label:'Số tháng sống được',retired:true,hint:'Không tạo mới: xem Báo cáo › Tự do tài chính và đặt mốc dài hạn ở đó.'}
};
// Nhóm tài sản tính số tháng sống được, đúng ba nhóm của trang Sức khỏe: nhóm 1 = thanh khoản + tiết kiệm, nhóm 2 = thêm đầu tư, nhóm 3 = toàn bộ tài sản ròng.
const TIERS={tier1:'Thanh khoản + tiết kiệm (quỹ khẩn cấp)',tier2:'Cả đầu tư (vàng, ngoại tệ, chứng khoán, bất động sản)',tier3:'Toàn bộ tài sản ròng'};
const MAX_MONTHS=600;
const COLORS=['blue','green','orange','purple','red','teal','pink','slate'];
const ICONS=['target','piggy-bank','handshake','house','car','plane','graduation-cap','heart','baby','gift','laptop','smartphone','briefcase','gem','shopping-bag','life-buoy','sunset','sprout','rocket','umbrella','stethoscope','hand-coins','landmark','trophy','flag','wallet','coins','banknote','bike','wrench'];
const DEFAULT_ICON={save:'target',lend:'handshake',debt:'hand-coins',networth:'landmark',runway:'life-buoy'},DEFAULT_COLOR={save:'blue',lend:'teal',debt:'orange',networth:'purple',runway:'red'};
// Hai loại tiền đã có đến từ khoản góp ghi tay và tài khoản gắn kèm (tiết kiệm/mua sắm và chuẩn bị cho vay) dùng chung cách tính.
const SAVING_KINDS=new Set(['save','lend']);
const isSaving=kind=>SAVING_KINDS.has(kind);
// Mẫu gợi ý khi tạo mục tiêu. months: quỹ khẩn cấp tính theo số tháng chi phí sinh hoạt (số tiền điền sẵn ở giao diện).
const PRESETS=[
  {key:'emergency',kind:'save',name:'Quỹ khẩn cấp',icon:'life-buoy',color:'red',months:6,hint:'Thường 3–6 tháng chi phí sinh hoạt, giữ ở nơi rút được ngay.'},
  {key:'home',kind:'save',name:'Mua nhà',icon:'house',color:'blue',hint:'Tiền đặt cọc hoặc trả trước.'},
  {key:'car',kind:'save',name:'Mua xe',icon:'car',color:'teal'},
  {key:'travel',kind:'save',name:'Du lịch',icon:'plane',color:'orange'},
  {key:'education',kind:'save',name:'Học phí cho con',icon:'graduation-cap',color:'purple'},
  {key:'wedding',kind:'save',name:'Cưới hỏi',icon:'heart',color:'pink'},
  {key:'gadget',kind:'save',name:'Mua sắm lớn',icon:'shopping-bag',color:'slate'},
  {key:'retire',kind:'save',name:'Hưu trí',icon:'sunset',color:'green'},
  {key:'lend',kind:'lend',name:'Cho người khác vay',icon:'handshake',color:'teal',hint:'Chuẩn bị số tiền định cho vay/mượn; đến hạn hoàn thành thì ghi bút toán cho vay.'},
  {key:'debt',kind:'debt',name:'Trả hết nợ',icon:'hand-coins',color:'orange'},
  {key:'networth',kind:'networth',name:'Tài sản ròng',icon:'landmark',color:'purple'}
];
// covered / short: chỉ cho mục tiêu KHÔNG góp đều (không có đường kế hoạch góp để so "vượt/chậm"): số đang có tự tăng theo lãi / tăng giá kỳ vọng có đủ khi tới hạn không.
const STATUS_LABELS={covered:'Tự đủ khi tới hạn',short:'Còn thiếu khi tới hạn',ahead:'Vượt tiến độ',on_track:'Đúng tiến độ',behind:'Chậm tiến độ',overdue:'Quá hạn',open:'Không đặt hạn',achieved:'Đã đạt mục tiêu',done:'Hoàn thành',paused:'Tạm dừng',archived:'Lưu trữ'};

const bad=message=>Object.assign(new Error(message),{status:400});
const num=value=>Number.isFinite(Number(value))?Number(value):0;
const sum=values=>values.reduce((total,value)=>total+num(value),0);
const clamp=(value,low,high)=>Math.min(high,Math.max(low,value));
const roundUp=value=>value>0?Math.ceil(value/ROUND_STEP-1e-9)*ROUND_STEP:0;

// ----- Ngày -----
const isDay=value=>{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(String(value||'')))return false;
  const date=new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime())&&date.toISOString().slice(0,10)===value;
};
const toMs=day=>Date.parse(`${day}T00:00:00Z`);
const dayDiff=(from,to)=>Math.round((toMs(to)-toMs(from))/DAY);
const addDays=(day,days)=>new Date(toMs(day)+days*DAY).toISOString().slice(0,10);
function addMonths(day,months){
  const [year,month,date]=day.split('-').map(Number),total=year*12+(month-1)+months,y=Math.floor(total/12),m=total%12;
  const last=new Date(Date.UTC(y,m+1,0)).getUTCDate();
  return `${String(y).padStart(4,'0')}-${String(m+1).padStart(2,'0')}-${String(Math.min(date,last)).padStart(2,'0')}`;
}

// ----- Lạm phát: các mốc cấu hình CHUNG trong Cài đặt, mục tiêu chỉ chọn có tính hay không (mọi mục tiêu cùng một giả định) -----
// steps: [{from: năm, rate: %/năm}] tăng dần theo năm. Mỗi mốc áp dụng từ 1/1 của năm đó tới mốc kế tiếp; các năm trước mốc đầu dùng mức của mốc đầu.
const INFLATION_MAX_STEPS=20,INFLATION_MAX_RATE=30;
function cleanInflationSteps(raw){
  if(!Array.isArray(raw))throw bad('Danh sách mốc lạm phát không hợp lệ.');
  if(raw.length>INFLATION_MAX_STEPS)throw bad(`Tối đa ${INFLATION_MAX_STEPS} mốc lạm phát.`);
  const seen=new Set(),steps=[];
  for(const item of raw){
    const from=Math.round(Number(item?.from)),rate=Math.round(Number(item?.rate)*100)/100;
    if(!Number.isInteger(from)||from<2000||from>2100)throw bad('Năm của mốc lạm phát phải từ 2000 đến 2100.');
    if(!Number.isFinite(rate)||rate<0||rate>INFLATION_MAX_RATE)throw bad(`Lạm phát phải từ 0 đến ${INFLATION_MAX_RATE} %/năm.`);
    if(seen.has(from))throw bad(`Năm ${from} có hai mốc lạm phát.`);
    seen.add(from);steps.push({from,rate});
  }
  return steps.sort((a,b)=>a.from-b.from);
}
function inflationRateFor(steps,year){let rate=steps[0].rate;for(const step of steps)if(step.from<=year)rate=step.rate;return rate}
// Hệ số giá từ ngày `from` tới ngày `to`: ghép từng đoạn trong năm theo mức lạm phát của năm đó. Không có mốc thì 1.
function inflationFactor(steps,from,to){
  if(!steps?.length||!isDay(from)||!isDay(to)||to<=from)return 1;
  let factor=1,cursor=from;
  while(cursor<to){
    const year=Number(cursor.slice(0,4)),next=`${String(year+1).padStart(4,'0')}-01-01`,end=next<to?next:to;
    factor*=Math.pow(1+inflationRateFor(steps,year)/100,dayDiff(cursor,end)/365);cursor=end;
  }
  return factor;
}
// Mức bình quân %/năm tương đương của hệ số trên cả đoạn (để nói gọn "bình quân 4,2%/năm").
const averageInflation=(steps,from,to)=>{const days=isDay(from)&&isDay(to)?dayDiff(from,to):0;return days>0?Math.round((Math.pow(inflationFactor(steps,from,to),365/days)-1)*10000)/100:null};
// Số tiền mục tiêu tiết kiệm theo giá lúc đạt: số tiền người dùng nhập là giá ở ngày làm mốc (priceDate, mặc định ngày bắt đầu), nhân hệ số lạm phát theo các mốc tới hạn.
// Chỉ khi mục tiêu bật "Tính lạm phát" (goal.inflation). Các loại khác không điều chỉnh. Làm tròn đến nghìn đồng cho gọn.
function inflatedTarget(goal,steps){
  const base=num(goal.target);
  if(goal.kind!=='save'||!goal.inflation||!steps?.length||!isDay(goal.targetDate))return base;
  const from=isDay(goal.priceDate)?goal.priceDate:isDay(goal.startDate)?goal.startDate:null;
  if(!from||goal.targetDate<=from)return base;
  return Math.round(base*inflationFactor(steps,from,goal.targetDate)/ROUND_STEP)*ROUND_STEP;
}

// ----- Toán tài chính (góp cuối mỗi tháng, lãi kỳ vọng ghép theo tháng) -----
const monthlyRate=annualPercent=>Math.max(0,num(annualPercent))/100/12;
// Số tháng để đi từ current đến goal khi góp monthly mỗi tháng. Infinity nếu không bao giờ tới.
// signed=false (mục tiêu tiết kiệm): số dư âm coi như 0. signed=true (trả nợ, tài sản ròng, số tháng sống được): đại lượng có thể âm thật nên đi từ đúng giá trị âm đó.
function monthsToReach(current,goal,monthly,annualPercent=0,signed=false){
  if(current>=goal)return 0;
  const rate=monthlyRate(annualPercent),have=signed?current:Math.max(current,0),pay=Math.max(monthly,0);
  if(rate===0)return pay>0?(goal-have)/pay:Infinity;
  const top=goal*rate+pay,bottom=have*rate+pay;
  if(top<=0||bottom<=0)return Infinity;
  return Math.log(top/bottom)/Math.log(1+rate);
}
// Số tiền cần góp mỗi tháng để đủ goal sau `months` tháng (làm tròn lên số nguyên tháng, ít nhất 1).
function requiredMonthly(current,goal,months,annualPercent=0,signed=false){
  if(current>=goal)return 0;
  const count=Math.max(1,Math.ceil(months-1e-9)),rate=monthlyRate(annualPercent),have=signed?current:Math.max(current,0);
  if(rate===0)return (goal-have)/count;
  const growth=Math.pow(1+rate,count),need=goal-have*growth;
  return need<=0?0:need*rate/(growth-1);
}
function projection(current,goal,monthly,annualPercent,today,signed=false){
  const months=monthsToReach(current,goal,monthly,annualPercent,signed);
  if(!Number.isFinite(months)||months>MAX_YEARS*12)return {monthly,months:null,date:null};
  return {monthly,months,date:addDays(today,Math.round(months*MONTH_DAYS))};
}

// ----- Lịch sử tiến độ -----
const startOnScale=goal=>goal.kind==='debt'?0:num(goal.startValue);
// Chuỗi (ngày, giá trị) của đại lượng "đã có/đã trả". Mục tiêu chỉ gồm khoản góp ghi tay thì dựng đúng từ các khoản góp; còn lại dùng ảnh chụp mỗi ngày mở xem.
function buildSeries({goal,entries,snapshots,current,today}){
  const points=new Map();
  const manualOnly=isSaving(goal.kind)&&!(goal.links||[]).length;
  if(manualOnly){
    const sorted=[...entries].filter(entry=>isDay(entry.date)).sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:0);
    let running=0;
    for(const entry of sorted){running+=num(entry.amount);points.set(entry.date,running)}
    if(isDay(goal.startDate)){const before=sorted.filter(entry=>entry.date<=goal.startDate).reduce((total,entry)=>total+num(entry.amount),0);points.set(goal.startDate,before)}
  }else{
    for(const row of snapshots)if(isDay(row.day))points.set(row.day,num(row.amount));
    if(isDay(goal.startDate)&&!points.has(goal.startDate))points.set(goal.startDate,startOnScale(goal));
  }
  points.set(today,current);
  return [...points.entries()].filter(([day])=>day<=today).sort((a,b)=>a[0]<b[0]?-1:1).map(([day,value])=>({day,value}));
}
function valueAt(series,day){let value=series[0].value;for(const point of series){if(point.day<=day)value=point.value;else break}return value}
// Đà thực tế mỗi tháng trong tối đa 90 ngày gần nhất; null nếu chưa đủ 14 ngày dữ liệu.
function paceOf(series,current,today){
  if(series.length<2)return null;
  const start=addDays(today,-PACE_WINDOW_DAYS),from=series[0].day>start?series[0].day:start,days=dayDiff(from,today);
  if(days<PACE_MIN_DAYS)return null;
  return (current-valueAt(series,from))/(days/MONTH_DAYS);
}

// ----- Bóc tách chi phí: căn cứ cho số tiền mục tiêu -----
// Mục tiêu tiết kiệm có thể kèm bảng bóc tách (goal.breakdown): số tiền mục tiêu và hạn KHÔNG nhập tay mà tính từ bảng.
// breakdown = {baseYear: năm của giá hôm nay, contingency: % dự phòng trên tổng,
//   stages: [{name, start: 'YYYY-MM' (tháng chi khoản đầu tiên), years: số năm (1 = chi một lần), note, items: [{name, amount: đồng MỖI NĂM theo giá năm gốc, rate}]}],
//   params: [{label, value}] giả định gốc của tệp (năm sinh của con...), chỉ để hiển thị, source: {file, method: template|ai|manual, model, at},
//   fundBy: 'YYYY-MM-DD' hạn GÓP XONG (= "Hạn hoàn thành" của mục tiêu) nếu muốn góp xong trước lần chi cuối, vd. trước khi con vào đại học hoặc trước khi nghỉ hưu;
//     sau hạn đó không góp nữa, quỹ (vẫn sinh lãi) tự chi các khoản còn lại. Không đặt = góp tới lần chi cuối}.
// Mức tăng giá KHÔNG đặt theo từng mục tiêu: mỗi khoản chi chỉ CHỌN một mức chung của hệ thống (Cài đặt › Lạm phát), giống cách mục tiêu thường chỉ bật/tắt "Tính lạm phát":
//   rate = 'inflation' lạm phát chung (các mốc %/năm theo năm), = id một mức tăng giá riêng dùng chung (vd. "Học phí đại học" 8%/năm), = '' không tăng giá.
//   growth = {steps (mốc lạm phát), indices (mức tăng giá riêng)} đọc từ Cài đặt, truyền vào mọi phép tính; đổi Cài đặt thì mọi bảng tự tính lại.
// Mỗi giai đoạn chi mỗi năm một lần vào tháng bắt đầu (năm thứ k: start + k năm); khoản chi năm Y = amount × hệ số tăng giá từ năm gốc tới năm Y, cộng thêm % dự phòng.
// Tiền đang chờ chi được đầu tư theo lãi kỳ vọng của mục tiêu: số cần góp mỗi tháng là mức góp nhỏ nhất để quỹ không lần nào thiếu tiền chi, tính tới khoản chi cuối.
const GENERAL_RATE='inflation';
const BREAKDOWN_LIMITS={stages:30,items:25,params:30,years:50,indices:20};
const BREAKDOWN_MONTH=/^\d{4}-(0[1-9]|1[0-2])$/;
const monthOffset=(today,month)=>{const [ty,tm]=String(today).slice(0,7).split('-').map(Number),[y,m]=String(month).slice(0,7).split('-').map(Number);return (y-ty)*12+(m-tm)};
const monthAfter=(month,add)=>{const [y,m]=month.split('-').map(Number),index=y*12+(m-1)+add;return `${Math.floor(index/12)}-${String(index%12+1).padStart(2,'0')}`};
const plainLabel=text=>String(text??'').normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').toLowerCase().replace(/\s+/g,' ').trim();
// Tên mục tiêu trong tệp nhập khớp ĐÚNG một mục tiêu có sẵn (không phân biệt hoa thường/dấu) → trả về mục tiêu đó; không khớp hoặc khớp nhiều → null (không đoán).
function matchGoalByName(goals,name){
  const key=plainLabel(name);if(!key)return null;
  const hits=(goals||[]).filter(goal=>plainLabel(goal?.name)===key);
  return hits.length===1?hits[0]:null;
}
// Ghi chú giả định của bảng (params) KHÔNG tham gia phép tính. Dòng nào thực ra là thông số tính (năm gốc, dự phòng, lãi đầu tư, đã tích lũy, mức tăng giá / lạm phát)
// thì đã có ô riêng lấy giá trị thật (bảng, hộp Sửa mục tiêu, Cài đặt › Lạm phát): bỏ khỏi ghi chú để không còn một con số chết dễ lệch với số đang tính.
const CALC_PARAM_PREFIXES=['nam goc','du phong','lai suat','lai dau tu','lai ky vong','da tich luy','da co','tang gia','lam phat','tang hoc phi','muc tang'];
const isCalcParam=label=>{const key=plainLabel(label);return CALC_PARAM_PREFIXES.some(prefix=>key.startsWith(prefix))||/%\s*\/\s*nam/.test(key)};
const slugId=text=>plainLabel(text).replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,24)||'muc';
// Mức tăng giá riêng dùng chung (Cài đặt › Lạm phát): [{id, label, rate %/năm}] — cho loại chi tăng khác lạm phát chung (học phí đại học, giá nhà...).
function cleanPriceIndices(raw){
  if(raw===undefined||raw===null)return [];
  if(!Array.isArray(raw))throw bad('Danh sách mức tăng giá riêng không hợp lệ.');
  if(raw.length>BREAKDOWN_LIMITS.indices)throw bad(`Tối đa ${BREAKDOWN_LIMITS.indices} mức tăng giá riêng.`);
  const ids=new Set(),labels=new Set();
  return raw.map((item,index)=>{
    const label=String(item?.label??'').replace(/\s+/g,' ').trim().slice(0,80),rate=Math.round(Number(item?.rate)*100)/100;
    if(!label)throw bad(`Mức tăng giá riêng thứ ${index+1}: thiếu tên.`);
    if(plainLabel(label)==='lam phat chung')throw bad('“Lạm phát chung” là các mốc ở trên, không đặt thành mức riêng.');
    if(labels.has(plainLabel(label)))throw bad(`Mức tăng giá “${label}” bị trùng tên.`);
    if(!Number.isFinite(rate)||rate<-20||rate>INFLATION_MAX_RATE*2)throw bad(`Mức tăng giá “${label}” phải từ −20 đến ${INFLATION_MAX_RATE*2} %/năm.`);
    let id=/^[a-z0-9_-]{1,24}$/.test(String(item?.id||''))&&item.id!==GENERAL_RATE?String(item.id):slugId(label);
    while(ids.has(id)||id===GENERAL_RATE)id=`${id.slice(0,22)}-${index+1}`;
    ids.add(id);labels.add(plainLabel(label));
    return {id,label,rate};
  });
}
// Hệ số lạm phát chung theo NĂM từ năm gốc tới năm chi: nhân (1 + mức của từng năm). Chưa có mốc thì 1 (không tăng).
function yearsFactor(steps,from,to){
  if(!steps?.length||from===to)return 1;
  let factor=1;
  for(let year=Math.min(from,to);year<Math.max(from,to);year++)factor*=1+inflationRateFor(steps,year)/100;
  return to>from?factor:1/factor;
}
const growthIndex=(rate,growth)=>(growth?.indices||[]).find(item=>item.id===rate)||null;
// Hệ số tăng giá của một khoản chi: lạm phát chung, một mức riêng, hoặc không tăng. Mức riêng không còn trong Cài đặt thì tính như lạm phát chung.
function growthFactor(rate,growth,baseYear,year){
  if(rate==='')return 1;
  const index=rate===GENERAL_RATE?null:growthIndex(rate,growth);
  return index?Math.pow(1+index.rate/100,year-baseYear):yearsFactor(growth?.steps,baseYear,year);
}
const stepsText=steps=>steps?.length?steps.map(step=>`${step.rate}%/năm từ ${step.from}`).join(', '):'chưa đặt mốc';
function rateInfo(rate,growth){
  if(rate==='')return {label:'Không tăng giá',text:'0%'};
  const index=rate===GENERAL_RATE?null:growthIndex(rate,growth);
  if(index)return {label:index.label,text:`${index.rate}%/năm`};
  return {label:'Lạm phát chung',text:stepsText(growth?.steps),missing:rate!==GENERAL_RATE};
}
// indices: danh sách mức riêng hiện có để kiểm id (máy chủ truyền từ Cài đặt); null = không kiểm.
function cleanBreakdown(input,{indices=null}={}){
  if(input===null||input===undefined||input==='')return null;
  if(typeof input!=='object'||Array.isArray(input))throw bad('Bảng bóc tách không hợp lệ.');
  const text=(value,max)=>String(value??'').replace(/\s+/g,' ').trim().slice(0,max);
  const baseYear=Math.round(Number(input.baseYear));
  if(!Number.isInteger(baseYear)||baseYear<2000||baseYear>2100)throw bad('Năm gốc (năm của giá hôm nay) phải từ 2000 đến 2100.');
  const contingency=input.contingency===''||input.contingency===undefined||input.contingency===null?0:Math.round(Number(input.contingency)*100)/100;
  if(!Number.isFinite(contingency)||contingency<0||contingency>100)throw bad('Dự phòng phát sinh phải từ 0 đến 100%.');
  const known=indices?new Set(indices.map(item=>item.id)):null;
  const rawStages=Array.isArray(input.stages)?input.stages:[];
  if(!rawStages.length)throw bad('Bảng bóc tách cần ít nhất một giai đoạn chi.');
  if(rawStages.length>BREAKDOWN_LIMITS.stages)throw bad(`Tối đa ${BREAKDOWN_LIMITS.stages} giai đoạn.`);
  const stages=rawStages.map((stage,index)=>{
    const name=text(stage?.name,80);
    if(!name)throw bad(`Giai đoạn thứ ${index+1}: thiếu tên.`);
    const start=String(stage?.start||'');
    if(!BREAKDOWN_MONTH.test(start)||start<'2000-01'||start>'2100-12')throw bad(`Giai đoạn “${name}”: tháng bắt đầu chi không hợp lệ.`);
    const years=Math.round(Number(stage?.years));
    if(!Number.isInteger(years)||years<1||years>BREAKDOWN_LIMITS.years)throw bad(`Giai đoạn “${name}”: số năm phải từ 1 đến ${BREAKDOWN_LIMITS.years}.`);
    const rawItems=Array.isArray(stage?.items)?stage.items:[];
    if(rawItems.length>BREAKDOWN_LIMITS.items)throw bad(`Giai đoạn “${name}”: tối đa ${BREAKDOWN_LIMITS.items} khoản chi.`);
    const items=rawItems.map((item,itemIndex)=>{
      const itemName=text(item?.name,80);
      if(!itemName)throw bad(`Giai đoạn “${name}”, khoản thứ ${itemIndex+1}: thiếu tên.`);
      const amount=Math.round(Number(item?.amount));
      if(!Number.isFinite(amount)||amount<0||amount>1e12)throw bad(`“${name} · ${itemName}”: số tiền không hợp lệ.`);
      // Không ghi mức thì theo lạm phát chung; '' là chủ động chọn không tăng giá.
      const rate=item?.rate===undefined||item?.rate===null?GENERAL_RATE:String(item.rate).slice(0,24);
      if(rate&&rate!==GENERAL_RATE&&known&&!known.has(rate))throw bad(`“${name} · ${itemName}”: mức tăng giá riêng này không có trong Cài đặt › Lạm phát.`);
      return {name:itemName,amount,rate,...(text(item?.note,200)?{note:text(item.note,200)}:{})};
    });
    return {name,start,years,note:text(stage?.note,500),items};
  });
  if(!stages.some(stage=>stage.items.some(item=>item.amount>0)))throw bad('Bảng bóc tách chưa có khoản chi nào lớn hơn 0.');
  const params=(Array.isArray(input.params)?input.params:[]).slice(0,BREAKDOWN_LIMITS.params).map(item=>({label:text(item?.label,80),value:text(item?.value,120)})).filter(item=>item.label&&!isCalcParam(item.label));
  const source=input.source&&typeof input.source==='object'?{file:text(input.source.file,120),method:['template','ai','manual'].includes(input.source.method)?input.source.method:'manual',model:text(input.source.model,80),at:isDay(input.source.at)?input.source.at:''}:null;
  const fundBy=isDay(String(input.fundBy||''))?String(input.fundBy):null;
  return {baseYear,contingency,stages,params,...(source?{source}:{}),...(fundBy?{fundBy}:{})};
}
// Các mức riêng một bảng đang dùng (để Cài đặt chặn xóa mức đang dùng).
const breakdownRateIds=breakdown=>new Set((breakdown?.stages||[]).flatMap(stage=>stage.items.map(item=>item.rate)).filter(rate=>rate&&rate!==GENERAL_RATE));
// Lịch chi theo tháng: [{month, year, stage (chỉ số), base (giá năm gốc), nominal (đã tăng giá), amount (cộng dự phòng)}], xếp theo tháng.
function breakdownSchedule(breakdown,growth={}){
  const extra=1+num(breakdown.contingency)/100,out=[];
  breakdown.stages.forEach((stage,stageIndex)=>{
    for(let k=0;k<stage.years;k++){
      const month=monthAfter(stage.start,12*k),year=Number(month.slice(0,4));
      let base=0,nominal=0;
      for(const item of stage.items){base+=num(item.amount);nominal+=num(item.amount)*growthFactor(item.rate,growth,breakdown.baseYear,year)}
      out.push({month,year,stage:stageIndex,base,nominal,amount:nominal*extra});
    }
  });
  return out.sort((a,b)=>a.month<b.month?-1:a.month>b.month?1:a.stage-b.stage);
}
// Số tiền mục tiêu và hạn suy ra từ bảng: tổng chi đã tăng giá + dự phòng (làm tròn lên nghìn đồng); hạn = ngày 1 của tháng chi khoản cuối.
// Số tiền lưu trong goals.target chỉ là ảnh chụp lúc lưu; trang mục tiêu luôn tính lại theo Cài đặt hiện tại (breakdownPlan).
function breakdownGoalFields(breakdown,growth={}){
  const schedule=breakdownSchedule(breakdown,growth);
  return {target:roundUp(sum(schedule.map(payment=>payment.amount))),targetDate:`${schedule.at(-1).month}-01`,firstMonth:schedule[0].month,lastMonth:schedule.at(-1).month};
}
// Quỹ chạy theo tháng từ tháng này (t = 0) tới khoản chi cuối: cuối mỗi tháng t ≥ 1 sinh lãi rồi nhận khoản góp, khoản chi rơi vào tháng nào thì trừ ngay tháng đó.
// Thiếu tiền ở tháng nào thì ghi phần thiếu và quỹ về 0 (coi như phải xoay khoản khác bù).
// stopAt: tháng cuối cùng còn góp (hạn góp xong); sau đó quỹ chỉ sinh lãi và chi.
function simulateFund({current,payments,monthly,annualPercent,stopAt=Infinity}){
  const rate=monthlyRate(annualPercent),last=payments.length?payments.at(-1).offset:0,byMonth=new Map();
  for(const payment of payments)byMonth.set(payment.offset,(byMonth.get(payment.offset)||0)+payment.amount);
  let balance=Math.max(num(current),0),short=0,shortNow=0,first=null;const series=[];
  for(let t=0;t<=last;t++){
    if(t>0)balance=balance*(1+rate)+(t<=stopAt?monthly:0);
    balance-=byMonth.get(t)||0;
    if(balance<-0.5){if(t===0)shortNow+=-balance;else{short+=-balance;if(first===null)first=t}balance=0}
    series.push(balance);
  }
  return {short,shortNow,first,end:balance,series};
}
function breakdownPlan(breakdown,{today,annualRate=0,current=0,monthlyPlan=0,growth={},fundBy=breakdown.fundBy}={}){
  const schedule=breakdownSchedule(breakdown,growth),extra=num(breakdown.contingency)/100;
  // Hạn góp xong chỉ có nghĩa khi trước tháng chi cuối; từ đó trở đi không góp nữa.
  const fundMonth=isDay(String(fundBy||''))&&String(fundBy).slice(0,7)<schedule.at(-1).month?String(fundBy).slice(0,7):null;
  const thisMonth=String(today).slice(0,7),stopAt=fundMonth?monthOffset(today,fundMonth):Infinity,future=schedule.filter(payment=>payment.month>=thisMonth).map(payment=>({...payment,offset:monthOffset(today,payment.month)}));
  const base=sum(schedule.map(payment=>payment.base)),nominal=sum(schedule.map(payment=>payment.nominal)),target=roundUp(nominal*(1+extra));
  const stages=breakdown.stages.map((stage,index)=>{
    const own=schedule.filter(payment=>payment.stage===index),stageNominal=sum(own.map(payment=>payment.nominal));
    const items=stage.items.map(item=>{
      const info=rateInfo(item.rate,growth),itemNominal=sum(own.map(payment=>num(item.amount)*growthFactor(item.rate,growth,breakdown.baseYear,payment.year)));
      return {name:item.name,amount:item.amount,rate:item.rate,rateLabel:info.label,rateText:info.text,rateMissing:Boolean(info.missing),base:num(item.amount)*stage.years,nominal:itemNominal,note:item.note||''};
    });
    return {index,name:stage.name,note:stage.note,start:stage.start,end:own.at(-1).month,years:stage.years,perYear:sum(stage.items.map(item=>item.amount)),base:sum(own.map(payment=>payment.base)),nominal:stageNominal,amount:stageNominal*(1+extra),share:nominal>0?stageNominal/nominal*100:0,past:own.every(payment=>payment.month<thisMonth),items};
  });
  const years=[...new Set(schedule.map(payment=>payment.year))].map(year=>{const rows=schedule.filter(payment=>payment.year===year);return {year,amount:sum(rows.map(payment=>payment.amount)),byStage:breakdown.stages.map((_,index)=>sum(rows.filter(payment=>payment.stage===index).map(payment=>payment.amount)))}});
  const futureAmount=sum(future.map(payment=>payment.amount)),have=Math.max(num(current),0),rate=num(annualRate);
  const idle=future.length?simulateFund({current:have,payments:future,monthly:0,annualPercent:rate}):null;
  // Mức góp đều nhỏ nhất để không thiếu tiền ở tháng nào từ tháng sau trở đi (khoản chi rơi đúng tháng này thì góp không kịp: báo riêng shortNow).
  // Có hạn góp xong: chỉ góp tới hạn đó. Hạn đã qua thì không còn góp được (required = null nếu quỹ không đủ).
  let required=0;
  if(idle&&idle.short>0.5){
    if(stopAt<1)required=null;
    else{
      let low=0,high=futureAmount*Math.max(1,future.length);
      for(let step=0;step<80;step++){const middle=(low+high)/2;if(simulateFund({current:have,payments:future,monthly:middle,annualPercent:rate,stopAt}).short>0.5)low=middle;else high=middle}
      required=roundUp(high);
    }
  }
  // Lịch góp giảm dần: mức đều nhỏ nhất chỉ cần giữ tới lần chi "chặn" (lần chi làm quỹ về gần 0), sau đó tính lại cho phần còn lại.
  // Ví dụ mua xe 2028 rồi nuôi xe tới 2031: góp nhiều tới lúc mua, sau đó chỉ cần góp ít. Bậc đầu luôn bằng `required`.
  const steps=[];
  if(required>0&&fundMonth)steps.push({monthly:required,until:fundMonth});
  else if(required>0){
    let at=0,balance=Math.max(have-sum(future.filter(payment=>payment.offset===0).map(payment=>payment.amount)),0);
    while(steps.length<12){
      const rest=future.filter(payment=>payment.offset>at).map(payment=>({...payment,offset:payment.offset-at}));
      if(!rest.length)break;
      const run=monthly=>simulateFund({current:balance,payments:rest,monthly,annualPercent:rate});
      if(run(0).short<=0.5)break;
      let low=0,high=sum(rest.map(payment=>payment.amount));
      for(let step=0;step<60;step++){const middle=(low+high)/2;if(run(middle).short>0.5)low=middle;else high=middle}
      const monthly=roundUp(high),sim=run(monthly),lowest=Math.min(...rest.map(payment=>sim.series[payment.offset]));
      // Lần chi chặn: số dư sau lần chi thấp nhất (sai số do làm tròn mức góp lên nghìn đồng), lấy lần muộn nhất.
      const binding=[...rest].reverse().find(payment=>sim.series[payment.offset]<=lowest+ROUND_STEP*payment.offset*1.5+1)||rest.at(-1);
      steps.push({monthly,until:monthAfter(thisMonth,at+binding.offset)});
      balance=sim.series[binding.offset];at+=binding.offset;
    }
  }
  const plan=num(monthlyPlan)>0&&future.length?simulateFund({current:have,payments:future,monthly:num(monthlyPlan),annualPercent:rate,stopAt}):null;
  const firstShort=sim=>sim&&sim.first!==null?(()=>{const payment=future.find(item=>item.offset>=sim.first);return payment?{month:payment.month,stage:breakdown.stages[payment.stage]?.name||''}:null})():null;
  // Cần có ngay hôm nay: giá trị hiện tại của các khoản chi còn lại theo lãi kỳ vọng, trừ số đang có.
  const presentValue=sum(future.map(payment=>payment.amount/Math.pow(1+monthlyRate(rate),payment.offset)));
  // Các mức tăng giá bảng đang dùng (đọc từ Cài đặt), để trang mục tiêu ghi rõ căn cứ.
  const used=new Set(breakdown.stages.flatMap(stage=>stage.items.filter(item=>item.amount>0).map(item=>item.rate)));
  const usesInflation=[...used].some(rate=>rate===GENERAL_RATE||(rate&&!growthIndex(rate,growth)));
  return {
    baseYear:breakdown.baseYear,contingencyPct:num(breakdown.contingency),annualRate:rate,
    totals:{base,growth:nominal-base,contingency:target-nominal,target,nominal},
    firstMonth:schedule[0].month,lastMonth:schedule.at(-1).month,paymentCount:schedule.length,fundBy:fundMonth,fundByPassed:Boolean(fundMonth)&&stopAt<1,
    stages,years,
    growth:{inflation:usesInflation?{steps:growth?.steps||[],text:stepsText(growth?.steps),missing:!growth?.steps?.length}:null,indices:(growth?.indices||[]).filter(item=>used.has(item.id)),unknown:[...used].filter(rate=>rate&&rate!==GENERAL_RATE&&!growthIndex(rate,growth))},
    future:{amount:futureAmount,count:future.length,next:future[0]?{month:future[0].month,stage:breakdown.stages[future[0].stage]?.name||'',amount:future[0].amount}:null,pastCount:schedule.length-future.length,pastAmount:sum(schedule.filter(payment=>payment.month<thisMonth).map(payment=>payment.amount))},
    required,steps,dueNow:idle?idle.shortNow:0,lumpToday:Math.max(roundUp(presentValue-have),0),
    idle:idle&&{short:idle.short+idle.shortNow,ok:idle.short+idle.shortNow<=0.5,firstShort:firstShort(idle),end:idle.end},
    plan:plan&&{monthly:num(monthlyPlan),short:plan.short+plan.shortNow,ok:plan.short+plan.shortNow<=0.5,firstShort:firstShort(plan),end:plan.end}
  };
}
// Bảng bóc tách thành các dòng của tệp mẫu (xuất CSV để sửa trong Excel rồi nhập lại; goal-import.parseTemplate đọc đúng định dạng này).
// Cột "Mức tăng giá" ghi TÊN mức chung (Lạm phát chung / tên mức riêng trong Cài đặt / Không tăng); các dòng "Tăng giá" phía trên chỉ để đối chiếu, % lấy theo Cài đặt.
const BREAKDOWN_HEADER=['Giai đoạn','Năm bắt đầu','Tháng chi','Số năm','Khoản chi','Số tiền mỗi năm (đồng, giá năm gốc)','Mức tăng giá','Ghi chú'];
const NO_GROWTH_LABEL='Không tăng',GENERAL_LABEL='Lạm phát chung';
const BREAKDOWN_SAMPLE={baseYear:2026,contingency:10,params:[{label:'Dòng xe dự kiến',value:'SUV 7 chỗ'}],
  stages:[{name:'Mua xe',start:'2028-06',years:1,note:'Trả thẳng, không vay',items:[{name:'Giá xe',amount:900e6,rate:GENERAL_RATE},{name:'Lệ phí trước bạ, đăng ký, biển số',amount:110e6,rate:GENERAL_RATE},{name:'Bảo hiểm năm đầu, phụ kiện',amount:30e6,rate:GENERAL_RATE}]},
    {name:'Nuôi xe',start:'2029-06',years:3,note:'Bảo hiểm, bảo dưỡng, gửi xe',items:[{name:'Bảo hiểm, đăng kiểm',amount:20e6,rate:GENERAL_RATE},{name:'Bảo dưỡng, gửi xe',amount:24e6,rate:GENERAL_RATE}]}]};
function breakdownToRows({name='',annualRate=null,initialAmount=null}={},breakdown=BREAKDOWN_SAMPLE,growth={}){
  const used=new Set(breakdown.stages.flatMap(stage=>stage.items.map(item=>item.rate)));
  const label=rate=>rate===''?NO_GROWTH_LABEL:growthIndex(rate,growth)?.label||GENERAL_LABEL;
  const rows=[['Bảng bóc tách mục tiêu (Home Wallet). Sửa các ô rồi nhập lại ở Mục tiêu › Nhập từ tệp. Giữ nguyên chữ ở cột đầu.'],
    ['Tên mục tiêu',name],['Năm gốc (giá hôm nay)',breakdown.baseYear],['Dự phòng phát sinh (%)',num(breakdown.contingency)],['Lãi suất đầu tư kỳ vọng (%/năm)',annualRate??''],
    ...(initialAmount===null?[]:[['Đã tích lũy (đồng)',num(initialAmount)]]),
    ['Tăng giá',GENERAL_LABEL,growth?.steps?.length?inflationRateFor(growth.steps,breakdown.baseYear):'','theo Cài đặt › Lạm phát; cột Mức tăng giá ghi tên một mức: Lạm phát chung, tên mức riêng trong Cài đặt, hoặc Không tăng'],
    ...(growth?.indices||[]).filter(item=>used.has(item.id)).map(item=>['Tăng giá',item.label,item.rate,'mức riêng trong Cài đặt › Lạm phát']),
    ...(breakdown.params||[]).filter(param=>!isCalcParam(param.label)).map(param=>['Giả định',param.label,param.value]),
    [],BREAKDOWN_HEADER];
  for(const stage of breakdown.stages)stage.items.forEach((item,index)=>rows.push([stage.name,Number(stage.start.slice(0,4)),Number(stage.start.slice(5,7)),stage.years,item.name,item.amount,label(item.rate),index===0?stage.note||'':item.note||'']));
  return rows;
}
const csvCell=value=>{const text=String(value??'');return /[",;\n\r]/.test(text)?`"${text.replace(/"/g,'""')}"`:text};
const rowsToCsv=rows=>'﻿'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';

// ----- Đánh giá một mục tiêu -----
// goal: bản ghi đã chuẩn hóa (kind, target, startValue, startDate, targetDate, monthlyPlan, annualRate, status, links).
// input: {entries:[{date,amount}], linked (tổng tiền các tài khoản gắn, loại save), debt (dư nợ hiện tại, loại debt), netWorth (loại networth), snapshots:[{day,amount}], inflationSteps (mốc lạm phát trong Cài đặt)}
function evaluate(goal,input,today){
  const entries=input.entries||[],kind=goal.kind;
  const runway=kind==='runway',living=runway?Math.max(num(input.livingCost),0):0,toMoney=units=>runway?(living>0?Math.round(units*living):null):units;
  let current,goalAmount,debt=null;
  if(runway){current=num(input.runwayMonths);goalAmount=num(goal.target)}
  else if(kind==='debt'){debt=Math.max(num(input.debt),0);goalAmount=Math.max(num(goal.startValue)-num(goal.target),0);current=num(goal.startValue)-debt}
  else if(kind==='networth'){current=num(input.netWorth);goalAmount=num(goal.target)}
  else{current=sum(entries.map(entry=>entry.amount))+num(input.linked);goalAmount=inflatedTarget(goal,input.inflationSteps)}
  // Có bảng bóc tách: số tiền cần là tổng các khoản chi CÒN LẠI (khoản đã tới tháng chi coi như đã chi từ quỹ), cần góp mỗi tháng và tình trạng theo mô phỏng quỹ.
  const breakdown=kind==='save'&&goal.breakdown?.stages?.length?breakdownPlan(goal.breakdown,{today,growth:{steps:input.inflationSteps||[],indices:input.priceIndices||[]},annualRate:goal.annualRate,current,monthlyPlan:num(goal.monthlyPlan)||(goal.contribution?.mode==='auto'?num(goal.contribution.amount):0)}):null;
  if(breakdown&&breakdown.future.count)goalAmount=roundUp(breakdown.future.amount);
  const priceFrom=isDay(goal.priceDate)?goal.priceDate:goal.startDate;
  const inflationInfo=kind==='save'&&goal.inflation&&goalAmount>num(goal.target)?{rate:averageInflation(input.inflationSteps,priceFrom,goal.targetDate),priceDate:priceFrom,baseAmount:num(goal.target),extra:goalAmount-num(goal.target)}:null;
  // Tiền đang có là tiền HÔM NAY; số tiền mục tiêu đã nhân lạm phát là tiền LÚC TỚI HẠN. Các số hiện tại (còn thiếu, %, mốc 25/50/75%) so với mục tiêu theo GIÁ HÔM NAY
  // (presentTarget); goalAmount (tiền lúc tới hạn) chỉ dùng cho phép tính tương lai: cần góp mỗi tháng, dự kiến đạt, nếu không góp thêm, đã đạt hay chưa.
  const presentTarget=inflationInfo?num(goal.target):goalAmount;
  const remaining=Math.max(presentTarget-current,0),achieved=goalAmount>0&&current>=goalAmount;
  const percentRaw=presentTarget>0?current/presentTarget*100:0,percent=clamp(percentRaw,0,100);
  const series=buildSeries({goal,entries,snapshots:input.snapshots||[],current,today});
  const rate=kind==='debt'||runway?0:num(goal.annualRate);
  const hasDate=isDay(goal.targetDate),daysLeft=hasDate?dayDiff(today,goal.targetDate):null,monthsLeft=hasDate?Math.max(daysLeft,0)/MONTH_DAYS:null;
  const scale=startOnScale(goal),regular=contributesMonthly(goal);
  // Đường kế hoạch thẳng từ lúc bắt đầu đến hạn: số tiền lẽ ra phải có hôm nay, và chênh lệch tính bằng "số tháng góp".
  // Chỉ mục tiêu GÓP ĐỀU mới có đường này: mục tiêu góp khi phát sinh / chờ tài sản tăng giá không đi theo đường thẳng nào, so "vượt/chậm" với nó là vô nghĩa.
  let expected=null,lead=null,elapsedPercent=null;
  if(regular&&hasDate&&isDay(goal.startDate)&&!breakdown){
    const total=dayDiff(goal.startDate,goal.targetDate);
    if(total>0){
      const elapsed=clamp(dayDiff(goal.startDate,today),0,total),span=goalAmount-scale,step=span>0?span/(total/MONTH_DAYS):0;
      expected=scale+span*elapsed/total;elapsedPercent=elapsed/total*100;
      lead=step>0?(current-expected)/step:0;
    }
  }
  // Mục tiêu số tháng: đơn vị bên trong là THÁNG sống; số tiền góp (kế hoạch, cần góp) đổi qua chi phí sinh hoạt mỗi tháng.
  const signed=!isSaving(kind),requiredUnits=breakdown?(!achieved&&breakdown.future.count?breakdown.required:null):!achieved&&hasDate&&daysLeft>0?requiredMonthly(current,goalAmount,monthsLeft,rate,signed):null;
  const required=requiredUnits===null?null:runway?(living>0?roundUp(requiredUnits*living):null):roundUp(requiredUnits);
  const planUnits=num(goal.monthlyPlan)>0?(runway?(living>0?num(goal.monthlyPlan)/living:null):num(goal.monthlyPlan)):null;
  const plan=planUnits!==null&&!achieved&&!breakdown?projection(current,goalAmount,planUnits,rate,today,signed):null;
  // Nếu không góp thêm: số đang có tự lớn theo lãi / tăng giá kỳ vọng (goal.annualRate) tới hạn, và còn thiếu bao nhiêu. Đây là con số chính của mục tiêu
  // KHÔNG góp đều (góp khi có phát sinh, chờ tài sản tăng giá); trả nợ và số tháng sống được không có lãi nên chỉ là phần còn thiếu hôm nay.
  let idle=null;
  if(breakdown&&breakdown.idle&&!achieved)idle={atDeadline:Math.max(goalAmount-breakdown.idle.short,0),shortfall:breakdown.idle.short,rate:rate||0};
  else if(!achieved&&hasDate&&daysLeft>0){
    const months=Math.max(1,Math.ceil(monthsLeft-1e-9)),base=signed?current:Math.max(current,0),atDeadline=rate>0?base*Math.pow(1+monthlyRate(rate),months):base;
    idle={atDeadline,shortfall:Math.max(goalAmount-atDeadline,0),rate:rate||0};
  }
  // Mục tiêu không góp đều có lãi / tăng giá kỳ vọng: đường giá trị nếu chỉ chờ tăng giá, từ hôm nay tới hạn (để vẽ thay cho đường kế hoạch góp).
  let growth=null;
  if(!regular&&idle&&rate>0&&!breakdown){
    const months=Math.max(1,Math.ceil(monthsLeft-1e-9)),steps=Math.min(24,months),base=signed?current:Math.max(current,0);
    growth=Array.from({length:steps+1},(_,index)=>{const month=months*index/steps;return {day:index===steps?goal.targetDate:addDays(today,Math.round(month*MONTH_DAYS)),value:base*Math.pow(1+monthlyRate(rate),month)}});
  }
  const pace=paceOf(series,current,today);
  // Đà thực tế đã gồm lãi và biến động giá nên dự báo theo đà không cộng thêm lãi kỳ vọng nữa.
  const byPace=!breakdown&&!achieved&&pace!==null&&pace>0?projection(current,goalAmount,pace,0,today,signed):null;
  // Mục tiêu không góp đều mà chưa đủ dữ liệu đà: dự báo theo lãi / tăng giá kỳ vọng, không góp thêm.
  const byGrowth=!regular&&!achieved&&rate>0?projection(current,goalAmount,0,rate,today,signed):null;
  const projected=breakdown?null:plan&&plan.date?{...plan,basis:'plan'}:byPace&&byPace.date?{...byPace,basis:'pace'}:byGrowth&&byGrowth.date?{...byGrowth,basis:'growth',rate}:null;
  if(projected)projected.monthlyMoney=toMoney(projected.monthly);
  // Cùng quy ước làm tròn lên số tháng với requiredMonthly: góp đúng số cần góp thì không bị báo muộn vài ngày.
  if(projected&&hasDate){projected.lateDays=dayDiff(goal.targetDate,projected.date);projected.onTime=daysLeft>0&&projected.months<=Math.max(1,Math.ceil(monthsLeft-1e-9))}
  let status;
  if(goal.status==='archived')status='archived';
  else if(goal.status==='done')status='done';
  else if(achieved)status='achieved';
  else if(goal.status==='paused')status='paused';
  else if(hasDate&&daysLeft<0)status='overdue';
  else if(breakdown&&breakdown.future.count)status=regular?(breakdown.plan?.ok?'on_track':'behind'):(breakdown.idle?.ok?'covered':'short');
  else if(!regular&&hasDate)status=idle&&idle.shortfall<=0.5?'covered':'short';
  else if(hasDate&&lead!==null)status=lead>=AHEAD_MONTHS?'ahead':lead>BEHIND_MONTHS?'on_track':'behind';
  else status='open';
  const reached=MILESTONES.filter(point=>percentRaw>=point),next=MILESTONES.find(point=>percentRaw<point)||null;
  return {
    kind,current,goalAmount,presentTarget,remaining,percent,percentRaw,achieved,status,statusLabel:STATUS_LABELS[status],debt,inflation:inflationInfo,breakdown,
    // Thành phần của số đang có (mục tiêu tiết kiệm/cho vay): số dư tài khoản gắn và phần ghi tay (chưa có tiền đối ứng trong sổ).
    split:isSaving(kind)?{linked:num(input.linked),manual:sum(entries.map(entry=>entry.amount))}:null,
    unit:runway?'months':'money',livingCost:runway?living:undefined,tier:runway?goal.tier:undefined,requiredUnits,
    daysLeft,monthsLeft,requiredMonthly:required,regular,idle,growth,plan:plan&&{...plan},pace,paceMoney:pace===null?null:toMoney(pace),projected,
    planGap:required!==null&&num(goal.monthlyPlan)>0?required-num(goal.monthlyPlan):null,
    expected,lead,elapsedPercent,gap:expected===null?null:current-expected,
    milestones:{reached,next},series,
    ideal:!breakdown&&regular&&hasDate&&isDay(goal.startDate)&&dayDiff(goal.startDate,goal.targetDate)>0?[{day:goal.startDate,value:scale},{day:goal.targetDate,value:goalAmount}]:null
  };
}

// ----- Tài khoản gắn với mục tiêu -----
const linkKey=link=>`${link.profileId}:${link.accountId}`;
// accounts: Map "hồ sơ:id" -> {id,name,balance,active,profileLabel,group}. Loại debt tính dư nợ (số dư âm), loại save tính phần tiền dương.
// Chế độ 'all' lấy toàn bộ số dư; 'amount' chỉ lấy tối đa số tiền đã chia cho mục tiêu này (một tài khoản có thể phục vụ nhiều mục tiêu).
function resolveLinks(links,accounts,kind){
  const rows=(links||[]).map(link=>{
    const account=accounts.get(linkKey(link)),missing=!account,balance=account?num(account.balance):0;
    const held=kind==='debt'?Math.max(-balance,0):Math.max(balance,0);
    const mode=kind==='debt'?'all':link.mode;
    const counted=missing?0:mode==='all'?held:Math.min(num(link.amount),held);
    return {...link,mode,key:linkKey(link),name:account?account.name:'(không còn tìm thấy)',lostName:missing?String(link.name||''):'',profileLabel:account?.profileLabel||'',group:account?.group||'',balance,held,counted,missing,inactive:Boolean(account&&account.active===false),short:mode==='amount'&&!missing&&held<num(link.amount),market:account?.market||null,book:account?.book??null,saving:account?.saving||null};
  });
  return {rows,total:sum(rows.map(row=>row.counted))};
}
// Mục tiêu đang theo đuổi (đang chạy hoặc TẠM DỪNG) vẫn giữ tiền trong tài khoản gắn: tạm dừng chỉ ngừng góp, phần đã dành chưa trả lại cho mục tiêu khác.
const FOLLOWING=new Set(['active','paused']);
const holdsLinks=goal=>isSaving(goal?.kind)&&FOLLOWING.has(goal?.status);
// Một mục tiêu trong danh sách phân bổ. goal.hidden: người xem không thấy mục tiêu này (vd. mục tiêu của Quỹ dự trữ khi Giang xem): không có id, tên hay hồ sơ, chỉ số tiền.
const allocationGoal=(goal,row,amount)=>goal.hidden?{id:null,name:'một mục tiêu khác',scope:'',hidden:true,mode:row.mode,amount}:{id:goal.id,name:goal.name,scope:goal.scopeLabel||'',hidden:false,mode:row.mode,amount};
// "cả số dư 70tr cho “Bổ sung quỹ khẩn cấp” (Cả nhà), 20tr cho một mục tiêu khác": mục tiêu người xem không thấy gộp lại, không tên, không hồ sơ.
function allocationText(goals){
  const list=goals||[],shown=list.filter(item=>!item.hidden),hidden=list.filter(item=>item.hidden);
  const parts=shown.map(item=>`${item.mode==='all'?'cả số dư ':''}${shortMoney(item.amount)} cho “${item.name}”${item.scope?` (${item.scope})`:''}`);
  if(hidden.length)parts.push(`${shortMoney(sum(hidden.map(item=>item.amount)))} cho ${hidden.length>1?`${hidden.length} mục tiêu khác`:'một mục tiêu khác'}`);
  return parts.join(', ');
}
// Tài khoản bị chia vượt số dư giữa các mục tiêu đang theo đuổi. items: [{goal:{id,name,kind,status,scopeLabel?,hidden?},rows}]
// Hai mục tiêu cùng gắn "cả số dư" (hoặc một cả số dư + một phần) là tính trùng kể cả khi số dư đang bằng 0.
function allocationReport(items){
  const byKey=new Map();
  for(const {goal,rows} of items){
    if(!holdsLinks(goal))continue;
    for(const row of rows){
      if(row.missing)continue;
      const entry=byKey.get(row.key)||{key:row.key,name:row.name,profileLabel:row.profileLabel,balance:row.held,allocated:0,goals:[]};
      const amount=row.mode==='all'?row.held:num(row.amount);
      entry.allocated+=amount;entry.goals.push(allocationGoal(goal,row,amount));byKey.set(row.key,entry);
    }
  }
  return [...byKey.values()].filter(entry=>entry.goals.length>1&&(entry.allocated>entry.balance+0.5||entry.goals.some(item=>item.mode==='all'))).map(entry=>({...entry,over:Math.max(entry.allocated-entry.balance,0)}));
}
// Số đã chia cho mục tiêu của từng tài khoản (trừ mục tiêu đang sửa), để biết còn trống bao nhiêu khi gắn thêm.
function allocatedByAccount(items,excludeId=null){
  const map=new Map();
  for(const {goal,rows} of items){
    if(!holdsLinks(goal)||goal.id===excludeId)continue;
    for(const row of rows)if(!row.missing)map.set(row.key,(map.get(row.key)||0)+(row.mode==='all'?row.held:num(row.amount)));
  }
  return map;
}
// Như allocatedByAccount nhưng kèm tên các mục tiêu đang giữ phần đó, để nút Góp tiền ghi "đã dành 20tr cho Mua xe". all: có mục tiêu gắn cả số dư.
function allocationsByAccount(items,excludeId=null){
  const map=new Map();
  for(const {goal,rows} of items){
    if(!holdsLinks(goal)||goal.id===excludeId)continue;
    for(const row of rows){
      if(row.missing)continue;
      const amount=row.mode==='all'?row.held:num(row.amount),entry=map.get(row.key)||{amount:0,all:false,goals:[]};
      entry.amount+=amount;entry.all=entry.all||row.mode==='all';entry.goals.push(allocationGoal(goal,row,amount));map.set(row.key,entry);
    }
  }
  return map;
}
// Link nào của lần lưu này cần kiểm phân bổ: gắn mới, đổi sang cả số dư, hoặc tăng phần chia. Giảm/giữ nguyên thì không kiểm, để dữ liệu cũ đang trùng
// (không tự sửa) không chặn việc đổi tên hay tạm dừng mục tiêu. reopened: mục tiêu từ hoàn thành/lưu trữ quay lại theo đuổi, mọi link coi như mới.
function allocationChanges(before,after,reopened=false){
  const old=new Map((reopened?[]:before||[]).map(link=>[linkKey(link),link]));
  return (after||[]).filter(link=>{const prev=old.get(linkKey(link));return !prev||(link.mode==='all'&&prev.mode!=='all')||(link.mode==='amount'&&prev.mode==='amount'&&num(link.amount)>num(prev.amount)+0.5)});
}
// Chặn khi lưu (máy chủ, mọi đường ghi: form Sửa, form Góp tiền, cố vấn, MCP). links: allocationChanges(...). accounts: Map khóa → tài khoản (số dư hiện tại).
// allocations: allocationsByAccount của MỌI mục tiêu khác ở mọi hồ sơ/nhóm (tên đã ẩn theo người xem).
//   'all'    không được khi mục tiêu khác đang dành bất kỳ phần nào (kể cả cả số dư của một sổ đang 0đ): tiền sẽ bị tính hai lần.
//   'amount' không vượt phần còn trống = số dư − phần mục tiêu khác đã dành.
function checkAllocations({links,accounts,allocations}){
  for(const link of links||[]){
    const key=linkKey(link),account=accounts.get(key);if(!account)continue;
    const other=allocations.get(key);if(link.mode==='amount'&&!other&&!(num(link.amount)>Math.max(num(account.balance),0)+0.5))continue;
    const held=Math.max(num(account.balance),0),used=num(other?.amount),free=other?.all?0:Math.max(held-used,0),who=other?allocationText(other.goals):'';
    if(link.mode==='all'&&other&&(used>0.5||other.all))throw bad(`“${account.name}” đã dành ${who} nên không gắn “Toàn bộ số dư” được (tiền sẽ bị tính hai lần). ${free>0.5?`Chọn “Chia một phần”, còn trống ${shortMoney(free)}.`:'Tài khoản này không còn phần trống.'}`);
    if(link.mode==='amount'&&num(link.amount)>free+0.5)throw bad(`“${account.name}” chỉ còn trống ${shortMoney(free)} (số dư ${shortMoney(held)}${who?`, đã dành ${who}`:''}). Giảm phần chia xuống tối đa ${shortMoney(free)}.`);
  }
}
// Tên tài khoản lưu kèm link (máy chủ điền từ Firefly lúc lưu): tài khoản bị xóa sau này vẫn biết là sổ nào. Không đọc được thì giữ tên đã lưu trước đó.
function nameLinks(links,accounts,previous=[]){
  const old=new Map((previous||[]).map(link=>[linkKey(link),link.name]));
  return (links||[]).map(link=>{const name=accounts?.get(linkKey(link))?.name||old.get(linkKey(link))||link.name;return name?{...link,name:String(name).slice(0,120)}:link});
}
// Link tới tài khoản không còn (đã xóa, hoặc đã chuyển sang hồ sơ khác) của mọi mục tiêu đang theo đuổi ở mọi phạm vi.
// accountsByProfile: Map hồ sơ → Set id tài khoản đang có. Hồ sơ không có trong Map (đọc Firefly lỗi) thì bỏ qua, không báo nhầm; hồ sơ đã bị xóa thì truyền Set rỗng.
function missingLinks(goals,accountsByProfile){
  const out=[];
  for(const goal of goals||[]){
    if(!FOLLOWING.has(goal.status)||goal.kind==='networth'||goal.kind==='runway')continue;
    for(const link of goal.links||[]){const ids=accountsByProfile.get(link.profileId);if(ids&&!ids.has(String(link.accountId)))out.push({goal,link,key:linkKey(link)})}
  }
  return out;
}

// ----- Góp tiền: "Tiền nằm ở đâu?" -----
// Một form duy nhất. Tùy tài khoản người dùng chọn:
//   way 'link'  sổ tiết kiệm, quỹ riêng, chứng khoán, vàng, ngoại tệ, bất động sản: GẮN tài khoản vào mục tiêu (cả sổ hoặc một phần), không tạo giao dịch.
//   way 'move'  ví / tài khoản ngân hàng dùng hằng ngày: CHUYỂN tiền thật vào một tài khoản đã gắn nhận được tiền, hoặc TÁCH một quỹ riêng ra khỏi ví.
//   way 'manual' dòng cuối: ghi tay, không có tài khoản nào giữ tiền này (goal_entries như trước).
const CONTRIBUTE_MOVE_GROUPS=['cash'];
const CONTRIBUTE_SKIP_GROUPS=new Set(['card','provision','liability']);
// Tài khoản đã gắn nhận được chuyển khoản VND (vàng, ngoại tệ cần số lượng và giá nên không nhận thẳng).
const CONTRIBUTE_RECEIVER_GROUPS=['cash','earmarked','securities','realEstate','savings'];
const CONTRIBUTE_ORDER={linked:0,link:1,move:2};
const viDecimal=(value,digits)=>(+value.toFixed(digits)).toLocaleString('vi-VN',{maximumFractionDigits:digits});
const shortMoney=value=>{const amount=Math.round(num(value)),abs=Math.abs(amount);return abs>=1e9?`${viDecimal(amount/1e9,2)} tỷ`:abs>=1e6?`${viDecimal(amount/1e6,1)}tr`:`${amount.toLocaleString('vi-VN')}đ`};
// accounts: [{key,profileId,accountId,name,balance,group,profileLabel,active,type,card}] (danh sách tài khoản của phạm vi mục tiêu, như /goals/options).
// allocations: allocationsByAccount(..., goal.id) — phần các mục tiêu KHÁC đang giữ. editorProfileIds: chỉ các hồ sơ này (người được chia sẻ chỉ gắn tài khoản của mình); null = mọi hồ sơ.
function contributeSources({goal,accounts,allocations=new Map(),editorProfileIds=null}){
  const linked=new Map((goal.links||[]).map(link=>[linkKey(link),link])),mine=editorProfileIds?new Set(editorProfileIds):null;
  const rows=[];
  for(const account of accounts||[]){
    if(account.type&&account.type!=='asset')continue;
    if(account.active===false||account.card||CONTRIBUTE_SKIP_GROUPS.has(account.group))continue;
    if(mine&&!mine.has(account.profileId))continue;
    const key=account.key||linkKey(account),link=linked.get(key)||null,held=Math.max(num(account.balance),0);
    const other=allocations.get(key)||{amount:0,goals:[]},otherAmount=num(other.amount);
    const way=CONTRIBUTE_MOVE_GROUPS.includes(account.group)?'move':'link';
    const mineHere=link?(link.mode==='all'?held:Math.min(num(link.amount),held)):0;
    const free=other.all?0:Math.max(held-otherAmount-(link?.mode==='amount'?num(link.amount):0),0);
    const status=other.goals.length?`đã dành ${allocationText(other.goals)}`:'chưa dành cho mục tiêu nào';
    rows.push({key,profileId:account.profileId,accountId:String(account.accountId??account.id),name:account.name,profileLabel:account.profileLabel||'',balance:num(account.balance),held,group:account.group,way,
      linked:link?{mode:link.mode,amount:num(link.amount),counted:mineHere}:null,otherAllocated:otherAmount,otherAll:Boolean(other.all),otherGoals:other.goals,free,
      // Cả sổ chỉ khi không mục tiêu nào khác đang giữ phần nào của tài khoản (nếu không tổng phân bổ vượt số dư, cùng quy tắc allocationReport).
      canAll:otherAmount<=0.5&&!other.all&&link?.mode!=='all',defaultMode:otherAmount>0.5||other.all||link?.mode==='amount'?'amount':'all',status,
      // Mục tiêu khác đã giữ hết số dư (vd. đất đã gắn cả số dư với Mua nhà): không còn gì để góp từ tài khoản này.
      exhausted:!link&&(other.all||otherAmount>0.5&&held-otherAmount<=0.5),
      receiver:Boolean(link)&&CONTRIBUTE_RECEIVER_GROUPS.includes(account.group),
      order:link?CONTRIBUTE_ORDER.linked:CONTRIBUTE_ORDER[way]});
  }
  return rows.sort((a,b)=>Number(a.exhausted)-Number(b.exhausted)||a.order-b.order||(a.way===b.way?0:a.way==='link'?-1:1)||a.name.localeCompare(b.name,'vi'));
}
// Tài khoản đã gắn với mục tiêu nhận được tiền chuyển vào (loại 2a). linkRows: resolveLinks(...).rows.
const contributeReceivers=linkRows=>(linkRows||[]).filter(row=>!row.missing&&!row.inactive&&CONTRIBUTE_RECEIVER_GROUPS.includes(row.group));
// Gắn (thêm) một tài khoản vào mục tiêu. source: dòng của contributeSources. Trả links mới; sai thì ném lỗi 400.
//   'all'    cả số dư: không được khi mục tiêu khác đang giữ một phần (vượt số dư) hoặc đã gắn cả sổ.
//   'amount' một phần: cộng dồn vào phần đã chia cho mục tiêu này; tổng các mục tiêu không vượt số dư.
function planLink({links,source,mode,amount}){
  if(!source)throw bad('Chọn tài khoản giữ tiền.');
  const list=[...(links||[])],index=list.findIndex(link=>linkKey(link)===source.key),existing=index>=0?list[index]:null;
  if(existing?.mode==='all')throw bad(`“${source.name}” đã gắn cả số dư với mục tiêu này. Muốn chia lại thì vào Sửa.`);
  let link;
  if(mode==='all'){
    if(source.otherAllocated>0.5||source.otherAll)throw bad(`“${source.name}” đang dành ${source.otherGoals?.length?allocationText(source.otherGoals):`${shortMoney(source.otherAllocated)} cho mục tiêu khác`} nên không gắn cả số dư được (tiền sẽ bị tính hai lần). ${source.free>0.5?`Chọn “Một phần”, còn trống ${shortMoney(source.free)}.`:'Tài khoản này không còn phần trống.'}`);
    link={profileId:source.profileId,accountId:source.accountId,mode:'all',amount:0};
  }else{
    const add=Math.round(Number(amount));
    if(!Number.isFinite(add)||add<=0||add>MAX_AMOUNT)throw bad('Nhập số tiền dành cho mục tiêu (lớn hơn 0).');
    if(add>source.free+0.5)throw bad(`“${source.name}” chỉ còn trống ${shortMoney(source.free)} (số dư ${shortMoney(source.held)}${source.otherAllocated>0.5||source.otherAll?`, đã dành ${source.otherGoals?.length?allocationText(source.otherGoals):`${shortMoney(source.otherAllocated)} cho mục tiêu khác`}`:''}${existing?`, đã dành ${shortMoney(existing.amount)} cho mục tiêu này`:''}).`);
    link={profileId:source.profileId,accountId:source.accountId,mode:'amount',amount:Math.round(num(existing?.amount)+add)};
  }
  if(existing)list[index]=link;else{if(list.length>=20)throw bad('Gắn tối đa 20 tài khoản cho một mục tiêu.');list.push(link)}
  return list;
}
// Sau khi chuyển `amount` vào tài khoản đã gắn: gắn cả số dư thì tiến độ tự tăng theo số dư; gắn một phần thì tiền vào trước hết LẤP phần đang thiếu
// (số dư `heldBefore` thấp hơn phần đã chia, vd. nút Bù lại), phần dư mới cộng vào phần đã chia. Không biết số dư thì cộng cả.
function linksAfterMove(links,targetKey,amount,heldBefore=null){
  return (links||[]).map(link=>{
    if(linkKey(link)!==targetKey||link.mode!=='amount')return link;
    const gap=heldBefore===null||heldBefore===undefined?0:Math.max(num(link.amount)-Math.max(num(heldBefore),0),0);
    return {...link,amount:Math.round(num(link.amount)+Math.max(num(amount)-gap,0))};
  });
}
// Tiến độ trước/sau một lần góp, cho dòng "Sau khi góp". accounts: Map khóa → {balance,...}; balances: [{key, delta}] số dư thay đổi; links: links sau khi góp.
function contributionPreview({kind,linksBefore,linksAfter,accounts,balances=[],manual=0}){
  const after=new Map(accounts);
  for(const change of balances){const account=after.get(change.key)||{balance:0};after.set(change.key,{...account,balance:num(account.balance)+num(change.delta)})}
  const before=resolveLinks(linksBefore,accounts,kind).total,next=resolveLinks(linksAfter,after,kind).total;
  return {before,after:next,delta:next-before+num(manual)};
}
// Phần đang "giữ chỗ" trên mỗi tài khoản: link một phần (mode 'amount') của các mục tiêu tiết kiệm đang theo đuổi. items: [{goal, links}] (links thô của mục tiêu).
// Dùng để cảnh báo khi một khoản chi làm số dư xuống dưới phần đang giữ (chỉ cảnh báo, không chặn).
function reservedByAccount(items){
  const map=new Map();
  for(const {goal,links} of items||[]){
    if(!holdsLinks(goal))continue;
    for(const link of links||goal.links||[]){
      if(link.mode!=='amount'||!(num(link.amount)>0))continue;
      const key=linkKey(link),entry=map.get(key)||{key,profileId:link.profileId,accountId:String(link.accountId),amount:0,goals:[]};
      entry.amount+=num(link.amount);entry.goals.push({id:goal.id,name:goal.name,amount:num(link.amount)});map.set(key,entry);
    }
  }
  return map;
}
// Cảnh báo khi chi `amount` từ tài khoản đang có `balance` mà phần còn lại thấp hơn phần đang giữ cho mục tiêu. null = không sao.
function spendWarning({accountName,balance,amount,reserved}){
  const held=num(reserved?.amount);if(!(held>0))return null;
  const left=num(balance)-num(amount);if(left>=held-0.5)return null;
  const names=(reserved.goals||[]).map(item=>item.name).join(', ');
  return {left,reserved:held,short:held-Math.max(left,0),text:`Khoản này làm ${accountName||'tài khoản'} xuống ${shortMoney(left)}, dưới ${shortMoney(held)} đang giữ cho ${names||'mục tiêu'}.`};
}

// ----- Tổng hợp -----
// rows: [{goal, view}] với view = kết quả evaluate. capacity: khả năng tiết kiệm trung bình mỗi tháng (null nếu chưa biết).
// "Cần góp mỗi tháng" chỉ cộng mục tiêu GÓP ĐỀU (đặt mức góp mỗi tháng hoặc góp tự động): mục tiêu góp khi có phát sinh / chờ tài sản tăng giá không có khoản góp tháng nào
// để so với khả năng tiết kiệm, chỉ được đếm ở adhocCount (cùng quy tắc với Kế hoạch tháng này).
function summarize(rows,capacity=null){
  const following=rows.filter(row=>['active','paused'].includes(row.goal.status)),active=rows.filter(row=>row.goal.status==='active');
  const byStatus={};for(const row of following)byStatus[row.view.status]=(byStatus[row.view.status]||0)+1;
  const dated=active.filter(row=>row.view.requiredMonthly!==null&&!row.view.achieved),needing=dated.filter(row=>contributesMonthly(row.goal));
  const required=sum(needing.map(row=>row.view.requiredMonthly)),planned=sum(active.filter(row=>!row.view.achieved).map(row=>row.goal.monthlyPlan));
  const saving=active.filter(row=>isSaving(row.goal.kind));
  return {
    following:following.length,done:rows.filter(row=>row.goal.status==='done').length,archived:rows.filter(row=>row.goal.status==='archived').length,
    achievedPending:following.filter(row=>row.view.status==='achieved').length,byStatus,
    saveCurrent:sum(saving.map(row=>Math.min(row.view.current,row.view.goalAmount))),saveTarget:sum(saving.map(row=>row.view.goalAmount)),
    requiredMonthly:required,requiredCount:needing.length,adhocCount:dated.length-needing.length,plannedMonthly:planned,capacity,
    capacityGap:capacity===null||!needing.length?null:capacity-required
  };
}
// Khả năng tiết kiệm trung bình mỗi tháng từ dòng tiền của trang Sức khỏe (thu trừ chi, không tính khoản chi được miễn trong tỷ lệ tiết kiệm).
function savingCapacity(flow,currentMonth){
  const rows=(flow?.rows||[]).filter(row=>row.month<String(currentMonth||'9999-99')).slice(-Math.max(1,Number(flow.window)||3));
  if(!rows.length)return null;
  return sum(rows.map(row=>num(row.income)-num(row.expense)+num(row.exemptExpense)))/rows.length;
}

// ----- Kiểm tra dữ liệu nhập -----
function cleanLinks(raw,kind){
  if(kind==='networth'||kind==='runway')return [];
  if(!Array.isArray(raw))return [];
  if(raw.length>20)throw bad('Gắn tối đa 20 tài khoản cho một mục tiêu.');
  const seen=new Set(),links=[];
  for(const item of raw){
    const link={profileId:String(item?.profileId||'').slice(0,64),accountId:String(item?.accountId||''),mode:item?.mode==='amount'?'amount':'all',amount:0};
    if(!link.profileId||!/^\d{1,12}$/.test(link.accountId))throw bad('Tài khoản gắn với mục tiêu không hợp lệ.');
    if(kind==='debt')link.mode='all';
    if(link.mode==='amount'){link.amount=Math.round(Number(item.amount));if(!(link.amount>0)||link.amount>MAX_AMOUNT)throw bad('Số tiền chia từ tài khoản phải lớn hơn 0.')}
    const name=typeof item?.name==='string'?item.name.replace(/\s+/g,' ').trim().slice(0,120):'';if(name&&name!=='(không còn tìm thấy)')link.name=name;
    if(seen.has(linkKey(link)))continue;
    seen.add(linkKey(link));links.push(link);
  }
  return links;
}
// Khi sửa mục tiêu: tài khoản mới gắn (phải kiểm với Firefly) và tài khoản bị bỏ. Tài khoản đã gắn từ trước không kiểm lại: nếu nay đã bị xóa trong Firefly
// thì vẫn được giữ (hiện "Không còn", tính 0), để đổi trạng thái hay sửa tên mục tiêu không bị chặn vì nó.
function linkChanges(before,after){
  const keys=links=>new Set((links||[]).map(linkKey)),had=keys(before),has=keys(after);
  return {added:(after||[]).filter(link=>!had.has(linkKey(link))),removed:(before||[]).filter(link=>!has.has(linkKey(link)))};
}
// Mốc "lúc bắt đầu" khi sửa mục tiêu, nếu người dùng không tự sửa mốc: đi theo thứ được đo để tiến độ đã có không nhảy.
//   Trả nợ thêm/bỏ khoản nợ theo dõi: cộng dư nợ hiện tại của khoản thêm, trừ dư nợ hiện tại của khoản bỏ (nếu không, thêm một khoản nợ làm tiến độ âm).
//   Số tháng sống được đổi nhóm tài sản: dời mốc bằng chênh lệch số tháng giữa hai nhóm hôm nay (runwayNow = health.runway.now).
function rebasedStart({existing,data,startKept,added=[],removed=[],accounts=new Map(),runwayNow=null}){
  if(!startKept)return data.startValue;
  if(data.kind==='debt'&&(added.length||removed.length)){
    const debtOf=links=>resolveLinks(links,accounts,'debt').total;
    return Math.round(num(existing.startValue)+debtOf(added)-debtOf(removed));
  }
  const fromTier=existing.tier||'tier1';
  if(data.kind==='runway'&&data.tier!==fromTier&&runwayNow){
    const from=runwayNow[`${fromTier}Months`],to=runwayNow[`${data.tier}Months`];
    if(Number.isFinite(from)&&Number.isFinite(to))return Math.round((num(existing.startValue)+to-from)*100)/100;
  }
  return data.startValue;
}
// Người được chia sẻ sửa mục tiêu: chỉ gắn/bỏ được tài khoản trong các hồ sơ của CHÍNH họ (editorProfileIds); tài khoản người khác đã gắn giữ nguyên dù họ gửi gì lên.
function mergeSharedLinks({existing,submitted,editorProfileIds}){
  const mine=new Set(editorProfileIds),out=[],seen=new Set();
  for(const link of [...(existing||[]).filter(link=>!mine.has(link.profileId)),...(submitted||[]).filter(link=>mine.has(link.profileId))]){const key=linkKey(link);if(!seen.has(key)){seen.add(key);out.push(link)}}
  return out;
}
// Số tháng (mục tiêu số tháng sống được): cho phép số lẻ, làm tròn 0,1 tháng.
const monthsField=(value,label)=>{
  const months=Math.round(Number(value)*10)/10;
  if(!Number.isFinite(months)||months<=0||months>MAX_MONTHS)throw bad(`${label} phải từ 0,1 đến ${MAX_MONTHS} tháng.`);
  return months;
};
const amountField=(value,label,{min=0,allowZero=false}={})=>{
  const amount=Math.round(Number(value));
  if(!Number.isFinite(amount)||amount<min||(!allowZero&&amount<=0)||amount>MAX_AMOUNT)throw bad(`${label} không hợp lệ.`);
  return amount;
};
// Chuẩn hóa dữ liệu tạo/sửa. existing = bản ghi hiện có khi sửa (không đổi được loại mục tiêu). startValue do máy chủ tính khi tạo (số đang có), người dùng chỉ ghi đè khi sửa.
function clean(input,{existing=null,today,inflationSteps=[],priceIndices=[]}){
  const source={...(existing||{}),...input},kind=existing?existing.kind:String(source.kind||'save');
  if(!KINDS[kind])throw bad('Loại mục tiêu không hợp lệ.');
  if(existing&&input.kind&&input.kind!==existing.kind)throw bad('Không đổi được loại của mục tiêu đã tạo. Hãy tạo mục tiêu mới.');
  // Bảng bóc tách (chỉ mục tiêu tiết kiệm): số tiền mục tiêu và hạn lấy từ bảng; tăng giá đã nằm trong bảng nên không nhân lạm phát chung lần nữa.
  // Không gửi trường breakdown thì giữ bảng đang có; gửi null để bỏ bảng (khi đó số tiền và hạn giữ nguyên con số cuối cùng của bảng, sửa tay được).
  if(kind!=='save'&&input.breakdown)throw bad('Chỉ mục tiêu tiết kiệm / mua sắm mới có bảng bóc tách chi phí.');
  // Bảng MỚI gửi lên phải dùng mức tăng giá có trong Cài đặt; bảng đang lưu thì không kiểm lại (Cài đặt chặn xóa mức đang dùng).
  const breakdown=kind==='save'?('breakdown' in input?cleanBreakdown(input.breakdown,{indices:priceIndices}):cleanBreakdown(existing?.breakdown)):null;
  if(breakdown){
    const fields=breakdownGoalFields(breakdown,{steps:inflationSteps,indices:priceIndices});
    // "Hạn hoàn thành" của mục tiêu có bảng = hạn góp xong (breakdown.fundBy). CHỈ sửa ở một chỗ: ô hạn trong hộp Sửa mục tiêu (gửi targetDate, không gửi bảng).
    // Trống hoặc từ tháng chi cuối trở đi = góp tới lần chi cuối.
    if(!('breakdown' in input)&&'targetDate' in input&&existing&&String(input.targetDate||'')!==String(existing.targetDate||''))breakdown.fundBy=input.targetDate?String(input.targetDate):null;
    // Gửi bảng mới (sửa cả bảng, nhập lại từ tệp, MCP) mà bảng không ghi hạn: giữ hạn đang có của mục tiêu, không để thay bảng làm mất hạn.
    // Mục tiêu chưa có bảng thì hạn hoàn thành đang đặt trở thành hạn góp xong (bỏ nếu không sớm hơn tháng chi cuối).
    else if('breakdown' in input&&existing&&!breakdown.fundBy){const kept=existing.breakdown?existing.breakdown.fundBy:existing.targetDate;if(isDay(String(kept||'')))breakdown.fundBy=String(kept)}
    if(breakdown.fundBy&&!(isDay(breakdown.fundBy)&&breakdown.fundBy.slice(0,7)<fields.lastMonth))breakdown.fundBy=null;
    if(!breakdown.fundBy)delete breakdown.fundBy;
    Object.assign(source,{target:fields.target,targetDate:breakdown.fundBy||fields.targetDate,inflation:false});
    const startDay=source.startDate?String(source.startDate):today;
    if(isDay(startDay)&&fields.targetDate<=startDay)throw bad('Khoản chi cuối cùng trong bảng bóc tách phải sau ngày bắt đầu mục tiêu.');
  }
  const name=String(source.name||'').replace(/\s+/g,' ').trim();
  if(!name||name.length>80)throw bad('Tên mục tiêu cần từ 1 đến 80 ký tự.');
  const startDate=source.startDate?String(source.startDate):today;
  if(!isDay(startDate)||startDate<'2000-01-01')throw bad('Ngày bắt đầu không hợp lệ.');
  const targetDate=source.targetDate?String(source.targetDate):null;
  if(targetDate!==null){
    if(!isDay(targetDate))throw bad('Hạn hoàn thành không hợp lệ.');
    if(targetDate<=startDate)throw bad('Hạn hoàn thành phải sau ngày bắt đầu.');
    if(targetDate>addMonths(startDate,MAX_YEARS*12))throw bad(`Hạn hoàn thành tối đa ${MAX_YEARS} năm kể từ ngày bắt đầu.`);
  }
  const runway=kind==='runway';
  const target=runway?monthsField(source.target,'Số tháng mục tiêu'):amountField(source.target,kind==='debt'?'Mức nợ cần đạt':'Số tiền mục tiêu',{allowZero:kind==='debt'});
  const noStart=source.startValue===undefined||source.startValue===null||source.startValue==='';
  // Tài sản ròng và số tháng sống được có thể âm thật lúc bắt đầu (nợ nhiều hơn tài sản, thanh khoản đã trừ dư nợ thẻ), nên giữ nguyên số âm; các loại khác không âm.
  const signedStart=runway||kind==='networth';
  const startValue=noStart?0:signedStart?(runway?Math.round(Number(source.startValue)*100)/100:Math.round(Number(source.startValue))):amountField(source.startValue,'Giá trị lúc bắt đầu',{allowZero:true});
  if(!Number.isFinite(startValue)||Math.abs(startValue)>MAX_AMOUNT)throw bad('Giá trị lúc bắt đầu không hợp lệ.');
  const tier=runway?String(source.tier||'tier1'):null;
  if(runway&&!TIERS[tier])throw bad('Nhóm tài sản tính số tháng sống được không hợp lệ.');
  if(kind==='debt'&&existing&&!(startValue>target))throw bad('Dư nợ lúc bắt đầu phải lớn hơn mức nợ cần đạt.');
  const planRaw=source.monthlyPlan===''||source.monthlyPlan===undefined||source.monthlyPlan===null?0:Number(source.monthlyPlan);
  if(!Number.isFinite(planRaw)||planRaw<0||planRaw>1e11)throw bad('Số tiền góp mỗi tháng không hợp lệ.');
  const rateRaw=source.annualRate===''||source.annualRate===undefined||source.annualRate===null?0:Number(source.annualRate);
  if(!Number.isFinite(rateRaw)||rateRaw<0||rateRaw>30)throw bad('Lãi kỳ vọng phải từ 0 đến 30 %/năm.');
  // Tính lạm phát: bật/tắt (mức lạm phát là các mốc chung trong Cài đặt). Bản ghi cũ lưu một mức %/năm riêng: số dương nghĩa là đang bật.
  const wanted=source.inflation===true||source.inflation==='true'||source.inflation==='1'||Number(source.inflation)>0;
  const inflation=kind==='save'&&wanted?1:null;
  if(inflation&&targetDate===null)throw bad('Đặt hạn hoàn thành để tính lạm phát.');
  // Chỉ chặn lúc BẬT mới: mục tiêu đã bật mà sau đó Cài đặt bị xóa hết mốc vẫn sửa/đổi trạng thái được (khi đó tạm không nhân lạm phát).
  if(inflation&&!existing?.inflation&&!inflationSteps?.length)throw bad('Chưa đặt mốc lạm phát: vào Cài đặt › Lạm phát để đặt trước.');
  // Mốc giá: số tiền mục tiêu tính theo giá hôm nay mỗi khi bạn đổi số tiền hoặc bật/tắt lạm phát; sửa các thứ khác thì giữ mốc cũ.
  const sameBasis=existing&&existing.priceDate&&isDay(existing.priceDate)&&Number(existing.target)===target&&Boolean(existing.inflation)===Boolean(inflation);
  const priceDate=inflation?(sameBasis?existing.priceDate:today):null;
  // So với số tiền mục tiêu theo giá lúc đạt (đã nhân lạm phát), cùng cách tính tiến độ: có sẵn bằng giá hôm nay nhưng chưa đủ khi tới hạn thì vẫn là mục tiêu hợp lệ.
  if(kind!=='debt'&&existing&&startValue>=inflatedTarget({kind,target,inflation,priceDate,startDate,targetDate},inflationSteps))throw bad('Giá trị lúc bắt đầu phải nhỏ hơn mục tiêu.');
  const priority=Math.round(Number(source.priority)||2);
  if(![1,2,3].includes(priority))throw bad('Mức ưu tiên không hợp lệ.');
  const status=existing?String(source.status||existing.status):'active';
  if(!['active','paused','done','archived'].includes(status))throw bad('Trạng thái không hợp lệ.');
  const note=String(source.note||'').trim();
  if(note.length>500)throw bad('Ghi chú tối đa 500 ký tự.');
  return {
    kind,name,target,startValue,startDate,targetDate,
    tier,inflation,priceDate,monthlyPlan:planRaw>0?Math.round(planRaw):null,annualRate:kind==='debt'||runway||!(rateRaw>0)?null:Math.round(rateRaw*100)/100,
    priority,icon:ICONS.includes(source.icon)?source.icon:DEFAULT_ICON[kind],color:COLORS.includes(source.color)?source.color:DEFAULT_COLOR[kind],
    note,links:cleanLinks(source.links,kind),status,breakdown
  };
}
function cleanEntry(input,{today,manualTotal,contributors=null}){
  const amount=Math.round(Number(input.amount));
  if(!Number.isFinite(amount)||amount===0||Math.abs(amount)>MAX_AMOUNT)throw bad('Số tiền góp không hợp lệ.');
  const date=input.date?String(input.date):today;
  if(!isDay(date)||date<'2000-01-01'||date>today)throw bad('Ngày góp không hợp lệ (không được ở tương lai).');
  if(manualTotal+amount<0)throw bad('Số tiền rút vượt quá số đã góp ghi tay cho mục tiêu này.');
  const note=String(input.note||'').trim().slice(0,200);
  // Người góp: chỉ có nghĩa ở mục tiêu của nhóm (id một thành viên); ở hồ sơ thường bỏ qua.
  const wanted=String(input.contributor||'').slice(0,64),contributor=contributors&&wanted?wanted:'';
  if(contributor&&!contributors.includes(contributor))throw bad('Người góp không thuộc nhóm này.');
  return {date,amount,note,contributor};
}
// ----- Góp tự động hằng tháng -----
// Chỉ mục tiêu tiết kiệm/cho vay. Ngày góp 1-28 (tránh tháng ngắn). Trả về cấu hình đã chuẩn hóa; tài khoản được máy chủ kiểm tra thêm với Firefly.
// Ngày góp 1–31: tháng không có ngày đó (31/11, 30/02) thì góp vào ngày cuối tháng, tháng sau lại đúng ngày đã chọn.
const CONTRIBUTION_MAX_DAY=31;
const daysInMonth=(year,month)=>new Date(Date.UTC(year,month,0)).getUTCDate();
const dayOf=(year,month,day)=>`${year}-${String(month).padStart(2,'0')}-${String(Math.min(day,daysInMonth(year,month))).padStart(2,'0')}`;
function cleanContribution(input){
  const mode=input?.mode==='auto'?'auto':'manual';
  if(mode==='manual')return {mode};
  const amount=Math.round(Number(input.amount)),day=Math.round(Number(input.day));
  const profileId=String(input.profileId||'').slice(0,64),sourceId=String(input.sourceId||''),targetId=String(input.targetId||'');
  if(!profileId||!/^\d{1,12}$/.test(sourceId)||!/^\d{1,12}$/.test(targetId))throw bad('Chọn tài khoản nguồn và tài khoản nhận tiền.');
  if(sourceId===targetId)throw bad('Tài khoản nguồn và tài khoản nhận phải khác nhau.');
  if(!Number.isFinite(amount)||amount<=0||amount>MAX_AMOUNT)throw bad('Số tiền góp mỗi tháng phải lớn hơn 0.');
  if(!Number.isFinite(day)||day<1||day>CONTRIBUTION_MAX_DAY)throw bad(`Ngày góp mỗi tháng từ 1 đến ${CONTRIBUTION_MAX_DAY}.`);
  return {mode,profileId,sourceId,targetId,amount,day};
}
// Ngày góp kế tiếp (từ hôm nay, kể cả hôm nay) cho ngày `day` của tháng.
function contributionNext(day,today){
  const [year,month,current]=today.split('-').map(Number);
  if(current<=Math.min(day,daysInMonth(year,month)))return dayOf(year,month,day);
  return month===12?dayOf(year+1,1,day):dayOf(year,month+1,day);
}
// Ngày bắt đầu của hóa đơn góp tự động: bills.js lặp theo ngày-trong-tháng của ngày bắt đầu (co lại ở tháng ngắn), nên ngày bắt đầu phải mang đúng `day`.
// Kỳ đầu rơi vào tháng ngắn (ngày 31 mà kỳ đầu là 30/11) thì lùi về tháng gần nhất có ngày đó; các kỳ trước `since` (hôm nay) không bao giờ được ghi.
function contributionAnchor(day,today){
  let [year,month]=contributionNext(day,today).split('-').map(Number);
  while(daysInMonth(year,month)<day){month-=1;if(month===0){month=12;year-=1}}
  return dayOf(year,month,day);
}

// Mục tiêu cần nhắc xử lý: đang theo đuổi (không tạm dừng/lưu trữ/hoàn thành), có hạn, và hạn còn không quá `days` ngày kể từ hôm nay HOẶC đã quá hạn mà chưa xử lý.
// rows: [{goal, view}]. Xếp theo hạn gần nhất (quá hạn lên đầu).
function dueSoon(rows,today,days=5){
  return rows.filter(({goal})=>goal.status==='active'&&isDay(goal.targetDate)&&dayDiff(today,goal.targetDate)<=days)
    .sort((a,b)=>String(a.goal.targetDate).localeCompare(String(b.goal.targetDate))||a.goal.name.localeCompare(b.goal.name,'vi'));
}
// ----- Tiền thực tế vào tài khoản gắn, theo tháng -----
// Để mục tiêu góp đều mà người dùng TỰ chuyển (không bật tự động) vẫn thấy tháng nào đã góp. Chỉ tài khoản gắn toàn bộ số dư (phần chia một phần không biết tiền vào là của mục tiêu nào);
// bỏ tiền chuyển qua lại giữa hai tài khoản cùng gắn với mục tiêu (không phải góp mới). transactionsByAccount: Map linkKey → giao dịch của tài khoản đó.
// extra: khoản chuyển vào tài khoản gắn MỘT PHẦN do nút Góp tiền ghi (goal_events kind 'move', đã cộng vào phần chia) — [{date, amount}].
function monthlyInflows({links,transactionsByAccount,today,months=3,extra=[]}){
  const keys=Array.from({length:months},(_,index)=>addMonths(`${today.slice(0,7)}-01`,index-months+1).slice(0,7));
  const rows=new Map(keys.map(month=>[month,{month,amount:0,count:0,lastDate:null}]));
  for(const item of extra||[]){
    const day=String(item.date||'').slice(0,10),row=rows.get(day.slice(0,7));if(!row||!(num(item.amount)>0))continue;
    row.amount+=num(item.amount);row.count++;if(!row.lastDate||day>row.lastDate)row.lastDate=day;
  }
  const counted=(links||[]).filter(link=>link.mode==='all'&&!link.missing),own=new Set(counted.map(link=>linkKey(link)));
  for(const link of counted){
    for(const item of transactionsByAccount.get(linkKey(link))||[]){
      if(String(item.destinationId)!==String(link.accountId)||own.has(linkKey({profileId:link.profileId,accountId:item.sourceId})))continue;
      const day=String(item.date||'').slice(0,10),row=rows.get(day.slice(0,7));if(!row||!(num(item.amount)>0))continue;
      row.amount+=num(item.amount);row.count++;if(!row.lastDate||day>row.lastDate)row.lastDate=day;
    }
  }
  return keys.map(month=>rows.get(month));
}
// ----- Tạm tính: số tháng sống được nếu đóng đủ BHXH (chỉ để hoạch định, KHÔNG vào tiến độ / tình trạng / số dư) -----
// Số dư hiện có (nhóm tài sản của mục tiêu) chi dần từng tháng; mỗi tháng chi = chi phí sinh hoạt − lương hưu của những người đã tới tháng hưởng (không âm).
// Mọi số theo giá hôm nay. Không tính lãi, thu nhập, tăng giá hay tăng lương ngoài các mốc lương đóng đã nhập (lương hưu do social.js tính từ các mốc đó).
// pensions: [{monthly, startIn}] — startIn: số tháng từ nay tới tháng bắt đầu hưởng (0 nếu đang hưởng). targetMonths: số tháng của mục tiêu.
// Trả: months (sống được bao nhiêu tháng; Infinity nếu lương hưu đủ trang trải trước khi hết tiền), needed / neededWithout (cần có để đủ targetMonths,
// có / không tính BHXH), coveredFrom (tháng thứ mấy kể từ nay thì lương hưu đủ trang trải chi phí, null nếu không bao giờ).
// ----- Báo cáo số tháng sống được: kế hoạch theo hồ sơ/nhóm (app_settings.runway_targets[scopeId]) -----
// target: mốc dài hạn {months, tier, level?} (level = mức tự do tài chính của mốc, không có = Độc lập);
// lifestyle: các mức tự do tài chính {classes: {hạng mục: 'need'|'want'} (chỉ hạng mục đã đổi khỏi mặc định), freedom / absolute: [{name, amount, per: 'month'|'year'}] khoản mơ ước};
// costChanges: chi phí sinh hoạt thay đổi theo thời gian, mỗi hạng mục một dòng {category, mode: 'end' (hết hẳn) | 'pct' (giảm pct%), pct, at: {month:'YYYY-MM'} | {child, age}};
// children: [{name, birth:'YYYY-MM'}] để đặt mốc theo tuổi con (vd. "khi bé Bin 22 tuổi"). Bản cũ costDrop {from, categories} đọc thành các dòng 'end' cùng mốc.
// retire: kịch bản về hưu {month: 'YYYY-MM', realRate: 0 | 0.02 | 0.04,
//   goalRoles: [{id, role, full}] vai trò tiền của từng mục tiêu khi nghỉ: 'live' (dùng để sống: giữ số đang có + phần sẽ góp tới lúc nghỉ theo kế hoạch,
//     full=true thì coi như góp đủ trước khi nghỉ) | 'spend' (chi cho mục tiêu: trừ số đang có khỏi tài sản); không có dòng = giữ nguyên số đang có.
//   Bản cũ goalIds (cộng phần còn thiếu) đọc thành 'live', excludeGoalIds (tài sản dành việc khác) thành 'spend' (trùng thì 'spend').
//   costRise: [{name, monthly}] chi phí mới phát sinh từ tháng nghỉ (vd. bảo hiểm sức khỏe tự mua khi mất bảo hiểm của công ty),
//   passiveIncome: [{name, monthly}] thu nhập thụ động bắt đầu từ tháng nghỉ (vd. cho thuê nhà; KHÔNG gồm lãi/cổ tức của tài sản đã có, phần đó nằm trong realRate),
//   people: [{id, month}] ai nghỉ khi nào, theo người đã nhập BHXH (id = profileId): month 'YYYY-MM' = nghỉ tháng riêng, null = không nghỉ sớm (làm và đóng BHXH tới tuổi nghỉ hưu);
//     người không có dòng nghỉ cùng tháng chung `month` (bản cũ không có people = mọi người nghỉ cùng tháng),
//   contribute: true = trước khi nghỉ vẫn góp hằng tháng cho các mục tiêu goalIds (tới khi đủ) thay vì cộng phần còn thiếu một lần}.
// Bản lưu cũ chỉ có {months, tier} (mốc dài hạn): normalizeRunwayPlan đọc được cả hai dạng.
const MONTH_RE=/^\d{4}-(0[1-9]|1[0-2])$/,RUNWAY_REAL_RATES=[0,0.02,0.04];
// Mốc dài hạn: số tháng + nhóm tài sản tính số tháng. Trống hoặc 0 = bỏ mốc (null).
// level: mức tự do tài chính của mốc (LIFESTYLE_LEVELS); không gửi hoặc mức Độc lập (mặc định) thì không lưu.
function cleanRunwayTarget(input={}){
  const raw=input.months;
  if(raw===null||raw===undefined||raw===''||Number(raw)===0)return null;
  const months=monthsField(raw,'Mốc số tháng'),tier=String(input.tier||'tier3'),level=input.level===undefined||input.level===null||input.level===''?LIFESTYLE_DEFAULT:String(input.level);
  if(!TIERS[tier])throw bad('Nhóm tài sản tính số tháng sống được không hợp lệ.');
  if(!LIFESTYLE_BY_KEY[level])throw bad('Mức tự do tài chính không hợp lệ.');
  return {months,tier,...(level!==LIFESTYLE_DEFAULT?{level}:{})};
}
// ----- Các mức tự do tài chính (báo cáo Tự do tài chính) -----
// 5 mức quen thuộc (Tony Robbins: Financial Security, Vitality, Independence, Freedom, Absolute Freedom). Chi phí mỗi mức dựng từ chi phí sinh hoạt TB
// theo hạng mục, mỗi hạng mục là thiết yếu (need) hoặc hưởng thụ (want): An toàn = thiết yếu; Tiện nghi = thiết yếu + ½ hưởng thụ;
// Độc lập = toàn bộ chi phí sinh hoạt hiện nay; Tự do = Độc lập + các khoản mơ ước; Tuyệt đối = Tự do + các khoản mơ ước lớn. Khoản mơ ước theo giá hôm nay.
const LIFESTYLE_LEVELS=[
  {key:'security',label:'An toàn tài chính',short:'An toàn',want:0,extras:[],desc:'Đủ các khoản thiết yếu'},
  {key:'vitality',label:'Tiện nghi tài chính',short:'Tiện nghi',want:0.5,extras:[],desc:'Thiết yếu + một nửa chi hưởng thụ hiện nay'},
  {key:'independence',label:'Độc lập tài chính',short:'Độc lập',want:1,extras:[],desc:'Giữ nguyên mức sống hiện nay'},
  {key:'freedom',label:'Tự do tài chính',short:'Tự do',want:1,extras:['freedom'],desc:'Mức sống hiện nay + các khoản mơ ước'},
  {key:'absolute',label:'Tự do tài chính tuyệt đối',short:'Tuyệt đối',want:1,extras:['freedom','absolute'],desc:'Sống như mong muốn, thêm cả khoản mơ ước lớn'}
];
const LIFESTYLE_DEFAULT='independence',LIFESTYLE_BY_KEY=Object.fromEntries(LIFESTYLE_LEVELS.map(level=>[level.key,level])),LIFESTYLE_EXTRA_KEYS=['freedom','absolute'];
const lifestyleName=value=>String(value??'').trim().normalize('NFC').toLowerCase();
// Thiết yếu hay hưởng thụ: theo lựa chọn đã lưu (classes, theo tên hạng mục), không có thì theo danh sách mặc định wantDefaults (health-config.json), còn lại là thiết yếu.
function livingClassOf(name,classes={},wantDefaults=[]){
  const key=lifestyleName(name);
  for(const [saved,value] of Object.entries(classes||{}))if(lifestyleName(saved)===key&&(value==='need'||value==='want'))return value;
  return (wantDefaults||[]).some(item=>lifestyleName(item)===key)?'want':'need';
}
// Khoản mơ ước nhập theo tháng hoặc theo năm (du lịch, đổi xe...): quy ra mỗi tháng.
const lifestyleExtraMonthly=item=>item?.per==='year'?num(item.amount)/12:num(item.amount);
// Hệ số của một hạng mục ở một mức: thiết yếu luôn 1, hưởng thụ theo mức (0 / 0,5 / 1). Dùng để mốc "chi phí thay đổi theo thời gian" chỉ trừ phần hạng mục có trong mức.
const lifestyleWeight=(levelKey,cls)=>cls==='want'?(LIFESTYLE_BY_KEY[levelKey]||LIFESTYLE_BY_KEY[LIFESTYLE_DEFAULT]).want:1;
// Chi phí mỗi mức từ chi phí sinh hoạt theo hạng mục [{name, amount (TB/tháng)}]. total (nếu có) = chi phí sinh hoạt TB đúng như báo cáo đang dùng:
// hưởng thụ = total − thiết yếu, để mức Độc lập luôn bằng đúng con số đó (danh sách hạng mục đã bỏ các hạng mục gần 0 hoặc âm).
function lifestyleCosts({categories=[],lifestyle=null,wantDefaults=[],total=null}){
  let need=0,want=0;
  for(const item of categories||[]){const amount=num(item.amount);if(livingClassOf(item.name,lifestyle?.classes,wantDefaults)==='want')want+=amount;else need+=amount}
  if(total!==null&&total!==undefined&&Number.isFinite(Number(total))){need=Math.min(need,Math.max(num(total),0));want=Math.max(num(total)-need,0)}
  const extras=Object.fromEntries(LIFESTYLE_EXTRA_KEYS.map(key=>[key,(lifestyle?.[key]||[]).reduce((sum,item)=>sum+lifestyleExtraMonthly(item),0)]));
  const levels=LIFESTYLE_LEVELS.map(level=>{const extra=level.extras.reduce((sum,key)=>sum+extras[key],0);return {...level,extra,cost:need+want*level.want+extra}});
  return {need,want,extras,levels};
}
// Lưu theo phạm vi (cùng kế hoạch số tháng sống được): classes chỉ giữ hạng mục người dùng đã đổi khỏi mặc định; freedom/absolute = khoản mơ ước.
function cleanLifestyle(input){
  if(input===null||input===undefined||input==='')return null;
  const classes={};
  for(const [name,value] of Object.entries(input.classes&&typeof input.classes==='object'&&!Array.isArray(input.classes)?input.classes:{}).slice(0,200)){
    const key=String(name).trim().slice(0,120);if(!key)continue;
    if(value!=='need'&&value!=='want')throw bad(`Hạng mục “${key}”: chỉ chọn thiết yếu hoặc hưởng thụ.`);
    classes[key]=value;
  }
  const items=(list,label)=>(Array.isArray(list)?list:[]).slice(0,15).map((item,index)=>{
    const amount=Math.round(Number(item?.amount)),per=item?.per==='year'?'year':'month';
    if(!Number.isFinite(amount)||amount<=0||amount>1e11)throw bad(`${label} thứ ${index+1}: số tiền không hợp lệ.`);
    return {name:String(item?.name??'').trim().slice(0,80)||`${label} ${index+1}`,amount,per};
  });
  const out={classes,freedom:items(input.freedom,'Khoản mơ ước mức Tự do'),absolute:items(input.absolute,'Khoản mơ ước mức Tuyệt đối')};
  return Object.keys(out.classes).length||out.freedom.length||out.absolute.length?out:null;
}
// Mốc theo tuổi con: tháng con tròn `age` tuổi (tháng sinh + age năm). Không có con đó / thiếu ngày sinh thì null.
function resolveCostAt(at,children=[]){
  if(at?.month&&MONTH_RE.test(at.month))return at.month;
  if(at?.child!==undefined){
    const child=(children||[]).find(item=>item.name===at.child),age=Number(at.age);
    if(!child||!MONTH_RE.test(String(child.birth||''))||!Number.isInteger(age))return null;
    return `${Number(child.birth.slice(0,4))+age}-${child.birth.slice(5,7)}`;
  }
  return null;
}
function cleanChildren(input){
  if(input===null||input===undefined||input==='')return [];
  return (Array.isArray(input)?input:[]).slice(0,6).map((item,index)=>{
    const name=String(item?.name??'').trim().slice(0,40),birth=String(item?.birth||'');
    if(!name)throw bad(`Con thứ ${index+1}: thiếu tên.`);
    if(!MONTH_RE.test(birth))throw bad(`Con thứ ${index+1} (${name}): tháng sinh không hợp lệ.`);
    return {name,birth};
  }).filter((item,index,list)=>list.findIndex(other=>other.name===item.name)===index);
}
function cleanCostChanges(input){
  if(input===null||input===undefined||input==='')return [];
  return (Array.isArray(input)?input:[]).slice(0,30).map((item,index)=>{
    const category=String(item?.category??'').trim().slice(0,120),mode=item?.mode==='pct'?'pct':'end',at=item?.at||{};
    if(!category)throw bad(`Dòng chi phí thứ ${index+1}: chọn hạng mục.`);
    let pct;
    if(mode==='pct'){pct=Math.round(Number(item.pct));if(!Number.isFinite(pct)||pct<1||pct>99)throw bad(`Dòng chi phí “${category}”: mức giảm phải từ 1 đến 99%.`)}
    let cleanAt;
    if(at.child!==undefined&&at.child!==null&&at.child!==''){
      const age=Math.round(Number(at.age));
      if(!Number.isFinite(age)||age<0||age>60)throw bad(`Dòng chi phí “${category}”: tuổi không hợp lệ.`);
      cleanAt={child:String(at.child).trim().slice(0,40),age};
    }else{
      if(!MONTH_RE.test(String(at.month||'')))throw bad(`Dòng chi phí “${category}”: chọn tháng bắt đầu.`);
      cleanAt={month:at.month};
    }
    return {category,mode,...(mode==='pct'?{pct}:{}),at:cleanAt};
  });
}
// Bản cũ: một mốc giảm cho cả nhóm hạng mục → mỗi hạng mục một dòng "hết hẳn" cùng mốc.
const costDropToChanges=drop=>drop&&MONTH_RE.test(String(drop.from||''))?(drop.categories||[]).map(category=>({category,mode:'end',at:{month:drop.from}})):[];
function cleanCostDrop(input){
  if(input===null||input===undefined||input==='')return null;
  const from=String(input.from||'');
  if(!MONTH_RE.test(from))throw bad('Tháng bắt đầu giảm chi phí không hợp lệ.');
  const categories=[...new Set((Array.isArray(input.categories)?input.categories:[]).map(item=>String(item??'').trim().slice(0,120)).filter(Boolean))].slice(0,60);
  return {from,categories};
}
// Vai trò tiền mục tiêu khi nghỉ. Không gửi goalRoles thì đọc bản cũ: goalIds → 'live', excludeGoalIds → 'spend' (trùng thì 'spend').
function cleanGoalRoles(input){
  const ids=list=>[...new Set((Array.isArray(list)?list:[]).map(Number).filter(id=>Number.isInteger(id)&&id>0))];
  const roles=new Map();
  if(Array.isArray(input.goalRoles)){
    for(const item of input.goalRoles){
      const id=Number(item?.id),role=String(item?.role||'');
      if(!Number.isInteger(id)||id<=0||!['live','spend'].includes(role))continue;
      roles.set(id,{id,role,...(role==='live'&&item.full===true?{full:true}:{})});
    }
  }else{
    for(const id of ids(input.goalIds))roles.set(id,{id,role:'live'});
    for(const id of ids(input.excludeGoalIds))roles.set(id,{id,role:'spend'});
  }
  return [...roles.values()].slice(0,40);
}
function cleanRetire(input){
  if(input===null||input===undefined||input==='')return null;
  const month=String(input.month||'');
  if(!MONTH_RE.test(month))throw bad('Tháng nghỉ làm không hợp lệ.');
  const realRate=Number(input.realRate)||0;
  if(!RUNWAY_REAL_RATES.includes(realRate))throw bad('Lãi thực sau lạm phát chỉ chọn 0%, 2% hoặc 4%/năm.');
  const goalRoles=cleanGoalRoles(input);
  const items=(list,label)=>(Array.isArray(list)?list:[]).slice(0,10).map((item,index)=>{
    const monthly=Math.round(Number(item?.monthly));
    if(!Number.isFinite(monthly)||monthly<=0||monthly>1e10)throw bad(`${label} thứ ${index+1}: số tiền mỗi tháng không hợp lệ.`);
    return {name:String(item?.name??'').trim().slice(0,80)||`${label} ${index+1}`,monthly};
  });
  const people=new Map();
  for(const item of (Array.isArray(input.people)?input.people:[]).slice(0,10)){
    const id=String(item?.id??'').trim(),own=item?.month===null||item?.month===undefined||item?.month===''?null:String(item.month);
    if(!/^[\w-]{1,80}$/.test(id))throw bad('Người nghỉ làm không hợp lệ.');
    if(own!==null&&!MONTH_RE.test(own))throw bad('Tháng nghỉ làm của từng người không hợp lệ.');
    people.set(id,{id,month:own});
  }
  return {month,realRate,goalRoles,costRise:items(input.costRise,'Chi phí phát sinh'),passiveIncome:items(input.passiveIncome,'Thu nhập thụ động'),people:[...people.values()]};
}
// Ai nghỉ khi nào (kịch bản về hưu). people: người đã nhập BHXH [{profileId, label, retireMonth (tháng đủ tuổi nghỉ hưu), netSalaries [{fromMonth, net}]}];
// retire: {month, people}. Mỗi người: nghỉ cùng tháng chung (common), tháng riêng (own) hoặc không nghỉ sớm (none = làm tới hết tháng đủ tuổi nghỉ hưu).
// Trả persons [{id, label, mode, stop ('YYYY-MM' tháng đầu tiên không đi làm), at (số tháng từ nay)}], startAt (người đầu tiên nghỉ = bắt đầu rút tài sản),
// endAt (người cuối cùng nghỉ) và incomes: thu nhập của người còn đi làm từ startAt tới tháng họ nghỉ, ước từ lương đóng BHXH sau phần người lao động đóng
// (chưa trừ thuế TNCN), theo từng mốc lương (kể cả mốc tăng lương tương lai) — dạng dòng tiền {label, monthly, startIn, endIn, work} như lương hưu.
function retirePeople({people=[],retire,today}){
  const common=retire?.month&&MONTH_RE.test(retire.month)?retire.month:null;
  const at=month=>Math.max(monthIndex(today,month),0),next=month=>{const [y,m]=month.split('-').map(Number);return m===12?`${y+1}-01`:`${y}-${String(m+1).padStart(2,'0')}`};
  const choices=new Map((retire?.people||[]).map(item=>[String(item.id),item.month??null]));
  const persons=(people||[]).filter(person=>person?.profileId).map(person=>{
    const own=choices.has(String(person.profileId)),month=own?choices.get(String(person.profileId)):common;
    const mode=!own?'common':month===null?'none':'own',stop=mode==='none'?(person.retireMonth?next(person.retireMonth):null):month;
    return {id:person.profileId,label:person.label||'',mode,stop,at:stop?at(stop):null,netSalaries:person.netSalaries||[]};
  }).filter(person=>person.at!==null);
  const starts=persons.map(person=>person.at);
  const startAt=starts.length?Math.min(...starts):common?at(common):0,endAt=starts.length?Math.max(...starts):startAt;
  const incomes=[];
  for(const person of persons){
    if(person.at<=startAt)continue;
    const rows=[...person.netSalaries].filter(row=>MONTH_RE.test(String(row?.fromMonth||''))&&num(row.net)>0).sort((a,b)=>a.fromMonth.localeCompare(b.fromMonth));
    rows.forEach((row,index)=>{
      const from=Math.max(startAt,monthIndex(today,row.fromMonth)),to=Math.min(person.at,index+1<rows.length?monthIndex(today,rows[index+1].fromMonth):Infinity);
      if(to>from)incomes.push({label:person.label,monthly:num(row.net),startIn:from,endIn:to,work:true});
    });
  }
  return {persons:persons.map(({netSalaries,...person})=>person),startAt,endAt,incomes};
}
function normalizeRunwayPlan(raw){
  if(!raw||typeof raw!=='object')return {target:null,costChanges:[],children:[],retire:null,lifestyle:null};
  const target=raw.target!==undefined?raw.target:(num(raw.months)>0?{months:num(raw.months),tier:raw.tier||'tier3'}:null);
  const costChanges=Array.isArray(raw.costChanges)?raw.costChanges:costDropToChanges(raw.costDrop);
  // Kịch bản cũ (goalIds / excludeGoalIds / contribute) đọc ra vai trò mục tiêu.
  const retire=raw.retire?{...raw.retire,goalRoles:Array.isArray(raw.retire.goalRoles)?raw.retire.goalRoles:cleanGoalRoles(raw.retire)}:null;
  if(retire){delete retire.goalIds;delete retire.excludeGoalIds;delete retire.contribute}
  return {target:target||null,costChanges,children:Array.isArray(raw.children)?raw.children:[],retire,lifestyle:raw.lifestyle&&typeof raw.lifestyle==='object'?raw.lifestyle:null};
}
// Cập nhật một phần: trường nào có trong input thì thay (months/tier/level → mốc dài hạn, costDrop, retire, lifestyle → các mức tự do tài chính), còn lại giữ như cũ.
function cleanRunwayPlan(input={},existing=null){
  const plan=normalizeRunwayPlan(existing);
  if('months' in input||'tier' in input)plan.target=cleanRunwayTarget(input);
  if('lifestyle' in input)plan.lifestyle=cleanLifestyle(input.lifestyle);
  if('costDrop' in input)plan.costChanges=costDropToChanges(cleanCostDrop(input.costDrop));
  if('costChanges' in input)plan.costChanges=cleanCostChanges(input.costChanges);
  if('children' in input)plan.children=cleanChildren(input.children);
  if('retire' in input)plan.retire=cleanRetire(input.retire);
  return plan;
}

// ----- Chi dần số dư (dòng thời gian, tạm tính BHXH, kịch bản về hưu) -----
// Giá hôm nay; tháng 0 = tháng này. Chi phí sinh hoạt đổi theo các mốc costSteps [{at, cost}] (vd. về già không còn chi phí con cái);
// lương hưu của mỗi người trừ vào chi phí từ tháng hưởng (startIn). Phần còn lại mới phải rút từ số dư (không âm).
const cleanCostSteps=steps=>(steps||[]).filter(step=>Number.isFinite(Number(step?.at))&&Number(step.at)>=0&&Number.isFinite(Number(step.cost))).map(step=>({at:Math.round(Number(step.at)),cost:Math.max(Number(step.cost),0)})).sort((a,b)=>a.at-b.at);
// Dòng tiền vào: lương hưu, thu nhập thụ động (từ startIn mãi mãi) hoặc thu nhập của người còn đi làm (tới trước endIn).
const pensionStreams=pensions=>(pensions||[]).filter(item=>num(item.monthly)>0).map(item=>({at:Math.max(0,Math.round(num(item.startIn))),until:item.endIn===undefined||item.endIn===null?Infinity:Math.round(num(item.endIn)),monthly:num(item.monthly)}));
function costAt(livingCost,steps,month){let cost=num(livingCost);for(const step of steps)if(month>=step.at)cost=step.cost;return cost}
function burnFunction({livingCost,pensions=[],costSteps=[]}){
  const steps=cleanCostSteps(costSteps),streams=pensionStreams(pensions);
  return month=>Math.max(costAt(livingCost,steps,month)-sum(streams.filter(item=>item.at<=month&&month<item.until).map(item=>item.monthly)),0);
}
// Không lãi, chi từ hôm nay: số tháng sống được, số cần có để đủ targetMonths (có / không tính lương hưu), tháng lương hưu bắt đầu lo hết chi phí.
// Chi phí chỉ giảm theo thời gian (mốc giảm chi phí, lương hưu cộng dần) nên phần phải rút không tăng lại.
function runwayWithPensions({assets,livingCost,pensions=[],targetMonths=0,costSteps=[]}){
  const cost=num(livingCost);
  if(!(cost>0))return null;
  const steps=cleanCostSteps(costSteps),streams=pensionStreams(pensions),burn=burnFunction({livingCost,pensions,costSteps:steps}),bare=burnFunction({livingCost,costSteps:steps});
  const bounds=[...new Set([0,...streams.map(item=>item.at),...streams.map(item=>item.until).filter(Number.isFinite),...steps.map(step=>step.at)])].sort((a,b)=>a-b);
  const segments=fn=>bounds.map((from,index)=>({from,to:index+1<bounds.length?bounds[index+1]:Infinity,burn:fn(from)}));
  const withPension=segments(burn),coveredFrom=withPension.find(segment=>segment.burn<=0)?.from??null;
  let months;
  if(num(assets)<=0)months=num(assets)/cost;
  else{
    let left=num(assets);
    for(const segment of withPension){
      if(segment.burn<=0){months=Infinity;break}
      const span=segment.to-segment.from;
      if(left<segment.burn*span){months=segment.from+left/segment.burn;break}
      left-=segment.burn*span;
    }
  }
  const target=Math.max(num(targetMonths),0);
  const total=list=>{let need=0;for(const segment of list){const to=Math.min(segment.to,target);if(to<=segment.from)break;need+=segment.burn*(to-segment.from)}return need};
  return {months,needed:total(withPension),neededWithout:total(segments(bare)),coveredFrom};
}
// Đường số dư theo tháng. Trước startAt (còn đi làm) số dư giữ nguyên; từ startAt mỗi tháng sinh lời thực realRate/năm (sau lạm phát) rồi trừ phần phải rút.
// Mặc định (startAt 0, realRate 0) cùng giả định với runwayWithPensions. Dừng khi về 0 hoặc tới horizon tháng.
// Trả points [{month, balance}] (điểm về 0 có month lẻ), emptyAt (tháng thứ mấy hết tiền, null nếu không hết trong horizon), forever (lương hưu đã lo hết chi phí).
// contributions: [{monthly, cap}] góp thêm mỗi tháng TRƯỚC startAt (còn đi làm), mỗi khoản dừng khi đã góp đủ cap; trả thêm contributed (tổng đã góp).
function drawdown({assets,livingCost,pensions=[],horizon,costSteps=[],startAt=0,realRate=0,contributions=[]}){
  const burn=burnFunction({livingCost,pensions,costSteps}),start=Math.max(0,Math.round(num(startAt))),growth=num(realRate)>0?Math.pow(1+num(realRate),1/12)-1:0;
  const streams=(contributions||[]).filter(item=>num(item.monthly)>0).map(item=>({monthly:num(item.monthly),left:item.cap===undefined||item.cap===null?Infinity:Math.max(num(item.cap),0)}));
  let balance=num(assets),contributed=0;
  const points=[{month:0,balance}],end=Math.max(1,Math.round(num(horizon)));
  if(balance<=0&&!streams.length)return {points,emptyAt:start,forever:false,contributed};
  for(let month=0;month<end;month++){
    if(month<start){for(const item of streams){const add=Math.min(item.monthly,item.left);item.left-=add;balance+=add;contributed+=add}points.push({month:month+1,balance});continue}
    if(balance<=0&&burn(month)>0){points.push({month,balance:0});return {points,emptyAt:month,forever:false,contributed}}
    const need=burn(month),grown=balance*(1+growth);
    if(need>0&&grown-need<=0){const at=month+grown/need;points.push({month:at,balance:0});return {points,emptyAt:at,forever:false,contributed}}
    balance=grown-need;points.push({month:month+1,balance});
  }
  return {points,emptyAt:null,forever:burn(end)<=0,contributed};
}
// Số cần có ở tháng startAt để chi đủ tới tháng endAt (cùng cách tính với drawdown: sinh lời trước, rút sau).
function drawdownNeeded({livingCost,pensions=[],costSteps=[],startAt=0,endAt,realRate=0}){
  const burn=burnFunction({livingCost,pensions,costSteps}),start=Math.max(0,Math.round(num(startAt))),growth=num(realRate)>0?Math.pow(1+num(realRate),1/12)-1:0;
  let need=0;
  for(let month=start;month<Math.round(num(endAt));month++)need+=burn(month)/Math.pow(1+growth,month-start+1);
  return need;
}
// Chi phí tăng thêm `delta` từ tháng `at` (vd. chi phí mới khi nghỉ làm), ghép với các mốc sẵn có: trả lại mốc tuyệt đối [{at, cost}].
function addCostFrom(livingCost,costSteps,at,delta){
  const steps=cleanCostSteps(costSteps),from=Math.max(0,Math.round(num(at)));
  if(!(num(delta)>0))return steps;
  const bounds=[...new Set([...steps.map(step=>step.at),from])].sort((a,b)=>a-b);
  return bounds.map(month=>({at:month,cost:costAt(livingCost,steps,month)+(month>=from?num(delta):0)}));
}
// Bậc chi phí từ các thay đổi {at (tháng thứ mấy kể từ nay), delta (+ tăng / − giảm mỗi tháng)}: trả mốc tuyệt đối [{at, cost}] (không âm).
function costStepsFrom(livingCost,deltas){
  const list=(deltas||[]).filter(item=>Number.isFinite(Number(item?.at))&&num(item.delta)!==0).map(item=>({at:Math.max(0,Math.round(num(item.at))),delta:num(item.delta)}));
  const bounds=[...new Set(list.map(item=>item.at))].sort((a,b)=>a-b);
  return bounds.map(at=>({at,cost:Math.max(num(livingCost)+sum(list.filter(item=>item.at<=at).map(item=>item.delta)),0)}));
}
const monthIndex=(today,month)=>{const [ty,tm]=String(today).slice(0,7).split('-').map(Number),[y,m]=String(month).slice(0,7).split('-').map(Number);return (y-ty)*12+(m-tm)};
// Tiền các mục tiêu khi nghỉ (startAt: số tháng từ nay tới tháng nghỉ). goals: [{id, name, remaining, monthly, deadline 'YYYY-MM', links}]; roles: goalRoles.
//   live  — giữ số đang có (đã nằm trong tài sản) + phần sẽ góp tới lúc nghỉ: theo mức góp hằng tháng; không đặt mức thì góp đều phần còn thiếu tới hạn;
//           không có cả hai thì không cộng; full = coi như góp đủ phần còn thiếu trước khi nghỉ (kèm mức cần góp mỗi tháng).
//   spend — trừ số đang có (trong nhóm tài sản tier) khỏi tài sản; phần góp thêm cũng tiêu cho mục tiêu nên không tính.
// Trả từng mục tiêu {role, current, basis, monthly, future, needMonthly} và tổng: spend (bị trừ), lump (cộng ngay khi nghỉ từ tháng này), contributions [{monthly, cap}] cho drawdown.
function retireGoalPlan({goals=[],roles=[],tier='tier3',startAt=0,today}){
  const byId=new Map((roles||[]).map(item=>[Number(item.id),item])),start=Math.max(0,Math.round(num(startAt)));
  const rows=goals.map(goal=>{
    const role=byId.get(Number(goal.id))||null,current=goalAssetsInTier(goal.links,tier),remaining=Math.max(num(goal.remaining),0);
    const toDeadline=goal.deadline&&today?monthIndex(today,goal.deadline):null;
    // Theo kế hoạch của mục tiêu (planBasis/planMonthly/planFuture); "góp đủ trước khi nghỉ" (full) thay bằng phần còn thiếu chia đều tới tháng nghỉ.
    let planBasis='none',planMonthly=0;
    if(remaining<=0.5)planBasis='done';
    else if(num(goal.monthly)>0){planBasis='monthly';planMonthly=num(goal.monthly)}
    else if(toDeadline!==null){planBasis='deadline';planMonthly=remaining/Math.max(toDeadline,1)}
    const planFuture=planBasis==='none'||planBasis==='done'?0:Math.min(remaining,planMonthly*start);
    const full=Boolean(role?.full)&&remaining>0.5,needMonthly=start>0?remaining/start:remaining;
    const basis=full?'full':planBasis,monthly=full?needMonthly:planMonthly,future=full?remaining:planFuture;
    return {...goal,role:role?.role||null,full,current,remaining,basis,monthly,future,planBasis,planMonthly,planFuture,needMonthly,toDeadline,deadlineAfterRetire:toDeadline!==null&&toDeadline>start};
  });
  const live=rows.filter(row=>row.role==='live'&&row.future>0.5),spendRows=rows.filter(row=>row.role==='spend');
  return {rows,spend:sum(spendRows.map(row=>row.current)),spendRows,liveFuture:sum(live.map(row=>row.future)),
    lump:start===0?sum(live.map(row=>row.future)):0,contributions:start>0?live.map(row=>({monthly:row.monthly,cap:row.future})):[]};
}
// Nhóm tài khoản thuộc từng nhóm tài sản của báo cáo Tự do tài chính (cùng cách chia với health.js).
const RUNWAY_TIER_GROUPS={tier1:['cash','earmarked','card','savings'],tier2:['cash','earmarked','card','savings','securities','realEstate','gold','forex']};
const inRunwayTier=(group,tier)=>tier==='tier3'||(RUNWAY_TIER_GROUPS[tier]||[]).includes(group);
// Phần tài sản (trong nhóm tier) đang gắn với một mục tiêu: các tài khoản gắn còn tồn tại, theo số tính vào mục tiêu (counted).
function goalAssetsInTier(links,tier){return sum((links||[]).filter(link=>!link.missing&&inRunwayTier(link.group,tier)).map(link=>Math.max(num(link.counted),0)))}
// Tuổi theo tháng (kịch bản về hưu: mốc dài hạn, số dư lúc về già). birth 'YYYY-MM-DD' (hoặc 'YYYY-MM'); month 'YYYY-MM'.
// monthAtAge: tháng tròn `age` tuổi; ageAtMonth: tuổi tròn trong tháng đó (đủ tuổi từ tháng sinh).
function monthAtAge(birth,age){const [y,m]=String(birth||'').split('-').map(Number);return y&&m?`${y+Math.round(num(age))}-${String(m).padStart(2,'0')}`:null}
function ageAtMonth(birth,month){const [by,bm]=String(birth||'').split('-').map(Number),[y,m]=String(month||'').split('-').map(Number);return by&&bm&&y&&m?y-by-(m<bm?1:0):null}
// Số dư của một đường tại tháng bất kỳ (nội suy giữa hai điểm; sau khi hết tiền là 0).
function balanceAt(points,month){
  if(!points.length)return 0;
  if(month<=points[0].month)return points[0].balance;
  for(let index=1;index<points.length;index++){const a=points[index-1],b=points[index];if(month<=b.month)return a.balance+(b.balance-a.balance)*(month-a.month)/(b.month-a.month||1)}
  return points.at(-1).balance<=0?0:points.at(-1).balance;
}

// ----- Tháng này cần góp: việc cần làm, không phải dự báo -----
// Góp đều = đặt mức góp mỗi tháng hoặc bật góp tự động; mục tiêu góp khi có phát sinh / chờ tài sản tăng giá không có khoản góp tháng nào (chỉ được đếm ở `adhoc`).
const contributesMonthly=goal=>num(goal.monthlyPlan)>0||goal.contribution?.mode==='auto';
// rows: [{goal, view, owner?, paid}] — paid: tiền đã vào tài khoản gắn + khoản góp tay trong tháng này (máy chủ tính). Số cần góp tháng này là mức NGƯỜI DÙNG ĐẶT
// (hoặc mức tự động), không phải mức tối thiểu để kịp hạn: đủ/thiếu khi tới hạn là chuyện tương lai, nằm ở trang chi tiết.
// state: done (đã góp đủ) · partial (đã góp một phần) · todo (chưa góp) · scheduled (góp tự động, chưa tới ngày chạy trong tháng).
// capacity: số để dành được trung bình mỗi tháng; chỉ dùng để cảnh báo khi tổng góp đều vượt nó (overCapacity).
function monthPlan(rows,today,capacity=null){
  const live=rows.filter(({goal,view})=>goal.status==='active'&&!view.achieved),day=Number(String(today).slice(8,10));
  const order={todo:0,partial:1,scheduled:2,done:3};
  const items=live.filter(({goal})=>contributesMonthly(goal)).map(({goal,owner,paid})=>{
    const auto=goal.contribution?.mode==='auto'?goal.contribution:null,amount=auto?num(auto.amount):num(goal.monthlyPlan),got=Math.max(num(paid),0),left=Math.max(amount-got,0);
    const state=left<=0.5?'done':auto&&num(auto.day)>=day?'scheduled':got>0.5?'partial':'todo';
    return {id:goal.id,name:goal.name,kind:goal.kind,icon:goal.icon,color:goal.color,owner:owner||null,amount,paid:got,left,state,autoDay:auto?num(auto.day):null};
  }).sort((a,b)=>order[a.state]-order[b.state]||b.left-a.left||a.name.localeCompare(b.name,'vi'));
  const total=sum(items.map(item=>item.amount)),cap=capacity===null||capacity===undefined||!Number.isFinite(Number(capacity))?null:Math.max(Math.round(Number(capacity)),0);
  return {month:String(today).slice(0,7),rows:items,total,paid:sum(items.map(item=>Math.min(item.paid,item.amount))),
    toDo:sum(items.filter(item=>['todo','partial'].includes(item.state)).map(item=>item.left)),scheduled:sum(items.filter(item=>item.state==='scheduled').map(item=>item.left)),
    capacity:cap,overCapacity:cap!==null&&total>cap+0.5,adhoc:live.filter(({goal})=>!contributesMonthly(goal)).length};
}

// ----- Ai góp bao nhiêu (mục tiêu của nhóm) -----
// parts: [{label, amount, source:'link'|'manual'}]; label rỗng = chưa rõ nguồn. Gộp theo nhãn người; phần trăm tính trên tổng phần dương.
function contributions(parts){
  const byLabel=new Map();
  for(const part of parts){
    const label=String(part.label||''),entry=byLabel.get(label)||{label,linked:0,manual:0};
    if(part.source==='manual')entry.manual+=num(part.amount);else entry.linked+=num(part.amount);
    byLabel.set(label,entry);
  }
  const rows=[...byLabel.values()].map(entry=>({...entry,amount:entry.linked+entry.manual})).filter(entry=>Math.abs(entry.amount)>=0.5);
  if(!rows.length)return null;
  const total=sum(rows.filter(entry=>entry.amount>0).map(entry=>entry.amount));
  for(const entry of rows)entry.percent=total>0&&entry.amount>0?entry.amount/total*100:0;
  rows.sort((a,b)=>(a.label===''?1:0)-(b.label===''?1:0)||b.amount-a.amount);
  return {total,rows};
}

// ----- Sổ tiết kiệm có kỳ hạn so với hạn mục tiêu -----
const DEPOSIT_TERMS=[1,3,6,9,12,24],NEAR_GAP_DAYS=30,IDLE_GAP_DAYS=45;
// Kỳ hạn dài nhất (trong các kỳ hạn app cho nhập) mà gửi từ `from` vẫn đáo hạn không muộn hơn hạn mục tiêu.
function suggestTerm(from,targetDate){
  let best=null;
  for(const months of DEPOSIT_TERMS){const date=addMonths(from,months);if(date<=targetDate)best={months,date,daysBefore:dayDiff(date,targetDate)}}
  return best;
}
// links: dòng đã resolveLinks (có `saving` = {maturityDate,...} nếu là sổ tiết kiệm chưa tất toán). Chỉ xét mục tiêu tiết kiệm/cho vay đang theo đuổi có hạn.
// notes: matured (đã đáo hạn chưa tất toán), after (đáo hạn sau hạn mục tiêu), early (đáo hạn sớm hơn hạn nhiều ngày, gợi ý tái tục), fit (khớp hạn).
// suggestion: kỳ hạn gửi mới hôm nay để đáo hạn đúng trước hạn mục tiêu, khi mục tiêu còn thiếu tiền và còn ít nhất một tháng.
function savingsAdvice({goal,view,links,today}){
  const out={notes:[],suggestion:null};
  if(!isSaving(goal.kind)||goal.status!=='active'||!isDay(goal.targetDate)||view.achieved||view.daysLeft<=0)return out;
  for(const link of links||[]){
    const saving=link.saving;
    if(!saving||link.missing||!(link.counted>0)||!isDay(saving.maturityDate))continue;
    const maturity=saving.maturityDate,gap=dayDiff(maturity,goal.targetDate);
    const base={account:link.name,accountId:link.accountId,profileId:link.profileId,maturityDate:maturity,amount:link.counted,gapDays:gap};
    if(maturity<today)out.notes.push({...base,code:'matured',level:'warn'});
    else if(gap<0)out.notes.push({...base,code:'after',level:'warn'});
    else if(gap>IDLE_GAP_DAYS)out.notes.push({...base,code:'early',level:'info',renew:suggestTerm(maturity,goal.targetDate)});
    else out.notes.push({...base,code:'fit',level:'ok'});
  }
  if(view.remaining>0&&view.daysLeft>=28)out.suggestion=suggestTerm(today,goal.targetDate);
  return out;
}

// Số tiền gõ tay trong ô chữ: "120.000.000", "120,000,000", "120 000 000đ", "120tr", "1,5 tỷ", "500k" → số đồng; không đọc được → 0.
// Ô kiểu number của trình duyệt bỏ mất cách gõ có dấu chấm (Chrome hiểu "120.000.000" thành 120, Safari iPhone thành rỗng).
const MONEY_UNITS={k:1e3,'nghìn':1e3,'ngàn':1e3,tr:1e6,'triệu':1e6,trieu:1e6,m:1e6,'tỷ':1e9,'tỉ':1e9,ty:1e9,b:1e9};
function parseMoneyText(text){
  const raw=String(text??'').normalize('NFC').toLowerCase().replace(/\s+/g,'').replace(/(vnđ|vnd|đồng|đ)$/,'');
  const match=raw.match(/^(\d[\d.,]*)([a-zàáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]*)$/);
  if(!match)return 0;
  const unit=match[2]?MONEY_UNITS[match[2]]:1;if(!unit)return 0;
  let digits=match[1];
  // Có đơn vị: một dấu phân cách mà sau nó không đúng 3 chữ số là phần thập phân (1,5 tỷ; 2.5tr); còn lại là phân cách hàng nghìn
  // (1.200tr = 1.200 triệu). Không đơn vị: mọi dấu là phân cách hàng nghìn.
  const decimal=unit>1&&/^\d+[.,](\d{1,2}|\d{4,})$/.test(digits);
  digits=decimal?digits.replace(',','.'):digits.replace(/[.,]/g,'');
  const value=Number(digits)*unit;
  return Number.isFinite(value)&&value>0?Math.round(value):0;
}

// Thứ tự hiển thị: đang theo đuổi trước, rồi ưu tiên cao, hạn gần, tên.
function sortRows(rows){
  const rank={active:0,paused:1,done:2,archived:3};
  return [...rows].sort((a,b)=>(rank[a.goal.status]-rank[b.goal.status])||(a.goal.priority-b.goal.priority)||String(a.goal.targetDate||'9999').localeCompare(String(b.goal.targetDate||'9999'))||a.goal.name.localeCompare(b.goal.name,'vi'));
}

const api={monthAtAge,ageAtMonth,allocationsByAccount,allocationText,allocationChanges,checkAllocations,nameLinks,missingLinks,holdsLinks,contributeSources,contributeReceivers,planLink,linksAfterMove,contributionPreview,reservedByAccount,spendWarning,CONTRIBUTE_RECEIVER_GROUPS,CONTRIBUTE_MOVE_GROUPS,GENERAL_RATE,GENERAL_LABEL,NO_GROWTH_LABEL,cleanPriceIndices,breakdownRateIds,yearsFactor,growthFactor,rateInfo,plainLabel,isCalcParam,matchGoalByName,slugId,breakdownToRows,rowsToCsv,BREAKDOWN_SAMPLE,BREAKDOWN_HEADER,cleanBreakdown,breakdownSchedule,breakdownGoalFields,breakdownPlan,simulateFund,BREAKDOWN_LIMITS,addCostFrom,costStepsFrom,costAt,retireGoalPlan,retirePeople,resolveCostAt,cleanCostChanges,cleanChildren,cleanGoalRoles,monthIndex,goalAssetsInTier,inRunwayTier,RUNWAY_TIER_GROUPS,contributionAnchor,cleanRunwayTarget,cleanCostDrop,cleanRetire,normalizeRunwayPlan,cleanRunwayPlan,LIFESTYLE_LEVELS,LIFESTYLE_DEFAULT,livingClassOf,lifestyleExtraMonthly,lifestyleWeight,lifestyleCosts,cleanLifestyle,parseMoneyText,drawdownNeeded,drawdown,balanceAt,runwayWithPensions,monthlyInflows,cleanInflationSteps,inflationFactor,averageInflation,KINDS,TIERS,isSaving,COLORS,ICONS,PRESETS,STATUS_LABELS,MILESTONES,MONTH_DAYS,isDay,dayDiff,addDays,addMonths,monthsToReach,requiredMonthly,projection,buildSeries,paceOf,evaluate,linkKey,resolveLinks,allocationReport,allocatedByAccount,dueSoon,summarize,inflatedTarget,cleanContribution,contributionNext,CONTRIBUTION_MAX_DAY,monthPlan,contributesMonthly,mergeSharedLinks,contributions,suggestTerm,savingsAdvice,savingCapacity,clean,cleanEntry,sortRows,roundUp,linkChanges,rebasedStart};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else globalThis.HomeWalletGoals=api;
