'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('http');
const fs=require('fs');
const path=require('path');
const {createReader,maskIdentifiers}=require('../advisor-reader');
const actions=require('../advisor-actions');
const tools=require('../advisor-tools');
const mcpTools=require('../mcp-tools');
const cardLib=require('../card');
const categoriesLib=require('../categories');

const TOKEN='a'.repeat(64);
const cookie=`homewallet_session=${TOKEN}; homewallet_profile=primary`;

function startMockWallet({transactions=[],cards=[],liabilities=[],gifts=[],delayMs=0}={}){
  const writes=[];
  let nextId=900,inFlight=0,maxInFlight=0;
  const txMap=new Map(transactions.map(tx=>[String(tx.id),tx]));
  const send=(res,status,body)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(body))};
  const server=http.createServer((req,res)=>{
    let raw='';req.on('data',c=>raw+=c);
    req.on('end',async()=>{
      const url=new URL(req.url,'http://localhost');
      const body=raw?JSON.parse(raw):null;
      if(req.method!=='GET'){
        if(String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase()!=='application/json')return send(res,403,{message:'Yêu cầu ghi phải gửi dạng JSON.'});
        inFlight++;if(inFlight>maxInFlight)maxInFlight=inFlight;
        if(delayMs)await new Promise(r=>setTimeout(r,delayMs));
        inFlight--;
        writes.push({method:req.method,path:url.pathname,body});
      }
      if(url.pathname==='/api/profiles')return send(res,200,{data:{currentId:'primary',profiles:[{id:'primary',name:'Giang'}]}});
      if(url.pathname==='/api/accounts'){
        if(url.searchParams.get('type')==='liabilities')return send(res,200,{data:liabilities});
        return send(res,200,{data:[{id:'1',name:'VPB',typeLabel:'defaultAsset',balance:20e6,active:true},{id:'2',name:'VPB Lady',typeLabel:'ccAsset',balance:-2e6,active:true}]});
      }
      if(url.pathname==='/api/categories')return send(res,200,{data:[
        {name:'Ăn tiệm',types:['expense']},{name:'Con cái',types:['expense']},{name:'Đi lại',types:['expense']},
        {name:'Dịch vụ sinh hoạt',types:['expense']},{name:'Phụng dưỡng ba mẹ',types:['expense']},{name:'Sức khỏe',types:['expense']},
        {name:'Trang phục',types:['expense']},{name:'Lễ nghĩa',types:['expense']},{name:'Claim bảo hiểm',types:['income']},{name:'Chuyển nội bộ',capital:true}
      ]});
      if(url.pathname==='/api/category-taxonomy')return send(res,200,{data:{categories:[
        {name:'Ăn tiệm',children:[{name:'Cafe'}]},{name:'Con cái',children:[{name:'Sữa'}]},{name:'Đi lại',children:[{name:'Taxi/thuê xe'}]},
        {name:'Dịch vụ sinh hoạt',children:[{name:'Điện thoại di động'}]},{name:'Phụng dưỡng ba mẹ',children:[]},
        {name:'Sức khỏe',children:[{name:'Khám chữa bệnh'},{name:'Thuốc men'}]},{name:'Trang phục',children:[{name:'Làm đẹp'}]},
        {name:'Lễ nghĩa',children:[{name:'Weddings'},{name:'Biếu tặng'}]}
      ]}});
      if(url.pathname==='/api/category-rules')return send(res,200,{data:{
        parents:['Ăn tiệm','Con cái','Đi lại','Dịch vụ sinh hoạt','Phụng dưỡng ba mẹ','Sức khỏe','Trang phục','Lễ nghĩa','Claim bảo hiểm'],
        special:[],aliases:{'Blaim bảo hiểm':'Claim bảo hiểm'}
      }});
      if(url.pathname==='/api/gifts/lookup'){
        const q=(url.searchParams.get('name')||'').toLowerCase();
        const people=q?gifts.filter(p=>p.name.toLowerCase().includes(q)):gifts;
        return send(res,200,{data:{people,count:people.length}});
      }
      if(url.pathname==='/api/health')return send(res,200,{data:{categories:{map:{'Ăn tiệm':'living'},groups:[{key:'living',label:'Chi phí sinh hoạt'}]}}});
      if(url.pathname==='/api/goals/reservations')return send(res,200,{data:[]});
      if(url.pathname==='/api/cards'&&req.method==='GET')return send(res,200,{data:{asOf:'2026-11-29',cards}});
      if(url.pathname==='/api/cards'&&req.method==='POST')return send(res,201,{data:{id:String(nextId++),name:body.name}});
      if(/^\/api\/cards\/\d+\/setup$/.test(url.pathname)&&req.method==='POST')return send(res,200,{data:{id:url.pathname.split('/')[3]}});
      if(url.pathname==='/api/debt-accounts'&&req.method==='POST')return send(res,201,{data:{id:String(nextId++),name:body.name}});
      if(url.pathname==='/api/transactions'&&req.method==='GET')return send(res,200,{data:[...txMap.values()]});
      if(url.pathname==='/api/transactions'&&req.method==='POST')return send(res,201,{data:{id:String(nextId++)}});
      const txMatch=url.pathname.match(/^\/api\/transactions\/(\d+)$/);
      if(txMatch){
        const tx=txMap.get(txMatch[1]);
        if(req.method==='GET')return tx?send(res,200,{data:tx}):send(res,404,{message:'Không tìm thấy giao dịch.'});
        if(req.method==='PUT')return send(res,200,{data:{id:txMatch[1]}});
        if(req.method==='DELETE'){res.writeHead(204);return res.end()}
      }
      send(res,404,{message:'Not found'});
    });
  });
  return new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve({
    port:server.address().port,writes,getMaxInFlight:()=>maxInFlight,
    close:()=>new Promise(done=>server.close(done))
  })));
}

