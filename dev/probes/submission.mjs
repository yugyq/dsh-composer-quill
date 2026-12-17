// Test-only. One observer per visible editor. Never persist its state.
export function observeDraft(lifetime = 30_000, now = Date.now) {
  const rows = []
  const seen = new Set()
  // Remember recent echoes across finish(), never their text. A bounded history
  // cannot distinguish a never-seen delayed echo from a genuine new request.
  const recent = new Map()
  const echoKey = (scope, id) => JSON.stringify([scope, id])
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

  function expire() {
    if (!active) return
    // Background timers can fire late. Recheck synchronously before each action.
    const elapsed = now() - active.started
    if (elapsed < 0 || elapsed >= lifetime) stop('expired')
  }

  function reset(reason) {
    stop(reason)
    blocked = false
  }

  return {
    render(scope, pending = [], draft, attachments = []) {
      expire()
      files = attachments ?? []
      if (overflow) return
      if ((scope?.length ?? 0) > 256 || pending.length > 64 || pending.some(p => (p.requestId?.length ?? 0) > 256)) {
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
      const fresh = []
      for (const p of pending) {
        if (!p.requestId) continue
        const key = echoKey(scope, p.requestId)
        if (seen.has(key)) continue
        if (seen.size >= 128) {
          overflow = true
          stop('capacity')
          return
        }
        seen.add(key)
        if (!recent.has(key)) fresh.push(p)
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
      const linked = active.row
      clearTimeout(active.timer)
      active = null
      return linked
    },
    accept(scope, id, applied, before) {
      expire()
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
        active = { id, applied, row, timer, started: now(), before, files: [...files] }
      }
    },
    undo(scope, id) {
      expire()
      if (active && session === scope && active.id === id) stop('undone')
    },
    nativeUndo(text) {
      expire()
      if (!active) return
      if (active.submitted || active.applied !== text || typeof active.before !== 'string') stop('undo-uncertain')
      else active.undoIntent = true
    },
    input(empty) {
      expire()
      if (active?.submitted && !empty) stop('changed-after-submit')
      if (!empty) return
      if (!active?.submitted) reset('cleared')
    },
    submit(text) {
      expire()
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
      expire()
      if (active) stop(active.submitted ? 'missing-pending' : 'missing-submit')
      reset('finished')
      for (const key of seen) {
        recent.delete(key)
        recent.set(key, now())
        if (recent.size > 128) recent.delete(recent.keys().next().value)
      }
      for (const [key, at] of recent) {
        if (now() - at >= lifetime) recent.delete(key)
      }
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
  return classify(rows, receipts)
}

function classify(rows, receipts, confirmed) {
  const evidence = new Map()
  const key = r => JSON.stringify([r.session, r.request])
  const writes = new Map()
  const claims = new Map()
  const owners = new Map()
  const conflicts = new Set()
  for (const r of receipts) {
    if (r.source !== 'user' || r.op !== 'append' || !r.session || !r.request || !Number.isInteger(r.seq)) continue
    const slot = JSON.stringify([r.session, r.seq])
    const owner = owners.get(slot)
    if (owner && owner !== key(r)) {
      conflicts.add(owner)
      conflicts.add(key(r))
    }
    owners.set(slot, key(r))
    if (!writes.has(key(r))) writes.set(key(r), new Set())
    writes.get(key(r)).add(r.seq)
    if (confirmed) {
      const prior = evidence.get(key(r))
      // Conflicting duplicate payloads invalidate retention, not the write.
      if (prior === undefined) evidence.set(key(r), { fixture: r.caseId, kept: r.kept })
      else if (prior && (prior.fixture !== r.caseId || prior.kept !== r.kept)) evidence.set(key(r), null)
    }
  }
  for (const r of rows) {
    if (r.request) claims.set(key(r), (claims.get(key(r)) ?? 0) + 1)
  }
  const result = { unchanged: 0, edited: 0, undone: 0, unknown: 0, reasons: {} }
  for (const r of rows) {
    const n = writes.get(key(r))?.size ?? 0
    if (r.reason === 'undone' || r.reason === 'native-undo') result.undone++
    else if (n === 1 && !conflicts.has(key(r)) && claims.get(key(r)) === 1 && typeof r.edited === 'boolean') {
      confirmed?.(r, evidence.get(key(r)))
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

// Each row is one observed insertion. Display outcomes are pre-deduplicated
// upstream. A missing receipt cannot prove that the user did not send.
export function layers(rows, receipts, { shown, unknown = 0 }) {
  const accepted = rows.length
  if (![shown, unknown].every(n => Number.isSafeInteger(n) && n >= 0) || unknown > shown - accepted) {
    throw new RangeError('inconsistent display counts')
  }
  const retention = { kept: 0, absent: 0, unknown: 0 }
  const result = classify(rows, receipts, (row, evidence) => {
    if (evidence && Number.isSafeInteger(row.fixture) && row.fixture >= 0 &&
        row.fixture === evidence.fixture && typeof evidence.kept === 'boolean') {
      retention[evidence.kept ? 'kept' : 'absent']++
    } else retention.unknown++
  })
  const confirmed = result.unchanged + result.edited
  const checked = retention.kept + retention.absent
  return {
    acceptance: { shown, accepted, unknown, rate: shown > unknown ? accepted / shown : null },
    submission: { accepted, confirmed, undone: result.undone, unknown: result.unknown,
      confirmedShare: accepted ? confirmed / accepted : null },
    retention: { ...retention, checked, rate: checked ? retention.kept / checked : null },
  }
}
