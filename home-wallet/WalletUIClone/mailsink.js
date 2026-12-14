'use strict';
// Hộp thư nội bộ (máy chủ SMTP tối giản) chỉ để nhận thư Firefly gửi. Firefly không có API đổi mật khẩu nên app ví dùng luồng "quên mật khẩu"
// của chính Firefly: Firefly gửi thư chứa link /password/reset/<mã> về đây, app ví lấy mã rồi tự gửi email tiếng Việt qua SMTP thật (mailer.js),
// link trỏ về trang đặt lại của app ví. Các thư khác của Firefly (thông báo đăng nhập, nhắc hóa đơn...) bị bỏ, không ra ngoài.
// Cổng này KHÔNG được mở ra ngoài container (chỉ mạng docker của Firefly). Nhận mọi tài khoản AUTH vì Firefly luôn gửi tài khoản mặc định.
const net=require('net');

// Giải mã phần thân thư: quoted-printable (bỏ ngắt dòng mềm "=\r\n", đổi =XX) và các phần base64.
function decodeQuotedPrintable(text){return text.replace(/=\r?\n/g,'').replace(/=([0-9A-F]{2})/gi,(_,hex)=>String.fromCharCode(parseInt(hex,16)))}
function decodedBodies(raw){
  const out=[decodeQuotedPrintable(raw)];
  for(const match of raw.matchAll(/Content-Transfer-Encoding:\s*base64\s*\r?\n(?:[^\r\n]+\r?\n)*\r?\n([A-Za-z0-9+/=\r\n]+)/gi)){
    try{out.push(Buffer.from(match[1].replace(/\s+/g,''),'base64').toString('utf8'))}catch{}
  }
  return out.join('\n');
}
function headerOf(raw,name){
  const head=raw.split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g,' '),match=head.match(new RegExp(`^${name}:\\s*(.*)$`,'im'));
  if(!match)return '';
  return match[1].replace(/=\?UTF-8\?B\?([^?]+)\?=/gi,(_,b64)=>Buffer.from(b64,'base64').toString('utf8')).replace(/=\?UTF-8\?Q\?([^?]+)\?=/gi,(_,qp)=>decodeQuotedPrintable(qp.replace(/_/g,' '))).trim();
}
// Mã đặt lại mật khẩu trong thư của Firefly (route password.reset: /password/reset/<mã>).
function resetTokenOf(raw){const match=decodedBodies(raw).match(/\/password\/reset\/([A-Za-z0-9]{20,128})/);return match?match[1]:null}

function startMailSink({port,host='0.0.0.0',onMessage,maxBytes=2_000_000,log=console}){
  const server=net.createServer(socket=>{
    let buffer='',inData=false,data='',from='',to=[],authStep=null;
    const reply=line=>socket.write(`${line}\r\n`);
    const reset=()=>{inData=false;data='';from='';to=[]};
    socket.setTimeout(60_000,()=>socket.destroy());socket.on('error',()=>{});
    reply('220 wallet-ui mail sink');
    socket.on('data',chunk=>{
      buffer+=chunk.toString('utf8');
      if(buffer.length+data.length>maxBytes){reply('552 Thư quá lớn');socket.destroy();return}
      let index;
      while((index=buffer.indexOf('\r\n'))>=0){
        const line=buffer.slice(0,index);buffer=buffer.slice(index+2);
        if(inData){
          if(line==='.'){
            const message={from,to:[...to],raw:data};reset();reply('250 OK');
            // Trả lời Firefly trước, xử lý sau: không giữ yêu cầu của Firefly chờ gửi thư thật.
            setImmediate(()=>Promise.resolve().then(()=>onMessage(message)).catch(error=>log.error(`[mail-sink] Lỗi xử lý thư: ${error.message}`)));
          }else data+=`${line.startsWith('..')?line.slice(1):line}\r\n`;
          continue;
        }
        if(authStep){authStep=authStep==='user'?'pass':null;reply(authStep?'334 UGFzc3dvcmQ6':'235 OK');continue}
        const [verb]=line.split(' '),upper=verb.toUpperCase();
        if(upper==='EHLO')reply('250-wallet-ui\r\n250-AUTH PLAIN LOGIN\r\n250-8BITMIME\r\n250 SIZE 2000000');
        else if(upper==='HELO')reply('250 wallet-ui');
        else if(upper==='AUTH'){const [,mechanism,initial]=line.split(' ');if(/^LOGIN$/i.test(mechanism)){authStep='user';reply('334 VXNlcm5hbWU6')}else if(initial)reply('235 OK');else{authStep='pass';reply('334 ')}}
        else if(upper==='MAIL'){from=(line.match(/<([^>]*)>/)||[])[1]||'';reply('250 OK')}
        else if(upper==='RCPT'){const address=(line.match(/<([^>]*)>/)||[])[1];if(address)to.push(address.toLowerCase());reply('250 OK')}
        else if(upper==='DATA'){if(!to.length)reply('503 Thiếu người nhận');else{inData=true;data='';reply('354 Gửi nội dung, kết thúc bằng dòng "."')}}
        else if(upper==='RSET'){reset();reply('250 OK')}
        else if(upper==='NOOP')reply('250 OK');
        else if(upper==='QUIT'){reply('221 Tạm biệt');socket.end()}
        else reply('502 Không hỗ trợ');
      }
    });
  });
  server.listen(port,host);
  return server;
}

module.exports={startMailSink,resetTokenOf,headerOf,decodedBodies};
