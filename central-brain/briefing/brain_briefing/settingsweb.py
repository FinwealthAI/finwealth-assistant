"""Trang cài đặt của central-brain (`brain-briefing settings-serve`).

Một trang web nhỏ để chủ đổi cách central-brain nhắc chủ động mà không sửa .env hay code:
  - giờ yên lặng (tin gấp đến lúc đó được giữ lại tới sáng) hoặc tắt hẳn
  - tối đa bao nhiêu tin gấp mỗi ngày
  - bật / tắt từng loại nhắc
  - nơi nhận của loại nhắc có thể thành Lời nhắc iPhone (phiên chat central-brain hay Lời nhắc iPhone)
  - thông báo iPhone của TỪNG loại tin (nhắc chủ động, báo cáo cuối ngày, sức khoẻ, từng tác vụ định kỳ…): báo đủ /
    chỉ tiêu đề / không báo, có báo trong giờ yên lặng không (pushprefs.py)

Lưu vào data/notify/proactive-settings.json (xem proactive/config.py) và data/notify/push-settings.json; lượt nhắc
5 phút kế tiếp và tin kế tiếp dùng luôn.

An toàn:
  - chỉ nghe 127.0.0.1 (mặc định :8740); ra ngoài máy chủ qua `tailscale serve`, không mở cổng thẳng ra Internet
  - bắt buộc mật khẩu SETTINGS_WEB_PASSWORD (≥ 16 ký tự); sai 5 lần thì khoá đăng nhập 15 phút
  - phiên đăng nhập là cookie ký HMAC (HttpOnly, SameSite=Strict, Secure khi đi qua HTTPS), mặc định giữ 30 ngày (SETTINGS_WEB_SESSION_DAYS)
  - mọi lệnh ghi cần mã chống giả mạo (CSRF) gắn với phiên + kiểm tra Origin
  - trang không gửi tin, không đọc MCP, không giữ token nào khác (unit systemd gỡ hết token khỏi môi trường)
  - log không ghi mật khẩu, chỉ ghi "đăng nhập sai" / "đã lưu"
"""

from __future__ import annotations

import hashlib
import hmac
import html
import os
import secrets
import time
from collections.abc import Callable, Mapping
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit
from zoneinfo import ZoneInfo

from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import HTMLResponse, RedirectResponse, Response
from starlette.routing import Route

from . import pushprefs, remind
from .proactive import RULES, Rule
from .proactive import config as pconfig
from .proactive.core import State, log
from .settings import Settings

DEFAULT_LISTEN = "127.0.0.1:8740"
MIN_PASSWORD = 16
COOKIE = "cb_settings"
DEFAULT_SESSION_DAYS = 30
MIN_SESSION_DAYS = 1
MAX_SESSION_DAYS = 90
SESSION_SECONDS = DEFAULT_SESSION_DAYS * 24 * 3600
MAX_FAILS = 5
LOCK_SECONDS = 15 * 60
MAX_BODY = 32 * 1024
LOCAL_HOSTS = ("127.0.0.1", "localhost", "::1", "[::1]")
ROUTE_NAMES = {"chat": "Phiên chat central-brain", "reminder": "Lời nhắc iPhone"}

CSP = ("default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; "
       "base-uri 'none'")
SECURITY_HEADERS = {
    "Content-Security-Policy": CSP,
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    # same-origin: không rò Referer ra trang ngoài, nhưng tránh Chrome gửi Origin: null khi POST form cùng trang (xảy ra với no-referrer)
    "Referrer-Policy": "same-origin",
    "Cache-Control": "no-store",
}


def check_config(env: Mapping[str, str]) -> str | None:
    """Lý do không chạy được, hoặc None nếu ổn."""
    password = env.get("SETTINGS_WEB_PASSWORD") or ""
    if len(password) < MIN_PASSWORD:
        return f"SETTINGS_WEB_PASSWORD phải có ít nhất {MIN_PASSWORD} ký tự (vd. `openssl rand -base64 24`)"
    if len(set(password)) < 6:
        return "SETTINGS_WEB_PASSWORD quá đơn giản (ít ký tự khác nhau)"
    host, _, port = (env.get("SETTINGS_WEB_LISTEN") or DEFAULT_LISTEN).rpartition(":")
    if host not in LOCAL_HOSTS:
        return "SETTINGS_WEB_LISTEN chỉ được nghe 127.0.0.1 (ra ngoài dùng `tailscale serve`)"
    if not port.isdigit():
        return "SETTINGS_WEB_LISTEN phải có dạng 127.0.0.1:8740"
    return None


