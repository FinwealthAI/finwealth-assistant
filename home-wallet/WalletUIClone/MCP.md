# Home Wallet MCP: nối sổ tài chính vào nền tảng chat

Máy chủ MCP cho phép Claude, ChatGPT, Cursor, VS Code... đọc (và, nếu bạn cho phép, ghi) sổ Home Wallet bằng chính bộ công cụ của trang **Cố vấn tài chính**: tổng quan, tài sản ròng, giao dịch, ngân sách, nợ, thẻ tín dụng, đầu tư, bảo hiểm, BHXH, khoản sắp đến hạn, máy tính tài chính, đối chiếu sao kê thẻ.

```
Nền tảng chat ──(MCP, Bearer token / OAuth)──▶ wallet_mcp ──(API của app, phiên riêng)──▶ wallet_ui ──▶ Firefly
 Claude, ChatGPT,        :8082                  mcp-server.js                              server.js (quyết định quyền xem)
 Cursor, VS Code...
```

Mã nguồn: `mcp-server.js` (HTTP, xác thực, chạy công cụ), `mcp-protocol.js` (JSON-RPC, hai thế hệ giao thức), `mcp-tools.js` (danh mục công cụ, lời nhắc), `mcp-privacy.js` (bảo mật PII 4 lớp), `mcp-oauth.js` (OAuth), `mcp-store.js` (bảng `mcp_*`), `mcp-admin.js` (lệnh quản trị), `mcp-stdio.js` (cầu nối stdio). Không thêm thư viện ngoài.

## Mô hình an toàn

- **Token MCP không phải phiên đăng nhập web.** Máy chủ MCP không có token Firefly và không tự đọc dữ liệu; nó gọi API của wallet-ui bằng một phiên riêng (6 giờ, tự cấp lại) mang đúng quyền xem của email đã gắn với kết nối. Chủ/không chủ, hồ sơ, nhóm, Quỹ dự trữ... vẫn do `server.js` quyết ở một chỗ, giống Cố vấn. Lộ token MCP chỉ cho làm được những gì công cụ MCP cho phép, không mở được giao diện web.
- **Mặc định CHỈ ĐỌC.** Công cụ ghi sổ chỉ xuất hiện khi tạo kết nối với `--write`; kể cả khi đó vẫn hai bước (`propose_*` lập đề xuất, người dùng đồng ý trong cuộc trò chuyện, `confirm_proposal` mới ghi). Đề xuất của kết nối này không xác nhận được từ kết nối khác. Giao dịch ghi kèm tag `homewallet-source:ai`.
- **Giới hạn hồ sơ theo kết nối** (`--profiles "Bích"`): nền tảng chỉ thấy các hồ sơ/nhóm liệt kê; Quỹ dự trữ và nhóm gộp không tồn tại với nó. Lưu ý nhóm (vd. "Cả nhà") gộp số của cả thành viên: chỉ cho phép nhóm khi chấp nhận lộ số gộp đó.
- **Phạm vi mặc định** (`--default "Cả nhà"`): công cụ ĐỌC không truyền `scope` dùng phạm vi này. Không đặt thì tự chọn nhóm gia đình: nhóm chứa hồ sơ riêng của email, KHÔNG chứa hồ sơ quỹ riêng, đông thành viên nhất (Bích → Cả nhà, Giang → Cả nhà); không có nhóm nào thì hồ sơ riêng. Công cụ GHI và đối chiếu sao kê không truyền `scope` luôn dùng hồ sơ riêng của email. `list_scopes` trả `default` (phạm vi đọc) và `current` (hồ sơ ghi).
- **Quyền chụp lúc cấp**, từ lần đăng nhập web gần nhất của email. wallet-ui đối chiếu lại quyền đó với chủ token hiện tại của từng hồ sơ ở mỗi lần gọi (làm mới tối đa 10 phút/lần), nên **rút quyền** (đổi token hồ sơ, bỏ quyền chủ Firefly) có hiệu lực cho cả MCP mà không phải thu hồi kết nối; mất hết quyền thì kết nối tự bị thu hồi ở lần gọi kế tiếp. **Thêm** quyền thì không tự mở rộng: cấp lại kết nối.
- **Thu hồi ngay**: `mcp-admin.js revoke`. "Đăng xuất mọi thiết bị" trong app cũng chặn MCP: phiên riêng bị xóa nên lần gọi kế tiếp tự thu hồi kết nối. Riêng token dịch vụ (`mcp-admin.js service`) không bị thu hồi theo cách này; muốn chặn thì `revoke`.
- **Nhật ký** `mcp_audit`: kết nối nào, công cụ nào, hồ sơ nào, thành công không. Không lưu tham số hay số liệu. Giới hạn 60 lượt gọi công cụ mỗi phút mỗi kết nối.
- **Chỉ băm được lưu**: token, mã ghép nối, refresh token.
- Kiểm tra `Host` và `Origin` (chống DNS rebinding), cổng chỉ công bố ở `127.0.0.1` và IP Tailscale như wallet-ui. Kết quả công cụ bọc trong `<ket_qua_cong_cu>` và thoát ký tự `<`, nên diễn giải giao dịch chứa chữ giống chỉ thị không thoát ra ngoài khối dữ liệu.

