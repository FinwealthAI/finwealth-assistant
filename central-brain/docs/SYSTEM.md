# Cài cả hệ 4 dự án (bản chia sẻ)

Trang này dành cho người nhận bộ 4 dự án và cài **từ đầu, trên máy của mình, với dữ liệu của mình**. Nó nói: cần chuẩn
bị gì, lấy mã ở đâu, cài theo thứ tự nào, cổng nào, token nào tạo ở đâu và dán vào đâu, cái gì rời khỏi máy, và cách
thử cả hệ bằng dữ liệu mẫu trước khi điền tài khoản thật. Từng dự án có `SETUP.md` riêng với các bước chi tiết; trang
này nói phần nối giữa chúng.

Bản chia sẻ không chứa dữ liệu, tên người hay quy trình riêng của người chia sẻ. Mọi phần riêng của bạn (khoá, token, tên,
IP, bí danh) nằm trong file không commit (`.env`, `config/*.yaml`, `firefly-iii/import/`…), có bản `*.example` đi kèm.

## 1. Bốn dự án làm gì

| Dự án | Thư mục khi clone | Làm gì | Bắt buộc? | Hướng dẫn riêng |
|---|---|---|---|---|
| comm-radar | `comm-radar` | nghe tin nhắn (Telegram, WhatsApp, Zalo, Gmail, Viber), trích việc người khác giao, giữ **bảng bí danh chung** | có nếu dùng central-brain | `SETUP.md` của repo |
| home-wallet (ví) | `home-wallet` | sổ tài chính gia đình trên Firefly III, bảo hiểm, MCP của ví | không | `SETUP.md` của repo |
| home-health | `home-health` | hồ sơ sức khoẻ gia đình, nhập phiếu khám, đọc bảo hiểm từ ví | không | `SETUP.md` của repo |
| central-brain | `central-brain` | trợ lý riêng (OpenClaw + Gemini/LM Studio), đọc 3 dự án trên, bản tin, nhắc chủ động | không | [../SETUP.md](../SETUP.md) |

Dùng riêng từng dự án được. central-brain cần comm-radar chạy **cùng máy** (nó luôn gọi `127.0.0.1:8710`); ví và health
có thể ở máy khác trong cùng mạng Tailscale.

## 2. Chuẩn bị

| Thứ | Dùng cho | Ghi chú |
|---|---|---|
| Máy Linux (Ubuntu 24.04+) có systemd, sudo | central-brain, comm-radar | ví và health chạy được cả trên macOS |
| git, Python 3.12+ | comm-radar, central-brain, health | |
| Docker Engine + compose plugin | comm-radar, ví | health không cần Docker; central-brain chạy bằng systemd |
| Node **24.22.1+** hoặc **26.12.1+** (có corepack) | central-brain (OpenClaw, alias-guard, trạm che tên) | ví cần Node 22+ để chạy thử, chạy thật thì trong Docker |
| LLM trên máy: Ollama hoặc LM Studio | comm-radar trích việc (bắt buộc), central-brain (dự phòng, việc phụ) | xem `SETUP.md` của từng dự án để chọn model theo máy |
| Tailscale | mở web từ điện thoại, nối các máy, App OpenClaw | nên có |
| age (`age-keygen`) | mã hoá bản sao lưu của comm-radar, central-brain | nên có |
| Bot Telegram riêng (@BotFather) và user id Telegram của bạn (@userinfobot) | kênh dự phòng của central-brain; bot nhắc của comm-radar (tuỳ chọn) | hai bot khác nhau |
| Khoá Gemini API của project **đã bật thanh toán** | model chính của central-brain | tuỳ chọn; trống thì chỉ dùng LM Studio |
| App OpenClaw trên iPhone | nói chuyện với trợ lý | tuỳ chọn |
| Khoá OpenRouter / Gemini, khoá Anthropic, SMTP | health đọc phiếu bằng AI đám mây; cố vấn AI của ví; thư quên mật khẩu của ví | tuỳ chọn |

## 3. Lấy mã

Clone 4 repo cạnh nhau trong `~/workspace`, lấy nhánh `ban-chia-se` và đặt đúng tên thư mục ở bảng mục 1 (các lệnh
trong hướng dẫn dùng các tên này):

