"""Daily-usage simulation for dsh-composer-quill.

Drives the real plugin client bundle in Chromium against a faithful composer
mock, with human-like typing (per-character input, pauses, corrections, IME
composition, Esc, Tab, Enter) and records every UI state change at 50 ms.

Each scenario prints PASS/FAIL with the evidence used.
"""

import json
import os
import re
import sys
from pathlib import Path
import time
from playwright.sync_api import sync_playwright

HARNESS = Path(__file__).resolve().parent.parent / "harness" / "index.html"
URL = HARNESS.as_uri()

def _chrome_path():
    """Chromium for Playwright, located at runtime instead of hard-coded."""
    override = os.environ.get("DSH_CHROME")
    if override:
        return override
    roots = [
        Path(os.environ.get("PLAYWRIGHT_BROWSERS_PATH", "")) if os.environ.get("PLAYWRIGHT_BROWSERS_PATH") else None,
        Path.home() / "AppData" / "Local" / "ms-playwright",
        Path.home() / ".cache" / "ms-playwright",
    ]
    patterns = ["chromium-*/chrome-win/chrome.exe", "chromium-*/chrome-linux/chrome", "chromium-*/chrome-mac/Chromium.app/Contents/MacOS/Chromium"]
    for root in roots:
        if root is None or not root.exists():
            continue
        for pattern in patterns:
            for candidate in sorted(root.glob(pattern), reverse=True):
                return str(candidate)
    return None


CHROME = _chrome_path()

results: list[tuple[str, bool, str]] = []


class _ScenarioLimit(Exception):
    """Raised once the requested number of scenarios has run."""


def record(name: str, ok: bool, evidence: str) -> None:
    results.append((name, ok, evidence))
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {evidence}")
    limit = int(os.environ.get("DSH_SCENARIO_LIMIT", "0") or 0)
    if limit > 0 and len(results) >= limit:
        raise _ScenarioLimit()


def longest_run(samples, pred):
    best = 0
    start = None
    for sample in samples:
        if pred(sample):
            if start is None:
                start = sample["t"]
            best = max(best, sample["t"] - start)
        else:
            start = None
    return best


def proposal_of(snap):
    """Text of the suggestion chip (the dock row is always present now)."""
    return (snap.get("proposal") or {}).get("text", "")


def _use_utf8_stdout():
    # A GBK console (or a pipe captured by verify_with_retry) dies on the first `¥`
    # in an evidence line: the run stopped at S45 and the 76-case tally never ran.
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="backslashreplace")
        except (AttributeError, ValueError):
            pass


def verify_prediction_backoff(browser):
    page = browser.new_page()
    try:
        # Install before navigation so the first dock cannot leave a real timer behind.
        page.clock.install(time=1700000000)
        page.goto(URL)
        page.wait_for_function("window.__harnessReady === true")
        page.clock.pause_at(1700000001)
        page.evaluate("""() => {
          const original = window.fetch
          window.attempts = []
          window.online = false
          window.fetch = async (url, init) => {
            const body = JSON.parse(init?.body || '{}')
            if (String(url).endsWith('/predict') && body.sessionId === 's-harness') {
              attempts.push(body.mode)
              if (!online) return {ok:false, status:409, json:async () => ({error:{message:'not live'}})}
            }
            return original(url, init)
          }
          __harness.clearSuggestions()
          __harness.setSession('s-harness')
        }""")
        page.wait_for_timeout(80)
        # Advance both the backoff and the subsequent dispatch timer.
        for _ in range(12):
            page.clock.fast_forward(16000)
            page.clock.fast_forward(500)
        blocked = page.evaluate("attempts.slice()")
        page.evaluate("window.online = true")
        page.locator('[contenteditable=true]').first.focus()
        page.keyboard.press("Control+Shift+Space")
        page.clock.fast_forward(500)
        page.clock.fast_forward(1000)
        manual = page.evaluate("attempts.slice()")
        ready = page.evaluate("__harness.store()?.phase")
        page.evaluate("window.online = false; __harness.type('帮我看下这个报错')")
        for _ in range(24):
            page.clock.fast_forward(16000)
            page.clock.fast_forward(500)
        compose = page.evaluate("attempts.slice(8)")
        page.evaluate("window.online = true; __harness.type('帮我看下这个报错的原因')")
        page.clock.fast_forward(500)
        resumed = page.evaluate("attempts.slice(8)")
        record("S118 409 持续时下一句和补写各重试六次，手动或编辑恢复",
               blocked == ['next'] * 7 and manual == ['next'] * 8 and ready == 'ready'
               and compose == ['compose'] * 7 and resumed == ['compose'] * 8,
               f"下一句={len(blocked)}/{len(manual)} 状态={ready} 补写={len(compose)}/{len(resumed)}")
    finally:
        page.close()


def verify_restored_outcomes(browser, errors):
    # A remount allocates a fresh impression. Only an observed action can resolve it.
    observed = {}
    for action, expected in (("Tab", ["adopted"]), ("Escape", ["ignored"]), ("switch", [])):
        page = browser.new_page()
        try:
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(URL)
            page.wait_for_function("window.__harnessReady === true")
            page.evaluate("__harness.setSession('restore-a')")
            page.wait_for_function("__harness.calls.some(c => c.event === 'shown')")
            page.evaluate("__harness.setSession('restore-b')")
            page.wait_for_function("window.__harnessLastProps.sessionId === 'restore-b'")
            page.evaluate("__harness.calls.length = 0; __harness.setSession('restore-a')")
            page.wait_for_function("__harness.calls.some(c => c.event === 'shown' && c.id.startsWith('restored-v2-'))")
            page.locator('[contenteditable=true]').first.focus()
            if action == "switch":
                page.evaluate("__harness.setSession('restore-c')")
                page.wait_for_function("window.__harnessLastProps.sessionId === 'restore-c'")
            else:
                page.keyboard.press(action)
                page.wait_for_function("__harness.calls.some(c => ['ignored','adopted','accepted'].includes(c.event))")
            page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
            events = page.evaluate("__harness.calls.filter(c => c.id.startsWith('restored-v2-'))")
            ids = [c["id"] for c in events if c["event"] == "shown"]
            outcomes = [c for c in events if c["event"] in ("accepted", "adopted", "ignored", "followed")]
            observed[action] = [c["event"] for c in outcomes]
            if len(ids) != 1 or observed[action] != expected or any(c["id"] != ids[0] for c in outcomes):
                return False, observed
        finally:
            page.close()
    return True, observed


def verify_editor_snapshots(browser, errors):
    for case in ("lag", "break", "pane"):
        page = browser.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(URL)
        page.wait_for_function("window.__harnessReady === true")
        draft = "帮我看下\n这个报错" if case == "break" else "帮我看下这个报错"
        page.evaluate("text => __harness.type(text)", draft)
        page.wait_for_function("__harness.store()?.phase === 'ready' && document.querySelector('[data-composer-quill=proposal-preview]')?.textContent.includes('找出报错的那几行。')")
        field = page.locator("[data-composer-input]").first
        if case == "lag":
            field.evaluate("node => { node.textContent += '，找' }")
        elif case == "break":
            field.evaluate("node => { node.innerHTML = '帮我看下<br>这个报错' }")
        else:
            page.evaluate("__harness.secondComposer('另一个面板')")
        page.evaluate("document.querySelector('[data-composer-quill=proposal-action]').click()")
        page.wait_for_timeout(150)
        after = page.evaluate("__harness.draft()")
        completed = after == draft + "，找出报错的那几行。"
        if case == "lag":
            page.evaluate("document.querySelector('[data-composer-quill=undo-action]')?.click()")
            restored = page.evaluate("__harness.draft()")
            record("S102 撤销保留尚未同步的输入", completed and restored == draft + "，找", repr(restored))
        elif case == "break":
            record("S103 采纳保留真实换行", completed, repr(after))
        else:
            other = page.locator("#second-composer").text_content()
            record("S104 采纳只操作所属面板", completed and other == "另一个面板", repr((after, other)))
        page.close()


def verify_spacing(browser):
    cases = []
    for suffix in ["", " ", "   ", "\n  "]:
        page = browser.new_page()
        page.set_default_timeout(4500)
        page.goto(URL)
        page.wait_for_function("window.__harnessReady === true")
        page.evaluate(r"""() => {
            const original = window.fetch
            window.fetch = async (url, init) => {
                if (JSON.parse(init.body).mode !== 'compose') return original(url, init)
                const text = 'Please check the build logs.'
                const events = [['start', {mode:'append'}], ['final', {mode:'append', text}], ['done', {mode:'append'}]]
                return new Response(events.map(([event, data]) => 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n').join(''),
                    {headers: {'Content-Type':'text/event-stream'}})
            }
        }""")
        page.evaluate("s => __harness.type('Please check' + s)", suffix)
        page.wait_for_selector('[data-composer-quill="proposal-preview"]')
        page.evaluate("__harness.accept()")
        actual = page.evaluate("__harness.draft()")
        cases.append((actual, "Please check" + (suffix or " ") + "the build logs."))
        page.close()
    record("S113 英文接缝保留用户的空白和缩进", all(a == b for a, b in cases), repr(cases))


