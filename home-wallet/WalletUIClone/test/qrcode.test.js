const test=require('node:test'),assert=require('node:assert/strict');
const qr=require('../qrcode');
// Kiểm cấu trúc; khả năng giải mã đã kiểm bằng OpenCV (QRCodeDetectorAruco đọc đúng 32/32 mã: 8 mặt nạ × phiên bản 1, 2, 4, 9).
const finderOk=(m,x0,y0)=>{for(let dy=0;dy<7;dy++)for(let dx=0;dx<7;dx++){const d=Math.max(Math.abs(dx-3),Math.abs(dy-3));if(m[y0+dy][x0+dx]!==(d!==2))return false}return true};
test('QR: chọn phiên bản theo độ dài, ô định vị, đường timing, bit định dạng hợp lệ',()=>{
  for(const [text,version] of [['A',1],['x'.repeat(14),1],['x'.repeat(15),2],['x'.repeat(152),8],['x'.repeat(153),9],['x'.repeat(213),10]]){
    const {version:v,size,modules,mask}=qr.encode(text);
    assert.equal(v,version,text.length+' byte');assert.equal(size,v*4+17);assert.ok(mask>=0&&mask<8);
    assert.ok(finderOk(modules,0,0)&&finderOk(modules,size-7,0)&&finderOk(modules,0,size-7));
    for(let i=8;i<size-8;i++){assert.equal(modules[6][i],i%2===0);assert.equal(modules[i][6],i%2===0)}
    assert.equal(modules[size-8][8],true);
    // Hai bản sao bit định dạng phải giống nhau
    const a=[...[0,1,2,3,4,5,7,8].map(y=>modules[y][8]),...[7,5,4,3,2,1,0].map(x=>modules[8][x])];
    const b=[...Array.from({length:8},(_,i)=>modules[8][size-1-i]),...Array.from({length:7},(_,i)=>modules[size-7+i][8])];
    assert.deepEqual(a,b);
  }
  assert.throws(()=>qr.encode('x'.repeat(214)),/quá dài/);
});
test('QR: SVG có vùng trắng 4 ô, kết quả ổn định cho cùng nội dung',()=>{
  const svg=qr.toSvg('otpauth://totp/x?secret=ABC');
  assert.match(svg,/^<svg [^>]*viewBox="0 0 (\d+) \1"/);assert.equal(svg,qr.toSvg('otpauth://totp/x?secret=ABC'));
  const {size}=qr.encode('otpauth://totp/x?secret=ABC');assert.ok(svg.includes(`viewBox="0 0 ${size+8} ${size+8}"`));
});
