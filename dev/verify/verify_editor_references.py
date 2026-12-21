"""Exercise native DSH file and quote chips in an isolated Web profile."""
from contextlib import ExitStack
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from threading import Thread

import verify_installed as web
from verify_session_events import Model

ROOT = Path(__file__).resolve().parents[2]
FILE = "quill-fixture.md"
UNDO = '[data-composer-quill="undo-action"]:visible'
PROPOSAL = '[data-composer-quill="proposal-action"]:visible'
REWRITE_DRAFT = "请检查这份报告内容吧"
REWRITE_TEXT = "请检查这份报告的内容。"


def file_candidates(route):
    # Exercise the real @ menu without depending on the user's workspace.
    route.fulfill(json={"type": "server-response", "rpcId": route.request.post_data_json["rpcId"],
                        "result": {"ok": True, "value": [
                            {"path": FILE, "kind": "file"}, {"path": "quill-second.md", "kind": "file"},
                        ]}})


def quote_reply(page):
    reply = page.locator("p").filter(has_text="Fixture reply.").last
    box = reply.bounding_box()
    page.mouse.move(box["x"] + 1, box["y"] + 9)
    page.mouse.down()
    page.mouse.move(box["x"] + 76, box["y"] + 9, steps=8)
    page.mouse.up()
    page.get_by_role("button", name="引用文本", exact=True).click()


def snapshot(editor):
    # Check type, order, position and label. Plain text with the same label must fail.
    return editor.evaluate("""root => {
        const parts = []
        let text = ''
        function walk(node) {
            if (node.nodeName === 'BR') { text += '\\n'; return }
            if (node.nodeType === 3) { text += node.nodeValue; return }
            if (node.matches('[data-composer-chip],[data-composer-quote]')) {
                parts.push([node.dataset.composerChip || 'quote', text.length,
                    node.innerText, node.contentEditable, node.getBoundingClientRect().width > 0])
            } else for (const child of node.childNodes) walk(child)
        }
        walk(root)
        return {text, parts}
    }""")


def completion(route):
    payload = route.request.post_data_json
    if payload.get("mode") == "compose" and payload.get("draft") == REWRITE_DRAFT:
        frames = [
            ("start", {"mode": "full", "id": "editor-rewrite"}),
            ("delta", {"text": REWRITE_TEXT}),
            ("final", {"text": REWRITE_TEXT, "mode": "full", "id": "editor-rewrite"}),
            ("done", {"mode": "full"}),
        ]
        data = "".join(f"event: {name}\ndata: {json.dumps(body, ensure_ascii=False)}\n\n" for name, body in frames)
        route.fulfill(content_type="text/event-stream; charset=utf-8", body=data)
        return
    web.mock_completion(route)


def selection_state(editor):
    return editor.evaluate("""root => {
        const selection = window.getSelection()
        if (!selection || selection.rangeCount === 0) return {text: '', collapsed: true, inside: false}
        const range = selection.getRangeAt(0)
        return {
            text: range.toString(), collapsed: range.collapsed,
            inside: root.contains(range.startContainer) && root.contains(range.endContainer),
            focused: document.activeElement === root || root.contains(document.activeElement),
        }
    }""")