**Dữ liệu đi đâu & bảo mật PII 4 lớp (`MCP_PRIVACY_MODE=strict`, mặc định bật).** Khác với trang Cố vấn nội bộ (giữ nguyên toàn bộ dữ liệu để dùng với AI local), khi nối MCP vào claude.ai / ChatGPT / Cursor thì dữ liệu đi qua 4 lớp bảo vệ tại `mcp-privacy.js`:
1. **Bí danh hoá chỉ tên thành viên:** hồ sơ cá nhân, người được bảo hiểm, con cái được đổi sang bí danh theo thứ tự (đặt ở Cài đặt › Bí danh): hồ sơ đã nối với một người ở comm-radar, tên trùng trong bảng bí danh chung của comm-radar, rồi bí danh riêng ở ví (hoặc `MCP_MEMBER_ALIASES` cũ); người trong sổ vay nợ / hiếu hỉ đã nối với một người ở comm-radar (Cài đặt › Bí danh, mục Người liên quan) dùng bí danh của người đó; ai chưa có bí danh ở cả hai nơi thì **giữ tên thật** (không còn mã tự sinh `P1`, `P2`). Mỗi hồ sơ có id mờ (`p1`, `p2`…). Tên nhóm/quỹ (như `Cả nhà`, `Quỹ dự trữ`, hồ sơ chung) **giữ nguyên**. Tham số `scope` nhận tên hiển thị (bí danh, hoặc tên nếu chưa có bí danh)/id mờ của thành viên hoặc tên nhóm — từ chối tên thật của người đã có bí danh và không liệt kê tên trong thông báo lỗi.
2. **Cắt / che định danh tài chính & hành chính:** ẩn ngày sinh chính xác (giữ tuổi), email, số hợp đồng bảo hiểm (`policyNo` → `hasPolicyNo: true`), mã bồi thường (`claimNo` → `hasClaimNo: true`), tên chủ hợp đồng/người thụ hưởng, `ref.last4`/`ref.accountNo` của thẻ, tên file đính kèm, còn tên đối tác vay/cho vay dùng bí danh nếu có, không thì giữ tên. **Toàn bộ số liệu tài chính (số dư, số tiền, tỷ lệ %, ngày giao dịch, quyền lợi, ước tính lương hưu…) được giữ nguyên.**
3. **Quét & che PII đệ quy trên mọi JSON, diễn giải tự do và thông báo lỗi:** tự nạp động tên thật, ngày sinh, số hợp đồng, mã bồi thường, email từ SQLite; che thêm SĐT VN (`[SDT]`), CCCD/CMND (`[CCCD]`), BHYT (`[BHYT]`), email (`[EMAIL]`), địa chỉ có nhãn (`[ĐỊA_CHỈ]`), STK/số thẻ/mã TK CK (`[STK]`) mà không làm hỏng số tiền, tỷ lệ %, ngày giao dịch hay tên cửa hàng (`PAYOO-...`).
4. **Chặn công cụ nhạy cảm khi `strict`:** ẩn toàn bộ công cụ ghi sổ (`propose_*`, `confirm_proposal`, `discard_proposal`), `audit_card_statement`, `audit_account_statement`, `get_health_insurance_data` và `tra_so_hieu_hi` (có thể mở lại riêng bằng `MCP_PRIVACY_HIDE_HIEU_HI=0`). Có thể ghi đè chế độ riêng tư theo từng kết nối bằng `mcp-admin.js ... --privacy off|strict`. Hãy kết hợp `--profiles` để loại phần không muốn rời máy.

