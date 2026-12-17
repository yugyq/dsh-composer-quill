import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { readActivity } from '../host/activity.js'

const dir = await mkdtemp(join(tmpdir(), 'quill-activity-'))
const file = join(dir, 'composer-quill.log')
const now = Date.now()
const day = 86400000
const row = (id, stage, age = 50, build = '0.35.8') => ({
  event: 'beacon', stage, id, build, at: new Date(now - age), sessionId: 'SECRET', detail: 'SECRET',
})
const stream = (requestId, event, extra) => ({ ...row(null, null), event, requestId, ...extra })
const lines = rows => rows.map(r => JSON.stringify(r)).join('\n')
try {
  assert.equal((await readActivity(dir, 0, now))[7].shown, 0)
  await writeFile(file + '.1', lines([
    row('q-a', 'shown'), row('q-b', 'shown', 2 * day), row('q-c', 'shown', 9 * day),
    row('q-d', 'shown', 31 * day), row('q-e', 'shown', 20, '0.35.7'),
    { ...row('q-f', null), event: 'produced' },
  ]))
  await writeFile(file, lines([
    row('q-a', 'shown'), row('q-a', 'accepted'), row('q-a', 'adopted'),
    row('q-a', 'adopted'), row('q-a', 'undone'), row('q-a', 'undone'),
    row('q-b', 'ignored', day), row('q-c', 'followed'), row('q-f', 'shown', 10, '0.35.9'),
    row('restored-old-1', 'shown', 100, '0.35.7'), row('restored-old-1', 'shown', 10, '0.35.6'),
    row('q-old', 'shown', 10, '0.35.6'), row('q-old', 'ignored', 5, '0.35.7'),
    row('q-orphan', 'adopted'), row('restored-v2-new', 'shown'), row('restored-v2-new', 'adopted'),
    stream('1', 'first-delta', { modelMs: 0 }), stream('1', 'first-delta', { modelMs: 8000 }),
    stream('2', 'first-delta', { modelMs: 450 }), stream('3', 'first-delta', { modelMs: 800 }),
    stream('4', 'first-delta', { modelMs: 4000, late: true }),
    stream('1', 'stream-end', { status: 'cancelled' }), stream('1', 'stream-end', { status: 'cancelled' }),
    stream('2', 'stream-end', { status: 'painted' }),
  ]) + '\n{bad')
  const stats = await readActivity(dir, 0, now)
  assert.equal(JSON.stringify(stats).includes('SECRET'), false)
  assert.deepEqual([stats[1].shown, stats[7].shown, stats[30].shown], [2,3,4])
  const week = stats[7]
  assert.deepEqual([week.accepted, week.undone, week.restored, week.ignored, week.mixed], [2,1,1,1,1])
  assert.deepEqual([week.samples, week.p50, week.p95, week.streams, week.cancelled], [3,450,800,2,1])
  assert.equal(stats[30].followed, 1)
  assert.equal((await readActivity(dir, now, now))[30].shown, 0)
  await writeFile(file, lines([row('q-z', 'shown'), row('q-z', 'ignored'), row('q-z', 'adopted')]))
  const conflict = (await readActivity(dir, 0, now))[1]
  assert.equal(conflict.accepted + conflict.ignored + conflict.followed, 1)
  assert.equal(conflict.p50, null)
  await rm(file + '.1')
  process.env.DSH_COMPOSER_QUILL_STATE_DIR = dir
  const { __test: host } = await import('../index.js')
  async function post(body) {
    const req = Object.assign(new EventEmitter(), {
      method: 'POST', headers: { 'x-composer-quill-token': 'test' },
    })
    const res = Object.assign(new EventEmitter(), {
      setHeader() {},
      end(text) { this.payload = JSON.parse(text); this.writableEnded = true },
    })
    const response = host.handleUsage('test', req, res)
    req.emit('data', Buffer.from(JSON.stringify(body)))
    req.emit('end')
    await response
    assert.equal(res.statusCode, 200)
    return res.payload
  }
  assert.equal((await post({ activity: true })).activity[7].shown, 1)
  assert.equal((await post({ reset: true })).ok, true)
  host.forgetLoadedLedger()
  assert.equal((await post({ activity: true })).activity[7].shown, 0)
  assert.ok(!(await post({})).activity)
} finally {
  await rm(dir, { recursive: true, force: true })
}
