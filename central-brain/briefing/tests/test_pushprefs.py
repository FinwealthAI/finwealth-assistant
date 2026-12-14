"""Thông báo iPhone theo từng loại tin (pushprefs): mặc định, chỉ tiêu đề, tắt, giờ yên lặng, gộp. Dữ liệu giả."""

from __future__ import annotations

import json
from datetime import datetime
from zoneinfo import ZoneInfo

import anyio

from brain_briefing import cronwatch, gateway, pushprefs
from brain_briefing.proactive import Rule

TZ = ZoneInfo("Asia/Ho_Chi_Minh")
DAY = datetime(2026, 12, 14, 9, 0, tzinfo=TZ)
NIGHT = datetime(2026, 12, 14, 23, 30, tzinfo=TZ)
ENV = {"PROACTIVE_QUIET_HOURS": "22:00-07:00"}


def _rule(kind: str, private: bool = False) -> Rule:
    return Rule(kind, "comm-radar", "mỗi lượt", f"điều kiện {kind}", lambda ctx: [], lambda ctx: None,
                title=f"Tiêu đề {kind}", private=private)


RULES = [_rule("deadline"), _rule("claim", private=True)]


def decide(tmp_path, key, title="T", body="nội dung", now=DAY, **kw):
    return pushprefs.decide(tmp_path, key, title, body, now=now, env=ENV, rules=RULES, **kw)


def test_defaults_full_but_private_kinds_hide_body(tmp_path):
    assert decide(tmp_path, "rule:deadline") == ("T", "nội dung")
    assert decide(tmp_path, "rule:claim") == ("T", pushprefs.GENERIC_BODY)     # tiền: chỉ tiêu đề
    assert decide(tmp_path, "health") == ("T", pushprefs.GENERIC_BODY)         # sức khoẻ: chỉ tiêu đề
    assert decide(tmp_path, "digest") == ("T", "nội dung")
    assert decide(tmp_path, "title:cũ") == ("T", "nội dung")                   # loại lạ: báo đủ


def test_saved_modes_and_quiet_hours(tmp_path):
    events = pushprefs.catalog(tmp_path, RULES)
    pushprefs.save(tmp_path, pushprefs.clean({"digest": {"mode": "off"}, "rule:deadline": {"mode": "title"},
                                              "rule:claim": {"mode": "full"}, "health": {"quiet": True}}, events))
    assert decide(tmp_path, "digest") is None
    assert decide(tmp_path, "rule:deadline") == ("T", pushprefs.GENERIC_BODY)
    assert decide(tmp_path, "rule:claim") == ("T", "nội dung")
    # giờ yên lặng: chỉ loại được phép báo cả đêm
    assert decide(tmp_path, "remind", now=NIGHT) is None
    assert decide(tmp_path, "health", now=NIGHT) == ("T", pushprefs.GENERIC_BODY)
    assert decide(tmp_path, "system", now=NIGHT) == ("T", "nội dung")          # lỗi hệ thống: báo cả đêm
    # giờ yên lặng sửa trên trang cài đặt thắng .env
    (tmp_path / "proactive-settings.json").write_text(json.dumps({"quiet_on": False}))
    assert decide(tmp_path, "remind", now=NIGHT) == ("T", "nội dung")


def test_engine_kinds_follow_shared_quiet_hours_only(tmp_path):
    """Nhắc chủ động và tin gộp: engine đã giữ lại trong giờ yên lặng → không có ô "cả giờ yên lặng", không xét lại."""
    keys = {ev.key: ev for ev in pushprefs.catalog(tmp_path, RULES)}
    assert not keys["rule:deadline"].quiet_choice and not keys["batch"].quiet_choice and keys["digest"].quiet_choice
    junk = pushprefs.clean({"rule:deadline": {"quiet": True}}, keys.values())
    assert junk["rule:deadline"]["quiet"] is False
    assert decide(tmp_path, "rule:deadline", now=NIGHT) == ("T", "nội dung")  # tin tới đây là engine đã cho gửi
    assert decide(tmp_path, "batch", now=NIGHT) == ("T", "nội dung")


def test_many_at_once_become_one_notification(tmp_path):
    entries = [("rule:deadline", "⏰ Việc sắp tới hạn", "Nộp hồ sơ"), ("rule:claim", "🧾 Bồi thường", "1.000.000đ"),
               ("digest", "📒 Báo cáo", "x")]
    title, body = pushprefs.decide_many(tmp_path, entries, now=DAY, env=ENV, rules=RULES)
    assert title == "🔔 3 tin mới" and body == "⏰ Việc sắp tới hạn · 🧾 Bồi thường · 📒 Báo cáo"
    assert "1.000.000" not in body
    assert pushprefs.decide_many(tmp_path, entries[2:], now=NIGHT, env=ENV, rules=RULES) is None
    assert pushprefs.decide_many(tmp_path, [], now=DAY, env=ENV, rules=RULES) is None


