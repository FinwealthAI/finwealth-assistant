'use strict';
// Ghi tay trước hạn một kỳ của hóa đơn thu/đầu tư: hiện ngày ghi thật, kỳ đó coi là đã trả (không nhắc lại ở Sắp tới).
const test=require('node:test');
const assert=require('node:assert/strict');
const billsLib=require('../bills');
const upcoming=require('../upcoming');

const marker=(bill,due)=>`[WALLET_BILL_RUN]${JSON.stringify({bill,due})}`;

test('paidRuns trả ngày giao dịch và kỳ đã trả',()=>{
  const runs=billsLib.paidRuns('2',[{id:'9',journalId:'9',date:'2026-11-27T09:59:00+07:00',notes:marker('2','2026-11-30')}],'2026-11-01','2026-11-30');
  assert.deepEqual(runs,[{date:'2026-11-27',due:'2026-11-30',transactionId:'9',journalId:'9'}]);
});

test('Sắp tới bỏ kỳ đã ghi trước hạn',()=>{
  const row={id:'2',name:'Lương',active:true,date:'2026-01-30',repeatFreq:'monthly',skip:0,nextDate:'2026-12-30',amountMin:4e6,amountMax:4e6,
    rule:{auto:true,direction:'income',amount:4e6},paidDates:[{date:'2026-11-27',due:'2026-11-30'}]};
  const dates=upcoming.billItems([row],'2026-11-27','2027-01-31').map(item=>item.date);
  assert.deepEqual(dates,['2026-12-30','2027-01-30']);
});
