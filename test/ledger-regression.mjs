import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
      `import { __test as host } from ${JSON.stringify(hostUrl)}; ${source}`], {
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
  console.log('Ledger regression checks passed')
} finally {
  await rm(dir, { recursive: true, force: true })
}