const parseJson=text=>JSON.parse(text.match(/<ket_qua_cong_cu[^>]*>\n([\s\S]*?)\n<\/ket_qua_cong_cu>/)[1]);
const parseProposalView=text=>JSON.parse(text.match(/<de_xuat>\n([\s\S]*?)\n<\/de_xuat>/)[1]);

// ---- P0.1: propose_update_transactions & propose_delete_transactions ----
test('P0.1: propose_update_transactions & propose_delete_transactions qua confirm_proposal',async()=>{
  const wallet=await startMockWallet({transactions:[
    {id:'15178',journalId:'15178',type:'withdrawal',date:'2026-09-29T00:00:00+07:00',amount:250000,description:'Mỹ phẩm -> Điện nước',category:'Trang phục',subcategory:'Làm đẹp',sourceId:'2',destinationId:'99',sourceName:'VPB Lady',destinationName:'chi tiêu khác',tags:['homewallet-source:ai'],notes:'',capital:false},
    {id:'15179',journalId:'15179',type:'withdrawal',date:'2026-09-29T00:00:00+07:00',amount:80000,description:'Grab đi làm',category:'Đi lại',subcategory:'',sourceId:'2',destinationId:'99',sourceName:'VPB Lady',destinationName:'chi tiêu khác',tags:[],notes:'',capital:false}
  ]});
  try{
    const reader=createReader({port:wallet.port,cookieHeader:cookie});
    const ctx={reader,today:'2026-11-29',proposals:{store:actions.createProposalStore(),email:'giang@test'}};
    const upd=await mcpTools.runTool('propose_update_transactions',{updates:[
      {id:'15178',date:'2026-11-29',category:'Dịch vụ sinh hoạt'},
      {id:'15179',date:'2026-11-29',note:'sửa ngày'}
    ]},ctx);
    assert.equal(upd.isError,false,upd.content);
    const {proposalId}=parseJson(upd.content);
    const view=parseProposalView(upd.content);
    assert.equal(view.items.length,2);
    assert.match(view.items[0].detail,/2026-09-29 → 2026-11-29/);
    assert.match(view.items[0].detail,/Dịch vụ sinh hoạt/);
    assert.equal(wallet.writes.length,0,'chưa ghi trước confirm');
    const confirmed=await mcpTools.runTool('confirm_proposal',{proposal_id:proposalId},ctx);
    assert.equal(confirmed.isError,false,confirmed.content);
    const puts=wallet.writes.filter(w=>w.method==='PUT');
    assert.equal(puts.length,2);
    assert.equal(puts[0].path,'/api/transactions/15178');
    assert.equal(puts[0].body.date,'2026-11-29');
    assert.equal(puts[0].body.category,'Dịch vụ sinh hoạt');
    assert.equal(puts[0].body.subcategory,null,'xóa subcategory cũ không thuộc category mới');
    assert.equal(puts[0].body.origin,'ai','giữ nguyên origin');

    // Delete transactions (handles HTTP 204)
    const del=await mcpTools.runTool('propose_delete_transactions',{ids:['15178','15179']},ctx);
    assert.equal(del.isError,false,del.content);
    const delId=parseJson(del.content).proposalId;
    const delConfirmed=await mcpTools.runTool('confirm_proposal',{proposal_id:delId,exclude:[1]},ctx);
    assert.equal(delConfirmed.isError,false,delConfirmed.content);
    const dels=wallet.writes.filter(w=>w.method==='DELETE');
    assert.equal(dels.length,1);
    assert.equal(dels[0].path,'/api/transactions/15178');
  }finally{await wallet.close()}
});

