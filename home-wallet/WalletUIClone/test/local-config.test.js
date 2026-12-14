// Cấu hình riêng từng người (local-config.js): tệp *.local.json trong WALLET_CONFIG_DIR đè lên tệp mặc định cạnh code.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const {loadConfig,merge}=require('../local-config');
const categories=require('../categories');

test('merge: object gộp theo khóa, mảng và giá trị đơn thay hẳn',()=>{
  assert.deepEqual(merge({a:{x:1,y:2},list:[1,2],n:1},{a:{y:3,z:4},list:[9],n:2}),{a:{x:1,y:3,z:4},list:[9],n:2});
});

test('loadConfig: không có WALLET_CONFIG_DIR hoặc không có tệp riêng thì dùng đúng tệp mặc định',()=>{
  const base=JSON.parse(fs.readFileSync(path.join(__dirname,'..','health-config.json'),'utf8'));
  assert.deepEqual(loadConfig('health-config.json',{dir:''}),base);
  assert.deepEqual(loadConfig('health-config.json',{dir:fs.mkdtempSync(path.join(os.tmpdir(),'wallet-cfg-'))}),base);
});

test('loadConfig: tệp riêng đè lên mặc định (ví nguồn góp, nhóm tài khoản, luật hạng mục)',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wallet-cfg-'));
  fs.writeFileSync(path.join(dir,'health-config.local.json'),JSON.stringify({sponsorWallets:{'cash an':'An'},accountGroups:{earmarked:['quỹ du lịch']}}));
  const config=loadConfig('health-config.json',{dir});
  assert.deepEqual(config.sponsorWallets,{'cash an':'An'});
  assert.deepEqual(config.accountGroups.earmarked,['quỹ du lịch']);
  assert.ok(config.accountGroups.realEstate.length>0,'khóa khác trong accountGroups giữ nguyên');
  assert.ok(config.socialInsurance,'mục không có trong tệp riêng giữ nguyên');

  const rules=loadConfig('category-rules.json',{dir:''});
  const custom={rules:[{id:'con-an',category:'Con cái',pattern:'\\b(be an)\\b',example:'Học phí bé An'},...rules.rules]};
  fs.writeFileSync(path.join(dir,'category-rules.local.json'),JSON.stringify(custom));
  const merged=loadConfig('category-rules.json',{dir});
  assert.equal(merged.rules[0].id,'con-an');
  assert.deepEqual(merged.subcategoryRules,rules.subcategoryRules);
});

test('loadConfig: tệp riêng hỏng JSON thì báo rõ tên tệp',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wallet-cfg-'));
  fs.writeFileSync(path.join(dir,'health-config.local.json'),'{hỏng');
  assert.throws(()=>loadConfig('health-config.json',{dir}),/health-config\.local\.json/);
});

test('categories.loadRules đọc tệp riêng qua WALLET_CONFIG_DIR',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wallet-cfg-'));
  fs.writeFileSync(path.join(dir,'category-rules.local.json'),JSON.stringify({_note:'riêng'}));
  const old=process.env.WALLET_CONFIG_DIR;
  process.env.WALLET_CONFIG_DIR=dir;
  try{assert.equal(categories.loadRules()._note,'riêng')}
  finally{if(old===undefined)delete process.env.WALLET_CONFIG_DIR;else process.env.WALLET_CONFIG_DIR=old}
});
