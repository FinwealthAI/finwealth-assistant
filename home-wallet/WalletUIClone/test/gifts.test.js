// Chạy: cd WalletUIClone && node --test test/gifts.test.js
// Sổ hiếu hỉ: đọc danh sách theo mẫu chuẩn, ghép diễn giải giao dịch với người trong sổ, trạng thái đáp lễ và gợi ý. Mọi tên ở đây là tên giả.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');
const os=require('os');
const path=require('path');
const gifts=require('../gifts');
const goalImport=require('../goal-import');
const {openDatabase}=require('../db');

test('mẫu chuẩn: tệp mẫu đọc lại đúng; số đồng, vàng theo chỉ, tên gọi khác, cảnh báo số thiếu đơn vị và dòng thiếu tên',()=>{
  const parsed=gifts.parseGuestSheets(goalImport.readSheets(Buffer.from(gifts.templateCsv()),'mau.csv'));
  assert.equal(parsed.people.length,3);
  assert.deepEqual(parsed.people.map(person=>[person.group,person.name,person.cash,person.gold,person.attendees]),[['Nội','Cô Ba',2_000_000,0,2],['Bạn ĐH','An',500_000,0,null],['Ngoại','Dì Tư',0,1,1]]);
  assert.deepEqual(parsed.people[1].aliases,['An UEL','Anh An']);assert.equal(parsed.people[1].org,'UEL');
  assert.deepEqual(parsed.totals,{people:3,cash:2_500_000,gold:1,givers:3});
  const sheets=[{name:'Bạn bè',rows:[['','Bảng khách'],['Nhóm','Tên','Tiền mừng (đồng)','Vàng (chỉ)'],['Ban ĐH','Bình','1.000.000',''],['Ban ĐH','Cường','500',''],['','','300000',''],['Ban ĐH','Dũng','năm trăm',''],['TN_Cấp 2','Bình','700,000',''],['Ngoại','Dì Năm','','0,5']]},{name:'Ghi chú',rows:[['Việc cần làm']]}];
  const out=gifts.parseGuestSheets(sheets);
  assert.equal(out.people.length,5);
  assert.equal(out.people.find(person=>person.name==='Dì Năm').gold,0.5);
  assert.equal(out.people.find(person=>person.name==='Bình'&&person.group==='TN_Cấp 2').cash,700_000);
  assert.ok(out.warnings.some(text=>/Cường.*nhỏ bất thường/.test(text)),'500 không có đơn vị: nhắc ghi đủ số đồng');
  assert.ok(out.warnings.some(text=>/thiếu tên/.test(text)));
  assert.ok(out.warnings.some(text=>/Dũng.*không phải số đồng/.test(text)));
  assert.deepEqual(out.duplicates,[{name:'Bình',groups:['Ban ĐH','TN_Cấp 2']}],'trùng tên ở hai nhóm vẫn là hai người');
  assert.equal(out.sheets.find(sheet=>sheet.name==='Ghi chú').skipped,true);
});

const PEOPLE=[{id:1,name:'Tiên',aliases:[]},{id:2,name:'Tiến',group:'Ban ĐH',aliases:[]},{id:3,name:'Tiến',group:'TN_Cấp 2',aliases:[]},{id:4,name:'Phú',aliases:[]},{id:5,name:'Đậu',aliases:[]},{id:6,name:'Gia đình Nhật',aliases:['Nhật']},{id:7,name:'Tuyền',aliases:[]}];
const txn=(description,extra={})=>({id:'1',journalId:'1',profileId:'bich',date:'2022-05-01',amount:500_000,description,...extra});
const match=description=>gifts.matchCandidates([txn(description)],PEOPLE)[0];

