import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { observe, supported, visibleStats } from './suggestion-stats.js'

const DAY = 86400000
const scans = new Map()

async function scan(dir, resetAt, now) {
  const since = Math.max(resetAt, now - 30 * DAY)
  const offers = new Map()
  const streams = new Map()
  for (const suffix of ['.1', '']) {
    const input = createReadStream(join(dir, 'composer-quill.log' + suffix), { encoding: 'utf8' })
    try {
      for await (const line of createInterface({ input, crlfDelay: Infinity })) {
        let row
        try { row = JSON.parse(line) } catch { continue }
        const at = Date.parse(row?.at)
        if (!Number.isFinite(at) || at < since || at > now) continue
        const { event, build, requestId } = row
        if (event === 'first-delta' || event === 'stream-end') {
          if (!requestId || !supported(build)) continue
          const stream = streams.get(requestId) ?? {}
          if (event === 'stream-end') {
            stream.end = at
            stream.cancelled = row.status === 'cancelled'
          } else if (!row.late && Number.isFinite(row.modelMs) && row.modelMs >= 0 && !stream.first) {
            stream.first = at
            stream.ms = row.modelMs
          }
          streams.set(requestId, stream)
          continue
        }
        observe(offers, row, at)
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    } finally {
      input.destroy()
    }
  }

  // Attribute outcomes to the first visible impression, even for early
  // acceptance and cache restores. No IDs, prompts or log lines leave the host.
  const periods = {}
  for (const days of [1, 7, 30]) {
    const cutoff = Math.max(since, now - days * DAY)
    const stats = { ...visibleStats(offers, cutoff), streams: 0, cancelled: 0 }
    const delays = []
    for (const stream of streams.values()) {
      if (stream.first >= cutoff) delays.push(stream.ms)
      if (stream.end >= cutoff) {
        stats.streams++
        if (stream.cancelled) stats.cancelled++
      }
    }
    delays.sort((a, b) => a - b)
    const percentile = p => delays[Math.ceil(delays.length * p) - 1] ?? null
    periods[days] = { ...stats, samples: delays.length, p50: percentile(0.5), p95: percentile(0.95) }
  }
  return periods
}

// Coalesce concurrent settings panels without retaining prior results.
export function readActivity(dir, resetAt = 0, now = Date.now()) {
  const key = JSON.stringify([dir, resetAt])
  if (!scans.has(key)) scans.set(key, scan(dir, resetAt, now).finally(() => scans.delete(key)))
  return scans.get(key)
}
