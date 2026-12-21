"""Windows only: A/B/C editor guards in an isolated real Electron instance."""
from contextlib import ExitStack, contextmanager
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
from threading import Event, Thread

from playwright.sync_api import sync_playwright
import verify_installed as web
from verify_session_events import Model
from verify_editor_references import REWRITE_DRAFT, REWRITE_TEXT

ROOT = Path(__file__).resolve().parents[2]
PROPOSAL = '[data-composer-quill="proposal-action"]:visible'
UNDO = '[data-composer-quill="undo-action"]:visible'
TAIL = web.TAIL
CONFIG = """localStorage.setItem('dsh.composer-quill.config',
    JSON.stringify({nextEnabled:false, composeEnabled:true, mode:'manual', ignoreLimit:0}))"""

WRAP = r"""(candidates) => {
    const nativeFetch = window.fetch.bind(window)
    const state = window.__desktopQuill = {
        predict: 'append', hold: !candidates, held: [], released: [], nativeFetch,
    }
    const enc = new TextEncoder()
    window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : String(input?.url || '')
        if (url.endsWith('/composer-quill/predict')) {
            const body = JSON.parse(init.body)
            if (body.mode === 'next' && candidates) {
                return new Response(JSON.stringify({candidates}), {headers:{'Content-Type':'application/json'}})
            }
            if (body.mode === 'compose' && (state.predict === 'append' || state.predict === 'rewrite')) {
                const full = state.predict === 'rewrite'
                const id = 'desktop-' + (++state.seq || (state.seq = 1))
                const text = full ? '__REWRITE_TEXT__' : body.draft + '__TAIL__'
                const frames = full
                    ? [['start', {mode:'full', id}], ['delta', {text}], ['final', {text, mode:'full', id}], ['done', {mode:'full'}]]
                    : [['start', {mode:'append', id}], ['delta', {text:'__TAIL__'}], ['final', {text, mode:'append', id}], ['done', {mode:'append'}]]
                return new Response(frames.map(([event, data]) =>
                    'event: ' + event + '\n' + 'data: ' + JSON.stringify(data) + '\n\n').join(''),
                    {headers:{'Content-Type':'text/event-stream'}})
            }
        }
        if (state.hold && url.includes('api/session/prompt')) {
            const body = typeof init?.body === 'string' ? init.body : ''
            return new Promise((resolve, reject) => state.held.push({input, init, body, resolve, reject}))
        }
        return nativeFetch(input, init)
    }
    window.__releasePrompts = async () => {
        const held = state.held.splice(0)
        for (const entry of held) {
            state.released.push({body: entry.body})
            const response = await state.nativeFetch(entry.input, entry.init)
            entry.resolve(response)
        }
        return held.length
    }
}""".replace("__REWRITE_TEXT__", REWRITE_TEXT).replace("__TAIL__", TAIL)


def stop(proc):
    if proc.poll() is None:
        subprocess.run(["taskkill.exe", "/PID", str(proc.pid), "/T", "/F"],
                       capture_output=True, timeout=15)
        proc.wait(timeout=12)


