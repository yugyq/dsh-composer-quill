export const ABORTED = Symbol('composer-quill.aborted')

export function cancelled() {
  return Object.assign(new Error('prediction cancelled'), { [ABORTED]: true })
}

export function withAbort(promise, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort)
      reject(signal.reason ?? cancelled())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
    if (signal.aborted) onAbort()
  })
}

// One producer per prediction key. Its deadline is independent of the callers'
// lifetimes. Only compose cancels work when its last waiter leaves. Next-message
// retries can still join the original work after a client disconnects.
export function createRequestPool({ timeoutMs, cancelWhenEmpty, onAbandon }) {
  const pending = new Map()

  // A promise retains its .then handlers until settlement. Keep one handler
  // per producer and detach callers as soon as they stop waiting.
  function remove(key, entry) {
    if (pending.get(key) !== entry) return false
    pending.delete(key)
    clearTimeout(entry.timer)
    return true
  }

  function start(key, produce, metadata) {
    const controller = new AbortController()
    const entry = { controller, waiters: new Set(), metadata }
    pending.set(key, entry)
    const finish = (ok, value) => {
      if (!remove(key, entry)) return
      for (const settle of entry.waiters) settle(ok, value)
      entry.waiters.clear()
    }
    entry.timer = setTimeout(() => {
      // Neither iterator.return() nor a provider's abort handler is guaranteed
      // to settle. Free this key before notifying any code that could retry.
      const error = Object.assign(new Error('prediction timed out'), { statusCode: 504 })
      finish(false, error)
      controller.abort(error)
    }, timeoutMs)
    entry.timer.unref?.()
    Promise.resolve().then(() => {
      controller.signal.throwIfAborted()
      return produce(controller.signal)
    }).then(result => finish(true, result), error => finish(false, error))
    return entry
  }

  return async function run(key, signal, produce, metadata) {
    signal.throwIfAborted()
    const existing = pending.get(key)
    const entry = existing ?? start(key, produce, metadata)
    return new Promise((resolve, reject) => {
      const settle = (ok, value) => {
        signal.removeEventListener('abort', onAbort)
        if (ok) resolve({ shared: existing !== undefined, result: value })
        else reject(value)
      }
      const onAbort = () => {
        entry.waiters.delete(settle)
        reject(signal.reason ?? cancelled())
        if (cancelWhenEmpty && entry.waiters.size === 0 && remove(key, entry)) {
          entry.controller.abort(cancelled())
          onAbandon?.(entry.metadata)
        }
      }
      entry.waiters.add(settle)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }
}
