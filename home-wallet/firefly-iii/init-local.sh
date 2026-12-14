#!/bin/bash
# Chuẩn bị các tệp riêng cho bản clone mới (không bao giờ ghi đè tệp đã có):
#   .env, .db.env              ← .env.example, .db.env.example (sinh sẵn khoá ngẫu nhiên, mật khẩu DB, PUID/PGID = user đang chạy)
#   import/profiles.json       ← import.example/profiles.example.json (trống: app tự tạo hồ sơ "Tài khoản chính" từ token)
#   import/token.txt           ← tệp trống quyền 600: dán Personal Access Token của Firefly vào sau khi tạo user
#   import/gold-price.json, import/fx-rates.json ← "{}" (Compose gắn từng tệp; thiếu thì Docker tạo nhầm thành thư mục)
#   import/config/, import/db/ ← thư mục trống
# Tệp tuỳ chọn (anthropic.env, wallet-mail.env, config/*.local.json) chép tay từ import.example/ khi cần.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
umask 077

rand() { head -c 64 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "$1"; }
made() { echo "  tạo $1"; }

if [ ! -f .env ] || [ ! -f .db.env ]; then
  pass=$(rand 24)
  if [ ! -f .env ]; then
    sed -e "s/^APP_KEY=.*/APP_KEY=$(rand 32)/" -e "s/^STATIC_CRON_TOKEN=.*/STATIC_CRON_TOKEN=$(rand 32)/" \
        -e "s/^DB_PASSWORD=.*/DB_PASSWORD=$pass/" -e "s/^PUID=.*/PUID=$(id -u)/" -e "s/^PGID=.*/PGID=$(id -g)/" \
        .env.example > .env && made .env
  fi
  if [ ! -f .db.env ]; then
    sed -e "s/^MYSQL_PASSWORD=.*/MYSQL_PASSWORD=$pass/" .db.env.example > .db.env && made .db.env
    [ -f .env ] && ! grep -q "^DB_PASSWORD=$pass$" .env && echo "  ! .env đã có sẵn: đặt DB_PASSWORD trong .env khớp MYSQL_PASSWORD trong .db.env"
  fi
fi

mkdir -p import/config import/db
[ -f import/profiles.json ] || { cp import.example/profiles.example.json import/profiles.json && made import/profiles.json; }
[ -f import/token.txt ] || { : > import/token.txt && made "import/token.txt (trống, dán token Firefly vào)"; }
for cache in gold-price fx-rates; do
  [ -f "import/$cache.json" ] || { echo '{}' > "import/$cache.json" && made "import/$cache.json"; }
done
echo "Xong. Bước tiếp: docker compose up -d app db, tạo user Firefly, tạo Personal Access Token, dán vào import/token.txt,"
echo "rồi docker compose up -d. Cấu hình mạng riêng: chép docker-compose.override.example.yml thành docker-compose.override.yml."
