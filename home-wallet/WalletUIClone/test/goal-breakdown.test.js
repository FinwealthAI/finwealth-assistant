'use strict';
// Bóc tách chi phí của mục tiêu (goals.js: cleanBreakdown, breakdownPlan, evaluate/clean có bảng) và nhập tệp (goal-import.js: xlsx/csv, tệp mẫu, kết quả AI).
const test=require('node:test');
const assert=require('node:assert/strict');
const zlib=require('zlib');
const goals=require('../goals');
const imp=require('../goal-import');

const M=1e6;
// Cấu hình chung (Cài đặt › Lạm phát): lạm phát chung 5%/năm, mức riêng "Học phí đại học" 8%/năm. Mục tiêu không giữ % nào.
const GROWTH={steps:[{from:2026,rate:5}],indices:[{id:'hoc-phi-dh',label:'Học phí đại học',rate:8}]};
const G=goals.GENERAL_RATE;
// Bảng chi phí học tập kiểu "Dự trù chi phí học tập của con": 5 cấp học, dự phòng 15%; học phí ĐH theo mức riêng, còn lại lạm phát chung.
function education(){
  const item=(name,amount,rate=G)=>({name,amount:amount*M,rate});
  const stage=(name,start,years,[fee,extra,food,books,other],uni=false)=>({name,start,years,items:[item('Học phí',fee,uni?'hoc-phi-dh':G),item('Học thêm',extra),item('Bán trú',food),item('Sách vở',books),item('Khác',other)].filter(row=>row.amount>0)});
  return {baseYear:2026,contingency:15,params:[{label:'Năm sinh của con',value:'2025'}],
    stages:[stage('Tiểu học','2031-09',5,[0,18,12,3,4]),stage('THCS','2036-09',4,[0,30,12,3.5,5]),stage('THPT','2040-09',2,[0,40,12,4,6]),stage('Lớp 12','2042-09',1,[0,60,12,4,8]),stage('ĐH Y khoa','2043-09',6,[85,10,24,10,8],true)]};
}

test('mức tăng giá riêng dùng chung: kiểm tên, trùng, id; không đặt tên "Lạm phát chung"',()=>{
  assert.deepEqual(goals.cleanPriceIndices([{label:' Học phí  đại học ',rate:'8'},{label:'Giá nhà',rate:6,id:'nha'}]),[{id:'hoc-phi-dai-hoc',label:'Học phí đại học',rate:8},{id:'nha',label:'Giá nhà',rate:6}]);
  for(const bad of [[{label:'',rate:1}],[{label:'A',rate:1},{label:'a',rate:2}],[{label:'Lạm phát chung',rate:4}],[{label:'X',rate:99}]])assert.throws(()=>goals.cleanPriceIndices(bad),error=>error.status===400,JSON.stringify(bad));
});

test('bóc tách: kiểm dữ liệu; mục tiêu chỉ chọn mức chung (mặc định lạm phát chung), mức riêng phải có trong Cài đặt',()=>{
  const bd=goals.cleanBreakdown(education(),{indices:GROWTH.indices});
  assert.equal(bd.stages.length,5);assert.equal(bd.stages[4].items[0].rate,'hoc-phi-dh');assert.equal('rates' in bd,false,'không lưu % theo mục tiêu');
  assert.equal(goals.cleanBreakdown(null),null);
  const plain=goals.cleanBreakdown({baseYear:2026,stages:[{name:'X',start:'2027-01',years:1,items:[{name:'a',amount:1},{name:'b',amount:1,rate:''}]}]});
  assert.deepEqual(plain.stages[0].items.map(item=>item.rate),[G,''],'không ghi = lạm phát chung, "" = không tăng');
  assert.throws(()=>goals.cleanBreakdown(education(),{indices:[]}),/không có trong Cài đặt/);
  for(const bad of [{baseYear:1990,stages:[]},{baseYear:2026,stages:[]},{baseYear:2026,stages:[{name:'X',start:'2027-13',years:1,items:[{name:'x',amount:1}]}]},
    {baseYear:2026,stages:[{name:'X',start:'2027-01',years:0,items:[{name:'x',amount:1}]}]},{baseYear:2026,stages:[{name:'X',start:'2027-01',years:1,items:[{name:'x',amount:0}]}]},
    {baseYear:2026,contingency:150,stages:[{name:'X',start:'2027-01',years:1,items:[{name:'x',amount:5}]}]}])
    assert.throws(()=>goals.cleanBreakdown(bad),error=>error.status===400,JSON.stringify(bad));
});

