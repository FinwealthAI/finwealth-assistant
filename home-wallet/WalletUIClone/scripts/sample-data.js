#!/usr/bin/env node
'use strict';
// DỮ LIỆU MẪU (toàn bộ là dữ liệu GIẢ, tên bịa, email @example.com) để chạy thử / kiểm thử Wallet UI mà không đụng database thật.
//
// Tạo ra trong một thư mục (mặc định: thư mục tạm mới):
//   wallet-ui.db        SQLite của app (đúng schema db.js + bảng mcp_ của mcp-store.js): 2 hộ, phiên đăng nhập giả, ngân sách nhóm,
//                       mục tiêu, bảo hiểm (hợp đồng, quyền lợi, sao kê, bồi thường, gán phí), BHXH, sổ hiếu hỉ, kết nối MCP giả (strict/off)...
//   profiles.json       hồ sơ/nhóm trỏ tới token của Firefly GIẢ
//   gold-price.json, fx-rates.json   giá giả có fetchedOn = hôm nay (app không gọi mạng)
//   sample.env          biến môi trường để chạy server.js / mcp-server.js với các tệp trên
//   config/             tệp *.local.json giả (WALLET_CONFIG_DIR) để thử phần cấu hình riêng
// Firefly III thật (MariaDB) không cần: startSampleFirefly() dựng một Firefly GIẢ trong bộ nhớ (API /api/v1 tối thiểu + trang /login),
// có tài khoản, giao dịch cả năm 2026, hạng mục, ngân sách, hóa đơn, vay nội bộ. Dữ liệu tất định (hạt giống cố định).
//
// Cách dùng (từ thư mục WalletUIClone):
//   node scripts/sample-data.js [--out <thư mục>] [--firefly-port 8099] [--serve]
//     --out           nơi ghi các tệp (mặc định mktemp). KHÔNG trỏ vào data/ hay firefly-iii/import/.
//     --firefly-port  cổng Firefly giả ghi vào sample.env (mặc định 8099)
//     --serve         chạy luôn Firefly giả ở cổng đó (Ctrl+C để dừng)
//   rồi ở cửa sổ khác:  set -a; . <thư mục>/sample.env; set +a; node server.js
//   đăng nhập: a@example.com / mat-khau-mau-a-123 (chủ), b@ d@ e@ tương tự (mat-khau-mau-b-123...), hoặc dùng sẵn cookie
//   homewallet_session=<SESSION_TOKENS.a> ghi trong sample.env.
// Dùng trong code/test: const s=require('./scripts/sample-data'); s.writeSample(dir); const ff=await s.startSampleFirefly();
const fs=require('fs');
const os=require('os');
const path=require('path');
const crypto=require('crypto');
const http=require('http');
const internalLoan=require('../internal-loan');

const YEAR=2026,LAST_DAY='2026-12-10';
const hex=label=>crypto.createHash('sha256').update(`sample-data:${label}`).digest('hex');
const sha=value=>crypto.createHash('sha256').update(String(value)).digest('hex');

// ---- Người dùng Firefly giả: a là chủ (role owner) giữ token của 3 hồ sơ; b, d, e là user thường ----
const USERS={a:'a@example.com',b:'b@example.com',d:'d@example.com',e:'e@example.com'};
const PASSWORDS={[USERS.a]:'mat-khau-mau-a-123',[USERS.b]:'mat-khau-mau-b-123',[USERS.d]:'mat-khau-mau-d-123',[USERS.e]:'mat-khau-mau-e-123'};
const TOKENS={a:hex('tok-a'),nha1:hex('tok-nha1'),quy:hex('tok-quy'),b:hex('tok-b'),d:hex('tok-d'),nha2:hex('tok-nha2'),e:hex('tok-e')};
const TOKEN_USER={a:'a',nha1:'a',quy:'a',b:'b',d:'d',nha2:'d',e:'e'};
const P={a:'p-van-a',b:'p-thi-b',nha1:'p-nha-ab',quy:'p-quy-a',d:'p-van-d',e:'p-thi-e',nha2:'p-nha-de'};
const G={nha1:'g-ca-nha-ab',nha2:'g-ca-nha-de'};
// Họ tên đầy đủ (bịa) chỉ nằm trong hợp đồng bảo hiểm / BHXH: để kiểm chế độ riêng tư strict của MCP không làm lộ.
const PEOPLE={a:'Nguyễn Văn A',b:'Trần Thị B',c:'Nguyễn Bé C',d:'Lê Văn D',e:'Phạm Thị E'};
const PROFILES={
  profiles:[
    {id:P.a,name:'Văn A',token:TOKENS.a,contributor:'A'},
    {id:P.nha1,name:'Nhà A-B',token:TOKENS.nha1,common:true},
    {id:P.quy,name:'Quỹ riêng A',token:TOKENS.quy,fund:true,fundOwner:P.a},
    {id:P.b,name:'Thị B',token:TOKENS.b,contributor:'B'},
    {id:P.d,name:'Văn D',token:TOKENS.d,contributor:'D'},
    {id:P.nha2,name:'Nhà D-E',token:TOKENS.nha2,common:true},
    {id:P.e,name:'Thị E',token:TOKENS.e,contributor:'E'}
  ],
  groups:[
    {id:G.nha1,name:'Cả nhà A-B',members:[P.a,P.nha1,P.b]},
    {id:G.nha2,name:'Cả nhà D-E',members:[P.d,P.nha2,P.e],anyMember:true}
  ]
};
// Phiên đăng nhập web có sẵn (cookie homewallet_session) và token MCP cố định: chỉ là chuỗi giả, DB lưu băm SHA-256.
const SESSION_TOKENS={a:hex('session-a'),b:hex('session-b'),d:hex('session-d'),e:hex('session-e')};
const MCP_TOKENS={strict:`fwmcp_mau_strict_${hex('mcp-strict').slice(0,32)}`,off:`fwmcp_mau_off_${hex('mcp-off').slice(0,32)}`,member:`fwmcp_mau_member_${hex('mcp-member').slice(0,32)}`};

