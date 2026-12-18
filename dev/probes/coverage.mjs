// Compare planned trials. Never assign a new index after filtering failures.
import { incomplete, noDisplay } from './outcomes.mjs'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const [a, b, flag] = process.argv.slice(2)
assert.ok(a && b && (!flag || flag === '--json'), 'coverage.mjs <base> <candidate> [--json]')
function load(file) {
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  const rows = Array.isArray(saved) ? saved : saved.rows
  const plan = saved.plan ?? rows
  const metadata = [saved.suite, saved.batch, saved.kind, saved.dry, saved.mock, saved.reference, saved.model]
  const index = list => {
    const map = new Map()
    for (const row of list) {
      assert.ok(typeof row.id === 'string' && row.id.length, 'missing id')
      const trial = row.trial ?? null
      assert.ok(trial === null || (Number.isSafeInteger(trial) && trial >= 0), 'bad trial')
      if (saved.kind && row.kind) assert.equal(row.kind, saved.kind, 'inconsistent row kind')
      const key = JSON.stringify([row.id, row.kind ?? saved.kind ?? null, trial])
      assert.ok(!map.has(key), 'duplicate or ambiguous legacy trial')
      map.set(key, row)
    }
    return map
  }
  const planned = index(plan)
  const byKey = index(rows)
  for (const key of byKey.keys()) assert.ok(planned.has(key), 'unplanned result')
  return { planned, byKey, metadata }
}

const left = load(a)
const right = load(b)
assert.deepEqual(left.metadata, right.metadata, 'suite, batch, kind, run mode and grading configuration must agree')
const trials = new Map([...left.planned, ...right.planned])
const modes = new Map()
for (const row of trials.values()) {
  const legacy = row.trial == null
  assert.ok(!modes.has(row.id) || modes.get(row.id) === legacy, 'cannot pair numbered and legacy trials')
  modes.set(row.id, legacy)
}

const rate = (part, total) => total ? part / total : null
function arm() {
  return { missing: 0, failed: 0, unknown: 0, shown: 0,
    ...Object.fromEntries([...noDisplay, ...incomplete].map(key => [key, 0])),
    gradeFailed: 0, graded: 0, hard: 0 }
}
const valid = row => !row.error && Number.isFinite(row.overall) && row.overall >= 0 && row.overall <= 5
function count(stats, row) {
  if (!row) { stats.missing++; return }
  if (row.status === 'failed' || (row.error && row.triggered !== true)) { stats.failed++; return }
  if (incomplete.includes(row.status)) { stats[row.status]++; return }
  if (row.status === 'unknown') { stats.unknown++; return }
  const shown = row.triggered ?? (typeof row.suggestion === 'string' ? !!row.suggestion.trim() : undefined)
  if (shown === false) {
    if (!noDisplay.includes(row.status)) { stats.unknown++; return }
    stats[row.status]++
    return false
  }
  if (shown !== true) { stats.unknown++; return }
  stats.shown++
  if (!valid(row)) {
    stats.gradeFailed++
    return true
  }
  stats.graded++
  if (row.overall <= 2) stats.hard++
  return true
}
const report = { planned: trials.size, base: arm(), next: arm(), both: 0, neither: 0,
  onlyBase: 0, onlyNext: 0, onlyBaseHard: 0, onlyNextHard: 0, unavailable: 0, scored: 0, baseHard: 0, nextHard: 0 }
for (const key of trials.keys()) {
  const x = left.byKey.get(key)
  const y = right.byKey.get(key)
  const l = count(report.base, x)
  const r = count(report.next, y)
  if (l === undefined || r === undefined) report.unavailable++
  else if (l && r) {
    report.both++
    if (!valid(x) || !valid(y)) continue
    report.scored++
    if (x.overall <= 2) report.baseHard++
    if (y.overall <= 2) report.nextHard++
  } else if (l) {
    report.onlyBase++
    if (valid(x) && x.overall <= 2) report.onlyBaseHard++
  } else if (r) {
    report.onlyNext++
    if (valid(y) && y.overall <= 2) report.onlyNextHard++
  } else report.neither++
}
for (const side of [report.base, report.next]) {
  side.triggerRate = rate(side.shown, noDisplay.reduce((n, key) => n + side[key], side.shown))
  side.hardRateTriggered = rate(side.hard, side.graded)
}
report.baseHardRate = rate(report.baseHard, report.scored)
report.nextHardRate = rate(report.nextHard, report.scored)
console.log(JSON.stringify(report, null, flag ? 0 : 2))