test('ghép diễn giải: trùng tên hai nhóm hỏi chọn, "X và Y", lỗi gõ, phân biệt dấu, chi phí đi, không khớp',()=>{
  assert.deepEqual([match('Đám cưới Tiến').class,match('Đám cưới Tiến').parts[0].people],['ambiguous',[2,3]]);
  assert.deepEqual([match('Đám cưới Tiên').class,match('Đám cưới Tiên').personIds],['sure',[1]],'Tiên không lẫn với Tiến');
  assert.deepEqual(gifts.matchCandidates([txn('Tân gia c Hương')],[{id:1,name:'Chị Hương',aliases:['Hương']},{id:2,name:'Hường',aliases:[]}])[0].personIds,[1],'khác dấu không ghép');
  assert.deepEqual(gifts.matchCandidates([txn('Tan gia sy')],[{id:3,name:'Sỹ',aliases:[]}])[0].personIds,[3],'gõ không dấu vẫn ghép');
  const more=[{id:11,name:'Dì Thảo',aliases:[]},{id:12,name:'Phú (NTMK)',aliases:['Phú']},{id:13,name:'GĐ Chị Hoa',aliases:['Chị Hoa','Hoa']},{id:14,name:'Long',aliases:[]}];
  assert.deepEqual(gifts.matchCandidates([txn('Đi đám cưới')],more)[0].personIds,[],'không lấy chữ đứng trước từ khóa làm tên');
  assert.deepEqual(gifts.matchCandidates([txn('Phụ đám giỗ')],more)[0].personIds,[],'"Phụ" không phải "Phú"');
  assert.deepEqual(gifts.matchCandidates([txn('Trả nợ đám cưới chú Hoà')],more)[0].personIds,[],'"Hoà" không phải "Hoa"');
  assert.deepEqual(gifts.matchCandidates([txn('Sâm quà tân gia Dì')],more)[0].personIds,[],'một chữ xưng hô không phải tên');
  assert.deepEqual(gifts.matchCandidates([txn('Tiền đám cưới Long SN')],more)[0].personIds,[14],'tên kèm chữ phụ phía sau vẫn ghép');
  assert.deepEqual(gifts.matchCandidates([txn('Đám giỗ nhà bác Hai')],[{id:15,name:'Hải',aliases:[]}])[0].personIds,[],'câu có dấu: "Hai" không phải "Hải"');
  const couple=match('Đám cưới Phú và Phi');assert.equal(couple.class,'sure');assert.deepEqual(couple.personIds,[4]);assert.deepEqual(couple.parts.map(part=>part.name),['Phú','Phi']);
  assert.deepEqual(match('Đán cưới Đậu').personIds,[5],'lỗi gõ "Đán cưới"');
  assert.deepEqual(match('Đám cưới bạn Nhật').personIds,[6],'tên gọi khác của hộ');
  assert.equal(match('Đi grab đám cưới Tuyền').suggestedKind,'chi_phi_di');
  assert.equal(match('Đám cưới Tuyền').suggestedKind,'mung');
  assert.equal(match('Đám cưới Hoa').class,'none');
  assert.equal(gifts.isGiftTransaction({type:'withdrawal',description:'Ăn trưa',category:'Lễ nghĩa',subcategory:'Weddings'}),true);
  assert.equal(gifts.isGiftTransaction({type:'withdrawal',description:'Ăn trưa',category:'Ăn tiệm'}),false);
  assert.equal(gifts.isGiftTransaction({type:'withdrawal',description:'Nhà vợ ăn cuối năm',category:'Lễ nghĩa'}),false,'"cuối" không phải "cưới"');
  assert.equal(gifts.isGiftTransaction({type:'withdrawal',description:'dam cuoi Tuan',category:'Lễ nghĩa'}),true,'gõ không dấu vẫn nhận');
  assert.equal(gifts.isGiftTransaction({type:'withdrawal',description:'Ăn kỉ niệm ngày cưới',category:'Tình yêu'}),false,'kỉ niệm ngày cưới của mình');
  // Dịp của chính nhà mình nằm ở hạng mục theo đối tượng: không phải tiền đi đám.
  assert.equal(gifts.isGiftTransaction({type:'withdrawal',description:'Cọc chụp hình cưới',category:'Tình yêu',subcategory:'Đám cưới'}),false);
  assert.equal(gifts.isGiftTransaction({type:'withdrawal',description:'Đãi tiệc thôi nôi bé Bin',category:'Con cái'}),false);
  assert.equal(gifts.isGiftTransaction({type:'withdrawal',description:'Cho ba Tư đi đám cưới',category:'Phụng dưỡng ba mẹ'}),false);
  // Xe, đồ, trang điểm đi đám người khác đã ở Đi lại / Trang phục: không phải tiền đi, không đưa vào ghép.
  assert.equal(gifts.isGiftTransaction({type:'withdrawal',description:'Grab đám cưới Duy',category:'Đi lại',subcategory:'Taxi/thuê xe'}),false);
  assert.equal(gifts.isGiftTransaction({type:'withdrawal',description:'Make up đám cưới Duy',category:'Trang phục',subcategory:'Làm đẹp'}),false);
  assert.equal(gifts.isGiftTransaction({type:'withdrawal',description:'Đám cưới Tuấn',category:''}),true,'chưa có hạng mục: vẫn đưa vào');
  // Mọi dịp hiếu hỉ, không chỉ đám cưới.
  for(const [description,kind] of [['Viếng đám tang ba anh Hùng','tang'],['Phúng điếu bác Tư','tang'],['Mừng thôi nôi bé Na','thoi_noi'],['Đầy tháng con chị Lan','day_thang'],['Tân gia nhà Bình','tan_gia'],['Mừng thọ ông Năm','mung_tho'],['Đám hỏi Cường','hoi'],['Đám giỗ bác Ba','gio']]){
    assert.equal(gifts.isGiftTransaction({type:'withdrawal',description,category:'Lễ nghĩa'}),true,description);
    assert.equal(gifts.namesInDescription(description).kind,kind,description);
  }
  assert.equal(gifts.isGiftTransaction({type:'withdrawal',description:'Thăm hỏi sức khỏe',category:''}),false,'"hỏi" đứng một mình không phải đám hỏi');
  assert.deepEqual(gifts.namesInDescription('Phúng điếu bác Tư').parts,['tu']);
  assert.deepEqual(gifts.namesInDescription('Nhà vợ ăn cuối năm, đám cưới Tuấn').parts,['tuan'],'bỏ "ăn cuối", lấy "đám cưới"');
  assert.equal(gifts.namesInDescription('Thăm hỏi đám tang bác Ba').kind,'tang');
  assert.deepEqual(gifts.namesInDescription('Gửi phúng điếu ba vợ chú Thạnh').parts,['thanh']);
  assert.deepEqual(gifts.namesInDescription('Đám tang nội vợ Duy').parts,['duy']);
  assert.deepEqual(gifts.lookupDescription([{id:1,name:'Tiên',aliases:[]},{id:2,name:'Tiến',aliases:[]}],'Đám cưới Tiên').map(row=>row.id),[1]);
  assert.deepEqual(gifts.findPeople([{id:2,name:'Tiến',group:'Ban ĐH',aliases:[]},{id:3,name:'Tiến',group:'TN_Cấp 2',aliases:[]}],'tien','cap 2').map(row=>row.id),[3]);
});

