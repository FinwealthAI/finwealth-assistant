"""Gộp người: một người có nhiều tài khoản (Zalo, WhatsApp, Telegram, Gmail…) → MỘT mục, dùng chung MỘT bí danh.

Dữ liệu: bảng `people` (một dòng một người) và `contacts.person_id` (tài khoản thuộc người nào), có từ lược đồ đầu.
Không thêm bảng: gộp là gán cùng `person_id`, tách là bỏ `person_id` (tài khoản vẫn còn nguyên, tách lại được).

Bí danh của một người KHÔNG lưu riêng mà suy từ bảng bí danh chung (alias_store.py): mục nào đang giữ một trong các
tên của người đó (tên người + tên hiển thị của từng tài khoản). Khi gộp, mọi tên đó được đưa về cùng mục ấy, nên ở mọi
kênh người này bị che bằng cùng một bí danh, ở comm-radar lẫn các dự án kéo bảng về qua API.

Gợi ý người trùng chỉ là gợi ý: chủ bấm "Gộp" mới gộp. Không ghi log tên người.
"""

from __future__ import annotations

import logging
import re
from typing import Any

from . import repo
from .alias_store import MAX_NAME, AliasStore
from .db import Database
from .pseudonym import AliasTableError, _strip_honorific
from .util import norm

log = logging.getLogger(__name__)

KV_DISMISSED = "people_suggest_dismissed"  # gợi ý chủ đã bấm "Không phải cùng người" (khoá = id tài khoản, đã sắp)
MAX_SUGGESTIONS = 30
_LETTER = re.compile(r"[^\W\d_]")


class PeopleError(ValueError):
    pass


def _name_key(name: str | None) -> str:
    return norm(_strip_honorific(name or ""))


def _is_name(name: str | None) -> bool:
    """Tên hiển thị dùng được làm cách gọi: có chữ cái, không quá dài (bỏ tên chỉ là số điện thoại / mã)."""
    name = " ".join((name or "").split())
    return bool(name) and len(name) <= MAX_NAME and bool(_LETTER.search(name))


def names_of(person_name: str | None, contacts: list[dict[str, Any]]) -> list[str]:
    """Mọi cách gọi của một người: tên đặt cho người đó, rồi tên hiển thị của từng tài khoản (bỏ trùng theo norm)."""
    out: list[str] = []
    seen: set[str] = set()
    for raw in [person_name, *(c.get("display_name") for c in contacts)]:
        name = " ".join((raw or "").split())
        if not _is_name(name) or norm(name) in seen:
            continue
        seen.add(norm(name))
        out.append(name)
    return out


def _owners(names: list[str], owners: dict[str, tuple[int, str]]) -> list[dict[str, Any]]:
    found: dict[int, str] = {}
    for n in names:
        hit = owners.get(norm(n)) or owners.get(_name_key(n))
        if hit is not None:
            found.setdefault(hit[0], hit[1])
    return [{"id": i, "alias": a} for i, a in found.items()]


def groups(db: Database, store: AliasStore | None = None) -> list[dict[str, Any]]:
    """Danh sách người: mỗi người đã gộp là một mục gồm nhiều tài khoản; tài khoản chưa gộp đứng riêng.
    Mỗi mục: person_id (None nếu chưa gộp), name, contacts, names, aliases (các mục bí danh đang giữ tên của người này:
    0 = chưa có, 1 = dùng chung, >1 = đang lệch, cần chọn một), is_vip, last_seen_at."""
    store = store or AliasStore(db)
    owners = store.owner_map()
    by_person: dict[int, dict[str, Any]] = {}
    out: list[dict[str, Any]] = []
    for c in repo.list_contacts(db):
        pid = c.get("person_id")
        if pid is not None and pid in by_person:
            by_person[pid]["contacts"].append(c)
            continue
        item = {"person_id": pid, "name": c.get("person_name") or "", "contacts": [c]}
        out.append(item)
        if pid is not None:
            by_person[pid] = item
    for item in out:
        cs = item["contacts"]
        item["names"] = names_of(item["name"], cs)
        item["aliases"] = _owners(item["names"], owners)
        item["is_vip"] = any(c["is_vip"] for c in cs)
        item["last_seen_at"] = max((c["last_seen_at"] or "" for c in cs), default="") or None
        item["title"] = item["name"] or cs[0]["display_name"] or cs[0]["sender_id"]
        item["platforms"] = sorted({c["platform"] for c in cs})
    out.sort(key=lambda g: g["last_seen_at"] or "", reverse=True)
    out.sort(key=lambda g: not g["is_vip"])
    return out