test('bóc tách: tăng giá theo cấu hình chung (mốc lạm phát theo năm, mức riêng), dự phòng; đổi Cài đặt thì số tiền đổi theo',()=>{
  const bd=goals.cleanBreakdown(education(),{indices:GROWTH.indices}),schedule=goals.breakdownSchedule(bd,GROWTH);
  assert.equal(schedule.length,18);
  assert.deepEqual([schedule[0].month,schedule.at(-1).month],['2031-09','2048-09']);
  // Năm ĐH đầu tiên (2043): học phí 85tr × 1,08^17 (mức riêng) + các khoản khác 52tr × 1,05^17 (lạm phát chung), cộng 15% dự phòng.
  const uni=schedule.find(payment=>payment.month==='2043-09'),expected=(85e6*1.08**17+52e6*1.05**17)*1.15;
  assert.ok(Math.abs(uni.amount-expected)<1,`${uni.amount} vs ${expected}`);
  // Mốc lạm phát đổi theo năm: 5% tới 2029, 3% từ 2030 → hệ số 2026→2032 = 1,05^4 × 1,03^2.
  assert.ok(Math.abs(goals.yearsFactor([{from:2026,rate:5},{from:2030,rate:3}],2026,2032)-1.05**4*1.03**2)<1e-12);
  assert.equal(goals.yearsFactor([],2026,2040),1,'chưa đặt mốc thì không tăng');
  const fields=goals.breakdownGoalFields(bd,GROWTH);
  assert.equal(fields.targetDate,'2048-09-01');
  assert.equal(fields.target,goals.roundUp(schedule.reduce((total,payment)=>total+payment.amount,0)));
  const plan=goals.breakdownPlan(bd,{today:'2026-11-18',growth:GROWTH});
  assert.equal(plan.totals.base,1417e6,'tổng giá hôm nay = cộng/năm × số năm');
  assert.equal(plan.totals.target,fields.target);
  assert.ok(Math.abs(plan.totals.base+plan.totals.growth+plan.totals.contingency-plan.totals.target)<1);
  assert.equal(Math.round(plan.stages.reduce((total,stage)=>total+stage.share,0)),100);
  assert.deepEqual(plan.growth.indices.map(item=>item.label),['Học phí đại học']);assert.equal(plan.growth.inflation.text,'5%/năm từ 2026');
  assert.equal(plan.stages[4].items[0].rateLabel,'Học phí đại học');assert.equal(plan.stages[0].items[0].rateLabel,'Lạm phát chung');
  // Hệ thống hạ lạm phát chung xuống 4%: cùng bảng, số tiền đích giảm.
  const lower=goals.breakdownPlan(bd,{today:'2026-11-18',growth:{...GROWTH,steps:[{from:2026,rate:4}]}});
  assert.ok(lower.totals.target<plan.totals.target);
  // Mức riêng bị xóa khỏi Cài đặt (dữ liệu cũ): tính như lạm phát chung và báo.
  const orphan=goals.breakdownPlan(bd,{today:'2026-11-18',growth:{steps:GROWTH.steps,indices:[]}});
  assert.deepEqual(orphan.growth.unknown,['hoc-phi-dh']);assert.equal(orphan.stages[4].items[0].rateMissing,true);
  assert.equal(goals.breakdownPlan(bd,{today:'2026-11-18',growth:{steps:[],indices:GROWTH.indices}}).growth.inflation.missing,true);
  assert.deepEqual([...goals.breakdownRateIds(bd)],['hoc-phi-dh']);
});

