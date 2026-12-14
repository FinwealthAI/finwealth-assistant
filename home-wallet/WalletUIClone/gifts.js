'use strict';
// Sổ hiếu hỉ: ai đã đi tiền các dịp của nhà mình (cưới, tang, thôi nôi, đầy tháng, tân gia...) bao nhiêu, mình đã đi lại họ bao nhiêu, lần tới nên đi khoảng bao nhiêu.
// Phần thuần tính toán (không gọi mạng, không mở cơ sở dữ liệu) để kiểm thử được: đọc bảng danh sách khách (Excel), ghép diễn giải giao dịch
// Firefly với người trong sổ, tính trạng thái đáp lễ và số gợi ý. server.js lo phân quyền, lưu trữ (db.js) và đọc giao dịch.
//   - Khoản mình NHẬN chỉ lưu trong app (gift_received), không tạo giao dịch Firefly.
//   - Khoản mình CHO là liên kết tới giao dịch Firefly có sẵn (thường là Lễ nghĩa › Weddings); số tiền, ngày luôn đọc lại từ Firefly.
//     Khoản đã đi mà sổ thu chi không có (trước khi bắt đầu ghi chép, đi bằng vàng/tiền chưa ghi trước khi chốt số dư) thì ghi tay (gift_given_manual):
//     chỉ lưu trong app, không tạo giao dịch; được tính như khoản đã đi. Không nhớ số thì vẫn tính là đã đáp lễ nhưng không so số.
const goalsLib=require('./goals');

// Chuẩn hóa để so: chữ thường, bỏ dấu, đ→d, ký tự khác chữ/số thành khoảng trắng.
const plain=value=>String(value??'').toLowerCase().replace(/đ/g,'d').normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^a-z0-9]+/g,' ').trim();
const CHI_PER_LUONG=10;
const KINDS={cuoi:'Đám cưới',hoi:'Đám hỏi',thoi_noi:'Thôi nôi',day_thang:'Đầy tháng',tan_gia:'Tân gia',mung_tho:'Mừng thọ',tang:'Đám tang',gio:'Đám giỗ',khac:'Dịp khác'};