// ---- P0.2: propose_card_config & tiered rewards ----
test('P0.2: propose_card_config tạo mới & cập nhật gộp cấu hình cũ, hỗ trợ last4, accountNo, payFrom, reward tiers',async()=>{
  const existingCard={id:'2',name:'VPB Lady',active:true,configured:true,meta:{bank:'VPBank',limit:50e6,statementDay:20,dueOffset:15,apr:30}};
  const wallet=await startMockWallet({cards:[existingCard]});
  try{
    const reader=createReader({port:wallet.port,cookieHeader:cookie});
    const ctx={reader,today:'2026-11-29',proposals:{store:actions.createProposalStore(),email:'giang@test'}};
    const reward={
      mode:'cashback',cap:600000,
      tiers:[
        {minSpend:0,cap:300000,rules:[{name:'Bảo hiểm & Giáo dục',categories:['Bảo hiểm','Con cái'],rate:5,cap:150000},{name:'Khác',rate:0.1}]},
        {minSpend:15e6,cap:600000,rules:[{name:'Bảo hiểm & Giáo dục',categories:['Bảo hiểm','Con cái'],rate:15,cap:300000},{name:'Khác',rate:0.1}]}
      ]
    };
    // Update existing card (only pass new fields — keeps bank, limit, statementDay, dueOffset)
    const upd=await mcpTools.runTool('propose_card_config',{
      card:'VPB Lady',last4:'6209',accountNo:'371-P-3219560',payFrom:'VPB',
      annualFee:{amount:499000,month:5,day:1,waiveSpend:50e6},reward
    },ctx);
    assert.equal(upd.isError,false,upd.content);
    const updId=parseJson(upd.content).proposalId;
    const conf=await mcpTools.runTool('confirm_proposal',{proposal_id:updId},ctx);
    assert.equal(conf.isError,false,conf.content);
    assert.equal(wallet.writes[0].path,'/api/cards/2/setup');
    assert.equal(wallet.writes[0].body.statementDay,20);
    assert.equal(wallet.writes[0].body.last4,'6209');
    assert.equal(wallet.writes[0].body.accountNo,'371-P-3219560');
    assert.equal(wallet.writes[0].body.payFromId,'1');
    assert.equal(wallet.writes[0].body.reward.tiers.length,2);

    // Verify card.js computeReward with tiers
    const meta=cardLib.cardMetaInput(wallet.writes[0].body,existingCard.meta);
    assert.equal(meta.ref.last4,'6209');
    assert.equal(meta.ref.accountNo,'371-P-3219560');
    const lowSpend=cardLib.computeReward(meta.reward,[{category:'Con cái',amount:2e6,description:'Học phí'}]);
    assert.equal(lowSpend.activeTier.minSpend,0);
    assert.equal(lowSpend.reward,100000,'5% của 2tr = 100k ở bậc dưới 15tr');
    const highSpend=cardLib.computeReward(meta.reward,[{category:'Con cái',amount:2e6,description:'Học phí'},{category:'Ăn tiệm',amount:14e6,description:'Tiệc'}]);
    assert.equal(highSpend.activeTier.minSpend,15e6);
    assert.equal(highSpend.reward,300000+14000,'15% của 2tr (trần 300k) + 0.1% của 14tr ở bậc >= 15tr');

    // Create new card
    const cre=await mcpTools.runTool('propose_card_config',{name:'VIB Cash Back',bank:'VIB',limit:100e6,statementDay:15,dueOffset:25,last4:'9999'},ctx);
    assert.equal(cre.isError,false,cre.content);
    const creConf=await mcpTools.runTool('confirm_proposal',{proposal_id:parseJson(cre.content).proposalId},ctx);
    assert.equal(creConf.isError,false,creConf.content);
    assert.equal(wallet.writes[1].path,'/api/cards');
    assert.equal(wallet.writes[1].body.name,'VIB Cash Back');
  }finally{await wallet.close()}
});