def session_seconds(env: Mapping[str, str] | None = None) -> int:
    raw = (env or {}).get("SETTINGS_WEB_SESSION_DAYS")
    try:
        days = int(str(raw).strip()) if raw not in (None, "") else DEFAULT_SESSION_DAYS
    except (TypeError, ValueError):
        days = DEFAULT_SESSION_DAYS
    return max(MIN_SESSION_DAYS, min(MAX_SESSION_DAYS, days)) * 24 * 3600


class Auth:
    """Mật khẩu → khoá ký cookie phiên và mã CSRF. Khoá đổi khi đổi mật khẩu (phiên cũ hết hiệu lực)."""

    def __init__(self, password: str, clock: Callable[[], float] = time.time, *, ttl: int = SESSION_SECONDS):
        self._pw = hashlib.sha256(password.encode()).digest()
        self._key = hashlib.pbkdf2_hmac("sha256", password.encode(), b"central-brain-settings-web", 200_000)
        self._clock = clock
        self.ttl = max(60, int(ttl))
        self.fails: list[float] = []

    def _sign(self, purpose: str, value: str) -> str:
        return hmac.new(self._key, f"{purpose}:{value}".encode(), hashlib.sha256).hexdigest()

    def locked(self) -> bool:
        now = self._clock()
        self.fails = [t for t in self.fails if now - t < LOCK_SECONDS]
        return len(self.fails) >= MAX_FAILS

    def login(self, password: str) -> str | None:
        """Cookie phiên mới nếu đúng mật khẩu; None nếu sai hoặc đang khoá."""
        if self.locked():
            return None
        if not hmac.compare_digest(hashlib.sha256(password.encode()).digest(), self._pw):
            self.fails.append(self._clock())
            return None
        self.fails.clear()
        session = f"{int(self._clock()) + self.ttl}.{secrets.token_hex(8)}"
        return f"{session}.{self._sign('session', session)}"

    def session(self, cookie: str | None) -> str | None:
        """Mã phiên nếu cookie hợp lệ và chưa hết hạn."""
        expiry, _, rest = (cookie or "").partition(".")
        nonce, _, sig = rest.partition(".")
        session = f"{expiry}.{nonce}"
        if not (expiry.isdigit() and nonce and sig) or int(expiry) < self._clock():
            return None
        return session if hmac.compare_digest(sig, self._sign("session", session)) else None

    def csrf(self, session: str) -> str:
        return self._sign("csrf", session)

    def csrf_ok(self, session: str, token: str) -> bool:
        return bool(token) and hmac.compare_digest(token, self.csrf(session))


def _same_origin(request: Request) -> bool:
    """Origin (nếu trình duyệt gửi) phải trùng máy chủ mà trình duyệt đang mở."""
    origin = request.headers.get("origin")
    if origin is None:
        return True
    parsed = urlsplit(origin)
    if not parsed.netloc:
        return False
    hosts = {request.headers.get("host", ""), request.headers.get("x-forwarded-host", "")} - {""}
    if parsed.netloc in hosts:
        return True
    # tailscale serve gửi X-Forwarded-Host không kèm cổng (vd may.tailnet.ts.net) trong khi Origin có :8740
    fwd = request.headers.get("x-forwarded-host", "").split(",", 1)[0].strip()
    return bool(fwd and ":" not in fwd and parsed.hostname == fwd)


def _secure(request: Request) -> bool:
    return request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"


async def _form(request: Request) -> dict[str, list[str]]:
    body = await request.body()
    if len(body) > MAX_BODY:
        return {}
    return parse_qs(body.decode("utf-8", "replace"), keep_blank_values=True)


def _first(form: Mapping[str, list[str]], key: str) -> str:
    return (form.get(key) or [""])[0]


