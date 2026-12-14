'use strict';
// Nút Góp tiền làm lại (19/11/2026): "Tiền nằm ở đâu?" — gắn sổ (cả sổ / một phần), chuyển từ ví vào tài khoản gắn, tách quỹ riêng, ghi tay.
// Chỉ kiểm phần logic thuần (goals.js, subaccount.js, invest.js): không gọi Firefly.
const test=require('node:test');
const assert=require('node:assert/strict');
const goals=require('../goals');
const subaccount=require('../subaccount');
const invest=require('../invest');

const BICH='bich',HOUSE='house';
// Case của người dùng: mục tiêu #31 "Bổ sung quỹ khẩn cấp" (nhóm), đã gắn sổ VIB 6 tháng của Bin House; muốn tính thêm sổ VPB_70 (Bích, 70tr).
const accounts=[
  {key:`${HOUSE}:135`,profileId:HOUSE,accountId:'135',name:'VIB 6 tháng',balance:60e6,group:'savings',profileLabel:'Gia đình',active:true,type:'asset'},
  {key:`${BICH}:248`,profileId:BICH,accountId:'248',name:'VPB_70',balance:70e6,group:'savings',profileLabel:'Bích',active:true,type:'asset'},
  {key:`${BICH}:10`,profileId:BICH,accountId:'10',name:'Ví VPB',balance:12e6,group:'cash',profileLabel:'Bích',active:true,type:'asset'},
  {key:`${BICH}:11`,profileId:BICH,accountId:'11',name:'Quỹ ăn chơi',balance:5e6,group:'earmarked',profileLabel:'Bích',active:true,type:'asset'},
  {key:`${BICH}:12`,profileId:BICH,accountId:'12',name:'VIB thẻ',balance:-3e6,group:'card',card:true,profileLabel:'Bích',active:true,type:'asset'},
  {key:`${BICH}:13`,profileId:BICH,accountId:'13',name:'Sổ cũ',balance:0,group:'savings',profileLabel:'Bích',active:false,type:'asset'},
  {key:`${BICH}:14`,profileId:BICH,accountId:'14',name:'Nợ nhà',balance:-50e6,group:'liability',profileLabel:'Bích',active:true,type:'liability'}
];
const goal={id:31,kind:'save',name:'Bổ sung quỹ khẩn cấp',status:'active',links:[{profileId:HOUSE,accountId:'135',mode:'all',amount:0}]};
const accountMap=new Map(accounts.map(item=>[item.key,item]));
const sourcesFor=(target=goal,allocations=new Map(),editorProfileIds=null)=>goals.contributeSources({goal:target,accounts,allocations,editorProfileIds});

test('Tiền nằm ở đâu: tài khoản đã gắn lên đầu, rồi sổ/quỹ, rồi ví; không có nợ, thẻ, tài khoản đã tắt',()=>{
  const rows=sourcesFor();
  assert.deepEqual(rows.map(row=>row.name),['VIB 6 tháng','Quỹ ăn chơi','VPB_70','Ví VPB']);
  assert.equal(rows[0].linked.mode,'all');
  assert.equal(rows.find(row=>row.name==='VPB_70').way,'link');
  assert.equal(rows.find(row=>row.name==='Ví VPB').way,'move');
  assert.equal(rows.find(row=>row.name==='VPB_70').status,'chưa dành cho mục tiêu nào');
});

test('Case người dùng: Góp tiền → chọn VPB_70 → Góp (cả sổ) = 60tr + 70tr = 130tr, không tạo giao dịch',()=>{
  const row=sourcesFor().find(item=>item.name==='VPB_70');
  assert.equal(row.defaultMode,'all');assert.equal(row.canAll,true);
  const links=goals.planLink({links:goal.links,source:row,mode:'all'});
  assert.deepEqual(links.at(-1),{profileId:BICH,accountId:'248',mode:'all',amount:0});
  const preview=goals.contributionPreview({kind:'save',linksBefore:goal.links,linksAfter:links,accounts:accountMap});
  assert.equal(preview.before,60e6);assert.equal(preview.after,130e6);assert.equal(preview.delta,70e6);
});

