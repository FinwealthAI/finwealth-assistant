'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('http');
const {createReader,cookieValue}=require('../advisor-reader');
const actions=require('../advisor-actions');
const mcpTools=require('../mcp-tools');

const TOKEN='b'.repeat(64);
const cookie=`homewallet_session=${TOKEN}; homewallet_profile=giang`;

function startMultiProfileWallet(){
  const writes=[];
  let nextId=500;
  const accountsByProfile={
    giang:[{id:'101',name:'Ví Giang',typeLabel:'defaultAsset',balance:10e6,active:true}],
    'bin-house':[{id:'201',name:'Tài khoản chung',typeLabel:'defaultAsset',balance:50e6,active:true}],
    primary:[{id:'301',name:'Ví Bích',typeLabel:'defaultAsset',balance:30e6,active:true}]
  };
  const send=(res,status,body)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(body))};
  const server=http.createServer((req,res)=>{
    let raw='';req.on('data',c=>raw+=c);
    req.on('end',()=>{
      const url=new URL(req.url,'http://localhost');
      const profile=cookieValue(req.headers.cookie,'homewallet_profile')||'giang';
      const body=raw?JSON.parse(raw):null;
      if(req.method!=='GET')writes.push({method:req.method,path:url.pathname,profile,body});
      if(url.pathname==='/api/profiles')return send(res,200,{data:{
        currentId:'giang',
        profiles:[
          {id:'giang',name:'Giang',common:false,fund:false},
          {id:'primary',name:'Bích',shared:true,common:false,fund:false},
          {id:'bin-house',name:'Bin House',shared:true,common:true,fund:false},
          {id:'family-all',name:'Cả nhà',group:true,members:['Giang','Bích','Bin House'],memberProfiles:[{id:'giang',name:'Giang',fund:false},{id:'primary',name:'Bích',fund:false},{id:'bin-house',name:'Bin House',fund:false}]}
        ]
      }});
      if(url.pathname==='/api/accounts'){
        if(url.searchParams.get('type')==='liabilities')return send(res,200,{data:[]});
        return send(res,200,{data:accountsByProfile[profile]||[]});
      }
      if(url.pathname==='/api/categories')return send(res,200,{data:[{name:'Nhà cửa',types:['expense']},{name:'Ăn tiệm',types:['expense']}]});
      if(url.pathname==='/api/category-taxonomy')return send(res,200,{data:{categories:[{name:'Nhà cửa',children:[{name:'Thuê nhà'}]},{name:'Ăn tiệm',children:[]}]}});
      if(url.pathname==='/api/category-rules')return send(res,200,{data:{parents:['Nhà cửa','Ăn tiệm'],special:[],aliases:{}}});
      if(url.pathname==='/api/goals/reservations')return send(res,200,{data:[]});
      if(url.pathname==='/api/transactions'&&req.method==='GET')return send(res,200,{data:[]});
      if(url.pathname==='/api/transactions'&&req.method==='POST')return send(res,201,{data:{id:String(nextId++)}});
      if(url.pathname==='/api/cards'&&req.method==='GET')return send(res,200,{data:{asOf:'2026-11-30',cards:[]}});
      if(url.pathname==='/api/cards'&&req.method==='POST')return send(res,201,{data:{id:String(nextId++),name:body.name}});
      send(res,404,{message:'Not found'});
    });
  });
  return new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve({
    port:server.address().port,writes,close:()=>new Promise(done=>server.close(done))
  })));
}

const parseJson=text=>JSON.parse(text.match(/<ket_qua_cong_cu[^>]*>\n([\s\S]*?)\n<\/ket_qua_cong_cu>/)[1]);

test('1. list_scopes: current và shared-profile common:true → readOnly:false; shared-profile thường và group → readOnly:true',async()=>{
  const wallet=await startMultiProfileWallet();
  try{
    const reader=createReader({port:wallet.port,cookieHeader:cookie,defaultScope:'auto'});
    const ctx={reader,today:'2026-11-30',proposals:{store:actions.createProposalStore(),email:'giang@test'}};
    const res=await mcpTools.runTool('list_scopes',{},ctx);
    assert.equal(res.isError,false,res.content);
    const data=parseJson(res.content);
    const byId=Object.fromEntries(data.available.map(item=>[item.id,item]));
    assert.equal(byId.giang.kind,'profile');
    assert.equal(byId.giang.readOnly,false);
    assert.equal(byId['bin-house'].kind,'shared-profile');
    assert.equal(byId['bin-house'].common,true);
    assert.equal(byId['bin-house'].readOnly,false,'hồ sơ chung common:true phải ghi được');
    assert.equal(byId.primary.kind,'shared-profile');
    assert.equal(byId.primary.readOnly,true,'hồ sơ cá nhân thành viên khác vẫn readOnly:true');
    assert.equal(byId['family-all'].kind,'group');
    assert.equal(byId['family-all'].readOnly,true,'nhóm tổng hợp luôn readOnly:true');
  }finally{await wallet.close()}
});

