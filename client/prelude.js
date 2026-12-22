// --- prelude.js — concatenated into client.js by dev/tools/build-client.mjs ---
    const React = require('react')
    const h = React.createElement

    const NS = 'composer-quill'
    const BUILD = '0.35.13'
    const CLIENT_REVISION = '@@CLIENT_REVISION@@'
    const ROUTE = '/composer-quill/predict'
    const BEACON = '/composer-quill/beacon'
    /** The browser's own language, used when the Host has no style profile. */
    function browserLocale() {
      try {
        return (typeof navigator !== 'undefined' && typeof navigator.language === 'string') ? navigator.language.slice(0, 24) : ''
      } catch {
        return ''
      }
    }

    /**
     * Read-only view of DSH's per-Session native input-trigger menu. Older
     * hosts may not expose these optional services, so absence means closed.
     */
    function inputMenuPort(ctx) {
      const service = (name) => {
        try {
          const found = typeof ctx?.get === 'function' ? ctx.get(name) : undefined
          if (found !== undefined && found !== null) return found
        } catch { /* optional service unavailable */ }
        try { return ctx?.[name] } catch { return undefined }
      }
      return {
        isOpen(sessionId) {
          if (typeof sessionId !== 'string' || sessionId === '') return false
          try {
            const triggers = service('inputTriggers')
            const sessions = service('sessions')
            if (typeof triggers?.sessionOf !== 'function' || typeof sessions?.scope !== 'function') return false
            const actx = sessions.scope(sessionId)
            if (actx === undefined || actx === null) return false
            return triggers.sessionOf(actx)?.menu?.getSnapshot?.()?.open === true
          } catch {
            return false
          }
        },
      }
    }

    function nativeMenuOwnsKey(event) {
      return event.key === 'Tab' || event.key === 'Escape' || event.key === 'Enter'
        || event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowRight'
    }

    /** Host submit phases that make the current composer read-only. */
    function submissionLocked(phase) {
      return phase === 'adjudicating' || phase === 'submitting' || phase === 'sending'
    }

    const TOKEN_GLOBAL = '__DSH_COMPOSER_QUILL_TOKEN__'
    const TOKEN_HEADER = 'x-composer-quill-token'
    // Forces a CORS preflight from any other origin; the Host relies on it.
    const CLIENT_HEADER = 'x-composer-quill-client'
      const NEXT_DEBOUNCE_MS = 320
    const COMPOSE_DEBOUNCE_MS = 120
    // Default number of consecutive ignored suggestions before rewrites are withheld.
    // Measured traffic almost never reached two, so the default is one; the setting
    // can move it to off or two.
    /**
   * The history read retries a few times when the Host has not loaded the Session
   * yet (it answers 409). Three tries over ~17s: a Session that is about to become
   * live does so quickly, and six tries per mount turned into dozens of 409s a day.
   * Kept as a plain ladder so the numbers can be checked without waiting 17 seconds.
   */
  const HISTORY_RETRY_DELAYS = [1000, 4000, 12000]

  /** Delay before retry number `attempt` (0-based), or null when there is no retry left. */
  function historyRetryDelay(attempt) {
    const index = Number.isInteger(attempt) && attempt >= 0 ? attempt : 0
    return index < HISTORY_RETRY_DELAYS.length ? HISTORY_RETRY_DELAYS[index] : null
  }

  /**
   * Is the suggestion we remembered the one being accepted? A record with no text is
   * from before this field existed and is trusted; a record whose text does not match
   * is stale (the user cycled, or a repaint landed) and must not be scored.
   */
  function learningMatches(shown, accepted) {
    if (shown === null || shown === undefined) return false
    if (typeof shown.text !== 'string') return true
    return shown.text === accepted
  }

  /**
   * Did this exact in-memory candidate actually reach the screen? A model showing
   * id can span several candidates and streamed revisions, and history has no id at
   * all, so eligibility is pinned to the confirmed text and its source, not an id
   * alone or the current visibility at settlement time.
   */
  function learningCandidateMatches(left, right) {
    return left !== null && left !== undefined && right !== null && right !== undefined
      && left.sessionId === right.sessionId
      && left.id === right.id
      && left.mode === right.mode
      && left.text === right.text
      && left.features?.kind === right.features?.kind
  }

  const IGNORE_STREAK_LIMIT = 1