CSS = """
:root{--bg:#f2f2f7;--card:#fff;--text:#1c1c1e;--muted:#6e6e73;--line:#e5e5ea;--accent:#0a7cff;--ok:#1f8a3b;
--warn:#b25e00;--field:#f2f2f7}
@media (prefers-color-scheme:dark){:root{--bg:#000;--card:#1c1c1e;--text:#f2f2f7;--muted:#98989f;--line:#38383a;
--accent:#3d9bff;--ok:#4cd168;--warn:#ffb340;--field:#2c2c2e}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font:16px/1.45 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;color:var(--text);
background:var(--bg);padding:0 max(12px,env(safe-area-inset-right)) max(16px,env(safe-area-inset-bottom))
max(12px,env(safe-area-inset-left))}
main{max-width:720px;margin:0 auto}
header{position:sticky;top:0;z-index:2;margin:0 calc(-1*max(12px,env(safe-area-inset-left)));
padding:calc(10px + env(safe-area-inset-top)) 16px 10px;background:var(--bg);background:color-mix(in srgb,var(--bg) 85%,transparent);
-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);border-bottom:1px solid var(--line)}
header h1{margin:0;font-size:20px;font-weight:700}
h2{font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin:24px 4px 8px}
p{margin:8px 4px}
small,.muted{color:var(--muted);font-size:13px}
.ok{color:var(--ok)} .warn{color:var(--warn)}
.card{background:var(--card);border-radius:12px;padding:12px 14px;margin:8px 0;border:1px solid var(--line)}
.card>b:first-child{display:block;margin-bottom:6px}
.list{background:var(--card);border-radius:12px;border:1px solid var(--line);overflow:hidden;margin:8px 0}
.item{padding:12px 14px;border-top:1px solid var(--line)}
.item:first-child{border-top:0}
.head{display:flex;gap:12px;align-items:flex-start}
.head>span,.head>div{flex:1;min-width:0}
.head small{display:block;margin-top:2px}
.ctl{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;margin-top:10px}
.ctl .lbl{font-size:13px;color:var(--muted);width:100%}
details{margin:8px 0}
summary{cursor:pointer;list-style:none;font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;
color:var(--muted);padding:12px 4px 4px}
summary::-webkit-details-marker{display:none}
summary::before{content:"▸ ";display:inline-block;transition:transform .15s}
details[open]>summary::before{transform:rotate(90deg)}
select,input[type=number],input[type=time],input[type=password]{font:inherit;font-size:16px;color:var(--text);
background:var(--field);border:1px solid var(--line);border-radius:10px;padding:9px 10px;min-height:44px;max-width:100%}
select{flex:1 1 220px;-webkit-appearance:none;appearance:none;padding-right:30px;background-image:
linear-gradient(45deg,transparent 50%,var(--muted) 50%),linear-gradient(135deg,var(--muted) 50%,transparent 50%);
background-position:calc(100% - 16px) 52%,calc(100% - 11px) 52%;background-size:5px 5px;background-repeat:no-repeat}
input[type=number]{width:110px}
input[type=password]{width:100%}
.inline{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
input.sw{-webkit-appearance:none;appearance:none;flex:none;width:51px;height:31px;border-radius:16px;margin:0;
background:var(--line);position:relative;cursor:pointer;transition:background .2s}
input.sw::after{content:"";position:absolute;top:2px;left:2px;width:27px;height:27px;border-radius:50%;
background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.3);transition:transform .2s}
input.sw:checked{background:var(--ok)}
input.sw:checked::after{transform:translateX(20px)}
label.sw-line{display:flex;gap:10px;align-items:center;cursor:pointer}
button{font:inherit;font-size:16px;font-weight:600;border:0;border-radius:12px;padding:12px 18px;min-height:44px;
background:var(--field);color:var(--accent);cursor:pointer}
button.primary{background:var(--accent);color:#fff;width:100%}
.savebar{position:sticky;bottom:0;z-index:2;padding:10px 0 calc(10px + env(safe-area-inset-bottom));
background:linear-gradient(transparent,var(--bg) 30%)}
.actions{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}
.actions form{flex:1 1 200px} .actions button{width:100%}
"""


