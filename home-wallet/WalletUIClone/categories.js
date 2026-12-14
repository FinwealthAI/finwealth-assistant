'use strict';
// Hạng mục hợp lệ khi GHI giao dịch và gợi ý hạng mục theo diễn giải (luật dùng chung trong category-rules.json).
// Không gọi mạng, không đọc cơ sở dữ liệu: server.js truyền vào taxonomy, cấu hình và các hạng mục đã phân nhóm đặc biệt.
//
// Hạng mục cha hợp lệ = hạng mục cha trong category-taxonomy.json + hạng mục thu hợp lệ (taxonomy.income, categoryTypeDefaults)
// + các hạng mục đặc biệt đã cấu hình (nhóm đầu tư/khấu hao/bảo hiểm/tài chính/nợ, chuyển vốn, phí thẻ, lãi lỗ đầu tư...)
// + hạng mục người dùng đã xếp vào một nhóm KHÔNG phải sinh hoạt ở Cài đặt › Phân nhóm (Bảo hiểm, Khấu hao, Mua nhà...).
// Tên hạng mục con gửi làm hạng mục chính ("Thờ cúng") được đổi thành hạng mục cha + hạng mục con ("Lễ nghĩa" › "Thờ cúng"),
// trừ khi chính tên đó là hạng mục đặc biệt (vd. một hạng mục đã xếp nhóm Bảo hiểm thì không bị nhập vào hạng mục cha sinh hoạt nào).
const fs=require('fs');
const path=require('path');

// Chuẩn hóa diễn giải (normalize): chữ thường, đ→d, bỏ dấu, ký tự khác chữ/số thành một khoảng trắng.
const plain=value=>String(value??'').trim().toLowerCase().replace(/đ/g,'d').normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^a-z0-9]+/g,' ').trim();
const key=value=>String(value??'').normalize('NFC').replace(/\s+/g,' ').trim().toLowerCase();

// Không truyền file: mặc định category-rules.json + phần riêng WALLET_CONFIG_DIR/category-rules.local.json (xem local-config.js).
function loadRules(file){return file?JSON.parse(fs.readFileSync(file,'utf8')):require('./local-config').loadConfig('category-rules.json')}

// Biên dịch luật một lần; luật regex hỏng thì bỏ qua (và báo), không làm sập app.
function compileRules(data){
  const compile=(pattern,label)=>{try{return new RegExp(pattern)}catch(error){console.error(`category-rules.json: bỏ luật ${label}: ${error.message}`);return null}};
  const rules=(data?.rules||[]).map(rule=>({...rule,regex:compile(rule.pattern,rule.id||rule.category)})).filter(rule=>rule.regex&&rule.category);
  const subRules=new Map(Object.entries(data?.subcategoryRules||{}).map(([parent,list])=>[parent,(list||[]).map(([name,pattern])=>({name,regex:compile(pattern,`${parent} › ${name}`)})).filter(item=>item.regex)]));
  return {rules,subRules,examples:data?.examples||{}};
}

// Tên hạng mục đặc biệt từ health-config.json (không thuộc cây sinh hoạt nhưng vẫn ghi được).
function configuredNames(config={}){
  const list=[
    ...Object.values(config.categoryGroupDefaults||{}).flat(),
    ...(config.capitalCategories||[]),...(config.debtCategories||[]),...(config.repayCategories||[]),
    ...(config.savingsInterestCategories||[]),...(config.investmentPnlLegacyCategories||[]),...(config.cardFeeCategories||[]),
    ...(config.categoryTypeDefaults?.income||[]),...(config.categoryTypeDefaults?.both||[]),
    config.investmentPnlCategory,config.cardFeeCategory,config.cardRewardCategory,config.sponsorCategory,config.giftCategory,config.debtProvision?.category
  ];
  return list.filter(name=>typeof name==='string'&&name.trim());
}

