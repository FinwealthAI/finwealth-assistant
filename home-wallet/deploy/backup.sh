#!/usr/bin/env bash
# Sao lưu MÃ HOÁ home-wallet (Ví) vào BACKUP_DIR: một file home-wallet-<thời điểm>.tar.age (hoặc .tar.gpg) gồm
#   wallet-ui.db        bản chụp nhất quán (VACUUM INTO trong container wallet_ui, ra /dev/shm của container)
#   firefly.sql         mariadb-dump của Firefly III (chạy trong container firefly_iii_db)
#   import/             profiles.json, token.txt, các *.env và config/ — KHÔNG gồm import/db, import/backups
#   env/                firefly-iii/.env và .db.env (APP_KEY, mật khẩu DB) — để khôi phục chỉ cần khoá age/passphrase
#   MANIFEST.sha256
# Không ghi bản trần ra đĩa máy chủ: phần chưa mã hoá chỉ nằm trong RAM (/dev/shm) rồi bị xoá.
# Cấu hình: firefly-iii/import/ops.env (BACKUP_DIR, BACKUP_AGE_RECIPIENT hoặc BACKUP_GPG_PASSFILE, BACKUP_KEEP_DAYS, ALERT_CMD).
# Chạy tay, bằng cron hằng đêm, hoặc để auto-deploy.sh gọi trước mỗi lần thay container (khi máy chủ không có backup_server.sh).
#   0 3 * * * $HOME/home-wallet/deploy/backup.sh >> $HOME/logs/home-wallet-backup.log 2>&1
# Bản cũ tên private_finance-*.tar.* (trước khi đổi tên repo) vẫn được tính khi giữ/dọn.
# Cần: docker (user thuộc nhóm docker), age hoặc gpg; stack đang chạy.
set -euo pipefail
umask 077
OPS_ROOT=${PF_REPO:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}
. "$OPS_ROOT/deploy/_ops_env.sh"
APP=$OPS_ROOT/firefly-iii
state_base=${XDG_STATE_HOME:-$HOME/.local/state}
STATE=${PF_DEPLOY_STATE:-$state_base/home-wallet-deploy}
[[ -z ${PF_DEPLOY_STATE-} && ! -d $STATE && -d $state_base/private_finance-deploy ]] && STATE=$state_base/private_finance-deploy
UI=${PF_UI_CONTAINER:-wallet_ui}
DB=${PF_DB_CONTAINER:-firefly_iii_db}
mkdir -p "$STATE"

die() { echo "LỖI: $*" >&2; exit 1; }
stage="" out="" shmfile="/dev/shm/pf-backup-$$.db"
finish() {
  local rc=$?
  [[ -n $stage ]] && rm -rf -- "$stage"
  [[ -n $out ]] && rm -f -- "$out.part"
  docker exec "$UI" rm -f "$shmfile" >/dev/null 2>&1 || true
  ((rc == 0)) || ops_alert "⚠️ home-wallet (Ví): sao lưu LỖI (mã $rc) lúc $(date '+%F %T'). Xem log sao lưu trên máy chủ." "$STATE/backup-alerted"
  exit "$rc"
}
trap finish EXIT

backup_dir=$(ops_get BACKUP_DIR)
recipient=$(ops_get BACKUP_AGE_RECIPIENT)
passfile=$(ops_get BACKUP_GPG_PASSFILE)
keep_days=$(ops_get BACKUP_KEEP_DAYS 14)
[[ -n $backup_dir ]] || die "chưa đặt BACKUP_DIR trong firefly-iii/import/ops.env"
[[ $keep_days =~ ^[0-9]+$ ]] || die "BACKUP_KEEP_DAYS phải là số ngày"

if [[ -n $recipient ]]; then
  command -v age >/dev/null || die "đã đặt BACKUP_AGE_RECIPIENT nhưng chưa cài age (sudo apt install age)"
  [[ $recipient == age1* ]] || die "BACKUP_AGE_RECIPIENT phải là khoá CÔNG KHAI age1…"
  ext=age
  encrypt() { age -r "$recipient"; }
elif [[ -n $passfile ]]; then
  command -v gpg >/dev/null || die "chưa cài gpg"
  [[ -r $passfile && -s $passfile ]] || die "không đọc được BACKUP_GPG_PASSFILE ($passfile)"
  ext=gpg
  gpg_opts=(--batch --quiet --yes --pinentry-mode loopback --passphrase-file "$passfile")
  encrypt() { gpg "${gpg_opts[@]}" --symmetric --cipher-algo AES256 --compress-algo none; }
