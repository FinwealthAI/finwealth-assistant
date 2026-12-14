"""Bí danh chỉnh ở trang /bi-danh (alias_links.py): kết nối comm-radar lưu trong DB thay cho .env, liên kết thành viên
với mã người comm-radar (đổi tên bí danh bên đó thì theo, gộp thì theo `moved`). Dữ liệu giả; comm-radar giả ở 127.0.0.1."""
from __future__ import annotations

import json

import pytest
from starlette.testclient import TestClient

from home_health import alias_links, ledger
from home_health.config import Settings
from home_health.shared_aliases import parse_shared_alias_config
from tests.test_mcp_privacy import _call, pii_family  # noqa: F401  (fixture dùng lại)
from tests.test_shared_aliases import TOKEN, radar  # noqa: F401

ENTRIES = [{"key": "ng-000000000001", "alias": "Bố", "names": ["Nguyễn Văn Hùng"]},
           {"key": "ng-000000000002", "alias": "Ông Hai", "names": ["ông hai", "Hai Lúa"]}]


def _m(mid, name):
    return {"id": mid, "name": name}


def test_choose_order_link_then_shared_then_own_then_env():
    members = [_m("aaaa0001", "Nguyễn Văn Hùng"), _m("aaaa0002", "Trần Thị Lan"), _m("aaaa0003", "Lê Văn Tý"),
               _m("aaaa0004", "Phạm Văn Bê"), _m("aaaa0005", "Đỗ Văn Cê")]
    rows = {"aaaa0001": {"key": "ng-000000000002", "own": "Bác"},   # liên kết thắng cả tên trùng "Bố"
            "aaaa0002": {"key": "", "own": "Cô Lan"},
            "aaaa0003": {"key": "ng-xoa-roi", "own": ""}}               # người đã xoá bên comm-radar
    got = alias_links.choose(members, rows, ENTRIES, {}, {"aaaa0004": "Chú Bê"})
    assert [(got[m["id"]]["alias"], got[m["id"]]["source"]) for m in members] == [
        ("Ông Hai", "link"), ("Cô Lan", "own"), ("", ""), ("Chú Bê", "env"), ("", "")]
    assert got["aaaa0003"]["lost"] is True
    # bỏ liên kết: quay về tên trùng trong bảng chung
    assert alias_links.choose(members[:1], {}, ENTRIES, {})["aaaa0001"]["source"] == "shared"


def test_follow_moved_after_merge_and_suggest():
    by_key = {e["key"]: e for e in ENTRIES}
    assert alias_links.follow("ng-cu", by_key, {"ng-cu": "ng-giua", "ng-giua": "ng-000000000002"})["alias"] == "Ông Hai"
    assert alias_links.follow("ng-a", by_key, {"ng-a": "ng-b", "ng-b": "ng-a"}) is None   # vòng lặp không treo
    assert [e["alias"] for e in alias_links.suggest(_m("x", "Nguyen Van Hung"), ENTRIES)] == ["Bố"]
    assert alias_links.suggest(_m("x", "Hùng"), ENTRIES) == []


def test_connection_saved_in_db_overrides_env(tmp_path, monkeypatch):
    monkeypatch.setattr(ledger, "DB_PATH", tmp_path / "family.db")
    monkeypatch.delenv("HF_DB_KEY", raising=False)
    env_cfg = parse_shared_alias_config({"COMM_RADAR_ALIASES_URL": "http://10.0.0.1:1/internal/aliases",
                                         "COMM_RADAR_ALIASES_TOKEN": TOKEN}, default_cache=tmp_path / "c.json")
    settings = Settings(http_host="testserver", http_port=80, mcp_auth_token="t", shared_aliases=env_cfg)
    with ledger.connect() as conn:
        assert alias_links.shared_config(settings, conn) is env_cfg          # chưa đặt ở giao diện: theo .env cũ
        with pytest.raises(ValueError, match="http"):
            alias_links.save_connection(conn, "ftp://x", TOKEN)
        with pytest.raises(ValueError, match="token"):
            alias_links.save_connection(conn, "http://127.0.0.1:8710/internal/aliases", "ngan")
        alias_links.save_connection(conn, "http://127.0.0.1:8710/internal/aliases", TOKEN)
        alias_links.save_connection(conn, "http://127.0.0.1:8711/internal/aliases")   # token trống: giữ token cũ
        cfg = alias_links.shared_config(settings, conn)
        assert cfg.url.endswith(":8711/internal/aliases") and cfg.token == TOKEN
        assert alias_links.connection(conn) == {"url": cfg.url, "has_token": True, "token_tail": TOKEN[-4:]}
        assert alias_links.shared_config(Settings(http_host="testserver", http_port=80, mcp_auth_token="t"), conn).cache_file == tmp_path / "shared-aliases.json"
        alias_links.save_connection(conn, "", clear=True)
        assert alias_links.shared_config(settings, conn) is env_cfg


