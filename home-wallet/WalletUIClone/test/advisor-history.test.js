// Chạy: cd WalletUIClone && node --test test/advisor-history.test.js
// Kiểm thử lịch sử trò chuyện với cố vấn lưu trên server (db.js): mỗi cuộc chỉ thuộc đúng một email + một hồ sơ, người khác/hồ sơ khác không đọc, xóa, ghi thêm được.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {openDatabase}=require('../db');
const advisorLib=require('../advisor');

function tempStore(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hist-test-')),store=openDatabase(path.join(dir,'test.db'));
  return {store,close:()=>{store.close();fs.rmSync(dir,{recursive:true,force:true})}};
}
const turn=(store,{id=null,email='a@test.invalid',scopeId='primary',scopeName='Tin',question='Quỹ khẩn cấp đủ mấy tháng?',answer='Đủ 4,2 tháng.',extra={}}={})=>{
  const conversation=store.advisorConversationFor({id,email,scopeId,scopeName,title:question});
  store.appendAdvisorMessages(conversation.id,email,[{role:'user',content:question},{role:'assistant',content:answer,extra}]);
  return conversation;
};

test('lưu một lượt hỏi–đáp rồi đọc lại đúng nội dung, đúng thứ tự',()=>{
  const {store,close}=tempStore();
  try{
    const first=turn(store,{extra:{scope:'Tin'}});
    assert.equal(first.created,true);
    const second=turn(store,{id:first.id,question:'Còn nợ thẻ thì sao?',answer:'Thẻ còn 2 triệu.'});
    assert.equal(second.id,first.id);assert.equal(second.created,false);
    const found=store.advisorConversation('a@test.invalid','primary',first.id);
    assert.deepEqual(found.messages.map(item=>item.role),['user','assistant','user','assistant']);
    assert.equal(found.messages[1].content,'Đủ 4,2 tháng.');assert.deepEqual(found.messages[1].extra,{scope:'Tin'});
    const list=store.advisorConversations('a@test.invalid','primary');
    assert.equal(list.length,1);assert.equal(list[0].messages,4);assert.equal(list[0].title,'Quỹ khẩn cấp đủ mấy tháng?');
  }finally{close()}
});

test('người khác và hồ sơ khác không đọc, không ghi thêm, không xóa được cuộc của mình',()=>{
  const {store,close}=tempStore();
  try{
    const mine=turn(store);
    assert.equal(store.advisorConversation('b@test.invalid','primary',mine.id),null,'email khác');
    assert.equal(store.advisorConversation('a@test.invalid','fund',mine.id),null,'hồ sơ khác');
    assert.deepEqual(store.advisorConversations('b@test.invalid','primary'),[]);
    assert.deepEqual(store.advisorConversations('a@test.invalid','fund'),[]);
    assert.equal(store.appendAdvisorMessages(mine.id,'b@test.invalid',[{role:'user',content:'chèn'}]),0,'email khác không ghi thêm được');
    assert.equal(store.deleteAdvisorConversation('b@test.invalid',mine.id),0,'email khác không xóa được');
    assert.equal(store.advisorConversation('a@test.invalid','primary',mine.id).messages.length,2,'cuộc của chủ còn nguyên');
    // Gửi nhầm id của người khác: không dùng lại mà mở cuộc MỚI cho đúng người gửi.
    const hijack=store.advisorConversationFor({id:mine.id,email:'b@test.invalid',scopeId:'primary',scopeName:'Tin',title:'x'});
    assert.equal(hijack.created,true);assert.notEqual(hijack.id,mine.id);
    // Cùng email nhưng khác hồ sơ cũng mở cuộc mới (không trộn số liệu giữa hồ sơ/nhóm).
    const crossScope=store.advisorConversationFor({id:mine.id,email:'a@test.invalid',scopeId:'fund',scopeName:'Quỹ dự trữ',title:'x'});
    assert.equal(crossScope.created,true);assert.notEqual(crossScope.id,mine.id);
  }finally{close()}
});

test('cuộc đầy 400 tin thì tự mở cuộc mới; mỗi người giữ tối đa số cuộc cho phép',()=>{
  const {store,close}=tempStore();
  try{
    const first=store.advisorConversationFor({email:'a@test.invalid',scopeId:'primary',scopeName:'Tin',title:'đầy',maxMessages:4});
    store.appendAdvisorMessages(first.id,'a@test.invalid',[{role:'user',content:'1'},{role:'assistant',content:'2'},{role:'user',content:'3'},{role:'assistant',content:'4'}]);
    const next=store.advisorConversationFor({id:first.id,email:'a@test.invalid',scopeId:'primary',scopeName:'Tin',title:'mới',maxMessages:4});
    assert.equal(next.created,true);assert.notEqual(next.id,first.id);
    for(let index=0;index<5;index++){turn(store,{email:'c@test.invalid',question:`câu ${index}`});}
    const capped=store.advisorConversationFor({email:'c@test.invalid',scopeId:'primary',scopeName:'Tin',title:'thừa',maxConversations:3});
    store.appendAdvisorMessages(capped.id,'c@test.invalid',[{role:'user',content:'x'},{role:'assistant',content:'y'}]);
    assert.equal(store.advisorConversations('c@test.invalid','primary').length,3,'giữ 3 cuộc mới nhất');
    assert.equal(store.advisorConversations('a@test.invalid','primary').length,1,'không đụng người khác');
  }finally{close()}
});

test('xóa một cuộc, xóa toàn bộ của một email, dọn cuộc quá hạn',()=>{
  const {store,close}=tempStore();
  try{
    const a1=turn(store),a2=turn(store,{scopeId:'fund',scopeName:'Quỹ dự trữ'}),b1=turn(store,{email:'b@test.invalid'});
    assert.equal(store.deleteAdvisorConversation('a@test.invalid',a1.id),1);
    assert.equal(store.advisorConversation('a@test.invalid','primary',a1.id),null);
    assert.equal(store.deleteAdvisorConversationsOf('a@test.invalid'),1,'xóa cả cuộc ở hồ sơ khác của chính email đó');
    assert.equal(store.advisorConversation('a@test.invalid','fund',a2.id),null);
    assert.equal(store.advisorConversation('b@test.invalid','primary',b1.id).messages.length,2,'người khác còn nguyên');
    assert.equal(store.purgeAdvisorConversations(new Date(Date.now()-86400e3).toISOString()),0,'chưa quá hạn thì giữ');
    assert.equal(store.purgeAdvisorConversations(new Date(Date.now()+60e3).toISOString()),1,'quá hạn thì xóa');
    assert.deepEqual(store.advisorConversations('b@test.invalid','primary'),[]);
  }finally{close()}
});

test('cấu hình thời hạn lưu: mặc định 180 ngày, 0 là tắt hẳn, giá trị sai quay về mặc định',()=>{
  assert.deepEqual(advisorLib.loadConfig({}).history,{enabled:true,days:180});
  assert.deepEqual(advisorLib.loadConfig({ADVISOR_HISTORY_DAYS:'30'}).history,{enabled:true,days:30});
  assert.deepEqual(advisorLib.loadConfig({ADVISOR_HISTORY_DAYS:'0'}).history,{enabled:false,days:0});
  assert.deepEqual(advisorLib.loadConfig({ADVISOR_HISTORY_DAYS:'abc'}).history,{enabled:true,days:180});
  assert.deepEqual(advisorLib.loadConfig({ADVISOR_HISTORY_DAYS:'-5'}).history,{enabled:true,days:180});
});
