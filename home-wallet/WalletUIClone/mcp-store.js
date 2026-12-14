// Kho dữ liệu của máy chủ MCP (cùng tệp SQLite với Wallet UI, bảng riêng tiền tố mcp_).
// Mô hình: một "grant" = một kết nối được cấp quyền (một nền tảng chat hoặc một token cố định), gắn với MỘT email Home Wallet và chụp lại quyền xem của email đó lúc cấp.
// Token gửi cho nền tảng chỉ là bí mật của MCP; KHÔNG phải phiên đăng nhập web. Chỉ lưu băm SHA-256 của token, mã ghép nối và mã OAuth.
const crypto=require('crypto');
const {DatabaseSync}=require('node:sqlite');

const hash=value=>crypto.createHash('sha256').update(String(value)).digest('hex');
const iso=ms=>new Date(ms).toISOString();
const DAY=86_400_000;
// Bảng chữ cái bỏ các ký tự dễ nhầm (0/O, 1/I/L) để người dùng gõ mã ghép nối từ màn hình sang trình duyệt.
const CODE_ALPHABET='ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const randomCode=length=>Array.from(crypto.randomBytes(length),byte=>CODE_ALPHABET[byte%CODE_ALPHABET.length]).join('');
const normalizeCode=value=>String(value||'').toUpperCase().replace(/[^A-Z0-9]/g,'');