def selection_regressions(page, log, editor):
    """Plain drafts must not be overwritten when a non-collapsed selection exists."""
    keys = page.keyboard
    failures = []

    def reset(draft, multiline=False):
        editor.focus()
        keys.press("Control+a")
        keys.press("Backspace")
        page.wait_for_function("() => !document.querySelector('[data-composer-input]').innerText.trim()")
        if multiline:
            first, second = draft.split("\n")
            keys.insert_text(first)
            keys.press("Shift+Enter")
            keys.insert_text(second)
        else:
            keys.insert_text(draft)
        page.wait_for_timeout(180)

    def proposal(tail, label=None):
        preview = page.locator('[data-composer-quill="proposal-preview"]:visible').filter(has_text=tail)
        preview.wait_for(timeout=6000)
        if label is not None:
            assert label in page.locator('[data-composer-quill="dock-suggestion"]:visible').inner_text()

    def check_blocked(name, action, selected_text):
        before = snapshot(editor)
        selected = selection_state(editor)
        rows = len(web.read_rows(log))
        action()
        page.wait_for_timeout(550)
        after = snapshot(editor)
        still = selection_state(editor)
        stages = [row.get("stage") for row in web.read_rows(log)[rows:]]
        reported = [stage for stage in stages if stage in ("adopted", "accepted", "undone", "tab-empty")]
        ok = (selected["inside"] and not selected["collapsed"] and selected_text in selected["text"]
              and after == before and still["text"] == selected["text"] and not still["collapsed"]
              and still["inside"] and not reported and page.locator(PROPOSAL).is_visible())
        print("PASS" if ok else "FAIL", "selection", name, "draft", repr(after["text"]), "selection", repr(still["text"]),
              "reported", reported)
        if not ok:
            failures.append((name, before, after, selected, still, reported))

    # Backward keyboard selection: Tab belongs to the host, then collapsing the
    # caret restores the same still-visible proposal. Native undo also still works.
    draft = "请检查这份报告内容"
    reset(draft)
    keys.press("Control+Shift+Space")
    proposal(web.TAIL, "按 Tab 补全")
    keys.press("Shift+ArrowLeft")
    keys.press("Shift+ArrowLeft")
    check_blocked("backward-keyboard", lambda: keys.press("Tab"), "内容")
    editor.focus()
    keys.press("Control+End")
    page.wait_for_timeout(150)
    assert selection_state(editor)["collapsed"], selection_state(editor)
    keys.press("Tab")
    page.locator(UNDO).wait_for()
    assert snapshot(editor)["text"] == draft + web.TAIL, snapshot(editor)
    keys.press("Control+z")
    page.wait_for_timeout(300)
    assert snapshot(editor)["text"] == draft, snapshot(editor)
    print("PASS selection collapsed-recovers-and-native-undo")

    # Forward keyboard selection.
    draft = "请检查第二份报告的内容"
    reset(draft)
    keys.press("Control+Home")
    keys.press("Control+Shift+Space")
    proposal(web.TAIL)
    keys.press("Shift+ArrowRight")
    keys.press("Shift+ArrowRight")
    check_blocked("forward-keyboard", lambda: keys.press("Tab"), "请检")

    # Select all.
    draft = "请检查第三份报告的内容"
    reset(draft)
    keys.press("Control+Shift+Space")
    proposal(web.TAIL)
    keys.press("Control+a")
    check_blocked("select-all", lambda: keys.press("Tab"), draft)

    # A selection crossing a real soft line break.
    draft = "请检查第四份报告\n并列明具体问题"
    reset(draft, multiline=True)
    keys.press("Control+Shift+Space")
    proposal(web.TAIL)
    keys.press("Control+Shift+Home")
    check_blocked("cross-line-keyboard", lambda: keys.press("Tab"), "请检查第四份报告并列明具体问题")

    # Pointer acceptance with a keyboard-created selection. Pressing the
    # suggestion must neither focus it away from the editor nor replace text.
    draft = "请检查第五份报告的内容"
    reset(draft)
    keys.press("Control+Shift+Space")
    proposal(web.TAIL)
    keys.press("Shift+ArrowLeft")
    keys.press("Shift+ArrowLeft")
    check_blocked("pointer-with-selection", lambda: page.locator(PROPOSAL).click(), "内容")

    # A whole-draft rewrite is paused too; after collapsing the selection the
    # same proposal can be accepted by pointer.
    reset(REWRITE_DRAFT)
    keys.press("Control+Shift+Space")
    proposal(REWRITE_TEXT, "采用改写")
    keys.press("Shift+ArrowLeft")
    keys.press("Shift+ArrowLeft")
    check_blocked("rewrite-with-selection", lambda: keys.press("Tab"), "容吧")
    editor.focus()
    keys.press("Control+End")
    page.wait_for_timeout(150)
    page.locator(PROPOSAL).click()
    page.locator(UNDO).wait_for()
    assert snapshot(editor)["text"] == REWRITE_TEXT, snapshot(editor)
    print("PASS selection rewrite-recovers-after-collapse")

    # History completion uses the same accept path; no model request is needed.
    draft = "请提供一段"
    reset(draft)
    proposal("测试回复", "历史")
    keys.press("Shift+ArrowLeft")
    keys.press("Shift+ArrowLeft")
    check_blocked("history-with-selection", lambda: keys.press("Tab"), "一段")

    # A selection in the chat is not a selection in this composer. Clicking the
    # still-valid suggestion must continue to work.
    draft = "请检查第六份报告的内容"
    reset(draft)
    keys.press("Control+Shift+Space")
    proposal(web.TAIL)
    page.locator("p").filter(has_text="Fixture reply.").last.evaluate("""node => {
        const range = document.createRange()
        const text = node.firstChild
        range.setStart(text, 0)
        range.setEnd(text, Math.min(7, text.length))
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
    }""")
    outside = selection_state(editor)
    assert not outside["inside"] and not outside["collapsed"], outside
    page.locator(PROPOSAL).click()
    page.locator(UNDO).wait_for()
    assert snapshot(editor)["text"] == draft + web.TAIL, snapshot(editor)
    print("PASS selection external-selection-does-not-block")

    assert not failures, failures


