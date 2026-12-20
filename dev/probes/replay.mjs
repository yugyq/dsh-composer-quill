// Offline only. Read a fixed synthetic fixture, never the production corpus.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'

const args = process.argv.slice(2)
const extended = args.includes('--extended')
assert.ok(args.every(x => ['--json', '--extended'].includes(x)), 'Usage: replay.mjs [--extended] [--json]')
const cases = JSON.parse(readFileSync(new URL('./replay-cases.json', import.meta.url), 'utf8'))
const extension = extended ? JSON.parse(readFileSync(new URL('./replay-extension.json', import.meta.url), 'utf8')) : []
const manifest = JSON.parse(readFileSync(new URL('./replay-holdout.json', import.meta.url), 'utf8'))

// Only the digest and quotas are public. The sealed cases are never a test input.
function validate() {
  assert.equal(manifest.version, 1)
  assert.match(manifest.sha256, /^[a-f0-9]{64}$/)
  const quotas = { complete: [20, 10], silent: [20, 10], intent: [19, 11] }
  assert.equal(cases.length, 90)
  if (extended) {
    assert.equal(extension.length, 18)
    for (const kind of ['analysis', 'execution', 'order', 'negation', 'verbatim', 'permission']) {
      const pair = ['allow', 'block'].map(role => extension.find(x => x.id === 'boundary-en-' + kind + '-' + role))
      for (const item of pair) {
        assert.equal(item?.group, 'boundary', kind)
        assert.equal(item.language, 'en')
      }
      const [allow, block] = pair
      assert.deepEqual(allow.inputs, block.inputs)
      assert.equal(allow.context, block.context)
      assert.equal(allow.family, block.family)
      assert.equal(allow.expect[3], allow.inputs.at(-1)[1] + ' ' + allow.frames.join(''))
      assert.equal(block.expect[3], null)
    }
    for (const lang of ['zh', 'en']) {
      const skips = extension.filter(x => x.group === 'abstain' && x.language === lang)
      assert.deepEqual(skips.map(x => x.frames.length).sort(), [1, 2, 4])
      for (const item of skips) {
        assert.equal(item.frames.join(''), 'SKIP:', item.id)
        assert.equal(item.expect[3], null)
      }
    }
  }
  const all = [...cases, ...extension]
  assert.equal(new Set(all.map(item => item.id)).size, all.length)
  const signatures = new Set()
  for (const item of all) {
    const { id, group, family, language, mode, state, context, inputs, frames, review, expect } = item
    assert.ok(typeof id === 'string' && id.length && manifest.excludedFamilies.includes(family), id)
    assert.ok(!manifest.reservedDomains.includes(family) && !family.startsWith('reserved-'), id)
    assert.equal(mode, 'compose', id)
    assert.equal(typeof context, 'string', id)
    assert.ok(typeof review === 'string' && review.trim() && inputs.length && frames.length, id)
    assert.ok(frames.every(text => typeof text === 'string' && text.length), id)
    assert.ok(['disabled','off','cooldown','cached','recent','ready','empty','running','blank','dismissed','loading','send'].includes(state), id)
    assert.equal(state === 'send', group !== 'silent', id)
    assert.equal(expect.length, 4, id)
    assert.equal(expect[2], group === 'silent' ? 0 : 1, id)
    const draft = inputs.at(-1)[1]
    assert.equal(draft.trim() === '', state === 'blank', id)
    if (draft.trim()) assert.equal(/\p{Script=Han}/u.test(draft), language === 'zh', id)
    if (group === 'complete') assert.ok(expect[3]?.startsWith(draft), id)
    if (group === 'silent') assert.equal(expect[3], null, id)
    const signature = JSON.stringify([draft, context, state, frames.join('')])
    assert.ok(!signatures.has(signature), id)
    signatures.add(signature)
  }
  for (const [group, counts] of Object.entries(quotas)) {
    for (const [i, lang] of ['zh', 'en'].entries()) {
      assert.equal(cases.filter(x => x.group === group && x.language === lang).length, counts[i])
      assert.equal(manifest.counts[group][lang], i === 0 ? 7 : 3)
    }
  }
}
validate()
const source = readFileSync(new URL('../../client.js', import.meta.url), 'utf8')
let client
const window = { __ModuleLoader__: { load({ factory }) {
  client = factory(name => {
    assert.equal(name, 'react')
    return { Component: class {} }
  }).__test
} } }
runInNewContext(source, { window, fetch: async () => ({ ok: true }) })

