'use strict';
// Khoản định kỳ ghi trước hạn không bị nhắc quá hạn nữa (bills.settleBill), mà kỳ chưa trả thật vẫn được nhắc.
// Firefly (6.7.x) chỉ coi giao dịch gắn hóa đơn là trả cho các kỳ đến hạn TRƯỚC ngày giao dịch, và chỉ nhìn trong tháng đang xem:
// ghi 28/12 cho kỳ 02/01 thì sang tháng 1 Firefly vẫn báo "kỳ tới 02/01", Sắp tới và popup nhắc quá hạn cả tháng.
// Số liệu, tên trong test đều là giả.
const test=require('node:test');
const assert=require('node:assert/strict');
const billsLib=require('../bills');
const upcoming=require('../upcoming');

const marker=(bill,due)=>`[WALLET_BILL_RUN]${JSON.stringify({bill,due})}`;
const month=value=>({start:`${value}-01`,end:new Date(Date.UTC(Number(value.slice(0,4)),Number(value.slice(5,7)),0)).toISOString().slice(0,10)});
// Hóa đơn chi hằng tháng, như getBills dựng từ Firefly; nextDate là "kỳ tới" Firefly báo.
const electric=(nextDate,day='02')=>({id:'7',name:'Tiền điện',active:true,date:`2026-01-${day}`,repeatFreq:'monthly',skip:0,endDate:null,nextDate,amountMin:8e5,amountMax:8e5,amountAvg:8e5,rule:null,paidDates:[],paid:false});
const paidTxn=(id,date,extra={})=>({id,journalId:id,date:`${date}T09:00:00+07:00`,billId:'7',notes:'',...extra});
const settle=(row,transactions,value)=>({...row,...billsLib.settleBill(row,transactions,month(value))});
const overdue=(rows,today)=>upcoming.build({today,days:30,bills:rows}).summary.overdue;

test('tái hiện lỗi: ghi 28/12 cho kỳ 02/01, sang tháng 1 không còn bị nhắc quá hạn',()=>{
  const firefly=electric('2027-01-02'),transactions=[paidTxn('41','2026-12-03'),paidTxn('42','2026-12-28')];
  assert.equal(overdue([firefly],'2027-01-10'),1,'chỉ theo Firefly thì kỳ 02/01 bị tính quá hạn');
  const row=settle(firefly,transactions,'2027-01');
  assert.equal(row.nextDate,'2027-02-02');
  assert.deepEqual(row.paidDates,[{date:'2026-12-28',due:'2027-01-02',transactionId:'42',journalId:'42'}]);
  assert.equal(overdue([row],'2027-01-10'),0);
  assert.deepEqual(upcoming.billItems([row],'2027-01-10','2027-02-28').map(item=>item.date),['2027-02-02']);
});

test('ghi trước hạn trong cùng tháng: hạn 30/12, ghi 27/12',()=>{
  const row=settle(electric('2026-12-30','30'),[paidTxn('51','2026-11-30'),paidTxn('52','2026-12-27')],'2026-12');
  assert.equal(row.nextDate,'2027-01-30');
  assert.deepEqual(row.paidDates.map(item=>[item.date,item.due]),[['2026-12-27','2026-12-30']]);
  assert.equal(overdue([row],'2026-12-31'),0);
});

test('ghi trước hai kỳ liền: cả hai kỳ đều coi là đã trả',()=>{
  const row=settle(electric('2026-12-30','30'),[paidTxn('51','2026-11-30'),paidTxn('52','2026-12-26'),paidTxn('53','2026-12-27')],'2026-12');
  assert.equal(row.nextDate,'2027-02-28','kỳ 30 co lại thành ngày cuối tháng 2');
  assert.deepEqual(row.paidDates.map(item=>item.due),['2026-12-30','2027-01-30']);
  assert.deepEqual(upcoming.billItems([row],'2026-12-27','2027-03-15').map(item=>item.date),['2027-02-28']);
});