@contextmanager
def desktop(pw, package, *, config=CONFIG, candidates=None):
    # npm may prepend a standalone CLI shim. Install and boot from the same desktop bundle.
    for entry in os.get_exec_path():
        launcher = Path(entry.strip('"')) / "dsh.cmd"
        if not launcher.is_absolute() or not launcher.is_file() or len(launcher.parents) < 5:
            continue
        exe = launcher.parents[4] / "DeepSeek Harness.exe"
        if exe.is_file():
            break
    else:
        raise RuntimeError("Add the desktop resources/runtime/cli/bin directory to PATH")
    print("Isolated Desktop:", exe)
    with tempfile.TemporaryDirectory(prefix="quill-desktop-controls-", ignore_cleanup_errors=True) as td, \
            ThreadingHTTPServer(("127.0.0.1", 0), Model) as server, ExitStack() as cleanup:
        root = Path(td).resolve()
        server.fail = False
        server.receipts = {}
        server.calls = 0
        server.delay = 0
        server.gate = Event()
        server.gate.set()
        Thread(target=server.serve_forever, daemon=True).start()
        cleanup.callback(server.shutdown)
        env = {k: v for k, v in os.environ.items() if not re.search("DSH_|DEEPSEEK|API_KEY|AUTH_TOKEN", k, re.I)}
        env.pop("ELECTRON_RUN_AS_NODE", None)
        base = f"http://127.0.0.1:{server.server_port}"
        env.update(DSH_HOME=str(root), DEEPSEEK_API_KEY="test-only-not-a-key",
                   DEEPSEEK_BASE_URL=base + "/anthropic", DSH_COMPOSER_QUILL_STATE_DIR=str(root))
        profile = root / "electron"
        args = [str(exe), f"--user-data-dir={profile}", "--remote-debugging-port=0",
                "--remote-debugging-address=127.0.0.1"]
        init_log = root / "init.log"
        with init_log.open("wb") as init_out:
            init = subprocess.Popen(args, cwd=root, env=env, stdout=init_out, stderr=subprocess.STDOUT)
            try:
                for _ in range(100):
                    if init.poll() is not None:
                        raise RuntimeError("profile instance exited: " + init_log.read_text(encoding="utf-8", errors="replace")[-2000:])
                    if (root / "profiles/desktop/package.json").exists():
                        break
                    time.sleep(0.25)
                assert (root / "profiles/desktop/package.json").exists(), init_log.read_text(encoding="utf-8", errors="replace")[-2000:]
                time.sleep(3)
            finally:
                stop(init)
        (profile / "DevToolsActivePort").unlink(missing_ok=True)
        subprocess.run(web.command(launcher, "plugin", "--profile", "desktop", "add", "--save-exact", str(package)),
                       cwd=root, env=env, check=True, timeout=180)
        log = cleanup.enter_context((root / "desktop.log").open("wb"))
        proc = subprocess.Popen(args, env=env, cwd=root, stdout=log, stderr=subprocess.STDOUT)
        cleanup.callback(stop, proc)
        port_file = profile / "DevToolsActivePort"
        for _ in range(120):
            if proc.poll() is not None:
                raise RuntimeError("isolated Desktop instance exited")
            if port_file.exists():
                break
            time.sleep(0.2)
        port = int(port_file.read_text().splitlines()[0])
        browser = pw.chromium.connect_over_cdp(f"http://127.0.0.1:{port}")
        context = browser.contexts[0]
        pages = []
        for _ in range(80):
            pages = [p for p in context.pages if not p.is_closed() and p.url.startswith("dsh-app:")]
            if pages:
                break
            time.sleep(0.3)
        assert pages, "isolated desktop renderer not found"
        page = pages[0]
        page.set_default_timeout(7000)
        page.wait_for_timeout(4000)
        for name in ("继续", "Continue"):
            intro = page.get_by_role("dialog").get_by_role("button", name=name, exact=True)
            if intro.count() and intro.first.is_visible():
                intro.first.click()
                page.wait_for_timeout(400)
        page.add_init_script(config)
        page.reload(wait_until="domcontentloaded")
        page.locator('[data-composer-quill="dock"]').wait_for(timeout=25000)
        page.wait_for_timeout(4500)
        page.evaluate(WRAP, candidates)
        yield page, server, root, proc.pid


def snap(editor):
    return editor.evaluate("""root => {
        const selection = window.getSelection()
        return {
            text: root.innerText,
            editable: root.getAttribute('contenteditable'),
            selection: selection && selection.rangeCount ? selection.getRangeAt(0).toString() : '',
            chips: root.querySelectorAll('[data-composer-chip],[data-composer-quote]').length,
        }
    }""")


def reset(page, editor, draft):
    editor.focus()
    page.keyboard.press("Control+a")
    page.keyboard.press("Backspace")
    page.wait_for_function("() => !document.querySelector('[data-composer-input]').innerText.trim()")
    if draft:
        page.keyboard.insert_text(draft)
    page.wait_for_timeout(200)


def request(page, expected):
    page.keyboard.press("Control+Shift+Space")
    page.locator('[data-composer-quill="proposal-preview"]:visible').filter(has_text=expected).wait_for(timeout=7000)


