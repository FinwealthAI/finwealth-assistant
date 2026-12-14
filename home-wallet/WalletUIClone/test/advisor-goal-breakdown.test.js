// Chạy: cd WalletUIClone && node --test test/advisor-goal-breakdown.test.js
// propose_goal_breakdown / get_goal_breakdown_template: bảng (stages hoặc CSV) đi qua đúng bộ nhập tệp của app (goal-import), khớp mục tiêu có sẵn theo tên, mức tăng giá theo Cài đặt.
const test=require('node:test');
const assert=require('node:assert/strict');
const actions=require('../advisor-actions');
const tools=require('../advisor-tools');
const mcpTools=require('../mcp-tools');
const goalImport=require('../goal-import');

const TODAY='2026-11-18';
const SCOPES=[{id:'primary',name:'Bích',kind:'profile',readOnly:false},{id:'giang',name:'Giang',kind:'shared-profile',readOnly:true},{id:'family',name:'Cả nhà',kind:'group',readOnly:true}];
const GROWTH={steps:[{from:'2020-01',rate:4}],indices:[{id:'hoc-phi',label:'Học phí đại học',rate:8}]};
const goalsFor=id=>({
  primary:{canEdit:true,goals:[{id:9,name:'Tạo server riêng',kind:'save',status:'active',access:'owner',target:1e7,hasBreakdown:false}],meta:{inflation:GROWTH}},
  giang:{canEdit:false,goals:[],meta:{inflation:GROWTH}},
  family:{canEdit:true,goals:[
    {id:16,name:'Học phí cho con',kind:'save',status:'active',access:'owner',target:3e9,hasBreakdown:false},
    {id:15,name:'Mua nhà',kind:'save',status:'active',access:'owner',target:3.2e9,hasBreakdown:true},
    {id:24,name:'Du lịch châu Âu',kind:'save',status:'archived',access:'owner',target:1e8},
    {id:9,name:'Tạo server riêng',kind:'save',status:'active',access:'owner',owner:{id:'primary',label:'Bích'},target:1e7}
  ],meta:{inflation:GROWTH}}
}[id]);

function fakeReader(){
  const calls=[];
  return {calls,
    async scopes(){return {currentId:'primary',list:SCOPES}},
    async resolveScope(scope){const wanted=String(scope||'').trim();if(!wanted)return 'primary';const hit=SCOPES.find(item=>item.id===wanted||item.name===wanted);if(!hit)throw new Error('scope');return hit.id},
    async scopeName(scope){return SCOPES.find(item=>item.id===scope)?.name||'Bích'},
    async get(path,params={},scope){calls.push({path,scope});if(path==='/api/goals')return goalsFor(await this.resolveScope(scope));throw new Error(`unexpected ${path}`)},
    // Bản thật: POST /api/goals/import → goal-import.importGoalFile (không AI).
    async post(path,body,scope){
      calls.push({path,scope,body});
      assert.equal(path,'/api/goals/import');assert.equal(body.useAi,false,'MCP không bao giờ đọc bằng AI');
      return goalImport.importGoalFile({input:body,config:{enabled:false},user:'t',today:TODAY,growth:GROWTH});
    }};
}
const STAGES=[
  {name:'Đại học',start:'2043-09',years:4,note:'Trường quốc tế',items:[{name:'Học phí',amount:300e6,growth:'học phí đại học'},{name:'Sinh hoạt',amount:120e6}]},
  {name:'Laptop',start:'2043-08',years:1,items:[{name:'Máy tính',amount:30e6,growth:'Không tăng'}]}
];
const run=input=>actions.proposeGoalBreakdown({reader:fakeReader(),today:TODAY,input,email:'a@b.c'});

test('stages → mục tiêu MỚI: đi qua bộ nhập mẫu, mức tăng giá theo tên trong Cài đặt, trả CSV để lưu',async()=>{
  const built=await run({scope:'Bích',name:'Quỹ đại học cho Bin',contingency_pct:10,annual_rate_pct:6,stages:STAGES});
  const item=built.proposal.items[0];
  assert.equal(item.action.method,'POST');assert.equal(item.action.path,'/api/goals');
  assert.equal(item.action.body.name,'Quỹ đại học cho Bin');assert.equal(item.action.body.kind,'save');assert.equal(item.action.body.annualRate,6);
  const bd=item.action.body.breakdown;
  assert.equal(bd.contingency,10);assert.equal(bd.stages.length,2);
  assert.deepEqual(bd.stages[0].items.map(entry=>entry.rate),['hoc-phi',require('../goals').GENERAL_RATE],'“học phí đại học” (khác hoa/thường) → id mức riêng; bỏ trống → lạm phát chung');
  assert.equal(bd.stages[1].items[0].rate,'','Không tăng → giữ giá');
  assert.equal(bd.source.method,'template');
  assert.match(built.csv,/^Bảng bóc tách mục tiêu/);assert.match(built.csv,/Quỹ đại học cho Bin/);assert.ok(!built.csv.startsWith('﻿'));
  assert.equal(built.fileName,'bang-boc-tach-quy-dai-hoc-cho-bin.csv');
  assert.match(built.text,/tạo mục tiêu mới/);assert.equal(built.proposal.scopeId,'primary');
});

