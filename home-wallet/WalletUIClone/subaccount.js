'use strict';
// Tiểu khoản: tài khoản của một hồ sơ (ví dụ "VIB_quỹ dự trữ" ở Quỹ dự trữ) thực ra là một phần của cùng một tài khoản ngân hàng
// ("VIB" ở hồ sơ chủ quỹ). Liên kết lưu ở ghi chú tài khoản tiểu khoản bằng dấu [WALLET_SUBACCOUNT]{"parent":"<id tài khoản cha>"}.
// Mỗi hồ sơ vẫn ghi sổ riêng; chỉ ở hồ sơ tổng hợp có cả hai bên thì tiểu khoản được gộp vào dòng của tài khoản cha.
// Quỹ tách từ ví (nút Góp tiền của mục tiêu, "Tách quỹ riêng"): cùng dấu, thêm "fund":true (và "goal": id mục tiêu). Quỹ nằm CÙNG hồ sơ với ví cha,
// thuộc nhóm "Quỹ có mục đích riêng" (earmarked), vẫn là một tài khoản riêng để chi thẳng từ quỹ; ngân hàng chỉ báo một tổng nên ví cha mang `funds` để đối chiếu.
const TAG='WALLET_SUBACCOUNT';
const pattern=new RegExp(`\\[${TAG}\\](\\{[^\\n]*\\})`);

function parse(notes){
  const match=String(notes||'').match(pattern);if(!match)return null;
  try{const value=JSON.parse(match[1]);if(!/^\d+$/.test(String(value.parent||'')))return null;return {parent:String(value.parent),...(value.fund===true?{fund:true}:{}),...(/^\d+$/.test(String(value.goal||''))?{goal:String(value.goal)}:{})}}catch{return null}
}
const plain=notes=>String(notes||'').replace(pattern,'').replace(/\n{2,}/g,'\n').trim();
const withParent=(notes,parentId,extra={})=>[plain(notes),parentId?`[${TAG}]${JSON.stringify({parent:String(parentId),...extra})}`:''].filter(Boolean).join('\n');
const isFund=notes=>Boolean(parse(notes)?.fund);
// Quỹ con cùng hồ sơ: ví cha mang funds [{id,name,balance}] và bankBalance (= số dư ngân hàng báo trên sao kê); quỹ con mang fundOfName.
// Không gộp dòng (quỹ vẫn là tài khoản riêng để chi/rút và để gắn với mục tiêu). Danh sách là của MỘT hồ sơ (chưa có profileId) hoặc đã gắn profileId.
function attachFunds(accounts){
  const byId=new Map(accounts.map(item=>[`${item.profileId||''}:${item.id}`,item])),funds=new Map();
  for(const item of accounts){
    if(!item.fund||!item.subOf)continue;
    const parent=byId.get(`${item.profileId||''}:${item.subOf}`);if(!parent||parent.subOf)continue;
    funds.set(parent,[...(funds.get(parent)||[]),item]);
  }
  if(!funds.size)return accounts;
  const parentOf=new Map([...funds].flatMap(([parent,list])=>list.map(item=>[item,parent])));
  return accounts.map(item=>{
    const list=funds.get(item);
    if(list)return {...item,funds:list.map(fund=>({id:fund.id,name:fund.name,balance:fund.balance,active:fund.active})),bankBalance:item.balance+list.reduce((total,fund)=>total+(Number(fund.balance)||0),0)};
    const parent=parentOf.get(item);return parent?{...item,fundOfName:parent.name}:item;
  });
}

// Gộp tiểu khoản vào tài khoản cha trong danh sách của hồ sơ tổng hợp (mỗi dòng mang profileId/profileName/profileLabel).
// Chỉ gộp khi tài khoản cha có mặt trong cùng tầm nhìn và thuộc hồ sơ khác; số dư cộng dồn, thành phần nằm ở `parts`.
function fold(accounts){
  const byId=new Map(accounts.map(item=>[String(item.id),item])),children=new Map();
  for(const item of accounts){
    const parent=item.subOf&&byId.get(String(item.subOf));
    if(parent&&!parent.subOf&&parent.profileId!==item.profileId)children.set(String(parent.id),[...(children.get(String(parent.id))||[]),item]);
  }
  const absorbed=new Set([...children.values()].flat());
  return accounts.filter(item=>!absorbed.has(item)).map(item=>{
    const subs=children.get(String(item.id));if(!subs)return item;
    const parts=[item,...subs].map(part=>({id:part.id,name:part.name,profileId:part.profileId,profileName:part.profileName,profileLabel:part.profileLabel,balance:part.balance,active:part.active}));
    const join=key=>[...new Set(parts.map(part=>part[key]).filter(Boolean))].join(' + ');
    return {...item,balance:parts.reduce((sum,part)=>sum+part.balance,0),parts,profileName:join('profileName'),profileLabel:join('profileLabel')};
  });
}
// id tiểu khoản → dòng gộp, để giao dịch của tiểu khoản hiện như giao dịch của tài khoản gộp.
function redirects(folded){
  const map=new Map();
  for(const row of folded)for(const part of row.parts||[])if(String(part.id)!==String(row.id))map.set(String(part.id),{id:row.id,name:row.name});
  return map;
}
function remap(transactions,map){
  if(!map.size)return transactions;
  return transactions.map(item=>{
    const source=map.get(String(item.sourceId)),destination=map.get(String(item.destinationId));
    if(!source&&!destination)return item;
    return {...item,...(source?{sourceId:source.id,sourceName:source.name}:{}),...(destination?{destinationId:destination.id,destinationName:destination.name}:{})};
  });
}
module.exports={TAG,parse,plain,withParent,isFund,attachFunds,fold,redirects,remap};
