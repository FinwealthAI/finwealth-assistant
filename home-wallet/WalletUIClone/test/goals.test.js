// Chạy: cd WalletUIClone && node --test test/goals.test.js
// Mục tiêu tài chính: toán góp/dự kiến, tiến độ so với đường kế hoạch, tài khoản gắn, tổng hợp, kiểm tra dữ liệu nhập.
const test=require('node:test');
const assert=require('node:assert/strict');
const goals=require('../goals');

const TODAY='2026-11-13';
const save=(extra={})=>({kind:'save',name:'Mua xe',target:120_000_000,startValue:0,startDate:'2026-05-13',targetDate:'2027-05-13',monthlyPlan:null,annualRate:null,status:'active',links:[],...extra});
const near=(actual,expected,tolerance=0.01)=>assert.ok(Math.abs(actual-expected)<=tolerance,`${actual} gần ${expected}`);

test('ngày: addMonths kẹp cuối tháng, isDay chặt chẽ',()=>{
  assert.equal(goals.addMonths('2026-01-31',1),'2026-02-28');
  assert.equal(goals.addMonths('2026-11-13',3),'2027-02-13');
  assert.equal(goals.addMonths('2026-12-15',1),'2027-01-15');
  assert.equal(goals.isDay('2026-02-30'),false);
  assert.equal(goals.isDay('2026-2-3'),false);
  assert.equal(goals.dayDiff('2026-11-13','2026-12-13'),30);
});

test('requiredMonthly / monthsToReach: không lãi, có lãi, đã đủ',()=>{
  assert.equal(goals.requiredMonthly(0,12_000_000,12),1_000_000);
  assert.equal(goals.requiredMonthly(6_000_000,12_000_000,6),1_000_000);
  assert.equal(goals.requiredMonthly(12_000_000,12_000_000,6),0);
  // còn 0,2 tháng vẫn tính tròn 1 tháng: cần góp đủ phần còn thiếu
  assert.equal(goals.requiredMonthly(0,5_000_000,0.2),5_000_000);
  // có lãi 12%/năm thì góp ít hơn không lãi
  assert.ok(goals.requiredMonthly(0,12_000_000,12,12)<1_000_000);
  // lãi đủ tự lớn: không cần góp thêm
  assert.equal(goals.requiredMonthly(100_000_000,101_000_000,12,12),0);
  assert.equal(goals.monthsToReach(0,12_000_000,1_000_000),12);
  assert.equal(goals.monthsToReach(0,12_000_000,0),Infinity);
  assert.equal(goals.monthsToReach(20,10,0),0);
  // đúng đối ngẫu: số tiền cần góp mỗi tháng thì đúng n tháng sẽ tới
  const pay=goals.requiredMonthly(5_000_000,60_000_000,24,6);
  near(goals.monthsToReach(5_000_000,60_000_000,pay,6),24,0.001);
  // có sẵn tiền, lãi, không góp: vẫn tới được nhờ lãi
  assert.ok(Number.isFinite(goals.monthsToReach(10_000_000,20_000_000,0,10)));
});

test('evaluate save: tiến độ, còn thiếu, cần góp mỗi tháng, mốc',()=>{
  const view=goals.evaluate(save(),{entries:[{date:'2026-06-01',amount:40_000_000}],linked:20_000_000},TODAY);
  assert.equal(view.current,60_000_000);
  assert.equal(view.remaining,60_000_000);
  assert.equal(view.percent,50);
  assert.deepEqual(view.milestones.reached,[25,50]);
  assert.equal(view.milestones.next,75);
  assert.equal(view.daysLeft,181);
  // còn ~5,95 tháng → làm tròn lên 6 tháng: 10 triệu/tháng
  assert.equal(view.requiredMonthly,10_000_000);
});

test('evaluate: tình trạng theo số tháng nhanh/chậm so với đường kế hoạch',()=>{
  // đường kế hoạch: 120 triệu trong 12 tháng = 10 triệu/tháng; qua 6 tháng lẽ ra có ~60 triệu
  const status=amount=>goals.evaluate(save({monthlyPlan:10_000_000}),{entries:[{date:'2026-06-01',amount}]},TODAY).status;
  assert.equal(status(80_000_000),'ahead');
  assert.equal(status(60_000_000),'on_track');
  assert.equal(status(52_000_000),'on_track');
  assert.equal(status(40_000_000),'behind');
  const view=goals.evaluate(save({monthlyPlan:10_000_000}),{entries:[{date:'2026-06-01',amount:80_000_000}]},TODAY);
  assert.ok(view.lead>1&&view.gap>0);
  // Không góp đều: không có đường kế hoạch để so vượt/chậm; tình trạng là số đang có (tự tăng theo lãi kỳ vọng) có đủ khi tới hạn không
  const waiting=goals.evaluate(save(),{entries:[{date:'2026-06-01',amount:80_000_000}]},TODAY);
  assert.equal(waiting.status,'short');assert.equal(waiting.lead,null);assert.equal(waiting.gap,null);assert.equal(waiting.ideal,null);
  assert.equal(goals.evaluate(save({annualRate:30,targetDate:'2028-11-13'}),{entries:[{date:'2026-06-01',amount:80_000_000}]},TODAY).status,'covered');
});

test('evaluate: đạt, hoàn thành, tạm dừng, quá hạn, không đặt hạn',()=>{
  assert.equal(goals.evaluate(save(),{entries:[{date:'2026-06-01',amount:120_000_000}]},TODAY).status,'achieved');
  assert.equal(goals.evaluate(save({status:'done'}),{entries:[{date:'2026-06-01',amount:120_000_000}]},TODAY).status,'done');
  assert.equal(goals.evaluate(save({status:'paused'}),{entries:[]},TODAY).status,'paused');
  assert.equal(goals.evaluate(save({status:'archived'}),{entries:[]},TODAY).status,'archived');
  const late=goals.evaluate(save({targetDate:'2026-11-01'}),{entries:[]},TODAY);
  assert.equal(late.status,'overdue');
  assert.equal(late.requiredMonthly,null);
  assert.equal(goals.evaluate(save({targetDate:null}),{entries:[]},TODAY).status,'open');
  // hạn đúng hôm nay vẫn chưa quá hạn
  assert.notEqual(goals.evaluate(save({targetDate:TODAY}),{entries:[]},TODAY).status,'overdue');
});

test('evaluate: dự kiến đạt theo kế hoạch góp, lệch hạn bao nhiêu ngày',()=>{
  const view=goals.evaluate(save({monthlyPlan:5_000_000}),{entries:[{date:'2026-06-01',amount:60_000_000}]},TODAY);
  // còn 60 triệu, góp 5 triệu/tháng = 12 tháng, muộn hơn hạn (còn 6 tháng) khoảng 6 tháng
  assert.equal(view.projected.basis,'plan');
  near(view.projected.months,12,0.001);
  assert.ok(view.projected.lateDays>150&&view.projected.lateDays<200);
  assert.equal(view.projected.onTime,false);
  assert.equal(view.planGap,5_000_000);
  const enough=goals.evaluate(save({monthlyPlan:10_000_000}),{entries:[{date:'2026-06-01',amount:60_000_000}]},TODAY);
  assert.equal(enough.projected.onTime,true);
  assert.ok(enough.planGap<=0);
});

test('đà thực tế: tính từ khoản góp trong 90 ngày, cần đủ 14 ngày dữ liệu',()=>{
  const entries=[{date:'2026-08-15',amount:10_000_000},{date:'2026-09-15',amount:10_000_000},{date:'2026-10-15',amount:10_000_000}];
  const view=goals.evaluate(save({startDate:'2026-08-01'}),{entries},TODAY);
  assert.ok(view.pace>0);
  assert.equal(view.projected.basis,'pace');
  // mục tiêu mới tạo hôm nay chưa có đà
  const fresh=goals.evaluate(save({startDate:TODAY}),{entries:[{date:TODAY,amount:5_000_000}]},TODAY);
  assert.equal(fresh.pace,null);
  assert.equal(fresh.projected,null);
});

test('mục tiêu có tài khoản gắn dùng ảnh chụp theo ngày để dựng lịch sử và đà',()=>{
  const goal=save({startDate:'2026-08-01',startValue:10_000_000,monthlyPlan:5_000_000,links:[{profileId:'p',accountId:'1',mode:'all',amount:0}]});
  const view=goals.evaluate(goal,{entries:[],linked:40_000_000,snapshots:[{day:'2026-08-01',amount:10_000_000},{day:'2026-10-01',amount:30_000_000}]},TODAY);
  assert.deepEqual(view.series.map(point=>point.day),['2026-08-01','2026-10-01',TODAY]);
  assert.equal(view.series.at(-1).value,40_000_000);
  assert.ok(view.pace>0);
  assert.equal(view.ideal.length,2);
});

test('evaluate debt: tiến độ là phần nợ đã trả, nợ về mức mục tiêu thì đạt',()=>{
  const goal={kind:'debt',name:'Trả nợ vay',target:0,startValue:200_000_000,startDate:'2026-05-13',targetDate:'2027-05-13',monthlyPlan:null,annualRate:null,status:'active',links:[]};
  const view=goals.evaluate(goal,{debt:150_000_000},TODAY);
  assert.equal(view.current,50_000_000);
  assert.equal(view.goalAmount,200_000_000);
  assert.equal(view.remaining,150_000_000);
  assert.equal(view.percent,25);
  assert.equal(view.debt,150_000_000);
  assert.equal(goals.evaluate(goal,{debt:0},TODAY).status,'achieved');
  // nợ tăng lên: tiến độ âm, hiển thị 0%
  const worse=goals.evaluate(goal,{debt:230_000_000},TODAY);
  assert.equal(worse.percent,0);
  assert.ok(worse.percentRaw<0);
});

test('evaluate networth: lấy tài sản ròng hiện tại, lãi kỳ vọng làm giảm số cần góp',()=>{
  const goal={kind:'networth',name:'Tài sản ròng 5 tỷ',target:5_000_000_000,startValue:2_000_000_000,startDate:'2026-05-13',targetDate:'2030-11-13',monthlyPlan:null,annualRate:8,status:'active',links:[]};
  const withRate=goals.evaluate(goal,{netWorth:2_600_000_000},TODAY),noRate=goals.evaluate({...goal,annualRate:null},{netWorth:2_600_000_000},TODAY);
  assert.equal(withRate.current,2_600_000_000);
  assert.ok(withRate.requiredMonthly<noRate.requiredMonthly);
});

test('resolveLinks: all / amount, thiếu tài khoản, nợ lấy số dư âm',()=>{
  const accounts=new Map([['p:1',{id:'1',name:'VIB',balance:50_000_000,active:true,profileLabel:'Bích'}],['p:2',{id:'2',name:'Vay xe',balance:-80_000_000,active:true}]]);
  const links=[{profileId:'p',accountId:'1',mode:'amount',amount:20_000_000},{profileId:'p',accountId:'9',mode:'all',amount:0}];
  const result=goals.resolveLinks(links,accounts,'save');
  assert.equal(result.total,20_000_000);
  assert.equal(result.rows[1].missing,true);
  // chia nhiều hơn số dư: chỉ tính phần có thật, báo thiếu
  const short=goals.resolveLinks([{profileId:'p',accountId:'1',mode:'amount',amount:70_000_000}],accounts,'save');
  assert.equal(short.total,50_000_000);
  assert.equal(short.rows[0].short,true);
  const debt=goals.resolveLinks([{profileId:'p',accountId:'2',mode:'all',amount:0}],accounts,'debt');
  assert.equal(debt.total,80_000_000);
});