def verify_long_next(browser):
    cases = [
        ("Tab", "请把这几项问题按优先级重新整理，分别列出影响范围、可复现的操作步骤、相关文件和验证方法，最后再汇总哪些地方需要我做决定，并说明每个方案的成本和风险。请提供后续排查的参考依据。先不要修改任何文件。"),
        ("click", "Review " + "abc123" * 17 + " without editing files."),
    ]
    for method, text in cases:
        page = browser.new_page(viewport={"width": 540, "height": 760})
        page.set_default_timeout(5000)
        page.goto(URL)
        page.wait_for_selector('[data-composer-quill="proposal-preview"]')
        # DSH's composer stack can shrink a flex item below the height of its text.
        page.add_style_tag(content="""
            #shell { display:flex; flex-direction:column; height:90px; gap:8px }
            #dock { display:contents }
            .card { flex-shrink:0 }
        """)
        page.evaluate("""text => {
            const original = window.fetch
            window.fetch = async (url, init) => {
                if (JSON.parse(init.body).mode !== 'next') return original(url, init)
                return {ok:true, status:200, json:async () => ({kind:'next', id:'long', candidates:['短句', text]})}
            }
            __harness.clearSuggestions()
            __harness.setSession('s-harness')
        }""", text)
        editor = page.locator('[data-composer-input]').first
        preview = page.locator('[data-composer-quill="proposal-preview"]')
        page.wait_for_function("__harness.store()?.items?.[0] === '短句'")
        editor.focus()
        short_height = preview.bounding_box()["height"]
        editor.press("ArrowRight")
        page.wait_for_function("text => document.querySelector('[data-composer-quill=proposal-preview]')?.textContent === text", arg=text)
        visible = []
        for width in (540, 1280, 360):
            page.set_viewport_size({"width": width, "height": 760})
            page.wait_for_function("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
            visible.append(preview.evaluate("""el => {
                const line = document.createRange()
                line.selectNodeContents(el)
                const box = el.getBoundingClientRect()
                const button = el.closest('button')
                const frame = document.querySelector('[data-composer-quill=dock-frame]').getBoundingClientRect()
                const card = document.querySelector('[data-composer-card]').getBoundingClientRect()
                return box.top >= frame.top && button.getBoundingClientRect().bottom <= card.top + 1
                    && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight
                    && Array.from(line.getClientRects()).every(r => r.left >= box.left - 1 && r.right <= box.right + 1
                        && r.top >= box.top - 1 && r.bottom <= box.bottom + 1)
                    && button.textContent.includes('2/2')
                    && [...button.querySelectorAll('span')].every(s => s.scrollWidth <= s.clientWidth + 1)
            }"""))
        ok = editor.inner_text() == "" and all(visible)
        editor.press("ArrowLeft")
        page.wait_for_function("__harness.store()?.index === 0")
        ok = ok and preview.bounding_box()["height"] == short_height and preview.inner_text() == "短句"
        editor.press("ArrowRight")
        if method == "Tab":
            editor.press("Tab")
        else:
            page.locator('[data-composer-quill="proposal-action"]').click()
        undo = page.locator('[data-composer-quill="undo-action"]')
        undo.wait_for()
        ok = ok and editor.inner_text() == text
        undo.click()
        page.wait_for_function("__harness.draft() === ''")
        record("S67d 长预测全文与采纳一致 " + method, ok, f"540/1280/360px={visible}")
        page.close()


def verify_dialog_close(browser):
    for mode in ("native", "legacy-placeholder", "compose"):
        page = browser.new_page()
        page.set_default_timeout(5000)
        page.goto(URL + "?" + mode + "=1")
        page.wait_for_function("window.__harnessReady === true")
        editor = page.locator('[data-composer-input]').first
        editor.focus()
        text = page.locator('[data-composer-quill="text"]')
        text.wait_for()
        if mode == "compose":
            page.evaluate("__harness.type('请检查构建失败的具体原因')")
            page.wait_for_function("""() => __harness.store()?.phase === 'ready' &&
                document.querySelector('[data-composer-quill=text]')?.textContent === '，找出报错的那几行。'""")
        # Let all outstanding focus, streaming and resize work settle before opening.
        page.wait_for_timeout(300)
        before = text.inner_text()
        draft = editor.inner_text()
        count = "__harness.calls.filter(c => ['next','compose'].includes(c.mode)).length"
        calls = page.evaluate(count)
        page.evaluate("""() => {
            const dialog = document.createElement('div')
            dialog.setAttribute('role', 'dialog')
            dialog.style.cssText = 'position:fixed;inset:0;z-index:9999'
            const first = dialog.cloneNode()
            first.id = 'first-dialog'
            document.body.append(first)
            const portal = document.createElement('div')
            portal.id = 'test-portal'
            portal.append(dialog)
            document.body.append(portal)
            window.dispatchEvent(new Event('resize'))
        }""")
        text.wait_for(state="hidden")
        page.evaluate("document.getElementById('first-dialog').remove()")
        page.wait_for_timeout(220)
        blocked = not text.is_visible()
        # No transitionend, window resize or change of focus on close.
        page.evaluate("""mode => {
            const portal = document.getElementById('test-portal')
            if (mode === 'native') portal.firstElementChild.remove()
            else if (mode === 'legacy-placeholder') portal.remove()
            else portal.style.visibility = 'hidden'
        }""", mode)
        page.wait_for_timeout(450)
        restored = text.is_visible() and text.inner_text() == before
        same = editor.inner_text() == draft and page.evaluate(count) == calls
        record("S27b 弹窗无动画关闭 " + mode, blocked and restored and same,
               f"仍遮挡={blocked} 原建议恢复={restored} 草稿和请求数不变={same}")
        page.close()


def verify_modal_accept(browser):
    for mode in ("native", "legacy-placeholder", "compose"):
        page = browser.new_page()
        page.set_default_timeout(5000)
        page.goto(URL + "?" + mode + "=1")
        page.wait_for_function("window.__harnessReady === true")
        editor = page.locator('[data-composer-input]').first
        editor.focus()
        text = page.locator('[data-composer-quill=text]')
        text.wait_for()
        if mode == "compose":
            page.evaluate("__harness.type('请检查构建失败的具体原因')")
            page.wait_for_function("""() => __harness.store()?.phase === 'ready' &&
                document.querySelector('[data-composer-quill=text]')?.textContent === '，找出报错的那几行。'""")
        draft, suggestion = editor.inner_text(), text.inner_text()
        count = "__harness.calls.filter(c => ['next','compose'].includes(c.mode)).length"
        calls = page.evaluate(count)
        # Mount and press in the same task, before observers or focus can catch up.
        forwarded = page.evaluate("""mode => {
            const modal = document.createElement('div')
            modal.id = 'cover'
            modal.setAttribute('role', mode === 'compose' ? 'alertdialog' : 'dialog')
            modal.style.cssText = 'position:fixed;inset:0;background:white;z-index:9999'
            document.body.append(modal)
            if (mode === 'legacy-placeholder') {
                document.querySelector('[data-composer-quill=proposal-action]')
                    .dispatchEvent(new MouseEvent('click', {bubbles:true, detail:1}))
                return true
            }
            if (mode === 'compose') window.dispatchEvent(new Event('resize'))
            return document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
                {key:'Tab', code:'Tab', bubbles:true, cancelable:true}))
        }""", mode)
        page.wait_for_timeout(250)
        protected = (forwarded and editor.inner_text() == draft and page.evaluate(count) == calls
                     and not page.evaluate("__harness.calls.some(c => ['adopted','accepted','tab-empty'].includes(c.event))"))
        page.evaluate("""() => {
            document.querySelector('#cover').remove()
            document.querySelector('#shell').setAttribute('role','dialog')
            document.body.insertAdjacentHTML('beforeend',
                '<div role="dialog" style="position:fixed;left:-500px;width:100px">drawer</div>' +
                '<div aria-modal="true" style="visibility:hidden">hidden</div><div role="menu">menu</div>')
        }""")
        restored = False
        if protected:
            text.wait_for()
            if mode == "legacy-placeholder":
                page.locator('[data-composer-quill=proposal-action]').click()
            else:
                editor.press('Tab')
            restored = editor.inner_text() == draft + suggestion
        record("S27c 弹窗遮挡期间禁止采纳 " + mode, protected and restored,
               f"遮挡期间受保护={protected} 关闭后可采纳={restored}")
        page.close()


def verify_next_placeholder(browser):
    for mode in ("native", "escape", "disable", "legacy-placeholder"):
        page = browser.new_page()
        page.set_default_timeout(5000)
        page.goto(URL + "?" + mode + "=1")
        page.wait_for_function("window.__harnessReady === true")
        editor = page.locator('[data-composer-input]').first
        editor.focus()
        page.wait_for_selector('[data-composer-quill="text"]')
        hint = page.locator('[data-composer-placeholder]')
        layer = page.locator('[data-composer-quill="layer"]')
        if mode == "legacy-placeholder":
            record("S67c 旧宿主回退", layer.count() == 1 and not hint.is_visible(), "旧图层可用")
            page.close()
            continue
        start = hint.inner_text()
        ok = (editor.inner_text() == "" and hint.is_visible() and layer.count() == 0
              and start == "看一下" and page.evaluate("__harness.hasHint('s-harness') && !__harness.hasHint('other')"))
        if mode == "native":
            # DSH narrow layout keeps the closed navigation dialog offscreen.
            page.evaluate("""() => {
                const drawer = document.createElement('div')
                drawer.id = 'closed-drawer'
                drawer.setAttribute('role', 'dialog')
                drawer.style.cssText = 'position:fixed;left:-280px;top:0;width:280px;height:100vh;visibility:hidden'
                document.body.appendChild(drawer)
                window.dispatchEvent(new Event('resize'))
            }""")
            page.wait_for_timeout(180)
            ok = ok and hint.inner_text() == start
            page.evaluate("""() => {
                document.querySelector('#closed-drawer').style.cssText += ';left:0;visibility:visible'
                window.dispatchEvent(new Event('resize'))
            }""")
            page.wait_for_timeout(180)
            ok = ok and hint.text_content() == "随便说点什么…"
            page.evaluate("""() => {
                const drawer = document.querySelector('#closed-drawer')
                drawer.style.cssText += ';left:-280px;visibility:hidden'
                drawer.dispatchEvent(new TransitionEvent('transitionend', {bubbles:true, propertyName:'transform'}))
            }""")
            page.wait_for_timeout(180)
            ok = ok and hint.inner_text() == start
            editor.press("ArrowRight")
            page.wait_for_timeout(180)
            picked = hint.inner_text()
            ok = ok and picked != start and editor.inner_text() == ""
            editor.press("Tab")
            page.wait_for_timeout(200)
            ok = ok and editor.inner_text() == picked
        elif mode == "escape":
            editor.press("Escape")
        else:
            page.evaluate("__harness.disableQuill()")
        page.wait_for_timeout(220)
        clean = (hint.text_content() == "随便说点什么…" and layer.count() == 0
                 and not page.evaluate("__harness.hasHint('s-harness')"))
        record("S67b 原生下一条消息 " + mode, ok and clean, f"原生={ok} 恢复={clean}")
        page.close()


def verify_ime_dispatch(browser):
    for case in ("queued", "foreign-end", "late-input"):
        page = browser.new_page()
        page.goto(URL)
        page.wait_for_function("window.__harnessReady === true")
        page.evaluate("""async scenario => {
            const el = document.querySelector('[data-composer-input]')
            const h = window.__harness
            el.focus()
            if (scenario === 'queued') {
                h.type('检查排队中的请求')
                await new Promise(resolve => setTimeout(resolve, 60))
            }
            if (scenario === 'late-input') {
                el.dispatchEvent(new InputEvent('beforeinput', {
                    bubbles:true, inputType:'insertCompositionText', isComposing:true
                }))
            } else {
                el.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}))
            }
            if (scenario === 'foreign-end') {
                document.body.dispatchEvent(new CompositionEvent('compositionend', {bubbles:true}))
            }
            if (scenario !== 'queued') h.type('检查尚未提交的拼音')
        }""", case)
        page.wait_for_timeout(1500)
        count = page.evaluate("__harness.calls.filter(c => c.mode === 'compose').length")
        page.evaluate("""() => {
            document.querySelector('[data-composer-input]').dispatchEvent(
                new CompositionEvent('compositionend', {bubbles:true}))
            __harness.type('已经完成输入，请检查这段文字')
        }""")
        page.wait_for_timeout(1500)
        resumed = page.evaluate("__harness.calls.filter(c => c.mode === 'compose').length") - count
        record("S7b 组字保护 " + case, count == 0 and resumed == 1,
               f"组字期间请求={count} 提交后请求={resumed}")
        page.close()


def verify_ime_ownership(browser):
    for case in ("click", "repaint", "auto", "manual"):
        page = browser.new_page()
        page.set_default_timeout(5000)
        page.goto(URL)
        editor = page.locator('[data-composer-input]').first
        editor.focus()
        action = page.locator('[data-composer-quill="proposal-action"]')
        action.wait_for()
        if case in ("click", "repaint"):
            # First click in the same JS task, before React can remove the old button.
            editor.evaluate("""(el, click) => {
                const action = document.querySelector('[data-composer-quill=proposal-action]')
                el.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}))
                if (click) action.click()
                document.dispatchEvent(new Event('selectionchange'))
                window.dispatchEvent(new Event('resize'))
            }""", case == "click")
            page.wait_for_timeout(200)
            quiet = (editor.inner_text() == "" and not action.is_visible()
                     and not page.evaluate("__harness.hasHint('s-harness')")
                     and not page.evaluate("__harness.calls.some(c => c.event === 'adopted')"))
            editor.evaluate("el => el.dispatchEvent(new CompositionEvent('compositionend', {bubbles:true}))")
            page.wait_for_timeout(250)
            resumed = action.is_visible() and page.evaluate("__harness.hasHint('s-harness')")
            record("S7c 组字时暂停预览与采纳 " + case, quiet and resumed, f"暂停={quiet} 恢复={resumed}")
        else:
            # Chromium does not deliver compositionend when this node is removed.
            cdp = page.context.new_cdp_session(page)
            cdp.send("Input.imeSetComposition", {"text":"a", "selectionStart":1, "selectionEnd":1})
            editor.evaluate("""el => {
                const fresh = el.cloneNode(false)
                el.replaceWith(fresh)
                fresh.focus()
            }""")
            text = "检查新的输入框是否正常工作"
            editor.fill(text)
            if case == "manual":
                editor.press("Control+Shift+Space")
            page.wait_for_timeout(900 if case == "manual" else 4200)
            drafts = page.evaluate("__harness.calls.filter(c => c.mode === 'compose').map(c => c.draft)")
            record("S7d 组字中替换编辑器 " + case, drafts == [text], f"补写草稿={drafts}")
            cdp.detach()
        page.close()


def verify_ime_lifecycle(browser):
    for session in ("s-harness", "other"):
        page = browser.new_page()
        page.set_default_timeout(5000)
        page.goto(URL)
        editor = page.locator('[data-composer-input]').first
        editor.focus()
        page.wait_for_selector('[data-composer-quill=text]')
        cdp = page.context.new_cdp_session(page)
        cdp.send("Input.imeSetComposition", {"text":"ceshipinyin", "selectionStart":11, "selectionEnd":11})
        page.evaluate("id => __harness.setSession(id)", session)
        page.wait_for_function("id => document.querySelector('[data-composer-quill=dock]')?.dataset.session === id", arg=session)
        page.wait_for_timeout(1200)
        editor.press("Control+Shift+Space")
        page.wait_for_timeout(400)
        requests = "__harness.calls.filter(c => c.mode === 'compose').map(c => [c.sessionId, c.draft])"
        blocked = page.evaluate(requests) == [] and not page.locator('[data-composer-quill=proposal-action]').is_visible()
        cdp.send("Input.insertText", {"text":"检查构建日志"})
        page.wait_for_timeout(100)
        editor.press("Control+Shift+Space")
        page.wait_for_timeout(500)
        drafts = page.evaluate(requests)
        record("S7e 组字中重挂 " + session, blocked and drafts == [[session, "检查构建日志"]],
               f"预编辑保护={blocked} 提交后总请求数={len(drafts)}")
        cdp.detach()
        page.close()

    page = browser.new_page()
    page.set_default_timeout(5000)
    page.goto(URL)
    editor = page.locator('[data-composer-input]').first
    editor.focus()
    page.wait_for_selector('[data-composer-quill=text]')
    editor.press("ArrowRight")
    page.wait_for_function("__harness.store().index === 1")
    original = page.evaluate("__harness.store().items[1]")
    count = "__harness.calls.filter(c => ['next','compose'].includes(c.mode)).length"
    before = page.evaluate(count)
    restored = []
    for lag in (0, 90, 90):
        editor.evaluate("""el => {
            el.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}))
            __harness.type('pinyin')
        }""")
        page.wait_for_timeout(120)
        # The browser ends composition before the host publishes the empty draft.
        editor.evaluate("""(el, lag) => {
            el.textContent = ''
            el.dispatchEvent(new CompositionEvent('compositionend', {bubbles:true, data:''}))
            const publish = () => __harness.type('')
            if (lag) setTimeout(publish, lag)
            else queueMicrotask(publish)
        }""", lag)
        page.wait_for_timeout(450)
        restored.append(page.evaluate("__harness.store().index === 1 && __harness.draft() === ''")
                        and page.locator('[data-composer-quill=text]').inner_text() == original)
    extra = page.evaluate(count) - before
    record("S7f 取消组字保留当前候选", all(restored) and extra == 0, f"原候选={restored} 额外请求={extra}")
    page.close()

    for session in ("s-harness", "other"):
        page = browser.new_page()
        page.set_default_timeout(5000)
        page.goto(URL)
        editor = page.locator('[data-composer-input]').first
        editor.focus()
        page.wait_for_selector('[data-composer-quill=text]')
        editor.press("ArrowRight")
        page.wait_for_function("__harness.store().index === 1")
        page.set_viewport_size({"width":360, "height":640})
        page.add_style_tag(content="#shell{display:flex;flex-direction:column;height:540px;justify-content:center} #dock{display:contents}")
        page.wait_for_timeout(150)
        expected = page.evaluate("__harness.store().items[1]") if session == "s-harness" else "看一下"
        editor.evaluate("el => el.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}))")
        page.wait_for_timeout(100)
        before = editor.bounding_box()["y"]
        page.evaluate("id => __harness.setSession(id)", session)
        page.wait_for_timeout(650)
        if session == "s-harness":
            stable = abs(editor.bounding_box()["y"] - before) <= 1
        else:
            stable = page.locator('[data-composer-quill=dock]').evaluate(
                "el => parseFloat(getComputedStyle(el).marginBlockStart) === 0")
        quiet = not page.locator('[data-composer-quill=text]').is_visible() and page.evaluate(count) == 1
        editor.evaluate("el => el.dispatchEvent(new CompositionEvent('compositionend', {bubbles:true, data:''}))")
        page.wait_for_timeout(950)
        sessions = page.evaluate("__harness.calls.filter(c => c.mode === 'next').map(c => c.sessionId)")
        restored = page.locator('[data-composer-quill=text]').all_inner_texts() == [expected]
        wanted = ["s-harness"] if session == "s-harness" else ["s-harness", session]
        record("S7g 重挂后取消组字 " + session, stable and quiet and restored and sessions == wanted,
               f"布局={stable} 组字静默={quiet} 正确候选={restored} 请求={sessions}")
        page.close()


def verify_ime_position(browser):
    for mode, layout in (("native", "center"), ("native", "flex-end"),
                         ("legacy-placeholder", "center"), ("legacy-placeholder", "flex-end")):
        page = browser.new_page(viewport={"width": 360, "height": 640})
        page.set_default_timeout(5000)
        page.goto(URL + "?" + mode + "=1")
        page.add_style_tag(content="""
            #shell {display:flex;flex-direction:column;height:540px;gap:8px;justify-content:%s}
            #dock {display:contents}
        """ % layout)
        editor = page.locator('[data-composer-input]').first
        editor.focus()
        dock = page.locator('[data-composer-quill=dock]')
        preview = page.locator('[data-composer-quill=proposal-preview]')
        preview.wait_for()
        short = dock.bounding_box()["height"]
        original_height = editor.evaluate("el => el.style.minHeight")
        editor.press("ArrowRight")
        page.wait_for_function("__harness.store().index === 1")
        page.wait_for_timeout(150)
        expanded = dock.bounding_box()["height"]
        cdp = page.context.new_cdp_session(page)
        page.evaluate("""() => {
            const editor = document.querySelector('[data-composer-input]')
            window.editorY = []
            function sample() {
                editorY.push(editor.getBoundingClientRect().top)
                window.imeFrame = requestAnimationFrame(sample)
            }
            sample()
        }""")
        for value in ("p", "pinyin", "", "zhong"):
            cdp.send("Input.imeSetComposition", {"text":value, "selectionStart":len(value), "selectionEnd":len(value)})
            page.wait_for_timeout(140)
        quiet = not preview.is_visible() and not page.locator('[data-composer-quill=text]').is_visible()
        movement = page.evaluate("""() => {
            cancelAnimationFrame(imeFrame)
            return Math.max(...editorY) - Math.min(...editorY)
        }""")
        cdp.send("Input.insertText", {"text":"中文"})
        # The DOM already has the commit, even if the host draft is still empty.
        page.wait_for_timeout(200)
        released = dock.evaluate("el => Math.abs(parseFloat(getComputedStyle(el).marginBlockStart)) < 1")
        ok = (expanded > short + 5 and movement <= 1 and quiet and released
              and editor.evaluate("el => el.style.minHeight") == original_height
              and dock.bounding_box()["height"] <= short + 1 and editor.inner_text() == "中文")
        record("S7h 长预测组字位置 " + mode + " " + layout, ok,
               f"位移={movement:.2f}px 隐藏={quiet} 提交释放={released}")
        cdp.detach()
        page.close()


def verify_peer_dock(browser):
    page = browser.new_page(viewport={"width": 1100, "height": 720})
    page.goto(URL + "?peer-dock=1")
    page.wait_for_function("window.__harnessReady === true")
    page.evaluate("__harness.type('帮我把这段日志整理一下')")
    page.wait_for_selector('[data-composer-quill="proposal-preview"]', timeout=6000)
    page.wait_for_timeout(120)
    geometry = page.evaluate("""() => {
        const box = (selector) => {
            const r = document.querySelector(selector).getBoundingClientRect();
            return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
        };
        const frame = document.querySelector('[data-composer-quill="dock-frame"]');
        const card = document.querySelector('[data-composer-card]');
        const text = document.querySelector('[data-composer-quill="proposal-preview"]').getBoundingClientRect();
        return {
            dock: box('[data-composer-quill="dock"]'),
            peer: box('.peer-dock'),
            frame: box('[data-composer-quill="dock-frame"]'),
            card: box('[data-composer-card]'),
            headerCenter: (text.top + text.bottom) / 2,
            frameDisplay: getComputedStyle(frame).display,
            joined: card.hasAttribute('data-composer-quill-joined'),
        };
    }""")
    peer, frame, card = geometry["peer"], geometry["frame"], geometry["card"]
    aligned = (
        geometry["frameDisplay"] == "block"
        and geometry["joined"]
        and geometry["dock"]["top"] >= peer["bottom"] - 1
        and abs(frame["left"] - card["left"]) <= 1
        and abs(frame["right"] - card["right"]) <= 1
        and abs(frame["bottom"] - card["top"]) <= 2
        and abs(geometry["headerCenter"] - (frame["top"] + frame["bottom"]) / 2) <= 1
    )
    record("S114 宿主进度条在输入框上方时建议栏仍紧贴输入框", aligned,
           f"次序={'进度条→建议栏→输入框' if geometry['dock']['top'] >= peer['bottom'] - 1 else '建议栏→进度条→输入框'} "
           f"外框={geometry['frameDisplay']} 已连接={geometry['joined']} "
           f"间距={card['top'] - frame['bottom']:.1f}px")
    lifecycle = page.evaluate("""async () => {
        const h = window.__harness
        const layerIds = () => document.querySelectorAll('[data-composer-quill="layer"]').length
        const domState = () => {
            const card = document.querySelector('[data-composer-card]')
            const editor = document.querySelector('[data-composer-input]')
            return {
                dock: document.querySelectorAll('[data-composer-quill="dock"]').length,
                layers: layerIds(),
                joined: card.hasAttribute('data-composer-quill-joined'),
                card: card !== null,
                draft: editor?.textContent ?? '',
            }
        }
        const before = { ...domState(), slot: h.slotState() }
        let layersAtRemoval = null
        const observer = new MutationObserver(() => {
            if (!document.querySelector('[data-composer-quill="dock"]')) {
                layersAtRemoval = layerIds()
                observer.disconnect()
            }
        })
        observer.observe(document.body, { childList:true, subtree:true })
        const disabled = h.disableQuill()
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const after = { ...domState(), slot: h.slotState() }
        const notified = h.pushHostDock('late-host', 5000)
        await new Promise(resolve => requestAnimationFrame(resolve))
        const revived = { ...domState(), slot: h.slotState() }
        return { before, disabled, after, notified, revived, layersAtRemoval }
    }""")
    before, after = lifecycle["before"], lifecycle["after"]
    clean_unload = (
        before["dock"] == 1
        and before["layers"] >= 1
        and before["joined"]
        and before["slot"]["listeners"] == 1
        and [entry["id"] for entry in before["slot"]["entries"]] == ["composer-quill"]
        and lifecycle["disabled"]["listeners"] == 0
        and lifecycle["disabled"]["entries"] == []
        and after["dock"] == 0
        and lifecycle["layersAtRemoval"] == 0
        and after["layers"] == 0
        and not after["joined"]
        and after["card"]
        and after["draft"] == "帮我把这段日志整理一下"
        and after["slot"]["listeners"] == 0
        and after["slot"]["entries"] == []
        and lifecycle["notified"] == {"listeners": 0, "entries": []}
        and lifecycle["revived"]["slot"] == {"listeners": 0, "entries": []}
        and lifecycle["revived"]["dock"] == 0
        and lifecycle["revived"]["layers"] == 0
    )
    record("S115 本地停用后 Quill dock 与监听器均被清理且不会被后续槽位变化复活", clean_unload,
           f"移除时图层={lifecycle['layersAtRemoval']} 停用前 dock={before['dock']} 图层={before['layers']} 监听={before['slot']['listeners']} "
           f"停用后 dock={after['dock']} 图层={after['layers']} 监听={after['slot']['listeners']} "
           f"已解除上沿连接={not after['joined']} 宿主输入框保留={after['card']} "
           f"迟到通知后 dock={lifecycle['revived']['dock']} 条目={len(lifecycle['revived']['slot']['entries'])} "
           f"监听={lifecycle['revived']['slot']['listeners']}")
    cycles = page.evaluate("""async () => {
        const h = window.__harness
        const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const dom = () => {
            const card = document.querySelector('[data-composer-card]')
            return {
                dock: document.querySelectorAll('[data-composer-quill="dock"]').length,
                layers: document.querySelectorAll('[data-composer-quill="layer"]').length,
                joined: card.hasAttribute('data-composer-quill-joined'),
            }
        }
        const history = []
        for (let cycle = 1; cycle <= 3; cycle++) {
            const enabledSlot = await h.enableQuill()
            await frames()
            const on = { ...dom(), slot: h.slotState(), enabledSlot }
            const disabledSlot = h.disableQuill()
            await frames()
            const off = { ...dom(), slot: h.slotState(), disabledSlot }
            history.push({ cycle, on, off })
        }
        return history
    }""")
    stable_cycles = len(cycles) == 3 and all(
        cycle["on"]["dock"] == 1
        and cycle["on"]["joined"]
        and cycle["on"]["slot"]["listeners"] == 1
        and [entry["id"] for entry in cycle["on"]["slot"]["entries"]] == ["composer-quill"]
        and cycle["on"]["enabledSlot"] == cycle["on"]["slot"]
        and cycle["off"]["dock"] == 0
        and cycle["off"]["layers"] == 0
        and not cycle["off"]["joined"]
        and cycle["off"]["slot"] == {"listeners": 0, "entries": []}
        and cycle["off"]["disabledSlot"] == cycle["off"]["slot"]
        for cycle in cycles
    )
    record("S116 连续停用启用三轮后 dock 注册条目与槽位监听器不累加", stable_cycles,
           " ".join(f"第{cycle['cycle']}轮：启用后条目{len(cycle['on']['slot']['entries'])}/监听{cycle['on']['slot']['listeners']}"
                    f" → 停用后条目{len(cycle['off']['slot']['entries'])}/监听{cycle['off']['slot']['listeners']}"
                    for cycle in cycles))
    page.close()


def verify_copy_and_model_fallback(browser):
    def inspect_page(models_mode):
        page = browser.new_page(viewport={"width": 760, "height": 900}, locale="zh-CN")
        config = json.dumps(json.dumps({"modelRoute": {"provider": "deepseek", "model": "v4-flash"}}))
        page.add_init_script(f"localStorage.setItem('dsh.composer-quill.config', {config})")
        page.goto(URL)
        page.wait_for_function("window.__harnessReady === true")
        page.evaluate("mode => { __harness.setModelsMode(mode); __harness.showSettings() }", models_mode)
        page.wait_for_function("document.querySelector('[data-composer-quill=settings-model]')?.disabled === true")
        info = page.evaluate("""() => {
            const select = document.querySelector('[data-composer-quill="settings-model"]');
            const capture = document.querySelector('[data-composer-quill="settings-capture"]');
            const settings = document.querySelector('#settings-host');
            return {
                disabled: select.disabled,
                shown: select.options[select.selectedIndex]?.textContent ?? '',
                options: Array.from(select.options).map(option => option.textContent),
                saved: JSON.parse(localStorage.getItem('dsh.composer-quill.config') || '{}').modelRoute,
                settingsText: settings ? settings.textContent : '',
                captureLabel: capture?.getAttribute('aria-label') ?? '',
            };
        }""")
        page.close()
        return info

    failed = inspect_page("fail")
    empty = inspect_page("empty")
    saved = "已保存：deepseek · v4-flash"
    capture = "记录建议片段"
    copy_ok = (
        failed["disabled"]
        and failed["shown"] == saved
        and "模型列表加载失败，仍使用已保存的设置。" in failed["settingsText"]
        and failed["saved"] == {"provider": "deepseek", "model": "v4-flash"}
        and empty["disabled"]
        and empty["shown"] == saved
        and "暂无可选模型，仍使用已保存的设置。" in empty["settingsText"]
        and empty["saved"] == {"provider": "deepseek", "model": "v4-flash"}
        and failed["captureLabel"] == capture
        and "默认关" in failed["settingsText"]
        and "仍可能包含原文或隐私" in failed["settingsText"]
    )
    record("S117 设置新文案准确，模型列表失败或为空时仍显示已保存的固定模型", copy_ok,
           f"加载失败显示={failed['shown']!r} 选项={failed['options']} 保存值={failed['saved']}；"
           f"列表为空显示={empty['shown']!r}；记录开关={failed['captureLabel']!r}")


def learning_features(text, kind):
    """Independent expectation for the six local feature buckets."""
    value = str(text or "")
    length = "xs" if len(value) < 8 else "s" if len(value) < 24 else "m" if len(value) < 48 else "l"
    opener = "punct" if value[:1] in "，。、,.!?！？;；:" else "word"
    greeting = "yes" if re.match(
        r"^(好的|好[，,！!]|嗯|收到|没问题|ok|okay|sure|thanks)(?:[，,。.!！?：:\s]|$)",
        value,
        re.I,
    ) else "no"
    ending = "period" if value[-1:] in ".!?！？。" else "open"
    cjk = sum(1 for ch in value if "\u3000" <= ch <= "\u9fff")
    latin = sum(1 for ch in value if ("A" <= ch <= "Z") or ("a" <= ch <= "z"))
    script = "none" if cjk == 0 and latin == 0 else "zh" if cjk > latin * 2 else "en" if latin > cjk * 2 else "mixed"
    return {
        "kind": f"kind:{kind}",
        "length": f"len:{length}",
        "opener": f"open:{opener}",
        "greeting": f"greet:{greeting}",
        "ending": f"end:{ending}",
        "script": f"script:{script}",
    }


def verify_learning_acceptance(browser):
    """Drive real simulator interactions from empty local prefs to stored outcomes."""
    def fresh():
        page = browser.new_page(viewport={"width": 980, "height": 520})
        page.set_default_timeout(6000)
        page.goto(URL)
        page.wait_for_function("window.__harnessReady === true")
        h(page, "resetLearning()")
        return page

    def h(page, expression):
        return page.evaluate("() => window.__harness." + expression)

    def store(page):
        return page.evaluate("() => JSON.parse(localStorage.getItem('dsh.composer-quill.learning') || '{}')")

    def events(page):
        return [
            call.get("event") for call in h(page, "calls")
            if call.get("event") in ("shown", "adopted", "accepted", "ignored", "undone", "tab-empty")
        ]

    def expected(text, kind, outcomes=1):
        return {bucket: {"shown": outcomes, "accepted": outcomes} for bucket in learning_features(text, kind).values()}

    def ignored(text, kind):
        return {bucket: {"shown": 1, "accepted": 0} for bucket in learning_features(text, kind).values()}

    def evidence(store_value):
        return json.dumps({
            "kind": store_value.get("kind:next") or store_value.get("kind:compose"),
            "length": store_value.get("len:xs") or store_value.get("len:s") or store_value.get("len:m") or store_value.get("len:l"),
            "all": store_value,
        }, ensure_ascii=False)

    def has_positive(value):
        return any(int(entry.get("accepted", 0)) > 0 for entry in value.values())

    def show_next(page):
        h(page, "type('')")
        page.locator('[data-composer-quill="proposal-action"]:visible').first.wait_for(timeout=5000)
        page.wait_for_function("() => __harness.calls.some(call => call.event === 'shown')")
        page.wait_for_timeout(180)
        return h(page, "ghostNow()")["text"]

    def finish_tail(page, draft, expected_tail="，找出报错的那几行。"):
        h(page, "setComposeTiming({first:0, step:20})")
        h(page, "type(" + json.dumps(draft) + ")")
        page.wait_for_function(
            "tail => document.querySelector('[data-composer-quill=text]')?.textContent === tail",
            arg=expected_tail, timeout=6000,
        )
        page.wait_for_timeout(220)
        return h(page, "ghostNow()")["text"]

    # S119: empty-composer next by trusted Tab.
    page = fresh()
    shown = show_next(page)
    before = store(page)
    page.keyboard.press("Tab")
    page.wait_for_function("value => __harness.draft() === value", arg=shown)
    page.wait_for_timeout(180)
    after = store(page)
    names = events(page)
    record(
        "S119 空框 Tab 采纳写入 next 正样本一次",
        shown == "看一下" and before == {} and after == expected(shown, "next")
        and names == ["shown", "adopted"],
        f"建议={shown!r} 事件={names} 计数={evidence(after)}",
    )
    page.close()

    # S120: empty-composer next by real pointer click.
    page = fresh()
    shown = show_next(page)
    before = store(page)
    page.locator('[data-composer-quill="proposal-action"]:visible').first.click()
    page.wait_for_function("value => __harness.draft() === value", arg=shown)
    page.wait_for_timeout(180)
    after = store(page)
    names = events(page)
    pointer = [call for call in h(page, "calls") if call.get("event") == "adopted"]
    record(
        "S120 空框鼠标点击写入 next 正样本一次",
        before == {} and after == expected(shown, "next") and names == ["shown", "adopted"]
        and len(pointer) == 1 and pointer[0].get("via") == "pointer",
        f"建议={shown!r} 事件={names} 路径={pointer[0].get('via') if pointer else None} 计数={evidence(after)}",
    )
    page.close()

    # S121: cycle to the long candidate and accept only that candidate's features.
    page = fresh()
    first = show_next(page)
    page.keyboard.press("ArrowRight")
    page.wait_for_function("value => document.querySelector('[data-composer-quill=text]')?.textContent !== value", arg=first)
    page.wait_for_timeout(180)
    selected = h(page, "ghostNow()")["text"]
    before = store(page)
    page.keyboard.press("Tab")
    page.wait_for_function("value => __harness.draft() === value", arg=selected)
    page.wait_for_timeout(180)
    after = store(page)
    names = events(page)
    record(
        "S121 切到第二候选后只记被选中的长候选",
        selected != first and "len:l" in learning_features(selected, "next").values()
        and before == {} and after == expected(selected, "next")
        and names == ["shown", "adopted"],
        f"首条={first!r} 选中长度={len(selected)} 事件={names} 计数={evidence(after)}",
    )
    page.close()

    # S122: ordinary streaming tail; local prefs start empty and store only the displayed tail's features.
    page = fresh()
    draft = "帮我看下这个报错"
    shown = finish_tail(page, draft)
    before = store(page)
    page.keyboard.press("Tab")
    page.wait_for_function("value => __harness.draft() === value", arg=draft + shown)
    page.wait_for_timeout(180)
    after = store(page)
    names = events(page)
    record(
        "S122 普通尾部补写写入 compose 正样本一次",
        shown == "，找出报错的那几行。" and before == {} and after == expected(shown, "compose")
        and names == ["shown", "adopted"],
        f"显示尾巴={shown!r} 事件={names} 计数={evidence(after)}",
    )
    page.close()

    # S123: whole-draft rewrite; score the displayed replacement, not the applied full draft.
    page = fresh()
    h(page, "setComposeTiming({first:0, step:20})")
    draft = "帮我看下这段曰志"
    rewrite = "帮我把这段日志整理一下，找出报错的那几行。"
    h(page, "type(" + json.dumps(draft) + ")")
    page.wait_for_function(
        "value => document.querySelector('[data-composer-quill=proposal-preview]')?.innerText === value",
        arg=rewrite, timeout=6000,
    )
    page.wait_for_timeout(220)
    displayed = page.locator('[data-composer-quill="proposal-preview"]').inner_text()
    before = store(page)
    page.keyboard.press("Tab")
    page.wait_for_function("value => __harness.draft() === value", arg=displayed)
    page.wait_for_timeout(180)
    after = store(page)
    names = events(page)
    record(
        "S123 整段改写写入 compose 正样本一次",
        before == {} and displayed == rewrite and after == expected(displayed, "compose")
        and names == ["shown", "adopted"],
        f"显示改写={displayed!r} 事件={names} 计数={evidence(after)}",
    )
    page.close()

    # S124/S125: dismissal stays a single negative sample, never a positive.
    page = fresh()
    shown = show_next(page)
    page.keyboard.press("Escape")
    page.wait_for_timeout(180)
    after = store(page)
    names = events(page)
    record(
        "S124 空框 Esc 保留 next 负样本",
        shown == "看一下" and h(page, "draft()") == "" and after == ignored(shown, "next")
        and names == ["shown", "ignored"],
        f"事件={names} 计数={evidence(after)}",
    )
    page.close()

    page = fresh()
    draft = "帮我看下这个报错"
    shown = finish_tail(page, draft)
    page.keyboard.press("Escape")
    page.wait_for_timeout(180)
    after = store(page)
    names = events(page)
    record(
        "S125 普通补写 Esc 保留 compose 负样本",
        h(page, "draft()") == draft and after == ignored(shown, "compose")
        and names == ["shown", "ignored"],
        f"事件={names} 计数={evidence(after)}",
    )
    page.close()

    # S126: plugin undo keeps the original positive learning sample and telemetry semantics.
    page = fresh()
    shown = show_next(page)
    page.keyboard.press("Tab")
    page.wait_for_function("value => __harness.draft() === value", arg=shown)
    accepted_store = store(page)
    page.locator('[data-composer-quill="undo-action"]:visible').click()
    page.wait_for_function("() => __harness.draft() === ''")
    page.wait_for_timeout(180)
    after = store(page)
    names = events(page)
    record(
        "S126 撤销不冲减也不重复记录已采纳正样本",
        accepted_store == expected(shown, "next") and after == accepted_store
        and names == ["shown", "adopted", "undone"],
        f"事件={names} 采纳后={evidence(accepted_store)} 撤销后={evidence(after)}",
    )
    page.close()

    # S127: a refused host write never reaches afterInsert and never scores.
    checks = []
    page = fresh()
    shown = show_next(page)
    h(page, "failNextWrite('insert')")
    page.keyboard.press("Tab")
    page.wait_for_timeout(200)
    first_names = events(page)
    first_store = store(page)
    checks.append(h(page, "draft()") == "" and first_store == {} and not has_positive(first_store)
                  and "adopted" not in first_names)
    page.close()
    page = fresh()
    h(page, "setComposeTiming({first:0, step:20})")
    h(page, "type('帮我看下这段曰志')")
    page.wait_for_function("document.querySelector('[data-composer-quill=proposal-action]')?.innerText.includes('采用改写')")
    page.wait_for_timeout(220)
    h(page, "failNextWrite('setDraft')")
    page.keyboard.press("Tab")
    page.wait_for_timeout(200)
    second_names = events(page)
    second_store = store(page)
    checks.append(h(page, "draft()") == "帮我看下这段曰志" and second_store == {} and not has_positive(second_store)
                  and "adopted" not in second_names)
    page.close()
    record(
        "S127 宿主写入失败不记正样本",
        all(checks),
        f"插入失败事件={first_names} 存储={first_store}；改写失败事件={second_names} 存储={second_store}",
    )

    # S128: non-collapsed selection blocks compose acceptance and scoring.
    page = fresh()
    draft = "帮我看下这个报错"
    shown = finish_tail(page, draft)
    page.evaluate("""() => {
        const node = document.querySelector('[data-composer-input]').firstChild
        const range = document.createRange()
        range.setStart(node, 0)
        range.setEnd(node, 2)
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
    }""")
    page.keyboard.press("Tab")
    page.wait_for_timeout(200)
    after = store(page)
    names = events(page)
    record(
        "S128 选区阻塞采纳不记正样本",
        h(page, "draft()") == draft and after == {} and not has_positive(after) and "adopted" not in names,
        f"灰字={shown!r} 事件={names} 草稿={h(page, 'draft()')!r} 存储={after}",
    )
    page.close()

    # S129: active IME composition does not accept or score.
    page = fresh()
    shown = show_next(page)
    page.evaluate("() => document.querySelector('[data-composer-input]').dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}))")
    page.wait_for_timeout(120)
    page.keyboard.press("Tab")
    page.wait_for_timeout(200)
    after = store(page)
    names = events(page)
    record(
        "S129 输入法组字期间不记正样本",
        h(page, "draft()") == "" and after == {} and not has_positive(after) and "adopted" not in names,
        f"建议={shown!r} 事件={names} 存储={after}",
    )
    page.close()

    # S130: a blocking modal leaves the draft and learning untouched.
    page = fresh()
    shown = show_next(page)
    page.evaluate("""() => {
        const modal = document.createElement('div')
        modal.id = 'learning-cover'
        modal.setAttribute('role', 'dialog')
        modal.style.cssText = 'position:fixed;inset:0;background:white;z-index:9999'
        document.body.append(modal)
    }""")
    page.keyboard.press("Tab")
    page.wait_for_timeout(200)
    after = store(page)
    names = events(page)
    record(
        "S130 弹窗遮挡期间不记正样本",
        h(page, "draft()") == "" and after == {} and not has_positive(after) and "adopted" not in names,
        f"建议={shown!r} 事件={names} 存储={after}",
    )
    page.close()

    # S131: a read-only composer (the sending shape) does not accept or score.
    page = fresh()
    shown = show_next(page)
    page.evaluate("() => document.querySelector('[data-composer-input]').setAttribute('contenteditable', 'false')")
    page.keyboard.press("Tab")
    page.wait_for_timeout(200)
    after = store(page)
    names = events(page)
    record(
        "S131 发送只读输入框不记正样本",
        h(page, "draft()") == "" and after == {} and not has_positive(after) and "adopted" not in names,
        f"建议={shown!r} 事件={names} 存储={after}",
    )
    page.close()

    # S132: a candidate changed ahead of React is accepted from the fresh draft; the
    # stale remembered full tail must not be credited as if the whole tail were taken.
    page = fresh()
    draft = "帮我看下这个报错"
    complete = finish_tail(page, draft)
    inserted = page.evaluate("""() => {
        const h = window.__harness
        h.typeAhead('帮我看下这个报错，找')
        h.accept(false)
        return window.__harnessInserted
    }""")
    page.wait_for_timeout(220)
    after = store(page)
    names = events(page)
    record(
        "S132 过期展示不把较短的实际补全记成正样本",
        inserted == "出报错的那几行。" and inserted != complete
        and h(page, "draft()") == draft + complete and after == {} and not has_positive(after)
        and names == ["shown", "adopted"],
        f"原显示={complete!r} 实际插入={inserted!r} 事件={names} 存储={after}",
    )
    page.close()

    # S133: accepting during a stream credits the partial tail actually shown and inserted.
    page = fresh()
    h(page, "setComposeTiming({first:0, step:900})")
    draft = "请核对这段模拟输出"
    h(page, "type(" + json.dumps(draft) + ")")
    page.wait_for_function("() => Boolean(document.querySelector('[data-composer-quill=text]')?.textContent)")
    page.wait_for_timeout(140)
    shown = h(page, "ghostNow()")["text"]
    assert shown and len(shown) < len("，找出报错的那几行。"), shown
    page.keyboard.press("Tab")
    page.wait_for_function("value => __harness.draft() === value", arg=draft + shown)
    # Let the cancelled tail finish arriving if cancellation regressed: late
    # frames must not turn the one early acceptance into a second sample.
    page.wait_for_timeout(1000)
    after = store(page)
    names = events(page)
    record(
        "S133 流式早采纳写入当前所见尾巴的正样本",
        after == expected(shown, "compose") and names == ["shown", "adopted"]
        and h(page, "draft()") == draft + shown,
        f"所见尾巴={shown!r} 事件={names} 计数={evidence(after)}",
    )
    page.close()

    # S134: history completion already belonged to learnedShown; a successful Tab now
    # reaches the same compose buckets. Telemetry has no shown id for history, listed separately.
    page = fresh()
    h(page, "setComposeMode('stall')")
    draft = "帮我把这段日志"
    h(page, "type(" + json.dumps(draft) + ")")
    page.wait_for_function("() => Boolean(document.querySelector('[data-composer-quill=text]')?.textContent)")
    page.wait_for_timeout(320)
    shown = h(page, "ghostNow()")["text"]
    before = store(page)
    page.keyboard.press("Tab")
    page.wait_for_function("value => __harness.draft() === value", arg=draft + shown)
    page.wait_for_timeout(180)
    after = store(page)
    names = events(page)
    record(
        "S134 历史补全采纳沿用既有 compose 正样本口径",
        shown == "整理一下，找出报错的那几行" and before == {} and after == expected(shown, "compose")
        and names == ["adopted"],
        f"历史尾巴={shown!r} 事件={names} 计数={evidence(after)}（历史无 shown id，另列）",
    )
    page.close()

    # S135: the same candidate text in two independently mounted Sessions scores once
    # per real acceptance, never twice for one action and never from the previous Dock.
    page = fresh()
    first = show_next(page)
    page.keyboard.press("Tab")
    page.wait_for_function("value => __harness.draft() === value", arg=first)
    page.wait_for_timeout(150)
    one = store(page)
    first_events = events(page)
    h(page, "type('')")
    page.wait_for_function("() => __harness.draft() === ''")
    h(page, "setSession('s-learning-b')")
    page.wait_for_function("() => __harness.store()?.sessionId === 's-learning-b' && Boolean(document.querySelector('[data-composer-quill=text]')?.textContent)")
    page.wait_for_timeout(180)
    second = h(page, "ghostNow()")["text"]
    count_before = len(h(page, "calls"))
    page.keyboard.press("Tab")
    page.wait_for_function("value => __harness.draft() === value", arg=second)
    page.wait_for_timeout(180)
    two = store(page)
    second_events = [call.get("event") for call in h(page, "calls")[count_before:]
                     if call.get("event") in ("adopted", "accepted", "ignored")]
    record(
        "S135 同文本换会话各自只记一次正样本",
        first == second == "看一下" and one == expected(first, "next")
        and two == expected(first, "next", outcomes=2)
        and first_events == ["shown", "adopted"] and second_events == ["adopted"],
        f"首会话事件={first_events} 第二会话事件={second_events} 计数={evidence(two)}",
    )
    page.close()

    # S136: ArrowRight and Tab in the same task accept the old candidate; only its
    # short-text features are credited, never the not-yet-committed second candidate.
    page = fresh()
    first = show_next(page)
    page.evaluate("() => { __harness.press({key:'ArrowRight'}); __harness.accept(false) }")
    page.wait_for_timeout(220)
    after = store(page)
    names = events(page)
    record(
        "S136 快速切候选同任务只记实际被采纳的旧候选",
        h(page, "draft()") == first and after == expected(first, "next")
        and "len:xs" in after and "len:l" not in after and names == ["shown", "adopted"],
        f"首条={first!r} 事件={names} 计数={evidence(after)}",
    )
    page.close()


def verify_learning_visibility(browser):
    """Only a concrete candidate that actually reached the screen may be learned."""
    def fresh(hidden=False):
        page = browser.new_page(viewport={"width": 980, "height": 520})
        page.set_default_timeout(6000)
        initial = "hidden" if hidden else "visible"
        page.add_init_script("""(() => {
            const probe = window.__learningVisibility = {
                state: sessionStorage.getItem('__learningHiddenReload') === '1' ? 'hidden' : %s
            }
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => probe.state })
        })()""" % json.dumps(initial))
        page.goto(URL)
        page.wait_for_function("window.__harnessReady === true")
        h(page, "resetLearning()")
        return page

    def h(page, expression, arg=None):
        if arg is None:
            return page.evaluate("() => window.__harness." + expression)
        return page.evaluate("arg => window.__harness." + expression, arg)

    def store(page):
        return page.evaluate("() => JSON.parse(localStorage.getItem('dsh.composer-quill.learning') || '{}')")

    def events(page):
        return [
            call for call in h(page, "calls")
            if call.get("event") in ("shown", "adopted", "accepted", "ignored", "undone", "tab-empty")
        ]

    def event_names(page):
        return [call.get("event") for call in events(page)]

    def shown_count(page):
        return event_names(page).count("shown")

    def expected(text, kind, outcomes=1):
        return {bucket: {"shown": outcomes, "accepted": outcomes} for bucket in learning_features(text, kind).values()}

    def ignored(text, kind):
        return {bucket: {"shown": 1, "accepted": 0} for bucket in learning_features(text, kind).values()}

    def evidence(value):
        return json.dumps(value, ensure_ascii=False)

    def visibility(page, state):
        page.evaluate("""state => {
            window.__learningVisibility.state = state
            document.dispatchEvent(new Event('visibilitychange'))
        }""", state)
        page.wait_for_timeout(140)

    def wait_next(page):
        page.wait_for_function("() => Boolean(document.querySelector('[data-composer-quill=text]')?.textContent)")
        page.wait_for_timeout(300)
        return h(page, "ghostNow()")["text"]

    def show_next(page):
        h(page, "type('')")
        return wait_next(page)

    # S137-S139: hidden from the start never obtains eligibility; actions themselves stay intact.
    page = fresh(hidden=True)
    shown = show_next(page)
    before = store(page)
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    after = store(page)
    record(
        "S137 从未可见的建议在回合开始不计负样本",
        shown == "看一下" and before == {} and after == {} and shown_count(page) == 0,
        f"事件={event_names(page)} 回合前={before} 回合后={after}",
    )
    page.close()

    page = fresh(hidden=True)
    shown = show_next(page)
    page.keyboard.press("Escape")
    page.wait_for_timeout(220)
    after = store(page)
    names = event_names(page)
    record(
        "S138 从未可见的建议按 Esc 不记负样本也不伪造 shown",
        shown == "看一下" and h(page, "ghostNow()") is None and after == {}
        and names.count("shown") == 0 and "adopted" not in names and "ignored" in names,
        f"事件={names} 存储={after}",
    )
    page.close()

    page = fresh(hidden=True)
    shown = show_next(page)
    before = store(page)
    h(page, "accept(false)")
    page.wait_for_timeout(220)
    after = store(page)
    names = event_names(page)
    record(
        "S139 从未可见的建议程序化采纳不记正样本但动作照常",
        before == {} and h(page, "draft()") == shown and after == {}
        and names.count("adopted") == 1 and names.count("shown") == 0 and "accepted" not in names,
        f"草稿={h(page, 'draft()')!r} 事件={names} 存储={after}",
    )
    page.close()

    # S140-S141: becoming visible qualifies once; the model shown is still reported once.
    page = fresh(hidden=True)
    shown = show_next(page)
    visibility(page, "visible")
    page.keyboard.press("Tab")
    page.wait_for_function("value => __harness.draft() === value", arg=shown)
    page.wait_for_timeout(220)
    after = store(page)
    names = event_names(page)
    record(
        "S140 隐藏后恢复可见并采纳只记一次 next 正样本",
        after == expected(shown, "next") and names == ["shown", "adopted"],
        f"事件={names} 计数={evidence(after)}",
    )
    page.close()

    page = fresh(hidden=True)
    shown = show_next(page)
    visibility(page, "visible")
    page.keyboard.press("Escape")
    page.wait_for_timeout(220)
    after = store(page)
    names = event_names(page)
    record(
        "S141 隐藏后恢复可见按 Esc 只记一次 next 负样本",
        after == ignored(shown, "next") and names == ["shown", "ignored"],
        f"事件={names} 计数={evidence(after)}",
    )
    page.close()

    # S142-S143: qualification persists for the same visible content after hiding,
    # but an accepted showing is consumed and cannot later add a rejection.
    page = fresh()
    seen = show_next(page)
    visibility(page, "hidden")
    h(page, "sendTurn()")
    page.wait_for_timeout(700)
    first = store(page)
    page.wait_for_timeout(1000)
    second = store(page)
    record(
        "S142 已见 A 后隐藏且内容未变回合开始至多一次负样本",
        first == ignored(seen, "next") and second == first,
        f"第一次={evidence(first)} 稍后={evidence(second)}",
    )
    page.close()

    page = fresh()
    seen = show_next(page)
    visibility(page, "visible")
    page.keyboard.press("Tab")
    page.wait_for_function("value => __harness.draft() === value", arg=seen)
    page.wait_for_timeout(220)
    accepted = store(page)
    visibility(page, "hidden")
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    after = store(page)
    record(
        "S143 已采纳后隐藏并开始回合不补负样本",
        accepted == expected(seen, "next") and after == accepted and "adopted" in event_names(page),
        f"采纳后={evidence(accepted)} 隐藏回合后={evidence(after)} 事件={event_names(page)}",
    )
    page.close()

    # S144-S145: the same model id carries several candidates. Once hidden, B is a
    # new content version and cannot inherit A's qualification.
    page = fresh()
    first = show_next(page)
    visibility(page, "visible")
    visibility(page, "hidden")
    h(page, "press({key:'ArrowRight'})")
    page.wait_for_function("value => document.querySelector('[data-composer-quill=text]')?.textContent !== value", arg=first)
    page.wait_for_timeout(220)
    selected = h(page, "ghostNow()")["text"]
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    after = store(page)
    record(
        "S144 同 ID 隐藏切到未见 B 后回合开始不计 A 或 B 的负样本",
        selected != first and after == {} and shown_count(page) == 1,
        f"A={first!r} B长度={len(selected)} 事件={event_names(page)} 存储={after}",
    )
    page.close()

    page = fresh()
    first = show_next(page)
    visibility(page, "visible")
    visibility(page, "hidden")
    h(page, "press({key:'ArrowRight'})")
    page.wait_for_function("value => document.querySelector('[data-composer-quill=text]')?.textContent !== value", arg=first)
    page.wait_for_timeout(220)
    selected = h(page, "ghostNow()")["text"]
    visibility(page, "visible")
    page.wait_for_timeout(160)
    page.keyboard.press("Tab")
    page.wait_for_function("value => __harness.draft() === value", arg=selected)
    page.wait_for_timeout(220)
    after = store(page)
    names = event_names(page)
    record(
        "S145 同 ID 隐藏切 B 后恢复可见只给实际采纳的 B 记正样本",
        after == expected(selected, "next") and "len:l" in after and "len:xs" not in after
        and names.count("shown") == 1 and names.count("adopted") == 1,
        f"事件={names} 选中长度={len(selected)} 计数={evidence(after)}",
    )
    page.close()

    # S146-S147: a visible streaming prefix does not lend its qualification to a
    # later unseen final text. Restoring visibility must credit the final features.
    page = fresh(hidden=True)
    draft = "请核对这段模拟输出"
    complete = "，找出报错的那几行。"
    h(page, "setComposeTiming({first:0, step:900})")
    h(page, "type(" + json.dumps(draft) + ")")
    page.wait_for_function("() => Boolean(document.querySelector('[data-composer-quill=text]')?.textContent)")
    page.wait_for_timeout(140)
    short = h(page, "ghostNow()")["text"]
    visibility(page, "visible")
    page.wait_for_timeout(220)
    visibility(page, "hidden")
    page.wait_for_function("value => document.querySelector('[data-composer-quill=text]')?.textContent === value", arg=complete, timeout=6000)
    page.keyboard.press("Escape")
    page.wait_for_timeout(240)
    after = store(page)
    record(
        "S146 只见流式短尾后隐藏增长为未见全文按 Esc 不计负样本",
        short != complete and after == {} and shown_count(page) == 1 and "adopted" not in event_names(page),
        f"短尾={short!r} 全文={complete!r} 事件={event_names(page)} 存储={after}",
    )
    page.close()

    page = fresh(hidden=True)
    h(page, "setComposeTiming({first:0, step:900})")
    h(page, "type(" + json.dumps(draft) + ")")
    page.wait_for_function("() => Boolean(document.querySelector('[data-composer-quill=text]')?.textContent)")
    page.wait_for_timeout(140)
    short = h(page, "ghostNow()")["text"]
    visibility(page, "visible")
    page.wait_for_timeout(220)
    visibility(page, "hidden")
    page.wait_for_function("value => document.querySelector('[data-composer-quill=text]')?.textContent === value", arg=complete, timeout=6000)
    visibility(page, "visible")
    page.wait_for_timeout(180)
    page.keyboard.press("Tab")
    page.wait_for_function("value => __harness.draft() === value", arg=draft + complete)
    page.wait_for_timeout(220)
    after = store(page)
    names = event_names(page)
    record(
        "S147 短尾后隐藏增长为全文，恢复可见采纳按全文特征只记一次",
        short != complete and after == expected(complete, "compose")
        and "len:s" in after and "len:xs" not in after and "end:period" in after and "end:open" not in after
        and names.count("shown") == 1 and names.count("adopted") == 1,
        f"短尾={short!r} 事件={names} 计数={evidence(after)}",
    )
    page.close()

    # S148-S150: history has no model id. Its actual preview still gates learning;
    # compose classification is unchanged and no model shown is manufactured.
    page = fresh(hidden=True)
    h(page, "setComposeMode('stall')")
    hidden_draft = "帮我把这段日志"
    h(page, "type(" + json.dumps(hidden_draft) + ")")
    page.wait_for_function("() => Boolean(document.querySelector('[data-composer-quill=text]')?.textContent)")
    page.wait_for_timeout(300)
    hidden_tail = h(page, "ghostNow()")["text"]
    page.keyboard.press("Escape")
    page.wait_for_timeout(220)
    after = store(page)
    record(
        "S148 无 ID 历史从未可见时 Esc 不计学习也不新增模型 shown",
        after == {} and shown_count(page) == 0 and "ignored" in event_names(page),
        f"尾巴={hidden_tail!r} 事件={event_names(page)} 存储={after}",
    )
    page.close()

    page = fresh(hidden=True)
    h(page, "setComposeMode('stall')")
    h(page, "type(" + json.dumps(hidden_draft) + ")")
    page.wait_for_function("() => Boolean(document.querySelector('[data-composer-quill=text]')?.textContent)")
    page.wait_for_timeout(300)
    history_tail = h(page, "ghostNow()")["text"]
    visibility(page, "visible")
    page.keyboard.press("Escape")
    page.wait_for_timeout(220)
    after = store(page)
    record(
        "S149 无 ID 历史恢复可见后 Esc 记一次 compose 负样本且无模型 shown",
        history_tail == "整理一下，找出报错的那几行" and after == ignored(history_tail, "compose")
        and shown_count(page) == 0 and event_names(page) == ["ignored"],
        f"事件={event_names(page)} 计数={evidence(after)}",
    )
    page.close()

    page = fresh(hidden=True)
    h(page, "setComposeMode('stall')")
    h(page, "type(" + json.dumps(hidden_draft) + ")")
    page.wait_for_function("() => Boolean(document.querySelector('[data-composer-quill=text]')?.textContent)")
    page.wait_for_timeout(300)
    visibility(page, "visible")
    visibility(page, "hidden")
    h(page, "type('帮我把这段日志按')")
    page.wait_for_function("() => document.querySelector('[data-composer-quill=text]')?.textContent === '时间排好，并标出错误行'")
    page.wait_for_timeout(240)
    hidden_tail = h(page, "ghostNow()")["text"]
    page.keyboard.press("Escape")
    page.wait_for_timeout(220)
    after = store(page)
    record(
        "S150 历史建议隐藏期间被替换，新尾巴不继承旧资格",
        hidden_tail == "时间排好，并标出错误行" and after == {} and shown_count(page) == 0,
        f"替换尾巴={hidden_tail!r} 事件={event_names(page)} 存储={after}",
    )
    page.close()

    # S151/S156: cached restoration gets fresh refs. Visible restoration can learn
    # once; a hidden restoration never inherits the old page's qualification.
    page = fresh()
    cached = show_next(page)
    page.reload()
    page.wait_for_function("window.__harnessReady === true")
    page.wait_for_timeout(1500)
    restored_id = h(page, "ghostId()")
    page.locator('[data-composer-input]').focus()
    page.keyboard.press("Tab")
    page.wait_for_function("value => __harness.draft() === value", arg=cached)
    page.wait_for_timeout(220)
    after = store(page)
    page_events = events(page)
    record(
        "S151 缓存恢复后可见采纳仍记一次 next 正样本",
        cached == "看一下" and restored_id.startswith("restored-") and after == expected(cached, "next")
        and sum(call.get("event") == "shown" for call in page_events) == 1
        and sum(call.get("event") == "adopted" for call in page_events) == 1,
        f"恢复ID={restored_id!r} 事件={[call.get('event') for call in page_events]} 计数={evidence(after)}",
    )
    page.close()

    page = fresh()
    cached = show_next(page)
    page.evaluate("sessionStorage.setItem('__learningHiddenReload', '1')")
    page.reload()
    page.wait_for_function("window.__harnessReady === true")
    page.wait_for_timeout(1500)
    restored_id = h(page, "ghostId()")
    before = store(page)
    h(page, "accept(false)")
    page.wait_for_timeout(220)
    after = store(page)
    names = event_names(page)
    record(
        "S156 缓存恢复在隐藏状态下采纳不继承旧资格也不记正样本",
        cached == "看一下" and restored_id.startswith("restored-") and before == {} and after == {}
        and h(page, "draft()") == cached and names.count("adopted") == 1 and names.count("shown") == 0,
        f"恢复ID={restored_id!r} 事件={names} 存储={after}",
    )
    page.close()

    # S152: outside the viewport: the accept still writes and emits adopted, but no
    # shown text reached the user and learning stays untouched.
    page = fresh(hidden=True)
    shown = show_next(page)
    page.add_style_tag(content="""[data-composer-quill="dock-suggestion"], [data-composer-quill="text"] {
        position: fixed !important; left: -9999px !important; top: -9999px !important;
        width: 10px !important; height: 10px !important;
    }""")
    visibility(page, "visible")
    page.wait_for_timeout(200)
    before = store(page)
    h(page, "accept(false)")
    page.wait_for_timeout(220)
    after = store(page)
    names = event_names(page)
    record(
        "S152 预览在视口外时采纳照常但不记学习正样本",
        shown == "看一下" and before == {} and after == {} and h(page, "draft()") == shown
        and names.count("adopted") == 1 and names.count("shown") == 0,
        f"草稿={h(page, 'draft()')!r} 事件={names} 存储={after}",
    )
    page.close()

    # S153: modal occlusion blocks qualification even once page visibility returns;
    # removal actually exposes the preview and then one acceptance scores.
    page = fresh(hidden=True)
    shown = show_next(page)
    page.evaluate("""() => {
        const modal = document.createElement('div')
        modal.id = 'learning-visibility-cover'
        modal.setAttribute('role', 'dialog')
        modal.style.cssText = 'position:fixed;inset:0;background:white;z-index:9999'
        document.body.append(modal)
    }""")
    visibility(page, "visible")
    page.wait_for_timeout(200)
    blocked_store = store(page)
    h(page, "accept(false)")
    page.wait_for_timeout(180)
    blocked_draft = h(page, "draft()")
    page.evaluate("() => document.querySelector('#learning-visibility-cover')?.remove()")
    page.wait_for_timeout(450)
    page.locator('[data-composer-input]').focus()
    page.keyboard.press("Tab")
    page.wait_for_function("value => __harness.draft() === value", arg=shown)
    page.wait_for_timeout(220)
    after = store(page)
    names = event_names(page)
    record(
        "S153 弹窗遮挡期间不取得资格，解除后可见采纳只记一次",
        blocked_store == {} and blocked_draft == "" and after == expected(shown, "next")
        and names.count("shown") == 1 and names.count("adopted") == 1,
        f"遮挡中存储={blocked_store} 草稿={blocked_draft!r} 解除后事件={names} 计数={evidence(after)}",
    )
    page.close()

    # S154: returning to a visible tab during IME composition does not qualify;
    # a turn start in that state records no rejection.
    page = fresh(hidden=True)
    shown = show_next(page)
    page.evaluate("() => document.querySelector('[data-composer-input]').dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}))")
    visibility(page, "visible")
    page.wait_for_timeout(220)
    before = store(page)
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    after = store(page)
    record(
        "S154 组字期间恢复可见不取得资格，随后回合开始不计负样本",
        shown == "看一下" and before == {} and after == {} and "adopted" not in event_names(page),
        f"事件={event_names(page)} 存储={after}",
    )
    page.close()

    # S155: same visible text returning under a new model id gets no inherited
    # qualification while hidden; only the earlier explicitly visible h1 is learned.
    page = fresh()
    first = show_next(page)
    first_id = h(page, "ghostId()")
    page.keyboard.press("Escape")
    page.wait_for_timeout(220)
    baseline = store(page)
    visibility(page, "hidden")
    page.keyboard.press("Control+Shift+Space")
    page.wait_for_function("id => __harness.ghostId() !== id && Boolean(document.querySelector('[data-composer-quill=text]')?.textContent)", arg=first_id)
    second_id = h(page, "ghostId()")
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    after = store(page)
    record(
        "S155 相同文本的新 ID 在隐藏期间出现不继承旧候选资格",
        first == "看一下" and second_id != first_id and baseline == ignored(first, "next") and after == baseline,
        f"旧ID={first_id!r} 新ID={second_id!r} 事件={event_names(page)} 计数={evidence(after)}",
    )
    page.close()

    # S157: two pages share one origin/localStorage. Instrument only this page's
    # setItem call and record which page really wrote, not just the shared final value.
    writer = browser.new_context(viewport={"width": 980, "height": 520})
    writer.add_init_script("""(() => {
        const original = Storage.prototype.setItem
        window.__learningWrites = []
        Storage.prototype.setItem = function (key, value) {
            if (this === window.localStorage && key === 'dsh.composer-quill.learning') {
                const before = this.getItem(key)
                const result = original.call(this, key, value)
                const counts = raw => {
                    try {
                        const data = JSON.parse(raw || '{}')
                        return {
                            kindNext: data['kind:next'] || null,
                            kindCompose: data['kind:compose'] || null,
                            totalShown: Object.values(data).reduce((n, entry) => n + Number(entry.shown || 0), 0),
                            totalAccepted: Object.values(data).reduce((n, entry) => n + Number(entry.accepted || 0), 0),
                        }
                    } catch { return null }
                }
                window.__learningWrites.push({ key, before: counts(before), after: counts(value), result: result === undefined })
            }
            return result
        }
    })()""")
    page_a = writer.new_page()
    page_a.set_default_timeout(6000)
    page_a.goto(URL)
    page_a.wait_for_function("window.__harnessReady === true")
    page_b = writer.new_page()
    page_b.set_default_timeout(6000)
    page_b.add_init_script("""(() => {
        const probe = window.__learningVisibility = { state: 'hidden' }
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => probe.state })
    })()""")
    page_b.goto(URL)
    page_b.wait_for_function("window.__harnessReady === true")
    h(page_a, "resetLearning()")
    page_a.evaluate("localStorage.removeItem('dsh.composer-quill.learning')")
    page_a.evaluate("window.__learningWrites = []")
    page_b.evaluate("window.__learningWrites = []")
    h(page_a, "type('')")
    page_b.wait_for_function("() => Boolean(document.querySelector('[data-composer-quill=text]')?.textContent)")
    page_a.wait_for_timeout(550)
    h(page_a, "sendTurn()")
    page_a.wait_for_timeout(600)
    a_writes = page_a.evaluate("window.__learningWrites")
    b_writes = page_b.evaluate("window.__learningWrites")
    first_shared = store(page_a)
    first_ok = (
        len(a_writes) == 1 and b_writes == [] and a_writes[0].get("result") is True
        and a_writes[0]["before"]["totalShown"] == 0 and a_writes[0]["after"]["totalShown"] == 6
        and a_writes[0]["after"]["kindNext"] == {"shown": 1, "accepted": 0}
        and first_shared == ignored("看一下", "next")
    )
    page_a.evaluate("localStorage.removeItem('dsh.composer-quill.learning'); window.__learningWrites = []")
    page_b.evaluate("window.__learningWrites = []")
    h(page_b, "sendTurn()")
    page_b.wait_for_timeout(600)
    hidden_a = page_a.evaluate("window.__learningWrites")
    hidden_b = page_b.evaluate("window.__learningWrites")
    hidden_shared = store(page_b)
    hidden_ok = hidden_a == [] and hidden_b == [] and hidden_shared == {}
    page_b.evaluate("""() => {
        window.__learningVisibility.state = 'visible'
        document.dispatchEvent(new Event('visibilitychange'))
    }""")
    h(page_b, "setRunning(false)")
    h(page_b, "type('')")
    page_b.wait_for_function("() => Boolean(document.querySelector('[data-composer-quill=text]')?.textContent)")
    page_b.wait_for_timeout(550)
    page_a.evaluate("window.__learningWrites = []")
    page_b.evaluate("window.__learningWrites = []")
    page_b.keyboard.press("Escape")
    page_b.wait_for_timeout(300)
    visible_a = page_a.evaluate("window.__learningWrites")
    visible_b = page_b.evaluate("window.__learningWrites")
    visible_shared = store(page_a)
    visible_ok = (
        visible_a == [] and len(visible_b) == 1 and visible_b[0].get("result") is True
        and visible_b[0]["before"]["totalShown"] == 0 and visible_b[0]["after"]["totalShown"] == 6
        and visible_b[0]["after"]["kindNext"] == {"shown": 1, "accepted": 0}
        and visible_shared == ignored("看一下", "next")
    )
    record(
        "S157 双页共享存储时逐页观察实际写入来源与可见状态",
        first_ok and hidden_ok and visible_ok,
        f"A=visible B=hidden 可见A写入 {len(a_writes)} 次/B {len(b_writes)} 次 变化 "
        f"{a_writes[0]['before']['totalShown'] if a_writes else '?'}→{a_writes[0]['after']['totalShown'] if a_writes else '?'}；"
        f"隐藏B写入 A {len(hidden_a)}/B {len(hidden_b)} 次 值={hidden_shared}；"
        f"恢复可见B的Esc写入 A {len(visible_a)}/B {len(visible_b)} 次 变化 "
        f"{visible_b[0]['before']['totalShown'] if visible_b else '?'}→{visible_b[0]['after']['totalShown'] if visible_b else '?'} 值={visible_shared}",
    )
    writer.close()


def verify_learning_window(browser):
    """The turn-start learning window starts at first exposure, not on repaint."""
    def fresh(hidden=False):
        page = browser.new_page(viewport={"width": 980, "height": 520})
        page.set_default_timeout(6000)
        page.add_init_script("""(() => {
            const realNow = Date.now.bind(Date)
            window.__learningClock = { offset: 0 }
            Date.now = () => realNow() + window.__learningClock.offset
            const original = Storage.prototype.setItem
            window.__learningWrites = []
            Storage.prototype.setItem = function (key, value) {
                const result = original.call(this, key, value)
                if (this === window.localStorage && key === 'dsh.composer-quill.learning') {
                    let parsed = {}
                    try { parsed = JSON.parse(value) } catch {}
                    window.__learningWrites.push({
                        at: Date.now(),
                        kindNext: parsed['kind:next'] || null,
                    })
                }
                return result
            }
        })()""")
        initial_visibility = "hidden" if hidden else "visible"
        page.add_init_script("""(() => {
            const probe = window.__learningVisibility = { state: %s }
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => probe.state })
        })()""" % json.dumps(initial_visibility))
        page.goto(URL)
        page.wait_for_function("window.__harnessReady === true")
        h(page, "resetLearning()")
        page.evaluate("window.__learningWrites = []")
        return page

    def h(page, expression):
        return page.evaluate("() => window.__harness." + expression)

    def store(page):
        return page.evaluate("() => JSON.parse(localStorage.getItem('dsh.composer-quill.learning') || '{}')")

    def writes(page):
        return page.evaluate("() => window.__learningWrites")

    def shown_count(page):
        return sum(1 for call in h(page, "calls") if call.get("event") == "shown")

    def candidate(page):
        now = h(page, "ghostNow()")
        return {"id": h(page, "ghostId()"), "text": now["text"] if now is not None else ""}

    def advance(page, milliseconds):
        page.evaluate("ms => { window.__learningClock.offset += ms }", milliseconds)

    def visibility(page, state):
        page.evaluate("""state => {
            window.__learningVisibility.state = state
            document.dispatchEvent(new Event('visibilitychange'))
        }""", state)
        page.wait_for_timeout(140)

    def show_next(page):
        h(page, "type('')")
        page.wait_for_function("() => Boolean(document.querySelector('[data-composer-quill=text]')?.textContent)")
        page.wait_for_timeout(260)
        return candidate(page)

    def scroll_unrelated(page):
        page.evaluate("""() => {
            let box = document.querySelector('#learning-scroll-probe')
            if (box === null) {
                box = document.createElement('div')
                box.id = 'learning-scroll-probe'
                box.style.cssText = 'position:fixed;top:1px;left:1px;width:50px;height:50px;overflow:auto'
                box.innerHTML = '<div style="height:500px"></div>'
                document.body.append(box)
            }
            box.scrollTop = box.scrollTop === 0 ? 40 : 0
        }""")
        page.wait_for_timeout(120)

    def next_negative(text):
        return {bucket: {"shown": 1, "accepted": 0} for bucket in learning_features(text, "next").values()}

    def evidence(page):
        return json.dumps({
            "candidate": candidate(page), "shown": shown_count(page),
            "writes": writes(page), "learning": store(page),
        }, ensure_ascii=False)

    # S158: fresh visible candidate, turn inside the original 120 s window.
    page = fresh()
    initial = show_next(page)
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    after = store(page)
    actual = writes(page)
    record(
        "S158 学习时间窗内立即开始回合记一次负样本",
        after == next_negative(initial["text"]) and len(actual) == 1
        and actual[0]["kindNext"] == {"shown": 1, "accepted": 0} and shown_count(page) == 1,
        f"候选={initial} 写入={evidence(page)}",
    )
    page.close()

    # S159: no extra visibility report after the clock moves past 120 s.
    page = fresh()
    initial = show_next(page)
    advance(page, 125_000)
    same = candidate(page) == initial
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    record(
        "S159 超过原时间窗且无额外重绘开始回合不记负样本",
        store(page) == {} and writes(page) == [] and shown_count(page) == 1 and same,
        evidence(page),
    )
    page.close()

    # S160/S161: unrelated scroll and viewport resize used to renew at forever.
    page = fresh()
    initial = show_next(page)
    advance(page, 125_000)
    scroll_unrelated(page)
    assert candidate(page) == initial
    same = True
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    record(
        "S160 超时后滚动无关区域不续期同一候选",
        store(page) == {} and writes(page) == [] and shown_count(page) == 1 and same,
        evidence(page),
    )
    page.close()

    page = fresh()
    initial = show_next(page)
    advance(page, 125_000)
    page.set_viewport_size({"width": 920, "height": 470})
    page.wait_for_timeout(160)
    assert candidate(page) == initial
    same = True
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    record(
        "S161 超时后调整视口不续期同一候选",
        store(page) == {} and writes(page) == [] and shown_count(page) == 1 and same,
        evidence(page),
    )
    page.close()

    page = fresh()
    initial = show_next(page)
    advance(page, 125_000)
    scroll_unrelated(page)
    scroll_unrelated(page)
    for size in ({"width": 900, "height": 470}, {"width": 980, "height": 520}, {"width": 940, "height": 480}):
        page.set_viewport_size(size)
        page.wait_for_timeout(140)
    assert candidate(page) == initial
    same = True
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    record(
        "S162 超时后多次滚动和缩放仍不续期同一候选",
        store(page) == {} and writes(page) == [] and shown_count(page) == 1 and same,
        evidence(page),
    )
    page.close()

    # S163/S164: hide and restore the same content keeps the first exposure time.
    page = fresh()
    initial = show_next(page)
    advance(page, 60_000)
    visibility(page, "hidden")
    visibility(page, "visible")
    advance(page, 65_000)
    assert candidate(page) == initial
    same = True
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    record(
        "S163 隐藏后恢复同一内容不重开时间窗，累计过期不计负样本",
        store(page) == {} and writes(page) == [] and shown_count(page) == 1 and same,
        evidence(page),
    )
    page.close()

    page = fresh()
    initial = show_next(page)
    advance(page, 60_000)
    visibility(page, "hidden")
    visibility(page, "visible")
    same = candidate(page) == initial
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    record(
        "S164 隐藏后恢复同一内容仍在原窗口内，回合开始只记一次负样本",
        store(page) == next_negative(initial["text"]) and len(writes(page)) == 1
        and shown_count(page) == 1 and same,
        evidence(page),
    )
    page.close()

    # S165/S166: created hidden for 125 s; first visibility starts the timer.
    page = fresh(hidden=True)
    initial = show_next(page)
    advance(page, 125_000)
    visibility(page, "visible")
    assert candidate(page) == initial
    same = True
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    record(
        "S165 后台生成 125 秒后才首次可见，从首次可见起算窗口仍可记负样本",
        store(page) == next_negative(initial["text"]) and len(writes(page)) == 1
        and writes(page)[0]["at"] >= 125_000 and shown_count(page) == 1 and same,
        evidence(page),
    )
    page.close()

    page = fresh(hidden=True)
    initial = show_next(page)
    advance(page, 125_000)
    visibility(page, "visible")
    advance(page, 125_000)
    same = candidate(page) == initial
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    record(
        "S166 晚首次可见后再过 125 秒，回合开始不再记负样本",
        store(page) == {} and writes(page) == [] and shown_count(page) == 1 and same,
        evidence(page),
    )
    page.close()

    # S167/S168: a genuinely new candidate gets its own exposure timestamp,
    # even under the same model showing id.
    page = fresh()
    first = show_next(page)
    advance(page, 125_000)
    h(page, "press({key:'ArrowRight'})")
    page.wait_for_function("value => document.querySelector('[data-composer-quill=text]')?.textContent !== value", arg=first["text"])
    page.wait_for_timeout(220)
    second = candidate(page)
    assert second["text"] != first["text"]
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    expected_second = next_negative(second["text"])
    record(
        "S167 旧候选过期后实际切到新候选，首次可见从当前时刻起算并只记新候选",
        second["id"] == first["id"] and store(page) == expected_second
        and "len:l" in store(page) and "len:xs" not in store(page)
        and len(writes(page)) == 1 and shown_count(page) == 1,
        f"first={first} second={second} {evidence(page)}",
    )
    page.close()

    page = fresh()
    first = show_next(page)
    advance(page, 125_000)
    h(page, "press({key:'ArrowRight'})")
    page.wait_for_function("value => document.querySelector('[data-composer-quill=text]')?.textContent !== value", arg=first["text"])
    page.wait_for_timeout(220)
    second = candidate(page)
    advance(page, 125_000)
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    record(
        "S168 新候选自身可见时间也超过窗口后不计负样本",
        second["id"] == first["id"] and second["text"] != first["text"] and store(page) == {}
        and writes(page) == [] and shown_count(page) == 1,
        f"first={first} second={second} {evidence(page)}",
    )
    page.close()

    # S169: repeated confirmations of the same late-visible content keep the
    # first visibility instant and never renew it.
    page = fresh(hidden=True)
    initial = show_next(page)
    advance(page, 125_000)
    visibility(page, "visible")
    const_time = writes(page)
    advance(page, 60_000)
    scroll_unrelated(page)
    page.set_viewport_size({"width": 930, "height": 480})
    page.wait_for_timeout(150)
    visibility(page, "hidden")
    visibility(page, "visible")
    advance(page, 65_000)
    assert candidate(page) == initial
    same = True
    h(page, "sendTurn()")
    page.wait_for_timeout(650)
    record(
        "S169 晚首次可见后多次确认不续期，累计 125 秒后不记负样本",
        const_time == [] and store(page) == {} and writes(page) == []
        and shown_count(page) == 1 and same,
        evidence(page),
    )
    page.close()


def verify_stability(browser):
    def fresh(**settings):
        page = browser.new_page()
        page.set_default_timeout(6000)
        config = json.dumps(json.dumps(settings))
        page.add_init_script(f"localStorage.setItem('dsh.composer-quill.config', {config})")
        page.goto(URL)
        page.wait_for_function("window.__harnessReady === true")
        page.evaluate("__harness.showSettings()")
        page.locator('[data-composer-quill="settings-mode"]').wait_for()
        page.evaluate("__harness.calls.length = 0")
        return page

    def requests(page):
        return page.evaluate("__harness.calls.filter(c => c.mode === 'compose').map(c => c.draft)")

    for action, label in [('clear', 'S107 清空草稿撤销排队补写'), ('manual', 'S108 转手动撤销排队补写')]:
        page = fresh(debounceMs=900)
        page.wait_for_timeout(550)
        page.evaluate("__harness.type('临时草稿请不要提交')")
        page.wait_for_timeout(150)
        if action == 'clear':
            page.evaluate("__harness.type('')")
        else:
            page.locator('[data-composer-quill="settings-mode"]').select_option("manual")
        page.wait_for_timeout(1100)
        sent = requests(page)
        record(label, not sent, repr(sent))
        page.close()

    page = fresh(mode='manual', nextEnabled=False)
    page.evaluate("__harness.setComposeTiming({first:20,step:40}); __harness.type('分析一下测试结果')")
    page.locator('[data-composer-input]').first.focus()
    page.keyboard.press('Control+Shift+Space')
    page.wait_for_selector('[data-composer-quill="proposal-preview"]')
    page.wait_for_timeout(350)
    page.evaluate("__harness.accept()")
    page.wait_for_selector('[data-composer-quill="dock-undo"]')
    page.wait_for_timeout(8500)
    sent = requests(page)
    record('S109 手动采纳后不自动再问', len(sent) == 1, repr(sent))
    page.close()

    page = fresh(nextEnabled=False)
    page.evaluate("__harness.setComposeTiming({first:20,step:450}); __harness.type('帮我把这段曰志整理一下')")
    page.wait_for_function("__harness.calls.some(c => c.mode === 'compose')")
    page.wait_for_timeout(750)
    page.evaluate("__harness.accept()")
    early = page.evaluate("__harness.draft()")
    page.wait_for_timeout(1600)
    page.evaluate("__harness.accept()")
    final = page.evaluate("__harness.draft()")
    record('S110 改写只有定稿可以采纳', early == '帮我把这段曰志整理一下' and
           final == '帮我把这段日志整理一下，找出报错的那几行。', repr((early, final)))
    page.close()

    page = fresh(nextEnabled=False)
    picker = page.locator('[data-composer-quill="settings-model"]')
    picker.select_option('deepseek::v4-flash')
    page.evaluate("__harness.setComposeTiming({first:650,step:40}); __harness.type('讨论一下预算安排')")
    page.wait_for_function("__harness.calls.some(c => c.mode === 'compose')")
    picker.select_option('local::small')
    page.wait_for_timeout(1600)
    models = page.evaluate("__harness.calls.filter(c => c.mode === 'compose').map(c => c.model?.model)")
    scopes = page.evaluate("""Object.values(JSON.parse(localStorage.getItem('dsh.composer-quill.suggestions') || '{}'))
        .filter(entry => entry.items.length).map(entry => entry.scope)""")
    record('S111 切换模型后作废旧响应并重新请求', models == ['v4-flash', 'small'] and
           len(scopes) == 1 and scopes[0].startswith('local/small|'), repr((models, scopes)))
    page.close()

    page = fresh(mode='manual', nextEnabled=False)
    page.evaluate("__harness.setComposeMode('fail-always'); __harness.type('只请求一次')")
    page.locator('[data-composer-input]').first.focus()
    page.keyboard.press('Control+Shift+Space')
    page.wait_for_timeout(2200)
    sent = requests(page)
    record('S112 手动失败不自动重试', len(sent) == 1, repr(sent))
    page.close()


def main() -> int:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, executable_path=CHROME or None)
        page = browser.new_page(viewport={"width": 980, "height": 480})
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL, wait_until="load")
        page.wait_for_function("() => window.__harnessReady === true || window.__harnessError", timeout=15000)
        if page.evaluate("() => window.__harnessError || ''"):
            print("HARNESS ERROR", page.evaluate("() => window.__harnessError"))
            return 1

        h = lambda expr: page.evaluate(f"() => window.__harness.{expr}")

        def reset(draft=""):
            h("resetLearning()")
            h(f"type({json.dumps(draft)})")

        def compose_calls():
            return len([c for c in h("calls") if c["mode"] == "compose"])

        # ---- S1 日常短句：逐字输入 -> 停顿 -> 建议 -> Tab
        reset("")
        h("typeLive('帮我看下这个报错')")
        page.wait_for_timeout(1600)
        snap = h("snapshot()")
        chip = proposal_of(snap)
        ghost = snap["text"]["text"] if snap["text"] else ""
        ok = bool(chip) and ("按 Tab" in chip) and bool(ghost)
        record("S1 逐字输入后给出建议", ok, f"chip={chip[:28]!r} ghost={ghost!r}")
        # A focus transfer also fires selectionchange. Count editor geometry reads
        # during one frame without including the harness snapshot itself.
        reads = page.evaluate("""async () => {
            const editor = document.querySelector('[data-composer-input]')
            const original = editor.getBoundingClientRect
            let calls = 0
            editor.getBoundingClientRect = function () {
                calls++
                return original.call(this)
            }
            try {
                editor.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
                editor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
                document.dispatchEvent(new Event('selectionchange'))
                await new Promise(resolve => requestAnimationFrame(resolve))
                return calls
            } finally {
                delete editor.getBoundingClientRect
            }
        }""")
        # One alignment read plus one ghost placement on a stable editor.
        after_focus = h("snapshot()")["text"]
        record("S105 焦点与选区同帧变化合并灰字重绘",
               0 < reads <= 2 and bool(ghost) and after_focus and after_focus["text"] == ghost,
               f"editor rect reads={reads}")
        # The real host centers the input card inside a wider dock slot.
        alignment = """() => {
            const preview = document.querySelector('[data-composer-quill="proposal-preview"]');
            const action = document.querySelector('[data-composer-quill="proposal-action"]');
            const field = document.querySelector('[data-composer-input]');
            const card = field.closest('[data-composer-card]');
            const shell = card.getBoundingClientRect();
            const frame = document.querySelector('[data-composer-quill="dock-frame"]').getBoundingClientRect();
            const text = preview.getBoundingClientRect();
            const bounds = field.getBoundingClientRect();
            const dock = preview.closest('[data-composer-quill="dock"]').getBoundingClientRect();
            return Math.abs(text.left - bounds.left) <= 2
                && Math.abs(action.getBoundingClientRect().right - bounds.right) <= 2
                && action.clientWidth >= action.scrollWidth
                && Math.abs(frame.left - shell.left) <= 1 && Math.abs(frame.right - shell.right) <= 1
                && frame.bottom >= shell.top && frame.bottom <= shell.top + 2
                && Math.abs((text.top + text.bottom - frame.top - frame.bottom) / 2) <= 1
                && Math.abs(frame.height - dock.height) <= 1
                && getComputedStyle(card).borderTopLeftRadius === '0px'
                && bounds.left - dock.left > 70;
        }"""
        card = page.locator("#shell > .card")
        for width in (500, 360):
            card.evaluate("""(card, width) => {
                card.style.width = width + 'px';
                card.style.marginInline = 'auto';
                card.style.marginTop = '8px';
            }""", width)
            page.wait_for_function(alignment)
        card.evaluate("card => { card.style.width = ''; card.style.marginInline = ''; card.style.marginTop = ''; }")
        frame = page.locator('[data-composer-quill="dock-frame"]').element_handle()
        preview_box = page.locator('[data-composer-quill="proposal-preview"]').bounding_box()
        page.mouse.click(preview_box["x"] + preview_box["width"] / 2, preview_box["y"] + preview_box["height"] / 2)
        blank_click_safe = not page.locator('[data-composer-quill="dock-undo"]').is_visible()
        blank_click_safe = blank_click_safe and not h("calls.some(call => call.event === 'adopted')")
        page.locator("[data-composer-input]").evaluate("""editor => {
            editor.focus();
            getSelection().collapse(editor, editor.childNodes.length);
        }""")
        h("accept()")
        page.wait_for_timeout(150)
        inserted = page.evaluate("() => window.__harnessInserted || null")
        shortcut = h("calls.some(call => call.event === 'adopted' && call.via === 'shortcut')")
        record("S1 Tab 采纳", bool(inserted) and blank_click_safe and shortcut, f"inserted={inserted!r} 空白区不采纳={blank_click_safe} 快捷键来源={shortcut}")
        joined = card.evaluate("""card => card.hasAttribute('data-composer-quill-joined')
            && getComputedStyle(card).borderTopLeftRadius === '0px'""")
        undo_visible = page.locator('[data-composer-quill="dock-undo"]').is_visible()
        same_frame = frame.evaluate("el => el.isConnected")
        record("S101 建议随居中输入框对齐", joined and undo_visible and same_frame,
            f"输入卡片宽度 500px → 360px，外框贴合；采纳后复用外框={same_frame} 撤销入口={undo_visible}")

        # ---- S2 快速连打：不应卡在补写中，也不应长时间空白
        reset("")
        h("rec.start(50)")
        h("typeLive('帮我把这段日志整理一下顺便把报错的行标出来再给下一步建议', {delay: 70})")
        page.wait_for_timeout(2500)
        samples = h("rec.stop()")
        stuck = longest_run(samples, lambda s: s["pending"])
        tail = samples[-10:]
        responded = any(s["proposal"] or s["ghost"] for s in tail)
        record("S2 快速连打不卡在补写中", len(samples) >= 10 and stuck <= 4000, f"最长 pending={stuck}ms samples={len(samples)}")
        record("S2 停顿后 2.5s 内有反馈", responded, f"末尾状态={tail[-1]['proposal'][:24]!r}")

        # ---- S3 中途改主意：旧建议不得覆盖新输入
        reset("")
        h("typeLive('帮我把这段日志', {delay: 60})")
        page.wait_for_timeout(1600)
        page.evaluate("() => { window.__harnessSetDraft = null; window.__harnessInserted = null }")
        h("typeLive('，另外贴一下配置文件', {delay: 60})")
        page.wait_for_timeout(250)
        h("accept()")
        page.wait_for_timeout(150)
        applied = page.evaluate("() => ({ inserted: window.__harnessInserted, setDraft: window.__harnessSetDraft })")
        stale = applied["setDraft"] is not None and "另外" not in (applied["setDraft"] or "")
        record("S3 改主意后不套用过时改写", not stale, f"applied={applied}")
        # Wait until a fresh proposal is actually on screen (the request for the
        # extended draft has to land first), then accept it.
        deadline = time.time() + 6.0
        ready = False
        while time.time() < deadline:
            snap = h("snapshot()")
            button = page.evaluate("() => Boolean(document.querySelector('[data-composer-quill=\"dock-suggestion\"]'))")
            if button:
                ready = True
                break
            page.wait_for_timeout(150)
        page.evaluate("() => { window.__harnessInserted = null; window.__harnessSetDraft = null }")
        h("accept()")
        page.wait_for_timeout(200)
        fresh = page.evaluate("() => ({ inserted: window.__harnessInserted, setDraft: window.__harnessSetDraft })")
        ok = fresh["inserted"] is not None or (fresh["setDraft"] is not None and "另外" in fresh["setDraft"])
        recent = page.evaluate("() => [...new Set(window.__harness.calls.filter(c => c.mode === 'compose').map(c => c.draft))].slice(-3)")
        record("S3b 新建议仍可采纳", ready and ok, f"applied={fresh} ready={ready} compose_drafts={recent}")

        # ---- S4 错字：整段改写
        reset("")
        h("typeLive('帮我把这段曰志', {delay: 60})")
        page.wait_for_timeout(1600)
        snap = h("snapshot()")
        chip = proposal_of(snap)
        page.evaluate("() => { window.__harnessSetDraft = null }")
        h("accept()")
        page.wait_for_timeout(150)
        applied = page.evaluate("() => window.__harnessSetDraft || null")
        ok = "采用改写" in chip and applied is not None and "日志" in applied
        record("S4 错字走整段改写", ok, f"chip={chip[:24]!r} setDraft={str(applied)[:24]!r}")

        # ---- S4b 编辑器有宿主尚未收到的新字时，不覆盖整段
        reset("")
        h("typeLive('帮我把这份曰志', {delay: 60})")
        page.wait_for_timeout(1600)
        rewrite_chip = proposal_of(h("snapshot()"))
        ahead = "帮我把这份曰志先留着"
        observed = h(f"typeSilentAccept({json.dumps(ahead)})")
        record(
            "S4b 旧改写不会覆盖编辑器里的新字",
            "采用改写" in rewrite_chip and observed == ahead,
            f"改写已显示={'采用改写' in rewrite_chip} 编辑器保留新字={observed == ahead}",
        )

        # ---- S5 Esc 忽略：同一草稿不再自动弹出
        reset("")
        h("typeLive('帮我把这段日志', {delay: 60})")
        page.wait_for_timeout(1600)
        h("press({key: 'Escape'})")
        page.wait_for_timeout(2200)
        snap = h("snapshot()")
        chip = proposal_of(snap)
        ghost = snap["text"]["text"] if snap["text"] else ""
        record("S5 Esc 后同草稿不再重弹", chip == "" and ghost == "", f"chip={chip!r} ghost={ghost!r}")

        # ---- S50 忽略一次：整段改写暂停，尾巴照常，采纳一次恢复
        # S5 already spent one ignore in this page's store, so start from a clean one.
        page.reload()
        page.wait_for_selector("[data-composer-input]")

        def ignore_one(draft):
            reset("")
            h(f"typeLive({draft!r}, {{delay: 40}})")
            page.wait_for_timeout(1700)
            first = proposal_of(h("snapshot()"))
            h("press({key: 'Escape'})")
            page.wait_for_timeout(200)
            return first

        first = ignore_one('这段曰志报错了')
        # 等压制真的生效再打下一个字：忽略那一刻如果还有请求在飞，它是按旧计数发起的，
        # 回来时仍然会画（这是对的），但会让这条断言读到上一次的结果。
        for _ in range(30):
            if (h("suppress()") or {}).get("on") is True:
                break
            page.wait_for_timeout(100)
        # The next rewrite is requested but must not be painted.
        reset("")
        calls_before = compose_calls()
        h("typeLive('这段曰志报错了两处还有堆栈', {delay: 40})")
        page.wait_for_timeout(1900)
        suppressed = proposal_of(h("snapshot()"))
        asked = compose_calls() - calls_before
        # A tail is not a rewrite: it still arrives.
        reset("")
        h("typeLive('这段日志里有个 409', {delay: 40})")
        page.wait_for_timeout(1700)
        tail = proposal_of(h("snapshot()"))
        record(
            "S50 忽略一次后不再画改写、尾巴照常",
            "采用改写" in first and asked >= 1 and suppressed == "" and "按 Tab" in tail,
            f"第一条改写={'采用改写' in first} 第三次请求={asked} 压制后={suppressed!r} 尾巴={tail[:20]!r} 压制态={h('suppress()')}",
        )
        # One acceptance earns rewrites back.
        h("accept()")
        page.wait_for_timeout(300)
        reset("")
        h("typeLive('这段曰志报错了两处还有别', {delay: 40})")
        page.wait_for_timeout(1900)
        restored = proposal_of(h("snapshot()"))
        record("S50b 采纳一次后改写恢复", "采用改写" in restored, f"chip={restored[:24]!r}")

        # ---- S51 等待期：只有草稿真的继续下去的那部分能留在屏幕上
        # 预填（把上一轮的答案先画出来、等真答案到了再换）会把一句用户已经读到的话
        # 在他眼前改写。实测同一草稿多打一个字，新答案在预填文本第 1 个字左右就分叉，
        # 所以这条不变量必须钉住：屏幕上只允许出现「草稿 + 旧答案」仍然成立的那截，
        # 任何按长度硬裁、按猜测补出来的文字都算回归。
        h("setComposeMode('echo')")
        h("setComposeTiming({first: 0, step: 20})")
        reset("")
        base_draft = "把消费面板按天汇总"
        h(f"typeLive({json.dumps(base_draft)}, {{delay: 40}})")
        page.wait_for_timeout(1200)
        base_tail = (h("snapshot()")["text"] or {}).get("text", "")
        # 把模型调慢，让「等待期」长到能被采样
        h("setComposeTiming({first: 1500, step: 120})")
        edited = base_draft + base_tail[:1]  # 用户顺着建议又打了一个字
        h("rec.start(40)")
        h(f"type({json.dumps(edited)})")
        page.wait_for_timeout(600)
        during = h("rec.stop()")
        # 只判「编辑器里已经是新草稿」的那些采样：早于输入落地的采样画旧尾巴是对的。
        seen = [s for s in during if s["draft"] == edited]
        kept = {s["ghost"] for s in seen}
        expected_new = "，接着查「" + edited[-4:] + "」那几条 409。"
        settled_new = ""
        for _ in range(45):
            settled_new = (h("snapshot()")["text"] or {}).get("text", "")
            if settled_new == expected_new:
                break
            page.wait_for_timeout(100)
        record(
            "S51 等待期只留草稿继续的那部分",
            bool(base_tail) and bool(seen) and kept <= {"", base_tail[1:]} and settled_new == expected_new,
            f"旧尾巴={base_tail[:14]!r} 采样={len(seen)} 条 灰字={sorted(kept)!r} 到达后={settled_new[:16]!r}",
        )

        # ---- S51b 草稿没继续旧答案：等待期一个字都不许画
        h("setComposeTiming({first: 0, step: 20})")
        reset("")
        base2 = "把重试次数也统计进去"
        h(f"typeLive({json.dumps(base2)}, {{delay: 40}})")
        page.wait_for_timeout(1200)
        base2_tail = (h("snapshot()")["text"] or {}).get("text", "")
        h("setComposeTiming({first: 1500, step: 120})")
        diverged = base2 + "★"  # 旧答案里没有这个字，草稿不再继续它
        page.evaluate("""() => {
            const dock = document.querySelector('[data-composer-quill="dock"]');
            const frame = dock.querySelector('[data-composer-quill="dock-frame"]');
            const card = document.querySelector('[data-composer-card]');
            const probe = window.__quillFrameProbe = { running: true, samples: [] };
            const measure = () => {
                if (!probe.running) return;
                probe.samples.push({
                    sameFrame: frame !== null && frame.isConnected && card.hasAttribute('data-composer-quill-joined'),
                    idleHint: Boolean(dock.querySelector('[data-composer-quill="dock-idle"]')?.textContent.trim())
                        && dock.querySelector('button') === null,
                    top: card.getBoundingClientRect().top,
                });
                requestAnimationFrame(measure);
            };
            measure();
        }""")
        h("rec.start(40)")
        # Lexical dispatches input before the host updates the dock's draft prop.
        h(f"typeAhead({json.dumps(diverged)})")
        page.wait_for_timeout(180)
        h(f"type({json.dumps(diverged)})")
        page.wait_for_timeout(600)
        during2 = h("rec.stop()")
        seen2 = [s for s in during2 if s["draft"] == diverged]
        painted = {s["ghost"] for s in seen2}
        expected2 = "，接着查「" + diverged[-4:] + "」那几条 409。"
        settled2 = ""
        for _ in range(45):
            settled2 = (h("snapshot()")["text"] or {}).get("text", "")
            if settled2 == expected2:
                break
            page.wait_for_timeout(100)
        frames = page.evaluate("""() => {
            window.__quillFrameProbe.running = false;
            return window.__quillFrameProbe.samples;
        }""")
        stayed_joined = all(sample["sameFrame"] and abs(sample["top"] - frames[0]["top"]) <= 1 for sample in frames)
        had_idle_hint = any(sample["idleHint"] for sample in frames)
        record(
            "S51b 宿主晚同步草稿时保留上沿原位，不画旧灰字",
            bool(base2_tail) and bool(seen2) and painted == {""} and settled2 == expected2
            and had_idle_hint and stayed_joined,
            f"灰字={sorted(painted)!r} 新建议={settled2[:16]!r} 空档提示={had_idle_hint} "
            f"{len(frames)} 帧保持同一上沿及输入框位置={stayed_joined}",
        )
        h("setComposeMode('ok')")
        h("setComposeTiming({first: 0, step: 220})")

        # ---- S51c 采纳插入的就是屏幕上那截灰字
        # Tab 按下的那一刻，编辑器可能已经比宿主状态新一帧。按旧草稿裁剪会把用户刚
        # 打的字再插一遍；灰字为空时按 Tab 也不该插任何东西。
        h("setComposeMode('echo')")
        h("setComposeTiming({first: 0, step: 20})")
        reset("")
        base3 = "把失败原因也带上"
        h(f"typeLive({json.dumps(base3)}, {{delay: 40}})")
        page.wait_for_timeout(1200)
        base3_tail = (h("snapshot()")["text"] or {}).get("text", "")
        # 让下一次请求慢到不会在采纳前插话（2.5 秒）
        h("setComposeTiming({first: 2500, step: 120})")
        ahead = base3 + base3_tail[:1]
        h(f"typeAhead({json.dumps(ahead)})")
        h("accept()")
        page.wait_for_timeout(200)
        accepted = h("draft()")
        wanted = base3 + base3_tail
        record(
            "S51c 采纳只插入屏幕上那截灰字",
            bool(base3_tail) and accepted == wanted,
            f"旧尾巴={base3_tail[:12]!r} 采纳后={accepted!r} 期望={wanted!r}",
        )
        # ---- S75 采纳之后会为新的草稿再问一次（issue #12）
        # 采纳之后 chip 会空着，直到用户再打一个字。问题单要的形态是：插入不受影响，
        # 但插入之后立刻把「现在的草稿」再问一次，答案作为新的候选出现在 chip 上；
        # 这次请求不挡按键，也不会自己插字。
        h("setComposeMode('echo')")
        h("setComposeTiming({first: 0, step: 20})")
        reset("")
        base5 = "把这次的结论也补上"
        h(f"typeLive({json.dumps(base5)}, {{delay: 40}})")
        page.wait_for_timeout(1200)
        tail5 = (h("snapshot()")["text"] or {}).get("text", "")
        asked_before = len([c for c in h("calls") if c.get("mode") == "compose"])
        h("accept()")
        # 撤销入口占着 chip 的 8 秒：这段时间里不该有新请求（否则 chip 变成「补写中…」），
        # 窗口一过才为现在的草稿再问一次。
        page.wait_for_timeout(600)
        quiet = len([c for c in h("calls") if c.get("mode") == "compose"]) - asked_before
        page.wait_for_timeout(8200)
        accepted5 = h("draft()")
        later = [c for c in h("calls") if c.get("mode") == "compose"][asked_before:]
        hits = [c for c in later if c.get("draft") == accepted5]
        record(
            "S75 采纳之后会为新的草稿再问一次",
            bool(tail5) and accepted5 == base5 + tail5 and quiet == 0 and len(hits) >= 1,
            f"采纳后={accepted5!r} 撤销窗口内请求={quiet} 之后={[c.get('draft') for c in later]!r}",
        )

        # ---- S76 没有建议时按 Tab 不插字，但要被记下来（issue #12）
        # 「按了 Tab 什么也没发生」在日志里是看不见的：浏览器把焦点移走，插件一句话
        # 都没有。这条把一个被 Esc 关掉建议之后的 Tab 记成 tab-empty，并确认草稿没变。
        h("setComposeMode('echo')")
        h("setComposeTiming({first: 0, step: 20})")
        reset("")
        base6 = "先把这一版发出去"
        h(f"typeLive({json.dumps(base6)}, {{delay: 40}})")
        page.wait_for_timeout(1000)
        h("pressFocused({key: 'Escape'})")
        page.wait_for_timeout(300)
        tabs_before = len([c for c in h("calls") if c.get("event") == "tab-empty"])
        draft_before = h("draft()")
        h("pressFocused({key: 'Tab'})")
        page.wait_for_timeout(400)
        tabs_after = [c for c in h("calls") if c.get("event") == "tab-empty"][tabs_before:]
        record(
            "S76 没有建议时按 Tab 不插字，并记一条 tab-empty",
            h("draft()") == draft_before and len(tabs_after) >= 1,
            f"草稿={h('draft()')!r} 记录={len(tabs_after)}",
        )

        # ---- S51d 工具条文案和灰字必须是同一截
        # 灰字在绘制时裁剪，工具条只能在渲染时裁剪。按键之后宿主状态可能还慢一拍，
        # 那一拍里两边会指向不同的尾巴；所以按键本身要能把这一行重新渲染出来。
        h("setComposeMode('echo')")
        h("setComposeTiming({first: 0, step: 20})")
        reset("")
        base4 = "把调用链也画出来"
        h(f"typeLive({json.dumps(base4)}, {{delay: 40}})")
        page.wait_for_timeout(1200)
        base4_tail = (h("snapshot()")["text"] or {}).get("text", "")
        h("setComposeTiming({first: 2500, step: 120})")
        ahead4 = base4 + base4_tail[:1]
        # 每次 DOM 变化都读一次：不一致只活到下一帧，定时采样会漏掉它（试过，漏）。
        seen4 = h(f"typeAheadWatched({json.dumps(ahead4)})")
        pairs4 = [
            (s["chip"], s["ghost"])
            for s in seen4["frames"]
            if s["ghost"] and s["chip"]
        ]
        disagree4 = [p for p in pairs4 if p[0] != p[1]]
        record(
            "S51d 工具条文案与灰字同一截",
            bool(base4_tail) and bool(pairs4) and not disagree4,
            f"旧尾巴={base4_tail[:10]!r} 变化帧={len(pairs4)} 条 不一致={len(disagree4)} 条"
            + (f" 例={disagree4[0][0]!r} vs {disagree4[0][1]!r}" if disagree4 else ""),
        )
        # ---- S54 按键和 Tab 落在同一拍时，采纳仍然补完这句话（issue #8）
        # 灰字是上一拍算出来的，编辑器可能已经多了一个字而宿主还没重渲染。旧规则在这种
        # 情况下返回空、什么也不插。用建议本身重新对齐，插进去的只会比灰字更短，所以
        # 屏幕上永远不会出现用户没读到过的字。
        h("setComposeMode('echo')")
        h("setComposeTiming({first: 0, step: 20})")
        reset("")
        base5 = "把重试的间隔也写进去"
        h(f"typeLive({json.dumps(base5)}, {{delay: 40}})")
        page.wait_for_timeout(1200)
        base5_tail = (h("snapshot()")["text"] or {}).get("text", "")
        h("setComposeTiming({first: 2500, step: 120})")
        ahead5 = base5 + base5_tail[:1]
        # DOM 里打字和按 Tab 之间不插渲染：React 来不及把 current 换成新草稿。
        typed5 = h(f"typeAheadAccept({json.dumps(ahead5)})")
        page.wait_for_timeout(200)
        accepted5 = h("draft()")
        wanted5 = base5 + base5_tail
        record(
            "S54 同一拍里按键再采纳，补完这句话",
            bool(base5_tail) and typed5 == ahead5 and accepted5 == wanted5,
            f"灰字={base5_tail[:12]!r} 按键后={typed5!r} 采纳后={accepted5!r} 期望={wanted5!r}",
        )
        # ---- S54b 编辑器被别处改过、宿主还不知道时，Tab 用建议本身对齐（issue #8）
        # 「DOM 变了但 React 还没收到」这种状态在本应用里只有一个来源：外部改动或组字。
        # 这时按旧尾巴裁剪会得到空串（什么也不插），用建议本身重算能补完这句话，而且
        # 插进去的仍然是灰字里已经出现过的那截。
        h("setComposeTiming({first: 0, step: 20})")
        reset("")
        base6 = "把失败率也一起统计"
        h(f"typeLive({json.dumps(base6)}, {{delay: 40}})")
        page.wait_for_timeout(1200)
        base6_tail = (h("snapshot()")["text"] or {}).get("text", "")
        h("setComposeTiming({first: 2500, step: 120})")
        ahead6 = base6 + base6_tail[:1]
        h(f"typeSilentAccept({json.dumps(ahead6)})")   # 没有 input 事件：宿主状态停在旧草稿
        page.wait_for_timeout(200)
        accepted6 = h("draft()")
        wanted6 = base6 + base6_tail
        record(
            "S54b 宿主不知道编辑器改了字时，采纳照样补完这句话",
            bool(base6_tail) and accepted6 == wanted6,
            f"灰字={base6_tail[:12]!r} 采纳后={accepted6!r} 期望={wanted6!r}",
        )
        h("setComposeMode('ok')")
        h("setComposeTiming({first: 0, step: 220})")

        # ---- S55 被换掉的 dock 不能再往新会话的输入框里画（issue #10）
        # 真机复现过：切会话时旧的 dock 还会跑一次绘制，旧版会顺手把图层挂到新编辑框上，
        # 于是上一句的尾巴出现在新会话里。这里不碰时序：直接让两个图层先后挂载，
        # 第一个被取走之后必须画不动了。
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_function("() => window.__harnessReady === true")
        stale = h("staleGhost('老会话的尾巴。','新会话的尾巴。')")
        record(
            "S55 被换掉的图层不能再往新会话里画",
            (stale.get("afterOld") or "") == "老会话的尾巴。"
            and (stale.get("afterNew") or "") == "新会话的尾巴。"
            and (stale.get("afterStale") or "") == "新会话的尾巴。"
            and stale.get("oldMounted") is False,
            f"旧图层={stale.get('afterOld')!r} 新图层={stale.get('afterNew')!r} "
            f"旧图层再来一次={stale.get('afterStale')!r} oldMounted={stale.get('oldMounted')}",
        )
        page.wait_for_timeout(100)

        # ---- S6 请求失败一次：自动重试并恢复
        h("setComposeMode('fail-once')")
        reset("")
        h("typeLive('这段日志重新试一下', {delay: 60})")
        page.wait_for_timeout(4200)
        snap = h("snapshot()")
        chip = proposal_of(snap)
        record("S6 失败后自动重试恢复", "按 Tab" in chip, f"chip={chip[:28]!r}")
        h("setComposeMode('ok')")

        # ---- S7 IME 组字期间不发新请求
        reset("")
        h("typeLive('这段日志', {delay: 60})")
        page.wait_for_timeout(1600)
        before = compose_calls()
        ime_frame = page.locator('[data-composer-quill="dock-frame"]').element_handle()
        ime_y = page.locator('[data-composer-card]').bounding_box()["y"]
        page.evaluate(
            """() => {
                const editor = document.querySelector('[data-composer-input]');
                editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
                editor.textContent = '这段日志还有';
                editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: '还有' }));
            }"""
        )
        page.wait_for_timeout(1400)
        during = compose_calls()
        ime_stable = ime_frame.evaluate("el => el.isConnected") and page.locator('[data-composer-card]').bounding_box()["y"] == ime_y
        page.evaluate("() => document.querySelector('[data-composer-input]').dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))")
        h("key('。')")
        page.wait_for_timeout(1800)
        after = compose_calls()
        record("S7 组字期间不打断", during == before and after > during and ime_stable,
               f"calls before/during/after={before}/{during}/{after} 上沿原位={ime_stable}")

        # ---- S8 发送后清空，不残留
        h("press({key: 'Enter'})")
        page.wait_for_timeout(400)
        snap = h("snapshot()")
        chip = proposal_of(snap)
        record("S8 发送后清空建议", chip == "", f"chip={chip!r}")

        # ---- S10 长草稿（150 字）
        long_draft = "帮我把这段日志按时间顺序整理成一张表，标出错误行，并给出下一步排查建议。" * 4
        reset("")
        h(f"typeLive({json.dumps(long_draft)}, {{delay: 8}})")
        page.wait_for_timeout(2000)
        snap = h("snapshot()")
        chip = proposal_of(snap)
        record("S10 长草稿仍给建议", "按 Tab" in chip, f"len={len(long_draft)} chip={chip[:26]!r}")

        # ---- S11 单字草稿等到停顿后仍会请求
        reset("")
        before = compose_calls()
        h("typeLive('好', {delay: 60})")
        page.wait_for_timeout(200)
        early = compose_calls()
        page.wait_for_timeout(1300)
        after = compose_calls()
        snap = h("snapshot()")
        record(
            "S11 单字草稿也给建议",
            early == before and after > early and bool(proposal_of(snap) or (snap["text"]["text"] if snap["text"] else "")),
            f"compose calls {before}->{early}->{after} chip={proposal_of(snap)[:20]!r}",
        )

        # ---- S12 切会话不串建议
        reset("")
        h("typeLive('这段日志', {delay: 60})")
        page.wait_for_timeout(1600)
        # The remounted dock may ask again for the same text (S53). Its
        # identical first delta must not race the check for a stale layer.
        previous_ghost = (h("snapshot()")["text"] or {}).get("text", "")
        h("setComposeTiming({first: 1500, step: 220})")
        page.evaluate("() => window.__harness.setSession('s-other')")
        page.wait_for_timeout(300)
        snap = h("snapshot()")
        chip = proposal_of(snap)
        ghost = snap["text"]["text"] if snap["text"] else ""
        h("setComposeTiming({first: 0, step: 220})")
        record("S12 切会话后不显示旧会话建议", bool(previous_ghost) and chip == "" and ghost == "",
               f"before={previous_ghost!r} chip={chip!r} ghost={ghost!r}")
        page.evaluate("() => window.__harness.setSession('s-harness')")

        # ---- S48 切会话立刻清灰字（issue #5 的第 1 条）
        reset("")
        h("clearSuggestions()")
        h("setSession('s48-a')")
        before_switch = ""
        for _ in range(25):
            page.wait_for_timeout(200)
            before_switch = (h("snapshot()")["text"] or {}).get("text", "")
            if before_switch:
                break
        store_a = h("store()")
        h("setSession('s48-b')")
        page.wait_for_timeout(120)
        after_switch = (h("snapshot()")["text"] or {}).get("text", "")
        record(
            "S48 切会话立刻清掉上一个会话的灰字",
            bool(before_switch) and after_switch == "",
            f"切前={before_switch[:14]!r} 切后120ms={after_switch[:14]!r} store={str(store_a)[:60]}",
        )

        # ---- S53 切会话掐掉在飞的补全请求（issue #7）
        reset("")
        h("clearSuggestions()")
        h("setComposeTiming({first: 2500, step: 200})")
        h("resetMetrics()")
        h("setSession('s53-a')")
        page.wait_for_timeout(200)
        s53_draft = '帮我把这段报错查一下'
        h(f"typeLive({s53_draft!r}, {{delay: 20}})")
        page.wait_for_timeout(900)          # 请求在飞：首字 2500ms 还没到
        sent_before = len([c for c in h("calls") if c.get("mode") == "compose"])
        # Measure the abort the switch itself causes. Typing aborted some requests on
        # its own, so a bare `aborts() >= 1` was green even when the switch did
        # nothing: take the count once typing has settled and require it to move.
        aborts_before = h("aborts()")
        h("setSession('s53-b')")
        page.wait_for_timeout(700)
        aborts_after = h("aborts()")
        aborted_delta = aborts_after - aborts_before
        after_calls = [c for c in h("calls") if c.get("mode") == "compose"][sent_before:]
        stale = [c for c in after_calls if c.get("draft") == s53_draft]
        # The host remounts on a switch, so the old request is aborted by the unmount,
        # and the new dock is entitled to ask once for the draft it now shows. What
        # must never happen is the old session's answer landing here: the paint path
        # filters on `state.sessionId`, so the old text stays out even if it arrives.
        painted = (h("snapshot()")["text"] or {}).get("text", "")
        record(
            "S53 切会话掐掉在飞的补全请求",
            sent_before >= 1 and aborted_delta >= 1 and len(stale) <= 1,
            f"切前 compose={sent_before} 切换新增取消={aborted_delta} 切后同草稿={len(stale)} 画出的={painted[:12]!r}",
        )
        h("setComposeTiming({first: 0, step: 220})")

        # ---- S49 宿主说空、编辑器里还有字时不许画 box 灰字（issue #5 的第 2 条）
        reset("")
        h("clearSuggestions()")
        h("setSession('s49')")
        painted_with_empty = ""
        for _ in range(25):
            page.wait_for_timeout(200)
            painted_with_empty = (h("snapshot()")["text"] or {}).get("text", "")
            if painted_with_empty:
                break
        page.evaluate(
            """() => {
                const editor = document.querySelector('[data-composer-input]');
                if (editor) {
                    editor.textContent = '上一个会话留下的文字';
                    window.dispatchEvent(new Event('resize'));
                }
            }"""
        )
        page.wait_for_timeout(500)
        painted_with_text = (h("snapshot()")["text"] or {}).get("text", "")
        record(
            "S49 编辑器不空时不画 box 灰字",
            bool(painted_with_empty) and painted_with_text == "",
            f"空编辑器时={painted_with_empty[:12]!r} 有文字时={painted_with_text[:12]!r}",
        )
        page.evaluate(
            """() => {
                const editor = document.querySelector('[data-composer-input]');
                if (editor) editor.textContent = '';
            }"""
        )
        h("type('')")

        # ---- S13 灰字必须和正文落在同一个行盒里
        reset("")
        h("typeLive('帮我把这个报错的现象描述清楚', {delay: 60})")
        page.wait_for_timeout(1500)
        align = h("align()")
        ok = bool(align) and align.get("delta") is not None and abs(align["delta"]) <= 1.0
        record("S13 灰字与正文行盒对齐", ok, f"align={align}")

        # ---- S14 本地历史补全：模型还没回，历史就该先顶上
        reset("")
        h("typeLive('帮我把这段日志', {delay: 40})")
        started = time.time()
        first_chip = None
        chip_text = ""
        while time.time() - started < 2.0:
            snap = h("snapshot()")
            chip = proposal_of(snap)
            if chip:
                first_chip = time.time() - started
                chip_text = chip
                break
            page.wait_for_timeout(30)
        record(
            "S14 本地历史补全毫秒级兜底",
            first_chip is not None and first_chip < 0.45 and "历史" in chip_text,
            f"首个建议 {first_chip and round(first_chip, 2)}s chip={chip_text[:24]!r}",
        )

        # ---- S15 Tab 一次取完整条建议（0.9.0 取消逐词）
        reset("")
        h("typeLive('帮我把这段日志', {delay: 40})")
        page.wait_for_timeout(1500)
        before_len = len(h("draft()"))
        page.evaluate("() => { window.__harnessInserted = null }")
        h("accept(false)")
        page.wait_for_timeout(300)
        inserted = page.evaluate("() => window.__harnessInserted")
        after_len = len(h("draft()"))
        state = h("snapshot()")
        record(
            "S15 Tab 一次取完建议",
            bool(inserted) and after_len > before_len and not proposal_of(state),
            f"插入={str(inserted)[:18]!r} 长度 {before_len}->{after_len} 仍在显示={bool(proposal_of(state))}",
        )

        # ---- S16 采纳后清空文本，建议应重新弹出
        reset("")
        h("typeLive('帮我把这段日志', {delay: 40})")
        page.wait_for_timeout(1500)
        h("accept()")
        page.wait_for_timeout(300)
        after_accept = h("draft()")
        h("type('')")                      # 把输入框清空
        deadline = time.time() + 4.0
        chip = ghost = ""
        while time.time() < deadline:
            snap = h("snapshot()")
            chip = proposal_of(snap)
            ghost = snap["text"]["text"] if snap["text"] else ""
            if "按 Tab 采纳" in chip:
                break
            page.wait_for_timeout(120)
        record(
            "S16 清空文本后建议重新弹出",
            bool(chip) and ("按 Tab 采纳" in chip),
            f"采纳后={after_accept[:12]!r} 清空后 chip={chip[:26]!r} ghost={ghost[:16]!r}",
        )

        # ---- S22 切换会话：键没变时复用存储，而不是重新采样
        reset("")
        h("setSession('sess-a')")
        chip = ""
        for _ in range(24):
            page.wait_for_timeout(250)
            chip = proposal_of(h("snapshot()"))
            if "按 Tab 采纳" in chip:
                break
        first_chip = chip
        h("setSession('sess-b')")
        page.wait_for_timeout(1500)
        # Only look at what happens after coming back to the first Session.
        h("calls.length = 0")
        h("setSession('sess-a')")
        page.wait_for_timeout(2000)
        hydrated = [c for c in h("calls") if c.get("mode") == "beacon" and c.get("event") == "hydrated"]
        predicts = [c for c in h("calls") if c.get("mode") in ("next", "compose")]
        print('   [S22 全部调用]', [(c.get('mode'), c.get('event'), c.get('draft')) for c in h('calls')])
        again = proposal_of(h("snapshot()"))
        paired, outcomes = verify_restored_outcomes(browser, errors)
        record(
            "S22 切回会话命中存储（hydrated）",
            bool(first_chip) and bool(hydrated) and bool(again) and paired,
            f"首次={first_chip[:14]!r} 切回={again[:14]!r} hydrated={len(hydrated)} 结果={outcomes} 模型请求={[(c.get('mode'), c.get('draft')) for c in predicts]}",
        )

        # ---- S17 手动模式下只在真实请求期间显示进度，状态切换不挪动输入框
        idle_page = browser.new_page()
        idle_page.add_init_script("""localStorage.setItem("dsh.composer-quill.config", JSON.stringify({mode: "manual"}))""")
        idle_page.goto(URL)
        idle_page.wait_for_function("window.__harnessReady === true")
        idle_dock = idle_page.locator('[data-composer-quill="dock"]')
        idle_dock.wait_for()
        idle_card = idle_page.locator('[data-composer-card]')
        idle_card.evaluate("card => { card.style.marginTop = '8px' }")
        waiting_frame = idle_page.locator('[data-composer-quill="dock-frame"]:visible')
        idle_hint = idle_page.locator('[data-composer-quill="dock-idle"]')
        idle = "Ctrl+Shift+Space" in idle_hint.inner_text() and waiting_frame.is_visible()
        frame_node = waiting_frame.element_handle() if idle else None
        idle_page.evaluate("""() => {
            window.__harness.setComposeTiming({first: 1100, step: 180});
            window.__harness.type("手动补写之前不显示加载状态");
        }""")
        idle_page.locator('[data-composer-input]').focus()
        idle_page.wait_for_timeout(320)
        before_ask = "Ctrl+Shift+Space" in idle_hint.inner_text()
        y_before = idle_card.bounding_box()["y"]
        idle_page.keyboard.press("Control+Shift+Space")
        pending = idle_page.locator('[data-composer-quill="dock-pending"]')
        pending.wait_for(timeout=5000)
        waiting_frame.wait_for(timeout=5000)
        y_pending = idle_card.bounding_box()["y"]
        idle_page.keyboard.press("Escape")
        idle_hint.wait_for(timeout=5000)
        y_after = idle_card.bounding_box()["y"]
        clean = "Ctrl+Shift+Space" in idle_hint.inner_text() and not idle_dock.locator("button").count()
        clean = clean and idle_card.evaluate("card => card.hasAttribute('data-composer-quill-joined')")
        idle_page.keyboard.press("Control+Shift+Space")
        pending.wait_for(timeout=5000)
        waiting_frame.wait_for(timeout=5000)
        waiting_box = waiting_frame.bounding_box()
        pending_box = pending.bounding_box()
        preview = idle_page.locator('[data-composer-quill="proposal-preview"]')
        preview.wait_for(timeout=5000)
        preview_box = preview.bounding_box()
        same_frame = frame_node is not None and frame_node.evaluate("el => el.isConnected") and waiting_frame.bounding_box() == waiting_box
        text_center_delta = abs(pending_box["y"] + pending_box["height"] / 2 - preview_box["y"] - preview_box["height"] / 2)
        y_suggestion = idle_card.bounding_box()["y"]
        idle_page.evaluate("""() => {
            window.__harness.setRunning(true);
            window.__harness.render(window.__harness.draft());
        }""")
        idle_page.wait_for_timeout(600)
        quiet_during_reply = idle_page.locator('[role="status"]').inner_text() == ""
        idle_page.close()
        record(
            "S17 加载和建议共用同一上沿",
            idle and before_ask and clean and quiet_during_reply and same_frame and text_center_delta <= 1
            and y_before == y_pending == y_after == y_suggestion,
            f"空闲={idle} 触发前无加载={before_ask} Esc 后无残留={clean} 回答中不误播报={quiet_during_reply} "
            f"复用外框={same_frame} 文字中心偏差={text_center_delta:.2f}px 输入框位置={[y_before, y_pending, y_after, y_suggestion]}",
        )

        # ---- S18 草稿在建议之内继续输入：复用旧尾巴，延后请求
        reset("")
        h("typeLive('帮我把这段日志', {delay: 40})")
        page.wait_for_timeout(2000)
        base_calls = compose_calls()
        # 继续打「建议尾巴」里的字：此刻建议仍然覆盖草稿
        h("typeLive('，找出', {delay: 60})")
        page.wait_for_timeout(1000)          # 小于延后的 1.2 s
        during = compose_calls()
        ghost_now = h("snapshot()")
        tail_visible = bool((ghost_now["text"]["text"] if ghost_now["text"] else "") or proposal_of(ghost_now))
        page.wait_for_timeout(2200)          # 超过延后阈值
        after = compose_calls()
        record(
            "S18 前缀延长期间复用旧建议",
            during == base_calls and after > base_calls and tail_visible,
            f"calls {base_calls}->{during}->{after} 期间仍有建议={tail_visible}",
        )

        # ---- S19 流式期间灰字要逐步变长（不是只画第一个 delta）
        reset("")
        h("rec.start(60)")
        h("typeLive('帮我把这段日志', {delay: 30})")
        page.wait_for_timeout(2200)
        samples = h("rec.stop()")
        ghost_lengths = sorted({len(s["ghost"]) for s in samples if s["ghost"]})
        grew = len(ghost_lengths) >= 2
        record(
            "S19 灰字随流式增长",
            grew,
            f"灰字长度集合={ghost_lengths[-6:]}",
        )

        # ---- S20 采纳反馈：学到的偏好会重排候选（但不会新增/丢弃）
        reset("")
        # The store must not answer this one: the point is to see the ranking run.
        h('clearSuggestions()')
        # 让「长建议」显得更受欢迎
        h("""setLearning({
            "kind:next": {"shown": 10, "accepted": 9},
            "len:l": {"shown": 10, "accepted": 9},
            "len:xs": {"shown": 10, "accepted": 1},
            "open:word": {"shown": 10, "accepted": 5},
            "greet:no": {"shown": 10, "accepted": 9},
            "end:period": {"shown": 10, "accepted": 5},
            "end:open": {"shown": 10, "accepted": 5},
            "script:zh": {"shown": 10, "accepted": 9}
        })""")
        page.wait_for_timeout(1200)
        snap = h("snapshot()")
        chip = proposal_of(snap)
        learned_first = chip[:12]
        record(
            "S20 学到偏好后重排候选",
            "把刚才那段报错" in chip and "第 1/2 条" in chip,
            f"首条={learned_first!r}",
        )
        h("resetLearning()")

        # ---- S23 真实节奏：快速连打 + 模型慢，取消次数要有上限
        # A real model takes ~1.9s to its first delta. Typing faster than that used
        # to cancel every request that was about to paint the ghost.
        reset("")
        h("resetMetrics()")
        h("setComposeTiming({first: 1800, step: 260})")
        h("rec.start(50)")
        h("typeLive('帮我把这段构建日志从头到尾看一遍，找出最先失败的那一步', {delay: 45})")
        page.wait_for_timeout(600)
        typed_samples = h("rec.stop()")
        typing_s = max(0.1, (typed_samples[-1]["t"] - typed_samples[0]["t"]) / 1000)
        aborts_during_typing = h("aborts()")
        # One cancel per retrigger interval is the worst case the design allows.
        allowed = int(typing_s / 1.5) + 2
        record(
            "S23 快速连打期间取消失控",
            # Before the first delta a superseded request is allowed to finish and
            # be dropped, so zero is a legitimate reading. The bound is the guard.
            aborts_during_typing <= allowed,
            f"{aborts_during_typing} 次取消 / {typing_s:.1f}s（上限 {allowed}）",
        )

        # ---- S24 停手等灰字：停手后必须稳定出现，且不再反复重发
        page.wait_for_timeout(2600)
        settled = h("snapshot()")
        settled_chip = proposal_of(settled)
        settled_ghost = settled["text"]["text"] if settled["text"] else ""
        calls_after_settle = compose_calls()
        page.wait_for_timeout(2400)
        later = h("snapshot()")
        later_chip = proposal_of(later)
        calls_later = compose_calls()
        record(
            "S24 停手后给出灰字",
            bool(settled_chip or settled_ghost),
            f"chip={settled_chip[:24]!r} ghost={settled_ghost[:16]!r}",
        )
        record(
            "S24 灰字在 2.4s 内不消失也不重发",
            # `later_chip == settled_chip` also held for two empty strings, so a build
            # that painted nothing passed. The chip has to exist and stay identical.
            later_chip != "" and later_chip == settled_chip and calls_later - calls_after_settle <= 1,
            f"再次采样 chip={later_chip[:20]!r} 新增请求={calls_later - calls_after_settle}",
        )

        # ---- S71 重载之后 token 还在：token-only 路由一次 401 都不该有
        # The page token is injected into the document; a reload asks for a document
        # that may not carry it. Without the sessionStorage fallback every history and
        # usage read after Ctrl+R came back 401 and the plugin went blind.
        page.reload()
        page.wait_for_function("() => window.__harnessReady === true || window.__harnessError", timeout=15000)
        page.wait_for_timeout(1500)
        seen_unauthorized = h("unauthorized()")
        token_calls = len([c for c in h("calls") if "composer-quill/history" in c["url"] or "composer-quill/usage" in c["url"]])
        record(
            "S71 重载后 token 仍然有效",
            seen_unauthorized == 0 and token_calls >= 1,
            f"401 次数={seen_unauthorized} token 路由请求={token_calls}",
        )

        # ---- S25 频繁取消：模型比重触发更慢时，取消要有界，最后一次仍能出建议
        reset("")
        h("resetMetrics()")
        h("setComposeTiming({first: 3200, step: 300})")
        started = page.evaluate("() => performance.now()")
        for burst in ["第一段快速输入", "第二段继续补充", "第三段再加一句"]:
            h(f"typeLive({burst!r}, {{delay: 55}})")
            page.wait_for_timeout(700)
        elapsed_s = (page.evaluate("() => performance.now()") - started) / 1000
        aborts_slow = h("aborts()")
        allowed_slow = int(elapsed_s / 1.5) + 3
        record(
            "S25 模型比重触发慢时取消有界",
            # An upper bound alone passes for a build that never cancels anything, which
            # is exactly the bug the "cancel on supersede" work removed: with a 3.2 s
            # first delta and three bursts 700 ms apart, at least one superseded
            # request has to be aborted.
            aborts_slow <= allowed_slow and aborts_slow >= 1,
            f"{aborts_slow} 次取消 / {elapsed_s:.1f}s（1 ≤ n ≤ {allowed_slow}）",
        )
        # A 3.2 s first delta plus three frames needs ~4.1 s; poll rather than guess.
        final_chip = ""
        final_ghost = ""
        phase = ""
        for _ in range(16):
            page.wait_for_timeout(500)
            final_snap = h("snapshot()")
            final_chip = proposal_of(final_snap)
            final_ghost = final_snap["text"]["text"] if final_snap["text"] else ""
            phase = (h("store()") or {}).get("phase", "")
            if final_chip or final_ghost:
                break
        record(
            "S25 最终仍能给出建议",
            bool(final_chip or final_ghost),
            f"chip={final_chip[:24]!r} ghost={final_ghost[:16]!r} phase={phase} compose={compose_calls()}",
        )
        h("setComposeTiming({first: 0, step: 220})")

        # ---- S26 长灰字不跑出视口
        # 0.33.7 起灰字挂在 <body> 上做 fixed，预算按视口算，所以它允许越过输入框的
        # 滚动框（那是以前被裁成两行的原因）。这条改为钉住另一件事：再长也不能画到视口外。
        reset("")
        h("setComposeMode('long')")
        h("typeLive('帮我把这段构建日志从头到尾看一遍并逐行给出结论，标出最先失败的那一步以及重试次数', {delay: 35})")
        page.wait_for_timeout(2200)
        # 把视口压到 220 高，预算才会真的夹住这 176px 的灰字：
        # 有上限时它停在 124px 左右，没上限时会一路画到视口外。
        page.set_viewport_size({"width": 980, "height": 220})
        page.wait_for_timeout(400)
        geometry = page.evaluate(
            """() => {
                const editor = document.querySelector('[data-composer-input]');
                const ghost = document.querySelector('[data-composer-quill="text"]');
                const scroll = editor ? editor.closest('.scroll') : null;
                if (!editor || !ghost || !scroll) return null;
                const e = editor.getBoundingClientRect();
                const g = ghost.getBoundingClientRect();
                const s = scroll.getBoundingClientRect();
                return {
                    viewport: window.innerHeight,
                    scrollTop: Math.round(s.top), scrollBottom: Math.round(s.bottom),
                    editorBottom: Math.round(e.bottom),
                    ghostTop: Math.round(g.top), ghostBottom: Math.round(g.bottom),
                    ghostText: (ghost.textContent || '').length,
                    ghostTail: (ghost.textContent || '').slice(-1),
                    display: getComputedStyle(ghost).display,
                };
            }"""
        )
        record(
            "S26 长灰字不跑出视口",
            bool(geometry)
            and geometry["ghostText"] >= 8
            and geometry["ghostBottom"] <= geometry["viewport"] - 6,
            f"渲染 {geometry['ghostText']} 字，结尾 {geometry['ghostTail']!r}，几何 {geometry}",
        )
        h("setComposeMode('ok')")
        page.set_viewport_size({"width": 980, "height": 480})
        page.wait_for_timeout(300)

        # ---- S27 打开对话框后灰字必须消失
        # 灰字层是 fixed + 极高 z-index：打开设置这类对话框时它会画在对话框上面。
        ghost_len = """() => {
            const node = document.querySelector('[data-composer-quill="text"]');
            return node ? (node.textContent || '').length : 0;
        }"""
        # 前面几条场景把假模型调慢过、也切换过模式；从干净页面开始，
        # 否则残留的提案会让这一条测的不是它想测的东西。
        page.reload()
        page.wait_for_function("() => window.__harnessReady === true", timeout=30000)
        h("resetLearning()")
        h("type('')")
        h("typeLive('帮我把这段构建日志从头到尾看一遍', {delay: 40})")
        # 等灰字真的出现再开对话框：固定等待不够稳。
        before_ghost = 0
        for _ in range(12):
            page.wait_for_timeout(400)
            before_ghost = page.evaluate(ghost_len)
            if before_ghost > 0:
                break
        page.evaluate(
            """() => {
                const dialog = document.createElement('div');
                dialog.id = 'fake-dialog';
                dialog.setAttribute('role', 'dialog');
                dialog.setAttribute('aria-modal', 'true');
                dialog.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.3);z-index:9999';
                document.body.appendChild(dialog);
            }"""
        )
        page.wait_for_timeout(600)
        during_ghost = page.evaluate(ghost_len)
        page.evaluate("() => document.getElementById('fake-dialog')?.remove()")
        page.wait_for_timeout(600)
        after_ghost = page.evaluate(ghost_len)
        record(
            "S27 对话框打开时灰字不穿透",
            before_ghost > 0 and during_ghost == 0 and after_ghost > 0,
            f"打开前 {before_ghost} → 打开时 {during_ghost} → 关闭后 {after_ghost}",
        )
        h("typeLive('', {delay: 0})")

        # ---- S28 换行后的灰字回到行首
        reset("")
        h("setComposeMode('long')")
        h("typeLive('试一下灰字显示得怎么样，多写点字', {delay: 35})")
        page.wait_for_timeout(2000)
        lines_info = page.evaluate(
            """() => {
                const ghost = document.querySelector('[data-composer-quill="text"]');
                const editor = document.querySelector('[data-composer-input]');
                if (!ghost || !editor) return null;
                const node = ghost.lastChild;
                const text = node ? node.nodeValue || '' : '';
                if (text === '') return null;
                const range = document.createRange();
                const starts = [];
                let previousTop = null;
                for (let i = 0; i < text.length; i += 1) {
                    range.setStart(node, i);
                    range.setEnd(node, i + 1);
                    const rect = range.getBoundingClientRect();
                    if (previousTop === null || Math.abs(rect.top - previousTop) > 2) {
                        starts.push(Math.round(rect.left));
                        previousTop = rect.top;
                    }
                }
                return {
                    starts,
                    editorLeft: Math.round(editor.getBoundingClientRect().left),
                    ghostLeft: Math.round(ghost.getBoundingClientRect().left),
                };
            }"""
        )
        record(
            "S28 换行后回到行首",
            bool(lines_info)
            and len(lines_info["starts"]) >= 2
            and lines_info["starts"][0] > lines_info["editorLeft"] + 20
            and all(abs(start - lines_info["editorLeft"]) <= 2 for start in lines_info["starts"][1:]),
            f"{lines_info}",
        )
        h("setComposeMode('ok')")

        # ---- S29 Shift+Tab 不是采纳
        reset("")
        h("typeLive('帮我把这段构建日志从头到尾看一遍', {delay: 30})")
        page.wait_for_timeout(1800)
        before_shift_tab = h("draft()")
        h("press({key: 'Tab', shiftKey: true})")
        page.wait_for_timeout(300)
        after_shift_tab = h("draft()")
        record(
            "S29 Shift+Tab 不插入建议",
            before_shift_tab != "" and after_shift_tab == before_shift_tab,
            f"前 {len(before_shift_tab)} 字 → 后 {len(after_shift_tab)} 字",
        )
        h("type('')")

        # ---- S30 光标在句中时采纳：整段替换，不切断原句
        reset("")
        h("typeLive('帮我把这段构建日志从头到尾看一遍', {delay: 30})")
        page.wait_for_timeout(1800)
        before_s30 = h("draft()")
        # 把光标停在句中的第 5 个字之后
        page.evaluate(
            """() => {
                const editor = document.querySelector('[data-composer-input]');
                const node = editor.firstChild;
                const range = document.createRange();
                range.setStart(node, Math.min(5, (node.textContent || '').length));
                range.collapse(true);
                const selection = window.getSelection();
                selection.removeAllRanges();
                selection.addRange(range);
            }"""
        )
        page.evaluate("() => { window.__harnessInserted = null; window.__harnessSetDraft = null }")
        page.wait_for_timeout(200)
        h("press({key: 'Tab'})")
        page.wait_for_timeout(400)
        applied_s30 = page.evaluate("() => ({ inserted: window.__harnessInserted, setDraft: window.__harnessSetDraft })")
        after_s30 = h("draft()")
        record(
            "S30 句中采纳不切断原句",
            # 要么整段替换成「原草稿 + 尾巴」，要么什么都不做；不允许把尾巴插进句子中间。
            (applied_s30["setDraft"] or "").startswith(before_s30)
            and len(applied_s30["setDraft"] or "") > len(before_s30)
            and applied_s30["inserted"] is None,
            f"setDraft={(applied_s30['setDraft'] or '')[:26]!r}… inserted={applied_s30['inserted']} draft={after_s30[:18]!r}…",
        )
        h("type('')")

        # ---- S31 失败要说出来
        # 前面几条场景换过模式、调过假模型的时序；从干净页面开始，这条测的才是失败本身。
        page.reload()
        page.wait_for_function("() => window.__harnessReady === true", timeout=30000)
        reset("")
        h("setComposeMode('fail-always')")
        h("typeLive('帮我把这段构建日志从头到尾看一遍', {delay: 30})")
        # 失败 → 重试一次 → 再失败才落到 error 状态，固定等待不够稳。
        error_shown = None
        for _ in range(16):
            page.wait_for_timeout(400)
            error_shown = page.evaluate(
                """() => {
                    const node = document.querySelector('[data-composer-quill="dock-error"]');
                    return node ? (node.textContent || '') : null;
                }"""
            )
            if error_shown:
                break
        dock_names = page.evaluate(
            """() => Array.from(document.querySelectorAll('[data-composer-quill]'))
                .map((n) => n.getAttribute('data-composer-quill'))
                .filter((name) => name && name.startsWith('dock-'))"""
        )
        state_now = h("store()") or {}
        calls_now = [call for call in (h("calls") or []) if call.get("mode") == "compose"]
        record(
            "S31 失败时显示原因",
            isinstance(error_shown, str) and "建议失败" in error_shown,
            f"dock-error={error_shown!r} phase={state_now.get('phase')} error={state_now.get('error')!r} "
            f"forDraft={state_now.get('forDraft')!r} compose_calls={len(calls_now)} dock={dock_names}",
        )
        h("setComposeMode('ok')")
        h("type('')")

        # ---- S32 灰字上报不再逐帧，也不再带草案原文
        reset("")
        h("setComposeMode('long')")
        h("typeLive('帮我把这段构建日志从头到尾看一遍，并按时间顺序列出每一步', {delay: 25})")
        page.wait_for_timeout(2600)
        beacons = page.evaluate(
            """() => (window.__harness.calls || [])
                .filter((call) => call.mode === 'beacon' && call.event === 'paint')
                .map((call) => call.detail || '')"""
        )
        with_text = [detail for detail in beacons if '"text"' in detail]
        with_length = [detail for detail in beacons if 'proposalChars' in detail]
        record(
            "S32 灰字上报不再逐帧",
            # 一次流式补写有 40+ 个增量；4 次、5 次、6 次都说明「不是逐帧」。
            # 上限放到 8，逐帧回归（会到几十次）仍然会被抓住。
            1 <= len(beacons) <= 8 and not with_text and len(with_length) == len(beacons),
            f"paint 上报 {len(beacons)} 次，带原文 {len(with_text)} 次，带长度 {len(with_length)} 次",
        )
        h("setComposeMode('ok')")
        h("type('')")

        # ---- S33 设置控件都有可访问名
        page.reload()
        page.wait_for_function("() => window.__harnessReady === true", timeout=30000)
        page.evaluate("() => window.__harness.showSettings()")
        page.wait_for_timeout(500)
        names = page.evaluate(
            """() => ['settings-mode', 'settings-language', 'settings-debounce', 'settings-timeout']
                .map((key) => {
                    const node = document.querySelector('[data-composer-quill="' + key + '"]');
                    if (!node) return [key, null];
                    const label = node.getAttribute('aria-label') || '';
                    const labelled = node.id ? document.querySelector('label[for="' + node.id + '"]') : null;
                    return [key, label || (labelled ? (labelled.textContent || '') : '')];
                })"""
        )
        unnamed = [key for key, name in names if not name]
        page.evaluate("""() => Object.defineProperty(navigator, 'clipboard', { configurable: true,
            value: { writeText: async (text) => { window.__copiedDiagnostic = text; } } })""")
        copy_button = page.locator('[data-composer-quill="settings-copy-diagnostics"]')
        copy_button.click()
        page.wait_for_function("typeof window.__copiedDiagnostic === 'string'")
        copied = page.evaluate("window.__copiedDiagnostic")
        diagnostics_ok = all(part in copied for part in ("DSH: 0.2.2-rc.5", "Install source: local-link", "client bundle registered"))
        diagnostics_ok = diagnostics_ok and "private-fixture-path" not in copied
        page.evaluate("""() => Object.defineProperty(navigator, 'clipboard', { configurable: true,
            value: { writeText: async () => { throw new Error('denied'); } } })""")
        copy_button.click()
        fallback = page.locator('[data-composer-quill="settings-diagnostics-text"]').input_value()
        narrow = page.evaluate("""() => {
            const host = document.getElementById('settings-host');
            host.style.width = '320px';
            const panel = host.querySelector('[data-composer-quill="settings-row"]');
            const first = panel.querySelector('section');
            const row = first.querySelector('button').parentElement.parentElement;
            return {
                overflow: panel.scrollWidth > panel.clientWidth,
                stacked: row.lastElementChild.offsetTop > row.firstElementChild.offsetTop,
            };
        }""")
        record(
            "S33 设置控件有可访问名且窄窗口可读",
            not unnamed and not narrow["overflow"] and narrow["stacked"] and diagnostics_ok and fallback == copied,
            f"缺名: {unnamed} 窄窗口={narrow} 诊断可复制={diagnostics_ok} 手动复制备用={fallback == copied}",
        )
        page.reload()
        page.wait_for_function("() => window.__harnessReady === true", timeout=30000)

        # ---- S34 播报不逐帧，且最终只说一次结果
        reset("")
        h("setComposeMode('long')")
        page.evaluate(
            """() => {
                window.__liveChanges = [];
                const node = document.querySelector('[role="status"]');
                if (!node) { window.__liveChanges.push('<no live region>'); return }
                window.__liveText = () => node.textContent || '';
                const observer = new MutationObserver(() => {
                    window.__liveChanges.push(node.textContent || '');
                });
                observer.observe(node, { childList: true, characterData: true, subtree: true });
                window.__liveObserver = observer;
            }"""
        )
        h("typeLive('帮我把这段构建日志从头到尾看一遍，并按时间顺序列出每一步', {delay: 25})")
        page.wait_for_timeout(3200)
        changes = page.evaluate(
            """() => {
                if (window.__liveObserver) window.__liveObserver.disconnect();
                const seen = [];
                for (const text of (window.__liveChanges || [])) {
                    if (text !== '' && seen[seen.length - 1] !== text) seen.push(text);
                }
                return { distinct: seen, final: window.__liveText ? window.__liveText() : '' };
            }"""
        )
        record(
            "S34 播报不逐帧",
            1 <= len(changes["distinct"]) <= 3
            and changes["final"].startswith("建议：")
            and len(changes["final"]) > len("建议："),
            f"播报变化 {len(changes['distinct'])} 次，最终={changes['final'][:40]!r}",
        )
        h("setComposeMode('ok')")
        h("type('')")

        # ---- S35 Esc 之后 Tab 交还给宿主
        reset("")
        h("typeLive('这段日志重新整理一下', {delay: 40})")
        page.wait_for_timeout(1800)
        before_focus = page.evaluate("() => document.activeElement ? document.activeElement.tagName : null")
        h("press({key: 'Escape'})")
        page.wait_for_timeout(300)
        after_escape = page.evaluate(
            """() => {
                const chip = document.querySelector('[data-composer-quill="dock-suggestion"]');
                return chip ? 'chip 仍在' : 'chip 已消失';
            }"""
        )
        # A synthetic KeyboardEvent never moves focus: Tab traversal needs a trusted key.
        page.focus('[data-composer-input]')
        page.wait_for_timeout(100)
        page.keyboard.press("Tab")
        page.wait_for_timeout(300)
        after_tab = page.evaluate(
            """() => {
                const editor = document.querySelector('[data-composer-input]');
                return { stillInEditor: document.activeElement === editor, draft: window.__harness.draft() };
            }"""
        )
        record(
            "S35 Esc 之后 Tab 交还宿主",
            after_escape == "chip 已消失" and not after_tab["stillInEditor"],
            f"Esc 后 {after_escape}；Tab 后仍在输入框={after_tab['stillInEditor']} 焦点原在 {before_focus}",
        )

        # ---- S36 切到新会话只问一次（#3 的真相：多出来的那次是 /history 读取）
        reset("")
        h("typeLive('先说一句占位的话', {delay: 20})")
        page.wait_for_timeout(1600)
        h("type('')")
        page.wait_for_timeout(500)
        h("setSession('s-second')")
        page.wait_for_timeout(900)
        h("setSession('s-third')")
        page.wait_for_timeout(900)
        per_session = {}
        history_reads = {}
        for call in h("calls"):
            session = call.get("sessionId")
            if session not in ("s-second", "s-third"):
                continue
            if call.get("mode") == "next":
                per_session[session] = per_session.get(session, 0) + 1
            elif call.get("mode") == "history":
                history_reads[session] = history_reads.get(session, 0) + 1
        record(
            "S36 切会话只问一次",
            per_session.get("s-second") == 1 and per_session.get("s-third") == 1,
            f"每个新会话的 next 次数={per_session}（期望各 1），history 读取={history_reads}",
        )

        # ---- S37 失败重试不能活过会话切换
        reset("")
        h("setComposeMode('fail-always')")
        h("typeLive('这段日志重新整理一下再发我', {delay: 25})")
        page.wait_for_timeout(1500)   # 失败 → 重试定时器已挂上（1200ms）
        armed = h("store()") or {}
        before_switch = len([c for c in h("calls") if c.get("mode") == "compose"])
        # 切会话后立刻清空输入框：之后再出现同草稿的 compose 调用，就只能是那次重试
        h("setSession('s-other')")
        h("type('')")
        # The next retry is ~4 s out: wait past it, or the check can only pass.
        page.wait_for_timeout(4500)
        after = [c for c in h("calls") if c.get("mode") == "compose"][before_switch:]
        stale = [c for c in after if c.get("draft") == "这段日志重新整理一下再发我"]
        # The switch remounts the dock, so the new instance may ask once for the draft
        # it now shows. A retry surviving the switch would add a second attempt inside
        # this 4.5 s window, which is what this pins: at most one, never a repeat.
        record(
            "S37 失败重试不能活过会话切换",
            armed.get("phase") == "error" and before_switch >= 1 and len(stale) <= 1,
            f"切换前 phase={armed.get('phase')}；切换后同草稿的 compose 调用={len(stale)}（重试会造成第二次）",
        )
        h("setComposeMode('ok')")
        h("type('')")

        # ---- S38 采纳后可撤销，撤销回到采纳前
        reset("")
        h("typeLive('这段日志', {delay: 30})")
        page.wait_for_timeout(1400)
        before_accept = h("draft()")
        page.locator('[data-composer-quill="proposal-action"]').click()
        page.wait_for_timeout(300)
        after_accept = h("draft()")
        undo_chip = page.evaluate(
            """() => { const n = document.querySelector('[data-composer-quill="dock-undo"]'); return n ? n.textContent : null }"""
        )
        pointer = h("calls.some(call => call.event === 'adopted' && call.via === 'pointer')")
        undo_box = page.locator('[data-composer-quill="dock-undo"]').bounding_box()
        page.mouse.click(undo_box["x"] + undo_box["width"] / 2, undo_box["y"] + undo_box["height"] / 2)
        blank_click_safe = h("draft()") == after_accept
        page.locator('[data-composer-quill="undo-action"]').click()
        page.wait_for_timeout(400)
        record(
            "S38 采纳后可撤销",
            after_accept != before_accept and bool(undo_chip) and pointer and blank_click_safe and h("draft()") == before_accept
            and h("calls.some((a, _, all) => a.event === 'adopted' && a.id && a.via === 'pointer' && ['shown','undone'].every(stage => all.filter(x => x.id === a.id && x.event === stage && !x.sessionId).length === 1))"),
            f"采纳前={before_accept!r} 采纳后={after_accept[:16]!r} 按钮={undo_chip!r} 撤销后={h('draft()')!r}",
        )

        # ---- S39 采纳后再打字，撤销入口消失
        page.wait_for_timeout(300)
        page.evaluate("""() => { const n = document.querySelector('[data-composer-quill="dock-undo"]'); return Boolean(n) }""")
        h("type('这')")
        page.wait_for_timeout(300)
        undo_after_typing = page.evaluate(
            """() => { const n = document.querySelector('[data-composer-quill="dock-undo"]'); return n ? n.textContent : null }"""
        )
        record(
            "S39 再打字后撤销入口消失",
            undo_after_typing is None,
            f"打字后按钮={undo_after_typing!r} draft={h('draft()')!r}",
        )
        h("type('')")

        # ---- S40 失败行可点击重试
        # 前面几条留下的 claim 与焦点状态会拦掉请求；从干净页面开始，这条测的才是重试本身
        page.reload()
        page.wait_for_function("() => window.__harnessReady === true", timeout=30000)
        page.wait_for_timeout(300)
        reset("")
        page.focus('[data-composer-input]')
        h("setComposeMode('fail-always')")
        # 用一个没被前面场景用过的草稿：same-draft 的「刚采纳过」保护会拦掉重复请求
        h("typeLive('帮我把这次的失败重试路径验证一下', {delay: 25})")
        # 失败 → 自动重试也在飞 → 再失败才落到 error，所以轮询而不是死等
        error_chip = None
        for _ in range(16):
            page.wait_for_timeout(400)
            error_chip = page.evaluate(
                """() => { const n = document.querySelector('[data-composer-quill="dock-error"]'); return n ? { text: n.textContent, tag: n.tagName } : null }"""
            )
            if error_chip:
                break
        before_retry = len([c for c in h("calls") if c.get("mode") == "compose"])
        retry_frame = page.locator('[data-composer-quill="dock-frame"]:visible').element_handle(timeout=2500)
        page.locator('[data-composer-quill="retry-action"]').click()
        page.wait_for_timeout(700)
        after_retry = len([c for c in h("calls") if c.get("mode") == "compose"])
        record(
            "S40 失败行可点击重试",
            bool(error_chip) and error_chip["tag"] == "BUTTON" and after_retry > before_retry
            and retry_frame.evaluate("el => el.isConnected"),
            f"按钮={error_chip} compose {before_retry}->{after_retry}",
        )

        # ---- S41 连点重试只多发一次
        clicked = page.evaluate(
            """() => {
                const n = document.querySelector('[data-composer-quill="dock-error"]');
                if (!n) return false;
                n.click();
                n.click();
                return true;
            }"""
        )
        page.wait_for_timeout(900)
        after_double = len([c for c in h("calls") if c.get("mode") == "compose"])
        record(
            "S41 连点重试只多发一次",
            clicked and after_double - after_retry <= 2,
            f"连点后 compose {after_retry}->{after_double}（上限 +2，含失败瞬间的自动重试）",
        )
        h("setComposeMode('ok')")
        h("type('')")

        # ---- S42 「没有需要改的地方」要说出来，2.5 秒后回到空闲
        page.reload()
        page.wait_for_function("() => window.__harnessReady === true", timeout=30000)
        page.wait_for_timeout(300)
        h("setComposeMode('unchanged')")
        page.evaluate("() => window.__harness.setSession('s-empty')")
        page.wait_for_timeout(200)
        page.focus('[data-composer-input]')
        h("typeLive('帮我把这段日志整理一下再发我', {delay: 25})")
        empty_chip = None
        for _ in range(16):
            page.wait_for_timeout(300)
            empty_chip = page.evaluate(
                """() => { const n = document.querySelector('[data-composer-quill="dock-empty"]'); return n ? n.textContent : null }"""
            )
            if empty_chip:
                break
        empty_joined = page.locator("[data-composer-card]").evaluate("el => el.hasAttribute('data-composer-quill-joined')")
        page.wait_for_timeout(2700)
        after_ttl = page.evaluate(
            """() => {
                const empty = document.querySelector('[data-composer-quill="dock-empty"]');
                const row = document.querySelector('[data-composer-quill="dock"]');
                return { empty: empty ? empty.textContent : null,
                    idle: Boolean(row?.querySelector('[data-composer-quill="dock-idle"]')?.textContent.trim()) };
            }"""
        )
        new_page = browser.new_page()
        new_page.goto(URL)
        new_page.wait_for_function("window.__harnessReady === true")
        new_page.evaluate("""() => {
            const fetch = window.fetch;
            window.fetch = async (url, init) => {
                const body = JSON.parse(init?.body || '{}');
                if (body.sessionId === 'new-empty-session' && String(url).includes('/history')) {
                    return new Response(JSON.stringify({items: []}), {
                        headers: {'content-type': 'application/json'}
                    });
                }
                if (body.mode === 'next' && body.sessionId === 'new-empty-session') {
                    await new Promise(resolve => { window.__returnEmptyNext = resolve; });
                    return new Response(JSON.stringify({candidates: [], reason: 'empty-thread'}), {
                        headers: {'content-type': 'application/json'}
                    });
                }
                return fetch(url, init);
            };
            window.__emptyNoticeSeen = false;
            window.__newSessionStatusSeen = false;
            const observer = new MutationObserver(() => {
                if (document.querySelector('[data-composer-quill="dock-empty"]')) window.__emptyNoticeSeen = true;
                const row = document.querySelector('[data-composer-quill="dock"][data-session="new-empty-session"]');
                if (row?.querySelector('[data-composer-quill^="dock-"]:not([data-composer-quill="dock-frame"]):not([data-composer-quill="dock-idle"])')) {
                    window.__newSessionStatusSeen = true;
                }
            });
            observer.observe(document.getElementById('dock'), {childList: true, subtree: true});
            window.__harness.setSession('new-empty-session');
        }""")
        new_page.wait_for_function("typeof window.__returnEmptyNext === 'function'", timeout=5000)
        new_page.wait_for_timeout(230)
        new_page.evaluate("window.__returnEmptyNext()")
        new_page.wait_for_function("""() => {
            const state = window.__harness.store();
            return state?.sessionId === 'new-empty-session' && state.phase === 'empty' && state.kind === 'next';
        }""", timeout=5000)
        new_page.wait_for_timeout(200)
        blank_session = new_page.evaluate("""() => !window.__emptyNoticeSeen
            && !window.__newSessionStatusSeen
            && document.querySelector('[data-composer-quill="dock-idle"]')?.textContent === '输入草稿后可补写'""")
        blank_frame = new_page.locator('[data-composer-quill="dock-frame"]').element_handle()
        new_page.evaluate("""() => {
            window.__harness.setComposeTiming({first: 350, step: 180});
            window.__harness.typeLive('检查新会话草稿里的这段配置', {delay: 25});
        }""")
        new_page.locator('[data-composer-quill="dock-pending"]').wait_for(timeout=5000)
        ready = new_page.locator('[data-composer-quill="proposal-action"]')
        ready.wait_for(timeout=5000)
        compose_works = ready.is_visible() and blank_frame.evaluate("el => el.isConnected")
        new_page.close()
        record(
            "S42 草稿无待改项才显示补写完成",
            bool(empty_chip) and empty_joined and after_ttl["empty"] is None and after_ttl["idle"] and blank_session and compose_works,
            f"草稿显示 {empty_chip!r}，2.7s 后恢复空闲={after_ttl['idle']}；新会话无闪现={blank_session}，打字后仍能补写={compose_works}",
        )
        h("setComposeMode('ok')")
        h("type('')")

        # ---- S43 两个开关各管一件事：关掉「补写」后打字不再请求
        # 直接改配置（设置卡片由夹具临时挂载，重复挂载会留下旧的 React 树，点击不可靠）
        def set_flag(name, value):
            page.evaluate(
                """(payload) => {
                    const key = 'dsh.composer-quill.config';
                    let raw = {};
                    try { raw = JSON.parse(window.localStorage.getItem(key) || '{}') } catch {}
                    raw[payload.name] = payload.value;
                    window.localStorage.setItem(key, JSON.stringify(raw));
                }""",
                {'name': name, 'value': value},
            )
            page.reload()
            page.wait_for_function("() => window.__harnessReady === true", timeout=30000)
            page.wait_for_timeout(300)
        
        set_flag('composeEnabled', False)
        page.focus('[data-composer-input]')
        before_calls = len([c for c in h('calls') if c.get('mode') == 'compose'])
        h("typeLive('关掉补写之后不该再有请求', {delay: 25})")
        page.wait_for_timeout(1600)
        after_calls = len([c for c in h('calls') if c.get('mode') == 'compose'])
        set_flag('composeEnabled', True)
        page.focus('[data-composer-input]')
        h("typeLive('打开之后应该又能补写了', {delay: 25})")
        page.wait_for_timeout(1600)
        resumed = len([c for c in h('calls') if c.get('mode') == 'compose'])
        record(
            "S43 关掉补写后不再请求",
            after_calls == before_calls and resumed > after_calls,
            f"compose {before_calls}->{after_calls}->{resumed}（关掉时 0 增长，打开后恢复）",
        )

        h("type('')")


        # ---- S45 消耗面板：有数字，点重置后归零
        page.reload()
        page.wait_for_function("() => window.__harnessReady === true", timeout=30000)
        page.wait_for_timeout(300)
        h("showSettings()")
        page.wait_for_timeout(600)
        def activity_control(key):
            return page.locator(f'[data-composer-quill="activity-{key}"]')
        activity_control("toggle").click()
        activity_control("summary").wait_for()
        week = activity_control("summary").inner_text()
        activity_control("1").click()
        empty = page.locator('[data-composer-quill="activity"]').inner_text()
        activity_control("30").click()
        month = activity_control("summary").inner_text()
        activity_control("refresh").click()
        activity_control("summary").wait_for()
        activity_ok = "37.5%" in week and "840 ms" in week and "还没有" in empty and "40%" in month
        reset_copy = page.evaluate(
            """() => {
                const button = document.querySelector('[data-composer-quill="usage-reset"]');
                const hint = document.querySelector('[data-composer-quill="usage-reset-hint"]');
                return { label: button ? button.textContent : '', hint: hint ? hint.textContent : '' };
            }"""
        )
        panel = page.evaluate(
            """() => {
                const node = document.querySelector('[data-composer-quill="usage-panel"]');
                return node ? node.textContent : null;
            }"""
        )
        record(
            "S45 消耗面板显示用量",
            activity_ok and panel is not None
            and "147" in panel
            and "12 次" in panel
            and "2.9k 入" in panel
            and ("累计" in panel or "usage.lifetime" in panel)
            and reset_copy["label"] == "清空本地用量统计"
            and all(word in reset_copy["hint"] for word in ("调用", "Token", "估算费用", "采纳", "无法恢复", "不会删除对话", "服务商账单")),
            f"面板={(panel or '')[:80]!r} 清空提示={reset_copy['hint']!r}",
        )

        page.evaluate(
            """() => { const b = document.querySelector('[data-composer-quill="usage-reset"]'); if (b) b.click() }"""
        )
        page.wait_for_timeout(600)
        after = page.evaluate(
            """() => { const node = document.querySelector('[data-composer-quill="usage-panel"]'); return node ? node.textContent : null }"""
        )
        record(
            "S45 重置后归零",
            after is not None and "147" not in after and "0 次" in after
            and activity_control("toggle").get_attribute("aria-expanded") == "false",
            f"重置后={(after or '')[:80]!r}",
        )

        # ---- S77 用量面板按会话显示采纳和调用次数
        rows = page.evaluate(
            """() => Array.from(document.querySelectorAll('[data-composer-quill="usage-session"]')).map((n) => n.textContent)"""
        )
        unknown_row = page.evaluate(
            """() => { const n = document.querySelector('[data-composer-quill="usage-session-unknown"]'); return n ? n.textContent : null }"""
        )
        record(
            "S77 用量面板分开显示采纳与调用",
            len(rows) == 3
            and "采纳 2 · 调用 5" in rows[0]
            and "采纳 1 · 调用 4" in rows[1]
            and all("%" not in row for row in rows)
            and "采纳 1（无调用）" in rows[2]
            and unknown_row is not None
            and "1" in unknown_row,
            f"会话行={rows} unknown={unknown_row!r}",
        )

        # ---- S46 设置里选的模型会随请求发给宿主（issue #4）
        page.evaluate("() => window.__harness.setSession('s46')")
        page.wait_for_timeout(200)
        h("showSettings()")
        page.wait_for_timeout(600)
        model_select = page.locator('[data-composer-quill="settings-model"]')
        selects = model_select.count()
        options = model_select.locator("option").all_inner_texts() if selects == 1 else []
        record(
            "S46 设置里有模型选择器",
            selects == 1 and len(options) >= 2,
            f"选择器={selects} 选项={options}",
        )
        if selects == 1 and len(options) >= 2:
            model_select.select_option("deepseek::v4-flash")
            page.wait_for_timeout(300)
            stored = page.evaluate(
                "() => JSON.parse(localStorage.getItem('dsh.composer-quill.config') || '{}').modelRoute"
            )
            record(
                "S46 选择后写入配置",
                stored == {"provider": "deepseek", "model": "v4-flash"},
                f"选项={options} 存下={stored}",
            )
            h("type('')")
            page.evaluate("() => window.__harness.setSession('s46-b')")
            page.wait_for_timeout(200)
            page.focus("[data-composer-input]")
            h("typeLive('帮我看下这个报错', {delay: 20})")
            page.wait_for_timeout(2500)
            sent = [c for c in h("calls") if c.get("mode") == "compose"]
            record(
                "S46 请求带上所选模型",
                bool(sent) and sent[0].get("model") == {"provider": "deepseek", "model": "v4-flash"},
                f"请求={sent[0].get('model') if sent else None}",
            )
        h("type('')")

        # ---- S47 思考强度：选项可读，选完后请求带上档位
        thinking = page.locator('[data-composer-quill="settings-reasoning"]')
        thinking_selects = thinking.count()
        labels = thinking.locator("option").all_inner_texts() if thinking_selects == 1 else []
        record("S47 设置里有思考强度", thinking_selects == 1 and len(labels) >= 2, f"选择器={thinking_selects} 选项={labels}")
        if thinking_selects == 1 and len(labels) >= 2:
            thinking.select_option("high")
            page.wait_for_timeout(300)
            stored_reasoning = page.evaluate(
                "() => JSON.parse(localStorage.getItem('dsh.composer-quill.config') || '{}').reasoning"
            )
            record("S47 选择后写入配置", stored_reasoning == "high", f"选项={labels} 存下={stored_reasoning}")
            h("type('')")
            page.evaluate("() => window.__harness.setSession('s47')")
            page.wait_for_timeout(200)
            before_asked = len([c for c in h("calls") if c.get("mode") == "compose"])
            page.focus("[data-composer-input]")
            h("typeLive('帮我看看这个报错', {delay: 20})")
            page.wait_for_timeout(2500)
            # calls 是整场累积的：只看这次设置之后发出的请求
            asked = [c for c in h("calls") if c.get("mode") == "compose"][before_asked:]
            record(
                "S47 请求带上思考档位",
                bool(asked) and asked[-1].get("reasoning") == "high",
                f"新增 {len(asked)} 条，档位={asked[-1].get('reasoning') if asked else None}",
            )
            # 回到默认，免得影响后面的用例
            thinking.select_option("off")
            page.wait_for_timeout(200)
        h("type('')")

        # ---- S56 没有可见建议时，Esc 也要清掉残留灰字（issue #11）
        # 上一版只在 `visible` 为真时才接住 Esc：灰字是上一个状态画上去的，此刻
        # 屏幕上没有可展示的建议，按键就什么都不做 —— 用户看到的是「Esc 关不掉」。
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_function("() => window.__harnessReady === true")
        page.wait_for_timeout(1200)
        h("setComposeMode('unchanged')")
        h("press({key: 'Shift'})")
        h("typeLive('把这段构建日志按时间顺序排一下', {delay: 20})")
        page.wait_for_timeout(900)
        s56_snap = h("snapshot()")
        s56_visible = bool(s56_snap.get("proposal") or {})
        s56_before = h("orphanLayer('上一版的残影')")
        s56_orphan_before = h("orphanCount()")
        h("press({key: 'Escape'})")
        page.wait_for_timeout(150)
        s56_orphan_after = h("orphanCount()")
        s56_layers = h("layerCount()")
        h("setComposeMode('ok')")
        # Esc on an empty composer clears the store completely; the next scenario has
        # to start from a served document, or it inherits "nothing is loaded yet".
        page.evaluate("() => { try { localStorage.clear() } catch {} }")
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_function("() => window.__harnessReady === true")
        page.wait_for_timeout(600)
        record(
            "S56 没有可见建议时 Esc 也要清掉残留灰字",
            s56_visible is False and s56_orphan_before == 1 and s56_orphan_after == 0 and s56_layers <= 1,
            f"可见={s56_visible} 插入前={s56_before} 残影={s56_orphan_before} 按 Esc 后残影={s56_orphan_after} 图层={s56_layers}",
        )
        reset("")

        # ---- S57 同一块输入框上永远只有一块灰字（issue #11）
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_function("() => window.__harnessReady === true")
        h("setComposeMode('long')")
        h("setComposeTiming({first: 150, step: 400})")
        h("press({key: 'Shift'})")
        h("typeLive('把这段访问日志按时间顺序排一下', {delay: 20})")
        page.wait_for_timeout(900)
        s57_mid = h("layerCount()")
        s57_inserted = h("orphanLayer('另一块残影')")
        page.wait_for_timeout(1200)
        s57_after = h("layerCount()")
        s57_duel = h("layerDuel('A', 'B')")
        h("setComposeMode('ok')")
        h("setComposeTiming({first: 0, step: 220})")
        record(
            "S57 同一块输入框上永远只有一块灰字",
            s57_mid >= 1 and s57_inserted >= 2 and s57_after <= 1 and s57_duel.get("layers") == 1,
            f"流中={s57_mid} 插入后={s57_inserted} 再画之后={s57_after} 两个 dock 同时画={s57_duel.get('layers')} 留下={s57_duel.get('winner')!r}",
        )
        reset("")

        # ---- S58 焦点在另一个输入框里，快捷键仍然有效（issue #11）
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_function("() => window.__harnessReady === true")
        s58_focused = h("secondComposer('第二个输入框')")
        s58_uses = h("layerUsesFocused()")
        s58_orphan = h("orphanLayer('第二个输入框的残影')")
        h("pressFocused({key: 'Escape'})")
        page.wait_for_timeout(150)
        s58_layers = h("layerCount()")
        record(
            "S58 焦点在另一个输入框里 Esc 仍然被接住",
            s58_focused is True and s58_orphan >= 1 and s58_layers == 0,
            f"焦点落下={s58_focused} 残影={s58_orphan} Escape 后图层={s58_layers}",
        )
        _ = s58_uses
        # Hand the screen back: the second composer was never a real draft, and the
        # safety net reads the focused composer. Leaving it focused with text made
        # the next scenario look like it had a draft (S48 caught that).
        page.evaluate("() => { try { localStorage.clear() } catch {} }")
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_function("() => window.__harnessReady === true")
        page.wait_for_timeout(600)
        h("setSession('s-harness')")
        reset("")

        # ---- S59 清空草稿之后，属于那句话的尾巴不许留在空输入框里（0.33.3 截图）
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_function("() => window.__harnessReady === true")
        h("setComposeMode('ok')")
        h("press({key: 'Shift'})")
        h("typeLive('测试过了吗，你可以自己操作电脑进行测试', {delay: 20})")
        page.wait_for_timeout(1600)
        s59_before = proposal_of(h("snapshot()"))
        page.keyboard.press("Control+a")
        page.keyboard.press("Delete")
        page.wait_for_timeout(400)
        s59_after = proposal_of(h("snapshot()"))
        s59_store = h("store()")
        record(
            "S59 草稿清空后，那句话的尾巴不许留在空输入框里",
            s59_before != "" and s59_after == "" and s59_store.get("kind") == "compose",
            f"清空前={s59_before!r} 清空后={s59_after!r} 存储仍属于={s59_store.get('kind')}",
        )
        reset("")

        # ---- S60 关掉分会话面板（卸载 dock）时，图层必须跟着消失
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_timeout(1200)
        h("setComposeMode('long')")
        h("setComposeTiming({'first': 120, 'step': 300})")
        h("typeLive('把这段访问日志按时间顺序排一下')")
        page.wait_for_timeout(700)
        s60_before = h("layerCount()")
        s60_after = h("unmountDock()")
        # React runs a passive cleanup a beat after the unmount: poll instead of
        # trusting the first read (0.33.4's S60 read too early and passed by luck).
        deadline = time.time() + 1.5
        while time.time() < deadline:
            s60_after = h("layerCount()")
            if s60_after == 0:
                break
            page.wait_for_timeout(80)
        h("setComposeMode('ok')")
        record(
            "S60 面板卸载后不许留下任何一块灰字",
            s60_before >= 1 and s60_after == 0,
            f"卸载前图层={s60_before} 卸载后={s60_after}",
        )

        # ---- S61 新面板挂载时就该把旧面板留下的灰字收走
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_timeout(1200)
        s61 = h("staleLayerSweep()")
        record(
            "S61 新面板挂载会收走旧面板留下的灰字",
            s61.get("made") is True and s61.get("before") == 1 and s61.get("layers") == 0,
            f"挂载前图层={s61.get('before')} 认领后={s61.get('layers')}",
        )

        # ---- S62 只画进自己那块输入框
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_timeout(1200)
        s62_one = h("composerProbe()")
        h("secondComposer('第二个输入框')")
        s62_two = h("composerProbe()")
        record(
            "S62 补全只画进自己那块输入框",
            s62_one.get("made") is True and s62_one.get("ownIsFirst") is True
            and s62_one.get("stranger") is None
            and s62_two.get("ownIsFirst") is True and s62_two.get("composers") == 2
            and s62_two.get("stranger") is None,
            f"单输入框={s62_one} 双输入框={s62_two}",
        )

        # ---- S63 宿主重建输入框节点之后，建议不能跟着旧节点一起消失
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_timeout(1200)
        h("setComposeMode('long')")
        # Let the stream finish first: a field rebuilt while nothing else is happening is
        # the only way to tell a repaint on demand from a repaint on the next chunk.
        h("setComposeTiming({'first': 60, 'step': 20})")
        h("typeLive('把这段构建日志按时间顺序排一下')")
        page.wait_for_timeout(1500)
        s63_before = h("ghostHome()")
        s63_swap = h("swapComposer()")
        page.wait_for_timeout(500)
        s63_after = h("ghostHome()")
        s63_layers = h("layerCount()")
        h("setComposeMode('ok')")
        record(
            "S63 输入框节点被整体替换后建议还在",
            bool(s63_before.get("text")) and s63_swap.get("swapped") is True
            and bool(s63_after.get("text")) and s63_layers == 1,
            f"换前={s63_before} 换后={s63_after} 图层={s63_layers}",
        )

        # ---- S64 长建议整段留在输入框里：卡片撑高，不铺底板、不拿省略号截断
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_timeout(1200)
        h("setComposeMode('huge')")
        h("typeLive('把这段构建日志')")
        page.wait_for_timeout(2500)
        s64 = h("ghostFit()")
        # Prove the page still answers after a long suggestion: read something only a
        # live, rendered composer can produce. `1 + 1 == 2` was true whatever happened.
        # Liveness, not arithmetic: one more keystroke has to reach the editor after a
        # 400-character suggestion was laid out. A frozen main thread fails here.
        before_text = page.evaluate(
            "() => (document.querySelector('[data-composer-input]')?.textContent ?? '')"
        )
        page.keyboard.type("啊")
        page.wait_for_timeout(320)
        after_text = page.evaluate(
            "() => (document.querySelector('[data-composer-input]')?.textContent ?? '')"
        )
        alive = "啊" in after_text and len(after_text) > len(before_text)
        h("setComposeMode('ok')")
        record(
            "S64 长建议把输入框撑高，整段留在输入区里",
            s64.get("truncated") is False
            and (s64.get("chars") or 0) > 300
            and (s64.get("textHeight") or 0) > 120
            and alive is True
            and s64.get("hostParent") == "BODY"
            # 不再有自己的底板：靠宿主那张卡片长高来装下灰字
            and s64.get("panelExists") is False
            and (s64.get("cardHeight") or 0) >= (s64.get("textHeight") or 0) - 4
            and (s64.get("insideCard") is not None and s64.get("insideCard") >= -2)
            and alive,
            f"字数={s64.get('chars')} 截断={s64.get('truncated')} 灰字高={s64.get('textHeight')} "
            f"卡片高={s64.get('cardHeight')} 卡内余量={s64.get('insideCard')} "
            f"底板={s64.get('panelExists')} 编辑器min-h={s64.get('editorMinHeight')} 应答={alive}",
        )

        # ---- S95 宿主把高度钉死时，截断处要写清还剩多少字（…+N）
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_timeout(1200)
        # 把卡片高度钉死：撑高一定失败，灰字只能按可见高度截断——这正是要看提示的场景。
        page.add_style_tag(content=".scroll { height: 33px !important; overflow: hidden; }")
        h("setComposeMode('huge')")
        h("typeLive('把这段构建日志')")
        page.wait_for_timeout(2500)
        s95 = h("ghostFit()")
        s95_away = s95.get("clippedAway")
        record(
            "S95 放不下时截断处写明还剩多少字",
            s95.get("truncated") is True
            and isinstance(s95_away, int)
            and s95_away > 0
            and str(s95.get("painted") or "").endswith(f"…+{s95_away}"),
            f"截断={s95.get('truncated')} 剩余={s95_away} 尾巴={str(s95.get('painted'))[-12:]!r}",
        )

        # ---- S65 安全网只读本 dock 的输入框：别的框里没发出的草稿不许外发
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_timeout(1200)
        h("clearSuggestions()")
        h("calls.length = 0")
        h("secondComposer('FOREIGN-PANE-DRAFT 把这段日志按时间顺序排一下')")
        # 安全网 3s 一跳；等两跳，让「读错输入框」这件事有两次机会发生
        page.wait_for_timeout(4200)
        s65_calls = h("calls.map(c => c.draft)")
        s65_foreign = [d for d in (s65_calls or []) if "FOREIGN-PANE-DRAFT" in (d or "")]
        s65_mine = h("draft()")
        record(
            "S65 别的输入框里的草稿不会被当成这个会话的草稿",
            s65_foreign == [] and "FOREIGN-PANE-DRAFT" not in (s65_mine or ""),
            f"外发={s65_foreign} 本框={s65_mine!r}",
        )

        # ---- S67 首字符还没进 React 时按 Tab：下一句不许落在用户打的字后面
        h("clearSuggestions()")
        h("setComposeMode('ok')")
        h("typeLive('')")
        page.wait_for_timeout(2500)
        s67_before = proposal_of(h("snapshot()"))
        s67 = h("typeAheadAccept('X')")
        page.wait_for_timeout(400)
        s67_draft = h("draft()")
        record(
            "S67 下一句建议只落进空输入框",
            bool(s67_before) and s67_draft == "X",
            f"候选={s67_before[:16]!r} 结果={s67_draft!r} tab={s67}",
        )

        # ---- S68 关闭键从别处按下时，不算「用户忽略了这条建议」
        h("clearSuggestions()")
        h("setComposeMode('ok')")
        h("typeLive('')")
        page.wait_for_timeout(2500)
        s68_shown = proposal_of(h("snapshot()"))
        s68_before = (h("suppress()") or {}).get("streak", 0)
        # 焦点在本输入框里：Esc 就是一次真实的忽略，计数要涨。
        h("pressFocused({key: 'Escape'})")
        page.wait_for_timeout(250)
        s68_own = (h("suppress()") or {}).get("streak", 0)
        # 再造一条（换一句草稿，否则会被去重与「刚问过」挡住），
        # 把焦点挪进另一个输入框，再按 Esc。
        h("clearSuggestions()")
        h("typeLive('再看看这份日志')")
        page.wait_for_timeout(2500)
        s68_again = proposal_of(h("snapshot()"))
        h("secondComposer('别的输入框')")
        h("pressFocused({key: 'Escape'})")
        page.wait_for_timeout(250)
        s68_foreign = (h("suppress()") or {}).get("streak", 0)
        s68_layers = h("layerCount()")
        record(
            "S68 从别处按下关闭键，不算用户忽略了这条建议",
            bool(s68_shown) and bool(s68_again)
            and s68_own == s68_before + 1
            and s68_foreign == s68_own
            and s68_layers == 0,
            f"本框 {s68_before}->{s68_own} 别处={s68_foreign} 图层={s68_layers}",
        )
        page.evaluate("() => { try { localStorage.clear() } catch {} }")

        # ---- S71 附件变了，撤销按钮必须消失（它描述的是「文本 + 附件」那一次采纳）
        h("setAttachments([{ id: 'a1', kind: 'image', file: { name: 'shot.png', size: 1200 } }])")
        h("clearSuggestions()")
        h("setComposeMode('ok')")
        h("typeLive('把这段日志按时间顺序排一下')")
        page.wait_for_timeout(2200)
        h("accept()")
        page.wait_for_timeout(150)
        s71_after = page.evaluate(
            "() => { const n = document.querySelector('[data-composer-quill=\"dock-undo\"]'); return n === null ? null : n.textContent }"
        )
        # 文本一个字符没动，只是换了附件：这条 offer 已经不是在描述屏幕上的那条消息。
        h("setAttachments([{ id: 'a2', kind: 'image', file: { name: 'other.png', size: 900 } }])")
        # 40 毫秒：足够让 effect 跑完，又早于 120 毫秒的补写防抖——否则「按钮消失」可能
        # 只是因为新请求把这一行换成了「补写中」，什么也没证明。
        page.wait_for_timeout(40)
        s71_swapped = page.evaluate(
            "() => { const n = document.querySelector('[data-composer-quill=\"dock-undo\"]'); return n === null ? null : n.textContent }"
        )
        h("setAttachments([])")
        record(
            "S72 附件换了以后，撤销按钮不再冒充这一次采纳",
            bool(s71_after) and s71_swapped is None,
            f"采纳后={str(s71_after)[:16]!r} 换附件后={s71_swapped!r}",
        )

        # ---- S73 宿主晚一帧才回报草稿时，撤销按钮也必须在第一帧就出现
        h("setHostLag(16)")
        h("setAttachments([])")
        h("clearSuggestions()")
        h("setComposeMode('ok')")
        h("typeLive('把这段日志按时间顺序排一下')")
        page.wait_for_timeout(2200)
        h("accept()")
        # 一帧（16ms）之后才轮到宿主的回报；此时按钮若依赖那个 prop，就永远不会出现。
        page.wait_for_timeout(120)
        s73_early = page.evaluate(
            """() => { const n = document.querySelector('[data-composer-quill="dock-undo"]'); return n === null ? null : n.textContent }"""
        )
        page.wait_for_timeout(500)
        s73_late = page.evaluate(
            """() => { const n = document.querySelector('[data-composer-quill="dock-undo"]'); return n === null ? null : n.textContent }"""
        )
        h("setHostLag(0)")
        record(
            "S73 宿主晚一帧回报，撤销按钮也不会闪没",
            bool(s73_early) and bool(s73_late),
            f"120ms={str(s73_early)[:12]!r} 620ms={str(s73_late)[:12]!r}",
        )

        # ---- S74 同一个 pane 里有第二个 composer 时，本 dock 仍然认得出自己那块输入框
        # 祖先启发式要求「某个祖先子树里恰好一个 composer」；两个 composer 落在同一个
        # pane 里时每个祖先都含两个，函数返回 None，整个 dock 静默停画（issue #16 第二条）。
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_timeout(1200)
        h("clearSuggestions()")
        s74_one = h("composerProbe()")
        s74_count = h("secondComposerNear('同一个 pane 里的第二个输入框')")
        s74_two = h("composerProbe()")
        # 再往 chip 前面塞一个诱饵输入框：树距离打平时，判据必须是「之后的那个」
        # （本 pane 的形状是 dock 行在前、输入框在后），不能被上面的诱饵抢走。
        s74_count_decoy = h("decoyComposerBefore('诱饵输入框')")
        s74_three = h("composerProbe()")
        record(
            "S74 同一个 pane 里有多个输入框时，dock 仍认得自己那块",
            s74_one.get("ownIsFirst") is True
            and int(s74_count) == 2
            and s74_two.get("ownIsFirst") is True
            and s74_two.get("ownTag") == "composer"
            and s74_two.get("stranger") is None
            and int(s74_count_decoy) == 3
            and s74_three.get("ownIsPaneEditor") is True
            and s74_three.get("stranger") is None,
            f"单={s74_one} 双={s74_two} 加诱饵={s74_three} 计数={s74_count_decoy}",
        )
        # 真正的并列：两个 composer 与 chip 的树距离相同，一个在前一个在后。
        s74_tie_count = h("flatTie()")
        s74_tie = h("composerProbe()")
        record(
            "S74b 树距离并列时，取 chip 之后的那个而不是之前那个",
            int(s74_tie_count) == 2
            and s74_tie.get("ownIsFollowing") is True
            and s74_tie.get("ownTag") == "composer",
            f"并列={s74_tie} 计数={s74_tie_count}",
        )

        # ---- S75 两个 pane 各有自己的 dock 与输入框：谁也不许认领对方的框
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_timeout(1200)
        h("clearSuggestions()")
        s75_before = h("paneOwners()")
        s75_count = h("otherPane('s-pane-b')")
        s75_after = h("paneOwners()")
        record(
            "S75 两个 pane 并排时，每块 dock 只认自己 pane 里的输入框",
            s75_before.get("made") is True
            and int(s75_count) == 2
            and s75_after.get("mine") == "composer"
            and s75_after.get("theirs") == "pane-b-field"
            and s75_after.get("missing") is None,
            f"前={s75_before} 后={s75_after} 计数={s75_count}",
        )

        # ---- S66 请求一直不回来时，客户端必须自己收手并且说清楚
        page.evaluate(
            "() => localStorage.setItem('dsh.composer-quill.config', JSON.stringify({timeoutMs: 2500}))"
        )
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_timeout(1200)
        h("clearSuggestions()")
        h("calls.length = 0")
        h("setComposeMode('stall')")
        h("typeLive('把这一段构建日志按时间顺序排一下')")
        # 客户端超时是 2.5s；等 4.2s 让「自己 abort 掉并报错」有机会发生
        page.wait_for_timeout(4200)
        s66_error = page.evaluate(
            "() => { const n = document.querySelector('[data-composer-quill=\"dock-error\"]');"
            " return n ? n.textContent : '' }"
        )
        s66_aborts = h("aborts()")
        h("setComposeMode('ok')")
        page.evaluate("() => localStorage.removeItem('dsh.composer-quill.config')")
        record(
            "S66 模型一直不回来时客户端自己超时",
            "timed out" in (s66_error or "") and int(s66_aborts or 0) >= 1,
            f"错误行={s66_error!r} 中断={s66_aborts}",
        )

        # ---- S69 宿主还没载入会话时，历史读取自己重试一次再继续
        # 先重载：上一条场景残留的 history 会让「历史条数」变成旧会话的读数
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_timeout(1200)
        h("clearSuggestions()")
        h("calls.length = 0")
        h("setHistoryPending(1)")
        h("setSession('s-history-409')")
        # 第一次读历史拿 409，1s 后重试；2.6s 覆盖这条阶梯的第一档
        page.wait_for_timeout(2600)
        s69_history_calls = page.evaluate(
            "() => window.__harness.calls.filter((c) => c.mode === 'history').length"
        )
        # 光数请求不够：重试成功要能把「这个会话的」历史交给输入框。旧 dock 与新 dock 都会
        # 上报 dock-state，所以不能只看最后一条——找属于新会话的那一条。
        s69_own = page.evaluate(
            "() => { const rows = window.__harness.calls.filter((c) => c.mode === 'beacon' && c.event === 'dock-state');"
            " for (let index = rows.length - 1; index >= 0; index -= 1) {"
            "   try { const detail = JSON.parse(rows[index].detail);"
            "     if (detail.historySession === 's-history-409') return [detail.historyItems, detail.historySession] }"
            "   catch (error) { /* 跳过坏行 */ } }"
            " return [0, null] }"
        )
        s69_items, s69_items_session = (s69_own[0], s69_own[1]) if s69_own else (0, None)
        record(
            "S69 会话还没载入时历史读取会重试",
            int(s69_history_calls or 0) >= 2 and int(s69_items or 0) >= 1 and s69_items_session == "s-history-409",
            f"历史请求={s69_history_calls} 历史条数={s69_items} 历史会话={s69_items_session}",
        )

        # ---- S70 用 → 换到第二条候选，也算一次「已经决定的状态」
        # 从干净页面开始：前面的场景会留下草稿与去重状态，空框的「下一句」不一定重发
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_timeout(1200)
        h("clearSuggestions()")
        h("calls.length = 0")
        h("setComposeMode('ok')")
        h("setSession('s-cycle')")
        h("typeLive('')")
        page.wait_for_timeout(2600)
        s70_before = page.evaluate(
            "() => window.__harness.calls.filter((c) => c.mode === 'beacon' && c.event === 'dock-state').length"
        )
        # Press it *in the composer*: a user who types has the focus there, and the
        # narrower gate (#19) deliberately ignores arrows pressed elsewhere.
        h("press({key: 'ArrowRight'})")
        page.wait_for_timeout(500)
        s70_after, s70_index, s70_items, s70_active = page.evaluate(
            "() => { const rows = window.__harness.calls.filter((c) => c.mode === 'beacon' && c.event === 'dock-state');"
            " const last = rows[rows.length - 1];"
            " let detail = {}; try { detail = JSON.parse(last.detail) } catch (error) { detail = {} }"
            " return [rows.length, detail.index ?? -1, detail.items ?? -1, detail.nextActive === true] }"
        )
        record(
            "S70 换到第二条候选会被记成新的状态",
            int(s70_after) > int(s70_before) and int(s70_index) == 1,
            f"状态行 {s70_before}->{s70_after} 当前序号={s70_index} 候选={s70_items} 可采纳={s70_active}",
        )

        # ---- S92 重命名框里按 →：插件不许接走（issue #19）
        # The gate used to read "the focus is not inside any composer" as "the focus is
        # inside ours", so the rename box's arrows cycled our candidates instead of
        # moving the caret. A plain <input> is the shape that hit it.
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_timeout(1200)
        h("clearSuggestions()")
        h("calls.length = 0")
        h("setComposeMode('ok')")
        h("setSession('s-foreign')")
        h("typeLive('')")
        page.wait_for_timeout(2600)
        s92_focus = h("foreignInput('会话重命名')")
        s92_press = h("pressForeign({key: 'ArrowRight'})")
        page.wait_for_timeout(300)
        s92_index = page.evaluate(
            "() => { const rows = window.__harness.calls.filter((c) => c.mode === 'beacon' && c.event === 'dock-state');"
            " let index = -1;"
            " for (const row of rows) { let detail = {}; try { detail = JSON.parse(row.detail) } catch (error) { detail = {} }"
            " if (typeof detail.index === 'number') index = detail.index }"
            " return index }"
        )
        record(
            "S92 重命名框里按 → 不会被插件接走",
            s92_focus is True and s92_press.get("prevented") is False and int(s92_index) <= 0,
            f"焦点={s92_focus} 被拦截={s92_press.get('prevented')} 候选序号={s92_index}",
        )

        # ---- S93 重命名框里按 Tab：不插字、不抢焦点（issue #19）
        page.evaluate("() => { window.__harnessInserted = undefined }")
        s93_focus = h("foreignInput('会话重命名')")
        s93_press = h("pressForeign({key: 'Tab'})")
        page.wait_for_timeout(300)
        s93_inserted = page.evaluate("() => window.__harnessInserted ?? null")
        record(
            "S93 重命名框里按 Tab 不会把建议插进输入框",
            s93_focus is True and s93_press.get("prevented") is False and s93_inserted is None,
            f"焦点={s93_focus} 被拦截={s93_press.get('prevented')} 插入={s93_inserted!r}",
        )

        # ---- S94 搜索框里按 Esc：让给宿主，灰字不动（issue #19）
        # #11 still holds for another *composer* (S58); a plain host input is different —
        # the user is looking at that field, and Esc belongs to it. A ghost has to be on
        # screen, or "not prevented" would only mean "there was nothing to close".
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_timeout(1200)
        h("clearSuggestions()")
        h("calls.length = 0")
        h("setComposeMode('ok')")
        h("setSession('s-foreign')")
        h("typeLive('')")
        page.wait_for_timeout(2600)
        s94_hint = page.locator('[data-composer-placeholder] [data-composer-quill="text"]:visible')
        s94_before = s94_hint.all_inner_texts()
        s94_focus = h("foreignInput('搜索')")
        s94_press = h("pressForeign({key: 'Escape'})")
        page.wait_for_timeout(200)
        s94_after = s94_hint.all_inner_texts()
        record(
            "S94 搜索框里按 Esc 交给宿主，灰字不动",
            s94_focus is True and s94_press.get("prevented") is False
            and len(s94_before) == 1 and bool(s94_before[0]) and s94_after == s94_before,
            f"焦点={s94_focus} 被拦截={s94_press.get('prevented')} 灰字 {s94_before}->{s94_after}",
        )

        # ---- S96 灰字在宿主菜单/弹窗下面、在输入框与浮动面板上面
        # 图层是挂在 <body> 上的 fixed 层，z-index 决定一切。命中测试走的是同一套
        # 层叠顺序：临时把灰字恢复成可命中，点在同一点上，谁在上面就返回谁。
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_function("() => window.__harnessReady === true", timeout=15000)
        page.wait_for_timeout(1200)
        h("typeLive('把这段构建日志从头到尾看一遍')")
        s96 = {}
        for _ in range(12):
            page.wait_for_timeout(400)
            s96 = page.evaluate(
                """() => {
                    const layer = document.querySelector('[data-composer-quill="layer"]');
                    const text = document.querySelector('[data-composer-quill="text"]');
                    if (layer === null || text === null || !(text.textContent || '').length) return { ghost: 0 };
                    const r = text.getBoundingClientRect();
                    const hitAt = () => {
                        const prev = text.style.pointerEvents;
                        text.style.pointerEvents = 'auto';
                        const node = document.elementFromPoint(r.left + Math.min(40, r.width / 2), r.top + 8);
                        text.style.pointerEvents = prev;
                        return node === null ? '' : (node.id || node.getAttribute('data-composer-quill') || node.tagName);
                    };
                    const overlay = (id, z) => {
                        const box = document.createElement('div');
                        box.id = id;
                        box.style.cssText = `position:fixed;left:${r.left - 4}px;top:${r.top - 4}px;width:${r.width + 8}px;height:${r.height + 8}px;background:#fff;z-index:${z};`;
                        document.body.appendChild(box);
                        const hit = hitAt();
                        box.remove();
                        return hit;
                    };
                    return {
                        ghost: (text.textContent || '').length,
                        z: Number(getComputedStyle(layer).zIndex),
                        bare: hitAt(),
                        float60: overlay('s96-float', 60),
                        ctx70: overlay('s96-ctx', 70),
                        modal1000: overlay('s96-modal', 1000),
                        menu1100: overlay('s96-menu', 1100),
                    };
                }"""
            )
            if s96.get("ghost"):
                break
        record(
            "S96 灰字在宿主菜单与弹窗下面、在输入框上面",
            bool(s96.get("ghost"))
            and s96.get("z", 9999) < 70
            and s96.get("bare") == "text"
            # 浮动面板（60）与输入框同侧：灰字必须还在它上面，否则自己被盖住。
            and s96.get("float60") == "text"
            and s96.get("ctx70") == "s96-ctx"
            and s96.get("modal1000") == "s96-modal"
            and s96.get("menu1100") == "s96-menu",
            f"z={s96.get('z')} 命中 无遮挡={s96.get('bare')} 浮动60={s96.get('float60')} "
            f"菜单70={s96.get('ctx70')} 弹窗1000={s96.get('modal1000')} 菜单1100={s96.get('menu1100')}",
        )
        h("setComposeMode('ok')")

        # ---- S98 发送时被清掉的建议，必须补记一条 ignored(turn-started)
        # 线上 0.33.21 里 turn-started 一条都没有：按回车时草稿先变空、建议跟着被清，
        # 等 running 翻成 true 时屏上已经没有建议可报。这条钉住「清空那一刻记下的身份，
        # 在 1.5 秒窗口内没人认领就补报」（窗口在 store 里，不依赖 React 那次提交），
        # 并且要求 id 与当初那条建议相同。
        # Verify that optional text capture does not duplicate the outcome.
        page.add_init_script(
            "localStorage.setItem('dsh.composer-quill.config', JSON.stringify({ capture: true }))"
        )
        page.reload()
        page.wait_for_selector("[data-composer-input]")
        page.wait_for_timeout(1200)
        h("setComposeMode('ok')")
        calls_before = len(h("calls"))
        h("setSession('s98-send')")
        h("typeLive('把这段构建日志按时间顺序')")
        page.wait_for_timeout(1500)
        shown_id = h("ghostId()")
        h("sendTurn()")
        # The store's window is 1500 ms: wait past it, not to the end of it.
        page.wait_for_timeout(1900)
        later = h("calls")[calls_before:]
        # The harness records the beacon body: the join key is the id the suggestion
        # was painted with, and the reason is what the log calls the outcome.
        ignores = [
            c for c in later
            if c.get("event") == "ignored" and c.get("reason") == "turn-started" and c.get("id") == shown_id
        ]
        # One send is one outcome: if a dismissal already claimed this showing, the
        # turn window must not add a second row for the same id.
        claimed = [c for c in later if c.get("event") == "ignored" and c.get("id") == shown_id]
        reasons = " ".join(f"{c.get('reason')}:{c.get('id')}" for c in ignores)
        record(
            "S98 发送时被清掉的建议补记一条 ignored(turn-started)",
            shown_id != "" and len(ignores) == 1 and len(claimed) == 1,
            f"建议 id={shown_id[:12]!r} 忽略上报={len(ignores)} 同一 id 的行数={len(claimed)} 原因={reasons.strip()[:40] or '无'}",
        )

        # ---- S99 第一段灰字出现时按 Tab，归到当前流的 id
        page.reload()
        page.wait_for_function("() => window.__harnessReady === true")
        h("setComposeTiming({first: 0, step: 20})")
        h("typeLive('请检查这些编译日志', {delay: 40})")
        complete_tail = "，找出报错的那几行。"
        page.wait_for_function(
            "tail => document.querySelector('[data-composer-quill=text]')?.textContent === tail",
            arg=complete_tail, timeout=6000,
        )
        page.wait_for_timeout(200)
        previous_id = h("ghostId()")
        previous_shows = [c for c in h("calls") if c.get("event") == "shown" and c.get("id") == previous_id]

        h("setComposeTiming({first: 0, step: 900})")
        current_draft = "请核对这段模拟输出"
        call_start = len(h("calls"))
        h(f"type({json.dumps(current_draft)})")
        page.wait_for_function(
            "() => Boolean(document.querySelector('[data-composer-quill=text]')?.textContent)", timeout=6000
        )
        page.wait_for_timeout(120)
        preview = (h("snapshot()")["text"] or {}).get("text", "")
        current_id = h("ghostId()")
        h("accept()")
        page.wait_for_timeout(200)
        current_outcomes = [
            c["event"] for c in h("calls")[call_start:]
            if c.get("id") == current_id and c.get("event") in ("shown", "accepted")
        ]
        record(
            "S99 提前采纳归到当前流的建议",
            bool(previous_id and current_id and preview)
            and previous_id != current_id
            and len(preview) < len(complete_tail)
            and h("draft()") == current_draft + preview
            and len(previous_shows) == 1
            and current_outcomes == ["shown", "accepted"],
            f"上一条={previous_id!r} 展示={len(previous_shows)} 当前={current_id!r} 灰字长度={len(preview)} 事件={current_outcomes!r}",
        )

        # ---- S100 收到候选时两个显示位置都不可见，漏斗不能记作展示
        page.reload()
        page.wait_for_function("() => window.__harnessReady === true")
        hidden = page.add_style_tag(content='''
            [data-composer-quill="dock-suggestion"], [data-composer-quill="text"] {
                visibility: hidden !important;
            }
        ''')
        hidden_start = len(h("calls"))
        h("setComposeTiming({first: 0, step: 20})")
        h("typeLive('把这组候选按名称排一下', {delay: 40})")
        page.wait_for_function(
            "tail => document.querySelector('[data-composer-quill=text]')?.textContent === tail",
            arg=complete_tail, timeout=6000,
        )
        hidden_id = h("ghostId()")
        before_reveal = [c for c in h("calls")[hidden_start:] if c.get("event") == "shown" and c.get("id") == hidden_id]
        hidden.evaluate("e => e.remove()")
        page.evaluate("window.dispatchEvent(new Event('resize'))")
        page.wait_for_timeout(200)
        after_reveal = [c for c in h("calls")[hidden_start:] if c.get("event") == "shown" and c.get("id") == hidden_id]
        record(
            "S100 已生成的建议只有可见后才记展示",
            bool(hidden_id) and len(before_reveal) == 0 and len(after_reveal) == 1 and after_reveal[0]['sessionId'] == '',
            f"建议={hidden_id!r} 隐藏期展示={len(before_reveal)} 恢复后展示={len(after_reveal)}",
        )

        # Each interval exceeds the default pause. Do not start a stream for
        # every prefix when the user is still adding one character at a time.
        page.reload()
        page.wait_for_function("() => window.__harnessReady === true")
        burst = "请帮我整理这段日志和报错"
        h(f"typeLive({json.dumps(burst)}, {{delay: 150}})")
        page.wait_for_timeout(1200)
        sent = [c["draft"] for c in h("calls") if c["mode"] == "compose"]
        record("S106 逐字连续输入只请求最终草稿", sent == [burst] and bool(proposal_of(h("snapshot()"))),
               f"请求的草稿长度={[len(text) for text in sent]}")

        verify_prediction_backoff(browser)
        verify_editor_snapshots(browser, errors)
        verify_next_placeholder(browser)
        verify_dialog_close(browser)
        verify_modal_accept(browser)
        verify_long_next(browser)
        verify_ime_dispatch(browser)
        verify_ime_ownership(browser)
        verify_ime_lifecycle(browser)
        verify_ime_position(browser)
        verify_peer_dock(browser)
        verify_copy_and_model_fallback(browser)
        verify_learning_acceptance(browser)
        verify_learning_visibility(browser)
        verify_learning_window(browser)
        verify_stability(browser)
        verify_spacing(browser)
        record("S9 无页面异常", not errors, f"errors={errors[:2]}")
        page.screenshot(path="daily-final.png")

        browser.close()

    failed = [name for name, ok, _ in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} scenarios passed")
    if failed:
        print("failed:", ", ".join(failed))
    return 0 if not failed else 1


# The number the READMEs and the CHANGELOG claim. A drift here means a scenario was
# added or deleted without updating the docs — say so instead of quietly reporting N/N.
EXPECTED_SCENARIOS = 197


if __name__ == "__main__":
    _use_utf8_stdout()
    try:
        code = main()
        if EXPECTED_SCENARIOS is not None and len(results) != EXPECTED_SCENARIOS:
            print(
                f"\n@@ 场景数量对不上：实际跑了 {len(results)} 条，预期 {EXPECTED_SCENARIOS} 条。"
                " 加/删场景时请同步 EXPECTED_SCENARIOS 与文档里的数字。"
            )
            code = 1
        sys.exit(code)
    except _ScenarioLimit:
        passed = sum(1 for _, ok, _ in results if ok)
        failed = len(results) - passed
        print(f"\n已跑 {len(results)} 条（DSH_SCENARIO_LIMIT），{passed} 通过，{failed} 失败")
        # A partial run that already saw a failure is a failure, not a pass.
        sys.exit(0 if failed == 0 else 1)