test('Gắn một phần: chỉ tính phần đã chia, tối đa phần còn trống',()=>{
  const row=sourcesFor().find(item=>item.name==='VPB_70');
  const links=goals.planLink({links:goal.links,source:row,mode:'amount',amount:20e6});
  assert.deepEqual(links.at(-1),{profileId:BICH,accountId:'248',mode:'amount',amount:20e6});
  assert.throws(()=>goals.planLink({links:goal.links,source:row,mode:'amount',amount:71e6}),/chỉ còn trống/);
  assert.throws(()=>goals.planLink({links:goal.links,source:row,mode:'amount',amount:0}),/Nhập số tiền/);
});

test('Sổ đã chia cho mục tiêu khác: mặc định Một phần, gợi ý số còn trống, chặn cả sổ và chặn vượt số dư',()=>{
  const other={goal:{id:7,kind:'save',name:'Mua xe',status:'active'},rows:goals.resolveLinks([{profileId:BICH,accountId:'248',mode:'amount',amount:20e6}],accountMap,'save').rows};
  const allocations=goals.allocationsByAccount([other],31);
  const row=sourcesFor(goal,allocations).find(item=>item.name==='VPB_70');
  assert.equal(row.status,'đã dành 20tr cho “Mua xe”');
  assert.equal(row.defaultMode,'amount');assert.equal(row.canAll,false);assert.equal(row.free,50e6);
  assert.throws(()=>goals.planLink({links:goal.links,source:row,mode:'all'}),/không gắn cả số dư được/);
  assert.throws(()=>goals.planLink({links:goal.links,source:row,mode:'amount',amount:50e6+1000}),/chỉ còn trống/);
  const links=goals.planLink({links:goal.links,source:row,mode:'amount',amount:50e6});
  // Sau khi gắn, hai mục tiêu cộng lại vừa đúng số dư: allocationReport không báo vượt.
  const after=[other,{goal:{...goal},rows:goals.resolveLinks(links,accountMap,'save').rows}];
  assert.deepEqual(goals.allocationReport(after),[]);
  // Mục tiêu đang sửa không tự tính vào phần "đã dành".
  assert.equal(goals.allocationsByAccount(after,31).get(`${BICH}:248`).amount,20e6);
});

test('Gắn lại tài khoản đã gắn một phần: cộng dồn; đã gắn cả sổ thì không gắn thêm',()=>{
  const partial={...goal,links:[...goal.links,{profileId:BICH,accountId:'248',mode:'amount',amount:20e6}]};
  const row=sourcesFor(partial).find(item=>item.name==='VPB_70');
  assert.equal(row.order,0,'đã gắn lên đầu');assert.equal(row.defaultMode,'amount');assert.equal(row.free,50e6);
  const links=goals.planLink({links:partial.links,source:row,mode:'amount',amount:10e6});
  assert.equal(links.length,2);assert.equal(links[1].amount,30e6);
  assert.throws(()=>goals.planLink({links:partial.links,source:row,mode:'amount',amount:51e6}),/chỉ còn trống/);
  // Đổi sang cả sổ khi không mục tiêu khác nào giữ: được.
  assert.equal(goals.planLink({links:partial.links,source:row,mode:'all'})[1].mode,'all');
  const whole=sourcesFor().find(item=>item.name==='VIB 6 tháng');
  assert.equal(whole.canAll,false);
  assert.throws(()=>goals.planLink({links:goal.links,source:whole,mode:'amount',amount:1e6}),/đã gắn cả số dư/);
});

test('Người được chia sẻ chỉ thấy tài khoản của chính họ',()=>{
  const rows=sourcesFor(goal,new Map(),[BICH]);
  assert.ok(rows.every(row=>row.profileId===BICH));
  assert.ok(!rows.some(row=>row.name==='VIB 6 tháng'));
});

