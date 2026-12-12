import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { rename as renameAsync } from 'node:fs/promises'
import { join } from 'node:path'

// A cache key already contains the Session, the transcript version, the model, the
// language and the browser's turn counter: if all of that is unchanged the answer is
// still the answer, and re-sampling it costs money for nothing. Two minutes covers the
// "edit it, change your mind, come back" rhythm of one turn; anything longer keeps a
// suggestion (the user's own draft, continued) on disk for no real gain, because a
// restart usually changes the epoch and misses anyway. The negative cache is shorter.
export const CACHE_TTL_MS = 2 * 60_000

/** Fixed-size LRU: memory and disk agree on the same capacity. */
export const CACHE_CAPACITY = 64

/** True while an entry is inside its own window. Shared by memory and disk. */
export function fresh(entry, now = Date.now()) {
  return now - entry.at <= (entry.ttl ?? CACHE_TTL_MS)
}

/** Negative outcomes are cheap to recompute and must not pin a draft for minutes. */
export const NEGATIVE_TTL_MS = 10_000

export function createSuggestionCache({ build, stateDirectory, writeFileDurable, textOfBlocks }) {
  const cache = new Map()
  let stateFileSeq = 0

  function transcriptStamp(events) {
    const list = Array.isArray(events) ? events : []
    const tail = []
    for (let index = list.length - 1; index >= 0 && tail.length < 2; index -= 1) {
      const event = list[index]
      if (event?.type !== 'user/message' && event?.type !== 'assistant/message') continue
      const text = event.type === 'user/message'
        ? textOfBlocks(event.data?.content ?? event.data?.message?.content)
        : textOfBlocks(event.data?.message?.content ?? event.data?.content)
      if (text !== '') tail.unshift(text)
    }
    const value = tail.join('\u0000')
    // FNV-1a: short, stable, and cheap enough to run on every request.
    let hash = 0x811c9dc5
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index)
      hash = Math.imul(hash, 0x01000193) >>> 0
    }
    return `${tail.length}:${hash.toString(36)}`
  }

  function cacheKey(sessionId, mode, draft, events, route, language = '', epoch = 0, effort = '', attachments = '') {
    // Redaction is deliberately many-to-one. A cache identity must still distinguish
    // two edits that only differ inside a redacted value, including in-flight work.
    const digest = createHash('sha256').update(draft ?? '', 'utf16le').digest('hex')
    // Switching the model produces no Session event: without the route in the key
    // an answer from the previous model would be replayed for up to two minutes.
    const model = route === undefined ? '' : `${route.provider}/${route.model}`
    // The last messages and epoch survive jitter in the host event count.
    return `${sessionId}|${mode}|${digest}|${transcriptStamp(events)}|${model}|${language}|${epoch}|${effort}|${attachments}|${build}`
  }

  function cached(key, cleanDraft = '') {
    const hit = cache.get(key)
    if (hit === undefined) return undefined
    if (!fresh(hit)) { cache.delete(key); return undefined }
    // A hit is a use: move it to the back so the sweep drops what is actually cold.
    // No save is scheduled — reordering is not new information.
    cache.delete(key)
    cache.set(key, hit)
    if (typeof hit.value?.suffix !== 'string') return hit.value
    const { suffix, ...value } = hit.value
    return { ...value, text: cleanDraft.trimEnd() + suffix }
  }

  // Store the exact suffix (including joinSentence punctuation and spacing).
  // Full rewrites have no reusable prefix and retain their original representation.
  function rememberCompose(key, draft, value, ttl = undefined) {
    if (value.mode === 'append' || value.fallback === 'sentence') {
      const base = draft.trimEnd()
      const { text, ...rest } = value
      if (text.startsWith(base)) remember(key, { ...rest, suffix: text.slice(base.length) }, ttl)
      return
    }
    remember(key, value, ttl)
  }

  /** Where the suggestion cache lives between runs. */
  function cacheFile() {
    return join(stateDirectory(), 'composer-quill-cache.json')
  }

  let saveTimer = null

  /** Tests and diagnostics can turn the on-disk cache off entirely. */
  function cacheDisabled() {
    return process.env.DSH_COMPOSER_QUILL_NO_CACHE === '1'
  }

  /** Write the cache to disk once the burst of activity settles. */
  function scheduleCacheSave() {
    if (cacheDisabled()) return
    if (saveTimer !== null) return
    saveTimer = setTimeout(() => {
      saveTimer = null
      try {
        const now = Date.now()
        const entries = []
        for (const [key, entry] of cache) {
          if (!fresh(entry, now)) continue
          entries.push([key, entry])
        }
        const file = cacheFile()
        const temp = `${file}.${process.pid}.${(stateFileSeq += 1)}.tmp`
        // Writing is off the hot path, but a few hundred kilobytes of sync IO still
        // blocks every Session: hand it to the thread pool.
        void writeFileDurable(temp, JSON.stringify({ version: 1, entries: entries.slice(-CACHE_CAPACITY) }))
          .then(() => renameAsync(temp, file))
          .catch(() => {})
      } catch {
        // A cache that cannot be written must not break a suggestion.
      }
    }, 1500)
    saveTimer.unref?.()
  }

  /** Load whatever survived the last run, dropping what has expired. */
  function loadCache() {
    if (cacheDisabled()) return 0
    try {
      if (statSync(cacheFile()).size > 4 * 1024 * 1024) return 0
      const raw = JSON.parse(readFileSync(cacheFile(), 'utf8'))
      if (raw === null || typeof raw !== 'object' || !Array.isArray(raw.entries)) return 0
      const now = Date.now()
      let loaded = 0
      for (const entry of raw.entries) {
        if (!Array.isArray(entry) || entry.length !== 2) continue
        const [key, value] = entry
        if (typeof key !== 'string' || value === null || typeof value !== 'object') continue
        const at = Number(value.at)
        const ttl = Number(value.ttl ?? CACHE_TTL_MS)
        // NaN comparisons are always false, which would make a corrupt entry both
        // immortal and permanently matching.
        if (!Number.isFinite(at) || !Number.isFinite(ttl)) continue
        if (!fresh(value, now)) continue
        if (loaded >= CACHE_CAPACITY) break
        cache.set(key, value)
        loaded += 1
      }
      return loaded
    } catch {
      return 0
    }
  }

  function remember(key, value, ttl) {
    // Lazy sweep: expired entries are dropped while there is still room, so a
    // burst of drafts cannot evict everything that is still fresh.
    const now = Date.now()
    for (const [entryKey, entry] of cache) {
      if (!fresh(entry, now)) cache.delete(entryKey)
    }
    // Refreshing an existing key takes no extra slot and makes it most recent.
    cache.delete(key)
    // With a hit moving its entry to the back, insertion order is recency order:
    // the first key is the least recently used one.
    for (const entryKey of cache.keys()) {
      if (cache.size < CACHE_CAPACITY) break
      cache.delete(entryKey)
    }
    cache.set(key, { at: now, value, ttl })
    scheduleCacheSave()
  }

  /** Every cache entry with its remaining life, so tests need not rebuild keys. */
  function cacheEntries() {
    const now = Date.now()
    return [...cache.entries()].map(([key, entry]) => ({
      key,
      value: entry.value,
      ttl: entry.ttl ?? CACHE_TTL_MS,
      expiresInMs: (entry.ttl ?? CACHE_TTL_MS) - (now - entry.at),
    }))
  }

  function cancelSave() {
    if (saveTimer !== null) clearTimeout(saveTimer)
    saveTimer = null
  }

  return { cacheKey, cached, remember, rememberCompose, cacheFile, loadCache, cacheEntries, cancelSave, size: () => cache.size }
}
