// node --expose-gc dev/probes/submission-stress.mjs [cycles] [seed]
// Every cycle covers every stratum once. These weights are not user traffic.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { observeDraft, summarize } from './submission.mjs'

const cycles = Number(process.argv[2] ?? 50000)
const seed = Number(process.argv[3] ?? 359)
assert.ok(global.gc && Number.isSafeInteger(cycles) && cycles >= 100 && cycles <= 1e6)
assert.ok(Number.isInteger(seed) && seed > 0 && seed <= 0xffffffff)
let state = seed
function random() {
  state ^= state << 13
  state ^= state >>> 17
  state ^= state << 5
  return state >>> 0
}

// Labels come from the sender's script, not from the observed callback sequence.
// "lost" means the sender wrote the message but evidence was withheld on purpose.
const strata = {
  complete: ['plain', 'edit', 'file', 'duplicate', 'reuse-in-other-session'],
  lost: ['no-echo', 'late-receipt', 'disconnect', 'expired', 'missing-intent'],
  negative: ['clear', 'undo', 'queue-cancel', 'fork', 'retry', 'context', 'other-window',
    'conflicting-write', 'replayed-echo', 'sequence-collision'],
}
const names = Object.values(strata).flat()
const hits = {}
let now = 0
const editor = observeDraft(30_000, () => now)
const totals = { identified: 0, missed: 0, wrong: 0, withheld: 0, unsafe: 0, falsePositive: 0, negative: 0 }
const written = n => n.edited + n.unchanged

function trial(name, i) {
  const session = 's' + (random() % 5)
  const request = 'r-' + i
  const text = ['继续', 'Check logs', '仅分析，不执行', '📎 先列出区别'][random() % 4]
  const edited = name === 'edit'
  const sent = edited ? text + '。' : text
  const files = name === 'file' ? ['fixture'] : []
  const echo = { requestId: request, text: sent, attachments: files }
  const write = { session, request, source: 'user', op: 'append', seq: i + 1 }
  const receipts = [write]
  now += random() % 80
  if (name === 'replayed-echo' || name === 'reuse-in-other-session') {
    // The old echo was visible before the observed acceptance. The old write
    // arrives only in this batch. No new write for a same-session replay.
    editor.render(name === 'replayed-echo' ? session : 'another', [echo])
    editor.finish()
  }
  editor.render(session, [], text, files)
  if (name === 'reuse-in-other-session') {
    editor.render('another', [echo])
    editor.render(session, [], text, files)
  }
  editor.accept(session, 'offer-' + i, text, 'before')
  if (name === 'clear') editor.input(true)
  if (name === 'undo') editor.undo(session, 'offer-' + i)
  if (name === 'disconnect') editor.reset('offline')
  if (name === 'expired') now += 30001 // no timer callbacks during suspension
  if (name !== 'missing-intent') editor.submit(sent)
  if (random() % 2) editor.render(session, [], '')
  if (name !== 'no-echo') editor.render(session, [echo], '')
  switch (name) {
    case 'duplicate': editor.render(session, [echo]); receipts.push({ ...write }); break
    case 'queue-cancel':
    case 'late-receipt': receipts.length = 0; break
    case 'fork': write.session = 'fork'; break
    case 'retry': write.source = 'retry'; break
    case 'context': write.source = 'runtime-context'; break
    case 'other-window': write.request = 'peer'; break
    case 'conflicting-write': receipts.push({ ...write, seq: i + 2 }); break
    case 'sequence-collision': receipts.push({ ...write, request: 'other' }); break
  }
  if (random() % 2) receipts.reverse()
  const rows = editor.finish()
  assert.equal(rows.length, 1)
  const result = summarize(rows, receipts)
  assert.equal(written(result) + result.unknown + result.undone, 1)
  let category
  if (strata.complete.includes(name)) {
    category = !written(result) ? 'missed' :
      result.edited === Number(edited) && rows[0].request === request ? 'identified' : 'wrong'
  } else if (strata.lost.includes(name)) {
    category = result.unknown ? 'withheld' : 'unsafe'
  } else {
    category = written(result) ? 'falsePositive' : 'negative'
  }
  if (i >= 0) {
    totals[category]++
    const bucket = hits[name] ??= {}
    bucket[category] = (bucket[category] ?? 0) + 1
  }
}

// A prior unseen write and a fresh write can produce the same trace. Only
// the simulated sender knows which submission succeeded. Report separately.
function indistinguishablePair() {
  const outcomes = {}
  for (const origin of ['current', 'previous']) {
    const e = observeDraft()
    e.render('s')
    e.accept('s', 'offer', '继续')
    e.submit('继续')
    e.render('s', [{ requestId: 'r', text: '继续' }])
    const result = summarize(e.finish(), [
      { session: 's', request: 'r', source: 'user', op: 'append', seq: 1 },
    ])
    outcomes[origin] = { expected: Number(origin === 'current'), confirmed: written(result) }
  }
  return outcomes
}

function cycle(offset) {
  for (let i = names.length - 1; i > 0; i--) {
    const j = random() % (i + 1)
    ;[names[i], names[j]] = [names[j], names[i]]
  }
  for (let i = 0; i < names.length; i++) trial(names[i], offset + i)
}

for (let i = 1; i <= 500; i++) cycle(-i * names.length)
const memory = []
function sample() {
  global.gc()
  const { heapUsed, rss } = process.memoryUsage()
  memory.push([heapUsed, rss])
}
sample()
const start = performance.now()
for (let i = 0; i < cycles; i++) {
  cycle(i * names.length)
  if ((i + 1) % Math.ceil(cycles / 10) === 0 || i + 1 === cycles) sample()
}
console.log(JSON.stringify({ node: process.version, seed, cycles, attempts: cycles * names.length,
  ms: Math.round(performance.now() - start), totals, hits, memory, indistinguishablePair: indistinguishablePair() }))
assert.equal(totals.identified, strata.complete.length * cycles)
assert.equal(totals.withheld, strata.lost.length * cycles)
assert.equal(totals.negative, strata.negative.length * cycles)
