import test from 'node:test'
import assert from 'node:assert/strict'
import { localRetention } from './local-retention.mjs'

const unknown = { confirmed: false, kept: null }
function setup() {
  let clock = 0
  let notify
  let change
  const probe = localRetention(30000, () => clock)
  const dispose = probe.bind({ sessionId: 's', eventSource: {
    subscribe(fn) { notify = fn; return () => { notify = null } },
    getSnapshot() { return { change } },
  } })
  probe.accept('s', 'A', 'AB')
  probe.submit()
  return {
    probe,
    dispose() { dispose(); assert.equal(notify, null) },
    advance(n) { clock += n },
    link(session = 's', request = 'r') { probe.link([{ session, request }]) },
    emit({ kind = 'append', source = 'user', request = 'r', text = 'AB', seq = 1 } = {}) {
      const data = { source: { kind: source, rpcId: request }, content: [{ type: 'text', text }] }
      change = { kind, entries: [{ type: 'event', event: { type: 'user/message', data, seq } }] }
      notify()
    },
  }
}

test('join one live write with one local echo in either order, then forget', () => {
  for (const early of [true, false]) {
    for (const [text, kept] of [['AB!', true], ['A', false], ['XB', null]]) {
      const t = setup()
      if (early) t.emit({ text })
      t.link()
      if (!early) t.emit({ text })
      assert.equal(t.probe.ready(), true)
      assert.deepEqual(t.probe.finish(), { confirmed: true, kept })
      assert.deepEqual(t.probe.finish(), unknown)
      t.dispose()
    }
  }
})

test('no receipt, wrong session, competing writes and lost continuity stay unknown', () => {
  for (const run of [
    t => t.link(),
    t => t.emit(),
    t => { t.link('peer'); t.emit() },
    t => { t.emit({ request: 'other' }); t.link() },
    t => { t.link(); t.emit({ request: 'other' }) },
    t => { t.link(); t.emit(); t.emit({ seq: 2 }) },
    t => { t.link(); t.emit({ kind: 'replace' }); t.emit() },
    t => { t.link(); t.emit({ kind: 'prepend' }) },
    t => { t.link(); t.emit({ source: 'retry' }) },
    t => { t.link(); t.emit({ source: 'runtime-context' }) },
    t => { t.link(); t.emit(); t.probe.clear() },
    t => { t.link(); t.emit(); t.dispose() },
    t => { t.link(); t.advance(30000); t.emit() },
    t => { t.emit(); t.advance(-1); t.link() },
    t => { t.link(); t.emit(); t.advance(30001) },
  ]) {
    const t = setup()
    run(t)
    const ready = t.probe.ready()
    assert.deepEqual(t.probe.finish(), unknown)
    assert.equal(ready, false)
  }
})

test('missing or released bindings cannot start an observation', () => {
  const probe = localRetention()
  probe.bind(undefined)
  probe.accept('s', 'A', 'AB')
  probe.submit()
  probe.link([{session: 's', request: 'r'}])
  assert.deepEqual(probe.finish(), unknown)
  const t = setup()
  t.dispose()
  t.probe.accept('s', 'A', 'AB')
  t.probe.submit()
  t.link()
  assert.deepEqual(t.probe.finish(), unknown)
})

test('later independent writes cannot erase a matched local submission', () => {
  for (const early of [true, false]) {
    const t = setup()
    if (early) t.emit()
    t.link()
    if (!early) t.emit()
    t.emit({ request: 'peer', seq: 2, text: 'A' })
    assert.deepEqual(t.probe.finish(), { confirmed: true, kept: true })
  }
})

test('overlapping request or sequence still invalidates the match', () => {
  for (const next of [{ request: 'peer', seq: 1 }, { seq: 2 }, { request: 'peer', seq: 0 }]) {
    const t = setup()
    t.link()
    t.emit()
    t.emit(next)
    assert.deepEqual(t.probe.finish(), unknown)
  }
})
