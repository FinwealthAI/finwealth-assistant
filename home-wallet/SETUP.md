# Cài home-wallet từ đầu

Đi từ lúc clone code đến lúc chạy được, kèm cách nối với 3 dự án còn lại. Chi tiết từng phần: giao diện ví ở
[WalletUIClone/README.md](WalletUIClone/README.md), MCP ở [WalletUIClone/MCP.md](WalletUIClone/MCP.md). Cài cả hệ 4 dự
án theo đúng thứ tự thì xem `docs/SYSTEM.md` trong repo central-brain.

home-wallet gồm 3 phần chạy bằng Docker Compose trong `firefly-iii/`:

| Phần | Container | Cổng trên máy (mặc định chỉ 127.0.0.1) |
|---|---|---|
| Firefly III (sổ sách) + MariaDB | `firefly_iii_core`, `firefly_iii_db` | `80` |
| Giao diện ví (wallet-ui) | `wallet_ui` | `8081` |
| MCP của ví (wallet-mcp) | `wallet_mcp` | `8082` (trong container là `8090`) |

Ví là nơi **duy nhất** ghi bảo hiểm. home-health và central-brain chỉ đọc (hoặc đề xuất ghi) qua MCP của ví, bằng
token riêng; không ai mở DB của ví.

## 0. Cần gì

| Thứ | Để làm gì | Bắt buộc? |
|---|---|---|
| Linux hoặc macOS, git | máy chạy | có |
| Docker Engine + compose plugin | chạy Firefly, ví, MCP | có (chạy thật) |
| Node 22+ | thử nhanh bằng dữ liệu mẫu, chạy test | có (thử nhanh) |
| Tailscale | mở ví từ điện thoại, cho máy khác gọi MCP | nên có |
| Khoá Anthropic API, tài khoản SMTP | cố vấn AI, thư quên mật khẩu | tuỳ chọn |

## 1. Clone

```bash
mkdir -p ~/workspace && cd ~/workspace
git clone -b ban-chia-se <địa chỉ repo home-wallet> home-wallet
cd home-wallet
```

Địa chỉ repo do người chia sẻ gửi. Lấy nhánh `ban-chia-se` (bản không có dữ liệu hay quy trình riêng của người chia sẻ);
repo chỉ có một nhánh thì bỏ `-b ban-chia-se`. Cài cùng các dự án khác thì đọc trước `docs/SYSTEM.md` của central-brain:
thứ tự cài, token nào mang sang đâu.

## 2. Tạo file riêng (không commit)

```bash
firefly-iii/init-local.sh
```

Script không ghi đè tệp đã có. Nó tạo:

| Tệp | Có gì | Cần làm thêm |
|---|---|---|
| `firefly-iii/.env`, `firefly-iii/.db.env` | cấu hình Firefly, khoá `APP_KEY`, mật khẩu DB (đã sinh ngẫu nhiên) | sửa `SITE_OWNER` thành email của bạn |
| `firefly-iii/import/token.txt` | trống | dán Personal Access Token của Firefly (mục 4) |
| `firefly-iii/import/profiles.json` | trống | để nguyên: app tự tạo hồ sơ "Tài khoản chính" |
| `firefly-iii/import/db/`, `import/config/` | thư mục trống | |

Tệp tuỳ chọn, chép tay rồi `chmod 600`:

| Tệp | Chép từ | Khi nào |
|---|---|---|
| `firefly-iii/docker-compose.override.yml` | `docker-compose.override.example.yml` | mở ví/MCP trên IP Tailscale: thay `100.64.0.1`, `ten-may`, `ten-tailnet` |
| `firefly-iii/import/anthropic.env` | `import.example/anthropic.env.example` | dùng cố vấn AI |
| `firefly-iii/import/wallet-mail.env` | `import.example/wallet-mail.env.example` | gửi thư quên mật khẩu |
| `firefly-iii/import/config/*.local.json` | `import.example/config/` | đổi ví nguồn góp, luật hạng mục (xem README) |

