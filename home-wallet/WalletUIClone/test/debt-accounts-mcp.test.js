'use strict';
// Kiểm thử:
// 1. Chặn hạng mục vay/nợ (Cho vay, Đi vay, Thu nợ, Trả nợ, Dự phòng nợ phải thu) ở chi/thu trên cả MCP lẫn server.js.
// 2. MCP tạo đối tượng vay/cho vay mới đúng chuẩn (createDebtIfMissing=true) cùng bút toán lend/borrow khi confirm_proposal.
// 3. API PUT/DELETE /api/debt-accounts/:id để sửa tên và xóa đối tượng nợ gõ nhầm (chặn xóa khi đã có giao dịch, chặn sửa/xóa sổ công nợ nội bộ).
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('http');
const fs=require('fs');
const os=require('os');
const path=require('path');
const crypto=require('crypto');
const {spawn}=require('child_process');
const {openDatabase}=require('../db');
const {createReader}=require('../advisor-reader');
const actions=require('../advisor-actions');
const mcpTools=require('../mcp-tools');
const internalLoanLib=require('../internal-loan');
const {startFakeFirefly,OWNER,T,P}=require('./fake-firefly');

const freePort=()=>new Promise(resolve=>{const probe=http.createServer();probe.listen(0,'127.0.0.1',()=>{const port=probe.address().port;probe.close(()=>resolve(port))})});
const jsonFromBlock=text=>{const match=String(text||'').match(/<ket_qua_cong_cu[^>]*>\n([\s\S]*?)\n<\/ket_qua_cong_cu>/);return match?JSON.parse(match[1]):null};

