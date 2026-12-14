"""Tự xếp "tên chưa có bí danh" vào bí danh đã có, để chủ không phải gõ lại.

Tên LLM trên máy tìm thấy trong tin (pii_aliases) thường là cách gọi khác của người đã có bí danh: "Phan Huy" trong tin,
còn bí danh KH-A giữ "Huy Phan" (tên Zalo) và "anh Huy Phan" (tên WhatsApp). Hai lớp:

1. Code (chắc chắn, chạy mỗi phút và khi mở trang /aliases): cùng các chữ (đảo thứ tự, bỏ dấu, bỏ xưng hô), hoặc tên
   ≥ 2 chữ mà mọi chữ đều có trong các cách gọi của ĐÚNG MỘT bí danh và trùng ≥ 2 chữ với một cách gọi ("Phan Huy" ⊂
   "Phan Văn Huy"; "Phan Văn Huy" khớp bí danh gộp từ "Huy Phan" + "Văn Huy"). Khớp hai bí danh trở lên thì không đoán.
2. LLM trên máy (khi GPU rảnh): tên còn lại có chung ít nhất một chữ với vài bí danh → hỏi LLM có phải cùng người
   không. Chỉ nhận khi LLM trả lời chắc chắn; mỗi tên hỏi một lần.

Mỗi lần tự thêm được ghi lại (kv) để trang /aliases hiện "Tự thêm gần đây" với nút "Không phải" (gỡ ra và không tự
thêm tên đó nữa). Log chỉ ghi số đếm, không ghi tên.
"""

from __future__ import annotations

import logging
from typing import Any

from . import repo
from .alias_store import AliasStore
from .llm import LLMUnavailable, LocalLLM
from .pseudonym import AliasTableError, _strip_honorific
from .util import iso, norm, utcnow

log = logging.getLogger(__name__)

KV_ADDED = "alias_auto_added"        # [{name, entry_id, alias, how, at}] mới nhất trước, giữ 100
KV_REJECTED = "alias_auto_rejected"  # khoá tên chủ đã bấm "Không phải": không tự thêm nữa
KV_LLM_TRIED = "alias_auto_llm_tried"  # khoá tên đã hỏi LLM (dù khớp hay không): không hỏi lại
KV_EXT_QUEUE = "alias_external_queue"      # tên dự án con gửi hỏi (POST /internal/aliases/match), chờ LLM
KV_EXT_RESULTS = "alias_external_results"  # {khoá tên: {"key": mã người hoặc "" (không chắc), "at"}}
MAX_CANDIDATES = 8
MAX_EXT_QUEUE = 500
MAX_EXT_RESULTS = 2000

LLM_SYSTEM = (
    "Bạn giúp xếp tên người trong tin nhắn tiếng Việt vào đúng người đã biết. Cho một TÊN và danh sách NGƯỜI (mỗi người "
    "có số thứ tự và các cách gọi). Trả lời số thứ tự của người mà TÊN chắc chắn là một cách gọi khác (đảo họ tên, tên "
    "ngắn, bỏ tên đệm, viết không dấu, biệt danh rõ ràng). Không chắc, hoặc TÊN có thể là nhiều người, thì trả -1. Chỉ "
    "trả JSON."
)
LLM_SCHEMA = {
    "type": "object",
    "properties": {"choice": {"type": "integer"}, "sure": {"type": "boolean"}},
    "required": ["choice", "sure"],
}


def _words(name: str) -> list[str]:
    return norm(_strip_honorific(name)).split()


