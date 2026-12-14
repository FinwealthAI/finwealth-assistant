"""Bảng bí danh CHUNG cho cả hệ thống (comm-radar giữ, các thành phần khác kéo về qua API).

Quy tắc: tên có trong bảng → che bằng bí danh của nó ở mọi thành phần; tên không có → mỗi thành phần xử lý như cũ
(comm-radar vẫn dò bằng LLM trên máy và gán bí danh tự sinh NG-/TC-, central-brain gửi nguyên tên lên model đám mây).

Lưu trong DB của comm-radar (đã mã hoá khi có DB_KEY), không còn ở config/aliases.yaml: thư mục config gắn chỉ đọc
trong Docker và trang quản lý cần ghi được. Lần đầu chạy, bảng được chép từ config/aliases.yaml (nếu có) rồi file đó
chỉ còn là bản cũ. Mỗi lần đổi, `alias_table_version` tăng: Pseudonymizer và API dựa vào đó để biết có bản mới.

Không ghi log tên người: log chỉ ghi id, số mục, số đếm.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

from . import repo
from .db import Database
from .pseudonym import AliasEntry, AliasTableError, _strip_honorific
from .util import iso, norm, utcnow


def new_person_key() -> str:
    """Mã người ổn định, không suy ra được tên (ngẫu nhiên)."""
    import secrets

    return "ng-" + secrets.token_hex(6)

log = logging.getLogger(__name__)

KV_READY = "alias_table_ready"        # đã có bảng (nhập từ file hoặc chủ đã lưu ít nhất một lần)
KV_VERSION = "alias_table_version"    # số tăng mỗi lần đổi
KV_UPDATED = "alias_table_updated_at"
KV_IMPORTED = "alias_table_imported"  # {"from": "config/aliases.yaml", "at": ..., "entries": n}
KV_REDIRECTS = "alias_key_redirects"  # {mã mục đã gộp: mã mục nhận} cho dự án con chuyển liên kết
KV_IGNORED = "alias_unaliased_ignored"  # tên chủ đã bấm "bỏ qua" trong danh sách tên chưa có bí danh (dạng norm)

MAX_ALIAS = 40
MAX_NAME = 100
MAX_NAMES = 30
MAX_NOTE = 300
_SPLIT = re.compile(r"[\n;]+")


@dataclass
class ImportReport:
    added: int = 0                    # mục mới
    merged: int = 0                   # mục đã có, thêm tên / SĐT / email mới
    unchanged: int = 0
    conflicts: list[str] = field(default_factory=list)  # "tên → đang thuộc bí danh khác" (chỉ hiện cho chủ, không log)
    skipped: list[str] = field(default_factory=list)    # dòng không đọc được hoặc khoá là id (chỉ có ý nghĩa ở dự án gốc)

    def summary(self) -> str:
        parts = [f"thêm {self.added} mục", f"bổ sung {self.merged} mục"]
        if self.unchanged:
            parts.append(f"{self.unchanged} mục đã có sẵn")
        if self.conflicts:
            parts.append(f"{len(self.conflicts)} tên trùng bí danh khác (không ghi đè)")
        if self.skipped:
            parts.append(f"bỏ qua {len(self.skipped)} dòng")
        return ", ".join(parts)


def split_list(value: Any) -> list[str]:
    """Ô nhập nhiều giá trị: xuống dòng hoặc dấu ; (không dùng dấu phẩy vì tên có thể có)."""
    if isinstance(value, list):
        items = value
    else:
        items = _SPLIT.split(str(value or ""))
    out: list[str] = []
    seen: set[str] = set()
    for raw in items:
        item = " ".join(str(raw).split())
        if item and item.lower() not in seen:
            seen.add(item.lower())
            out.append(item)
    return out


def _clean(data: dict[str, Any]) -> dict[str, Any]:
    alias = " ".join(str(data.get("alias") or "").split())
    if not alias:
        raise AliasTableError("Thiếu bí danh")
    if len(alias) > MAX_ALIAS:
        raise AliasTableError(f"Bí danh dài quá {MAX_ALIAS} ký tự")
    names = split_list(data.get("names"))
    phones = split_list(data.get("phones"))
    emails = [e.lower() for e in split_list(data.get("emails"))]
    if len(names) > MAX_NAMES:
        raise AliasTableError(f"Tối đa {MAX_NAMES} cách gọi cho một bí danh")
    if any(len(n) > MAX_NAME for n in names):
        raise AliasTableError(f"Mỗi cách gọi tối đa {MAX_NAME} ký tự")
    if not (names or phones or emails):
        raise AliasTableError("Cần ít nhất một tên / cách gọi, số điện thoại hoặc email")
    for e in emails:
        if "@" not in e:
            raise AliasTableError("Email không hợp lệ")
    for n in names:
        if norm(n) == norm(alias):
            raise AliasTableError("Tên và bí danh không được trùng nhau")
    display = " ".join(str(data.get("display") or "").split())[:MAX_NAME]
    note = " ".join(str(data.get("note") or "").split())[:MAX_NOTE]
    return {"alias": alias, "names": names, "phones": phones, "emails": emails, "display": display, "note": note}


class AliasStore:
    def __init__(self, db: Database) -> None:
        self.db = db

    # ------------------------------------------------------------------ đọc
    def ready(self) -> bool:
        return bool(repo.kv_get(self.db, KV_READY, False))

    def version(self) -> int:
        return int(repo.kv_get(self.db, KV_VERSION, 0) or 0)

    def updated_at(self) -> str:
        return str(repo.kv_get(self.db, KV_UPDATED, "") or "")

    def rows(self) -> list[dict[str, Any]]:
        out = []
        for r in self.db.all("SELECT * FROM alias_entries ORDER BY alias_key"):
            out.append({"id": r["id"], "key": r["person_key"] or "", "alias": r["alias"],
                        "names": json.loads(r["names"] or "[]"),
                        "phones": json.loads(r["phones"] or "[]"), "emails": json.loads(r["emails"] or "[]"),
                        "display": r["display"] or "", "note": r["note"] or "", "updated_at": r["updated_at"]})
        return out

    def get(self, entry_id: int) -> dict[str, Any] | None:
        return next((r for r in self.rows() if r["id"] == entry_id), None)

    def entries(self) -> list[AliasEntry]:
        return [AliasEntry(alias=r["alias"], names=r["names"], phones=r["phones"], emails=r["emails"])
                for r in self.rows()]

    def api_entries(self) -> list[dict[str, Any]]:
        """Dạng gửi qua GET /internal/aliases (cùng khoá với bảng YAML cũ, thêm note không gửi)."""
        out = []
        for r in self.rows():
            item: dict[str, Any] = {"key": r["key"], "alias": r["alias"], "names": r["names"],
                                    "phones": r["phones"], "emails": r["emails"]}
            if r["display"]:
                item["display"] = r["display"]
            out.append(item)
        return out

    def redirects(self) -> dict[str, str]:
        """Mã của mục đã bị gộp vào mục khác → mã mục còn lại (dự án con chuyển liên kết theo)."""
        raw = repo.kv_get(self.db, KV_REDIRECTS, {}) or {}
        live = {r["key"] for r in self.rows()}
        out: dict[str, str] = {}
        for old, new in raw.items():
            seen = {old}
            while new in raw and new not in live and new not in seen:  # gộp nhiều lần: đi tới mục còn sống
                seen.add(new)
                new = raw[new]
            if new in live and old not in live:
                out[old] = new
        return out

    # ------------------------------------------------------------------ ghi
    def _fill_keys(self) -> None:
        for r in self.db.all("SELECT id FROM alias_entries WHERE person_key IS NULL"):
            self.db.execute("UPDATE alias_entries SET person_key = ? WHERE id = ?", (new_person_key(), r["id"]))

    def _owner_of_names(self, skip_id: int | None = None) -> dict[str, tuple[int, str]]:
        owners: dict[str, tuple[int, str]] = {}
        for r in self.rows():
            if r["id"] == skip_id:
                continue
            for n in r["names"]:
                owners.setdefault(norm(n), (r["id"], r["alias"]))
                owners.setdefault(norm(_strip_honorific(n)), (r["id"], r["alias"]))
        return owners

    def _bump(self) -> None:
        self._fill_keys()
        repo.kv_set(self.db, KV_VERSION, self.version() + 1)
        repo.kv_set(self.db, KV_UPDATED, iso(utcnow()))
        repo.kv_set(self.db, KV_READY, True)

    def save(self, data: dict[str, Any], entry_id: int | None = None) -> int:
        """Thêm (entry_id None) hoặc sửa một mục. Lỗi dữ liệu → AliasTableError (thông báo cho chủ, không chứa tên)."""
        clean = _clean(data)
        with self.db.tx():
            if entry_id is not None and self.db.one("SELECT id FROM alias_entries WHERE id = ?", (entry_id,)) is None:
                raise AliasTableError("Không còn mục này (có thể đã bị xoá)")
            dup = self.db.one("SELECT id FROM alias_entries WHERE alias_key = ?", (clean["alias"].lower(),))
            if dup is not None and dup["id"] != entry_id:
                raise AliasTableError(f"Bí danh '{clean['alias']}' đã có, hãy sửa mục đó")
            owners = self._owner_of_names(skip_id=entry_id)
            for n in clean["names"]:
                hit = owners.get(norm(n)) or owners.get(norm(_strip_honorific(n)))
                if hit is not None:
                    raise AliasTableError(f"'{n}' đang là cách gọi của bí danh {hit[1]}")
            now = iso(utcnow())
            values = (clean["alias"], clean["alias"].lower(), json.dumps(clean["names"], ensure_ascii=False),
                      json.dumps(clean["phones"]), json.dumps(clean["emails"]), clean["display"], clean["note"], now)
            if entry_id is None:
                entry_id = self.db.execute(
                    """INSERT INTO alias_entries (alias, alias_key, names, phones, emails, display, note, updated_at,
                       created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""", (*values, now))
            else:
                self.db.execute(
                    """UPDATE alias_entries SET alias = ?, alias_key = ?, names = ?, phones = ?, emails = ?,
                       display = ?, note = ?, updated_at = ? WHERE id = ?""", (*values, entry_id))
            self._bump()
        log.info("bảng bí danh: lưu mục #%s (phiên bản %s)", entry_id, self.version())
        return int(entry_id)

    def owner_map(self) -> dict[str, tuple[int, str]]:
        """Tên (dạng norm, có và không có từ xưng hô) → (id mục, bí danh) đang giữ tên đó."""
        return self._owner_of_names()

    def attach_names(self, names: list[str], *, entry_id: int | None = None, alias: str = "") -> dict[str, Any]:
        """Đưa mọi tên trong `names` về CÙNG một mục: mục `entry_id`, hoặc mục có bí danh `alias` (chưa có thì tạo).
        Tên đang là cách gọi của mục khác thì gỡ khỏi mục đó; mục nào hết tên, SĐT và email thì xoá. Dùng khi gộp người
        ở trang Người liên hệ để mọi tài khoản của một người dùng chung một bí danh. Lỗi → AliasTableError, không đổi gì."""
        with self.db.tx():
            if entry_id is not None:
                row = self.db.one("SELECT * FROM alias_entries WHERE id = ?", (entry_id,))
                if row is None:
                    raise AliasTableError("Không còn mục bí danh này (có thể đã bị xoá)")
            else:
                alias = " ".join(str(alias or "").split())
                if not alias:
                    raise AliasTableError("Thiếu bí danh")
                row = self.db.one("SELECT * FROM alias_entries WHERE alias_key = ?", (alias.lower(),))
            target_alias = row["alias"] if row is not None else alias
            target_key = norm(target_alias)
            clean_names = [n for n in split_list(names)
                           if len(n) <= MAX_NAME and norm(n) and target_key not in (norm(n), norm(_strip_honorific(n)))]
            keys = {norm(n) for n in clean_names} | {norm(_strip_honorific(n)) for n in clean_names}
            now = iso(utcnow())
            moved: list[str] = []
            removed: list[str] = []
            gone_keys: list[str] = []
            for r in self.rows():
                if row is not None and r["id"] == row["id"]:
                    continue
                keep = [n for n in r["names"] if norm(n) not in keys and norm(_strip_honorific(n)) not in keys]
                if keep == r["names"]:
                    continue
                if keep or r["phones"] or r["emails"]:
                    self.db.execute("UPDATE alias_entries SET names = ?, updated_at = ? WHERE id = ?",
                                    (json.dumps(keep, ensure_ascii=False), now, r["id"]))
                    moved.append(r["alias"])
                else:
                    self.db.execute("DELETE FROM alias_entries WHERE id = ?", (r["id"],))
                    removed.append(r["alias"])
                    if r["key"]:
                        gone_keys.append(r["key"])
            added = 0
            if row is not None:
                current = json.loads(row["names"] or "[]")
                have = {norm(n) for n in current}
                extra = [n for n in clean_names if norm(n) not in have]
                if extra:
                    merged = current + extra
                    if len(merged) > MAX_NAMES:
                        raise AliasTableError(f"Tối đa {MAX_NAMES} cách gọi cho một bí danh")
                    self.db.execute("UPDATE alias_entries SET names = ?, updated_at = ? WHERE id = ?",
                                    (json.dumps(merged, ensure_ascii=False), now, row["id"]))
                    added = len(extra)
                new_id = int(row["id"])
            else:
                clean = _clean({"alias": target_alias, "names": clean_names})
                new_id = int(self.db.execute(
                    """INSERT INTO alias_entries (alias, alias_key, names, phones, emails, display, note, updated_at,
                       created_at) VALUES (?, ?, ?, '[]', '[]', '', '', ?, ?)""",
                    (clean["alias"], clean["alias"].lower(), json.dumps(clean["names"], ensure_ascii=False), now, now)))
                added = len(clean["names"])
            if added or moved or removed:
                self._bump()
            if gone_keys:  # mục bị gộp hết tên vào mục này: dự án con đã liên kết mã cũ chuyển sang mã mới
                target_key = self.db.scalar("SELECT person_key FROM alias_entries WHERE id = ?", (new_id,))
                redirects = dict(repo.kv_get(self.db, KV_REDIRECTS, {}) or {})
                redirects.update({k: target_key for k in gone_keys if target_key and k != target_key})
                repo.kv_set(self.db, KV_REDIRECTS, dict(list(redirects.items())[-2000:]))
        log.info("bảng bí danh: gắn %s tên vào mục #%s, gỡ khỏi %s mục, xoá %s mục", added, new_id, len(moved),
                 len(removed))
        return {"entry_id": new_id, "alias": target_alias, "added": added, "moved_from": moved, "removed": removed}

    def detach_name(self, entry_id: int, name: str) -> bool:
        """Gỡ một cách gọi khỏi mục (vd tên tự thêm sai). Mục hết tên, SĐT và email thì xoá."""
        key = norm(name)
        with self.db.tx():
            row = self.db.one("SELECT * FROM alias_entries WHERE id = ?", (entry_id,))
            if row is None:
                return False
            names = json.loads(row["names"] or "[]")
            keep = [n for n in names if norm(n) != key]
            if keep == names:
                return False
            if keep or json.loads(row["phones"] or "[]") or json.loads(row["emails"] or "[]"):
                self.db.execute("UPDATE alias_entries SET names = ?, updated_at = ? WHERE id = ?",
                                (json.dumps(keep, ensure_ascii=False), iso(utcnow()), entry_id))
            else:
                self.db.execute("DELETE FROM alias_entries WHERE id = ?", (entry_id,))
            self._bump()
        return True

    def delete(self, entry_id: int) -> bool:
        with self.db.tx():
            gone = self.db.execute("DELETE FROM alias_entries WHERE id = ?", (entry_id,))
            if gone:
                self._bump()
        if gone:
            log.info("bảng bí danh: xoá mục #%s (phiên bản %s)", entry_id, self.version())
        return bool(gone)

    def mark_ready(self) -> None:
        """Chủ xác nhận bảng (kể cả rỗng) là bảng thật, kể cả khi file aliases.yaml cũ lỗi: API thôi trả 404."""
        with self.db.tx():
            self._bump()

    # ------------------------------------------------------------------ nhập
    def import_entries(self, items: list[dict[str, Any]]) -> ImportReport:
        """Gộp KHÔNG MẤT MỤC NÀO: bí danh đã có → thêm cách gọi / SĐT / email còn thiếu; tên đang thuộc bí danh khác →
        bỏ tên đó, ghi vào conflicts (không ghi đè). Không bao giờ xoá."""
        rep = ImportReport()
        with self.db.tx():
            for raw in items:
                try:
                    clean = _clean({**raw, "names": split_list(raw.get("names")),
                                    "phones": split_list(raw.get("phones")), "emails": split_list(raw.get("emails"))})
                except AliasTableError:
                    rep.skipped.append(str(raw.get("alias") or "?"))
                    continue
                existing = self.db.one("SELECT * FROM alias_entries WHERE alias_key = ?", (clean["alias"].lower(),))
                owners = self._owner_of_names(skip_id=existing["id"] if existing else None)
                keep = []
                for n in clean["names"]:
                    hit = owners.get(norm(n)) or owners.get(norm(_strip_honorific(n)))
                    if hit is not None:
                        rep.conflicts.append(f"{n} → đang thuộc {hit[1]}, không gán cho {clean['alias']}")
                    else:
                        keep.append(n)
                now = iso(utcnow())
                if existing is None:
                    if not (keep or clean["phones"] or clean["emails"]):
                        continue
                    self.db.execute(
                        """INSERT INTO alias_entries (alias, alias_key, names, phones, emails, display, note,
                           updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (clean["alias"], clean["alias"].lower(), json.dumps(keep, ensure_ascii=False),
                         json.dumps(clean["phones"]), json.dumps(clean["emails"]), clean["display"], clean["note"],
                         now, now))
                    rep.added += 1
                    continue
                names = json.loads(existing["names"] or "[]")
                phones = json.loads(existing["phones"] or "[]")
                emails = json.loads(existing["emails"] or "[]")
                new_names = split_list(names + keep)
                new_phones = split_list(phones + clean["phones"])
                new_emails = split_list(emails + clean["emails"])
                display = existing["display"] or clean["display"]
                note = existing["note"] or clean["note"]
                if (new_names, new_phones, new_emails, display, note) == (names, phones, emails, existing["display"],
                                                                           existing["note"]):
                    rep.unchanged += 1
                    continue
                self.db.execute(
                    """UPDATE alias_entries SET names = ?, phones = ?, emails = ?, display = ?, note = ?,
                       updated_at = ? WHERE id = ?""",
                    (json.dumps(new_names, ensure_ascii=False), json.dumps(new_phones), json.dumps(new_emails),
                     display, note, now, existing["id"]))
                rep.merged += 1
            self._bump()
        log.info("bảng bí danh: nhập %s mục mới, bổ sung %s, trùng %s", rep.added, rep.merged, len(rep.conflicts))
        return rep

    def import_yaml_text(self, text: str) -> ImportReport:
        try:
            data = yaml.safe_load(text) or {}
        except yaml.YAMLError as e:
            raise AliasTableError("YAML không đọc được") from e
        items = data.get("entries") if isinstance(data, dict) else None
        if not isinstance(items, list):
            raise AliasTableError("Cần khoá 'entries' là danh sách")
        return self.import_entries([i for i in items if isinstance(i, dict)])

    def import_pairs_text(self, text: str) -> ImportReport:
        """Dạng `Tên=Bí danh, Tên khác=Bí danh` (giá trị MCP_MEMBER_ALIASES cũ của ví và health), mỗi cặp một
        mục. Khoá là id hồ sơ (chỉ có nghĩa trong dự án đó) thì bỏ qua: giữ lại trong .env của dự án đó."""
        items: list[dict[str, Any]] = []
        rep_skip: list[str] = []
        for part in re.split(r"[,\n]+", text or ""):
            if not part.strip():
                continue
            key, sep, alias = part.partition("=")
            key, alias = " ".join(key.split()), " ".join(alias.split())
            if not sep or not key or not alias:
                rep_skip.append(part.strip()[:40])
                continue
            if re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f-]{27})?|p\d+", key, re.IGNORECASE):
                rep_skip.append(f"{key[:8]}… (id hồ sơ)")
                continue
            items.append({"alias": alias, "names": [key]})
        rep = self.import_entries(items)
        rep.skipped.extend(rep_skip)
        return rep

    def import_pending(self, path: Path) -> bool:
        """Có config/aliases.yaml cũ nhưng chưa chép được (lỗi cú pháp) và chủ chưa sửa bảng ở /aliases: bí danh chủ đã
        soạn đang nằm ngoài bảng → bên nhận giữ bản cũ / chặn thay vì gửi tên nguyên văn."""
        return not self.ready() and repo.kv_get(self.db, KV_IMPORTED) is None and path.exists()

    def import_file_once(self, path: Path) -> ImportReport | None:
        """Lần đầu chạy bản có bảng trong DB: chép config/aliases.yaml (nếu có). Chạy lại không làm gì.
        File lỗi cú pháp → ném AliasTableError, bảng vẫn 'chưa có' (bên nhận tiếp tục chặn / giữ bản cũ)."""
        if repo.kv_get(self.db, KV_IMPORTED) is not None or self.ready():
            return None
        if not path.exists():
            return None
        rep = self.import_yaml_text(path.read_text(encoding="utf-8"))
        repo.kv_set(self.db, KV_IMPORTED, {"from": path.name, "at": iso(utcnow()),
                                           "entries": rep.added + rep.merged + rep.unchanged})
        return rep

    # ------------------------------------------------------------------ tên chưa có bí danh
    def ignored(self) -> set[str]:
        return set(repo.kv_get(self.db, KV_IGNORED, []) or [])

    def ignore(self, name: str, on: bool = True) -> None:
        key = norm(_strip_honorific(name))
        if not key:
            return
        cur = self.ignored()
        cur = cur | {key} if on else cur - {key}
        repo.kv_set(self.db, KV_IGNORED, sorted(cur))

    def unaliased(self, *, days: int = 30, limit: int = 100) -> list[dict[str, Any]]:
        """Tên người LLM trên máy tìm thấy trong tin gần đây (pii_aliases) mà bảng chưa có. Ở comm-radar các tên
        này được che bằng bí danh tự sinh (NG-…); ở central-brain và nơi khác chúng đi NGUYÊN VĂN."""
        from datetime import timedelta

        cutoff = iso(utcnow() - timedelta(days=days))
        known = set(self._owner_of_names())
        skip = self.ignored()
        out = []
        for r in self.db.all("SELECT alias, kind, name, last_seen FROM pii_aliases WHERE kind = 'person' "
                             "AND last_seen >= ? ORDER BY last_seen DESC LIMIT ?", (cutoff, limit * 3)):
            key = norm(_strip_honorific(r["name"]))
            if not key or key in known or key in skip:
                continue
            known.add(key)
            out.append({"name": r["name"], "auto_alias": r["alias"], "last_seen": r["last_seen"]})
            if len(out) >= limit:
                break
        return out
