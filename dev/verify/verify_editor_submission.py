"""Submission lock must protect a draft that is already on its way to the Host."""
import asyncio
from contextlib import ExitStack
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from threading import Event, Thread
from urllib.parse import unquote, urlsplit

from playwright.async_api import async_playwright
import verify_installed as web
from verify_session_events import Model
from verify_editor_references import REWRITE_DRAFT, REWRITE_TEXT

ROOT = Path(__file__).resolve().parents[2]
PROPOSAL = '[data-composer-quill="proposal-action"]:visible'
UNDO = '[data-composer-quill="undo-action"]:visible'
CONFIG = """localStorage.setItem('dsh.composer-quill.config',
    JSON.stringify({nextEnabled:false, composeEnabled:true, mode:'manual', ignoreLimit:0}))"""


async def completion(route):
    payload = route.request.post_data_json
    if payload.get("mode") != "compose" or payload.get("draft") != REWRITE_DRAFT:
        await route.continue_()
        return
    frames = [
        ("start", {"mode": "full", "id": "editor-submit-rewrite"}),
        ("delta", {"text": REWRITE_TEXT}),
        ("final", {"text": REWRITE_TEXT, "mode": "full", "id": "editor-submit-rewrite"}),
        ("done", {"mode": "full"}),
    ]
    data = "".join(f"event: {name}\ndata: {json.dumps(body, ensure_ascii=False)}\n\n" for name, body in frames)
    await route.fulfill(content_type="text/event-stream", body=data)


async def snapshot(editor):
    return await editor.evaluate("""root => ({
        text: root.innerText,
        parts: [...root.querySelectorAll('[data-composer-chip],[data-composer-quote]')]
            .map(node => node.dataset.composerChip || 'quote'),
        editable: root.getAttribute('contenteditable'),
        active: document.activeElement === root || root.contains(document.activeElement),
    })""")


async def open_editor(browser, url, log, version, predict):
    context = await browser.new_context(locale="zh-CN", viewport={"width": 1250, "height": 880})
    page = await context.new_page()
    page.set_default_timeout(6000)
    await page.add_init_script(CONFIG)
    held = []
    release = asyncio.Event()
    posts = []

    async def hold_prompt(route):
        posts.append(route.request.post_data)
        held.append(route.request)
        await release.wait()
        await route.continue_()

    await page.route("**/api/session/prompt", hold_prompt)
    if predict:
        await page.route("**/composer-quill/predict", completion)
    try:
        await page.goto(url, wait_until="domcontentloaded", timeout=30000)
        await page.locator('[data-composer-quill="dock"]').wait_for(timeout=25000)
    finally:
        pass
    intro = page.get_by_role("dialog").get_by_role("button", name=re.compile(r"^(继续|Continue)$"))
    if await intro.is_visible():
        await intro.click()
    welcome = page.get_by_role("dialog").filter(has_text="API Key")
    close = welcome.get_by_role("button", name=re.compile(r"^(关闭|Close)$"))
    await page.add_locator_handler(close, lambda: close.click())
    for _ in range(40):
        builds = {row.get("build") for row in web.read_rows(log) if row.get("stage") in ("module", "apply", "dock")}
        if builds == {version}:
            break
        await page.wait_for_timeout(100)
    else:
        raise AssertionError(f"Loaded client builds {builds!r}; expected {version}")
    await page.wait_for_timeout(5000)
    editor = page.locator(web.EDITOR + ":visible").first
    return context, page, editor, held, posts, release


async def type_and_request_rewrite(page, editor):
    await editor.focus()
    await page.keyboard.press("Control+a")
    await page.keyboard.press("Backspace")
    await page.wait_for_function("() => !document.querySelector('[data-composer-input]').innerText.trim()")
    await page.keyboard.insert_text(REWRITE_DRAFT)
    await page.keyboard.press("Control+Shift+Space")
    await page.locator('[data-composer-quill="proposal-preview"]:visible').filter(has_text=REWRITE_TEXT).wait_for()
    await page.wait_for_timeout(180)


async def send_and_hold(page, held, posts):
    send = page.get_by_role("button", name="发送消息", exact=True).first
    await send.evaluate("button => button.click()")
    await page.wait_for_function("""() => {
        const editor = document.querySelector('[data-composer-input]')
        return editor && editor.getAttribute('contenteditable') === 'false'
    }""")
    for _ in range(40):
        if held:
            break
        await page.wait_for_timeout(50)
    assert len(held) == 1, f"expected one held prompt, got {len(held)}; posts={posts}"
    await page.wait_for_timeout(180)


async def release_and_wait(page, held, posts, release):
    assert len(held) == 1
    submitted = list(posts)
    release.set()
    await page.locator("p").filter(has_text="Fixture reply.").last.wait_for(timeout=15000)
    await page.wait_for_timeout(900)
    assert len(posts) == 1, f"expected exactly one submitted prompt, got {len(posts)}"
    return submitted