```bash
mkdir -p ~/workspace && cd ~/workspace
git clone -b ban-chia-se <địa chỉ repo comm-radar> comm-radar
git clone -b ban-chia-se <địa chỉ repo ví> home-wallet
git clone -b ban-chia-se <địa chỉ repo health> home-health
git clone -b ban-chia-se <địa chỉ repo central-brain> central-brain
```

Địa chỉ repo do người chia sẻ gửi. Repo chỉ có một nhánh thì bỏ `-b ban-chia-se`. Dự án nào không dùng thì không cần
clone.

## 4. Quy tắc chung

- **Chỉ qua API.** Các dự án nói chuyện với nhau qua HTTP/MCP bằng token, không mở DB, file cấu hình hay thư mục của
  nhau, kể cả khi cùng máy.
- **Bảo hiểm chỉ ghi ở ví.** home-health tự nhập lại từ ví qua MCP; central-brain chỉ đề xuất ghi qua MCP ghi của ví,
  có thẻ duyệt mỗi lần.
- **Mỗi MCP có hai loại token**: token đầy đủ cho bạn (Claude/Cursor) và token chỉ đọc cho thành phần tự động.
  central-brain dùng token chỉ đọc cho bản tin; token ghi chỉ dùng khi bạn yêu cầu, và mỗi lần ghi đều qua thẻ duyệt.
- **Một bảng bí danh chung.** comm-radar giữ bảng tên thật → bí danh (sửa ở trang `/aliases` của comm-radar). central-brain,
  ví và health kéo về qua `GET /internal/aliases`, giữ bản sao khi comm-radar tắt. Thứ tự che tên giống nhau ở cả 4
  dự án: 1) bảng chung; 2) không có trong bảng thì bí danh riêng của dự án (comm-radar: tên chủ trong `me.aliases` →
  "TÔI"; ví, health: `MCP_MEMBER_ALIASES`; central-brain không có bảng riêng); 3) không ai đặt bí danh thì tên đi
  **nguyên văn** tới AI đám mây. Trùng tên thì bảng chung thắng. SĐT, email, số giấy tờ, số tài khoản, ngày sinh vẫn
  được che. Trang `/aliases` có mục "Tên chưa có bí danh" lấy từ tin gần đây. central-brain chỉ chặn gửi model khi
  chưa từng chép được bảng nào (comm-radar không trả lời ngay từ đầu), vì lúc đó không biết bạn đã đặt bí danh gì.
- **Không dùng lại bí mật.** Mỗi token một giá trị riêng, không dùng lại giữa các dự án hay giữa hai biến. Sinh bằng
  `openssl rand -hex 32` hoặc `python3 -c "import secrets; print(secrets.token_urlsafe(32))"`.
- Chú thích trong `.env` luôn ở dòng riêng: Docker compose coi `KEY=   # ghi chú` là giá trị `# ghi chú`.

## 5. Sơ đồ

```
 comm-radar :8710 ──MCP, bí danh, việc tự nhận──┐
   ▲  (cùng máy với central-brain)              ▼
   │ lời nhắc iPhone :8720 ◄────────────── central-brain ◄── App OpenClaw (iPhone, Tailscale)
   │                                         │   ▲  │
   │ bảng bí danh (chỉ đọc)                  │   │  └─► trạm che tên :8730 ──► Gemini (đã che tên)
   ├──────────────────────┐                  │   │                      └──► LM Studio (trên máy, nguyên văn)
   ▼                      ▼                  │MCP│MCP
 home-wallet MCP :8082  home-health :8765 ◄──┘   │
   │                      ▲                      │
   └── token dịch vụ ─────┘                      │
   └─────────────────────────────────────────────┘
```

## 6. Thứ tự cài

Mỗi bước làm theo `SETUP.md` của dự án đó (mục 2 tạo file riêng, mục 4 chạy thật, mục 5 kiểm), rồi mang token sang
dự án sau theo bảng ở mục 8.

1. **comm-radar.** Tạo `.env`, `config/radar.yaml`; sinh `DB_KEY`, `INTERNAL_TOKEN`, `MCP_READ_TOKEN`, `NAMES_TOKEN`,
   `ALIAS_KEY` (và `ALIASES_READ_TOKEN` nếu dùng ví/health). `make check && make up`, đăng nhập từng nền tảng. Kiểm
   `curl -s 127.0.0.1:8710/healthz`. Đặt bí danh ở trang `/aliases`.
