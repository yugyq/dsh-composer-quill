"""Windows only. Isolated Electron instance with local synthetic messages."""
from contextlib import ExitStack, contextmanager
from http.server import ThreadingHTTPServer
from pathlib import Path
import os
import re
import shutil
import subprocess
import tempfile
import time
from threading import Thread

from playwright.sync_api import sync_playwright

from verify_installed import command, EDITOR, read_rows, TAIL
from verify_session_events import Model, instrument, summarize


def stop(proc):
    if proc.poll() is None:
        subprocess.run(['taskkill.exe', '/PID', str(proc.pid), '/T', '/F'],
                       capture_output=True, timeout=15)
        proc.wait(timeout=12)


@contextmanager
def desktop(pw):
    launcher = Path(shutil.which('dsh.cmd'))
    exe = launcher.parents[4] / 'DeepSeek Harness.exe'
    assert exe.is_file(), exe
    with tempfile.TemporaryDirectory(prefix='quill-electron-', ignore_cleanup_errors=True) as td, \
            ThreadingHTTPServer(('127.0.0.1', 0), Model) as server, ExitStack() as cleanup:
        root = Path(td).resolve()
        server.fail = False
        server.receipts = {}
        server.calls = 0
        server.delay = 0
        Thread(target=server.serve_forever, daemon=True).start()
        cleanup.callback(server.shutdown)
        env = {k: v for k, v in os.environ.items() if not re.search('DSH_|DEEPSEEK|API_KEY|AUTH_TOKEN', k, re.I)}
        base = f'http://127.0.0.1:{server.server_port}'
        env.update(QUILL_TEST_RECEIPT_URL=base+'/receipt', DSH_HOME=str(root),
                   DEEPSEEK_API_KEY='test-only-not-a-key', DEEPSEEK_BASE_URL=base+'/anthropic',
                   DSH_COMPOSER_QUILL_STATE_DIR=str(root))
        profile = root / 'electron'
        args = [exe, f'--user-data-dir={profile}', '--remote-debugging-port=0',
                '--remote-debugging-address=127.0.0.1']
        init = subprocess.Popen(args, cwd=root, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
        try:
            for _ in range(100):
                if init.poll() is not None:
                    raise RuntimeError('profile instance exited')
                if (root/'profiles/desktop/package.json').exists():
                    break
                time.sleep(.25)
            assert (root/'profiles/desktop/package.json').exists()
            time.sleep(4)
        finally:
            stop(init)
        (profile / 'DevToolsActivePort').unlink(missing_ok=True)
        subprocess.run(command(launcher, 'plugin', '--profile', 'desktop', 'add', '--save-exact', instrument(root)),
                       cwd=root, env=env, check=True, timeout=150)
        log = cleanup.enter_context((root / 'desktop.log').open('wb'))
        proc = subprocess.Popen(args, env=env, cwd=root,
                                stdout=log, stderr=subprocess.STDOUT)
        cleanup.callback(stop, proc)
        port_file = profile / 'DevToolsActivePort'
        for _ in range(100):
            if proc.poll() is not None:
                raise RuntimeError('isolated instance exited')
            if port_file.exists():
                break
            time.sleep(.2)
        port = int(port_file.read_text().splitlines()[0])
        browser = pw.chromium.connect_over_cdp(f'http://127.0.0.1:{port}')
        context = browser.contexts[0]
        for _ in range(50):
            pages = [p for p in context.pages if not p.is_closed() and p.url.startswith('dsh-app:')]
            if pages and pages[0].evaluate('!!window.__attribution'):
                break
            time.sleep(.4)
        assert pages, 'isolated renderer not found'
        page = pages[0]
        assert page.evaluate('!!window.__attribution')
        page.set_default_timeout(6000)
        page.wait_for_timeout(2600)
        intro = page.get_by_role('dialog').get_by_role('button', name=re.compile('^(继续|Continue)$'))
        if intro.is_visible():
            intro.click()
        page.evaluate("""tail => {
          const fetch = window.fetch
          let count = 0
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/composer-quill/predict')) return fetch(url,init)
            const b = JSON.parse(init.body)
            if (b.mode !== 'compose') return Response.json({candidates:[]})
            const id = 'test-'+(++count)
            const frames = [['start',{mode:'append',id}],['delta',{text:tail}],
              ['final',{text:b.draft+tail,mode:'append',id}],['done',{mode:'append'}]]
            return new Response(frames.map(([event, data])=>'event: '+event+'\\n'+'data: '+JSON.stringify(data)+'\\n\\n').join(''),
              {headers:{'Content-Type':'text/event-stream'}})
          }
          window.inputEvents=[]
          for(const name of ['beforeinput','input','offline','online']) window.addEventListener(name,
            e=>window.inputEvents.push(e.inputType||e.type),true)
        }""", TAIL)
        yield page, server, root


def accept(page, label):
    page.bring_to_front()
    editor = page.locator(EDITOR + ':visible').first
    draft = label + '请帮我列出这次检查的主要问题和'
    editor.fill(draft)
    page.locator('[data-composer-quill="proposal-preview"]:visible').wait_for()
    editor.press('Tab')
    page.locator('[data-composer-quill="dock-undo"]:visible').wait_for()
    assert editor.inner_text() == draft + TAIL
    return draft


def click(page):
    page.get_by_role('button', name='发送消息', exact=True).first.click()


def wait_end(instance, count):
    page, server, root = instance
    for _ in range(120):
        ends = [r for r in read_rows(root / 'events.jsonl') if r['type'] == 'turn/end']
        if len(ends) == count and len(server.receipts) == count:
            assert all(e['reason'] == 'completed' for e in ends)
            page.wait_for_timeout(350)
            return
        page.wait_for_timeout(100)
    raise AssertionError(('missing confirmation', count, len(ends), len(server.receipts)))


def main():
    with sync_playwright() as pw, desktop(pw) as first, desktop(pw) as second:
        page, server, root = first
        peer, other, _ = second
        editor = page.locator(EDITOR + ':visible').first

        draft = accept(page, '撤销')
        editor.press('Control+z')
        page.wait_for_timeout(400)
        assert editor.inner_text() == draft
        assert not server.receipts
        editor.fill('')
        page.wait_for_timeout(300)

        # Independent user data roots. Overlap two turns with identical text.
        server.delay = 3
        accept(page, '并发')
        accept(peer, '并发')
        click(page)
        click(peer)
        for _ in range(50):
            if server.receipts and other.receipts:
                break
            page.wait_for_timeout(40)
        assert server.receipts and other.receipts, 'both writes must have arrived'
        assert not any(r['type'] == 'turn/end' for r in read_rows(root / 'events.jsonl'))
        wait_end(first, 1)
        wait_end(second, 1)
        print('two isolated desktop sessions completed')
        server.delay = 0

        page.locator('input[type=file]').first.set_input_files(
            dict(name='synthetic.txt', mimeType='text/plain', buffer=b'fixture'))
        page.get_by_text('synthetic.txt', exact=True).first.wait_for()
        page.wait_for_timeout(1000)
        accept(page, '带文件')
        click(page)
        wait_end(first, 2)

        accept(page, '重连')
        try:
            page.context.set_offline(True)
            page.wait_for_function("!navigator.onLine && inputEvents.includes('offline')")
        finally:
            page.context.set_offline(False)
        page.wait_for_function("navigator.onLine && inputEvents.includes('online')")
        click(page)
        wait_end(first, 3)
        accept(page, '恢复后')
        click(page)
        wait_end(first, 4)

        rows = page.evaluate('window.__attribution.finish()')
        peers = peer.evaluate('window.__attribution.finish()')
        receipts = sorted(server.receipts.values(), key=lambda r: r['seq'])
        others = list(other.receipts.values())
        result = summarize(rows + peers, receipts + others)
        print('summary', result)
        assert len(rows) == 5 and len(peers) == 1
        assert rows[0]['reason'] == 'native-undo' and rows[3]['reason'] == 'offline'
        assert [rows[i].get('request') for i in (1, 2, 4)] == [receipts[i]['request'] for i in (0, 1, 3)]
        assert peers[0].get('request') == others[0]['request']
        assert summarize(rows, others)['unchanged'] == 0
        assert summarize(peers, receipts)['unchanged'] == 0
        assert result == dict(
            unchanged=4, edited=0, undone=1, unknown=1, reasons={'offline': 1})
        print('PASS desktop click, native undo, attachment, renderer reconnect, simultaneous windows')


if __name__ == '__main__':
    main()
