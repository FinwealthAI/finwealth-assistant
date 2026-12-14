// Chạy: cd WalletUIClone && node --test test/categories-living.test.js
// Rà soát 19/11/2026: hạng mục hợp lệ khi ghi (F1/F2), luật dùng chung category-rules.json (G1/G2, cùng kết quả ở skill Python),
// chi phí sinh hoạt 12 tháng = chi thường xuyên + chi lớn bình quân, gộp hạng mục cha, cảnh báo thành viên nhập thiếu (B1–B3), báo cáo Tự do tài chính cho MCP (E2).
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');
const path=require('path');
const categories=require('../categories');
const health=require('../health');
const budget=require('../budget');
const freedom=require('../freedom');
const config=require('../health-config.json');
const taxonomy=require('../category-taxonomy.json');

const rules=categories.createCategoryRules({taxonomy,rules:categories.loadRules(),config,savedGroups:new Map([['Mua nhà','investment'],['Cafe','living']])});

// Mô tả mẫu theo quyết định của người dùng (mục G1 và phần bổ sung 19/11): diễn giải → [hạng mục cha, hạng mục con].
const SAMPLES=[
  ['Đám cưới bạn Huy',['Lễ nghĩa','Weddings']],
  ['Đi ăn cưới Long',['Lễ nghĩa','Weddings']],
  ['Đám cưới Tuấn',['Lễ nghĩa','Weddings']],  // "cưới Tuấn" không có "đám" trùng "cuối tuần" khi bỏ dấu: luật chung chọn tránh nhầm cuối tuần
  ['Kỉ niệm ngày cưới',['Tình yêu','']],
  ['Kỷ niệm cưới 5 năm',['Tình yêu','']],
  ['Tiêm vắc xin cho bé',['Con cái','']],
  ['Khám bệnh cho bé',['Con cái','']],
  ['Mua iPhone 17 Pro',['Đồ công nghệ','']],
  ['Mua IP17Pro cho Vợ',['Đồ công nghệ','']],
  ['Tai nghe Sony',['Đồ công nghệ','']],
  ['Điện thoại cho ba vợ',['Phụng dưỡng ba mẹ','']],
  ['Đi metro',['Đi lại','']],
  ['Đăng kiểm xe oto',['Đi lại','Sửa chữa, bảo dưỡng xe']],
  ['Nạp tiền điện thoại',['Dịch vụ sinh hoạt','Điện thoại di động']],
  ['Phí quản lý chung cư T10',['Dịch vụ sinh hoạt','']],
  ['Phí quản lí',['Dịch vụ sinh hoạt','']],
  ['Cả nhà ăn dimsum',['Ăn tiệm','']],
  ['Ăn chay cả nhà',['Ăn tiệm','']],
  ['Ăn dimsum cùng gia đình',['Ăn tiệm','']],
  ['Đãi cả nhà ngày giỗ',['Lễ nghĩa','Big Family']],
  ['Bún bò',['Ăn tiệm','']],
  ['Vé concert',['Hưởng thụ','Phim ảnh ca nhạc']],
  ['Pay it forward',['Từ thiện','']],
  ['Mua vé số',['Từ thiện','']],
  ['Cúng dường chùa',['Từ thiện','']],
  ['Nhậu với bạn bè',['Phát triển bản thân','Giao lưu, quan hệ']],
  ['Thanh toán tín dụng VIB',['Trả nợ','']],
  ['Trả thẻ tháng 12',['Trả nợ','']],
  ['Cắt tóc',['Trang phục','Làm đẹp']],
  ['Học phí của bé',['Con cái','Học phí']],
  // Tiền đi đám người khác theo dịp; thờ cúng là việc nhà mình (Nhà cửa).
  ['Viếng đám tang ba bạn Hùng',['Lễ nghĩa','Thăm hỏi']],
  ['Phúng điếu bác Tư',['Lễ nghĩa','Thăm hỏi']],
  ['Đi giỗ nhà chú Ba',['Lễ nghĩa','Thăm hỏi']],
  ['Mừng thôi nôi bé Na',['Lễ nghĩa','Biếu tặng']],
  ['Tân gia nhà Bình',['Lễ nghĩa','Biếu tặng']],
  ['Đám hỏi Cường',['Lễ nghĩa','Weddings']],
  ['Cúng rằm tháng 7',['Nhà cửa','Thờ cúng']],
  ['Đồ cúng giỗ ông nội',['Nhà cửa','Thờ cúng']],
  ['Cúng thôi nôi cho bé',['Con cái','']],
  // Đám cưới của chính hai vợ chồng.
  ['Nhẫn cưới',['Tình yêu','Đám cưới']],
  ['Chuyển in thiệp cưới',['Tình yêu','Đám cưới']],
  ['Nạp tài',['Tình yêu','Đám cưới']],
  ['Trang trí xe hoa',['Tình yêu','Đám cưới']],
  ['Đám cưới Tuyền',['Lễ nghĩa','Weddings']]
];

