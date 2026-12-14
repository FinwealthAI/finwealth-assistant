// Chạy: cd WalletUIClone && node --test test/advisor-goals-statement.test.js
// Công cụ mục tiêu (get_goal, get_goal_plan, propose_goal_entry) và đối chiếu sao kê tài khoản (audit_account_statement) với bộ đọc giả.
const test=require('node:test');
const assert=require('node:assert/strict');
const actions=require('../advisor-actions');
const tools=require('../advisor-tools');
const {READ_PATHS}=require('../advisor-reader');

const TODAY='2026-11-17';
const SCOPES=[{id:'primary',name:'Bích',kind:'profile',readOnly:false},{id:'giang',name:'Giang',kind:'shared-profile',readOnly:true},{id:'family',name:'Cả nhà',kind:'group',readOnly:true}];
const GOALS={
  primary:{goals:[
    {id:9,name:'Tạo server riêng',kind:'save',status:'active',access:'owner',links:[],view:{current:2e6,goalAmount:1e7,percent:20}},
    {id:11,name:'Trả nợ thẻ',kind:'debt',status:'active',access:'owner',links:[],view:{}},
    {id:12,name:'Du lịch Nhật',kind:'save',status:'done',access:'owner',links:[],view:{}}
  ],meta:{members:[]}},
  family:{goals:[
    {id:15,name:'Mua nhà',kind:'save',status:'active',access:'owner',links:[{name:'Vàng',mode:'all',missing:false}],contribution:{mode:'auto',amount:5e6,day:5},view:{current:1e9,goalAmount:3e9}},
    {id:9,name:'Tạo server riêng',kind:'save',status:'active',access:'owner',owner:{id:'primary',label:'Bích'},links:[],view:{current:2e6,goalAmount:1e7}}
  ],meta:{members:[{id:'primary',label:'Bố'},{id:'giang',label:'Mẹ'}]}}
};
const DETAIL={9:{entries:[{id:1,date:'2026-11-01',amount:2e6,note:'',contributor:''}]},15:{entries:[{id:3,date:'2026-10-01',amount:1e6,contributor:'giang'}]}};

function fakeReader({transactions=[],after=[],accounts=null}={}){
  const calls=[];
  return {calls,
    async scopes(){return {currentId:'primary',list:SCOPES}},
    async resolveScope(scope){const wanted=String(scope||'').trim();if(!wanted)return 'primary';const hit=SCOPES.find(item=>item.id===wanted||item.name===wanted);if(!hit)throw new Error('scope');return hit.id},
    async scopeName(scope){return SCOPES.find(item=>item.id===scope)?.name||'Bích'},
    async get(path,params={},scope){
      calls.push({path,params,scope});
      const id=await this.resolveScope(scope);
      if(path==='/api/goals')return GOALS[id]||{goals:[],meta:{}};
      const detail=path.match(/^\/api\/goals\/(\d+)$/);if(detail)return {...(GOALS[id].goals.find(goal=>goal.id===Number(detail[1]))||{}),...DETAIL[detail[1]],meta:GOALS[id].meta};
      if(path==='/api/goals/plan')return {month:'2026-11',rows:[{id:15,name:'Mua nhà',amount:5e6,paid:0,left:5e6,state:'scheduled',autoDay:20}],total:5e6,paid:0,toDo:0,scheduled:5e6,capacity:4e6,overCapacity:true,adhoc:1,window:6};
      if(path==='/api/accounts')return params.type==='liabilities'?[]:(accounts||[{id:'4',name:'VIB',balance:10_500_000,type:'asset'},{id:'5',name:'VPB',balance:1,type:'asset'}]);
      if(path==='/api/transactions')return params.start>'2026-11-10'?after:transactions;
      throw new Error(`unexpected ${path}`);
    }};
}

test('bộ đọc cho phép đường mục tiêu (get_goals từng bị chặn vì thiếu trong READ_PATHS)',()=>{
  for(const path of ['/api/goals','/api/goals/capacity','/api/goals/plan'])assert.ok(READ_PATHS.has(path),path);
});

