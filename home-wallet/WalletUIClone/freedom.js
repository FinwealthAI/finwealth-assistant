'use strict';
// Báo cáo "Tự do tài chính" dạng số liệu (không vẽ), cho cố vấn và MCP (công cụ get_financial_freedom).
// Cùng phép tính với trang Báo cáo › Tự do tài chính (script.js: runwayReportContext, runwayScenario, runwayTimelineData), dùng chung các hàm của goals.js,
// nhưng chỉ theo KẾ HOẠCH ĐÃ LƯU (không có bản nháp đang sửa trên giao diện). Không gọi mạng: người gọi đưa sẵn dữ liệu đã đọc qua API.
const GOALS=require('./goals');

const TIERS=['tier1','tier2','tier3'];
const round=value=>Number.isFinite(Number(value))?Math.round(Number(value)):null;
const months1=value=>value===null||value===undefined||!Number.isFinite(Number(value))?null:Math.round(Number(value)*10)/10;
function monthPlus(today,offset){const [year,month]=String(today).slice(0,7).split('-').map(Number),index=year*12+month-1+Math.floor(offset);return `${Math.floor(index/12)}-${String(index%12+1).padStart(2,'0')}`}
const monthsFromToday=(today,month)=>{const [ty,tm]=String(today).slice(0,7).split('-').map(Number),[y,m]=String(month).slice(0,7).split('-').map(Number);return (y-ty)*12+(m-tm)};

// Mục tiêu tiết kiệm đang theo đuổi, cùng dạng với runwayGoalList của giao diện.
function goalList(data){
  return (data?.goals||[]).filter(goal=>goal.kind==='save'&&['active','paused'].includes(goal.status)).map(goal=>({id:Number(goal.id),name:goal.name,remaining:Math.max(Number(goal.view?.remaining)||0,0),
    owner:goal.owner?.name||goal.owner?.label||'',deadline:goal.targetDate?String(goal.targetDate).slice(0,7):null,
    monthly:goal.contribution?.mode==='auto'?Number(goal.contribution.amount)||0:Number(goal.monthlyPlan)||0,
    links:(goal.links||[]).map(link=>({group:link.group,counted:Number(link.counted)||0,missing:Boolean(link.missing),name:link.name}))}));
}
// Tham số ?stop= của /api/health/runway-scenario cho kế hoạch về hưu đã lưu (tháng ngừng đóng BHXH riêng của từng người).
function scenarioQuery(plan,today){
  const retire=plan?.retire;if(!retire?.month)return null;
  const who=GOALS.retirePeople({people:plan.pension?.people||[],retire,today});
  const stop=who.persons.filter(person=>person.mode!=='common').map(person=>`${person.id}:${person.mode==='none'?'none':person.stop}`).join(',');
  return {retire:retire.month,...(stop?{stop}:{})};
}

