// Bí danh khi gửi dữ liệu ra AI (MCP): cấu hình đặt ở giao diện, Cài đặt › Bí danh, lưu trong app_settings của wallet-ui.db.
// Không cần sửa .env; biến COMM_RADAR_ALIASES_* / MCP_MEMBER_ALIASES chỉ còn là cách cũ, dùng khi trang Cài đặt chưa điền.
//
// comm-radar là bảng CHUẨN của cả 4 dự án. Mỗi người trong bảng đó có một mã ổn định (key). Ở ví, mỗi hồ sơ thành viên
// được NỐI với một mã; đổi bí danh hay gộp người ở comm-radar thì ví tự theo (mã cũ chuyển hướng qua bảng moved).
// Thứ tự chọn bí danh cho một hồ sơ: 1) mã đã nối → 2) tên trùng trong bảng chung → 3) bí danh riêng ở ví
// (đặt ở trang này, hoặc MCP_MEMBER_ALIASES cũ) → 4) tên thật.
//
// Người liên quan (không phải thành viên): người trong sổ vay nợ và sổ hiếu hỉ. Mỗi tên cũng nối được với một mã người
// ở comm-radar. comm-radar gợi ý (code khớp trước, tên khó thì LLM trên máy xét, qua POST /internal/aliases/match); chủ
// bấm "Đúng" mới nối, "Không phải" thì không gợi ý người đó cho tên này nữa. Khi gửi ra AI, tên đã nối dùng bí danh của
// người đó (thắng cả tên trùng trong bảng chung).
//
// Ví chỉ đọc comm-radar qua API (shared-aliases.js); không đọc DB hay file của comm-radar. Log không ghi tên người.
'use strict';

const path=require('node:path');
const {parseSharedAliasConfig}=require('./shared-aliases');

const KEY_CONNECTION='comm_radar_aliases';   // {url, token}
const KEY_MEMBERS='member_aliases';          // {profileId: {key, own}}
const KEY_RELATED='related_aliases';         // {fold(tên): {name, key, rejected:[mã]}}
const KEY_PATTERN=/^[A-Za-z0-9_-]{1,64}$/;
const MAX_ALIAS=40;

const fold=text=>String(text??'').normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').replace(/\s+/g,' ').toLowerCase().trim();
const words=text=>new Set(fold(text).split(' ').filter(Boolean));
const badRequest=message=>Object.assign(new Error(message),{status:400});

function rawConnection(store){
  const value=store.setting(KEY_CONNECTION);
  return value&&typeof value==='object'?{url:String(value.url||''),token:String(value.token||'')}:{url:'',token:''};
}

// Cho giao diện: không bao giờ trả token, chỉ 4 ký tự cuối.
function connection(store){
  const {url,token}=rawConnection(store);
  return {url,hasToken:Boolean(token),tokenTail:token?token.slice(-4):''};
}

// token trống = giữ token cũ (để sửa địa chỉ không phải dán lại token). clear = tắt hẳn kết nối.
function saveConnection(store,{url='',token='',clear=false}={}){
  if(clear){store.saveSetting(KEY_CONNECTION,{url:'',token:''});return connection(store)}
  const cleanUrl=String(url||'').trim();
  let parsed;
  try{parsed=new URL(cleanUrl)}catch{throw badRequest('Địa chỉ comm-radar không hợp lệ (vd. http://100.x.y.z:8710/internal/aliases).')}
  if(parsed.protocol!=='http:'&&parsed.protocol!=='https:')throw badRequest('Địa chỉ comm-radar phải bắt đầu bằng http:// hoặc https://.');
  const newToken=String(token||'').trim().replace(/^Bearer\s+/i,'');
  const keep=rawConnection(store).token;
  const finalToken=newToken||keep;
  if(finalToken.length<24)throw badRequest('Cần token đọc bảng bí danh của comm-radar (ALIASES_READ_TOKEN, ít nhất 24 ký tự).');
  store.saveSetting(KEY_CONNECTION,{url:cleanUrl,token:finalToken});
  return connection(store);
}

// Cấu hình cho shared-aliases: trang Cài đặt thắng; chưa điền thì dùng biến môi trường cũ. Trả {config, source}.
function sharedConfig(store,{env=process.env,dbFile=null,envConfig}={}){
  const {url,token}=store?rawConnection(store):{url:'',token:''};
  const cacheFile=dbFile?path.join(path.dirname(dbFile),'shared-aliases.json'):null;
  if(url&&token)return {config:{url,token,cacheFile,ttlMs:60_000},source:'settings'};
  let legacy=envConfig;
  if(legacy===undefined){try{legacy=parseSharedAliasConfig(env,{dbFile})}catch{legacy=null}}
  return legacy?{config:legacy,source:'env'}:{config:null,source:''};
}