test('bóc tách: mức cần góp mỗi tháng là mức nhỏ nhất để quỹ không lần nào thiếu tiền',()=>{
  // Không lãi, không tăng giá: chi 12tr sau 12 tháng → góp 1tr/tháng.
  const one=goals.cleanBreakdown({baseYear:2026,stages:[{name:'Du lịch',start:'2027-11',years:1,items:[{name:'Vé, khách sạn',amount:12e6,rate:''}]}]});
  assert.equal(goals.breakdownPlan(one,{today:'2026-11-18'}).required,1e6);
  assert.equal(goals.breakdownPlan(one,{today:'2026-11-18',current:12e6}).required,0,'đã đủ thì không cần góp');
  const bd=goals.cleanBreakdown(education());
  for(const [rate,current] of [[0,0],[10,0],[10,214.85e6]]){
    const plan=goals.breakdownPlan(bd,{today:'2026-11-18',growth:GROWTH,annualRate:rate,current});
    const future=goals.breakdownSchedule(bd,GROWTH).map(payment=>({amount:payment.amount,offset:(Number(payment.month.slice(0,4))-2026)*12+Number(payment.month.slice(5,7))-11}));
    assert.ok(goals.simulateFund({current,payments:future,monthly:plan.required,annualPercent:rate}).short<=0.5,'mức cần góp đủ');
    assert.ok(goals.simulateFund({current,payments:future,monthly:plan.required-2000,annualPercent:rate}).short>0.5,'thấp hơn 2.000đ là thiếu');
  }
  const flat=goals.breakdownPlan(bd,{today:'2026-11-18',growth:GROWTH}),invested=goals.breakdownPlan(bd,{today:'2026-11-18',growth:GROWTH,annualRate:10});
  assert.ok(invested.required<flat.required);assert.ok(invested.lumpToday<invested.totals.target);
  // Mua xe trước rồi nuôi xe: mức cao chỉ tới lần mua, sau đó giảm; bậc đầu = mức cần góp.
  const car=goals.breakdownPlan(goals.cleanBreakdown(goals.BREAKDOWN_SAMPLE),{today:'2026-11-18',growth:GROWTH,annualRate:6,current:20e6});
  assert.equal(car.steps.length,2);assert.equal(car.steps[0].monthly,car.required);assert.equal(car.steps[0].until,'2028-06');assert.equal(car.steps[1].until,'2031-06');
  assert.ok(car.steps[1].monthly<car.steps[0].monthly/5);
  assert.equal(goals.breakdownPlan(bd,{today:'2026-11-18',growth:GROWTH,annualRate:10}).steps.length,1,'chi phí tăng dần về cuối: một mức đều');
  const plan=goals.breakdownPlan(bd,{today:'2026-11-18',growth:GROWTH,annualRate:10,current:214.85e6,monthlyPlan:5e6});
  assert.equal(plan.plan.ok,false);assert.equal(plan.plan.firstShort.stage,'ĐH Y khoa');
});

test('mục tiêu có bảng: số tiền còn phải chi (theo Cài đặt), cần góp và tình trạng theo mô phỏng quỹ; khoản đã qua không tính',()=>{
  const bd=goals.cleanBreakdown(education()),fields=goals.breakdownGoalFields(bd,GROWTH);
  const goal={kind:'save',name:'Học phí',target:fields.target,targetDate:fields.targetDate,startValue:0,startDate:'2026-11-18',monthlyPlan:5e6,annualRate:10,status:'active',links:[],breakdown:bd};
  const input=(extra={})=>({entries:[{date:'2026-11-18',amount:214.85e6}],linked:0,snapshots:[],inflationSteps:GROWTH.steps,priceIndices:GROWTH.indices,...extra});
  const view=goals.evaluate(goal,input(),'2026-11-18');
  assert.equal(view.status,'behind');assert.equal(view.requiredMonthly,view.breakdown.required);
  assert.equal(view.goalAmount,fields.target,'chưa qua lần chi nào: số cần = số tiền đích');
  assert.equal(view.ideal,null);assert.equal(view.projected,null);assert.equal(view.lead,null);
  assert.equal(goals.evaluate({...goal,monthlyPlan:view.requiredMonthly},input(),'2026-11-18').status,'on_track');
  assert.equal(goals.evaluate({...goal,monthlyPlan:null},input({entries:[]}),'2026-11-18').status,'short');
  // Số tiền lưu (goal.target) chỉ là ảnh chụp: Cài đặt đổi thì trang mục tiêu tính lại.
  assert.ok(goals.evaluate(goal,input({inflationSteps:[{from:2026,rate:3}]}),'2026-11-18').goalAmount<fields.target);
  const later=goals.evaluate(goal,input(),'2037-01-10');
  assert.equal(later.breakdown.future.pastCount,6);
  assert.ok(later.goalAmount<fields.target);assert.equal(later.goalAmount,goals.roundUp(later.breakdown.future.amount));
});

