'use strict';
// Lịch "Sắp tới" ở Trang chủ: gom các mốc tiền sắp đến từ thẻ tín dụng, hóa đơn định kỳ, bảo hiểm, sổ tiết kiệm và hạn mục tiêu.
// Không đọc dữ liệu ngoài: nhận kết quả đã tải của từng nguồn (null nếu nguồn đó lỗi) và trả về một danh sách theo ngày.
const billsLib=require('./bills');

const DAY=86400000;
const num=value=>Number(value)||0;
const isDay=value=>/^\d{4}-\d{2}-\d{2}$/.test(value||'');
const addDays=(date,days)=>new Date(Date.parse(`${date}T00:00:00Z`)+days*DAY).toISOString().slice(0,10);
const dayDiff=(from,to)=>Math.round((Date.parse(`${to}T00:00:00Z`)-Date.parse(`${from}T00:00:00Z`))/DAY);
const shortDay=date=>`${date.slice(8,10)}/${date.slice(5,7)}`;
const PERIOD_TEXT={year:'hằng năm',half:'nửa năm một lần',quarter:'hằng quý',month:'hằng tháng'};
const MAX_OVERDUE_BILL_DAYS=31;

// Mỗi mốc: date, kind (card | bill | insurance | savings | goal), direction (out: tiền ra, in: tiền về, info: chỉ báo ngày),
// title, detail (chữ), parts (các khoản kèm số tiền {label, amount}), amount (số tiền chính, null nếu không có), estimated, target (nơi bấm mở), who.
function cardItems(cards,today,until){
  const items=[];
  for(const card of cards||[]){
    if(!card.active||!card.configured||!card.statement)continue;
    const statement=payableStatement(card),who=card.profileName||'';
    if(statement&&statement.due<=until){
      const late=statement.status==='overdue';
      items.push({key:`card:${card.id}:${statement.close}`,date:statement.due,kind:'card',direction:'out',title:`Thanh toán thẻ ${card.name}`,
        detail:`Sao kê chốt ${shortDay(statement.close)}${statement.estimated?' · số ước tính từ sổ, chưa nhập sao kê ngân hàng':''}${late&&statement.lateInterest+statement.lateFee>0?` · phạt/lãi ước tính ${Math.round(statement.lateInterest+statement.lateFee).toLocaleString('vi-VN')} đ`:''}`,
        amount:statement.remaining,estimated:statement.estimated,parts:statement.minDue>0&&statement.minDue<statement.remaining?[{label:'Tối thiểu',amount:statement.minDue}]:[],target:{page:'cards'},who});
    }
    // Kỳ sao kê kế tiếp: số tiền tạm tính bằng dư nợ hiện tại trừ phần đã nằm trong sao kê chưa trả; còn tăng đến ngày chốt.
    const nextDue=card.cycle?.nextDue;
    if(isDay(nextDue)&&nextDue<=until&&nextDue>=today){
      const carried=statement&&['due','overdue'].includes(statement.status)?statement.remaining:0,pending=Math.max(0,Math.round(num(card.debt)-carried));
      if(pending>0)items.push({key:`card:${card.id}:${card.cycle.nextClose}`,date:nextDue,kind:'card',direction:'out',title:`Thanh toán thẻ ${card.name}`,
        detail:`Sao kê chốt ${shortDay(card.cycle.nextClose)} · tạm tính theo dư nợ hôm nay, còn tăng nếu bạn quẹt tiếp`,amount:pending,estimated:true,parts:[],target:{page:'cards'},who});
    }
  }
  return items;
}
// Sao kê gần nhất còn phải trả (due/overdue); đã trả hay không nợ thì không có mốc.
function payableStatement(card){const statement=card.statement;return statement&&['due','overdue'].includes(statement.status)?statement:null}

