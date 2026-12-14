// Chạy: cd WalletUIClone && node --test test/mcp-privacy.test.js
// Kiểm thử 4 lớp bảo mật PII cho MCP server (MCP_PRIVACY_MODE=strict mặc định):
//   Lớp 1: Bí danh hoá CHỈ tên thành viên (không bí danh hoá nhóm/quỹ như "Cả nhà", "Quỹ dự trữ", hồ sơ chung); chống dò tên thật ở đầu vào.
//   Lớp 2: Cắt/che trường định danh (ngày sinh, email, số hợp đồng BH, mã bồi thường, STK/last4/accountNo, tên đối tác nợ, tên file).
//   Lớp 3: Quét & che PII đệ quy trên mọi JSON/text/lỗi; giữ nguyên số tiền, tỷ lệ %, ngày giao dịch, tên cửa hàng (PAYOO-…).
//   Lớp 4: Chặn công cụ ghi sổ, đối chiếu sao kê, sổ hiếu hỉ; cập nhật STRICT_INSTRUCTIONS; hỗ trợ ghi đè --privacy theo kết nối.
'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {execFileSync}=require('node:child_process');
const {openDatabase}=require('../db');
const {openMcpStore}=require('../mcp-store');
const {createMcpApp,loadConfig}=require('../mcp-server');
const {PrivacyGuard,parsePrivacyConfig,parseAliases,loadDbSecrets}=require('../mcp-privacy');

const MODERN='2026-07-28',META='io.modelcontextprotocol/';
const ROOT=path.join(__dirname,'..');
const OWNER_EMAIL='duc.hoang@example.com';
const WIFE_EMAIL='lan.tran@example.com';

// ---------- Unit test: cấu hình & bí danh ----------
test('parsePrivacyConfig: mặc định strict, từ chối giá trị lạ, parse MCP_MEMBER_ALIASES',()=>{
  const def=parsePrivacyConfig({});
  assert.equal(def.mode,'strict');
  assert.equal(def.strict,true);
  assert.equal(def.hideHieuHi,true);
  assert.equal(def.hideFacility,false);
  assert.equal(def.txSummaryOnly,false);

  const off=parsePrivacyConfig({MCP_PRIVACY_MODE:'off',MCP_PRIVACY_HIDE_HIEU_HI:'0',MCP_PRIVACY_HIDE_FACILITY:'1',MCP_PRIVACY_TX_SUMMARY_ONLY:'true'});
  assert.equal(off.mode,'off');
  assert.equal(off.strict,false);
  assert.equal(off.hideHieuHi,false);
  assert.equal(off.hideFacility,true);
  assert.equal(off.txSummaryOnly,true);

  assert.throws(()=>parsePrivacyConfig({MCP_PRIVACY_MODE:'partial'}),/MCP_PRIVACY_MODE/);
  assert.deepEqual(parseAliases('bich=Chồng, Nguyễn Thị Lan = Vợ , invalid'),{bich:'Chồng','Nguyễn Thị Lan':'Vợ'});
});

