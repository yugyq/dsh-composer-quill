import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

function sandbox(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'quill-eval-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  mkdirSync(join(cwd, 'dev/probes/corpus'), { recursive: true })
  const save = (file, data) => writeFileSync(join(cwd, file), JSON.stringify(data))
  writeFileSync(join(cwd, 'dev/probes/corpus/production.jsonl'), 'TRAP: do not open')
  writeFileSync(join(cwd, 'block.mjs'), "globalThis.fetch = () => { throw Error('unexpected network') }")
  function run(name, args, ok = true) {
    const r = spawnSync(process.execPath, ['--import', './block.mjs',
      fileURLToPath(new URL('./' + name + '.mjs', import.meta.url)), ...args],
    { cwd, timeout: 8000, encoding: 'utf8', env: { PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot, DSH_QUILL_CREDENTIALS: join(cwd, 'never') } })
    assert.ifError(r.error)
    assert.equal(r.status === 0, ok, r.stderr + r.stdout)
    return r.stdout + (ok ? '' : r.stderr)
  }
  function simulate(handler) {
    writeFileSync(join(cwd, 'never'), 'sk-' + 'Z'.repeat(20))
    writeFileSync(join(cwd, 'block.mjs'), `
      const call = ${handler.toString()}
      let n = 0
      globalThis.fetch = async (url, init) => url.endsWith('/models')
        ? { ok: true } : call(JSON.parse(init.body), ++n)
    `)
  }
  return { save, run, simulate, read: file => JSON.parse(readFileSync(join(cwd, file), 'utf8')) }
}

const row = (trial, overall) => ({ id: 'q', trial, triggered: true, overall })
test('pair by immutable trial even after grading failure, reordering and arm swap', t => {
  const { save, run } = sandbox(t)
  save('a', { rows: [row(1, 5), row(2, 1)] })
  save('b', { rows: [{ ...row(1, null), error: 'judge' }, row(2, 2)] })
  const compare = (a, b) => JSON.parse(run('coverage', [a, b, '--json']))
  const r = compare('a', 'b')
  assert.equal(r.both, 2)
  assert.equal(r.scored, 1)
  assert.equal(r.baseHard, 1)
  assert.equal(r.nextHard, 1)
  assert.equal(r.next.gradeFailed, 1)
  save('a', { rows: [row(2, 1), row(1, 5)] })
  assert.deepEqual(compare('a','b'), r)
  assert.equal(compare('b','a').base.gradeFailed, 1)
})

test('missing rows, failure, silence and zero denominator stay distinct', t => {
  const { save, run } = sandbox(t)
  save('a', { rows: [row(1, 3), row(2, 4), row(3, 5)] })
  save('b', { rows: [{ id: 'q', trial: 1, error: 'provider' }, { id: 'q', trial: 2, status: 'silent', triggered: false }] })
  const args = ['a', 'b', '--json']
  const r = JSON.parse(run('coverage', args))
  assert.equal(r.onlyBase, 1)
  assert.equal(r.next.missing, 1)
  assert.equal(r.next.failed, 1)
  assert.equal(r.next.silent, 1)
  assert.equal(r.baseHardRate, null)
  save('a', { rows: [row(1, 2), row(1, 3)] })
  run('coverage', args, false)
  save('a', { rows: [{id:'q'}, {id:'q'}] })
  run('coverage', args, false)
})

test('explicit dry generation and mock scoring never look up personal data', t => {
  const { save, run, read } = sandbox(t)
  save('cases', { id: 'q', events: [], draft: '请看一下日志', expectedTail: '的问题' })
  run('regress', ['--corpus=cases', '--dry', '--runs=2', '--out=raw', '--batch=test', '--suite=synthetic'])
  const raw = read('raw')
  assert.deepEqual(raw.rows.map(r => r.trial), [0,1])
  run('score', ['--mock','--in=raw','--out=graded'])
  assert.deepEqual(read('graded').rows.map(r => r.trial), [0,1])
  run('regress', ['--replay=raw'])
  const paired = JSON.parse(run('coverage', ['graded', 'graded', '--json']))
  assert.equal(paired.planned, 2)
  assert.equal(paired.unavailable, 0)
  save('broken', { rows: [{id: 'x', draft:'a',text:'ab'}] })
  assert.match(run('score',['--in=broken','--mock'],false), /transcript/)
  assert.match(run('regress', ['--dry'],false), /--corpus/)
})