// PRNG tất định (mulberry32).
function rng(seed){let s=seed>>>0;return ()=>{s=(s+0x6D2B79F5)>>>0;let t=s;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296}}
const pad=n=>String(n).padStart(2,'0');
const day=(month,d)=>`${YEAR}-${pad(month)}-${pad(d)}`;

// ---- Dữ liệu Firefly giả ----
function buildFireflyData(){
  const random=rng(20260101),between=(min,max)=>Math.round((min+random()*(max-min))/10000)*10000;
  const accounts=[],transactions=[],categories=new Map(),budgets=[],bills=[];
  let nextCategory=1,nextJournal=5000;
  const acc=(key,id,name,balance,extra={})=>accounts.push({token:TOKENS[key],id:String(id),name,balance,type:'asset',role:'defaultAsset',notes:'',active:true,openingDate:'2025-12-31',...extra});
  const card={bank:'Ngân hàng Y',limit:50e6,statementDay:20,minPayPct:5,apr:30,dueDay:5,payFromId:'102',annualFee:{amount:500000,month:3,day:1,waiveSpend:0}};
  acc('a',101,'Ví tiền mặt A',3e6,{role:'cashWalletAsset'});
  acc('a',102,'Ngân hàng X - A',25e6);
  acc('a',103,'Sổ tiết kiệm X 6 tháng',100e6,{role:'savingAsset'});
  acc('a',104,'Thẻ tín dụng Y',-4.5e6,{role:'ccAsset',notes:`[WALLET_CARD]${JSON.stringify(card)}`});
  acc('a',105,'099C000001',20e6);
  acc('a',106,'Vay mua xe Ngân hàng X',-150e6,{type:'liabilities',liabilityType:'loan',liabilityDirection:'debit',interest:'9',interestPeriod:'yearly'});
  acc('a',107,'Cho vay bạn F',8e6,{type:'liabilities',liabilityDirection:'credit'});
  acc('a',108,'Nợ nội bộ - B',10e6,{type:'liabilities',liabilityDirection:'credit',notes:internalLoan.accountMarker(P.b)});
  acc('nha1',121,'Tài khoản chung A-B',15e6);
  acc('nha1',122,'Sổ tiết kiệm chung',200e6,{role:'savingAsset'});
  acc('nha1',123,'Cash A',2e6,{role:'cashWalletAsset'});
  acc('nha1',124,'Quỹ du lịch bé C',6e6);
  acc('quy',131,'Ví quỹ riêng',5e6);
  acc('b',141,'Ví tiền mặt B',2e6,{role:'cashWalletAsset'});
  acc('b',142,'Ngân hàng Z - B',18e6);
  acc('b',143,'Nợ nội bộ - A',-10e6,{type:'liabilities',liabilityDirection:'debit',notes:internalLoan.accountMarker(P.a)});
  acc('d',151,'Ngân hàng X - D',40e6);
  acc('d',152,'Ví tiền mặt D',1e6,{role:'cashWalletAsset'});
  acc('nha2',161,'Tài khoản chung D-E',10e6);
  acc('nha2',162,'Sổ tiết kiệm D-E',80e6,{role:'savingAsset'});
  acc('e',171,'Ngân hàng Z - E',22e6);
  // Tài khoản chi/thu (Firefly tự tạo khi ghi): mỗi token một cặp.
  let other=900;const expenseOf={},revenueOf={};
  for(const key of Object.keys(TOKENS)){expenseOf[key]=String(other++);revenueOf[key]=String(other++);acc(key,expenseOf[key],'Chi tiêu chung',0,{type:'expense'});acc(key,revenueOf[key],'Nguồn thu',0,{type:'revenue'})}
  const nameOf=id=>accounts.find(item=>item.id===String(id))?.name||'';
  const category=(key,name)=>{const id=`${TOKENS[key]}:${name}`;if(!categories.has(id))categories.set(id,{token:TOKENS[key],id:String(nextCategory++),name});return categories.get(id)};
  budgets.push({token:TOKENS.a,id:'1',name:'Ăn uống',limit:6e6},{token:TOKENS.a,id:'2',name:'Đi lại',limit:2e6},{token:TOKENS.b,id:'3',name:'Mua sắm',limit:3e6});
  bills.push({token:TOKENS.a,id:'1',name:'Internet',amount:300000,date:'2026-01-05',freq:'monthly'},{token:TOKENS.nha1,id:'2',name:'Tiền điện',amount:1e6,date:'2026-01-10',freq:'monthly'},{token:TOKENS.nha1,id:'3',name:'Học phí bé C',amount:6e6,date:'2026-01-15',freq:'quarterly'});
  const tx=(key,type,date,amount,description,{from,to,cat,sub,budget,bill,tags=[],notes='',external}={})=>{
    if(date>LAST_DAY)return null;
    const source=from??(type==='deposit'?revenueOf[key]:null),destination=to??(type==='withdrawal'?expenseOf[key]:null),c=cat?category(key,cat):null;
    const b=budget?budgets.find(item=>item.token===TOKENS[key]&&item.name===budget):null,bl=bill?bills.find(item=>item.token===TOKENS[key]&&item.name===bill):null;
    const id=String(nextJournal++);
    const row={token:TOKENS[key],id,journalId:id,type,date:`${date}T00:00:00+07:00`,amount,description,source_id:String(source),source_name:nameOf(source),destination_id:String(destination),destination_name:nameOf(destination),
      category_id:c?.id||null,category_name:c?.name||null,budget_id:b?.id||null,budget_name:b?.name||null,bill_id:bl?.id||null,bill_name:bl?.name||null,
      tags:[...tags,...(sub?[`homewallet-subcategory:${sub}`]:[])],notes,external_id:external||null};
    transactions.push(row);return row;
  };
  for(let m=1;m<=12;m++){
    // Hộ 1: A
    tx('a','deposit',day(m,5),30e6,'Lương tháng',{to:102,cat:'Lương'});
    for(let i=0;i<3;i++)tx('a','withdrawal',day(m,3+i*8),between(150000,600000),'Ăn trưa với đồng nghiệp',{from:101,cat:'Ăn tiệm',budget:'Ăn uống'});
    tx('a','withdrawal',day(m,8),between(1e6,2e6),'Đi chợ cuối tuần',{from:101,cat:'Ăn ở nhà',sub:'Đi chợ/siêu thị',budget:'Ăn uống'});
    tx('a','withdrawal',day(m,12),between(300000,500000),'Đổ xăng xe máy',{from:102,cat:'Đi lại',sub:'Xăng xe',budget:'Đi lại'});
    tx('a','withdrawal',day(m,6),300000,'Cước internet',{from:102,cat:'Dịch vụ sinh hoạt',sub:'Internet',bill:'Internet'});
    tx('a','withdrawal',day(m,14),between(500000,1500000),'Mua áo sơ mi',{from:104,cat:'Trang phục',sub:'Quần áo'});
    tx('a','transfer',day(m,4),3e6,'Thanh toán thẻ tín dụng Y',{from:102,to:104});
    tx('a','withdrawal',day(m,10),2e6,'Gửi tiền cho ba mẹ',{from:102,cat:'Phụng dưỡng ba mẹ'});
    tx('a','withdrawal',day(m,25),5e6,'Trả góp vay mua xe',{from:102,to:106,cat:'Trả nợ'});
    // Hộ 1: hồ sơ chung
    tx('nha1','deposit',day(m,6),10e6,'Góp quỹ chung từ A',{to:121,cat:'Góp vốn'});
    tx('nha1','withdrawal',day(m,11),between(800000,1200000),'Tiền điện tháng',{from:121,cat:'Dịch vụ sinh hoạt',sub:'Điện',bill:'Tiền điện'});
    tx('nha1','withdrawal',day(m,9),1.5e6,'Sữa cho bé C',{from:121,cat:'Con cái',sub:'Sữa'});
    if(m%3===1)tx('nha1','withdrawal',day(m,16),6e6,'Học phí bé C quý',{from:121,cat:'Con cái',sub:'Học phí',bill:'Học phí bé C'});
    // Hộ 1: B
    tx('b','deposit',day(m,5),20e6,'Lương tháng',{to:142,cat:'Lương'});
    tx('b','withdrawal',day(m,7),between(200000,500000),'Cà phê với bạn',{from:141,cat:'Ăn tiệm',sub:'Cafe'});
    tx('b','withdrawal',day(m,15),between(500000,1000000),'Làm tóc',{from:142,cat:'Trang phục',sub:'Làm đẹp',budget:'Mua sắm'});
    // Hộ 2
    tx('d','deposit',day(m,5),25e6,'Lương tháng',{to:151,cat:'Lương'});
    tx('d','withdrawal',day(m,9),between(1e6,3e6),'Ăn tối cả nhà',{from:152,cat:'Ăn tiệm'});
    tx('nha2','deposit',day(m,6),8e6,'Góp quỹ chung',{to:161,cat:'Góp vốn'});
    tx('nha2','withdrawal',day(m,12),between(700000,1100000),'Tiền nước và điện',{from:161,cat:'Dịch vụ sinh hoạt',sub:'Điện'});
    tx('e','deposit',day(m,5),18e6,'Lương tháng',{to:171,cat:'Lương'});
    tx('e','withdrawal',day(m,13),between(300000,900000),'Mua sách',{from:171,cat:'Phát triển bản thân',sub:'Học hành'});
  }
  // Sự kiện riêng lẻ (id cố định theo thứ tự, dùng để gán bảo hiểm / hiếu hỉ trong DB).
  const special={
    premiumLife:tx('a','withdrawal','2026-03-01',12e6,'Phí bảo hiểm nhân thọ liên kết',{from:102,cat:'Bảo hiểm',sub:'Bảo hiểm nhân thọ'}),
    premiumHealth:tx('b','withdrawal','2026-01-20',8e6,'Phí bảo hiểm sức khỏe năm',{from:142,cat:'Bảo hiểm',sub:'Bảo hiểm sức khỏe'}),
    clinic:tx('b','withdrawal','2026-05-18',5e6,'Khám và điều trị ngoại trú',{from:142,cat:'Sức khỏe',sub:'Khám chữa bệnh'}),
    claim:tx('b','deposit','2026-06-10',4e6,'Tiền bồi thường bảo hiểm',{to:142,cat:'Claim bảo hiểm'}),
    wedding:tx('a','withdrawal','2026-04-12',1e6,'Mừng cưới bạn F',{from:101,cat:'Lễ nghĩa',sub:'Weddings'}),
    funeral:tx('nha1','withdrawal','2026-09-03',500000,'Viếng đám tang người quen',{from:121,cat:'Lễ nghĩa',sub:'Thăm hỏi'}),
    lend:tx('a','withdrawal','2026-02-10',10e6,'Cho bạn F vay',{from:102,to:107,cat:'Cho vay',tags:['wallet-ui:lend']}),
    collect:tx('a','deposit','2026-08-10',2e6,'Bạn F trả bớt',{from:107,to:102,cat:'Thu nợ',tags:['wallet-ui:collect']}),
    interest:tx('a','deposit','2026-07-01',3e6,'Lãi sổ tiết kiệm 6 tháng',{to:103,cat:'Lãi tiết kiệm'}),
    fund:tx('quy','withdrawal','2026-10-20',1.2e6,'Vé xem ca nhạc',{from:131,cat:'Hưởng thụ',sub:'Phim ảnh ca nhạc'})
  };
  // Vay nội bộ A cho B vay 10tr (2 chân, đúng dấu của internal-loan.js).
  const legs=internalLoan.buildLegs({pair:'00000000-0000-4000-8000-000000000001',uiType:'lend',amount:10e6,date:'2026-06-15',description:'',
    currentProfile:{id:P.a,label:'A'},partnerProfile:{id:P.b,label:'B'},localAccount:{id:'102'},partnerAccount:{id:'142'},localDebt:{id:'108'},partnerDebt:{id:'143'}});
  for(const [key,leg] of [['a',legs.local],['b',legs.partner]])special[`loan_${key}`]=tx(key,leg.type,leg.date,Number(leg.amount),leg.description,{from:leg.source_id,to:leg.destination_id,cat:leg.category_name,tags:leg.tags,notes:leg.notes,external:leg.external_id});
  return {accounts,transactions,categories:[...categories.values()],budgets,bills,special};
}

