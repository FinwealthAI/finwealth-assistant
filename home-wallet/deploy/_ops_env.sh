# Đọc cấu hình vận hành riêng của máy chủ (sao lưu, kênh báo lỗi) — dùng chung cho backup.sh và auto-deploy.sh.
# Tệp mặc định: firefly-iii/import/ops.env (gitignored, quyền 600; mẫu ở firefly-iii/import.example/ops.env.example).
# Đè đường dẫn bằng PF_OPS_ENV. Không `source` tệp: chỉ đọc từng dòng KEY=VALUE, giá trị lấy nguyên văn.
# Biến môi trường cùng tên (vd. đặt trong crontab) thắng giá trị trong tệp.

ops_get() {  # ops_get KEY [mặc định]
  local key=$1 def=${2-} line val file=${PF_OPS_ENV:-${OPS_ROOT:?}/firefly-iii/import/ops.env}
  if [[ -n ${!key-} ]]; then printf '%s' "${!key}"; return 0; fi
  if [[ -r $file ]]; then
    line=$(grep -E "^[[:space:]]*${key}=" "$file" | tail -n1)
    if [[ -n $line ]]; then
      val=${line#*=}
      val=${val%$'\r'}
      [[ $val =~ ^\"(.*)\"$ || $val =~ ^\'(.*)\'$ ]] && val=${BASH_REMATCH[1]}
      printf '%s' "$val"; return 0
    fi
  fi
  printf '%s' "$def"
}

# ops_alert TIN [tệp-đánh-dấu]: chạy ALERT_CMD (sh -c), tin nhắn đưa vào stdin và biến PF_ALERT_MSG.
# Mỗi tệp đánh dấu chỉ báo 1 lần/giờ cho khỏi dội tin. Không có ALERT_CMD thì im lặng. Lỗi khi báo không làm hỏng việc chính.
ops_alert() {
  local msg=$1 mark=${2-} cmd
  cmd=$(ops_get ALERT_CMD)
  [[ -n $cmd ]] || return 0
  if [[ -n $mark ]]; then
    [[ -f $mark && -z $(find "$mark" -mmin +60 2>/dev/null) ]] && return 0
    touch "$mark" 2>/dev/null || true
  fi
  printf '%s\n' "$msg" | PF_ALERT_MSG=$msg timeout 30 sh -c "$cmd" >/dev/null 2>&1 || true
}