function memberRows(store){
  const value=store.setting(KEY_MEMBERS);
  const out={};
  if(value&&typeof value==='object')for(const [id,row] of Object.entries(value)){
    if(!row||typeof row!=='object')continue;
    const key=String(row.key||''),own=String(row.own||'');
    if(key||own)out[id]={key,own};
  }
  return out;
}

function saveRow(store,profileId,patch){
  const id=String(profileId||'').trim();
  if(!id||id.length>100)throw badRequest('Thiếu hồ sơ.');
  const rows=memberRows(store),next={...(rows[id]||{key:'',own:''}),...patch};
  if(next.key||next.own)rows[id]=next;else delete rows[id];
  store.saveSetting(KEY_MEMBERS,rows);
  return rows[id]||{key:'',own:''};
}

// key trống = bỏ nối.
function setLink(store,profileId,key){
  const clean=String(key||'').trim();
  if(clean&&!KEY_PATTERN.test(clean))throw badRequest('Mã người không hợp lệ.');
  return saveRow(store,profileId,{key:clean});
}

function setOwn(store,profileId,alias){
  const clean=String(alias||'').trim();
  if(clean.length>MAX_ALIAS)throw badRequest(`Bí danh tối đa ${MAX_ALIAS} ký tự.`);
  if(clean.includes(',')||clean.includes('='))throw badRequest('Bí danh không được chứa dấu phẩy hay dấu bằng.');
  return saveRow(store,profileId,{own:clean});
}

// Theo bảng chuyển hướng tới mã còn sống; vòng lặp hoặc đứt thì trả null.
function follow(key,byKey,moved={}){
  let current=key;
  const seen=new Set();
  while(current&&!byKey.has(current)){
    if(seen.has(current))return null;
    seen.add(current);
    current=moved[current];
  }
  return current&&byKey.has(current)?current:null;
}

// Gợi ý người trong bảng chung cho một hồ sơ: trùng nguyên tên (bỏ dấu) trước; không có thì người có ≥ 2 chữ trùng (tối đa 3).
function suggest(name,entries){
  const target=fold(name);
  if(!target)return [];
  const exact=entries.filter(entry=>entry.key&&entry.names.some(item=>fold(item)===target));
  if(exact.length)return exact.map(entry=>entry.key).slice(0,3);
  const mine=words(name);
  if(mine.size<2)return [];
  const scored=[];
  for(const entry of entries){
    if(!entry.key)continue;
    let best=0;
    for(const item of entry.names){
      let shared=0;
      for(const word of words(item))if(mine.has(word))shared++;
      best=Math.max(best,shared);
    }
    if(best>=2)scored.push([best,entry.key]);
  }
  return scored.sort((a,b)=>b[0]-a[0]).slice(0,3).map(item=>item[1]);
}

// members: [{id, name}]. Trả {id: {alias, source: link|shared|own|env|'', key, lost}}.
// lost = đã nối một mã nhưng mã đó không còn trong bảng chung (người bị xoá ở comm-radar).
function choose(members,rows,entries,moved={},envOwn={}){
  const byKey=new Map(entries.filter(entry=>entry.key).map(entry=>[entry.key,entry]));
  const byName=new Map();
  for(const entry of entries)for(const item of entry.names){const k=fold(item);if(k&&!byName.has(k))byName.set(k,entry)}
  const envById=new Map(),envByName=new Map();
  for(const [k,v] of Object.entries(envOwn||{})){
    const alias=String(v||'').trim();if(!alias)continue;
    envById.set(String(k).trim().toLowerCase(),alias);envByName.set(fold(k),alias);
  }
  const out={};
  for(const member of members){
    const row=rows[member.id]||{key:'',own:''};
    let result={alias:'',source:'',key:'',lost:false};
    if(row.key){
      const live=follow(row.key,byKey,moved);
      if(live)result={alias:byKey.get(live).alias,source:'link',key:live,lost:false};
      else result.lost=true;
    }
    if(!result.source){
      const hit=byName.get(fold(member.name));
      if(hit)result={...result,alias:hit.alias,source:'shared',key:hit.key||''};
      else if(row.own)result={...result,alias:row.own,source:'own'};
      else{
        const env=envById.get(String(member.id).toLowerCase())||envByName.get(fold(member.name));
        if(env)result={...result,alias:env,source:'env'};
      }
    }
    out[member.id]=result;
  }
  return out;
}

// Cho MCP: {profileId: bí danh} của các hồ sơ đã nối mã (lớp 1) và {profileId: bí danh riêng} (lớp 3).
function guardInputs(store,{entries=[],moved={}}={}){
  const rows=memberRows(store);
  const byKey=new Map(entries.filter(entry=>entry.key).map(entry=>[entry.key,entry]));
  const linked={},own={};
  for(const [id,row] of Object.entries(rows)){
    if(row.key){const live=follow(row.key,byKey,moved);if(live)linked[id]=byKey.get(live).alias}
    if(row.own)own[id]=row.own;
  }
  return {linked,own};
}

