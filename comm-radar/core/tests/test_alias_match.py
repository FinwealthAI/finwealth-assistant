"""Tự xếp tên chưa có bí danh vào bí danh có sẵn (alias_match.py) và mã người ổn định. Tên trong test là tên giả."""
from __future__ import annotations

import asyncio
import re
from types import SimpleNamespace

import pytest

from comm_radar import alias_match, people, repo
from comm_radar.alias_store import AliasStore
from comm_radar.util import iso, utcnow


@pytest.fixture
def store(db):
    return AliasStore(db)


def _seen(db, *names):
    now = iso(utcnow())
    for name in names:
        n = db.one("SELECT COUNT(*) AS n FROM pii_aliases")["n"]
        db.execute("INSERT INTO pii_aliases (alias, kind, name, first_seen, last_seen) VALUES (?, 'person', ?, ?, ?)",
                   (f"NG-T{n:04d}", name, now, now))


class FakeLLM:
    def __init__(self, answers):
        self.answers = list(answers)
        self.users = []

    async def chat_json(self, system, user, schema):
        self.users.append(user)
        return SimpleNamespace(data=self.answers.pop(0))


def test_code_match_rules(store):
    a = store.save({"alias": "KH-A", "names": "Tý Phan\nanh Phan Văn Tý"})
    store.save({"alias": "KH-B", "names": "Hùng Anh"})
    store.save({"alias": "KH-C", "names": "Lê Văn Hùng"})
    rows = store.rows()
    assert alias_match.code_match("Phan Tý", rows)["id"] == a           # đảo họ tên
    assert alias_match.code_match("chú phan ty", rows)["id"] == a       # bỏ xưng hô, không dấu
    assert alias_match.code_match("Văn Tý", rows)["id"] == a            # ≥ 2 chữ nằm trọn trong một cách gọi
    assert alias_match.code_match("Phan Văn Tý", rows)["id"] == a
    assert alias_match.code_match("Phan Văn Tý Lê", rows) is None       # có chữ lạ
    assert alias_match.code_match("Tý", rows) is None                   # một chữ: không đoán
    assert alias_match.code_match("Hùng", rows) is None
    assert alias_match.code_match("Văn Hùng", rows)["alias"] == "KH-C"
    store.save({"alias": "KH-D", "names": "Trần Văn Hùng"})
    assert alias_match.code_match("Văn Hùng", store.rows()) is None     # khớp hai bí danh: không đoán


def test_auto_attach_then_reject(db, store):
    a = store.save({"alias": "KH-A", "names": "Tý Phan"})
    _seen(db, "Phan Tý", "Thảo")
    assert alias_match.auto_attach(store) == 1
    assert store.get(a)["names"] == ["Tý Phan", "Phan Tý"]
    assert [u["name"] for u in store.unaliased()] == ["Thảo"]
    [item] = alias_match.recent(db, store)
    assert item["name"] == "Phan Tý" and item["alias"] == "KH-A" and item["how"] == "code"
    # chủ bấm "Không phải": gỡ ra, không tự thêm lại
    assert alias_match.reject(store, a, "Phan Tý")
    assert store.get(a)["names"] == ["Tý Phan"] and alias_match.recent(db, store) == []
    assert alias_match.auto_attach(store) == 0
    assert alias_match.reject(store, a, "Không có") is False


def test_auto_attach_needs_real_table(db, store):
    _seen(db, "Phan Tý")
    assert alias_match.auto_attach(store) == 0


def test_llm_layer_only_when_sure_and_asks_once(db, store):
    a = store.save({"alias": "KH-A", "names": "Nguyễn Thị Thảo"})
    store.save({"alias": "KH-B", "names": "Thảo Vy"})
    _seen(db, "Thảo Nguyễn", "chị Thảo", "Bảo")
    # "Thảo Nguyễn" ⊂ "Nguyễn Thị Thảo" → lớp code đã lo; còn "chị Thảo" (2 bí danh) và "Bảo" (không chữ chung)
    assert alias_match.auto_attach(store) == 1
    llm = FakeLLM([{"choice": 1, "sure": False}])
    assert asyncio.run(alias_match.llm_match_once(store, llm)) == 1
    assert "TÊN: chị Thảo" in llm.users[0] and "Nguyễn Thị Thảo" in llm.users[0]
    assert {u["name"] for u in store.unaliased()} == {"chị Thảo", "Bảo"}  # không chắc: không thêm
    assert asyncio.run(alias_match.llm_match_once(store, FakeLLM([]))) == 0  # mỗi tên hỏi một lần
    # tên mới, LLM chắc chắn → thêm, ghi "llm"
    _seen(db, "Thảo Ng")
    llm = FakeLLM([{"choice": 1, "sure": True}])
    assert asyncio.run(alias_match.llm_match_once(store, llm)) == 1
    assert "Thảo Ng" in store.get(a)["names"]
    assert alias_match.recent(db, store)[0]["how"] == "llm"
    # chọn số ngoài danh sách thì bỏ qua
    _seen(db, "Thảo Vy Lê")
    asyncio.run(alias_match.llm_match_once(store, FakeLLM([{"choice": 9, "sure": True}])))
    assert "Thảo Vy Lê" in {u["name"] for u in store.unaliased()}