// ---------- Unit test: Lớp 1 — chỉ bí danh thành viên, giữ nguyên nhóm/quỹ ----------
test('Lớp 1: chỉ bí danh hoá thành viên, giữ nguyên tên nhóm (Cả nhà) và quỹ (Quỹ dự trữ), chống dò tên thật',()=>{
  const scopes={
    currentId:'uuid-chong-001',
    defaultId:'grp-canha',
    list:[
      {id:'uuid-chong-001',name:'Hoàng Minh Đức',kind:'profile'},
      {id:'uuid-vo-002',name:'Nguyễn Thị Lan',kind:'shared-profile'},
      {id:'common-house',name:'Tài sản chung',kind:'profile',common:true},
      {id:'fund-black',name:'Quỹ dự trữ',kind:'private-fund'},
      {id:'grp-canha',name:'Cả nhà',kind:'group',memberProfiles:[{id:'uuid-chong-001',name:'Hoàng Minh Đức',fund:false},{id:'uuid-vo-002',name:'Nguyễn Thị Lan',fund:false}]},
      {id:'grp-with-name',name:'Hoàng Minh Đức + Quỹ dự trữ',kind:'group',memberProfiles:[{id:'uuid-chong-001',name:'Hoàng Minh Đức',fund:false},{id:'fund-black',name:'Quỹ dự trữ',fund:true}]}
    ]
  };
  const guard=new PrivacyGuard({
    scopes,
    customAliases:{'Hoàng Minh Đức':'Chồng','Nguyễn Thị Lan':'Vợ'},
    grantEmail:OWNER_EMAIL,
    today:'2026-12-01'
  });

  // Nhận bí danh & id mờ cho thành viên (không phân biệt hoa/thường & dấu)
  assert.equal(guard.resolveScopeInput('Chồng'),'uuid-chong-001');
  assert.equal(guard.resolveScopeInput('chong'),'uuid-chong-001');
  assert.equal(guard.resolveScopeInput('p1'),'uuid-chong-001');
  assert.equal(guard.resolveScopeInput('Vo'),'uuid-vo-002');
  assert.equal(guard.resolveScopeInput('p2'),'uuid-vo-002');

  // Nhận nguyên tên nhóm / quỹ / hồ sơ chung
  assert.equal(guard.resolveScopeInput('Cả nhà'),'grp-canha');
  assert.equal(guard.resolveScopeInput('ca nha'),'grp-canha');
  assert.equal(guard.resolveScopeInput('Quỹ dự trữ'),'fund-black');
  assert.equal(guard.resolveScopeInput('Tài sản chung'),'common-house');
  // Nhóm có tên thành viên bên trong: nhận cả tên đã lọc ("Chồng + Quỹ dự trữ")
  assert.equal(guard.resolveScopeInput('Chồng + Quỹ dự trữ'),'grp-with-name');

  // Từ chối tên thật & UUID thật của thành viên, KHÔNG lộ tên thật hay ánh xạ trong thông báo lỗi
  assert.throws(()=>guard.resolveScopeInput('Hoàng Minh Đức'),err=>{
    assert.equal(err.code,'scope_not_allowed');
    assert.ok(!err.message.includes('Hoàng Minh Đức'),'không lặp tên thật trong lỗi');
    assert.ok(!err.message.includes('Nguyễn Thị Lan'),'không liệt kê tên thật trong lỗi');
    assert.ok(!err.message.includes('uuid-chong-001'),'không lộ UUID thật');
    assert.match(err.message,/Chồng \(p1\)/);
    assert.match(err.message,/Vợ \(p2\)/);
    assert.match(err.message,/Cả nhà/);
    assert.match(err.message,/Quỹ dự trữ/);
    return true;
  });
  assert.throws(()=>guard.resolveScopeInput('uuid-chong-001'),/scope_not_allowed|không tìm thấy/i);

  // Kiểm tra output list_scopes
  const out=guard.sanitizeToolPayload('list_scopes',{
    today:'2026-12-01',
    default:{id:'grp-canha',name:'Cả nhà',kind:'group'},
    current:{id:'uuid-chong-001',name:'Hoàng Minh Đức',kind:'profile'},
    available:[
      {id:'uuid-chong-001',name:'Hoàng Minh Đức',kind:'profile',readOnly:false},
      {id:'uuid-vo-002',name:'Nguyễn Thị Lan',kind:'shared-profile',readOnly:true},
      {id:'common-house',name:'Tài sản chung',kind:'profile',common:true,readOnly:false},
      {id:'fund-black',name:'Quỹ dự trữ',kind:'private-fund',readOnly:false},
      {id:'grp-canha',name:'Cả nhà',kind:'group',readOnly:true,members:[{name:'Hoàng Minh Đức'},{name:'Nguyễn Thị Lan'}]},
      {id:'grp-with-name',name:'Hoàng Minh Đức + Quỹ dự trữ',kind:'group',readOnly:true,members:[{name:'Hoàng Minh Đức'},{name:'Quỹ dự trữ',privateFund:true}]}
    ]
  });
  assert.equal(out.default.name,'Cả nhà');
  assert.equal(out.current.id,'p1');
  assert.equal(out.current.name,'Chồng');
  assert.equal(out.available.find(x=>x.id==='fund-black').name,'Quỹ dự trữ');
  assert.equal(out.available.find(x=>x.id==='common-house').name,'Tài sản chung');
  assert.deepEqual(out.available.find(x=>x.id==='grp-canha').members,[{name:'Chồng'},{name:'Vợ'}]);
  assert.equal(out.available.find(x=>x.id==='grp-with-name').name,'Chồng + Quỹ dự trữ');
  assert.deepEqual(out.available.find(x=>x.id==='grp-with-name').members,[{name:'Chồng'},{name:'Quỹ dự trữ',privateFund:true}]);
});