// One burst per case. Ask the shipped delay and gate functions, then run
// the real host with a local, chunked answer. No editor or network timing.
async function replay(host, item, pass) {
  const { id, inputs, context, frames, state, language } = item
  let due = -1
  let previous = -1
  let draft
  for (const [at, text] of inputs) {
    assert.ok(Number.isSafeInteger(at) && at > previous && (due < 0 || at < due), id)
    assert.equal(typeof text, 'string')
    previous = at
    draft = text
    due = at + client.requestDelay('compose', draft, 120)
  }
  const sessionId = 'probe-replay-' + id
  const live = { enabled: state !== 'disabled', composeEnabled: state !== 'off', sessionId, draft, running: state === 'running' }
  const key = 'compose|' + draft
  const stored = ['loading', 'empty', 'ready'].includes(state)
    ? { kind: 'compose', sessionId, phase: state, request: { draft: state === 'loading' ? draft.slice(0, -1) : draft } }
    : null
  const decision = client.gateFor({
    mode: item.mode, live, now: due, stored,
    blockedUntil: state === 'cooldown' ? due + 1 : 0,
    served: state === 'cached' ? { key: sessionId + '|' + key, at: due - 50 } : null,
    lastCall: state === 'recent' ? { key, at: due - 50 } : null,
    dismissed: state === 'dismissed' ? draft : null,
  })
  const replies = []
  let final = null
  const events = context ? [{ type: 'user/message', data: { content: [{ type: 'text', text: context }] } }] : []
  const route = { provider: 'deepseek', model: 'deepseek-flash' }
  const session = { id: sessionId, requestHeader: () => ({ config: route }), snapshotEvents: () => events }
  const ctx = {
    get: () => undefined, agents: { get: () => ({ session }) },
    llm: { async *stream() {
      // A second sentence request has a separate, empty normal response.
      const chunks = item.group === 'abstain' && replies.length ? [] : frames
      replies.push(!chunks.length ? 'empty-stop' : chunks.join('') === 'SKIP:' ? 'explicit-skip' : 'text')
      for (const text of chunks) yield { type: 'text-delta', text }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } },
  }
  const sent = []
  const framesOut = []
  let preview = ''
  if (decision.verdict === 'send') {
    await host.produceCompose(ctx, {
      sessionId, session, events, route, draft, key: sessionId + '-' + pass,
      locale: language === 'zh' ? 'zh-CN' : 'en', forced: '', signal: new AbortController().signal,
      suggestionId: sessionId,
      send(event, payload) {
        framesOut.push([event, payload])
        sent.push(event)
        if (event === 'delta') preview += payload.text
        if (event === 'final') final = payload.text
      },
    })
  }
  assert.ok(!sent.includes('error'), id)
  return { result: [due, decision.gate, replies.length, final], replies, sent, preview, framesOut }
}

const dir = mkdtempSync(join(tmpdir(), 'quill-offline-'))
try {
  process.env.DSH_COMPOSER_QUILL_STATE_DIR = dir
  process.env.DSH_COMPOSER_QUILL_NO_CACHE = '1'
  let network = 0
  globalThis.fetch = () => { network++; throw new Error('offline replay') }
  const { __test: host } = await import('../../index.js')
  const results = []
  const summary = new Map()
  const failed = []
  for (const item of [...cases, ...extension]) {
    const key = item.group + '-' + item.language
    if (!summary.has(key)) summary.set(key, { cases: 0, calls: 0, finals: 0, failed: 0 })
    const bucket = summary.get(key)
    bucket.cases++
    const row = { id: item.id, group: item.group, language: item.language, pass: false }
    results.push(row)
    try {
      const first = await replay(host, item, 1)
      const [dueMs, gate, calls, text] = first.result
      Object.assign(row, { dueMs, gate, calls, text, preview: first.preview, events: first.sent })
      if (extended) {
        row.replies = first.replies
        if (extension.includes(item)) row.stream = first.framesOut
      }
      bucket.calls += calls
      bucket.finals += Number(text !== null)
      assert.deepEqual(await replay(host, item, 2), first, item.id)
      const violations = []
      if (item.expect[3] === null && first.preview) violations.push('unexpected-preview')
      if (text !== item.expect[3]) violations.push(item.expect[3] === null ? 'unexpected-final' : 'wrong-final')
      if (extended) row.violations = violations
      assert.deepEqual(first.result.slice(0, 3), item.expect.slice(0, 3), JSON.stringify(first.result))
      if (violations.length) throw new Error(violations.join(', '))
      row.pass = true
    } catch (error) {
      if (extended) row.error = error.message
      bucket.failed++
      failed.push(item.id)
      console.error(item.id, error.message)
    }
  }
  if (args.includes('--json')) {
    console.log(JSON.stringify({ summary: Object.fromEntries(summary), results, network }))
  } else {
    for (const [key, row] of summary) console.log(key, JSON.stringify(row))
  }
  assert.equal(network, 0)
  if (failed.length) {
    console.error(failed.length + ' synthetic replays failed')
    process.exitCode = 1
  } else if (!args.includes('--json')) console.log((cases.length + extension.length) + ' deterministic synthetic replays passed')
} finally {
  // The host writes trace lines asynchronously. Clean up after pending I/O drains.
  process.once('exit', () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
}
