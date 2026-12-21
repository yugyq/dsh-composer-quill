"""Regression for Quill's dock after real Windows Electron slot replacements."""
import argparse
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import tempfile

from playwright.sync_api import sync_playwright

import verify_desktop_controls as desktop
from verify_editor_alignment import CONFIG, DRAFT, MEASURE, NEXT_CANDIDATES


def window_for_process(pid):
    """Electron does not implement CDP Browser.setWindowBounds. Only touch our test PID."""
    user = ctypes.windll.user32
    windows = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def collect(hwnd, _):
        owner = wintypes.DWORD()
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and user.IsWindowVisible(hwnd):
            rect = wintypes.RECT()
            if user.GetWindowRect(hwnd, ctypes.byref(rect)):
                area = (rect.right - rect.left) * (rect.bottom - rect.top)
                windows.append((area, hwnd))
        return True

    user.EnumWindows(collect, 0)
    if not windows:
        raise RuntimeError(f"No visible desktop window for isolated PID {pid}")
    return wintypes.HWND(max(windows)[1])


def check_geometry(g, kind, goal, index):
    errors = []
    status, frame, card = g["status"], g["frame"], g["card"]
    if not all((status, frame, card, g["editor"])) or g["dockCount"] != 1:
        return ["missing or ambiguous composer"]
    if g["statusKind"] != "dock-" + kind or bool(g["goal"]) != goal:
        errors.append("unexpected status or goal visibility")
    if not g["joined"] or g["frameDisplay"] != "block":
        errors.append("detached frame")
    if any(abs(frame[edge] - card[edge]) > 2 for edge in ("left", "right")):
        errors.append("frame width or position")
    if abs(frame["bottom"] - card["top"]) > 2:
        errors.append("frame gap")
    left = status["left"] - g["contentLeft"]
    right = status["right"] - g["contentRight"]
    if abs(left) > 2 or right > 2 or (index and abs(right) > 2):
        errors.append(f"alignment left={left:.2f} right={right:.2f}")
    if g["action"] and g["action"]["right"] > g["contentRight"] + 2:
        errors.append("action overflow")
    if index:
        # Learning can reorder candidates across turns. Match the current selection.
        if not g["next"] or g["previewText"] not in NEXT_CANDIDATES:
            errors.append("missing prediction")
        if f"{index}/3" not in g["statusText"] or "Tab" not in g["statusText"] or "切换" not in g["statusText"]:
            errors.append("missing candidate controls")
        if (g["viewport"]["width"] >= 768 or g["native"]) and (g["native"] or {}).get("text") != g["previewText"]:
            errors.append("native placeholder mismatch")
    return errors


