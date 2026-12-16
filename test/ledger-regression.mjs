import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const hostUrl = new URL('../index.js', import.meta.url).href
const dir = await mkdtemp(join(tmpdir(), 'quill-ledger-regression-'))
const profile = join(dir, 'profile')
const legacy = join(dir, 'legacy')
const ledgerName = 'composer-quill-usage.json'
const env = {
  ...process.env,
  USERPROFILE: dir,
  HOME: dir,
  DSH_PROFILE_DIR: profile,
  DSH_HOME: legacy,
  DSH_COMPOSER_QUILL_STATE_DIR: '',
}

function inHost(source) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e',
      `import { apply, __test as host } from ${JSON.stringify(hostUrl)}; ${source}`], {
      env, stdio: ['ignore', 'ignore', 'pipe'],
    })
    let errors = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => { errors += chunk })
    child.once('error', reject)
    child.once('close', code => code === 0 ? resolve() : reject(new Error(errors || `host exited ${code}`)))
  })
}

async function readLedger() {
  return JSON.parse(await readFile(join(profile, ledgerName), 'utf8'))
}

try {
  await mkdir(legacy)
  const batch = [1, 2, 3, 4].map(writer => inHost(`
    await host.loadUsage();
    host.noteUsage({ mode: 'compose', model: 'fixture', sessionId: 'writer-${writer}' });
    if (!await host.flushUsage()) throw Error('flush failed');
  `))
  await Promise.all(batch)
  const combined = await readLedger()
  assert.equal(combined.lifetime.calls, 4)
  assert.deepEqual(Object.keys(combined.sessions).sort(), ['writer-1', 'writer-2', 'writer-3', 'writer-4'])

  await writeFile(join(legacy, ledgerName), JSON.stringify({ version: 1, lifetime: { calls: 7 } }))
  await inHost(`
    await host.loadUsage();
    if (host.usageSnapshot().lifetime.calls !== 7) throw Error('legacy totals missing');
  `)
  assert.equal((await readLedger()).lifetime.calls, 7)
  await inHost(`
    import { EventEmitter } from 'node:events';
    await host.loadUsage();
    const req = Object.assign(new EventEmitter(), {
      method: 'POST', headers: { 'x-composer-quill-token': 'fixture' },
    });
    const res = Object.assign(new EventEmitter(), {
      setHeader() {},
      end(text) { this.payload = JSON.parse(text); this.writableEnded = true; },
    });
    const handled = host.handleUsage('fixture', req, res);
    req.emit('data', Buffer.from(JSON.stringify({ reset: true })));
    req.emit('end');
    await handled;
    if (res.statusCode !== 200 || res.payload.ok !== true || res.payload.lifetime.calls !== 0) {
      throw Error('reset failed');
    }
  `)
  await inHost(`
    await host.loadUsage();
    if (host.usageSnapshot().lifetime.calls !== 0) throw Error('legacy totals resurrected');
  `)
  // Nothing keeps these hosts running after the last event. No explicit
  // flush, sleep, or dispose hook should be necessary for a natural exit.
  await Promise.all([1, 2, 3, 4].map(writer => inHost(`
    await host.loadUsage();
    const sessionId = 'exit-${writer}';
    host.noteUsage({ mode: 'compose', model: 'fixture', sessionId });
    host.noteAdoption(sessionId);
  `)))
  const closed = await readLedger()
  assert.equal(closed.lifetime.calls, 4, 'quick exits must persist each call once')
  for (const writer of [1, 2, 3, 4]) {
    assert.equal(closed.sessions[`exit-${writer}`].calls, 1)
    assert.equal(closed.sessions[`exit-${writer}`].adopted, 1)
  }

  // A host that awaits plugin disposal can stop immediately afterwards.
  await inHost(`
    let dispose;
    apply({ effect(setup) { dispose = setup(); }, inject() {} });
    host.noteAdoption('unload');
    await dispose();
    process.exit(0);
  `)
  assert.equal((await readLedger()).sessions.unload?.adopted, 1, 'await disposal before stopping')
  // Force a transient read error. The next event must promote the
  // background retry to a normal write and preserve both increments.
  const retryDir = join(dir, 'retry')
  const blocked = join(retryDir, ledgerName)
  await mkdir(blocked, { recursive: true })
  await inHost(`
    import { rmdir } from 'node:fs/promises';
    process.env.DSH_COMPOSER_QUILL_STATE_DIR = ${JSON.stringify(retryDir)};
    host.noteAdoption('retry');
    if (await host.flushUsage()) throw Error('expected blocked write');
    await rmdir(host.usageLedgerPath());
    host.noteAdoption('retry');
  `)
  const retried = JSON.parse(await readFile(blocked, 'utf8'))
  assert.equal(retried.sessions.retry.adopted, 2)
  const record = `
    await host.loadUsage()
    const sessionId = 'audited'
    host.noteUsage({ sessionId, model: 'deepseek-flash', usage: { inputTokens: 1000, outputTokens: 100 } })
    host.noteAdoption(sessionId, Date.now(), 'q-retry')
    host.noteAdoption('probe-excluded')
    await host.flushUsage()
  `
  await inHost(record)
  await inHost(record)
  await inHost(`
    import assert from 'node:assert/strict'
    await host.loadUsage()
    const snap = host.usageSnapshot({sessionId:'audited'})
    assert.equal(snap.session.calls, 2)
    assert.equal(snap.session.input, 2000)
    assert.ok(snap.session.costMicro > 0)
    assert.equal(snap.session.costMicro, snap.lifetime.costMicro)
    assert.equal(snap.sessions.find(r=>r.sessionId==='audited').adopted, 1)
    assert.ok(!snap.sessions.some(r=>r.sessionId==='probe-excluded'))
    const prefix = 's'.repeat(64)
    for (const id of ['a','b']) host.noteUsage({sessionId:prefix+id, model:'fixture',usage:{inputTokens:1}})
    assert.equal(host.usageSnapshot({sessionId:prefix+'a'}).session.calls,1)
    assert.equal(host.usageSnapshot({sessionId:prefix+'b'}).session.uncosted,1)
  `)
  await inHost(`
    import assert from 'node:assert/strict'
    const other = (await import('${hostUrl}?secondary')).__test
    const sessionId = 'before-clear'
    host.noteUsage({sessionId, model:'fixture'})
    await host.flushUsage()
    await other.flushUsage({clear:true})
    host.noteUsage({sessionId, model:'fixture'})
    await host.flushUsage()
    const snap = host.usageSnapshot({sessionId})
    assert.equal(snap.lifetime.calls, 1)
    assert.equal(snap.session.calls, 1)
    assert.equal(snap.session.void, 1)
  `)
  const older = await readLedger()
  older.sessions.legacy = { calls: 7, adopted: 2, lastAt: Date.now() }
  await writeFile(join(profile, ledgerName), JSON.stringify(older))
  await inHost(`
    import assert from 'node:assert/strict'
    await host.loadUsage()
    const sessionId = 'legacy'
    host.noteUsage({ sessionId, model: 'deepseek-flash', usage: { inputTokens: 99 } })
    await host.flushUsage()
    const {session} = host.usageSnapshot({sessionId})
    assert.equal(session.calls, 8)
    assert.equal(session.missing, 7)
    assert.equal(session.input, 99)
  `)
  // Maintenance tools must not resurrect pre-reset usage or discard session details.
  const home = join(dir, '.dsh')
  await mkdir(home, { recursive: true })
  const target = join(home, ledgerName)
  const resetAt = Date.now() - 5000
  await writeFile(target, JSON.stringify({ ...older, resetAt, lifetime: { calls: 0 } }))
  const usageRow = { event: 'usage-call', model: 'deepseek-flash', input: 1 }
  const rows = [
    { ...usageRow, at: new Date(resetAt - 1000) },
    { ...usageRow, at: new Date(), hasUsage: false },
    { event: 'beacon', build: 'old', at: new Date() },
    { event: 'request', sessionId: 'selected', requestId: 'a', at: new Date() },
    { event: 'cancelled', requestId: 'a', at: new Date() },
    { event: 'cancelled', requestId: 'b', at: new Date() },
    { event: 'first-delta', modelMs: 345, at: new Date() },
  ]
  await writeFile(join(home, 'composer-quill.log'), rows.map(row => JSON.stringify(row)).join('\n'))
  const tool = (name, ...args) => execFileSync(process.execPath, [
    fileURLToPath(new URL('../dev/tools/' + name + '.mjs', import.meta.url)), ...args,
  ], { env, cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8' })
  tool('rebuild-usage', '--write', '--to=' + target)
  const rebuilt = JSON.parse(await readFile(target, 'utf8'))
  assert.equal(rebuilt.resetAt, resetAt)
  assert.deepEqual(rebuilt.sessions, older.sessions)
  assert.equal(rebuilt.lifetime.calls, 1)
  assert.equal(rebuilt.lifetime.void, 1)
  const summary = tool('summarize-log')
  assert.match(summary, /345 ms/)
  assert.match(tool('summarize-log', '1', 'selected'), /cancelled : 1/)
  assert.match(summary, /\(unknown\)\s+请求\s+1/)
  console.log('Ledger regression checks passed')
} finally {
  await rm(dir, { recursive: true, force: true })
}
