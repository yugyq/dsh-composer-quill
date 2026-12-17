"""Synthetic timeline checks against the built client. No profile or model access."""
import subprocess
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
import verify_daily as daily

ROOT = Path(__file__).resolve().parents[2]

# Uncooperative transport: deliver even after cancellation, like a late response.
TRANSPORT = """() => {
  const original = fetch
  window.trace = []
  window.pending = []
  window.deferNext = false
  window.emptyNext = false
  window.fetch = async (url, init) => {
    const b = JSON.parse(init?.body || '{}')
    if (String(url).endsWith('/predict')) {
      trace.push([Date.now(),b.sessionId,b.mode])
      if (b.mode === 'next') {
        if (deferNext) return new Promise(done => pending.push(() => done({
          ok:true, status:200, json:async()=>({id:'late', candidates:['OLD_TEST']})
        })))
        if (emptyNext) return {ok:true,status:200,json:async()=>({candidates:[]})}
      }
    }
    return original(url,init)
  }
  window.h = __harness
  h.setComposeTiming({first:60,step:35})
}"""


def run(browser, url=daily.URL):
    out = {}
    errors = []
    page = browser.new_page()
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.clock.install(time=1700000000)
    page.add_init_script("localStorage.setItem('dsh.composer-quill.config',JSON.stringify({timeoutMs:2500}))")
    page.goto(url)
    page.wait_for_function('window.__harnessReady === true')
    page.clock.pause_at(1700000002)
    js = page.evaluate
    js(TRANSPORT)

    checkpoints = []

    def act(code, ms=500):
        js('() => {' + code + '}')
        # React also posts tasks outside the simulated clock.
        page.wait_for_timeout(45)
        page.clock.run_for(ms)
        page.wait_for_timeout(45)

        checkpoints.append(js("""[Date.now()-1700000002000, h.store().phase,
          trace.map(([at,session,mode])=>[session,mode]),
          h.calls.filter(c=>c.event && ['shown','accepted','adopted','ignored','undone']
              .includes(c.event)).map(c=>c.event)]"""))

    def count(mode):
        return js('m=>trace.filter(x=>x[2]===m).length', mode)

    act("h.setRunning(true);h.setSession('round')")
    act("trace.length=0;h.setRunning(false);h.render('', 'round')")
    act("h.setSession('round')")
    out['A1'] = count('next')
    assert out['A1'] == 1, out
    assert js("h.calls.some(c=>c.id?.startsWith('restored-v2-') && c.event==='shown')")

    act("deferNext=true;h.setSession('alpha')")
    assert js('pending.length') == 1
    act("deferNext=false;h.setSession('beta')")
    act("h.setRunning(true);h.setSession('alpha')")
    act("h.setRunning(false);h.render('', 'alpha')")
    act("pending.shift()()")
    assert not js("document.body.innerText.includes('OLD_TEST') || JSON.stringify(localStorage).includes('OLD_TEST')"), 'stale reply leaked'
    assert not js("h.calls.some(c=>c.id==='late')"), 'stale reply leaked'
    out['A2'] = 'late reply dropped'

    act("emptyNext=true;trace.length=0;h.setSession('empty')")
    act("h.setSession('empty')")
    out['empty_requests'] = count('next')
    assert 1 <= out['empty_requests'] <= 2
    assert not js("document.querySelector('[data-composer-quill=proposal-preview]')")
    # Timeout is distinct from an explicit empty answer. A later edit must retry.
    act("h.resetMetrics();h.setComposeMode('stall');h.type('查一下这个错误')", 3400)
    assert js("h.aborts()>0 && document.body.innerText.includes('timed out')")
    act("h.setComposeMode('ok');h.type('')")
    act("h.type('查一下这个错误')", 1500)
    assert count('compose') >= 2 and js("h.store().phase==='ready'")
    out['A3'] = count('compose')

    act("trace.length=0;h.type('帮我查看日志')", 900)
    act("h.type('帮我查看日志，找')", 350)
    assert count('compose') == 1
    act("h.type('帮我查看日')", 850)
    assert count('compose') == 2
    act("h.setAttachments([{id:'pic',kind:'image',file:{name:'x.png',size:40}}])",850)
    assert count('compose') == 3
    act("h.setComposeTiming({first:160,step:150});h.type('帮我把这段曰志整理一下')",450)
    assert count('compose') == 4
    act("h.type('另一个问题，请解释这里的原因')",1300)
    assert not js("document.body.innerText.includes('帮我把这段日志整理一下')")
    assert js("h.draft()==='另一个问题，请解释这里的原因'")
    out['A4'] = count('compose')

    act("h.setComposeTiming({first:60,step:35});h.type('');h.setAttachments([])")
    act("""trace.length=0;window.ed=document.querySelector('[data-composer-input]')
      ed.focus();ed.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))
      ed.textContent='ni';ed.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertCompositionText'}))""",900)
    assert count('compose') == 0
    act("""ed.textContent='';ed.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))""")
    assert count('compose') == 0
    draft = 'Please check  the build logs'
    js("""text => {
      const data = new DataTransfer()
      data.setData('text/plain',text)
      if (ed.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}))) {
        ed.textContent=text
        getSelection().collapse(ed.firstChild,text.length)
        h.render(text)
        ed.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:text}))
      }
    }""",draft)
    act('',1800)
    assert js('h.draft()') == draft
    act("getSelection().collapse(ed.firstChild,5)", 120)
    page.keyboard.press('Tab')
    act('',200)
    assert js('h.draft()').startswith(draft) and js('h.draft()') != draft
    act("document.querySelector('[data-composer-quill=undo-action]').click()")
    assert js('h.draft()') == draft
    out['A5'] = count('compose')
    assert not errors, errors
    page.close()
    return out, checkpoints


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=daily.CHROME or None)
        runs = []
        for _ in range(2):
            runs.append(run(browser))
            print(runs[-1][0], len(runs[-1][1]), 'checkpoints')
            daily.verify_prediction_backoff(browser)
            assert daily.results[-1][1]
        assert runs[0] == runs[1]
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            bundle = (ROOT/'dev/harness/bundle.js').read_text(encoding='utf8')
            guard = 'if (active.signal.aborted || !stillCurrent(live, epoch)) return;'
            assert bundle.count(guard) == 1
            (base/'bundle.js').write_text(bundle.replace(guard, ''), encoding='utf8')
            (base/'index.html').write_bytes(daily.HARNESS.read_bytes())
            try:
                run(browser, (base/'index.html').as_uri())
            except AssertionError as exc:
                assert str(exc) == 'stale reply leaked', exc
                print('PASS mutation: rejected stale reply after guard removal')
            else:
                raise AssertionError('A2 missed a stale reply')
        browser.close()
    for probe in ('prediction-rounds', 'replay'):
        subprocess.run(['node', f'dev/probes/{probe}.mjs'], cwd=ROOT, check=True)
