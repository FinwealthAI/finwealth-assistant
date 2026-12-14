// Tài liệu đính kèm cho cố vấn (sao kê thẻ, sao kê bảo hiểm, thông báo bồi thường, hóa đơn): đọc chữ từ PDF bằng pdftotext (hỗ trợ PDF có mật khẩu), ảnh thì giữ nguyên để model có khả năng đọc ảnh xem.
// Không ghi tài liệu ra đĩa lâu dài: tệp tạm bị xóa ngay sau khi đọc, nội dung giữ trong bộ nhớ vài giờ theo từng người dùng. Mật khẩu chỉ dùng cho đúng một lần đọc, không lưu, không ghi log.
const {execFile}=require('child_process');
const crypto=require('crypto');
const fs=require('fs');
const os=require('os');
const path=require('path');

const MAX_FILE_BYTES=12*1024*1024,MAX_TEXT_CHARS=120_000,MAX_IMAGE_BYTES=4*1024*1024,MAX_PAGE_IMAGES=4,TTL_MS=3*3600_000,MAX_PER_USER=6;
class FileError extends Error{constructor(message,code,status=400){super(message);this.code=code;this.status=status}}

const run=(command,args,{timeout=40_000}={})=>new Promise(resolve=>execFile(command,args,{timeout,maxBuffer:64*1024*1024,encoding:'utf8'},(error,stdout,stderr)=>resolve({error,stdout:stdout||'',stderr:stderr||''})));
const sniff=buffer=>{
  if(buffer.subarray(0,4).toString('latin1')==='%PDF')return 'pdf';
  if(buffer.subarray(0,4).equals(Buffer.from([0x89,0x50,0x4e,0x47])))return 'png';
  if(buffer.subarray(0,3).equals(Buffer.from([0xff,0xd8,0xff])))return 'jpeg';
  if(buffer.subarray(0,4).toString('latin1')==='RIFF'&&buffer.subarray(8,12).toString('latin1')==='WEBP')return 'webp';
  return buffer.subarray(0,4096).includes(0)?'binary':'text';
};
const MEDIA={png:'image/png',jpeg:'image/jpeg',webp:'image/webp'};

async function readPdf(buffer,password){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'advisor-')),file=path.join(dir,'in.pdf');
  try{
    fs.writeFileSync(file,buffer,{mode:0o600});
    const pw=password?['-upw',String(password)]:[];
    const text=await run('pdftotext',['-layout','-enc','UTF-8',...pw,file,'-']);
    if(/incorrect password/i.test(text.stderr))throw new FileError(password?'Mật khẩu PDF không đúng.':'PDF này có mật khẩu: hãy nhập mật khẩu rồi đính kèm lại.',password?'wrong_password':'password_required');
    if(text.error&&!text.stdout)throw new FileError(/ENOENT/.test(String(text.error.message))?'Máy chủ chưa cài pdftotext (poppler-utils).':'Không đọc được PDF này (tệp hỏng hoặc định dạng lạ).',/ENOENT/.test(String(text.error.message))?'no_pdftotext':'unreadable_pdf');
    const pages=Math.max(1,text.stdout.split('\f').length-(text.stdout.endsWith('\f')?1:0));
    const clean=text.stdout.replace(/\f/g,'\n\n').replace(/[ \t]+\n/g,'\n').replace(/\n{4,}/g,'\n\n\n').trim();
    if(clean.length>=200)return {kind:'pdf-text',text:clean,pages,images:[]};
    // PDF dạng ảnh quét (không có chữ): dựng vài trang đầu thành ảnh để model đọc ảnh xem.
    const prefix=path.join(dir,'page'),render=await run('pdftoppm',['-r','110','-png','-f','1','-l',String(MAX_PAGE_IMAGES),...pw,file,prefix],{timeout:60_000});
    const images=[];let total=0;
    for(const name of fs.readdirSync(dir).filter(item=>/^page-\d+\.png$/.test(item)).sort()){
      const data=fs.readFileSync(path.join(dir,name));total+=data.length;
      if(total>MAX_IMAGE_BYTES*2)break;
      images.push({media_type:'image/png',data:data.toString('base64')});
    }
    if(!images.length&&!clean)throw new FileError(render.error?'PDF không có chữ và không dựng được ảnh để đọc.':'PDF không có nội dung đọc được.','empty_pdf');
    return {kind:'pdf-images',text:clean,pages,images};
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
}

