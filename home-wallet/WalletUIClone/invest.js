// Tài khoản đầu tư (vàng, chứng khoán, ngoại tệ): đọc/ghi dấu trong ghi chú Firefly và dựng vị thế từ các lần mua/bán.
const INVEST_KINDS=['gold','securities','forex','realEstate'];
const INVEST_TAG='WALLET_INVEST',TRADE_TAG='WALLET_TRADE',TRADE_PNL_TAG='WALLET_TRADE_PNL';
const markerPattern=tag=>new RegExp(`\\[${tag}\\](\\{[^\\n]*\\})`);
const norm=value=>String(value??'').normalize('NFC').trim().toLowerCase();
const num=value=>Number(value)||0;
const day=value=>String(value||'').slice(0,10);
const sum=(items,pick=item=>item)=>items.reduce((total,item)=>total+num(pick(item)),0);
const dayDiff=(from,to)=>Math.round((Date.parse(`${to}T00:00:00Z`)-Date.parse(`${from}T00:00:00Z`))/864e5);
const addDays=(value,count)=>{const date=new Date(`${value}T00:00:00Z`);date.setUTCDate(date.getUTCDate()+count);return date.toISOString().slice(0,10)};
const EPSILON=1e-6;

function readMarker(notes,tag){const match=String(notes||'').match(markerPattern(tag));if(!match)return null;try{return JSON.parse(match[1])}catch{return null}}
const parseInvestMeta=notes=>{const meta=readMarker(notes,INVEST_TAG);return meta&&INVEST_KINDS.includes(meta.kind)?meta:null};
const parseTrade=notes=>{const trade=readMarker(notes,TRADE_TAG);return trade&&['buy','sell'].includes(trade.side)&&num(trade.qty)>0&&num(trade.price)>0?trade:null};
// Ghi chú người dùng thấy: bỏ các dấu của ứng dụng.
const parseTradePnl=notes=>{const link=readMarker(notes,TRADE_PNL_TAG);return link&&link.trade?String(link.trade):null};
const plainNotes=notes=>String(notes||'').replace(markerPattern(INVEST_TAG),'').replace(markerPattern(TRADE_TAG),'').replace(markerPattern(TRADE_PNL_TAG),'').replace(/\n{2,}/g,'\n').trim();
const withMarker=(notes,tag,value)=>[plainNotes(notes),`[${tag}]${JSON.stringify(value)}`].filter(Boolean).join('\n');

