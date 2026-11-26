"""While SUNI is down nothing answers on her port, so the pages say it
themselves: status.js polls /api/alive and shows a banner, sw.js keeps
offline.html for a page load that finds her down."""
import json
import pathlib
from datetime import datetime, timedelta, timezone

ROOT = pathlib.Path(__file__).resolve().parent.parent
WEB = ROOT / "suni/web"


def _anon(app):
    from fastapi.testclient import TestClient
    return TestClient(app, raise_server_exceptions=False)


def test_alive_is_public_and_says_no_more_than_restarting(app):
    with _anon(app) as c:
        r = c.get("/api/alive")
    assert r.status_code == 200
    assert set(r.json()) == {"ok", "restarting"}, "never the reason: the port is public"
    assert r.headers["cache-control"] == "no-store"


def test_the_three_files_are_served_without_login(app):
    with _anon(app) as c:
        for path, kind in (("/status.js", "javascript"), ("/sw.js", "javascript"),
                           ("/offline.html", "text/html")):
            r = c.get(path)
            assert r.status_code == 200, path
            assert kind in r.headers["content-type"], path
        assert c.get("/sw.js").headers.get("service-worker-allowed") == "/"


def test_every_page_with_the_add_on_script_also_has_the_banner():
    for page in ("chat", "face", "admin"):
        html = (WEB / f"{page}.html").read_text(encoding="utf-8")
        assert '<script src="/status.js" defer></script>' in html, page


def test_the_service_worker_only_answers_failed_page_loads():
    """A cached copy of SUNI after an update arrives as a bug report. The
    worker must leave every API call and asset to the network and step in only
    when a top-level page load cannot reach the server at all."""
    sw = (WEB / "sw.js").read_text(encoding="utf-8")
    assert "req.mode !== 'navigate'" in sw
    assert "fetch(req).catch(" in sw
    # the only thing ever put in the cache is the offline page
    assert sw.count("c.add(") == 1 and "addAll" not in sw and ".put(" not in sw


def test_the_offline_page_stands_alone():
    html = (WEB / "offline.html").read_text(encoding="utf-8")
    assert "http://" not in html and "https://" not in html
    assert "<link" not in html and "src=" not in html
    assert "A SUNI está a reiniciar" in html, "pt-PT, not just English"


def test_banner_never_reloads_the_page():
    """A half-typed message must survive a restart."""
    js = (WEB / "status.js").read_text(encoding="utf-8")
    assert "location.reload" not in js


def _runstate(tmp_path, monkeypatch, **extra):
    from suni import runstate
    p = tmp_path / "runstate.json"
    p.write_text(json.dumps({"status": "running", **extra}), encoding="utf-8")
    monkeypatch.setattr(runstate, "_PATH", p)
    return runstate


def test_no_marker_is_not_restarting(tmp_path, monkeypatch):
    assert _runstate(tmp_path, monkeypatch).planned_stop_pending() is False


def test_a_fresh_marker_is_restarting(tmp_path, monkeypatch):
    rs = _runstate(tmp_path, monkeypatch)
    rs.mark_planned_stop("test")
    assert rs.planned_stop_pending() is True


def test_a_stale_marker_is_a_stop_that_never_came(tmp_path, monkeypatch):
    old = (datetime.now(timezone.utc) - timedelta(minutes=10)).isoformat()
    rs = _runstate(tmp_path, monkeypatch, planned_stop_at=old)
    assert rs.planned_stop_pending() is False
