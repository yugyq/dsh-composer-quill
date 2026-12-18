// node dev/probes/measure-ttft.mjs <events.json> --online
import { streamMetrics } from './stream-metrics.mjs'

import fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

if (!process.argv.includes('--online')) throw Error('Paid probe requires --online')
const host = await import(new URL('../../index.js', import.meta.url).href)
const { transcriptOf, sessionDigest, styleProfile, composePrompt, COMPOSE_RULES } = host.__test

const file = process.argv.slice(2).find(arg => !arg.startsWith('--'))
const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
const events = raw.map((entry) => {
  const content = [{ type: 'text', text: String(entry.text ?? '') }]
  return entry.type === 'user/message'
    ? { type: entry.type, data: { content } }
    : { type: entry.type, data: { message: { content } } }
})
const nonce = ` #${Date.now().toString(36)}`
const keyFile = process.env.DSH_QUILL_CREDENTIALS ?? join(homedir(), '.dsh', '.credentials.yaml')
const keys = [...fs.readFileSync(keyFile, 'utf8').matchAll(/sk-[A-Za-z0-9]{10,}/g)].map((hit) => hit[0])

for (const budget of [3200, 9600, 38400]) {
  const prompt = composePrompt({
    draft: '这个接口返回的是空数组，帮我看下是不是' + nonce,
    context: transcriptOf(events, { rows: 400, chars: budget }),
    digest: sessionDigest(events),
    style: styleProfile(events),
    assistant: '好，我先把仓库里那个读取函数改成返回完整响应体。',
    settingLanguage: 'zh',
  })
  const started = performance.now()
  try {
    const response = await fetch('https://api.deepseek.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${keys[0]}`, accept: 'text/event-stream' },
      body: JSON.stringify({
        model: 'deepseek-flash',
        max_tokens: 24,
        stream: true,
        stream_options: { include_usage: true },
        messages: [
          { role: 'system', content: COMPOSE_RULES },
          { role: 'user', content: prompt },
        ],
      }),
    })
    if (!response.ok) throw Error('HTTP failure')
    const metrics = await streamMetrics(response.body, started)
    console.log(JSON.stringify({ budgetChars: budget, promptChars: prompt.length + COMPOSE_RULES.length,
      ...metrics, totalMs: performance.now() - started }))
  } catch {
    console.log(JSON.stringify({ budgetChars: budget, error: 'request-or-stream', ttftMs: null }))
    process.exitCode = 1
  }
}
