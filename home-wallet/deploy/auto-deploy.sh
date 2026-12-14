#!/bin/bash
# Tự deploy khi có commit mới trên origin/main — chạy trên máy chủ chạy stack bằng crontab của user chạy app, mỗi phút:
#   * * * * * $HOME/home-wallet/deploy/auto-deploy.sh >> $HOME/logs/home-wallet-deploy.log 2>&1
# (repo trước tên private_finance: máy đang chạy cứ giữ dòng crontab cũ tới khi đổi tên thư mục.)
# Thư mục repo mặc định là thư mục chứa script này (đè bằng PF_REPO); trạng thái ở ~/.local/state (đè bằng PF_DEPLOY_STATE).
#
# Vì server chỉ mở qua Tailscale nên GitHub không gọi webhook vào được: server tự hỏi GitHub (git fetch qua deploy key).
# Mỗi lần có commit mới:
#   1. Chỉ nhận fast-forward; cây làm việc phải sạch (tệp riêng của server như docker-compose.server.yml, backup_server.sh
#      nằm trong .git/info/exclude nên không tính).
#   2. Xem commit đổi những gì:
#        WalletUIClone/ (trừ test/ và *.md)  → build lại wallet-ui + wallet-mcp
#        firefly-iii/docker-compose.yml      → build + `up -d` toàn bộ stack (compose chỉ tạo lại dịch vụ có cấu hình đổi)
#        phần khác (ios-app/, README, test…) → chỉ cập nhật mã, không khởi động lại gì
#   3. Build image mới, chạy toàn bộ unit test (WalletUIClone/test) NGAY TRONG image mới. Build/test hỏng → giữ nguyên bản đang chạy.
#   4. Backup (backup_server.sh của máy, hoặc deploy/backup.sh khi ops.env có BACKUP_DIR) rồi thay container, chờ wallet-ui trả 200 và wallet-mcp healthz 200.
#      Không lên trong 120 giây → tự quay lại image + commit cũ.
#   Commit hỏng được ghi lại để không thử lại mỗi phút; push commit sửa lỗi là tự deploy lại.
#   Có ALERT_CMD trong firefly-iii/import/ops.env thì mỗi lần thất bại báo ra ngoài (vd. Telegram), tối đa 1 lần/giờ.
#
# Lệnh tay:  auto-deploy.sh status   — bản đang chạy, lần deploy gần nhất, commit bị từ chối
#            auto-deploy.sh dry-run  — chỉ báo sẽ làm gì với commit mới, không đổi gì
#            auto-deploy.sh retry    — quên commit bị từ chối, thử lại ngay
#            auto-deploy.sh pause | resume — tạm ngưng / bật lại tự deploy (vd. khi đang sửa tay trên server)
#
# Cả thân script nằm trong main(): bash đọc hết hàm trước khi chạy, nên `git merge` sửa chính tệp này giữa chừng vẫn an toàn.