def send_hold(page, editor):
    page.evaluate("() => { window.__desktopQuill.released = [] }")
    page.get_by_role("button", name="发送消息", exact=True).first.click()
    try:
        page.wait_for_function("""() => {
            const editor = document.querySelector('[data-composer-input]')
            return editor && editor.getAttribute('contenteditable') === 'false'
                && window.__desktopQuill.held.length === 1
        }""")
    except Exception:
        print("DEBUG desktop send", page.evaluate("""() => {
            const editor = document.querySelector('[data-composer-input]')
            return { held: window.__desktopQuill.held.length, editable: editor?.getAttribute('contenteditable'),
                text: editor?.innerText, popups: [...document.querySelectorAll('[role=listbox]')]
                    .filter(n => n.getClientRects().length > 0).map(n => n.innerText.slice(0, 80)),
                transport: window.__DSH_TRANSPORT__ ? Object.keys(window.__DSH_TRANSPORT__) : null,
                transportTypes: window.__DSH_TRANSPORT__ ? Object.fromEntries(Object.entries(window.__DSH_TRANSPORT__).map(([k,v]) => [k, typeof v])) : null }
        }"""), flush=True)
        raise


def release(page):
    assert page.evaluate("() => window.__releasePrompts()") == 1
    page.locator("p").filter(has_text="Fixture reply.").last.wait_for(timeout=15000)
    page.wait_for_timeout(1000)
    data = page.evaluate("() => ({held: window.__desktopQuill.held.length, released: window.__desktopQuill.released})")
    assert data["held"] == 0 and len(data["released"]) == 1, data
    return data["released"][0]["body"]


def exact_in_body(body, text):
    assert isinstance(body, str) and body, type(body)
    try:
        value = json.loads(body)
        strings = []
        def walk(node):
            if isinstance(node, str):
                strings.append(node)
            elif isinstance(node, dict):
                for item in node.values():
                    walk(item)
            elif isinstance(node, list):
                for item in node:
                    walk(item)
        walk(value)
        return text in strings
    except json.JSONDecodeError:
        return text in body


def pack(directory):
    npm = Path(shutil.which("npm.cmd") or shutil.which("npm"))
    subprocess.run(web.command(npm, "pack", "--silent", "--ignore-scripts", "--pack-destination", str(directory)),
                   cwd=ROOT, check=True, timeout=60)
    return next(directory.glob("*.tgz"))


