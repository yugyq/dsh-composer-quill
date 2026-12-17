"""Isolated DSH Web capability probe. Uses a synthetic Messages endpoint only."""
from contextlib import ExitStack
import argparse
import io
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Thread
from playwright.sync_api import sync_playwright
from verify_installed import CHROME, EDITOR, install, mock_completion, TAIL, open_composer, read_rows, start_host

ROOT = Path(__file__).resolve().parents[2]
# The probe's own trace contains only structural fields. The isolated DSH profile
# stores its ordinary synthetic conversation until TemporaryDirectory exits.
DOCK_KEYS = """
      const seen = (window.__quillProbeKeys ??= new Set())
      const observed = (window.__quillPending ??= new Set())
      for (const item of session?.pendingSubmissions ?? []) {
        observed.add(item.requestId)
        const expected = window.__expectedTestTexts
        if (expected) (window.__testTextMatches ??= new Map()).set(item.requestId, expected.indexOf(item.text))
      }
      if (!window.__attribution) {
        const observer = window.__attribution = observeDraft()
        const field = e => e.target.closest?.('[data-composer-input]')
        const text = editor => editor.innerText.replaceAll(String.fromCharCode(8203), '')
        window.addEventListener('click', e => {
          const button = e.target.closest?.('button')
          if (!button || button.disabled || !['发送消息','Send message','排队发送'].includes(button.ariaLabel)) return
          const editors = button.closest('[data-composer-card]')?.querySelectorAll('[data-composer-input]')
          if (editors?.length === 1) observer.submit(text(editors[0]))
        }, true)
        window.addEventListener('keydown', e => {
          const editor = field(e)
          if (editor && e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey) &&
              !e.shiftKey && !e.altKey && !e.isComposing) observer.nativeUndo(text(editor))
          if (editor && e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 &&
              !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) observer.submit(text(editor))
        }, true)
        window.addEventListener('input', e => {
          const editor = field(e)
          if (editor) observer.input(!editor.innerText.replaceAll(String.fromCharCode(8203), '').trim())
        }, true)
        window.addEventListener('offline', () => observer.reset('offline'))
        window.addEventListener('pagehide', () => observer.reset('pagehide'))
      }
      window.__attribution.render(session?.sessionId, session?.pendingSubmissions, input?.draft, input?.attachmentIds)
      for (const [group, value] of Object.entries({props, input, inputActions, session})) {
        for (const key of Object.keys(value ?? {})) seen.add(group + '.' + key)
      }
"""
OBSERVER = """
  const fixtures = JSON.parse(process.env.QUILL_TEST_FIXTURES || '[]')
  const note = row => probeAppend(process.env.DSH_HOME + '/events.jsonl', JSON.stringify(row) + '\\n')
  ctx.on('session/event', (session, e) => {
    if (fixtures.length && e.type === 'agent/inbox/spliced') {
      const { target, removedCount = 0, inserted, outcome } = e.data
      note({type:'splice', target, removedCount, added:inserted.length, outcome})
    }
    if (e.type.includes('compact')) note({type:e.type,seq:e.seq})
    if (!['user/message','turn/start','turn/end','assistant/message'].includes(e.type)) return
    const source = e.data?.source
    if (process.env.QUILL_TEST_RECEIPT_URL && source?.kind === 'user' && source.rpcId != null) {
      // Only the synthetic probe scans its short session history. Return
      // structural flags, never content or hashes of content.
      const path = fixtures.length ? session.snapshotEvents().filter(x =>
        x.type === 'agent/inbox/spliced' && x.seq < e.seq &&
        x.data.inserted.some(m => m.source?.kind === 'user' && m.source.rpcId === source.rpcId)
      ).map(x => [x.data.target, x.data.removedCount ?? 0]) : []
      const content = e.data.content
      const caseId = fixtures.findIndex(f => content?.[0]?.type === 'text' &&
        typeof content[0].text === 'string' && content[0].text.startsWith(f.before))
      const sample = fixtures[caseId]
      const kept = sample ? retainedAppend(sample.before, sample.applied, content) : null
      fetch(process.env.QUILL_TEST_RECEIPT_URL, {
        method:'POST', body:JSON.stringify({seq:e.seq,request:source.rpcId,session:session.id,source:source.kind,op:e.surfaceOp,
          path, caseId, kept, exact:!!sample && content.length === 1 && content[0].text === sample.expected})
      }).catch(() => {})
    }
    const turns = session.snapshotEvents().filter(x => x.type === 'turn/start').map(x => [x.seq,x.data.turn])
    note({type:e.type, seq:e.seq, op:e.surfaceOp, source:source?.kind,
      rpc:source?.rpcId != null, turn:e.data?.turn, turns, reason:e.data?.reason?.kind,
      sample:typeof session.sample, sampleThread:typeof session.sampleThread})
  })
"""


