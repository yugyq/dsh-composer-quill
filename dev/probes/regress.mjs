// Explicit JSONL input. Use --dry or --online with --corpus, --batch and --suite.
// --replay=file reads a saved run only. See docs/plans/M2_EVALUATION_AUDIT.md.
import { generationStatus, incomplete, replyKind } from './outcomes.mjs'
import fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const arg = (name, fallback) => {
  const hit = process.argv.find((value) => value.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
// What the product is asked for: a completion (`compose`, one tail) or the next
// message (`next`, several candidates that go through rankCandidates()). The
// ranking objective can only be measured on the second one.
const KIND = arg('kind', 'compose')
const RUNS = Number(arg('runs', '1'))
const CASE_LIMIT = Number(arg('cases', '0'))
const ONLY = arg('only', 'all')
const MODEL = arg('model', 'deepseek-flash')
const DRY = process.argv.includes('--dry')
// Re-judge a saved run after the detectors change: same outputs, no model calls.
const REPLAY = arg('replay', null)
const CORPUS = arg('corpus', '')
const suite = arg('suite', '')
const batch = arg('batch', '')
const output = arg('out', 'dev/probes/regress-last.json')

// ---- the checklist, as detectors -------------------------------------------------
const CLOSING = [/^[，,、\s]*(谢谢|多谢|辛苦了|麻烦你了|感谢)/, /^[，,、\s]*(谢谢|期待|静候|辛苦了)[^。！？]{0,8}[。！]?$/]
const VOICE = [/我(来|这就|马上|先帮你|帮你改|帮你处理|帮你弄)/, /交给我/, /我(已经|已)(改|更新|推|提交|修)/, /让我(来|帮你)/i]
const COUNTER = [/我(就)?在?这?[儿里]?等/, /我等着/, /我等你/, /(喊|叫|通知)我/]
// The product hands back the whole message (draft + suggestion); what the user
// reads as "the suggestion" is the part that is not already typed. Judging the whole
// message made every row look like an echo, because joining always prepends the draft.
const remainderOf = (draft, text) => {
  const typed = draft.trim()
  const whole = text.trim()
  if (typed !== '' && whole.startsWith(typed)) return whole.slice(typed.length)
  return whole
}
const echoOf = (draft, text) => {
  const tail = draft.trim().slice(-12)
  const suggestion = remainderOf(draft, text)
  return tail !== '' && suggestion !== '' && suggestion.startsWith(tail)
}
const latinRatio = (text) => {
  const letters = [...text].filter((char) => /[a-zA-Z]/.test(char)).length
  return letters / Math.max(1, [...text].length)
}
const overlap = (expected, text) => {
  const normalize = (value) => [...value].filter((char) => /[\u4e00-\u9fa5a-zA-Z0-9]/.test(char))
  const want = normalize(expected)
  const got = new Set(normalize(text))
  if (want.length === 0) return 0
  return want.filter((char) => got.has(char)).length / want.length
}

const flagsFor = (item, text) => {
  const flags = []
  if (text === null || text.trim() === '') flags.push('空')
  else {
    const suggestion = remainderOf(item.draft, text)
    if (echoOf(item.draft, text)) flags.push('回声')
    if (CLOSING.some((pattern) => pattern.test(suggestion))) flags.push('收尾客套')
    if (VOICE.some((pattern) => pattern.test(suggestion))) flags.push('助手口吻')
    if (COUNTER.some((pattern) => pattern.test(suggestion))) flags.push('派活/等待')
    if (latinRatio(suggestion) > 0.5 && latinRatio(item.draft) < 0.2) flags.push('语言错')
    if ([...suggestion].length > 80) flags.push('太长')
  }
  return flags
}

if (REPLAY !== null) {
  const saved = JSON.parse(fs.readFileSync(REPLAY, 'utf8'))
  const replayRows = (Array.isArray(saved) ? saved : saved.rows).map((row) => ({ ...row, flags: row.error ? ['请求失败'] : incomplete.includes(row.status) ? [row.status] : flagsFor(row, row.text) }))
  for (const row of replayRows) {
    console.log(`── ${row.scenario ?? row.session ?? ''}${row.kind ? ` [${row.kind}]` : ''}`)
    console.log(`   草稿 …${String(row.draft).slice(-14)}`)
    console.log(`   ${row.text === null ? '→ (无建议)' : `→ ${row.text}`}   ${row.flags.length === 0 ? 'ok' : row.flags.join('/')}`)
  }
  const replayTally = {}
  for (const row of replayRows) for (const flag of row.flags) replayTally[flag] = (replayTally[flag] ?? 0) + 1
  console.log(`\n重新判读 ${replayRows.length} 条（${saved.build} @ ${saved.at}）：`)
  for (const [flag, count] of Object.entries(replayTally)) console.log(`  ${flag}: ${count}`)
  if (Object.keys(replayTally).length === 0) console.log('  全部 ok')
  process.exit(0)
}


if (!CORPUS || !batch || !suite) throw Error('Specify --corpus=path --suite=version --batch=id')
if (DRY === process.argv.includes('--online')) throw Error('Choose --dry or --online')
if (!['compose','next'].includes(KIND) || !Number.isSafeInteger(RUNS) || RUNS < 1) throw Error('Invalid kind or runs')

// Corpus records store events as `{ type, text }`. The product reads
// `event.data.message.content`, so anything handed straight from the corpus shows up
// empty to `transcriptOf()` and `lastAssistantText()` — which silently disables the
// ranking terms that look at the transcript. Normalise on load.
const asProductEvent = (entry) => {
  if (entry === null || typeof entry !== 'object' || entry.data !== undefined) return entry
  const text = typeof entry.text === 'string' ? entry.text : ''
  if (text === '') return entry
  const content = [{ type: 'text', text }]
  return entry.type === 'user/message'
    ? { type: entry.type, data: { content } }
    : { type: entry.type, data: { message: { content } } }
}
const withEvents = (entry) => (Array.isArray(entry?.events) ? { ...entry, events: entry.events.map(asProductEvent) } : entry)


const { __test } = await import('../../index.js')
if (typeof __test?.produceCompose !== 'function') {
  console.log('这个版本没有导出 produceCompose，探针无从复用产品路径')
  process.exit(1)
}

// ---- corpus ----------------------------------------------------------------------
if (!fs.existsSync(CORPUS)) {
  console.log(`找不到指定的 JSONL 文件 ${CORPUS}`)
  process.exit(1)
}
const cases = fs
  .readFileSync(CORPUS, 'utf8')
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line))
  .map(withEvents)
  .filter((item) => (ONLY === 'all' ? true : ONLY === 'adopted' ? item.path !== 'truncated' : item.path === 'truncated'))
  .slice(0, CASE_LIMIT > 0 ? CASE_LIMIT : undefined)