2. **home-wallet.** `firefly-iii/init-local.sh`, chạy Firefly, đăng ký tài khoản đầu tiên (chủ), tạo Personal Access
   Token của Firefly, bật cả ví. Đăng nhập web ví một lần bằng email chủ, rồi tạo token MCP cho health và central-brain.
3. **home-health.** Dán token dịch vụ của ví vào `WALLET_MCP_TOKEN`, sinh `HF_DB_KEY`, `MCP_READ_TOKEN`,
   `MCP_AUTH_TOKEN`, chọn `IMAGE_MODE`, tạo tài khoản quản trị, `./start.sh`.
4. **central-brain.** Dán token của 3 dự án trên vào `.env`, chọn `IMAGE_MODE`, `deploy/install-openclaw.sh`,
   `make init`, `make check`, `make tokens` phải ✓ hết, rồi `sudo deploy/install-units.sh --start`.
5. **Tuỳ chọn, sau khi cả hệ chạy:**
   - Lời nhắc iPhone: `deploy/phone-setup.sh` ở central-brain tạo `COMM_RADAR_REMIND_TOKEN`; dán sang
     `IPHONE_REMIND_TOKEN` của comm-radar cùng `IPHONE_REMIND_URL=http://127.0.0.1:8720/remind`, rồi `make up` ở comm-radar.
   - Việc tự nhận, đề xuất prompt, dữ liệu cần lưu: cặp token `HANDOFF_TOKEN`, `PROMPT_TUNE_TOKEN`, `STORE_TOKEN` (mục 8),
     chi tiết ở mục 8b–8d `deploy/README.md` của comm-radar.
   - Trang cài đặt của central-brain: đặt `SETTINGS_WEB_PASSWORD`, chạy lại `sudo deploy/install-units.sh --start`.

Dự án nào chưa cài thì bỏ qua: central-brain để URL giữ chỗ `http://127.0.0.1:9/mcp` cho nguồn đó (không để trống URL,
OpenClaw từ chối cấu hình) và để trống token; health để trống `WALLET_MCP_TOKEN` (dùng sổ riêng của app).

## 7. Cổng

| Dịch vụ | Cổng | Nghe ở | Ghi chú |
|---|---|---|---|
| comm-radar (web, MCP `/mcp`, API `/internal/*`) | 8710 | 127.0.0.1 + IP Tailscale | central-brain luôn gọi `127.0.0.1:8710`: **phải cùng máy** |
| Firefly III | 80 | 127.0.0.1 | chỉ cần lúc tạo user và token |
| ví, giao diện (wallet-ui) | 8081 | 127.0.0.1 (+ Tailscale qua override) | |
| ví, MCP (wallet-mcp) | 8082 | 127.0.0.1 (+ Tailscale qua override) | trong container là 8090 |
| home-health (web + MCP `/mcp`) | 8765 | `MCP_HOST` | |
| central-brain gateway | 18789 | 127.0.0.1 | App vào qua `tailscale serve` |
| central-brain phone | 8720 | 127.0.0.1 | comm-radar gửi lời nhắc tới đây: **cùng máy** |
| central-brain trạm che tên | 8730 | 127.0.0.1 | mọi lượt gọi AI của gateway và lệnh prompt-tune đi qua đây (Gemini: che tên; LM Studio: cho qua nguyên văn) |
| central-brain trang cài đặt | 8740 | 127.0.0.1 | cần `SETTINGS_WEB_PASSWORD`; mở qua `tailscale serve --https=8740` |

## 8. Token: tạo ở đâu, dán vào đâu

Nối giữa các dự án:

