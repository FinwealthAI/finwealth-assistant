'use strict';
// Mã một lần theo thời gian (TOTP, RFC 6238: HMAC-SHA1, 6 chữ số, bước 30 giây) — chuẩn của Google/Microsoft Authenticator, 1Password...
// Không phụ thuộc thư viện ngoài. Khóa bí mật 20 byte, mã hóa base32 để nhập vào ứng dụng.
const crypto=require('crypto');
const ALPHABET='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',STEP_SECONDS=30,DIGITS=6;

function base32Encode(buffer){
  let bits=0,value=0,out='';
  for(const byte of buffer){value=(value<<8)|byte;bits+=8;while(bits>=5){out+=ALPHABET[(value>>>(bits-5))&31];bits-=5}}
  if(bits>0)out+=ALPHABET[(value<<(5-bits))&31];
  return out;
}
function base32Decode(text){
  const clean=String(text).toUpperCase().replace(/[\s=-]/g,'');
  let bits=0,value=0;const out=[];
  for(const char of clean){const index=ALPHABET.indexOf(char);if(index<0)throw new Error('Khóa base32 không hợp lệ.');value=(value<<5)|index;bits+=5;if(bits>=8){out.push((value>>>(bits-8))&255);bits-=8}}
  return Buffer.from(out);
}
const generateSecret=()=>base32Encode(crypto.randomBytes(20));
const stepAt=(time=Date.now())=>Math.floor(time/1000/STEP_SECONDS);
function codeAt(secret,step){
  const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(step));
  const mac=crypto.createHmac('sha1',base32Decode(secret)).update(counter).digest(),offset=mac[mac.length-1]&15;
  return String((mac.readUInt32BE(offset)&0x7fffffff)%10**DIGITS).padStart(DIGITS,'0');
}
// Kiểm mã: chấp nhận lệch ±window bước (đồng hồ điện thoại lệch); không nhận lại bước đã dùng (lastStep) để mã bị nhìn trộm không dùng lại được.
// Trả bước khớp (để lưu làm lastStep) hoặc null.
function verify(secret,code,{time=Date.now(),window=1,lastStep=null}={}){
  const digits=String(code||'').replace(/\s/g,'');
  if(!/^\d{6}$/.test(digits))return null;
  const now=stepAt(time);
  for(let delta=-window;delta<=window;delta++){
    const step=now+delta;if(lastStep!==null&&step<=lastStep)continue;
    const expected=codeAt(secret,step);
    if(crypto.timingSafeEqual(Buffer.from(expected),Buffer.from(digits)))return step;
  }
  return null;
}
// Link cài đặt: điện thoại mở link này thì ứng dụng Authenticator tự thêm tài khoản; trên máy tính thì nhập khóa bằng tay.
const otpauthUri=({secret,account,issuer='Home Wallet'})=>`otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
const formatSecret=secret=>secret.replace(/(.{4})/g,'$1 ').trim();

// Địa chỉ của máy này, mạng nội bộ hoặc Tailscale (100.64.0.0/10, fd7a:115c:a1e0::/48).
function isLocalAddress(remoteAddress){
  const address=String(remoteAddress||'').replace(/^::ffff:/i,'').toLowerCase();
  if(address==='::1'||/^fd7a:115c:a1e0:/.test(address))return true;
  const parts=address.split('.').map(Number);
  if(parts.length!==4||parts.some(part=>!Number.isInteger(part)||part<0||part>255))return false;
  const [a,b]=parts;
  return a===127||a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127);
}
function isTailnetAddress(value){
  const address=String(value||'').replace(/^::ffff:/i,'').toLowerCase();
  if(/^fd7a:115c:a1e0:/.test(address))return true;
  const parts=address.split('.').map(Number);
  return parts.length===4&&parts.every(part=>Number.isInteger(part)&&part>=0&&part<=255)&&parts[0]===100&&parts[1]>=64&&parts[1]<=127;
}

// Proxy DUY NHẤT được tin: Tailscale Serve trong tailnet (`tailscale serve --https=8443`, địa chỉ HTTPS để cài app lên điện thoại).
// Nó luôn ghi đè X-Forwarded-For bằng ĐÚNG MỘT địa chỉ của máy gửi (Go ReverseProxy bỏ giá trị máy khách tự gửi) và gắn
// Tailscale-Funnel-Request khi yêu cầu đến từ Internet qua Funnel. Nên chỉ nhận khi: kết nối trực tiếp tới app đến từ máy này / mạng
// nội bộ (chính tailscaled), X-Forwarded-For là một địa chỉ Tailscale, không phải Funnel, không có Forwarded / X-Real-IP (proxy khác).
// Proxy công khai (Funnel, nginx…) đặt X-Forwarded-For là IP Internet hoặc nối thêm vào danh sách → không qua được.
function viaTailscaleServe(remoteAddress,headers={}){
  if(!headers['x-forwarded-for']||headers.forwarded||headers['x-real-ip']||headers['tailscale-funnel-request'])return false;
  if(!isLocalAddress(remoteAddress))return false;
  const forwarded=String(headers['x-forwarded-for']).split(',').map(item=>item.trim()).filter(Boolean);
  return forwarded.length===1&&isTailnetAddress(forwarded[0]);
}

// Chỉ cho đăng nhập bằng mã khi yêu cầu đến từ máy này, mạng nội bộ hoặc Tailscale: trực tiếp, hoặc qua Tailscale Serve (ở trên).
// Mọi proxy khác (có X-Forwarded-For/Forwarded/X-Real-IP: có thể là Tailscale Funnel hay reverse proxy đưa app ra Internet) → phải dùng mật khẩu.
function isLocalNetwork(remoteAddress,headers={}){
  if(headers['x-forwarded-for']||headers.forwarded||headers['x-real-ip'])return viaTailscaleServe(remoteAddress,headers);
  return isLocalAddress(remoteAddress);
}

// Địa chỉ thật của máy gửi để đếm số lần sai và ghi nhật ký: qua Tailscale Serve thì mọi yêu cầu đều tới từ tailscaled (cùng một địa chỉ),
// nên lấy địa chỉ Tailscale trong X-Forwarded-For; trường hợp khác giữ địa chỉ của kết nối.
function clientAddress(remoteAddress,headers={}){
  return viaTailscaleServe(remoteAddress,headers)?String(headers['x-forwarded-for']).trim():String(remoteAddress||'unknown');
}

module.exports={base32Encode,base32Decode,generateSecret,codeAt,stepAt,verify,otpauthUri,formatSecret,isLocalNetwork,isTailnetAddress,viaTailscaleServe,clientAddress,STEP_SECONDS};