function openMcpStore(file){
  const db=new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=NORMAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS mcp_grants(
      id TEXT PRIMARY KEY, email TEXT NOT NULL, owner INTEGER NOT NULL, profile_ids TEXT NOT NULL, label TEXT NOT NULL,
      can_write INTEGER NOT NULL DEFAULT 0, allowed_scopes TEXT, via TEXT NOT NULL, client_id TEXT,
      created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT, revoked_reason TEXT, last_used_at TEXT
    );
    CREATE TABLE IF NOT EXISTS mcp_tokens(
      token_hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('access','refresh')), expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mcp_tokens_grant ON mcp_tokens(grant_id);
    -- Mã ghép nối dùng một lần, tạo bằng lệnh trên máy chủ (mcp-admin.js pair); người dùng nhập vào trang cấp quyền OAuth. Không ai tạo được mã từ internet.
    CREATE TABLE IF NOT EXISTS mcp_pairings(
      code_hash TEXT PRIMARY KEY, email TEXT NOT NULL, owner INTEGER NOT NULL, profile_ids TEXT NOT NULL, label TEXT NOT NULL,
      can_write INTEGER NOT NULL DEFAULT 0, allowed_scopes TEXT, days INTEGER NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT
    );
    CREATE TABLE IF NOT EXISTS mcp_clients(
      client_id TEXT PRIMARY KEY, name TEXT, redirect_uris TEXT NOT NULL, created_at TEXT NOT NULL
    );
    -- Nhật ký truy cập: ai (kết nối nào), công cụ nào, hồ sơ nào, kết quả; KHÔNG lưu tham số hay số liệu.
    CREATE TABLE IF NOT EXISTS mcp_audit(
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, grant_id TEXT NOT NULL, email TEXT NOT NULL, label TEXT,
      tool TEXT NOT NULL, scope TEXT, ok INTEGER NOT NULL, ms INTEGER NOT NULL, detail TEXT
    );
    CREATE INDEX IF NOT EXISTS mcp_audit_time ON mcp_audit(at);
  `);
  // Phạm vi mặc định và chế độ riêng tư theo từng kết nối; thêm cột cho cơ sở dữ liệu cũ (chạy lại vô hại).
  for(const table of ['mcp_grants','mcp_pairings']){
    const cols=db.prepare(`PRAGMA table_info(${table})`).all();
    if(!cols.some(column=>column.name==='default_scope'))db.exec(`ALTER TABLE ${table} ADD COLUMN default_scope TEXT`);
    if(!cols.some(column=>column.name==='privacy_mode'))db.exec(`ALTER TABLE ${table} ADD COLUMN privacy_mode TEXT`);
  }
  // Token dịch vụ (vd. Health Home Wallet): danh sách công cụ được mở; NULL = kết nối thường.
  if(!db.prepare('PRAGMA table_info(mcp_grants)').all().some(column=>column.name==='tools'))db.exec('ALTER TABLE mcp_grants ADD COLUMN tools TEXT');

  const grantOf=row=>row?{id:row.id,email:row.email,owner:Boolean(row.owner),profileIds:JSON.parse(row.profile_ids),label:row.label,canWrite:Boolean(row.can_write),allowedScopes:row.allowed_scopes?JSON.parse(row.allowed_scopes):null,defaultScope:row.default_scope||null,privacyMode:row.privacy_mode||null,tools:row.tools?JSON.parse(row.tools):null,via:row.via,clientId:row.client_id||null,createdAt:row.created_at,expiresAt:row.expires_at,revokedAt:row.revoked_at||null,revokedReason:row.revoked_reason||null,lastUsedAt:row.last_used_at||null}:null;
  const active=(grant,at=Date.now())=>Boolean(grant)&&!grant.revokedAt&&Date.parse(grant.expiresAt)>at;
  const selectGrant=db.prepare('SELECT * FROM mcp_grants WHERE id=?');

  function transaction(work){
    db.exec('BEGIN IMMEDIATE');
    try{const out=work();db.exec('COMMIT');return out}catch(error){try{db.exec('ROLLBACK')}catch{}throw error}
  }
  function insertGrant({email,owner,profileIds,label,canWrite,allowedScopes,defaultScope,privacyMode,via,clientId,days,tools}){
    const id=`g_${crypto.randomBytes(6).toString('hex')}`,created=Date.now();
    db.prepare('INSERT INTO mcp_grants(id,email,owner,profile_ids,label,can_write,allowed_scopes,default_scope,privacy_mode,via,client_id,created_at,expires_at,tools) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id,email,owner?1:0,JSON.stringify(profileIds||[]),String(label||'Kết nối MCP').slice(0,80),canWrite?1:0,allowedScopes&&allowedScopes.length?JSON.stringify(allowedScopes):null,defaultScope?String(defaultScope).slice(0,80):null,privacyMode==='strict'||privacyMode==='off'?privacyMode:null,via,clientId||null,iso(created),iso(created+days*DAY),tools&&tools.length?JSON.stringify(tools):null);
    return grantOf(selectGrant.get(id));
  }
  function insertToken(grantId,kind,prefix,ttlMs){
    const raw=`${prefix}${crypto.randomBytes(32).toString('base64url')}`;
    db.prepare('INSERT INTO mcp_tokens(token_hash,grant_id,kind,expires_at) VALUES(?,?,?,?)').run(hash(raw),grantId,kind,iso(Date.now()+ttlMs));
    return raw;
  }

  return {
    hash,randomCode,normalizeCode,active,
    // Quyền xem của một email theo phiên đăng nhập web gần nhất (owner + danh sách hồ sơ): nguồn sự thật là bảng auth_sessions của Wallet UI.
    sessionSnapshot(email){
      const row=db.prepare('SELECT owner,profile_ids FROM auth_sessions WHERE email=? ORDER BY created_at DESC LIMIT 1').get(String(email||'').trim().toLowerCase());
      return row?{owner:Boolean(row.owner),profileIds:JSON.parse(row.profile_ids)}:null;
    },
    // Token cố định (Claude Code, Cursor, tích hợp tự viết...): một grant + một access token sống tới hết hạn grant.
    createStaticToken(options){
      return transaction(()=>{
        const grant=insertGrant({...options,via:'token'});
        return {grant,token:insertToken(grant.id,'access','fwmcp_',options.days*DAY)};
      });
    },
    // Token dịch vụ cho một thành phần khác trên máy chủ (vd. Health Home Wallet nhập bảo hiểm): chỉ đọc, chỉ các công cụ trong `tools`,
    // riêng tư off (dữ liệu của chính gia đình chủ, đi trong máy chủ). Không bị thu hồi khi chủ "Đăng xuất mọi thiết bị" hay khi khởi động lại;
    // chỉ ngừng khi hết hạn hoặc bị thu hồi bằng mcp-admin.js revoke.
    createServiceToken({email,owner,profileIds,label,tools,days}){
      if(!Array.isArray(tools)||!tools.length)throw new Error('Token dịch vụ cần ít nhất một công cụ.');
      return transaction(()=>{
        const grant=insertGrant({email,owner,profileIds,label,canWrite:false,allowedScopes:null,defaultScope:null,privacyMode:'off',via:'service',days,tools});
        return {grant,token:insertToken(grant.id,'access','fwsv_',days*DAY)};
      });
    },
    createPairing({email,owner,profileIds,label,canWrite,allowedScopes,defaultScope,privacyMode,days,ttlMs=10*60_000}){
      const code=randomCode(10),now=Date.now();
      db.prepare('DELETE FROM mcp_pairings WHERE expires_at<=? OR used_at IS NOT NULL').run(iso(now));
      db.prepare('INSERT INTO mcp_pairings(code_hash,email,owner,profile_ids,label,can_write,allowed_scopes,default_scope,privacy_mode,days,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(hash(code),email,owner?1:0,JSON.stringify(profileIds||[]),label,canWrite?1:0,allowedScopes&&allowedScopes.length?JSON.stringify(allowedScopes):null,defaultScope?String(defaultScope).slice(0,80):null,privacyMode==='strict'||privacyMode==='off'?privacyMode:null,days,iso(now),iso(now+ttlMs));
      return {code,expiresAt:iso(now+ttlMs)};
    },
    // Dùng mã: nguyên tử và chỉ một lần. Trả bản mẫu quyền hoặc null (sai, hết hạn, đã dùng).
    consumePairing(code){
      const normalized=normalizeCode(code);
      if(normalized.length!==10)return null;
      const row=db.prepare('UPDATE mcp_pairings SET used_at=? WHERE code_hash=? AND used_at IS NULL AND expires_at>? RETURNING *').get(iso(Date.now()),hash(normalized),iso(Date.now()));
      return row?{email:row.email,owner:Boolean(row.owner),profileIds:JSON.parse(row.profile_ids),label:row.label,canWrite:Boolean(row.can_write),allowedScopes:row.allowed_scopes?JSON.parse(row.allowed_scopes):null,defaultScope:row.default_scope||null,privacyMode:row.privacy_mode||null,days:row.days}:null;
    },
    // Đổi mã OAuth lấy cặp access (1 giờ) + refresh (tối đa 90 ngày, không quá hạn grant).
    createOAuthGrant(template,clientId){
      return transaction(()=>{
        const grant=insertGrant({...template,via:'oauth',clientId});
        return {grant,...issueOAuthTokens(grant)};
      });
    },
    // Xoay refresh token: token cũ bị xóa ngay, dùng lại là vô hiệu.
    rotateRefresh(refreshToken,clientId){
      return transaction(()=>{
        const row=db.prepare("SELECT * FROM mcp_tokens WHERE token_hash=? AND kind='refresh'").get(hash(refreshToken));
        if(!row)return null;
        db.prepare('DELETE FROM mcp_tokens WHERE token_hash=?').run(row.token_hash);
        const grant=grantOf(selectGrant.get(row.grant_id));
        if(Date.parse(row.expires_at)<=Date.now()||!active(grant)||(grant.clientId&&clientId&&grant.clientId!==clientId))return null;
        return {grant,...issueOAuthTokens(grant)};
      });
    },
    // Tra token gửi lên /mcp: trả {grant} nếu là access token còn hạn của grant còn hiệu lực.
    authenticate(rawToken){
      if(typeof rawToken!=='string'||rawToken.length<20||rawToken.length>200)return null;
      const row=db.prepare("SELECT * FROM mcp_tokens WHERE token_hash=? AND kind='access'").get(hash(rawToken));
      if(!row||Date.parse(row.expires_at)<=Date.now())return null;
      const grant=grantOf(selectGrant.get(row.grant_id));
      return active(grant)?{grant}:null;
    },
    touch(grantId){db.prepare('UPDATE mcp_grants SET last_used_at=? WHERE id=?').run(iso(Date.now()),grantId)},
    grant:id=>grantOf(selectGrant.get(id)),
    listGrants({includeRevoked=false}={}){return db.prepare(`SELECT * FROM mcp_grants ${includeRevoked?'':'WHERE revoked_at IS NULL AND expires_at>?'} ORDER BY created_at DESC`).all(...(includeRevoked?[]:[iso(Date.now())])).map(grantOf)},
    // Thu hồi: grant không dùng được nữa và mọi token của nó bị xóa. Trả số grant vừa thu hồi.
    revoke({id,email,all},reason='admin'){
      return transaction(()=>{
        const rows=all?db.prepare('SELECT id FROM mcp_grants WHERE revoked_at IS NULL').all():email?db.prepare('SELECT id FROM mcp_grants WHERE revoked_at IS NULL AND email=?').all(email):db.prepare('SELECT id FROM mcp_grants WHERE revoked_at IS NULL AND id=?').all(id);
        for(const row of rows){
          db.prepare('UPDATE mcp_grants SET revoked_at=?,revoked_reason=? WHERE id=?').run(iso(Date.now()),reason,row.id);
          db.prepare('DELETE FROM mcp_tokens WHERE grant_id=?').run(row.id);
        }
        return rows.length;
      });
    },
    // Thu hồi cả kết nối của một token (access hoặc refresh) — dùng cho điểm cuối /oauth/revoke.
    revokeToken(rawToken,reason='revoked'){
      const row=db.prepare('SELECT grant_id FROM mcp_tokens WHERE token_hash=?').get(hash(rawToken));
      return row?this.revoke({id:row.grant_id},reason):0;
    },
    // Khách hàng OAuth đăng ký động (DCR). Giữ tối đa maxClients, xóa cái cũ nhất.
    registerClient({name,redirectUris},maxClients=300){
      const id=`fwc_${crypto.randomBytes(12).toString('hex')}`;
      db.prepare('INSERT INTO mcp_clients(client_id,name,redirect_uris,created_at) VALUES(?,?,?,?)').run(id,String(name||'').slice(0,80)||null,JSON.stringify(redirectUris),iso(Date.now()));
      db.prepare('DELETE FROM mcp_clients WHERE client_id IN (SELECT client_id FROM mcp_clients ORDER BY created_at DESC LIMIT -1 OFFSET ?)').run(maxClients);
      return id;
    },
    client(clientId){const row=db.prepare('SELECT * FROM mcp_clients WHERE client_id=?').get(String(clientId||''));return row?{id:row.client_id,name:row.name,redirectUris:JSON.parse(row.redirect_uris)}:null},
    audit({grant,tool,scope,ok,ms,detail}){db.prepare('INSERT INTO mcp_audit(at,grant_id,email,label,tool,scope,ok,ms,detail) VALUES(?,?,?,?,?,?,?,?,?)').run(iso(Date.now()),grant.id,grant.email,grant.label,tool,scope||null,ok?1:0,Math.round(ms),detail?String(detail).slice(0,200):null)},
    recentAudit(limit=50){return db.prepare('SELECT at,grant_id AS grantId,email,label,tool,scope,ok,ms,detail FROM mcp_audit ORDER BY id DESC LIMIT ?').all(Math.min(500,Math.max(1,Number(limit)||50))).map(row=>({...row,ok:Boolean(row.ok)}))},
    // Dọn dữ liệu hết hạn: token, mã ghép nối, nhật ký quá retentionDays ngày.
    purge(retentionDays=90){
      const now=iso(Date.now());
      db.prepare('DELETE FROM mcp_tokens WHERE expires_at<=?').run(now);
      db.prepare('DELETE FROM mcp_pairings WHERE expires_at<=? OR used_at IS NOT NULL').run(now);
      db.prepare('DELETE FROM mcp_audit WHERE at<?').run(iso(Date.now()-retentionDays*DAY));
    },
    close(){db.close()}
  };

  function issueOAuthTokens(grant){
    const left=Date.parse(grant.expiresAt)-Date.now();
    return {accessToken:insertToken(grant.id,'access','fwat_',Math.min(3600_000,left)),refreshToken:insertToken(grant.id,'refresh','fwrt_',Math.min(90*DAY,left)),expiresIn:Math.floor(Math.min(3600_000,left)/1000)};
  }
}

module.exports={openMcpStore,hash,normalizeCode,CODE_ALPHABET};