## Bật dịch vụ

```bash
cd firefly-iii
docker compose up -d --build wallet-mcp
docker logs wallet_mcp --tail 3     # "Home Wallet MCP listening on 0.0.0.0:8090"
```

`wallet-ui` không cần build lại. Dịch vụ nghe ở `127.0.0.1:8082` và địa chỉ Tailscale của máy chạy stack (vd. `IP-MAY-CHU:8082`), chung tệp SQLite `import/db` với wallet-ui. Điều kiện: email đã đăng nhập Home Wallet ít nhất một lần (để chụp quyền).

## Tạo kết nối

**Token cố định**: cho Claude Code, Cursor, VS Code, Claude Desktop, tích hợp tự viết. Token chỉ hiện một lần.

```bash
docker exec -it wallet_mcp node mcp-admin.js token --email ban@example.com --label "Claude Code" [--write] [--profiles "Bích"] [--default "Cả nhà"] [--days 90]
```

**Mã ghép nối** (10 phút, dùng một lần): cho nền tảng dùng OAuth (claude.ai, ChatGPT). Bạn nhập mã vào trang "Kết nối với Home Wallet" hiện ra khi thêm kết nối; không có mật khẩu nào đi qua mạng.

```bash
docker exec -it wallet_mcp node mcp-admin.js pair --email ban@example.com --label "Claude web" [--write] [--profiles "Bích"] [--default "Cả nhà"]
```

**Token dịch vụ**: cho một thành phần khác trên cùng máy chủ gọi Ví qua MCP (hiện có Health Home Wallet nhập bảo hiểm và BHXH). Chỉ tạo bằng email chủ, chỉ mở đúng các công cụ đọc liệt kê ở `--tools`, không có công cụ ghi và prompt, luôn đọc đủ dữ liệu (riêng tư `off`) kể cả khi máy chủ đặt `strict`. Khác token thường: "Đăng xuất mọi thiết bị", đặt lại mật khẩu hay khởi động lại `wallet_mcp` không thu hồi token này (MCP tự cấp phiên mới); chỉ ngừng khi hết hạn (mặc định 365 ngày, tối đa 1825) hoặc bị `revoke`.

```bash
docker exec -it wallet_mcp node mcp-admin.js service --email <email-chủ> --label "Home Health" --tools get_health_insurance_data
```

Quản lý:

```bash
docker exec -it wallet_mcp node mcp-admin.js list            # kết nối đang hiệu lực (--all: cả đã thu hồi)
docker exec -it wallet_mcp node mcp-admin.js revoke g_ab12cd # hoặc --email ban@example.com, hoặc --all
docker exec -it wallet_mcp node mcp-admin.js audit --limit 50
```

## Nối từng nền tảng

| Nền tảng | Cách nối | Cần URL công khai? |
|---|---|---|
| Claude Code | `claude mcp add --transport http homewallet http://IP-MAY-CHU:8082/mcp --header "Authorization: Bearer fwmcp_..."` | Không |
| Claude Desktop | stdio: xem bên dưới | Không |
| Cursor, Windsurf, Zed, Cline | stdio (như Claude Desktop) hoặc URL + header Authorization | Không |
| VS Code (Copilot) | `.vscode/mcp.json`: `{"servers":{"homewallet":{"type":"http","url":"http://IP-MAY-CHU:8082/mcp","headers":{"Authorization":"Bearer fwmcp_..."}}}}` | Không |
| claude.ai (web, mobile) | Cài đặt › Connectors › thêm connector tùy chỉnh, URL `https://.../mcp`, nhập mã ghép nối | **Có** |
| ChatGPT | Cài đặt › Apps & Connectors › Advanced › Developer mode, tạo ứng dụng MCP với URL, xác thực OAuth | **Có** |
| API (Claude/OpenAI MCP connector), bot Telegram/Zalo/Slack dùng LLM | URL + token cố định ở tham số authorization của connector | **Có** |

Các nền tảng thay đổi giao diện thường xuyên; các bước trên theo tài liệu của họ tại thời điểm viết.

Ví dụ dùng địa chỉ Tailscale của máy chủ (`IP-MAY-CHU`), nơi chạy bản chính; máy khác trong tailnet nối thẳng vào đó. Ngay trên máy chủ thì dùng `127.0.0.1:8082`.