// ---- P0.3: lend/borrow createDebtIfMissing & clear error ----
test('P0.3: lend/borrow báo lỗi rõ danh sách nợ hiện có và hỗ trợ createDebtIfMissing=true',async()=>{
  const wallet=await startMockWallet({liabilities:[{id:'50',name:'Cty PMH',active:true},{id:'51',name:'Ba',active:true}]});
  try{
    const reader=createReader({port:wallet.port,cookieHeader:cookie});
    const ctx={reader,today:'2026-11-29',proposals:{store:actions.createProposalStore(),email:'giang@test'}};
    // Without createDebtIfMissing → clear error listing existing debts
    const err=await mcpTools.runTool('propose_transactions',{entries:[{date:'2026-11-21',amount:5e6,uiType:'lend',description:'Huy mượn',source:'VPB',destination:'Huy'}]},ctx);
    assert.equal(err.isError,true);
    assert.match(err.content,/destination/);
    assert.match(err.content,/Cty PMH/);
    assert.match(err.content,/createDebtIfMissing=true/);

    // With createDebtIfMissing=true → prepends debt creation item & links ID on confirm
    const ok=await mcpTools.runTool('propose_transactions',{createDebtIfMissing:true,entries:[
      {date:'2026-11-21',amount:5e6,uiType:'lend',description:'Huy mượn',source:'VPB',destination:'Huy'}
    ]},ctx);
    assert.equal(ok.isError,false,ok.content);
    const view=parseProposalView(ok.content);
    assert.equal(view.items.length,2);
    assert.match(view.items[0].label,/Tạo khoản nợ mới "Huy"/);
    const conf=await mcpTools.runTool('confirm_proposal',{proposal_id:parseJson(ok.content).proposalId},ctx);
    assert.equal(conf.isError,false,conf.content);
    assert.equal(wallet.writes.length,2);
    assert.equal(wallet.writes[0].path,'/api/debt-accounts');
    assert.deepEqual(wallet.writes[0].body,{name:'Huy',direction:'credit'});
    assert.equal(wallet.writes[1].path,'/api/transactions');
    assert.equal(wallet.writes[1].body.destinationId,'900','tự gắn id khoản nợ vừa tạo');
  }finally{await wallet.close()}
});

