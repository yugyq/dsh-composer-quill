"""Real DSH geometry regression for the Quill hint row above the composer."""
import argparse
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

from playwright.async_api import async_playwright
import verify_installed as web
from verify_session_events import Model

ROOT = Path(__file__).resolve().parents[2]
TAIL = web.TAIL
NEXT_CANDIDATES = [
    "后续整合有哪几种做法？列一下各自的改动范围和风险",
    "第二种候选：先按功能区拆分提交，再单独验证界面边界",
    "第三种候选：保留当前行为，只补测试和验收记录",
]
DRAFT = "请检查这份报告"
GROWN = "第一行：整理报告标题\n第二行：列出具体问题\n第三行：核对依赖版本\n第四行：给出修复顺序"
CONFIG = """localStorage.setItem('dsh.composer-quill.config',
    JSON.stringify({nextEnabled:true, composeEnabled:true, mode:'manual', ignoreLimit:0}))"""

MEASURE = r"""() => {
  const rect = node => {
    if (!node) return null
    const r = node.getBoundingClientRect()
    return {left:r.left, right:r.right, top:r.top, bottom:r.bottom, width:r.width, height:r.height}
  }
  const shown = node => node && node.isConnected && node.getClientRects().length > 0
    && getComputedStyle(node).visibility !== 'hidden'
  const docks = [...document.querySelectorAll('[data-composer-quill="dock"]')]
  const dock = docks.find(shown) || docks[0] || null
  const frame = dock?.querySelector('[data-composer-quill="dock-frame"]') || null
  const editor = [...document.querySelectorAll('[data-composer-input]')].find(shown) || null
  const card = editor?.closest('[data-composer-card]') || null
  const status = dock
    ? [...dock.querySelectorAll('[data-composer-quill]')].find(n =>
        /^dock-(idle|pending|suggestion|empty|error|undo)$/.test(n.getAttribute('data-composer-quill')) && shown(n)) || null
    : null
  const preview = status?.querySelector('[data-composer-quill="proposal-preview"]') || null
  const action = status?.querySelector('[data-composer-quill="proposal-action"],[data-composer-quill="undo-action"],[data-composer-quill="retry-action"]') || null
  const native = [...document.querySelectorAll('[data-composer-placeholder] [data-composer-quill="text"]')].find(shown) || null
  const style = editor ? getComputedStyle(editor) : null
  const px = value => Number.parseFloat(value) || 0
  const bounds = rect(editor)
  const goal = [...document.querySelectorAll('[data-goal-bar="true"]')].find(shown) || null
  return {
    viewport: {width: innerWidth, height: innerHeight, dpr: devicePixelRatio},
    dockCount: docks.length,
    dock: rect(dock), status: rect(status), frame: rect(frame), editor: bounds, card: rect(card),
    preview: rect(preview), action: rect(action), native: native ? {...rect(native), text: native.innerText} : null,
    previewText: preview?.innerText || '', statusText: status?.innerText || '',
    statusKind: status?.getAttribute('data-composer-quill') || '',
    frameDisplay: frame ? getComputedStyle(frame).display : 'missing',
    joined: Boolean(card?.hasAttribute('data-composer-quill-joined')),
    editable: editor?.getAttribute('contenteditable') || '',
    editorText: editor?.innerText || '',
    vars: {
      left: dock?.style.getPropertyValue('--quill-dock-left') || '',
      right: dock?.style.getPropertyValue('--quill-dock-right') || '',
      top: dock?.style.getPropertyValue('--quill-dock-header-top') || '',
    },
    contentLeft: bounds && style ? bounds.left + px(style.borderLeftWidth) + px(style.paddingLeft) : null,
    contentRight: bounds && style ? bounds.right - px(style.borderRightWidth) - px(style.paddingRight) : null,
    editorPadding: style ? [px(style.paddingLeft), px(style.paddingRight)] : null,
    next: dock?.hasAttribute('data-quill-next') || false,
    goal: rect(goal), goalText: goal?.innerText || '',
  }
}"""


def fmt(value):
    return "null" if value is None else f"{value:.2f}"