LOCAL_DOCK = """
      const [local] = React.useState(() => localRetention())
      React.useEffect(() => {
        if (!session?.sessionId) return
        const binding = props.probeSessions.binding(session.sessionId)
        if (!binding?.eventSource) return
        const dispose = local.bind(binding)
        window.__localCheck = {
          ready: local.ready, submit: local.submit,
          finish: () => {
            window.__attribution.finish()
            return local.finish()
          },
        }
        window.addEventListener('pagehide', local.clear)
        window.addEventListener('offline', local.clear)
        return () => {
          window.removeEventListener('pagehide', local.clear)
          window.removeEventListener('offline', local.clear)
          delete window.__localCheck
          dispose()
        }
      }, [local, session?.sessionId, props.probeSessions])
"""


def instrument(root, client_only=False):
    source = root / 'original.tgz'
    npm = shutil.which('npm.cmd' if os.name == 'nt' else 'npm')
    subprocess.run([npm, 'pack', '--ignore-scripts', '--silent', '--pack-destination', str(root)],
                   cwd=ROOT, check=True)
    next(root.glob('*.tgz')).rename(source)
    target = root / 'probe.tgz'
    with tarfile.open(source) as src, tarfile.open(target, 'w:gz') as dst:
        for item in src:
            data = src.extractfile(item).read() if item.isfile() else b''
            if item.name == 'package/index.js':
                marker = b'export function apply(ctx) {'
                assert data.count(marker) == 1
                compare = (ROOT / 'dev/probes/retention.mjs').read_bytes().replace(b'export function', b'function')
                data = compare + b'\n' + b"import {appendFileSync as probeAppend} from 'node:fs'\n" + data.replace(
                    marker, marker + OBSERVER.encode())
                item.size = len(data)
            if item.name == 'package/client.js':
                marker = b'const { session, input, inputActions, t, attachments } = props'
                assert data.count(marker) == 1
                hook = b'const afterInsert = (applied, path) => {'
                undo = b'if (offer.id) report(\'undone\''
                assert data.count(hook) == data.count(undo) == 1
                dock = DOCK_KEYS
                if client_only:
                    assert data.count(b"['slots', 'locale', 'conversation']") == 1
                    assert data.count(b'attachments: attachmentPort(ctx)') == 1
                    data = data.replace(b"['slots', 'locale', 'conversation']",
                                        b"['slots', 'locale', 'conversation', 'sessions']")
                    data = data.replace(b'attachments: attachmentPort(ctx)',
                                        b'attachments: attachmentPort(ctx), probeSessions: ctx.sessions')
                    dock = LOCAL_DOCK + dock.replace('observer.submit(text(editors[0]))',
                                                    '{ window.__localCheck?.submit(); observer.submit(text(editors[0])) }')
                    dock = dock.replace('observer.submit(text(editor))',
                                        '{ window.__localCheck?.submit(); observer.submit(text(editor)) }')
                    dock = dock.replace('window.__attribution.render(', 'const linked = window.__attribution.render(')
                    dock += '\n if (linked) local.link([linked])\n'
                    data = data.replace(hook, hook + b'\n local.accept(live.sessionId, editorNow, applied)\n')
                data = data.replace(marker, marker + dock.encode())
                data = data.replace(hook, hook + b'\n window.__attribution.accept(live.sessionId, acceptedId, applied, editorNow)\n')
                data = data.replace(undo, b'window.__attribution.undo(sessionId, offer.id)\n' + undo)
                probe = (ROOT / 'dev/probes/submission.mjs').read_bytes().replace(b'export function', b'function')
                if client_only:
                    for name in ('retention.mjs', 'local-retention.mjs'):
                        code = (ROOT / 'dev/probes' / name).read_bytes()
                        code = re.sub(rb'(?m)^import .*', b'', code)
                        probe += b'\n' + code.replace(b'export function', b'function')
                data = b'(() => {\n' + probe + b'\n' + data + b'\n})()\n'
                item.size = len(data)
            dst.addfile(item, io.BytesIO(data))
    return str(target)