test('allocationReport: tài khoản chia vượt số dư giữa nhiều mục tiêu',()=>{
  const accounts=new Map([['p:1',{id:'1',name:'VIB',balance:50_000_000,active:true}]]);
  const link=(mode,amount)=>[{profileId:'p',accountId:'1',mode,amount}];
  const item=(id,name,mode,amount,status='active')=>({goal:{id,name,kind:'save',status},rows:goals.resolveLinks(link(mode,amount),accounts,'save').rows});
  assert.equal(goals.allocationReport([item(1,'A','amount',30_000_000),item(2,'B','amount',20_000_000)]).length,0);
  const over=goals.allocationReport([item(1,'A','amount',30_000_000),item(2,'B','amount',30_000_000)]);
  assert.equal(over.length,1);
  assert.equal(over[0].over,10_000_000);
  // hai mục tiêu cùng lấy toàn bộ số dư là tính trùng
  assert.equal(goals.allocationReport([item(1,'A','all',0),item(2,'B','all',0)]).length,1);
  // mục tiêu tạm dừng vẫn giữ tiền (tính); đã hoàn thành / lưu trữ thì không
  assert.equal(goals.allocationReport([item(1,'A','all',0),item(2,'B','all',0,'paused')]).length,1);
  assert.equal(goals.allocationReport([item(1,'A','all',0),item(2,'B','all',0,'done')]).length,0);
  const free=goals.allocatedByAccount([item(1,'A','amount',30_000_000),item(2,'B','amount',10_000_000)],2);
  assert.equal(free.get('p:1'),30_000_000);
});

test('summarize: tổng cần góp mỗi tháng so với khả năng tiết kiệm',()=>{
  const rowOf=(goal,entries)=>({goal,view:goals.evaluate(goal,{entries},TODAY)});
  const rows=[
    rowOf(save({name:'A',monthlyPlan:5_000_000}),[{date:'2026-06-01',amount:60_000_000}]),
    rowOf(save({name:'B',target:60_000_000,targetDate:'2027-05-13',monthlyPlan:1_000_000}),[]),
    rowOf(save({name:'C',status:'done',monthlyPlan:1_000_000}),[{date:'2026-06-01',amount:120_000_000}]),
    // góp khi có phát sinh: không cộng vào cần góp mỗi tháng, chỉ đếm
    rowOf(save({name:'D',target:900_000_000}),[])
  ];
  const summary=goals.summarize(rows,15_000_000);
  assert.equal(summary.following,3);
  assert.equal(summary.done,1);
  assert.equal(summary.requiredCount,2);assert.equal(summary.adhocCount,1);
  assert.equal(summary.requiredMonthly,rows[0].view.requiredMonthly+rows[1].view.requiredMonthly);
  assert.equal(summary.capacityGap,15_000_000-summary.requiredMonthly);
  assert.equal(goals.summarize(rows,null).capacityGap,null);
});

test('savingCapacity: trung bình thu trừ chi của các tháng đã kết thúc',()=>{
  const flow={window:3,rows:[
    {month:'2026-08',income:30,expense:20,exemptExpense:0},{month:'2026-09',income:30,expense:25,exemptExpense:5},
    {month:'2026-10',income:30,expense:30,exemptExpense:0},{month:'2026-11',income:99,expense:0,exemptExpense:0}]};
  assert.equal(goals.savingCapacity(flow,'2026-11'),(10+10+0)/3);
  assert.equal(goals.savingCapacity({rows:[]},'2026-11'),null);
});

test('clean: kiểm tra dữ liệu nhập và giá trị mặc định',()=>{
  const ok=goals.clean({name:'  Du lịch   Nhật ',target:'60000000',targetDate:'2027-03-01',monthlyPlan:'3000000',annualRate:'5.5',icon:'plane',color:'orange'},{today:TODAY});
  assert.equal(ok.name,'Du lịch Nhật');
  assert.equal(ok.target,60_000_000);
  assert.equal(ok.startDate,TODAY);
  assert.equal(ok.annualRate,5.5);
  assert.equal(ok.status,'active');
  assert.deepEqual(ok.links,[]);
  const bare=goals.clean({name:'X',target:1000,icon:'khong-co',color:'khong-co'},{today:TODAY});
  assert.equal(bare.icon,'target');
  assert.equal(bare.color,'blue');
  assert.equal(bare.targetDate,null);
  assert.equal(bare.monthlyPlan,null);
  const fails=input=>assert.throws(()=>goals.clean({name:'X',target:1000,...input},{today:TODAY}),error=>error.status===400);
  fails({name:' '});
  fails({target:0});
  fails({target:'abc'});
  fails({targetDate:'2026-11-13'});
  fails({targetDate:'2026-13-45'});
  fails({targetDate:'2090-01-01'});
  fails({annualRate:50});
  fails({monthlyPlan:-1});
  fails({priority:5});
  fails({kind:'khac'});
  fails({links:[{profileId:'p',accountId:'abc'}]});
  fails({links:[{profileId:'p',accountId:'1',mode:'amount',amount:0}]});
  // nợ cho phép mức cần đạt = 0; loại networth bỏ tài khoản gắn; nợ bỏ lãi
  const debt=goals.clean({kind:'debt',name:'Trả nợ',target:0,annualRate:9,links:[{profileId:'p',accountId:'2',mode:'amount',amount:5}]},{today:TODAY});
  assert.equal(debt.target,0);
  assert.equal(debt.annualRate,null);
  assert.equal(debt.links[0].mode,'all');
  assert.deepEqual(goals.clean({kind:'networth',name:'NW',target:1,links:[{profileId:'p',accountId:'1'}]},{today:TODAY}).links,[]);
  // trùng tài khoản chỉ giữ một
  assert.equal(goals.clean({name:'X',target:1000,links:[{profileId:'p',accountId:'1'},{profileId:'p',accountId:'1'}]},{today:TODAY}).links.length,1);
});

test('clean khi sửa: giữ trường cũ, không đổi loại, giá trị bắt đầu phải nhỏ hơn mục tiêu',()=>{
  const existing={...save(),id:1,priority:2,icon:'car',color:'teal',note:''};
  const edited=goals.clean({name:'Mua xe mới',monthlyPlan:2_000_000},{existing,today:TODAY});
  assert.equal(edited.kind,'save');
  assert.equal(edited.target,120_000_000);
  assert.equal(edited.startDate,'2026-05-13');
  assert.equal(edited.monthlyPlan,2_000_000);
  assert.equal(edited.icon,'car');
  assert.throws(()=>goals.clean({kind:'debt'},{existing,today:TODAY}),error=>error.status===400);
  assert.throws(()=>goals.clean({target:50},{existing:{...existing,startValue:100},today:TODAY}),error=>error.status===400);
  assert.equal(goals.clean({status:'paused'},{existing,today:TODAY}).status,'paused');
  assert.throws(()=>goals.clean({status:'xyz'},{existing,today:TODAY}),error=>error.status===400);
});

test('cleanEntry: không ngày tương lai, không rút quá số đã góp',()=>{
  assert.deepEqual(goals.cleanEntry({amount:'5000000',date:'2026-11-01',note:' lì xì '},{today:TODAY,manualTotal:0}),{date:'2026-11-01',amount:5_000_000,note:'lì xì',contributor:''});
  assert.equal(goals.cleanEntry({amount:1000},{today:TODAY,manualTotal:0}).date,TODAY);
  assert.equal(goals.cleanEntry({amount:-2000,date:'2026-11-02'},{today:TODAY,manualTotal:5000}).amount,-2000);
  for(const input of [{amount:0},{amount:'x'},{amount:100,date:'2026-12-01'},{amount:100,date:'abc'}])assert.throws(()=>goals.cleanEntry(input,{today:TODAY,manualTotal:0}),error=>error.status===400);
  assert.throws(()=>goals.cleanEntry({amount:-6000},{today:TODAY,manualTotal:5000}),error=>error.status===400);
});

test('sortRows: đang theo đuổi trước, ưu tiên cao, hạn gần',()=>{
  const row=(name,status,priority,targetDate)=>({goal:{name,status,priority,targetDate}});
  const order=goals.sortRows([row('d','done',1,'2026-12-01'),row('b','active',2,'2027-01-01'),row('a','active',1,'2028-01-01'),row('c','active',2,'2026-12-01'),row('p','paused',1,null)]).map(item=>item.goal.name);
  assert.deepEqual(order,['a','c','b','p','d']);
});

test('Sắp tới: hạn mục tiêu đang theo đuổi, chưa đạt, trong cửa sổ; không có số tiền nên không cộng vào tổng',()=>{
  const upcoming=require('../upcoming');
  const goal=(id,extra={})=>({id,name:`Mục tiêu ${id}`,status:'active',achieved:false,targetDate:'2026-12-01',percent:40,remaining:60_000_000,requiredMonthly:20_000_000,...extra});
  const result=upcoming.build({today:TODAY,days:30,goals:[goal(1,{who:'Bích',regular:true}),goal(2,{targetDate:'2027-03-01'}),goal(3,{status:'paused'}),goal(4,{achieved:true}),goal(5,{targetDate:'2026-11-01'}),goal(6,{targetDate:null})]});
  assert.deepEqual(result.items.map(item=>item.key),['goal:1:2026-12-01']);
  const item=result.items[0];
  assert.equal(item.kind,'goal');
  assert.equal(item.direction,'info');
  assert.equal(item.amount,null);
  assert.equal(item.who,'Bích');
  assert.deepEqual(item.target,{page:'goals',id:1});
  assert.match(item.detail,/đã đạt 40%.*còn thiếu 60\.000\.000 đ.*cần góp 20\.000\.000 đ\/tháng/);
  // mục tiêu không góp đều (chờ tài sản tăng giá): không ghi "cần góp mỗi tháng", chỉ "còn thiếu"
  const waiting=upcoming.build({today:TODAY,days:30,goals:[goal(7,{regular:false})]}).items[0];
  assert.match(waiting.detail,/còn thiếu 60\.000\.000 đ/);assert.doesNotMatch(waiting.detail,/cần góp/);
  assert.equal(result.summary.out,0);
  assert.equal(upcoming.build({today:TODAY,days:30}).items.length,0);
});

test('runway: số tháng sống được, nhập số lẻ, chọn nhóm tài sản, bỏ lãi và tài khoản gắn',()=>{
  const ok=goals.clean({kind:'runway',name:'Quỹ 6 tháng',target:'6.25',startValue:'2.456',tier:'tier2',annualRate:8,links:[{profileId:'p',accountId:'1'}],monthlyPlan:'20000000'},{today:TODAY});
  assert.equal(ok.target,6.3);
  assert.equal(ok.startValue,2.46);
  assert.equal(ok.tier,'tier2');
  assert.equal(ok.annualRate,null);
  assert.deepEqual(ok.links,[]);
  assert.equal(ok.monthlyPlan,20_000_000);
  assert.equal(goals.clean({kind:'runway',name:'X',target:6},{today:TODAY}).tier,'tier1');
  // loại khác không mang nhóm tài sản
  assert.equal(goals.clean({name:'X',target:1000},{today:TODAY}).tier,null);
  const fails=input=>assert.throws(()=>goals.clean({kind:'runway',name:'X',target:6,...input},{today:TODAY}),error=>error.status===400);
  fails({target:0});
  fails({target:700});
  fails({target:'abc'});
  fails({tier:'tier9'});
  assert.ok(goals.TIERS.tier1&&goals.TIERS.tier2&&goals.TIERS.tier3);
});