test('trạng thái đáp lễ và gợi ý: tiền tính trượt giá làm tròn 100.000, vàng cùng số chỉ theo giá hôm nay, chi phí đi không tính, liên kết treo được báo',()=>{
  const people=[{id:1,name:'An',groupLabel:'Bạn ĐH',aliases:[]},{id:2,name:'Bình',groupLabel:'Nội',aliases:[]},{id:3,name:'Cường',groupLabel:'Bạn ĐH',aliases:[]},{id:4,name:'Dũng',groupLabel:'Bạn ĐH',aliases:[]},{id:5,name:'Em',groupLabel:'',aliases:[]},{id:6,name:'Phong',groupLabel:'',aliases:[]}];
  const events=[{id:10,kind:'cuoi',title:'Đám cưới',date:'2019-12'}];
  const received=[{personId:1,eventId:10,cash:500_000,gold:0,attendees:2},{personId:2,eventId:10,cash:0,gold:1,attendees:null},{personId:3,eventId:10,cash:500_000,gold:0},{personId:4,eventId:10,cash:1_000_000,gold:0}];
  const transactions=[{id:'t1',journalId:'1',profileId:'bich',date:'2022-03-05',amount:500_000,description:'Đám cưới Cường'},{id:'t2',journalId:'2',profileId:'bich',date:'2018-04-01',amount:1_000_000,description:'Đám cưới Dũng'},{id:'t3',journalId:'3',profileId:'giang',date:'2023-01-01',amount:800_000,description:'Đám cưới Em'},{id:'t4',journalId:'4',profileId:'bich',date:'2022-03-05',amount:200_000,description:'Đi grab đám cưới Cường'}];
  const links=[{personId:3,profileId:'bich',journalId:'1',kind:'mung'},{personId:3,profileId:'bich',journalId:'4',kind:'chi_phi_di'},{personId:4,profileId:'bich',journalId:'2',kind:'mung'},{personId:5,profileId:'giang',journalId:'3',kind:'mung'},{personId:6,profileId:'bich',journalId:'999',kind:'mung'}];
  const view=gifts.bookView({people,events,received,links,transactions,today:'2026-11-19',gold:{price:90_000_000,history:[['2019-12-01',42_000_000],['2026-11-18',90_000_000]]},inflationSteps:[{from:2019,rate:4}]});
  const row=name=>view.people.find(item=>item.name===name);
  assert.equal(row('An').status,'chua_dap_le');
  assert.equal(row('An').suggestion.from,500_000);
  assert.ok(row('An').suggestion.to>=600_000&&row('An').suggestion.to%100_000===0,'500.000 sau gần 7 năm lạm phát 4%/năm, làm tròn lên 100.000');
  assert.equal(row('An').suggestion.companions,1);
  assert.equal(row('Bình').received[0].goldValueThen,4_200_000,'giá ngày cưới');
  assert.equal(row('Bình').suggestion.gold,1);assert.equal(row('Bình').suggestion.goldValueToday,9_000_000);
  assert.deepEqual([row('Cường').status,row('Cường').compare,row('Cường').givenTotal],['da_dap_le','tuong_duong',500_000],'khoản đi xe không cộng vào số đã mừng');
  assert.equal(row('Dũng').status,'minh_di_truoc');
  // Cán cân hai chiều cho mọi trạng thái có cả hai chiều (kể cả mình đi trước).
  assert.deepEqual(row('Dũng').balance,{diff:0,level:'equal'});
  assert.deepEqual(row('Cường').balance,{diff:0,level:'equal'});
  assert.equal(row('An').balance,null,'chưa đi lại thì không có cán cân');
  assert.equal(row('Em').balance,null,'họ chưa đi nhà mình thì không có cán cân');
  const more=gifts.bookView({people,events,received,links:[{personId:4,profileId:'bich',journalId:'2',kind:'mung'},{personId:4,profileId:'bich',journalId:'1',kind:'mung'},{personId:1,profileId:'giang',journalId:'3',kind:'mung'}],transactions:transactions.map(item=>item.id==='t3'?{...item,profileId:'giang',amount:200_000}:item),today:'2026-11-19',gold:null,inflationSteps:[]});
  assert.deepEqual(more.people.find(item=>item.name==='Dũng').balance,{diff:500_000,level:'more'});
  assert.deepEqual(more.people.find(item=>item.name==='An').balance,{diff:-300_000,level:'less'});
  assert.equal(row('Em').status,'chi_minh_di');
  assert.deepEqual(view.missingLinks.map(item=>item.name),['Phong']);
  const shared=gifts.bookView({people,events,received,links:[{personId:1,profileId:'bich',journalId:'1',kind:'mung'},{personId:2,profileId:'bich',journalId:'1',kind:'mung'}],transactions,today:'2026-11-19',gold:null,inflationSteps:[]});
  assert.deepEqual(shared.people.filter(row=>row.givenCount).map(row=>[row.name,row.givenTotal,row.given[0].sharedWith.length]),[['An',250_000,1],['Bình',250_000,1]],'khoản chung hai người: mỗi người một nửa');
  assert.equal(view.summary.chuaDapLe,2);
  const noGold=gifts.bookView({people,events,received,links:[],transactions:[],today:'2026-11-19',gold:null,inflationSteps:[]});
  assert.equal(noGold.people.find(item=>item.name==='Bình').suggestion.goldPriceMissing,true,'thiếu giá vàng: vẫn gợi ý số chỉ');
  assert.equal(noGold.people.find(item=>item.name==='An').suggestion.to,500_000,'không có mốc lạm phát thì giữ đúng số họ mừng');
});