// ---- P1.4: Duplicate detection 2 levels (no false positives) ----
test('P1.4: phát hiện trùng 2 mức: không bỏ chọn false positive cùng ngày/số tiền khác diễn giải',async()=>{
  const existing=[
    {id:'15120',type:'withdrawal',date:'2026-11-29T00:00:00+07:00',amount:35000,description:'cơm chay',category:'Ăn tiệm',sourceId:'1'},
    {id:'15121',type:'withdrawal',date:'2026-11-29T00:00:00+07:00',amount:100000,description:'Nạp đt cho ba',category:'Phụng dưỡng ba mẹ',sourceId:'1'},
    {id:'15122',type:'withdrawal',date:'2026-11-29T00:00:00+07:00',amount:50000,description:'Cafe',category:'Ăn tiệm',sourceId:'1'},
    {id:'15123',type:'withdrawal',date:'2026-11-29T00:00:00+07:00',amount:13000,description:'grab đi làm',category:'Đi lại',sourceId:'1'},
    {id:'15124',type:'withdrawal',date:'2026-11-29T00:00:00+07:00',amount:60000,description:'Phở bò sáng',category:'Ăn tiệm',sourceId:'1'}
  ];
  const wallet=await startMockWallet({transactions:existing});
  try{
    const reader=createReader({port:wallet.port,cookieHeader:cookie});
    const ctx={reader,today:'2026-11-29',proposals:{store:actions.createProposalStore(),email:'giang@test'}};
    const res=await mcpTools.runTool('propose_transactions',{entries:[
      {date:'2026-11-29',amount:35000,uiType:'expense',description:'bánh ướt Bin',category:'Con cái',source:'VPB'},
      {date:'2026-11-29',amount:100000,uiType:'expense',description:'nạp đt',category:'Dịch vụ sinh hoạt',source:'VPB'},
      {date:'2026-11-29',amount:50000,uiType:'expense',description:'Grab về Đám cưới',category:'Đi lại',source:'VPB'},
      {date:'2026-11-29',amount:13000,uiType:'expense',description:'grab đi học',category:'Đi lại',source:'VPB'},
      {date:'2026-11-29',amount:60000,uiType:'expense',description:'Phở bò sáng',category:'Ăn tiệm',source:'VPB'}
    ]},ctx);
    assert.equal(res.isError,false,res.content);
    const view=parseProposalView(res.content);
    // 4 false-positive cases: checked=true, level=same_day_same_amount
    for(let i=0;i<4;i++){
      assert.equal(view.items[i].checked,true,`khoản ${i} phải giữ checked=true`);
      assert.equal(view.items[i].duplicate?.level,'same_day_same_amount');
    }
    // 5th case: exact duplicate → checked=false, level=likely_duplicate
    assert.equal(view.items[4].checked,false);
    assert.equal(view.items[4].duplicate?.level,'likely_duplicate');

    // P1.5: confirm_proposal with include_all + exclude
    const conf=await mcpTools.runTool('confirm_proposal',{proposal_id:parseJson(res.content).proposalId,include_all:true,exclude:[0,1]},ctx);
    assert.equal(conf.isError,false,conf.content);
    assert.equal(parseJson(conf.content).written.length,3,'ghi 3 mục (2, 3, 4)');
  }finally{await wallet.close()}
});

// ---- P1.5 & P1.6: MAX_ITEMS > 60 & parallel executeProposal ----
test('P1.5 & P1.6: hỗ trợ lô > 60 khoản (MAX_ITEMS=200) và confirm_proposal chạy song song (concurrency=5)',async()=>{
  assert.equal(actions.MAX_ITEMS,200);
  const wallet=await startMockWallet({delayMs:30});
  try{
    const reader=createReader({port:wallet.port,cookieHeader:cookie});
    const ctx={reader,today:'2026-11-29',proposals:{store:actions.createProposalStore(),email:'giang@test'}};
    const entries=Array.from({length:70},(_,i)=>({date:'2026-11-29',amount:10000+i*1000,uiType:'expense',description:`Khoản ${i+1}`,category:'Ăn tiệm',source:'VPB'}));
    const res=await mcpTools.runTool('propose_transactions',{entries},ctx);
    assert.equal(res.isError,false,res.content);
    const conf=await mcpTools.runTool('confirm_proposal',{proposal_id:parseJson(res.content).proposalId,exclude:[0,1,2,3,4,5,6,7,8,9]},ctx);
    assert.equal(conf.isError,false,conf.content);
    assert.equal(parseJson(conf.content).written.length,60);
    assert.ok(wallet.getMaxInFlight()>1,`phải chạy song song, maxInFlight=${wallet.getMaxInFlight()}`);
    assert.ok(wallet.getMaxInFlight()<=5,`không vượt quá concurrency=5, maxInFlight=${wallet.getMaxInFlight()}`);
  }finally{await wallet.close()}
});

