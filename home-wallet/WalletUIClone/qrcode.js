'use strict';
// Tạo mã QR (ISO/IEC 18004) không cần thư viện ngoài: chế độ byte (UTF-8), mức sửa lỗi M (~15%), phiên bản 1–10 (tới 213 byte),
// tự chọn mặt nạ có điểm phạt thấp nhất. Dùng cho link otpauth:// khi bật đăng nhập bằng mã Authenticator. Xuất SVG (có vùng trắng 4 ô).
// Thuật toán theo cách làm phổ biến của Project Nayuki (Reed–Solomon trên GF(256), đặt mẫu chức năng, xen khối, mặt nạ, bit định dạng/phiên bản).
const ECC_PER_BLOCK=[0,10,16,26,18,24,16,18,22,22,26],BLOCKS=[0,1,1,1,2,2,4,4,4,5,5],MAX_VERSION=10,FORMAT_ECC_M=0;

function rawModules(ver){let result=(16*ver+128)*ver+64;if(ver>=2){const align=Math.floor(ver/7)+2;result-=(25*align-10)*align-55;if(ver>=7)result-=36}return result}
const dataCodewords=ver=>Math.floor(rawModules(ver)/8)-ECC_PER_BLOCK[ver]*BLOCKS[ver];
function gfMul(x,y){let z=0;for(let i=7;i>=0;i--){z=(z<<1)^((z>>>7)*0x11d);z^=((y>>>i)&1)*x}return z}
function rsDivisor(degree){const result=new Array(degree).fill(0);result[degree-1]=1;let root=1;
  for(let i=0;i<degree;i++){for(let j=0;j<result.length;j++){result[j]=gfMul(result[j],root);if(j+1<result.length)result[j]^=result[j+1]}root=gfMul(root,2)}return result}
function rsRemainder(data,divisor){const result=divisor.map(()=>0);
  for(const byte of data){const factor=byte^result.shift();result.push(0);divisor.forEach((coef,i)=>{result[i]^=gfMul(coef,factor)})}return result}
function alignmentPositions(ver,size){if(ver===1)return [];const count=Math.floor(ver/7)+2,step=Math.ceil((ver*4+4)/(count*2-2))*2,result=[6];
  for(let pos=size-7;result.length<count;pos-=step)result.splice(1,0,pos);return result}