def test_broken_settings_fall_back_and_no_dir_means_full(tmp_path):
    pushprefs.path_of(tmp_path).write_text("{hỏng")
    assert decide(tmp_path, "rule:deadline") == ("T", "nội dung")
    assert pushprefs.decide(None, "health", "T", "b") == ("T", "b")
    junk = pushprefs.clean({"digest": {"mode": "rung"}, "lạ": {"mode": "off"}}, pushprefs.catalog(tmp_path, RULES))
    assert junk["digest"]["mode"] == "full" and "lạ" not in junk


def test_cron_jobs_listed_and_default_allowed_at_night(tmp_path):
    pushprefs.save_cron_jobs(tmp_path, {"j1": "Bản tin sáng"})
    keys = {ev.key: ev for ev in pushprefs.catalog(tmp_path, RULES)}
    assert keys["cron:j1"].title == "Bản tin sáng" and keys["cron:j1"].quiet
    assert decide(tmp_path, "cron:j1", now=NIGHT) == ("T", "nội dung")
    assert decide(tmp_path, "cron:mới", now=NIGHT) == ("T", "nội dung")       # tác vụ chưa có trong danh sách
    # cronwatch không đọc nội dung tác vụ: chỉ "báo tên + giờ" hoặc "không báo"
    assert keys["cron:j1"].labels() == pushprefs.CRON_MODE_NAMES
    assert pushprefs.clean({"cron:j1": {"mode": "title"}}, keys.values())["cron:j1"]["mode"] == "full"


def _fake_gateway(monkeypatch, jobs=None):
    calls: list[tuple[str, dict]] = []

    async def fake_rpc(url, token, method, params, *, timeout=20.0):
        calls.append((method, params))
        if method == "node.list":
            return {"nodes": [{"nodeId": "ip1", "platform": "iOS 27"}]}
        if method == "cron.list":
            return {"jobs": jobs or []}
        return {"ok": True}

    monkeypatch.setattr(gateway, "_rpc_call", fake_rpc)
    return calls


def test_send_follows_event_setting(tmp_path, monkeypatch):
    calls = _fake_gateway(monkeypatch)
    monkeypatch.setenv("PROACTIVE_QUIET_HOURS", "00:00-00:00")
    pushprefs.save(tmp_path, {"health": {"mode": "off"}})
    send = lambda event: anyio.run(lambda: gateway.send(  # noqa: E731
        "ws://127.0.0.1:1", "t" * 32, "Ngủ 7 giờ, nhịp tim 60", title=gateway.HEALTH_TITLE, event=event,
        notify_dir=tmp_path))
    send("health")
    assert [m for m, _ in calls] == ["chat.inject"]                           # tin vào chat, không rung máy
    calls.clear()
    send("digest")
    push = next(p for m, p in calls if m == "push.test")
    assert push["title"] == gateway.HEALTH_TITLE and push["body"] == "Ngủ 7 giờ, nhịp tim 60"


def test_cronwatch_names_job_time_and_lists_jobs(tmp_path, monkeypatch):
    now_ms = int(datetime(2026, 12, 14, 6, 3, 30, tzinfo=TZ).timestamp() * 1000)   # timer phát hiện lúc 06:03
    ran_ms = int(datetime(2026, 12, 14, 6, 0, 5, tzinfo=TZ).timestamp() * 1000)    # tác vụ chạy lúc 06:00
    jobs = [{"id": "j1", "name": "Bản tin sáng", "state": {"lastRunAtMs": ran_ms, "lastRunStatus": "ok",
                                                           "lastDelivered": True}}]
    calls = _fake_gateway(monkeypatch, jobs)
    names = anyio.run(lambda: cronwatch.run("ws://127.0.0.1:1", "t" * 32, tmp_path / "cron.json", now_ms,
                                            notify_dir=tmp_path))
    assert names == ["Bản tin sáng"]
    push = next(p for m, p in calls if m == "push.test")
    assert push["title"] == "Bản tin sáng" and push["body"] == "Đã gửi vào chat lúc 06:00, mở OpenClaw để đọc."
    assert pushprefs.load_cron_jobs(tmp_path) == {"j1": "Bản tin sáng"}