// ---- Firefly GIẢ: API tối thiểu app dùng (/api/v1 accounts, transactions, categories, budgets, budget-limits, bills, summary, search) + trang /login ----
function startSampleFirefly(port=0){
  const data=buildFireflyData(),users=Object.fromEntries(Object.entries(TOKENS).map(([key,token])=>[token,{email:USERS[TOKEN_USER[key]],role:TOKEN_USER[key]==='a'?'owner':'user'}]));
  const {accounts,transactions}=data,byId=new Map(accounts.map(item=>[item.id,item]));let nextAccount=2000,nextTx=8000;const requests=[];
  const json=(res,status,body)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(body))};
  const page=list=>({data:list,meta:{pagination:{total:list.length,count:list.length,per_page:list.length||1,current_page:1,total_pages:1}}});
  const accountView=item=>({id:item.id,type:'accounts',attributes:{name:item.name,type:item.type,active:item.active,include_net_worth:true,current_balance:String(item.balance),currency_code:'VND',notes:item.notes||null,opening_balance_date:item.openingDate?`${item.openingDate}T00:00:00+07:00`:null,
    ...(item.type==='liabilities'?{liability_type:item.liabilityType||'debt',liability_direction:item.liabilityDirection||'credit',interest:String(item.interest??'0'),interest_period:item.interestPeriod||'monthly'}:{account_role:item.type==='asset'?item.role:null})}});
  const txView=row=>({id:row.id,type:'transactions',attributes:{group_title:null,transactions:[{transaction_journal_id:row.journalId,type:row.type,date:row.date,amount:String(row.amount),currency_code:'VND',description:row.description,
    source_id:row.source_id,source_name:row.source_name,destination_id:row.destination_id,destination_name:row.destination_name,category_id:row.category_id,category_name:row.category_name,budget_id:row.budget_id,budget_name:row.budget_name,
    bill_id:row.bill_id,bill_name:row.bill_name,tags:row.tags||[],notes:row.notes||null,external_id:row.external_id||null}]}});
  const inRange=(row,start,end)=>{const d=row.date.slice(0,10);return (!start||d>=start)&&(!end||d<=end)};
  const sorted=list=>[...list].sort((a,b)=>b.date.localeCompare(a.date)||Number(b.id)-Number(a.id));
  const server=http.createServer((req,res)=>{
    let raw='';req.on('data',chunk=>raw+=chunk);
    req.on('end',()=>{
      const url=new URL(req.url,'http://x');
      // Trang đăng nhập web (auth.verifyFireflyLogin): GET /login có _token; POST đúng mật khẩu → "/" kèm cookie phiên.
      if(!req.headers.authorization&&['/login','/'].includes(url.pathname)){
        if(req.method==='GET'&&url.pathname==='/login'){res.writeHead(200,{'Content-Type':'text/html'});return res.end('<form><input type="hidden" name="_token" value="csrf-mau"></form>')}
        if(req.method==='POST'){const form=new URLSearchParams(raw),ok=form.get('_token')==='csrf-mau'&&PASSWORDS[form.get('email')]===form.get('password');res.writeHead(302,{Location:ok?'/':'/login',...(ok?{'Set-Cookie':'ff_mau=ok; Path=/'}:{})});return res.end()}
        if(/ff_mau=ok/.test(String(req.headers.cookie||''))){res.writeHead(200,{'Content-Type':'text/html'});return res.end('<h1>Firefly mẫu</h1>')}
        res.writeHead(302,{Location:'/login'});return res.end();
      }
      const token=String(req.headers.authorization||'').replace(/^Bearer /,''),route=url.pathname.replace(/^\/api\/v1/,''),body=raw?JSON.parse(raw):null,q=url.searchParams;
      if(!users[token])return json(res,401,{message:'Unauthenticated.'});
      if(req.method!=='GET')requests.push({method:req.method,route,token,body});
      const mine=accounts.filter(item=>item.token===token),myTx=transactions.filter(item=>item.token===token);
      if(route==='/about/user')return json(res,200,{data:{id:'1',type:'users',attributes:users[token]}});
      if(req.method==='GET'&&route==='/accounts'){const type=q.get('type')||'all';return json(res,200,page(mine.filter(item=>type==='all'||item.type===type||(type==='liabilities'&&item.type==='liabilities')).map(accountView)))}
      const accTx=route.match(/^\/accounts\/(\d+)\/transactions$/);
      if(accTx&&req.method==='GET'){const item=byId.get(accTx[1]);if(!item||item.token!==token)return json(res,404,{message:'Not found'});return json(res,200,page(sorted(myTx.filter(row=>(row.source_id===item.id||row.destination_id===item.id)&&inRange(row,q.get('start'),q.get('end')))).map(txView)))}
      const one=route.match(/^\/accounts\/(\d+)$/);
      if(one){
        const item=byId.get(one[1]);if(!item||item.token!==token)return json(res,404,{message:'Not found'});
        if(req.method==='GET')return json(res,200,{data:accountView(item)});
        if(req.method==='PUT'){for(const [field,key] of [['name','name'],['notes','notes'],['active','active']])if(body?.[field]!==undefined)item[key]=body[field];return json(res,200,{data:accountView(item)})}
        if(req.method==='DELETE'){accounts.splice(accounts.indexOf(item),1);byId.delete(item.id);res.writeHead(204);return res.end()}
      }
      if(req.method==='POST'&&route==='/accounts'){
        if(mine.some(item=>item.name===body.name))return json(res,422,{message:'Tên tài khoản đã có.',errors:{name:['Tên tài khoản đã có.']}});
        const item={token,id:String(nextAccount++),name:body.name,balance:0,type:/^liabilit/.test(body.type)?'liabilities':body.type||'asset',role:body.account_role||'defaultAsset',notes:body.notes||'',active:true,liabilityDirection:body.liability_direction,liabilityType:body.liability_type};
        accounts.push(item);byId.set(item.id,item);return json(res,200,{data:accountView(item)});
      }
      if(req.method==='GET'&&route==='/transactions')return json(res,200,page(sorted(myTx.filter(row=>inRange(row,q.get('start'),q.get('end'))&&(!q.get('type')||q.get('type')==='all'||row.type===q.get('type')))).map(txView)));
      const txOne=route.match(/^\/transactions\/(\d+)$/);
      if(txOne){
        const row=myTx.find(item=>item.id===txOne[1]);if(!row)return json(res,404,{message:'Not found'});
        if(req.method==='GET')return json(res,200,{data:txView(row)});
        if(req.method==='DELETE'){transactions.splice(transactions.indexOf(row),1);res.writeHead(204);return res.end()}
        if(req.method==='PUT'){const t=body?.transactions?.[0]||{};for(const field of ['description','amount','date','category_name','notes','tags'])if(t[field]!==undefined)row[field]=field==='amount'?Number(t[field]):t[field];return json(res,200,{data:txView(row)})}
      }
      if(req.method==='POST'&&route==='/transactions'){
        const t=body.transactions[0],id=String(nextTx++);
        const row={token,id,journalId:id,type:t.type,date:String(t.date).length===10?`${t.date}T00:00:00+07:00`:t.date,amount:Number(t.amount),description:t.description,source_id:String(t.source_id||''),source_name:byId.get(String(t.source_id))?.name||t.source_name||'',
          destination_id:String(t.destination_id||''),destination_name:byId.get(String(t.destination_id))?.name||t.destination_name||'',category_id:null,category_name:t.category_name||null,budget_id:t.budget_id||null,budget_name:null,bill_id:t.bill_id||null,bill_name:null,tags:t.tags||[],notes:t.notes||'',external_id:t.external_id||null};
        transactions.push(row);return json(res,200,{data:txView(row)});
      }
      if(req.method==='GET'&&route==='/categories'){
        const start=q.get('start'),end=q.get('end');
        return json(res,200,page(data.categories.filter(item=>item.token===token).map(item=>{
          const rows=myTx.filter(row=>row.category_id===item.id&&(!start||inRange(row,start,end))),sum=type=>rows.filter(row=>row.type===type).reduce((total,row)=>total+row.amount,0);
          const spent=sum('withdrawal'),earned=sum('deposit');
          return {id:item.id,type:'categories',attributes:{name:item.name,notes:null,...(start?{spent:spent?[{currency_code:'VND',sum:String(-spent)}]:[],earned:earned?[{currency_code:'VND',sum:String(earned)}]:[]}:{})}};
        })));
      }
      if(req.method==='GET'&&route==='/budgets'){
        const start=q.get('start'),end=q.get('end');
        return json(res,200,page(data.budgets.filter(item=>item.token===token).map(item=>{const spent=myTx.filter(row=>row.budget_id===item.id&&inRange(row,start,end)).reduce((total,row)=>total+row.amount,0);return {id:item.id,type:'budgets',attributes:{name:item.name,active:true,notes:null,spent:spent?[{currency_code:'VND',sum:String(-spent)}]:[]}}})));
      }
      if(req.method==='GET'&&(route==='/budget-limits'||/^\/budgets\/\d+\/limits$/.test(route))){
        const start=q.get('start')||`${YEAR}-01-01`,month=start.slice(0,7),only=route.match(/^\/budgets\/(\d+)\/limits$/)?.[1];
        return json(res,200,page(data.budgets.filter(item=>item.token===token&&(!only||item.id===only)).map(item=>({id:`${item.id}${month.replace('-','')}`,type:'budget_limits',attributes:{budget_id:item.id,amount:String(item.limit),currency_code:'VND',start:`${month}-01T00:00:00+07:00`,end:`${month}-28T23:59:59+07:00`,period:'monthly'}}))));
      }
      if(req.method==='GET'&&route==='/budgets/transactions-without-budget'){const n=myTx.filter(row=>row.type==='withdrawal'&&!row.budget_id&&inRange(row,q.get('start'),q.get('end'))).length;return json(res,200,{data:[],meta:{pagination:{total:n,total_pages:1}}})}
      if(req.method==='GET'&&route==='/bills'){
        const start=q.get('start'),end=q.get('end');
        return json(res,200,page(data.bills.filter(item=>item.token===token).map(item=>{
          const step=item.freq==='quarterly'?3:1,first=Number(item.date.slice(5,7)),dueDays=[];
          for(let m=first;m<=12;m+=step){const d=day(m,Number(item.date.slice(8,10)));if(!start||(d>=start&&d<=end))dueDays.push(d)}
          const paid=myTx.filter(row=>row.bill_id===item.id&&(!start||inRange(row,start,end)));
          return {id:item.id,type:'bills',attributes:{name:item.name,amount_min:String(item.amount),amount_max:String(item.amount),amount_avg:String(item.amount),currency_code:'VND',date:`${item.date}T00:00:00+07:00`,end_date:null,repeat_freq:item.freq,skip:0,active:true,notes:null,
            pay_dates:dueDays.map(d=>`${d}T00:00:00+07:00`),paid_dates:paid.map(row=>({transaction_group_id:row.id,transaction_journal_id:row.journalId,date:row.date}))}};
        })));
      }
      if(req.method==='GET'&&route==='/summary/basic'){const net=mine.filter(item=>['asset','liabilities'].includes(item.type)).reduce((total,item)=>total+item.balance,0);return json(res,200,{'net-worth-in-VND':{key:'net-worth-in-VND',title:'Net worth',monetary_value:String(net),currency_code:'VND',value_parsed:`${net} ₫`}})}
      if(req.method==='GET'&&/^\/search\/transactions$/.test(route)){const words=String(q.get('query')||'').toLowerCase().split(/\s+/).filter(word=>word&&!word.includes(':'));return json(res,200,page(sorted(myTx.filter(row=>words.every(word=>row.description.toLowerCase().includes(word)))).map(txView)))}
      if(req.method==='GET')return json(res,200,page([]));
      return json(res,200,{data:{id:'1'}});
    });
  });
  return new Promise(resolve=>server.listen(port,'127.0.0.1',()=>resolve({url:`http://127.0.0.1:${server.address().port}`,port:server.address().port,data,requests,close:()=>{server.closeAllConnections?.();return new Promise(done=>server.close(done))}})));
}