test('evaluate runway: tiến độ theo tháng, số tiền cần góp đổi qua chi phí sinh hoạt',()=>{
  const goal={kind:'runway',name:'Quỹ 6 tháng',target:6,startValue:2,tier:'tier1',startDate:'2026-05-13',targetDate:'2027-05-13',monthlyPlan:25_000_000,annualRate:null,status:'active',links:[]};
  const view=goals.evaluate(goal,{runwayMonths:4,livingCost:50_000_000,snapshots:[]},TODAY);
  assert.equal(view.unit,'months');
  assert.equal(view.livingCost,50_000_000);
  assert.equal(view.current,4);
  assert.equal(view.goalAmount,6);
  assert.equal(view.remaining,2);
  assert.equal(Math.round(view.percent*10)/10,66.7);
  // còn ~5,95 tháng → 6 tháng: cần thêm 2/6 = 1/3 tháng sống mỗi tháng = 16,67 triệu
  near(view.requiredUnits,2/6,1e-9);
  assert.equal(view.requiredMonthly,16_667_000);
  assert.equal(view.status,'on_track');
  // góp 25 triệu/tháng = 0,5 tháng sống mỗi tháng → 4 tháng nữa là đủ
  assert.equal(view.projected.basis,'plan');
  near(view.projected.months,4,1e-9);
  assert.equal(view.projected.monthlyMoney,25_000_000);
  assert.equal(view.projected.onTime,true);
  assert.equal(view.planGap,16_667_000-25_000_000);
  // không có chi phí sinh hoạt thì không đổi ra tiền được
  const noLiving=goals.evaluate(goal,{runwayMonths:4,snapshots:[]},TODAY);
  assert.equal(noLiving.requiredMonthly,null);
  assert.equal(noLiving.plan,null);
  assert.equal(noLiving.paceMoney,null);
  assert.equal(noLiving.projected.basis,'pace');
  assert.equal(noLiving.projected.monthlyMoney,null);
  assert.equal(goals.evaluate(goal,{runwayMonths:6.2,livingCost:50_000_000},TODAY).status,'achieved');
  // tổng cần góp mỗi tháng cộng cả mục tiêu số tháng (đã đổi ra tiền)
  const summary=goals.summarize([{goal,view}]);
  assert.equal(summary.requiredMonthly,16_667_000);
  assert.equal(summary.saveTarget,0);
});

test('đại lượng có thể âm (số tháng sống được, tài sản ròng, nợ): tính từ đúng giá trị âm; mục tiêu tiết kiệm coi số dư âm là 0',()=>{
  // từ −0,5 tháng lên 6 tháng trong 6 tháng: cần 6,5/6 mỗi tháng, không phải 6/6
  near(goals.requiredMonthly(-0.5,6,6,0,true),6.5/6,1e-9);
  near(goals.requiredMonthly(-0.5,6,6,0,false),1,1e-9);
  near(goals.monthsToReach(-0.5,6,1,0,true),6.5,1e-9);
  near(goals.monthsToReach(-0.5,6,1,0,false),6,1e-9);
  const goal={kind:'runway',name:'6 tháng',target:6,startValue:-0.5,tier:'tier1',startDate:'2026-05-13',targetDate:'2027-05-13',monthlyPlan:null,annualRate:null,status:'active',links:[]};
  const view=goals.evaluate(goal,{runwayMonths:-0.5,livingCost:50_000_000},TODAY);
  near(view.requiredUnits,6.5/6,1e-9);
  assert.equal(view.percent,0);
  assert.ok(view.percentRaw<0);
  assert.equal(view.requiredMonthly,goals.roundUp(6.5/6*50_000_000));
  // chi phí sinh hoạt làm tròn khi đổi ra tiền
  const planned=goals.evaluate({...goal,monthlyPlan:30_000_001},{runwayMonths:1,livingCost:48_852_682.27},TODAY);
  assert.equal(Number.isInteger(planned.projected.monthlyMoney),true);
});

test('clean khi sửa: giữ nguyên giá trị bắt đầu âm của tài sản ròng và số tháng sống được',()=>{
  const net={kind:'networth',name:'NW',target:1_000_000_000,startValue:-50_000_000,startDate:'2026-05-13',targetDate:'2030-01-01',status:'active',links:[]};
  assert.equal(goals.clean({name:'NW mới'},{existing:net,today:TODAY}).startValue,-50_000_000);
  const run={kind:'runway',name:'R',target:6,startValue:-0.48,tier:'tier1',startDate:'2026-05-13',targetDate:'2027-05-13',status:'active',links:[]};
  assert.equal(goals.clean({name:'R mới'},{existing:run,today:TODAY}).startValue,-0.48);
  // tiết kiệm và nợ vẫn không cho âm
  assert.throws(()=>goals.clean({startValue:-5},{existing:{...net,kind:'save'},today:TODAY}),error=>error.status===400);
});

test('lend: mục tiêu chuẩn bị tiền cho vay tính như tiết kiệm (khoản góp + tài khoản gắn), có chung báo cáo phân bổ và tổng hợp',()=>{
  assert.equal(goals.isSaving('save'),true);
  assert.equal(goals.isSaving('lend'),true);
  assert.equal(goals.isSaving('debt'),false);
  assert.ok(goals.KINDS.lend.label.includes('vay'));
  const ok=goals.clean({kind:'lend',name:'Cho em mượn',target:'30000000',targetDate:'2027-01-01',links:[{profileId:'p',accountId:'1',mode:'all'}]},{today:TODAY});
  assert.equal(ok.kind,'lend');
  assert.equal(ok.icon,'handshake');
  assert.equal(ok.color,'teal');
  assert.equal(ok.links.length,1);
  const goal={...save({kind:'lend',name:'Cho em mượn',target:30_000_000,startDate:'2026-10-13',targetDate:'2027-01-13'})};
  const view=goals.evaluate(goal,{entries:[{date:'2026-11-01',amount:12_000_000}],linked:3_000_000},TODAY);
  assert.equal(view.current,15_000_000);
  assert.equal(view.percent,50);
  assert.equal(view.unit,'money');
  // lịch sử dựng từ khoản góp khi không gắn tài khoản, như tiết kiệm
  assert.deepEqual(view.series.map(point=>point.day),['2026-10-13','2026-11-01',TODAY]);
  // dùng chung tài khoản với mục tiêu tiết kiệm: chia vượt số dư thì báo
  const accounts=new Map([['p:1',{id:'1',name:'VIB',balance:50_000_000,active:true}]]);
  const item=(id,kind,amount)=>({goal:{id,name:`G${id}`,kind,status:'active'},rows:goals.resolveLinks([{profileId:'p',accountId:'1',mode:'amount',amount}],accounts,kind).rows});
  assert.equal(goals.allocationReport([item(1,'save',30_000_000),item(2,'lend',30_000_000)]).length,1);
  // tổng hợp: cộng vào số đã chuẩn bị cùng mục tiêu tiết kiệm
  const summary=goals.summarize([{goal,view}]);
  assert.equal(summary.saveTarget,30_000_000);
  assert.equal(summary.saveCurrent,15_000_000);
});

test('dueSoon: mục tiêu đang theo đuổi có hạn trong 5 ngày tới, đến hạn hôm nay hoặc đã quá hạn; bỏ tạm dừng/hoàn thành/lưu trữ/không hạn',()=>{
  const row=(name,targetDate,status='active')=>({goal:{name,targetDate,status},view:{}});
  const rows=[row('xa','2026-12-01'),row('đúng 5 ngày','2026-11-18'),row('6 ngày','2026-11-19'),row('hôm nay',TODAY),row('quá hạn','2026-10-01'),row('tạm dừng','2026-11-14','paused'),row('xong','2026-11-14','done'),row('lưu trữ','2026-11-14','archived'),row('không hạn',null)];
  assert.deepEqual(goals.dueSoon(rows,TODAY,5).map(item=>item.goal.name),['quá hạn','hôm nay','đúng 5 ngày']);
  assert.deepEqual(goals.dueSoon(rows,TODAY,0).map(item=>item.goal.name),['quá hạn','hôm nay']);
});

test('lạm phát: mục tiêu chỉ bật/tắt, số tiền nhân theo các mốc chung trong Cài đặt; mốc giá đổi khi sửa số tiền hoặc bật/tắt',()=>{
  const steps=[{from:2026,rate:10}];
  // 100 triệu theo giá 13/11/2026, hạn đúng 2 năm sau, lạm phát 10%/năm → 121 triệu
  const goal=save({target:100_000_000,startDate:TODAY,priceDate:TODAY,targetDate:'2028-11-13',inflation:1});
  const nominal=goals.inflatedTarget(goal,steps);
  assert.ok(Math.abs(nominal-121_000_000)<=100_000,`${nominal}`);
  const view=goals.evaluate(goal,{entries:[],linked:0,inflationSteps:steps},TODAY);
  assert.equal(view.goalAmount,nominal);
  assert.equal(view.inflation.baseAmount,100_000_000);
  assert.equal(view.inflation.extra,nominal-100_000_000);
  near(view.inflation.rate,10,0.05);
  // cần góp nhiều hơn khi tính lạm phát
  const flat=goals.evaluate({...goal,inflation:null},{entries:[],linked:0,inflationSteps:steps},TODAY);
  assert.ok(view.requiredMonthly>flat.requiredMonthly);
  assert.equal(flat.inflation,null);
  // chỉ áp dụng cho mục tiêu tiết kiệm có hạn, và khi Cài đặt có mốc
  assert.equal(goals.inflatedTarget({...goal,kind:'lend'},steps),100_000_000);
  assert.equal(goals.inflatedTarget({...goal,targetDate:null},steps),100_000_000);
  assert.equal(goals.inflatedTarget(goal,[]),100_000_000);
  // clean: bật cần hạn và cần có mốc; lưu cờ (1), không lưu mức riêng
  assert.throws(()=>goals.clean({name:'a',target:1e6,inflation:true},{today:TODAY,inflationSteps:steps}),/hạn/);
  assert.throws(()=>goals.clean({name:'a',target:1e6,inflation:true,targetDate:'2030-01-01'},{today:TODAY,inflationSteps:[]}),/Cài đặt/);
  const created=goals.clean({name:'Học phí',target:1e9,inflation:true,targetDate:'2040-01-01'},{today:TODAY,inflationSteps:steps});
  assert.equal(created.inflation,1);assert.equal(created.priceDate,TODAY);
  const later='2027-03-01',existing={...created,kind:'save',startValue:0,status:'active'};
  const sameBasis=goals.clean({name:'Học phí mới'},{existing,today:later,inflationSteps:steps});
  assert.equal(sameBasis.priceDate,TODAY,'sửa tên giữ mốc giá cũ');assert.equal(sameBasis.inflation,1,'không gửi inflation thì giữ nguyên');
  const newAmount=goals.clean({target:1.2e9},{existing,today:later,inflationSteps:steps});
  assert.equal(newAmount.priceDate,later,'đổi số tiền: tính lại theo giá hôm nay');
  const noInflation=goals.clean({inflation:false},{existing,today:later,inflationSteps:steps});
  assert.equal(noInflation.inflation,null);assert.equal(noInflation.priceDate,null);
  // Cài đặt bị xóa hết mốc: mục tiêu đã bật vẫn sửa được (tạm không nhân), bản ghi cũ lưu mức % riêng vẫn hiểu là đang bật
  assert.equal(goals.clean({status:'paused'},{existing,today:later,inflationSteps:[]}).inflation,1);
  assert.equal(goals.clean({name:'Cũ'},{existing:{...existing,inflation:6},today:later,inflationSteps:steps}).inflation,1);
  assert.equal(goals.clean({kind:'lend',name:'x',target:1e6,inflation:true,targetDate:'2030-01-01'},{today:TODAY,inflationSteps:steps}).inflation,null);
});

