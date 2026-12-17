// Real host policy and cache, synthetic stream. No DSH profile or network.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'quill-round-'))
process.env.DSH_COMPOSER_QUILL_STATE_DIR = dir
delete process.env.DSH_COMPOSER_QUILL_NO_CACHE
try {
  const { predict, rankCandidates } = (await import('../../index.js')).__test
  const events = [{ type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: '只分析日志' }] } }]
  const session = {
    id: 'synthetic', snapshotEvents: () => events,
    requestHeader: () => ({ config: { provider: 'fixture', model: 'fixture' } }),
  }
  let calls = 0
  const ctx = {
    agents: { get: () => ({ session }) },
    llm: { async *stream() {
      calls++
      await new Promise(resolve => setImmediate(resolve))
      yield { type: 'text-delta', text: '{"candidates":[]}' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } },
  }
  const ask = epoch => predict(ctx, {
    sessionId: session.id, mode: 'next', draft: '', epoch,
  }, new AbortController().signal)
  const pair = await Promise.all([ask(1), ask(1)])
  assert.ok(pair.every(r => r.candidates.length === 0))
  assert.equal(calls, 1, 'simultaneous questions must share generation')
  await ask(1)
  assert.equal(calls, 1, 'immediate remount should hit the negative cache')
  await ask(2)
  assert.equal(calls, 2, 'new epoch must not reuse an older miss')
  console.log('A1/A3: parallel pair + immediate remount + next epoch = 2 generations')

  const candidates = ['请解释失败的原因', '请解释失败的原因。', '请说明失败的原因', '列出涉及哪些文件']
  const kept = rankCandidates(candidates, { locale: 'zh-CN' })
  assert.equal(kept.filter(t => t.startsWith('请解释')).length, 1)
  assert.ok(kept.includes(candidates[3]))
  console.log('A8: near synonyms retained:', kept.filter(t => t.includes('原因')).length)
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
}