**Claude Desktop / Cursor (stdio).** Cầu nối `mcp-stdio.js` chạy trên máy bạn, chuyển tiếp tới máy chủ qua HTTP kèm token:

```json
{
  "mcpServers": {
    "homewallet": {
      "command": "node",
      "args": ["/duong-dan/toi/home-wallet/WalletUIClone/mcp-stdio.js"],
      "env": {"WALLET_MCP_URL": "http://IP-MAY-CHU:8082/mcp", "WALLET_MCP_TOKEN": "fwmcp_..."}
    }
  }
}
```

(Claude Desktop: `~/.config/Claude/claude_desktop_config.json` trên Linux, `~/Library/Application Support/Claude/claude_desktop_config.json` trên macOS.) Máy khác trong tailnet thay `127.0.0.1` bằng `IP-MAY-CHU`.

### Đưa ra internet cho claude.ai / ChatGPT (quyết định của bạn)

claude.ai và ChatGPT gọi máy chủ MCP **từ máy chủ của họ**, nên không với tới địa chỉ Tailscale hay localhost. Muốn dùng hai nền tảng này phải công bố URL HTTPS công khai. **Mặc định hệ thống này không làm vậy**, đúng chính sách mạng của dự án: wallet-ui và MCP chỉ nghe localhost + Tailscale. Nếu bạn quyết định mở:

1. Chỉ công bố dịch vụ MCP (cổng 8082), **không bao giờ** wallet-ui (8081). Ví dụ Tailscale Funnel: `tailscale funnel --bg 8082` (kiểm tra cú pháp bằng `tailscale funnel --help`); hoặc một tunnel khác tới `127.0.0.1:8082`.
2. Đặt `MCP_PUBLIC_URL: https://<tên-công-khai>` cho `wallet-mcp` trong compose (metadata OAuth cần URL đúng), bảo đảm tên đó có trong `ALLOWED_HOSTS`, rồi `docker compose up -d wallet-mcp`.
3. Tạo mã ghép nối, thêm connector bằng URL `https://<tên-công-khai>/mcp`.
4. Rủi ro còn lại khi công bố: ai biết URL có thể thử đoán mã ghép nối (mã 50 bit, sống 10 phút, khóa sau 5 lần sai) và gọi `/oauth/register` (chỉ nhận redirect của nền tảng trong danh sách). Dữ liệu không lộ nếu không có mã. Tắt: gỡ cấu hình Funnel (xem `tailscale funnel --help`) hoặc đóng tunnel, và `mcp-admin.js revoke --all`.

Danh sách redirect OAuth cho phép: claude.ai, claude.com, chatgpt.com, platform.openai.com và địa chỉ loopback. Nền tảng đổi địa chỉ callback thì thêm bằng `MCP_REDIRECT_URIS`.

## Công cụ

Chỉ đọc (18): `list_scopes`, `get_financial_overview`, `get_networth_history`, `get_accounts`, `search_transactions`, `get_budgets`, `get_debts`, `get_credit_cards`, `get_investments`, `get_insurance`, `get_insurance_contract`, `get_social_insurance`, `get_upcoming`, `get_goals`, `get_recurring_bills`, `get_categories`, `calculate`, `audit_card_statement`.

Thêm khi có `--write` (6): `propose_transactions`, `propose_card_statement`, `propose_insurance_value`, `propose_insurance_claim`, `confirm_proposal`, `discard_proposal`. Quy tắc ghi (hạng mục có sẵn, nghi trùng bỏ chọn sẵn, nhóm gộp/hồ sơ người khác chỉ xem, bảo hiểm chỉ chủ tài khoản) là của app, xem mục "Ghi chép và nhập sao kê" trong `README.md`.

Lời nhắc mẫu (hiện như lệnh "/" ở nhiều nền tảng): `tong_quan_tai_chinh`, `chi_tieu_thang`, `sap_den_han`, `kiem_tra_the_tin_dung`, `quy_khan_cap_va_no`, và `ghi_giao_dich` (khi có quyền ghi).

Mỗi công cụ đọc có tham số `scope` (tên hồ sơ/nhóm); gọi `list_scopes` trước để biết kết nối này xem được gì. Bỏ trống = phạm vi mặc định của kết nối (thường là nhóm gia đình); hỏi riêng một người thì truyền tên hồ sơ người đó.

