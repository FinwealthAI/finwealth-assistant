// Cấu hình riêng của từng người dùng, tách khỏi code.
// Tệp mặc định (health-config.json, category-rules.json) nằm cạnh code và dùng chung cho mọi người.
// Phần riêng (tên ví, quỹ, số TK, luật hạng mục theo tên người nhà...) đặt ở WALLET_CONFIG_DIR/<tên>.local.json
// (Compose: firefly-iii/import/config/, gitignored). Tệp riêng đè lên tệp mặc định: object gộp theo từng khóa,
// còn mảng và giá trị đơn thì thay hẳn (vd. "rules" trong tệp riêng thay toàn bộ danh sách luật mặc định).
const fs=require('fs');
const path=require('path');

const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);

function merge(base,override){
  if(!isObject(base)||!isObject(override))return override;
  const out={...base};
  for(const [key,value] of Object.entries(override))out[key]=key in base?merge(base[key],value):value;
  return out;
}

function localFile(name,dir=process.env.WALLET_CONFIG_DIR){
  return dir?path.join(dir,name.replace(/\.json$/,'.local.json')):null;
}

// Đọc tệp mặc định `name` (cạnh code) rồi gộp tệp riêng nếu có. Tệp riêng hỏng JSON thì báo lỗi rõ thay vì lặng lẽ bỏ qua.
function loadConfig(name,{dir=process.env.WALLET_CONFIG_DIR,baseDir=__dirname}={}){
  const base=JSON.parse(fs.readFileSync(path.join(baseDir,name),'utf8'));
  const file=localFile(name,dir);
  if(!file||!fs.existsSync(file))return base;
  try{return merge(base,JSON.parse(fs.readFileSync(file,'utf8')))}
  catch(error){throw new Error(`${file}: ${error.message}`)}
}

module.exports={loadConfig,merge,localFile};