test('clean: bảng quyết định số tiền, hạn, tắt lạm phát; bảng mới phải dùng mức có trong Cài đặt; giữ bảng khi không gửi; bỏ bảng giữ số cuối',()=>{
  const bd=education(),today='2026-11-18',opts={today,inflationSteps:GROWTH.steps,priceIndices:GROWTH.indices};
  const data=goals.clean({kind:'save',name:'Học phí',target:1,targetDate:'2030-01-01',inflation:true,breakdown:bd},opts);
  const fields=goals.breakdownGoalFields(goals.cleanBreakdown(bd),GROWTH);
  assert.equal(data.target,fields.target);assert.equal(data.targetDate,'2048-09-01');assert.equal(data.inflation,null);
  assert.throws(()=>goals.clean({kind:'save',name:'Học phí',breakdown:bd},{...opts,priceIndices:[]}),/không có trong Cài đặt/);
  const existing={...data,id:1,startValue:0,status:'active'};
  assert.deepEqual(goals.clean({name:'Đổi tên'},{existing,...opts}).breakdown,data.breakdown,'không gửi bảng thì giữ');
  const removed=goals.clean({breakdown:null},{existing,...opts});
  assert.equal(removed.breakdown,null);assert.equal(removed.target,fields.target);assert.equal(removed.targetDate,'2048-09-01');
  assert.throws(()=>goals.clean({kind:'debt',name:'Nợ',target:0,breakdown:bd,links:[]},opts),error=>error.status===400);
  const past={baseYear:2020,stages:[{name:'Cũ',start:'2021-01',years:1,items:[{name:'x',amount:5e6}]}]};
  assert.throws(()=>goals.clean({kind:'save',name:'Cũ',breakdown:past},opts),/Khoản chi cuối cùng/);
});