class Model(BaseHTTPRequestHandler):
    def handle(self):
        try:
            super().handle()
        except ConnectionError:
            # The test intentionally cancels a turn and closes the first host.
            pass

    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(b'{"data":[{"id":"deepseek-v4-flash","object":"model"}]}')

    def do_POST(self):
        msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path == '/receipt':
            self.server.receipts[msg['seq']] = msg
            self.send_response(204)
            self.end_headers()
            return
        self.server.calls += 1
        if self.server.fail:
            self.send_error(400, 'Synthetic refusal')
            return
        frames = [
            ('message_start', dict(message=dict(id='msg_test', type='message', role='assistant',
                content=[], model=msg['model'], usage=dict(input_tokens=10, output_tokens=0)))),
            ('content_block_start', dict(index=0, content_block=dict(type='text', text=''))),
            ('content_block_delta', dict(index=0, delta=dict(type='text_delta', text='Fixture reply.'))),
            ('content_block_stop', dict(index=0)),
            ('message_delta', dict(delta=dict(stop_reason='end_turn', stop_sequence=None),
                                   usage=dict(output_tokens=3))),
            ('message_stop', {}),
        ]
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        if hasattr(self.server, 'gate') and not self.server.gate.wait(55):
            return
        time.sleep(self.server.delay)
        for event, data in frames:
            body = json.dumps(dict(type=event, **data))
            self.wfile.write(f'event: {event}\ndata: {body}\n\n'.encode())


def summarize(rows, receipts, displays=None):
    entry = 'layers' if displays is not None else 'summarize'
    args = [rows, receipts] if displays is None else [rows, receipts, displays]
    summary = subprocess.run(
        ['node', '--input-type=module', '-e',
         f"import {{{entry}}} from './dev/probes/submission.mjs';"
         "import {readFileSync} from 'node:fs';"
         f"console.log(JSON.stringify({entry}(...JSON.parse(readFileSync(0,'utf8')))))"],
        input=json.dumps(args).encode(),
        cwd=ROOT, capture_output=True, check=True)
    return json.loads(summary.stdout)