// ---- wallet-ui.db giả ----
function seedDatabase(dbFile){
  const {openDatabase}=require('../db'),{openMcpStore}=require('../mcp-store'),insurance=require('../insurance');
  if(fs.existsSync(dbFile))throw new Error(`${dbFile} đã có: chọn thư mục mới (script không ghi đè database).`);
  const store=openDatabase(dbFile),{special}=buildFireflyData(),far='2099-12-31T00:00:00.000Z';
  // Phiên đăng nhập web: a là chủ; b, d, e chỉ thấy hồ sơ của mình.
  store.createAuthSession({tokenHash:sha(SESSION_TOKENS.a),email:USERS.a,owner:true,profileIds:[],expiresAt:far});
  store.createAuthSession({tokenHash:sha(SESSION_TOKENS.b),email:USERS.b,owner:false,profileIds:[P.b],expiresAt:far});
  store.createAuthSession({tokenHash:sha(SESSION_TOKENS.d),email:USERS.d,owner:false,profileIds:[P.d,P.nha2],expiresAt:far});
  store.createAuthSession({tokenHash:sha(SESSION_TOKENS.e),email:USERS.e,owner:false,profileIds:[P.e],expiresAt:far});
  // Ngân sách nhóm và phân nhóm hạng mục.
  store.setGroupBudget(G.nha1,'living',30e6);store.setGroupBudget(G.nha1,'cat:Ăn tiệm',5e6);store.setGroupBudget(G.nha2,'living',20e6);
  store.setGlobalCategoryGroup('Phụng dưỡng ba mẹ','living');
  store.setDebtOverride(P.a,'107',2,'2026-09-01');
  store.saveSetting('inflation',{steps:[{from:2026,rate:4}],indices:[{id:'hoc-phi',name:'Học phí',rate:8}]});
  store.saveSetting('runway_targets',{[G.nha1]:{target:{months:6,tier:'tier2'},children:[{name:'bé C',birth:'2025-08'}]}});
  // Mục tiêu.
  const base={kind:'save',startDate:'2026-01-01',targetDate:'2027-12-31',monthlyPlan:5e6,annualRate:null,tier:null,inflation:null,priceDate:null,priority:2,icon:'target',color:'blue',note:'',status:'active',breakdown:null,completedAt:null};
  const emergency=store.saveGoal(G.nha1,null,{...base,name:'Quỹ khẩn cấp',target:300e6,startValue:150e6,icon:'life-buoy',color:'red',priority:1,tier:'tier1',links:[{profileId:P.nha1,accountId:'122',mode:'all',amount:0,name:'Sổ tiết kiệm chung'}]});
  const travel=store.saveGoal(P.a,null,{...base,name:'Du lịch Đà Lạt',target:30e6,startValue:0,targetDate:'2026-12-31',links:[{profileId:P.a,accountId:'103',mode:'amount',amount:10e6,name:'Sổ tiết kiệm X 6 tháng'}]});
  const car=store.saveGoal(P.a,null,{...base,name:'Đổi xe',target:400e6,startValue:20e6,targetDate:'2028-06-30',links:[]});
  store.saveGoal(G.nha2,null,{...base,name:'Mua nhà',target:2e9,startValue:80e6,targetDate:'2032-12-31',monthlyPlan:15e6,links:[{profileId:P.nha2,accountId:'162',mode:'all',amount:0}]});
  store.saveGoal(P.b,null,{...base,name:'Học thạc sĩ',target:120e6,startValue:10e6,status:'paused',links:[]});
  store.setGoalShare(P.a,car,[USERS.b]);
  store.addGoalEntry(travel,{date:'2026-05-01',amount:3e6,note:'Góp tay',contributor:'A'});store.addGoalEntry(car,{date:'2026-07-01',amount:5e6,note:'Thưởng giữa năm',contributor:'A'});
  store.addGoalEvent(emergency,{date:'2026-02-01',kind:'link',mode:'all',amount:200e6,profileId:P.nha1,accountId:'122',accountName:'Sổ tiết kiệm chung',createdBy:USERS.a});
  store.recordGoalSnapshots([{goalId:emergency,day:'2026-10-31',amount:190e6},{goalId:emergency,day:'2026-11-30',amount:200e6},{goalId:travel,day:'2026-11-30',amount:13e6}]);
  // Bảo hiểm: nhân thọ liên kết của A (hồ sơ A đóng phí), sức khỏe của B (hồ sơ B đóng phí).
  const life=store.saveInsuranceContract(null,insurance.contractInput({profileId:P.a,kind:'life',name:'Liên kết chung mẫu',insurer:'Công ty BH Mẫu 1',policyNo:'HD-MAU-0001',policyholder:PEOPLE.a,insured:PEOPLE.a,insuredBirth:'1990-03-15',beneficiary:PEOPLE.b,
    startDate:'2024-03-01',premiumAmount:12e6,premiumPeriod:'year',anchorDate:'2024-03-01',graceDays:60,mandatoryYears:3,sumAssured:500e6,asset:1,openingCost:0,assumedRate:5,adminFeeMonth:40000,guarantee:[4,3,2],initialFees:[85,75,50,15,10],notes:'Dữ liệu giả'}));
  const care=store.saveInsuranceContract(null,insurance.contractInput({profileId:P.b,kind:'health',name:'Sức khỏe mẫu',insurer:'Công ty BH Mẫu 2',policyNo:'HD-MAU-0002',policyholder:PEOPLE.b,insured:PEOPLE.b,insuredBirth:'1992-05-10',
    startDate:'2026-01-20',endDate:'2027-01-19',premiumAmount:8e6,premiumPeriod:'year',anchorDate:'2026-01-20',sumAssured:200e6,asset:0}));
  store.saveInsuranceContract(null,insurance.contractInput({profileId:P.d,kind:'vehicle',name:'Bảo hiểm xe mẫu',insurer:'Công ty BH Mẫu 3',policyNo:'HD-MAU-0003',insured:PEOPLE.d,startDate:'2026-04-01',endDate:'2027-03-31',premiumAmount:1.5e6,premiumPeriod:'year',anchorDate:'2026-04-01',asset:0}));
  const benefit=(contract,input)=>store.saveInsuranceBenefit(null,{contractId:contract,...insurance.benefitInput(input)});
  benefit(life,{product:'Sản phẩm chính',insured:PEOPLE.a,category:'death',name:'Tử vong / thương tật toàn bộ',amount:500e6,headline:true});
  const pool=benefit(care,{product:'Nội trú',insured:PEOPLE.b,category:'medical',name:'Hạn mức nội trú năm',amount:100e6,limitType:'year',headline:true});
  const outpatient=benefit(care,{product:'Ngoại trú',insured:PEOPLE.b,category:'medical',name:'Ngoại trú mỗi lần khám',amount:2e6,limitType:'visit',maxCount:10});
  void pool;
  store.saveInsuranceValue(life,{...insurance.valueInput({asOf:'2026-03-01',value:21e6,periodStart:'2025-03-01',opening:11e6,premium:12e6,riskCost:1.2e6,adminCost:480000}),note:'Sao kê giả'});
  store.saveInsuranceClaim(null,{contractId:care,claimNo:'BT-MAU-0001',treatmentDate:'2026-05-18',endDate:null,approvedDate:'2026-06-05',facility:'Phòng khám Mẫu',diagnosis:'Khám tổng quát',claimed:5e6,approved:4e6,status:'partial',note:'',source:'manual',lines:[{benefitId:outpatient,amount:4e6,days:null,note:''}]});
  store.linkInsurance(life,P.a,[{txnId:special.premiumLife.journalId,kind:'premium'}]);
  store.linkInsurance(care,P.b,[{txnId:special.premiumHealth.journalId,kind:'premium'}]);
  // BHXH.
  store.saveSocialPerson(P.a,{birth:'1990-03-15',sex:'male'});store.saveSocialSalary(P.a,{fromMonth:'2015-07',salary:8e6,note:'Mốc giả'});store.saveSocialSalary(P.a,{fromMonth:'2022-01',salary:20e6,note:''});
  store.saveSocialPerson(P.b,{birth:'1992-05-10',sex:'female'});store.saveSocialSalary(P.b,{fromMonth:'2016-03',salary:7e6,note:''});
  store.saveSocialPerson(P.d,{birth:'1988-11-20',sex:'male'});store.saveSocialSalary(P.d,{fromMonth:'2012-01',salary:15e6,note:''});
  // Sổ hiếu hỉ của nhóm Cả nhà A-B.
  const wedding=store.saveGiftEvent(G.nha1,{kind:'wedding',title:'Đám cưới A – B',date:'2024-10'});
  const f=store.upsertGiftPerson(G.nha1,{name:'Hoàng Văn F',groupLabel:'Bạn đại học',org:'Đại học Mẫu',side:'chong',aliases:['F béo']});
  const g=store.upsertGiftPerson(G.nha1,{name:'Võ Thị G',groupLabel:'Đồng nghiệp',org:'Công ty Mẫu',side:'vo'});
  const h=store.upsertGiftPerson(G.nha1,{name:'Đặng Văn H',groupLabel:'Hàng xóm',side:'chung'});
  store.upsertGiftReceived(f,wedding,{cash:1e6,attendees:2,confirmed:true});store.upsertGiftReceived(g,wedding,{cash:500000,gold:0.5,attendees:1,confirmed:true});
  store.linkGift({personId:f,profileId:P.a,journalId:special.wedding.journalId,transactionId:special.wedding.id,kind:'mung'});
  store.linkGift({personId:h,profileId:P.nha1,journalId:special.funeral.journalId,transactionId:special.funeral.id,kind:'mung'});
  store.saveGiftManual(g,{date:'2019',cash:300000,gold:0,known:true,reason:'truoc_so',note:'Trước khi ghi sổ'});
  // Lịch sử cố vấn (không có nội dung thật).
  store.recordAdvisorTurn({email:USERS.a,scopeId:G.nha1,startedAt:'2026-11-01T02:00:00.000Z',durationMs:4200,status:'ok',model:'mo-hinh-gia',usage:{input_tokens:1200,output_tokens:300},agents:['tong-quan'],tools:['get_financial_overview']});
  const conv=store.advisorConversationFor({email:USERS.a,scopeId:G.nha1,scopeName:'Cả nhà A-B',title:'Câu hỏi mẫu'});
  store.appendAdvisorMessages(conv.id,USERS.a,[{role:'user',content:'Tháng này chi tiêu thế nào?'},{role:'assistant',content:'(trả lời mẫu)'}]);
  store.saveSnapshots(P.a,[{day:'2026-10-31',source:'recorded',net_worth:2e8,living_cost:15e6,cash:28e6,savings:100e6,gold:0,forex:0,cash_months:1.9,invest_months:0},{day:'2026-11-30',source:'recorded',net_worth:2.1e8,living_cost:15e6,cash:30e6,savings:100e6,gold:0,forex:0,cash_months:2,invest_months:0}]);
  store.recordPrices([{day:'2026-12-01',kind:'gold',code:'SJC',value:120e6,source:'giá giả'},{day:'2026-12-01',kind:'fx',code:'USD',value:25000,source:'giá giả'}]);
  store.close();
  // Kết nối MCP giả: token cố định, quyền chụp như phiên web (a chủ, strict và off; d không chủ, strict).
  openMcpStore(dbFile).close();
  const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(dbFile),now=new Date().toISOString();
  const grant=(id,email,owner,profileIds,label,privacy,defaultScope,token)=>{
    db.prepare('INSERT INTO mcp_grants(id,email,owner,profile_ids,label,can_write,allowed_scopes,default_scope,privacy_mode,via,client_id,created_at,expires_at) VALUES(?,?,?,?,?,0,NULL,?,?,?,NULL,?,?)').run(id,email,owner?1:0,JSON.stringify(profileIds),label,defaultScope,privacy,'token',now,far);
    db.prepare("INSERT INTO mcp_tokens(token_hash,grant_id,kind,expires_at) VALUES(?,?,'access',?)").run(sha(token),id,far);
  };
  grant('g_mau_strict',USERS.a,true,[],'Kết nối mẫu (strict)','strict',G.nha1,MCP_TOKENS.strict);
  grant('g_mau_off',USERS.a,true,[],'Kết nối mẫu (off)','off',G.nha1,MCP_TOKENS.off);
  grant('g_mau_member',USERS.d,false,[P.d,P.nha2],'Kết nối mẫu thành viên','strict',G.nha2,MCP_TOKENS.member);
  db.close();
  return {dbFile};
}