test('2. propose_transactions(scope: "Bin House") + confirm_proposal: validate và ghi đúng vào hồ sơ chung',async()=>{
  const wallet=await startMultiProfileWallet();
  try{
    const reader=createReader({port:wallet.port,cookieHeader:cookie,defaultScope:'auto'});
    const ctx={reader,today:'2026-11-30',proposals:{store:actions.createProposalStore(),email:'giang@test'}};
    // Dùng tài khoản của Giang khi scope="Bin House" phải bị từ chối (chứng minh validate theo đúng tenant Bin House)
    const wrongAcct=await mcpTools.runTool('propose_transactions',{scope:'Bin House',entries:[
      {date:'2026-11-30',amount:5000000,uiType:'expense',description:'Tiền thuê nhà',category:'Nhà cửa',source:'Ví Giang'}
    ]},ctx);
    assert.equal(wrongAcct.isError,true);
    assert.match(wrongAcct.content,/Không có tài khoản nguồn/);

    // Dùng tài khoản của Bin House → propose & confirm thành công, ghi vào profile bin-house
    const proposed=await mcpTools.runTool('propose_transactions',{scope:'Bin House',entries:[
      {date:'2026-11-30',amount:5000000,uiType:'expense',description:'Tiền thuê nhà',category:'Nhà cửa',subcategory:'Thuê nhà',source:'Tài khoản chung'}
    ]},ctx);
    assert.equal(proposed.isError,false,proposed.content);
    assert.equal(proposed.scopeName,'Bin House');
    const {proposalId}=parseJson(proposed.content);
    const confirmed=await mcpTools.runTool('confirm_proposal',{proposal_id:proposalId},ctx);
    assert.equal(confirmed.isError,false,confirmed.content);
    assert.equal(confirmed.scopeName,'Bin House');
    assert.equal(wallet.writes.length,1);
    assert.equal(wallet.writes[0].profile,'bin-house','phải ghi vào hồ sơ chung bin-house, không ghi nhầm sang giang');
    assert.equal(wallet.writes[0].body.sourceId,'201');
  }finally{await wallet.close()}
});

test('3. propose_transactions với shared-profile thường ("Bích") hoặc group ("Cả nhà") bị từ chối 403',async()=>{
  const wallet=await startMultiProfileWallet();
  try{
    const reader=createReader({port:wallet.port,cookieHeader:cookie,defaultScope:'auto'});
    const ctx={reader,today:'2026-11-30',proposals:{store:actions.createProposalStore(),email:'giang@test'}};
    const bich=await mcpTools.runTool('propose_transactions',{scope:'Bích',entries:[
      {date:'2026-11-30',amount:100000,uiType:'expense',description:'Cafe',category:'Ăn tiệm',source:'Ví Bích'}
    ]},ctx);
    assert.equal(bich.isError,true);
    assert.equal(bich.code,'read_only_scope');
    assert.match(bich.content,/chỉ xem/);

    const grp=await mcpTools.runTool('propose_transactions',{scope:'Cả nhà',entries:[
      {date:'2026-11-30',amount:100000,uiType:'expense',description:'Cafe',category:'Ăn tiệm',source:'Ví Giang'}
    ]},ctx);
    assert.equal(grp.isError,true);
    assert.equal(grp.code,'read_only_scope');
    assert.match(grp.content,/chỉ xem/);
    assert.equal(wallet.writes.length,0);
  }finally{await wallet.close()}
});

test('4. propose_transactions bỏ trống scope vẫn mặc định ghi vào current (Giang)',async()=>{
  const wallet=await startMultiProfileWallet();
  try{
    const reader=createReader({port:wallet.port,cookieHeader:cookie,defaultScope:'auto'});
    const ctx={reader,today:'2026-11-30',proposals:{store:actions.createProposalStore(),email:'giang@test'}};
    const proposed=await mcpTools.runTool('propose_transactions',{entries:[
      {date:'2026-11-30',amount:55000,uiType:'expense',description:'Cà phê sáng',category:'Ăn tiệm',source:'Ví Giang'}
    ]},ctx);
    assert.equal(proposed.isError,false,proposed.content);
    assert.equal(proposed.scopeName,'Giang');
    const confirmed=await mcpTools.runTool('confirm_proposal',{proposal_id:parseJson(proposed.content).proposalId},ctx);
    assert.equal(confirmed.isError,false,confirmed.content);
    assert.equal(wallet.writes.length,1);
    assert.equal(wallet.writes[0].profile,'giang','bỏ trống scope phải ghi vào current (giang)');
    assert.equal(wallet.writes[0].body.sourceId,'101');
  }finally{await wallet.close()}
});