test('luật dùng chung: mỗi mô tả mẫu ra đúng hạng mục cha › con; "kiểm tra thẻ" không bị hiểu là trả thẻ',()=>{
  for(const [description,[category,subcategory]] of SAMPLES){
    const hit=rules.suggest(description);
    assert.ok(hit,`không khớp luật nào: ${description}`);
    assert.deepEqual([hit.category,hit.subcategory],[category,subcategory],description);
  }
  assert.equal(rules.suggest('Thanh toán tín dụng VIB').notExpense,true);
  assert.equal(rules.suggest('Kiểm tra thẻ'),null);
  assert.notEqual(rules.suggest('Nhà vợ ăn cuối năm')?.subcategory,'Weddings','"cuối năm" không phải đám cưới');
  assert.notEqual(rules.suggest('Ăn uống cuối tuần')?.subcategory,'Weddings');
});

test('hạng mục hợp lệ khi ghi: tên hạng mục con → cha + con, tên cũ → tên đúng, hạng mục đặc biệt giữ nguyên, tên lạ không hợp lệ',()=>{
  assert.deepEqual(rules.resolve('Thờ cúng'),{category:'Nhà cửa',subcategory:'Thờ cúng',changed:'child',valid:true},'thờ cúng là việc nhà mình');
  assert.equal(rules.resolve('Lễ nghĩa','Thờ cúng').valid,false,'Thờ cúng không còn thuộc Lễ nghĩa');
  assert.deepEqual(rules.resolve('Giao lưu, quan hệ'),{category:'Phát triển bản thân',subcategory:'Giao lưu, quan hệ',changed:'child',valid:true});
  assert.equal(rules.resolve('Giao lưu, quan hệ','Học hành').valid,false,'hạng mục con gửi kèm phải trùng');
  assert.deepEqual(rules.resolve('Tư thiện'),{category:'Từ thiện',subcategory:'',changed:'alias',valid:true});
  assert.deepEqual(rules.resolve('Bảo hiểm xe'),{category:'Bảo hiểm',subcategory:'Bảo hiểm xe',changed:'child',valid:true},'Bảo hiểm xe là hạng mục con của Bảo hiểm, không thuộc Đi lại');
  assert.equal(rules.resolve('Mua nhà').valid,true,'hạng mục đã xếp nhóm đặc biệt ở Cài đặt');
  assert.equal(rules.resolve('Cafe').changed,'child','xếp nhóm sinh hoạt không biến tên con thành hạng mục cha');
  for(const name of ['Lãi tiết kiệm','Blaim bảo hiểm','Góp vốn','Tình yêu','Phát triển nhóm','Mất tiền','Đồ công nghệ'])assert.equal(rules.resolve(name).valid,true,name);
  assert.equal(rules.resolve('Hạng mục bịa').valid,false);
  assert.equal(rules.resolve('Lễ nghĩa','Cafe').valid,false);
  assert.equal(rules.isValid('Thờ cúng'),false);
  assert.equal(rules.nearestParent('Le nghia'),'Lễ nghĩa');
  assert.ok(!taxonomy.categories.find(item=>item.name==='Ăn ở nhà').children.some(child=>child.name==='Ăn tối'));
});

// ---- Chi phí sinh hoạt (health.js) ----
const asset={id:'1',name:'VCB',balance:600_000_000,notes:'',typeLabel:'defaultAsset',type:'asset',active:true,includeNetWorth:true};
const spend=(id,date,amount,category,description='x',profileName)=>({id:String(id),journalId:String(id),type:'withdrawal',date:`${date}T10:00:00+07:00`,amount,sourceId:'1',destinationId:'99',category,description,tags:[],...(profileName?{profileName}:{})});
// 12 tháng đã kết thúc trước tháng 11/2026: 2025-11 … 2026-10.
const months=Array.from({length:12},(_,index)=>new Date(Date.UTC(2025,10+index,1)).toISOString().slice(0,7));
function living({members=null,transactions}){
  return health.buildHealth({today:'2026-11-19',config,assets:[asset],liabilities:[],transactions,budgets:null,prices:{},members,
    living:{parentOf:name=>rules.parentOfChild(name)||name,threshold:10_000_000,regular:new Set(['Con cái']),annual:budget.annualMatcher(['lì xì'])}});
}