// health: /api/health (kèm runwayPlan); goals: /api/goals (chỉ cần khi có kịch bản về hưu); scenarioPeople: people của /api/health/runway-scenario.
// level: mức tự do tài chính để tính kịch bản (mặc định mức của mốc dài hạn, không có thì Độc lập); tier: nhóm tài sản (mặc định của mốc, không có thì tier3).
function freedomReport({health,goals=null,scenarioPeople=null,level=null,tier=null}){
  const runway=health?.runway||{},plan=health?.runwayPlan||{},today=health?.asOf;
  const base=Number(runway.livingCost)||0,categories=runway.categories||[],wantDefaults=plan.lifestyleDefaults?.wants||[],lifestyle=plan.lifestyle||{classes:{},freedom:[],absolute:[]};
  const target=plan.target||null,levelKey=GOALS.LIFESTYLE_LEVELS.some(item=>item.key===level)?level:(target?.level||GOALS.LIFESTYLE_DEFAULT);
  const tierKey=TIERS.includes(tier)?tier:(TIERS.includes(target?.tier)?target.tier:'tier3');
  const costs=GOALS.lifestyleCosts({categories,lifestyle,wantDefaults,total:base}),classOf=name=>GOALS.livingClassOf(name,lifestyle.classes,wantDefaults);
  const now=runway.now||{},levelInfo=costs.levels.find(item=>item.key===levelKey),living=base>0?levelInfo.cost:0,assets=Number(now[tierKey])||0;
  const levels=costs.levels.map(item=>({key:item.key,label:item.label,cost:base>0?round(item.cost):null,extra:round(item.extra),
    months:Object.fromEntries(TIERS.map(key=>[key,base>0&&item.cost>0?months1((Number(now[key])||0)/item.cost):null]))}));
  // Chi phí thay đổi theo thời gian (giống giao diện): mỗi dòng trừ chi TB của hạng mục (hết hẳn) hoặc một phần (giảm %), nhân hệ số của hạng mục trong mức đang tính.
  const amountOf=name=>categories.find(item=>item.name===name)?.amount||0;
  const changes=(plan.costChanges||[]).map(item=>{const month=GOALS.resolveCostAt(item.at,plan.children||[]),amount=amountOf(item.category),weight=GOALS.lifestyleWeight(levelKey,classOf(item.category));
    return {category:item.category,mode:item.mode||'all',pct:item.pct??null,month,offset:month?Math.max(monthsFromToday(today,month),0):null,less:(item.mode==='pct'?amount*(Number(item.pct)||0)/100:amount)*weight}});
  const active=changes.filter(item=>item.offset!==null&&item.less>0.5),costDeltas=active.map(item=>({at:item.offset,delta:-item.less})),costSteps=GOALS.costStepsFrom(living,costDeltas);
  const out={
    asOf:today,currency:'VND',
    livingCost:{perMonth:round(base),regular:round(runway.regular),bigOneOff:round(runway.big),months:runway.divisor||runway.window,bigThreshold:round(runway.threshold),
      bigItems:(runway.bigItems||[]).slice(0,10).map(item=>({date:item.date,description:String(item.description||'').slice(0,80),category:item.category,member:item.member||undefined,amount:round(item.amount),reason:item.reason})),
      note:'Chi phí sinh hoạt = chi thường xuyên bình quân + chi lớn một lần bình quân (tổng chia số tháng), hạng mục con đã gộp về hạng mục cha.'},
    byCategory:categories.map(item=>({name:item.name,perMonth:round(item.amount),class:classOf(item.name)})),
    needWant:{need:round(costs.need),want:round(costs.want)},
    dreams:{freedom:(lifestyle.freedom||[]).map(item=>({name:item.name,amount:round(item.amount),per:item.per||'month'})),absolute:(lifestyle.absolute||[]).map(item=>({name:item.name,amount:round(item.amount),per:item.per||'month'}))},
    levels,assets:Object.fromEntries(TIERS.map(key=>[key,round(now[key])])),
    selected:{level:levelKey,label:levelInfo.label,tier:tierKey,costPerMonth:round(living),monthsCovered:living>0?months1(assets/living):null},
    longTarget:target?{months:target.months,tier:target.tier,level:target.level||GOALS.LIFESTYLE_DEFAULT,reachedPct:living>0&&target.months>0?Math.round(Math.min(assets/living/target.months,1)*1000)/10:null}:null,
    costChanges:active.map(item=>({category:item.category,from:item.month,lessPerMonth:round(item.less)})),
    children:(plan.children||[]).map(item=>({name:item.name,birth:item.birth})),
    pensionIfFullContribution:(plan.pension?.people||[]).map(person=>({person:person.label,monthly:round(person.monthly),from:person.startDate,eligibleNow:person.eligibleNow})),
    warnings:[
      ...(runway.memberWarnings||[]).map(item=>`Hồ sơ ${item.member} có rất ít giao dịch chi trong ${item.months} tháng gần đây (${round(item.recent)}/tháng, trước đó ${round(item.previous)}/tháng): có thể chưa nhập đủ, chi phí sinh hoạt có thể đang thấp hơn thực tế.`),
      ...((()=>{const unknown=categories.find(item=>item.name==='(Chưa phân loại)');return unknown&&base>0&&unknown.amount/base>0.05?[`${Math.round(unknown.amount/base*100)}% chi sinh hoạt chưa có hạng mục (đang tính là thiết yếu).`]:[]})())
    ]
  };
  const retire=plan.retire;
  if(!retire?.month||!(living>0)){out.retirement=retire?.month?{month:retire.month,note:'Chưa có chi phí sinh hoạt để tính kịch bản.'}:null;return out}
  out.retirement=retirementReport({today,plan,retire,goals,scenarioPeople,living,costDeltas,assets,tierKey,targetMonths:Number(target?.months)||0,estate:Number(now.realEstate?.[tierKey])||0});
  return out;
}