def main():
    failures = []
    def check(name, ok, detail=""):
        print("PASS" if ok else "FAIL", "desktop", name, detail, flush=True)
        if not ok:
            failures.append((name, detail))

    with sync_playwright() as pw, tempfile.TemporaryDirectory(prefix="quill-desktop-pack-") as packdir:
        archive = pack(Path(packdir).resolve())
        with desktop(pw, archive) as (page, server, root, _):
            editor = page.locator(web.EDITOR + ":visible").first
            log = root / "composer-quill.log"

            # A. Plain-draft selection blocks Tab, keeps the suggestion, then collapses and accepts.
            reset(page, editor, "请检查这份报告内容")
            request(page, TAIL)
            page.keyboard.press("Shift+ArrowLeft")
            page.keyboard.press("Shift+ArrowLeft")
            before = snap(editor)
            rows = len(web.read_rows(log))
            page.keyboard.press("Tab")
            page.wait_for_timeout(550)
            after = snap(editor)
            stages = [r.get("stage") for r in web.read_rows(log)[rows:]]
            check("selection-tab-blocked", before["selection"] == "内容" and after == before
                  and not any(x in ("adopted", "accepted", "tab-empty") for x in stages), f"{before} -> {after} {stages}")
            editor.focus()
            page.keyboard.press("ArrowRight")
            page.wait_for_timeout(250)
            collapsed = snap(editor)
            page.keyboard.press("Tab")
            page.locator(UNDO).wait_for()
            accepted = snap(editor)
            page.keyboard.press("Control+z")
            page.wait_for_timeout(350)
            restored = snap(editor)
            check("selection-collapse-accept-undo", collapsed["selection"] == "" and accepted["text"] == "请检查这份报告内容" + TAIL
                  and restored["text"] == "请检查这份报告内容", f"{collapsed} -> {accepted} -> {restored}")

            # B. /mod owns Tab while a plugin suggestion is visible.
            reset(page, editor, "/mod")
            page.locator("[data-trigger-menu]:visible").wait_for()
            page.locator('[data-trigger-menu] [role="option"][aria-selected="true"]').filter(has_text="model").wait_for()
            request(page, TAIL)
            rows = len(web.read_rows(log))
            page.keyboard.press("Tab")
            page.wait_for_timeout(1000)
            after = snap(editor)
            stages = [r.get("stage") for r in web.read_rows(log)[rows:]]
            popup = page.evaluate("""() => [...document.querySelectorAll('[role="listbox"]')]
                .some(n => n.getClientRects().length > 0 && !n.closest('[data-trigger-menu]'))""")
            check("slash-tab-native-model-list", after["text"] == "/mod" and popup
                  and not any(x in ("adopted", "accepted", "tab-empty") for x in stages), f"{after} popup={popup} {stages}")
            # Reload clears the native model picker and installs a fresh fetch
            # wrapper before app modules capture their transport, for the
            # submission-lock scenarios.
            page.add_init_script("(" + WRAP + ")()")
            page.reload(wait_until="domcontentloaded")
            page.locator('[data-composer-quill="dock"]').wait_for(timeout=25000)
            page.wait_for_timeout(3500)
            editor = page.locator(web.EDITOR + ":visible").first

            # C1. A rewrite visible before sending is withdrawn and cannot alter the held submission.
            page.evaluate("() => { window.__desktopQuill.predict = 'rewrite' }")
            reset(page, editor, REWRITE_DRAFT)
            request(page, REWRITE_TEXT)
            rows = len(web.read_rows(log))
            send_hold(page, editor)
            before = snap(editor)
            controls = page.locator(PROPOSAL).count()
            if controls:
                page.locator(PROPOSAL).click()
                page.wait_for_timeout(450)
            after = snap(editor)
            stages = [r.get("stage") for r in web.read_rows(log)[rows:]]
            body = release(page)
            draft_after = snap(editor)["text"].strip()
            check("sending-pointer-protected", before["editable"] == "false" and after["text"] == REWRITE_DRAFT
                  and controls == 0 and not any(x in ("adopted", "accepted", "undone") for x in stages)
                  and exact_in_body(body, REWRITE_DRAFT) and not exact_in_body(body, REWRITE_TEXT)
                  and draft_after == "", f"controls={controls} {before} -> {after} {stages} draftAfter={draft_after!r}")

            # C2. Undo offered before send is withdrawn and cannot roll back the held submission.
            reset(page, editor, REWRITE_DRAFT)
            request(page, REWRITE_TEXT)
            page.keyboard.press("Tab")
            page.locator(UNDO).wait_for()
            assert snap(editor)["text"] == REWRITE_TEXT
            rows = len(web.read_rows(log))
            send_hold(page, editor)
            before = snap(editor)
            controls = page.locator(UNDO).count()
            if controls:
                page.locator(UNDO).click()
                page.wait_for_timeout(450)
            after = snap(editor)
            stages = [r.get("stage") for r in web.read_rows(log)[rows:]]
            body = release(page)
            draft_after = snap(editor)["text"].strip()
            check("sending-undo-protected", before["editable"] == "false" and after["text"] == REWRITE_TEXT
                  and controls == 0 and not any(x in ("undone", "accepted", "adopted") for x in stages)
                  and exact_in_body(body, REWRITE_TEXT) and draft_after == "",
                  f"controls={controls} {before} -> {after} {stages} draftAfter={draft_after!r}")

            # C3. Rewrite arriving after the send is locked is not delivered.
            page.evaluate("() => { window.__desktopQuill.predict = 'passthrough' }")
            server.gate.clear()
            calls = server.calls
            reset(page, editor, REWRITE_DRAFT)
            page.keyboard.press("Control+Shift+Space")
            for _ in range(80):
                if server.calls > calls:
                    break
                page.wait_for_timeout(100)
            assert server.calls > calls, "prediction did not reach local fake provider"
            rows = len(web.read_rows(log))
            send_hold(page, editor)
            before = snap(editor)
            server.gate.set()
            page.wait_for_timeout(1200)
            controls = page.locator(PROPOSAL).count()
            after = snap(editor)
            stages = [r.get("stage") for r in web.read_rows(log)[rows:]]
            body = release(page)
            draft_after = snap(editor)["text"].strip()
            check("late-rewrite-not-delivered", before["editable"] == "false" and after["text"] == REWRITE_DRAFT
                  and controls == 0 and not any(x in ("adopted", "accepted", "undone") for x in stages)
                  and exact_in_body(body, REWRITE_DRAFT) and draft_after == "",
                  f"controls={controls} {before} -> {after} {stages} draftAfter={draft_after!r}")

        assert not failures, failures


if __name__ == "__main__":
    main()