test('generation failures never become silence or judge inputs', t => {
  const { save, run, read } = sandbox(t)
  save('raw', { rows: [
    { id:'x', draft:'a', transcript:'', text:null, status:'failed', error:'model' },
    { id:'y', draft:'a', transcript:'', text:null, status:'silent' },
  ] })
  run('score', ['--mock','--in=raw','--out=graded'])
  const r = read('graded')
  assert.equal(r.failed,1)
  assert.equal(r.silent,1)
  assert.equal(r.count,0)
  assert.equal(r.hardRateTriggered,null)
})

test('an explicit plan retains trials missing on both sides and rejects batch drift', t => {
  const { run, save } = sandbox(t)
  const data = { suite: 's', batch: 'b', kind: 'compose', plan: [row(1, 5),row(2, 3)], rows: [row(2, 3)] }
  save('a', data)
  save('b', data)
  const args = ['a','b','--json']
  const report = JSON.parse(run('coverage', args))
  assert.equal(report.planned, 2)
  assert.equal(report.unavailable, 1)
  assert.equal(report.base.missing, 1)
  save('b', { ...data, batch: 'other' })
  run('coverage', args, false)
})

test('TTFT parses split UTF-8, spaced JSON, role-only chunks and nested usage', async () => {
  const { streamMetrics } = await import('./stream-metrics.mjs')
  const start = 'data: {"choices":[{"delta":{"role":"assistant"}}]}\r\n\r\n'
  const delta = Buffer.from('data: {"choices": [{"delta": {"content": "你好"}}]}\r\n\r\n')
  const split = delta.indexOf('好') + 1
  const end = 'data: {"usage":{"detail":{"cached":1}}}\n\ndata: [DONE]\n\n'
  const chunks = [Buffer.from(start), delta.subarray(0,split), delta.subarray(split), Buffer.from(end)]
  let now = 0
  const result = await streamMetrics(chunks, 0, () => ++now)
  assert.equal(result.firstByteMs, 1)
  assert.equal(result.ttftMs, 3)
  assert.equal(result.usage.detail.cached, 1)
  assert.equal((await streamMetrics([Buffer.from(end)], 0)).ttftMs, null)
  await assert.rejects(streamMetrics([Buffer.from(start)], 0))
  await assert.rejects(streamMetrics([Buffer.from('data: {oops}\n\n')], 0))
})

test('network probes fail closed without explicit opt-in', t => {
  const { run } = sandbox(t)
  for (const name of ['rank-policy','ab-prompt','measure-ttft','score']) {
    assert.match(run(name, [], false), /--online/)
  }
  assert.match(run('rank-policy',['--dry']), /"agree"/)
})

test('bad judge dimensions are rejected and retries keep the reference', t => {
  const { save, read, simulate, run } = sandbox(t)
  save('input', { rows: [{ id: 'q', trial: 2, draft: 'a', text:'ab', expected:'b', transcript:'' }] })
  simulate((body, n) => {
    const request = JSON.parse(body.messages.at(-1).content)
    if (request.reference !== 'b') throw Error('lost reference')
    const dims = { follows_draft: 5, no_repeat: 4, grounded: 3, voice: 4,
      length: 5, language: 5, sendable: 5, adds_info: 4 }
    if (n === 1) delete dims.no_repeat
    if (n === 2) dims.sendable = 9
    return { ok: true, json: () => ({ choices: [{ message: { content: JSON.stringify({ dims }) } }] }) }
  })
  const args = ['--in=input','--out=result','--online','--reference']
  run('score',args)
  const good = read('result')
  assert.equal(good.rows[0].attempts,3)
  assert.equal(good.rows[0].overall,4)
  simulate(() => ({ok:true, json: () => ({choices:[{message:{content:'{"dims":{}}'}}]})}))
  run('score',args)
  const bad = read('result')
  assert.equal(bad.rows[0].error,'grading')
  assert.equal(bad.triggered,1)
  assert.equal(bad.hardRateTriggered,null)
})

test('a failed provider stays failed through generation, scoring and prompt comparison', t => {
  const { save, run, read, simulate } = sandbox(t)
  save('cases', {id:'x', draft:'帮我看下这条日志', events:[]})
  simulate(() => ({ok:false,status:503,text:()=> 'unavailable'}))
  run('regress',['--online','--batch=test','--suite=v1','--corpus=cases','--out=raw'])
  assert.equal(read('raw').rows[0].status,'failed')
  run('score',['--mock','--in=raw','--out=score'])
  assert.equal(read('score').failed,1)
  run('ab-prompt',['--online','--scenario=zh-tail','--runs=2'])
  const rows = read('dev/ab-prompt-last.json')
  assert.ok(rows.length > 0 && rows.every(x => x.error && !x.text))
  assert.deepEqual(rows.filter(x=>x.trial===0).map(x=>x.variant),
    rows.filter(x=>x.trial===1).map(x=>x.variant).reverse())
})

