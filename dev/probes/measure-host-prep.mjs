// Offline, no model or profile needed. Run with node --expose-gc dev/probes/measure-host-prep.mjs
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

if (!global.gc) throw new Error('Run with --expose-gc')
const state = mkdtempSync(join(tmpdir(), 'quill-prep-'))
process.on('exit', () => rmSync(state, { recursive: true, force: true }))
process.env.DSH_COMPOSER_QUILL_STATE_DIR = state
process.env.DSH_COMPOSER_QUILL_NO_CACHE = '1'
const { __test: host } = await import('../../index.js')
const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
function measure(label, run) {
  for (let i = 0; i < 5; i++) run()
  const times = [], growth = []
  for (let i = 0; i < 15; i++) {
    global.gc()
    const before = process.memoryUsage().heapUsed
    const start = performance.now()
    const result = run()
    times.push(performance.now() - start)
    growth.push(process.memoryUsage().heapUsed - before)
    assert.ok(result)
  }
  // This delta includes short-lived objects and may be affected by GC.
  console.log(label, 'median ms', median(times).toFixed(3), 'median heap delta KiB', Math.round(median(growth) / 1024))
}

const events = Array.from({ length: 20000 }, (_, i) => ({
  type: i % 2 ? 'assistant/message' : 'user/message',
  data: { content: [{ type: 'text', text: '请看这条消息 😀 ' + i }] },
}))
const draft = '中文😀abc'.repeat(16000)
const pasted = [{ type: 'user/message', data: { content: draft } }]
measure('96k code points: style', () => host.styleProfile(pasted))
measure('20k events: digest + style', () => [host.sessionDigest(events), host.styleProfile(events)])
measure('96k code points: draft tail', () => host.tailOfDraft(draft))
measure('96k code points: message shortening', () => host.shorten(draft, 600))

const session = {
  id: 'perf-local',
  snapshotEvents: () => events,
  requestHeader: () => ({ config: { provider: 'local', model: 'stub' } }),
}
let calls = 0, started = 0
const preparation = []
const ctx = {
  agents: { get: () => ({ session }) },
  get: () => undefined,
  llm: {
    async *stream() {
      preparation.push(performance.now() - started)
      calls++
      yield { type: 'text-delta', text: '，顺便说下是哪个接口超时。' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  },
}
const predict = epoch => host.predict(ctx, {
  sessionId: session.id, draft: '帮我整理构建日志', mode: 'compose', locale: 'zh-CN', epoch,
}, new AbortController().signal)

for (let i = 0; i < 20; i++) {
  started = performance.now()
  assert.ok((await predict(i)).text)
}
assert.equal(calls, 20)
console.log('20k events: predict to model entry, median ms', median(preparation.slice(5)).toFixed(3))
calls = 0
const results = await Promise.all(Array.from({ length: 100 }, () => predict(20)))
assert.ok(results.every(({ text }) => text && text === results[0].text))
assert.equal((await predict(20)).text, results[0].text)
assert.equal(calls, 1)
console.log('100 overlapping predictions and one retry, model calls:', calls)

// Keep the producer pending throughout. Sampling only after it settles hides
// retention of cancelled callers during a long-running prediction.
const { createRequestPool } = await import('../../host/requests.js')
const pool = createRequestPool({ timeoutMs: 60000, cancelWhenEmpty: false })
let complete
const keeper = pool('pending', new AbortController().signal, () => new Promise(resolve => { complete = resolve }))
const reason = new Error('left')
for (let count = 0; count <= 10000; count++) {
  if (count % 5000 === 0) {
    await new Promise(resolve => setImmediate(resolve))
    global.gc()
    console.log('cancelled waiters', count, 'heap KiB', Math.round(process.memoryUsage().heapUsed / 1024))
  }
  if (count === 10000) break
  const caller = new AbortController()
  const waiting = pool('pending', caller.signal, () => assert.fail('unexpected producer'))
  caller.abort(reason)
  await assert.rejects(waiting, error => error === reason)
}
complete('done')
assert.deepEqual(await keeper, { shared: false, result: 'done' })