// Trả {kind,text,pages,images,truncated}. Ném FileError (code: password_required, wrong_password, too_large, unsupported, ...).
async function extractFile({name,data,password}){
  const buffer=Buffer.from(String(data||''),'base64');
  if(!buffer.length)throw new FileError('Tệp rỗng.','empty');
  if(buffer.length>MAX_FILE_BYTES)throw new FileError(`Tệp quá lớn (tối đa ${Math.round(MAX_FILE_BYTES/1048576)} MB).`,'too_large',413);
  const type=sniff(buffer);
  if(type==='binary')throw new FileError('Định dạng này chưa được hỗ trợ. Hãy gửi PDF, ảnh (PNG/JPG/WEBP) hoặc tệp văn bản/CSV.','unsupported');
  if(MEDIA[type]){
    if(buffer.length>MAX_IMAGE_BYTES)throw new FileError(`Ảnh quá lớn (tối đa ${Math.round(MAX_IMAGE_BYTES/1048576)} MB). Hãy chụp/thu nhỏ lại.`,'too_large',413);
    return {kind:'image',text:'',pages:1,images:[{media_type:MEDIA[type],data:buffer.toString('base64')}],truncated:false};
  }
  const result=type==='pdf'?await readPdf(buffer,password):{kind:'text',text:buffer.toString('utf8').replace(/\r\n?/g,'\n').trim(),pages:1,images:[]};
  const truncated=result.text.length>MAX_TEXT_CHARS;
  return {...result,text:truncated?result.text.slice(0,MAX_TEXT_CHARS):result.text,truncated};
}

// ---- Kho tài liệu theo người dùng (bộ nhớ) ----
function createAttachmentStore(){
  const map=new Map();
  const sweep=()=>{const now=Date.now();for(const [id,item] of map)if(now-item.createdAt>TTL_MS)map.delete(id)};
  return {
    add(email,meta){
      sweep();
      const mine=[...map.values()].filter(item=>item.email===email).sort((a,b)=>a.createdAt-b.createdAt);
      while(mine.length>=MAX_PER_USER)map.delete(mine.shift().id);
      const id=crypto.randomBytes(8).toString('hex');map.set(id,{...meta,id,email,createdAt:Date.now()});return map.get(id);
    },
    // Chỉ trả tài liệu của chính người dùng đó.
    pick(email,ids){sweep();return (Array.isArray(ids)?ids:[]).slice(0,3).map(id=>map.get(String(id))).filter(item=>item&&item.email===email)},
    remove(email,id){const item=map.get(String(id));if(item&&item.email===email){map.delete(item.id);return true}return false}
  };
}
const KIND_LABEL={'pdf-text':'PDF','pdf-images':'PDF dạng ảnh quét',image:'ảnh',text:'văn bản'};
const manifestLine=item=>`- ${item.id} · ${item.name} · ${KIND_LABEL[item.kind]||item.kind} · ${item.pages} trang · ${item.text.length.toLocaleString('vi-VN')} ký tự${item.images.length?` · ${item.images.length} ảnh`:''}${item.truncated?' · ĐÃ CẮT BỚT (tài liệu dài hơn giới hạn đọc)':''}`;
// Nội dung tài liệu đưa vào lời hỏi: là DỮ LIỆU, '<' được thoát để tài liệu không giả được thẻ hệ thống.
const documentBlock=item=>`<tai_lieu_dinh_kem id="${item.id}" ten="${String(item.name).replace(/[<>"]/g,'')}">\n${item.text.replace(/</g,'‹')||'(không có chữ, xem ảnh đính kèm)'}\n</tai_lieu_dinh_kem>`;

const plainText=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();

module.exports={plainText,extractFile,createAttachmentStore,manifestLine,documentBlock,FileError,MAX_FILE_BYTES};