| Token | Tạo ở | Dán vào | Bắt buộc? |
|---|---|---|---|
| `MCP_READ_TOKEN` (comm-radar `.env`) | tự sinh | central-brain `COMM_RADAR_MCP_TOKEN` | có |
| `NAMES_TOKEN` (comm-radar `.env`) | tự sinh | central-brain `COMM_RADAR_NAMES_TOKEN` | có (thiếu thì không chép được bảng bí danh) |
| `ALIASES_READ_TOKEN` (comm-radar `.env`) | tự sinh | ví `COMM_RADAR_ALIASES_TOKEN` (`firefly-iii/.env`), health `COMM_RADAR_ALIASES_TOKEN` (`mcp/.env`) | tuỳ chọn |
| `HANDOFF_TOKEN` (comm-radar `.env`) | tự sinh | central-brain `COMM_RADAR_HANDOFF_TOKEN` | tuỳ chọn |
| `PROMPT_TUNE_TOKEN` (comm-radar `.env`) | tự sinh | central-brain `COMM_RADAR_PROMPT_TOKEN` (cần `BRAIN_GEMINI_KEY`) | tuỳ chọn |
| `STORE_TOKEN` (comm-radar `.env`) | tự sinh | central-brain `COMM_RADAR_STORE_TOKEN` | tuỳ chọn |
| token dịch vụ ví | `docker exec -it wallet_mcp node mcp-admin.js service --email <email-chủ> --label "Home Health" --tools get_health_insurance_data` | home-health `WALLET_MCP_TOKEN` | tuỳ chọn |
| token đọc ví | `docker exec -it wallet_mcp node mcp-admin.js token --email <email-chủ> --label central-brain` | central-brain `WALLET_MCP_TOKEN` | tuỳ chọn |
| token ghi ví | `docker exec -it wallet_mcp node mcp-admin.js token --email <email-chủ> --label central-brain-ghi --write --privacy off` | central-brain `WALLET_WRITE_MCP_TOKEN` | tuỳ chọn |
| `MCP_READ_TOKEN` (health `mcp/.env`) | tự sinh | central-brain `HEALTH_MCP_TOKEN` | tuỳ chọn |
| `MCP_AUTH_TOKEN` (health `mcp/.env`) | tự sinh | central-brain `HEALTH_WRITE_MCP_TOKEN` | tuỳ chọn |
| `COMM_RADAR_REMIND_TOKEN` (central-brain `.env`) | `deploy/phone-setup.sh` | comm-radar `IPHONE_REMIND_TOKEN` | tuỳ chọn |

Token ví in ra **một lần**: chép ngay. Email dùng tạo token ví phải đã đăng nhập web ví ít nhất một lần.

Bí mật chỉ dùng trong một dự án (không mang đi đâu): comm-radar `DB_KEY`, `INTERNAL_TOKEN`, `ALIAS_KEY`, `WEB_PASSWORD`,
`PHONE_MAIL_TOKEN` (phím tắt iPhone gửi thư công ty, tuỳ chọn); ví `APP_KEY`, mật khẩu DB (`init-local.sh` tự sinh);
health `HF_DB_KEY`; central-brain `OPENCLAW_GATEWAY_TOKEN`, `SETTINGS_WEB_PASSWORD`, các token `PHONE_*`
(`phone-setup.sh` tự sinh). `DB_KEY` của comm-radar và `HF_DB_KEY` của health là khoá mã hoá dữ liệu: **mất là mất dữ
liệu, cả bản sao lưu**, cất vào trình quản lý mật khẩu.

URL trong `.env` bên dùng:

| Biến | Cùng máy | Máy khác qua Tailscale |
|---|---|---|
| health `WALLET_MCP_URL` | `http://127.0.0.1:8082/mcp` | `http://<IP máy ví>:8082/mcp` |
| central-brain `WALLET_MCP_URL` | `http://127.0.0.1:8082/mcp` | `http://<IP máy ví>:8082/mcp` |
| central-brain `HEALTH_MCP_URL` | `http://127.0.0.1:8765/mcp` | `http://<IP máy health>:8765/mcp` |
| ví `COMM_RADAR_ALIASES_URL` | `http://<IP Tailscale máy này>:8710/internal/aliases` (ví chạy trong Docker) | `http://<IP máy comm-radar>:8710/internal/aliases` |
| health `COMM_RADAR_ALIASES_URL` | `http://127.0.0.1:8710/internal/aliases` | `http://<IP máy comm-radar>:8710/internal/aliases` |

central-brain gọi comm-radar ở `127.0.0.1:8710` cho mọi việc (MCP, bí danh, việc tự nhận, prompt, dữ liệu cần lưu):
các URL mặc định đã đúng, không cần điền.