test('mốc lạm phát: kiểm tra, sắp xếp, ghép theo từng năm; năm trước mốc đầu dùng mức của mốc đầu',()=>{
  assert.deepEqual(goals.cleanInflationSteps([{from:2030,rate:'3.5'},{from:2026,rate:4.444}]),[{from:2026,rate:4.44},{from:2030,rate:3.5}]);
  assert.throws(()=>goals.cleanInflationSteps([{from:2026,rate:4},{from:2026,rate:5}]),/hai mốc/);
  assert.throws(()=>goals.cleanInflationSteps([{from:2026,rate:31}]),/30/);
  assert.throws(()=>goals.cleanInflationSteps([{from:1999,rate:3}]),/2000/);
  assert.throws(()=>goals.cleanInflationSteps('x'),/không hợp lệ/);
  const steps=goals.cleanInflationSteps([{from:2026,rate:4},{from:2028,rate:2}]);
  // 2026→2028: 4%/năm; 2028→2030: 2%/năm
  near(goals.inflationFactor(steps,'2026-01-01','2030-01-01'),1.04**2*1.02**2,0.001);
  // trước mốc đầu dùng mức của mốc đầu
  near(goals.inflationFactor(steps,'2024-01-01','2026-01-01'),1.04**2,0.001);
  assert.equal(goals.inflationFactor(steps,'2030-01-01','2029-01-01'),1);
  assert.equal(goals.inflationFactor([],'2026-01-01','2030-01-01'),1);
  const average=goals.averageInflation(steps,'2026-01-01','2030-01-01');
  assert.ok(average>2&&average<4,`${average}`);
});




test('contributions: gộp theo người, phần chưa rõ nguồn xếp cuối, phần trăm trên tổng phần dương',()=>{
  const result=goals.contributions([
    {label:'Bích',amount:30_000_000,source:'link'},{label:'Giang',amount:10_000_000,source:'link'},
    {label:'',amount:20_000_000,source:'link'},{label:'Bích',amount:10_000_000,source:'manual'},{label:'Giang',amount:-2_000_000,source:'manual'}
  ]);
  assert.deepEqual(result.rows.map(row=>[row.label,row.amount]),[['Bích',40_000_000],['Giang',8_000_000],['',20_000_000]]);
  assert.equal(result.total,68_000_000);
  near(result.rows[0].percent,40/68*100);
  assert.equal(result.rows[0].linked,30_000_000);assert.equal(result.rows[0].manual,10_000_000);
  assert.equal(goals.contributions([]),null);
  // khoản góp ghi tay phải chọn người trong nhóm
  assert.equal(goals.cleanEntry({amount:1e6,contributor:'a'},{today:TODAY,manualTotal:0,contributors:['a','b']}).contributor,'a');
  assert.throws(()=>goals.cleanEntry({amount:1e6,contributor:'x'},{today:TODAY,manualTotal:0,contributors:['a','b']}),/Người góp/);
  assert.equal(goals.cleanEntry({amount:1e6,contributor:'a'},{today:TODAY,manualTotal:0}).contributor,'','hồ sơ thường bỏ qua người góp');
});

test('resolveLinks mang giá thị trường và thông tin sổ tiết kiệm; savingsAdvice so ngày đáo hạn với hạn mục tiêu',()=>{
  const accounts=new Map([
    ['p:1',{id:'1',name:'Vàng SJC',balance:120_000_000,book:100_000_000,market:{kind:'gold',value:120_000_000,cost:100_000_000,unrealized:20_000_000},active:true,group:'gold'}],
    ['p:2',{id:'2',name:'Sổ VIB 12T',balance:50_000_000,active:true,group:'savings',saving:{maturityDate:'2027-09-01'}}],
    ['p:3',{id:'3',name:'Sổ ACB 6T',balance:30_000_000,active:true,group:'savings',saving:{maturityDate:'2027-02-01'}}],
    ['p:4',{id:'4',name:'Sổ cũ',balance:10_000_000,active:true,group:'savings',saving:{maturityDate:'2026-10-01'}}],
    ['p:5',{id:'5',name:'Sổ khớp',balance:20_000_000,active:true,group:'savings',saving:{maturityDate:'2027-05-01'}}]
  ]);
  const goal=save({id:9,target:1_000_000_000,targetDate:'2027-05-13',links:[1,2,3,4,5].map(id=>({profileId:'p',accountId:String(id),mode:'all',amount:0}))});
  const resolved=goals.resolveLinks(goal.links,accounts,'save');
  assert.equal(resolved.rows[0].held,120_000_000);assert.equal(resolved.rows[0].book,100_000_000);assert.equal(resolved.rows[0].market.unrealized,20_000_000);
  assert.equal(resolved.rows[1].saving.maturityDate,'2027-09-01');
  const view=goals.evaluate(goal,{entries:[],linked:resolved.total},TODAY);
  const advice=goals.savingsAdvice({goal,view,links:resolved.rows,today:TODAY});
  const byAccount=Object.fromEntries(advice.notes.map(note=>[note.account,note]));
  assert.equal(byAccount['Sổ VIB 12T'].code,'after');assert.equal(byAccount['Sổ VIB 12T'].gapDays,-111);assert.equal(byAccount['Sổ VIB 12T'].level,'warn');
  assert.equal(byAccount['Sổ ACB 6T'].code,'early');
  assert.ok(byAccount['Sổ ACB 6T'].renew.date<='2027-05-13','gợi ý tái tục kết thúc trước hạn mục tiêu');
  assert.equal(byAccount['Sổ cũ'].code,'matured');
  assert.equal(byAccount['Sổ khớp'].code,'fit');
  assert.equal(byAccount['Vàng SJC'],undefined);
  // gợi ý kỳ hạn gửi mới: dài nhất không quá hạn (hạn còn ~6 tháng → kỳ hạn 6 tháng đáo hạn 13/05/2027)
  assert.deepEqual(advice.suggestion,{months:6,date:'2027-05-13',daysBefore:0});
  assert.equal(goals.suggestTerm(TODAY,'2026-12-01'),null,'chưa đủ một tháng thì không gợi ý kỳ hạn');
  // mục tiêu đã đạt, tạm dừng hoặc không hạn: không gợi ý
  assert.deepEqual(goals.savingsAdvice({goal:{...goal,targetDate:null},view,links:resolved.rows,today:TODAY}),{notes:[],suggestion:null});
  assert.deepEqual(goals.savingsAdvice({goal:{...goal,status:'paused'},view,links:resolved.rows,today:TODAY}),{notes:[],suggestion:null});
});

test('Sắp tới: sổ tiết kiệm đáo hạn ghi mục tiêu gắn kèm và sổ có kịp hạn mục tiêu không',()=>{
  const upcoming=require('../upcoming');
  const account=linked=>({id:'1',name:'Sổ VIB',typeLabel:'savingAsset',active:true,balance:50_000_000,interest:5,savingMeta:{bank:'VIB',startDate:'2026-09-01',maturityDate:'2026-11-20'},goals:linked});
  const late=upcoming.savingsItems([account([{name:'Mua xe',targetDate:'2026-11-15'}])],TODAY,'2026-12-31');
  assert.match(late[0].detail,/gắn với mục tiêu “Mua xe”.*sổ đáo hạn sau hạn 5 ngày/);
  const fit=upcoming.savingsItems([account([{name:'Mua xe',targetDate:'2026-12-01'}])],TODAY,'2026-12-31');
  assert.match(fit[0].detail,/kịp hạn/);
  // nhiều mục tiêu: lấy hạn gần nhất; không gắn mục tiêu thì không thêm gì
  const many=upcoming.savingsItems([account([{name:'Xa',targetDate:'2027-06-01'},{name:'Gần',targetDate:'2026-12-01'}])],TODAY,'2026-12-31');
  assert.match(many[0].detail,/“Gần”/);
  assert.doesNotMatch(upcoming.savingsItems([account([])],TODAY,'2026-12-31')[0].detail,/mục tiêu/);
});

test('góp tự động: kiểm tra cấu hình, ngày góp kế tiếp',()=>{
  assert.deepEqual(goals.cleanContribution({mode:'manual',amount:5}),{mode:'manual'});
  assert.deepEqual(goals.cleanContribution(undefined),{mode:'manual'});
  const ok={mode:'auto',profileId:'primary',sourceId:'3',targetId:'13',amount:'5000000',day:'5'};
  assert.deepEqual(goals.cleanContribution(ok),{mode:'auto',profileId:'primary',sourceId:'3',targetId:'13',amount:5_000_000,day:5});
  assert.throws(()=>goals.cleanContribution({...ok,amount:0}),/lớn hơn 0/);
  assert.equal(goals.cleanContribution({...ok,day:29}).day,29);
  assert.throws(()=>goals.cleanContribution({...ok,day:32}),/từ 1 đến 31/);
  assert.throws(()=>goals.cleanContribution({...ok,day:0}),/từ 1 đến 31/);
  assert.throws(()=>goals.cleanContribution({...ok,targetId:'3'}),/khác nhau/);
  assert.throws(()=>goals.cleanContribution({...ok,sourceId:'x'}),/tài khoản nguồn/);
  assert.throws(()=>goals.cleanContribution({...ok,profileId:''}),/tài khoản nguồn/);
  // hôm nay 13/11: ngày 13 là hôm nay, ngày 20 trong tháng, ngày 5 sang tháng sau; qua năm
  assert.equal(goals.contributionNext(13,'2026-11-13'),'2026-11-13');
  assert.equal(goals.contributionNext(20,'2026-11-13'),'2026-11-20');
  assert.equal(goals.contributionNext(5,'2026-11-13'),'2026-12-05');
  assert.equal(goals.contributionNext(5,'2026-12-13'),'2027-01-05');
});

test('sửa mục tiêu có lạm phát: số có lúc bắt đầu so với số tiền khi tới hạn (đã nhân lạm phát), không với giá hôm nay',()=>{
  const steps=[{from:2026,rate:6}];
  const existing={...save({target:100_000_000,inflation:1,priceDate:'2026-05-13',startDate:'2026-05-13',targetDate:'2031-05-13'}),id:1,priority:2,icon:'car',color:'teal',note:''};
  const due=goals.inflatedTarget(existing,steps);
  assert.ok(due>110_000_000);
  // Đã có 105 triệu: đủ theo giá hôm nay nhưng chưa đủ khi tới hạn → vẫn sửa được.
  assert.equal(goals.clean({startValue:105_000_000},{existing,today:TODAY,inflationSteps:steps}).startValue,105_000_000);
  assert.throws(()=>goals.clean({startValue:due},{existing,today:TODAY,inflationSteps:steps}),/nhỏ hơn mục tiêu/);
});