test('Chuyển từ ví vào tài khoản gắn: gắn một phần thì cộng số vừa chuyển, gắn cả sổ thì giữ nguyên link',()=>{
  const links=[{profileId:BICH,accountId:'11',mode:'amount',amount:3e6},{profileId:HOUSE,accountId:'135',mode:'all',amount:0}];
  const after=goals.linksAfterMove(links,`${BICH}:11`,2e6);
  assert.equal(after[0].amount,5e6);
  assert.deepEqual(goals.linksAfterMove(links,`${HOUSE}:135`,2e6),links);
  // Bù lại: ví giữ chỗ 15tr nhưng chỉ còn 12tr; chuyển 3tr vào thì lấp đủ, phần chia giữ nguyên 15tr. Chuyển 5tr thì 2tr dư mới cộng thêm.
  const soft=[{profileId:BICH,accountId:'10',mode:'amount',amount:15e6}];
  assert.equal(goals.linksAfterMove(soft,`${BICH}:10`,3e6,12e6)[0].amount,15e6);
  assert.equal(goals.linksAfterMove(soft,`${BICH}:10`,5e6,12e6)[0].amount,17e6);
  assert.equal(goals.linksAfterMove(soft,`${BICH}:10`,5e6,20e6)[0].amount,20e6);
  const preview=goals.contributionPreview({kind:'save',linksBefore:links,linksAfter:after,accounts:accountMap,balances:[{key:`${BICH}:10`,delta:-2e6},{key:`${BICH}:11`,delta:2e6}]});
  assert.equal(preview.delta,2e6);
  // Tài khoản nhận (loại 2a): đã gắn, còn hoạt động, nhóm nhận được tiền (không vàng/ngoại tệ).
  const rows=goals.resolveLinks([...links,{profileId:BICH,accountId:'248',mode:'all'}],new Map([...accountMap,[`${BICH}:99`,{balance:1,group:'gold'}]]),'save').rows;
  assert.deepEqual(goals.contributeReceivers(rows).map(row=>row.name),['Quỹ ăn chơi','VIB 6 tháng','VPB_70']);
});

test('Tách quỹ riêng: quỹ con có dấu cha + quỹ, thuộc nhóm Quỹ có mục đích riêng; danh sách tài khoản và đối chiếu sao kê cộng gộp',()=>{
  const notes=subaccount.withParent('Quỹ riêng cho mục tiêu',10,{fund:true,goal:31});
  assert.deepEqual(subaccount.parse(notes),{parent:'10',fund:true,goal:'31'});
  assert.equal(subaccount.isFund(notes),true);
  assert.equal(invest.accountGroup('Ví VPB · Bổ sung quỹ khẩn cấp','defaultAsset',notes,{}),'earmarked');
  // Tiểu khoản quỹ dự trữ (không có "fund") vẫn là tài khoản thường.
  assert.equal(invest.accountGroup('VIB_quỹ dự trữ','defaultAsset',subaccount.withParent('',10),{}),'cash');
  const list=subaccount.attachFunds([{id:'10',name:'Ví VPB',balance:2e6},{id:'20',name:'Ví VPB · Quỹ khẩn cấp',balance:10e6,subOf:'10',fund:true},{id:'30',name:'Khác',balance:1}]);
  assert.deepEqual(list[0].funds,[{id:'20',name:'Ví VPB · Quỹ khẩn cấp',balance:10e6,active:undefined}]);
  assert.equal(list[0].bankBalance,12e6);
  assert.equal(list[1].fundOfName,'Ví VPB');
  assert.equal(list[2].funds,undefined);
  // Không gộp dòng: quỹ vẫn là tài khoản riêng (để chi/rút thẳng từ quỹ, để gắn với mục tiêu).
  assert.equal(list.length,3);
  // Ở nhóm (mỗi dòng có profileId): chỉ ghép cha + quỹ cùng hồ sơ.
  const group=subaccount.attachFunds([{id:'10',profileId:'a',name:'Ví',balance:1},{id:'20',profileId:'b',name:'Quỹ',balance:2,subOf:'10',fund:true}]);
  assert.equal(group[0].funds,undefined);
});

