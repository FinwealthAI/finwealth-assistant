# Home Wallet cho iPhone

App chỉ chứa **phần giao diện**. Dữ liệu, đăng nhập Firefly và toàn bộ logic vẫn chạy ở máy chủ `wallet_ui` trên máy chủ của bạn; app mở giao diện từ máy chủ đó qua Tailscale (`http://IP-MAY-CHU:8081`). Nhờ vậy sửa giao diện chỉ cần rebuild container, không phải build lại app.

Điều kiện dùng app (cả hai cách bên dưới): **Tailscale trên iPhone đang bật** và **laptop đang chạy container `wallet_ui`**. Nếu không, app hiện trang "Không kết nối được" với nút Thử lại.

## Cách 1 — Thêm vào Màn hình chính (không cần Mac, không cần Apple Developer)

1. Bật Tailscale trên iPhone.
2. Mở **Safari** (phải là Safari) → `http://IP-MAY-CHU:8081` → đăng nhập.
3. Nút Chia sẻ → **Thêm vào MH chính** → Thêm.

Mở từ icon sẽ chạy toàn màn hình như app, có icon Home Wallet riêng. Phiên đăng nhập của bản này tách khỏi Safari nên đăng nhập một lần nữa (giữ 30 ngày).

## Cách 2 — App native qua Xcode (cần Mac)

Dự án Xcode đã sinh sẵn trong `ios/` (Capacitor 8, Swift Package Manager, không cần CocoaPods). Linux không build được iOS nên bước này làm trên Mac:

```bash
cd ios-app
npm install          # tải @capacitor/*, Xcode cần thư mục node_modules
WALLET_SERVER_URL=http://<địa chỉ máy chủ>:8081 npm run sync   # tạo capacitor.config.json, www/ và đồng bộ vào ios/
npm run open         # mở Xcode
```

Trong Xcode: chọn target **App** → **Signing & Capabilities** → chọn **Team** (Apple ID của bạn) → cắm iPhone → bấm Run. Bundle ID là `com.example.homewallet`; nếu Xcode báo trùng, đổi thành ID riêng của bạn (đổi đồng thời `appId` trong `capacitor.config.example.json` rồi chạy lại `npm run sync`).

- Apple ID miễn phí: app chạy được trên máy của bạn nhưng **hết hạn sau 7 ngày**, phải Run lại từ Xcode.
- Apple Developer Program (99 USD/năm): cài qua TestFlight, không hết hạn mỗi tuần.
- Xcode cần hỗ trợ Swift tools 5.9 (Xcode 15 trở lên); iOS tối thiểu 15.

## Đổi địa chỉ máy chủ

`capacitor.config.json` là tệp riêng, không commit; tạo (hoặc đổi địa chỉ) bằng `WALLET_SERVER_URL=http://<địa chỉ máy chủ>:8081 npm run sync`, từ `capacitor.config.example.json`, rồi Run lại. Địa chỉ phải có trong `ALLOWED_HOSTS` của `wallet-ui` (đặt ở `firefly-iii/docker-compose.override.yml`, hoặc `docker-compose.server.yml` trên máy chủ). `capacitor.config.json` là chỗ duy nhất của app iOS chứa địa chỉ máy chủ của bạn.

## Ghi chú kỹ thuật

- Máy chủ chỉ có HTTP (không HTTPS), nên `Info.plist` bật `NSAllowsArbitraryLoadsInWebContent` (chỉ cho web view của app, không mở cho mã native). Đường truyền đã được Tailscale mã hóa. Nếu sau này bật HTTPS qua `tailscale serve`, có thể bỏ khóa này.
- `Info.plist` khóa giao diện **Sáng** và hướng **dọc** trên iPhone: giao diện chưa có chế độ tối, nên thanh trạng thái phải chữ tối trên header trắng.
- Giao diện đã xử lý vùng an toàn (tai thỏ, thanh Home) bằng `env(safe-area-inset-*)`, nên `contentInset` đặt `never`.
- Icon và splash vẽ lại từ logo trong `index.html` bằng `python3 make-icons.py` (ghi cả vào `WalletUIClone/icons/` cho bản Cách 1 và vào `ios/` cho bản Xcode).
- `www/` và `ios/App/App/public` là thư mục sinh ra, không commit.