def _dismissed(db: Database) -> set[str]:
    return set(repo.kv_get(db, KV_DISMISSED, []) or [])


def _key(contact_ids: list[int]) -> str:
    return ",".join(str(i) for i in sorted(set(contact_ids)))


def suggestions(db: Database, store: AliasStore | None = None) -> list[dict[str, Any]]:
    """Nhóm người có thể là một: cùng tên (bỏ dấu, bỏ xưng hô), tên ngắn (≥ 2 từ) là đuôi của đúng một tên dài, hoặc
    tên thuộc cùng một bí danh trong bảng chung. Chỉ gợi ý; nhóm chủ đã bấm "Không phải" thì ẩn (có tài khoản mới vào
    thì hiện lại)."""
    items = groups(db, store)
    n = len(items)
    parent = list(range(n))
    reason: dict[int, str] = {}

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(i: int, j: int, why: str) -> None:
        ri, rj = find(i), find(j)
        if ri != rj:
            parent[rj] = ri
            reason[ri] = "alias" if "alias" in (why, reason.get(ri), reason.get(rj)) else "name"

    keys = [{_name_key(x) for x in g["names"]} - {""} for g in items]
    by_alias: dict[int, int] = {}
    for i, g in enumerate(items):
        for a in g["aliases"]:
            if a["id"] in by_alias:
                union(by_alias[a["id"]], i, "alias")
            else:
                by_alias[a["id"]] = i
    by_key: dict[str, list[int]] = {}
    for i, ks in enumerate(keys):
        for k in ks:
            by_key.setdefault(k, []).append(i)
    for units in by_key.values():  # cùng tên (bỏ dấu, bỏ xưng hô)
        for j in units[1:]:
            union(units[0], j, "name")
    # tên ngắn (≥ 2 từ) là đuôi của tên dài ("Văn Tý" ~ "Phan Văn Tý"): chỉ nối khi đuôi đó khớp ĐÚNG MỘT tên dài, để
    # "Văn Tý" không kéo cả "Phan Văn Tý" lẫn "Lê Văn Tý" vào một nhóm
    longer: dict[str, set[str]] = {}
    for ks in keys:
        for k in ks:
            words = k.split()
            for start in range(1, len(words) - 1):
                tail = " ".join(words[start:])
                if tail in by_key:
                    longer.setdefault(tail, set()).add(k)
    for tail, fulls in longer.items():
        if len(fulls) == 1:
            union(by_key[tail][0], by_key[next(iter(fulls))][0], "name")
    clusters: dict[int, list[int]] = {}
    for i in range(n):
        clusters.setdefault(find(i), []).append(i)
    skip = _dismissed(db)
    out: list[dict[str, Any]] = []
    for root, members in clusters.items():
        if len(members) < 2:
            continue
        units = [items[i] for i in members]
        contacts = [c for u in units for c in u["contacts"]]
        key = _key([c["id"] for c in contacts])
        if key in skip:
            continue
        named = [u["name"] for u in units if u["person_id"] and u["name"]]
        default = named[0] if named else max((u["title"] for u in units), key=len)
        aliases = {a["id"]: a for u in units for a in u["aliases"]}
        out.append({"key": key, "units": units, "contacts": contacts, "name": default,
                    "aliases": list(aliases.values()), "reason": reason.get(root, "name")})
        if len(out) >= MAX_SUGGESTIONS:
            break
    return out


def dismiss(db: Database, key: str) -> None:
    ids = [int(x) for x in key.split(",") if x.strip().isdigit()]
    if len(ids) < 2:
        return
    cur = _dismissed(db) | {_key(ids)}
    repo.kv_set(db, KV_DISMISSED, sorted(cur)[-500:])


