import assert from 'node:assert/strict'
import test from 'node:test'
import { observeDraft, summarize } from './submission.mjs'

const text = 'synthetic private draft'
const pending = { requestId: 'rpc-private', text }
const receipt = { session: 'a', request: pending.requestId, seq: 8, source: 'user', op: 'append' }

function begin() {
  const editor = observeDraft()
  editor.render('a')
  editor.accept('a', 'offer', text)
  return editor
}

function check(editor, expected, receipts = [receipt]) {
  const rows = editor.finish()
  const counts = summarize(rows, receipts)
  assert.equal(JSON.stringify(rows).includes(text), false)
  assert.equal(JSON.stringify(counts).includes(pending.requestId), false)
  assert.deepEqual(counts, summarize(rows.toReversed(), receipts.toReversed()))
  const total = counts.unchanged + counts.edited + counts.undone + counts.unknown
  assert.equal(total, rows.length)
  assert.equal(counts[expected], rows.length)
  assert.ok(total > 0)
}

function send(editor, message = text) {
  editor.submit(message)
  editor.render('a', [], '') // the composer may clear before the echo
  editor.render('a', [{ ...pending, text: message }])
}

test('positive controls, repeated echo and duplicate receipt', () => {
  const e = begin()
  send(e)
  e.render('a', [pending])
  check(e, 'unchanged', [receipt, receipt])
  const edited = begin()
  send(edited, text + '!')
  check(edited, 'edited')
})

test('explicit undo does not become a submission', () => {
  const e = begin()
  e.undo('a', 'offer')
  send(e)
  check(e, 'undone')
})

for (const [name, action] of Object.entries({
  clear: e => e.render('a', [], ''),
  disconnect: e => e.reset('offline'),
  remount: e => e.reset('pagehide'),
  branch: e => { e.render('fork'); e.render('a') },
  repeat: e => e.accept('a', 'second', text),
  duplicateSubmit: e => e.submit(text),
  missingKey: e => e.render('a', [pending]),
})) {
  test(name + ' cannot inherit a later submission', () => {
    const e = begin()
    action(e)
    send(e)
    check(e, 'unknown')
  })
}

test('missing or competing pending records cannot be guessed from text', () => {
  for (const list of [[], [pending, { ...pending, requestId: 'other' }], [{ ...pending, text: 'other' }]]) {
    const e = begin()
    e.submit(text)
    e.render('a', list)
    check(e, 'unknown')
  }
})

for (const [name, receipts] of Object.entries({
  cancelledQueue: [],
  otherSession: [{ ...receipt, session: 'fork' }],
  retry: [{ ...receipt, source: 'retry' }],
  injected: [{ ...receipt, source: 'runtime-context' }],
  replacement: [{ ...receipt, op: 'replace' }],
  otherRequest: [{ ...receipt, request: 'peer' }],
  collision: [receipt, { ...receipt, seq: 42 }],
})) {
  test(name + ' cannot confirm a write', () => {
    const e = begin()
    send(e)
    check(e, 'unknown', receipts)
  })
}

test('concurrent pages with identical drafts require distinct receipts', () => {
  const a = begin()
  const b = begin()
  send(a)
  send(b)
  const rows = a.finish().concat(b.finish())
  assert.equal(summarize(rows, [receipt]).unknown, 2)
  rows[1].request = 'peer'
  assert.equal(summarize(rows, [receipt]).unchanged, 1)
  assert.equal(summarize(rows, [receipt, { ...receipt, request: 'peer', seq: 9 }]).unchanged, 2)
})

test('a clear followed by a new acceptance starts a separate draft', () => {
  const e = begin()
  e.render('a', [], '')
  e.accept('a', 'second', text)
  send(e)
  const result = summarize(e.finish(), [receipt])
  assert.equal(result.unchanged, 1)
  assert.deepEqual(result.reasons, { cleared: 1 })
})

test('late pending records cannot attach after editing resumes', () => {
  const e = begin()
  e.submit(text)
  e.input(false)
  e.render('a', [pending])
  check(e, 'unknown')
})

test('elapsed observation window discards the draft', async () => {
  const e = observeDraft(1)
  e.render('a')
  e.accept('a', 'offer', text)
  await new Promise(resolve => setTimeout(resolve, 15))
  send(e)
  assert.deepEqual(summarize(e.finish(), [receipt]).reasons, { expired: 1 })
})

