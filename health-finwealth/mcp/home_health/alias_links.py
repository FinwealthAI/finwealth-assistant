"""Bí danh của Health, chỉnh ở trang web "Bí danh" (/bi-danh), lưu trong DB của Health — không phải sửa .env.

comm-radar là chuẩn: bảng bí danh chung nằm ở comm-radar, Health chỉ ĐỌC qua API (shared_aliases.py). Ở đây giữ:

- địa chỉ + token đọc bảng chung (bảng ``app_setting``); chưa đặt thì dùng ``COMM_RADAR_ALIASES_*`` trong .env như cũ;
- với mỗi thành viên (bảng ``member_alias``): mã người comm-radar đã liên kết (``person_key``) và bí danh riêng.

Thứ tự chọn bí danh khi gửi ra AI (PrivacyGuard):
1) mã người đã liên kết → bí danh hiện tại của người đó bên comm-radar (đổi tên bí danh bên đó thì Health theo ngay;
   hai bí danh bị gộp thì theo ``moved`` sang mã mới; bí danh bị xoá thì bỏ qua bước này);
2) tên thành viên trùng một cách gọi trong bảng chung;
3) bí danh riêng đặt ở trang này, rồi ``MCP_MEMBER_ALIASES`` (đường cũ);
4) không có gì → tên thật.

Chỉ đọc bảng chung qua API, không mở DB / file của comm-radar. Log không ghi tên người.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from . import ledger
from .dates import now_iso
from .errors import DatabaseLocked
from .shared_aliases import SharedAliasConfig
from .text import fold

KEY_URL = "comm_radar_aliases_url"
KEY_TOKEN = "comm_radar_aliases_token"
MAX_ALIAS = 40

SOURCE_LABEL = {
    "link": "liên kết comm-radar",
    "shared": "trùng tên trong bảng comm-radar",
    "own": "bí danh riêng ở Health",
    "env": "MCP_MEMBER_ALIASES (.env cũ)",
    "": "chưa có — gửi tên thật",
}


# ------------------------------------------------------------------ cài đặt kết nối
def get_setting(conn, key: str) -> str:
    row = conn.execute("SELECT value FROM app_setting WHERE key = ?", (key,)).fetchone()
    return row[0] if row else ""


def set_setting(conn, key: str, value: str) -> None:
    if value:
        conn.execute("INSERT OR REPLACE INTO app_setting (key, value) VALUES (?, ?)", (key, value))
    else:
        conn.execute("DELETE FROM app_setting WHERE key = ?", (key,))


def default_cache() -> Path:
    return ledger.DB_PATH.parent / "shared-aliases.json"


def connection(conn) -> dict[str, Any]:
    """Kết nối đang đặt ở giao diện: {url, has_token, token_tail}. Không trả token."""
    token = get_setting(conn, KEY_TOKEN)
    return {"url": get_setting(conn, KEY_URL), "has_token": bool(token), "token_tail": token[-4:] if token else ""}


def save_connection(conn, url: str, token: str = "", *, clear: bool = False) -> None:
    """Lưu địa chỉ + token. Token để trống = giữ token cũ. clear=True hoặc địa chỉ trống = tắt (quay về .env nếu có)."""
    url = (url or "").strip()
    token = (token or "").strip()
    if clear or not url:
        set_setting(conn, KEY_URL, "")
        set_setting(conn, KEY_TOKEN, "")
        return
    if not (url.startswith("http://") or url.startswith("https://")) or len(url) > 300 or any(c.isspace() for c in url):
        raise ValueError("Địa chỉ comm-radar phải bắt đầu bằng http:// hoặc https://, vd http://127.0.0.1:8710/internal/aliases")
    if not token:
        token = get_setting(conn, KEY_TOKEN)
    if len(token) < 24:
        raise ValueError("Cần token đọc bảng bí danh (ALIASES_READ_TOKEN của comm-radar, ít nhất 24 ký tự)")
    set_setting(conn, KEY_URL, url)
    set_setting(conn, KEY_TOKEN, token)


def shared_config(settings, conn=None) -> SharedAliasConfig | None:
    """Cấu hình đọc bảng chung: đặt ở giao diện thì dùng, chưa đặt thì theo .env (settings.shared_aliases)."""
    def read(c):
        return get_setting(c, KEY_URL), get_setting(c, KEY_TOKEN)

    try:
        if conn is not None:
            url, token = read(conn)
        else:
            with ledger.connect() as c:
                url, token = read(c)
    except DatabaseLocked:
        url, token = "", ""
    if url and token:
        env_cfg = settings.shared_aliases
        return SharedAliasConfig(url=url, token=token,
                                 cache_file=env_cfg.cache_file if env_cfg else default_cache(),
                                 ttl_s=env_cfg.ttl_s if env_cfg else 60.0)
    return settings.shared_aliases


# ------------------------------------------------------------------ liên kết từng thành viên
def member_rows(conn, owner: str) -> dict[str, dict[str, str]]:
    return {r[0]: {"key": r[1] or "", "own": r[2] or ""} for r in conn.execute(
        "SELECT member_id, person_key, own_alias FROM member_alias WHERE owner = ?", (owner,))}


def _upsert(conn, owner: str, member_id: str, **fields) -> None:
    cur = member_rows(conn, owner).get(member_id, {"key": "", "own": ""})
    key = fields.get("key", cur["key"])
    own = fields.get("own", cur["own"])
    if not key and not own:
        conn.execute("DELETE FROM member_alias WHERE owner = ? AND member_id = ?", (owner, member_id))
        return
    conn.execute("INSERT OR REPLACE INTO member_alias (owner, member_id, person_key, own_alias, updated_at) "
                 "VALUES (?, ?, ?, ?, ?)", (owner, member_id, key or None, own or None, now_iso()))


def set_link(conn, owner: str, member_id: str, key: str) -> None:
    key = (key or "").strip()
    if len(key) > 40:
        raise ValueError("Mã người không hợp lệ")
    _upsert(conn, owner, member_id, key=key)


def set_own(conn, owner: str, member_id: str, alias: str) -> None:
    alias = " ".join((alias or "").split())
    if len(alias) > MAX_ALIAS or "," in alias or "=" in alias:
        raise ValueError(f"Bí danh tối đa {MAX_ALIAS} ký tự, không có dấu phẩy hay dấu bằng")
    _upsert(conn, owner, member_id, own=alias)


def follow(key: str, by_key: dict[str, dict], moved: dict[str, str]) -> dict | None:
    """Mục đang mang mã `key` (theo `moved` nếu mã đã bị gộp đi), hoặc None nếu bí danh không còn."""
    seen = set()
    while key and key not in by_key and key in moved and key not in seen:
        seen.add(key)
        key = moved[key]
    return by_key.get(key)


def suggest(member: dict, entries: list[dict]) -> list[dict]:
    """Bí danh bên comm-radar có thể là người này, theo tên: trùng hẳn trước, rồi trùng ≥ 2 chữ."""
    w = set(fold(member.get("name")).split())
    exact, near = [], []
    for e in entries:
        if not e.get("key"):
            continue
        best = 0
        for n in e["names"]:
            w2 = set(fold(n).split())
            if w2 and w2 == w:
                best = 99
                break
            best = max(best, len(w & w2))
        if best == 99:
            exact.append(e)
        elif best >= 2:
            near.append(e)
    return exact + near[:3]


def choose(members: list[dict], rows: dict[str, dict], entries: list[dict], moved: dict[str, str],
           env_own: dict[str, str] | None = None) -> dict[str, dict[str, Any]]:
    """{member_id: {alias, source, entry, lost}} theo thứ tự ở đầu tệp (dùng cho trang web và PrivacyGuard)."""
    by_key = {e["key"]: e for e in entries if e.get("key")}
    by_name: dict[str, dict] = {}
    for e in entries:
        for n in e["names"]:
            by_name.setdefault(fold(n), e)
    env_by = {fold(k): v for k, v in (env_own or {}).items()}
    env_by.update({k.strip().lower(): v for k, v in (env_own or {}).items()})
    out = {}
    for m in members:
        row = rows.get(m["id"], {"key": "", "own": ""})
        entry = follow(row["key"], by_key, moved) if row["key"] else None
        lost = bool(row["key"]) and entry is None
        if entry is not None:
            alias, source = entry["alias"], "link"
        elif fold(m["name"]) in by_name:
            entry = by_name[fold(m["name"])]
            alias, source = entry["alias"], "shared"
        elif row["own"]:
            alias, source = row["own"], "own"
        elif m["id"].lower() in env_by or fold(m["name"]) in env_by:
            alias, source = env_by.get(m["id"].lower()) or env_by[fold(m["name"])], "env"
        else:
            alias, source = "", ""
        out[m["id"]] = {"alias": alias, "source": source, "entry": entry, "lost": lost}
    return out