def run(page, server, pid, evidence):
    hwnd = window_for_process(pid)
    user = ctypes.windll.user32
    editor = page.locator(desktop.web.EDITOR + ":visible").first
    keys = page.keyboard
    failures = []
    checks = []
    page.on("pageerror", lambda error: failures.append(str(error)))

    def resize(width=None):
        if width is None:
            user.ShowWindow(hwnd, 3)  # SW_MAXIMIZE
            page.wait_for_timeout(750)
            assert user.IsZoomed(hwnd), "window did not maximize"
            return
        if user.IsZoomed(hwnd):
            user.ShowWindow(hwnd, 9)  # SW_RESTORE
            page.wait_for_timeout(350)
        if not user.MoveWindow(hwnd, 10, 10, width, 800, True):
            raise ctypes.WinError()
        page.wait_for_function("width => Math.abs(innerWidth - width) < 40", arg=width)
        page.wait_for_timeout(750)

    def sample(label, kind="idle", goal=False, index=None):
        page.wait_for_timeout(350)
        g = page.evaluate(MEASURE)
        errors = check_geometry(g, kind, goal, index)
        checks.append(label)
        if errors:
            failures.append(f"{label}: {errors}")
        print("FAIL" if errors else "PASS", label, g["viewport"], errors)
        if evidence:
            (evidence / f"{label}.json").write_text(json.dumps(g, ensure_ascii=False, indent=2), encoding="utf8")
            page.screenshot(path=evidence / f"{label}.png", scale="css")
        return g

    def wait_idle(text):
        page.locator('[data-composer-quill="dock-idle"]:visible').filter(has_text=text).wait_for(timeout=12000)

    def send(text):
        server.gate.clear()
        old = page.locator('[data-composer-quill="dock"]:visible').element_handle()
        editor.focus()
        keys.insert_text(text)
        keys.press("Enter")
        wait_idle("等待当前回复完成")
        print("Previous dock detached:", old.evaluate("node => !node.isConnected"))
        old.dispose()

    def request():
        editor.focus()
        keys.press("Control+Shift+Space")
        page.locator('[data-composer-quill="proposal-preview"]:visible').wait_for()

    def finish_turn():
        server.gate.set()
        wait_idle("请求建议")
        page.wait_for_timeout(450)
        request()

    resize()
    sample("01-idle")
    send("请提供一段用于对齐验证的回复")
    sample("02-waiting")
    finish_turn()
    sample("03-next", "suggestion", index=1)
    keys.press("Escape")
    page.wait_for_timeout(350)
    send("/goal 发送锁定与迟到建议验收")
    goal_bar = page.locator('[data-goal-bar="true"]:visible')
    goal_bar.wait_for()
    sample("04-goal", goal=True)
    goal_bar.get_by_role("button", name="暂停目标", exact=True).click()
    page.wait_for_timeout(300)
    finish_turn()
    sample("05-goal-next", "suggestion", True, 1)
    resize(1270)
    previous = sample("06-window", "suggestion", True, 1)
    keys.press("ArrowRight")
    current = sample("07-cycle", "suggestion", True, 2)
    assert previous["previewText"] != current["previewText"], "candidate did not change"
    for label, action, reverse in (("08-collapse", "收起侧边栏", "打开侧边栏"),
                                   ("09-expand", "打开侧边栏", "收起侧边栏")):
        page.get_by_role("button", name=action, exact=True).first.click()
        page.get_by_role("button", name=reverse, exact=True).first.wait_for()
        page.wait_for_timeout(500)
        sample(label, "suggestion", True, 2)
    resize(760)
    narrow = sample("10-narrow", "suggestion", True, 2)
    assert narrow["viewport"]["width"] < 768, narrow["viewport"]
    resize(1450)
    sample("11-restore", "suggestion", True, 2)
    goal_bar.get_by_role("button", name="清除目标", exact=True).click()
    goal_bar.wait_for(state="hidden")
    sample("12-clear", "suggestion", index=2)
    editor.focus()
    keys.press("Escape")
    page.wait_for_timeout(350)
    keys.insert_text(DRAFT)
    request()
    sample("13-compose", "suggestion")
    keys.press("Tab")
    undo = page.locator(desktop.UNDO)
    undo.wait_for()
    sample("14-undo", "undo")
    undo.click()
    sample("15-restored")
    assert editor.inner_text().strip() == DRAFT, "undo did not restore the draft"
    if len(checks) != 15 or failures:
        raise AssertionError(f"{len(checks)} checks, failures: {failures}")
    print("15/15 desktop alignment checks passed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", type=Path, help="Existing Quill tarball (default: pack the working tree)")
    parser.add_argument("--evidence-dir", type=Path, help="Save one screenshot and geometry JSON per check")
    args = parser.parse_args()
    if os.name != "nt":
        parser.error("Windows Desktop required")
    if args.evidence_dir:
        args.evidence_dir.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw, tempfile.TemporaryDirectory(prefix="quill-align-") as td:
        archive = args.package.resolve(strict=True) if args.package else desktop.pack(Path(td))
        with desktop.desktop(pw, archive, config=CONFIG, candidates=NEXT_CANDIDATES) as (page, server, _, pid):
            try:
                run(page, server, pid, args.evidence_dir)
            finally:
                server.gate.set()


if __name__ == "__main__":
    main()
