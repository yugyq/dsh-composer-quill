import assert from 'node:assert/strict'
import test from 'node:test'
import { retainedAppend } from './retention.mjs'
import { layers } from './submission.mjs'

const row = { session: 'private-session', request: 'private-request', edited: false, fixture: 0 }
const receipt = { ...row, op: 'append', source: 'user', seq: 1, kept: true, caseId: 0 }
const text = value => [{ type: 'text', text: value }]
const report = (...receipts) => layers([row], receipts, { shown: 1 })

test('literal append survives extra typing and exact restoration, not deletion or partial edits', () => {
  const check = value => retainedAppend('请', '请整理📝', text(value))
  assert.equal(check('请整理📝'), true)
  assert.equal(check('请先整理📝并排序'), true)
  assert.equal(check('请整理'), false)
  assert.equal(check('请'), false)
  assert.equal(check('只整理📝'), null)
  assert.equal(retainedAppend('Check', 'Check logs', text('Check logs again')), true)
})

test('unsupported comparisons stay unknown', () => {
  for (const content of [null, [], [...text('ab'), ...text('c')], [{ type: 'file' }]]) {
    assert.equal(retainedAppend('a', 'ab', content), null)
  }
  for (const [before, applied] of [['a', 'a'], ['a', 'a '], ['a', 'rewrite'], ['ab', 'abb']]) {
    assert.equal(retainedAppend(before, applied, text(applied)), null)
  }
})

test('show, submit and inspect use distinct denominators and count undo once', () => {
  const rows = [row, { reason: 'native-undo' }, { reason: 'missing-submit' }]
  const r = layers(rows, [receipt, receipt], { shown: 5, unknown: 1 })
  assert.deepEqual(r.acceptance, { shown: 5, accepted: 3, unknown: 1, rate: 0.6 })
  assert.deepEqual(r.submission, { accepted: 3, confirmed: 1, undone: 1, unknown: 1, confirmedShare: 1/3 })
  assert.deepEqual(r.retention, { kept: 1, absent: 0, checked: 1, unknown: 0, rate: 1 })
})

test('undefined denominators produce null, impossible counts fail', () => {
  for (const shown of [0, 3]) {
    const r = layers([], [], { shown, unknown: shown })
    assert.equal(r.acceptance.rate, null)
    assert.equal(r.submission.confirmedShare, null)
    assert.equal(r.retention.rate, null)
  }
  for (const shown of [0, -1, 1.5, NaN]) assert.throws(() => layers([row], [], { shown }), RangeError)
  assert.throws(() => layers([row], [], { shown: 1, unknown: 1 }), RangeError)
})

test('unconfirmed requests never enter retention', () => {
  for (const receipts of [[], [{ ...receipt, source: 'retry' }], [{ ...receipt, session: 'other' }],
    [receipt, { ...receipt, seq: 2 }], [receipt, { ...receipt, request: 'other' }]]) {
    const r = report(...receipts)
    assert.equal(r.submission.unknown, 1)
    assert.equal(r.retention.checked + r.retention.unknown, 0)
  }
  assert.equal(layers([row, row], [receipt], { shown: 2 }).submission.unknown, 2)
})

test('missing, mismatched or conflicting retention evidence preserves confirmed write only', () => {
  const removed = { ...receipt, kept: false }
  assert.equal(report(removed).retention.absent, 1)
  for (const receipts of [[{ ...receipt, kept: null }], [{ ...receipt, caseId: 1 }],
    [receipt, removed, receipt], [removed, receipt], [receipt, { ...receipt, caseId: 1 }]]) {
    const r = report(...receipts)
    assert.equal(r.submission.confirmed, 1)
    assert.equal(r.retention.unknown, 1)
    assert.equal(r.retention.rate, null)
  }
})

test('summary does not echo text, request IDs, session IDs or arbitrary reason values', () => {
  const r = layers([row, { reason: 'private-reason' }], [{ ...receipt, text: 'private-text' }], { shown: 2 })
  assert.ok(!JSON.stringify(r).includes('private'))
})

test('missing retention evidence does not dilute the rate among inspected writes', () => {
  const rows = [row, { ...row, request: 'second', fixture: 1, edited: true }]
  const receipts = [receipt, { ...receipt, request: 'second', seq: 2, caseId: 1, kept: null }]
  const r = layers(rows, receipts, { shown: 2 })
  assert.equal(r.submission.confirmed, 2)
  assert.deepEqual(r.retention, { kept: 1, absent: 0, checked: 1, unknown: 1, rate: 1 })
})
