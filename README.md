# Hệ thống Trợ lý Cá nhân (Finwealth Assistant)

Bộ 4 thành phần hợp thành một hệ thống trợ lý cá nhân tự host, chỉ giao tiếp với nhau qua API / MCP và tách riêng phần cấu hình cá nhân ra khỏi mã nguồn.

## Kiến trúc tổng thể

| Thành phần | Thư mục | Vai trò | Hướng dẫn cài đặt |
|---|---|---|---|
| **central-brain** | [central-brain/](central-brain/) | Trung tâm điều phối: OpenClaw gateway, trạm che tên `masking-proxy`, `alias-guard`, bản tin 21:00 và nhắc chủ động | [central-brain/README.md](central-brain/README.md) |
| **comm-radar** | [comm-radar/](comm-radar/) | Gom tin nhắn (Telegram, Zalo, WhatsApp, Viber, Gmail), trích việc bằng LLM cục bộ và giữ bảng bí danh chuẩn cho toàn hệ thống | [comm-radar/SETUP.md](comm-radar/SETUP.md) |
| **home-wallet** | [home-wallet/](home-wallet/) | Quản lý tài chính gia đình trên Firefly III, giao diện Home Wallet, sổ bảo hiểm và cố vấn AI | [home-wallet/SETUP.md](home-wallet/SETUP.md) |
| **health-finwealth** | [health-finwealth/](health-finwealth/) | Hồ sơ sức khoẻ gia đình (SQLCipher, FHIR R4), nhập phiếu khám bằng AI, nhắc uống thuốc và theo dõi bồi thường bảo hiểm | [health-finwealth/SETUP.md](health-finwealth/SETUP.md) |

## Luồng kết nối chính

```mermaid
flowchart LR
  U((Người dùng)) <--> CB[central-brain]
  CB -- MCP đọc + đồng bộ bí danh --> CR[comm-radar]
  CR -- nhắc việc iPhone --> CB
  CB -- MCP đọc / ghi có duyệt --> HW[home-wallet]
  CB -- MCP đọc / ghi có duyệt --> HF[health-finwealth]
  HF -- MCP chỉ đọc bảo hiểm & BHXH --> HW
```

- **Quy tắc tách dữ liệu cá nhân:** Toàn bộ mật khẩu, token, khoá mã hoá, tên thật, IP/Tailscale đều nằm ở file cấu hình cục bộ (tạo từ các file `*.example`, không commit vào git).
- **Quy tắc giao tiếp:** Các thành phần không mở thẳng cơ sở dữ liệu hay file cấu hình của nhau, chỉ trao đổi qua HTTP API hoặc MCP có xác thực token.
- **Bảng bí danh chuẩn:** `comm-radar` quản lý bảng tên thật → bí danh (`person_key`). `central-brain`, `home-wallet` và `health-finwealth` đồng bộ bảng này qua API nội bộ và giao diện web mà không cần chỉnh thủ công nhiều nơi.

## Thứ tự cài đặt khuyên dùng

1. **`comm-radar`**: Cài trước để có bảng bí danh chuẩn và nguồn việc cần làm (`cd comm-radar`, xem [comm-radar/SETUP.md](comm-radar/SETUP.md)).
2. **`home-wallet`**: Chạy `home-wallet/firefly-iii/init-local.sh`, cấu hình biến môi trường và khởi động Docker (`cd home-wallet`, xem [home-wallet/SETUP.md](home-wallet/SETUP.md)).
3. **`health-finwealth`**: Cài Python venv, tạo tài khoản admin, cấu hình kết nối sang `home-wallet` và `comm-radar` (`cd health-finwealth`, xem [health-finwealth/SETUP.md](health-finwealth/SETUP.md)).
4. **`central-brain`**: Cài dịch vụ trung tâm, điền URL/token của 3 thành phần trên và khởi động OpenClaw + `masking-proxy` (`cd central-brain`, xem [central-brain/README.md](central-brain/README.md)).