def _person_id(db: Database, name: str) -> int:
    db.execute("INSERT INTO people (name) VALUES (?) ON CONFLICT (name) DO NOTHING", (name,))
    return int(db.scalar("SELECT id FROM people WHERE name = ?", (name,)))


def _prune(db: Database) -> None:
    db.execute("DELETE FROM people WHERE id NOT IN (SELECT person_id FROM contacts WHERE person_id IS NOT NULL)")


def person_contacts(db: Database, person_id: int) -> list[dict[str, Any]]:
    return db.all("SELECT * FROM contacts WHERE person_id = ? ORDER BY id", (person_id,))


def expand_ids(db: Database, contact_ids: list[int], person_ids: list[int]) -> list[int]:
    """Tài khoản được chọn + mọi tài khoản của người được chọn (và của người mà tài khoản được chọn đang thuộc)."""
    out: set[int] = set()
    for cid in contact_ids:
        out.update(repo.same_person_contact_ids(db, cid) if repo.get_contact_by_id(db, cid) else [])
    for pid in person_ids:
        out.update(c["id"] for c in person_contacts(db, pid))
    return sorted(out)


def sync_alias(db: Database, store: AliasStore, person_id: int) -> dict[str, Any]:
    """Sau khi gộp: tên của người đang thuộc ĐÚNG MỘT mục bí danh → đưa mọi tên còn lại của người vào mục đó.
    Không có mục nào → chưa có bí danh (không tự sinh). Nhiều mục → không đổi gì, trả 'conflict' để chủ chọn."""
    row = db.one("SELECT name FROM people WHERE id = ?", (person_id,))
    if row is None:
        return {"state": "none"}
    names = names_of(row["name"], person_contacts(db, person_id))
    owners = _owners(names, store.owner_map())
    if not owners:
        return {"state": "none", "names": names}
    if len(owners) > 1:
        return {"state": "conflict", "aliases": owners, "names": names}
    try:
        res = store.attach_names(names, entry_id=owners[0]["id"])
    except AliasTableError as e:
        return {"state": "error", "error": str(e), "alias": owners[0]["alias"]}
    return {"state": "shared", **res}


def merge(db: Database, store: AliasStore, contact_ids: list[int], name: str = "") -> dict[str, Any]:
    """Gộp các tài khoản (và người chúng đang thuộc) thành một người tên `name` (trống = tên sẵn có / tên hiển thị dài
    nhất). Rồi đưa mọi tên của người đó về cùng một bí danh nếu đã có đúng một bí danh."""
    contacts = [c for c in (repo.get_contact_by_id(db, i) for i in sorted(set(contact_ids))) if c is not None]
    if len(contacts) < 2 and not (contacts and " ".join(name.split())):
        raise PeopleError("Chọn ít nhất hai người để gộp")
    name = " ".join((name or "").split())[:100]
    with db.tx():
        old_pids = sorted({c["person_id"] for c in contacts if c["person_id"] is not None})
        if not name:
            for pid in old_pids:
                name = db.scalar("SELECT name FROM people WHERE id = ?", (pid,)) or ""
                if name:
                    break
        if not name:
            name = max((c["display_name"] or c["sender_id"] for c in contacts), key=len)
        ids = expand_ids(db, [c["id"] for c in contacts], old_pids)
        keep = next((pid for pid in old_pids
                     if db.scalar("SELECT name FROM people WHERE id = ?", (pid,)) == name), None)
        if keep is None:
            existing = db.scalar("SELECT id FROM people WHERE name = ?", (name,))
            keep = int(existing) if existing is not None else (old_pids[0] if old_pids else None)
            if keep is not None and existing is None:
                db.execute("UPDATE people SET name = ? WHERE id = ?", (name, keep))
        if keep is None:
            keep = _person_id(db, name)
        db.execute(f"UPDATE contacts SET person_id = ? WHERE id IN ({', '.join('?' for _ in ids)})", (keep, *ids))
        _prune(db)
    log.info("gộp người: %s tài khoản vào người #%s", len(ids), keep)
    return {"person_id": keep, "name": name, "count": len(ids), "alias": sync_alias(db, store, keep)}