test('khoản mình đã đi ghi tay (ngoài sổ thu chi): tính như đã đi, vàng theo giá lúc đi, không nhớ số thì vẫn là đã đáp lễ nhưng không so số',()=>{
  const people=[{id:1,name:'An',groupLabel:'',aliases:[]},{id:2,name:'Bình',groupLabel:'',aliases:[]},{id:3,name:'Cường',groupLabel:'',aliases:[]},{id:4,name:'Dũng',groupLabel:'',aliases:[]},{id:5,name:'Em',groupLabel:'',aliases:[]}];
  const events=[{id:10,kind:'cuoi',title:'Đám cưới',date:'2023-03'}];
  const received=[1,2,3,4].map(personId=>({personId,eventId:10,cash:1_000_000,gold:0,attendees:null}));
  const transactions=[{id:'t1',journalId:'1',profileId:'bich',date:'2024-08-01',amount:500_000,description:'Đám cưới Cường'}];
  const manual=[
    {id:1,personId:1,date:null,cash:0,gold:0,known:false,reason:'truoc_so',note:''},
    {id:2,personId:2,date:'2024',cash:0,gold:1,known:true,reason:'ngoai_so',note:'vàng nhà'},
    {id:3,personId:3,date:'2019-05',cash:600_000,gold:0,known:true,reason:'truoc_so',note:''},
    {id:4,personId:4,date:'2018',cash:0,gold:0,known:false,reason:'truoc_so',note:''},
    {id:5,personId:5,date:'2022-01-02',cash:300_000,gold:0,known:true,reason:'khac',note:''}
  ];
  const view=gifts.bookView({people,events,received,links:[{personId:3,profileId:'bich',journalId:'1',kind:'mung'}],manual,transactions,today:'2026-11-20',
    gold:{price:90_000_000,history:[['2023-01-01',60_000_000],['2024-06-01',80_000_000]]},inflationSteps:[]});
  const row=name=>view.people.find(item=>item.name===name);
  assert.deepEqual([row('An').status,row('An').compare,row('An').balance,row('An').givenTotal,row('An').givenUnknown],['da_dap_le',null,null,0,1],'không nhớ số, không nhớ ngày: đã đáp lễ, không so');
  assert.deepEqual([row('Bình').status,row('Bình').givenTotal,row('Bình').givenGold,row('Bình').givenCash,row('Bình').compare],['da_dap_le',8_000_000,1,0,'cao_hon'],'1 chỉ năm 2024 quy theo giá giữa năm 2024');
  assert.equal(row('Bình').given[0].goldValueThen,8_000_000);assert.equal(row('Bình').given[0].reasonLabel,gifts.MANUAL_REASONS.ngoai_so);
  assert.deepEqual([row('Cường').status,row('Cường').givenTotal,row('Cường').givenCount,row('Cường').given.map(item=>item.manual?'tay':'so')],['minh_di_truoc',1_100_000,2,['tay','so']],'ghi tay năm 2019 + khoản trong sổ 2024: xếp theo ngày, mình đi trước');
  assert.deepEqual(row('Cường').balance,{diff:100_000,level:'equal'});
  assert.equal(row('Dũng').status,'minh_di_truoc','không nhớ số nhưng nhớ năm trước dịp của nhà mình');
  assert.equal(row('Em').status,'chi_minh_di');
  assert.deepEqual([row('Cường').givenLedger,row('Cường').givenManual],[500_000,600_000],'tách khoản theo sổ thu chi và khoản ghi tay');
  assert.deepEqual([view.summary.givenLedger,view.summary.givenManual],[500_000,8_000_000+600_000+300_000]);
  assert.equal(view.summary.manualCount,5);assert.equal(view.summary.givenTotal,0+8_000_000+1_100_000+0+300_000);
  assert.equal(view.summary.chuaDapLe,0);
});