// ---- P2.7: maskIdentifiers ----
test('P2.7: maskIdentifiers không che nhầm tên merchant PAYOO-NTLONGCHAU58089, vẫn che số TK/thẻ/CK',()=>{
  assert.equal(maskIdentifiers('PAYOO-NTLONGCHAU58089'),'PAYOO-NTLONGCHAU58089');
  assert.equal(maskIdentifiers('PAYOO-BACHHOAXANH36089'),'PAYOO-BACHHOAXANH36089');
  assert.equal(maskIdentifiers('Chuyển 022C123456 và 0912345678901'),'Chuyển ***3456 và ***8901');
  assert.equal(maskIdentifiers('Thẻ 4111-2222-3333-6209 và 4111 2222 3333 6209'),'Thẻ ***6209 và ***6209');
  assert.equal(maskIdentifiers('Ăn trưa 150000 VPB_70'),'Ăn trưa 150000 VPB_70');
});

// ---- P2.8: categories whitespace & Claim bảo hiểm ----
test('P2.8: chuẩn hóa khoảng trắng Khám chữa bệnh và sửa Blaim → Claim bảo hiểm (giữ alias)',()=>{
  const taxonomy=JSON.parse(fs.readFileSync(path.join(__dirname,'../category-taxonomy.json'),'utf8'));
  const rulesData=categoriesLib.loadRules();
  const config=JSON.parse(fs.readFileSync(path.join(__dirname,'../health-config.json'),'utf8'));
  const rules=categoriesLib.createCategoryRules({taxonomy,rules:rulesData,config});
  const k1=rules.resolve('Sức khỏe','Khám chữa bệnh');
  const k2=rules.resolve('Sức khỏe','Khám  chữa bệnh');
  assert.equal(k1.valid,true);assert.equal(k1.subcategory,'Khám chữa bệnh');
  assert.equal(k2.valid,true);assert.equal(k2.subcategory,'Khám chữa bệnh');
  assert.equal(rules.resolve('Claim bảo hiểm').valid,true);
  const alias=rules.resolve('Blaim bảo hiểm');
  assert.equal(alias.valid,true);assert.equal(alias.category,'Claim bảo hiểm');assert.equal(alias.changed,'alias');
});

// ---- P2.9: search_transactions limit alias ----
test('P2.9: search_transactions chấp nhận tham số limit làm alias của top',async()=>{
  const wallet=await startMockWallet({transactions:[
    {id:'1',type:'withdrawal',date:'2026-11-29',amount:100000,description:'A',category:'Ăn tiệm',sourceId:'1'},
    {id:'2',type:'withdrawal',date:'2026-11-29',amount:200000,description:'B',category:'Ăn tiệm',sourceId:'1'},
    {id:'3',type:'withdrawal',date:'2026-11-29',amount:300000,description:'C',category:'Ăn tiệm',sourceId:'1'}
  ]});
  try{
    const reader=createReader({port:wallet.port,cookieHeader:cookie});
    const res=await tools.executeTool('search_transactions',{start:'2026-11-01',end:'2026-11-29',limit:2},{reader,today:'2026-11-29'});
    assert.equal(res.isError,false,res.content);
    const data=parseJson(res.content);
    assert.equal(data.transactions.length,2);
    assert.equal(data.notListed,1);
  }finally{await wallet.close()}
});

