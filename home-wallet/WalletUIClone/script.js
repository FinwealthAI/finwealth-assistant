document.addEventListener('DOMContentLoaded', () => {
  const state = { assets: [], debts: [], savings: [], categories: [], categoryTaxonomy: [], profiles: [], session: null, currentProfileId: null, editingProfileId: null, debtReport: null, internalLoanOptions: null, reportView: 'cashflow', reportCache: {}, txns: [], monthTxns: [], previousTxns: [], previousNetWorth: null, cashflow: [], chartMonths: 6, type: 'expense', prefillAccountId: null, editingTransactionId: null, editingJournalId: null, editingTransactionTags: [], editingSavingId: null, savingView: 'active', settlingSavingId: null, settleCalc: null, settingsSection: '', pnlAccountId: null, health: null, healthCharts: {}, walletView: 'active', editingAccountId: null, editingMarkers: '', investDetailId: null, focusTxnId: null, focusTimer: null, invest: null, investModal: null, tradeContext: null, cashContext: null, budgetReport: null, budgetOptions: null, editingBudgetId: null, bills: [], billSummary: null, editingBillId: null, billOptions: null, searchResults: null, searchMeta: null, searchTimer: null, accountPage: 1, accountPageSize: 10, txnPage: 1, txnPageSize: 10, booted: false, fullLoaded: false, loadedAt: {dashboard:0,wallet:0,transactions:0,reports:0,bills:0,health:0,invest:0,settings:0} };
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = v => String(v ?? '').replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
  // Ai sửa được thiết lập dùng chung: tài khoản quản trị (owner Firefly). Nói rõ tên hồ sơ của người đó để không nhầm với "chủ" tài khoản đang đăng nhập.
  const adminText=(capital=false)=>{const name=state?.session?.adminName;const text=name?`tài khoản quản trị (${esc(name)})`:'người quản trị';return capital?text.charAt(0).toUpperCase()+text.slice(1):text};
  const money = v => `${Math.round(Number(v || 0)).toLocaleString('vi-VN')} đ`;
  // Trục tiền của biểu đồ cột thu/chi: nhãn "M" làm tròn gọn, và khi chưa có dữ liệu vẫn có thang 0–1M thay vì thang vô nghĩa
  const axisMillions=v=>Number(v)===0?'0':`${(Number(v)/1e6).toLocaleString('vi-VN',{maximumFractionDigits:2})}M`;
  const moneyAxis=values=>({beginAtZero:true,suggestedMax:values.some(v=>Number(v)>0)?undefined:1e6,ticks:{callback:axisMillions,maxTicksLimit:7}});
  const currentMonth = () => isoDate().slice(0,7);
  const formatDay = value => value ? new Date(`${value}T00:00:00`).toLocaleDateString('vi-VN') : '—';
  const INTERNAL_TAG_PREFIXES = ['wallet-ui:','homewallet-subcategory:','homewallet-scope:','homewallet-property:','homewallet-source:'];
  // Nguồn ghi: hóa đơn định kỳ tự ghi (nhận từ dấu trong ghi chú), nhập tay trên giao diện, hoặc nhập qua Claude (tag homewallet-source:ai). Giao dịch cũ chưa có dấu thì không hiện icon.
  const ORIGINS = {bill:{icon:'repeat',label:'Ghi tự động từ hóa đơn định kỳ'},manual:{icon:'keyboard',label:'Nhập tay trên Wallet UI'},ai:{icon:'sparkles',label:'Nhập qua Claude theo yêu cầu'}};
  const originFromTags = tags => { const tag=(tags||[]).map(String).find(item=>item.startsWith('homewallet-source:')); const value=tag?tag.slice('homewallet-source:'.length):''; return ORIGINS[value]?value:''; };
  const transactionOrigin = transaction => originFromTags(transaction.tags) || (/\[WALLET_BILL_RUN\]/.test(transaction.notes||'')?'bill':'');
  const originBadge = transaction => { const origin=transactionOrigin(transaction); return origin?`<span class="txn-origin origin-${origin}" title="${ORIGINS[origin].label}"><i data-lucide="${ORIGINS[origin].icon}"></i></span>`:''; };
  const userTags = tags => (tags||[]).map(String).filter(tag => !INTERNAL_TAG_PREFIXES.some(prefix => tag.startsWith(prefix)));
  // ===== Chú giải (dấu "i") cho nhóm nợ và công thức các báo cáo. Nội dung được dựng lúc hiện để luôn dùng đúng tham số đang áp dụng (số tháng, tỷ lệ, mốc). =====
  const tipContext=()=>{const health=state.health,policy=state.debtReport?.lending?.policy||{};return {window:health?.runway.window||12,flowWindow:health?.flow.window||6,threshold:health?.runway.threshold||10_000_000,min:health?.runway.min||3,target:health?.runway.target||6,rateTarget:health?.flow.target||20,exempt:(health?.flow.exemptLabels||['Đầu tư','Khấu hao','Bảo hiểm']).join(', '),warn:health?.debt.warn||30,danger:health?.debt.danger||40,l2:policy.level2Months||6,l3:policy.level3Months||12,rates:{1:0,2:0,3:1,...(policy.rates||{})},ins:state.insurance?.settings||{}}};
  const tipPct=value=>`${Math.round(Number(value||0)*100)}%`;
  const TIPS={
    'card.statement':()=>'Kỳ sao kê chốt vào ngày bạn khai báo hằng tháng; hạn trả là ngày đến hạn đầu tiên sau ngày chốt.\nDư nợ sao kê = dư nợ thẻ cuối ngày chốt (tính ngược từ số dư hiện tại), hoặc số bạn nhập từ sao kê ngân hàng.\nCòn phải trả = dư nợ sao kê − tiền chuyển vào thẻ từ sau ngày chốt. Chi tiêu mới sau ngày chốt thuộc kỳ sau nên chưa phải trả.',
    'card.fee':()=>'Phí thu mỗi năm vào ngày bạn khai báo. Nếu thẻ miễn phí khi chi đủ mức, thanh tiến độ cho thấy chi tiêu từ lần thu phí gần nhất tới hôm nay so với mức yêu cầu.\nLịch sử nhận diện theo diễn giải (“Phí thường niên”, “Hoàn phí…”) hoặc theo khoản ghi bằng nút “Ghi phí / lãi phạt”.',
    'card.reward':()=>'Ước tính từ các khoản chi từ thẻ trong từng kỳ sao kê, theo quy tắc bạn khai báo: quy tắc theo hạng mục được xét trước, quy tắc không gắn hạng mục áp dụng cho phần còn lại; hạng mục “không được hoàn” bị loại; mỗi quy tắc bị chặn ở mức tối đa mỗi kỳ; kỳ chi chưa đủ mức tối thiểu thì không có ưu đãi.\nĐây là số ước tính, số thực nhận do ngân hàng tính.',
    'card.points':()=>'Số điểm = số điểm ngân hàng báo ở lần bạn cập nhật gần nhất + điểm ước tính của các kỳ đã chốt sau đó (kỳ đang mở chưa tính). Điểm đã đổi hoặc hết hạn chỉ biết khi cập nhật lại.',
    'card.net':()=>'Chênh lệch thực tế = hoàn tiền đã ghi sổ + hoàn phí − (phí thường niên + lãi/phí phạt + phí khác) trong 365 ngày gần nhất. Dương nghĩa là thẻ đang có lợi hơn chi phí của nó.',
    'tile.runway':c=>`Tài sản nhóm 1 ÷ chi phí sinh hoạt trung bình ${c.window} tháng đã qua.\nNhóm 1 = tài khoản thanh khoản (đã trừ dư nợ thẻ tín dụng) + sổ tiết kiệm; ví đang âm không tính.\nTốt: từ ${c.target} tháng · Chú ý: từ ${c.min} tháng · dưới đó: Cần cải thiện.`,
    'tile.savings':c=>`(Thu − Chi + chi thuộc nhóm ${c.exempt}) ÷ Thu, gộp ${c.flowWindow} tháng đã qua.\nBỏ giao dịch vay/nợ và bút toán dự phòng; tháng không có thu nhập không tính.\nTốt: từ ${c.rateTarget}% · Chú ý: từ 0% · dưới 0%: Cần cải thiện.`,
    'tile.cashflow':()=>'Thu − Chi trong tháng hiện tại (bỏ vay/nợ và bút toán dự phòng). Tháng chưa kết thúc nên số còn thay đổi.\nTốt khi không âm, Chú ý khi âm.',
    'tile.living':c=>`Chi thuộc nhóm “Chi phí sinh hoạt” trong tháng này (phân nhóm hạng mục ở Cài đặt).\nSo với mức trung bình ${c.window} tháng trước, quy theo số ngày đã qua của tháng: Tốt khi không quá 105%, Chú ý đến 120%, trên đó là Cần cải thiện.`,
    'tile.networth':()=>'Tổng số dư các tài khoản đang hoạt động: tiền, tiết kiệm, đầu tư, tài sản khác và cho vay (đã trừ dự phòng khó đòi) − nợ vay − dư nợ thẻ tín dụng.\nTốt khi không thấp hơn cuối tháng cách đây 12 tháng.',
    'tile.debt':c=>`Dư nợ vay + dư nợ thẻ tín dụng theo số dư hiện tại.\nĐánh giá theo Trả nợ ÷ thu nhập tháng (trung bình ${c.flowWindow} tháng): Tốt dưới ${c.warn}%, Chú ý từ ${c.warn}%, Cần cải thiện từ ${c.danger}%.`,
    'tile.invest':()=>'Vàng và ngoại tệ định giá theo giá thị trường (cập nhật tối đa 1 lần/ngày); chứng khoán, bất động sản theo số dư sổ sách.\nLãi/lỗ chưa chốt = giá trị hiện tại − giá vốn bình quân của vàng và ngoại tệ.',
    'ins.planned':()=>'Tổng phí các kỳ bắt buộc hoặc tái tục đến hạn trong 12 tháng tới mà chưa có giao dịch đóng phí được gán (kể cả kỳ đang trong ân hạn).\nHợp đồng đã sang giai đoạn đóng linh hoạt, đã kết thúc hoặc không có kỳ cố định thì không tính.',
    'ins.last12':()=>'Tổng phí và khoản đóng thêm đã gán vào hợp đồng trong 365 ngày qua. Bản sao ở hồ sơ kia (loại “không tính”) bị bỏ để không tính đôi.',
    'ins.value':()=>'Giá trị tài khoản hợp đồng theo bản sao kê gần nhất của công ty bảo hiểm (chỉ cộng hợp đồng đang hiệu lực).\nChỉ để theo dõi: bạn không có kế hoạch rút nên số này không được tính vào tài sản ròng.',
    'ins.paid':()=>'Tổng phí và khoản đóng thêm đã gán vào hợp đồng (không gồm bản sao ở hồ sơ kia và các khoản “chi phí công ty đã trừ”).\nKhoản nộp từ ngày sao kê trở đi chưa nằm trong số dư nên không tính vào chi phí đã bị trừ.',
    'ins.fees':()=>'Chi phí công ty đã trừ = tiền đã đóng (trước ngày sao kê) − tiền đã rút − số dư hiện tại. Gồm phí ban đầu, phí bảo hiểm rủi ro, phí quản lý hợp đồng, phí quỹ và phí các sản phẩm bán kèm; đã cộng trừ cả lãi đầu tư nên là số ròng.\nChi phí/năm = chi phí ÷ số năm từ ngày hiệu lực đến ngày sao kê.',
    'ins.recon':()=>'So khớp số tiền đã đóng với cách ghi sổ trong Firefly: phần đã ghi chi phí (phí gán vào hợp đồng bằng giao dịch chi, cộng các khoản ghi chi phí từ tài khoản “bảo hiểm”) và phần còn nằm trong tài khoản “bảo hiểm”. Hai phần cộng lại phải bằng số đã đóng; dư ra nghĩa là một khoản đang bị tính hai lần.',
    'ins.booked':()=>'Giá vốn ghi sổ = số dư đầu kỳ + giao dịch đã gán chuyển vào tài khoản Firefly của hợp đồng − giao dịch đã gán chuyển ra khỏi tài khoản đó.\nPhí chi thẳng từ ngân hàng, không qua tài khoản bảo hiểm, không làm tăng giá vốn.',
    'ins.cover':c=>`Dự báo bằng cách trừ dần khấu trừ hàng tháng khỏi giá trị tài khoản theo sao kê mới nhất: chi phí bảo hiểm rủi ro theo tuổi (bảng minh họa, hiệu chỉnh theo “khấu trừ trong năm” nếu sao kê có) + phí quản lý, rồi cộng lãi giả định mỗi tháng.\nHết giá trị thì hợp đồng mất hiệu lực sau thời gian ân hạn.\nĐỏ khi dưới ${c.ins.coverDangerYears??1} năm, vàng khi dưới ${c.ins.coverWarnYears??3} năm. Chỉ là ước tính, không phải cam kết của công ty bảo hiểm.`,
    'ins.attention':c=>`Nhắc kỳ phí sắp đến hạn (từ ${c.ins.reminderDays?.[0]??30} ngày trước), kỳ đang trong ân hạn, kỳ bắt buộc chưa gán giao dịch, sao kê quá ${c.ins.staleMonths??13} tháng và dự báo sắp hết giá trị tài khoản.`,
    'ins.phase':()=>'Hợp đồng liên kết thường bắt buộc đóng phí vài năm đầu, sau đó đóng linh hoạt: còn giá trị tài khoản là còn bảo vệ.\nGiai đoạn bắt buộc: app nhắc từng kỳ. Giai đoạn linh hoạt: chỉ cảnh báo theo thời gian còn bảo vệ.',
    'soc.about':()=>'Bảo hiểm xã hội bắt buộc (khu vực doanh nghiệp). Chỉ để xem: app tính từ ngày sinh, giới tính và các mốc mức lương đóng bạn nhập, không đọc hay ghi giao dịch Firefly, không tính vào thu chi, tiết kiệm hay tài sản.\nSố liệu chính thức là của cơ quan BHXH (VssID); đây là ước tính để lên kế hoạch.',
    'soc.eligible':()=>'Cần cả hai điều kiện: đủ tuổi nghỉ hưu (nam 62, nữ 60 sau lộ trình) và đủ 15 năm đóng BHXH (Luật BHXH 2024, từ 01/07/2025). Đóng chưa đủ 15 năm thì không có lương hưu hằng tháng, trừ khi đóng thêm (kể cả BHXH tự nguyện).\nSố tháng đã đóng tính các tháng đã kết thúc, giả định đóng liên tục từ mốc đầu tiên.',
    'soc.start':()=>'Nghỉ hưu vào cuối tháng đủ tuổi, lương hưu được hưởng từ ngày đầu tháng liền sau. Nếu lúc đó chưa đủ 15 năm đóng thì ngày hưởng dời đến tháng sau khi đủ số năm.',
    'soc.pension':()=>'Lương hưu = tỷ lệ hưởng × mức bình quân tiền lương đóng BHXH của toàn bộ thời gian đóng.\nMỗi tháng lương đóng được nhân hệ số trượt giá để quy về giá hôm nay, các tháng sau coi như hệ số 1, nên kết quả là sức mua theo giá hôm nay, không phải số danh nghĩa năm nghỉ hưu. Lương hưu còn được điều chỉnh hằng năm sau khi nghỉ.\nTỷ lệ hưởng (nam): 40% ở 15 năm, 45% ở 20 năm, rồi +2% mỗi năm, tối đa 75% (đạt ở 35 năm). Nữ: 45% ở 15 năm, +2% mỗi năm, tối đa 75% (30 năm). Số tháng lẻ 1–6 tính nửa năm, 7–11 tính một năm.',
    'soc.contribution':()=>'Mức đóng hằng tháng = mức lương đóng × tỷ lệ theo luật (người lao động 10,5%: BHXH 8%, BHYT 1,5%, BHTN 1%; công ty 21,5%). Lương đóng bị chặn ở trần 20 lần lương cơ sở.\nTổng đã đóng đến nay tính ở tỷ lệ hiện hành cho cả các năm trước nên chỉ là ước tính.',
    'ins.coverage':()=>'Cộng các quyền lợi chính (dấu ★) của những hợp đồng đang hiệu lực, theo từng người và từng nhóm. Quyền lợi của trẻ dưới 4 tuổi bảo hiểm đã nhân hệ số chi trả hiện tại.\nĐây là mức tối thiểu theo hợp đồng (số tiền bảo hiểm), chưa cộng giá trị tài khoản và không gồm quyền lợi đang trong thời gian chờ.',
    'ins.benefits':()=>'Mỗi dòng là một quyền lợi trong hợp đồng: số tiền, cách tính, điều kiện, thời gian chờ và giới hạn số lần.\n“Đã dùng” để theo dõi quyền lợi chỉ chi trả một vài lần (ví dụ tối đa 2 bệnh hiểm nghèo). Thời gian chờ tính từ ngày hiệu lực hợp đồng. Số tiền chỉ để theo dõi, quyết định chi trả thuộc công ty bảo hiểm theo điều khoản hợp đồng.',
    'ins.reconcile':()=>'Số dư tài khoản trong Firefly so với tổng giá vốn ghi sổ của các hợp đồng dùng tài khoản đó. Lệch nghĩa là còn giao dịch chưa gán hoặc số dư đầu kỳ chưa khai.',
    'tile.budget':()=>'Đã chi ÷ tổng hạn mức các ngân sách của tháng này.\nCần cải thiện khi vượt 100%; Chú ý khi cao hơn tiến độ ngày của tháng quá 10 điểm %.',
    'flow.income':()=>'Tổng số tiền thu trong kỳ đang lọc, bỏ giao dịch vay/nợ và bút toán dự phòng.',
    'flow.expense':()=>'Tổng số tiền chi trong kỳ đang lọc, bỏ giao dịch vay/nợ và bút toán dự phòng.',
    'flow.net':()=>'Tổng thu − Tổng chi trong kỳ đang lọc.',
    'flow.rate':c=>`(Thu − Chi + chi thuộc nhóm ${c.exempt}) ÷ Thu của kỳ đang lọc. Mốc tốt: từ ${c.rateTarget}%.\nChi vào các nhóm đó là chuyển tiền sang tài sản hoặc chi phí không bằng tiền nên không bị trừ.`,
    'flow.chart':()=>'Thu và chi từng tháng trong 12 tháng gần nhất, không phụ thuộc bộ lọc thời gian.',
    'flow.rateChart':c=>`Mỗi cột = (Thu − Chi + chi nhóm ${c.exempt}) ÷ Thu của tháng, cắt ở ±100%. Cột xanh đạt mốc ${c.rateTarget}%.`,
    'flow.table':()=>'Chi sinh hoạt = chi thuộc nhóm “Chi phí sinh hoạt”.\nDòng tiền ròng = Thu − Chi. Tỷ lệ tiết kiệm tính như công thức ở thẻ Tỷ lệ tiết kiệm.',
    'expense.groups':c=>`Mỗi hạng mục chi thuộc đúng một nhóm (đổi ở Cài đặt). Chỉ nhóm “Chi phí sinh hoạt” được tính là chi phí sinh hoạt.\nChi thuộc nhóm ${c.exempt} không bị trừ khi tính tỷ lệ tiết kiệm.`,
    'runway.living':c=>`Chi phí sinh hoạt TB = chi thường xuyên bình quân + chi lớn một lần bình quân, cùng ${c.window} tháng đã qua (không tính tháng hiện tại; chưa đủ ${c.window} tháng dữ liệu thì chia theo số tháng có dữ liệu).\nChi lớn một lần: khoản chi sinh hoạt từ ${money(c.threshold)} trở lên hoặc khớp từ khóa một lần/năm (theo thiết lập Ngân sách nhóm), trừ hạng mục luôn tính tháng. Hạng mục con gộp về hạng mục cha.`,
    'runway.tier1':()=>'Nhóm 1 = tài khoản thanh khoản (tiền mặt, ngân hàng, ví, quỹ riêng; đã trừ dư nợ thẻ tín dụng) + sổ tiết kiệm.\nSố tháng = Nhóm 1 ÷ chi phí sinh hoạt TB. Ví đang âm không tính.',
    'runway.tier2':()=>'Nhóm 2 = Nhóm 1 + tài khoản đầu tư: vàng, ngoại tệ theo giá thị trường; chứng khoán, bất động sản theo số dư.',
    'runway.tier3':()=>'Nhóm 3 = Nhóm 2 + tài sản khác (bảo hiểm, xe…) + cho vay (đã trừ dự phòng khó đòi) − nợ vay.\nĐây là toàn bộ tài sản ròng quy ra số tháng chi tiêu.',
    'runway.chart':c=>`Điểm đặc: số liệu máy chủ đã chụp đúng ngày. Điểm rỗng: ước tính suy ngược từ giao dịch.\nMỗi điểm = tài sản lúc đó ÷ chi sinh hoạt TB ${c.window} tháng kết thúc ở tháng đó.`,
    'net.chart':()=>'Tài sản ròng cuối mỗi tháng, suy ngược từ số dư hiện tại bằng cách hoàn tác các giao dịch sau mốc đó. Cột chồng cho thấy từng loại tài sản; nợ và ví đang âm nằm phía dưới mốc 0. Đường đen là tài sản ròng (tổng các cột).',
    'net.composition':()=>'Theo số dư sổ sách trong Firefly. Cho vay hiển thị thuần: đã trừ dự phòng phải thu khó đòi. Ví đang âm không tính là nợ.',
    'debt.total':()=>'Dư nợ vay + dư nợ thẻ tín dụng theo số dư hiện tại.',
    'debt.toAssets':()=>'Tổng nợ phải trả ÷ tổng tài sản (cho vay đã trừ dự phòng khó đòi).',
    'debt.toIncome':()=>'Tổng nợ phải trả ÷ tổng thu nhập 12 tháng đã qua (bỏ vay/nợ).',
    'debt.service':c=>`Trả nợ trung bình mỗi tháng ÷ thu nhập trung bình mỗi tháng, trong ${c.flowWindow} tháng đã qua. Trả nợ = chi hạng mục “Trả nợ”.\nNên dưới ${c.warn}%; từ ${c.danger}% là nguy hiểm.`,
    'debt.groups':c=>`Phân nhóm cho vay theo tuổi nợ, tính cho từng lần cho vay (không theo cả khách nợ). Thu nợ được trừ vào lần cho vay cũ nhất trước (FIFO).\n• Nhóm 1 · Thu hồi được: chưa quá ${c.l2} tháng, dự phòng ${tipPct(c.rates[1])}\n• Nhóm 2 · Khó thu hồi: quá ${c.l2} đến ${c.l3} tháng, dự phòng ${tipPct(c.rates[2])}\n• Nhóm 3 · Rất khó thu hồi: quá ${c.l3} tháng, dự phòng ${tipPct(c.rates[3])}\n• Nhóm 5 · Không thể thu hồi: chỉ do bạn chọn thủ công cho cả khách nợ, dự phòng ${tipPct(c.rates[5])}`,
    'debt.group1':c=>`Nhóm 1 · Thu hồi được: lần cho vay chưa quá ${c.l2} tháng. Dự phòng ${tipPct(c.rates[1])}.`,
    'debt.group2':c=>`Nhóm 2 · Khó thu hồi: lần cho vay quá ${c.l2} tháng nhưng chưa quá ${c.l3} tháng. Dự phòng ${tipPct(c.rates[2])}.`,
    'debt.group5':c=>`Nhóm 5 · Không thể thu hồi: bạn chọn thủ công cho một khách nợ (không tự suy ra từ tuổi nợ). Dự phòng ${tipPct(c.rates[5])}: giá trị khoản này trừ hết khỏi tài sản; khoản nợ vẫn còn trong sổ và nếu sau này thu được thì hoàn nhập dự phòng. Khách nợ nhóm 5 hiện ở mục riêng "Không thể thu hồi" bên dưới danh sách cho vay.`,
    'debt.group3':c=>`Nhóm 3 · Rất khó thu hồi: lần cho vay quá ${c.l3} tháng. Dự phòng ${tipPct(c.rates[3])}: giá trị khoản này được trừ khỏi tài sản, nhưng khoản nợ vẫn còn và vẫn đòi; thu được thì hoàn nhập dự phòng.`,
    'debt.override':()=>'Mặc định “Tự động” theo tuổi nợ. Chọn một nhóm cụ thể là ghi đè thủ công cho cả khách nợ, có hiệu lực từ hôm nay.\nDùng khi biết rõ khả năng trả (đã hẹn lịch trả, mất liên lạc…).',
    'debt.donut':()=>'Cơ cấu phải thu hiện tại theo nhóm tuổi nợ. Nhóm không còn số dư thì không hiển thị.',
    'debt.trend':()=>'Phải thu cuối mỗi tháng chia theo nhóm tuổi nợ tại ngày đó (tính lại theo quy tắc hiện hành), cùng đường dự phòng đã ghi sổ đến ngày đó.',
    'debt.waterfall':()=>'Phải thu gốc được chia thành giá trị thuần (tính vào tài sản) và dự phòng. Phần gạch chéo là dự phòng cần lập thêm nhưng chưa ghi sổ.',
    'debt.gross':()=>'Tổng số các khách nợ còn nợ bạn theo sổ, chưa trừ dự phòng. Khoản này vẫn được đòi bình thường.',
    'debt.required':c=>`Σ (số tiền còn nợ của từng lần cho vay × tỷ lệ dự phòng của nhóm).\nTỷ lệ: nhóm 1 ${tipPct(c.rates[1])}, nhóm 2 ${tipPct(c.rates[2])}, nhóm 3 ${tipPct(c.rates[3])}, nhóm 5 ${tipPct(c.rates[5])}.`,
    'debt.booked':()=>'Số dư tài khoản “Dự phòng phải thu khó đòi” trong Firefly (đã trích lập − đã hoàn nhập). Đây là ước tính tổn thất, không phải tiền để dành: không có tài khoản tiền nào bị trừ.\nApp tự cân lại cho bằng số cần lập: lần cho vay quá hạn thì trích lập thêm, thu được nợ thì hoàn nhập. Bút toán không tính vào thu/chi.',
    'debt.net':()=>'Phải thu gốc − dự phòng đã ghi sổ. Đây là số cho vay được tính vào tài sản ròng, số tháng sống được và tỷ lệ nợ/tài sản.',
    'inv.value':()=>'Vàng, ngoại tệ theo giá thị trường; chứng khoán, bất động sản theo số dư sổ sách; sổ tiết kiệm theo tiền gốc.',
    'inv.yield':()=>'Tiết kiệm: lãi suất bình quân gia quyền theo gốc các sổ.\nChứng khoán: lãi/lỗ đã hạch toán trong năm ÷ số dư bình quân năm.\nVàng, ngoại tệ: (giá trị hiện tại − giá vốn) ÷ giá vốn, chưa chốt.\nBất động sản: chưa có lợi suất đến khi hạch toán bán.',
    'budget.limit':()=>'Tổng hạn mức của các ngân sách trong tháng đang chọn.',
    'budget.spent':()=>'Tổng chi thuộc các ngân sách trong tháng đang chọn.',
    'budget.left':()=>'Tổng hạn mức − đã chi.',
    'budget.unbudgeted':()=>'Số ghi chép chi trong tháng chưa gán ngân sách nào.'
  };
  const tip=key=>`<span class="info-tip" tabindex="0" role="button" aria-label="Giải thích" data-tip-key="${key}">i</span>`;
  const attachStaticTips=()=>$$('[data-tip-for]').forEach(node=>{if(!node.querySelector('.info-tip'))node.insertAdjacentHTML('beforeend',tip(node.dataset.tipFor))});
  const tipPop=document.createElement('div');tipPop.className='tip-pop';tipPop.setAttribute('role','tooltip');tipPop.hidden=true;document.body.appendChild(tipPop);
  let tipTarget=null;
  function hideTip(){tipTarget=null;tipPop.hidden=true}
  function showTip(target){
    const render=TIPS[target.dataset.tipKey];if(!render)return;
    tipTarget=target;tipPop.textContent=render(tipContext());tipPop.hidden=false;
    const rect=target.getBoundingClientRect(),margin=10,width=tipPop.offsetWidth,height=tipPop.offsetHeight;
    let top=rect.bottom+8;if(top+height>window.innerHeight-margin)top=Math.max(margin,rect.top-height-8);
    tipPop.style.left=`${Math.min(Math.max(margin,rect.left+rect.width/2-width/2),window.innerWidth-width-margin)}px`;tipPop.style.top=`${top}px`;
  }
  document.addEventListener('mouseover',event=>{const target=event.target.closest?.('.info-tip');if(target)showTip(target)});
  document.addEventListener('mouseout',event=>{const target=event.target.closest?.('.info-tip');if(target&&!target.contains(event.relatedTarget))hideTip()});
  document.addEventListener('focusin',event=>{const target=event.target.closest?.('.info-tip');if(target)showTip(target)});
  document.addEventListener('focusout',event=>{if(event.target.closest?.('.info-tip'))hideTip()});
  // Bắt ở pha capture để bấm vào dấu "i" trong một thẻ bấm được (vd. thẻ chỉ số) không kích hoạt thẻ đó; trên điện thoại bấm để mở/đóng.
  document.addEventListener('click',event=>{const target=event.target.closest?.('.info-tip');if(!target){hideTip();return}event.preventDefault();event.stopPropagation();tipTarget===target?hideTip():showTip(target)},true);
  document.addEventListener('keydown',event=>{if(event.key==='Escape')hideTip();const target=event.target.closest?.('.info-tip');if(target&&(event.key==='Enter'||event.key===' ')){event.preventDefault();tipTarget===target?hideTip():showTip(target)}});
  window.addEventListener('scroll',hideTip,true);
  const padDatePart=value=>String(value).padStart(2,'0');
  // Ngày theo giờ máy (VN); toISOString() là UTC nên trước 7h sáng sẽ bị lùi một ngày.
  const isoDate=(date=new Date())=>`${date.getFullYear()}-${padDatePart(date.getMonth()+1)}-${padDatePart(date.getDate())}`;
  function formatVietnamDateTime(value){const date=value instanceof Date?value:new Date(value);if(Number.isNaN(date.getTime()))return '';return `${padDatePart(date.getDate())}/${padDatePart(date.getMonth()+1)}/${date.getFullYear()} ${padDatePart(date.getHours())}:${padDatePart(date.getMinutes())}`}
  function formatDateTimeLocal(date){return `${date.getFullYear()}-${padDatePart(date.getMonth()+1)}-${padDatePart(date.getDate())}T${padDatePart(date.getHours())}:${padDatePart(date.getMinutes())}`}
  function parseVietnamDateTime(value){const match=String(value||'').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})$/);if(!match)return null;const [,day,month,year,hour,minute]=match.map(Number),date=new Date(year,month-1,day,hour,minute);if(date.getFullYear()!==year||date.getMonth()!==month-1||date.getDate()!==day||date.getHours()!==hour||date.getMinutes()!==minute)return null;return {iso:`${year}-${padDatePart(month)}-${padDatePart(day)}T${padDatePart(hour)}:${padDatePart(minute)}`,display:`${padDatePart(day)}/${padDatePart(month)}/${year} ${padDatePart(hour)}:${padDatePart(minute)}`}}
  const configs = {
    expense: { source:'asset', destination:'fixed', destinationName:'chi tiêu khác', sl:'Tài khoản chi', hint:'Tài khoản đích cố định: chi tiêu khác' },
    income: { source:'fixed', sourceName:'Thu nhập khác', destination:'asset', dl:'Tài khoản nhận', hint:'Tài khoản nguồn cố định: Thu nhập khác' },
    transfer: { source:'asset', destination:'asset', sl:'Tài khoản nguồn', dl:'Tài khoản đích' },
    lend: { source:'asset', destination:'debt', sl:'Tài khoản cho vay', dl:'Tài khoản nợ phải thu' },
    borrow: { source:'debt', destination:'asset', sl:'Khoản đi vay', dl:'Tài khoản nhận tiền' },
    collect: { source:'debt', destination:'asset', sl:'Khoản nợ cần thu', dl:'Tài khoản nhận tiền' },
    repay: { source:'asset', destination:'debt', sl:'Tài khoản trả tiền', dl:'Khoản nợ cần trả' }
  };

  // Thanh tải mỏng trên cùng (#loadBar): hiện khi có yêu cầu dữ liệu chạy quá 200 ms (đổi trang, mở báo cáo, lưu…), để biết app đang làm việc.
  // Mọi lần lấy dữ liệu đều qua api() (kể cả goals/gift-book/goal-breakdown được truyền api), trừ luồng chat cố vấn đã có hiệu ứng riêng.
  const loadBar={busy:0,timer:null};
  function loadBarStart(){if(loadBar.busy++===0){clearTimeout(loadBar.timer);loadBar.timer=setTimeout(()=>$('#loadBar')?.classList.add('on'),200)}}
  function loadBarEnd(){loadBar.busy=Math.max(0,loadBar.busy-1);if(loadBar.busy)return;clearTimeout(loadBar.timer);$('#loadBar')?.classList.remove('on')}
  // Màn hình khởi động (#bootSplash trong index.html): mờ dần khi dữ liệu trang đầu đã về.
  function bootDone(){const splash=$('#bootSplash');if(!splash||splash.classList.contains('done'))return;splash.classList.add('done');setTimeout(()=>splash.remove(),400)}
  async function api(path, options = {}) {
    loadBarStart();
    try {
      const response = await fetch(`/api${path}`, { ...options, headers:{'Content-Type':'application/json', ...(options.headers || {})} });
      const body = await response.json().catch(() => ({}));
      if (response.status === 401 && body.code === 'unauthenticated') { location.reload(); throw new Error('Phiên đăng nhập đã hết hạn.'); }
      if (!response.ok) throw new Error(body.message || body.error || `Firefly HTTP ${response.status}`);
      return body;
    } finally { loadBarEnd(); }
  }
  function invalidateLoaded(){state.fullLoaded=false;for(const key of Object.keys(state.loadedAt))state.loadedAt[key]=0;state.reportCache={};state.internalLoanOptions=null}
  function toast(message, error = false) {
    let node = $('#apiToast');
    if (!node) { node = document.createElement('div'); node.id = 'apiToast'; document.body.appendChild(node); }
    node.className = `api-toast ${error ? 'error' : 'success'} show`; node.textContent = message;
    clearTimeout(node.timer); node.timer = setTimeout(() => node.classList.remove('show'), 3500);
  }
  const profileInitials=name=>String(name||'FF').trim().split(/\s+/).slice(0,2).map(part=>part[0]?.toUpperCase()||'').join('');
  function renderProfiles(){const current=state.profiles.find(item=>item.id===state.currentProfileId)||state.profiles[0],name=current?.name||'Firefly';$('#currentProfileName').textContent=name;document.body.classList.toggle('group-readonly',Boolean(current?.group||current?.shared));document.body.classList.toggle('not-owner',Boolean(state.session&&!state.session.owner));document.body.classList.toggle('profile-common',Boolean(current?.common));document.body.classList.toggle('profile-fund',Boolean(current?.fund));$('#openFund').hidden=!current||current.group||!state.profiles.some(item=>!item.group&&(current.fund?item.id===current.fundOwner:item.fund&&item.fundOwner===current.id));const capitalView=Boolean(current?.common||(current?.group&&current.hasCommon));document.body.classList.toggle('capital-report',capitalView);$$('#reportViewSelect option').forEach(option=>{if(option.value==='capital')option.hidden=!capitalView});$('#currentProfileInitials').textContent=profileInitials(name);$('#navProfileInitials').textContent=profileInitials(name);$('#navProfileName').textContent=name;$('#profileList').innerHTML=state.profiles.map(item=>`<div class="profile-item-row"><button class="profile-item ${item.id===state.currentProfileId?'active':''}" data-select-profile="${item.id}"><span class="profile-item-avatar">${esc(profileInitials(item.name))}</span><span class="profile-item-name">${esc(item.name)}</span>${item.group?'<span class="profile-group-tag" title="Gộp dữ liệu các hồ sơ thành viên, chỉ để xem">Tổng hợp</span>':''}${item.shared?'<span class="profile-group-tag" title="Hồ sơ của thành viên khác trong nhóm, chỉ để xem">Chỉ xem</span>':''}${item.id===state.currentProfileId?'<i data-lucide="check"></i>':''}</button>${state.session?.owner&&!item.group?`<button class="profile-edit-btn" data-edit-profile="${item.id}" title="Chỉnh sửa kết nối"><i data-lucide="pencil"></i></button>`:''}</div>`).join('')||'<div class="profile-loading">Chưa có kết nối.</div>';$('#openAddProfile').hidden=!state.session?.owner;$('#sessionEmail').textContent=state.session?.email||'';lucide.createIcons()}
  // Một lần tải hồ sơ dùng chung cho mọi nơi gọi: các màn hình mở thẳng từ địa chỉ (#reports-budget) cần biết hồ sơ đang xem có phải nhóm hay không trước khi chọn API.
  let profilesInflight=null;
  function loadProfiles(){if(!profilesInflight)profilesInflight=loadProfilesNow().finally(()=>{profilesInflight=null});return profilesInflight}
  async function loadProfilesNow(){try{const [result,me]=await Promise.all([api('/profiles'),api('/auth/me')]);state.session=me.data;state.profiles=result.data.profiles;state.currentProfileId=result.data.currentId;renderProfiles()}catch(error){toast(`Không tải được hồ sơ kết nối: ${error.message}`,true)}}
  async function switchProfile(id){if(!id||id===state.currentProfileId)return $('#profileMenu').classList.remove('open');try{await api('/profiles/select',{method:'POST',body:JSON.stringify({id})});location.reload()}catch(error){toast(error.message,true)}}
  function options(select, accounts) {
    select.innerHTML = '<option value="">Chọn tài khoản</option>' + accounts.map(a => `<option value="${a.id}">${esc(a.name)} (${money(a.balance)})</option>`).join('');
  }
  function renderTransactionAccountOptions(){const select=$('#txnAccountFilter'),current=select.value,opt=(a,tag='')=>`<option value="${a.id}">${esc(a.name)}${tag}</option>`,group=(label,items)=>items.length?`<optgroup label="${label}">${items.join('')}</optgroup>`:'',visible=state.assets.filter(a=>a.active),hiddenAssets=state.assets.filter(a=>!a.active),activeDebts=state.debts.filter(a=>a.active),hiddenDebts=state.debts.filter(a=>!a.active);select.innerHTML='<option value="">Tất cả</option>'+group('Tài khoản tài sản',visible.map(a=>opt(a)))+group('Tài khoản nợ',activeDebts.map(a=>opt(a)))+group('Tài khoản đã ẩn',[...hiddenAssets.map(a=>opt(a)),...hiddenDebts.map(a=>opt(a,' (nợ)'))]);if([...select.options].some(option=>option.value===current))select.value=current}
  const categoryIcon=name=>{const meta=categoryIconMeta(name);return `<span class="cat-icon tone-${meta.tone}">${iconTag(meta)}</span>`};
  const CATEGORY_ICON_RULES=[
    [/cà phê|cafe|coffee/,'coffee','food'],
    [/đi chợ|siêu thị|thực phẩm|grocery/,'shopping-basket','food'],
    [/nước uống|đồ uống|bia|rượu/,'cup-soda','food'],
    [/ăn |ăn$|ăn tiệm|ăn tối|ăn uống|nhà hàng|quán|nhậu|food/,'utensils-crossed','food'],
    [/bảo hiểm xe/,'shield-check','transport'],
    [/xăng|dầu xe|fuel/,'fuel','transport'],
    [/taxi|grab|thuê xe|xe ôm/,'car','transport'],
    [/gửi xe|đỗ xe|parking/,'square-parking','transport'],
    [/sửa chữa.*xe|bảo dưỡng|rửa xe/,'wrench','transport'],
    [/máy bay|vé máy bay/,'plane','fun'],
    [/tàu|vé xe|đường bộ|cầu đường/,'train-front','transport'],
    [/đi lại|xe|giao thông|transport/,'car','transport'],
    [/internet|wifi|mạng/,'wifi','utility'],
    [/điện thoại|mobile|sim/,'smartphone','utility'],
    [/truyền hình|netflix|tivi/,'tv','utility'],
    [/giặt|ủi|giặc/,'washing-machine','utility'],
    [/điện/,'zap','utility'],
    [/nước|water/,'droplets','utility'],
    [/dịch vụ sinh hoạt|sinh hoạt|chung cư/,'zap','utility'],
    [/thuê nhà|tiền nhà|mua nhà|nhà cửa|sửa chữa nhà/,'house','home'],
    [/đồ đạc|đồ dùng|nội thất|sửa chửa/,'hammer','home'],
    [/khám|bệnh|bác sĩ|y tế|hospital/,'stethoscope','health'],
    [/thuốc|pharma/,'pill','health'],
    [/thể thao|gym|sport/,'dumbbell','health'],
    [/spa|massage|làm đẹp|mỹ phẩm/,'sparkles','health'],
    [/hớt tóc|cắt tóc/,'scissors','health'],
    [/sức khỏe|health/,'heart-pulse','health'],
    [/học phí|học hành|giáo dục|trường|khuyến học/,'graduation-cap','edu'],
    [/sách|book/,'book-open','edu'],
    [/sữa|milk/,'milk','family'],
    [/đồ chơi|toy/,'blocks','family'],
    [/con cái|baby|trẻ em/,'baby','family'],
    [/thú cưng|pet|chó|mèo/,'paw-print','family'],
    [/quần áo|trang phục|thời trang/,'shirt','style'],
    [/giày|giầy|dép/,'footprints','style'],
    [/phụ kiện|đồng hồ|trang sức/,'watch','style'],
    [/mua sắm|shopping/,'shopping-bag','style'],
    [/du lịch|travel|tour/,'plane','fun'],
    [/phim|ca nhạc|music|nhạc/,'film','fun'],
    [/vui chơi|giải trí|game|hưởng thụ/,'gamepad-2','fun'],
    [/cưới|wedding/,'heart','social'],
    [/ma chay|tang lễ|thờ cúng|cúng/,'church','social'],
    [/biếu|tặng|quà|gift/,'gift','social'],
    [/thăm hỏi|hiếu hỉ|big family/,'heart-handshake','social'],
    [/giao lưu|quan hệ|bạn bè/,'users','social'],
    [/từ thiện|tư thiện|pay it forward|thiện nguyện/,'hand-heart','social'],
    [/tình yêu|tình phí|người yêu/,'heart','family'],
    [/thu nợ/,'hand-coins','income'],
    [/lương|salary/,'banknote','income'],
    [/thưởng|bonus/,'award','income'],
    [/hoàn tiền|refund|được cho|được tặng/,'undo-2','income'],
    [/lãi|tiết kiệm|quỹ/,'piggy-bank','income'],
    [/thu nhập|income/,'banknote','income'],
    [/thua lỗ|mất tiền|lỗ$/,'trending-down','debt'],
    [/đầu tư|chứng khoán|cổ phiếu|forex|phái sinh|trái phiếu|start ?up/,'trending-up','invest'],
    [/vàng|ngoại tệ|gold/,'coins','invest'],
    [/cho vay/,'hand-coins','debt'],
    [/đi vay/,'arrow-down-to-line','debt'],
    [/trả nợ|nợ xấu|nợ/,'arrow-up-from-line','debt'],
    [/thanh toán tín dụng|tín dụng|credit/,'credit-card','bank'],
    [/ngân hàng|bank/,'landmark','bank'],
    [/phạt|penalty/,'triangle-alert','debt'],
    [/thuế|tax/,'landmark','bank'],
    [/phí|fee/,'receipt-text','bank'],
    [/bảo hiểm/,'shield-check','health'],
    [/phát triển/,'sprout','edu'],
    [/tiêu vặt/,'wallet','other']
  ];
  const ACCOUNT_ICON_RULES=[
    [/thẻ tín dụng|tín dụng|credit/,'credit-card','bank'],
    [/ví |momo|moca|zalo ?pay|viettel ?pay|e-?wallet/,'smartphone','bank'],
    [/tiền mặt|^cash|cash /,'banknote','income'],
    [/đầu tư|phái sinh|trái phiếu|start ?up|chứng khoán|cổ phiếu/,'trending-up','invest'],
    [/tiết kiệm|quỹ/,'piggy-bank','income'],
    [/vàng|ngoại tệ|forex|\bvang\b|ngoai te/,'coins','invest'],
    [/ô tô|oto|xe máy|xe hơi/,'car-front','transport'],
    [/bất động sản|bat dong san|nhà đất/,'building-2','home'],
    [/bảo hiểm/,'shield-check','health'],
    [/khuyến học|học/,'graduation-cap','edu'],
    [/baby|con cái/,'baby','family'],
    [/cho mượn|cho vay|nợ/,'hand-coins','debt'],
    [/đối soát|reconcil/,'scale','other'],
    [/bank|ngân hàng|vib|vpb|vcb|vietcom|techcom|tcb|acb|bidv|agri|sacom|standar|woori|shinhan|hsbc|ocb|scb|tpbank|^tk /,'landmark','bank']
  ];
  const ACCOUNT_ICON_FALLBACK={defaultAsset:['landmark','bank'],cashWalletAsset:['wallet','income'],ccAsset:['credit-card','bank'],savingAsset:['piggy-bank','income'],liabilities:['user-round','debt'],debt:['user-round','debt'],loan:['user-round','debt'],mortgage:['house','debt']};
  const DEBT_ICON_META={lend:{icon:'hand-coins',tone:'debt'},borrow:{icon:'arrow-down-to-line',tone:'debt'},collect:{icon:'hand-coins',tone:'income'},repay:{icon:'arrow-up-from-line',tone:'debt'}};
  function iconMetaFor(rules,value,fallback){const text=String(value||'').toLowerCase();for(const [pattern,icon,tone] of rules)if(pattern.test(text))return {icon,tone};return fallback}
  function categoryIconMeta(name){return iconMetaFor(CATEGORY_ICON_RULES,name,{icon:'circle-dashed',tone:'other'})}
  function accountIconMeta(account){
    const matched=iconMetaFor(ACCOUNT_ICON_RULES,account?.name,null);
    if(matched)return matched;
    const fallback=ACCOUNT_ICON_FALLBACK[account?.typeLabel]||ACCOUNT_ICON_FALLBACK.defaultAsset;
    return {icon:fallback[0],tone:fallback[1]};
  }
  function transactionIconMeta(transaction){
    const uiType=transactionUiType(transaction);
    if(DEBT_ICON_META[uiType])return DEBT_ICON_META[uiType];
    if(transaction.type==='transfer')return {icon:'arrow-left-right',tone:'bank'};
    const path=transactionCategoryPath(transaction);
    const meta=categoryIconMeta(path.subcategory||path.category);
    if(meta.tone!=='other')return meta;
    return transaction.type==='deposit'?{icon:'banknote',tone:'income'}:meta;
  }
  const iconTag=meta=>`<i data-lucide="${meta.icon}"></i>`;
  // Tài khoản gộp từ tiểu khoản (hồ sơ tổng hợp): ghi rõ từng phần đang cộng vào số dư.
  // Quỹ tách từ ví cho mục tiêu (cùng hồ sơ): ví ghi tổng như ngân hàng báo trên sao kê; quỹ ghi là phần của ví nào.
  const fundsText=account=>account?.funds?.length?`<span class="acc-parts">${esc(account.name)} ${money(account.balance)} + ${account.funds.map(fund=>`${esc(fund.name)} ${money(fund.balance)}`).join(' + ')} = <b>${money(account.bankBalance)}</b> (như sao kê ngân hàng)</span>`:account?.fundOfName?`<span class="acc-parts">Quỹ riêng tách từ ${esc(account.fundOfName)}</span>`:'';
  const partsText=account=>(account&&account.parts?.length>1?`<span class="acc-parts">Gồm ${account.parts.map(part=>`${esc(part.profileLabel||part.profileName)} ${money(part.balance)}`).join(' + ')}</span>`:'')+fundsText(account);
  // Hồ sơ tổng hợp (Cả nhà): mỗi tài khoản/giao dịch mang nhãn người sở hữu (Bích, Giang, Gia đình) để không lẫn thành phần.
  // Màu nhãn thành viên theo thứ tự gặp (không gắn với tên cụ thể): người đầu màu 1, người sau màu 2…
  const memberTone=label=>{const map=state.memberTones||(state.memberTones=new Map());if(!map.has(label))map.set(label,map.size%4+1);return map.get(label)};
  const memberChip=item=>item&&item.profileLabel?`<span class="member-chip" data-tone="${memberTone(item.profileLabel)}" title="Hồ sơ ${esc(item.profileName||'')}">${esc(item.profileLabel)}</span>`:'';
  function taxonomyChildren(parent){return state.categoryTaxonomy.find(item=>item.name===parent)?.children||[]}
  let taxonomyRequest=null;
  async function ensureCategoryTaxonomy(){if(state.categoryTaxonomy.length)return;if(!taxonomyRequest)taxonomyRequest=api('/category-taxonomy').then(result=>{state.categoryTaxonomy=result.data.categories||[]});try{await taxonomyRequest}finally{taxonomyRequest=null}}
  const DEBT_UI_TYPES=['lend','borrow','collect','repay'],DEBT_UI_LABELS={lend:'Cho vay',borrow:'Đi vay',collect:'Thu nợ',repay:'Trả nợ'};
  function isDebtMovement(transaction){return transaction.capital===true||DEBT_UI_TYPES.includes(transactionUiType(transaction))||(transaction.tags||[]).includes('homewallet-provision')}
  function transactionCategoryPath(transaction){const category=transaction.category||'Khác';if(transaction.subcategory)return {category,subcategory:transaction.subcategory};if(state.categoryTaxonomy.some(parent=>parent.name===category))return {category,subcategory:''};const parent=state.categoryTaxonomy.find(item=>item.children?.some(child=>child.name===category));return parent?{category:parent.name,subcategory:category}:{category,subcategory:''}}
  function renderSubcategories(selected=''){const select=$('#txnSubcategory');if(!select)return;const children=taxonomyChildren($('#txnCategory').value);select.disabled=!children.length;select.innerHTML=children.length?'<option value="">Không chọn hạng mục con</option>'+children.map(item=>`<option value="${esc(item.name)}">${esc(item.name)}</option>`).join(''):'<option value="">Không có hạng mục con</option>';if(selected&&children.some(item=>item.name===selected))select.value=selected}
  const categoryPlain=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').toLowerCase().trim();
  function setSelectedCategory(name,subcategory='',{syncInput=true,touched=false}={}){
    const hidden=$('#txnCategory'),search=$('#txnCategorySearch'),clear=$('#txnCategoryClear'),menu=$('#txnCategoryMenu');
    const value=String(name||'');
    if(hidden)hidden.value=value;
    if(touched)state.categoryTouched=true;
    if(syncInput&&search)search.value=value;
    if(clear)clear.hidden=!(value||search?.value);
    if(menu)menu.hidden=true;
    $$('[data-category]',$('#txnCategoryChips')).forEach(button=>button.classList.toggle('active',button.dataset.category===value));
    renderSubcategories(subcategory);
    refreshCategoryHint();
    syncGiftPersonRow();
    scheduleBudgetCheck();
  }
  function categoryComboMatches(query){
    const q=categoryPlain(query),list=state.visibleCategories||[];
    if(!q){
      return list.map(item=>{
        const children=taxonomyChildren(item.name).map(c=>c.name);
        return {category:item.name,subcategory:'',meta:children.length?children.slice(0,3).join(', '):(item.example||''),legacy:item.valid===false};
      });
    }
    const scored=[],seen=new Set();
    const push=(score,entry)=>{const key=`${entry.category}\0${entry.subcategory}`;if(seen.has(key))return;seen.add(key);scored.push({score,...entry})};
    for(const item of list){
      const pName=categoryPlain(item.name),children=taxonomyChildren(item.name);
      const childNames=children.map(c=>c.name),meta=childNames.length?childNames.slice(0,3).join(', '):(item.example||'');
      if(pName.startsWith(q))push(1,{category:item.name,subcategory:'',meta,legacy:item.valid===false});
      else if(pName.includes(q))push(3,{category:item.name,subcategory:'',meta,legacy:item.valid===false});
      for(const child of children){
        const cName=categoryPlain(child.name);
        if(cName.startsWith(q))push(2,{category:item.name,subcategory:child.name,meta:'Hạng mục con',legacy:false});
        else if(cName.includes(q))push(4,{category:item.name,subcategory:child.name,meta:'Hạng mục con',legacy:false});
      }
      if(item.example&&categoryPlain(item.example).includes(q))push(5,{category:item.name,subcategory:'',meta:item.example,legacy:item.valid===false});
    }
    return scored.sort((a,b)=>a.score-b.score||a.category.localeCompare(b.category,'vi')).slice(0,30);
  }
  function renderCategoryComboMenu(query=''){
    const menu=$('#txnCategoryMenu');if(!menu)return;
    const current=$('#txnCategory')?.value||'',matches=categoryComboMatches(query);
    if(!matches.length){
      menu.innerHTML=`<div class="gift-combo-empty"><span>Không thấy hạng mục “${esc(String(query||'').trim())}”</span></div>`;
      menu.hidden=false;return;
    }
    menu.innerHTML=matches.map((item,index)=>{
      const label=item.subcategory?`<span><b>${esc(item.category)}</b> › ${esc(item.subcategory)}</span>`:`<span>${esc(item.category)}${item.legacy?' (hạng mục cũ)':''}</span>`;
      const active=query?index===0:(item.category===current&&!item.subcategory);
      return `<button type="button" class="gift-combo-item${active?' active':''}" data-cat-pick="${esc(item.category)}" data-sub-pick="${esc(item.subcategory)}">${label}${item.meta?`<small>${esc(item.meta)}</small>`:''}</button>`;
    }).join('');
    menu.hidden=false;
  }
  // Ô chọn hạng mục chỉ có hạng mục cha HỢP LỆ (máy chủ gắn cờ valid theo category-taxonomy.json và hạng mục đặc biệt); tên hạng mục con / tên cũ
  // (parent) bị ẩn và số lần dùng của chúng cộng dồn vào hạng mục cha. Hạng mục cũ của giao dịch đang sửa vẫn giữ lại để lưu được như cũ.
  function renderCategories(selected,selectedSubcategory=''){
    const hidden=$('#txnCategory'),chips=$('#txnCategoryChips');if(!hidden||!chips)return;
    const current=selected??hidden.value,type=state.type==='income'?'income':'expense',usage=new Map();
    for(const item of state.categories){if(!item.types?.includes(type)||item.capital||item.debt)continue;const target=item.valid===false&&item.parent?item.parent:item.name;usage.set(target,(usage.get(target)||0)+(item.usage?.[type]||0))}
    const categories=state.categories.filter(item=>item.types?.includes(type)&&!item.capital&&((!item.debt&&item.valid!==false)||item.name===current)),uses=item=>usage.get(item.name)||0;
    const sorted=[...categories].sort((a,b)=>(b.valid!==false&&!b.debt)-(a.valid!==false&&!a.debt)||uses(b)-uses(a)||a.name.localeCompare(b.name,'vi'));
    state.visibleCategories=sorted;
    const frequent=sorted.filter(item=>item.valid!==false&&!item.debt).slice(0,8);
    const validCurrent=current&&categories.some(item=>item.name===current)?current:'';
    hidden.value=validCurrent;
    if($('#txnCategorySearch'))$('#txnCategorySearch').value=validCurrent;
    if($('#txnCategoryClear'))$('#txnCategoryClear').hidden=!validCurrent;
    chips.innerHTML=frequent.map(item=>`<button type="button" data-category="${esc(item.name)}" title="${esc(item.example?`${item.example} · `:'')}Đã dùng ${uses(item)} lần">${categoryIcon(item.name)} ${esc(item.name)}</button>`).join('');
    $$('[data-category]',chips).forEach(button=>button.classList.toggle('active',button.dataset.category===hidden.value));
    renderSubcategories(selectedSubcategory);refreshCategoryHint();lucide.createIcons();
  }
  // ----- Gợi ý hạng mục theo diễn giải (luật dùng chung category-rules.json, rồi lịch sử): chưa tự chọn thì điền sẵn; đã chọn khác thì nhắc một dòng, không chặn -----
  const categoryHint=(html,warn=false)=>{const box=$('#txnCategoryHint');if(!box)return;box.hidden=!html;box.innerHTML=html||'';box.classList.toggle('warn',Boolean(warn))};
  function refreshCategoryHint(){
    if(!['expense','income'].includes(state.type)){categoryHint('');return}
    const suggestion=state.categorySuggestion,current=$('#txnCategory')?.value||'',path=suggestion?`${suggestion.category}${suggestion.subcategory?` › ${suggestion.subcategory}`:''}`:'';
    if(suggestion?.notExpense)return categoryHint(esc(suggestion.hint),true);
    if(suggestion&&current&&current!==suggestion.category)return categoryHint(`${esc(suggestion.hint||`Khoản giống vậy thường để ở ${path}.`)} <button type="button" class="btn-cancel compact-btn" data-use-category-suggestion>Dùng ${esc(path)}</button>`,true);
    if(suggestion&&current===suggestion.category)return categoryHint(`Gợi ý ${suggestion.source==='rule'?'theo luật hạng mục':'theo các khoản giống vậy đã ghi'}: <b>${esc(path)}</b>${suggestion.example?` · ${esc(suggestion.example)}`:''}`);
    const example=state.categories.find(item=>item.name===current)?.example;
    categoryHint(example?`${esc(current)}: ${esc(example)}`:'');
  }
  function useCategorySuggestion(){
    const suggestion=state.categorySuggestion;if(!suggestion)return;
    setSelectedCategory(suggestion.category,suggestion.subcategory||'');
  }
  let categorySuggestTimer=null,categorySuggestSeq=0;
  async function suggestCategory(){
    if(!['expense','income'].includes(state.type))return;
    const text=$('#txnNote').value.trim(),seq=++categorySuggestSeq;
    if(text.length<3){state.categorySuggestion=null;refreshCategoryHint();return}
    let data=null;try{data=(await api(`/category-suggest?type=${state.type}&description=${encodeURIComponent(text)}`)).data}catch{return}
    if(seq!==categorySuggestSeq)return;
    state.categorySuggestion=data&&(data.notExpense||state.categories.some(item=>item.name===data.category&&item.valid!==false)||data.source==='rule')?data:null;
    if(state.categorySuggestion&&!state.categorySuggestion.notExpense&&!state.categoryTouched&&!state.editingTransactionId)useCategorySuggestion();else refreshCategoryHint();
  }
  let categoryRequest=null;
  async function ensureCategories(){if(state.categories.length&&state.categoryTaxonomy.length)return;if(!categoryRequest)categoryRequest=Promise.all([state.categories.length?Promise.resolve({data:state.categories}):api('/categories'),state.categoryTaxonomy.length?Promise.resolve({data:{categories:state.categoryTaxonomy}}):api('/category-taxonomy')]).then(([categories,taxonomy])=>{state.categories=categories.data;state.categoryTaxonomy=taxonomy.data.categories||[];renderCategories()});try{await categoryRequest}catch(error){toast(`Không tải được hạng mục: ${error.message}`,true)}finally{categoryRequest=null}}
  // Tài khoản vàng/chứng khoán/ngoại tệ chỉ thao tác ở tab Đầu tư (mua bán, nạp rút, hạch toán) nên không đưa vào form thu chi.
  const isInvestAccount=account=>['gold','securities','forex','realEstate'].includes(account.group);
  // Tab "Tài khoản của tôi" chỉ gồm tài khoản thanh khoản (tiền mặt, ngân hàng, ví, thẻ, quỹ có mục đích); sổ tiết kiệm, đầu tư và tài sản cố định có tab riêng.
  const isLiquidAccount=account=>['cash','card','earmarked'].includes(account.group),isOtherAsset=account=>account.group==='fixed';
  // Sửa giao dịch cũ có dùng tài khoản đầu tư thì vẫn phải chọn được đúng tài khoản đó.
  const ensureAccountOption=(select,id,name='')=>{if(!id||[...select.options].some(option=>option.value===String(id)))return;const account=[...state.assets,...state.debts].find(item=>String(item.id)===String(id));if(account)select.add(new Option(`${account.name} (${money(account.balance)})`,String(account.id)));else if(name)select.add(new Option(name,String(id)))};
  // "+ Tạo người vay mới", "Sửa tên", "Xóa": đặt ngay trên dòng nhãn của ô chọn khoản nợ ở các tab vay/nợ (ẩn Sửa/Xóa với đối tượng nội bộ).
  const DEBTOR_CONFIG={
    lend:{row:'#txnDestinationRow',select:'#txnDestinationAccount',direction:'credit',label:'Tạo người vay mới',placeholder:'Tên người vay'},
    borrow:{row:'#txnSourceRow',select:'#txnSourceAccount',direction:'debit',label:'Tạo người cho vay mới',placeholder:'Tên người cho vay'},
    collect:{row:'#txnSourceRow',select:'#txnSourceAccount',placeholder:'Tên người vay'},
    repay:{row:'#txnDestinationRow',select:'#txnDestinationAccount',placeholder:'Tên người cho vay'}
  };
  let debtorFormMode='create',debtorEditingId=null;
  const debtSelect=()=>$(DEBTOR_CONFIG[state.type]?.select||'#txnDestinationAccount');
  function syncDebtorActionButtons(){
    const config=DEBTOR_CONFIG[state.type],actions=$('#txnDebtorActions');
    if(!config||!actions){if(actions)actions.hidden=true;return}
    const formOpen=!$('#txnNewDebtorForm').hidden,selectedId=String(debtSelect()?.value||'');
    const isExternalSelected=Boolean(selectedId&&!selectedId.startsWith(INTERNAL_PREFIX)&&state.debts.some(item=>String(item.id)===selectedId&&!item.counterpartyProfileId));
    actions.hidden=formOpen;
    $('#txnNewDebtorOpen').hidden=!config.direction;
    $('#txnDebtorEdit').hidden=!isExternalSelected;
    $('#txnDebtorDelete').hidden=!isExternalSelected;
  }
  // Đóng form: hiện lại ô chọn khoản nợ (form tên thay chỗ ô chọn khi đang mở).
  function resetNewDebtor(){debtorFormMode='create';debtorEditingId=null;$('#txnNewDebtorForm').hidden=true;$('#txnNewDebtorName').value='';$('#txnNewDebtorSave').textContent='Tạo';$('#txnSourceAccount').hidden=$('#txnDestinationAccount').hidden=false;syncDebtorActionButtons()}
  function syncNewDebtor(type){
    const config=DEBTOR_CONFIG[type],actions=$('#txnDebtorActions'),form=$('#txnNewDebtorForm');
    resetNewDebtor();if(!config)return;
    const row=$(config.row);row.appendChild(actions);row.insertBefore(form,$(config.select));
    if(config.label)$('#txnNewDebtorLabel').textContent=config.label;
    $('#txnNewDebtorName').placeholder=config.placeholder||'Tên đối tượng';
    syncDebtorActionButtons();
  }
  function openNewDebtor(){
    const config=DEBTOR_CONFIG[state.type];if(!config?.direction)return;
    debtorFormMode='create';debtorEditingId=null;
    $('#txnDebtorActions').hidden=true;debtSelect().hidden=true;
    $('#txnNewDebtorName').value='';$('#txnNewDebtorSave').textContent='Tạo';
    $('#txnNewDebtorForm').hidden=false;$('#txnNewDebtorName').focus();
  }
  function openRenameDebtor(){
    const config=DEBTOR_CONFIG[state.type],select=debtSelect(),id=String(select?.value||'');
    const target=state.debts.find(item=>String(item.id)===id&&!item.counterpartyProfileId);
    if(!config||!target)return;
    debtorFormMode='rename';debtorEditingId=String(target.id);
    $('#txnDebtorActions').hidden=true;select.hidden=true;
    $('#txnNewDebtorName').value=target.name;$('#txnNewDebtorSave').textContent='Lưu';
    $('#txnNewDebtorForm').hidden=false;$('#txnNewDebtorName').focus();$('#txnNewDebtorName').select();
  }
  async function saveDebtor(){
    const config=DEBTOR_CONFIG[state.type],name=$('#txnNewDebtorName').value.trim(),button=$('#txnNewDebtorSave');
    if(!config)return;if(!name){toast('Vui lòng nhập tên.',true);return $('#txnNewDebtorName').focus()}
    button.disabled=true;
    try{
      const select=$(config.select);
      if(debtorFormMode==='rename'&&debtorEditingId){
        const updated=(await api(`/debt-accounts/${debtorEditingId}`,{method:'PUT',body:JSON.stringify({name})})).data;
        state.debts=state.debts.map(item=>String(item.id)===String(updated.id)?{...item,...updated}:item);
        populateDebtSelect(select,state.debts.filter(item=>item.active));
        select.value=String(updated.id);
        resetNewDebtor();syncInternalLoanPartnerRow();invalidateLoaded();
        toast(`Đã đổi tên thành “${updated.name}”.`);
        if(state.debtReport)loadDebtReport(true);
      }else{
        const created=(await api('/debt-accounts',{method:'POST',body:JSON.stringify({name,direction:config.direction})})).data;
        state.debts=[...state.debts.filter(item=>String(item.id)!==String(created.id)),created];
        populateDebtSelect(select,state.debts.filter(item=>item.active));
        select.value=String(created.id);
        resetNewDebtor();syncInternalLoanPartnerRow();invalidateLoaded();
        toast(`Đã tạo “${created.name}” trong Firefly. Nhập số tiền rồi Lưu để ghi khoản ${state.type==='lend'?'cho vay':'đi vay'} đầu tiên.`);
      }
    }catch(error){toast(error.message,true)}finally{button.disabled=false}
  }
  async function deleteSelectedDebtor(){
    const select=debtSelect(),id=String(select?.value||''),target=state.debts.find(item=>String(item.id)===id&&!item.counterpartyProfileId);
    if(!target)return;
    if(!confirm(`Xóa đối tượng “${target.name}”? Chỉ xóa được khi chưa có giao dịch liên quan.`))return;
    const button=$('#txnDebtorDelete');button.disabled=true;
    try{
      await api(`/debt-accounts/${target.id}`,{method:'DELETE'});
      state.debts=state.debts.filter(item=>String(item.id)!==String(target.id));
      populateDebtSelect(select,state.debts.filter(item=>item.active));
      syncDebtorActionButtons();syncInternalLoanPartnerRow();invalidateLoaded();
      toast(`Đã xóa đối tượng “${target.name}”.`);
      if(state.debtReport)loadDebtReport(true);
    }catch(error){toast(error.message,true)}finally{button.disabled=false}
  }
  // Vay nội bộ giữa các hồ sơ cùng nhóm mà user được phép xem: hiện sẵn nhóm "Nội bộ" trong ô chọn đối tượng vay và tự động ghi 2 chân.
  const INTERNAL_PREFIX='internal:';
  let internalLoanRequest=null;
  async function ensureInternalLoanOptions(force=false){
    if(state.internalLoanOptions&&!force)return state.internalLoanOptions;
    if(!internalLoanRequest)internalLoanRequest=api('/internal-loan/options').then(result=>{state.internalLoanOptions=result.data;return result.data}).catch(()=>({profileId:null,profileName:'',profileLabel:'',partners:[]})).finally(()=>{internalLoanRequest=null});
    return internalLoanRequest;
  }
  const debtAccountSelectOf=(type=state.type)=>configs[type]?.source==='debt'?$('#txnSourceAccount'):configs[type]?.destination==='debt'?$('#txnDestinationAccount'):null;
  function populateDebtSelect(select,activeDebts){
    const keep=select.value;
    const partners=state.internalLoanOptions?.partners||[];
    if(!partners.length){options(select,activeDebts);if(keep&&[...select.options].some(o=>o.value===keep))select.value=keep;return}
    const mappedIds=new Set(partners.map(item=>item.existingDebtId).filter(Boolean).map(String));
    const external=activeDebts.filter(item=>!mappedIds.has(String(item.id)));
    const internalHtml=partners.map(item=>`<option value="${INTERNAL_PREFIX}${esc(item.profileId)}">${esc(item.label)}${item.existingDebtId?` (${money(item.existingDebtBalance)})`:' (tự tạo sổ)'}</option>`).join('');
    const externalHtml=external.map(a=>`<option value="${esc(a.id)}">${esc(a.name)} (${money(a.balance)})</option>`).join('');
    select.innerHTML='<option value="">Chọn đối tượng</option>'
      +`<optgroup label="Nội bộ (tự động ghi 2 hồ sơ)">${internalHtml}</optgroup>`
      +(externalHtml?`<optgroup label="Bên ngoài">${externalHtml}</optgroup>`:'');
    if(keep&&[...select.options].some(o=>o.value===keep))select.value=keep;
  }
  function selectedInternalLoanPartner(){
    if(!DEBT_UI_TYPES.includes(state.type))return null;
    const select=debtAccountSelectOf(state.type);
    const value=select?.value||'';
    if(!value.startsWith(INTERNAL_PREFIX))return null;
    const partnerId=value.slice(INTERNAL_PREFIX.length);
    return (state.internalLoanOptions?.partners||[]).find(item=>item.profileId===partnerId)||null;
  }
  function syncInternalLoanPartnerRow(){
    const row=$('#txnPartnerAccountRow'),select=$('#txnPartnerAccount'),label=$('#txnPartnerAccountLabel'),hint=$('#txnPartnerAccountHint');
    if(!row||!select)return;
    const partner=selectedInternalLoanPartner();
    row.hidden=!partner;
    if(!partner){select.innerHTML='';return}
    const labels={
      lend:`Tài khoản nhận tiền của ${partner.label}`,
      borrow:`Tài khoản chi tiền của ${partner.label}`,
      collect:`Tài khoản trả nợ của ${partner.label}`,
      repay:`Tài khoản nhận tiền của ${partner.label}`
    };
    label.textContent=labels[state.type]||`Tài khoản bên ${partner.label}`;
    const keep=select.value||state.pendingPartnerAccountId||'';
    select.innerHTML=(partner.accounts.length?'<option value="">Chọn tài khoản</option>':'<option value="">Không có tài khoản khả dụng</option>')
      +partner.accounts.map(a=>`<option value="${esc(a.id)}">${esc(a.name)} (${money(a.balance)})</option>`).join('');
    if(keep&&partner.accounts.some(a=>String(a.id)===String(keep))){select.value=String(keep);state.pendingPartnerAccountId=''}
    else if(partner.accounts.length===1)select.value=String(partner.accounts[0].id);
    const me=state.internalLoanOptions?.profileLabel||'hồ sơ này';
    hint.textContent=state.editingTransactionId
      ?`Lưu sẽ cập nhật đồng bộ 2 bút toán vay nội bộ ở ${me} và ${partner.label}.`
      :`Tự động ghi đồng bộ 2 bút toán ở ${me} và ${partner.label}${partner.existingDebtId?'':' (tự tạo sổ nợ ở 2 bên)'}.`;
  }
  function applyDebtPrefill(type,activeAssets,activeDebts){
    const c=configs[type],prefill=state.prefillAccountId;if(!prefill)return;
    const partners=state.internalLoanOptions?.partners||[];
    const matchPartner=String(prefill).startsWith(INTERNAL_PREFIX)
      ?partners.find(item=>`${INTERNAL_PREFIX}${item.profileId}`===String(prefill))
      :partners.find(item=>item.existingDebtId&&String(item.existingDebtId)===String(prefill));
    const debtValue=matchPartner?`${INTERNAL_PREFIX}${matchPartner.profileId}`:String(prefill);
    if(c.source==='asset'&&activeAssets.some(a=>String(a.id)===String(prefill)))$('#txnSourceAccount').value=String(prefill);
    else if(c.source==='debt'&&[...$('#txnSourceAccount').options].some(o=>o.value===debtValue))$('#txnSourceAccount').value=debtValue;
    if(c.destination==='asset'&&activeAssets.some(a=>String(a.id)===String(prefill)))$('#txnDestinationAccount').value=String(prefill);
    else if(c.destination==='debt'&&[...$('#txnDestinationAccount').options].some(o=>o.value===debtValue))$('#txnDestinationAccount').value=debtValue;
  }
  function selectType(type) {
    state.type = type; const c = configs[type];
    $('#addTxnModal').dataset.txnType = type;
    $$('.m-tab').forEach(t => t.classList.toggle('active', t.dataset.mtype === type));
    $('#txnSourceAccount').closest('.form-row').hidden = c.source === 'fixed';
    $('#txnDestinationRow').hidden = c.destination === 'fixed';
    $('#txnCategoryRow').hidden = ['transfer','lend','borrow','collect','repay'].includes(type);
    $('#txnBigRow').hidden = type!=='expense';
    if($('#txnReimburseRow'))$('#txnReimburseRow').hidden = type!=='expense'||Boolean(state.editingTransactionId);
    $('#txnSourceLabel').textContent = c.sl || 'Tài khoản nguồn';
    $('#txnDestinationLabel').textContent = c.dl || 'Tài khoản đích';
    $('#txnDestinationHint').textContent = c.hint || '';
    const advanced=type==='expense';$('#txnBudgetRow').hidden=!advanced;$('#txnBillRow').hidden=!advanced;
    if(advanced){ensureBudgetOptions();ensureBillOptions()}
    if(type==='expense'||type==='income'){state.categorySuggestion=null;renderCategories()}else categoryHint('');
    syncPropertyRow();if(type==='expense'||type==='income')ensureProperties().then(renderPropertyOptions);
    syncGiftPersonRow();
    const activeAssets=state.assets.filter(account=>account.active&&!isInvestAccount(account)&&account.group!=='provision'),activeDebts=state.debts.filter(account=>account.active);
    if(c.source==='debt')populateDebtSelect($('#txnSourceAccount'),activeDebts);else options($('#txnSourceAccount'),activeAssets);
    if(c.destination==='debt')populateDebtSelect($('#txnDestinationAccount'),activeDebts);else options($('#txnDestinationAccount'),activeAssets);
    if($('#txnReimburseDebt')){const keep=$('#txnReimburseDebt').value;$('#txnReimburseDebt').innerHTML='<option value="">Chọn đối tượng được chi hộ...</option>'+activeDebts.map(a=>`<option value="${esc(a.id)}">${esc(a.name)} (${money(a.balance)})</option>`).join('');if(keep&&activeDebts.some(a=>String(a.id)===String(keep)))$('#txnReimburseDebt').value=keep}
    syncNewDebtor(type);
    applyDebtPrefill(type,activeAssets,activeDebts);
    syncDebtorActionButtons();
    syncInternalLoanPartnerRow();
    if(DEBT_UI_TYPES.includes(type)&&!state.internalLoanOptions){
      ensureInternalLoanOptions().then(()=>{
        if(state.type!==type)return;
        const freshDebts=state.debts.filter(account=>account.active),freshAssets=state.assets.filter(account=>account.active&&!isInvestAccount(account)&&account.group!=='provision');
        const targetSelect=debtAccountSelectOf(type);
        const keepValue=targetSelect?.value||'';
        if(targetSelect){
          populateDebtSelect(targetSelect,freshDebts);
          if(keepValue&&![...targetSelect.options].some(o=>o.value===keepValue)){
            const matched=(state.internalLoanOptions?.partners||[]).find(item=>item.existingDebtId&&String(item.existingDebtId)===keepValue);
            if(matched)targetSelect.value=`${INTERNAL_PREFIX}${matched.profileId}`;
            else{ensureAccountOption(targetSelect,keepValue);targetSelect.value=keepValue}
          }
        }
        applyDebtPrefill(type,freshAssets,freshDebts);
        syncDebtorActionButtons();
        syncInternalLoanPartnerRow();
      });
    }
  }
  function renderAccounts() {
    const labels={defaultAsset:'Tài khoản tài sản',cashWalletAsset:'Tiền mặt',ccAsset:'Thẻ tín dụng',savingAsset:'Sổ tiết kiệm'};
    const icons={defaultAsset:'landmark',cashWalletAsset:'wallet',ccAsset:'credit-card',savingAsset:'piggy-bank'};
    const query=($('#walletSearch')?.value||'').trim().toLowerCase(), type=$('#walletTypeFilter')?.value||'', showActive=state.walletView==='active';
    const filtered=state.assets.filter(a=>isLiquidAccount(a)&&a.group!=='card'&&(!query||a.name.toLowerCase().includes(query))&&(!type||a.typeLabel===type)&&a.active===showActive);
    const liquid=state.assets.filter(a=>isLiquidAccount(a)&&a.group!=='card');$('#walletViewActiveCount').textContent=String(liquid.filter(a=>a.active).length);$('#walletViewInactiveCount').textContent=String(liquid.filter(a=>!a.active).length);$('#walletTotalLabel').textContent=showActive?'Tổng thanh khoản':'Tổng số dư các tài khoản đã tắt';$$('[data-wallet-view]').forEach(tab=>{const selected=tab.dataset.walletView===state.walletView;tab.classList.toggle('active',selected);tab.setAttribute('aria-selected',String(selected))});
    const pages=Math.max(1,Math.ceil(filtered.length/state.accountPageSize)); state.accountPage=Math.min(state.accountPage,pages);
    const start=(state.accountPage-1)*state.accountPageSize, visible=filtered.slice(start,start+state.accountPageSize);
    const walletRow=a => `<tr><td><button class="acc-cell account-history-link" data-open-account-history="${a.id}" title="Xem lịch sử ${esc(a.name)}"><div class="wallet-account-icon tone-${accountIconMeta(a).tone}">${iconTag(accountIconMeta(a))}</div><span class="acc-text"><span class="acc-title">${esc(a.name)}</span>${memberChip(a)}</span><i class="account-link-arrow" data-lucide="chevron-right"></i></button></td><td class="money num-col">${money(a.balance)}</td><td><span class="status-badge ${a.active?'active':'inactive'}">${a.active?'Đang hoạt động':'Đã tắt'}</span></td><td>${esc(a.invest?investKindLabels[a.invest.kind]:a.sponsor?`Ví nguồn góp · ${a.sponsor}`:(labels[a.typeLabel]||'Khác'))}${partsText(a)}</td><td><div class="wallet-row-actions">${!a.active?`<button type="button" class="wallet-activate-btn" data-account-action="toggle" data-id="${a.id}" data-active="false" data-name="${esc(a.name)}" title="Kích hoạt lại tài khoản"><i data-lucide="power"></i> Kích hoạt lại</button>`:isInvestAccount(a)?`<button type="button" data-open-invest="${a.id}" title="Mở trang đầu tư: mua/bán, nạp/rút, hạch toán lãi/lỗ"><i data-lucide="trending-up"></i></button>`:`<button data-account-quick="transfer" data-id="${a.id}" title="Chuyển khoản từ ${esc(a.name)}" ${a.active?'':'disabled'}><i data-lucide="arrow-left-right"></i></button><button data-account-quick="expense" data-id="${a.id}" title="Ghi chép thu/chi cho ${esc(a.name)}" ${a.active?'':'disabled'}><i data-lucide="notebook-pen"></i></button><button type="button" data-account-action="toggle" data-id="${a.id}" data-active="true" data-name="${esc(a.name)}" title="Ngừng hoạt động"><i data-lucide="power-off"></i></button>`}<div class="account-action-menu"><button class="account-menu-trigger" data-account-menu="${a.id}" title="Tùy chọn"><i data-lucide="more-vertical"></i></button><div class="account-menu-popover"><button data-account-action="edit" data-id="${a.id}" data-name="${esc(a.name)}"><i data-lucide="pencil"></i>Chỉnh tài khoản</button><button data-account-action="toggle" data-id="${a.id}" data-active="${a.active}" data-name="${esc(a.name)}"><i data-lucide="${a.active?'power-off':'power'}"></i>${a.active?'Ngừng hoạt động':'Kích hoạt lại'}</button><button class="danger" data-account-action="delete" data-id="${a.id}" data-name="${esc(a.name)}"><i data-lucide="trash-2"></i>Xóa tài khoản</button></div></div></div></td></tr>`;
    $('#walletTableBody').innerHTML = visible.map(walletRow).join('') || '<tr><td colspan="5" class="api-empty">Không có tài khoản phù hợp.</td></tr>';
    const others=state.assets.filter(isOtherAsset);
    $('#otherTableBody').innerHTML=others.map(walletRow).join('')||'<tr><td colspan="5" class="api-empty">Chưa có tài sản khác.</td></tr>';
    $('#otherGrandTotal').textContent=money(others.filter(a=>a.active).reduce((sum,a)=>sum+Number(a.balance||0),0));
    const activeAssets=state.assets.filter(a=>a.active&&isLiquidAccount(a)),list = $('.accounts-card .account-list');
    if (list) list.innerHTML = activeAssets.slice(0,5).map(a => `<button class="account-row dashboard-account-link" data-open-dashboard-history="${a.id}" title="Xem lịch sử ${esc(a.name)}"><div class="acc-icon tone-${accountIconMeta(a).tone}">${iconTag(accountIconMeta(a))}</div><div class="acc-info"><span class="acc-name">${esc(a.name)}</span><span class="acc-type">${esc(a.group==='earmarked'?'Quỹ riêng':({ccAsset:'Thẻ tín dụng',cashWalletAsset:'Tiền mặt',defaultAsset:'Tài khoản'})[a.typeLabel]||'Khác')}${memberChip(a)}${partsText(a)}</span></div><span class="acc-balance ${+a.balance < 0 ? 'neg':'pos'}">${money(a.balance)}</span><i class="dashboard-account-arrow" data-lucide="chevron-right"></i></button>`).join('');
    const total = activeAssets.reduce((s,a) => s + Number(a.balance || 0), 0);
    if ($('.accounts-card .total-val')) $('.accounts-card .total-val').textContent = money(total);
    $('#walletGrandTotal').textContent=money(filtered.reduce((s,a)=>s+Number(a.balance||0),0)); $('#walletAccountCount').textContent=String(filtered.length); $('#walletPageRange').textContent=filtered.length?`${start+1} - ${Math.min(start+state.accountPageSize,filtered.length)}`:'0 - 0';
    ['walletFirstPage','walletPrevPage'].forEach(id=>$('#'+id).disabled=state.accountPage===1); ['walletNextPage','walletLastPage'].forEach(id=>$('#'+id).disabled=state.accountPage===pages);
    selectType(state.type);
  }
  const dayDiff=(from,to)=>Math.round((Date.parse(`${to}T00:00:00Z`)-Date.parse(`${from}T00:00:00Z`))/864e5);
  // Lãi đơn theo số ngày thực gửi / 365 (cách các ngân hàng VN tính cho tiền gửi có kỳ hạn và không kỳ hạn).
  const simpleInterest=(principal,rate,days)=>Math.max(0,Number(principal)||0)*(Number(rate)||0)/100*Math.max(0,days)/365;
  const rateText=v=>Number(v).toLocaleString('vi-VN',{maximumFractionDigits:2});
  const savingDate=v=>v?new Date(`${v}T00:00:00`).toLocaleDateString('vi-VN'):'—';
  function savingSettlement(saving,date,demandRate){
    const meta=saving.savingMeta||{},principal=Math.max(0,Number(saving.balance)||0),rate=Number(saving.interest)||0;
    if(!meta.startDate||!meta.maturityDate)return {mode:'manual',interest:0,label:'Không có kỳ hạn',detail:'Sổ chưa có ngày gửi và ngày đáo hạn nên không tự tính được lãi.',warning:'Nhập tiền lãi ngân hàng đã trả.'};
    if(!date||date<meta.startDate)return {mode:'invalid',interest:0,label:'Ngày không hợp lệ',detail:`Ngày tất toán phải từ ngày gửi ${savingDate(meta.startDate)} trở đi.`};
    if(date<meta.maturityDate){const days=dayDiff(meta.startDate,date);return {mode:'early',interest:Math.round(simpleInterest(principal,demandRate,days)),label:'Rút trước hạn',detail:`Còn ${dayDiff(date,meta.maturityDate)} ngày mới đáo hạn nên chỉ hưởng lãi không kỳ hạn: ${money(principal)} × ${rateText(demandRate)}% × ${days} ngày / 365.`}}
    const termDays=dayDiff(meta.startDate,meta.maturityDate),lateDays=dayDiff(meta.maturityDate,date);
    return {mode:lateDays?'late':'ontime',interest:Math.round(simpleInterest(principal,rate,termDays)+simpleInterest(principal,demandRate,lateDays)),label:lateDays?`Quá hạn ${lateDays} ngày`:'Đúng hạn',detail:`${money(principal)} × ${rateText(rate)}% × ${termDays} ngày / 365${lateDays?` + ${lateDays} ngày quá hạn × ${rateText(demandRate)}% không kỳ hạn`:''}.`,warning:rate?'':'Sổ chưa có lãi suất: cập nhật trong “Chỉnh sửa thông tin” hoặc nhập tiền lãi thực nhận.'};
  }
  function renderSavings(){
    const total=state.savings.reduce((sum,a)=>sum+Number(a.balance||0),0),active=state.savings.filter(a=>a.active),rated=active.filter(a=>Number(a.interest)>0&&Number(a.balance)>0),ratedBalance=rated.reduce((sum,a)=>sum+Number(a.balance),0),today=isoDate();
    $('#savingTotal').textContent=money(total); $('#savingAvgRate').textContent=ratedBalance?`${rateText(rated.reduce((sum,a)=>sum+Number(a.balance)*Number(a.interest),0)/ratedBalance)}%`:'—'; $('#savingActive').textContent=String(active.length);
    const showActive=state.savingView==='active',visible=state.savings.filter(a=>a.active===showActive);
    $('#savingViewActiveCount').textContent=String(active.length); $('#savingViewClosedCount').textContent=String(state.savings.length-active.length); document.querySelectorAll('[data-saving-view]').forEach(tab=>{const selected=tab.dataset.savingView===state.savingView;tab.classList.toggle('active',selected);tab.setAttribute('aria-selected',String(selected))});
    $('#savingsList').innerHTML=visible.map(a=>{const meta=a.savingMeta||{},settled=Boolean(meta.settledDate),start=meta.startDate?new Date(`${meta.startDate}T00:00:00`):null,maturity=meta.maturityDate?new Date(`${meta.maturityDate}T00:00:00`):null,now=new Date(),progress=start&&maturity?Math.max(0,Math.min(100,(now-start)/(maturity-start)*100)):0,projected=a.interest&&meta.startDate&&meta.maturityDate?simpleInterest(a.balance,a.interest,dayDiff(meta.startDate,meta.maturityDate)):null,[statusClass,statusLabel]=settled?['matured','Đã tất toán']:!a.active?['matured','Đã tắt']:meta.maturityDate&&meta.maturityDate<=today?['due','Đã đến hạn']:['active','Đang hoạt động'];return `<div class="sav-card"><div class="sav-card-header"><div class="sav-title-row"><div class="sav-icon bg-blue"><i data-lucide="piggy-bank"></i></div><div><p class="sav-name">${esc(a.name)}${memberChip(a)}</p><p class="sav-bank">${esc(meta.bank||'Tài khoản tiết kiệm Firefly')}</p></div></div><span class="sav-status ${statusClass}">${statusLabel}</span></div><div class="sav-card-body"><div class="sav-info-grid"><div class="sav-info-item"><span class="sav-info-label">Số dư hiện tại</span><span class="sav-info-val">${money(a.balance)}</span></div><div class="sav-info-item"><span class="sav-info-label">Lãi suất</span><span class="sav-info-val">${a.interest?`${rateText(a.interest)}% / năm`:'—'}</span></div><div class="sav-info-item"><span class="sav-info-label">Kỳ hạn</span><span class="sav-info-val">${meta.termMonths?`${meta.termMonths} tháng`:'—'}</span></div><div class="sav-info-item"><span class="sav-info-label">Ngày gửi</span><span class="sav-info-val">${savingDate(meta.startDate)}</span></div><div class="sav-info-item"><span class="sav-info-label">Ngày đáo hạn</span><span class="sav-info-val">${savingDate(meta.maturityDate)}</span></div><div class="sav-info-item"><span class="sav-info-label">Lãi dự kiến</span><span class="sav-info-val">${projected===null?'—':money(projected)}</span></div></div>${start&&maturity&&!settled?`<div class="sav-progress-wrap"><div class="sav-progress-labels"><span>Tiến độ kỳ hạn</span><span>${Math.round(progress)}%</span></div><div class="sav-progress-bar"><div class="sav-progress-fill" style="width:${progress}%"></div></div></div>`:''}${settled?`<div class="sav-interest-preview"><span>Tất toán ${savingDate(meta.settledDate)} về ${esc(meta.settledTo||'—')} · gốc ${money(meta.settledPrincipal)} + lãi</span><span class="sav-interest-val">${money(meta.settledInterest)}</span></div>`:''}</div>${settled?'':`<div class="sav-card-footer"><button class="sav-btn-secondary" data-edit-saving="${a.id}"><i data-lucide="pencil"></i> Chỉnh sửa thông tin</button>${a.active?`<button class="sav-btn-danger" data-settle-saving="${a.id}"><i data-lucide="log-out"></i> Tất toán</button>`:''}</div>`}</div>`}).join('')||`<div class="api-empty">${!state.savings.length?'Firefly chưa có tài khoản mang loại “Tài khoản tiết kiệm”.':showActive?'Không có sổ tiết kiệm nào đang hiệu lực.':'Chưa có sổ tiết kiệm nào đã tất toán.'}</div>`;
  }
  function transactionCategoryValue(category,subcategory=''){return `${subcategory?'child':'parent'}:${encodeURIComponent(category)}${subcategory?`:${encodeURIComponent(subcategory)}`:''}`}
  function parseTransactionCategoryValue(value){if(!value)return {category:'',subcategory:''};const [level,parent,child]=String(value).split(':');try{return {category:decodeURIComponent(parent||''),subcategory:level==='child'?decodeURIComponent(child||''):''}}catch{return {category:'',subcategory:''}}}
  function renderTransactionCategoryFilter(){const select=$('#txnCategoryFilter');if(!select)return;const selected=select.dataset.pending||select.value,groups=new Map();for(const transaction of state.txns){const path=transactionCategoryPath(transaction);if(!groups.has(path.category))groups.set(path.category,new Set());if(path.subcategory)groups.get(path.category).add(path.subcategory)}select.innerHTML='<option value="">Tất cả</option>'+[...groups].sort(([a],[b])=>a.localeCompare(b,'vi')).map(([parent,children])=>`<option value="${esc(transactionCategoryValue(parent))}">${esc(parent)}</option>${[...children].sort((a,b)=>a.localeCompare(b,'vi')).map(child=>`<option value="${esc(transactionCategoryValue(parent,child))}">↳ ${esc(child)}</option>`).join('')}`).join('');if(selected&&[...select.options].some(option=>option.value===selected))select.value=selected;delete select.dataset.pending}
  function syncTransactionHash(){if(!$('#page-transactions').classList.contains('active'))return;const params=new URLSearchParams(),type=$('#txnTypeFilter').value,category=parseTransactionCategoryValue($('#txnCategoryFilter').value),period=$('#txnPeriod').value,account=$('#txnAccountFilter').value,search=$('#txnSearch').value.trim();if(period!=='30')params.set('period',period);if(type)params.set('type',type);if(category.category)params.set('category',category.category);if(category.subcategory)params.set('subcategory',category.subcategory);if(account)params.set('account',account);if(search)params.set('search',search);history.replaceState(null,'',`#transactions${params.size?`?${params}`:''}`)}
  // Báo cáo › Ngân sách chỉ để XEM tình hình ngân sách của các nhóm; thiết lập hạn mức ở Cài đặt › Ngân sách nhóm.
  // ----- Ô "Cần xem lại": khoản chi tháng trước trái luật hạng mục (category-rules.json). Chỉ gợi ý; sửa hay giữ nguyên là do người dùng bấm. -----
  async function loadCategoryReview(){
    const host=$('#categoryReview');if(!host)return;
    try{if(!state.session)await loadProfiles();state.categoryReview=(await api('/category-review')).data}catch{state.categoryReview=null}
    try{state.goalLinkReview=state.session?.owner?(await api('/goals/missing-links')).data.items:[]}catch{state.goalLinkReview=[]}
    renderCategoryReview();
  }
  function renderCategoryReview(){
    const host=$('#categoryReview'),data=state.categoryReview,lost=state.goalLinkReview||[];if(!host)return;
    if(!data?.count&&!lost.length){host.hidden=true;host.innerHTML='';return}
    const count=(data?.count||0)+lost.length;
    const own=new Set(state.profiles.filter(item=>!item.group&&!item.shared).map(item=>item.id)),canFix=item=>Boolean(state.session?.owner)||own.has(item.profileId);
    const path=item=>`${esc(item.category)}${item.subcategory?` › ${esc(item.subcategory)}`:''}`;
    const goalRows=lost.map((item,index)=>`<li class="cr-row"><div class="cr-main"><span class="cr-desc"><b>${esc(item.goalName)}</b> <small class="muted">· ${item.scopeGroup?'nhóm':'hồ sơ'} ${esc(item.scopeLabel)}</small></span></div>`
      +`<div class="cr-detail"><span>Đang gắn ${item.accountName?`<b>“${esc(item.accountName)}”</b>`:`tài khoản #${esc(item.accountId)}`} (${esc(item.profileLabel)}) nhưng tài khoản này không còn trong Firefly: mục tiêu đang tính thiếu.</span></div>`
      +`<div class="cr-actions"><button type="button" class="btn-save compact-btn" data-review-goal="${index}">Mở mục tiêu</button></div></li>`).join('');
    const rows=(data?.items||[]).map((item,index)=>`<li class="cr-row"><div class="cr-main"><span class="cr-date">${formatDay(item.date)}</span><span class="cr-desc">${esc(item.description||'(không có diễn giải)')}${data.group&&item.profileName?` <small class="muted">· ${esc(item.profileName)}</small>`:''}</span><b class="cr-amount">${money(item.amount)}</b></div>`
      +`<div class="cr-detail"><span>Đang để <b>${item.category?path(item):'(chưa có hạng mục)'}</b>${item.suggested.notExpense?'':` → gợi ý <b>${path(item.suggested)}</b>`}</span><small class="muted">${esc(item.reason||'')}</small></div>`
      +(canFix(item)?`<div class="cr-actions">${item.suggested.notExpense?'':`<button type="button" class="btn-save compact-btn" data-review-apply="${index}">Sửa theo gợi ý</button>`}<button type="button" class="btn-cancel compact-btn" data-review-keep="${index}">Giữ nguyên</button></div>`:'')+'</li>').join('');
    host.hidden=false;
    host.innerHTML=`<details class="cr-card"${count<=5?' open':''}><summary><i data-lucide="list-checks"></i> <b>Cần xem lại (${count})</b><span class="muted">${[lost.length?`${lost.length} mục tiêu có tài khoản gắn đã mất`:'',data?.count?`khoản chi ${monthShort(data.month)} có hạng mục khác luật hạng mục`:''].filter(Boolean).join(' · ')}</span></summary>`
      +(lost.length?`<h4 class="cr-subhead">Mục tiêu có tài khoản gắn đã mất (${lost.length})</h4><p class="settings-note">Tài khoản đã bị xóa hoặc chuyển sang hồ sơ khác. Mở mục tiêu để bỏ link hoặc thay bằng tài khoản khác.</p><ul class="cr-list">${goalRows}</ul>`:'')
      +(!data?.count?'</details>':`${lost.length?'<h4 class="cr-subhead">Khoản chi trái luật hạng mục</h4>':''}<p class="settings-note">Chỉ là gợi ý theo luật dùng chung (vd. đám cưới → Lễ nghĩa, cả nhà đi ăn → Ăn tiệm, trả thẻ tín dụng không phải chi tiêu). App không tự sửa: bấm “Sửa theo gợi ý” để đổi hạng mục khoản đó, hoặc “Giữ nguyên” để lần sau không báo lại.</p><ul class="cr-list">${rows}</ul>${data.count>data.items.length?`<p class="settings-note">Đang hiện ${data.items.length}/${data.count} khoản.</p>`:''}</details>`);
    lucide.createIcons();
  }
  $('#categoryReview')?.addEventListener('click',async event=>{
    const open=event.target.closest('[data-review-goal]');
    if(open){
      const item=(state.goalLinkReview||[])[Number(open.dataset.reviewGoal)];if(!item)return;
      if(item.scopeId===state.currentProfileId){state.goalDetailId=String(item.goalId);state.goalFocusMissing=true;$('#nav-goals').click()}
      else{history.replaceState(null,'',`#goals-${item.goalId}?missing=1`);switchProfile(item.scopeId)}
      return;
    }
    const button=event.target.closest('[data-review-apply],[data-review-keep]');if(!button)return;
    const apply=button.hasAttribute('data-review-apply'),item=state.categoryReview?.items[Number(button.dataset.reviewApply??button.dataset.reviewKeep)];if(!item)return;
    button.disabled=true;
    try{
      await api(`/category-review/${apply?'apply':'keep'}`,{method:'POST',body:JSON.stringify({profileId:item.profileId,journalId:item.journalId,transactionId:item.id,...(apply?{category:item.suggested.category,subcategory:item.suggested.subcategory}:{})})});
      toast(apply?`Đã đổi sang ${item.suggested.category}${item.suggested.subcategory?` › ${item.suggested.subcategory}`:''}.`:'Đã ghi nhớ: lần sau không báo khoản này.');
      state.categoryReview.items=state.categoryReview.items.filter(entry=>entry!==item);state.categoryReview.count-=1;renderCategoryReview();if(apply)invalidateLoaded();
    }catch(error){toast(error.message,true);button.disabled=false}
  });
  async function loadBudgets(){
    loadCategoryReview();
    const host=$('#groupBudgetView');host.innerHTML='<div class="api-empty">Đang tải dữ liệu...</div>';
    try{
      if(!state.profiles.length)await loadProfiles();
      const list=(await api('/group-budgets')).data,select=$('#budgetGroupSelect');state.budgetGroups=list.groups;
      select.innerHTML=list.groups.map(group=>`<option value="${esc(group.id)}">${esc(group.name)}${group.hasBudget?'':' (chưa thiết lập)'}</option>`).join('');
      const pick=list.groups.find(group=>group.id===state.budgetGroupId)||list.groups.find(group=>group.id===list.currentId)||list.groups.find(group=>group.hasBudget)||list.groups[0];
      state.budgetGroupId=pick?.id||'';select.value=state.budgetGroupId;$('#budgetGroupWrap').hidden=list.groups.length<2;$('#budgetOpenSettings').hidden=!list.canEdit;
      if(!state.budgetGroupId){host.innerHTML=`<div class="api-empty">Hồ sơ này chưa thuộc nhóm nào có ngân sách.${list.canEdit?' Tạo nhóm ở Cài đặt › Nhóm hồ sơ rồi thiết lập ngân sách ở Cài đặt › Ngân sách nhóm.':''}</div>`;return}
      await loadGroupBudget();
    }catch(error){host.innerHTML=`<div class="api-empty api-error">${esc(error.message)}</div>`}
  }
  function openBudgetSettings(groupId){state.settingsSection='budgets';if(groupId)state.budgetSettingsGroup=groupId;state.loadedAt.settings=0;$('#nav-settings').click()}
  // ===== Ngân sách chung của nhóm (ví dụ Cả nhà): tổng chi sinh hoạt và từng hạng mục, tính tự động từ chi của mọi thành viên =====
  const GB_LEVELS={over:'Vượt hạn mức',warn:'Sắp hết',pace:'Đà chi sẽ vượt',ok:'Trong hạn mức',none:'Chưa đặt hạn mức'};
  const monthShort=month=>`T${Number(month.slice(5))}/${month.slice(0,4)}`;
  const gbMembers=members=>Object.entries(members||{}).filter(([,amount])=>amount>0).sort((a,b)=>b[1]-a[1]).map(([label,amount])=>`<span class="gb-member">${memberChip({profileLabel:label})} ${money(amount)}</span>`).join('');
  const gbHead=(scope,name,level)=>`<button type="button" class="gb-head gb-open" data-gb-open="${esc(scope)}" title="Xem các giao dịch của ngân sách này"><strong>${esc(name)}</strong><span class="gb-chip ${level}">${GB_LEVELS[level]||''}</span><i data-lucide="chevron-right"></i></button>`;
  const gbDetail=(item,data)=>{
    if(!(item.limit>0))return `Đã chi <b>${money(item.spent)}</b> · chưa đặt hạn mức`;
    const left=item.remaining>=0?`còn ${money(item.remaining)}`:`vượt ${money(-item.remaining)}`;
    return `Đã chi <b>${money(item.spent)}</b> / ${money(item.limit)} · ${left} (${Math.round(item.percent)}%)${data.current&&item.projected!==null?` · dự kiến cuối tháng ${money(Math.round(item.projected))}`:''}`;
  };
  // Một dòng ngân sách (tổng, thành viên hoặc hạng mục): chỉ xem; bấm tiêu đề để mở các giao dịch của dòng đó.
  function gbLine(item,data,total=false){
    const width=item.limit>0?Math.min(100,item.percent):0;
    const sub=item.average>0?`<div class="gb-sub">Chi bình quân 12 tháng: ${money(Math.round(item.average))}/tháng${item.spike?` · đã bỏ tháng đột biến ${monthShort(item.spike.month)} (${money(Math.round(item.spike.amount))})`:''}</div>`:'';
    return `<div class="gb-row ${item.level} ${total?'total':''}">${gbHead(item.scope,item.name,item.level)}<div class="gb-bar ${item.level}"><i style="width:${width}%"></i></div><div class="gb-detail">${gbDetail(item,data)}</div>${sub}${item.regular?'<div class="gb-sub">Luôn tính vào ngân sách tháng (khoản lớn không tách sang Chi đột xuất).</div>':''}<div class="gb-members">${gbMembers(item.members)}</div></div>`;
  }
  // Chi lớn một lần: khoản chi sinh hoạt từ ngưỡng trở lên hoặc khớp từ khóa "một lần trong năm", tách khỏi ngân sách tháng và theo dõi theo năm.
  function gbBig(data){
    const big=data.big,width=big.limit>0?Math.min(100,big.percent):0,left=big.remaining>=0?`còn ${money(big.remaining)}`:`vượt ${money(-big.remaining)}`;
    const detail=big.limit>0?`Đã chi <b>${money(big.spent)}</b> / ${money(big.limit)} · ${left} (${Math.round(big.percent)}%)`:`Đã chi <b>${money(big.spent)}</b> trong năm · chưa đặt hạn mức năm`;
    const items=big.items.map(item=>`<li><span class="gb-date">${formatDay(item.date)}</span><span class="gb-desc">${esc(item.description||'(không có diễn giải)')}<small>${esc(item.category)}${item.subcategory?` › ${esc(item.subcategory)}`:''} · ${esc(item.reason||'')}</small></span>${memberChip({profileLabel:item.member})}<b>${money(item.amount)}</b></li>`).join('');
    const keywords=data.annualKeywords.length?`<div class="gb-keywords"><span class="gb-sub">Chi một lần trong năm (từ khóa):</span>${data.annualKeywords.map(word=>`<span class="gb-keyword">${esc(word)}</span>`).join('')}</div>`:'';
    return `<div class="gb-row ${big.level} big">${gbHead('big',big.name,big.level)}<div class="gb-bar ${big.level}"><i style="width:${width}%"></i></div><div class="gb-detail">${detail}</div><div class="gb-sub">Khoản bất thường trong các hạng mục vốn chi đều mỗi tháng: từ ${money(data.threshold)} trở lên, khớp từ khóa chỉ chi một lần mỗi năm (lì xì, Tết, đăng kiểm...) hoặc được đánh dấu “chi lớn năm” khi nhập. Không nằm trong ngân sách tháng.${big.average>0?` Tổng 12 tháng gần nhất: ${money(Math.round(big.average))}.`:''}</div>${keywords}${items?`<ul class="gb-big-list">${items}</ul>`:'<div class="api-empty">Năm nay chưa có khoản chi đột xuất nào.</div>'}</div>`;
  }
  // Hạng mục chỉ đặt hạn mức theo năm (vd. Trang phục): không nằm trong ngân sách tháng, theo dõi theo năm dương lịch kèm dự báo cuối năm.
  function gbYearly(data){
    const lines=data.yearly||[];
    return `<h4 class="gb-title">Hạn mức theo năm</h4>${lines.map(item=>{
      const width=item.limit>0?Math.min(100,item.percent):0,left=item.remaining>=0?`còn ${money(item.remaining)}`:`vượt ${money(-item.remaining)}`;
      const detail=item.limit>0?`Đã chi <b>${money(item.spent)}</b> / ${money(item.limit)} · ${left} (${Math.round(item.percent)}%)`:`Đã chi <b>${money(item.spent)}</b> trong năm · chưa đặt hạn mức năm`;
      return `<div class="gb-row ${item.level}">${gbHead(item.scope,item.name,item.level)}<div class="gb-bar ${item.level}"><i style="width:${width}%"></i></div><div class="gb-detail">${detail}</div><div class="gb-sub">Chỉ đặt hạn mức cả năm, không tính vào ngân sách tháng.${item.monthSpent>0?` Tháng ${monthShort(data.month)} chi ${money(item.monthSpent)}.`:''}${item.average>0?` 12 tháng gần nhất: ${money(Math.round(item.average))}.`:''}</div><div class="gb-members">${gbMembers(item.members)}</div></div>`;
    }).join('')}${gbBig(data)}`;
  }
  function renderGroupBudget(){
    const data=state.groupBudget;if(!data)return;
    const living=data.living,members=data.members.filter(item=>item.limit>0||item.spent>0),categories=data.categories.filter(item=>item.limit>0||item.spent>0);
    const notice=!data.hasBudget?`<div class="gb-notice">Nhóm ${esc(data.groupName)} chưa thiết lập ngân sách.${data.canEdit?` Gợi ý theo chi bình quân ${data.averageMonths} tháng gần nhất: <b>${money(data.suggested.living)}</b>/tháng cho chi sinh hoạt. <button type="button" class="btn-save compact-btn" data-gb-settings>Thiết lập ngân sách</button>`:` ${adminText(true)} sẽ thiết lập.`}</div>`:'';
    const byMember=gbMembers(data.byMember),monthBig=data.big.monthItems||[],monthBigText=monthBig.length?`<p class="gb-sub">Tháng này có ${monthBig.length} khoản chi lớn (${money(monthBig.reduce((sum,item)=>sum+item.amount,0))}: ${monthBig.slice(0,3).map(item=>esc(item.description||item.category)).join(', ')}) được tính ở mục Chi đột xuất, không nằm trong ngân sách tháng.</p>`:'';
    const allocated=data.allocated>0?`<p class="gb-sub">Đã phân bổ cho thành viên ${money(data.allocated)} / ${money(living.limit)} của quỹ chung${data.allocated>living.limit?' (vượt quỹ chung)':` (còn ${money(living.limit-data.allocated)} chưa phân bổ)`}. Quỹ chung là giới hạn thật; phần của từng người để biết ai đang dùng nhiều.</p>`:'';
    $('#groupBudgetView').innerHTML=`<div class="gb-intro"><h3>Ngân sách · ${esc(data.groupName)} · ${monthShort(data.month)}</h3><p>Tính tự động từ chi tiêu thật của mọi thành viên (bỏ đầu tư, trả nợ, chuyển nội bộ), chung một quỹ: ai chi trước thì phần còn lại của người sau ít đi. ${data.current?`Hôm nay là ngày ${data.day}/${data.days} của tháng. `:''}Hạn mức đặt ở Cài đặt › Ngân sách nhóm.</p>${byMember?`<div class="gb-members">Đã chi theo người: ${byMember}</div>`:''}${monthBigText}${data.spikes.length?`<p class="gb-sub">Hạn mức gợi ý đã bỏ các tháng đột biến (sự kiện một năm một lần như Tết) khỏi mức bình quân: ${data.spikes.map(item=>`${esc(item.name)} ${monthShort(item.month)} ${money(Math.round(item.amount))}`).join('; ')}.</p>`:''}</div>${notice}${gbLine(living,data,true)}${members.length?`<h4 class="gb-title">Theo thành viên</h4>${allocated}${members.map(item=>gbLine(item,data)).join('')}`:''}${gbYearly(data)}<h4 class="gb-title">Theo hạng mục (tháng)</h4>${categories.map(item=>gbLine(item,data)).join('')||'<div class="api-empty">Tháng này chưa có khoản chi sinh hoạt nào.</div>'}`;
    lucide.createIcons();
  }
  async function loadGroupBudget(){
    const host=$('#groupBudgetView'),month=$('#budgetMonth').value||currentMonth();host.innerHTML='<div class="api-empty">Đang tải dữ liệu...</div>';
    try{state.groupBudget=(await api(`/group-budget?month=${month}&group=${encodeURIComponent(state.budgetGroupId)}`)).data;renderGroupBudget()}
    catch(error){host.innerHTML=`<div class="api-empty api-error">${esc(error.message)}</div>`}
  }
  const txnRange=()=>state.txnBudgetFilter?{start:state.txnBudgetFilter.start,end:state.txnBudgetFilter.end}:historyRange();
  const budgetScoped=list=>{
    const filter=state.txnBudgetFilter;if(!filter)return list;
    const picked=list.filter(item=>filter.ids.has(`${item.id}:${item.journalId}`));
    return filter.groupBy?picked.sort((a,b)=>transactionCategoryPath(a).category.localeCompare(transactionCategoryPath(b).category,'vi')||String(b.date).localeCompare(String(a.date))):picked.sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  };
  function renderBudgetFilterBar(){
    const bar=$('#txnBudgetBar'),filter=state.txnBudgetFilter;if(!bar)return;
    if(!filter){bar.hidden=true;bar.innerHTML='';return}
    const picked=state.txns.filter(item=>filter.ids.has(`${item.id}:${item.journalId}`)),total=picked.reduce((sum,item)=>sum+Number(item.amount||0),0),groups=new Map();
    for(const item of picked){const name=transactionCategoryPath(item).category;groups.set(name,(groups.get(name)||0)+Number(item.amount||0))}
    const chips=filter.groupBy?[...groups].sort((a,b)=>b[1]-a[1]).map(([name,amount])=>`<span class="budget-chip">${esc(name)} <b>${money(amount)}</b></span>`).join(''):'';
    bar.innerHTML=`<div class="txn-budget-head"><i data-lucide="${filter.source==='report'?'chart-column':'wallet-cards'}"></i><span>${filter.source==='report'?'Đang xem từ báo cáo':'Đang xem theo ngân sách'}: <b>${esc(filter.label)}</b> · ${picked.length} khoản · ${money(total)}</span><button type="button" data-clear-budget-filter>Bỏ lọc</button></div>${chips?`<div class="txn-budget-chips">${chips}</div>`:''}`;bar.hidden=false;
  }
  function clearBudgetFilter(){if(!state.txnBudgetFilter)return false;state.txnBudgetFilter=null;const bar=$('#txnBudgetBar');if(bar){bar.hidden=true;bar.innerHTML=''}return true}
  async function openBudgetHistory(scope){
    const data=state.groupBudget;if(!data)return;
    const lastDay=iso=>{const [year,month]=iso.split('-').map(Number);return isoDate(new Date(year,month,0))};
    let line,start=`${data.month}-01`,end=lastDay(data.month),label,groupBy=false;
    if(scope==='living'){line=data.living;label=`${line.name} ${monthShort(data.month)}`;groupBy=true}
    else if(scope==='big'){line=data.big;start=`${data.big.year}-01-01`;end=`${data.big.year}-12-31`;label=line.name;groupBy=true}
    else if(scope.startsWith('yearly:')){line=(data.yearly||[]).find(item=>item.scope===scope);if(!line)return;start=`${line.year}-01-01`;end=`${line.year}-12-31`;label=line.name}
    else{line=[...data.categories,...data.members].find(item=>item.scope===scope);if(!line)return;label=`${line.name} ${monthShort(data.month)}`}
    if(!(line.ids||[]).length)return toast('Ngân sách này chưa có giao dịch nào trong kỳ.',true);
    await openScopedHistory({source:'budget',label,ids:new Set(line.ids),start,end,groupBy});
  }
  // Mở Ghi chép thu chi chỉ với một tập khoản cho sẵn (ids "id:journalId") trong khoảng ngày [start, end]: dùng cho ngân sách và các biểu đồ báo cáo.
  // Thanh trên đầu danh sách ghi nguồn (ngân sách / báo cáo), số khoản, tổng và (groupBy) chia theo hạng mục; đổi bộ lọc bất kỳ hoặc bấm "Bỏ lọc" là thôi.
  async function openScopedHistory(filter){
    state.txnBudgetFilter=filter;
    $('#txnSearch').value='';state.searchResults=null;state.searchMeta=null;$('#txnAccountFilter').value='';$('#txnTypeFilter').value='';const category=$('#txnCategoryFilter');category.value='';delete category.dataset.pending;const member=$('#txnMemberFilter');if(member)member.value='';
    state.txnPageSize=50;if($('#txnPageSize'))$('#txnPageSize').value='50';state.loadedAt.transactions=Date.now();
    $('#nav-transactions').click();await loadHistory();syncTransactionHash();
  }
  // Đổi bất kỳ bộ lọc nào ở trang lịch sử thì thôi lọc theo ngân sách (chạy trước các xử lý lọc có sẵn).
  const dropBudgetFilter=()=>{if(clearBudgetFilter())setTimeout(()=>loadHistory(),0)};$('.txn-filter-bar').addEventListener('change',dropBudgetFilter,true);$('.txn-filter-bar').addEventListener('input',dropBudgetFilter,true);
  $('#txnBudgetBar').addEventListener('click',async event=>{if(!event.target.closest('[data-clear-budget-filter]'))return;clearBudgetFilter();await loadHistory()});
  $('#groupBudgetView').addEventListener('click',event=>{
    const open=event.target.closest('[data-gb-open]');if(open)return openBudgetHistory(open.dataset.gbOpen);
    if(event.target.closest('[data-gb-settings]'))openBudgetSettings(state.budgetGroupId);
  });
  $('#budgetGroupSelect').addEventListener('change',event=>{state.budgetGroupId=event.target.value;loadGroupBudget()});
  $('#budgetOpenSettings').addEventListener('click',()=>openBudgetSettings(state.budgetGroupId));
  // Banner ở Trang chủ: ngân sách chung đang ở mức chú ý trở lên (hồ sơ thuộc nhóm hoặc đang xem nhóm).
  async function loadBudgetAlerts(){
    const box=$('#budgetBanner');if(!box)return;
    try{
      const alerts=(await api('/budget/alerts')).data;
      if(!alerts.length){box.hidden=true;box.innerHTML='';return}
      box.innerHTML=alerts.map(alert=>{
        const living=alert.living,others=alert.lines.filter(line=>line.name!==living.name),names=others.slice(0,4).map(line=>line.name).join(', ');
        const main=living.level==='over'?`Chi sinh hoạt đã vượt hạn mức: ${money(living.spent)} / ${money(living.limit)} (${Math.round(living.percent)}%)`:living.level==='warn'?`Chi sinh hoạt đã dùng ${Math.round(living.percent)}%, còn ${money(living.remaining)}`:living.level==='pace'?`Theo đà chi, sinh hoạt sẽ vượt hạn mức: dự kiến ${money(Math.round(living.projected))} / ${money(living.limit)}`:`${others.length} hạng mục cần chú ý`;
        return `<div class="budget-banner ${alert.level}"><i data-lucide="${alert.level==='over'?'octagon-alert':'triangle-alert'}"></i><div><b>Ngân sách ${esc(alert.groupName)} ${monthShort(alert.month)}</b><span>${main}${others.length&&living.level!=='none'&&names?` · ${others.length} hạng mục cần chú ý: ${esc(names)}${others.length>4?'…':''}`:''}</span></div><button type="button" data-budget-open="${esc(alert.groupId)}">Xem chi tiết</button></div>`;
      }).join('');box.hidden=false;lucide.createIcons();
    }catch{box.hidden=true}
  }
  $('#budgetBanner').addEventListener('click',event=>{const button=event.target.closest('[data-budget-open]');if(!button)return;if(button.dataset.budgetOpen===state.currentProfileId)return openReportView('budget');location.hash='#reports-budget';switchProfile(button.dataset.budgetOpen)});
  // Cảnh báo ngay lúc nhập một khoản chi: nó làm ngân sách chung của nhóm thay đổi thế nào (chỉ khi thêm mới).
  let budgetCheckTimer=null,budgetCheckSeq=0;
  function budgetWarnText(group,item){
    const base=`Ngân sách ${esc(group.groupName)} ${monthShort(group.month)} · ${esc(item.name)}: ${money(item.spentAfter)} / ${money(item.limit)} (${Math.round(item.percentAfter)}%)`;
    if(item.remainingAfter<0)return `${base}. Vượt hạn mức ${money(-item.remainingAfter)}.`;
    if(item.remainingAfter===0)return `${base}. Hết ngân sách.`;
    if(item.levelAfter==='warn')return `${base}. Sắp hết, còn ${money(item.remainingAfter)}.`;
    return `${base}. Theo đà chi hiện tại, tháng này sẽ vượt hạn mức.`;
  }
  async function runBudgetCheck(){
    const box=$('#txnBudgetWarn');if(!box)return;const hide=()=>{box.hidden=true;box.innerHTML=''};
    if(state.type!=='expense'||state.editingTransactionId||!$('#addTxnModal').classList.contains('open'))return hide();
    const amount=readAmountInput(),category=$('#txnCategory').value,parsed=parseVietnamDateTime($('#txnDate').value);
    if(!(amount>0)||!category||!parsed)return hide();
    const seq=++budgetCheckSeq;
    try{
      const groups=(await api(`/budget/check?amount=${amount}&category=${encodeURIComponent(category)}&description=${encodeURIComponent($('#txnNote')?.value||'')}&tags=${encodeURIComponent($('#txnTags')?.value||'')}&date=${parsed.iso.slice(0,10)}`)).data;if(seq!==budgetCheckSeq)return;
      const order=['over','warn','pace'],lines=[];
      for(const group of groups){const risky=group.items.filter(item=>order.includes(item.levelAfter)).sort((a,b)=>order.indexOf(a.levelAfter)-order.indexOf(b.levelAfter));if(risky.length)lines.push({level:risky[0].levelAfter,html:budgetWarnText(group,risky[0])})}
      if(!lines.length)return hide();
      box.className=`budget-warn ${lines.sort((a,b)=>order.indexOf(a.level)-order.indexOf(b.level))[0].level}`;box.innerHTML=lines.map(line=>`<div><i data-lucide="${line.level==='over'?'octagon-alert':'triangle-alert'}"></i><span>${line.html}</span></div>`).join('');box.hidden=false;lucide.createIcons();
    }catch{hide()}
  }
  // Giữ chỗ mềm cho mục tiêu (link một phần trỏ thẳng vào ví): khoản tiền ra làm số dư xuống dưới phần đang giữ thì nhắc. Chỉ cảnh báo, không chặn.
  let goalReserveCache={profile:null,at:0,list:null};
  async function goalReserveList(){
    if(goalReserveCache.profile===state.currentProfileId&&Date.now()-goalReserveCache.at<60_000)return goalReserveCache.list;
    const list=(await api('/goals/reservations')).data||[];goalReserveCache={profile:state.currentProfileId,at:Date.now(),list};return list;
  }
  async function runGoalReserveCheck(){
    const box=$('#txnGoalWarn');if(!box)return;const hide=()=>{box.hidden=true;box.innerHTML=''};
    if(!['expense','transfer','lend','repay'].includes(state.type)||state.editingTransactionId||!$('#addTxnModal').classList.contains('open'))return hide();
    const amount=readAmountInput(),sourceId=$('#txnSourceAccount').value,account=(state.assets||[]).find(item=>String(item.id)===String(sourceId));
    if(!(amount>0)||!account)return hide();
    try{
      const reserved=(await goalReserveList()).find(item=>String(item.accountId)===String(account.id));
      const warning=GOALS.spendWarning({accountName:account.name,balance:account.balance,amount,reserved});
      if(!warning||$('#txnSourceAccount').value!==sourceId)return hide();
      box.innerHTML=`<div><i data-lucide="piggy-bank"></i><span>${esc(warning.text)} Vẫn lưu được; sau đó bù lại hoặc giảm phần giữ chỗ ở trang Mục tiêu.</span></div>`;box.hidden=false;lucide.createIcons();
    }catch{hide()}
  }
  const scheduleBudgetCheck=()=>{clearTimeout(budgetCheckTimer);budgetCheckTimer=setTimeout(()=>{runBudgetCheck();runGoalReserveCheck()},350)};
  // Ô "Chi lớn / chỉ chi một lần trong năm": bật/tắt thẻ "chi lớn năm" trong ô Thẻ; ngân sách nhận khoản này vào Chi lớn theo năm nhờ từ khóa cùng tên.
  const BIG_TAG='chi lớn năm',tagValues=()=>$('#txnTags').value.split(',').map(item=>item.trim()).filter(Boolean);
  function syncBigFlag(){const box=$('#txnBigFlag');if(box)box.checked=tagValues().some(item=>item.toLowerCase()===BIG_TAG)}
  $('#txnBigFlag').addEventListener('change',()=>{const rest=tagValues().filter(item=>item.toLowerCase()!==BIG_TAG);if($('#txnBigFlag').checked)rest.push(BIG_TAG);$('#txnTags').value=rest.join(', ');scheduleBudgetCheck()});
  $('#txnTags').addEventListener('input',()=>{syncBigFlag();scheduleBudgetCheck()});
  ['input','change','click'].forEach(name=>$('#addTxnModal').addEventListener(name,scheduleBudgetCheck));
  function billStatus(row){
    if(!row.active)return {className:'paused',label:'Tạm dừng'};
    if(row.paid)return {className:'paid',label:`Đã thanh toán ${row.paidDates.map(item=>formatDay(item.date)).join(', ')}`};
    if(!row.nextDate)return {className:'',label:'Chưa xác định kỳ tới'};
    const days=Math.round((new Date(`${row.nextDate}T00:00:00`)-new Date(isoDate()+'T00:00:00'))/86400000);
    if(days<0)return {className:'overdue',label:`Quá hạn ${Math.abs(days)} ngày`};
    if(days===0)return {className:'due',label:'Đến hạn hôm nay'};
    return {className:days<=7?'due':'',label:`Còn ${days} ngày`};
  }
  function renderBills(){
    const summary=state.billSummary;
    if(summary){$('#billExpected').textContent=money(summary.expected);$('#billPaidCount').textContent=`${summary.paid} hóa đơn`;$('#billUnpaidCount').textContent=`${summary.unpaid} hóa đơn`}
    $('#billList').innerHTML=state.bills.map(row=>{
      const status=billStatus(row),amount=row.amountMin===row.amountMax?money(row.amountMin):`${money(row.amountMin)} – ${money(row.amountMax)}`;
      return `<div class="bill-row ${status.className}"><div class="bill-icon tone-${categoryIconMeta(row.name).tone}">${iconTag(categoryIconMeta(row.name))}</div><div class="bill-info"><span class="bill-name">${esc(row.name)}${memberChip(row)}</span><span class="bill-meta">${esc(row.repeatLabel)}${row.skip?` · bỏ ${row.skip} kỳ`:''} · kỳ tới ${formatDay(row.nextDate)}${row.rule?.auto?` · <span class="bill-auto-tag" title="Máy chủ tự ghi giao dịch mỗi kỳ đến hạn">tự động ${row.rule.direction==='invest'?`chuyển ${esc(row.rule.accountName)} → ${esc(row.rule.targetName)}`:`${row.rule.direction==='income'?'thu vào':'chi từ'} ${esc(row.rule.accountName)}`}</span>`:''}</span></div><span class="bill-status ${status.className}">${esc(status.label)}</span><span class="bill-amount">${amount}</span><div class="bill-actions"><button data-bill-action="pay" data-id="${row.id}" title="Ghi chép thanh toán"><i data-lucide="notebook-pen"></i></button><button data-bill-action="edit" data-id="${row.id}" title="Chỉnh sửa"><i data-lucide="pencil"></i></button><button class="danger" data-bill-action="delete" data-id="${row.id}" title="Xóa"><i data-lucide="trash-2"></i></button></div></div>`;
    }).join('')||'<div class="api-empty">Chưa có hóa đơn định kỳ nào. Bấm “Thêm hóa đơn” để theo dõi tiền nhà, internet, học phí...</div>';
    lucide.createIcons();
  }
  async function loadBills(){
    const month=$('#billMonth').value||currentMonth();
    $('#billList').innerHTML='<div class="api-empty">Đang tải dữ liệu...</div>';
    try{const result=await api(`/bills?month=${month}`);state.bills=result.data.rows;state.billSummary=result.data.summary;state.billOptions=result.data.rows;state.loadedAt.bills=Date.now();renderBills()}
    catch(error){$('#billList').innerHTML=`<div class="api-empty api-error">${esc(error.message)}</div>`;toast(error.message,true)}
  }
  async function ensureBudgetOptions(){
    if(state.budgetOptions)return fillBudgetSelect();
    try{const result=await api(`/budgets?month=${currentMonth()}`);state.budgetOptions=result.data.rows;fillBudgetSelect()}catch(error){}
  }
  function fillBudgetSelect(){
    const select=$('#txnBudget'),current=select.value,currentLabel=select.selectedOptions[0]?.textContent||'';
    select.innerHTML='<option value="">Không thuộc ngân sách nào</option>'+(state.budgetOptions||[]).filter(item=>item.active).map(item=>`<option value="${item.id}">${esc(item.name)}</option>`).join('');
    if(!current)return;
    if(![...select.options].some(option=>option.value===current))select.add(new Option(currentLabel||'Ngân sách đã tắt',current));
    select.value=current;
  }
  async function ensureBillOptions(){
    if(state.billOptions)return fillBillSelect();
    try{const result=await api(`/bills?month=${currentMonth()}`);state.billOptions=result.data.rows;fillBillSelect()}catch(error){}
  }
  function fillBillSelect(){
    const select=$('#txnBill'),current=select.value,currentLabel=select.selectedOptions[0]?.textContent||'';
    select.innerHTML='<option value="">Không thuộc hóa đơn nào</option>'+(state.billOptions||[]).filter(item=>item.active).map(item=>`<option value="${item.id}">${esc(item.name)}</option>`).join('');
    if(!current)return;
    if(![...select.options].some(option=>option.value===current))select.add(new Option(currentLabel||'Hóa đơn đã tắt',current));
    select.value=current;
  }
  function setAdvancedOpen(open){$('#txnAdvanced').hidden=!open;$('#txnMoreDetail').textContent=open?'Ẩn chi tiết':'Thêm chi tiết'}
  function renderSearchBanner(){
    const banner=$('#txnSearchBanner'),meta=state.searchMeta;
    if(!meta){banner.hidden=true;return}
    banner.hidden=false;
    $('#txnSearchBannerText').textContent=`Tìm “${meta.query}” trong toàn bộ dữ liệu · ${Number(meta.total).toLocaleString('vi-VN')} kết quả`;
    $('#txnSearchPager').hidden=meta.pages<=1;
    $('#txnSearchPageLabel').textContent=`${meta.page}/${meta.pages}`;
    $('#txnSearchPrev').disabled=meta.page<=1;$('#txnSearchNext').disabled=meta.page>=meta.pages;
  }
  async function runSearch(page=1){
    const query=($('#txnSearch').value||'').trim();
    if(query.length<2)return clearSearch();
    $('#txnSearchBanner').hidden=false;$('#txnSearchBannerText').textContent='Đang tìm trong toàn bộ dữ liệu…';$('#txnSearchPager').hidden=true;
    try{const result=await api(`/search?query=${encodeURIComponent(query)}&page=${page}`);state.searchResults=result.data;state.searchMeta=result.meta;state.txnPage=1;renderTransactions();lucide.createIcons()}
    catch(error){state.searchResults=null;state.searchMeta=null;toast(error.message,true);renderTransactions();lucide.createIcons()}
  }
  function clearSearch(){state.searchResults=null;state.searchMeta=null;state.txnPage=1;renderTransactions();lucide.createIcons()}
  function transactionRowBalances(){
    const balances=new Map(),running=new Map(),accounts=[...state.assets,...state.debts];
    const openAccount=id=>{
      if(id===null||id===undefined||id==='')return null;
      const key=String(id);
      if(!running.has(key)){const account=accounts.find(item=>String(item.id)===key);if(!account)return null;running.set(key,Number(account.balance||0))}
      return key;
    };
    for(const t of state.txns){
      const amount=Number(t.amount||0),effects=[];
      if(t.type==='deposit')effects.push([t.destinationId,amount]);
      else if(t.type==='withdrawal')effects.push([t.sourceId,-amount]);
      else if(t.type==='transfer'){effects.push([t.sourceId,-amount]);effects.push([t.destinationId,amount])}
      for(const [accountId,delta] of effects){
        const key=openAccount(accountId);if(key===null)continue;
        const before=running.get(key);
        balances.set(`${t.id}:${t.journalId}:${key}`,before);
        running.set(key,before-delta);
      }
    }
    return balances;
  }
  // Xem lịch sử của tài khoản đầu tư: tổng thu/chi không phản ánh gì (chuyển khoản không tính), nên đổi sang nạp/rút và lãi/lỗ.
  const PNL_CATEGORIES=['lãi lỗ đầu tư','tiền lãi','thua lỗ đầu tư'],investKindName={gold:'Vàng',securities:'Chứng khoán',forex:'Ngoại tệ',realEstate:'Bất động sản'};
  function transferLabel(transaction,account){
    if(!account)return {category:'Chuyển khoản',subcategory:''};
    const trade=/\[WALLET_TRADE\]\{[^\n]*?"side":"(buy|sell)"/.exec(transaction.notes||''),incoming=String(transaction.destinationId)===String(account.id);
    const land=account.group==='realEstate';return {category:trade?(trade[1]==='buy'?'Mua':'Bán'):(incoming?(land?'Đầu tư thêm':'Nạp tiền'):(land?'Thu tiền về':'Rút tiền')),subcategory:investKindName[account.group]||''};
  }
  function renderTransactionSummary(rows,income,expense,account){
    const labels=account?['Nạp / mua vào','Rút / bán ra','Lãi/lỗ hạch toán']:['Tổng thu','Tổng chi','Số dư'],id=account&&String(account.id);
    $$('.txn-summary-strip .strip-label').forEach((node,index)=>{node.textContent=labels[index]});
    $('.txn-summary-strip').classList.toggle('invest-mode',Boolean(account));
    if(!account){$('#totalIncome').textContent=money(income);$('#totalExpense').textContent=money(expense);const net=$('#netBalance');net.textContent=money(income-expense);net.className='strip-val';return}
    let moneyIn=0,moneyOut=0,pnl=0;
    for(const row of rows){
      const amount=Number(row.amount)||0,profit=PNL_CATEGORIES.includes(String(row.category||'').toLowerCase());
      if(profit)pnl+=row.type==='deposit'?amount:row.type==='withdrawal'?-amount:0;
      else if(String(row.destinationId)===id)moneyIn+=amount;
      else if(String(row.sourceId)===id)moneyOut+=amount;
    }
    $('#totalIncome').textContent=money(moneyIn);$('#totalExpense').textContent=money(moneyOut);
    const net=$('#netBalance');net.textContent=`${pnl>0?'+':''}${money(pnl)}`;net.className=`strip-val ${pnl<0?'neg':pnl>0?'pos':''}`;
  }
  function renderInvestNote(account){
    const note=$('#txnInvestNote');
    if(!account){note.hidden=true;note.innerHTML='';return}
    note.hidden=false;note.innerHTML=`<i data-lucide="trending-up"></i><span><b>${esc(account.name)}</b> là tài khoản đầu tư (${investKindName[account.group]}). Mua/bán, nạp/rút và hạch toán lãi/lỗ thực hiện ở tab Đầu tư.</span><button type="button" class="health-link-btn" data-invest-open="${account.id}"><i data-lucide="arrow-right"></i> Mở trang tài khoản</button>`;
  }
  function renderTransactions() {
    renderTransactionCategoryFilter();
    renderBudgetFilterBar();
    renderSearchBanner();
    const searching=Array.isArray(state.searchResults),source=searching?state.searchResults:state.txns;
    const rowBalances=searching?new Map():transactionRowBalances();
    const filterAccountId=$('#txnAccountFilter')?.value||'',filterAccount=filterAccountId?state.assets.find(item=>String(item.id)===filterAccountId):null,investAccount=filterAccount&&isInvestAccount(filterAccount)&&!searching?filterAccount:null;
    const memberSelect=$('#txnMemberFilter'),memberLabels=[...new Set(state.txns.map(item=>item.profileLabel).filter(Boolean))];
    if(memberSelect){$('#txnMemberWrap').hidden=!memberLabels.length;if(memberLabels.length&&memberSelect.options.length!==memberLabels.length+1){const keep=memberSelect.value;memberSelect.innerHTML='<option value="">Tất cả</option>'+memberLabels.map(label=>`<option value="${esc(label)}">${esc(label)}</option>`).join('');memberSelect.value=memberLabels.includes(keep)?keep:''}}
    const memberFilter=memberLabels.length?memberSelect?.value||'':'';
    const query=searching?'':($('#txnSearch')?.value||'').trim().toLowerCase(),accountId=$('#txnAccountFilter')?.value||'',type=$('#txnTypeFilter')?.value||'',categoryFilter=parseTransactionCategoryValue($('#txnCategoryFilter')?.value||''),filtered=budgetScoped(source.filter(t=>{const path=transactionCategoryPath(t);return (!query||`${t.description} ${path.category} ${path.subcategory} ${t.sourceName} ${t.destinationName}`.toLowerCase().includes(query))&&(!accountId||String(t.sourceId)===accountId||String(t.destinationId)===accountId)&&(!type||t.type===type)&&(!memberFilter||t.profileLabel===memberFilter)&&(!categoryFilter.category||path.category===categoryFilter.category)&&(!categoryFilter.subcategory||path.subcategory===categoryFilter.subcategory)}));
    if(state.focusTxnId){const index=filtered.findIndex(t=>String(t.id)===state.focusTxnId);if(index>=0)state.txnPage=Math.floor(index/state.txnPageSize)+1}
    const pages=Math.max(1,Math.ceil(filtered.length/state.txnPageSize));state.txnPage=Math.min(state.txnPage,pages);const start=(state.txnPage-1)*state.txnPageSize,visible=filtered.slice(start,start+state.txnPageSize);
    $('#txnTableBody').innerHTML = visible.map(t => { const inc=t.type==='deposit', exp=t.type==='withdrawal', touches=[t.sourceId,t.destinationId].map(String),accountId=filterAccountId&&touches.includes(filterAccountId)?filterAccountId:String(inc?t.destinationId:t.sourceId),accountName=t.type==='transfer'?`${t.sourceName} → ${t.destinationName}`:(accountId===String(t.destinationId)?t.destinationName:t.sourceName),account=[...state.assets,...state.debts].find(item=>String(item.id)===accountId),path=t.type==='transfer'?transferLabel(t,investAccount):DEBT_UI_LABELS[transactionUiType(t)]?{category:DEBT_UI_LABELS[transactionUiType(t)],subcategory:''}:transactionCategoryPath(t);return `<tr data-txn-row="${t.id}"><td class="date-cell">${new Date(t.date).toLocaleDateString('vi-VN')}</td><td><div class="txn-category-icon tone-${transactionIconMeta(t).tone}">${iconTag(transactionIconMeta(t))}</div><span class="txn-category-label">${esc(path.category)}${path.subcategory?`<small>${esc(path.subcategory)}</small>`:''}</span></td><td class="num-col ${inc?'pos':exp?'neg':''}">${inc?'+':exp?'-':''}${money(t.amount)}</td><td><div class="mini-acc txn-account-cell"><i data-lucide="wallet"></i><div><span>${esc(accountName)}${memberChip(t)}</span>${account&&rowBalances.has(`${t.id}:${t.journalId}:${accountId}`)?`<small class="txn-account-balance ${Number(rowBalances.get(`${t.id}:${t.journalId}:${accountId}`))<0?'neg':''}">Số dư${t.type==='transfer'?` ${esc(account.name)}`:''}: ${money(rowBalances.get(`${t.id}:${t.journalId}:${accountId}`))}</small>`:''}</div></div></td><td class="note-cell">${originBadge(t)}${esc(t.description||'—')}</td><td><div class="txn-row-actions"><button data-txn-action="clone" data-id="${t.id}" data-journal="${t.journalId}" title="Nhân bản"><i data-lucide="copy-plus"></i></button><button data-txn-action="edit" data-id="${t.id}" data-journal="${t.journalId}" title="Chỉnh sửa"><i data-lucide="pencil"></i></button><button data-txn-action="delete" data-id="${t.id}" data-journal="${t.journalId}" title="Xóa"><i data-lucide="trash-2"></i></button></div></td></tr>`; }).join('') || '<tr><td colspan="6" class="api-empty">Không có giao dịch phù hợp.</td></tr>';
    const income=filtered.filter(t=>t.type==='deposit'&&!isDebtMovement(t)).reduce((s,t)=>s+Number(t.amount),0), expense=filtered.filter(t=>t.type==='withdrawal'&&!isDebtMovement(t)).reduce((s,t)=>s+Number(t.amount),0);
    renderTransactionSummary(filtered,income,expense,investAccount);renderInvestNote(investAccount);
    $('#txnCount').textContent=String(filtered.length);$('#txnPageRange').textContent=filtered.length?`${start+1} - ${Math.min(start+state.txnPageSize,filtered.length)}`:'0 - 0';['txnFirstPage','txnPrevPage'].forEach(id=>$('#'+id).disabled=state.txnPage===1);['txnNextPage','txnLastPage'].forEach(id=>$('#'+id).disabled=state.txnPage===pages);
    const recent=$('.txn-card .txn-list');
    if(recent)recent.innerHTML=state.monthTxns.filter(t=>!(t.tags||[]).includes('homewallet-provision')).slice(0,5).map(t=>`<div class="txn-row"><div class="txn-icon tone-${transactionIconMeta(t).tone}">${iconTag(transactionIconMeta(t))}</div><div class="txn-info"><span class="txn-name">${originBadge(t)}${esc(t.description)}</span><span class="txn-date">${new Date(t.date).toLocaleDateString('vi-VN')}</span></div><span class="txn-amount ${t.type==='deposit'?'pos':'neg'}">${t.type==='deposit'?'+':'-'}${money(t.amount)}</span></div>`).join('');
    if(state.focusTxnId){const row=$(`#txnTableBody [data-txn-row="${state.focusTxnId}"]`);if(row){row.classList.add('txn-row-focus');row.scrollIntoView({block:'center'})}}
    drawChart();
  }
  function drawChart(){
    const canvas=$('#incomeExpenseChart'); if(!canvas||typeof Chart==='undefined')return;
    const rows=state.cashflow.slice(-state.chartMonths), labels=rows.map(row=>{const [year,month]=row.month.split('-');return `T${Number(month)}/${year.slice(2)}`}), income=rows.map(row=>row.income), expense=rows.map(row=>row.expense);
    if(state.chart)state.chart.destroy(); state.chart=new Chart(canvas,{type:'bar',data:{labels,datasets:[{label:'Thu nhập',data:income,backgroundColor:'rgba(16,185,129,.75)',borderRadius:3},{label:'Chi tiêu',data:expense,backgroundColor:'rgba(239,68,68,.7)',borderRadius:3}]},options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{position:'top',labels:{boxWidth:12,font:{size:11}}},tooltip:{callbacks:{label:c=>`${c.dataset.label}: ${money(c.raw)}`}}},scales:{x:{grid:{display:false}},y:moneyAxis([...income,...expense])}}});
  }
  const DEBT_GROUPS=[[1,'Nhóm 1 · Thu hồi được','#10b981'],[2,'Nhóm 2 · Khó thu hồi','#f59e0b'],[3,'Nhóm 3 · Rất khó thu hồi','#ef4444'],[5,'Nhóm 5 · Không thể thu hồi','#7f1d1d']];
  const isUnrecoverable=account=>account.override===5||account.level===5;
  const isOpenDebt=account=>account.balance>0.5;
  const debtMoney=value=>`${(value/1e6).toLocaleString('vi-VN',{maximumFractionDigits:value>=1e8?0:1})}tr`;
  function renderDebts() {
    if(!state.debtReport)return;
    const internalCard=$('#debtInternalCard'),internal=state.debtReport.internal;
    if(internalCard){
      if(internal&&internal.pairs&&internal.pairs.length){
        internalCard.hidden=false;
        internalCard.innerHTML=`<div class="report-card-heading"><div><h3>Công nợ nội bộ trong nhóm</h3><p>Đã tự động loại trừ khỏi Tổng tài sản, Tổng nợ và Tỷ lệ trả nợ của nhóm</p></div><strong>${money(internal.totalMatched)}</strong></div>`
          +`<div class="debt-internal-list">${internal.pairs.map(pair=>`<div class="debt-internal-row"><div class="debt-internal-names"><strong>${esc(pair.lenderLabel)}</strong><span>cho</span><strong>${esc(pair.borrowerLabel)}</strong><span>vay</span></div><div class="debt-internal-right"><span class="debt-internal-amount">${money(pair.amount)}</span>${pair.matched?'<span class="debt-reconcile-pill ok">Khớp 2 hồ sơ</span>':`<span class="debt-reconcile-pill warn" title="Bên cho vay ghi ${money(pair.receivable)}, bên đi vay ghi ${money(pair.payable)}">Lệch ${signedMoney(pair.diff)}</span>`}</div></div>`).join('')}</div>`;
      }else{internalCard.hidden=true;internalCard.innerHTML=''}
    }
    const lending=state.debtReport.lending,policy=lending.policy,maxOpen=Math.max(1,...lending.rows.filter(isOpenDebt).map(account=>account.balance));
    // Ô chọn nhóm: mặc định tự động theo tuổi nợ (hiện nhóm xấu nhất của khách nợ); chọn nhóm cụ thể là ghi đè thủ công từ hôm nay.
    const levelSelect=account=>`<select class="debt-level level-${account.override||account.level}" data-debt-level="${account.id}" aria-label="Nhóm thu hồi của ${esc(account.name)}" title="Mặc định Tự động theo tuổi nợ; chọn một nhóm để ghi đè thủ công từ hôm nay"><option value="auto"${account.override?'':' selected'}>Tự động · Nhóm ${account.autoLevel||account.level}</option>${DEBT_GROUPS.map(([value,label])=>`<option value="${value}"${account.override===value?' selected':''}>${label} (thủ công)</option>`).join('')}</select>`;
    // Thanh xếp chồng theo nhóm: độ dài tỷ lệ với dư nợ của khách so với khách nợ nhiều nhất, màu theo nhóm. Khoản đã tất toán không có nhóm.
    const stackBar=account=>`<span class="debt-stackbar" style="width:${Math.max(6,account.balance/maxOpen*100)}%">${DEBT_GROUPS.filter(([value])=>account.groups[value]>0.5).map(([value,label,color])=>`<i style="flex:${account.groups[value]};background:${color}" title="${label}: ${money(account.groups[value])}"></i>`).join('')}</span>`;
    const groupPills=account=>[1,2,3,5].filter(value=>account.groups[value]>0.5).map(value=>`<span class="debt-group-pill level-${value}">Nhóm ${value}: ${money(account.groups[value])}</span>`).join('');
    const debtRow=(key,action,label,account)=>{const open=isOpenDebt(account),lend=key==='lending',isInternal=Boolean(account.internal),tools=isInternal?'':`<div class="debt-row-tools"><button type="button" class="debt-icon-btn" data-debt-rename="${account.id}" data-name="${esc(account.name)}" title="Đổi tên ${esc(account.name)}"><i data-lucide="pencil"></i></button><button type="button" class="debt-icon-btn danger" data-debt-delete="${account.id}" data-name="${esc(account.name)}" title="Xóa ${esc(account.name)}"><i data-lucide="trash-2"></i></button></div>`;return `<div class="debt-row"><button class="debt-account-link" data-debt-history="${account.id}" title="Xem lịch sử ${esc(account.name)}"><div class="debt-avatar ${lend?'bg-purple':'bg-orange'}">${esc(account.name.slice(0,2).toUpperCase())}</div><div class="debt-info"><span class="debt-name">${esc(account.name)}${isInternal?' <span class="debt-internal-badge">Nội bộ</span>':''}${memberChip(account)}</span><span class="debt-row-meta">${account.settled?`${lend?'Đã thu':'Đã trả'} ${money(account.settled)}`:'Chưa có khoản tất toán trong kỳ'}${lend&&open&&account.oldest?` · cho vay từ ${formatDay(account.oldest)}`:''}${isInternal&&lend&&open?' · miễn dự phòng':''}</span>${lend&&open&&!isInternal?`${stackBar(account)}<span class="debt-group-pills">${groupPills(account)}</span>`:''}</div></button>${lend&&open&&!isInternal?levelSelect(account):''}${open?`<span class="debt-amount ${lend?'pos':'neg'}">${money(account.balance)}${lend&&account.provision>0?`<small>Dự phòng ${money(account.provision)}</small>`:''}</span><button class="debt-quick-action" data-debt-action="${action}" data-id="${account.id}" data-counterparty="${esc(account.counterpartyProfileId||'')}"><i data-lucide="${lend?'hand-coins':'circle-dollar-sign'}"></i>${label}</button>`:'<span class="debt-amount muted">Đã tất toán</span>'}${tools}</div>`};
    // Khách nợ đã về 0 không còn nhóm: gộp vào mục "Đã thu xong/Đã trả xong" thu gọn, chỉ để xem lại lịch sử.
    const renderSection=(key,action,label)=>{
      const data=state.debtReport[key],prefix=key==='lending'?'lending':'owing',allOpen=data.rows.filter(isOpenDebt),bad=key==='lending'?allOpen.filter(isUnrecoverable):[],open=allOpen.filter(account=>!bad.includes(account)),done=data.rows.filter(account=>!isOpenDebt(account));
      $('#'+prefix+'Outstanding').textContent=money(data.outstanding);$('#'+prefix+'Settled').textContent=money(data.settled);$('#'+prefix+'Total').textContent=money(data.total);$('#'+prefix+'Tracked').textContent=`(${money(data.outstanding)})`;$('#'+prefix+'Progress').style.width=`${data.progress}%`;
      $('#'+prefix+'DebtList').innerHTML=open.map(account=>debtRow(key,action,label,account)).join('')||`<div class="api-empty">Không có khoản ${key==='lending'?'cần thu':'cần trả'} đang mở.</div>`;
      if(key==='lending'){$('#lendingBadBox').hidden=!bad.length;$('#lendingBadCount').textContent=`(${bad.length} · ${money(bad.reduce((sum,account)=>sum+account.balance,0))})`;$('#lendingBadList').innerHTML=bad.map(account=>debtRow(key,action,label,account)).join('')}
      $('#'+prefix+'DoneBox').hidden=!done.length;$('#'+prefix+'DoneCount').textContent=`(${done.length})`;$('#'+prefix+'DoneList').innerHTML=done.map(account=>debtRow(key,action,label,account)).join('');
    };
    renderSection('lending','collect','Thu nợ');renderSection('owing','repay','Trả nợ');
    renderLendingVisuals(lending,policy);
    attachStaticTips();lucide.createIcons();
  }
  // Biểu đồ cho vay: cơ cấu theo nhóm (nhóm không còn số dư thì ẩn), diễn biến 12 tháng và thanh từ phải thu gốc đến giá trị thuần.
  function renderLendingVisuals(lending,policy){
    state.debtCharts=state.debtCharts||{};for(const chart of Object.values(state.debtCharts))chart?.destroy();state.debtCharts={};
    const gross=lending.outstanding,visible=gross>0.5||lending.booked>0.5;
    $('#lendingVisuals').hidden=!visible;$('#lendingProvision').hidden=!visible;
    if(!visible)return;
    const ranges={1:`đến ${policy.level2Months} tháng`,2:`${policy.level2Months}–${policy.level3Months} tháng`,3:`trên ${policy.level3Months} tháng`,5:'chọn thủ công'},groups=DEBT_GROUPS.filter(([value])=>lending.byLevel[value]>0.5);
    $('#lendingDonutCenter').innerHTML=`<span>Phải thu gốc</span><strong>${money(gross)}</strong>`;
    $('#lendingLegend').innerHTML=groups.map(([value,label,color])=>`<div class="debt-legend-row"><i style="background:${color}"></i><div><b>${label}${tip('debt.group'+value)}</b><small><strong>${money(lending.byLevel[value])}</strong> · ${pctText(lending.byLevel[value]/gross,1)}</small><small>${ranges[value]} · dự phòng ${pctText(policy.rates[value]||0,0)}</small></div></div>`).join('');
    // Dự phòng: gốc = giá trị thuần + dự phòng đã ghi; phần cần lập thêm (nếu có) vẽ gạch chéo.
    const net=gross-lending.booked,pending=Math.max(0,lending.provision-lending.booked),booked=Math.min(Math.max(0,lending.booked),gross),pendingShown=Math.min(pending,Math.max(0,gross-booked)),netShown=Math.max(0,gross-booked-pendingShown),gap=lending.provision-lending.booked;
    const seg=(cls,value,label)=>value>0.5?`<i class="${cls}" style="flex:${value}" title="${label}: ${money(value)}"></i>`:'';
    $('#lendingProvision').innerHTML=`<div class="report-card-heading"><div><h3>Từ phải thu gốc đến giá trị thuần${tip('debt.waterfall')}</h3><p>Dự phòng làm giảm giá trị tính vào tài sản, khoản nợ vẫn còn và vẫn đòi</p></div></div>`
      +`<div class="debt-waterfall">${seg('net',netShown,'Giá trị thuần')}${seg('booked',booked,'Dự phòng đã ghi sổ')}${seg('pending',pendingShown,'Cần lập thêm')}</div>`
      +`<div class="debt-provision-grid"><div><span>Phải thu gốc${tip('debt.gross')}</span><strong>${money(gross)}</strong></div><div><span>Dự phòng cần lập${tip('debt.required')}</span><strong>${money(lending.provision)}</strong></div><div><span>Dự phòng đã ghi sổ${tip('debt.booked')}</span><strong class="neg">${money(lending.booked)}</strong></div><div><span>Giá trị thuần (tính vào tài sản)${tip('debt.net')}</span><strong class="pos">${money(net)}</strong></div></div>`
      +`<p class="health-note">${policy.enabled?`Tự động ghi bút toán từ tháng ${policy.since}: trích lập khi lần cho vay quá ${policy.level2Months}/${policy.level3Months} tháng, hoàn nhập khi thu được nợ. Trích lập dự phòng không bằng tiền: không trừ tiền ở tài khoản ngân hàng hay ví nào, chỉ ghi nhận ước tính tổn thất bằng bút toán ở tài khoản “Dự phòng phải thu khó đòi” (số dư âm làm giảm tài sản), không tính vào thu/chi.${Math.abs(gap)>1?` Đang lệch ${signedMoney(Math.round(gap))} so với số cần lập, sẽ được cân lại ở lần chạy tới.`:''}`:`Tự động ghi bút toán đang tắt (debtProvision.enabled trong health-config.json).`}</p>`;
    if(typeof Chart==='undefined')return;
    state.debtCharts.donut=new Chart($('#lendingDonut'),{type:'doughnut',data:{labels:groups.map(([,label])=>label),datasets:[{data:groups.map(([value])=>lending.byLevel[value]),backgroundColor:groups.map(([,,color])=>color),borderColor:'#fff',borderWidth:2}]},options:{responsive:true,maintainAspectRatio:false,cutout:'68%',plugins:{legend:{display:false},tooltip:{callbacks:{label:context=>`${money(context.raw)} · ${pctText(context.raw/gross,1)}`}}}}});
    // Diễn biến: chỉ vẽ nhóm từng có số dư trong 12 tháng; đường dự phòng đã ghi sổ cùng trục tiền.
    const trend=lending.trend,used=DEBT_GROUPS.filter(([value])=>trend.some(point=>point.groups[value]>0.5)),labels=trend.map((point,index)=>index===trend.length-1?'Hôm nay':monthLabel(point.date.slice(0,7)));
    state.debtCharts.trend=new Chart($('#lendingTrend'),{type:'bar',data:{labels,datasets:[...used.map(([value,label,color])=>({type:'bar',label,data:trend.map(point=>point.groups[value]),backgroundColor:color,borderRadius:3,stack:'debt',order:2})),{type:'line',label:'Dự phòng đã ghi sổ',data:trend.map(point=>point.booked),borderColor:'#4f46e5',backgroundColor:'#4f46e5',borderWidth:2,pointRadius:3,tension:.2,order:1}]},options:{responsive:true,maintainAspectRatio:false,interaction:{mode:'index',intersect:false},plugins:{legend:{position:'bottom',labels:{boxWidth:12,font:{size:11}}},tooltip:{callbacks:{label:context=>`${context.dataset.label}: ${money(context.raw)}`,footer:items=>{const point=trend[items[0]?.dataIndex];return point?`Tổng phải thu ${money(point.groups[1]+point.groups[2]+point.groups[3]+(point.groups[5]||0))}`:''}}}},scales:{x:{stacked:true,grid:{display:false}},y:{stacked:true,ticks:{callback:value=>debtMoney(Number(value))}}}}});
  }
  async function loadDebtReport(force=false){const period=$('#debtPeriod')?.value||'all';$('#lendingDebtList').innerHTML=$('#owingDebtList').innerHTML='<div class="api-empty">Đang tải dữ liệu...</div>';try{const result=await api(`/debt-report?period=${period}${force?'&refresh=1':''}`);state.debtReport=result.data;state.debts=[...result.data.lending.rows,...result.data.owing.rows].map(item=>({...item,active:true,type:'liabilities',typeLabel:'liabilities'}));renderTransactionAccountOptions();renderDebts()}catch(error){const message=`<div class="api-empty api-error">${esc(error.message)}</div>`;$('#lendingDebtList').innerHTML=$('#owingDebtList').innerHTML=message;toast(error.message,true)}}
  function generalReportRange(){const period=$('#reportPeriod')?.value||'year',end=new Date(),start=new Date(end);if(period==='all')return {start:'2000-01-01',end:isoDate(end)};if(period==='year')start.setMonth(0,1);else start.setDate(start.getDate()-(Number(period)-1));return {start:isoDate(start),end:isoDate(end)}}
  // Nhóm hạng mục chi (sinh hoạt, đầu tư, khấu hao...) lấy từ /api/health để Báo cáo gom chi tiêu và tính tỷ lệ tiết kiệm giống Sức khỏe tài chính.
  const expenseGroupOf=transaction=>state.health?.categories?.map[transaction.category]||'living';
  const reportGroupLabel=key=>state.health?.categories?.groups.find(group=>group.key===key)?.label||key;
  function reportCategories(transactions,type,groupOf=null){const values=new Map();for(const transaction of transactions){if(transaction.type!==type)continue;const path=transactionCategoryPath(transaction),name=path.category,amount=Number(transaction.amount||0);if(!values.has(name))values.set(name,{amount:0,children:new Map(),groups:new Map()});const item=values.get(name);item.amount+=amount;if(groupOf){const group=groupOf(transaction);item.groups.set(group,(item.groups.get(group)||0)+amount)}if(path.subcategory)item.children.set(path.subcategory,(item.children.get(path.subcategory)||0)+amount)}return [...values].map(([name,item])=>({name,amount:item.amount,group:[...item.groups].sort((a,b)=>b[1]-a[1])[0]?.[0]||null,children:[...item.children].map(([child,amount])=>({name:child,amount})).sort((a,b)=>b.amount-a.amount)})).sort((a,b)=>b.amount-a.amount)}
  function renderCategoryRanking(id,totalId,rows,type){const total=rows.reduce((sum,item)=>sum+item.amount,0),container=$('#'+id);$('#'+totalId).textContent=money(total);container.innerHTML=rows.map((item,index)=>{const percent=total?item.amount/total*100:0,children=item.children.map(child=>`<div class="report-subcategory-row report-row-link" role="button" tabindex="0" data-ranking-category="${esc(item.name)}" data-ranking-sub="${esc(child.name)}" title="Xem ghi chép ${esc(item.name)} › ${esc(child.name)}"><span>${esc(child.name)}</span><span>${money(child.amount)}</span><span>${item.amount?(child.amount/item.amount*100).toLocaleString('vi-VN',{maximumFractionDigits:1}):0}%</span></div>`).join('');return `<div class="report-category-group"><div class="report-category-row ${type} report-row-link" role="button" tabindex="0" data-ranking-category="${esc(item.name)}" title="Xem ghi chép ${esc(item.name)}"><div class="report-category-name"><span class="report-category-rank">${index+1}</span><span>${esc(item.name)}</span>${item.group&&item.group!=='living'?`<em class="report-group-badge">${esc(reportGroupLabel(item.group))}</em>`:''}</div><div class="report-category-bar"><span style="width:${percent}%"></span></div><span class="report-category-amount">${money(item.amount)}</span><span class="report-category-percent">${percent.toLocaleString('vi-VN',{maximumFractionDigits:1})}%</span></div>${children?`<div class="report-subcategory-list">${children}</div>`:''}</div>`}).join('')||'<div class="api-empty">Chưa có dữ liệu trong khoảng thời gian này.</div>'}
  async function openReportHistory(category,subcategory='',type='withdrawal'){const period=$('#reportPeriod').value;$('#txnSearch').value='';$('#txnAccountFilter').value='';$('#txnPeriod').value=period;$('#txnTypeFilter').value=type;$('#txnCategoryFilter').dataset.pending=transactionCategoryValue(category,subcategory);state.loadedAt.transactions=Date.now();$('#nav-transactions').click();await loadHistory();syncTransactionHash()}
  // Các báo cáo dùng bộ lọc thời gian (thu chi, chi tiêu, thu nhập) tính từ cùng một danh sách giao dịch.
  function renderPeriodReports(allTransactions){
    const transactions=allTransactions.filter(item=>!isDebtMovement(item)),income=transactions.filter(item=>item.type==='deposit'),expense=transactions.filter(item=>item.type==='withdrawal'),total=items=>items.reduce((sum,item)=>sum+Number(item.amount||0),0),incomeTotal=total(income),expenseTotal=total(expense);
    const exempt=new Set(state.health?.categories?.exempt||[]),exemptTotal=total(expense.filter(item=>exempt.has(expenseGroupOf(item)))),rate=incomeTotal>0?(incomeTotal-expenseTotal+exemptTotal)/incomeTotal:null,target=state.health?.flow?.target;
    $('#reportIncome').textContent=money(incomeTotal);$('#reportIncomeNote').textContent=`${income.length} giao dịch thu tiền`;$('#reportExpense').textContent=money(expenseTotal);$('#reportExpenseNote').textContent=`${expense.length} giao dịch chi tiền`;$('#reportNet').textContent=signedMoney(incomeTotal-expenseTotal);$('#reportNet').className=incomeTotal-expenseTotal<0?'neg':'pos';
    $('#reportSavingsRate').textContent=rate===null?'—':rate<-1?'< −100%':pctText(rate);$('#reportSavingsRate').className=rate===null||!target?'':rate>=target/100?'pos':'neg';$('#reportSavingsNote').textContent=rate===null?'Không có thu nhập trong kỳ':`${target?`Mốc ${target}%`:'Thu trừ chi, chia thu'}${exemptTotal>0?` · không trừ ${money(exemptTotal)} nhóm ${(state.health?.flow?.exemptLabels||[]).join('/')}`:''}`;
    const expenseCategories=reportCategories(transactions,'withdrawal',expenseGroupOf),incomeCategories=reportCategories(transactions,'deposit');
    renderCategoryRanking('reportExpenseCategories','reportExpenseCategoryTotal',expenseCategories,'expense');renderCategoryRanking('reportIncomeCategories','reportIncomeCategoryTotal',incomeCategories,'income');
    const groupTotals=new Map();for(const item of expense){const group=expenseGroupOf(item);groupTotals.set(group,(groupTotals.get(group)||0)+Number(item.amount||0))}
    const groups=(state.health?.categories?.groups||[{key:'living',label:'Chi phí sinh hoạt'}]).map(group=>({...group,amount:groupTotals.get(group.key)||0})).filter(group=>group.amount>0);
    $('#reportExpenseGroupTotal').textContent=money(expenseTotal);
    state.reportExpenseItems=expense;
    $('#reportExpenseGroups').innerHTML=groups.map(group=>`<div class="health-composition-row report-row-link" role="button" tabindex="0" data-expense-group="${esc(group.key)}" title="Xem ghi chép nhóm ${esc(group.label)}"><span>${esc(group.label)}${exempt.has(group.key)?'<small>không trừ khi tính tỷ lệ tiết kiệm</small>':''}</span><div class="health-bar thin"><span style="width:${expenseTotal?group.amount/expenseTotal*100:0}%"></span></div><strong>${money(group.amount)}</strong><em>${pctText(expenseTotal?group.amount/expenseTotal:null)}</em></div>`).join('')||'<div class="api-empty">Chưa có dữ liệu trong khoảng thời gian này.</div>';
    if(state.reportView!=='expense'||typeof Chart==='undefined')return;
    const model=expenseChartModel(expense);state.expenseModel=model;
    syncExpenseScopeButtons();
    renderExpenseMonthly(model,expense);
    renderExpenseNested(model);
  }
  // ----- Hai biểu đồ chi tiêu (theo tháng, cha – con) dùng chung một bộ chuỗi -----
  // Màu theo THỰC THỂ: 7 hạng mục SINH HOẠT lớn nhất của kỳ có màu riêng (giữ nguyên màu trong phiên khi đổi kỳ). Các hạng mục sinh hoạt còn lại gộp
  // "Hạng mục nhỏ (n)" (xám nhạt). Khi xem "Tất cả", khoản ngoài sinh hoạt (khấu hao, bảo hiểm, phí tài chính...) thành MỘT phần riêng "Ngoài sinh hoạt"
  // (xám đậm), không tranh 7 ô màu với hạng mục sinh hoạt. "Sinh hoạt" = nhóm living của expenseGroupOf, cùng định nghĩa với Tự do tài chính.
  // Đã kiểm bằng validate_palette (dataviz): 7 màu qua ngưỡng phân biệt kể cả mù màu cho hai đoạn kề nhau theo thứ tự này; xám nhạt tách được khỏi cả 7.
  // Ba màu nhạt dưới 3:1 so với nền nên luôn có bảng số đi kèm ("Xem bảng").
  const EXPENSE_COLORS=['#2a78d6','#eb6834','#1baf7a','#eda100','#e87ba4','#008300','#6250d6'],EXPENSE_OTHER_COLOR='#c3c2b7',EXPENSE_NONLIVING_COLOR='#5b6472';
  const EXPENSE_SMALL='__small__',EXPENSE_NONLIVING='__nonliving__',EXPENSE_OTHER_GROUPS='__groups__';
  const expenseColorSlots=new Map();
  // names: các hạng mục được tô màu lần này (tối đa 7). Hạng mục đã có ô màu giữ ô đó; hạng mục mới lấy ô trống đầu tiên. Trả hàm tên → màu và ô (để xếp chồng theo thứ tự ô).
  function expenseColorMap(names){
    const slots=new Map(),used=new Set();
    for(const name of names){const slot=expenseColorSlots.get(name);if(slot!==undefined&&!used.has(slot)){slots.set(name,slot);used.add(slot)}}
    for(const name of names){if(slots.has(name))continue;const slot=EXPENSE_COLORS.findIndex((_,index)=>!used.has(index));slots.set(name,slot);used.add(slot);expenseColorSlots.set(name,slot)}
    const colorOf=name=>EXPENSE_COLORS[slots.get(name)];colorOf.slot=name=>slots.get(name);return colorOf;
  }
  state.expenseScope='living';
  const sumAmount=list=>list.reduce((total,item)=>total+Number(item.amount||0),0);
  // parts: các phần theo thứ tự ô màu (từ đáy cột / đầu vòng): hạng mục có màu, rồi "Hạng mục nhỏ", rồi "Ngoài sinh hoạt". members: các hạng mục bị gộp trong phần đó.
  function expenseChartModel(expense){
    const scopeAll=state.expenseScope==='all',isLiving=item=>expenseGroupOf(item)==='living';
    const living=expense.filter(isLiving),nonLiving=scopeAll?expense.filter(item=>!isLiving(item)):[];
    const livingCats=reportCategories(living,'withdrawal'),named=livingCats.slice(0,EXPENSE_COLORS.length),small=livingCats.slice(EXPENSE_COLORS.length);
    const nonLivingCats=reportCategories(nonLiving,'withdrawal',expenseGroupOf);
    const namedSet=new Set(named.map(item=>item.name)),colorOf=expenseColorMap(named.map(item=>item.name));
    const parts=named.map(item=>({key:item.name,label:item.name,amount:item.amount,color:colorOf(item.name),slot:colorOf.slot(item.name),children:item.children})).sort((a,b)=>a.slot-b.slot);
    if(small.length)parts.push({key:EXPENSE_SMALL,label:`Hạng mục nhỏ (${small.length})`,amount:sumAmount(small),color:EXPENSE_OTHER_COLOR,other:true,members:small});
    if(nonLivingCats.length)parts.push({key:EXPENSE_NONLIVING,label:'Ngoài sinh hoạt',amount:sumAmount(nonLivingCats),color:EXPENSE_NONLIVING_COLOR,other:true,members:nonLivingCats});
    const keyOf=item=>{if(!isLiving(item))return EXPENSE_NONLIVING;const name=transactionCategoryPath(item).category;return namedSet.has(name)?name:EXPENSE_SMALL};
    const items=scopeAll?expense:living;
    return {items,parts,keyOf,scopeAll,total:sumAmount(items),excluded:scopeAll?0:sumAmount(expense)-sumAmount(living)};
  }
  function syncExpenseScopeButtons(){
    $$('[data-expense-scope]').forEach(button=>{button.classList.toggle('active',button.dataset.expenseScope===state.expenseScope);button.setAttribute('aria-pressed',String(button.dataset.expenseScope===state.expenseScope))});
    // Chia theo nhóm luôn hiện mọi nhóm: bộ chọn phạm vi của biểu đồ theo tháng không áp dụng.
    $$('#reportExpenseMonthlyScope [data-expense-scope]').forEach(button=>{button.disabled=state.expenseBreakdown==='group';button.title=state.expenseBreakdown==='group'?'Chia theo nhóm luôn gồm mọi nhóm':''});
  }
  const monthRange=month=>{const [year,value]=month.split('-').map(Number);return {start:`${month}-01`,end:isoDate(new Date(year,value,0))}};
  // Mở Ghi chép thu chi với đúng các khoản đã chọn trên biểu đồ (một đoạn cột của một tháng, phần gộp, nhiều hạng mục...).
  function openReportSelection(label,items,range=generalReportRange(),groupBy=false){
    if(!items.length){toast('Không có khoản nào trong phần này.',true);return}
    openScopedHistory({source:'report',label,ids:new Set(items.map(item=>`${item.id}:${item.journalId}`)),start:range.start,end:range.end,groupBy});
  }
  const monthKey=date=>String(date||'').slice(0,7);
  function monthSpan(from,to){const out=[];let [year,month]=from.split('-').map(Number);const [endYear,endMonth]=to.split('-').map(Number);while(year<endYear||(year===endYear&&month<=endMonth)){out.push(`${year}-${String(month).padStart(2,'0')}`);month++;if(month>12){month=1;year++}}return out}
  state.expenseBreakdown='category';
  // Số liệu cho biểu đồ và bảng: các tháng liên tục trong kỳ (tháng không chi vẫn có cột 0), mỗi chuỗi một phần của model (hoặc một nhóm khi chia theo nhóm).
  function expenseMonthlyData(model,expense){
    const range=generalReportRange(),period=$('#reportPeriod')?.value||'year',today=range.end;
    const byGroup=state.expenseBreakdown==='group',items=byGroup?expense:model.items;
    const firstSpent=items.reduce((min,item)=>{const key=monthKey(item.date);return key&&(!min||key<min)?key:min},null);
    const startMonth=period==='all'?(firstSpent||monthKey(today)):monthKey(range.start),months=monthSpan(startMonth,monthKey(today));
    let series,keyOf;
    if(byGroup){
      // Nhóm theo thứ tự trong Cài đặt (ổn định giữa các kỳ), mỗi nhóm một ô màu cố định theo thứ tự đó.
      const totals=new Map();for(const item of expense){const key=expenseGroupOf(item);totals.set(key,(totals.get(key)||0)+Number(item.amount||0))}
      const groups=(state.health?.categories?.groups||[{key:'living',label:'Chi phí sinh hoạt'}]).filter(group=>totals.get(group.key)>0);
      series=groups.slice(0,EXPENSE_COLORS.length).map((group,index)=>({key:group.key,label:group.label,color:EXPENSE_COLORS[index]}));
      const named=new Set(series.map(item=>item.key));
      keyOf=item=>{const key=expenseGroupOf(item);return named.has(key)?key:EXPENSE_OTHER_GROUPS};
      if(groups.length>series.length)series.push({key:EXPENSE_OTHER_GROUPS,label:`Nhóm khác (${groups.length-series.length})`,color:EXPENSE_OTHER_COLOR,other:true});
    }else{series=model.parts;keyOf=model.keyOf}
    const index=new Map(months.map((month,position)=>[month,position])),values=new Map(series.map(item=>[item.key,months.map(()=>0)]));
    for(const item of items){const position=index.get(monthKey(item.date));if(position===undefined)continue;const row=values.get(keyOf(item));if(row)row[position]+=Number(item.amount||0)}
    const totals=months.map((_,position)=>series.reduce((sum,item)=>sum+values.get(item.key)[position],0));
    // Tháng dở: tháng đầu khi kỳ bắt đầu giữa tháng, và tháng hiện tại (tính đến hôm nay). Không đưa vào trung bình tháng.
    const partialFirst=period!=='all'&&period!=='year'&&range.start.slice(8)!=='01',partialLast=true;
    const full=months.map((_,position)=>!(position===0&&partialFirst)&&!(position===months.length-1&&partialLast));
    const fullTotals=totals.filter((_,position)=>full[position]);
    return {months,series,values,totals,full,today,items,keyOf,average:fullTotals.length?fullTotals.reduce((a,b)=>a+b,0)/fullTotals.length:null,fullCount:fullTotals.length,byGroup};
  }
  const monthTitle=month=>{const [year,value]=month.split('-');return `Tháng ${Number(value)}/${year}`};
  function renderExpenseMonthly(model,expense){
    const canvas=$('#reportExpenseMonthlyChart');if(!canvas)return;
    const data=expenseMonthlyData(model,expense),{months,series,values,totals,full,today}=data;
    $$('[data-expense-breakdown]').forEach(button=>button.classList.toggle('active',button.dataset.expenseBreakdown===state.expenseBreakdown));
    const partialNote=`tháng ${monthLabel(months.at(-1))} tính đến ${formatDay(today)}${!full[0]&&months.length>1?`, tháng ${monthLabel(months[0])} chỉ tính từ đầu kỳ`:''}`;
    const scopeNote=data.byGroup?'mọi nhóm':model.scopeAll?'tất cả khoản chi (ngoài sinh hoạt gộp một phần)':`chỉ chi sinh hoạt${model.excluded>0.5?` (bỏ ${money(model.excluded)} ngoài sinh hoạt)`:''}`;
    $('#reportExpenseMonthlyNote').textContent=`Cột chồng theo ${data.byGroup?'nhóm':'hạng mục cha (7 hạng mục lớn nhất có màu riêng)'} · ${scopeNote}${data.average!==null?` · trung bình ${money(Math.round(data.average))}/tháng (${data.fullCount} tháng đủ)`:''} · ${partialNote} · bấm một đoạn cột để xem các khoản của tháng đó`;
    canvas.setAttribute('aria-label',`Chi tiêu theo tháng, cột chồng theo ${data.byGroup?'nhóm':'hạng mục'}; xem số liệu ở nút Xem bảng`);
    // Bảng số (luôn có, vì vài màu nhạt dưới 3:1 so với nền): tháng × chuỗi + tổng.
    const cell=value=>value>0.5?money(value):'<span class="muted">—</span>';
    $('#reportExpenseMonthlyTable').innerHTML=months.length?`<table class="invest-table"><thead><tr><th>Tháng</th>${series.map(item=>`<th class="num-col"><span class="report-series-swatch" style="background:${item.color}"></span>${esc(item.label)}</th>`).join('')}<th class="num-col">Tổng</th></tr></thead><tbody>${[...months].map((month,position)=>({month,position})).reverse().map(({month,position})=>`<tr><td>${esc(monthLabel(month))}${full[position]?'':' <small class="muted">(chưa đủ tháng)</small>'}</td>${series.map(item=>`<td class="num-col">${cell(values.get(item.key)[position])}</td>`).join('')}<td class="num-col"><b>${money(totals[position])}</b></td></tr>`).join('')}</tbody></table>`:'<div class="api-empty">Chưa có dữ liệu trong khoảng thời gian này.</div>';
    if(typeof Chart==='undefined')return;
    state.reportExpenseMonthlyChart?.destroy();
    // Bo góc 4px chỉ ở đầu cột (đoạn trên cùng có số liệu của tháng đó); các đoạn cách nhau 2px màu nền.
    const topOf=months.map((_,position)=>{for(let index=series.length-1;index>=0;index--)if(values.get(series[index].key)[position]>0.5)return index;return -1});
    // Đoạn đúng dưới con trỏ (tooltip vẫn theo cả cột): mode 'index' của biểu đồ trả MỌI đoạn của cột, nên không dùng `elements` của onClick.
    const hit=(event,chart)=>chart.getElementsAtEventForMode(event,'nearest',{intersect:true},false).find(item=>item.element?.$context?.raw>0.5)||null;
    state.reportExpenseMonthlyChart=new Chart(canvas,{type:'bar',
      data:{labels:months.map(monthLabel),datasets:series.map((item,datasetIndex)=>({label:item.label,data:values.get(item.key),backgroundColor:item.color,hoverBackgroundColor:item.color,borderColor:'#ffffff',borderWidth:{top:2,right:0,bottom:0,left:0},borderSkipped:'start',
        borderRadius:context=>context.dataIndex!==undefined&&topOf[context.dataIndex]===datasetIndex?{topLeft:4,topRight:4,bottomLeft:0,bottomRight:0}:0,maxBarThickness:46,categoryPercentage:.72,barPercentage:.9}))},
      options:{responsive:true,maintainAspectRatio:false,interaction:{mode:'index',intersect:false},
        onClick:(event,_,chart)=>{
          const element=hit(event,chart);if(!element)return;
          const part=series[element.datasetIndex],month=months[element.index];if(!part||!month)return;
          const items=data.items.filter(item=>monthKey(item.date)===month&&data.keyOf(item)===part.key);
          openReportSelection(`${part.label} · ${monthTitle(month)}`,items,monthRange(month),Boolean(part.other)||data.byGroup);
        },
        onHover:(event,_,chart)=>{if(event.native?.target)event.native.target.style.cursor=hit(event,chart)?'pointer':'default'},
        plugins:{legend:{position:'bottom',labels:{boxWidth:12,boxHeight:12,useBorderRadius:true,borderRadius:3,color:'#374151',font:{size:11}}},
          tooltip:{itemSort:(a,b)=>b.raw-a.raw,filter:item=>item.raw>0.5,callbacks:{title:items=>{const position=items[0]?.dataIndex;return position===undefined?'':`${monthTitle(months[position])}${full[position]?'':` (chưa đủ tháng)`}`},label:context=>`${context.dataset.label}: ${money(context.raw)} · ${pctText(totals[context.dataIndex]?context.raw/totals[context.dataIndex]:null)}`,footer:items=>{const position=items[0]?.dataIndex;return position===undefined?'':`Tổng: ${money(totals[position])}`}}}},
        scales:{x:{stacked:true,grid:{display:false},ticks:{color:'#6b7280'}},y:{stacked:true,...moneyAxis(totals),grid:{color:'#eef0f3'},ticks:{callback:axisMillions,maxTicksLimit:7,color:'#6b7280'}}}}});
  }
  // ----- Cơ cấu chi tiêu cha – con: vòng ngoài là các phần của model; vòng trong là hạng mục con, riêng phần gộp thì chia theo từng hạng mục bị gộp. -----
  const rgbaOf=(hex,alpha)=>{const value=parseInt(hex.slice(1),16);return `rgba(${value>>16},${value>>8&255},${value&255},${alpha})`};
  function renderExpenseNested(model){
    const {parts,total}=model,children=[];
    parts.forEach(part=>{
      // Phần gộp: mỗi hạng mục bị gộp một miếng, cùng màu xám, đậm nhạt xen kẽ để đọc được từng miếng trong tooltip.
      if(part.other){part.members.forEach((member,index)=>children.push({parent:part.label,partKey:part.key,name:member.name,member:member.name,amount:member.amount,color:rgbaOf(part.color,[.85,.55,.7,.4][index%4])}));return}
      const childTotal=part.children.reduce((sum,item)=>sum+item.amount,0);
      part.children.forEach((child,childIndex)=>children.push({parent:part.key,name:child.name,amount:child.amount,color:rgbaOf(part.color,Math.max(.5,.88-childIndex*.08))}));
      const unclassified=Math.max(0,part.amount-childTotal);if(unclassified>.001)children.push({parent:part.key,name:'Chưa phân loại',amount:unclassified,color:rgbaOf(part.color,.3)});
    });
    const note=$('#reportNestedNote');if(note)note.textContent=`${model.scopeAll?'Tất cả khoản chi':'Chỉ chi sinh hoạt (cùng định nghĩa với Tự do tài chính)'} · ${money(total)} · vòng ngoài: hạng mục cha, vòng trong: hạng mục con · bấm một phần để xem ghi chép, bấm phần gộp để xem các hạng mục bên trong`;
    const legendItem=part=>part.other?`<button class="report-legend-item report-legend-group${state.expenseMoreKey===part.key?' active':''}" data-report-expand="${part.key}" aria-expanded="${state.expenseMoreKey===part.key}"><span class="report-legend-dot" style="background:${part.color}"></span><span class="report-legend-name">${esc(part.label)} <small>▾ xem</small></span><span class="report-legend-amount">${money(part.amount)}</span></button>`
      :`<button class="report-legend-item" data-report-category-filter="${esc(transactionCategoryValue(part.key))}"><span class="report-legend-dot" style="background:${part.color}"></span><span class="report-legend-name">${esc(part.label)}</span><span class="report-legend-amount">${money(part.amount)}</span></button>`;
    $('#reportNestedLegend').innerHTML=`<div class="report-legend-section"><div class="report-legend-title">Vòng ngoài · Hạng mục cha</div>${parts.map(legendItem).join('')}</div><div class="report-legend-section"><div class="report-legend-title">Vòng trong · Hạng mục con</div>${children.filter(item=>!item.member).map(item=>`<button class="report-legend-item report-legend-child" data-report-category-filter="${esc(transactionCategoryValue(item.parent,item.name==='Chưa phân loại'?'':item.name))}"><span class="report-legend-dot" style="background:${item.color}"></span><span class="report-legend-name">${esc(item.parent)} › ${esc(item.name)}</span><span class="report-legend-amount">${money(item.amount)}</span></button>`).join('')}</div>`;
    renderExpenseMore();
    state.reportOverviewChart?.destroy();
    state.reportOverviewChart=new Chart($('#reportOverviewChart'),{
      type:'doughnut',
      data:{labels:[],datasets:[
        {label:'Hạng mục cha',data:parts.map(item=>item.amount),backgroundColor:parts.map(item=>item.color),borderColor:'#fff',borderWidth:2,weight:.9},
        {label:'Hạng mục con',data:children.map(item=>item.amount),backgroundColor:children.map(item=>item.color),borderColor:'#fff',borderWidth:1,weight:1.1}
      ]},
      options:{
        responsive:true,maintainAspectRatio:false,cutout:'34%',
        onClick:(_,elements)=>{const element=elements[0];if(!element)return;
          if(element.datasetIndex===0){const part=parts[element.index];if(!part)return;if(part.other)toggleExpenseMore(part.key);else openReportHistory(part.key);return}
          const child=children[element.index];if(!child)return;if(child.member)openExpenseMember(child.partKey,child.member);else openReportHistory(child.parent,child.name==='Chưa phân loại'?'':child.name)},
        onHover:(event,elements)=>{if(event.native?.target)event.native.target.style.cursor=elements.length?'pointer':'default'},
        plugins:{
          legend:{display:false},
          tooltip:{callbacks:{title:items=>{const context=items[0];if(!context)return '';if(context.datasetIndex===0)return parts[context.dataIndex]?.label||'';const item=children[context.dataIndex];return item?`${item.parent} › ${item.name}`:''},label:context=>`${money(context.raw)} · ${pctText(total?context.raw/total:null)}`}}
        }
      }
    });
  }
  // Một hạng mục bên trong phần gộp: chỉ các khoản của hạng mục đó NẰM TRONG phần gộp (vd. "Đi lại" trong "Ngoài sinh hoạt" chỉ gồm bảo hiểm xe).
  function openExpenseMember(partKey,name){
    const model=state.expenseModel,part=model?.parts.find(item=>item.key===partKey);if(!part)return;
    openReportSelection(`${name} (trong ${part.label})`,model.items.filter(item=>model.keyOf(item)===partKey&&transactionCategoryPath(item).category===name),generalReportRange(),false);
  }
  // Bảng bung ra dưới biểu đồ khi bấm phần gộp: từng hạng mục bị gộp (số tiền, % của phần, % tổng) + nút xem tất cả các khoản của phần đó.
  function toggleExpenseMore(key){state.expenseMoreKey=state.expenseMoreKey===key?null:key;if(state.expenseModel)renderExpenseNested(state.expenseModel);if(state.expenseMoreKey)$('#reportNestedMore')?.scrollIntoView({block:'nearest',behavior:'smooth'})}
  function renderExpenseMore(){
    const host=$('#reportNestedMore'),model=state.expenseModel;if(!host)return;
    const part=model?.parts.find(item=>item.key===state.expenseMoreKey&&item.other);
    if(!part){host.hidden=true;host.innerHTML='';return}
    const rows=part.members.map(member=>`<li><button type="button" class="report-more-row" data-report-more-member="${esc(member.name)}" data-part="${part.key}"><span class="report-more-name">${esc(member.name)}${part.key===EXPENSE_NONLIVING&&member.group&&reportGroupLabel(member.group)!==member.name?`<em class="report-group-badge">${esc(reportGroupLabel(member.group))}</em>`:''}</span><span class="report-more-amount">${money(member.amount)}</span><span class="report-more-pct">${pctText(part.amount?member.amount/part.amount:null)} phần này · ${pctText(model.total?member.amount/model.total:null)} tổng</span></button></li>`).join('');
    host.innerHTML=`<div class="report-more-head"><span><span class="report-legend-dot" style="background:${part.color}"></span><b>${esc(part.label)}</b> · ${money(part.amount)} · ${pctText(model.total?part.amount/model.total:null)} tổng chi đang xem</span><span class="report-more-actions"><button type="button" class="chart-btn" data-report-more-all="${part.key}">Xem tất cả ${part.members.length} hạng mục trong ghi chép</button><button type="button" class="chart-btn" data-report-more-close>Đóng</button></span></div><ul class="report-more-list">${rows}</ul>`;
    host.hidden=false;
  }
  // Báo cáo con (tổng quan sức khỏe tài chính nằm ở Trang chủ, mỗi thẻ ở đó mở một báo cáo con). period: dùng bộ lọc thời gian; health: cần số liệu /api/health.
  const REPORT_VIEWS={
    cashflow:{title:'Thu chi & tiết kiệm',desc:'Tổng thu, chi, dòng tiền và tỷ lệ tiết kiệm · đã bỏ giao dịch vay/nợ',health:true,period:true},
    expense:{title:'Chi tiêu theo hạng mục',desc:'Theo nhóm và theo hạng mục cha – con · bấm để xem ghi chép',health:true,period:true},
    income:{title:'Thu nhập theo hạng mục',desc:'Xếp hạng theo tổng số tiền đã thu · đã bỏ giao dịch vay/nợ',period:true},
    budget:{title:'Ngân sách',desc:'Theo dõi ngân sách của nhóm (chỉ xem) · thiết lập ở Cài đặt › Ngân sách nhóm'},
    runway:{title:'Tự do tài chính',desc:'Tài sản đủ trang trải bao nhiêu tháng chi phí sinh hoạt',health:true},
    networth:{title:'Tài sản ròng',desc:'Diễn biến theo thời gian và cơ cấu tài sản hiện tại',health:true},
    debt:{title:'Nợ & cho vay',desc:'Chỉ số nợ, các khoản cho vay và đi vay',health:true},
    investments:{title:'Hiệu quả đầu tư',desc:'Lợi suất từng kênh · mua bán và hạch toán ở Tài khoản › Đầu tư',health:true},
    capital:{title:'Góp vốn',desc:'Ai đã góp bao nhiêu vào tài sản chung · theo tháng, theo tài sản và từng khoản',period:true,custom:true},
    insurance:{title:'Chi phí bảo hiểm',desc:'Tiền đã đóng, chi phí công ty bảo hiểm đã trừ và số dư từng hợp đồng · không tính vào tài sản'},
    gifts:{title:'Sổ hiếu hỉ',desc:'Ai đã đi tiền các dịp của nhà mình (cưới, tang, thôi nôi...), mình đã đi lại bao nhiêu · gợi ý số tiền lần tới'}
  };
  // Sổ hiếu hỉ (gift-book-ui.js): trang trong Báo cáo + thẻ gợi ý ở form ghi chép.
  // Từ Sổ hiếu hỉ: mở khoản mình đã đi trong Ghi chép thu chi (mọi tài khoản, mọi thời gian) và tô sáng dòng đó.
  // Khoản của hồ sơ khác hồ sơ đang xem thì không có trong danh sách: báo để chuyển hồ sơ.
  async function openGiftTransaction({transactionId,profileId,profileName}){
    await openTransactionInHistory(transactionId,'');
    const found=state.txns.some(t=>String(t.id)===String(transactionId)&&(!t.profileId||!profileId||String(t.profileId)===String(profileId)));
    if(!found)toast(`Không thấy khoản này trong hồ sơ đang xem: khoản thuộc hồ sơ ${profileName||profileId}. Chuyển sang hồ sơ đó (hoặc Cả nhà) để xem.`,true);
  }
  const GB=window.HomeWalletGiftBook.create({api,money,esc,toast,$,openTransaction:openGiftTransaction});
  const LEGACY_REPORT_VIEWS={overview:'cashflow'};
  async function ensureHealth(){if(state.health&&Date.now()-(state.loadedAt.health||0)<60_000)return state.health;const result=await api('/health');state.health=result.data;state.loadedAt.health=Date.now();return state.health}
  // Thẻ sức khỏe tài chính ở Trang chủ: tải riêng, không chặn phần tài khoản/giao dịch hiện ra trước.
  function renderGroupBreakdown(data){
    const box=$('#groupBreakdown');if(!box)return;
    if(!data){box.hidden=true;box.innerHTML='';return}
    const people=data.people,cell=value=>value?money(value):'<span class="muted">—</span>';
    const rows=people.map(person=>`<tr><td><span class="member-chip" data-tone="${memberTone(person.label)}">${esc(person.label)}</span></td><td class="num-col">${money(person.own)}</td><td class="num-col">${money(person.contributed)}</td><td class="num-col"><b>${money(person.own+person.contributed)}</b></td></tr>`).join('');
    const accounts=data.accounts.map(account=>`<tr><td>${esc(account.name)}</td>${people.map(person=>`<td class="num-col">${cell(account.contributors[person.label])}</td>`).join('')}<td class="num-col">${cell(account.other)}</td><td class="num-col"><b>${money(account.balance)}</b></td></tr>`).join('');
    box.innerHTML=`<div class="health-section-head"><h2>Thành phần theo thành viên</h2><p>Phần của từng người: tài sản riêng ở hồ sơ cá nhân và phần đã góp vào tài sản chung</p></div>
      <div class="settings-card"><div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Thành viên</th><th class="num-col">Tài sản riêng</th><th class="num-col">Đã góp vào tài sản chung</th><th class="num-col">Tổng</th></tr></thead><tbody>${rows}<tr><td>Chưa rõ nguồn (trong tài sản chung)</td><td class="num-col"><span class="muted">—</span></td><td class="num-col">${money(data.unattributed)}</td><td class="num-col"><b>${money(data.unattributed)}</b></td></tr></tbody><tfoot><tr><td><b>Cả nhà</b></td><td></td><td></td><td class="num-col"><b>${money(data.total)}</b></td></tr></tfoot></table></div>
      <details class="group-breakdown-detail"><summary>Tài sản chung: ai góp bao nhiêu vào từng tài sản/quỹ</summary><div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Tài sản / quỹ</th>${people.map(person=>`<th class="num-col">${esc(person.label)} góp</th>`).join('')}<th class="num-col">Chưa rõ nguồn</th><th class="num-col">Số dư</th></tr></thead><tbody>${accounts}</tbody></table></div><p class="settings-note">"Chưa rõ nguồn" gồm số dư mở đầu, tiền mừng, lãi, tiền chuyển giữa các quỹ hoặc khoản góp chưa ghi rõ người góp. Rút tiền khỏi quỹ cũng làm số này nhỏ lại.</p></details></div>`;
    box.hidden=false;
  }
  async function loadGroupBreakdown(){
    const current=state.profiles.find(item=>item.id===state.currentProfileId);
    if(!current?.group){renderGroupBreakdown(null);return}
    try{renderGroupBreakdown((await api('/group/breakdown')).data)}catch(error){const box=$('#groupBreakdown');box.hidden=false;box.innerHTML=`<div class="api-empty api-error">${esc(error.message)}</div>`}
  }
  async function loadHomeHealth(){
    loadUpcoming();
    loadHomeGoals();
    loadGroupBreakdown();
    try{renderHealthOverview(await ensureHealth());lucide.createIcons()}
    catch(error){$('#healthOverview').innerHTML=`<div class="api-empty api-error">${esc(error.message)}</div>`}
  }
  async function ensurePeriodTransactions(){const period=$('#reportPeriod')?.value||'year';await ensureCategoryTaxonomy();if(!state.reportCache[period]){const range=generalReportRange(),result=await api(`/transactions?start=${range.start}&end=${range.end}`);state.reportCache[period]=result.data}return state.reportCache[period]}
  // Báo cáo Góp vốn (hồ sơ gia đình / Cả nhà): dữ liệu từ /api/capital-report theo bộ lọc thời gian của Báo cáo.
  async function loadCapitalReport(){const range=generalReportRange();state.capitalReport=null;try{state.capitalReport=(await api(`/capital-report?start=${range.start}&end=${range.end}`)).data}catch(error){state.capitalReport={error:error.message}}}
  function renderCapitalReport(){
    const box=$('#capitalReport'),data=state.capitalReport;if(!box)return;
    if(!data){box.innerHTML='<div class="api-empty">Đang tải dữ liệu...</div>';return}
    if(data.error){box.innerHTML=`<div class="api-empty api-error">${esc(data.error)}</div>`;return}
    const people=data.people,chip=who=>`<span class="member-chip" data-tone="${memberTone(who)}">${esc(who)}</span>`,cell=value=>value?money(value):'<span class="muted">—</span>',periodSum=Object.values(data.totalPeriod).reduce((a,b)=>a+b,0),allSum=Object.values(data.totalAll).reduce((a,b)=>a+b,0);
    if(!people.length){box.innerHTML='<div class="api-empty">Chưa có khoản Góp vốn nào. Dùng nút Góp vốn ở hồ sơ cá nhân của một thành viên.</div>';return}
    const tiles=`<div class="report-metric-grid">${[investMetric('Đã góp trong kỳ',money(periodSum),`${data.entryCount} khoản`),investMetric('Đã góp từ trước đến nay',money(allSum),'Mọi thời gian, không phụ thuộc bộ lọc'),...people.map(who=>investMetric(`${chip(who)} trong kỳ`,money(data.totalPeriod[who]||0),`Từ trước đến nay ${money(data.totalAll[who]||0)}`))].join('')}</div>`;
    const accountRows=data.accounts.map(account=>`<tr><td>${esc(account.name)}</td>${people.map(who=>`<td class="num-col">${cell(account.contributors[who])}</td>`).join('')}<td class="num-col">${cell(account.other)}</td><td class="num-col"><b>${money(account.balance)}</b></td></tr>`).join('');
    const accountTable=`<div class="report-chart-card"><div class="report-card-heading"><div><h3>Theo tài sản / quỹ</h3><p>Phần của từng người trong số dư hiện tại. "Chưa rõ nguồn" gồm số dư mở đầu, tiền mừng, lãi hoặc khoản góp chưa ghi rõ người góp.</p></div></div><div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Tài sản / quỹ</th>${people.map(who=>`<th class="num-col">${esc(who)} góp</th>`).join('')}<th class="num-col">Chưa rõ nguồn</th><th class="num-col">Số dư</th></tr></thead><tbody>${accountRows}</tbody></table></div></div>`;
    const entryRows=data.entries.map(entry=>`<tr><td>${formatDay(entry.date)}</td><td>${chip(entry.who)}</td><td>${esc(entry.toAccount)}${entry.passThrough?' <small class="muted">(ví chuyển tiếp vào các quỹ)</small>':''}</td><td>${esc(entry.description)}</td><td class="num-col"><b>${money(entry.amount)}</b></td></tr>`).join('');
    const entryTable=`<div class="report-chart-card"><div class="report-card-heading"><div><h3>Từng khoản góp trong kỳ</h3><p>${data.entryCount?`${data.entryCount} khoản${data.entryCount>data.entries.length?`, hiện ${data.entries.length} khoản mới nhất`:''}`:'Không có khoản góp nào trong kỳ đã chọn'}</p></div></div>${data.entryCount?`<div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Ngày</th><th>Người góp</th><th>Vào</th><th>Nội dung</th><th class="num-col">Số tiền</th></tr></thead><tbody>${entryRows}</tbody></table></div>`:''}</div>`;
    box.innerHTML=`${tiles}<div class="report-chart-card"><div class="report-card-heading"><div><h3>Góp vốn theo tháng</h3><p>Cột chồng theo người góp, trong kỳ đã chọn</p></div></div><div class="report-chart-box cashflow"><canvas id="capitalChart"></canvas></div></div>${accountTable}${entryTable}`;
    if(typeof Chart==='undefined'||!data.monthly.length)return;
    state.capitalChart?.destroy();
    const colors=['rgba(37,99,235,.8)','rgba(219,39,119,.75)','rgba(16,163,127,.75)','rgba(245,158,11,.75)'];
    state.capitalChart=new Chart($('#capitalChart'),{type:'bar',data:{labels:data.monthly.map(row=>monthLabel(row.month)),datasets:people.map((who,index)=>({label:who,data:data.monthly.map(row=>row.byPerson[who]||0),backgroundColor:colors[(memberTone(who)-1)%colors.length],borderRadius:4}))},options:{responsive:true,maintainAspectRatio:false,scales:{x:{stacked:true,grid:{display:false}},y:{stacked:true,ticks:{callback:value=>`${numberText(value/1e6,0)}tr`}}},plugins:{tooltip:{callbacks:{label:context=>`${context.dataset.label}: ${money(context.raw)}`}}}}});
  }
  function renderReportView(){
    const view=state.reportView,config=REPORT_VIEWS[view],health=state.health;
    if(view==='insurance'){renderInsuranceReport();return}
    if(view==='capital'){renderCapitalReport();return}
    if(config.period&&!config.custom)renderPeriodReports(state.reportCache[$('#reportPeriod')?.value||'year']||[]);
    if(!config.health||!health)return;
    if(view==='cashflow')renderFlowCharts(health);else if(view==='runway')renderHealthRunway(health);else if(view==='networth')renderNetWorth(health);else if(view==='debt')renderDebtSummary(health);else if(view==='investments')renderHealthInvestments(health);
  }
  async function loadReportView(force=false){
    const view=state.reportView,config=REPORT_VIEWS[view];if(view==='budget')return loadBudgets();if(view==='gifts')return GB.load();
    const results=await Promise.allSettled([config.health&&ensureHealth(),config.period&&!config.custom&&ensurePeriodTransactions(),view==='capital'&&loadCapitalReport(),view==='debt'&&loadDebtReport(force),view==='insurance'&&loadInsuranceData()]),failed=results.find(result=>result.status==='rejected');
    if(failed)toast(`Không tải được báo cáo: ${failed.reason?.message||failed.reason}`,true);
    if(view===state.reportView){renderReportView();lucide.createIcons()}
  }
  async function openReportView(view=state.reportView){
    if(view==='health'){$('#nav-dashboard').click();return}
    view=LEGACY_REPORT_VIEWS[view]||view;state.reportView=REPORT_VIEWS[view]?view:'cashflow';const config=REPORT_VIEWS[state.reportView];
    $$('[data-report-panel]').forEach(panel=>panel.classList.toggle('active',panel.dataset.reportPanel===state.reportView));$$('[data-report-view]').forEach(item=>item.classList.toggle('active',item.dataset.reportView===state.reportView));$('#reportMenuGroup').classList.add('open');
    $('#reportViewTitle').textContent=config.title;$('#reportViewDesc').textContent=config.desc;$('.report-period-filter').hidden=!config.period;history.replaceState(null,'',`#reports-${state.reportView}`);
    await loadReportView();lucide.createIcons();
  }
  async function reloadCurrentReport(){delete state.reportCache[$('#reportPeriod')?.value||'year'];state.loadedAt.health=0;return loadReportView(true)}
  async function reloadActivePanels(){if(isInvestTab())await loadInvest();if(isCardsTab())await loadCards();if(isInsuranceTab())await loadInsurance();if($('#page-bills').classList.contains('active'))await loadBills();if($('#page-reports').classList.contains('active'))await reloadCurrentReport()}
  async function refreshCurrentReport(){const button=$('#refreshReport');button.disabled=true;button.classList.add('loading');try{await api('/refresh',{method:'POST'});invalidateLoaded();await reloadCurrentReport();toast('Đã làm mới dữ liệu báo cáo.')}catch(error){toast(error.message,true)}finally{button.disabled=false;button.classList.remove('loading')}}
  function historyRange(){const period=$('#txnPeriod')?.value||'30',end=new Date(),start=new Date(end);if(period==='all')return {start:'2000-01-01',end:isoDate(end)};if(period==='month')start.setDate(1);else if(period==='year')start.setMonth(0,1);else start.setDate(start.getDate()-(Number(period)-1));return {start:isoDate(start),end:isoDate(end)}}
  async function loadHistory(){try{const range=txnRange(),accountId=$('#txnAccountFilter').value,[result]=await Promise.all([api(`/transactions?start=${range.start}&end=${range.end}${accountId?`&accountId=${accountId}`:''}`),ensureCategoryTaxonomy()]);state.txns=result.data;state.txnPage=1;state.loadedAt.transactions=Date.now();renderTransactions();lucide.createIcons()}catch(e){toast(e.message,true)}}
  // Từ tab Đầu tư: mở Ghi chép thu chi, lọc theo tài khoản, lật đúng trang và tô sáng giao dịch đó.
  async function openTransactionInHistory(transactionId,accountId){
    state.focusTxnId=String(transactionId);clearTimeout(state.focusTimer);state.focusTimer=setTimeout(()=>{state.focusTxnId=null;$$('.txn-row-focus').forEach(row=>row.classList.remove('txn-row-focus'))},5000);
    renderTransactionAccountOptions();
    $('#txnSearch').value='';state.searchResults=null;state.searchMeta=null;$('#txnTypeFilter').value='';$('#txnCategoryFilter').value='';delete $('#txnCategoryFilter').dataset.pending;
    $('#txnAccountFilter').value=String(accountId);$('#txnPeriod').value='all';
    $('#nav-transactions').click();await loadHistory();syncTransactionHash();
  }
  // ===== Thẻ tín dụng: tab riêng trong Tài khoản. Cấu hình nằm trong ghi chú tài khoản Firefly, mọi số liệu do server tính từ giao dịch. =====
  const isCardsTab=()=>$('#page-wallet').classList.contains('active')&&$('#wc-cards').classList.contains('active');
  function openCardsTab(){$('#nav-wallet').click();$('.w-tab[data-wtarget="cards"]').click()}
  const CARD_STATUS={clear:['good','Không có dư nợ sao kê'],paid:['good','Đã thanh toán'],due:['warn','Chờ thanh toán'],overdue:['bad','Quá hạn']};
  const CARD_ENTRY_LABELS={annualFee:'Phí thường niên',penalty:'Lãi / phí phạt trả chậm',otherFee:'Phí khác',reward:'Hoàn tiền',feeRefund:'Hoàn phí'};
  const cardMetric=(label,html,note='')=>`<div class="card-metric"><span>${label}</span><b>${html}</b>${note?`<small>${note}</small>`:''}</div>`;
  const cardBar=(ratio,tone='')=>`<div class="health-bar thin card-bar ${tone}"><span style="width:${(Math.max(0,Math.min(1,ratio))*100).toFixed(1)}%"></span></div>`;
  const cardDays=count=>count===0?'hôm nay':`${count} ngày`;
  const cardPoints=value=>`${numberText(value,0)} điểm`;
  const cardRewardText=(cycle,mode)=>mode==='points'?`${cardPoints(cycle.reward)}${cycle.value?` ≈ ${money(cycle.value)}`:''}`:money(cycle.reward);
  const cardSources=()=>state.assets.filter(item=>item.active&&isLiquidAccount(item)&&item.group!=='card');
  const cardTxnRows=(list,empty)=>list.length?`<div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Ngày</th><th>Loại</th><th>Diễn giải</th><th class="num-col">Số tiền</th></tr></thead><tbody>${list.map(entry=>`<tr class="invest-row-link" data-card-action="open-txn" data-txn="${entry.id}" data-id="${entry.cardId}" title="Xem trong Ghi chép thu chi"><td>${formatDay(entry.date)}</td><td>${CARD_ENTRY_LABELS[entry.kind]}</td><td>${esc(entry.description)}</td><td class="num-col"><span class="${['reward','feeRefund'].includes(entry.kind)?'pos':'neg'}">${['reward','feeRefund'].includes(entry.kind)?'+':'−'}${money(entry.amount)}</span></td></tr>`).join('')}</tbody></table></div>`:`<div class="api-empty">${empty}</div>`;
  const cardMenu=card=>`<div class="account-action-menu invest-menu"><button type="button" class="account-menu-trigger" data-card-menu title="Tùy chọn"><i data-lucide="more-vertical"></i></button><div class="account-menu-popover"><button type="button" data-card-action="edit" data-id="${card.id}"><i data-lucide="sliders-horizontal"></i>${card.configured?'Chỉnh sửa thông tin thẻ':'Thiết lập thẻ'}</button><button type="button" data-card-action="history" data-id="${card.id}"><i data-lucide="list"></i>Xem giao dịch</button><button type="button" data-card-action="account" data-id="${card.id}"><i data-lucide="pencil"></i>Đổi tên / tắt thẻ</button>${card.configured?`<button type="button" class="danger" data-card-action="unset" data-id="${card.id}" data-name="${esc(card.name)}"><i data-lucide="undo-2"></i>Gỡ thiết lập</button>`:''}</div></div>`;
  function cardPaymentSection(card){
    const st=card.statement,[tone,label]=CARD_STATUS[st.status],cycle=card.cycle;
    const when=st.status==='overdue'?` · quá ${cardDays(st.daysLate)}`:st.status==='due'?` · ${st.daysLeft?`còn ${cardDays(st.daysLeft)}`:'đến hạn hôm nay'}`:'';
    const limit=card.limit>0?`<div class="card-limit">${cardBar((card.limitShared?card.limitShared.debt:card.debt)/card.limit,card.utilization>=80?'bad':card.utilization>=50?'warn':'')}<small>Đang nợ ${money(card.debt)}${card.limitShared?` (cả nhóm ${esc(card.limitShared.group)}: ${money(card.limitShared.debt)}, dùng chung với ${esc(card.limitShared.with.join(', '))})`:''} / hạn mức ${money(card.limit)} (${numberText(card.utilization,1)}%) · khả dụng ${money(card.available)}</small></div>`:'<p class="health-note">Chưa nhập hạn mức: mở “Chỉnh sửa thông tin thẻ” để theo dõi hạn mức khả dụng.</p>';
    const history=card.statements.map(item=>`<tr><td>${formatDay(item.close)}</td><td>${formatDay(item.due)}</td><td class="num-col">${item.amount>1000?`${money(item.amount)}${item.estimated?' *':''}`:'—'}</td><td class="num-col">${item.amount>1000?money(item.paidByDue):'—'}</td><td>${item.amount<=1000?'—':item.onTime===true?'<span class="pos">Đúng hạn</span>':item.onTime===false?'<span class="neg">Chưa đủ khi đến hạn</span>':'Chờ đến hạn'}</td></tr>`).join('');
    return `<section class="invest-detail-section card-sec"><h3>Kỳ sao kê và thanh toán${tip('card.statement')}</h3>
      <div class="card-statement-head"><span class="health-status ${tone}">${label}${when}</span><small>Chốt ${formatDay(st.close)} · hạn trả ${formatDay(st.due)}</small></div>
      <div class="card-metrics">${cardMetric(st.estimated?'Dư nợ sao kê (ước tính)':'Dư nợ sao kê',money(st.amount))}${cardMetric('Đã trả từ sau sao kê',money(st.paid))}${cardMetric('Còn phải trả',`<span class="${st.remaining?'neg':'pos'}">${money(st.remaining)}</span>`)}${cardMetric('Thanh toán tối thiểu',st.minDue===null?'—':money(st.minDue))}</div>
      ${st.lateFee||st.lateInterest?`<p class="health-note warn">Đã quá hạn nên có thể phát sinh${st.lateFee?` phí chậm thanh toán ≈ ${money(st.lateFee)} (${rateText(card.meta.lateFee.pct)}% × ${money(st.remaining)}${card.meta.lateFee.min?`, tối thiểu ${money(card.meta.lateFee.min)}`:''}${card.meta.lateFee.max?`, tối đa ${money(card.meta.lateFee.max)}`:''})`:''}${st.lateFee&&st.lateInterest?' và':''}${st.lateInterest?` lãi trả chậm ≈ ${money(st.lateInterest)} (${rateText(card.meta.apr)}%/năm × ${st.daysLate} ngày)`:''}. Số thực tế do ngân hàng tính.</p>`:''}
      ${limit}
      <p class="health-note">Kỳ tiếp theo chốt ${formatDay(cycle.nextClose)} (còn ${cardDays(cycle.daysToClose)}), đã chi ${money(cycle.spend)} trong kỳ này.${st.estimated?' Dư nợ sao kê là số ước tính từ sổ; nhập sao kê của ngân hàng để lấy số chính xác.':''}</p>
      ${card.payFrom&&st.remaining>0?`<p class="health-note ${card.payFrom.balance>=st.remaining?'':'warn'}">Trả từ ${esc(card.payFrom.name)}: số dư ${money(card.payFrom.balance)} ${card.payFrom.balance>=st.remaining?'đủ':'chưa đủ'} để trả ${money(st.remaining)}.</p>`:''}
      <div class="invest-actions"><button type="button" class="btn-save" data-card-action="pay" data-id="${card.id}"><i data-lucide="banknote"></i> Thanh toán thẻ</button><button type="button" class="health-link-btn" data-card-action="statement" data-id="${card.id}"><i data-lucide="file-text"></i> Nhập sao kê của ngân hàng</button></div>
      <details class="card-details"><summary>6 kỳ sao kê gần nhất</summary><div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Ngày chốt</th><th>Hạn trả</th><th class="num-col">Dư nợ sao kê</th><th class="num-col">Đã trả đến hạn</th><th>Kết quả</th></tr></thead><tbody>${history}</tbody></table></div><p class="health-note">Dấu * là số ước tính từ sổ. “Đúng hạn” nghĩa là tổng tiền chuyển vào thẻ từ sau ngày chốt đến ngày hạn đã đủ dư nợ sao kê.</p></details></section>`;
  }
  function cardFeeSection(card){
    const fee=card.fee,history=cardTxnRows(fee.history.map(entry=>({...entry,cardId:card.id})),'Chưa ghi lần thu phí thường niên nào.');
    const body=fee.configured?`<div class="card-metrics">${cardMetric('Phí mỗi năm',money(fee.amount))}${cardMetric('Ngày thu kế tiếp',formatDay(fee.next),`còn ${cardDays(fee.daysToNext)}`)}${cardMetric('Nếu tính hôm nay',fee.waiveSpend>0?(fee.met?'<span class="pos">Được miễn phí</span>':'<span class="neg">Bị thu phí</span>'):money(fee.amount))}</div>${fee.waiveSpend>0?`<div class="card-limit">${cardBar(fee.spend/fee.waiveSpend,fee.met?'':'warn')}<small>${fee.met?'Đã đủ điều kiện miễn phí':'Chưa đủ điều kiện'}: chi ${money(fee.spend)} / ${money(fee.waiveSpend)} từ ${formatDay(fee.periodStart)}${fee.met?'':` · còn thiếu ${money(fee.need)} (≈ ${money(fee.perMonth)}/tháng đến kỳ thu phí)`}</small></div><p class="health-note">Chi tiêu tính trên mọi khoản chi từ thẻ, chưa loại trừ hạng mục mà ngân hàng không tính vào điều kiện miễn phí.</p>`:''}`:'<p class="health-note">Chưa khai báo phí thường niên: mở “Chỉnh sửa thông tin thẻ” nếu thẻ có thu phí.</p>';
    return `<section class="invest-detail-section card-sec"><h3>Phí thường niên${tip('card.fee')}</h3>${body}<div class="invest-actions"><button type="button" class="btn-save-outline" data-card-action="entry" data-kind="annualFee" data-id="${card.id}"><i data-lucide="receipt"></i> Ghi phí / lãi phạt</button></div><h4 class="card-subhead">Lịch sử thu và hoàn phí thường niên</h4>${history}</section>`;
  }
  function cardRewardSection(card){
    const reward=card.reward,add=`<div class="invest-actions"><button type="button" class="health-link-btn" data-card-action="edit" data-id="${card.id}"><i data-lucide="sliders-horizontal"></i> Khai báo cơ chế</button></div>`;
    if(!reward)return `<section class="invest-detail-section card-sec"><h3>Hoàn tiền / tích điểm${tip('card.reward')}</h3><p class="health-note">Chưa khai báo cơ chế hoàn tiền hoặc tích điểm. Khai báo tỷ lệ theo hạng mục và mức tối đa mỗi kỳ để biết thẻ đang cho bao nhiêu.</p>${add}</section>`;
    const points=reward.mode==='points',current=reward.current,estimate=reward.points,last=reward.previous,unitText=value=>points?cardPoints(value):money(value);
    const metrics=[points?cardMetric('Điểm ước tính hiện có'+tip('card.points'),estimate?numberText(estimate.balance,0):'—',estimate?`${estimate.value?`≈ ${money(estimate.value)}`:`ngân hàng báo ${numberText(estimate.reported,0)} ngày ${formatDay(estimate.asOf)}`}${estimate.expiring?` · <span class="neg">${numberText(estimate.expiring,0)} điểm sắp hết hạn</span>`:''}`:'Chưa nhập số điểm'):'',cardMetric(points?'Đang tích kỳ này':'Hoàn tiền kỳ này (ước tính)',current.eligible?(points?`+${cardPoints(current.reward)}`:money(current.reward)):'<span class="neg">Chưa đủ điều kiện</span>',`đến ${formatDay(current.close)}${points&&current.value?` · ≈ ${money(current.value)}`:''}`),cardMetric('Kỳ trước (đã chốt)',cardRewardText(last,reward.mode),`chi ${money(last.spend)}`),cardMetric('Ước tính 12 kỳ gần nhất',money(card.summary.estimated),`đã nhận thực tế ${money(card.summary.received)}`)].join('');
    const hasCap=current.rows.some(row=>row.cap>0);
    const rows=current.rows.map(row=>`<tr><td>${esc(row.name)}<small>${(()=>{const match=[...row.categories,...row.keywords];return match.length?`${esc(match.slice(0,5).join(', '))}${match.length>5?` +${match.length-5}`:''}`:'Mọi chi tiêu còn lại'})()}</small></td><td class="num-col">${money(row.spend)}</td><td class="num-col">${points?`${numberText(row.rate,2)} điểm / ${money(reward.unit)}`:`${numberText(row.rate,2)}%`}</td><td class="num-col">${unitText(row.reward)}</td>${hasCap?`<td class="num-col">${row.cap>0?`${unitText(row.cap)}${row.capped?' <span class="health-status warn">Chạm trần</span>':''}`:'—'}</td>`:''}</tr>`).join('');
    const notes=[!current.eligible?`Chi tiêu kỳ này ${money(current.spend)} chưa đạt mức tối thiểu ${money(current.minSpend)} (còn thiếu ${money(current.minSpend-current.spend)}), nên kỳ này chưa được tính ưu đãi.`:'',current.totalCapped?`Cả thẻ chạm trần ${unitText(current.cap)} mỗi kỳ (theo các quy tắc sẽ là ${unitText(current.uncapped)}).`:'',current.excludedSpend>0?`${money(current.excludedSpend)} chi vào hạng mục không được ${points?'tích điểm':'hoàn tiền'} nên không tính.`:'',points&&estimate?`${numberText(estimate.reported,0)} điểm ngân hàng báo ngày ${formatDay(estimate.asOf)} + ${numberText(estimate.credited,0)} điểm các kỳ đã chốt sau đó (chưa gồm ${numberText(estimate.pending,0)} điểm đang tích ở kỳ này). Điểm đã đổi hoặc hết hạn chỉ được biết khi bạn cập nhật lại số điểm.${estimate.stale?' Lần cập nhật đã quá cũ, hãy cập nhật lại.':''}`:''].filter(Boolean).map(text=>`<p class="health-note">${text}</p>`).join('');
    const cycles=reward.history.map(item=>`<tr><td>${formatDay(item.close)}</td><td class="num-col">${money(item.spend)}</td><td class="num-col">${points?`${cardPoints(item.reward)}${item.value?` ≈ ${money(item.value)}`:''}`:money(item.reward)}</td></tr>`).join('');
    return `<section class="invest-detail-section card-sec"><h3>${points?'Tích điểm':'Hoàn tiền theo chi tiêu'}${tip('card.reward')}</h3><div class="card-metrics">${metrics}</div>
      <h4 class="card-subhead">Kỳ đang mở theo từng quy tắc</h4><div class="health-table-wrap"><table class="invest-table card-rules-table"><thead><tr><th>Quy tắc</th><th class="num-col">Chi tiêu</th><th class="num-col">Mức thưởng</th><th class="num-col">Ước tính</th>${hasCap?'<th class="num-col">Tối đa mỗi kỳ</th>':''}</tr></thead><tbody>${rows}</tbody></table></div>${notes}
      <div class="invest-actions">${points?`<button type="button" class="btn-save" data-card-action="points" data-id="${card.id}"><i data-lucide="award"></i> Cập nhật số điểm</button>`:''}<button type="button" class="${points?'btn-save-outline':'btn-save'}" data-card-action="entry" data-kind="reward" data-id="${card.id}"><i data-lucide="hand-coins"></i> Ghi hoàn tiền nhận được</button></div>
      <details class="card-details"><summary>12 kỳ sao kê gần nhất</summary><div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Ngày chốt</th><th class="num-col">Chi tiêu</th><th class="num-col">Ưu đãi ước tính</th></tr></thead><tbody>${cycles}</tbody></table></div></details></section>`;
  }
  function cardPanel(card){
    const [tone,label]=card.configured?CARD_STATUS[card.statement.status]:['none','Chưa thiết lập'],subtitle=[card.meta?.bank,card.limit?`hạn mức ${money(card.limit)}`:'',card.active?'':'Đã tắt'].filter(Boolean).map(esc).join(' · ')||'Thẻ tín dụng';
    // Dư nợ hiện tại của riêng thẻ này (số dư tài khoản thẻ trong sổ); thẻ trả dư thì hiện số tiền đang dư.
    const credit=card.debt>0?0:Math.max(0,Math.round(card.balance||0));
    const debtBox=`<div class="card-debt"><span>${credit?'Thẻ đang dư':'Dư nợ hiện tại'}</span><strong class="${card.debt>0?'neg':credit?'pos':''}">${money(credit||card.debt)}</strong></div>`;
    const head=`<div class="invest-detail-title card-title"><span class="invest-icon card"><i data-lucide="credit-card"></i></span><div><h2>${esc(card.name)}</h2><small>${subtitle}</small></div>${debtBox}<span class="health-status ${tone}">${label}</span>${cardMenu(card)}</div>`;
    if(!card.configured)return `<div class="card-panel">${head}<p class="health-note">Dư nợ hiện tại ${money(card.debt)}. Khai báo ngày chốt sao kê, ngày đến hạn, phí thường niên và cơ chế hoàn tiền/tích điểm để theo dõi thẻ này.</p><div class="invest-actions"><button type="button" class="btn-save" data-card-action="edit" data-id="${card.id}"><i data-lucide="sliders-horizontal"></i> Thiết lập thẻ</button></div></div>`;
    const sum=card.summary,net=sum.received+sum.refunds-sum.fees;
    const efficiency=`<section class="invest-detail-section card-sec card-wide"><h3>Hiệu quả dùng thẻ 12 tháng${tip('card.net')}</h3><div class="card-metrics">${cardMetric('Phí và lãi phạt đã trả',`<span class="${sum.fees?'neg':''}">${money(sum.fees)}</span>`,sum.refunds?`đã được hoàn ${money(sum.refunds)}`:'')}${cardMetric('Hoàn tiền đã ghi sổ',`<span class="pos">${money(sum.received)}</span>`)}${cardMetric('Chênh lệch thực tế',`<span class="${net<0?'neg':'pos'}">${signedMoney(net)}</span>`,'hoàn tiền + hoàn phí − phí')}${card.reward?cardMetric('Chênh lệch nếu nhận đủ ưu đãi ước tính',`<span class="${sum.netEstimated<0?'neg':'pos'}">${signedMoney(sum.netEstimated)}</span>`,`ưu đãi ước tính ${money(sum.estimated)}`):''}</div></section>`;
    const entries=`<details class="card-details card-wide"><summary>Phí và hoàn tiền đã ghi (${card.entries.length})</summary>${cardTxnRows(card.entries.map(entry=>({...entry,cardId:card.id})),'Chưa ghi khoản phí hoặc hoàn tiền nào.')}</details>`;
    return `<div class="card-panel">${head}<div class="card-sections"><div class="card-col">${cardPaymentSection(card)}${cardFeeSection(card)}</div><div class="card-col">${cardRewardSection(card)}</div>${efficiency}</div>${entries}</div>`;
  }
  function renderCards(){
    const data=state.cards;if(!data)return;
    const active=data.cards.filter(card=>card.active),inactive=data.cards.filter(card=>!card.active),set=active.filter(card=>card.configured);
    const summary=active.length?`<div class="report-metric-grid"><div class="report-metric net"><span>Tổng dư nợ thẻ</span><strong>${money(investTotal(active,card=>card.debt))}</strong><small>${active.length} thẻ đang hoạt động · được trừ khỏi thanh khoản khi tính số tháng sống được</small></div><div class="report-metric"><span>Còn phải trả theo sao kê</span><strong>${money(investTotal(set,card=>card.statement.remaining))}</strong><small>${set.length?'Cộng các kỳ sao kê gần nhất chưa thanh toán đủ':'Chưa có thẻ nào được thiết lập'}</small></div><div class="report-metric"><span>Hạn mức khả dụng</span><strong>${set.some(card=>card.limit>0)?(()=>{const seen=new Set();return money(investTotal(set.filter(card=>{if(!(card.limit>0))return false;const key=card.limitShared?card.limitShared.group:card.id;if(seen.has(key))return false;seen.add(key);return true}),card=>card.available))})():'—'}</strong><small>Hạn mức trừ dư nợ hiện tại</small></div><div class="report-metric"><span>Ưu đãi ước tính 12 kỳ</span><strong>${money(investTotal(set,card=>card.summary.estimated))}</strong><small>Hoàn tiền hoặc điểm quy ra tiền, chưa trừ phí</small></div></div>`:'';
    const closed=inactive.length?`<details class="card-details"><summary>Thẻ đã tắt (${inactive.length})</summary>${inactive.map(card=>`<div class="card-closed"><span>${esc(card.name)}</span><span>${money(card.balance)}</span></div>`).join('')}</details>`:'';
    $('#cardsContent').innerHTML=summary+(active.map(cardPanel).join('')||'<div class="api-empty">Chưa có thẻ tín dụng. Bấm “Thêm thẻ tín dụng” để tạo thẻ và khai báo ngày sao kê, phí và hoàn tiền.</div>')+closed;
    lucide.createIcons();
  }
  async function loadCards(){
    try{const [result,assets]=await Promise.all([api('/cards'),api('/accounts?type=asset')]);state.cards=result.data;state.assets=assets.data;state.loadedAt.cards=Date.now();renderCards()}
    catch(error){$('#cardsContent').innerHTML=`<div class="api-empty api-error">${esc(error.message)}</div>`;toast(`Không tải được dữ liệu thẻ tín dụng: ${error.message}`,true)}
  }
  // ===== Lịch "Sắp tới" ở Trang chủ: thẻ tín dụng, hóa đơn, bảo hiểm, sổ tiết kiệm sắp đến hạn (/api/upcoming) =====
  const UPCOMING_ICONS={card:'credit-card',bill:'receipt',insurance:'shield-check',savings:'piggy-bank',goal:'target'},UPCOMING_COLLAPSED=6,UPCOMING_RANGES=[7,30,90];
  state.upcomingDays=(()=>{try{const saved=Number(localStorage.getItem('upcomingDays'));return UPCOMING_RANGES.includes(saved)?saved:30}catch{return 30}})();
  state.upcoming=null;state.upcomingExpanded=false;
  let upcomingSeq=0;
  const upcomingWhen=item=>item.daysLeft<0?`Quá hạn ${-item.daysLeft} ngày`:item.daysLeft===0?'Hôm nay':item.daysLeft===1?'Ngày mai':`Còn ${item.daysLeft} ngày`;
  async function loadUpcoming(){
    const box=$('#homeUpcoming');if(!box)return;
    const seq=++upcomingSeq;
    try{
      const data=(await api(`/upcoming?days=${state.upcomingDays}`)).data;
      if(seq!==upcomingSeq)return;
      state.upcoming=data;renderUpcoming();
    }catch{if(seq===upcomingSeq){state.upcoming=null;box.hidden=true}}
  }
  function renderUpcoming(){
    const box=$('#homeUpcoming'),data=state.upcoming;
    if(!box)return;
    if(!data){box.hidden=true;return}
    const {items,summary,errors}=data,shown=state.upcomingExpanded?items:items.slice(0,UPCOMING_COLLAPSED);
    const summaryText=[summary.out>0?`Phải trả <b>${money(summary.out)}</b>${summary.estimated?' (gồm số ước tính)':''}`:'',summary.in>0?`Sắp về <b>${money(summary.in)}</b>`:'',summary.overdue?`<span class="neg">${summary.overdue} khoản quá hạn</span>`:''].filter(Boolean).join(' · ');
    const rows=shown.map(item=>{
      const detail=[item.detail,...(item.parts||[]).map(part=>`${part.label} ${money(part.amount)}`)].filter(Boolean).join(' · ');
      const sign=item.direction==='in'?'+':item.direction==='out'?'−':'';
      return `<button type="button" class="upcoming-item ${item.status} ${item.direction}" data-upcoming-target="${esc(item.target.page)}" data-upcoming-id="${esc(item.target.id??'')}">`
        +`<span class="upcoming-date"><b>${esc(item.date.slice(8))}</b><small>Th${Number(item.date.slice(5,7))}</small></span>`
        +`<span class="upcoming-icon ${esc(item.kind)}"><i data-lucide="${UPCOMING_ICONS[item.kind]||'calendar-days'}"></i></span>`
        +`<span class="upcoming-main"><b><span class="upcoming-name">${esc(item.title)}</span>${item.who?`<em class="upcoming-who">${esc(item.who)}</em>`:''}</b><small>${esc(detail)}</small></span>`
        +`<span class="upcoming-side">${item.amount===null||item.amount===undefined?'':`<strong class="${item.direction==='in'?'pos':''}">${sign}${money(item.amount)}</strong>`}<em class="upcoming-when ${item.status}">${upcomingWhen(item)}${item.estimated&&item.amount?' · ước tính':''}</em></span>`
        +`</button>`;
    }).join('');
    const more=items.length>UPCOMING_COLLAPSED?`<button type="button" class="upcoming-more" data-upcoming-more="1">${state.upcomingExpanded?'Thu gọn':`Xem thêm ${items.length-UPCOMING_COLLAPSED} khoản`}</button>`:'';
    const note=errors.length?`<p class="health-note">Chưa đọc được: ${errors.map(esc).join(', ')}. Các mục này có thể thiếu trong danh sách.</p>`:'';
    box.innerHTML=`<div class="upcoming-head"><div class="upcoming-title"><h3>Sắp tới</h3><span class="upcoming-summary">${summaryText||`${data.days} ngày tới`}</span></div>`
      +`<div class="chart-filter" role="group" aria-label="Khoảng thời gian">${UPCOMING_RANGES.map(days=>`<button type="button" class="chart-btn${days===data.days?' active':''}" data-upcoming-days="${days}">${days} ngày</button>`).join('')}</div></div>`
      +(items.length?`<div class="upcoming-list">${rows}</div>${more}`:`<div class="upcoming-empty"><i data-lucide="check"></i>Không có khoản nào đến hạn trong ${data.days} ngày tới.</div>`)+note;
    box.hidden=false;lucide.createIcons();
  }
  $('#homeUpcoming').addEventListener('click',event=>{
    const range=event.target.closest('[data-upcoming-days]');
    if(range){state.upcomingDays=Number(range.dataset.upcomingDays);try{localStorage.setItem('upcomingDays',String(state.upcomingDays))}catch{}state.upcomingExpanded=false;return loadUpcoming()}
    if(event.target.closest('[data-upcoming-more]')){state.upcomingExpanded=!state.upcomingExpanded;renderUpcoming();return}
    const row=event.target.closest('[data-upcoming-target]');if(!row)return;
    const page=row.dataset.upcomingTarget,id=row.dataset.upcomingId;
    if(page==='cards')openCardsTab();
    else if(page==='bills')$('#nav-bills').click();
    else if(page==='goals'){state.goalDetailId=id||null;$('#nav-goals').click()}
    else if(page==='insurance')id?openInsuranceContract(id):openInsuranceTab();
    else if(page==='savings'){$('#nav-wallet').click();$('.w-tab[data-wtarget="savings"]').click()}
  });
  // --- Thiết lập thẻ ---
  const cardRuleRow=(rule,points)=>`<div class="card-rule"><input type="text" class="form-input" data-rule="name" placeholder="Tên, ví dụ: Trực tuyến nước ngoài" value="${esc(rule.name||'')}" maxlength="40"><input type="text" class="form-input" data-rule="categories" placeholder="Hạng mục (ngăn cách bằng dấu phẩy)" value="${esc((rule.categories||[]).join(', '))}"><input type="text" class="form-input" data-rule="keywords" placeholder="Từ khóa trong diễn giải, ví dụ: shopee, grab" value="${esc((rule.keywords||[]).join(', '))}"><input type="number" class="form-input" data-rule="rate" min="0" step="any" placeholder="${points?'Điểm':'% hoàn'}" value="${rule.rate??''}"><input type="number" class="form-input" data-rule="cap" min="0" step="any" placeholder="Tối đa/kỳ" value="${rule.cap||''}"><button type="button" class="invest-row-del" data-rule-remove title="Xóa quy tắc"><i data-lucide="trash-2"></i></button></div>`;
  function syncCardRewardFields(){
    const mode=$('#cardRewardMode').value,points=mode==='points';
    $('#cardRewardBox').hidden=!mode;$$('[data-points-only]').forEach(row=>row.hidden=!points);
    $('#cardRulesHint').textContent=`${points?'Số điểm tích cho mỗi mức chi tiêu ở trên; “Tối đa/kỳ” tính bằng điểm.':'% hoàn trên số tiền chi; “Tối đa/kỳ” tính bằng đồng.'} Quy tắc có hạng mục hoặc từ khóa được xét trước, theo thứ tự từ trên xuống; quy tắc để trống cả hai là mức mặc định cho phần còn lại.`;
    $('#cardRewardCapLabel').textContent=points?'Tối đa mỗi kỳ cho cả thẻ (điểm)':'Tối đa mỗi kỳ cho cả thẻ (đ)';
    $$('#cardRules [data-rule="rate"]').forEach(input=>input.placeholder=points?'Điểm':'% hoàn');
  }
  function setCardRewardFields(reward){
    const points=reward.mode==='points';
    $('#cardRewardMode').value=reward.mode||'';$('#cardRewardUnit').value=reward.unit||10000;$('#cardPointValue').value=reward.pointValue||'';$('#cardRewardMin').value=reward.minSpend||'';$('#cardRewardCap').value=reward.cap||'';
    $('#cardRewardExcluded').value=(reward.excluded||[]).join(', ');$('#cardRewardExcludedKw').value=(reward.excludedKeywords||[]).join(', ');$('#cardRewardExcludedMcc').value=(reward.excludedMcc||[]).join(', ');$('#cardRewardRounding').value=reward.rounding==='round'?'round':'floor';
    $('#cardRules').innerHTML=(reward.rules?.length?reward.rules:[{name:'Mặc định',categories:[],rate:points?1:0.5,cap:0}]).map(rule=>cardRuleRow(rule,points)).join('');
    syncCardRewardFields();lucide.createIcons();
  }
  // Mẫu thẻ: điền điều khoản chung của sản phẩm; ngày chốt sao kê, hạn mức và lãi suất là của riêng từng khách hàng nên giữ nguyên.
  function applyCardPreset(){
    const preset=(state.cards?.presets||[]).find(item=>item.key===$('#cardPreset').value),note=$('#cardPresetNote');
    note.textContent='';if(!preset)return;
    const meta=preset.meta,fee=meta.annualFee||{};
    note.innerHTML=`${esc(preset.note)} <a href="${esc(preset.source)}" target="_blank" rel="noopener">Xem trang sản phẩm</a>`;
    if(meta.bank)$('#cardBank').value=meta.bank;
    $('#cardDueDay').value=meta.dueDay||'';$('#cardDueOffset').value=meta.dueOffset||'';
    $('#cardLateFeePct').value=meta.lateFee?.pct||'';$('#cardLateFeeMin').value=meta.lateFee?.min||'';$('#cardLateFeeMax').value=meta.lateFee?.max||'';
    if(meta.minPayPct)$('#cardMinPay').value=meta.minPayPct;if(meta.minPayFloor)$('#cardMinFloor').value=meta.minPayFloor;
    $('#cardFeeAmount').value=fee.amount||'';$('#cardFeeWaive').value=fee.waiveSpend||'';
    setCardRewardFields(meta.reward||{});
  }
  function openCardSetup(mode,card=null){
    const meta=card?.meta||{},fee=meta.annualFee||{},presets=state.cards?.presets||[];
    state.cardModal={mode,id:card?.id||null};
    $('#cardSetupTitle').textContent=mode==='create'?'Thêm thẻ tín dụng':`Thiết lập thẻ · ${card.name}`;
    $('#cardPresetRow').hidden=!presets.length;$('#cardPreset').innerHTML=`<option value="">Nhập tay</option>${presets.map(item=>`<option value="${esc(item.key)}">${esc(item.label)}</option>`).join('')}`;$('#cardPresetNote').textContent='';
    $('#cardNameRow').hidden=mode!=='create';$('#cardName').value='';
    $('#cardBank').value=meta.bank||'';$('#cardLimit').value=meta.limit||'';$('#cardStatementDay').value=meta.statementDay||'';$('#cardDueDay').value=meta.dueDay||'';$('#cardDueOffset').value=meta.dueOffset||'';$('#cardMinPay').value=meta.minPayPct||'';$('#cardMinFloor').value=meta.minPayFloor||'';$('#cardLimitGroup').value=meta.limitGroup||'';$('#cardApr').value=meta.apr||'';
    $('#cardLateFeePct').value=meta.lateFee?.pct||'';$('#cardLateFeeMin').value=meta.lateFee?.min||'';$('#cardLateFeeMax').value=meta.lateFee?.max||'';
    $('#cardPayFrom').innerHTML=`<option value="">Chưa chọn</option>${cardSources().map(item=>`<option value="${item.id}">${esc(item.name)}</option>`).join('')}`;$('#cardPayFrom').value=meta.payFromId||'';
    // Chưa khai báo phí thì gợi ý theo lần thu phí thường niên gần nhất đã có trong sổ.
    const hint=card?.feeHint||card?.fee?.history?.find(item=>item.kind==='annualFee'),hintDate=hint?.date||'';
    $('#cardFeeAmount').value=fee.amount||hint?.amount||'';$('#cardFeeWaive').value=fee.waiveSpend||'';$('#cardFeeDay').value=fee.day||(hintDate?Number(hintDate.slice(8)):'');
    $('#cardFeeMonth').innerHTML=Array.from({length:12},(_,index)=>`<option value="${index+1}">Tháng ${index+1}</option>`).join('');$('#cardFeeMonth').value=String(fee.month||(hintDate?Number(hintDate.slice(5,7)):1));
    setCardRewardFields(meta.reward||{});
    $('#cardSetupModal').classList.add('open');lucide.createIcons();
  }
  const closeCardSetup=()=>{state.cardModal=null;$('#cardSetupModal').classList.remove('open')};
  async function saveCardSetup(){
    const modal=state.cardModal;if(!modal)return;
    const mode=$('#cardRewardMode').value,button=$('#saveCardSetup'),num=id=>$(id).value.trim();
    const body={name:num('#cardName'),bank:num('#cardBank'),limit:num('#cardLimit'),statementDay:num('#cardStatementDay'),dueDay:num('#cardDueDay'),dueOffset:num('#cardDueOffset'),minPayPct:num('#cardMinPay'),minPayFloor:num('#cardMinFloor'),limitGroup:num('#cardLimitGroup'),apr:num('#cardApr'),payFromId:$('#cardPayFrom').value,lateFeePct:num('#cardLateFeePct'),lateFeeMin:num('#cardLateFeeMin'),lateFeeMax:num('#cardLateFeeMax'),
      annualFee:{amount:num('#cardFeeAmount'),waiveSpend:num('#cardFeeWaive'),month:$('#cardFeeMonth').value,day:num('#cardFeeDay')}};
    if(mode)body.reward={mode,unit:num('#cardRewardUnit'),pointValue:num('#cardPointValue'),minSpend:num('#cardRewardMin'),cap:num('#cardRewardCap'),excluded:num('#cardRewardExcluded'),excludedKeywords:num('#cardRewardExcludedKw'),excludedMcc:num('#cardRewardExcludedMcc'),rounding:$('#cardRewardRounding').value,rules:$$('#cardRules .card-rule').map(row=>({name:$('[data-rule="name"]',row).value,categories:$('[data-rule="categories"]',row).value,keywords:$('[data-rule="keywords"]',row).value,rate:$('[data-rule="rate"]',row).value,cap:$('[data-rule="cap"]',row).value}))};
    if(modal.mode==='create'&&!body.name)return toast('Nhập tên thẻ.',true);
    button.disabled=true;
    try{await api(modal.mode==='create'?'/cards':`/cards/${modal.id}/setup`,{method:'POST',body:JSON.stringify(body)});closeCardSetup();toast(modal.mode==='create'?'Đã thêm thẻ tín dụng.':'Đã lưu thông tin thẻ.');invalidateLoaded();await loadCards()}
    catch(error){toast(error.message,true)}finally{button.disabled=false}
  }
  // --- Thanh toán, ghi phí/hoàn tiền, cập nhật điểm, nhập sao kê ---
  function openCardAction(type,card,kind='annualFee'){
    const today=isoDate(),row=(label,field)=>`<div class="form-row"><label for="cardAct${field.id}">${label}</label>${field.html}</div>`;
    const money_=(id,value,label)=>row(label,{id,html:`<div class="amount-input"><input type="number" id="cardAct${id}" min="0" step="1" value="${value||''}" placeholder="0"><span class="currency">đ</span></div>`});
    const date_=(id,value,label='Ngày')=>row(label,{id,html:`<input type="date" class="form-input" id="cardAct${id}" value="${value}" max="${today}">`});
    const note_=(placeholder)=>row('Ghi chú (không bắt buộc)',{id:'Note',html:`<input type="text" class="form-input" id="cardActNote" maxlength="200" placeholder="${esc(placeholder)}" autocomplete="off">`});
    state.cardAction={type,id:card.id,card};
    let title,body;
    if(type==='pay'){
      const st=card.statement||{remaining:0,minDue:null},sources=cardSources();
      title=`Thanh toán thẻ ${card.name}`;
      const chips=[['Trả đủ kỳ này',st.remaining],['Tối thiểu',st.minDue],['Toàn bộ dư nợ',Math.round(card.debt)]].filter(([,value])=>value>0).map(([label,value])=>`<button type="button" class="health-link-btn" data-card-fill="${Math.round(value)}">${label} · ${money(value)}</button>`).join('');
      body=`<div class="settle-summary">Còn phải trả theo sao kê ${money(st.remaining)} · dư nợ hiện tại ${money(card.debt)}</div><div class="card-chips">${chips}</div>${money_('Amount',st.remaining,'Số tiền thanh toán')}${date_('Date',today)}${row('Trả từ tài khoản',{id:'From',html:`<select class="form-select" id="cardActFrom">${sources.map(item=>`<option value="${item.id}">${esc(item.name)} · ${money(item.balance)}</option>`).join('')}</select>`})}${note_(`Thanh toán thẻ ${card.name}`)}`;
    }else if(type==='entry'){
      title='Ghi phí hoặc hoàn tiền của thẻ';
      body=`${row('Loại khoản',{id:'Kind',html:`<select class="form-select" id="cardActKind">${Object.entries(CARD_ENTRY_LABELS).map(([value,label])=>`<option value="${value}">${label}</option>`).join('')}</select>`})}${money_('Amount',kind==='annualFee'?card.fee?.amount:'','Số tiền')}${date_('Date',today)}${note_('Để trống để dùng diễn giải mặc định')}<p class="form-hint">Phí được ghi là khoản chi từ thẻ (hạng mục ${esc(state.cards.categories.fee)}); hoàn tiền và hoàn phí là khoản thu vào thẻ (hạng mục ${esc(state.cards.categories.reward)}). Dư nợ thẻ thay đổi tương ứng.</p>`;
    }else if(type==='points'){
      const estimate=card.reward?.points;
      title=`Cập nhật số điểm · ${card.name}`;
      body=`${estimate?`<div class="settle-summary">Ước tính hiện có ${cardPoints(estimate.balance)} (ngân hàng báo ${numberText(estimate.reported,0)} ngày ${formatDay(estimate.asOf)})</div>`:''}${row('Số điểm hiện có theo app ngân hàng',{id:'Points',html:'<input type="number" class="form-input" id="cardActPoints" min="0" step="any" placeholder="0">'})}${date_('Date',today,'Tại ngày')}${row('Điểm sắp hết hạn trong 30 ngày tới (không bắt buộc)',{id:'Expiring',html:'<input type="number" class="form-input" id="cardActExpiring" min="0" step="any" placeholder="0">'})}<p class="form-hint">Từ lần cập nhật này, ứng dụng cộng thêm điểm ước tính của các kỳ sao kê đã chốt. Cập nhật lại sau khi đổi điểm hoặc khi điểm hết hạn.</p>`;
    }else{
      title=`Nhập sao kê của ngân hàng · ${card.name}`;
      const recorded=close=>(card.meta.statements||[]).find(item=>item.close===close);
      body=`${row('Kỳ sao kê (ngày chốt)',{id:'Close',html:`<select class="form-select" id="cardActClose">${card.statements.map(item=>`<option value="${item.close}">${formatDay(item.close)}${recorded(item.close)?' · đã nhập':''}</option>`).join('')}</select>`})}${money_('Amount',recorded(card.statements[0].close)?.amount,'Tổng dư nợ trên sao kê')}${money_('MinDue',recorded(card.statements[0].close)?.minDue,'Thanh toán tối thiểu (không bắt buộc)')}<p class="form-hint">Để trống số tiền rồi xác nhận để xóa sao kê đã nhập (quay về số ước tính từ sổ).</p>`;
    }
    $('#cardActionTitle').textContent=title;$('#cardActionBody').innerHTML=body;
    if(type==='entry')$('#cardActKind').value=kind;
    $('#cardActionModal').classList.add('open');lucide.createIcons();
  }
  const closeCardAction=()=>{state.cardAction=null;$('#cardActionModal').classList.remove('open')};
  async function confirmCardAction(){
    const action=state.cardAction;if(!action)return;
    const value=id=>($(`#cardAct${id}`)?.value??'').trim(),button=$('#confirmCardAction');
    const requests={
      pay:['pay',{amount:value('Amount'),date:value('Date'),fromId:value('From'),note:value('Note')},'Đã ghi khoản thanh toán thẻ.'],
      entry:['entry',{kind:value('Kind'),amount:value('Amount'),date:value('Date'),note:value('Note')},'Đã ghi vào thẻ.'],
      points:['points',{value:value('Points'),date:value('Date'),expiring:value('Expiring')},'Đã cập nhật số điểm.'],
      statement:['statement',{close:value('Close'),amount:value('Amount'),minDue:value('MinDue')},'Đã lưu sao kê.']
    }[action.type];
    if(!requests)return;
    button.disabled=true;
    try{await api(`/cards/${action.id}/${requests[0]}`,{method:'POST',body:JSON.stringify(requests[1])});closeCardAction();toast(requests[2]);invalidateLoaded();await loadCards()}
    catch(error){toast(error.message,true)}finally{button.disabled=false}
  }
  function handleCardClick(event){
    const trigger=event.target.closest('[data-card-menu]');
    if(trigger){event.stopPropagation();const menu=trigger.closest('.account-action-menu');$$('.account-action-menu.open').forEach(item=>{if(item!==menu)item.classList.remove('open')});menu.classList.toggle('open');return}
    const button=event.target.closest('[data-card-action]');if(!button||button.disabled)return;
    const {cardAction:action,id}=button.dataset,card=state.cards?.cards.find(item=>String(item.id)===String(id));
    if(!card)return;
    if(action==='open-txn')return openTransactionInHistory(button.dataset.txn,id);
    if(action==='history')return openAccountHistory(id);
    if(action==='account'){const account=state.assets.find(item=>String(item.id)===String(id));return account?openEditAccount(account):toast('Không tìm thấy tài khoản.',true)}
    if(action==='edit')return openCardSetup('edit',card);
    if(action==='unset'){
      if(!confirm(`Gỡ thiết lập thẻ “${button.dataset.name}”? Số điểm và sao kê đã nhập sẽ mất; tài khoản và giao dịch vẫn còn.`))return;
      return api(`/cards/${id}/unset`,{method:'POST',body:'{}'}).then(async()=>{toast('Đã gỡ thiết lập thẻ.');invalidateLoaded();await loadCards()}).catch(error=>toast(error.message,true));
    }
    openCardAction(action,card,button.dataset.kind);
  }
  $('#cardsContent').addEventListener('click',handleCardClick);
  $('#refreshCards').addEventListener('click',async()=>{const button=$('#refreshCards');button.disabled=true;try{await api('/refresh',{method:'POST'});invalidateLoaded();await loadCards()}catch(error){toast(error.message,true)}finally{button.disabled=false}});
  $('#openAddCard').addEventListener('click',()=>{if(state.cards)openCardSetup('create');else loadCards().then(()=>openCardSetup('create'))});
  $('#closeCardSetup').addEventListener('click',closeCardSetup);$('#cancelCardSetup').addEventListener('click',closeCardSetup);$('#saveCardSetup').addEventListener('click',saveCardSetup);
  $('#cardRewardMode').addEventListener('change',syncCardRewardFields);
  $('#cardPreset').addEventListener('change',applyCardPreset);
  $('#addCardRule').addEventListener('click',()=>{$('#cardRules').insertAdjacentHTML('beforeend',cardRuleRow({},$('#cardRewardMode').value==='points'));syncCardRewardFields();lucide.createIcons()});
  $('#cardRules').addEventListener('click',event=>{const remove=event.target.closest('[data-rule-remove]');if(remove)remove.closest('.card-rule').remove()});
  $('#closeCardAction').addEventListener('click',closeCardAction);$('#cancelCardAction').addEventListener('click',closeCardAction);$('#confirmCardAction').addEventListener('click',confirmCardAction);
  $('#cardActionBody').addEventListener('click',event=>{const fill=event.target.closest('[data-card-fill]');if(fill)$('#cardActAmount').value=fill.dataset.cardFill});
  $('#cardActionBody').addEventListener('change',event=>{
    const action=state.cardAction;if(!action)return;
    if(event.target.id==='cardActKind'&&action.type==='entry'&&event.target.value==='annualFee'&&!$('#cardActAmount').value)$('#cardActAmount').value=action.card.fee?.amount||'';
    if(event.target.id==='cardActClose'){const saved=(action.card.meta.statements||[]).find(item=>item.close===event.target.value);$('#cardActAmount').value=saved?.amount??'';$('#cardActMinDue').value=saved?.minDue??''}
  });
  const isInvestTab=()=>$('#page-wallet').classList.contains('active')&&$('#wc-invest').classList.contains('active');
  function openInvestTab(){$('#nav-wallet').click();$('.w-tab[data-wtarget="invest"]').click()}
  function openInvestAccount(id){openInvestTab();state.investDetailId=String(id);history.replaceState(null,'',`#invest-${id}`);renderInvestDetail()}
  async function openAccountHistory(accountId){renderTransactionAccountOptions();$('#txnSearch').value='';state.searchResults=null;state.searchMeta=null;$('#txnTypeFilter').value='';$('#txnCategoryFilter').value='';delete $('#txnCategoryFilter').dataset.pending;$('#txnAccountFilter').value=String(accountId);$('#txnPeriod').value='all';state.loadedAt.transactions=Date.now();$('#nav-transactions').click();await loadHistory();syncTransactionHash()}
  // ===== Sức khỏe tài chính =====
  const pctText=(value,digits=1)=>value===null||value===undefined?'—':`${(value*100).toLocaleString('vi-VN',{maximumFractionDigits:digits})}%`;
  const monthsText=value=>value===null||value===undefined?'—':`${value.toLocaleString('vi-VN',{maximumFractionDigits:1})} tháng`;
  const signedMoney=value=>`${value>0?'+':''}${money(value)}`;
  const monthLabel=value=>{const [year,month]=value.split('-');return `T${Number(month)}/${year.slice(2)}`};
  const runwayClass=(months,health)=>months===null?'':months<health.runway.min?'neg':months<health.runway.target?'warn':'pos';
  // Báo cáo Tự do tài chính: số tháng sống được theo 3 nhóm tài sản (số liệu và chuỗi theo tháng do máy chủ tính và lưu).
  // Chi phí của mức đang chọn tại một điểm diễn biến: cùng cửa sổ TB như máy chủ (điểm hôm nay = các tháng trọn vẹn trước tháng này;
  // điểm cuối tháng = `window` tháng kết thúc ở tháng đó), cùng phân loại thiết yếu / hưởng thụ và khoản mơ ước (giá hôm nay) như hiện tại.
  function runwayLevelCostAt(health,ctx,point){
    const living=Number(point.living)||0;
    if(point.date===health.asOf)return ctx.living;
    if(ctx.level===GOALS.LIFESTYLE_DEFAULT||!(living>0))return living;
    const rows=health.runway.livingMonths||[],window=health.runway.window||12,divisor=point.divisor||window,month=point.date.slice(0,7),index=rows.findIndex(row=>row.month===month);
    const list=index<0?[]:rows.slice(Math.max(0,index-window+1),index+1);
    if(!list.length)return ctx.base>0?living*ctx.living/ctx.base:living;
    const totals={};for(const row of list)for(const [name,amount] of Object.entries(row.living||{}))totals[name]=(totals[name]||0)+amount;
    return GOALS.lifestyleCosts({categories:Object.entries(totals).map(([name,amount])=>({name,amount:amount/divisor})),lifestyle:ctx.draft.lifestyle,wantDefaults:ctx.wantDefaults,total:living}).levels.find(item=>item.key===ctx.level).cost;
  }
  // Dưới con số chi phí sinh hoạt: các khoản chi lớn một lần đã chia bình quân, và cảnh báo khi số liệu có thể thiếu
  // (chi chưa có hạng mục quá 5%, hoặc một thành viên nhóm gần như không có giao dịch chi trong cửa sổ tính).
  function runwayDataNotes(runway){
    const out=[],months=runway.divisor||runway.window;
    if(runway.bigItems?.length)out.push(`<details class="runway-big"><summary>${runway.bigCount} khoản chi lớn một lần trong ${months} tháng (tổng ${moneyC(Math.round(runway.big*months))}, bình quân ${moneyC(Math.round(runway.big))}/tháng)</summary><ul>${runway.bigItems.slice(0,12).map(item=>`<li>${formatDay(item.date)} · ${esc(item.description||'(không diễn giải)')} <small class="muted">${esc(item.category)}${item.member?` · ${esc(item.member)}`:''} · ${esc(item.reason)}</small> <b>${moneyC(item.amount)}</b></li>`).join('')}</ul></details>`);
    const unknown=(runway.categories||[]).find(item=>item.name==='(Chưa phân loại)');
    if(unknown&&runway.livingCost>0&&unknown.amount/runway.livingCost>0.05)out.push(`<p class="settings-note warn">Có ${moneyC(Math.round(unknown.amount))}/tháng (${Math.round(unknown.amount/runway.livingCost*100)}%) chi sinh hoạt chưa có hạng mục: phần này đang tính là thiết yếu. Nên gán hạng mục cho các giao dịch đó.</p>`);
    for(const item of runway.memberWarnings||[])out.push(`<p class="settings-note warn">Hồ sơ <b>${esc(item.member)}</b> có rất ít giao dịch chi trong ${item.months} tháng gần đây (${moneyC(Math.round(item.recent))}/tháng, ${item.emptyMonths} tháng không có khoản nào; trước đó ${moneyC(Math.round(item.previous))}/tháng): có thể chưa nhập đủ, nên chi phí sinh hoạt có thể đang thấp hơn thực tế.</p>`);
    return out.join('');
  }
  function renderHealthRunway(health){
    const runway=health.runway,now=runway.now,plan=runwayReportContext(health),monthsOf=(value,cost)=>cost>0&&value!==null&&value!==undefined?value/cost:null,tiers=[
      {key:'tier1',label:'Nhóm 1 · Thanh khoản + tiết kiệm',color:'#ef4444',detail:`Tài khoản thanh khoản ${moneyC(now.liquid)} + tiết kiệm ${moneyC(now.savings)}`},
      {key:'tier2',label:'Nhóm 2 · Thêm tài khoản đầu tư',color:'#3b82f6',detail:`Nhóm 1 + đầu tư ${moneyC(now.investments)} (vàng, ngoại tệ theo giá hiện tại)`},
      {key:'tier3',label:'Nhóm 3 · Toàn bộ tài sản ròng',color:'#10b981',detail:`Nhóm 2 + tài sản khác, cho vay, trừ nợ vay (${(now.others>=0?'+':'−')+moneyC(Math.abs(now.others))})`}
    ];
    $('#healthRunwayLevels').innerHTML=runwayLevelsHtml(plan);
    const livingMonths=runway.divisor||runway.window,split=runway.big>0?` = chi thường xuyên ${moneyC(Math.round(runway.regular))} + chi lớn một lần bình quân ${moneyC(Math.round(runway.big))}`:'';
    $('#healthRunwayLiving').innerHTML=(plan.level===GOALS.LIFESTYLE_DEFAULT?`Tài sản chia chi phí sinh hoạt TB ${livingMonths} tháng trước: <b>${moneyC(runway.livingCost)}</b>/tháng${split}${tip('runway.living')}`
      :`Tài sản chia chi phí mức <b>${esc(plan.levelInfo.label)}</b>: <b>${moneyC(Math.round(plan.living))}</b>/tháng (chi phí sinh hoạt TB ${livingMonths} tháng trước ${moneyC(runway.livingCost)}${split})${tip('runway.living')}`)+runwayDataNotes(runway);
    $('#healthRunwayCards').innerHTML=tiers.map(tier=>{const months=monthsOf(now[tier.key],plan.living);return `<div class="report-metric runway-${tier.key}"><span>${tier.label}${tip('runway.'+tier.key)}</span><strong class="${runwayClass(months,health)}">${monthsText(months)}</strong><small>${moneyC(now[tier.key])} · ${tier.detail}</small></div>`}).join('');
    const excluded=runway.groups.filter(group=>group.key!=='living'&&group.amount>0);
    $('#healthRunwayNote').innerHTML=`Mức khuyến nghị ${runway.min}–${runway.target} tháng (hai vạch đứt). Chi phí sinh hoạt chỉ gồm các hạng mục thuộc nhóm “Chi phí sinh hoạt”${excluded.length?`; đã loại (TB/tháng): ${excluded.map(group=>`${esc(group.label)} ${moneyC(group.amount)}`).join(', ')}`:''}. Đổi cách phân nhóm trong <a href="#settings-categories" data-open-settings="categories" class="card-link">Cài đặt</a>.${runway.overdrawn.length?` Ví đang âm (chi hộ chưa ghi nguồn tiền) không tính: ${runway.overdrawn.map(item=>`${esc(item.name)} −${moneyC(item.amount)}`).join(', ')}.`:''}`;
    const scenario=runwayScenario(plan),timeline=runwayTimelineData(plan,scenario);
    // Số liệu thực tế trước (thẻ 3 nhóm, mốc dài hạn, diễn biến theo tháng); nhóm "Công cụ" ở dưới: ô nhập giả định (kịch bản về hưu) trên cùng, rồi dòng thời gian, tạm tính BHXH.
    // Tạm tính BHXH không phụ thuộc tháng nghỉ làm: nằm cùng phần tổng quan (sau mốc dài hạn), không ở nhóm "Công cụ".
    $('#healthRunwayPlan').innerHTML=runwayTargetHtml(plan)+runwayPensionHtml(plan);
    $('#healthRunwayFuture').innerHTML=runwayToolsHead(plan)+runwayScenarioHtml(plan,scenario,timeline?.result)+runwayTimelineHtml(plan,timeline);
    drawRunwayTimeline(plan,timeline);if(window.lucide)lucide.createIcons();
    state.healthCharts.runway?.destroy();
    // Diễn biến theo mức đang chọn: số dư mỗi điểm chia chi phí của mức tại điểm đó.
    const series=(runway.series||[]).map(point=>{const cost=runwayLevelCostAt(health,plan,point);return {...point,levelCost:cost,tier1Months:monthsOf(point.tier1,cost),tier2Months:monthsOf(point.tier2,cost),tier3Months:monthsOf(point.tier3,cost)}});
    if(typeof Chart==='undefined'||!series.length)return;
    const line=tier=>({label:tier.label,data:series.map(point=>point[`${tier.key}Months`]===null?null:Math.round(point[`${tier.key}Months`]*10)/10),borderColor:tier.color,backgroundColor:tier.color,pointBackgroundColor:series.map(point=>point.source==='recorded'?tier.color:'#fff'),pointBorderColor:tier.color,pointRadius:3.5,borderWidth:2,tension:.25});
    const guide=(label,value,color)=>({label,data:series.map(()=>value),borderColor:color,borderDash:[6,4],borderWidth:1.5,pointRadius:0,pointHitRadius:0});
    state.healthCharts.runway=new Chart($('#healthRunwayChart'),{type:'line',data:{labels:series.map((point,index)=>index===series.length-1?'Hôm nay':monthLabel(point.date.slice(0,7))),datasets:[...tiers.map(line),guide(`Tối thiểu ${runway.min} tháng`,runway.min,'#f59e0b'),guide(`Mục tiêu ${runway.target} tháng`,runway.target,'#a855f7')]},
      options:{responsive:true,maintainAspectRatio:false,interaction:{mode:'index',intersect:false},plugins:{legend:{position:'bottom',labels:{boxWidth:12,font:{size:11}}},tooltip:{filter:item=>item.datasetIndex<3,callbacks:{
        label:context=>`${context.dataset.label}: ${context.raw===null?'—':monthsText(context.raw)}`,
        footer:items=>{const point=series[items[0]?.dataIndex];return point?[`Nhóm 1 ${money(point.tier1)} · nhóm 2 ${money(point.tier2)} · nhóm 3 ${money(point.tier3)}`,plan.level===GOALS.LIFESTYLE_DEFAULT?`Chi sinh hoạt TB ${money(point.living)}/tháng`:`Chi phí mức ${plan.levelInfo.short} ${money(Math.round(point.levelCost))}/tháng (sinh hoạt TB ${money(point.living)})`,point.source==='recorded'?'Số liệu đã chụp và lưu':'Ước tính suy ngược từ giao dịch']:[]}
      }}},scales:{x:{grid:{display:false}},y:{ticks:{callback:value=>`${value} th`}}}}});
  }
  // Thu chi & tiết kiệm: 12 tháng gần nhất theo đúng số liệu Sức khỏe tài chính (không theo bộ lọc thời gian).
  function renderFlowCharts(health){
    const flow=health.flow,rows=flow.rows,rateText=rate=>rate===null?'—':rate<-1?'< −100%':pctText(rate);
    $('#healthRateNote').textContent=`Cột xanh đạt mốc ${flow.target}%. Chi vào nhóm ${flow.exemptLabels.join(', ')} không bị trừ khi tính tỷ lệ (đổi nhóm trong Cài đặt). Tháng không có thu nhập không tính tỷ lệ; cột được cắt ở ±100%.`;
    $('#reportFlowTable').innerHTML=`<table class="health-table flow-table"><thead><tr><th>Tháng</th><th class="num-col">Thu</th><th class="num-col">Chi</th><th class="num-col">Chi sinh hoạt</th><th class="num-col">Dòng tiền ròng</th><th class="num-col">Tỷ lệ tiết kiệm</th></tr></thead><tbody>${[...rows].reverse().map(row=>`<tr><td><b>${monthLabel(row.month)}</b>${row.month===health.month?'<small>đang diễn ra</small>':''}</td><td class="num-col">${money(row.income)}</td><td class="num-col">${money(row.expense)}</td><td class="num-col">${money(row.livingExpense)}</td><td class="num-col ${row.net<0?'neg':'pos'}">${signedMoney(row.net)}</td><td class="num-col ${row.rate===null?'':row.rate*100>=flow.target?'pos':'neg'}">${rateText(row.rate)}</td></tr>`).join('')}</tbody></table>`;
    if(typeof Chart==='undefined')return;
    if(state.reportCashflowChart)state.reportCashflowChart.destroy();
    state.reportCashflowChart=new Chart($('#reportCashflowChart'),{type:'bar',data:{labels:rows.map(row=>monthLabel(row.month)),datasets:[{label:'Thu nhập',data:rows.map(row=>row.income),backgroundColor:'rgba(16,185,129,.78)',borderRadius:5},{label:'Chi tiêu',data:rows.map(row=>row.expense),backgroundColor:'rgba(239,68,68,.72)',borderRadius:5}]},options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{position:'top'},tooltip:{callbacks:{label:context=>`${context.dataset.label}: ${money(context.raw)}`,footer:items=>{const row=rows[items[0]?.dataIndex];return row?`Ròng ${signedMoney(row.net)} · tiết kiệm ${rateText(row.rate)}`:''}}}},scales:{x:{grid:{display:false}},y:moneyAxis(rows.flatMap(row=>[row.income,row.expense]))}}});
    state.healthCharts.rate?.destroy();
    state.healthCharts.rate=new Chart($('#healthRateChart'),{type:'bar',data:{labels:rows.map(row=>monthLabel(row.month)),datasets:[
      {type:'bar',label:'Tỷ lệ tiết kiệm',data:rows.map(row=>row.rate===null?null:Math.max(-100,Math.min(100,row.rate*100))),backgroundColor:rows.map(row=>row.rate!==null&&row.rate*100>=flow.target?'rgba(16,185,129,.78)':'rgba(239,68,68,.65)'),borderRadius:4,order:2},
      {type:'line',label:`Mốc ${flow.target}%`,data:rows.map(()=>flow.target),borderColor:'#f59e0b',borderDash:[6,4],borderWidth:2,pointRadius:0,order:1}
    ]},options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{position:'top'},tooltip:{callbacks:{label:context=>context.dataset.type==='line'?context.dataset.label:`Tỷ lệ tiết kiệm: ${rateText(rows[context.dataIndex].rate)} · ròng ${signedMoney(rows[context.dataIndex].net)}`}}},scales:{x:{grid:{display:false}},y:{min:-100,max:100,ticks:{callback:value=>`${value}%`}}}}});
  }
  // Tài sản ròng theo thời gian: cột chồng theo loại tài sản (nợ và ví âm nằm dưới mốc 0) và đường tài sản ròng; chọn 12/24 tháng hoặc toàn bộ lịch sử.
  const NET_PARTS=[['cash','Tiền mặt & ngân hàng','#2563eb'],['savings','Tiết kiệm','#0ea5e9'],['securities','Chứng khoán','#7c3aed'],['gold','Vàng','#f59e0b'],['forex','Ngoại tệ','#14b8a6'],['realEstate','Bất động sản','#84cc16'],['fixed','Tài sản khác','#94a3b8'],['earmarked','Quỹ có mục đích riêng','#ec4899'],['receivables','Cho vay (phải thu)','#f97316'],['debt','Nợ & ví âm','#ef4444']];
  const NET_RANGES=[[12,'12 tháng'],[24,'24 tháng'],[0,'Tất cả']];
  state.netWorthRange=(()=>{try{const raw=localStorage.getItem('netWorthRange'),saved=Number(raw);return raw!==null&&NET_RANGES.some(([months])=>months===saved)?saved:12}catch{return 12}})();
  const NET_MODES=[['total','Đường tổng'],['parts','Theo loại tài sản']];
  state.netWorthMode=(()=>{try{const saved=localStorage.getItem('netWorthMode');return NET_MODES.some(([mode])=>mode===saved)?saved:'total'}catch{return 'total'}})();
  const axisMoney=value=>Math.abs(value)>=1e9?`${(value/1e9).toLocaleString('vi-VN',{maximumFractionDigits:2})} tỷ`:`${Math.round(value/1e6).toLocaleString('vi-VN')} tr`;
  function netWorthStats(points,yearAgoDate){
    const now=points.at(-1),lastMonth=points.length>1?points.at(-2):null,yearAgo=points.find(point=>point.date===yearAgoDate)||null,peak=points.reduce((best,point)=>point.value>best.value?point:best,points[0]);
    const change=(before,label)=>{
      if(!before)return investMetric(label,'—','Chưa đủ lịch sử');
      const diff=now.value-before.value;
      return investMetric(label,`<span class="${diff<0?'neg':'pos'}">${signedMoney(diff)}</span>`,`${before.value>0?`${diff>=0?'+':'−'}${pctText(Math.abs(diff)/before.value)} · `:''}từ ${money(before.value)}`);
    };
    return [change(lastMonth,'Từ cuối tháng trước'),change(yearAgo,'Từ 12 tháng trước'),
      yearAgo?investMetric('Bình quân mỗi tháng',`<span class="${now.value<yearAgo.value?'neg':'pos'}">${signedMoney((now.value-yearAgo.value)/12)}</span>`,'Trong 12 tháng qua'):investMetric('Bình quân mỗi tháng','—','Chưa đủ lịch sử'),
      investMetric('Mức cao nhất',money(peak.value),peak===now?'Đang ở mức cao nhất':`Cuối ${monthLabel(peak.date.slice(0,7))}`)].join('');
  }
  function renderNetWorth(health){
    const net=health.netWorth,total=net.composition.reduce((sum,item)=>sum+item.value,0),all=net.history.points,limit=state.netWorthRange;
    const points=limit?all.slice(-(limit+1)):all;
    $('#healthNetWorth').textContent=money(net.current);
    $('#healthNetWorthStats').innerHTML=netWorthStats(all,net.series[0].date);
    $('#netWorthRange').innerHTML=NET_RANGES.map(([months,label])=>`<button type="button" class="chart-btn${months===limit?' active':''}" data-net-range="${months}">${label}</button>`).join('');
    $('#netWorthMode').innerHTML=NET_MODES.map(([mode,label])=>`<button type="button" class="chart-btn${mode===state.netWorthMode?' active':''}" data-net-mode="${mode}">${label}</button>`).join('');
    $('#healthNetWorthSub').textContent=state.netWorthMode==='parts'?'Cuối mỗi tháng, chia theo loại tài sản':'Cuối mỗi tháng';
    $('#healthNetWorthNote').textContent=`Lịch sử có dữ liệu từ ${monthLabel(all[0].date.slice(0,7))}${limit&&all.length>points.length?`, đang hiển thị ${points.length-1} tháng gần nhất`:''}. Các mốc cuối tháng suy ngược từ số dư hiện tại; vàng, ngoại tệ, chứng khoán tính theo số dư sổ sách (giá vốn), chưa theo giá thị trường. Điểm cuối là hôm nay.`;
    $('#healthComposition').innerHTML=net.composition.map(item=>`<div class="health-composition-row"><span>${esc(item.label)}</span><div class="health-bar thin"><span style="width:${total?item.value/total*100:0}%"></span></div><strong>${money(item.value)}</strong><em>${pctText(total?item.value/total:null)}</em></div>`).join('')+(net.overdrawn.length?`<p class="health-note">Ví đang âm: ${net.overdrawn.map(item=>`${esc(item.name)} −${money(item.amount)}`).join(', ')}. Có trong tài sản ròng nhưng không tính là nợ.</p>`:'')+(health.debt.allowance>0?`<p class="health-note">Cho vay đã trừ dự phòng phải thu khó đòi ${money(health.debt.allowance)}.</p>`:'')+`<p class="health-note">Nợ phải trả ${money(health.debt.total)} đã trừ trong tài sản ròng · xem <a href="#reports-debt" data-report-link="debt" class="card-link">Nợ &amp; cho vay</a>.</p>`;
    if(typeof Chart==='undefined')return;
    state.healthCharts.netWorth?.destroy();
    const labels=points.map((point,index)=>index===points.length-1?'Hôm nay':monthLabel(point.date.slice(0,7)));
    const tooltipChange=context=>{const before=context.dataIndex>0?points[context.dataIndex-1].value:null;return before===null?'':`Thay đổi so với kỳ trước: ${signedMoney(points[context.dataIndex].value-before)}`};
    if(state.netWorthMode==='total'){
      state.healthCharts.netWorth=new Chart($('#healthNetWorthChart'),{type:'line',data:{labels,datasets:[{label:'Tài sản ròng',data:points.map(point=>point.value),borderColor:'#4f46e5',backgroundColor:'rgba(79,70,229,.12)',fill:true,tension:.25,borderWidth:2,pointRadius:points.length>40?0:3,pointHoverRadius:5}]},
        options:{responsive:true,maintainAspectRatio:false,interaction:{mode:'index',intersect:false},plugins:{legend:{display:false},tooltip:{callbacks:{label:context=>money(context.raw),afterLabel:tooltipChange}}},scales:{x:{grid:{display:false}},y:{beginAtZero:false,ticks:{callback:axisMoney}}}}});
      return;
    }
    const bars=NET_PARTS.filter(([key])=>points.some(point=>point.parts[key]!==0)).map(([key,label,color])=>({type:'bar',label,data:points.map(point=>point.parts[key]),backgroundColor:color,stack:'assets',order:2,borderWidth:0}));
    const line={type:'line',label:'Tài sản ròng',data:points.map(point=>point.value),borderColor:'#111827',backgroundColor:'#111827',borderWidth:2,pointRadius:points.length>40?0:3,pointHoverRadius:4,tension:.2,order:1};
    state.healthCharts.netWorth=new Chart($('#healthNetWorthChart'),{data:{labels,datasets:[...bars,line]},options:{responsive:true,maintainAspectRatio:false,interaction:{mode:'index',intersect:false},
      plugins:{legend:{position:'bottom',labels:{boxWidth:12,boxHeight:12,usePointStyle:false}},tooltip:{filter:item=>item.raw!==0,callbacks:{label:context=>`${context.dataset.label}: ${money(context.raw)}`}}},
      scales:{x:{stacked:true,grid:{display:false}},y:{stacked:true,ticks:{callback:axisMoney}}}}});
  }
  $('#netWorthRange').addEventListener('click',event=>{
    const button=event.target.closest('[data-net-range]');if(!button||!state.health)return;
    state.netWorthRange=Number(button.dataset.netRange);try{localStorage.setItem('netWorthRange',String(state.netWorthRange))}catch{}
    renderNetWorth(state.health);
  });
  $('#netWorthMode').addEventListener('click',event=>{
    const button=event.target.closest('[data-net-mode]');if(!button||!state.health)return;
    state.netWorthMode=button.dataset.netMode;try{localStorage.setItem('netWorthMode',state.netWorthMode)}catch{}
    renderNetWorth(state.health);
  });
  // Đầu tab Nợ & cho vay: chỉ số nợ tổng hợp; danh sách từng khoản vay nằm ở tab "Còn nợ" bên dưới nên ở đây chỉ nêu thẻ tín dụng.
  function renderDebtSummary(health){
    const debt=health.debt,limitClass=debt.serviceRatio===null?'':debt.serviceRatio*100>=debt.danger?'neg':debt.serviceRatio*100>=debt.warn?'warn':'pos',cards=debt.rows.filter(item=>item.kind==='card'),loans=debt.rows.filter(item=>item.kind!=='card');
    $('#healthDebt').innerHTML=`<div class="report-card-heading"><div><h3>Tổng quan nợ${tip('debt.total')}</h3><p>Dư nợ phải trả gồm nợ vay và thẻ tín dụng, theo số dư hiện tại</p></div><strong class="${debt.total?'neg':'pos'}">${money(debt.total)}</strong></div>`
      +`<div class="health-mini-grid"><div><span>Nợ / tài sản${tip('debt.toAssets')}</span><strong>${pctText(debt.toAssets,2)}</strong><small>Tài sản ${money(debt.assets)}</small></div><div><span>Nợ / thu nhập 12 tháng${tip('debt.toIncome')}</span><strong>${pctText(debt.toIncome,2)}</strong><small>Thu nhập 12 tháng trước</small></div><div><span>Trả nợ / thu nhập tháng${tip('debt.service')}</span><strong class="${limitClass}">${pctText(debt.serviceRatio)}</strong><small>${money(debt.monthlyRepay)} / ${money(debt.monthlyIncome)} · nên dưới ${debt.warn}–${debt.danger}%</small></div></div>`
      +`<p class="health-note">Nợ vay ${money(loans.reduce((sum,item)=>sum+item.amount,0))} (${loans.length} khoản, chi tiết ở tab “Còn nợ”)${cards.length?` · thẻ tín dụng ${cards.map(item=>`${esc(item.name)} ${money(item.amount)}`).join(', ')}`:''}. Cho vay chưa thu ${money(debt.receivables)}${debt.allowance>0?`, đã trừ dự phòng ${money(debt.allowance)} (còn ${money(debt.receivablesNet)} tính vào tài sản)`:' (tính vào tài sản; chưa có dự phòng khó đòi)'} · chi tiết nhóm thu hồi ở tab “Cho vay”.${loans.length?' Lãi suất các khoản vay chưa được nhập nên chưa xếp thứ tự trả nợ.':''}</p>`;
  }
  function renderHealthInvestments(health){
    const inv=health.investments,rows=[],prices=inv.prices||{};
    const yieldCell=(value,suffix='')=>value===null||value===undefined?'<span class="muted">—</span>':`<strong class="${value<0?'neg':'pos'}">${value>0?'+':''}${value.toLocaleString('vi-VN',{maximumFractionDigits:1})}%${suffix}</strong>`;
    if(inv.savings.rows.length){
      const unrated=inv.savings.rows.filter(item=>!item.rate).length;
      rows.push(`<tr><td><b>Tiết kiệm</b><small>${inv.savings.rows.length} sổ</small></td><td class="num-col">${money(inv.savings.principal)}</td><td class="num-col">${inv.savings.rate===null?'<span class="muted">—</span>':`<strong class="pos">${rateText(inv.savings.rate)}%/năm</strong>`}</td><td>${inv.savings.rate===null?'Chưa nhập lãi suất cho sổ nào. Sửa trong Tài khoản › Sổ tiết kiệm.':`Lãi dự thu ${money(inv.savings.accrued)}${unrated?` · ${unrated} sổ chưa có lãi suất`:''}`} · lãi đã nhận 12 tháng ${money(inv.savings.realized12m)}</td></tr>`);
    }
    for(const item of inv.securities){
      const latest=item.years[0],history=item.years.slice(0,6).map(year=>`<span class="${year.profit<0?'neg':'pos'}">${year.year}: ${signedMoney(Math.round(year.profit))}${year.returnPct===null?'':` · ${year.returnPct.toLocaleString('vi-VN',{maximumFractionDigits:1})}%`}</span>`).join('');
      rows.push(`<tr><td><b>Chứng khoán</b><small>${esc(item.name)}</small></td><td class="num-col">${money(item.balance)}</td><td class="num-col">${latest?yieldCell(latest.returnPct):'<span class="muted">—</span>'}${latest?`<small>năm ${latest.year}</small>`:''}</td><td>${latest?`Lợi suất = lãi/lỗ đã hạch toán ÷ số dư bình quân năm. Tổng đã hạch toán ${signedMoney(Math.round(item.totalProfit))}.`:'Chưa hạch toán lãi/lỗ lần nào.'}${item.pendingYear?` Năm ${item.pendingYear} chưa hạch toán.`:''}<div class="health-years">${history}</div><button type="button" class="health-link-btn" data-health-pnl="${item.id}"><i data-lucide="calculator"></i> Hạch toán lãi/lỗ</button></td></tr>`);
    }
    for(const item of [...inv.gold,...inv.forex]){
      const gold=item.kind==='gold',label=gold?'Vàng':`Ngoại tệ ${esc(item.defaultKey)}`;
      if(!item.configured){rows.push(`<tr><td><b>${label}</b><small>${esc(item.name)}</small></td><td class="num-col">${money(item.balance)}</td><td class="num-col"><span class="muted">—</span></td><td>Chưa thiết lập vị thế (số lượng và giá vốn). Vào tab <a href="#invest" data-page="invest" class="card-link">Đầu tư</a> (mục Tài khoản) để thiết lập.</td></tr>`);continue}
      rows.push(`<tr><td><b>${label}</b><small>${esc(item.name)}</small></td><td class="num-col">${money(item.value===null?item.cost:item.value)}</td><td class="num-col">${yieldCell(item.unrealizedPct)}</td><td>${investQuantityText(item.kind,item.quantity,item.defaultKey)} · vốn ${money(item.cost)}${item.unrealized===null?' · chưa có giá hiện tại':` · chưa chốt ${signedMoney(Math.round(item.unrealized))}`}${item.unallocated>1000?` · ${money(item.unallocated)} chưa có số lượng (tính theo sổ sách)`:''}${item.realized?` · đã chốt ${signedMoney(Math.round(item.realized))}`:''}</td></tr>`);
    }
    for(const item of inv.realEstate){const booked=item.entries.length;rows.push(`<tr><td><b>Bất động sản</b><small>${esc(item.name)}</small></td><td class="num-col">${money(item.balance)}</td><td class="num-col"><span class="muted">${booked?'Đã hạch toán':'Chờ bán'}</span></td><td>Giá vốn theo sổ sách.${booked?` Lãi/lỗ đã hạch toán ${signedMoney(Math.round(item.totalProfit))}.`:' Chưa bán nên chưa có lãi/lỗ.'} Khi bán, hạch toán lãi/lỗ ở tab Đầu tư.</td></tr>`)}
    const benchmark=inv.savings.rate===null?'':` Mốc so sánh: lãi tiết kiệm bình quân ${rateText(inv.savings.rate)}%/năm.`;
    const notes=[];
    if(inv.gold.length)notes.push(prices.gold?`${esc(prices.gold.source)} bán ra ${money(prices.gold.price)}/lượng (ngày ${formatDay(prices.gold.date)}${prices.gold.fetchedOn!==health.asOf?`, lấy lần cuối ${formatDay(prices.gold.fetchedOn)}`:''}), lấy từ API homewallet tối đa 1 lần/ngày; giá thu mua thấp hơn.`:'Chưa lấy được giá vàng từ homewallet nên chưa định giá vàng.');
    if(inv.forex.length)notes.push(prices.fx?`Tỷ giá ngày ${formatDay(prices.fx.date)}, lấy tối đa 1 lần/ngày.`:'Chưa lấy được tỷ giá nên chưa định giá ngoại tệ.');
    $('#healthInvestments').innerHTML=`<div class="health-table-wrap"><table class="health-table"><thead><tr><th>Kênh</th><th class="num-col">Giá trị${tip('inv.value')}</th><th class="num-col">Lợi suất${tip('inv.yield')}</th><th>Chi tiết</th></tr></thead><tbody>${rows.join('')||'<tr><td colspan="4" class="api-empty">Chưa có tài khoản đầu tư.</td></tr>'}</tbody></table></div><p class="health-note">${benchmark}${benchmark&&notes.length?' ':''}${notes.join(' ')}</p>`;
  }
  // ===== Tab tổng quan "Sức khỏe tài chính": mỗi thẻ là một chỉ số, bấm vào mở báo cáo con tương ứng =====
  const HEALTH_STATUS={good:['Tốt','circle-check'],warn:['Chú ý','triangle-alert'],bad:['Cần cải thiện','circle-alert'],none:['Chưa đủ dữ liệu','circle-dashed']};
  // Đường xu hướng nhỏ trong thẻ (SVG thuần). bar: cột quanh mốc 0, target: vạch đứt tham chiếu.
  function sparkline(values,{type='line',target=null}={}){
    const known=values.filter(value=>value!==null&&Number.isFinite(value));if(known.length<2)return '';
    const width=120,height=34,all=[...known,...(target===null?[]:[target]),...(type==='bar'?[0]:[])],min=Math.min(...all),max=Math.max(...all),span=max-min||1,y=value=>height-2-(value-min)/span*(height-4),slot=width/values.length;
    const guide=target===null?'':`<line class="guide" x1="0" x2="${width}" y1="${y(target).toFixed(1)}" y2="${y(target).toFixed(1)}"/>`;
    if(type==='bar')return `<svg class="health-spark" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">${values.map((value,index)=>value===null?'':`<rect class="${target!==null&&value>=target?'up':'down'}" x="${(index*slot+slot*.2).toFixed(1)}" y="${Math.min(y(value),y(0)).toFixed(1)}" width="${(slot*.6).toFixed(1)}" height="${Math.max(1,Math.abs(y(value)-y(0))).toFixed(1)}" rx="1.5"/>`).join('')}${guide}</svg>`;
    const points=values.map((value,index)=>value===null?null:`${(index/(values.length-1)*width).toFixed(1)},${y(value).toFixed(1)}`).filter(Boolean).join(' ');
    return `<svg class="health-spark" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">${guide}<polyline points="${points}"/></svg>`;
  }
  function renderHealthOverview(health){
    const runway=health.runway,now=runway.now,flow=health.flow,current=flow.currentMonth||{income:0,expense:0,net:0,rate:null,livingExpense:0},net=health.netWorth,debt=health.debt,budget=health.budget,inv=health.investments;
    const previous=flow.rows.length>1?flow.rows.at(-2):null,vsPrevious=(now,before)=>before>0?` (${now>=before?'+':'−'}${Math.abs(Math.round((now-before)/before*100))}% so với tháng trước)`:'';
    const target=flow.target/100,first=net.series[0],change=net.current-first.value,today=new Date(`${health.asOf}T00:00:00`),daysInMonth=new Date(today.getFullYear(),today.getMonth()+1,0).getDate(),elapsed=today.getDate()/daysInMonth;
    // Chi sinh hoạt tháng này so với mức trung bình, quy theo số ngày đã qua để không báo động sớm đầu tháng.
    const livingPace=runway.livingCost>0?current.livingExpense/elapsed/runway.livingCost:null;
    const positions=[...inv.gold,...inv.forex],investValue=investTotal(positions,item=>item.value===null?item.cost:item.value)+investTotal([...inv.securities,...inv.realEstate],item=>item.balance),unrealized=investTotal(positions.filter(item=>item.unrealized!==null),item=>item.unrealized);
    const tiles=[
      {view:'runway',tip:'tile.runway',icon:'life-buoy',label:'Số tháng sống được',value:monthsText(now.tier1Months),cls:runwayClass(now.tier1Months,health),status:now.tier1Months===null?'none':now.tier1Months>=runway.target?'good':now.tier1Months>=runway.min?'warn':'bad',
        note:`Thanh khoản + tiết kiệm ${money(now.tier1)}. Tính cả đầu tư ${monthsText(now.tier2Months)} · toàn bộ tài sản ${monthsText(now.tier3Months)}. Nên có ${runway.min}–${runway.target} tháng.`,spark:sparkline((runway.series||[]).map(point=>point.tier1Months),{target:runway.min})},
      {view:'cashflow',tip:'tile.savings',icon:'piggy-bank',label:`Tỷ lệ tiết kiệm TB ${flow.window} tháng`,value:pctText(flow.averageRate),cls:flow.averageRate===null?'':flow.averageRate>=target?'pos':'neg',status:flow.averageRate===null?'none':flow.averageRate>=target?'good':flow.averageRate>=0?'warn':'bad',
        note:`Mốc ${flow.target}%. Tháng này ${current.rate===null?'—':current.rate<-1?'< −100%':pctText(current.rate)} (chưa hết tháng).`,spark:sparkline(flow.rows.map(row=>row.rate===null?null:Math.max(-1,Math.min(1,row.rate))),{type:'bar',target})},
      {view:'cashflow',tip:'tile.cashflow',icon:'arrow-left-right',label:'Dòng tiền tháng này',value:signedMoney(current.net),cls:current.net<0?'neg':'pos',status:current.net>=0?'good':'warn',
        note:`Thu ${money(current.income)}${vsPrevious(current.income,previous?.income)} · chi ${money(current.expense)}${vsPrevious(current.expense,previous?.expense)}. Đã qua ${today.getDate()}/${daysInMonth} ngày.`},
      {view:'expense',tip:'tile.living',icon:'shopping-cart',label:'Chi sinh hoạt tháng này',value:money(current.livingExpense),status:livingPace===null?'none':livingPace<=1.05?'good':livingPace<=1.2?'warn':'bad',
        note:runway.livingCost>0?`Bằng ${pctText(current.livingExpense/runway.livingCost,0)} mức TB ${money(runway.livingCost)}/tháng, trong khi tháng đã qua ${pctText(elapsed,0)}.`:'Chưa có chi phí sinh hoạt để so sánh.'},
      {view:'networth',tip:'tile.networth',icon:'landmark',label:'Tài sản ròng',value:money(net.current),status:change>=0?'good':'warn',
        note:`${signedMoney(Math.round(change))}${first.value?` (${change>0?'+':''}${pctText(change/first.value)})`:''} so với cuối ${monthLabel(first.date.slice(0,7))}.`,spark:sparkline(net.series.map(point=>point.value))},
      {view:'debt',tip:'tile.debt',icon:'hand-coins',label:'Nợ phải trả',value:money(debt.total),status:!debt.total?'good':debt.serviceRatio===null?'none':debt.serviceRatio*100>=debt.danger?'bad':debt.serviceRatio*100>=debt.warn?'warn':'good',
        note:`Trả nợ bằng ${pctText(debt.serviceRatio)} thu nhập tháng (nên dưới ${debt.warn}%) · nợ/tài sản ${pctText(debt.toAssets,2)}.`},
      {view:'investments',tip:'tile.invest',icon:'trending-up',label:'Giá trị đầu tư',value:money(investValue),status:null,
        note:`Vàng, ngoại tệ theo giá hiện tại; chứng khoán, bất động sản theo số dư.${positions.length?` Lãi/lỗ chưa chốt ${signedMoney(Math.round(unrealized))}.`:''}`},
      {view:'budget',tip:'tile.budget',icon:'wallet-cards',label:budget?.scopeName?`Ngân sách ${budget.scopeName}`:'Ngân sách tháng này',value:budget&&budget.limit>0?`${Math.round(budget.percent)}%`:'—',cls:budget&&budget.percent>100?'neg':'',status:!budget||!(budget.limit>0)?'none':budget.percent>100?'bad':budget.percent>elapsed*100+10?'warn':'good',
        note:budget&&budget.limit>0?`${budget.scopeName?'Chi sinh hoạt đã chi':'Đã chi'} ${money(budget.spent)} / ${money(budget.limit)}.`:`Chưa đặt hạn mức${budget?` · ${budget.unbudgetedCount} ghi chép chưa gán ngân sách`:''}.`}
    ];
    const counts={good:0,warn:0,bad:0};for(const tile of tiles)if(tile.status in counts)counts[tile.status]++;
    const chip=status=>{if(!status)return '';const [label,icon]=HEALTH_STATUS[status];return `<em class="health-status ${status}"><i data-lucide="${icon}"></i>${label}</em>`};
    $('#healthOverview').innerHTML=`<div class="health-summary">${['good','warn','bad'].map(status=>`<span class="health-status ${status}"><i data-lucide="${HEALTH_STATUS[status][1]}"></i>${counts[status]} ${HEALTH_STATUS[status][0].toLowerCase()}</span>`).join('')}<small>Số liệu đến ${formatDay(health.asOf)} · đã bỏ giao dịch vay/nợ · chi phí sinh hoạt TB ${runway.window} tháng ${money(runway.livingCost)}/tháng</small></div>`
      +`<div class="health-tiles">${tiles.map(tile=>`<button type="button" class="health-tile" data-report-link="${tile.view}"><span class="health-tile-label"><i data-lucide="${tile.icon}"></i>${esc(tile.label)}${tip(tile.tip)}</span><div class="health-tile-value"><strong class="${tile.cls||''}">${tile.value}</strong>${chip(tile.status)}</div><small>${tile.note}</small>${tile.spark||''}<span class="health-tile-link">${esc(REPORT_VIEWS[tile.view].title)}<i data-lucide="arrow-right"></i></span></button>`).join('')}</div>`;
  }
  $('#healthInvestments').addEventListener('click',event=>{const link=event.target.closest('[data-page]');if(link){event.preventDefault();if(link.dataset.page==='invest')openInvestTab();else $(`#nav-${link.dataset.page}`).click();return}const button=event.target.closest('[data-health-pnl]');if(button)openPnlModal(button.dataset.healthPnl)});
  // ===== Mục tiêu: tiết kiệm đạt số tiền X trước ngày Y, trả nợ, tài sản ròng. Tính toán nằm ở máy chủ (goals.js); phần dưới chỉ vẽ và gửi lệnh. =====
  // Công thức mục tiêu (ngày, lãi ghép, lạm phát, ngày góp kế tiếp) lấy thẳng từ goals.js (window.HomeWalletGoals) — cùng tệp máy chủ dùng — để ô "thử mức góp" và gợi ý trong hộp thoại trả lời ngay khi gõ mà không lệch với máy chủ.
  const GOALS=window.HomeWalletGoals;
  // Bóc tách chi phí của mục tiêu (goal-breakdown-ui.js): phần trên trang chi tiết, hộp soạn bảng, nhập từ tệp Excel/CSV.
  const BD=window.HomeWalletGoalBreakdown.create({api,money,esc,toast,$,GOALS,get state(){return state},metric:(...args)=>goalMetric(...args),moneyShort:value=>moneyShort(value),closeGoalModal:()=>closeGoalModal(),openSettings:section=>{state.settingsSection=section;$('#nav-settings').click()},
    reload:async id=>{await loadGoals();loadHomeGoals();if(id)openGoalDetail(id)}});
  const GOAL_STATUS={covered:'ok',short:'warn',ahead:'ok',on_track:'ok',behind:'warn',overdue:'danger',open:'muted',achieved:'info',done:'ok',paused:'muted',archived:'muted'};
  const GOAL_COLORS={blue:'#2563eb',green:'#16a34a',orange:'#ea580c',purple:'#7c3aed',red:'#dc2626',teal:'#0d9488',pink:'#db2777',slate:'#475569'};
  const GOAL_WORDS={save:{current:'Đã có',remaining:'Còn thiếu',target:'Mục tiêu'},debt:{current:'Đã trả',remaining:'Còn phải trả',target:'Cần trả'},lend:{current:'Đã chuẩn bị',remaining:'Còn thiếu',target:'Cần cho vay'},networth:{current:'Hiện có',remaining:'Còn thiếu',target:'Mục tiêu'},runway:{current:'Hiện có',remaining:'Còn thiếu',target:'Mục tiêu'}};
  const GOAL_TABS=[['following','Đang theo đuổi',item=>['active','paused'].includes(item.status)],['done','Đã hoàn thành',item=>item.status==='done'],['archived','Lưu trữ',item=>item.status==='archived']];
  const GOAL_MONTH_DAYS=GOALS.MONTH_DAYS;
  state.goals=null;state.goalsTab='following';state.goalDetailId=null;state.goalDetail=null;state.goalCapacity=null;state.goalOptions=null;state.goalModal=null;state.goalEntry=null;state.goalChart=null;
  let goalsSeq=0,goalPlanSeq=0;
  const goalDiff=GOALS.dayDiff,goalAddDays=GOALS.addDays,goalAddMonths=GOALS.addMonths;
  const goalMonthYear=day=>{const [year,month]=day.split('-');return `tháng ${Number(month)}/${year}`};
  const goalMonthsToReach=GOALS.monthsToReach,goalRequiredMonthly=GOALS.requiredMonthly,goalRoundUp=GOALS.roundUp;
  // Số tiền lớn viết gọn theo kiểu Việt Nam (3,45 tỷ đ), số đầy đủ để trong title: tránh đọc nhầm tỷ thành triệu ở các ô tổng hợp.
  const moneyShort=value=>{const amount=Number(value)||0,abs=Math.abs(amount),text=(n,digits)=>n.toLocaleString('vi-VN',{maximumFractionDigits:digits});return abs>=1e9?`${text(amount/1e9,2)} tỷ đ`:abs>=1e6?`${text(amount/1e6,1)} triệu đ`:money(amount)};
  const moneyShortHtml=value=>`<span title="${money(value)}">${moneyShort(value)}</span>`;
  // Cần góp = 0 mà chưa đạt: số đang có, sinh lời theo lãi kỳ vọng người dùng đặt, tự lớn đủ mục tiêu khi tới hạn (requiredMonthly chỉ ra 0 khi đã đạt hoặc nhờ lãi).
  const goalCoveredByReturn=goal=>goal.view?.requiredMonthly===0&&!goal.view.achieved&&Number(goal.annualRate)>0&&goal.kind!=='debt';
  // Góp đều = đặt "Góp đều mỗi tháng" hoặc bật góp tự động (goals.js contributesMonthly). Mục tiêu còn lại (góp khi có phát sinh, chờ tài sản tăng giá) không có "cần góp mỗi tháng":
  // con số của chúng là "nếu không góp thêm, đến hạn còn thiếu bao nhiêu" (view.idle, đã tính lãi / tăng giá kỳ vọng nếu có).
  const goalRegular=goal=>Boolean(goal.view?.regular);
  // Mục tiêu theo GIÁ HÔM NAY (để so với tiền đang có, cũng là tiền hôm nay); khác goalAmount (tiền lúc tới hạn) khi mục tiêu tính lạm phát.
  const goalTargetNow=goal=>goal.view?.presentTarget??goal.view?.goalAmount??goal.presentTarget??goal.goalAmount;
  const todayPriceNote=goal=>goal.view?.inflation?' <small class="goal-muted">(giá hôm nay)</small>':'';
  // Thẻ nhắc mục tiêu GÓP ĐỀU (đặt "Góp đều mỗi tháng" hoặc bật góp tự động), kèm số tiền mỗi tháng; mục tiêu góp khi phát sinh không gắn thẻ.
  // Nhãn chủ mục tiêu: hồ sơ/nhóm khác (chỉ xem) hoặc "Chia sẻ bởi …" (mục tiêu người khác chia sẻ với bạn); người tạo thấy "Đã chia sẻ: …".
  const goalOwnerTag=goal=>goal.owner?`<span class="goal-owner${goal.owner.shared?' shared':''}">${goal.owner.shared?'Chia sẻ bởi ':''}${esc(goal.owner.label)}</span>`:'';
  const goalSharedTag=goal=>(goal.sharedWith||[]).length?`<span class="goal-tag shared" title="${esc(goal.sharedWith.map(item=>item.email).join(', '))}"><i data-lucide="users"></i>Đã chia sẻ: ${esc(goal.sharedWith.map(item=>item.label).join(', '))}</span>`:'';
  // Sửa được ở trang đang xem: mục tiêu của chính phạm vi này (khi phạm vi sửa được), hoặc mục tiêu người khác chia sẻ với bạn.
  const goalEditable=goal=>goal.access==='shared'||Boolean(state.goals?.canEdit&&!goal.owner);
  const goalRegularTag=goal=>{if(!goalRegular(goal)||!['active','paused'].includes(goal.status))return '';const auto=goal.contribution?.mode==='auto',amount=auto?goal.contribution.amount:goal.monthlyPlan;return `<span class="goal-tag" title="${auto?`Tự động chuyển ${money(amount)} ngày ${goal.contribution.day} hằng tháng`:`Bạn định góp đều ${money(amount)} mỗi tháng`}"><i data-lucide="repeat"></i>${auto?'Góp tự động':'Góp đều'} ${moneyShort(amount)}/tháng</span>`};
  const goalIdleShortText=goal=>{const idle=goal.view?.idle;if(!idle)return '';return idle.shortfall<=0.5?'không góp thêm vẫn đủ khi tới hạn':`không góp thêm thì đến hạn thiếu ${goal.kind==='runway'?goalMonthsText(idle.shortfall):moneyShort(idle.shortfall)}`};
  // Số tiền đọc thành chữ ngắn để kiểm tra nhanh số 0 khi gõ: 2500000000 → "2 tỷ 500 triệu".
  function goalSpoken(value){
    let rest=Math.round(Number(value)||0);if(rest<=0)return '';
    const parts=[];
    for(const [unit,name] of [[1e9,'tỷ'],[1e6,'triệu'],[1e3,'nghìn']]){const count=Math.floor(rest/unit);if(count){parts.push(`${count.toLocaleString('vi-VN')} ${name}`);rest-=count*unit}}
    if(rest)parts.push(`${rest} đ`);
    return parts.join(' ');
  }
  // Số thập phân kiểu Việt (13,9 tr; 2,5 tỷ), không dùng dấu chấm của toFixed.
  const goalShort=value=>{const abs=Math.abs(value),sign=value<0?'-':'',vi=number=>number.toLocaleString('vi-VN');if(abs>=1e9)return `${sign}${vi(+(abs/1e9).toFixed(2))} tỷ`;if(abs>=1e6)return `${sign}${vi(+(abs/1e6).toFixed(1))} tr`;if(abs>=1e3)return `${sign}${Math.round(abs/1e3)}k`;return `${Math.round(value)}`};
  // Mục tiêu số tháng sống được tính bằng THÁNG, các loại khác bằng tiền.
  const isSavingKind=GOALS.isSaving;
  const goalMonthsText=value=>`${(Math.round(Number(value||0)*10)/10).toLocaleString('vi-VN')} tháng`;
  const goalVal=(goal,value)=>goal.kind==='runway'?goalMonthsText(value):money(value);
  const goalTierLabel=goal=>state.goals?.meta?.tiers?.[goal.tier]||state.goalOptions?.meta?.tiers?.[goal.tier]||'';
  function goalDuration(days){
    if(days<=0)return 'hôm nay';
    if(days<=45)return `còn ${days} ngày`;
    const months=days/GOAL_MONTH_DAYS;
    if(months<24)return `còn ${Math.round(months)} tháng`;
    const years=months/12;return `còn ${years.toFixed(1).replace('.',',').replace(/,0$/,'')} năm`;
  }
  const goalDueText=days=>days<0?`quá ${-days} ngày`:goalDuration(days);
  const goalChip=(goal)=>{const view=goal.view,label=view.statusLabel||'';return `<span class="ins-chip ${GOAL_STATUS[view.status]||'muted'}">${esc(label)}</span>`};
  const goalIconHtml=goal=>`<span class="goal-icon" style="--goal-color:${GOAL_COLORS[goal.color]||GOAL_COLORS.blue}"><i data-lucide="${esc(goal.icon||'target')}"></i></span>`;
  // Thanh tiến độ: vạch mờ ở 25/50/75%, vạch đứng là vị trí lẽ ra phải đạt hôm nay theo kế hoạch.
  function goalBarHtml(goal){
    const view=goal.view,color=GOAL_COLORS[goal.color]||GOAL_COLORS.blue,plan=view.expected!==null&&goalTargetNow(goal)>0&&!['done','achieved','archived'].includes(view.status)?Math.max(0,Math.min(100,view.expected/goalTargetNow(goal)*100)):null;
    // Phần ghi tay (chưa có tiền đối ứng trong sổ) vẽ sọc nối sau phần tài khoản gắn.
    const total=goalTargetNow(goal),manual=view.split&&view.split.manual>0&&total>0?Math.min(view.split.manual/total*100,view.percent):0,solid=Math.max(view.percent-manual,0);
    return `<div class="goal-bar" role="progressbar" aria-label="Tiến độ" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(view.percent)}"><s style="left:25%"></s><s style="left:50%"></s><s style="left:75%"></s><i style="width:${solid}%;background:${color}"></i>${manual>0?`<i class="goal-bar-manual" style="left:${solid}%;width:${manual}%;--goal-color:${color}" title="Ghi tay, chưa có tiền đối ứng trong sổ"></i>`:''}${plan===null?'':`<b class="goal-bar-plan" style="left:${plan}%" title="Vị trí theo kế hoạch hôm nay"></b>`}</div>`;
  }
  function goalAmountsLine(goal){
    const view=goal.view,words=GOAL_WORDS[goal.kind];
    if(goal.kind==='debt')return `<span><b>${money(view.current)}</b> ${words.current.toLowerCase()} / ${money(view.goalAmount)}</span><span class="goal-pct">${Math.round(view.percent)}%</span>`;
    if(goal.kind==='runway')return `<span><b>${goalMonthsText(view.current)}</b> / ${goalMonthsText(goal.target)}</span><span class="goal-pct">${Math.round(view.percent)}%</span>`;
    return `<span><b>${money(view.current)}</b> / ${money(goalTargetNow(goal))}${todayPriceNote(goal)}</span><span class="goal-pct">${Math.round(view.percent)}%</span>`;
  }
  // Ba thành phần của tiến độ mục tiêu tiết kiệm: mốc lúc bắt đầu (để so kế hoạch), số dư tài khoản gắn, phần ghi tay (sọc trên thanh tiến độ).
  function goalSplitLine(goal){
    const split=goal.view.split;if(!split||!(split.manual>0||split.linked>0))return '';
    const parts=[split.linked>0?`<span><i class="goal-dot" style="background:${GOAL_COLORS[goal.color]||GOAL_COLORS.blue}"></i>Tài khoản gắn ${money(split.linked)}</span>`:'',split.manual?`<span><i class="goal-dot goal-dot-manual" style="--goal-color:${GOAL_COLORS[goal.color]||GOAL_COLORS.blue}"></i>Ghi tay, chưa có tiền đối ứng ${money(split.manual)}</span>`:'',Number(goal.startValue)>0?`<span class="goal-muted">Lúc bắt đầu ${money(goal.startValue)}</span>`:''].filter(Boolean);
    return parts.length>1||split.manual?`<div class="goal-split">${parts.join('')}</div>`:'';
  }
  function goalFacts(goal){
    const view=goal.view,facts=[];
    if(goal.status==='done')facts.push(`<span><i data-lucide="circle-check"></i>Hoàn thành ${goal.completedAt?formatDay(goal.completedAt):''}</span>`);
    else if(goal.targetDate)facts.push(`<span><i data-lucide="calendar-days"></i>Hạn ${formatDay(goal.targetDate)}${view.daysLeft!==null?` · ${goalDueText(view.daysLeft)}`:''}</span>`);
    if(view.requiredMonthly!==null&&goal.status!=='done'&&!goalRegular(goal)&&!goalCoveredByReturn(goal)&&view.idle)facts.push(`<span title="Mục tiêu không góp đều (góp khi có phát sinh hoặc chờ tài sản tăng giá)${Number(goal.annualRate)>0?`; đã tính tăng ${numberText(goal.annualRate,2)}%/năm như bạn đặt`:'; chưa đặt mức tăng giá kỳ vọng'}"><i data-lucide="hourglass"></i>Góp khi phát sinh · ${goalIdleShortText(goal)}</span>`);
    else if(view.requiredMonthly!==null&&goal.status!=='done')facts.push(goalCoveredByReturn(goal)?`<span title="Số đang có, sinh lời ${numberText(goal.annualRate,2)}%/năm như bạn đặt, tự đủ mục tiêu khi tới hạn"><i data-lucide="trending-up"></i>Không cần góp thêm (nhờ lãi kỳ vọng ${numberText(goal.annualRate,2)}%/năm)</span>`:`<span><i data-lucide="trending-up"></i>${goalRegular(goal)?`Cần tối thiểu ${money(view.requiredMonthly)}/tháng để kịp hạn`:`Cần góp ${money(view.requiredMonthly)}/tháng`}</span>`);
    if(goal.contribution&&['active','paused'].includes(goal.status))facts.push(`<span><i data-lucide="repeat"></i>Tự động góp ${money(goal.contribution.amount)}/tháng (ngày ${goal.contribution.day})</span>`);
    if(goal.hasBreakdown)facts.push(BD.cardFact(goal));
    if(view.projected?.date&&goal.status!=='done'&&!view.achieved&&!(goal.targetDate&&view.projected.onTime))facts.push(`<span><i data-lucide="flag"></i>Dự kiến đạt ${goalMonthYear(view.projected.date)}</span>`);
    return facts.join('');
  }
  function goalCardHtml(goal){
    const kind=state.goals?.meta?.kinds?.[goal.kind]?.label||'';
    return `<article class="goal-card ${goal.status}" tabindex="0" role="button" data-goal-open="${goal.id}" aria-label="Mở mục tiêu ${esc(goal.name)}">`
      +`<header>${goalIconHtml(goal)}<div class="goal-title"><b>${esc(goal.name)}</b><small>${goalRegularTag(goal)}${goalSharedTag(goal)}${goalOwnerTag(goal)}${esc(kind)}${goal.priority===1?' · ưu tiên cao':goal.priority===3?' · ưu tiên thấp':''}</small></div>${goalChip(goal)}</header>`
      +goalBarHtml(goal)+`<div class="goal-amounts">${goalAmountsLine(goal)}</div><div class="goal-facts">${goalFacts(goal)}</div></article>`;
  }
  function goalMetric(label,value,note,cls=''){return `<div class="report-metric"><span>${label}</span><strong class="${cls}">${value}</strong><small>${note||''}</small></div>`}
  // Thanh tổng hợp gọn đầu trang Mục tiêu: số mục tiêu (góp đều / góp khi phát sinh), số cần để dành mỗi tháng cho mục tiêu góp đều so với số để dành được, tình trạng.
  // Không có ô "đã tích lũy": cộng tiền của các mục tiêu khác nhau (mua nhà, học phí, cho vay...) không nói lên điều gì.
  function goalSummaryHtml(data){
    const s=data.summary,cap=state.goalCapacity,statusCount=key=>s.byStatus[key]||0,hasGoals=s.following>0;
    // Tốt: vượt/đúng tiến độ (góp đều) hoặc tự đủ khi tới hạn (không góp đều). Cần chú ý: chậm, quá hạn. "Còn thiếu khi tới hạn" của mục tiêu chờ tăng giá đếm riêng.
    const good=statusCount('ahead')+statusCount('on_track')+statusCount('covered'),weak=statusCount('behind')+statusCount('overdue'),short=statusCount('short');
    const active=(data.goals||[]).filter(goal=>goal.status==='active'),regular=active.filter(goalRegular).length;
    const countNote=[regular?`${regular} góp đều`:'',active.length-regular?`${active.length-regular} góp khi phát sinh`:'',s.achievedPending?`${s.achievedPending} đã đạt, chờ xác nhận`:''].filter(Boolean).join(' · ');
    // "Góp đều mỗi tháng": tổng số bạn góp đều (mức tự động, hoặc mức đã đặt mà bạn tự chuyển), kèm mức tối thiểu cần để các mục tiêu đó kịp hạn và số để dành được.
    const regularGoals=active.filter(goalRegular),amountOf=goal=>goal.contribution?.mode==='auto'?Number(goal.contribution.amount)||0:Number(goal.monthlyPlan)||0,planned=regularGoals.reduce((total,goal)=>total+amountOf(goal),0);
    let need='—',needNote=s.adhocCount?'chưa có mục tiêu góp đều':'đặt “Góp đều mỗi tháng” ở mục tiêu để theo dõi',cls='';
    if(regularGoals.length){
      need=moneyShortHtml(planned);
      const who=regularGoals.length<=2?regularGoals.map(goal=>`“${esc(goal.name)}”`).join(', '):`${regularGoals.length} mục tiêu`;
      const required=s.requiredMonthly>0?`cần tối thiểu ${moneyShort(s.requiredMonthly)} để kịp hạn${planned<s.requiredMonthly-0.5?' (đang góp thấp hơn)':''}`:'tự đủ khi tới hạn nhờ lãi kỳ vọng';
      if(planned<s.requiredMonthly-0.5)cls='neg';
      needNote=`${who} · ${required}${cap&&Number.isFinite(cap.capacity)?` · để dành TB ${moneyShort(Math.max(cap.capacity,0))}/tháng`:''}`;
    }
    const stat=(label,value,note,className='')=>`<div class="goals-stat"><span>${label}</span><strong class="${className}">${value}</strong>${note?`<small>${note}</small>`:''}</div>`;
    return `<div class="goals-summary goals-summary-bar">`
      +stat('Đang theo đuổi',String(s.following),countNote)
      +stat('Góp đều mỗi tháng',need,needNote,cls)
      +stat('Tình trạng',hasGoals?[good?`${good} tốt`:'',weak?`<span class="neg">${weak} cần chú ý</span>`:'',short?`<span class="warn">${short} còn thiếu</span>`:''].filter(Boolean).join(' · ')||'—':'—',
        hasGoals?[['ahead','vượt tiến độ'],['on_track','đúng tiến độ'],['covered','tự đủ khi tới hạn'],['behind','chậm'],['overdue','quá hạn'],['short','còn thiếu khi tới hạn']].filter(([key])=>statusCount(key)).map(([key,label])=>`${statusCount(key)} ${label}`).join(' · '):'',weak||short?'':good?'pos':'')
      +`</div>`;
  }
  function goalAlertsHtml(data){
    const out=[];
    // Tính trùng / chia vượt số dư, trên MỌI mục tiêu đang theo đuổi (cả hồ sơ/nhóm khác): mục tiêu người xem không thấy chỉ ghi "một mục tiêu khác". Nút Sửa cho từng mục tiêu sửa được ở đây.
    const byId=new Map((data.goals||[]).map(goal=>[goal.id,goal]));
    for(const item of data.allocation||[]){
      const fix=item.goals.filter(entry=>entry.id&&byId.has(entry.id)&&goalEditable(byId.get(entry.id))&&byId.get(entry.id).access!=='shared').map(entry=>`<button type="button" class="health-link-btn" data-goal-action="edit" data-id="${entry.id}"><i data-lucide="pencil"></i> Sửa “${esc(entry.name)}”</button>`).join('');
      out.push(`<div class="goal-alert warn"><i data-lucide="triangle-alert"></i><span>Tài khoản <b>${esc(item.name)}</b>${item.profileLabel?` (${esc(item.profileLabel)})`:''} đang được ${item.goals.length} mục tiêu cùng tính: ${esc(GOALS.allocationText(item.goals))}. ${item.over>0.5?`Tổng ${money(item.allocated)} nhưng chỉ có ${money(item.balance)}`:'Gắn “Toàn bộ số dư” cùng lúc với mục tiêu khác là tính tiền hai lần'}. Giảm phần chia hoặc bỏ liên kết ở một mục tiêu.${fix?` ${fix}`:''}</span></div>`);
    }
    const achieved=data.goals.filter(goal=>goal.view.status==='achieved');
    for(const goal of achieved)out.push(`<div class="goal-alert ok"><i data-lucide="trophy"></i><span>Chúc mừng! <b>${esc(goal.name)}</b> đã đạt mục tiêu.${data.canEdit?` <button type="button" class="health-link-btn" data-goal-action="done" data-id="${goal.id}">Đánh dấu hoàn thành</button>`:''}</span></div>`);
    for(const goal of data.goals.filter(item=>['active','paused'].includes(item.status)&&item.links.some(link=>link.missing)))out.push(`<div class="goal-alert warn"><i data-lucide="triangle-alert"></i><span><b>${esc(goal.name)}</b> có tài khoản gắn kèm không còn tồn tại (${goal.links.filter(link=>link.missing).map(link=>link.lostName?`“${esc(link.lostName)}”`:'không rõ tên').join(', ')}); số liệu có thể thiếu. <button type="button" class="health-link-btn" data-goal-action="goto-missing" data-id="${goal.id}"><i data-lucide="arrow-right"></i> Xem và sửa</button></span></div>`);
    for(const goal of data.goals.filter(item=>item.status==='active'))for(const note of (goal.advice?.notes||[]).filter(item=>item.level==='warn'))out.push(`<div class="goal-alert warn"><i data-lucide="calendar-clock"></i><span>Sổ tiết kiệm <b>${esc(note.account)}</b> gắn với mục tiêu <b>${esc(goal.name)}</b> ${note.code==='matured'?`đã đáo hạn ${formatDay(note.maturityDate)}, chưa tất toán.`:`đáo hạn ${formatDay(note.maturityDate)}, sau hạn mục tiêu ${-note.gapDays} ngày.`}</span></div>`);
    return out.join('');
  }
  // ----- Tháng này cần góp: việc cần làm (góp bao nhiêu, đã góp chưa); đủ/thiếu khi tới hạn nằm ở trang chi tiết -----
  const GOAL_PRIORITY_TEXT={1:'ưu tiên cao',2:'ưu tiên vừa',3:'ưu tiên thấp'};
  const GOAL_MONTH_STATE={done:['circle-check','pos','Đã góp đủ'],partial:['circle-alert','warn','Đã góp một phần'],todo:['circle','neg','Chưa góp'],scheduled:['clock','muted','Tự động']};
  function goalMonthRowHtml(row){
    const [icon,cls]=GOAL_MONTH_STATE[row.state];
    const status=row.state==='done'?`Đã góp ${money(row.paid)}`:row.state==='scheduled'?`Tự động chuyển ngày ${row.autoDay}`:row.state==='partial'?`Đã góp ${money(row.paid)}, còn ${money(row.left)}`:'Chưa có khoản nào';
    return `<li class="goal-month-row ${cls}"><i data-lucide="${icon}"></i><span class="goal-month-name"><button type="button" class="goal-plan-link" data-goal-open="${row.id}">${esc(row.name)}</button>${row.owner?` <small class="goal-muted">${row.owner.shared?'chia sẻ bởi ':''}${esc(row.owner.label)}</small>`:''}</span><b>${money(row.amount)}</b><small class="goal-month-status">${status}</small></li>`;
  }
  function goalPlanHtml(){
    const plan=state.goalPlan;
    if(!plan||plan.scope!==state.currentProfileId||(!plan.rows.length&&!plan.adhoc))return '<section class="health-section goal-plan" id="goalMonthPlan" hidden></section>';
    const [year,month]=plan.month.split('-'),title=`Tháng ${Number(month)}/${year} cần góp`;
    const adhoc=plan.adhoc?`<p class="goal-muted">${plan.adhoc} mục tiêu góp khi có phát sinh không nằm trong danh sách này${plan.rows.length?'':'. Muốn góp đều cho mục tiêu nào thì Sửa mục tiêu đó và điền “Góp đều mỗi tháng”'}.</p>`:'';
    if(!plan.rows.length)return `<section class="health-section goal-plan" id="goalMonthPlan"><div class="health-section-head"><h2>${title}</h2><p>Chưa có mục tiêu góp đều.</p></div>${adhoc}</section>`;
    const headline=plan.toDo>0.5?`Còn phải góp <b class="neg">${money(plan.toDo)}</b>`:plan.scheduled>0.5?'Phần còn lại sẽ tự động chuyển':'<b class="pos">Đã góp đủ tháng này</b>';
    const over=plan.overCapacity?`<div class="goal-alert warn"><i data-lucide="triangle-alert"></i><span>Tổng góp đều mỗi tháng (${money(plan.total)}) lớn hơn số bạn để dành được trung bình (${money(plan.capacity)}/tháng${plan.window?`, ${plan.window} tháng gần nhất`:''}).</span></div>`:'';
    return `<section class="health-section goal-plan" id="goalMonthPlan"><div class="health-section-head"><h2>${title}</h2><p>Các mục tiêu góp đều: số bạn định góp mỗi tháng và tiền đã vào tài khoản gắn (hoặc góp tay) trong tháng.</p></div>`
      +`<p class="goal-month-total">${headline}${plan.scheduled>0.5&&plan.toDo>0.5?` · ${money(plan.scheduled)} sẽ tự động chuyển`:''} · đã góp ${money(plan.paid)} / ${money(plan.total)}</p>`
      +`<ul class="goal-month-list">${plan.rows.map(goalMonthRowHtml).join('')}</ul>${over}${adhoc}</section>`;
  }
  async function loadGoalPlan(){
    const seq=++goalPlanSeq;
    try{
      const plan=(await api('/goals/plan')).data;if(seq!==goalPlanSeq)return;
      state.goalPlan={...plan,scope:state.currentProfileId};
      // Khung có id riêng: id goalPlan là ô "Góp đều mỗi tháng" trong hộp thoại mục tiêu (trùng id từng làm hộp thoại đọc/ghi nhầm vào khung này).
      const node=$('#goalMonthPlan');if(!node||state.goalDetailId)return;
      node.outerHTML=goalPlanHtml();lucide.createIcons();
    }catch{}
  }
  // ----- Ai đã góp (mục tiêu của nhóm) -----
  const CONTRIB_COLORS=['#2563eb','#ea580c','#16a34a','#7c3aed','#0d9488','#db2777','#475569'];
  function goalContributionsHtml(goal){
    const data=goal.contributions;if(!data||!data.rows.length)return '';
    const color=(row,index)=>row.label===''?'#94a3b8':CONTRIB_COLORS[index%CONTRIB_COLORS.length];
    const bar=data.rows.map((row,index)=>row.amount>0?`<i style="width:${row.percent}%;background:${color(row,index)}" title="${esc(row.label||'Chưa rõ nguồn')}: ${Math.round(row.percent)}%"></i>`:'').join('');
    const list=data.rows.map((row,index)=>`<div class="goal-contrib-item"><s style="background:${color(row,index)}"></s><span>${esc(row.label||'Chưa rõ nguồn')}</span><b>${money(row.amount)} · ${row.percent>0&&row.percent<1?'<1':Math.round(row.percent)}%</b><small>${[row.linked?`trong tài khoản gắn kèm ${money(row.linked)}`:'',row.manual?`${row.manual<0?'rút':'góp'} ghi tay ${money(Math.abs(row.manual))}`:''].filter(Boolean).join(' · ')}</small></div>`).join('');
    return `<section class="health-section goal-contrib"><div class="health-section-head"><h2>Ai đã góp</h2><p>Tính từ thành phần góp vốn của các tài khoản gắn kèm (tài khoản cá nhân thuộc về chính người đó) và các khoản góp ghi tay có chọn người. “Chưa rõ nguồn” là tiền vào tài khoản chung không phải Góp vốn (lãi, tiền mừng, số dư mở đầu...).</p></div><div class="goal-contrib-bar" aria-hidden="true">${bar}</div><div class="goal-contrib-list">${list}</div></section>`;
  }
  // ----- Sổ tiết kiệm có kỳ hạn so với hạn mục tiêu -----
  function goalSavingsHtml(goal){
    const advice=goal.advice;if(!advice||(!advice.notes.length&&!advice.suggestion))return '';
    const lines=advice.notes.map(note=>{
      const name=`<b>${esc(note.account)}</b> (${money(note.amount)})`;
      if(note.code==='matured')return ['warn','calendar-x',`Sổ ${name} đã đáo hạn ${formatDay(note.maturityDate)} nhưng chưa tất toán. Tất toán hoặc tái tục để tiền không nằm yên.`];
      if(note.code==='after')return ['warn','calendar-clock',`Sổ ${name} đáo hạn ${formatDay(note.maturityDate)}, <b>sau hạn mục tiêu ${-note.gapDays} ngày</b>. Muốn có tiền đúng hạn phải tất toán trước hạn (thường chỉ hưởng lãi không kỳ hạn) hoặc dời hạn mục tiêu.`];
      if(note.code==='early')return ['info','calendar-check',`Sổ ${name} đáo hạn ${formatDay(note.maturityDate)}, sớm hơn hạn mục tiêu ${note.gapDays} ngày.${note.renew?` Gợi ý: tái tục kỳ hạn <b>${note.renew.months} tháng</b> (đến ${formatDay(note.renew.date)}${note.renew.daysBefore?`, trước hạn ${note.renew.daysBefore} ngày`:', đúng hạn'}).`:' Gần hạn mục tiêu quá nên cân nhắc để tiền không kỳ hạn.'}`];
      return ['ok','circle-check',`Sổ ${name} đáo hạn ${formatDay(note.maturityDate)}, ${note.gapDays} ngày trước hạn mục tiêu: khớp hạn.`];
    });
    if(advice.suggestion){
      const far=advice.suggestion.daysBefore>120;
      lines.push(['info','piggy-bank',far
        ?`Hạn mục tiêu còn xa hơn kỳ hạn dài nhất: nếu gửi tiết kiệm mới hôm nay, chọn <b>${advice.suggestion.months} tháng</b> (đáo hạn ${formatDay(advice.suggestion.date)}), rồi tái tục; ở lần cuối chọn kỳ hạn kết thúc trước hạn mục tiêu.`
        :`Nếu gửi tiết kiệm mới hôm nay: kỳ hạn dài nhất vẫn kịp hạn là <b>${advice.suggestion.months} tháng</b>, đáo hạn ${formatDay(advice.suggestion.date)}${advice.suggestion.daysBefore?` (trước hạn mục tiêu ${advice.suggestion.daysBefore} ngày)`:' (đúng hạn mục tiêu)'}. Chọn kỳ hạn ngắn hơn nếu có thể cần rút sớm.`]);
    }
    return `<section class="health-section"><div class="health-section-head"><h2>Sổ tiết kiệm và hạn mục tiêu</h2><p>So ngày đáo hạn của các sổ gắn kèm với hạn mục tiêu (kỳ hạn app hỗ trợ: 1, 3, 6, 9, 12, 24 tháng).</p></div><div class="goal-alert-stack">${lines.map(([level,icon,text])=>`<div class="goal-alert ${level}"><i data-lucide="${icon}"></i><span>${text}</span></div>`).join('')}</div></section>`;
  }
  function renderGoals(){
    const data=state.goals,box=$('#goalsContent');if(!data)return;
    $('#openAddGoal').hidden=!data.canEdit;$('#openImportGoal').hidden=!data.canEdit;
    if(state.goalDetailId){box.hidden=true;$('#goalDetail').hidden=false;renderGoalDetail();return}
    box.hidden=false;$('#goalDetail').hidden=true;
    if(!data.goals.length){
      const group=goalsGroupView();
      box.innerHTML=`<div class="goal-empty"><span class="goal-empty-icon"><i data-lucide="target"></i></span><h2>${group?'Chưa có mục tiêu nào trong nhóm':'Chưa có mục tiêu nào'}</h2><p>${group?'Ở đây hiện mục tiêu chung của nhóm và mục tiêu của từng thành viên (chỉ xem). Mục tiêu cá nhân tạo ở hồ sơ của từng người; mục tiêu chung của cả nhóm do người quản trị tạo tại đây.':'Đặt một con số và một hạn cho điều bạn muốn đạt: quỹ khẩn cấp, mua xe, trả hết nợ, tài sản ròng. Ứng dụng tính mỗi tháng cần góp bao nhiêu, dự kiến đạt lúc nào và báo khi chậm tiến độ.'}</p>${data.canEdit?`<button type="button" class="primary-action-btn" data-goal-action="add"><i data-lucide="plus"></i> ${group?'Tạo mục tiêu chung':'Tạo mục tiêu đầu tiên'}</button>`:''}</div>`;
      lucide.createIcons();return;
    }
    const tab=GOAL_TABS.find(item=>item[0]===state.goalsTab)||GOAL_TABS[0],shown=data.goals.filter(tab[2]);
    const tabs=`<div class="sav-view-tabs goal-tabs" role="tablist">${GOAL_TABS.map(([key,label,test])=>{const count=data.goals.filter(test).length;return count||key==='following'?`<button class="sav-view-tab ${key===tab[0]?'active':''}" data-goal-tab="${key}" role="tab">${label} <span>${count}</span></button>`:''}).join('')}</div>`;
    box.innerHTML=(goalsGroupView()?'<p class="goal-scope-note"><i data-lucide="users"></i>Đang xem mục tiêu của cả nhóm: mục tiêu chung của nhóm, của từng thành viên và của các nhóm con (chỉ xem; muốn sửa, chuyển sang hồ sơ hoặc nhóm của mục tiêu đó).</p>':'')+goalSummaryHtml(data)+goalAlertsHtml(data)+goalPlanHtml()+tabs+(shown.length?`<div class="goal-grid">${shown.map(goalCardHtml).join('')}</div>`:'<div class="api-empty">Không có mục tiêu nào ở nhóm này.</div>');
    lucide.createIcons();
  }
  async function loadGoals(){
    const seq=++goalsSeq;
    try{
      // Mở thẳng từ địa chỉ (#goals): phải biết hồ sơ đang xem có phải nhóm không trước khi vẽ.
      if(!state.profiles.length)await loadProfiles();
      const data=(await api('/goals')).data;if(seq!==goalsSeq)return;
      state.goals=data;
      if(state.goalDetailId){
        if(!data.goals.some(goal=>String(goal.id)===String(state.goalDetailId)))state.goalDetailId=null;
        else state.goalDetail=(await api(`/goals/${state.goalDetailId}`)).data;
      }
      renderGoals();loadGoalCapacity();loadGoalPlan();
    }catch(error){if(seq===goalsSeq)$('#goalsContent').innerHTML=`<div class="api-empty api-error">${esc(error.message)}</div>`}
  }
  async function loadGoalCapacity(){
    try{
      state.goalCapacity=(await api('/goals/capacity')).data;
      const summary=$('#goalsContent .goals-summary');
      if(state.goals&&!state.goalDetailId&&summary){summary.outerHTML=goalSummaryHtml(state.goals);lucide.createIcons()}
    }catch{}
  }
  function showGoals(){if(state.goalDetailId)history.replaceState(null,'',`#goals-${state.goalDetailId}`);loadGoals()}
  async function openGoalDetail(id){
    state.goalDetailId=String(id);history.replaceState(null,'',`#goals-${id}`);
    try{state.goalDetail=(await api(`/goals/${id}`)).data;renderGoals();$('.pages')?.scrollTo?.({top:0})}catch(error){state.goalDetailId=null;history.replaceState(null,'','#goals');toast(error.message,true);renderGoals()}
  }
  function closeGoalDetail(){state.goalDetailId=null;state.goalDetail=null;if(state.goalChart){state.goalChart.destroy();state.goalChart=null}history.replaceState(null,'','#goals');renderGoals()}

  // ----- Trang chi tiết -----
  function goalWhatIf(goal,monthly){
    if(goal.view.breakdown&&goal.breakdown)return BD.whatIf(goal,monthly);
    const view=goal.view,runway=goal.kind==='runway',rate=goal.kind==='debt'||runway?0:(goal.annualRate||0),unitMonthly=runway?(view.livingCost>0?monthly/view.livingCost:0):monthly,months=goalMonthsToReach(view.current,view.goalAmount,unitMonthly,rate,!isSavingKind(goal.kind));
    if(view.achieved)return 'Mục tiêu đã đạt.';
    if(runway&&!(view.livingCost>0))return 'Chưa có chi phí sinh hoạt để đổi số tiền ra số tháng sống được.';
    if(!(monthly>0))return 'Nhập số tiền góp mỗi tháng để xem ngày dự kiến đạt.';
    if(!Number.isFinite(months)||months>600)return 'Với mức này sẽ không đạt trong 50 năm.';
    const date=goalAddDays(state.goals.today,Math.round(months*GOAL_MONTH_DAYS)),text=`Dự kiến đạt <b>${goalMonthYear(date)}</b> (sau ${months<1?'dưới 1':Math.round(months)} tháng).`;
    if(!goal.targetDate)return text;
    const left=Math.max(goalDiff(state.goals.today,goal.targetDate),0)/GOAL_MONTH_DAYS,onTime=goalDiff(state.goals.today,goal.targetDate)>0&&months<=Math.max(1,Math.ceil(left-1e-9));
    const late=goalDiff(goal.targetDate,date);
    return `${text} ${onTime?'<span class="pos">Kịp hạn.</span>':`<span class="neg">Muộn hơn hạn ${late>=60?`khoảng ${Math.round(late/GOAL_MONTH_DAYS)} tháng`:`${late} ngày`}.</span>`}`;
  }
  function goalLinksTable(goal){
    if(!goal.links.length)return '';
    const debt=goal.kind==='debt',canFix=goalEditable(goal)&&goal.access!=='shared'&&['active','paused'].includes(goal.status);
    // Giữ chỗ một phần trên ví mà số dư đã xuống dưới phần giữ: nói rõ thiếu bao nhiêu, cho Bù lại (mở Góp tiền điền sẵn) hoặc giảm phần giữ chỗ.
    const shortNote=link=>link.short&&!link.missing?`<div class="goal-short"><span>Thiếu ${money(link.amount-link.held)}: ${esc(link.name)} chỉ còn ${money(link.held)}</span>${canFix?`<button type="button" class="health-link-btn" data-goal-action="refill" data-id="${goal.id}" data-key="${esc(link.key)}" data-amount="${Math.round(link.amount-link.held)}"><i data-lucide="plus"></i> Bù lại</button><button type="button" class="health-link-btn" data-goal-action="shrink" data-id="${goal.id}" data-key="${esc(link.key)}"><i data-lucide="minus"></i> ${link.held>0?`Giảm giữ chỗ xuống ${money(Math.floor(link.held))}`:'Bỏ gắn'}</button>`:''}</div>`:'';
    // Tài khoản gắn đã bị xóa / chuyển hồ sơ: bỏ khỏi mục tiêu, hoặc thay bằng tài khoản khác (mở form Sửa, gợi ý tài khoản cùng tên).
    const missingNote=link=>link.missing?`<div class="goal-short goal-missing"><span>${link.lostName?`“${esc(link.lostName)}”`:'Tài khoản này'} đã bị xóa hoặc chuyển sang hồ sơ khác nên đang tính 0đ.</span>${canFix?`<button type="button" class="health-link-btn" data-goal-action="relink" data-id="${goal.id}" data-key="${esc(link.key)}" data-name="${esc(link.lostName||'')}"><i data-lucide="replace"></i> Thay bằng…</button><button type="button" class="health-link-btn" data-goal-action="drop-link" data-id="${goal.id}" data-key="${esc(link.key)}"><i data-lucide="unlink"></i> Bỏ khỏi mục tiêu</button>`:''}</div>`:'';
    // Mục tiêu khác (mọi hồ sơ/nhóm) cũng dành tiền trên tài khoản này: tính trùng thì cảnh báo, kèm nút Sửa.
    const othersNote=link=>link.others?.length&&!link.missing?`<div class="goal-short${link.over?'':' goal-shared-note'}"><span>${link.over?'Tính trùng: tài khoản này cũng':'Tài khoản này cũng'} đang dành ${esc(link.othersText)}${link.over?`. Tổng các mục tiêu vượt số dư ${money(link.held)}.`:'.'}</span>${link.over&&canFix?`<button type="button" class="health-link-btn" data-goal-action="edit" data-id="${goal.id}"><i data-lucide="pencil"></i> Sửa phần chia</button>`:''}</div>`:'';
    const rows=goal.links.map(link=>`<tr><td>${esc(link.missing&&link.lostName?link.lostName:link.name)}${link.saving?` <small class="goal-muted">· đáo hạn ${formatDay(link.saving.maturityDate)}</small>`:''}${link.profileLabel?` <small class="goal-muted">· ${esc(link.profileLabel)}</small>`:''}${link.missing?' <span class="ins-chip danger">Không còn</span>':''}${link.short?' <span class="ins-chip warn">Thiếu số dư</span>':''}${link.over?' <span class="ins-chip warn">Tính trùng</span>':''}${shortNote(link)}${missingNote(link)}${othersNote(link)}</td><td class="num-col">${money(link.held)}${link.market?`<small class="goal-sub">giá thị trường · vốn ${money(link.market.cost)}${link.market.unrealized!==null?` · ${link.market.unrealized>=0?'lãi':'lỗ'} ${money(Math.abs(link.market.unrealized))}`:''}</small>`:''}</td>${debt?'':`<td>${link.mode==='all'?'Toàn bộ số dư':`Một phần: ${money(link.amount)}`}</td>`}<td class="num-col"><b>${money(link.counted)}</b></td></tr>`).join('');
    return `<section class="health-section"><div class="health-section-head"><h2>${debt?'Khoản nợ đang theo dõi':'Tài khoản gắn với mục tiêu'}</h2><p>${debt?'Dư nợ đọc trực tiếp từ Firefly.':'Số dư đọc trực tiếp từ Firefly, cập nhật khi bạn mở trang. Vàng và ngoại tệ tính theo giá thị trường.'}</p></div><div class="health-table-wrap"><table class="invest-table goal-table"><thead><tr><th>Tài khoản</th><th class="num-col">${debt?'Dư nợ':'Số dư'}</th>${debt?'':'<th>Cách tính</th>'}<th class="num-col">${debt?'Dư nợ tính':'Tính cho mục tiêu'}</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }
  // Lịch sử góp: gắn tài khoản, chuyển khoản (kèm giao dịch), tách quỹ (goal.events) và ghi tay (goal.entries) trong cùng một danh sách, mới nhất trước.
  function goalEntriesTable(goal,canEdit){
    if(!isSavingKind(goal.kind))return '';
    const members=state.goals?.meta?.members||[],showWho=members.length>0,whoOf=id=>members.find(item=>item.id===id)?.label||'';
    const EVENT_LABELS={link:'Gắn tài khoản',move:'Chuyển khoản',fund:'Tách quỹ riêng'};
    const rows=[
      ...(goal.events||[]).map(event=>({date:event.date,order:event.id*2,html:`<tr><td>${formatDay(event.date)}</td><td><span class="ins-chip">${EVENT_LABELS[event.kind]||event.kind}</span></td><td class="num-col pos">+${money(event.amount)}</td><td>${event.kind==='link'?`${esc(event.accountName)} · ${event.mode==='all'?'cả số dư lúc gắn':'một phần'}`:`${esc(event.fromName)} → ${esc(event.accountName)}`}${event.note?` <small class="goal-muted">· ${esc(event.note)}</small>`:''}${event.txId?` <button type="button" class="health-link-btn" data-goal-action="open-txn" data-txn="${esc(event.txId)}" data-account="${esc(event.fromAccountId)}"><i data-lucide="external-link"></i> Giao dịch</button>`:''}</td>${showWho?'<td></td>':''}${canEdit?'<td></td>':''}</tr>`})),
      ...(goal.entries||[]).map(entry=>({date:entry.date,order:entry.id*2+1,html:`<tr><td>${formatDay(entry.date)}</td><td><span class="ins-chip muted">Ghi tay</span></td><td class="num-col ${entry.amount<0?'neg':'pos'}">${entry.amount<0?'−':'+'}${money(Math.abs(entry.amount))}</td><td>${esc(entry.note||'')}</td>${showWho?`<td>${esc(whoOf(entry.contributor)||'—')}</td>`:''}${canEdit?`<td class="goal-row-actions"><button type="button" class="icon-action-btn" data-goal-action="del-entry" data-id="${goal.id}" data-entry="${entry.id}" title="Xóa khoản ghi tay này" aria-label="Xóa khoản ghi tay này"><i data-lucide="trash-2"></i></button></td>`:''}</tr>`}))
    ].sort((a,b)=>b.date.localeCompare(a.date)).map(row=>row.html).join('');
    return `<section class="health-section"><div class="health-section-head"><h2>Lịch sử góp</h2><p>Gắn tài khoản và chuyển khoản lấy số từ Firefly; ghi tay là con số trên sổ mục tiêu, không có tiền đối ứng trong sổ.</p></div>${rows?`<div class="health-table-wrap"><table class="invest-table goal-table"><thead><tr><th>Ngày</th><th>Loại</th><th class="num-col">Số tiền</th><th>Chi tiết</th>${showWho?'<th>Người góp</th>':''}${canEdit?'<th></th>':''}</tr></thead><tbody>${rows}</tbody></table></div>`:'<div class="api-empty">Chưa có khoản góp nào.</div>'}</section>`;
  }
  // Cách góp: tự động (hóa đơn chuyển khoản của app) / góp đều bạn tự chuyển (đã đặt "Góp đều mỗi tháng", app không tự chuyển) / góp khi có phát sinh.
  // Kèm tiền thực tế vào các tài khoản gắn 3 tháng gần nhất (goal.inflows, máy chủ đọc từ Firefly) để thấy tháng nào đã góp đủ.
  function goalContributionHtml(goal,canEdit){
    if(!isSavingKind(goal.kind)||!['active','paused'].includes(goal.status))return '';
    const config=goal.contribution?.mode==='auto'?goal.contribution:null,plan=Number(goal.monthlyPlan)||0,expected=config?Number(config.amount)||0:plan;
    const linked=(goal.links||[]).filter(link=>link.mode==='all'&&!link.missing).map(link=>`<b>${esc(link.name)}</b>`).join(', ');
    let head,text;
    if(config){head='Tự động hằng tháng: mỗi kỳ là một giao dịch chuyển khoản thật trong Firefly (xem ở tab Hóa đơn).';text=`Tự động: <b>${money(config.amount)}</b> mỗi tháng vào ngày <b>${config.day}</b>, từ <b>${esc(config.sourceName)}</b> sang <b>${esc(config.targetName)}</b>${config.next?` · kỳ tới ${formatDay(config.next)}`:' · đang tạm ngừng vì mục tiêu tạm dừng'}.`}
    else if(plan>0){head='Góp đều, bạn tự chuyển mỗi tháng.';text=`Góp đều <b>${money(plan)}</b> mỗi tháng${linked?` vào ${linked}`:''}. App không tự chuyển tiền: bạn tự chuyển hoặc Góp vốn, số dư tài khoản gắn tăng thì tiến độ tăng.${linked?'':' Gắn một tài khoản (phần Sửa) để app theo dõi được tiền vào.'}`}
    else if(goal.access==='shared'){head='Mục tiêu được chia sẻ với bạn.';text='Bạn góp bằng cách gắn tài khoản của bạn (nút Sửa / gắn tài khoản của bạn): số dư tài khoản đó tự cộng vào tiến độ và ghi là phần của bạn.'}
    else{head='Góp khi có phát sinh.';text='Không góp đều: khi có tiền thì chuyển vào tài khoản gắn hoặc ghi một khoản góp tay. Muốn góp đều thì đặt “Góp đều mỗi tháng” và cách góp (tự chuyển hay tự động) ở phần Sửa.'}
    const current=(state.goals?.today||isoDate()).slice(0,7),months=goal.inflows||[];
    const rows=months.map(row=>{
      const done=expected>0?row.amount>=expected-0.5:row.amount>0,isCurrent=row.month===current;
      const [icon,cls]=done?['circle-check','pos']:row.amount>0?['circle-alert','warn']:isCurrent?['clock','muted']:expected>0?['circle-x','neg']:['minus','muted'];
      const label=row.amount>0?`${money(row.amount)}${row.count>1?` (${row.count} lần)`:''}${row.lastDate?` · ${formatDay(row.lastDate)}`:''}${expected>0&&!done?` · còn thiếu ${money(expected-row.amount)}`:''}`:isCurrent?'chưa có khoản nào (tháng đang chạy)':'không có khoản nào';
      return `<li class="${cls}"><i data-lucide="${icon}"></i><b>${monthLabel(row.month)}</b><span>${label}</span></li>`}).join('');
    const history=months.length?`<div class="goal-inflows"><p>Tiền thực tế vào ${linked||'tài khoản gắn'} 3 tháng gần đây${expected>0?`, so với ${money(expected)}/tháng`:''}:</p><ul>${rows}</ul></div>`:'';
    const problems=(config?.problems||[]).map(item=>`<div class="goal-alert warn"><i data-lucide="triangle-alert"></i><span>${esc(item)}</span></div>`).join('');
    const buttons=canEdit?`<div class="goal-actions"><button type="button" class="icon-action-btn goal-text-btn" data-goal-action="contribution"><i data-lucide="repeat"></i> ${config?'Đổi hoặc tắt góp tự động':plan>0?'Đổi mức / cách góp đều':'Đặt góp đều mỗi tháng'}</button></div>`:'';
    return `<section class="health-section"><div class="health-section-head"><h2>Cách góp</h2><p>${head}</p></div><p class="goal-note">${text}</p>${history}${problems?`<div class="goal-alert-stack">${problems}</div>`:''}${buttons}</section>`;
  }
  function renderGoalDetail(){
    const goal=state.goalDetail,box=$('#goalDetail');if(!goal||!box)return;
    const view=goal.view,canEdit=goalEditable(goal),shared=goal.access==='shared',words=GOAL_WORDS[goal.kind],today=state.goals.today,status=goal.status;
    // Người được chia sẻ: sửa + tạm dừng/tiếp tục; góp bằng tài khoản của họ (không góp tay/tự động), không hoàn thành/lưu trữ/xóa/chia sẻ.
    const actions=shared?[
      isSavingKind(goal.kind)&&['active','paused'].includes(status)?'<button type="button" class="primary-action-btn" data-goal-action="entry" data-sign="1"><i data-lucide="plus"></i> Góp tiền</button>':'',
      '<button type="button" class="icon-action-btn goal-text-btn" data-goal-action="edit"><i data-lucide="link"></i> Sửa / gắn tài khoản của bạn</button>',
      status==='active'?'<button type="button" class="icon-action-btn goal-text-btn" data-goal-action="pause"><i data-lucide="pause"></i> Tạm dừng</button>':status==='paused'?'<button type="button" class="icon-action-btn goal-text-btn" data-goal-action="resume"><i data-lucide="play"></i> Tiếp tục</button>':''
    ].join(''):canEdit?[
      isSavingKind(goal.kind)&&['active','paused'].includes(status)?'<button type="button" class="primary-action-btn" data-goal-action="entry" data-sign="1"><i data-lucide="plus"></i> Góp tiền</button>':'',
      '<button type="button" class="icon-action-btn goal-text-btn" data-goal-action="edit"><i data-lucide="pencil"></i> Sửa</button>',
      ['active','paused'].includes(status)?'<button type="button" class="icon-action-btn goal-text-btn" data-goal-action="share"><i data-lucide="share-2"></i> Chia sẻ</button>':'',
      status==='active'?'<button type="button" class="icon-action-btn goal-text-btn" data-goal-action="pause"><i data-lucide="pause"></i> Tạm dừng</button>':status==='paused'?'<button type="button" class="icon-action-btn goal-text-btn" data-goal-action="resume"><i data-lucide="play"></i> Tiếp tục</button>':'',
      ['active','paused'].includes(status)?`<button type="button" class="icon-action-btn goal-text-btn" data-goal-action="done"><i data-lucide="circle-check"></i> Hoàn thành</button>`:'',
      status==='done'?'<button type="button" class="icon-action-btn goal-text-btn" data-goal-action="resume"><i data-lucide="rotate-ccw"></i> Mở lại</button>':'',
      // Loại đã ngừng (số tháng sống được → báo cáo): không khôi phục được.
      status==='archived'?(state.goals.meta.kinds[goal.kind]?.retired?'':'<button type="button" class="icon-action-btn goal-text-btn" data-goal-action="resume"><i data-lucide="archive-restore"></i> Khôi phục</button>'):status!=='archived'?'<button type="button" class="icon-action-btn goal-text-btn" data-goal-action="archive"><i data-lucide="archive"></i> Lưu trữ</button>':'',
      '<button type="button" class="icon-action-btn goal-text-btn danger" data-goal-action="delete"><i data-lucide="trash-2"></i> Xóa</button>'
    ].join(''):'';
    const lead=view.lead===null?'':view.lead>=0?`Nhanh hơn kế hoạch ${Math.abs(view.lead).toLocaleString('vi-VN',{maximumFractionDigits:1})} tháng`:`Chậm hơn kế hoạch ${Math.abs(view.lead).toLocaleString('vi-VN',{maximumFractionDigits:1})} tháng`;
    const projected=view.projected&&view.projected.date?`${goalMonthYear(view.projected.date)}`:'—';
    const projectedRate=view.projected?(view.projected.monthlyMoney!==null&&view.projected.monthlyMoney!==undefined?money(view.projected.monthlyMoney):goalMonthsText(view.projected.monthly)):'';
    const projectedNote=view.projected&&view.projected.date?(view.projected.basis==='plan'?`theo mức dự định góp ${projectedRate}/tháng`:view.projected.basis==='growth'?`nếu không góp thêm, tăng ${numberText(view.projected.rate,2)}%/năm như bạn đặt`:`theo đà ${projectedRate}/tháng gần đây`)+(goal.targetDate&&view.projected.lateDays!==undefined?(view.projected.onTime?' · kịp hạn':` · muộn hơn hạn ${view.projected.lateDays>=60?`${Math.round(view.projected.lateDays/GOAL_MONTH_DAYS)} tháng`:`${view.projected.lateDays} ngày`}`):''):goalRegular(goal)?'Đặt mức góp dự định hoặc góp đều vài tuần để có dự báo':Number(goal.annualRate)>0?`Chỉ chờ tăng ${numberText(goal.annualRate,2)}%/năm thì chưa đạt trong 50 năm`:'Đặt mức lãi / tăng giá kỳ vọng ở phần Sửa để có dự báo';
    const remainingValue=goal.kind==='debt'?view.debt-goal.target:view.remaining;
    // Mục tiêu KHÔNG góp đều còn hạn (góp khi phát sinh / chờ tài sản tăng giá): không có "cần góp mỗi tháng" hay đường kế hoạch để so vượt/chậm. Chỉ số của nó là
    // lãi / tăng giá kỳ vọng và "nếu không góp thêm" (chỉ hiện khi đã đặt mức tăng; chưa đặt thì nó trùng đúng "Đã có").
    const rate=Number(goal.annualRate)>0?Number(goal.annualRate):0,waiting=!goalRegular(goal)&&Boolean(goal.targetDate)&&['active','paused'].includes(goal.status)&&!view.achieved&&!goalCoveredByReturn(goal);
    const unitValue=value=>goal.kind==='runway'?goalMonthsText(value):money(Math.round(value));
    const rateMetric=goalMetric('Lãi / tăng giá kỳ vọng',rate?`${numberText(rate,2)}%/năm`:'Chưa đặt',rate?'Dùng cho “nếu không góp thêm” và dự kiến đạt · đổi ở phần Sửa':'Mục tiêu không góp đều nên không so vượt/chậm với kế hoạch góp. Đặt mức này ở phần Sửa để biết tài sản tự tăng có đủ khi tới hạn không',rate?'':'warn');
    let metrics=[
      goalMetric(words.current,goalVal(goal,view.current),goal.kind==='debt'?`trên ${money(view.goalAmount)} cần trả (dư nợ lúc bắt đầu ${money(goal.startValue)})`:goal.kind==='runway'?`trên ${goalMonthsText(goal.target)} · ${Math.round(view.percent)}% · nhóm: ${esc(goalTierLabel(goal))}`:`trên ${money(goalTargetNow(goal))}${view.inflation?' theo giá hôm nay':''} · ${Math.round(view.percent)}%${view.inflation?` · khi tới hạn cần ${money(view.goalAmount)} (đã tính lạm phát)`:''}`),
      goalMetric(`${words.remaining}${view.inflation?' (giá hôm nay)':''}`,goalVal(goal,Math.max(remainingValue,0)),goal.kind==='runway'&&view.livingCost>0?`≈ ${money(Math.max(remainingValue,0)*view.livingCost)} theo chi phí sinh hoạt ${money(view.livingCost)}/tháng${goalLivingSpan(goal)?` (${goalLivingSpan(goal)})`:''}`:goal.kind==='debt'?`dư nợ hiện tại ${money(view.debt)}${goal.target>0?`, mục tiêu còn ${money(goal.target)}`:''}`:view.achieved?'Đã đủ':waiting&&view.requiredMonthly>0?`muốn góp đều để kịp hạn: khoảng ${money(view.requiredMonthly)}/tháng`:''),
      waiting?(rate&&view.idle?goalMetric('Nếu không góp thêm',unitValue(view.idle.atDeadline),`đến hạn ${formatDay(goal.targetDate)}, tăng ${numberText(rate,2)}%/năm như bạn đặt → ${view.idle.shortfall>0.5?`còn thiếu ${unitValue(view.idle.shortfall)}`:'đủ mục tiêu'}`,view.idle.shortfall>0.5?'neg':'pos'):rateMetric):
      goalMetric(goalRegular(goal)&&!goalCoveredByReturn(goal)?'Cần tối thiểu mỗi tháng':'Cần góp mỗi tháng',view.requiredMonthly!==null?money(view.requiredMonthly):'—',goalCoveredByReturn(goal)?`Không cần góp thêm: ${money(view.current)} đang có, sinh lời ${numberText(goal.annualRate,2)}%/năm như bạn đặt, tự đủ ${money(view.goalAmount)} khi tới hạn ${formatDay(goal.targetDate)}. Kết quả phụ thuộc vào mức lãi này: nếu không sinh lời thì cần khoảng ${money(goalRoundUp(goalRequiredMonthly(view.current,view.goalAmount,view.monthsLeft,0)))}/tháng.`:view.requiredMonthly!==null?`để kịp hạn ${formatDay(goal.targetDate)}${goal.annualRate&&goal.kind!=='debt'?` (đã tính lãi ${goal.annualRate}%/năm)`:''}${view.inflation?' và lạm phát':''}${goalRegular(goal)?(()=>{const paying=goal.contribution?.mode==='auto'?Number(goal.contribution.amount):Number(goal.monthlyPlan)||0;return ` · bạn góp đều ${money(paying)}/tháng${paying>=view.requiredMonthly?` (dư ${money(paying-view.requiredMonthly)})`:` (thiếu ${money(view.requiredMonthly-paying)})`}`})():''}${goal.kind==='runway'&&view.requiredUnits?` · thêm ${goalMonthsText(view.requiredUnits)} sống mỗi tháng`:''}`:goal.targetDate?(view.daysLeft<0?'Đã quá hạn':'Đã đủ hoặc hôm nay là hạn'):'Chưa đặt hạn'),
      goalMetric('Dự kiến đạt',projected,projectedNote,view.projected&&view.projected.date&&goal.targetDate?(view.projected.onTime?'pos':'neg'):'')
    ];
    let extra=[
      goalMetric('Đà hiện tại',view.pace===null?'—':`${view.pace<0?'−':''}${goal.kind==='runway'?goalMonthsText(Math.abs(view.pace)):money(Math.abs(view.pace))}/tháng`,view.pace===null?'Cần ít nhất 14 ngày dữ liệu':`${goalRegular(goal)?'':'gồm cả tăng giá và khoản góp · '}trung bình tối đa 90 ngày gần nhất${goal.kind==='runway'&&view.paceMoney!==null?` · ≈ ${money(Math.abs(view.paceMoney))}/tháng`:''}`,view.pace!==null&&view.pace<0?'neg':''),
      waiting?(rate?rateMetric:''):!goalRegular(goal)?rateMetric:
      goalMetric('Tiến độ so với kế hoạch',view.gap===null?'—':`${view.gap>=0?'+':'−'}${goalVal(goal,Math.abs(view.gap))}`,lead||'Cần đặt hạn để có đường kế hoạch',view.gap===null?'':view.gap>=0?'pos':'neg'),
      // Mốc 25/50/75/100% của số tiền mục tiêu: ghi rõ mốc là bao nhiêu tiền, đang ở bao nhiêu % và còn bao nhiêu nữa thì chạm mốc.
      goalMetric('Mốc tiếp theo',view.milestones.next?goalVal(goal,goalTargetNow(goal)*view.milestones.next/100):'Đã xong',view.milestones.next?`= ${view.milestones.next}% mục tiêu${view.inflation?' theo giá hôm nay':''} · đang ở ${Math.min(Math.round(view.percentRaw),view.milestones.next-1)}%, còn ${goalVal(goal,Math.max(goalTargetNow(goal)*view.milestones.next/100-view.current,0))} nữa thì chạm mốc`:'Đã đạt đủ 100%'),
      goalMetric('Bắt đầu',formatDay(goal.startDate),goal.targetDate?`hạn ${formatDay(goal.targetDate)}`:'không đặt hạn')
    ].filter(Boolean);
    // Mục tiêu có bảng bóc tách: chi nhiều lần trong nhiều năm, đo bằng quỹ có đủ cho mọi khoản chi không (không có đường kế hoạch thẳng, ngày dự kiến đạt).
    if(view.breakdown&&goal.breakdown){metrics=BD.metrics(goal);extra=[extra[0],...BD.extraMetrics(goal),extra.at(-1)]}
    const gapNote=view.planGap!==null&&view.planGap>0&&goal.monthlyPlan?`<div class="goal-alert warn"><i data-lucide="triangle-alert"></i><span>Mức dự định góp ${money(goal.monthlyPlan)}/tháng thấp hơn mức cần ${money(view.requiredMonthly)}/tháng để kịp hạn. Tăng mức góp, kéo dài hạn hoặc giảm số tiền mục tiêu.</span></div>`:'';
    const inflationNote=view.inflation?`<div class="goal-alert info"><i data-lucide="trending-up"></i><span>Số tiền mục tiêu <b>${money(view.inflation.baseAmount)}</b> tính theo giá ngày ${formatDay(view.inflation.priceDate)}. Với lạm phát theo các mốc ở Cài đặt (bình quân <b>${numberText(view.inflation.rate,2)}%/năm</b>), đến hạn ${formatDay(goal.targetDate)} cần khoảng <b>${money(view.goalAmount)}</b> (thêm ${money(view.inflation.extra)}). Mọi con số tiến độ ở đây đã tính theo số tiền đó.</span></div>`:'';
    const whatIfInitial=goal.monthlyPlan||view.requiredMonthly||(view.paceMoney>0?Math.round(view.paceMoney):'');
    const whatIf=['active','paused'].includes(status)&&!view.achieved?`<section class="health-section goal-whatif"><div class="health-section-head"><h2>Thử mức góp</h2><p>Đang tính theo ${goal.monthlyPlan?'mức góp đang đặt':view.requiredMonthly?'mức cần góp':'tốc độ góp gần đây'}. Chỉ để xem, không lưu.</p></div><p class="goal-whatif-out" id="goalWhatIfOut">${goalWhatIf(goal,Number(whatIfInitial)||0)}</p><button type="button" class="health-link-btn goal-whatif-open" data-goal-whatif-open><i data-lucide="sliders-horizontal"></i> Thử mức khác</button><div class="goal-whatif-row" hidden><label for="goalWhatIf">Nếu góp mỗi tháng</label><input type="number" class="form-input" id="goalWhatIf" min="0" step="100000" inputmode="numeric" value="${whatIfInitial}"><span>đ</span><button type="button" class="health-link-btn" data-goal-whatif-reset data-value="${whatIfInitial}"><i data-lucide="rotate-ccw"></i> Về mức đang tính</button></div></section>`:'';
    box.innerHTML=`<div class="goal-detail-head"><button type="button" class="health-link-btn goal-back" data-goal-action="back"><i data-lucide="arrow-left"></i> Tất cả mục tiêu</button></div>`
      +`<div class="goal-detail-title">${goalIconHtml(goal)}<div><h2>${esc(goal.name)}</h2><small>${goalRegularTag(goal)}${goalSharedTag(goal)}${goalOwnerTag(goal)}${esc(state.goals.meta.kinds[goal.kind]?.label||'')} · ${goalChip(goal)}</small></div></div>`
      +(actions?`<div class="goal-actions">${actions}</div>`:'')
      +(shared?`<div class="goal-alert info"><i data-lucide="users"></i><span>Mục tiêu <b>${esc(goal.owner?.label||'')}</b> chia sẻ với bạn. Bạn sửa được thông tin và góp bằng cách <b>gắn tài khoản của bạn</b> (nút Sửa › Tài khoản gắn với mục tiêu): số dư tài khoản đó tự cộng vào tiến độ, ghi rõ phần của bạn. Chỉ người tạo mới xóa, hoàn thành hoặc đổi danh sách chia sẻ.</span></div>`
      :goal.owner?`<div class="goal-alert info"><i data-lucide="users"></i><span>Mục tiêu của ${goal.owner.group?'nhóm':'hồ sơ'} <b>${esc(goal.owner.label)}</b>, chỉ xem ở đây. Muốn sửa hoặc ghi khoản góp, chuyển sang ${goal.owner.group?'nhóm':'hồ sơ'} đó. <button type="button" class="health-link-btn" data-goal-action="open-owner" data-owner="${esc(goal.owner.id)}" data-id="${goal.id}">Mở ${goal.owner.group?'nhóm':'hồ sơ'} ${esc(goal.owner.label)}</button></span></div>`:'')
      +`<div class="goal-detail-bar">${goalBarHtml(goal)}<div class="goal-amounts">${goalAmountsLine(goal)}</div>${goalSplitLine(goal)}<div class="goal-milestones">${state.goals.meta.milestones.map(point=>`<span class="${view.milestones.reached.includes(point)?'on':''}"><i data-lucide="${view.milestones.reached.includes(point)?'circle-check':'circle'}"></i>${point}%</span>`).join('')}</div></div>`
      +gapNote+inflationNote+`<div class="report-metric-grid">${metrics.join('')}</div><div class="report-metric-grid">${extra.join('')}</div>`+BD.sectionHtml(goal,canEdit&&!shared)
      +`<section class="health-section"><div class="health-section-head"><h2>Tiến độ theo thời gian</h2><p>${view.ideal?'Đường nét đứt là kế hoạch từ lúc bắt đầu đến hạn.':!goalRegular(goal)&&goal.targetDate?(view.growth?`Mục tiêu không góp đều nên không có đường kế hoạch góp. Đường nét đứt là giá trị nếu chỉ chờ tăng ${numberText(goal.annualRate,2)}%/năm, không góp thêm.`:'Mục tiêu không góp đều nên không có đường kế hoạch góp; đường xanh là mức mục tiêu.'):'Chưa đặt hạn nên chưa có đường kế hoạch.'}</p></div><div class="goal-chart"><canvas id="goalChart" aria-label="Biểu đồ tiến độ mục tiêu" role="img"></canvas></div></section>`
      +goalContributionHtml(goal,canEdit&&!shared)+whatIf+goalContributionsHtml(goal)+goalSavingsHtml(goal)+goalLinksTable(goal)+goalEntriesTable(goal,canEdit)
      +(goal.note?`<section class="health-section"><div class="health-section-head"><h2>Ghi chú</h2></div><p class="goal-note">${esc(goal.note)}</p></section>`:'');
    lucide.createIcons();drawGoalChart(goal);BD.afterRender(goal);
    // Mở từ cảnh báo "tài khoản gắn không còn" (danh sách hoặc ô Cần xem lại): cuộn tới dòng đó.
    if(state.goalFocusMissing){state.goalFocusMissing=false;const row=box.querySelector('.goal-missing');if(row)setTimeout(()=>{row.scrollIntoView({block:'center'});row.classList.add('goal-flash')},60)}
  }
  function drawGoalChart(goal){
    const canvas=$('#goalChart');if(state.goalChart){state.goalChart.destroy();state.goalChart=null}
    if(!canvas||!window.Chart)return;
    const view=goal.view,origin=goal.startDate<(view.series[0]?.day||goal.startDate)?goal.startDate:(view.series[0]?.day||goal.startDate),offset=day=>goalDiff(origin,day);
    const color=GOAL_COLORS[goal.color]||GOAL_COLORS.blue,end=Math.max(offset(state.goals.today),goal.targetDate?offset(goal.targetDate):0,1);
    const manualOnly=isSavingKind(goal.kind)&&!goal.links.length;
    const runway=goal.kind==='runway',datasets=[{label:goal.kind==='debt'?'Đã trả':goal.kind==='networth'?'Tài sản ròng':runway?'Số tháng sống được':'Đã có',data:view.series.map(point=>({x:offset(point.day),y:point.value})),borderColor:color,backgroundColor:`${color}22`,fill:true,tension:0,stepped:manualOnly?'before':false,pointRadius:view.series.length>40?0:3,borderWidth:2.5}];
    if(view.growth)datasets.push({label:`Nếu chỉ chờ tăng giá ${numberText(goal.annualRate,2)}%/năm`,data:view.growth.map(point=>({x:offset(point.day),y:point.value})),borderColor:'#94a3b8',borderDash:[6,5],pointRadius:0,borderWidth:2,fill:false,tension:.2});
    if(view.ideal)datasets.push({label:'Kế hoạch',data:view.ideal.map(point=>({x:offset(point.day),y:point.value})),borderColor:'#94a3b8',borderDash:[6,5],pointRadius:0,borderWidth:2,fill:false});
    // Trục thời gian là tiền danh nghĩa từng ngày: mục tiêu có lạm phát là đường đi lên từ giá ngày mốc tới số tiền lúc tới hạn, không phải một đường ngang ở số tiền lúc tới hạn.
    const steps=state.goals?.meta?.inflation?.steps||[],priceFrom=view.inflation?.priceDate;
    const targetLine=view.inflation&&goal.targetDate&&priceFrom?Array.from({length:13},(_,index)=>{const day=goalAddDays(priceFrom,Math.round(goalDiff(priceFrom,goal.targetDate)*index/12));return {x:offset(day),y:view.inflation.baseAmount*GOALS.inflationFactor(steps,priceFrom,day)}}):[{x:0,y:view.goalAmount},{x:end,y:view.goalAmount}];
    datasets.push({label:view.inflation?'Mục tiêu (theo lạm phát)':'Mục tiêu',data:targetLine,borderColor:'#16a34a',borderDash:[2,4],pointRadius:0,borderWidth:1.5,fill:false});
    state.goalChart=new Chart(canvas,{type:'line',data:{datasets},options:{responsive:true,maintainAspectRatio:false,animation:false,interaction:{mode:'nearest',intersect:false,axis:'x'},
      scales:{x:{type:'linear',min:0,max:end,ticks:{maxTicksLimit:7,maxRotation:0,callback:value=>{const day=goalAddDays(origin,Math.round(value));return `${day.slice(8)}/${day.slice(5,7)}/${day.slice(2,4)}`}},grid:{display:false}},y:{beginAtZero:true,title:{display:runway,text:'tháng'},ticks:{callback:value=>runway?`${+Number(value).toFixed(1)}`:goalShort(value)}}},
      plugins:{legend:{position:'bottom',labels:{boxWidth:14,usePointStyle:false}},tooltip:{callbacks:{title:items=>formatDay(goalAddDays(origin,Math.round(items[0].parsed.x))),label:item=>`${item.dataset.label}: ${goalVal(goal,item.parsed.y)}`}}}}});
  }

  // ----- Thêm / sửa mục tiêu -----
  const goalKinds=()=>state.goalOptions?.meta?.kinds||{};
  const goalsGroupView=()=>Boolean(state.profiles.find(item=>item.id===state.currentProfileId)?.group);
  function goalReadForm(){
    const modal=state.goalModal,kind=modal.kind;
    const links=$$('#goalLinks .goal-link-row').filter(row=>$('input[type=checkbox]',row).checked).map(row=>({profileId:row.dataset.profile,accountId:row.dataset.account,mode:kind==='debt'?'all':$('select',row).value,amount:Number($('input[type=number]',row).value)||0}));
    return {kind,name:$('#goalName').value,target:$('#goalTarget').value===''?'':Number($('#goalTarget').value),targetDate:$('#goalTargetDate').value||null,monthlyPlan:$('#goalPlan').value===''?null:Number($('#goalPlan').value),annualRate:$('#goalRate').value===''?null:Number($('#goalRate').value),inflation:kind==='save'&&$('#goalInflation').checked&&!BD.formLocked(),tier:kind==='runway'?$('#goalTier').value:undefined,priority:Number($('#goalPriority').value),icon:modal.icon,color:modal.color,note:$('#goalNote').value,links};
  }
  // Số đang có ước tính trong hộp thoại để gợi ý "cần góp mỗi tháng": số đã có + phần các tài khoản gắn kèm sẽ đóng góp.
  function goalFormCurrent(){
    const modal=state.goalModal,kind=modal.kind;
    if(kind==='networth')return state.goalCapacity?.netWorth??null;
    if(kind==='runway'){const months=state.goalCapacity?.runway?.[$('#goalTier').value];return Number.isFinite(months)?months:null}
    if(kind==='debt')return null;
    let total=modal.id?(modal.manualTotal||0):(Number($('#goalInitial').value)||0);
    for(const row of $$('#goalLinks .goal-link-row')){
      if(!$('input[type=checkbox]',row).checked)continue;
      const held=Number(row.dataset.held)||0,mode=$('select',row).value;total+=mode==='all'?held:Math.min(Number($('input[type=number]',row).value)||0,held);
    }
    return total;
  }
  // Số tiền mục tiêu theo giá lúc đạt, cùng quy tắc máy chủ: mốc giá là hôm nay, trừ khi đang sửa mục tiêu mà không đổi số tiền và mức lạm phát.
  // Các mốc lạm phát chung (Cài đặt › Lạm phát), máy chủ gửi kèm danh sách mục tiêu / trang chọn tài khoản.
  const goalInflationSteps=()=>state.goalOptions?.meta?.inflation?.steps||state.goals?.meta?.inflation?.steps||[];
  const inflationStepsText=steps=>steps.map((step,index)=>`${numberText(step.rate,2)}%/năm ${index===0?(steps.length>1?`tới hết ${steps[1].from-1}`:''):`từ ${step.from}`}`.trim()).join(', ');
  function goalFormNominal(target,date,inflation){
    const modal=state.goalModal,today=state.goals?.today||isoDate();
    if(modal.kind!=='save'||!inflation||!date||goalDiff(today,date)<=0)return target;
    const same=modal.id&&modal.priceDate&&Number(modal.target)===target&&Boolean(modal.inflation)===Boolean(inflation),from=same?modal.priceDate:today;
    return GOALS.inflatedTarget({kind:modal.kind,target,inflation:1,priceDate:from,startDate:from,targetDate:date},goalInflationSteps());
  }
  function goalFormHints(){
    const modal=state.goalModal;if(!modal)return;
    const target=Number($('#goalTarget').value)||0,date=$('#goalTargetDate').value,plan=Number($('#goalPlan').value)||0,rate=Number($('#goalRate').value)||0,today=state.goals?.today||isoDate();
    $('#goalTargetHint').textContent=goalSpoken(target)?`= ${goalSpoken(target)}`:'';
    const hint=$('#goalPlanHint'),current=goalFormCurrent();
    if(modal.kind==='runway'){
      const living=state.goalCapacity?.livingCost,tierLabel=state.goalOptions?.meta?.tiers?.[$('#goalTier').value]||'';
      $('#goalTargetHint').textContent=target>0&&living>0?`= ${money(target*living)} theo chi phí sinh hoạt trung bình ${money(living)}/tháng`:'';
      if(current===null||!(living>0)){hint.textContent=state.goalCapacity?'Chưa tính được số tháng sống được vì chưa có chi phí sinh hoạt trong các tháng gần đây.':'Đang lấy số tháng sống được hiện tại từ trang Sức khỏe…';return}
      let text=`Hiện có ${goalMonthsText(current)} (${tierLabel}).`;
      if(target>0&&current>=target)text+=' Đã đạt mục tiêu.';
      else if(target>0){
        text+=` Còn thiếu ${goalMonthsText(target-current)} ≈ ${money((target-current)*living)}.`;
        if(date&&goalDiff(today,date)>0){
          const left=goalDiff(today,date)/GOAL_MONTH_DAYS,need=goalRoundUp(goalRequiredMonthly(current,target,left,0,true)*living);text+=` Cần dành khoảng ${money(need)}/tháng để kịp hạn.`;
          if(plan>0){const reach=goalMonthsToReach(current,target,plan/living,0,true),onTime=reach<=Math.max(1,Math.ceil(left-1e-9));text+=Number.isFinite(reach)?` Với ${money(plan)}/tháng: ${onTime?'kịp hạn':`đạt ${goalMonthYear(goalAddDays(today,Math.round(reach*GOAL_MONTH_DAYS)))}, muộn hơn hạn`}.`:' Với mức này chưa đạt được.'}
        }
      }
      hint.textContent=text;return;
    }
    if(modal.kind==='debt'){
      const debt=modal.debtNow;
      if(debt!==null&&date&&goalDiff(today,date)>0){const months=goalDiff(today,date)/GOAL_MONTH_DAYS,need=goalRoundUp(Math.max(debt-target,0)/Math.max(1,Math.ceil(months-1e-9)));hint.textContent=`Dư nợ đang chọn ${money(debt)}: cần trả khoảng ${money(need)}/tháng để kịp hạn.`}
      else hint.textContent=debt!==null?`Dư nợ đang chọn: ${money(debt)}.`:'';
      return;
    }
    const bdLocked=BD.formLocked(),inflation=modal.kind==='save'&&$('#goalInflation').checked&&!bdLocked,nominal=goalFormNominal(target,date,inflation),steps=goalInflationSteps();
    const average=inflation&&date?GOALS.averageInflation(steps,modal.id&&modal.priceDate&&Number(modal.target)===target&&modal.inflation?modal.priceDate:today,date):null;
    $('#goalInflationHint').innerHTML=bdLocked?'Đã tính trong bảng bóc tách: mỗi khoản chi tăng giá theo mức trong Cài đặt › Lạm phát tới năm chi.'
      :!steps.length?'Chưa đặt mốc lạm phát. Đặt ở <a href="#settings-inflation" data-open-settings="inflation" class="card-link">Cài đặt › Lạm phát</a> rồi bật cho mục tiêu này.'
      :inflation?(date?(nominal>target?`${money(target)} theo giá hôm nay ≈ <b>${money(nominal)}</b> khi tới hạn ${formatDay(date)} (bình quân ${numberText(average,2)}%/năm).`:''):'Đặt hạn hoàn thành để tính lạm phát.')
      :`Mốc hiện tại: ${esc(inflationStepsText(steps))}.`;
    if(BD.formHint({date,plan,rate,hint}))return;
    if(current===null){hint.textContent='';return}
    if(nominal>0&&current>=nominal){hint.textContent='Số đang có đã đạt mục tiêu.';return}
    if(!(nominal>0)||!date||goalDiff(today,date)<=0){hint.textContent=nominal>0&&current>0?`Đang có ${money(current)} (${Math.round(current/nominal*100)}% mục tiêu).`:'';return}
    const months=goalDiff(today,date)/GOAL_MONTH_DAYS,need=goalRoundUp(goalRequiredMonthly(current,nominal,months,rate,!isSavingKind(modal.kind)));
    let text=`Cần góp khoảng ${money(need)}/tháng để kịp hạn (đang có ${money(current)}).${plan>0?'':' Để trống nếu góp khi có phát sinh: mục tiêu không nằm trong Kế hoạch tháng này.'}`;
    if(plan>0){const reach=goalMonthsToReach(current,nominal,plan,rate,!isSavingKind(modal.kind)),onTime=reach<=Math.max(1,Math.ceil(months-1e-9));text+=Number.isFinite(reach)?` Với ${money(plan)}/tháng: ${onTime?'kịp hạn':`đạt ${goalMonthYear(goalAddDays(today,Math.round(reach*GOAL_MONTH_DAYS)))}, muộn hơn hạn`}.`:' Với mức này chưa đạt được.'}
    hint.textContent=text;
  }
  function goalSyncKind(){
    const modal=state.goalModal,kind=modal.kind,debt=kind==='debt',net=kind==='networth',runway=kind==='runway',create=!modal.id;
    $('#goalKindHint').textContent=goalKinds()[kind]?.hint||'';
    $('#goalTargetLabel').textContent=debt?'Dư nợ cần đạt (đ)':net?'Tài sản ròng cần đạt (đ)':runway?'Số tháng sống được cần đạt (tháng)':kind==='lend'?'Số tiền định cho vay (đ)':'Số tiền mục tiêu (đ)';
    $('#goalTarget').placeholder=debt?'0 = trả hết':runway?'6':'0';$('#goalTarget').step=runway?'0.5':'1';$('#goalStartValue').step=runway?'0.1':'1';
    $('#goalTierBox').hidden=!runway;
    $('#goalInitialBox').hidden=!(isSavingKind(kind)&&create);
    $('#goalRateBox').hidden=debt||runway;$('#goalInflationBox').hidden=kind!=='save';
    $('#goalLinksBox').hidden=net||runway;
    $('#goalLinksLabel').textContent=debt?'Khoản nợ cần theo dõi':'Tài khoản gắn với mục tiêu (tùy chọn)';
    $('#goalLinksHint').textContent=debt?'Chọn các khoản nợ trong Firefly. Tiến độ là phần dư nợ đã giảm kể từ hôm nay.':'Gắn tài khoản để số dư tự tính vào mục tiêu; nếu không, ghi tay từng khoản góp. Một tài khoản có thể chia cho nhiều mục tiêu.';
    $('#goalStartValueLabel').textContent=debt?'Dư nợ lúc bắt đầu (đ)':net?'Tài sản ròng lúc bắt đầu (đ)':runway?'Số tháng sống được lúc bắt đầu (tháng)':'Số có lúc bắt đầu (đ)';
    renderGoalLinks();goalLinkSelectedText();goalFormHints();goalWaySync();
  }
  // Tài khoản gắn được xếp theo loại (tiền mặt/ngân hàng, tiết kiệm, chứng khoán, vàng, bất động sản...) để không bị lẫn: có thanh lọc theo loại và tiêu đề từng nhóm.
  const GOAL_LINK_GROUPS=[['cash','Tiền mặt & ngân hàng'],['earmarked','Quỹ có mục đích riêng'],['savings','Sổ tiết kiệm'],['securities','Chứng khoán & quỹ'],['gold','Vàng'],['forex','Ngoại tệ'],['realEstate','Bất động sản'],['fixed','Tài sản khác']];
  const GOAL_LINK_NOTES={securities:'số dư theo sổ Firefly (đã ghi lãi/lỗ), không phải giá thị trường',gold:'tính theo giá thị trường nếu đã thiết lập số lượng, không thì theo sổ Firefly',forex:'tính theo tỷ giá thị trường nếu đã thiết lập số lượng, không thì theo sổ Firefly',realEstate:'số dư theo sổ Firefly (giá vốn), không phải giá thị trường',fixed:'số dư theo sổ Firefly (giá vốn), không phải giá thị trường'};
  function renderGoalLinks(){
    const modal=state.goalModal,box=$('#goalLinks'),filter=$('#goalLinkFilter'),debt=modal.kind==='debt',options=(debt?state.goalOptions.liabilities:state.goalOptions.assets)||[];
    const chosen=new Map(modal.links.map(link=>[`${link.profileId}:${link.accountId}`,link]));
    const known=new Set(options.map(option=>option.key)),missing=modal.links.filter(link=>!known.has(`${link.profileId}:${link.accountId}`));
    const rowHtml=(option,link,gone,locked=false)=>{
      // Mục tiêu khác (ở bất kỳ hồ sơ/nhóm nào) đang dành tiền trên tài khoản: không chọn được "Toàn bộ số dư" (máy chủ cũng chặn), trừ link cả sổ đã có từ trước (dữ liệu cũ, sửa ở đây).
      const taken=!debt&&(option.allocated>0.5||option.allocatedAll),blockAll=taken&&link?.mode!=='all',free=option.allocatedAll?0:Math.max(Math.max(option.balance,0)-(option.allocated||0),0);
      const on=Boolean(link),mode=link?.mode||(blockAll?'amount':'all'),held=debt?Math.max(-option.balance,0):Math.max(option.balance,0),lock=locked?' disabled':'';
      return `<div class="goal-link-row ${on?'on':''}${locked?' locked':''}" data-profile="${esc(option.profileId)}" data-account="${esc(option.accountId)}" data-held="${held}"><label class="goal-link-main"><input type="checkbox" ${on?'checked':''}${lock}><span class="goal-link-name">${esc(option.name)}${option.maturityDate?` <small class="goal-muted">· đáo hạn ${formatDay(option.maturityDate)}</small>`:''}${option.market?' <small class="goal-muted">· giá thị trường</small>':''}${option.profileLabel?` <small class="goal-muted">· ${esc(option.profileLabel)}</small>`:''}${gone?' <span class="ins-chip danger">Không còn</span>':''}</span><span class="goal-link-balance">${debt?`nợ ${money(held)}`:money(option.balance)}</span></label>`
        +(debt?'':`<div class="goal-link-mode" ${on?'':'hidden'}><select class="form-select" aria-label="Cách tính"${lock}><option value="all" ${mode==='all'?'selected':''}${blockAll?' disabled':''}>Toàn bộ số dư${blockAll?' (đã dành cho mục tiêu khác)':''}</option><option value="amount" ${mode==='amount'?'selected':''}>Chia một phần</option></select><input type="number" class="form-input" min="0" step="1" inputmode="numeric" placeholder="Số tiền chia" value="${mode==='amount'&&link?.amount?link.amount:''}" ${mode==='amount'?'':'hidden'}${lock} aria-label="Số tiền chia từ tài khoản này">${taken?`<small class="goal-muted${link?.mode==='all'?' neg':''}">Đã dành ${esc(option.allocatedTo||`${money(option.allocated)} cho mục tiêu khác`)} · còn trống ${money(free)}${link?.mode==='all'?' · đang tính trùng, nên đổi sang “Chia một phần”':''}</small>`:''}</div>`)+`</div>`;
    };
    // Tài khoản đang gắn nhưng không còn trong danh sách chọn mới (đã đóng, hoặc khoản nợ đã trả hết): vẫn hiện để bỏ chọn được; chỉ tài khoản thật sự mất mới gắn nhãn "Không còn".
    // Tài khoản của người khác đã gắn (mục tiêu được chia sẻ: hồ sơ bạn không chọn được tài khoản): hiện để biết, khóa, máy chủ cũng giữ nguyên dù gửi gì lên.
    const optionProfiles=new Set(options.map(option=>option.profileId)),othersLink=link=>!link.missing&&!optionProfiles.has(link.profileId);
    const asOption=link=>({key:`${link.profileId}:${link.accountId}`,profileId:link.profileId,accountId:link.accountId,name:link.name||'(không còn tìm thấy)',balance:debt?-(link.held||0):(link.held||0),profileLabel:link.profileLabel||'',allocated:0,group:link.group});
    const others=missing.filter(othersLink).map(link=>rowHtml(asOption(link),link,false,true));
    const gone=missing.filter(link=>!othersLink(link)).map(link=>rowHtml(asOption(link),link,Boolean(link.missing)));
    if(debt){
      box.innerHTML=goalRelinkHtml()+([...options.map(option=>rowHtml(option,chosen.get(option.key),false)),...others,...gone].join('')||'<div class="api-empty">Chưa có khoản nợ nào trong Firefly.</div>');
      filter.hidden=true;filter.innerHTML='';
    }else{
      const labelOf=new Map(GOAL_LINK_GROUPS),order=[...GOAL_LINK_GROUPS.map(([key])=>key),...new Set(options.map(option=>option.group).filter(key=>!labelOf.has(key)))];
      const groups=order.map(key=>({key,label:labelOf.get(key)||'Khác',items:options.filter(option=>option.group===key)})).filter(group=>group.items.length);
      const body=groups.map(group=>`<div class="goal-link-group" data-goal-link-group="${group.key}"><div class="goal-link-group-head"><b>${esc(group.label)}</b><em>${group.items.length}</em>${GOAL_LINK_NOTES[group.key]?`<small>${GOAL_LINK_NOTES[group.key]}</small>`:''}</div>${group.items.map(option=>rowHtml(option,chosen.get(option.key),false)).join('')}</div>`);
      if(others.length)body.push(`<div class="goal-link-group" data-goal-link-group="others"><div class="goal-link-group-head"><b>Tài khoản người khác đã gắn</b><em>${others.length}</em><small>không đổi được ở đây</small></div>${others.join('')}</div>`);
      if(gone.length)body.push(`<div class="goal-link-group" data-goal-link-group="gone"><div class="goal-link-group-head"><b>Đang gắn (đã đóng hoặc không còn)</b><em>${gone.length}</em></div>${gone.join('')}</div>`);
      box.innerHTML=goalRelinkHtml()+(body.join('')||'<div class="api-empty">Chưa có tài khoản nào đang hoạt động.</div>');
      const active=groups.some(group=>group.key===modal.linkFilter)?modal.linkFilter:'all';modal.linkFilter=active;
      filter.hidden=groups.length<2;
      filter.innerHTML=groups.length<2?'':[['all','Tất cả',options.length],...groups.map(group=>[group.key,group.label,group.items.length])].map(([key,label,count])=>`<button type="button" class="chart-btn ${key===active?'active':''}" data-goal-link-filter="${key}">${esc(label)} <small>${count}</small></button>`).join('');
      goalApplyLinkFilter();
    }
    goalLinksDebt();
  }
  // Thay link tới tài khoản không còn (nút "Thay bằng…" ở trang chi tiết): gợi ý tài khoản CÙNG TÊN trong phạm vi mục tiêu (chọn được) và ở hồ sơ khác
  // (chỉ để biết, vd. sổ đã chuyển hồ sơ), kèm tình trạng phân bổ trên mọi mục tiêu.
  function goalRelinkHtml(){
    const modal=state.goalModal,relink=modal?.relink;if(!relink)return '';
    const same=name=>relink.name&&GOALS.plainLabel(name)===GOALS.plainLabel(relink.name),debt=modal.kind==='debt';
    const status=option=>{const free=option.allocatedAll?0:Math.max(Math.max(option.balance,0)-(option.allocated||0),0);return option.allocated>0.5||option.allocatedAll?`đã dành ${esc(option.allocatedTo)} · ${free>0.5?`chỉ gắn được “Chia một phần” (còn trống ${money(free)})`:'không còn phần trống, không gắn được'}`:'chưa dành cho mục tiêu nào'};
    const here=((debt?state.goalOptions.liabilities:state.goalOptions.assets)||[]).filter(option=>same(option.name)&&option.key!==relink.key);
    const away=debt?[]:state.goalOptions.elsewhere||[],scope=state.profiles.find(item=>item.id===state.currentProfileId)?.name||'phạm vi này';
    const free=option=>option.allocatedAll?0:Math.max(Math.max(option.balance,0)-(option.allocated||0),0);
    const rows=[...here.map(option=>`<li><span><b>${esc(option.name)}</b>${option.profileLabel?` · ${esc(option.profileLabel)}`:''} · ${money(option.balance)}<small>${status(option)}</small></span>${free(option)>0.5||!(option.allocated>0.5||option.allocatedAll)?`<button type="button" class="health-link-btn" data-goal-relink-pick="${esc(option.key)}"><i data-lucide="check"></i> Chọn thay</button>`:''}</li>`),
      ...away.map(option=>`<li><span><b>${esc(option.name)}</b> · nay ở hồ sơ <b>${esc(option.profileLabel)}</b> · ${money(option.balance)}${option.active?'':' · đã đóng'}<small>${status(option)}. Mục tiêu này thuộc ${esc(scope)} nên chỉ gắn được tài khoản trong ${esc(scope)}.</small></span></li>`)];
    return `<div class="goal-relink"><b><i data-lucide="replace"></i> Thay cho ${relink.name?`“${esc(relink.name)}”`:'tài khoản không còn'}</b>`
      +(rows.length?`<ul>${rows.join('')}</ul>`:`<p>${relink.name?`Không thấy tài khoản nào cùng tên “${esc(relink.name)}”. `:'Không còn biết tên tài khoản cũ. '}Chọn tài khoản thay ở danh sách dưới, rồi bỏ chọn dòng “Không còn”.</p>`)
      +`<small>Bấm Lưu để áp dụng. Tài khoản đã được mục tiêu khác dành tiền chỉ chọn được “Chia một phần”, trong phần còn trống.</small></div>`;
  }
  function goalRelinkPick(key){
    const modal=state.goalModal;if(!modal?.relink)return;
    const rowOf=value=>$$('#goalLinks .goal-link-row').find(row=>`${row.dataset.profile}:${row.dataset.account}`===value);
    const target=rowOf(key),old=rowOf(modal.relink.key);if(!target)return;
    const set=(row,checked)=>{const box=$('input[type=checkbox]',row);box.checked=checked;row.classList.toggle('on',checked);$('.goal-link-mode',row)?.toggleAttribute('hidden',!checked)};
    set(target,true);if(old)set(old,false);
    const select=$('select',target);if(select&&select.value==='amount'){const input=$('input[type=number]',target);input.hidden=false;input.focus()}
    modal.linkFilter='all';goalApplyLinkFilter();target.scrollIntoView({block:'center'});
    goalLinksDebt();goalLinkSelectedText();goalFormHints();goalWaySync();
    toast('Đã chọn tài khoản thay. Kiểm tra cách tính rồi bấm Lưu.');
  }
  function goalApplyLinkFilter(){
    const modal=state.goalModal;if(!modal)return;
    const active=modal.linkFilter||'all';
    $$('#goalLinks .goal-link-group').forEach(group=>{group.hidden=active!=='all'&&group.dataset.goalLinkGroup!==active});
    $$('#goalLinkFilter [data-goal-link-filter]').forEach(button=>button.classList.toggle('active',button.dataset.goalLinkFilter===active));
  }
  function goalLinkSelectedText(){
    const count=$$('#goalLinks .goal-link-row').filter(row=>$('input[type=checkbox]',row).checked).length,debt=state.goalModal?.kind==='debt';
    if(state.goalModal?.shared){$('#goalLinksHint').textContent=`Mục tiêu được chia sẻ: gắn tài khoản của bạn để góp, số dư tự cộng vào tiến độ và ghi là phần của bạn. Tài khoản người khác đã gắn giữ nguyên.${count?` Đang gắn ${count}.`:''}`;return}
    $('#goalLinksHint').textContent=`${debt?'Chọn các khoản nợ trong Firefly. Tiến độ là phần dư nợ đã giảm kể từ hôm nay.':'Gắn tài khoản để số dư tự tính vào mục tiêu; nếu không, ghi tay từng khoản góp. Một tài khoản có thể chia cho nhiều mục tiêu. Chỉ hiện tài khoản đang hoạt động (tài khoản đã đóng không hiện).'}${count?` Đã chọn ${count}.`:''}`;
  }
  function goalLinksDebt(){
    const modal=state.goalModal;if(modal.kind!=='debt')return;
    let total=0,any=false;
    for(const row of $$('#goalLinks .goal-link-row'))if($('input[type=checkbox]',row).checked){any=true;total+=Number(row.dataset.held)||0}
    modal.debtNow=any?total:null;
  }
  async function openGoalModal(goalId=null,focus='',relink=null){
    try{
      const query=[goalId?`exclude=${goalId}`:'',relink?.name?`lost=${encodeURIComponent(relink.name)}`:''].filter(Boolean).join('&');
      const [options,detail]=await Promise.all([api(`/goals/options${query?`?${query}`:''}`),goalId?api(`/goals/${goalId}`):null]);
      state.goalOptions=options.data;
      const goal=detail?.data||null,today=state.goals?.today||isoDate();
      const manual=goal?(goal.entries||[]).reduce((total,entry)=>total+entry.amount,0):0;
      state.goalModal={relink:focus==='relink'?relink:null,id:goalId,kind:goal?.kind||'save',icon:goal?.icon||'target',color:goal?.color||'blue',links:goal?.links?.map(link=>({profileId:link.profileId,accountId:link.accountId,mode:link.mode,amount:link.amount,name:link.name,profileLabel:link.profileLabel||'',held:link.held,missing:Boolean(link.missing),group:link.group}))||[],shared:goal?.access==='shared',manualTotal:manual,debtNow:null,startDate:goal?.startDate||today,priceDate:goal?.priceDate||null,target:goal?.target,inflation:Boolean(goal?.inflation)};
      $('#goalModalTitle').textContent=goal?(goal.access==='shared'?'Sửa mục tiêu được chia sẻ':'Sửa mục tiêu'):goalsGroupView()?'Thêm mục tiêu chung của nhóm':'Thêm mục tiêu';
      $('#goalKind').innerHTML=Object.entries(goalKinds()).filter(([,item])=>goal||!item.retired).map(([key,item])=>`<option value="${key}">${esc(item.label)}</option>`).join('');
      $('#goalKind').value=state.goalModal.kind;$('#goalKind').disabled=Boolean(goal);
      $('#goalPresetRow').hidden=Boolean(goal);
      $('#goalPresets').innerHTML=state.goalOptions.meta.presets.map(preset=>`<button type="button" class="goal-preset" data-goal-preset="${preset.key}"><span class="goal-icon sm" style="--goal-color:${GOAL_COLORS[preset.color]}"><i data-lucide="${preset.icon}"></i></span>${esc(preset.name)}</button>`).join('');
      $('#goalColors').innerHTML=state.goalOptions.meta.colors.map(name=>`<button type="button" class="goal-swatch" data-goal-color="${name}" style="--goal-color:${GOAL_COLORS[name]}" aria-label="Màu ${name}"></button>`).join('');
      $('#goalIcons').innerHTML=state.goalOptions.meta.icons.map(name=>`<button type="button" class="goal-icon-pick" data-goal-icon="${name}" aria-label="Biểu tượng ${name}"><i data-lucide="${name}"></i></button>`).join('');
      $('#goalQuickDates').innerHTML=[[6,'6 tháng'],[12,'1 năm'],[24,'2 năm'],[36,'3 năm'],[60,'5 năm'],[120,'10 năm']].map(([months,label])=>`<button type="button" class="chart-btn" data-goal-months="${months}">+${label}</button>`).join('');
      $('#goalName').value=goal?.name||'';$('#goalTarget').value=goal?goal.target:'';$('#goalInitial').value='';
      $('#goalTargetDate').value=goal?.targetDate||'';$('#goalPlan').value=goal?.monthlyPlan||'';$('#goalRate').value=goal?.annualRate||'';$('#goalInflation').checked=Boolean(goal?.inflation);$('#goalInflation').disabled=!goalInflationSteps().length&&!goal?.inflation;
      $('#goalTier').innerHTML=Object.entries(state.goalOptions.meta.tiers||{}).map(([key,label])=>`<option value="${key}">${esc(label)}</option>`).join('');$('#goalTier').value=goal?.tier||'tier1';
      $('#goalPriority').value=String(goal?.priority||2);$('#goalNote').value=goal?.note||'';
      $('#goalAdvancedBox').hidden=!goal;$('#goalStartDate').value=goal?.startDate||'';$('#goalStartValue').value=goal?goal.startValue:'';
      Object.assign(state.goalModal,{access:goal?.access||'owner',status:goal?.status||'active',contribution:goal?.contribution?.mode==='auto'?goal.contribution:null,way:goal?.contribution?.mode==='auto'?'auto':'manual'});
      $('#goalFormAutoTarget').innerHTML='';$('#goalFormAutoSource').innerHTML='';
      // Lưới ngày 1–31 (7 cột như lịch) thay cho ô chọn của trình duyệt: danh sách 31 dòng bị cắt ở mép cửa sổ, không cuộn tới ngày 30 được.
      state.goalModal.autoDay=Number(goal?.contribution?.day)||5;
      $('#goalFormAutoDay').innerHTML=Array.from({length:31},(_,index)=>`<button type="button" role="radio" data-goal-day="${index+1}"${index>=28?' title="Tháng không có ngày này thì chuyển vào ngày cuối tháng"':''}>${index+1}</button>`).join('');goalWayDaySync();
      goalSyncPickers();goalSyncKind();BD.formSync(goal);goalFormHints();
      $('#goalModal').classList.add('open');lucide.createIcons();
      if(focus==='way'&&!$('#goalWayBox').hidden)$('#goalWayBox').scrollIntoView({block:'center'});else if(focus==='relink')$('#goalLinksBox').scrollIntoView({block:'start'});else $('#goalName').focus();
      if(!state.goalCapacity)loadGoalCapacity().then(goalFormHints);
    }catch(error){toast(error.message,true)}
  }
  function goalSyncPickers(){
    const modal=state.goalModal;
    $$('#goalColors .goal-swatch').forEach(button=>button.classList.toggle('active',button.dataset.goalColor===modal.color));
    $$('#goalIcons .goal-icon-pick').forEach(button=>{button.classList.toggle('active',button.dataset.goalIcon===modal.icon);button.style.setProperty('--goal-color',GOAL_COLORS[modal.color])});
  }
  const closeGoalModal=()=>{state.goalModal=null;$('#goalModal').classList.remove('open')};
  async function applyGoalPreset(key){
    const preset=state.goalOptions.meta.presets.find(item=>item.key===key),modal=state.goalModal;if(!preset||!modal)return;
    // Vẽ lại danh sách tài khoản theo loại mới: cùng loại thì giữ các tài khoản đã đánh dấu, khác loại (vd. sang trả nợ) thì bỏ chọn như khi đổi loại ở ô chọn.
    modal.links=preset.kind===modal.kind?goalReadForm().links:[];modal.debtNow=null;
    modal.kind=preset.kind;modal.icon=preset.icon;modal.color=preset.color;$('#goalKind').value=preset.kind;$('#goalName').value=preset.name;
    goalSyncPickers();goalSyncKind();
    if(preset.months){
      const cap=state.goalCapacity||await api('/goals/capacity').then(result=>result.data).catch(()=>null);
      if(cap&&cap.livingCost>0&&state.goalModal){
        state.goalCapacity=cap;
        $('#goalTarget').value=Math.ceil(cap.livingCost*preset.months/100000)*100000;goalFormHints();
        $('#goalTargetHint').textContent=`${preset.months} tháng chi phí sinh hoạt (${money(cap.livingCost)}/tháng) = ${goalSpoken($('#goalTarget').value)}`;
      }
    }
    if(preset.hint)$('#goalKindHint').textContent=preset.hint;
    $('#goalName').focus();
  }
  // ----- Cách góp đều (form sửa mục tiêu): tôi tự chuyển, hoặc tự động hằng tháng = một hóa đơn định kỳ tự ghi chuyển khoản thật trong Firefly -----
  // Số tiền = ô "Góp đều mỗi tháng"; tài khoản nhận = một tài khoản đang gắn ở phần trên (toàn bộ số dư); nguồn = tiền mặt/ngân hàng/quỹ riêng cùng hồ sơ.
  // Lưu mục tiêu trước, rồi mới lưu cách góp (PUT /goals/:id/contribution). Người được chia sẻ không đổi được cách góp.
  const GOAL_AUTO_TARGET_GROUPS=['cash','earmarked','securities','realEstate'],GOAL_AUTO_SOURCE_GROUPS=['cash','earmarked'];
  const goalWayAvailable=()=>{const modal=state.goalModal;return Boolean(modal&&isSavingKind(modal.kind)&&modal.access!=='shared'&&(!modal.id||['active','paused'].includes(modal.status)))};
  function goalWayTargets(){
    const options=new Map((state.goalOptions?.assets||[]).map(option=>[option.key,option]));
    return $$('#goalLinks .goal-link-row').filter(row=>{const box=$('input[type=checkbox]',row);return box.checked&&!box.disabled}).map(row=>{
      const option=options.get(`${row.dataset.profile}:${row.dataset.account}`);
      return option&&GOAL_AUTO_TARGET_GROUPS.includes(option.group)?{key:option.key,profileId:option.profileId,accountId:option.accountId,name:option.name,profileLabel:option.profileLabel||'',all:($('select',row)?.value||'all')==='all'}:null;
    }).filter(Boolean);
  }
  function goalWayFillSources(){
    const modal=state.goalModal,key=$('#goalFormAutoTarget').value,[profileId,accountId]=key.split(':'),wanted=$('#goalFormAutoSource').value||modal?.contribution?.sourceId||'';
    const list=key?(state.goalOptions?.assets||[]).filter(item=>item.profileId===profileId&&GOAL_AUTO_SOURCE_GROUPS.includes(item.group)&&item.accountId!==accountId):[];
    $('#goalFormAutoSource').innerHTML=list.length?list.map(item=>`<option value="${esc(item.accountId)}">${esc(item.name)}${item.profileLabel?` · ${esc(item.profileLabel)}`:''} (${money(item.balance)})</option>`).join(''):'<option value="">Không có tài khoản tiền mặt/ngân hàng cùng hồ sơ</option>';
    if(list.some(item=>item.accountId===String(wanted)))$('#goalFormAutoSource').value=String(wanted);
  }
  function goalWaySync(){
    const modal=state.goalModal,box=$('#goalWayBox');if(!modal||!box)return;
    box.hidden=!goalWayAvailable();if(box.hidden)return;
    $$('#goalFormWaySeg .goal-seg-btn').forEach(button=>button.classList.toggle('active',button.dataset.goalFormWay===modal.way));
    $('#goalFormAuto').hidden=modal.way!=='auto';
    if(modal.way==='auto'){
      const targets=goalWayTargets(),eligible=targets.filter(target=>target.all),config=modal.contribution;
      const current=$('#goalFormAutoTarget').value||(config?`${config.profileId}:${config.targetId}`:'');
      $('#goalFormAutoTarget').innerHTML=targets.length?targets.map(target=>`<option value="${esc(target.key)}" ${target.all?'':'disabled'}>${esc(target.name)}${target.profileLabel?` · ${esc(target.profileLabel)}`:''}${target.all?'':' (đang chia một phần: chọn “Toàn bộ số dư” ở trên)'}</option>`).join(''):'<option value="">Chưa gắn tài khoản nhận được ở trên</option>';
      $('#goalFormAutoTarget').value=eligible.some(target=>target.key===current)?current:(eligible[0]?.key||'');
      goalWayFillSources();
    }
    goalWayHint();
  }
  function goalWayHint(){
    const modal=state.goalModal,hint=$('#goalWayHint');if(!modal||!hint||$('#goalWayBox').hidden)return;
    const plan=Number($('#goalPlan').value)||0,on=Boolean(modal.contribution);
    if(modal.way!=='auto'){hint.textContent=on?'Lưu sẽ TẮT góp tự động: hóa đơn tự chuyển tiền bị xóa (các khoản đã chuyển giữ nguyên); từ nay bạn tự chuyển.':plan>0?`Bạn tự chuyển ${money(plan)} mỗi tháng vào tài khoản gắn; số dư tăng thì tiến độ tăng. App không tạo hóa đơn định kỳ.`:'Góp khi có phát sinh: chuyển vào tài khoản gắn hoặc ghi góp tay (nút Góp tiền).';return}
    const target=goalWayTargets().find(item=>item.key===$('#goalFormAutoTarget').value),day=Number(modal.autoDay)||1;
    const source=$('#goalFormAutoSource').value?$('#goalFormAutoSource').selectedOptions[0]?.textContent.replace(/\s*\([^)]*\)\s*$/,'')||'':'';
    if(!(plan>0)){hint.textContent='Nhập số tiền ở ô “Góp đều mỗi tháng” phía trên: đó là số tiền tự chuyển mỗi tháng.';return}
    if(!target){hint.textContent='Gắn một tài khoản tiền mặt/ngân hàng, quỹ riêng, chứng khoán hoặc bất động sản (toàn bộ số dư) ở phần “Tài khoản gắn” để nhận tiền.';return}
    if(!source){hint.textContent='Chưa có tài khoản tiền mặt/ngân hàng/quỹ riêng cùng hồ sơ với tài khoản nhận để chuyển đi.';return}
    hint.textContent=`Mỗi tháng vào ngày ${day}${day>28?' (tháng không có ngày này thì vào ngày cuối tháng)':''}, app tự ghi chuyển ${money(plan)} từ “${source}” sang “${target.name}”: giao dịch chuyển khoản thật trong Firefly, hiện ở Hóa đơn định kỳ. Kỳ đầu: ${formatDay(GOALS.contributionNext(day,state.goals?.today||isoDate()))}.`;
  }
  const goalWayDaySync=()=>$$('#goalFormAutoDay [data-goal-day]').forEach(button=>{const on=Number(button.dataset.goalDay)===Number(state.goalModal?.autoDay);button.classList.toggle('active',on);button.setAttribute('aria-checked',String(on))});
  // Cách góp cần gửi sau khi lưu mục tiêu; null = không đổi gì. Sai thì ném lỗi để chặn lưu.
  function goalWayRequest(){
    const modal=state.goalModal;if(!goalWayAvailable())return null;
    const was=modal.contribution;
    if(modal.way!=='auto')return was?{mode:'manual'}:null;
    const amount=Math.round(Number($('#goalPlan').value)||0),[profileId,targetId]=($('#goalFormAutoTarget').value||'').split(':'),sourceId=$('#goalFormAutoSource').value,day=Number(modal.autoDay);
    if(!(amount>0))throw new Error('Góp tự động cần số tiền ở ô “Góp đều mỗi tháng”.');
    if(!profileId||!targetId||!sourceId)throw new Error('Góp tự động: chọn tài khoản nhận (đã gắn ở trên) và tài khoản nguồn.');
    if(was&&was.profileId===profileId&&String(was.targetId)===targetId&&String(was.sourceId)===sourceId&&Number(was.amount)===amount&&Number(was.day)===day)return null;
    return {mode:'auto',profileId,targetId,sourceId,amount,day};
  }
  async function saveGoal(){
    const modal=state.goalModal;if(!modal)return;
    const body=goalReadForm(),button=$('#saveGoal');
    let way;try{way=goalWayRequest()}catch(error){toast(error.message,true);$('#goalWayBox').scrollIntoView({block:'center'});return}
    if(way?.mode==='manual'&&!confirm('Tắt góp tự động? Hóa đơn tự chuyển tiền sẽ bị xóa (các khoản đã chuyển giữ nguyên). Từ nay bạn tự chuyển.'))return;
    if(!modal.id)body.initialAmount=$('#goalInitial').value===''?0:Number($('#goalInitial').value);
    else{body.startDate=$('#goalStartDate').value||undefined;if($('#goalStartValue').value!=='')body.startValue=Number($('#goalStartValue').value)}
    button.disabled=true;
    try{
      const result=await api(modal.id?`/goals/${modal.id}`:'/goals',{method:modal.id?'PUT':'POST',body:JSON.stringify(body)});
      const id=modal.id||result.data?.id;let wayError='';
      if(way&&id){try{await api(`/goals/${id}/contribution`,{method:'PUT',body:JSON.stringify(way)})}catch(error){wayError=error.message}}
      closeGoalModal();
      const saved=modal.id?'Đã cập nhật mục tiêu':'Đã tạo mục tiêu';
      toast(wayError?`${saved} nhưng chưa ${way.mode==='auto'?'bật':'tắt'} được góp tự động: ${wayError}`:way?`${saved}, ${way.mode==='auto'?'đã bật góp tự động hằng tháng':'đã tắt góp tự động'}.`:`${saved}.`,Boolean(wayError));
      if(!modal.id){state.goalsTab='following'}
      await loadGoals();loadHomeGoals();
      if(!modal.id&&result.data?.id)openGoalDetail(result.data.id);
    }catch(error){toast(error.message,true)}finally{button.disabled=false}
  }

  // ----- Góp tiền: một form, câu hỏi chính "Tiền nằm ở đâu?" (máy chủ: GET/POST /goals/:id/contribute, logic chung ở goals.contributeSources) -----
  // Sổ tiết kiệm / quỹ riêng / đầu tư → GẮN vào mục tiêu (cả sổ hoặc một phần, không tạo giao dịch). Ví / ngân hàng → CHUYỂN khoản thật vào tài khoản đã gắn
  // hoặc TÁCH quỹ riêng. Dòng cuối: ghi tay (không có tài khoản nào giữ tiền này). prefill: {manual, sign, target, amount} (nút Bù lại, Rút bớt).
  const goalMoneyIn=selector=>GOALS.parseMoneyText($(selector).value);
  async function openGoalEntry(goalId,sign=1,prefill={}){
    const goal=state.goalDetail&&String(state.goalDetail.id)===String(goalId)?state.goalDetail:null;if(!goal)return;
    state.goalEntry={id:goalId,sign,goal,options:null,mode:'all',prefill};
    $('#goalEntryTitle').textContent=`Góp vào “${goal.name}”`;
    $('#goalContributeLoading').hidden=false;$('#goalContributeLoading').textContent='Đang tải các tài khoản…';$('#goalContributeForm').hidden=true;$('#saveGoalEntry').disabled=true;
    for(const id of ['#goalLinkAmount','#goalMoveAmount','#goalEntryAmount','#goalEntryNote','#goalFundName'])$(id).value='';
    $('#goalEntryDate').value=state.goals.today;$('#goalEntryDate').max=state.goals.today;$('#goalMoveDate').value=state.goals.today;$('#goalMoveDate').max=state.goals.today;
    $('#goalEntryModal').classList.add('open');
    try{
      const options=(await api(`/goals/${goalId}/contribute`)).data;
      if(state.goalEntry?.id!==goalId)return;
      state.goalEntry.options=options;goalRenderSources();
      $('#goalContributeLoading').hidden=true;$('#goalContributeForm').hidden=false;
      goalSyncContribute();$('#goalSource').focus();
    }catch(error){if(state.goalEntry?.id===goalId)$('#goalContributeLoading').textContent=error.message}
  }
  function goalRenderSources(){
    const entry=state.goalEntry,options=entry.options,prefill=entry.prefill||{};
    // Nhãn trừ sẵn phần các mục tiêu khác đang giữ: "còn trống X / số dư Y". Tài khoản đã dành hết cho mục tiêu khác nằm nhóm riêng, không chọn được.
    const name=row=>`${row.name}${row.profileLabel?` · ${row.profileLabel}`:''}`;
    const label=row=>row.exhausted?`${name(row)} · ${money(row.balance)} — ${row.status}`
      :row.linked?`${name(row)} · ${money(row.balance)} · ${row.linked.mode==='all'?'đã gắn cả số dư':`đã dành ${money(row.linked.amount)}`}${row.otherAllocated>0.5?` · còn trống ${money(row.free)}`:''}`
      :row.otherAllocated>0.5?`${name(row)} · còn trống ${money(row.free)} / ${money(row.balance)}`:`${name(row)} · ${money(row.balance)}`;
    const group=(title,rows,disabled=false)=>rows.length?`<optgroup label="${esc(title)}">${rows.map(row=>`<option value="${esc(row.key)}" ${disabled?'disabled':''}>${esc(label(row))}</option>`).join('')}</optgroup>`:'';
    const open=options.sources.filter(row=>!row.exhausted),linked=open.filter(row=>row.linked),links=open.filter(row=>!row.linked&&row.way==='link'),moves=open.filter(row=>!row.linked&&row.way==='move');
    $('#goalSource').innerHTML='<option value="">— Chọn nơi đang giữ tiền —</option>'+group('Đã gắn với mục tiêu này',linked)+group('Sổ tiết kiệm, quỹ riêng, đầu tư',links)+group('Ví và tài khoản ngân hàng',moves)+group('Đã dành hết cho mục tiêu khác',options.sources.filter(row=>row.exhausted),true)
      +(options.sharedEditor?'':'<optgroup label="Không có tài khoản nào giữ"><option value="manual">Ghi tay — chưa có tiền đối ứng trong sổ</option></optgroup>');
    // Điền sẵn: Rút bớt / ghi tay → dòng cuối; Bù lại → ví đầu tiên chuyển được vào tài khoản đang thiếu.
    let pick='';
    if(prefill.manual||entry.sign<0)pick='manual';
    else if(prefill.target)pick=moves.find(row=>row.key!==prefill.target&&(row.targets||[]).some(target=>target.key===prefill.target&&target.route))?.key||'';
    $('#goalSource').value=pick;
    if(pick&&pick!=='manual'&&prefill.target)$('#goalSource').dataset.prefillTarget=prefill.target;else delete $('#goalSource').dataset.prefillTarget;
    if(prefill.amount)$(pick==='manual'?'#goalEntryAmount':'#goalMoveAmount').value=Math.round(prefill.amount).toLocaleString('vi-VN');
    const members=options.members||[];
    $('#goalEntryWhoRow').hidden=!members.length;$('#goalEntryWho').innerHTML=`<option value="">(Chưa ghi người góp)</option>${members.map(member=>`<option value="${esc(member.id)}">${esc(member.label)}</option>`).join('')}`;
  }
  const goalSourceRow=()=>{const entry=state.goalEntry,key=$('#goalSource').value;return entry?.options?.sources.find(row=>row.key===key)||null};
  function goalFillTargets(row){
    const entry=state.goalEntry,goal=entry.options.goal,wanted=$('#goalSource').dataset.prefillTarget||entry.prefill?.target||$('#goalMoveTarget').value;
    const targets=row.targets||[],fundName=`${row.name} · ${goal.name}`.slice(0,120);
    $('#goalMoveTarget').innerHTML=targets.map(target=>`<option value="${esc(target.key)}" ${target.route?'':'disabled'}>${esc(target.name)}${target.profileLabel?` · ${esc(target.profileLabel)}`:''}${target.mode==='amount'?` (đang chia ${money(target.amount)})`:''}${target.route?'':` — ${esc(target.reason||'chưa chuyển được')}`}</option>`).join('')
      +`<option value="new-fund">+ Tách quỹ riêng “${esc(fundName)}”</option>`;
    const usable=targets.filter(target=>target.route);
    $('#goalMoveTarget').value=usable.some(target=>target.key===wanted)?wanted:wanted==='new-fund'?'new-fund':(usable[0]?.key||'new-fund');
    if(!$('#goalFundName').value||$('#goalFundName').dataset.auto==='1'){$('#goalFundName').value=fundName;$('#goalFundName').dataset.auto='1'}
    delete $('#goalSource').dataset.prefillTarget;
  }
  // Đổi tài khoản nguồn: hiện đúng phần form, gợi ý tình trạng phân bổ, rồi xem trước "Sau khi góp".
  function goalSyncContribute(changedSource=false){
    const entry=state.goalEntry;if(!entry?.options)return;
    const key=$('#goalSource').value,row=goalSourceRow(),manual=key==='manual';
    $('#goalLinkBox').hidden=!(row&&row.way==='link');$('#goalMoveBox').hidden=!(row&&row.way==='move');$('#goalManualBox').hidden=!manual;
    $('#goalContributeNoteRow').hidden=!key;
    let hint='';
    if(row){
      hint=row.linked?(row.linked.mode==='all'?'Đã gắn cả số dư với mục tiêu này.':`Đã dành ${money(row.linked.amount)} cho mục tiêu này.`):'';
      // Tình trạng phân bổ ở các mục tiêu KHÁC; đã gắn với mục tiêu này mà không ai khác giữ thì không cần câu "chưa dành cho mục tiêu nào".
      const others=row.otherGoals?.length?`Mục tiêu khác: ${row.status}`:row.linked?'':'Chưa dành cho mục tiêu nào';
      hint=[hint,others].filter(Boolean).join(' · ');
      if(row.way==='link'){
        if(changedSource)entry.mode=row.defaultMode;
        if(entry.mode==='all'&&!row.canAll)entry.mode='amount';
        $('#goalLinkAllText').textContent=money(row.held);
        $$('#goalLinkBox [data-goal-link-mode]').forEach(button=>{const on=button.dataset.goalLinkMode===entry.mode;button.classList.toggle('active',on);button.setAttribute('aria-checked',String(on));button.disabled=button.dataset.goalLinkMode==='all'&&!row.canAll});
        $('#goalLinkAmountRow').hidden=entry.mode!=='amount';
        if(changedSource&&entry.mode==='amount'&&!$('#goalLinkAmount').value&&row.free>0&&!row.linked)$('#goalLinkAmount').value=Math.round(row.free).toLocaleString('vi-VN');
        $('#goalLinkAmountHint').textContent=[goalMoneyIn('#goalLinkAmount')?goalSpoken(goalMoneyIn('#goalLinkAmount')):'',`Còn trống ${money(row.free)}${row.linked?.mode==='amount'?' (số nhập cộng thêm vào phần đã dành)':''}`,!row.canAll&&row.linked?.mode!=='all'?'Không chọn cả sổ được: mục tiêu khác đang giữ một phần.':''].filter(Boolean).join(' · ');
      }else if(row.way==='move'){
        if(changedSource||!$('#goalMoveTarget').options.length)goalFillTargets(row);
        const target=$('#goalMoveTarget').value,fund=target==='new-fund',info=(row.targets||[]).find(item=>item.key===target);
        $('#goalFundNameRow').hidden=!fund;
        $('#goalMoveTargetHint').textContent=fund?`Tạo tài khoản quỹ mới trong cùng hồ sơ với ${row.name} (nhóm Quỹ có mục đích riêng, đánh dấu là phần của ${row.name} để đối chiếu sao kê), chuyển tiền vào và gắn cả số dư với mục tiêu. Chi tiêu hằng ngày từ ví không làm giảm quỹ.`
          :info?`Ghi một giao dịch ${info.route==='same'?'chuyển khoản':info.label||'chuyển'} thật trong Firefly: ${row.name} → ${info.name}.${info.mode==='amount'?' Số chuyển được cộng vào phần chia cho mục tiêu.':' Tài khoản gắn cả số dư nên tiến độ tự tăng.'}`:'';
        const amount=goalMoneyIn('#goalMoveAmount');
        // Ví đang giữ chỗ một phần cho mục tiêu khác: nhắc nếu chuyển đi làm số dư xuống dưới phần đó (chỉ nhắc).
        const reserved=amount>0&&row.otherAllocated>0?GOALS.spendWarning({accountName:row.name,balance:row.balance,amount,reserved:{amount:row.otherAllocated,goals:row.otherGoals}}):null;
        $('#goalMoveAmountHint').textContent=[amount?goalSpoken(amount):'',amount>row.balance?`Lớn hơn số dư ${money(row.balance)}.`:'',reserved?.text||''].filter(Boolean).join(' · ');
      }
    }else if(manual){
      const links=(entry.goal.links||[]).filter(link=>!link.missing).map(link=>`“${link.name}”`);
      $('#goalManualBox .goal-entry-note').innerHTML=`Chỉ là con số ghi nhận, không có tài khoản nào giữ tiền này. Hợp với tiền mặt cất riêng, tiền người khác giữ hộ…${links.length?` <b>Mục tiêu đã gắn ${esc(links.slice(0,3).join(', '))}${links.length>3?'…':''}: tiền chuyển vào đó đã tự tính, ghi tay nữa sẽ bị tính hai lần.</b>`:''}`;
      $('#goalManualBox .goal-entry-note').classList.toggle('warn',links.length>0);
      $$('#goalManualBox .goal-seg-btn').forEach(button=>button.classList.toggle('active',Number(button.dataset.goalEntrySign)===entry.sign));
      const amount=goalMoneyIn('#goalEntryAmount');
      $('#goalEntryHint').textContent=[amount?goalSpoken(amount):'',entry.sign<0?`Tối đa rút được ${money(entry.options.manual)} (số đã ghi tay).`:''].filter(Boolean).join(' · ');
    }
    // Bù lại mà chưa có ví nào chuyển thẳng được vào tài khoản đang thiếu: nói rõ thay vì để trống.
    const refill=entry.prefill?.target&&!row&&!manual?entry.goal.links.find(link=>link.key===entry.prefill.target):null;
    if(refill)hint=entry.options.sources.some(item=>item.way==='move'&&(item.targets||[]).some(target=>target.key===refill.key&&target.route))?`Bù ${money(entry.prefill.amount||0)} vào ${refill.name}: chọn ví chuyển tiền đi.`:`Chưa có ví nào chuyển thẳng được vào ${refill.name}. Nạp tiền vào ${refill.name} bằng giao dịch thường, hoặc giảm phần giữ chỗ ở trang mục tiêu.`;
    $('#goalSourceHint').textContent=hint;
    $('#saveGoalEntryText').textContent=manual?(entry.sign<0?'Ghi khoản rút':'Ghi tay'):row?.way==='move'?($('#goalMoveTarget').value==='new-fund'?'Tách quỹ & góp':'Chuyển & góp'):'Góp';
    goalPreviewContribute();
  }
  // Dòng "Sau khi góp": tính bằng cùng công thức với máy chủ (goals.planLink / linksAfterMove / contributionPreview). Lỗi thì hiện lỗi và khóa nút Góp.
  function goalPreviewContribute(){
    const entry=state.goalEntry,options=entry?.options,box=$('#goalAfter'),button=$('#saveGoalEntry');if(!options)return;
    const key=$('#goalSource').value,row=goalSourceRow(),goal=options.goal,accounts=new Map(options.accounts.map(item=>[item.key,item]));
    let result=null,error='';
    try{
      if(row?.way==='link'){
        const amount=entry.mode==='amount'?goalMoneyIn('#goalLinkAmount'):0;
        if(entry.mode==='amount'&&!amount)throw new Error('Nhập số tiền dành cho mục tiêu.');
        result=GOALS.contributionPreview({kind:goal.kind,linksBefore:goal.links,linksAfter:GOALS.planLink({links:goal.links,source:row,mode:entry.mode,amount}),accounts});
      }else if(row?.way==='move'){
        const amount=goalMoneyIn('#goalMoveAmount'),target=$('#goalMoveTarget').value;
        if(!amount)throw new Error('Nhập số tiền chuyển.');
        if(target==='new-fund'){if(!$('#goalFundName').value.trim())throw new Error('Đặt tên cho quỹ riêng.');result=GOALS.contributionPreview({kind:goal.kind,linksBefore:goal.links,linksAfter:[...goal.links,{profileId:row.profileId,accountId:'new',mode:'all',amount:0}],accounts,balances:[{key:row.key,delta:-amount},{key:`${row.profileId}:new`,delta:amount}]})}
        else{const info=(row.targets||[]).find(item=>item.key===target);if(!info?.route)throw new Error('Chọn tài khoản nhận.');result=GOALS.contributionPreview({kind:goal.kind,linksBefore:goal.links,linksAfter:GOALS.linksAfterMove(goal.links,target,amount,Math.max(Number(accounts.get(target)?.balance)||0,0)),accounts,balances:[{key:row.key,delta:-amount},{key:target,delta:amount}]})}
      }else if(key==='manual'){
        const amount=goalMoneyIn('#goalEntryAmount');if(!amount)throw new Error('Nhập số tiền.');
        if(entry.sign<0&&amount>options.manual+0.5)throw new Error(`Tối đa rút được ${money(options.manual)} (số đã ghi tay).`);
        result={delta:amount*entry.sign};
      }
    }catch(caught){error=caught.message}
    button.disabled=!result;
    if(!key){box.hidden=true;return}
    box.hidden=false;box.classList.toggle('warn',Boolean(error));
    if(error){box.textContent=error;return}
    const now=options.current,next=now+result.delta,target=options.target,pct=target>0?Math.round(Math.max(next,0)/target*100):0;
    box.innerHTML=`Sau khi góp: ${goalShort(now)} ${result.delta>=0?'+':'−'} ${goalShort(Math.abs(result.delta))} = <b>${goalShort(next)}</b> / ${goalShort(target)} (${pct}%)${Math.abs(result.delta)<0.5?' · tiến độ không đổi (tiền chuyển giữa hai tài khoản cùng tính cho mục tiêu)':''}`;
  }
  async function saveGoalEntry(){
    const entry=state.goalEntry;if(!entry?.options)return;
    const key=$('#goalSource').value,row=goalSourceRow(),button=$('#saveGoalEntry'),note=$('#goalEntryNote').value;
    let path,body,message;
    if(key==='manual'){
      const amount=goalMoneyIn('#goalEntryAmount');if(!(amount>0)){toast('Nhập số tiền lớn hơn 0.',true);return}
      path=`/goals/${entry.id}/entries`;body={amount:amount*entry.sign,date:$('#goalEntryDate').value,note,contributor:$('#goalEntryWho').value||undefined};message=entry.sign>0?'Đã ghi khoản góp tay.':'Đã ghi khoản rút.';
    }else if(row?.way==='link'){
      path=`/goals/${entry.id}/contribute`;body={way:'link',source:row.key,mode:entry.mode,amount:entry.mode==='amount'?goalMoneyIn('#goalLinkAmount'):undefined,note};message=`Đã gắn ${row.name} vào mục tiêu.`;
    }else if(row?.way==='move'){
      const target=$('#goalMoveTarget').value;
      path=`/goals/${entry.id}/contribute`;body={way:'move',source:row.key,target,amount:goalMoneyIn('#goalMoveAmount'),date:$('#goalMoveDate').value,fundName:target==='new-fund'?$('#goalFundName').value:undefined,note};
      message=target==='new-fund'?`Đã tách quỹ “${$('#goalFundName').value.trim()}” và góp vào mục tiêu.`:'Đã chuyển tiền và góp vào mục tiêu.';
    }else{toast('Chọn nơi đang giữ tiền.',true);return}
    button.disabled=true;
    try{
      await api(path,{method:'POST',body:JSON.stringify(body)});
      $('#goalEntryModal').classList.remove('open');state.goalEntry=null;toast(message);goalReserveCache.at=0;
      if(row?.way==='move')invalidateLoaded();
      await loadGoals();loadHomeGoals();
    }catch(error){toast(error.message,true);button.disabled=false}
  }
  // Giữ chỗ trên ví bị thiếu (số dư xuống dưới phần đã chia): giảm phần giữ chỗ xuống bằng số dư hiện có.
  async function goalShrinkReservation(goalId,key){
    const goal=state.goalDetail&&String(state.goalDetail.id)===String(goalId)?state.goalDetail:null;if(!goal)return;
    const link=goal.links.find(item=>item.key===key);if(!link)return;
    const amount=Math.max(Math.floor(link.held),0);
    if(!confirm(amount>0?`Giảm phần giữ chỗ trên “${link.name}” từ ${money(link.amount)} xuống ${money(amount)}?`:`“${link.name}” đã hết tiền: bỏ gắn tài khoản này khỏi mục tiêu?`))return;
    const links=goal.links.filter(item=>amount>0||item.key!==key).map(item=>({profileId:item.profileId,accountId:item.accountId,mode:item.mode,amount:item.key===key?amount:item.amount}));
    try{await api(`/goals/${goalId}`,{method:'PUT',body:JSON.stringify({links})});toast('Đã cập nhật phần giữ chỗ.');goalReserveCache.at=0;await loadGoals();loadHomeGoals()}catch(error){toast(error.message,true)}
  }
  // Bỏ link tới tài khoản không còn: lưu lại danh sách link không có nó, tiến độ tính lại ngay.
  async function goalDropLink(goalId,key){
    const goal=state.goalDetail&&String(state.goalDetail.id)===String(goalId)?state.goalDetail:null;if(!goal)return;
    const link=goal.links.find(item=>item.key===key);if(!link)return;
    if(!confirm(`Bỏ ${link.lostName?`“${link.lostName}”`:'tài khoản không còn này'} khỏi mục tiêu “${goal.name}”?`))return;
    const links=goal.links.filter(item=>item.key!==key).map(item=>({profileId:item.profileId,accountId:item.accountId,mode:item.mode,amount:item.amount}));
    try{await api(`/goals/${goalId}`,{method:'PUT',body:JSON.stringify({links})});toast('Đã bỏ tài khoản khỏi mục tiêu.');goalReserveCache.at=0;await loadGoals();loadHomeGoals()}catch(error){toast(error.message,true)}
  }
  async function goalSetStatus(id,status,message){
    try{await api(`/goals/${id}`,{method:'PUT',body:JSON.stringify({status})});toast(message);await loadGoals();loadHomeGoals()}catch(error){toast(error.message,true)}
  }
  async function goalDelete(id){
    const goal=state.goals.goals.find(item=>String(item.id)===String(id));
    if(!confirm(`Xóa mục tiêu “${goal?.name||''}”? Các khoản góp ghi tay và lịch sử tiến độ sẽ mất, không hoàn lại được${goal?.contribution?'; hóa đơn tự chuyển tiền của mục tiêu cũng bị xóa (các khoản đã chuyển giữ nguyên)':''}. Muốn giữ lại để xem thì chọn Lưu trữ.`))return;
    try{await api(`/goals/${id}`,{method:'DELETE'});toast('Đã xóa mục tiêu.');closeGoalDetail();await loadGoals();loadHomeGoals()}catch(error){toast(error.message,true)}
  }
  // Dữ liệu cho hộp thoại hoàn thành lấy từ danh sách mục tiêu của hồ sơ đang xem.
  function goalDoneItemFromState(id){
    const goal=state.goals?.goals.find(item=>String(item.id)===String(id));if(!goal)return null;
    return {id:goal.id,scopeId:state.currentProfileId,name:goal.name,kind:goal.kind,current:goal.view.current,goalAmount:goal.view.goalAmount,presentTarget:goalTargetNow(goal),percent:goal.view.percent,achieved:goal.view.achieved,unit:goal.view.unit,links:goal.links.filter(link=>!link.missing).map(link=>({profileId:link.profileId,accountId:link.accountId,name:link.name,held:link.held}))};
  }
  // Định dạng dùng chung cho báo cáo Tự do tài chính (và mục tiêu cũ đã lưu trữ).
  const spanText=span=>!span?'—':[span.years?`${span.years} năm`:'',span.months?`${span.months} tháng`:''].filter(Boolean).join(' ')||'0 tháng';
  const monthOfDay=day=>day?`${day.slice(5,7)}/${day.slice(0,4)}`:'—';
  // Chi phí sinh hoạt của mục tiêu số tháng sống được là trung bình N tháng đã qua (không gồm tháng này), tự trượt mỗi đầu tháng.
  const goalLivingSpan=goal=>{const living=goal.living;return living?.window&&living.from&&living.to?`trung bình ${living.window} tháng ${monthOfDay(living.from+'-01')}–${monthOfDay(living.to+'-01')}`:''};
  // ----- Báo cáo › Tự do tài chính: mốc dài hạn, kịch bản về hưu, dòng thời gian số dư, tạm tính nếu đóng đủ BHXH -----
  // Theo hồ sơ/nhóm đang xem (xem "Tất cả" thì gồm Quỹ dự trữ). Máy chủ gửi health.runwayPlan: target, costChanges, children, retire (kế hoạch đã lưu của phạm vi), canEdit,
  // pension.people (mọi người trong phạm vi đã nhập BHXH, giả định đóng đủ tới tuổi nghỉ hưu). Kịch bản về hưu lấy thêm lương hưu khi NGỪNG đóng từ tháng nghỉ
  // (GET /health/runway-scenario) và danh sách mục tiêu (GET /goals). Người xem thử thay đổi được (state.runwayDraft); chỉ người sửa được phạm vi mới lưu.
  // Một nhóm tài sản cho cả báo cáo (ô "Tính trên"): mặc định nhóm của mốc, chưa có mốc thì nhóm 3 (toàn bộ tài sản ròng).
  const RUNWAY_TIER_LABELS={tier1:'Nhóm 1 · Thanh khoản + tiết kiệm',tier2:'Nhóm 2 · Thêm tài khoản đầu tư',tier3:'Nhóm 3 · Toàn bộ tài sản ròng'};
  const RUNWAY_RATES=[[0,'0%'],[0.02,'2%/năm'],[0.04,'4%/năm']];
  const RUNWAY_LEVEL=Object.fromEntries(GOALS.LIFESTYLE_LEVELS.map(level=>[level.key,level]));
  // Giá trị ô số tiền dạng chữ (đọc lại bằng GOALS.parseMoneyText): 120000000 → "120.000.000", 0 → rỗng.
  const moneyField=value=>Number(value)>0?Math.round(Number(value)).toLocaleString('vi-VN'):'';
  // Tên chi phí trong câu chữ: mức Độc lập giữ cách gọi cũ "chi phí sinh hoạt"; mức khác ghi rõ tên mức.
  const runwayCostName=ctx=>ctx.level===GOALS.LIFESTYLE_DEFAULT?'chi phí sinh hoạt':`chi phí mức ${ctx.levelInfo.short}`;
  // Lãi thực = lãi đầu tư trừ lạm phát: mọi số trong báo cáo theo giá hôm nay nên chỉ cần giả định tài sản lớn nhanh hơn giá cả bao nhiêu.
  // Quy ra lãi đầu tư danh nghĩa: (1+thực)×(1+lạm phát)−1.
  function runwayRateTip(real,inflation){
    if(inflation===null||inflation===undefined)return `Lãi thực ${Math.round(real*100)}%/năm = lãi đầu tư vượt lạm phát ${Math.round(real*100)} điểm; chưa đặt mức lạm phát ở Cài đặt nên chưa quy ra lãi đầu tư.`;
    const nominal=((1+real)*(1+inflation)-1)*100,fmt=value=>value.toLocaleString('vi-VN',{maximumFractionDigits:1});
    return real===0?`Lãi đầu tư ≈ ${fmt(nominal)}%/năm, vừa bằng lạm phát ${fmt(inflation*100)}%: tài sản chỉ giữ được sức mua.`:`Lãi đầu tư ≈ ${fmt(nominal)}%/năm, trừ lạm phát ${fmt(inflation*100)}% còn ${Math.round(real*100)}%/năm vượt giá cả.`;
  }
  const monthsFromToday=(today,month)=>{const [ty,tm]=today.slice(0,7).split('-').map(Number),[y,m]=month.split('-').map(Number);return (y-ty)*12+(m-tm)};
  const monthText=month=>month?`${month.slice(5,7)}/${month.slice(0,4)}`:'—';
  const monthPlus=(today,months)=>goalAddMonths(today,months).slice(0,7);
  // Dữ liệu tải thêm cho kịch bản (mục tiêu, lương hưu khi ngừng đóng): mỗi khóa tải một lần, xong thì vẽ lại nếu vẫn đang ở báo cáo này.
  // Bộ nhớ gắn với lần tải số liệu Sức khỏe: tải lại (đổi hồ sơ, quá 60 giây) thì tải lại mục tiêu và lương hưu.
  function runwayLoad(key,loader,fallback){
    if(state.runwayCacheFor!==state.health){state.runwayCache={};state.runwayPending=new Set();state.runwayCacheFor=state.health}
    if(key in state.runwayCache||state.runwayPending.has(key))return state.runwayCache[key];
    state.runwayPending.add(key);
    loader().then(value=>{state.runwayCache[key]=value}).catch(error=>{console.error(error);state.runwayCache[key]=fallback})
      .finally(()=>{state.runwayPending.delete(key);if(state.health&&state.reportView==='runway')renderHealthRunway(state.health)});
    return undefined;
  }
  // Mục tiêu tiết kiệm đang theo đuổi còn thiếu tiền: phần còn thiếu theo giá hôm nay (đã có trong tài khoản gắn thì đã nằm trong tài sản, không cộng trùng).
  // Gồm cả mục tiêu đã đủ tiền (để chọn "tài sản dành cho việc khác"); danh sách "cộng khi đạt" chỉ lấy mục tiêu còn thiếu.
  const runwayGoalList=data=>(data?.goals||[]).filter(goal=>goal.kind==='save'&&['active','paused'].includes(goal.status))
    .map(goal=>({id:Number(goal.id),name:goal.name,remaining:Math.max(Number(goal.view?.remaining)||0,0),owner:goal.owner?.name||goal.owner?.label||'',deadline:goal.targetDate?String(goal.targetDate).slice(0,7):null,
      monthly:goal.contribution?.mode==='auto'?Number(goal.contribution.amount)||0:Number(goal.monthlyPlan)||0,links:(goal.links||[]).map(link=>({group:link.group,counted:Number(link.counted)||0,missing:Boolean(link.missing),name:link.name}))}));
  function runwayReportContext(health){
    const runway=health.runway,plan=health.runwayPlan||{},scope=state.currentProfileId,today=health.asOf;
    // Bản nháp là BẢN SAO của kế hoạch đã lưu: sửa nháp không được đổi kế hoạch trong bộ nhớ (để "Hoàn tác" về đúng bản đã lưu).
    if(state.runwayDraft?.scope!==scope)state.runwayDraft={scope,dirty:false,
      costChanges:(plan.costChanges||[]).map(item=>({...item,at:{...(item.at||{})}})),children:(plan.children||[]).map(item=>({...item})),
      retire:plan.retire?{...plan.retire,goalRoles:(plan.retire.goalRoles||[]).map(item=>({...item})),costRise:(plan.retire.costRise||[]).map(item=>({...item})),passiveIncome:(plan.retire.passiveIncome||[]).map(item=>({...item})),people:(plan.retire.people||[]).map(item=>({...item}))}:null,
      lifestyle:{classes:{...(plan.lifestyle?.classes||{})},freedom:(plan.lifestyle?.freedom||[]).map(item=>({...item})),absolute:(plan.lifestyle?.absolute||[]).map(item=>({...item}))}};
    const draft=state.runwayDraft,target=plan.target||null;
    const tier=RUNWAY_TIER_LABELS[state.runwayTier]?state.runwayTier:(RUNWAY_TIER_LABELS[target?.tier]?target.tier:'tier3');
    // Mức tự do tài chính (thẻ "Các mức tự do tài chính"): đang chọn, không thì mức của mốc dài hạn, chưa có thì Độc lập (= chi phí sinh hoạt hiện nay).
    // Mọi phép tính bên dưới (số tháng, mốc, BHXH, kịch bản, dòng thời gian) dùng chi phí của mức này làm `living`.
    const level=RUNWAY_LEVEL[state.runwayLevel]?state.runwayLevel:(RUNWAY_LEVEL[target?.level]?target.level:GOALS.LIFESTYLE_DEFAULT);
    const months=runway.months||[],base=Number(runway.livingCost)||0,categories=runway.categories||[],wantDefaults=plan.lifestyleDefaults?.wants||[];
    const costs=GOALS.lifestyleCosts({categories,lifestyle:draft.lifestyle,wantDefaults,total:base}),levelInfo=costs.levels.find(item=>item.key===level);
    const living=base>0?levelInfo.cost:0,classOf=name=>GOALS.livingClassOf(name,draft.lifestyle.classes,wantDefaults),assets=Number(runway.now?.[tier])||0;
    // Chi phí thay đổi theo thời gian: mỗi dòng trừ đúng trung bình 6 tháng của hạng mục (hết hẳn) hoặc một phần (giảm %), từ mốc đã chọn (tháng cụ thể hoặc tuổi con),
    // nhân hệ số của hạng mục trong mức đang chọn (hưởng thụ: An toàn 0, Tiện nghi ½) — hạng mục không nằm trong mức thì không có gì để trừ.
    const amountOf=name=>categories.find(item=>item.name===name)?.amount||0;
    const changes=(draft.costChanges||[]).map((item,index)=>{const month=GOALS.resolveCostAt(item.at,draft.children),amount=amountOf(item.category),weight=GOALS.lifestyleWeight(level,classOf(item.category));
      return {...item,index,month,offset:month?Math.max(monthsFromToday(today,month),0):null,amount,weight,less:(item.mode==='pct'?amount*(Number(item.pct)||0)/100:amount)*weight}});
    const active=changes.filter(item=>item.offset!==null&&item.less>0.5),costDeltas=active.map(item=>({at:item.offset,delta:-item.less})),costSteps=GOALS.costStepsFrom(living,costDeltas);
    const costEvents=[...new Set(active.map(item=>item.offset))].sort((x,y)=>x-y).map(at=>({at,month:monthPlus(today,at),items:active.filter(item=>item.offset===at),cost:GOALS.costAt(living,costSteps,at)}));
    // Lạm phát năm nay theo các mốc chung ở Cài đặt (mốc có năm bắt đầu gần nhất không muộn hơn năm nay) — để quy lãi thực ra lãi đầu tư danh nghĩa.
    const year=Number(today.slice(0,4)),steps=(plan.inflation||[]).filter(step=>step.from<=year).sort((x,y)=>y.from-x.from),inflation=steps.length?Number(steps[0].rate)/100:null;
    return {today,tier,target,draft,categories,changes,costDeltas,costSteps,costEvents,inflation,canEdit:Boolean(plan.canEdit),people:plan.pension?.people||[],living,
      level,levelInfo,costs,base,wantDefaults,classOf,assets,current:living>0?assets/living:null,
      livingSpan:months.length?`trung bình ${runway.divisor||runway.window} tháng ${monthOfDay(`${months[0].month}-01`)}–${monthOfDay(`${months.at(-1).month}-01`)}`:''};
  }
  // Mô tả chi phí theo các mốc (dùng ở thẻ BHXH và dòng thời gian).
  const runwayCostText=ctx=>`${runwayCostName(ctx)} ${moneyC(Math.round(ctx.living))}/tháng${ctx.costEvents.length?`, ${ctx.costEvents.map(event=>`từ ${monthText(event.month)} còn ${moneyC(Math.round(event.cost))}/tháng`).join(', ')}`:''}`;
  // Kịch bản về hưu: trước khi người đầu tiên nghỉ, thu nhập lo chi phí (tài sản giữ nguyên theo giá hôm nay, cộng phần góp cho các mục tiêu "dùng để sống");
  // tiền các mục tiêu "chi cho mục tiêu" bị trừ; từ lúc người đầu tiên nghỉ chi dần, tài sản sinh lời thực realRate/năm. Mỗi người nghỉ một tháng riêng (hoặc làm tới tuổi hưu):
  // người còn đi làm vẫn có thu nhập (ước từ lương đóng BHXH) trừ vào chi phí; lương hưu mỗi người tính lại theo tháng người đó ngừng đóng BHXH.
  // Chi phí phát sinh và thu nhập thụ động tính từ lúc người đầu tiên nghỉ.
  function runwayScenario(ctx){
    const retire=ctx.draft.retire,scope=state.currentProfileId;
    const goalList=runwayLoad(`goals:${scope}`,async()=>runwayGoalList((await api('/goals')).data),[]);
    const who=GOALS.retirePeople({people:ctx.people,retire,today:ctx.today}),startAt=retire?.month?who.startAt:0;
    const goalPlan=GOALS.retireGoalPlan({goals:goalList||[],roles:retire?.goalRoles||[],tier:ctx.tier,startAt,today:ctx.today});
    if(!retire?.month)return {month:null,goalList,goalPlan};
    const stops=who.persons.filter(person=>person.mode!=='common').map(person=>`${person.id}:${person.mode==='none'?'none':person.stop}`).join(',');
    const people=runwayLoad(`pension:${scope}:${retire.month}:${stops}`,async()=>(await api(`/health/runway-scenario?retire=${retire.month}${stops?`&stop=${encodeURIComponent(stops)}`:''}`)).data.people,[]);
    const rise=(retire.costRise||[]).reduce((total,item)=>total+(Number(item.monthly)||0),0);
    const passive=(retire.passiveIncome||[]).filter(item=>Number(item.monthly)>0).map(item=>({label:item.name||'Thu nhập thụ động',monthly:Number(item.monthly),startIn:startAt,passive:true}));
    const assets=ctx.assets-goalPlan.spend+goalPlan.lump;
    return {month:retire.month,startMonth:monthPlus(ctx.today,startAt),realRate:Number(retire.realRate)||0,goalList,goalPlan,rise,passive,contributions:goalPlan.contributions,
      persons:who.persons,incomes:who.incomes,endAt:who.endAt,
      costSteps:GOALS.costStepsFrom(ctx.living,[...ctx.costDeltas,{at:startAt,delta:rise}]),assets,assetsKeep:assets+goalPlan.spend,startAt,people,loading:goalList===undefined||people===undefined};
  }
  // Ô "Ai nghỉ" (từ 2 người đã nhập BHXH): mỗi người nghỉ cùng tháng chung, tháng khác, hoặc không nghỉ sớm (làm và đóng BHXH tới tuổi hưu).
  function runwayPeopleHtml(ctx,scenario){
    const retire=ctx.draft.retire||{};if(!retire.month||ctx.people.length<2)return '';
    const todayMonth=ctx.today.slice(0,7),persons=scenario.persons||[];
    const rows=ctx.people.map(person=>{
      const id=String(person.profileId),choice=(retire.people||[]).find(item=>String(item.id)===id),mode=!choice?'common':choice.month===null?'none':'own';
      const plan=persons.find(item=>String(item.id)===id),incomes=(scenario.incomes||[]).filter(item=>item.label===person.label);
      // Còn đi làm sau người nghỉ đầu tiên: ghi khoảng thời gian và thu nhập ước (mức đầu tiên của khoảng đó) để thấy số nào được trừ vào chi phí.
      const working=plan&&incomes.length?`<small class="goal-muted">còn đi làm ${((plan.at-scenario.startAt)/12).toLocaleString('vi-VN',{maximumFractionDigits:1})} năm sau khi người đầu tiên nghỉ, thu nhập ước ${moneyC(Math.round(incomes[0].monthly))}/tháng</small>`:'';
      return `<div class="runway-person-row"><b>${esc(person.label)}</b><select data-runway-person="${esc(id)}" aria-label="${esc(person.label)} nghỉ khi nào">`
        +`<option value="common" ${mode==='common'?'selected':''}>Nghỉ cùng tháng trên (${monthText(retire.month)})</option><option value="own" ${mode==='own'?'selected':''}>Nghỉ tháng khác</option>`
        +`<option value="none" ${mode==='none'?'selected':''}>Làm tới tuổi hưu${person.retireMonth?` (${monthText(person.retireMonth)})`:''}</option></select>`
        +`${mode==='own'?`<input type="month" data-runway-person-month="${esc(id)}" min="${todayMonth}" value="${esc(choice.month)}" aria-label="Tháng ${esc(person.label)} nghỉ">`:''}${working}</div>`;
    }).join('');
    return `<div class="runway-field runway-people"><label>Ai nghỉ</label><div class="runway-person-list">${rows}</div><small class="goal-muted">Người nghỉ sau vẫn có thu nhập, ước từ lương đóng BHXH đã nhập trừ 10,5% phần người lao động đóng (chưa trừ thuế TNCN), trừ vào chi phí trước khi rút tài sản. Lương hưu mỗi người tính theo tháng người đó ngừng đóng BHXH. Chi phí phát sinh và thu nhập thụ động tính từ khi người đầu tiên nghỉ.</small></div>`;
  }
  // Ai nghỉ khi nào, dạng chữ: "Bích 11/2036, Giang 11/2038" (không nghỉ sớm = "tuổi hưu").
  const runwayWhoText=persons=>persons.map(person=>`${esc(person.label)} ${monthText(person.stop)}${person.mode==='none'?' (tuổi hưu)':''}`).join(', ');
  // Mọi người nghỉ cùng tháng (hoặc chưa ai nhập BHXH) thì giữ cách ghi cũ "Nghỉ 11/2036".
  const runwaySameMonth=scenario=>!scenario.persons?.length||scenario.persons.every(person=>person.mode!=='none'&&person.stop===scenario.persons[0].stop);
  // Tiêu đề nhóm "Công cụ": mọi phần bên dưới là phép tính giả định trên số dư hiện có, không phải số liệu đã xảy ra.
  const runwayToolsHead=ctx=>`<div class="runway-tools-head"><h3><i data-lucide="calculator"></i> Công cụ: tính toán giả định</h3><p>Các phần dưới đây là phép tính “nếu…” trên số dư hiện có của ${esc(RUNWAY_TIER_LABELS[ctx.tier])} (đổi ở ô “Tính trên”) với ${runwayCostName(ctx)} ${moneyC(Math.round(ctx.living))}/tháng (đổi ở thẻ Các mức tự do tài chính), giá hôm nay: không còn thu nhập từ hôm nay, đóng đủ BHXH, hoặc nghỉ làm từ một tháng bạn chọn. Không làm thay đổi số liệu thực tế ở trên.</p></div>`;
  // Trang Tự do tài chính: số tiền gọn (10,3 tỷ · 13,9 triệu), rê chuột xem số đầy đủ. Bảng chi tiết theo năm vẫn ghi đủ.
  const moneyC=value=>{const amount=Number(value)||0,abs=Math.abs(amount),text=n=>n.toLocaleString('vi-VN',{maximumFractionDigits:1});const short=abs>=1e9?`${text(amount/1e9)} tỷ`:abs>=1e6?`${text(amount/1e6)} triệu`:money(amount);return abs>=1e6?`<span class="num-short" title="${money(amount)}">${short}</span>`:short};
  // Thẻ "Các mức tự do tài chính": chọn mức (chi phí dùng cho cả báo cáo), phân loại hạng mục thiết yếu / hưởng thụ, khoản mơ ước của mức Tự do và Tuyệt đối.
  // Phân loại và khoản mơ ước nằm trong bản nháp kế hoạch (lưu bằng "Lưu kịch bản", theo hồ sơ/nhóm); chọn mức chỉ là cách xem, không cần lưu.
  function runwayLevelsHtml(ctx){
    const costs=ctx.costs,base=ctx.base,lifestyle=ctx.draft.lifestyle,tierShort=RUNWAY_TIER_LABELS[ctx.tier].split(' · ')[0];
    const extraCount=key=>(lifestyle[key]||[]).filter(item=>Number(item.amount)>0).length,perMonth=value=>`${moneyC(Math.round(value))}/tháng`;
    const detail=level=>{
      if(!(base>0))return '';
      if(level.key==='security')return `thiết yếu ${perMonth(costs.need)}`;
      if(level.key==='vitality')return `thiết yếu + ½ × hưởng thụ ${perMonth(costs.want)}`;
      if(level.key==='independence')return `chi phí sinh hoạt TB${ctx.livingSpan?` ${ctx.livingSpan.replace(/^trung bình /,'')}`:''}`;
      if(level.key==='freedom')return costs.extras.freedom>0.5?`Độc lập + ${extraCount('freedom')} khoản mơ ước ${perMonth(costs.extras.freedom)}`:'chưa nhập khoản mơ ước: đang bằng mức Độc lập';
      return costs.extras.absolute>0.5?`Tự do + ${extraCount('absolute')} khoản mơ ước lớn ${perMonth(costs.extras.absolute)}`:'chưa nhập khoản mơ ước lớn: đang bằng mức Tự do';
    };
    const rows=costs.levels.map((level,index)=>{
      const active=level.key===ctx.level,cost=base>0?level.cost:0,months=cost>0?ctx.assets/cost:null;
      return `<button type="button" class="fl-level${active?' active':''}" role="radio" aria-checked="${active}" data-runway-level="${level.key}"><span class="fl-level-no">${index+1}</span>`
        +`<span class="fl-level-main"><b>${esc(level.label)}</b><small>${esc(level.desc)}${detail(level)?` · ${detail(level)}`:''}</small></span>`
        +`<span class="fl-level-num fl-level-cost"><b>${cost>0?moneyC(Math.round(cost)):'—'}</b><small>mỗi tháng</small></span>`
        +`<span class="fl-level-num fl-level-months"><b>${months===null?'—':goalMonthsText(months)}</b><small>sống được</small></span></button>`;
    }).join('');
    // --- Phân loại hạng mục ---
    const classPanel=!ctx.categories.length?'<p class="goal-muted">Chưa có chi phí sinh hoạt trong các tháng gần đây.</p>'
      :`<div class="runway-field"><label>Hạng mục thiết yếu hay hưởng thụ</label><small class="goal-muted">Chi phí sinh hoạt TB theo hạng mục${ctx.livingSpan?` (${ctx.livingSpan})`:''}. Thiết yếu tính ở mọi mức; hưởng thụ: mức An toàn không tính, Tiện nghi tính một nửa, từ Độc lập tính đủ. Mặc định theo tên hạng mục; đổi ở đây áp cho hồ sơ/nhóm này.</small>`
        +`<div class="fl-class-list">${ctx.categories.map((item,index)=>{const cls=ctx.classOf(item.name),changed=cls!==GOALS.livingClassOf(item.name,{},ctx.wantDefaults);
          return `<div class="fl-class-row ${cls}"><span class="fl-class-name"><b>${esc(item.name)}</b><small class="goal-muted">${perMonth(item.amount)}${changed?' · đã đổi':''}</small></span><div class="goal-seg">${[['need','Thiết yếu'],['want','Hưởng thụ']].map(([value,label])=>`<button type="button" class="goal-seg-btn ${cls===value?'active':''}" data-fl-class="${index}" data-value="${value}">${label}</button>`).join('')}</div></div>`}).join('')}</div>`
        +`<p class="goal-note">Thiết yếu <b>${perMonth(costs.need)}</b> · hưởng thụ <b>${perMonth(costs.want)}</b>.</p></div>`;
    // --- Khoản mơ ước (mức Tự do, Tuyệt đối) ---
    const extraRows=(key,placeholder)=>{const list=lifestyle[key]||[];return `<div class="runway-rise-list">${list.map((item,index)=>`<div class="runway-rise-row fl-extra-row"><input type="text" maxlength="80" data-fl-extra="${key}" data-fl-extra-name="${index}" value="${esc(item.name||'')}" placeholder="${esc(placeholder)}"><input type="text" inputmode="numeric" autocomplete="off" data-fl-extra="${key}" data-fl-extra-amount="${index}" value="${moneyField(item.amount)}" placeholder="số tiền, vd. 5.000.000"><select data-fl-extra="${key}" data-fl-extra-per="${index}" aria-label="Mỗi tháng hay mỗi năm"><option value="month" ${item.per!=='year'?'selected':''}>đ/tháng</option><option value="year" ${item.per==='year'?'selected':''}>đ/năm</option></select><button type="button" class="chart-btn" data-runway-action="fl-${key}-remove:${index}" title="Bỏ khoản này"><i data-lucide="x"></i></button></div>`).join('')}${list.length<15?`<button type="button" class="chart-btn" data-runway-action="fl-${key}-add"><i data-lucide="plus"></i> Thêm khoản</button>`:''}</div>`};
    const level=key=>costs.levels.find(item=>item.key===key);
    const freedomPanel=`<div class="runway-field"><label>Khoản mơ ước của mức Tự do <small class="goal-muted">(giá hôm nay)</small></label><small class="goal-muted">Những thứ muốn có thêm ngoài mức sống hiện nay, vd. du lịch nước ngoài mỗi năm, ăn ngoài nhiều hơn, đổi xe định kỳ. Khoản theo năm được chia 12.</small>${extraRows('freedom','vd. Du lịch nước ngoài mỗi năm')}${base>0?`<p class="goal-note">Mức Tự do = Độc lập ${perMonth(level('independence').cost)} + mơ ước ${perMonth(costs.extras.freedom)} = <b>${perMonth(level('freedom').cost)}</b>.</p>`:''}</div>`;
    const absolutePanel=`<div class="runway-field"><label>Khoản mơ ước lớn của mức Tuyệt đối <small class="goal-muted">(giá hôm nay)</small></label><small class="goal-muted">Thêm nữa trên mức Tự do: sống như mong muốn, vd. nhà nghỉ dưỡng, xe sang, du lịch hạng thương gia, làm từ thiện đều đặn. Khoản theo năm được chia 12.</small>${extraRows('absolute','vd. Nhà nghỉ dưỡng, xe sang')}${base>0?`<p class="goal-note">Mức Tuyệt đối = Tự do ${perMonth(level('freedom').cost)} + mơ ước lớn ${perMonth(costs.extras.absolute)} = <b>${perMonth(level('absolute').cost)}</b>.</p>`:''}</div>`;
    const panels=[
      ['class','scale','Thiết yếu / hưởng thụ',base>0?`thiết yếu ${moneyC(Math.round(costs.need))} · hưởng thụ ${moneyC(Math.round(costs.want))}`:'',classPanel],
      ['freedom','plane','Khoản mơ ước · Tự do',costs.extras.freedom>0.5?`+${perMonth(costs.extras.freedom)}`:'',freedomPanel],
      ['absolute','gem','Khoản mơ ước lớn · Tuyệt đối',costs.extras.absolute>0.5?`+${perMonth(costs.extras.absolute)}`:'',absolutePanel]
    ];
    const open=panels.find(panel=>panel[0]===state.runwayLevelPanel);
    const chips=`<div class="runway-chips" role="group" aria-label="Điều chỉnh các mức">${panels.map(([key,icon,label,summary])=>`<button type="button" class="runway-chip${summary?' on':''}${open?.[0]===key?' open':''}" data-fl-panel="${key}" aria-expanded="${open?.[0]===key}"><i data-lucide="${icon}"></i><span><b>${label}</b>${summary?`<small>${summary}</small>`:''}</span><i data-lucide="${open?.[0]===key?'chevron-up':'chevron-down'}" class="runway-chip-caret"></i></button>`).join('')}</div>`;
    const save=!ctx.draft.dirty?'':ctx.canEdit?`<div class="goal-actions runway-save"><span class="goal-muted">Có thay đổi chưa lưu</span><button type="button" class="btn-save" data-runway-action="save-plan">Lưu</button><button type="button" class="btn-cancel" data-runway-action="reset-plan">Hoàn tác</button></div>`
      :'<p class="goal-muted">Bạn thử thay đổi được; chỉ người quản lý hồ sơ/nhóm này mới lưu.</p>';
    return `<div class="report-chart-card runway-levels"><div class="report-card-heading"><div><h3>Các mức tự do tài chính</h3><p>Chọn mức sống muốn xem: số tháng sống được, mốc dài hạn, tạm tính BHXH, kịch bản về hưu và dòng thời gian bên dưới đều tính theo chi phí của mức đó (giá hôm nay). Số tháng tính trên ${esc(tierShort)} (đổi ở ô “Tính trên”).</p></div></div>`
      +`<div class="fl-levels" role="radiogroup" aria-label="Mức tự do tài chính">${rows}</div><div class="runway-adjust"><span class="runway-adjust-label">Điều chỉnh</span>${chips}</div>${open?`<div class="runway-panel">${open[4]}</div>`:''}${save}</div>`;
  }
  function runwayTargetHtml(ctx){
    const target=ctx.target,editing=Boolean(state.runwayEditing&&ctx.canEdit);
    const select=`<label class="runway-tier"><span>Tính trên</span><select id="runwayTier">${Object.entries(RUNWAY_TIER_LABELS).map(([key,label])=>`<option value="${key}" ${key===ctx.tier?'selected':''}>${esc(label)}</option>`).join('')}</select></label>`;
    let body;
    if(editing)body=`<div class="runway-target-form"><label>Mốc số tháng<input id="runwayTargetMonths" type="number" min="0.1" max="600" step="0.1" value="${target?.months??''}" placeholder="vd. 480"></label><button type="button" class="btn-save" data-runway-action="save">Lưu</button>${target?'<button type="button" class="btn-cancel" data-runway-action="remove">Bỏ mốc</button>':''}<button type="button" class="btn-cancel" data-runway-action="cancel">Hủy</button></div><p class="goal-muted">Lưu cùng nhóm tài sản đang chọn ở ô "Tính trên" và mức ${esc(ctx.levelInfo.label)} đang chọn ở thẻ Các mức tự do tài chính. Mỗi hồ sơ/nhóm một mốc; ai xem được hồ sơ/nhóm này đều thấy.</p>`;
    else if(target){
      const pct=ctx.current===null?null:Math.max(0,Math.min(ctx.current/target.months,1)),left=ctx.current===null?null:Math.max(target.months-ctx.current,0);
      const note=left===null?'Chưa tính được vì chưa có chi phí sinh hoạt trong các tháng gần đây.':left<0.05?'Đã đạt mốc.':`Còn thiếu ${goalMonthsText(left)} ≈ ${moneyC(Math.round(left*ctx.living))} theo ${runwayCostName(ctx)} ${moneyC(Math.round(ctx.living))}/tháng${ctx.livingSpan?` (${ctx.livingSpan})`:''}.`;
      body=`<div class="runway-target-line"><b>${ctx.current===null?'—':goalMonthsText(ctx.current)}</b><span>/ ${goalMonthsText(target.months)}</span><span class="goal-pct">${pct===null?'—':`${Math.round(pct*100)}%`}</span></div>`
        +`<div class="goal-bar"><i style="width:${(pct||0)*100}%;background:${EXPENSE_COLORS[0]}"></i></div><p class="goal-muted">${note}${target.tier!==ctx.tier?` Mốc được đặt theo ${esc(RUNWAY_TIER_LABELS[target.tier]||target.tier)}.`:''}${(target.level||GOALS.LIFESTYLE_DEFAULT)!==ctx.level?` Mốc được đặt theo mức ${esc(RUNWAY_LEVEL[target.level||GOALS.LIFESTYLE_DEFAULT].label)}.`:''}</p>`;
    }
    else body=`<p class="goal-muted">${ctx.canEdit?'Chưa đặt mốc (vd. 480 tháng ≈ 40 năm). Đặt để xem đã đạt bao nhiêu % và có vạch mốc trên dòng thời gian.':'Hồ sơ/nhóm này chưa có mốc dài hạn.'}</p>`;
    return `<div class="report-chart-card runway-target"><div class="report-card-heading"><div><h3>Mốc dài hạn</h3><p>Số tháng sống được muốn đạt. Chỉ để theo dõi, không phải mục tiêu góp tiền.</p></div>${ctx.canEdit&&!editing?`<button type="button" class="chart-btn" data-runway-action="edit">${target?'Sửa mốc':'Đặt mốc'}</button>`:''}</div>`
      +`<div class="runway-target-top">${select}</div>${body}</div>`;
  }
  // Mốc dài hạn rơi vào tháng nào và lúc đó mỗi người (đã nhập ngày sinh ở BHXH) bao nhiêu tuổi: "mốc tới 03/2058 (Bích 65, Giang 62 tuổi)".
  function runwayTargetEndText(ctx){
    if(!ctx.target?.months)return '';
    const month=goalAddMonths(ctx.today,Math.round(ctx.target.months)).slice(0,7),ages=ctx.people.filter(person=>person.birth).map(person=>`${esc(person.label)} ${GOALS.ageAtMonth(person.birth,month)}`);
    return `mốc tới ${monthText(month)}${ages.length?` (${ages.join(', ')} tuổi)`:''}`;
  }
  // Thẻ "Kịch bản về hưu": nghỉ làm từ tháng nào, lãi thực sau khi nghỉ, cộng mục tiêu nào khi đạt, chi phí về già giảm từ khi nào (bớt hạng mục nào); kết quả ngay bên dưới.
  // Thẻ "Kịch bản về hưu": phần chính (tháng nghỉ, lãi thực) và kết quả luôn hiện; điều chỉnh là các nút mở khung (state.runwayPanel).
  function runwayScenarioHtml(ctx,scenario,result){
    const draft=ctx.draft,retire=draft.retire||{},rate=Number(retire.realRate)||0,todayMonth=ctx.today.slice(0,7),retireText=retire.month?monthText(scenario.startMonth||retire.month):'lúc nghỉ';
    const core=`<div class="runway-scenario-grid">
        <div class="runway-field"><label for="runwayRetireMonth">Nghỉ làm từ</label><div class="runway-month-row"><input type="month" id="runwayRetireMonth" data-runway-input="retire" min="${todayMonth}" value="${esc(retire.month||'')}"><div class="goal-seg runway-quick" role="group" aria-label="Chọn nhanh">${[3,5,10].map(years=>{const month=monthPlus(ctx.today,years*12);return `<button type="button" class="goal-seg-btn ${retire.month===month?'active':''}" data-runway-retire-in="${years*12}" title="Nghỉ từ ${monthText(month)}">${years} năm</button>`}).join('')}</div></div><small class="goal-muted">Trước đó thu nhập lo chi phí, tài sản giữ nguyên (giá hôm nay).</small></div>
        <div class="runway-field"><label>Lãi đầu tư vượt lạm phát sau khi nghỉ <small class="goal-muted">(lãi thực)</small></label><div class="goal-seg">${RUNWAY_RATES.map(([value,label])=>`<button type="button" class="goal-seg-btn ${value===rate?'active':''}" data-runway-rate="${value}" title="${esc(runwayRateTip(value,ctx.inflation))}">${label}</button>`).join('')}</div><small class="goal-muted">${esc(runwayRateTip(rate,ctx.inflation))}</small></div>
      </div>${runwayPeopleHtml(ctx,scenario)}`;
    // --- Tiền các mục tiêu khi nghỉ: mỗi mục tiêu một vai trò ---
    const goalPlan=scenario.goalPlan,rows=goalPlan?.rows||[],live=rows.filter(row=>row.role==='live'),spendRows=rows.filter(row=>row.role==='spend');
    const linkNames=row=>row.links.filter(link=>!link.missing&&GOALS.inRunwayTier(link.group,ctx.tier)).map(link=>esc(link.name)).join(', ');
    const basisText=(row,basis,monthly)=>basis==='monthly'?`mức góp ${moneyC(Math.round(monthly))}/tháng`:basis==='deadline'?`góp đều ${moneyC(Math.round(row.remaining))} còn thiếu tới hạn ${monthText(row.deadline)}, ≈ ${moneyC(Math.round(monthly))}/tháng`:'';
    const goalEffect=row=>{
      if(row.role==='spend')return row.current>0.5?`Trừ <b>${moneyC(Math.round(row.current))}</b> đang có (${linkNames(row)}) khỏi tài sản lúc nghỉ; phần góp thêm cũng chi cho mục tiêu.`:'Không có tài sản gắn trong nhóm đang tính: không trừ gì.';
      if(row.role!=='live')return `Chưa chọn: giữ ${moneyC(Math.round(row.current))} đang có trong tài sản, không cộng phần sẽ góp.`;
      const have=`Giữ ${moneyC(Math.round(row.current))} đang có`;
      if(row.basis==='done')return `${have} (đã đủ mục tiêu).`;
      if(!retire.month)return `${have}; chọn tháng nghỉ làm để tính phần sẽ góp tới lúc nghỉ.`;
      if(row.basis==='none')return `${have}; mục tiêu chưa có mức góp hằng tháng hay hạn nên không cộng phần sẽ góp.`;
      if(row.basis==='full')return `${have} + góp đủ <b>${moneyC(Math.round(row.future))}</b> còn thiếu trước ${retireText} (cần ≈ ${moneyC(Math.round(row.needMonthly))}/tháng từ nay).`;
      return `${have} + góp tới ${retireText} ≈ <b>${moneyC(Math.round(row.future))}</b> (${basisText(row,row.basis,row.monthly)})${row.future<row.remaining-0.5?`; còn ${moneyC(Math.round(row.remaining-row.future))} chưa góp kịp trước khi nghỉ`:''}.`;
    };
    // Lựa chọn "theo kế hoạch / góp đủ trước khi nghỉ" chỉ hiện khi kế hoạch chưa đủ tới lúc nghỉ.
    const basisChoice=row=>row.role!=='live'||!retire.month||row.planBasis==='done'||(!row.full&&row.planFuture>=row.remaining-0.5)?''
      :`<div class="runway-basis-choice"><label><input type="radio" name="goalBasis${row.id}" data-goal-basis="${row.id}" value="plan" ${row.full?'':'checked'}><span>Theo kế hoạch: ${row.planBasis==='none'?'không cộng (chưa có mức góp hay hạn)':`≈ ${moneyC(Math.round(row.planFuture))}`}</span></label><label><input type="radio" name="goalBasis${row.id}" data-goal-basis="${row.id}" value="full" ${row.full?'checked':''}><span>Góp đủ trước khi nghỉ: ${moneyC(Math.round(row.remaining))} (cần ≈ ${moneyC(Math.round(row.needMonthly))}/tháng)</span></label></div>`;
    const goalsPanel=scenario.goalList===undefined?'<p class="goal-muted">Đang tải mục tiêu…</p>':!rows.length?'<p class="goal-muted">Không có mục tiêu tiết kiệm nào đang theo đuổi.</p>'
      :`<div class="runway-field"><label>Tiền các mục tiêu khi nghỉ</label><small class="goal-muted">Mỗi mục tiêu: tiền của nó <b>dùng để sống</b> khi nghỉ (giữ số đang có + phần sẽ góp tới lúc nghỉ theo kế hoạch của mục tiêu), hay sẽ <b>chi cho mục tiêu</b> (mua nhà…: trừ số đang có). Bấm lại nút đang chọn để bỏ chọn.</small>
        <div class="runway-goal-list">${rows.map(row=>`<div class="runway-goal-row ${row.role||'unset'}"><div class="runway-goal-head"><span><b>${esc(row.name)}</b>${row.owner?` <small class="goal-muted">· ${esc(row.owner)}</small>`:''}${row.deadline?` <small class="goal-muted">· hạn ${monthText(row.deadline)}</small>`:''}</span><div class="goal-seg runway-role">${[['live','Dùng để sống'],['spend','Chi cho mục tiêu']].map(([role,label])=>`<button type="button" class="goal-seg-btn ${row.role===role?'active':''}" data-goal-role="${row.id}" data-role="${role}">${label}</button>`).join('')}</div></div><p class="runway-goal-effect">${goalEffect(row)}</p>${basisChoice(row)}</div>`).join('')}</div></div>`;
    // --- Chi phí phát sinh / thu nhập thụ động khi nghỉ ---
    const amountRows=(list,kind,placeholder)=>`<div class="runway-rise-list">${list.map((item,index)=>`<div class="runway-rise-row"><input type="text" maxlength="80" data-runway-item="${kind}" data-runway-item-name="${index}" value="${esc(item.name||'')}" placeholder="${esc(placeholder)}"><input type="text" inputmode="numeric" autocomplete="off" data-runway-item="${kind}" data-runway-item-monthly="${index}" value="${moneyField(item.monthly)}" placeholder="đ/tháng"><button type="button" class="chart-btn" data-runway-action="${kind}-remove:${index}" title="Bỏ khoản này"><i data-lucide="x"></i></button></div>`).join('')}${list.length<10?`<button type="button" class="chart-btn" data-runway-action="${kind}-add"><i data-lucide="plus"></i> Thêm khoản</button>`:''}</div>`;
    const rises=retire.costRise||[],riseTotal=rises.reduce((total,item)=>total+(Number(item.monthly)||0),0);
    const incomes=retire.passiveIncome||[],incomeTotal=incomes.reduce((total,item)=>total+(Number(item.monthly)||0),0);
    const risePanel=`<div class="runway-field"><label>Chi phí phát sinh khi nghỉ làm <small class="goal-muted">(từ tháng nghỉ, giá hôm nay)</small></label><small class="goal-muted">Khoản mới phải tự trả khi không còn đi làm, vd. bảo hiểm sức khỏe công ty đang cấp.</small>${amountRows(rises,'rise','vd. Bảo hiểm sức khỏe tự mua')}${riseTotal>0?`<p class="goal-note">Từ ${retireText} chi phí tăng thêm <b>${moneyC(Math.round(riseTotal))}/tháng</b>.</p>`:''}</div>`;
    const incomePanel=`<div class="runway-field"><label>Thu nhập thụ động khi nghỉ làm <small class="goal-muted">(từ tháng nghỉ, giá hôm nay)</small></label><small class="goal-muted">Khoản thu đều đặn không cần đi làm, vd. tiền cho thuê nhà. Không nhập lãi tiết kiệm / cổ tức của tài sản đang có: phần đó đã nằm trong "lãi thực" ở trên (nhập nữa là tính hai lần).</small>${amountRows(incomes,'income','vd. Cho thuê nhà')}${incomeTotal>0?`<p class="goal-note">Từ ${retireText} có thêm <b>${moneyC(Math.round(incomeTotal))}/tháng</b>, trừ vào số phải rút từ tài sản.</p>`:''}</div>`;
    // --- Chi phí thay đổi theo thời gian (áp cho mọi phép tính trên trang) ---
    const children=draft.children||[],ages=[6,11,15,18,22,25];
    const childRows=`<div class="runway-children">${children.map((child,index)=>`<div class="runway-child-row"><span>Con</span><input type="text" maxlength="40" data-child-field="name" data-child="${index}" value="${esc(child.name||'')}" placeholder="Tên"><span>sinh</span><input type="month" data-child-field="birth" data-child="${index}" value="${esc(child.birth||'')}"><button type="button" class="chart-btn" data-runway-action="child-remove:${index}" title="Bỏ"><i data-lucide="x"></i></button></div>`).join('')}<button type="button" class="chart-btn" data-runway-action="child-add"><i data-lucide="plus"></i> Thêm con (để đặt mốc theo tuổi)</button></div>`;
    const catNames=ctx.categories.map(item=>item.name);
    const anchorOptions=change=>{
      const opts=[['month','Tháng cụ thể']];
      for(const child of children.filter(item=>item.name&&item.birth)){
        const list=[...new Set([...ages,...(change.at?.child===child.name&&Number.isInteger(change.at.age)?[change.at.age]:[])])].sort((x,y)=>x-y);
        for(const age of list)opts.push([`child|${child.name}|${age}`,`Khi ${child.name} ${age} tuổi (${monthText(GOALS.resolveCostAt({child:child.name,age},children))})`]);
      }
      const value=change.at?.child!==undefined?`child|${change.at.child}|${change.at.age}`:'month';
      if(!opts.some(([key])=>key===value))opts.push([value,`Khi ${change.at.child} ${change.at.age} tuổi (chưa có ngày sinh)`]);
      return opts.map(([key,label])=>`<option value="${esc(key)}" ${key===value?'selected':''}>${esc(label)}</option>`).join('');
    };
    const changeRows=`<div class="runway-change-list">${ctx.changes.map(change=>`<div class="runway-change-row">
        <select data-cc-field="category" data-cc="${change.index}">${[...new Set([...catNames,change.category])].map(name=>`<option value="${esc(name)}" ${name===change.category?'selected':''}>${esc(name)}${catNames.includes(name)?` · ${moneyC(Math.round(ctx.categories.find(item=>item.name===name).amount))}/tháng`:''}</option>`).join('')}</select>
        <select data-cc-field="mode" data-cc="${change.index}"><option value="end" ${change.mode!=='pct'?'selected':''}>Hết hẳn</option><option value="pct" ${change.mode==='pct'?'selected':''}>Giảm %</option></select>
        ${change.mode==='pct'?`<span class="runway-pct"><input type="number" min="1" max="99" step="1" data-cc-field="pct" data-cc="${change.index}" value="${Number(change.pct)||''}">%</span>`:''}
        <span class="runway-change-from">từ <select data-cc-field="anchor" data-cc="${change.index}">${anchorOptions(change)}</select>${change.at?.child===undefined?`<input type="month" data-cc-field="month" data-cc="${change.index}" min="${todayMonth}" value="${esc(change.at?.month||'')}">`:''}</span>
        <em>${change.month?(change.less>0.5?`−${moneyC(Math.round(change.less))}/tháng từ ${monthText(change.month)}${change.weight>0&&change.weight<1?` (${Math.round(change.weight*100)}% hạng mục trong mức ${esc(ctx.levelInfo.short)})`:''}`:change.amount>0.5&&change.weight===0?`hưởng thụ: không có trong mức ${esc(ctx.levelInfo.short)}`:'6 tháng qua không chi hạng mục này'):'chưa có mốc'}</em>
        <button type="button" class="chart-btn" data-runway-action="cc-remove:${change.index}" title="Bỏ dòng này"><i data-lucide="x"></i></button></div>`).join('')}
      ${catNames.length?`<button type="button" class="chart-btn" data-runway-action="cc-add"><i data-lucide="plus"></i> Thêm hạng mục</button>`:'<p class="goal-muted">Chưa có chi phí sinh hoạt trong các tháng gần đây.</p>'}</div>`;
    const costsPanel=`<div class="runway-field"><label>Chi phí thay đổi theo thời gian <small class="goal-muted">(áp cho mọi phép tính trên trang)</small></label><small class="goal-muted">Mỗi hạng mục sinh hoạt một mốc riêng: hết hẳn hoặc giảm một phần, trừ đúng trung bình 6 tháng của hạng mục${ctx.livingSpan?` (${ctx.livingSpan})`:''}. Mốc chọn theo tháng hoặc theo tuổi con.</small>${childRows}${changeRows}<p class="goal-note">${ctx.costEvents.length?runwayCostText(ctx).replace(/^c/,'C')+'.':'Chưa đặt: chi phí sinh hoạt giữ như hiện nay suốt quãng đời.'}</p></div>`;
    // --- Nút điều chỉnh ---
    const liveFuture=live.reduce((total,row)=>total+row.future,0),spendSum=spendRows.reduce((total,row)=>total+row.current,0);
    const goalSummary=[live.length?`${live.length} để sống${retire.month&&liveFuture>0.5?` +${moneyC(Math.round(liveFuture))}`:''}`:'',spendRows.length?`${spendRows.length} chi cho mục tiêu${spendSum>0.5?` −${moneyC(Math.round(spendSum))}`:''}`:''].filter(Boolean).join(' · ');
    const lowest=ctx.costEvents.length?ctx.costEvents.at(-1):null;
    const panels=[
      ['goals','target','Tiền các mục tiêu khi nghỉ',goalSummary,goalsPanel],
      ['rise','trending-up','Chi phí phát sinh',riseTotal>0?`+${moneyC(Math.round(riseTotal))}/tháng`:'',risePanel],
      ['income','hand-coins','Thu nhập thụ động',incomeTotal>0?`+${moneyC(Math.round(incomeTotal))}/tháng`:'',incomePanel],
      ['costs','trending-down','Chi phí thay đổi theo thời gian',lowest?`${ctx.costEvents.length} mốc · từ ${monthText(lowest.month)} còn ${moneyC(Math.round(lowest.cost))}/tháng`:'',costsPanel]
    ];
    const open=panels.find(panel=>panel[0]===state.runwayPanel);
    const chips=`<div class="runway-chips" role="group" aria-label="Điều chỉnh kịch bản">${panels.map(([key,icon,label,summary])=>`<button type="button" class="runway-chip${summary?' on':''}${open?.[0]===key?' open':''}" data-runway-panel="${key}" aria-expanded="${open?.[0]===key}"><i data-lucide="${summary?icon:'plus'}"></i><span><b>${label}</b>${summary?`<small>${summary}</small>`:''}</span><i data-lucide="${open?.[0]===key?'chevron-up':'chevron-down'}" class="runway-chip-caret"></i></button>`).join('')}</div>`;
    const panel=open?`<div class="runway-panel">${open[4]}</div>`:'';
    // --- Kết quả ---
    let out;
    if(!scenario.month)out='<p class="goal-muted">Chọn tháng nghỉ làm để xem tiền đủ tới khi nào.</p>';
    else if(scenario.loading)out='<p class="goal-muted">Đang tính lương hưu khi ngừng đóng BHXH…</p>';
    else if(!result)out='<p class="goal-muted">Chưa tính được vì chưa có chi phí sinh hoạt trong các tháng gần đây.</p>';
    else{
      const people=scenario.people||[],years=months=>`${(months/12).toLocaleString('vi-VN',{maximumFractionDigits:1})} năm`;
      const pensionText=!people.length?'Chưa có dữ liệu BHXH trong hồ sơ/nhóm này.':people.map(person=>{
        // Mỗi người ngừng đóng ở tháng nghỉ của riêng họ (hoặc đóng tới tuổi hưu nếu không nghỉ sớm).
        const own=(scenario.persons||[]).find(item=>String(item.id)===String(person.profileId)),stop=!own?`ngừng đóng ${monthText(scenario.month)}`:own.mode==='none'?'đóng tới tuổi hưu':`ngừng đóng ${monthText(own.stop)}`;
        return `${esc(person.label)} (${stop}): ${person.monthly>0?`${moneyC(Math.round(person.monthly))}/tháng từ ${monthOfDay(person.startDate)} (đóng ${spanText(person.atRetirement)}, hưởng ${Math.round((person.rate||0)*100)}%)`:esc(person.reason||'chưa đủ điều kiện hưởng')}`;
      }).join(' · ');
      const firstPension=Math.min(...people.filter(person=>person.monthly>0).map(person=>person.startIn));
      const empty=result.line.result.emptyAt,at=month=>monthOfDay(goalAddMonths(ctx.today,Math.floor(month)));
      const outcome=empty!==null?goalMetric('Kết quả',`Hết tiền ${at(empty)}`,`sau ${years(empty-scenario.startAt)} nghỉ làm${Number.isFinite(firstPension)&&empty<firstPension?` · trước khi nhận lương hưu ${years(firstPension-empty)}`:''}`,'neg')
        :goalMetric('Kết quả',ctx.target?`Đủ tới mốc ${goalMonthsText(ctx.target.months)}`:'Không hết tiền trong 60 năm tới',[result.leftAtEnd>0.5?`còn ${moneyC(Math.round(result.leftAtEnd))} (giá hôm nay)`:'',runwayTargetEndText(ctx)].filter(Boolean).join(' · '),'pos');
      const spendNames=spendRows.filter(row=>row.current>0.5).map(row=>esc(row.name)).join(', '),contributed=(result.contributed||0)+(scenario.goalPlan.lump||0);
      const metrics=[
        goalMetric('Tài sản lúc nghỉ (giá hôm nay)',moneyC(Math.round(scenario.assets-scenario.goalPlan.lump+contributed)),`hiện có ${moneyC(Math.round(ctx.assets))}${contributed>0.5?` + góp cho mục tiêu để sống ${moneyC(Math.round(contributed))}`:''}${scenario.goalPlan.spend>0.5?` − chi cho ${spendNames} ${moneyC(Math.round(scenario.goalPlan.spend))}`:''}`),
        outcome,
        ...(result.keep?[goalMetric(`Nếu không chi cho ${spendNames}`,result.keep.emptyAt!==null?`Hết tiền ${at(result.keep.emptyAt)}`:ctx.target?`Đủ tới mốc ${goalMonthsText(ctx.target.months)}`:'Không hết tiền trong 60 năm tới',result.keep.emptyAt===null&&result.keep.leftAtEnd>0.5?`còn ${moneyC(Math.round(result.keep.leftAtEnd))}`:`thêm ${moneyC(Math.round(scenario.goalPlan.spend))} để sống`,result.keep.emptyAt!==null?'neg':'pos')]:[]),
        ...(result.needed!==null?[goalMetric(`Cần có lúc nghỉ để đủ tới mốc ${goalMonthsText(ctx.target.months)}`,moneyC(Math.round(result.needed)),result.needed>scenario.assets+contributed-scenario.goalPlan.lump+0.5?`còn thiếu ${moneyC(Math.round(result.needed-(scenario.assets+contributed-scenario.goalPlan.lump)))}`:'đủ',result.needed>scenario.assets+contributed-scenario.goalPlan.lump+0.5?'neg':'pos')]:[])
      ];
      out=`<div class="report-metric-grid goal-pension-grid">${metrics.join('')}</div><p class="goal-note"><b>Lương hưu theo kịch bản:</b> ${pensionText}</p>`;
    }
    const save=!draft.dirty?'':ctx.canEdit?`<div class="goal-actions runway-save"><span class="goal-muted">Có thay đổi chưa lưu</span><button type="button" class="btn-save" data-runway-action="save-plan">Lưu kịch bản</button><button type="button" class="btn-cancel" data-runway-action="reset-plan">Hoàn tác</button></div>`
      :'<p class="goal-muted">Bạn thử thay đổi được; chỉ người quản lý hồ sơ/nhóm này mới lưu kịch bản.</p>';
    return `<div class="report-chart-card runway-scenario"><div class="report-card-heading"><div><h3>Kịch bản về hưu</h3><p>Nếu nghỉ làm từ một tháng trong tương lai: tiền đủ tới khi nào. Lương hưu mỗi người tính lại vì ngừng đóng BHXH từ lúc người đó nghỉ; đường "Nghỉ …" hiện trên dòng thời gian bên dưới.</p></div></div>${core}${out}<div class="runway-adjust"><span class="runway-adjust-label">Điều chỉnh</span>${chips}</div>${panel}${save}</div>`;
  }
  // Tạm tính nếu đóng đủ BHXH: chỉ để hoạch định, không vào số dư hay số tháng ở trên. Cùng giả định với dòng thời gian (giá hôm nay, không lãi, không thu nhập).
  function runwayPensionHtml(ctx){
    const head=`<div class="report-card-heading"><div><h3>Tạm tính nếu đóng đủ BHXH</h3><p>Chỉ để hoạch định: không cộng vào số dư hay số tháng ở trên. Gồm mọi người trong hồ sơ/nhóm này đã nhập BHXH (mỗi người nhập ở hồ sơ của mình), giả định đóng tới tuổi nghỉ hưu.</p></div></div><p class="runway-basis"><i data-lucide="layers"></i><span>Tính trên <b>${esc(RUNWAY_TIER_LABELS[ctx.tier])}</b>: đang có ${moneyC(Math.round(ctx.assets))}. Đổi ở ô "Tính trên" của thẻ Mốc dài hạn.</span></p>`;
    const wrap=inner=>`<div class="report-chart-card goal-pension">${head}${inner}</div>`;
    if(!ctx.people.length)return wrap(`<p class="goal-note">Chưa có dữ liệu BHXH (ngày sinh và các mốc lương đóng) trong hồ sơ/nhóm này. Nhập ở mục Bảo hiểm › BHXH để xem lương hưu ước tính giúp được bao nhiêu.</p>`);
    const people=`<ul class="goal-pension-people">${ctx.people.map(person=>`<li><b>${esc(person.label||'Bạn')}</b>: ${person.monthly>0?`lương hưu ước tính <b>${moneyC(person.monthly)}/tháng</b> từ ${monthOfDay(person.startDate)}${person.eligibleNow?' (đang đủ điều kiện)':` (còn ${spanText(person.until)})`}`:`chưa đủ điều kiện hưởng: ${esc(person.reason||'')}`} · đã đóng ${spanText(person.paid)}${person.minYears?` / tối thiểu ${person.minYears} năm`:''}${person.monthly>0?` · đóng tiếp đến tuổi nghỉ hưu: ${spanText(person.atRetirement)}, hưởng ${Math.round((person.rate||0)*100)}%`:''}</li>`).join('')}</ul>`;
    const costNote=ctx.costEvents.length?runwayCostText(ctx):`${runwayCostName(ctx)} giữ nguyên${ctx.living?` (${moneyC(Math.round(ctx.living))}/tháng)`:''}`;
    const caveat=`<p class="goal-muted">Lương hưu chỉ có nếu đóng đủ số năm tối thiểu và đóng tiếp đến tuổi nghỉ hưu (nghỉ sớm thì xem thẻ Kịch bản về hưu). Tính theo giá hôm nay, từ các mốc lương đóng đã nhập ở trang BHXH (kể cả mốc tăng lương tương lai bạn nhập), không tự giả định tăng lương; ${costNote}; số dư không tính lãi.</p>`;
    const calc=GOALS.runwayWithPensions({assets:ctx.assets,livingCost:ctx.living,pensions:ctx.people,targetMonths:ctx.target?.months||0,costSteps:ctx.costSteps});
    if(!calc)return wrap(`${people}<p class="goal-note">Chưa tính được vì chưa có chi phí sinh hoạt trong các tháng gần đây.</p>${caveat}`);
    const without=GOALS.runwayWithPensions({assets:ctx.assets,livingCost:ctx.living,costSteps:ctx.costSteps}).months,forever=calc.months===Infinity,monthsValue=value=>Number.isFinite(value)?goalMonthsText(value):'—';
    const firstStart=ctx.people.filter(person=>person.monthly>0).sort((a,b)=>a.startIn-b.startIn)[0];
    // Không lặp lại số thực tế (số tháng sống được ở trên): chỉ hiện điều BHXH làm thay đổi.
    const streams=ctx.people.filter(person=>person.monthly>0),total=streams.reduce((sum,person)=>sum+person.monthly,0),last=streams.slice().sort((a,b)=>b.startIn-a.startIn)[0];
    const costLater=last?GOALS.costAt(ctx.living,ctx.costSteps,last.startIn):ctx.living;
    const bridge=firstStart&&firstStart.startIn>0?GOALS.drawdownNeeded({livingCost:ctx.living,costSteps:ctx.costSteps,startAt:0,endAt:firstStart.startIn}):null;
    const gain=forever?`<div class="goal-alert info"><i data-lucide="sunrise"></i><span>Số dư hiện có đủ dùng tới khi nhận lương hưu; từ khoảng ${monthOfDay(goalAddMonths(ctx.today,calc.coveredFrom))} lương hưu đủ trang trải chi phí sinh hoạt.</span></div>`
      :firstStart&&calc.months-without<0.05?`<div class="goal-alert info"><i data-lucide="info"></i><span>Số dư hiện có hết trước khi bắt đầu nhận lương hưu (${monthOfDay(firstStart.startDate)}), nên BHXH chưa kéo dài số tháng sống được. Muốn lương hưu đỡ được phần sau thì số dư phải đủ chi tới ${monthOfDay(firstStart.startDate)} (ô bên trên).</span></div>`:'';
    const metrics=[];
    if(total>0)metrics.push(goalMetric('Lương hưu bù chi phí',`${Math.round(Math.min(total/costLater,1)*100)}%`,`${streams.length>1?'tổng ':''}${moneyC(Math.round(total))}/tháng khi đã nhận (từ ${monthOfDay(last.startDate)}) · ${total>=costLater-0.5?'đủ chi phí':`phần còn lại ${moneyC(Math.round(costLater-total))}/tháng phải lấy từ tài sản`}`,total>=costLater-0.5?'pos':''));
    if(bridge!==null)metrics.push(goalMetric(`Cần có để chi tới lúc nhận lương hưu (${monthOfDay(firstStart.startDate)})`,moneyC(Math.round(bridge)),bridge>ctx.assets+0.5?`đang có ${moneyC(Math.round(ctx.assets))} · thiếu ${moneyC(Math.round(bridge-ctx.assets))}`:'số dư hiện có đủ',bridge>ctx.assets+0.5?'neg':'pos'));
    if(forever||calc.months-without>=0.05)metrics.push(goalMetric('Sống được nếu tính BHXH',forever?'Lâu dài':monthsValue(calc.months),forever?`thực tế (không tính BHXH): ${monthsValue(without)}`:`thêm ${goalMonthsText(calc.months-without)} so với thực tế`,'pos'));
    if(ctx.target)metrics.push(
      goalMetric(`Cần có để đủ ${goalMonthsText(ctx.target.months)}`,moneyC(Math.round(calc.needed)),`không tính BHXH: ${moneyC(Math.round(calc.neededWithout))}`),
      goalMetric('Còn thiếu (tạm tính)',moneyC(Math.max(Math.round(calc.needed-ctx.assets),0)),`không tính BHXH: ${moneyC(Math.max(Math.round(calc.neededWithout-ctx.assets),0))} · đang có ${moneyC(Math.round(ctx.assets))}`));
    return wrap(`${people}<div class="report-metric-grid goal-pension-grid">${metrics.join('')}</div>${gain}${caveat}`);
  }
  // Dòng thời gian số dư: chỉ số dư hiện có (nghỉ từ hôm nay) → + BHXH nếu đóng đủ → kịch bản "Nghỉ MM/YYYY". Chi phí theo mốc giảm (nếu có), giá hôm nay.
  // Màu theo thứ tự cố định của bảng màu đã kiểm (EXPENSE_COLORS).
  function runwayTimelineData(ctx,scenario){
    const living=ctx.living;if(!(living>0))return null;
    const assets=ctx.assets,costSteps=ctx.costSteps,streams=ctx.people.filter(person=>person.monthly>0).map(person=>({label:person.label,monthly:person.monthly,startIn:person.startIn,startDate:person.startDate}));
    const lines=[{label:'Chỉ số dư hiện có',assets,living,pensions:[],color:EXPENSE_COLORS[0]}];
    // Đường BHXH nét đứt: là số tạm tính, và khi trùng đường trên (hết tiền trước khi nhận lương hưu) vẫn thấy được cả hai.
    if(streams.length)lines.push({label:'+ BHXH (nếu đóng đủ)',assets,living,pensions:streams,color:EXPENSE_COLORS[1],dashed:true,pension:true});
    let plan=null;
    if(scenario.month&&!scenario.loading){
      // Đường Nghỉ: lương hưu theo tháng ngừng đóng của từng người, thu nhập thụ động, và thu nhập của người còn đi làm (work, có hạn endIn).
      const stopped=[...(scenario.people||[]).filter(person=>person.monthly>0).map(person=>({label:person.label,monthly:person.monthly,startIn:person.startIn,startDate:person.startDate})),...(scenario.passive||[]),...(scenario.incomes||[])];
      const label=runwaySameMonth(scenario)?`Nghỉ ${monthText(scenario.persons?.[0]?.stop||scenario.month)}`:`Nghỉ ${scenario.persons.map(person=>`${person.label} ${monthText(person.stop)}`).join(', ')}`;
      plan={label,persons:scenario.persons||[],sameMonth:runwaySameMonth(scenario),assets:scenario.assets,living,pensions:stopped,startAt:scenario.startAt,realRate:scenario.realRate,costSteps:scenario.costSteps,rise:scenario.rise||0,contributions:scenario.contributions,color:EXPENSE_COLORS[2],scenario:true};
      // Vạch "Nghỉ làm": mỗi tháng có người nghỉ một vạch (người không nghỉ sớm thì đã có mốc lương hưu); vạch đầu là lúc bắt đầu rút tài sản.
      const groups=new Map([[plan.startAt,[]]]);for(const person of plan.persons)if(person.mode!=='none')groups.set(person.at,[...(groups.get(person.at)||[]),person.label]);
      plan.retireMarks=[...groups].sort((a,b)=>a[0]-b[0]).map(([at,names])=>({at,names}));
      lines.push(plan);
    }
    // Mốc lương hưu mỗi người: mức "nếu đóng đủ" (đường BHXH) và mức của đường Nghỉ (ngừng đóng lúc nghỉ, thường thấp hơn) — hai đường dùng hai mức khác nhau.
    const pensionMarks=new Map(),planPeople=plan?plan.pensions.filter(item=>!item.passive&&!item.work):[];
    const markOf=item=>{const key=`${item.label}|${Math.round(item.startIn)}`;if(!pensionMarks.has(key))pensionMarks.set(key,{label:item.label,startIn:item.startIn,startDate:item.startDate,full:null,stop:null,stopNone:false});return pensionMarks.get(key)};
    streams.forEach(item=>{markOf(item).full=item.monthly});planPeople.forEach(item=>{markOf(item).stop=item.monthly});
    if(plan)pensionMarks.forEach(mark=>{mark.stopNone=mark.stop===null&&!planPeople.some(item=>item.label===mark.label)});
    // Trục thời gian: tới mốc dài hạn, lương hưu cuối cùng (+5 năm), người cuối cùng nghỉ (+5 năm), và luôn tới lúc đường hết tiền muộn nhất (+1 năm),
    // kể cả khi đã qua mốc dài hạn (vùng sau mốc tô nền khác). Đường không hết tiền trong 60 năm thì không kéo trục; tối đa 60 năm.
    const target=Number(ctx.target?.months)||0,lastStart=Math.max(0,...streams.map(stream=>stream.startIn));
    let horizon=720;
    const run=()=>{for(const line of lines)line.result=GOALS.drawdown({assets:line.assets,livingCost:line.living,pensions:line.pensions,horizon,costSteps:line.costSteps||costSteps,startAt:line.startAt||0,realRate:line.realRate||0,contributions:line.contributions||[]})};
    run();
    const latest=Math.max(0,...lines.map(line=>line.result.emptyAt??0));
    horizon=Math.min(720,Math.max(24,Math.ceil(target),Math.ceil(latest)+12,...lines.map(line=>(line.startAt||0)+Math.ceil(Math.max(line.assets,0)/line.living)+12),streams.length?lastStart+60:0,plan?Math.max(plan.startAt,scenario.endAt||0)+60:0));
    run();
    // Kết quả kịch bản: còn bao nhiêu ở cuối trục (hoặc mốc dài hạn), cần có lúc nghỉ để đủ tới mốc dài hạn.
    let result=null;
    if(plan){
      const end=target>plan.startAt?target:horizon;
      // Nếu vẫn dùng tài sản đã dành cho việc khác (vd. không mua nhà): cùng kịch bản, cộng lại phần đó để so hai mốc.
      const keep=scenario.goalPlan.spend>0.5?GOALS.drawdown({assets:scenario.assetsKeep,livingCost:living,pensions:plan.pensions,horizon,costSteps:plan.costSteps,startAt:plan.startAt,realRate:plan.realRate,contributions:plan.contributions}):null;
      result={line:plan,horizon,leftAtEnd:GOALS.balanceAt(plan.result.points,end),contributed:plan.result.contributed||0,keep:keep&&{emptyAt:keep.emptyAt,leftAtEnd:GOALS.balanceAt(keep.points,end)},
        needed:target>plan.startAt?GOALS.drawdownNeeded({livingCost:living,pensions:plan.pensions,costSteps:plan.costSteps,startAt:plan.startAt,endAt:target,realRate:plan.realRate}):null};
    }
    return {lines,horizon,target,streams,pensionMarks:[...pensionMarks.values()],living,plan,result,costSteps,costEvents:ctx.costEvents};
  }
  function runwayTimelineHtml(ctx,data){
    if(!data)return '';
    const at=month=>monthOfDay(goalAddMonths(ctx.today,Math.floor(month)));
    const rows=new Map(),add=(month,label)=>{if(month>data.horizon)return;const key=Math.round(month*100)/100;rows.set(key,[...(rows.get(key)||[]),label])};
    // Mốc năm cố định chỉ giữ khi còn ít nhất một đường có tiền; mốc sự kiện (nghỉ làm, giảm chi phí, lương hưu, hết tiền, mốc dài hạn) luôn giữ.
    const anyLeft=month=>data.lines.some(line=>line.result.emptyAt===null||month<line.result.emptyAt-0.01);
    [0,12,36,60,120,240,360,480,600].forEach(month=>{if(month===0||anyLeft(month))add(month,month===0?'Hôm nay':`Sau ${month/12} năm`)});
    const plan=data.plan,planName=plan?`đường ${esc(plan.label)}`:'',sum=list=>list.reduce((total,item)=>total+item.monthly,0);
    const planPassive=plan?sum(plan.pensions.filter(item=>item.passive)):0,planCost=month=>GOALS.costAt(data.living,plan.costSteps,month+0.01);
    const moneyR=value=>moneyC(Math.round(value)),years=months=>`${(months/12).toLocaleString('vi-VN',{maximumFractionDigits:1})} năm`;
    // Đường Nghỉ chi nhiều hơn các đường kia: cộng chi phí phát sinh từ tháng nghỉ; ghi rõ ở từng mốc để khỏi tưởng chart bỏ sót.
    const planRiseNote=month=>plan&&plan.rise>0&&month>=plan.startAt?` · ${planName}: ${moneyR(planCost(month))}/tháng gồm phát sinh`:'';
    const retireWho=mark=>mark.names.length&&!plan.sameMonth?`${mark.names.map(esc).join(', ')} nghỉ làm`:'Nghỉ làm';
    if(plan)for(const mark of plan.retireMarks)if(mark.at>0)add(mark.at,`${retireWho(mark)} (kịch bản)${mark.at===plan.startAt?`${plan.rise>0?` · chi phí ${moneyR(planCost(plan.startAt))}/tháng gồm phát sinh ${moneyR(plan.rise)}`:''}${planPassive>0?` · thu nhập thụ động +${moneyR(planPassive)}/tháng`:''}`:''}`);
    for(const event of data.costEvents)add(event.at,`Chi phí còn ${moneyR(event.cost)}/tháng (${event.items.map(item=>`${esc(item.category)} ${item.mode==='pct'?`−${item.pct}%`:'hết'}`).join(', ')})${planRiseNote(event.at)}`);
    // Mỗi mốc lương hưu ghi cả mức của đường Nghỉ (ngừng đóng BHXH lúc nghỉ), vì đường đó không dùng mức "nếu đóng đủ".
    const planPension=mark=>!plan?'':mark.stop!==null?` · ${planName}: ${Math.abs(mark.stop-mark.full)<0.5?'cùng mức':`+${moneyR(mark.stop)}/tháng`}`:mark.stopNone?` · ${planName}: không có lương hưu`:'';
    data.pensionMarks.forEach(mark=>add(mark.startIn,mark.full!==null?`${esc(mark.label)} bắt đầu nhận lương hưu +${moneyR(mark.full)}/tháng (nếu đóng đủ)${planPension(mark)}`:`${esc(mark.label)} bắt đầu nhận lương hưu +${moneyR(mark.stop)}/tháng (${planName})`));
    // Các đường hết tiền cùng tháng gộp một dòng.
    const empties=new Map();data.lines.forEach(line=>{if(line.result.emptyAt===null)return;const key=Math.round(line.result.emptyAt*100)/100;empties.set(key,[...(empties.get(key)||[]),esc(line.label)])});
    empties.forEach((labels,month)=>add(month,`Hết tiền: ${labels.join(', ')}`));
    if(data.target)add(data.target,`Mốc dài hạn ${goalMonthsText(data.target)}`);
    // Mốc làm tròn 0,01 tháng: tới (hoặc qua) lúc hết tiền thì ghi "hết", không để sót vài trăm nghìn do làm tròn.
    // Lương hưu là tiền vào hằng tháng để trả chi phí, không cộng dồn vào số dư: khi số dư đã hết thì ghi còn thiếu bao nhiêu mỗi tháng.
    const pensionAt=(line,month)=>line.pensions.filter(item=>Math.round(item.startIn)<=month+0.01&&(item.endIn===undefined||month+0.01<item.endIn)).reduce((total,item)=>total+item.monthly,0);
    // Chi phí theo từng đường: đường Nghỉ có thêm chi phí phát sinh từ tháng nghỉ.
    const costOf=(line,month)=>GOALS.costAt(data.living,line.costSteps||data.costSteps,month+0.01);
    const incomeName=line=>{const pension=line.pensions.some(item=>!item.passive&&!item.work),passive=line.pensions.some(item=>item.passive);return pension&&passive?'lương hưu + thu nhập thụ động':passive?'thu nhập thụ động':'lương hưu'};
    const gapText=(line,month,covered)=>covered>=costOf(line,month)-0.5?`${incomeName(line)} đủ chi phí`:`thiếu ${moneyR(costOf(line,month)-covered)}/tháng`;
    const cell=(line,month)=>{
      if(line.result.emptyAt===null||month<line.result.emptyAt-0.01)return money(Math.round(GOALS.balanceAt(line.result.points,month)));
      const covered=pensionAt(line,month);
      return `<span class="goal-muted">hết${covered>0?` · ${gapText(line,month,covered)}`:''}</span>`;
    };
    const body=[...rows].sort((a,b)=>a[0]-b[0]).map(([month,labels])=>`<tr><td>${labels.join(' · ')}<small class="goal-muted"> ${at(month)}</small></td>${data.lines.map(line=>`<td class="num-col">${cell(line,month)}</td>`).join('')}</tr>`).join('');
    const base=data.lines[0],firstPension=Math.min(...data.streams.map(stream=>stream.startIn));
    const same=line=>line.pension&&line.result.emptyAt!==null&&base.result.emptyAt!==null&&Math.abs(line.result.emptyAt-base.result.emptyAt)<0.01;
    // Với mức rút cố định `draw` mỗi tháng (sinh lời trước, rút sau như drawdown), số `left` còn đủ bao lâu; lãi thực đủ bù phần rút thì không cạn.
    const lastFor=(left,draw,rate)=>{
      if(!(draw>0.5)||!(left>0.5))return '';
      const growth=rate>0?Math.pow(1+rate,1/12)-1:0;
      if(growth>0&&left*growth>=draw)return `; lãi thực ${Math.round(rate*100)}%/năm của số còn lại đã đủ bù phần rút nên không cạn`;
      return `; với mức rút này, số còn lại ở cuối biểu đồ đủ thêm khoảng ${years(growth>0?-Math.log(1-left*growth/draw)/Math.log(1+growth):left/draw)}`;
    };
    // Khi đã nhận đủ (nhiều người nhận ở các tháng khác nhau: tính khi TẤT CẢ đã nhận) lương hưu + thu nhập thụ động so với chi phí: phần còn lại RÚT TỪ TÀI SẢN.
    // Chỉ nói "thiếu" khi tài sản đã cạn (kèm tháng hết tiền); còn tiền thì nói tài sản đủ tới đâu, còn bao nhiêu, với mức rút đó đủ thêm bao lâu.
    const incomeNote=line=>{
      const people=line.pensions.filter(item=>!item.passive&&!item.work),passive=sum(line.pensions.filter(item=>item.passive));
      if(line.result.forever||!(people.length||passive>0))return '';
      const last=Math.max(line.startAt||0,...people.map(item=>item.startIn)),income=sum(people)+passive,cost=costOf(line,last),gap=cost-income,empty=line.result.emptyAt;
      const lead=`${people.length>1?`khi đã nhận đủ lương hưu (từ ${at(last)})`:`từ ${at(last)}`} ${incomeName(line)} ${goalShort(income)}/tháng`,costText=`chi phí ${goalShort(cost)}/tháng${line.rise>0?` (gồm phát sinh ${goalShort(line.rise)})`:''}`;
      if(gap<=0.5)return `${lead} đủ ${costText}`;
      const covered=`${lead} bù ${Math.round(income/cost*100)}% ${costText}`;
      if(empty!==null&&empty<=last+0.01)return `${covered}; tài sản đã hết từ ${at(empty)} nên thiếu ${goalShort(gap)}/tháng`;
      if(empty!==null)return `${covered}; ${goalShort(gap)}/tháng còn lại rút từ tài sản, hết tiền ${at(empty)}`;
      const left=GOALS.balanceAt(line.result.points,data.horizon),draw=Math.max(costOf(line,data.horizon)-pensionAt(line,data.horizon),0);
      return `${covered}; ${goalShort(gap)}/tháng còn lại rút từ tài sản${lastFor(left,draw,line.realRate||0)}`;
    };
    // Đường Nghỉ: lương hưu CỦA ĐƯỜNG NÀY (mỗi người ngừng đóng khi nghỉ), thu nhập thụ động (kể cả khi chưa nhập), khoảng trống trước lương hưu,
    // và khi đã nhận đủ thì bù được bao nhiêu % chi phí (gồm phát sinh) — như câu của đường BHXH.
    const planSummary=line=>{
      const people=line.pensions.filter(item=>!item.passive&&!item.work),passive=sum(line.pensions.filter(item=>item.passive)),empty=line.result.emptyAt;
      const parts=[people.length?`lương hưu của đường này (mỗi người ngừng đóng BHXH khi nghỉ): ${people.map(item=>`${esc(item.label)} ${goalShort(item.monthly)}/tháng từ ${monthOfDay(item.startDate)}`).join(', ')}`:'đường này không có lương hưu (ngừng đóng BHXH lúc nghỉ thì chưa đủ điều kiện hưởng)',
        passive>0?`thu nhập thụ động ${goalShort(passive)}/tháng`:'thu nhập thụ động: chưa nhập (0 đ)'];
      const first=people.length?Math.min(...people.map(item=>item.startIn)):null;
      if(empty!==null&&first!==null&&empty<first)parts.push(`hết tiền trước lương hưu đầu tiên (${at(first)}) ${years(first-empty)}`);
      const note=incomeNote(line);if(note)parts.push(note);
      return parts.join('; ');
    };
    // Trục đã kéo tới lúc đường cuối cùng hết tiền (thử tới 60 năm): đường còn tiền ở cuối trục là không cạn trong 60 năm tới.
    const endText=line=>line.result.emptyAt!==null?`hết tiền ${at(line.result.emptyAt)} (${line.scenario?`sau ${years(line.result.emptyAt-line.startAt)} ${line.sameMonth?'nghỉ làm':'kể từ khi người đầu tiên nghỉ'}`:`sau ${goalMonthsText(line.result.emptyAt)}`})`:line.result.forever?`${incomeName(line)} đủ trang trải, không hết tiền`:`không hết tiền trong 60 năm tới (cuối biểu đồ ${at(data.horizon)} còn ${goalShort(GOALS.balanceAt(line.result.points,data.horizon))}, giá hôm nay)`;
    const ends=data.lines.map(line=>{
      if(same(line))return `${esc(line.label)}: trùng đường trên — hết tiền trước khi nhận lương hưu (${at(firstPension)}); ${incomeNote(line)}`;
      const note=line.scenario?planSummary(line):line.pension?incomeNote(line):'';
      return `${esc(line.label)}: ${endText(line)}${note?`; ${note}`:''}`;
    }).join('<br>');
    const costLine=`${runwayCostName(ctx)} ${moneyR(data.living)}/tháng (${ctx.livingSpan?`${ctx.livingSpan}, `:''}giá hôm nay)${data.costEvents.length?`, ${data.costEvents.map(event=>`từ ${monthText(event.month)} còn ${moneyR(event.cost)}/tháng`).join(', ')}`:''}`;
    // Chi phí của đường Nghỉ nói riêng: sinh hoạt + phát sinh từ tháng nghỉ, rồi các mốc giảm sau đó (đã gồm phát sinh); thu nhập thụ động ghi cả khi bằng 0.
    const planLater=plan?data.costEvents.filter(event=>event.at>plan.startAt).map(event=>`, từ ${monthText(event.month)} còn ${moneyR(planCost(event.at))}/tháng`).join(''):'';
    // Ai nghỉ khi nào; người còn đi làm sau người nghỉ đầu tiên: thu nhập ước từ lương đóng BHXH (mức đầu của khoảng đó) trừ vào chi phí.
    const startText=plan?monthText(monthPlus(ctx.today,plan.startAt)):'',working=plan?[...new Map(plan.pensions.filter(item=>item.work).map(item=>[item.label,item])).values()]:[];
    const workText=working.length?` Tới khi người còn lại nghỉ, thu nhập của ${working.map(item=>`${esc(item.label)} ≈ ${moneyR(item.monthly)}/tháng`).join(', ')} (ước từ lương đóng BHXH trừ 10,5%, chưa trừ thuế TNCN) trừ vào chi phí trước khi rút tài sản.`:'';
    const contribText=plan?.contributions?.length?'tài sản cộng thêm phần góp cho các mục tiêu dùng để sống':'tài sản giữ nguyên';
    const planLine=plan?` Đường "${esc(plan.label)}": ${plan.sameMonth?`còn đi làm tới ${startText} (${contribText})`:`nghỉ làm ${runwayWhoText(plan.persons)}; trước ${startText} cả nhà còn đi làm (${contribText})`}, rồi chi dần${plan.realRate?` với lãi thực ${Math.round(plan.realRate*100)}%/năm`:''}.${workText} Chi phí từ ${plan.sameMonth?'tháng nghỉ':startText}: ${plan.rise>0?`sinh hoạt ${moneyR(planCost(plan.startAt)-plan.rise)} + phát sinh ${moneyR(plan.rise)} = ${moneyR(planCost(plan.startAt))}/tháng`:`${moneyR(planCost(plan.startAt))}/tháng (chưa có chi phí phát sinh)`}${planLater}; thu nhập thụ động ${planPassive>0?`${moneyR(planPassive)}/tháng`:'chưa nhập (0 đ)'}; lương hưu ${plan.sameMonth?'tính lại khi ngừng đóng BHXH lúc nghỉ':'mỗi người tính lại theo tháng người đó ngừng đóng BHXH'}.`:'';
    // Trục kéo tới lúc hết tiền, có thể qua mốc dài hạn: phần sau mốc tô nền khác (vẽ ở drawRunwayTimeline).
    const afterTarget=data.target&&data.target<data.horizon?' Vùng nền xám trên biểu đồ: sau mốc dài hạn.':'';
    return `<div class="report-chart-card"><div class="report-card-heading"><div><h3>Dòng thời gian số dư</h3><p>Nếu từ hôm nay không còn thu nhập: số dư ${esc(RUNWAY_TIER_LABELS[ctx.tier])} (${moneyC(Math.round(ctx.assets))}) trừ dần ${costLine}, không tính lãi.${data.streams.length?' Đường BHXH là tạm tính nếu đóng đủ.':''}${planLine}${afterTarget}</p></div></div>`
      +`<p class="goal-note">${ends}</p><div class="goal-chart runway"><canvas id="runwayTimelineChart" role="img" aria-label="Số dư còn lại theo thời gian; số liệu ở bảng chi tiết bên dưới"></canvas></div>`
      +`<details class="runway-table-toggle"><summary>Xem bảng chi tiết</summary><div class="health-table-wrap"><table class="invest-table goal-runway-table"><thead><tr><th>Mốc</th>${data.lines.map(line=>`<th class="num-col"><span class="report-series-swatch" style="background:${line.color}"></span>${esc(line.label)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div></details></div>`;
  }
  function drawRunwayTimeline(ctx,data){
    state.healthCharts.runwayTimeline?.destroy();state.healthCharts.runwayTimeline=null;
    const canvas=$('#runwayTimelineChart');if(!canvas||!data||!window.Chart)return;
    const at=month=>monthOfDay(goalAddMonths(ctx.today,Math.floor(month)));
    // Nhãn trên chart: đường Nghỉ có chi phí (gồm phát sinh) và mức lương hưu riêng, ghi kèm "(Nghỉ: …)" để khỏi lẫn với số của hai đường kia.
    const plan=data.plan,planCost=month=>GOALS.costAt(data.living,plan.costSteps,month+0.01);
    const planPension=mark=>!plan?'':mark.stop!==null?(Math.abs(mark.stop-mark.full)<0.5?'':` (Nghỉ: +${goalShort(mark.stop)})`):mark.stopNone?' (Nghỉ: không có)':'';
    // short: bản ngắn khi chart hẹp (điện thoại) — chi tiết vẫn có ở câu tóm tắt và bảng.
    const retireMark=mark=>{const short=`${mark.names.length&&!plan.sameMonth?`${mark.names.join(', ')} nghỉ`:'Nghỉ làm'} ${at(mark.at)}`;return {month:mark.at,short,text:`${short}${mark.at===plan.startAt&&plan.rise>0?` · chi ${goalShort(planCost(plan.startAt))}/tháng gồm phát sinh ${goalShort(plan.rise)}`:''}`}};
    const marks=[...(plan?plan.retireMarks.filter(mark=>mark.at>0).map(retireMark):[]),
      ...data.costEvents.map(event=>({month:event.at,short:`Chi phí còn ${goalShort(event.cost)}/tháng`,text:`Chi phí còn ${goalShort(event.cost)}/tháng${plan&&plan.rise>0&&event.at>=plan.startAt?` (Nghỉ: ${goalShort(planCost(event.at))} gồm phát sinh)`:''}`})),
      ...data.pensionMarks.map(mark=>{const short=`${mark.label} nhận lương hưu ${monthOfDay(mark.startDate)} · +${goalShort(mark.full??mark.stop)}/tháng`;return {month:mark.startIn,short,text:`${short}${mark.full!==null?planPension(mark):' (Nghỉ)'}`}}),
      ...(data.target?[{month:data.target,text:`Mốc ${goalMonthsText(data.target)}`}]:[])].filter(mark=>mark.month<=data.horizon).sort((a,b)=>a.month-b.month);
    // Vạch dọc nét đứt cho các mốc (nhãn xếp tầng để khỏi chồng chữ) và chấm "hết tiền" màu của đường trên trục 0.
    const markers={id:'runwayMarks',
      // Sau mốc dài hạn: nền xám nhạt (trục vẫn kéo tới lúc hết tiền để thấy tiền còn đủ bao lâu sau mốc).
      beforeDatasetsDraw(chart){
        if(!(data.target>0&&data.target<data.horizon))return;
        const {ctx:draw,chartArea,scales:{x}}=chart,from=Math.max(chartArea.left,x.getPixelForValue(data.target));
        draw.save();draw.fillStyle='rgba(82,81,78,0.07)';draw.fillRect(from,chartArea.top,chartArea.right-from,chartArea.bottom-chartArea.top);draw.restore();
      },
      afterDatasetsDraw(chart){
      const {ctx:draw,chartArea,scales:{x,y}}=chart;draw.save();draw.font='11px Inter, system-ui, sans-serif';draw.textBaseline='top';
      marks.forEach((mark,index)=>{const px=x.getPixelForValue(mark.month);draw.strokeStyle='#c3c2b7';draw.lineWidth=1;draw.setLineDash([4,4]);draw.beginPath();draw.moveTo(px,chartArea.top);draw.lineTo(px,chartArea.bottom);draw.stroke();draw.setLineDash([]);
        const room=chartArea.right-chartArea.left,fits=text=>draw.measureText(text).width<=room;
        let text=[mark.text,mark.short].find(item=>item&&fits(item));if(!text){text=mark.short||mark.text;while(text.length>1&&!fits(`${text}…`))text=text.slice(0,-1);text+='…'}
        const width=draw.measureText(text).width;draw.fillStyle='#52514e';draw.fillText(text,Math.max(chartArea.left,Math.min(px+4,chartArea.right-width)),chartArea.top+4+index*15)});
      data.lines.forEach(line=>{const month=line.result.emptyAt;if(month===null||month>data.horizon)return;const px=x.getPixelForValue(month),py=y.getPixelForValue(0);draw.fillStyle=line.color;draw.strokeStyle='#ffffff';draw.lineWidth=2;draw.beginPath();draw.arc(px,py,5,0,Math.PI*2);draw.fill();draw.stroke()});
      draw.restore();
    }};
    // Rê chuột: mỗi đường đúng MỘT điểm — tháng gần con trỏ nhất. Không dùng mode 'x': điểm tháng cách nhau vài px nên con trỏ trúng hai tháng liền nhau, mỗi đường ra hai giá trị.
    if(!Chart.Interaction.modes.runwayMonth)Chart.Interaction.modes.runwayMonth=(chart,event)=>{
      const area=chart.chartArea;if(!area||event.x<area.left||event.x>area.right)return [];
      const month=chart.scales.x.getValueForPixel(event.x);if(!Number.isFinite(month))return [];
      return chart.data.datasets.flatMap((dataset,datasetIndex)=>{
        const meta=chart.getDatasetMeta(datasetIndex);if(!chart.isDatasetVisible(datasetIndex)||!dataset.data.length)return [];
        let best=0;dataset.data.forEach((point,index)=>{if(Math.abs(point.x-month)<Math.abs(dataset.data[best].x-month))best=index});
        return meta.data[best]?[{element:meta.data[best],datasetIndex,index:best}]:[];
      });
    };
    state.healthCharts.runwayTimeline=new Chart(canvas,{type:'line',plugins:[markers],
      data:{datasets:data.lines.map(line=>({label:line.label,data:line.result.points.map(point=>({x:point.month,y:point.balance})),borderColor:line.color,backgroundColor:line.color,borderWidth:2,borderDash:line.dashed?[6,5]:[],order:line.dashed?0:1,pointRadius:0,pointHoverRadius:4,fill:false,tension:0}))},
      options:{responsive:true,maintainAspectRatio:false,animation:false,interaction:{mode:'runwayMonth',intersect:false},
        scales:{x:{type:'linear',min:0,max:data.horizon,grid:{display:false},ticks:{stepSize:data.horizon>240?60:12,maxRotation:0,color:'#6b7280',callback:value=>goalAddMonths(ctx.today,Math.round(value)).slice(0,4)}},
          y:{min:0,grid:{color:'#eef0f3'},ticks:{color:'#6b7280',callback:value=>goalShort(value)}}},
        // order 0 đưa đường nét đứt lên trên; chú giải và tooltip vẫn theo thứ tự các đường, ô màu chú giải không vẽ nét đứt.
        plugins:{legend:{position:'bottom',labels:{boxWidth:12,boxHeight:12,color:'#374151',font:{size:11},sort:(a,b)=>a.datasetIndex-b.datasetIndex,generateLabels:chart=>Chart.defaults.plugins.legend.labels.generateLabels(chart).map(item=>({...item,lineDash:[]}))}},
          tooltip:{itemSort:(a,b)=>a.datasetIndex-b.datasetIndex,callbacks:{title:items=>{const month=items[0]?.parsed.x||0;return `${at(month)} · sau ${goalMonthsText(month)}`},label:item=>`${item.dataset.label}: ${item.parsed.y<=0.5?`hết tiền từ ${at(item.parsed.x)}`:money(Math.round(item.parsed.y))}`}}}}});
  }
  // Lưu kế hoạch của phạm vi (mốc dài hạn hoặc kịch bản); máy chủ trả kế hoạch đầy đủ sau khi lưu.
  async function saveRunwayPlan(body,message){
    const plan=(await api('/health/runway-plan',{method:'PUT',body:JSON.stringify(body)})).data;
    state.health.runwayPlan={...(state.health.runwayPlan||{}),target:plan.target,costChanges:plan.costChanges,children:plan.children,retire:plan.retire,lifestyle:plan.lifestyle};
    toast(message(plan));return plan;
  }
  async function handleRunwayAction(action){
    if(!state.health)return;
    const draft=state.runwayDraft;
    if(action==='edit'||action==='cancel'){state.runwayEditing=action==='edit';renderHealthRunway(state.health);if(action==='edit')$('#runwayTargetMonths')?.focus();return}
    if(action==='reset-plan'){state.runwayDraft=null;renderHealthRunway(state.health);return}
    const listAction=action.match(/^(child|cc)-(add|remove:(\d+))$/);
    if(listAction){
      if(!draft)return;const field=listAction[1]==='child'?'children':'costChanges',list=[...(draft[field]||[])];
      if(listAction[2]!=='add')list.splice(Number(listAction[3]),1);
      else if(field==='children')list.push({name:'',birth:''});
      else{const used=new Set(list.map(item=>item.category)),names=(state.health.runway?.categories||[]).map(item=>item.name);list.push({category:names.find(name=>!used.has(name))||names[0]||'',mode:'end',at:{month:monthPlus(state.health.asOf,264)}})}
      draft[field]=list;draft.dirty=true;renderHealthRunway(state.health);return;
    }
    const dreamAction=action.match(/^fl-(freedom|absolute)-(add|remove:(\d+))$/);
    if(dreamAction){
      if(!draft)return;const key=dreamAction[1],list=[...(draft.lifestyle[key]||[])];
      if(dreamAction[2]==='add')list.push({name:'',amount:0,per:'month'});else list.splice(Number(dreamAction[3]),1);
      draft.lifestyle[key]=list;draft.dirty=true;renderHealthRunway(state.health);
      if(dreamAction[2]==='add')$(`[data-fl-extra="${key}"][data-fl-extra-name="${list.length-1}"]`)?.focus();
      return;
    }
    const itemAction=action.match(/^(rise|income)-(add|remove:(\d+))$/);
    if(itemAction){
      if(!draft)return;draft.retire=draft.retire||{month:'',realRate:0,goalRoles:[],costRise:[],passiveIncome:[]};
      const field=itemAction[1]==='income'?'passiveIncome':'costRise',list=[...(draft.retire[field]||[])];if(itemAction[2]==='add')list.push({name:'',monthly:0});else list.splice(Number(itemAction[3]),1);
      draft.retire[field]=list;draft.dirty=true;renderHealthRunway(state.health);
      if(itemAction[2]==='add')$(`[data-runway-item="${itemAction[1]}"][data-runway-item-name="${list.length-1}"]`)?.focus();
      return;
    }
    try{
      if(action==='save-plan'){
        // iPhone/Safari: bấm nút Lưu không làm ô đang gõ mất con trỏ nên chưa có sự kiện change, bản nháp thiếu giá trị vừa gõ
        // (khoản mơ ước có tên mà số tiền 0 → bị chặn lưu). Chốt ô đang gõ như khi rời ô rồi mới đọc bản nháp.
        const active=document.activeElement;
        if(active?.matches?.('input,select,textarea')&&active.closest('#healthRunwayFuture,#healthRunwayLevels'))active.dispatchEvent(new Event('change',{bubbles:true}));
        // Dòng có tên mà chưa có số tiền: báo và mở đúng khung, không âm thầm bỏ khi lưu (trước đây thu nhập thụ động mất như vậy).
        // Khoản mơ ước có tên mà chưa có số tiền: cũng báo và mở đúng khung của thẻ Các mức.
        const dreams=[['freedom','Khoản mơ ước mức Tự do'],['absolute','Khoản mơ ước mức Tuyệt đối']].flatMap(([key,label])=>(draft?.lifestyle?.[key]||[]).map((item,index)=>({key,label,index,item})).filter(row=>row.item.name&&!(Number(row.item.amount)>0)));
        if(dreams.length){
          const first=dreams[0];state.runwayLevelPanel=first.key;renderHealthRunway(state.health);$(`[data-fl-extra="${first.key}"][data-fl-extra-amount="${first.index}"]`)?.focus();
          return toast(`Chưa nhập số tiền: ${dreams.map(row=>`${row.label} “${row.item.name}”`).join(', ')}. Nhập số tiền (vd. 5.000.000 hoặc 5tr) hoặc bỏ dòng đó rồi lưu lại.`,true);
        }
        const unpaid=draft?.retire?.month?[['rise','costRise','Chi phí phát sinh'],['income','passiveIncome','Thu nhập thụ động']].flatMap(([kind,field,label])=>(draft.retire[field]||[]).map((item,index)=>({kind,label,index,item})).filter(row=>row.item.name&&!(Number(row.item.monthly)>0))):[];
        if(unpaid.length){
          const first=unpaid[0];state.runwayPanel=first.kind;renderHealthRunway(state.health);$(`[data-runway-item="${first.kind}"][data-runway-item-monthly="${first.index}"]`)?.focus();
          return toast(`Chưa nhập số tiền mỗi tháng: ${unpaid.map(row=>`${row.label} “${row.item.name}”`).join(', ')}. Nhập số tiền (vd. 8.000.000 hoặc 8tr) hoặc bỏ dòng đó rồi lưu lại.`,true);
        }
        const retire=draft?.retire?.month?{month:draft.retire.month,realRate:Number(draft.retire.realRate)||0,goalRoles:draft.retire.goalRoles||[],costRise:(draft.retire.costRise||[]).filter(item=>Number(item.monthly)>0),passiveIncome:(draft.retire.passiveIncome||[]).filter(item=>Number(item.monthly)>0),people:draft.retire.people||[]}:null;
        const children=(draft?.children||[]).filter(child=>child.name&&child.birth),costChanges=(draft?.costChanges||[]).filter(item=>item.category&&(item.at?.child!==undefined||item.at?.month));
        const life=draft?.lifestyle||{},extras=key=>(life[key]||[]).filter(item=>Number(item.amount)>0).map(item=>({name:item.name||'',amount:Number(item.amount),per:item.per==='year'?'year':'month'}));
        const lifestyle={classes:life.classes||{},freedom:extras('freedom'),absolute:extras('absolute')};
        await saveRunwayPlan({retire,costChanges,children,lifestyle},()=>'Đã lưu kế hoạch tự do tài chính.');state.runwayDraft=null;renderHealthRunway(state.health);return;
      }
      const {tier,level}=runwayReportContext(state.health),months=action==='remove'?null:$('#runwayTargetMonths')?.value;
      if(action==='save'&&!(Number(months)>0))return toast('Nhập số tháng của mốc (lớn hơn 0).',true);
      await saveRunwayPlan({months,tier,level},plan=>plan.target?`Đã đặt mốc ${goalMonthsText(plan.target.months)}.`:'Đã bỏ mốc dài hạn.');
      state.runwayEditing=false;renderHealthRunway(state.health);
    }catch(error){toast(error.message,true)}
  }
  // Ô nhập của thẻ Kịch bản về hưu: đổi bản nháp rồi vẽ lại (chưa lưu cho tới khi bấm "Lưu kịch bản").
  function handleRunwayInput(target){
    const draft=state.runwayDraft;if(!draft||!state.health)return false;
    const retire=()=>(draft.retire=draft.retire||{month:'',realRate:0,goalRoles:[],costRise:[],passiveIncome:[]});
    // Ô tháng: đang gõ dở năm (vd. "0002") thì trình duyệt đã báo giá trị; chưa tới tháng hiện tại thì chờ gõ xong, không vẽ lại (vẽ lại làm hỏng ô đang gõ).
    const tooEarly=value=>value&&value<state.health.asOf.slice(0,7);
    const setRole=(id,patch)=>{const roles=(retire().goalRoles||[]).filter(item=>Number(item.id)!==id);if(patch)roles.push({id,...patch});draft.retire.goalRoles=roles};
    if(target.dataset.runwayRetireIn!==undefined)retire().month=monthPlus(state.health.asOf,Number(target.dataset.runwayRetireIn)||0);
    else if(target.dataset.runwayInput==='retire'){if(tooEarly(target.value))return false;if(target.value)retire().month=target.value;else if(draft.retire)draft.retire.month=''}
    else if(target.dataset.runwayRate!==undefined)retire().realRate=Number(target.dataset.runwayRate)||0;
    // Vai trò mục tiêu: bấm nút đang chọn lần nữa là bỏ chọn.
    else if(target.dataset.goalRole!==undefined){const id=Number(target.dataset.goalRole),current=(retire().goalRoles||[]).find(item=>Number(item.id)===id);setRole(id,current?.role===target.dataset.role?null:{role:target.dataset.role})}
    else if(target.dataset.goalBasis!==undefined){const id=Number(target.dataset.goalBasis);setRole(id,{role:'live',...(target.value==='full'?{full:true}:{})})}
    // Ai nghỉ: "cùng tháng trên" = không có dòng; "tháng khác" bắt đầu bằng tháng chung rồi sửa; "không nghỉ sớm" = month null.
    else if(target.dataset.runwayPerson!==undefined){
      const id=target.dataset.runwayPerson,list=(retire().people||[]).filter(item=>String(item.id)!==id);
      if(target.value==='own')list.push({id,month:draft.retire.month||monthPlus(state.health.asOf,12)});else if(target.value==='none')list.push({id,month:null});
      draft.retire.people=list;
    }
    else if(target.dataset.runwayPersonMonth!==undefined){
      if(!target.value||tooEarly(target.value))return false;
      const id=target.dataset.runwayPersonMonth;draft.retire.people=(retire().people||[]).map(item=>String(item.id)===id?{...item,month:target.value}:item);
    }
    else if(target.dataset.runwayItem){
      const field=target.dataset.runwayItem==='income'?'passiveIncome':'costRise',list=retire()[field]=[...(draft.retire[field]||[])],index=Number(target.dataset.runwayItemName??target.dataset.runwayItemMonthly);if(!list[index])return false;
      list[index]={...list[index],...(target.dataset.runwayItemName!==undefined?{name:target.value.trim()}:{monthly:GOALS.parseMoneyText(target.value)})};
    }
    else if(target.dataset.childField){
      const list=draft.children=[...(draft.children||[])],index=Number(target.dataset.child),old=list[index];if(!old)return false;
      const next={...old,[target.dataset.childField]:target.dataset.childField==='name'?target.value.trim():target.value};
      // Đổi tên con thì các mốc theo tuổi của con đó đổi theo.
      if(target.dataset.childField==='name'&&old.name&&next.name!==old.name)draft.costChanges=(draft.costChanges||[]).map(item=>item.at?.child===old.name?{...item,at:{...item.at,child:next.name}}:item);
      list[index]=next;
    }
    else if(target.dataset.ccField){
      const list=draft.costChanges=[...(draft.costChanges||[])],index=Number(target.dataset.cc),item={...list[index]};if(!list[index])return false;
      const field=target.dataset.ccField;
      if(field==='category')item.category=target.value;
      else if(field==='mode'){item.mode=target.value==='pct'?'pct':'end';if(item.mode==='pct'&&!item.pct)item.pct=50}
      else if(field==='pct')item.pct=Math.min(Math.max(Math.round(Number(target.value)||0),1),99);
      else if(field==='anchor'){if(target.value==='month')item.at={month:GOALS.resolveCostAt(item.at,draft.children)||monthPlus(state.health.asOf,264)};else{const [,child,age]=target.value.split('|');item.at={child,age:Number(age)}}}
      else if(field==='month'){if(tooEarly(target.value))return false;item.at={month:target.value}}
      list[index]=item;
    }
    else return false;
    draft.dirty=true;renderRunwaySoon();return true;
  }
  // Sự kiện change chạy lúc rời ô, khi trình duyệt đang chuyển con trỏ sang ô vừa bấm. Vẽ lại ngay thì ô đó bị thay mất (gõ tiếp không vào đâu,
  // vd. gõ tên khoản rồi bấm ô số tiền), và nút đang nhấn (vd. "Lưu kịch bản") cũng mất cú bấm. Nên chờ chuyển con trỏ và nhả chuột xong mới vẽ, rồi đặt con trỏ lại đúng ô.
  let runwayPointerDown=false,runwayRenderQueued=false;
  document.addEventListener('pointerdown',()=>{runwayPointerDown=true},true);
  for(const name of ['pointerup','pointercancel'])document.addEventListener(name,()=>{runwayPointerDown=false},true);
  const runwayFocusKey=el=>{
    if(!el?.closest?.('#healthRunwayFuture,#healthRunwayLevels'))return null;if(el.id)return `#${CSS.escape(el.id)}`;
    const attrs=[...el.attributes].filter(attr=>attr.name.startsWith('data-'));return attrs.length?attrs.map(attr=>`[${attr.name}="${CSS.escape(attr.value)}"]`).join(''):null;
  };
  function renderRunwaySoon(){
    if(runwayRenderQueued)return;runwayRenderQueued=true;
    const run=()=>{
      if(runwayPointerDown)return setTimeout(run,50);
      runwayRenderQueued=false;if(!state.health)return;
      const active=document.activeElement,key=runwayFocusKey(active);let caret=null;try{caret=active.selectionStart===null?null:[active.selectionStart,active.selectionEnd]}catch{}
      renderHealthRunway(state.health);
      const next=key&&document.querySelector(key);if(!next||next===document.activeElement)return;
      next.focus({preventScroll:true});if(caret)try{next.setSelectionRange(...caret)}catch{}
    };
    setTimeout(run,0);
  }
  // ----- Chia sẻ mục tiêu: chọn người dùng (user Firefly có hồ sơ trong app) được cùng sửa và gắn tài khoản của họ -----
  async function openGoalShare(id){
    const goal=state.goalDetail&&String(state.goalDetail.id)===String(id)?state.goalDetail:null;if(!goal)return;
    state.goalShare={id:goal.id};$('#goalShareTitle').textContent=`Chia sẻ “${goal.name}”`;$('#goalShareList').innerHTML='<div class="api-empty">Đang tải...</div>';$('#goalShareModal').classList.add('open');lucide.createIcons();
    try{
      const people=(await api('/goals/share-candidates')).data,current=new Set((goal.sharedWith||[]).map(item=>item.email));
      // Người đã được chia sẻ mà nay không còn trong danh sách (đổi hồ sơ) vẫn hiện để bỏ được.
      const rows=[...people,...(goal.sharedWith||[]).filter(item=>!people.some(person=>person.email===item.email))];
      $('#goalShareList').innerHTML=rows.length?rows.map(person=>`<label class="goal-share-row"><input type="checkbox" value="${esc(person.email)}" ${current.has(person.email)?'checked':''}><span><b>${esc(person.label)}</b><small>${esc(person.email)}</small></span></label>`).join(''):'<div class="api-empty">Chưa có người dùng nào khác có hồ sơ trong app.</div>';
    }catch(error){$('#goalShareList').innerHTML=`<div class="api-empty api-error">${esc(error.message)}</div>`}
  }
  const closeGoalShare=()=>{state.goalShare=null;$('#goalShareModal').classList.remove('open')};
  async function saveGoalShare(){
    const share=state.goalShare;if(!share)return;
    const emails=$$('#goalShareList input[type=checkbox]').filter(box=>box.checked).map(box=>box.value),button=$('#saveGoalShare');button.disabled=true;
    try{const result=(await api(`/goals/${share.id}/share`,{method:'PUT',body:JSON.stringify({emails})})).data;closeGoalShare();toast(result.sharedWith.length?`Đã chia sẻ với ${result.sharedWith.map(item=>item.label).join(', ')}.`:'Đã thôi chia sẻ mục tiêu.');await loadGoals()}
    catch(error){toast(error.message,true)}finally{button.disabled=false}
  }
  function handleGoalAction(button){
    const action=button.dataset.goalAction,id=button.dataset.id||state.goalDetailId;
    if(action==='back')closeGoalDetail();
    else if(action==='add')openGoalModal();
    else if(action==='open-owner'){history.replaceState(null,'',`#goals-${button.dataset.id}`);switchProfile(button.dataset.owner)}
    else if(action==='edit')openGoalModal(id);
    else if(action==='share')openGoalShare(id);
    else if(action==='entry')openGoalEntry(id,Number(button.dataset.sign)||1);
    else if(action==='refill')openGoalEntry(id,1,{target:button.dataset.key,amount:Number(button.dataset.amount)||0});
    else if(action==='shrink')goalShrinkReservation(id,button.dataset.key);
    else if(action==='goto-missing'){state.goalFocusMissing=true;openGoalDetail(id)}
    else if(action==='drop-link')goalDropLink(id,button.dataset.key);
    else if(action==='relink')openGoalModal(id,'relink',{key:button.dataset.key,name:button.dataset.name||''});
    else if(action==='open-txn')openTransactionInHistory(button.dataset.txn,button.dataset.account||'');
    else if(action==='contribution')openGoalModal(id,'way');
    else if(action==='pause')goalSetStatus(id,'paused','Đã tạm dừng mục tiêu.');
    else if(action==='resume')goalSetStatus(id,'active','Đã mở lại mục tiêu.');
    else if(action==='done')startGoalDone(goalDoneItemFromState(id));
    else if(action==='archive')goalSetStatus(id,'archived','Đã lưu trữ mục tiêu.');
    else if(action==='delete')goalDelete(id);
    else if(action==='del-entry'){
      if(!confirm('Xóa khoản góp này khỏi mục tiêu?'))return;
      api(`/goals/${id}/entries/${button.dataset.entry}`,{method:'DELETE'}).then(async()=>{toast('Đã xóa khoản góp.');await loadGoals();loadHomeGoals()}).catch(error=>toast(error.message,true));
    }
  }
  $('#goalsContent').addEventListener('click',event=>{
    const action=event.target.closest('[data-goal-action]');if(action){event.stopPropagation();handleGoalAction(action);return}
    const tab=event.target.closest('[data-goal-tab]');if(tab){state.goalsTab=tab.dataset.goalTab;renderGoals();return}
    const card=event.target.closest('[data-goal-open]');if(card)openGoalDetail(card.dataset.goalOpen);
  });
  $('#goalsContent').addEventListener('keydown',event=>{if((event.key==='Enter'||event.key===' ')&&event.target.matches('[data-goal-open]')){event.preventDefault();openGoalDetail(event.target.dataset.goalOpen)}});
  $('#goalDetail').addEventListener('click',event=>{const action=event.target.closest('[data-goal-action]');if(action)handleGoalAction(action)});
  $('#goalDetail').addEventListener('input',event=>{if(event.target.id==='goalWhatIf'&&state.goalDetail)$('#goalWhatIfOut').innerHTML=goalWhatIf(state.goalDetail,Number(event.target.value)||0)});
  // Thử mức góp: mặc định chỉ hiện kết quả (ô thông tin); bấm "Thử mức khác" mới mở ô nhập.
  $('#goalDetail').addEventListener('click',event=>{
    const open=event.target.closest('[data-goal-whatif-open]'),reset=event.target.closest('[data-goal-whatif-reset]');if(!(open||reset)||!state.goalDetail)return;
    const section=event.target.closest('.goal-whatif'),row=section?.querySelector('.goal-whatif-row'),input=$('#goalWhatIf');if(!row||!input)return;
    if(open){row.hidden=false;open.hidden=true;input.focus();input.select();return}
    input.value=reset.dataset.value;$('#goalWhatIfOut').innerHTML=goalWhatIf(state.goalDetail,Number(input.value)||0);row.hidden=true;section.querySelector('[data-goal-whatif-open]').hidden=false;
  });
  $('#refreshGoals').addEventListener('click',()=>loadGoals());
  $('#openAddGoal').addEventListener('click',()=>openGoalModal());
  $('#openImportGoal').addEventListener('click',()=>BD.openImport());
  $('#closeGoalModal').addEventListener('click',closeGoalModal);$('#cancelGoalModal').addEventListener('click',closeGoalModal);
  $('#saveGoal').addEventListener('click',saveGoal);
  document.addEventListener('click',event=>{
    const button=event.target.closest('[data-runway-action]');if(button)return handleRunwayAction(button.dataset.runwayAction);
    const rate=event.target.closest('[data-runway-rate]');if(rate)handleRunwayInput(rate);
    const quick=event.target.closest('[data-runway-retire-in]');if(quick)handleRunwayInput(quick);
    const role=event.target.closest('[data-goal-role]');if(role)handleRunwayInput(role);
    const chip=event.target.closest('[data-runway-panel]');if(chip&&state.health){state.runwayPanel=state.runwayPanel===chip.dataset.runwayPanel?null:chip.dataset.runwayPanel;renderHealthRunway(state.health)}
    // Thẻ Các mức tự do tài chính: chọn mức (chỉ đổi cách xem), mở khung điều chỉnh, đổi thiết yếu / hưởng thụ của một hạng mục.
    const levelButton=event.target.closest('[data-runway-level]');if(levelButton&&state.health){state.runwayLevel=levelButton.dataset.runwayLevel;renderHealthRunway(state.health);return}
    const levelChip=event.target.closest('[data-fl-panel]');if(levelChip&&state.health){state.runwayLevelPanel=state.runwayLevelPanel===levelChip.dataset.flPanel?null:levelChip.dataset.flPanel;renderHealthRunway(state.health);return}
    const classButton=event.target.closest('[data-fl-class]');
    if(classButton&&state.health&&state.runwayDraft){
      const ctx=runwayReportContext(state.health),item=ctx.categories[Number(classButton.dataset.flClass)];if(!item)return;
      const value=classButton.dataset.value,classes={...ctx.draft.lifestyle.classes};
      for(const name of Object.keys(classes))if(name.trim().toLowerCase()===item.name.trim().toLowerCase())delete classes[name];
      // Chỉ lưu khi khác mặc định, để sau này đổi danh sách mặc định thì hạng mục chưa đổi tay theo mặc định mới.
      if(value!==GOALS.livingClassOf(item.name,{},ctx.wantDefaults))classes[item.name]=value;
      ctx.draft.lifestyle.classes=classes;ctx.draft.dirty=true;renderHealthRunway(state.health);
    }
  });
  document.addEventListener('change',event=>{
    if(event.target.id==='runwayTier'&&state.health){state.runwayTier=event.target.value;renderHealthRunway(state.health);return}
    if(event.target.matches?.('[data-runway-input],[data-runway-item],[data-runway-person],[data-runway-person-month],[data-goal-basis],[data-child-field],[data-cc-field]'))handleRunwayInput(event.target);
    // Khoản mơ ước: cập nhật khi rời ô (change), không vẽ lại khi đang gõ (bộ gõ tiếng Việt).
    if(event.target.matches?.('[data-fl-extra]')&&state.runwayDraft&&state.health){
      const target=event.target,key=target.dataset.flExtra,list=state.runwayDraft.lifestyle?.[key];if(!list)return;
      const index=Number(target.dataset.flExtraName??target.dataset.flExtraAmount??target.dataset.flExtraPer),item=list[index];if(!item)return;
      if(target.dataset.flExtraName!==undefined)item.name=target.value.trim().slice(0,80);
      else if(target.dataset.flExtraAmount!==undefined)item.amount=GOALS.parseMoneyText(target.value);
      else item.per=target.value==='year'?'year':'month';
      state.runwayDraft.dirty=true;renderRunwaySoon();
    }
  });
  $('#goalKind').addEventListener('change',()=>{if(!state.goalModal)return;state.goalModal.kind=$('#goalKind').value;state.goalModal.links=[];state.goalModal.debtNow=null;goalSyncKind()});
  $('#goalPresets').addEventListener('click',event=>{const button=event.target.closest('[data-goal-preset]');if(button)applyGoalPreset(button.dataset.goalPreset)});
  $('#goalColors').addEventListener('click',event=>{const button=event.target.closest('[data-goal-color]');if(!button||!state.goalModal)return;state.goalModal.color=button.dataset.goalColor;goalSyncPickers()});
  $('#goalIcons').addEventListener('click',event=>{const button=event.target.closest('[data-goal-icon]');if(!button||!state.goalModal)return;state.goalModal.icon=button.dataset.goalIcon;goalSyncPickers()});
  $('#goalQuickDates').addEventListener('click',event=>{const button=event.target.closest('[data-goal-months]');if(!button||!state.goalModal)return;$('#goalTargetDate').value=goalAddMonths(state.goals?.today||isoDate(),Number(button.dataset.goalMonths));goalFormHints()});
  for(const id of ['goalTarget','goalInitial','goalTargetDate','goalPlan','goalRate','goalInflation'])$(`#${id}`).addEventListener('input',goalFormHints);
  $('#goalTier').addEventListener('change',goalFormHints);
  $('#goalInflation').addEventListener('change',goalFormHints);
  $('#goalInflationHint').addEventListener('click',event=>{const link=event.target.closest('[data-open-settings]');if(!link)return;event.preventDefault();closeGoalModal();state.settingsSection=link.dataset.openSettings;$('#nav-settings').click()});
  $('#goalLinks').addEventListener('change',event=>{
    const row=event.target.closest('.goal-link-row');if(!row||!state.goalModal)return;
    if(event.target.type==='checkbox'){row.classList.toggle('on',event.target.checked);$('.goal-link-mode',row)?.toggleAttribute('hidden',!event.target.checked)}
    if(event.target.tagName==='SELECT'){const input=$('input[type=number]',row);input.hidden=event.target.value!=='amount';if(!input.hidden)input.focus()}
    goalLinksDebt();goalLinkSelectedText();goalFormHints();goalWaySync();
  });
  $('#goalLinks').addEventListener('click',event=>{const pick=event.target.closest('[data-goal-relink-pick]');if(pick){event.preventDefault();goalRelinkPick(pick.dataset.goalRelinkPick)}});
  $('#goalLinkFilter').addEventListener('click',event=>{const button=event.target.closest('[data-goal-link-filter]');if(!button||!state.goalModal)return;state.goalModal.linkFilter=button.dataset.goalLinkFilter;goalApplyLinkFilter()});
  $('#goalLinks').addEventListener('input',event=>{if(event.target.type==='number')goalFormHints()});
  const closeGoalEntry=()=>{$('#goalEntryModal').classList.remove('open');state.goalEntry=null;$('#saveGoalEntry').disabled=true};
  $('#closeGoalEntry').addEventListener('click',closeGoalEntry);
  $('#cancelGoalEntry').addEventListener('click',closeGoalEntry);
  $('#saveGoalEntry').addEventListener('click',saveGoalEntry);
  $('#goalSource').addEventListener('change',()=>{$('#goalMoveTarget').innerHTML='';goalSyncContribute(true)});
  $('#goalMoveTarget').addEventListener('change',()=>goalSyncContribute());
  $('#goalFundName').addEventListener('input',()=>{$('#goalFundName').dataset.auto='';goalSyncContribute()});
  for(const id of ['#goalLinkAmount','#goalMoveAmount','#goalEntryAmount'])$(id).addEventListener('input',()=>goalSyncContribute());
  $('#goalLinkBox .goal-seg').addEventListener('click',event=>{const button=event.target.closest('[data-goal-link-mode]');if(!button||button.disabled||!state.goalEntry)return;state.goalEntry.mode=button.dataset.goalLinkMode;goalSyncContribute()});
  $('#goalManualBox .goal-seg').addEventListener('click',event=>{const button=event.target.closest('[data-goal-entry-sign]');if(!button||!state.goalEntry)return;state.goalEntry.sign=Number(button.dataset.goalEntrySign);goalSyncContribute()});
  // Cách góp đều trong form sửa mục tiêu
  $('#goalFormWaySeg').addEventListener('click',event=>{const button=event.target.closest('[data-goal-form-way]');if(!button||!state.goalModal)return;state.goalModal.way=button.dataset.goalFormWay;goalWaySync()});
  $('#goalFormAutoTarget').addEventListener('change',()=>{goalWayFillSources();goalWayHint()});
  $('#goalFormAutoSource').addEventListener('change',goalWayHint);
  $('#goalFormAutoDay').addEventListener('click',event=>{const button=event.target.closest('[data-goal-day]');if(!button||!state.goalModal)return;state.goalModal.autoDay=Number(button.dataset.goalDay);goalWayDaySync();goalWayHint()});
  $('#goalPlan').addEventListener('input',goalWayHint);
  // Thẻ tóm tắt ở Trang chủ: tối đa 4 mục tiêu đang theo đuổi, ưu tiên cao và hạn gần lên trước. Không có mục tiêu thì ẩn hẳn.
  async function loadHomeGoals(){
    const box=$('#homeGoals');if(!box)return;
    try{
      const data=(await api('/goals')).data,active=data.goals.filter(goal=>goal.status==='active');
      if(!active.length){box.hidden=true;return}
      const weak=active.filter(goal=>['behind','overdue'].includes(goal.view.status)).length;
      box.innerHTML=`<div class="upcoming-head"><div class="upcoming-title"><h3>Mục tiêu</h3><span class="upcoming-summary">${active.length} đang theo đuổi${weak?` · <span class="neg">${weak} cần chú ý</span>`:''}</span></div><button type="button" class="health-link-btn" data-home-goal="all">Xem tất cả <i data-lucide="arrow-right"></i></button></div>`
        +`<div class="home-goal-list">${active.slice(0,4).map(goal=>`<button type="button" class="home-goal" data-home-goal="${goal.id}">${goalIconHtml(goal)}<span class="home-goal-main"><b>${esc(goal.name)}${goalRegularTag(goal)?` ${goalRegularTag(goal)}`:''}${goal.owner?` <em class="goal-owner${goal.owner.shared?' shared':''}">${goal.owner.shared?'Chia sẻ bởi ':''}${esc(goal.owner.label)}</em>`:''}</b>${goalBarHtml(goal)}<small>${goalVal(goal,goal.view.current)} / ${goalVal(goal,goalTargetNow(goal))}${goal.view.inflation?' (giá hôm nay)':''}${goal.targetDate?` · ${goalDueText(goal.view.daysLeft)}`:''}${goal.view.requiredMonthly===null?'':goalCoveredByReturn(goal)?' · không cần góp thêm':goalRegular(goal)?` · cần ${money(goal.view.requiredMonthly)}/tháng`:goal.view.idle?` · ${goalIdleShortText(goal)}`:''}</small></span><span class="home-goal-side"><strong>${Math.round(goal.view.percent)}%</strong>${goalChip(goal)}</span></button>`).join('')}</div>`;
      box.hidden=false;lucide.createIcons();
    }catch{box.hidden=true}
  }
  $('#homeGoals').addEventListener('click',event=>{
    const row=event.target.closest('[data-home-goal]');if(!row)return;
    if(row.dataset.homeGoal!=='all')state.goalDetailId=row.dataset.homeGoal;
    $('#nav-goals').click();
  });
  // ===== Nhắc việc đến hạn: popup khi mở app (từ 5 ngày trước hạn, đúng hạn và quá hạn chưa xử lý) =====
  // Mục tiêu: Hoàn thành (ghi chi tiêu/cho vay đi kèm nếu muốn) / Tạm dừng / Lưu trữ. Hóa đơn định kỳ: chỉ khoản chưa tự ghi, nút "Ghi ngay". "Để sau" nhắc lại vào ngày mai.
  const GOAL_DUE_DAYS=5,DUE_SNOOZE_KEY='homewallet.dueSnooze',GOAL_COMPLETE_KEY='homewallet.goalComplete';
  state.dueItems=[];state.dueChecked='';state.goalDone=null;state.goalCompleting=null;
  const dueToday=()=>isoDate();
  function dueSnoozed(){
    try{const saved=JSON.parse(localStorage.getItem(DUE_SNOOZE_KEY)||'{}');return saved.day===dueToday()&&Array.isArray(saved.keys)?new Set(saved.keys):new Set()}catch{return new Set()}
  }
  function dueSnooze(keys){
    try{const current=dueSnoozed();for(const key of keys)current.add(key);localStorage.setItem(DUE_SNOOZE_KEY,JSON.stringify({day:dueToday(),keys:[...current]}))}catch{}
  }
  const dueWhen=days=>days<0?`Quá hạn ${-days} ngày`:days===0?'Hôm nay đến hạn':days===1?'Ngày mai đến hạn':`Còn ${days} ngày`;
  const dueTone=days=>days<0?'danger':days<=1?'warn':'info';
  // Hóa đơn định kỳ cần nhắc: đang theo dõi, chưa trả kỳ này, KHÔNG bật tự ghi (kỳ tự ghi thì hệ thống đã lo), đến hạn trong 5 ngày tới hoặc vừa quá hạn 7 ngày. Hồ sơ tổng hợp chỉ xem nên không nhắc ghi.
  async function loadDueBills(){
    if(goalsGroupView())return [];
    const today=dueToday(),until=goalAddDays(today,GOAL_DUE_DAYS),from=goalAddDays(today,-7);
    try{
      const rows=(await api(`/bills?month=${currentMonth()}`)).data.rows;
      return rows.filter(row=>row.active&&!row.paid&&!row.rule?.auto&&/^\d{4}-\d{2}-\d{2}$/.test(row.nextDate||'')&&row.nextDate<=until&&row.nextDate>=from)
        .map(row=>({key:`bill:${row.id}:${row.nextDate}`,type:'bill',date:row.nextDate,daysLeft:goalDiff(today,row.nextDate),name:row.name,amount:Math.round(row.amountAvg||row.amountMax||row.amountMin||0),direction:row.rule?.direction==='income'?'in':'out',row}));
    }catch{return []}
  }
  async function loadDueItems(){
    const [goals,bills]=await Promise.all([api(`/goals/due?days=${GOAL_DUE_DAYS}`).then(result=>result.data).catch(()=>null),loadDueBills()]);
    const goalItems=(goals?.items||[]).map(item=>({key:`goal:${item.id}`,type:'goal',date:item.targetDate,daysLeft:item.daysLeft,name:item.name,goal:item}));
    state.dueItems=[...goalItems,...bills].sort((a,b)=>a.date.localeCompare(b.date)||a.name.localeCompare(b.name,'vi'));
    state.dueChecked=dueToday();
    return state.dueItems;
  }
  function dueRowHtml(item){
    const chip=`<span class="ins-chip ${dueTone(item.daysLeft)}">${dueWhen(item.daysLeft)}</span>`;
    if(item.type==='bill'){
      return `<div class="due-item" data-due-key="${esc(item.key)}"><span class="goal-icon" style="--goal-color:#0d9488"><i data-lucide="receipt-text"></i></span><div class="due-main"><div class="due-title"><b>${esc(item.name)}</b>${chip}</div><small>Thu chi định kỳ chưa ghi · ${formatDay(item.date)}${item.amount?` · ${item.direction==='in'?'thu':'chi'} ${money(item.amount)}`:''}</small>`
        +`<div class="due-actions"><button type="button" class="btn-save" data-due-action="bill-pay" data-key="${esc(item.key)}"><i data-lucide="pencil-line"></i> Ghi ngay</button><button type="button" class="btn-cancel" data-due-action="later" data-key="${esc(item.key)}">Để sau</button></div></div></div>`;
    }
    const goal=item.goal,where=goal.scopeId!==state.currentProfileId?`<span class="goal-owner">${esc(goal.scopeName)}</span>`:'';
    const amounts=`${goalVal(goal,goal.current)} / ${goalVal(goal,goal.presentTarget??goal.goalAmount)} (${Math.round(goal.percent)}%)`;
    return `<div class="due-item" data-due-key="${esc(item.key)}"><span class="goal-icon" style="--goal-color:${GOAL_COLORS[goal.color]||GOAL_COLORS.blue}"><i data-lucide="${esc(goal.icon||'target')}"></i></span><div class="due-main"><div class="due-title"><b>${esc(goal.name)}</b>${where}${chip}</div>`
      +`<small>Hạn ${formatDay(goal.targetDate)} · ${goal.achieved?'<b class="pos">Đã đạt mục tiêu</b>':`đã đạt ${amounts}`}</small>`
      +`<div class="due-actions"><button type="button" class="btn-save" data-due-action="goal-done" data-key="${esc(item.key)}"><i data-lucide="circle-check"></i> Hoàn thành</button>`
      +`<button type="button" class="btn-cancel" data-due-action="goal-pause" data-key="${esc(item.key)}" title="Không theo dõi nữa, giữ lại để mở lại sau"><i data-lucide="pause"></i> Tạm dừng</button>`
      +`<button type="button" class="btn-cancel" data-due-action="goal-archive" data-key="${esc(item.key)}" title="Cất đi để xem lại sau"><i data-lucide="archive"></i> Lưu trữ</button>`
      +`<button type="button" class="due-link" data-due-action="goal-open" data-key="${esc(item.key)}">Mở</button><button type="button" class="due-link" data-due-action="later" data-key="${esc(item.key)}">Để sau</button></div></div></div>`;
  }
  function renderDuePopup(){
    const snoozed=dueSnoozed(),items=state.dueItems.filter(item=>!snoozed.has(item.key));
    if(!items.length){$('#dueModal').classList.remove('open');return}
    const goals=items.filter(item=>item.type==='goal').length,bills=items.length-goals;
    $('#dueModalTitle').textContent=`Nhắc việc đến hạn (${items.length})`;
    $('#dueIntro').textContent=[goals?`${goals} mục tiêu cần xử lý`:'',bills?`${bills} khoản thu chi định kỳ chưa ghi`:''].filter(Boolean).join(' · ')+'. Hệ thống sẽ nhắc lại mỗi ngày cho tới khi bạn xử lý.';
    $('#dueList').innerHTML=items.map(dueRowHtml).join('');
    lucide.createIcons();
  }
  async function maybeShowDuePopup(force=false){
    if(!force&&state.dueChecked===dueToday())return;
    try{
      await loadDueItems();
      const snoozed=dueSnoozed();
      if(state.dueItems.some(item=>!snoozed.has(item.key))){renderDuePopup();$('#dueModal').classList.add('open')}
    }catch{}
  }
  const closeDuePopup=()=>{const keys=[...$$('#dueList [data-due-key]')].map(row=>row.dataset.dueKey);dueSnooze(keys);$('#dueModal').classList.remove('open')};
  const removeDueItem=key=>{state.dueItems=state.dueItems.filter(item=>item.key!==key);renderDuePopup()};
  const refreshGoalViews=()=>{if($('#page-goals').classList.contains('active')||state.goals)loadGoals();loadHomeGoals()};
  async function goalSetStatusIn(item,status,message){
    try{
      await api(`/goals/${item.id}?scope=${encodeURIComponent(item.scopeId)}`,{method:'PUT',body:JSON.stringify({status})});
      toast(message);removeDueItem(`goal:${item.id}`);refreshGoalViews();
    }catch(error){toast(error.message,true)}
  }
  // Điền sẵn form theo cấu hình của khoản định kỳ: loại thu/chi/chuyển, tài khoản, hạng mục, số tiền mỗi kỳ.
  async function openBillPay(bill){
    const rule=bill.rule,direction=rule?.direction||'expense',type=direction==='invest'?'transfer':direction==='income'?'income':'expense';
    if(!state.assets.length)try{state.assets=(await api('/accounts?type=asset')).data}catch(error){toast(`Không tải được danh sách tài khoản: ${error.message}`,true)}
    resetTransactionEdit();state.prefillAccountId=null;selectType(type);
    setAmountInput(Math.round(rule?.amount||bill.amountAvg||bill.amountMax||bill.amountMin)||'');
    $('#txnNote').value=bill.name;
    if(rule){
      if(type!=='income'){ensureAccountOption($('#txnSourceAccount'),rule.accountId);$('#txnSourceAccount').value=String(rule.accountId)}
      const destination=type==='income'?rule.accountId:type==='transfer'?rule.targetId:'';
      if(destination){ensureAccountOption($('#txnDestinationAccount'),destination);$('#txnDestinationAccount').value=String(destination)}
    }
    // Gắn dấu kỳ đang ghi (kỳ chưa trả kế tiếp) cho mọi khoản, kể cả ghi trước hạn: máy chủ coi kỳ đó là đã trả nên không nhắc quá hạn nữa,
    // và khoản tự động không bị ghi trùng kỳ đó.
    if(bill.nextDate)state.editingMarkers=`[WALLET_BILL_RUN]${JSON.stringify({bill:String(bill.id),due:bill.nextDate})}`;
    if(type==='expense'){await ensureBillOptions();$('#txnBill').value=String(bill.id);setAdvancedOpen(true)}
    $('#addTxnModal').classList.add('open');$('#txnAmount').focus();
    await ensureCategories();
    if(rule?.category&&type!=='transfer'){state.categoryTouched=true;renderCategories(rule.category,rule.subcategory||'')}
  }
  $('#dueList').addEventListener('click',async event=>{
    const button=event.target.closest('[data-due-action]');if(!button)return;
    const key=button.dataset.key,item=state.dueItems.find(entry=>entry.key===key);if(!item)return;
    const action=button.dataset.dueAction;
    if(action==='later'){dueSnooze([key]);removeDueItem(key);return}
    if(action==='goal-pause')return goalSetStatusIn(item.goal,'paused',`Đã tạm dừng “${item.name}”: không theo dõi nữa.`);
    if(action==='goal-archive')return goalSetStatusIn(item.goal,'archived',`Đã lưu trữ “${item.name}”.`);
    if(action==='goal-done'){$('#dueModal').classList.remove('open');return startGoalDone({...item.goal,fromPopup:true})}
    if(action==='goal-open'){
      closeDuePopup();
      if(item.goal.scopeId===state.currentProfileId){state.goalDetailId=String(item.goal.id);$('#nav-goals').click()}
      else{history.replaceState(null,'',`#goals-${item.goal.id}`);switchProfile(item.goal.scopeId)}
      return;
    }
    if(action==='bill-pay'){
      dueSnooze([key]);removeDueItem(key);$('#dueModal').classList.remove('open');
      return openBillPay(item.row);
    }
  });
  $('#closeDueModal').addEventListener('click',closeDuePopup);$('#dueLater').addEventListener('click',closeDuePopup);

  // ----- Hoàn thành mục tiêu: chọn ghi sổ đi kèm (chi tiêu / cho vay) hoặc chỉ đánh dấu -----
  // Ghi sổ dùng đúng màn hình "Thêm ghi chép" (điền sẵn số tiền, diễn giải, tài khoản) rồi mới đánh dấu hoàn thành; hủy ghi sổ thì mục tiêu vẫn đang theo đuổi.
  function goalDoneProfiles(item){
    const scope=state.profiles.find(profile=>profile.id===item.scopeId);
    if(!scope)return [];
    if(!scope.group)return [scope];
    return state.profiles.filter(profile=>!profile.group&&!profile.shared&&(scope.members||[]).includes(profile.name));
  }
  function startGoalDone(item){
    if(!item)return;
    state.goalDone=item;
    const save=isSavingKind(item.kind),profiles=save?goalDoneProfiles(item):[];
    $('#goalDoneTitle').textContent=`Hoàn thành “${item.name}”`;
    $('#goalDoneIntro').innerHTML=item.achieved?'Mục tiêu <b>đã đạt đủ</b>.':`Mục tiêu mới đạt <b>${Math.round(item.percent||0)}%</b> (${goalVal(item,item.current)} / ${goalVal(item,item.presentTarget??item.goalAmount)}). Bạn vẫn có thể đánh dấu hoàn thành.`;
    $('#goalDoneLedger').hidden=!save;
    if(save){
      $('#goalDoneAmount').value=Math.max(0,Math.round(item.current))||'';
      $('#goalDoneProfile').innerHTML=profiles.map(profile=>`<option value="${esc(profile.id)}">${esc(profile.name)}</option>`).join('');
      const ids=profiles.map(profile=>profile.id),linked=(item.links||[]).map(link=>link.profileId).find(id=>ids.includes(id));
      $('#goalDoneProfile').value=linked||(ids.includes(state.currentProfileId)?state.currentProfileId:ids[0]||'');
      // Mục tiêu cho vay: mặc định ghi cho vay; mục tiêu tiết kiệm/mua sắm: mặc định ghi chi tiêu.
      $(`#goalDoneLedger input[name="goalDoneMode"][value="${item.kind==='lend'?'lend':'expense'}"]`).checked=true;
    }
    syncGoalDone();
    $('#goalDoneModal').classList.add('open');
  }
  function syncGoalDone(){
    const item=state.goalDone;if(!item)return;
    const mode=isSavingKind(item.kind)?($('#goalDoneLedger input[name="goalDoneMode"]:checked')?.value||'none'):'none',ledger=mode!=='none';
    $('#goalDoneLedgerFields').hidden=!ledger;
    const profiles=$$('#goalDoneProfile option');$('#goalDoneProfileRow').hidden=profiles.length<2;
    $('#confirmGoalDone').innerHTML=ledger?'<i data-lucide="pencil-line"></i> Tiếp tục ghi sổ':'<i data-lucide="check"></i> Hoàn thành';
    $('#goalDoneHint').textContent=ledger?(goalsGroupView()||profiles.length>1?'Màn hình ghi chép mở ở hồ sơ bạn chọn (app sẽ chuyển hồ sơ nếu cần). Sau khi bạn lưu giao dịch, mục tiêu tự được đánh dấu hoàn thành; nếu hủy, mục tiêu vẫn đang theo đuổi.':'Màn hình ghi chép mở sẵn số tiền và diễn giải. Sau khi bạn lưu giao dịch, mục tiêu tự được đánh dấu hoàn thành; nếu hủy, mục tiêu vẫn đang theo đuổi.'):'Chỉ đánh dấu hoàn thành, không ghi giao dịch nào vào sổ.';
    lucide.createIcons();
  }
  // Quay lại popup nhắc (nếu còn mục chưa xử lý và chưa hoãn) sau khi đóng hộp thoại hoàn thành hoặc ghi sổ xong.
  function reopenDuePopup(){
    const snoozed=dueSnoozed();
    if(state.dueItems.some(item=>!snoozed.has(item.key))){renderDuePopup();$('#dueModal').classList.add('open')}
  }
  const closeGoalDone=()=>{const item=state.goalDone;state.goalDone=null;$('#goalDoneModal').classList.remove('open');if(item?.fromPopup)reopenDuePopup()};
  async function confirmGoalDone(){
    const item=state.goalDone;if(!item)return;
    const mode=isSavingKind(item.kind)?($('#goalDoneLedger input[name="goalDoneMode"]:checked')?.value||'none'):'none';
    if(mode==='none'){
      const button=$('#confirmGoalDone');button.disabled=true;
      try{await goalSetStatusIn({id:item.id,scopeId:item.scopeId},'done',`Chúc mừng! Mục tiêu “${item.name}” đã hoàn thành.`);closeGoalDone()}finally{button.disabled=false}
      return;
    }
    const amount=Number($('#goalDoneAmount').value),profileId=$('#goalDoneProfile').value;
    if(!(amount>0))return toast('Nhập số tiền ghi sổ lớn hơn 0.',true);
    if(!profileId)return toast('Chọn hồ sơ để ghi sổ.',true);
    const source=(item.links||[]).find(link=>link.profileId===profileId)?.accountId||'';
    const intent={goalId:item.id,scopeId:item.scopeId,name:item.name,type:mode,amount,profileId,sourceAccountId:source,fromPopup:Boolean(item.fromPopup)};
    state.goalDone=null;$('#goalDoneModal').classList.remove('open');
    if(state.currentProfileId===profileId&&!goalsGroupView())return openGoalLedger(intent);
    try{sessionStorage.setItem(GOAL_COMPLETE_KEY,JSON.stringify(intent))}catch{}
    toast('Đang chuyển sang hồ sơ để ghi sổ…');
    switchProfile(profileId);
  }
  async function openGoalLedger(intent){
    try{
      if(!state.assets.length)state.assets=(await api('/accounts?type=asset')).data;
      resetTransactionEdit();state.prefillAccountId=null;selectType(intent.type);
      setAmountInput(Math.round(intent.amount)||'');
      $('#txnNote').value=`Hoàn thành mục tiêu: ${intent.name}`;
      if(intent.sourceAccountId&&state.assets.some(account=>String(account.id)===String(intent.sourceAccountId))){ensureAccountOption($('#txnSourceAccount'),intent.sourceAccountId);$('#txnSourceAccount').value=String(intent.sourceAccountId)}
      state.goalCompleting={...intent,saved:false};
      $('#addTxnModal').classList.add('open');ensureCategories();$('#txnAmount').focus();
    }catch(error){toast(error.message,true)}
  }
  // Sau khi đổi hồ sơ (tải lại trang) để ghi sổ: mở màn hình ghi chép với ý định đã lưu.
  function resumeGoalCompletion(){
    let intent=null;
    try{intent=JSON.parse(sessionStorage.getItem(GOAL_COMPLETE_KEY)||'null');sessionStorage.removeItem(GOAL_COMPLETE_KEY)}catch{}
    if(!intent||intent.profileId!==state.currentProfileId||goalsGroupView())return false;
    openGoalLedger(intent);return true;
  }
  async function finishGoalCompletion(){
    const intent=state.goalCompleting;state.goalCompleting=null;if(!intent)return;
    try{
      await api(`/goals/${intent.goalId}?scope=${encodeURIComponent(intent.scopeId)}`,{method:'PUT',body:JSON.stringify({status:'done'})});
      toast(`Đã ghi sổ và hoàn thành mục tiêu “${intent.name}”.`);removeDueItem(`goal:${intent.goalId}`);refreshGoalViews();if(intent.fromPopup)reopenDuePopup();
    }catch(error){toast(`Đã ghi sổ nhưng chưa đánh dấu hoàn thành được: ${error.message}`,true)}
  }
  // Đóng màn hình ghi chép mà chưa lưu: giữ mục tiêu đang theo đuổi.
  new MutationObserver(()=>{
    if($('#addTxnModal').classList.contains('open')||!state.goalCompleting||state.goalCompleting.saved)return;
    const name=state.goalCompleting.name;state.goalCompleting=null;
    toast(`Chưa hoàn thành “${name}” vì chưa ghi sổ. Bạn có thể bấm Hoàn thành lại.`,true);
  }).observe($('#addTxnModal'),{attributes:true,attributeFilter:['class']});
  $('#goalDoneLedger').addEventListener('change',syncGoalDone);
  $('#closeGoalShare').addEventListener('click',closeGoalShare);$('#cancelGoalShare').addEventListener('click',closeGoalShare);$('#saveGoalShare').addEventListener('click',saveGoalShare);
  $('#closeGoalDone').addEventListener('click',closeGoalDone);$('#cancelGoalDone').addEventListener('click',closeGoalDone);
  $('#confirmGoalDone').addEventListener('click',confirmGoalDone);
  // Mở lại app sau nửa đêm (tab để mở nhiều giờ): kiểm tra lại các mục đến hạn của ngày mới.
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&state.booted&&state.dueChecked&&state.dueChecked!==dueToday())maybeShowDuePopup()});
  // ===== Cài đặt: mỗi mục là một phần tử của SETTINGS_SECTIONS, thêm mục mới chỉ cần thêm một dòng và một hàm vẽ =====
  // ownerOnly: chỉ tài khoản quản trị thấy mục này (máy chủ cũng chặn); mục khác người thường vẫn xem, chỉ đọc nếu không sửa được.
  const SETTINGS_SECTIONS=[
    {key:'categories',label:'Phân nhóm hạng mục chi',icon:'tags',load:async()=>{state.categoryGroupData=(await api('/category-groups')).data},render:()=>renderCategoryGroups()},
    {key:'budgets',label:'Ngân sách nhóm',icon:'wallet-cards',load:()=>loadBudgetSettings(),render:()=>renderBudgetSettings()},
    {key:'groups',label:'Nhóm hồ sơ',icon:'users',ownerOnly:true,load:async()=>{state.groupSettings=(await api('/profile-groups')).data},render:()=>renderGroupSettings()},
    {key:'roles',label:'Vai trò hồ sơ',icon:'user-cog',ownerOnly:true,load:async()=>{state.groupSettings=(await api('/profile-groups')).data},render:()=>renderProfileRoles()},
    {key:'aliases',label:'Bí danh',icon:'id-card',ownerOnly:true,load:async()=>{state.aliasSettings=(await api('/settings/aliases')).data},render:()=>renderAliasSettings()},
    {key:'security',label:'Đăng nhập',icon:'shield-check',load:async()=>{state.totp=(await api('/auth/totp')).data;state.totpSetup=null},render:()=>renderTotpSettings()},
    {key:'inflation',label:'Lạm phát',icon:'trending-up',load:async()=>{state.inflationSettings=(await api('/settings/inflation')).data;state.inflationDraft=state.inflationSettings.steps.map(step=>({...step}));state.inflationIndexDraft=(state.inflationSettings.indices||[]).map(item=>({...item}))},render:()=>renderInflationSettings()}
  ];
  // ----- Mục "Đăng nhập": bật đăng nhập bằng mã ứng dụng Authenticator (TOTP) cho chính tài khoản đang dùng -----
  // Mã chỉ dùng được khi truy cập qua máy này, mạng nội bộ hoặc Tailscale (kể cả địa chỉ HTTPS của Tailscale Serve), trên thiết bị đã từng đăng nhập
  // bằng mật khẩu; nơi khác vẫn cần mật khẩu (máy chủ kiểm, totp.isLocalNetwork + cookie thiết bị tin cậy).
  function renderTotpSettings(){
    const data=state.totp;if(!data)return '';
    const head=`<div class="settings-card-head"><h2>Đăng nhập bằng mã Authenticator</h2><p>Thay vì mật khẩu, nhập email và mã 6 số trong ứng dụng Authenticator trên điện thoại (Google Authenticator, Microsoft Authenticator, 1Password…). Chỉ dùng được khi truy cập qua Tailscale hoặc mạng nội bộ; nơi khác vẫn cần mật khẩu. Lần đầu trên mỗi thiết bị (kể cả app mới cài lên màn hình chính) phải đăng nhập bằng mật khẩu, từ lần sau mới dùng được mã. Mỗi mã chỉ dùng một lần. Đăng xuất <i>Mọi thiết bị</i> thì mọi thiết bị lại phải dùng mật khẩu lần đầu.</p></div>`;
    const net=(data.localNetwork?'':'<p class="settings-note neg">Bạn đang truy cập không qua Tailscale hay mạng nội bộ: vẫn bật được, nhưng ở đây phải đăng nhập bằng mật khẩu.</p>')
      +(data.localNetwork&&!data.trustedDevice?'<p class="settings-note">Thiết bị này chưa đăng nhập bằng mật khẩu lần nào nên lần tới vẫn phải dùng mật khẩu; từ lần sau đó mới dùng được mã.</p>':'');
    if(data.enabled)return `<div class="settings-card">${head}<p class="settings-note pos"><b>Đang bật</b> cho ${esc(data.email)} từ ${formatDay(data.enabledAt.slice(0,10))}${data.lastUsedAt?` · lần đăng nhập bằng mã gần nhất ${formatDay(data.lastUsedAt.slice(0,10))}`:''}.</p>${net}
      <div class="form-row"><label for="totpDisableCode">Tắt: nhập mã hiện tại trong ứng dụng</label><div class="totp-row"><input type="text" class="form-input totp-code" id="totpDisableCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456"><button type="button" class="btn-cancel" data-totp-action="disable">Tắt đăng nhập bằng mã</button></div></div></div>`;
    const setup=state.totpSetup;
    if(!setup)return `<div class="settings-card">${head}${net}<button type="button" class="btn-save" data-totp-action="setup"><i data-lucide="smartphone"></i> Bật đăng nhập bằng mã</button></div>`;
    return `<div class="settings-card">${head}${net}
      <ol class="totp-steps">
        <li><b>Quét mã QR bằng ứng dụng Authenticator</b> (trong ứng dụng chọn <i>Thêm</i> › <i>Quét mã QR</i>):
          <div class="totp-qr">${setup.qrSvg||''}</div>
          Đang mở trang này ngay trên điện thoại thì bấm <a href="${esc(setup.uri)}">Mở bằng ứng dụng Authenticator</a>. Không quét được thì chọn <i>Nhập khóa thiết lập</i>: tên tài khoản <b>${esc(data.email)}</b>, loại <i>Theo thời gian</i>, khóa:
          <div class="totp-secret" role="textbox" aria-readonly="true" aria-label="Khóa thiết lập (bấm để chọn cả khóa)" title="Bấm để chọn cả khóa rồi sao chép" data-totp-select>${esc(setup.secret)}</div></li>
        <li><b>Nhập mã 6 số</b> ứng dụng vừa hiện để xác nhận:
          <div class="totp-row"><input type="text" class="form-input totp-code" id="totpConfirmCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456"><button type="button" class="btn-save" data-totp-action="confirm">Xác nhận và bật</button><button type="button" class="btn-cancel" data-totp-action="cancel">Hủy</button></div></li>
      </ol><p class="settings-note">Khóa này chỉ hiện một lần và hết hạn sau 15 phút nếu chưa xác nhận. Đừng chụp gửi cho ai.</p></div>`;
  }
  $('#settingsContent').addEventListener('click',async event=>{
    // Khóa hiện dạng chữ tự xuống dòng (vừa màn hình điện thoại): bấm là chọn cả khóa để sao chép.
    const field=event.target.closest('[data-totp-select]');if(field){window.getSelection().selectAllChildren(field);return}
    const button=event.target.closest('[data-totp-action]');if(!button)return;
    const action=button.dataset.totpAction;button.disabled=true;
    try{
      if(action==='setup')state.totpSetup=(await api('/auth/totp/setup',{method:'POST',body:'{}'})).data;
      else if(action==='cancel')state.totpSetup=null;
      else if(action==='confirm'){await api('/auth/totp/confirm',{method:'POST',body:JSON.stringify({code:$('#totpConfirmCode').value})});state.totpSetup=null;toast('Đã bật đăng nhập bằng mã Authenticator.')}
      else if(action==='disable'){await api('/auth/totp/disable',{method:'POST',body:JSON.stringify({code:$('#totpDisableCode').value})});toast('Đã tắt đăng nhập bằng mã.')}
      if(action!=='setup'&&action!=='cancel')state.totp=(await api('/auth/totp')).data;
      $('#settingsContent').innerHTML=renderTotpSettings();lucide.createIcons();
    }catch(error){toast(error.message,true);button.disabled=false}
  });
  // ----- Mục "Bí danh": tên các thành viên khi gửi dữ liệu ra AI (MCP). comm-radar giữ bảng bí danh chuẩn của cả nhà;
  // ở đây chỉ nối mỗi hồ sơ với một người trong bảng đó (đổi bí danh ở comm-radar thì ví tự theo), hoặc đặt bí danh riêng.
  const ALIAS_SOURCE={link:'theo người đã nối ở comm-radar',shared:'trùng tên trong bảng chung',own:'bí danh riêng ở ví',env:'bí danh cũ trong cấu hình máy chủ','':'chưa có, đang dùng tên thật'};
  function renderAliasSettings(){
    const data=state.aliasSettings;if(!data)return '';
    const conn=data.connection,radar=data.radar,people=data.people||[],byKey=new Map(people.map(item=>[item.key,item]));
    const personLabel=item=>`${item.alias} (${item.names.slice(0,3).join(', ')}${item.names.length>3?'…':''})`;
    const radarNote=!radar?'<p class="settings-note">Chưa kết nối comm-radar: mỗi hồ sơ dùng bí danh riêng bên dưới, không có thì dùng tên thật.</p>'
      :radar.ok===false?`<p class="settings-note neg">Không đọc được bảng bí danh của comm-radar (${esc(radar.error||'lỗi')}).${people.length?' Đang dùng bản sao gần nhất.':''}</p>`
      :`<p class="settings-note pos">Đã đọc bảng bí danh chung: ${people.length} người${radar.version!=null?`, phiên bản ${esc(radar.version)}`:''}.</p>`;
    const connCard=`<div class="settings-card"><div class="settings-card-head"><h2>Kết nối comm-radar</h2><p>comm-radar giữ bảng bí danh chuẩn của cả 4 dự án. Ví chỉ đọc bảng đó qua API (không đụng vào dữ liệu của comm-radar). Địa chỉ thường có dạng <code>http://&lt;IP Tailscale của máy&gt;:8710/internal/aliases</code>; token là token đọc bảng bí danh của comm-radar (ALIASES_READ_TOKEN).${data.source==='env'?' Hiện đang dùng cấu hình cũ trong biến môi trường; điền ở đây thì cấu hình này thắng.':''}</p></div>${radarNote}
      <div class="form-row"><label for="aliasRadarUrl">Địa chỉ bảng bí danh</label><input type="url" class="form-input" id="aliasRadarUrl" value="${esc(conn.url)}" placeholder="http://100.x.y.z:8710/internal/aliases" autocomplete="off"></div>
      <div class="form-row"><label for="aliasRadarToken">Token đọc</label><input type="password" class="form-input" id="aliasRadarToken" value="" placeholder="${conn.hasToken?`Đã lưu (…${esc(conn.tokenTail)}), để trống để giữ nguyên`:'Dán token ở đây'}" autocomplete="off"></div>
      <div class="group-actions"><button type="button" class="btn-save" data-alias-action="connection"><i data-lucide="save"></i> Lưu kết nối</button>${conn.url?'<button type="button" class="btn-cancel" data-alias-action="check"><i data-lucide="refresh-cw"></i> Đọc lại bảng</button><button type="button" class="btn-cancel" data-alias-action="off">Ngắt kết nối</button>':''}</div></div>`;
    const pending=(data.members||[]).filter(member=>!member.linkedKey&&member.suggestions?.length===1&&byKey.has(member.suggestions[0]));
    const suggestCard=pending.length?`<div class="settings-card"><div class="settings-card-head"><h2>Gợi ý nối (${pending.length})</h2><p>Hồ sơ có tên giống một người trong bảng chung. Bấm <b>Đúng</b> để nối; sau đó đổi bí danh hay gộp người ở comm-radar thì ví tự theo.</p></div><ul class="cr-list">${pending.map(member=>{const person=byKey.get(member.suggestions[0]);return `<li><b>${esc(member.name)}</b> → ${esc(personLabel(person))} <button type="button" class="btn-save compact-btn" data-alias-link="${esc(member.id)}" data-alias-key="${esc(person.key)}">Đúng</button> <a href="#alias-${esc(member.id)}">Chọn khác</a></li>`}).join('')}</ul></div>`:'';
    const memberCards=(data.members||[]).map(member=>{
      const suggested=new Set(member.suggestions||[]);
      const option=item=>`<option value="${esc(item.key)}" ${item.key===member.linkedKey?'selected':''}>${esc(personLabel(item))}</option>`;
      const select=people.length?`<select class="form-select" data-alias-select="${esc(member.id)}" aria-label="Người trong bảng chung"><option value="">— Không nối —</option>${suggested.size?`<optgroup label="Gợi ý theo tên">${people.filter(item=>suggested.has(item.key)).map(option).join('')}</optgroup>`:''}<optgroup label="Tất cả bí danh">${people.filter(item=>!suggested.has(item.key)).map(option).join('')}</optgroup></select>`:'<p class="settings-note">Chưa có bảng chung để nối.</p>';
      return `<div class="settings-card" id="alias-${esc(member.id)}"><div class="settings-card-head"><h2>${esc(member.name)}</h2><p>Gửi ra AI là <b>${esc(member.alias||member.name)}</b>, ${esc(ALIAS_SOURCE[member.aliasSource]||'')}.</p></div>
        ${member.lost?'<p class="settings-note neg">Người đã nối không còn trong bảng chung của comm-radar. Chọn lại người khác hoặc bỏ nối.</p>':''}
        <div class="form-row"><label>Nối với người trong comm-radar</label>${select}</div>
        <details${member.own?' open':''}><summary>Bí danh riêng ở ví (dùng khi không nối và tên không có trong bảng chung)</summary><div class="totp-row"><input type="text" class="form-input" maxlength="40" value="${esc(member.own||'')}" data-alias-own-input="${esc(member.id)}" placeholder="Vd. Bố" aria-label="Bí danh riêng"><button type="button" class="btn-save compact-btn" data-alias-own="${esc(member.id)}">Lưu</button></div></details></div>`;
    }).join('');
    const relatedCard=renderRelatedAliases(data,people,byKey,personLabel);
    return `<div class="settings-card"><div class="settings-card-head"><h2>Bí danh khi gửi ra AI</h2><p>Khi Claude hay ChatGPT đọc ví qua MCP, tên thành viên được thay bằng bí danh. Thứ tự: hồ sơ đã nối với một người ở comm-radar → tên trùng trong bảng chung → bí danh riêng ở ví → tên thật. Thay đổi có hiệu lực trong khoảng một phút, không cần sửa cấu hình máy chủ.</p></div></div>${connCard}${suggestCard}${memberCards||'<div class="settings-card"><p class="settings-note">Chưa có hồ sơ thành viên nào.</p></div>'}${relatedCard}`;
  }
  // Người liên quan (vay nợ, hiếu hỉ): comm-radar gợi ý (khớp chữ, hoặc LLM trên máy xét khi rảnh), bấm Đúng mới nối.
  const RELATED_SOURCE={debt:'Vay nợ',gift:'Hiếu hỉ'},RELATED_BY={code:'khớp chữ',llm:'LLM trên máy xét',name:'trùng tên'};
  function renderRelatedAliases(data,people,byKey,personLabel){
    const related=data.related||[];if(!related.length)return '';
    const tags=item=>item.sources.map(source=>RELATED_SOURCE[source]||source).join(' · ');
    const suggested=related.filter(item=>!item.linkedKey&&item.suggestion&&byKey.has(item.suggestion.key));
    const linked=related.filter(item=>item.linkedKey&&!item.lost);
    const lost=related.filter(item=>item.lost);
    const free=related.filter(item=>!item.linkedKey&&!item.suggestion);
    const waiting=free.filter(item=>item.pending).length;
    const nameAttr=item=>`data-related-name="${esc(item.name)}"`;
    const suggestList=suggested.length?`<h3>Gợi ý (${suggested.length})</h3><ul class="cr-list">${suggested.map(item=>{const person=byKey.get(item.suggestion.key);return `<li><b>${esc(item.name)}</b> <span class="settings-note">${esc(tags(item))}</span> → ${esc(personLabel(person))} <span class="settings-note">(${esc(RELATED_BY[item.suggestion.by]||'gợi ý')})</span> <button type="button" class="btn-save compact-btn" data-related-action="link" ${nameAttr(item)} data-related-key="${esc(person.key)}">Đúng</button> <button type="button" class="btn-cancel compact-btn" data-related-action="reject" ${nameAttr(item)} data-related-key="${esc(person.key)}">Không phải</button></li>`}).join('')}</ul>`:'';
    const linkedList=linked.length?`<h3>Đã nối (${linked.length})</h3><ul class="cr-list">${linked.map(item=>`<li><b>${esc(item.name)}</b> <span class="settings-note">${esc(tags(item))}</span> → gửi ra AI là <b>${esc(item.alias)}</b> <button type="button" class="btn-cancel compact-btn" data-related-action="unlink" ${nameAttr(item)}>Bỏ nối</button></li>`).join('')}</ul>`:'';
    const lostList=lost.length?`<p class="settings-note neg">Người đã nối không còn trong bảng chung của comm-radar: ${lost.map(item=>esc(item.name)).join(', ')}. Nối lại bên dưới hoặc bỏ nối.</p><ul class="cr-list">${lost.map(item=>`<li><b>${esc(item.name)}</b> <button type="button" class="btn-cancel compact-btn" data-related-action="unlink" ${nameAttr(item)}>Bỏ nối</button></li>`).join('')}</ul>`:'';
    const manual=people.length?`<details><summary>Nối tay một tên khác (${free.length+lost.length} tên chưa nối${waiting?`, ${waiting} tên đang chờ LLM trên máy xét`:''})</summary>
      <div class="form-row"><label for="relatedName">Tên trong ví</label><input type="text" class="form-input" id="relatedName" list="relatedNames" maxlength="100" autocomplete="off" placeholder="Gõ để tìm"><datalist id="relatedNames">${[...free,...lost].map(item=>`<option value="${esc(item.name)}">${esc(tags(item))}</option>`).join('')}</datalist></div>
      <div class="form-row"><label for="relatedPerson">Người trong comm-radar</label><select class="form-select" id="relatedPerson"><option value="">— Chọn —</option>${people.map(item=>`<option value="${esc(item.key)}">${esc(personLabel(item))}</option>`).join('')}</select></div>
      <div class="group-actions"><button type="button" class="btn-save" data-related-action="manual">Nối</button></div></details>`:'<p class="settings-note">Kết nối comm-radar ở trên để nối người liên quan.</p>';
    return `<div class="settings-card"><div class="settings-card-head"><h2>Người liên quan (vay nợ, hiếu hỉ)</h2><p>Người trong sổ vay nợ và sổ hiếu hỉ cũng được che bằng bí danh của comm-radar khi đã nối. comm-radar gợi ý: khớp chữ trước, tên khó thì LLM trên máy xét lúc rảnh (mở lại trang này sau để thấy). Chỉ là gợi ý, bấm <b>Đúng</b> mới nối; <b>Không phải</b> thì không gợi ý người đó cho tên này nữa. Tên chưa nối mà trùng tên trong bảng chung vẫn dùng bí danh đó, còn lại đi tên thật.</p></div>${suggestList}${linkedList}${lostList}${manual}</div>`;
  }
  async function aliasPost(body,message){
    try{state.aliasSettings=(await api('/settings/aliases',{method:'POST',body:JSON.stringify(body)})).data;if(message)toast(message)}
    catch(error){toast(error.message,true)}
    $('#settingsContent').innerHTML=renderAliasSettings();lucide.createIcons();
  }
  $('#settingsContent').addEventListener('click',async event=>{
    const related=event.target.closest('[data-related-action]');
    if(related){
      const kind=related.dataset.relatedAction,name=related.dataset.relatedName;
      if(kind==='manual'){
        const manualName=$('#relatedName')?.value.trim(),key=$('#relatedPerson')?.value;
        if(!manualName||!key)return toast('Chọn tên trong ví và người trong comm-radar.',true);
        related.disabled=true;
        return aliasPost({action:'related-link',name:manualName,key},'Đã nối.');
      }
      related.disabled=true;
      if(kind==='link')return aliasPost({action:'related-link',name,key:related.dataset.relatedKey},'Đã nối.');
      if(kind==='reject')return aliasPost({action:'related-reject',name,key:related.dataset.relatedKey},'Đã bỏ gợi ý này.');
      return aliasPost({action:'related-link',name,key:''},'Đã bỏ nối.');
    }
    const action=event.target.closest('[data-alias-action]'),link=event.target.closest('[data-alias-link]'),own=event.target.closest('[data-alias-own]');
    if(!action&&!link&&!own)return;
    (action||link||own).disabled=true;
    if(action){
      const kind=action.dataset.aliasAction;
      if(kind==='connection')return aliasPost({action:'connection',url:$('#aliasRadarUrl').value,token:$('#aliasRadarToken').value},'Đã lưu kết nối comm-radar.');
      if(kind==='off')return aliasPost({action:'off'},'Đã ngắt kết nối comm-radar.');
      return aliasPost({action:'check'});
    }
    if(link)return aliasPost({action:'link',profileId:link.dataset.aliasLink,key:link.dataset.aliasKey},'Đã nối hồ sơ.');
    const input=[...document.querySelectorAll('[data-alias-own-input]')].find(item=>item.dataset.aliasOwnInput===own.dataset.aliasOwn);
    return aliasPost({action:'own',profileId:own.dataset.aliasOwn,alias:input?.value||''},'Đã lưu bí danh riêng.');
  });
  $('#settingsContent').addEventListener('change',event=>{
    const select=event.target.closest('[data-alias-select]');if(!select)return;
    aliasPost({action:'link',profileId:select.dataset.aliasSelect,key:select.value},select.value?'Đã nối hồ sơ.':'Đã bỏ nối.');
  });
  // ----- Mục "Lạm phát": các mốc %/năm dùng chung cho mọi mục tiêu bật "Tính lạm phát" (mục tiêu không tự đặt mức riêng, nên mọi mục tiêu cùng một giả định) -----
  function inflationPreviewHtml(draft){
    let steps;try{steps=GOALS.cleanInflationSteps(draft.filter(step=>step.from!==''||step.rate!==''))}catch(error){return `<p class="settings-note neg">${esc(error.message)}</p>`}
    if(!steps.length)return '<p class="settings-note">Chưa có mốc nào: mục tiêu chưa bật được “Tính lạm phát”.</p>';
    const today=isoDate(),base=100_000_000;
    const cells=[5,10,20].map(years=>{const to=goalAddMonths(today,years*12),factor=GOALS.inflationFactor(steps,today,to);return `<div class="report-metric"><span>Sau ${years} năm (${formatDay(to)})</span><strong>${money(Math.round(base*factor/1000)*1000)}</strong><small>bình quân ${numberText(GOALS.averageInflation(steps,today,to),2)}%/năm</small></div>`});
    return `<p class="settings-note">Một món giá ${money(base)} hôm nay sẽ cần khoảng:</p><div class="report-metric-grid">${cells.join('')}</div>`;
  }
  function renderInflationSettings(){
    const data=state.inflationSettings;if(!data)return '';
    const edit=data.canEdit,draft=state.inflationDraft||[];
    const rows=draft.map((step,index)=>`<tr><td>${edit?`<input type="number" class="form-input" style="max-width:110px" min="2000" max="2100" step="1" inputmode="numeric" value="${esc(step.from)}" data-inflation-field="from" data-index="${index}" aria-label="Từ năm">`:esc(step.from)}</td>`
      +`<td>${edit?`<input type="number" class="form-input" style="max-width:110px" min="0" max="30" step="0.1" inputmode="decimal" value="${esc(step.rate)}" data-inflation-field="rate" data-index="${index}" aria-label="Lạm phát %/năm">`:`${numberText(step.rate,2)}%`}</td>`
      +`<td class="muted">${index===0?'cả các năm trước đó':''}</td><td>${edit?`<button type="button" class="btn-cancel compact-btn" data-inflation-remove="${index}">Xóa</button>`:''}</td></tr>`).join('');
    return `<div class="settings-card"><div class="settings-card-head"><h2>Lạm phát</h2><p>Mức lạm phát giá dùng chung cho cả hệ thống: mục tiêu tiết kiệm có bật “Tính lạm phát” (số tiền bạn nhập là giá hôm nay, số cần có khi tới hạn được nhân theo các mốc dưới đây) và mọi khoản chọn “Lạm phát chung” trong bảng bóc tách chi phí của mục tiêu. Mỗi mốc áp dụng từ đầu năm đó tới mốc kế tiếp; các năm trước mốc đầu tiên dùng mức của mốc đầu tiên. Đổi mốc thì mọi mục tiêu tự tính lại.${edit?'':` Chỉ ${adminText()} sửa được.`}</p></div>`
      +`<div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Từ năm</th><th>Lạm phát (%/năm)</th><th></th><th></th></tr></thead><tbody>${rows||'<tr><td colspan="4" class="muted">Chưa có mốc nào.</td></tr>'}</tbody></table></div>`
      +(edit?`<div class="group-actions"><button type="button" class="btn-cancel" data-inflation-add><i data-lucide="plus"></i> Thêm mốc</button><button type="button" class="btn-save" data-inflation-save><i data-lucide="save"></i> Lưu</button></div>`:'')
      +`<div id="inflationPreview" class="inflation-preview">${inflationPreviewHtml(draft)}</div></div>`+inflationIndicesHtml();
  }
  // Mức tăng giá riêng dùng chung (bảng bóc tách chi phí của mục tiêu): loại chi tăng khác lạm phát chung, vd. học phí đại học. Mục tiêu chỉ chọn mức, không đặt % riêng.
  function inflationIndicesHtml(){
    const edit=state.inflationSettings.canEdit,draft=state.inflationIndexDraft||[];
    const rows=draft.map((item,index)=>`<tr><td>${edit?`<input type="text" class="form-input" maxlength="80" value="${esc(item.label)}" data-index-field="label" data-index="${index}" aria-label="Tên mức tăng giá" placeholder="Vd. Học phí đại học">`:esc(item.label)}</td>`
      +`<td>${edit?`<input type="number" class="form-input" style="max-width:110px" min="-20" max="60" step="0.1" inputmode="decimal" value="${esc(item.rate)}" data-index-field="rate" data-index="${index}" aria-label="%/năm">`:`${numberText(item.rate,2)}%`}</td>`
      +`<td class="muted">${item.usedBy?.length?esc(item.usedBy.join(', ')):'—'}</td><td>${edit?`<button type="button" class="btn-cancel compact-btn" data-index-remove="${index}"${item.usedBy?.length?' disabled title="Đang dùng ở mục tiêu: đổi các khoản đó sang mức khác trước"':''}>Xóa</button>`:''}</td></tr>`).join('');
    return `<div class="settings-card"><div class="settings-card-head"><h2>Mức tăng giá riêng</h2><p>Cho loại chi tăng nhanh/chậm hơn lạm phát chung, vd. “Học phí đại học” 8%/năm. Dùng chung cho mọi bảng bóc tách chi phí của mục tiêu: mỗi khoản chi chỉ chọn lạm phát chung, một mức ở đây hoặc không tăng giá. Đổi % thì mọi mục tiêu dùng mức đó tự tính lại.${edit?'':` Chỉ ${adminText()} sửa được.`}</p></div>`
      +`<div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Tên</th><th>%/năm</th><th>Đang dùng ở mục tiêu</th><th></th></tr></thead><tbody>${rows||'<tr><td colspan="4" class="muted">Chưa có mức riêng nào.</td></tr>'}</tbody></table></div>`
      +(edit?`<div class="group-actions"><button type="button" class="btn-cancel" data-index-add><i data-lucide="plus"></i> Thêm mức</button><button type="button" class="btn-save" data-index-save><i data-lucide="save"></i> Lưu</button></div>`:'')+'</div>';
  }
  $('#settingsContent').addEventListener('input',event=>{
    const field=event.target.dataset?.indexField;if(!field||!state.inflationIndexDraft)return;
    const item=state.inflationIndexDraft[Number(event.target.dataset.index)];if(!item)return;
    item[field]=field==='rate'?(event.target.value===''?'':Number(event.target.value)):event.target.value;
  });
  $('#settingsContent').addEventListener('click',async event=>{
    const add=event.target.closest('[data-index-add]'),remove=event.target.closest('[data-index-remove]'),save=event.target.closest('[data-index-save]');
    if(!add&&!remove&&!save)return;
    if(add)state.inflationIndexDraft.push({label:'',rate:''});
    if(remove)state.inflationIndexDraft.splice(Number(remove.dataset.indexRemove),1);
    if(save){
      save.disabled=true;
      try{
        const indices=(await api('/settings/inflation',{method:'PUT',body:JSON.stringify({indices:state.inflationIndexDraft.filter(item=>String(item.label).trim()||item.rate!=='').map(({id,label,rate})=>({id,label,rate}))})})).data.indices;
        state.inflationSettings.indices=indices;state.inflationIndexDraft=indices.map(item=>({...item}));state.goalOptions=null;if(state.goals?.meta)state.goals.meta.inflation={...state.goals.meta.inflation,indices};
        toast('Đã lưu mức tăng giá riêng. Mục tiêu dùng các mức này được tính lại.');
      }catch(error){toast(error.message,true)}finally{save.disabled=false}
    }
    $('#settingsContent').innerHTML=renderInflationSettings();lucide.createIcons();
  });
  $('#settingsContent').addEventListener('input',event=>{
    const field=event.target.dataset?.inflationField;if(!field||!state.inflationDraft)return;
    const step=state.inflationDraft[Number(event.target.dataset.index)];if(!step)return;
    step[field]=event.target.value===''?'':Number(event.target.value);$('#inflationPreview').innerHTML=inflationPreviewHtml(state.inflationDraft);
  });
  $('#settingsContent').addEventListener('click',async event=>{
    const add=event.target.closest('[data-inflation-add]'),remove=event.target.closest('[data-inflation-remove]'),save=event.target.closest('[data-inflation-save]');
    if(!add&&!remove&&!save)return;
    if(add){const last=state.inflationDraft.at(-1);state.inflationDraft.push({from:last?Number(last.from)+1:Number(isoDate().slice(0,4)),rate:last?last.rate:''})}
    if(remove)state.inflationDraft.splice(Number(remove.dataset.inflationRemove),1);
    if(save){
      save.disabled=true;
      try{
        const steps=(await api('/settings/inflation',{method:'PUT',body:JSON.stringify({steps:state.inflationDraft.filter(step=>step.from!==''||step.rate!=='')})})).data.steps;
        state.inflationSettings.steps=steps;if(state.goals?.meta)state.goals.meta.inflation={...state.goals.meta.inflation,steps};state.inflationDraft=steps.map(step=>({...step}));state.goalOptions=null;toast('Đã lưu các mốc lạm phát. Mục tiêu có bật lạm phát được tính lại theo mốc mới.');
      }catch(error){toast(error.message,true)}finally{save.disabled=false}
    }
    $('#settingsContent').innerHTML=renderInflationSettings();lucide.createIcons();
  });
  // Người không phải quản trị: ẩn mục chỉ dành cho quản trị; mục mở mặc định là Đăng nhập (link cũ #settings-groups cũng về đó).
  const settingsSections=()=>SETTINGS_SECTIONS.filter(item=>!item.ownerOnly||state.session?.owner);
  const settingsSection=()=>{const list=settingsSections();return list.find(item=>item.key===state.settingsSection)||(state.session?.owner?list[0]:list.find(item=>item.key==='security'))||list[0]};
  function renderSettingsNav(){
    $('#settingsNav').innerHTML=settingsSections().map(item=>`<button type="button" class="settings-nav-item ${item.key===settingsSection().key?'active':''}" data-settings-section="${item.key}"><i data-lucide="${item.icon}"></i><span>${esc(item.label)}</span></button>`).join('');
    lucide.createIcons();
  }
  async function loadSettings(){
    if(!state.session)await loadProfiles();
    const section=settingsSection();renderSettingsNav();
    $('#settingsContent').innerHTML='<div class="api-empty">Đang tải dữ liệu...</div>';
    try{await section.load();$('#settingsContent').innerHTML=section.render();lucide.createIcons()}
    catch(error){$('#settingsContent').innerHTML=`<div class="api-empty api-error">${esc(error.message)}</div>`;toast(error.message,true)}
  }
  $('#settingsNav').addEventListener('click',event=>{const item=event.target.closest('[data-settings-section]');if(!item||item.dataset.settingsSection===settingsSection().key)return;state.settingsSection=item.dataset.settingsSection;history.replaceState(null,'',`#settings-${state.settingsSection}`);loadSettings()});
  // Mục "Phân nhóm hạng mục chi": dùng chung cho mọi hồ sơ; chỉ nhóm "Chi phí sinh hoạt" được tính vào mẫu số của số tháng sống được.
  const groupLabel=key=>state.categoryGroupData?.groups.find(group=>group.key===key)?.label||key;
  const plainText=value=>String(value||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').trim();
  const categoryMatches=(searchText,group)=>{const filter=state.categoryFilter||{};return (!filter.query||searchText.includes(plainText(filter.query)))&&(!filter.group||group===filter.group)};
  const categoryCountText=(shown,total)=>shown===total?`${total} hạng mục`:`${shown}/${total} hạng mục`;
  // Hạng mục không phải chi phí: liệt kê theo lý do để biết vì sao không có trong bảng phân nhóm.
  function categoryNonExpenseHtml(items){
    if(!items.length)return '';
    const byLabel=new Map();for(const item of items)byLabel.set(item.label,[...(byLabel.get(item.label)||[]),item.name]);
    return `<div class="settings-note category-excluded"><b>Không phân nhóm vì không phải chi phí</b> (${items.length} hạng mục; không tính vào chi tiêu, chi phí sinh hoạt hay ngân sách ở mọi báo cáo):<ul>${[...byLabel].map(([label,names])=>`<li><b>${esc(label)}:</b> ${names.map(esc).join(', ')}</li>`).join('')}</ul></div>`;
  }
  function renderCategoryGroups(){
    const data=state.categoryGroupData;if(!data)return '';
    const filter=state.categoryFilter||(state.categoryFilter={query:'',group:''}),profiles=data.profiles,usageOf=(row,profileId)=>row.usage[profileId]?.amount||0;
    const totalOf=(group,profileId)=>data.rows.filter(row=>row.group===group.key).reduce((sum,row)=>sum+usageOf(row,profileId),0)+(group.key==='living'?data.uncategorized[profileId]||0:0);
    const summary=data.groups.filter(group=>group.key==='living'||profiles.some(profile=>totalOf(group,profile.id)>0));
    const hasUncategorized=profiles.some(profile=>data.uncategorized[profile.id]>0);
    const rowCells=row=>profiles.map(profile=>`<td class="num-col">${usageOf(row,profile.id)>0?money(usageOf(row,profile.id)):'<span class="muted">—</span>'}</td>`).join('');
    const rows=data.rows.map(row=>{const search=plainText(row.name),visible=categoryMatches(search,row.group);
      return `<tr data-category-row data-search="${esc(search)}" data-group="${row.group}" ${visible?'':'hidden'}><td>${esc(row.name)}${row.custom?'':' <small class="muted">mặc định</small>'}</td>${rowCells(row)}<td><select class="form-select compact" data-category-group="${esc(row.name)}" ${data.canEdit===false?'disabled':''}>${data.groups.map(group=>`<option value="${group.key}" ${group.key===row.group?'selected':''}>${esc(group.label)}</option>`).join('')}</select></td></tr>`}).join('');
    const uncategorizedRow=hasUncategorized?`<tr data-category-row data-search="chua co hang muc" data-group="living" ${categoryMatches('chua co hang muc','living')?'':'hidden'}><td><i>(Chưa có hạng mục)</i></td>${profiles.map(profile=>`<td class="num-col">${data.uncategorized[profile.id]>0?money(data.uncategorized[profile.id]):'<span class="muted">—</span>'}</td>`).join('')}<td>${esc(groupLabel('living'))} <small class="muted">cố định</small></td></tr>`:'';
    const visibleCount=data.rows.filter(row=>categoryMatches(plainText(row.name),row.group)).length+(hasUncategorized&&categoryMatches('chua co hang muc','living')?1:0);
    return `<div class="settings-card"><div class="settings-card-head"><h2>Phân nhóm hạng mục chi</h2><p><b>Áp dụng chung cho mọi hồ sơ, nhóm và mọi báo cáo</b> (Sức khỏe, Tự do tài chính kể cả diễn biến các tháng trước, Chi tiêu theo hạng mục, Ngân sách, Cố vấn), có hiệu lực ngay. Chỉ nhóm “Chi phí sinh hoạt” được tính vào chi phí sinh hoạt, tức mẫu số của số tháng sống được. Các nhóm khác (đầu tư, khấu hao, tài chính...) vẫn là chi tiêu nhưng không tính vào đó. Thiết lập này <b>dùng chung cho tất cả hồ sơ</b> (${profiles.map(profile=>esc(profile.name)).join(', ')}): mỗi hạng mục chỉ cần chọn nhóm một lần. Chi tiêu là trung bình mỗi tháng trong ${data.window} tháng gần nhất, tách theo từng hồ sơ.</p>${data.canEdit===false?`<p class="settings-note">Chế độ chỉ đọc: chỉ ${adminText()} đổi được phân nhóm. Bảng chỉ tính các hồ sơ của bạn.</p>`:''}</div>
      <div class="health-table-wrap"><table class="invest-table category-summary"><thead><tr><th>Tổng theo nhóm (TB/tháng)</th>${profiles.map(profile=>`<th class="num-col">${esc(profile.name)}</th>`).join('')}</tr></thead><tbody>${summary.map(group=>`<tr class="${group.key==='living'?'is-living':''}"><td>${esc(group.label)}</td>${profiles.map(profile=>`<td class="num-col">${money(totalOf(group,profile.id))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <div class="settings-toolbar"><input type="search" class="form-input compact" id="categorySearch" placeholder="Tìm hạng mục..." value="${esc(filter.query)}" autocomplete="off"><select class="form-select compact" id="categoryGroupFilter"><option value="">Tất cả nhóm</option>${data.groups.map(group=>`<option value="${group.key}" ${group.key===filter.group?'selected':''}>${esc(group.label)}</option>`).join('')}</select><span class="muted" id="categoryCount">${categoryCountText(visibleCount,data.rows.length+(hasUncategorized?1:0))}</span></div>
      <div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Hạng mục chi</th>${profiles.map(profile=>`<th class="num-col">${esc(profile.name)}</th>`).join('')}<th>Nhóm</th></tr></thead><tbody>${rows}${uncategorizedRow}</tbody></table></div>
      ${categoryNonExpenseHtml(data.nonExpense||[])}
      ${data.errors.map(item=>`<p class="settings-note api-error">Không tải được hạng mục của hồ sơ ${esc(item.profile)}: ${esc(item.message)}</p>`).join('')}</div>`;
  }
  function applyCategoryFilter(){
    const rows=$$('#settingsContent [data-category-row]');let shown=0;
    rows.forEach(row=>{const visible=categoryMatches(row.dataset.search,row.dataset.group);row.hidden=!visible;if(visible)shown++});
    const count=$('#categoryCount');if(count)count.textContent=categoryCountText(shown,rows.length);
  }
  // ===== Cài đặt › Ngân sách nhóm (chủ): mỗi nhóm có bộ ngân sách riêng; Báo cáo › Ngân sách chỉ để xem =====
  const bsApi=path=>`${path}${path.includes('?')?'&':'?'}group=${encodeURIComponent(state.budgetSettingsGroup)}`;
  async function loadBudgetSettings(){
    const list=(await api(state.session?.owner?'/group-budgets?all=1':'/group-budgets')).data;state.budgetSettings=list;
    const pick=list.groups.find(group=>group.id===state.budgetSettingsGroup)||list.groups.find(group=>group.id===list.currentId)||list.groups.find(group=>group.hasBudget)||list.groups[0];
    state.budgetSettingsGroup=pick?.id||'';
    state.budgetSettingsData=state.budgetSettingsGroup?(await api(`/group-budget?group=${encodeURIComponent(state.budgetSettingsGroup)}&month=${currentMonth()}`)).data:null;
  }
  const bsEdit=(item,step=100000,deletable=true)=>!state.budgetSettingsData?.canEdit?`<div class="bs-edit bs-value">${item.limit>0?`<b>${money(item.limit)}</b>`:'<span class="muted">Chưa đặt</span>'}</div>`:`<div class="bs-edit"><div class="amount-input"><input type="number" min="0" step="${step}" data-bs-input="${esc(item.scope)}" value="${item.limit||''}" placeholder="${item.suggested||0}"><span class="currency">đ</span></div><button type="button" class="btn-save compact-btn" data-bs-save="${esc(item.scope)}">Lưu</button>${item.suggested>0&&item.limit!==item.suggested?`<button type="button" class="btn-cancel compact-btn" data-bs-suggest="${esc(item.scope)}" data-amount="${item.suggested}" title="Chi bình quân 12 tháng đã bỏ tháng đột biến">Gợi ý ${money(item.suggested)}</button>`:''}${deletable&&item.limit>0?`<button type="button" class="btn-cancel compact-btn" data-bs-delete="${esc(item.scope)}">Bỏ</button>`:''}</div>`;
  const bsAverage=item=>item.average>0?`${money(Math.round(item.average))}${item.spike?`<small class="muted">đã bỏ ${monthShort(item.spike.month)} (${money(Math.round(item.spike.amount))})</small>`:''}`:'<span class="muted">—</span>';
  function renderBudgetSettings(){
    const list=state.budgetSettings;if(!list)return '';
    const data=state.budgetSettingsData,groupOptions=list.groups.map(group=>`<option value="${esc(group.id)}" ${group.id===state.budgetSettingsGroup?'selected':''}>${esc(group.name)}${group.hasBudget?'':' · chưa thiết lập'}</option>`).join('');
    const head=`<div class="settings-card"><div class="settings-card-head"><h2>Ngân sách nhóm</h2><p>Mỗi nhóm hồ sơ (ví dụ “Cả nhà”, “Chồng + quỹ riêng”) có bộ ngân sách riêng, tính tự động từ chi sinh hoạt thật của các thành viên: <b>quỹ chung</b> theo tháng, <b>phần của từng thành viên</b>, từng <b>hạng mục</b> theo tháng và <b>hạn mức theo năm</b> (hạng mục chỉ theo năm, chi đột xuất). Quỹ chung là giới hạn thật; phần thành viên để biết ai đang dùng nhiều. Báo cáo › Ngân sách chỉ để xem tình hình.</p></div>${list.groups.length?`<div class="bs-toolbar"><label class="bs-group"><span>Nhóm</span><select class="form-select" data-bs-group>${groupOptions}</select></label>${data?`<span class="muted">Thành viên: ${data.memberLabels.map(esc).join(', ')}</span>`:''}<a href="#reports-budget" class="card-link" data-bs-report>Xem báo cáo ngân sách →</a></div>`:''}</div>`;
    if(!list.groups.length||!data)return head+'<div class="settings-card"><div class="api-empty">Chưa có nhóm nào. Tạo nhóm ở Cài đặt › Nhóm hồ sơ rồi quay lại đây.</div></div>';
    const living=data.living,over=data.allocated>living.limit&&living.limit>0;
    const livingCard=`<div class="settings-card"><div class="settings-card-head"><h2>Chi sinh hoạt theo tháng (quỹ chung)</h2><p>Hạn mức một tháng cho mọi chi sinh hoạt của nhóm. ${living.average>0?`Chi bình quân 12 tháng: <b>${money(Math.round(living.average))}</b>/tháng${living.spike?` (đã bỏ tháng đột biến ${monthShort(living.spike.month)} ${money(Math.round(living.spike.amount))})`:''}.`:'Chưa có dữ liệu 12 tháng.'} Tháng này đã chi ${money(living.spent)}${living.limit>0?` (${Math.round(living.percent)}%)`:''}.</p></div>${bsEdit(living,100000,false)}<div class="bs-actions"><button type="button" class="btn-save compact-btn" data-bs-reset title="Đặt quỹ chung, thành viên, hạng mục và chi đột xuất theo gợi ý; giữ ngưỡng, từ khóa, hạng mục luôn tính tháng và hạng mục theo năm">Áp dụng gợi ý cho mọi mục</button>${data.hasBudget?'<button type="button" class="btn-cancel compact-btn" data-bs-clear>Xóa toàn bộ ngân sách của nhóm</button>':''}</div></div>`;
    const memberRows=data.members.map(item=>`<tr><td><b>${esc(item.label)}</b><small class="muted">${esc(item.profileName)}</small></td><td class="num-col">${bsAverage(item)}</td><td class="num-col">${money(item.spent)}</td><td>${bsEdit(item)}</td></tr>`).join('');
    const memberCard=`<div class="settings-card"><div class="settings-card-head"><h2>Phần của từng thành viên</h2><p>Mỗi hồ sơ con trong nhóm có hạn mức riêng cho chi sinh hoạt hằng tháng, nằm trong quỹ chung. ${data.allocated>0?`Đã phân bổ <b>${money(data.allocated)}</b> / ${money(living.limit)}${over?' <b class="neg">(vượt quỹ chung)</b>':` (còn ${money(living.limit-data.allocated)} chưa phân bổ)`}.`:'Chưa phân bổ cho ai: cảnh báo chỉ theo quỹ chung.'}</p></div><div class="health-table-wrap"><table class="invest-table bs-table"><thead><tr><th>Thành viên</th><th class="num-col">TB 12 tháng</th><th class="num-col">Tháng này</th><th>Hạn mức tháng</th></tr></thead><tbody>${memberRows}</tbody></table></div></div>`;
    const big=data.big,keywords=data.annualKeywords.map(word=>`<span class="gb-keyword">${esc(word)}<button type="button" data-bs-keyword-remove="${esc(word)}" title="Bỏ từ khóa">×</button></span>`).join('')||'<span class="muted">chưa có</span>';
    const catRows=data.categories.filter(item=>item.limit>0||item.suggested>0||item.spent>0).map(item=>`<tr><td><b>${esc(item.name)}</b></td><td class="num-col">${bsAverage(item)}</td><td class="num-col">${money(item.spent)}</td><td>${bsEdit(item)}</td><td class="bs-flag"><label title="Bật: khoản lớn của hạng mục này vẫn tính vào ngân sách tháng, không tách sang Chi đột xuất (ví dụ Con cái)"><input type="checkbox" data-bs-regular="${esc(item.name)}" ${item.regular?'checked':''}> Luôn tính tháng</label><label title="Bật: hạng mục chỉ có hạn mức cả năm, không tính vào ngân sách tháng (ví dụ Trang phục mua dồn dịp Tết)"><input type="checkbox" data-bs-yearly="${esc(item.name)}" data-monthly="${item.limit||0}" data-average="${Math.round(item.average||0)}" data-last12="${(data.yearlyCandidates||[]).find(entry=>entry.name===item.name)?.last12||0}"> Chỉ theo năm</label></td></tr>`).join('');
    const catCard=`<div class="settings-card"><div class="settings-card-head"><h2>Hạn mức từng hạng mục</h2><p>Hạng mục cha (Ăn tiệm, Ăn ở nhà, Lễ nghĩa, Con cái...). Chi bình quân đã bỏ tối đa một tháng đột biến mỗi hạng mục.</p></div><div class="health-table-wrap"><table class="invest-table bs-table"><thead><tr><th>Hạng mục</th><th class="num-col">TB 12 tháng</th><th class="num-col">Tháng này</th><th>Hạn mức tháng</th><th>Tùy chọn</th></tr></thead><tbody>${catRows||'<tr><td colspan="5" class="api-empty">Chưa có dữ liệu chi sinh hoạt.</td></tr>'}</tbody></table></div></div>`;
    // Hạn mức theo năm: các hạng mục chỉ theo năm + Chi đột xuất (khoản bất thường của hạng mục chi đều tháng) trong một khung.
    const yearlyRows=(data.yearly||[]).map(item=>`<tr><td><b>${esc(item.category)}</b></td><td class="num-col">${item.average>0?money(Math.round(item.average)):'<span class="muted">—</span>'}</td><td class="num-col">${money(item.spent)}</td><td>${bsEdit(item,1000000,false)}</td><td class="bs-flag"><label title="Tắt: hạng mục quay lại ngân sách tháng (hạng mục ngoài chi sinh hoạt như Bảo hiểm thì ra khỏi ngân sách)"><input type="checkbox" data-bs-yearly="${esc(item.category)}" checked> Chỉ theo năm</label></td></tr>`).join('');
    const candidates=(data.yearlyCandidates||[]).map(item=>`<option value="${esc(item.name)}" data-last12="${item.last12}">${esc(item.name)} · 12 tháng ${money(item.last12)}</option>`).join('');
    const yearlyCard=`<div class="settings-card"><div class="settings-card-head"><h2>Hạn mức theo năm</h2><p>Không tính vào quỹ chung tháng hay hạn mức tháng; gom theo năm dương lịch. <b>Hạng mục chỉ theo năm</b>: cả hạng mục chi không đều (Trang phục, Đồ công nghệ, Bảo hiểm...), mọi khoản kể cả khoản lớn. <b>Chi đột xuất</b>: khoản bất thường trong hạng mục vốn chi đều mỗi tháng.</p></div>
      <div class="health-table-wrap"><table class="invest-table bs-table"><thead><tr><th>Hạng mục</th><th class="num-col">12 tháng gần nhất</th><th class="num-col">Năm ${esc(big.year)}</th><th>Hạn mức cả năm</th><th></th></tr></thead><tbody>${yearlyRows||'<tr><td colspan="5" class="muted">Chưa có hạng mục nào chỉ theo năm.</td></tr>'}</tbody></table></div>
      ${candidates?`<div class="bs-row"><span class="bs-label">Thêm hạng mục theo năm</span><div class="bs-edit"><select class="form-select" data-bs-yearly-pick>${candidates}</select><button type="button" class="btn-save compact-btn" data-bs-yearly-add>Thêm</button></div></div>`:''}
      <h3 class="bs-subhead">Chi đột xuất</h3><p class="settings-note">Khoản từ <b>${money(data.threshold)}</b> trở lên, khớp từ khóa “chỉ chi một lần trong năm”, hoặc tick “Chi đột xuất” khi nhập, trong các hạng mục chi đều tháng. Năm ${big.year} đã chi ${money(big.spent)} (${big.count} khoản); 12 tháng gần nhất ${money(Math.round(big.average))}.</p>
      <div class="bs-row"><span class="bs-label">Hạn mức cả năm</span>${bsEdit(big,1000000,false)}</div><div class="bs-row"><span class="bs-label">Ngưỡng</span><div class="bs-edit"><div class="amount-input"><input type="number" min="1000000" step="1000000" data-bs-input="threshold" value="${data.threshold}"><span class="currency">đ</span></div><button type="button" class="btn-cancel compact-btn" data-bs-save="threshold">Lưu ngưỡng</button></div></div><div class="bs-row"><span class="bs-label">Từ khóa một lần/năm</span><div class="gb-keywords">${keywords}<span class="gb-keyword-add"><input type="text" id="bsKeywordInput" maxlength="60" placeholder="vd: giỗ, tất niên" autocomplete="off"><button type="button" class="btn-cancel compact-btn" data-bs-keyword-add>Thêm</button></span></div></div></div>`;
    // Người không phải quản trị: xem cùng số liệu ở chế độ chỉ đọc (ô nhập khóa, nút sửa ẩn bằng CSS .bs-readonly).
    if(!data.canEdit)return `<div class="bs-readonly">${head.replace('</p></div>',`</p><p class="settings-note">Chế độ chỉ đọc: chỉ ${adminText()} đặt được hạn mức ngân sách nhóm.</p></div>`)}${(livingCard+memberCard+yearlyCard+catCard).replace(/data-bs-input=/g,'disabled data-bs-input=').replace(/data-bs-yearly=/g,'disabled data-bs-yearly=').replace(/data-bs-yearly-pick/g,'disabled data-bs-yearly-pick').replace(/id="bsKeywordInput"/,'id="bsKeywordInput" disabled')}</div>`;
    return head+livingCard+memberCard+catCard+yearlyCard;
  }
  async function budgetSettingsDone(message){
    toast(message);invalidateLoaded();await loadBudgetSettings();$('#settingsContent').innerHTML=renderBudgetSettings();lucide.createIcons();loadBudgetAlerts();
  }
  $('#settingsContent').addEventListener('click',async event=>{
    const link=event.target.closest('[data-bs-report]');if(link){event.preventDefault();state.budgetGroupId=state.budgetSettingsGroup;state.reportView='budget';$('#nav-reports').click();return}
    const el=event.target.closest('[data-bs-save],[data-bs-suggest],[data-bs-delete],[data-bs-reset],[data-bs-clear],[data-bs-keyword-add],[data-bs-keyword-remove],[data-bs-yearly-add]');if(!el||!state.budgetSettingsData?.canEdit||!state.budgetSettingsGroup)return;
    const put=(scope,amount)=>api(bsApi('/group-budget'),{method:'PUT',body:JSON.stringify({scope,amount})}),name=state.budgetSettings.groups.find(group=>group.id===state.budgetSettingsGroup)?.name||'nhóm';
    el.disabled=true;
    try{
      if(el.dataset.bsSave!==undefined){const scope=el.dataset.bsSave,amount=Number($(`[data-bs-input="${CSS.escape(scope)}"]`).value||0);await put(scope,amount);await budgetSettingsDone(amount>0?'Đã lưu.':'Đã bỏ hạn mức.')}
      else if(el.dataset.bsSuggest!==undefined){await put(el.dataset.bsSuggest,Number(el.dataset.amount));await budgetSettingsDone('Đã đặt theo gợi ý.')}
      else if(el.dataset.bsDelete!==undefined){await put(el.dataset.bsDelete,0);await budgetSettingsDone('Đã bỏ hạn mức.')}
      else if(el.dataset.bsReset!==undefined){if(state.budgetSettingsData.hasBudget&&!confirm(`Đặt lại mọi hạn mức của ${name} theo chi bình quân 12 tháng gần nhất? Các hạn mức đang đặt sẽ bị thay (ngưỡng, từ khóa và hạng mục luôn tính tháng được giữ).`)){el.disabled=false;return}await api(bsApi('/group-budget/reset'),{method:'POST',body:'{}'});await budgetSettingsDone('Đã đặt hạn mức theo chi bình quân 12 tháng.')}
      else if(el.dataset.bsClear!==undefined){if(!confirm(`Xóa toàn bộ ngân sách của ${name}? Bạn có thể đặt lại theo gợi ý bất cứ lúc nào.`)){el.disabled=false;return}await api(bsApi('/group-budget/clear'),{method:'POST',body:'{}'});await budgetSettingsDone('Đã xóa ngân sách của nhóm.')}
      else if(el.dataset.bsYearlyAdd!==undefined){const option=$('[data-bs-yearly-pick]').selectedOptions[0];if(!option){el.disabled=false;return}const yearlyName=option.value,amount=Math.max(1000000,Math.ceil(Number(option.dataset.last12||0)/1000000)*1000000);await put(`yearly:${yearlyName}`,amount);await put(`cat:${yearlyName}`,0);await budgetSettingsDone(`${yearlyName}: chỉ theo dõi hạn mức cả năm (${money(amount)}).`)}
      else if(el.dataset.bsKeywordAdd!==undefined){const word=($('#bsKeywordInput').value||'').trim();if(!word){el.disabled=false;return}await put(`annual:${word}`,1);await budgetSettingsDone(`Đã thêm từ khóa “${word}”.`)}
      else if(el.dataset.bsKeywordRemove!==undefined){await put(`annual:${el.dataset.bsKeywordRemove}`,0);await budgetSettingsDone(`Đã bỏ từ khóa “${el.dataset.bsKeywordRemove}”.`)}
    }catch(error){toast(error.message,true);el.disabled=false}
  });
  $('#settingsContent').addEventListener('change',async event=>{
    const select=event.target.closest('[data-bs-group]');
    if(select){state.budgetSettingsGroup=select.value;try{await loadBudgetSettings();$('#settingsContent').innerHTML=renderBudgetSettings();lucide.createIcons()}catch(error){toast(error.message,true)}return}
    const yearly=event.target.closest('[data-bs-yearly]');
    if(yearly){
      // Bật: hạn mức năm = hạn mức tháng × 12, chưa có thì chi bình quân × 12 (làm tròn lên triệu), rồi bỏ hạn mức tháng. Tắt: bỏ hạn mức năm.
      const name=yearly.dataset.bsYearly,put=(scope,amount)=>api(bsApi('/group-budget'),{method:'PUT',body:JSON.stringify({scope,amount})});yearly.disabled=true;
      try{
        if(yearly.checked){const amount=Number(yearly.dataset.monthly)*12||Math.max(1000000,Math.ceil((Number(yearly.dataset.last12)||Number(yearly.dataset.average)*12)/1000000)*1000000);await put(`yearly:${name}`,amount);await put(`cat:${name}`,0);await budgetSettingsDone(`${name}: chỉ theo dõi hạn mức cả năm (${money(amount)}), sửa số ở khung "Hạn mức theo năm".`)}
        else{await put(`yearly:${name}`,0);await budgetSettingsDone(`${name}: quay lại ngân sách tháng.`)}
      }catch(error){toast(error.message,true);yearly.checked=!yearly.checked;yearly.disabled=false}
      return;
    }
    const toggle=event.target.closest('[data-bs-regular]');if(!toggle)return;
    toggle.disabled=true;
    try{await api(bsApi('/group-budget'),{method:'PUT',body:JSON.stringify({scope:`regular:${toggle.dataset.bsRegular}`,amount:toggle.checked?1:0})});await budgetSettingsDone(toggle.checked?`${toggle.dataset.bsRegular}: khoản lớn vẫn tính vào ngân sách tháng.`:`${toggle.dataset.bsRegular}: khoản lớn sẽ tách sang Chi lớn một lần.`)}
    catch(error){toast(error.message,true);toggle.checked=!toggle.checked;toggle.disabled=false}
  });
  // Mục "Nhóm hồ sơ" và "Vai trò hồ sơ" (chỉ chủ): nhóm là hồ sơ tổng hợp chỉ xem, gộp số liệu từ các hồ sơ thành viên; vai trò quyết định nhãn, nơi nhận Góp vốn và cặp quỹ riêng ↔ chủ quỹ.
  const GROUP_MODES={
    all:['Chỉ người vào được TẤT CẢ hồ sơ thành viên','Chỉ ai đăng nhập vào được cả các hồ sơ thành viên mới xem được nhóm. Mỗi người vợ/chồng chỉ vào được hồ sơ của mình nên thường chỉ chủ xem được; chọn mục dưới nếu muốn vợ xem cả nhóm.'],
    any:['Người vào được ÍT NHẤT MỘT hồ sơ thành viên','Ai vào được một hồ sơ thành viên cũng xem được cả nhóm (chỉ đọc), gồm cả phần của các thành viên khác. Ví dụ vợ xem "Cả nhà" gồm cả phần của chồng.'],
    members:['Như trên, và xem được TỪNG hồ sơ thành viên khác','Ngoài cả nhóm, ai vào được một hồ sơ thành viên còn chọn xem riêng từng hồ sơ thành viên khác trong nhóm (chỉ đọc, ghi chép vẫn ở hồ sơ của mình). Hồ sơ quỹ riêng không bao giờ được chia sẻ kiểu này.'],
    viewers:['Chỉ những email chỉ định','Chỉ đúng các email được chọn xem được nhóm, kể cả chủ nếu không có trong danh sách.']
  };
  function groupUsers(data){const users=new Map();for(const profile of data.profiles)if(profile.email){const user=users.get(profile.email)||{email:profile.email,owner:false,names:[]};user.owner=user.owner||profile.owner;user.names.push(profile.name);users.set(profile.email,user)}return [...users.values()]}
  function groupCard(group,data,users){
    const key=group.id||'new',known=new Set(users.map(user=>user.email)),extra=group.viewers.filter(email=>!known.has(email));
    return `<div class="group-card" data-group-card="${esc(key)}">
      <div class="form-row"><label>Tên nhóm</label><input class="form-input" data-group-name maxlength="60" value="${esc(group.name)}" placeholder="Ví dụ: Cả nhà"></div>
      <div class="form-row"><label>Hồ sơ thành viên <small class="muted">(gộp số liệu, chỉ xem)</small></label><div class="check-list">${data.profiles.map(profile=>`<label class="check-row"><input type="checkbox" data-group-member value="${esc(profile.id)}" ${group.members.includes(profile.id)?'checked':''}> ${esc(profile.name)}${profile.contributor?` <small class="muted">· ${esc(profile.contributor)}</small>`:''}${profile.fund?' <small class="muted">· quỹ riêng</small>':''}</label>`).join('')}</div></div>
      <div class="form-row"><label>Ai xem được nhóm này</label>${Object.entries(GROUP_MODES).map(([mode,[label,hint]])=>`<label class="check-row group-mode"><input type="radio" name="group-mode-${esc(key)}" data-group-mode value="${mode}" ${group.mode===mode?'checked':''}><span><b>${label}</b><small class="muted"> ${hint}</small></span></label>`).join('')}</div>
      <div class="form-row group-viewers" ${group.mode==='viewers'?'':'hidden'}><label>Email được xem</label><div class="check-list">${users.map(user=>`<label class="check-row"><input type="checkbox" data-group-viewer value="${esc(user.email)}" ${group.viewers.includes(user.email)?'checked':''}> ${esc(user.email)} <small class="muted">· ${user.owner?'chủ · ':''}${user.names.map(esc).join(', ')}</small></label>`).join('')}</div><input class="form-input" data-group-extra placeholder="Email khác (cách nhau bằng dấu phẩy)" value="${esc(extra.join(', '))}" autocomplete="off"></div>
      <div class="group-actions"><button type="button" class="btn-save" data-group-save="${esc(key)}"><i data-lucide="save"></i> ${group.id?'Lưu thay đổi':'Tạo nhóm'}</button>${group.id?`<button type="button" class="btn-cancel" data-group-delete="${esc(group.id)}"><i data-lucide="trash-2"></i> Xóa nhóm</button>`:'<button type="button" class="btn-cancel" data-group-cancel>Hủy</button>'}</div>
    </div>`;
  }
  function renderGroupSettings(){
    const data=state.groupSettings;if(!data)return '';
    const users=groupUsers(data),cards=data.groups.map(group=>groupCard(group,data,users));
    if(state.groupDraft)cards.push(groupCard({id:'',name:'',members:[],mode:'all',viewers:[]},data,users));
    return `<div class="settings-card"><div class="settings-card-head"><h2>Nhóm hồ sơ</h2><p>Nhóm là một “hồ sơ tổng hợp” chỉ để xem: gộp tài khoản, giao dịch và báo cáo của các hồ sơ thành viên, hiện trong menu hồ sơ cạnh các hồ sơ thường. Mỗi nhóm có một chế độ xem để quyết định ai nhìn thấy nó. Thay đổi có hiệu lực ngay và chỉ chủ mới chỉnh được.</p></div>${cards.join('')||'<div class="api-empty">Chưa có nhóm nào.</div>'}${state.groupDraft?'':'<div><button type="button" class="btn-save" data-group-add><i data-lucide="plus"></i> Thêm nhóm</button></div>'}</div>`;
  }
  function renderProfileRoles(){
    const data=state.groupSettings;if(!data)return '';
    const rows=data.profiles.map(profile=>{
      const role=profile.fund?'fund':profile.common?'common':'personal',owners=data.profiles.filter(item=>item.id!==profile.id&&!item.fund);
      return `<tr data-role-row="${esc(profile.id)}"><td><b>${esc(profile.name)}</b><small class="muted">${profile.email?`${esc(profile.email)}${profile.owner?' · chủ':''}`:'Chưa xác định user Firefly'}</small></td>
        <td><input class="form-input compact" data-role-contributor maxlength="30" value="${esc(profile.contributor)}" placeholder="Chồng, Vợ…"></td>
        <td><select class="form-select compact" data-role-kind><option value="personal" ${role==='personal'?'selected':''}>Cá nhân</option><option value="common" ${role==='common'?'selected':''}>Chung (nhận Góp vốn)</option><option value="fund" ${role==='fund'?'selected':''}>Quỹ riêng</option></select></td>
        <td><select class="form-select compact" data-role-owner ${role==='fund'?'':'hidden'}>${owners.map(item=>`<option value="${esc(item.id)}" ${item.id===profile.fundOwner?'selected':''}>${esc(item.name)}</option>`).join('')}</select></td>
        <td><button type="button" class="btn-save compact-btn" data-role-save="${esc(profile.id)}"><i data-lucide="save"></i> Lưu</button></td></tr>`;
    }).join('');
    return `<div class="settings-card"><div class="settings-card-head"><h2>Vai trò hồ sơ</h2><p><b>Tên hiển thị</b> là nhãn người góp trên tài khoản và giao dịch của nhóm. <b>Chung của gia đình</b> là hồ sơ nhận Góp vốn từ các hồ sơ cá nhân. <b>Quỹ riêng</b> là hồ sơ tiền riêng gắn với một chủ quỹ: chỉ cặp này chuyển nội bộ cho nhau (nút Chuyển nội bộ, Cân bằng, tiểu khoản). Ai thấy hồ sơ nào do user Firefly giữ token của hồ sơ đó quyết định.</p></div>
      <div class="health-table-wrap"><table class="invest-table roles-table"><thead><tr><th>Hồ sơ · user Firefly</th><th>Tên hiển thị</th><th>Vai trò</th><th>Chủ quỹ</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
  }
  async function afterGroupSettingsSaved(message){
    const before=state.currentProfileId;toast(message);invalidateLoaded();
    await loadProfiles();await loadSettings();
    if(before!==state.currentProfileId)await load(true);
  }
  $('#settingsContent').addEventListener('click',async event=>{
    const add=event.target.closest('[data-group-add]'),cancel=event.target.closest('[data-group-cancel]'),save=event.target.closest('[data-group-save]'),del=event.target.closest('[data-group-delete]'),role=event.target.closest('[data-role-save]');
    if(add){state.groupDraft=true;$('#settingsContent').innerHTML=renderGroupSettings();lucide.createIcons();return}
    if(cancel){state.groupDraft=false;$('#settingsContent').innerHTML=renderGroupSettings();lucide.createIcons();return}
    if(save){
      const key=save.dataset.groupSave,card=$$('[data-group-card]').find(item=>item.dataset.groupCard===key);if(!card)return;
      const mode=$('[data-group-mode]:checked',card)?.value||'all',viewers=mode==='viewers'?[...$$('[data-group-viewer]:checked',card).map(item=>item.value),...$('[data-group-extra]',card).value.split(/[,;\s]+/).filter(Boolean)]:[];
      const payload={name:$('[data-group-name]',card).value,members:$$('[data-group-member]:checked',card).map(item=>item.value),mode,viewers};
      save.disabled=true;
      try{await api(key==='new'?'/profile-groups':`/profile-groups/${encodeURIComponent(key)}`,{method:key==='new'?'POST':'PUT',body:JSON.stringify(payload)});state.groupDraft=false;await afterGroupSettingsSaved(key==='new'?'Đã tạo nhóm.':'Đã lưu nhóm.')}
      catch(error){toast(error.message,true);save.disabled=false}
      return;
    }
    if(del){
      const group=state.groupSettings.groups.find(item=>item.id===del.dataset.groupDelete);
      if(!group||!confirm(`Xóa nhóm “${group.name}”? Chỉ xóa cách xem tổng hợp, không xóa hồ sơ hay dữ liệu thành viên.`))return;
      del.disabled=true;
      try{await api(`/profile-groups/${encodeURIComponent(group.id)}`,{method:'DELETE'});await afterGroupSettingsSaved('Đã xóa nhóm.')}
      catch(error){toast(error.message,true);del.disabled=false}
      return;
    }
    if(role){
      const row=$$('[data-role-row]').find(item=>item.dataset.roleRow===role.dataset.roleSave);if(!row)return;
      const payload={contributor:$('[data-role-contributor]',row).value,role:$('[data-role-kind]',row).value,fundOwner:$('[data-role-owner]',row).value};
      role.disabled=true;
      try{await api(`/profile-roles/${encodeURIComponent(role.dataset.roleSave)}`,{method:'PUT',body:JSON.stringify(payload)});await afterGroupSettingsSaved('Đã lưu vai trò hồ sơ.')}
      catch(error){toast(error.message,true);role.disabled=false}
    }
  });
  $('#settingsContent').addEventListener('change',event=>{
    const mode=event.target.closest('[data-group-mode]');if(mode){const card=mode.closest('[data-group-card]');$('.group-viewers',card).hidden=mode.value!=='viewers';return}
    const kind=event.target.closest('[data-role-kind]');if(kind){$('[data-role-owner]',kind.closest('tr')).hidden=kind.value!=='fund'}
  });
  $('#settingsContent').addEventListener('input',event=>{if(event.target.id!=='categorySearch')return;state.categoryFilter.query=event.target.value;applyCategoryFilter()});
  $('#settingsContent').addEventListener('change',async event=>{
    if(event.target.id==='categoryGroupFilter'){state.categoryFilter.group=event.target.value;applyCategoryFilter();return}
    const select=event.target.closest('[data-category-group]');if(!select)return;
    const row=state.categoryGroupData.rows.find(item=>item.name===select.dataset.categoryGroup);if(!row)return;
    select.disabled=true;
    try{await api('/category-groups',{method:'PUT',body:JSON.stringify({category:row.name,group:select.value})});row.group=select.value;row.custom=true;invalidateLoaded();$('#settingsContent').innerHTML=renderCategoryGroups();lucide.createIcons();toast(`Đã chuyển “${row.name}” sang nhóm ${groupLabel(select.value)} (áp dụng cho mọi hồ sơ).`)}
    catch(error){toast(error.message,true);select.disabled=false}
  });
  // Thẻ ở Trang chủ mở báo cáo con tương ứng.
  $('#healthOverview').addEventListener('click',event=>{const link=event.target.closest('[data-report-link]');if(!link)return;event.preventDefault();state.reportView=link.dataset.reportLink;$('#nav-reports').click();$('.pages')?.scrollTo?.({top:0})});
  $('#page-reports').addEventListener('click',event=>{const report=event.target.closest('[data-report-link]');if(report){event.preventDefault();openReportView(report.dataset.reportLink);$('.pages')?.scrollTo?.({top:0});return}const link=event.target.closest('[data-open-settings]');if(!link)return;event.preventDefault();state.settingsSection=link.dataset.openSettings;$('#nav-settings').click()});
  // ===== Đầu tư: vàng, chứng khoán, ngoại tệ =====
  const investKindLabels={gold:'Đầu tư · Vàng',securities:'Đầu tư · Chứng khoán',forex:'Đầu tư · Ngoại tệ',realEstate:'Đầu tư · Bất động sản'};
  const numberText=(value,digits=4)=>Number(value).toLocaleString('vi-VN',{maximumFractionDigits:digits});
  const investTotal=(items,pick)=>items.reduce((total,item)=>total+(Number(pick(item))||0),0);
  const investPnlText=(value,percent=null)=>value===null||value===undefined?'<span class="muted">—</span>':`<span class="${value<0?'neg':'pos'}">${signedMoney(Math.round(value))}${percent===null?'':` (${percent>0?'+':''}${numberText(percent,1)}%)`}</span>`;
  function investQuantityText(kind,quantity,key){return kind==='gold'?`${numberText(quantity)} lượng (${numberText(quantity*10)} chỉ)`:`${numberText(quantity,2)} ${key}`}
  const investMenu=(id,name)=>`<div class="account-action-menu invest-menu"><button type="button" class="account-menu-trigger" data-invest-menu title="Tùy chọn"><i data-lucide="more-vertical"></i></button><div class="account-menu-popover"><button type="button" data-invest-action="edit-account" data-id="${id}" data-name="${esc(name)}"><i data-lucide="pencil"></i>Chỉnh tài khoản</button><button type="button" data-invest-action="unset" data-id="${id}" data-name="${esc(name)}"><i data-lucide="undo-2"></i>Gỡ khỏi nhóm đầu tư</button><button type="button" class="danger" data-invest-action="delete-account" data-id="${id}" data-name="${esc(name)}"><i data-lucide="trash-2"></i>Xóa tài khoản</button></div></div>`;
  const investPosition=id=>state.invest&&[...state.invest.holdings.gold,...state.invest.holdings.forex].find(item=>String(item.id)===String(id));
  const investSecurity=id=>state.invest&&[...state.invest.holdings.securities,...state.invest.holdings.realEstate].find(item=>String(item.id)===String(id));
  // Danh sách gọn ở tab Đầu tư; bấm vào thẻ để vào trang chi tiết riêng của tài khoản.
  const investIconName={gold:'coins',securities:'line-chart',forex:'banknote',realEstate:'building-2'},securityLike=item=>['securities','realEstate'].includes(item.kind);
  const investReturnText=percent=>percent===null||percent===undefined?'—':`<span class="${percent<0?'neg':'pos'}">${percent>0?'+':''}${numberText(percent,1)}%</span>`;
  const investKindText=item=>item.kind==='securities'?'Chứng khoán':item.kind==='realEstate'?(item.residence?'Bất động sản · nhà đang ở':'Bất động sản'):item.kind==='gold'?'Vàng':`Ngoại tệ ${esc(item.defaultKey)}`;
  function investListCard(item){
    const sec=securityLike(item),land=item.kind==='realEstate',latest=sec&&!land?item.years[0]:null,held=!sec&&item.quantity>1e-6,value=sec?item.balance:(item.value===null?item.cost:item.value);
    const stats=land?[['Lãi/lỗ đã hạch toán',item.entries.length?investPnlText(item.totalProfit):'—'],['Trạng thái',item.entries.length?'Đã có lãi/lỗ':'Chờ bán']]:sec?[['Tổng lãi/lỗ đã hạch toán',investPnlText(item.totalProfit)],[`Lợi suất${latest?` ${latest.year}`:''}`,investReturnText(latest?latest.returnPct:null)]]:[['Đang giữ',held?investQuantityText(item.kind,item.quantity,item.defaultKey):'—'],['Lãi/lỗ chưa chốt',investPnlText(item.unrealized,item.unrealizedPct)]];
    return `<div class="invest-card compact" role="button" tabindex="0" data-invest-action="open-detail" data-id="${item.id}"><div class="invest-card-head"><span class="invest-icon ${item.kind}"><i data-lucide="${investIconName[item.kind]}"></i></span><div class="invest-card-title"><b>${esc(item.name)}</b><small>${investKindText(item)}${!sec&&!item.configured?' · chưa thiết lập vị thế':''}</small></div><div class="invest-value"><strong>${money(value)}</strong><small>${land?'giá vốn sổ sách':sec?'giá trị tài khoản':item.value===null?'giá vốn':'giá trị hiện tại'}</small></div><i class="invest-chevron" data-lucide="chevron-right"></i></div><div class="invest-mini-stats">${stats.map(([name,html])=>`<div><span>${name}</span><b>${html}</b></div>`).join('')}</div></div>`;
  }
  const investMetric=(label,html,note='')=>`<div class="report-metric"><span>${label}</span><strong>${html}</strong><small>${note}</small></div>`;
  const investRowDelete=(action,id,extra)=>`<button type="button" class="invest-row-del" data-invest-action="${action}" data-id="${id}" ${extra} title="Xóa giao dịch này"><i data-lucide="trash-2"></i></button>`;
  function investPositionDetail(item){
    const gold=item.kind==='gold',unit=gold?'lượng':item.defaultKey,held=item.quantity>1e-6;
    const metrics=[investMetric('Giá trị hiện tại',money(item.value===null?item.cost:item.value),item.value===null?'Chưa có giá hiện tại, đang hiện giá vốn':`${money(item.price)}/${unit}${item.unallocated>1000?` · gồm ${money(item.unallocated)} chưa có số lượng`:''}`),investMetric('Giá vốn',money(item.cost),item.avgPrice===null?'Chưa có vị thế':`Bình quân ${money(item.avgPrice)}/${unit}`),investMetric('Lãi/lỗ chưa chốt',investPnlText(item.unrealized,item.unrealizedPct),'So với giá hiện tại'),investMetric('Lãi/lỗ đã chốt',investPnlText(item.realized||null),'Cộng dồn các lần bán')].join('');
    const actions=`<div class="invest-actions"><button type="button" class="btn-save" data-invest-action="buy" data-id="${item.id}"><i data-lucide="plus"></i> Mua thêm</button><button type="button" class="btn-save-outline" data-invest-action="sell" data-id="${item.id}" ${held?'':'disabled'}><i data-lucide="minus"></i> Bán bớt</button><button type="button" class="btn-save-outline" data-invest-action="gift" data-id="${item.id}" title="Vàng hoặc ngoại tệ được tặng: ghi số lượng, tính giá vốn theo giá trị lúc nhận, ghi thu nhập Được cho/tặng"><i data-lucide="gift"></i> Nhận tặng</button><button type="button" class="health-link-btn" data-invest-action="setup" data-id="${item.id}"><i data-lucide="sliders-horizontal"></i> ${item.configured?'Sửa vị thế ban đầu':'Thiết lập vị thế'}</button></div>`;
    const diff=item.unallocated>1000?`<p class="health-note">Trong số dư ${money(item.balance)} có <b>${money(item.unallocated)}</b> chưa có số lượng đứng sau (số dư đầu kỳ hoặc giao dịch ghi tay không qua nút Mua/Bán). Khoản này <b>không bị mất</b>: vẫn nằm trong giá trị hiện tại, tài sản ròng và số dư Firefly, chỉ là chưa tính lãi/lỗ. Biết số lượng thì vào “Sửa vị thế ban đầu”, nhập lại tổng số lượng và tổng giá vốn.</p>`:item.bookDiff<-1000?`<p class="health-note">Số dư Firefly ${money(item.balance)} nhỏ hơn giá vốn trong sổ vị thế ${money(-item.bookDiff)}. Hãy kiểm tra lại các lần mua/bán hoặc vị thế ban đầu.</p>`:'';
    const lots=item.lots.length?`<div class="health-table-wrap"><table class="invest-table"><thead><tr><th>${gold?'Loại vàng':'Ngoại tệ'}</th><th class="num-col">Số lượng</th><th class="num-col">Giá vốn</th><th class="num-col">Vốn bình quân</th><th class="num-col">Chưa chốt</th><th class="num-col">Đã chốt</th></tr></thead><tbody>${item.lots.map(lot=>`<tr><td>${esc(lot.key)}</td><td class="num-col">${numberText(lot.quantity)}${gold?' lượng':''}</td><td class="num-col">${money(lot.cost)}</td><td class="num-col">${lot.avgPrice===null?'—':money(lot.avgPrice)}</td><td class="num-col">${investPnlText(lot.unrealized)}</td><td class="num-col">${investPnlText(lot.realized||null)}</td></tr>`).join('')}${item.unallocated>1000?`<tr><td>Chưa có số lượng</td><td class="num-col">—</td><td class="num-col">${money(item.unallocated)}</td><td class="num-col">—</td><td class="num-col">—</td><td class="num-col">—</td></tr>`:''}</tbody></table></div>`:'<div class="api-empty">Chưa có vị thế. Bấm “Thiết lập vị thế” hoặc “Mua thêm”.</div>';
    const history=item.trades.length?`<div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Ngày</th><th>Giao dịch</th><th class="num-col">Số lượng</th><th class="num-col">Giá/${unit}</th><th class="num-col">Thành tiền</th><th class="num-col">Lãi/lỗ chốt</th><th></th></tr></thead><tbody>${item.trades.map(trade=>`<tr class="invest-row-link" data-invest-action="open-txn" data-id="${item.id}" data-txn="${trade.id}" title="Xem trong Ghi chép thu chi"><td>${formatDay(trade.date)}</td><td>${trade.gift?'Nhận tặng':trade.side==='buy'?'Mua':'Bán'}${gold?` ${esc(trade.type)}`:''}</td><td class="num-col">${numberText(trade.qty)}${gold?' lượng':''}</td><td class="num-col">${money(trade.price)}</td><td class="num-col">${money(trade.amount)}</td><td class="num-col">${trade.profit===null?'—':investPnlText(trade.profit)}</td><td class="num-col">${investRowDelete('delete-trade',item.id,`data-trade="${trade.id}"`)}</td></tr>`).join('')}</tbody></table></div>`:'<div class="api-empty">Chưa có lần mua/bán nào.</div>';
    return `<div class="report-metric-grid">${metrics}</div>${actions}${diff}<section class="invest-detail-section"><h3>Vị thế đang giữ</h3>${lots}</section><section class="invest-detail-section"><h3>Lịch sử mua/bán <small>bấm một dòng để xem trong Ghi chép thu chi</small></h3>${history}</section>`;
  }
  // Trang chi tiết một bất động sản: giá vốn, vốn góp theo người, thu/chi gắn thẻ và toàn bộ lịch sử.
  function investLandDetail(item){
    const ledger=item.ledger||[],flows=item.flows||[],abs=value=>Math.abs(Number(value)||0),sumOf=(rows,pick)=>rows.reduce((total,row)=>total+pick(row),0);
    const invested=sumOf(ledger.filter(row=>row.kind==='invest'),row=>abs(row.amount)),returned=sumOf(ledger.filter(row=>row.kind==='return'),row=>abs(row.amount));
    const income=sumOf(ledger.filter(row=>row.kind==='income'),row=>abs(row.amount))+sumOf(flows.filter(row=>row.type==='deposit'),row=>row.amount),expense=sumOf(ledger.filter(row=>row.kind==='expense'),row=>abs(row.amount))+sumOf(flows.filter(row=>row.type==='withdrawal'),row=>row.amount);
    const booked=item.entries.length>0;
    const metrics=[investMetric('Giá vốn sổ sách',money(item.balance),'Vốn đã góp và đầu tư thêm, trừ tiền thu về'),investMetric('Đã góp / đầu tư thêm',invested?money(invested):'—','Gồm Góp vốn của từng người'),investMetric('Đã thu tiền về',returned?money(returned):'—','Tiền bán hoặc rút vốn'),investMetric('Thu từ bất động sản',income?`<span class="pos">${money(income)}</span>`:'—','Tiền thuê, hoàn phí...'),investMetric('Chi cho bất động sản',expense?`<span class="neg">${money(expense)}</span>`:'—','Phí, thuế, sửa chữa: chi phí sinh hoạt, không vào giá vốn'),investMetric('Lãi/lỗ đã hạch toán',booked?investPnlText(item.totalProfit):'—',booked?`${item.years.length} năm có hạch toán`:'Chưa bán nên chưa có lãi/lỗ'),investMetric('Thu − chi',income||expense?investPnlText(income-expense):'—','Chưa tính lãi/lỗ khi bán')].join('');
    // Nhà đang ở: tự lưu ngay khi tích (trạng thái hiện cạnh ô). Nhóm tổng hợp / hồ sơ chỉ xem thì khóa: đổi ở hồ sơ chứa căn nhà.
    const viewing=state.profiles.find(profile=>profile.id===state.currentProfileId),residenceLocked=Boolean(viewing?.group||viewing?.shared);
    const residence=`<div class="invest-residence"><label class="runway-toggle"><input type="checkbox" data-invest-residence="${item.id}" ${item.residence?'checked':''} ${residenceLocked?'disabled':''}><span><b>Nhà đang ở</b> <small class="goal-muted">Không tính là tiền để sống: Số tháng sống được chỉ tính căn này ở nhóm 3 (toàn bộ tài sản ròng). Bỏ chọn khi chuyển sang cho thuê / đầu tư. Tự lưu khi tích.</small></span></label><span class="invest-residence-status${residenceLocked?' warn':''}" data-residence-status>${residenceLocked?'Đang xem nhóm hoặc hồ sơ chỉ xem: chuyển sang hồ sơ chứa căn nhà này để đổi.':''}</span></div>`;
    const actions=`${residence}<div class="invest-actions"><button type="button" class="btn-save" data-invest-action="cash-in" data-id="${item.id}"><i data-lucide="plus"></i> Đầu tư thêm</button><button type="button" class="btn-save-outline" data-invest-action="cash-out" data-id="${item.id}"><i data-lucide="minus"></i> Thu tiền về</button><button type="button" class="health-link-btn" data-invest-action="pnl" data-id="${item.id}"><i data-lucide="calculator"></i> Hạch toán lãi/lỗ</button><button type="button" class="health-link-btn" data-invest-action="property-income" data-id="${item.id}"><i data-lucide="arrow-down-left"></i> Ghi thu</button><button type="button" class="health-link-btn" data-invest-action="property-expense" data-id="${item.id}"><i data-lucide="arrow-up-right"></i> Ghi chi</button></div>`;
    const people=Object.entries(item.contributors||{}).sort((a,b)=>b[1]-a[1]),peopleTotal=sumOf(people,([,value])=>value);
    const contributors=people.length?`<section class="invest-detail-section"><h3>Ai đã góp vốn <small>theo Góp vốn và nguồn tiền chuyển vào</small></h3><div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Người góp</th><th class="num-col">Số tiền</th><th class="num-col">Tỷ lệ</th></tr></thead><tbody>${people.map(([who,value])=>`<tr><td><span class="member-chip" data-member="${esc(who)}">${esc(who)}</span></td><td class="num-col">${money(value)}</td><td class="num-col">${item.balance>0?numberText(value/item.balance*100,1)+'%':'—'}</td></tr>`).join('')}${item.balance-peopleTotal>0?`<tr><td>Chưa rõ nguồn</td><td class="num-col">${money(item.balance-peopleTotal)}</td><td class="num-col">${item.balance>0?numberText((item.balance-peopleTotal)/item.balance*100,1)+'%':'—'}</td></tr>`:''}</tbody></table></div></section>`:'';
    const kindLabel={invest:'Góp vốn / đầu tư thêm',return:'Thu tiền về',pnl:'Hạch toán lãi/lỗ',income:'Thu',expense:'Chi'};
    const history=[...ledger.map(row=>({date:row.date,label:kindLabel[row.kind],detail:`${row.kind==='invest'&&row.counterpart?`${row.counterpart} góp`:row.counterpart}${row.description?` · ${row.description}`:''}`.replace(/^ · /,''),amount:row.amount,chip:'',link:true,txn:row.id,deletable:row.type==='transfer'||row.kind==='pnl'})),...flows.map(row=>({date:row.date,label:row.type==='deposit'?'Thu':'Chi',detail:`${row.description}${row.category?` · ${row.category}`:''}`,amount:row.type==='deposit'?row.amount:-row.amount,chip:memberChip({profileLabel:row.profileLabel}),link:false,txn:row.id,deletable:false}))].sort((a,b)=>String(b.date).localeCompare(String(a.date)));
    const table=history.length?`<div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Ngày</th><th>Loại</th><th>Nội dung</th><th class="num-col">Số tiền</th><th></th></tr></thead><tbody>${history.slice(0,60).map(row=>`<tr class="${row.link?'invest-row-link':''}" ${row.link?`data-invest-action="open-txn" data-id="${item.id}" data-txn="${row.txn}" title="Xem trong Ghi chép thu chi"`:''}><td>${formatDay(row.date)}</td><td>${esc(row.label)}</td><td>${esc(row.detail)}${row.chip}</td><td class="num-col">${investPnlText(row.amount)}</td><td class="num-col">${row.deletable?investRowDelete('delete-entry',item.id,`data-entry="${row.txn}"`):''}</td></tr>`).join('')}</tbody></table></div>${history.length>60?`<p class="settings-note">Hiện 60 dòng mới nhất trên ${history.length} dòng.</p>`:''}`:'<div class="api-empty">Chưa có giao dịch.</div>';
    const years=item.years.length?`<section class="invest-detail-section"><h3>Lãi/lỗ theo năm</h3><div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Năm</th><th class="num-col">Lãi/lỗ đã hạch toán</th></tr></thead><tbody>${item.years.map(year=>`<tr><td>${year.year}</td><td class="num-col">${investPnlText(year.profit)}</td></tr>`).join('')}</tbody></table></div></section>`:'';
    return `<div class="report-metric-grid">${metrics}</div>${actions}${contributors}<section class="invest-detail-section"><h3>Lịch sử đầu tư, thu chi <small>bấm một dòng góp vốn hoặc chuyển khoản để xem trong Ghi chép thu chi</small></h3>${table}</section>${years}`;
  }
  function investSecurityDetail(item){
    const latest=item.years[0],land=item.kind==='realEstate';
    const metrics=(land?[investMetric('Giá vốn sổ sách',money(item.balance),'Theo số dư trong Firefly (gồm các lần đầu tư thêm)'),investMetric('Lãi/lỗ đã hạch toán',item.entries.length?investPnlText(item.totalProfit):'—',item.entries.length?`${item.years.length} năm có hạch toán`:'Chưa bán nên chưa có lãi/lỗ'),investMetric('Trạng thái',item.entries.length?'Đã có lãi/lỗ':'Chờ bán','Khi bán: hạch toán lãi/lỗ rồi thu tiền về')]:[investMetric('Giá trị tài khoản',money(item.balance),'Theo số dư trong Firefly'),investMetric('Tổng lãi/lỗ đã hạch toán',investPnlText(item.totalProfit),`${item.years.length} năm có hạch toán`),investMetric(`Lợi suất${latest?` năm ${latest.year}`:''}`,investReturnText(latest?latest.returnPct:null),'Lãi/lỗ ÷ số dư bình quân năm'),investMetric('Năm chưa hạch toán',item.pendingYear||'—','Lãi/lỗ ghi vào cuối năm')]).join('');
    const actions=`<div class="invest-actions"><button type="button" class="btn-save" data-invest-action="cash-in" data-id="${item.id}"><i data-lucide="plus"></i> ${land?'Đầu tư thêm':'Nạp tiền'}</button><button type="button" class="btn-save-outline" data-invest-action="cash-out" data-id="${item.id}"><i data-lucide="minus"></i> ${land?'Thu tiền về':'Rút tiền'}</button><button type="button" class="health-link-btn" data-invest-action="pnl" data-id="${item.id}"><i data-lucide="calculator"></i> Hạch toán lãi/lỗ</button></div>`;
    const years=item.years.length?`<div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Năm</th><th class="num-col">Lãi/lỗ đã hạch toán</th>${land?'':'<th class="num-col">Số dư bình quân</th><th class="num-col">Lợi suất</th>'}</tr></thead><tbody>${item.years.map(year=>`<tr><td>${year.year}</td><td class="num-col">${investPnlText(year.profit)}</td>${land?'':`<td class="num-col">${money(year.averageBalance)}</td><td class="num-col">${investReturnText(year.returnPct)}</td>`}</tr>`).join('')}</tbody></table></div>`:'<div class="api-empty">Chưa hạch toán lãi/lỗ lần nào.</div>';
    const rows=(list,label)=>list.length?`<div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Ngày</th><th>${label}</th><th class="num-col">Số tiền</th><th></th></tr></thead><tbody>${list.map(entry=>`<tr class="invest-row-link" data-invest-action="open-txn" data-id="${item.id}" data-txn="${entry.id}" title="Xem trong Ghi chép thu chi"><td>${formatDay(entry.date)}</td><td>${entry.counterpart!==undefined?`${entry.amount>0?(land?'Đầu tư từ':'Nạp từ'):(land?'Thu về':'Rút về')} ${esc(entry.counterpart)}${entry.description?` · ${esc(entry.description)}`:''}`:esc(entry.description)}</td><td class="num-col">${investPnlText(entry.amount)}</td><td class="num-col">${investRowDelete('delete-entry',item.id,`data-entry="${entry.id}"`)}</td></tr>`).join('')}</tbody></table></div>`:'<div class="api-empty">Chưa có giao dịch.</div>';
    return `<div class="report-metric-grid">${metrics}</div>${actions}<section class="invest-detail-section"><h3>Lãi/lỗ theo năm</h3>${years}</section><section class="invest-detail-section"><h3>${land?'Đầu tư thêm / thu tiền về':'Nạp/rút tiền gần đây'} <small>10 lần gần nhất · bấm một dòng để xem trong Ghi chép thu chi</small></h3>${rows(item.moves.slice(0,10),'Nội dung')}</section><section class="invest-detail-section"><h3>Lãi/lỗ đã hạch toán gần đây <small>bấm một dòng để xem trong Ghi chép thu chi</small></h3>${rows(item.entries.slice(0,10),'Nội dung')}</section>`;
  }
  function renderInvestDetail(){
    const data=state.invest,box=$('#investDetail');
    if(!state.investDetailId||!data){box.hidden=true;$('#investContent').hidden=false;return}
    const item=investPosition(state.investDetailId)||investSecurity(state.investDetailId);
    if(!item){showInvestList();return}
    $('#investContent').hidden=true;box.hidden=false;
    box.innerHTML=`<div class="invest-detail-head"><button type="button" class="health-link-btn" data-invest-action="back"><i data-lucide="arrow-left"></i> Tất cả tài khoản đầu tư</button></div><div class="invest-detail-title"><span class="invest-icon ${item.kind}"><i data-lucide="${investIconName[item.kind]}"></i></span><div><h2>${esc(item.name)}</h2><small>${investKindText(item)}</small></div>${investMenu(item.id,item.name)}</div>${item.kind==='realEstate'?investLandDetail(item):securityLike(item)?investSecurityDetail(item):investPositionDetail(item)}<div class="invest-detail-foot"><button type="button" class="health-link-btn" data-invest-action="open-history" data-id="${item.id}"><i data-lucide="list"></i> Xem toàn bộ giao dịch của tài khoản trong Ghi chép thu chi</button></div>`;
    lucide.createIcons();
  }
  function showInvestDetail(id){state.investDetailId=String(id);history.replaceState(null,'',`#invest-${id}`);renderInvestDetail();$('.pages')?.scrollTo?.({top:0})}
  function showInvestList(){state.investDetailId=null;$('#investDetail').hidden=true;$('#investContent').hidden=false;history.replaceState(null,'','#invest');renderInvestDetail()}
  function renderInvest(){
    const data=state.invest;if(!data)return;
    const {gold,forex,securities,realEstate}=data.holdings,positions=[...gold,...forex],kindLabel={gold:'vàng',securities:'chứng khoán',forex:'ngoại tệ',realEstate:'bất động sản'};
    const value=investTotal(positions,item=>item.value===null?item.cost:item.value)+investTotal([...securities,...realEstate],item=>item.balance);
    $('#investSummary').innerHTML=[
      `<div class="report-metric net"><span>Tổng giá trị đầu tư</span><strong>${money(value)}</strong><small>Vàng và ngoại tệ theo giá hiện tại; chứng khoán và bất động sản theo số dư</small></div>`,
      `<div class="report-metric"><span>Giá vốn vàng và ngoại tệ</span><strong>${money(investTotal(positions,item=>item.cost))}</strong><small>Giá vốn bình quân các vị thế đang giữ</small></div>`,
      `<div class="report-metric"><span>Lãi/lỗ chưa chốt</span><strong>${investPnlText(investTotal(positions.filter(item=>item.unrealized!==null),item=>item.unrealized))}</strong><small>Vàng và ngoại tệ, so với giá hiện tại</small></div>`,
      `<div class="report-metric"><span>Lãi/lỗ đã chốt</span><strong>${investPnlText(investTotal(positions,item=>item.realized))}</strong><small>Vàng và ngoại tệ · chứng khoán và bất động sản đã hạch toán ${signedMoney(Math.round(investTotal([...securities,...realEstate],item=>item.totalProfit)))}</small></div>`
    ].join('');
    $('#investSuggestions').innerHTML=data.suggestions.length?`<div class="invest-suggest"><h3>Tài khoản có vẻ là tài khoản đầu tư</h3>${data.suggestions.map(item=>`<div><span><b>${esc(item.name)}</b> · ${kindLabel[item.kind]} · ${money(item.balance)}${item.candidates?` · đọc được ${item.candidates.count} lần mua (${numberText(item.candidates.quantity)} lượng) từ diễn giải`:''}</span><button type="button" class="health-link-btn" data-invest-action="convert" data-id="${item.id}" data-kind="${item.kind}"><i data-lucide="settings-2"></i> Thiết lập</button></div>`).join('')}</div>`:'';
    $('#investGoldNote').textContent=data.prices.gold?`${data.prices.gold.source} bán ra ${money(data.prices.gold.price)}/lượng (ngày ${formatDay(data.prices.gold.date)}). Mọi loại vàng tạm định giá theo giá SJC; giá thu mua thấp hơn.`:'Chưa lấy được giá vàng từ homewallet.';
    $('#investForexNote').textContent=data.prices.fx?`Tỷ giá ngày ${formatDay(data.prices.fx.date)}: ưu tiên giá Vietcombank mua tiền mặt, mã không có thì dùng tỷ giá trung bình thị trường.`:'Chưa lấy được tỷ giá.';
    const empty=text=>`<div class="api-empty">${text}</div>`;
    $('#investGold').innerHTML=gold.map(investListCard).join('')||empty('Chưa có tài khoản vàng. Bấm “Thêm tài khoản đầu tư” rồi chọn Vàng.');
    $('#investSecurities').innerHTML=securities.map(investListCard).join('')||empty('Chưa có tài khoản chứng khoán.');
    $('#investRealEstate').innerHTML=realEstate.map(investListCard).join('')||empty('Chưa có tài khoản bất động sản.');
    $('#investForex').innerHTML=forex.map(investListCard).join('')||empty('Chưa có tài khoản ngoại tệ. Bấm “Thêm tài khoản đầu tư” rồi chọn Ngoại tệ.');
    lucide.createIcons();renderInvestDetail();
  }
  async function loadInvest(){
    try{const [result,assets]=await Promise.all([api('/investments'),api('/accounts?type=asset')]);state.invest=result.data;state.assets=assets.data;state.loadedAt.invest=Date.now();renderInvest()}
    catch(error){$('#investSummary').innerHTML=`<div class="api-empty api-error">${esc(error.message)}</div>`;toast(`Không tải được dữ liệu đầu tư: ${error.message}`,true)}
  }
  const investGoldTypes=()=>state.invest?.goldTypes||['SJC'];
  const fillOptions=(select,items,selected)=>{select.innerHTML=items.map(item=>`<option value="${esc(item)}">${esc(item)}</option>`).join('');if(selected&&items.includes(selected))select.value=selected};
  // Thêm mới hoặc thiết lập loại đầu tư cho tài khoản đã có
  function syncInvestAccountFields(){
    const modal=state.investModal,kind=$('#investKind').value,setup=modal.mode==='setup';
    $('#investNameRow').hidden=setup;$('#investKind').disabled=setup;
    $('#investGoldTypeRow').hidden=kind!=='gold';$('#investCurrencyRow').hidden=kind!=='forex';
    $('#investOpeningBox').hidden=!setup||['securities','realEstate'].includes(kind);
    $('#investOpeningTypeRow').hidden=kind!=='gold';$('#investOpeningUnitRow').hidden=kind!=='gold';
    $('#investOpeningQtyLabel').textContent=kind==='gold'?'Số lượng đang giữ':`Số ${$('#investCurrency').value.toUpperCase()||'ngoại tệ'} đang giữ`;
    const rate=state.invest?.prices?.fx?.rates?.[$('#investCurrency').value.toUpperCase()];
    $('#investCurrencyHint').textContent=rate?`Tỷ giá hiện tại ${money(rate.rate)}/${$('#investCurrency').value.toUpperCase()} (${rate.source}).`:'Nhập mã 3 chữ cái có trong danh sách gợi ý; tỷ giá lấy tự động mỗi ngày.';
  }
  function openInvestAccountModal(mode,account=null,kind='gold'){
    if(!state.invest)return;
    const meta=account?.invest||null;
    state.investModal={mode,id:account?.id||null,candidates:[]};
    $('#investAccountTitle').textContent=mode==='setup'?`Thiết lập tài khoản đầu tư · ${account.name}`:'Thêm tài khoản đầu tư';
    $('#investKind').value=meta?.kind||kind;$('#investName').value='';
    fillOptions($('#investGoldType'),investGoldTypes(),meta?.goldType);fillOptions($('#investOpeningGoldType'),investGoldTypes(),meta?.opening?.goldType||meta?.goldType);
    $('#investCurrencyList').innerHTML=Object.keys(state.invest.prices.fx?.rates||{}).sort().map(code=>`<option value="${code}"></option>`).join('');
    $('#investCurrency').value=meta?.currency||(mode==='setup'&&account&&/usd|ngoại tệ|ngoai te/i.test(account.name)?'USD':'');
    // Số dư đầu gồm nhiều loại vàng: form chỉ sửa được một khoản nên giữ nguyên danh sách, không gửi lại khi lưu.
    const openings=[].concat(meta?.opening||[]),multi=openings.length>1,opening=multi?null:openings[0];
    state.investModal.keepOpening=multi;
    ['#investOpeningGoldType','#investOpeningUnit','#investOpeningQty','#investOpeningCost','#investOpeningDate'].forEach(selector=>{$(selector).disabled=multi});
    $('#investOpeningUnit').value='luong';$('#investOpeningQty').value=opening?String(opening.quantity):'';
    $('#investOpeningCost').value=opening?String(opening.cost):(account?String(Math.max(0,Math.round(Number(account.balance)||0))):'');
    $('#investOpeningDate').value=opening?.date||isoDate();
    $('#investOpeningHint').textContent=multi?`Số dư đầu gồm ${openings.length} khoản (${openings.map(entry=>`${numberText(entry.quantity)} ${entry.goldType||''}`.trim()).join(', ')}), được giữ nguyên khi lưu.`:`Vị thế đang có từ trước: nhập số lượng và tổng giá vốn để tính lãi/lỗ.${account?` Số dư Firefly hiện tại: ${money(account.balance)}.`:''} Bỏ trống số lượng nếu chỉ muốn đánh dấu loại tài khoản.`;
    syncInvestAccountFields();$('#investAccountModal').classList.add('open');lucide.createIcons();loadImportCandidates();
  }
  // Lần mua cũ ghi số lượng trong diễn giải (vd. "Mua 2 cây vàng", "(200 usd)") để đưa vào sổ vị thế.
  async function loadImportCandidates(){
    const modal=state.investModal,box=$('#investImportBox'),kind=$('#investKind').value,currency=$('#investCurrency').value.trim().toUpperCase();
    if(!modal||modal.mode!=='setup'||['securities','realEstate'].includes(kind)||(kind==='forex'&&!/^[A-Z]{3}$/.test(currency))){box.hidden=true;return}
    try{
      const result=await api(`/investments/${modal.id}/import-candidates?kind=${kind}&currency=${currency}`);
      if(state.investModal!==modal)return;
      modal.candidates=result.data;box.hidden=!modal.candidates.length;
      $('#investImportList').innerHTML=modal.candidates.map((entry,index)=>`<label class="invest-import-row"><input type="checkbox" data-import-index="${index}" checked><span><b>${formatDay(entry.date)}</b> · ${esc(entry.description)}</span><em>${kind==='gold'?`${numberText(entry.quantity)} lượng`:`${numberText(entry.quantity,2)} ${esc(currency)}`} · ${money(entry.amount)} (${money(entry.price)}/${kind==='gold'?'lượng':esc(currency)})</em></label>`).join('');
    }catch(error){box.hidden=true}
  }
  const closeInvestAccountModal=()=>{state.investModal=null;$('#investAccountModal').classList.remove('open')};
  async function saveInvestAccount(){
    const modal=state.investModal;if(!modal)return;
    const kind=$('#investKind').value,button=$('#saveInvestAccount'),body={kind,goldType:$('#investGoldType').value,currency:$('#investCurrency').value.trim().toUpperCase()};
    if(modal.mode==='create'){body.name=$('#investName').value.trim();if(!body.name)return toast('Vui lòng nhập tên tài khoản.',true)}
    if(kind==='forex'&&!/^[A-Z]{3}$/.test(body.currency))return toast('Vui lòng nhập mã ngoại tệ gồm 3 chữ cái, ví dụ USD.',true);
    if(modal.mode==='setup'&&!modal.keepOpening&&!['securities','realEstate'].includes(kind)&&$('#investOpeningQty').value!==''){
      const unit=kind==='gold'&&$('#investOpeningUnit').value==='chi'?0.1:1,quantity=Number($('#investOpeningQty').value)*unit,cost=Number($('#investOpeningCost').value||0);
      if(!(quantity>0)||!Number.isFinite(cost)||cost<0||!$('#investOpeningDate').value)return toast('Vị thế ban đầu cần số lượng lớn hơn 0, giá vốn không âm và ngày bắt đầu.',true);
      body.opening={date:$('#investOpeningDate').value,quantity,cost,goldType:$('#investOpeningGoldType').value};
    }
    const picked=modal.mode==='setup'?$$('#investImportList [data-import-index]:checked').map(box=>modal.candidates[Number(box.dataset.importIndex)]).filter(Boolean):[];
    button.disabled=true;
    try{await api(modal.mode==='setup'?`/investments/${modal.id}/setup`:'/investments',{method:'POST',body:JSON.stringify(body)});if(picked.length)await api(`/investments/${modal.id}/import-trades`,{method:'POST',body:JSON.stringify({items:picked.map(entry=>({id:entry.id,quantity:entry.quantity,goldType:$('#investOpeningGoldType').value}))})});closeInvestAccountModal();toast(modal.mode==='setup'?`Đã thiết lập tài khoản đầu tư${picked.length?`, nhập ${picked.length} lần mua từ diễn giải`:''}.`:'Đã tạo tài khoản đầu tư.');invalidateLoaded();await load(true);await reloadActivePanels()}
    catch(error){toast(error.message,true)}finally{button.disabled=false}
  }
  // Mua/bán vàng hoặc ngoại tệ
  function tradeValues(){
    const context=state.tradeContext,gold=context.kind==='gold',chi=gold&&$('#tradeUnit').value==='chi';
    return {gold,chi,goldType:$('#tradeGoldType').value,qty:(Number($('#tradeQty').value)||0)*(chi?0.1:1),price:(Number($('#tradePrice').value)||0)*(chi?10:1)};
  }
  function currentTradePrice(){
    const context=state.tradeContext,position=investPosition(context.id),chi=context.kind==='gold'&&$('#tradeUnit').value==='chi';
    return position?.price?(chi?position.price/10:position.price):0;
  }
  function updateTradePreview(){
    const context=state.tradeContext;if(!context)return;
    const position=investPosition(context.id),{gold,qty,price,goldType}=tradeValues(),amount=Math.round(qty*price),key=gold?goldType:position.defaultKey,lot=position.lots.find(item=>item.key===key),held=lot?.quantity||0;
    $('#tradeQtyHint').innerHTML=context.side==='sell'?`Đang giữ ${investQuantityText(context.kind,held,position.defaultKey)}${held>1e-6?` <button type="button" class="link-btn" data-trade-all>Bán hết</button>`:''}`:'';
    const current=currentTradePrice();
    $('#tradePriceHint').innerHTML=current?`Giá hiện tại ${money(current)}${gold?($('#tradeUnit').value==='chi'?'/chỉ':'/lượng'):`/${position.defaultKey}`} <button type="button" class="link-btn" data-trade-current>Dùng giá này</button>`:'Chưa có giá hiện tại, hãy nhập giá.';
    let html=`<div><span>${context.side==='gift'?'Giá vốn ghi nhận (giá trị lúc nhận)':'Thành tiền'}</span><strong>${money(amount)}</strong></div>`;
    if(context.side==='sell'){
      const costOut=held>1e-6?Math.round(lot.cost*Math.min(qty,held)/held):0,profit=amount-costOut;
      html+=`<div><span>Giá vốn phần bán</span><strong>${money(costOut)}</strong></div><div><span>Lãi/lỗ chốt</span><strong>${investPnlText(amount?profit:null)}</strong></div>`;
    }
    $('#tradePreview').innerHTML=html;
  }
  function fillCounterpartSelect(select,excludeId,selected='',allow=()=>true){
    const accounts=state.assets.filter(item=>item.active&&String(item.id)!==String(excludeId)&&item.typeLabel!=='savingAsset'&&item.group!=='provision'&&allow(item)).sort((a,b)=>(a.group==='cash'?0:1)-(b.group==='cash'?0:1)||a.name.localeCompare(b.name,'vi'));
    select.innerHTML='<option value="">Chọn tài khoản</option>'+accounts.map(item=>`<option value="${item.id}">${esc(item.name)} (${money(item.balance)})</option>`).join('');
    if(selected&&accounts.some(item=>String(item.id)===String(selected)))select.value=String(selected);
  }
  function openTradeModal(id,side){
    const position=investPosition(id);if(!position)return;
    const gold=position.kind==='gold',best=[...position.lots].sort((a,b)=>b.quantity-a.quantity)[0];
    state.tradeContext={id:String(id),side,kind:position.kind};
    const gift=side==='gift';
    $('#investTradeTitle').textContent=`${gift?'Nhận tặng':side==='buy'?'Mua thêm':'Bán bớt'} ${gold?'vàng':position.defaultKey}`;
    $('#tradeCounterpart').closest('.form-row').hidden=gift;$('#tradeNoteRow').hidden=!gift;$('#tradeNote').value='';
    $('#investTradeSummary').innerHTML=`<div><p class="sav-name">${esc(position.name)}</p><p class="sav-bank">${position.quantity>1e-6?`Đang giữ ${investQuantityText(position.kind,position.quantity,position.defaultKey)}`:'Chưa giữ'}</p></div>`;
    $('#tradeGoldTypeRow').hidden=!gold;$('#tradeUnitRow').hidden=!gold;
    fillOptions($('#tradeGoldType'),investGoldTypes(),side==='sell'&&best?best.key:position.defaultKey);$('#tradeUnit').value='luong';
    $('#tradeQty').value='';$('#tradeDate').value=isoDate();
    $('#tradeQtyLabel').textContent=gold?`Số lượng (${$('#tradeUnit').value==='chi'?'chỉ':'lượng'})`:`Số ${position.defaultKey}`;
    $('#tradePriceLabel').textContent=gift?`Giá trị tính lúc nhận (đ/${gold?'lượng':position.defaultKey})`:`${gold?'Giá':'Tỷ giá'} ${side==='buy'?'mua':'bán'} (đ/${gold?'lượng':position.defaultKey})`;
    $('#tradeCounterpartLabel').textContent=side==='buy'?'Trả từ tài khoản':'Nhận tiền vào tài khoản';
    fillCounterpartSelect($('#tradeCounterpart'),id);
    const price=currentTradePrice();$('#tradePrice').value=price?String(Math.round(price*100)/100):'';
    updateTradePreview();$('#investTradeModal').classList.add('open');$('#tradeQty').focus();lucide.createIcons();
  }
  const closeTradeModal=()=>{state.tradeContext=null;$('#investTradeModal').classList.remove('open')};
  async function confirmTrade(){
    const context=state.tradeContext;if(!context)return;
    const position=investPosition(context.id),values=tradeValues(),counterpartId=$('#tradeCounterpart').value,button=$('#confirmInvestTrade');
    if(!(values.qty>0))return toast('Vui lòng nhập số lượng lớn hơn 0.',true);
    if(!(values.price>0))return toast('Vui lòng nhập giá lớn hơn 0.',true);
    if(!$('#tradeDate').value)return toast('Vui lòng chọn ngày.',true);
    if(context.side!=='gift'&&!counterpartId)return toast(context.side==='buy'?'Vui lòng chọn tài khoản trả tiền.':'Vui lòng chọn tài khoản nhận tiền.',true);
    button.disabled=true;
    try{
      const result=await api(`/investments/${context.id}/trade`,{method:'POST',body:JSON.stringify({side:context.side,quantity:Math.round(values.qty*1e6)/1e6,price:Math.round(values.price*100)/100,date:$('#tradeDate').value,counterpartId,note:context.side==='gift'?$('#tradeNote').value.trim():undefined,goldType:values.gold?values.goldType:undefined})});
      closeTradeModal();toast(context.side==='gift'?`Đã ghi nhận quà tặng, giá vốn ${money(result.data.amount)}.`:context.side==='buy'?`Đã mua, trừ ${money(result.data.amount)} từ tài khoản.`:`Đã bán, nhận ${money(result.data.amount)}${result.data.profit?` (${result.data.profit>0?'lãi':'lỗ'} ${money(Math.abs(result.data.profit))})`:''}.`);
      invalidateLoaded();await load(true);await reloadActivePanels();
    }catch(error){toast(error.message,true)}finally{button.disabled=false}
  }
  // Nạp/rút tiền chứng khoán và hạch toán lãi/lỗ
  function openCashModal(id,direction){
    const item=investSecurity(id);if(!item)return;
    state.cashContext={id:String(id),direction};
    const land=item.kind==='realEstate';$('#investCashTitle').textContent=`${direction==='in'?(land?'Đầu tư thêm vào':'Nạp tiền vào'):(land?'Thu tiền về từ':'Rút tiền từ')} ${item.name}`;
    $('#investCashSummary').innerHTML=`<div><p class="sav-name">${esc(item.name)}</p><p class="sav-bank">${land?'Giá vốn sổ sách':'Giá trị tài khoản'} ${money(item.balance)}</p></div>`;
    $('#cashAmount').value='';$('#cashNote').value='';$('#cashDate').value=isoDate();
    $('#cashCounterpartLabel').textContent=direction==='in'?'Lấy tiền từ tài khoản':'Chuyển tiền về tài khoản';
    // Tiền nạp/rút là tiền: không lấy từ (hay trả về) vàng, ngoại tệ, bất động sản.
    const select=$('#cashCounterpart');fillCounterpartSelect(select,id,'',item=>!['gold','forex','realEstate'].includes(item.group));
    $('#investCashModal').classList.add('open');$('#cashAmount').focus();
    // Hồ sơ chung: thêm tài khoản của hồ sơ cá nhân, ghi thành Góp vốn (Bích chi, hồ sơ chung nhận).
    if(direction==='in')api('/investments/cash-sources').then(result=>{
      if(state.cashContext?.id!==String(id)||!(result.data||[]).length)return;
      const own=[...select.options].slice(1),profileName=state.profiles.find(item=>item.id===state.currentProfileId)?.name||'hồ sơ này';
      if(own.length){const group=document.createElement('optgroup');group.label=`Tài khoản của ${profileName}`;own.forEach(option=>group.appendChild(option));select.appendChild(group)}
      for(const group of result.data||[])select.insertAdjacentHTML('beforeend',`<optgroup label="Góp vốn từ ${esc(group.profileName)}">${group.accounts.map(item=>`<option value="p:${esc(group.profileId)}:${item.id}">${esc(item.name)} (${money(item.balance)})</option>`).join('')}</optgroup>`);
    }).catch(()=>{});
  }
  const closeCashModal=()=>{state.cashContext=null;$('#investCashModal').classList.remove('open')};
  async function confirmCash(){
    const context=state.cashContext;if(!context)return;
    const picked=$('#cashCounterpart').value,cross=picked.match(/^p:([^:]+):(\d+)$/),counterpartId=cross?cross[2]:picked,fromProfileId=cross?cross[1]:undefined;
    const amount=Math.round(Number($('#cashAmount').value)),button=$('#confirmInvestCash');
    if(!Number.isFinite(amount)||amount<=0)return toast('Vui lòng nhập số tiền lớn hơn 0.',true);
    if(!$('#cashDate').value)return toast('Vui lòng chọn ngày.',true);
    if(!counterpartId)return toast('Vui lòng chọn tài khoản đối ứng.',true);
    button.disabled=true;
    try{await api(`/investments/${context.id}/cash`,{method:'POST',body:JSON.stringify({direction:context.direction,amount,date:$('#cashDate').value,counterpartId,fromProfileId,note:$('#cashNote').value})});closeCashModal();toast(fromProfileId?'Đã ghi góp vốn: chi ở hồ sơ cá nhân, nạp vào tài khoản này.':context.direction==='in'?'Đã nạp tiền vào tài khoản.':'Đã rút tiền về tài khoản.');invalidateLoaded();await load(true);await reloadActivePanels()}
    catch(error){toast(error.message,true)}finally{button.disabled=false}
  }
  const pnlAccount=()=>state.assets.find(item=>String(item.id)===String(state.pnlAccountId));
  function openPnlModal(accountId){
    const account=state.assets.find(item=>String(item.id)===String(accountId));if(!account)return toast('Không tìm thấy tài khoản.',true);
    state.pnlAccountId=account.id;
    $('#pnlSummary').innerHTML=`<div><p class="sav-name">${esc(account.name)}</p><p class="sav-bank">Giá trị hiện tại trong Firefly</p></div><dl><div><dt>Số dư</dt><dd>${money(account.balance)}</dd></div></dl>`;
    $('#pnlAmount').value='';$('#pnlNote').value='';$('#pnlDate').value=isoDate();
    $('#pnlModal').classList.add('open');$('#pnlAmount').focus();
  }
  const closePnlModal=()=>{state.pnlAccountId=null;$('#pnlModal').classList.remove('open')};
  async function confirmPnl(){
    const account=pnlAccount(),button=$('#confirmPnl'),amount=Math.round(Number($('#pnlAmount').value));
    if(!account)return;
    if(!Number.isFinite(amount)||amount===0||$('#pnlAmount').value==='')return toast('Vui lòng nhập số lãi (dương) hoặc lỗ (âm) khác 0.',true);
    if(!$('#pnlDate').value)return toast('Vui lòng chọn ngày hạch toán.',true);
    button.disabled=true;
    try{await api(`/accounts/${account.id}/investment-pnl`,{method:'POST',body:JSON.stringify({amount,date:$('#pnlDate').value,note:$('#pnlNote').value})});closePnlModal();toast(amount>0?'Đã hạch toán lãi.':'Đã hạch toán lỗ.');invalidateLoaded();await load(true);await reloadActivePanels()}
    catch(error){toast(error.message,true)}finally{button.disabled=false}
  }
  $('#openAddInvest').addEventListener('click',()=>openInvestAccountModal('create'));
  $('#refreshInvest').addEventListener('click',async()=>{const button=$('#refreshInvest');button.disabled=true;try{await api('/refresh',{method:'POST'});invalidateLoaded();await loadInvest()}catch(error){toast(error.message,true)}finally{button.disabled=false}});
  async function investRequest(path,options,message,confirmText){
    if(!confirm(confirmText))return;
    try{await api(path,options);toast(message);invalidateLoaded();await load(true);await reloadActivePanels()}catch(error){toast(error.message,true)}
  }
  const handleInvestClick=event=>{
    const trigger=event.target.closest('[data-invest-menu]');
    if(trigger){event.stopPropagation();const menu=trigger.closest('.account-action-menu');$$('.account-action-menu.open').forEach(item=>{if(item!==menu)item.classList.remove('open')});menu.classList.toggle('open');return}
    const button=event.target.closest('[data-invest-action]');if(!button||button.disabled)return;
    const {investAction:action,id}=button.dataset,account=state.assets.find(item=>String(item.id)===String(id));
    if(action==='open-detail')return showInvestDetail(id);
    if(action==='back')return showInvestList();
    if(action==='open-history')return openAccountHistory(id);
    if(action==='open-txn')return openTransactionInHistory(button.dataset.txn,id);
    if(action==='property-income'||action==='property-expense'){state.prefillAccountId=null;resetTransactionEdit();selectType(action==='property-income'?'income':'expense');state.pendingProperty=String(id);$('#addTxnModal').classList.add('open');ensureCategories();ensureProperties().then(renderPropertyOptions);return}
    if(action==='edit-account')return account?openEditAccount(account):toast('Không tìm thấy tài khoản.',true);
    if(action==='unset')return investRequest(`/investments/${id}/unset`,{method:'POST',body:'{}'},'Đã gỡ khỏi nhóm đầu tư. Tài khoản và giao dịch vẫn còn.',`Gỡ “${button.dataset.name}” khỏi nhóm đầu tư? Tài khoản và mọi giao dịch được giữ nguyên, chỉ không còn tính giá vốn, lãi/lỗ.`);
    if(action==='delete-account')return investRequest(`/accounts/${id}`,{method:'DELETE'},'Đã xóa tài khoản.',`Xóa vĩnh viễn tài khoản “${button.dataset.name}” cùng các giao dịch của nó? Không thể hoàn tác.`);
    if(action==='delete-trade')return investRequest(`/investments/${id}/trades/${button.dataset.trade}`,{method:'DELETE'},'Đã xóa giao dịch.','Xóa lần mua/bán này? Khoản chuyển tiền và khoản lãi/lỗ đi kèm cũng bị xóa khỏi Firefly, không thể hoàn tác.');
    if(action==='delete-entry')return investRequest(`/transactions/${button.dataset.entry}`,{method:'DELETE'},'Đã xóa giao dịch.','Xóa giao dịch này khỏi Firefly? Giá trị tài khoản sẽ thay đổi tương ứng, không thể hoàn tác.');
    if(action==='buy'||action==='sell'||action==='gift')openTradeModal(id,action);
    else if(action==='cash-in'||action==='cash-out')openCashModal(id,action==='cash-in'?'in':'out');
    else if(action==='pnl')openPnlModal(id);
    else if((action==='setup'||action==='convert')&&account)openInvestAccountModal('setup',account,button.dataset.kind||account.invest?.kind||'gold');
  };
  $('#investContent').addEventListener('click',handleInvestClick);$('#investDetail').addEventListener('click',handleInvestClick);
  // Trang chi tiết nằm trong #investDetail (không phải #investContent).
  $('#investDetail').addEventListener('change',async event=>{
    const box=event.target.closest('[data-invest-residence]');if(!box)return;
    const id=box.dataset.investResidence,checked=box.checked,status=text=>{const node=$('#investDetail [data-residence-status]');if(node){node.textContent=text.value;node.className=`invest-residence-status ${text.tone||''}`}};
    box.disabled=true;status({value:'Đang lưu…'});
    try{
      await api(`/investments/${id}/setup`,{method:'POST',body:JSON.stringify({kind:'realEstate',residence:checked})});
      invalidateLoaded();await load(true);await reloadActivePanels();
      status({value:checked?'✓ Đã lưu: tính là nhà đang ở.':'✓ Đã lưu: tính là bất động sản đầu tư.',tone:'ok'});
    }catch(error){
      const again=$(`#investDetail [data-invest-residence="${id}"]`);if(again){again.checked=!checked;again.disabled=false}
      status({value:`Chưa lưu được: ${error.message}`,tone:'err'});
    }finally{const again=$(`#investDetail [data-invest-residence="${id}"]`);if(again&&!again.closest('.invest-residence')?.querySelector('.warn'))again.disabled=false}
  });
  $('#investContent').addEventListener('keydown',event=>{const card=event.target.closest('[data-invest-action="open-detail"]');if(card&&(event.key==='Enter'||event.key===' ')){event.preventDefault();showInvestDetail(card.dataset.id)}});
  ['#investKind','#investCurrency'].forEach(id=>$(id).addEventListener('input',()=>state.investModal&&syncInvestAccountFields()));
  $('#investCurrency').addEventListener('change',loadImportCandidates);
  $('#closeInvestAccount').addEventListener('click',closeInvestAccountModal);$('#cancelInvestAccount').addEventListener('click',closeInvestAccountModal);$('#saveInvestAccount').addEventListener('click',saveInvestAccount);
  ['#tradeQty','#tradePrice','#tradeGoldType'].forEach(id=>$(id).addEventListener('input',updateTradePreview));
  $('#tradeUnit').addEventListener('change',()=>{const context=state.tradeContext;if(!context)return;const chi=$('#tradeUnit').value==='chi',price=currentTradePrice();$('#tradeQtyLabel').textContent=`Số lượng (${chi?'chỉ':'lượng'})`;$('#tradePriceLabel').textContent=context.side==='gift'?`Giá trị tính lúc nhận (đ/${chi?'chỉ':'lượng'})`:`Giá ${context.side==='buy'?'mua':'bán'} (đ/${chi?'chỉ':'lượng'})`;$('#tradePrice').value=price?String(Math.round(price*100)/100):'';updateTradePreview()});
  $('#investTradeModal').addEventListener('click',event=>{
    const context=state.tradeContext;if(!context)return;
    if(event.target.closest('[data-trade-current]')){const price=currentTradePrice();if(price){$('#tradePrice').value=String(Math.round(price*100)/100);updateTradePreview()}}
    if(event.target.closest('[data-trade-all]')){const position=investPosition(context.id),key=context.kind==='gold'?$('#tradeGoldType').value:position.defaultKey,held=position.lots.find(item=>item.key===key)?.quantity||0,chi=context.kind==='gold'&&$('#tradeUnit').value==='chi';$('#tradeQty').value=String(Math.round(held*(chi?10:1)*1e6)/1e6);updateTradePreview()}
  });
  $('#closeInvestTrade').addEventListener('click',closeTradeModal);$('#cancelInvestTrade').addEventListener('click',closeTradeModal);$('#confirmInvestTrade').addEventListener('click',confirmTrade);
  $('#closeInvestCash').addEventListener('click',closeCashModal);$('#cancelInvestCash').addEventListener('click',closeCashModal);$('#confirmInvestCash').addEventListener('click',confirmCash);
  $('#closePnlModal').addEventListener('click',closePnlModal);$('#cancelPnl').addEventListener('click',closePnlModal);$('#confirmPnl').addEventListener('click',confirmPnl);
  // ===== Bảo hiểm: hợp đồng, kỳ phí, giá trị tài khoản và thời gian còn bảo vệ. Dữ liệu nằm trong wallet-ui.db; giao dịch Firefly chỉ được gán vào hợp đồng, không bị sửa. =====
  const insKindText={life:'Nhân thọ',health:'Sức khỏe',vehicle:'Xe',other:'Khác'},insIconName={life:'shield-check',health:'heart',vehicle:'car',other:'umbrella'};
  const insPhaseText={mandatory:'Đang trong giai đoạn đóng phí bắt buộc',flexible:'Đóng phí linh hoạt',regular:'Đóng phí định kỳ',renewal:'Tái tục hằng năm',none:'Không có kỳ phí cố định',inactive:'Không còn hiệu lực'};
  const insPeriodText={year:'năm',half:'nửa năm',quarter:'quý',month:'tháng'},insStatusText={active:'Đang hiệu lực',lapsed:'Mất hiệu lực',ended:'Đã kết thúc'};
  const insLinkKindText={premium:'Phí định kỳ',topup:'Đóng thêm',withdraw:'Rút về',fee:'Ghi chi phí từ tài khoản bảo hiểm',mirror:'Bản sao (không tính)'},insLevelText={danger:'Gấp',warn:'Chú ý',info:'Lưu ý',ok:'Khớp'};
  const insBenefitCategoryText={death:'Tử vong / TTTBVV',accident:'Tai nạn',critical:'Bệnh hiểm nghèo / ung thư',medical:'Y tế',investment:'Đầu tư, lãi suất',bonus:'Thưởng, cộng thêm',support:'Hỗ trợ khác',other:'Khác'};
  const insChip=(level,text)=>`<span class="ins-chip ${level}">${esc(text)}</span>`;
  const insYears=value=>`${numberText(Math.round(value*10)/10,1)} năm`;
  const insContract=id=>state.insurance?.contracts.find(item=>String(item.id)===String(id));
  // Loại chỉ lưu trữ (cấu hình insurance.storageOnlyKinds): hiện thông tin, không tính vào tổng hợp, tài sản và báo cáo.
  const insStorageOnly=item=>Boolean(item&&(state.insurance?.settings?.storageOnlyKinds||[]).includes(item.kind));
  const insStorageHidden=new Set(['Năm hợp đồng hiện tại','Giai đoạn','Phí','Ân hạn','Số tiền bảo hiểm','Hồ sơ ghi sổ','Tài khoản Firefly','Kỳ phí tiếp theo','Tái tục tiếp theo']);
  const insDaysTo=(from,to)=>Math.round((Date.parse(`${to}T00:00:00Z`)-Date.parse(`${from}T00:00:00Z`))/864e5);
  function insStorageChips(item){
    const chips=[insChip('muted','Chỉ lưu trữ · không tính vào báo cáo')];
    if(item.status!=='active')chips.push(insChip('muted',insStatusText[item.status]));
    else if(item.endDate){const left=insDaysTo(state.insurance.asOf,item.endDate);chips.push(left<0?insChip('danger',`Đã hết hạn ${formatDay(item.endDate)}`):insChip(left<=60?'warn':'ok',`Hiệu lực đến ${formatDay(item.endDate)} · còn ${left} ngày`))}
    return chips.join('');
  }
  const insProfileName=id=>state.insurance?.profiles.find(item=>item.id===id)?.name||'—';
  const insAddDays=(value,count)=>{const date=new Date(`${value}T00:00:00Z`);date.setUTCDate(date.getUTCDate()+count);return date.toISOString().slice(0,10)};
  const isInsuranceTab=()=>$('#page-wallet').classList.contains('active')&&$('#wc-insurance').classList.contains('active');
  const insMetric=(label,html,note,key)=>`<div class="report-metric"><span>${label}${key?` ${tip(key)}`:''}</span><strong>${html}</strong><small>${note}</small></div>`;
  const insPremiumText=item=>insPeriodText[item.premiumPeriod]&&item.premiumAmount>0?`${money(item.premiumAmount)}/${insPeriodText[item.premiumPeriod]}`:item.premiumPeriod==='single'&&item.premiumAmount>0?`${money(item.premiumAmount)} một lần`:'—';
  function insChips(item){
    if(insStorageOnly(item))return insStorageChips(item);
    const cfg=state.insurance.settings,chips=[];
    if(item.status!=='active')return insChip('muted',insStatusText[item.status]);
    if(item.due?.state==='grace')chips.push(insChip('danger',`Quá hạn · còn ${item.due.lapseIn} ngày ân hạn`));
    else if(item.due)chips.push(insChip(item.due.state==='soon'?(item.due.daysLeft<=cfg.reminderDays[1]?'danger':'warn'):'ok',`${item.phase==='renewal'?'Tái tục':'Đến hạn'} ${formatDay(item.due.date)} · còn ${item.due.daysLeft} ngày`));
    else if(item.phase==='flexible')chips.push(insChip('info','Đóng phí linh hoạt'));
    if(item.cover){
      if(item.cover.years===null)chips.push(insChip('ok','Còn bảo vệ đến hết hợp đồng (ước tính)'));
      else chips.push(insChip(item.cover.years<cfg.coverDangerYears?'danger':item.cover.years<cfg.coverWarnYears?'warn':'ok',`Còn bảo vệ ~${insYears(item.cover.years)}`));
    }else if(item.kind==='life'&&item.asset&&!item.latestValue)chips.push(insChip('muted','Chưa có sao kê giá trị'));
    return chips.join('');
  }
  function insCard(item){
    const stats=insStorageOnly(item)?[['Bên mua',esc(item.policyholder||'—')],['Công ty bảo hiểm',esc(item.insurer||'—')],['Hiệu lực',`${formatDay(item.startDate)} → ${formatDay(item.endDate)}`],['Quyền lợi đã lưu',`${item.benefits.length} mục`]]:[['Số tiền bảo hiểm',item.sumAssured?money(item.sumAssured):'—'],['Phí mỗi kỳ',insPremiumText(item)],['Đã đóng',money(item.paid)],...(item.kind==='life'?[['Số dư hiện tại',item.latestValue?money(item.latestValue.value):'chưa có sao kê'],['Chi phí đã bị trừ',item.fees!==null?`${money(item.fees)}${item.feeShare!==null?` (${Math.round(item.feeShare*100)}%)`:''}`:'—']]:[['Năm hợp đồng',item.policyYear?`Năm ${item.policyYear}`:'—']])];
    return `<div class="invest-card compact" role="button" tabindex="0" data-ins-action="open" data-id="${item.id}"><div class="invest-card-head"><span class="invest-icon ins-${item.kind}"><i data-lucide="${insIconName[item.kind]}"></i></span><div class="invest-card-title"><b>${esc(item.name)}</b><small>${esc([item.insurer,item.policyNo].filter(Boolean).join(' · ')||insKindText[item.kind])}</small>${item.coInsured?.length?`<small>Bảo vệ thêm: ${esc(item.coInsured.join(', '))}</small>`:''}</div><i class="invest-chevron" data-lucide="chevron-right"></i></div><div class="ins-chips">${insChips(item)}</div><div class="invest-mini-stats">${stats.map(([name,html])=>`<div><span>${name}</span><b>${html}</b></div>`).join('')}</div></div>`;
  }
  function renderInsurance(){
    const data=state.insurance;if(!data)return;
    $('#insuranceSummary').innerHTML='';
    $('#insuranceScope').innerHTML=insScopeNote(data);
    renderInsuranceGroups();
    const rows=data.reconciliation.map(entry=>`<div><span>${esc(insProfileName(entry.profileId))} · tài khoản “${esc(entry.name||`#${entry.accountId}`)}”: số dư ${entry.balance===null?'không đọc được':money(entry.balance)}, tổng giá vốn các hợp đồng ${money(entry.booked)}</span>${entry.diff===null?insChip('muted','Không đối chiếu được'):entry.diff===0?insChip('ok','Khớp'):insChip('warn',`Chênh ${signedMoney(entry.diff)}`)}</div>`);
    $('#insuranceReconcile').innerHTML=rows.length||data.warnings.length?`<section class="health-section"><div class="health-section-head"><h2>Đối chiếu với tài khoản Firefly ${tip('ins.reconcile')}</h2></div><div class="ins-reconcile">${rows.join('')}${data.warnings.map(text=>`<p class="health-note">${esc(text)}</p>`).join('')}</div></section>`:'';
    lucide.createIcons();renderInsuranceDetail();
  }
  // ===== Gom nhóm theo loại bảo hiểm: mỗi nhóm thu gọn được, nhóm nào chưa có thì không hiện. Trạng thái thu gọn nhớ trong trình duyệt. =====
  const INS_GROUPS=[
    {key:'life',title:'Nhóm bảo hiểm nhân thọ',icon:'shield-check'},
    {key:'social',title:'Nhóm bảo hiểm xã hội',icon:'landmark'},
    {key:'health',title:'Nhóm bảo hiểm sức khỏe',icon:'heart'},
    {key:'vehicle',title:'Nhóm bảo hiểm xe',icon:'car'},
    {key:'other',title:'Nhóm bảo hiểm khác',icon:'umbrella'}
  ];
  const INS_CLOSED_KEY='homewallet.insGroupsClosed';
  function insGroupsClosed(){
    if(!state.insGroupsClosed){let saved=[];try{saved=JSON.parse(localStorage.getItem(INS_CLOSED_KEY)||'[]')}catch{}state.insGroupsClosed=new Set(Array.isArray(saved)?saved:[])}
    return state.insGroupsClosed;
  }
  function insGroupHtml(group,subtitle,body){
    return `<details class="ins-group" data-ins-group="${group.key}" ${insGroupsClosed().has(group.key)?'':'open'}><summary class="ins-group-head"><span class="invest-icon ins-${group.key}"><i data-lucide="${group.icon}"></i></span><span class="ins-group-title"><b>${group.title}</b><small>${subtitle}</small></span><i class="ins-group-chevron" data-lucide="chevron-down"></i></summary><div class="ins-group-body">${body}</div></details>`;
  }
  // "Cần chú ý" của các hợp đồng trong một nhóm: chỉ liệt kê hợp đồng thuộc nhóm đó.
  const insAttentionHtml=entries=>entries.length?`<div class="invest-suggest ins-attention"><h3>Cần chú ý</h3>${entries.map(item=>`<div>${insChip(item.level,insLevelText[item.level])}<span><b>${esc(insContract(item.contractId)?.name||'')}</b> · ${esc(item.text)}</span><button type="button" class="health-link-btn" data-ins-action="open" data-id="${item.contractId}"><i data-lucide="arrow-right"></i> Mở</button></div>`).join('')}</div>`:'';
  // Bốn ô tổng hợp (phí sắp tới, đã đóng, số dư, chi phí công ty trừ) của các hợp đồng tính vào báo cáo; nằm trong nhóm đầu tiên có hợp đồng loại đó.
  function insSummaryHtml(data){
    const summary=data.summary,paidWithStatement=data.report?.totals.paidWithStatement||0;
    return `<div class="report-metric-grid">${[
      insMetric('Phí 12 tháng tới',money(summary.planned12),'Kỳ phí bắt buộc hoặc tái tục chưa đóng','ins.planned'),
      insMetric('Tổng tiền đã đóng',money(summary.paid),`12 tháng qua: ${money(summary.last12)}`,'ins.last12'),
      insMetric('Số dư các hợp đồng',summary.withStatement?money(summary.value):'—',`${summary.withStatement}/${summary.activeCount} hợp đồng có sao kê · chỉ để theo dõi, không tính vào tài sản`,'ins.value'),
      insMetric('Chi phí công ty đã trừ',summary.withStatement?money(summary.fees):'—',summary.withStatement&&paidWithStatement?`${Math.round(summary.fees/paidWithStatement*100)}% số tiền đã đóng · xem Báo cáo › Chi phí bảo hiểm`:'Cần sao kê giá trị','ins.fees')
    ].join('')}</div>`;
  }
  function renderInsuranceGroups(){
    const box=$('#insuranceGroups'),data=state.insurance;if(!box||!data)return;
    const social=state.social&&state.social.available!==false?state.social:null;
    // Bảng "Mức bảo vệ theo người" tổng hợp các hợp đồng tính vào báo cáo: đặt trong nhóm đầu tiên có hợp đồng loại đó (thường là nhân thọ).
    const coverageHost=INS_GROUPS.find(group=>group.key!=='social'&&data.contracts.some(item=>item.kind===group.key&&!insStorageOnly(item)))?.key;
    const html=INS_GROUPS.map(group=>{
      if(group.key==='social'){
        if(!social)return '';
        return insGroupHtml(group,`${social.people.length} người tham gia · ước tính hưu trí, chỉ để xem`,`<div class="invest-list">${social.people.map(socCardHtml).join('')}</div>`);
      }
      const list=data.contracts.filter(item=>item.kind===group.key);
      if(!list.length)return '';
      const storage=list.every(insStorageOnly),planned=list.reduce((total,item)=>total+item.planned12,0),people=[...new Set(list.map(item=>item.insured))];
      const ownIds=new Set(list.map(item=>item.id)),attention=insAttentionHtml(data.summary.attention.filter(entry=>ownIds.has(entry.contractId))),coverage=group.key===coverageHost?insCoverageHtml(data):'';
      const body=(group.key===coverageHost?insSummaryHtml(data):'')+attention+coverage+people.map(person=>{
        const own=list.filter(item=>item.insured===person),ownPlanned=own.reduce((total,item)=>total+item.planned12,0);
        return `<section class="health-section"><div class="health-section-head"><h2>${esc(person)}</h2><p>${own.length} hợp đồng · ${storage?'chỉ lưu trữ':`phí 12 tháng tới ${money(ownPlanned)}`}</p></div><div class="invest-list">${own.map(insCard).join('')}</div></section>`;
      }).join('');
      return insGroupHtml(group,`${list.length} hợp đồng · ${storage?'chỉ lưu trữ, không tính vào tài sản và báo cáo':`phí 12 tháng tới ${money(planned)}`}`,body);
    }).filter(Boolean).join('');
    box.innerHTML=html||'<div class="api-empty">Chưa có hợp đồng bảo hiểm. Bấm “Thêm hợp đồng” để bắt đầu.</div>';
    lucide.createIcons();
  }
  // ===== Bảo hiểm xã hội (mục trong tab Bảo hiểm): chỉ để xem, tính ở server (social.js), nhập lương đóng điều chỉnh ngay tại mục. =====
  const socSpan=span=>span.totalMonths<=0?'0 tháng':[span.years?`${span.years} năm`:'',span.months?`${span.months} tháng`:''].filter(Boolean).join(' ');
  const socMonthText=value=>value?`${value.slice(5,7)}/${value.slice(0,4)}`:'—';
  const socSexText={male:'Nam',female:'Nữ'};
  const socPct=value=>numberText(Math.round(value*1000)/10,1);
  const socForbidden=()=>document.body.classList.contains('not-owner');
  // Chỉ xem: người không phải chủ hoặc đang xem hồ sơ gộp (ghi phải ở hồ sơ cụ thể).
  // BHXH: chỉ xem ở hồ sơ nhóm; người không phải chủ chỉ sửa được ở hồ sơ của chính họ (không ở hồ sơ thành viên khác đang xem nhờ nhóm).
  const socReadOnly=()=>Boolean(state.social?.group)||(socForbidden()&&Boolean(state.profiles.find(item=>item.id===state.currentProfileId)?.shared));
  function socPersonForm(person){
    return `<form class="soc-form" data-soc-form="person"><div class="soc-form-fields"><label>Ngày sinh<input type="date" class="form-input" id="socBirth" value="${esc(person?.birth||'')}" required></label><label>Giới tính<select class="form-input" id="socSex"><option value="male" ${person?.sex==='male'?'selected':''}>Nam (nghỉ hưu 62 tuổi)</option><option value="female" ${person?.sex==='female'?'selected':''}>Nữ (nghỉ hưu 60 tuổi)</option></select></label></div><button type="submit" class="health-link-btn"><i data-lucide="check"></i> Lưu thông tin</button></form>`;
  }
  function socSalaryForm(){
    const next=new Date();next.setMonth(next.getMonth()+1);const suggested=`${next.getFullYear()}-${padDatePart(next.getMonth()+1)}`;
    return `<form class="soc-form" data-soc-form="salary"><div class="soc-form-fields"><label>Áp dụng từ tháng<input type="month" class="form-input" id="socMonth" value="${suggested}" required></label><label>Mức lương đóng BHXH mới (đ/tháng)<input type="number" class="form-input" id="socSalary" min="1" step="1" inputmode="numeric" placeholder="Ví dụ 25000000" required></label><label>Ghi chú<input type="text" class="form-input" id="socNote" maxlength="120" placeholder="Không bắt buộc" autocomplete="off"></label></div><button type="submit" class="health-link-btn"><i data-lucide="plus"></i> Thêm lương điều chỉnh</button></form>`;
  }
  function socHtml(data){
    const head=`<div class="invest-detail-head"><button type="button" class="health-link-btn" data-ins-action="back"><i data-lucide="arrow-left"></i> Tất cả bảo hiểm</button></div><div class="invest-detail-title"><span class="invest-icon ins-social"><i data-lucide="landmark"></i></span><div><h2>Bảo hiểm xã hội bắt buộc${state.social?.group?` · ${esc(data.profileName)}`:''} ${tip('soc.about')}</h2><small>BHXH bắt buộc · ước tính</small></div><div class="ins-chips">${socChip(data)}</div></div><p class="health-note soc-intro">Chỉ để xem: không đọc hay ghi giao dịch Firefly, không tính vào thu chi, tiết kiệm hay tài sản.</p>`;
    if(!data.configured){
      if(socReadOnly())return `<div class="soc-detail">${head}<div class="api-empty">Hồ sơ này chưa thiết lập BHXH.</div></div>`;
      return `<div class="soc-detail">${head}${data.needs==='person'?`<p class="health-note">Hồ sơ này chưa thiết lập BHXH. Nhập ngày sinh và giới tính để tính tuổi nghỉ hưu, rồi nhập các mốc mức lương đóng.</p>${socPersonForm(null)}`:`<p class="health-note">Chưa có mốc mức lương đóng nào. Nhập tháng bắt đầu đóng và mức lương đóng đầu tiên; mỗi lần đổi lương đóng thì thêm một mốc.</p>${socSalaryForm()}`}</div>`;
    }
    const cond=data.conditions,pension=data.pension,contribution=data.contribution,params=data.params,paid=data.paid;
    const ok=cond.eligible;
    const lack=[!cond.age.ok?`tuổi (còn ${socSpan(cond.age.remaining)})`:'',!cond.years.ok?`số năm đóng (còn ${socSpan({years:Math.floor(cond.years.missingMonths/12),months:cond.years.missingMonths%12,totalMonths:cond.years.missingMonths})})`:''].filter(Boolean);
    const tiles=[
      insMetric('Đủ điều kiện hưởng lương hưu chưa',ok?'Đã đủ':'Chưa đủ',ok?'Đủ tuổi và đủ số năm đóng':`Còn thiếu ${lack.join(' và ')}`,'soc.eligible'),
      insMetric('Ngày bắt đầu hưởng',pension.eligibleNow?'Đã đến hạn':formatDay(pension.startDate),pension.eligibleNow?'Có thể làm thủ tục hưởng':`Còn ${socSpan(pension.until)} · nghỉ hưu cuối tháng ${socMonthText(pension.retireMonth)}`,'soc.start'),
      insMetric('Lương hưu dự kiến / tháng',pension.monthly===null?'Chưa đủ điều kiện':money(pension.monthly),pension.monthly===null?esc(pension.reason||''):`Theo giá hôm nay · ${socPct(pension.rate)}% × bình quân ${money(pension.average)}`,'soc.pension'),
      insMetric('Bạn đóng mỗi tháng',money(contribution.employee.total),`Công ty đóng thêm ${money(contribution.employer.total)} · lương đóng ${money(contribution.base)}`,'soc.contribution')
    ].join('');
    const yearsPct=Math.min(100,Math.round(paid.totalMonths/(params.minYears*12)*100));
    const conditions=`<div class="soc-conditions">
      <div class="soc-cond"><div class="soc-cond-head">${insChip(cond.age.ok?'ok':'warn',cond.age.ok?'Đã đủ tuổi':'Chưa đủ tuổi')}<b>Tuổi nghỉ hưu ${cond.age.required} (${socSexText[data.person.sex]})</b></div><p>Hiện ${cond.age.current.years} tuổi ${cond.age.current.months} tháng · đủ ${cond.age.required} tuổi vào ngày ${formatDay(cond.age.reachDay)}${cond.age.ok?'':` (còn ${socSpan(cond.age.remaining)})`}</p></div>
      <div class="soc-cond"><div class="soc-cond-head">${insChip(cond.years.ok?'ok':'warn',cond.years.ok?'Đã đủ năm đóng':'Chưa đủ năm đóng')}<b>Tối thiểu ${cond.years.required} năm đóng</b></div><div class="soc-bar" role="img" aria-label="${yearsPct}% số năm tối thiểu"><i style="width:${yearsPct}%"></i></div><p>Đã đóng ${socSpan(paid)} (${paid.totalMonths} tháng) từ ${socMonthText(paid.firstMonth)}${cond.years.ok?'':` · đủ ${cond.years.required} năm vào tháng ${socMonthText(cond.years.reachMonth)}`}</p></div>
    </div>`;
    const detail=`<dl class="soc-facts">
      <div><dt>Thời gian đóng đến lúc nghỉ hưu</dt><dd>${socSpan(pension.contributionYears)}${pension.countedYears!==pension.contributionYears.totalMonths/12?` · tính ${pension.countedYears} năm`:''}</dd></div>
      <div><dt>Tỷ lệ hưởng</dt><dd>${pension.rate===null?'—':`${socPct(pension.rate)}%`}<small>${pension.rate!==null&&pension.rate>=pension.maxRate?`tối đa, đạt khi đóng đủ ${pension.yearsForMax} năm`:`tối đa ${Math.round(pension.maxRate*100)}% khi đóng đủ ${pension.yearsForMax} năm`}</small></dd></div>
      <div><dt>Bình quân lương đóng (đã trượt giá)</dt><dd>${money(pension.average)}</dd></div>
      <div><dt>Lương hưu mỗi tháng</dt><dd><b>${pension.monthly===null?'—':money(pension.monthly)}</b><small>theo giá hôm nay</small></dd></div>
    </dl>`;
    const side=(title,part,total)=>`<div class="soc-pay"><h4>${title} <span>${socPct(part.rate)}%</span></h4>${part.items.map(item=>`<div><span>${esc(item.label)} <small>${socPct(item.rate)}%</small></span><b>${money(item.amount)}</b></div>`).join('')}<div class="soc-pay-total"><span>Mỗi tháng</span><b>${money(part.total)}</b></div><div class="soc-pay-total"><span>Đã đóng đến nay (ước tính)</span><b>${money(total)}</b></div></div>`;
    const pays=`<div class="soc-pays">${side('Người lao động (bạn)',contribution.employee,paid.employee)}${side('Công ty',contribution.employer,paid.employer)}</div>${contribution.capped?`<p class="health-note">Lương đóng ${money(contribution.salary)} vượt trần ${money(contribution.cap)}; chỉ tính trên phần trần.</p>`:''}`;
    const stateChip={current:insChip('ok','Đang áp dụng'),future:insChip('info','Dự kiến'),past:''};
    const history=[...data.salaries].reverse().map(row=>`<div class="soc-row"><span class="soc-row-main"><b>${socMonthText(row.fromMonth)}${row.toMonth?` → ${socMonthText(row.toMonth)}`:' trở đi'}</b>${row.note?`<small>${esc(row.note)}</small>`:''}</span><span class="soc-row-salary">${money(row.salary)}<small>bạn đóng ${money(row.employee)}/tháng</small></span><span class="soc-row-state">${stateChip[row.state]}</span><button type="button" class="soc-del" data-soc-action="del-salary" data-id="${row.id}" title="Xóa mốc này" aria-label="Xóa mốc lương đóng"><i data-lucide="x"></i></button></div>`).join('');
    const auto=contribution.auto,autoText=auto.futureAdjusted?'Các tháng sau cùng dùng mức lương đóng ở mốc gần nhất ở trên.':`Từ nay đến hết ${socMonthText(pension.retireMonth)} không có lương điều chỉnh nên app tự tính mức đóng theo luật trên mức lương gần nhất <b>${money(auto.salary)}</b> (từ ${socMonthText(auto.fromMonth)}).`;
    const notes=[...data.notes,'Giả định đóng liên tục, không gián đoạn, từ mốc đầu tiên đến tháng đủ tuổi nghỉ hưu.',params.adjustNote].filter(Boolean);
    const edit=socReadOnly()?'':`<div class="soc-edit"><h3>Nhập lương đóng điều chỉnh</h3>${socSalaryForm()}<details class="soc-person"><summary>Thông tin người đóng: ${formatDay(data.person.birth)} · ${socSexText[data.person.sex]}</summary>${socPersonForm(data.person)}</details></div>`;
    return `<div class="soc-detail">${head}<div class="report-metric-grid" id="socSummary">${tiles}</div>${conditions}${detail}<h3 class="soc-h3">Mức đóng hằng tháng theo luật ${tip('soc.contribution')}</h3>${pays}<h3 class="soc-h3">Lịch sử mức lương đóng</h3><div class="soc-list">${history}</div><p class="health-note">${autoText}</p>${edit}<details class="soc-sources"><summary>Cơ sở tính và lưu ý (kiểm tra luật lần cuối ${formatDay(params.checkedAt)})</summary><ul>${notes.map(text=>`<li>${esc(text)}</li>`).join('')}${params.sources.map(text=>`<li class="muted">${esc(text)}</li>`).join('')}</ul></details></div>`;
  }
  const socChip=data=>!data.configured?insChip('muted','Chưa thiết lập'):data.conditions.eligible?insChip('ok','Đã đủ điều kiện hưởng'):insChip('warn','Chưa đủ điều kiện hưởng');
  // Một ô chung trong danh sách bảo hiểm: số chính; bấm vào mở trang chi tiết (socHtml).
  function socCardHtml(data){
    const stats=data.configured?[['Lương hưu dự kiến / tháng',data.pension.monthly===null?'—':money(data.pension.monthly)],['Bắt đầu hưởng',data.pension.eligibleNow?'Đã đến hạn':formatDay(data.pension.startDate)],['Đã đóng',socSpan(data.paid)],['Bạn đóng mỗi tháng',money(data.contribution.employee.total)]]:[];
    const who=state.social?.group?`${data.profileName} · `:'';
    const sub=data.configured?`${who}${socSexText[data.person.sex]} · sinh ${formatDay(data.person.birth)} · nghỉ hưu ${data.conditions.age.required} tuổi`:(socReadOnly()?'Hồ sơ này chưa thiết lập BHXH':'Bấm để nhập ngày sinh và mức lương đóng');
    return `<div class="invest-card compact" role="button" tabindex="0" data-soc-action="open" data-soc-id="${esc(data.profileId)}"><div class="invest-card-head"><span class="invest-icon ins-social"><i data-lucide="landmark"></i></span><div class="invest-card-title"><b>Bảo hiểm xã hội bắt buộc</b><small>${esc(sub)}</small></div><i class="invest-chevron" data-lucide="chevron-right"></i></div><div class="ins-chips">${socChip(data)}</div>${stats.length?`<div class="invest-mini-stats">${stats.map(([name,html])=>`<div><span>${name}</span><b>${html}</b></div>`).join('')}</div>`:''}</div>`;
  }
  // Trang chi tiết BHXH có mã 'social-<id hồ sơ>'; trả về id hồ sơ hoặc null.
  const socDetailKey=()=>String(state.insuranceDetailId||'').startsWith('social-')?String(state.insuranceDetailId).slice(7):null;
  function renderSocial(){
    renderInsuranceGroups();
    if(socDetailKey()!==null)renderInsuranceDetail();
  }
  async function socialRequest(path,options){
    try{const result=await api(`/social-insurance${path}`,options);state.social=result.data;renderSocial();return true}
    catch(error){toast(error.message,true);return false}
  }
  $('#wc-insurance').addEventListener('submit',async event=>{
    const form=event.target.closest('[data-soc-form]');if(!form)return;event.preventDefault();
    const button=form.querySelector('button[type="submit"]');button.disabled=true;
    try{
      if(form.dataset.socForm==='person'){if(await socialRequest('/person',{method:'PUT',body:JSON.stringify({birth:$('#socBirth').value,sex:$('#socSex').value})}))toast('Đã lưu thông tin BHXH.')}
      else if(await socialRequest('/salaries',{method:'POST',body:JSON.stringify({fromMonth:$('#socMonth').value,salary:$('#socSalary').value,note:$('#socNote').value.trim()})}))toast('Đã lưu mức lương đóng.');
    }finally{const stillThere=document.body.contains(button);if(stillThere)button.disabled=false}
  });
  $('#wc-insurance').addEventListener('click',async event=>{
    const open=event.target.closest('[data-soc-action="open"]');if(open){showInsuranceDetail(`social-${open.dataset.socId}`);return}
    const target=event.target.closest('[data-soc-action="del-salary"]');if(!target)return;
    if(!confirm('Xóa mốc lương đóng này? Các tháng sau đó sẽ dùng mốc trước đó.'))return;
    if(await socialRequest(`/salaries/${target.dataset.id}`,{method:'DELETE'}))toast('Đã xóa mốc lương đóng.');
  });
  // Mỗi hợp đồng do một hồ sơ quản lý: tab và báo cáo chỉ hiện hợp đồng của hồ sơ đang xem.
  const insScopeNote=data=>data.group?`<p class="health-note ins-scope">Đang xem tất cả hợp đồng của <b>${esc(data.group.name)}</b> (${data.group.members.map(esc).join(', ')}). Chọn một hồ sơ cụ thể để thêm hoặc sửa hợp đồng.</p>`:`<p class="health-note ins-scope">Hợp đồng đang quản lý ở hồ sơ <b>${esc(data.profiles.find(item=>item.id===data.currentProfileId)?.name||'')}</b>.${data.otherProfiles?.length?` ${data.otherProfiles.map(item=>`Hồ sơ ${esc(item.name)} còn ${item.count} hợp đồng`).join('; ')} (đổi hồ sơ ở góc trên để xem).`:''}</p>`;
  // Mức bảo vệ theo người, cộng từ các quyền lợi chính của mọi hợp đồng đang hiệu lực.
  function insCoverageHtml(data){
    if(!data.coverage?.length)return '';
    const cats=['death','accident','critical'];
    const rows=data.coverage.map(person=>`<tr><td><b>${esc(person.insured)}</b><small>${person.contracts.map(esc).join(' · ')}</small></td>${cats.map(cat=>`<td class="num-col">${person.totals[cat]?money(person.totals[cat]):'<span class="muted">—</span>'}</td>`).join('')}<td>${person.waiting?insChip('warn',`${person.waiting} quyền lợi đang chờ`):''}</td></tr>`).join('');
    return `<section class="health-section"><div class="health-section-head"><h2>Mức bảo vệ theo người ${tip('ins.coverage')}</h2><p>Cộng các quyền lợi chính (★) của hợp đồng đang hiệu lực. “—” là người này chưa có quyền lợi chính nhóm đó trong hợp đồng nào.</p></div><div class="health-table-wrap ins-coverage"><table class="invest-table"><thead><tr><th>Người được bảo hiểm</th>${cats.map(cat=>`<th class="num-col">${insBenefitCategoryText[cat]}</th>`).join('')}<th></th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }
  const insBenefitChip=benefit=>benefit.status==='waiting'?insChip('warn',`Chờ đến ${formatDay(benefit.waitEnd)}`):benefit.status==='expired'?insChip('muted','Hết hiệu lực'):benefit.status==='exhausted'?insChip('muted','Hết lượt'):benefit.status==='inactive'?insChip('muted','Hợp đồng không hiệu lực'):insChip('ok','Đang bảo vệ');
  // Hạn mức còn lại từ hồ sơ bồi thường (server tính trong insurance.js: limits). Chỉ hiện dòng nhỏ ở quyền lợi đã có hồ sơ; bảng tổng ở insLimitsSection.
  function insLimitText(benefit){
    const limit=benefit.limit;if(!limit||!limit.hasClaims)return '';
    const parts=[];
    if(limit.limit!==undefined)parts.push(`đã dùng ${money(limit.usedAmount)}, còn ${money(limit.remaining)}${limit.available!==undefined&&limit.available<limit.remaining?` (thực tế còn ${money(limit.available)} vì hạn mức chung)`:''}`);
    else if(limit.usedAmount>0)parts.push(`đã được duyệt ${money(limit.usedAmount)}`);
    if(limit.maxDays!==undefined)parts.push(`${limit.usedDays}/${limit.maxDays} ngày`);
    return parts.length?`<small class="ins-limit">${parts.join(' · ')}</small>`:'';
  }
  function insLimitsSection(item){
    const rows=item.benefits.filter(benefit=>benefit.limit&&(benefit.limit.limit!==undefined||benefit.limit.maxDays!==undefined));
    if(!rows.length)return '';
    const ordered=[...rows.filter(benefit=>benefit.limit.pooled),...rows.filter(benefit=>!benefit.limit.pooled)];
    const row=benefit=>{
      const limit=benefit.limit;let cells;
      if(limit.limit!==undefined){const pct=limit.limit>0?Math.min(100,Math.round(limit.usedAmount/limit.limit*100)):0;cells=`<div class="ins-limit-main"><span>${money(limit.usedAmount)} / ${money(limit.limit)}</span><div class="soc-bar" role="img" aria-label="${pct}% hạn mức đã dùng"><i style="width:${pct}%"></i></div></div><b class="${limit.remaining<=0?'neg':''}">còn ${money(limit.remaining)}</b>`}
      else cells='<div class="ins-limit-main"></div><b></b>';
      const days=limit.maxDays!==undefined?`<small>${limit.usedDays}/${limit.maxDays} ngày${limit.availableDays!==undefined&&limit.availableDays<limit.remainingDays?` · thực tế còn ${limit.availableDays} ngày`:''}</small>`:'';
      const real=limit.limit!==undefined&&limit.available!==undefined&&limit.available<limit.remaining?`<small>Thực tế còn dùng được ${money(limit.available)} do hạn mức chung</small>`:'';
      return `<div class="ins-limit-row${limit.pooled?' pool':''}"><span class="ins-limit-name"><b>${esc(benefit.name)}</b>${days}${real}</span>${cells}</div>`;
    };
    return `<section class="invest-detail-section"><h3>Hạn mức còn lại trong năm hợp đồng <small>tính từ các hồ sơ bồi thường đã ghi, chỉ hồ sơ được duyệt và ngày khám trong hiệu lực</small></h3><div class="ins-limits">${ordered.map(row).join('')}</div></section>`;
  }
  const insClaimStatusChip=status=>({approved:insChip('ok','Được duyệt'),partial:insChip('warn','Duyệt một phần'),rejected:insChip('danger','Từ chối'),pending:insChip('muted','Đang chờ')})[status]||'';
  function insClaimsSection(item,showEmpty){
    const claims=item.claims||[];
    if(!claims.length&&!showEmpty)return '';
    const rows=claims.map(claim=>`<div class="ins-claim"><div class="ins-claim-head"><b>${formatDay(claim.treatmentDate)}${claim.endDate&&claim.endDate!==claim.treatmentDate?` → ${formatDay(claim.endDate)}`:''}</b>${insClaimStatusChip(claim.status)}<span class="ins-claim-place">${esc(claim.facility||'')}</span><button type="button" class="soc-del" data-ins-action="claim-del" data-id="${claim.id}" title="Xóa hồ sơ" aria-label="Xóa hồ sơ bồi thường"><i data-lucide="x"></i></button></div>${claim.diagnosis?`<p>${esc(claim.diagnosis)}</p>`:''}<div class="ins-claim-amounts"><span>Yêu cầu <b>${money(claim.claimed)}</b></span><span>Được duyệt <b>${money(claim.approved)}</b></span>${claim.claimed>claim.approved?`<span>Không được duyệt <b>${money(claim.claimed-claim.approved)}</b></span>`:''}${claim.claimNo?`<span>Số hồ sơ ${esc(claim.claimNo)}</span>`:''}${claim.approvedDate?`<span>Duyệt ${formatDay(claim.approvedDate)}</span>`:''}</div>${claim.lines.length?`<ul class="ins-claim-lines">${claim.lines.map(line=>`<li>${esc(line.benefitName)}: <b>${money(line.amount)}</b>${line.days?` · ${line.days} ngày`:''}</li>`).join('')}</ul>`:''}${claim.note?`<small>${esc(claim.note)}</small>`:''}</div>`).join('');
    const totals=item.claimTotals;
    return `<section class="invest-detail-section"><h3>Hồ sơ bồi thường <small>${totals.count} hồ sơ · được duyệt ${money(totals.approved)}</small></h3>${rows||'<div class="api-empty">Chưa có hồ sơ bồi thường. Gửi thông báo duyệt bồi thường cho Claude, skill insurance-claim-tracker sẽ ghi vào đây và tính hạn mức còn lại.</div>'}</section>`;
  }
  function insBenefitAmount(benefit){
    if(benefit.amount===null||benefit.amount===undefined)return `<span class="muted">theo điều khoản</span>${benefit.basis?`<small>${esc(benefit.basis)}</small>`:''}`;
    const child=benefit.child&&benefit.child.factor<1?`<small>gốc ${money(benefit.amount)} × ${Math.round(benefit.child.factor*100)}% (dưới 4 tuổi bảo hiểm)${benefit.child.nextDate?` · lên ${Math.round(benefit.child.nextFactor*100)}% từ ${formatDay(benefit.child.nextDate)}`:''}</small>`:'';
    return `<b>${money(benefit.amountNow)}</b>${child}${benefit.basis?`<small>${esc(benefit.basis)}</small>`:''}${insLimitText(benefit)}`;
  }
  // Bảng quyền lợi của một hợp đồng, nhóm theo sản phẩm.
  function insBenefitsSection(item){
    const list=item.benefits,products=[...new Set(list.map(benefit=>benefit.product||'Quyền lợi chung'))];
    const row=benefit=>`<tr><td><b>${esc(benefit.name)}</b>${benefit.headline?' <span class="ins-star" title="Quyền lợi chính">★</span>':''}<small>${insBenefitCategoryText[benefit.category]||'Khác'}</small></td><td>${esc(benefit.insured)}</td><td class="ins-amount">${insBenefitAmount(benefit)}</td><td class="ins-cond">${benefit.conditions?esc(benefit.conditions):'<span class="muted">—</span>'}${benefit.waitingDays?`<small>Thời gian chờ ${benefit.waitingDays} ngày${benefit.waitEnd?` (đến ${formatDay(benefit.waitEnd)})`:''}</small>`:''}${benefit.notes?`<small>${esc(benefit.notes)}</small>`:''}</td><td>${insBenefitChip(benefit)}${benefit.endDate?`<small>đến ${formatDay(benefit.endDate)}</small>`:''}</td><td class="num-col">${benefit.maxCount!==null&&benefit.maxCount!==undefined?`<b>${benefit.usedCount}/${benefit.maxCount}</b> <button type="button" class="invest-row-del ins-use" data-ins-action="benefit-use" data-id="${benefit.id}" title="Ghi nhận đã dùng thêm 1 lần"><i data-lucide="plus-circle"></i></button>`:'<span class="muted">—</span>'}</td><td class="num-col ins-row-actions"><button type="button" class="invest-row-del" data-ins-action="benefit-edit" data-id="${benefit.id}" data-contract="${item.id}" title="Sửa quyền lợi"><i data-lucide="pencil"></i></button><button type="button" class="invest-row-del" data-ins-action="benefit-del" data-id="${benefit.id}" title="Xóa quyền lợi"><i data-lucide="trash-2"></i></button></td></tr>`;
    const body=products.map(product=>`<tr class="ins-benefit-group"><td colspan="7">${esc(product)}</td></tr>${list.filter(benefit=>(benefit.product||'Quyền lợi chung')===product).map(row).join('')}`).join('');
    const table=list.length?`<div class="health-table-wrap"><table class="invest-table ins-benefits"><thead><tr><th>Quyền lợi</th><th>Người được BH</th><th>Mức chi trả</th><th>Điều kiện và giới hạn</th><th>Hiệu lực</th><th class="num-col">Đã dùng</th><th></th></tr></thead><tbody>${body}</tbody></table></div>`:'<div class="api-empty">Chưa có quyền lợi nào. Bấm “Thêm quyền lợi” và nhập theo bảng quyền lợi trong hợp đồng.</div>';
    return `<section class="invest-detail-section ins-benefits-section"><h3>Bảng quyền lợi ${tip('ins.benefits')} <small>${list.length} quyền lợi</small> <button type="button" class="health-link-btn ins-add-benefit" data-ins-action="benefit-add" data-contract="${item.id}"><i data-lucide="plus"></i> Thêm quyền lợi</button></h3>${table}</section>`;
  }
  // ===== Báo cáo › Chi phí bảo hiểm: tiền đã đóng, chi phí công ty đã trừ, số dư; dữ liệu từ /api/insurance (report). =====
  async function loadInsuranceData(){state.insurance=(await api('/insurance')).data}
  async function openInsuranceContract(id){openInsuranceTab();await loadInsurance();showInsuranceDetail(id)}
  function renderInsuranceReport(){
    const box=$('#insuranceReport'),data=state.insurance;if(!box||!data)return;
    const report=data.report,totals=report.totals,rows=report.contracts;
    if(!rows.length){box.innerHTML='<div class="api-empty">Chưa có hợp đồng bảo hiểm. Thêm ở Tài khoản › Bảo hiểm.</div>';return}
    const withStatement=rows.filter(row=>row.value!==null),share=totals.paidWithStatement?Math.round(totals.fees/totals.paidWithStatement*100):null;
    const feePerYear=rows.filter(row=>row.status==='active'&&row.feePerYear).reduce((total,row)=>total+row.feePerYear,0),ratio=value=>value===null||value===undefined?'—':`${Math.round(value*100)}%`;
    const tiles=[
      insMetric('Tổng tiền đã đóng',money(totals.paid),`12 tháng qua ${money(data.summary.last12)} · 12 tháng tới (dự kiến) ${money(data.summary.planned12)}`,'ins.paid'),
      insMetric('Số dư các hợp đồng',withStatement.length?money(totals.value):'—',`${withStatement.length}/${rows.length} hợp đồng có sao kê · không tính vào tài sản`,'ins.value'),
      insMetric('Chi phí công ty đã trừ',withStatement.length?money(totals.fees):'—',share!==null?`${share}% số tiền đã đóng (trước ngày sao kê)`:'Cần sao kê giá trị','ins.fees'),
      insMetric('Chi phí bình quân mỗi năm',feePerYear?money(feePerYear):'—','Cộng các hợp đồng đang hiệu lực đã có sao kê','ins.fees')
    ].join('');
    const cover=row=>row.coverYears===undefined?'<span class="muted">—</span>':row.coverYears===null?insChip('ok','Đến hết hợp đồng'):insChip(row.coverYears<(data.settings.coverDangerYears??1)?'danger':row.coverYears<(data.settings.coverWarnYears??3)?'warn':'ok',`~${insYears(row.coverYears)}`);
    const contractRows=rows.map(row=>`<tr class="invest-row-link" data-ins-report-open="${row.id}" title="Mở hợp đồng"><td><b>${esc(row.name)}</b><small>${esc(row.insured)}${row.coInsured?.length?` + ${esc(row.coInsured.join(', '))}`:''}${row.status!=='active'?` · ${insStatusText[row.status]}`:''}</small></td><td class="num-col">${money(row.paid)}${row.paidAfterStatement>0?`<small>gồm ${money(row.paidAfterStatement)} nộp sau sao kê</small>`:''}</td><td class="num-col">${row.value!==null?`${money(row.value)}<small>sao kê ${formatDay(row.valueDate)}</small>`:'<span class="muted">chưa có sao kê</span>'}</td><td class="num-col">${row.fees!==null?money(row.fees):'—'}</td><td class="num-col">${ratio(row.feeShare)}</td><td class="num-col">${row.feePerYear?money(row.feePerYear):'—'}</td><td class="num-col">${row.sumAssured?money(row.sumAssured):'—'}</td><td>${cover(row)}</td></tr>`).join('');
    const total=`<tr class="ins-total"><td><b>Tổng cộng</b></td><td class="num-col"><b>${money(totals.paid)}</b></td><td class="num-col"><b>${withStatement.length?money(totals.value):'—'}</b></td><td class="num-col"><b>${withStatement.length?money(totals.fees):'—'}</b></td><td class="num-col"><b>${share!==null?`${share}%`:'—'}</b></td><td class="num-col"><b>${feePerYear?money(feePerYear):'—'}</b></td><td></td><td></td></tr>`;
    const people=report.people.map(person=>`<tr><td><b>${esc(person.insured)}</b><small>${person.count} hợp đồng</small></td><td class="num-col">${money(person.paid)}</td><td class="num-col">${person.withStatement?money(person.value):'—'}</td><td class="num-col">${person.withStatement?money(person.fees):'—'}</td><td class="num-col">${person.withStatement&&person.paidAtStatement?`${Math.round(person.fees/person.paidAtStatement*100)}%`:'—'}</td></tr>`).join('');
    const maxYear=Math.max(...report.years.map(entry=>entry.total),1);
    const years=report.years.length?report.years.map(entry=>`<div class="ins-year-row"><span class="ins-year">${entry.year}</span><div class="ins-year-bar"><span style="width:${Math.max(2,Math.round(entry.total/maxYear*100))}%"></span></div><b>${money(entry.total)}</b><small>${Object.entries(entry.byPerson).map(([name,amount])=>`${esc(name.split(' (')[0])} ${money(amount)}`).join(' · ')}</small></div>`).join(''):'<div class="api-empty">Chưa có khoản phí nào được gán vào hợp đồng.</div>';
    const recon=rows.map(row=>`<tr><td><b>${esc(row.name)}</b></td><td class="num-col">${money(row.paid)}</td><td class="num-col">${money(row.expensed)}${row.recordedFees?`<small>gồm ${money(row.recordedFees)} ghi chi phí từ tài khoản bảo hiểm</small>`:''}</td><td class="num-col">${money(row.booked)}</td><td>${row.bookGap===0?insChip('ok','Khớp'):row.bookGap>0?insChip('warn',`Tính hai lần ${money(row.bookGap)}`):insChip('info',`Chưa ghi ${money(-row.bookGap)}`)}</td></tr>`).join('');
    const accountBalance=data.reconciliation.reduce((total,entry)=>total+(entry.balance||0),0),inAccount=rows.reduce((total,row)=>total+row.booked,0);
    box.innerHTML=`<div class="report-metric-grid">${tiles}</div>
      <section class="health-section"><div class="health-section-head"><h2>Theo hợp đồng ${tip('ins.fees')}</h2><p>Chi phí đã trừ = tiền đã đóng − số dư hiện tại. Bấm một dòng để mở hợp đồng.</p></div><div class="health-table-wrap"><table class="invest-table ins-report-table"><thead><tr><th>Hợp đồng</th><th class="num-col">Đã đóng</th><th class="num-col">Số dư hiện tại</th><th class="num-col">Chi phí đã trừ</th><th class="num-col">% tiền đóng</th><th class="num-col">Chi phí/năm</th><th class="num-col">Số tiền bảo hiểm</th><th>Còn bảo vệ</th></tr></thead><tbody>${contractRows}${total}</tbody></table></div></section>
      <section class="health-section"><div class="health-section-head"><h2>Theo người được bảo hiểm</h2></div><div class="health-table-wrap"><table class="invest-table ins-report-table"><thead><tr><th>Người</th><th class="num-col">Đã đóng</th><th class="num-col">Số dư hiện tại</th><th class="num-col">Chi phí đã trừ</th><th class="num-col">% tiền đóng</th></tr></thead><tbody>${people}</tbody></table></div></section>
      <section class="health-section"><div class="health-section-head"><h2>Tiền đóng theo năm</h2><p>Phí và khoản đóng thêm đã gán vào hợp đồng, theo năm đóng</p></div><div class="ins-years">${years}</div></section>
      <section class="health-section"><div class="health-section-head"><h2>Đối chiếu cách ghi sổ trong Firefly ${tip('ins.recon')}</h2><p>Đã đóng = đã ghi chi phí + còn nằm trong tài khoản “bảo hiểm”</p></div><div class="health-table-wrap"><table class="invest-table ins-report-table"><thead><tr><th>Hợp đồng</th><th class="num-col">Đã đóng</th><th class="num-col">Đã ghi chi phí</th><th class="num-col">Còn trong tài khoản “bảo hiểm”</th><th>Trạng thái</th></tr></thead><tbody>${recon}</tbody></table></div>${accountBalance>0?`<p class="health-note">Tài khoản Firefly “bảo hiểm” đang có ${money(accountBalance)} (${money(inAccount)} theo các hợp đồng). Số này nằm trong Tài sản khác nên vẫn được cộng vào tài sản ròng của Firefly, trong khi bạn không coi tiền bảo hiểm là tài sản.</p>`:''}</section>`;
  }
  function insProjectionHtml(item){
    const projection=state.insProjection?.[item.id]||item.projection;
    if(!item.latestValue)return '<div class="api-empty">Cập nhật giá trị tài khoản theo sao kê gần nhất để dự báo thời gian còn bảo vệ.</div>';
    const controls=`<div class="ins-proj-controls"><label>Lãi giả định (%/năm)<input type="number" id="insProjRate" step="any" min="0" max="30" value="${esc(state.insProjectionInput?.[item.id]?.rate??item.assumedRate??3)}"></label><label>Đóng thêm mỗi năm (đ), từ hôm nay<input type="number" id="insProjTopup" step="1" min="0" value="${esc(state.insProjectionInput?.[item.id]?.topup??0)}"></label><button type="button" class="btn-save-outline" data-ins-action="project" data-id="${item.id}"><i data-lucide="calculator"></i> Tính lại</button></div>`;
    if(!projection||projection.error)return `${controls}<p class="health-note">${esc(projection?.error||'Chưa dự báo được.')}</p>`;
    const [low,assumed]=projection.scenarios,result=scenario=>`<div class="report-metric"><span>${esc(scenario.label)}</span><strong>${scenario.lapse?insYears(scenario.lapse.years):'Đến hết hợp đồng'}</strong><small>${scenario.lapse?`hết giá trị khoảng ${formatDay(scenario.lapse.date)} (tuổi ${scenario.lapse.age})`:'Giá trị tài khoản đủ trừ phí đến cuối thời hạn'}</small></div>`;
    const dates=[...new Set([...low.rows,...assumed.rows].map(row=>row.date))].sort(),at=(scenario,date)=>scenario.rows.find(row=>row.date===date);
    const rows=dates.slice(0,30).map(date=>{const a=at(assumed,date),l=at(low,date),any=a||l;return `<tr><td>${formatDay(date)}</td><td class="num-col">${any.age??'—'}</td><td class="num-col">${l?money(l.value):'hết'}</td><td class="num-col">${a?money(a.value):'hết'}</td><td class="num-col">${money(any.annualCost)}</td></tr>`}).join('');
    return `${controls}<div class="report-metric-grid ins-proj-result">${result(low)}${result(assumed)}</div><div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Ngày</th><th class="num-col">Tuổi</th><th class="num-col">Giá trị (${esc(low.label.toLowerCase())})</th><th class="num-col">Giá trị (lãi giả định)</th><th class="num-col">Khấu trừ cả năm</th></tr></thead><tbody>${rows||'<tr><td colspan="5" class="api-empty">Hết giá trị trong chưa đầy một năm.</td></tr>'}</tbody></table></div><p class="health-note">Tính từ sao kê ${formatDay(projection.asOf)} (${money(projection.startValue)}). Chi phí rủi ro theo ${esc(projection.calibration.source)}${projection.calibration.scale!==1?`, hệ số ${numberText(projection.calibration.scale,2)}`:''}. ${projection.scheduledCount?`Đã cộng ${projection.scheduledCount} kỳ phí bắt buộc còn lại (trừ phí ban đầu). `:''}Chỉ là ước tính: chi phí thật còn phụ thuộc thẩm định và công bố của công ty bảo hiểm.</p>`;
  }
  // Thuộc tính để bấm một giao dịch đã gán mở Ghi chép thu chi: chỉ khi giao dịch nằm ở hồ sơ đang xem và có tài khoản của hồ sơ đó.
  function insTxnTarget(payment,data){
    const own=payment.profileId===data.currentProfileId,account=[payment.sourceId,payment.destinationId].find(id=>state.assets.some(asset=>String(asset.id)===String(id)));
    return payment.found&&own&&account?`data-ins-action="open-txn" data-txn="${payment.id}" data-account="${account}"`:'';
  }
  const insDayDiff=(from,to)=>Math.round((Date.parse(`${to}T00:00:00Z`)-Date.parse(`${from}T00:00:00Z`))/86400000);
  // Lịch đóng phí theo kỳ (server dựng trong insurance.js, trường periods): mỗi kỳ một dòng, ngày đóng bấm được để mở giao dịch trong Ghi chép thu chi.
  // Mọi giao dịch đã gán (kể cả bút toán ghi chi phí, bản sao, rút về) nằm trong mục thu gọn bên dưới để gán/bỏ gán.
  function insScheduleSection(item,data){
    const today=data.asOf,periods=item.periods||[],premium=Number(item.premiumAmount)||0;
    state.insPeriodsAll=state.insPeriodsAll||{};state.insLinksOpen=state.insLinksOpen||{};
    const ordered=[...periods].reverse(),expanded=Boolean(state.insPeriodsAll[item.id]),shown=expanded?ordered:ordered.slice(0,12),next=periods.find(period=>!period.payments.length&&period.graceEnd>=today);
    const status=period=>{
      if(period.payments.length)return period.enforced&&premium>0&&period.paid<premium?insChip('warn',`Thiếu ${money(premium-period.paid)}`):insChip('ok','Đã đóng');
      if(!period.enforced)return insChip('',period.date<today?'Không đóng':'Tùy chọn');
      if(period.graceEnd<today)return insChip('danger','Chưa đóng');
      if(period.date<=today)return insChip('warn',`Ân hạn đến ${formatDay(period.graceEnd)}`);
      return insChip('','Chưa đến hạn');
    };
    const paidOn=period=>period.payments.length?period.payments.map(payment=>{
      const diff=insDayDiff(period.date,payment.date),when=diff===0?'đúng hạn':diff<0?`sớm ${-diff} ngày`:`sau hạn ${diff} ngày`,target=insTxnTarget(payment,data);
      const title=esc(`${insLinkKindText[payment.kind]} · ${payment.description||'(không diễn giải)'} · ${money(payment.amount)} · ${when}${payment.profileId!==item.profileId?` · ${insProfileName(payment.profileId)}`:''}`);
      return target?`<button type="button" class="ins-pay-link" ${target} title="${title} · bấm để xem trong Ghi chép thu chi">${formatDay(payment.date)}</button>`:`<span title="${title}">${formatDay(payment.date)}</span>`;
    }).join(', '):'—';
    const row=period=>`<tr class="${period===next?'ins-period-next':''}${!period.payments.length&&!period.enforced?' ins-period-muted':''}"><td data-label="Kỳ"><b>${item.premiumPeriod==='year'?`Năm ${period.policyYear}`:formatDay(period.date)}</b></td><td data-label="Hạn đóng">${formatDay(period.date)}</td><td data-label="Ngày đóng"${period.payments.length?'':' class="ins-empty"'}>${paidOn(period)}</td><td class="num-col${period.paid||(period===next&&period.enforced&&premium)?'':' ins-empty'}" data-label="Số tiền">${period.paid?money(period.paid):period===next&&period.enforced&&premium?`<span class="muted">${money(premium)}</span>`:'—'}</td><td>${status(period)}</td></tr>`;
    const mandatory=periods.filter(period=>period.enforced&&period.date<=today),paidCount=mandatory.filter(period=>period.payments.length).length,missed=mandatory.some(period=>!period.payments.length&&period.graceEnd<today);
    const summary=`<div class="ins-tl-summary">${mandatory.length?insChip(paidCount===mandatory.length?'ok':missed?'danger':'warn',`Đã đóng ${paidCount}/${mandatory.length} kỳ bắt buộc đến hạn`):''}<span>Tổng đã đóng ${money(item.paid)}</span>${next?`<span>Kỳ tiếp theo ${formatDay(next.date)}${next.enforced?`, còn ${Math.max(0,insDayDiff(today,next.date))} ngày`:' (linh hoạt)'}</span>`:''}</div>`;
    const table=periods.length?`<div class="health-table-wrap"><table class="invest-table ins-periods"><thead><tr><th>Kỳ</th><th>Hạn đóng</th><th>Ngày đóng</th><th class="num-col">Số tiền</th><th>Trạng thái</th></tr></thead><tbody>${shown.map(row).join('')}</tbody></table></div>${periods.length>12?`<button type="button" class="health-link-btn" data-ins-action="periods-more">${expanded?'Chỉ xem 12 kỳ gần nhất':`Xem thêm ${periods.length-12} kỳ cũ hơn`}</button>`:''}`:'<div class="api-empty">Hợp đồng không có kỳ phí cố định.</div>';
    const links=item.payments,open=state.insLinksOpen[item.id]??!periods.length;
    const linkRow=payment=>{const target=insTxnTarget(payment,data);return `<tr ${target?`class="invest-row-link" ${target} title="Xem trong Ghi chép thu chi"`:''}><td>${payment.date?formatDay(payment.date):'—'}</td><td>${esc(insLinkKindText[payment.kind])}${payment.profileId!==item.profileId?` · ${esc(insProfileName(payment.profileId))}`:''}</td><td>${payment.found?esc(payment.description||'(không diễn giải)'):'<span class="neg">Không còn trong Firefly</span>'}</td><td class="num-col">${payment.found?money(payment.amount):'—'}</td><td class="num-col"><button type="button" class="invest-row-del" data-ins-action="unlink" data-link="${payment.linkId}" title="Bỏ gán giao dịch này"><i data-lucide="unlink"></i></button></td></tr>`};
    const linked=links.length?`<details class="ins-links-detail" data-id="${item.id}" ${open?'open':''}><summary>Giao dịch đã gán (${links.length}) <small>gồm cả bút toán ghi chi phí và bản sao, bấm một dòng để xem trong Ghi chép thu chi</small></summary><div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Ngày</th><th>Loại</th><th>Diễn giải</th><th class="num-col">Số tiền</th><th></th></tr></thead><tbody>${links.map(linkRow).join('')}</tbody></table></div></details>`:'<div class="api-empty">Chưa gán giao dịch nào. Bấm “Gán giao dịch” để chọn các khoản phí đã ghi trong Firefly.</div>';
    return `<section class="invest-detail-section"><h3>Lịch đóng phí <small>kỳ ghép với lần đóng trong khoảng ${data.settings.earlyPayDays} ngày trước đến hết ân hạn · bấm ngày đóng để xem giao dịch</small></h3>${summary}${table}${linked}</section>`;
  }
  // Đối chiếu từng sao kê thường niên với điều khoản hợp đồng (server tính trong insurance.js, hàm audit).
  function insAuditSection(item){
    const rows=item.audit||[];
    const body=rows.length?rows.map(row=>`<div class="ins-audit"><h4>Kỳ ${formatDay(row.periodStart)} – ${formatDay(row.asOf)}</h4>${row.checks.map(check=>`<div class="ins-audit-row">${insChip(check.level,insLevelText[check.level])}<span>${esc(check.text)}</span></div>`).join('')}</div>`).join(''):'<div class="api-empty">Chưa có sao kê thường niên. Bấm “Cập nhật giá trị”, mở mục “Sao kê thường niên” và nhập số trên bảng thông tin của công ty bảo hiểm để đối chiếu với hợp đồng.</div>';
    return `<section class="invest-detail-section"><h3>Đối chiếu sao kê với hợp đồng <small>công ty bảo hiểm có thực hiện đúng điều khoản không</small></h3>${body}</section>`;
  }
  function insDetailHtml(item,data){
    const life=item.kind==='life',storage=insStorageOnly(item),today=data.asOf,gap=item.valueGap;
    const coverText=item.cover?(item.cover.years===null?'Đến hết hợp đồng':insYears(item.cover.years)):'—',coverNote=item.cover?(item.cover.years===null?'Giá trị tài khoản đủ trừ phí (ước tính)':`đến khoảng ${formatDay(item.cover.lapseDate)} · lãi giả định ${item.assumedRate??3}%${item.projectionAssumesPremiums?' · đã tính các kỳ phí bắt buộc còn lại':''}`):life?'Cần sao kê giá trị tài khoản':'Chỉ tính cho hợp đồng có tài khoản giá trị';
    const dueText=item.due?formatDay(item.due.date):'—',dueNote=item.due?(item.due.state==='grace'?`Quá hạn, còn ${item.due.lapseIn} ngày ân hạn`:`Còn ${item.due.daysLeft} ngày`):item.phase==='flexible'?'Đóng linh hoạt, không có kỳ bắt buộc':item.status!=='active'?insStatusText[item.status]:'Không có kỳ phí cố định';
    const metrics=[
      insMetric('Đã đóng',money(item.paid),`${item.payments.filter(payment=>payment.found&&['premium','topup'].includes(payment.kind)).length} lần đóng${item.paidAfterStatement>0?` · ${money(item.paidAfterStatement)} nộp sau ngày sao kê`:''}`,'ins.paid'),
      insMetric('Số dư hiện tại',item.latestValue?money(item.latestValue.value):'—',item.latestValue?`Sao kê ${formatDay(item.latestValue.asOf)} · không tính vào tài sản`:'Chưa có sao kê','ins.value'),
      insMetric('Chi phí đã bị trừ',item.fees!==null?money(item.fees):'—',item.fees!==null?`${item.feeShare!==null?`${Math.round(item.feeShare*100)}% tiền đóng`:''}${item.feePerYear?` · khoảng ${money(item.feePerYear)}/năm`:''}`:'Cần sao kê giá trị','ins.fees'),
      insMetric('Còn bảo vệ',coverText,coverNote,'ins.cover')
    ].join('');
    const storageMetrics=[
      insMetric('Hiệu lực',`${formatDay(item.startDate)} → ${formatDay(item.endDate)}`,item.endDate&&item.status==='active'?(insDaysTo(today,item.endDate)<0?'Đã hết hạn':`Còn ${insDaysTo(today,item.endDate)} ngày`):insStatusText[item.status]),
      insMetric('Bên mua',esc(item.policyholder||'—'),esc(item.insurer||'')),
      insMetric('Quyền lợi đã lưu',`${item.benefits.length} mục`,esc(item.insured)),
      insMetric('Đã được bồi thường',money(item.claimTotals.approved),`${item.claimTotals.count} hồ sơ · chỉ lưu trữ, không vào báo cáo`)
    ].join('');
    const actions=`<div class="invest-actions">${storage?'':`<button type="button" class="btn-save" data-ins-action="link" data-id="${item.id}"><i data-lucide="link"></i> Gán giao dịch</button>`}${life?`<button type="button" class="btn-save-outline" data-ins-action="value" data-id="${item.id}"><i data-lucide="file-text"></i> Cập nhật giá trị</button>`:''}<button type="button" class="health-link-btn" data-ins-action="edit" data-id="${item.id}"><i data-lucide="pencil"></i> Sửa hợp đồng</button><button type="button" class="health-link-btn ins-danger" data-ins-action="delete" data-id="${item.id}"><i data-lucide="trash-2"></i> Xóa hợp đồng</button></div>`;
    const alerts=item.attention.length?`<div class="ins-alerts">${item.attention.map(entry=>`<div>${insChip(entry.level,insLevelText[entry.level])}<span>${esc(entry.text)}</span></div>`).join('')}</div>`:'';
    const ledgerAccount=item.accountId?(item.profileId===data.currentProfileId?state.assets.find(asset=>String(asset.id)===item.accountId)?.name:null)||`#${item.accountId}`:'—';
    const info=[['Bên mua',item.policyholder||'—'],['Người được bảo hiểm',`${item.insured}${item.insuredBirth?` · sinh ${formatDay(item.insuredBirth)}`:''}`],['Người thụ hưởng',item.beneficiary||'—'],['Hiệu lực',formatDay(item.startDate)],['Hết hạn',formatDay(item.endDate)],['Năm hợp đồng hiện tại',item.policyYear?`Năm ${item.policyYear}`:'—'],['Giai đoạn',`${insPhaseText[item.phase]}${item.mandatoryUntil?` (bắt buộc đến ${formatDay(item.mandatoryUntil)})`:''}`],['Phí',insPremiumText(item)],['Ân hạn',item.graceDays?`${item.graceDays} ngày`:'—'],['Số tiền bảo hiểm',item.sumAssured?money(item.sumAssured):'—'],['Hồ sơ ghi sổ',insProfileName(item.profileId)],['Tài khoản Firefly',ledgerAccount],[item.phase==='renewal'?'Tái tục tiếp theo':'Kỳ phí tiếp theo',`${dueText} · ${dueNote}`]];
    const statements=item.statements.length?`<div class="health-table-wrap"><table class="invest-table"><thead><tr><th>Ngày sao kê</th><th class="num-col">Giá trị tài khoản</th><th class="num-col">Khấu trừ trong năm</th><th class="num-col">Lãi ghi có</th><th>Ghi chú</th><th></th></tr></thead><tbody>${item.statements.map(row=>`<tr><td>${formatDay(row.asOf)}</td><td class="num-col">${money(row.value)}</td><td class="num-col">${row.chargesYear===null?'—':money(row.chargesYear)}</td><td class="num-col">${row.creditedYear===null?'—':money(row.creditedYear)}</td><td>${esc(row.note)}</td><td class="num-col"><button type="button" class="invest-row-del" data-ins-action="del-value" data-value="${row.id}" title="Xóa sao kê này"><i data-lucide="trash-2"></i></button></td></tr>`).join('')}</tbody></table></div>`:'<div class="api-empty">Chưa có sao kê. Lấy giá trị tài khoản hợp đồng trên website hoặc app của công ty bảo hiểm rồi bấm “Cập nhật giá trị”.</div>';
    const text=(value,label)=>value?`<section class="invest-detail-section"><h3>${label}</h3><p class="ins-text">${esc(value)}</p></section>`:'';
    return `<div class="invest-detail-head"><button type="button" class="health-link-btn" data-ins-action="back"><i data-lucide="arrow-left"></i> Tất cả hợp đồng bảo hiểm</button></div><div class="invest-detail-title"><span class="invest-icon ins-${item.kind}"><i data-lucide="${insIconName[item.kind]}"></i></span><div><h2>${esc(item.name)}</h2><small>${esc([insKindText[item.kind],item.insurer,item.policyNo].filter(Boolean).join(' · '))}</small></div><div class="ins-chips">${insChips(item)}</div></div>${alerts}<div class="report-metric-grid">${storage?storageMetrics:metrics}</div>${actions}${insLimitsSection(item)}${insClaimsSection(item,storage)}<section class="invest-detail-section"><h3>Thông tin hợp đồng</h3><dl class="ins-info">${info.filter(([label])=>!storage||!insStorageHidden.has(label)).map(([label,value])=>`<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl></section>${storage?'':insScheduleSection(item,data)}${insBenefitsSection(item)}${life?`<section class="invest-detail-section"><h3>Giá trị tài khoản theo sao kê</h3>${statements}</section>${insAuditSection(item)}<section class="invest-detail-section" id="insProjection"><h3>Dự báo thời gian còn bảo vệ ${tip('ins.cover')}</h3>${insProjectionHtml(item)}</section>`:''}${text(item.benefitsText,'Quyền lợi chính')}${text(item.notes,'Ghi chú')}`;
  }
  function renderInsuranceDetail(){
    const data=state.insurance,box=$('#insuranceDetail');
    if(socDetailKey()!==null&&data){
      const person=state.social?.available!==false?state.social?.people.find(entry=>entry.profileId===socDetailKey()):null;
      if(person){$('#insuranceContent').hidden=true;box.hidden=false;box.innerHTML=socHtml(person);lucide.createIcons();return}
      showInsuranceList();return;
    }
    const item=state.insuranceDetailId&&data?insContract(state.insuranceDetailId):null;
    if(!item){if(state.insuranceDetailId&&data){showInsuranceList();return}box.hidden=true;$('#insuranceContent').hidden=false;return}
    $('#insuranceContent').hidden=true;box.hidden=false;box.innerHTML=insDetailHtml(item,data);lucide.createIcons();
  }
  function showInsuranceDetail(id){state.insuranceDetailId=String(id);history.replaceState(null,'',`#insurance-${id}`);renderInsuranceDetail();$('.pages')?.scrollTo?.({top:0})}
  function showInsuranceList(){state.insuranceDetailId=null;$('#insuranceDetail').hidden=true;$('#insuranceContent').hidden=false;history.replaceState(null,'','#insurance');renderInsuranceDetail()}
  function openInsuranceTab(){$('#nav-wallet').click();$('.w-tab[data-wtarget="insurance"]').click()}
  async function loadInsurance(){
    try{const [result,assets,social]=await Promise.all([api('/insurance'),api('/accounts?type=asset'),api('/social-insurance').catch(()=>null)]);state.insurance=result.data;state.assets=assets.data;state.social=social?.data||null;state.insProjection={};state.loadedAt.insurance=Date.now();renderInsurance()}
    catch(error){$('#insuranceSummary').innerHTML=`<div class="api-empty api-error">${esc(error.message)}</div>`;toast(`Không tải được dữ liệu bảo hiểm: ${error.message}`,true)}
  }
  // Dự báo thử với lãi suất và số tiền đóng thêm mỗi năm do người dùng nhập.
  async function runInsuranceProjection(id){
    const rate=$('#insProjRate').value,topup=$('#insProjTopup').value;
    try{
      const result=await api(`/insurance/contracts/${id}/projection?rate=${encodeURIComponent(rate)}&topup=${encodeURIComponent(topup)}`);
      state.insProjection[id]=result.data;(state.insProjectionInput||(state.insProjectionInput={}))[id]={rate,topup};
      $('#insProjection').innerHTML=`<h3>Dự báo thời gian còn bảo vệ ${tip('ins.cover')}</h3>${insProjectionHtml(insContract(id))}`;lucide.createIcons();
    }catch(error){toast(error.message,true)}
  }
  // Hộp thoại thêm/sửa hợp đồng
  function syncInsuranceForm(){$('#insAdvanced').hidden=$('#insKind').value!=='life'}
  function openInsuranceModal(id=null){
    const data=state.insurance;if(!data)return;
    const item=id?insContract(id):null,set=(selector,value)=>{$(selector).value=value??''};
    state.insuranceModal={id:item?.id||null};$('#insuranceModalTitle').textContent=item?'Sửa hợp đồng bảo hiểm':'Thêm hợp đồng bảo hiểm';
    set('#insKind',item?.kind||'life');set('#insStatus',item?.status||'active');set('#insName',item?.name);set('#insInsurer',item?.insurer);set('#insPolicyNo',item?.policyNo);
    set('#insPolicyholder',item?.policyholder);set('#insInsured',item?.insured);set('#insBirth',item?.insuredBirth);set('#insBeneficiary',item?.beneficiary);set('#insStart',item?.startDate);set('#insEnd',item?.endDate);
    set('#insPremium',item?.premiumAmount||'');set('#insPeriod',item?.premiumPeriod||'year');set('#insAnchor',item&&item.anchorDate!==item.startDate?item.anchorDate:'');set('#insGrace',item?.graceDays||'');set('#insMandatory',item?.mandatoryYears??'');set('#insSum',item?.sumAssured||'');
    $('#insProfile').innerHTML=data.profiles.map(profile=>`<option value="${esc(profile.id)}">${esc(profile.name)}</option>`).join('');set('#insProfile',item?.profileId||data.currentProfileId);
    const assets=state.assets.filter(asset=>asset.active),known=assets.some(asset=>String(asset.id)===String(item?.accountId));
    $('#insAccount').innerHTML=`<option value="">Không dùng tài khoản riêng</option>${assets.map(asset=>`<option value="${esc(asset.id)}">${esc(asset.name)}</option>`).join('')}${item?.accountId&&!known?`<option value="${esc(item.accountId)}">Tài khoản #${esc(item.accountId)}</option>`:''}`;set('#insAccount',item?.accountId||'');
    set('#insOpening',item?.openingCost||'');
    set('#insRate',item?.assumedRate??'');set('#insAdmin',item?.adminFeeMonth||'');set('#insGuarantee',(item?.guarantee||[]).join(', '));set('#insInitialFees',(item?.initialFees||[]).join(', '));set('#insCosts',(item?.costSchedule||[]).map(([age,cost])=>`${age} ${cost}`).join('\n'));
    set('#insBenefits',item?.benefitsText);set('#insNotes',item?.notes);syncInsuranceForm();$('#insAdvanced').open=Boolean(item?.costSchedule?.length);
    $('#insuranceModal').classList.add('open');$('#insName').focus();
  }
  const closeInsuranceModal=()=>{state.insuranceModal=null;$('#insuranceModal').classList.remove('open')};
  async function saveInsurance(){
    const modal=state.insuranceModal;if(!modal)return;
    const val=selector=>$(selector).value.trim();
    const payload={kind:$('#insKind').value,status:$('#insStatus').value,name:val('#insName'),insurer:val('#insInsurer'),policyNo:val('#insPolicyNo'),policyholder:val('#insPolicyholder'),insured:val('#insInsured'),insuredBirth:val('#insBirth'),beneficiary:val('#insBeneficiary'),startDate:val('#insStart'),endDate:val('#insEnd'),premiumAmount:val('#insPremium'),premiumPeriod:$('#insPeriod').value,anchorDate:val('#insAnchor'),graceDays:val('#insGrace'),mandatoryYears:val('#insMandatory'),sumAssured:val('#insSum'),profileId:$('#insProfile').value,accountId:$('#insAccount').value,openingCost:val('#insOpening'),asset:0,assumedRate:val('#insRate'),adminFeeMonth:val('#insAdmin'),guarantee:val('#insGuarantee'),initialFees:val('#insInitialFees'),costSchedule:$('#insCosts').value,benefits:$('#insBenefits').value.trim(),notes:$('#insNotes').value.trim()};
    const button=$('#confirmInsurance');button.disabled=true;
    try{await api(modal.id?`/insurance/contracts/${modal.id}`:'/insurance/contracts',{method:modal.id?'PUT':'POST',body:JSON.stringify(payload)});closeInsuranceModal();toast('Đã lưu hợp đồng bảo hiểm.');await loadInsurance()}
    catch(error){toast(error.message,true)}finally{button.disabled=false}
  }
  // Hộp thoại cập nhật giá trị tài khoản theo sao kê
  function openInsuranceValueModal(id){
    const item=insContract(id);if(!item)return;state.insuranceValueFor=item.id;
    $('#insuranceValueSummary').innerHTML=`<div><b>${esc(item.name)}</b></div><dl><div><dt>Sao kê gần nhất</dt><dd>${item.latestValue?`${money(item.latestValue.value)} · ${formatDay(item.latestValue.asOf)}`:'Chưa có'}</dd></div><div><dt>Giá vốn ghi sổ</dt><dd>${money(item.booked)}</dd></div></dl>`;
    $('#insValueDate').value=isoDate();['#insValueAmount','#insValueCharges','#insValueCredited','#insValueNote','#insValueStart','#insValueOpening','#insValuePremium','#insValueInitialFee','#insValueAllocated','#insValueUnpaid','#insValueRisk','#insValueAdmin'].forEach(selector=>{$(selector).value=''});$('.ins-statement-detail').open=false;
    $('#insuranceValueModal').classList.add('open');$('#insValueAmount').focus();
  }
  const closeInsuranceValueModal=()=>{state.insuranceValueFor=null;$('#insuranceValueModal').classList.remove('open')};
  async function saveInsuranceValue(){
    const id=state.insuranceValueFor;if(!id)return;const button=$('#confirmInsuranceValue');button.disabled=true;
    try{await api(`/insurance/contracts/${id}/values`,{method:'POST',body:JSON.stringify({asOf:$('#insValueDate').value,value:$('#insValueAmount').value,chargesYear:$('#insValueCharges').value,creditedYear:$('#insValueCredited').value,note:$('#insValueNote').value.trim(),periodStart:$('#insValueStart').value,opening:$('#insValueOpening').value,premium:$('#insValuePremium').value,initialFee:$('#insValueInitialFee').value,allocated:$('#insValueAllocated').value,unpaid:$('#insValueUnpaid').value,riskCost:$('#insValueRisk').value,adminCost:$('#insValueAdmin').value})});closeInsuranceValueModal();toast('Đã lưu giá trị tài khoản.');await loadInsurance()}
    catch(error){toast(error.message,true)}finally{button.disabled=false}
  }
  // Hộp thoại gán giao dịch Firefly (của hồ sơ đang xem) vào hợp đồng
  const insLinkRows=()=>{
    const link=state.insuranceLink,query=plainText($('#insuranceLinkSearch').value);
    const rows=link.items.filter(item=>!query||plainText(`${item.description} ${item.category} ${item.date} ${item.amount} ${item.sourceName} ${item.destinationName}`).includes(query));
    $('#insuranceLinkList').innerHTML=rows.length?rows.map(item=>`<label class="ins-link-row"><input type="checkbox" data-ins-pick="${item.id}" ${link.selected.has(item.id)?'checked':''}><span class="ins-link-main"><b>${esc(item.description||'(không diễn giải)')}</b><small>${formatDay(item.date)} · ${esc(item.sourceName)} → ${esc(item.destinationName)}${item.category?` · ${esc(item.category)}`:''}</small></span><span class="ins-link-amount">${money(item.amount)}</span><select data-ins-kind="${item.id}">${Object.entries(insLinkKindText).map(([key,label])=>`<option value="${key}" ${(link.kinds.get(item.id)||item.suggest)===key?'selected':''}>${label}</option>`).join('')}</select></label>`).join(''):'<div class="api-empty">Không có giao dịch phù hợp chưa gán.</div>';
  };
  async function openInsuranceLinkModal(id){
    const item=insContract(id);if(!item)return;
    try{
      const result=await api('/insurance/candidates');
      state.insuranceLink={contractId:item.id,items:result.data,selected:new Set(),kinds:new Map()};
      $('#insuranceLinkTitle').textContent=`Gán giao dịch vào “${item.name}”`;$('#insuranceLinkSearch').value='';insLinkRows();
      $('#insuranceLinkHint').textContent=`Hồ sơ đang xem: ${insProfileName(state.insurance.currentProfileId)}. Có ${result.data.length} giao dịch có vẻ là phí bảo hiểm và chưa gán hợp đồng nào. Gán không sửa giao dịch trong Firefly. Đổi hồ sơ ở góc trên để gán giao dịch của hồ sơ khác.`;
      $('#insuranceLinkModal').classList.add('open');
    }catch(error){toast(error.message,true)}
  }
  const closeInsuranceLinkModal=()=>{state.insuranceLink=null;$('#insuranceLinkModal').classList.remove('open')};
  async function saveInsuranceLinks(){
    const link=state.insuranceLink;if(!link)return;
    const items=[...link.selected].map(id=>({txnId:id,kind:link.kinds.get(id)||link.items.find(item=>item.id===id).suggest}));
    if(!items.length){toast('Chọn ít nhất một giao dịch.',true);return}
    const button=$('#confirmInsuranceLink');button.disabled=true;
    try{await api(`/insurance/contracts/${link.contractId}/links`,{method:'POST',body:JSON.stringify({items})});closeInsuranceLinkModal();toast(`Đã gán ${items.length} giao dịch.`);await loadInsurance()}
    catch(error){toast(error.message,true)}finally{button.disabled=false}
  }
  // Hộp thoại thêm/sửa một quyền lợi trong bảng quyền lợi
  function openInsuranceBenefitModal(contractId,benefitId=null){
    const contract=insContract(contractId);if(!contract)return;
    const benefit=benefitId?contract.benefits.find(entry=>String(entry.id)===String(benefitId)):null,set=(selector,value)=>{$(selector).value=value??''};
    state.insuranceBenefitModal={contractId:contract.id,id:benefit?.id||null};$('#insuranceBenefitTitle').textContent=benefit?'Sửa quyền lợi':'Thêm quyền lợi';
    $('#benCategory').innerHTML=Object.entries(insBenefitCategoryText).map(([key,label])=>`<option value="${key}">${label}</option>`).join('');
    $('#benInsuredList').innerHTML=[...new Set([contract.insured,...(contract.coInsured||[]),...state.insurance.people])].map(name=>`<option value="${esc(name)}"></option>`).join('');
    set('#benName',benefit?.name);set('#benCategory',benefit?.category||'death');set('#benProduct',benefit?.product);set('#benInsured',benefit?.insured||contract.insured);
    set('#benAmount',benefit?.amount??'');set('#benBasis',benefit?.basis);set('#benConditions',benefit?.conditions);set('#benWaiting',benefit?.waitingDays??'');set('#benEnd',benefit?.endDate);
    set('#benMax',benefit?.maxCount??'');set('#benUsed',benefit?.usedCount||'');set('#benBirth',benefit?.insuredBirth);$('#benChild').checked=Boolean(benefit?.childAdjust);$('#benHeadline').checked=Boolean(benefit?.headline);set('#benNotes',benefit?.notes);
    $('#insuranceBenefitModal').classList.add('open');$('#benName').focus();
  }
  const closeInsuranceBenefitModal=()=>{state.insuranceBenefitModal=null;$('#insuranceBenefitModal').classList.remove('open')};
  async function saveInsuranceBenefit(){
    const modal=state.insuranceBenefitModal;if(!modal)return;const val=selector=>$(selector).value.trim();
    const payload={name:val('#benName'),category:$('#benCategory').value,product:val('#benProduct'),insured:val('#benInsured'),amount:val('#benAmount'),basis:val('#benBasis'),conditions:$('#benConditions').value.trim(),waitingDays:val('#benWaiting'),endDate:val('#benEnd'),maxCount:val('#benMax'),usedCount:val('#benUsed'),insuredBirth:val('#benBirth'),childAdjust:$('#benChild').checked,headline:$('#benHeadline').checked,notes:$('#benNotes').value.trim()};
    const button=$('#confirmInsuranceBenefit');button.disabled=true;
    try{await api(modal.id?`/insurance/benefits/${modal.id}`:`/insurance/contracts/${modal.contractId}/benefits`,{method:modal.id?'PUT':'POST',body:JSON.stringify(payload)});closeInsuranceBenefitModal();toast('Đã lưu quyền lợi.');await loadInsurance()}
    catch(error){toast(error.message,true)}finally{button.disabled=false}
  }
  async function insuranceAction(event){
    const target=event.target.closest('[data-ins-action]');if(!target)return;
    const action=target.dataset.insAction,id=target.dataset.id||state.insuranceDetailId;
    if(action==='open'){showInsuranceDetail(id);return}
    if(action==='back'){showInsuranceList();return}
    if(action==='link')return openInsuranceLinkModal(id);
    if(action==='value')return openInsuranceValueModal(id);
    if(action==='edit')return openInsuranceModal(id);
    if(action==='project')return runInsuranceProjection(id);
    if(action==='open-txn'){openTransactionInHistory(target.dataset.txn,target.dataset.account);return}
    if(action==='periods-more'){state.insPeriodsAll=state.insPeriodsAll||{};state.insPeriodsAll[id]=!state.insPeriodsAll[id];renderInsuranceDetail();return}
    if(action==='benefit-add')return openInsuranceBenefitModal(target.dataset.contract);
    if(action==='benefit-edit')return openInsuranceBenefitModal(target.dataset.contract,target.dataset.id);
    try{
      if(action==='benefit-use'){const benefit=insContract(state.insuranceDetailId)?.benefits.find(entry=>String(entry.id)===String(target.dataset.id));if(!benefit)return;if(benefit.usedCount>=benefit.maxCount){toast('Quyền lợi này đã dùng hết số lần tối đa.',true);return}if(!confirm(`Ghi nhận đã dùng thêm 1 lần quyền lợi “${benefit.name}”? (${benefit.usedCount} → ${benefit.usedCount+1}/${benefit.maxCount})`))return;await api(`/insurance/benefits/${benefit.id}`,{method:'PUT',body:JSON.stringify({usedCount:benefit.usedCount+1})});toast('Đã ghi nhận.')}
      else if(action==='claim-del'){if(!confirm('Xóa hồ sơ bồi thường này? Hạn mức còn lại sẽ được tính lại.'))return;await api(`/insurance/claims/${target.dataset.id}`,{method:'DELETE'});toast('Đã xóa hồ sơ bồi thường.')}
      else if(action==='benefit-del'){if(!confirm('Xóa quyền lợi này khỏi bảng?'))return;await api(`/insurance/benefits/${target.dataset.id}`,{method:'DELETE'});toast('Đã xóa quyền lợi.')}
      else
      if(action==='delete'){const item=insContract(id);if(!confirm(`Xóa hợp đồng “${item?.name||''}”? Các sao kê và giao dịch đã gán cũng bị xóa khỏi app (giao dịch trong Firefly không bị ảnh hưởng).`))return;await api(`/insurance/contracts/${id}`,{method:'DELETE'});toast('Đã xóa hợp đồng.');state.insuranceDetailId=null;history.replaceState(null,'','#insurance')}
      else if(action==='unlink'){await api(`/insurance/links/${target.dataset.link}`,{method:'DELETE'});toast('Đã bỏ gán giao dịch.')}
      else if(action==='del-value'){if(!confirm('Xóa sao kê giá trị này?'))return;await api(`/insurance/values/${target.dataset.value}`,{method:'DELETE'});toast('Đã xóa sao kê.')}
      else return;
      await loadInsurance();
    }catch(error){toast(error.message,true)}
  }
  $('#wc-insurance').addEventListener('click',insuranceAction);
  $('#wc-insurance').addEventListener('toggle',event=>{
    const box=event.target;
    if(box.matches?.('.ins-links-detail')){state.insLinksOpen=state.insLinksOpen||{};state.insLinksOpen[box.dataset.id]=box.open}
    if(box.matches?.('.ins-group')){const closed=insGroupsClosed();if(box.open)closed.delete(box.dataset.insGroup);else closed.add(box.dataset.insGroup);try{localStorage.setItem(INS_CLOSED_KEY,JSON.stringify([...closed]))}catch{}}
  },true);
  $('#insuranceReport').addEventListener('click',event=>{const row=event.target.closest('[data-ins-report-open]');if(row)openInsuranceContract(row.dataset.insReportOpen)});
  $('#wc-insurance').addEventListener('keydown',event=>{const social=event.target.closest('[data-soc-action="open"]');if(social&&social===event.target&&(event.key==='Enter'||event.key===' ')){event.preventDefault();showInsuranceDetail(`social-${social.dataset.socId}`);return}const card=event.target.closest('[data-ins-action="open"]');if(card&&card===event.target&&(event.key==='Enter'||event.key===' ')){event.preventDefault();showInsuranceDetail(card.dataset.id)}});
  $('#refreshInsurance').addEventListener('click',async()=>{const button=$('#refreshInsurance');button.disabled=true;try{await api('/refresh',{method:'POST'});invalidateLoaded();await loadInsurance()}catch(error){toast(error.message,true)}finally{button.disabled=false}});
  $('#openAddInsurance').addEventListener('click',async()=>{if(!state.insurance)await loadInsurance();openInsuranceModal()});
  $('#insKind').addEventListener('change',syncInsuranceForm);
  $('#closeInsurance').addEventListener('click',closeInsuranceModal);$('#cancelInsurance').addEventListener('click',closeInsuranceModal);$('#confirmInsurance').addEventListener('click',saveInsurance);
  $('#closeInsuranceBenefit').addEventListener('click',closeInsuranceBenefitModal);$('#cancelInsuranceBenefit').addEventListener('click',closeInsuranceBenefitModal);$('#confirmInsuranceBenefit').addEventListener('click',saveInsuranceBenefit);
  $('#closeInsuranceValue').addEventListener('click',closeInsuranceValueModal);$('#cancelInsuranceValue').addEventListener('click',closeInsuranceValueModal);$('#confirmInsuranceValue').addEventListener('click',saveInsuranceValue);
  $('#closeInsuranceLink').addEventListener('click',closeInsuranceLinkModal);$('#cancelInsuranceLink').addEventListener('click',closeInsuranceLinkModal);$('#confirmInsuranceLink').addEventListener('click',saveInsuranceLinks);
  $('#insuranceLinkSearch').addEventListener('input',()=>state.insuranceLink&&insLinkRows());
  $('#insuranceLinkList').addEventListener('change',event=>{
    const link=state.insuranceLink;if(!link)return;
    const pick=event.target.closest('[data-ins-pick]'),kind=event.target.closest('[data-ins-kind]');
    if(pick){if(pick.checked)link.selected.add(pick.dataset.insPick);else link.selected.delete(pick.dataset.insPick)}
    if(kind){link.kinds.set(kind.dataset.insKind,kind.value)}
  });
  async function load(force=false) {
    const activePage=$('.page.active')?.id;
    const pageKey=String(activePage||'page-dashboard').replace(/^page-/,'');if(!force&&Date.now()-(state.loadedAt[pageKey]||0)<30_000)return;
    if(activePage==='page-reports'){try{const assets=await api('/accounts?type=asset');state.assets=assets.data;state.loadedAt.reports=Date.now();renderTransactionAccountOptions();lucide.createIcons()}catch(error){toast(`Không kết nối được Firefly: ${error.message}`,true)}return}
    if(activePage==='page-settings'){await loadSettings();state.loadedAt.settings=Date.now();return}
    if(activePage==='page-bills'){await loadBills();lucide.createIcons();return}
    if(activePage==='page-transactions'){try{const range=txnRange(),accountId=$('#txnAccountFilter').value,[a,d,h]=await Promise.all([api('/accounts?type=asset'),api('/accounts?type=liabilities'),api(`/transactions?start=${range.start}&end=${range.end}${accountId?`&accountId=${accountId}`:''}`),ensureCategoryTaxonomy()]);state.assets=a.data;state.debts=d.data;state.txns=h.data;state.txnPage=1;state.loadedAt.transactions=Date.now();renderTransactionAccountOptions();renderTransactions();lucide.createIcons()}catch(error){toast(`Không kết nối được Firefly: ${error.message}`,true)}return}
    if(activePage==='page-wallet'){try{const [a,d,s]=await Promise.all([api('/accounts?type=asset'),api('/accounts?type=liabilities'),api('/accounts?type=savings')]);state.assets=a.data;state.debts=d.data;state.savings=s.data;state.loadedAt.wallet=Date.now();renderTransactionAccountOptions();renderAccounts();renderSavings();lucide.createIcons()}catch(error){toast(`Không kết nối được Firefly: ${error.message}`,true)}return}
    loadBudgetAlerts();
    try { const month=$('#txnMonth').value,range=historyRange(),[result]=await Promise.all([api(`/dashboard?month=${month}&historyStart=${range.start}&historyEnd=${range.end}`),ensureCategoryTaxonomy()]),dashboard=result.data;state.assets=dashboard.assets;state.debts=dashboard.liabilities;state.savings=dashboard.savings;state.monthTxns=dashboard.monthTransactions;state.txns=dashboard.historyTransactions;state.previousTxns=dashboard.previousTransactions;state.previousNetWorth=dashboard.previousSummary.netWorth;state.cashflow=dashboard.cashflow;state.fullLoaded=true;state.loadedAt.dashboard=state.loadedAt.wallet=state.loadedAt.transactions=Date.now();renderTransactionAccountOptions();if(state.categories.length)renderCategories();renderAccounts();renderSavings();renderTransactions();loadHomeHealth();lucide.createIcons(); }
    catch(e){ toast(`Không kết nối được Firefly: ${e.message}`,true); $$('[data-api-content]').forEach(n=>n.innerHTML=`<div class="api-empty api-error">${esc(e.message)}</div>`); }
  }
  function transactionUiType(transaction){const tag=(transaction.tags||[]).map(String).find(item=>item.startsWith('wallet-ui:'));return tag?tag.split(':')[1]:transaction.type==='deposit'?'income':transaction.type==='withdrawal'?'expense':'transfer'}
  function fillTransactionForm(transaction,editing=false){
    fillTransactionFormBase(transaction,editing);
    if(['expense','income'].includes(state.type)){state.pendingProperty=propertyOf(transaction);ensureProperties().then(renderPropertyOptions)}
    if(DEBT_UI_TYPES.includes(state.type)&&transaction.internalLoan?.partner){
      const partnerId=String(transaction.internalLoan.partner);
      state.prefillAccountId=`${INTERNAL_PREFIX}${partnerId}`;
      Promise.all([ensureInternalLoanOptions(),editing?api(`/internal-loan/${transaction.id}`).catch(()=>({data:null})):Promise.resolve({data:null})]).then(([,detail])=>{
        if(editing&&state.editingTransactionId!==transaction.id)return;
        if(detail?.data?.partnerAccountId)state.pendingPartnerAccountId=String(detail.data.partnerAccountId);
        const select=debtAccountSelectOf(state.type);
        if(select){populateDebtSelect(select,state.debts.filter(account=>account.active));if([...select.options].some(o=>o.value===`${INTERNAL_PREFIX}${partnerId}`))select.value=`${INTERNAL_PREFIX}${partnerId}`}
        syncInternalLoanPartnerRow();
      });
    }
  }
  function fillTransactionFormBase(transaction,editing=false){state.prefillAccountId=null;state.pendingPartnerAccountId='';state.editingTransactionId=editing?transaction.id:null;state.editingJournalId=editing?transaction.journalId:null;state.editingTransactionTags=editing?(transaction.tags||[]):[];selectType(transactionUiType(transaction));setAmountInput(transaction.amount);$('#txnNote').value=transaction.description||'';$('#txnDate').value=formatVietnamDateTime(transaction.date);if(transaction.category){const path=transactionCategoryPath(transaction);setSelectedCategory(path.category,path.subcategory||'')}const setAcc=(select,id,name)=>{const matched=(state.internalLoanOptions?.partners||[]).find(item=>item.existingDebtId&&String(item.existingDebtId)===String(id));if(matched&&[...select.options].some(o=>o.value===`${INTERNAL_PREFIX}${matched.profileId}`)){select.value=`${INTERNAL_PREFIX}${matched.profileId}`;return}ensureAccountOption(select,id,name);select.value=String(id)};if(transaction.sourceId)setAcc($('#txnSourceAccount'),transaction.sourceId,transaction.sourceName);if(transaction.destinationId)setAcc($('#txnDestinationAccount'),transaction.destinationId,transaction.destinationName);syncInternalLoanPartnerRow();const tags=userTags(transaction.tags);$('#txnTags').value=tags.join(', ');syncBigFlag();state.editingMarkers=editing?(String(transaction.notes||'').match(/\[WALLET_TRADE\]\{[^\n]*\}/)||[''])[0]:'';$('#txnNotes').value=String(transaction.notes||'').replace(/\[WALLET_(?:TRADE|INVEST|INTERNAL_LOAN)\]\{[^\n]*\}/g,'').trim();const budgetSelect=$('#txnBudget'),billSelect=$('#txnBill');if(transaction.budgetId){if(![...budgetSelect.options].some(option=>option.value===String(transaction.budgetId)))budgetSelect.add(new Option(transaction.budgetName||'Ngân sách',String(transaction.budgetId)));budgetSelect.value=String(transaction.budgetId)}else budgetSelect.value='';if(transaction.billId){if(![...billSelect.options].some(option=>option.value===String(transaction.billId)))billSelect.add(new Option(transaction.billName||'Hóa đơn',String(transaction.billId)));billSelect.value=String(transaction.billId)}else billSelect.value='';setAdvancedOpen(Boolean(tags.length||$('#txnNotes').value||transaction.budgetId||transaction.billId));$('#saveTxn').lastChild.textContent=editing?' Cập nhật':' Lưu';$('#addTxnModal').classList.add('open')}
  // Bất động sản liên quan của một khoản thu/chi (thẻ homewallet-property:<id tài khoản bất động sản>).
  function propertyOf(transaction){const tag=(transaction.tags||[]).find(item=>String(item).startsWith('homewallet-property:'));return tag?String(tag).slice('homewallet-property:'.length):''}
  async function ensureProperties(){if(state.properties&&Date.now()-state.propertiesAt<60000)return;try{state.properties=(await api('/properties')).data}catch{state.properties=[]}state.propertiesAt=Date.now()}
  function syncPropertyRow(){const row=$('#txnPropertyRow');if(row)row.hidden=!['expense','income'].includes(state.type)||!(state.properties||[]).length}
  function renderPropertyOptions(){const select=$('#txnProperty');if(!select)return;const list=state.properties||[],labels=new Set(list.map(item=>item.profileLabel)),keep=select.value||state.pendingProperty||'';select.innerHTML='<option value="">Không gắn</option>'+list.map(item=>`<option value="${esc(item.id)}">${esc(item.name)}${labels.size>1?` (${esc(item.profileLabel)})`:''}</option>`).join('');select.value=list.some(item=>String(item.id)===String(keep))?String(keep):'';state.pendingProperty='';syncPropertyRow()}
  // Đối tượng Sổ hiếu hỉ khi chọn hạng mục Lễ nghĩa (ô tìm nhanh không cần dấu).
  const giftPlain=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').toLowerCase().trim();
  const giftLabel=p=>`${p.name}${p.group?` (${p.group})`:''}`;
  async function ensureGiftPeople(){if(state.giftPeople&&Date.now()-state.giftPeopleAt<60000)return;try{state.giftPeople=(await api('/gifts')).data?.people||[]}catch{state.giftPeople=[]}state.giftPeopleAt=Date.now()}
  function updateGiftPersonInfo(){
    const info=$('#txnGiftPersonInfo'),id=Number($('#txnGiftPerson')?.value||0);if(!info)return;
    const person=(state.giftPeople||[]).find(item=>Number(item.id)===id);
    if($('#txnGiftPersonClear'))$('#txnGiftPersonClear').hidden=!person;
    if(!person){info.textContent='Chọn người trong Sổ hiếu hỉ để ghép nối ngay khi ghi khoản Lễ nghĩa.';return}
    const rec=(person.received||[]).at(-1),got=rec?`Đã đi nhà mình ${money(rec.cash||0)}${rec.gold?` + ${rec.gold} chỉ`:''}${rec.event?` (${rec.event.title})`:''}`:'Chưa đi nhà mình dịp nào';
    const sug=person.suggestion?.to?` · Gợi ý lần này: ${money(person.suggestion.from||person.suggestion.to)}–${money(person.suggestion.to)}`:'';
    info.textContent=`${got}${sug}`;
  }
  function setSelectedGiftPerson(id,{syncInput=true}={}){
    const hidden=$('#txnGiftPerson'),search=$('#txnGiftPersonSearch');
    const person=(state.giftPeople||[]).find(item=>String(item.id)===String(id));
    if(hidden)hidden.value=person?String(person.id):'';
    if(syncInput&&search)search.value=person?giftLabel(person):'';
    if($('#txnGiftPersonMenu'))$('#txnGiftPersonMenu').hidden=true;
    updateGiftPersonInfo();
  }
  function renderGiftComboMenu(query=''){
    const menu=$('#txnGiftPersonMenu');if(!menu)return;
    const list=state.giftPeople||[],q=giftPlain(query);
    const hits=q?list.filter(p=>giftPlain(`${p.name} ${p.group||''} ${p.org||''} ${(p.aliases||[]).join(' ')}`).includes(q)):list;
    const visible=hits.slice(0,30);
    if(!visible.length){
      const raw=String(query||'').trim();
      menu.innerHTML=`<div class="gift-combo-empty"><span>Không thấy “${esc(raw||'ai')}”</span>${raw?`<button type="button" data-gift-quick-add="${esc(raw)}">+ Thêm “${esc(raw)}”</button>`:''}</div>`;
    }else{
      const cur=String($('#txnGiftPerson')?.value||'');
      menu.innerHTML=visible.map(p=>`<button type="button" class="gift-combo-item${String(p.id)===cur?' active':''}" data-gift-pick="${p.id}"><span><b>${esc(p.name)}</b>${p.group?` <small>(${esc(p.group)})</small>`:''}</span>${p.received?.length?`<small>${money(p.received.at(-1).cash||0)}</small>`:''}</button>`).join('');
    }
    menu.hidden=false;
  }
  function renderGiftPersonOptions(){
    const keep=$('#txnGiftPerson')?.value||String(GB.selectedGiftPerson()||'');
    if(keep)setSelectedGiftPerson(keep);else updateGiftPersonInfo();
  }
  function openNewGiftPerson(prefill=''){
    if($('#txnGiftPersonMenu'))$('#txnGiftPersonMenu').hidden=true;
    if($('#txnNewGiftPersonOpen'))$('#txnNewGiftPersonOpen').hidden=true;
    if($('#txnGiftCombo'))$('#txnGiftCombo').hidden=true;
    if($('#txnNewGiftPersonForm'))$('#txnNewGiftPersonForm').hidden=false;
    if($('#txnNewGiftPersonName')){if(prefill)$('#txnNewGiftPersonName').value=prefill;$('#txnNewGiftPersonName').focus()}
  }
  function resetNewGiftPerson(){if($('#txnNewGiftPersonForm'))$('#txnNewGiftPersonForm').hidden=true;if($('#txnNewGiftPersonOpen'))$('#txnNewGiftPersonOpen').hidden=false;if($('#txnNewGiftPersonName'))$('#txnNewGiftPersonName').value='';if($('#txnGiftCombo'))$('#txnGiftCombo').hidden=false;if($('#txnGiftPersonMenu'))$('#txnGiftPersonMenu').hidden=true}
  function syncGiftPersonRow(){
    const row=$('#txnGiftPersonRow');if(!row)return;
    const show=state.type==='expense'&&$('#txnCategory')?.value==='Lễ nghĩa';
    row.hidden=!show;
    if(show){ensureGiftPeople().then(renderGiftPersonOptions)}else{resetNewGiftPerson()}
  }
  async function createGiftPerson(){
    const name=$('#txnNewGiftPersonName')?.value.trim(),button=$('#txnNewGiftPersonSave');
    if(!name){toast('Vui lòng nhập tên đối tượng.',true);return $('#txnNewGiftPersonName')?.focus()}
    button.disabled=true;
    try{
      const created=(await api('/gifts/people',{method:'POST',body:JSON.stringify({name})})).data;
      state.giftPeopleAt=0;await ensureGiftPeople();
      resetNewGiftPerson();
      if(created?.id)setSelectedGiftPerson(created.id);
      toast(`Đã thêm “${name}” vào Sổ hiếu hỉ.`);
    }catch(error){toast(error.message,true)}finally{button.disabled=false}
  }
  function resetNewReimburseDebtor(){if($('#txnNewReimburseDebtorForm'))$('#txnNewReimburseDebtorForm').hidden=true;if($('#txnNewReimburseDebtorOpen'))$('#txnNewReimburseDebtorOpen').hidden=false;if($('#txnNewReimburseDebtorName'))$('#txnNewReimburseDebtorName').value='';if($('#txnReimburseDebt'))$('#txnReimburseDebt').hidden=false}
  async function createReimburseDebtor(){
    const name=$('#txnNewReimburseDebtorName')?.value.trim(),button=$('#txnNewReimburseDebtorSave');
    if(!name){toast('Vui lòng nhập tên đối tượng chi hộ.',true);return $('#txnNewReimburseDebtorName')?.focus()}
    button.disabled=true;
    try{
      const created=(await api('/debt-accounts',{method:'POST',body:JSON.stringify({name,direction:'credit'})})).data;
      state.debts=[...state.debts.filter(item=>String(item.id)!==String(created.id)),created];
      const select=$('#txnReimburseDebt');select.add(new Option(`${created.name} (${money(created.balance)})`,String(created.id)));select.value=String(created.id);
      resetNewReimburseDebtor();invalidateLoaded();
      toast(`Đã tạo đối tượng cho vay “${created.name}”.`);
    }catch(error){toast(error.message,true)}finally{button.disabled=false}
  }
  function resetTransactionEdit(){state.categoryTouched=false;state.categorySuggestion=null;categoryHint('');GB.resetHint();state.pendingProperty='';setTimeout(syncBigFlag,0);if($('#txnCategory'))$('#txnCategory').value='';if($('#txnCategorySearch'))$('#txnCategorySearch').value='';if($('#txnCategoryClear'))$('#txnCategoryClear').hidden=true;if($('#txnCategoryMenu'))$('#txnCategoryMenu').hidden=true;if($('#txnProperty'))$('#txnProperty').value='';setSelectedGiftPerson('');resetNewGiftPerson();if($('#txnGiftPersonRow'))$('#txnGiftPersonRow').hidden=true;if($('#txnReimburseFlag'))$('#txnReimburseFlag').checked=false;if($('#txnReimburseFields'))$('#txnReimburseFields').hidden=true;if($('#txnReimburseDebt'))$('#txnReimburseDebt').value='';resetNewReimburseDebtor();if($('#txnPartnerAccountRow'))$('#txnPartnerAccountRow').hidden=true;if($('#txnPartnerAccount'))$('#txnPartnerAccount').innerHTML='';state.editingTransactionId=null;state.editingJournalId=null;state.editingTransactionTags=[];$('#saveTxn').lastChild.textContent=' Lưu';if($('#txnSubcategory'))$('#txnSubcategory').value='';$('#txnTags').value='';$('#txnNotes').value='';$('#txnBudget').value='';$('#txnBill').value='';state.editingMarkers='';setAdvancedOpen(false)}
  const AMOUNT_ALLOWED=/[^0-9+\-*/().,\s]/g;
  function evaluateAmountExpression(raw){
    const text=String(raw??'').replace(/,/g,'').replace(/[x×X]/g,'*').replace(/[÷:]/g,'/').replace(/\s+/g,'');
    if(!text)return null;
    if(!/^[0-9+\-*/().]+$/.test(text))return NaN;
    let i=0;
    const peek=()=>text[i];
    const parseAtom=()=>{
      if(peek()==='('){i++;const value=parseExpression();if(peek()!==')')throw new Error('unbalanced');i++;return value}
      const start=i;while(i<text.length&&/[0-9.]/.test(text[i]))i++;
      const number=Number(text.slice(start,i));
      if(i===start||!Number.isFinite(number))throw new Error('number');
      return number;
    };
    const parseUnary=()=>{const op=peek();if(op==='+'||op==='-'){i++;const value=parseUnary();return op==='-'?-value:value}return parseAtom()};
    const parseTerm=()=>{let value=parseUnary();for(;;){const op=peek();if(op!=='*'&&op!=='/')return value;i++;const rhs=parseUnary();value=op==='*'?value*rhs:value/rhs}};
    const parseExpression=()=>{let value=parseTerm();for(;;){const op=peek();if(op!=='+'&&op!=='-')return value;i++;const rhs=parseTerm();value=op==='+'?value+rhs:value-rhs}};
    try{const value=parseExpression();return i===text.length&&Number.isFinite(value)?value:NaN}catch{return NaN}
  }
  const AMOUNT_MAX_DIGITS=12;
  const capAmountDigits=text=>String(text??'').replace(/\d+/g,run=>run.slice(0,AMOUNT_MAX_DIGITS));
  const groupAmountDigits=text=>String(text??'').replace(/,/g,'').replace(/\d+(\.\d*)?/g,match=>{const [whole,decimals]=match.split('.'),grouped=whole.replace(/\B(?=(\d{3})+(?!\d))/g,',');return decimals===undefined?grouped:`${grouped}.${decimals}`});
  const formatAmountValue=value=>groupAmountDigits(String(Math.round(Number(value)*100)/100));
  const isAmountExpression=text=>/[+\-*/()x×X÷:]/.test(String(text??'').trim().replace(/^-/,''));
  function formatAmountInput(input){
    const before=input.value,caret=input.selectionStart??before.length,typedBefore=before.slice(0,caret).replace(/[,\s]/g,'').length;
    const formatted=groupAmountDigits(capAmountDigits(before.replace(/[x×X]/g,'*').replace(/[÷:]/g,'/').replace(AMOUNT_ALLOWED,'').replace(/[\s,]/g,'')));
    if(formatted===before)return;
    let position=0,seen=0;
    while(position<formatted.length&&seen<typedBefore){if(formatted[position]!==',')seen++;position++}
    input.value=formatted;
    if(document.activeElement===input)input.setSelectionRange(position,position);
  }
  function renderAmountHint(){
    const input=$('#txnAmount'),hint=$('#txnAmountHint');
    if(!input||!hint)return;
    const raw=input.value.trim();
    hint.classList.remove('is-result','is-error');
    if(!raw||!isAmountExpression(raw)){hint.hidden=true;hint.textContent='';return}
    const value=evaluateAmountExpression(raw);
    hint.hidden=false;
    if(value===null||Number.isNaN(value)){hint.textContent='Phép tính chưa hợp lệ';hint.classList.add('is-error');return}
    hint.textContent=`= ${formatAmountValue(value)} đ`;hint.classList.add('is-result');
  }
  const readAmountInput=()=>{const value=evaluateAmountExpression($('#txnAmount').value);return value===null||Number.isNaN(value)?NaN:Math.round(value*100)/100};
  function setAmountInput(value){
    const input=$('#txnAmount');if(!input)return;
    const number=Number(value);
    input.value=Number.isFinite(number)&&value!==''&&value!==null?formatAmountValue(number):'';
    renderAmountHint();
  }
  function commitAmountInput(){
    const input=$('#txnAmount');if(!input)return;
    const raw=input.value.trim();
    if(!raw||!isAmountExpression(raw))return renderAmountHint();
    const value=evaluateAmountExpression(raw);
    if(value===null||Number.isNaN(value))return renderAmountHint();
    setAmountInput(value);
  }
  async function save(closeAfter=true) {
    const parsedDate=parseVietnamDateTime($('#txnDate').value);if(!parsedDate)return toast('Thời gian phải đúng định dạng dd/mm/yyyy HH:mm.',true);$('#txnDate').value=parsedDate.display;
    const c=configs[state.type], amount=readAmountInput(), sourceId=c.source==='fixed'?null:$('#txnSourceAccount').value, destinationId=c.destination==='fixed'?null:$('#txnDestinationAccount').value;
    if(!Number.isFinite(amount)||amount<=0)return toast('Vui lòng nhập số tiền hợp lệ.',true);
    if(c.source!=='fixed'&&!sourceId)return toast('Vui lòng chọn tài khoản nguồn.',true);
    if(c.destination!=='fixed'&&!destinationId)return toast('Vui lòng chọn tài khoản đích.',true);
    if(sourceId&&destinationId&&sourceId===destinationId)return toast('Tài khoản nguồn và đích phải khác nhau.',true);
    const editingId=state.editingTransactionId;
    const internalPartner=selectedInternalLoanPartner();
    if(internalPartner){
      const partnerAccountId=$('#txnPartnerAccount')?.value||'';
      if(!partnerAccountId)return toast(`Vui lòng chọn tài khoản bên ${internalPartner.label}.`,true);
      const localAccountId=c.source==='asset'?sourceId:destinationId;
      const button=$('#saveTxn');button.disabled=true;
      try{
        await api(editingId?`/internal-loan/${editingId}`:'/internal-loan',{method:editingId?'PUT':'POST',body:JSON.stringify({uiType:state.type,partnerProfileId:internalPartner.profileId,localAccountId,partnerAccountId,amount,date:parsedDate.iso,description:$('#txnNote').value.trim(),notes:$('#txnNotes').value.trim(),origin:editingId?originFromTags(state.editingTransactionTags):'manual'})});
        if(closeAfter)$('#addTxnModal').classList.remove('open');
        setAmountInput('');$('#txnNote').value='';resetTransactionEdit();
        toast(editingId?`Đã cập nhật 2 bút toán vay nội bộ ở ${state.internalLoanOptions?.profileLabel||'hồ sơ này'} và ${internalPartner.label}.`:`Đã lưu 2 bút toán vay nội bộ ở ${state.internalLoanOptions?.profileLabel||'hồ sơ này'} và ${internalPartner.label}.`);
        invalidateLoaded();state.budgetOptions=null;await load(true);await reloadActivePanels();
        if(!closeAfter)$('#txnAmount').focus();
      }catch(e){toast(e.message,true)}finally{button.disabled=false}
      return;
    }
    const isReimburse=!editingId&&state.type==='expense'&&Boolean($('#txnReimburseFlag')?.checked);
    const reimburseDebtId=isReimburse?$('#txnReimburseDebt')?.value:'';
    if(isReimburse&&!reimburseDebtId)return toast('Vui lòng chọn đối tượng được chi hộ.',true);
    const giftPersonId=state.type==='expense'?(Number($('#txnGiftPerson')?.value||0)||(!editingId?GB.selectedGiftPerson():null)||null):null;
    const button=$('#saveTxn');button.disabled=true;
    try { await api(editingId?`/transactions/${editingId}`:'/transactions',{method:editingId?'PUT':'POST',body:JSON.stringify({...(giftPersonId?{giftPersonId}:{}),...(isReimburse?{reimburseDebtId}:{}),uiType:state.type,amount,date:parsedDate.iso,description:$('#txnNote').value||$('#txnCategory').value||'Giao dịch Wallet UI',category:$('#txnCategoryRow').hidden?null:$('#txnCategory').value,subcategory:$('#txnCategoryRow').hidden?null:$('#txnSubcategory').value,propertyId:['expense','income'].includes(state.type)?($('#txnProperty')?.value||''):'',tags:$('#txnTags').value.split(',').map(item=>item.trim()).filter(Boolean),notes:[$('#txnNotes').value.trim(),state.editingMarkers].filter(Boolean).join('\n'),budgetId:state.type==='expense'?$('#txnBudget').value:'',billId:state.type==='expense'?$('#txnBill').value:'',sourceId,destinationId,sourceName:c.sourceName,destinationName:c.destinationName,journalId:state.editingJournalId,origin:editingId?originFromTags(state.editingTransactionTags):'manual'})}); if(state.goalCompleting&&!editingId)state.goalCompleting.saved=true;if(closeAfter)$('#addTxnModal').classList.remove('open');setAmountInput('');$('#txnNote').value='';resetTransactionEdit();toast(editingId?'Đã cập nhật giao dịch.':isReimburse?'Đã lưu 2 bút toán (Chi tiêu + Cho vay chi hộ) vào Firefly.':'Đã lưu giao dịch vào Firefly.');if(state.goalCompleting?.saved)finishGoalCompletion();invalidateLoaded();state.budgetOptions=null;await load(true);await reloadActivePanels();if(!closeAfter)$('#txnAmount').focus(); }
    catch(e){toast(e.message,true)} finally{button.disabled=false}
  }

  $$('[data-page]').forEach(n=>n.addEventListener('click',e=>{e.preventDefault();$$('.page').forEach(p=>p.classList.remove('active'));$$('[data-page]').forEach(x=>x.classList.remove('active'));$(`#page-${n.dataset.page}`)?.classList.add('active');$$(`[data-page="${n.dataset.page}"]`).forEach(x=>x.classList.add('active'));history.replaceState(null,'',`#${n.dataset.page}`);if(n.dataset.page==='advisor')showAdvisor();else if(n.dataset.page==='goals')showGoals();else if(state.booted&&n.dataset.page!=='reports')load()}));
  $$('.w-select').forEach(wrapper=>wrapper.addEventListener('click',event=>{if(event.target.closest('select'))return;const select=wrapper.querySelector('select');if(!select||select.disabled)return;event.preventDefault();try{if(typeof select.showPicker==='function')select.showPicker();else{select.focus();select.click()}}catch{select.focus()}}));
  $('#collapseBtn').addEventListener('click',()=>$('#sidebar').classList.toggle('collapsed'));
  // Điện thoại: thanh bên là ngăn kéo mở bằng nút ☰; chọn một mục (trừ "Báo cáo", còn phải chọn loại) hoặc chạm lớp phủ thì đóng.
  const MOBILE_NAV=window.matchMedia('(max-width:860px)');
  const setNav=open=>{document.body.classList.toggle('nav-open',open);$('#navToggle').setAttribute('aria-expanded',String(open))};
  $('#navToggle').addEventListener('click',()=>setNav(!document.body.classList.contains('nav-open')));
  $('#navBackdrop').addEventListener('click',()=>setNav(false));
  document.addEventListener('keydown',event=>{if(event.key==='Escape')setNav(false)});
  $('#sidebar').addEventListener('click',event=>{if(MOBILE_NAV.matches&&event.target.closest('.menu-item:not(#nav-reports),.report-subitem,.add-note-btn'))setNav(false)});
  const syncMobileNav=()=>{if(MOBILE_NAV.matches)$('#sidebar').classList.remove('collapsed');else setNav(false)};
  MOBILE_NAV.addEventListener('change',syncMobileNav);syncMobileNav();
  $('#mobileAdd').addEventListener('click',()=>$('#addNoteBtn').click());
  // Chọn loại báo cáo ngay trong trang (trên điện thoại thanh bên bị ẩn); giữ đồng bộ với mục đang chọn ở thanh bên.
  const reportSelect=$('#reportViewSelect');
  reportSelect.innerHTML=$$('.report-subitem').map(item=>`<option value="${item.dataset.reportView}">${esc(item.querySelector('span')?.textContent||item.dataset.reportView)}</option>`).join('');
  reportSelect.addEventListener('change',()=>{state.reportView=reportSelect.value;$('#nav-reports').click()});
  const syncReportSelect=()=>{const active=$('.report-subitem.active');if(active)reportSelect.value=active.dataset.reportView};
  new MutationObserver(syncReportSelect).observe($('#reportMenuGroup'),{subtree:true,attributes:true,attributeFilter:['class']});syncReportSelect();
  $('#userBtn').addEventListener('click',event=>{event.stopPropagation();$('#profileMenu').classList.toggle('open')});
  // Điện thoại: chữ "Đang kết nối <hồ sơ>" ở header và mục đầu ngăn kéo cũng mở menu chọn hồ sơ (ô tròn góc phải khó đoán là nút đổi hồ sơ)
  const openProfileMenu=event=>{event.stopPropagation();if(event.type==='keydown'&&!['Enter',' '].includes(event.key))return;if(event.type==='keydown')event.preventDefault();if(!MOBILE_NAV.matches)return;setNav(false);$('#profileMenu').classList.toggle('open')};
  $('#greetingSwitch').addEventListener('click',openProfileMenu);$('#greetingSwitch').addEventListener('keydown',openProfileMenu);
  $('#navProfileSwitch').addEventListener('click',event=>{event.stopPropagation();setNav(false);$('#profileMenu').classList.add('open')});
  $('#profileMenu').addEventListener('click',event=>event.stopPropagation());
  const openProfileModal=profile=>{state.editingProfileId=profile?.id||null;$('#profileModalTitle').textContent=profile?'Chỉnh sửa kết nối Firefly':'Thêm kết nối Firefly';$('#profileName').value=profile?.name||'';$('#profileContributor').value=profile?.contributor||'';$('#profileCommon').checked=Boolean(profile?.common);$('#profileToken').value='';$('#profileToken').placeholder=profile?'Để trống nếu không thay đổi token':'Dán token mới từ Firefly';$('#profileTokenHint').textContent=profile?'Token hiện tại được bảo mật và không hiển thị. Chỉ nhập khi muốn thay token mới.':'Tạo token trong Firefly của người dùng cần kết nối.';$('#saveProfileIcon').setAttribute('data-lucide',profile?'save':'link');$('#saveProfileLabel').textContent=profile?'Lưu thay đổi':'Kết nối';$('#profileMenu').classList.remove('open');$('#addProfileModal').classList.add('open');lucide.createIcons();$('#profileName').focus()};
  $('#profileList').addEventListener('click',event=>{const edit=event.target.closest('[data-edit-profile]');if(edit){const profile=state.profiles.find(item=>item.id===edit.dataset.editProfile);if(profile)openProfileModal(profile);return}const button=event.target.closest('[data-select-profile]');if(button)switchProfile(button.dataset.selectProfile)});
  const closeProfileModal=()=>{state.editingProfileId=null;$('#addProfileModal').classList.remove('open');$('#profileName').value='';$('#profileToken').value=''};
  async function logout(everywhere){if(everywhere&&!confirm('Đăng xuất Home Wallet trên mọi thiết bị đang đăng nhập bằng tài khoản này?'))return;try{await api(everywhere?'/auth/logout-all':'/auth/logout',{method:'POST',body:'{}'});advisorForget();location.reload()}catch(error){toast(error.message,true)}}
  $('#logoutBtn').addEventListener('click',()=>logout(false));$('#logoutAllBtn').addEventListener('click',()=>logout(true));
  $('#openAddProfile').addEventListener('click',()=>openProfileModal(null));$('#closeAddProfile').addEventListener('click',closeProfileModal);$('#cancelAddProfile').addEventListener('click',closeProfileModal);
  $('#saveProfile').addEventListener('click',async()=>{const name=$('#profileName').value.trim(),token=$('#profileToken').value.trim(),button=$('#saveProfile'),editingId=state.editingProfileId;if(!name||(!editingId&&token.length<100)||(editingId&&token&&token.length<100))return toast(editingId?'Vui lòng nhập tên và token hợp lệ nếu muốn thay token.':'Vui lòng nhập tên hồ sơ và token Firefly hợp lệ.',true);button.disabled=true;try{await api(editingId?`/profiles/${encodeURIComponent(editingId)}`:'/profiles',{method:editingId?'PUT':'POST',body:JSON.stringify({name,token,contributor:$('#profileContributor').value.trim(),common:$('#profileCommon').checked})});$('#profileToken').value='';location.reload()}catch(error){toast(error.message,true)}finally{button.disabled=false}});
  let amountComposing=false;
  $('#txnAmount').addEventListener('compositionstart',()=>{amountComposing=true});
  $('#txnAmount').addEventListener('compositionend',event=>{amountComposing=false;formatAmountInput(event.target);renderAmountHint()});
  $('#txnAmount').addEventListener('input',event=>{if(amountComposing||event.isComposing)return;formatAmountInput(event.target);renderAmountHint()});
  $('#txnAmount').addEventListener('blur',commitAmountInput);
  $('#txnAmount').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();commitAmountInput()}});
  $('#addNoteBtn').addEventListener('click',()=>{state.prefillAccountId=null;resetTransactionEdit();selectType('expense');$('#addTxnModal').classList.add('open');$('#txnAmount').focus();ensureCategories();ensureInternalLoanOptions()});
  $$('.m-tab').forEach(t=>t.addEventListener('click',()=>{selectType(t.dataset.mtype);if(t.dataset.mtype==='expense'||t.dataset.mtype==='income')ensureCategories()}));
  $('#openAddTxnModal').addEventListener('click',()=>{state.prefillAccountId=null;resetTransactionEdit();selectType('expense');$('#addTxnModal').classList.add('open');ensureCategories();ensureInternalLoanOptions()});
  $('#closeAddTxnModal').addEventListener('click',()=>{resetTransactionEdit();$('#addTxnModal').classList.remove('open')}); $('#cancelAddTxn').addEventListener('click',()=>{resetTransactionEdit();$('#addTxnModal').classList.remove('open')}); $('#saveTxn').addEventListener('click',()=>save(true));$('#saveAndAddTxn').addEventListener('click',()=>save(false));
  const updateSavingMaturity=()=>{const start=$('#savingStartDate').value,months=Number($('#savingTerm').value);if(!start)return $('#savingMaturityDate').value='';const date=new Date(`${start}T00:00:00Z`);date.setUTCMonth(date.getUTCMonth()+months);$('#savingMaturityDate').value=date.toISOString().slice(0,10)};
  const updateSavingSourceHint=()=>{const source=state.assets.find(a=>a.id===$('#savingSource').value),amount=Number($('#savingAmount').value)||0;$('#savingSourceHint').textContent=source?`Tạo giao dịch chuyển ${money(amount)} từ ${source.name} sang sổ vào ngày gửi.${amount>Number(source.balance)?` Lưu ý: số dư ví hiện chỉ còn ${money(source.balance)}.`:''}`:'Ghi số tiền gốc làm số dư đầu kỳ của sổ, không trừ ví nào. Chỉ dùng khi tiền đã được trừ khỏi ví ở giao dịch khác.'};
  const matchSavingSource=()=>{const bank=$('#savingBank').value.trim().toLowerCase(),name=a=>a.name.trim().toLowerCase(),accounts=state.assets.filter(a=>a.active&&!['savingAsset','ccAsset'].includes(a.typeLabel)),match=bank&&(accounts.find(a=>name(a)===bank)||accounts.find(a=>bank.startsWith(name(a))||name(a).startsWith(bank)));if(match)$('#savingSource').value=match.id;updateSavingSourceHint()};
  const fillSavingSource=()=>{$('#savingSource').innerHTML=state.assets.filter(a=>a.active&&a.typeLabel!=='savingAsset'&&a.group!=='provision').map(a=>`<option value="${a.id}">${esc(a.name)} — ${money(a.balance)}</option>`).join('')+'<option value="">Không trừ ví nào (sổ đã mở từ trước)</option>';$('#savingSource').dataset.touched='';matchSavingSource()};
  const openSavingModal=saving=>{const meta=saving?.savingMeta||{},today=isoDate();state.editingSavingId=saving?.id||null;$('#savingModalTitle').textContent=saving?'Chỉnh sửa sổ tiết kiệm':'Thêm sổ tiết kiệm';$('#savingName').value=saving?.name||'';if(meta.bank&&![...$('#savingBank').options].some(o=>o.value===meta.bank))$('#savingBank').add(new Option(meta.bank,meta.bank));$('#savingBank').value=meta.bank||'';$('#savingAmount').value=saving?.balance||'';$('#savingAmount').disabled=Boolean(saving);$('#savingAmountLabel').textContent=saving?'Số dư hiện tại (không chỉnh sửa)':'Số tiền gốc';$('#savingInterest').value=saving?.interest||'';$('#savingTerm').value=String(meta.termMonths||6);$('#savingStartDate').value=meta.startDate||today;if(meta.maturityDate)$('#savingMaturityDate').value=meta.maturityDate;else updateSavingMaturity();$('#saveSaving').lastChild.textContent=saving?' Cập nhật':' Lưu';$('#savingSourceRow').hidden=Boolean(saving);$('#deleteSaving').hidden=!saving;if(!saving)fillSavingSource();$('#addSavingModal').classList.add('open')};
  const closeSavingModal=()=>{state.editingSavingId=null;$('#addSavingModal').classList.remove('open')};
  $('#openAddSavingModal').addEventListener('click',()=>openSavingModal(null));$('#closeAddSavingModal').addEventListener('click',closeSavingModal);$('#cancelAddSaving').addEventListener('click',closeSavingModal);$('#savingStartDate').addEventListener('change',updateSavingMaturity);$('#savingTerm').addEventListener('change',updateSavingMaturity);$('#savingBank').addEventListener('change',()=>{if(!$('#savingSource').dataset.touched)matchSavingSource()});$('#savingSource').addEventListener('change',()=>{$('#savingSource').dataset.touched='1';updateSavingSourceHint()});$('#savingAmount').addEventListener('input',updateSavingSourceHint);$('#savingsList').addEventListener('click',event=>{const edit=event.target.closest('[data-edit-saving]'),settle=event.target.closest('[data-settle-saving]'),saving=state.savings.find(item=>item.id===(edit?.dataset.editSaving||settle?.dataset.settleSaving));if(!saving)return;if(edit)openSavingModal(saving);else openSettleModal(saving)});
  $('#deleteSaving').addEventListener('click',async()=>{const button=$('#deleteSaving'),saving=state.savings.find(item=>item.id===state.editingSavingId);if(!saving||!confirm(`Xóa vĩnh viễn sổ “${saving.name}”? Mọi giao dịch gắn với sổ (số dư đầu kỳ, chuyển tiền vào/ra sổ) cũng bị xóa theo, số dư các ví liên quan được hoàn lại. Thao tác này không thể hoàn tác.`))return;button.disabled=true;try{await api(`/accounts/${saving.id}`,{method:'DELETE'});closeSavingModal();toast(`Đã xóa sổ ${saving.name}.`);invalidateLoaded();await load(true);await reloadActivePanels()}catch(error){toast(error.message,true)}finally{button.disabled=false}});
  $('#savingViewTabs').addEventListener('click',event=>{const tab=event.target.closest('[data-saving-view]');if(!tab||tab.dataset.savingView===state.savingView)return;state.savingView=tab.dataset.savingView;renderSavings();lucide.createIcons()});
  const settlingSaving=()=>state.savings.find(item=>item.id===state.settlingSavingId);
  const updateSettlement=(recalculate=true)=>{const saving=settlingSaving();if(!saving)return;const result=savingSettlement(saving,$('#settleDate').value,Number($('#settleDemandRate').value)||0);state.settleCalc=result;if(recalculate)$('#settleInterest').value=['manual','invalid'].includes(result.mode)?'':String(result.interest);$('#settleCalc').className=`settle-calc ${result.mode}`;$('#settleCalc').innerHTML=`<span class="settle-mode">${esc(result.label)}</span><p>${esc(result.detail)}</p>${result.warning?`<p class="settle-warning">${esc(result.warning)}</p>`:''}`;$('#settleTotal').textContent=money(Math.max(0,Number(saving.balance)||0)+Math.max(0,Number($('#settleInterest').value)||0))};
  const openSettleModal=saving=>{const meta=saving.savingMeta||{},bank=String(meta.bank||'').trim().toLowerCase(),accounts=state.assets.filter(a=>a.active&&a.id!==saving.id&&a.group!=='provision').sort((a,b)=>(a.typeLabel==='savingAsset')-(b.typeLabel==='savingAsset')),preferred=accounts.find(a=>a.typeLabel!=='savingAsset'&&a.name.toLowerCase()===bank)||accounts.find(a=>a.typeLabel!=='savingAsset'&&bank&&a.name.toLowerCase().startsWith(bank))||accounts[0];if(!preferred)return toast('Chưa có tài khoản đang hoạt động để nhận tiền tất toán.',true);state.settlingSavingId=saving.id;$('#settleSummary').innerHTML=`<div><p class="sav-name">${esc(saving.name)}</p><p class="sav-bank">${esc(meta.bank||'Tài khoản tiết kiệm Firefly')}</p></div><dl><div><dt>Tiền gốc</dt><dd>${money(saving.balance)}</dd></div><div><dt>Lãi suất</dt><dd>${saving.interest?`${rateText(saving.interest)}% / năm`:'—'}</dd></div><div><dt>Ngày gửi</dt><dd>${savingDate(meta.startDate)}</dd></div><div><dt>Ngày đáo hạn</dt><dd>${savingDate(meta.maturityDate)}</dd></div></dl>`;$('#settleDestination').innerHTML=accounts.map(a=>`<option value="${a.id}">${esc(a.name)}${a.typeLabel==='savingAsset'?' (sổ tiết kiệm)':''}</option>`).join('');$('#settleDestination').value=preferred.id;$('#settleDate').value=isoDate();updateSettlement();$('#settleSavingModal').classList.add('open')};
  const closeSettleModal=()=>{state.settlingSavingId=null;state.settleCalc=null;$('#settleSavingModal').classList.remove('open')};
  $('#closeSettleSavingModal').addEventListener('click',closeSettleModal);$('#cancelSettleSaving').addEventListener('click',closeSettleModal);$('#settleDate').addEventListener('change',()=>updateSettlement());$('#settleDemandRate').addEventListener('input',()=>updateSettlement());$('#settleInterest').addEventListener('input',()=>updateSettlement(false));
  $('#confirmSettleSaving').addEventListener('click',async()=>{const button=$('#confirmSettleSaving'),saving=settlingSaving(),calc=state.settleCalc,date=$('#settleDate').value,interest=Number($('#settleInterest').value||0);if(!saving||!calc)return;if(!date||calc.mode==='invalid')return toast(calc.mode==='invalid'?calc.detail:'Vui lòng chọn ngày tất toán.',true);if(!Number.isFinite(interest)||interest<0)return toast('Tiền lãi không hợp lệ.',true);const note=calc.mode==='manual'?'Tiền lãi nhập tay khi tất toán.':`${calc.label}: ${calc.detail}${Math.round(interest)!==calc.interest?` Số tự tính ${money(calc.interest)}, lãi thực nhận nhập tay.`:''}`;button.disabled=true;try{const result=await api(`/accounts/${saving.id}/settle`,{method:'POST',body:JSON.stringify({date,destinationId:$('#settleDestination').value,interest,mode:calc.mode,note})});closeSettleModal();toast(`Đã tất toán ${saving.name}: nhận ${money(result.data.total)} về ${result.data.destination}.`);invalidateLoaded();await load(true);await reloadActivePanels()}catch(error){toast(error.message,true)}finally{button.disabled=false}});
  $('#saveSaving').addEventListener('click',async()=>{const button=$('#saveSaving'),editingId=state.editingSavingId,source=editingId?null:state.assets.find(a=>a.id===$('#savingSource').value),payload={name:$('#savingName').value,bank:$('#savingBank').value,amount:Number($('#savingAmount').value),interest:Number($('#savingInterest').value),termMonths:Number($('#savingTerm').value),startDate:$('#savingStartDate').value,maturityDate:$('#savingMaturityDate').value};if(!payload.name.trim()||!payload.bank||(!editingId&&(payload.amount<0||!Number.isFinite(payload.amount)))||payload.interest<0||!Number.isFinite(payload.interest))return toast('Vui lòng nhập đầy đủ thông tin sổ tiết kiệm.',true);button.disabled=true;try{if(editingId)await api(`/accounts/${editingId}`,{method:'PUT',body:JSON.stringify({...payload,saving:true})});else await api('/accounts',{method:'POST',body:JSON.stringify({...payload,sourceId:source?.id||''})});closeSavingModal();$('#savingName').value='';$('#savingAmount').value='';$('#savingInterest').value='';toast(editingId?'Đã cập nhật sổ tiết kiệm.':source?`Đã tạo sổ tiết kiệm và trừ ${money(payload.amount)} từ ${source.name}.`:'Đã tạo sổ tiết kiệm trong Firefly.');invalidateLoaded();await load(true);await reloadActivePanels()}catch(error){toast(error.message,true)}finally{button.disabled=false}});
  $('#txnCategoryChips').addEventListener('click',event=>{const button=event.target.closest('[data-category]');if(!button)return;setSelectedCategory(button.dataset.category,'',{touched:true})});
  $('#txnCategorySearch')?.addEventListener('focus',event=>{event.target.select();ensureCategories().then(()=>renderCategoryComboMenu(''))});
  $('#txnCategorySearch')?.addEventListener('input',event=>{const q=event.target.value;if($('#txnCategoryClear'))$('#txnCategoryClear').hidden=!q;if(!q&&$('#txnCategory'))$('#txnCategory').value='';renderCategoryComboMenu(q)});
  $('#txnCategorySearch')?.addEventListener('keydown',event=>{
    const menu=$('#txnCategoryMenu');if(!menu||menu.hidden)return;
    const items=[...menu.querySelectorAll('.gift-combo-item')];
    if(event.key==='Escape'){menu.hidden=true;return}
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();if(!items.length)return;
      const cur=items.findIndex(el=>el.classList.contains('active'));
      const next=event.key==='ArrowDown'?(cur+1)%items.length:(cur-1+items.length)%items.length;
      items.forEach((el,i)=>el.classList.toggle('active',i===next));
      items[next].scrollIntoView({block:'nearest'});
    }else if(event.key==='Enter'){
      event.preventDefault();
      const target=items.find(el=>el.classList.contains('active'))||items[0];
      if(target)setSelectedCategory(target.dataset.catPick,target.dataset.subPick||'',{touched:true});
    }
  });
  $('#txnCategorySearch')?.addEventListener('blur',()=>{setTimeout(()=>{if($('#txnCategoryMenu'))$('#txnCategoryMenu').hidden=true;if($('#txnCategorySearch')&&$('#txnCategory')){$('#txnCategorySearch').value=$('#txnCategory').value;if($('#txnCategoryClear'))$('#txnCategoryClear').hidden=!$('#txnCategory').value}},150)});
  $('#txnCategoryMenu')?.addEventListener('mousedown',event=>{
    const pick=event.target.closest('[data-cat-pick]');
    if(pick){event.preventDefault();setSelectedCategory(pick.dataset.catPick,pick.dataset.subPick||'',{touched:true})}
  });
  $('#txnCategoryClear')?.addEventListener('click',()=>{setSelectedCategory('','',{touched:true});$('#txnCategorySearch')?.focus();renderCategoryComboMenu('')});
  // Gõ diễn giải → gợi ý hạng mục (chờ ngừng gõ; không đụng vào ô diễn giải nên không ảnh hưởng bộ gõ tiếng Việt).
  $('#txnNote').addEventListener('input',()=>{clearTimeout(categorySuggestTimer);categorySuggestTimer=setTimeout(()=>{suggestCategory();GB.txnHint($('#txnNote').value,{type:state.type,editing:Boolean(state.editingTransactionId)})},450)});
  $('#txnCategoryHint')?.addEventListener('click',event=>{if(event.target.closest('[data-use-category-suggestion]')){state.categoryTouched=true;useCategorySuggestion();syncGiftPersonRow()}});
  $('#txnGiftPerson')?.addEventListener('change',()=>setSelectedGiftPerson($('#txnGiftPerson').value));
  $('#txnGiftPersonSearch')?.addEventListener('focus',()=>{ensureGiftPeople().then(()=>renderGiftComboMenu($('#txnGiftPersonSearch').value))});
  $('#txnGiftPersonSearch')?.addEventListener('input',()=>{if($('#txnGiftPerson'))$('#txnGiftPerson').value='';if($('#txnGiftPersonClear'))$('#txnGiftPersonClear').hidden=!$('#txnGiftPersonSearch').value;updateGiftPersonInfo();renderGiftComboMenu($('#txnGiftPersonSearch').value)});
  $('#txnGiftPersonSearch')?.addEventListener('keydown',event=>{
    const menu=$('#txnGiftPersonMenu');if(!menu||menu.hidden)return;
    const items=[...menu.querySelectorAll('.gift-combo-item')];
    if(event.key==='Escape'){menu.hidden=true;return}
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();if(!items.length)return;
      const cur=items.findIndex(el=>el.classList.contains('active'));
      const next=event.key==='ArrowDown'?(cur+1)%items.length:(cur-1+items.length)%items.length;
      items.forEach((el,i)=>el.classList.toggle('active',i===next));
      items[next].scrollIntoView({block:'nearest'});
    }else if(event.key==='Enter'){
      event.preventDefault();
      const target=items.find(el=>el.classList.contains('active'))||items[0];
      if(target)setSelectedGiftPerson(target.dataset.giftPick);
    }
  });
  $('#txnGiftPersonSearch')?.addEventListener('blur',()=>{setTimeout(()=>{if($('#txnGiftPersonMenu'))$('#txnGiftPersonMenu').hidden=true},150)});
  $('#txnGiftPersonMenu')?.addEventListener('mousedown',event=>{
    const pick=event.target.closest('[data-gift-pick]');
    if(pick){event.preventDefault();setSelectedGiftPerson(pick.dataset.giftPick);return}
    const add=event.target.closest('[data-gift-quick-add]');
    if(add){event.preventDefault();openNewGiftPerson(add.dataset.giftQuickAdd)}
  });
  $('#txnGiftPersonClear')?.addEventListener('click',()=>{setSelectedGiftPerson('');$('#txnGiftPersonSearch')?.focus();renderGiftComboMenu('')});
  $('#txnNewGiftPersonOpen')?.addEventListener('click',()=>openNewGiftPerson());
  $('#txnNewGiftPersonCancel')?.addEventListener('click',()=>{resetNewGiftPerson();$('#txnNewGiftPersonOpen').focus()});
  $('#txnNewGiftPersonSave')?.addEventListener('click',createGiftPerson);
  $('#txnNewGiftPersonName')?.addEventListener('keydown',event=>{if(event.isComposing||event.keyCode===229)return;if(event.key==='Enter'){event.preventDefault();createGiftPerson()}else if(event.key==='Escape'){event.stopPropagation();resetNewGiftPerson();$('#txnNewGiftPersonOpen').focus()}});
  $('#txnReimburseFlag')?.addEventListener('change',()=>{const on=$('#txnReimburseFlag').checked;$('#txnReimburseFields').hidden=!on;if(!on)resetNewReimburseDebtor()});
  $('#txnNewReimburseDebtorOpen')?.addEventListener('click',()=>{$('#txnNewReimburseDebtorOpen').hidden=true;$('#txnReimburseDebt').hidden=true;$('#txnNewReimburseDebtorForm').hidden=false;$('#txnNewReimburseDebtorName').focus()});
  $('#txnNewReimburseDebtorCancel')?.addEventListener('click',()=>{resetNewReimburseDebtor();$('#txnNewReimburseDebtorOpen').focus()});
  $('#txnNewReimburseDebtorSave')?.addEventListener('click',createReimburseDebtor);
  $('#txnNewReimburseDebtorName')?.addEventListener('keydown',event=>{if(event.isComposing||event.keyCode===229)return;if(event.key==='Enter'){event.preventDefault();createReimburseDebtor()}else if(event.key==='Escape'){event.stopPropagation();resetNewReimburseDebtor();$('#txnNewReimburseDebtorOpen').focus()}});
  // Góp vốn vào tài sản chung: một lần nhập, server ghi hai bút toán Góp vốn ở hai hồ sơ.
  const closeCapital=()=>$('#capitalModal').classList.remove('open');
  const capitalAccountLabel=item=>`${item.name} (${money(item.balance)})`;
  function fillCapitalTargetAccounts(){const profile=state.capital.targets.find(item=>item.profileId===$('#capitalToProfile').value),accounts=profile?.accounts||[];$('#capitalToAccount').innerHTML=accounts.length?accounts.map(item=>`<option value="${esc(item.id)}">${esc(capitalAccountLabel(item))}</option>`).join(''):'<option value="">Hồ sơ này chưa có tài sản/quỹ nhận được</option>';updateCapitalHint()}
  function updateCapitalHint(){const profile=state.capital.targets.find(item=>item.profileId===$('#capitalToProfile').value),amount=Number($('#capitalAmount').value);$('#capitalHint').textContent=`Ứng dụng tự ghi hai bút toán "Góp vốn": chi${amount>0?` ${money(amount)}`:''} ở hồ sơ ${state.capital.profileName} và thu${amount>0?` ${money(amount)}`:''} ở hồ sơ ${profile?.profileName||'nhận'}. Hai khoản này không tính vào thu chi, chỉ chuyển tài sản.`}
  async function openCapitalModal(){
    try{state.capital=(await api('/capital/options')).data}catch(error){return toast(error.message,true)}
    const data=state.capital;
    if(data.message)return toast(data.message,true);
    if(!data.from.length||!data.targets.length)return toast(data.targets.length?'Hồ sơ này chưa có tài khoản nào để góp từ.':'Chưa có hồ sơ chung của gia đình để nhận góp vốn.',true);
    $('#capitalIntro').textContent=`Người góp: ${data.contributor} (hồ sơ ${data.profileName}).`;
    $('#capitalFrom').innerHTML=data.from.map(item=>`<option value="${esc(item.id)}">${esc(capitalAccountLabel(item))}</option>`).join('');
    const defaultTarget=data.targets.find(item=>item.common)||data.targets[0];
    $('#capitalToProfile').innerHTML=data.targets.map(item=>`<option value="${esc(item.profileId)}">${esc(item.profileName)}</option>`).join('');$('#capitalToProfile').value=defaultTarget.profileId;$('#capitalToProfile').disabled=data.targets.length===1;
    fillCapitalTargetAccounts();$('#capitalAmount').value='';$('#capitalDate').value=isoDate();$('#capitalNote').value='';updateCapitalHint();
    $('#capitalModal').classList.add('open');
  }
  // Chuyển nội bộ giữa Bích và Quỹ dự trữ: cũng một lần nhập, server ghi hai bút toán "Chuyển nội bộ" (không tính thu chi) ở hai hồ sơ.
  const closeFund=()=>$('#fundModal').classList.remove('open');
  function fillFundTargetAccounts(){const profile=state.fund.targets.find(item=>item.profileId===$('#fundToProfile').value),accounts=profile?.accounts||[];$('#fundToAccount').innerHTML=accounts.length?accounts.map(item=>`<option value="${esc(item.id)}">${esc(capitalAccountLabel(item))}</option>`).join(''):'<option value="">Hồ sơ này chưa có tài khoản nhận được</option>';updateFundHint()}
  function updateFundHint(){const profile=state.fund.targets.find(item=>item.profileId===$('#fundToProfile').value),amount=Number($('#fundAmount').value);$('#fundHint').textContent=`Ứng dụng tự ghi hai bút toán "Chuyển nội bộ": chi${amount>0?` ${money(amount)}`:''} ở hồ sơ ${state.fund.profileName} và thu${amount>0?` ${money(amount)}`:''} ở hồ sơ ${profile?.profileName||'nhận'}. Hai khoản này không tính vào thu chi, chỉ chuyển tiền giữa hai hồ sơ.`}
  async function openFundModal(){
    try{state.fund=(await api('/fund/options')).data}catch(error){return toast(error.message,true)}
    const data=state.fund;
    if(data.message)return toast(data.message,true);
    if(!data.from.length||!data.targets.length)return toast('Hồ sơ này chưa có tài khoản nào để chuyển.',true);
    $('#fundIntro').textContent=data.fundSide?`Chuyển từ hồ sơ ${data.profileName} về hồ sơ cá nhân.`:`Chuyển từ hồ sơ ${data.profileName} sang quỹ riêng. Phía hồ sơ cá nhân chỉ ghi "Chuyển khoản nội bộ", phần ghi chú chỉ nằm ở quỹ riêng.`;
    $('#fundFrom').innerHTML=data.from.map(item=>`<option value="${esc(item.id)}">${esc(capitalAccountLabel(item))}</option>`).join('');
    $('#fundToProfile').innerHTML=data.targets.map(item=>`<option value="${esc(item.profileId)}">${esc(item.profileName)}</option>`).join('');$('#fundToProfile').disabled=data.targets.length===1;
    fillFundTargetAccounts();$('#fundAmount').value='';$('#fundDate').value=isoDate();$('#fundNote').value='';updateFundHint();
    $('#fundModal').classList.add('open');
  }
  // ---- Cân bằng: chuyển nội bộ từ tiểu khoản quỹ dự trữ về tài khoản Bích đang âm, về mức đệm hợp lí thay vì 0.
  // Cùng công thức với server (balanceAmount): toParent = Quỹ dự trữ → tài khoản cha đang âm; toSub = tài khoản cha → tiểu khoản Quỹ dự trữ đang âm. Bên cho không bị kéo xuống âm.
  const balanceAmount=(item,target)=>item.direction==='toParent'?Math.max(0,Math.min(Math.floor(item.subBalance),Math.floor(target-item.parentBalance))):item.direction==='toSub'?Math.max(0,Math.min(Math.floor(item.parentBalance),Math.ceil(target-item.subBalance))):0;
  const balanceSkipText=(item,owner)=>item.parentBalance>=0&&item.subBalance>=0?'Cả hai bên đều không âm nên không cần cân bằng.':item.parentBalance<0&&item.subBalance<0?'Cả hai bên đều âm, không có số dư dương để chuyển.':item.parentBalance<0?'Quỹ riêng không có số dư dương để chuyển.':`${esc(owner)} không có số dư dương để chuyển.`;
  const closeBalance=()=>$('#balanceModal').classList.remove('open');
  function balanceTarget(item){const input=$(`[data-balance-target="${item.subId}"]`);return input?Number(input.value):NaN}
  function updateBalanceResults(){
    const plan=state.balancePlan;let total=0,count=0;
    for(const item of plan.items){
      const box=$(`[data-balance-result="${item.subId}"]`);if(!box)continue;
      const target=balanceTarget(item),amount=Number.isFinite(target)&&target>=0?balanceAmount(item,target):0;
      if(amount>0){total+=amount;count++}
      const toSub=item.direction==='toSub',short=amount>0&&(toSub?item.subBalance+amount<target:item.parentBalance+amount<target);
      box.className=`balance-result${amount>0?' ok':''}`;
      box.innerHTML=amount<=0?'Mức mong muốn không cao hơn số dư hiện tại nên không chuyển.':toSub
        ?`Chuyển <b>${money(amount)}</b> từ ${esc(item.parentName)} sang ${esc(item.subName)}: ${esc(plan.ownerName)} còn <b>${money(item.parentBalance-amount)}</b>, Quỹ riêng còn <b>${money(item.subBalance+amount)}</b>.${short?` ${esc(plan.ownerName)} chỉ có ${money(item.parentBalance)} nên ${esc(item.subName)} vẫn thấp hơn mức mong muốn.`:''}`
        :`Chuyển <b>${money(amount)}</b> từ ${esc(item.subName)} về ${esc(item.parentName)}: ${esc(plan.ownerName)} còn <b>${money(item.parentBalance+amount)}</b>, Quỹ riêng còn <b>${money(item.subBalance-amount)}</b>.${short?` Quỹ riêng chỉ đủ ${money(item.subBalance)} nên ${esc(item.parentName)} vẫn thấp hơn mức mong muốn.`:''}`;
    }
    $('#balanceHint').textContent=count?`Sẽ ghi ${count} lần chuyển nội bộ, tổng ${money(total)}. Mỗi lần gồm hai bút toán ở hai hồ sơ, không tính vào thu chi; tiền thật trong ngân hàng không đổi.`:'';
    $('#saveBalance').disabled=!count;
  }
  function renderBalanceRows(){
    const plan=state.balancePlan;
    $('#balanceList').innerHTML=plan.items.map(item=>{
      const head=`<div class="balance-row"><div class="balance-title"><strong>${esc(item.parentName)}</strong> ⇄ ${esc(item.subName)}</div><div class="balance-now">${esc(plan.ownerName)} <b class="${item.parentBalance<0?'neg':''}">${money(item.parentBalance)}</b> · Quỹ riêng <b class="${item.subBalance<0?'neg':''}">${money(item.subBalance)}</b></div>`;
      if(!item.direction)return `${head}<div class="balance-skip">${balanceSkipText(item,plan.ownerName)}</div></div>`;
      if(item.direction==='toSub')return `${head}<label class="balance-target">Số dư ${esc(item.subName)} mong muốn sau khi cân bằng<div class="amount-input"><input type="number" min="0" step="100000" data-balance-target="${esc(item.subId)}" value="${item.suggestedSubTarget}"><span class="currency">đ</span></div></label><small class="form-hint">${esc(item.subName)} đang âm nên chuyển từ ${esc(item.parentName)} sang để đưa về mức này (mặc định 0). Chỉ chuyển tối đa số dư đang có của ${esc(item.parentName)}.</small><div class="balance-result" data-balance-result="${esc(item.subId)}"></div></div>`;
      return `${head}<label class="balance-target">Số dư ${esc(item.parentName)} mong muốn sau khi cân bằng<div class="amount-input"><input type="number" min="0" step="100000" data-balance-target="${esc(item.subId)}" value="${item.suggestedTarget}"><span class="currency">đ</span></div></label><small class="form-hint">Gợi ý ${money(item.suggestedTarget)}, khoảng nửa tháng chi của ${esc(item.parentName)}: ${plan.months} tháng gần nhất bình quân ${money(item.monthlyOutflow)}/tháng (chi trực tiếp và trả thẻ tín dụng), làm tròn lên 1 triệu. Đủ dùng mà không phải về 0 và Quỹ riêng vẫn giữ phần còn lại.</small><div class="balance-result" data-balance-result="${esc(item.subId)}"></div></div>`;
    }).join('')||'<div class="api-empty">Chưa có tiểu khoản nào. Thêm tiểu khoản ở trang Tài khoản trước.</div>';
    updateBalanceResults();
  }
  async function openBalanceModal(){
    try{state.balancePlan=(await api('/fund/balance-plan')).data}catch(error){return toast(error.message,true)}
    const plan=state.balancePlan;
    if(!plan.enabled)return toast('Chỉ hồ sơ quỹ mới cân bằng được.',true);
    $('#balanceIntro').textContent=`Cân bằng hai chiều cho từng tiểu khoản: bên ${plan.ownerName} âm mà quỹ riêng dương thì chuyển từ quỹ riêng về để ${plan.ownerName} có số dư đệm; Quỹ riêng âm mà ${plan.ownerName} dương thì chuyển từ ${plan.ownerName} sang để Quỹ riêng không âm. Bạn chỉnh mức mong muốn rồi bấm Cân bằng.`;
    renderBalanceRows();$('#balanceModal').classList.add('open');
  }
  $('#openBalance').addEventListener('click',openBalanceModal);$('#closeBalance').addEventListener('click',closeBalance);$('#cancelBalance').addEventListener('click',closeBalance);
  $('#balanceList').addEventListener('input',event=>{if(event.target.matches('[data-balance-target]'))updateBalanceResults()});
  $('#saveBalance').addEventListener('click',async()=>{
    const items=state.balancePlan.items.map(item=>({subId:item.subId,target:balanceTarget(item)})).filter(entry=>Number.isFinite(entry.target)),button=$('#saveBalance');
    if(!items.length)return;
    button.disabled=true;
    try{const result=(await api('/fund/balance',{method:'POST',body:JSON.stringify({items})})).data,done=result.results.filter(item=>item.amount>0);closeBalance();toast(done.length?`Đã cân bằng ${done.length} tiểu khoản, tổng ${money(result.total)}.`:'Không có khoản nào cần chuyển.');invalidateLoaded();await load(true);await reloadActivePanels()}
    catch(error){toast(error.message,true)}finally{button.disabled=false}
  });
  // ---- Thêm tiểu khoản (chỉ hồ sơ quỹ): tạo tài khoản mới có dấu liên kết tới tài khoản cha bên hồ sơ chủ quỹ.
  const closeSubaccount=()=>$('#subaccountModal').classList.remove('open');
  const suggestSubaccountName=()=>{const options=state.subaccount,parent=options?.parents.find(item=>String(item.id)===$('#subaccountParent').value);$('#subaccountName').value=parent?`${parent.name}_${options.suffix}`:''};
  async function openSubaccountModal(){
    try{state.subaccount=(await api('/subaccount/options')).data}catch(error){return toast(error.message,true)}
    const data=state.subaccount;
    if(!data.enabled)return toast('Chỉ hồ sơ quỹ mới thêm được tiểu khoản.',true);
    if(!data.parents.length)return toast(`Hồ sơ ${data.ownerName} chưa có tài khoản nào để làm tài khoản cha.`,true);
    $('#subaccountIntro').textContent=`Tạo tài khoản trong hồ sơ này là một phần của tài khoản bên hồ sơ ${data.ownerName}, ví dụ VIB_quỹ riêng là phần của VIB.`;
    $('#subaccountParent').innerHTML=data.parents.map(item=>`<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('');
    suggestSubaccountName();$('#subaccountModal').classList.add('open');
  }
  $('#openSubaccount').addEventListener('click',openSubaccountModal);$('#closeSubaccount').addEventListener('click',closeSubaccount);$('#cancelSubaccount').addEventListener('click',closeSubaccount);$('#subaccountParent').addEventListener('change',suggestSubaccountName);
  $('#saveSubaccount').addEventListener('click',async()=>{
    const button=$('#saveSubaccount'),parentId=$('#subaccountParent').value,name=$('#subaccountName').value.trim();
    if(!parentId||!name)return toast('Chọn tài khoản cha và nhập tên tiểu khoản.',true);
    button.disabled=true;
    try{await api('/subaccounts',{method:'POST',body:JSON.stringify({parentId,name})});closeSubaccount();toast('Đã tạo tiểu khoản.');invalidateLoaded();await load(true);await reloadActivePanels()}
    catch(error){toast(error.message,true)}finally{button.disabled=false}
  });
  $('#openFund').addEventListener('click',openFundModal);$('#closeFund').addEventListener('click',closeFund);$('#cancelFund').addEventListener('click',closeFund);
  $('#fundToProfile').addEventListener('change',fillFundTargetAccounts);$('#fundAmount').addEventListener('input',updateFundHint);
  $('#saveFund').addEventListener('click',async()=>{
    const button=$('#saveFund'),payload={fromAccountId:$('#fundFrom').value,toProfileId:$('#fundToProfile').value,toAccountId:$('#fundToAccount').value,amount:Number($('#fundAmount').value),date:$('#fundDate').value,description:$('#fundNote').value};
    if(!payload.fromAccountId||!payload.toProfileId||!payload.toAccountId||!(payload.amount>0)||!payload.date)return toast('Chọn tài khoản chuyển, nơi nhận và nhập số tiền.',true);
    button.disabled=true;
    try{const result=(await api('/fund',{method:'POST',body:JSON.stringify(payload)})).data;closeFund();toast(`Đã chuyển ${money(result.amount)}: ${result.from.account} (${result.from.profile}) → ${result.to.account} (${result.to.profile}). Đã ghi hai bút toán Chuyển nội bộ.`);invalidateLoaded();await load(true);await reloadActivePanels()}
    catch(error){toast(error.message,true)}finally{button.disabled=false}
  });
  $('#txnMemberFilter').addEventListener('change',()=>{state.txnPage=1;renderTransactions()});
  $('#openCapital').addEventListener('click',openCapitalModal);$('#closeCapital').addEventListener('click',closeCapital);$('#cancelCapital').addEventListener('click',closeCapital);
  $('#capitalToProfile').addEventListener('change',fillCapitalTargetAccounts);$('#capitalAmount').addEventListener('input',updateCapitalHint);
  $('#saveCapital').addEventListener('click',async()=>{
    const button=$('#saveCapital'),payload={fromAccountId:$('#capitalFrom').value,toProfileId:$('#capitalToProfile').value,toAccountId:$('#capitalToAccount').value,amount:Number($('#capitalAmount').value),date:$('#capitalDate').value,description:$('#capitalNote').value};
    if(!payload.fromAccountId||!payload.toProfileId||!payload.toAccountId||!(payload.amount>0)||!payload.date)return toast('Chọn tài khoản góp, nơi nhận và nhập số tiền.',true);
    button.disabled=true;
    try{const result=(await api('/capital',{method:'POST',body:JSON.stringify(payload)})).data;closeCapital();toast(`Đã góp ${money(result.amount)}: ${result.from.account} (${result.from.profile}) → ${result.to.account} (${result.to.profile}). Đã ghi hai bút toán Góp vốn.`);invalidateLoaded();await load(true);await reloadActivePanels()}
    catch(error){toast(error.message,true)}finally{button.disabled=false}
  });
  $$('.modal-overlay').forEach(o=>o.addEventListener('click',e=>{if(e.target===o){if(o.id==='addTxnModal')resetTransactionEdit();if(o.id==='addProfileModal')$('#profileToken').value='';o.classList.remove('open')}}));
  $$('.w-tab').forEach(t=>t.addEventListener('click',()=>{const p=t.closest('.wallet-panel');$$('.w-tab',p).forEach(x=>x.classList.remove('active'));$$('.w-tab-content',p).forEach(x=>x.classList.remove('active'));t.classList.add('active');$(`#wc-${t.dataset.wtarget}`,p)?.classList.add('active');if(t.dataset.wtarget==='invest'){if(state.investDetailId)showInvestList();loadInvest()}if(t.dataset.wtarget==='insurance'){if(state.insuranceDetailId)showInsuranceList();loadInsurance()}if(t.dataset.wtarget==='cards')loadCards();history.replaceState(null,'',t.dataset.wtarget==='cards'?'#cards':t.dataset.wtarget==='invest'?(state.investDetailId?`#invest-${state.investDetailId}`:'#invest'):t.dataset.wtarget==='insurance'?(state.insuranceDetailId?`#insurance-${state.insuranceDetailId}`:'#insurance'):'#wallet')}));
  $$('.debt-subtab').forEach(t=>t.addEventListener('click',()=>{const p=t.closest('.wallet-panel');$$('.debt-subtab',p).forEach(x=>x.classList.remove('active'));$$('.debt-subtab-content',p).forEach(x=>x.classList.remove('active'));t.classList.add('active');$(`#debt-${t.dataset.debttarget}`,p)?.classList.add('active')}));
  $('#nav-reports').addEventListener('click',()=>openReportView(state.reportView));
  $$('[data-expense-breakdown]').forEach(button=>button.addEventListener('click',()=>{state.expenseBreakdown=button.dataset.expenseBreakdown;if(state.reportView==='expense')renderReportView()}));
  // Chi tiêu theo nhóm: bấm một nhóm mở Ghi chép thu chi với đúng các khoản chi của nhóm đó trong kỳ báo cáo (nhóm gồm nhiều hạng mục nên chia theo hạng mục).
  const openExpenseGroup=event=>{
    const row=event.target.closest('[data-expense-group]');if(!row)return;
    const key=row.dataset.expenseGroup,items=(state.reportExpenseItems||[]).filter(item=>expenseGroupOf(item)===key);
    openReportSelection(`Nhóm ${reportGroupLabel(key)}`,items,generalReportRange(),true);
  };
  $('#reportExpenseGroups').addEventListener('click',openExpenseGroup);
  $('#reportExpenseGroups').addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();openExpenseGroup(event)}});
  // Bảng xếp hạng hạng mục (chi và thu): bấm dòng cha / dòng con để mở Ghi chép thu chi của hạng mục đó trong cùng kỳ báo cáo.
  [['reportExpenseCategories','withdrawal'],['reportIncomeCategories','deposit']].forEach(([id,type])=>{
    const open=event=>{const row=event.target.closest('[data-ranking-category]');if(row)openReportHistory(row.dataset.rankingCategory,row.dataset.rankingSub||'',type)};
    $('#'+id).addEventListener('click',open);
    $('#'+id).addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();open(event)}});
  });
  $$('[data-expense-scope]').forEach(button=>button.addEventListener('click',()=>{if(state.expenseScope===button.dataset.expenseScope)return;state.expenseScope=button.dataset.expenseScope;state.expenseMoreKey=null;if(state.reportView==='expense')renderReportView()}));
  // Bảng bung của phần gộp: bấm một hạng mục mở ghi chép hạng mục đó; "Xem tất cả" mở mọi khoản của phần gộp trong kỳ.
  $('#reportNestedMore').addEventListener('click',event=>{
    if(event.target.closest('[data-report-more-close]')){toggleExpenseMore(state.expenseMoreKey);return}
    const all=event.target.closest('[data-report-more-all]');if(all){const model=state.expenseModel,part=model?.parts.find(item=>item.key===all.dataset.reportMoreAll);if(part)openReportSelection(part.label,model.items.filter(item=>model.keyOf(item)===part.key),generalReportRange(),true);return}
    const member=event.target.closest('[data-report-more-member]');if(member)openExpenseMember(member.dataset.part,member.dataset.reportMoreMember)});
  $('#reportExpenseMonthlyTableToggle').addEventListener('click',event=>{const table=$('#reportExpenseMonthlyTable'),open=table.hidden;table.hidden=!open;event.currentTarget.classList.toggle('active',open);event.currentTarget.setAttribute('aria-expanded',String(open));event.currentTarget.textContent=open?'Ẩn bảng':'Xem bảng'});
  $$('.report-subitem').forEach(item=>item.addEventListener('click',()=>{state.reportView=item.dataset.reportView;$('#nav-reports').click()}));
  // Đặt nhóm thu hồi thủ công (hoặc trở về tự động) cho một khách nợ: lưu ở máy chủ, bút toán dự phòng được cân lại, rồi tải lại báo cáo nợ và chỉ số sức khỏe.
  $('#lendingDebtList').addEventListener('change',async event=>{const select=event.target.closest('[data-debt-level]');if(!select)return;select.disabled=true;$('#healthDebt').innerHTML='<div class="api-empty">Đang tính lại...</div>';try{await api(`/debt-levels/${select.dataset.debtLevel}`,{method:'PUT',body:JSON.stringify({level:select.value==='auto'?null:Number(select.value)})});state.loadedAt.health=0;state.health=null;await loadReportView(true);toast('Đã cập nhật nhóm thu hồi.')}catch(error){toast(error.message,true);await loadReportView(true)}});
  $('#reportNestedLegend').addEventListener('click',event=>{const expand=event.target.closest('[data-report-expand]');if(expand){toggleExpenseMore(expand.dataset.reportExpand);return}const item=event.target.closest('[data-report-category-filter]');if(!item)return;const filter=parseTransactionCategoryValue(item.dataset.reportCategoryFilter);if(filter.category)openReportHistory(filter.category,filter.subcategory)});
  $('#reportPeriod').addEventListener('change',()=>loadReportView());$('#debtPeriod').addEventListener('change',()=>loadDebtReport());$('#refreshReport').addEventListener('click',refreshCurrentReport);
  $('#txnSourceAccount').addEventListener('change',()=>{syncInternalLoanPartnerRow();syncDebtorActionButtons()});
  $('#txnDestinationAccount').addEventListener('change',()=>{syncInternalLoanPartnerRow();syncDebtorActionButtons()});
  ['lendingDebtList','lendingBadList','owingDebtList','lendingDoneList','owingDoneList'].forEach(id=>$('#'+id).addEventListener('click',async event=>{
    const rename=event.target.closest('[data-debt-rename]');
    if(rename){
      const currentName=rename.dataset.name||'',next=prompt('Đổi tên đối tượng:',currentName);
      if(next===null)return;
      const trimmed=next.trim();
      if(!trimmed)return toast('Vui lòng nhập tên.',true);
      if(trimmed===currentName)return;
      rename.disabled=true;
      try{await api(`/debt-accounts/${rename.dataset.debtRename}`,{method:'PUT',body:JSON.stringify({name:trimmed})});invalidateLoaded();await loadDebtReport(true);toast(`Đã đổi tên thành “${trimmed}”.`)}
      catch(error){toast(error.message,true)}finally{rename.disabled=false}
      return;
    }
    const del=event.target.closest('[data-debt-delete]');
    if(del){
      const name=del.dataset.name||'';
      if(!confirm(`Xóa đối tượng “${name}”? Chỉ xóa được khi chưa có giao dịch liên quan.`))return;
      del.disabled=true;
      try{await api(`/debt-accounts/${del.dataset.debtDelete}`,{method:'DELETE'});invalidateLoaded();await loadDebtReport(true);toast(`Đã xóa đối tượng “${name}”.`)}
      catch(error){toast(error.message,true)}finally{del.disabled=false}
      return;
    }
    const history=event.target.closest('[data-debt-history]');if(history){await openAccountHistory(history.dataset.debtHistory);return}
    const action=event.target.closest('[data-debt-action]');if(!action)return;
    state.prefillAccountId=action.dataset.counterparty?`${INTERNAL_PREFIX}${action.dataset.counterparty}`:action.dataset.id;resetTransactionEdit();selectType(action.dataset.debtAction);$('#addTxnModal').classList.add('open');$('#txnAmount').focus();
  }));
  $$('.debt-list-header').forEach(header=>header.addEventListener('click',()=>{const list=header.nextElementSibling;list.classList.toggle('collapsed');const icon=header.querySelector('i');icon.setAttribute('data-lucide',list.classList.contains('collapsed')?'chevron-down':'chevron-up');lucide.createIcons()}));
  const refreshAccounts=()=>{renderAccounts();lucide.createIcons()};
  const handleWalletClick=async event=>{
    const historyLink=event.target.closest('[data-open-account-history]');
    if(historyLink){await openAccountHistory(historyLink.dataset.openAccountHistory);return}
    const openInvest=event.target.closest('[data-open-invest]');if(openInvest){openInvestAccount(openInvest.dataset.openInvest);return}
    const quick=event.target.closest('[data-account-quick]');
    if(quick&&!quick.disabled){resetTransactionEdit();state.prefillAccountId=quick.dataset.id;selectType(quick.dataset.accountQuick);$('#addTxnModal').classList.add('open');$('#txnAmount').focus();return}
    const trigger=event.target.closest('[data-account-menu]');
    if(trigger){event.stopPropagation();const menu=trigger.closest('.account-action-menu');$$('.account-action-menu.open').forEach(item=>{if(item!==menu)item.classList.remove('open')});menu.classList.toggle('open');return}
    const action=event.target.closest('[data-account-action]');if(!action)return;event.stopPropagation();const {id,name}=action.dataset;action.disabled=true;
    try{
      if(action.dataset.accountAction==='edit'){const account=[...state.assets,...state.debts].find(item=>item.id===id);if(!account)throw new Error('Không tìm thấy tài khoản.');openEditAccount(account);action.disabled=false;action.closest('.account-action-menu').classList.remove('open');return}
      if(action.dataset.accountAction==='toggle'){const active=action.dataset.active==='true';if(!confirm(`${active?'Ngừng hoạt động':'Kích hoạt lại'} tài khoản “${name}”? Giao dịch cũ vẫn được giữ lại.`)){action.disabled=false;return}await api(`/accounts/${id}`,{method:'PUT',body:JSON.stringify({active:!active})});toast(active?'Đã ngừng hoạt động tài khoản.':'Đã kích hoạt lại tài khoản.');}
      if(action.dataset.accountAction==='delete'){if(!confirm(`Xóa vĩnh viễn tài khoản “${name}”? Thao tác này không thể hoàn tác và có thể ảnh hưởng các giao dịch liên quan.`)){action.disabled=false;return}await api(`/accounts/${id}`,{method:'DELETE'});toast('Đã xóa tài khoản.');}
      invalidateLoaded();await load(true);await reloadActivePanels();
    }catch(error){toast(error.message,true);action.disabled=false}
  };
  $('#walletTableBody').addEventListener('click',handleWalletClick);$('#otherTableBody').addEventListener('click',handleWalletClick);
  document.addEventListener('click',()=>{$$('.account-action-menu.open').forEach(menu=>menu.classList.remove('open'));$('#profileMenu').classList.remove('open')});
  const closeAddAccount=()=>$('#addAccountModal')?.classList.remove('open');
  $('#openAddAccount')?.addEventListener('click',()=>{
    $('#addAccountName').value='';
    $('#addAccountRole').value='defaultAsset';
    $('#addAccountBalance').value='0';
    $('#addAccountDate').value=isoDate();
    $('#addAccountNotes').value='';
    $('#addAccountNetWorth').checked=true;
    $('#addAccountModal').classList.add('open');
    $('#addAccountName').focus();
  });
  $('#closeAddAccount')?.addEventListener('click',closeAddAccount);
  $('#cancelAddAccount')?.addEventListener('click',closeAddAccount);
  $('#saveAddAccount')?.addEventListener('click',async()=>{
    const name=$('#addAccountName').value.trim(),button=$('#saveAddAccount');
    const openingBalance=Number($('#addAccountBalance').value||0);
    if(!name)return toast('Vui lòng nhập tên tài khoản.',true);
    if(!Number.isFinite(openingBalance))return toast('Số dư ban đầu không hợp lệ.',true);
    button.disabled=true;
    try{
      await api('/asset-accounts',{method:'POST',body:JSON.stringify({name,accountRole:$('#addAccountRole').value,openingBalance,openingDate:$('#addAccountDate').value||isoDate(),notes:$('#addAccountNotes').value.trim(),includeNetWorth:$('#addAccountNetWorth').checked})});
      closeAddAccount();
      toast(`Đã tạo tài khoản “${name}” trong Firefly.`);
      invalidateLoaded();await load(true);await reloadActivePanels();
    }catch(error){toast(error.message,true)}finally{button.disabled=false}
  });
  // Hộp "Chỉnh tài khoản" dùng chung cho danh sách tài khoản và menu của tài khoản đầu tư.
  function openEditAccount(account){state.editingAccountId=account.id;$('#editAccountName').value=account.name;$('#editAccountType').value=account.typeLabel;$('#editAccountActive').value=String(account.active);$('#editAccountNetWorth').checked=account.includeNetWorth;loadEditAccountParent(account);$('#editAccountModal').classList.add('open')}
  async function loadEditAccountParent(account){
    const row=$('#editAccountParentRow'),select=$('#editAccountParent');select.dataset.ready='';row.hidden=!document.body.classList.contains('profile-fund');if(row.hidden)return;
    select.innerHTML='<option value="">Không (tài khoản độc lập)</option>';select.disabled=true;
    try{const data=(await api('/subaccount/options')).data;if(state.editingAccountId!==account.id)return;select.innerHTML='<option value="">Không (tài khoản độc lập)</option>'+data.parents.map(item=>`<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('');select.value=account.subOf||'';select.dataset.ready='1'}
    catch(error){toast(error.message,true)}finally{select.disabled=false}
  }
  const closeEditAccount=()=>{state.editingAccountId=null;$('#editAccountModal').classList.remove('open')};$('#closeEditAccount').addEventListener('click',closeEditAccount);$('#cancelEditAccount').addEventListener('click',closeEditAccount);$('#saveEditAccount').addEventListener('click',async()=>{const id=state.editingAccountId,name=$('#editAccountName').value.trim(),button=$('#saveEditAccount');if(!id||!name)return toast('Tên tài khoản không được để trống.',true);button.disabled=true;try{await api(`/accounts/${id}`,{method:'PUT',body:JSON.stringify({name,active:$('#editAccountActive').value==='true',includeNetWorth:$('#editAccountNetWorth').checked,...($('#editAccountParent').dataset.ready==='1'?{parentId:$('#editAccountParent').value}:{})})});closeEditAccount();toast('Đã cập nhật tài khoản trong Firefly.');invalidateLoaded();await load(true);await reloadActivePanels()}catch(error){toast(error.message,true)}finally{button.disabled=false}});
  $('.accounts-card .account-list').addEventListener('click',event=>{const row=event.target.closest('[data-open-dashboard-history]');if(row)openAccountHistory(row.dataset.openDashboardHistory)});
  $('#walletSearch').addEventListener('input',()=>{state.accountPage=1;refreshAccounts()}); $('#walletTypeFilter').addEventListener('change',()=>{state.accountPage=1;refreshAccounts()});
  $('#walletViewTabs').addEventListener('click',event=>{const tab=event.target.closest('[data-wallet-view]');if(!tab||tab.dataset.walletView===state.walletView)return;state.walletView=tab.dataset.walletView;state.accountPage=1;refreshAccounts()});
  $('#walletPageSize').addEventListener('change',e=>{state.accountPageSize=Number(e.target.value);state.accountPage=1;refreshAccounts()}); $('#walletFirstPage').addEventListener('click',()=>{state.accountPage=1;refreshAccounts()}); $('#walletPrevPage').addEventListener('click',()=>{state.accountPage--;refreshAccounts()}); $('#walletNextPage').addEventListener('click',()=>{state.accountPage++;refreshAccounts()}); $('#walletLastPage').addEventListener('click',()=>{state.accountPage=Math.ceil(state.assets.length/state.accountPageSize);refreshAccounts()});
  $$('.chart-btn').forEach(button=>button.addEventListener('click',()=>{state.chartMonths=Number(button.dataset.months);$$('.chart-btn').forEach(item=>item.classList.toggle('active',item===button));drawChart()}));
  $('#txnTableBody').addEventListener('click',async event=>{const button=event.target.closest('[data-txn-action]');if(!button)return;const transaction=[...(state.searchResults||[]),...state.txns].find(item=>String(item.id)===button.dataset.id&&String(item.journalId)===button.dataset.journal);if(!transaction)return toast('Không tìm thấy giao dịch.',true);if(button.dataset.txnAction==='clone'){await ensureCategories();return fillTransactionForm(transaction,false)}if(button.dataset.txnAction==='edit'){await ensureCategories();return fillTransactionForm(transaction,true)}if(button.dataset.txnAction==='delete'){if(!confirm(`Xóa giao dịch “${transaction.description}” (${money(transaction.amount)})? Thao tác này không thể hoàn tác.`))return;button.disabled=true;try{await api(`/transactions/${transaction.id}`,{method:'DELETE'});toast('Đã xóa giao dịch.');invalidateLoaded();state.budgetOptions=null;await load(true);await reloadActivePanels()}catch(error){toast(error.message,true);button.disabled=false}}});
  $('#txnInvestNote').addEventListener('click',event=>{const button=event.target.closest('[data-invest-open]');if(button)openInvestAccount(button.dataset.investOpen)});
  $('#txnSearch').addEventListener('input',()=>{clearTimeout(state.searchTimer);const query=$('#txnSearch').value.trim();state.txnPage=1;syncTransactionHash();if(query.length<2){clearSearch();return}state.searchTimer=setTimeout(()=>runSearch(1),400)});$('#txnSearch').addEventListener('keydown',event=>{if(event.key==='Enter'){clearTimeout(state.searchTimer);runSearch(1)}if(event.key==='Escape'){$('#txnSearch').value='';clearSearch();syncTransactionHash()}});$('#txnSearchClear').addEventListener('click',()=>{$('#txnSearch').value='';clearSearch();syncTransactionHash()});$('#txnSearchPrev').addEventListener('click',()=>{if(state.searchMeta&&state.searchMeta.page>1)runSearch(state.searchMeta.page-1)});$('#txnSearchNext').addEventListener('click',()=>{if(state.searchMeta&&state.searchMeta.page<state.searchMeta.pages)runSearch(state.searchMeta.page+1)});$('#txnPeriod').addEventListener('change',async()=>{await loadHistory();syncTransactionHash()});$('#txnAccountFilter').addEventListener('change',async()=>{await loadHistory();syncTransactionHash()});$('#txnTypeFilter').addEventListener('change',()=>{state.txnPage=1;renderTransactions();syncTransactionHash();lucide.createIcons()});$('#txnCategoryFilter').addEventListener('change',()=>{state.txnPage=1;renderTransactions();syncTransactionHash();lucide.createIcons()});$('#txnPageSize').addEventListener('change',e=>{state.txnPageSize=Number(e.target.value);state.txnPage=1;renderTransactions();lucide.createIcons()});$('#txnFirstPage').addEventListener('click',()=>{state.txnPage=1;renderTransactions();lucide.createIcons()});$('#txnPrevPage').addEventListener('click',()=>{state.txnPage--;renderTransactions();lucide.createIcons()});$('#txnNextPage').addEventListener('click',()=>{state.txnPage++;renderTransactions();lucide.createIcons()});$('#txnLastPage').addEventListener('click',()=>{state.txnPage=Math.ceil(state.txns.length/state.txnPageSize);renderTransactions();lucide.createIcons()});$$('[data-refresh-page]').forEach(button=>button.addEventListener('click',async()=>{button.disabled=true;button.classList.add('loading');try{await api('/refresh',{method:'POST'});invalidateLoaded();await load(true);toast('Đã làm mới dữ liệu.')}catch(error){toast(error.message,true)}finally{button.disabled=false;button.classList.remove('loading')}}));
  $('#txnNewDebtorOpen').addEventListener('click',openNewDebtor);
  $('#txnDebtorEdit').addEventListener('click',openRenameDebtor);
  $('#txnDebtorDelete').addEventListener('click',deleteSelectedDebtor);
  $('#txnNewDebtorCancel').addEventListener('click',()=>{resetNewDebtor();$('#txnNewDebtorOpen').focus()});
  $('#txnNewDebtorSave').addEventListener('click',saveDebtor);
  // Enter lưu tên khoản nợ (không lưu ghi chép); bỏ qua Enter khi bộ gõ tiếng Việt còn đang kết hợp ký tự.
  $('#txnNewDebtorName').addEventListener('keydown',event=>{if(event.isComposing||event.keyCode===229)return;if(event.key==='Enter'){event.preventDefault();saveDebtor()}else if(event.key==='Escape'){event.stopPropagation();resetNewDebtor();$('#txnNewDebtorOpen').focus()}});
  $('#txnMoreDetail').addEventListener('click',()=>{const open=$('#txnAdvanced').hidden;setAdvancedOpen(open);if(open&&state.type==='expense'){ensureBudgetOptions();ensureBillOptions()}});
  $('#budgetMonth').addEventListener('change',loadBudgets);
  // Tài khoản trả/nhận tiền: tài khoản thanh khoản đang hoạt động; hạng mục theo loại thu/chi.
  function fillBillAccountFields(rule){
    const direction=$('#billDirection').value,type=direction==='income'?'income':'expense',accounts=state.assets.filter(item=>item.active&&isLiquidAccount(item)),selectedCategory=rule?.category??$('#billCategory').value;
    // Giống form Thêm ghi chép: bỏ hạng mục chuyển vốn/nội bộ và vay/nợ, xếp hạng mục hay dùng lên đầu (hạng mục đang chọn của hóa đơn cũ vẫn giữ lại).
    const categories=state.categories.filter(item=>item.types?.includes(type)&&(!item.capital||item.name===selectedCategory)&&(!item.debt||item.name===selectedCategory)&&(item.valid!==false||item.name===selectedCategory)).sort((a,b)=>(b.usage?.[type]||0)-(a.usage?.[type]||0)||a.name.localeCompare(b.name,'vi'));
    $('#billAccountLabel').textContent=direction==='income'?'Nhận vào tài khoản':direction==='invest'?'Chuyển từ tài khoản':'Trả từ tài khoản';
    // Chuyển vào tài khoản đầu tư là chuyển khoản nên không có hạng mục; chỉ chứng khoán và bất động sản (vàng, ngoại tệ cần số lượng và giá nên ghi tay).
    const targets=state.assets.filter(item=>item.active&&['securities','realEstate'].includes(item.group)),currentTarget=rule?.targetId??$('#billTarget').value;
    $('#billTargetRow').hidden=direction!=='invest';$('#billCategoryRow').hidden=direction==='invest';$('#billCategoryChips').hidden=direction==='invest';
    $('#billTarget').innerHTML='<option value="">Chọn tài khoản đầu tư</option>'+targets.map(item=>`<option value="${item.id}">${esc(item.name)} (${money(item.balance)})</option>`).join('');
    if(currentTarget&&targets.some(item=>String(item.id)===String(currentTarget)))$('#billTarget').value=String(currentTarget);
    const currentAccount=rule?.accountId??$('#billAccount').value,currentCategory=rule?.category??$('#billCategory').value;
    $('#billAccount').innerHTML='<option value="">Chọn tài khoản</option>'+accounts.map(item=>`<option value="${item.id}">${esc(item.name)} (${money(item.balance)})</option>`).join('');
    $('#billCategory').innerHTML='<option value="">Không chọn hạng mục</option>'+categories.map(item=>`<option value="${esc(item.name)}">${esc(item.name)}</option>`).join('');
    if(currentAccount&&accounts.some(item=>String(item.id)===String(currentAccount)))$('#billAccount').value=String(currentAccount);
    if(currentCategory&&categories.some(item=>item.name===currentCategory))$('#billCategory').value=currentCategory;
    $('#billCategoryChips').innerHTML=categories.filter(item=>!item.capital&&(item.usage?.[type]||0)>0).slice(0,8).map(item=>`<button type="button" data-bill-category="${esc(item.name)}" title="Đã dùng ${item.usage[type]} lần">${categoryIcon(item.name)} ${esc(item.name)}</button>`).join('');
    syncBillCategoryChips();lucide.createIcons();
    fillBillSubcategories(rule?.subcategory??'');
  }
  const syncBillCategoryChips=()=>$$('[data-bill-category]',$('#billCategoryChips')).forEach(button=>button.classList.toggle('active',button.dataset.billCategory===$('#billCategory').value));
  $('#billCategoryChips').addEventListener('click',event=>{const button=event.target.closest('[data-bill-category]');if(!button)return;$('#billCategory').value=button.dataset.billCategory;syncBillCategoryChips();fillBillSubcategories()});
  // Hạng mục con theo hạng mục cha (cùng danh mục với form ghi chép).
  function fillBillSubcategories(selected=''){
    const children=taxonomyChildren($('#billCategory').value),select=$('#billSubcategory');
    select.disabled=!children.length;
    select.innerHTML=children.length?'<option value="">Không chọn hạng mục con</option>'+children.map(item=>`<option value="${esc(item.name)}">${esc(item.name)}</option>`).join(''):'<option value="">Không có hạng mục con</option>';
    if(selected&&children.some(item=>item.name===selected))select.value=selected;
  }
  const openBillModal=async bill=>{state.editingBillId=bill?.id||null;$('#billModalTitle').textContent=bill?'Chỉnh sửa hóa đơn định kỳ':'Thêm hóa đơn định kỳ';
    const rule=bill?.rule||null,amount=bill?(rule?.amount||(bill.amountMin===bill.amountMax?bill.amountMin:Math.round((bill.amountMin+bill.amountMax)/2))):'';
    $('#billName').value=bill?.name||'';$('#billAmount').value=amount;$('#billDate').value=bill?.date||isoDate();$('#billRepeat').value=bill?.repeatFreq||'monthly';
    $('#billSkip').value=bill?.skip??0;$('#billActive').value=String(bill?bill.active:true);$('#billNotes').value=bill?.notes||'';
    $('#billDirection').value=rule?.direction||'expense';$('#billAuto').checked=bill?Boolean(rule?.auto):true;
    $('#billAccount').innerHTML='<option value="">Đang tải...</option>';$('#billCategory').innerHTML='';
    $('#addBillModal').classList.add('open');$('#billName').focus();
    try{if(!state.assets.length)state.assets=(await api('/accounts?type=asset')).data;await ensureCategories();fillBillAccountFields(rule)}catch(error){toast(`Không tải được danh sách tài khoản: ${error.message}`,true)}};
  $('#billDirection').addEventListener('change',()=>fillBillAccountFields(null));
  $('#billCategory').addEventListener('change',()=>{syncBillCategoryChips();fillBillSubcategories()});
  $('#runBillsNow').addEventListener('click',async()=>{const button=$('#runBillsNow');button.disabled=true;try{const result=await api('/bills/run',{method:'POST',body:'{}'});const posted=result.data.posted;toast(posted.length?`Đã ghi ${posted.length} kỳ đến hạn: ${posted.map(item=>`${item.bill} (${formatDay(item.due)})`).join(', ')}.`:'Không có kỳ nào đến hạn cần ghi.');invalidateLoaded();await loadBills()}catch(error){toast(error.message,true)}finally{button.disabled=false}});
  const closeBillModal=()=>{state.editingBillId=null;$('#addBillModal').classList.remove('open')};
  $('#openAddBill').addEventListener('click',()=>openBillModal(null));
  $('#closeAddBill').addEventListener('click',closeBillModal);$('#cancelAddBill').addEventListener('click',closeBillModal);
  $('#billMonth').addEventListener('change',loadBills);
  $('#saveBill').addEventListener('click',async()=>{
    const button=$('#saveBill'),editingId=state.editingBillId;
    const payload={name:$('#billName').value.trim(),amountMin:Number($('#billAmount').value),amountMax:Number($('#billAmount').value),date:$('#billDate').value,repeatFreq:$('#billRepeat').value,skip:Number($('#billSkip').value)||0,active:$('#billActive').value==='true',notes:$('#billNotes').value.trim(),rule:{auto:$('#billAuto').checked,direction:$('#billDirection').value,accountId:$('#billAccount').value,targetId:$('#billTarget').value,category:$('#billCategory').value,subcategory:$('#billSubcategory').value,amount:0}};
    if(!payload.name)return toast('Vui lòng nhập tên hóa đơn.',true);
    if(!(payload.amountMin>0))return toast('Số tiền mỗi kỳ phải lớn hơn 0.',true);
    if(!payload.date)return toast('Vui lòng chọn ngày đến hạn.',true);
    if(!payload.rule.accountId)return toast(payload.rule.direction==='income'?'Vui lòng chọn tài khoản nhận tiền.':payload.rule.direction==='invest'?'Vui lòng chọn tài khoản nguồn.':'Vui lòng chọn tài khoản trả tiền.',true);
    if(payload.rule.direction==='invest'&&!payload.rule.targetId)return toast('Vui lòng chọn tài khoản đầu tư nhận tiền.',true);
    button.disabled=true;
    try{await api(editingId?`/bills/${editingId}`:'/bills',{method:editingId?'PUT':'POST',body:JSON.stringify(payload)});toast(editingId?'Đã cập nhật hóa đơn.':'Đã thêm hóa đơn.');closeBillModal();state.billOptions=null;await loadBills()}
    catch(error){toast(error.message,true)}finally{button.disabled=false}});
  $('#billList').addEventListener('click',async event=>{
    const action=event.target.closest('[data-bill-action]');if(!action)return;
    const bill=state.bills.find(item=>String(item.id)===action.dataset.id);if(!bill)return;
    if(action.dataset.billAction==='edit')return openBillModal(bill);
    if(action.dataset.billAction==='pay')return openBillPay(bill);
    if(action.dataset.billAction==='delete'){
      if(!confirm(`Xóa hóa đơn định kỳ “${bill.name}”? Các giao dịch đã ghi vẫn được giữ lại.`))return;
      action.disabled=true;
      try{await api(`/bills/${bill.id}`,{method:'DELETE'});toast('Đã xóa hóa đơn.');state.billOptions=null;await loadBills()}catch(error){toast(error.message,true);action.disabled=false}
    }
  });
  // --- Cố vấn tài chính ---
  // Giao diện chỉ gửi chữ lên /api/advisor/chat; việc đọc dữ liệu và phân quyền do server làm bằng phiên đăng nhập của người dùng.
  // Cuộc trò chuyện đang mở giữ trong sessionStorage của tab (theo tài khoản + hồ sơ đang xem) để tải lại trang không mất; xóa khi đăng xuất.
  // Bản lưu lâu dài nằm trên server theo tài khoản (nút Lịch sử): chỉ câu hỏi + câu trả lời cuối, mở lại được ở mọi thiết bị, xóa được từng cuộc hoặc toàn bộ.
  const ADVISOR_SUGGESTIONS=['Tình hình tài chính của mình hiện giờ ra sao?','Tháng này mình chi tiêu có đang quá tay không?','Quỹ khẩn cấp của mình đủ mấy tháng?','Nên ưu tiên trả nợ hay tiết kiệm trước?','Các mục tiêu có kịp hạn không, tháng này cần góp bao nhiêu?','30 ngày tới có khoản nào đến hạn, tiền có đủ không?','Bảo hiểm của mình có hợp lý không?'];
  const advisor={status:null,thread:[],busy:false,controller:null,titles:{},files:[],pendingFile:null,conversationId:null,history:[]};
  const advisorKey=()=>`advisor:${state.session?.email||''}:${state.currentProfileId||''}`;
  const advisorSave=()=>{try{sessionStorage.setItem(advisorKey(),JSON.stringify({thread:advisor.thread.slice(-20),files:advisor.files,conversationId:advisor.conversationId}))}catch{}};
  function advisorRestore(){try{const raw=JSON.parse(sessionStorage.getItem(advisorKey())||'{}'),list=Array.isArray(raw)?raw:raw.thread;advisor.thread=Array.isArray(list)?list.filter(item=>item&&(item.role==='user'||item.role==='assistant')&&typeof item.content==='string'):[];advisor.files=Array.isArray(raw.files)?raw.files.filter(file=>file&&/^[0-9a-f]{16}$/.test(file.id)):[];advisor.conversationId=/^[0-9a-f]{16}$/.test(String(raw.conversationId||''))?raw.conversationId:null}catch{advisor.thread=[];advisor.files=[];advisor.conversationId=null}}
  function advisorForget(){try{Object.keys(sessionStorage).filter(key=>key.startsWith('advisor:')).forEach(key=>sessionStorage.removeItem(key))}catch{}}
  const advisorInline=text=>esc(text).replace(/`([^`]+)`/g,'<code>$1</code>').replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>').replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?![*\w])/g,'$1<em>$2</em>');
  // Markdown rút gọn (đoạn, tiêu đề, danh sách, bảng, đậm, mã): luôn thoát HTML trước nên nội dung từ model không chèn được thẻ.
  function advisorMarkdown(source){
    const lines=String(source||'').replace(/\r/g,'').split('\n'),out=[];let list=null,table=null,para=[];
    const cells=row=>row.trim().replace(/^\||\|$/g,'').split('|').map(cell=>cell.trim());
    const flush=()=>{
      if(para.length){out.push(`<p>${para.map(advisorInline).join('<br>')}</p>`);para=[]}
      if(list){out.push(`<${list.tag}>${list.items.map(item=>`<li>${advisorInline(item)}</li>`).join('')}</${list.tag}>`);list=null}
      if(table){
        const rows=table.map(cells),body=rows.filter(row=>!row.every(cell=>/^:?-{2,}:?$/.test(cell))),[head,...rest]=body;
        out.push(`<div class="advisor-table"><table><thead><tr>${head.map(cell=>`<th>${advisorInline(cell)}</th>`).join('')}</tr></thead><tbody>${rest.map(row=>`<tr>${row.map(cell=>`<td>${advisorInline(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);table=null;
      }
    };
    for(const line of lines){
      const heading=line.match(/^\s{0,3}#{1,4}\s+(.*)$/),bullet=line.match(/^\s*[-*•]\s+(.*)$/),ordered=line.match(/^\s*\d+[.)]\s+(.*)$/);
      if(/^\s*\|/.test(line)){if(!table){flush();table=[]}table.push(line);continue}
      if(heading){flush();out.push(`<h4>${advisorInline(heading[1])}</h4>`)}
      else if(bullet||ordered){const tag=bullet?'ul':'ol';if(!list||list.tag!==tag){flush();list={tag,items:[]}}list.items.push((bullet||ordered)[1])}
      else if(!line.trim())flush();
      else{if(list||table)flush();para.push(line.trim())}
    }
    flush();return out.join('');
  }
  function advisorScrollEnd(){const box=$('#advisorThread');box.scrollTop=box.scrollHeight}
  // Chip phạm vi: trên điện thoại chỉ hiện tên hồ sơ (bỏ chữ "Đang đọc:") để hàng tiêu đề đủ chỗ cho 2 nút mà không xuống dòng.
  const advisorScopeLabel=name=>{$('#advisorScope').innerHTML=name?`<span class="advisor-scope-pre">Đang đọc:&nbsp;</span><span class="advisor-scope-name">${esc(name)}</span>`:''};
  const advisorMetaNode=scope=>{const meta=document.createElement('div');meta.className='advisor-meta';meta.textContent=`Dựa trên số liệu: ${scope}`;return meta};
  const advisorAttachedNode=names=>{const line=document.createElement('div');line.className='advisor-attached';line.textContent=`📎 ${names.join(', ')}`;return line};
  function advisorNode(role){const node=document.createElement('div');node.className=`advisor-msg ${role}`;node.innerHTML=role==='assistant'?'<div class="advisor-steps"></div><div class="advisor-body"></div>':'<div class="advisor-body"></div>';$('#advisorThread').appendChild(node);return node}
  function advisorStep(node,label,kind=''){const item=document.createElement('div');item.className=`advisor-step running ${kind}`;item.innerHTML=`<span class="advisor-dot"></span><span>${esc(label)}</span>`;$('.advisor-steps',node).appendChild(item);return item}
  const advisorSettle=(node,only)=>$$('.advisor-step.running',node).filter(item=>!only||item.classList.contains(only)).forEach(item=>item.classList.replace('running','done'));
  function renderAdvisorThread(){
    const box=$('#advisorThread');box.innerHTML='';
    if(!advisor.thread.length&&advisor.status?.enabled)box.innerHTML='<div class="advisor-intro"><i data-lucide="sparkles"></i><strong>Hỏi mình về tiền của bạn</strong><span>Thu chi, tài sản, nợ và thẻ, bảo hiểm, kế hoạch tiết kiệm. Mình chỉ đọc số liệu của hồ sơ bạn đang xem và luôn nói rõ số liệu lấy từ đâu.</span></div>';
    for(const message of advisor.thread){const node=advisorNode(message.role),body=$('.advisor-body',node);if(message.role==='assistant'){body.innerHTML=advisorMarkdown(message.content);for(const proposal of message.proposals||[])node.appendChild(advisorProposalNode(proposal,message));if(message.scope)node.appendChild(advisorMetaNode(message.scope))}else{body.textContent=message.content;if(message.files?.length)node.appendChild(advisorAttachedNode(message.files))}}
    $('#advisorSuggest').innerHTML=advisor.thread.length||!advisor.status?.enabled?'':ADVISOR_SUGGESTIONS.map(text=>`<button type="button" class="advisor-chip" data-advisor-q="${esc(text)}">${esc(text)}</button>`).join('');
    if(!advisor.thread.length)lucide.createIcons();
    advisorScrollEnd();
  }
  function advisorBusy(busy){advisor.busy=busy;$('#advisorSend').disabled=busy;$('#advisorSend').hidden=busy;$('#advisorStop').hidden=!busy;$('#advisorInput').disabled=busy;$('#advisorReset').disabled=busy;$('#advisorHistoryBtn').disabled=busy;if(!busy&&matchMedia('(pointer:fine)').matches)$('#advisorInput').focus({preventScroll:true})}
  async function advisorAsk(question){
    question=String(question||'').trim();
    if(advisor.busy||!question||!advisor.status?.enabled)return;
    const fileNames=advisor.files.map(file=>file.name);
    advisor.thread.push({role:'user',content:question,...(fileNames.length?{files:fileNames}:{})});advisorSave();
    $('#advisorSuggest').innerHTML='';const userNode=advisorNode('user');userNode.querySelector('.advisor-body').textContent=question;if(fileNames.length)userNode.appendChild(advisorAttachedNode(fileNames));
    const node=advisorNode('assistant'),body=$('.advisor-body',node);
    body.innerHTML='<span class="advisor-typing"><i></i><i></i><i></i></span>';advisorScrollEnd();
    advisorBusy(true);advisor.controller=new AbortController();
    let live='',finalText=null,failure='',scope='',aborted=false,frame=0,proposals=[];
    const paint=()=>{frame=0;body.innerHTML=advisorMarkdown(live);advisorScrollEnd()};
    const handle=event=>{
      if(event.type==='start'){scope=event.scope||'';advisorScopeLabel(scope)}
      else if(event.type==='route'&&event.ran?.length){const step=advisorStep(node,`Đã chọn chuyên gia: ${event.ran.map(key=>advisor.status.specialists?.find(item=>item.key===key)?.title||key).join(' + ')}`,'route');step.classList.replace('running','done')}
      else if(event.type==='agent_start'){advisor.titles[event.agent]=event.title;advisorStep(node,`Chuyên gia ${event.title}`,`agent a-${event.agent}`);advisorScrollEnd()}
      else if(event.type==='agent_done'){$$(`.a-${event.agent}`,node).forEach(item=>item.classList.replace('running','done'));$$(`.t-${event.agent}`,node).forEach(item=>item.classList.replace('running','done'))}
      else if(event.type==='tools'){advisorSettle(node,`t-${event.agent}`);if(event.agent==='orchestrator'){live='';body.innerHTML='<span class="advisor-typing"><i></i><i></i><i></i></span>'}for(const call of event.calls)advisorStep(node,call.label,`tool t-${event.agent}`);advisorScrollEnd()}
      else if(event.type==='delta'){live+=event.text;if(!frame)frame=requestAnimationFrame(paint)}
      else if(event.type==='done'){finalText=event.text||'';scope=event.scope||scope;proposals=event.proposals||[];if(event.conversation?.id)advisor.conversationId=event.conversation.id}
      else if(event.type==='error')failure=event.message||'Cố vấn gặp lỗi.';
    };
    try{
      const response=await fetch('/api/advisor/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({messages:advisor.thread.slice(-19).map(item=>({role:item.role,content:item.content})),attachments:advisor.files.map(file=>file.id),conversationId:advisor.conversationId}),signal:advisor.controller.signal});
      if(!response.ok){const data=await response.json().catch(()=>({}));if(response.status===401&&data.code==='unauthenticated'){location.reload();return}throw new Error(data.message||`Lỗi ${response.status}`)}
      const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
      for(;;){
        const {value,done}=await reader.read();if(done)break;
        buffer+=decoder.decode(value,{stream:true});
        for(let index=buffer.indexOf('\n');index>=0;index=buffer.indexOf('\n')){const line=buffer.slice(0,index).trim();buffer=buffer.slice(index+1);if(line){try{handle(JSON.parse(line))}catch{}}}
      }
    }catch(error){if(error.name==='AbortError')aborted=true;else failure=error.message||'Không kết nối được tới cố vấn.'}
    cancelAnimationFrame(frame);advisorSettle(node);
    if(finalText!==null&&!failure){
      body.innerHTML=advisorMarkdown(finalText);const saved={role:'assistant',content:finalText,proposals,resolved:[],...(scope?{scope}:{})};advisor.thread.push(saved);advisorSave();for(const proposal of proposals)node.appendChild(advisorProposalNode(proposal,saved));
      if(scope)node.appendChild(advisorMetaNode(scope));
    }else if(aborted)body.innerHTML='<p class="advisor-note">Đã dừng.</p>';
    else body.innerHTML=`<p class="advisor-error">${esc(failure||'Cố vấn không trả lời được. Hãy thử lại.')}</p>`;
    advisorBusy(false);advisorScrollEnd();
  }
  // --- Tài liệu đính kèm (PDF/ảnh/CSV, PDF có mật khẩu): gửi lên server đọc chữ, chỉ giữ trong bộ nhớ vài giờ ---
  const advisorBase64=file=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]||'');reader.onerror=()=>reject(new Error('Không đọc được tệp.'));reader.readAsDataURL(file)});
  function renderAdvisorFiles(){
    const box=$('#advisorFiles');box.hidden=!advisor.files.length;
    box.innerHTML=advisor.files.map(file=>`<span class="advisor-file" title="${esc(file.name)}"><i data-lucide="${file.kind==='image'?'image':'file-text'}"></i><span>${esc(file.name)}</span><small>${file.pages>1?`${file.pages} trang`:''}${file.truncated?' · đã cắt bớt':''}</small><button type="button" data-advisor-file-remove="${esc(file.id)}" aria-label="Gỡ tài liệu">×</button></span>`).join('');
    lucide.createIcons();
  }
  async function advisorUpload(file,password=''){
    if(!file)return;
    if(file.size>12*1024*1024)return toast('Tệp quá lớn (tối đa 12 MB).',true);
    if(advisor.files.length>=3)return toast('Tối đa 3 tài liệu mỗi cuộc trò chuyện. Hãy gỡ bớt.',true);
    $('#advisorAttach').disabled=true;
    try{
      const response=await fetch('/api/advisor/attachments',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:file.name,data:await advisorBase64(file),password})}),data=await response.json().catch(()=>({}));
      if(response.status===401&&data.code==='unauthenticated'){location.reload();return}
      if(['password_required','wrong_password'].includes(data.code)){advisor.pendingFile=file;$('#advisorPasswordForm').hidden=false;$('#advisorPassword').value='';$('#advisorPassword').placeholder=data.code==='wrong_password'?'Mật khẩu chưa đúng, nhập lại':'Mật khẩu của file PDF';$('#advisorPassword').focus();if(data.code==='wrong_password')toast(data.message,true);return}
      if(!response.ok)throw new Error(data.message||`Lỗi ${response.status}`);
      advisor.pendingFile=null;$('#advisorPasswordForm').hidden=true;$('#advisorPassword').value='';
      advisor.files.push(data.data);advisorSave();renderAdvisorFiles();
      if(data.data.truncated)toast('Tài liệu dài hơn giới hạn đọc nên đã bị cắt bớt phần cuối.',true);
    }catch(error){toast(error.message,true)}
    finally{$('#advisorAttach').disabled=false;$('#advisorFile').value=''}
  }
  $('#advisorAttach').addEventListener('click',()=>$('#advisorFile').click());
  $('#advisorFile').addEventListener('change',event=>advisorUpload(event.target.files[0]));
  $('#advisorPasswordForm').addEventListener('submit',event=>{event.preventDefault();const password=$('#advisorPassword').value;$('#advisorPassword').value='';advisorUpload(advisor.pendingFile,password)});
  addPasswordEye($('#advisorPassword'));
  $('#advisorPasswordCancel').addEventListener('click',()=>{advisor.pendingFile=null;$('#advisorPasswordForm').hidden=true;$('#advisorPassword').value='';$('#advisorFile').value=''});
  $('#advisorFiles').addEventListener('click',async event=>{const button=event.target.closest('[data-advisor-file-remove]');if(!button)return;const id=button.dataset.advisorFileRemove;advisor.files=advisor.files.filter(file=>file.id!==id);advisorSave();renderAdvisorFiles();try{await api(`/advisor/attachments/${id}`,{method:'DELETE'})}catch{}});

  // --- Đề xuất ghi sổ: agent chỉ lập đề xuất, người dùng tick chọn rồi bấm "Ghi vào sổ" ---
  const PROPOSAL_KIND={transactions:'Ghi giao dịch',goal_entry:'Góp vào mục tiêu',goal_breakdown:'Bảng bóc tách mục tiêu',card_statement:'Cập nhật thẻ tín dụng',insurance_value:'Sao kê bảo hiểm',insurance_claim:'Hồ sơ bồi thường'};
  const LEVEL_LABEL={danger:'GẤP',warn:'CHÚ Ý',info:'Lưu ý',ok:'Khớp'};
  function advisorProposalNode(proposal,message){
    const node=document.createElement('div');node.className='advisor-proposal';node.dataset.proposalId=proposal.id;
    if((message.resolved||[]).includes(proposal.id)){node.innerHTML=`<div class="advisor-proposal-head"><strong>${esc(proposal.title)}</strong></div><p class="advisor-note">Đã xử lý.</p>`;return node}
    const findings=(proposal.findings||[]).filter(item=>item.level!=='ok').slice(0,12);
    node.innerHTML=`<div class="advisor-proposal-head"><span class="advisor-proposal-kind">${esc(PROPOSAL_KIND[proposal.kind]||'Đề xuất')}</span><strong>${esc(proposal.title)}</strong><small>Hồ sơ: ${esc(proposal.scope)}</small></div>`
      +(proposal.warnings?.length?`<ul class="advisor-proposal-warn">${proposal.warnings.map(item=>`<li>${esc(item)}</li>`).join('')}</ul>`:'')
      +(findings.length?`<ul class="advisor-proposal-findings">${findings.map(item=>`<li class="lv-${esc(item.level)}"><b>${esc(LEVEL_LABEL[item.level]||item.level)}</b> ${esc(item.text)}</li>`).join('')}</ul>`:'')
      +`<div class="advisor-proposal-items">${proposal.items.map(item=>`<label class="advisor-proposal-item${item.duplicate?' dup':''}"><input type="checkbox" data-proposal-index="${item.index}"${item.checked?' checked':''}><span class="pi-main"><span class="pi-label">${esc(item.label)}</span>${item.detail?`<small>${esc(item.detail)}</small>`:''}${(item.flags||[]).map(flag=>`<em>${esc(flag)}</em>`).join('')}</span></label>`).join('')}</div>`
      +`<div class="advisor-proposal-actions"><button type="button" class="advisor-proposal-ok" data-proposal-confirm>Ghi vào sổ</button><button type="button" class="advisor-proposal-no" data-proposal-discard>Bỏ qua</button></div><div class="advisor-proposal-result" hidden></div>`;
    node.proposal=proposal;node.message=message;
    const countSelected=()=>{const count=$$('input[data-proposal-index]:checked',node).length,button=$('[data-proposal-confirm]',node);button.disabled=!count;button.textContent=count?`Ghi vào sổ (${count})`:'Chọn ít nhất một mục'};
    node.addEventListener('change',countSelected);countSelected();
    return node;
  }
  async function advisorProposalAction(node,action){
    const proposal=node.proposal,buttons=$$('.advisor-proposal-actions button',node),result=$('.advisor-proposal-result',node);
    buttons.forEach(button=>button.disabled=true);
    const finish=text=>{if(!node.message.resolved.includes(proposal.id))node.message.resolved.push(proposal.id);advisorSave();node.innerHTML=`<div class="advisor-proposal-head"><strong>${esc(proposal.title)}</strong></div><p class="advisor-note">${esc(text)}</p>`};
    try{
      if(action==='discard'){await api(`/advisor/proposals/${proposal.id}/discard`,{method:'POST',body:'{}'});return finish('Đã bỏ qua, không ghi gì.')}
      const include=$$('input[data-proposal-index]:checked',node).map(input=>Number(input.dataset.proposalIndex));
      const response=await fetch(`/api/advisor/proposals/${proposal.id}/confirm`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({include,conversationId:advisor.conversationId})}),body=await response.json().catch(()=>({}));
      if(response.status===401&&body.code==='unauthenticated'){location.reload();return}
      if(!response.ok&&response.status!==207)throw new Error(body.message||`Lỗi ${response.status}`);
      const out=body.data,count=out.done.length;
      if(!out.failed){
        const note=`Đã ghi vào sổ ${count} mục của "${proposal.title}".`;
        advisor.thread.push({role:'assistant',content:`✅ ${note}`});advisorSave();finish(note);invalidateLoaded();
        const line=advisorNode('assistant');$('.advisor-body',line).innerHTML=advisorMarkdown(`✅ ${note}`);advisorScrollEnd();
      }else{
        invalidateLoaded();
        result.hidden=false;result.className='advisor-proposal-result err';result.textContent=`Đã ghi ${count} mục, dừng ở "${out.failed.label}": ${out.failed.message}${out.skipped.length?` (${out.skipped.length} mục chưa ghi)`:''}`;
        if(out.remaining){node.proposal=out.remaining;const fresh=advisorProposalNode(out.remaining,node.message);fresh.querySelector('.advisor-proposal-result').hidden=false;fresh.querySelector('.advisor-proposal-result').className='advisor-proposal-result err';fresh.querySelector('.advisor-proposal-result').textContent=result.textContent;node.replaceWith(fresh)}
        else buttons.forEach(button=>button.disabled=false);
      }
    }catch(error){result.hidden=false;result.className='advisor-proposal-result err';result.textContent=error.message;buttons.forEach(button=>button.disabled=false);const first=$('[data-proposal-confirm]',node);if(first)first.disabled=false}
  }
  $('#advisorThread').addEventListener('click',event=>{const node=event.target.closest('.advisor-proposal');if(!node)return;if(event.target.closest('[data-proposal-confirm]'))advisorProposalAction(node,'confirm');else if(event.target.closest('[data-proposal-discard]'))advisorProposalAction(node,'discard')});
  // --- Lịch sử trò chuyện: danh sách các cuộc đã lưu trên server cho tài khoản này + hồ sơ đang xem ---
  const advisorDayStart=date=>new Date(date.getFullYear(),date.getMonth(),date.getDate()).getTime();
  const advisorDaysAgo=iso=>Math.max(0,Math.round((advisorDayStart(new Date())-advisorDayStart(new Date(iso)))/86400000));
  const advisorGroup=iso=>{const days=advisorDaysAgo(iso);return days===0?'Hôm nay':days===1?'Hôm qua':days<=7?'7 ngày qua':days<=30?'30 ngày qua':'Cũ hơn'};
  function advisorWhen(iso){const date=new Date(iso),time=date.toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit'}),days=advisorDaysAgo(iso);return days===0?`Hôm nay ${time}`:days===1?`Hôm qua ${time}`:`${date.toLocaleDateString('vi-VN',{day:'2-digit',month:'2-digit',...(date.getFullYear()===new Date().getFullYear()?{}:{year:'numeric'})})} ${time}`}
  function renderAdvisorHistory(){
    const list=$('#advisorHistoryList');
    if(!advisor.history.length){list.innerHTML='<div class="advisor-history-empty">Chưa có cuộc trò chuyện nào được lưu ở hồ sơ này.<br>Mỗi cuộc mới tự được lưu sau câu trả lời đầu tiên.</div>';return}
    let group='';
    list.innerHTML=advisor.history.map(item=>{
      const label=advisorGroup(item.updatedAt),head=label===group?'':`<div class="advisor-history-group">${esc(label)}</div>`;group=label;
      return `${head}<div class="advisor-history-item${item.id===advisor.conversationId?' active':''}" role="listitem"><button type="button" class="advisor-history-open" data-conversation-open="${esc(item.id)}"><b>${esc(item.title)}</b><small>${esc(advisorWhen(item.updatedAt))} · ${item.messages} tin nhắn</small></button><button type="button" class="advisor-history-del" data-conversation-delete="${esc(item.id)}" aria-label="Xóa cuộc trò chuyện" title="Xóa"><i data-lucide="trash-2"></i></button></div>`;
    }).join('');
    lucide.createIcons();
  }
  async function loadAdvisorHistory(){
    const list=$('#advisorHistoryList');
    list.innerHTML='<div class="advisor-history-empty">Đang tải...</div>';
    try{advisor.history=(await api('/advisor/conversations')).data||[]}catch(error){list.innerHTML=`<div class="advisor-history-empty">${esc(error.message)}</div>`;return}
    renderAdvisorHistory();
  }
  function advisorHistoryToggle(open){
    const panel=$('#advisorHistory');panel.hidden=!open;$('#advisorHistoryBtn').setAttribute('aria-expanded',String(open));
    if(!open)return;
    const current=state.profiles.find(item=>item.id===state.currentProfileId),days=advisor.status?.history?.days;
    $('#advisorHistoryScope').textContent=current?`Hồ sơ: ${current.name}${current.group?' (nhóm)':''}`:'';
    $('#advisorHistoryNote').textContent=`Chỉ tài khoản của bạn xem được. Lưu câu hỏi và câu trả lời${days?`, tự xóa sau ${days} ngày không hoạt động`:''}; không lưu số liệu cố vấn đã đọc hay nội dung tệp đính kèm.`;
    loadAdvisorHistory();
  }
  // Cuộc trò chuyện mới: bỏ tài liệu đang đính kèm (chỉ nằm trong bộ nhớ server) và không gắn vào cuộc cũ nữa; cuộc cũ vẫn nằm trong lịch sử.
  function advisorNewChat(){
    advisor.files.forEach(file=>api(`/advisor/attachments/${file.id}`,{method:'DELETE'}).catch(()=>{}));
    advisor.thread=[];advisor.files=[];advisor.conversationId=null;advisorSave();renderAdvisorFiles();renderAdvisorThread();
  }
  async function advisorOpenConversation(id){
    if(advisor.busy)return;
    try{
      const found=(await api(`/advisor/conversations/${id}`)).data;
      advisor.files.forEach(file=>api(`/advisor/attachments/${file.id}`,{method:'DELETE'}).catch(()=>{}));
      advisor.files=[];advisor.conversationId=found.id;
      advisor.thread=found.messages.map(item=>({role:item.role,content:item.content,...(item.extra?.scope?{scope:item.extra.scope}:{}),...(item.extra?.files?.length?{files:item.extra.files}:{})}));
      advisorSave();renderAdvisorFiles();renderAdvisorThread();advisorHistoryToggle(false);
    }catch(error){toast(error.message,true);loadAdvisorHistory()}
  }
  $('#advisorHistoryBtn').addEventListener('click',()=>advisorHistoryToggle($('#advisorHistory').hidden));
  $('#advisorHistoryClose').addEventListener('click',()=>advisorHistoryToggle(false));
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!$('#advisorHistory').hidden)advisorHistoryToggle(false)});
  $('#advisorHistoryList').addEventListener('click',async event=>{
    const open=event.target.closest('[data-conversation-open]'),del=event.target.closest('[data-conversation-delete]');
    if(open)return advisorOpenConversation(open.dataset.conversationOpen);
    if(!del)return;
    const id=del.dataset.conversationDelete,item=advisor.history.find(entry=>entry.id===id);
    if(!confirm(`Xóa cuộc trò chuyện “${item?.title||''}”? Không khôi phục được.`))return;
    try{await api(`/advisor/conversations/${id}`,{method:'DELETE'});advisor.history=advisor.history.filter(entry=>entry.id!==id);if(advisor.conversationId===id)advisorNewChat();renderAdvisorHistory();toast('Đã xóa cuộc trò chuyện.')}catch(error){toast(error.message,true)}
  });
  $('#advisorHistoryClear').addEventListener('click',async()=>{
    if(!confirm('Xóa TOÀN BỘ lịch sử trò chuyện với cố vấn của tài khoản này (mọi hồ sơ)? Không khôi phục được.'))return;
    try{const removed=(await api('/advisor/conversations',{method:'DELETE'})).data.removed;advisor.history=[];advisorNewChat();renderAdvisorHistory();toast(removed?`Đã xóa ${removed} cuộc trò chuyện.`:'Không có lịch sử nào để xóa.')}catch(error){toast(error.message,true)}
  });
  async function showAdvisor(){
    if(!state.session)await loadProfiles();
    if(!advisor.status){try{advisor.status=(await api('/advisor/status')).data}catch(error){advisor.status={enabled:false,error:error.message}}}
    advisorRestore();advisorHistoryToggle(false);
    $('#advisorHistoryBtn').hidden=!advisor.status.history?.enabled;
    const current=state.profiles.find(item=>item.id===state.currentProfileId),enabled=Boolean(advisor.status.enabled);
    advisorScopeLabel(current?`${current.name}${current.group?' (nhóm)':''}`:'');
    const setup=$('#advisorSetup');
    setup.hidden=enabled;
    // Tắt: nói rõ lý do (máy chủ trả disabledReason) — chủ thấy cách bật mô hình nội bộ, người khác chỉ thấy là đang tạm tắt.
    const reason=advisor.status.error||advisor.status.disabledReason||'';
    setup.innerHTML=enabled?'':`<strong>Cố vấn AI đang tạm tắt.</strong> Để số liệu tài chính không rời khỏi nhà, cố vấn chỉ chạy bằng mô hình AI nội bộ, không gửi dữ liệu ra dịch vụ bên ngoài.${state.session?.owner?`${reason?` <br><small>${esc(reason)}</small>`:''}<br>Cách bật: chạy một mô hình AI (Ollama, llama.cpp, LM Studio…) trên máy trong mạng riêng, đặt <code>ADVISOR_LOCAL_URL</code> và <code>ADVISOR_MODEL</code> trong <code>firefly-iii/import/anthropic.env</code> rồi tạo lại container wallet-ui.`:' Khi có mô hình nội bộ, cố vấn sẽ hoạt động lại.'}`;
    $('#advisorForm').hidden=!enabled;
    renderAdvisorFiles();
    renderAdvisorThread();
  }
  $('#advisorForm').addEventListener('submit',event=>{event.preventDefault();const input=$('#advisorInput'),text=input.value;input.value='';input.style.height='';advisorAsk(text)});
  // Gõ tiếng Việt bằng bộ gõ (IME): Enter khi đang soạn chữ chỉ để xác nhận từ, không gửi. Không bao giờ ghi đè input.value khi đang gõ.
  $('#advisorInput').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229){event.preventDefault();$('#advisorForm').requestSubmit()}});
  $('#advisorInput').addEventListener('input',event=>{const input=event.target;input.style.height='auto';input.style.height=`${Math.min(input.scrollHeight,140)}px`});
  $('#advisorSuggest').addEventListener('click',event=>{const chip=event.target.closest('[data-advisor-q]');if(chip)advisorAsk(chip.dataset.advisorQ)});
  $('#advisorStop').addEventListener('click',()=>advisor.controller?.abort());
  $('#advisorReset').addEventListener('click',()=>{advisorNewChat();$('#advisorInput').focus()});

  // Điện thoại: bảng số liệu (.health-table-wrap) hiển thị thành thẻ thay vì kéo ngang. Bảng nào cũng được gắn nhãn cột (data-label) mỗi lần
  // vẽ lại; CSS trong @media (max-width:860px) mới là nơi quyết định hiển thị. Bảng có thead nhiều dòng / colspan hoặc dưới 3 cột giữ nguyên.
  const labelTables=()=>$$('.health-table-wrap table').forEach(table=>{
    if(table.classList.contains('ins-periods'))return;
    const headRows=table.querySelectorAll('thead tr');
    if(headRows.length!==1)return;
    const heads=[...headRows[0].children];
    if(heads.length<3||heads.some(h=>h.colSpan>1))return;
    const labels=heads.map(h=>{const c=h.cloneNode(true);c.querySelectorAll('.info-tip').forEach(n=>n.remove());return c.textContent.trim()});
    table.classList.add('m-cards');
    table.querySelectorAll('tbody tr:not([data-mc]),tfoot tr:not([data-mc])').forEach(row=>{
      row.dataset.mc='1';
      const cells=[...row.children];
      if(cells.length!==labels.length)return;
      cells.forEach((cell,i)=>{
        if(labels[i])cell.dataset.label=labels[i];
        const text=cell.textContent.trim();
        if(!text&&!cell.querySelector('button,a,input,select'))cell.classList.add('m-empty');
        else if(cell.querySelector('select,input:not([type=checkbox]):not([type=radio])'))cell.classList.add('m-wide');
        else if(cell.querySelector('button')&&!labels[i])cell.classList.add('m-actions');
        else if(i>0&&text.length>26)cell.classList.add('m-wide');
      });
    });
  });
  let labelTablesQueued=false;
  new MutationObserver(()=>{if(labelTablesQueued)return;labelTablesQueued=true;requestAnimationFrame(()=>{labelTablesQueued=false;labelTables()})}).observe(document.body,{childList:true,subtree:true});
  labelTables();

  // Dải tab Tài khoản cuộn ngang: đưa tab đang chọn vào giữa để luôn thấy mình đang ở tab nào (Bảo hiểm, Đầu tư... nằm ngoài khung nhìn)
  const centerWalletTab=tab=>{const strip=tab.parentElement;if(!strip||strip.scrollWidth<=strip.clientWidth+1)return;const a=tab.getBoundingClientRect(),b=strip.getBoundingClientRect();strip.scrollTo({left:strip.scrollLeft+(a.left+a.width/2)-(b.left+b.width/2),behavior:'smooth'})};
  $$('.w-tab').forEach(tab=>tab.addEventListener('click',()=>centerWalletTab(tab)));
  $$('[data-page="wallet"]').forEach(link=>link.addEventListener('click',()=>requestAnimationFrame(()=>{const active=$('#page-wallet .w-tab.active');if(active)centerWalletTab(active)})));

  const initialHash=location.hash.slice(1),[initialPage,initialQuery='']=initialHash.split('?'),legacyHome=initialPage==='health'||initialPage==='reports-health',initialReport=legacyHome?null:initialPage.match(/^reports-(\w+)$/);if(initialPage==='transactions'&&initialQuery){const params=new URLSearchParams(initialQuery),period=params.get('period'),type=params.get('type'),category=params.get('category')||'',subcategory=params.get('subcategory')||'';if(period&&[...$('#txnPeriod').options].some(option=>option.value===period))$('#txnPeriod').value=period;if(type&&[...$('#txnTypeFilter').options].some(option=>option.value===type))$('#txnTypeFilter').value=type;if(category)$('#txnCategoryFilter').dataset.pending=transactionCategoryValue(category,subcategory);$('#txnSearch').value=params.get('search')||''}if(initialReport){state.reportView=initialReport[1];$('#nav-reports').click()}else if(/^settings(-\w+)?$/.test(initialPage)){if(initialPage.length>8&&SETTINGS_SECTIONS.some(item=>item.key===initialPage.slice(9)))state.settingsSection=initialPage.slice(9);$('#nav-settings').click()}else if(/^goals(-\d+)?$/.test(initialPage)){if(initialPage.length>5)state.goalDetailId=initialPage.slice(6);if(new URLSearchParams(initialQuery).get('missing'))state.goalFocusMissing=true;$('#nav-goals').click()}else if(initialPage==='cards'){openCardsTab()}else if(/^invest(-\d+)?$/.test(initialPage)){openInvestTab();if(initialPage.length>6)state.investDetailId=initialPage.slice(7)}else if(/^insurance(-\d+|-social-[\w-]+)?$/.test(initialPage)){openInsuranceTab();if(initialPage.length>9)state.insuranceDetailId=initialPage.slice(10)}else if(['dashboard','wallet','transactions','bills','reports','advisor'].includes(initialPage)||legacyHome)$(`#nav-${legacyHome?'dashboard':initialPage}`)?.click();
  if(initialPage==='add-transaction'){$('#nav-transactions')?.click();selectType('expense');$('#addTxnModal').classList.add('open');ensureCategories()}
  $('#txnDate').addEventListener('blur',()=>{const parsed=parseVietnamDateTime($('#txnDate').value);if(parsed)$('#txnDate').value=parsed.display});
  $('#txnDatePickerBtn').addEventListener('click',()=>{const picker=$('#txnDatePicker'),parsed=parseVietnamDateTime($('#txnDate').value);picker.value=parsed?parsed.iso:formatDateTimeLocal(new Date());try{picker.showPicker()}catch{picker.focus()}});
  $('#txnDatePicker').addEventListener('change',event=>{const match=event.target.value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);if(!match)return;const [year,month,day,hour,minute]=match.slice(1).map(Number);$('#txnDate').value=formatVietnamDateTime(new Date(year,month-1,day,hour,minute))});
  const now=new Date();$('#txnMonth').value=currentMonth();$('#budgetMonth').value=currentMonth();$('#billMonth').value=currentMonth();$('#txnDate').value=formatVietnamDateTime(now); attachStaticTips();lucide.createIcons();state.booted=true;const profilesReady=loadProfiles().then(()=>{if(!resumeGoalCompletion())setTimeout(maybeShowDuePopup,1200)}),firstLoad=load();firstLoad.then(ensureCategories);Promise.allSettled([profilesReady,firstLoad]).then(bootDone);
});

// Nút con mắt trong ô mật khẩu: xem / ẩn mật khẩu đang gõ (giống trang đăng nhập). Chỉ đổi kiểu ô, không đụng giá trị (an toàn với bộ gõ tiếng Việt);
// giữ con trỏ trong ô để bàn phím điện thoại không đóng; gửi form thì ẩn lại.
function addPasswordEye(input){
  if(!input||input.closest('.pw-field'))return;
  const svg=paths=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const EYE=svg('<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>');
  const EYE_OFF=svg('<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>');
  const wrap=document.createElement('span'),eye=document.createElement('button');
  wrap.className='pw-field';input.before(wrap);wrap.append(input,eye);eye.type='button';eye.className='pw-eye';
  const paint=()=>{const shown=input.type==='text';eye.innerHTML=shown?EYE_OFF:EYE;eye.title=shown?'Ẩn mật khẩu':'Hiện mật khẩu';eye.setAttribute('aria-label',eye.title);eye.setAttribute('aria-pressed',String(shown))};
  let typing=false;
  eye.addEventListener('pointerdown',event=>{typing=document.activeElement===input;event.preventDefault()});
  eye.addEventListener('click',()=>{input.type=input.type==='password'?'text':'password';paint();if(typing){input.focus();const end=input.value.length;try{input.setSelectionRange(end,end)}catch{}}});
  input.form?.addEventListener('submit',()=>{input.type='password';paint()},true);
  paint();
}

// App cài lên màn hình chính: sw.js chỉ hiện trang "chưa kết nối" khi không tới được máy chủ, không lưu số liệu vào máy.
// Trình duyệt chỉ cho đăng ký trên HTTPS (địa chỉ ….ts.net qua Tailscale Serve); trên http://IP thì bỏ qua.
if('serviceWorker' in navigator&&window.isSecureContext)navigator.serviceWorker.register('/sw.js').catch(()=>{});
