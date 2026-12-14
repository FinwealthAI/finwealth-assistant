'use strict';
// Firefly GIẢ cho kiểm thử và xem thử giao diện: mỗi token là một user Firefly với tài khoản riêng; ghi lại mọi yêu cầu ghi.
// Không gọi Firefly thật. Dùng ở test/goal-contribute-server.test.js và để chạy server.js trên máy mà không đụng dữ liệu thật.
const http=require('http');

const OWNER='owner@example.test',GIANG_EMAIL='giang@example.test';
const T={bich:'b'.repeat(64),house:'h'.repeat(64),fund:'f'.repeat(64),giang:'m'.repeat(64)};
// Mật khẩu web của từng user (trang /login của Firefly, dùng cho đăng nhập bằng mật khẩu của app ví).
const PASSWORDS={[OWNER]:'mat-khau-chu-dung-16',[GIANG_EMAIL]:'mat-khau-giang-dung-16'};
const P={bich:'p-bich',house:'p-house',fund:'p-fund',giang:'p-giang',family:'family-all'};

// ---- Firefly giả: mỗi token là một user Firefly với tài khoản riêng ----
function startFakeFirefly(port=0){
  const users={[T.bich]:{email:OWNER,role:'owner'},[T.house]:{email:OWNER,role:'owner'},[T.fund]:{email:OWNER,role:'owner'},[T.giang]:{email:GIANG_EMAIL,role:'user'}};
  const accounts=new Map(),transactions=[],bills=[],ledger=[];let nextAccount=500,nextTx=9000;
  const add=(token,id,name,balance,role='defaultAsset',notes='',extra={})=>accounts.set(String(id),{token,id:String(id),name,balance,type:extra.type||'asset',role,notes,active:true,...extra});
  add(T.bich,10,'Ví VPB',12e6);add(T.bich,11,'Tiền mặt',4e6);add(T.bich,248,'VPB_70',70e6,'savingAsset');add(T.bich,249,'Sổ VIB Bích',30e6,'savingAsset');
  add(T.house,135,'VIB 6 tháng',60e6,'savingAsset');add(T.house,136,'Tài khoản chung',5e6);
  add(T.fund,400,'Quỹ ví',8e6);
  add(T.giang,300,'Ví Giang',3e6);add(T.giang,301,'Sổ Giang',50e6,'savingAsset');
  const requests=[];
  const json=(res,status,body)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(body))};
  const view=item=>({id:item.id,type:'accounts',attributes:{name:item.name,type:item.type||'asset',...(item.type==='liabilities'?{liability_type:item.liabilityType||'debt',liability_direction:item.liabilityDirection||'credit',interest:String(item.interest??'0'),interest_period:item.interestPeriod||'monthly'}:{account_role:item.role}),current_balance:String(item.balance),active:item.active,include_net_worth:true,notes:item.notes,currency_code:'VND'}});
  const server=http.createServer((req,res)=>{
    let raw='';req.on('data',chunk=>raw+=chunk);
    req.on('end',()=>{
      // Trang đăng nhập web (không có token): GET /login có _token, POST /login đúng mật khẩu → về "/" kèm cookie phiên, sai → về /login.
      if(!req.headers.authorization&&['/login','/'].includes(req.url.split('?')[0])){
        const loggedIn=/ff_web=ok/.test(String(req.headers.cookie||''));
        if(req.method==='GET'&&req.url.startsWith('/login')){res.writeHead(200,{'Content-Type':'text/html'});return res.end('<form><input type="hidden" name="_token" value="csrf-gia"></form>')}
        if(req.method==='POST'){const form=new URLSearchParams(raw),ok=form.get('_token')==='csrf-gia'&&PASSWORDS[form.get('email')]===form.get('password');res.writeHead(302,{Location:ok?'/':'/login',...(ok?{'Set-Cookie':'ff_web=ok; Path=/'}:{})});return res.end()}
        if(loggedIn){res.writeHead(200,{'Content-Type':'text/html'});return res.end('<h1>Firefly</h1>')}
        res.writeHead(302,{Location:'/login'});return res.end();
      }
      const token=String(req.headers.authorization||'').replace(/^Bearer /,''),url=new URL(req.url,'http://x'),route=url.pathname.replace(/^\/api\/v1/,''),body=raw?JSON.parse(raw):null;
      if(!users[token])return json(res,401,{message:'Unauthenticated.'});
      if(req.method!=='GET')requests.push({method:req.method,route,token,body});
      if(route==='/about/user')return json(res,200,{data:{attributes:users[token]}});
      if(req.method==='GET'&&route==='/accounts'){
        const wanted=url.searchParams.get('type');
        const list=[...accounts.values()].filter(item=>item.token===token&&(wanted==='asset'?item.type==='asset':wanted==='liabilities'?item.type==='liabilities':false)).map(view);
        return json(res,200,{data:list,meta:{pagination:{total_pages:1}}});
      }
      const accTxns=route.match(/^\/accounts\/(\d+)\/transactions$/);
      if(accTxns&&req.method==='GET'){
        const item=accounts.get(accTxns[1]);if(!item||item.token!==token)return json(res,404,{message:'Not found'});
        const matched=transactions.filter(tx=>tx.token===token&&(String(tx.source_id)===item.id||String(tx.destination_id)===item.id));
        const data=matched.map(tx=>({id:tx.id,attributes:{transactions:[{transaction_journal_id:tx.id,type:tx.type,date:tx.date,amount:String(tx.amount),description:tx.description,source_id:tx.source_id,destination_id:tx.destination_id,tags:tx.tags||[]}]}}));
        return json(res,200,{data,meta:{pagination:{total:data.length,total_pages:1}}});
      }
      const one=route.match(/^\/accounts\/(\d+)$/);
      if(one){
        const item=accounts.get(one[1]);if(!item||item.token!==token)return json(res,404,{message:'Not found'});
        if(req.method==='GET')return json(res,200,{data:view(item)});
        if(req.method==='PUT'){
          if(body?.name)item.name=String(body.name);
          if(typeof body?.active==='boolean')item.active=body.active;
          if(body?.liability_type)item.liabilityType=body.liability_type;
          if(body?.liability_direction)item.liabilityDirection=body.liability_direction;
          if(body?.interest!=null)item.interest=String(body.interest);
          if(body?.interest_period)item.interestPeriod=body.interest_period;
          return json(res,200,{data:view(item)});
        }
        if(req.method==='DELETE'){accounts.delete(one[1]);res.writeHead(204);return res.end()}
      }
      if(req.method==='POST'&&route==='/accounts'){
        if([...accounts.values()].some(item=>item.token===token&&item.name===body.name))return json(res,422,{message:'Tên tài khoản đã có.',errors:{name:['Tên tài khoản đã có.']}});
        const id=String(nextAccount++),isLiab=body.type==='liability'||body.type==='liabilities';
        accounts.set(id,{token,id,name:body.name,balance:0,type:isLiab?'liabilities':'asset',role:body.account_role,liabilityType:body.liability_type||'debt',liabilityDirection:body.liability_direction||'credit',interest:body.interest??'0',interestPeriod:body.interest_period||'monthly',notes:body.notes||'',active:true});
        return json(res,200,{data:view(accounts.get(id))});
      }
      if(req.method==='POST'&&route==='/transactions'){
        const txn=body.transactions[0];
        if(String(txn.description||'').includes('LỖI'))return json(res,422,{message:'Giao dịch bị từ chối (giả).'});
        const own=id=>{const item=accounts.get(String(id));if(!item||item.token!==token)throw new Error(`tài khoản ${id} không thuộc user này`);return item};
        try{
          if(txn.type==='transfer'){own(txn.source_id).balance-=Number(txn.amount);own(txn.destination_id).balance+=Number(txn.amount)}
          else if(txn.type==='withdrawal'){
            own(txn.source_id).balance-=Number(txn.amount);
            if(txn.destination_id&&accounts.has(String(txn.destination_id)))own(txn.destination_id).balance+=Number(txn.amount);
          }
          else if(txn.type==='deposit'){
            own(txn.destination_id).balance+=Number(txn.amount);
            if(txn.source_id&&accounts.has(String(txn.source_id)))own(txn.source_id).balance-=Number(txn.amount);
          }
        }catch(error){return json(res,422,{message:error.message})}
        const id=String(nextTx++);
        transactions.push({id,token,...txn});
        return json(res,200,{data:{id,attributes:{transactions:[{transaction_journal_id:id}]}}});
      }
      // Hóa đơn định kỳ và sổ giao dịch do test tự nạp (bills, ledger); mặc định rỗng như trước.
      if(req.method==='GET'&&route==='/bills'){
        const data=bills.filter(item=>item.token===token).map(item=>({id:item.id,type:'bills',attributes:item.attributes}));
        return json(res,200,{data,meta:{pagination:{total:data.length,total_pages:1}}});
      }
      if(req.method==='GET'&&route==='/transactions'){
        const from=url.searchParams.get('start')||'0000',to=url.searchParams.get('end')||'9999';
        const data=ledger.filter(tx=>tx.token===token&&tx.date.slice(0,10)>=from&&tx.date.slice(0,10)<=to)
          .map(tx=>({id:tx.id,attributes:{transactions:[{transaction_journal_id:tx.id,type:tx.type||'withdrawal',date:tx.date,amount:String(tx.amount),description:tx.description||'',source_id:tx.source_id||null,destination_id:tx.destination_id||null,bill_id:tx.bill_id||null,notes:tx.notes||'',tags:tx.tags||[]}]}}));
        return json(res,200,{data,meta:{pagination:{total:data.length,total_pages:1}}});
      }
      if(req.method==='GET')return json(res,200,{data:[],meta:{pagination:{total_pages:1}}});
      return json(res,200,{data:{id:'1'}});
    });
  });
  return new Promise(resolve=>server.listen(port,'127.0.0.1',()=>resolve({url:`http://127.0.0.1:${server.address().port}`,accounts,requests,bills,ledger,close:()=>new Promise(done=>server.close(done))})));
}
module.exports={startFakeFirefly,OWNER,GIANG_EMAIL,PASSWORDS,T,P};