// ---------- Unit test: Lớp 3 — PII Scrubber bảo toàn số liệu tài chính ----------
test('Lớp 3: che triệt để PII tiếng Việt nhưng KHÔNG làm hỏng số tiền, tỷ lệ %, ngày giao dịch hay tên merchant',()=>{
  const guard=new PrivacyGuard({
    scopes:{list:[{id:'p-1',name:'Hoàng Minh Đức',kind:'profile'},{id:'p-2',name:'Nguyễn Thị Lan',kind:'shared-profile'}]},
    dbSecrets:{
      people:[{name:'Hoàng Gia Huy',birth:'2020-05-09'}],
      births:['1990-03-14','1992-11-25','2020-05-09'],
      secrets:['AIA-UL-998877','CLM-2026-0042'],
      emails:[OWNER_EMAIL,WIFE_EMAIL]
    },
    customAliases:{'Hoàng Minh Đức':'Chồng','Nguyễn Thị Lan':'Vợ','Hoàng Gia Huy':'Bin'}
  });

  // Che tên đầy đủ (có/không dấu, đảo thứ tự, 2 từ cuối), ngày sinh, bí mật, email, BHYT, CCCD, SĐT, địa chỉ, STK/thẻ
  const dirty=[
    'CK cho HOANG MINH DUC (Duc Hoang Minh, Minh Đức) sinh 14/03/1990 và 9/5/2020',
    'Email duc.hoang@example.com hoặc backup@gmail.com',
    'HĐ AIA-UL-998877 bồi thường CLM-2026-0042',
    'BHYT DN4791234567890 CCCD 079090012345 SĐT 0912.345.678 hoặc +84 987 654 321',
    'Địa chỉ: 123 Nguyễn Huệ, Q1, TP.HCM; STK: 19034567890123; TK VCB ***4567; Thẻ 4111-2222-3333-4444; CK 022C123456'
  ].join(' | ');
  const cleaned=guard.scrubText(dirty);

  for(const leak of ['HOANG MINH DUC','Duc Hoang Minh','Minh Đức','14/03/1990','9/5/2020','duc.hoang@example.com','backup@gmail.com','AIA-UL-998877','CLM-2026-0042','DN4791234567890','079090012345','0912.345.678','987 654 321','123 Nguyễn Huệ','19034567890123','4567','4111-2222-3333-4444','022C123456']){
    assert.ok(!cleaned.includes(leak),`còn sót PII: ${leak} trong "${cleaned}"`);
  }
  assert.match(cleaned,/Chồng/);
  assert.match(cleaned,/\[NGÀY_SINH\]/);
  assert.match(cleaned,/\[EMAIL\]/);
  assert.match(cleaned,/\[MÃ_BH\]/);
  assert.match(cleaned,/\[BHYT\]/);
  assert.match(cleaned,/\[CCCD\]/);
  assert.match(cleaned,/\[SDT\]/);
  assert.match(cleaned,/\[ĐỊA_CHỈ\]/);
  assert.match(cleaned,/\[STK\]/);

  // Bảo toàn số liệu tài chính, số thập phân, ngày giao dịch, tên cửa hàng, thuật ngữ tài chính
  const financial='Ngày 2026-11-15: mua tại PAYOO-NTLONGCHAU58089 hết 1.500.000₫ (tỷ lệ 0.345678901, lãi suất 7.25%/năm, tổng 1500000000 VND, bình thường, chuyển khoản)';
  assert.equal(guard.scrubText(financial),financial);
});

