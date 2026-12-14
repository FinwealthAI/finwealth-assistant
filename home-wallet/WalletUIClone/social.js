// Bảo hiểm xã hội bắt buộc (khu vực doanh nghiệp): từ lịch sử mức lương đóng, ước tính đã đủ điều kiện hưởng lương hưu chưa,
// ngày bắt đầu hưởng và mức lương hưu hằng tháng, kèm mức đóng hằng tháng của người lao động và công ty theo tỷ lệ luật.
// Không gọi mạng và không đụng vào Firefly (không đọc, không ghi giao dịch): nhận người, các mốc lương đóng rồi trả kết quả, nên dễ kiểm thử.
// Mọi tham số luật (tỷ lệ đóng, tuổi nghỉ hưu, tỷ lệ hưởng, hệ số trượt giá, lương cơ sở) nằm ở health-config.json mục socialInsurance.
// Số tiền lương hưu tính theo "giá hôm nay": lương các tháng đã qua nhân hệ số trượt giá, các tháng sau coi như hệ số 1 (không tính lạm phát tương lai).
// Giả định đóng liên tục từ tháng đầu tiên đến tháng đủ tuổi nghỉ hưu; đây là ước tính, số chính thức do cơ quan BHXH tính.

const fail=message=>Object.assign(new Error(message),{status:400});
const num=value=>Number(value)||0;
const MONTH=/^\d{4}-(0[1-9]|1[0-2])$/;
const isDay=value=>/^\d{4}-\d{2}-\d{2}$/.test(String(value||''))&&!Number.isNaN(Date.parse(`${value}T00:00:00Z`))&&new Date(`${value}T00:00:00Z`).toISOString().slice(0,10)===value;
const monthIndex=month=>Number(month.slice(0,4))*12+Number(month.slice(5,7))-1;
const monthOf=index=>`${Math.floor(index/12)}-${String(index%12+1).padStart(2,'0')}`;
const SEXES=['male','female'];

function settings(config){
  const raw=config?.socialInsurance;
  if(!raw||!raw.pensionRate||!raw.rates||!raw.retirementAge)throw new Error('Thiếu mục socialInsurance trong health-config.json.');
  return raw;
}

// Người nhập: ngày sinh và giới tính quyết định tuổi nghỉ hưu và tỷ lệ hưởng.
function personInput(body){
  const birth=String(body?.birth||''),sex=String(body?.sex||'');
  if(!isDay(birth)||birth<'1920-01-01'||birth>new Date().toISOString().slice(0,10))throw fail('Ngày sinh không hợp lệ.');
  if(!SEXES.includes(sex))throw fail('Giới tính phải là nam hoặc nữ.');
  return {birth,sex};
}
// Một mốc lương đóng: từ tháng nào mức lương đóng BHXH là bao nhiêu (đến khi có mốc mới hơn).
function salaryInput(body){
  const fromMonth=String(body?.fromMonth||''),salary=Math.round(Number(body?.salary)),note=String(body?.note??'').trim().slice(0,120);
  if(!MONTH.test(fromMonth)||fromMonth<'1995-01'||fromMonth>'2100-12')throw fail('Tháng áp dụng không hợp lệ (định dạng năm-tháng).');
  if(!Number.isFinite(salary)||salary<=0||salary>1e9)throw fail('Mức lương đóng BHXH phải là số tiền hợp lệ (đồng/tháng).');
  return {fromMonth,salary,note};
}