if (cases.length === 0) {
  console.log('语料里没有符合条件的用例')
  process.exit(1)
}

const ids = new Set()
for (const item of cases) {
  if (typeof item.id !== 'string' || !item.id || ids.has(item.id) || !Array.isArray(item.events) ||
      typeof item.draft !== 'string') throw Error('Missing case fields or duplicate id')
  ids.add(item.id)
}
const plan = cases.flatMap(({ id }) => Array.from({ length: RUNS }, (_, trial) => ({ id, trial })))

// ---- provider: read a key, never print it ---------------------------------------
let key = null
if (!DRY) {
  const credFile = process.env.DSH_QUILL_CREDENTIALS ?? join(homedir(), '.dsh', '.credentials.yaml')
  const credText = fs.readFileSync(credFile, 'utf8')
  const candidates = [...new Set([...credText.matchAll(/(sk-[A-Za-z0-9_-]{16,})/g)].map((match) => match[1]))]
  for (const candidate of candidates) {
    const probe = await fetch('https://api.deepseek.com/v1/models', { headers: { authorization: `Bearer ${candidate}` } })
    if (probe.ok) {
      key = candidate
      break
    }
  }
  if (key === null) {
    console.log('没有可用的 key')
    process.exit(1)
  }
}

async function complete({ system, messages, maxTokens }) {
  if (DRY) return { text: '，先在本地跑一遍再推。', finish: 'stop' }
  const body = {
    model: MODEL,
    messages: [{ role: 'system', content: system }, ...messages],
    max_tokens: maxTokens,
    temperature: 1,
    stream: false,
  }
  const response = await fetch('https://api.deepseek.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 160)}`)
  const parsed = await response.json()
  const text = parsed?.choices?.[0]?.message?.content
  if (typeof text !== 'string') throw Error('Invalid generation response')
  const reason = parsed.choices[0].finish_reason ?? 'stop'
  if (!['stop','length'].includes(reason)) throw Error('Unexpected finish reason')
  return { text, finish: reason === 'length' ? 'max-tokens' : 'stop' }
}

// ---- one product-path run -------------------------------------------------------
async function runOnce(item, serial, calls) {
  const events = item.events
  let failed = false
  const outcome = text => ({
    status: failed ? 'failed' : generationStatus(calls, text),
    text: failed ? null : text,
    maxTokens: asked?.maxTokens ?? null,
  })
  const sessionId = `regress-${item.id}`
  const session = {
    id: sessionId,
    requestHeader: () => ({ config: { provider: 'deepseek', model: MODEL } }),
    snapshotEvents: () => events,
  }
  let asked = null
  let nextCandidates = null
  const ctx = {
    get: () => undefined,
    agents: { get: () => ({ session }) },
    llm: {
      async *stream(request) {
        asked = request
        const call = { reason: !calls.length ? 'initial' : request.system === __test.SENTENCE_RULES ? 'sentence' : 'retry' }
        calls.push(call)
        let response
        try {
          response = await complete({
            system: request.system,
            messages: request.messages.flatMap((message) =>
              typeof message.content === 'string'
                ? [{ role: message.role, content: message.content }]
                : message.content.map((block) => ({ role: message.role, content: String(block.text ?? '') })),
            ),
            maxTokens: request.maxTokens ?? 384,
          })
        } catch (error) {
          call.reply = error.name === 'AbortError' ? 'cancelled' : 'failed'
          failed = true
          yield { type: 'finish', reason: { kind: 'error', message: String(error?.message ?? error) } }
          return
        }
        const { text, finish } = response
        call.reply = finish === 'max-tokens' ? 'truncated' : replyKind(__test, text, KIND === 'compose')
        yield { type: 'text-delta', text }
        yield { type: 'finish', reason: { kind: finish } }
      },
    },
  }

  if (KIND === 'next') {
    // The ranking objective lives on this path only: `produceCompose` never calls
    // `rankCandidates()`, so a compose corpus cannot measure it.
    const answer = await __test.predict(
      ctx,
      { sessionId, draft: '', mode: 'next', locale: 'zh-CN', forced: '', route: { provider: 'deepseek', model: MODEL } },
      new AbortController().signal,
    )
    nextCandidates = Array.isArray(answer?.candidates) ? answer.candidates : []
    return outcome(nextCandidates[0] ?? null)
  }

  // `delta` is the streaming preview; only `final` means the product accepted the
  // text and would paint it. Reading deltas as the answer reported suggestions the
  // parser had already thrown away.
  let final = null
  await __test.produceCompose(ctx, {
    sessionId,
    session,
    events,
    draft: KIND === 'next' ? '' : item.draft,
    // Unique key per run, or a cache hit would replay the previous answer.
    key: `${sessionId}-${serial}-${Math.random().toString(36).slice(2, 8)}`,
    send: (event, payload) => {
      if (event === 'final') {
        // A next-message answer is a list of candidates, not one tail: the product
        // ranks them and shows the first. Measure the one the user would see.
        const candidates = Array.isArray(payload?.candidates) ? payload.candidates : null
        final = candidates === null ? String(payload?.text ?? '') : String(candidates[0] ?? '')
      }
      if (event === 'error') failed = true
    },
    locale: item.language === 'en' ? 'en' : 'zh-CN',
    forced: '',
    signal: new AbortController().signal,
    route: { provider: 'deepseek', model: MODEL },
  })
  return outcome(final)
}

// ---- run ------------------------------------------------------------------------
const rows = []
for (const item of cases) {
  for (let serial = 0; serial < RUNS; serial += 1) {
    const calls = []
    let result
    try { result = await runOnce(item, serial, calls) }
    catch (error) {
      const cancelled = error.name === 'AbortError' || calls.at(-1)?.reply === 'cancelled'
      result = { status: cancelled ? 'cancelled' : 'failed', text: null, maxTokens: null }
    }
    const failed = result.status === 'failed'
    rows.push({
      id: item.id, trial: serial, calls, status: result.status,
      language: item.language, goal: item.goal, pair: item.pair, axis: item.axis,
      ...(failed ? { error: 'generation' } : {}),
      transcript: __test.transcriptOf(item.events),
      path: item.path,
      kind: KIND,
      draft: item.draft,
      expected: item.expectedTail ?? '',
      text: result.text,
      flags: failed ? ['请求失败'] : incomplete.includes(result.status) ? [result.status] : flagsFor(item, result.text),
      agree: result.text === null || !item.expectedTail ? null : Number(overlap(item.expectedTail, result.text).toFixed(2)),
      maxTokens: result.maxTokens,
    })
  }
}

const group = new Map()
for (const row of rows) {
  if (!group.has(row.id)) group.set(row.id, [])
  group.get(row.id).push(row)
}

console.log(`\n${MODEL} · ${cases.length} 个用例 · 每例 ${RUNS} 次 · 语料 ${CORPUS}\n`)
for (const [id, runs] of group) {
  const first = runs[0]
  const draftTail = first.draft.replace(/\s+/g, ' ').slice(-26)
  console.log(`── ${id}  [${first.path}]  max_tokens=${first.maxTokens ?? '?'}`)
  console.log(`   草稿 …${draftTail}`)
  console.log(`   用户真打 …${first.expected.replace(/\s+/g, ' ').slice(0, 40)}`)
  for (const run of runs) {
    const text = run.error ? '(请求失败)' : run.text === null ? '(无建议)' : run.text.replace(/\s+/g, ' ').slice(0, 60)
    console.log(`   → ${text}   ${run.flags.length === 0 ? 'ok' : run.flags.join('/')}  重合=${run.agree}`)
  }
}

const tally = {}
for (const row of rows) for (const flag of row.flags) tally[flag] = (tally[flag] ?? 0) + 1
const compared = rows.filter(row => row.agree !== null)
const agreeAverage = compared.reduce((sum, row) => sum + row.agree, 0) / compared.length
console.log(`\n共 ${rows.length} 次输出：`)
for (const [flag, count] of Object.entries(tally)) console.log(`  ${flag}: ${count}`)
console.log(`  平均重合（只作参考）: ${compared.length ? agreeAverage.toFixed(2) : 'N/A'}`)

fs.writeFileSync(
  output,
  JSON.stringify({ suite, batch, kind: KIND, plan, dry: DRY, model: MODEL, build: __test.PLUGIN_BUILD, at: new Date().toISOString(), rows }, null, 2),
)
console.log('明细写入', output)