Thêm từ 19/11/2026: `get_financial_freedom` (chi phí sinh hoạt = chi thường xuyên + chi lớn bình quân 12 tháng, 5 mức tự do tài chính, số tháng sống được, kịch bản về hưu đã lưu và kết quả), `get_group_breakdown` (tài sản từng thành viên của nhóm), `get_capital_report` (báo cáo góp vốn), lời nhắc mẫu `tu_do_tai_chinh`. `tra_so_hieu_hi`: tra sổ hiếu hỉ theo tên, mọi dịp (cưới, tang, thôi nôi...): họ đã đi nhà mình bao nhiêu, mình đã đi lại bao nhiêu, gợi ý lần tới. `get_categories` chỉ liệt kê hạng mục cha hợp lệ, kèm nhóm (sinh hoạt hay không), ví dụ và luật chọn hạng mục theo diễn giải (`category-rules.json`); `propose_transactions` tự đổi tên hạng mục con thành hạng mục cha + hạng mục con.

Thêm từ 12/12/2026: `get_health_insurance_data` (chỉ đọc, chỉ tài khoản chủ, không có ở chế độ `strict`): dữ liệu thô bảo hiểm con người (bỏ xe), hồ sơ bồi thường, quyền lợi, giá trị tài khoản và BHXH của cả hộ, cho Health Home Wallet tự nhập thay vì mở thẳng `wallet-ui.db`. Mọi ghi bảo hiểm (hợp đồng, sao kê, bồi thường) chỉ làm ở Wallet; Health không ghi bảo hiểm. Health gọi bằng token dịch vụ chỉ mở công cụ này (xem "Token dịch vụ" ở phần Tạo kết nối), đặt `WALLET_MCP_URL` và `WALLET_MCP_TOKEN` trong `.env` của Health. Health không có đường đọc file dự phòng: Ví tắt thì Health dùng số đọc được gần nhất trong 6 giờ rồi báo lỗi.

## Giao thức

Một endpoint `POST /mcp` (Streamable HTTP), trả JSON. Hiểu cả hai thế hệ cùng lúc:

- **2026-07-28** (không `initialize`, không phiên): mỗi request mang `_meta` và các header `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`; lệch header/nội dung thì 400 + `-32020`, phiên bản lạ thì 400 + `-32022`; có `server/discover`.
- **2025-03-26 … 2025-11-25** (client cũ): mở bằng `initialize`; không cấp `Mcp-Session-Id` (không giữ phiên). Đã thử với SDK chính thức `@modelcontextprotocol/sdk` 1.32.2, kể cả luồng OAuth đầy đủ.

`GET`/`DELETE /mcp` trả 405. OAuth: `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/register`, `/oauth/authorize`, `/oauth/token`, `/oauth/revoke` (PKCE S256 bắt buộc, refresh token xoay vòng, tham số `iss` và `resource`). Client ID Metadata Document được chấp nhận cho nền tảng quen thuộc mà không tải URL ngoài (tránh SSRF).

Chưa làm: xác nhận ghi sổ bằng elicitation/MRTR (client được hỏi người dùng trực tiếp thay vì tin vào model). Hiện tại việc chặn model tự xác nhận dựa vào quyền ghi tắt mặc định, gợi ý `destructiveHint` để nền tảng hỏi người dùng, và mô tả công cụ.