def exact_text_in_request(body, expected):
    assert isinstance(body, str) and body, type(body)
    try:
        parsed = json.loads(body)
        texts = []
        def walk(value):
            if isinstance(value, str):
                texts.append(value)
            elif isinstance(value, dict):
                for item in value.values():
                    walk(item)
            elif isinstance(value, list):
                for item in value:
                    walk(item)
        walk(parsed)
        return expected in texts
    except json.JSONDecodeError:
        return expected in body


async def scenarios(browser, url, log, version, server):
    failures = []

    def check(name, ok, detail=""):
        print("PASS" if ok else "FAIL", name, detail, flush=True)
        if not ok:
            failures.append((name, detail))

    # 1. A rewrite visible before sending: a pointer click must not alter the
    # submitted draft or claim an acceptance while the Host holds the send.
    context, page, editor, held, posts, release = await open_editor(browser, url, log, version, True)
    await type_and_request_rewrite(page, editor)
    rows = len(web.read_rows(log))
    await send_and_hold(page, held, posts)
    before_click = await snapshot(editor)
    controls_visible = await page.locator(PROPOSAL).count()
    if controls_visible:
        await page.locator(PROPOSAL).click()
        await page.wait_for_timeout(450)
    after_click = await snapshot(editor)
    stages = [row.get("stage") for row in web.read_rows(log)[rows:]]
    submitted = await release_and_wait(page, held, posts, release)
    after_release = await snapshot(editor)
    adopted = any(stage in ("adopted", "accepted", "undone") for stage in stages)
    check("pre-displayed-rewrite-pointer-locked",
          before_click["editable"] == "false" and after_click["text"] == REWRITE_DRAFT
          and not adopted and len(submitted) == 1 and exact_text_in_request(submitted[0], REWRITE_DRAFT)
          and not exact_text_in_request(submitted[0], REWRITE_TEXT) and after_release["text"].strip() == "",
          f"controls={controls_visible} before={before_click['text']!r} after={after_click['text']!r} "
          f"stages={stages} body={submitted[0][:220]!r} draftAfter={after_release['text']!r}")
    await context.close()

    # 2. Same pre-displayed rewrite, but exercise the natural case where the
    # read-only transition has already moved focus away before Tab is pressed.
    context, page, editor, held, posts, release = await open_editor(browser, url, log, version, True)
    await type_and_request_rewrite(page, editor)
    rows = len(web.read_rows(log))
    await send_and_hold(page, held, posts)
    before_tab = await snapshot(editor)
    controls_visible = await page.locator(PROPOSAL).count()
    await page.keyboard.press("Tab")
    await page.wait_for_timeout(450)
    after_tab = await snapshot(editor)
    stages = [row.get("stage") for row in web.read_rows(log)[rows:]]
    submitted = await release_and_wait(page, held, posts, release)
    after_release = await snapshot(editor)
    adopted = any(stage in ("adopted", "accepted", "undone", "tab-empty") for stage in stages)
    check("pre-displayed-rewrite-tab-locked",
          not before_tab["active"] and before_tab["editable"] == "false" and after_tab["text"] == REWRITE_DRAFT
          and not adopted and len(submitted) == 1 and exact_text_in_request(submitted[0], REWRITE_DRAFT)
          and after_release["text"].strip() == "",
          f"controls={controls_visible} active={before_tab['active']} after={after_tab['text']!r} "
          f"stages={stages} draftAfter={after_release['text']!r}")
    await context.close()

    # 3. Same pre-displayed rewrite, but give the read-only editor focus again in
    # the test before pressing Tab. This proves the plugin yields Tab even when
    # the editor still owns focus; the temporary tabIndex change is test-only.
    context, page, editor, held, posts, release = await open_editor(browser, url, log, version, True)
    await type_and_request_rewrite(page, editor)
    rows = len(web.read_rows(log))
    await send_and_hold(page, held, posts)
    await editor.evaluate("node => { node.tabIndex = -1; node.focus() }")
    before_tab = await snapshot(editor)
    assert before_tab["active"] and before_tab["editable"] == "false", before_tab
    controls_visible = await page.locator(PROPOSAL).count()
    await page.keyboard.press("Tab")
    await page.wait_for_timeout(450)
    after_tab = await snapshot(editor)
    stages = [row.get("stage") for row in web.read_rows(log)[rows:]]
    submitted = await release_and_wait(page, held, posts, release)
    after_release = await snapshot(editor)
    adopted = any(stage in ("adopted", "accepted", "undone", "tab-empty") for stage in stages)
    check("pre-displayed-rewrite-tab-focused-locked",
          before_tab["active"] and before_tab["editable"] == "false" and after_tab["text"] == REWRITE_DRAFT
          and not adopted and len(submitted) == 1 and exact_text_in_request(submitted[0], REWRITE_DRAFT)
          and not exact_text_in_request(submitted[0], REWRITE_TEXT) and after_release["text"].strip() == "",
          f"controls={controls_visible} active={before_tab['active']} editable={before_tab['editable']} "
          f"before={before_tab['text']!r} after={after_tab['text']!r} stages={stages} draftAfter={after_release['text']!r}")
    await context.close()

    # 4. Undo offered by an earlier acceptance must not rewrite the draft while
    # it is locked for sending.
    context, page, editor, held, posts, release = await open_editor(browser, url, log, version, True)
    await type_and_request_rewrite(page, editor)
    await page.keyboard.press("Tab")
    await page.locator(UNDO).wait_for()
    assert (await snapshot(editor))["text"] == REWRITE_TEXT
    rows = len(web.read_rows(log))
    await send_and_hold(page, held, posts)
    before_undo = await snapshot(editor)
    controls_visible = await page.locator(UNDO).count()
    if controls_visible:
        await page.locator(UNDO).click()
        await page.wait_for_timeout(450)
    after_undo = await snapshot(editor)
    stages = [row.get("stage") for row in web.read_rows(log)[rows:]]
    submitted = await release_and_wait(page, held, posts, release)
    after_release = await snapshot(editor)
    undone = any(stage in ("undone", "accepted", "adopted") for stage in stages)
    check("undo-disabled-while-sending",
          before_undo["editable"] == "false" and after_undo["text"] == REWRITE_TEXT and not undone
          and len(submitted) == 1 and exact_text_in_request(submitted[0], REWRITE_TEXT)
          and after_release["text"].strip() == "",
          f"controls={controls_visible} before={before_undo['text']!r} after={after_undo['text']!r} "
          f"stages={stages} draftAfter={after_release['text']!r}")
    await context.close()

    # 5. A rewrite arrives from the model only after sending locked the draft.
    server.gate.clear()
    calls_before = server.calls
    context, page, editor, held, posts, release = await open_editor(browser, url, log, version, False)
    await editor.focus()
    await page.keyboard.insert_text(REWRITE_DRAFT)
    await page.keyboard.press("Control+Shift+Space")
    for _ in range(80):
        if server.calls > calls_before:
            break
        await page.wait_for_timeout(100)
    assert server.calls > calls_before, "prediction never reached the local provider"
    rows = len(web.read_rows(log))
    await send_and_hold(page, held, posts)
    before_late = await snapshot(editor)
    server.gate.set()
    await page.wait_for_timeout(1100)
    late_controls = await page.locator(PROPOSAL).count()
    if late_controls:
        await page.locator(PROPOSAL).click(timeout=3000)
        await page.wait_for_timeout(450)
    after_late = await snapshot(editor)
    stages = [row.get("stage") for row in web.read_rows(log)[rows:]]
    submitted = await release_and_wait(page, held, posts, release)
    after_release = await snapshot(editor)
    adopted = any(stage in ("adopted", "accepted", "undone") for stage in stages)
    check("late-rewrite-during-sending-not-delivered",
          before_late["editable"] == "false" and late_controls == 0 and after_late["text"] == REWRITE_DRAFT
          and not adopted and len(submitted) == 1 and exact_text_in_request(submitted[0], REWRITE_DRAFT)
          and after_release["text"].strip() == "",
          f"controls={late_controls} before={before_late['text']!r} after={after_late['text']!r} "
          f"stages={stages} draftAfter={after_release['text']!r}")
    await context.close()
    server.gate.set()
    assert not failures, failures