// ---------- Đọc bảng danh sách khách theo MẪU CHUẨN ----------
// Người dùng tự chuyển bảng của mình sang mẫu này (vd. nhờ AI), app chỉ đọc đúng mẫu: một dòng tiêu đề với các cột dưới đây (thứ tự tùy ý),
// mỗi dòng sau là một người hoặc một hộ. Tiền ghi ĐỦ SỐ ĐỒNG (500000, 1.000.000), vàng ghi SỐ CHỈ (1, 0,5). Bỏ trống cột không có.
const TEMPLATE_COLUMNS=[
  {key:'group',label:'Nhóm',hint:'vd. Nội, Ngoại, Bạn ĐH, Đồng nghiệp'},
  {key:'name',label:'Tên',hint:'bắt buộc; người trùng tên ở hai nhóm vẫn là hai người'},
  {key:'org',label:'Nơi quen',hint:'vd. UEL, FESE (không bắt buộc)'},
  {key:'aliases',label:'Tên gọi khác',hint:'tên hay ghi trong diễn giải giao dịch, cách nhau bằng dấu ;'},
  {key:'attendees',label:'Số người đi',hint:'số người họ dẫn theo tính cả họ (không bắt buộc)'},
  {key:'cash',label:'Tiền (đồng)',hint:'số tiền họ đi (mừng hoặc phúng), đủ số đồng, vd. 500000'},
  {key:'gold',label:'Vàng (chỉ)',hint:'số chỉ, vd. 1 hoặc 0,5'},
  {key:'note',label:'Ghi chú',hint:'không bắt buộc'}
];
const HEADER_MATCH={group:/^(nhom|group)$/,name:/^(ten|ho ten|ho va ten)$/,org:/^noi quen$/,aliases:/^ten goi khac$/,attendees:/^so nguoi di$/,cash:/^(tien|so tien|tien mung|tien phung|tien di)( dong)?$/,gold:/^vang( chi)?$/,note:/^ghi chu$/};
// Số: "1.000.000", "1,000,000", "500000", "500.000 ₫", "0,5" (vàng). Không đọc được thì NaN.
function parseNumber(value){
  let text=String(value??'').replace(/[\s ₫]|đồng|đ|vnd|chỉ|chi/gi,'');
  if(!text)return 0;
  if(/^\d{1,3}([.,]\d{3})+$/.test(text))text=text.replace(/[.,]/g,'');
  else if(/^\d+,\d+$/.test(text))text=text.replace(',','.');
  const number=Number(text);
  return Number.isFinite(number)&&number>=0?number:NaN;
}
const cleanGroup=value=>String(value??'').replace(/\s+/g,' ').trim();
// sheets: [{name, rows}] (goal-import.readSheets). Trang nào không có dòng tiêu đề đúng mẫu (có cột "Tên" và ít nhất cột tiền mừng hoặc vàng) thì bỏ qua và báo.
function parseGuestSheets(sheets){
  const out={sheets:[],people:[],warnings:[]};
  for(const sheet of sheets||[]){
    const rows=sheet.rows||[];let header=-1,columns=null;
    for(let index=0;index<Math.min(rows.length,10)&&header<0;index++){
      const cells=(rows[index]||[]).map(plain),map={};
      cells.forEach((cell,col)=>{for(const [key,pattern] of Object.entries(HEADER_MATCH))if(map[key]===undefined&&pattern.test(cell))map[key]=col});
      if(map.name!==undefined&&(map.cash!==undefined||map.gold!==undefined)){header=index;columns=map}
    }
    if(header<0){out.sheets.push({name:sheet.name,skipped:true,rows:0,reason:`Không đúng mẫu: cần dòng tiêu đề có cột "Tên" và ít nhất một trong hai cột "Tiền (đồng)", "Vàng (chỉ)".`});continue}
    const info={name:sheet.name,skipped:false,rows:0,cash:0,gold:0,missing:TEMPLATE_COLUMNS.filter(item=>columns[item.key]===undefined).map(item=>item.label),warnings:[]};
    rows.slice(header+1).forEach((row,offset)=>{
      const cells=row||[],line=header+offset+2,cell=key=>columns[key]===undefined?'':String(cells[columns[key]]??'').trim();
      if(!cells.some(value=>String(value??'').trim()))return;
      const name=cell('name').replace(/\s+/g,' ');
      const cash=parseNumber(cell('cash')),gold=parseNumber(cell('gold')),attendees=cell('attendees')===''?null:parseNumber(cell('attendees'));
      if(!name){if(cell('cash')||cell('gold'))info.warnings.push(`Dòng ${line}: có tiền/vàng nhưng thiếu tên.`);return}
      if(Number.isNaN(cash))info.warnings.push(`Dòng ${line} (${name}): số tiền "${cell('cash')}" không phải số đồng.`);
      if(Number.isNaN(gold))info.warnings.push(`Dòng ${line} (${name}): vàng "${cell('gold')}" không phải số chỉ.`);
      if(cash>0&&cash<10_000)info.warnings.push(`Dòng ${line} (${name}): số tiền ${cell('cash')} nhỏ bất thường, mẫu cần ĐỦ SỐ ĐỒNG (vd. 500000 thay vì 500).`);
      if(gold>20)info.warnings.push(`Dòng ${line} (${name}): ${cell('gold')} chỉ vàng lớn bất thường, kiểm lại cột "Vàng (chỉ)".`);
      out.people.push({sheet:sheet.name,line,group:cleanGroup(cell('group')),name,org:cell('org'),aliases:cell('aliases').split(/[;|]/).map(item=>item.trim()).filter(Boolean),
        attendees:Number.isFinite(attendees)?attendees:null,cash:Number.isFinite(cash)?Math.round(cash):0,gold:Number.isFinite(gold)?Math.round(gold*100)/100:0,note:cell('note')});
      info.rows++;info.cash+=Number.isFinite(cash)?Math.round(cash):0;info.gold+=Number.isFinite(gold)?gold:0;
    });
    info.gold=Math.round(info.gold*100)/100;
    out.sheets.push(info);out.warnings.push(...info.warnings.map(text=>`${sheet.name}: ${text}`));
  }
  // Trùng tên giữa các nhóm: vẫn là hai người (ghép giao dịch sẽ hỏi chọn). Trùng tên trong cùng nhóm: khi ghi chỉ giữ dòng cuối.
  const byName=new Map();for(const person of out.people){const key=plain(person.name);byName.set(key,[...(byName.get(key)||[]),person])}
  out.duplicates=[...byName.values()].filter(list=>new Set(list.map(person=>person.group)).size>1).map(list=>({name:list[0].name,groups:[...new Set(list.map(person=>person.group||'(không nhóm)'))]}));
  for(const list of byName.values()){const seen=new Map();for(const person of list)seen.set(person.group,(seen.get(person.group)||0)+1);for(const [group,count] of seen)if(count>1)out.warnings.push(`"${list[0].name}" có ${count} dòng trong nhóm ${group||'(không nhóm)'}: khi ghi chỉ giữ dòng cuối. Thêm nơi quen hoặc ký hiệu vào tên để phân biệt.`)}
  out.totals={people:out.people.length,cash:out.people.reduce((sum,person)=>sum+person.cash,0),gold:Math.round(out.people.reduce((sum,person)=>sum+person.gold,0)*100)/100,givers:out.people.filter(person=>person.cash>0||person.gold>0).length};
  return out;
}
// Tệp mẫu CSV (UTF-8 có BOM để Excel mở đúng tiếng Việt), hai dòng ví dụ tên giả.
function templateCsv(){
  const quote=value=>/[",\n;]/.test(String(value))?`"${String(value).replace(/"/g,'""')}"`:String(value);
  const rows=[TEMPLATE_COLUMNS.map(item=>item.label),['Nội','Cô Ba','','Cô Ba Hai','2','2000000','',''],['Bạn ĐH','An','UEL','An UEL; Anh An','','500000','',''],['Ngoại','Dì Tư','','','1','','1','mừng 1 chỉ SJC']];
  return `\ufeff${rows.map(row=>row.map(quote).join(',')).join('\r\n')}\r\n`;
}
// Câu hướng dẫn đưa cho AI để chuyển bảng của người dùng sang mẫu.
const AI_PROMPT=`Chuyển bảng danh sách khách đi tiền (mừng hoặc phúng) một dịp của nhà tôi dưới đây sang bảng có ĐÚNG các cột theo thứ tự: ${TEMPLATE_COLUMNS.map(item=>item.label).join(' | ')}. Mỗi dòng một người (hoặc một hộ). Quy tắc: ${TEMPLATE_COLUMNS.map(item=>`"${item.label}": ${item.hint}`).join('; ')}. Ô nhóm gộp thì điền lại nhóm cho từng dòng. Tiền ghi theo nghìn đồng (500, 1,000) thì nhân 1000 ra đủ số đồng; "1c", "1 chỉ" ghi 1 ở cột Vàng (chỉ). Ký hiệu "+" sau tên nghĩa là dẫn theo người: bỏ khỏi tên và ghi vào Số người đi. Chữ trong ngoặc như "(UEL)" là nơi quen. Không bịa số, ô không rõ thì để trống. Xuất dạng CSV.`;

// ---------- Ghép diễn giải giao dịch với người trong sổ ----------
// Từ khóa dịp (đã bỏ dấu). "dan cuoi" để bắt lỗi gõ "Đán cưới".
const OCCASION=/\b(?:tien\s+)?(?:(?:d[ao][mn]|an)\s+)?(cuoi|hoi|thoi\s*noi|day\s*thang|tan\s*gia|mung\s*tho|phung\s*dieu|phung|vieng|dam\s*gio|dam\s*tang|dam\s*ma|ma\s*chay)\b/;
const OCCASION_KIND={cuoi:'cuoi',hoi:'hoi','thoi noi':'thoi_noi',thoinoi:'thoi_noi','day thang':'day_thang',daythang:'day_thang','tan gia':'tan_gia',tangia:'tan_gia','mung tho':'mung_tho',mungtho:'mung_tho','phung dieu':'tang',phungdieu:'tang',phung:'tang',vieng:'tang','dam gio':'gio','dam tang':'tang','dam ma':'tang','ma chay':'tang'};
// Khoản đi kèm dịp nhưng không phải tiền mừng (xe, trang điểm, quần áo...): vẫn liên kết được, không cộng vào số đã mừng.
const TRAVEL=/\b(grab|taxi|xe om|tien xe|ve xe|ve may bay|may bay|khach san|make ?up|trang diem|lam toc|ao dai|vest|thue do|xang)\b/;
// Từ xưng hô / quan hệ đứng trước tên ("bạn Long", "anh Hùng", "bé Na", "ba vợ chú Thạnh", "nội Thương"): bỏ khi phía sau còn chữ (tên "Chi" đứng một mình vẫn giữ).
const FILLER=new Set(['ban','anh','chi','em','be','co','chu','bac','cau','mo','di','thim','duong','ong','ba','me','vo','chong','noi','ngoai','chau','con','cua','nha','gia','dinh','a','c','e','mung','le','tang','gio','dam','gui']);
// Phần tên sau từ khóa: "Tiền đám cưới Long SN" → ["long sn"]; "Đám cưới Phú và Phi" → ["phu","phi"]. Mỗi phần giữ cả bản CÓ dấu (exact)
// để "Tiên" không lẫn với "Tiến" khi cả hai cùng có trong sổ.
const lowerWords=value=>String(value??'').toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu,' ').trim().split(' ').filter(Boolean);
function namesInDescription(description){
  const original=String(description??'').normalize('NFC').replace(/[^\p{L}\p{N}]+/gu,' ').trim().split(' ').filter(Boolean);
  const words=original.map(word=>word.toLowerCase()),plainWords=words.map(plain),text=plainWords.join(' '),empty={kind:null,parts:[],exactParts:[],originalParts:[],text};
  // Xét lần lượt mọi từ khóa trong câu, lấy từ khóa hợp lệ đầu tiên ("Thăm hỏi đám tang bác Ba": bỏ "hỏi", lấy "đám tang").
  let match=null,kind=null;
  for(const found of text.matchAll(new RegExp(OCCASION.source,'g'))){
    const candidate=OCCASION_KIND[found[1].replace(/\s+/g,' ')]||OCCASION_KIND[found[1].replace(/\s+/g,'')]||'khac';
    // Đúng CHỮ vừa khớp phải là "cưới" (có ư) hoặc gõ không dấu, không phải "cuối".
    const keywordWord=text.slice(0,found.index+found[0].lastIndexOf(found[1])).split(' ').filter(Boolean).length;
    if(candidate==='cuoi'&&!isWeddingWord(original[keywordWord]||''))continue;
    // "hỏi" đứng một mình (hỏi han, thăm hỏi) không phải đám hỏi: chỉ nhận "đám hỏi" / "ăn hỏi".
    if(candidate==='hoi'&&!/^(dam|an)\s+hoi$/.test(found[0].trim().split(/\s+/).slice(-2).join(' ')))continue;
    match=found;kind=candidate;break;
  }
  if(!match)return empty;
  // Vị trí từ ngay sau cụm từ khóa (đếm theo từ để lấy lại đúng chữ có dấu).
  const startWord=text.slice(0,match.index).split(' ').filter(Boolean).length,endWord=startWord+match[0].trim().split(' ').length;
  // Tên nằm SAU từ khóa ("Đám cưới Tiên"). Không lấy chữ đứng trước ("Đi đám cưới", "Phụ đám giỗ" không có tên ai).
  const rest=original.slice(endWord);
  const groups=[[]];for(const word of rest){if(['va','voi','&'].includes(plain(word))&&groups.at(-1).length)groups.push([]);else groups.at(-1).push(word)}
  const strip=list=>{const out=[...list];while(out.length>1&&FILLER.has(plain(out[0])))out.shift();return out};
  // Phần chỉ còn một chữ xưng hô có dấu ("Dì", "chị", "bà") không phải tên; "Chi" gõ không dấu vẫn có thể là tên.
  const cleaned=groups.map(strip).filter(list=>list.length&&!(list.length===1&&TITLE_WORDS.has(list[0].toLowerCase())));
  // Cả câu gõ có dấu thì mọi tên trong câu coi là có dấu ("Đám giỗ nhà bác Hai": "Hai" là số thứ, không phải "Hải").
  const accentedText=original.some(word=>word.toLowerCase()!==plain(word));
  return {kind,parts:cleaned.map(list=>list.map(plain).join(' ')),exactParts:cleaned.map(list=>accentedText?list.join(' ').toLowerCase():''),originalParts:cleaned.map(list=>list.join(' ')),text};
}
const TITLE_WORDS=new Set(['anh','chị','em','bé','cô','chú','bác','cậu','mợ','dì','thím','dượng','ông','bà','ba','mẹ','vợ','chồng','nội','ngoại','cháu','con','bạn','nhà','gia','đình','gửi','mừng']);
// Mức khớp của một phần tên với một người: 4 = trùng tên có dấu, 3 = trùng khi bỏ dấu (hoặc tên gọi khác), 2 = phần tên bắt đầu bằng tên đó ("long sn" ~ "Long"), 0 = không.
function nameScore(part,person,exact=''){
  let best=0;
  for(const candidate of [person.name,...(person.aliases||[])]){
    const name=plain(candidate);if(!name)continue;
    const accented=lowerWords(candidate).join(' ');
    if(exact&&accented===exact)return 4;
    // exact chỉ có khi câu diễn giải gõ có dấu: khi đó bắt buộc trùng dấu.
    // Diễn giải gõ CÓ dấu thì tên phải trùng cả dấu ("Hường" ≠ "Hương", "Hoà" ≠ "Hoa", "Phụ" ≠ "Phú"), kể cả khi so phần đầu tên.
    // Diễn giải gõ không dấu ("tan gia sy") thì so bỏ dấu.
    if(exact){
      if(exact.startsWith(`${accented} `)||accented.startsWith(`${exact} `))best=Math.max(best,2);
      continue;
    }
    if(part===name)best=Math.max(best,3);
    else if(part.startsWith(`${name} `)||name.startsWith(`${part} `))best=Math.max(best,2);
  }
  return best;
}
// transactions: khoản chi [{id, journalId, profileId, profileName, date, amount, description, category, subcategory}] chưa liên kết.
// Trả mỗi khoản: class 'sure' (mỗi phần tên đúng một người) | 'ambiguous' (có phần tên khớp nhiều người: chọn theo nhóm, nơi quen) | 'none'; kind gợi ý mung | chi_phi_di.
function matchCandidates(transactions,people){
  return transactions.map(item=>{
    const {kind,parts,exactParts,originalParts,text}=namesInDescription(item.description);
    const options=parts.map((part,index)=>{
      const scored=people.map(person=>({person,score:nameScore(part,person,exactParts[index])})).filter(entry=>entry.score>0);
      const top=Math.max(0,...scored.map(entry=>entry.score));
      return {part,name:originalParts[index],people:scored.filter(entry=>entry.score===top).map(entry=>entry.person.id)};
    });
    const matched=options.filter(option=>option.people.length);
    const cls=!matched.length?'none':matched.some(option=>option.people.length>1)?'ambiguous':'sure';
    return {...item,occasion:kind,parts:options,class:cls,suggestedKind:TRAVEL.test(text)?'chi_phi_di':'mung',
      personIds:cls==='sure'?[...new Set(matched.map(option=>option.people[0]))]:[]};
  });
}
// "cưới" và "cuối" (cuối năm) giống nhau khi bỏ dấu: chữ có dấu phải có "ư" mới là cưới; chữ gõ không dấu "cuoi" thì vẫn nhận.
const isWeddingWord=word=>plain(word)==='cuoi'&&(/ư/i.test(word)||plain(word)===String(word).toLowerCase());
const lowerTokens=value=>String(value??'').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim().split(' ').filter(Boolean);
// Kỉ niệm ngày cưới của chính hai vợ chồng không phải đi mừng ai.
const OWN_ANNIVERSARY=/\bk[iy] niem\b/;
const mentionsWedding=description=>!OWN_ANNIVERSARY.test(plain(description))&&lowerTokens(description).some(isWeddingWord);
// Khoản chi đi tiền hiếu hỉ (để đưa vào danh sách ghép): Lễ nghĩa › Weddings / Thăm hỏi, hoặc diễn giải nhắc một dịp (cưới, hỏi, thôi nôi, đầy tháng,
// tân gia, mừng thọ, tang, viếng, giỗ...) và nằm ở Lễ nghĩa (hoặc chưa có hạng mục) theo quy ước 19/11/2026. Xe/đồ đi đám (Đi lại, Trang phục) và dịp
// của chính nhà mình (Tình yêu › Đám cưới, Con cái, Phụng dưỡng ba mẹ...) không phải tiền đi nên không lọt vào.
const GIFT_CATEGORIES=new Set(['le nghia','']);
const isGiftTransaction=item=>item.type==='withdrawal'&&GIFT_CATEGORIES.has(plain(item.category))&&!OWN_ANNIVERSARY.test(plain(item.description))&&(Boolean(namesInDescription(item.description).kind)||(plain(item.category)==='le nghia'&&['weddings','tham hoi'].includes(plain(item.subcategory))));

// ---------- Trạng thái đáp lễ và gợi ý ----------
const dayOf=value=>{const text=String(value||'');return /^\d{4}-\d{2}-\d{2}/.test(text)?text.slice(0,10):/^\d{4}-\d{2}$/.test(text)?`${text}-15`:/^\d{4}$/.test(text)?`${text}-07-01`:null};
// Giá 1 chỉ SJC ở một ngày theo lịch sử [[ngày, giá 1 lượng]]: giá gần nhất không sau ngày đó; lịch sử không phủ tới thì null.
function goldPriceAt(history,date){
  if(!date||!history?.length||history[0][0]>date)return null;
  let found=null;for(const [day,price] of history){if(day<=date)found=price;else break}
  return found?found/CHI_PER_LUONG:null;
}
const roundUp=(value,step=100_000)=>value>0?Math.ceil(value/step-1e-9)*step:0;
const TOLERANCE=0.1;
const MANUAL_REASONS={truoc_so:'trước khi bắt đầu ghi chép',ngoai_so:'tiền/vàng chưa ghi vào sổ thu chi',khac:'ghi tay'};
// people, events, received, links, manual (db.js); transactions: mọi khoản chi của nhóm (để đọc số tiền/ngày của khoản đã liên kết);
// gold: {price (1 lượng hôm nay), history [[ngày, giá 1 lượng]]}; inflationSteps: mốc lạm phát chung (Cài đặt › Lạm phát), cùng tham số với mục tiêu.
function bookView({people=[],events=[],received=[],links=[],manual=[],transactions=[],today,gold=null,inflationSteps=[]}){
  const eventById=new Map(events.map(event=>[event.id,event])),txnByKey=new Map(transactions.map(item=>[`${item.profileId}:${item.journalId}`,item]));
  const goldToday=gold?.price>0?gold.price/CHI_PER_LUONG:null,missing=[];
  const rows=people.map(person=>{
    const got=received.filter(item=>item.personId===person.id).map(item=>{
      const event=eventById.get(item.eventId)||null,date=dayOf(event?.date),thenPrice=item.gold>0?goldPriceAt(gold?.history,date):null;
      return {eventId:item.eventId,event:event?{id:event.id,kind:event.kind,title:event.title,date:event.date}:null,cash:item.cash,gold:item.gold,attendees:item.attendees,confirmed:item.confirmed,note:item.note,
        goldValueThen:thenPrice===null?null:Math.round(item.gold*thenPrice),goldValueToday:item.gold>0&&goldToday?Math.round(item.gold*goldToday):null,
        value:item.cash+(item.gold>0?Math.round(item.gold*(thenPrice??goldToday??0)):0),date};
    }).filter(item=>item.cash>0||item.gold>0);
    const given=links.filter(link=>link.personId===person.id).map(link=>{
      const txn=txnByKey.get(`${link.profileId}:${link.journalId}`);
      if(!txn){missing.push({personId:person.id,name:person.name,profileId:link.profileId,journalId:link.journalId});return {profileId:link.profileId,journalId:link.journalId,kind:link.kind,missing:true}}
      const shared=links.filter(other=>other.profileId===link.profileId&&other.journalId===link.journalId&&other.personId!==person.id).map(other=>people.find(item=>item.id===other.personId)?.name).filter(Boolean);
      // Một khoản chung cho nhiều người (vd. "Quà cưới Veo BVy"): mỗi người được tính một phần bằng nhau.
      const share=1+shared.length,full=Number(txn.amount)||0;
      return {profileId:link.profileId,journalId:link.journalId,transactionId:txn.id,kind:link.kind,date:String(txn.date).slice(0,10),amount:Math.round(full/share),fullAmount:full,description:txn.description||'',profileName:txn.profileName||'',category:txn.category||'',subcategory:txn.subcategory||'',sharedWith:shared};
    });
    // Khoản ghi tay: vàng quy theo giá lúc đi (không có lịch sử giá thì giá hôm nay), như khoản họ mừng.
    for(const item of manual.filter(entry=>entry.personId===person.id)){
      const date=dayOf(item.date),thenPrice=item.known&&item.gold>0?goldPriceAt(gold?.history,date):null;
      given.push({manual:true,id:item.id,kind:'mung',date,dateText:item.date||null,known:item.known,cash:item.cash,gold:item.gold,reason:item.reason,reasonLabel:MANUAL_REASONS[item.reason]||MANUAL_REASONS.khac,note:item.note,
        goldValueThen:thenPrice===null?null:Math.round(item.gold*thenPrice),goldValueToday:item.gold>0&&goldToday?Math.round(item.gold*goldToday):null,
        amount:item.known?item.cash+(item.gold>0?Math.round(item.gold*(thenPrice??goldToday??0)):0):0});
    }
    // Theo ngày; khoản ghi tay không nhớ ngày xếp sau cùng.
    given.sort((a,b)=>(a.date?0:1)-(b.date?0:1)||String(a.date||'').localeCompare(String(b.date||'')));
    const gifts=given.filter(item=>!item.missing&&item.kind==='mung'),givenTotal=gifts.reduce((sum,item)=>sum+item.amount,0),unknown=gifts.filter(item=>item.manual&&!item.known).length;
    const givenGold=Math.round(gifts.reduce((sum,item)=>sum+(item.manual&&item.known?item.gold:0),0)*100)/100,givenCash=gifts.reduce((sum,item)=>sum+(item.manual?(item.known?item.cash:0):item.amount),0);
    const receivedValue=got.reduce((sum,item)=>sum+item.value,0),firstReceived=got.map(item=>item.date).filter(Boolean).sort()[0]||null;
    let status='chua_co',compare=null;
    if(got.length&&!gifts.length)status='chua_dap_le';
    else if(got.length&&gifts.length){
      if(firstReceived&&gifts[0].date&&gifts[0].date<firstReceived)status='minh_di_truoc';
      else{
        status='da_dap_le';
        const answer=gifts.filter(item=>!firstReceived||!item.date||item.date>=firstReceived).at(-1)||gifts.at(-1),target=got.at(-1).value;
        compare=target>0&&!(answer.manual&&!answer.known)?(answer.amount<target*(1-TOLERANCE)?'thap_hon':answer.amount>target*(1+TOLERANCE)?'cao_hon':'tuong_duong'):null;
      }
    }else if(gifts.length)status='chi_minh_di';
    // Cán cân hai chiều (để tô màu nhận diện): tổng mình đã đi so với tổng họ đã đi nhà mình (vàng quy theo giá lúc nhận); lệch trong 10% là ngang nhau.
    // Có khoản không nhớ số thì không so được.
    const balance=got.length&&gifts.length&&receivedValue>0&&!unknown?{diff:givenTotal-receivedValue,
      level:givenTotal>receivedValue*(1+TOLERANCE)?'more':givenTotal<receivedValue*(1-TOLERANCE)?'less':'equal'}:null;
    // Gợi ý (chỉ là thông tin): theo khoản họ mừng gần nhất. Tiền: từ đúng số đó tới số đã tính trượt giá (làm tròn lên 100.000); vàng: cùng số chỉ.
    let suggestion=null;const last=got.at(-1);
    if(last){
      const factor=last.date?goalsLib.inflationFactor(inflationSteps,last.date,today):1;
      suggestion={from:last.cash>0?last.cash:0,to:last.cash>0?Math.max(last.cash,roundUp(last.cash*factor)):0,factor:Math.round(factor*1000)/1000,since:last.date,
        gold:last.gold>0?last.gold:0,goldValueToday:last.goldValueToday,goldPriceMissing:last.gold>0&&!goldToday,
        companions:last.attendees>=2?last.attendees-1:0};
    }
    return {id:person.id,name:person.name,group:person.groupLabel,org:person.org,side:person.side,plusOne:person.plusOne,household:person.household,aliases:person.aliases,note:person.note,
      received:got,receivedCash:got.reduce((sum,item)=>sum+item.cash,0),receivedGold:Math.round(got.reduce((sum,item)=>sum+item.gold,0)*100)/100,receivedValue,
      given,givenTotal,givenCash,givenGold,givenUnknown:unknown,givenCount:gifts.length,manualCount:gifts.filter(item=>item.manual).length,
      // Tách theo căn cứ: khoản có trong sổ thu chi (giao dịch đã liên kết) và khoản ghi tay (không có chứng từ thu chi).
      givenLedger:gifts.reduce((sum,item)=>sum+(item.manual?0:item.amount),0),givenManual:gifts.reduce((sum,item)=>sum+(item.manual?item.amount:0),0),status,compare,balance,suggestion};
  });
  const count=key=>rows.filter(row=>row.status===key).length;
  return {today,events:events.map(event=>({...event,kindLabel:KINDS[event.kind]||event.kind})),people:rows,
    summary:{people:rows.length,givers:rows.filter(row=>row.received.length).length,receivedCash:rows.reduce((sum,row)=>sum+row.receivedCash,0),receivedGold:Math.round(rows.reduce((sum,row)=>sum+row.receivedGold,0)*100)/100,
      givenTotal:rows.reduce((sum,row)=>sum+row.givenTotal,0),manualCount:rows.reduce((sum,row)=>sum+row.manualCount,0),givenLedger:rows.reduce((sum,row)=>sum+row.givenLedger,0),givenManual:rows.reduce((sum,row)=>sum+row.givenManual,0),chuaDapLe:count('chua_dap_le'),daDapLe:count('da_dap_le'),minhDiTruoc:count('minh_di_truoc'),chiMinhDi:count('chi_minh_di')},
    gold:{priceToday:goldToday?Math.round(goldToday):null},missingLinks:missing};
}
// Tìm người theo tên (bỏ dấu, có dùng tên gọi khác) cho ô tìm kiếm, gợi ý lúc nhập và công cụ MCP. group (tùy chọn) để phân biệt người trùng tên.
function findPeople(rows,query,group=''){
  const text=plain(query),wantGroup=plain(group);if(!text)return [];
  const scored=rows.map(row=>{let score=0;for(const name of [row.name,...(row.aliases||[])]){const value=plain(name);if(value===text)score=Math.max(score,3);else if(value.startsWith(`${text} `)||text.startsWith(`${value} `))score=Math.max(score,2);else if(value.includes(text))score=Math.max(score,1)}return {row,score}})
    .filter(entry=>entry.score>0&&(!wantGroup||plain(entry.row.group).includes(wantGroup)||plain(entry.row.org).includes(wantGroup)));
  const top=Math.max(0,...scored.map(entry=>entry.score));
  return scored.filter(entry=>entry.score===top).map(entry=>entry.row);
}
// Người trong sổ khớp một diễn giải đang gõ (vd. "Đám cưới Tiên"): dùng cho thẻ gợi ý trong form ghi chép.
function lookupDescription(rows,description){
  const {parts,exactParts}=namesInDescription(description),found=new Map();
  parts.forEach((part,index)=>{
    const scored=rows.map(row=>({row,score:nameScore(part,{name:row.name,aliases:row.aliases},exactParts[index])})).filter(entry=>entry.score>0),top=Math.max(0,...scored.map(entry=>entry.score));
    for(const entry of scored)if(entry.score===top)found.set(entry.row.id,entry.row);
  });
  return [...found.values()];
}

module.exports={plain,KINDS,MANUAL_REASONS,TEMPLATE_COLUMNS,AI_PROMPT,templateCsv,parseNumber,parseGuestSheets,namesInDescription,matchCandidates,isGiftTransaction,bookView,goldPriceAt,findPeople,lookupDescription,dayOf,roundUp,CHI_PER_LUONG};