test('ordinary user and system events never create an acceptance', () => {
  const e = observeDraft()
  e.render('a', [pending])
  e.submit(text)
  assert.deepEqual(e.finish(), [])
})

test('two sessions may reuse a request identifier', () => {
  const e = begin()
  send(e)
  const row = e.finish()[0]
  const fork = { ...row, session: 'fork' }
  const result = summarize([row, fork], [receipt])
  assert.equal(result.unknown, 1)
  assert.equal(result.unchanged, 1)
})

test('native undo requires a matching before and after draft', () => {
  const e = observeDraft()
  e.render('a')
  e.accept('a', 'one', text, 'original')
  e.nativeUndo(text)
  e.render('a', [], 'original')
  check(e, 'undone')
})

test('Ctrl+Z alone or undo of a later edit is not proof of reversal', () => {
  for (const next of [text, 'another edit']) {
    const e = observeDraft()
    e.render('a')
    e.accept('a', 'one', text, 'original')
    e.nativeUndo(text)
    e.render('a', [], next)
    send(e)
    check(e, 'unknown')
  }
})

test('unchanged attachment set and matching echo count allow text comparison', () => {
  const e = observeDraft()
  e.render('a', [], '', ['pic'])
  e.accept('a', 'one', text)
  e.submit(text)
  e.render('a', [{ ...pending, attachments: [{}] }], '', [])
  check(e, 'unchanged')
})

test('attachment change or missing attachment in echo stays unknown', () => {
  for (const files of [['pic'], ['different'], []]) {
    const e = observeDraft()
    e.render('a', [], '', ['pic'])
    e.accept('a', 'one', text)
    e.render('a', [], text, files)
    e.submit(text)
    e.render('a', [{ ...pending, attachments: files[0] === 'pic' ? [] : [{}] }])
    check(e, 'unknown')
  }
})

test('reconnection starts a clean observation after a missed submission', () => {
  const e = begin()
  e.submit(text)
  e.reset('offline')
  e.render('a', [{ ...pending, requestId: 'stale' }])
  e.accept('a', 'new', text)
  send(e)
  const result = summarize(e.finish(), [receipt, { ...receipt, request: 'stale', seq: 9 }])
  assert.equal(result.unchanged, 1)
  assert.deepEqual(result.reasons, { offline: 1 })
})

test('oversized text is not retained or attributed', () => {
  const e = observeDraft()
  e.render('a')
  e.accept('a', 'one', text.repeat(1024))
  send(e)
  check(e, 'unknown')
})

test('bounded batches reject overflow instead of truncating the denominator', () => {
  const e = observeDraft()
  e.render('a')
  for (let i = 0; i < 65; i++) {
    e.accept('a', String(i), text)
    e.reset('offline')
  }
  assert.throws(() => e.finish(), /incomplete observation batch/)
  const busy = observeDraft()
  for (let i = 0; i < 129; i++) busy.render('a', [{ requestId: String(i) }])
  assert.throws(() => busy.finish(), /incomplete observation batch/)
})

test('same-session echo replay across batches cannot inherit a new acceptance', () => {
  const e = observeDraft()
  e.render('a', [pending])
  e.finish()
  e.accept('a', 'another', text)
  send(e)
  check(e, 'unknown')
})

test('a request seen on another session does not suppress a legitimate echo', () => {
  const e = observeDraft()
  e.render('fork', [pending])
  e.render('a')
  e.accept('a', 'offer', text)
  send(e)
  check(e, 'unchanged')
})

test('two request IDs cannot own the same session sequence, even in reverse order', () => {
  const e = begin()
  send(e)
  check(e, 'unknown', [receipt, { ...receipt, request: 'peer' }])
})

test('delayed timer cannot admit an expired action before its callback runs', () => {
  for (const when of ['before-submit', 'before-echo']) {
    let clock = 0
    const e = observeDraft(30000, () => clock)
    e.render('a')
    e.accept('a', 'offer', text)
    if (when === 'before-submit') clock = 30001
    e.submit(text)
    clock = 30001
    e.render('a', [pending])
    assert.deepEqual(summarize(e.finish(), [receipt]).reasons, { expired: 1 })
  }
})
