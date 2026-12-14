const test=require('node:test'),assert=require('node:assert/strict');
const mailer=require('../mailer'),mailSink=require('../mailsink'),auth=require('../auth');

test('mailer: cấu hình từ biến môi trường, thiếu là null',()=>{
  assert.equal(mailer.smtpConfig({}),null);
  assert.deepEqual(mailer.smtpConfig({SMTP_HOST:'smtp.x.com',SMTP_USER:'u',SMTP_PASS:'p',SMTP_FROM:'Home Wallet <noreply@x.com>'}),{host:'smtp.x.com',port:587,user:'u',pass:'p',from:'Home Wallet <noreply@x.com>'});
});
test('mailer: thư có tiêu đề tiếng Việt mã hóa RFC 2047, thân base64 giải ra đúng',()=>{
  const raw=mailer.buildMessage({from:'Home Wallet Ví <noreply@x.com>',to:'a@b.com',subject:'Đặt lại mật khẩu',text:'Xin chào\nlink',html:'<b>Xin chào</b>'});
  assert.match(raw,/^From: =\?UTF-8\?B\?[^?]+\?= <noreply@x\.com>\r\n/m);
  assert.equal(mailSink.headerOf(raw,'Subject'),'Đặt lại mật khẩu');
  assert.match(raw,/multipart\/alternative/);
  assert.ok(mailSink.decodedBodies(raw).includes('Xin chào\nlink'));
});
test('gửi thư qua SMTP tới hộp thư nội bộ (không TLS chỉ trong test): AUTH, nhiều dòng, dòng bắt đầu bằng dấu chấm',async()=>{
  const received=[];
  const server=mailSink.startMailSink({port:0,host:'127.0.0.1',onMessage:message=>received.push(message),log:{error(){}}});
  await new Promise(resolve=>server.once('listening',resolve));
  try{
    const config={host:'127.0.0.1',port:server.address().port,user:'user',pass:'pass',from:'Home Wallet <noreply@x.com>'};
    await mailer.sendMail(config,{to:'Bích <bich@x.com>',subject:'Thử',text:'Dòng 1\n.dòng bắt đầu bằng chấm'},{insecure:true});
    await new Promise(resolve=>setTimeout(resolve,50));
    assert.equal(received.length,1);assert.deepEqual(received[0].to,['bich@x.com']);
    assert.ok(mailSink.decodedBodies(received[0].raw).includes('Dòng 1\n.dòng bắt đầu bằng chấm'));
    // Không có STARTTLS mà không bật insecure: từ chối gửi tài khoản qua kết nối chưa mã hóa
    await assert.rejects(()=>mailer.sendMail(config,{to:'bich@x.com',subject:'x',text:'x'}),/STARTTLS/);
    await mailer.verifySmtp(config,{insecure:true});
  }finally{server.close()}
});
test('hộp thư nội bộ: lấy mã đặt lại từ thư Firefly (quoted-printable có ngắt dòng mềm, hoặc base64)',()=>{
  const token='a'.repeat(30)+'B9c8D7e6F5a4B3c2D1e0f9A8b7C6d5E4';
  const qp=`Subject: =?UTF-8?Q?Reset_your_password?=\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n<a href=3D"http://localhost/password/reset/${token.slice(0,40)}=\r\n${token.slice(40)}?email=3Dbich%40x.com">Reset</a>\r\n`;
  assert.equal(mailSink.resetTokenOf(qp),token);
  assert.equal(mailSink.headerOf(qp,'Subject'),'Reset your password');
  const b64=`Subject: x\r\nContent-Type: multipart/alternative; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(`Open http://app:8080/password/reset/${token} now`).toString('base64')}\r\n--b--\r\n`;
  assert.equal(mailSink.resetTokenOf(b64),token);
  assert.equal(mailSink.resetTokenOf('Subject: You logged in\r\n\r\nNew login from 1.2.3.4'),null);
});
test('đặt lại mật khẩu: đọc lỗi trên trang Firefly và đổi sang tiếng Việt',()=>{
  const html='<div class="form-group"><span class="help-block"><strong>The password field must be at least 16 characters.</strong></span><div class="alert alert-danger">This password reset token is invalid.</div></div>';
  assert.deepEqual(auth.pageErrors(html).map(auth.translateResetError),['Mật khẩu phải có ít nhất 16 ký tự.','Link đặt lại đã hết hạn hoặc đã dùng rồi. Hãy yêu cầu link mới.']);
  assert.equal(auth.translateResetError('Something else'),'Something else');
});