test('chi phí sinh hoạt: 12 tháng, chi thường xuyên + chi lớn một lần bình quân, hạng mục con gộp về cha',()=>{
  const transactions=[];let id=1;
  for(const month of months){transactions.push(spend(id++,`${month}-05`,3_000_000,'Ăn tiệm'),spend(id++,`${month}-06`,1_000_000,'Thờ cúng'),spend(id++,`${month}-07`,12_000_000,'Con cái'))}
  transactions.push(spend(id++,'2026-10-26',32_000_000,'Đồ công nghệ','Mua iPhone'),spend(id++,'2026-02-17',5_000_000,'Lễ nghĩa','Lì xì mẹ'),spend(id++,'2026-11-02',50_000_000,'Đồ công nghệ','tháng này, không tính'));
  const runway=living({transactions}).runway;
  assert.equal(runway.window,12);assert.equal(runway.divisor,12);
  assert.equal(Math.round(runway.regular),16_000_000,'Con cái 12tr luôn tính tháng dù trên ngưỡng');
  assert.equal(Math.round(runway.big),Math.round(37_000_000/12));
  assert.equal(Math.round(runway.livingCost),Math.round(16_000_000+37_000_000/12));
  assert.deepEqual(runway.bigItems.map(item=>[item.description,item.reason]),[['Mua iPhone','khoản lớn'],['Lì xì mẹ','một lần/năm: lì xì']]);
  const names=runway.categories.map(item=>item.name);
  assert.ok(names.includes('Nhà cửa')&&!names.includes('Thờ cúng'),'Thờ cúng gộp vào hạng mục cha Nhà cửa');
  assert.equal(Math.round(runway.categories.find(item=>item.name==='Nhà cửa').amount),1_000_000);
  assert.equal(Math.round(runway.categories.find(item=>item.name==='Lễ nghĩa').amount),Math.round(5_000_000/12));
  // Diễn biến: điểm cuối tháng 10 dùng cùng cách tính (12 tháng kết thúc ở tháng 10).
  const october=runway.series.find(point=>point.date==='2026-10-31');
  assert.equal(Math.round(october.living),Math.round(runway.livingCost));assert.equal(october.divisor,12);
});

test('chưa đủ 12 tháng dữ liệu thì chia theo số tháng thực có',()=>{
  const transactions=[spend(1,'2026-08-03',9_000_000,'Ăn tiệm'),spend(2,'2026-09-03',9_000_000,'Ăn tiệm'),spend(3,'2026-10-03',9_000_000,'Ăn tiệm')];
  const runway=living({transactions}).runway;
  assert.equal(runway.divisor,3);assert.equal(Math.round(runway.livingCost),9_000_000);
});

test('hồ sơ nhóm: cảnh báo thành viên gần như không có giao dịch chi so với 12 tháng trước đó',()=>{
  const transactions=[];let id=1;
  for(let offset=1;offset<=24;offset++){
    const date=new Date(Date.UTC(2026,10-offset,10)).toISOString().slice(0,10);
    transactions.push(spend(id++,date,20_000_000,'Ăn tiệm','x','Bích'));
    if(offset>12)transactions.push(spend(id++,date,12_000_000,'Ăn ở nhà','x','Giang'));
  }
  transactions.push(spend(id++,'2026-10-12',300_000,'Ăn ở nhà','x','Giang'));
  const warnings=living({transactions,members:['Bích','Giang']}).runway.memberWarnings;
  assert.equal(warnings.length,1);assert.equal(warnings[0].member,'Giang');assert.equal(warnings[0].emptyMonths,11);
  assert.deepEqual(living({transactions,members:null}).runway.memberWarnings,[],'hồ sơ thường không cảnh báo');
});

test('get_financial_freedom: 5 mức, số tháng sống được và kịch bản về hưu đã lưu (cùng hàm goals.js với báo cáo)',()=>{
  const data={asOf:'2026-11-19',
    runway:{livingCost:30_000_000,regular:25_000_000,big:5_000_000,window:12,divisor:12,threshold:10_000_000,bigItems:[],categories:[{name:'Ăn tiệm',amount:10_000_000},{name:'Con cái',amount:20_000_000}],now:{tier1:300_000_000,tier2:600_000_000,tier3:1_200_000_000},memberWarnings:[]},
    runwayPlan:{target:{months:240,tier:'tier3'},costChanges:[],children:[],lifestyle:{classes:{},freedom:[{name:'Du lịch',amount:24_000_000,per:'year'}],absolute:[]},lifestyleDefaults:{wants:['Ăn tiệm']},
      retire:{month:'2030-01',realRate:0.02,goalRoles:[],costRise:[{name:'Bảo hiểm',monthly:2_000_000}],passiveIncome:[],people:[]},pension:{people:[]}}};
  const report=freedom.freedomReport({health:data,goals:{goals:[]},scenarioPeople:[]});
  const cost=key=>report.levels.find(level=>level.key===key).cost;
  assert.equal(cost('security'),20_000_000);assert.equal(cost('vitality'),25_000_000);assert.equal(cost('independence'),30_000_000);assert.equal(cost('freedom'),32_000_000);
  assert.equal(report.levels.find(level=>level.key==='independence').months.tier3,40);
  assert.equal(report.livingCost.regular,25_000_000);assert.equal(report.livingCost.bigOneOff,5_000_000);
  assert.equal(report.retirement.month,'2030-01');assert.equal(report.retirement.result.enough,false);
  assert.match(report.retirement.result.emptyMonth,/^20\d\d-\d\d$/);
  assert.deepEqual(freedom.scenarioQuery(data.runwayPlan,data.asOf),{retire:'2030-01'});
});