test('MCP và server.js: chặn chi tiêu hạng mục Cho vay, tạo đối tượng nợ mới đúng chuẩn, sửa tên và xóa đối tượng nợ',{timeout:120_000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-debt-mcp-')),dbFile=path.join(dir,'wallet.db'),profilesFile=path.join(dir,'profiles.json');
  fs.writeFileSync(profilesFile,JSON.stringify({profiles:[{id:P.bich,name:'Bích',token:T.bich,contributor:'Bích'}],groups:[]}));
  for(const name of ['gold-price.json','fx-rates.json'])fs.writeFileSync(path.join(dir,name),'{}');
  const firefly=await startFakeFirefly(),port=await freePort();
  t.after(async()=>{await firefly.close();fs.rmSync(dir,{recursive:true,force:true})});
  const store=openDatabase(dbFile);
  const hash=token=>crypto.createHash('sha256').update(token).digest('hex'),session=crypto.randomBytes(32).toString('hex');
  store.createAuthSession({tokenHash:hash(session),email:OWNER,owner:true,profileIds:[],expiresAt:new Date(Date.now()+3600_000).toISOString()});

  // Thêm 1 sổ công nợ nội bộ để kiểm chặn sửa/xóa thủ công.
  firefly.accounts.set('777',{token:T.bich,id:'777',name:'Giang',balance:0,type:'liabilities',liabilityType:'debt',liabilityDirection:'credit',interest:'0',interestPeriod:'monthly',notes:internalLoanLib.appendAccountMarker('',P.giang),active:true});

  const server=spawn(process.execPath,[path.join(__dirname,'..','server.js')],{env:{...process.env,PORT:String(port),FIREFLY_URL:firefly.url,FIREFLY_TOKEN:T.bich,FIREFLY_PROFILES_FILE:profilesFile,WALLET_DB_FILE:dbFile,GOLD_PRICE_CACHE_FILE:path.join(dir,'gold-price.json'),FX_RATES_CACHE_FILE:path.join(dir,'fx-rates.json'),ALLOWED_HOSTS:'localhost,127.0.0.1',ANTHROPIC_API_KEY:'',MAIL_SINK_PORT:'',SMTP_HOST:''},stdio:['ignore','pipe','pipe']});
  let logs='';server.stdout.on('data',chunk=>logs+=chunk);server.stderr.on('data',chunk=>logs+=chunk);
  t.after(()=>{server.kill()});

  const cookieHeader=`homewallet_session=${session}; homewallet_profile=${P.bich}`;
  const call=(method,url,body)=>new Promise((resolve,reject)=>{
    const payload=body===undefined?null:JSON.stringify(body);
    const req=http.request({host:'127.0.0.1',port,path:url,method,headers:{Host:'localhost',Cookie:cookieHeader,...(method!=='GET'?{'Content-Type':'application/json'}:{}),...(payload?{'Content-Length':Buffer.byteLength(payload)}:{})}},res=>{
      let raw='';res.on('data',chunk=>raw+=chunk);res.on('end',()=>{let parsed=null;try{parsed=JSON.parse(raw)}catch{}resolve({status:res.statusCode,body:parsed,raw})});
    });
    req.on('error',reject);if(payload)req.write(payload);req.end();
  });
  for(let attempt=0;attempt<40;attempt++){
    try{const res=await call('GET','/api/profiles');if(res.status===200)break}catch{}
    await new Promise(done=>setTimeout(done,100));
  }

  const reader=createReader({port,cookieHeader,hostHeader:'localhost'});
  const proposalStore=actions.createProposalStore();
  const runMcp=(name,input)=>mcpTools.runTool(name,input,{reader,today:'2026-11-30',proposals:{store:proposalStore,email:OWNER}});

  await t.test('get_categories không trả về các hạng mục vay/nợ để tránh chọn nhầm cho chi/thu',async()=>{
    const res=await runMcp('get_categories',{scope:'Bích'});
    assert.equal(res.isError,false,res.content);
    const data=jsonFromBlock(res.content);
    const names=new Set(data.categories.map(item=>item.name));
    for(const forbidden of ['Cho vay','Đi vay','Thu nợ','Trả nợ','Dự phòng nợ phải thu']){
      assert.ok(!names.has(forbidden),`get_categories không được chứa "${forbidden}"`);
    }
    assert.ok(names.has('Ăn tiệm'),'vẫn có hạng mục chi tiêu hợp lệ');
  });

  await t.test('chặn ghi expense/income với hạng mục vay/nợ trên cả MCP lẫn POST /api/transactions',async()=>{
    for(const category of ['Cho vay','Đi vay','Thu nợ','Trả nợ','Dự phòng nợ phải thu']){
      const mcp=await runMcp('propose_transactions',{scope:'Bích',entries:[{date:'2026-11-21',amount:1_000_000,uiType:'expense',description:'Huy mượn 21/11',category,source:'Ví VPB'}]});
      assert.equal(mcp.isError,true,`MCP phải chặn ${category}`);
      assert.match(mcp.content,/nghiệp vụ vay\/nợ|uiType="lend"/);
    }
    const direct=await call('POST','/api/transactions',{uiType:'expense',amount:1_000_000,date:'2026-11-21',description:'Huy mượn 21/11',category:'Cho vay',sourceId:'10',destinationName:'chi tiêu khác'});
    assert.equal(direct.status,400);
    assert.match(direct.body.message,/nghiệp vụ vay\/nợ/);
  });

  await t.test('MCP: cho vay người mới thiếu createDebtIfMissing thì gợi ý rõ; bật createDebtIfMissing=true thì tạo đúng chuẩn cùng bút toán lend',async()=>{
    const missing=await runMcp('propose_transactions',{scope:'Bích',entries:[{date:'2026-11-21',amount:1_000_000,uiType:'lend',description:'Huy mượn 21/11',source:'Ví VPB',destination:'Huy em trai'}]});
    assert.equal(missing.isError,true);
    assert.match(missing.content,/createDebtIfMissing=true/);

    const beforeCount=firefly.requests.length;
    const proposed=await runMcp('propose_transactions',{scope:'Bích',entries:[
      {date:'2026-11-21',amount:1_000_000,uiType:'lend',description:'Huy mượn đợt 1',source:'Ví VPB',destination:'Huy em trai',createDebtIfMissing:true},
      {date:'2026-11-22',amount:500_000,uiType:'lend',description:'Huy mượn đợt 2',source:'Ví VPB',destination:'Huy em trai',createDebtIfMissing:true}
    ]});
    assert.equal(proposed.isError,false,proposed.content);
    assert.equal(firefly.requests.length,beforeCount,'propose_transactions không được ghi gì vào Firefly');
    const proposalId=jsonFromBlock(proposed.content).proposalId;

    const confirmed=await runMcp('confirm_proposal',{proposal_id:proposalId});
    assert.equal(confirmed.isError,false,confirmed.content);
    const createdAccs=firefly.requests.filter(r=>r.method==='POST'&&r.route==='/accounts'&&r.body?.type==='liability');
    assert.equal(createdAccs.length,1,'chỉ tạo đúng 1 tài khoản nợ cho cả 2 giao dịch cùng người vay mới');
    assert.equal(createdAccs[0].body.name,'Huy em trai');
    assert.equal(createdAccs[0].body.liability_type,'debt');
    assert.equal(createdAccs[0].body.liability_direction,'credit');
    assert.equal(createdAccs[0].body.interest,'0');
    assert.equal(createdAccs[0].body.currency_code,'VND');

    const createdTxns=firefly.requests.filter(r=>r.method==='POST'&&r.route==='/transactions');
    assert.equal(createdTxns.length,2);
    for(const req of createdTxns){
      const txn=req.body.transactions[0];
      assert.equal(txn.type,'withdrawal');
      assert.ok(txn.tags.includes('wallet-ui:lend'),'bút toán phải gắn tag wallet-ui:lend');
      assert.ok(txn.tags.includes('homewallet-source:ai'));
      assert.equal(txn.category_name,undefined,'bút toán lend không ghi category_name');
    }
    assert.equal(createdTxns[0].body.transactions[0].destination_id,createdTxns[1].body.transactions[0].destination_id);
  });

  await t.test('API sửa tên và xóa đối tượng nợ: đổi tên giữ nguyên thuộc tính nợ, chặn xóa nếu đã có giao dịch hoặc là sổ nội bộ, cho xóa nếu chưa có giao dịch',async()=>{
    const created=await call('POST','/api/debt-accounts',{name:'M',direction:'credit'});
    assert.equal(created.status,201,created.raw);
    const id=String(created.body.data.id);

    const renamed=await call('PUT',`/api/debt-accounts/${id}`,{name:'Minh'});
    assert.equal(renamed.status,200,renamed.raw);
    assert.equal(renamed.body.data.name,'Minh');
    const putReq=firefly.requests.filter(r=>r.method==='PUT'&&r.route===`/accounts/${id}`).at(-1);
    assert.equal(putReq.body.liability_type,'debt');
    assert.equal(putReq.body.liability_direction,'credit');
    assert.equal(putReq.body.interest,'0');
    assert.equal(putReq.body.interest_period,'monthly');

    const dup=await call('PUT',`/api/debt-accounts/${id}`,{name:'huy em trai'});
    assert.equal(dup.status,400);

    const notDebt=await call('PUT','/api/debt-accounts/10',{name:'Đổi nhầm'});
    assert.equal(notDebt.status,400);

    const internalPut=await call('PUT','/api/debt-accounts/777',{name:'Giang 2'});
    assert.equal(internalPut.status,400);
    assert.match(internalPut.body.message,/nội bộ/);

    const internalDel=await call('DELETE','/api/debt-accounts/777');
    assert.equal(internalDel.status,400);
    assert.match(internalDel.body.message,/nội bộ/);

    const deleted=await call('DELETE',`/api/debt-accounts/${id}`);
    assert.equal(deleted.status,204,deleted.raw);

    const huy=[...firefly.accounts.values()].find(a=>a.name==='Huy em trai');
    assert.ok(huy);
    const blocked=await call('DELETE',`/api/debt-accounts/${huy.id}`);
    assert.equal(blocked.status,409,blocked.raw);
    assert.match(blocked.body.message,/giao dịch/);

    const renamedHuy=await call('PUT',`/api/debt-accounts/${huy.id}`,{name:'Huy em trai (đã sửa)'});
    assert.equal(renamedHuy.status,200,renamedHuy.raw);
    assert.equal(renamedHuy.body.data.name,'Huy em trai (đã sửa)');
  });
});