test('hạn hoàn thành = hạn góp xong: sửa được, sau hạn quỹ tự chi; muộn hơn lần chi cuối thì về lần chi cuối',()=>{
  const opts={today:'2026-11-18',inflationSteps:GROWTH.steps,priceIndices:GROWTH.indices};
  const created=goals.clean({kind:'save',name:'Học phí',breakdown:education(),annualRate:10},opts);
  assert.equal(created.targetDate,'2048-09-01');assert.equal(created.breakdown.fundBy,undefined);
  const existing={...created,id:1,startValue:0,status:'active'};
  // Người dùng đổi hạn ở hộp Sửa: góp xong trước khi con vào đại học.
  const early=goals.clean({targetDate:'2043-08-15'},{existing,...opts});
  assert.equal(early.targetDate,'2043-08-15');assert.equal(early.breakdown.fundBy,'2043-08-15');assert.equal(early.target,created.target,'số tiền không đổi');
  // Gửi lại đúng hạn đang có (lưu các trường khác) thì giữ; sửa bảng tại chỗ (gửi breakdown) thì theo fundBy trong bảng.
  assert.equal(goals.clean({targetDate:'2043-08-15',name:'Đổi tên'},{existing:{...existing,...early},...opts}).breakdown.fundBy,'2043-08-15');
  assert.equal(goals.clean({breakdown:{...early.breakdown,contingency:10}},{existing:{...existing,...early},...opts}).targetDate,'2043-08-15');
  assert.equal(goals.clean({targetDate:'2050-01-01'},{existing,...opts}).targetDate,'2048-09-01','muộn hơn lần chi cuối: về lần chi cuối');
  assert.equal(goals.clean({targetDate:''},{existing:{...existing,...early},...opts}).targetDate,'2048-09-01','xóa hạn: góp tới lần chi cuối');
  // Thay cả bảng (sửa cả bảng / nhập lại từ tệp / MCP) mà bảng mới không ghi hạn: GIỮ hạn đang có (hạn chỉ sửa ở hộp Sửa).
  const {fundBy,...fresh}=early.breakdown;
  assert.equal(goals.clean({breakdown:fresh},{existing:{...existing,...early},...opts}).breakdown.fundBy,'2043-08-15');
  assert.equal(goals.clean({breakdown:fresh},{existing,...opts}).breakdown.fundBy,undefined,'chưa đặt hạn riêng thì vẫn góp tới lần chi cuối');
  // Gắn bảng lần đầu vào mục tiêu đã có hạn: hạn đó thành hạn góp xong; hạn không sớm hơn lần chi cuối thì bỏ.
  const plain={kind:'save',name:'Học phí',target:3e9,targetDate:'2044-11-13',startValue:0,startDate:'2026-01-01',status:'active',links:[],id:2,breakdown:null};
  const attached=goals.clean({breakdown:education()},{existing:plain,...opts});
  assert.equal(attached.breakdown.fundBy,'2044-11-13');assert.equal(attached.targetDate,'2044-11-13');
  assert.equal(goals.clean({breakdown:education()},{existing:{...plain,targetDate:'2050-01-01'},...opts}).breakdown.fundBy,undefined);
  // Góp xong sớm hơn thì mỗi tháng phải góp nhiều hơn; sau hạn không góp nữa mà quỹ vẫn đủ.
  const bd=goals.cleanBreakdown(education()),base={today:'2026-11-18',growth:GROWTH,annualRate:10};
  const full=goals.breakdownPlan(bd,base),fund=goals.breakdownPlan({...bd,fundBy:'2043-08-01'},base);
  assert.equal(fund.fundBy,'2043-08');assert.deepEqual(fund.steps,[{monthly:fund.required,until:'2043-08'}]);
  assert.ok(fund.required>full.required);
  const future=goals.breakdownSchedule(bd,GROWTH).map(payment=>({amount:payment.amount,offset:(Number(payment.month.slice(0,4))-2026)*12+Number(payment.month.slice(5,7))-11}));
  const stopAt=(2043-2026)*12+8-11;
  assert.ok(goals.simulateFund({current:0,payments:future,monthly:fund.required,annualPercent:10,stopAt}).short<=0.5);
  assert.ok(goals.simulateFund({current:0,payments:future,monthly:fund.required-2000,annualPercent:10,stopAt}).short>0.5);
  assert.equal(goals.breakdownPlan({...bd,fundBy:'2026-01-01'},{...base,today:'2026-11-18'}).required,null,'hạn góp xong đã qua: không còn góp được');
});