test('propose_goal_entry: góp vào mục tiêu nhóm ghi kèm người góp, ghi vào đúng phạm vi nhóm',async()=>{
  const {proposal,text}=await actions.proposeGoalEntry({reader:fakeReader(),today:TODAY,input:{scope:'Cả nhà',goal:'mua nhà',amount:3_000_000,contributor:'Mẹ',note:'thưởng Tết'},email:'a@b.c'});
  assert.equal(proposal.scopeId,'family');
  assert.deepEqual(proposal.items[0].action,{path:'/api/goals/15/entries',body:{amount:3_000_000,date:TODAY,note:'thưởng Tết',contributor:'giang'}});
  assert.match(proposal.items[0].label,/Góp 3\.000\.000 đ vào mục tiêu “Mua nhà”/);
  assert.ok(proposal.warnings.some(item=>/góp tự động/.test(item)),'nhắc đang góp tự động');
  assert.ok(proposal.warnings.some(item=>/tài khoản gắn/.test(item)),'nhắc tài khoản gắn đã tự tính');
  assert.match(text,/Chưa ghi/);
});

test('propose_goal_entry: mục tiêu của thành viên hiện trong nhóm thì ghi vào hồ sơ thành viên đó',async()=>{
  const {proposal}=await actions.proposeGoalEntry({reader:fakeReader(),today:TODAY,input:{scope:'Cả nhà',goal:'9',amount:500_000},email:'a@b.c'});
  assert.equal(proposal.scopeId,'primary');
  assert.equal(proposal.items[0].action.body.contributor,'');
});

test('propose_goal_entry: từ chối loại tự tính, mục tiêu đã xong, rút quá số góp tay, ngày tương lai, người góp ở hồ sơ thường',async()=>{
  const reader=fakeReader(),run=input=>actions.proposeGoalEntry({reader,today:TODAY,input,email:'a@b.c'});
  await assert.rejects(run({goal:'Trả nợ thẻ',amount:1}),/tự tính tiến độ/);
  await assert.rejects(run({goal:'Du lịch Nhật',amount:1}),/hoàn thành/);
  await assert.rejects(run({goal:'9',amount:-3_000_000}),/tối đa phần đã góp tay \(2\.000\.000 đ\)/);
  await assert.rejects(run({goal:'9',amount:1000,date:'2026-12-01'}),/không ở tương lai/);
  await assert.rejects(run({goal:'9',amount:1000,contributor:'Mẹ'}),/Chỉ mục tiêu của nhóm/);
  await assert.rejects(run({goal:'không có',amount:1000}),/Không thấy mục tiêu/);
  const ok=await run({goal:'9',amount:-2_000_000});assert.match(ok.proposal.items[0].label,/^Rút 2\.000\.000 đ khỏi/);
});

test('audit_account_statement: ghép theo số tiền ± ngày, báo dòng thiếu, dòng chỉ có trong sổ, số dư cuối kỳ lùi từ số dư hiện tại',async()=>{
  const transactions=[
    {journalId:'101',date:'2026-11-02T00:00:00+07:00',amount:150000,sourceId:'4',destinationId:'90',description:'Ăn trưa'},
    {journalId:'102',date:'2026-11-05T00:00:00+07:00',amount:20_000_000,sourceId:'80',destinationId:'4',description:'Lương'},
    {journalId:'103',date:'2026-11-06T00:00:00+07:00',amount:99_000,sourceId:'4',destinationId:'91',description:'Grab ghi nhầm'}
  ];
  const after=[{journalId:'104',date:'2026-11-12T00:00:00+07:00',amount:500_000,sourceId:'80',destinationId:'4',description:'Hoàn tiền'}];
  const reader=fakeReader({transactions,after});
  const result=await actions.auditAccountStatement({reader,today:TODAY,input:{account:'VIB',start:'2026-11-01',end:'2026-11-10',openingBalance:0,endBalance:19_550_000,lines:[
    {date:'2026-11-03',amount:-150000,description:'Ăn trưa'},
    {date:'2026-11-05',amount:20_000_000,description:'LUONG T11'},
    {date:'2026-11-08',amount:-300000,description:'Phí dịch vụ'}
  ]}});
  assert.equal(result.matched,2);
  assert.deepEqual(result.missingInLedger.map(line=>[line.date,line.amount,line.suggestedUiType]),[['2026-11-08',-300000,'expense']]);
  assert.deepEqual(result.onlyInLedger.map(row=>row.id),['103']);
  // Sổ cuối kỳ = 10.500.000 hiện tại − 500.000 vào sau kỳ = 10.000.000
  assert.equal(result.balance.ledgerAtEnd,10_000_000);
  assert.equal(result.balance.difference,9_550_000);
  assert.equal(result.balance.statementCheck,0,'sao kê cân: 0 + dòng = 19.550.000');
  assert.ok(result.findings.some(item=>/chưa có trong sổ/.test(item.text)));
  assert.ok(result.findings.some(item=>/không thấy trên sao kê/.test(item.text)));
  const query=reader.calls.find(call=>call.path==='/api/transactions');
  assert.equal(query.params.accountId,'4');
});

