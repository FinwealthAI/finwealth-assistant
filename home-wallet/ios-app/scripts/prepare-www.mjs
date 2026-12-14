// Tạo thư mục www/ (thứ duy nhất nằm trong app): trang báo lỗi cục bộ, điền địa chỉ máy chủ từ capacitor.config.json
// (tệp riêng, tạo từ capacitor.config.example.json + WALLET_SERVER_URL, xem dưới).
// Toàn bộ giao diện Home Wallet được tải từ máy chủ đó, không đóng gói vào app, nên sửa giao diện không cần build lại app.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const configPath = join(root, 'capacitor.config.json');
// capacitor.config.json là tệp riêng (chứa địa chỉ máy chủ của bạn, không commit). Tạo từ capacitor.config.example.json:
//   WALLET_SERVER_URL=http://<địa chỉ Tailscale máy chủ>:8081 npm run sync
// Đã có tệp và không đặt biến thì dùng tệp đang có.
const serverUrl = (process.env.WALLET_SERVER_URL || '').trim();
if (serverUrl) {
  if (!/^https?:\/\/[^\s'"<>\/]+(:\d+)?\/?$/.test(serverUrl)) throw new Error('WALLET_SERVER_URL không hợp lệ (vd. http://100.64.0.1:8081).');
  const generated = JSON.parse(readFileSync(join(root, 'capacitor.config.example.json'), 'utf8'));
  generated.server.url = serverUrl.replace(/\/$/, '');
  generated.server.allowNavigation = [new URL(serverUrl).hostname];
  writeFileSync(configPath, JSON.stringify(generated, null, 2) + '\n');
} else if (!existsSync(configPath)) {
  throw new Error('Chưa có capacitor.config.json. Chạy: WALLET_SERVER_URL=http://<máy chủ>:8081 npm run sync');
}
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const url = config.server?.url;
if (!/^https?:\/\/[^\s'"<>]+$/.test(url || '')) throw new Error('capacitor.config.json: server.url không hợp lệ.');
const html = readFileSync(join(root, 'web/offline.html'), 'utf8').replace('__SERVER_URL__', url);
mkdirSync(join(root, 'www'), { recursive: true });
writeFileSync(join(root, config.webDir, 'offline.html'), html);
// Capacitor yêu cầu webDir có index.html; app không dùng tới vì server.url đã chiếm màn hình khởi động.
writeFileSync(join(root, config.webDir, 'index.html'), html);
console.log(`www/ sẵn sàng, máy chủ: ${url}`);
