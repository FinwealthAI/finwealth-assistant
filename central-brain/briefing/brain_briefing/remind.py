"""Lời nhắc iPhone cho việc vừa NHẬN trên comm-radar — code thuần, KHÔNG gọi LLM.

  comm-radar (bấm Nhận việc) → POST /remind trên dịch vụ phone (Bearer COMM_RADAR_REMIND_TOKEN, chỉ từ máy này)
  → hàng đợi SQLite → Gateway `node.invoke` `reminders.add` trên iPhone.

iPhone chưa nhận lệnh (App OpenClaw đang đóng): giữ trong hàng đợi, thử lại, và báo iPhone (tiêu đề
gateway.REMIND_TITLE, dưới là tên các việc đang chờ) để chủ mở App. Thử lại sau lỗi: kiểm `reminders.list` trước, tránh tạo trùng.

Chống rung máy liên tục: mỗi `node.invoke` tới iPhone đang mất kết nối làm Gateway OpenClaw thử đánh thức App, không
được thì tự gửi thông báo "OpenClaw needs a quick reopen" (tối đa 10 phút một lần). Nên khi iPhone mất kết nối
(`node.list` connected=false), việc MỚI được thử một lần (cơ hội đánh thức im lặng), việc đã thử rồi thì KHÔNG gọi
iPhone nữa — chỉ hỏi `node.list` (không đánh thức) mỗi phút, iPhone kết nối lại thì gửi ngay. Thông báo của mình:
báo khi có việc mới đang chờ, nhắc lại tối đa ALERT_EVERY một lần.

Tên việc chứa tên thật người khác → không được quay về agent (Gemini): lời nhắc mang dấu MARKER ở đầu tên, /ingest
bỏ các dòng có dấu này (agent vẫn thấy việc qua MCP comm-radar, đã ẩn danh).

Chỉ TẠO lời nhắc. Tick xong do chủ tự làm trong app Lời nhắc (App OpenClaw không có lệnh sửa / đánh dấu xong).
"""

from __future__ import annotations

import json
import logging
import os
import re
import sqlite3
from collections.abc import Awaitable, Callable, Mapping
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from .gateway import GatewayError

log = logging.getLogger("brain_briefing.remind")

MARKER = "📡"
KEY_RE = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
MAX_TITLE = 200
MAX_NOTES = 1000
RETRY_FOR = timedelta(days=3)
MAX_BACKOFF_S = 1800
DEFAULT_ALERT_MINUTES = 180
MIN_ALERT_MINUTES = 5
MAX_ALERT_MINUTES = 1440
ALERT_EVERY = timedelta(minutes=DEFAULT_ALERT_MINUTES)
OFFLINE_POLL_S = 60  # iPhone mất kết nối: xem lại node.list sau chừng này, không gọi lệnh (không đánh thức)
INVOKE_TIMEOUT_MS = 30_000
ALERT_BODY = "Mở OpenClaw để thêm việc vừa nhận vào Lời nhắc."
# lỗi iPhone trả về mà thử lại cũng vô ích (thiếu quyền Lời nhắc, dữ liệu sai): báo chủ ngay, thôi thử
PERMANENT = ("REMINDERS_PERMISSION", "REMINDERS_INVALID", "PERMISSION_MISSING", "not allowed", "denied")

Rpc = Callable[[str, dict, float], Awaitable[dict]]


def parse_alert_minutes(value: Any, default: int = DEFAULT_ALERT_MINUTES) -> int:
    """Số phút nhắc lại việc chờ trên iPhone; giá trị rác → default, kẹp trong [MIN_ALERT_MINUTES, MAX_ALERT_MINUTES]."""
    try:
        minutes = int(str(value).strip()) if value not in (None, "") else default
    except (TypeError, ValueError):
        minutes = default
    return max(MIN_ALERT_MINUTES, min(MAX_ALERT_MINUTES, minutes))