## 3. Thử nhanh bằng dữ liệu mẫu (không cần Docker, không cần tài khoản)

Dữ liệu bịa, có một Firefly giả chạy trong bộ nhớ. Không đụng `firefly-iii/import/`.

```bash
cd WalletUIClone
npm ci                                                         # chỉ cần cho cố vấn AI; bỏ qua vẫn chạy được phần còn lại
node scripts/sample-data.js --out /tmp/vi-mau --serve          # Firefly giả ở cổng 8099, để cửa sổ này chạy
```

Cửa sổ thứ hai (giao diện ví):

```bash
cd WalletUIClone
(set -a; . /tmp/vi-mau/sample.env; set +a; PORT=18081 node server.js)
```

Mở `http://127.0.0.1:18081`, đăng nhập `a@example.com` / `mat-khau-mau-a-123` (chủ hộ mẫu).

Cửa sổ thứ ba (MCP của ví):

```bash
cd WalletUIClone
(set -a; . /tmp/vi-mau/sample.env; set +a; PORT=18082 WALLET_UI_URL=http://127.0.0.1:18081 node mcp-server.js)
```

Cửa sổ thứ tư, kiểm tra:

```bash
. /tmp/vi-mau/sample.env
curl -s http://127.0.0.1:18082/healthz; echo
curl -s -H "Authorization: Bearer $MCP_TOKEN_STRICT" -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' http://127.0.0.1:18082/mcp \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"thu","version":"0"}}}' | head -c 300; echo
# token dịch vụ cho home-health, tạo trên DB mẫu:
(cd WalletUIClone && WALLET_DB_FILE=/tmp/vi-mau/wallet-ui.db node mcp-admin.js service --email a@example.com \
  --label "Home Health" --tools get_health_insurance_data)
```

Chạy test: `cd WalletUIClone && node --test`.

## 4. Chạy thật

```bash
cd firefly-iii
docker compose up -d app db
```

1. Mở `http://localhost` (cổng 80), đăng ký tài khoản đầu tiên: tài khoản này là **chủ** (owner) của Firefly.
2. Trong Firefly: **Options › Profile › OAuth › Personal Access Tokens** › tạo token, dán vào `import/token.txt`.
3. Bật phần còn lại:

```bash
docker compose up -d --build
```

4. Mở `http://localhost:8081`, đăng nhập bằng email và mật khẩu Firefly. Đăng nhập web một lần là điều kiện để tạo
   token MCP cho email đó (mục 6).

Máy chủ chạy tự cập nhật khi push lên `main` dùng `deploy/auto-deploy.sh` (xem README); máy cá nhân không cần.

## 5. Kiểm tra chạy đúng

```bash
docker compose ps                                                   # 5 container chạy, wallet_mcp "healthy"
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8081/     # 200
curl -s http://127.0.0.1:8082/healthz; echo                         # MCP sống
docker exec -it wallet_mcp node mcp-admin.js list                   # danh sách kết nối MCP
```

Lệnh `curl … /mcp` ở mục 3 (đổi cổng thành 8082, dùng token thật) trả về `instructions` là token dùng được.

## 6. Nối với các dự án khác

Mọi token tạo bằng `mcp-admin.js` trong container `wallet_mcp`, **in ra một lần**: chép ngay vào `.env` bên kia.
Email dùng phải đã đăng nhập web ví ít nhất một lần.

| Ai dùng | Lệnh tạo token | Dán vào |
|---|---|---|
| home-health (nhập bảo hiểm, chỉ đọc) | `docker exec -it wallet_mcp node mcp-admin.js service --email <email-chủ> --label "Home Health" --tools get_health_insurance_data` | `WALLET_MCP_TOKEN` trong `home-health/mcp/.env` |
| central-brain, đọc | `docker exec -it wallet_mcp node mcp-admin.js token --email <email-chủ> --label central-brain` | `WALLET_MCP_TOKEN` trong `central-brain/.env` |
| central-brain, ghi (thẻ duyệt mỗi lần) | `docker exec -it wallet_mcp node mcp-admin.js token --email <email-chủ> --label central-brain-ghi --write --privacy off` | `WALLET_WRITE_MCP_TOKEN` trong `central-brain/.env` |