def test_person_key_survives_rename_and_follows_merge(db, store):
    a = store.save({"alias": "KH-A", "names": "Tý Phan"})
    b = store.save({"alias": "KH-B", "names": "Văn Tý"})
    key_a, key_b = store.get(a)["key"], store.get(b)["key"]
    assert re.fullmatch(r"ng-[0-9a-f]{12}", key_a) and key_a != key_b
    store.save({"alias": "Ông Tý", "names": "Tý Phan"}, a)                 # đổi tên bí danh: giữ mã
    assert store.get(a)["key"] == key_a and store.redirects() == {}
    store.attach_names(["Văn Tý"], entry_id=a)                              # KH-B hết tên → bị xoá, mã chuyển sang a
    assert store.get(b) is None and store.redirects() == {key_b: key_a}


def test_merge_contacts_auto_attaches_seen_names(db, store):
    z = repo.upsert_contact(db, "zalo", "z-1", "Tý Phan")
    w = repo.upsert_contact(db, "whatsapp", "84900000009@s.whatsapp.net", "Văn Tý")
    res = people.merge(db, store, [z["id"], w["id"]], "Ông Tý")
    people.set_alias(db, store, res["person_id"], alias="KH-T")   # bí danh lấy các tên Zalo, WhatsApp
    _seen(db, "Phan Văn Tý")                                      # tên LLM thấy trong tin: không phải gõ lại
    assert alias_match.auto_attach(store) == 1
    assert store.unaliased() == []


def test_aliases_page_shows_auto_added_and_unmatch(watched, svc):
    from starlette.testclient import TestClient

    from tests.test_approval import _app
    from tests.test_web import AUTH, BASE, ORIGIN
    store = AliasStore(watched)
    a = store.save({"alias": "KH-A", "names": "Tý Phan"})
    _seen(watched, "Phan Tý")
    with TestClient(_app(watched, svc), base_url=BASE) as client:
        page = client.get("/aliases", auth=AUTH).text
        assert "Tự thêm gần đây" in page and "Phan Tý" in page and 'action="/aliases/unmatch"' in page
        csrf = re.search(r'name="csrf" value="([0-9a-f]+)"', page)[1]
        r = client.post("/aliases/unmatch", auth=AUTH, headers=ORIGIN, follow_redirects=False,
                        data={"csrf": csrf, "entry_id": str(a), "name": "Phan Tý"})
        assert r.status_code in (302, 303)
        assert store.get(a)["names"] == ["Tý Phan"]
        page = client.get("/aliases", auth=AUTH).text
        assert "Tự thêm gần đây" not in page   # không tự thêm lại


def test_external_names_code_then_llm_never_attached(db, store):
    """Dự án con hỏi tên (POST /internal/aliases/match): code khớp trước, còn lại chờ LLM; không thêm tên vào bảng."""
    a = store.save({"alias": "KH-A", "names": "Tý Phan\nanh Phan Văn Tý"})
    store.save({"alias": "KH-B", "names": "Lê Hùng"})
    key_a = store.get(a)["key"]
    got = alias_match.match_external(store, ["Phan Tý", "Tý Bé", "Mai"])
    assert [(m["by"], m["key"]) for m in got] == [("code", key_a), ("pending", ""), ("", "")]
    assert got[0]["alias"] == "KH-A"
    # gửi lại không xếp hàng hai lần
    alias_match.match_external(store, ["tý bé"])
    assert len(repo.kv_get(db, alias_match.KV_EXT_QUEUE)) == 1
    llm = FakeLLM([{"choice": 1, "sure": True}])
    assert asyncio.run(alias_match.llm_match_external_once(store, llm)) == 1
    assert "Tý Bé" in llm.users[0]
    again = alias_match.match_external(store, ["Tý Bé"])[0]
    assert again["by"] == "llm" and again["key"] == key_a and again["alias"] == "KH-A"
    assert store.get(a)["names"] == ["Tý Phan", "anh Phan Văn Tý"]  # chỉ gợi ý, không thêm vào bảng chung
    assert asyncio.run(alias_match.llm_match_external_once(store, FakeLLM([]))) == 0
    # LLM không chắc → không gợi ý, không hỏi lại
    alias_match.match_external(store, ["Hùng Râu"])
    asyncio.run(alias_match.llm_match_external_once(store, FakeLLM([{"choice": 1, "sure": False}])))
    assert alias_match.match_external(store, ["Hùng Râu"])[0]["by"] == ""
    # bí danh bị xoá: hỏi lại
    store.delete(a)
    assert alias_match.match_external(store, ["Tý Bé"])[0]["by"] in ("pending", "")


def test_external_llm_down_keeps_queue(db, store):
    store.save({"alias": "KH-A", "names": "Tý Phan"})
    alias_match.match_external(store, ["Tý Bé"])

    class Down:
        async def chat_json(self, *a):
            raise alias_match.LLMUnavailable("bận")

    with pytest.raises(alias_match.LLMUnavailable):
        asyncio.run(alias_match.llm_match_external_once(store, Down()))
    assert repo.kv_get(db, alias_match.KV_EXT_QUEUE) == ["Tý Bé"]