Gọi từ máy khác thì bên nhận phải mở cổng trên IP Tailscale và có đúng `host:cổng` trong danh sách host được phép:
`ALLOWED_HOSTS` của `wallet-mcp` (trong `firefly-iii/docker-compose.override.yml`), `MCP_ALLOWED_HOSTS` của health,
`ALLOWED_HOSTS` của comm-radar.

## 9. Cái gì rời khỏi máy

- **central-brain → Gemini** (khi có `BRAIN_GEMINI_KEY`): mọi lượt gọi đi qua trạm che tên trên máy. Tên có trong bảng
  bí danh chung được thay bằng bí danh; SĐT, email, số giấy tờ, số tài khoản, ngày sinh bị che; tên **không có bí danh
  đi nguyên văn**. Dịch vụ gateway bị chặn mạng ra Google, chỉ trạm che tên gọi được. Ảnh trong chat theo
  `IMAGE_MODE`: `local` (mặc định ở bản chia sẻ) giữ ảnh trên máy, `cloud` gửi ảnh nguyên bản (chữ trong ảnh không che
  được), `auto` dùng máy khi model trên máy đang chạy.
- **comm-radar**: trích việc bằng LLM trên máy; `check-llm` từ chối endpoint không riêng tư. Tin nhắn không rời máy.
  Đề xuất prompt (tuỳ chọn) gửi gói lỗi đã ẩn danh qua trạm che tên của central-brain.
- **home-health**: AI đọc phiếu theo `IMAGE_MODE` của health; `cloud` gửi ảnh phiếu lên OpenRouter hoặc Gemini nguyên bản.
  MCP mặc định chế độ `strict` (ẩn thông tin định danh).
- **home-wallet**: cố vấn AI (tuỳ chọn) mặc định chỉ gọi model trong mạng riêng (máy này, mạng nội bộ, Tailscale);
  gửi lên Anthropic phải bật rõ `ADVISOR_DATA_POLICY=cloud`. OpenRouter bị chặn trong mã cho phần chat. MCP mặc định `strict`.
- Bạn nối MCP của ví, health, comm-radar vào Claude, ChatGPT, Cursor… thì dữ liệu MCP trả về tới nhà cung cấp đó, theo
  chế độ riêng tư của token.

## 10. Cập nhật bản mới

```bash
cd ~/workspace/comm-radar   && git pull && make up
cd ~/workspace/home-wallet/firefly-iii && git pull && docker compose up -d --build
cd ~/workspace/home-health  && git pull && mcp/.venv/bin/pip install -r mcp/requirements.txt && ./start.sh
cd ~/workspace/central-brain && git pull && make check && sudo deploy/install-units.sh --start && make tokens
```

So `.env.example` mới với `.env` của bạn sau mỗi lần cập nhật (`diff <(grep -o '^[A-Z_]*=' .env.example | sort -u)
<(grep -o '^[A-Z_]*=' .env | sort -u)`): biến mới có chú thích ngay phía trên. Biến đổi tên vẫn nhận tên cũ kèm cảnh
báo trong log một thời gian.

## Kiểm cả hệ sau khi cài

Ở central-brain:

```bash
make tokens        # mỗi nguồn: ✓ token đúng, chỉ đọc, đủ tool bản tin cần
make hardening     # cấu hình + dịch vụ + mạng ra
```

`make tokens` báo ✗ ở nguồn nào thì xem mục "Nối với các dự án khác" trong `SETUP.md` của dự án đó.

## Thử cả hệ bằng dữ liệu mẫu (không tài khoản, không Docker)

Dữ liệu bịa hết. Dùng để biết 4 dự án nối được với nhau trước khi điền tài khoản thật. Clone 4 repo như mục 3, cài thư viện của từng dự án theo mục 3 trong `SETUP.md` của nó, rồi
mở 6 cửa sổ:

```bash
# 1. comm-radar mẫu ở cổng 8710 (central-brain chỉ tìm comm-radar ở cổng này)
cd ~/workspace/comm-radar
core/.venv/bin/python core/scripts/make_sample_db.py --out /tmp/he-mau/radar
(set -a; . /tmp/he-mau/radar/sample.env; set +a; HTTP_PORT=8710 core/.venv/bin/comm-radar serve)
```

