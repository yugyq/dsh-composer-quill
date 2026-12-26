"""Update an isolated DSH profile, then smoke-test the actual web composer."""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import tempfile
import time
from urllib.parse import unquote, urlsplit

from playwright.sync_api import sync_playwright

from verify_daily import CHROME


DOCK = '[data-composer-quill="dock"]'
EDITOR = '[data-composer-input]'
FRAME = '[data-composer-quill="dock-frame"]'
DRAFT = "帮我整理这段构建日志，先标出失败的步骤，再列出"
TAIL = "需要修复的具体报错和依赖版本。"


def command(launcher, *args):
    arguments = [str(launcher), *args]
    if os.name == "nt" and launcher.suffix.lower() in (".cmd", ".bat"):
        if any(any(char in arg for char in '"%\r\n') for arg in arguments):
            raise ValueError("A batch launcher path must not contain quotes, percent signs or line breaks")
        quoted = " ".join(f'"{arg}"' for arg in arguments)
        shell = subprocess.list2cmdline([os.environ.get("COMSPEC", "cmd.exe")])
        return f'{shell} /d /v:off /s /c "{quoted}"'
    return arguments


def read_rows(path):
    if not path.exists():
        return []
    rows = []
    for line in path.read_text(encoding="utf-8-sig", errors="replace").splitlines():
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return rows


def install(launcher, root, environment, source, version):
    subprocess.run(command(launcher, "plugin", "--profile", "web", "add", "--save-exact", source),
                   cwd=root, env=environment, check=True, timeout=180)
    manifest = root / "profiles" / "web" / "node_modules" / "dsh-composer-quill" / "package.json"
    assert json.loads(manifest.read_text(encoding="utf-8"))["version"] == version


@contextmanager
def start_host(launcher, root, environment, stage):
    state = root / stage
    state.mkdir()
    env = {**environment, "DSH_COMPOSER_QUILL_STATE_DIR": str(state)}
    output = state / "host.log"
    creation_flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    with output.open("wb") as stdout:
        process = subprocess.Popen(command(launcher, "--profile", "web", "--port", "0", "--no-open"),
                                   cwd=root, env=env, stdout=stdout, stderr=subprocess.STDOUT,
                                   creationflags=creation_flags, start_new_session=os.name != "nt")
        try:
            for _ in range(160):
                if process.poll() is not None:
                    raise RuntimeError(f"DSH exited during {stage} startup with code {process.returncode}")
                match = re.search(r"dsh web: (http://127\.0\.0\.1:\d+/\?\S+)",
                                  output.read_text(encoding="utf-8", errors="replace"))
                if match:
                    yield match[1], state / "composer-quill.log"
                    break
                time.sleep(0.25)
            else:
                raise TimeoutError(f"DSH did not start its local web interface during {stage}")
        finally:
            if process.poll() is None:
                if os.name == "nt":
                    subprocess.run(["taskkill.exe", "/PID", str(process.pid), "/T", "/F"],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
                else:
                    os.killpg(process.pid, signal.SIGTERM)
                try:
                    process.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=10)


def open_composer(page, url, log, version, check_module=False):
    module_responses = []
    origin = urlsplit(url).netloc

    def note_module(response):
        target = urlsplit(response.url)
        asset = "dsh-composer-quill/client.js"
        direct = unquote(target.path) == f"/plugins/{asset}"
        combo = target.path == "/plugins/" and target.query.startswith("?") and (
            asset in [unquote(item) for item in target.query[1:].split("&", 1)[0].split(",")]
        )
        if target.netloc == origin and (direct or combo):
            module_responses.append(response.status)

    if check_module:
        page.on("response", note_module)
    try:
        page.goto(url, wait_until="domcontentloaded", timeout=30000)
        page.locator(DOCK).wait_for(timeout=25000)
    finally:
        if check_module:
            page.remove_listener("response", note_module)
    if check_module and not any(status in (200, 304) for status in module_responses):
        raise AssertionError(f"No successful Quill module response for {version}: {module_responses}")
    intro = page.get_by_role("dialog").get_by_role("button", name=re.compile(r"^(继续|Continue)$"))
    if intro.is_visible():
        intro.click()
    # Fresh Web profiles may offer sign-in after the preview notice. Dismiss
    # only that optional prompt, even if it appears after the dock has mounted.
    welcome = page.get_by_role("dialog").filter(has_text="API Key")
    close = welcome.get_by_role("button", name=re.compile(r"^(关闭|Close)$"))
    page.add_locator_handler(close, lambda: close.click())
    for _ in range(30):
        builds = {row.get("build") for row in read_rows(log) if row.get("stage") in ("module", "apply", "dock")}
        if builds == {version}:
            if check_module:
                print(f"PASS: {version} module responded, composer mounted and client build matched", flush=True)
            return
        page.wait_for_timeout(100)
    raise AssertionError(f"Loaded client builds {builds!r}; expected {version}")