// savedGroups: Map/obj tên hạng mục -> nhóm đã lưu ở Cài đặt › Phân nhóm (chỉ lấy nhóm không phải 'living').
function createCategoryRules({taxonomy={},rules=null,config={},savedGroups=new Map()}={}){
  const compiled=compileRules(rules);
  const parents=new Map(),childParent=new Map(),aliases=new Map(),special=new Set();
  const addParent=name=>{const value=String(name||'').trim();if(value&&!parents.has(key(value)))parents.set(key(value),value)};
  for(const name of configuredNames(config)){addParent(name);special.add(key(name))}
  for(const [name,group] of (savedGroups instanceof Map?savedGroups:new Map(Object.entries(savedGroups||{}))))if(group&&group!=='living'){addParent(name);special.add(key(name))}
  for(const parent of taxonomy.categories||[]){
    addParent(parent.name);
    for(const child of parent.children||[])if(!special.has(key(child.name)))childParent.set(key(child.name),{parent:parent.name,child:child.name});
  }
  for(const name of taxonomy.income||[])addParent(name);
  for(const [alias,target] of Object.entries(taxonomy.aliases||{}))if(parents.has(key(target)))aliases.set(key(alias),parents.get(key(target)));
  // Hạng mục con hợp lệ theo hạng mục cha (chuẩn hóa khoảng trắng/chữ hoa thường, trả về đúng tên chuẩn trong taxonomy).
  const childrenOf=new Map((taxonomy.categories||[]).map(parent=>[key(parent.name),new Map((parent.children||[]).map(child=>[key(child.name),child.name]))]));

  const isValid=name=>parents.has(key(name))&&!childParent.has(key(name));
  // Đưa một cặp (hạng mục, hạng mục con) về dạng hợp lệ. Trả {category, subcategory, changed: ''|'child'|'alias', valid}.
  function resolve(category,subcategory=''){
    const name=String(category||'').replace(/\s+/g,' ').trim(),sub=String(subcategory||'').replace(/\s+/g,' ').trim();
    if(!name)return {category:'',subcategory:sub,changed:'',valid:!sub};
    const asChild=childParent.get(key(name));
    if(asChild){
      // "Thờ cúng" làm hạng mục chính → "Lễ nghĩa" › "Thờ cúng" (hạng mục con gửi kèm, nếu có, phải trùng tên đó).
      return {category:asChild.parent,subcategory:asChild.child,changed:'child',valid:!sub||key(sub)===key(asChild.child)};
    }
    const alias=aliases.get(key(name));
    const canonical=alias||parents.get(key(name))||name,known=Boolean(alias)||parents.has(key(name));
    const subCanonical=sub?(childrenOf.get(key(canonical))?.get(key(sub))||''):'';
    const okSub=!sub||Boolean(subCanonical);
    return {category:canonical,subcategory:subCanonical||sub,changed:alias?'alias':'',valid:known&&okSub};
  }
  // Hạng mục cha gần nhất cho một tên không hợp lệ: theo luật diễn giải trước, rồi theo độ giống tên (bigram).
  function nearestParent(name,description=''){
    const byRule=suggest(`${description||''} ${name||''}`);
    if(byRule&&isValid(byRule.category))return byRule.category;
    const target=bigrams(plain(name));if(!target.size)return null;
    let best=null,bestScore=0;
    for(const candidate of parents.values()){
      if(special.has(key(candidate)))continue;
      const other=bigrams(plain(candidate));let shared=0;for(const item of target)if(other.has(item))shared++;
      const score=2*shared/(target.size+other.size);if(score>bestScore){bestScore=score;best=candidate}
    }
    return bestScore>=0.4?best:null;
  }
  // Gợi ý theo luật (không xét lịch sử): luật đầu tiên khớp diễn giải; hạng mục con theo luật con của hạng mục cha đó.
  function suggest(description){
    const text=plain(description);if(!text)return null;
    const rule=compiled.rules.find(item=>item.regex.test(text));if(!rule)return null;
    const sub=rule.subcategory||subcategoryFor(rule.category,text);
    return {category:rule.category,subcategory:sub,ruleId:rule.id||'',hint:rule.hint||'',notExpense:Boolean(rule.notExpense),weak:Boolean(rule.weak),example:rule.example||''};
  }
  function subcategoryFor(category,description){
    const text=plain(description),allowed=childrenOf.get(key(category));if(!text||!allowed?.size)return '';
    const hit=(compiled.subRules.get(category)||[]).find(item=>allowed.has(key(item.name))&&item.regex.test(text));
    return hit?allowed.get(key(hit.name)):'';
  }
  return {
    plain,isValid,resolve,suggest,subcategoryFor,nearestParent,
    parents:()=>[...parents.values()],
    isSpecial:name=>special.has(key(name)),
    parentOfChild:name=>childParent.get(key(name))?.parent||'',
    aliasOf:name=>aliases.get(key(name))||'',
    example:name=>compiled.examples[name]||'',
    rules:()=>compiled.rules.map(({regex,...rule})=>rule),
    examples:()=>({...compiled.examples})
  };
}
const bigrams=text=>{const out=new Set(),value=text.replace(/ /g,'');for(let index=0;index<value.length-1;index++)out.add(value.slice(index,index+2));return out};

module.exports={createCategoryRules,loadRules,compileRules,configuredNames,plain};