function billItems(rows,today,until){
  const items=[];
  for(const row of rows||[]){
    if(!row.active)continue;
    const rule=row.rule||null,direction=rule?.direction==='income'?'in':'out';
    const amount=num(rule?.amount)>0?num(rule.amount):num(row.amountAvg)||(num(row.amountMin)+num(row.amountMax))/2;
    const paid=new Set((row.paidDates||[]).map(entry=>entry.due||entry.date)),last=row.endDate&&row.endDate<until?row.endDate:until;
    // Firefly đã trả về kỳ chưa trả kế tiếp; các kỳ sau nó trong khoảng nhìn tính tiếp theo lịch của hóa đơn.
    const dates=new Set();
    if(isDay(row.nextDate)&&row.nextDate>=addDays(today,-MAX_OVERDUE_BILL_DAYS)&&row.nextDate<=last)dates.add(row.nextDate);
    const since=isDay(row.nextDate)&&row.nextDate>today?row.nextDate:today;
    for(const date of billsLib.dueDates({first:row.date,freq:row.repeatFreq,skip:row.skip,since,until:last}))dates.add(date);
    for(const date of dates){
      if(paid.has(date)||date<row.date)continue;
      const note=[row.repeatLabel,rule?.auto?'tự ghi chép':null,rule?.direction==='invest'&&rule.targetName?`chuyển vào ${rule.targetName}`:null].filter(Boolean).join(' · ');
      items.push({key:`bill:${row.id}:${date}`,date,kind:'bill',direction,title:row.name,detail:note,amount:Math.round(amount),estimated:!(num(row.amountMin)>0&&row.amountMin===row.amountMax)&&!(num(rule?.amount)>0),parts:[],target:{page:'bills'},who:row.profileName||''});
    }
  }
  return items;
}

function insuranceItems(contracts,today,until){
  const items=[];
  for(const contract of contracts||[]){
    const who=contract.profileName||'',insured=contract.insured?` · người được bảo hiểm ${contract.insured}`:'';
    if(contract.status==='active'){
      for(const period of contract.periods||[]){
        if(!period.enforced||num(period.paid)>0||!isDay(period.date))continue;
        const graceEnd=period.graceEnd||period.date;
        if(graceEnd<today||period.date>until)continue;
        const late=period.date<today,renewal=contract.phase==='renewal';
        items.push({key:`insurance:${contract.id}:${period.date}`,date:period.date,kind:'insurance',direction:'out',title:`${renewal?'Tái tục':'Đóng phí'} ${contract.name}`,
          detail:`${contract.insurer||'Bảo hiểm'}${PERIOD_TEXT[contract.premiumPeriod]?` · ${PERIOD_TEXT[contract.premiumPeriod]}`:''}${late?` · còn ${dayDiff(today,graceEnd)} ngày ân hạn trước khi mất hiệu lực`:''}${insured}`,
          amount:num(contract.premiumAmount)||null,estimated:false,parts:[],target:{page:'insurance',id:contract.id},who});
      }
      if(isDay(contract.endDate)&&contract.endDate>=today&&contract.endDate<=until)
        items.push({key:`insurance-end:${contract.id}:${contract.endDate}`,date:contract.endDate,kind:'insurance',direction:'info',title:`Hết hạn hợp đồng ${contract.name}`,
          detail:`${contract.insurer||'Bảo hiểm'}${insured} · cần tái tục hoặc mua hợp đồng mới để không gián đoạn`,amount:null,estimated:false,parts:[],target:{page:'insurance',id:contract.id},who});
    }
  }
  return items;
}