// ---- Người liên quan (vay nợ, hiếu hỉ)
function relatedRows(store){
  const value=store.setting(KEY_RELATED);
  const out={};
  if(value&&typeof value==='object')for(const [k,row] of Object.entries(value)){
    if(!row||typeof row!=='object')continue;
    const name=String(row.name||'').trim(),key=String(row.key||'');
    const rejected=Array.isArray(row.rejected)?row.rejected.filter(item=>typeof item==='string'&&KEY_PATTERN.test(item)).slice(-20):[];
    if(name&&fold(name)===k&&(key||rejected.length))out[k]={name,key,rejected};
  }
  return out;
}

function saveRelated(store,name,patch){
  const clean=String(name||'').trim();
  if(!clean||clean.length>100)throw badRequest('Thiếu tên người.');
  const k=fold(clean),rows=relatedRows(store);
  const next={...(rows[k]||{name:clean,key:'',rejected:[]}),name:clean,...patch};
  if(next.key||next.rejected.length)rows[k]=next;else delete rows[k];
  store.saveSetting(KEY_RELATED,rows);
  return rows[k]||{name:clean,key:'',rejected:[]};
}

// key trống = bỏ nối.
function setRelated(store,name,key){
  const clean=String(key||'').trim();
  if(clean&&!KEY_PATTERN.test(clean))throw badRequest('Mã người không hợp lệ.');
  const row=relatedRows(store)[fold(name)];
  return saveRelated(store,name,{key:clean,rejected:(row?.rejected||[]).filter(item=>item!==clean)});
}

// "Không phải": không gợi ý người này cho tên này nữa (đang nối thì bỏ nối).
function rejectRelated(store,name,key){
  const clean=String(key||'').trim();
  if(!KEY_PATTERN.test(clean))throw badRequest('Mã người không hợp lệ.');
  const row=relatedRows(store)[fold(name)]||{key:'',rejected:[]};
  return saveRelated(store,name,{key:row.key===clean?'':row.key,rejected:[...row.rejected.filter(item=>item!==clean),clean].slice(-20)});
}

// people: [{name, sources:['debt'|'gift']}]. matches: {fold(tên): {key, by}} từ comm-radar (có thể thiếu khi chưa kết nối).
// Trả [{name, sources, linkedKey, alias, lost, suggestion:{key, by}|null, pending}].
function relatedView(people,rows,entries,moved={},matches={}){
  const byKey=new Map(entries.filter(entry=>entry.key).map(entry=>[entry.key,entry]));
  return people.map(person=>{
    const k=fold(person.name),row=rows[k]||{key:'',rejected:[]},hit=matches[k]||null;
    const out={name:person.name,sources:person.sources||[],linkedKey:row.key,alias:'',lost:false,suggestion:null,pending:false};
    if(row.key){
      const live=follow(row.key,byKey,moved);
      if(live){out.alias=byKey.get(live).alias;out.linkedKey=live;return out}
      out.lost=true;
    }
    const rejected=new Set(row.rejected);
    const fromRadar=hit?.key?follow(hit.key,byKey,moved):null;
    if(fromRadar&&!rejected.has(fromRadar))out.suggestion={key:fromRadar,by:hit.by};
    else{
      const local=suggest(person.name,entries).filter(key=>!rejected.has(key));
      if(local.length===1)out.suggestion={key:local[0],by:'name'};
      else out.pending=hit?.by==='pending';
    }
    return out;
  });
}

// Cho MCP: {tên: bí danh} của người liên quan đã nối (cả các cách gọi khác của người đó trong sổ hiếu hỉ).
// giftPeople: [{name, aliases:[…]}].
function relatedGuard(store,{entries=[],moved={},giftPeople=[]}={}){
  const byKey=new Map(entries.filter(entry=>entry.key).map(entry=>[entry.key,entry]));
  const also=new Map();
  for(const person of giftPeople||[]){
    const k=fold(person?.name);if(!k)continue;
    also.set(k,[...(also.get(k)||[]),...(Array.isArray(person.aliases)?person.aliases:[])]);
  }
  const out={};
  for(const [k,row] of Object.entries(relatedRows(store))){
    if(!row.key)continue;
    const live=follow(row.key,byKey,moved);
    if(!live)continue;
    const alias=byKey.get(live).alias;
    for(const name of [row.name,...(also.get(k)||[])]){const clean=String(name||'').trim();if(clean&&!(clean in out))out[clean]=alias}
  }
  return out;
}

module.exports={KEY_CONNECTION,KEY_MEMBERS,KEY_RELATED,relatedRows,setRelated,rejectRelated,relatedView,relatedGuard,connection,saveConnection,sharedConfig,memberRows,setLink,setOwn,follow,suggest,choose,guardInputs,fold};