def verify_queue(page, peer, server, observed, wait, events, client_only=False):
    editor = page.locator(EDITOR + ':visible').first
    other = peer.locator(EDITOR + ':visible').first
    remove = page.get_by_role('button', name='删除排队消息', exact=True)
    accepted = []
    shown = 0
    cases = (*QUEUE_CASES, 'direct') if client_only else QUEUE_CASES
    for i, action in enumerate(cases):
        print('Testing:', action)
        page.bring_to_front()
        draft = queue_draft(i)
        editor.fill(draft)
        page.locator('[data-composer-quill="proposal-preview"]:visible').wait_for(timeout=6000)
        shown += 1  # One controlled visible offer per case, not production telemetry.
        if client_only:
            page.wait_for_function('!!window.__localCheck', timeout=2500)
        editor.press('Tab')
        page.locator('[data-composer-quill="dock-undo"]:visible').wait_for(timeout=4000)
        assert editor.inner_text() == draft + TAIL
        # Quill suppresses predictions while running. Start work from another
        # page only AFTER a genuine acceptance. No overrides of running state.
        starts = len(observed('turn/start'))
        if action == 'direct':
            server.delay = 0
            editor.press('Enter')
            wait('turn/end', starts + 1)
            page.wait_for_function('window.__localCheck.ready()', timeout=3000)
            result = page.evaluate('window.__localCheck.finish()')
            print(action, result)
            assert result == dict(confirmed=True, kept=True)
            assert not server.receipts
            continue
        offset = len(observed('splice'))
        server.gate.clear()
        try:
            peer.bring_to_front()
            other.fill(f'Hold the model {i}')
            other.press('Enter')
            wait('turn/start', starts + 1)
            page.bring_to_front()
            queue = page.get_by_role('button', name='排队发送', exact=True)
            queue.wait_for(timeout=4000)
            assert editor.inner_text() == draft + TAIL
            queue.click(timeout=3000)
            remove.wait_for(timeout=3000)
            page.wait_for_function('n => window.__quillPending.size === n', arg=i + 2, timeout=3000)
            if not client_only:
                request = page.evaluate('Array.from(window.__quillPending).at(-1)')
                rows = page.evaluate('window.__attribution.finish()')
                assert len(rows) == 1 and rows[0].get('request') == request, [r['reason'] for r in rows]
                assert rows[0]['edited'] is False
                accepted.append(dict(rows[0], fixture=i))
                assert not any(r['request'] == request for r in server.receipts.copy().values())
            remove.evaluate("b => b.closest('li').setAttribute('data-test-item','edit')")
            item = page.locator('li[data-test-item=edit]')
            edits = {'edit': [draft], 'restore': [draft, draft + TAIL],
                     'extend': [draft + TAIL + EXTRA]}
            for replacement in edits.get(action, []):
                item.get_by_role('button').first.click(timeout=2500)
                item.locator('textarea').fill(replacement, timeout=2000)
                item.get_by_role('button').first.click(timeout=2000)
                remove.wait_for(timeout=2500)
            if action == 'cancel':
                remove.click(timeout=2500)
            if action == 'steer':
                item.get_by_role('button').last.click(timeout=2500)
            if action in ('cancel', 'steer'):
                remove.wait_for(state='hidden', timeout=3000)
        finally:
            server.gate.set()
        turns = 1 if action in ('cancel', 'steer') else 2
        wait('turn/end', starts + turns)
        assert all(e['reason'] == 'completed' for e in observed('turn/end')[starts:])
        if client_only:
            if action != 'cancel':
                page.wait_for_function('window.__localCheck.ready()', timeout=3000)
            outcome = page.evaluate('window.__localCheck.finish()')
            print(action, outcome)
            expected_kept = None if action == 'cancel' else action != 'edit'
            assert outcome == dict(confirmed=action != 'cancel', kept=expected_kept)
            assert not server.receipts
            page.wait_for_timeout(500)
            continue
        # Wait for asynchronous loopback delivery of every user append.
        writes = [e for e in observed('user/message') if e['source'] == 'user' and e['op'] == 'append']
        for _ in range(50):
            if all(e['seq'] in server.receipts for e in writes):
                break
            page.wait_for_timeout(50)
        receipts = [server.receipts[e['seq']] for e in writes]
        matches = [r for r in receipts if r['request'] == request and r['session'] == rows[0]['session']]
        assert [(r['caseId'], r['exact']) for r in matches] == ([] if action == 'cancel' else [(i, True)])
        if matches:
            assert matches[0]['kept'] is (action != 'edit')
        result = summarize(rows, receipts)
        assert result['unknown' if action == 'cancel' else 'unchanged'] == 1
        splices = observed('splice')[offset:]
        # The synthetic session contains only one pending message at a time.
        # Even a steer or edit can report canceled for the original queue slot.
        discarded = [s['added'] for s in splices if s.get('outcome') == 'canceled']
        assert discarded == ([0] if action in ('cancel', 'steer') else [1] * len(edits.get(action, [])))
        if matches:
            path = matches[0]['path']
            expected = [['next-turn', 0]] + [['next-turn', 1]] * len(edits.get(action, []))
            if action == 'steer':
                expected.append(['next-step', 0])
            assert path == expected, path
        print(action, 'writes', len(matches), 'replacements', discarded.count(1),
              'tail retained', matches[0]['kept'] if matches else None)
        page.wait_for_timeout(500)

    if client_only:
        trace = events.read_text(encoding='utf-8')
        assert all(t not in trace for t in [TAIL, EXTRA, *(queue_draft(i) for i in range(shown))])
        print('Client-only checks passed, host receipts:', len(server.receipts))
        return
    report = summarize(accepted, receipts, {'shown': shown})
    # IDs are required for the in-memory join, never for the saved trace.
    trace = events.read_text(encoding='utf-8')
    aggregate = json.dumps(report, ensure_ascii=False)
    transport = json.dumps([accepted, receipts], ensure_ascii=False)
    for marker in [TAIL, EXTRA, *(queue_draft(i) for i in range(shown))]:
        assert marker not in trace + aggregate + transport, 'fixture text leaked'
    for row in accepted:
        assert row['request'] not in trace + aggregate and row['session'] not in trace + aggregate
    print('Layers:', report)
    assert report['acceptance'] == dict(shown=6, accepted=6, unknown=0, rate=1)
    assert report['submission'] == dict(accepted=6, confirmed=5, undone=0, unknown=1, confirmedShare=5/6)
    assert report['retention'] == dict(kept=4, absent=1, unknown=0, checked=5, rate=4/5)


