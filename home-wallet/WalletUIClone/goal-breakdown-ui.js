'use strict';
// Giao diện "Bóc tách chi phí" của mục tiêu tiết kiệm:
//   - phần trên trang chi tiết: số tiền đích lấy từ đâu (giá hôm nay + tăng giá + dự phòng), lịch chi theo năm, từng giai đoạn và khoản chi.
//     Người sửa được chỉnh SỐ LIỆU NGAY TẠI CHỖ (năm gốc, dự phòng, năm/tháng/số năm của giai đoạn, số tiền và mức tăng giá từng khoản):
//     số tổng, biểu đồ, mức cần góp tính lại theo từng phím gõ; có thanh Lưu / Hoàn tác khi có thay đổi.
//   - hộp soạn cả bảng (thêm/bớt giai đoạn, đổi tên; lập mới; xem trước bản nháp đọc từ tệp) và hộp nhập tệp Excel/CSV (máy chủ đọc theo mẫu, không theo mẫu thì nhờ AI).
// Mức tăng giá là cấu hình CHUNG (Cài đặt › Lạm phát: mốc lạm phát chung + các mức tăng giá riêng có tên); mục tiêu chỉ CHỌN mức cho từng khoản.
// Công thức nằm ở goals.js (HomeWalletGoals.breakdownPlan...), dùng chung với máy chủ. script.js gọi create(ctx) với các hàm dùng chung.
(function(){
  // Thứ tự màu cố định theo giai đoạn (đã kiểm phân biệt được cho người mù màu), không xoay vòng theo hạng.
  const STAGE_COLORS=['#2a78d6','#eb6834','#1baf7a','#eda100','#e87ba4','#008300','#6250d6','#e34948'];
  const stageColor=index=>STAGE_COLORS[index%STAGE_COLORS.length];

  function create(ctx){
    const {api,money,esc,toast,GOALS}=ctx,short=value=>ctx.moneyShort(value),GENERAL=GOALS.GENERAL_RATE;
    const monthText=month=>month?`${month.slice(5,7)}/${month.slice(0,4)}`:'';
    const pctText=value=>`${Number(value||0).toLocaleString('vi-VN',{maximumFractionDigits:2})}%`;
    const toMillion=value=>{const number=Math.round(Number(value||0)/1000)/1000;return Number.isFinite(number)?String(number):''};
    const today=()=>ctx.state.goals?.today||new Date().toISOString().slice(0,10);
    const clone=value=>JSON.parse(JSON.stringify(value));
    // Mức tăng giá chung của hệ thống (Cài đặt › Lạm phát), máy chủ gửi kèm meta của trang Mục tiêu.
    const growth=()=>ctx.state.goalDetail?.meta?.inflation||ctx.state.goals?.meta?.inflation||{steps:[],indices:[]};
    let chart=null,editor=null,importInfo=null,inline=null,formGoal=null;
    // Lịch góp giảm dần (goals.breakdownPlan.steps): "góp 60tr/tháng tới 06/2028, rồi 4,6tr/tháng tới 06/2031".
    const stepsText=steps=>steps.map((step,index)=>`${index?'rồi ':''}${index?short(step.monthly):money(step.monthly)}/tháng tới ${monthText(step.until)}`).join(', ');
    const growthText=(plan)=>[plan.growth?.inflation?`Lạm phát chung ${plan.growth.inflation.text}`:'',...(plan.growth?.indices||[]).map(item=>`${esc(item.label)} ${pctText(item.rate)}/năm`)].filter(Boolean).join(' · ')||'không tăng giá';
    // Danh sách chọn mức tăng giá cho một khoản: lạm phát chung, CHỈ các mức riêng mục tiêu này đang dùng (và mức mới đề xuất từ tệp), không tăng.
    // Các mức riêng khác trong Cài đặt (của mục tiêu khác, vd. học phí đại học khi đang lập bảng mua máy tính) ẩn sau "Mức riêng khác…", chọn mới hiện cả danh sách.
    const MORE_RATES='__more';
    const usedRates=bd=>new Set((bd?.stages||[]).flatMap(stage=>stage.items.map(item=>item.rate)));
    function rateOptions(selected,{pending=[],used=new Set(),all=false}={}){
      const g=growth(),steps=g.steps||[],indices=g.indices||[],shown=all?indices:indices.filter(item=>used.has(item.id)||item.id===selected),hidden=indices.length-shown.length;
      const option=item=>`<option value="${esc(item.id)}"${item.id===selected?' selected':''}>${esc(item.label)} · ${pctText(item.rate)}</option>`;
      return `<option value="${GENERAL}"${selected===GENERAL?' selected':''}>Lạm phát chung · ${steps.length?esc(steps.map(step=>`${step.rate}%`).join('→')):'chưa đặt'}</option>`
        +(all&&shown.length?`<optgroup label="Mức riêng trong Cài đặt">${shown.map(option).join('')}</optgroup>`:shown.map(option).join(''))
        +pending.map(item=>`<option value="${esc(item.id)}"${item.id===selected?' selected':''}>${esc(item.label)} · ${pctText(item.rate)} (mới)</option>`).join('')
        +`<option value=""${selected===''?' selected':''}>Không tăng giá</option>`
        +(hidden>0?`<option value="${MORE_RATES}">Mức riêng khác trong Cài đặt (${hidden})…</option>`:'');
    }
    // Chọn "Mức riêng khác…": hiện đủ danh sách trong ô đó, giữ nguyên mức đang chọn (người dùng mở lại ô để chọn).
    function expandRates(select,current,pending=[]){select.innerHTML=rateOptions(current,{pending,all:true});select.value=current;select.focus()}
    const settingsLink='<a href="#settings-inflation" data-open-settings="inflation" class="card-link">Cài đặt › Lạm phát</a>';

    // ---------- Trang chi tiết: các ô số ----------
    function metrics(goal){
      const view=goal.view,bd=view.breakdown,rate=Number(goal.annualRate)||0,regular=Boolean(bd.plan);
      const sim=regular?bd.plan:bd.idle;
      const past=bd.future.pastCount?` · đã qua ${bd.future.pastCount} lần chi (${short(bd.future.pastAmount)}), không tính nữa`:'';
      const required=view.requiredMonthly;
      const requiredNote=view.achieved?'Đã đủ tiền cho mọi khoản chi còn lại':required===0?`Không cần góp thêm: ${money(view.current)} đang có${rate?`, đầu tư ${pctText(rate)}/năm,`:''} đủ cho mọi khoản chi tới ${monthText(bd.lastMonth)}`
        :bd.fundByPassed?`Đã qua hạn góp xong ${monthText(bd.fundBy)}: quỹ hiện có không đủ cho các khoản chi còn lại. Lùi hạn ở nút Sửa (Hạn hoàn thành).`
        :required!==null?`${bd.fundBy?`góp đều tới ${monthText(bd.fundBy)} (hạn góp xong), sau đó quỹ tự chi các khoản tới ${monthText(bd.lastMonth)}`:bd.steps?.length>1?`${stepsText(bd.steps)} (mức cao chỉ cần tới lần chi lớn)`:`góp đều tới ${monthText(bd.lastMonth)}`} để không lần chi nào thiếu tiền${rate?`; tiền chờ chi đầu tư ${pctText(rate)}/năm`:'; chưa tính lãi đầu tư (đặt lãi kỳ vọng ở phần Sửa)'}${bd.dueNow>0.5?` · khoản chi tháng này còn thiếu ${money(bd.dueNow)}`:''}`:'Các khoản chi đều đã qua';
      const simValue=!sim?'—':sim.ok?'Đủ':`Thiếu ${short(sim.short)}`;
      const simNote=!sim?'':`${regular?`Góp ${money(bd.plan.monthly)}/tháng như đang đặt`:'Nếu không góp thêm'}${rate?`, đầu tư ${pctText(rate)}/năm`:''}: ${sim.ok?`đủ cho mọi khoản chi tới ${monthText(bd.lastMonth)}`:`thiếu từ ${monthText(sim.firstShort?.month)}${sim.firstShort?.stage?` (${esc(sim.firstShort.stage)})`:''}`}`;
      return [
        ctx.metric('Đã có',money(view.current),`trên ${money(view.goalAmount)} cần cho các khoản chi còn lại · ${Math.round(view.percent)}%${past}`),
        ctx.metric('Số tiền đích',money(bd.totals.target),`= giá hôm nay ${short(bd.totals.base)} + tăng giá ${short(bd.totals.growth)} + dự phòng ${pctText(bd.contingencyPct)} ${short(bd.totals.contingency)}`),
        ctx.metric('Cần góp mỗi tháng',required!==null?money(required):'—',requiredNote),
        ctx.metric(regular?'Với mức đang góp':'Nếu không góp thêm',simValue,simNote,sim?(sim.ok?'pos':'neg'):'')
      ];
    }
    function extraMetrics(goal){
      const bd=goal.view.breakdown,rate=Number(goal.annualRate)||0,next=bd.future.next;
      return [
        ctx.metric('Cần có ngay hôm nay',bd.future.count?money(bd.lumpToday):'—',bd.future.count?`nếu gửi một lần ngay bây giờ${rate?` và đầu tư ${pctText(rate)}/năm`:', không tính lãi'} tới khi chi hết`:''),
        ctx.metric('Lần chi tiếp theo',next?monthText(next.month):'—',next?`${esc(next.stage)} · ${money(next.amount)} (đã tính tăng giá và dự phòng)`:'Các khoản chi đều đã qua')
      ];
    }
    // Thử mức góp: chạy lại mô phỏng quỹ với mức người dùng gõ (theo bảng đang chỉnh nếu có).
    function whatIf(goal,monthly){
      const table=inline&&String(inline.goalId)===String(goal.id)?inline.draft:goal.breakdown;
      let plan;try{plan=GOALS.breakdownPlan(GOALS.cleanBreakdown(table),{today:today(),growth:growth(),annualRate:goal.annualRate||0,current:goal.view.current,monthlyPlan:Number(monthly)||0})}catch(error){return esc(error.message)}
      if(!plan.future.count)return 'Các khoản chi đều đã qua.';
      const sim=plan.plan||plan.idle;
      if(sim.ok)return `${monthly>0?`Góp ${money(monthly)}/tháng`:'Không góp thêm'}: <b>đủ</b> cho mọi khoản chi tới ${monthText(plan.lastMonth)}${sim.end>0.5?`, còn dư khoảng ${money(sim.end)}`:''}.`;
      return `${monthly>0?`Góp ${money(monthly)}/tháng`:'Không góp thêm'}: thiếu từ <b>${monthText(sim.firstShort?.month)}</b>${sim.firstShort?.stage?` (${esc(sim.firstShort.stage)})`:''}, tổng thiếu khoảng <b>${money(sim.short)}</b>. Cần ${money(plan.required)}/tháng.`;
    }

    // ---------- Trang chi tiết: phần Bóc tách chi phí (xem + chỉnh tại chỗ) ----------
    const inlineFor=goal=>inline&&String(inline.goalId)===String(goal.id)?inline:null;
    function sectionHtml(goal,canEdit){
      const editable=canEdit&&['active','paused'].includes(goal.status);
      if(!goal.breakdown){
        inline=null;
        if(goal.kind!=='save'||!editable)return '';
        return `<section class="health-section goal-bd-cta"><span class="goal-bd-cta-icon"><i data-lucide="list-tree"></i></span><div class="goal-bd-cta-text"><b>Số tiền ${short(goal.target)} lấy từ đâu?</b><p>Bóc tách mục tiêu thành từng giai đoạn và khoản chi (giá hôm nay, mức tăng giá chung trong Cài đặt, dự phòng) để số tiền đích và mức cần góp mỗi tháng có căn cứ. Lập tay hoặc nhập từ tệp Excel.</p></div><div class="goal-bd-cta-actions"><button type="button" class="primary-action-btn" data-bd-action="edit" data-id="${goal.id}"><i data-lucide="list-plus"></i> Lập bảng bóc tách</button><button type="button" class="icon-action-btn goal-text-btn" data-bd-action="import" data-id="${goal.id}"><i data-lucide="file-up"></i> Nhập từ tệp</button></div></section>`;
      }
      if(!goal.view.breakdown)return '';
      // Giữ bản đang chỉnh khi trang vẽ lại (đổi tab, tải lại số liệu) nếu vẫn là mục tiêu này; mục tiêu khác thì bắt đầu lại từ bảng đã lưu.
      // Bảng đã lưu đổi từ nơi khác (hộp Sửa mục tiêu đổi hạn, Sửa cả bảng, tải lại) mà chưa chỉnh gì tại chỗ: lấy lại bản mới, giữ các giai đoạn đang mở.
      const saved=JSON.stringify(goal.breakdown);
      if(!inlineFor(goal)||(!isDirty()&&inline.saved!==saved))inline={goalId:goal.id,draft:clone(goal.breakdown),saved,open:inlineFor(goal)?.open||new Set(),editable};
      inline.editable=editable;
      return `<section class="health-section goal-bd" id="goalBdSection">${sectionInner(goal)}</section>`;
    }
    function inlinePlan(goal){
      try{return {plan:GOALS.breakdownPlan(GOALS.cleanBreakdown(inline.draft),{today:today(),growth:growth(),annualRate:goal.annualRate||0,current:goal.view.current,monthlyPlan:Number(goal.monthlyPlan)||(goal.contribution?.mode==='auto'?Number(goal.contribution.amount):0)})}}
      catch(error){return {error:error.message}}
    }
    function sectionInner(goal){
      const editable=inline.editable,bd=inline.draft,result=inlinePlan(goal),plan=result.plan||goal.view.breakdown;
      const actions=`<div class="goal-bd-actions">${editable?`<button type="button" class="icon-action-btn goal-text-btn" data-bd-action="edit" data-id="${goal.id}" title="Thêm/bớt giai đoạn, đổi tên"><i data-lucide="table-properties"></i> Sửa cả bảng</button><button type="button" class="icon-action-btn goal-text-btn" data-bd-action="import" data-id="${goal.id}"><i data-lucide="file-up"></i> Nhập lại từ tệp</button>`:''}<button type="button" class="icon-action-btn goal-text-btn" data-bd-action="csv" data-id="${goal.id}"><i data-lucide="download"></i> Tải CSV</button>${editable?`<button type="button" class="icon-action-btn goal-text-btn danger" data-bd-action="remove" data-id="${goal.id}"><i data-lucide="unlink"></i> Bỏ bảng</button>`:''}</div>`;
      const assume=`<div class="goal-bd-assume">
        <div class="goal-bd-fact"><span>Năm gốc (giá hôm nay)</span><b>${bd.baseYear}</b><small>các số trong bảng là giá năm này</small></div>
        <div class="goal-bd-fact"><span>Hạn góp xong</span><b data-bd-live="fundByMonth">${bd.fundBy?monthText(bd.fundBy.slice(0,7)):monthText(plan.lastMonth)}</b><small data-bd-live="fundBy">${fundByNote(plan)}</small></div>
        <div class="goal-bd-fact"><span>Dự phòng phát sinh</span><b>${pctText(bd.contingency)}</b><small>cộng thêm cho khoản ngoài dự kiến</small></div>
        <div class="goal-bd-fact"><span>Lãi đầu tư kỳ vọng</span><b>${Number(goal.annualRate)>0?`${pctText(goal.annualRate)}/năm`:'Không tính'}</b><small>quỹ sinh lời tới lúc chi · đổi ở nút Sửa</small></div>
        <p class="goal-bd-growth"><i data-lucide="trending-up"></i><span><span data-bd-live="growth">Tăng giá theo cấu hình chung: ${growthText(plan)}</span>. Đổi % ở ${settingsLink}.</span></p>
      </div>`;
      const stages=bd.stages.map((stage,index)=>{
        const live=plan.stages?.[index],open=inline.open.has(index);
        const body=`<div class="goal-bd-item head"><span>Khoản chi</span><span>Tăng giá</span><span>${stage.years>1?'Mỗi năm (giá năm gốc)':'Giá năm gốc'}</span><span>Khi chi (gồm dự phòng)</span></div>
          ${(live?.items||[]).map(item=>`<div class="goal-bd-item"><span>${esc(item.name)}${item.note?`<small>${esc(item.note)}</small>`:''}</span><span>${esc(item.rateLabel)} ${esc(item.rateText)}</span><span>${money(item.amount)}</span><span>${money(item.nominal*(1+plan.contingencyPct/100))}</span></div>`).join('')}
          ${stage.note?`<p class="goal-bd-note"><i data-lucide="info"></i>${esc(stage.note)}</p>`:''}`;
        return `<div class="goal-bd-stage${live?.past?' past':''}${open?' open':''}" style="--bd-color:${stageColor(index)}" data-stage="${index}">
          <button type="button" class="goal-bd-stage-head" data-bd-action="toggle" data-i="${index}" aria-expanded="${open}">
            <span class="goal-bd-dot" aria-hidden="true"></span>
            <span class="goal-bd-stage-name"><b>${esc(stage.name)}</b><small data-bd-live="when.${index}">${stageWhen(live)}</small></span>
            <span class="goal-bd-num per"><small>${stage.years>1?'mỗi năm, giá hôm nay':'giá hôm nay'}</small><span data-bd-live="per.${index}">${live?short(live.perYear):''}</span></span>
            <span class="goal-bd-num"><small>khi chi (gồm dự phòng)</small><b data-bd-live="amount.${index}">${live?short(live.amount):''}</b></span>
            <span class="goal-bd-share" data-bd-live="share.${index}">${live?Math.round(live.share):0}%</span><i data-lucide="chevron-down" class="goal-bd-chevron"></i>
          </button>
          <div class="goal-bd-items"${open?'':' hidden'}>${body}</div>
        </div>`;
      }).join('');
      const notes=(goal.breakdown.params||[]).filter(param=>!GOALS.isCalcParam(param.label));
      const params=notes.length?`<div class="goal-bd-params"><b>Ghi chú giả định <small>(không tham gia tính)</small></b>${notes.map(param=>`<span>${esc(param.label)}: <b>${esc(param.value)}</b></span>`).join('')}</div>`:'';
      const source=goal.breakdown.source?.file?`<p class="goal-bd-source"><i data-lucide="${goal.breakdown.source.method==='ai'?'sparkles':'file-spreadsheet'}"></i>Nhập từ tệp “${esc(goal.breakdown.source.file)}”${goal.breakdown.source.method==='ai'?` (AI đọc${goal.breakdown.source.model?`: ${esc(goal.breakdown.source.model)}`:''})`:' (theo mẫu)'}${goal.breakdown.source.at?` ngày ${goal.breakdown.source.at.split('-').reverse().join('/')}`:''}.</p>`:'';
      return `<div class="health-section-head goal-bd-head"><div><h2>Bóc tách chi phí</h2><p>Căn cứ của số tiền mục tiêu: mỗi giai đoạn chi mỗi năm một lần vào tháng bắt đầu; khoản chi năm nào = giá năm gốc × hệ số tăng giá tới năm đó (mức chung trong Cài đặt), cộng % dự phòng.${editable?' Bấm vào một giai đoạn để xem từng khoản; sửa bảng ở nút Sửa cả bảng.':''}</p></div>${actions}</div>
        ${assume}
        <div data-bd-live="calc">${calcHtml(plan)}</div>
        <div class="goal-bd-chart"><canvas id="goalBdChart" role="img" aria-label="Biểu đồ số tiền phải chi mỗi năm theo giai đoạn"></canvas></div>
        <div class="goal-bd-stages">${stages}</div>
        ${params}${source}`;
    }
    // Hạn góp xong = "Hạn hoàn thành" của mục tiêu: chỉ sửa ở một chỗ (nút Sửa của mục tiêu); ở đây chỉ hiện.
    const fundByNote=plan=>`${plan.fundBy?`góp xong trước, quỹ chi tiếp tới ${monthText(plan.lastMonth)}`:'= lần chi cuối'} · đổi ở nút Sửa (Hạn hoàn thành)`;
    const stageWhen=live=>live?`${live.years>1?`${monthText(live.start)} – ${monthText(live.end)} · ${live.years} năm`:`${monthText(live.start)} · chi một lần`}${live.past?' · đã qua':''}`:'';
    function calcHtml(plan){
      const total=plan.totals.target||1,part=value=>Math.max(value/total*100,0).toFixed(2);
      return `<div class="goal-bd-equation">
        <div><span>Giá hôm nay (${plan.baseYear})</span><b>${money(plan.totals.base)}</b><small>tổng các khoản theo giá năm gốc</small></div><i>+</i>
        <div><span>Tăng giá tới lúc chi</span><b>${money(plan.totals.growth)}</b><small>${growthText(plan)}</small></div><i>+</i>
        <div><span>Dự phòng phát sinh</span><b>${money(plan.totals.contingency)}</b><small>${pctText(plan.contingencyPct)} trên tổng đã tăng giá</small></div><i>=</i>
        <div class="total"><span>Số tiền đích</span><b>${money(plan.totals.target)}</b><small>chi ${plan.paymentCount} lần, ${monthText(plan.firstMonth)} – ${monthText(plan.lastMonth)}</small></div>
      </div>
      <div class="goal-bd-bar" role="img" aria-label="Tỷ lệ giá hôm nay, tăng giá và dự phòng trong số tiền đích"><span class="base" style="width:${part(plan.totals.base)}%"></span><span class="growth" style="width:${part(plan.totals.growth)}%"></span><span class="extra" style="width:${part(plan.totals.contingency)}%"></span></div>
      <div class="goal-bd-bar-legend"><span><i class="base"></i>Giá hôm nay ${Math.round(plan.totals.base/total*100)}%</span><span><i class="growth"></i>Tăng giá ${Math.round(plan.totals.growth/total*100)}%</span><span><i class="extra"></i>Dự phòng ${Math.round(plan.totals.contingency/total*100)}%</span></div>
      ${plan.growth?.inflation?.missing?`<div class="goal-alert warn"><i data-lucide="triangle-alert"></i><span>Chưa đặt mốc lạm phát chung: các khoản theo lạm phát chung đang tính 0%. Đặt ở ${settingsLink}.</span></div>`:''}`;
    }
    function drawChart(plan){
      const canvas=document.getElementById('goalBdChart');
      if(!canvas||!plan||!window.Chart){if(chart){chart.destroy();chart=null}return}
      const labels=plan.years.map(item=>String(item.year));
      const datasets=plan.stages.map((stage,index)=>({label:stage.name,data:plan.years.map(item=>item.byStage[index]||null),backgroundColor:stageColor(index),borderColor:'#ffffff',borderWidth:{top:2,bottom:0,left:0,right:0},borderRadius:4,borderSkipped:false,maxBarThickness:28,stack:'cost'})).filter(set=>set.data.some(Boolean));
      if(chart&&chart.canvas===canvas){chart.data.labels=labels;chart.data.datasets=datasets;chart.update('none');return}
      if(chart){chart.destroy();chart=null}
      chart=new Chart(canvas,{type:'bar',data:{labels,datasets},options:{responsive:true,maintainAspectRatio:false,animation:false,interaction:{mode:'index',intersect:false},
        scales:{x:{stacked:true,grid:{display:false},ticks:{maxRotation:0,autoSkip:true,maxTicksLimit:12}},y:{stacked:true,beginAtZero:true,grid:{color:'rgba(148,163,184,.18)'},ticks:{maxTicksLimit:6,callback:value=>short(value)}}},
        plugins:{legend:{position:'bottom',labels:{boxWidth:12,boxHeight:12}},tooltip:{filter:item=>item.parsed.y>0,callbacks:{title:items=>`Năm ${items[0].label}`,label:item=>`${item.dataset.label}: ${money(item.parsed.y)}`,footer:items=>`Cộng: ${money(items.reduce((total,item)=>total+(item.parsed.y||0),0))}`}}}}});
    }
    function afterRender(goal){
      if(!goal?.breakdown||!goal.view?.breakdown){if(chart){chart.destroy();chart=null}return}
      const result=inlineFor(goal)?inlinePlan(goal):{plan:goal.view.breakdown};
      if(chart&&chart.canvas!==document.getElementById('goalBdChart')){chart.destroy();chart=null}
      drawChart(result.plan||goal.view.breakdown);
    }
    // Phần bóc tách trên trang mục tiêu chỉ để xem: mọi thay đổi bảng làm trong hộp "Sửa cả bảng" (một chỗ duy nhất), hạn góp xong ở nút Sửa của mục tiêu.
    const isDirty=()=>false;
    // Áp một ô nhập vào bảng của hộp soạn. Trả true nếu cần vẽ lại cả phần (đổi số năm làm đổi nhãn đơn vị).
    function applyField(bd,path,value){
      const number=text=>text===''?'':Number(text);
      switch(path[0]){
        case 'baseYear':bd.baseYear=number(value);return false;
        case 'contingency':bd.contingency=number(value);return false;
        case 'stage':{
          const stage=bd.stages[path[1]];if(!stage)return false;
          if(path[2]==='year')stage.start=`${String(value).padStart(4,'0').slice(0,4)}-${stage.start.slice(5,7)}`;
          else if(path[2]==='month')stage.start=`${stage.start.slice(0,4)}-${String(value).padStart(2,'0')}`;
          else if(path[2]==='years')stage.years=number(value);
          else stage[path[2]]=value;
          return false;
        }
        case 'param':{const param=bd.params?.[path[1]];if(param&&(path[2]==='label'||path[2]==='value'))param[path[2]]=value;return false}
        case 'item':{
          const item=bd.stages[path[1]]?.items[path[2]];if(!item)return false;
          if(path[3]==='amount')item.amount=value===''?0:Math.round(Number(value)*1e6);else item[path[3]]=value;
          return false;
        }
      }
      return false;
    }
    function cardFact(goal){
      const bd=goal.view?.breakdown;if(!goal.hasBreakdown||!bd)return '';
      return `<span><i data-lucide="list-tree"></i>Bóc tách ${bd.stageCount} giai đoạn, chi ${monthText(bd.firstMonth)}–${monthText(bd.lastMonth)}</span>`;
    }

    // ---------- Hộp soạn cả bảng ----------
    function ensureModal(){
      if(document.getElementById('goalBdModal'))return;
      const node=document.createElement('div');node.className='modal-overlay';node.id='goalBdModal';
      node.innerHTML=`<div class="modal-box goal-bd-modal" role="dialog" aria-modal="true" aria-labelledby="goalBdTitle">
        <div class="modal-header"><h3 id="goalBdTitle">Bóc tách chi phí</h3><button type="button" class="modal-close" data-bd-action="close" aria-label="Đóng"><i data-lucide="x"></i></button></div>
        <div class="modal-body goal-bd-body" id="goalBdBody"></div>
        <div class="goal-bd-summary" id="goalBdSummary" aria-live="polite"></div>
        <div class="modal-footer" id="goalBdFooter"></div>
      </div>`;
      document.body.appendChild(node);
      node.addEventListener('click',event=>{if(event.target===node){closeEditor();return}const button=event.target.closest('[data-bd-action]');if(button)editorAction(button)});
      node.addEventListener('input',event=>{if(event.target.dataset.f)setField(event.target)});
      node.addEventListener('change',event=>{if(event.target.dataset.f&&(event.target.tagName==='SELECT'||event.target.type==='checkbox'))setField(event.target)});
    }
    const editableGoals=()=>(ctx.state.goals?.goals||[]).filter(goal=>goal.kind==='save'&&['active','paused'].includes(goal.status)&&!goal.owner&&goal.access!=='shared');
    function openEditor(options){
      ensureModal();
      editor={dirty:false,step:'edit',pending:[],...options};
      renderEditor();
      document.getElementById('goalBdModal').classList.add('open');
    }
    function closeEditor(force=false){
      if(!force&&editor?.dirty&&!confirm('Đóng mà không lưu bảng bóc tách?'))return;
      editor=null;document.getElementById('goalBdModal')?.classList.remove('open');
    }
    function starter(goal){
      const year=Number(today().slice(0,4)),month=goal?.targetDate?goal.targetDate.slice(0,7):`${year+1}-01`;
      return {baseYear:year,contingency:10,params:[],stages:[{name:goal?.name||'Khoản chi chính',start:month,years:1,note:'',items:[{name:'Khoản chi chính',amount:goal&&!goal.inflation?Number(goal.target)||0:0,rate:GENERAL}]}]};
    }
    // Mở từ trang chi tiết: sửa cả bảng (lấy cả phần đang chỉnh tại chỗ), hoặc lập mới cho mục tiêu chưa có bảng.
    function editGoal(id){
      const goal=ctx.state.goalDetail&&String(ctx.state.goalDetail.id)===String(id)?ctx.state.goalDetail:null;if(!goal)return;
      const table=inlineFor(goal)?inline.draft:goal.breakdown;
      const breakdown=clone(table||starter(goal));breakdown.params=(breakdown.params||[]).filter(param=>!GOALS.isCalcParam(param.label));
      openEditor({mode:'goal',goalId:goal.id,goalName:goal.name,current:goal.view.current,annualRate:goal.annualRate,draft:{breakdown}});
    }
    function newGoal({name='',icon='target',color='blue'}={}){
      openEditor({mode:'new',draft:{name,icon,color,annualRate:'',initialAmount:0,breakdown:starter({name:name||'Khoản chi chính'})}});
    }
    // Mức riêng mới đề xuất từ tệp: chỉ dùng khi người dùng giữ dấu chọn "thêm vào Cài đặt"; bỏ chọn thì các khoản đó tính theo lạm phát chung.
    const pendingKept=()=>(editor?.pending||[]).filter(item=>item.add);
    function draftForSave(){
      const bd=clone(editor.draft.breakdown),kept=new Set(pendingKept().map(item=>item.id)),dropped=new Set((editor.pending||[]).filter(item=>!item.add).map(item=>item.id));
      for(const stage of bd.stages)for(const item of stage.items)if(dropped.has(item.rate)&&!kept.has(item.rate))item.rate=GENERAL;
      return bd;
    }
    function renderEditor(){
      const body=document.getElementById('goalBdBody'),footer=document.getElementById('goalBdFooter'),title=document.getElementById('goalBdTitle');if(!editor)return;
      if(editor.step==='pick'){renderPick(body,footer,title);return}
      const draft=editor.draft,bd=draft.breakdown,targets=editableGoals(),canSettings=Boolean(importInfo?.canEditSettings??ctx.state.session?.owner);
      title.textContent=editor.mode==='import'?'Xem trước bảng đọc từ tệp':editor.mode==='new'?'Mục tiêu mới từ bảng bóc tách':`Bóc tách: ${editor.goalName||''}`;
      const notice=editor.mode==='import'?`<div class="goal-alert ${editor.warnings?.length?'warn':'info'}"><i data-lucide="${editor.method==='ai'?'sparkles':'file-spreadsheet'}"></i><span>Đã đọc “${esc(editor.fileName)}” ${editor.method==='ai'?`bằng AI (${esc(editor.model||'')}). AI có thể đọc sai hoặc tự suy luận: <b>kiểm tra từng dòng</b> trước khi lưu.`:'theo tệp mẫu.'} Chưa có gì được lưu.${editor.warnings?.length?`<ul>${editor.warnings.map(item=>`<li>${esc(item)}</li>`).join('')}</ul>`:''}</span></div>`:'';
      const pending=editor.pending?.length?`<div class="goal-alert info goal-bd-pending"><i data-lucide="sliders-horizontal"></i><span>Tệp có mức tăng giá riêng chưa có trong Cài đặt. ${canSettings?'Thêm vào cấu hình chung (dùng được cho mọi mục tiêu):':'Chỉ chủ tài khoản thêm được mức chung; các khoản này sẽ tính theo lạm phát chung.'}
        ${editor.pending.map((item,index)=>`<label class="check-row"><input type="checkbox" data-f="pending.${index}.add"${item.add&&canSettings?' checked':''}${canSettings?'':' disabled'}> “${esc(item.label)}”<span class="goal-bd-unit"><input type="number" class="form-input" data-f="pending.${index}.rate" value="${item.rate}" step="0.1" min="-20" max="60"${canSettings?'':' disabled'}><span>%/năm</span></span></label>`).join('')}</span></div>`:'';
      const targetRow=editor.mode==='import'?`<div class="form-row"><label for="bdTarget">Dùng bảng này cho</label><select class="form-select" id="bdTarget" data-f="target"><option value="new">Tạo mục tiêu mới</option>${targets.map(goal=>`<option value="${goal.id}"${String(editor.targetId)===String(goal.id)?' selected':''}>Cập nhật: ${esc(goal.name)} (${short(goal.target)}${goal.hasBreakdown?', thay bảng cũ':''})</option>`).join('')}</select>${editor.autoMatch&&String(editor.targetId)!=='new'?`<span class="form-hint"><b>Tên trong tệp trùng mục tiêu “${esc(editor.autoMatch)}” nên đã chọn cập nhật mục tiêu này.</b> Muốn lập mục tiêu riêng thì đổi sang “Tạo mục tiêu mới”.</span>`:''}<span class="form-hint">Cập nhật mục tiêu có sẵn thì giữ nguyên tài khoản gắn, khoản đã góp và lịch sử; chỉ số tiền mục tiêu và hạn đổi theo bảng.</span></div>`:'';
      const isNew=editor.mode==='new'||(editor.mode==='import'&&editor.targetId==='new');
      const goalRows=isNew?`<div class="goal-bd-grid3"><div class="form-row"><label for="bdName">Tên mục tiêu</label><input class="form-input" id="bdName" data-f="name" maxlength="80" value="${esc(draft.name||'')}" autocomplete="off"></div>
        <div class="form-row"><label for="bdRate">Lãi đầu tư kỳ vọng (%/năm)</label><input type="number" class="form-input" id="bdRate" data-f="annualRate" min="0" max="30" step="0.1" value="${draft.annualRate??''}" placeholder="0"></div>
        <div class="form-row"><label for="bdInitial">Đã tích lũy (triệu đ)</label><input type="number" class="form-input" id="bdInitial" data-f="initialAmount" min="0" step="0.1" value="${draft.initialAmount?toMillion(draft.initialAmount):''}" placeholder="0"></div></div>`
        :editor.mode==='import'&&draft.annualRate!==null&&draft.annualRate!==undefined&&draft.annualRate!==''?`<label class="check-row"><input type="checkbox" data-f="useRate"${editor.useRate!==false?' checked':''}> Đặt lãi đầu tư kỳ vọng của mục tiêu theo tệp: ${pctText(draft.annualRate)}/năm</label>`:'';
      const stages=bd.stages.map((stage,index)=>`<fieldset class="goal-bd-edit-stage" style="--bd-color:${stageColor(index)}">
        <div class="goal-bd-edit-stage-head"><input class="form-input goal-bd-stage-input" data-f="stage.${index}.name" value="${esc(stage.name)}" maxlength="80" placeholder="Tên giai đoạn (vd. Tiểu học)" aria-label="Tên giai đoạn"><button type="button" class="icon-action-btn" data-bd-action="del-stage" data-i="${index}" aria-label="Xóa giai đoạn"><i data-lucide="trash-2"></i></button></div>
        <div class="goal-bd-when"><label>Năm bắt đầu chi<input type="number" class="form-input" data-f="stage.${index}.year" value="${stage.start.slice(0,4)}" min="2000" max="2100"></label><label>Tháng chi<select class="form-select" data-f="stage.${index}.month">${Array.from({length:12},(_,month)=>`<option value="${month+1}"${Number(stage.start.slice(5,7))===month+1?' selected':''}>${month+1}</option>`).join('')}</select></label><label>Số năm<input type="number" class="form-input" data-f="stage.${index}.years" value="${stage.years}" min="1" max="50"></label></div>
        <div class="goal-bd-edit-items">${stage.items.map((item,itemIndex)=>`<div class="goal-bd-edit-item"><input class="form-input" data-f="item.${index}.${itemIndex}.name" value="${esc(item.name)}" maxlength="80" placeholder="Khoản chi" aria-label="Tên khoản chi"><label class="goal-bd-amount"><input type="number" class="form-input" data-f="item.${index}.${itemIndex}.amount" value="${toMillion(item.amount)}" min="0" step="0.1" inputmode="decimal" aria-label="Số tiền mỗi năm, triệu đồng"><span>tr/${stage.years>1?'năm':'lần'}</span></label><select class="form-select" data-f="item.${index}.${itemIndex}.rate" aria-label="Mức tăng giá">${rateOptions(item.rate,{pending:pendingKept(),used:usedRates(bd)})}</select><button type="button" class="icon-action-btn" data-bd-action="del-item" data-i="${index}" data-j="${itemIndex}" aria-label="Xóa khoản"><i data-lucide="x"></i></button></div>`).join('')}</div>
        <button type="button" class="health-link-btn" data-bd-action="add-item" data-i="${index}"><i data-lucide="plus"></i> Thêm khoản chi</button>
        <input class="form-input goal-bd-stage-note" data-f="stage.${index}.note" value="${esc(stage.note||'')}" maxlength="500" placeholder="Ghi chú (căn cứ, nguồn giá...)" aria-label="Ghi chú giai đoạn">
      </fieldset>`).join('');
      // Giả định: các con số làm căn cứ cho bảng (năm sinh của con, năm vào đại học, loại trường...). Chỉ để ghi lại và hiện trên trang mục tiêu, không vào phép tính.
      const params=`<details class="goal-bd-params-edit"${editor.paramsOpen?' open':''}><summary>Ghi chú giả định (${bd.params?.length||0}) <small>không tham gia tính</small></summary><p class="form-hint">Ghi căn cứ của các con số trong bảng (vd. năm sinh của con, năm vào đại học, loại trường). Chỉ để ghi nhớ. Năm gốc, dự phòng, lãi đầu tư và % tăng giá là thông số tính ở phần trên.</p>${(bd.params||[]).map((param,index)=>`<div class="goal-bd-param-row"><input class="form-input" data-f="param.${index}.label" value="${esc(param.label)}" maxlength="80" placeholder="Ghi chú (vd. Năm vào đại học)" aria-label="Tên giả định"><input class="form-input" data-f="param.${index}.value" value="${esc(param.value)}" maxlength="120" placeholder="Giá trị (vd. 2043)" aria-label="Giá trị"><button type="button" class="icon-action-btn" data-bd-action="del-param" data-i="${index}" aria-label="Bỏ giả định này"><i data-lucide="x"></i></button></div>`).join('')}${(bd.params?.length||0)<GOALS.BREAKDOWN_LIMITS.params?'<button type="button" class="health-link-btn" data-bd-action="add-param"><i data-lucide="plus"></i> Thêm ghi chú giả định</button>':''}</details>`;
      const g=growth(),usedNow=usedRates(bd),usedIndices=(g.indices||[]).filter(item=>usedNow.has(item.id));
      body.innerHTML=`${notice}${pending}${targetRow}${goalRows}
        <h4 class="goal-bd-h">Thông số tính toán <small>Các số này tham gia phép tính; sửa ngay ở đây, hoặc ở nơi ghi bên cạnh.</small></h4>
        <div class="goal-bd-grid2"><div class="form-row"><label for="bdBase">Năm gốc (giá hôm nay)</label><input type="number" class="form-input" id="bdBase" data-f="baseYear" value="${bd.baseYear}" min="2000" max="2100"></div><div class="form-row"><label for="bdCont">Dự phòng phát sinh (% trên tổng)</label><input type="number" class="form-input" id="bdCont" data-f="contingency" value="${bd.contingency}" min="0" max="100" step="1"></div></div>
        ${editor.mode==='goal'?`<div class="goal-bd-calc-row"><span>Lãi đầu tư kỳ vọng <b>${Number(editor.annualRate)>0?`${pctText(editor.annualRate)}/năm`:'không tính'}</b> · đổi ở nút Sửa của mục tiêu</span><span>Hạn góp xong <b>${bd.fundBy?monthText(bd.fundBy.slice(0,7)):'tới lần chi cuối'}</b> · đổi ở nút Sửa (Hạn hoàn thành)</span></div>`:''}
        <p class="goal-bd-growth"><i data-lucide="trending-up"></i><span>Mức tăng giá là cấu hình chung: lạm phát chung ${esc((g.steps||[]).map(step=>`${step.rate}%/năm từ ${step.from}`).join(', ')||'chưa đặt')}${usedIndices.length?`; mức riêng bảng này đang dùng: ${usedIndices.map(item=>`${esc(item.label)} ${pctText(item.rate)}/năm`).join(', ')}`:''}. Mỗi khoản chỉ chọn mức; đổi % ở ${settingsLink}.</span></p>
        <h4 class="goal-bd-h">Giai đoạn chi <small>Mỗi giai đoạn chi mỗi năm một lần vào tháng đã chọn; chi một lần thì để 1 năm. Số tiền theo giá năm gốc, đơn vị triệu đồng.</small></h4>
        ${stages}
        <button type="button" class="icon-action-btn goal-text-btn" data-bd-action="add-stage"><i data-lucide="plus"></i> Thêm giai đoạn</button>
        ${params}`;
      footer.innerHTML=`${editor.mode==='import'?'<button type="button" class="btn-cancel goal-bd-back" data-bd-action="back"><i data-lucide="arrow-left"></i> Chọn tệp khác</button>':''}<button type="button" class="btn-cancel" data-bd-action="close">Hủy</button><button type="button" class="btn-save" data-bd-action="save" id="goalBdSave"><i data-lucide="check"></i> ${isNew?'Tạo mục tiêu':'Lưu bảng'}</button>`;
      document.querySelector('#goalBdBody .goal-bd-params-edit')?.addEventListener('toggle',event=>{if(editor)editor.paramsOpen=event.target.open});
      lucide.createIcons();renderSummary();
    }
    function setField(input){
      if(!editor)return;
      const draft=editor.draft,path=input.dataset.f.split('.'),value=input.type==='checkbox'?input.checked:input.value;
      if(value===MORE_RATES){expandRates(input,draft.breakdown.stages[path[1]].items[path[2]].rate,pendingKept());return}
      editor.dirty=true;
      switch(path[0]){
        case 'name':draft.name=value;break;
        case 'annualRate':draft.annualRate=value===''?'':Number(value);break;
        case 'initialAmount':draft.initialAmount=value===''?0:Math.round(Number(value)*1e6);break;
        case 'useRate':editor.useRate=value;break;
        case 'target':editor.targetId=value;renderEditor();return;
        case 'pending':{const item=editor.pending[path[1]];if(path[2]==='add'){item.add=value;renderEditor();return}item.rate=value===''?'':Number(value);refreshPendingOptions();break}
        default:
          applyField(draft.breakdown,path,value);
          if(path[0]==='stage'&&path[2]==='years')document.querySelectorAll(`#goalBdBody [data-f^="item.${path[1]}."][data-f$=".amount"]`).forEach(field=>{const unit=field.parentElement.querySelector('span');if(unit)unit.textContent=`tr/${Number(value)>1?'năm':'lần'}`});
      }
      renderSummary();
    }
    function refreshPendingOptions(){const used=usedRates(editor.draft.breakdown);document.querySelectorAll('#goalBdBody select[data-f$=".rate"]').forEach(select=>{const value=select.value;select.innerHTML=rateOptions(value,{pending:pendingKept(),used});select.value=value})}
    function cleaned(){try{return {breakdown:GOALS.cleanBreakdown(draftForSave())}}catch(error){return {error:error.message}}}
    function renderSummary(){
      const box=document.getElementById('goalBdSummary'),save=document.getElementById('goalBdSave');if(!box||!editor||editor.step!=='edit')return;
      const result=cleaned();
      if(result.error){box.innerHTML=`<p class="goal-bd-error"><i data-lucide="triangle-alert"></i>${esc(result.error)}</p>`;if(save)save.disabled=true;lucide.createIcons();return}
      if(save)save.disabled=false;
      const isNew=editor.mode==='new'||(editor.mode==='import'&&editor.targetId==='new');
      const target=!isNew?(ctx.state.goals?.goals||[]).find(goal=>String(goal.id)===String(editor.goalId||editor.targetId)):null;
      const fileRate=editor.mode==='import'&&editor.useRate!==false&&editor.draft.annualRate!==''&&editor.draft.annualRate!==null&&editor.draft.annualRate!==undefined;
      const rate=Number(isNew?editor.draft.annualRate:fileRate?editor.draft.annualRate:(target?.annualRate??editor.annualRate))||0;
      const current=isNew?Number(editor.draft.initialAmount)||0:Number(target?.view?.current??editor.current)||0;
      const g=growth(),plan=GOALS.breakdownPlan(result.breakdown,{today:today(),growth:{steps:g.steps||[],indices:[...(g.indices||[]),...pendingKept()]},annualRate:rate,current});
      box.innerHTML=`<div class="goal-bd-sum-row"><span>Giá hôm nay <b>${short(plan.totals.base)}</b></span><span>+ tăng giá <b>${short(plan.totals.growth)}</b></span><span>+ dự phòng <b>${short(plan.totals.contingency)}</b></span><span class="total">= Số tiền đích <b>${money(plan.totals.target)}</b></span></div>
        <div class="goal-bd-sum-row muted"><span>Chi ${plan.paymentCount} lần, ${monthText(plan.firstMonth)} – ${monthText(plan.lastMonth)} (hạn mục tiêu)</span><span>${plan.future.count?`Cần góp <b>${plan.steps.length>1?stepsText(plan.steps):`${money(plan.required)}/tháng`}</b>${rate?` (đầu tư ${pctText(rate)}/năm)`:' (chưa tính lãi)'}${current?`, đã có ${short(current)}`:''}`:'Các khoản chi đều đã qua'}</span></div>`;
    }
    function editorAction(button){
      const action=button.dataset.bdAction,bd=editor?.draft?.breakdown,i=Number(button.dataset.i),j=Number(button.dataset.j);
      if(action==='close'){closeEditor();return}
      if(action==='back'){editor.step='pick';renderEditor();return}
      if(action==='pick-read'){readFile();return}
      if(action==='template'){download('mau-bang-boc-tach-muc-tieu.csv',GOALS.rowsToCsv(GOALS.breakdownToRows({name:'Mua xe',annualRate:6,initialAmount:0},GOALS.BREAKDOWN_SAMPLE,growth())));return}
      if(action==='save'){saveEditor();return}
      if(!bd)return;
      editor.dirty=true;
      if(action==='add-stage'){const last=bd.stages.at(-1),start=last?`${Number(last.start.slice(0,4))+last.years}-${last.start.slice(5,7)}`:`${bd.baseYear+1}-01`;bd.stages.push({name:'',start,years:1,note:'',items:[{name:'',amount:0,rate:GENERAL}]})}
      else if(action==='del-stage'){if(bd.stages.length===1){toast('Bảng cần ít nhất một giai đoạn.',true);return}bd.stages.splice(i,1)}
      else if(action==='add-item'){const stage=bd.stages[i];stage.items.push({name:'',amount:0,rate:stage.items.at(-1)?.rate??GENERAL})}
      else if(action==='del-item'){bd.stages[i].items.splice(j,1)}
      else if(action==='del-param'){bd.params.splice(i,1)}
      else if(action==='add-param'){bd.params=[...(bd.params||[]),{label:'',value:''}];editor.paramsOpen=true;renderEditor();document.querySelector(`#goalBdBody [data-f="param.${bd.params.length-1}.label"]`)?.focus();return}
      else return;
      renderEditor();
    }
    async function saveEditor(){
      const result=cleaned();if(result.error){toast(result.error,true);return}
      const draft=editor.draft,isNew=editor.mode==='new'||(editor.mode==='import'&&editor.targetId==='new'),save=document.getElementById('goalBdSave');
      if(isNew&&!String(draft.name||'').trim()){toast('Nhập tên mục tiêu.',true);document.getElementById('bdName')?.focus();return}
      if(isNew){
        const same=(ctx.state.goals?.goals||[]).find(goal=>GOALS.plainLabel(goal.name)===GOALS.plainLabel(draft.name));
        if(same&&!confirm(`Đã có mục tiêu “${same.name}”. Tạo thêm một mục tiêu trùng tên?\n\nBấm Hủy rồi chọn “Cập nhật: ${same.name}” ở ô “Dùng bảng này cho” nếu muốn gắn bảng vào mục tiêu có sẵn.`))return;
      }
      save.disabled=true;
      try{
        // Mức tăng giá riêng mới (đề xuất từ tệp, người dùng giữ dấu chọn): thêm vào Cài đặt › Lạm phát trước, rồi mới lưu bảng dùng nó.
        const adding=pendingKept();
        if(adding.length){
          const current=(await api('/settings/inflation')).data,indices=[...current.indices.map(({id,label,rate})=>({id,label,rate})),...adding.map(({id,label,rate})=>({id,label,rate}))];
          const saved=(await api('/settings/inflation',{method:'PUT',body:JSON.stringify({indices})})).data.indices;
          // Máy chủ có thể đổi id (trùng): ánh xạ lại theo tên.
          const byLabel=new Map(saved.map(item=>[GOALS.plainLabel(item.label),item.id]));
          for(const stage of result.breakdown.stages)for(const item of stage.items){const pending=adding.find(entry=>entry.id===item.rate);if(pending)item.rate=byLabel.get(GOALS.plainLabel(pending.label))||GENERAL}
          if(ctx.state.goals?.meta)ctx.state.goals.meta.inflation={...growth(),indices:saved};
          editor.pending=[];
        }
        let id;
        if(isNew){
          const created=await api('/goals',{method:'POST',body:JSON.stringify({kind:'save',name:draft.name,icon:draft.icon||'target',color:draft.color||'blue',priority:2,annualRate:draft.annualRate===''?null:draft.annualRate,initialAmount:Number(draft.initialAmount)||0,links:[],breakdown:result.breakdown})});
          id=created.data?.id;
        }else{
          id=editor.mode==='import'?editor.targetId:editor.goalId;
          const body={breakdown:result.breakdown};
          if(editor.mode==='import'&&editor.useRate!==false&&draft.annualRate!==''&&draft.annualRate!==null&&draft.annualRate!==undefined)body.annualRate=draft.annualRate;
          await api(`/goals/${id}`,{method:'PUT',body:JSON.stringify(body)});
        }
        closeEditor(true);inline=null;
        toast(isNew?'Đã tạo mục tiêu từ bảng bóc tách.':'Đã lưu bảng bóc tách; số tiền mục tiêu và hạn đã cập nhật theo bảng.');
        await ctx.reload(id);
      }catch(error){toast(error.message,true)}finally{if(save)save.disabled=false}
    }

    // ---------- Nhập từ tệp ----------
    async function openImport(goalId=null){
      ensureModal();
      editor={step:'pick',mode:'import',targetId:goalId?String(goalId):'new',dirty:false,pending:[]};
      document.getElementById('goalBdModal').classList.add('open');
      renderEditor();
      if(!importInfo){try{importInfo=(await api('/goals/import')).data}catch{importInfo={ai:{enabled:false}}}if(editor?.step==='pick')renderEditor()}
    }
    function renderPick(body,footer,title){
      title.textContent='Nhập mục tiêu từ tệp';
      const ai=importInfo?.ai;
      body.innerHTML=`<p class="goal-bd-intro">Chọn tệp Excel (.xlsx) hoặc CSV có bảng dự trù chi phí. Tệp theo <button type="button" class="health-link-btn" data-bd-action="template"><i data-lucide="download"></i> mẫu của app</button> được đọc ngay; tệp tự lập theo cách khác (ví dụ bảng chi phí học tập theo cấp học) được đọc bằng AI. Mức tăng giá luôn tính theo cấu hình chung trong Cài đặt › Lạm phát; % trong tệp khác Cài đặt thì app báo để bạn đối chiếu. Sau khi đọc bạn xem lại, sửa rồi mới lưu.</p>
        <label class="goal-bd-drop" for="goalBdFile"><i data-lucide="file-spreadsheet"></i><span id="goalBdFileName">${editor.file?esc(editor.file.name):'Chọn tệp .xlsx hoặc .csv'}</span><small>Tối đa 2 MB</small></label>
        <input type="file" id="goalBdFile" accept=".xlsx,.csv,.tsv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden>
        ${importInfo===null?'<p class="form-hint">Đang kiểm tra cấu hình AI…</p>':ai?.enabled?`<label class="check-row"><input type="checkbox" id="goalBdUseAi"${editor.useAi===false?'':' checked'}> Tệp không theo mẫu thì đọc bằng AI <small>(nội dung tệp được gửi tới mô hình ${esc(ai.model||'')} đã cấu hình cho Cố vấn)</small></label>`:'<p class="form-hint">Máy chủ chưa cấu hình AI: chỉ đọc được tệp theo mẫu.</p>'}
        <p class="goal-bd-status" id="goalBdStatus" aria-live="polite"></p>`;
      footer.innerHTML=`<button type="button" class="btn-cancel" data-bd-action="close">Hủy</button><button type="button" class="btn-save" data-bd-action="pick-read" id="goalBdRead"${editor.file?'':' disabled'}><i data-lucide="scan-text"></i> Đọc tệp</button>`;
      document.getElementById('goalBdSummary').innerHTML='';
      document.getElementById('goalBdFile').addEventListener('change',event=>{const file=event.target.files?.[0];if(!file)return;editor.file=file;document.getElementById('goalBdFileName').textContent=file.name;document.getElementById('goalBdRead').disabled=false});
      lucide.createIcons();
    }
    const fileBase64=file=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]||'');reader.onerror=()=>reject(new Error('Không đọc được tệp trên máy.'));reader.readAsDataURL(file)});
    async function readFile(){
      const file=editor?.file,button=document.getElementById('goalBdRead'),status=document.getElementById('goalBdStatus');if(!file)return;
      if(file.size>(importInfo?.maxBytes||2*1024*1024)){toast('Tệp lớn quá 2 MB.',true);return}
      const useAi=document.getElementById('goalBdUseAi')?.checked!==false&&Boolean(importInfo?.ai?.enabled);editor.useAi=useAi;
      button.disabled=true;status.innerHTML=`<i data-lucide="loader-circle" class="spin"></i> Đang đọc tệp${useAi?' (nếu cần AI đọc, có thể mất 1–2 phút)':''}…`;lucide.createIcons();
      try{
        const data=(await api('/goals/import',{method:'POST',body:JSON.stringify({fileName:file.name,data:await fileBase64(file),useAi})})).data;
        if(!editor)return;
        if(ctx.state.goals?.meta&&data.growth)ctx.state.goals.meta.inflation=data.growth;
        const canSettings=Boolean(importInfo?.canEditSettings);
        Object.assign(editor,{step:'edit',dirty:true,method:data.method,model:data.model,warnings:data.warnings||[],fileName:file.name,useRate:true,pending:(data.newIndices||[]).map(item=>({...item,add:canSettings})),
          draft:{name:data.goal.name||file.name.replace(/\.[^.]+$/,''),icon:data.goal.icon||'target',color:'blue',annualRate:data.goal.annualRate??'',initialAmount:data.goal.initialAmount||0,breakdown:data.breakdown}});
        // Vào từ danh sách mục tiêu (chưa chọn đích) mà tên trong tệp khớp đúng một mục tiêu có sẵn → chọn cập nhật mục tiêu đó, tránh tạo trùng.
        editor.autoMatch=null;
        if(editor.targetId==='new'){const match=GOALS.matchGoalByName(editableGoals(),editor.draft.name);if(match){editor.targetId=String(match.id);editor.autoMatch=match.name}}
        renderEditor();
      }catch(error){if(status)status.innerHTML=`<span class="neg">${esc(error.message)}</span>`;button.disabled=false}
    }

    // ---------- Khác ----------
    function download(name,text){const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'})),link=document.createElement('a');link.href=url;link.download=name;document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)}
    const fileSafe=name=>String(name||'muc-tieu').normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').replace(/[^a-z0-9]+/gi,'-').replace(/^-|-$/g,'').toLowerCase()||'muc-tieu';
    async function pageAction(button){
      const action=button.dataset.bdAction,id=button.dataset.id,goal=ctx.state.goalDetail;
      if(action==='toggle'){
        const stage=button.closest('.goal-bd-stage'),items=stage?.querySelector('.goal-bd-items'),index=Number(button.dataset.i);
        if(items){items.hidden=!items.hidden;button.setAttribute('aria-expanded',String(!items.hidden));stage.classList.toggle('open',!items.hidden);if(inline){if(items.hidden)inline.open.delete(index);else inline.open.add(index)}}
        return;
      }
      if(action==='edit')editGoal(id);
      else if(action==='import')openImport(id);
      else if(action==='csv'&&goal?.breakdown)download(`bang-boc-tach-${fileSafe(goal.name)}.csv`,GOALS.rowsToCsv(GOALS.breakdownToRows({name:goal.name,annualRate:goal.annualRate},inlineFor(goal)?inline.draft:goal.breakdown,growth())));
      else if(action==='remove'){
        if(!confirm('Bỏ bảng bóc tách? Số tiền mục tiêu và hạn giữ nguyên con số hiện tại, sau đó sửa tay được. Nên tải CSV trước để giữ bảng.'))return;
        try{await api(`/goals/${id}`,{method:'PUT',body:JSON.stringify({breakdown:null})});inline=null;toast('Đã bỏ bảng bóc tách.');await ctx.reload(id)}catch(error){toast(error.message,true)}
      }
    }
    document.addEventListener('click',event=>{const button=event.target.closest('[data-bd-action]');if(button&&!button.closest('#goalBdModal'))pageAction(button)});
    // Liên kết "Cài đặt › Lạm phát" trong phần bóc tách và hộp soạn: mở đúng mục Cài đặt (hộp soạn đang sửa thì hỏi trước).
    document.addEventListener('click',event=>{
      const link=event.target.closest('#goalBdSection [data-open-settings],#goalBdModal [data-open-settings]');if(!link)return;
      event.preventDefault();
      if(link.closest('#goalBdModal')){if(editor?.dirty&&!confirm('Rời hộp soạn? Bảng chưa lưu sẽ mất.'))return;closeEditor(true)}
      inline=null;ctx.openSettings(link.dataset.openSettings);
    });

    // Hộp Sửa mục tiêu: mục tiêu có bảng thì số tiền, hạn, lạm phát lấy từ bảng (khóa ô nhập); hộp Thêm mục tiêu có lối tắt lập bảng.
    function formSync(goal){
      const locked=Boolean(goal?.breakdown);
      // openGoalModal vừa đặt lại các ô; chỉ khóa thêm khi có bảng (ô lạm phát giữ trạng thái openGoalModal đặt nếu không có bảng).
      // Số tiền khóa theo bảng; hạn hoàn thành vẫn sửa được = hạn góp xong (muộn nhất là lần chi cuối).
      formGoal=goal||null;
      document.getElementById('goalTarget').disabled=locked;
      const dateInput=document.getElementById('goalTargetDate');dateInput.disabled=false;
      if(locked){const last=goal.view?.breakdown?.lastMonth;if(last)dateInput.max=`${last}-01`}else dateInput.removeAttribute('max');
      // Có bảng: lạm phát đã tính trong bảng (theo từng khoản) → ô "Tính lạm phát" hiện ĐÃ TICK và khóa để người dùng thấy là đã tính.
      // Chỉ là hiển thị: khi lưu không gửi cờ này (formLocked) và máy chủ luôn đặt inflation=false cho mục tiêu có bảng, nên không bao giờ tính hai lần.
      if(locked){const inflation=document.getElementById('goalInflation');inflation.checked=true;inflation.disabled=true}

      let note=document.getElementById('goalBdFormNote');
      if(!note){note=document.createElement('p');note.id='goalBdFormNote';note.className='form-hint goal-bd-form-note';document.getElementById('goalTarget')?.closest('.form-row')?.after(note)}
      const last=goal?.view?.breakdown?.lastMonth;
      if(locked)note.innerHTML=`<i data-lucide="list-tree"></i><span>Số tiền mục tiêu lấy từ bảng bóc tách (${money(goal.view?.breakdown?.totals?.target??goal.target)}); lạm phát và tăng giá đã tính trong bảng theo Cài đặt › Lạm phát; sửa bảng ở nút <b>Sửa cả bảng</b> trong mục Bóc tách chi phí trên trang mục tiêu. <b>Hạn hoàn thành</b> là hạn góp xong, mặc định là tháng chi cuối${last?` (${monthText(last)})`:''}; đặt sớm hơn nếu muốn góp xong trước (vd. trước khi con vào đại học), quỹ tiếp tục chi các năm sau.</span>`;
      else if(!goal)note.innerHTML=`<button type="button" class="health-link-btn" data-bd-form="new"><i data-lucide="list-tree"></i> Chưa chắc con số? Lập bảng bóc tách chi phí để tính số tiền mục tiêu</button>`;
      else note.innerHTML='';
      note.hidden=!locked&&Boolean(goal);
      lucide.createIcons();
    }
    document.addEventListener('click',event=>{
      if(!event.target.closest('[data-bd-form="new"]'))return;
      const kind=document.getElementById('goalKind')?.value;
      if(kind&&kind!=='save'){toast('Bảng bóc tách dùng cho mục tiêu Tiết kiệm / mua sắm.',true);return}
      const modal=ctx.state.goalModal;
      newGoal({name:document.getElementById('goalName')?.value||'',icon:modal?.icon||'target',color:modal?.color||'blue'});
      ctx.closeGoalModal();
    });

    // Gợi ý trong hộp Sửa mục tiêu cho mục tiêu có bảng: thay công thức "góp đủ một số tiền tới hạn" bằng mô phỏng quỹ theo bảng, hạn góp xong, mức góp và lãi đang gõ.
    function formHint({date,plan,rate,hint}){
      const goal=formGoal;if(!goal?.breakdown||String(ctx.state.goalModal?.id)!==String(goal.id))return false;
      let result;try{result=GOALS.breakdownPlan(GOALS.cleanBreakdown(goal.breakdown),{today:today(),growth:growth(),annualRate:rate,current:goal.view.current,monthlyPlan:plan,fundBy:date||null})}catch{return false}
      if(!result.future.count){hint.textContent='Các khoản chi trong bảng đều đã qua.';return true}
      const late=date&&date.slice(0,7)>=result.lastMonth,until=result.fundBy?`tới ${monthText(result.fundBy)} (sau đó quỹ tự chi tới ${monthText(result.lastMonth)})`:`tới lần chi cuối ${monthText(result.lastMonth)}`;
      let text=late&&date.slice(0,7)>result.lastMonth?`Hạn muộn nhất là lần chi cuối ${monthText(result.lastMonth)}. `:'';
      text+=result.fundByPassed?`Hạn góp xong đã qua.`:result.required===0?`Không cần góp thêm: ${money(goal.view.current)} đang có${rate?`, đầu tư ${pctText(rate)}/năm,`:''} đủ cho mọi khoản chi.`
        :`Theo bảng bóc tách: cần góp ${result.steps.length>1?stepsText(result.steps):`${money(result.required)}/tháng ${until}`} để không lần chi nào thiếu tiền (đang có ${money(goal.view.current)}${rate?`, đầu tư ${pctText(rate)}/năm`:', chưa tính lãi'}).`;
      if(plan>0&&result.plan)text+=` Với ${money(plan)}/tháng: ${result.plan.ok?'đủ':`thiếu từ ${monthText(result.plan.firstShort?.month)}, tổng thiếu khoảng ${money(result.plan.short)}`}.`;
      hint.textContent=text;return true;
    }

    return {formLocked:()=>Boolean(formGoal?.breakdown),formHint,metrics,extraMetrics,whatIf,sectionHtml,afterRender,cardFact,formSync,openImport,newGoal};
  }
  window.HomeWalletGoalBreakdown={create};
})();
