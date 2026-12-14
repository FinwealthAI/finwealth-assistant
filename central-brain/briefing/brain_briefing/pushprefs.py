"""Thông báo iPhone theo từng loại sự kiện: mỗi loại tin (báo cáo cuối ngày, sức khoẻ, từng loại nhắc chủ động, từng
tác vụ định kỳ…) có cài đặt riêng, chủ đổi trên trang cài đặt (`brain-briefing settings-serve`):

  - cách báo: "full"  = tiêu đề loại tin + các từ đầu của tin
              "title" = chỉ tiêu đề loại tin, thân là câu chung (loại có tiền / sức khoẻ mặc định thế này, vì thông
                        báo hiện trên màn hình khoá và nội dung RỜI máy qua relay OpenClaw → Apple)
              "off"   = không báo iPhone (tin vẫn vào phiên chat App OpenClaw)
  - báo cả trong giờ yên lặng hay không (giờ yên lặng dùng chung với nhắc chủ động; ngoài giờ đó tin vẫn vào chat,
    chỉ không rung máy)

Lưu ở data/notify/push-settings.json (quyền 600). Chưa lưu → mặc định của từng loại (`Event`). Mọi lỗi đọc cài đặt
đều quay về mặc định, không bao giờ chặn tin.

Danh mục tác vụ định kỳ lấy từ data/notify/cron-jobs.json (cronwatch ghi khi hỏi Gateway `cron.list`).
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

FILE = "push-settings.json"
CRON_FILE = "cron-jobs.json"
MODES = ("full", "title", "off")
MODE_NAMES = {
    "full": "Tiêu đề + nội dung ngắn",
    "title": "Chỉ tiêu đề (ẩn nội dung)",
    "off": "Không báo iPhone (chỉ vào chat)",
}
GENERIC_BODY = "Có tin mới, mở OpenClaw để xem."
MERGED_TITLE = "🔔 {n} tin mới"
MAX_CRON_JOBS = 50


CRON_MODE_NAMES = {
    "full": "Tên tác vụ + giờ gửi",
    "off": "Không báo iPhone (chỉ vào chat)",
}


@dataclass(frozen=True)
class Event:
    key: str
    title: str
    what: str
    group: str
    mode: str = "full"
    quiet: bool = False  # báo cả trong giờ yên lặng
    # False: loại tin này vốn không gửi trong giờ yên lặng (nhắc chủ động, tin gộp 21:00 — engine giữ lại tới sáng),
    # nên trang cài đặt không hiện ô "cả giờ yên lặng" và khi báo không xét giờ yên lặng lần nữa
    quiet_choice: bool = True
    modes: tuple[str, ...] = MODES
    mode_names: Mapping[str, str] | None = None

    def labels(self) -> dict[str, str]:
        names = self.mode_names or MODE_NAMES
        return {m: names.get(m, MODE_NAMES.get(m, m)) for m in self.modes}


def fixed_events() -> list[Event]:
    """Các loại tin không thuộc nhắc chủ động / tác vụ định kỳ."""
    from . import gateway
    from .proactive.core import BATCH_TITLE

    g = "Tin của central-brain"
    return [
        Event("digest", gateway.DIGEST_TITLE, "bộ nhớ, tính cách agent đã đổi gì trong ngày", g),
        Event("health", gateway.HEALTH_TITLE, "tóm tắt sức khoẻ mỗi sáng từ iPhone", g, mode="title"),
        Event("remind", gateway.REMIND_TITLE, "việc mới từ comm-radar khi chưa tạo được Lời nhắc iPhone", g),
        Event("batch", BATCH_TITLE, "tin gộp 21:00 của các loại nhắc chủ động (thông báo chỉ liệt kê tên các mục)", g,
              quiet_choice=False),
        Event("guard", gateway.GUARD_TITLE, "agent sửa file lạ trong workspace", g, quiet=True),
        Event("system", gateway.SYSTEM_TITLE, "lỗi hệ thống cần bạn xem", g, quiet=True),
    ]


def rule_key(kind: str) -> str:
    return f"rule:{kind}"


def cron_key(job_id: str) -> str:
    return f"cron:{job_id}"


def rule_events(rules: Iterable[Any]) -> list[Event]:
    return [Event(rule_key(r.kind), r.title, r.what, "Nhắc chủ động",
                  mode="title" if getattr(r, "private", False) else "full", quiet_choice=False) for r in rules]


def cron_events(jobs: Mapping[str, str]) -> list[Event]:
    # tác vụ định kỳ chạy đúng giờ chủ đặt (vd bản tin sáng 6:00) → mặc định báo cả trong giờ yên lặng
    # cronwatch không đọc nội dung tin của tác vụ, chỉ biết tên + giờ gửi → chỉ có "báo" / "không báo"
    return [Event(cron_key(jid), name, "tác vụ định kỳ của OpenClaw (vd bản tin sáng)", "Tác vụ định kỳ", quiet=True,
                  modes=("full", "off"), mode_names=CRON_MODE_NAMES)
            for jid, name in sorted(jobs.items(), key=lambda kv: kv[1].casefold())]


def load_cron_jobs(notify_dir: Path) -> dict[str, str]:
    try:
        raw = json.loads((Path(notify_dir) / CRON_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(raw, dict):
        return {}
    return {str(k): " ".join(str(v).split())[:100] for k, v in raw.items() if isinstance(v, str) and v.strip()}


def save_cron_jobs(notify_dir: Path, jobs: Mapping[str, str]) -> None:
    jobs = dict(list(sorted(jobs.items()))[:MAX_CRON_JOBS])
    if jobs != load_cron_jobs(notify_dir):
        _write(Path(notify_dir) / CRON_FILE, jobs)


def catalog(notify_dir: Path, rules: Iterable[Any] | None = None) -> list[Event]:
    if rules is None:
        from .proactive import RULES as rules  # noqa: N811
    return fixed_events() + rule_events(rules) + cron_events(load_cron_jobs(notify_dir))


def path_of(notify_dir: Path) -> Path:
    return Path(notify_dir) / FILE


def clean(raw: Mapping[str, Any], events: Iterable[Event]) -> dict[str, dict[str, Any]]:
    """Dữ liệu từ form / file → {khoá: {mode, quiet}} cho đúng các loại trong danh mục; thiếu thì lấy mặc định."""
    raw = raw if isinstance(raw, Mapping) else {}
    out: dict[str, dict[str, Any]] = {}
    for ev in events:
        item = raw.get(ev.key)
        item = item if isinstance(item, Mapping) else {}
        mode = str(item.get("mode") or ev.mode)
        quiet = bool(item.get("quiet", ev.quiet)) if ev.quiet_choice else ev.quiet
        out[ev.key] = {"mode": mode if mode in ev.modes else ev.mode, "quiet": quiet}
    return out


def load(notify_dir: Path) -> dict[str, Any] | None:
    """None = chưa lưu lần nào (hoặc file hỏng) → mặc định."""
    try:
        raw = json.loads(path_of(notify_dir).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return raw if isinstance(raw, dict) else None


def save(notify_dir: Path, data: Mapping[str, Any]) -> None:
    _write(path_of(notify_dir), dict(data))


def reset(notify_dir: Path) -> None:
    path_of(notify_dir).unlink(missing_ok=True)


def _write(path: Path, data: Any) -> None:
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".push.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=1, sort_keys=True)
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def _quiet_now(notify_dir: Path, env: Mapping[str, str], now: datetime) -> bool:
    """Giờ yên lặng dùng chung với nhắc chủ động (trang cài đặt thắng .env)."""
    from .proactive import config as pconfig
    from .proactive.core import Policy

    eff = pconfig.effective(env, pconfig.load(pconfig.path_of(notify_dir)), [])
    return Policy.from_env(eff).quiet(now)


def decide_many(notify_dir: Path | None, entries: list[tuple[str, str, str]], *, now: datetime | None = None,
                env: Mapping[str, str] | None = None, rules: Iterable[Any] | None = None) -> tuple[str, str] | None:
    """entries: (khoá loại tin, tiêu đề, các từ đầu của tin). Trả (tiêu đề, thân) của MỘT thông báo, hoặc None nếu
    không báo. Nhiều tin cùng lúc → một thông báo gộp liệt kê tiêu đề (tiêu đề không chứa nội dung riêng tư).
    notify_dir None → báo đủ như cũ (không có cài đặt)."""
    if not entries:
        return None
    if notify_dir is None:
        kept = [(t, b) for _, t, b in entries]
    else:
        try:
            env = os.environ if env is None else env
            if now is None:
                now = datetime.now(ZoneInfo(env.get("BRIEFING_TZ", "").strip() or "Asia/Ho_Chi_Minh"))
            kept = _filter(Path(notify_dir), entries, now, env, rules)
        except Exception as exc:  # noqa: BLE001 — cài đặt hỏng không được chặn thông báo
            print(f"brain-briefing: cài đặt thông báo iPhone lỗi ({type(exc).__name__}) — báo theo mặc định",
                  file=sys.stderr, flush=True)
            kept = [(t, b) for _, t, b in entries]
    if not kept:
        return None
    if len(kept) == 1:
        return kept[0]
    titles = list(dict.fromkeys(t for t, _ in kept))
    return MERGED_TITLE.format(n=len(kept)), " · ".join(titles)


def decide(notify_dir: Path | None, key: str, title: str, body: str, **kw: Any) -> tuple[str, str] | None:
    return decide_many(notify_dir, [(key, title, body)], **kw)


def _filter(notify_dir: Path, entries: list[tuple[str, str, str]], now: datetime, env: Mapping[str, str],
            rules: Iterable[Any] | None) -> list[tuple[str, str]]:
    events = catalog(notify_dir, rules)
    known = {ev.key: ev for ev in events}
    prefs = clean(load(notify_dir) or {}, events)
    quiet = None
    kept = []
    for key, title, body in entries:
        pref = prefs.get(key) or {"mode": "full", "quiet": False}
        ev = known.get(key)
        if ev is None and key.startswith("cron:"):
            pref = {"mode": "full", "quiet": True}  # tác vụ mới chưa có trong danh mục: như mặc định tác vụ định kỳ
        # nhắc chủ động / tin gộp: engine đã giữ lại trong giờ yên lặng, không xét lại
        # ("title:" = mục cũ trong hàng chờ của engine, cũng đi qua đường đó)
        engine_quiet = (ev is not None and not ev.quiet_choice) or key.startswith("title:")
        if pref["mode"] == "off":
            continue
        if not pref["quiet"] and not engine_quiet:
            if quiet is None:
                quiet = _quiet_now(notify_dir, env, now)
            if quiet:
                continue
        kept.append((title, GENERIC_BODY if pref["mode"] == "title" else (body or GENERIC_BODY)))
    return kept


__all__ = ["CRON_MODE_NAMES", "Event", "GENERIC_BODY", "MODES", "MODE_NAMES", "catalog", "clean", "cron_key", "decide", "decide_many",
           "fixed_events", "load", "load_cron_jobs", "path_of", "reset", "rule_key", "save", "save_cron_jobs"]