test('biểu tượng bắt tay của mục tiêu cho vay chọn được và giữ khi sửa',()=>{
  assert.ok(goals.ICONS.includes('handshake'));
  assert.equal(goals.clean({kind:'lend',name:'Cho em vay',target:50_000_000,icon:'handshake'},{today:TODAY}).icon,'handshake');
  assert.equal(goals.clean({kind:'save',name:'Xe',target:50_000_000,icon:'handshake'},{today:TODAY}).icon,'handshake');
});

test('linkChanges: chỉ tài khoản mới gắn cần kiểm, tài khoản cũ đã bị xóa không chặn việc sửa',()=>{
  const before=[{profileId:'p',accountId:'1',mode:'all'},{profileId:'p',accountId:'2',mode:'all'}];
  const after=[{profileId:'p',accountId:'2',mode:'amount',amount:5},{profileId:'q',accountId:'1',mode:'all'}];
  const {added,removed}=goals.linkChanges(before,after);
  assert.deepEqual(added.map(goals.linkKey),['q:1']);
  assert.deepEqual(removed.map(goals.linkKey),['p:1']);
  assert.deepEqual(goals.linkChanges(before,before),{added:[],removed:[]});
});

test('rebasedStart: thêm/bỏ khoản nợ theo dõi giữ nguyên tiến độ đã trả; tự sửa mốc thì giữ số người dùng nhập',()=>{
  const accounts=new Map([['p:1',{name:'Vay nhà',balance:-80_000_000}],['p:2',{name:'Vay xe',balance:-30_000_000}]]);
  // Bắt đầu nợ 100 triệu ở khoản 1, nay còn 80 triệu: đã trả 20 triệu.
  const existing={kind:'debt',startValue:100_000_000,target:0,links:[{profileId:'p',accountId:'1',mode:'all'}]};
  const data={kind:'debt',startValue:100_000_000,target:0,links:[...existing.links,{profileId:'p',accountId:'2',mode:'all'}]};
  const {added,removed}=goals.linkChanges(existing.links,data.links);
  const start=goals.rebasedStart({existing,data,startKept:true,added,removed,accounts});
  assert.equal(start,130_000_000);
  const paid=links=>start-goals.resolveLinks(links,accounts,'debt').total;
  assert.equal(paid(data.links),20_000_000);
  // Bỏ lại khoản 2: về đúng mốc cũ.
  const back=goals.linkChanges(data.links,existing.links);
  assert.equal(goals.rebasedStart({existing:{...existing,startValue:start,links:data.links},data:{...existing,startValue:start},startKept:true,...back,accounts}),100_000_000);
  assert.equal(goals.rebasedStart({existing,data:{...data,startValue:90_000_000},startKept:false,added,removed,accounts}),90_000_000);
});

test('rebasedStart: số tháng sống được đổi nhóm tài sản dời mốc theo chênh lệch hai nhóm hôm nay',()=>{
  const existing={kind:'runway',tier:'tier1',startValue:2,target:6};
  const now={tier1Months:3,tier2Months:5.5};
  assert.equal(goals.rebasedStart({existing,data:{kind:'runway',tier:'tier2',startValue:2},startKept:true,runwayNow:now}),4.5);
  assert.equal(goals.rebasedStart({existing,data:{kind:'runway',tier:'tier1',startValue:2},startKept:true,runwayNow:now}),2);
  assert.equal(goals.rebasedStart({existing,data:{kind:'runway',tier:'tier2',startValue:2},startKept:true,runwayNow:{tier1Months:null,tier2Months:5}}),2);
});

test('goals.js chạy được trong trình duyệt (không có module): lộ ra window.HomeWalletGoals',()=>{
  const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
  const context={};vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','goals.js'),'utf8'),context);
  assert.equal(typeof context.HomeWalletGoals.inflatedTarget,'function');
  assert.equal(context.HomeWalletGoals.contributionNext(5,'2026-12-20'),'2027-01-05');
});



test('mục tiêu không góp đều: idle = nếu không góp thêm thì đến hạn có/thiếu bao nhiêu (theo tăng giá kỳ vọng); Cần góp mỗi tháng chỉ cộng mục tiêu góp đều',()=>{
  const waiting=save({target:1_000_000_000,startValue:500_000_000,startDate:'2026-01-01',targetDate:'2031-11-13',annualRate:10});
  const view=goals.evaluate(waiting,{entries:[],linked:600_000_000},TODAY);
  assert.equal(view.regular,false);
  // 600 triệu tăng 10%/năm trong 60 tháng ≈ 987 triệu → thiếu ≈ 13 triệu
  near(view.idle.atDeadline,600_000_000*(1+0.1/12)**60,1);
  near(view.idle.shortfall,1_000_000_000-600_000_000*(1+0.1/12)**60,1);
  const noRate=goals.evaluate({...waiting,annualRate:null},{entries:[],linked:600_000_000},TODAY);
  assert.equal(noRate.idle.shortfall,400_000_000);
  assert.equal(goals.evaluate({...waiting,targetDate:null},{entries:[],linked:600_000_000},TODAY).idle,null);
  const regular={...waiting,id:2,monthlyPlan:3_000_000,annualRate:null};
  const regularView=goals.evaluate(regular,{entries:[],linked:600_000_000},TODAY);
  assert.equal(regularView.regular,true);
  const summary=goals.summarize([{goal:{...waiting,id:1},view},{goal:regular,view:regularView}]);
  assert.equal(summary.requiredCount,1);assert.equal(summary.adhocCount,1);
  assert.equal(summary.requiredMonthly,regularView.requiredMonthly);
});

test('mục tiêu chờ tài sản tăng giá: dự kiến đạt theo tăng giá kỳ vọng (không góp thêm), đường giá trị thay cho đường kế hoạch',()=>{
  // bắt đầu hôm nay: chưa đủ 14 ngày dữ liệu để có đà thực tế, dự báo dùng tăng giá kỳ vọng
  const goal=save({target:200_000_000,startDate:TODAY,targetDate:'2034-11-13',annualRate:10,links:[{profileId:'p',accountId:'1',mode:'all',amount:0}]});
  const view=goals.evaluate(goal,{entries:[],linked:100_000_000,snapshots:[]},TODAY);
  assert.equal(view.regular,false);assert.equal(view.ideal,null);
  // 100 triệu tăng 10%/năm (ghép tháng) gấp đôi sau ≈ 83,5 tháng
  assert.equal(view.projected.basis,'growth');near(view.projected.months,Math.log(2)/Math.log(1+0.1/12),0.01);
  assert.equal(view.status,'covered');assert.equal(view.projected.onTime,true);
  assert.equal(view.growth[0].value,100_000_000);assert.equal(view.growth.at(-1).day,'2034-11-13');
  near(view.growth.at(-1).value,view.idle.atDeadline,1);
  // không đặt lãi kỳ vọng: không có dự báo theo tăng giá, còn thiếu khi tới hạn
  const flat=goals.evaluate({...goal,annualRate:null},{entries:[],linked:100_000_000,snapshots:[]},TODAY);
  assert.equal(flat.projected,null);assert.equal(flat.growth,null);assert.equal(flat.status,'short');
});

test('monthlyInflows: tiền vào tài khoản gắn theo tháng; bỏ chuyển nội bộ giữa hai tài khoản cùng gắn, tiền ra, tài khoản chia một phần',()=>{
  const links=[{profileId:'s',accountId:'93',mode:'all'},{profileId:'s',accountId:'94',mode:'all'},{profileId:'s',accountId:'95',mode:'amount',amount:1}];
  const tx=new Map([
    ['s:93',[{date:'2026-10-30T00:00:00+07:00',amount:5_000_000,sourceId:'7',destinationId:'93'},{date:'2026-09-30',amount:5_000_000,sourceId:'7',destinationId:'93'},
             {date:'2026-10-15',amount:2_000_000,sourceId:'93',destinationId:'7'},{date:'2026-11-02',amount:1_000_000,sourceId:'94',destinationId:'93'},{date:'2026-07-01',amount:9,sourceId:'7',destinationId:'93'}]],
    ['s:95',[{date:'2026-11-03',amount:8_000_000,sourceId:'7',destinationId:'95'}]]
  ]);
  const rows=goals.monthlyInflows({links,transactionsByAccount:tx,today:TODAY});
  assert.deepEqual(rows.map(row=>[row.month,row.amount,row.count,row.lastDate]),[['2026-09',5_000_000,1,'2026-09-30'],['2026-10',5_000_000,1,'2026-10-30'],['2026-11',0,0,null]]);
});

test('lạm phát: số hiện tại (còn thiếu, %, mốc) so với mục tiêu theo giá hôm nay; tiền lúc tới hạn chỉ dùng cho phép tính tương lai',()=>{
  const steps=[{from:2026,rate:5}];
  const goal=save({target:2_000_000_000,startDate:TODAY,priceDate:TODAY,targetDate:'2044-11-13',inflation:1,annualRate:14,monthlyPlan:5_000_000});
  const view=goals.evaluate(goal,{entries:[],linked:214_850_000,inflationSteps:steps},TODAY);
  assert.ok(view.goalAmount>4_700_000_000,`${view.goalAmount}`);
  assert.equal(view.presentTarget,2_000_000_000);
  assert.equal(view.remaining,2_000_000_000-214_850_000);
  near(view.percent,214_850_000/2_000_000_000*100,0.001);
  assert.deepEqual(view.milestones,{reached:[],next:25});
  assert.equal(view.achieved,false);
  // cần góp mỗi tháng vẫn tính theo tiền lúc tới hạn (số đang có tăng 14%/năm)
  assert.ok(view.requiredMonthly>2_000_000&&view.requiredMonthly<2_500_000,`${view.requiredMonthly}`);
  // không lạm phát: hai mục tiêu trùng nhau
  const flat=goals.evaluate({...goal,inflation:null},{entries:[],linked:214_850_000,inflationSteps:steps},TODAY);
  assert.equal(flat.presentTarget,flat.goalAmount);
});

test('mergeSharedLinks: người được chia sẻ chỉ gắn/bỏ tài khoản của chính họ, tài khoản người tạo giữ nguyên',()=>{
  const existing=[{profileId:'bich',accountId:'1',mode:'all'},{profileId:'giang',accountId:'7',mode:'all'}];
  // Giang gửi: bỏ tài khoản của Bích (không được), bỏ 7, gắn 8, cố gắn tài khoản 2 của Bích (không được)
  const submitted=[{profileId:'giang',accountId:'8',mode:'amount',amount:5},{profileId:'bich',accountId:'2',mode:'all'}];
  const merged=goals.mergeSharedLinks({existing,submitted,editorProfileIds:['giang']});
  assert.deepEqual(merged.map(goals.linkKey),['bich:1','giang:8']);
  assert.equal(merged[1].mode,'amount');
});