async def open_page(browser, url, log, version, viewport, predict):
    context = await browser.new_context(locale="zh-CN", viewport=viewport)
    page = await context.new_page()
    page.set_default_timeout(7000)
    await page.add_init_script(CONFIG)
    await page.route("**/composer-quill/predict", predict)
    await page.goto(url, wait_until="domcontentloaded", timeout=30000)
    await page.locator('[data-composer-quill="dock"]').wait_for(timeout=25000)
    intro = page.get_by_role("dialog").get_by_role("button", name=re.compile(r"^(继续|Continue)$"))
    if await intro.is_visible():
        await intro.click()
    welcome = page.get_by_role("dialog").filter(has_text="API Key")
    close = welcome.get_by_role("button", name=re.compile(r"^(关闭|Close)$"))
    await page.add_locator_handler(close, lambda: close.click())
    for _ in range(60):
        builds = {row.get("build") for row in web.read_rows(log) if row.get("stage") in ("module", "apply", "dock")}
        if builds == {version}:
            break
        await page.wait_for_timeout(100)
    else:
        raise AssertionError(f"loaded builds {builds!r}, expected {version}")
    await page.wait_for_timeout(5500)
    return context, page, page.locator(web.EDITOR + ":visible").first


async def evidence_shot(page, directory, name):
    if directory is None:
        return
    await page.screenshot(path=str(directory / f"{name}.png"))
    g = await page.evaluate(MEASURE)
    boxes = [g.get(k) for k in ("dock", "status", "card", "goal") if g.get(k)]
    if not boxes:
        return
    left = max(0, min(box["left"] for box in boxes) - 20)
    top = max(0, min(box["top"] for box in boxes) - 32)
    right = min(g["viewport"]["width"], max(box["right"] for box in boxes) + 20)
    bottom = min(g["viewport"]["height"], max(box["bottom"] for box in boxes) + 24)
    if right > left and bottom > top:
        await page.screenshot(path=str(directory / f"{name}-crop.png"),
                              clip={"x": left, "y": top, "width": right - left, "height": bottom - top})


