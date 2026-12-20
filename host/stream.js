// Live deltas are a provisional preview. Buffer a possible REWRITE marker
// until its mode is known, then reconcile with the authoritative parsed reply.
export function createComposeStream({ send, suggestionId, sessionId, receivedAt, progress, trace, controlOf, isSentinel, echoesDraft }) {
  let path = 'main'
  let head = ''
  let mode = null
  let waitForFinal = false
  let previous = ''
  const marker = /^rewrite\s*[:：]\s*/i
  // A control word or legacy JSON wrapper may declare a rewrite. Wait for
  // the parser to choose the authoritative mode before making it actionable.
  const structured = /^(?:\{|\x60{3})/
  function emit(text) {
    // A bracket can start a split redaction placeholder. Keep the remaining
    // bytes private until the final parser has checked the whole reply.
    if (text.includes('[')) waitForFinal = true
    // A closing or length clause can span deltas. Hold its start until the
    // final append parser decides whether it belongs to the suggestion.
    if (mode === 'append' && !waitForFinal) {
      const preview = previous + text
      if (/(?:^|[，,。.!！?？；;\n])\s*(?:谢|非常感谢|多谢|(?:请)?(?:控制在|不超过|限制在|限于|最多|至少|限)|[0-9０-９]|thank|(?:in |keep it )?(?:under|within|at most|no more than|up to))/i.test(preview)) waitForFinal = true
      previous = preview.slice(-32)
    }
    if (!waitForFinal && text !== '') send('delta', { text })
  }
  function decide() {
    if (isSentinel(head)) {
      send('retract', { mode: 'append' })
      return
    }
    const cleaned = head.trimStart()
    // Suppress the entire response, even when more text follows the control.
    const control = controlOf(cleaned)
    if (control?.kind === 'skip' || control?.kind === 'malformed') {
      mode = 'append'
      waitForFinal = true
      head = ''
      return
    }
    mode = control || structured.test(cleaned) ? 'full' : 'append'
    if (mode === 'full' || echoesDraft(cleaned)) waitForFinal = true
    send('start', { mode })
    emit(cleaned)
    head = ''
  }

  function start(branch, holdPreview = false) {
    path = branch
    const startedAt = Date.now()
    let logged = false
    if (progress) progress.path = path
    return delta => {
      if (!delta) return
      if (holdPreview) waitForFinal = true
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
      // Keep the entire possible control prefix until its closing colon.
      if (/^(?:[:：]\s*)+(?:[a-z]{1,12}\s*)?$/i.test(lead)) return
      if (marker.test(lead) || (lead.length >= 12 && !/^[a-z]{4,12}\s*$/i.test(lead))) decide()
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

  function retry() {
    // Forget both undecided bytes and anything already painted by this attempt.
    head = ''
    if (mode !== null) send('retract', { mode: 'append' })
    mode = null
    waitForFinal = false
    previous = ''
  }

  function fallback() {
    send('retract', { mode: 'append' })
    mode = 'append'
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

  return { start, finishFirst, retry, fallback, finish, get path() { return path } }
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
