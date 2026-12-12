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

  return async function run(key, signal, produce, metadata) {
    signal.throwIfAborted()
    let entry = pending.get(key)
    const shared = entry !== undefined
    if (!shared) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(cancelled()), timeoutMs)
      timer.unref?.()
      entry = { controller, waiters: 0, metadata }
      pending.set(key, entry)
      entry.work = Promise.resolve().then(() => {
        controller.signal.throwIfAborted()
        return produce(controller.signal)
      }).finally(() => {
        clearTimeout(timer)
        // A cancelled producer may finish after a replacement started.
        if (pending.get(key) === entry) pending.delete(key)
      })
    }

    entry.waiters++
    try {
      return { shared, result: await withAbort(entry.work, signal) }
    } finally {
      entry.waiters--
      if (cancelWhenEmpty && !entry.waiters && pending.get(key) === entry) {
        pending.delete(key)
        entry.controller.abort(cancelled())
        onAbandon?.(entry.metadata)
      }
    }
  }
}
