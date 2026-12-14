#!/usr/bin/env node
'use strict';
// Kiểm link tài khoản ↔ mục tiêu, CHỈ ĐỌC: dùng TRƯỚC khi xóa, gộp, đóng hoặc chuyển một tài khoản sang hồ sơ khác (sự cố 19/11: xóa sổ VPB_70 ở Quỹ dự trữ
// mà không biết mục tiêu #29 còn gắn với nó).
//
//   node goal-links.js --account <profileId>:<accountId>   mọi mục tiêu (mọi hồ sơ/nhóm, mọi trạng thái) đang gắn tài khoản đó
//   node goal-links.js --account <accountId>               như trên, khớp id tài khoản ở mọi hồ sơ (id Firefly trùng giữa các hồ sơ nên ghi rõ hồ sơ)
//   node goal-links.js --missing                            link của mục tiêu đang theo đuổi tới tài khoản không còn trong Firefly
//   thêm --json để in JSON
//
// Chạy trong container wallet_ui (docker exec wallet_ui node goal-links.js ...): đọc SQLite (WALLET_DB_FILE, mở chế độ chỉ đọc, không chạy migration)
// và hồ sơ (FIREFLY_PROFILES_FILE) như server.js; --missing gọi Firefly (FIREFLY_URL) bằng GET với token của từng hồ sơ. Không ghi gì.
const fs=require('fs');
const path=require('path');
const {DatabaseSync}=require('node:sqlite');
const goalsLib=require('./goals');

const fireflyUrl=(process.env.FIREFLY_URL||'http://app:8080').replace(/\/$/,'');
const profilesFile=process.env.FIREFLY_PROFILES_FILE||path.join(__dirname,'profiles.json');
const dbFile=process.env.WALLET_DB_FILE||path.join(path.dirname(profilesFile),'db','wallet-ui.db');
const STATUS={active:'đang chạy',paused:'tạm dừng',done:'đã hoàn thành',archived:'đã lưu trữ'};

function readConfig(){
  let parsed={};try{parsed=JSON.parse(fs.readFileSync(profilesFile,'utf8'))}catch(error){throw new Error(`Không đọc được ${profilesFile}: ${error.message}`)}
  return {profiles:(parsed.profiles||[]).filter(item=>item&&item.id&&item.name),groups:(parsed.groups||[]).filter(item=>item&&item.id&&item.name)};
}
function readGoals(file){
  if(!fs.existsSync(file))throw new Error(`Không thấy cơ sở dữ liệu ${file}`);
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    const json=(text,fallback)=>{try{return JSON.parse(text||'')??fallback}catch{return fallback}};
    const goals=db.prepare('SELECT id,scope_id,kind,name,status,links FROM goals ORDER BY id').all().map(row=>({id:Number(row.id),scopeId:row.scope_id,kind:row.kind,name:row.name,status:row.status,links:json(row.links,[])}));
    const hasEvents=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='goal_events'").get();
    const events=hasEvents?db.prepare('SELECT goal_id,profile_id,account_id,account_name FROM goal_events WHERE account_name IS NOT NULL ORDER BY id').all():[];
    return {goals,events};
  }finally{db.close()}
}
async function accountIds(profile){
  const ids=new Map();
  for(const type of ['asset','liabilities']){
    for(let page=1;page<=50;page++){
      const response=await fetch(`${fireflyUrl}/api/v1/accounts?type=${type}&limit=200&page=${page}`,{headers:{Accept:'application/vnd.api+json',Authorization:`Bearer ${profile.token}`}});
      if(!response.ok)throw new Error(`Firefly HTTP ${response.status}`);
      const body=await response.json();
      for(const item of body.data||[])ids.set(String(item.id),item.attributes?.name||'');
      if(page>=Number(body.meta?.pagination?.total_pages||1))break;
    }
  }
  return ids;
}

