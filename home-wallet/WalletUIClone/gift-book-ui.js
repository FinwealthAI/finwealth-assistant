'use strict';
// Giao diện Sổ hiếu hỉ (Báo cáo › Sổ hiếu hỉ): ai đã đi tiền các dịp của nhà mình (cưới, tang, thôi nôi...) bao nhiêu, mình đã đi lại bao nhiêu, lần tới nên đi khoảng bao nhiêu.
//   - Danh sách người (tìm bỏ dấu, lọc nhóm/trạng thái), bấm để xem chi tiết: khoản họ mừng (sửa tay), các khoản mình đã đi (giao dịch Firefly, bỏ liên kết), sửa tên/nhóm/tên gọi khác.
//   - Khoản mình đã đi mà sổ thu chi không có (trước khi ghi chép, vàng/tiền chưa ghi trước khi chốt số dư): ghi tay ở từng người, hoặc chọn nhiều người rồi ghi một lượt.
//   - Nhập danh sách theo MẪU CHUẨN (tải tệp mẫu, câu hướng dẫn cho AI chuyển bảng), xem trước rồi mới ghi.
//   - Ghép khoản chi Lễ nghĩa trong Firefly với người trong sổ: app chỉ gợi ý (chắc chắn / nhiều khả năng / không khớp), người dùng xác nhận.
//   - Thẻ gợi ý trong form ghi chép khi diễn giải có "cưới"... khớp người trong sổ, kèm ô "Liên kết khoản này".
// Số liệu và quy tắc tính ở máy chủ (gifts.js); ở đây chỉ hiển thị và gửi thao tác.
(function(){
  const STATUS={chua_dap_le:['Chưa đáp lễ','warn'],da_dap_le:['Đã đáp lễ','pos'],minh_di_truoc:['Mình đi trước','info'],chi_minh_di:['Mình đã đi','muted'],chua_co:['Chưa có khoản nào','muted']};
  const COMPARE={thap_hon:'thấp hơn số họ đi',tuong_duong:'tương đương số họ đi',cao_hon:'cao hơn số họ đi'};
  const KIND_LABEL={mung:'Tiền đi (mừng/phúng)',chi_phi_di:'Chi phí đi lại (không tính)'};
  const EVENT_KINDS=[['cuoi','Đám cưới'],['hoi','Đám hỏi'],['thoi_noi','Thôi nôi'],['day_thang','Đầy tháng'],['tan_gia','Tân gia'],['mung_tho','Mừng thọ'],['tang','Đám tang'],['gio','Đám giỗ'],['khac','Dịp khác']];
  const plain=value=>String(value??'').toLowerCase().replace(/đ/g,'d').normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^a-z0-9]+/g,' ').trim();
  const OCCASION=/\b(cuoi|dam\s*hoi|an\s*hoi|thoi\s*noi|day\s*thang|tan\s*gia|mung\s*tho|phung|vieng|dam\s*tang|dam\s*gio|dam\s*ma|ma\s*chay)\b/;
  const monthText=value=>{const text=String(value||'');if(/^\d{4}-\d{2}-\d{2}/.test(text))return `${text.slice(8,10)}/${text.slice(5,7)}/${text.slice(0,4)}`;if(/^\d{4}-\d{2}$/.test(text))return `${text.slice(5,7)}/${text.slice(0,4)}`;return text||'—'};
  const goldText=chi=>`${String(Math.round(chi*100)/100).replace('.',',')} chỉ`;
  const REASONS=[['truoc_so','Trước khi bắt đầu ghi chép'],['ngoai_so','Vàng/tiền chưa ghi vào sổ thu chi (trước khi chốt số dư)'],['khac','Lý do khác']];
  const toNumber=text=>{const value=String(text??'').trim();return value===''?0:Number(value.replace(/[.\s]/g,'').replace(',','.'))};

  function create(ctx){
    const {api,money,esc,toast,$}=ctx;
    const st={picking:false,picked:new Set(),manualForm:null,data:null,mode:'list',filter:{q:'',group:'',status:''},open:null,match:null,matchTab:'sure',preview:null,file:null,event:{kind:'cuoi',title:'Đám cưới',date:''},hint:{people:[],selected:null,seq:0}};
    const host=()=>$('#giftBook');
    const icons=()=>window.lucide?.createIcons();
    const fail=error=>toast(error.message||String(error),true);
    const receivedText=row=>[row.receivedCash>0?money(row.receivedCash):'',row.receivedGold>0?goldText(row.receivedGold):''].filter(Boolean).join(' + ')||'—';
    // Mình đã đi: tiền + vàng (khoản ghi tay), khoản không nhớ số ghi riêng.
    const givenText=row=>{
      if(!row.givenCount)return '—';
      const known=[row.givenCash>0?money(row.givenCash):'',row.givenGold>0?goldText(row.givenGold):''].filter(Boolean).join(' + ');
      if(row.givenUnknown)return known?`${known} + ${row.givenUnknown} lần không nhớ số`:'Đã đi, không nhớ số';
      return `${known}${row.givenCount>1?` (${row.givenCount} lần)`:''}`;
    };
    const suggestText=row=>{
      const s=row.suggestion;if(!s)return '';
      const parts=[];
      if(s.to>0)parts.push(s.from===s.to?money(s.to):`${money(s.from)}–${money(s.to)}`);
      if(s.gold>0)parts.push(`${goldText(s.gold)}${s.goldValueToday?` ≈ ${money(s.goldValueToday)} giá hôm nay`:s.goldPriceMissing?' (chưa có giá vàng hôm nay)':''}`);
      return parts.join(' + ');
    };

    async function load(){
      const box=host();if(!box)return;
      if(!st.data)box.innerHTML='<div class="api-empty">Đang tải sổ hiếu hỉ...</div>';
      try{st.data=(await api('/gifts')).data;render()}
      catch(error){box.innerHTML=`<div class="api-empty api-error">${esc(error.message)}</div>`}
    }
    function render(){
      const box=host();if(!box||!st.data)return;
      box.innerHTML=st.mode==='import'?importHtml():st.mode==='match'?matchHtml():listHtml();icons();
    }

    // ----- Danh sách -----
    // Lọc theo ô tìm + nhóm (chưa lọc trạng thái): dùng để đếm số người trên từng nút trạng thái.
    function searched(){
      const query=plain(st.filter.q);
      return st.data.people.filter(row=>(!query||[row.name,...(row.aliases||[]),row.org,row.group].some(value=>plain(value).includes(query)))&&(!st.filter.group||row.group===st.filter.group));
    }
    function filtered(base=searched()){
      return base.filter(row=>!st.filter.status||row.status===st.filter.status)
        .sort((a,b)=>(a.status==='chua_dap_le'?0:1)-(b.status==='chua_dap_le'?0:1)||b.receivedValue-a.receivedValue||a.name.localeCompare(b.name,'vi'));
    }
    function listHtml(){
      const data=st.data,sum=data.summary,groups=[...new Set(data.people.map(row=>row.group).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'vi'));
      const events=data.events.length?`<span class="muted">Dịp của nhà mình:</span>${data.events.map(event=>`<span class="gift-event"><b>${esc(event.title)}</b> · ${esc(monthText(event.date))}<button type="button" class="chart-btn compact-btn" data-gift-event="${event.id}">Sửa</button></span>`).join('')}`:'<span class="muted">Chưa có danh sách khách của dịp nào: bấm “Nhập danh sách”.</span>';
      const editing=st.editEvent?data.events.find(event=>event.id===st.editEvent):null;
      const eventForm=editing?`<div class="gift-form"><label>Tiêu đề<input type="text" class="form-input" id="giftEventTitle" maxlength="120" value="${esc(editing.title)}"></label><label>Tháng/năm<input type="month" class="form-input" id="giftEventDate" value="${esc(String(editing.date||'').slice(0,7))}"></label><button type="button" class="btn-save compact-btn" data-gift-action="save-event">Lưu</button><button type="button" class="btn-cancel compact-btn" data-gift-action="cancel-event">Hủy</button></div>`:'';
      const metric=(label,value,small='')=>`<div class="report-metric"><span>${label}</span><strong>${value}</strong>${small?`<small>${small}</small>`:''}</div>`;
      const goldToday=data.gold?.priceToday?` · vàng ≈ ${money(Math.round(sum.receivedGold*data.gold.priceToday))} giá hôm nay`:'';
      const metrics=`<div class="report-metric-grid gift-metrics">${metric('Đã đi nhà mình',`${sum.givers} người`,`${money(sum.receivedCash)}${sum.receivedGold>0?` + ${goldText(sum.receivedGold)}`:''}${goldToday}`)}${metric('Chưa đáp lễ',`${sum.chuaDapLe} người`,'họ đã đi nhà mình, mình chưa đi lại')}${metric('Đã đáp lễ',`${sum.daDapLe+sum.minhDiTruoc} người`,sum.minhDiTruoc?`trong đó ${sum.minhDiTruoc} người mình đi trước`:'')}${metric('Mình đã đi',money(sum.givenTotal),[sum.manualCount?`theo sổ thu chi ${money(sum.givenLedger)} · ghi tay ${money(sum.givenManual)} (${sum.manualCount} khoản)`:'',sum.chiMinhDi?`${sum.chiMinhDi} người không có trong danh sách khách`:''].filter(Boolean).join(' · '))}</div>`;
      return `<div class="settings-card gift-head"><div class="gift-head-top"><div><h3>Sổ hiếu hỉ · ${esc(data.book.name)}</h3><p class="muted">Dùng chung cho ${esc(data.book.members.join(', '))}. Ghi ai đã đi tiền (mừng hoặc phúng) các dịp hiếu hỉ của nhà mình và mình đã đi lại họ bao nhiêu. Khoản họ đi nhà mình chỉ lưu ở sổ (không tạo giao dịch); khoản mình đi là các khoản chi Lễ nghĩa đã có trong sổ thu chi, được liên kết vào từng người. Khoản đã đi trước khi bắt đầu ghi chép, hoặc đi bằng vàng/tiền chưa ghi vào sổ, thì ghi tay ở từng người (không tạo giao dịch, không đổi số dư).</p></div></div>`
        +`<div class="gift-events">${events}</div>${eventForm}${metrics}${missingHtml()}`
        +`<div class="gift-toolbar"><input type="search" class="form-input compact" id="giftSearch" placeholder="Tìm tên (không cần dấu)..." value="${esc(st.filter.q)}" autocomplete="off">`
        +`<select class="form-select compact" id="giftGroup"><option value="">Mọi nhóm</option>${groups.map(group=>`<option value="${esc(group)}" ${group===st.filter.group?'selected':''}>${esc(group)}</option>`).join('')}</select></div>`
        +`<div class="gift-actions"><button type="button" class="btn-save compact-btn" data-gift-action="import"><i data-lucide="upload"></i> Nhập danh sách</button><button type="button" class="btn-cancel compact-btn" data-gift-action="match"><i data-lucide="link"></i> Ghép khoản đã đi</button><button type="button" class="btn-cancel compact-btn" data-gift-action="add"><i data-lucide="user-plus"></i> Thêm người</button></div>`
        +(st.adding?personForm(null):'')+`</div><div id="giftListBox">${listItemsHtml()}</div>`;
    }
    const missingHtml=()=>st.data.missingLinks.length?`<p class="settings-note warn">${st.data.missingLinks.length} khoản đã liên kết không còn trong Firefly (đã xóa?): ${st.data.missingLinks.slice(0,5).map(item=>esc(item.name)).join(', ')}. Mở người đó để bỏ liên kết.</p>`:'';
    // Phần danh sách vẽ riêng: gõ ô tìm chỉ vẽ lại phần này, không đụng ô đang gõ (bộ gõ tiếng Việt lặp chữ nếu ô nhập bị thay giữa chừng).
    function listItemsHtml(){
      if(st.picking)keepPickDraft();
      const data=st.data,base=searched(),rows=filtered(base);
      // Nút lọc trạng thái kèm số người (theo ô tìm + nhóm đang chọn); trạng thái không có ai thì ẩn, trừ khi đang chọn.
      const statusCount=key=>base.filter(row=>row.status===key).length;
      const chips=[['','Tất cả',base.length],...Object.entries(STATUS).map(([key,[label]])=>[key,label,statusCount(key)])].filter(([key,,count])=>!key||count||key===st.filter.status);
      const statusBar=`<div class="gift-status-row"><div class="goal-seg gift-tabs gift-status-filter" role="group" aria-label="Lọc theo trạng thái">${chips.map(([key,label,count])=>`<button type="button" class="goal-seg-btn ${st.filter.status===key?'active':''}" data-gift-status="${key}" aria-pressed="${st.filter.status===key}">${label} (${count})</button>`).join('')}</div>`
        +(st.picking?'':`<button type="button" class="chart-btn compact-btn" data-gift-action="pick" title="Đánh dấu nhiều người đã đi lại mà sổ thu chi không có khoản đó"><i data-lucide="list-checks"></i> Ghi đã đi cho nhiều người</button>`)+`</div>`;
      const list=rows.map(row=>{
        const [label,cls]=STATUS[row.status]||STATUS.chua_co,open=st.open===row.id;
        const mine=givenText(row);
        const bal=row.balance,balText=bal?(bal.level==='equal'?'ngang số họ đi':`${bal.level==='more'?'nhiều':'ít'} hơn ${money(Math.abs(bal.diff))}`):'';
        const pick=st.picking?`<label class="gift-pick" title="Chọn ${esc(row.name)}"><input type="checkbox" data-gift-pick="${row.id}" ${st.picked.has(row.id)?'checked':''} aria-label="Chọn ${esc(row.name)}"></label>`:'';
        return `<li class="gift-row${open?' open':''}${bal?` bal-${bal.level}`:''}${st.picking?' picking':''}">${st.picking?'<div class="gift-row-head">':''}${pick}<button type="button" class="gift-row-main" data-gift-open="${row.id}"><span class="gift-name"><b>${esc(row.name)}</b><small class="muted">${esc([row.group,row.org].filter(Boolean).join(' · '))}</small></span>`
          +`<span class="gift-cell"><small>Họ đi nhà mình</small>${esc(receivedText(row))}</span><span class="gift-cell gift-mine"><small>Mình đi lại</small>${esc(mine)}${row.manualCount?`<em class="gift-src">${row.manualCount===row.givenCount?'ghi tay, không có trong sổ thu chi':`có ${row.manualCount} khoản ghi tay`}</em>`:''}${balText?`<em class="gift-bal">${esc(balText)}</em>`:''}</span>`
          +`<span class="gift-status ${cls}">${label}${row.compare?`<small>${COMPARE[row.compare]}</small>`:''}</span>${row.suggestion?`<span class="gift-cell gift-suggest"><small>Gợi ý lần tới</small>${esc(suggestText(row))}</span>`:''}</button>${st.picking?'</div>':''}${open&&!st.picking?detailHtml(row):''}</li>`;
      }).join('');
      const legend=`<span class="gift-legend"><i class="bal-more"></i>mình đi nhiều hơn họ <i class="bal-equal"></i>ngang nhau (lệch ≤10%) <i class="bal-less"></i>mình đi ít hơn</span>`;
      return `${statusBar}${st.picking?pickIntro(rows):''}<p class="muted gift-count">${rows.length}/${data.people.length} người ${legend}</p><ul class="gift-list">${list||'<li class="api-empty">Không có ai khớp bộ lọc.</li>'}</ul>${st.picking?pickBar():''}`;
    }
    // ----- Ghi tay khoản mình đã đi (không có trong sổ thu chi) -----
    const reasonOptions=selected=>REASONS.map(([key,label])=>`<option value="${key}" ${key===selected?'selected':''}>${label}</option>`).join('');
    // Các ô chung của form một người và thanh ghi cho nhiều người.
    function manualFields(item={},{bulk=false}={}){
      const unknown=bulk?item.known!==true:item.known===false;
      return `<label>Lúc đi<input type="text" class="form-input compact" data-field="date" maxlength="10" placeholder="2019, 12/2019 hoặc để trống" value="${esc(item.dateText?monthText(item.dateText):'')}"></label>`
        +`<label>Vì sao sổ thu chi không có<select class="form-select compact" data-field="reason">${reasonOptions(item.reason||'truoc_so')}</select></label>`
        +`<label>Tiền (đồng)<input type="text" inputmode="numeric" class="form-input compact" data-field="cash" placeholder="vd. 500000" value="${item.known&&item.cash?item.cash:''}" ${unknown?'disabled':''}></label>`
        +`<label>Vàng (chỉ)<input type="text" inputmode="decimal" class="form-input compact" data-field="gold" placeholder="vd. 1 hoặc 0,5" value="${item.known&&item.gold?String(item.gold).replace('.',','):''}" ${unknown?'disabled':''}></label>`
        +`<label class="gift-check gift-wide"><input type="checkbox" data-field="unknown" ${unknown?'checked':''}> Không nhớ số tiền/vàng, chỉ đánh dấu là đã đi</label>`
        +`<label class="gift-wide">Ghi chú<input type="text" class="form-input compact" data-field="note" maxlength="200" placeholder="vd. đám cưới ở quê, đi chung với ba mẹ" value="${esc(item.note||'')}"></label>`;
    }
    function manualValues(form){
      const field=name=>form.querySelector(`[data-field="${name}"]`),unknown=field('unknown').checked;
      const cash=toNumber(field('cash').value),gold=toNumber(field('gold').value);
      if(!unknown&&(!Number.isFinite(cash)||!Number.isFinite(gold)))throw new Error('Số tiền hoặc số chỉ vàng không đọc được.');
      return {date:field('date').value.trim(),reason:field('reason').value,known:!unknown,cash:unknown?0:cash,gold:unknown?0:gold,note:field('note').value.trim()};
    }
    const manualHint='Chỉ ghi khoản KHÔNG có trong Ghi chép thu chi. Khoản đã có trong sổ thu chi thì dùng “Ghép khoản đã đi” để khỏi tính hai lần. Ghi tay không tạo giao dịch nên số dư không đổi.';
    function manualForm(row,item){
      return `<div class="gift-form gift-manual-form" data-manual-form data-id="${row.id}" data-manual="${item?.id||''}"><p class="muted gift-wide">${manualHint}</p>${manualFields(item||{})}`
        +`<div class="gift-form-actions"><button type="button" class="btn-save compact-btn" data-gift-action="save-manual">Lưu</button><button type="button" class="btn-cancel compact-btn" data-gift-action="cancel-manual">Hủy</button></div></div>`;
    }
    function manualAmount(item){
      if(!item.known)return 'không nhớ số';
      const gold=item.gold>0?`${goldText(item.gold)}${item.goldValueThen?` (≈ ${money(item.goldValueThen)} lúc đó)`:item.goldValueToday?` (≈ ${money(item.goldValueToday)} giá hôm nay)`:''}`:'';
      return [item.cash>0?money(item.cash):'',gold].filter(Boolean).join(' + ');
    }
    function manualLine(row,item){
      if(st.manualForm?.personId===row.id&&st.manualForm.id===item.id)return manualForm(row,item);
      return `<div class="gift-line gift-manual"><span>${esc(item.dateText?monthText(item.dateText):'Không nhớ lúc nào')} · <span class="gift-tag manual" title="Không có trong sổ thu chi, chỉ lưu ở sổ hiếu hỉ">Ghi tay</span> <small class="muted">${esc(item.reasonLabel)}${item.note?` · ${esc(item.note)}`:''}</small></span><b>${esc(manualAmount(item))}</b>`
        +`<button type="button" class="btn-cancel compact-btn" data-gift-action="edit-manual" data-id="${row.id}" data-manual="${item.id}">Sửa</button><button type="button" class="btn-cancel compact-btn" data-gift-action="delete-manual" data-id="${row.id}" data-manual="${item.id}">Xóa</button></div>`;
    }
    // Chọn nhiều người: ghi cùng một khoản (thường là “đã đi, không nhớ số”) cho tất cả.
    // Ô nhập của khoản chung nằm ở đầu danh sách; thanh dưới cùng (dính đáy màn hình) chỉ có số người đã chọn và nút ghi.
    function pickIntro(rows){
      return `<div class="gift-pick-panel"><p class="muted">Tick những người mình đã đi lại mà sổ thu chi không có khoản đó (đi trước khi bắt đầu ghi chép, hoặc bằng vàng/tiền chưa ghi), rồi bấm “Ghi đã đi” ở dưới cùng. Ai cũng được ghi cùng một khoản như dưới đây; cần số riêng thì sau đó mở từng người để sửa. Khoản đã có trong sổ thu chi thì dùng “Ghép khoản đã đi” để khỏi tính hai lần.</p>`
        +`<div class="gift-form" data-manual-form data-bulk>${manualFields(st.pickDraft||{},{bulk:true})}</div>`
        +`<p>${rows.length?`<button type="button" class="card-link" data-gift-action="pick-all">Chọn cả ${rows.length} người đang hiện</button> · `:''}<button type="button" class="card-link" data-gift-action="pick-none">Bỏ chọn hết</button></p></div>`;
    }
    const pickLabel=()=>`Ghi đã đi cho ${st.picked.size} người`;
    const amountText=values=>values.known?[values.cash>0?money(values.cash):'',values.gold>0?goldText(values.gold):''].filter(Boolean).join(' + '):'(không nhớ số)';
    function redrawList(){const list=$('#giftListBox');if(list){list.innerHTML=listItemsHtml();icons()}}
    function updatePickBar(){
      const count=$('#giftPickCount'),save=host()?.querySelector('[data-gift-action="save-picked"]');
      if(count)count.textContent=`${st.picked.size} người đang chọn`;if(save){save.textContent=pickLabel();save.disabled=!st.picked.size}
    }
    function pickBar(){
      return `<div class="gift-match-bar gift-pick-bar"><span class="muted" id="giftPickCount">${st.picked.size} người đang chọn</span><button type="button" class="btn-save" data-gift-action="save-picked" ${st.picked.size?'':'disabled'}>${pickLabel()}</button><button type="button" class="btn-cancel" data-gift-action="pick-cancel">Thôi</button></div>`;
    }
    // Vẽ lại danh sách (lọc, chọn tất cả...) thì giữ những gì đã gõ ở ô khoản chung.
    function keepPickDraft(){
      const form=host()?.querySelector('[data-manual-form][data-bulk]');if(!form)return;
      const field=name=>form.querySelector(`[data-field="${name}"]`);
      st.pickDraft={dateText:field('date').value,reason:field('reason').value,known:!field('unknown').checked,cash:field('cash').value,gold:field('gold').value,note:field('note').value};
    }
    // Người đã có trong sổ trùng/gần trùng tên đang gõ (bỏ dấu, tính cả tên gọi khác): hiện ngay dưới form để biết trùng với ai.
    // Trùng tên trong CÙNG nhóm thì không lưu được (server chặn): đánh dấu đỏ và chỉ cách phân biệt.
    function sameNames(name,group,exceptId){
      const text=plain(name);if(text.length<2)return [];
      return st.data.people.filter(row=>row.id!==exceptId).map(row=>{
        let score=0;
        for(const value of [row.name,...(row.aliases||[])].map(plain)){
          if(value===text)score=Math.max(score,3);
          else if(value.startsWith(`${text} `)||text.startsWith(`${value} `)||value.endsWith(` ${text}`)||text.endsWith(` ${value}`))score=Math.max(score,2);
          else if(text.length>=3&&value.includes(text))score=Math.max(score,1);
        }
        return {row,score,clash:plain(row.name)===text&&(row.group||'')===String(group||'').trim()};
      }).filter(item=>item.score).sort((a,b)=>b.clash-a.clash||b.score-a.score||a.row.name.localeCompare(b.row.name,'vi'));
    }
    function sameNamesHtml(name,group,exceptId){
      const found=sameNames(name,group,exceptId);if(!found.length)return '';
      const clash=found.find(item=>item.clash);
      const head=clash?`<p class="settings-note warn">Nhóm “${esc(clash.row.group||'(trống)')}” đã có <b>${esc(clash.row.name)}</b>. Nếu là người khác, thêm nơi quen hoặc ký hiệu vào tên (vd. “${esc(clash.row.name)} (công ty)”); nếu cùng người, bấm “Mở” để sửa người đó.</p>`
        :`<p class="muted">Đã có ${found.length} người tên giống trong sổ. Kiểm tra trước khi thêm để khỏi trùng:</p>`;
      return head+`<ul class="gift-same-list">${found.slice(0,6).map(({row,clash:same})=>{const [label,cls]=STATUS[row.status]||STATUS.chua_co;
        return `<li class="${same?'clash':''}"><span><b>${esc(row.name)}</b> <small class="muted">${esc([row.group,row.org].filter(Boolean).join(' · ')||'không nhóm')}${row.aliases?.length?` · gọi là ${esc(row.aliases.join(', '))}`:''}</small></span><span class="muted">Họ đi: ${esc(receivedText(row))}</span><span class="gift-status ${cls}">${label}</span><button type="button" class="chart-btn compact-btn" data-gift-goto="${row.id}">Mở</button></li>`}).join('')}</ul>${found.length>6?`<p class="muted">… và ${found.length-6} người nữa: gõ thêm để thu hẹp.</p>`:''}`;
    }
    function refreshSameNames(form){
      const box=form?.querySelector('[data-same-names]');if(!box)return;
      const value=name=>form.querySelector(`[data-field="${name}"]`)?.value||'',id=form.dataset.giftForm==='new'?null:Number(form.dataset.giftForm);
      box.innerHTML=sameNamesHtml(value('name'),value('group'),id);box.hidden=!box.innerHTML;
    }
    // Người lỡ tạo trùng: gộp vào người đúng (giữ tiền mừng, liên kết, tên gọi khác) hoặc xóa hẳn. Ô chọn có ô tìm (sổ có hàng trăm người).
    function mergeOptions(row,query,selected=''){
      const words=plain(query).split(' ').filter(Boolean),near=new Set(sameNames(row.name,'',row.id).map(item=>item.row.id));
      const hit=person=>personHit(person,words);
      const list=st.data.people.filter(person=>person.id!==row.id&&hit(person)).sort((a,b)=>near.has(b.id)-near.has(a.id)||a.name.localeCompare(b.name,'vi'));
      if(words.length&&!list.length)return `<option value="">Không ai khớp “${esc(query)}”</option>`;
      return `<option value="">${words.length?`— ${list.length} người khớp —`:'— chọn người đúng —'}</option>`+list.map(person=>`<option value="${person.id}" ${String(person.id)===String(selected)?'selected':''}>${esc(personLabel(person))}</option>`).join('');
    }
    const personActions=row=>`<div class="gift-person-actions" data-merge-for="${row.id}"><span class="muted">Lỡ tạo trùng người?</span><input type="search" class="form-input compact" data-merge-search placeholder="Gõ tên người đúng..." autocomplete="off" aria-label="Tìm người để gộp vào"><select class="form-select compact" data-merge-target>${mergeOptions(row,'')}</select><button type="button" class="btn-cancel compact-btn" data-gift-action="merge-person" data-id="${row.id}">Gộp vào người này</button><button type="button" class="btn-cancel compact-btn danger" data-gift-action="delete-person" data-id="${row.id}">Xóa khỏi sổ</button></div>`;
    function personForm(row){
      const id=row?row.id:'new';
      return `<div class="gift-form" data-gift-form="${id}"><label>Tên<input type="text" class="form-input" data-field="name" maxlength="120" value="${esc(row?.name||'')}"></label><label>Nhóm<input type="text" class="form-input" data-field="group" maxlength="80" value="${esc(row?.group||'')}" placeholder="vd. Bạn ĐH"></label>`
        +`<label>Nơi quen<input type="text" class="form-input" data-field="org" maxlength="80" value="${esc(row?.org||'')}"></label><label>Tên gọi khác <small class="muted">(cách nhau dấu ;)</small><input type="text" class="form-input" data-field="aliases" value="${esc((row?.aliases||[]).join('; '))}"></label>`
        +`<label class="gift-wide">Ghi chú<input type="text" class="form-input" data-field="note" maxlength="300" value="${esc(row?.note||'')}"></label>`
        +`<div class="gift-wide gift-same-names" data-same-names aria-live="polite" ${row?'':'hidden'}>${row?sameNamesHtml(row.name,row.group,row.id):''}</div>`
        +`<div class="gift-form-actions"><button type="button" class="btn-save compact-btn" data-gift-action="save-person" data-id="${id}">Lưu</button><button type="button" class="btn-cancel compact-btn" data-gift-action="cancel-person">Hủy</button></div></div>`;
    }
    function detailHtml(row){
      const events=st.data.events,received=events.map(event=>{
        const got=row.received.find(item=>item.eventId===event.id);
        const value=got?[got.cash>0?money(got.cash):'',got.gold>0?`${goldText(got.gold)}${got.goldValueThen?` (≈ ${money(got.goldValueThen)} lúc đó`:''}${got.goldValueToday?`${got.goldValueThen?', ':' (≈ '}${money(got.goldValueToday)} hôm nay)`:got.goldValueThen?')':''}`:''].filter(Boolean).join(' + '):'chưa ghi';
        return `<div class="gift-line"><span><b>${esc(event.title)}</b> · ${esc(monthText(event.date))}: ${esc(value)}${got?.attendees?` · đi ${got.attendees} người`:''}</span>`
          +`<span class="gift-inline" data-gift-received="${event.id}"><input type="text" inputmode="numeric" class="form-input compact" data-field="cash" placeholder="tiền (đồng)" value="${got?.cash||''}"><input type="text" inputmode="decimal" class="form-input compact" data-field="gold" placeholder="vàng (chỉ)" value="${got?.gold||''}"><input type="text" inputmode="numeric" class="form-input compact" data-field="attendees" placeholder="số người" value="${got?.attendees??''}"><button type="button" class="btn-cancel compact-btn" data-gift-action="save-received" data-id="${row.id}" data-event="${event.id}">Lưu</button></span></div>`;
      }).join('')||'<p class="muted">Chưa có dịp nào của nhà mình (nhập danh sách để tạo).</p>';
      const given=row.given.filter(item=>!item.manual).map(item=>item.missing?`<div class="gift-line warn"><span>Khoản #${esc(item.journalId)} không còn trong sổ thu chi</span><button type="button" class="btn-cancel compact-btn" data-gift-action="unlink" data-id="${row.id}" data-profile="${esc(item.profileId)}" data-journal="${esc(item.journalId)}">Bỏ liên kết</button></div>`
        :`<div class="gift-line"><span>${esc(monthText(item.date))} · <span class="gift-tag ledger" title="Khoản chi có trong sổ thu chi">Sổ thu chi</span> <button type="button" class="card-link gift-txn-link" data-gift-txn="${esc(item.transactionId)}" data-profile="${esc(item.profileId)}" data-profile-name="${esc(item.profileName)}" title="Mở trong Ghi chép thu chi">${esc(item.description)} <i data-lucide="external-link"></i></button> <small class="muted">${esc(item.profileName)}${item.sharedWith?.length?` · chung với ${esc(item.sharedWith.join(', '))}, tính 1/${item.sharedWith.length+1} của ${money(item.fullAmount)}`:''}${item.kind!=='mung'?` · ${KIND_LABEL[item.kind]}`:''}</small></span><b>${money(item.amount)}</b><button type="button" class="btn-cancel compact-btn" data-gift-action="unlink" data-id="${row.id}" data-profile="${esc(item.profileId)}" data-journal="${esc(item.journalId)}">Bỏ liên kết</button></div>`).join('')
        ||'';
      const givenAll=row.given.map(item=>item.manual?manualLine(row,item):'').join('');
      const addManual=st.manualForm?.personId===row.id&&!st.manualForm.id?manualForm(row,null)
        :`<button type="button" class="chart-btn compact-btn gift-add-manual" data-gift-action="add-manual" data-id="${row.id}"><i data-lucide="plus"></i> Ghi khoản đã đi không có trong sổ thu chi</button>`;
      const givenBlock=(given||givenAll)?`${given}${givenAll}`:'<p class="muted">Chưa có khoản nào. Khoản có trong sổ thu chi: dùng “Ghép khoản đã đi” (hoặc tick “Liên kết” khi ghi khoản đi đám mới). Khoản không có trong sổ thu chi: ghi tay bên dưới.</p>';

      const s=row.suggestion;
      const suggest=s?`<p class="gift-suggest-note">Gợi ý lần tới (chỉ để tham khảo): <b>${esc(suggestText(row))}</b>${s.to>s.from&&s.factor>1?` · số họ đi ${monthText(s.since)} tính trượt giá ×${String(s.factor).replace('.',',')} theo mốc lạm phát ở Cài đặt`:''}${s.companions?` · họ đi kèm ${s.companions} người, tự cân nhắc thêm`:''}.</p>`:'';
      return `<div class="gift-detail"><h4>Họ đi nhà mình</h4>${received}<h4>Mình đã đi lại</h4>${givenBlock}${addManual}${suggest}<details class="gift-edit"${st.editPerson===row.id?' open':''}><summary>Sửa tên, nhóm, tên gọi khác</summary>${personForm(row)}</details>${personActions(row)}</div>`;
    }

    // ----- Nhập danh sách theo mẫu -----
    function importHtml(){
      const data=st.data,p=st.preview;
      const columns=data.template.map(item=>`<li><b>${esc(item.label)}</b>: ${esc(item.hint)}</li>`).join('');
      let preview='';
      if(p){
        const sheets=p.sheets.map(sheet=>sheet.skipped?`<li class="warn">${esc(sheet.name)}: bỏ qua · ${esc(sheet.reason)}</li>`:`<li><b>${esc(sheet.name)}</b>: ${sheet.rows} người · ${money(sheet.cash)}${sheet.gold>0?` + ${goldText(sheet.gold)}`:''}${sheet.missing.length?` <small class="muted">(không có cột ${esc(sheet.missing.join(', '))})</small>`:''}</li>`).join('');
        const rows=p.people.slice(0,40).map(person=>`<tr><td>${esc(person.group)}</td><td>${esc(person.name)}${person.org?` <small class="muted">${esc(person.org)}</small>`:''}</td><td class="num-col">${person.cash?money(person.cash):''}</td><td class="num-col">${person.gold?goldText(person.gold):''}</td><td class="num-col">${person.attendees??''}</td></tr>`).join('');
        preview=`<div class="settings-card"><h3>Xem trước: ${p.totals.people} người (${p.newPeople} mới, ${p.updatedPeople} cập nhật) · ${money(p.totals.cash)}${p.totals.gold>0?` + ${goldText(p.totals.gold)}`:''}</h3><ul class="gift-sheets">${sheets}</ul>`
          +(p.duplicates.length?`<p class="settings-note">Trùng tên ở nhiều nhóm (vẫn là người khác nhau, khi ghép giao dịch sẽ hỏi chọn): ${p.duplicates.slice(0,12).map(item=>`${esc(item.name)} (${esc(item.groups.join(', '))})`).join('; ')}.</p>`:'')
          +(p.warnings.length?`<div class="settings-note warn"><b>${p.warnings.length} cảnh báo:</b><ul>${p.warnings.slice(0,30).map(text=>`<li>${esc(text)}</li>`).join('')}</ul></div>`:'<p class="settings-note pos">Không có cảnh báo.</p>')
          +`<div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Nhóm</th><th>Tên</th><th class="num-col">Tiền</th><th class="num-col">Vàng</th><th class="num-col">Số người</th></tr></thead><tbody>${rows}</tbody></table></div>${p.people.length>40?`<p class="muted">… và ${p.people.length-40} người nữa.</p>`:''}`
          +`<div class="gift-form-actions"><button type="button" class="btn-save" data-gift-action="commit-import">Ghi ${p.totals.people} người vào sổ</button><button type="button" class="btn-cancel" data-gift-action="reset-import">Chọn tệp khác</button></div></div>`;
      }
      return `<div class="settings-card"><div class="gift-head-top"><h3>Nhập danh sách khách một dịp của nhà mình</h3><button type="button" class="btn-cancel compact-btn" data-gift-action="back">← Về sổ</button></div>`
        +`<ol class="gift-steps"><li><b>Chuyển bảng của bạn sang mẫu chuẩn.</b> <a href="/api/gifts/template" download class="card-link">Tải tệp mẫu (CSV)</a>. Các cột:<ul>${columns}</ul>`
        +`Có thể nhờ AI chuyển: dán bảng của bạn kèm câu sau rồi lưu kết quả thành .csv hoặc .xlsx.<textarea class="form-input gift-prompt" id="giftPrompt" readonly rows="4">${esc(data.aiPrompt)}</textarea><button type="button" class="btn-cancel compact-btn" data-gift-action="copy-prompt">Chép câu hướng dẫn</button></li>`
        +`<li><b>Dịp của nhà mình</b> <small class="muted">(nhập dịp nào thì danh sách là khách của dịp đó; nhập tiếp dịp khác vào cùng sổ được)</small><div class="gift-form"><label>Loại dịp<select class="form-select" id="giftImportKind">${EVENT_KINDS.map(([key,label])=>`<option value="${key}" ${key===st.event.kind?'selected':''}>${label}</option>`).join('')}</select></label><label>Tiêu đề<input type="text" class="form-input" id="giftImportTitle" maxlength="120" value="${esc(st.event.title)}" placeholder="vd. Đám cưới Nam – Hà, Thôi nôi bé Bin"></label><label>Tháng/năm <small class="muted">(mốc tính trượt giá)</small><input type="month" class="form-input" id="giftImportDate" value="${esc(st.event.date)}"></label></div></li>`
        +`<li><b>Chọn tệp</b> (.xlsx hoặc .csv, tối đa 2 MB) <input type="file" id="giftFile" accept=".xlsx,.csv,text/csv"> <button type="button" class="btn-save compact-btn" data-gift-action="preview">Xem trước</button><p class="muted">Xem trước chưa ghi gì. Nhập lại cùng tệp thì cập nhật, không sinh người trùng.</p></li></ol></div>${preview}`;
    }
    const fileBase64=file=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]||'');reader.onerror=()=>reject(new Error('Không đọc được tệp.'));reader.readAsDataURL(file)});
    async function runImport(mode){
      const file=st.file||$('#giftFile')?.files?.[0];if(!file)throw new Error('Chọn tệp danh sách trước.');
      st.file=file;st.event={kind:$('#giftImportKind')?.value||st.event.kind,title:$('#giftImportTitle')?.value||st.event.title,date:$('#giftImportDate')?.value||st.event.date};
      const body={fileName:file.name,data:await fileBase64(file),mode,event:{kind:st.event.kind,title:st.event.title,date:st.event.date}};
      return (await api('/gifts/import',{method:'POST',body:JSON.stringify(body)})).data;
    }

    // ----- Ghép khoản mình đã đi -----
    // Tìm người: mỗi từ gõ (bỏ dấu) phải là phần đầu của một từ trong tên / tên gọi khác / nhóm / nơi quen ("ho hang d" → Dũng nhóm Họ hàng).
    const personHit=(person,words)=>{if(!words.length)return true;const tokens=plain([person.name,...(person.aliases||[]),person.group,person.org].filter(Boolean).join(' ')).split(' ');return words.every(word=>tokens.some(token=>token.startsWith(word)))};
    const personLabel=person=>`${person.name}${person.group||person.org?` (${[person.group,person.org].filter(Boolean).join(' · ')})`:''}`;
    // Danh sách người trong ô chọn của một dòng ghép. query: chữ gõ ở ô tìm (bỏ dấu, mọi từ phải có trong tên / tên gọi khác / nhóm / nơi quen).
    function matchOptions(row,query,selected){
      const people=st.match.people,byId=new Map(people.map(person=>[person.id,person]));
      const words=plain(query).split(' ').filter(Boolean);
      const hit=person=>personHit(person,words);
      const suggested=[...new Set(row.parts.flatMap(part=>part.people))].filter(id=>byId.has(id)&&hit(byId.get(id)));
      const others=people.filter(person=>!suggested.includes(person.id)&&hit(person)).sort((a,b)=>a.name.localeCompare(b.name,'vi'));
      const option=person=>`<option value="${person.id}" ${String(person.id)===String(selected)?'selected':''}>${esc(personLabel(person))}</option>`;
      if(words.length&&!suggested.length&&!others.length)return `<option value="">Không ai khớp “${esc(query)}”</option>`;
      return `<option value="">${words.length?`— ${suggested.length+others.length} người khớp —`:'— chọn người —'}</option>${suggested.length?`<optgroup label="Khớp tên">${suggested.map(id=>option(byId.get(id))).join('')}</optgroup>`:''}${others.length?`<optgroup label="${words.length?'Kết quả tìm':'Tất cả'}">${others.map(option).join('')}</optgroup>`:''}`;
    }
    function matchHtml(){
      const m=st.match;if(!m)return '<div class="api-empty">Đang tìm các khoản chi đi đám (cưới, tang, thôi nôi...) chưa liên kết...</div>';
      const people=m.people,byId=new Map(people.map(person=>[person.id,person])),label=person=>`${person.name}${person.group||person.org?` (${[person.group,person.org].filter(Boolean).join(' · ')})`:''}`;
      const tabs=[['sure','Chắc chắn'],['ambiguous','Nhiều khả năng'],['none','Không khớp']];
      const rows=m.rows.filter(row=>row.class===st.matchTab);
      const options=row=>matchOptions(row,'',row.personIds[0]||'');
      const list=rows.map(row=>{
        const index=m.rows.indexOf(row),part=row.parts.find(item=>!item.people.length)?.name||row.parts[0]?.name||'';
        return `<li class="gift-match" data-match="${index}"><label class="gift-match-check"><input type="checkbox" data-match-check ${row.class==='sure'?'checked':''}></label><div class="gift-match-main"><div><b>${esc(row.description)}</b> <small class="muted">${esc(monthText(row.date))} · ${esc(row.profileName)}${row.subcategory?` · ${esc(row.category)} › ${esc(row.subcategory)}`:''}</small></div>`
          +`<div class="gift-match-controls"><b>${money(row.amount)}</b><input type="search" class="form-input compact gift-match-search" data-match-search placeholder="Gõ tên để tìm người..." autocomplete="off" aria-label="Tìm người trong sổ"><select class="form-select compact" data-match-person>${options(row)}</select><select class="form-select compact" data-match-kind><option value="mung" ${row.suggestedKind==='mung'?'selected':''}>Tiền đi (mừng/phúng)</option><option value="chi_phi_di" ${row.suggestedKind==='chi_phi_di'?'selected':''}>Chi phí đi lại (không tính)</option></select>`
          +`${part?`<label class="gift-alias"><input type="checkbox" data-match-alias value="${esc(part)}"> nhớ “${esc(part)}” là tên gọi khác</label>`:''}</div></div></li>`;
      }).join('');
      return `<div class="settings-card"><div class="gift-head-top"><h3>Ghép khoản mình đã đi</h3><button type="button" class="btn-cancel compact-btn" data-gift-action="back">← Về sổ</button></div>`
        +`<p class="muted">Các khoản chi Lễ nghĩa › Weddings / Thăm hỏi, hoặc diễn giải nhắc một dịp (cưới, hỏi, thôi nôi, đầy tháng, tân gia, mừng thọ, tang, viếng, giỗ...), chưa liên kết. App chỉ gợi ý người theo tên trong diễn giải; bạn chọn và bấm liên kết. Khoản đi xe, thuê đồ, trang điểm... chọn “Chi phí đi lại” để không tính vào số đã đi. Khoản không phải đi tiền cho ai (vd. chi phí tổ chức dịp của nhà mình) thì đánh dấu rồi bấm “Bỏ qua” để không hiện lại.${m.ignored?` Đã bỏ qua ${m.ignored} khoản · <button type="button" class="card-link" data-gift-action="restore-ignored">hiện lại</button>.`:''}</p>`
        +`<div class="goal-seg gift-tabs">${tabs.map(([key,text])=>`<button type="button" class="goal-seg-btn ${st.matchTab===key?'active':''}" data-match-tab="${key}">${text} (${m.counts[key]})</button>`).join('')}</div>`
        +`<ul class="gift-match-list">${list||'<li class="api-empty">Không có khoản nào ở mục này.</li>'}</ul>${rows.length?`<div class="gift-match-bar"><span class="muted" id="giftMatchCount">${rows.filter(row=>row.class==='sure').length} dòng đang chọn</span><button type="button" class="btn-save" data-gift-action="link-selected">Liên kết các dòng đã chọn</button><button type="button" class="btn-cancel" data-gift-action="ignore-selected">Bỏ qua các dòng đã chọn</button></div>`:''}</div>`;
    }
    async function loadMatch(){st.match=null;render();st.match=(await api('/gifts/match-candidates')).data;if(!st.match.counts[st.matchTab])st.matchTab=['sure','ambiguous','none'].find(key=>st.match.counts[key])||'sure';render()}

    // ----- Sự kiện -----
    function bind(){
      const box=host();if(!box||box.dataset.bound)return;box.dataset.bound='1';
      box.addEventListener('input',event=>{
        if(event.target.id==='giftSearch'){st.filter.q=event.target.value;const list=$('#giftListBox');if(list){list.innerHTML=listItemsHtml();icons()}}
        // Ô tìm người ở dòng ghép: chỉ thay danh sách trong ô chọn bên cạnh (không đụng ô đang gõ); còn đúng 1 người khớp thì chọn luôn.
        else if(event.target.matches('[data-match-search]')){
          const line=event.target.closest('[data-match]'),select=line?.querySelector('[data-match-person]'),row=st.match?.rows[Number(line?.dataset.match)];if(!select||!row)return;
          const before=select.value;select.innerHTML=matchOptions(row,event.target.value,before);
          const values=[...select.options].map(option=>option.value).filter(Boolean);
          if(values.length===1&&plain(event.target.value))select.value=values[0];else if(!values.includes(before))select.value='';
          // Ô chọn bị xóa vì không còn khớp: bỏ đánh dấu dòng để khỏi liên kết nhầm.
          if(select.value!==before){if(!select.value){const check=line.querySelector('[data-match-check]');if(check)check.checked=false}select.dispatchEvent(new Event('change',{bubbles:true}))}
        }
        else if(event.target.matches('[data-merge-search]')){
          const bar=event.target.closest('[data-merge-for]'),select=bar?.querySelector('[data-merge-target]'),row=st.data.people.find(person=>person.id===Number(bar?.dataset.mergeFor));if(!select||!row)return;
          select.innerHTML=mergeOptions(row,event.target.value,select.value);const values=[...select.options].map(option=>option.value).filter(Boolean);
          if(values.length===1&&plain(event.target.value))select.value=values[0];else if(!values.includes(select.value))select.value='';
        }
        // Chỉ vẽ lại ô gợi ý, không đụng ô đang gõ (bộ gõ tiếng Việt).
        else if(event.target.matches('[data-gift-form] [data-field="name"],[data-gift-form] [data-field="group"]'))refreshSameNames(event.target.closest('[data-gift-form]'));
      });
      box.addEventListener('change',event=>{
        if(event.target.id==='giftGroup'){st.filter.group=event.target.value;const list=$('#giftListBox');if(list){list.innerHTML=listItemsHtml();icons()}}
        else if(event.target.id==='giftFile'){st.file=event.target.files?.[0]||null;st.preview=null}
        else if(event.target.matches('[data-match-person]')){const check=event.target.closest('[data-match]')?.querySelector('[data-match-check]');if(check&&event.target.value)check.checked=true}
        else if(event.target.matches('[data-manual-form] [data-field="unknown"]')){const form=event.target.closest('[data-manual-form]');for(const name of ['cash','gold']){const input=form.querySelector(`[data-field="${name}"]`);if(input)input.disabled=event.target.checked}}
        else if(event.target.matches('[data-gift-pick]')){const id=Number(event.target.dataset.giftPick);if(event.target.checked)st.picked.add(id);else st.picked.delete(id);updatePickBar()}
        if(event.target.matches('[data-match-person],[data-match-check]')){const count=$('#giftMatchCount');if(count)count.textContent=`${host().querySelectorAll('[data-match-check]:checked').length} dòng đang chọn`}
      });
      box.addEventListener('click',async event=>{
        const tab=event.target.closest('[data-match-tab]');if(tab){st.matchTab=tab.dataset.matchTab;render();return}
        const txnLink=event.target.closest('[data-gift-txn]');if(txnLink&&ctx.openTransaction){ctx.openTransaction({transactionId:txnLink.dataset.giftTxn,profileId:txnLink.dataset.profile,profileName:txnLink.dataset.profileName});return}
        const goto=event.target.closest('[data-gift-goto]');if(goto){const id=Number(goto.dataset.giftGoto);st.adding=false;st.editPerson=null;st.open=id;st.filter={q:'',group:'',status:''};render();document.querySelector(`[data-gift-open="${id}"]`)?.scrollIntoView({block:'center'});return}
        const statusChip=event.target.closest('[data-gift-status]');if(statusChip){st.filter.status=statusChip.dataset.giftStatus;const list=$('#giftListBox');if(list){list.innerHTML=listItemsHtml();icons()}return}
        // Đang chọn nhiều người: bấm vào dòng là tick/bỏ tick, không mở chi tiết.
        if(st.picking){const head=event.target.closest('[data-gift-open]');if(head){const check=head.parentElement.querySelector('[data-gift-pick]');if(check){check.checked=!check.checked;check.dispatchEvent(new Event('change',{bubbles:true}))}return}}
        const open=event.target.closest('[data-gift-open]');if(open){const id=Number(open.dataset.giftOpen);st.open=st.open===id?null:id;st.editPerson=null;st.manualForm=null;render();return}
        const editEvent=event.target.closest('[data-gift-event]');if(editEvent){st.editEvent=Number(editEvent.dataset.giftEvent);render();return}
        const button=event.target.closest('[data-gift-action]');if(!button)return;
        const action=button.dataset.giftAction;button.disabled=true;
        try{
          if(action==='import'){st.mode='import';st.preview=null;st.file=null;render()}
          else if(action==='match'){st.mode='match';await loadMatch()}
          else if(action==='back'){st.mode='list';st.preview=null;st.file=null;await load()}
          else if(action==='add'){st.adding=true;render()}
          else if(action==='cancel-person'){st.adding=false;st.editPerson=null;render()}
          else if(action==='cancel-event'){st.editEvent=null;render()}
          else if(action==='save-event'){await api(`/gifts/events/${st.editEvent}`,{method:'PUT',body:JSON.stringify({title:$('#giftEventTitle').value,date:$('#giftEventDate').value})});st.editEvent=null;toast('Đã lưu dịp.');await load()}
          else if(action==='copy-prompt'){const text=$('#giftPrompt').value;try{await navigator.clipboard.writeText(text);toast('Đã chép câu hướng dẫn.')}catch{$('#giftPrompt').select();toast('Hãy chép đoạn đã chọn.')}}
          else if(action==='preview'){st.preview=await runImport('preview');render()}
          else if(action==='reset-import'){st.preview=null;st.file=null;render()}
          else if(action==='commit-import'){const result=await runImport('commit');toast(`Đã ghi ${result.saved} người (${result.newPeople} mới) vào sổ.`);st.mode='list';st.preview=null;st.file=null;await load()}
          else if(action==='save-person'){
            const form=button.closest('[data-gift-form]'),field=name=>form.querySelector(`[data-field="${name}"]`).value,id=button.dataset.id;
            // Trùng tên trong cùng nhóm: chỉ ra người đó ngay trong form thay vì chỉ báo lỗi.
            if(sameNames(field('name'),field('group'),id==='new'?null:Number(id)).some(item=>item.clash)){refreshSameNames(form);form.querySelector('[data-same-names]')?.scrollIntoView({block:'nearest'});toast('Nhóm này đã có người cùng tên: xem người đó ngay dưới form.',true);return}
            const body=JSON.stringify({name:field('name'),group:field('group'),org:field('org'),aliases:field('aliases'),note:field('note')});
            if(id==='new'){await api('/gifts/people',{method:'POST',body});st.adding=false}else await api(`/gifts/people/${id}`,{method:'PUT',body});
            toast('Đã lưu.');await load();
          }
          else if(action==='merge-person'){
            const from=st.data.people.find(person=>person.id===Number(button.dataset.id)),into=st.data.people.find(person=>person.id===Number(button.closest('[data-merge-for]')?.querySelector('[data-merge-target]')?.value));
            if(!from)return;if(!into){toast('Chọn (hoặc gõ tìm) người đúng để gộp vào.',true);return}
            const what=[from.received.length?`${from.received.length} khoản họ mừng`:'',from.givenCount?`${from.givenCount} khoản mình đã đi`:''].filter(Boolean).join(', ');
            if(!confirm(`Gộp “${personLabel(from)}” vào “${personLabel(into)}”?\n\n${what?`Chuyển ${what} sang ${into.name}; `:''}tên “${from.name}” thành tên gọi khác của ${into.name}; rồi xóa “${from.name}” khỏi sổ.`))return;
            await api(`/gifts/people/${from.id}/merge`,{method:'POST',body:JSON.stringify({into:into.id})});
            st.open=into.id;st.editPerson=null;toast(`Đã gộp vào ${into.name}.`);await load();
          }
          else if(action==='delete-person'){
            const row=st.data.people.find(person=>person.id===Number(button.dataset.id)),what=row?[row.received.length?`${row.received.length} khoản họ mừng`:'',row.givenCount?`${row.givenCount} khoản mình đã đi`:''].filter(Boolean).join(', '):'';
            if(!confirm(`Xóa “${row?row.name:'người này'}” khỏi sổ?${what?`\n\nNgười này đang có ${what}: xóa là mất (giao dịch trong sổ thu chi giữ nguyên). Nếu đây là người trùng, dùng “Gộp vào người này” để giữ lại.`:''}`))return;await api(`/gifts/people/${button.dataset.id}`,{method:'DELETE'});st.open=null;toast('Đã xóa khỏi sổ.');await load()}
          else if(action==='save-received'){
            const line=button.closest('[data-gift-received]'),value=name=>line.querySelector(`[data-field="${name}"]`).value.trim();
            const number=text=>text===''?0:Number(text.replace(/[.\s]/g,'').replace(',','.'));
            await api(`/gifts/people/${button.dataset.id}`,{method:'PUT',body:JSON.stringify({received:{eventId:Number(button.dataset.event),cash:number(value('cash')),gold:Number(value('gold').replace(',','.'))||0,attendees:value('attendees')}})});
            toast('Đã lưu khoản họ mừng.');await load();
          }
          else if(action==='pick'){st.picking=true;st.picked=new Set();st.pickDraft=null;st.open=null;st.manualForm=null;if(!st.filter.status&&st.data.people.some(row=>row.status==='chua_dap_le'))st.filter.status='chua_dap_le';redrawList()}
          else if(action==='pick-all'){for(const row of filtered())st.picked.add(row.id);redrawList()}
          else if(action==='pick-none'){st.picked.clear();redrawList()}
          else if(action==='pick-cancel'){st.picking=false;st.picked=new Set();st.pickDraft=null;redrawList()}
          else if(action==='save-picked'){
            const values=manualValues(host().querySelector('[data-manual-form][data-bulk]')),ids=[...st.picked];if(!ids.length)throw new Error('Chưa chọn người nào.');
            const names=ids.map(id=>st.data.people.find(row=>row.id===id)?.name).filter(Boolean);
            if(!confirm(`Ghi “mình đã đi ${amountText(values)}”${values.date?` (${values.date})`:''} cho ${ids.length} người?\n\n${names.slice(0,15).join(', ')}${names.length>15?`… và ${names.length-15} người nữa`:''}\n\nChỉ lưu trong sổ hiếu hỉ, không tạo giao dịch. Sửa hoặc xóa từng người được.`))return;
            await api('/gifts/given',{method:'POST',body:JSON.stringify({...values,personIds:ids})});
            toast(`Đã ghi cho ${ids.length} người.`);st.picking=false;st.picked=new Set();st.pickDraft=null;await load();
          }
          else if(action==='add-manual'){st.manualForm={personId:Number(button.dataset.id),id:null};render()}
          else if(action==='edit-manual'){st.manualForm={personId:Number(button.dataset.id),id:Number(button.dataset.manual)};render()}
          else if(action==='cancel-manual'){st.manualForm=null;render()}
          else if(action==='save-manual'){
            const form=button.closest('[data-manual-form]'),values=manualValues(form),id=form.dataset.manual;
            await api(`/gifts/people/${form.dataset.id}/given${id?`/${id}`:''}`,{method:id?'PUT':'POST',body:JSON.stringify(values)});
            st.manualForm=null;toast('Đã lưu khoản đã đi.');await load();
          }
          else if(action==='delete-manual'){if(!confirm('Xóa khoản ghi tay này?'))return;await api(`/gifts/people/${button.dataset.id}/given/${button.dataset.manual}`,{method:'DELETE'});toast('Đã xóa khoản ghi tay.');await load()}
          else if(action==='unlink'){await api(`/gifts/links?personId=${button.dataset.id}&profileId=${encodeURIComponent(button.dataset.profile)}&journalId=${encodeURIComponent(button.dataset.journal)}`,{method:'DELETE'});toast('Đã bỏ liên kết.');await load()}
          else if(action==='ignore-selected'){
            const items=[...host().querySelectorAll('[data-match]')].filter(line=>line.querySelector('[data-match-check]')?.checked).map(line=>st.match.rows[Number(line.dataset.match)]).map(row=>({profileId:row.profileId,journalId:row.journalId}));
            if(!items.length)throw new Error('Chưa chọn dòng nào.');
            await api('/gifts/ignore',{method:'POST',body:JSON.stringify({items})});toast(`Đã bỏ qua ${items.length} khoản.`);await loadMatch();
          }
          else if(action==='restore-ignored'){await api('/gifts/ignore',{method:'POST',body:JSON.stringify({restore:true})});await loadMatch()}
          else if(action==='link-selected'){
            const items=[];
            for(const line of host().querySelectorAll('[data-match]')){
              if(!line.querySelector('[data-match-check]')?.checked)continue;
              const row=st.match.rows[Number(line.dataset.match)],personId=Number(line.querySelector('[data-match-person]').value);
              if(!personId)throw new Error(`Chưa chọn người cho “${row.description}”.`);
              const aliasBox=line.querySelector('[data-match-alias]');
              items.push({personId,profileId:row.profileId,journalId:row.journalId,kind:line.querySelector('[data-match-kind]').value,...(aliasBox?.checked&&aliasBox.value?{alias:aliasBox.value}:{})});
            }
            if(!items.length)throw new Error('Chưa chọn dòng nào.');
            await api('/gifts/links',{method:'POST',body:JSON.stringify({items})});toast(`Đã liên kết ${items.length} khoản.`);await loadMatch();
          }
        }catch(error){fail(error)}finally{button.disabled=false}
      });
    }

    // ----- Thẻ gợi ý trong form ghi chép -----
    // Gọi khi diễn giải đổi (cùng nhịp với gợi ý hạng mục). Trả về id người được tick để gửi kèm khi lưu khoản chi mới.
    async function txnHint(description,{type,editing}={}){
      const box=$('#txnGiftHint');if(!box)return;
      const seq=++st.hint.seq;
      if(type!=='expense'||editing||!OCCASION.test(plain(description))){st.hint={people:[],selected:null,seq};box.hidden=true;box.innerHTML='';return}
      let data=null;try{data=(await api(`/gifts/lookup?description=${encodeURIComponent(description)}`)).data}catch{data=null}
      if(seq!==st.hint.seq)return;
      const people=data?.people||[];st.hint.people=people;st.hint.selected=people.length===1?people[0].id:null;
      const picker=$('#txnGiftPerson');
      if(picker&&st.hint.selected){picker.value=String(st.hint.selected);picker.dispatchEvent(new Event('change'))}
      if(!people.length){box.hidden=true;box.innerHTML='';return}
      box.hidden=false;
      box.innerHTML=`<div class="gift-hint-title"><i data-lucide="gift"></i> Sổ hiếu hỉ</div>`+people.slice(0,4).map(row=>{
        const got=row.received.at(-1),when=got?.event?` (${got.event.title}, ${monthText(got.event.date)})`:'',mine=row.givenCount?` · mình đã đi ${givenText(row)}`:'';
        return `<label class="gift-hint-row"><input type="${people.length>1?'radio':'checkbox'}" name="txnGiftPerson" value="${row.id}" ${st.hint.selected===row.id?'checked':''}><span><b>${esc(row.name)}</b>${row.group?` (${esc(row.group)})`:''}${row.received.length?` đã đi nhà mình ${esc(receivedText(row))}${esc(when)}`:' chưa đi nhà mình dịp nào'}${esc(mine)}${row.suggestion?` · gợi ý <b>${esc(suggestText(row))}</b>`:''}<small class="muted">Liên kết khoản này với ${esc(row.name)}</small></span></label>`;
      }).join('');
      box.querySelectorAll('input[name="txnGiftPerson"]').forEach(input=>input.addEventListener('change',()=>{st.hint.selected=input.checked?Number(input.value):null;if(input.type==='checkbox'&&!input.checked)st.hint.selected=null;if(picker){picker.value=st.hint.selected?String(st.hint.selected):'';picker.dispatchEvent(new Event('change'))}}));
      icons();
    }
    const selectedGiftPerson=()=>st.hint.selected;
    function resetHint(){st.hint={people:[],selected:null,seq:st.hint.seq+1};const box=$('#txnGiftHint');if(box){box.hidden=true;box.innerHTML=''}}

    return {load:async()=>{bind();await load()},render,txnHint,selectedGiftPerson,resetHint};
  }
  window.HomeWalletGiftBook={create};
})();