def code_match(name: str, rows: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Bí danh mà `name` chắc chắn thuộc về (theo luật ở đầu tệp), hoặc None."""
    w = _words(name)
    if not w:
        return None
    ws = set(w)
    hits: dict[int, dict[str, Any]] = {}
    for r in rows:
        names = [x for x in (_words(n) for n in r["names"]) if x]
        if any(sorted(w) == sorted(w2) for w2 in names):
            hits[r["id"]] = r
            continue
        # tên ≥ 2 chữ, mọi chữ đều có trong các cách gọi của bí danh, và ≥ 2 chữ trùng một cách gọi:
        # "Văn Tý" ⊂ "Phan Văn Tý"; "Phan Văn Tý" khớp bí danh gộp từ "Tý Phan" + "Văn Tý"
        union = set().union(*map(set, names)) if names else set()
        if len(w) >= 2 and ws <= union and any(len(ws & set(w2)) >= 2 for w2 in names):
            hits[r["id"]] = r
    if len(hits) != 1:
        return None
    return next(iter(hits.values()))


def _key(name: str) -> str:
    return norm(_strip_honorific(name))


def _record(db: Any, name: str, row: dict[str, Any], how: str) -> None:
    cur = repo.kv_get(db, KV_ADDED, []) or []
    cur.insert(0, {"name": name, "entry_id": row["id"], "alias": row["alias"], "how": how, "at": iso(utcnow())})
    repo.kv_set(db, KV_ADDED, cur[:100])


def _attach(store: AliasStore, name: str, row: dict[str, Any], how: str) -> bool:
    try:
        store.attach_names([name], entry_id=row["id"])
    except AliasTableError:  # mục đầy (30 cách gọi) hoặc vừa bị xoá: bỏ qua, tên vẫn ở danh sách chưa có bí danh
        return False
    _record(store.db, name, row, how)
    return True


def auto_attach(store: AliasStore) -> int:
    """Lớp code: thêm mọi tên chưa có bí danh mà khớp chắc chắn một bí danh. Trả số tên đã thêm."""
    if not store.ready():
        return 0
    rejected = set(repo.kv_get(store.db, KV_REJECTED, []) or [])
    rows = store.rows()
    done = 0
    for u in store.unaliased(limit=200):
        if _key(u["name"]) in rejected:
            continue
        row = code_match(u["name"], rows)
        if row is not None and _attach(store, u["name"], row, "code"):
            done += 1
            rows = store.rows()
    if done:
        log.info("bí danh: tự thêm %d tên vào bí danh có sẵn (khớp chữ)", done)
    return done


def candidates(name: str, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Bí danh có ít nhất một chữ chung với tên (bỏ xưng hô), nhiều chữ chung trước."""
    w = set(_words(name))
    scored = []
    for r in rows:
        common = max((len(w & set(_words(n))) for n in r["names"]), default=0)
        if common:
            scored.append((common, r))
    scored.sort(key=lambda t: -t[0])
    return [r for _, r in scored[:MAX_CANDIDATES]]


async def llm_match_once(store: AliasStore, llm: LocalLLM, *, batch: int = 4) -> int:
    """Lớp LLM: hỏi tối đa `batch` tên chưa hỏi. Trả số tên đã hỏi (0 = hết việc). LLMUnavailable để engine lùi lại."""
    if not store.ready():
        return 0
    db = store.db
    rejected = set(repo.kv_get(db, KV_REJECTED, []) or [])
    tried = list(repo.kv_get(db, KV_LLM_TRIED, []) or [])
    tried_set = set(tried)
    rows = store.rows()
    asked = 0
    for u in store.unaliased(limit=200):
        if asked >= batch:
            break
        key = _key(u["name"])
        if not key or key in rejected or key in tried_set:
            continue
        cands = candidates(u["name"], rows)
        tried.append(key)
        tried_set.add(key)
        if not cands:
            continue
        listing = "\n".join(f"{i}. {' | '.join(r['names'])}" for i, r in enumerate(cands, start=1))
        result = await llm.chat_json(LLM_SYSTEM, f"TÊN: {u['name']}\nNGƯỜI:\n{listing}", LLM_SCHEMA)
        asked += 1
        choice = result.data.get("choice")
        if result.data.get("sure") is True and isinstance(choice, int) and 1 <= choice <= len(cands):
            if _attach(store, u["name"], cands[choice - 1], "llm"):
                rows = store.rows()
    repo.kv_set(db, KV_LLM_TRIED, tried[-2000:])
    if asked:
        log.info("bí danh: hỏi LLM %d tên chưa có bí danh", asked)
    return asked


def match_external(store: AliasStore, names: list[str]) -> list[dict[str, Any]]:
    """Gợi ý bí danh cho tên do dự án con gửi (người trong sổ vay nợ, hiếu hỉ của ví…). KHÔNG thêm tên vào bảng.

    Mỗi tên trả {name, key, alias, by}: by = "code" (khớp chắc bằng chữ), "llm" (LLM trên máy đã trả lời chắc),
    "pending" (đã xếp hàng chờ LLM khi GPU rảnh, hỏi lại sau), "" (không có bí danh nào giống). Chỉ là gợi ý: chủ bấm
    "Đúng" ở dự án con mới nối.
    """
    if not store.ready():
        return [{"name": n, "key": "", "alias": "", "by": ""} for n in names]
    db = store.db
    rows = store.rows()
    by_key = {r["key"]: r for r in rows if r["key"]}
    moved = store.redirects()
    results = dict(repo.kv_get(db, KV_EXT_RESULTS, {}) or {})
    queue = list(repo.kv_get(db, KV_EXT_QUEUE, []) or [])
    queued = {_key(n) for n in queue}
    out: list[dict[str, Any]] = []
    changed = False
    for name in names:
        k = _key(name)
        row = code_match(name, rows) if k else None
        if row is not None:
            out.append({"name": name, "key": row["key"], "alias": row["alias"], "by": "code"})
            continue
        got = results.get(k) if k else None
        if got is not None:
            pk = got.get("key") or ""
            pk = moved.get(pk, pk)
            if not pk:
                out.append({"name": name, "key": "", "alias": "", "by": ""})
                continue
            if pk in by_key:
                out.append({"name": name, "key": pk, "alias": by_key[pk]["alias"], "by": "llm"})
                continue
            results.pop(k, None)  # bí danh đã xoá: hỏi lại
            changed = True
        if k and candidates(name, rows):
            if k not in queued:
                queue.append(name)
                queued.add(k)
                changed = True
            out.append({"name": name, "key": "", "alias": "", "by": "pending"})
        else:
            out.append({"name": name, "key": "", "alias": "", "by": ""})
    if changed:
        repo.kv_set(db, KV_EXT_QUEUE, queue[-MAX_EXT_QUEUE:])
        repo.kv_set(db, KV_EXT_RESULTS, dict(list(results.items())[-MAX_EXT_RESULTS:]))
    return out


async def llm_match_external_once(store: AliasStore, llm: LocalLLM, *, batch: int = 4) -> int:
    """Hỏi LLM tối đa `batch` tên dự án con gửi. Chỉ ghi kết quả (mã người hoặc ""), không thêm tên vào bảng."""
    if not store.ready():
        return 0
    db = store.db
    queue = list(repo.kv_get(db, KV_EXT_QUEUE, []) or [])
    if not queue:
        return 0
    results = dict(repo.kv_get(db, KV_EXT_RESULTS, {}) or {})
    rows = store.rows()
    asked = 0
    while queue and asked < batch:
        name = queue.pop(0)
        k = _key(name)
        if not k or k in results:
            continue
        row = code_match(name, rows)
        if row is not None:
            results[k] = {"key": row["key"], "at": iso(utcnow())}
            continue
        cands = candidates(name, rows)
        if not cands:
            results[k] = {"key": "", "at": iso(utcnow())}
            continue
        listing = "\n".join(f"{i}. {' | '.join(r['names'])}" for i, r in enumerate(cands, start=1))
        try:
            result = await llm.chat_json(LLM_SYSTEM, f"TÊN: {name}\nNGƯỜI:\n{listing}", LLM_SCHEMA)
        except LLMUnavailable:
            queue.insert(0, name)  # GPU bận / LLM tắt: để lại, lần sau hỏi
            repo.kv_set(db, KV_EXT_QUEUE, queue)
            repo.kv_set(db, KV_EXT_RESULTS, dict(list(results.items())[-MAX_EXT_RESULTS:]))
            raise
        asked += 1
        choice = result.data.get("choice")
        sure = result.data.get("sure") is True and isinstance(choice, int) and 1 <= choice <= len(cands)
        results[k] = {"key": cands[choice - 1]["key"] if sure else "", "at": iso(utcnow())}
    repo.kv_set(db, KV_EXT_QUEUE, queue)
    repo.kv_set(db, KV_EXT_RESULTS, dict(list(results.items())[-MAX_EXT_RESULTS:]))
    if asked:
        log.info("bí danh: hỏi LLM %d tên dự án con gửi", asked)
    return asked


def recent(db: Any, store: AliasStore, limit: int = 20) -> list[dict[str, Any]]:
    """Các tên tự thêm gần đây mà vẫn còn trong bí danh (để chủ xem và gỡ nếu sai)."""
    rows = {r["id"]: r for r in store.rows()}
    out = []
    for item in repo.kv_get(db, KV_ADDED, []) or []:
        r = rows.get(item.get("entry_id"))
        if r is None or norm(item["name"]) not in {norm(n) for n in r["names"]}:
            continue
        out.append({**item, "alias": r["alias"]})
        if len(out) >= limit:
            break
    return out


def reject(store: AliasStore, entry_id: int, name: str) -> bool:
    """Chủ bấm "Không phải": gỡ tên khỏi bí danh và không tự thêm tên này nữa."""
    key = _key(name)
    if not key:
        return False
    db = store.db
    cur = set(repo.kv_get(db, KV_REJECTED, []) or [])
    repo.kv_set(db, KV_REJECTED, sorted(cur | {key})[-2000:])
    return store.detach_name(entry_id, name)


__all__ = ["auto_attach", "candidates", "code_match", "llm_match_external_once", "llm_match_once", "match_external",
           "recent", "reject", "LLMUnavailable"]
