"""'hey SUNI': the public half is a listener that does nothing alone. The
model and /api/wakeword come from the private add-on; openWakeWord's models
are CC BY-NC-SA, so none may ever be committed here."""
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parent.parent
WAKE = ROOT / "suni/web/wake"


def _anon(app):
    from fastapi.testclient import TestClient
    return TestClient(app, raise_server_exceptions=False)


def test_the_three_listener_files_are_served_and_nothing_else(app):
    with _anon(app) as c:
        for name in ("wake.js", "wake-worklet.js", "wake-worker.js"):
            r = c.get(f"/wake/{name}")
            assert r.status_code == 200, name
            assert "javascript" in r.headers["content-type"], name
        assert c.get("/wake/server.py").status_code == 404
        assert c.get("/wake/..%2Fserver.py").status_code == 404


def test_public_code_never_serves_the_model_itself():
    for p in (ROOT / "suni").rglob("*.py"):
        assert "/api/wakeword" not in p.read_text(encoding="utf-8", errors="ignore"), p


def test_no_model_file_is_tracked():
    out = subprocess.run(["git", "ls-files", "*.onnx", "*.tflite"], cwd=ROOT,
                         capture_output=True, text=True, check=True).stdout
    assert out.strip() == "", out


def test_the_pages_with_a_mic_load_it_and_say_when_she_speaks():
    for page in ("face", "chat"):
        html = (ROOT / f"suni/web/{page}.html").read_text(encoding="utf-8")
        assert '<script src="/wake/wake.js" defer></script>' in html, page
        assert "window.suniWakeBusy" in html, page


def test_off_unless_switched_on_and_quiet_without_the_add_on():
    js = (WAKE / "wake.js").read_text(encoding="utf-8")
    assert "localStorage.getItem(KEY) === 'on'" in js, "off by default, per device"
    assert "if (!r.ok) return;" in js, "no add-on: no pill, no mic"
    # the start of listening comes after the config check, never before
    assert js.index("if (!r.ok) return;") < js.index("if (wanted()) start();")


def test_the_worker_sends_nothing_anywhere():
    """After the models load, the audio stays on the device."""
    w = (WAKE / "wake-worker.js").read_text(encoding="utf-8")
    assert "fetch(" not in w and "XMLHttpRequest" not in w and "WebSocket" not in w
    assert "onnxruntime-web@1.20.1" in w, "an exact version, never a floating one"