def menu_regressions(page, log, editor, url, version, browser):
    """Native slash and reference menus own their keys while they are open."""
    keys = page.keyboard
    failures = []

    def reset(draft):
        editor.focus()
        keys.press("Control+a")
        keys.press("Backspace")
        page.wait_for_function("() => !document.querySelector('[data-composer-input]').innerText.trim()")
        keys.insert_text(draft)
        page.wait_for_timeout(180)

    def proposal(tail):
        page.locator('[data-composer-quill="proposal-preview"]:visible').filter(has_text=tail).wait_for(timeout=6000)

    def native_menu():
        return page.locator("[data-trigger-menu]:visible")

    def selected_option():
        return page.locator('[data-trigger-menu] [role="option"][aria-selected="true"]')

    def stages_since(before):
        return [row.get("stage") for row in web.read_rows(log)[before:]]

    def check(name, ok, detail="", target=None):
        print("PASS" if ok else "FAIL", "native-menu", name, detail)
        if not ok:
            failures.append((name, detail, snapshot(target or editor)))

    def ask_while_menu_open():
        keys.press("Control+Shift+Space")
        proposal(web.TAIL)
        assert native_menu().is_visible(), "the native menu must remain open while the plugin suggestion arrives"

    def model_popup_count():
        return page.evaluate("""() => [...document.querySelectorAll('[role="listbox"]')]
            .filter(node => node.getClientRects().length > 0 && !node.closest('[data-trigger-menu]')).length""")

    def close_native_popup():
        # A model menu opened by /mod is a separate host popup. Escape may first
        # dismiss the plugin's still-visible suggestion, then the popup.
        for _ in range(4):
            if model_popup_count() == 0:
                break
            keys.press("Escape")
            page.wait_for_timeout(220)

    # @ Tab and ArrowDown + Tab pick the native file candidates.
    reset("@quill")
    native_menu().wait_for()
    selected_option().filter(has_text=FILE).wait_for()
    ask_while_menu_open()
    rows = len(web.read_rows(log))
    keys.press("Tab")
    page.wait_for_timeout(800)
    after = snapshot(editor)
    stages = stages_since(rows)
    check("at-tab-picks-file",
          not native_menu().count() and [part[0] for part in after["parts"]] == ["reference"]
          and after["parts"][0][2] == FILE and web.TAIL not in after["text"]
          and not any(stage in ("adopted", "accepted", "tab-empty") for stage in stages),
          f"parts={after['parts']} stages={stages}")

    reset("@quill")
    native_menu().wait_for()
    selected_option().filter(has_text=FILE).wait_for()
    ask_while_menu_open()
    keys.press("ArrowDown")
    page.wait_for_timeout(250)
    moved = selected_option().inner_text()
    rows = len(web.read_rows(log))
    keys.press("Tab")
    page.wait_for_timeout(800)
    after = snapshot(editor)
    stages = stages_since(rows)
    check("at-arrow-down-then-tab-picks-second",
          "quill-second.md" in moved and [part[0] for part in after["parts"]] == ["reference"]
          and after["parts"][0][2] == "quill-second.md" and web.TAIL not in after["text"]
          and not any(stage in ("adopted", "accepted", "tab-empty") for stage in stages),
          f"moved={moved!r} parts={after['parts']} stages={stages}")

    # Enter with a native highlight picks the same reference, without dismissing
    # Quill's suggestion as if Enter belonged to the plugin.
    reset("@quill")
    native_menu().wait_for()
    selected_option().filter(has_text=FILE).wait_for()
    ask_while_menu_open()
    rows = len(web.read_rows(log))
    keys.press("Enter")
    page.wait_for_timeout(800)
    after = snapshot(editor)
    stages = stages_since(rows)
    check("at-enter-picks-file",
          not native_menu().count() and [part[0] for part in after["parts"]] == ["reference"]
          and after["parts"][0][2] == FILE and web.TAIL not in after["text"]
          and not any(stage in ("adopted", "accepted", "tab-empty", "ignored") for stage in stages),
          f"parts={after['parts']} stages={stages}")

    # Escape closes the native menu first. The plugin stays alive and its next
    # Escape, after the menu is gone, still dismisses the suggestion.
    reset("@quill")
    native_menu().wait_for()
    selected_option().filter(has_text=FILE).wait_for()
    ask_while_menu_open()
    rows = len(web.read_rows(log))
    keys.press("Escape")
    page.wait_for_timeout(350)
    after = snapshot(editor)
    stages = stages_since(rows)
    kept = (not native_menu().count() and after["text"] == "@quill" and not after["parts"]
            and page.locator('[data-composer-quill="proposal-preview"]:visible').count() == 1
            and not any(stage in ("adopted", "accepted", "tab-empty", "ignored") for stage in stages))
    keys.press("Escape")
    page.wait_for_timeout(350)
    dismissed = page.locator('[data-composer-quill="proposal-preview"]:visible').count() == 0
    check("at-escape-closes-menu-first", kept and dismissed, f"draft={after['text']!r} stages={stages} dismissed={dismissed}")

    # Shift+Tab closes the native menu, then Tab belongs to Quill again.
    reset("@quill")
    native_menu().wait_for()
    selected_option().filter(has_text=FILE).wait_for()
    ask_while_menu_open()
    keys.press("Shift+Tab")
    page.wait_for_timeout(350)
    after = snapshot(editor)
    kept = (not native_menu().count() and after["text"] == "@quill"
            and page.locator('[data-composer-quill="proposal-preview"]:visible').count() == 1)
    keys.press("Tab")
    page.wait_for_timeout(700)
    accepted = snapshot(editor)["text"] == "@quill" + web.TAIL
    check("at-shift-tab-then-plugin-tab-restores", kept and accepted, f"draft={snapshot(editor)['text']!r}")

    # Native menu open while candidates are still pending: there is no
    # highlight, so native Tab passes to focus traversal and Quill must not
    # accept the suggestion.
    pending_context = browser.new_context(locale="zh-CN", viewport={"width": 1250, "height": 880})
    try:
        pending = pending_context.new_page()
        pending.add_init_script("""(() => {
            localStorage.setItem('dsh.composer-quill.config',
                JSON.stringify({nextEnabled:false, composeEnabled:true, mode:'manual', ignoreLimit:0}))
            const original = window.fetch.bind(window)
            window.fetch = (input, init) => {
                const target = typeof input === 'string' ? input : String(input?.url || '')
                if (target.includes('/api/fileReferences/list')) return new Promise(() => {})
                return original(input, init)
            }
        })()""")
        pending.set_default_timeout(6000)
        pending.route("**/composer-quill/predict", completion)
        web.open_composer(pending, url, log, version, True)
        pending.wait_for_timeout(5000)
        pending_editor = pending.locator(web.EDITOR + ":visible").first
        pending_editor.focus()
        pending.keyboard.insert_text("@quill")
        pending.locator("[data-trigger-menu]:visible").wait_for()
        no_options = pending.locator('[data-trigger-menu] [role="option"]').count() == 0
        pending.keyboard.press("Control+Shift+Space")
        pending.locator('[data-composer-quill="proposal-preview"]:visible').filter(has_text=web.TAIL).wait_for()
        rows = len(web.read_rows(log))
        pending.keyboard.press("Tab")
        pending.wait_for_timeout(700)
        after = snapshot(pending_editor)
        stages = stages_since(rows)
        check("at-pending-no-highlight-tab-not-accepted",
              no_options and after["text"] == "@quill" and not after["parts"] and web.TAIL not in after["text"]
              and not any(stage in ("adopted", "accepted", "tab-empty") for stage in stages),
              f"noOptions={no_options} draft={after['text']!r} stages={stages}", pending_editor)
    finally:
        pending_context.close()

    # /mod Tab and Enter open the native model list instead of accepting Quill.
    reset("/mod")
    native_menu().wait_for()
    selected_option().filter(has_text="model").wait_for()
    ask_while_menu_open()
    rows = len(web.read_rows(log))
    keys.press("Tab")
    page.wait_for_timeout(900)
    after = snapshot(editor)
    stages = stages_since(rows)
    model_list = model_popup_count() > 0
    check("slash-tab-opens-model-list",
          not native_menu().count() and model_list and after["text"] == "/mod" and web.TAIL not in after["text"]
          and not any(stage in ("adopted", "accepted", "tab-empty") for stage in stages),
          f"text={after['text']!r} modelList={model_list} stages={stages}")
    close_native_popup()

    reset("/mod")
    native_menu().wait_for()
    selected_option().filter(has_text="model").wait_for()
    ask_while_menu_open()
    rows = len(web.read_rows(log))
    keys.press("Enter")
    page.wait_for_timeout(900)
    after = snapshot(editor)
    stages = stages_since(rows)
    model_list = model_popup_count() > 0
    check("slash-enter-opens-model-list",
          not native_menu().count() and model_list and after["text"] == "/mod" and web.TAIL not in after["text"]
          and not any(stage in ("adopted", "accepted", "tab-empty", "ignored") for stage in stages),
          f"text={after['text']!r} modelList={model_list} stages={stages}")
    close_native_popup()

    reset("/mod")
    native_menu().wait_for()
    selected_option().filter(has_text="model").wait_for()
    ask_while_menu_open()
    keys.press("Shift+Tab")
    page.wait_for_timeout(350)
    after = snapshot(editor)
    kept = (not native_menu().count() and after["text"] == "/mod"
            and page.locator('[data-composer-quill="proposal-preview"]:visible').count() == 1)
    keys.press("Tab")
    page.wait_for_timeout(700)
    accepted = snapshot(editor)["text"] == "/mod" + web.TAIL
    check("slash-shift-tab-then-plugin-tab-restores", kept and accepted, f"draft={snapshot(editor)['text']!r}")

    # A native menu in another Session must not block Quill in this Session.
    peer_context = browser.new_context(locale="zh-CN", viewport={"width": 1250, "height": 880})
    try:
        peer = peer_context.new_page()
        peer.add_init_script("""localStorage.setItem('dsh.composer-quill.config',
            JSON.stringify({nextEnabled:false, composeEnabled:true, mode:'manual', ignoreLimit:0}))""")
        peer.route("**/api/fileReferences/list", file_candidates)
        peer.set_default_timeout(6000)
        web.open_composer(peer, url, log, version, True)
        peer.wait_for_timeout(5000)
        peer_editor = peer.locator(web.EDITOR + ":visible").first
        peer_editor.focus()
        peer.keyboard.insert_text("@quill")
        peer.locator("[data-trigger-menu]:visible").wait_for()
        peer.locator('[data-trigger-menu] [role="option"][aria-selected="true"]').filter(has_text=FILE).wait_for()
        reset("请检查跨会话的补全")
        keys.press("Control+Shift+Space")
        proposal(web.TAIL)
        rows = len(web.read_rows(log))
        keys.press("Tab")
        page.wait_for_timeout(800)
        after = snapshot(editor)
        stages = stages_since(rows)
        check("other-session-menu-does-not-block-tab",
              after["text"] == "请检查跨会话的补全" + web.TAIL
              and any(stage in ("adopted", "accepted") for stage in stages),
              f"draft={after['text']!r} stages={stages}")
    finally:
        peer_context.close()

    assert not failures, failures