// Nhóm tài khoản: dấu đầu tư thắng; tài khoản chứng khoán/vàng đặt tên theo gợi ý vẫn được nhận cho đến khi chuyển thành tài khoản đầu tư; còn lại theo health-config.json hoặc loại tài khoản Firefly.
function suggestedKind(name,config){
  const key=norm(name),entry=Object.entries(config.investmentSuggestions||{}).find(([accountName])=>norm(accountName)===key);
  return entry?entry[1]:null;
}
// Quỹ tách từ ví cho một mục tiêu (dấu tiểu khoản có "fund":true, xem subaccount.js) luôn là quỹ có mục đích riêng.
const FUND_PATTERN=/\[WALLET_SUBACCOUNT\]\{[^\n]*"fund":true/;
function accountGroup(name,role,notes,config){
  const meta=parseInvestMeta(notes);if(meta)return meta.kind;
  if(FUND_PATTERN.test(String(notes||'')))return 'earmarked';
  const suggested=suggestedKind(name,config);if(suggested==='securities'||suggested==='gold')return suggested;
  const key=norm(name);
  for(const [group,names] of Object.entries(config.accountGroups||{}))if(names.some(item=>norm(item)===key))return group;
  return role==='savingAsset'?'savings':role==='ccAsset'?'card':'cash';
}

// Các lần mua cũ có ghi số lượng trong diễn giải: vàng "Mua 2 cây vàng", "Mua 1.7 luong vang", "Mua 5 chỉ"; ngoại tệ "(200 usd)", "1000 usd" (bỏ số sau "tích luỹ"/"tổng" vì đó là số dư lũy kế).
const GOLD_BUY=/mua\s+(\d+(?:[.,]\d+)?)\s*(cây|cay|lượng|luong|chỉ|chi)(?![\p{L}\d])/iu;
const round=(value,digits)=>Math.round(value*10**digits)/10**digits;
function tradeCandidates(account,kind,currency,transactions){
  const id=String(account.id),code=String(currency||'').toUpperCase(),found=[];
  for(const item of transactions){
    if(item.type!=='transfer'||String(item.destinationId)!==id||parseTrade(item.notes)||!(num(item.amount)>0))continue;
    const text=String(item.description||'').normalize('NFC');let quantity=0;
    if(kind==='gold'){const match=text.match(GOLD_BUY);if(match){const value=Number(match[1].replace(',','.'));quantity=['chỉ','chi'].includes(norm(match[2]))?value/10:value}}
    else if(kind==='forex'&&/^[A-Z]{3}$/.test(code)){
      for(const match of text.matchAll(new RegExp(`(\\d+(?:[.,]\\d+)?)\\s*${code}`,'giu'))){
        if(/(?:tích\s*(?:luỹ|lũy|luy)|tổng|còn|hiện\s*có)\s*$/iu.test(text.slice(Math.max(0,match.index-14),match.index)))continue;
        quantity=Number(match[1].replace(',','.'));break;
      }
    }
    if(quantity>0)found.push({id:item.id,date:day(item.date),description:text,amount:num(item.amount),quantity:round(quantity,6),price:round(num(item.amount)/quantity,2)});
  }
  return found.sort((a,b)=>a.date.localeCompare(b.date)||String(a.id).localeCompare(String(b.id),undefined,{numeric:true}));
}

// Dựng vị thế vàng/ngoại tệ: số dư đầu kỳ + các lần mua/bán, giá vốn bình quân theo từng loại vàng.
// options.asOf: dựng vị thế tại ngày đó (bỏ giao dịch và vị thế đầu kỳ sau ngày đó); options.assumeConfigured: coi tài khoản đã thiết lập (dùng cho đồ thị lịch sử).
function buildPosition(account,kind,transactions,prices,config,options={}){
  const asOf=options.asOf||null;
  const meta=account.invest||parseInvestMeta(account.notes)||{},id=String(account.id),lots=new Map();
  const defaultKey=kind==='gold'?(meta.goldType||(config.goldTypes||['SJC'])[0]):String(meta.currency||'').toUpperCase();
  const lot=key=>{if(!lots.has(key))lots.set(key,{key,quantity:0,cost:0,realized:0});return lots.get(key)};
  // Vị thế đầu kỳ: một khoản, hoặc danh sách khoản (vàng có thể giữ nhiều loại cùng lúc, ví dụ SJC và nhẫn 9999).
  const openings=[].concat(meta.opening||[]).filter(entry=>entry&&num(entry.quantity)>0&&(!asOf||!entry.date||entry.date<=asOf));
  for(const opening of openings){const entry=lot(kind==='gold'?(opening.goldType||defaultKey):defaultKey);entry.quantity+=num(opening.quantity);entry.cost+=num(opening.cost)}
  const trades=[];
  // Mua/bán là chuyển khoản; vàng được tặng là khoản thu (deposit) có dấu mua: số lượng vào vị thế, giá vốn = giá trị lúc nhận.
  const sorted=transactions.filter(item=>['transfer','deposit'].includes(item.type)&&parseTrade(item.notes)&&(!asOf||day(item.date)<=asOf)).sort((a,b)=>day(a.date).localeCompare(day(b.date))||String(a.id).localeCompare(String(b.id),undefined,{numeric:true}));
  for(const item of sorted){
    const trade=parseTrade(item.notes),buy=trade.side==='buy';
    if(buy?String(item.destinationId)!==id:String(item.sourceId)!==id)continue;
    const entry=lot(kind==='gold'?(trade.goldType||defaultKey):defaultKey),qty=num(trade.qty),price=num(trade.price);
    let costOut=0,profit=0;
    if(buy){entry.quantity+=qty;entry.cost+=Math.round(qty*price)}
    else{const out=Math.min(qty,entry.quantity);costOut=entry.quantity>EPSILON?entry.cost*out/entry.quantity:0;profit=out*price-costOut;entry.quantity-=out;entry.cost-=costOut;entry.realized+=profit}
    trades.push({id:item.id,date:day(item.date),side:trade.side,gift:item.type==='deposit',qty,price,type:entry.key,amount:Math.round(qty*price),profit:buy?null:Math.round(profit)});
  }
  const priceInfo=kind==='gold'?prices.gold:prices.fx?.rates?.[defaultKey];
  const unitPrice=priceInfo?num(priceInfo.price??priceInfo.rate):null;
  const rows=[...lots.values()].filter(entry=>entry.quantity>EPSILON||Math.abs(entry.realized)>0).map(entry=>{
    const value=unitPrice?entry.quantity*unitPrice:null;
    return {key:entry.key,quantity:entry.quantity,cost:entry.cost,avgPrice:entry.quantity>EPSILON?entry.cost/entry.quantity:null,realized:entry.realized,value,unrealized:value===null?null:value-entry.cost};
  });
  const quantity=sum(rows,row=>row.quantity),cost=sum(rows,row=>row.cost),marketValue=unitPrice?quantity*unitPrice:null,unrealized=marketValue===null?null:marketValue-cost;
  // Tiền nằm trong tài khoản nhưng chưa có số lượng đứng sau vẫn là tiền của mình: tính vào giá trị theo số dư sổ sách, không tính lãi/lỗ.
  const configured=Boolean(options.assumeConfigured||openings.length||trades.length),unallocated=configured?Math.max(0,num(account.balance)-cost):0,value=marketValue===null?null:marketValue+unallocated;
  return {
    id:account.id,name:account.name,kind,balance:num(account.balance),defaultKey,
    configured,lots:rows,quantity,cost,value,marketValue,unallocated,unrealized,
    unrealizedPct:unrealized!==null&&cost>0?unrealized/cost*100:null,realized:sum(rows,row=>row.realized),
    avgPrice:quantity>EPSILON?cost/quantity:null,price:unitPrice,priceDate:priceInfo?.date||null,priceSource:priceInfo?.source||null,
    bookDiff:num(account.balance)-cost,trades:trades.slice(-100).reverse()
  };
}

// Lãi/lỗ đã hạch toán trên tài khoản chứng khoán theo năm hạch toán.
function pnlYear(transaction){
  const written=String(transaction.description||'').match(/\b(20\d{2})\b/);
  return written?Number(written[1]):Number(day(transaction.date).slice(0,4));
}
function investmentPnl(account,transactions,config){
  const categories=new Set([config.investmentPnlCategory,...(config.investmentPnlLegacyCategories||[])].map(norm)),id=String(account.id),byYear=new Map();
  for(const item of transactions){
    if(!categories.has(norm(item.category)))continue;
    const delta=item.type==='deposit'&&String(item.destinationId)===id?num(item.amount):item.type==='withdrawal'&&String(item.sourceId)===id?-num(item.amount):0;
    if(delta)byYear.set(pnlYear(item),(byYear.get(pnlYear(item))||0)+delta);
  }
  return byYear;
}
const effects=transaction=>[[String(transaction.sourceId),-num(transaction.amount)],[String(transaction.destinationId),num(transaction.amount)]];
// Số dư bình quân theo năm của một tài khoản, dựng lại từng ngày kể từ giao dịch đầu tiên.
function averageBalanceByYear(account,transactions,today){
  const id=String(account.id),deltas=new Map();
  for(const item of transactions)for(const [accountId,delta] of effects(item))if(accountId===id)deltas.set(day(item.date),(deltas.get(day(item.date))||0)+delta);
  if(!deltas.size)return new Map();
  const first=[...deltas.keys()].sort()[0];
  let balance=num(account.balance)-sum([...deltas.values()]);
  const totals=new Map();
  for(let date=first;date<=today;date=addDays(date,1)){
    balance+=deltas.get(date)||0;
    const year=Number(date.slice(0,4)),entry=totals.get(year)||{sum:0,days:0};entry.sum+=balance;entry.days++;totals.set(year,entry);
  }
  return new Map([...totals].map(([year,entry])=>[year,entry.sum/entry.days]));
}
// Chứng khoán và bất động sản cùng một mô hình: giá trị là số dư, tiền vào/ra là chuyển khoản, lãi/lỗ hạch toán bằng một số có dấu.
// Sổ cái của một bất động sản: mọi giao dịch chạm vào tài khoản, đã phân loại để trang chi tiết đọc được ngay.
// invest = đầu tư thêm / góp vốn vào, return = thu tiền về, pnl = hạch toán lãi/lỗ, income/expense = thu/chi ghi thẳng vào tài khoản.
function buildLedger(account,transactions,config){
  const id=String(account.id),pnl=new Set([config.investmentPnlCategory,...(config.investmentPnlLegacyCategories||[])].map(norm)),capital=new Set((config.capitalCategories||[]).map(norm));
  return transactions.filter(item=>String(item.sourceId)===id||String(item.destinationId)===id)
    .sort((a,b)=>day(b.date).localeCompare(day(a.date))||String(b.id).localeCompare(String(a.id),undefined,{numeric:true}))
    .map(item=>{
      const incoming=String(item.destinationId)===id,category=norm(item.category);
      const kind=pnl.has(category)?'pnl':(item.type==='transfer'||capital.has(category))?(incoming?'invest':'return'):(incoming?'income':'expense');
      return {id:item.id,date:day(item.date),kind,type:item.type,amount:incoming?num(item.amount):-num(item.amount),counterpart:(incoming?item.sourceName:item.destinationName)||'',description:item.description||''};
    });
}
function buildSecurities(account,transactions,today,config,kind='securities'){
  const pnl=investmentPnl(account,transactions,config),averages=averageBalanceByYear(account,transactions,today),currentYear=Number(today.slice(0,4));
  const years=[...pnl.keys()].sort((a,b)=>b-a).map(year=>{const average=averages.get(year)||0;return {year,profit:pnl.get(year),averageBalance:average,returnPct:average>0?pnl.get(year)/average*100:null}});
  const categories=new Set([config.investmentPnlCategory,...(config.investmentPnlLegacyCategories||[])].map(norm)),id=String(account.id);
  const entries=transactions.filter(item=>categories.has(norm(item.category))&&((item.type==='deposit'&&String(item.destinationId)===id)||(item.type==='withdrawal'&&String(item.sourceId)===id)))
    .sort((a,b)=>day(b.date).localeCompare(day(a.date))||String(b.id).localeCompare(String(a.id),undefined,{numeric:true})).slice(0,30)
    .map(item=>({id:item.id,date:day(item.date),amount:item.type==='deposit'?num(item.amount):-num(item.amount),description:item.description||''}));
  // Tiền vào/ra: chuyển khoản trong hồ sơ, và Góp vốn từ hồ sơ khác (ghi là khoản thu/chi hạng mục góp vốn ở tài khoản này).
  const capital=new Set((config.capitalCategories||[]).map(norm)),isMove=item=>item.type==='transfer'||(capital.has(norm(item.category))&&((item.type==='deposit'&&String(item.destinationId)===id)||(item.type==='withdrawal'&&String(item.sourceId)===id)));
  const moves=transactions.filter(item=>isMove(item)&&(String(item.destinationId)===id||String(item.sourceId)===id))
    .sort((a,b)=>day(b.date).localeCompare(day(a.date))||String(b.id).localeCompare(String(a.id),undefined,{numeric:true})).slice(0,30)
    .map(item=>{const incoming=String(item.destinationId)===id;return {id:item.id,date:day(item.date),amount:incoming?num(item.amount):-num(item.amount),counterpart:(incoming?item.sourceName:item.destinationName)||'',description:item.description||''}});
  return {id:account.id,name:account.name,kind,balance:num(account.balance),totalProfit:sum([...pnl.values()]),years,entries,moves,pendingYear:pnl.has(currentYear)?null:currentYear,...(kind==='realEstate'?{ledger:buildLedger(account,transactions,config),residence:Boolean((account.invest||parseInvestMeta(account.notes)||{}).residence)}:{})};
}

// Toàn bộ tài khoản đầu tư đang hoạt động, gom theo loại.
function buildInvestments({accounts,transactions,prices,today,config}){
  const result={gold:[],forex:[],securities:[],realEstate:[]};
  for(const account of accounts){
    const kind=account.group||accountGroup(account.name,account.typeLabel,account.notes,config);
    if(kind==='securities'||kind==='realEstate')result[kind].push(buildSecurities(account,transactions,today,config,kind));
    else if(kind==='gold'||kind==='forex')result[kind].push(buildPosition(account,kind,transactions,prices,config));
  }
  return result;
}

module.exports={buildInvestments,INVEST_KINDS,INVEST_TAG,TRADE_TAG,TRADE_PNL_TAG,EPSILON,norm,num,day,sum,dayDiff,addDays,effects,parseInvestMeta,parseTrade,parseTradePnl,plainNotes,withMarker,suggestedKind,accountGroup,tradeCandidates,buildPosition,buildSecurities};
