import os

import pytest

# Máy có HTTP(S)_PROXY thì test gọi MCP giả ở 127.0.0.1 không được đi qua proxy (proxy trả HTTP 400).
_LOCAL = ("127.0.0.1", "localhost", "::1")
for _name in ("NO_PROXY", "no_proxy"):
    _have = [h for h in os.environ.get(_name, "").split(",") if h.strip()]
    os.environ[_name] = ",".join(_have + [h for h in _LOCAL if h not in _have])


@pytest.fixture(autouse=True)
def no_real_env_file(monkeypatch):
    """Test không bao giờ nạp mcp/.env thật: Settings.from_env() gọi load_env(), và load_env() ghi biến vào os.environ
    cho cả phiên (MCP_OWNER, WALLET_OWNER thật làm hỏng test chạy sau, tuỳ thứ tự). Bỏ luôn biến chủ sở hữu."""
    from home_health import config
    monkeypatch.setattr(config, "load_env", lambda *a, **k: None)
    for name in ("MCP_OWNER", "WALLET_OWNER"):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture(autouse=True)
def no_real_homewallet(monkeypatch):
    """Test không bao giờ gọi Ví thật: bỏ token, xoá bộ nhớ đệm. Test nào cần thì bật MCP giả (tests/fake_wallet.serve)."""
    from home_health import homewallet
    monkeypatch.delenv("WALLET_MCP_TOKEN", raising=False)
    monkeypatch.setenv("WALLET_MCP_URL", "http://127.0.0.1:9/mcp")
    homewallet.clear_cache()
    yield
    homewallet.clear_cache()


@pytest.fixture(autouse=True)
def no_real_drafts(tmp_path, monkeypatch):
    """Test không bao giờ đọc / ghi thư mục bản nháp thật (mcp/drafts: phiếu sức khoẻ thật, đã mã hoá). Test nào cần
    thư mục riêng thì tự đặt lại importer.DRAFT_DIR — chạy sau fixture này nên đè được."""
    from home_health.vn_import import importer
    monkeypatch.setattr(importer, "DRAFT_DIR", tmp_path / "drafts-mac-dinh")
    yield