main() {
  set -uo pipefail
  umask 077
  # PF_EXTRA_PATH: chỉ dùng khi kiểm thử script (thay docker/curl bằng bản giả)
  export PATH=${PF_EXTRA_PATH:+$PF_EXTRA_PATH:}/usr/local/bin:/usr/bin:/bin

  local REPO=${PF_REPO:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}
  local APP=$REPO/firefly-iii
  # trạng thái: home-wallet-deploy; máy cũ đã có private_finance-deploy (trước khi đổi tên repo) thì dùng tiếp thư mục đó
  local state_base=${XDG_STATE_HOME:-$HOME/.local/state}
  local STATE=${PF_DEPLOY_STATE:-$state_base/home-wallet-deploy}
  [[ -z ${PF_DEPLOY_STATE-} && ! -d $STATE && -d $state_base/private_finance-deploy ]] && STATE=$state_base/private_finance-deploy
  local BRANCH=main
  local -a COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.server.yml)
  local -a WALLET_SERVICES=(wallet-ui wallet-mcp)
  local -a WALLET_IMAGES=(firefly-iii-wallet-ui firefly-iii-wallet-mcp)
  local MODE=${1:-run}

  mkdir -p "$STATE"
  log() { echo "$(date '+%F %T') $*"; }
  # Cấu hình vận hành riêng của máy (firefly-iii/import/ops.env): kênh báo lỗi ALERT_CMD, sao lưu deploy/backup.sh
  local OPS_ROOT=$REPO
  if [[ -r $REPO/deploy/_ops_env.sh ]]; then . "$REPO/deploy/_ops_env.sh"; else ops_get() { printf '%s' "${2-}"; }; ops_alert() { :; }; fi

  case "$MODE" in
    status)
      echo "Đang chạy: $(git -C "$REPO" log -1 --format='%h %s (%cd)' --date=format:'%d/%m %H:%M')"
      [[ -f $STATE/last-deploy ]] && echo "Deploy gần nhất: $(cat "$STATE/last-deploy")"
      [[ -f $STATE/failed ]] && echo "Commit bị từ chối: $(cat "$STATE/failed")"
      [[ -f $STATE/paused ]] && echo "ĐANG TẠM NGƯNG tự deploy (auto-deploy.sh resume để bật lại)"
      return 0 ;;
    pause)  date '+%F %T' > "$STATE/paused"; echo "Đã tạm ngưng tự deploy"; return 0 ;;
    resume) rm -f "$STATE/paused"; echo "Đã bật lại tự deploy"; return 0 ;;
    retry)  rm -f "$STATE/failed"; MODE=run ;;
    run|dry-run) ;;
    *) echo "Dùng: $0 [run|dry-run|status|retry|pause|resume]" >&2; return 2 ;;
  esac

  [[ -f $STATE/paused && $MODE == run ]] && return 0

  # Một lượt mỗi lúc: cron chạy mỗi phút, một lượt build + test có thể lâu hơn thế
  exec 9>"$STATE/lock"
  flock -n 9 || return 0

  cd "$REPO" || { log "LỖI không vào được $REPO"; return 1; }
  if ! git fetch --quiet origin "$BRANCH" 2>"$STATE/fetch.err"; then
    # Mạng chập chờn thì lặng lẽ thử lại phút sau; chỉ ghi log mỗi giờ một lần cho khỏi đầy log
    if [[ ! -f $STATE/fetch-warned || -n $(find "$STATE/fetch-warned" -mmin +60) ]]; then
      log "CẢNH BÁO git fetch lỗi: $(tr '\n' ' ' < "$STATE/fetch.err")"; touch "$STATE/fetch-warned"
    fi
    return 0
  fi
  rm -f "$STATE/fetch-warned"

  local OLD NEW
  OLD=$(git rev-parse HEAD)
  NEW=$(git rev-parse "origin/$BRANCH")
  [[ $OLD == "$NEW" ]] && return 0
  [[ $MODE == run && -f $STATE/failed && $(cut -d' ' -f1 "$STATE/failed") == "$NEW" ]] && return 0

  local SUBJECT
  SUBJECT=$(git log -1 --format='%h %s' "$NEW")
  fail() {  # $1 = lý do; ghi commit bị từ chối để không thử lại mỗi phút
    log "THẤT BẠI $SUBJECT — $1"
    echo "$NEW $(date '+%F %T') $1" > "$STATE/failed"
    # Báo ra ngoài (ALERT_CMD trong ops.env), tối đa 1 lần/giờ. Chỉ gửi mã commit + lý do, không gửi log.
    ops_alert "⚠️ home-wallet (Ví): tự deploy THẤT BẠI $(git -C "$REPO" rev-parse --short "$NEW") — ${1:0:300}. Bản đang chạy giữ nguyên; xem auto-deploy.sh status." "$STATE/alert-sent"
  }

  if ! git merge-base --is-ancestor "$OLD" "$NEW"; then
    fail "origin/$BRANCH không phải fast-forward từ $(git rev-parse --short "$OLD") (có ai force-push?). Sửa tay trên server."
    return 1
  fi
  if [[ -n $(git status --porcelain --untracked-files=no) ]]; then
    fail "cây làm việc trên server có sửa đổi chưa commit: $(git status --porcelain --untracked-files=no | tr '\n' ' ')"
    return 1
  fi

  local CHANGED WALLET=0 STACK=0
  CHANGED=$(git diff --name-only "$OLD" "$NEW")
  [[ -n $(grep -E '^WalletUIClone/' <<<"$CHANGED" | grep -vE '^WalletUIClone/test/|\.md$') ]] && WALLET=1
  grep -qxE 'firefly-iii/docker-compose\.yml' <<<"$CHANGED" && STACK=1 && WALLET=1

  local PLAN="chỉ cập nhật mã"
  ((WALLET)) && PLAN="build + test + thay wallet-ui, wallet-mcp"
  ((STACK)) && PLAN="build + test + up -d toàn bộ stack (docker-compose.yml đổi)"
  if [[ $MODE == dry-run ]]; then
    echo "Commit mới: $(git log --format='%h %s' "$OLD..$NEW" | tr '\n' ';')"
    echo "Tệp đổi: $(tr '\n' ' ' <<<"$CHANGED")"
    echo "Sẽ: $PLAN"
    return 0
  fi

  log "BẮT ĐẦU $(git rev-parse --short "$OLD") → $SUBJECT: $PLAN"
  git merge --ff-only --quiet "$NEW" || { fail "git merge --ff-only lỗi"; return 1; }

  if ((!WALLET)); then
    echo "$NEW $(date '+%F %T') $SUBJECT (không cần khởi động lại)" > "$STATE/last-deploy"
    rm -f "$STATE/failed"
    log "XONG $SUBJECT (không đổi mã chạy, không khởi động lại)"
    return 0
  fi

  # Bước lỗi trước khi thay container: đưa mã + nhãn image về như cũ, bản đang chạy không bị đụng tới
  rollback_code() {
    git reset --hard --quiet "$OLD"
    local i
    for i in "${!WALLET_IMAGES[@]}"; do
      docker image inspect "${WALLET_IMAGES[$i]}:pre-deploy" >/dev/null 2>&1 &&
        docker tag "${WALLET_IMAGES[$i]}:pre-deploy" "${WALLET_IMAGES[$i]}:latest"
    done
  }

  local img
  for img in "${WALLET_IMAGES[@]}"; do
    docker image inspect "$img:latest" >/dev/null 2>&1 && docker tag "$img:latest" "$img:pre-deploy"
  done

  cd "$APP" || return 1
  local OUT=$STATE/build.log
  if ! "${COMPOSE[@]}" build "${WALLET_SERVICES[@]}" >"$OUT" 2>&1; then
    rollback_code; fail "build lỗi: $(tail -5 "$OUT" | tr '\n' ' ')"; return 1
  fi

  # Unit test chạy trong chính image vừa build (đủ node_modules + poppler như lúc chạy thật), không mạng
  OUT=$STATE/test.log
  if ! docker run --rm --network none -v "$REPO/WalletUIClone/test:/app/test:ro" \
      "${WALLET_IMAGES[0]}:latest" sh -c 'node --test --test-reporter=spec test/*.test.js' >"$OUT" 2>&1; then
    rollback_code; fail "test hỏng: $(grep -E '^(not ok|✖)' "$OUT" | head -5 | tr '\n' ' ') (chi tiết: $OUT)"; return 1
  fi
  log "test OK: $(grep -E '^ℹ (pass|fail) ' "$OUT" | tr '\n' ' ')"

  # Sao lưu trước khi thay container: ưu tiên backup_server.sh riêng của máy (giữ cách cũ); không có thì dùng
  # deploy/backup.sh (mã hoá age/gpg) khi ops.env đã đặt BACKUP_DIR.
  local BACKUP_CMD=""
  if [[ -x $APP/backup_server.sh ]]; then BACKUP_CMD=$APP/backup_server.sh
  elif [[ -n $(ops_get BACKUP_DIR) ]]; then BACKUP_CMD=$REPO/deploy/backup.sh
  fi
  if [[ -n $BACKUP_CMD ]]; then
    "$BACKUP_CMD" >"$STATE/backup.log" 2>&1 && log "backup OK" ||
      { rollback_code; fail "backup trước deploy lỗi: $(tail -3 "$STATE/backup.log" | tr '\n' ' ')"; return 1; }
  fi

  OUT=$STATE/up.log
  if ((STACK)); then
    "${COMPOSE[@]}" up -d >"$OUT" 2>&1
  else
    "${COMPOSE[@]}" up -d --no-deps "${WALLET_SERVICES[@]}" >"$OUT" 2>&1
  fi
  local UP_STATUS=$?

  local ok=0 t
  if ((UP_STATUS == 0)); then
    for t in $(seq 1 24); do
      sleep 5
      if [[ $(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:8081/) == 200 &&
            $(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:8082/healthz) == 200 ]]; then
        ok=1; break
      fi
    done
  fi

  if ((ok)); then
    echo "$NEW $(date '+%F %T') $SUBJECT" > "$STATE/last-deploy"
    rm -f "$STATE/failed"
    log "XONG $SUBJECT — wallet-ui + wallet-mcp đã chạy bản mới"
    docker image prune -f >/dev/null 2>&1
    return 0
  fi

  # Bản mới không lên: quay lại image + commit cũ (dữ liệu nằm ở volume/bind mount nên không mất gì)
  local WHY="container không lên sau 120 giây"
  ((UP_STATUS)) && WHY="docker compose up lỗi: $(tail -5 "$OUT" | tr '\n' ' ')"
  docker logs --tail 30 wallet_ui >"$STATE/wallet_ui-failed.log" 2>&1
  rollback_code
  cd "$APP" || return 1
  if ((STACK)); then "${COMPOSE[@]}" up -d >>"$OUT" 2>&1; else "${COMPOSE[@]}" up -d --no-deps "${WALLET_SERVICES[@]}" >>"$OUT" 2>&1; fi
  fail "$WHY → đã quay lại $(git -C "$REPO" rev-parse --short HEAD) (log container: $STATE/wallet_ui-failed.log)"
  return 1
}

main "$@"
exit $?