def split(db: Database, contact_id: int) -> bool:
    """Tách một tài khoản khỏi người nó đang thuộc. Người còn một tài khoản thì vẫn giữ tên; hết tài khoản thì xoá.
    Tên đã đưa vào bảng bí danh giữ nguyên (sửa ở trang Bí danh nếu cần)."""
    with db.tx():
        gone = db.execute("UPDATE contacts SET person_id = NULL WHERE id = ? AND person_id IS NOT NULL", (contact_id,))
        _prune(db)
    return bool(gone)


def rename(db: Database, store: AliasStore, person_id: int, name: str) -> dict[str, Any]:
    name = " ".join((name or "").split())[:100]
    if not name:
        raise PeopleError("Thiếu tên")
    if db.one("SELECT id FROM people WHERE id = ?", (person_id,)) is None:
        raise PeopleError("Không còn người này")
    other = db.scalar("SELECT id FROM people WHERE name = ? AND id != ?", (name, person_id))
    if other is not None:  # trùng tên người khác: gộp luôn
        ids = [c["id"] for c in person_contacts(db, person_id)] + [c["id"] for c in person_contacts(db, int(other))]
        return merge(db, store, ids, name)
    with db.tx():
        db.execute("UPDATE people SET name = ? WHERE id = ?", (name, person_id))
    return {"person_id": person_id, "name": name, "alias": sync_alias(db, store, person_id)}


def set_alias(db: Database, store: AliasStore, person_id: int, *, entry_id: int | None = None,
              alias: str = "") -> dict[str, Any]:
    """Cho người này dùng bí danh: mục `entry_id` có sẵn hoặc bí danh `alias` (chưa có thì tạo). Mọi tên của người được
    chuyển về mục đó (gỡ khỏi các mục khác)."""
    row = db.one("SELECT name FROM people WHERE id = ?", (person_id,))
    if row is None:
        raise PeopleError("Không còn người này")
    names = names_of(row["name"], person_contacts(db, person_id))
    if not names:
        raise PeopleError("Người này chưa có tên nào để che")
    try:
        return store.attach_names(names, entry_id=entry_id, alias=alias)
    except AliasTableError as e:
        raise PeopleError(str(e)) from e


def set_alias_contact(db: Database, store: AliasStore, contact_id: int, *, entry_id: int | None = None,
                      alias: str = "") -> dict[str, Any]:
    """Đặt bí danh từ trang chi tiết: tài khoản đã thuộc một người → cả người đó; chưa gộp → các tên của riêng tài
    khoản này. Các cách gọi lấy từ tên hiển thị, chủ không phải gõ tay."""
    c = repo.get_contact_by_id(db, contact_id)
    if c is None:
        raise PeopleError("Không còn người này")
    if c["person_id"] is not None:
        return set_alias(db, store, int(c["person_id"]), entry_id=entry_id, alias=alias)
    names = names_of(None, [c])
    if not names:
        raise PeopleError("Tài khoản này chưa có tên nào để che (chỉ có số / mã)")
    try:
        return store.attach_names(names, entry_id=entry_id, alias=alias)
    except AliasTableError as e:
        raise PeopleError(str(e)) from e


def detail(db: Database, store: AliasStore, contact_id: int) -> dict[str, Any] | None:
    """Trang chi tiết một người (mở từ một tài khoản bất kỳ của người đó): người đó, mọi người khác để chọn gộp, và
    những người có thể trùng (đưa lên đầu danh sách gộp)."""
    items = groups(db, store)
    me = next((g for g in items if any(c["id"] == contact_id for c in g["contacts"])), None)
    if me is None:
        return None
    mine = {c["id"] for c in me["contacts"]}
    maybe: set[int] = set()
    for s in suggestions(db, store):
        ids = {c["id"] for c in s["contacts"]}
        if ids & mine:
            maybe |= ids - mine
    others = [g for g in items if g is not me]
    for g in others:
        g["maybe"] = any(c["id"] in maybe for c in g["contacts"])
    others.sort(key=lambda g: not g["maybe"])
    return {"me": me, "others": others, "maybe": sum(1 for g in others if g["maybe"])}
