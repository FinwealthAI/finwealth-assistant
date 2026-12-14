'use strict';
// Hạn mức theo năm cho từng hạng mục (yearly:<hạng mục>) và Chi đột xuất: khoản nào vào tháng, vào năm, vào chi đột xuất.
const test=require('node:test'),assert=require('node:assert');
const b=require('../budget.js');
const tx=(id,date,amount,category)=>({id,journalId:id,type:'withdrawal',date,amount,category,description:'x'});
const groupOf=c=>c==='Bảo hiểm'?'insurance':c==='Khấu hao'?'depreciation':'living';
const list=[tx(1,'2026-01-05',500000,'Trang phục'),tx(2,'2026-01-06',12000000,'Trang phục'),tx(3,'2026-01-07',300000,'Ăn tiệm'),tx(4,'2026-01-08',2000000,'Bảo hiểm'),tx(5,'2026-01-09',15000000,'Đi lại'),tx(6,'2026-01-10',9000000,'Khấu hao')];
test('yearly categories (kể cả Bảo hiểm) ra khỏi tháng và chi đột xuất',()=>{
  const r=b.bucket({transactions:list,counted:()=>true,groupOf,parentOf:c=>c,yearly:new Set(['Trang phục','Bảo hiểm','Khấu hao'])});
  assert.deepEqual(r.yearly.map(i=>i.id),[1,2,4]);
  assert.equal(r.months.get('2026-01').total,300000);
  assert.deepEqual(r.big.map(i=>i.id),[5]);
});
test('Bảo hiểm không chọn theo năm thì không thuộc ngân sách',()=>{
  const r=b.bucket({transactions:list,counted:()=>true,groupOf,parentOf:c=>c});
  assert.deepEqual(r.big.map(i=>i.id),[2,5]);
  assert.equal(r.yearly.length,0);
  assert.equal(r.months.get('2026-01').total,800000);
});
test('scope và dự báo năm',()=>{
  assert.equal(b.parseScope('yearly:Trang phục').kind,'yearly');
  assert.equal(b.isSetting('yearly:Trang phục'),false);
  assert.equal(Math.round(b.status({limit:18e6,spent:9e6,current:true,day:183,days:365}).projected/1e6),18);
  assert.equal(b.yearlyAllowed('insurance'),true);assert.equal(b.yearlyAllowed('debt'),false);
});
