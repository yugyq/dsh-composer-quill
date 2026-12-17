// Test-only. One observer per visible editor. Never persist its state.
export function observeDraft(lifetime = 30_000) {
  const rows = []
  const seen = new Set()
  // Per-editor prototype limits. Overload must not produce a partial denominator.
  const tooLarge = value => typeof value !== 'string' || value.length > 16_384
  let files = []
  let overflow = false
  let active = null
  let session
  let blocked = false

  function stop(reason) {
    if (active) active.row.reason = reason
    if (active) clearTimeout(active.timer)
    active = null
  }

  function reset(reason) {
    stop(reason)
    blocked = false
  }

  return {
    render(scope, pending = [], draft, attachments = []) {
      files = attachments ?? []
      if (overflow) return
      if (pending.length > 64 || pending.some(p => (p.requestId?.length ?? 0) > 256)) {
        overflow = true
        stop('capacity')
        return
      }
      if (scope !== session) {
        reset('session-change')
        session = scope
      }
      if (active?.undoIntent && draft !== active.applied) {
        stop(draft === active.before ? 'native-undo' : 'undo-uncertain')
      }
      const fresh = pending.filter(p => p.requestId && !seen.has(p.requestId))
      for (const p of fresh) {
        if (seen.size >= 128) {
          overflow = true
          stop('capacity')
          return
        }
        seen.add(p.requestId)
      }
      if (!fresh.length) {
        if (draft === '' && !active?.submitted) reset('cleared')
        return
      }
      blocked = false
      if (!active?.submitted) {
        stop('unlinked-submit')
        return
      }
      const [item] = fresh
      if (fresh.length !== 1 || item.text !== active.submitted ||
          (item.attachments?.length ?? 0) !== active.files.length) {
        stop('ambiguous-submit')
        return
      }
      Object.assign(active.row, {
        request: item.requestId,
        edited: active.applied !== item.text,
        reason: 'missing-receipt',
      })
      clearTimeout(active.timer)
      active = null
    },
    accept(scope, id, applied, before) {
      if (overflow || rows.length >= 64) {
        overflow = true
        stop('capacity')
        return
      }
      if (active) {
        stop('multiple')
        blocked = true
      }
      const row = { session: scope, reason: 'missing-submit' }
      rows.push(row)
      if (blocked) row.reason = 'multiple'
      else if (!scope || scope !== session || !id || !applied) row.reason = 'invalid'
      else if (tooLarge(applied) || (before != null && tooLarge(before)) ||
               files.length > 32 || files.some(file => typeof file !== 'string' || file.length > 256)) {
        row.reason = 'oversized'
      } else {
        const timer = setTimeout(() => stop('expired'), lifetime)
        active = { id, applied, row, timer, before, files: [...files] }
      }
    },
    undo(scope, id) {
      if (active && session === scope && active.id === id) stop('undone')
    },
    nativeUndo(text) {
      if (!active) return
      if (active.submitted || active.applied !== text || typeof active.before !== 'string') stop('undo-uncertain')
      else active.undoIntent = true
    },
    input(empty) {
      if (active?.submitted && !empty) stop('changed-after-submit')
      if (!empty) return
      if (!active?.submitted) reset('cleared')
    },
    submit(text) {
      if (active?.undoIntent) stop('undo-uncertain')
      if (active && (active.files.length !== files.length || active.files.some((f,i) => f !== files[i]))) {
        stop('attachment-change')
      }
      if (active?.submitted || !text || tooLarge(text)) stop('ambiguous-submit')
      if (active) active.submitted = text
    },
    reset,
    // End of this bounded observation window. Do not serialize these rows to disk.
    finish() {
      if (active) stop(active.submitted ? 'missing-pending' : 'missing-submit')
      reset('finished')
      seen.clear()
      files = []
      if (overflow) {
        rows.length = 0
        throw new Error('discard incomplete observation batch')
      }
      return rows.splice(0)
    },
  }
}

// Close a finite batch only once both sides have been observed. Arrival order
// does not matter. Multiple contenders invalidate all claims on that receipt.
export function summarize(rows, receipts) {
  const key = r => JSON.stringify([r.session, r.request])
  const writes = new Map()
  const claims = new Map()
  for (const r of receipts) {
    if (r.source !== 'user' || r.op !== 'append' || !r.session || !r.request || !Number.isInteger(r.seq)) continue
    if (!writes.has(key(r))) writes.set(key(r), new Set())
    writes.get(key(r)).add(r.seq)
  }
  for (const r of rows) {
    if (r.request) claims.set(key(r), (claims.get(key(r)) ?? 0) + 1)
  }
  const result = { unchanged: 0, edited: 0, undone: 0, unknown: 0, reasons: {} }
  for (const r of rows) {
    const n = writes.get(key(r))?.size ?? 0
    if (r.reason === 'undone' || r.reason === 'native-undo') result.undone++
    else if (n === 1 && claims.get(key(r)) === 1 && typeof r.edited === 'boolean') {
      if (r.edited) result.edited++
      else result.unchanged++
    } else {
      const reason = n ? 'ambiguous-receipt' : r.reason
      result.unknown++
      result.reasons[reason] = (result.reasons[reason] ?? 0) + 1
    }
  }
  return result
}
