// Keep generation outcomes separate from failures and missing observations.
export const noDisplay = ['silent', 'abstained', 'bare', 'filtered', 'skipped']
export const incomplete = ['truncated', 'cancelled']

export function replyKind(host, text, compose = true) {
  if (!text.trim()) return 'silent'
  if (!compose) return 'text'
  if (host.isSkipWord(text)) return 'bare'
  const kind = host.controlOf(text.trimStart())?.kind
  if (kind === 'skip') return 'abstained'
  if (kind === 'malformed') return 'malformed'
  return 'text'
}

export function generationStatus(calls, text) {
  if (text?.trim()) return 'shown'
  const last = calls.at(-1)?.reply
  if (!last) return 'skipped'
  if (last === 'silent' && calls.some(call => call.reply === 'text')) return 'filtered'
  return last === 'text' || last === 'malformed' ? 'filtered' : last
}