def _page(title: str, body: str, status: int = 200) -> HTMLResponse:
    doc = f"""<!doctype html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="Cài đặt CB">
<meta name="theme-color" content="#f2f2f7" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)">
<title>{html.escape(title)}</title>
<style>{CSS}</style></head><body>{body}</body></html>"""
    resp = HTMLResponse(doc, status_code=status)
    resp.headers.update(SECURITY_HEADERS)
    return resp


def _redirect(to: str, request: Request) -> RedirectResponse:
    resp = RedirectResponse(to, status_code=303)
    resp.headers.update(SECURITY_HEADERS)
    return resp


def _login_page(message: str = "", status: int = 200) -> HTMLResponse:
    note = f'<p class="warn">{html.escape(message)}</p>' if message else ""
    return _page("Đăng nhập · central-brain", f"""<header><h1>Cài đặt central-brain</h1></header><main>{note}
<form method="post" action="login" class="card"><label><b>Mật khẩu</b>
<input type="password" name="password" autocomplete="current-password" required autofocus></label>
<p style="margin:12px 0 0"><button type="submit" class="primary">Đăng nhập</button></p></form></main>""", status)


def _rules_table(rules: list[Rule], current: dict[str, Any]) -> str:
    off = set(current["disabled"])
    rows = []
    for r in rules:
        k = html.escape(r.kind)
        checked = "" if r.kind in off else " checked"
        if r.route == "reminder":  # loại có dữ liệu lời nhắc (tên, hạn, ghi chú) — chọn được nơi nhận
            where = current["routes"].get(r.kind, r.route)
            opts = "".join(f'<option value="{v}"{" selected" if v == where else ""}>{html.escape(n)}</option>'
                           for v, n in ROUTE_NAMES.items())
            route = f'<span class="lbl">Nơi nhận</span><select name="route_{k}">{opts}</select>'
        else:
            route = f'<small>Nơi nhận: {ROUTE_NAMES["chat"]}</small>'
        rows.append(f'<div class="item"><label class="head"><span><b>{html.escape(r.title)}</b>'
                    f'<small>{html.escape(r.what)}</small>'
                    f'<small>{html.escape(r.source)} · {html.escape(r.when)}</small></span>'
                    f'<input type="checkbox" class="sw" name="on" value="{k}"{checked} aria-label="Bật"></label>'
                    f'<div class="ctl">{route}</div></div>')
    return '<div class="list">' + "".join(rows) + "</div>"


IPHONE_NOTE = ("Thông báo trên màn hình khoá chỉ hiện \"OpenClaw · 1 thông báo\" là do iPhone ẩn bản xem trước: "
               "Cài đặt › Thông báo › OpenClaw › Hiển thị bản xem trước. \"Khi được mở khoá\" thì phải nhìn máy cho "
               "Face ID mở khoá mới thấy chữ; \"Luôn luôn\" thì hiện ngay cả khi khoá. Loại tin nào nhạy cảm, chọn "
               "\"Chỉ tiêu đề\" ở đây.")


def _push_table(events: list[pushprefs.Event], current: dict[str, dict[str, Any]]) -> str:
    groups: dict[str, list[str]] = {}
    for ev in events:
        k = html.escape(ev.key)
        cur = current.get(ev.key) or {"mode": ev.mode, "quiet": ev.quiet}
        opts = "".join(f'<option value="{m}"{" selected" if m == cur["mode"] else ""}>{html.escape(n)}</option>'
                       for m, n in ev.labels().items())
        if ev.quiet_choice:
            quiet = " checked" if cur["quiet"] else ""
            qcell = (f'<label class="sw-line"><input type="checkbox" class="sw" name="pushquiet" value="{k}"{quiet}>'
                     '<small>Báo cả trong giờ yên lặng</small></label>')
        else:
            qcell = '<small>Giờ yên lặng: theo cài đặt chung (giữ tới sáng)</small>'
        groups.setdefault(ev.group, []).append(
            f'<div class="item"><div class="head"><div><b>{html.escape(ev.title)}</b>'
            f'<small>{html.escape(ev.what)}</small></div></div>'
            f'<div class="ctl"><select name="push_{k}" aria-label="Cách báo">{opts}</select>{qcell}</div></div>')
    return "".join(f'<details open><summary>{html.escape(g)} ({len(rows)})</summary><div class="list">'
                   + "".join(rows) + "</div></details>" for g, rows in groups.items())


