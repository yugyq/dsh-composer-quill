"""Isolated DSH Web editor with deterministic local SSE timing. No model credentials."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from playwright.sync_api import sync_playwright
import verify_installed as web

ROOT = Path(__file__).resolve().parents[2]
PREVIEW = '[data-composer-quill="proposal-preview"]:visible'
TRACE = r"""() => {
  const original = window.fetch
  const now = () => Math.round(performance.now())
  window.timeline = []
  window.mark = (event, value) => timeline.push([event, now(), value])
  document.addEventListener('input', e => {
    if (e.target.closest('[data-composer-input]')) mark('input', e.target.textContent)
  }, true)
  let last = '', ghost = ''
  new MutationObserver(() => {
    const layer = document.querySelector('[data-composer-quill="text"]')
    const suffix = layer?.getClientRects().length ? layer.lastChild?.textContent : ''
    if (suffix !== ghost) { ghost = suffix; mark('ghost', suffix) }
    const node = document.querySelector('[data-composer-quill="proposal-preview"]')
    const text = node?.getClientRects().length ? node.innerText : ''
    if (text !== last) {
      last = text
      mark('preview', text)
      if (text) requestAnimationFrame(() => {
        if (node.getClientRects().length && node.innerText) mark('frame', node.innerText)
      })
    }
  }).observe(document.body, {subtree:true, childList:true, characterData:true, attributes:true})
  window.fetch = async (url, init) => {
    if (!String(url).endsWith('/composer-quill/predict')) return original(url, init)
    const {mode, draft} = JSON.parse(init.body)
    if (mode !== 'compose') return Response.json({candidates:[]})
    mark('request', draft)
    init.signal.addEventListener('abort', () => mark('abort', draft), {once:true})
    const frames = window.responses[draft]
    if (!frames) return new Response('', {status:400})
    return new Response(new ReadableStream({start(c) {
      for (const [i,[event,data]] of frames.entries()) setTimeout(() => {
        mark(event, draft)
        try {
          c.enqueue(new TextEncoder().encode('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n'))
          if (event === 'done') c.close()
        } catch { mark('closed', draft) }
      }, 100 + i * 130)
    }}), {headers:{'Content-Type':'text/event-stream'}})
  }
}"""

def protected_streams():
    raw = subprocess.check_output(['node', 'dev/probes/replay.mjs', '--extended', '--json'], cwd=ROOT)
    rows = {row['id']: row for row in json.loads(raw)['results']}
    cases = json.loads((ROOT / 'dev/probes/replay-extension.json').read_text(encoding='utf8'))
    streams = {case['inputs'][-1][1]: rows[case['id']]['stream'] for case in cases
            if case['id'] in ('abstain-zh-3', 'abstain-en-2', 'boundary-en-order-block')}
    assert len(streams) == 3
    return streams


def run(page):
    page.get_by_role("button", name=re.compile(r"^(新建会话|新会话|New session|New chat)$")).first.click()
    editor = page.locator(web.EDITOR + ':visible').first
    editor.click()
    page.wait_for_timeout(1200)
    page.evaluate(TRACE)
    base = '请整理这次构建日志并列出'
    tail = '所有失败步骤对应的报错和依赖版本。'
    old = '请归纳本周开发计划'
    new = old + '并注明风险'
    protected = protected_streams()

    def answer(draft, text):
        return [['start', {'mode':'append'}], ['delta', {'text':text[:8]}], ['delta', {'text':text[8:]}],
                ['final', {'text':draft + text, 'id':'fixture-' + str(len(draft)), 'mode':'append'}],
                ['done', {'mode':'append'}]]
    page.evaluate('data => window.responses = data', {**protected, base:answer(base, tail),
        old:answer(old, '旧建议不应出现请勿展示。'), new:answer(new, '以及需要提前确认的事项。')})
    try:
        for char in base:
            page.keyboard.insert_text(char)
            page.wait_for_timeout(30)
        page.wait_for_function("timeline.some(x=>x[0]==='done')", timeout=6000)
        page.locator(PREVIEW).wait_for(timeout=2000)
        page.wait_for_timeout(100)
        first = page.evaluate('timeline')
        assert [v for e, _, v in first if e == 'request'] == [base], first
        assert [v for e, _, v in first if e == 'preview'] == [tail[:8], tail], first
        times = {e: t for e, t, _ in reversed(first)}
        typed = next(t for e, t, v in first if e == 'input' and v == base)
        assert next(v for e, _, v in first if e == 'frame') == tail[:8]
        assert typed <= times['request'] < times['delta'] <= times['frame'] < times['final']
        print('Timing (ms)', {e: times[e] - typed for e in ('request','delta','frame','final')})
        page.keyboard.press('Tab')
        undo = page.locator('[data-composer-quill="dock-undo"]:visible')
        undo.wait_for(timeout=3000)
        assert editor.inner_text() == base + tail
        undo.locator('[data-composer-quill="undo-action"]').click(timeout=3000)
        page.wait_for_function("d => document.querySelector('[data-composer-input]').textContent === d", arg=base)
        editor.click()
        page.keyboard.press('Control+a')
        page.keyboard.insert_text(old)
        page.wait_for_function("d => timeline.some(x=>x[0]==='request' && x[2]===d)", arg=old, timeout=5000)
        page.keyboard.insert_text(new[len(old):])
        page.wait_for_function("d => timeline.some(x=>x[0]==='done' && x[2]===d)", arg=new, timeout=6000)
        page.wait_for_timeout(150)
        page.locator(PREVIEW).wait_for(timeout=2000)
        assert editor.inner_text() == new
        trace = page.evaluate('timeline')
        assert [v for e, _, v in trace if e == 'request'] == [base, old, new], trace
        abort = next(t for e, t, v in trace if e == 'abort' and v == old)
        update = next(t for e, t, v in trace if e == 'input' and v == new)
        late = next(t for e, t, v in trace if e == 'final' and v == old)
        assert update <= abort < late
        assert not any('旧建议' in v for e, _, v in trace if e in ('ghost', 'preview'))
        assert '需要提前确认' in page.locator(PREVIEW).inner_text()
        print('Tab, undo, late reply passed. Abort after edit (ms)', abort - update)
        for draft in protected:
            editor.click()
            page.keyboard.press('Control+a')
            page.keyboard.insert_text(draft)
            page.wait_for_function("d => timeline.some(x=>x[0]==='done' && x[2]===d)", arg=draft, timeout=5000)
            page.wait_for_timeout(250)
            trace = page.evaluate('timeline')
            start = next(t for e, t, v in trace if e == 'request' and v == draft)
            assert not any(v for e, t, v in trace if t >= start and e in ('ghost', 'preview'))
            assert editor.inner_text() == draft and not page.locator(PREVIEW).count()
        print('PASS: protected streams', len(protected))
    except Exception:
        print(page.evaluate('timeline.slice(-18)'), flush=True)
        raise


def main():
    launcher = Path(shutil.which('dsh')).resolve()
    print('DSH', subprocess.check_output(web.command(launcher, '--version'), text=True).strip())
    version = json.loads((ROOT / 'package.json').read_text(encoding='utf8'))['version']
    with tempfile.TemporaryDirectory(prefix='quill-editor-') as temp, sync_playwright() as p:
        root = Path(temp)
        env = {k:v for k,v in os.environ.items() if not k.startswith(('DSH_', 'DEEPSEEK_'))}
        env.update(DSH_HOME=temp, DSH_COMPOSER_QUILL_NO_CACHE='1')
        subprocess.run(web.command(Path(shutil.which('npm')), 'pack', '--silent', '--pack-destination', temp),
                       cwd=ROOT, env=env, check=True, timeout=60)
        web.install(launcher, root, env, str(next(root.glob('*.tgz'))), version)
        with web.start_host(launcher, root, env, 'editor') as (url, log):
            browser = p.chromium.launch(headless=True, executable_path=web.CHROME or None)
            page = browser.new_page(viewport={'width':1440,'height':1000}, locale='zh-CN')
            print('Chromium', browser.version)
            page.route('**/composer-quill/predict', lambda r: r.fulfill(json={'candidates':[]}))
            web.open_composer(page, url, log, version, True)
            page.wait_for_timeout(6000)
            run(page)
            browser.close()


if __name__ == '__main__':
    main()