test('Giữ chỗ mềm: cảnh báo khi khoản chi làm ví xuống dưới phần đang giữ (chỉ cảnh báo)',()=>{
  const items=[{goal:{id:31,kind:'save',name:'Quỹ khẩn cấp',status:'active'},links:[{profileId:BICH,accountId:'10',mode:'amount',amount:10e6},{profileId:HOUSE,accountId:'135',mode:'all'}]},
    {goal:{id:7,kind:'save',name:'Mua xe',status:'done'},links:[{profileId:BICH,accountId:'10',mode:'amount',amount:5e6}]}];
  const reserved=goals.reservedByAccount(items).get(`${BICH}:10`);
  assert.equal(reserved.amount,10e6,'mục tiêu đã hoàn thành và link cả sổ không giữ chỗ');
  // Mục tiêu tạm dừng vẫn giữ phần đã dành (chỉ ngừng góp).
  assert.equal(goals.reservedByAccount([...items,{goal:{id:8,kind:'save',name:'Du lịch',status:'paused'},links:[{profileId:BICH,accountId:'10',mode:'amount',amount:3e6}]}]).get(`${BICH}:10`).amount,13e6);
  assert.equal(goals.spendWarning({accountName:'Ví VPB',balance:12e6,amount:2e6,reserved}),null);
  const warning=goals.spendWarning({accountName:'Ví VPB',balance:12e6,amount:8e6,reserved});
  assert.equal(warning.short,6e6);
  assert.match(warning.text,/Ví VPB xuống 4tr, dưới 10tr đang giữ cho Quỹ khẩn cấp/);
  // Số dư đã thiếu: dòng resolveLinks có short=true để trang mục tiêu hiện Bù lại / Giảm giữ chỗ.
  const row=goals.resolveLinks([{profileId:BICH,accountId:'10',mode:'amount',amount:16e6}],accountMap,'save').rows[0];
  assert.equal(row.short,true);assert.equal(row.counted,12e6);
});

test('Ghi tay tách riêng trên thanh tiến độ: view.split = tài khoản gắn + ghi tay',()=>{
  const view=goals.evaluate({kind:'save',target:300e6,startValue:60e6,startDate:'2026-01-01',targetDate:'2027-01-01',status:'active',links:goal.links},{entries:[{date:'2026-02-01',amount:5e6},{date:'2026-03-01',amount:-1e6}],linked:60e6},'2026-11-19');
  assert.deepEqual(view.split,{linked:60e6,manual:4e6});
  assert.equal(view.current,64e6);
  assert.equal(goals.evaluate({kind:'debt',target:0,startValue:10,startDate:'2026-01-01',status:'active',links:[]},{debt:5},'2026-11-19').split,null);
});

test('Tiền góp tháng: khoản chuyển vào tài khoản gắn một phần (qua Góp tiền) được đếm; gắn thêm sổ có sẵn thì không',()=>{
  const rows=goals.monthlyInflows({links:[],transactionsByAccount:new Map(),today:'2026-11-19',months:3,extra:[{date:'2026-11-02',amount:10e6},{date:'2026-09-30',amount:9e6},{date:'2026-10-05',amount:4e6}]});
  assert.deepEqual(rows.map(row=>[row.month,row.amount,row.count]),[['2026-09',9e6,1],['2026-10',4e6,1],['2026-11',10e6,1]]);
});

test('Tài khoản đã dành hết cho mục tiêu khác (vd. đất gắn cả số dư với Mua nhà): xếp cuối, đánh dấu exhausted, không gắn được',()=>{
  const land={key:`${HOUSE}:500`,profileId:HOUSE,accountId:'500',name:'Đất Long An',balance:1650e6,group:'realEstate',profileLabel:'Gia đình',active:true,type:'asset'};
  const home={goal:{id:15,kind:'save',name:'Mua nhà',status:'active'},rows:goals.resolveLinks([{profileId:HOUSE,accountId:'500',mode:'all'},{profileId:BICH,accountId:'10',mode:'all'}],new Map([[land.key,land],...accountMap]),'save').rows};
  const rows=goals.contributeSources({goal,accounts:[...accounts,land],allocations:goals.allocationsByAccount([home],31)});
  const row=rows.find(item=>item.name==='Đất Long An'),wallet=rows.find(item=>item.name==='Ví VPB');
  assert.equal(row.exhausted,true);assert.equal(row.free,0);assert.equal(row.status,'đã dành cả số dư 1,65 tỷ cho “Mua nhà”');
  assert.equal(wallet.exhausted,true,'ví gắn cả số dư với mục tiêu khác cũng hết chỗ');
  assert.deepEqual(rows.slice(-2).map(item=>item.name).sort(),['Ví VPB','Đất Long An'].sort(),'xếp cuối danh sách');
  assert.throws(()=>goals.planLink({links:goal.links,source:row,mode:'all'}),/không gắn cả số dư được/);
  assert.throws(()=>goals.planLink({links:goal.links,source:row,mode:'amount',amount:1e6}),/chỉ còn trống/);
  assert.equal(rows.find(item=>item.name==='VPB_70').exhausted,false);
});

