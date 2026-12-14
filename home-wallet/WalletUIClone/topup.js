// Ví nguồn góp (vd. "cash bich", "cash giang"): người góp quỹ luôn bù đủ phần đã chi, nhưng không ghi từng lần nạp.
// Mỗi tháng có một khoản thu "Góp quỹ" tự động bằng đúng phần chi vượt số dư, để ví không âm và thấy được ai góp bao nhiêu.
const {norm,num,day}=require('./invest');
const TOPUP_TAG='WALLET_TOPUP';
const markerPattern=new RegExp(`\\[${TOPUP_TAG}\\](\\{[^\\n]*\\})`);

function parseTopUp(notes){const match=String(notes||'').match(markerPattern);if(!match)return null;try{const value=JSON.parse(match[1]);return /^\d{4}-\d{2}$/.test(value.month)?value:null}catch{return null}}
function shiftMonth(month,offset){const date=new Date(`${month}-01T00:00:00Z`);date.setUTCMonth(date.getUTCMonth()+offset);return date.toISOString().slice(0,7)}
function monthEnd(month){const date=new Date(`${month}-01T00:00:00Z`);date.setUTCMonth(date.getUTCMonth()+1);date.setUTCDate(0);return date.toISOString().slice(0,10)}
const sponsorOf=(name,config)=>{const key=norm(name),entry=Object.entries(config.sponsorWallets||{}).find(([wallet])=>norm(wallet)===key);return entry?entry[1]:null};

// Kế hoạch cho tháng trước và tháng này. Khoản của tháng trước gánh mọi phần thiếu tích lũy đến cuối tháng đó
// (lần chạy đầu tiên chính là khoản bù chênh lệch); khoản tháng này bù phần chi vượt trong tháng.
function planTopUps({walletId,balance,transactions,today}){
  const id=String(walletId),month=today.slice(0,7),previous=shiftMonth(month,-1),topups=new Map();
  let currentNet=0;
  for(const item of transactions){
    const delta=(String(item.destinationId)===id?num(item.amount):0)-(String(item.sourceId)===id?num(item.amount):0);
    const marker=item.type==='deposit'&&String(item.destinationId)===id?parseTopUp(item.notes):null;
    if(marker)topups.set(marker.month,{id:item.id,journalId:item.journalId,amount:num(item.amount),date:day(item.date)});
    if(day(item.date).slice(0,7)===month)currentNet+=delta;
  }
  const previousTopUp=topups.get(previous)?.amount||0,currentTopUp=topups.get(month)?.amount||0;
  const endPrevious=num(balance)-currentNet-previousTopUp,neededPrevious=Math.max(0,Math.round(-endPrevious));
  const endCurrent=endPrevious+neededPrevious+currentNet-currentTopUp,neededCurrent=Math.max(0,Math.round(-endCurrent));
  const firstTime=![...topups.keys()].some(key=>key<previous);
  return [
    {month:previous,date:monthEnd(previous),needed:neededPrevious,existing:topups.get(previous)||null,catchUp:firstTime&&!topups.has(previous)},
    {month,date:today,needed:neededCurrent,existing:topups.get(month)||null,catchUp:false}
  ].map(step=>({...step,action:step.existing?(step.needed===0?'delete':Math.round(step.existing.amount)!==step.needed?'update':'none'):(step.needed>0?'create':'none')}));
}

function topUpTransaction(step,wallet,person,config){
  const [year,mm]=step.month.split('-'),description=step.catchUp?`Góp quỹ bù chênh lệch tích lũy đến ${monthEnd(step.month).split('-').reverse().join('/')} – ${person}`:`Góp quỹ tháng ${mm}/${year} – ${person}`;
  return {type:'deposit',date:step.date,amount:String(step.needed),description,source_name:person,destination_id:String(wallet.id),category_name:config.sponsorCategory||'Góp quỹ',notes:`[${TOPUP_TAG}]${JSON.stringify({month:step.month,wallet:String(wallet.id)})}`};
}

module.exports={TOPUP_TAG,parseTopUp,planTopUps,topUpTransaction,sponsorOf};