test('monthPlan: tháng này cần góp — mức người dùng đặt (hoặc tự động), đã góp, còn lại; không phải mức tối thiểu để kịp hạn',()=>{
  const goal=(id,extra={})=>({goal:{id,name:`Mục tiêu ${id}`,kind:'save',status:'active',monthlyPlan:null,contribution:null,...extra},view:{achieved:false,requiredMonthly:9_000_000},owner:null,paid:0});
  const rows=[
    {...goal(1,{monthlyPlan:5_000_000}),paid:5_000_000},
    {...goal(2,{monthlyPlan:3_000_000}),paid:1_000_000},
    goal(3,{monthlyPlan:2_000_000}),
    goal(4,{contribution:{mode:'auto',amount:4_000_000,day:20}}),
    goal(5,{contribution:{mode:'auto',amount:1_000_000,day:5}}),
    goal(6),
    {...goal(7,{monthlyPlan:1_000_000}),view:{achieved:true}},
    goal(8,{monthlyPlan:1_000_000,status:'paused'})
  ];
  const plan=goals.monthPlan(rows,'2026-11-16',12_000_000);
  assert.deepEqual(plan.rows.map(row=>[row.id,row.state,row.left]),[[3,'todo',2_000_000],[5,'todo',1_000_000],[2,'partial',2_000_000],[4,'scheduled',4_000_000],[1,'done',0]]);
  assert.equal(plan.rows.find(row=>row.id===2).amount,3_000_000,'số cần góp là mức đặt, không phải mức tối thiểu 9 triệu');
  assert.equal(plan.total,15_000_000);assert.equal(plan.paid,6_000_000);assert.equal(plan.toDo,5_000_000);assert.equal(plan.scheduled,4_000_000);
  assert.equal(plan.overCapacity,true);assert.equal(plan.adhoc,1);assert.equal(plan.month,'2026-11');
  assert.equal(goals.monthPlan(rows,'2026-11-16',null).overCapacity,false);
});

test('runwayWithPensions: số dư hiện có chi dần; từ tháng hưởng lương hưu chỉ phải bù phần còn lại; không lãi, không thu nhập tương lai',()=>{
  const cost=50_000_000;
  // Số dư 122 tháng, lương hưu từ tháng 331: tiền hết trước khi hưởng nên số tháng không đổi; nhưng cần có cho 480 tháng giảm phần lương hưu lo được.
  const early=goals.runwayWithPensions({assets:122*cost,livingCost:cost,pensions:[{monthly:14_000_000,startIn:331}],targetMonths:480});
  near(early.months,122,1e-9);
  assert.equal(early.neededWithout,480*cost);
  assert.equal(early.needed,331*cost+(480-331)*(cost-14_000_000));
  assert.equal(early.coveredFrom,null);
  // Đủ tiền tới lúc hưởng: sau đó chi chậm lại
  const bridge=goals.runwayWithPensions({assets:120*cost,livingCost:cost,pensions:[{monthly:30_000_000,startIn:100}],targetMonths:200});
  near(bridge.months,100+20*cost/(cost-30_000_000),1e-9);
  // Hai người, lương hưu cộng lại đủ chi phí: sống được lâu dài
  const both=goals.runwayWithPensions({assets:60*cost,livingCost:cost,pensions:[{monthly:30_000_000,startIn:24},{monthly:25_000_000,startIn:48}],targetMonths:480});
  assert.equal(both.months,Infinity);assert.equal(both.coveredFrom,48);
  assert.equal(both.needed,24*cost+24*(cost-30_000_000));
  // Không có lương hưu: trùng cách tính thường; số dư âm giữ nguyên tỷ lệ
  const plain=goals.runwayWithPensions({assets:10*cost,livingCost:cost,pensions:[],targetMonths:6});
  assert.equal(plain.months,10);assert.equal(plain.needed,plain.neededWithout);
  assert.equal(goals.runwayWithPensions({assets:-cost,livingCost:cost,pensions:[{monthly:1,startIn:0}],targetMonths:6}).months,-1);
  assert.equal(goals.runwayWithPensions({assets:cost,livingCost:0,pensions:[]}),null);
});

test('drawdown: số dư giảm dần đúng như runwayWithPensions; lương hưu làm chậm lại; số dư tại mốc bất kỳ',()=>{
  const cost=50_000_000,pensions=[{monthly:30_000_000,startIn:100}];
  const plain=goals.drawdown({assets:120*cost,livingCost:cost,horizon:600});
  assert.equal(plain.emptyAt,120);assert.equal(plain.points[12].balance,108*cost);assert.equal(goals.balanceAt(plain.points,200),0);
  const withPension=goals.drawdown({assets:120*cost,livingCost:cost,pensions,horizon:600});
  near(withPension.emptyAt,goals.runwayWithPensions({assets:120*cost,livingCost:cost,pensions}).months,1e-9);
  assert.equal(goals.balanceAt(withPension.points,100),20*cost);
  assert.equal(goals.balanceAt(withPension.points,101),20*cost-20_000_000);
  near(goals.balanceAt(withPension.points,50.5),(120-50.5)*cost,1e-6);
  // Lương hưu lo hết chi phí: không hết tiền trong horizon
  const forever=goals.drawdown({assets:100*cost,livingCost:cost,pensions:[{monthly:cost,startIn:24}],horizon:120});
  assert.equal(forever.emptyAt,null);assert.equal(forever.forever,true);assert.equal(goals.balanceAt(forever.points,120),76*cost);
  assert.equal(goals.drawdown({assets:-5,livingCost:cost,horizon:12}).emptyAt,0);
});

test('số tháng sống được là báo cáo: không còn tạo mục tiêu mới, mốc dài hạn hợp lệ',()=>{
  assert.equal(goals.KINDS.runway.retired,true);
  assert.equal(goals.PRESETS.some(preset=>preset.kind==='runway'),false);
  assert.deepEqual(goals.cleanRunwayTarget({months:'480',tier:'tier3'}),{months:480,tier:'tier3'});
  assert.deepEqual(goals.cleanRunwayTarget({months:6.25}),{months:6.3,tier:'tier3'});
  assert.equal(goals.cleanRunwayTarget({months:''}),null);
  assert.equal(goals.cleanRunwayTarget({months:0,tier:'tier1'}),null);
  assert.equal(goals.cleanRunwayTarget({months:null}),null);
  for(const bad of [{months:-3},{months:601},{months:'abc'},{months:12,tier:'tier9'}])assert.throws(()=>goals.cleanRunwayTarget(bad),error=>error.status===400);
});

test('góp tự động: ngày 29–31 chạy được, tháng ngắn rơi vào ngày cuối tháng, tháng sau lại đúng ngày',()=>{
  const bills=require('../bills');
  assert.equal(goals.contributionNext(31,'2026-11-16'),'2026-11-30');
  assert.equal(goals.contributionNext(31,'2026-12-05'),'2026-12-31');
  assert.equal(goals.contributionNext(30,'2027-02-10'),'2027-02-28');
  assert.equal(goals.contributionNext(5,'2026-11-16'),'2026-12-05');
  assert.equal(goals.contributionNext(16,'2026-11-16'),'2026-11-16');
  assert.equal(goals.contributionAnchor(31,'2026-11-16'),'2026-10-31');
  assert.equal(goals.contributionAnchor(30,'2027-02-10'),'2027-01-30');
  assert.equal(goals.contributionAnchor(5,'2026-11-16'),'2026-12-05');
  // Hóa đơn bắt đầu từ ngày neo, chỉ ghi từ hôm nay: 30/11, 31/12, 31/01, 28/02, 31/03 (không trôi về 28 sau tháng 2)
  assert.deepEqual(bills.dueDates({first:goals.contributionAnchor(31,'2026-11-16'),freq:'monthly',since:'2026-11-16',until:'2027-03-31'}),['2026-11-30','2026-12-31','2027-01-31','2027-02-28','2027-03-31']);
  assert.equal(goals.cleanContribution({mode:'auto',profileId:'p',sourceId:'1',targetId:'2',amount:3e6,day:31}).day,31);
  assert.throws(()=>goals.cleanContribution({mode:'auto',profileId:'p',sourceId:'1',targetId:'2',amount:3e6,day:32}),error=>error.status===400);
});

