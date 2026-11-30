"""stt_backend "whisper" with no URL took the microphone over and failed every
recording ("I could not transcribe that"). /api/config now says which path is
actually usable, and the pages follow that rather than the raw setting."""
import pathlib

import pytest

ROOT = pathlib.Path(__file__).resolve().parent.parent


@pytest.mark.parametrize("backend,url,expected", [
    ("whisper", "", "browser"),
    ("browser", "", "browser"),
    ("whisper", "http://whisper.invalid/v1", "whisper"),
])
def test_effective_backend(client, admin_headers, monkeypatch, backend, url, expected):
    from suni import config as suni_config
    real = suni_config.get
    over = {"stt_backend": backend, "stt_base_url": url}
    monkeypatch.setattr(suni_config, "get", lambda k, d=None: over.get(k, real(k, d)))
    r = client.get("/api/config", headers=admin_headers)
    assert r.status_code == 200
    assert r.json()["stt_effective"] == expected


def test_pages_follow_the_effective_backend():
    face = (ROOT / "suni/web/face.html").read_text(encoding="utf-8")
    chat = (ROOT / "suni/web/chat.html").read_text(encoding="utf-8")
    assert "cfg.stt_effective ||" in face
    assert "_globalConfig.stt_effective ||" in chat


def test_click_and_wake_recordings_stop_on_silence():
    face = (ROOT / "suni/web/face.html").read_text(encoding="utf-8")
    chat = (ROOT / "suni/web/chat.html").read_text(encoding="utf-8")
    for html in (face, chat):
        assert "function _sttVad(" in html
    assert "_sttStart(true)" in face, "the click (and the wake word, which clicks) auto-stops"


def test_admin_offers_the_local_backend():
    admin = (ROOT / "suni/web/admin.html").read_text(encoding="utf-8")
    assert '<option value="local"' in admin
