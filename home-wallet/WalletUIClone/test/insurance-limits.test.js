// Chạy: cd WalletUIClone && node --test test/insurance-limits.test.js
// Hạn mức bảo hiểm sức khỏe tính theo NĂM HỢP ĐỒNG (mốc là ngày hiệu lực): hợp đồng gia hạn nhiều năm cùng điều khoản làm mới hạn mức mỗi năm.
const test=require('node:test');
const assert=require('node:assert/strict');
const lib=require('../insurance');

test('policyYear: năm hợp đồng chứa ngày, kẹp trong kỳ hợp đồng',()=>{
  const contract={startDate:'2025-12-01',endDate:'2027-11-30'};
  assert.deepEqual(lib.policyYear(contract,'2026-11-03'),{from:'2025-12-01',to:'2026-11-30'});
  assert.deepEqual(lib.policyYear(contract,'2026-12-01'),{from:'2026-12-01',to:'2027-11-30'});
  assert.deepEqual(lib.policyYear(contract,'2025-01-01'),{from:'2025-12-01',to:'2026-11-30'});
  assert.deepEqual(lib.policyYear(contract,'2030-01-01'),{from:'2026-12-01',to:'2027-11-30'});
  assert.deepEqual(lib.policyYear({endDate:'2030-01-01'},'2026-11-09'),{from:null,to:'2030-01-01'});
});

test('limits: hồ sơ năm trước không trừ hạn mức năm sau của cùng hợp đồng gia hạn',()=>{
  const contract={id:1,startDate:'2025-12-01',endDate:'2027-11-30'};
  const benefits=[{id:10,limitType:'pool',amount:10000000,maxCount:null,poolId:null},{id:11,limitType:'visit',amount:2000000,maxCount:null,poolId:10}];
  const claims=[
    {id:1,contractId:1,status:'approved',treatmentDate:'2026-11-03'},
    {id:2,contractId:1,status:'approved',treatmentDate:'2027-02-10'},
    {id:3,contractId:1,status:'rejected',treatmentDate:'2027-03-01'},
    {id:4,contractId:1,status:'approved',treatmentDate:'2025-11-30'}
  ];
  const lines=[{claimId:1,benefitId:11,amount:465438},{claimId:2,benefitId:11,amount:1000000},{claimId:3,benefitId:11,amount:999},{claimId:4,benefitId:11,amount:777}];
  const yearOne=lib.limits(contract,benefits,claims,lines,'2026-11-09').get(10);
  assert.equal(yearOne.usedAmount,465438);
  assert.equal(yearOne.remaining,10000000-465438);
  const yearTwo=lib.limits(contract,benefits,claims,lines,'2027-03-01').get(10);
  assert.equal(yearTwo.usedAmount,1000000);
  assert.equal(yearTwo.remaining,9000000);
});

test('limits: hợp đồng một năm giữ nguyên cách tính cả kỳ',()=>{
  const contract={id:1,startDate:'2026-10-01',endDate:'2027-09-30'};
  const benefits=[{id:10,limitType:'year',amount:3000000,maxCount:null,poolId:null}];
  const claims=[{id:1,contractId:1,status:'approved',treatmentDate:'2026-10-05'},{id:2,contractId:1,status:'partial',treatmentDate:'2027-09-30'},{id:3,contractId:1,status:'approved',treatmentDate:'2026-09-30'}];
  const lines=[{claimId:1,benefitId:10,amount:100},{claimId:2,benefitId:10,amount:200},{claimId:3,benefitId:10,amount:400}];
  assert.equal(lib.limits(contract,benefits,claims,lines,'2027-01-01').get(10).usedAmount,300);
});