test('tên trùng đúng một mục tiêu có sẵn → GẮN vào mục tiêu đó (PUT), create_new=true thì tạo mới kèm cảnh báo trùng',async()=>{
  const built=await run({scope:'Cả nhà',name:'hoc phi cho con',stages:STAGES});
  const item=built.proposal.items[0];
  assert.equal(item.action.method,'PUT');assert.equal(item.action.path,'/api/goals/16');
  assert.deepEqual(Object.keys(item.action.body).sort(),['breakdown'],'không có lãi suất thì chỉ gửi bảng');
  assert.match(item.label,/#16/);assert.match(built.text,/create_new=true/);
  const forced=await run({scope:'Cả nhà',name:'Học phí cho con',create_new:true,stages:STAGES});
  assert.equal(forced.proposal.items[0].action.method,'POST');
  assert.ok(forced.proposal.warnings.some(text=>/trùng tên/.test(text)));
});

test('goal chỉ rõ: thay bảng cũ có cảnh báo; mục tiêu lưu trữ / của thành viên khác bị chặn',async()=>{
  const built=await run({scope:'Cả nhà',goal:'15',annual_rate_pct:5,stages:STAGES});
  assert.equal(built.proposal.items[0].action.path,'/api/goals/15');assert.equal(built.proposal.items[0].action.body.annualRate,5);
  assert.ok(built.proposal.warnings.some(text=>/THAY bảng cũ/.test(text)));
  await assert.rejects(()=>run({scope:'Cả nhà',goal:'24',stages:STAGES}),/lưu trữ/);
  await assert.rejects(()=>run({scope:'Cả nhà',goal:'9',stages:STAGES}),error=>error.code==='read_only_scope');
});

test('nguyên văn CSV theo mẫu cũng nhận; mức tăng giá lạ / hồ sơ chỉ xem / thiếu dữ liệu bị từ chối rõ ràng',async()=>{
  const goals=require('../goals');
  const csv=goals.rowsToCsv(goals.breakdownToRows({name:'Mua xe',annualRate:6,initialAmount:0},goals.BREAKDOWN_SAMPLE,GROWTH));
  const built=await run({scope:'Bích',csv});
  assert.equal(built.proposal.items[0].action.body.name,'Mua xe');assert.equal(built.proposal.items[0].action.body.breakdown.stages.length,2);
  await assert.rejects(()=>run({scope:'Bích',name:'X',stages:[{name:'A',start:'2030-01',years:1,items:[{name:'a',amount:1e6,growth:'Giá vàng'}]}]}),/Giá vàng.*Lạm phát chung \| Không tăng \| Học phí đại học/);
  await assert.rejects(()=>run({scope:'Giang',name:'X',stages:STAGES}),error=>error.code==='read_only_scope');
  await assert.rejects(()=>run({scope:'Bích',stages:STAGES}),/name/);
  await assert.rejects(()=>run({scope:'Bích',name:'X',stages:[{name:'A',start:'2030-01',years:1,items:[]}]}),/chưa có khoản chi/);
  // CSV có mức riêng mới kèm % (chưa có trong Cài đặt) → không tự thêm vào Cài đặt
  const extra=csv.replace('Tăng giá,Lạm phát chung','Tăng giá,Giá xe điện,7\r\nTăng giá,Lạm phát chung').replace(/Giá xe,900000000,Lạm phát chung/,'Giá xe,900000000,Giá xe điện');
  await assert.rejects(()=>run({scope:'Bích',csv:extra}),/chưa có trong Cài đặt/);
});

test('hướng dẫn mẫu: mức tăng giá dùng được, CSV mẫu đọc lại được, chỉ mục tiêu tiết kiệm của chính phạm vi',async()=>{
  const guide=await actions.goalBreakdownGuide({reader:fakeReader(),input:{scope:'Cả nhà'}});
  assert.deepEqual(guide.growthChoices.map(item=>item.label),['Lạm phát chung','Không tăng','Học phí đại học']);
  assert.deepEqual(guide.goalsAcceptingBreakdown.map(goal=>goal.id),[16,15]);
  assert.ok(goalImport.parseTemplate(goalImport.readSheets(Buffer.from(guide.sampleCsv,'utf8'),'mau.csv')),'CSV mẫu đọc lại được');
});

test('đăng ký công cụ: mẫu là công cụ đọc; đề xuất cần quyền ghi; kết quả propose kèm csv',async()=>{
  assert.ok(mcpTools.READ_TOOLS.includes('get_goal_breakdown_template'));
  assert.ok(mcpTools.WRITE_TOOLS.includes('propose_goal_breakdown'));
  assert.ok(!mcpTools.toolsFor({canWrite:false}).some(tool=>tool.name==='propose_goal_breakdown'));
  const store=actions.createProposalStore(),proposals={store,email:'a@b.c',list:[]};
  const result=await tools.executeTool('propose_goal_breakdown',{scope:'Bích',name:'Quỹ đại học',stages:STAGES},{reader:fakeReader(),today:TODAY,proposals});
  assert.equal(result.isError,false,result.content);
  const body=JSON.parse(result.content.split('\n')[1]);
  assert.match(body.csv,/Quỹ đại học/);assert.ok(body.proposalId);
  assert.equal(proposals.list[0].kind,'goal_breakdown');
  const bad=await tools.executeTool('propose_goal_breakdown',{scope:'Bích',name:'X',stages:[{name:'A',start:'2030-13',years:1,items:[{name:'a',amount:1}]}]},{reader:fakeReader(),today:TODAY,proposals});
  assert.equal(bad.isError,true);assert.match(bad.content,/start/);
});

test('xác nhận: executeProposal gửi đúng method của từng mục',async()=>{
  const sent=[];const writer={async write(path,body,scope,method){sent.push({path,scope,method});return {id:1}}};
  await actions.executeProposal({scopeId:'family',items:[{label:'a',action:{method:'PUT',path:'/api/goals/16',body:{}}},{label:'b',action:{path:'/api/goals/16/entries',body:{}}}]},[0,1],writer);
  assert.deepEqual(sent.map(item=>item.method),['PUT','POST']);
});
