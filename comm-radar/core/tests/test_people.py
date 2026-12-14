"""Gộp người trùng giữa các kênh (people.py): một người, nhiều tài khoản, chung một bí danh. Tên trong test là tên giả."""
from __future__ import annotations

import re

import pytest

from comm_radar import contacts, people, repo
from comm_radar.alias_store import AliasStore
from comm_radar.pseudonym import Pseudonymizer


@pytest.fixture
def store(db):
    return AliasStore(db)


def _three(db):
    """Cùng một người "Phan Văn Tý" ở ba kênh, tên hiển thị mỗi nơi một kiểu; thêm một người khác tên ngắn trùng."""
    z = repo.upsert_contact(db, "zalo", "z-1", "Tý Phan")
    w = repo.upsert_contact(db, "whatsapp", "84900000009@s.whatsapp.net", "Văn Tý")
    t = repo.upsert_contact(db, "telegram", "u-9", "anh Phan Văn Tý")
    other = repo.upsert_contact(db, "telegram", "u-10", "Tý")
    return z, w, t, other


def test_suggestions_by_name_and_dismiss(db, store):
    z, w, t, other = _three(db)
    repo.upsert_contact(db, "zalo", "z-2", "Văn Tý")               # cùng tên với WhatsApp
    sug = people.suggestions(db, store)
    assert len(sug) == 1
    ids = {c["id"] for c in sug[0]["contacts"]}
    assert {w["id"], t["id"]} <= ids                                  # "Văn Tý" là đuôi của "Phan Văn Tý"
    assert other["id"] not in ids and z["id"] not in ids              # tên một từ / đảo họ tên: không tự đoán
    people.dismiss(db, sug[0]["key"])
    assert people.suggestions(db, store) == []
    repo.upsert_contact(db, "gmail", "ty@example.com", "Phan Van Ty")  # thêm tài khoản → gợi ý mới hiện lại
    assert len(people.suggestions(db, store)) == 1


def test_suggestions_from_shared_alias(db, store):
    z, w, t, _ = _three(db)
    store.save({"alias": "KH-01", "names": "Tý Phan\nPhan Văn Tý"})
    sug = people.suggestions(db, store)
    assert any({z["id"], t["id"]} <= {c["id"] for c in s["contacts"]} and s["reason"] == "alias" for s in sug)


def test_merge_shares_existing_alias_and_split(db, store):
    z, w, t, other = _three(db)
    store.save({"alias": "KH-01", "names": "Tý Phan"})               # đã đặt bí danh cho tên ở Zalo
    res = people.merge(db, store, [z["id"], w["id"], t["id"]], "Phan Văn Tý")
    assert res["count"] == 3 and res["alias"]["state"] == "shared" and res["alias"]["alias"] == "KH-01"
    [entry] = store.rows()
    assert {"Tý Phan", "Văn Tý", "anh Phan Văn Tý", "Phan Văn Tý"} <= set(entry["names"])
    assert set(repo.same_person_contact_ids(db, z["id"])) == {z["id"], w["id"], t["id"]}
    # mọi kênh che cùng một bí danh
    pz = Pseudonymizer(db, key="k" * 32, store=store, me_names=[])
    assert {pz.deterministic(n) for n in ("Tý Phan", "Văn Tý", "anh Phan Văn Tý")} == {"KH-01"}
    [g] = [g for g in people.groups(db, store) if g["person_id"]]
    assert len(g["contacts"]) == 3 and [a["alias"] for a in g["aliases"]] == ["KH-01"]
    # tách lại được; người khác không bị đụng
    assert people.split(db, w["id"])
    assert repo.get_contact_by_id(db, w["id"])["person_id"] is None
    assert set(repo.same_person_contact_ids(db, z["id"])) == {z["id"], t["id"]}
    assert repo.get_contact_by_id(db, other["id"])["person_id"] is None
    people.split(db, z["id"]), people.split(db, t["id"])
    assert db.scalar("SELECT count(*) FROM people") == 0           # hết tài khoản → người bị xoá


