import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const dir = mkdtempSync(join(tmpdir(), 'quill-transport-'))
process.env.DSH_COMPOSER_QUILL_STATE_DIR = dir
process.env.DSH_COMPOSER_QUILL_NO_CACHE = '1'
const { apply, __test: host } = await import('../index.js')
const sessionId = 'probe-transport'
const events = []
const session = {
  id: sessionId,
  requestHeader: () => ({ config: { provider: 'p', model: 'm' } }),
  snapshotEvents: () => events,
}
const tail = '，并标记所有失败的步骤'
const ctx = {
  get: () => undefined,
  agents: { get: () => ({ session }) },
  llm: { async *stream() {
    yield { type: 'text-delta', text: tail }
    yield { type: 'finish', reason: { kind: 'stop' } }
  } },
}
const options = { sessionId, mode: 'compose', capture: true, forced: 'zh', locale: 'zh' }
async function stream(draft) {
  const frames = []
  const res = new EventEmitter()
  res.setHeader = () => {}
  res.write = chunk => {
    const [, event, data] = /^event: (.+)\ndata: (.+)\n\n$/.exec(chunk)
    frames.push({ event, ...JSON.parse(data) })
  }
  res.end = () => { res.writableEnded = true }
  await host.composeStream(ctx, { ...options, draft }, res, new AbortController().signal)
  return frames
}
const routes = new Map()
ctx.effect = () => {}
ctx.inject = (names, setup) => {
  if (!names.includes('webServer')) return
  setup({
    effect: run => run(),
    on() {},
    webServer: { register: route => routes.set(route.path, route.handler) },
  })
}
apply(ctx)

async function jsonRequest(draft, capture = true) {
  const req = Object.assign(new EventEmitter(), {
    method: 'POST',
    socket: { remoteAddress: '127.0.0.1' },
    headers: {
      'content-type': 'application/json',
      'sec-fetch-site': 'same-origin',
      'x-composer-quill-client': '1',
    },
  })
  const res = Object.assign(new EventEmitter(), {
    setHeader() {},
    end(text) { this.payload = JSON.parse(text); this.writableEnded = true },
  })
  const handled = routes.get('/composer-quill/predict')(req, res)
  req.emit('data', Buffer.from(JSON.stringify({ ...options, language: 'zh', draft, capture })))
  req.emit('end')
  await handled
  assert.equal(res.statusCode, 200)
  return res.payload
}