def test_mcp_follows_linked_person_rename_and_merge(radar, pii_family, tmp_path):  # noqa: F811
    from home_health import server as srv

    srv._SHARED_ALIASES.clear()
    radar["body"] = {"entries": ENTRIES, "moved": {}, "version": 5}
    dad = pii_family["dad"]
    with ledger.connect() as conn:   # không có gì trong .env: kết nối và liên kết đều đặt từ giao diện
        alias_links.save_connection(conn, radar["url"], TOKEN)
        alias_links.set_link(conn, "nha", dad["id"], "ng-000000000002")
    settings = Settings(http_host="testserver", http_port=80, mcp_auth_token="t", mcp_owner="nha",
                        mcp_privacy_mode="strict")
    mcp = srv.build_server(settings)

    def names():
        return json.dumps(_call(mcp, "list_family_members"), ensure_ascii=False)

    blob = names()
    assert "Nguyễn Văn Hùng" not in blob and "Ông Hai" in blob and '"Bố"' not in blob   # liên kết thắng tên trùng
    # đổi tên bí danh bên comm-radar: Health theo ngay khi bảng làm mới
    radar["body"] = {"entries": [ENTRIES[0], {**ENTRIES[1], "alias": "Ông nội"}], "version": 6}
    srv._SHARED_ALIASES.clear()
    assert "Ông nội" in names()
    # hai bí danh bị gộp bên comm-radar: mã cũ chuyển sang mã còn lại
    radar["body"] = {"entries": [{"key": "ng-000000000009", "alias": "Ông Tư", "names": ["Hai Lúa", "ông hai"]}],
                     "moved": {"ng-000000000002": "ng-000000000009"}, "version": 7}
    srv._SHARED_ALIASES.clear()
    assert "Ông Tư" in names()
    srv._SHARED_ALIASES.clear()


def test_own_alias_from_page_without_comm_radar(pii_family):  # noqa: F811
    from home_health import server as srv

    srv._SHARED_ALIASES.clear()
    kid = pii_family["kid"]
    with ledger.connect() as conn:
        alias_links.set_own(conn, "nha", kid["id"], "Bé Út")
        with pytest.raises(ValueError):
            alias_links.set_own(conn, "nha", kid["id"], "a=b")
    mcp = srv.build_server(Settings(http_host="testserver", http_port=80, mcp_auth_token="t", mcp_owner="nha",
                                    mcp_privacy_mode="strict"))
    blob = json.dumps(_call(mcp, "list_family_members"), ensure_ascii=False)
    assert "Bé Út" in blob and "Minh Khang" not in blob


def test_alias_page_connect_link_and_own(radar, pii_family):  # noqa: F811
    from home_health import server as srv
    from home_health.web import app as appmod

    srv._SHARED_ALIASES.clear()
    radar["body"] = {"entries": ENTRIES, "version": 5}
    dad, kid = pii_family["dad"], pii_family["kid"]
    asgi = appmod.build(Settings(http_host="testserver", http_port=80, mcp_auth_token="tok",
                                 allowed_hosts=["testserver"], mcp_owner="nha"))
    c = TestClient(asgi, base_url="http://testserver")
    assert c.post("/dang-nhap", data={"username": "nha", "password": "matkhau-1234"},
                  follow_redirects=False).status_code == 303
    page = c.get("/bi-danh").text
    assert "Kết nối comm-radar" in page and "chưa kết nối" in page
    assert 'href="/bi-danh"' in c.get("/khac").text
    r = c.post("/bi-danh", data={"action": "connection", "url": radar["url"], "token": TOKEN}, follow_redirects=False)
    assert r.status_code == 303
    page = c.get("/bi-danh").text
    assert "đã nhận bảng" in page and TOKEN not in page                       # token không hiện lại
    assert "Gợi ý liên kết (1)" in page and "có thể là <b>Bố</b>" in page     # tên bố trùng bí danh "Bố"
    r = c.post("/bi-danh", data={"action": "link", "mid": dad["id"], "key": "ng-000000000001"}, follow_redirects=False)
    assert r.headers["location"] == f"/bi-danh?xong=lienket#m-{dad['id']}"
    page = c.get("/bi-danh").text
    assert "Gợi ý liên kết" not in page and 'value="ng-000000000001" selected' in page
    c.post("/bi-danh", data={"action": "own", "mid": kid["id"], "alias": "Bé Út"})
    assert 'value="Bé Út"' in c.get("/bi-danh").text
    assert c.post("/bi-danh", data={"action": "link", "mid": "zzzzzzzz", "key": "x"}).status_code == 400
    srv._SHARED_ALIASES.clear()