test('trả muộn vài ngày vẫn tính cho kỳ vừa qua, không ăn sang kỳ sau',()=>{
  // Hạn 02/01, trả 05/01: Firefly đã báo kỳ tới 02/02; kỳ 02/02 vẫn phải được nhắc.
  const row=settle(electric('2027-02-02'),[paidTxn('41','2026-12-02'),paidTxn('61','2027-01-05')],'2027-01');
  assert.equal(row.nextDate,'2027-02-02');
  assert.deepEqual(row.paidDates.map(item=>[item.date,item.due]),[['2027-01-05','2027-01-02']]);
});

test('kỳ chưa trả thật vẫn bị nhắc quá hạn',()=>{
  const row=settle(electric('2027-01-02'),[paidTxn('41','2026-12-03')],'2027-01');
  assert.equal(row.nextDate,'2027-01-02');
  assert.deepEqual(row.paidDates,[]);
  assert.equal(overdue([row],'2027-01-10'),1);
});

test('trả kỳ trước muộn lâu rồi mới ghi trước kỳ này: khoản ghi gần hạn kỳ tới tính cho kỳ tới',()=>{
  // Kỳ 02/12 không có khoản nào; ghi 30/12 (cách 02/12 đã 28 ngày, quá nửa chu kỳ) nên là ghi trước cho kỳ 02/01.
  const row=settle(electric('2027-01-02'),[paidTxn('71','2026-12-30')],'2027-01');
  assert.equal(row.nextDate,'2027-02-02');
});

test('khoản thu có dấu kỳ, ghi từ tháng trước: sang tháng sau không nhắc lại',()=>{
  const salary={...electric('2027-01-01','01'),id:'2',name:'Lương',rule:{auto:true,direction:'income',amount:4e6}};
  const transactions=[{id:'81',journalId:'81',date:'2026-12-29T10:00:00+07:00',billId:null,notes:marker('2','2027-01-01')}];
  const row=settle(salary,transactions,'2027-01');
  assert.equal(row.nextDate,'2027-02-01');
  assert.deepEqual(row.paidDates,[{date:'2026-12-29',due:'2027-01-01',transactionId:'81',journalId:'81'}]);
  assert.equal(upcoming.build({today:'2027-01-05',days:30,bills:[row]}).summary.overdue,0);
});

test('dấu kỳ thắng cách đoán theo ngày: ghi 05/01 có dấu kỳ 02/02 là trả trước kỳ 02/02',()=>{
  const row=settle(electric('2027-01-02'),[paidTxn('41','2026-12-02'),paidTxn('91','2027-01-05',{notes:marker('7','2027-02-02')})],'2027-01');
  assert.equal(row.nextDate,'2027-01-02','kỳ 02/01 chưa ai trả nên vẫn là kỳ tới');
  assert.deepEqual(row.paidDates.map(item=>item.due),['2027-02-02']);
});

test('billPayments: chỉ lấy giao dịch của đúng hóa đơn, không đếm trùng',()=>{
  const list=billsLib.billPayments('7',[paidTxn('1','2026-12-01'),paidTxn('1','2026-12-01'),{...paidTxn('2','2026-12-02'),billId:'8'},{id:'3',journalId:'3',date:'2026-12-03',billId:null,notes:marker('7','2026-12-05')}]);
  assert.deepEqual(list.map(item=>[item.journalId,item.due||null]),[['1',null],['3','2026-12-05']]);
});

test('periodMonths: tuần tính 1 tháng, năm 12, bỏ qua kỳ nhân lên nhưng không quá 12',()=>{
  assert.deepEqual([['weekly',0],['monthly',0],['quarterly',0],['monthly',2],['yearly',0],['yearly',1]].map(([freq,skip])=>billsLib.periodMonths(freq,skip)),[1,1,3,3,12,12]);
});