// Cấu hình riêng GIẢ (WALLET_CONFIG_DIR): ví nguồn góp, quỹ có mục đích, gợi ý TK chứng khoán theo tên tài khoản mẫu; thêm một luật hạng mục.
const LOCAL_HEALTH={sponsorWallets:{'cash a':'A'},accountGroups:{earmarked:['quỹ du lịch bé c']},investmentSuggestions:{'099C000001':'securities'}};
const LOCAL_RULE={id:'mau-qua-be',category:'Con cái',pattern:'\\b(qua cho be c)\\b',example:'Quà cho bé C',hint:'Quà cho bé C để ở Con cái (luật mẫu).'};
function writeLocalConfig(dir,{defaultRules}){
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'health-config.local.json'),JSON.stringify(LOCAL_HEALTH,null,2));
  // "rules" trong tệp riêng thay cả danh sách: giữ luật mặc định rồi thêm luật mẫu.
  fs.writeFileSync(path.join(dir,'category-rules.local.json'),JSON.stringify({rules:[LOCAL_RULE,...defaultRules]},null,2));
}

function writeSample(dir,{fireflyPort=8099,today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Ho_Chi_Minh'}).format(new Date())}={}){
  fs.mkdirSync(dir,{recursive:true});
  const dbFile=path.join(dir,'wallet-ui.db');seedDatabase(dbFile);
  fs.writeFileSync(path.join(dir,'profiles.json'),JSON.stringify(PROFILES,null,2));
  fs.writeFileSync(path.join(dir,'gold-price.json'),JSON.stringify({fetchedOn:today,date:today,price:120e6,source:'Giá vàng giả',unit:'lượng',history:[[today,120e6]]}));
  fs.writeFileSync(path.join(dir,'fx-rates.json'),JSON.stringify({fetchedOn:today,date:today,rates:{USD:{rate:25000,source:'Tỷ giá giả',date:today}}}));
  writeLocalConfig(path.join(dir,'config'),{defaultRules:JSON.parse(fs.readFileSync(path.join(__dirname,'..','category-rules.json'),'utf8')).rules});
  const env={PORT:'8080',FIREFLY_URL:`http://127.0.0.1:${fireflyPort}`,FIREFLY_TOKEN:TOKENS.a,FIREFLY_PROFILES_FILE:path.join(dir,'profiles.json'),WALLET_DB_FILE:dbFile,
    GOLD_PRICE_CACHE_FILE:path.join(dir,'gold-price.json'),FX_RATES_CACHE_FILE:path.join(dir,'fx-rates.json'),WALLET_CONFIG_DIR:path.join(dir,'config'),ALLOWED_HOSTS:'localhost,127.0.0.1',
    ANTHROPIC_API_KEY:'',MAIL_SINK_PORT:'',SMTP_HOST:'',TZ:'Asia/Ho_Chi_Minh',SESSION_TOKEN_A:SESSION_TOKENS.a,MCP_TOKEN_STRICT:MCP_TOKENS.strict,MCP_TOKEN_OFF:MCP_TOKENS.off};
  fs.writeFileSync(path.join(dir,'sample.env'),`# Dữ liệu giả, sinh bởi scripts/sample-data.js\n${Object.entries(env).map(([key,value])=>`${key}=${value}`).join('\n')}\n`);
  return {dir,dbFile,env};
}

module.exports={USERS,PASSWORDS,TOKENS,P,G,PEOPLE,PROFILES,SESSION_TOKENS,MCP_TOKENS,LOCAL_HEALTH,LOCAL_RULE,buildFireflyData,startSampleFirefly,seedDatabase,writeLocalConfig,writeSample};

if(require.main===module){
  const args=process.argv.slice(2),arg=name=>{const index=args.indexOf(name);return index>=0?args[index+1]:null};
  const out=path.resolve(arg('--out')||fs.mkdtempSync(path.join(os.tmpdir(),'wallet-sample-'))),fireflyPort=Number(arg('--firefly-port'))||8099;
  if(/(^|\/)(data|drafts|import)(\/|$)/.test(out))throw new Error('Không ghi dữ liệu mẫu vào data/, drafts/ hay import/.');
  const result=writeSample(out,{fireflyPort});
  console.log(`Đã tạo dữ liệu mẫu ở ${result.dir}\n  ${result.dbFile}\n  biến môi trường: ${path.join(result.dir,'sample.env')}`);
  if(args.includes('--serve'))startSampleFirefly(fireflyPort).then(ff=>console.log(`Firefly giả: ${ff.url} (Ctrl+C để dừng)`));
}