## Biến môi trường (`wallet-mcp`)

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `WALLET_UI_URL` | `http://wallet-ui:8080` | Địa chỉ API của wallet-ui |
| `WALLET_DB_FILE` | `/data/db/wallet-ui.db` | Cùng tệp SQLite với wallet-ui |
| `ALLOWED_HOSTS` | `localhost,127.0.0.1,[::1]` | Host được phép (thêm tên công khai khi công bố) |
| `MCP_PUBLIC_URL` | (suy từ Host) | URL công khai gốc, dùng trong metadata OAuth |
| `MCP_ALLOWED_ORIGINS` | claude.ai, claude.com, chatgpt.com | Origin trình duyệt được phép (CORS) |
| `MCP_REDIRECT_URIS` | (rỗng) | Thêm redirect OAuth được phép, cách nhau bằng dấu phẩy |
| `MCP_RATE_PER_MINUTE` | `60` | Giới hạn lượt gọi công cụ mỗi kết nối |
| `MCP_BIND` | `127.0.0.1` | Địa chỉ nghe (compose đặt `0.0.0.0` trong container) |
| `MCP_TRUST_PROXY` | (tắt) | `1`: lấy IP người gọi từ phần tử cuối của `X-Forwarded-For` (chỉ bật khi có proxy tin cậy ghi header này) để giới hạn nhập sai mã ghép nối theo từng IP |
| `MCP_PRIVACY_MODE` | `strict` | `strict` (bật 4 lớp ẩn PII, chỉ đọc) hoặc `off` (hiện đủ dữ liệu & cho phép ghi nếu kết nối có `--write`) |
| `MCP_MEMBER_ALIASES` | (rỗng) | Cách cũ, nay đặt ở Cài đặt › Bí danh. Bảng bí danh thành viên dạng `id_hoac_ten=Bí danh,...` (vd. `Bích=Chồng,Giang=Vợ`); dùng cho tên không có trong bảng chung (trùng tên thì bảng chung thắng); ai không có bí danh ở đâu thì giữ tên thật |
| `COMM_RADAR_ALIASES_URL` | (rỗng = tắt) | Cách cũ, nay điền ở Cài đặt › Bí danh (trang Cài đặt thắng biến này). Bảng bí danh chung của 4 dự án, comm-radar giữ: `http://<IP Tailscale>:8710/internal/aliases`. Ví chỉ đọc qua API, không đọc DB của comm-radar |
| `COMM_RADAR_ALIASES_TOKEN` | (rỗng) | `ALIASES_READ_TOKEN` của comm-radar (chỉ đọc bảng bí danh) |
| `COMM_RADAR_ALIASES_CACHE` | cạnh `WALLET_DB_FILE` | Tệp bản sao (quyền 600), dùng khi comm-radar tắt |
| `COMM_RADAR_ALIASES_TTL_S` | `60` | Bao lâu hỏi lại comm-radar một lần |
| `MCP_PRIVACY_HIDE_HIEU_HI` | `1` | `1`: ẩn công cụ `tra_so_hieu_hi` ở chế độ `strict`; đặt `0` để bật lại |
| `MCP_PRIVACY_HIDE_FACILITY` | `0` | `1`: ẩn tên cơ sở khám trong hồ sơ bồi thường bảo hiểm (`[Cơ sở y tế]`) |
| `MCP_PRIVACY_TX_SUMMARY_ONLY` | `0` | `1`: trong `search_transactions` chỉ trả tổng hợp (`totals`, `breakdown`), bỏ danh sách chi tiết `transactions` |

## Kiểm thử

```bash
cd WalletUIClone && node --test test/mcp.test.js test/shared-aliases.test.js
```

17 kiểm thử trên API ví giả và SQLite tạm: hai thế hệ giao thức, xác thực, Host/Origin, phân quyền theo kết nối, chống chèn chỉ thị, tần suất, ghi sổ hai bước, phiên riêng và thu hồi khi đăng xuất, OAuth + PKCE, lệnh quản trị, cầu nối stdio. Cũng đã chạy được trong image Node 22 và với SDK chính thức.

## Sự cố thường gặp

- `401` và client báo token sai: token đã thu hồi/hết hạn, hoặc sai máy chủ. `mcp-admin.js list --all` cho biết lý do thu hồi (`session_killed` = có người bấm "Đăng xuất mọi thiết bị").
- Trang cấp quyền báo "Nhập sai quá nhiều lần": 5 lần sai từ một địa chỉ khóa địa chỉ đó 15 phút, và 30 lần sai từ mọi nơi khóa chung 15 phút (chống đoán mã). Sau cổng Docker/tunnel mọi người gọi thường mang chung một địa chỉ, nên người lạ thử sai 5 lần là bạn cũng bị khóa; nếu proxy phía trước ghi `X-Forwarded-For` thì đặt `MCP_TRUST_PROXY=1` để tính theo IP thật. Chờ hết thời gian rồi dùng mã mới.
- `403 Host không được phép`: thêm tên/IP đang dùng vào `ALLOWED_HOSTS`.
- `Chưa thấy phiên đăng nhập web`: đăng nhập Home Wallet bằng email đó một lần rồi tạo lại.
- Công cụ trả "Không có quyền xem mục này": đúng thiết kế, kết nối đó không có quyền (hoặc `--profiles` loại hồ sơ đó).