function addYears(day,years){
  const [y,m,d]=day.split('-').map(Number),date=new Date(Date.UTC(y+years,m-1,d));
  if(date.getUTCMonth()!==m-1)date.setUTCDate(0); // 29/02 sang năm không nhuận: lùi về 28/02
  return date.toISOString().slice(0,10);
}
// Số năm tính hưởng: số tháng lẻ 1-6 tính nửa năm, 7-11 tháng tính một năm.
function countedYears(months){const years=Math.floor(months/12),rest=months%12;return years+(rest===0?0:rest<=6?0.5:1)}
// Tỷ lệ hưởng theo số năm đóng: giữa hai mốc nội suy tuyến tính, sau mốc cuối cộng thêm mỗi năm, không quá trần.
function pensionRate(rule,years,max){
  const points=rule.points;
  if(years<points[0][0])return null;
  let index=0;points.forEach(([from],i)=>{if(years>=from)index=i});
  const [from,rate]=points[index],next=points[index+1];
  const value=next?rate+(next[1]-rate)*(years-from)/(next[0]-from):rate+num(rule.perYearAfter)*(years-from);
  return Math.min(max,Math.round(value*10000)/10000);
}
// Số năm đóng để chạm tỷ lệ trần (để hiện "đóng đủ N năm thì được tối đa").
function yearsForMax(rule,max){
  const last=rule.points[rule.points.length-1];
  return last[1]>=max?last[0]:last[0]+(max-last[1])/num(rule.perYearAfter);
}
const capAt=(cfg,index)=>{
  let base=null;for(const [from,value] of cfg.luongCoSo)if(index>=monthIndex(from))base=value;
  return base===null?Infinity:base*cfg.capTimes;
};
function factorFor(cfg,year,missing){
  const table=cfg.adjustFactors,years=Object.keys(table).map(Number).sort((a,b)=>a-b);
  if(table[year]!==undefined)return table[year];
  if(year>years[years.length-1])return 1;
  missing.add(year);return table[years[0]];
}
function breakdown(base,list){
  const items=list.map(item=>({key:item.key,label:item.label,rate:item.rate,amount:Math.round(base*item.rate)}));
  return {items,rate:items.reduce((total,item)=>total+item.rate,0),total:items.reduce((total,item)=>total+item.amount,0)};
}
const ageParts=(birth,today)=>{
  const [by,bm,bd]=birth.split('-').map(Number),[ty,tm,td]=today.split('-').map(Number);
  let months=(ty-by)*12+(tm-bm);if(td<bd)months-=1;
  return {years:Math.floor(months/12),months:months%12,totalMonths:months};
};
const spanParts=months=>({years:Math.floor(months/12),months:months%12,totalMonths:months});
// Số tháng tròn từ ngày from đến ngày to (to không sớm hơn from).
const monthsUntil=(from,to)=>{
  const [fy,fm,fd]=from.split('-').map(Number),[ty,tm,td]=to.split('-').map(Number);
  let months=(ty-fy)*12+(tm-fm);if(td<fd)months-=1;
  return spanParts(Math.max(0,months));
};

