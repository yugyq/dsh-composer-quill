// Keep generation outcomes separate from failures and missing observations.
export const noDisplay = ['silent', 'abstained', 'bare', 'filtered', 'skipped']
export const incomplete = ['truncated', 'cancelled']

export function replyKind(host, text, compose = true) {
  if (!text.trim()) return 'silent'
  if (!compose) return 'text'
  if (host.isSkipWord(text)) return 'bare'
  // Reuse the host's control-word parser including tolerant spelling.
  if (/^(?:[:：]|[a-z]{4,12}\s*[:：])/i.test(text.trimStart())) {
    const note = {}
    host.parseComposeReply(text, '', { note, allowTail: false })
    if (note.reason === 'skip') return 'abstained'
  }
  return 'text'
}

export function generationStatus(calls, text) {
  if (text?.trim()) return 'shown'
  const last = calls.at(-1)?.reply
  if (!last) return 'skipped'
  if (last === 'silent' && calls.some(call => call.reply === 'text')) return 'filtered'
  return last === 'text' ? 'filtered' : last
}
