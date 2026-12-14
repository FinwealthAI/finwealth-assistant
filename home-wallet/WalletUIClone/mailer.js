'use strict';
// Gửi email qua SMTP, không phụ thuộc thư viện ngoài. Cấu hình bằng biến môi trường (xem smtpConfig):
//   SMTP_HOST, SMTP_PORT (587 = STARTTLS, 465 = TLS ngay từ đầu), SMTP_USER, SMTP_PASS, SMTP_FROM ("Tên <dia@chi>" hoặc chỉ địa chỉ).
// Không bao giờ gửi tài khoản qua kết nối chưa mã hóa: cổng khác 465 mà máy chủ không hỗ trợ STARTTLS thì dừng (trừ khi insecure — chỉ dùng trong test).
const net=require('net'),tls=require('tls'),crypto=require('crypto');

function smtpConfig(env=process.env){
  const host=String(env.SMTP_HOST||'').trim(),user=String(env.SMTP_USER||'').trim(),pass=String(env.SMTP_PASS||''),from=String(env.SMTP_FROM||'').trim();
  if(!host||!user||!pass||!from)return null;
  return {host,port:Number(env.SMTP_PORT)||587,user,pass,from};
}
const addressOf=value=>{const match=String(value).match(/<([^>]+)>/);return (match?match[1]:String(value)).trim()};
// Tiêu đề có dấu tiếng Việt: mã hóa RFC 2047 (UTF-8, base64).
const encodeWord=text=>/^[\x20-\x7e]*$/.test(text)?text:`=?UTF-8?B?${Buffer.from(text,'utf8').toString('base64')}?=`;
const encodeFrom=from=>{const match=String(from).match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);return match&&match[1]?`${encodeWord(match[1])} <${match[2]}>`:addressOf(from)};
const base64Lines=text=>Buffer.from(text,'utf8').toString('base64').replace(/.{1,76}/g,line=>`${line}\r\n`);

function buildMessage({from,to,subject,text,html,date=new Date(),messageId}){
  const boundary=`=_${crypto.randomBytes(12).toString('hex')}`,domain=addressOf(from).split('@')[1]||'localhost';
  const head=[`From: ${encodeFrom(from)}`,`To: ${to}`,`Subject: ${encodeWord(subject)}`,`Date: ${date.toUTCString().replace('GMT','+0000')}`,
    `Message-ID: ${messageId||`<${crypto.randomBytes(12).toString('hex')}@${domain}>`}`,'MIME-Version: 1.0'];
  if(!html)return [...head,'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',base64Lines(text)].join('\r\n');
  return [...head,`Content-Type: multipart/alternative; boundary="${boundary}"`,'',
    `--${boundary}`,'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',base64Lines(text),
    `--${boundary}`,'Content-Type: text/html; charset=UTF-8','Content-Transfer-Encoding: base64','',base64Lines(html),
    `--${boundary}--`,''].join('\r\n');
}