test('legacy singleton rows remain comparable and missing coverage is not silence', t => {
  const { save, run } = sandbox(t)
  const a = [{id:'one', suggestion:'ok', overall:4}, {id:'two',triggered:false,status:'silent'}, {id:'three',status:'unknown'}]
  save('a', {rows:a})
  save('b', {rows:a.toReversed()})
  const r = JSON.parse(run('coverage',['a','b','--json']))
  assert.equal(r.neither,1)
  assert.equal(r.both,1)
  assert.equal(r.unavailable,1)
  assert.equal(r.base.unknown,1)
})

test('simulated streaming and generation preserve timing and distinguish a blank reply', t => {
  const { run, read, save, simulate } = sandbox(t)
  save('events', [])
  simulate(() => ({ok:true, body:[Buffer.from('data: {"choices":[{"delta": {"content": "ok"}}]}\n\ndata: [DONE]\n\n')]}))
  const times = run('measure-ttft',['events','--online']).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(times.length,3)
  assert.ok(times.every(m => Number.isFinite(m.ttftMs)))
  save('case', {id:'c',draft:'先帮我整理这段日志', events:[{type:'user/message', text:'synthetic'}]})
  simulate(() => ({ok:true,json:()=>({choices:[{message:{content:''}}]})}))
  run('regress',['--online','--suite=synthetic','--batch=t','--corpus=case','--out=raw'])
  const r = read('raw').rows[0]
  assert.match(r.transcript,/synthetic/)
  assert.equal(r.status,'silent')
})

test('all 108 extended replays pass offline', () => {
  const run = spawnSync(process.execPath, [
    fileURLToPath(new URL('./replay.mjs', import.meta.url)), '--extended', '--json',
  ], { encoding: 'utf8', timeout: 15000 })
  assert.ifError(run.error)
  const { results, network } = JSON.parse(run.stdout)
  assert.equal(network, 0)
  assert.equal(results.length, 108)
  assert.equal(run.status, 0, run.stderr)
  for (const row of results) {
    assert.ok(row.pass, row.id)
    if (row.group === 'abstain') assert.deepEqual(row.replies, ['explicit-skip'])
  }
})

test('compose separates explicit abstention, legacy markers, fallback and incomplete generation', t => {
  const { save, run, read, simulate } = sandbox(t)
  save('cases', {id:'x', draft:'帮我整理这份会议记录', events:[]})
  simulate((body, n) => {
    const content = ['SKIP:', 'noop：', 'SKIP', '并标记待办事项。', ' ', '', 'SKIP', 'SKIP', 'REWRITE:', 'SKIP:', 'abc', 'abc'][n-1]
    return {ok:true, json:()=>({choices:[{finish_reason:n > 10 ? 'length' : 'stop', message:{content}}]})}
  })
  run('regress',['--online','--runs=7','--batch=t','--suite=v','--corpus=cases','--out=raw'])
  const rows = read('raw').rows
  assert.deepEqual(rows.map(x=>x.status), ['abstained','abstained','shown','silent','bare','abstained','truncated'])
  assert.deepEqual(rows[2].calls.map(x=>x.reply),['bare','text'])
  assert.deepEqual(rows[2].calls.map(x=>x.reason),['initial','sentence'])
  assert.deepEqual(rows[5].calls.map(x=>x.reply),['text','abstained'])
  assert.equal(rows[6].calls[0].reply,'truncated')
  run('score',['--mock','--in=raw','--out=g'])
  const g = read('g')
  const pair = JSON.parse(run('coverage',['g','g','--json']))
  for (const side of [g,pair.base]) {
    assert.equal(side.abstained,3)
    assert.equal(side.bare,1)
    assert.equal(side.truncated,1)
    assert.equal(Number(side.triggerRate.toFixed(3)),0.167)
  }
  assert.equal(pair.unavailable,1)
  assert.deepEqual(g.rows[2].calls,rows[2].calls)
  simulate(()=>({ok:true,json:()=>({choices:[{message:{content:': SKIP：'}}]})}))
  run('ab-prompt',['--online','--scenario=zh-tail','--runs=1'])
  const prompts = read('dev/ab-prompt-last.json')
  assert.ok(prompts.length && prompts.every(x=>x.reply==='abstained' && x.empty))
  simulate(()=>({ok:true,json:()=>({choices:[{message:{content:':\nREWRITE: echo'}}]})}))
  run('regress',['--online','--batch=t','--suite=v','--corpus=cases','--out=raw'])
  const malformed = read('raw').rows[0]
  assert.equal(malformed.status, 'filtered')
  assert.deepEqual(malformed.calls, [{ reason:'initial', reply:'malformed' }])
  run('ab-prompt',['--online','--scenario=zh-tail','--runs=1'])
  const rejected = read('dev/ab-prompt-last.json')
  assert.ok(rejected.length && rejected.every(x=>x.reply==='malformed' && !x.empty))
})

