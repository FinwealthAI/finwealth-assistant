const test=require('node:test'),assert=require('node:assert/strict');
const social=require('../social'),config=require('../health-config.json');

test('BHXH: ngừng đóng sớm (stopMonth) thì ít tháng đóng hơn, tỷ lệ hưởng thấp hơn; lương hưu vẫn nhận từ tuổi nghỉ hưu',()=>{
  const person={birth:'1990-05-20',sex:'male'},salaries=[{fromMonth:'2015-01',salary:20_000_000}],today='2026-11-16';
  const full=social.compute({person,salaries,today,config}),early=social.compute({person,salaries,today,config,stopMonth:'2035-03'});
  assert.equal(early.pension.contributionMonths,(2035-2015)*12+2);
  assert.ok(early.pension.contributionMonths<full.pension.contributionMonths);
  assert.ok(early.pension.rate<full.pension.rate);
  assert.ok(early.pension.monthly<full.pension.monthly);
  assert.equal(early.pension.startDate,full.pension.startDate);
  // Ngừng trước khi đủ số năm tối thiểu: không có lương hưu, có lý do
  const tooEarly=social.compute({person,salaries,today,config,stopMonth:'2027-01'});
  assert.equal(tooEarly.pension.monthly,null);assert.ok(tooEarly.pension.reason);
  // Không có stopMonth: như cũ
  assert.deepEqual(social.compute({person,salaries,today,config,stopMonth:null}).pension,full.pension);
});