// forceMask: chỉ dùng trong test (ép một mặt nạ để kiểm từng mặt nạ đều đọc được).
function encode(text,{forceMask=null}={}){
  const bytes=[...Buffer.from(String(text),'utf8')];
  let ver=1;while(ver<=MAX_VERSION&&4+(ver<10?8:16)+bytes.length*8>dataCodewords(ver)*8)ver++;
  if(ver>MAX_VERSION)throw new Error('Nội dung quá dài cho mã QR.');
  // Dữ liệu: chế độ byte (0100), độ dài, các byte, kết thúc, đệm 0xEC/0x11.
  const bits=[],push=(value,length)=>{for(let i=length-1;i>=0;i--)bits.push((value>>>i)&1)};
  push(4,4);push(bytes.length,ver<10?8:16);bytes.forEach(byte=>push(byte,8));
  const capacity=dataCodewords(ver)*8;push(0,Math.min(4,capacity-bits.length));push(0,(8-bits.length%8)%8);
  for(let pad=0xec;bits.length<capacity;pad^=0xec^0x11)push(pad,8);
  const data=[];for(let i=0;i<bits.length;i+=8)data.push(bits.slice(i,i+8).reduce((acc,bit)=>(acc<<1)|bit,0));
  // Chia khối + mã sửa lỗi, rồi xen kẽ.
  const blocks=BLOCKS[ver],eccLen=ECC_PER_BLOCK[ver],raw=Math.floor(rawModules(ver)/8),shortBlocks=blocks-raw%blocks,shortLen=Math.floor(raw/blocks),divisor=rsDivisor(eccLen),parts=[];
  for(let i=0,k=0;i<blocks;i++){const piece=data.slice(k,k+shortLen-eccLen+(i<shortBlocks?0:1));k+=piece.length;const ecc=rsRemainder(piece,divisor);if(i<shortBlocks)piece.push(0);parts.push(piece.concat(ecc))}
  const codewords=[];for(let i=0;i<parts[0].length;i++)parts.forEach((part,j)=>{if(i!==shortLen-eccLen||j>=shortBlocks)codewords.push(part[i])});
  // Ma trận và mẫu chức năng.
  const size=ver*4+17,modules=[...Array(size)].map(()=>Array(size).fill(false)),isFunction=[...Array(size)].map(()=>Array(size).fill(false));
  const set=(x,y,dark)=>{modules[y][x]=dark;isFunction[y][x]=true};
  for(let i=0;i<size;i++){set(6,i,i%2===0);set(i,6,i%2===0)}
  const finder=(cx,cy)=>{for(let dy=-4;dy<=4;dy++)for(let dx=-4;dx<=4;dx++){const dist=Math.max(Math.abs(dx),Math.abs(dy)),x=cx+dx,y=cy+dy;if(x>=0&&x<size&&y>=0&&y<size)set(x,y,dist!==2&&dist!==4)}};
  finder(3,3);finder(size-4,3);finder(3,size-4);
  const align=alignmentPositions(ver,size);
  align.forEach((ax,i)=>align.forEach((ay,j)=>{if((i===0&&j===0)||(i===0&&j===align.length-1)||(i===align.length-1&&j===0))return;
    for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)set(ax+dx,ay+dy,Math.max(Math.abs(dx),Math.abs(dy))!==1)}));
  const drawFormat=mask=>{const value=FORMAT_ECC_M<<3|mask;let rem=value;for(let i=0;i<10;i++)rem=(rem<<1)^((rem>>>9)*0x537);
    const fmt=((value<<10)|rem)^0x5412,bit=i=>((fmt>>>i)&1)===1;
    for(let i=0;i<=5;i++)set(8,i,bit(i));set(8,7,bit(6));set(8,8,bit(7));set(7,8,bit(8));for(let i=9;i<15;i++)set(14-i,8,bit(i));
    for(let i=0;i<8;i++)set(size-1-i,8,bit(i));for(let i=8;i<15;i++)set(8,size-15+i,bit(i));set(8,size-8,true)};
  drawFormat(0);
  if(ver>=7){let rem=ver;for(let i=0;i<12;i++)rem=(rem<<1)^((rem>>>11)*0x1f25);const value=(ver<<12)|rem;
    for(let i=0;i<18;i++){const dark=((value>>>i)&1)===1,a=size-11+i%3,b=Math.floor(i/3);set(a,b,dark);set(b,a,dark)}}
  // Đặt dữ liệu theo đường zig-zag hai cột từ góc dưới phải.
  for(let right=size-1,i=0;right>=1;right-=2){if(right===6)right=5;
    for(let vert=0;vert<size;vert++)for(let j=0;j<2;j++){const x=right-j,upward=((right+1)&2)===0,y=upward?size-1-vert:vert;
      if(!isFunction[y][x]&&i<codewords.length*8){modules[y][x]=((codewords[i>>>3]>>>(7-(i&7)))&1)===1;i++}}}
  const MASKS=[(x,y)=>(x+y)%2===0,(x,y)=>y%2===0,x=>x%3===0,(x,y)=>(x+y)%3===0,(x,y)=>(Math.floor(x/3)+Math.floor(y/2))%2===0,
    (x,y)=>x*y%2+x*y%3===0,(x,y)=>(x*y%2+x*y%3)%2===0,(x,y)=>((x+y)%2+x*y%3)%2===0];
  const applyMask=mask=>{for(let y=0;y<size;y++)for(let x=0;x<size;x++)if(!isFunction[y][x]&&MASKS[mask](x,y))modules[y][x]=!modules[y][x]};
  let best=0,bestScore=Infinity;
  for(let mask=0;mask<8;mask++){applyMask(mask);drawFormat(mask);const score=penalty(modules,size);if(score<bestScore){bestScore=score;best=mask}applyMask(mask)}
  if(forceMask!==null)best=forceMask;
  applyMask(best);drawFormat(best);
  return {version:ver,size,mask:best,modules};
}
// Điểm phạt chuẩn: dãy cùng màu ≥5, khối 2×2, mẫu giống ô định vị (1:1:3:1:1 kèm 4 ô sáng), tỷ lệ ô tối lệch khỏi 50%.
function penalty(modules,size){
  let score=0,dark=0;
  const line=get=>{let run=1;for(let i=1;i<size;i++){if(get(i)===get(i-1))run++;else{if(run>=5)score+=run-2;run=1}}if(run>=5)score+=run-2;
    const seq=Array.from({length:size},(_,i)=>get(i)?1:0).join('');for(const pattern of ['10111010000','00001011101']){let at=seq.indexOf(pattern);while(at>=0){score+=40;at=seq.indexOf(pattern,at+1)}}};
  for(let y=0;y<size;y++)line(x=>modules[y][x]);
  for(let x=0;x<size;x++)line(y=>modules[y][x]);
  for(let y=0;y<size-1;y++)for(let x=0;x<size-1;x++){const c=modules[y][x];if(c===modules[y][x+1]&&c===modules[y+1][x]&&c===modules[y+1][x+1])score+=3}
  for(const row of modules)for(const cell of row)if(cell)dark++;
  score+=Math.floor(Math.abs(dark*20-size*size*10)/(size*size))*10;
  return score;
}
// SVG vuông, vùng trắng 4 ô quanh mã (bắt buộc để máy quét nhận ra), mỗi ô tối là một hình vuông 1×1 trong cùng một path.
function toSvg(text,{label='Mã QR'}={}){
  const {size,modules}=encode(text),quiet=4,total=size+quiet*2;let path='';
  for(let y=0;y<size;y++)for(let x=0;x<size;x++)if(modules[y][x])path+=`M${x+quiet},${y+quiet}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="${String(label).replace(/[<>&"]/g,'')}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${path}" fill="#000000"/></svg>`;
}

module.exports={encode,toSvg};