test('audit_account_statement: kiểm tham số',async()=>{
  const reader=fakeReader(),run=input=>actions.auditAccountStatement({reader,today:TODAY,input});
  await assert.rejects(run({account:'VIB',lines:[{date:'2026-13-01',amount:1}]}),/ngày không hợp lệ/);
  await assert.rejects(run({account:'VIB',lines:[{date:'2026-11-01',amount:0}]}),/khác 0/);
  await assert.rejects(run({account:'VIB',lines:[{date:'2026-12-01',amount:5}]}),/tương lai/);
  await assert.rejects(run({account:'ACB',lines:[{date:'2026-11-01',amount:5}]}),/Không có tài khoản/);
});

test('get_goal và get_goal_plan qua executeTool: tóm tắt chi tiết, tên người góp, trạng thái kế hoạch',async()=>{
  const reader=fakeReader();
  const detail=await tools.executeTool('get_goal',{scope:'Cả nhà',goal:'Mua nhà'},{reader,today:TODAY});
  assert.equal(detail.isError,false,detail.content);
  const body=JSON.parse(detail.content.split('\n')[1]);
  assert.equal(body.name,'Mua nhà');
  assert.deepEqual(body.manualEntries,[{date:'2026-10-01',amount:1_000_000,contributor:'Mẹ'}]);
  const plan=await tools.executeTool('get_goal_plan',{scope:'Cả nhà'},{reader,today:TODAY});
  const planBody=JSON.parse(plan.content.split('\n')[1]);
  assert.equal(planBody.rows[0].state,'góp tự động, chưa tới ngày');
  assert.equal(planBody.overCapacity,true);
});

test('audit_account_statement: sao kê kết thúc hôm qua → không gọi khoảng ngày có đầu ≥ cuối (Firefly 6.7 trả 422)',async()=>{
  const reader=fakeReader({after:[{journalId:'105',date:'2026-11-16T09:00:00+07:00',amount:1000,sourceId:'80',destinationId:'4'},{journalId:'106',date:'2026-11-17T09:00:00+07:00',amount:2000,sourceId:'80',destinationId:'4'}]});
  const result=await actions.auditAccountStatement({reader,today:TODAY,input:{account:'VIB',start:'2026-11-12',end:'2026-11-16',tolerance_days:0,lines:[{date:'2026-11-16',amount:5}]}});
  for(const call of reader.calls.filter(item=>item.path==='/api/transactions'))assert.ok(call.params.start<call.params.end,JSON.stringify(call.params));
  // Chỉ khoản ngày 17 nằm sau kỳ: 10.500.000 − 2.000
  assert.equal(result.balance.ledgerAtEnd,10_498_000);
});

test('cố vấn: công cụ của mọi chuyên gia đều tồn tại; mục tiêu và sao kê nằm đúng chuyên gia, có nhãn và hướng dẫn',()=>{
  const advisor=require('../advisor'),names=new Set(tools.TOOLS.map(tool=>tool.name));
  for(const [key,def] of Object.entries(advisor.SPECIALISTS))for(const name of [...def.tools,...(def.prefetch||[])])assert.ok(names.has(name),`${key}: ${name}`);
  const {planning,bookkeeping}=advisor.SPECIALISTS;
  for(const name of ['get_goals','get_goal','get_goal_plan'])assert.ok(planning.tools.includes(name),name);
  for(const name of ['get_goals','propose_goal_entry','audit_account_statement'])assert.ok(bookkeeping.tools.includes(name),name);
  assert.ok(!planning.tools.some(name=>name.startsWith('propose_')),'chỉ chuyên gia ghi chép lập đề xuất');
  assert.match(bookkeeping.when,/mục tiêu/);assert.match(bookkeeping.when,/ngân hàng/);
  assert.match(bookkeeping.skills,/audit_account_statement/);assert.match(bookkeeping.skills,/propose_goal_entry/);
  assert.match(planning.playbook,/get_goal_plan/);
  for(const name of ['get_goal','get_goal_plan','audit_account_statement','propose_goal_entry'])assert.ok(advisor.TOOL_LABELS[name],`nhãn ${name}`);
});