def run(page):
    editor = page.locator(web.EDITOR + ":visible").first
    keys = page.keyboard
    page.get_by_role("button", name=re.compile("^(新建会话|New session|New chat)$")).first.click()
    editor.focus()
    keys.insert_text("请提供一段测试回复")
    keys.press("Enter")
    page.locator("p").filter(has_text="Fixture reply.").last.wait_for(timeout=15000)
    page.get_by_role("button", name="发送消息", exact=True).first.wait_for()
    failures = []
    cases = [(kind, path) for kind in ("file", "quote") for path in ("inside", "end", "native")]
    cases.extend([("mixed", "inside"), ("mixed", "pointer")])
    for i, (kind, path) in enumerate(cases):
        editor.focus()
        keys.press("Control+a")
        keys.press("Backspace")
        page.wait_for_function("() => !document.querySelector('[data-composer-input]').innerText.trim()")
        if kind != "file":
            quote_reply(page)
            editor.locator("[data-composer-quote]").wait_for()
            editor.focus()
            keys.press("Control+End")
        if kind != "quote":
            keys.insert_text("请参考 @" + FILE)
            page.get_by_role("option").filter(has_text=FILE).first.click()
            editor.locator('[data-composer-chip="reference"]').wait_for()
            editor.focus()
            keys.press("Control+End")
        if path == "pointer":
            keys.press("Shift+Enter")
        keys.insert_text(f" 请检查第{i}段📚的内容")
        page.wait_for_timeout(300)
        before = snapshot(editor)
        expected = {"quote": ["quote"], "file": ["reference"], "mixed": ["quote", "reference"]}
        assert [part[0] for part in before["parts"]] == expected[kind], before
        assert all(p[2] and p[3:] == ["false", True] for p in before["parts"]), before
        keys.press("Control+Shift+Space")
        page.locator(PROPOSAL).wait_for()
        if path == "inside":
            keys.press("ArrowLeft")
            keys.press("ArrowLeft")
        if path == "pointer":
            keys.press("Control+Home")
            page.locator(PROPOSAL).click()
        else:
            keys.press("Tab")
        page.locator(UNDO).wait_for()
        applied = snapshot(editor)
        if path == "native":
            keys.press("Control+z")
        else:
            if path == "pointer":
                keys.press("Control+Home")
            page.locator(UNDO).click()
        page.wait_for_timeout(300)
        restored = snapshot(editor)
        ok = applied == {**before, "text": before["text"] + web.TAIL} and restored == before
        print("PASS" if ok else "FAIL", kind, path, "chips before/applied/restored",
              [len(x["parts"]) for x in (before, applied, restored)])
        if not ok:
            failures.append((kind, path, before, applied, restored))
    assert not failures, failures


