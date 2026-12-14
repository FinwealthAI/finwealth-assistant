// Home Wallet — service worker TỐI THIỂU cho app cài lên màn hình chính (Android / iPhone).
// KHÔNG lưu số liệu hay trang nào vào máy: mọi request đi thẳng tới máy chủ như trên trình duyệt. Việc duy nhất: khi mở
// trang mà không tới được máy chủ (chưa bật Tailscale, mất mạng) hoặc máy chủ đang khởi động lại (vừa tự deploy) thì hiện
// hướng dẫn thay cho trang lỗi trống của trình duyệt. Phục vụ ở /sw.js (gốc) để có phạm vi cả app, không cần đăng nhập.
const page = (title, lines) => `<!doctype html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${title} · Home Wallet</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.55 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
background:#f0f2f5;color:#374151}.c{max-width:360px;margin:24px;padding:24px;border-radius:16px;background:#fff;border:1px solid #e5e7eb;
box-shadow:0 10px 30px rgba(17,24,39,.08)}.b{display:flex;align-items:center;gap:10px;margin-bottom:14px;font-weight:700;color:#111827}
.m{display:grid;place-items:center;width:32px;height:32px;border-radius:9px;background:linear-gradient(135deg,#059669,#0d9488);color:#fff;font-weight:800}
h1{font-size:19px;margin:0 0 6px;color:#111827}ol{padding-left:20px;margin:10px 0 16px}
a{display:inline-block;padding:10px 18px;border-radius:10px;background:#059669;color:#fff;text-decoration:none;font-weight:600}</style>
</head><body><div class="c"><div class="b"><span class="m">P</span>Home Wallet</div><h1>${title}</h1>${lines}
<a href="">Thử lại</a></div></body></html>`;

const OFFLINE = page("Chưa kết nối được", `<p>Không tới được máy chủ ví. Kiểm tra:</p>
<ol><li>Điện thoại đang có mạng (Wi‑Fi hoặc 4G).</li><li>App <b>Tailscale</b> đang bật (hiện <b>Connected</b>).</li></ol>`);
const RESTARTING = page("Máy chủ đang khởi động lại", `<p>Ví vừa được cập nhật và đang khởi động lại, thường mất dưới một phút.
Dữ liệu không bị ảnh hưởng.</p>`);

const html = (body) => new Response(body, {status: 503, headers: {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store"}});

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.mode !== "navigate" || req.method !== "GET") return;   // API, ảnh, CSS…: để trình duyệt tự xử lý
  // Trang của ví chỉ trả 200/404; 502–504 là do Tailscale Serve không gọi được container (đang tự deploy / khởi động lại).
  event.respondWith(fetch(req).then((res) => (res.status >= 502 && res.status <= 504 ? html(RESTARTING) : res),
                                    () => html(OFFLINE)));
});