/** While the draft stays inside the on-screen proposal, wait this long. */
const COVERED_DEBOUNCE_MS = 1200
    /**
     * Safety-net poll for the composer DOM. It has to be slower than the model's
     * first delta (measured median ~1.9 s): firing sooner only cancels the request
     * that was about to paint the ghost. At 700 ms a third of all requests died.
     */
    const RETRIGGER_INTERVAL_MS = 3000
    const MIN_DRAFT_CHARS = 1
    const CLIENT_TIMEOUT_MS = 20000
    /** A stored answer older than this is not worth reusing. */
    const SERVED_TTL_MS = 5000
    /** Two triggers for the same draft inside this window share one call. */
    const DEDUPE_MS = 900

    const zh = {
      'activity.title': '建议表现',
      'activity.open': '查看统计',
      'activity.close': '收起',
      'activity.period': '统计周期',
      'activity.day': '24 小时',
      'activity.week': '7 天',
      'activity.month': '30 天',
      'activity.refresh': '刷新',
      'activity.failed': '读取本地统计失败，请重试。',
      'activity.noOutcomes': '尚无可匹配的结果，暂不显示采纳率。',
      'activity.empty': '这段时间还没有可统计的记录。',
      'activity.shown': '可见建议',
      'activity.rate': '采纳率',
      'activity.undo': '插件撤销',
      'activity.accepted': '已采纳',
      'activity.followed': '手动跟写',
      'activity.ignored': '已忽略',
      'activity.unknown': '结果未知',
      'activity.restored': '含缓存恢复 {n} 条',
      'activity.mixed': '已排除 {n} 条跨版本展示',
      'activity.latency': '模型首段延迟',
      'activity.samples': '{n} 个样本',
      'activity.cancel': '流式请求取消',
      'activity.about': '统计口径与隐私',
      'activity.note': '统计本机从 0.35.8 起仍保留的补写和下一条消息预测记录。采纳率为采纳次数除以展示次数，含缓存恢复的展示和后来撤销的采纳。结果全部未知时显示「—」。插件撤销仅统计点击撤销按钮的次数。结果未知不代表拒绝。P50 为中位数，P95 表示约 95% 的样本不超过该值。延迟不含排队和渲染。',
      'activity.reset': '清空用量也会重置此处统计，诊断日志仍保留。',
      'hint.accept': '按 {key} 采纳',
      'hint.complete': '按 {key} 补全',
      'hint.replace': '按 {key} 采用改写',
      'hint.pending': '补写中…',
      'hint.idle.blank': '输入草稿后可补写',
      'hint.idle.edit': '继续编辑可获取补写',
      'hint.idle.manual': '按 {key} 请求建议',
      'hint.idle.manualBlank': '输入草稿后按 {key} 补写',
      'hint.idle.next': '回合结束后可查看下一条消息预测',
      'hint.idle.nextDraft': '下一条消息预测显示在空输入框',
      'hint.idle.running': '等待当前回复完成',
      'hint.error': '建议失败',
      'hint.empty': '已补写 · 无待改项',
      'hint.accepted': '已采纳',
      'hint.undo': '撤销',
      'hint.retry': '重试',
      'hint.history': '按 {key} 补全（历史）',
      'hint.position': '第 {index}/{total} 条，←/→ 切换',
      'status.prefix': '建议：',
      'nav': 'Quill',
      'settings.title': 'Quill — 输入框补全',
      'settings.section.capability': '建议',
      'settings.section.behaviour': '触发与语言',
      'settings.section.pace': '等待时间',
      'settings.section.keys': '快捷键',
      'settings.section.learning': '采纳反馈',
      'settings.section.usage': '用量',
      'settings.diagnostics': '诊断信息',
      'settings.diagnostics.copy': '复制诊断信息',
      'settings.diagnostics.copied': '已复制',
      'settings.diagnostics.manual': '可手动复制下方信息',
  'settings.section.model': '模型',
  'settings.model': '插件使用模型',
  'settings.model.follow': '跟随当前会话',
  'settings.model.loading': '读取中…',
  'settings.model.saved': '已保存：{model}',
  'settings.model.failed': '模型列表加载失败，仍使用已保存的设置。',
  'settings.model.empty': '暂无可选模型，仍使用已保存的设置。',
  'settings.reasoning': '思考强度',
  'settings.reasoning.off': '关闭（最快）',
  'settings.reasoning.low': '低',
  'settings.reasoning.high': '高',
  'settings.reasoning.max': '最高',
  'settings.reasoning.hint': '更高的思考强度可能更准，同时也会更慢、更贵',
  'settings.ignoreLimit': '忽略次数',
  'settings.ignoreLimit.off': '关闭',
  'settings.ignoreLimit.one': '1 次',
  'settings.ignoreLimit.two': '2 次',
  'settings.ignoreLimit.hint': '连续忽略若干次建议即暂停整段改写，\n改为句尾续写；采纳一次即恢复',
  'settings.capture': '记录建议片段',
  'settings.capture.off': '关',
  'settings.capture.on': '开',
  'settings.capture.hint': '默认关。开启后，本地日志会记录最多 60 字的建议尾段、草稿长度与哈希；\n不直接记录草稿全文，尾段经常见凭据格式脱敏后仍可能包含原文或隐私',
  'settings.keys.accept': '采纳',
  'settings.keys.dismiss': '关闭',
  'settings.keys.manual': '手动',
  'settings.keys.record': '录制',
  'settings.keys.recordHint': '点击后按下新的快捷键',
  'settings.keys.listening': '按下快捷键…',
  'settings.keys.cancel': '取消',
  'settings.keys.needKey': '还需要再按一个键',
  'settings.keys.unsafe': '这个键会占用正常输入；请加 Ctrl / Alt / Meta，或改用 F1–F12 等功能键',
  'settings.keys.duplicate': '与「{name}」重复',
  'settings.keys.warnTitle': '修改按键不推荐',
  'settings.keys.warnBody': '「{key}」不是默认按键。自定义组合可能与其他快捷键冲突，也可能拦住正常输入；确认要保存吗？',
  'settings.keys.warnConfirm': '仍然保存',
  'settings.keys.warnCancel': '取消',
      'usage.today': '今天 (UTC)',
      'usage.partial': '{calls} 次 · {missing} 次无历史明细',
      'usage.incomplete': '（部分费用未知）',
      'usage.sessionCounts': '采纳 {adopted} · 调用 {calls}',
      'usage.session': '本会话',
      'usage.lifetime': '累计',
      'usage.sessionNoCalls': '采纳 {adopted}（无调用）',
  'usage.sessions': '最近会话',
  'usage.adoptedUnknown': '没有会话 id 的采纳：',
  'usage.uncosted': '未计价',
      'usage.price': '按价目',
      'usage.holidayNote': '节假日按工作日计价',
      'usage.reset': '清空本地用量统计',
      'usage.resetHint': '清空今天、累计和各会话的调用、Token、估算费用与采纳统计，且无法恢复。不会删除对话，也不会改变服务商账单。',
      'usage.loading': '读取中…',
      'usage.failedDetail': '读取失败：{detail}',
      'settings.unitMs': '毫秒',
      'settings.language.autoWith': '跟随系统 ({locale})',
      'settings.next': '下一条消息',
      'settings.next.hint': '回合结束后预测你的下一条消息',
      'settings.compose': '补写',
      'settings.compose.hint': '输入时给出补写和草稿整理',
      'settings.mode': '模式',
      'settings.mode.auto': '自动',
      'settings.mode.manual': '仅手动',
      'settings.debounce': '停顿',
      'settings.timeout': '超时',
      'settings.language': '语言',
      'settings.learningEmpty': '还没有样本（采纳 / 忽略都会计入）',
      // The glue between two pieces of text is language too: an English reader should
      // not get a full-width colon, and a Chinese reader should not get "calls".
      'glue.label': '{label}：{value}',
      'glue.dot': ' · ',
      'usage.line': '{calls} 次 · {input} 入 · {output} 出 · {cost}',
    }
    const en = {
      'activity.title': 'Suggestion activity',
      'activity.open': 'View stats',
      'activity.close': 'Collapse',
      'activity.period': 'Time range',
      'activity.day': '24h',
      'activity.week': '7 days',
      'activity.month': '30 days',
      'activity.refresh': 'Refresh',
      'activity.failed': 'Could not read local stats. Try again.',
      'activity.noOutcomes': 'No outcomes matched these impressions, so the acceptance rate is unavailable.',
      'activity.empty': 'No eligible records for this period.',
      'activity.shown': 'Shown',
      'activity.rate': 'Acceptance',
      'activity.undo': 'Undo actions',
      'activity.accepted': 'Accepted',
      'activity.followed': 'Typed manually',
      'activity.ignored': 'Ignored',
      'activity.unknown': 'Unknown',
      'activity.restored': '{n} restored from cache',
      'activity.mixed': '{n} mixed-version impressions excluded',
      'activity.latency': 'First model response',
      'activity.samples': '{n} samples',
      'activity.cancel': 'Cancelled streams',
      'activity.about': 'How these stats work',
      'activity.note': 'Includes retained local completions and next-message predictions since 0.35.8. Acceptance counts all shown suggestions, including cache restores, in the denominator. Later undos still count as accepted. A dash means all outcomes are unknown. Only the plugin Undo button counts. Unknown outcomes may include missed events. P50 is the median. About 95% of samples fall at or below P95. Latency excludes queuing and rendering.',
      'activity.reset': 'Clearing usage resets these stats but keeps diagnostic logs.',
      'hint.accept': 'Press {key} to accept',
      'hint.complete': 'Press {key} to complete',
      'hint.replace': 'Press {key} to use the rewrite',
      'hint.pending': 'Composing…',
      'hint.idle.blank': 'Start a draft to get a completion',
      'hint.idle.edit': 'Keep editing to get a completion',
      'hint.idle.manual': 'Press {key} to request a suggestion',
      'hint.idle.manualBlank': 'Start a draft, then press {key}',
      'hint.idle.next': 'Get a next-message prediction after a turn',
      'hint.idle.nextDraft': 'Next-message predictions appear in an empty composer',
      'hint.idle.running': 'Waiting for the current reply to finish',
      'hint.error': 'Suggestion failed',
      'hint.empty': 'Nothing to change',
      'hint.accepted': 'Applied',
      'hint.undo': 'Undo',
      'hint.retry': 'Retry',
      'hint.history': 'Press {key} to complete from history',
      'hint.position': 'Suggestion {index}/{total}, ←/→ to switch',
      'status.prefix': 'Completion: ',
      'nav': 'Quill',
      'settings.title': 'Quill — composer completion',
      'settings.section.capability': 'Suggestions',
      'settings.section.behaviour': 'Triggers and language',
      'settings.section.pace': 'Timing',
      'settings.section.keys': 'Shortcuts',
      'settings.section.learning': 'Feedback',
      'settings.section.usage': 'Usage',
      'settings.diagnostics': 'Diagnostics',
      'settings.diagnostics.copy': 'Copy diagnostics',
      'settings.diagnostics.copied': 'Copied',
      'settings.diagnostics.manual': 'Copy the details below',
  'settings.section.model': 'Model',
  'settings.model': 'Model used by the plugin',
  'settings.model.follow': 'Follow the current session',
  'settings.model.loading': 'Loading…',
  'settings.model.saved': 'Saved: {model}',
  'settings.model.failed': 'Could not load the model list; your saved setting is still in use.',
  'settings.model.empty': 'No models available; your saved setting is still in use.',
  'settings.reasoning': 'Thinking',
  'settings.reasoning.off': 'Off (fastest)',
  'settings.reasoning.low': 'Low',
  'settings.reasoning.high': 'High',
  'settings.reasoning.max': 'Max',
  'settings.reasoning.hint': 'Higher thinking may be more accurate, and is also slower and dearer',
  'settings.ignoreLimit': 'Ignore limit',
  'settings.ignoreLimit.off': 'Off',
  'settings.ignoreLimit.one': '1 ignore',
  'settings.ignoreLimit.two': '2 ignores',
  'settings.ignoreLimit.hint': 'Once that many suggestions are ignored in a row,\nwhole-draft rewrites pause and only tail completion remains; one acceptance restores them',
  'settings.capture': 'Record suggestion snippets',
  'settings.capture.off': 'Off',
  'settings.capture.on': 'On',
  'settings.capture.hint': 'Off by default. When on, local logs record up to 60 characters of each suggestion tail,\ndraft length and hash. Draft text is not written directly, but masked tails may still contain private text',
  'settings.keys.accept': 'Accept',
  'settings.keys.dismiss': 'Dismiss',
  'settings.keys.manual': 'Manual',
  'settings.keys.record': 'Record',
  'settings.keys.recordHint': 'Click, then press the new shortcut',
  'settings.keys.listening': 'Press a shortcut…',
  'settings.keys.cancel': 'Cancel',
  'settings.keys.needKey': 'Press one more key',
  'settings.keys.unsafe': 'This key would swallow normal typing; add Ctrl / Alt / Meta, or use a key such as F1–F12',
  'settings.keys.duplicate': 'Already used by “{name}”',
  'settings.keys.warnTitle': 'Changing shortcuts is not recommended',
  'settings.keys.warnBody': '“{key}” is not the default. A custom chord may collide with another shortcut or intercept normal typing; save it anyway?',
  'settings.keys.warnConfirm': 'Save anyway',
  'settings.keys.warnCancel': 'Cancel',
      'usage.today': 'Today (UTC)',
      'usage.partial': '{calls} calls · {missing} without historical details',
      'usage.incomplete': ' (partial estimate)',
      'usage.sessionCounts': '{adopted} taken · {calls} calls',
      'usage.session': 'This Session',
      'usage.lifetime': 'Lifetime',
      'usage.sessionNoCalls': '{adopted} taken (no calls)',
  'usage.sessions': 'Recent sessions',
  'usage.adoptedUnknown': 'Acceptances with no session: ',
  'usage.uncosted': 'Not priced',
      'usage.price': 'Priced',
      'usage.holidayNote': 'holidays billed as weekdays',
      'usage.reset': 'Clear local usage stats',
      'usage.resetHint': 'Clears calls, tokens, estimated costs and acceptances for today, lifetime and every session. This cannot be undone. Chats and provider bills are not changed.',
      'usage.loading': 'Loading…',
      'usage.failedDetail': 'Load failed: {detail}',
      'settings.unitMs': 'ms',
      'settings.language.autoWith': 'Follow system ({locale})',
      'settings.next': 'Next message',
      'settings.next.hint': 'Predicts your next message after a turn ends',
      'settings.compose': 'Completion',
      'settings.compose.hint': 'Completes the draft and tidies it while you type',
      'settings.mode': 'Mode',
      'settings.mode.auto': 'Automatic',
      'settings.mode.manual': 'Manual only',
      'settings.debounce': 'Pause',
      'settings.timeout': 'Timeout',
      'settings.language': 'Language',
      'settings.learningEmpty': 'no samples yet (accepting or ignoring both count)',
      'glue.label': '{label}: {value}',
      'glue.dot': ' · ',
      'usage.line': '{calls} calls · {input} in · {output} out · {cost}',
    }

    /**
     * 'label：value' in the active language. The colon is part of the dictionary, so
     * an English session gets 'label: value' instead of a full-width colon.
     */
    function labelLine(t, label, value) {
      return t('glue.label').replace('{label}', String(label)).replace('{value}', String(value))
    }

    /**
     * The page token is injected into the document the Host serves. A reload asks
     * for that document again, and the injected table is not always rebuilt, so the
     * value seen on the first load is kept for the rest of the tab's life: without it
     * every beacon after a reload is rejected and the plugin goes blind.
     */
    function token() {
      const injected = typeof window[TOKEN_GLOBAL] === 'string' ? window[TOKEN_GLOBAL] : ''
      if (injected !== '') {
        try {
          window.sessionStorage.setItem(TOKEN_GLOBAL, injected)
        } catch {
          // Storage can be disabled; the injected value is enough for this load.
        }
        return injected
      }
      try {
        const kept = window.sessionStorage.getItem(TOKEN_GLOBAL)
        return typeof kept === 'string' ? kept : ''
      } catch {
        return ''
      }
    }

    /**
     * A report that cannot be delivered is invisible: the Host writes a line only
     * when the body arrives. Counting them here lets the next ordinary request
     * carry the number to the Host, so "no beacons" and "rejected beacons" stop
     * looking the same.
     */
    const beaconStats = { sent: 0, failed: 0 }

    /** How many stage reports left this page, and how many came back an error. */
    function beaconTally() {
      return { sent: beaconStats.sent, failed: beaconStats.failed }
    }

    /** Fire-and-forget stage report; needs no page token. */
    function report(event, data) {
      const capability = token()
      beaconStats.sent += 1
      /** @type {Record<string, string>} */
      const headers = { 'content-type': 'application/json', [CLIENT_HEADER]: '1' }
      if (capability !== '') headers[TOKEN_HEADER] = capability
      // An impression ID already links these events. Only the probe marker
      // is needed for log routing, never a real conversation identifier.
      if (['shown', 'ignored', 'undone'].includes(event)) {
        const { sessionId, ...fields } = data
        data = sessionId?.startsWith('probe-') ? { ...fields, sessionId: 'probe-' } : fields
      }
      const payload = JSON.stringify({ event, hasToken: capability !== '', build: BUILD, ...data })
      // Resolved through a promise so a synchronous throw and a rejection are the
      // same thing here; real fetch only ever does the latter.
      const send = (keepalive) => Promise.resolve()
        .then(() => fetch(BEACON, { method: 'POST', headers, credentials: 'same-origin', keepalive, body: payload }))
        .then((response) => { if (response.ok !== true) beaconStats.failed += 1 })
      send(true).catch(() => {
        beaconStats.failed += 1
        // A keep-alive request that never completes is dropped when the document is
        // replaced; the same body as an ordinary request still arrives.
        send(false).catch(() => {})
      })
    }

    /**
     * What was asked, in one string: the draft plus the attachments it was asked
     * with. A picture added to the same sentence is a different question, so every
     * place that remembers "already asked for this draft" has to remember the
     * attachments too. The separator cannot occur in a draft, so the two halves
     * stay apart even when the fingerprint itself is empty.
     */
    function requestSignature(draft, attachmentKey) {
      return `${typeof draft === 'string' ? draft : ''}\u0000${typeof attachmentKey === 'string' ? attachmentKey : ''}`
    }

    /** The attachment half of a signature, '' when nothing was attached or nothing was asked. */
    function signatureAttachmentKey(signature) {
      if (typeof signature !== 'string') return ''
      const at = signature.indexOf('\u0000')
      return at === -1 ? '' : signature.slice(at + 1)
    }

    /**
     * An empty composer that just gained, lost or swapped an attachment is a new
     * "what would I say next" question: the candidates on screen were written when
     * the composer held something else. Pure, so the rule can be tested on its own.
     */
    function nextAskForAttachments(input) {
      const prior = typeof input?.priorKey === 'string' ? input.priorKey : null
      const key = typeof input?.attachmentKey === 'string' ? input.attachmentKey : ''
      // null means nothing has been observed yet: mounting is not a change.
      if (prior === null || prior === key) return false
      const live = input?.live ?? {}
      if (live.enabled !== true || live.sessionId === null || live.running === true || live.manual === true) return false
      if (live.nextEnabled === false) return false
      return typeof live.draft === 'string' && live.draft.trim() === ''
    }

    /**
     * Whether the dock may paint the next-message candidates it is holding. The store
     * outlives a Session switch: after the switch it still says kind 'next' with the
     * previous Session's candidates, and the empty composer makes every other condition
     * true — the first sentence of the old Session then appeared in the new one
     * (issue #10). The candidates belong to whoever asked for them.
     */
    /**
     * Whether Escape has anything to do.
     *
     * It used to be `if (visible)`, and `visible` is computed from the current state:
     * a ghost painted by the previous state stays on screen while nothing is
     * visible any more, and Esc then returned without even preventing the default —
     * the key looked broken. A painted layer, or work in flight, is also something
     * to close.
     */
    /**
     * Does the undo chip still describe what is on screen?
     *
     * The draft prop is what the Host last reported, and a Host that reports it one
     * render late used to close the offer before it was ever drawn: we set `after`
     * synchronously, the effect ran while the prop still held the old text. The DOM is
     * already right at that moment, so it wins whenever it can be read. Attachments are
     * part of the question too — swapping a picture without touching the text must not
     * leave an offer that would restore the text under a different attachment.
     */
    function undoStillValid(offer, { domText = null, draft = '', attachmentKey = '' } = {}) {
      if (offer === null || offer === undefined) return false
      if ((offer.attachmentKey ?? '') !== (attachmentKey ?? '')) return false
      const live = typeof domText === 'string' ? domText : String(draft ?? '')
      return live === offer.after
    }

    function closeOnEscape(input) {
      const live = input ?? {}
      if (live.visible === true) return true
      if (live.residue === true) return true
      const phase = typeof live.phase === 'string' ? live.phase : 'idle'
      return phase === 'loading' || phase === 'streaming'
    }

    /**
     * What a number input commits. `type="number"` reports "" for every intermediate
     * state (empty, "-", "1e"), so an empty or unparsable draft keeps the value it had;
     * anything else is rounded and clamped to the field's own bounds.
     */
    function boundedNumber(draft, fallback, min, max) {
      const text = String(draft ?? '').trim()
      const number = Number(text)
      if (text === '' || !Number.isFinite(number)) return fallback
      return Math.min(max, Math.max(min, Math.round(number)))
    }

    /** How many layers the document holds, and for whom: two is never correct. */
    function layerStats() {
      if (typeof document?.querySelectorAll !== 'function') return { layers: null, sessions: [] }
      const nodes = Array.from(document.querySelectorAll('[data-composer-quill="layer"]'))
      return {
        layers: nodes.length,
        sessions: nodes.map((node) => (typeof node.getAttribute === 'function' ? node.getAttribute('data-session') : null)),
      }
    }

    // Whether a compose answer sitting in the store belongs to the Session now on
    // screen. The store outlives a switch, so a branch that clears "the old compose
    // answer" must not use it as a verdict about this Session: doing that erased the
    // suggestion the mount effect had just hydrated (measured 08:58:01.727Z, real app).
    function ownsCompose(state, sessionId) {
      return state !== null && typeof state === 'object'
        && state.kind === 'compose'
        && state.sessionId === sessionId
    }

    function nextVisible(input) {
      const live = input ?? {}
      if (live.nextEnabled === false || live.running === true) return false
      if (live.draftEmpty !== true) return false
      // `draftEmpty` comes from the host's state and is one render behind the keyboard:
      // the first character of a draft can be on screen while this still says empty.
      // A next-sentence offer that shows up in that window is accepted by Tab and lands
      // after the user's own character ("X" + "看一下").
      if (String(live.editorText ?? '').trim() !== '') return false
      if (live.kind !== 'next') return false
      if (live.sessionId === null || live.sessionId === undefined) return false
      if (live.storeSessionId !== live.sessionId) return false
      if (live.alreadyInEditor === true) return false
      return typeof live.current === 'string' && live.current !== ''
    }

    /**
     * The composer this dock lives in. A dock whose chip is no longer in the document
     * is not on screen: it must not paint into whatever composer happens to be first.
     */
    /** How deep the lowest common ancestor of two nodes sits, or -1 when unrelated. */
    function commonAncestorDepth(left, right) {
      const chain = new Map()
      let node = left
      let depth = 0
      while (node !== null && node !== undefined) {
        chain.set(node, depth)
        node = node.parentElement ?? null
        depth += 1
      }
      node = right
      depth = 0
      while (node !== null && node !== undefined) {
        if (chain.has(node)) return chain.get(node) + depth
        node = node.parentElement ?? null
        depth += 1
      }
      return -1
    }

    function composerForDock(sessionId) {
      if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return null
      const all = Array.from(document.querySelectorAll('[data-composer-input]'))
        .filter((node) => node !== null && node.isConnected !== false)
      if (all.length === 0) return null
      const id = typeof sessionId === 'string' ? sessionId : ''
      // The id comes from the Host and is interpolated into a selector: escape it, or
      // a quote in a Session name would throw (or match somebody else's chip).
      const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(id)
        : id.replace(/["\\]/g, '\\$&')
      const chip = id === '' ? null : document.querySelector(`[data-composer-quill="dock"][data-session="${escaped}"]`)
      // No chip means this dock is not rendering: it has no claim on any field.
      if (chip === null || chip === undefined) return null
      if (typeof chip.closest === 'function') {
        const inside = chip.closest('[data-composer-input]')
        if (inside !== null && inside.isConnected !== false) return inside
      }
      // The slot is a sibling of the composer, not inside it. Structure decides, not
      // distance: the innermost ancestor that holds exactly one composer is the pane
      // this dock belongs to. Floats and layout shifts move pixels; the tree does not.
      let node = typeof chip.parentElement === 'object' ? chip.parentElement : null
      for (let depth = 0; node !== null && node !== undefined && depth < 12; depth += 1) {
        const inside = typeof node.querySelectorAll === 'function'
          ? node.querySelectorAll('[data-composer-input]')
          : []
        const only = inside[0]
        if (inside.length === 1 && only !== undefined && only.isConnected !== false) return only
        node = node.parentElement ?? null
      }
      // Two panes side by side: every shared ancestor holds both composers, so "the one
      // ancestor with exactly one" never fires and this dock would stop painting
      // entirely (issue #16). Fall back to tree distance: the composer whose lowest
      // common ancestor with this chip is deepest shares the most structure with it.
      // Ties go to the nearest composer *after* the chip in document order — a pane is
      // built row-then-field here (<div id="dock"/><div class="editor">) — and only
      // when none follows, to the nearest one before it. Preferring "before" outright
      // would hand the dock to any decorative field sitting above the row.
      let best = null
      let bestDepth = -1
      let bestFollows = false
      let bestIndex = -1
      for (let index = 0; index < all.length; index += 1) {
        const candidate = all[index]
        if (candidate === undefined || candidate === null) continue
        const depth = commonAncestorDepth(chip, candidate)
        if (depth < 0) continue
        // DOCUMENT_POSITION_FOLLOWING: the composer sits after the chip.
        const follows = ((chip.compareDocumentPosition?.(candidate) ?? 0) & 4) !== 0
        const better = depth > bestDepth
          || (depth === bestDepth
            && (follows === true
              ? bestFollows === false || (bestFollows === true && index < bestIndex)
              : bestFollows === false && index > bestIndex))
        if (better) {
          best = candidate
          bestDepth = depth
          bestFollows = follows === true
          bestIndex = index
        }
      }
      return best
    }

    /**
     * A compose suggestion is about text that is already there: a tail continues it,
     * a rewrite replaces it. With an empty composer there is nothing to continue, and
     * `followRemainder(full, '')` is the whole suggestion — which is how a leftover
     * from the previous draft ended up painted as if it were the user's opening line.
     */
    function composeVisible(input) {
      const live = input ?? {}
      if (live.composeEnabled === false || live.running === true) return false
      if (live.kind !== 'compose') return false
      if (live.sessionId === null || live.sessionId === undefined) return false
      if (live.storeSessionId !== live.sessionId) return false
      if (typeof live.composed !== 'string' || live.composed === '') return false
      if (typeof live.editorText !== 'string' || live.editorText.trim() === '') return false
      if (live.tail !== '') return true
      return live.fresh === true && live.composed.trim() !== live.draftBase.trim()
    }

    /** Read an SSE compose response, falling back to a whole JSON body. */
    /** Headers every request needs, so the two transports cannot drift apart. */
    function requestHeaders(accept) {
      const capability = token()
      /** @type {Record<string, string>} */
        const headers = { 'content-type': 'application/json', [CLIENT_HEADER]: '1' }
      if (accept !== undefined) headers.accept = accept
      if (capability !== '') headers[TOKEN_HEADER] = capability
      return headers
    }

    async function streamRoute(url, payload, signal, handlers) {
      const headers = requestHeaders('text/event-stream')
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ...payload,
          locale: browserLocale(),
          language: currentConfig().language,
          epoch: syncEpoch(payload.sessionId),
          model: currentConfig().modelRoute,
          reasoning: currentConfig().reasoning,
        }),
        signal,
        credentials: 'same-origin',
      })
      if (!response.ok) {
        let message = `request failed (HTTP ${response.status})`
        try {
          const body = await response.json()
          if (typeof body?.error?.message === 'string' && body.error.message !== '') message = body.error.message
        } catch {
          // Non-JSON body: keep the status message.
        }
        throw Object.assign(new Error(message), { status: response.status })
      }
      const type = response.headers?.get?.('content-type') ?? ''
      if (!type.includes('text/event-stream') || response.body === null || response.body === undefined) {
        handlers.json(await response.json())
        return
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let terminal = false
      const dispatch = (frame) => {
        let event = 'message'
        const dataLines = []
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
        }
        if (dataLines.length === 0) return
        let data = {}
        try {
          data = JSON.parse(dataLines.join('\n'))
        } catch {
          return
        }
        // `done` and `error` close a stream. A stream that simply stops without
        // one must not leave a half suggestion on screen.
        if (event === 'done' || event === 'error') terminal = true
        handlers[event]?.(data)
      }
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let cut = buffer.indexOf('\n\n')
          while (cut >= 0) {
            dispatch(buffer.slice(0, cut))
            buffer = buffer.slice(cut + 2)
            cut = buffer.indexOf('\n\n')
          }
        }
        if (buffer.trim() !== '') dispatch(buffer)
        if (!terminal) {
          if (typeof handlers.error === 'function') handlers.error({ message: 'stream ended without a result' })
        }
      } finally {
        try { await reader.cancel() } catch { /* already closed */ }
      }
    }

    /** The usage ledger for the settings panel (no model call). */
    async function fetchUsage(sessionId, signal) {
      const body = await callRoute('/composer-quill/usage', { sessionId }, signal)
      return body !== null && typeof body === 'object' ? body : null
    }

    async function fetchDiagnostics() {
      const response = await fetch('/composer-quill/usage', {
        method: 'POST', headers: requestHeaders(), body: JSON.stringify({ diagnostics: true }),
        credentials: 'same-origin', signal: AbortSignal.timeout(4000),
      })
      return response.ok ? (await response.json())?.diagnostics ?? null : null
    }

    /** Which providers and models this installation can reach (no model call). */
    async function fetchModels(signal) {
      const body = await callRoute('/composer-quill/models', {}, signal)
      const providers = Array.isArray(body?.providers) ? body.providers : []
      return providers
        .filter((provider) => typeof provider?.id === 'string' && Array.isArray(provider.models))
        .map((provider) => ({
          id: provider.id,
          name: typeof provider.name === 'string' ? provider.name : provider.id,
          models: provider.models.filter((model) => typeof model?.id === 'string'),
        }))
    }

    /** Zero the lifetime totals. */
    async function resetUsageTotals(signal) {
      const body = await callRoute('/composer-quill/usage', { reset: true }, signal)
      return body !== null && typeof body === 'object' ? body : null
    }

    /** The user's own past messages for this Session (no model call). */
    async function fetchHistory(sessionId, signal) {
      const body = await callRoute('/composer-quill/history', { sessionId }, signal)
      return Array.isArray(body?.items) ? body.items : []
    }

    async function callRoute(path, payload, signal) {
      const headers = requestHeaders()
      const response = await fetch(path, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...payload, model: currentConfig().modelRoute, reasoning: currentConfig().reasoning, locale: browserLocale(), language: payload.draft === '' ? currentConfig().language : 'auto' }),
        signal,
        credentials: 'same-origin',
      })
      if (!response.ok) {
        let message = `request failed (HTTP ${response.status})`
        try {
          const body = await response.json()
          if (typeof body?.error?.message === 'string' && body.error.message !== '') message = body.error.message
        } catch {
          // Non-JSON body: keep the status message.
        }
        throw Object.assign(new Error(message), { status: response.status })
      }
      return await response.json()
    }