test('kế hoạch số tháng sống được: đọc bản lưu cũ (costDrop, goalIds), cập nhật từng phần, kiểm dữ liệu',()=>{
  assert.deepEqual(goals.normalizeRunwayPlan({months:480,tier:'tier3',fromGoal:13}),{target:{months:480,tier:'tier3'},costChanges:[],children:[],retire:null,lifestyle:null});
  assert.deepEqual(goals.normalizeRunwayPlan(null),{target:null,costChanges:[],children:[],retire:null,lifestyle:null});
  // Bản lưu cũ: một mốc giảm cho cả nhóm → mỗi hạng mục một dòng; goalIds → 'live', excludeGoalIds → 'spend' (trùng thì 'spend').
  const legacy=goals.normalizeRunwayPlan({target:{months:380,tier:'tier3'},costDrop:{from:'2048-11',categories:['Con cái','Hiếu hỉ']},retire:{month:'2035-03',realRate:0.02,goalIds:[28,16],excludeGoalIds:[16,15],contribute:true,costRise:[]}});
  assert.deepEqual(legacy.costChanges,[{category:'Con cái',mode:'end',at:{month:'2048-11'}},{category:'Hiếu hỉ',mode:'end',at:{month:'2048-11'}}]);
  assert.deepEqual(legacy.retire.goalRoles,[{id:28,role:'live'},{id:16,role:'spend'},{id:15,role:'spend'}]);
  assert.equal('goalIds' in legacy.retire||'contribute' in legacy.retire,false);
  const old={months:480,tier:'tier3'};
  const plan=goals.cleanRunwayPlan({retire:{month:'2035-03',realRate:0.02,goalRoles:[{id:'28',role:'live',full:true},{id:15,role:'spend',full:true},{id:9,role:'x'}]},
    children:[{name:' Bin ',birth:'2025-08'}],costChanges:[{category:'Con cái',at:{child:'Bin',age:'22'}},{category:'Ăn uống',mode:'pct',pct:30,at:{month:'2047-08'}}]},old);
  assert.deepEqual(plan,{target:{months:480,tier:'tier3'},children:[{name:'Bin',birth:'2025-08'}],
    costChanges:[{category:'Con cái',mode:'end',at:{child:'Bin',age:22}},{category:'Ăn uống',mode:'pct',pct:30,at:{month:'2047-08'}}],
    retire:{month:'2035-03',realRate:0.02,goalRoles:[{id:28,role:'live',full:true},{id:15,role:'spend'}],costRise:[],passiveIncome:[],people:[]},lifestyle:null});
  assert.deepEqual(goals.cleanRunwayPlan({costDrop:{from:'2048-11',categories:['Hiếu hỉ']}},old).costChanges,[{category:'Hiếu hỉ',mode:'end',at:{month:'2048-11'}}],'client cũ gửi costDrop vẫn lưu được');
  assert.deepEqual(goals.cleanRunwayPlan({months:300,tier:'tier2'},plan).target,{months:300,tier:'tier2'});
  assert.equal(goals.cleanRunwayPlan({months:null},plan).target,null);
  assert.equal(goals.cleanRunwayPlan({retire:null},plan).retire,null);
  for(const bad of [{retire:{month:'2035-13'}},{retire:{month:'2035-03',realRate:0.03}},{costDrop:{from:'2048'}},{costChanges:[{category:'',at:{month:'2048-01'}}]},{costChanges:[{category:'Ăn uống',mode:'pct',pct:0,at:{month:'2048-01'}}]},
    {costChanges:[{category:'Ăn uống',at:{month:'2048'}}]},{costChanges:[{category:'Ăn uống',at:{child:'Bin',age:99}}]},{children:[{name:'',birth:'2025-08'}]},{children:[{name:'Bin',birth:'2025'}]}])
    assert.throws(()=>goals.cleanRunwayPlan(bad,old),error=>error.status===400,JSON.stringify(bad));
});
test('các mức tự do tài chính: chi phí từng mức, phân loại thiết yếu / hưởng thụ, khoản mơ ước',()=>{
  const categories=[{name:'Ăn ở nhà',amount:10e6},{name:'Ăn tiệm',amount:4e6},{name:'Du lịch',amount:2e6},{name:'Phát triển bản thân',amount:1e6}];
  const wantDefaults=['Ăn tiệm','du lịch',' Phát triển bản thân '];
  // Mặc định theo danh sách (không phân biệt hoa thường, khoảng trắng); đã đổi tay thì theo lựa chọn đã lưu.
  assert.equal(goals.livingClassOf('Du lịch',{},wantDefaults),'want');
  assert.equal(goals.livingClassOf('Hạng mục mới',{},wantDefaults),'need');
  assert.equal(goals.livingClassOf('phát triển bản thân',{'Phát triển bản thân':'need'},wantDefaults),'need');
  const lifestyle={classes:{'Phát triển bản thân':'need'},freedom:[{name:'Du lịch nước ngoài',amount:60e6,per:'year'}],absolute:[{name:'Xe sang',amount:15e6,per:'month'}]};
  const costs=goals.lifestyleCosts({categories,lifestyle,wantDefaults});
  assert.equal(costs.need,11e6);assert.equal(costs.want,6e6);
  assert.deepEqual(costs.levels.map(level=>[level.key,level.cost]),[['security',11e6],['vitality',14e6],['independence',17e6],['freedom',22e6],['absolute',37e6]]);
  // total = chi phí sinh hoạt báo cáo đang dùng: Độc lập luôn bằng đúng con số đó, phần chênh tính vào hưởng thụ.
  const total=goals.lifestyleCosts({categories,lifestyle,wantDefaults,total:17.5e6});
  assert.equal(total.levels.find(level=>level.key==='independence').cost,17.5e6);
  assert.equal(total.levels.find(level=>level.key==='security').cost,11e6);
  // Không có khoản mơ ước thì Tự do = Tuyệt đối = Độc lập.
  const plain=goals.lifestyleCosts({categories,wantDefaults});
  assert.equal(plain.levels.find(level=>level.key==='absolute').cost,plain.levels.find(level=>level.key==='independence').cost);
  assert.equal(goals.lifestyleWeight('security','want'),0);assert.equal(goals.lifestyleWeight('vitality','want'),0.5);assert.equal(goals.lifestyleWeight('security','need'),1);
  // Lưu: chỉ giữ phân loại hợp lệ và khoản có số tiền; mốc dài hạn nhớ mức (trừ mức mặc định Độc lập).
  const plan=goals.cleanRunwayPlan({lifestyle:{classes:{' Du lịch ':'need'},freedom:[{name:' Du lịch ',amount:'5000000.4',per:'year'},{amount:1e6,per:'x'}]},months:300,tier:'tier2',level:'freedom'},null);
  assert.deepEqual(plan.lifestyle,{classes:{'Du lịch':'need'},freedom:[{name:'Du lịch',amount:5e6,per:'year'},{name:'Khoản mơ ước mức Tự do 2',amount:1e6,per:'month'}],absolute:[]});
  assert.deepEqual(plan.target,{months:300,tier:'tier2',level:'freedom'});
  assert.deepEqual(goals.cleanRunwayPlan({months:300,tier:'tier2',level:'independence'},null).target,{months:300,tier:'tier2'});
  assert.equal(goals.cleanRunwayPlan({lifestyle:{classes:{},freedom:[],absolute:[]}},plan).lifestyle,null,'trống thì bỏ');
  assert.deepEqual(goals.normalizeRunwayPlan(plan).lifestyle,plan.lifestyle);
  for(const bad of [{lifestyle:{classes:{'Du lịch':'x'}}},{lifestyle:{freedom:[{name:'A',amount:0}]}},{lifestyle:{absolute:[{name:'A',amount:-1}]}},{months:300,level:'rich'}])
    assert.throws(()=>goals.cleanRunwayPlan(bad,null),error=>error.status===400,JSON.stringify(bad));
});
test('chi phí thay đổi theo thời gian: mốc theo tuổi con, nhiều bậc giảm cộng dồn',()=>{
  const children=[{name:'Bin',birth:'2025-08'}];
  assert.equal(goals.resolveCostAt({child:'Bin',age:22},children),'2047-08');
  assert.equal(goals.resolveCostAt({month:'2048-11'},children),'2048-11');
  assert.equal(goals.resolveCostAt({child:'Bé Na',age:18},children),null,'không có con tên đó');
  // Sinh hoạt 50tr: tháng 249 bớt 8tr (con cái hết), tháng 264 bớt 5tr (hiếu hỉ), cùng tháng 249 bớt thêm 3tr (ăn uống −30%).
  const steps=goals.costStepsFrom(50e6,[{at:264,delta:-5e6},{at:249,delta:-8e6},{at:249,delta:-3e6}]);
  assert.deepEqual(steps,[{at:249,cost:39e6},{at:264,cost:34e6}]);
  assert.equal(goals.costAt(50e6,steps,100),50e6);assert.equal(goals.costAt(50e6,steps,250),39e6);assert.equal(goals.costAt(50e6,steps,300),34e6);
  assert.deepEqual(goals.costStepsFrom(10e6,[{at:5,delta:-20e6}]),[{at:5,cost:0}],'không âm');
});
test('tiền các mục tiêu khi nghỉ: dùng để sống (theo kế hoạch / góp đủ), chi cho mục tiêu, chưa chọn',()=>{
  const goalsList=[
    {id:16,name:'Học phí',remaining:2.8e9,monthly:0,deadline:'2044-11',links:[{group:'earmarked',counted:214.85e6}]},
    {id:15,name:'Mua nhà',remaining:1.8e9,monthly:0,deadline:'2031-11',links:[{group:'gold',counted:1e9},{group:'realEstate',counted:2.2e9},{group:'cash',counted:5e9,missing:true}]},
    {id:28,name:'Hưu trí',remaining:600e6,monthly:5e6,deadline:null,links:[]},
    {id:9,name:'Lắp PC',remaining:37.8e6,monthly:0,deadline:null,links:[{group:'cash',counted:2.2e6}]}
  ];
  const today='2026-11-18',startAt=100; // nghỉ 03/2035
  const plan=goals.retireGoalPlan({goals:goalsList,roles:[{id:16,role:'live'},{id:15,role:'spend'},{id:28,role:'live'}],tier:'tier2',startAt,today});
  const row=id=>plan.rows.find(item=>item.id===id);
  // Học phí: không đặt mức góp → góp đều 2,8 tỷ trong 216 tháng tới hạn 11/2044; tới lúc nghỉ (100 tháng) được ≈ 1,296 tỷ.
  assert.equal(row(16).basis,'deadline');assert.equal(row(16).toDeadline,216);
  assert.ok(Math.abs(row(16).future-2.8e9*100/216)<1,'góp theo hạn');assert.equal(row(16).deadlineAfterRetire,true);
  // Hưu trí: mức góp 5tr/tháng × 100 tháng = 500tr (chưa tới 600tr còn thiếu).
  assert.equal(row(28).basis,'monthly');assert.equal(row(28).future,500e6);
  // Mua nhà chi cho mục tiêu: trừ vàng + đất trong nhóm 2 (tài khoản đã mất không tính).
  assert.equal(plan.spend,3.2e9);assert.equal(row(15).future>0,true,'phần góp vẫn tính ra để hiển thị');
  // Lắp PC chưa chọn: không ảnh hưởng.
  assert.equal(row(9).role,null);
  assert.equal(plan.lump,0);
  assert.deepEqual(plan.contributions.map(item=>Math.round(item.cap)),[Math.round(2.8e9*100/216),500e6],'chỉ mục tiêu để sống mới góp vào tài sản');
  // Góp đủ trước khi nghỉ: cộng đủ phần còn thiếu, kèm mức cần góp mỗi tháng; con số "theo kế hoạch" vẫn giữ để so.
  const full=goals.retireGoalPlan({goals:goalsList,roles:[{id:16,role:'live',full:true}],tier:'tier2',startAt,today}).rows.find(item=>item.id===16);
  assert.equal(full.basis,'full');assert.equal(full.future,2.8e9);assert.equal(full.needMonthly,28e6);assert.ok(Math.abs(full.planFuture-2.8e9*100/216)<1);
  // Nghỉ ngay (startAt 0): phần góp cộng một lần thay vì góp dần.
  const now=goals.retireGoalPlan({goals:goalsList,roles:[{id:16,role:'live',full:true}],tier:'tier2',startAt:0,today});
  assert.equal(now.lump,2.8e9);assert.deepEqual(now.contributions,[]);
  // Mục tiêu không có mức góp, không có hạn: không cộng.
  assert.equal(goals.retireGoalPlan({goals:goalsList,roles:[{id:9,role:'live'}],tier:'tier2',startAt,today}).rows.find(item=>item.id===9).basis,'none');
});
test('chi dần số dư: mốc giảm chi phí, nghỉ làm sau (startAt), lãi thực; số cần có khớp với đường số dư',()=>{
  const cost=50_000_000,steps=[{at:24,cost:30_000_000}];
  // Mốc giảm chi phí: 24 tháng × 50 tr rồi 30 tr/tháng
  const stepped=goals.drawdown({assets:24*cost+30*30_000_000,livingCost:cost,costSteps:steps,horizon:600});
  near(stepped.emptyAt,54,1e-9);
  near(goals.runwayWithPensions({assets:24*cost+30*30_000_000,livingCost:cost,costSteps:steps}).months,54,1e-9);
  const plan=goals.runwayWithPensions({assets:0,livingCost:cost,costSteps:steps,pensions:[{monthly:10_000_000,startIn:36}],targetMonths:48});
  assert.equal(plan.needed,24*cost+12*30_000_000+12*20_000_000);assert.equal(plan.neededWithout,24*cost+24*30_000_000);
  // Nghỉ sau 12 tháng: số dư giữ nguyên 12 tháng rồi mới chi
  const later=goals.drawdown({assets:10*cost,livingCost:cost,startAt:12,horizon:120});
  near(later.emptyAt,22,1e-9);assert.equal(goals.balanceAt(later.points,12),10*cost);
  // Lãi thực: lâu hơn không lãi; số cần có (drawdownNeeded) vừa đủ tới endAt
  for(const realRate of [0,0.04]){
    const need=goals.drawdownNeeded({livingCost:cost,pensions:[{monthly:20_000_000,startIn:200}],costSteps:steps,startAt:12,endAt:300,realRate});
    const run=goals.drawdown({assets:need*1.000001,livingCost:cost,pensions:[{monthly:20_000_000,startIn:200}],costSteps:steps,startAt:12,realRate,horizon:300});
    assert.equal(run.emptyAt,null);
    const short=goals.drawdown({assets:need*0.999,livingCost:cost,pensions:[{monthly:20_000_000,startIn:200}],costSteps:steps,startAt:12,realRate,horizon:300});
    assert.ok(short.emptyAt!==null&&short.emptyAt>290,`thiếu một chút thì hết tiền sát cuối: ${short.emptyAt}`);
  }
  assert.ok(goals.drawdown({assets:100*cost,livingCost:cost,realRate:0.04,horizon:600}).emptyAt>goals.drawdown({assets:100*cost,livingCost:cost,horizon:600}).emptyAt);
});