URL MCP bên kia điền:

- cùng máy: `http://127.0.0.1:8082/mcp`;
- máy khác qua Tailscale: `http://<IP Tailscale máy ví>:8082/mcp`, sau khi thêm cổng `"<IP>:8082:8090"` và host đó vào
  `ALLOWED_HOSTS` của `wallet-mcp` trong `docker-compose.override.yml`.

**Bí danh khi gửi ra AI (tuỳ chọn).** Đặt hết trong giao diện ví: **Cài đặt › Bí danh** (chỉ quản trị), không cần sửa `.env`.
Bảng bí danh chuẩn của cả 4 dự án nằm ở comm-radar (trang `/aliases` bên đó). Ở trang Bí danh của ví:
1) **Kết nối comm-radar:** địa chỉ `http://<IP Tailscale máy comm-radar>:8710/internal/aliases` và token đọc
(`ALIASES_READ_TOKEN` của comm-radar). Ví chỉ đọc qua API, hỏi lại mỗi phút, giữ bản sao `import/db/shared-aliases.json`
khi comm-radar tắt. 2) **Nối từng hồ sơ thành viên** với một người trong bảng chung (có gợi ý theo tên, bấm *Đúng*); đổi
bí danh hay gộp người ở comm-radar thì ví tự theo. 3) **Bí danh riêng ở ví** cho người không có trong bảng chung.
4) **Người liên quan (vay nợ, hiếu hỉ):** ví gửi tên khoản vay nợ và tên trong sổ hiếu hỉ sang comm-radar
(`POST /internal/aliases/match`, cùng token); comm-radar gợi ý người khớp (khớp chữ trước, tên khó thì LLM trên máy xét
lúc rảnh, mở lại trang sau để thấy). Bấm *Đúng* mới nối, *Không phải* thì không gợi ý người đó cho tên này nữa; tên đã
nối dùng bí danh của người đó khi gửi ra AI.
Thứ tự che tên: hồ sơ đã nối → tên trùng trong bảng chung → bí danh riêng ở ví → tên thật. **Tên không có bí danh được gửi
nguyên văn tới AI trên mây** (Claude, ChatGPT, Gemini…) khi bạn nối MCP vào đó. Các lớp che khác (ngày sinh, email, số
thẻ/tài khoản, số hợp đồng) vẫn giữ. Cách cũ (`COMM_RADAR_ALIASES_URL` / `_TOKEN`, `MCP_MEMBER_ALIASES` trong `.env`) vẫn
chạy khi trang Cài đặt chưa điền, nhưng không cần nữa.

Token dịch vụ không bị "Đăng xuất mọi thiết bị" hay khởi động lại thu hồi; hết hạn (mặc định 365 ngày) thì tạo lại.
Thu hồi: `docker exec -it wallet_mcp node mcp-admin.js revoke <id>`.

## 7. Sự cố hay gặp

- Ví báo không đọc được Firefly: `import/token.txt` trống hoặc token đã bị xoá trong Firefly. Tạo lại token, rồi
  `docker compose up -d wallet-ui wallet-mcp`.
- `403 Host không được phép`: thêm tên hoặc IP đang dùng vào `ALLOWED_HOSTS` của `wallet-ui` hoặc `wallet-mcp`.
- `mcp-admin.js` báo email chưa đăng nhập: đăng nhập web ví bằng email đó một lần rồi chạy lại.
- Docker tạo nhầm thư mục `gold-price.json`: xoá thư mục đó, chạy lại `init-local.sh`.
- Thêm: mục "Sự cố thường gặp" trong `WalletUIClone/MCP.md`.