test('lưu trữ: nhập lại cùng người/dịp không sinh bản trùng; xóa người xóa luôn khoản nhận và liên kết',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-gifts-'));
  try{
    const store=openDatabase(path.join(dir,'t.db'));
    for(let round=0;round<2;round++){
      const event=store.saveGiftEvent('family',{kind:'cuoi',title:'Đám cưới',date:'2019-12'});
      const id=store.upsertGiftPerson('family',{name:'An',groupLabel:'Bạn ĐH'});
      store.upsertGiftReceived(id,event,{cash:500_000+round*100_000});
      store.upsertGiftPerson('family',{name:'An',groupLabel:'TN_Cấp 2'});
      store.linkGift({personId:id,profileId:'bich',journalId:'7'});
    }
    assert.equal(store.giftPeople('family').length,2);assert.equal(store.giftEvents('family').length,1);
    assert.deepEqual(store.giftReceived('family').map(item=>item.cash),[600_000]);assert.equal(store.giftLinks('family').length,1);
    assert.equal(store.giftPeople('other').length,0,'sổ theo nhóm');
    // Gộp người trùng: tiền mừng cùng dịp cộng dồn, liên kết chuyển sang, tên người trùng thành tên gọi khác.
    {
      const event=store.saveGiftEvent('family',{kind:'cuoi',title:'Đám cưới',date:'2019-12'});
      const right=store.upsertGiftPerson('family',{name:'Phi Bình',groupLabel:'Cựu XYZ'}),dup=store.upsertGiftPerson('family',{name:'Bình XYZ',groupLabel:'XYZ'});
      store.updateGiftPerson(dup,{...store.giftPerson(dup),aliases:['Bình đầu to']});
      store.upsertGiftReceived(right,event,{cash:300_000});store.upsertGiftReceived(dup,event,{cash:200_000});
      store.linkGift({personId:dup,profileId:'bich',journalId:'99'});store.linkGift({personId:right,profileId:'bich',journalId:'98'});
      store.saveGiftManual(dup,{date:'2018',cash:0,gold:1,known:true,reason:'ngoai_so',note:'vàng nhà'});
      assert.deepEqual(store.mergeGiftPerson(dup,right),{received:1,links:1,manual:1});
      assert.deepEqual(store.giftManual('family').map(item=>[item.personId,item.gold,item.reason]),[[right,1,'ngoai_so']],'khoản ghi tay chuyển sang người đúng');
      assert.equal(store.giftPerson(dup),null);
      assert.deepEqual(store.giftPerson(right).aliases,['Bình XYZ','Bình đầu to']);
      assert.deepEqual(store.giftReceived('family').filter(item=>item.personId===right).map(item=>item.cash),[500_000]);
      assert.deepEqual(store.giftLinks('family').filter(item=>item.personId===right).map(item=>item.journalId).sort(),['98','99']);
      assert.throws(()=>store.mergeGiftPerson(right,right));
      store.deleteGiftPerson(right);
    }
    store.deleteGiftPerson(store.giftPeople('family').find(person=>person.groupLabel==='Bạn ĐH').id);
    assert.equal(store.giftReceived('family').length,0);assert.equal(store.giftLinks('family').length,0);assert.equal(store.giftManual('family').length,0,'xóa người xóa luôn khoản ghi tay');
    // Khoản ghi tay: không nhớ số thì lưu 0; sửa/xóa phải đúng người.
    {
      const id=store.upsertGiftPerson('family',{name:'Chi',groupLabel:'Nội'}),other=store.upsertGiftPerson('family',{name:'Dung',groupLabel:'Nội'});
      const entry=store.saveGiftManual(id,{date:null,cash:900_000,gold:2,known:false,reason:'truoc_so',note:''});
      assert.deepEqual(store.giftManual('family').map(item=>[item.cash,item.gold,item.known,item.date]),[[0,0,false,null]]);
      assert.equal(store.saveGiftManual(other,{date:'2020-05',cash:300_000,gold:0,known:true,reason:'khac'},entry),0,'không sửa khoản của người khác');
      assert.equal(store.saveGiftManual(id,{date:'2020-05',cash:300_000,gold:0,known:true,reason:'khac'},entry),entry);
      assert.deepEqual(store.giftManual('family').map(item=>[item.cash,item.known,item.date]),[[300_000,true,'2020-05']]);
      assert.equal(store.deleteGiftManual(other,entry),0);assert.equal(store.deleteGiftManual(id,entry),1);
      assert.equal(store.giftManual('other').length,0);
    }
    store.close();
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
