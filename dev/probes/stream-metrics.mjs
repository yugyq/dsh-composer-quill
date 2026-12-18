// Chat Completions SSE. Arrival of a complete text event is not UI visibility.
export async function streamMetrics(body, started, now = () => performance.now()) {
  let firstByteMs = null
  let ttftMs = null
  let usage = null
  const decoder = new TextDecoder()
  let buffer = ''
  const data = []
  for await (const chunk of body) {
    if (!chunk.length) continue
    const elapsed = now() - started
    firstByteMs ??= elapsed
    buffer += decoder.decode(chunk, { stream: true })
    let lf
    while ((lf = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, lf).replace(/\r$/, '')
      buffer = buffer.slice(lf + 1)
      if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
      if (line || !data.length) continue
      const raw = data.splice(0).join('\n')
      if (raw === '[DONE]') return { firstByteMs, ttftMs, usage }
      const event = JSON.parse(raw)
      if (event.error) throw Error('SSE error')
      if (event.usage) usage = event.usage
      const content = event.choices?.[0]?.delta?.content
      if (typeof content === 'string' && content.length) ttftMs ??= elapsed
    }
  }
  throw Error('Incomplete SSE response')
}
