// Dự phòng nợ phải thu khó đòi cho các khoản cho vay (tài khoản nợ có số dư dương: người khác nợ mình).
// - Phân tích tuổi nợ theo từng lần cho vay, thu nợ trừ vào lần cho vay cũ nhất trước (FIFO): trên level2Months tháng là nhóm 2, trên level3Months tháng là nhóm 3.
// - Dự phòng cần có = Σ số tiền còn nợ của từng lần × tỷ lệ của nhóm. Ghi nhận bằng bút toán trên tài khoản đối trừ "Dự phòng phải thu khó đòi" (số dư âm),
//   nên tài sản tự giảm mà khoản phải thu gốc vẫn còn nguyên để tiếp tục đòi. Mỗi khách nợ mỗi tháng một bút toán chênh lệch (dương = trích lập, âm = hoàn nhập).
const {norm,num,day}=require('./invest');
const PROVISION_TAG='WALLET_PROVISION';
// Thẻ gắn vào mọi bút toán dự phòng: đây là điều chỉnh định giá không bằng tiền nên không tính vào thu/chi, dòng tiền và tỷ lệ tiết kiệm.
const PROVISION_FLAG='homewallet-provision';
const markerPattern=new RegExp(`\\[${PROVISION_TAG}\\](\\{[^\\n]*\\})`);
const DEFAULTS={enabled:false,since:null,excludeAccounts:[],level2Months:6,level3Months:12,rates:{1:0,2:0,3:1,5:1},allowanceAccount:'Dự phòng phải thu khó đòi',expenseAccount:'Chi phí dự phòng nợ phải thu',revenueAccount:'Hoàn nhập dự phòng nợ phải thu',category:'Dự phòng nợ phải thu'};

function settings(config){const raw=config.debtProvision||{};return {...DEFAULTS,...raw,rates:{...DEFAULTS.rates,...(raw.rates||{})}}}
// Khách nợ nằm trong excludeAccounts hoặc tài khoản vay nội bộ (gắn counterpartyProfileId) không bị phân nhóm dự phòng: tỷ lệ mọi nhóm bằng 0.
const isExcluded=(accountOrName,cfg)=>{
  if(accountOrName&&typeof accountOrName==='object'){
    if(accountOrName.counterpartyProfileId||accountOrName.exemptProvision)return true;
    return cfg.excludeAccounts.some(item=>norm(item)===norm(accountOrName.name));
  }
  return cfg.excludeAccounts.some(item=>norm(item)===norm(accountOrName));
};
const cfgFor=(accountOrName,cfg)=>isExcluded(accountOrName,cfg)?{...cfg,rates:{1:0,2:0,3:0,5:0}}:cfg;
function parseProvision(notes){const match=String(notes||'').match(markerPattern);if(!match)return null;try{const value=JSON.parse(match[1]);return value&&/^\d{4}-\d{2}$/.test(value.month)&&value.debtor?{debtor:String(value.debtor),month:value.month}:null}catch{return null}}
function shiftMonth(month,offset){const date=new Date(`${month}-01T00:00:00Z`);date.setUTCMonth(date.getUTCMonth()+offset);return date.toISOString().slice(0,7)}
function monthEnd(month){const date=new Date(`${month}-01T00:00:00Z`);date.setUTCMonth(date.getUTCMonth()+1);date.setUTCDate(0);return date.toISOString().slice(0,10)}
// Cộng tháng theo lịch, kẹp về ngày cuối tháng khi tháng đích ngắn hơn (31/08 + 6 tháng = 28/02).
function addMonths(date,months){const [year,month,dayOfMonth]=date.split('-').map(Number),base=new Date(Date.UTC(year,month-1+months,1)),last=new Date(Date.UTC(base.getUTCFullYear(),base.getUTCMonth()+1,0)).getUTCDate();base.setUTCDate(Math.min(dayOfMonth,last));return base.toISOString().slice(0,10)}
// "Trên 6 tháng" nghĩa là quá hẳn mốc 6 tháng: cho vay 28/04, đến 28/10 vẫn nhóm 1, sang 29/10 là nhóm 2.
const levelOf=(lotDate,asOf,cfg)=>asOf>addMonths(lotDate,cfg.level3Months)?3:asOf>addMonths(lotDate,cfg.level2Months)?2:1;

