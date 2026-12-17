// Isolated client probe. One observation at a time, no history replay.
import { retainedAppend } from './retention.mjs'

export function localRetention(lifetime = 30000, now = Date.now) {
  let active
  let scope
  let bound = false

  function clear() {
    if (active) clearTimeout(active.timer)
    active = undefined
  }

  function live() {
    if (!active) return
    const elapsed = now() - active.start
    if (elapsed < 0 || elapsed >= lifetime) clear()
    return active
  }

  function change(source) {
    const state = live()
    if (!state) return
    const delta = source.getSnapshot().change
    if (delta.kind === 'replace') return clear()
    if (!state.submitted || delta.kind !== 'append') return
    for (const entry of delta.entries) {
      if (entry.type !== 'event' || entry.event.type !== 'user/message') continue
      const { seq, data } = entry.event
      if (data.source?.kind !== 'user') continue
      const request = data.source.rpcId
      if (!request || !Number.isSafeInteger(seq) || seq < 0) return clear()
      // Once both sides agree, another page can append its own message.
      // Reused IDs, non-increasing sequences and unlinked writes stay ambiguous.
      if (state.write) {
        if (state.request && request !== state.request && seq > state.write.seq) continue
        return clear()
      }
      if (state.request && state.request !== request) return clear()
      state.write = { request, seq, kept: retainedAppend(state.before, state.applied, data.content) }
      // The echo can arrive later. Only the decision and identity are needed.
      state.before = state.applied = undefined
    }
  }

  return {
    bind(binding) {
      clear()
      scope = binding?.sessionId
      const source = binding?.eventSource
      if (!source || !scope) return
      let open = true
      const unsubscribe = source.subscribe(() => {
        if (!open) return
        try { change(source) } catch { clear() }
      })
      bound = true
      return () => {
        open = bound = false
        clear()
        unsubscribe()
      }
    },
    accept(session, before, applied) {
      if (live()) return clear()
      if (!bound || session !== scope || typeof before !== 'string' || !before ||
          typeof applied !== 'string' || !applied.startsWith(before) || applied.length > 16384) return
      active = { before, applied, start: now(), timer: setTimeout(clear, lifetime) }
    },
    submit() {
      const state = live()
      if (!state || state.submitted) return clear()
      state.submitted = true
    },
    link(rows) {
      const state = live()
      const [row] = rows
      if (!state?.submitted || state.request || rows.length !== 1 || row.session !== scope ||
          !row.request || (state.write && state.write.request !== row.request)) return clear()
      state.request = row.request
    },
    ready() {
      const state = live()
      return !!(state?.request && state.write)
    },
    finish() {
      const state = live()
      const result = state?.write && state.request === state.write.request
        ? { confirmed: true, kept: state.write.kept }
        : { confirmed: false, kept: null }
      clear()
      return result
    },
    clear,
  }
}