def main():
    version = json.loads((ROOT / "package.json").read_text(encoding="utf8"))["version"]
    launcher = Path(os.environ.get("QUILL_TEST_DSH") or shutil.which("dsh.cmd") or shutil.which("dsh"))
    npm = Path(shutil.which("npm.cmd") or shutil.which("npm"))
    with ExitStack() as stack:
        root = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="quill-references-")))
        server = stack.enter_context(ThreadingHTTPServer(("127.0.0.1", 0), Model))
        server.fail, server.calls, server.delay = False, 0, 0
        Thread(target=server.serve_forever, daemon=True).start()
        stack.callback(server.shutdown)
        env = {k: v for k, v in os.environ.items() if not re.search("DSH_|DEEPSEEK|API_KEY|AUTH_TOKEN", k, re.I)}
        env.update(DSH_HOME=str(root), DEEPSEEK_API_KEY="test-only-not-a-key",
                   DEEPSEEK_BASE_URL=f"http://127.0.0.1:{server.server_port}/anthropic")
        subprocess.run(web.command(npm, "pack", "--silent", "--ignore-scripts", "--pack-destination", str(root)),
                       cwd=ROOT, check=True, timeout=60)
        web.install(launcher, root, env, str(next(root.glob("*.tgz"))), version)
        url, log = stack.enter_context(web.start_host(launcher, root, env, "editor"))
        browser = stack.enter_context(web.sync_playwright()).chromium.launch(executable_path=web.CHROME or None)
        stack.callback(browser.close)
        page = browser.new_page(locale="zh-CN", viewport={"width": 1250, "height": 880})
        page.set_default_timeout(6000)
        page.add_init_script("""localStorage.setItem('dsh.composer-quill.config',
            JSON.stringify({nextEnabled:false, composeEnabled:true, mode:'manual', ignoreLimit:0}))""")
        page.route("**/api/fileReferences/list", file_candidates)
        page.route("**/composer-quill/predict", completion)
        web.open_composer(page, url, log, version, True)
        page.wait_for_timeout(6000)
        run(page)
        selection_regressions(page, log, page.locator(web.EDITOR + ":visible").first)
        menu_regressions(page, log, page.locator(web.EDITOR + ":visible").first, url, version, browser)


if __name__ == "__main__":
    main()
