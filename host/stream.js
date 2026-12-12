// Live deltas are a provisional preview. Buffer a possible REWRITE marker
// until its mode is known, then reconcile with the authoritative parsed reply.
export function createComposeStream({ send, suggestionId, sessionId, receivedAt, progress, trace, isSentinel }) {
  let path = 'main'
  let head = ''
  let mode = null
  const marker = /^rewrite\s*:\s*/i
  function emit(text) {
    if (text !== '') send('delta', { text })
  }
  function decide() {
    if (isSentinel(head)) {
      send('retract', { mode: 'append' })
      return
    }
    const cleaned = head.trimStart()
    mode = marker.test(cleaned) ? 'full' : 'append'
    send('start', { mode })
    emit(cleaned.replace(marker, ''))
    head = ''
  }

  function start(branch) {
    path = branch
    const startedAt = Date.now()
    let logged = false
    if (progress) progress.path = path
    return delta => {
      if (!delta) return
      if (!logged) {
        logged = true
        trace('first-delta', {
          sessionId, path, late: progress?.settled === true,
          queueMs: receivedAt === undefined ? null : startedAt - receivedAt,
          modelMs: Date.now() - startedAt,
          chars: path === 'short' ? Array.from(delta).length : delta.length,
          ...(path === 'short' ? { painted: false } : {}),
        })
      }
      // Short replies are measured but never painted before validation.
      if (path === 'short') return
      if (mode !== null) return emit(delta)
      head += delta
      const lead = head.trimStart()
      if (marker.test(lead) || lead.length >= 12) decide()
    }
  }

  function finishFirst(reply) {
    if (progress) {
      progress.finish = reply.finish?.kind ?? null
      progress.chars = Array.from(reply.text ?? '').length
      progress.reasoning = reply.reasoning ?? 0
      if (progress.settled) {
        trace('stream-late', { path, status: 'late', chars: progress.chars, reasoning: progress.reasoning, finish: progress.finish })
      }
    }
    if (path === 'main' && mode === null) decide()
  }

  function fallback() {
    send('retract', { mode: 'append' })
    mode = 'append'
    return emit
  }

  function finish(result) {
    if (result.reason === 'echo') return send('done', { reason: 'echo' })
    if (result.text === null) {
      send('start', { mode: 'full' })
      send('done', { reason: 'unchanged' })
      return
    }
    const finalMode = result.mode ?? 'append'
    if (mode !== finalMode) send('start', { mode: finalMode })
    send('final', { text: result.text, mode: finalMode, id: suggestionId })
    send('done', result.fallback ? { fallback: result.fallback } : { mode: finalMode })
  }

  return { start, finishFirst, fallback, finish, get path() { return path } }
}

/** Replay a cached compose result as the stream the browser expects. */
export function replayCompose(send, hit, cleanDraft) {
  if (typeof hit.text !== 'string') {
    send('start', { mode: 'full' })
    send('done', { reason: hit.reason ?? 'unchanged', cached: true })
    return
  }
  const appendMode = hit.mode === 'append' || hit.fallback === 'sentence'
  if (appendMode) {
    send('start', { mode: 'append' })
    const base = cleanDraft.replace(/\s+$/, '')
    const tail = hit.text.startsWith(base) ? hit.text.slice(base.length) : hit.text
    if (tail !== '') send('delta', { text: tail })
  } else {
    send('start', { mode: 'full' })
    send('delta', { text: hit.text })
  }
  send('final', { text: hit.text, mode: appendMode ? 'append' : 'full', cached: true })
  send('done', { fallback: hit.fallback ?? null, cached: true })
}

/** Server-sent-event frame writer for one response. */
export function sseWriter(res) {
  return (event, data) => {
    if (res.writableEnded || res.destroyed) return
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }
}