class SettingsWeb:
    def __init__(self, notify_dir: Path, env: Mapping[str, str], password: str, *, rules: list[Rule] | None = None,
                 clock: Callable[[], float] = time.time, timezone: str = "Asia/Ho_Chi_Minh"):
        self.notify_dir = Path(notify_dir)
        self.tz = ZoneInfo(timezone)
        self.clock = clock
        self.env = dict(env)
        self.rules = list(RULES if rules is None else rules)
        self.auth = Auth(password, clock, ttl=session_seconds(self.env))

    @property
    def path(self) -> Path:
        return pconfig.path_of(self.notify_dir)

    def current(self) -> tuple[dict[str, Any], bool]:
        kinds = [r.kind for r in self.rules]
        saved = pconfig.load(self.path)
        if saved is None:
            return pconfig.from_env(self.env, self.rules), False
        merged = dict(saved)
        if "remind_alert_minutes" not in merged:
            merged["remind_alert_minutes"] = self.env.get("REMIND_ALERT_EVERY_MINUTES")
        if "remind_repeat" not in merged:
            merged["remind_repeat"] = self.env.get("REMIND_ALERT_REPEAT")
        return pconfig.clean(merged, kinds), True

    def push_current(self) -> tuple[list[pushprefs.Event], dict[str, dict[str, Any]]]:
        events = pushprefs.catalog(self.notify_dir, self.rules)
        return events, pushprefs.clean(pushprefs.load(self.notify_dir) or {}, events)

    def status_html(self) -> str:
        state = State.load(self.notify_dir / "proactive.json")
        today = datetime.fromtimestamp(self.clock(), self.tz).date().isoformat()
        remind = state.marks.get("_remind")
        remind_line = ('<span class="ok">đã cấu hình</span>' if remind == "on"
                       else '<span class="warn">chưa cấu hình: loại chọn "Lời nhắc iPhone" vẫn đi phiên chat</span>'
                       if remind == "off" else '<span class="muted">chưa rõ (chưa có lượt nhắc nào chạy)</span>')
        sent = state.count if state.day == today else 0
        return (f'<div class="card"><b>Hiện trạng</b>Lời nhắc iPhone: {remind_line}<br>'
                f'<small>Hôm nay đã gửi {sent} tin gấp · {len(state.held)} tin đang giữ · '
                f'{len(state.batch)} tin chờ gộp 21:00</small></div>')

    def settings_page(self, session: str, message: str = "") -> HTMLResponse:
        cur, saved = self.current()
        events, push_cur = self.push_current()
        saved = saved or pushprefs.load(self.notify_dir) is not None
        csrf = html.escape(self.auth.csrf(session))
        origin = ("Đang dùng cài đặt lưu trên trang này." if saved
                  else "Chưa lưu trên trang này: đang dùng giá trị trong .env.")
        note = f'<p class="ok">{html.escape(message)}</p>' if message else ""
        quiet_checked = " checked" if cur["quiet_on"] else ""
        repeat_checked = " checked" if cur["remind_repeat"] else ""
        reset = (f'<form method="post" action="reset"><input type="hidden" name="csrf" value="{csrf}">'
                 '<button type="submit">Về mặc định (.env)</button></form>') if saved else ""
        body = f"""<header><h1>Cài đặt central-brain</h1></header><main>{note}
<p class="muted">{origin} Đổi xong có hiệu lực từ lượt nhắc kế tiếp (tối đa 5 phút).</p>
{self.status_html()}
<form method="post" action="save">
<input type="hidden" name="csrf" value="{csrf}">
<h2>Chung</h2>
<div class="list">
<div class="item"><label class="head"><span><b>Giờ yên lặng</b>
<small>Tin gấp đến trong giờ này được giữ lại, gửi khi hết giờ yên lặng.</small></span>
<input type="checkbox" class="sw" name="quiet_on" value="1"{quiet_checked} aria-label="Bật giờ yên lặng"></label>
<div class="ctl inline"><span>từ</span><input type="time" name="quiet_start" value="{cur['quiet_start']}">
<span>đến</span><input type="time" name="quiet_end" value="{cur['quiet_end']}"></div></div>
<div class="item"><div class="head"><div><b>Tối đa tin gấp mỗi ngày</b>
<small>Vượt mức thì tin dời sang bản gộp 21:00.</small></div></div>
<div class="ctl"><input type="number" name="daily_max" min="1" max="{pconfig.MAX_DAILY}" value="{cur['daily_max']}"
 inputmode="numeric"></div></div>
</div>
<details open><summary>Các loại nhắc ({len(self.rules)})</summary>
<p class="muted">Tắt công tắc để bỏ loại nhắc. Lời nhắc thường có thể đi Lời nhắc iPhone; tin có nội dung gợi ý
luôn vào phiên chat central-brain. Việc gửi tin thay bạn, trả tiền, giao dịch hay xoá vẫn luôn hỏi bạn trước, dù cài
gì ở đây.</p>
{_rules_table(self.rules, cur)}
</details>
<h2>Thông báo iPhone</h2>
<p class="muted">Mỗi loại tin một cách báo. Tin luôn vào phiên chat App OpenClaw; ở đây chỉ chọn có rung máy và hiện gì
trên màn hình khoá. Nhiều tin cùng lúc được gộp thành một thông báo. "Chỉ tiêu đề" không đưa nội dung ra khỏi máy.</p>
<div class="card"><small>{html.escape(IPHONE_NOTE)}</small></div>
<div class="list"><div class="item"><label class="head"><span><b>Nhắc lại việc đã tới hạn mà chưa vào Lời nhắc</b>
<small>Việc mới từ comm-radar báo "📡 Việc mới từ comm-radar" một lần. Bật mục này thì việc đã tới hạn mà vẫn chưa
thành Lời nhắc iPhone (App OpenClaw đóng lâu) được nhắc lại; việc chưa tới hạn không bao giờ nhắc lại.</small></span>
<input type="checkbox" class="sw" name="remind_repeat" value="1"{repeat_checked} aria-label="Nhắc lại"></label>
<div class="ctl inline"><span>Nhắc lại mỗi</span><input type="number" name="remind_alert_minutes"
 min="{remind.MIN_ALERT_MINUTES}" max="{remind.MAX_ALERT_MINUTES}" value="{cur['remind_alert_minutes']}"
 inputmode="numeric"><span>phút</span></div></div>
</div>
{_push_table(events, push_cur)}
<div class="savebar"><button type="submit" class="primary">Lưu</button></div>
</form>
<div class="actions">{reset}
<form method="post" action="logout"><input type="hidden" name="csrf" value="{csrf}">
<button type="submit">Đăng xuất</button></form></div></main>"""
        return _page("Cài đặt · central-brain", body)

    # ------------------------------------------------------------------ các đường dẫn
    def _session(self, request: Request) -> str | None:
        return self.auth.session(request.cookies.get(COOKIE))

    async def index(self, request: Request) -> Response:
        session = self._session(request)
        if session is None:
            return _login_page()
        msg = {"saved": "Đã lưu.", "reset": "Đã về mặc định theo .env."}.get(request.query_params.get("ok", ""), "")
        return self.settings_page(session, msg)

    async def login(self, request: Request) -> Response:
        if request.method == "GET":
            return _redirect("./", request)
        if not _same_origin(request):
            log(f"settings-web: từ chối origin={request.headers.get('origin')!r} "
                f"host={request.headers.get('host')!r} xfh={request.headers.get('x-forwarded-host')!r}")
            return _page("Từ chối", "<p>Yêu cầu không đến từ trang này.</p>", 403)
        if self.auth.locked():
            log("settings-web: đăng nhập đang bị khoá (sai nhiều lần)")
            return _login_page("Sai nhiều lần, thử lại sau 15 phút.", 429)
        cookie = self.auth.login(_first(await _form(request), "password"))
        if cookie is None:
            log("settings-web: đăng nhập sai")
            return _login_page("Sai mật khẩu.", 401)
        resp = _redirect("./", request)
        resp.set_cookie(COOKIE, cookie, max_age=self.auth.ttl, httponly=True, samesite="strict",
                        secure=_secure(request), path="/")
        return resp

    async def _guarded(self, request: Request) -> tuple[str | None, dict[str, list[str]], Response | None]:
        session = self._session(request)
        if session is None:
            return None, {}, _login_page("Phiên đăng nhập đã hết, đăng nhập lại.", 401)
        form = await _form(request)
        if not _same_origin(request) or not self.auth.csrf_ok(session, _first(form, "csrf")):
            return None, {}, _page("Từ chối", "<p>Yêu cầu không hợp lệ, tải lại trang rồi thử lại.</p>", 403)
        return session, form, None

    async def save(self, request: Request) -> Response:
        session, form, bad = await self._guarded(request)
        if bad is not None:
            return bad
        kinds = [r.kind for r in self.rules]
        on = set(form.get("on") or [])
        raw = {
            "quiet_on": _first(form, "quiet_on") == "1",
            "quiet_start": _first(form, "quiet_start"),
            "quiet_end": _first(form, "quiet_end"),
            "daily_max": _first(form, "daily_max"),
            "remind_alert_minutes": _first(form, "remind_alert_minutes"),
            "remind_repeat": _first(form, "remind_repeat") == "1",
            "disabled": [k for k in kinds if k not in on],
            "routes": {r.kind: (_first(form, f"route_{r.kind}") or r.route) if r.route == "reminder" else "chat"
                       for r in self.rules},
        }
        pconfig.save(self.path, pconfig.clean(raw, kinds))
        events = pushprefs.catalog(self.notify_dir, self.rules)
        quiet = set(form.get("pushquiet") or [])
        old = pushprefs.clean(pushprefs.load(self.notify_dir) or {}, events)
        push = {}
        for ev in events:
            if f"push_{ev.key}" not in form:
                # loại tin mới xuất hiện sau khi trang được mở (vd cronwatch vừa thấy tác vụ mới): form không có ô của
                # nó → giữ cài đặt cũ / mặc định, không để "thiếu ô" thành tắt báo giờ yên lặng
                push[ev.key] = old[ev.key]
            else:
                push[ev.key] = {"mode": _first(form, f"push_{ev.key}") or ev.mode, "quiet": ev.key in quiet}
        pushprefs.save(self.notify_dir, pushprefs.clean(push, events))
        log("settings-web: đã lưu cài đặt nhắc chủ động và thông báo iPhone")
        return _redirect("./?ok=saved", request)

    async def reset(self, request: Request) -> Response:
        session, _, bad = await self._guarded(request)
        if bad is not None:
            return bad
        pconfig.reset(self.path)
        pushprefs.reset(self.notify_dir)
        log("settings-web: về mặc định (.env)")
        return _redirect("./?ok=reset", request)

    async def logout(self, request: Request) -> Response:
        session, _, bad = await self._guarded(request)
        if bad is not None:
            return bad
        resp = _redirect("./", request)
        resp.delete_cookie(COOKIE, path="/")
        return resp

    def app(self) -> Starlette:
        return Starlette(routes=[
            Route("/", self.index, methods=["GET"]),
            Route("/login", self.login, methods=["GET", "POST"]),
            Route("/save", self.save, methods=["POST"]),
            Route("/reset", self.reset, methods=["POST"]),
            Route("/logout", self.logout, methods=["POST"]),
        ])


def create_app(settings: Settings, env: Mapping[str, str] | None = None, **kw: Any) -> Starlette:
    env = os.environ if env is None else env
    kw.setdefault("timezone", settings.timezone)
    return SettingsWeb(settings.notify_dir, env, env.get("SETTINGS_WEB_PASSWORD") or "", **kw).app()


def serve(settings: Settings, env: Mapping[str, str] | None = None) -> int:
    import uvicorn

    env = os.environ if env is None else env
    problem = check_config(env)
    if problem:
        log(f"settings-serve: {problem}")
        return 1
    host, _, port = (env.get("SETTINGS_WEB_LISTEN") or DEFAULT_LISTEN).rpartition(":")
    app = create_app(settings, env)
    uvicorn.run(app, host=host.strip("[]"), port=int(port), log_level="warning", access_log=False,
                proxy_headers=False, server_header=False)
    return 0


__all__ = ["Auth", "SettingsWeb", "check_config", "create_app", "serve"]
