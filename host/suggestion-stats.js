// I/O and window selection belong to the caller. Retain no raw log rows.
const stages = new Set(['shown', 'accepted', 'adopted', 'ignored', 'followed', 'undone'])

// Older clients required optional text capture to count impressions.
export function supported(build) {
  const [major, minor, patch] = String(build).split('.').map(Number)
  return major > 0 || (major === 0 && (minor > 35 || (minor === 35 && patch >= 8)))
}

export function suggestionStage(row) {
  if (row.event === 'produced' || row.event === 'capture') return 'produced'
  if (row.event !== 'beacon') return null
  const stage = row.stage ?? row.event2
  return stage === 'adopted' ? 'accepted' : stages.has(stage) ? stage : null
}

// First outcome wins in file order, even if it reached disk before the
// corresponding impression. Diagnostics may inspect conflicting later rows.
export function observe(offers, row, at, stage = suggestionStage(row)) {
  const { id, build } = row
  if (!stage || !id || typeof id !== 'string') return null
  let offer = offers.get(id)
  if (!offer) {
    offer = { build, eligible: supported(build), mixed: false, shown: null, outcome: null, undone: false }
    offers.set(id, offer)
  } else if (offer.build !== build) {
    offer.mixed = true
    if (!offer.eligible) offer.eligible = supported(build)
  }
  if (stage === 'shown') offer.shown ??= at
  else if (stage === 'undone') offer.undone = true
  else if (stage !== 'produced' && !offer.outcome) {
    offer.outcome = stage
    offer.outcomeBuild = typeof build === 'string' ? build.trim() : ''
  }
  return offer
}

export function visibleStats(offers, cutoff, source = 'all') {
  const stats = { shown: 0, accepted: 0, ignored: 0, followed: 0, undone: 0, restored: 0, mixed: 0 }
  for (const [id, offer] of offers) {
    if (!offer.eligible || offer.shown === null || offer.shown < cutoff) continue
    const restored = id.startsWith('restored-')
    // Older restore IDs could be reused across reloads.
    if (restored && !id.startsWith('restored-v2-')) continue
    if (source === 'restored' && !restored || source === 'ordinary' && restored) continue
    if (offer.mixed) { stats.mixed++; continue }
    stats.shown++
    if (restored) stats.restored++
    if (offer.outcome) stats[offer.outcome]++
    if (offer.outcome === 'accepted' && offer.undone) stats.undone++
  }
  return stats
}