const PENSION_NOTE='Lương hưu theo tháng ngừng đóng BHXH của từng người (kịch bản đã lưu).';
// Kịch bản về hưu đã lưu: cùng phép tính với runwayScenario + runwayTimelineData của trang Tự do tài chính (số khớp web), thêm phần trả lời "tới cuối đời":
// số dư theo tuổi từng người, mỗi 5 năm, các phép thử đổi một giả định (stress), số tiền mà thu nhập thụ động / thu nhập đi làm đang gánh, và cảnh báo.
function retirementReport({today,plan,retire,goals,scenarioPeople,living,costDeltas,assets,tierKey,targetMonths,estate}){
  const who=GOALS.retirePeople({people:plan.pension?.people||[],retire,today}),startAt=who.startAt;
  const goalPlan=GOALS.retireGoalPlan({goals:goals?goalList(goals):[],roles:retire.goalRoles||[],tier:tierKey,startAt,today});
  const rise=(retire.costRise||[]).reduce((total,item)=>total+(Number(item.monthly)||0),0);
  const passive=(retire.passiveIncome||[]).filter(item=>Number(item.monthly)>0).map(item=>({label:item.name||'Thu nhập thụ động',monthly:Number(item.monthly),startIn:startAt,passive:true}));
  const pensionStreams=(scenarioPeople||[]).filter(person=>person.monthly>0).map(person=>({label:person.label,monthly:person.monthly,startIn:person.startIn,startDate:person.startDate}));
  const pensions=[...pensionStreams,...passive,...who.incomes];
  const stepsFor=(cost,factor=1)=>GOALS.costStepsFrom(cost,[...costDeltas.map(item=>({at:item.at,delta:item.delta*factor})),{at:startAt,delta:rise}]);
  const scenarioSteps=stepsFor(living),startAssets=assets-goalPlan.spend+goalPlan.lump,realRate=Number(retire.realRate)||0;
  // Ngày sinh (BHXH) để tính tuổi: trục tính kéo tới ít nhất lúc người trẻ nhất 90 tuổi (tối đa 60 năm).
  const births=new Map();for(const person of [...(plan.pension?.people||[]),...(scenarioPeople||[])])if(person?.birth&&person.label&&!births.has(person.label))births.set(person.label,person.birth);
  const people=[...births].map(([label,birth])=>({label,birth}));
  const offsetAtAge=(person,age)=>monthsFromToday(today,GOALS.monthAtAge(person.birth,age));
  const youngest=people.slice().sort((a,b)=>String(b.birth).localeCompare(String(a.birth)))[0]||null,y90=youngest?offsetAtAge(youngest,90):null;
  const horizon=Math.min(720,Math.max(24,Math.ceil(targetMonths),startAt+600,y90!==null?y90+1:0));
  const ages=month=>people.length?Object.fromEntries(people.map(person=>[person.label,GOALS.ageAtMonth(person.birth,month)])):undefined;
  const at=offset=>monthPlus(today,offset);
  const run=GOALS.drawdown({assets:startAssets,livingCost:living,pensions,horizon,costSteps:scenarioSteps,startAt,realRate,contributions:goalPlan.contributions});
  const balanceOf=(line,offset)=>line.emptyAt!==null&&offset>=line.emptyAt?0:Math.max(GOALS.balanceAt(line.points,offset),0);
  const hasTarget=targetMonths>startAt,end=hasTarget?targetMonths:horizon;
  // Tài sản lúc nghỉ như trên web: hiện có − tiền chi cho mục tiêu + phần góp thêm cho mục tiêu "dùng để sống" tới lúc nghỉ.
  const contributed=(run.contributed||0)+goalPlan.lump,assetsAtStart=startAssets-goalPlan.lump+contributed;
  const neededFor=(list,endAt,cost=living,steps=scenarioSteps,rate=realRate)=>GOALS.drawdownNeeded({livingCost:cost,pensions:list,costSteps:steps,startAt,endAt,realRate:rate});
  const needed=hasTarget?neededFor(pensions,targetMonths):null;
  const keep=goalPlan.spend>0.5?GOALS.drawdown({assets:startAssets+goalPlan.spend,livingCost:living,pensions,horizon,costSteps:scenarioSteps,startAt,realRate,contributions:goalPlan.contributions}):null;
  const result={
    enough:run.emptyAt===null||(hasTarget&&run.emptyAt>=targetMonths),
    emptyMonth:run.emptyAt===null?null:at(run.emptyAt),...(run.emptyAt!==null?{emptyInYears:Math.round(run.emptyAt/12*10)/10,emptyAges:ages(at(run.emptyAt))}:{}),
    ...(run.forever?{pensionsCoverCostsForever:true}:{}),
    target:targetMonths>0?{months:targetMonths,endMonth:at(targetMonths),ages:ages(at(targetMonths)),leftAtEnd:round(balanceOf(run,targetMonths)),...(hasTarget?{}:{beforeRetirement:true})}:null,
    ...(hasTarget?{neededAtStart:round(needed),surplusAtStart:round(assetsAtStart-needed)}:{}),
    horizon:{years:Math.round(horizon/12*10)/10,endMonth:at(horizon),leftAtEnd:round(balanceOf(run,horizon))},
    ...(keep?{ifNotSpendingGoals:{goals:goalPlan.spendRows.filter(row=>row.current>0.5).map(row=>row.name),amount:round(goalPlan.spend),emptyMonth:keep.emptyAt===null?null:at(keep.emptyAt),
      ...(hasTarget?{leftAtTarget:round(balanceOf(keep,targetMonths))}:{leftAtHorizon:round(balanceOf(keep,horizon))})}}:{})
  };
  // Số dư theo tuổi từng người và mỗi 5 năm từ lúc nghỉ (giá hôm nay; đã hết tiền thì 0).
  const balanceByAge=people.flatMap(person=>[65,70,75,80,85,90].map(age=>({person:person.label,age,month:GOALS.monthAtAge(person.birth,age),offset:offsetAtAge(person,age)}))
    .filter(item=>item.offset>=0).map(item=>({person:item.person,age:item.age,month:item.month,balance:item.offset>horizon?null:round(balanceOf(run,item.offset))})));
  const lastOffset=Math.min(horizon,y90!==null?Math.max(y90,startAt):horizon),balanceEvery5y=[];
  for(let offset=startAt;offset<=lastOffset;offset+=60){const balance=balanceOf(run,offset);balanceEvery5y.push({month:at(offset),ages:ages(at(offset)),balance:round(balance)});if(balance<=0)break}
  // Phép thử: chạy lại cùng kịch bản, mỗi lần đổi một giả định.
  const leftY90=line=>y90===null?undefined:round(balanceOf(line,y90));
  const variant=(name,label,{list=pensions,cost=living,steps=scenarioSteps,rate=realRate,note})=>{
    const line=GOALS.drawdown({assets:startAssets,livingCost:cost,pensions:list,horizon,costSteps:steps,startAt,realRate:rate,contributions:goalPlan.contributions});
    return {name,label,emptyMonth:line.emptyAt===null?null:at(line.emptyAt),...(hasTarget?{leftAtTarget:round(balanceOf(line,targetMonths))}:{}),leftAtYoungest90:leftY90(line),...(note?{note}:{})};
  };
  const noPassive=pensions.filter(item=>!item.passive),half=pensions.map(item=>item.passive?{...item,monthly:item.monthly/2}:item),noWork=pensions.filter(item=>!item.work);
  const stress=[
    ...(passive.length?[variant('noPassiveIncome','Không có thu nhập thụ động',{list:noPassive}),variant('halfPassiveIncome','Thu nhập thụ động còn một nửa',{list:half})]:[]),
    ...(who.incomes.length?[variant('everyoneStopsTogether','Mọi người nghỉ cùng lúc (không còn thu nhập đi làm)',{list:noWork,note:'Lương hưu vẫn theo kịch bản gốc nên kết quả lạc quan: người nghỉ sớm hơn thực tế sẽ đóng BHXH ít hơn, lương hưu thấp hơn.'})]:[]),
    ...(realRate>0?[variant('realRateMinus1',`Lãi thực ${Math.round(Math.max(realRate-0.01,0)*1000)/10}%/năm (bớt 1 điểm %)`,{rate:Math.max(realRate-0.01,0)})]:[]),
    variant('costPlus10','Chi phí sinh hoạt +10%',{cost:living*1.1,steps:stepsFor(living*1.1,1.1)})
  ];
  // Số tiền tương đương lúc nghỉ mà từng nguồn thu đang gánh (cần thêm bao nhiêu lúc nghỉ nếu mất nguồn đó), tính tới mốc dài hạn, không có thì tới khi người trẻ nhất 90 tuổi.
  const dependEnd=hasTarget?targetMonths:Math.max(y90??horizon,startAt+1),baseNeed=neededFor(pensions,dependEnd);
  const dependence={until:at(dependEnd),...(passive.length?{passiveIncome:round(neededFor(noPassive,dependEnd)-baseNeed)}:{}),...(who.incomes.length?{workIncome:round(neededFor(noWork,dependEnd)-baseNeed)}:{})};
  // Cảnh báo.
  const warnings=[],money=value=>`${(Math.round(value/1e8)/10).toLocaleString('vi-VN')} tỷ`,passiveTotal=passive.reduce((total,item)=>total+item.monthly,0);
  if(assets>0&&estate/assets>0.5)warnings.push(`Bất động sản ${money(estate)} trên ${money(assets)} (${Math.round(estate/assets*100)}%) của nhóm tài sản đang tính. Phép tính coi bất động sản như tiền: sinh lời đều ${Math.round(realRate*1000)/10}%/năm và rút dần mỗi tháng; thực tế phải bán mới có tiền, bán cả mảng một lúc, có phí và thời gian, còn đất không tạo ra tiền mặt khi chưa bán.`);
  if(passiveTotal>0&&estate>0){const yieldPct=passiveTotal*12/estate*100;warnings.push(`Có thu nhập thụ động ${Math.round(passiveTotal).toLocaleString('vi-VN')} đ/tháng trong khi bất động sản cũng nằm trong tài sản rút dần: nếu đó là tiền thuê của chính bất động sản này thì kiểm tra để khỏi tính hai lần (đã bán để rút dần thì không còn tiền thuê).${yieldPct>6?` Lợi suất ngầm định ${yieldPct.toLocaleString('vi-VN',{maximumFractionDigits:1})}%/năm trên giá trị bất động sản, cao hơn mức cho thuê thường gặp.`:''}`)}
  const youngLabel=youngest?`${youngest.label} 90 tuổi (${at(y90)})`:null;
  const failing=stress.filter(row=>row.emptyMonth&&((hasTarget&&monthsFromToday(today,row.emptyMonth)<targetMonths)||(y90!==null&&monthsFromToday(today,row.emptyMonth)<y90)));
  if(failing.length)warnings.push(`Kịch bản nhạy với giả định: ${failing.map(row=>`${row.label.toLowerCase()} thì hết tiền ${row.emptyMonth.slice(5)}/${row.emptyMonth.slice(0,4)}`).join('; ')} (trước ${hasTarget?`mốc ${at(targetMonths).slice(5)}/${at(targetMonths).slice(0,4)}`:''}${hasTarget&&youngLabel?' hoặc ':''}${youngLabel?`lúc ${youngLabel}`:''}).`);
  if(targetMonths>0&&youngest&&targetMonths<offsetAtAge(youngest,85))warnings.push(`Mốc dài hạn ${targetMonths} tháng kết thúc ${at(targetMonths).slice(5)}/${at(targetMonths).slice(0,4)}, khi ${youngest.label} mới ${GOALS.ageAtMonth(youngest.birth,at(targetMonths))} tuổi: "đủ tới mốc" chưa có nghĩa là đủ suốt đời. Muốn mốc kéo tới lúc ${youngLabel} thì mốc khoảng ${y90} tháng.`);
  return {
    month:retire.month,startMonth:at(startAt),realRatePct:Math.round(realRate*1000)/10,
    people:who.persons.map(person=>({person:person.label,stops:person.stop,mode:person.mode==='none'?'làm tới tuổi hưu':person.mode==='own'?'tháng riêng':'cùng tháng chung',
      ...(births.has(person.label)?{birth:births.get(person.label).slice(0,7),ageAtStart:GOALS.ageAtMonth(births.get(person.label),at(startAt))}:{}),
      workIncome:who.incomes.filter(item=>item.label===person.label).map(item=>({monthly:round(item.monthly),from:at(item.startIn),until:at(item.endIn-1)}))})),
    extraCostPerMonth:(retire.costRise||[]).map(item=>({name:item.name,monthly:round(item.monthly)})),
    passiveIncome:(retire.passiveIncome||[]).map(item=>({name:item.name,monthly:round(item.monthly)})),
    pensionsWhenStopping:(scenarioPeople||[]).map(person=>({person:person.label,monthly:round(person.monthly),from:person.startDate,eligible:person.eligibleNow!==false,reason:person.reason||undefined})),
    goals:goalPlan.rows.filter(row=>row.role).map(row=>({goal:row.name,role:row.role==='live'?'dùng để sống':'chi cho mục tiêu',current:round(row.current),future:round(row.future)})),
    assetsNow:round(assets),...(estate>0?{realEstate:{amount:round(estate),sharePct:assets>0?Math.round(estate/assets*100):null}}:{}),
    assetsAtStart:round(assetsAtStart),result,balanceByAge,balanceEvery5y,stress,dependence,warnings,
    note:`Giá hôm nay; trước tháng nghỉ thu nhập lo chi phí và tài sản giữ nguyên (cộng phần góp cho mục tiêu "dùng để sống"); từ lúc người đầu tiên nghỉ rút dần tài sản, sinh lời thực realRatePct/năm. Người còn đi làm có workIncome (lương đóng BHXH trừ phần người lao động đóng, chưa trừ thuế TNCN; until = tháng cuối còn lương). ${PENSION_NOTE} result.target = mốc dài hạn (leftAtEnd = số dư lúc đó); result.horizon = cuối trục tính. dependence = cần thêm bao nhiêu lúc nghỉ nếu mất nguồn thu đó (tính tới dependence.until). Theo kế hoạch đã lưu ở báo cáo Tự do tài chính.`
  };
}

module.exports={freedomReport,scenarioQuery,goalList};
