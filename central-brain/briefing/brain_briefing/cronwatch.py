"""Báo iPhone khi một tác vụ định kỳ của OpenClaw (vd bản tin sáng) vừa chạy xong và đã gửi vào chat.

Tin của tác vụ định kỳ do OpenClaw tự gửi vào chat, không tạo thông báo iOS. Timer gọi `brain-briefing cron-notify`
mỗi vài phút: hỏi Gateway `cron.list` (loopback), so `lastRunAtMs` với mốc đã báo (data/notify/cron.json), lượt mới
mà gửi thành công thì báo iPhone bằng TÊN tác vụ + giờ đã gửi — không kèm nội dung. Mỗi tác vụ là một loại tin riêng
trong cài đặt thông báo (pushprefs, khoá "cron:<id>"): danh sách tác vụ được ghi vào data/notify/cron-jobs.json để
trang cài đặt hiện. Nhiều tác vụ xong cùng lượt → một thông báo gộp. Code thuần, không LLM.
"""

from __future__ import annotations

import json
import os
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from . import gateway, pushprefs

# lần chạy đầu (chưa có mốc): chỉ báo lượt chạy trong khoảng này, lượt cũ hơn coi như đã báo
FIRST_RUN_WINDOW_MS = 15 * 60 * 1000


def load_state(path: Path) -> dict[str, int] | None:
    """Mốc đã báo; None khi chưa có / hỏng (→ coi như lần đầu, không báo lượt cũ)."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    return {str(k): v for k, v in data.items() if type(v) is int}


def save_state(path: Path, state: dict[str, int]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, sort_keys=True), encoding="utf-8")
    os.replace(tmp, path)


def due(jobs: list[dict], state: dict[str, int] | None,
        now_ms: int) -> tuple[list[tuple[str, str, int]], dict[str, int]]:
    """([(id, tên, lastRunAtMs)] các tác vụ cần báo, mốc mới). state=None: chưa có mốc.

    Chỉ ghi mốc khi lượt chạy đã ngã ngũ: xong + đã gửi (→ báo), lỗi/bỏ qua/không gửi (→ không báo). Lượt đang chạy
    hoặc chưa rõ đã gửi chưa thì để lần sau xem lại — không mất thông báo.
    """
    new_state = dict(state or {})
    names = []
    for job in jobs:
        job_id = str(job.get("id") or "")
        st = job.get("state") or {}
        last = st.get("lastRunAtMs")
        if not job_id or type(last) is not int:
            continue
        seen = new_state.get(job_id)
        if seen is not None and last <= seen:
            continue
        if seen is None and state is None and now_ms - last > FIRST_RUN_WINDOW_MS:
            new_state[job_id] = last  # lần đầu: lượt cũ coi như đã báo
            continue
        status, delivered = st.get("lastRunStatus"), st.get("lastDelivered")
        if status == "ok" and delivered is None:
            continue  # chưa rõ đã gửi vào chat chưa
        new_state[job_id] = last
        if status == "ok" and delivered is True and job.get("enabled") is not False:
            names.append((job_id, str(job.get("name") or "Tác vụ định kỳ"), last))
    return names, new_state


def job_names(jobs: list[dict]) -> dict[str, str]:
    return {str(j["id"]): str(j.get("name") or "Tác vụ định kỳ") for j in jobs if j.get("id")}


async def run(gateway_url: str, token: str, state_file: Path, now_ms: int | None = None, *,
              notify_dir: Path | None = None, tz: str = "Asia/Ho_Chi_Minh") -> list[str]:
    now_ms = int(time.time() * 1000) if now_ms is None else now_ms
    jobs = (await gateway._rpc_call(gateway_url, token, "cron.list", {})).get("jobs") or []
    state = load_state(state_file)
    found, new_state = due(jobs, state, now_ms)
    # ghi mốc TRƯỚC khi báo: báo lỗi thì bỏ qua, không báo lặp mỗi 3 phút
    if new_state != state:
        save_state(state_file, new_state)
    if notify_dir is not None:
        try:
            pushprefs.save_cron_jobs(notify_dir, job_names(jobs))
        except OSError as exc:
            gateway._log(f"không ghi được danh sách tác vụ định kỳ cho trang cài đặt: {exc}")
    zone = ZoneInfo(tz)
    # giờ trong thông báo = giờ tác vụ chạy (lastRunAtMs), không phải giờ timer phát hiện
    entries = [(pushprefs.cron_key(jid), name, gateway.cron_alert_body(datetime.fromtimestamp(last / 1000, zone)))
               for jid, name, last in found]
    push = pushprefs.decide_many(notify_dir, entries, now=datetime.fromtimestamp(now_ms / 1000, zone))
    if push is not None:
        await gateway.alert_phone(gateway_url, token, push[0], body=push[1])
    return [name for _, name, _ in found]