async function main(argv){
  const args=argv.slice(2),asJson=args.includes('--json'),at=args.indexOf('--account'),missing=args.includes('--missing');
  if(at<0&&!missing){console.error('Cách dùng: node goal-links.js --account <profileId>:<accountId> | --account <accountId> | --missing [--json]');return 2}
  const {profiles,groups}=readConfig(),{goals,events}=readGoals(dbFile);
  const scopeName=id=>profiles.find(item=>item.id===id)?.name||groups.find(item=>item.id===id)?.name||`(phạm vi đã xóa ${id})`;
  const profileName=id=>profiles.find(item=>item.id===id)?.name||`(hồ sơ đã xóa ${id})`;
  const lastName=(goal,link)=>link.name||events.filter(item=>Number(item.goal_id)===goal.id&&item.profile_id===link.profileId&&String(item.account_id)===String(link.accountId)).at(-1)?.account_name||'';
  const describe=(goal,link)=>({goalId:goal.id,goal:goal.name,status:goal.status,scope:scopeName(goal.scopeId),scopeId:goal.scopeId,profile:profileName(link.profileId),profileId:link.profileId,accountId:String(link.accountId),accountName:lastName(goal,link),mode:link.mode==='amount'?'amount':'all',amount:Number(link.amount)||0});
  const line=item=>`#${item.goalId} “${item.goal}” [${STATUS[item.status]||item.status}] · ${item.scope} → ${item.profile}:${item.accountId}${item.accountName?` “${item.accountName}”`:''} · ${item.mode==='all'?'toàn bộ số dư':`một phần ${item.amount.toLocaleString('vi-VN')} đ`}`;

  if(at>=0){
    const raw=String(args[at+1]||'').trim(),[left,right]=raw.includes(':')?[raw.slice(0,raw.lastIndexOf(':')),raw.slice(raw.lastIndexOf(':')+1)]:['',raw];
    if(!/^\d{1,12}$/.test(right)){console.error('Thiếu id tài khoản: --account <profileId>:<accountId> hoặc --account <accountId>');return 2}
    const hits=goals.flatMap(goal=>(goal.links||[]).filter(link=>String(link.accountId)===right&&(!left||link.profileId===left)).map(link=>describe(goal,link)));
    if(asJson)console.log(JSON.stringify({account:raw,goals:hits},null,2));
    else if(!hits.length)console.log(`Không mục tiêu nào gắn tài khoản ${raw}.`);
    else{console.log(`${hits.length} mục tiêu gắn tài khoản ${raw}:`);for(const item of hits)console.log(`  ${line(item)}`);if(hits.some(item=>['active','paused'].includes(item.status)))console.log('Có mục tiêu đang theo đuổi: bỏ hoặc thay link (trang mục tiêu) trước khi xóa/chuyển tài khoản.')}
    return 0;
  }
  // --missing: mục tiêu đang theo đuổi, đối chiếu với danh sách tài khoản hiện có của từng hồ sơ trong Firefly.
  const following=goals.filter(goal=>['active','paused'].includes(goal.status)&&!['networth','runway'].includes(goal.kind)&&(goal.links||[]).length);
  const ids=[...new Set(following.flatMap(goal=>goal.links.map(link=>link.profileId)))],byProfile=new Map(),failed=[];
  await Promise.all(ids.map(async id=>{
    const profile=profiles.find(item=>item.id===id);
    if(!profile){byProfile.set(id,new Set());return}
    if(!profile.token){failed.push(`${profile.name}: không có token`);return}
    try{byProfile.set(id,new Set((await accountIds(profile)).keys()))}catch(error){failed.push(`${profile.name}: ${error.message}`)}
  }));
  const items=goalsLib.missingLinks(following,byProfile).map(({goal,link})=>describe(goal,link));
  if(asJson)console.log(JSON.stringify({missing:items,unchecked:failed},null,2));
  else{
    console.log(items.length?`${items.length} link tới tài khoản không còn:`:'Không có link nào tới tài khoản không còn.');
    for(const item of items)console.log(`  ${line(item)}`);
    if(failed.length)console.log(`Chưa kiểm được (đọc Firefly lỗi): ${failed.join('; ')}`);
  }
  return failed.length?1:0;
}

if(require.main===module)main(process.argv).then(code=>{process.exitCode=code},error=>{console.error(error.message);process.exitCode=1});
module.exports={main};