// person: {birth,sex} | null; salaries: [{id,fromMonth,salary,note}]; today: 'YYYY-MM-DD'.
// stopMonth ('YYYY-MM', tùy chọn): ngừng đóng từ tháng đó (vd. nghỉ làm sớm) — tháng cuối có đóng là tháng liền trước; lương hưu vẫn nhận từ tuổi nghỉ hưu.
function compute({person,salaries,today,config,stopMonth=null}){
  const cfg=settings(config);
  if(!person)return {configured:false,needs:'person'};
  const rows=[...salaries].sort((a,b)=>a.fromMonth.localeCompare(b.fromMonth));
  if(!rows.length)return {configured:false,needs:'salary',person};

  const todayIndex=monthIndex(today.slice(0,7)),first=monthIndex(rows[0].fromMonth);
  const salaryAt=index=>{let current=rows[0];for(const row of rows)if(monthIndex(row.fromMonth)<=index)current=row;return current};
  const notes=[],missing=new Set();

  // Số tháng đã đóng: các tháng đã kết thúc (tháng hiện tại chưa tính), giả định đóng liên tục từ mốc đầu tiên.
  const paidMonths=Math.max(0,todayIndex-first);
  const milestoneIndex=first+cfg.minYears*12-1,milestoneMonth=monthOf(milestoneIndex);

  // Tuổi nghỉ hưu và thời điểm hưởng: nghỉ hưu vào cuối tháng đủ tuổi, lương hưu hưởng từ ngày đầu tháng liền sau (theo cấu hình).
  const retireAge=cfg.retirementAge[person.sex],reachDay=addYears(person.birth,retireAge),reachMonth=reachDay.slice(0,7),reachIndex=monthIndex(reachMonth);
  const reached=reachDay<=today,age=ageParts(person.birth,today);
  const transition=cfg.roadmapCompleteBirth?.[person.sex];
  if(transition&&person.birth.slice(0,7)<transition)notes.push(`Người sinh trước ${transition.slice(5)}/${transition.slice(0,4)} áp dụng lộ trình tuổi nghỉ hưu chuyển tiếp, ${retireAge} tuổi chỉ là ước tính.`);

  // Tháng cuối cùng có đóng: đến tháng đủ tuổi; nếu đã đủ tuổi thì chỉ tính đến hết tháng trước.
  let endIndex=reached?Math.min(reachIndex,todayIndex-1):reachIndex;
  if(/^\d{4}-\d{2}$/.test(String(stopMonth||'')))endIndex=Math.min(endIndex,Math.max(monthIndex(stopMonth)-1,todayIndex-1));
  const totalMonths=Math.max(0,endIndex-first+1);
  const reachesMinYears=totalMonths>=cfg.minYears*12;
  const startIndex=Math.max(reachIndex+(cfg.pensionStartsNextMonth?1:0),reachesMinYears?milestoneIndex+1:0);

  // Mức bình quân tiền lương đóng (quy về giá hôm nay) và lương hưu.
  let sum=0;const capped=new Set();
  for(let index=first;index<=endIndex;index++){
    const salary=salaryAt(index).salary,cap=capAt(cfg,index),used=Math.min(salary,cap);
    if(used<salary)capped.add(monthOf(index).slice(0,4));
    sum+=used*factorFor(cfg,Number(monthOf(index).slice(0,4)),missing);
  }
  const average=totalMonths?sum/totalMonths:0,counted=countedYears(totalMonths);
  const rule=cfg.pensionRate[person.sex],rate=reachesMinYears?pensionRate(rule,counted,cfg.maxRate):null;
  const pension=rate===null?null:Math.round(average*rate);
  if(missing.size)notes.push(`Chưa có hệ số trượt giá cho năm ${[...missing].join(', ')}; tạm dùng hệ số của năm đầu bảng.`);
  if(capped.size)notes.push(`Mức lương đóng vượt trần ${capAt(cfg,todayIndex)/1e6} triệu/tháng (20 lần lương cơ sở) ở năm ${[...capped].join(', ')}: phần vượt không tính.`);

  // Mức đóng hằng tháng theo luật với mức lương đang áp dụng (dòng gần nhất không muộn hơn tháng hiện tại).
  const current=salaryAt(todayIndex),currentCap=capAt(cfg,todayIndex),base=Math.min(current.salary,currentCap);
  const employee=breakdown(base,cfg.rates.employee),employer=breakdown(base,cfg.rates.employer);
  let paidEmployee=0,paidEmployer=0;
  for(let index=first;index<todayIndex;index++){
    const used=Math.min(salaryAt(index).salary,capAt(cfg,index));
    paidEmployee+=Math.round(used*employee.rate);paidEmployer+=Math.round(used*employer.rate);
  }

  const list=rows.map((row,i)=>{
    const from=monthIndex(row.fromMonth),next=rows[i+1]?monthIndex(rows[i+1].fromMonth):null;
    const rowBase=Math.min(row.salary,capAt(cfg,from));
    return {id:row.id,fromMonth:row.fromMonth,toMonth:next===null?null:monthOf(next-1),salary:row.salary,note:row.note||'',employee:breakdown(rowBase,cfg.rates.employee).total,
      state:from>todayIndex?'future':(next===null||next>todayIndex)?'current':'past'};
  });
  const last=rows[rows.length-1];

  const ageOk=reached,yearsOk=paidMonths>=cfg.minYears*12;
  return {
    configured:true,person,asOf:today,
    paid:{count:paidMonths,...spanParts(paidMonths),firstMonth:rows[0].fromMonth,employee:paidEmployee,employer:paidEmployer},
    conditions:{
      eligible:ageOk&&yearsOk,
      age:{ok:ageOk,required:retireAge,current:age,reachDay,remaining:ageOk?null:monthsUntil(today,reachDay)},
      years:{ok:yearsOk,required:cfg.minYears,paidMonths,missingMonths:Math.max(0,cfg.minYears*12-paidMonths),reachMonth:milestoneMonth,projectedAtRetirement:spanParts(totalMonths)}
    },
    pension:{
      startDate:`${monthOf(startIndex)}-01`,retireMonth:reachMonth,eligibleNow:ageOk&&yearsOk,
      monthsUntilStart:Math.max(0,startIndex-todayIndex),until:spanParts(Math.max(0,startIndex-todayIndex)),
      contributionMonths:totalMonths,contributionYears:spanParts(totalMonths),countedYears:counted,
      average:Math.round(average),rate,maxRate:cfg.maxRate,yearsForMax:yearsForMax(rule,cfg.maxRate),monthly:pension,
      reason:rate===null?`Đến tuổi nghỉ hưu mới đóng ${spanParts(totalMonths).years} năm ${spanParts(totalMonths).months} tháng, chưa đủ ${cfg.minYears} năm.`:null
    },
    contribution:{salary:current.salary,base,capped:base<current.salary,cap:currentCap,employee,employer,total:employee.total+employer.total,
      auto:{fromMonth:last.fromMonth,salary:last.salary,untilMonth:reachMonth,futureAdjusted:rows.some(row=>monthIndex(row.fromMonth)>todayIndex)}},
    salaries:list,
    params:{checkedAt:cfg.checkedAt,minYears:cfg.minYears,retirementAge:retireAge,maxRate:cfg.maxRate,adjustNote:cfg.adjustNote,sources:cfg.sources||[]},
    notes
  };
}

module.exports={settings,personInput,salaryInput,compute,countedYears,pensionRate,addYears,SEXES};
