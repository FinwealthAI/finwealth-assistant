// Ai đã góp bao nhiêu vào từng tài sản/quỹ chung: theo dõi "thành phần" số dư của mỗi tài khoản theo thời gian.
// - Khoản Góp vốn từ một người cộng vào thành phần của tài khoản nhận (người đó).
// - Chuyển tiền giữa các tài khoản chung (kể cả ví trung chuyển như cash bich) mang theo thành phần theo đúng tỷ lệ số dư lúc chuyển.
// - Chi hoặc cho vay từ tài khoản làm giảm thành phần theo tỷ lệ.
// - Tiền vào từ ngoài mà không phải Góp vốn (tiền mừng, lãi, thu nợ, số dư mở đầu) thuộc phần "chưa rõ nguồn" (khóa rỗng).
const OTHER='';

function attribute({accountIds,transactions,isContribution}){
  const comp=new Map([...accountIds].map(id=>[String(id),new Map()]));
  const total=id=>{let sum=0;for(const value of comp.get(id).values())sum+=value;return sum};
  const add=(id,who,amount)=>{if(comp.has(id)&&amount>0){const entry=comp.get(id);entry.set(who,(entry.get(who)||0)+amount)}};
  const take=(id,amount)=>{
    const entry=comp.get(id),sum=total(id),moved=new Map();
    if(sum<=0)return {moved,missing:amount};
    const share=Math.min(amount,sum)/sum;
    for(const [who,value] of entry){const part=value*share;moved.set(who,part);entry.set(who,value-part)}
    return {moved,missing:Math.max(0,amount-sum)};
  };
  // Trong cùng một tháng, tiền góp (ghi cuối tháng cho cả tháng) được tính trước các lần chuyển và chi của tháng đó.
  const rank=item=>item.type==='deposit'?0:1,day=item=>String(item.date).slice(0,10);
  const order=(a,b)=>day(a).slice(0,7).localeCompare(day(b).slice(0,7))||rank(a)-rank(b)||day(a).localeCompare(day(b))||Number(a.id)-Number(b.id);
  for(const item of [...transactions].sort(order)){
    const amount=Number(item.amount);if(!(amount>0))continue;
    const from=String(item.sourceId),to=String(item.destinationId);
    let moved=new Map(),missing=amount;
    if(comp.has(from))({moved,missing}=take(from,amount));
    else if(item.type==='deposit'&&isContribution(item)){moved=new Map([[item.sourceName,amount]]);missing=0}
    if(comp.has(to)){for(const [who,value] of moved)add(to,who,value);add(to,OTHER,missing)}
  }
  return comp;
}

module.exports={OTHER,attribute};
