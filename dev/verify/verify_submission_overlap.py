"""Invoked via verify_session_events.py --overlap in its isolated mock Web host."""
from verify_installed import EDITOR, TAIL

UNKNOWN = dict(confirmed=False, kept=None)
KEPT = dict(confirmed=True, kept=True)
REMOVED = dict(confirmed=True, kept=False)


class SocketGate:
    """Only page A is routed. Do not inspect or retain message frames."""
    def __init__(self):
        self.connections = []
        self.blocked = False

    def route(self, ws):
        if self.blocked:
            ws.close(code=1001)
        else:
            self.connections.append((ws, ws.connect_to_server()))

    def disconnect(self):
        self.blocked = True
        for client, upstream in self.connections:
            client.close(code=1001)
            upstream.close(code=1001)
        self.connections.clear()


def verify_overlap(page, peer, server, observed, wait, sockets, events):
    drafts = []

    def field(tab):
        return tab.locator(EDITOR + ':visible').first

    def accept(tab, case):
        tab.bring_to_front()
        tab.wait_for_function('!!window.__localCheck', timeout=6000)
        draft = f'第{case}组请帮我整理这段日志并指出'
        drafts.append(draft)
        editor = field(tab)
        editor.fill(draft)
        tab.locator('[data-composer-quill="proposal-preview"]:visible').wait_for(timeout=6000)
        editor.press('Tab')
        tab.locator('[data-composer-quill="dock-undo"]:visible').wait_for(timeout=4000)
        assert editor.inner_text() == draft + TAIL
        return draft

    def finish(tab):
        return tab.evaluate('window.__localCheck.finish()')

    def start(tab):
        tab.bring_to_front()
        field(tab).press('Enter')

    def writes():
        return len([e for e in observed('user/message') if e['source'] == 'user' and e['op'] == 'append'])

    def settle(count):
        wait('turn/end', count)
        assert writes() == count and all(e['reason'] == 'completed' for e in observed('turn/end'))
        page.wait_for_timeout(600)

    def queue(tab, draft, edit=False):
        tab.bring_to_front()
        button = tab.get_by_role('button', name='排队发送', exact=True)
        button.wait_for(timeout=4000)
        assert field(tab).inner_text() == draft + TAIL
        before = tab.evaluate('window.__quillPending.size')
        button.click(timeout=3000)
        remove = tab.get_by_role('button', name='删除排队消息', exact=True)
        remove.wait_for(timeout=3000)
        tab.wait_for_function('n => window.__quillPending.size > n', arg=before, timeout=3000)
        if edit:
            remove.evaluate("b => b.closest('li').setAttribute('data-test-item','overlap')")
            item = tab.locator('li[data-test-item=overlap]')
            item.get_by_role('button').first.click(timeout=2500)
            item.locator('textarea').fill(draft, timeout=2000)
            item.get_by_role('button').first.click(timeout=2000)
            remove.wait_for(timeout=2500)

    print('Same text, only B sends')
    accept(page, 1)
    accept(peer, 1)
    start(peer)
    settle(2)
    peer.wait_for_function('window.__localCheck.ready()', timeout=3500)
    a, b = finish(page), finish(peer)
    print('Only B, A/B', a, b)
    assert a == UNKNOWN and b == KEPT

    print('Both send, B removes tail while A is in flight')
    accept(page, 2)
    draft = accept(peer, 2)
    server.gate.clear()
    try:
        start(page)
        wait('turn/start', 3)
        queue(peer, draft, edit=True)
        page.wait_for_function('window.__localCheck.ready()', timeout=3000)
        assert not peer.evaluate('window.__localCheck.ready()')
    finally:
        server.gate.set()
    settle(4)
    a, b = finish(page), finish(peer)
    print('Overlap A/B', a, b)
    assert a == KEPT and b == REMOVED

    print('Disconnect A while queued, host writes during absence')
    draft = accept(page, 3)
    server.gate.clear()
    try:
        field(peer).fill('Synthetic hold for disconnect')
        start(peer)
        wait('turn/start', 5)
        queue(page, draft)
        assert sockets.connections
        page.context.set_offline(True)
        page.wait_for_function('!navigator.onLine', timeout=3000)
        sockets.disconnect()
        server.gate.set()
        settle(6)
    finally:
        server.gate.set()
        sockets.blocked = False
        page.context.set_offline(False)
    page.wait_for_function('navigator.onLine && !!window.__localCheck', timeout=10000)
    for _ in range(100):
        if sockets.connections:
            break
        page.wait_for_timeout(100)
    assert sockets.connections, 'no new WebSocket'
    page.wait_for_timeout(1200)
    assert finish(page) == UNKNOWN
    print('Fresh send after reconnect')
    accept(page, 4)
    start(page)
    settle(7)
    assert finish(page) == KEPT

    print('Delay queued write beyond 30-second retention window')
    draft = accept(page, 5)
    server.gate.clear()
    try:
        field(peer).fill('Synthetic hold for expiry')
        start(peer)
        wait('turn/start', 8)
        queue(page, draft)
        page.wait_for_timeout(31000)
        assert writes() == 8
    finally:
        server.gate.set()
    settle(9)
    assert finish(page) == UNKNOWN
    trace = events.read_text(encoding='utf-8')
    assert all(marker not in trace for marker in [TAIL, *drafts])
    assert not server.receipts
    print('PASS overlap, reconnect, expiry. User writes:', writes())