test('tệp mẫu: xuất CSV rồi đọc lại ra đúng bảng (tên mức chung, Không tăng, dấu chấm phẩy, số có dấu chấm nghìn)',()=>{
  const source=education();source.stages[0].items[3].rate='';// Sách vở tiểu học: không tăng giá
  const bd=goals.cleanBreakdown(source);
  const csv=goals.rowsToCsv(goals.breakdownToRows({name:'Học phí cho con',annualRate:10,initialAmount:0},bd,GROWTH));
  const draft=imp.parseTemplate(imp.readSheets(Buffer.from(csv,'utf8'),'bang.csv'));
  assert.equal(draft.goal.name,'Học phí cho con');assert.equal(draft.goal.annualRate,10);
  const mapped=imp.mapRates(draft,GROWTH);
  assert.deepEqual(mapped.newIndices,[],'mức riêng đã có trong Cài đặt');assert.deepEqual(mapped.warnings,[]);
  assert.deepEqual(goals.cleanBreakdown(mapped.breakdown,{indices:GROWTH.indices}).stages,bd.stages);
  // Người dùng sửa trong Excel: lưu bằng dấu ";" và gõ số kiểu Việt Nam.
  const rows=goals.breakdownToRows({name:'Học phí cho con'},bd,GROWTH).map(row=>row.map(cell=>cell===18e6?'18.000.000':cell));
  const edited=rows.map(row=>row.map(cell=>/[;"]/.test(String(cell??''))?`"${String(cell).replace(/"/g,'""')}"`:String(cell??'')).join(';')).join('\n');
  const parsed=imp.parseTemplate(imp.readSheets(Buffer.from(edited,'utf8'),'bang.csv'));
  assert.equal(parsed.breakdown.stages[0].items.find(item=>item.name==='Học thêm').amount,18e6);
  assert.equal(imp.parseTemplate(imp.readSheets(Buffer.from('a,b\n1,2\n'),'x.csv')),null,'tệp không theo mẫu');
});

test('mức tăng giá trong tệp → cấu hình chung: lạm phát theo Cài đặt (báo chênh), mức riêng có sẵn (báo chênh), mức mới đề xuất thêm',()=>{
  const draft={goal:{},warnings:[],breakdown:{baseYear:2026,contingency:0,params:[],
    rates:[{id:'a',label:'Lạm phát học thêm, ăn uống',pct:5,kind:'general'},{id:'b',label:'Tăng học phí đại học',pct:9},{id:'c',label:'Tăng giá nhà đất',pct:7,kind:'specific'}],
    stages:[{name:'ĐH',start:'2043-09',years:1,note:'',items:[{name:'Học phí',amount:85e6,rate:'b'},{name:'Ăn',amount:24e6,rate:'a'},{name:'Phí cố định',amount:1e6,rate:''}]},{name:'Nhà',start:'2030-01',years:1,note:'',items:[{name:'Nhà',amount:1e9,rate:'c'}]}]}};
  const result=imp.mapRates(draft,{steps:[{from:2026,rate:4}],indices:[{id:'hoc-phi-dh',label:'Học phí đại học',rate:8}]});
  assert.deepEqual(result.breakdown.stages[0].items.map(item=>item.rate),['hoc-phi-dh',G,'']);
  assert.deepEqual(result.newIndices,[{id:'tang-gia-nha-dat',label:'Tăng giá nhà đất',rate:7}]);assert.equal(result.breakdown.stages[1].items[0].rate,'tang-gia-nha-dat');
  assert.ok(result.warnings.some(text=>/5%\/năm.*lạm phát chung 4%\/năm/.test(text)),result.warnings.join('|'));
  assert.ok(result.warnings.some(text=>/9%\/năm.*Học phí đại học” 8%\/năm/.test(text)));
  assert.equal('rates' in result.breakdown,false);
  // Không có mốc lạm phát trong Cài đặt: báo rõ đang tính 0%.
  assert.ok(imp.mapRates(draft,{steps:[],indices:[]}).warnings.some(text=>/chưa có mốc nào/.test(text)));
  // Tệp không ghi mức nào: mọi khoản theo lạm phát chung, có nhắc.
  const none=imp.mapRates({goal:{},warnings:[],breakdown:{baseYear:2026,rates:[],stages:[{name:'X',start:'2027-01',years:1,items:[{name:'x',amount:1,rate:G}]}]}},{steps:[{from:2026,rate:4}]});
  assert.ok(none.warnings.some(text=>/không ghi mức tăng giá/.test(text)));
});

// Một tệp .xlsx tối thiểu dựng tay: chuỗi dùng chung, chuỗi nội dòng, ô phần trăm (định dạng 9) và công thức có giá trị lưu sẵn.
function zip(files){
  const locals=[],centrals=[];let offset=0;
  for(const [name,text] of Object.entries(files)){
    const raw=Buffer.from(text,'utf8'),data=zlib.deflateRawSync(raw),nameBuf=Buffer.from(name),crc=zlib.crc32(raw);
    const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(8,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(data.length,18);local.writeUInt32LE(raw.length,22);local.writeUInt16LE(nameBuf.length,26);
    const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(8,10);central.writeUInt32LE(crc,16);central.writeUInt32LE(data.length,20);central.writeUInt32LE(raw.length,24);central.writeUInt16LE(nameBuf.length,28);central.writeUInt32LE(offset,42);
    locals.push(local,nameBuf,data);centrals.push(central,nameBuf);offset+=30+nameBuf.length+data.length;
  }
  const dir=Buffer.concat(centrals),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(centrals.length/2,8);end.writeUInt16LE(centrals.length/2,10);end.writeUInt32LE(dir.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...locals,dir,end]);
}
test('đọc .xlsx: chuỗi dùng chung, ô %, công thức, nhiều trang tính; từ chối .xls và PDF',()=>{
  const sheet=`<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="1"><v>0.05</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Tiểu học &amp; mầm non</t></is></c><c r="C3"><f>B1*100</f><v>5.0000000000000009</v></c></row></sheetData></worksheet>`;
  const buffer=zip({'xl/workbook.xml':'<workbook><sheets><sheet name="Giả định" sheetId="1" r:id="rId1"/><sheet name="Trống" sheetId="2" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
    'xl/sharedStrings.xml':'<sst><si><r><t>Lạm phát </t></r><r><t>(%/năm)</t></r></si></sst>',
    'xl/styles.xml':'<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="9"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml':sheet,'xl/worksheets/sheet2.xml':'<worksheet><sheetData/></worksheet>'});
  const sheets=imp.readSheets(buffer,'du-tru.xlsx');
  assert.equal(sheets.length,2);assert.equal(sheets[0].name,'Giả định');
  assert.deepEqual(sheets[0].rows[0],['Lạm phát (%/năm)','5%']);
  assert.deepEqual(sheets[0].rows[2],['Tiểu học & mầm non','','5']);
  assert.match(imp.sheetsText(sheets),/D3: Tiểu học & mầm non \|  \| 5/);
  assert.throws(()=>imp.readSheets(Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1,0,0]),'cu.xls'),/\.xls/);
  assert.throws(()=>imp.readSheets(Buffer.from('%PDF-1.7'),'a.pdf'),/PDF/);
  assert.throws(()=>imp.readSheets(Buffer.alloc(3*1024*1024,65),'to.csv'),/2 MB/);
});
test('CSV: tự nhận bảng mã Windows-1258 và dấu ngoặc kép',()=>{
  const rows=imp.parseCsv('"Lạm phát, chi phí khác",5%\r\n"Ghi ""chú""",x\n');
  assert.deepEqual(rows,[['Lạm phát, chi phí khác','5%'],['Ghi "chú"','x']]);
  const cp1258=Buffer.from([0x48,0xe3,0x63,0x20,0x70,0x68,0xed]);// "Hăc phí" theo Windows-1258 (0xE3 = ă, 0xED = í)
  assert.equal(imp.readSheets(cp1258,'a.csv')[0].rows[0][0],'Hăc phí');
});
test('số và tháng trong tệp',()=>{
  assert.equal(imp.parseNumber('18.000.000'),18e6);assert.equal(imp.parseNumber('18,000,000 đ'),18e6);assert.equal(imp.parseNumber('3,5'),3.5);assert.equal(imp.parseNumber('1.500'),1500);
  assert.equal(imp.parsePercent('5%'),5);assert.equal(imp.parsePercent('0.05'),5);assert.equal(imp.parsePercent(8),8);
  assert.equal(imp.parseMonth('09/2031'),'2031-09');assert.equal(imp.parseMonth('1/9/2031'),'2031-09');assert.equal(imp.parseMonth('2031'),'2031-01');assert.equal(imp.parseMonth('Sep-31'),null);
});

test('kết quả AI: quy đổi đơn vị, số theo tháng, đối chiếu cột tổng, mức tăng giá lạ, tệp không phải kế hoạch',()=>{
  const output={isGoalPlan:true,goal:{name:'Học phí con',icon:'graduation-cap',expectedReturnPct:10,alreadySaved:50},baseYear:2026,contingencyPct:15,amountUnit:1000000,
    rates:[{id:'lạm-phát',label:'Lạm phát',pct:5,kind:'general'}],
    stages:[{name:'Tiểu học',startYear:2031,startMonth:9,years:5,fileTotalPerYear:37,items:[{name:'Học phí',amount:0},{name:'Học thêm',amount:1.5,per:'month',rateId:'lạm-phát'},{name:'Bán trú',amount:12,rateId:'lam-phat'},{name:'Khác',amount:7,rateId:'khong-co'}]},
      {name:'THCS',startYear:2036,startMonth:9,years:4,fileTotalPerYear:60,items:[{name:'Học thêm',amount:30,rateId:'lam-phat'}]}],
    params:[{label:'Năm sinh',value:'2025'}],warnings:['Giả định tháng 9']};
  const draft=imp.draftFromAi(output),mapped=imp.mapRates(draft,{steps:[{from:2026,rate:5}],indices:[]}),bd=goals.cleanBreakdown(mapped.breakdown,{indices:[]});
  assert.equal(draft.goal.initialAmount,50e6);assert.equal(draft.goal.annualRate,10);assert.equal(draft.goal.icon,'graduation-cap');
  assert.deepEqual(bd.stages[0].items.map(item=>[item.name,item.amount,item.rate]),[['Học thêm',18e6,G],['Bán trú',12e6,G],['Khác',7e6,G]],'bỏ khoản 0, tháng × 12, mức lạ → lạm phát chung');
  assert.deepEqual(mapped.warnings,[],'5% khớp Cài đặt: không báo chênh');
  assert.ok(draft.warnings.some(text=>/THCS.*khác cột tổng/.test(text)),'THCS 30 ≠ 60');
  assert.ok(!draft.warnings.some(text=>/Tiểu học.*khác cột tổng/.test(text)),'Tiểu học 18+12+7 = 37 khớp');
  assert.ok(draft.warnings.some(text=>/khong-co/.test(text)));
  assert.throws(()=>imp.draftFromAi({isGoalPlan:false,reason:'Đây là sao kê ngân hàng'}),error=>error.status===422&&/sao kê/.test(error.message));
});

test('nhập tệp: theo mẫu thì không gọi AI; không theo mẫu và chưa cấu hình AI thì báo rõ',async()=>{
  const csv=goals.rowsToCsv(goals.breakdownToRows({name:'Mua xe',annualRate:6,initialAmount:0},goals.BREAKDOWN_SAMPLE,GROWTH));
  const result=await imp.importGoalFile({input:{fileName:'mau.csv',data:Buffer.from(csv).toString('base64')},config:{enabled:false},user:'u',today:'2026-11-18',growth:GROWTH});
  assert.deepEqual(result.newIndices,[]);assert.ok(result.breakdown.stages.every(stage=>stage.items.every(item=>item.rate===G)));
  assert.equal(result.method,'template');assert.equal(result.breakdown.source.method,'template');assert.equal(result.fields.targetDate,'2031-06-01');
  await assert.rejects(imp.importGoalFile({input:{fileName:'x.csv',data:Buffer.from('Cấp học,Học phí\nTiểu học,10\n').toString('base64')},config:{enabled:false},user:'u',today:'2026-11-18'}),error=>error.code==='ai_disabled'&&error.status===422);
  await assert.rejects(imp.importGoalFile({input:{fileName:'x.csv',data:Buffer.from('Cấp học,Học phí\nTiểu học,10\n').toString('base64'),useAi:false},config:{enabled:true},user:'u',today:'2026-11-18'}),error=>error.code==='needs_ai');
});

test('ghi chú giả định: dòng là thông số tính (năm gốc, dự phòng, lãi, % tăng giá, đã tích lũy) bị bỏ, chỉ giữ ghi chú thật',()=>{
  const calc=['Năm gốc (giá hôm nay)','Lạm phát học thêm, ăn uống, chi phí khác (%/năm)','Tăng học phí đại học (%/năm)','Dự phòng phát sinh (% trên tổng)','Lãi suất đầu tư kỳ vọng (%/năm)','Đã tích lũy cho mục tiêu này (triệu đồng)'];
  const notes=['Năm sinh của con','Năm vào lớp 1','Năm vào đại học','Loại trường'];
  for(const label of calc)assert.equal(goals.isCalcParam(label),true,label);
  for(const label of notes)assert.equal(goals.isCalcParam(label),false,label);
  const bd=goals.cleanBreakdown({...education(),params:[...calc,...notes].map(label=>({label,value:'x'}))});
  assert.deepEqual(bd.params.map(param=>param.label),notes);
  const rows=goals.breakdownToRows({name:'Học phí'},{...bd,params:[{label:'Năm gốc (giá hôm nay)',value:'2026'},{label:'Năm sinh của con',value:'2025'}]},GROWTH);
  assert.deepEqual(rows.filter(row=>row[0]==='Giả định').map(row=>row[1]),['Năm sinh của con'],'CSV không ghi lại dòng thông số chết');
});