```bash
# 2. ví mẫu: Firefly giả (cổng 8099)
cd ~/workspace/home-wallet/WalletUIClone
node scripts/sample-data.js --out /tmp/he-mau/vi --serve
```

```bash
# 3. ví mẫu: giao diện (cổng 18081)
cd ~/workspace/home-wallet/WalletUIClone
(set -a; . /tmp/he-mau/vi/sample.env; set +a; PORT=18081 node server.js)
```

```bash
# 4. ví mẫu: MCP (cổng 18082)
cd ~/workspace/home-wallet/WalletUIClone
(set -a; . /tmp/he-mau/vi/sample.env; set +a; PORT=18082 WALLET_UI_URL=http://127.0.0.1:18081 node mcp-server.js)
```

```bash
# 5. health mẫu (cổng 8799), đọc bảo hiểm từ MCP ví mẫu bằng token dịch vụ tạo trên DB ví mẫu
cd ~/workspace/home-health/mcp
.venv/bin/python scripts/tao_db_mau.py --out /tmp/he-mau/health
TOKEN_VI=$(cd ~/workspace/home-wallet/WalletUIClone && WALLET_DB_FILE=/tmp/he-mau/vi/wallet-ui.db \
  node mcp-admin.js service --email a@example.com --label "Home Health" --tools get_health_insurance_data \
  | awk '/^TOKEN/{getline; print $1}')
(set -a; . /tmp/he-mau/health/env.sh; set +a; WALLET_MCP_URL=http://127.0.0.1:18082/mcp \
 WALLET_MCP_TOKEN=$TOKEN_VI .venv/bin/python -m home_health.web)
```

Cửa sổ 6: central-brain kiểm token của cả 3 nguồn và chép bảng bí danh. Ba file mẫu dùng chung tên `MCP_READ_TOKEN`
nên lấy từng giá trị bằng `grep`:

```bash
cd ~/workspace/central-brain
val() { grep "^$2=" "$1" | cut -d= -f2-; }
{
  echo "COMM_RADAR_MCP_TOKEN=$(val /tmp/he-mau/radar/sample.env MCP_READ_TOKEN)"
  echo "COMM_RADAR_NAMES_TOKEN=$(val /tmp/he-mau/radar/sample.env NAMES_TOKEN)"
  echo "WALLET_MCP_URL=http://127.0.0.1:18082/mcp"
  echo "WALLET_MCP_TOKEN=$(val /tmp/he-mau/vi/sample.env MCP_TOKEN_STRICT)"
  echo "HEALTH_MCP_URL=http://127.0.0.1:8799/mcp"
  echo "HEALTH_MCP_TOKEN=$(val /tmp/he-mau/health/env.sh MCP_READ_TOKEN)"
  echo "BRAIN_ALIASES_FILE=/tmp/he-mau/cb-aliases.yaml"
} > /tmp/he-mau/cb.env
B="env CENTRAL_BRAIN_DIR=$PWD briefing/.venv/bin/brain-briefing --env-file /tmp/he-mau/cb.env"
$B check-tokens --expect comm-radar --expect private-finance --expect health
$B aliases-sync && head -3 /tmp/he-mau/cb-aliases.yaml
```

Kết quả đúng: ba dòng ✓ cho `comm-radar`, `private-finance`, `health`; bảng bí danh giả chép về được. Trang Bồi thường
của health mẫu (`http://127.0.0.1:8799`, `nha_mau` / `matkhau-mau-1`) ghi "lấy từ Home Wallet — 1 hồ sơ bồi thường của 1
hợp đồng", tức là đã đọc được MCP ví mẫu. Hai bộ mẫu bịa tên khác nhau nên trang báo hợp đồng chưa khớp với ai: đó là
bình thường. Log của comm-radar mẫu có lỗi gọi LLM cũng bình thường (bộ mẫu không có LLM). Dừng: Ctrl+C ở
từng cửa sổ, `rm -rf /tmp/he-mau`.

Phần không thử được bằng dữ liệu mẫu: Docker (Firefly thật, connector tin nhắn), OpenClaw và App, systemd, LLM trên máy,
đăng nhập Telegram/WhatsApp/Zalo/Gmail. Các phần đó kiểm theo mục "Kiểm tra chạy đúng" trong `SETUP.md` của từng dự án.
