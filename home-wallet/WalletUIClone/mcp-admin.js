// Quản trị kết nối MCP. Chạy trong container: docker exec -it wallet_mcp node mcp-admin.js <lệnh>
//   token  --email E [--label L] [--write] [--profiles "Bích,Cả nhà"] [--default "Cả nhà"] [--privacy strict|off] [--days 90]  Tạo token cố định. In token MỘT lần.
//   pair   --email E [--label L] [--write] [--profiles ...] [--default ...] [--privacy strict|off] [--days 90]                 Tạo mã ghép nối 10 phút cho OAuth.
//   service --email E --tools t1,t2 [--label L] [--days 365]                          Token dịch vụ cho thành phần khác (vd. Health Home Wallet): chỉ đọc đúng các công cụ đã liệt kê, không bị "Đăng xuất mọi thiết bị" thu hồi.
//   list   [--all]                                                                    Các kết nối đang hiệu lực (--all: cả đã thu hồi/hết hạn).
//   revoke <id> | --email E | --all                                                   Thu hồi: token ngừng dùng được ngay.
//   audit  [--limit 50]                                                               Nhật ký công cụ đã chạy (không có tham số/số liệu).
// Mặc định CHỈ ĐỌC. --write mới có thêm công cụ ghi sổ (chỉ hiệu lực khi chế độ riêng tư là off). --profiles giới hạn hồ sơ/nhóm (tên hoặc id) nền tảng được thấy.
// --default: hồ sơ/nhóm công cụ dùng khi model không truyền scope; bỏ trống = tự chọn nhóm gia đình chứa hồ sơ riêng của email (không có quỹ riêng), không có nhóm thì hồ sơ riêng.
// --privacy: strict (ẩn PII, chỉ đọc) hoặc off (đủ dữ liệu); bỏ trống = theo MCP_PRIVACY_MODE của máy chủ (mặc định strict).
// Quyền xem của email được chụp từ lần đăng nhập web gần nhất của họ (cùng quy tắc chủ/không chủ), nên email phải đã đăng nhập Home Wallet ít nhất một lần.
const {parseArgs}=require('node:util');
const {openMcpStore}=require('./mcp-store');

const fail=message=>{console.error(`Lỗi: ${message}`);process.exit(1)};
const dateTime=value=>value?String(value).replace('T',' ').slice(0,16):'—';