try {
  const windowDraft = '请核对以下日志。'.repeat(1000).slice(-6000)
  const firstDraft = '前缀甲😀' + windowDraft
  const secondDraft = '前缀乙😀' + windowDraft
  const liveFrames = await stream(firstDraft)
  const replayFrames = await stream(secondDraft)
  const live = liveFrames.find(f => f.event === 'final')
  const replay = replayFrames.find(f => f.event === 'final')
  assert.ok(live.id && replay.id)
  assert.equal(liveFrames.find(f => f.event === 'start').id, live.id)
  assert.equal(replayFrames.find(f => f.event === 'start').id, replay.id)
  assert.equal(live.text, host.joinSentence(firstDraft, tail))
  assert.equal(replay.text, host.joinSentence(secondDraft, tail))
  assert.equal(replay.cached, true)
  assert.notEqual(live.id, replay.id)
  const json = await jsonRequest(secondDraft)
  assert.equal(json.text, replay.text)
  assert.ok(json.id && json.id !== replay.id)
  const rewrite = '把日志按发生顺序列出来。'
  const key = host.cacheKey(sessionId, 'compose', windowDraft, events, { provider: 'p', model: 'm' }, 'zh')
  host.remember(key, { kind: 'compose', text: rewrite, mode: 'full' })
  const rewritten = await stream(secondDraft)
  assert.deepEqual(rewritten.filter(f => f.event === 'delta'), [])
  assert.equal(rewritten.find(f => f.event === 'final').text, '前缀乙😀' + rewrite)
  const rewrittenJson = await host.predict(ctx, { ...options, draft: firstDraft }, new AbortController().signal)
  assert.equal(rewrittenJson.text, '前缀甲😀' + rewrite)
  const log = join(dir, 'composer-quill-probe.log')
  let captures = []
  for (let i = 0; i < 50; i++) {
    try { captures = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse).filter(row => row.event === 'capture') } catch {}
    if (captures.length >= 4) break
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.deepEqual(captures.map(row => row.id).sort(), [live.id, replay.id, json.id, rewritten.find(f => f.event === 'final').id].sort())
  const privateReply = await jsonRequest(secondDraft, false)
  let produced
  for (let attempt = 0; attempt < 100 && !produced; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10))
    produced = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse)
      .find(row => row.event === 'produced' && row.id === privateReply.id)
  }
  assert.ok(produced?.requestId)
  assert.equal(produced.build, host.PLUGIN_BUILD)
  for (const field of ['draftHash', 'tail', 'verbs', 'sessionId']) assert.ok(!(field in produced))
  assert.ok(!produced.id.includes(host.draftFingerprint(secondDraft)))
  const recent = { at: new Date().toISOString(), event: 'capture', id: 'recent', build: '0.33.24' }
  const old = { ...recent, at: new Date(Date.now() - 10 * 86400000).toISOString(), id: 'old' }
  const fixture = join(dir, 'funnel.log')
  writeFileSync(fixture, [old, recent].map(row => JSON.stringify(row)).join('\n'))
  const script = fileURLToPath(new URL('../dev/probes/funnel.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [script, '--days=1', '--check'], {
    encoding: 'utf8', env: { ...process.env, DSH_COMPOSER_QUILL_LOG: fixture },
  })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /1 rows, 1 produced/)
  const mixedBuilds = [
    recent,
    { ...recent, id: 'earlier-build', build: '0.33.23' },
    { ...recent, event: 'beacon', stage: 'followed' },
  ]
  writeFileSync(fixture, mixedBuilds.map(row => JSON.stringify(row)).join('\n'))
  const scoped = spawnSync(process.execPath, [script, '--days=1', '--build=0.33.24'], {
    encoding: 'utf8', env: { ...process.env, DSH_COMPOSER_QUILL_LOG: fixture },
  })
  assert.equal(scoped.status, 0)
  assert.match(scoped.stdout, /rows read: 2/)
  assert.match(scoped.stdout, /followed\s+1\s+\(100.0% of produced\)/)
  const shown = id => ({ ...recent, id, event: 'beacon', stage: 'shown' })
  const displayRows = [
    recent,
    { ...recent, id: 'suppressed' },
    { ...recent, id: 'legacy-capture', build: '0.33.23' },
    shown('recent'), shown('recent'),
    { ...recent, event: 'beacon', stage: 'followed' },
    shown('preview-only'),
    { ...recent, id: 'preview-only', event: 'beacon', stage: 'accepted' },
  ]
  writeFileSync(fixture, displayRows.map(row => JSON.stringify(row)).join('\n'))
  const displayReport = spawnSync(process.execPath, [script, '--days=1'], {
    encoding: 'utf8', env: { ...process.env, DSH_COMPOSER_QUILL_LOG: fixture },
  })
  assert.equal(displayReport.status, 0)
  assert.match(displayReport.stdout, /^produced\s+3$/m)
  assert.match(displayReport.stdout, /^shown\s+2$/m)
  assert.match(displayReport.stdout, /show rate\s+50.0%/)
  assert.match(displayReport.stdout, /accepted\s+1\s+\(50.0% of shown\)/)
  assert.match(displayReport.stdout, /followed\s+1\s+\(50.0% of shown\)/)
  assert.match(displayReport.stdout, /acceptance \+ followed\s+100.0%/)
  const stats = [
    { ...recent, event: 'produced', build: 'other' },
    shown('recent'),
    ...['adopted','adopted','undone'].map(stage => ({ ...shown('recent'), stage })),
    shown('restored-page-1'), { ...shown('restored-page-1'), stage: 'adopted' },
    { ...recent, event: 'no-suggestion', status: 'cancelled' },
  ]
  writeFileSync(fixture, stats.map(row => JSON.stringify(row)).join('\n'))
  const run = (...args) => spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8', env: { ...process.env, DSH_COMPOSER_QUILL_LOG: fixture },
  }).stdout
  const audit = run()
  assert.match(audit, /mixed builds\s+1/)
  assert.match(audit, /accepted\s+1\s+\(100.0% of shown\)/)
  assert.match(audit, /undone\s+1/)
  assert.match(audit, /restored from cache: 1 taken .*1 shown/)
  assert.match(audit, /cancelled\s+1/)
  assert.match(audit, /no-suggestion\s+0/)
  assert.match(run('--build=0.33.24'), /mixed builds\s+1/)
  assert.match(run('--build=0.33.24'), /^shown\s+0$/m)
  writeFileSync(fixture, JSON.stringify({ ...recent, event: 'produced' }))
  assert.match(run(), /show rate\s+0.0%/)
  assert.match(run(), /accepted\s+0\s+\(— of shown\)/)
  console.log('Transport regression checks passed')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