async def scenarios(browser, url, log, version, server, evidence):
    failures = []
    records = []

    def check(name, ok, detail=""):
        print("PASS" if ok else "FAIL", name, detail, flush=True)
        if not ok:
            failures.append((name, detail))

    controls = {"hold": asyncio.Event(), "fail_next": False, "fail_compose": False}
    controls["hold"].set()

    async def predict(route):
        payload = route.request.post_data_json
        mode = payload.get("mode")
        await controls["hold"].wait()
        if mode == "next":
            if controls["fail_next"]:
                await route.fulfill(status=503, content_type="application/json",
                                    body=json.dumps({"error": "controlled alignment failure"}))
            else:
                await route.fulfill(json={"candidates": NEXT_CANDIDATES})
            return
        if mode == "compose":
            if controls["fail_compose"]:
                await route.fulfill(status=503, content_type="application/json",
                                    body=json.dumps({"error": "controlled alignment failure"}))
                return
            draft = payload.get("draft", "")
            frames = [
                ("start", {"mode": "append", "id": "alignment-tail"}),
                ("delta", {"text": TAIL}),
                ("final", {"text": draft + TAIL, "mode": "append", "id": "alignment-tail"}),
                ("done", {"mode": "append"}),
            ]
            data = "".join(f"event: {event}\ndata: {json.dumps(body, ensure_ascii=False)}\n\n" for event, body in frames)
            await route.fulfill(content_type="text/event-stream; charset=utf-8", body=data)
            return
        await route.continue_()

    def geometry(name, g, full_width=False, next_expected=None, require_native=True):
        nonlocal records
        kind = g["statusKind"].replace("dock-", "")
        errors = []
        if g["dockCount"] != 1 or g["dock"] is None or g["editor"] is None or g["card"] is None or g["status"] is None:
            errors.append(f"dom dockCount={g['dockCount']} dock={bool(g['dock'])} editor={bool(g['editor'])} card={bool(g['card'])} status={bool(g['status'])}")
        if g["frameDisplay"] != "block" or not g["joined"] or g["frame"] is None:
            errors.append(f"frame display={g['frameDisplay']} joined={g['joined']}")
        if g["frame"] and g["card"]:
            dl = abs(g["frame"]["left"] - g["card"]["left"])
            dr = abs(g["frame"]["right"] - g["card"]["right"])
            if dl > 2 or dr > 2:
                errors.append(f"frame bounds delta left={dl:.2f} right={dr:.2f}")
        else:
            dl = dr = None
        if g["status"] and g["contentLeft"] is not None:
            hl = abs(g["status"]["left"] - g["contentLeft"])
            hr = abs(g["status"]["right"] - g["contentRight"])
            if hl > 2:
                errors.append(f"header content left delta={hl:.2f}")
            if full_width and kind in ("suggestion", "undo", "error") and hr > 2:
                errors.append(f"header content right delta={hr:.2f}")
            if g["action"]:
                if g["action"]["right"] > g["status"]["right"] + 0.5 or g["action"]["right"] > g["editor"]["right"] + 0.5:
                    errors.append(f"action overflows status/editor right: {g['action']['right']:.2f}")
        else:
            hl = hr = None
        if next_expected is not None:
            if not g["next"] or g["previewText"] != next_expected:
                errors.append(f"next preview mismatch: next={g['next']} preview={g['previewText']!r}")
            if require_native and (g["native"] is None or g["native"]["text"] != next_expected):
                errors.append(f"native placeholder prediction missing: {g['native']!r}")
            if "第 1/3 条" not in g["statusText"] or "Tab" not in g["statusText"] or "切换" not in g["statusText"]:
                errors.append(f"multi-candidate hint missing: {g['statusText']!r}")
        if name.startswith("goal-bar"):
            if g["goal"] is None or g["goal"]["width"] <= 0 or "对齐验收任务" not in g["goalText"]:
                errors.append(f"real goal bar not visible: {g['goal']!r} {g['goalText']!r}")
        detail = (
            f"kind={kind} next={g['next']} viewport={g['viewport']['width']}x{g['viewport']['height']} "
            f"card={fmt(g['card']['left'] if g['card'] else None)}..{fmt(g['card']['right'] if g['card'] else None)} "
            f"frame={fmt(g['frame']['left'] if g['frame'] else None)}..{fmt(g['frame']['right'] if g['frame'] else None)} "
            f"content={fmt(g['contentLeft'])}..{fmt(g['contentRight'])} "
            f"header={fmt(g['status']['left'] if g['status'] else None)}..{fmt(g['status']['right'] if g['status'] else None)} "
            f"dFrameL={fmt(dl)} dFrameR={fmt(dr)} dHeadL={fmt(hl)} dHeadR={fmt(hr)} "
            f"vars=({g['vars']['left']},{g['vars']['right']},{g['vars']['top']}) "
            f"editorHeight={fmt(g['editor']['height'] if g['editor'] else None)} "
            f"goal={'yes' if g['goal'] else 'no'}"
        )
        if errors:
            detail += " errors=" + "; ".join(errors)
        records.append({"name": name, "ok": not errors, "detail": detail, "geometry": g})
        check(name, not errors, detail)

    async def measure():
        return await page.evaluate(MEASURE)

    context, page, editor = await open_page(browser, url, log, version, {"width": 1920, "height": 1080}, predict)
    server.gate.set()
    await measure()
    geometry("idle-maximized", await measure())
    await evidence_shot(page, evidence, "01-idle-maximized")

    # A real turn remounts the plugin when the Host changes its dock entries.
    await page.evaluate("() => { window.__alignmentOldDock = document.querySelector('[data-composer-quill=\"dock\"]') }")
    server.gate.clear()
    await editor.focus()
    await page.keyboard.insert_text("请提供一段用于对齐验证的回复")
    await page.keyboard.press("Enter")
    await page.locator('[data-composer-quill="dock-idle"]:visible').filter(has_text="等待当前回复完成").wait_for(timeout=7000)
    await page.wait_for_timeout(350)
    replaced = await page.evaluate("() => window.__alignmentOldDock !== document.querySelector('[data-composer-quill=\"dock\"]')")
    geometry("waiting-maximized", await measure())
    check("dock-remounted-during-real-turn", replaced, f"oldNodeReplaced={replaced}")
    await evidence_shot(page, evidence, "02-waiting-maximized")
    server.gate.set()
    await page.locator("p").filter(has_text="Fixture reply.").last.wait_for(timeout=15000)
    await page.locator('[data-composer-quill="dock-idle"]:visible').filter(has_text="请求建议").wait_for(timeout=7000)
    await page.wait_for_timeout(450)
    geometry("idle-after-reply-maximized", await measure())

    # Empty-composer next prediction: pending, then all three candidates.
    controls["hold"].clear()
    await editor.focus()
    await page.keyboard.press("Control+Shift+Space")
    await page.locator('[data-composer-quill="dock-pending"]:visible').wait_for(timeout=5000)
    await page.wait_for_timeout(120)
    geometry("pending-next-maximized", await measure())
    controls["hold"].set()
    await page.locator('[data-composer-quill="dock"][data-quill-next] [data-composer-quill="proposal-preview"]:visible').wait_for(timeout=7000)
    await page.wait_for_timeout(220)
    geometry("next-three-maximized", await measure(), next_expected=NEXT_CANDIDATES[0])
    await evidence_shot(page, evidence, "03-next-maximized")

    await page.set_viewport_size({"width": 1440, "height": 900})
    await page.wait_for_timeout(650)
    geometry("next-normal", await measure(), next_expected=NEXT_CANDIDATES[0])
    await evidence_shot(page, evidence, "04-next-normal")
    await page.set_viewport_size({"width": 760, "height": 720})
    await page.wait_for_timeout(800)
    # The host itself switches to its ordinary placeholder below 768px. The
    # plugin header must still stay aligned and preserve the candidate controls.
    geometry("next-narrow", await measure(), next_expected=NEXT_CANDIDATES[0], require_native=False)
    await evidence_shot(page, evidence, "05-next-narrow")
    await page.set_viewport_size({"width": 1440, "height": 900})
    await page.wait_for_timeout(800)

    # Left sidebar collapse/expand changes the pane width without a window resize event.
    async def button(name):
        loc = page.get_by_role("button", name=name, exact=True)
        for index in range(await loc.count()):
            if await loc.nth(index).is_visible():
                return loc.nth(index)
        return None
    opened = await button("打开侧边栏")
    if opened is not None:
        await opened.click()
        await page.wait_for_timeout(550)
    geometry("sidebar-expanded-next", await measure(), next_expected=NEXT_CANDIDATES[0])
    await evidence_shot(page, evidence, "06-sidebar-expanded")
    collapse = await button("收起侧边栏")
    assert collapse is not None, "no visible collapse-sidebar control"
    await collapse.click()
    await page.wait_for_timeout(650)
    geometry("sidebar-collapsed-next", await measure(), next_expected=NEXT_CANDIDATES[0])
    await evidence_shot(page, evidence, "07-sidebar-collapsed")
    reopen = await button("打开侧边栏")
    assert reopen is not None, "no visible open-sidebar control"
    await reopen.click()
    await page.wait_for_timeout(650)
    geometry("sidebar-expanded-again-next", await measure(), next_expected=NEXT_CANDIDATES[0])

    # A real session still running joins the native (right-side) panel to the layout.
    opened_right = await button("打开右侧边栏")
    if opened_right is not None:
        await opened_right.click()
        await page.wait_for_timeout(850)
    right_open = await button("收起右侧边栏")
    geometry("right-panel-side-by-side-next", await measure(), next_expected=NEXT_CANDIDATES[0])
    check("native-right-panel-visible-alongside", right_open is not None,
          f"rightPanelOpen={right_open is not None}")
    await evidence_shot(page, evidence, "08-right-panel-side-by-side")
    if opened_right is not None and right_open is not None:
        await right_open.click()
        await page.wait_for_timeout(700)

    # Failure and recovery use the real error chip and retry action.
    await editor.focus()
    await page.keyboard.press("Escape")
    await page.wait_for_timeout(300)
    controls["fail_next"] = True
    await editor.focus()
    await page.keyboard.press("Control+Shift+Space")
    error_chip = page.locator('[data-composer-quill="dock-error"]:visible')
    await error_chip.wait_for(timeout=7000)
    await page.wait_for_timeout(200)
    geometry("failure-normal", await measure())
    await evidence_shot(page, evidence, "09-failure-normal")
    controls["fail_next"] = False
    # The failure outcome is local to the mounted dock. Reload to get a clean
    # idle state for compose, without asking this geometry fixture to judge the
    # plugin's empty-draft retry semantics.
    await page.reload(wait_until="domcontentloaded", timeout=30000)
    await page.locator('[data-composer-quill="dock"]').wait_for(timeout=25000)
    await page.wait_for_timeout(5000)
    editor = page.locator(web.EDITOR + ":visible").first
    await page.locator('[data-composer-quill="dock-idle"]:visible').wait_for(timeout=7000)
    geometry("idle-after-failure-reload-normal", await measure())

    # Compose: grown draft, loading, suggestion, accepted/undo at the taller height.
    before_grow = await measure()
    await editor.fill(GROWN)
    await page.wait_for_timeout(350)
    grown_idle = await measure()
    geometry("grown-idle-normal", grown_idle)
    growth = grown_idle["card"]["height"] - before_grow["card"]["height"]
    check("composer-height-actually-grows", growth > 4, f"before={before_grow['card']['height']:.2f} after={grown_idle['card']['height']:.2f} delta={growth:.2f}")
    await evidence_shot(page, evidence, "10-compose-grown-idle")
    controls["hold"].clear()
    await editor.focus()
    await page.keyboard.press("Control+Shift+Space")
    await page.locator('[data-composer-quill="dock-pending"]:visible').wait_for(timeout=5000)
    await page.wait_for_timeout(120)
    geometry("compose-pending-grown", await measure())
    await evidence_shot(page, evidence, "11-compose-pending-grown")
    controls["hold"].set()
    await page.locator('[data-composer-quill="proposal-preview"]:visible').filter(has_text=TAIL).wait_for(timeout=7000)
    await page.wait_for_timeout(220)
    suggestion = await measure()
    geometry("compose-suggestion-grown", suggestion)
    await evidence_shot(page, evidence, "12-compose-suggestion-grown")
    await page.keyboard.press("Tab")
    await page.locator('[data-composer-quill="dock-undo"]:visible').wait_for(timeout=5000)
    await page.wait_for_timeout(180)
    undo = await measure()
    geometry("accepted-undo-grown", undo)
    await evidence_shot(page, evidence, "13-accepted-undo-grown")
    check("accepted-draft-keeps-undo-offer", TAIL in undo["editorText"] and "已采纳" in undo["statusText"],
          f"text={undo['editorText']!r} status={undo['statusText']!r}")
    await page.locator('[data-composer-quill="undo-action"]:visible').click()
    await page.wait_for_timeout(500)
    geometry("after-undo-normal", await measure())
    await editor.focus()
    await page.keyboard.press("Control+a")
    await page.keyboard.press("Backspace")
    await page.wait_for_function("() => !document.querySelector('[data-composer-input]').innerText.trim()")
    await page.wait_for_timeout(300)

    # The actual goal progress strip from the screenshot: create, measure while
    # visible and running, clear it, then let the held local model finish.
    await page.evaluate("() => { window.__alignmentBeforeGoal = document.querySelector('[data-composer-quill=\"dock\"]') }")
    server.gate.clear()
    await editor.focus()
    await page.keyboard.insert_text("/goal 对齐验收任务")
    await page.keyboard.press("Enter")
    await page.locator('[data-goal-bar="true"]:visible').wait_for(timeout=8000)
    await page.locator('[data-composer-quill="dock-idle"]:visible').filter(has_text="等待当前回复完成").wait_for(timeout=7000)
    await page.wait_for_timeout(500)
    goal_wait = await measure()
    goal_replaced = await page.evaluate("() => window.__alignmentBeforeGoal !== document.querySelector('[data-composer-quill=\"dock\"]')")
    geometry("goal-bar-running-waiting-normal", goal_wait)
    check("goal-bar-appearance-replaced-dock", goal_replaced, f"oldNodeReplaced={goal_replaced}")
    await evidence_shot(page, evidence, "14-goal-bar-running")
    clear_goal = page.locator('[data-goal-bar="true"] button[aria-label="清除目标"]:visible')
    await clear_goal.wait_for(timeout=5000)
    await clear_goal.click()
    await page.locator('[data-goal-bar="true"]:visible').wait_for(state="detached", timeout=7000)
    await page.wait_for_timeout(400)
    after_clear = await measure()
    geometry("waiting-after-goal-cleared-normal", after_clear)
    await evidence_shot(page, evidence, "15-goal-bar-cleared")
    server.gate.set()
    await page.locator("p").filter(has_text="Fixture reply.").last.wait_for(timeout=15000)
    await page.locator('[data-composer-quill="dock-idle"]:visible').filter(has_text="请求建议").wait_for(timeout=7000)
    await page.wait_for_timeout(500)
    gone = await measure()
    geometry("idle-after-goal-disappeared-normal", gone)
    check("goal-bar-gone", gone["goal"] is None and "对齐验收任务" not in gone["statusText"], f"goal={gone['goal']!r}")
    await evidence_shot(page, evidence, "16-after-goal-gone-idle")

    # Full document reload remounts the React tree; request another prediction
    # to cover both idle and suggestion after mount.
    await page.reload(wait_until="domcontentloaded", timeout=30000)
    await page.locator('[data-composer-quill="dock"]').wait_for(timeout=25000)
    await page.wait_for_timeout(5000)
    editor = page.locator(web.EDITOR + ":visible").first
    geometry("reloaded-idle-normal", await measure())
    await evidence_shot(page, evidence, "17-reloaded-idle")
    await editor.focus()
    await page.keyboard.press("Control+Shift+Space")
    await page.locator('[data-composer-quill="dock"][data-quill-next] [data-composer-quill="proposal-preview"]:visible').wait_for(timeout=7000)
    await page.wait_for_timeout(220)
    reloaded_next = await measure()
    chosen = reloaded_next["previewText"]
    check("reloaded-next-preserves-valid-candidate", chosen in NEXT_CANDIDATES, f"candidate={chosen!r}")
    geometry("reloaded-next-normal", reloaded_next, next_expected=chosen)
    await evidence_shot(page, evidence, "18-reloaded-next")
    await editor.focus()
    await page.keyboard.press("Escape")
    await page.wait_for_timeout(250)

    # Switching sessions gives each pane its own composer and dock.
    first_id = await page.locator('[data-composer-quill="dock"]').get_attribute("data-session")
    new_button = page.get_by_role("button", name=re.compile(r"^(新建会话|New session|New chat)$")).first
    await new_button.click()
    await page.wait_for_function("""id => {
        const dock = document.querySelector('[data-composer-quill="dock"]')
        return dock && dock.getAttribute('data-session') !== id
    }""", arg=first_id, timeout=8000)
    await page.wait_for_timeout(650)
    editor = page.locator(web.EDITOR + ":visible").first
    geometry("switched-new-session-idle-normal", await measure())
    await evidence_shot(page, evidence, "19-new-session-idle")
    first_items = page.get_by_text("Fixture reply.", exact=True)
    clicked_first = False
    for index in range(await first_items.count()):
        if await first_items.nth(index).is_visible():
            await first_items.nth(index).click()
            clicked_first = True
            break
    assert clicked_first, "no visible previous-session entry"
    await page.wait_for_function("""id => {
        const dock = document.querySelector('[data-composer-quill="dock"]')
        return dock && dock.getAttribute('data-session') === id
    }""", arg=first_id, timeout=8000)
    await page.wait_for_timeout(650)
    geometry("switched-back-session-idle-normal", await measure())
    await evidence_shot(page, evidence, "20-switched-back")

    # A second live window alongside the first: neither dock borrows the other
    # window's editor, and each one follows its own wide layout.
    peer_context = None
    try:
        peer_context, peer, peer_editor = await open_page(browser, url, log, version, {"width": 980, "height": 800}, predict)
        await peer_editor.focus()
        await peer_editor.fill("并排窗口草稿")
        await page.wait_for_timeout(250)
        geometry("side-by-side-main-normal", await measure())
        peer_geometry = await peer.evaluate(MEASURE)
        # The peer has its own draft and rows; evaluate the same geometry rules.
        saved_page = page
        page = peer
        geometry("side-by-side-peer-normal", peer_geometry)
        page = saved_page
        await evidence_shot(peer, evidence, "21-side-by-side-peer")
        await evidence_shot(page, evidence, "21-side-by-side-main")
    finally:
        if peer_context is not None:
            await peer_context.close()
    await context.close()
    assert not failures, f"{len(failures)} alignment checks failed: {failures}"


async def run(url, log, version, server, evidence):
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(executable_path=web.CHROME or None)
        try:
            await scenarios(browser, url, log, version, server, evidence)
        finally:
            await browser.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence-dir", type=Path, help="Write full-window and cropped comparison screenshots here")
    args = parser.parse_args()
    evidence = args.evidence_dir.resolve() if args.evidence_dir else None
    if evidence is not None:
        evidence.mkdir(parents=True, exist_ok=True)
    version = json.loads((ROOT / "package.json").read_text(encoding="utf8"))["version"]
    launcher = Path(os.environ.get("QUILL_TEST_DSH") or shutil.which("dsh.cmd") or shutil.which("dsh"))
    npm = Path(shutil.which("npm.cmd") or shutil.which("npm"))
    with ExitStack() as stack:
        root = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="quill-alignment-")))
        server = stack.enter_context(ThreadingHTTPServer(("127.0.0.1", 0), Model))
        server.fail, server.calls, server.delay, server.receipts = False, 0, 0, {}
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
        url, log = stack.enter_context(web.start_host(launcher, root, env, "alignment"))
        try:
            asyncio.run(run(url, log, version, server, evidence))
        finally:
            server.gate.set()


if __name__ == "__main__":
    main()