function main(argv=process.argv.slice(2),env=process.env){
  const [command,...rest]=argv;
  if(!command||['-h','--help','help'].includes(command)){console.log(require('fs').readFileSync(__filename,'utf8').split('\n').slice(0,11).map(line=>line.replace(/^\/\/ ?/,'')).join('\n'));return}
  const {values,positionals}=parseArgs({args:rest,allowPositionals:true,options:{tools:{type:'string'},email:{type:'string'},label:{type:'string'},write:{type:'boolean',default:false},profiles:{type:'string'},default:{type:'string'},privacy:{type:'string'},days:{type:'string'},all:{type:'boolean',default:false},limit:{type:'string'}}});
  const store=openMcpStore(env.WALLET_DB_FILE||'/data/db/wallet-ui.db');
  try{
    if(command==='token'||command==='pair'){
      const email=String(values.email||'').trim().toLowerCase();
      if(!email)fail('Thiếu --email.');
      const snapshot=store.sessionSnapshot(email);
      if(!snapshot)fail(`Chưa thấy phiên đăng nhập web nào của ${email} (phiên 30 ngày có thể đã hết hạn). Hãy đăng nhập Home Wallet bằng email này một lần rồi chạy lại.`);
      const days=Number(values.days||90);
      if(!Number.isInteger(days)||days<1||days>365)fail('--days phải là số nguyên từ 1 đến 365.');
      const allowedScopes=values.profiles?values.profiles.split(',').map(item=>item.trim()).filter(Boolean):null;
      const defaultScope=String(values.default||'').trim().slice(0,80)||null;
      if(defaultScope&&allowedScopes&&!allowedScopes.some(item=>item.trim().toLowerCase()===defaultScope.toLowerCase()))fail('--default phải là một trong các hồ sơ/nhóm ở --profiles.');
      const rawPrivacy=values.privacy===undefined?'':String(values.privacy).trim().toLowerCase();
      if(rawPrivacy&&rawPrivacy!=='strict'&&rawPrivacy!=='off')fail('--privacy phải là strict hoặc off.');
      const privacyMode=rawPrivacy||null;
      const options={email,owner:snapshot.owner,profileIds:snapshot.profileIds,label:(values.label||(command==='pair'?'Nền tảng chat':'Token MCP')).slice(0,80),canWrite:values.write,allowedScopes,defaultScope,privacyMode,days};
      const summary=`${email} (${snapshot.owner?'tài khoản quản trị':'chỉ hồ sơ riêng'}) · ${values.write?'ĐỌC + GHI SỔ':'chỉ đọc'} · ${allowedScopes?`chỉ xem: ${allowedScopes.join(', ')}`:'mọi hồ sơ/nhóm tài khoản này xem được'} · mặc định: ${defaultScope||'nhóm gia đình (tự chọn)'} · riêng tư: ${privacyMode||'theo máy chủ'} · ${days} ngày`;
      if(command==='token'){
        const {grant,token}=store.createStaticToken(options);
        console.log(`Đã tạo kết nối ${grant.id}\n  ${summary}\n\nTOKEN (chỉ hiện một lần, hãy cất vào nơi an toàn):\n  ${token}\n\nDùng: header "Authorization: Bearer <token>" tới ${env.MCP_PUBLIC_URL||'http://127.0.0.1:8082'}/mcp\nThu hồi: node mcp-admin.js revoke ${grant.id}`);
      }else{
        const {code,expiresAt}=store.createPairing(options);
        console.log(`MÃ GHÉP NỐI (một lần, hết hạn lúc ${dateTime(expiresAt)} UTC):\n\n  ${code.slice(0,5)}-${code.slice(5)}\n\n  ${summary}\n\nNhập mã này vào trang "Kết nối với Home Wallet" hiện ra khi thêm kết nối ở nền tảng chat.`);
      }
    }else if(command==='service'){
      const email=String(values.email||'').trim().toLowerCase();
      if(!email)fail('Thiếu --email.');
      const snapshot=store.sessionSnapshot(email);
      if(!snapshot)fail(`Chưa thấy phiên đăng nhập web nào của ${email}. Hãy đăng nhập Home Wallet bằng email này một lần rồi chạy lại.`);
      if(!snapshot.owner)fail('Token dịch vụ phải tạo bằng email tài khoản quản trị (chủ).');
      const {READ_TOOLS}=require('./mcp-tools');
      const wanted=[...new Set(String(values.tools||'').split(',').map(item=>item.trim()).filter(Boolean))];
      if(!wanted.length)fail('Thiếu --tools (vd. --tools get_health_insurance_data).');
      const unknown=wanted.filter(name=>!READ_TOOLS.includes(name));
      if(unknown.length)fail(`Không phải công cụ đọc: ${unknown.join(', ')}. Token dịch vụ chỉ mở công cụ đọc.`);
      const days=Number(values.days||365);
      if(!Number.isInteger(days)||days<1||days>1825)fail('--days phải là số nguyên từ 1 đến 1825.');
      const {grant,token}=store.createServiceToken({email,owner:true,profileIds:snapshot.profileIds,label:(values.label||'Token dịch vụ').slice(0,80),tools:wanted,days});
      console.log(`Đã tạo token dịch vụ ${grant.id}\n  ${email} · chỉ đọc: ${wanted.join(', ')} · ${days} ngày (hết hạn ${dateTime(grant.expiresAt)} UTC)\n  Không bị thu hồi khi "Đăng xuất mọi thiết bị" hay khởi động lại; chỉ ngừng khi hết hạn hoặc: node mcp-admin.js revoke ${grant.id}\n\nTOKEN (chỉ hiện một lần, hãy cất vào nơi an toàn):\n  ${token}`);
    }else if(command==='list'){
      const grants=store.listGrants({includeRevoked:values.all});
      if(!grants.length)console.log('Chưa có kết nối nào.');
      for(const grant of grants)console.log(`${grant.id}  ${grant.email}  ${grant.label}  [${grant.via}]  ${grant.canWrite?'đọc+ghi':'chỉ đọc'}${grant.tools?` (${grant.tools.join(', ')})`:''}  riêng tư: ${grant.privacyMode||'theo máy chủ'}  ${grant.allowedScopes?`chỉ xem: ${grant.allowedScopes.join(', ')}`:'mọi hồ sơ'}  mặc định: ${grant.defaultScope||'tự chọn'}  tạo ${dateTime(grant.createdAt)}  hết hạn ${dateTime(grant.expiresAt)}  dùng gần nhất ${dateTime(grant.lastUsedAt)}${grant.revokedAt?`  ĐÃ THU HỒI ${dateTime(grant.revokedAt)} (${grant.revokedReason})`:''}`);
    }else if(command==='revoke'){
      const email=values.email?String(values.email).trim().toLowerCase():null;
      if(!values.all&&!email&&!positionals[0])fail('Cho id kết nối, hoặc --email, hoặc --all.');
      const count=store.revoke({id:positionals[0],email,all:values.all},'admin');
      console.log(count?`Đã thu hồi ${count} kết nối; token của chúng không dùng được nữa.`:'Không có kết nối nào khớp (hoặc đã thu hồi từ trước).');
    }else if(command==='audit'){
      for(const row of store.recentAudit(Number(values.limit)||50))console.log(`${dateTime(row.at)}  ${row.grantId}  ${row.label||''}  ${row.tool}  ${row.scope||'—'}  ${row.ok?'ok':'LỖI'}  ${row.ms}ms${row.detail?`  ${row.detail}`:''}`);
    }else fail(`Lệnh không biết: ${command}. Xem: node mcp-admin.js help`);
  }finally{store.close()}
}

if(require.main===module)main();
module.exports={main};