test('kịch bản về hưu: lưu vai trò mục tiêu, chi phí phát sinh khi nghỉ, thu nhập thụ động',()=>{
  const retire=goals.cleanRetire({month:'2035-03',realRate:0.02,goalRoles:[{id:16,role:'live'},{id:15,role:'spend'}],costRise:[{name:' Bảo hiểm sức khỏe tự mua ',monthly:'4000000'},{monthly:1500000}],passiveIncome:[{name:'Cho thuê nhà B12',monthly:15e6},{monthly:2e6}]});
  assert.deepEqual(retire,{month:'2035-03',realRate:0.02,goalRoles:[{id:16,role:'live'},{id:15,role:'spend'}],costRise:[{name:'Bảo hiểm sức khỏe tự mua',monthly:4_000_000},{name:'Chi phí phát sinh 2',monthly:1_500_000}],passiveIncome:[{name:'Cho thuê nhà B12',monthly:15_000_000},{name:'Thu nhập thụ động 2',monthly:2_000_000}],people:[]});
  assert.throws(()=>goals.cleanRetire({month:'2035-03',costRise:[{name:'x',monthly:0}]}),/Chi phí phát sinh thứ 1/);
  assert.throws(()=>goals.cleanRetire({month:'2035-03',passiveIncome:[{name:'x',monthly:-5}]}),/Thu nhập thụ động thứ 1/);
  assert.deepEqual(goals.cleanRetire({month:'2035-03',goalIds:[28,16],excludeGoalIds:[16]}).goalRoles,[{id:28,role:'live'},{id:16,role:'spend'}],'client cũ gửi goalIds/excludeGoalIds');
});

test('kịch bản về hưu: lưu ai nghỉ khi nào (tháng riêng / không nghỉ sớm), trùng người lấy dòng sau, sai thì báo',()=>{
  const retire=goals.cleanRetire({month:'2036-11',people:[{id:'bich-1',month:'2031-12'},{id:'giang_2',month:null},{id:'bich-1',month:'2032-01'},{id:'x',month:''}]});
  assert.deepEqual(retire.people,[{id:'bich-1',month:'2032-01'},{id:'giang_2',month:null},{id:'x',month:null}]);
  assert.deepEqual(goals.cleanRetire({month:'2036-11'}).people,[],'bản cũ không có people');
  assert.throws(()=>goals.cleanRetire({month:'2036-11',people:[{id:'bich',month:'2031-13'}]}),/từng người/);
  assert.throws(()=>goals.cleanRetire({month:'2036-11',people:[{id:'a b',month:'2031-12'}]}),/Người nghỉ làm/);
  // Lưu xong đọc lại vẫn giữ
  assert.deepEqual(goals.normalizeRunwayPlan({retire}).retire.people,retire.people);
});

test('retirePeople: mỗi người nghỉ một tháng; người còn đi làm có thu nhập ước từ lương đóng BHXH tới tháng họ nghỉ',()=>{
  const today='2026-11-18';
  const bich={profileId:'bich',label:'Bích',retireMonth:'2054-05',netSalaries:[{fromMonth:'2015-01',net:20_000_000},{fromMonth:'2033-01',net:25_000_000}]};
  const giang={profileId:'giang',label:'Giang',retireMonth:'2056-03',netSalaries:[{fromMonth:'2018-01',net:12_000_000}]};
  // Bản cũ (không có people): mọi người nghỉ cùng tháng chung, không có thu nhập còn lại.
  const same=goals.retirePeople({people:[bich,giang],retire:{month:'2031-12'},today});
  assert.equal(same.startAt,61);assert.equal(same.endAt,61);assert.deepEqual(same.incomes,[]);
  assert.deepEqual(same.persons.map(item=>[item.id,item.mode,item.stop,item.at]),[['bich','common','2031-12',61],['giang','common','2031-12',61]]);
  // Bích nghỉ 12/2031, Giang nghỉ 12/2035: từ 12/2031 tới 11/2035 có lương Giang.
  const split=goals.retirePeople({people:[bich,giang],retire:{month:'2031-12',people:[{id:'giang',month:'2035-12'}]},today});
  assert.equal(split.startAt,61);assert.equal(split.endAt,109);
  assert.deepEqual(split.incomes,[{label:'Giang',monthly:12_000_000,startIn:61,endIn:109,work:true}]);
  // Giang nghỉ trước (tháng riêng sớm hơn tháng chung), Bích làm tới tuổi hưu: thu nhập Bích theo từng mốc lương, dừng sau tháng đủ tuổi.
  const late=goals.retirePeople({people:[bich,giang],retire:{month:'2031-12',people:[{id:'bich',month:null},{id:'giang',month:'2028-01'}]},today});
  assert.equal(late.startAt,14);assert.equal(late.persons.find(item=>item.id==='bich').stop,'2054-06');
  assert.deepEqual(late.incomes,[{label:'Bích',monthly:20_000_000,startIn:14,endIn:74,work:true},{label:'Bích',monthly:25_000_000,startIn:74,endIn:331,work:true}]);
  // Không ai nhập BHXH: chỉ có tháng chung.
  assert.deepEqual(goals.retirePeople({people:[],retire:{month:'2031-12'},today}),{persons:[],startAt:61,endAt:61,incomes:[]});
});

test('drawdown: thu nhập có hạn (người còn đi làm) chỉ trừ chi phí trong khoảng của nó',()=>{
  const cost=50_000_000;
  const withWork=goals.drawdown({assets:100*cost,livingCost:cost,pensions:[{monthly:30_000_000,startIn:0,endIn:12,work:true}],horizon:600});
  // 12 tháng đầu chỉ rút 20tr/tháng, sau đó rút đủ 50tr.
  assert.equal(goals.balanceAt(withWork.points,12),100*cost-12*20_000_000);
  assert.equal(goals.balanceAt(withWork.points,13),100*cost-12*20_000_000-cost);
  near(withWork.emptyAt,goals.runwayWithPensions({assets:100*cost,livingCost:cost,pensions:[{monthly:30_000_000,startIn:0,endIn:12}]}).months,1e-9);
  near(withWork.emptyAt,12+(100*cost-12*20_000_000)/cost,1e-9);
});

test('addCostFrom: chi phí tăng từ tháng nghỉ, ghép đúng với mốc giảm chi phí về già',()=>{
  // Sinh hoạt 50tr; từ tháng 120 (nghỉ) thêm 4tr; từ tháng 264 bớt 10tr con cái.
  const steps=goals.addCostFrom(50e6,[{at:264,cost:40e6}],120,4e6);
  assert.deepEqual(steps,[{at:120,cost:54e6},{at:264,cost:44e6}]);
  assert.deepEqual(goals.addCostFrom(50e6,[{at:264,cost:40e6}],120,0),[{at:264,cost:40e6}],'không tăng thì giữ nguyên');
  // Nghỉ SAU mốc giảm: mốc giảm giữ, từ tháng nghỉ cộng thêm.
  assert.deepEqual(goals.addCostFrom(50e6,[{at:24,cost:40e6}],60,4e6),[{at:24,cost:40e6},{at:60,cost:44e6}]);
});

test('drawdown: góp đều trước khi nghỉ, dừng khi đủ; tổng đã góp trả về',()=>{
  const line=goals.drawdown({assets:0,livingCost:10e6,horizon:60,startAt:12,contributions:[{monthly:5e6,cap:30e6},{monthly:1e6}]});
  assert.equal(line.contributed,30e6+12e6,'khoản thứ nhất dừng ở 30tr sau 6 tháng, khoản thứ hai góp đủ 12 tháng');
  assert.equal(goals.balanceAt(line.points,12),42e6);
  assert.ok(Math.abs(line.emptyAt-(12+4.2))<1e-9,'42tr chi 10tr/tháng: hết sau 4,2 tháng nghỉ');
  assert.equal(goals.drawdown({assets:0,livingCost:10e6,horizon:12}).emptyAt,0,'không góp, không tiền: hết ngay');
});

test('goalAssetsInTier: chỉ tính tài khoản gắn thuộc nhóm tài sản đang xem',()=>{
  const links=[{group:'gold',counted:1e9},{group:'realEstate',counted:2e9},{group:'cash',counted:5e7},{group:'fixed',counted:3e8},{group:'cash',counted:9e9,missing:true}];
  assert.equal(goals.goalAssetsInTier(links,'tier1'),5e7);
  assert.equal(goals.goalAssetsInTier(links,'tier2'),3.05e9);
  assert.equal(goals.goalAssetsInTier(links,'tier3'),3.35e9);
});

test('thu nhập thụ động từ tháng nghỉ: trừ vào số phải rút như lương hưu, kéo dài thời gian sống được',()=>{
  const base={assets:600e6,livingCost:50e6,horizon:600,startAt:12};
  const none=goals.drawdown(base),rent=goals.drawdown({...base,pensions:[{monthly:20e6,startIn:12}]});
  assert.ok(Math.abs(none.emptyAt-24)<1e-9,'600tr / 50tr = 12 tháng sau khi nghỉ');
  assert.ok(Math.abs(rent.emptyAt-32)<1e-9,'có 20tr thuê nhà: 600tr / 30tr = 20 tháng');
  assert.equal(goals.drawdown({...base,pensions:[{monthly:50e6,startIn:12}]}).emptyAt,null,'thu nhập thụ động đủ chi phí thì không hết tiền');
});

test('matchGoalByName: khớp đúng một mục tiêu theo tên (không phân biệt hoa thường/dấu), nhiều hoặc không khớp thì null', () => {
  const list = [{ id: 16, name: 'Học phí cho con' }, { id: 15, name: 'Mua nhà' }];
  assert.equal(goals.matchGoalByName(list, 'học phí cho con').id, 16);
  assert.equal(goals.matchGoalByName(list, '  HOC PHI  cho con ').id, 16);
  assert.equal(goals.matchGoalByName(list, 'Du lịch'), null);
  assert.equal(goals.matchGoalByName(list, ''), null);
  assert.equal(goals.matchGoalByName([...list, { id: 30, name: 'Học phí cho con' }], 'Học phí cho con'), null, 'trùng tên hai mục tiêu thì không đoán');
  assert.equal(goals.matchGoalByName(null, 'Mua nhà'), null);
});

test('parseMoneyText: số tiền gõ tay có dấu chấm, phẩy, đơn vị tr/tỷ/k', () => {
  const cases = [
    ['120000000', 120e6], ['120.000.000', 120e6], ['120,000,000', 120e6], ['120 000 000đ', 120e6], ['5.000.000 VND', 5e6],
    ['120tr', 120e6], ['120 triệu', 120e6], ['1,5 tỷ', 1.5e9], ['2.5tr', 2.5e6], ['1.200tr', 1.2e9], ['1.25 tỷ', 1.25e9], ['500k', 5e5], ['3 Tr', 3e6],
    ['', 0], ['  ', 0], ['abc', 0], ['-5000', 0], ['12xyz', 0], [null, 0], [undefined, 0], ['0', 0]
  ];
  for (const [text, expected] of cases) assert.equal(goals.parseMoneyText(text), expected, JSON.stringify(text));
});
