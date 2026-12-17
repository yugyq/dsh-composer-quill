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