async def run(browser_url, log, version, server):
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(executable_path=web.CHROME or None)
        try:
            await scenarios(browser, browser_url, log, version, server)
        finally:
            await browser.close()


def main():
    version = json.loads((ROOT / "package.json").read_text(encoding="utf8"))["version"]
    launcher = Path(os.environ.get("QUILL_TEST_DSH") or shutil.which("dsh.cmd") or shutil.which("dsh"))
    npm = Path(shutil.which("npm.cmd") or shutil.which("npm"))
    with ExitStack() as stack:
        root = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="quill-submission-")))
        server = stack.enter_context(ThreadingHTTPServer(("127.0.0.1", 0), Model))
        server.fail, server.calls, server.delay = False, 0, 0
        server.receipts = {}
        server.gate = Event()
        server.gate.set()
        Thread(target=server.serve_forever, daemon=True).start()
        stack.callback(server.shutdown)
        env = {k: v for k, v in os.environ.items() if not re.search("DSH_|DEEPSEEK|API_KEY|AUTH_TOKEN", k, re.I)}
        env.update(DSH_HOME=str(root), DEEPSEEK_API_KEY="test-only-not-a-key",
                   DEEPSEEK_BASE_URL=f"http://127.0.0.1:{server.server_port}/anthropic")
        subprocess.run(web.command(npm, "pack", "--silent", "--ignore-scripts", "--pack-destination", str(root)),
                       cwd=ROOT, check=True, timeout=60)
        web.install(launcher, root, env, str(next(root.glob("*.tgz"))), version)
        url, log = stack.enter_context(web.start_host(launcher, root, env, "editor"))
        asyncio.run(run(url, log, version, server))


if __name__ == "__main__":
    main()