else
  die "chưa cấu hình mã hoá: đặt BACKUP_AGE_RECIPIENT (khuyên dùng) hoặc BACKUP_GPG_PASSFILE trong ops.env"
fi

exec 8>"$STATE/backup.lock"
flock -n 8 || die "một lần sao lưu khác đang chạy"

shm=${BACKUP_STAGING_DIR:-/dev/shm}  # phải là tmpfs (RAM)
[[ -d $shm && -w $shm ]] || die "không ghi được $shm (tmpfs) — không gom bản trần ra đĩa"
stage=$(mktemp -d -p "$shm" pf-backup.XXXXXX)
ts=$(date +%Y%m%d-%H%M%S)

echo "[1/5] Chụp wallet-ui.db…"
docker exec "$UI" node -e '
  const {DatabaseSync}=require("node:sqlite");
  const d=new DatabaseSync(process.env.WALLET_DB_FILE||"/data/db/wallet-ui.db");
  d.exec("VACUUM INTO \x27"+process.argv[1]+"\x27"); d.close();' "$shmfile"
docker exec "$UI" cat "$shmfile" >"$stage/wallet-ui.db"
docker exec "$UI" rm -f "$shmfile"
[[ -s $stage/wallet-ui.db ]] || die "bản chụp wallet-ui.db rỗng"

echo "[2/5] Dump Firefly III (MariaDB)…"
docker exec "$DB" sh -c 'd=$(command -v mariadb-dump || command -v mysqldump) || exit 3
  MYSQL_PWD="$MYSQL_PASSWORD" exec "$d" --single-transaction --quick --routines -u"$MYSQL_USER" "$MYSQL_DATABASE"' \
  >"$stage/firefly.sql"
[[ -s $stage/firefly.sql ]] || die "dump Firefly rỗng"

echo "[3/5] Gom cấu hình…"
mkdir -p "$stage/import" "$stage/env"
for f in "$APP"/import/*; do
  case ${f##*/} in db|backups) continue ;; esac
  [[ -e $f ]] && cp -a -- "$f" "$stage/import/"
done
for f in .env .db.env docker-compose.server.yml docker-compose.override.yml; do
  [[ -f $APP/$f ]] && cp -- "$APP/$f" "$stage/env/"
done
(cd "$stage" && find . -type f ! -name MANIFEST.sha256 -print0 | sort -z | xargs -0 -r sha256sum) >"$stage/MANIFEST.sha256"

echo "[4/5] Mã hoá ($ext)…"
mkdir -p "$backup_dir"
chmod 700 "$backup_dir" 2>/dev/null || true
out=$backup_dir/home-wallet-$ts.tar.$ext
tar -cf - -C "$stage" . | encrypt >"$out.part"
if [[ $ext == age ]]; then
  [[ $(head -c 21 "$out.part") == "age-encryption.org/v1" ]] || die "file age không hợp lệ"
else
  gpg "${gpg_opts[@]}" --decrypt "$out.part" | tar -tf - >"$stage/.list" || die "giải mã thử bản gpg thất bại"
  grep -qx "./wallet-ui.db" "$stage/.list" || die "bản gpg thiếu wallet-ui.db"
fi
chmod 600 "$out.part" 2>/dev/null || true
mv -- "$out.part" "$out"
date +%s >"$STATE/last-backup"
rm -f "$STATE/backup-alerted"

echo "[5/5] Dọn bản cũ (giữ $keep_days ngày, tối thiểu 3 bản)…"
# xếp theo thời điểm trong tên (bỏ tiền tố), để bản home-wallet-* và bản cũ private_finance-* xen đúng thứ tự
mapfile -t all < <(find "$backup_dir" -maxdepth 1 -type f \( -name 'home-wallet-*.tar.age' -o -name 'home-wallet-*.tar.gpg' \
  -o -name 'private_finance-*.tar.age' -o -name 'private_finance-*.tar.gpg' \) |
  awk '{n=$0; sub(/.*\/(home-wallet|private_finance)-/, "", n); print n "\t" $0}' | sort -r | cut -f2-)
for f in "${all[@]:3}"; do
  [[ -n $(find "$f" -maxdepth 0 -mtime +"$keep_days") ]] && rm -f -- "$f" && echo "  xoá ${f##*/}"
done
echo "OK $(du -h "$out" | cut -f1) → $out"