function savingsItems(accounts,today,until){
  const items=[];
  for(const account of accounts||[]){
    const meta=account.savingMeta;
    if(account.typeLabel!=='savingAsset'||!account.active||!meta||meta.settledDate||!isDay(meta.maturityDate))continue;
    if(meta.maturityDate<today||meta.maturityDate>until)continue;
    const principal=Math.max(0,Math.round(num(account.balance)));if(!principal)continue;
    const rate=num(account.interest),interest=rate>0&&isDay(meta.startDate)?Math.round(principal*rate/100*Math.max(0,dayDiff(meta.startDate,meta.maturityDate))/365):0;
    // Sổ gắn với mục tiêu có hạn: báo hạn mục tiêu gần nhất và sổ đáo hạn trước hay sau hạn đó.
    const goal=[...(account.goals||[])].filter(item=>isDay(item.targetDate)).sort((a,b)=>a.targetDate.localeCompare(b.targetDate))[0];
    const goalNote=goal?` · gắn với mục tiêu “${goal.name}” (hạn ${goal.targetDate.split('-').reverse().join('/')}${goal.targetDate<meta.maturityDate?`, sổ đáo hạn sau hạn ${dayDiff(goal.targetDate,meta.maturityDate)} ngày: cân nhắc rút trước hạn hoặc dời hạn mục tiêu`:', kịp hạn'})`:'';
    items.push({key:`savings:${account.id}:${meta.maturityDate}`,date:meta.maturityDate,kind:'savings',direction:'in',title:`Sổ tiết kiệm đáo hạn: ${account.name}`,
      detail:`${meta.bank||'Ngân hàng'}${rate>0?` · lãi ${rate.toLocaleString('vi-VN',{maximumFractionDigits:2})}%/năm`:''}${interest?' · lãi ước tính theo lãi đơn đến ngày đáo hạn':''}${goalNote}`,
      amount:principal+interest,estimated:interest>0,parts:interest?[{label:'Gốc',amount:principal},{label:'Lãi',amount:interest}]:[],target:{page:'savings'},who:account.profileName||''});
  }
  return items;
}

// Hạn mục tiêu tài chính (goals.js): chỉ báo ngày, không có số tiền nên không cộng vào tổng phải trả. Chỉ mục tiêu đang theo đuổi, chưa đạt, còn trong hạn.
function goalItems(goals,today,until){
  const items=[];
  for(const goal of goals||[]){
    if(goal.status!=='active'||goal.achieved||!isDay(goal.targetDate)||goal.targetDate<today||goal.targetDate>until)continue;
    const money=value=>`${Math.round(num(value)).toLocaleString('vi-VN')} đ`,months=value=>`${(Math.round(num(value)*10)/10).toLocaleString('vi-VN')} tháng sống`;
    const parts=[`đã đạt ${Math.round(num(goal.percent))}%`,`còn thiếu ${goal.unit==='months'?months(goal.remaining):money(goal.remaining)}`];
    // "Cần góp mỗi tháng" chỉ có nghĩa với mục tiêu góp đều; mục tiêu góp khi phát sinh / chờ tăng giá đã có "còn thiếu".
    if(goal.regular&&num(goal.requiredMonthly)>0)parts.push(`cần góp ${money(goal.requiredMonthly)}/tháng`);
    items.push({key:`goal:${goal.id}:${goal.targetDate}`,date:goal.targetDate,kind:'goal',direction:'info',title:`Hạn mục tiêu: ${goal.name}`,detail:parts.join(' · '),amount:null,estimated:false,parts:[],target:{page:'goals',id:goal.id},who:goal.who||''});
  }
  return items;
}

function build({today,days=30,cards=null,bills=null,insurance=null,accounts=null,goals=null,errors=[]}){
  const horizon=Math.min(120,Math.max(1,Math.round(num(days))||30)),until=addDays(today,horizon);
  const items=[...cardItems(cards,today,until),...billItems(bills,today,until),...insuranceItems(insurance,today,until),...savingsItems(accounts,today,until),...goalItems(goals,today,until)]
    .map(item=>{const daysLeft=dayDiff(today,item.date);return {...item,daysLeft,status:daysLeft<0?'overdue':daysLeft<=7?'soon':'later'}})
    .sort((a,b)=>a.date.localeCompare(b.date)||(a.direction===b.direction?0:a.direction==='out'?-1:1)||a.title.localeCompare(b.title,'vi'));
  const total=direction=>Math.round(items.filter(item=>item.direction===direction).reduce((sum,item)=>sum+num(item.amount),0));
  return {asOf:today,days:horizon,until,items,errors,
    summary:{count:items.length,overdue:items.filter(item=>item.status==='overdue').length,out:total('out'),in:total('in'),estimated:items.some(item=>item.direction==='out'&&item.estimated)}};
}

module.exports={build,cardItems,billItems,insuranceItems,savingsItems,goalItems};
