const test=require('node:test'),assert=require('node:assert/strict');
const totp=require('../totp');

test('TOTP: khớp vector chuẩn RFC 6238 (SHA1, khóa "12345678901234567890")',()=>{
  const secret=totp.base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(secret,'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  // RFC 6238 phụ lục B, 8 chữ số; 6 chữ số cuối là mã 6 số.
  for(const [time,code8] of [[59,'94287082'],[1111111109,'07081804'],[1234567890,'89005924'],[2000000000,'69279037']])
    assert.equal(totp.codeAt(secret,Math.floor(time/30)),code8.slice(-6));
  assert.deepEqual(totp.base32Decode(totp.formatSecret(secret)),Buffer.from('12345678901234567890'));
});
test('TOTP: nhận lệch ±1 bước, từ chối mã cũ hơn, không cho dùng lại cùng một mã',()=>{
  const secret=totp.generateSecret(),now=1_800_000_000_000,step=totp.stepAt(now);
  assert.equal(totp.verify(secret,totp.codeAt(secret,step),{time:now}),step);
  assert.equal(totp.verify(secret,totp.codeAt(secret,step-1),{time:now}),step-1);
  assert.equal(totp.verify(secret,totp.codeAt(secret,step-3),{time:now}),null);
  assert.equal(totp.verify(secret,totp.codeAt(secret,step),{time:now,lastStep:step}),null);
  assert.equal(totp.verify(secret,'12ab56',{time:now}),null);
  assert.match(totp.otpauthUri({secret,account:'a@b.com'}),/^otpauth:\/\/totp\/Home%20Wallet%3Aa%40b\.com\?secret=[A-Z2-7]+&issuer=/);
});
test('chỉ cho đăng nhập bằng mã từ máy này / mạng nội bộ / Tailscale, không qua proxy',()=>{
  for(const ok of ['127.0.0.1','::1','::ffff:100.64.0.53','100.64.0.127','10.0.0.5','172.18.0.1','192.168.1.20','fd7a:115c:a1e0::6a01:e8d9'])assert.equal(totp.isLocalNetwork(ok),true,ok);
  for(const bad of ['8.8.8.8','::ffff:203.0.113.9','100.128.0.1','172.32.0.1','2001:db8::1',''])assert.equal(totp.isLocalNetwork(bad),false,bad);
  assert.equal(totp.isLocalNetwork('100.64.0.53',{'x-forwarded-for':'1.2.3.4'}),false);
});
test('qua Tailscale Serve (địa chỉ HTTPS …ts.net:8443) vẫn đăng nhập bằng mã được; mọi proxy khác thì không',()=>{
  const serve={'x-forwarded-for':'100.64.0.11','x-forwarded-proto':'https','x-forwarded-host':'may-chu.tailnet-mau.ts.net:8443'};
  // tailscaled kết nối tới app qua 127.0.0.1 / cổng docker (172.x) / IP Tailscale của chính server
  for(const peer of ['::ffff:172.18.0.1','127.0.0.1','100.64.0.10'])assert.equal(totp.isLocalNetwork(peer,serve),true,peer);
  assert.equal(totp.isLocalNetwork('172.18.0.1',{'x-forwarded-for':'fd7a:115c:a1e0::6a01:e8d9'}),true,'máy khách IPv6 trong tailnet');
  assert.equal(totp.clientAddress('172.18.0.1',serve),'100.64.0.11','đếm sai theo từng điện thoại, không gộp chung tailscaled');
  for(const [why,peer,headers] of [
    ['Funnel: máy trên Internet',  '172.18.0.1',{...serve,'x-forwarded-for':'203.0.113.9'}],
    ['Funnel gắn cờ',              '172.18.0.1',{...serve,'tailscale-funnel-request':'?1'}],
    ['proxy nối thêm IP (giả mạo)','172.18.0.1',{'x-forwarded-for':'100.64.0.11, 203.0.113.9'}],
    ['proxy khác (X-Real-IP)',     '172.18.0.1',{...serve,'x-real-ip':'100.64.0.11'}],
    ['proxy khác (Forwarded)',     '172.18.0.1',{...serve,forwarded:'for=100.64.0.11'}],
    ['kết nối trực tiếp từ Internet tự ghi X-Forwarded-For','8.8.8.8',serve],
    ['ngoài dải Tailscale',        '172.18.0.1',{'x-forwarded-for':'100.128.0.1'}]
  ]){assert.equal(totp.isLocalNetwork(peer,headers),false,why);assert.equal(totp.clientAddress(peer,headers),peer,why)}
});