def mock_completion(route):
    payload = route.request.post_data_json
    if payload.get("mode") != "compose":
        route.continue_()
        return
    frames = [
        ("start", {"mode": "append", "id": "installed-smoke"}),
        ("delta", {"text": TAIL}),
        ("final", {"text": payload["draft"] + TAIL, "mode": "append", "id": "installed-smoke"}),
        ("done", {"mode": "append"}),
    ]
    data = "".join(f"event: {name}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n" for name, payload in frames)
    route.fulfill(content_type="text/event-stream", body=data)


def smoke_after_restart(page, log, live_model):
    # DSH can reload the entire module graph during first-use startup. We saw
    # a second module/apply/dock sequence 4.9 s after the first. Establish a
    # stable baseline before opening the test session, never during the checks.
    for _ in range(3):
        dock = page.locator(DOCK).element_handle(timeout=5000)
        page.wait_for_timeout(6000)
        if dock.evaluate("el => el.isConnected"):
            break
    else:
        raise AssertionError("DSH kept remounting Quill during startup")

    # Track frame identity in every DOM transition, including nodes that appear
    # and disappear between a pair of screenshots.
    page.evaluate("""() => {
        const frames = new WeakMap();
        const states = [];
        const record = () => {
            const dock = document.querySelector('[data-composer-quill="dock"]');
            const frame = dock?.querySelector('[data-composer-quill="dock-frame"]');
            if (frame && !frames.has(frame)) frames.set(frame, states.length + 1);
            const kind = ['pending', 'suggestion', 'undo', 'error', 'empty'].find(
                kind => dock?.querySelector('[data-composer-quill="dock-' + kind + '"]')
            ) || 'idle';
            const id = frames.get(frame) || 0;
            const previous = states.at(-1);
            if (!previous || previous.kind !== kind || previous.frame !== id) states.push({kind, frame:id});
        };
        // React can reuse the suggestion button and both spans for Undo.
        // The status attribute then changes without any childList mutation.
        new MutationObserver(record).observe(document.body, {
            childList:true, subtree:true, attributes:true, attributeFilter:['data-composer-quill']
        });
        window.quillSmokeStates = states;
        record();
    }""")
    page.get_by_role("button", name=re.compile(r"^(新建会话|New session|New chat)$")).first.click()
    editor = page.locator(f"{EDITOR}:visible").first
    editor.wait_for()
    page.wait_for_timeout(1500)
    assert editor.inner_text() == ""
    persistent_header = any(row.get("stage") == "apply" and "persistent" in (row.get("detail") or "")
                            for row in read_rows(log))
    if persistent_header:
        blank_frame = page.locator(f"{FRAME}:visible").element_handle(timeout=3000)
        assert page.locator('[data-composer-quill="dock-idle"]:visible').inner_text().strip()
        card = page.locator('[data-composer-card]:visible').first
        y = card.bounding_box()["y"]
        compose_requests = []

        def note_compose(request):
            if request.url.endswith("/composer-quill/predict") and request.method == "POST":
                if request.post_data_json.get("mode") == "compose":
                    compose_requests.append(request)

        page.on("request", note_compose)
        editor.focus()
        cdp = page.context.new_cdp_session(page)
        try:
            cdp.send("Input.imeSetComposition", {"text": "a", "selectionStart": 1, "selectionEnd": 1})
            page.wait_for_timeout(850)
            assert editor.inner_text().replace("\u200b", "") == "a"
            assert not compose_requests, "Preedit text triggered completion"
            assert blank_frame.evaluate("el => el.isConnected") and abs(card.bounding_box()["y"] - y) <= 1
            cdp.send("Input.insertText", {"text": "构建日志"})
            editor_node = editor.element_handle()
            page.wait_for_function("el => el.textContent.replace(/\u200b/g, '') === '构建日志'",
                                   arg=editor_node, timeout=3000)
            assert blank_frame.evaluate("el => el.isConnected")
            page.keyboard.press("Control+a")
            page.keyboard.press("Backspace")
            page.wait_for_function("el => el.textContent.replace(/\u200b/g, '').trim() === ''",
                                   arg=editor_node, timeout=3000)
        finally:
            cdp.detach()
            page.remove_listener("request", note_compose)
        print("PASS: Chromium IME preedit kept the header still and sent no completion request", flush=True)
        first_state = page.evaluate("window.quillSmokeStates.length - 1")
    else:
        assert page.evaluate("window.quillSmokeStates.every(state => state.kind === 'idle' && state.frame === 0)")
        first_state = 0
    print("PASS: opening a blank session left the composer idle", flush=True)

    if not live_model:
        page.route("**/composer-quill/predict", mock_completion)
    editor.focus()
    for char in DRAFT:
        page.keyboard.insert_text(char)
        page.wait_for_timeout(35)
    preview = page.locator('[data-composer-quill="proposal-preview"]:visible')
    preview.wait_for(timeout=25000)
    frame = page.locator(f"{FRAME}:visible").element_handle()
    card = page.locator('[data-composer-card]:visible').first
    y = card.bounding_box()["y"]
    page.keyboard.press("Tab")
    undo = page.locator('[data-composer-quill="dock-undo"]:visible')
    undo.wait_for(timeout=4000)
    accepted = editor.inner_text()
    assert accepted != DRAFT and (live_model or accepted == DRAFT + TAIL), "Tab did not apply the completion"
    if undo.locator('[data-composer-quill="undo-action"]').count():
        for _ in range(30):
            if any(row.get("stage") == "adopted" and row.get("via") == "shortcut" for row in read_rows(log)):
                break
            page.wait_for_timeout(100)
        else:
            raise AssertionError("The host did not record Tab as shortcut adoption")
    assert frame.evaluate("el => el.isConnected"), "Tab replaced the visible suggestion header"
    after_y = card.bounding_box()["y"]
    assert abs(after_y - y) <= 1, f"Composer moved {after_y - y:+.1f} CSS px after Tab ({y:.1f} → {after_y:.1f})"
    transitions = page.evaluate("index => window.quillSmokeStates.slice(index)", first_state)
    if persistent_header:
        assert blank_frame.evaluate("el => el.isConnected"), "The original idle header was detached during completion"
    active = transitions[next(i for i, state in enumerate(transitions) if state["frame"]):]
    assert all(state["frame"] == active[0]["frame"] for state in active), transitions
    assert [state["kind"] for state in active][-2:] == ["suggestion", "undo"], transitions
    print(f"PASS: completion and Tab used the same header ({' → '.join(state['kind'] for state in active)})", flush=True)

    # Released versions before the pointer-target change still use the last
    # span in the row for the visible Undo text.
    undo.locator("span").last.click()
    page.wait_for_function("(draft) => document.querySelector('[data-composer-input]').textContent === draft",
                           arg=DRAFT, timeout=4000)
    print("PASS: Undo restored the original draft", flush=True)
    if live_model:
        models = sorted({row["model"] for row in read_rows(log) if row.get("event") == "usage-call" and row.get("model")})
        assert models, "No real model usage was recorded"
        print(f"Live models: {', '.join(models)}", flush=True)
    else:
        print("Completion used a controlled SSE response; DSH startup and UI were live.", flush=True)


