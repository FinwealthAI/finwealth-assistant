// Anthropic giả có độ trễ, dùng để xem giao diện cố vấn chạy thật (không tốn tiền, không gửi dữ liệu ra ngoài):
//   docker exec -d wallet_ui node /app/test/ui-mock.js   (cổng lấy từ ANTHROPIC_BASE_URL)
const http=require('http');
const port=Number(new URL(process.env.ANTHROPIC_BASE_URL||'http://127.0.0.1:9911').port);
const FINAL=`**Kết luận:** tháng này bạn đang chi *ít hơn* thu, nhưng tháng trước thì ngược lại.

### Bằng chứng
- Thu tháng 10: 79,8 triệu ₫; chi: 87,6 triệu ₫ (sinh hoạt 71,6 triệu).
- Tỷ lệ tiết kiệm trung bình 6 tháng: 37,2%, trên mục tiêu 20%.

| Nhóm chi | Số tiền | Tỷ trọng |
|---|---|---|
| Chi phí sinh hoạt | 71,6 triệu ₫ | 82% |
| Bảo hiểm | 6,3 triệu ₫ | 7% |
| Khác (không tính sinh hoạt) | 9,7 triệu ₫ | 11% |

### Khuyến nghị
1. Quỹ khẩn cấp mới đủ **-0,4 tháng** sinh hoạt: ưu tiên trả dư nợ thẻ trước hạn để không bị tính lãi.
2. Giữ chi sinh hoạt dưới 48 triệu ₫/tháng (mức trung bình 6 tháng).
3. Hạng mục "Nhà cửa" tăng bất thường: kiểm tra lại các khoản lớn.

*Giả định: số liệu tới ngày 09/11/2026; chưa tính lạm phát.* Với quyết định lớn, bạn nên cân nhắc hỏi thêm chuyên gia.`;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
http.createServer((req,res)=>{
  let raw='';req.on('data',chunk=>raw+=chunk);
  req.on('end',async()=>{
    const body=JSON.parse(raw||'{}'),system=typeof body.system==='string'?body.system:JSON.stringify(body.system),last=body.messages.at(-1),afterTool=Array.isArray(last.content)&&last.content.some(block=>block.type==='tool_result');
    const specialist=/chuyên gia "/.test(system);
    let blocks;
    if(specialist)blocks=afterTool?[{type:'text',text:'Kết luận: chi vượt thu 7,8 triệu ₫ trong tháng 10 (giả).'}]:[{type:'tool_use',id:'t_s',name:'search_transactions',input:{start:'2026-10-01',end:'2026-11-09',group_by:'group'}}];
    else blocks=afterTool?[{type:'text',text:FINAL}]:[{type:'text',text:'Để mình xem số liệu chi tiêu...'},{type:'tool_use',id:'t_o',name:'ask_specialist',input:{specialist:'spending',question:'So sánh chi tiêu tháng 10 và tháng 11/2026 theo nhóm hạng mục.'}}];
    await sleep(900);
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const send=(event,data)=>res.write(`event: ${event}\ndata: ${JSON.stringify({type:event,...data})}\n\n`);
    send('message_start',{message:{id:'m',type:'message',role:'assistant',content:[],model:body.model,stop_reason:null,stop_sequence:null,usage:{input_tokens:900,output_tokens:1}}});
    for(const [index,block] of blocks.entries()){
      if(block.type==='text'){send('content_block_start',{index,content_block:{type:'text',text:''}});for(const part of block.text.match(/.{1,14}/gs)){send('content_block_delta',{index,delta:{type:'text_delta',text:part}});await sleep(25)}}
      else{send('content_block_start',{index,content_block:{type:'tool_use',id:block.id,name:block.name,input:{}}});send('content_block_delta',{index,delta:{type:'input_json_delta',partial_json:JSON.stringify(block.input)}})}
      send('content_block_stop',{index});
    }
    send('message_delta',{delta:{stop_reason:blocks.some(block=>block.type==='tool_use')?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:120}});send('message_stop',{});res.end();
  });
}).listen(port,'127.0.0.1',()=>console.log(`ui-mock :${port}`));
