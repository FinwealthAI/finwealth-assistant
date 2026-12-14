// Kiểm tra mô hình AI đang cấu hình cho cố vấn (local hoặc Anthropic): một câu hỏi nhỏ có gọi công cụ calculate, không đọc dữ liệu ví.
//   docker exec wallet_ui node advisor-selftest.js
// Mô hình nội bộ: kiểm được máy chạy mô hình có tới được không, model có gọi công cụ được không (nhiều model nhỏ không làm được).
const {loadConfig,createAdvisor,describeEndpoint}=require('./advisor');
const config=loadConfig();
if(!config.enabled){console.error(`Cố vấn đang tắt: ${config.disabledReason} (xem README, mục Cố vấn tài chính).`);process.exit(2)}
console.log(`Nhà cung cấp: ${config.provider} · ${describeEndpoint(config)} · model: ${config.model} · chính sách dữ liệu: ${config.policy}${config.provider==='anthropic'?` · effort: ${config.effort||'(mặc định)'} · fallback: ${config.fallbacks?'bật':'tắt'}`:''}`);
createAdvisor({config,port:0}).selfTest().then(result=>{
  console.log(`Trả lời: ${result.text}\nCông cụ đã gọi: ${result.tools.join(', ')||'(không)'}\nToken vào/ra: ${result.usage.input}/${result.usage.output}${config.provider==='local'?'':` · ước tính $${result.usd.toFixed(4)}`}`);
  console.log(result.tools.includes('calculate')?'ĐẠT: gọi được mô hình, vòng công cụ và tham số đều được chấp nhận.':'CHÚ Ý: model không gọi công cụ (cố vấn cần model biết gọi công cụ); vẫn gọi được mô hình.');
}).catch(error=>{console.error(`THẤT BẠI [${error.code||'error'}]: ${error.message}`);process.exit(1)});