def test_merge_without_alias_then_set_alias(db, store):
    z, w, t, _ = _three(db)
    res = people.merge(db, store, [z["id"], w["id"]], "")
    assert res["alias"]["state"] == "none" and res["name"] == "Tý Phan"   # không tự sinh bí danh
    assert store.rows() == []
    pid = res["person_id"]
    out = people.set_alias(db, store, pid, alias="KH-02")
    assert out["alias"] == "KH-02" and out["added"] == 2
    # gộp thêm Telegram sau: tên mới tự vào cùng bí danh
    res = people.merge(db, store, [z["id"], t["id"]])
    assert res["person_id"] == pid and res["alias"]["state"] == "shared"
    assert "anh Phan Văn Tý" in store.rows()[0]["names"]


def test_conflicting_aliases_need_a_choice(db, store):
    z, w, t, _ = _three(db)
    a = store.save({"alias": "KH-01", "names": "Tý Phan"})
    b = store.save({"alias": "Bạn T", "names": "Văn Tý", "phones": "0900000009"})
    store.save({"alias": "KH-03", "names": "anh Phan Văn Tý"})
    res = people.merge(db, store, [z["id"], w["id"], t["id"]], "Phan Văn Tý")
    assert res["alias"]["state"] == "conflict" and len(res["alias"]["aliases"]) == 3
    assert len(store.rows()) == 3                                     # chưa đổi gì khi chưa chọn
    out = people.set_alias(db, store, res["person_id"], entry_id=a)
    assert out["removed"] == ["KH-03"] and out["moved_from"] == ["Bạn T"]
    rows = {r["alias"]: r for r in store.rows()}
    assert set(rows) == {"KH-01", "Bạn T"} and rows["Bạn T"]["names"] == [] and rows["Bạn T"]["phones"]
    assert b in {r["id"] for r in store.rows()}
    [g] = [g for g in people.groups(db, store) if g["person_id"]]
    assert [x["alias"] for x in g["aliases"]] == ["KH-01"]


def test_merge_into_existing_person_and_rename(db, store):
    z, w, t, _ = _three(db)
    repo.set_contact(db, "zalo", "z-1", person="Tý")                  # cách cũ: gõ tên ở ô "cùng một người"
    res = people.merge(db, store, [z["id"], w["id"]])
    assert res["name"] == "Tý" and db.scalar("SELECT count(*) FROM people") == 1
    out = people.rename(db, store, res["person_id"], "Phan Văn Tý")
    assert out["name"] == "Phan Văn Tý"
    with pytest.raises(people.PeopleError):
        people.merge(db, store, [t["id"]])                            # một tài khoản, không tên: không gộp


def test_reply_watch_covers_merged_accounts(db, store):
    z, w, t, _ = _three(db)
    people.merge(db, store, [z["id"], w["id"]], "Tý")
    assert contacts.person_senders(db, ["zalo:z-1"]) == ["zalo:z-1", "whatsapp:84900000009@s.whatsapp.net"]


