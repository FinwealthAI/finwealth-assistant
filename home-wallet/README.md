# home-wallet

(Trước đây tên `private_finance`.)

Quản lý tài chính gia đình trên Firefly III, có giao diện riêng Home Wallet.

| Thư mục | Nội dung |
|---|---|
| `WalletUIClone/` | Home Wallet: giao diện và máy chủ Node (đăng nhập bằng tài khoản Firefly, nhiều hồ sơ, nhóm, quỹ riêng, báo cáo sức khỏe tài chính) |
| `firefly-iii/` | Cấu hình docker (Firefly III, cơ sở dữ liệu, wallet-ui) và script nhập dữ liệu |

## Chạy lại ở máy mới (hoặc cho người khác dùng)

Từng bước từ lúc clone, kèm thử bằng dữ liệu mẫu và cách tạo token cho home-health, central-brain: [SETUP.md](SETUP.md).

Code không chứa dữ liệu, tên người nhà, IP hay tên máy của ai. Mọi phần riêng nằm ở các chỗ sau, đều không vào git.
Bản clone mới: chạy `firefly-iii/init-local.sh` trước (tạo các tệp còn thiếu từ tệp mẫu, không ghi đè tệp đã có):

| Chỗ | Chứa gì | Tạo từ |
|---|---|---|
| `firefly-iii/.env`, `firefly-iii/.db.env` | Cấu hình Firefly III và cơ sở dữ liệu | `firefly-iii/init-local.sh` (từ `.env.example`, `.db.env.example`, sinh sẵn khoá) |
| `firefly-iii/import/token.txt`, `import/profiles.json`, `import/db/` | Token Firefly, danh sách hồ sơ/nhóm, SQLite của Home Wallet | `firefly-iii/init-local.sh` tạo khung trống; dán token theo `WalletUIClone/README.md` |
| `firefly-iii/import/anthropic.env`, `import/wallet-mail.env` | Khoá cố vấn AI, tài khoản SMTP (tuỳ chọn) | Chép từ `firefly-iii/import.example/`, quyền 600 |
| `firefly-iii/docker-compose.override.yml` | Tên máy, IP Tailscale, địa chỉ công khai | `docker-compose.override.example.yml` |
| `firefly-iii/import/config/health-config.local.json` | Ví nguồn góp, quỹ có mục đích riêng, tài khoản đầu tư... của bạn | Chép `import.example/config/health-config.local.example.json`; chỉ ghi các khoá muốn đổi so với `WalletUIClone/health-config.json` |
| `firefly-iii/import/config/category-rules.local.json` | Luật hạng mục theo tên người nhà, nơi chốn của bạn | Chép `WalletUIClone/category-rules.json` rồi sửa (mảng `rules` thay toàn bộ) |
| `ios-app/capacitor.config.json` | Địa chỉ máy chủ cho app iOS | `WALLET_SERVER_URL=http://<máy chủ>:8081 npm run sync` (từ `capacitor.config.example.json`) |

Hai tệp `*.local.json` đè lên tệp mặc định cùng tên (object gộp theo khoá, mảng thay hẳn; xem `WalletUIClone/local-config.js`).
Sau đó `cd firefly-iii && docker compose up -d --build`. Không có tệp override thì ứng dụng chỉ nghe ở `127.0.0.1:8081`
(MCP `:8082`); có tệp override thì thêm địa chỉ Tailscale của máy, không mở ra mạng LAN.

Bản chính chạy trên máy chủ của bạn (Tailscale `IP-MAY-CHU`: wallet-ui `:8081`, MCP `:8082`, Firefly `:8083`). Từ máy khác, script Python đọc `FIREFLY_BASE_URL=http://IP-MAY-CHU:8083`, còn script của skill gọi `docker exec wallet_ui` thì đặt `WALLET_DOCKER_HOST=ssh://<user>@IP-MAY-CHU`.

**Tự deploy:** push lên `main` là server tự cập nhật trong khoảng 1 phút ([deploy/auto-deploy.sh](deploy/auto-deploy.sh), chạy bằng crontab của user chạy app): đổi `WalletUIClone/` thì build lại wallet-ui + wallet-mcp, chạy unit test trong image mới, backup, thay container và tự quay về bản cũ nếu không lên. Xem tình trạng: `ssh <user>@IP-MAY-CHU home-wallet/deploy/auto-deploy.sh status`; nhật ký ở `~/logs/home-wallet-deploy.log` (theo dòng crontab đầu script; máy cài trước khi đổi tên repo vẫn ở `private_finance/` và `private_finance-deploy.log` cho tới khi đổi thư mục).