test('legacy missing reasons and cancelled calls never count as silence', t => {
  const { save, run } = sandbox(t)
  save('a',{rows:[undefined,'cancelled','unknown','filtered'].map((status,trial)=>({id:'x',trial,status,triggered:false}))})
  const r = JSON.parse(run('coverage',['a','a','--json']))
  assert.equal(r.unavailable,3)
  assert.equal(r.base.unknown,2)
  assert.equal(r.base.cancelled,1)
  assert.equal(r.base.filtered,1)
  assert.equal(r.base.silent,0)
})

test('abstention v1 contains 24 paired controls and host-compatible reference tails', async t => {
  const { run, read } = sandbox(t)
  const file = fileURLToPath(new URL('./abstention-v1.jsonl', import.meta.url))
  const cases = readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse)
  const { __test: host } = await import('../../index.js')
  assert.equal(cases.length, 48)
  assert.equal(new Set(cases.map(x => JSON.stringify([x.draft,x.events]))).size, 48)
  for (const language of ['zh','en']) for (const axis of ['slot','scope','context']) {
    const pairs = new Map()
    for (const item of cases) {
      if (item.language !== language || item.axis !== axis) continue
      if (!pairs.has(item.pair)) pairs.set(item.pair, [])
      pairs.get(item.pair).push(item)
    }
    assert.equal(pairs.size, 4)
    for (const pair of pairs.values()) {
      assert.equal(pair.length, 2)
      const stop = pair.find(x => x.goal === 'stop')
      const fill = pair.find(x => x.goal === 'complete')
      assert.equal(stop.expectedTail, '')
      assert.equal(stop.events.length, 0)
      assert.equal(stop.draft === fill.draft, axis === 'context')
      assert.equal(fill.events.length, Number(axis === 'context'))
      assert.ok(stop.review && fill.review && fill.expectedTail.trim())
      assert.equal(host.parseComposeReply(fill.expectedTail, fill.draft, {language})?.text,
        fill.draft + fill.expectedTail, fill.id)
    }
  }
  run('regress',['--dry','--batch=check','--suite=abstention-v1','--corpus='+file,'--out=raw'])
  run('score',['--mock','--in=raw','--out=g'])
  const g = read('g')
  assert.equal(g.byGoal.stop.valid,24)
  assert.equal(g.byGoal.complete.valid,24)
  assert.equal(g.rows.filter(x => x.language === 'en').length,24)
})

test('normal stop on blank and bare responses allows fallback only on long drafts', t => {
  const { save, run, read, simulate } = sandbox(t)
  const args = ['--online','--runs=5','--batch=t','--suite=v','--corpus=cases','--out=raw']
  for (const draft of ['请只返回这份日志的行数。','Return only the number of failed tests.','请列出']) {
    save('cases',{id:'x',draft,events:[],language:draft.startsWith('Return')?'en':'zh'})
    simulate((body,n) => {
      const en = body.messages.at(-1).content.includes('Return only the number')
      const tail = en ? 'and list the reasons.' : '同时列出每行的内容。'
      const short = body.messages.at(-1).content.includes('请列出')
      const content = (short ? ['SKIP:', 'NOOP:', '', '  ', 'SKIP']
        : ['SKIP:', 'NOOP:', '', tail, '  ', tail, 'SKIP', tail])[n-1]
      return {ok:true,json:()=>({choices:[{finish_reason:'stop',message:{content}}]})}
    })
    run('regress',args)
    const rows = read('raw').rows
    assert.deepEqual(rows.map(x=>x.calls.length),draft==='请列出'?[1,1,1,1,1]:[1,1,2,2,2])
    assert.deepEqual(rows.map(x=>x.status), ['abstained','abstained',
      ...(draft==='请列出'?['silent','silent','bare']:['shown','shown','shown'])])
  }
  simulate(()=>{ throw new DOMException('cancelled','AbortError') })
  run('regress',args)
  assert.ok(read('raw').rows.every(x=>x.status==='cancelled' && x.calls[0].reply==='cancelled'))
})
