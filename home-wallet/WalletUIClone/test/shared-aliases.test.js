// Chạy: cd WalletUIClone && node --test test/shared-aliases.test.js
// Bảng bí danh chung (comm-radar giữ, ví chỉ đọc qua API): gộp với MCP_MEMBER_ALIASES, giữ bản sao khi comm-radar tắt.
// Toàn bộ là dữ liệu giả, máy chủ comm-radar giả chạy trên 127.0.0.1.
'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {createSharedAliases,parseSharedAliasConfig,toAliasMap,mergeAliases}=require('../shared-aliases');
const {PrivacyGuard}=require('../mcp-privacy');

const TOKEN='doc-bang-bi-danh-gia-0000000000';
const quiet={warn(){}};

async function fakeRadar(){
  const state={status:200,body:{entries:[{alias:'Sếp-D',names:['Trần Văn Dũng','anh Dũng'],phones:[]},{alias:'Mẹ',names:['Lê Thị Hoa']}],version:3},calls:0,lastAuth:null};
  const server=http.createServer((req,res)=>{
    state.calls++;state.lastAuth=req.headers.authorization;
    if(req.headers.authorization!==`Bearer ${TOKEN}`){res.writeHead(401);return res.end('{}')}
    if(state.status!==200){res.writeHead(state.status,{'content-type':'application/json'});return res.end('{"error":"no_table"}')}
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(state.body));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {state,server,url:`http://127.0.0.1:${server.address().port}/internal/aliases`};
}

test('parseSharedAliasConfig: trống = tắt, cần token đủ dài, bản sao cạnh DB',()=>{
  assert.equal(parseSharedAliasConfig({}),null);
  assert.throws(()=>parseSharedAliasConfig({COMM_RADAR_ALIASES_URL:'http://127.0.0.1:8710/internal/aliases'}),/COMM_RADAR_ALIASES_TOKEN/);
  assert.throws(()=>parseSharedAliasConfig({COMM_RADAR_ALIASES_URL:'file:///etc/passwd',COMM_RADAR_ALIASES_TOKEN:TOKEN}),/http/);
  const cfg=parseSharedAliasConfig({COMM_RADAR_ALIASES_URL:'http://127.0.0.1:8710/internal/aliases',COMM_RADAR_ALIASES_TOKEN:TOKEN},{dbFile:'/data/db/wallet-ui.db'});
  assert.equal(cfg.cacheFile,'/data/db/shared-aliases.json');
  assert.equal(cfg.ttlMs,60_000);
});

test('toAliasMap: mỗi cách gọi → bí danh, bỏ mục hỏng',()=>{
  assert.deepEqual(toAliasMap({entries:[{alias:'KH-A',names:['Anh Hùng','Hùng']},{alias:'',names:['x']},{alias:'B',names:'không phải mảng'},{alias:'C',names:['a=b','']}]}),
    {'Anh Hùng':'KH-A','Hùng':'KH-A'});
  assert.throws(()=>toAliasMap({}),/không đúng dạng/);
  // biến riêng của ví thắng khi trùng tên
  assert.deepEqual(mergeAliases({'Lê Thị Hoa':'Mẹ','X':'Y'},{'Lê Thị Hoa':'Bà nội','3f9c0a1b':'P9'}),{'Lê Thị Hoa':'Mẹ','X':'Y','3f9c0a1b':'P9'});
});

test('kéo bảng qua API, ghi bản sao 600, comm-radar tắt vẫn dùng bản sao',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shared-aliases-'));
  const cacheFile=path.join(dir,'shared-aliases.json');
  const radar=await fakeRadar();
  let clock=1_000;
  try{
    const shared=createSharedAliases({url:radar.url,token:TOKEN,cacheFile,ttlMs:60_000,now:()=>clock,log:quiet});
    assert.deepEqual(await shared.get(),{'Trần Văn Dũng':'Sếp-D','anh Dũng':'Sếp-D','Lê Thị Hoa':'Mẹ'});
    assert.equal(radar.state.lastAuth,`Bearer ${TOKEN}`);
    assert.equal(fs.statSync(cacheFile).mode&0o777,0o600);
    assert.equal(shared.status().version,3);

    // trong TTL: không hỏi lại
    await shared.get();
    assert.equal(radar.state.calls,1);

    // sửa ở comm-radar → hết TTL thì nhận bản mới
    radar.state.body={entries:[{alias:'Mẹ',names:['Lê Thị Hoa']}],version:4};
    clock+=61_000;
    assert.deepEqual(await shared.get(),{'Lê Thị Hoa':'Mẹ'});

    // comm-radar tắt: giữ bản đang có
    await new Promise(resolve=>radar.server.close(resolve));
    clock+=61_000;
    assert.deepEqual(await shared.get(),{'Lê Thị Hoa':'Mẹ'});

    // khởi động lại ví khi comm-radar vẫn tắt: đọc bản sao trên đĩa
    const restarted=createSharedAliases({url:radar.url,token:TOKEN,cacheFile,now:()=>clock,log:quiet,timeoutMs:500});
    assert.deepEqual(await restarted.get(),{'Lê Thị Hoa':'Mẹ'});
  }finally{
    radar.server.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('comm-radar chưa có bảng (404) hoặc sai token: không có bản sao thì trả rỗng, không ghi đè bản sao',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shared-aliases-'));
  const cacheFile=path.join(dir,'shared-aliases.json');
  const radar=await fakeRadar();
  try{
    radar.state.status=404;
    assert.deepEqual(await createSharedAliases({url:radar.url,token:TOKEN,cacheFile,log:quiet}).get(),{});
    assert.ok(!fs.existsSync(cacheFile));
    fs.writeFileSync(cacheFile,JSON.stringify({entries:[{alias:'Mẹ',names:['Lê Thị Hoa']}],version:2}),{mode:0o600});
    assert.deepEqual(await createSharedAliases({url:radar.url,token:TOKEN,cacheFile,log:quiet}).get(),{'Lê Thị Hoa':'Mẹ'});
    radar.state.status=200;
    assert.deepEqual(await createSharedAliases({url:radar.url,token:'sai-token-gia-000000000000000',cacheFile,log:quiet}).get(),{'Lê Thị Hoa':'Mẹ'});
    assert.equal(JSON.parse(fs.readFileSync(cacheFile,'utf8')).version,2);
  }finally{
    radar.server.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('thứ tự bí danh: bảng chung → MCP_MEMBER_ALIASES → tên thật',()=>{
  const shared={'Trần Văn Dũng':'Sếp-D','Lê Thị Hoa':'Mẹ'};
  const guard=new PrivacyGuard({
    scopes:{list:[
      {id:'aaaa1111',name:'Lê Thị Hoa',kind:'profile'},
      {id:'bbbb2222',name:'Phạm Quốc Bảo',kind:'profile'},
      {id:'cccc3333',name:'Đỗ Minh Khang',kind:'profile'}
    ]},
    sharedAliases:shared,
    // bảng riêng đặt bí danh khác cho cùng người (theo id và theo tên): bảng chung vẫn thắng
    customAliases:{aaaa1111:'Bà nội','Lê Thị Hoa':'Bà nội','Phạm Quốc Bảo':'Bố'},
    dbSecrets:{births:['1961-02-03']}
  });
  const out=guard.scrubText('CK cho Trần Văn Dũng 2.000.000; Lê Thị Hoa nhận lương; Phạm Quốc Bảo trả nợ; Đỗ Minh Khang sinh 03/02/1961');
  assert.match(out,/Sếp-D/);                       // 1) bảng chung, cả tên chỉ có trong diễn giải
  assert.match(out,/Mẹ nhận lương/);               // 1) bảng chung thắng bảng riêng
  assert.ok(!out.includes('Bà nội'),out);
  assert.match(out,/Bố trả nợ/);                   // 2) không có trong bảng chung → bảng riêng
  assert.match(out,/Đỗ Minh Khang/);               // 3) không ai đặt bí danh → tên thật
  assert.ok(!/\bP\d\b/.test(out),out);           // không còn mã tự sinh P1, P2
  assert.ok(!out.includes('03/02/1961'),out);      // các lớp che khác (ngày sinh, số) vẫn giữ
  assert.match(out,/2\.000\.000/);
  assert.equal(guard.publicScopeName('aaaa1111'),'Mẹ');
  assert.equal(guard.publicScopeName('cccc3333'),'Đỗ Minh Khang');
});

test('image Docker có shared-aliases.js (Dockerfile liệt kê từng tệp)',()=>{
  const dockerfile=path.join(__dirname,'..','Dockerfile');
  if(!fs.existsSync(dockerfile))return;  // test chạy trong image: require ở đầu tệp đã đủ
  assert.match(fs.readFileSync(dockerfile,'utf8'),/\sshared-aliases\.js\s/);
});