// Dòng thời gian của một khoản phải thu: số dư đầu kỳ (suy ra từ số dư hiện tại) rồi các lần cho vay (+) và thu nợ (−). Cùng ngày thì cho vay xếp trước.
function timeline(account,transactions){
  const id=String(account.id),events=[];
  for(const item of transactions){
    const amount=num(item.amount);
    if(String(item.destinationId)===id)events.push({date:day(item.date),delta:amount});
    if(String(item.sourceId)===id)events.push({date:day(item.date),delta:-amount});
  }
  const opening=num(account.balance)-events.reduce((total,event)=>total+event.delta,0);
  if(Math.abs(opening)>0.5)events.push({date:account.openingDate||events.map(event=>event.date).sort()[0]||'0000-01-01',delta:opening});
  return events.sort((a,b)=>a.date.localeCompare(b.date)||b.delta-a.delta);
}
// Các lần còn nợ tại cuối ngày asOf. Thu nợ vượt số còn nợ (hoặc ghi trước ngày cho vay) được bù vào lần cho vay kế tiếp thay vì tạo ra số âm.
function lotsAt(events,asOf){
  const lots=[];let surplus=0;
  for(const event of events){
    if(event.date>asOf)break;
    if(event.delta>0){const amount=Math.max(0,event.delta-surplus);surplus=Math.max(0,surplus-event.delta);if(amount>0)lots.push({date:event.date,amount})}
    else{let rest=-event.delta;while(rest>0&&lots.length){const used=Math.min(lots[0].amount,rest);lots[0].amount-=used;rest-=used;if(lots[0].amount<=0.5)lots.shift()}surplus+=rest}
  }
  return lots;
}
// Nhóm 5 (không thể thu hồi) chỉ do người dùng chọn thủ công (không tự suy ra từ tuổi nợ); tỷ lệ dự phòng của nhóm 5 mặc định 100%.
// Phân loại và dự phòng cần có tại asOf. override {level,since}: nhóm do người dùng chọn thay cho tuổi nợ, có hiệu lực từ ngày since.
function analyze(events,asOf,cfg,override=null){
  const forced=override&&override.since<=asOf?override.level:null,byLevel={1:0,2:0,3:0,5:0};
  const lots=lotsAt(events,asOf).map(lot=>({...lot,level:forced||levelOf(lot.date,asOf,cfg),age:levelOf(lot.date,asOf,cfg)}));
  for(const lot of lots)byLevel[lot.level]+=lot.amount;
  const gross=lots.reduce((total,lot)=>total+lot.amount,0),provision=Math.round(lots.reduce((total,lot)=>total+lot.amount*num(cfg.rates[lot.level]),0));
  return {lots,byLevel,gross,provision,level:lots.reduce((worst,lot)=>Math.max(worst,lot.level),1),autoLevel:lots.reduce((worst,lot)=>Math.max(worst,lot.age),1),oldest:lots[0]?.date||null,forced};
}

// Kế hoạch bút toán từ tháng cfg.since đến tháng này. Tháng đã qua ghi ở ngày cuối tháng theo tuổi nợ tại ngày đó; tháng này ghi theo hôm nay và được cân lại mỗi lần chạy.
// Số chênh lệch của tháng đầu là toàn bộ dự phòng cần có tại thời điểm bắt đầu áp dụng (ước tính kế toán thay đổi được ghi nhận từ kỳ hiện tại, không hồi tố).
function planProvisions({debtors,existing,today,cfg}){
  const current=today.slice(0,7),first=cfg.since&&cfg.since<=current?cfg.since:current,months=[];
  for(let month=first;month<=current;month=shiftMonth(month,1))months.push(month);
  const desired=new Map(),entries=new Map();
  for(const debtor of debtors){
    let before=0;
    for(const month of months){
      const asOf=month===current?today:monthEnd(month),amount=analyze(debtor.events,asOf,cfgFor(debtor,cfg),debtor.override).provision-before;
      before+=amount;
      if(amount!==0)desired.set(`${debtor.id}:${month}`,{debtor:String(debtor.id),name:debtor.name,month,date:asOf,amount});
    }
  }
  const steps=[],managed=new Set(debtors.map(debtor=>String(debtor.id)));
  for(const item of existing){
    if(!managed.has(item.debtor)||item.month<first||item.month>current)continue;
    const key=`${item.debtor}:${item.month}`;
    if(entries.has(key)){steps.push({action:'delete',existing:item,debtor:item.debtor,month:item.month,amount:0});continue}
    entries.set(key,item);
  }
  for(const [key,item] of entries){
    const target=desired.get(key);
    if(!target)steps.push({action:'delete',existing:item,debtor:item.debtor,month:item.month,amount:0});
    else if(Math.sign(item.amount)!==Math.sign(target.amount))steps.push({action:'delete',existing:item,debtor:item.debtor,month:item.month,amount:0},{action:'create',...target});
    else if(item.amount!==target.amount||(item.month!==current&&item.date!==target.date))steps.push({action:'update',existing:item,...target,date:target.date});
  }
  for(const [key,target] of desired)if(!entries.has(key))steps.push({action:'create',...target});
  return steps.sort((a,b)=>a.month.localeCompare(b.month)||String(a.name||'').localeCompare(String(b.name||'')));
}

function transaction(step,allowanceId,cfg){
  const [year,month]=step.month.split('-'),reversal=step.amount<0,description=`${reversal?'Hoàn nhập':'Trích lập'} dự phòng nợ phải thu – ${step.name} – ${month}/${year}`,notes=`[${PROVISION_TAG}]${JSON.stringify({debtor:String(step.debtor),month:step.month})}`;
  const base={date:step.date,amount:String(Math.abs(step.amount)),description,category_name:cfg.category,tags:[PROVISION_FLAG],notes};
  return reversal
    ?{type:'deposit',...base,source_name:cfg.revenueAccount,destination_id:String(allowanceId)}
    :{type:'withdrawal',...base,source_id:String(allowanceId),destination_name:cfg.expenseAccount};
}
// Bút toán đã ghi trong Firefly: số dương là trích lập (rút khỏi tài khoản dự phòng), số âm là hoàn nhập (nạp lại).
function existingEntries(transactions){
  const found=[];
  for(const item of transactions){
    const marker=parseProvision(item.notes);if(!marker)continue;
    found.push({...marker,id:item.id,journalId:item.journalId,date:day(item.date),amount:(item.type==='withdrawal'?1:-1)*Math.round(num(item.amount))});
  }
  return found;
}

module.exports={isExcluded,cfgFor,PROVISION_TAG,PROVISION_FLAG,settings,parseProvision,addMonths,levelOf,timeline,lotsAt,analyze,planProvisions,transaction,existingEntries,monthEnd,shiftMonth};