def test_contacts_page_merge_flow(watched, svc):
    from starlette.testclient import TestClient

    from tests.test_approval import _app
    from tests.test_web import AUTH, BASE, ORIGIN
    a = repo.upsert_contact(watched, "zalo", "z-7", "Hùng Anh")
    b = repo.upsert_contact(watched, "whatsapp", "84900000007@s.whatsapp.net", "anh Hùng Anh")
    with TestClient(_app(watched, svc), base_url=BASE) as client:
        page = client.get("/contacts", auth=AUTH).text
        # danh sách gọn: mỗi người một dòng dẫn sang trang của người đó, gợi ý trùng gom vào một dòng
        assert "1 nhóm có thể là cùng một người" in page and f'href="/contacts/{a["id"]}"' in page
        assert 'action="/people/merge"' in client.get("/contacts/suggest", auth=AUTH).text
        detail = client.get(f"/contacts/{a['id']}", auth=AUTH).text
        assert "Gộp với người khác" in detail and "Có thể trùng (1)" in detail and "data-filter-until-typed" in detail
        assert re.search(r'<label class="row" data-filter-item data-filter-keep[^>]*>\s*<input[^>]*value="%d"' % b["id"],
                         detail)
        assert 'autocomplete="off"' in detail
        assert client.get("/contacts/999999", auth=AUTH).status_code == 404
        csrf = re.search(r'name="csrf" value="([0-9a-f]+)"', detail)[1]
        assert client.post("/people/merge", auth=AUTH, data={"ids": str(a["id"])}).status_code == 403  # thiếu CSRF
        # gộp từ trang chi tiết: tài khoản của người này (ẩn) + người được tick, quay lại đúng trang
        r = client.post("/people/merge", auth=AUTH, headers=ORIGIN, follow_redirects=False,
                        data={"csrf": csrf, "ids": [str(a["id"]), str(b["id"])], "name": "Hùng Anh",
                              "next": f"/contacts/{a['id']}"})
        assert r.status_code == 303 and r.headers["location"].startswith(f"/contacts/{a['id']}?msg=")
        pid = repo.get_contact_by_id(watched, a["id"])["person_id"]
        assert pid and repo.get_contact_by_id(watched, b["id"])["person_id"] == pid
        page = client.get("/contacts", auth=AUTH).text
        assert "có thể là cùng một người" not in page and "2 tài khoản" in page
        detail = client.get(f"/contacts/{b['id']}", auth=AUTH).text
        assert "Hùng Anh" in detail and ">Tách<" in detail and "Chưa có bí danh" in detail
        # bí danh đặt ngay trên trang của người này, các cách gọi lấy từ tên tài khoản
        r = client.post(f"/contacts/{b['id']}/alias", auth=AUTH, headers=ORIGIN, follow_redirects=False,
                        data={"csrf": csrf, "alias": "KH-H", "next": f"/contacts/{b['id']}"})
        assert r.status_code == 303 and r.headers["location"].startswith(f"/contacts/{b['id']}")
        [entry] = [e for e in AliasStore(watched).rows() if e["alias"] == "KH-H"]
        assert {"Hùng Anh", "anh Hùng Anh"} <= set(entry["names"])
        assert "KH-H" in client.get("/contacts", auth=AUTH).text
        assert f'href="/contacts/{a["id"]}">Mở người' in client.get("/aliases", auth=AUTH).text
        # sửa VIP / vai trò trên trang chi tiết không gỡ tài khoản khỏi người
        client.post(f"/contacts/{a['id']}", auth=AUTH, headers=ORIGIN,
                    data={"csrf": csrf, "display_name": "Hùng Anh", "is_vip": "1", "role_note": "khách"})
        assert repo.get_contact_by_id(watched, a["id"])["person_id"] == pid
        # người lẻ (chưa gộp) cũng đặt được bí danh
        c = repo.upsert_contact(watched, "telegram", "t-8", "Chị Tý")
        client.post(f"/contacts/{c['id']}/alias", auth=AUTH, headers=ORIGIN, data={"csrf": csrf, "alias": "KH-T"})
        assert [e["names"] for e in AliasStore(watched).rows() if e["alias"] == "KH-T"] == [["Chị Tý"]]
        # trang Thêm người: một người đã gộp là một mục, chọn là theo dõi mọi tài khoản
        replies = client.get("/settings/replies", auth=AUTH).text
        assert "2 tài khoản" in replies
        client.post("/settings/replies", auth=AUTH, headers=ORIGIN, follow_redirects=False,
                    data={"csrf": csrf, "enabled": "1", "minutes": "10", f"c{a['id']}": "1"})
        watch, _ = contacts.load(watched)
        [t] = [t for t in watch["targets"] if t["name"] == "Hùng Anh"]
        assert len(t["senders"]) == 2
        r = client.post("/people/split", auth=AUTH, headers=ORIGIN, follow_redirects=False,
                        data={"csrf": csrf, "contact_id": str(b["id"])})
        assert r.status_code == 303 and repo.get_contact_by_id(watched, b["id"])["person_id"] is None


def test_short_name_matching_two_people_is_not_suggested(db, store):
    """"Văn Tý" khớp đuôi của cả "Phan Văn Tý" lẫn "Lê Văn Tý": không biết là ai nên không gợi ý gộp."""
    repo.upsert_contact(db, "zalo", "z-1", "Văn Tý")
    repo.upsert_contact(db, "telegram", "u-1", "Phan Văn Tý")
    repo.upsert_contact(db, "whatsapp", "w-1", "Lê Văn Tý")
    assert people.suggestions(db, store) == []