def exact_version(version):
    return re.fullmatch(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?", version) is not None


def verify_upgrade(launcher, prior, target, archive=None, live_model=False, check_module=False):
    with tempfile.TemporaryDirectory(prefix="quill-installed-", ignore_cleanup_errors=True) as temp, sync_playwright() as p:
        root = Path(temp).resolve()
        environment = {**os.environ, "DSH_HOME": str(root), "DSH_COMPOSER_QUILL_NO_CACHE": "1",
                       "npm_config_registry": "https://registry.npmjs.org"}
        environment.pop("DSH_PROFILE_DIR", None)
        candidate = f"dsh-composer-quill@{target}"
        if archive is not None:
            local_package = root / "candidate.tgz"
            shutil.copyfile(archive, local_package)
            candidate = str(local_package)
        browser = p.chromium.launch(headless=True, executable_path=CHROME or None)
        if prior is not None:
            install(launcher, root, environment, f"dsh-composer-quill@{prior}", prior)
            with start_host(launcher, root, environment, "before") as (url, log):
                page = browser.new_page(viewport={"width": 1440, "height": 1000}, locale="zh-CN")
                open_composer(page, url, log, prior, check_module)
                page.close()
        install(launcher, root, environment, candidate, target)
        with start_host(launcher, root, environment, "after") as (url, log):
            page = browser.new_page(viewport={"width": 1440, "height": 1000}, locale="zh-CN")
            open_composer(page, url, log, target, check_module)
            if prior is None:
                print(f"PASS: fresh install loaded {target}", flush=True)
            else:
                print(f"PASS: DSH restarted and loaded {prior} → {target}", flush=True)
            smoke_after_restart(page, log, live_model)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dsh", type=Path, default=shutil.which("dsh"), help="Path to the DSH launcher (default: dsh on PATH)")
    parser.add_argument("--from", dest="prior", help="Previous npm version; omit to test a fresh candidate install")
    parser.add_argument("--to", dest="target", required=True, help="Expected updated version")
    parser.add_argument("--package", type=Path, help="Optional local npm archive for the updated version")
    parser.add_argument("--live-model", action="store_true", help="Use the configured model and record real model usage")
    args = parser.parse_args()
    if args.dsh is None:
        parser.error("DSH launcher not found on PATH; pass --dsh")
    if not exact_version(args.target) or (args.prior is not None and not exact_version(args.prior)):
        parser.error("Use exact package versions")
    launcher = args.dsh.resolve(strict=True)
    archive = args.package.resolve(strict=True) if args.package else None
    verify_upgrade(launcher, args.prior, args.target, archive, args.live_model)


if __name__ == "__main__":
    main()
