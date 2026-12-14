// Chạy: cd WalletUIClone && node --test test/health-tiers.test.js
// Số tháng sống được: bất động sản đánh dấu "Nhà đang ở" (cờ residence trong thiết lập đầu tư) và tài sản cố định đặt theo tên chỉ tính vào nhóm 3.
const test=require('node:test');
const assert=require('node:assert/strict');
const health=require('../health');
const invest=require('../invest');
const config=require('../health-config.json');

const account=(id,name,balance,notes='')=>({id:String(id),name,balance,notes,typeLabel:'defaultAsset',type:'asset',active:true,includeNetWorth:true});
const home=residence=>`[WALLET_INVEST]${JSON.stringify(residence?{kind:'realEstate',residence:true}:{kind:'realEstate'})}`;
function build(residence){
  const assets=[account(1,'VCB',100_000_000),account(2,'Nhà B12',4_000_000_000,home(residence)),account(3,'Đất Long An',1_000_000_000,home(false))];
  const transactions=[{id:'1',type:'withdrawal',date:'2026-10-05T00:00:00+07:00',amount:50_000_000,sourceId:'1',destinationId:'99',category:'Ăn uống',description:'x',tags:[]}];
  return health.buildHealth({today:'2026-11-17',config,assets,liabilities:[],transactions,budgets:null,prices:{}});
}

test('nhà đánh dấu "nhà đang ở" rời nhóm 2, vẫn trong nhóm 3; bỏ đánh dấu (cho thuê) thì về nhóm 2; đất đầu tư giữ ở nhóm 2',()=>{
  const rented=build(false).runway.now,living=build(true).runway.now;
  assert.equal(rented.tier2-living.tier2,4_000_000_000);
  assert.equal(living.tier3,rented.tier3,'nhóm 3 không đổi');
  assert.equal(living.tier2,living.tier1+1_000_000_000,'đất Long An vẫn ở nhóm 2');
});

test('cờ nhà đang ở đi cùng bất động sản ở trang Đầu tư; cấu hình không còn gắn cứng tên nhà',()=>{
  const holdings=invest.buildInvestments({accounts:[account(2,'Nhà B12',4e9,home(true)),account(3,'Đất Long An',1e9,home(false))],transactions:[],prices:{},today:'2026-11-17',config});
  assert.deepEqual(holdings.realEstate.map(item=>[item.name,item.residence]),[['Nhà B12',true],['Đất Long An',false]]);
  assert.ok(!config.accountGroups.fixed.includes('Nhà B12'));
  assert.equal(config.savingsRateTarget,50);
});
