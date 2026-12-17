// node --expose-gc dev/probes/submission-soak.mjs [batches] [yieldEvery]
// 64 acceptances per batch, with a single editor across all batches.
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { observeDraft, summarize } from './submission.mjs'

const batches = Number(process.argv[2] ?? 200000)
const yieldEvery = Number(process.argv[3] ?? 32)
assert.ok(global.gc && Number.isInteger(batches) && batches >= 100 && batches <= 1e6)
assert.ok(Number.isInteger(yieldEvery) && yieldEvery >= 0)
const editor = observeDraft()
function batch(n) {
  const receipts = []
  for (let i = 0; i < 64; i++) {
    const seq = n * 64 + i + 1
    const request = 'r' + seq
    const session = 's' + (i % 4)
    const text = '继续 ' + seq
    editor.render(session)
    editor.accept(session, request, text)
    editor.submit(text)
    editor.render(session, [{ requestId: request, text }])
    if (i % 8) receipts.push({ session, request, seq, source: 'user', op: 'append' })
  }
  const result = summarize(editor.finish(), receipts.reverse())
  assert.equal(result.unchanged, 56)
  assert.equal(result.unknown, 8)
}
for (let n = 0; n < 200; n++) batch(n)
await setImmediate()
const start = performance.now()
for (let n = 0; n <= batches; n++) {
  if (n) batch(n + 200)
  if (yieldEvery && n % yieldEvery === 0) await setImmediate()
  if (n % Math.ceil(batches / 10) === 0 || n === batches) {
    global.gc()
    const { heapUsed, rss } = process.memoryUsage()
    console.log(JSON.stringify({ batches: n, yieldEvery, ms: Math.round(performance.now() - start), heapUsed, rss }))
  }
}