// ---------- HTTP End-to-End Test: toàn bộ 4 lớp qua /mcp ----------
async function startPiiWallet(){
  const server=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    const send=data=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({data}))};
    if(url.pathname==='/api/profiles'){
      return send({
        currentId:'prof-bich-real-id',
        profiles:[
          {id:'prof-bich-real-id',name:'Hoàng Minh Đức',common:false,fund:false},
          {id:'prof-giang-real-id',name:'Nguyễn Thị Lan',shared:true,common:false,fund:false},
          {id:'prof-fund-real-id',name:'Quỹ dự trữ',common:false,fund:true},
          {id:'grp-family-id',name:'Cả nhà',group:true,members:['Hoàng Minh Đức','Nguyễn Thị Lan'],memberProfiles:[{id:'prof-bich-real-id',name:'Hoàng Minh Đức',fund:false},{id:'prof-giang-real-id',name:'Nguyễn Thị Lan',fund:false}]}
        ]
      });
    }
    if(url.pathname==='/api/health'){
      return send({
        asOf:'2026-12-01',month:'2026-12',
        netWorth:{current:5_000_000_000,assets:5_200_000_000,debt:200_000_000,composition:[{label:'Tiền mặt',value:500_000_000}],series:[{date:'2026-11-30',value:5_000_000_000}]},
        flow:{rows:[{month:'2026-11',income:100_000_000,expense:40_000_000,livingExpense:35_000_000,exemptExpense:5_000_000,repay:0,saved:60_000_000,rate:0.6}],averageRate:0.6,target:30,window:6},
        runway:{livingCost:35_000_000,regular:30_000_000,big:5_000_000,window:12,categories:[{name:'Ăn uống',amount:15_000_000}],now:{liquid:500_000_000,savings:1_000_000_000,investments:2_000_000_000,others:1_500_000_000,tier1:1_500_000_000,tier2:3_500_000_000,tier3:5_000_000_000,tier1Months:42.8,tier2Months:100,tier3Months:142.8},min:6,target:12,
          bigItems:[{date:'2026-10-01',description:'Học phí cho Hoàng Gia Huy',category:'Giáo dục',member:'Hoàng Minh Đức',amount:30_000_000,reason:'lớn'}],
          memberWarnings:[{member:'Nguyễn Thị Lan',months:3,recent:2_000_000,previous:15_000_000}]},
        runwayPlan:{
          children:[{name:'Hoàng Gia Huy',birth:'2020-05-09'}],
          pension:{people:[{id:'prof-bich-real-id',label:'Hoàng Minh Đức',birth:'1990-03-14',monthly:12_000_000,startDate:'2052-03',eligibleNow:false}]}
        },
        debt:{total:200_000_000,rows:[{name:'Vay mua nhà VCB',amount:150_000_000,kind:'loan'},{name:'Lê Văn Hùng',amount:50_000_000,kind:'personal'}],receivables:80_000_000,allowance:0,toAssets:0.04,toIncome:0.17,serviceRatio:0.1,monthlyRepay:10_000_000,monthlyIncome:100_000_000,warn:30,danger:40},
        budget:{limit:40_000_000,spent:10_000_000,percent:25,unbudgetedCount:0},
        categories:{map:{'Ăn uống':'living'},groups:[{key:'living',label:'Chi phí sinh hoạt'}]}
      });
    }
    if(url.pathname==='/api/accounts'){
      return send([
        {id:'1',name:'VCB Hoàng Minh Đức 19034567890123',group:'Ngân hàng',balance:350_000_000,active:true,profileName:'Hoàng Minh Đức'},
        {id:'2',name:'TCB Nguyễn Thị Lan ***8899',group:'Ngân hàng',balance:150_000_000,active:true,profileName:'Nguyễn Thị Lan'}
      ]);
    }
    if(url.pathname==='/api/cards'){
      return send({
        asOf:'2026-12-01',
        cards:[{
          id:'9',name:'VIB Hoàng Minh Đức 4111-2222-3333-4444',active:true,configured:true,debt:12_000_000,limit:100_000_000,available:88_000_000,utilization:12,
          meta:{bank:'VIB',ref:{last4:'4444',accountNo:'00998877665544'},statementDay:15,dueOffset:25},
          payFrom:{name:'VCB Hoàng Minh Đức 19034567890123',balance:350_000_000},
          entries:[{date:'2026-11-20',kind:'spend',amount:1_250_000,description:'PAYOO-NTLONGCHAU58089 SĐT 0912345678'}]
        }]
      });
    }
    if(url.pathname==='/api/insurance'){
      return send({
        asOf:'2026-12-01',group:true,summary:{count:1,totalSumAssured:2_000_000_000},
        contracts:[{
          id:7,kind:'life',name:'AIA Khỏe Trọn Vẹn - Hoàng Minh Đức',insurer:'AIA',policyNo:'AIA-UL-998877',policyholder:'Hoàng Minh Đức',
          insured:'Hoàng Minh Đức',insuredBirth:'1990-03-14',beneficiary:'Nguyễn Thị Lan',status:'active',sumAssured:2_000_000_000,premiumAmount:30_000_000,
          notes:'Sinh ngày 14/03/1990, CCCD 079090012345, email duc.hoang@example.com',
          benefits:[{product:'Chính',category:'life',name:'Tử vong',amount:2_000_000_000,basis:'100% STBH',conditions:'',waitingDays:0,endDate:'2060-01-01'}],
          claims:[{id:1,claimNo:'CLM-2026-0042',treatmentDate:'2026-10-10',facility:'Bệnh viện Vinmec',diagnosis:'Khám tổng quát',claimed:5_000_000,approved:4_500_000,status:'approved',note:'BHYT DN4791234567890',source:'/local/uploads/hoa-don-tin.pdf'}]
        }],
        coverage:[{insured:'Hoàng Minh Đức',totals:{life:2_000_000_000},contracts:['AIA Khỏe Trọn Vẹn - Hoàng Minh Đức']}]
      });
    }
    if(url.pathname==='/api/social-insurance'){
      return send({
        available:true,group:true,
        people:[{profileName:'Hoàng Minh Đức',configured:true,person:{birth:'1990-03-14',sex:'male'},paid:{months:120},pension:{estimatedMonthly:11_500_000},notes:['SĐT liên hệ 0909123456']}]
      });
    }
    if(url.pathname==='/api/goals'){
      return send({
        today:'2026-12-01',summary:{count:1,requiredMonthly:10_000_000},
        goals:[{
          id:15,name:'Học phí cho Hoàng Gia Huy',kind:'save',status:'active',targetDate:'2038-09-01',
          owner:{label:'Hoàng Minh Đức'},
          sharedWith:[{label:'',email:WIFE_EMAIL},{label:'Nguyễn Thị Lan',email:WIFE_EMAIL}],
          view:{status:'on_track',percent:25,current:250_000_000,goalAmount:1_000_000_000,remaining:750_000_000,regular:true,requiredMonthly:10_000_000}
        }]
      });
    }
    if(url.pathname==='/api/debt-report'){
      return send({
        owing:{outstanding:50_000_000,issued:50_000_000,settled:0,progress:0,rows:[{name:'Lê Văn Hùng',balance:50_000_000}]},
        lending:{outstanding:80_000_000,issued:100_000_000,settled:20_000_000,progress:20,provision:0,booked:0,rows:[{name:'Trần Quốc Bảo',balance:80_000_000,issued:100_000_000,settled:20_000_000,level:1,oldest:'2026-01-15',provision:0}]}
      });
    }
    if(url.pathname==='/api/transactions'){
      return send([
        {id:'101',date:'2026-11-25',type:'withdrawal',amount:2_500_000,category:'Ăn uống',subcategory:'Siêu thị',description:'CK Hoàng Minh Đức SĐT 0912345678 STK 19034567890123 PAYOO-NTLONGCHAU58089',sourceName:'VCB Hoàng Minh Đức 19034567890123',destinationName:'Siêu thị',tags:[],profileName:'Hoàng Minh Đức'}
      ]);
    }
    if(url.pathname==='/api/group/breakdown'){
      return send({
        asOf:'2026-12-01',
        members:[{name:'Hoàng Minh Đức',label:'Hoàng Minh Đức',netWorth:3_000_000_000},{name:'Nguyễn Thị Lan',label:'Nguyễn Thị Lan',netWorth:2_000_000_000}],
        people:{'Hoàng Minh Đức':1_200_000_000,'Nguyễn Thị Lan':800_000_000},
        commonTotal:2_000_000_000,unattributed:0,total:5_000_000_000,
        accounts:[{name:'Sổ tiết kiệm chung 19034567890123',profile:'Tài sản chung',balance:2_000_000_000,contributors:{'Hoàng Minh Đức':1_200_000_000,'Nguyễn Thị Lan':800_000_000},other:0}]
      });
    }
    res.writeHead(404,{'Content-Type':'application/json'});res.end(JSON.stringify({message:'Not found'}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {port:server.address().port,close:()=>{server.closeAllConnections?.();return new Promise(resolve=>server.close(resolve))}};
}

async function rpc(base,token,method,params={}){
  const body={jsonrpc:'2.0',id:1,method,params:{...params,_meta:{[`${META}protocolVersion`]:MODERN,[`${META}clientInfo`]:{name:'test',version:'1'},[`${META}clientCapabilities`]:{}}}};
  const headers={'Content-Type':'application/json',Accept:'application/json',Authorization:`Bearer ${token}`,'MCP-Protocol-Version':MODERN,'Mcp-Method':method};
  if(params.name&&['tools/call','prompts/get'].includes(method))headers['Mcp-Name']=params.name;
  const response=await fetch(`${base}/mcp`,{method:'POST',headers,body:JSON.stringify(body)});
  return {status:response.status,json:await response.json()};
}
const extractPayload=reply=>{
  const text=reply.json.result.content.map(c=>c.text).join('\n');
  const m=/<ket_qua_cong_cu[^>]*>\n([\s\S]*?)\n<\/ket_qua_cong_cu>/.exec(text);
  return {isError:reply.json.result.isError,text,data:m?JSON.parse(m[1]):null};
};

test('HTTP E2E (4 lớp): mặc định strict ẩn toàn bộ PII, giữ số liệu tài chính, giữ tên nhóm/quỹ, hỗ trợ --privacy off theo kết nối',async()=>{
  const wallet=await startPiiWallet();
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fw-mcp-privacy-'));
  const dbFile=path.join(dir,'wallet.db');
  const appStore=openDatabase(dbFile);
  const store=openMcpStore(dbFile);
  let server=null;
  try{
    const expires=new Date(Date.now()+3600e3).toISOString();
    appStore.createAuthSession({tokenHash:crypto.randomBytes(32).toString('hex'),email:OWNER_EMAIL,owner:true,profileIds:[],expiresAt:expires});

    // Nạp dữ liệu PII thật vào SQLite để kiểm loadDbSecrets()
    const cid=appStore.saveInsuranceContract(null,{
      profileId:'prof-bich-real-id',kind:'life',name:'AIA Khỏe Trọn Vẹn',insurer:'AIA',policyNo:'AIA-UL-998877',
      policyholder:'Hoàng Minh Đức',insured:'Hoàng Minh Đức',insuredBirth:'1990-03-14',beneficiary:'Nguyễn Thị Lan',
      startDate:'2020-01-01',endDate:null,status:'active',premiumAmount:30_000_000,premiumPeriod:'year',anchorDate:null,
      graceDays:0,mandatoryYears:3,sumAssured:2_000_000_000,asset:1,accountId:null,openingCost:0,assumedRate:null,
      adminFeeMonth:0,guarantee:null,costSchedule:null,benefits:null,notes:''
    });
    appStore.saveInsuranceClaim(null,{contractId:cid,claimNo:'CLM-2026-0042',treatmentDate:'2026-10-10',endDate:null,approvedDate:null,facility:'Bệnh viện Vinmec',diagnosis:'Khám',claimed:5_000_000,approved:4_500_000,status:'approved',note:'',source:'hoa-don.pdf',lines:[]});
    appStore.saveSocialPerson('prof-bich-real-id',{birth:'1990-03-14',sex:'male'});
    appStore.saveSetting('runway_targets',{'grp-family-id':{children:[{name:'Hoàng Gia Huy',birth:'2020-05-09'}]}});

    const loaded=loadDbSecrets(dbFile);
    assert.ok(loaded.secrets.includes('AIA-UL-998877')&&loaded.secrets.includes('CLM-2026-0042'));
    assert.ok(loaded.births.includes('1990-03-14')&&loaded.births.includes('2020-05-09'));
    assert.ok(loaded.emails.includes(OWNER_EMAIL));

    // Không truyền MCP_PRIVACY_MODE → mặc định strict!
    const config=loadConfig({
      WALLET_UI_URL:`http://127.0.0.1:${wallet.port}`,
      WALLET_DB_FILE:dbFile,
      ALLOWED_HOSTS:'localhost,127.0.0.1',
      MCP_MEMBER_ALIASES:'Hoàng Minh Đức=Chồng,Nguyễn Thị Lan=Vợ,Hoàng Gia Huy=Bin,Lê Văn Hùng=Anh-H'
    });
    assert.equal(config.privacy.mode,'strict');
    const sessions={cookieFor:()=>`homewallet_session=${'a'.repeat(64)}`,wasKilled:()=>false,forget(){}};
    const app=createMcpApp({config,store,sessions});
    server=http.createServer(app.handler);
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base=`http://127.0.0.1:${server.address().port}`;
    // Kết nối mặc định (strict) dù cấp canWrite:true vẫn bị chặn ghi sổ & công cụ nhạy cảm
    const {token:strictToken}=store.createStaticToken({email:OWNER_EMAIL,owner:true,profileIds:[],label:'Claude Web',canWrite:true,allowedScopes:null,days:30});

    // Lớp 4: discover & tools/list & prompts/list
    const discover=await rpc(base,strictToken,'server/discover');
    assert.match(discover.json.result.instructions,/MCP_PRIVACY_MODE=strict/);
    assert.match(discover.json.result.instructions,/Không hỏi hoặc yêu cầu/);

    const listed=(await rpc(base,strictToken,'tools/list')).json.result.tools.map(t=>t.name);
    assert.ok(!listed.some(n=>/^propose_|_proposal$/.test(n)),'strict chặn toàn bộ tool ghi sổ');
    assert.ok(!listed.includes('audit_card_statement'),'strict chặn audit_card_statement');
    assert.ok(!listed.includes('audit_account_statement'),'strict chặn audit_account_statement');
    assert.ok(!listed.includes('tra_so_hieu_hi'),'strict ẩn tra_so_hieu_hi mặc định');
    assert.ok(listed.includes('get_financial_overview')&&listed.includes('get_insurance')&&listed.includes('get_financial_freedom'));

    const prompts=(await rpc(base,strictToken,'prompts/list')).json.result.prompts;
    assert.ok(!prompts.some(p=>p.name==='ghi_giao_dich'),'strict không hiện prompt ghi sổ');
    assert.ok(!JSON.stringify(prompts).includes('Bích'),'prompt strict không chứa biệt danh thật');

    // Gọi trực tiếp tool bị chặn → bị từ chối
    const blockedCall=await rpc(base,strictToken,'tools/call',{name:'tra_so_hieu_hi',arguments:{name:'An'}});
    assert.ok(blockedCall.json.error,'tra_so_hieu_hi bị từ chối ở cấp protocol');

    // Gọi lần lượt mọi tool tài chính quan trọng và kiểm tra KHÔNG CÓ PII lọt ra, số liệu tài chính giữ nguyên
    const FORBIDDEN_PII=[
      'Hoàng Minh Đức','Minh Đức','Nguyễn Thị Lan','Thị Lan','Hoàng Gia Huy','Gia Huy',
      'prof-bich-real-id','prof-giang-real-id',
      '1990-03-14','14/03/1990','2020-05-09','09/05/2020',
      OWNER_EMAIL,WIFE_EMAIL,
      'AIA-UL-998877','CLM-2026-0042',
      '19034567890123','00998877665544','4111-2222-3333-4444','***8899','***4444','***0123',
      '079090012345','DN4791234567890','0912345678','0909123456',
      'hoa-don-tin.pdf','Lê Văn Hùng'
    ];
    const assertClean=(label,res)=>{
      assert.equal(res.isError,false,`${label} lỗi: ${res.text}`);
      for(const leak of FORBIDDEN_PII){
        assert.ok(!res.text.includes(leak),`${label} bị lọt PII "${leak}": ${res.text}`);
      }
    };

    const scopes=extractPayload(await rpc(base,strictToken,'tools/call',{name:'list_scopes',arguments:{}}));
    assertClean('list_scopes',scopes);
    assert.equal(scopes.data.default.name,'Cả nhà');
    assert.equal(scopes.data.current.name,'Chồng');
    assert.equal(scopes.data.current.id,'p1');
    assert.ok(scopes.data.available.some(x=>x.name==='Quỹ dự trữ'),'giữ nguyên tên Quỹ dự trữ');

    // Dò tên thật ở scope → bị từ chối, không lộ tên thật
    const probe=extractPayload(await rpc(base,strictToken,'tools/call',{name:'get_financial_overview',arguments:{scope:'Hoàng Minh Đức'}}));
    assert.equal(probe.isError,true);
    assert.ok(!probe.text.includes('Hoàng Minh Đức')&&!probe.text.includes('Nguyễn Thị Lan'));
    assert.match(probe.text,/Chồng \(p1\)/);

    // Gọi bằng bí danh "Chồng" và nhóm "Cả nhà" → thành công & giữ số liệu tài chính
    const ov=extractPayload(await rpc(base,strictToken,'tools/call',{name:'get_financial_overview',arguments:{scope:'Chồng'}}));
    assertClean('get_financial_overview',ov);
    assert.equal(ov.data.scope,'Chồng');
    assert.equal(ov.data.netWorth.current,5_000_000_000);

    const accs=extractPayload(await rpc(base,strictToken,'tools/call',{name:'get_accounts',arguments:{scope:'Cả nhà'}}));
    assertClean('get_accounts',accs);
    assert.equal(accs.data.scope,'Cả nhà');
    assert.equal(accs.data.accounts[0].balance,350_000_000);
    assert.equal(accs.data.accounts[0].profile,'Chồng');
    assert.match(accs.data.accounts[0].name,/\[STK\]/);

    const cards=extractPayload(await rpc(base,strictToken,'tools/call',{name:'get_credit_cards',arguments:{scope:'Cả nhà'}}));
    assertClean('get_credit_cards',cards);
    assert.equal(cards.data.cards[0].ref,undefined,'bỏ ref (last4, accountNo)');
    assert.equal(cards.data.cards[0].debt,12_000_000);
    assert.match(cards.data.cards[0].recentEntries[0].description,/PAYOO-NTLONGCHAU58089/);

    const ins=extractPayload(await rpc(base,strictToken,'tools/call',{name:'get_insurance',arguments:{scope:'Cả nhà'}}));
    assertClean('get_insurance',ins);
    assert.equal(ins.data.contracts[0].hasPolicyNo,true);
    assert.equal(ins.data.contracts[0].policyNo,undefined);
    assert.equal(ins.data.contracts[0].policyholder,undefined);
    assert.equal(ins.data.contracts[0].insured,'Chồng');
    assert.equal(ins.data.contracts[0].sumAssured,2_000_000_000);

    const insDetail=extractPayload(await rpc(base,strictToken,'tools/call',{name:'get_insurance_contract',arguments:{scope:'Cả nhà',contract_id:7}}));
    assertClean('get_insurance_contract',insDetail);
    assert.equal(insDetail.data.claims[0].hasClaimNo,true);
    assert.equal(insDetail.data.claims[0].claimNo,undefined);
    assert.equal(insDetail.data.claims[0].source,undefined);
    assert.equal(insDetail.data.claims[0].approved,4_500_000);

    const social=extractPayload(await rpc(base,strictToken,'tools/call',{name:'get_social_insurance',arguments:{scope:'Cả nhà'}}));
    assertClean('get_social_insurance',social);
    assert.equal(social.data.people[0].profile,'Chồng');
    assert.equal(social.data.people[0].pension.estimatedMonthly,11_500_000);

    const freedom=extractPayload(await rpc(base,strictToken,'tools/call',{name:'get_financial_freedom',arguments:{scope:'Cả nhà'}}));
    assertClean('get_financial_freedom',freedom);
    assert.equal(freedom.data.children[0].name,'Bin');
    assert.equal(freedom.data.children[0].birth,undefined);
    assert.equal(freedom.data.children[0].age,6);
    assert.equal(freedom.data.livingCost.perMonth,35_000_000);

    const goals=extractPayload(await rpc(base,strictToken,'tools/call',{name:'get_goals',arguments:{scope:'Cả nhà'}}));
    assertClean('get_goals',goals);
    assert.equal(goals.data.goals[0].owner,'Chồng');
    assert.deepEqual(goals.data.goals[0].sharedWith,['Vợ']);
    assert.equal(goals.data.goals[0].goalAmount,1_000_000_000);

    const debts=extractPayload(await rpc(base,strictToken,'tools/call',{name:'get_debts',arguments:{scope:'Cả nhà'}}));
    assertClean('get_debts',debts);
    // Có bí danh cấu hình → bí danh; không ai đặt bí danh → giữ tên (người dùng chọn vậy).
    assert.equal(debts.data.iOwe.borrowedFromPeople.rows[0].name,'Anh-H');
    assert.equal(debts.data.owedToMe.rows[0].name,'Trần Quốc Bảo');
    assert.equal(debts.data.iOwe.items.find(x=>x.kind==='loan').name,'Vay mua nhà VCB');
    assert.equal(debts.data.iOwe.items.find(x=>x.kind==='personal').name,'Anh-H');

    const txs=extractPayload(await rpc(base,strictToken,'tools/call',{name:'search_transactions',arguments:{scope:'Cả nhà',start:'2026-11-01',end:'2026-12-01'}}));
    assertClean('search_transactions',txs);
    assert.equal(txs.data.transactions[0].amount,2_500_000);
    assert.equal(txs.data.transactions[0].date,'2026-11-25');
    assert.match(txs.data.transactions[0].description,/PAYOO-NTLONGCHAU58089/);

    const breakdown=extractPayload(await rpc(base,strictToken,'tools/call',{name:'get_group_breakdown',arguments:{scope:'Cả nhà'}}));
    assertClean('get_group_breakdown',breakdown);
    assert.equal(breakdown.data.contributedToCommon['Chồng'],1_200_000_000);
    assert.equal(breakdown.data.contributedToCommon['Vợ'],800_000_000);

    // Kiểm tra ghi đè per-grant qua mcp-admin --privacy off
    const outAdmin=execFileSync(process.execPath,[path.join(ROOT,'mcp-admin.js'),'token','--email',OWNER_EMAIL,'--label','Local Dev','--write','--privacy','off','--days','7'],{env:{...process.env,WALLET_DB_FILE:dbFile},encoding:'utf8'});
    const offToken=outAdmin.match(/fwmcp_[A-Za-z0-9_-]+/)[0];
    assert.match(outAdmin,/riêng tư: off/);
    const offTools=(await rpc(base,offToken,'tools/list')).json.result.tools.map(t=>t.name);
    assert.equal(offTools.length,38,'grant --privacy off giữ đầy đủ công cụ ghi & đọc');
    const offScopes=extractPayload(await rpc(base,offToken,'tools/call',{name:'list_scopes',arguments:{}}));
    assert.equal(offScopes.data.current.name,'Hoàng Minh Đức','grant --privacy off trả nguyên tên thật');
  }finally{
    if(server){server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve))}
    await wallet.close();
    store.close();
    appStore.close?.();
    fs.rmSync(dir,{recursive:true,force:true});
  }
});