// Một phiên SMTP: đọc từng phản hồi (nhiều dòng "250-..." kết thúc bằng "250 ..."), gửi lệnh, kiểm mã.
function session(socket,timeoutMs){
  let buffer='',waiting=null,failure=null,current=socket;
  const onData=chunk=>{buffer+=chunk.toString('utf8');pump()};
  const onError=error=>{failure=error;if(waiting){const reject=waiting.reject;waiting=null;reject(error)}};
  const pump=()=>{
    if(!waiting)return;
    // Chỉ xét các dòng đã trọn (có \r\n): dòng cuối của buffer có thể còn đang tới dở.
    const lines=buffer.split('\r\n'),complete=lines.slice(0,-1),done=complete.findIndex(line=>/^\d{3} /.test(line)||/^\d{3}$/.test(line));
    if(done<0)return;
    const reply=complete.slice(0,done+1);buffer=lines.slice(done+1).join('\r\n');
    const {resolve}=waiting;waiting=null;resolve({code:Number(reply[done].slice(0,3)),lines:reply.map(line=>line.slice(4))});
  };
  const attach=next=>{current.removeListener('data',onData);current.removeListener('error',onError);current=next;current.on('data',onData);current.on('error',onError);current.setTimeout(timeoutMs,()=>onError(new Error('SMTP quá thời gian chờ.')))};
  attach(socket);
  const read=()=>new Promise((resolve,reject)=>{if(failure)return reject(failure);waiting={resolve,reject};pump()});
  const expect=async(codes,what)=>{const reply=await read();if(!codes.includes(reply.code))throw Object.assign(new Error(`SMTP từ chối ${what}: ${reply.code} ${reply.lines.join(' ')}`.slice(0,300)),{smtpCode:reply.code});return reply};
  const command=async(line,codes,what=line.split(' ')[0])=>{current.write(`${line}\r\n`);return expect(codes,what)};
  // Trước STARTTLS phải gỡ bộ đọc khỏi socket gốc: nếu không, nó tranh mất dữ liệu bắt tay TLS và phiên treo.
  const detach=()=>{current.removeListener('data',onData);current.removeListener('error',onError);current.setTimeout(0);buffer='';return current};
  return {read,expect,command,attach,detach,get socket(){return current},end:()=>current.end()};
}
const connect=(options,secure)=>new Promise((resolve,reject)=>{
  const socket=secure?tls.connect({host:options.host,port:options.port,servername:options.host}):net.connect({host:options.host,port:options.port});
  socket.once(secure?'secureConnect':'connect',()=>{socket.removeListener('error',reject);resolve(socket)});socket.once('error',reject);
});
// Mở phiên đã mã hóa và đã đăng nhập. onlyVerify: đăng nhập xong thì thoát (kiểm tài khoản mà không gửi thư).
async function openSession(config,{timeoutMs=20000,insecure=false}={}){
  const implicit=Number(config.port)===465,socket=await connect(config,implicit),smtp=session(socket,timeoutMs);
  await smtp.expect([220],'lời chào');
  const name='wallet-ui.local';
  let caps=(await smtp.command(`EHLO ${name}`,[250],'EHLO')).lines;
  if(!implicit){
    if(caps.some(line=>/^STARTTLS\b/i.test(line))){
      await smtp.command('STARTTLS',[220]);
      const raw=smtp.detach();
      const secured=await new Promise((resolve,reject)=>{
        const upgraded=tls.connect({socket:raw,servername:config.host},()=>{upgraded.setTimeout(0);resolve(upgraded)});
        upgraded.once('error',reject);upgraded.setTimeout(timeoutMs,()=>{upgraded.destroy();reject(new Error('SMTP: quá thời gian bắt tay TLS.'))});
      });
      smtp.attach(secured);caps=(await smtp.command(`EHLO ${name}`,[250],'EHLO')).lines;
    }else if(!insecure){smtp.end();throw new Error('Máy chủ SMTP không hỗ trợ STARTTLS: không gửi tài khoản qua kết nối chưa mã hóa.')}
  }
  if(config.user){
    const auth=caps.find(line=>/^AUTH\b/i.test(line))||'';
    if(/\bPLAIN\b/i.test(auth))await smtp.command(`AUTH PLAIN ${Buffer.from(`\0${config.user}\0${config.pass}`).toString('base64')}`,[235],'đăng nhập');
    else{await smtp.command('AUTH LOGIN',[334],'đăng nhập');await smtp.command(Buffer.from(config.user).toString('base64'),[334],'tên đăng nhập');await smtp.command(Buffer.from(config.pass).toString('base64'),[235],'mật khẩu')}
  }
  return smtp;
}
async function verifySmtp(config,options){const smtp=await openSession(config,options);await smtp.command('QUIT',[221]).catch(()=>{});smtp.end();return true}
async function sendMail(config,{to,subject,text,html},options={}){
  if(!config)throw Object.assign(new Error('Chưa cấu hình gửi email (SMTP_HOST, SMTP_USER, SMTP_PASS, SMTP_FROM).'),{status:503});
  const smtp=await openSession(config,options);
  try{
    await smtp.command(`MAIL FROM:<${addressOf(config.from)}>`,[250],'người gửi');
    await smtp.command(`RCPT TO:<${addressOf(to)}>`,[250,251],'người nhận');
    await smtp.command('DATA',[354]);
    // Dòng bắt đầu bằng "." phải nhân đôi (dot-stuffing), kết thúc bằng một dòng chỉ có ".".
    const body=buildMessage({from:config.from,to:addressOf(to),subject,text,html}).replace(/\r\n\./g,'\r\n..');
    smtp.socket.write(`${body}\r\n.\r\n`);await smtp.expect([250],'nội dung thư');
    await smtp.command('QUIT',[221]).catch(()=>{});
  }finally{smtp.end()}
  return true;
}

module.exports={smtpConfig,buildMessage,sendMail,verifySmtp,addressOf};
