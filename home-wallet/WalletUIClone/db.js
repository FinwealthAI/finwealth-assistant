// Cơ sở dữ liệu riêng của Wallet UI (SQLite có sẵn trong Node): lưu giá thị trường theo ngày và ảnh chụp chỉ số sức khỏe tài chính
// theo ngày cho từng hồ sơ, để biểu đồ diễn biến đọc dữ liệu đã lưu thay vì dựng lại từ giao dịch mỗi lần.
const crypto=require('crypto');
const fs=require('fs');
const path=require('path');
const {DatabaseSync}=require('node:sqlite');

const GLOBAL_SCOPE='*';
const SNAPSHOT_FIELDS=['net_worth','living_cost','cash','savings','gold','forex','cash_months','invest_months','investments','others','tier1','tier2','tier3','tier1_months','tier2_months','tier3_months'];

const goalRow=row=>{let links=[];try{links=JSON.parse(row.links||'[]')}catch{}return {id:row.id,scopeId:row.scope_id,kind:row.kind,name:row.name,target:Number(row.target),startValue:Number(row.start_value),startDate:row.start_date,targetDate:row.target_date||null,monthlyPlan:row.monthly_plan===null?null:Number(row.monthly_plan),annualRate:row.annual_rate===null?null:Number(row.annual_rate),tier:row.tier||null,contribution:(()=>{try{return row.contribution?JSON.parse(row.contribution):null}catch{return null}})(),inflation:row.inflation===null||row.inflation===undefined?null:Number(row.inflation),priceDate:row.price_date||null,priority:Number(row.priority),icon:row.icon,color:row.color,note:row.note||'',links,breakdown:(()=>{try{const value=row.breakdown?JSON.parse(row.breakdown):null;return value&&typeof value==='object'?value:null}catch{return null}})(),sharedWith:(()=>{try{const list=JSON.parse(row.shared_with||'[]');return Array.isArray(list)?list.map(String):[]}catch{return []}})(),status:row.status,completedAt:row.completed_at||null,createdAt:row.created_at,updatedAt:row.updated_at}};
function openDatabase(file){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const db=new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=NORMAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS market_prices(
      day TEXT NOT NULL, kind TEXT NOT NULL, code TEXT NOT NULL, value REAL NOT NULL, source TEXT,
      PRIMARY KEY(day,kind,code)
    );
    -- source: 'recorded' = chụp đúng ngày đó với giá ngày đó; 'reconstructed' = suy ngược từ giao dịch, được tính lại mỗi lần.
    CREATE TABLE IF NOT EXISTS health_snapshots(
      profile_id TEXT NOT NULL, day TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('recorded','reconstructed')),
      net_worth REAL, living_cost REAL, cash REAL, savings REAL, gold REAL, forex REAL, cash_months REAL, invest_months REAL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(profile_id,day)
    );
    -- Nhóm của từng hạng mục chi do người dùng chọn, dùng chung mọi hồ sơ khi profile_id='*' (không có dòng thì dùng nhóm mặc định).
    CREATE TABLE IF NOT EXISTS category_groups(
      profile_id TEXT NOT NULL, category TEXT NOT NULL, group_key TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(profile_id,category)
    );
    -- Ngân sách chung của nhóm (hồ sơ tổng hợp): hạn mức tháng cho "living" (tổng chi phí sinh hoạt) và "cat:<hạng mục cha>"; lặp lại mỗi tháng.
    CREATE TABLE IF NOT EXISTS group_budgets(
      group_id TEXT NOT NULL, scope TEXT NOT NULL, amount INTEGER NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(group_id,scope)
    );
    -- Mục tiêu tài chính của một hồ sơ hoặc nhóm (scope_id = id hồ sơ/nhóm đang xem). links: tài khoản gắn với mục tiêu (JSON). start_value: số đang có (hoặc dư nợ) lúc bắt đầu, làm mốc cho đường kế hoạch.
    -- Cài đặt chung của app (khóa → JSON), vd. 'inflation' = các mốc lạm phát dùng cho mọi mục tiêu.
    CREATE TABLE IF NOT EXISTS app_settings(
      key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS goals(
      id INTEGER PRIMARY KEY AUTOINCREMENT, scope_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, target REAL NOT NULL, start_value REAL NOT NULL DEFAULT 0,
      start_date TEXT NOT NULL, target_date TEXT, monthly_plan REAL, annual_rate REAL, priority INTEGER NOT NULL DEFAULT 2, icon TEXT, color TEXT, note TEXT,
      links TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'active', completed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS goals_scope ON goals(scope_id);
    -- Khoản góp ghi tay vào mục tiêu (số dương là góp, số âm là rút); đây là phân bổ trên sổ, không phải giao dịch Firefly.
    CREATE TABLE IF NOT EXISTS goal_entries(
      id INTEGER PRIMARY KEY AUTOINCREMENT, goal_id INTEGER NOT NULL, entry_date TEXT NOT NULL, amount REAL NOT NULL, note TEXT, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS goal_entries_goal ON goal_entries(goal_id);
    -- Lịch sử góp qua nút Góp tiền (ngoài khoản ghi tay): kind 'link' gắn tài khoản (cả số dư hoặc một phần), 'move' chuyển khoản thật vào tài khoản đã gắn,
    -- 'fund' tách quỹ riêng từ ví (tạo tài khoản quỹ + chuyển khoản). Link của mục tiêu chỉ là mảng không có ngày, bảng này ghi lại ai/ngày nào/bao nhiêu.
    -- tx_id: id giao dịch Firefly (chuyển khoản); account_*: tài khoản giữ tiền; from_*: ví nguồn (move/fund). amount: số đã dành/đã chuyển (link cả sổ = số dư lúc gắn).
    CREATE TABLE IF NOT EXISTS goal_events(
      id INTEGER PRIMARY KEY AUTOINCREMENT, goal_id INTEGER NOT NULL, event_date TEXT NOT NULL, kind TEXT NOT NULL, mode TEXT, amount REAL NOT NULL DEFAULT 0,
      profile_id TEXT, account_id TEXT, account_name TEXT, from_profile_id TEXT, from_account_id TEXT, from_name TEXT, tx_id TEXT, note TEXT, created_by TEXT, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS goal_events_goal ON goal_events(goal_id);
    -- Tiến độ chụp mỗi ngày có mở xem, để vẽ lịch sử và tính đà cho mục tiêu lấy số từ tài khoản.
    CREATE TABLE IF NOT EXISTS goal_snapshots(
      goal_id INTEGER NOT NULL, day TEXT NOT NULL, amount REAL NOT NULL, PRIMARY KEY(goal_id,day)
    );
    -- Nhóm thu hồi do người dùng chọn thay cho phân nhóm tự động theo tuổi nợ, có hiệu lực từ ngày since; không có dòng nghĩa là tự động.
    CREATE TABLE IF NOT EXISTS debt_overrides(
      profile_id TEXT NOT NULL, account_id TEXT NOT NULL, level INTEGER NOT NULL CHECK(level IN (1,2,3,5)), since TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(profile_id,account_id)
    );
    DROP TABLE IF EXISTS debt_levels;
    -- Hợp đồng bảo hiểm của cả hộ gia đình; profile_id là hồ sơ Firefly ghi các khoản phí (nơi tính tổng phí và giá vốn).
    CREATE TABLE IF NOT EXISTS insurance_contracts(
      id INTEGER PRIMARY KEY AUTOINCREMENT, profile_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, insurer TEXT, policy_no TEXT,
      policyholder TEXT, insured TEXT NOT NULL, insured_birth TEXT, beneficiary TEXT, start_date TEXT, end_date TEXT, status TEXT NOT NULL DEFAULT 'active',
      premium_amount REAL NOT NULL DEFAULT 0, premium_period TEXT NOT NULL DEFAULT 'year', anchor_date TEXT, grace_days INTEGER NOT NULL DEFAULT 0, mandatory_years REAL,
      sum_assured REAL NOT NULL DEFAULT 0, asset INTEGER NOT NULL DEFAULT 1, account_id TEXT, opening_cost REAL NOT NULL DEFAULT 0, assumed_rate REAL, admin_fee_month REAL NOT NULL DEFAULT 0,
      guarantee TEXT, cost_schedule TEXT, benefits TEXT, notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    -- Giá trị tài khoản theo từng bản sao kê của công ty bảo hiểm (khấu trừ và lãi ghi có trong năm là số in trên sao kê, có thể bỏ trống).
    CREATE TABLE IF NOT EXISTS insurance_values(
      id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL, as_of TEXT NOT NULL, value REAL NOT NULL,
      charges_year REAL, credited_year REAL, note TEXT, created_at TEXT NOT NULL, UNIQUE(contract_id,as_of)
    );
    -- Bảng quyền lợi theo hợp đồng: mỗi dòng một quyền lợi của một sản phẩm cho một người được bảo hiểm (số tiền, điều kiện, thời gian chờ, giới hạn số lần và số lần đã dùng).
    CREATE TABLE IF NOT EXISTS insurance_benefits(
      id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL, product TEXT, insured TEXT, insured_birth TEXT, category TEXT NOT NULL DEFAULT 'other',
      name TEXT NOT NULL, amount REAL, basis TEXT, conditions TEXT, waiting_days INTEGER, end_date TEXT, max_count INTEGER, used_count INTEGER NOT NULL DEFAULT 0,
      child_adjust INTEGER NOT NULL DEFAULT 0, headline INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0, notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    -- Giao dịch Firefly gán vào hợp đồng: không sửa giao dịch trong Firefly, bỏ gán chỉ là xóa dòng ở đây. kind: premium, topup, withdraw, fee, mirror (bản sao ở hồ sơ kia, không tính tổng).
    CREATE TABLE IF NOT EXISTS insurance_links(
      id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL, profile_id TEXT NOT NULL, txn_id TEXT NOT NULL, kind TEXT NOT NULL, created_at TEXT NOT NULL,
      UNIQUE(profile_id,txn_id)
    );
    -- Hồ sơ bồi thường bảo hiểm: mỗi dòng một thông báo giải quyết của công ty bảo hiểm; claim_no (nếu có) là duy nhất trong hợp đồng để không ghi trùng.
    CREATE TABLE IF NOT EXISTS insurance_claims(
      id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL, claim_no TEXT, treatment_date TEXT NOT NULL, end_date TEXT, approved_date TEXT,
      facility TEXT, diagnosis TEXT, claimed REAL NOT NULL DEFAULT 0, approved REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'approved',
      note TEXT, source TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS insurance_claims_no ON insurance_claims(contract_id,claim_no) WHERE claim_no IS NOT NULL AND claim_no<>'';
    -- Số tiền được duyệt (và số ngày) phân bổ vào từng quyền lợi, dùng để tính hạn mức còn lại.
    CREATE TABLE IF NOT EXISTS insurance_claim_lines(
      id INTEGER PRIMARY KEY AUTOINCREMENT, claim_id INTEGER NOT NULL, benefit_id INTEGER NOT NULL, amount REAL NOT NULL DEFAULT 0, days INTEGER, note TEXT
    );
    -- Bảo hiểm xã hội bắt buộc của từng hồ sơ (chỉ để xem, không tạo giao dịch Firefly): ngày sinh và giới tính quyết định tuổi nghỉ hưu và tỷ lệ hưởng.
    CREATE TABLE IF NOT EXISTS social_people(
      profile_id TEXT PRIMARY KEY, birth TEXT NOT NULL, sex TEXT NOT NULL CHECK(sex IN ('male','female')), updated_at TEXT NOT NULL
    );
    -- Các mốc mức lương đóng BHXH: từ tháng from_month (năm-tháng) mức lương đóng là salary đồng/tháng, đến khi có mốc mới hơn.
    CREATE TABLE IF NOT EXISTS social_salaries(
      id INTEGER PRIMARY KEY AUTOINCREMENT, profile_id TEXT NOT NULL, from_month TEXT NOT NULL, salary REAL NOT NULL, note TEXT, created_at TEXT NOT NULL,
      UNIQUE(profile_id,from_month)
    );
    -- Phiên đăng nhập (đăng nhập bằng tài khoản Firefly): chỉ lưu băm của mã phiên; profile_ids là các hồ sơ được xem khi không phải chủ (owner=0).
    CREATE TABLE IF NOT EXISTS auth_sessions(
      token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, owner INTEGER NOT NULL, profile_ids TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL
    );
    -- Nhật ký mỗi lượt hỏi cố vấn: ai, xem hồ sơ/nhóm nào, tốn bao nhiêu token, agent và công cụ nào đã chạy. KHÔNG lưu nội dung câu hỏi/câu trả lời/số liệu.
    -- Dùng để giới hạn lượt hỏi và chi phí theo người (sống qua lần khởi động lại) và để kiểm lại cố vấn đã đọc những phần nào.
    CREATE TABLE IF NOT EXISTS advisor_turns(
      id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, scope_id TEXT NOT NULL, started_at TEXT NOT NULL, duration_ms INTEGER NOT NULL,
      status TEXT NOT NULL, model TEXT, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      agents TEXT NOT NULL DEFAULT '[]', tools TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS advisor_turns_email_time ON advisor_turns(email,started_at);
    -- Lịch sử trò chuyện với cố vấn (người dùng chọn lưu trên server, 2026-11-09): MỖI cuộc thuộc đúng một email + một hồ sơ/nhóm (scope_id).
    -- Chỉ lưu câu hỏi và câu trả lời cuối; KHÔNG lưu kết quả công cụ, nội dung tài liệu đính kèm (chỉ tên tệp) hay đề xuất ghi sổ.
    -- Chỉ chủ email đọc được, và chỉ khi hồ sơ đó đang nằm trong tầm nhìn của phiên; tự xóa sau ADVISOR_HISTORY_DAYS ngày không hoạt động.
    CREATE TABLE IF NOT EXISTS advisor_conversations(
      id TEXT PRIMARY KEY, email TEXT NOT NULL, scope_id TEXT NOT NULL, scope_name TEXT NOT NULL, title TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, message_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS advisor_conversations_owner ON advisor_conversations(email,scope_id,updated_at);
    CREATE TABLE IF NOT EXISTS advisor_messages(
      id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('user','assistant')),
      content TEXT NOT NULL, extra TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS advisor_messages_conversation ON advisor_messages(conversation_id,id);
    -- Sổ hiếu hỉ (gifts.js): người/hộ trong sổ của một nhóm hồ sơ (owner_id = id nhóm), các dịp của nhà mình, khoản mình NHẬN (chỉ lưu ở đây,
    -- không tạo giao dịch Firefly) và liên kết tới khoản mình CHO (giao dịch Firefly; số tiền, ngày đọc lại từ Firefly, không chép).
    CREATE TABLE IF NOT EXISTS gift_people(
      id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id TEXT NOT NULL, name TEXT NOT NULL, group_label TEXT NOT NULL DEFAULT '', org TEXT, side TEXT,
      plus_one INTEGER NOT NULL DEFAULT 0, household INTEGER NOT NULL DEFAULT 0, aliases TEXT NOT NULL DEFAULT '[]', note TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(owner_id,group_label,name)
    );
    CREATE TABLE IF NOT EXISTS gift_events(
      id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, date TEXT, created_at TEXT NOT NULL,
      UNIQUE(owner_id,kind,title)
    );
    CREATE TABLE IF NOT EXISTS gift_received(
      id INTEGER PRIMARY KEY AUTOINCREMENT, person_id INTEGER NOT NULL, event_id INTEGER NOT NULL, cash REAL NOT NULL DEFAULT 0, gold_chi REAL NOT NULL DEFAULT 0,
      attendees INTEGER, confirmed INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'manual', note TEXT, updated_at TEXT NOT NULL,
      UNIQUE(person_id,event_id)
    );
    -- Một khoản chi có thể gắn nhiều người (vd. "Đám cưới Phú và Phi" khi cả hai đều có trong sổ). kind: mung (tiền mừng) | chi_phi_di (xe, trang điểm... không cộng vào số đã mừng).
    CREATE TABLE IF NOT EXISTS gift_given_links(
      person_id INTEGER NOT NULL, profile_id TEXT NOT NULL, journal_id TEXT NOT NULL, transaction_id TEXT, kind TEXT NOT NULL DEFAULT 'mung', linked_at TEXT NOT NULL,
      PRIMARY KEY(profile_id,journal_id,person_id)
    );
    -- Khoản mình đã đi KHÔNG có trong sổ thu chi (trước khi bắt đầu ghi chép, hoặc đi bằng vàng/tiền chưa ghi trước khi chốt số dư): chỉ lưu ở đây, không tạo giao dịch
    -- nên không làm lệch số dư. amount_known=0: nhớ là đã đi nhưng không nhớ bao nhiêu. date: YYYY-MM-DD, YYYY-MM, YYYY hoặc NULL. reason: truoc_so | ngoai_so | khac.
    CREATE TABLE IF NOT EXISTS gift_given_manual(
      id INTEGER PRIMARY KEY AUTOINCREMENT, person_id INTEGER NOT NULL, date TEXT, cash REAL NOT NULL DEFAULT 0, gold_chi REAL NOT NULL DEFAULT 0,
      amount_known INTEGER NOT NULL DEFAULT 1, reason TEXT NOT NULL DEFAULT 'khac', note TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS gift_given_manual_person ON gift_given_manual(person_id);
  `);
  // Bảng debt_overrides cũ chỉ cho nhóm 1/2/3: dựng lại để cho phép nhóm 5 (không thể thu hồi), giữ nguyên dữ liệu.
  const overridesSql=db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='debt_overrides'").get()?.sql||'';
  if(overridesSql&&!/IN \(1,2,3,5\)/.test(overridesSql)){
    db.exec(`BEGIN;
      CREATE TABLE debt_overrides_new(profile_id TEXT NOT NULL, account_id TEXT NOT NULL, level INTEGER NOT NULL CHECK(level IN (1,2,3,5)), since TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(profile_id,account_id));
      INSERT INTO debt_overrides_new SELECT profile_id,account_id,level,since,updated_at FROM debt_overrides;
      DROP TABLE debt_overrides; ALTER TABLE debt_overrides_new RENAME TO debt_overrides;
      COMMIT;`);
  }
  // Nâng cấp bảng cũ: thêm cột chỉ số mới nếu chưa có.
  // Loại gán cũ "writeoff" nay gọi là "fee" (chi phí công ty bảo hiểm đã trừ, đã ghi chi phí trong Firefly).
  db.exec("UPDATE insurance_links SET kind='fee' WHERE kind='writeoff'");
  // Nâng cấp bảng hợp đồng bảo hiểm: thêm cột phí ban đầu theo năm nếu chưa có.
  if(!db.prepare('PRAGMA table_info(insurance_contracts)').all().some(column=>column.name==='initial_fees'))db.exec('ALTER TABLE insurance_contracts ADD COLUMN initial_fees TEXT');
  // Sao kê thường niên của công ty bảo hiểm: kỳ sao kê, số dư đầu kỳ và từng khoản phí/lãi để đối chiếu với điều khoản hợp đồng.
  const valueColumns=new Set(db.prepare('PRAGMA table_info(insurance_values)').all().map(column=>column.name));
  for(const field of ['period_start TEXT','opening REAL','premium REAL','initial_fee REAL','allocated REAL','risk_cost REAL','admin_cost REAL','unpaid REAL'])if(!valueColumns.has(field.split(' ')[0]))db.exec(`ALTER TABLE insurance_values ADD COLUMN ${field}`);
  // Quyền lợi có hạn mức theo năm: limit_type (year, visit, day, event, pool) và pool_id (hạn mức chung mà quyền lợi này nằm trong).
  const benefitColumns=new Set(db.prepare('PRAGMA table_info(insurance_benefits)').all().map(column=>column.name));
  for(const field of ['limit_type TEXT','pool_id INTEGER'])if(!benefitColumns.has(field.split(' ')[0]))db.exec(`ALTER TABLE insurance_benefits ADD COLUMN ${field}`);
  // Mục tiêu: nhóm tài sản tính số tháng sống được (tier), lạm phát giá %/năm và ngày làm mốc giá (số tiền mục tiêu tính theo giá ngày đó); khoản góp ghi tay có người góp (id thành viên của nhóm).
  const goalColumns=new Set(db.prepare('PRAGMA table_info(goals)').all().map(column=>column.name));
  // shared_with: email (chữ thường) các người dùng được chia sẻ mục tiêu (sửa + gắn tài khoản của họ); mục tiêu vẫn thuộc hồ sơ/nhóm của người tạo (scope_id).
  for(const field of ['tier TEXT','inflation REAL','price_date TEXT','contribution TEXT','shared_with TEXT','breakdown TEXT'])if(!goalColumns.has(field.split(' ')[0]))db.exec(`ALTER TABLE goals ADD COLUMN ${field}`);
  if(!db.prepare('PRAGMA table_info(goal_entries)').all().some(column=>column.name==='contributor'))db.exec('ALTER TABLE goal_entries ADD COLUMN contributor TEXT');
  const columns=new Set(db.prepare('PRAGMA table_info(health_snapshots)').all().map(column=>column.name));
  for(const field of SNAPSHOT_FIELDS)if(!columns.has(field))db.exec(`ALTER TABLE health_snapshots ADD COLUMN ${field} REAL`);
  const upsertPrice=db.prepare('INSERT INTO market_prices(day,kind,code,value,source) VALUES(?,?,?,?,?) ON CONFLICT(day,kind,code) DO UPDATE SET value=excluded.value,source=excluded.source');
  const selectPrices=db.prepare('SELECT day,value FROM market_prices WHERE kind=? AND code=? ORDER BY day');
  // Ảnh chụp đã ghi nhận không bị ghi đè bởi bản suy ngược; trong cùng một ngày thì bản ghi nhận mới nhất thắng.
  const upsertSnapshot=db.prepare(`INSERT INTO health_snapshots(profile_id,day,source,${SNAPSHOT_FIELDS.join(',')},updated_at) VALUES(?,?,?,${SNAPSHOT_FIELDS.map(()=>'?').join(',')},?)
    ON CONFLICT(profile_id,day) DO UPDATE SET source=excluded.source,${SNAPSHOT_FIELDS.map(field=>`${field}=excluded.${field}`).join(',')},updated_at=excluded.updated_at
    WHERE health_snapshots.source='reconstructed' OR excluded.source='recorded'`);
  const selectSnapshots=db.prepare('SELECT * FROM health_snapshots WHERE profile_id=? AND day>=? ORDER BY day');
  const selectRecorded=db.prepare("SELECT 1 FROM health_snapshots WHERE profile_id=? AND day=? AND source='recorded'");
  const selectGroupBudgets=db.prepare('SELECT scope,amount FROM group_budgets WHERE group_id=?');
  const upsertGroupBudget=db.prepare('INSERT INTO group_budgets(group_id,scope,amount,updated_at) VALUES(?,?,?,?) ON CONFLICT(group_id,scope) DO UPDATE SET amount=excluded.amount,updated_at=excluded.updated_at');
  const deleteGroupBudget=db.prepare('DELETE FROM group_budgets WHERE group_id=? AND scope=?');
  const deleteGroupBudgets=db.prepare('DELETE FROM group_budgets WHERE group_id=?');
  const selectGroups=db.prepare('SELECT category,group_key FROM category_groups WHERE profile_id=?');
  const upsertGroup=db.prepare('INSERT INTO category_groups(profile_id,category,group_key,updated_at) VALUES(?,?,?,?) ON CONFLICT(profile_id,category) DO UPDATE SET group_key=excluded.group_key,updated_at=excluded.updated_at');
  const deleteGroup=db.prepare('DELETE FROM category_groups WHERE profile_id=? AND category=?');
  const deleteOverrides=db.prepare('DELETE FROM category_groups WHERE category=? AND profile_id<>?');
  const selectOverrides=db.prepare('SELECT account_id,level,since FROM debt_overrides WHERE profile_id=?');
  const upsertOverride=db.prepare('INSERT INTO debt_overrides(profile_id,account_id,level,since,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(profile_id,account_id) DO UPDATE SET level=excluded.level,since=excluded.since,updated_at=excluded.updated_at');
  const deleteOverride=db.prepare('DELETE FROM debt_overrides WHERE profile_id=? AND account_id=?');
  const transaction=work=>{db.exec('BEGIN IMMEDIATE');try{const out=work();db.exec('COMMIT');return out}catch(error){try{db.exec('ROLLBACK')}catch{}throw error}};
  // Hợp đồng bảo hiểm: cột snake_case trong bảng, camelCase ở phía ứng dụng; hai bảng danh sách (lãi cam kết, chi phí theo tuổi) lưu dạng JSON.
  const CONTRACT_FIELDS=[['profileId','profile_id'],['kind','kind'],['name','name'],['insurer','insurer'],['policyNo','policy_no'],['policyholder','policyholder'],['insured','insured'],['insuredBirth','insured_birth'],['beneficiary','beneficiary'],['startDate','start_date'],['endDate','end_date'],['status','status'],['premiumAmount','premium_amount'],['premiumPeriod','premium_period'],['anchorDate','anchor_date'],['graceDays','grace_days'],['mandatoryYears','mandatory_years'],['sumAssured','sum_assured'],['asset','asset'],['accountId','account_id'],['openingCost','opening_cost'],['assumedRate','assumed_rate'],['adminFeeMonth','admin_fee_month'],['guarantee','guarantee'],['initialFees','initial_fees'],['costSchedule','cost_schedule'],['benefits','benefits'],['notes','notes']];
  const JSON_FIELDS=new Set(['guarantee','initialFees','costSchedule']),NULLABLE_NUMBERS=new Set(['mandatoryYears','assumedRate']);
  const contractRow=row=>{const contract={id:row.id,createdAt:row.created_at,updatedAt:row.updated_at};for(const [field,column] of CONTRACT_FIELDS){const value=row[column];contract[field]=JSON_FIELDS.has(field)?JSON.parse(value||'[]'):NULLABLE_NUMBERS.has(field)?(value===null?null:Number(value)):['asset','premiumAmount','graceDays','sumAssured','openingCost','adminFeeMonth'].includes(field)?Number(value):(value??(field==='accountId'?'':null))}return contract};
  const contractParams=data=>CONTRACT_FIELDS.map(([field])=>JSON_FIELDS.has(field)?JSON.stringify(data[field]||[]):(data[field]===undefined?null:data[field]));
  const insertContract=db.prepare(`INSERT INTO insurance_contracts(${CONTRACT_FIELDS.map(([,column])=>column).join(',')},created_at,updated_at) VALUES(${CONTRACT_FIELDS.map(()=>'?').join(',')},?,?)`);
  const updateContract=db.prepare(`UPDATE insurance_contracts SET ${CONTRACT_FIELDS.map(([,column])=>`${column}=?`).join(',')},updated_at=? WHERE id=?`);
  const selectContracts=db.prepare('SELECT * FROM insurance_contracts ORDER BY id'),selectContract=db.prepare('SELECT * FROM insurance_contracts WHERE id=?');
  const selectInsuranceValues=db.prepare('SELECT * FROM insurance_values ORDER BY as_of DESC'),selectInsuranceLinks=db.prepare('SELECT * FROM insurance_links ORDER BY id');
  const upsertInsuranceValue=db.prepare('INSERT INTO insurance_values(contract_id,as_of,value,charges_year,credited_year,note,created_at,period_start,opening,premium,initial_fee,allocated,risk_cost,admin_cost,unpaid) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(contract_id,as_of) DO UPDATE SET value=excluded.value,charges_year=excluded.charges_year,credited_year=excluded.credited_year,note=excluded.note,period_start=excluded.period_start,opening=excluded.opening,premium=excluded.premium,initial_fee=excluded.initial_fee,allocated=excluded.allocated,risk_cost=excluded.risk_cost,admin_cost=excluded.admin_cost,unpaid=excluded.unpaid');
  const BENEFIT_FIELDS=[['contractId','contract_id'],['product','product'],['insured','insured'],['insuredBirth','insured_birth'],['category','category'],['name','name'],['amount','amount'],['basis','basis'],['conditions','conditions'],['waitingDays','waiting_days'],['endDate','end_date'],['maxCount','max_count'],['usedCount','used_count'],['childAdjust','child_adjust'],['headline','headline'],['sort','sort'],['notes','notes'],['limitType','limit_type'],['poolId','pool_id']];
  const benefitRow=row=>{const item={id:row.id};for(const [field,column] of BENEFIT_FIELDS)item[field]=row[column];item.childAdjust=Boolean(item.childAdjust);item.headline=Boolean(item.headline);return item};
  const benefitParams=data=>BENEFIT_FIELDS.map(([field])=>typeof data[field]==='boolean'?Number(data[field]):(data[field]===undefined?null:data[field]));
  const insertBenefit=db.prepare(`INSERT INTO insurance_benefits(${BENEFIT_FIELDS.map(([,column])=>column).join(',')},created_at,updated_at) VALUES(${BENEFIT_FIELDS.map(()=>'?').join(',')},?,?)`);
  const updateBenefit=db.prepare(`UPDATE insurance_benefits SET ${BENEFIT_FIELDS.map(([,column])=>`${column}=?`).join(',')},updated_at=? WHERE id=?`);
  const selectBenefits=db.prepare('SELECT * FROM insurance_benefits ORDER BY contract_id,sort,id'),selectBenefit=db.prepare('SELECT * FROM insurance_benefits WHERE id=?');
  const upsertInsuranceLink=db.prepare('INSERT INTO insurance_links(contract_id,profile_id,txn_id,kind,created_at) VALUES(?,?,?,?,?) ON CONFLICT(profile_id,txn_id) DO UPDATE SET contract_id=excluded.contract_id,kind=excluded.kind');
  const selectAuthSession=db.prepare('SELECT * FROM auth_sessions WHERE token_hash=?');
  // Mục tiêu: câu lệnh chuẩn bị một lần (mỗi lần xem mục tiêu đọc và ghi ảnh chụp cho mọi hồ sơ/nhóm liên quan).
  const GOAL_FIELDS='kind,name,target,start_value,start_date,target_date,monthly_plan,annual_rate,priority,icon,color,note,links,status,completed_at,tier,inflation,price_date,breakdown';
  const selectSetting=db.prepare('SELECT value FROM app_settings WHERE key=?'),upsertSetting=db.prepare('INSERT INTO app_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at');
  const goalSql={
    list:db.prepare('SELECT * FROM goals WHERE scope_id=? ORDER BY id'),
    one:db.prepare('SELECT * FROM goals WHERE scope_id=? AND id=?'),
    byId:db.prepare('SELECT * FROM goals WHERE id=?'),
    withBreakdown:db.prepare('SELECT * FROM goals WHERE breakdown IS NOT NULL ORDER BY id'),
    sharedCandidates:db.prepare("SELECT * FROM goals WHERE shared_with IS NOT NULL AND shared_with LIKE ? ORDER BY id"),
    share:db.prepare('UPDATE goals SET shared_with=?,updated_at=? WHERE id=? AND scope_id=?'),
    update:db.prepare(`UPDATE goals SET ${GOAL_FIELDS.split(',').map(field=>`${field}=?`).join(',')},updated_at=? WHERE id=? AND scope_id=?`),
    insert:db.prepare(`INSERT INTO goals(${GOAL_FIELDS},scope_id,created_at,updated_at) VALUES(${Array(GOAL_FIELDS.split(',').length+3).fill('?').join(',')})`),
    contribution:db.prepare('UPDATE goals SET contribution=?,updated_at=? WHERE id=? AND scope_id=?'),
    exists:db.prepare('SELECT 1 FROM goals WHERE id=? AND scope_id=?'),
    deleteEntries:db.prepare('DELETE FROM goal_entries WHERE goal_id=?'),
    deleteSnapshots:db.prepare('DELETE FROM goal_snapshots WHERE goal_id=?'),
    deleteEvents:db.prepare('DELETE FROM goal_events WHERE goal_id=?'),
    events:db.prepare('SELECT v.* FROM goal_events v JOIN goals g ON g.id=v.goal_id WHERE g.scope_id=? ORDER BY v.event_date,v.id'),
    addEvent:db.prepare('INSERT INTO goal_events(goal_id,event_date,kind,mode,amount,profile_id,account_id,account_name,from_profile_id,from_account_id,from_name,tx_id,note,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'),
    allActive:db.prepare("SELECT * FROM goals WHERE status='active' ORDER BY id"),
    allFollowing:db.prepare("SELECT * FROM goals WHERE status IN ('active','paused') ORDER BY id"),
    delete:db.prepare('DELETE FROM goals WHERE id=? AND scope_id=?'),
    entries:db.prepare('SELECT e.* FROM goal_entries e JOIN goals g ON g.id=e.goal_id WHERE g.scope_id=? ORDER BY e.entry_date,e.id'),
    addEntry:db.prepare('INSERT INTO goal_entries(goal_id,entry_date,amount,note,contributor,created_at) VALUES(?,?,?,?,?,?)'),
    deleteEntry:db.prepare('DELETE FROM goal_entries WHERE goal_id=? AND id=?'),
    snapshots:db.prepare('SELECT s.goal_id,s.day,s.amount FROM goal_snapshots s JOIN goals g ON g.id=s.goal_id WHERE g.scope_id=? ORDER BY s.day'),
    upsertSnapshot:db.prepare('INSERT INTO goal_snapshots(goal_id,day,amount) VALUES(?,?,?) ON CONFLICT(goal_id,day) DO UPDATE SET amount=excluded.amount')
  };
  const upsertSocialPerson=db.prepare('INSERT INTO social_people(profile_id,birth,sex,updated_at) VALUES(?,?,?,?) ON CONFLICT(profile_id) DO UPDATE SET birth=excluded.birth,sex=excluded.sex,updated_at=excluded.updated_at');
  const upsertSocialSalary=db.prepare('INSERT INTO social_salaries(profile_id,from_month,salary,note,created_at) VALUES(?,?,?,?,?) ON CONFLICT(profile_id,from_month) DO UPDATE SET salary=excluded.salary,note=excluded.note');
  const number=value=>Number.isFinite(value)?value:null;
  return {
    authSession(tokenHash){const row=selectAuthSession.get(tokenHash);return row?{tokenHash:row.token_hash,email:row.email,owner:Boolean(row.owner),profileIds:JSON.parse(row.profile_ids),expiresAt:row.expires_at}:null},
    createAuthSession({tokenHash,email,owner,profileIds,expiresAt}){const now=new Date().toISOString();db.prepare('DELETE FROM auth_sessions WHERE expires_at<=?').run(now);db.prepare('INSERT INTO auth_sessions(token_hash,email,owner,profile_ids,created_at,expires_at) VALUES(?,?,?,?,?,?)').run(tokenHash,email,owner?1:0,JSON.stringify(profileIds||[]),now,expiresAt)},
    deleteAuthSession(tokenHash){db.prepare('DELETE FROM auth_sessions WHERE token_hash=?').run(tokenHash)},
    deleteAuthSessionsOf(email){return Number(db.prepare('DELETE FROM auth_sessions WHERE email=?').run(email).changes)},
    recordAdvisorTurn({email,scopeId,startedAt,durationMs,status,model,usage={},agents=[],tools=[]}){db.prepare('INSERT INTO advisor_turns(email,scope_id,started_at,duration_ms,status,model,input_tokens,output_tokens,cache_read_tokens,agents,tools) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(email,scopeId||'',startedAt,Math.round(durationMs),status,model||null,Math.round(usage.input||0),Math.round(usage.output||0),Math.round(usage.cacheRead||0),JSON.stringify(agents),JSON.stringify(tools))},
    // Số lượt và tổng token (vào + ra) của một người từ mốc sinceIso; dùng cho giới hạn theo giờ/ngày.
    advisorUsageSince(email,sinceIso){const row=db.prepare('SELECT COUNT(*) AS turns, COALESCE(SUM(input_tokens+output_tokens),0) AS tokens FROM advisor_turns WHERE email=? AND started_at>=?').get(email,sinceIso);return {turns:Number(row.turns),tokens:Number(row.tokens)}},
    recentAdvisorTurns(limit=50){return db.prepare('SELECT email,scope_id,started_at,duration_ms,status,model,input_tokens,output_tokens,cache_read_tokens,agents,tools FROM advisor_turns ORDER BY id DESC LIMIT ?').all(Math.min(500,Math.max(1,Number(limit)||50))).map(row=>({...row,agents:JSON.parse(row.agents),tools:JSON.parse(row.tools)}))},
    // ---- Lịch sử trò chuyện với cố vấn: mọi hàm đều nhận email và chỉ chạm vào cuộc của chính email đó ----
    // Trả cuộc đã có (đúng chủ + đúng hồ sơ + chưa quá đầy) hoặc tạo cuộc mới; luôn giữ tối đa maxConversations cuộc mỗi người (xóa cuộc cũ nhất).
    advisorConversationFor({id,email,scopeId,scopeName,title,maxMessages=400,maxConversations=200}){
      const now=new Date().toISOString();
      if(id){const row=db.prepare('SELECT id,message_count FROM advisor_conversations WHERE id=? AND email=? AND scope_id=?').get(String(id),email,scopeId);if(row&&Number(row.message_count)<maxMessages)return {id:row.id,created:false}}
      const fresh=crypto.randomBytes(8).toString('hex');
      transaction(()=>{
        db.prepare('INSERT INTO advisor_conversations(id,email,scope_id,scope_name,title,created_at,updated_at,message_count) VALUES(?,?,?,?,?,?,?,0)').run(fresh,email,scopeId,String(scopeName||'').slice(0,80),String(title||'Cuộc trò chuyện').slice(0,80),now,now);
        const extra=db.prepare('SELECT id FROM advisor_conversations WHERE email=? ORDER BY updated_at DESC,created_at DESC LIMIT -1 OFFSET ?').all(email,maxConversations);
        for(const row of extra){db.prepare('DELETE FROM advisor_messages WHERE conversation_id=?').run(row.id);db.prepare('DELETE FROM advisor_conversations WHERE id=?').run(row.id)}
      });
      return {id:fresh,created:true};
    },
    appendAdvisorMessages(id,email,messages){
      const now=new Date().toISOString();let added=0;
      transaction(()=>{
        const row=db.prepare('SELECT id FROM advisor_conversations WHERE id=? AND email=?').get(String(id),email);
        if(!row)return;
        for(const item of messages){db.prepare('INSERT INTO advisor_messages(conversation_id,role,content,extra,created_at) VALUES(?,?,?,?,?)').run(row.id,item.role,String(item.content).slice(0,60_000),JSON.stringify(item.extra||{}),now);added++}
        db.prepare('UPDATE advisor_conversations SET updated_at=?,message_count=message_count+? WHERE id=?').run(now,added,row.id);
      });
      return added;
    },
    advisorConversations(email,scopeId,limit=100){return db.prepare('SELECT id,scope_id,scope_name,title,created_at,updated_at,message_count FROM advisor_conversations WHERE email=? AND scope_id=? AND message_count>0 ORDER BY updated_at DESC LIMIT ?').all(email,scopeId,Math.min(200,Math.max(1,Number(limit)||100))).map(row=>({id:row.id,scopeId:row.scope_id,scopeName:row.scope_name,title:row.title,createdAt:row.created_at,updatedAt:row.updated_at,messages:Number(row.message_count)}))},
    advisorConversation(email,scopeId,id){
      const row=db.prepare('SELECT id,scope_id,scope_name,title,created_at,updated_at FROM advisor_conversations WHERE id=? AND email=? AND scope_id=?').get(String(id),email,scopeId);
      if(!row)return null;
      return {id:row.id,scopeId:row.scope_id,scopeName:row.scope_name,title:row.title,createdAt:row.created_at,updatedAt:row.updated_at,messages:db.prepare('SELECT role,content,extra,created_at FROM advisor_messages WHERE conversation_id=? ORDER BY id').all(row.id).map(item=>({role:item.role,content:item.content,extra:JSON.parse(item.extra||'{}'),createdAt:item.created_at}))};
    },
    deleteAdvisorConversation(email,id){let removed=0;transaction(()=>{const row=db.prepare('SELECT id FROM advisor_conversations WHERE id=? AND email=?').get(String(id),email);if(!row)return;db.prepare('DELETE FROM advisor_messages WHERE conversation_id=?').run(row.id);removed=Number(db.prepare('DELETE FROM advisor_conversations WHERE id=?').run(row.id).changes)});return removed},
    // Xóa toàn bộ lịch sử của một email (mọi hồ sơ, kể cả cuộc đang bị ẩn vì hồ sơ không còn trong tầm nhìn).
    deleteAdvisorConversationsOf(email){let removed=0;transaction(()=>{db.prepare('DELETE FROM advisor_messages WHERE conversation_id IN (SELECT id FROM advisor_conversations WHERE email=?)').run(email);removed=Number(db.prepare('DELETE FROM advisor_conversations WHERE email=?').run(email).changes)});return removed},
    // Dọn cuộc không hoạt động từ cutoffIso trở về trước (giữ thời hạn lưu); trả số cuộc đã xóa.
    purgeAdvisorConversations(cutoffIso){let removed=0;transaction(()=>{db.prepare('DELETE FROM advisor_messages WHERE conversation_id IN (SELECT id FROM advisor_conversations WHERE updated_at<?)').run(cutoffIso);removed=Number(db.prepare('DELETE FROM advisor_conversations WHERE updated_at<?').run(cutoffIso).changes);db.prepare('DELETE FROM advisor_messages WHERE conversation_id NOT IN (SELECT id FROM advisor_conversations)').run()});return removed},
    recordPrices(rows){transaction(()=>{for(const row of rows)if(row.day&&Number.isFinite(row.value))upsertPrice.run(row.day,row.kind,row.code,row.value,row.source||null)})},
    priceHistory(kind,code){return selectPrices.all(kind,code).map(row=>[row.day,row.value])},
    saveSnapshots(profileId,rows){
      const now=new Date().toISOString();
      transaction(()=>{for(const row of rows)upsertSnapshot.run(profileId,row.day,row.source,...SNAPSHOT_FIELDS.map(field=>number(row[field])),now)});
    },
    snapshots(profileId,fromDay){return selectSnapshots.all(profileId,fromDay)},
    hasRecorded(profileId,day){return Boolean(selectRecorded.get(profileId,day))},
    // Nhóm dùng chung cho mọi hồ sơ (GLOBAL_SCOPE); dòng của riêng một hồ sơ, nếu có, được ưu tiên hơn.
    categoryGroups(profileId){const merged=new Map();for(const scope of [GLOBAL_SCOPE,profileId])for(const row of selectGroups.all(scope))merged.set(row.category,row.group_key);return merged},
    groupBudgets(groupId){return new Map(selectGroupBudgets.all(groupId).map(row=>[row.scope,Number(row.amount)]))},
    // amount <= 0 hoặc null = bỏ hạn mức đó.
    setGroupBudget(groupId,scope,amount){if(amount>0)upsertGroupBudget.run(groupId,scope,Math.round(amount),new Date().toISOString());else deleteGroupBudget.run(groupId,scope)},
    replaceGroupBudgets(groupId,entries){transaction(()=>{deleteGroupBudgets.run(groupId);const now=new Date().toISOString();for(const [scope,amount] of entries)if(amount>0)upsertGroupBudget.run(groupId,scope,Math.round(amount),now)})},
    globalCategoryGroups(){return new Map(selectGroups.all(GLOBAL_SCOPE).map(row=>[row.category,row.group_key]))},
    // Đặt nhóm dùng chung và xóa mọi ghi đè riêng của hồ sơ cho hạng mục đó, để chỉ còn một nguồn sự thật.
    setGlobalCategoryGroup(category,group){transaction(()=>{deleteOverrides.run(category,GLOBAL_SCOPE);if(group)upsertGroup.run(GLOBAL_SCOPE,category,group,new Date().toISOString());else deleteGroup.run(GLOBAL_SCOPE,category)})},
    setCategoryGroup(profileId,category,group){if(group)upsertGroup.run(profileId,category,group,new Date().toISOString());else deleteGroup.run(profileId,category)},
    debtOverrides(profileId){return new Map(selectOverrides.all(profileId).map(row=>[String(row.account_id),{level:Number(row.level),since:row.since}]))},
    // level null = trở về tự động theo tuổi nợ.
    setDebtOverride(profileId,accountId,level,since){if(level===null)deleteOverride.run(profileId,String(accountId));else upsertOverride.run(profileId,String(accountId),level,since,new Date().toISOString())},
    insuranceContracts(){return selectContracts.all().map(contractRow)},
    insuranceContract(id){const row=selectContract.get(id);return row?contractRow(row):null},
    saveInsuranceContract(id,data){
      const now=new Date().toISOString();
      if(id){updateContract.run(...contractParams(data),now,id);return id}
      return Number(insertContract.run(...contractParams(data),now,now).lastInsertRowid);
    },
    insuranceBenefits(){return selectBenefits.all().map(benefitRow)},
    insuranceBenefit(id){const row=selectBenefit.get(id);return row?benefitRow(row):null},
    saveInsuranceBenefit(id,data){
      const now=new Date().toISOString();
      if(id){updateBenefit.run(...benefitParams(data),now,id);return id}
      return Number(insertBenefit.run(...benefitParams(data),now,now).lastInsertRowid);
    },
    deleteInsuranceBenefit(id){transaction(()=>{db.prepare('DELETE FROM insurance_claim_lines WHERE benefit_id=?').run(id);db.prepare('UPDATE insurance_benefits SET pool_id=NULL WHERE pool_id=?').run(id);db.prepare('DELETE FROM insurance_benefits WHERE id=?').run(id)})},
    insuranceClaims(){return db.prepare('SELECT * FROM insurance_claims ORDER BY treatment_date DESC,id DESC').all().map(row=>({id:row.id,contractId:row.contract_id,claimNo:row.claim_no||'',treatmentDate:row.treatment_date,endDate:row.end_date,approvedDate:row.approved_date,facility:row.facility||'',diagnosis:row.diagnosis||'',claimed:Number(row.claimed),approved:Number(row.approved),status:row.status,note:row.note||'',source:row.source||''}))},
    insuranceClaimLines(){return db.prepare('SELECT * FROM insurance_claim_lines ORDER BY id').all().map(row=>({id:row.id,claimId:row.claim_id,benefitId:row.benefit_id,amount:Number(row.amount),days:row.days===null?null:Number(row.days),note:row.note||''}))},
    // Ghi một hồ sơ bồi thường kèm các dòng phân bổ; id null = thêm mới. Trả về id.
    saveInsuranceClaim(id,data){
      const now=new Date().toISOString();let claimId=id;
      transaction(()=>{
        const values=[data.contractId,data.claimNo||null,data.treatmentDate,data.endDate||null,data.approvedDate||null,data.facility,data.diagnosis,data.claimed,data.approved,data.status,data.note,data.source];
        if(id)db.prepare('UPDATE insurance_claims SET contract_id=?,claim_no=?,treatment_date=?,end_date=?,approved_date=?,facility=?,diagnosis=?,claimed=?,approved=?,status=?,note=?,source=?,updated_at=? WHERE id=?').run(...values,now,id);
        else claimId=Number(db.prepare('INSERT INTO insurance_claims(contract_id,claim_no,treatment_date,end_date,approved_date,facility,diagnosis,claimed,approved,status,note,source,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(...values,now,now).lastInsertRowid);
        db.prepare('DELETE FROM insurance_claim_lines WHERE claim_id=?').run(claimId);
        for(const line of data.lines)db.prepare('INSERT INTO insurance_claim_lines(claim_id,benefit_id,amount,days,note) VALUES(?,?,?,?,?)').run(claimId,line.benefitId,line.amount,line.days,line.note||'');
      });
      return claimId;
    },
    deleteInsuranceClaim(id){transaction(()=>{db.prepare('DELETE FROM insurance_claim_lines WHERE claim_id=?').run(id);db.prepare('DELETE FROM insurance_claims WHERE id=?').run(id)})},
    deleteInsuranceContract(id){transaction(()=>{db.prepare('DELETE FROM insurance_claim_lines WHERE claim_id IN (SELECT id FROM insurance_claims WHERE contract_id=?)').run(id);db.prepare('DELETE FROM insurance_claims WHERE contract_id=?').run(id);for(const table of ['insurance_values','insurance_links','insurance_benefits'])db.prepare(`DELETE FROM ${table} WHERE contract_id=?`).run(id);db.prepare('DELETE FROM insurance_contracts WHERE id=?').run(id)})},
    insuranceValues(){return selectInsuranceValues.all().map(row=>({id:row.id,contractId:row.contract_id,asOf:row.as_of,value:row.value,chargesYear:row.charges_year,creditedYear:row.credited_year,note:row.note||'',periodStart:row.period_start,opening:row.opening,premium:row.premium,initialFee:row.initial_fee,allocated:row.allocated,riskCost:row.risk_cost,adminCost:row.admin_cost,unpaid:row.unpaid}))},
    saveInsuranceValue(contractId,row){upsertInsuranceValue.run(contractId,row.asOf,row.value,row.chargesYear,row.creditedYear,row.note||'',new Date().toISOString(),row.periodStart,row.opening,row.premium,row.initialFee,row.allocated,row.riskCost,row.adminCost,row.unpaid)},
    deleteInsuranceValue(id){db.prepare('DELETE FROM insurance_values WHERE id=?').run(id)},
    insuranceLinks(){return selectInsuranceLinks.all().map(row=>({id:row.id,contractId:row.contract_id,profileId:row.profile_id,txnId:row.txn_id,kind:row.kind}))},
    // Một giao dịch chỉ thuộc một hợp đồng: gán lại thì chuyển sang hợp đồng mới.
    linkInsurance(contractId,profileId,items){const now=new Date().toISOString();transaction(()=>{for(const item of items)upsertInsuranceLink.run(contractId,profileId,String(item.txnId),item.kind,now)})},
    unlinkInsurance(id){db.prepare('DELETE FROM insurance_links WHERE id=?').run(id)},
    socialPerson(profileId){const row=db.prepare('SELECT birth,sex FROM social_people WHERE profile_id=?').get(profileId);return row?{birth:row.birth,sex:row.sex}:null},
    saveSocialPerson(profileId,{birth,sex}){upsertSocialPerson.run(profileId,birth,sex,new Date().toISOString())},
    socialSalaries(profileId){return db.prepare('SELECT id,from_month,salary,note FROM social_salaries WHERE profile_id=? ORDER BY from_month').all(profileId).map(row=>({id:row.id,fromMonth:row.from_month,salary:Number(row.salary),note:row.note||''}))},
    // Dữ liệu thô cho Health Home Wallet nhập tự động qua MCP (get_health_insurance_data): bảo hiểm con người (bỏ xe), hồ sơ
    // bồi thường, quyền lợi, số duyệt phân bổ vào quyền lợi, giá trị tài khoản mới nhất và BHXH. Cùng câu SQL Health từng
    // đọc thẳng file này (mcp/home_health/homewallet.py), để hai bên tính ra cùng một kết quả. Chỉ đọc, cả hộ.
    healthExport(){
      const all=sql=>db.prepare(sql).all().map(row=>({...row}));
      return {
        contracts:all("SELECT * FROM insurance_contracts WHERE kind <> 'vehicle' ORDER BY id"),
        claims:all("SELECT contract_id, claim_no, treatment_date, end_date, approved_date, facility, diagnosis, claimed, approved, status, note FROM insurance_claims WHERE contract_id IN (SELECT id FROM insurance_contracts WHERE kind <> 'vehicle') ORDER BY contract_id, treatment_date DESC, id DESC"),
        claim_nos:db.prepare("SELECT claim_no FROM insurance_claims WHERE claim_no <> ''").all().map(row=>row.claim_no),
        benefits:all('SELECT * FROM insurance_benefits ORDER BY contract_id, sort, id'),
        claim_lines:all("SELECT l.benefit_id, l.amount, l.days, c.contract_id, c.treatment_date FROM insurance_claim_lines l JOIN insurance_claims c ON c.id = l.claim_id WHERE c.status IN ('approved', 'partial')"),
        values:all('SELECT contract_id, as_of, value FROM insurance_values v WHERE as_of = (SELECT MAX(as_of) FROM insurance_values w WHERE w.contract_id = v.contract_id)'),
        social_people:all('SELECT profile_id, birth, sex FROM social_people'),
        social_salaries:all('SELECT profile_id, from_month, salary FROM social_salaries')
      };
    },
    saveSocialSalary(profileId,{fromMonth,salary,note}){upsertSocialSalary.run(profileId,fromMonth,salary,note||'',new Date().toISOString())},
    deleteSocialSalary(profileId,id){return Number(db.prepare('DELETE FROM social_salaries WHERE profile_id=? AND id=?').run(profileId,id).changes)},
    // ---- Cài đặt chung ----
    setting(key){const row=selectSetting.get(key);if(!row)return null;try{return JSON.parse(row.value)}catch{return null}},
    saveSetting(key,value){upsertSetting.run(key,JSON.stringify(value),new Date().toISOString())},
    // ---- Mục tiêu tài chính ----
    goals(scopeId){return goalSql.list.all(scopeId).map(goalRow)},
    goal(scopeId,id){const row=goalSql.one.get(scopeId,id);return row?goalRow(row):null},
    // Mọi mục tiêu có bảng bóc tách (ở mọi hồ sơ/nhóm): để Cài đặt biết mức tăng giá riêng nào đang được dùng.
    goalsWithBreakdown(){return goalSql.withBreakdown.all().map(goalRow)},
    // Một mục tiêu theo id, ở bất kỳ phạm vi nào: chỉ để máy chủ kiểm quyền chia sẻ (goalAccess), không trả thẳng cho người dùng.
    goalById(id){const row=goalSql.byId.get(id);return row?goalRow(row):null},
    goalsSharedWith(email){const wanted=String(email||'').trim().toLowerCase();if(!wanted)return [];return goalSql.sharedCandidates.all(`%${JSON.stringify(wanted)}%`).map(goalRow).filter(goal=>goal.sharedWith.includes(wanted))},
    setGoalShare(scopeId,id,emails){return Number(goalSql.share.run(emails.length?JSON.stringify(emails):null,new Date().toISOString(),id,scopeId).changes)},
    saveGoal(scopeId,id,data){
      const now=new Date().toISOString(),values=[data.kind,data.name,data.target,data.startValue,data.startDate,data.targetDate,data.monthlyPlan,data.annualRate,data.priority,data.icon,data.color,data.note,JSON.stringify(data.links||[]),data.status,data.completedAt||null,data.tier||null,data.inflation||null,data.priceDate||null,data.breakdown?JSON.stringify(data.breakdown):null];
      if(id){goalSql.update.run(...values,now,id,scopeId);return id}
      return Number(goalSql.insert.run(...values,scopeId,now,now).lastInsertRowid);
    },
    // Cách góp tự động hằng tháng của mục tiêu (JSON: hồ sơ, hóa đơn Firefly, tài khoản nguồn/đích, số tiền, ngày); null = góp tay.
    setGoalContribution(scopeId,id,contribution){return Number(goalSql.contribution.run(contribution?JSON.stringify(contribution):null,new Date().toISOString(),id,scopeId).changes)},
    deleteGoal(scopeId,id){let removed=0;transaction(()=>{if(!goalSql.exists.get(id,scopeId))return;goalSql.deleteEntries.run(id);goalSql.deleteSnapshots.run(id);goalSql.deleteEvents.run(id);removed=Number(goalSql.delete.run(id,scopeId).changes)});return removed},
    goalEntries(scopeId){return goalSql.entries.all(scopeId).map(row=>({id:row.id,goalId:row.goal_id,date:row.entry_date,amount:Number(row.amount),note:row.note||'',contributor:row.contributor||''}))},
    addGoalEntry(goalId,{date,amount,note,contributor}){return Number(goalSql.addEntry.run(goalId,date,amount,note||'',contributor||null,new Date().toISOString()).lastInsertRowid)},
    deleteGoalEntry(goalId,entryId){return Number(goalSql.deleteEntry.run(goalId,entryId).changes)},
    goalEvents(scopeId){return goalSql.events.all(scopeId).map(row=>({id:row.id,goalId:row.goal_id,date:row.event_date,kind:row.kind,mode:row.mode||null,amount:Number(row.amount),profileId:row.profile_id||'',accountId:row.account_id||'',accountName:row.account_name||'',fromProfileId:row.from_profile_id||'',fromAccountId:row.from_account_id||'',fromName:row.from_name||'',txId:row.tx_id||'',note:row.note||'',createdBy:row.created_by||''}))},
    addGoalEvent(goalId,event){return Number(goalSql.addEvent.run(goalId,event.date,event.kind,event.mode||null,Math.round(Number(event.amount)||0),event.profileId||null,event.accountId?String(event.accountId):null,event.accountName||null,event.fromProfileId||null,event.fromAccountId?String(event.fromAccountId):null,event.fromName||null,event.txId?String(event.txId):null,event.note||null,event.createdBy||null,new Date().toISOString()).lastInsertRowid)},
    // Mọi mục tiêu đang theo đuổi ở mọi hồ sơ/nhóm (chỉ đọc link để biết phần đang giữ chỗ trên từng tài khoản).
    activeGoals(){return goalSql.allActive.all().map(goalRow)},
    // Mọi mục tiêu đang theo đuổi (đang chạy hoặc tạm dừng: vẫn giữ tiền) ở mọi hồ sơ/nhóm: để kiểm một tài khoản có đang dành cho mục tiêu khác không.
    followingGoals(){return goalSql.allFollowing.all().map(goalRow)},
    goalSnapshots(scopeId){return goalSql.snapshots.all(scopeId).map(row=>({goalId:row.goal_id,day:row.day,amount:Number(row.amount)}))},
    recordGoalSnapshots(rows){transaction(()=>{for(const row of rows)goalSql.upsertSnapshot.run(row.goalId,row.day,row.amount)})},
    // ----- Sổ hiếu hỉ -----
    giftPeople(ownerId){return db.prepare('SELECT * FROM gift_people WHERE owner_id=? ORDER BY group_label,name').all(ownerId).map(giftPersonRow)},
    // Tên mọi người trong mọi sổ hiếu hỉ (kể cả tên gọi khác): chỉ để cố vấn che tên trước khi gửi câu hỏi cho bộ định tuyến.
    // Mọi người trong sổ hiếu hỉ (mọi sổ), mỗi người một dòng: {name, aliases} — cho Cài đặt › Bí danh và MCP.
    giftPeopleAll(){return db.prepare('SELECT name,aliases FROM gift_people ORDER BY name').all().map(row=>{let aliases=[];try{aliases=JSON.parse(row.aliases||'[]').filter(item=>typeof item==='string')}catch{}return {name:row.name,aliases}})},
    giftPeopleNames(){const names=new Set();for(const row of db.prepare('SELECT name,aliases FROM gift_people').all()){names.add(row.name);try{for(const alias of JSON.parse(row.aliases||'[]'))if(typeof alias==='string')names.add(alias)}catch{}}return [...names]},
    giftPerson(id){const row=db.prepare('SELECT * FROM gift_people WHERE id=?').get(id);return row?giftPersonRow(row):null},
    // Thêm hoặc cập nhật theo khóa (nhóm, tên): nhập lại cùng tệp không sinh bản trùng. Trả id.
    upsertGiftPerson(ownerId,person){
      const now=new Date().toISOString(),group=person.groupLabel||'';
      db.prepare(`INSERT INTO gift_people(owner_id,name,group_label,org,side,plus_one,household,aliases,note,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(owner_id,group_label,name) DO UPDATE SET org=COALESCE(excluded.org,gift_people.org),side=COALESCE(excluded.side,gift_people.side),plus_one=excluded.plus_one,household=excluded.household,note=COALESCE(excluded.note,gift_people.note),updated_at=excluded.updated_at`)
        .run(ownerId,person.name,group,person.org||null,person.side||null,Number(person.plusOne)||0,person.household?1:0,JSON.stringify(person.aliases||[]),person.note||null,now,now);
      return Number(db.prepare('SELECT id FROM gift_people WHERE owner_id=? AND group_label=? AND name=?').get(ownerId,group,person.name).id);
    },
    updateGiftPerson(id,person){
      return Number(db.prepare('UPDATE gift_people SET name=?,group_label=?,org=?,side=?,plus_one=?,household=?,aliases=?,note=?,updated_at=? WHERE id=?')
        .run(person.name,person.groupLabel||'',person.org||null,person.side||null,Number(person.plusOne)||0,person.household?1:0,JSON.stringify(person.aliases||[]),person.note||null,new Date().toISOString(),id).changes);
    },
    deleteGiftPerson(id){let removed=0;transaction(()=>{db.prepare('DELETE FROM gift_received WHERE person_id=?').run(id);db.prepare('DELETE FROM gift_given_links WHERE person_id=?').run(id);db.prepare('DELETE FROM gift_given_manual WHERE person_id=?').run(id);removed=Number(db.prepare('DELETE FROM gift_people WHERE id=?').run(id).changes)});return removed},
    // Gộp người trùng (fromId) vào người đúng (intoId) cùng sổ: chuyển khoản họ mừng (cùng dịp thì cộng dồn), liên kết khoản mình đi,
    // tên + tên gọi khác của người trùng thành tên gọi khác của người đúng, rồi xóa người trùng. Trả số mục đã chuyển.
    mergeGiftPerson(fromId,intoId){
      const from=db.prepare('SELECT * FROM gift_people WHERE id=?').get(fromId),into=db.prepare('SELECT * FROM gift_people WHERE id=?').get(intoId);
      if(!from||!into||from.owner_id!==into.owner_id||from.id===into.id)throw new Error('Không gộp được hai người này.');
      const result={received:0,links:0,manual:0};
      transaction(()=>{
        for(const row of db.prepare('SELECT * FROM gift_received WHERE person_id=?').all(fromId)){
          const target=db.prepare('SELECT * FROM gift_received WHERE person_id=? AND event_id=?').get(intoId,row.event_id);
          if(target)db.prepare('UPDATE gift_received SET cash=?,gold_chi=?,attendees=?,note=?,updated_at=? WHERE id=?').run(Number(target.cash)+Number(row.cash),Number(target.gold_chi)+Number(row.gold_chi),
            target.attendees===null&&row.attendees===null?null:Math.max(Number(target.attendees)||0,Number(row.attendees)||0),[target.note,row.note].filter(Boolean).join('; ')||null,new Date().toISOString(),target.id);
          else db.prepare('UPDATE gift_received SET person_id=? WHERE id=?').run(intoId,row.id);
          result.received++;
        }
        for(const row of db.prepare('SELECT * FROM gift_given_links WHERE person_id=?').all(fromId)){
          db.prepare('INSERT OR IGNORE INTO gift_given_links(person_id,profile_id,journal_id,transaction_id,kind,linked_at) VALUES(?,?,?,?,?,?)').run(intoId,row.profile_id,row.journal_id,row.transaction_id,row.kind,row.linked_at);
          result.links++;
        }
        result.manual=Number(db.prepare('UPDATE gift_given_manual SET person_id=? WHERE person_id=?').run(intoId,fromId).changes);
        const parse=text=>{try{return JSON.parse(text||'[]')}catch{return []}};
        const key=value=>String(value).normalize('NFC').toLowerCase().trim();
        const seen=new Set([key(into.name)]),aliases=[];
        for(const alias of [...parse(into.aliases),from.name,...parse(from.aliases)]){const k=key(alias);if(k&&!seen.has(k)){seen.add(k);aliases.push(alias)}}
        const note=[into.note,from.note].filter(Boolean).join('; ')||null;
        db.prepare('UPDATE gift_people SET aliases=?,note=?,org=COALESCE(org,?),updated_at=? WHERE id=?').run(JSON.stringify(aliases.slice(0,20)),note,from.org,new Date().toISOString(),intoId);
        db.prepare('DELETE FROM gift_received WHERE person_id=?').run(fromId);db.prepare('DELETE FROM gift_given_links WHERE person_id=?').run(fromId);db.prepare('DELETE FROM gift_people WHERE id=?').run(fromId);
      });
      return result;
    },
    giftEvents(ownerId){return db.prepare('SELECT * FROM gift_events WHERE owner_id=? ORDER BY date,id').all(ownerId).map(row=>({id:row.id,ownerId:row.owner_id,kind:row.kind,title:row.title,date:row.date||null}))},
    // Dịp của nhà mình theo (loại, tiêu đề); có rồi thì cập nhật ngày. Trả id.
    saveGiftEvent(ownerId,{kind,title,date}){
      db.prepare('INSERT INTO gift_events(owner_id,kind,title,date,created_at) VALUES(?,?,?,?,?) ON CONFLICT(owner_id,kind,title) DO UPDATE SET date=COALESCE(excluded.date,gift_events.date)').run(ownerId,kind,title,date||null,new Date().toISOString());
      return Number(db.prepare('SELECT id FROM gift_events WHERE owner_id=? AND kind=? AND title=?').get(ownerId,kind,title).id);
    },
    updateGiftEvent(ownerId,id,{title,date}){return Number(db.prepare('UPDATE gift_events SET title=?,date=? WHERE id=? AND owner_id=?').run(title,date||null,id,ownerId).changes)},
    giftReceived(ownerId){return db.prepare('SELECT r.* FROM gift_received r JOIN gift_people p ON p.id=r.person_id WHERE p.owner_id=?').all(ownerId).map(row=>({id:row.id,personId:row.person_id,eventId:row.event_id,cash:Number(row.cash)||0,gold:Number(row.gold_chi)||0,attendees:row.attendees===null?null:Number(row.attendees),confirmed:Boolean(row.confirmed),source:row.source,note:row.note||''}))},
    upsertGiftReceived(personId,eventId,{cash=0,gold=0,attendees=null,confirmed=false,source='manual',note=null}){
      db.prepare(`INSERT INTO gift_received(person_id,event_id,cash,gold_chi,attendees,confirmed,source,note,updated_at) VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(person_id,event_id) DO UPDATE SET cash=excluded.cash,gold_chi=excluded.gold_chi,attendees=excluded.attendees,confirmed=excluded.confirmed,source=excluded.source,note=excluded.note,updated_at=excluded.updated_at`)
        .run(personId,eventId,Number(cash)||0,Number(gold)||0,attendees===null||attendees===undefined?null:Number(attendees),confirmed?1:0,source,note,new Date().toISOString());
    },
    deleteGiftReceived(personId,eventId){return Number(db.prepare('DELETE FROM gift_received WHERE person_id=? AND event_id=?').run(personId,eventId).changes)},
    giftLinks(ownerId){return db.prepare('SELECT l.* FROM gift_given_links l JOIN gift_people p ON p.id=l.person_id WHERE p.owner_id=?').all(ownerId).map(row=>({personId:row.person_id,profileId:row.profile_id,journalId:row.journal_id,transactionId:row.transaction_id||null,kind:row.kind,linkedAt:row.linked_at}))},
    linkGift({personId,profileId,journalId,transactionId=null,kind='mung'}){
      db.prepare('INSERT INTO gift_given_links(person_id,profile_id,journal_id,transaction_id,kind,linked_at) VALUES(?,?,?,?,?,?) ON CONFLICT(profile_id,journal_id,person_id) DO UPDATE SET kind=excluded.kind,transaction_id=COALESCE(excluded.transaction_id,gift_given_links.transaction_id)')
        .run(personId,String(profileId),String(journalId),transactionId?String(transactionId):null,kind,new Date().toISOString());
    },
    giftManual(ownerId){return db.prepare('SELECT m.* FROM gift_given_manual m JOIN gift_people p ON p.id=m.person_id WHERE p.owner_id=? ORDER BY m.id').all(ownerId).map(row=>({id:Number(row.id),personId:Number(row.person_id),date:row.date||null,cash:Number(row.cash)||0,gold:Number(row.gold_chi)||0,known:Boolean(row.amount_known),reason:row.reason||'khac',note:row.note||''}))},
    // Thêm (id rỗng) hoặc sửa một khoản ghi tay của một người. Trả id.
    saveGiftManual(personId,{date,cash,gold,known,reason,note},id=null){
      const now=new Date().toISOString(),values=[date||null,known?Number(cash)||0:0,known?Number(gold)||0:0,known?1:0,reason||'khac',note||null];
      if(id)return Number(db.prepare('UPDATE gift_given_manual SET date=?,cash=?,gold_chi=?,amount_known=?,reason=?,note=?,updated_at=? WHERE id=? AND person_id=?').run(...values,now,id,personId).changes)?Number(id):0;
      return Number(db.prepare('INSERT INTO gift_given_manual(person_id,date,cash,gold_chi,amount_known,reason,note,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run(personId,...values,now,now).lastInsertRowid);
    },
    deleteGiftManual(personId,id){return Number(db.prepare('DELETE FROM gift_given_manual WHERE id=? AND person_id=?').run(id,personId).changes)},
    unlinkGift({personId,profileId,journalId}){return Number(db.prepare('DELETE FROM gift_given_links WHERE person_id=? AND profile_id=? AND journal_id=?').run(personId,String(profileId),String(journalId)).changes)},
    close(){db.close()}
  };
}
function giftPersonRow(row){let aliases=[];try{aliases=JSON.parse(row.aliases||'[]')}catch{}return {id:row.id,ownerId:row.owner_id,name:row.name,groupLabel:row.group_label||'',org:row.org||'',side:row.side||'',plusOne:Number(row.plus_one)||0,household:Boolean(row.household),aliases,note:row.note||''}}

module.exports={openDatabase,GLOBAL_SCOPE};