def parse_flag(value: Any, default: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    text = str(value if value is not None else "").strip().lower()
    if text in ("1", "true", "on", "yes", "có"):
        return True
    if text in ("0", "false", "off", "no", "không"):
        return False
    return default


def effective_alert_repeat(notify_dir: Path | None = None, env: Mapping[str, str] | None = None) -> bool:
    """Có nhắc lại việc đang chờ (đã tới hạn) hay không: trang cài đặt thắng REMIND_ALERT_REPEAT trong .env.
    Mặc định KHÔNG: việc mới chỉ báo một lần."""
    env = os.environ if env is None else env
    if notify_dir is not None:
        from .proactive import config as pconfig

        saved = pconfig.load(pconfig.path_of(notify_dir))
        if saved is not None and "remind_repeat" in saved:
            return parse_flag(saved.get("remind_repeat"))
    return parse_flag(env.get("REMIND_ALERT_REPEAT"))


def effective_alert_every(notify_dir: Path | None = None, env: Mapping[str, str] | None = None) -> timedelta:
    """Khoảng nhắc lại đang hiệu lực: cài đặt lưu trên trang web (proactive-settings.json) thắng REMIND_ALERT_EVERY_MINUTES trong .env."""
    env = os.environ if env is None else env
    if notify_dir is not None:
        from .proactive import config as pconfig

        saved = pconfig.load(pconfig.path_of(notify_dir))
        if saved is not None and "remind_alert_minutes" in saved:
            return timedelta(minutes=parse_alert_minutes(saved.get("remind_alert_minutes")))
    return timedelta(minutes=parse_alert_minutes(env.get("REMIND_ALERT_EVERY_MINUTES")))


@dataclass(frozen=True)
class Item:
    key: str
    title: str
    due: str | None  # ISO 8601 có múi giờ
    notes: str


def _text(value: Any, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit] if not isinstance(value, (dict, list)) else ""


def parse_request(payload: Any) -> Item | str:
    """JSON comm-radar gửi → Item; chuỗi = lý do từ chối (trả 400)."""
    if not isinstance(payload, dict):
        return "Body phải là JSON object"
    key = str(payload.get("key") or "")
    if not KEY_RE.fullmatch(key):
        return "key phải là chữ thường/số/gạch ngang, ≤ 64 ký tự"
    title = _text(payload.get("title"), MAX_TITLE).lstrip(MARKER).strip()
    if not title:
        return "thiếu title"
    due = payload.get("due")
    if due not in (None, ""):
        try:
            parsed = datetime.fromisoformat(str(due))
        except ValueError:
            return "due phải là ISO 8601"
        if parsed.tzinfo is None:
            return "due phải có múi giờ"
        due = parsed.isoformat(timespec="seconds")
    else:
        due = None
    notes = str(payload.get("notes") or "")[:MAX_NOTES].strip()
    return Item(key, title, due, notes)


def phone_title(title: str) -> str:
    return f"{MARKER} {title}"


def phone_notes(item: Item) -> str:
    # mã ở cuối ghi chú: lần thử lại tìm đúng lời nhắc đã tạo (reminders.list trả cả notes)
    return f"{item.notes}\n\nMã: {item.key}".strip()


def is_marked(title: str) -> bool:
    return (title or "").lstrip().startswith(MARKER)


class Queue:
    def __init__(self, path: Path) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with closing(self._db()) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS remind(key TEXT PRIMARY KEY, title TEXT NOT NULL, due TEXT,"
                       " notes TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'pending',"
                       " attempts INTEGER NOT NULL DEFAULT 0, next_at TEXT NOT NULL, created_at TEXT NOT NULL,"
                       " done_at TEXT, error TEXT)")
            db.execute("CREATE INDEX IF NOT EXISTS ix_remind_pending ON remind(state, next_at)")
            db.execute("CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)")

    def _db(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        return db

    def add(self, item: Item, now: datetime) -> bool:
        """False = mã này đã có (comm-radar gửi lại): giữ bản cũ, không tạo lời nhắc thứ hai."""
        stamp = now.isoformat(timespec="seconds")
        with closing(self._db()) as db, db:
            cur = db.execute("INSERT OR IGNORE INTO remind(key, title, due, notes, next_at, created_at)"
                             " VALUES(?,?,?,?,?,?)", (item.key, item.title, item.due, item.notes, stamp, stamp))
            return cur.rowcount == 1

    def due(self, now: datetime, limit: int = 20) -> list[sqlite3.Row]:
        with closing(self._db()) as db:
            return db.execute("SELECT * FROM remind WHERE state='pending' AND next_at <= ? ORDER BY created_at"
                              " LIMIT ?", (now.isoformat(timespec="seconds"), limit)).fetchall()

    def get(self, key: str) -> sqlite3.Row | None:
        with closing(self._db()) as db:
            return db.execute("SELECT * FROM remind WHERE key=?", (key,)).fetchone()

    def finish(self, key: str, state: str, now: datetime, error: str | None = None) -> None:
        with closing(self._db()) as db, db:
            db.execute("UPDATE remind SET state=?, done_at=?, error=? WHERE key=?",
                       (state, now.isoformat(timespec="seconds"), error, key))

    def defer(self, key: str, attempts: int, now: datetime, error: str) -> None:
        wait = min(60 * 2 ** max(attempts - 1, 0), MAX_BACKOFF_S)
        with closing(self._db()) as db, db:
            db.execute("UPDATE remind SET attempts=?, next_at=?, error=? WHERE key=?",
                       (attempts, (now + timedelta(seconds=wait)).isoformat(timespec="seconds"), error[:300], key))

    def wait(self, key: str, now: datetime, seconds: int, error: str) -> None:
        """Chờ iPhone kết nối lại: hẹn xem lại, KHÔNG tính là một lần thử (không lùi thời gian chờ)."""
        with closing(self._db()) as db, db:
            db.execute("UPDATE remind SET next_at=?, error=? WHERE key=?",
                       ((now + timedelta(seconds=seconds)).isoformat(timespec="seconds"), error[:300], key))

    def pending(self) -> list[sqlite3.Row]:
        with closing(self._db()) as db:
            return db.execute("SELECT key, title, due FROM remind WHERE state='pending' ORDER BY created_at").fetchall()

    def get_meta(self, key: str) -> str:
        with closing(self._db()) as db:
            row = db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return row["value"] if row else ""

    def set_meta(self, key: str, value: str) -> None:
        with closing(self._db()) as db, db:
            db.execute("INSERT OR REPLACE INTO meta VALUES(?,?)", (key, value))


async def pick_phone(rpc: Rpc) -> tuple[str, bool] | None:
    """(nodeId, đang kết nối) của iPhone có lệnh reminders.add; ưu tiên máy đang kết nối (tiện ích chia sẻ cũng là
    node iOS nhưng không có lệnh này)."""
    nodes = (await rpc("node.list", {}, 20)).get("nodes") or []
    phones = [n for n in nodes
              if str(n.get("platform") or "").lower().startswith(("ios", "ipados"))
              and "reminders.add" in (n.get("commands") or []) and n.get("nodeId")]
    phones.sort(key=lambda n: not n.get("connected"))
    return (str(phones[0]["nodeId"]), phones[0].get("connected") is not False) if phones else None


async def pick_node(rpc: Rpc) -> str | None:
    phone = await pick_phone(rpc)
    return phone[0] if phone else None


async def _invoke(rpc: Rpc, node_id: str, command: str, params: dict, idem: str) -> dict:
    return await rpc("node.invoke", {"nodeId": node_id, "command": command, "params": params,
                                     "timeoutMs": INVOKE_TIMEOUT_MS, "idempotencyKey": idem},
                     INVOKE_TIMEOUT_MS / 1000 + 30)


async def already_on_phone(rpc: Rpc, node_id: str, key: str) -> bool:
    res = await _invoke(rpc, node_id, "reminders.list", {"status": "incomplete", "limit": 500}, f"{key}:check")
    payload = res.get("payload")
    if not isinstance(payload, dict):
        try:
            payload = json.loads(res.get("payloadJSON") or "{}")
        except ValueError:
            payload = {}
    marker = f"Mã: {key}"
    return any(marker in str(r.get("notes") or "") for r in (payload.get("reminders") or []))


def _permanent(error: str) -> bool:
    return any(word.lower() in error.lower() for word in PERMANENT)


async def deliver(queue: Queue, rpc: Rpc, now: datetime, *,
                  alert: Callable[[str], Awaitable[Any]], report: Callable[[str], Awaitable[Any]],
                  alert_every: timedelta = ALERT_EVERY, repeat: bool = False) -> int:
    """Gửi các lời nhắc tới hạn. Trả số lời nhắc đã tạo. Không ném GatewayError."""
    rows = queue.due(now)
    if not rows:
        return 0
    try:
        phone = await pick_phone(rpc)
    except GatewayError as exc:
        phone, reason = None, f"Gateway: {exc}"
    else:
        reason = "chưa ghép iPhone có lệnh reminders.add"
    if phone is None:
        for row in rows:
            _retry_or_give_up(queue, row, now, reason)
        log.warning("chưa gửi được %d lời nhắc: %s", len(rows), reason)
        return 0
    node_id, connected = phone
    if not connected:
        # đã thử rồi mà iPhone vẫn mất kết nối: không gọi lệnh nữa (mỗi lần gọi = OpenClaw rung máy "quick reopen")
        waiting = [r for r in rows if r["attempts"]]
        for row in waiting:
            if now - datetime.fromisoformat(row["created_at"]) > RETRY_FOR:
                _retry_or_give_up(queue, row, now, "iPhone mất kết nối")
            else:
                queue.wait(row["key"], now, OFFLINE_POLL_S, "iPhone mất kết nối — chờ mở App OpenClaw")
        rows = [r for r in rows if not r["attempts"]][:1]  # việc mới: thử MỘT lần (đánh thức im lặng)
        if not rows:
            await _maybe_alert(queue, now, alert, alert_every=alert_every, repeat=repeat)
            return 0

    made, unreachable = 0, False
    for row in rows:
        key, attempts = row["key"], row["attempts"] + 1
        try:
            if row["attempts"] and await already_on_phone(rpc, node_id, key):
                queue.finish(key, "sent", now)
                made += 1
                continue
            params = {"title": phone_title(row["title"]), "notes": phone_notes(Item(key, row["title"], row["due"],
                                                                                         row["notes"]))}
            if row["due"]:
                params["dueISO"] = row["due"]
            await _invoke(rpc, node_id, "reminders.add", params, f"{key}:{attempts}")
        except GatewayError as exc:
            error = str(exc)
            if _permanent(error):
                queue.finish(key, "failed", now, error[:300])
                log.error("iPhone từ chối lời nhắc %s: %s", key, error)
                await report(f"Không thêm được lời nhắc iPhone cho việc comm-radar {key}: {error[:200]}. "
                             "Kiểm quyền Lời nhắc của App OpenClaw trong Cài đặt iPhone.")
                continue
            # iPhone không nhận lệnh: mọi lời nhắc còn lại cũng vậy — hoãn hết, báo chủ mở App
            unreachable = True
            for rest in rows[rows.index(row):]:
                _retry_or_give_up(queue, rest, now, error, attempts=rest["attempts"] + 1)
            if not connected:
                # việc mới khác chưa thử: coi như đã thử (không gọi iPhone thêm), chờ kết nối lại
                for rest in queue.due(now):
                    queue.defer(rest["key"], rest["attempts"] + 1, now, error)
            break
        queue.finish(key, "sent", now)
        made += 1
        log.info("đã tạo lời nhắc iPhone %s", key)
    if unreachable or not connected:
        await _maybe_alert(queue, now, alert, alert_every=alert_every, repeat=repeat)
    return made


def _retry_or_give_up(queue: Queue, row: sqlite3.Row, now: datetime, error: str, *, attempts: int | None = None) -> None:
    if now - datetime.fromisoformat(row["created_at"]) > RETRY_FOR:
        queue.finish(row["key"], "failed", now, f"quá {RETRY_FOR.days} ngày: {error}"[:300])
        log.error("bỏ lời nhắc %s sau %d ngày không gửi được: %s", row["key"], RETRY_FOR.days, error)
        return
    queue.defer(row["key"], row["attempts"] + 1 if attempts is None else attempts, now, error)


async def _maybe_alert(queue: Queue, now: datetime, alert: Callable[[str], Awaitable[Any]], *,
                       alert_every: timedelta = ALERT_EVERY, repeat: bool = False) -> None:
    """Thông báo iPhone: tiêu đề cố định + các từ đầu = tên việc đang chờ (rồi câu nhắc mở App).
    Báo một lần khi có việc chờ CHƯA từng báo. Nhắc lại chỉ khi bật `repeat` VÀ có việc đã tới hạn (chưa tới hạn thì
    không lặp: việc sẽ thành Lời nhắc iPhone khi mở App), tối đa alert_every một lần."""
    pending = queue.pending()
    if not pending:
        return
    try:
        told = set(json.loads(queue.get_meta("alerted_keys") or "[]"))
    except ValueError:
        told = set()
    keys = [r["key"] for r in pending]
    if set(keys) <= told:
        if not repeat:
            return
        overdue = [r for r in pending if _due_passed(r["due"], now)]
        last = queue.get_meta("alerted_at")
        if not overdue or (last and now - datetime.fromisoformat(last) < alert_every):
            return
        pending = overdue
    queue.set_meta("alerted_at", now.isoformat(timespec="seconds"))
    queue.set_meta("alerted_keys", json.dumps(sorted(told | set(keys))[-500:]))
    titles = [r["title"] for r in pending]
    names = "; ".join(dict.fromkeys(t for t in titles if t))
    await alert((f"{len(titles)} việc: {names}. " if names else "") + ALERT_BODY)


def _due_passed(due: str | None, now: datetime) -> bool:
    if not due:
        return False
    try:
        return datetime.fromisoformat(due) <= now
    except (TypeError, ValueError):
        return False
