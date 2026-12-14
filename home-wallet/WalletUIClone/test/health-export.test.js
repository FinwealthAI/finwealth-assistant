'use strict';
// Health Home Wallet nhập bảo hiểm và BHXH qua MCP get_health_insurance_data (/api/insurance/health-export), không mở thẳng wallet-ui.db.
// Dùng dữ liệu mẫu giả (scripts/sample-data.js): chủ đọc được đủ bảng, thành viên bị chặn, chế độ strict không có công cụ.
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('http');
const fs=require('fs');
const os=require('os');
const path=require('path');
const {spawn}=require('child_process');
const sample=require('../scripts/sample-data');
const {createReader}=require('../advisor-reader');
const actions=require('../advisor-actions');
const mcpTools=require('../mcp-tools');

const freePort=()=>new Promise(resolve=>{const probe=http.createServer();probe.listen(0,'127.0.0.1',()=>{const port=probe.address().port;probe.close(()=>resolve(port))})});
const jsonFromBlock=text=>{const match=String(text||'').match(/<ket_qua_cong_cu[^>]*>\n([\s\S]*?)\n<\/ket_qua_cong_cu>/);return match?JSON.parse(match[1]):null};

test('get_health_insurance_data: chủ đọc dữ liệu thô, thành viên và chế độ strict bị chặn',{timeout:120_000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-health-export-')),firefly=await sample.startSampleFirefly(),port=await freePort();
  const {env}=sample.writeSample(dir,{fireflyPort:firefly.port});
  const server=spawn(process.execPath,[path.join(__dirname,'..','server.js')],{env:{...process.env,...env,PORT:String(port)},stdio:['ignore','pipe','pipe']});
  let logs='';server.stdout.on('data',chunk=>logs+=chunk);server.stderr.on('data',chunk=>logs+=chunk);
  t.after(async()=>{server.kill();await firefly.close();fs.rmSync(dir,{recursive:true,force:true})});
  const cookieOf=session=>`homewallet_session=${session}`;
  const call=(url,session)=>new Promise((resolve,reject)=>{
    const req=http.request({host:'127.0.0.1',port,path:url,method:'GET',headers:{Host:'localhost',Cookie:cookieOf(session)}},res=>{
      let raw='';res.on('data',chunk=>raw+=chunk);res.on('end',()=>{let parsed=null;try{parsed=JSON.parse(raw)}catch{}resolve({status:res.statusCode,body:parsed,raw})});
    });
    req.on('error',reject);req.end();
  });
  for(let i=0;i<100;i++){try{if((await call('/api/profiles',sample.SESSION_TOKENS.a)).status===200)break}catch{}await new Promise(resolve=>setTimeout(resolve,100))}

  const owner=await call('/api/insurance/health-export',sample.SESSION_TOKENS.a);
  assert.equal(owner.status,200,`${owner.raw.slice(0,300)}\n${logs}`);
  const data=owner.body.data;
  assert.deepEqual(data.contracts.map(row=>row.kind).sort(),['health','life'],'bỏ bảo hiểm xe');
  assert.ok(data.contracts.every(row=>'start_date' in row&&'insured_birth' in row&&'policy_no' in row),'cột thô snake_case như SELECT *');
  assert.deepEqual(data.claims.map(row=>[row.claim_no,row.status,row.claimed,row.approved]),[['BT-MAU-0001','partial',5e6,4e6]]);
  assert.deepEqual(data.claim_nos,['BT-MAU-0001']);
  assert.equal(data.benefits.length,3);
  assert.equal(data.values.length,1);
  assert.equal(data.social_people.length,3);
  assert.equal(data.social_salaries.length,4);
  assert.ok(data.social_config&&typeof data.social_config==='object','kèm tham số BHXH của health-config.json');

  const member=await call('/api/insurance/health-export',sample.SESSION_TOKENS.b);
  assert.equal(member.status,403,'thành viên không đọc được dữ liệu cả hộ');

  // Qua lớp MCP: chủ gọi được; thành viên nhận lỗi; strict không liệt kê công cụ.
  const proposals={store:actions.createProposalStore(),email:sample.USERS.a};
  const ownerRun=await mcpTools.runTool('get_health_insurance_data',{},{reader:createReader({port,cookieHeader:cookieOf(sample.SESSION_TOKENS.a),hostHeader:'localhost'}),today:'2026-12-01',proposals});
  assert.equal(ownerRun.isError,false,ownerRun.content);
  assert.equal(jsonFromBlock(ownerRun.content).contracts.length,2);
  const memberRun=await mcpTools.runTool('get_health_insurance_data',{},{reader:createReader({port,cookieHeader:cookieOf(sample.SESSION_TOKENS.b),hostHeader:'localhost'}),today:'2026-12-01',proposals:{...proposals,email:sample.USERS.b}});
  assert.equal(memberRun.isError,true);
  const names=privacy=>mcpTools.toolsFor({canWrite:false},privacy).map(tool=>tool.name);
  assert.ok(names({strict:false}).includes('get_health_insurance_data'));
  assert.ok(!names({strict:true}).includes('get_health_insurance_data'),'strict không có công cụ dữ liệu thô');
});