EXTRA = '请按优先级排序。'
QUEUE_CASES = ('plain', 'edit', 'restore', 'cancel', 'steer', 'extend')


def queue_draft(i):
    return f'第{i}组请帮我整理这段日志并指出'


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--queue', action='store_true')
    parser.add_argument('--client-only', action='store_true', help='run queue checks without host receipts')
    parser.add_argument('--overlap', action='store_true', help='client-only multi-page, disconnect and expiry checks')
    args = parser.parse_args()
    args.client_only = args.client_only or args.overlap
    args.queue = args.queue or args.client_only
    launcher = Path(shutil.which('dsh.cmd' if os.name == 'nt' else 'dsh'))
    version = json.loads((ROOT / 'package.json').read_text())['version']
    with tempfile.TemporaryDirectory(prefix='quill-events-', ignore_cleanup_errors=True) as td, \
            ThreadingHTTPServer(('127.0.0.1', 0), Model) as server, ExitStack() as cleanup, sync_playwright() as pw:
        root = Path(td).resolve()
        server.fail = False
        server.receipts = {}
        server.calls = 0
        server.delay = 0.2
        Thread(target=server.serve_forever, daemon=True).start()
        cleanup.callback(server.shutdown)
        env = {k: v for k, v in os.environ.items() if not re.search('DSH_|DEEPSEEK|API_KEY|AUTH_TOKEN', k, re.I)}
        env.update(QUILL_TEST_RECEIPT_URL=f'http://127.0.0.1:{server.server_port}/receipt',
                   DSH_HOME=str(root), DEEPSEEK_API_KEY='test-only-not-a-key',
                   DEEPSEEK_BASE_URL=f'http://127.0.0.1:{server.server_port}/anthropic')
        if args.queue:
            server.gate = Event()
            server.gate.set()
        if args.client_only:
            env.pop('QUILL_TEST_RECEIPT_URL', None)
            env.pop('QUILL_TEST_FIXTURES', None)
        elif args.queue:
            fixtures = []
            for i, action in enumerate(QUEUE_CASES):
                before = queue_draft(i)
                applied = before + TAIL
                expected = {'edit': before, 'extend': applied + EXTRA}.get(action, applied)
                fixtures.append(dict(before=before, applied=applied, expected=expected))
            env['QUILL_TEST_FIXTURES'] = json.dumps(fixtures)
        install(launcher, root, env, instrument(root, args.client_only), version)
        browser = pw.chromium.launch(executable_path=CHROME or None)
        events = root / 'events.jsonl'

        def observed(kind):
            return [r for r in read_rows(events) if r['type'] == kind]

        def wait(kind, count):
            for _ in range(160):
                if len(observed(kind)) >= count:
                    return
                page.wait_for_timeout(100)
            raise AssertionError((kind, count, read_rows(events)[-4:]))

        def connect(url, log, sockets=None):
            p = browser.new_context(locale='zh-CN').new_page()
            if sockets:
                p.route_web_socket('**/*', sockets.route)
            p.route('**/composer-quill/predict', lambda route: mock_completion(route)
                    if route.request.post_data_json.get('mode') == 'compose'
                    else route.fulfill(json={'candidates':[]}))
            open_composer(p, url, log, version)
            p.wait_for_timeout(6000)
            return p

        with start_host(launcher, root, env, 'first') as (url, log):
            sockets = None
            if args.overlap:
                from verify_submission_overlap import SocketGate, verify_overlap
                sockets = SocketGate()
            page = connect(url, log, sockets)
            page.get_by_role('button', name=re.compile('^(新建会话|New session|New chat)$')).first.click()
            editor = page.locator(EDITOR + ':visible').first
            page.wait_for_timeout(1000)
            if args.queue:
                editor.fill('Initialize shared session')
                editor.press('Enter')
                wait('turn/end', 1)
                peer = connect(url, log)
                peer.get_by_text('Fixture reply.', exact=True).first.click(timeout=5500)
                if args.overlap:
                    verify_overlap(page, peer, server, observed, wait, sockets, events)
                else:
                    verify_queue(page, peer, server, observed, wait, events, args.client_only)
                return
            expected = ['第1组请帮我整理这段日志并指出',
                        '第2组请帮我整理这段日志并指出' + TAIL + '限三项。',
                        '第3组请帮我整理这段日志并指出' + TAIL]
            page.evaluate('items => { window.__expectedTestTexts = items }', expected)
            for i, action in enumerate(['clear', 'undo', 'edit', 'accept']):
                draft = f'第{i}组请帮我整理这段日志并指出'
                editor.fill(draft)
                page.locator('[data-composer-quill="proposal-preview"]:visible').wait_for(timeout=6000)
                editor.press('Tab')
                page.locator('[data-composer-quill="dock-undo"]:visible').wait_for(timeout=4000)
                assert editor.inner_text() == draft + TAIL
                if action == 'clear':
                    editor.fill('')
                    page.wait_for_timeout(500)
                    assert not observed('user/message')
                    continue
                if action == 'undo':
                    page.wait_for_timeout(200)
                    page.locator('[data-composer-quill=undo-action]').click()
                    assert editor.inner_text() == draft
                if action == 'edit':
                    editor.fill(draft + TAIL + '限三项。')
                editor.press('Enter')
                wait('turn/end', i)
                page.wait_for_timeout(500)
                assert observed('turn/end')[-1]['turn'] == i
            first_turns = observed('turn/end')[-1]['turns']
            assert len(first_turns) == 3 and server.calls >= 3
            assert all(row['reason'] == 'completed' for row in observed('turn/end'))
            dock_keys = page.evaluate('Array.from(window.__quillProbeKeys).sort()')
            assert 'input.draft' in dock_keys
            assert 'session.pendingSubmissions' in dock_keys
            first_ids = page.evaluate('Array.from(window.__quillPending)')
            text_matches = dict(page.evaluate('Array.from(window.__testTextMatches)'))
            rows = page.evaluate('window.__attribution.finish()')
            page.context.close()
        with start_host(launcher, root, env, 'restart') as (url, log):
            page = connect(url, log)
            page.get_by_text('Fixture reply.', exact=True).first.click(timeout=5000)
            page.wait_for_timeout(1000)
            editor = page.locator(EDITOR + ':visible').first
            server.delay = 5
            editor.fill('Synthetic cancel')
            editor.press('Enter')
            wait('turn/start', 4)
            page.get_by_role('button', name='停止生成').first.click(timeout=4000)
            wait('turn/end', 4)
            cancelled = observed('turn/end')[-1]
            assert cancelled['reason'] == 'aborted' and cancelled['turns'][:3] == first_turns
            page.wait_for_timeout(600)
            server.delay = 8
            editor.fill('Synthetic active')
            editor.press('Enter')
            wait('turn/start', 5)
            page.wait_for_timeout(400)
            editor.fill('Synthetic cancelled queue')
            page.get_by_role('button', name='排队发送').first.click(timeout=3000)
            remove = page.get_by_role('button', name='删除排队消息').first
            remove.wait_for(timeout=3000)
            page.wait_for_function('window.__quillPending.size >= 3', timeout=2500)
            queued = page.evaluate('Array.from(window.__quillPending)')
            remove.click(timeout=2500)
            remove.wait_for(state='hidden', timeout=2000)
            editor.fill('Synthetic queue')
            page.get_by_role('button', name='排队发送').first.click(timeout=3000)
            server.delay = 0.2
            wait('turn/end', 6)
            assert [e['reason'] for e in observed('turn/end')[-2:]] == ['completed', 'completed']
            page.wait_for_timeout(400)
            server.fail = True
            editor.fill('Synthetic fail')
            editor.press('Enter')
            wait('turn/end', 7)
            assert observed('turn/end')[-1]['reason'] == 'error'
            # Resend the same text explicitly. This is not the host's internal retry action.
            page.wait_for_timeout(450)
            server.fail = False
            editor.fill('Synthetic fail')
            editor.press('Enter')
            wait('turn/end', 8)
            page.wait_for_timeout(500)
            editor.fill('/compact')
            page.get_by_text('压缩以上对话内容', exact=True).first.click(timeout=3500)
            page.wait_for_timeout(500)
            if editor.inner_text().strip().startswith('/compact'):
                editor.press('Enter')
            wait('compaction/end', 1)
            before_peer = observed('turn/end')[-1]['turns']
            assert len(before_peer) == 8
            peer = page.context.new_page()
            peer.route('**/composer-quill/predict', lambda route: mock_completion(route)
                       if route.request.post_data_json.get('mode') == 'compose'
                       else route.fulfill(json={'candidates':[]}))
            open_composer(peer, url, log, version)
            peer.get_by_text('Fixture reply.', exact=True).first.click(timeout=5500)
            peer.wait_for_timeout(900)
            other = peer.locator(EDITOR + ':visible').first
            # Same text, same session, different pages. Only the second page submits.
            server.delay = 0
            draft = '请把两份报告的差异整理出来，并列出'
            for tab, field in [(page, editor), (peer, other)]:
                tab.bring_to_front()
                field.fill(draft)
                tab.locator('[data-composer-quill="proposal-preview"]:visible').wait_for(timeout=6000)
                field.press('Tab')
                tab.locator('[data-composer-quill="dock-undo"]:visible').wait_for(timeout=4000)
                assert field.inner_text() == draft + TAIL
            other.press('Enter')
            wait('turn/end', 9)
            assert observed('turn/end')[-1]['turns'][:8] == before_peer
            assert observed('turn/end')[-1]['reason'] == 'completed'
            assert [e['turn'] for e in observed('turn/start')] == list(range(1, 10))
            assert [e['turn'] for e in observed('turn/end')] == list(range(1, 10))
            messages = observed('user/message')
            users = [e for e in messages if e.get('source') == 'user' and e.get('op') == 'append']
            assert len(users) == 9 and all(e['rpc'] for e in users)
            assert len(messages) > len(users)
            # Replay duplicates and a synthetic internal retry. This is a proposed
            # filter for one known session, not a production attribution rule.
            replay = messages + messages[::-1] + [dict(users[-1], source='retry', seq=-1)]
            unique = {e['seq'] for e in replay if e.get('op') == 'append' and e.get('source') == 'user'}
            assert len(unique) == 9 and -1 not in unique
            for start, user, end in zip(observed('turn/start'), users, observed('turn/end')):
                assert start['seq'] < user['seq'] < end['seq']
            peer.wait_for_timeout(500)
            owner_rows = page.evaluate('window.__attribution.finish()')
            peer_rows = peer.evaluate('window.__attribution.finish()')
            assert len(owner_rows) == len(peer_rows) == 1
            assert 'request' not in owner_rows[0]
            assert peer_rows[0].get('request') == server.receipts[users[-1]['seq']]['request']
            rows.extend(owner_rows + peer_rows)
            assert len(server.receipts) == 9
            ids = [server.receipts[x['seq']]['request'] for x in users]
            assert len(set(ids)) == 9
            assert [text_matches[key] for key in ids[:3]] == [0, 1, 2], 'pending text mismatch'
            assert [row.get('request') for row in rows[:4]] == [None, None, ids[1], ids[2]]
            assert [row.get('edited') for row in rows[:4]] == [None, None, True, False]
            cancelled_queue = [key for key in queued if key not in ids]
            assert len(cancelled_queue) == 1, 'removed queue must have an echo without a write'
            print('Removed queue, pending only:', len(cancelled_queue))

            def matched(values):
                return [i for i, value in enumerate(ids, 1) if value in values]

            matches = [matched(first_ids),
                       matched(page.evaluate('Array.from(window.__quillPending.keys())')),
                       matched(peer.evaluate('Array.from(window.__quillPending.keys())'))]
            print('Pending matches by window:', matches)
            assert matches == [[1, 2, 3], [4, 5, 6, 7, 8], [9]], 'submission attribution ambiguous'
            result = summarize(rows, list(server.receipts.values()))
            print('Attribution:', result)
            assert result['unchanged'] == 2 and result['edited'] == result['undone'] == 1
            assert result['unknown'] == 2 and result['reasons'].get('cleared', 0) >= 1
            print('A6/A7:', json.dumps({
                'ends': [e['reason'] for e in observed('turn/end')],
                'user_appends': len(users), 'rpc_present': sum(e['rpc'] for e in users),
                'other_sources': sorted({e.get('source') for e in messages if e not in users}),
                'retained_after_restart': len(first_turns), 'retained_after_compaction': len(before_peer),
                'session_sample': users[0]['sample'], 'session_sampleThread': users[0]['sampleThread']
            }, sort_keys=True))
        browser.close()


if __name__ == '__main__':
    main()