// ---- Lễ nghĩa: ghép đối tượng Sổ hiếu hỉ ngay khi ghi chi tiêu ----
test('Lễ nghĩa: propose_transactions hỗ trợ giftPerson (có sẵn & createGiftPersonIfMissing)',async()=>{
  const wallet=await startMockWallet({gifts:[{id:42,name:'Nguyễn Văn Huy',group:'Bạn ĐH'}]});
  try{
    const reader=createReader({port:wallet.port,cookieHeader:cookie});
    const ctx={reader,today:'2026-11-29',proposals:{store:actions.createProposalStore(),email:'giang@test'}};
    const res=await mcpTools.runTool('propose_transactions',{createGiftPersonIfMissing:true,entries:[
      {date:'2026-11-29',amount:1000000,uiType:'expense',description:'Đi đám cưới Huy',category:'Lễ nghĩa',subcategory:'Weddings',source:'VPB',giftPerson:'Huy'},
      {date:'2026-11-29',amount:500000,uiType:'expense',description:'Thôi nôi bé An',category:'Lễ nghĩa',subcategory:'Biếu tặng',source:'VPB',giftPerson:'Chị Lan'}
    ]},ctx);
    assert.equal(res.isError,false,res.content);
    const view=parseProposalView(res.content);
    assert.match(view.items[0].detail,/Sổ hiếu hỉ: Nguyễn Văn Huy/);
    assert.match(view.items[1].detail,/Sổ hiếu hỉ: Chị Lan \(tạo mới\)/);
    const conf=await mcpTools.runTool('confirm_proposal',{proposal_id:parseJson(res.content).proposalId},ctx);
    assert.equal(conf.isError,false,conf.content);
    assert.equal(wallet.writes[0].body.giftPersonId,42);
    assert.equal(wallet.writes[1].body.giftPersonName,'Chị Lan');
  }finally{await wallet.close()}
});

// ---- Chi hộ: ghi đủ 2 bút toán Chi tiêu + Cho vay ----
test('Chi hộ: propose_transactions với reimburseFor lập đủ 2 bút toán Chi tiêu + Cho vay (và tự tạo khoản nợ nếu thiếu)',async()=>{
  const wallet=await startMockWallet({liabilities:[{id:'50',name:'Bích',active:true}]});
  try{
    const reader=createReader({port:wallet.port,cookieHeader:cookie});
    const ctx={reader,today:'2026-11-29',proposals:{store:actions.createProposalStore(),email:'giang@test'}};
    const res=await mcpTools.runTool('propose_transactions',{createDebtIfMissing:true,entries:[
      {date:'2026-11-29',amount:500000,uiType:'expense',description:'Mua sữa Bin',category:'Con cái',subcategory:'Sữa',source:'VPB',reimburseFor:'Bích'},
      {date:'2026-11-29',amount:300000,uiType:'expense',description:'Mua vé xe',category:'Đi lại',source:'VPB',reimburseFor:'Huy'}
    ]},ctx);
    assert.equal(res.isError,false,res.content);
    const view=parseProposalView(res.content);
    // 1 tạo khoản nợ Huy + 2 bút toán cho Bích + 2 bút toán cho Huy = 5 mục
    assert.equal(view.items.length,5);
    assert.match(view.items[0].label,/Tạo khoản nợ mới "Huy"/);
    assert.match(view.items[1].label,/Chi 500\.000 đ/);
    assert.match(view.items[2].label,/Cho vay \(chi hộ\) 500\.000 đ/);
    const conf=await mcpTools.runTool('confirm_proposal',{proposal_id:parseJson(res.content).proposalId},ctx);
    assert.equal(conf.isError,false,conf.content);
    assert.equal(wallet.writes[0].path,'/api/debt-accounts');
    assert.equal(wallet.writes[1].body.uiType,'expense');
    assert.equal(wallet.writes[2].body.uiType,'lend');
    assert.equal(wallet.writes[2].body.destinationId,'50');
    assert.equal(wallet.writes[3].body.uiType,'expense');
    assert.equal(wallet.writes[4].body.uiType,'lend');
    assert.equal(wallet.writes[4].body.destinationId,'900','gắn đúng id khoản nợ Huy vừa tạo');
  }finally{await wallet.close()}
});
