/**
 * The funnel the capture rows were collected for: how many suggestions were produced,
 * how many reached the screen, and what happened to them (accepted / followed /
 * ignored). Reads the plugin's own log locally — nothing here talks to the network.
 *
 *   node dev/probes/funnel.mjs --check --strict-legacy  # fail on ambiguous historical IDs too
 *   node dev/probes/funnel.mjs                       # three weeks (the rotation keeps them)
 *   node dev/probes/funnel.mjs --days=1              # last 24 hours
 *   node dev/probes/funnel.mjs --build=0.33.24       # one plugin version
 *   DSH_COMPOSER_QUILL_LOG=/path/to.log node dev/probes/funnel.mjs
 *
 * Join key: the opaque suggestion `id`. Rows without it — anything
 * written before the id existed — are counted separately instead of being guessed at,
 * because `(sessionId, draftHash)` cannot tell two showings of the same draft apart.
 */
import { readFileSync, existsSync, statSync, writeSync } from 'node:fs'
import { observe, suggestionStage, visibleStats } from '../../host/suggestion-stats.js'
import { homedir } from 'node:os'
import { join } from 'node:path'

const arg = (name, fallback = null) => {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`))
  return hit === undefined ? fallback : hit.slice(name.length + 3)
}
// Read up to three weeks from the current log and its rotated copy.
const days = Number(arg('days', '21'))
const buildFilter = arg('build')
// `--check` prints only what a gate needs: the conflicts, and the reason for the exit
// status. The full report stays the default, because a person reading it wants the
// buckets, not one line.
const STRICT_LEGACY = process.argv.includes('--strict-legacy')
const CHECK = process.argv.includes('--check')
// Answers exactly one question: may there be no log here? It never softens a
// finding — a same-build conflict still exits 2 with this flag on.
const ALLOW_EMPTY = process.argv.includes('--allow-empty')
const base = process.env.DSH_COMPOSER_QUILL_LOG ?? join(homedir(), '.dsh', 'composer-quill.log')

// `rotateLog()` keeps exactly one backup, so those are the only two files that
// exist. `--days` trims by timestamp below; inventing `${base}.2` here would only
// suggest a window the Host never writes.
const files = [`${base}.1`, base]

if (!Number.isFinite(days) || days < 0) throw new Error('--days must be a nonnegative number')
const now = Date.now()
const cutoff = now - days * 86_400_000
const windowRows = []
for (const file of files) {
  if (!existsSync(file)) continue
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const text = line.trim()
    if (text === '' || text[0] !== '{') continue
    try {
      const row = JSON.parse(text)
      const at = Date.parse(row.at)
      if (!Number.isFinite(at) || at < cutoff || at > now) continue
      windowRows.push(row)
    } catch {
      // A half-written line at a rotation boundary: skip it, never crash the reader.
    }
  }
}

// Match the two sides before filtering. During an upgrade the browser
// can already be newer than the host that produced the suggestion.
const versions = new Map()
for (const row of windowRows) {
  if (!row.id || !row.build || !['capture', 'produced', 'beacon'].includes(row.event)) continue
  if (!versions.has(row.id)) versions.set(row.id, new Set())
  versions.get(row.id).add(row.build)
}
const mixed = new Set([...versions].filter(([, builds]) =>
  builds.size > 1 && (!buildFilter || builds.has(buildFilter))).map(([id]) => id))
const rows = windowRows.filter(row => !buildFilter || row.build === buildFilter)

// Nothing read is not a pass. A gate that returned 0 for a missing log would be
// green on every machine that never ran the plugin, which is worse than no gate.
if (rows.length === 0) {
  const present = files.filter((file) => existsSync(file))
  const why = present.length === 0
    ? `no log file at ${base}`
    : `no rows in the last ${days} days in ${present.join(', ')}${buildFilter === null ? '' : ` for build ${buildFilter}`}`
  // Synchronous write: process.exit() drops buffered pipe output.
  if (ALLOW_EMPTY) {
    writeSync(1, `funnel: nothing was measured — ${why} (allowed by --allow-empty)\nexit 0\n`)
    process.exit(0)
  }
  writeSync(1, `funnel: nothing was measured — ${why}\nexit 3 (pass --allow-empty where that is expected)\n`)
  process.exit(3)
}

const offers = new Map()
let captureWithoutId = 0
const restoredTaken = new Set()
const restoredShown = new Set()
const excluded = new Map()
const buildsWithShows = new Set()
let orphanAccepted = 0
let orphanIgnored = 0
const sameBuild = new Set()
const acrossBuilds = new Map()
const ambiguous = new Set()
const loads = new Map()
const outcomes = new Map()

// Before 0.33.24 the host joined a draft fingerprint to a process-local
// counter. A client module load is a possible boundary, not proof of restart.
// Keep conflict detection separate from the first-outcome display counters.
function checkOutcome(id, stage, row) {
  const build = typeof row.build === 'string' ? row.build.trim() : ''
  const legacy = /^0\.33\.(?:1[89]|2[0-3])$/.test(build) && /^[a-z0-9]+\.[a-z0-9]{1,7}-[1-9a-z][a-z0-9]{0,10}$/.test(id)
  const load = legacy ? loads.get(build) ?? 0 : 0
  if (!outcomes.has(id)) outcomes.set(id, new Map())
  const builds = outcomes.get(id)
  for (const [other, prev] of builds) {
    if (other === build || prev.stage === stage) continue
    if (!other || !build) sameBuild.add(id)
    else acrossBuilds.set(id, `${other} → ${build}`)
  }
  const prev = builds.get(build)
  if (prev && prev.stage !== stage) {
    if (prev.load === load) sameBuild.add(id)
    else ambiguous.add(id)
  }
  if (!prev || prev.load !== load) builds.set(build, { stage, load })
}

let noSuggestion = 0

for (const row of rows) {
  if (row.event === 'beacon' && row.stage === 'module' && row.build) {
    loads.set(row.build, (loads.get(row.build) ?? 0) + 1)
  }
  // The build filter excludes mixed IDs from the rates, not from checks
  // for two outcomes inside the selected build.
  const stage = suggestionStage(row)
  if (stage === 'accepted' || stage === 'ignored' || stage === 'followed') {
    const id = row.id
    if (typeof id === 'string' && id && (!id.startsWith('restored-') || id.startsWith('restored-v2-'))) {
      checkOutcome(id, stage, row)
    }
  }
  if (buildFilter && mixed.has(row.id)) continue
  if (row.event === 'capture' && (typeof row.id !== 'string' || row.id === '')) {
    // Written before the id existed: it counts nothing, but saying so keeps `produced: 0`
    // from looking like "capture is off".
    captureWithoutId += 1
    continue
  }
  const at = Date.parse(row.at)
  const offer = observe(offers, row, at, stage)
  if (stage === 'produced' && offer) {
    offer.produced = true
    offer.expectsShown = row.event === 'produced' || row.id.startsWith('q-')
    offer.captureBuild = row.build ?? null
    if (typeof row.path === 'string') offer.path = row.path
    continue
  }
  if (row.event === 'no-suggestion') {
    if (['cancelled','error','painted','empty-thread'].includes(row.status)) {
      excluded.set(row.status, (excluded.get(row.status) ?? 0) + 1)
    } else noSuggestion += 1
    continue
  }
  if (row.event === 'beacon') {
    // An empty id is not an id: the client reports it when the suggestion it dismissed
    // came from the local cache and never had one, and lumping those under '' would make
    // one phantom entry pretend to be every such dismissal.
    const id = typeof row.id === 'string' && row.id !== '' ? row.id : null
    if (stage === 'shown') {
      if (id?.startsWith('restored-')) restoredShown.add(id)
      if (id !== null && !id.startsWith('restored-')) {
        buildsWithShows.add(row.build ?? null)
      }
      continue
    }
    if (stage !== 'accepted' && stage !== 'followed' && stage !== 'ignored') continue
    // A suggestion restored from the client cache never reached the host, so it can
    // never have a capture row: counting it as unpaired would blame capture for
    // something it was never asked about.
    if (typeof row.id === 'string' && row.id.startsWith('restored-')) {
      if (stage !== 'ignored') restoredTaken.add(id)
      continue
    }
    if (id === null) {
      if (stage === 'accepted') orphanAccepted += 1
      else orphanIgnored += 1
      continue
    }
    if (offer.outcome === 'ignored' && stage === 'ignored') {
      offer.reason ??= typeof row.reason === 'string' ? row.reason : 'unknown'
    }
  }
}

// A known conflict always wins, even if another load of this ID is ambiguous.
for (const id of sameBuild) ambiguous.delete(id)

// Restores have their own legacy counters. A lone undo is not an orphan outcome.
const entries = [...offers].filter(([id, offer]) =>
  !id.startsWith('restored-') && (offer.produced || offer.outcome || offer.shown !== null)
).map(([, offer]) => offer)
const matched = entries.filter((entry) => entry.produced)
const displayed = entries.filter((entry) => entry.shown)
const displayedProduced = matched.filter((entry) => entry.shown).length
const comparableProduced = matched.filter((entry) => entry.expectsShown || buildsWithShows.has(entry.captureBuild))
const orphans = entries.filter((entry) => !entry.produced && !entry.shown)
// Older logs contain outcomes and captures only. Their rates are per produced
// suggestion. Once show records are available, use actual observed impressions.
const hasShown = displayed.length > 0 || matched.some(entry => entry.expectsShown)
const measured = hasShown ? displayed : matched
const denominatorLabel = hasShown ? 'shown' : 'produced'
const denominator = hasShown ? displayed.length : matched.length
const sum = (list, field) => list.reduce((total, entry) => total + Number(entry.outcome === field), 0)
const produced = matched.length
const accepted = sum(measured, 'accepted')
const followed = sum(measured, 'followed')
const ignored = sum(measured, 'ignored')
const taken = accepted + followed
const silent = measured.filter((entry) => !entry.outcome).length
const orphanTaken = sum(orphans, 'accepted') + sum(orphans, 'followed')
const pct = (part, whole) => (whole === 0 ? '—' : `${((part / whole) * 100).toFixed(1)}%`)

const reasons = Object.create(null)
for (const entry of measured) {
  if (entry.outcome === 'ignored') reasons[entry.reason] = (reasons[entry.reason] ?? 0) + 1
}

if (!CHECK) {
console.log(`log: ${files.filter((file) => existsSync(file)).join(', ') || '(none)'}`)
console.log(`mixed builds    ${mixed.size} ${buildFilter ? '(excluded)' : '(included)'}`)
console.log(`rows read: ${rows.length}`)
console.log('')
console.log(`produced        ${produced}`)
console.log(`shown           ${displayed.length}`)
if (hasShown) {
  const comparableShown = comparableProduced.filter((entry) => entry.shown).length
  console.log(`  show rate     ${pct(comparableShown, comparableProduced.length)} (${comparableShown}/${comparableProduced.length} produced ids in builds with show records)`)
  console.log(`  without production ${displayed.length - displayedProduced} (shown before completion, or no production row in range)`)
  const outcomesWithoutShow = entries.filter((entry) => !entry.shown && entry.outcome).length
  if (outcomesWithoutShow > 0) console.log(`  outcomes without a show record: ${outcomesWithoutShow}`)
} else {
  console.log('No show records in range. Historical outcome rates below use produced suggestions.')
}
console.log(`  accepted      ${accepted}   (${pct(accepted, denominator)} of ${denominatorLabel})`)
console.log(`  followed      ${followed}   (${pct(followed, denominator)} of ${denominatorLabel})`)
console.log(`  ignored       ${ignored}   (${pct(ignored, denominator)} of ${denominatorLabel})`)
console.log(`  silent        ${silent}   (${denominatorLabel} ids with no recorded outcome)`)
console.log(`no-suggestion   ${noSuggestion}`)
for (const [status, count] of excluded) console.log(`  ${status.padEnd(14)}${count} (excluded)`)
const reversed = displayed.filter(entry => entry.outcome === 'accepted' && entry.undone).length
console.log(`undone          ${reversed} (explicit undo after visible acceptance)`)
console.log('')
console.log(`acceptance              ${pct(accepted, denominator)}`)
console.log(`acceptance + followed   ${pct(taken, denominator)}`)

// Per path: the three code paths ask the model different questions, so their rates are
// only comparable inside one row.
const paths = new Map()
for (const entry of measured) {
  const key = entry.path ?? '(unknown)'
  if (!paths.has(key)) paths.set(key, { count: 0, accepted: 0, followed: 0, ignored: 0 })
  const row = paths.get(key)
  row.count += 1
  if (entry.outcome) row[entry.outcome]++
}
if (paths.size > 0) {
  console.log('')
  console.log('by path:')
  console.log(`  ${'path'.padEnd(10)} ${denominatorLabel.padStart(9)} ${'accepted'.padStart(9)} ${'followed'.padStart(9)} ${'ignored'.padStart(8)}  taken`)
  for (const [key, row] of [...paths.entries()].sort((a, b) => b[1].count - a[1].count)) {
    const took = row.accepted + row.followed
    console.log(`  ${key.padEnd(10)} ${String(row.count).padStart(9)} ${String(row.accepted).padStart(9)} ${String(row.followed).padStart(9)} ${String(row.ignored).padStart(8)}  ${pct(took, row.count)}`)
  }
}
}

if (CHECK) {
  console.log(`funnel: ${rows.length} rows, ${produced} produced, ${sameBuild.size} same-build conflicts`)
}

if (ambiguous.size) {
  console.log(`ambiguous legacy ids: ${ambiguous.size} (module loads between outcomes, reuse possible; ${STRICT_LEGACY ? 'strict: exit 2' : 'warning, use --strict-legacy to fail'})`)
  if (STRICT_LEGACY) process.exitCode = 2
}
const conflictTotal = new Set([...sameBuild, ...acrossBuilds.keys()]).size
if (conflictTotal > 0) {
  const sample = [...sameBuild].slice(0, 3).join(', ')
  const crossSample = [...acrossBuilds].slice(0, 3).map(([id, pair]) => `${id} (${pair})`).join(', ')
  console.log('')
  console.log(`conflicting ids: ${conflictTotal} (more than one stage for one id; kept the first)`)
  if (sameBuild.size > 0) {
    console.log(`  same build: ${sameBuild.size}  e.g. ${sample}`)
    // Two stages from one build is not a rotation artefact: the client promised one
    // resolution per showing. Whoever runs this decides what to do, so say it in the
    // exit status instead of leaving it to a human reading the paragraph.
    console.log('  → a suggestion resolved twice within one build; exit 2')
    process.exitCode = 2
  }
  if (acrossBuilds.size > 0) console.log(`  across an upgrade: ${acrossBuilds.size}  e.g. ${crossSample}`)
}
if (!CHECK && (restoredTaken.size || restoredShown.size)) {
  console.log('')
  console.log(`restored from cache: ${restoredTaken.size} taken · ${restoredShown.size} shown · ${[...restoredTaken].filter(id => offers.get(id)?.undone).length} undone (old IDs may repeat)`)
}
if (!CHECK && captureWithoutId > 0) {
  console.log('')
  console.log(`capture rows from before the id existed: ${captureWithoutId} (cannot be paired; restart DSH to get ids)`)
}
if (!CHECK && orphans.length > 0) {
  console.log('')
  console.log(`unpaired: ${orphans.length} ids taken or ignored with no capture row (capture was off, or the row rotated away)`)
  console.log(`  accepted/followed among them: ${orphanTaken}`)
}
if (!CHECK && Object.keys(reasons).length > 0) {
  console.log('')
  console.log('ignored by reason:')
  for (const [reason, count] of Object.entries(reasons).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${reason.padEnd(14)} ${count}`)
  }
}
const unlabelled = orphanAccepted + orphanIgnored
if (!CHECK && unlabelled > 0) {
  console.log('')
  console.log(`rows without an id: ${unlabelled} (written before the id existed; not counted above)`)
}
// Keep historical rates and exit codes above. These comparable views use
// the CLI window, independent of the user's local usage-reset timestamp.
if (!CHECK) {
  console.log('\nvisible suggestions since 0.35.8 (CLI window, no usage reset, mixed builds excluded)')
  for (const source of ['ordinary', 'restored', 'all']) {
    const stats = visibleStats(offers, cutoff, source)
    const unknown = stats.shown - stats.accepted - stats.followed - stats.ignored
    const rate = unknown === stats.shown ? '—' : pct(stats.accepted, stats.shown)
    console.log(`  ${source}: ${stats.accepted}/${stats.shown} accepted (${rate}), ${stats.followed} followed, ${stats.ignored} ignored, ${unknown} unknown, ${stats.undone} undone`)
  }
}
const newest = files.map((file) => (existsSync(file) ? statSync(file).mtime : null)).filter(Boolean).sort((a, b) => a - b).pop()
if (!CHECK && newest !== undefined) console.log(`\nnewest file written: ${newest.toISOString()}`)
