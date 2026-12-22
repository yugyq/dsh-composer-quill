/**
 * dsh-composer-quill — Client half.
 *
 * Two capabilities, one entry each, both optional (Settings → General toggle):
 *  1. next message — after a turn settles, up to three likely next messages are
 *     painted as inline ghost text in the empty composer; Tab inserts one, ←/→ cycle;
 *  2. compose — while typing, a pause asks for ONE message that both finishes the
 *     draft and tidies it (typos, punctuation, structure). Tab takes it: the
 *     missing tail is inserted when the rewrite merely extends the draft, and the
 *     whole draft is replaced when the rewrite also changes what is already there.
 *
 * Completion and cleanup are therefore a single entry rather than two. Nothing
 * mutates the draft without an explicit accept.
 *
 * The inline ghost is a fixed layer on <body>: above the composer's pane, below the
 * host's menus, popovers and dialogs (see LAYER_Z_INDEX in ghost-layer.js), so a
 * long suggestion can grow past the composer card without covering host overlays.
 * Hints live in the composer dock row in normal flow, so a suggestion stays
 * reachable even without the inline layer.
 *
 * A beacon is posted once per mount and one `paint` report records the real
 * rects, so a silent failure leaves a trace in the Host's composer-quill.log.
 */
window.__ModuleLoader__.load({
  id: 'dsh-composer-quill',
  factory(require) {
// --- prelude.js — concatenated into client.js by dev/tools/build-client.mjs ---
    const React = require('react')
    const h = React.createElement

    const NS = 'composer-quill'
    const BUILD = '0.35.13'
    const CLIENT_REVISION = 'e29813b246c9'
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
        : id.replace(/["\\]/g, '\\/* @@CLIENT_BODY@@ */')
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
// --- attachments.js — concatenated into client.js by dev/tools/build-client.mjs ---
    /** A composer rarely holds more than a screenshot and a file at once. */
    const MAX_DESCRIBED_ATTACHMENTS = 8

    /**
     * What the composer is holding, in the only shape this plugin is allowed to send.
     *
     * The browser uploads every attachment before the message is sent, so by the time
     * a suggestion is asked for the Host already holds the bytes and has handed back a
     * receipt per file. We forward that receipt and nothing else: the request body
     * stays a few hundred bytes, and the plugin never becomes a second way to move a
     * file. An attachment that is still uploading is described without a receipt —
     * the Host then tells the model the picture is not visible yet, which is true.
     */
    function attachmentPort(ctx) {
      const conversationOf = () => {
        // The runtime gates direct service access on the plugin's declared inject and
        // throws for the rest, so a plain `ctx.conversation` can be a denial rather
        // than a value. The declared path is tried first, the lookup is the fallback.
        try {
          const declared = ctx?.conversation
          if (declared !== undefined && declared !== null) return declared
        } catch {}
        try {
          return ctx?.get?.('conversation') ?? null
        } catch {
          return null
        }
      }
      const subscribe = (notify) => {
        try {
          const uploads = conversationOf()?.fileUploads
          const stop = uploads?.subscribe?.(notify)
          if (typeof stop === 'function') return stop
        } catch {
          // Older hosts only expose snapshots through the conversation service.
        }
        return () => {}
      }
      const uploadsOf = (conversation) => {
        try {
          const store = conversation?.fileUploads
          return typeof store?.getSnapshot === 'function' ? (store.getSnapshot() ?? {}) : {}
        } catch {
          return {}
        }
      }
      // Why the last describe() came back the way it did. The dock reports it, so a
      // silent empty list can be told apart from an empty composer in the log.
      let lastNote = ''
      // How many the composer actually holds. Past MAX_DESCRIBED_ATTACHMENTS the rest
      // are not described, and the Host is told how many it is not being shown.
      let lastTotal = 0
      const describe = (input) => {
        const ids = Array.isArray(input?.attachmentIds) ? input.attachmentIds : []
        lastTotal = ids.length
        lastNote = ids.length === 0 ? 'none' : ''
        if (ids.length === 0) return []
        const conversation = conversationOf()
        if (conversation === null) lastNote = 'no-conversation'
        let drafted = []
        try {
          drafted = typeof conversation?.resolveDraftAttachments === 'function'
            ? (conversation.resolveDraftAttachments(ids) ?? [])
            : []
        } catch {
          drafted = []
        }
        if (drafted.length === 0) lastNote = conversation?.resolveDraftAttachments === undefined ? 'no-resolver' : 'unresolved'
        const uploads = uploadsOf(conversation)
        const described = []
        for (const item of drafted) {
          const name = typeof item?.file?.name === 'string' ? item.file.name : ''
          const bytes = Number.isFinite(item?.file?.size) ? item.file.size : 0
          const upload = uploads[typeof item?.id === 'string' ? item.id : '']
          const receiptId = upload?.status === 'ready' && typeof upload.receiptId === 'string' ? upload.receiptId : ''
          // Why the receipt is missing changes what the model should say: an upload
          // still running is a wait, one the Host refused is a dead end.
          const status = upload?.status === 'ready' || upload?.status === 'uploading' || upload?.status === 'error'
            ? upload.status
            : 'missing'
          described.push({ kind: item?.kind === 'image' ? 'image' : 'file', name, bytes, receiptId, status })
          if (described.length >= MAX_DESCRIBED_ATTACHMENTS) break
        }
        lastNote = lastNote === '' ? `ok:${described.length}:${described.filter(item => item.receiptId !== '').length}` : lastNote
        return described
      }
      const probe = () => lastNote
      const total = () => lastTotal
      /**
       * The same shape the Host stamps into its request trace, so a log line from
       * either side reads identically. An unready attachment has no receipt: its
       * name stands in, which still changes when a different file is picked.
       */
      const key = (described, count = 0) => {
        const list = Array.isArray(described) ? described : []
        const stamp = list
          .map((item) => `${item?.kind === 'image' ? 'image' : 'file'}:${item?.receiptId ? item.receiptId : (item?.name ?? '')}:${Number.isFinite(item?.bytes) ? item.bytes : 0}${item?.status === 'uploading' || item?.status === 'error' ? `:${item.status}` : ''}`)
          .join(',')
        // Same convention as the Host's stamp: dropping the tenth file must read as a
        // different question than dropping none.
        const total = Number.isFinite(count) ? Math.floor(count) : 0
        return total > list.length ? `${stamp}+${total}` : stamp
      }
      return { describe, probe, total, key, subscribe }
    }
// --- store.js — concatenated into client.js by dev/tools/build-client.mjs ---

    function createSnapshotStore(initial) {
      let value = initial
      const listeners = new Set()
      return {
        getSnapshot: () => value,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        set: (next) => {
          if (Object.is(next, value)) return
          value = next
          for (const listener of [...listeners]) listener()
        },
      }
    }

    const IDLE = Object.freeze({
      sessionId: null, phase: 'idle', kind: 'next', items: [], index: 0, error: null, request: null, itemsRequest: null,
    })

    /**
     * Which gate stops this request, and what to do about it. Pure: every input is
     * passed in, so the ORDER of the decisions is testable without React, timers or a
     * network. Mirrors request() exactly — see docs/REQUEST_STATE_MACHINE.md.
     */
    function gateFor(input) {
      const live = input?.live ?? {}
      const mode = input?.mode === 'next' ? 'next' : 'compose'
      const now = Number.isFinite(input?.now) ? input.now : Date.now()
      const force = input?.force === true
      // A manual ask is the user overriding an earlier decision: it is the only way
      // back from "Esc closed this draft", so it skips the dismissal and the reuse
      // gates. Everything that protects the Host (no session, backoff, a turn in
      // flight, a too-short draft) still applies.
      const explicit = input?.explicit === true
      // "||" not "??": an empty forDraft means "use whatever is in the composer now".
      const draftNow = mode === 'next' ? '' : (input?.forDraft || live.draft || '')
      // The attachments belong in the key: the same draft with a different picture is
      // a different question, and every dedupe below compares keys.
      const attachmentKey = typeof input?.attachmentKey === 'string' ? input.attachmentKey : ''
      // Only appended when there is something to append: the key of a plain
      // draft stays exactly what it always was.
      const key = mode + "|" + draftNow + (attachmentKey === '' ? '' : "|" + attachmentKey)
      const effects = []
      const stop = (gate) => ({ verdict: 'stop', gate, draftNow, key, effects })
      const send = (gate) => ({ verdict: 'send', gate, draftNow, key, effects })

      if (!live.enabled || live.sessionId === null) return stop('G1')
      // Per-feature switches: the mode itself may be off while the other one runs.
      if (mode === 'next' && live.nextEnabled === false) return stop('G0')
      if (mode === 'compose' && live.composeEnabled === false) return stop('G0')
      if (now < (input?.blockedUntil ?? 0)) return stop('G2')

      const served = input?.served ?? { key: '', at: 0 }
      // The stored answer belongs to the session that asked for it: another session in
      // the same tab must not be answered with it (and cannot, since the key carries
      // the session). "force" means the caller decided this question is new (the model
      // or the language changed), so a hydrated answer may not stand in for it either.
      const servedKey = live.sessionId + "|" + key
      if (!force && !explicit && served.key === servedKey && now - served.at < SERVED_TTL_MS) {
        effects.push({ type: 'report', name: 'reuse', detail: 'store' })
        return stop('G3')
      }

      if (!force) {
        const lastCall = input?.lastCall ?? { key: '', at: 0 }
        if (lastCall.key === key && now - lastCall.at < DEDUPE_MS) {
          effects.push({ type: 'report', name: 'dedupe', detail: mode })
          effects.push({ type: 'reschedule', wait: Math.max(80, DEDUPE_MS - (now - lastCall.at)) })
          return stop('G4a')
        }
        const stored = input?.stored ?? null
        if (mode === 'compose'
          && attachmentKey === ''
          && stored !== null
          && stored.sessionId === live.sessionId
          && stored.kind === 'compose'
          && stored.request !== null
          && stored.request !== null && stored.request !== undefined && stored.request.draft === draftNow
          && (stored.phase === 'ready' || stored.phase === 'empty')) {
          effects.push({ type: 'report', name: 'reuse', detail: stored.phase })
          effects.push({ type: 'mark-last-call' })
          return stop('G4b')
        }
        // Passed the dedupe: the call is claimed even if a later gate stops it —
        // request() writes lastCall before the running/short/dismissed checks.
        effects.push({ type: 'mark-last-call' })
      }

      if (mode === 'next') {
        if (live.running === true || live.draftEmpty !== true) return stop('G5ad')
      } else {
        if (live.running === true) return stop('G5a')
        if (draftNow.trim().length < MIN_DRAFT_CHARS) return stop('G5b')
        if (!explicit && input?.dismissed != null && input.dismissed === draftNow) return stop('G5c')
        const stored = input?.stored ?? null
        if (stored !== null && stored.phase === 'loading' && stored.request !== null && stored.request !== undefined && inFlightCovers(stored.request.draft, draftNow)) {
          effects.push({ type: 'report', name: 'reuse', detail: 'in-flight' })
          return stop('G6')
        }
      }

      return send('G7')
    }

    /**
     * What the dock remembers about the draft in the composer. Pure, so the one-shot
     * guards ("already painted", "already covered", "has typed here") can be tested
     * without React.
     */
    function createDockBooking() {
      return { painted: '', covered: '', hadDraft: false, dismissed: null, switched: null }
    }

    function dockReducer(booking, action) {
      switch (action?.type) {
        case 'painted':
          return booking.painted === action.key ? booking : { ...booking, painted: action.key }
        case 'covered':
          return booking.covered === action.draft ? booking : { ...booking, covered: action.draft }
        case 'not-covered':
          return booking.covered === '' ? booking : { ...booking, covered: '' }
        case 'typed':
          return booking.hadDraft ? booking : { ...booking, hadDraft: true }
        case 'cleared':
          return booking.hadDraft ? { ...booking, hadDraft: false } : booking
          case 'dismissed':
            return booking.dismissed === action.draft ? booking : { ...booking, dismissed: action.draft }
          case 'undismissed':
            return booking.dismissed === null ? booking : { ...booking, dismissed: null }
          case 'switch-started':
            return booking.switched === action.draft ? booking : { ...booking, switched: action.draft }
          case 'switch-settled':
            return booking.switched === null ? booking : { ...booking, switched: null }
          case 'composer-empty':
            // Emptied on purpose: forget the dismissal and the "has typed here" flag,
            // keep the paint/cover bookkeeping.
            return booking.dismissed === null && booking.hadDraft === false
              ? booking
              : { ...booking, dismissed: null, hadDraft: false }
        default:
          return booking
      }
    }

    /**
     * True while a request for this exact draft is already scheduled but has not gone
     * out. The typing path schedules on a short delay; the safety net polls on a slow
     * one; without this the two can both fire for the same draft.
     */
    function claimBlocksRetrigger(claim, text, now) {
      if (claim === null || typeof claim !== 'object') return false
      if (typeof claim.key !== 'string' || typeof claim.until !== 'number') return false
      if (now >= claim.until) return false
      return claim.key === `compose|${text}`
    }

    /**
     * The three composer shortcuts, stored as canonical chords and shown verbatim in
     * the settings panel. `Esc` (not `Escape`) because that is what the UI has always
     * called it; the parser accepts both spellings.
     */
    const DEFAULT_KEYS = Object.freeze({ accept: 'Tab', dismiss: 'Esc', manual: 'Ctrl+Shift+Space' })
    const HOTKEY_MODIFIERS = Object.freeze(['Ctrl', 'Alt', 'Shift', 'Meta'])
    /**
     * Keys that never type text, so binding one without a modifier cannot break the
     * composer. Any other key needs Ctrl/Alt/Meta: Shift alone still produces a
     * character, which is exactly what must not be swallowed while typing.
     */
    const HOTKEY_BARE_KEYS = Object.freeze([
      'Tab', 'Esc', 'Backspace', 'Delete', 'Insert',
      'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown',
      'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
    ])
    const KEY_ALIASES = Object.freeze({
      escape: 'Esc', esc: 'Esc', tab: 'Tab', enter: 'Enter', return: 'Enter',
      space: 'Space', spacebar: 'Space',
      backspace: 'Backspace', delete: 'Delete', del: 'Delete', insert: 'Insert', ins: 'Insert',
      up: 'ArrowUp', arrowup: 'ArrowUp', down: 'ArrowDown', arrowdown: 'ArrowDown',
      left: 'ArrowLeft', arrowleft: 'ArrowLeft', right: 'ArrowRight', arrowright: 'ArrowRight',
      home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown',
    })

    /** One non-modifier key, in the spelling the settings panel shows. */
    function normalizeHotkeyKey(value) {
      if (typeof value !== 'string') return null
      if (value === ' ') return 'Space'
      const raw = value.trim()
      if (raw === '') return null
      if (raw.length === 1) return /[a-z]/i.test(raw) ? raw.toUpperCase() : raw
      const alias = KEY_ALIASES[raw.toLowerCase()]
      if (alias !== undefined) return alias
      if (/^f(?:[1-9]|1[0-2])$/i.test(raw)) return `F${raw.slice(1)}`
      return null
    }

    /**
     * A chord as { key, ctrl, alt, shift, meta }, or null when it is malformed.
     * Exactly one non-modifier key is required: "Ctrl" alone is not a shortcut.
     */
    function parseHotkey(value) {
      if (typeof value !== 'string') return null
      const parts = value.split('+').map((part) => part.trim()).filter((part) => part !== '')
      if (parts.length === 0) return null
      const parsed = { key: '', ctrl: false, alt: false, shift: false, meta: false }
      for (const part of parts) {
        const modifier = HOTKEY_MODIFIERS.find((name) => name.toLowerCase() === part.toLowerCase())
        if (modifier !== undefined) {
          parsed[modifier.toLowerCase()] = true
          continue
        }
        const key = normalizeHotkeyKey(part)
        if (key === null || parsed.key !== '') return null
        parsed.key = key
      }
      return parsed.key === '' ? null : parsed
    }

    /** Deterministic spelling: modifiers in Ctrl, Alt, Shift, Meta order. */
    function formatHotkey(parsed) {
      const parts = []
      for (const name of HOTKEY_MODIFIERS) if (parsed[name.toLowerCase()] === true) parts.push(name)
      parts.push(parsed.key)
      return parts.join('+')
    }

    /** "ctrl + shift + space" -> "Ctrl+Shift+Space"; null when unusable. */
    function normalizeHotkey(value) {
      const parsed = parseHotkey(value)
      return parsed === null ? null : formatHotkey(parsed)
    }

    /** The key a KeyboardEvent carries, normalised the same way as stored chords. */
    function keyFromEvent(event) {
      if (event === null || typeof event !== 'object') return null
      if (typeof event.key !== 'string' || event.key === '') return null
      return normalizeHotkeyKey(event.key)
    }

    /** The chord a keydown represents, or null for a modifier-only press. */
    function hotkeyFromEvent(event) {
      const key = keyFromEvent(event)
      if (key === null) return null
      return normalizeHotkey(formatHotkey({
        key,
        ctrl: event.ctrlKey === true,
        alt: event.altKey === true,
        shift: event.shiftKey === true,
        meta: event.metaKey === true,
      }))
    }

    /**
     * Whether this keydown is the recorded chord. Modifiers must match exactly:
     * a bare "Tab" binding must not fire on Shift+Tab, which belongs to the host.
     */
    function eventMatchesHotkey(event, value) {
      const parsed = parseHotkey(value)
      if (parsed === null || event === null || typeof event !== 'object') return false
      if ((event.ctrlKey === true) !== parsed.ctrl) return false
      if ((event.altKey === true) !== parsed.alt) return false
      if ((event.shiftKey === true) !== parsed.shift) return false
      if ((event.metaKey === true) !== parsed.meta) return false
      const key = keyFromEvent(event)
      return key !== null && key.toLowerCase() === parsed.key.toLowerCase()
    }

    /**
     * Whether a chord can be saved without hijacking ordinary typing. A printable
     * key, Space or Enter needs Ctrl/Alt/Meta; function and navigation keys do not.
     */
    function isSafeHotkey(value) {
      const parsed = parseHotkey(value)
      if (parsed === null) return false
      const printable = Array.from(parsed.key).length === 1 || parsed.key === 'Space' || parsed.key === 'Enter'
      if (printable) return parsed.ctrl || parsed.alt || parsed.meta
      return HOTKEY_BARE_KEYS.includes(parsed.key)
    }

    /**
     * Tab accepts, but only the bare key: Shift+Tab, Alt+Tab and any Ctrl/Meta combo
     * belong to the host's focus navigation. Without an escape hatch a keyboard user
     * would have to dismiss the suggestion to move focus at all. Kept as the named
     * default so the rule survives a configurable accept key.
     */
    function isAcceptKey(event) {
      return eventMatchesHotkey(event, DEFAULT_KEYS.accept)
    }

    /**
     * What a manual keypress asks for. An empty composer has nothing to continue,
     * so the only useful question there is the next-message prediction; anything
     * else is a completion. Pure, so the routing is testable without a DOM.
     */
    function manualAsk(draft) {
      const text = typeof draft === 'string' ? draft : ''
      return text.trim() === '' ? { mode: 'next', draft: '' } : { mode: 'compose', draft: text }
    }

    /** 1234 -> "1.2k", 1200000 -> "1.2M". Below 1000 stays exact. */
    function formatTokens(value) {
      const number = Number(value) || 0
      if (number < 1000) return String(number)
      if (number < 1_000_000) return `${(number / 1000).toFixed(number < 10_000 ? 1 : 0)}k`
      return `${(number / 1_000_000).toFixed(1)}M`
    }

    /** Micro-USD -> "$0.0042". Sub-cent values keep four decimals. */
    /** Micro-USD in the ledger -> CNY for display. The rate travels with the table. */
    function formatCost(micro, cnyPerUsd = 7.1) {
      const cny = ((Number(micro) || 0) / 1_000_000) * (Number(cnyPerUsd) || 7.1)
      if (cny === 0) return '¥0'
      if (cny < 0.01) return `¥${cny.toFixed(4)}`
      if (cny < 1) return `¥${cny.toFixed(3)}`
      return `¥${cny.toFixed(2)}`
    }

    /**
     * Which state the one-line row shows. Pure, so the precedence is testable: a
     * failure outranks an undo offer, which outranks a suggestion.
     */
    function statusChipKind(input) {
      if (input?.pending === true) return 'pending'
      if (typeof input?.failure === 'string' && input.failure !== '') return 'error'
      if (input?.empty === true) return 'empty'
      if (input?.undo === true) return 'undo'
      if (typeof input?.suggestion === 'string' && input.suggestion !== '') return 'suggestion'
      return 'idle'
    }

    /**
     * What a screen reader should hear. Pure, so the transitions are testable:
     * failure first, then a settled suggestion, then "working".
     */
    function describeAnnouncement(input) {
      const t = input?.t ?? ((key) => key)
      const failure = typeof input?.failure === 'string' ? input.failure : ''
      const status = typeof input?.status === 'string' ? input.status : ''
      if (failure !== '') return labelLine(t, t('hint.error'), failure.slice(0, 80))
      if (status !== '') return `${t('status.prefix')}${status.slice(0, 60)}`
      if (input?.busy === true) return t('hint.pending')
      return ''
    }

    /**
     * A suggestion is a non-empty string or it is nothing. Both transports go through
     * this: a malformed JSON answer used to reach the renderer and throw there.
     */
    function usableItems(value) {
      return Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item !== '') : []
    }

    function createGhostStore() {
      const store = createSnapshotStore(IDLE)
      let controller = null
      // Which request the controller above belongs to. A controller outlives a
      // session switch, so "is this still the current request" must be asked of the
      // snapshot, not of the variable.
      let controllerId = null
      let acc = ''
      let streamMode = 'full'
      // After a few suggestions ignored in a row, the rewrite is the expensive kind
      // the user keeps throwing away. Suppression withholds those while tails keep
      // arriving; the flag lives here because every paint path goes through it.
      let suppressRewrites = false
      // The streak lives here too: the ignore sites are spread across sibling hooks
      // that share nothing but this store. The limit is a setting now (off / 1 / 2);
      // 0 means never, and the default is the measured single ignore.
      let allowSuppress = true
      let ignoreLimit = IGNORE_STREAK_LIMIT
      let ignoredStreak = 0
      const recomputeSuppress = () => {
        suppressRewrites = allowSuppress && ignoreLimit > 0 && ignoredStreak >= ignoreLimit
      }
      // True while the current stream is buffered instead of painted: the mode only
      // arrives with the `start` frame, and half a rewrite on screen is worse than a
      // suggestion that shows up whole.
      let holding = false
      let lastSuppressed = false
      // True while a streamed proposal is on screen and its request is still open: a
      // cancel then means the text must go, not just the request.
      let streaming = false
      // The draft this stream was requested for. A retained proposal may belong
      // to an older draft, so the base must come from the request, not the store.
      let streamBase = ''
      let streamSuggestionId = ''
      // The Host's id for the suggestion on screen (#18 follow-up). It is what a
      // capture row and an accept/ignore line share; the draft hash alone collides
      // on retriggers and changes when the user types while a request is in flight.
      // What is on screen: the id the Host gave this showing, the draft it was written
      // for, and the part nobody has typed yet. "Followed" means the user typed that
      // part themselves instead of pressing Tab, so the comparison has to happen here —
      // the text never leaves the browser.
      let shownId = ''
      let shownDraft = ''
      // One showing resolves once: either the user produced the tail (followed) or the
      // draft moved off the one it was written for (typed-over). Keeping two flags let
      // the same suggestion land in both buckets when someone deletes text and then
      // types the tail back by hand.
      let shownResolved = false
      // A clear while something is on screen is usually the user sending the
      // draft: the draft empties a beat before the turn starts, so the running
      // branch has nothing left to report. Keep the identity for that beat.
      let pendingTurn = null
      // Who to tell when that beat passes without anyone claiming the showing. The
      // store keeps this timer because the dock's effect does not run on the beat
      // that empties the draft, so a React-side deadline never fires.
      /** @type {any} */
      let pendingTimer = null
      // Any explicit outcome has already claimed the showing: a later clear (the send
      // path empties the draft right after it) must not arm the window again.
      let outcomeTaken = false
      let turnStartedListener = null
      const pendingWindowMs = 1500

      const cancelPendingTurn = () => {
        if (pendingTimer !== null) {
          clearTimeout(pendingTimer)
          pendingTimer = null
        }
        pendingTurn = null
      }

      const armPendingTurn = (entry) => {
        if (pendingTimer !== null) clearTimeout(pendingTimer)
        pendingTurn = entry
        if (typeof turnStartedListener !== 'function') return
        pendingTimer = setTimeout(() => {
          pendingTimer = null
          const seen = pendingTurn
          pendingTurn = null
          if (seen !== null && typeof turnStartedListener === 'function') turnStartedListener(seen)
        }, pendingWindowMs)
        if (typeof pendingTimer?.unref === 'function') pendingTimer.unref()
      }
      // Every tail this showing has proposed, with the draft it was proposed for.
      // Typing runs concurrently with painting: the ghost repaints while the user is
      // still typing the previous tail, so comparing only against the newest tail
      // never matches — 86 showings and zero `followed` rows on a real machine.
      let shownPaints = []
      let followedId = ''
      // Every request gets a number, and every write has to quote it. Two keystrokes
      // and two answers used to be distinguishable only by draft text, which is the
      // same string in all the interesting races.
      let requestEpoch = 0
      // Frames that arrived for a request the user had already moved past. Counting
      // them turns a silent race into something the log can show.
      let droppedFrames = 0

      /**
       * The identity of one question: which Session, which draft, which attachment,
       * which attempt. `epoch` is local and monotonic; the Host's cache epoch is a
       * separate thing and never reaches this store.
       */
      const newRequest = (sessionId, draft, attachmentKey) => {
        requestEpoch += 1
        return {
          sessionId: typeof sessionId === 'string' ? sessionId : '',
          draft: typeof draft === 'string' ? draft : '',
          attachmentKey: typeof attachmentKey === 'string' ? attachmentKey : '',
          epoch: requestEpoch,
        }
      }

      // The ONE writer. Every state change names the request it belongs to, and
      // `sessionId` is a denormalised copy of that identity -- nothing else may
      // assign it. Starting a request is always allowed (that is the whole point of
      // switching identity); a FRAME from an older request is not, and goes through
      // frame() below instead of re-checking the same condition at eight call sites.
      const commit = (id, patch) => {
        const current = store.getSnapshot()
        store.set({
          ...current,
          ...patch,
          request: id,
          sessionId: id === null ? null : id.sessionId,
        })
        return true
      }

      /** Write a frame only if it still belongs to the request on screen. */
      const frame = (id, patch) => {
        if (id === undefined || store.getSnapshot().request !== id) {
          droppedFrames += 1
          return false
        }
        return commit(id, patch)
      }

      const cancel = () => {
        const cancelled = controllerId
        if (controller !== null) {
          controller.abort()
          controller = null
        }
        controllerId = null
        // Without this the dock keeps showing "补写中…" after a cancel (switching
        // Sessions, starting a turn) and nothing ever clears it.
        const current = store.getSnapshot()
        if (current.phase === 'loading' && current.request === cancelled) commit(null, { phase: 'idle' })
      }
      const noteSuggestionId = (id, draft, text) => {
        // A restored suggestion can arrive for the empty draft right after a send;
        // that is not a new showing, so it must not close the turn-started window.
        if (typeof draft === 'string' && draft !== '') cancelPendingTurn()
        const nextId = typeof id === 'string' ? id : ''
        if (nextId !== shownId) {
          shownPaints = shownPaints.filter((paint) => typeof draft === 'string' && draft !== '' && draft.startsWith(paint.draft))
          outcomeTaken = false
          shownResolved = false
        }
        shownId = nextId
        shownDraft = typeof draft === 'string' ? draft : ''
        const full = typeof text === 'string' ? text : ''
        const tail = shownDraft !== '' && full.startsWith(shownDraft) ? full.slice(shownDraft.length) : full
        if (tail.trimEnd() !== '') {
          const key = `${nextId}\u0000${shownDraft}\u0000${tail}`
          if (!shownPaints.some((paint) => paint.key === key)) {
            shownPaints.push({ id: nextId, key, draft: shownDraft, tail })
            if (shownPaints.length > 8) shownPaints.shift()
          }
        }
      }

      const proposalOf = () => (streamMode === 'append' ? `${streamBase.replace(/\s+$/, '')}${acc}` : acc)
      return {
        getSnapshot: store.getSnapshot,
        subscribe: store.subscribe,
        /** The identity of the question about to be asked. */
        newRequest,
        /** Off (0), pause after one ignore (1), or after two (2). */
        setIgnoreLimit: (limit) => {
          const value = Number(limit)
          ignoreLimit = value === 0 ? 0 : value >= 2 ? 2 : 1
          allowSuppress = ignoreLimit > 0
          recomputeSuppress()
        },
        /** A suggestion was shown and thrown away. */
        noteIgnored: () => {
          // Someone already accounted for this showing (a dismissal, a send the turn
          // branch saw, typing over): the turn window must not add a second row.
          cancelPendingTurn()
          outcomeTaken = true
          shownPaints = []
          ignoredStreak += 1
          recomputeSuppress()
          return ignoredStreak
        },
        /** One accept earns rewrites back. */
        noteAccepted: () => {
          // Accepting resolves the showing: nothing left for the turn window to say.
          cancelPendingTurn()
          outcomeTaken = true
          shownPaints = []
          ignoredStreak = 0
          recomputeSuppress()
        },
        /** A Session switch starts over. */
        resetStreak: () => {
          ignoredStreak = 0
          recomputeSuppress()
        },
        /** What the suppression rule is currently doing, for the dock-state beacon. */
        suppressState: () => ({ on: suppressRewrites, streak: ignoredStreak, allow: allowSuppress, limit: ignoreLimit }),
        /** True once, if the last finished stream was withheld on purpose. */
        takeSuppressed: () => {
          const was = lastSuppressed
          lastSuppressed = false
          return was
        },
        /** How many frames were dropped because their request was no longer live. */
        streamDropped: () => droppedFrames,
        cancel: (sessionId) => {
          // Esc in one pane must not abort the request another pane is waiting on.
          const current = store.getSnapshot()
          if (sessionId !== undefined && current.sessionId !== null && current.sessionId !== sessionId) return
          cancel()
          if (!streaming) return
          streaming = false
          acc = ''
          streamMode = 'full'
          streamBase = ''
          commit(null, { phase: 'idle', items: [], index: 0, error: null, itemsRequest: null })
        },
        /** Streaming compose: same snapshot shape, filled in as deltas arrive. */
        streamStart: (request, kind) => {
          cancel()
          streaming = true
          controller = new AbortController()
          controllerId = request
          acc = ''
          streamMode = 'full'
          streamBase = request.draft
          streamSuggestionId = ''
          lastSuppressed = false
          // A compose answer may still turn out to be a rewrite, so nothing is
          // painted until the `start` frame says which case it is.
          holding = suppressRewrites && kind === 'compose'
          const previous = store.getSnapshot()
          // Keep the proposal that is already on screen; the first delta of this
          // request replaces it. Otherwise every keystroke blanks the composer.
          const keep = !holding
            && previous.sessionId === request.sessionId
            && previous.kind === kind
            && previous.items.length > 0
          commit(request, {
            phase: 'loading',
            kind,
            items: keep ? previous.items : [],
            itemsRequest: keep ? (previous.itemsRequest ?? previous.request) : null,
            index: keep ? Math.min(previous.index, previous.items.length - 1) : 0,
            error: null,
          })
          return controller
        },
        /** Switch proposal mode without clearing what is already on screen. */
        streamModeSet: (mode, id, request = store.getSnapshot().request) => {
          if (store.getSnapshot().request !== request) return
          if (typeof id === 'string') streamSuggestionId = id
          streamMode = mode === 'append' ? 'append' : 'full'
          if (streamMode === 'full') frame(request, { phase: 'loading', items: [], itemsRequest: null })
          // A tail is welcome even while suppressed: release the hold so the deltas
          // that follow paint as usual.
          if (mode === 'append') holding = false
        },
        streamRetract: (mode, request) => {
          if (store.getSnapshot().request !== request) {
            frame(request, {})
            return
          }
          acc = ''
          streamMode = mode === 'append' ? 'append' : 'full'
          if (streamMode === 'append') holding = false
          frame(request, { items: [], itemsRequest: null })
        },
        streamDelta: (text, request) => {
          if (typeof text !== 'string' || text === '') return
          if (store.getSnapshot().request !== request) {
            frame(request, {})
            return
          }
          acc += text
          // Withheld: keep the scratch text, leave the composer alone.
          // Full replacements must first pass the host's final validation.
          // Only an append may be accepted while its stream is incomplete.
          if (holding || streamMode !== 'append') return
          // The store may still carry the proposal of an older draft (retention):
          // this result belongs to the draft the stream was requested for.
          if (store.getSnapshot().itemsRequest !== request) noteSuggestionId(streamSuggestionId, request.draft, '')
          frame(request, { phase: 'ready', items: [proposalOf()], itemsRequest: request })
        },
        streamFinal: (text, mode, request, id = streamSuggestionId) => {
          if (store.getSnapshot().request !== request) {
            frame(request, {})
            return
          }
          streaming = false
          if (mode === 'append' || mode === 'full') streamMode = mode
          if (holding && streamMode === 'full') {
            // Suppressed rewrite: better silent than covering the draft the user is
            // still typing.
            holding = false
            lastSuppressed = true
            acc = ''
            frame(request, { phase: 'empty', items: [], itemsRequest: null })
            return
          }
          holding = false
          if (typeof text === 'string') {
            // The Host sends the whole proposal; rebasing it here keeps the
            // spacing and trailing punctuation that the tail alone would lose.
            const base = streamBase.replace(/\s+$/, '')
            acc = streamMode === 'append' && base !== '' && text.startsWith(base)
              ? text.slice(base.length)
              : text
          }
          const proposal = proposalOf()
          noteSuggestionId(id, request.draft, proposal)
          frame(request, { phase: 'ready', items: [proposal], itemsRequest: request })
        },
        streamDone: (meta, request) => {
          if (store.getSnapshot().request !== request) {
            frame(request, {})
            return
          }
          streaming = false
          controller = null
          controllerId = null
          const current = store.getSnapshot()
          const items = usableItems(current.items)
          const unchanged = meta !== null && typeof meta === 'object' && (meta.reason === 'unchanged' || meta.reason === 'echo')
          // An error for this draft outranks a later "nothing to add": the user asked
          // once, it failed, and a quiet empty answer must not erase that fact.
          if (unchanged && current.phase === 'error') return
          frame(request, {
            phase: unchanged || items.length === 0 ? 'empty' : 'ready',
            // The Host said "nothing to change" for this draft: keeping the older
            // proposal would offer a suggestion it just rejected.
            items: unchanged ? [] : items,
            itemsRequest: unchanged ? null : request,
            error: null,
          })
        },
        streamFail: (message, request) => {
          if (store.getSnapshot().request !== request) {
            frame(request, {})
            return
          }
          streaming = false
          controller = null
          controllerId = null
          // The identity is what keeps the retry budget pointed at the right draft:
          // a failure for an older request cannot overwrite this one's state.
          frame(request, { phase: 'error', items: [], error: message, itemsRequest: null })
        },
        clear: (sessionId) => {
          const current = store.getSnapshot()
          if (sessionId !== undefined && current.sessionId !== null && current.sessionId !== sessionId) return
          cancel()
          // The streaming scratch space outlives the snapshot: without this the next
          // result is composed onto the draft that was cleared ("old draft + new tail").
          // The id is the join key: a showing that was cleared is worth reporting even
          // when the draft it was written for is already gone (the Host empties the
          // composer first, and the store has no draft to remember by then).
          if (shownId !== '' && !outcomeTaken && !shownResolved) {
            armPendingTurn({ id: shownId, draft: shownDraft, at: Date.now() })
          }
          acc = ''
          streamMode = 'full'
          streamBase = ''
          shownId = ''
          shownDraft = ''
          shownResolved = false
          shownPaints = []
          commit(null, { phase: 'idle', kind: 'next', items: [], index: 0, error: null, itemsRequest: null })
        },
        /**
         * Show a suggestion that was computed earlier (from localStorage) without
         * asking the Host again. A live result always wins over a stored one.
         */
        hydrate: (request, kind, items) => {
          if (!Array.isArray(items) || items.length === 0) return false
          // A stored compose answer may be a rewrite and carries no mode: while
          // suppressed, keep the store quiet and let a live request decide.
          if (suppressRewrites && kind === 'compose') return false
          const current = store.getSnapshot()
          if (current.sessionId === request.sessionId && current.items.length > 0) return false
          if (current.sessionId === request.sessionId && current.phase === 'loading') return false
          commit(request, { phase: 'ready', kind, items, index: 0, error: null })
          return true
        },
        cycle: (step) => {
          const current = store.getSnapshot()
          const total = current.items.length
          if (total < 2) return
          commit(current.request, { index: (current.index + step + total) % total })
        },
        /**
         * Mark a request as started at schedule time (before the debounce fires)
         * so the UI can show a busy affordance immediately, while keeping the
         * proposal that is already on screen.
         */
        begin: (request, kind) => {
          cancel()
          controller = new AbortController()
          controllerId = request
          const previous = store.getSnapshot()
          // Keep the proposal that is already on screen: a new request must not
          // blank the composer for a second. A retained proposal keeps its own
          // identity, so the prefix arithmetic still matches what it was built from.
          const keep = previous.sessionId === request.sessionId
            && previous.kind === kind
            && previous.items.length > 0
          commit(request, {
            phase: 'loading',
            kind,
            items: keep ? previous.items : [],
            itemsRequest: keep ? (previous.itemsRequest ?? previous.request) : null,
            index: keep ? Math.min(previous.index, previous.items.length - 1) : 0,
            error: null,
          })
          return controller
        },
        settle: (request, active, kind, rawItems) => {
          if (controller !== active || active.signal.aborted) return
          controller = null
          controllerId = null
          // The streaming path already drops anything that is not a non-empty string;
          // a malformed JSON answer used to reach the renderer instead.
          const items = usableItems(rawItems)
          commit(request, {
            // 'empty' is a settled answer ("nothing to add"), not a pending state.
            phase: items.length === 0 ? 'empty' : 'ready',
            kind,
            items,
            index: 0,
            error: null,
          })
        },
        fail: (request, active, kind, message) => {
          if (controller !== active || active.signal.aborted) return
          controller = null
          controllerId = null
          commit(request, { phase: 'error', kind, items: [], index: 0, error: message, itemsRequest: null })
        },
        /**
         * Remember which suggestion the Host just handed us. Empty is a valid value:
         * an answer with no id (an older Host) must not keep crediting the last one.
         */
        noteSuggestionId,
        followedSuggestionId: () => followedId,
        outcomeClaimed: () => shownResolved || outcomeTaken,
        suggestionId: () => shownId,
        /** The showing a clear just took off screen, once, if it is recent. */
        takePendingTurn: (maxAgeMs = 1500) => {
          const seen = pendingTurn
          cancelPendingTurn()
          if (seen === null || Date.now() - seen.at > maxAgeMs) return null
          return seen
        },
        /**
         * Called when a showing was taken off screen and nobody claimed it inside the
         * window: that is a send, the one outcome the log could not see. Returns the
         * unsubscribe, and accepting a suggestion drops the timer.
         */
        onTurnStarted: (listener) => {
          turnStartedListener = typeof listener === 'function' ? listener : null
          if (turnStartedListener === null) cancelPendingTurn()
          return () => {
            if (turnStartedListener === listener) turnStartedListener = null
          }
        },
        // True at most once per showing: the text moved off the draft the tail was
        // written for, so this suggestion was neither accepted nor dismissed — it was
        // typed over. Without this bucket it counts as silence, mixed in with closed
        // windows and reloads.
        typedOver: (text) => {
          if (outcomeTaken || shownResolved || shownDraft === '') return false
          const now = String(text ?? '')
          // Emptying the box is the send path, not typing over: leave the showing for
          // the turn-started window to explain.
          if (now === '') return false
          // Still the draft, or a longer one that starts with it: the tail may still
          // apply, so nothing is resolved yet.
          if (now.startsWith(shownDraft)) return false
          shownResolved = true
          shownPaints = []
          return true
        },
        // True at most once per showing: the draft now ends with the tail that was
        // suggested, and the user got there without Tab.
        followed: (text) => {
          if (shownPaints.length === 0) return false
          const now = String(text ?? '').trimEnd()
          // A follow is "the draft grew into what we proposed", not "it still ends
          // with the newest tail": by the time a tail is finished the ghost has
          // usually been replaced by a proposal for the longer draft.
          const hit = [...shownPaints].reverse().find((paint) => {
            if (paint.id === shownId && (shownResolved || outcomeTaken)) return false
            const target = `${paint.draft}${paint.tail}`.trimEnd()
            return target !== '' && now.length > paint.draft.trimEnd().length && now.startsWith(target)
          })
          if (!hit) return false
          followedId = hit.id
          shownPaints = shownPaints.filter((paint) => paint.id !== hit.id)
          if (hit.id === shownId) shownResolved = true
          return true
        },
      }
    }

    // Detect two successive single-code-point additions, not a paste or edit.
    // Only the default pause adapts. Fast bursts already fit inside that pause.
    function typingCadence(previous, current) {
      const { draft, at, sessionId, attachmentKey, debounceMs } = current
      const elapsed = previous ? at - previous.at : 0
      const offset = previous?.draft.length ?? 0
      const continuous = previous && previous.sessionId === sessionId && previous.attachmentKey === attachmentKey
        && elapsed > 0 && elapsed <= 240 && draft.length > offset
        && draft.length - offset === (draft.codePointAt(offset) > 0xffff ? 2 : 1)
        && draft.startsWith(previous.draft)
      const gap = continuous ? elapsed : 0
      const delay = debounceMs === COMPOSE_DEBOUNCE_MS && gap >= 100 && previous?.gap >= 100
        ? Math.max(gap, previous.gap) + 60 : null
      return { draft, at, sessionId, attachmentKey, gap, delay }
    }

    /**
     * Short drafts use the Host's one-shot rewrite path. Give the writer a little
     * longer to continue typing before starting that call.
     */
    function requestDelay(mode, draft, debounceMs, override = null, explicit = false) {
      if (override !== null && override !== undefined) return override
      if (mode === 'next') return NEXT_DEBOUNCE_MS
      if (!explicit && Array.from(draft.trim()).length < 4) return Math.max(450, debounceMs)
      return debounceMs
    }
// --- config.js — concatenated into client.js by dev/tools/build-client.mjs ---
    const CONFIG_KEY = 'dsh.composer-quill.config'
    const LEGACY_KEY = 'dsh.composer-quill.enabled'
    const DEFAULT_CONFIG = Object.freeze({
      nextEnabled: true,     // prediction for an empty composer
      composeEnabled: true,  // completion while typing
      mode: 'auto',        // 'auto' | 'manual'
      language: 'auto',  // 'auto' (follow the system) | 'zh' | 'en'
      debounceMs: COMPOSE_DEBOUNCE_MS,
      timeoutMs: 20000,
      modelRoute: null,   // { provider, model } or null: follow the session
      reasoning: 'off',   // 'off' | 'low' | 'high' | 'max'
      // Whole-draft rewrites pause after this many ignored suggestions in a row.
      // 0 (off) | 1 (measured default) | 2.
      ignoreLimit: 1,
      // Opt-in capture (#14): write the suggestion tail and a hash of the draft to the
      // local log. Off by default; the draft itself is never written.
      capture: false,
      // Accept, dismiss and manual chords. Defaults are the documented contract;
      // a custom value is accepted but warned about (see dock.js).
      keys: DEFAULT_KEYS,
    })

    /** Coerce anything we find in storage into a usable configuration. */
    function normalizeConfig(raw) {
      const clamp = (value, min, max, fallback) => {
        const number = Number(value)
        if (!Number.isFinite(number)) return fallback
        return Math.min(max, Math.max(min, Math.round(number)))
      }
      const source = raw !== null && typeof raw === 'object' ? raw : {}
      // Migration: older builds stored a single flag. It meant "both were on".
      const legacyOn = source.enabled !== false
      return {
        nextEnabled: source.nextEnabled !== undefined ? source.nextEnabled !== false : legacyOn,
        composeEnabled: source.composeEnabled !== undefined ? source.composeEnabled !== false : legacyOn,
        mode: source.mode === 'manual' ? 'manual' : 'auto',
      language: source.language === 'zh' || source.language === 'en' ? source.language : 'auto',
        debounceMs: clamp(source.debounceMs, 80, 2000, DEFAULT_CONFIG.debounceMs),
        timeoutMs: clamp(source.timeoutMs, 3000, 60000, DEFAULT_CONFIG.timeoutMs),
        modelRoute: normalizeModelRoute(source.modelRoute),
        reasoning: normalizeReasoning(source.reasoning),
        ignoreLimit: normalizeIgnoreLimit(source),
        capture: source.capture === true,
        keys: normalizeKeys(source.keys),
      }
    }

    /**
     * Off, one ignore or two. Older builds stored a boolean `suppressRewrites`;
     * `false` migrates to off and everything else to the measured default of one.
     */
    function normalizeIgnoreLimit(source) {
      const raw = source?.ignoreLimit
      if (raw !== undefined && raw !== null && raw !== '') {
        const value = Number(raw)
        if (Number.isFinite(value)) return value <= 0 ? 0 : value >= 2 ? 2 : 1
      }
      return source?.suppressRewrites === false ? 0 : 1
    }

    /**
     * Three chords, each falling back to its default on its own. A hand-edited or
     * half-written record must not take the whole keyboard configuration down.
     */
    function normalizeKeys(raw) {
      const source = raw !== null && typeof raw === 'object' ? raw : {}
      const pick = (field) => {
        const chord = normalizeHotkey(source[field])
        // A chord that would swallow ordinary typing is not a preference: fall back.
        return chord !== null && isSafeHotkey(chord) ? chord : DEFAULT_KEYS[field]
      }
      return { accept: pick('accept'), dismiss: pick('dismiss'), manual: pick('manual') }
    }

    /**
     * A stored model route, or null to follow the session. Anything malformed is
     * dropped rather than repaired: a bad value must not break completion.
     */
    function normalizeModelRoute(value) {
      if (value === null || typeof value !== 'object') return null
      const provider = typeof value.provider === 'string' ? value.provider.trim() : ''
      const model = typeof value.model === 'string' ? value.model.trim() : ''
      return provider !== '' && model !== '' ? { provider, model } : null
    }

    /** A thinking intensity this plugin can ask for; anything else means off. */
    function normalizeReasoning(value) {
      const effort = typeof value === 'string' ? value.trim().toLowerCase() : ''
      return ['off', 'low', 'high', 'max'].includes(effort) ? effort : 'off'
    }

    /** The configuration in force right now (storage is the source of truth). */
    function currentConfig() {
      try {
        return readConfig()
      } catch {
        return { ...DEFAULT_CONFIG }
      }
    }

    function readConfig() {
      try {
        const stored = window.localStorage.getItem(CONFIG_KEY)
        if (stored !== null && stored !== '') return normalizeConfig(JSON.parse(stored))
        const legacy = window.localStorage.getItem(LEGACY_KEY)
        if (legacy === '0') return { ...DEFAULT_CONFIG, nextEnabled: false, composeEnabled: false }
      } catch {
        // Corrupt or unavailable storage: defaults.
      }
      return { ...DEFAULT_CONFIG }
    }

    /**
     * Suggestions survive a reload: the last answer for a Session is kept in
     * localStorage, so entering the Session shows it immediately instead of
     * re-asking the model for something it already produced.
     */
    const SUGGEST_KEY = 'dsh.composer-quill.suggestions'
    // The key carries the Session and the turn counter, so "unchanged" is decidable
    // without a clock. Expiry only guards storage; the 60-entry cap bounds it.
    const SUGGEST_TTL_MS = 24 * 60 * 60_000
    // A rolling list of the most recent results: three kinds per draft (a tail, a
    // rewrite, a next message) across a handful of drafts.
    const SUGGEST_MAX = 60
    const NO_SUGGESTION_TTL_MS = 10_000
    /** Records are only meaningful while the same build is writing and reading them. */
    const BUILD_TAG = typeof BUILD === 'string' ? BUILD : ''

    // Parsing this map on every keystroke was measurable; comparing the raw
    // string keeps the parse rare while still noticing another tab's writes.
    let suggestionRaw = null
    let suggestionMemo = {}

    function readSuggestions() {
      try {
        const raw = window.localStorage.getItem(SUGGEST_KEY)
        if (raw === suggestionRaw) return suggestionMemo
        suggestionRaw = raw
        if (raw === null || raw === '') {
          suggestionMemo = {}
          return suggestionMemo
        }
        const parsed = JSON.parse(raw)
        suggestionMemo = parsed !== null && typeof parsed === 'object' ? parsed : {}
        // Prune old builds and old full-draft entries on first read, even if
        // the user never generates another suggestion.
        if (Object.values(suggestionMemo).some(entry => !currentSuggestion(entry, Date.now()))) {
          writeSuggestions(suggestionMemo)
        }
        return suggestionMemo
      } catch {
        suggestionRaw = null
        suggestionMemo = {}
        return suggestionMemo
      }
    }

    function currentSuggestion(entry, now) {
      if (entry?.format !== 2 || entry.build !== BUILD_TAG || !Array.isArray(entry.items) || !Number.isFinite(entry.at)) return false
      const ttl = entry.items.length === 0 ? NO_SUGGESTION_TTL_MS : SUGGEST_TTL_MS
      return now - entry.at <= ttl
    }

    function writeSuggestions(map) {
      const now = Date.now()
      for (const key of Object.keys(map)) {
        if (!currentSuggestion(map[key], now)) delete map[key]
      }
      const keys = Object.keys(map)
      if (keys.length > SUGGEST_MAX) {
        keys
          .sort((left, right) => (map[left]?.at ?? 0) - (map[right]?.at ?? 0))
          .slice(0, keys.length - SUGGEST_MAX)
          .forEach((stale) => { delete map[stale] })
      }
      try {
        const raw = JSON.stringify(map)
        window.localStorage.setItem(SUGGEST_KEY, raw)
        suggestionRaw = raw
        suggestionMemo = map
      } catch {
        // Storage full or unavailable: suggestions just become ephemeral.
      }
    }

    /**
     * A suggestion is only reusable while the conversation it was computed from is
     * unchanged: a message count plus the last sequence number is enough.
     */
    function transcriptVersion(events) {
      if (!Array.isArray(events) || events.length === 0) return '0'
      const last = events[events.length - 1]
      const seq = Number(last?.seq ?? events.length)
      return `${events.length}:${Number.isFinite(seq) ? seq : ''}`
    }

    /**
     * A stored suggestion belongs to one conversation state: the turn it was
     * computed in. Bumping the epoch on every finished turn means nothing survives
     * a turn, so an answer about an older topic can never come back.
     */
    /**
     * Everything outside the conversation that changes what a suggestion means.
     * The Host already keys its own cache on the route, the language and the
     * thinking effort; the browser-side store did not, so after switching model a
     * 24-hour-old answer kept being replayed as if the new model had said it.
     */
    function configScope(config = currentConfig()) {
      const route = config.modelRoute
      const model = route === null || route === undefined ? 'follow' : `${route.provider}/${route.model}`
      return `${model}|${config.language}|${config.reasoning}`
    }

    /**
     * A 32-bit FNV-1a hash, plus the length: the draft ends up inside a
     * localStorage *key*, and a key is the wrong place for the user's text — any
     * other script on the page can read it, and it outlives the draft itself.
     */
    function draftHash(draft) {
      const value = String(draft ?? '')
      let hash = 0x811c9dc5
      for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index)
        hash = Math.imul(hash, 0x01000193) >>> 0
      }
      return `${value.length.toString(36)}.${hash.toString(36)}`
    }

    // Opaque per-impression nonce also separates tabs and remounts.
    function restoredSuggestionId(_draft, seq) {
      const nonce = globalThis.crypto?.randomUUID?.().replaceAll('-', '').slice(0, 24)
        ?? Math.random().toString(36).slice(2) + Date.now().toString(36)
      return `restored-v2-${nonce}-${seq}`
    }

    function suggestionKey(sessionId, kind, draft, epoch = 0, attachmentKey = '') {
      return `${sessionId ?? ''}|${kind}|#${draftHash(draft)}|${epoch}|${configScope()}|attachments=${attachmentKey}`
    }

    function saveSuggestion(sessionId, kind, draft, items, version = '', mode = '', attachmentKey = '') {
      if (sessionId === null || !Array.isArray(items) || items.length === 0) return
      const map = readSuggestions()
      const base = draft.trimEnd()
      const suffix = kind === 'compose' && base !== '' && items.every(item => item.startsWith(base))
      // A rewrite can contain essentially the entire original draft. Keep it
      // in the mounted store only. Legacy append callers may pass just a tail.
      if (kind === 'compose' && (mode === 'full' || (!suffix && mode !== 'append'))) {
        delete map[suggestionKey(sessionId, kind, draft, syncEpoch(sessionId), attachmentKey)]
        writeSuggestions(map)
        return
      }
      delete map[suggestionKey(sessionId, `none-${kind}`, draft, syncEpoch(sessionId), attachmentKey)]
      map[suggestionKey(sessionId, kind, draft, syncEpoch(sessionId), attachmentKey)] = {
        format: 2,
        suffix,
        items: suffix ? items.map(item => item.slice(base.length)) : items,
        at: Date.now(),
        version: String(version ?? ''),
        // 'append' for a tail, 'full' for a rewrite or a next message: the display
        // derives it anyway, but storing it keeps the record self-describing.
        mode: mode === 'append' || mode === 'full' ? mode : '',
        build: BUILD_TAG,
        scope: configScope(),
      }
      writeSuggestions(map)
    }

    /**
     * "Nothing to suggest" is an answer, and it outranks anything stored earlier:
     * the record is kept under the current turn so the next turn can still be
     * asked afresh, and a real answer clears it again (see saveSuggestion).
     */
    function markNoSuggestion(sessionId, kind, draft, attachmentKey = '') {
      if (sessionId === null) return
      const map = readSuggestions()
      delete map[suggestionKey(sessionId, kind, draft, syncEpoch(sessionId), attachmentKey)]
      map[suggestionKey(sessionId, `none-${kind}`, draft, syncEpoch(sessionId), attachmentKey)] = {
        format: 2,
        items: [],
        at: Date.now(),
        version: '',
        mode: '',
        build: BUILD_TAG,
      }
      writeSuggestions(map)
    }

    function saidNothing(sessionId, kind, draft, attachmentKey = '') {
      if (sessionId === null) return false
      const map = readSuggestions()
      const entry = map[suggestionKey(sessionId, `none-${kind}`, draft, syncEpoch(sessionId), attachmentKey)]
      return currentSuggestion(entry, Date.now()) && entry.items.length === 0
    }

    function loadSuggestion(sessionId, kind, draft, attachmentKey = '') {
      if (sessionId === null) return null
      const entry = readSuggestions()[suggestionKey(sessionId, kind, draft, syncEpoch(sessionId), attachmentKey)]
      if (!currentSuggestion(entry, Date.now())) return null
      // The key already carries the Session and the turn counter, so "the
      // conversation has not advanced" is decided there. Comparing the raw message
      // count as well refused perfectly good results right after a Session switch
      // (that count is fetched asynchronously and lags), which is what made
      // switching Sessions re-sample everything.
      const values = entry.items.filter((item) => typeof item === 'string' && item !== '')
      return entry.suffix === true ? values.map(item => draft.trimEnd() + item) : values
    }

    /** A finished turn makes every stored suggestion for that Session stale. */
    function clearSessionSuggestions(sessionId) {
      if (sessionId === null) return
      const map = readSuggestions()
      let changed = false
      for (const key of Object.keys(map)) {
        if (key.startsWith(`${sessionId}|`)) {
          delete map[key]
          changed = true
        }
      }
      if (changed) writeSuggestions(map)
    }

    function createConfigStore() {
      readSuggestions()
      const store = createSnapshotStore(readConfig())
      return {
        getSnapshot: store.getSnapshot,
        subscribe: store.subscribe,
        set: (patch) => {
          const current = store.getSnapshot()
          // Keys are one object: a patch naming one chord must not reset the other two.
          const merged = patch !== null && typeof patch === 'object' && patch.keys !== undefined
            ? { ...patch, keys: { ...current.keys, ...patch.keys } }
            : patch
          const next = normalizeConfig({ ...current, ...merged })
          try {
            window.localStorage.setItem(CONFIG_KEY, JSON.stringify(next))
          } catch {
            // Best-effort.
          }
          store.set(next)
        },
      }
    }

    /** Tail of `full` the user has not typed yet, or '' when it diverged. */
    function followRemainder(full, draft) {
      if (typeof full !== 'string' || full === '') return ''
      if (typeof draft !== 'string' || draft === '') return ''
      const base = draft.trimEnd()
      if (base === '' || !full.toLowerCase().startsWith(base.toLowerCase())) return ''
      // The host joins English tails with one space. A user-supplied space,
      // newline or indent already separates the words and stays in the editor.
      const tail = full.slice(base.length)
      return base !== draft && tail.startsWith(' ') ? tail.slice(1) : tail
    }

    /**
     * Acceptance learning. Every suggestion that reached the screen is described
     * by a few cheap features; each explicit accept (Tab / click) or reject (Esc,
     * or sending the message without accepting) updates that feature's counters.
     * The counters only reorder candidates — they never invent one.
     */
    const LEARN_KEY = 'dsh.composer-quill.learning'
    const LEARN_MAX_KEYS = 400

    function scriptOfClient(text) {
      const value = String(text ?? '')
      const cjk = value.match(/[\u3000-\u9fff]/g)?.length ?? 0
      const latin = value.match(/[A-Za-z]/g)?.length ?? 0
      if (cjk === 0 && latin === 0) return 'none'
      if (cjk > latin * 2) return 'zh'
      if (latin > cjk * 2) return 'en'
      return 'mixed'
    }

    function featuresOf(text, kind) {
      const value = String(text ?? '')
      const length = Array.from(value).length
      return {
        kind: `kind:${kind}`,
        length: `len:${length < 8 ? 'xs' : length < 24 ? 's' : length < 48 ? 'm' : 'l'}`,
        opener: `open:${/^[，。、,.!?！？;；:]/.test(value) ? 'punct' : 'word'}`,
        greeting: `greet:${/^(好的|好[，,！!]|嗯|收到|没问题|ok|okay|sure|thanks)(?:[，,。.!！?：:\s]|$)/i.test(value) ? 'yes' : 'no'}`,
        ending: `end:${/[。.!?！？]$/.test(value) ? 'period' : 'open'}`,
        script: `script:${scriptOfClient(value)}`,
      }
    }

    /**
     * The number of turns the conversation has seen. It is the decidable part of
     * "exactly the same situation": a stored result may only be reused while this
     * number is unchanged, so it is persisted per Session and only ever grows.
     */
    const EPOCH_KEY = 'dsh.composer-quill.epoch'
    /** How many Sessions keep a turn counter before the smallest ones are dropped. */
    const EPOCH_MAX = 40
    const turnEpoch = { sessionId: null, current: 0 }

    function readEpochMap() {
      try {
        const raw = window.localStorage.getItem(EPOCH_KEY)
        const parsed = raw === null || raw === '' ? {} : JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' ? parsed : {}
      } catch {
        return {}
      }
    }

    function epochOf(sessionId) {
      if (sessionId === null || sessionId === undefined) return 0
      const value = Number(readEpochMap()[sessionId] ?? 0)
      return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
    }

    function bumpEpoch(sessionId) {
      if (sessionId === null || sessionId === undefined) return 0
      const map = readEpochMap()
      const next = epochOf(sessionId) + 1
      map[sessionId] = next
      // The map only ever grew: every Session the user ever opened kept a counter
      // forever. Drop the smallest counters once it is larger than we need — a
      // Session that comes back starts at zero, which costs one cache miss.
      const sessions = Object.keys(map)
      if (sessions.length > EPOCH_MAX) {
        sessions
          .sort((left, right) => (Number(map[left]) || 0) - (Number(map[right]) || 0))
          .slice(0, sessions.length - EPOCH_MAX)
          .forEach((stale) => { delete map[stale] })
      }
      try {
        window.localStorage.setItem(EPOCH_KEY, JSON.stringify(map))
      } catch {
        // Storage unavailable: the in-memory value still invalidates this session.
      }
      turnEpoch.sessionId = sessionId
      turnEpoch.current = next
      return next
    }

    /** Adopt the stored counter when the Session changes. */
    function syncEpoch(sessionId) {
      if (turnEpoch.sessionId === sessionId) return turnEpoch.current
      turnEpoch.sessionId = sessionId
      turnEpoch.current = epochOf(sessionId)
      return turnEpoch.current
    }

    /** @type {{ raw: string | null, data: Record<string, any> }} */
    let learnMemo = { raw: null, data: {} }

    function readLearning() {
      try {
        const raw = window.localStorage.getItem(LEARN_KEY)
        if (raw === learnMemo.raw) return learnMemo.data
        learnMemo = { raw, data: raw === null || raw === '' ? {} : JSON.parse(raw) }
        return learnMemo.data
      } catch {
        learnMemo = { raw: null, data: {} }
        return learnMemo.data
      }
    }

    function writeLearning(data) {
      const keys = Object.keys(data)
      for (const key of keys.slice(0, Math.max(0, keys.length - LEARN_MAX_KEYS))) delete data[key]
      try {
        const raw = JSON.stringify(data)
        window.localStorage.setItem(LEARN_KEY, raw)
        learnMemo = { raw, data }
      } catch {
        // Storage full: learning degrades to in-memory for this session.
        learnMemo = { raw: null, data }
      }
    }

    /** Laplace-smoothed acceptance rate for one feature value. */
    function rateOf(entry) {
      const shown = Number(entry?.shown ?? 0)
      const accepted = Number(entry?.accepted ?? 0)
      return (accepted + 1) / (shown + 2)
    }

    function recordOutcome(features, accepted) {
      const data = readLearning()
      for (const value of Object.values(features ?? {})) {
        const entry = data[value] ?? { shown: 0, accepted: 0 }
        entry.shown += 1
        if (accepted) entry.accepted += 1
        data[value] = entry
      }
      writeLearning(data)
    }

    /** Reorder candidates by learned preference; stable for equal scores. */
    function rankByLearning(items, kind) {
      if (!Array.isArray(items) || items.length < 2) return items
      const data = readLearning()
      const scored = items.map((text, index) => {
        const features = featuresOf(text, kind)
        let score = 0
        for (const value of Object.values(features)) score += rateOf(data[value]) - 0.5
        return { text, index, score }
      })
      scored.sort((left, right) => (right.score - left.score) || (left.index - right.index))
      return scored.map((entry) => entry.text)
    }

    /** One line for the settings card: how much has been learned. */
    function learningSummary() {
      const data = readLearning()
      let shown = 0
      let accepted = 0
      for (const [key, entry] of Object.entries(data)) {
        if (!key.startsWith('kind:')) continue
        shown += Number(entry?.shown ?? 0)
        accepted += Number(entry?.accepted ?? 0)
      }
      return { shown, accepted, rate: shown === 0 ? null : accepted / shown }
    }

    /**
     * A proposal that already sits in the editor is stale. Right after Tab the
     * tracked draft lags a frame, so the dock used to show the just-inserted text
     * again as if it were a suggestion.
     */
// --- geometry.js — concatenated into client.js by dev/tools/build-client.mjs ---
    function proposalIsStale(proposal, editorText) {
      const left = String(proposal ?? '').replace(/\s+/g, '')
      const right = String(editorText ?? '').replace(/\s+/g, '')
      return left !== '' && right !== '' && left === right
    }

    /**
     * Does a request already in flight still cover this draft?
     *
     * The tail it is producing is appended to `requested`, so a draft that only
     * grew keeps that tail valid — cancelling it and starting over is what made
     * the ghost flicker on every keystroke. A draft that shrank or diverged is
     * not covered: that request can no longer be pasted anywhere.
     */
    function inFlightCovers(requested, draft) {
      if (typeof requested !== 'string' || requested === '') return false
      if (typeof draft !== 'string') return false
      return draft.length >= requested.length && draft.startsWith(requested)
    }

    /**
     * The Host joins on a trimmed base. A reply that echoes the untrimmed draft
     * must not put a stray newline into the proposal.
     */
    function rebaseItems(items, draft) {
      const raw = typeof draft === 'string' ? draft : ''
      const base = raw.replace(/\s+$/, '')
      if (raw === '' || base === raw) return items
      return items.map((item) => (typeof item === 'string' && item.startsWith(raw) ? base + item.slice(raw.length) : item))
    }

    /**
     * Best instant completion from the user's own past messages (zsh-style):
     * newest and most repeated first, slight preference for a shorter tail.
     * Pure and model-free — it is what fills the gap before the model answers.
     */
    function bestHistoryMatch(items, draft) {
      if (!Array.isArray(items) || items.length === 0) return null
      const base = typeof draft === 'string' ? draft.replace(/\s+$/, '') : ''
      if (base.length < 1) return null
      const counts = new Map()
      for (const item of items) {
        const text = typeof item === 'string' ? item : item?.text
        if (typeof text === 'string' && text !== '') counts.set(text, (counts.get(text) ?? 0) + 1)
      }
      /** @type {{ text: string, tail: string, score: number } | null} */
      let best = null
      items.forEach((item, index) => {
        const text = typeof item === 'string' ? item : item?.text
        if (typeof text !== 'string' || text === '') return
        if (!text.startsWith(base) || text.length <= base.length) return
        const tail = text.slice(base.length)
        const score = (index + 1) * 3 + (counts.get(text) ?? 1) * 8 - Math.min(20, tail.length / 4)
        if (best === null || score > best.score) best = { text, tail, score }
      })
      return best
    }

    /**
     * Which composer this plugin speaks for.
     *
     * `querySelector` returns the first one in the document, and a Session switch
     * briefly leaves two of them: the one being torn down and the one the user is
     * typing in. Picking the first meant every keystroke handler looked at the wrong
     * field and gave up — Tab moved focus, Esc did nothing. The focused composer
     * wins; without focus, the first one that is actually laid out.
     */
    const pickEditor = (nodes, active) => {
      const list = Array.isArray(nodes) ? nodes.filter((node) => node !== null && node !== undefined) : []
      if (list.length === 0) return null
      const owner = typeof active?.closest === 'function' ? active.closest('[data-composer-input]') : null
      if (owner !== null && list.includes(owner)) return owner
      for (const node of list) {
        try {
          const rect = node.getBoundingClientRect()
          if (rect.width > 0 && rect.height > 0) return node
        } catch {
          // A node without layout cannot be the one being typed in.
        }
      }
      return list[0]
    }

    const editorEl = () => {
      if (typeof document.querySelectorAll !== 'function') return document.querySelector('[data-composer-input]')
      const nodes = Array.from(document.querySelectorAll('[data-composer-input]'))
      if (nodes.length === 0) return null
      return pickEditor(nodes, document.activeElement)
    }

    /** Draft text read straight from the composer, independent of prop updates. */
    /**
     * The draft as the DOM holds it. `textContent` drops `<br>` line breaks, so
     * the safety net would ask about a different draft than the user sees;
     * walking the nodes keeps the line structure.
     */
    const domDraft = (node) => {
      // The node is the composer this dock owns. Falling back to `editorEl()` here
      // meant "whichever field has focus", and a second pane's unsent draft was
      // sent as this Session's draft (and painted into an empty field).
      const editor = node
      if (editor === null || editor === undefined) return ''
      let out = ''
      const walk = (node) => {
        for (const child of node.childNodes) {
          if (child.nodeName === 'BR') { out += '\n'; continue }
          if (child.nodeType === Node.TEXT_NODE) { out += child.nodeValue ?? ''; continue }
          walk(child)
        }
      }
      walk(editor)
      // Lexical keeps a trailing <br> as an empty-line placeholder; it is not
      // a character the user typed.
      return out.replace(/\u200b/g, '').replace(/\n$/, '')
    }

    /** Rect at the right edge of a text node's last character (a stable caret box). */
    function edgeOfText(textNode) {
      if (textNode === null || textNode.length === 0) return null
      const probe = document.createRange()
      try {
        probe.setStart(textNode, textNode.length - 1)
        probe.setEnd(textNode, textNode.length)
      } catch {
        return null
      }
      const rects = probe.getClientRects()
      if (rects.length === 0) return null
      const last = rects[rects.length - 1]
      if (last === undefined) return null
      return { left: last.right, right: last.right, top: last.top, bottom: last.bottom, width: 0, height: last.height }
    }

    /** Last non-empty text node inside `node`, depth-first. */
    function lastTextNodeOf(node) {
      if (node === null) return null
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
      let found = null
      while (walker.nextNode()) {
        const text = /** @type {Text} */ (walker.currentNode)
        if (text.length > 0) found = text
      }
      return found
    }

    /**
     * Caret box in viewport coordinates. A collapsed range often reports a
     * zero-size or line-start rect, so the caret is measured as the right edge
     * of the character before it, which is stable across browsers.
     */
    /**
     * A caret or glyph box in viewport coordinates. `fromBlock` marks a caret that
     * legitimately starts a line (after a trailing <br>).
     * @typedef {{ left: number, right?: number, top: number, bottom: number, width: number, height: number, fromBlock?: boolean }} CaretRect
     */

    /** @returns {CaretRect | null} */
    function caretRect() {
      const selection = window.getSelection?.()
      if (selection === null || selection === undefined || selection.rangeCount === 0) return null
      const range = selection.getRangeAt(0)
      const root = editorEl()
      if (root === null || !root.contains(range.endContainer)) return null
      if (!range.collapsed) {
        const rects = range.getClientRects()
        const only = rects[rects.length - 1]
        return only === undefined
          ? null
          : { left: only.left, right: only.right, top: only.top, bottom: only.bottom, width: only.width, height: only.height }
      }
      const node = range.endContainer
      const offset = range.endOffset

      if (node.nodeType === Node.TEXT_NODE && offset > 0) {
        const probe = document.createRange()
        try {
          probe.setStart(node, offset - 1)
          probe.setEnd(node, offset)
        } catch {
          return null
        }
        const rects = probe.getClientRects()
        if (rects.length > 0) {
          const last = rects[rects.length - 1]
          if (last === undefined) return null
          return { left: last.right, right: last.right, top: last.top, bottom: last.bottom, width: 0, height: last.height }
        }
      }

      if (node.nodeType === Node.ELEMENT_NODE) {
        for (let index = Math.min(offset, node.childNodes.length) - 1; index >= 0; index -= 1) {
          const child = node.childNodes[index]
          if (child === undefined) continue
          // A <br> between the caret and the previous text means that text sits
          // on an earlier line: stop and anchor to the caret's own (empty) line.
          if (child.nodeName === 'BR') break
          if (child.nodeType === Node.ELEMENT_NODE) {
            const edge = edgeOfText(lastTextNodeOf(child))
            if (edge !== null) return edge
            continue
          }
          const edge = edgeOfText(child)
          if (edge !== null) return edge
        }
        // Caret after a trailing <br> (Chromium reports no rects at all here):
        // anchor to the empty line at the bottom of the caret's block.
        const element = /** @type {Element} */ (node)
        const box = element.getBoundingClientRect?.()
        const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight) || 0
        if (box !== undefined && lineHeight > 2 && box.height >= lineHeight * 2) {
          // `fromBlock` marks a caret that legitimately starts a line, so the
          // caller must not "fix" its x with the previous character's edge.
          return { left: box.left, top: box.bottom - lineHeight, bottom: box.bottom, width: 0, height: lineHeight, fromBlock: true }
        }
      }

      const collapsed = range.getClientRects()
      if (collapsed.length > 0) {
        const last = collapsed[collapsed.length - 1]
        if (last !== undefined && (last.width > 0 || last.height > 0)) return last
      }
      if (node.nodeType === Node.ELEMENT_NODE && typeof /** @type {Element} */ (node).getBoundingClientRect === 'function') {
        const box = /** @type {Element} */ (node).getBoundingClientRect()
        if (box.width > 0 || box.height > 0) return box
      }
      const box = range.getBoundingClientRect()
      return box.width > 0 || box.height > 0 ? box : null
    }

    function caretAtEnd() {
      const root = editorEl()
      const selection = window.getSelection?.()
      if (root === null || selection === null || selection === undefined || selection.rangeCount === 0) return false
      const range = selection.getRangeAt(0)
      if (!range.collapsed) return false
      const probe = range.cloneRange()
      try {
        probe.selectNodeContents(root)
        probe.setStart(range.endContainer, range.endOffset)
      } catch {
        return false
      }
      return probe.toString().trim() === ''
    }

      /**
       * Where the caret sits relative to the text: 'end' when nothing follows it,
       * 'inside' when the user parked it mid-sentence, 'unknown' when it cannot be
       * measured. 'unknown' behaves like 'end' — a measurement failure must never
       * disable Tab.
       */
      function caretPlacement(root) {
        const selection = window.getSelection?.()
        if (root === null || selection === null || selection === undefined || selection.rangeCount === 0) return 'unknown'
        const range = selection.getRangeAt(0)
        if (!range.collapsed || !root.contains(range.endContainer)) return 'unknown'
        const rest = range.cloneRange()
        try {
          rest.selectNodeContents(root)
          rest.setStart(range.endContainer, range.endOffset)
        } catch {
          return 'unknown'
        }
        return rest.toString().trim() === '' ? 'end' : 'inside'
      }

    const referenceSelector = '[data-composer-chip], [data-composer-quote]'
    function hasInlineObjects(node) {
      return Boolean(node?.querySelector?.(referenceSelector + ', [data-lexical-decorator], [contenteditable="false"]'))
    }

    // DSH TokenSpan counts every chip as one UTF-16 unit, not its displayed
    // label. Mirror the editor projection only for the known Lexical layout.
    function referenceEnd(node) {
      const block = node.firstElementChild
      if (node.childElementCount !== 1 || block?.tagName !== 'P') return null
      let end = 0
      for (const child of block.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) end += child.nodeValue.length
        else if (child.nodeType !== Node.ELEMENT_NODE) return null
        else if (child.matches(referenceSelector)) end++
        else if (child.tagName === 'BR') {
          if (child.nextSibling) end++
        } else if (child.hasAttribute('data-lexical-text') && !child.childElementCount) end += child.textContent.length
        else return null
      }
      return end
    }

    // Resolve once per user action. A pane can change its DOM node between
    // renders, but selection, insertion and undo must all target the same node.
    function composerEditor(sessionId, actions) {
      const node = /** @type {HTMLElement | null} */ (composerForDock(sessionId))
      if (node === null) return null
      const readDraft = () => domDraft(node)
      const focus = () => node.focus()
      const isEditable = () => node.contentEditable !== 'false'
        && node.getAttribute?.('contenteditable') !== 'false' && node.isContentEditable !== false
      const structured = hasInlineObjects(node)
      // A selected range is the user's next edit. Async suggestions must not
      // replace it, and the DOM selection is authoritative while it belongs to
      // this composer. Fall back to the host span when no DOM selection is exposed.
      const selectionActive = () => {
        const selection = typeof window !== 'undefined' ? window.getSelection?.() : null
        if (selection !== null && selection !== undefined && selection.rangeCount > 0) {
          const range = selection.getRangeAt(0)
          if (range !== null && range !== undefined && node.contains(range.startContainer) && node.contains(range.endContainer)) {
            return !range.collapsed
          }
          return false
        }
        try {
          const span = actions?.captureInsertion?.()
          return Number.isSafeInteger(span?.start) && Number.isSafeInteger(span?.end) && span.end > span.start
        } catch {
          return false
        }
      }
      const replace = (text) => !selectionActive() && !structured && typeof actions?.setDraft === 'function' && actions.setDraft(text) !== false
      const insert = (text) => !selectionActive() && !structured && typeof actions?.insertText === 'function'
        && actions.insertText(text, actions.captureInsertion?.()) !== false
      const append = (full, before, accepted) => {
        if (selectionActive()) return false
        const chunk = followRemainder(full, before)
        if (chunk === '') return false
        const after = before + chunk
        if (structured) {
          const span = actions?.captureInsertion?.()
          const start = referenceEnd(node)
          if (start === null || !Number.isSafeInteger(span?.draftRev) || !Number.isSafeInteger(span.start) ||
              span.start !== span.end || span.start < 0 || span.start > start ||
              typeof actions?.insertText !== 'function' || node.contentEditable === 'false') return false
          if (!actions.insertText(chunk, { ...span, start, end: start })) return false
          // One content change advances draftRev once. Caret moves do not.
          return accepted(after, 'insert', { start, end: start + chunk.length, draftRev: span.draftRev + 1 }, chunk)
        }
        // A completion always belongs at the end, even with the caret inside.
        if (caretPlacement(node) === 'inside' && typeof actions?.setDraft === 'function') {
          return replace(after) && accepted(after, 'setDraft', null, chunk)
        }
        return insert(chunk) && accepted(after, 'insert', null, chunk)
      }
      const restore = (offer) => {
        // Never roll back a rich draft through setDraft, even if the host
        // refuses the edit or the current pane has since lost its chips.
        if (offer.insertedSpan || structured) {
          const span = offer.insertedSpan
          if (!structured || !span || node.contentEditable === 'false' || referenceEnd(node) !== span.end ||
              actions?.captureInsertion?.()?.draftRev !== span.draftRev) return false
          return actions.insertText?.('', span) === true
        }
        if (offer.path === 'insert') {
          try { focus(); document.execCommand('undo') } catch { /* older engines */ }
          if (readDraft() === offer.before) return true
        }
        return replace(offer.before)
      }
      return { readDraft, focus, isEditable, selectionActive, replace, insert, append, restore }
    }
// --- ghost-layer.js — concatenated into client.js by dev/tools/build-client.mjs ---
    /**
     * View-only inline ghost layer. It lives on <body> as a fixed layer, so the
     * composer's own overflow and stacking cannot clip it.
     */
    // The dock that owns the screen. A Session switch may leave the previous dock
    // mounted (the host keeps both panes alive), and two docks each with their own
    // layer will both paint into the one composer the user is typing in. Whoever
    // claimed last is the one on screen; everyone else goes quiet.
    let liveLayer = null

    /**
     * Where the ghost sits in the host's stacking order. Measured on 0.2.3-alpha.4:
     * the composer's own ancestors never go above 1, and the one absolutely
     * positioned layer that overlaps the input box is the app's overlay layer at 20.
     * Above it the host stacks its own surfaces — context menus at 70 (70 and 71 are
     * the only values in the 60–99 band), tooltips at 100, modals at 1000, and the
     * menu/toast portals at 1100/1101 — so 65 clears the composer and still loses to
     * every one of them. (An earlier version of this note said dock cells stack at 10
     * and floating cells at 60; that is what the stylesheet declares, not where the
     * composer actually sits. The numbers above are the ones that were measured.)
     *
     * 0.33.7 used 2147483000, which is above all of them: a fixed body-level layer
     * with a top-of-document z-index covered the permission menu and the session
     * stats popover whenever they opened over the composer. `blockingDialog()`
     * only checks dialogs, and it runs when the ghost paints, not when a menu
     * opens — so no repaint can be relied on to get out of the way. The number
     * itself was the bug: lowering it lets the host's own overlays cover the
     * ghost, whatever their opening order.
     */
    const LAYER_Z_INDEX = 65


    /** @param {{ mount: null | ((session: string, text: string, id: string, ref: (node: HTMLElement | null) => void) => () => void) }} [placeholder] */
    function createGhostLayer(owner = '', placeholder = undefined) {
      let native = null
      // The Session this layer belongs to. A dock that has been unmounted keeps a
      // reference to its layer for one more effect run, and mount() used to adopt
      // whatever composer was on screen at that moment: the old session's tail then
      // appeared in the new one (issue #10). Ownership is the fix, not timing.
      const ownSession = typeof owner === 'string' ? owner : ''
      const token = { session: ownSession }
      let host = null
      let textEl = null
      // 宿主自己管输入框高度：我们把 min-height 抬上去，让卡片跟着灰字长。
      // 抬过多少要记住，清理时还回去；宿主若把高度钉死，抬一次不长就收手。
      let restoreMinHeight = ''
      let grownFor = -1
      let growBlocked = false
      let growBudget = 200
      // 上一次 render 给的完整文本：截断会改写文本节点，量高度前必须先还原，
      // 否则下一帧量到的是「已经截断过的那一行」，永远长不高。
      let fullText = ''
      let textNode = null
      // Floats on the first line only: wrapped lines then start at the content edge.
      let spacerEl = null
      // 编辑框自己的 min-height，提案撑高之前先存下来。
      // Parent we made positioned, so its own style can be put back.
      let target = null
      // One entry per editor element, written before the first growth. A layer that is
      // taken over by the next one handed its *grown* value back as "the original", and
      // the empty composer stayed tall for good.
      // Layers whose dock is still mounted. A layer that is not in here was left behind
      // by a dock that unmounted without cleaning up: it belongs to nobody, and any
      // dock may take the screen back from it.
      const liveHosts = new Set()
      const originalMinHeight = new WeakMap()
      const rememberMinHeight = (editor) => {
        if (editor === null || editor === undefined || typeof originalMinHeight !== 'object') return ''
        const current = typeof editor.style?.minHeight === 'string' ? editor.style.minHeight : ''
        if (!originalMinHeight.has(editor)) originalMinHeight.set(editor, current)
        return originalMinHeight.get(editor) ?? ''
      }
      let placeholderEl = null
      let placeholderDisplay = ''

      const restorePlaceholder = () => {
        if (placeholderEl !== null) {
          placeholderEl.style.display = placeholderDisplay
          placeholderEl = null
          placeholderDisplay = ''
        }
      }

      // The placeholder belongs to one composer. Hiding "the first one in the document"
      // hid another pane's hint whenever two composers were on screen.
      const placeholderScope = (node) => {
        let scope = node ?? null
        for (let depth = 0; scope !== null && depth < 8; depth += 1) {
          if (typeof scope.querySelector === 'function' && scope.querySelector('[data-composer-placeholder]') !== null) return scope
          scope = scope.parentElement ?? null
        }
        return null
      }

      const hidePlaceholder = () => {
        const scope = placeholderScope(target)
        const next = scope !== null ? scope.querySelector('[data-composer-placeholder]') : null
        if (next === null) return
        if (next !== placeholderEl) {
          restorePlaceholder()
          placeholderEl = next
          const placeholder = /** @type {HTMLElement} */ (next)
          placeholderDisplay = placeholder.style.display
          placeholder.style.display = 'none'
        }
      }

      const copyFont = (style) => {
        Object.assign(textEl.style, {
          fontFamily: style.fontFamily,
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          fontStyle: style.fontStyle,
          lineHeight: style.lineHeight,
          letterSpacing: style.letterSpacing,
          direction: style.direction,
        })
      }

      /**
       * @param {number} left
       * @param {number} top
       * @param {number | null} width
       * @param {number | null} maxWidth
       * @param {string} align
       * @param {number | null} [maxHeight]
       */
      const place = (left, top, width, maxWidth, align, maxHeight = null) => {
        Object.assign(textEl.style, {
          // Sub-pixel precision: the origin is fractional, so rounding adds up.
            left: `${Math.round(left * 10) / 10}px`,
          top: `${Math.round(top * 10) / 10}px`,
          width: width === null ? 'auto' : `${Math.round(width)}px`,
          maxWidth: maxWidth === null ? 'none' : `${Math.round(maxWidth)}px`,
          // A fixed layer is not clipped by the editor: without a height limit a long
          // tail wrapped below the composer and painted over the page instead.
          maxHeight: maxHeight === null ? 'none' : `${Math.round(Math.max(18, maxHeight))}px`,
          textAlign: align,
        })
      }

      /**
       * Clip has to look like punctuation, not like a broken glyph: when the
       * composer shows one line and the tail needs two, cut the text and say how
       * much was cut (`…+12`), not just trail off. Tab still inserts the whole
       * proposal — only the preview shortens.
       */
      const fitToHeight = (limit) => {
        if (textEl === null || !(limit > 0)) return
        const full = textNode === null ? '' : textNode.nodeValue ?? ''
        if (full === '' || textEl.scrollHeight <= limit + 1) return
        const chars = Array.from(full)
        const set = (shown) => {
          if (textNode !== null) textNode.nodeValue = `${chars.slice(0, shown).join('')}…+${chars.length - shown}`
        }
        // 先把「省略号 + 剩余字数」当常量、二分出能放下的前缀；剩下字数变了位数也会变，
        // 所以按新提示再量一轮，最多四轮（位数只会在 9/99/999 处跳一次）。
        let shown = 0
        for (let round = 0; round < 4; round += 1) {
          let low = 0
          let high = chars.length
          while (low < high) {
            const mid = Math.ceil((low + high) / 2)
            set(mid)
            if (textEl.scrollHeight <= limit + 1) low = mid
            else high = mid - 1
          }
          if (low === shown) break
          shown = low
        }
        // 提示本身也要在预算里：最后按最终文案再收一次。
        shown = Math.max(1, shown)
        set(shown)
        while (shown > 1 && textEl.scrollHeight > limit + 1) {
          shown -= 1
          set(shown)
        }
      }

      /** The host's own origin: caret coordinates are viewport-relative. */
      const hostOrigin = () => {
        const rect = host === null ? null : host.getBoundingClientRect()
        return rect === null ? { left: 0, top: 0 } : { left: rect.left, top: rect.top }
      }
      const px = (value) => Number.parseFloat(value) || 0

      /**
       * 让输入框长到装得下灰字：只改 min-height，宿主自己的高度规则不动。
       * 抬了一次没长（宿主把高度钉死）就不再试，退回按可见框截断。
       */
      const growEditor = (wanted, box, style) => {
        if (target === null || target === undefined) return false
        const want = Math.ceil(wanted)
        if (!(want > 0)) return false
        const chrome = px(style.paddingTop) + px(style.paddingBottom) + px(style.borderTopWidth) + px(style.borderBottomWidth)
        const have = Math.max(0, box.height - chrome)
        // 只差几个像素不算「装不下」：这时候去抬 min-height 只会把卡片越撑越大。
        if (want <= have + 2) {
          // 只在我们确实撑大过、而且这次真的小了一截时才还回去：否则
          // 「刚撑到刚好」的下一帧会被判成「不需要撑」，卡片就会来回跳。
          if (grownFor !== -1 && want < have - 16) {
            try {
              target.style.minHeight = restoreMinHeight
            } catch {}
            grownFor = -1
          }
          return false
        }
        if (growBlocked || growBudget <= 0) return false
        if (grownFor === want) return true
        const before = box.height
        try {
          target.style.minHeight = `${want + chrome}px`
        } catch {
          growBlocked = true
          return false
        }
        grownFor = want
        growBudget -= 1
        // 差一大截还没长，说明宿主把高度钉死了：这一次以后不再试，退回按可见框截断。
        if (want - have > 8 && target.getBoundingClientRect().height <= before + 1) {
          growBlocked = true
          try {
            target.style.minHeight = restoreMinHeight
          } catch {}
          grownFor = -1
          return false
        }
        return true
      }

      const layoutBox = () => {
        if (target === null || target === undefined) return false
        restoreFullText()
        const style = getComputedStyle(target)
        const rect = target.getBoundingClientRect()
        const clip = clipBox(rect)
        const px = (value) => Number.parseFloat(value) || 0
        const left = Math.max(rect.left + px(style.borderLeftWidth) + px(style.paddingLeft), clip.left)
        const top = Math.max(rect.top + px(style.borderTopWidth) + px(style.paddingTop), clip.top)
        const origin = hostOrigin()
        const limit = viewportAllowance(top)
        place(
          left - origin.left,
          top - origin.top,
          Math.max(0, Math.min(rect.width - px(style.paddingLeft) - px(style.paddingRight), clip.right - left)),
          null,
          style.textAlign,
          limit,
        )
        copyFont(style)
        const padBox = px(style.paddingBottom) + px(style.borderBottomWidth)
        const grewBox = growEditor(top - rect.top + (textEl === null ? 0 : textEl.scrollHeight) + padBox, rect, style)
        fitToHeight(grewBox ? limit : Math.max(24, Math.round(clip.bottom - top)))
      }

      /**
       * The box the ghost may paint inside: the nearest ancestor that really clips
       * (overflow) or draws the composer card. The editor itself is not a limit —
       * it grows taller than the visible card and scrolls.
       */
      const clipBox = (measured = null) => {
        // 测试桩里可能还没有编辑器：没有目标就没有裁切框。
        if (target === null || target === undefined) return { left: 0, right: 0, top: 0, bottom: 0 }
        const targetRect = measured ?? target.getBoundingClientRect()
        let node = target.parentElement
        for (let depth = 0; node !== null && depth < 8; depth += 1) {
          const style = getComputedStyle(node)
          const clips = style.overflowX !== 'visible' || style.overflowY !== 'visible'
          const radius = Number.parseFloat(style.borderRadius) || 0
          if (clips || radius >= 8) {
            const rect = node.getBoundingClientRect()
            const px = (value) => Number.parseFloat(value) || 0
            return {
              left: rect.left + px(style.borderLeftWidth) + px(style.paddingLeft),
              right: rect.right - px(style.borderRightWidth) - px(style.paddingRight),
              top: rect.top + px(style.borderTopWidth) + px(style.paddingTop),
              bottom: rect.bottom - px(style.borderBottomWidth) - px(style.paddingBottom),
            }
          }
          node = node.parentElement
        }
        return { left: targetRect.left, right: targetRect.right, top: targetRect.top, bottom: targetRect.bottom }
      }

      /**
       * 灰字是宿主之外的一层浮层：真正限制它的不该是输入框的可见高度，而是屏幕。
       * 给「从这一行往下到视口底部」的余量，但不超过半屏——否则一条长建议会把
       * 后面的内容整块盖住。装不下时仍然用省略号收尾。
       */
      const viewportAllowance = (topPx) => {
        const viewport = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 800
        const room = Math.max(24, viewport - 12 - topPx)
        return Math.max(24, Math.min(room, Math.round(viewport * 0.6)))
      }

      const layoutCaret = () => {
        if (target === null || target === undefined) return false
        restoreFullText()
        const style = getComputedStyle(target)
        const px = (value) => Number.parseFloat(value) || 0
        const box = target.getBoundingClientRect()
        const clip = clipBox(box)
        // A fixed layer is not clipped by the editor. The composer's visible box still
        // decides the wrapping width, but the height budget comes from the viewport.
        const contentLeft = Math.max(box.left + px(style.borderLeftWidth) + px(style.paddingLeft), clip.left)
        const contentRight = Math.min(box.right - px(style.borderRightWidth) - px(style.paddingRight), clip.right)

        let rect = caretRect()
        // A collapsed-range rect at the line start is a measurement failure, not a caret
        // at the start: fall back to the last character's right edge — unless the caret
        // really does start a line (empty line after a <br>).
        if (rect === null || (rect.fromBlock !== true && rect.left <= contentLeft + 2)) {
          const edge = edgeOfText(lastTextNodeOf(target))
          if (edge !== null) rect = edge
        }
        if (rect === null) return false
        // A character rect is the font box, not the line box, and the extra leading is
        // not split evenly (fonts carry more space below).
        const lineHeight = px(style.lineHeight) || rect.height
        const glyphHeight = rect.height || lineHeight
        const leading = Math.max(0, Math.round((lineHeight - glyphHeight) / 2))
        const origin = hostOrigin()
        const lineTop = rect.top - leading - origin.top
        const indentWidth = Math.max(0, rect.left - contentLeft)
        const blockWidth = Math.max(120, contentRight - contentLeft)
        // A full-width block starting at the content edge, with the caret offset carried
        // by a one-line float: wrapped lines fall back to the left edge instead of keeping
        // the caret's indent.
        // 可用高度只跟视口有关：灰字这一层本来就不在输入框里。
        const limit = viewportAllowance(rect.top - leading)
        place(contentLeft - origin.left, lineTop, blockWidth, null, 'left', limit)
        if (spacerEl !== null) {
          const line = Number.parseFloat(style.lineHeight) || rect.height || 24
          spacerEl.style.width = `${Math.round(indentWidth)}px`
          spacerEl.style.height = `${Math.round(line)}px`
        }
        copyFont(style)
        // 先把输入框撑到装得下灰字：灰字留在输入区里，不再另铺一层底板。
        const startTop = lineTop + origin.top
        const padBottom = px(style.paddingBottom) + px(style.borderBottomWidth)
        const grew = growEditor(startTop - box.top + (textEl === null ? 0 : textEl.scrollHeight) + padBottom, box, style)
        fitToHeight(grew ? limit : Math.max(24, Math.round(clip.bottom - startTop)))
        return true
      }

      // Only one layer may exist in the document: two docks on the same composer
      // each draw their own, and the one that mounted first leaves its node behind.
      // Mount was the only sweep, so a dock that never mounted again left a ghost
      // nothing could remove — not Esc, not a Session switch.
      const sweepOthers = () => {
        if (typeof document.querySelectorAll !== 'function') return
        for (const node of document.querySelectorAll('[data-composer-quill="layer"]')) {
          if (node !== host) node.remove()
        }
      }

      const restoreFullText = () => {
        if (textNode !== null && fullText !== '' && textNode.nodeValue !== fullText) {
          textNode.nodeValue = fullText
        }
      }

      const clear = () => {
        if (native !== null) {
          const previous = native
          native = null
          previous.remove()
        }
        if (liveLayer === token) liveLayer = null
        if (host !== null) {
          liveHosts.delete(host)
          host.remove()
          host = null
        }
        textEl = null
        fullText = ''
        if (target !== null && target !== undefined && target.style !== undefined) {
          // 输入框是我们撑高的：还回去，否则空会话会留一张高卡片。
          target.style.minHeight = restoreMinHeight
        }
        restorePlaceholder()
        target = null
      }

      const mount = () => {
        const editor = mine !== null && mine.isConnected ? mine : editorEl()
        if (editor === null) return false
        // A layer that is still attached belongs to some composer right now. If it is
        // not ours, this dock has been swapped out: painting here would put another
        // Session's suggestion into the field the user is typing in.
        // A previous mount can survive a body re-render as a detached node, and a
        // second dock instance would draw a second ghost: start clean.
        sweepOthers()
        target = editor
        restoreMinHeight = rememberMinHeight(editor)
        grownFor = -1
        growBlocked = false
        growBudget = 200
        host = document.createElement('div')
        host.setAttribute('data-composer-quill', 'layer')
        host.setAttribute('data-session', ownSession)
        host.setAttribute('aria-hidden', 'true')
        liveHosts.add(host)
        // On <body>, fixed: the composer's own overflow clipped the tail after two lines
        // no matter how much height the text wanted. A viewport-anchored layer cannot be
        // clipped by an ancestor, and `place()` already works in viewport coordinates.
        // LAYER_Z_INDEX keeps it above the composer's pane but below the host's overlays.
        host.style.cssText = `position:fixed;left:0;top:0;width:0;height:0;overflow:visible;z-index:${LAYER_Z_INDEX};pointer-events:none;`
        textEl = document.createElement('div')
        textEl.setAttribute('data-composer-quill', 'text')
        spacerEl = document.createElement('i')
        spacerEl.setAttribute('data-composer-quill', 'spacer')
        spacerEl.style.cssText = 'float:left;width:0;height:0;pointer-events:none;'
        textNode = document.createTextNode('')
        textEl.appendChild(spacerEl)
        textEl.appendChild(textNode)
        textEl.style.cssText = [
          'position:absolute',
          'white-space:pre-wrap',
          'word-break:break-word',
          'overflow-wrap:anywhere',
          'color:var(--dsw-alias-label-tertiary, #8a8f98)',
          'opacity:.9',
          'pointer-events:none',
          'user-select:none',
          'overflow:hidden',
          'display:none',
        ].join(';')
        host.appendChild(textEl)
        document.body.appendChild(host)
        return true
      }

      /** Facts about what landed in the DOM, for the paint diagnostic. */
      const debug = () => {
        const editor = editorEl()
        const style = textEl === null ? null : getComputedStyle(textEl)
        const textRect = textEl === null ? null : textEl.getBoundingClientRect()
        const editorRect = editor === null ? null : editor.getBoundingClientRect()
        // 宿主只把 detail 留 400 字符（index.js 的 beacon 路由），所以这里只写
        // 排障真的要看的字段：位置、灰字高度、以及撑高有没有被宿主挡回来。
        return {
          editorFound: editor !== null,
          mounted: host !== null && host.isConnected,
          editorRect: editorRect === null ? null : {
            x: Math.round(editorRect.x), y: Math.round(editorRect.y),
            w: Math.round(editorRect.width), h: Math.round(editorRect.height),
          },
          clip: (() => {
            const box = clipBox()
            return { left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), bottom: Math.round(box.bottom) }
          })(),
          maxHeight: style === null ? null : style.maxHeight,
          ghostHeight: textEl === null ? null : textEl.scrollHeight,
          // 预览被截断时画出来的是「…+N」：这里把 N 单独报出来，场景可以直接断言。
          clippedAway: (() => {
            const text = textNode === null ? '' : textNode.nodeValue ?? ''
            const match = /…\+(\d+)$/.exec(text)
            return match === null ? null : Number(match[1])
          })(),
          // grownTo 就是当前 min-height：撑高生效时它会等于灰字需要的总高度。
          grownTo: (() => { const node = editorEl(); return node === null ? null : node.style.minHeight || '(none)' })(),
          growBlocked,
          caret: (() => {
            const rect = caretRect()
            return rect === null ? null : { left: Math.round(rect.left), top: Math.round(rect.top), h: Math.round(rect.height) }
          })(),
        }
      }

      /**
       * Paint one frame. `anchor: 'box'` puts the text at the editor's content
       * box, `'caret'` at the caret, otherwise nothing is painted.
       */
      const render = ({ inlineText, anchor, id }) => {
        const text = typeof inlineText === 'string' ? inlineText : ''
        if (text === '') {
          clear()
          return
        }
        // A layer that was taken away must not come back. Whichever dock mounts first
        // after a Session switch removes the other's node; without this the replaced
        // dock's next paint adopted the new composer and put the old Session's tail
        // into the field the user is typing in (issue #10). A fresh mount is still
        // allowed: that is a layer that was never attached, or one that was cleared.
        if (host !== null && !host.isConnected) {
          clear()
          return
        }
        // Another dock claimed the screen after this one mounted: this layer belongs
        // to a Session that is no longer on display, so it has nothing to say here.
        if (liveLayer !== null && liveLayer !== token) {
          clear()
          return
        }
        if (native !== null) {
          if (anchor === 'box' && native.text === text && native.id === id) return
          clear()
        }
        if (anchor === 'box' && ownSession && placeholder?.mount) {
          if (host !== null) clear()
          try {
            const element = { current: /** @type {HTMLElement | null} */ (null) }
            const remove = placeholder.mount(ownSession, text, id, node => { element.current = node })
            native = { text, id, element, remove }
            return
          } catch {
            // Keep the compatible box renderer if a host rejects this registration.
          }
        }
        if (host === null) {
          if (!mount()) return
        }
        if ((mine !== null && mine.isConnected ? mine : editorEl()) !== target) {
          clear()
          if (!mount()) return
        }
        // The id of the showing this frame belongs to: the running branch and the
        // send path both need to name it, and the DOM is where the client keeps it.
        if (id !== undefined && textEl != null && typeof textEl.setAttribute === 'function') {
          textEl.setAttribute('data-suggestion-id', typeof id === 'string' ? id : '')
        }
        const changed = text !== fullText
        fullText = text
        if (changed) {
          growBlocked = false
          growBudget = 200
        }
        if (textNode !== null && textNode.nodeValue !== text) textNode.nodeValue = text
        textEl.style.display = ''
        hidePlaceholder()
        if (host !== null) {
          const undo = () => {
            if (target !== null && target !== undefined && target.style !== undefined) {
              target.style.minHeight = restoreMinHeight
            }
            restorePlaceholder()
          }
          /** @type {{ __composerQuillUndo?: () => void }} */ (host).__composerQuillUndo = undo
        }
        if (anchor === 'caret' && layoutCaret()) return
        layoutBox()
      }

      /** Remove every layer in the document, including ones this instance never made. */
      const sweep = () => {
        if (typeof document.querySelectorAll !== 'function') return
        for (const node of document.querySelectorAll('[data-composer-quill="layer"]')) {
          liveHosts.delete(node)
          // A layer removed without undoing its edits leaves a tall empty composer and a
          // placeholder that never comes back (measured: min-height 176px, placeholder
          // display:none, 500ms after the sweep).
          const undo = /** @type {{ __composerQuillUndo?: () => void }} */ (node).__composerQuillUndo
          if (typeof undo === 'function') {
            try {
              undo()
            } catch {
              // A stale layer must not stop the sweep.
            }
          }
          node.remove()
        }
        host = null
        textEl = null
        target = null
      }

      /**
       * Is there anything left on screen that Esc should clean up? A live layer of this
       * Session counts, and so does a layer whose dock is gone — that one is residue by
       * definition. Another dock's live layer does not: Esc is not ours to swallow.
       */
      const hasResidue = (sessionId) => {
        if (typeof document.querySelectorAll !== 'function') return false
        for (const node of document.querySelectorAll('[data-composer-quill="layer"]')) {
          if (!liveHosts.has(node)) return true
          const owner = node.getAttribute('data-session')
          if (sessionId === null || sessionId === undefined || owner === null || owner === '' || owner === sessionId) return true
        }
        return false
      }

      /**
       * Remove the layers that belong to one Session — a dock that unmounted without
       * cleaning up leaves its own residue behind, and Esc in that Session has to take
       * the screen back. Another Session's layer is not ours to remove.
       */
      const sweepOwn = (sessionId) => {
        if (typeof document.querySelectorAll !== 'function') return
        for (const node of document.querySelectorAll('[data-composer-quill="layer"]')) {
          const owner = node.getAttribute('data-session')
          const alive = liveHosts.has(node)
          if (alive && sessionId !== null && sessionId !== undefined && owner !== null && owner !== '' && owner !== sessionId) continue
          const undo = /** @type {{ __composerQuillUndo?: () => void }} */ (node).__composerQuillUndo
          if (typeof undo === 'function') {
            try {
              undo()
            } catch {
              // Same rule as sweep(): a stale layer must not break the escape hatch.
            }
          }
          liveHosts.delete(node)
          node.remove()
        }
        host = null
        textEl = null
        target = null
      }

      // The composer this dock belongs to. Set at paint time from the dock's own chip,
      // so a dock the host kept alive cannot paint into a different Session's field.
      let mine = null

      /** Point this layer at the composer it belongs to (null = none on screen). */
      const bind = (composer) => {
        mine = composer !== null && composer !== undefined && composer.isConnected !== false ? composer : null
        return mine !== null
      }

      /** Take the screen: drop every layer in the document, including our own. */
      const claim = () => {
        // Idempotent on purpose: StrictMode runs mount effects twice, and a second claim
        // by the same owner must not look like a takeover to the callers above.
        const took = liveLayer !== token
        liveLayer = token
        sweep()
        return took
      }

      /** Give the screen back when this dock goes away. */
      const release = () => {
        if (liveLayer === token) liveLayer = null
        return true
      }

      return {
        render,
        // Only preserve growth introduced by this layer, never a host size.
        previewGrowth: editor => editor === target && grownFor !== -1
          ? { height: target.style.minHeight, original: restoreMinHeight }
          : null,
        suggestionElement: () => native?.element.current ?? textEl,
        clear,
        sweep,
        sweepOwn,
        hasResidue,
        claim,
        release,
        bind,
        isMounted: () => host !== null && host.isConnected,
        /** Which Session the layer on screen belongs to (null = nothing on screen). */
        visibleSession: () => (host === null || host.isConnected === false ? null : host.getAttribute('data-session')),
        debug,
      }
    }

// --- hooks.js — concatenated into client.js by dev/tools/build-client.mjs ---
    let idleGhostStore = null
    let defaultConfigStore = null
    const idleGhost = () => (idleGhostStore ??= {
      getSnapshot: () => IDLE,
      subscribe: () => () => {},
      cancel: () => {},
      clear: () => {},
      cycle: () => {},
      begin: () => new AbortController(),
      streamStart: () => new AbortController(),
      streamModeSet: () => {},
      streamRetract: () => {},
      streamDelta: () => {},
      streamFinal: () => {},
      streamDone: () => {},
      streamFail: () => {},
      settle: () => {},
      fail: () => {},
    })
    const defaultConfig = () => (defaultConfigStore ??= createConfigStore())

    const joinedDockFrames = new WeakMap()
    const DOCK_MIN_HEIGHT = 32

    function positionDockFrame(frame, card, rowBounds) {
      const bounds = card.getBoundingClientRect()
      const gap = bounds.top - rowBounds.bottom
      // A nearby composer can still have another slot between it and this row.
      const adjacent = gap >= -2 && gap <= rowBounds.height && bounds.width > 0 && bounds.height > 0
        && bounds.left >= rowBounds.left - 1 && bounds.right <= rowBounds.right + 1
      frame.style.display = adjacent ? 'block' : 'none'
      if (!adjacent) return null
      const offset = Math.max(0, gap)
      const style = getComputedStyle(card)
      const stroke = style.getPropertyValue('--dsw-elevation-stroke-color').trim()
        || (style.borderTopWidth !== '0px' ? style.borderTopColor : 'var(--dsw-alias-border-l2, #d0d4da)')
      Object.assign(frame.style, {
        left: `${bounds.left - rowBounds.left}px`,
        top: `${offset}px`,
        width: `${bounds.width}px`,
        height: `${bounds.top - rowBounds.top - offset + 1}px`,
        background: style.backgroundColor,
        borderColor: stroke,
        borderTopLeftRadius: style.borderBottomLeftRadius,
        borderTopRightRadius: style.borderBottomRightRadius,
      })
      return offset
    }

    // A dock can remount during one IME session. Track the editing host for
    // the lifetime of the slot, without retaining preedit text.
    function createCompositionTracker() {
      const editors = new WeakMap()
      const selections = new WeakMap()
      const frames = new Set()
      const changes = createSnapshotStore(0)
      const notify = () => changes.set(changes.getSnapshot() + 1)
      const onComposition = (event) => {
        const editor = event.target?.closest?.('[data-composer-input]')
        if (!editor) return
        const pending = editors.get(editor)
        if (event.type === 'compositionend') {
          if (pending !== null) return
          // The host can still be reporting the preedit draft at compositionend.
          // Let its final input settle before interpreting an empty draft as a clear.
          const frame = window.requestAnimationFrame(() => {
            frames.delete(frame)
            if (editors.get(editor) !== frame) return
            editors.delete(editor)
            selections.delete(editor)
            notify()
          })
          frames.add(frame)
          editors.set(editor, frame)
        } else if (event.type === 'compositionstart' || event.isComposing === true) {
          if (pending === null) return
          if (pending !== undefined) {
            window.cancelAnimationFrame(pending)
            frames.delete(pending)
          }
          editors.set(editor, null)
          notify()
        }
      }
      const events = ['compositionstart', 'beforeinput', 'input', 'compositionend']
      for (const type of events) window.addEventListener(type, onComposition, true)
      return {
        subscribe: changes.subscribe,
        has: editor => editors.has(editor),
        selections,
        previewHeights: new WeakMap(),
        dispose() {
          for (const type of events) window.removeEventListener(type, onComposition, true)
          for (const frame of frames) window.cancelAnimationFrame(frame)
          frames.clear()
        },
      }
    }

    function isComposing(tracker, sessionId) {
      return tracker.has(composerForDock(sessionId))
    }

    function useDockAlignment(dockRef, dockRow, sessionId, enabled, composing, bumpEditorText, ghostLayer) {
      React.useLayoutEffect(() => {
        const row = dockRow ?? dockRef.current
        if (row === null || typeof ResizeObserver !== 'function') return undefined
        const frame = row.querySelector('[data-composer-quill="dock-frame"]')
        let editor = null
        let parent = null
        let card = null
        const unjoinCard = () => {
          if (card === null || joinedDockFrames.get(card) !== frame) return
          card.removeAttribute('data-composer-quill-joined')
          joinedDockFrames.delete(card)
        }
        const update = () => {
          const own = composerForDock(sessionId)
          if (own !== editor) {
            if (composing.has(editor) || composing.has(own)) bumpEditorText()
            if (editor !== null) resize.unobserve(editor)
            if (parent !== null) resize.unobserve(parent)
            editor = own
            parent = own?.parentElement ?? null
            if (editor !== null) resize.observe(editor)
            if (parent !== null) resize.observe(parent)
            mutations?.disconnect()
            if (parent !== null) mutations?.observe(parent, { childList: true })
          }
          const bounds = row.getBoundingClientRect()
          // The editor can outlive its dock. Preserve the last wrapped height
          // across a remount, but never borrow space from another session.
          if (own && !composing.has(own) && !row.style.marginBlockStart) {
            const growth = ghostLayer.previewGrowth(own)
            if ((bounds.height > DOCK_MIN_HEIGHT || growth) && row.hasAttribute('data-quill-next')) {
              composing.previewHeights.set(own, { sessionId, height: bounds.height, growth })
            } else {
              composing.previewHeights.delete(own)
            }
          }
          const field = own?.getBoundingClientRect()
          let left = 12
          let right = 12
          if (own !== null && field !== undefined && field.width > 0 && field.height > 0) {
            const style = getComputedStyle(own)
            const px = (value) => Number.parseFloat(value) || 0
            const start = Math.max(12, field.left - bounds.left + px(style.borderLeftWidth) + px(style.paddingLeft))
            const end = Math.max(12, bounds.right - field.right + px(style.borderRightWidth) + px(style.paddingRight))
            if (start + end < bounds.width) {
              left = start
              right = end
            }
          }
          let offset = null
          if (frame !== null) {
            const nextCard = own?.closest('[data-composer-card]') ?? null
            if (nextCard !== card) {
              unjoinCard()
              if (card !== null) resize.unobserve(card)
              card = nextCard
              if (card !== null) resize.observe(card, { box: 'border-box' })
            }
            if (card !== null) offset = positionDockFrame(frame, card, bounds)
            if (card !== null && offset !== null) {
              joinedDockFrames.set(card, frame)
              card.setAttribute('data-composer-quill-joined', '')
            } else {
              frame.style.display = 'none'
              unjoinCard()
            }
          }
          row.style.setProperty('--quill-dock-left', `${left}px`)
          row.style.setProperty('--quill-dock-right', `${right}px`)
          row.style.setProperty('--quill-dock-header-top', `${offset ?? 0}px`)
        }
        const resize = new ResizeObserver(update)
        const mutations = typeof MutationObserver === 'function' ? new MutationObserver(update) : null
        // The slot spans the pane, while the host centers the editor at its own width.
        resize.observe(row, { box: 'border-box' })
        window.addEventListener('resize', update)
        window.addEventListener('focusin', update)
        update()
        return () => {
          unjoinCard()
          resize.disconnect()
          mutations?.disconnect()
          window.removeEventListener('resize', update)
          window.removeEventListener('focusin', update)
        }
      }, [dockRow, dockRef, sessionId, enabled, composing, bumpEditorText, ghostLayer])
    }

    /** Composer-dock entry. */
      /**
       * The status row: a suggestion, progress or an outcome.
       * Pure, so the dock render stays a layout description.
       */
      function renderStatusChip(input) {
        const { t, hintKey, statusText, failureText, position, chipStyle } = input
        const acceptKey = typeof input.acceptKey === 'string' ? input.acceptKey : DEFAULT_KEYS.accept
        // The label names the key that is actually bound, not the factory default.
        const hintFor = (key) => t(key).replace('{key}', () => acceptKey)
        const kind = input.kind
        const actionStyle = {
          flexShrink: 0, maxWidth: '45%', color: 'color-mix(in srgb, var(--dsw-alias-link, #3653d7) 85%, var(--dsw-alias-label-primary, #202739))',
          fontSize: '11px', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          pointerEvents: 'auto', cursor: 'pointer',
        }
        const previewStyle = { flex: '1 1 0%', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
        // Keep the preview in the accessible button label, but only the action
        // on the right is a pointer target. Keyboard activation still uses the button.
        const buttonStyle = { ...chipStyle, display: 'flex', width: '100%', gap: '8px', textAlign: 'start', pointerEvents: 'none' }
        const headerStyle = { position: 'relative', top: 'var(--quill-dock-header-top, 0px)', zIndex: 2 }
        if (kind === 'idle') {
          return h('span', {
            'data-composer-quill': 'dock-idle',
            style: { ...chipStyle, ...headerStyle, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', pointerEvents: 'none' },
          }, input.idleHint)
        }
        if (kind === 'pending') {
          return h('span', {
            'data-composer-quill': 'dock-pending',
            style: { ...chipStyle, ...headerStyle, color: 'var(--dsw-alias-label-secondary, #586376)' },
          }, t('hint.pending'))
        }
        if (kind === 'empty') {
          return h('span', {
            'data-composer-quill': 'dock-empty',
            style: { ...chipStyle, ...headerStyle, borderStyle: 'none', opacity: 0.8 },
          }, t('hint.empty'))
        }
        if (kind === 'error' || kind === 'undo') {
          const failed = kind === 'error'
          const reason = failed && failureText.length > 60 ? `${failureText.slice(0, 60)}…` : failureText
          const label = failed ? labelLine(t, t('hint.error'), reason) : t('hint.accepted')
          const action = t(failed ? 'hint.retry' : 'hint.undo')
          return h('button', {
            type: 'button',
            'data-composer-quill': failed ? 'dock-error' : 'dock-undo',
            'aria-label': `${label}${t('glue.dot')}${action}`,
            title: failed ? failureText : action,
            onClick: failed ? input.onRetry : input.onUndo,
            style: { ...buttonStyle, ...headerStyle },
          }, h('span', { style: previewStyle }, label), h('span', {
            'data-composer-quill': failed ? 'retry-action' : 'undo-action',
            style: actionStyle,
          }, action))
        }
        if (kind === 'suggestion') {
          // A next message is bounded by the host. Keep its full text visible
          // even when the native placeholder clamps it to two lines. Let the
          // controls move below the text together, without measuring the DOM.
          const next = input.nextActive
          const label = hintFor(hintKey)
          const action = h('span', {
            'data-composer-quill': 'proposal-action',
            style: next ? { ...actionStyle, maxWidth: '100%' } : actionStyle,
          }, label)
          return h('button', {
            type: 'button',
            'data-composer-quill': 'dock-suggestion',
            'data-suggestion-id': input.suggestionId,
            ref: input.suggestionRef,
            title: labelLine(t, label, statusText),
            onClick: (event) => input.onAccept(event.detail > 0 ? 'pointer' : 'button'),
            style: {
              ...buttonStyle,
              ...headerStyle,
              ...(next && { flexWrap: 'wrap', rowGap: '2px', whiteSpace: 'normal' }),
              color: 'var(--dsw-alias-label-primary, #202739)',
            },
          },
            h('span', {
              'data-composer-quill': 'proposal-preview',
              style: next
                ? { flex: '1 0 max-content', minWidth: 0, maxWidth: '100%', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontWeight: 550 }
                : { ...previewStyle, fontWeight: 550 },
            }, statusText),
            next ? h('span', {
              style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '0 8px', marginInlineStart: 'auto', maxWidth: '100%' },
            },
              position ? h('span', {
                style: { color: 'var(--dsw-alias-label-secondary, #586376)', fontSize: '11px', fontVariantNumeric: 'tabular-nums' },
              }, position) : null,
              action) : action)
        }
        return null
      }

    /** The dock's booking, kept in a ref: it drives effects, not layout. */
    function useDockBooking() {
      const [booking, send] = React.useReducer(dockReducer, undefined, createDockBooking)
      const current = React.useRef(booking)
      current.current = booking
      // Apply locally as well: a caller reads the booking immediately after sending,
      // and the next render is too late for that.
      const dispatch = React.useCallback((action) => {
        current.current = dockReducer(current.current, action)
        send(action)
      }, [send])
      return { booking: current, send: dispatch }
    }

    /**
     * What a screen reader hears, and when. A 500ms tail means the text has settled
     * before it is announced: a streamed delta must not interrupt the last sentence.
     */
    function useDockAnnouncement(input) {
      const [announcement, setAnnouncement] = React.useState('')
      const timer = React.useRef(null)
      React.useEffect(() => {
        if (timer.current !== null) clearTimeout(timer.current)
        timer.current = setTimeout(() => {
          timer.current = null
          setAnnouncement(describeAnnouncement({
            t: input.t,
            status: input.status,
            failure: input.failure,
            busy: input.busy,
          }))
        }, 500)
        return () => {
          if (timer.current !== null) {
            clearTimeout(timer.current)
            timer.current = null
          }
        }
      }, [input.status, input.failure, input.busy])
      return announcement
    }

    /**
     * One trace line per decided state, so a silent row has a record of the exact
     * inputs that produced it. Also remembers what reached the screen, so a later
     * accept or reject can be attributed to it.
     */
    function useDockStateReport(input) {
      const last = React.useRef('')
      React.useEffect(() => {
        if (last.current === input.decisionKey) return
        last.current = input.decisionKey
        input.report('dock-state', {
          sessionId: input.sessionId,
          hasSession: input.session !== undefined && input.session !== null,
          running: input.running,
          draftLength: input.draft.length,
          detail: JSON.stringify({
            phase: input.state.phase,
            kind: input.state.kind,
            items: input.state.items.length,
            index: input.state.index,
            forDraftLength: input.state.request !== null && input.state.request !== undefined ? input.state.request.draft.length : null,
            nextActive: input.nextActive,
            composeActive: input.composeActive,
            pendingCompose: input.pendingCompose,
            pendingNext: input.pendingNext,
            statusLength: input.statusText.length,
          attachments: input.attachmentCount,
          attachmentIds: input.attachmentIds,
          attachmentNote: input.attachmentNote,
            // A frame whose session had moved on is dropped; if this is ever
            // non-zero the race is real and worth chasing in the log.
            droppedFrames: input.droppedFrames ?? 0,
            suppressRewrites: input.suppress?.on === true,
            ignoredStreak: input.suppress?.streak ?? 0,
            historyActive: input.historyActive,
            historyItems: input.history.items.length,
            // Which Session the history belongs to: without it a stale read from the
            // previous Session looks exactly like a fresh one.
            historySession: input.history.sessionId ?? null,
            draftEmpty: input.draftEmpty,
            sameSession: input.state.sessionId === input.sessionId,
            layers: layerStats().layers,
            enabled: input.enabled,
          }),
        })
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [input.decisionKey])
      // Keep the learning record in step with what is actually on screen. A streamed
      // tail grows without changing the decision key, so refreshing only on decisions
      // left the first delta as the remembered text and made the final accept mismatch.
      // The id and Session fence out a new showing with the same text; consumed stays
      // final for that showing so late frames cannot make one acceptance score twice.
      React.useEffect(() => {
        if (input.shown === '') return
        const previous = input.learnedShown.current
        const id = typeof input.suggestionId === 'string' ? input.suggestionId : ''
        const mode = input.nextActive ? 'next' : input.historyActive ? 'history' : 'compose'
        const features = featuresOf(input.shown, input.nextActive ? 'next' : 'compose')
        const candidate = { sessionId: input.sessionId, id, mode, text: input.shown, features }
        const confirmed = input.confirmedShown.current
        if (confirmed !== null && !learningCandidateMatches(confirmed, candidate)) input.confirmedShown.current = null
        if (previous !== null && previous.consumed === true && id !== '' && previous.id === id) {
          input.confirmedShown.current = null
          return
        }
        const fresh = input.confirmedShown.current
        input.learnedShown.current = {
          features,
          text: input.shown,
          id,
          sessionId: input.sessionId,
          mode,
          at: learningCandidateMatches(fresh, candidate) ? fresh.at : Date.now(),
          consumed: false,
        }
      }, [input.shown, input.suggestionId, input.sessionId, input.nextActive, input.composeActive, input.historyActive, input.confirmedShown])
    }

    /**
     * Local history is what makes the composer feel instant: one cheap read per
     * Session, then every keystroke is matched without a model in the loop. A Session
     * the Host has not loaded yet answers 409, so the read retries quietly.
     */
    function useComposerHistory(sessionId) {
      const [history, setHistory] = React.useState({ sessionId: null, items: [] })
      const historyRef = React.useRef(history)
      historyRef.current = history
      // Bumped when a turn finishes, so the history matrix picks up new messages.
      const [epoch, setEpoch] = React.useState(0)
      React.useEffect(() => {
        if (sessionId === null) return undefined
        const controller = new AbortController()
        let cancelled = false
        let attempt = 0
        let retry = null
        const load = () => {
          fetchHistory(sessionId, controller.signal)
            .then((items) => {
              if (cancelled) return
              setHistory({ sessionId, items })
            })
            .catch((error) => {
              if (cancelled || controller.signal.aborted) return
              if (error?.status !== 409) return
              const delay = historyRetryDelay(attempt)
              if (delay === null) return
              attempt += 1
              retry = setTimeout(load, delay)
            })
        }
        load()
        return () => {
          cancelled = true
          if (retry !== null) clearTimeout(retry)
          controller.abort()
        }
      }, [sessionId, epoch])
      return { history, historyRef, bumpHistoryEpoch: () => setEpoch((value) => value + 1) }
    }

    const dialogSelector = '[aria-modal="true"], [role="dialog"], [role="alertdialog"]'
    function blockingDialog(editor) {
      // Dialogs (modals at 1000) now stack above the ghost on their own, but the
      // ghost is still cleared: a dialog with a translucent mask would otherwise
      // leave the suggestion half-visible inside it. Menus, popovers and tooltips
      // are deliberately NOT in this list — they open and close around a draft
      // whose suggestion should survive, and the layer's z-index already puts
      // them above it (see LAYER_Z_INDEX in ghost-layer.js). A dialog that
      // contains the composer itself (some hosts nest it) must not count.
      const dialogs = typeof document.querySelectorAll === 'function'
        ? document.querySelectorAll(dialogSelector)
        : []
      for (const node of dialogs) {
        if (editor !== null && node.contains(editor)) continue
        const rect = node.getBoundingClientRect()
        // A collapsed DSH navigation drawer still has a nonzero rectangle.
        if (rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0 ||
            rect.left >= window.innerWidth || rect.top >= window.innerHeight) continue
        if (window.getComputedStyle(node).visibility === 'visible') return node
      }
      return null
    }

    /**
     * Paints the inline ghost and keeps it in sync with the composer: streamed text,
     * resizes, caret moves, and dialogs that cover it.
     */
    function useGhostPaint(input) {
      const { visible, composing, ghost, ghostLayer, paintData, dockBooking, sendDock, report, sessionId, reportShown } = input
    // Paint the inline ghost while something is visible.
    // Painting belongs to one Session: a switch must not leave the previous ghost on
    // screen while the new composer is being filled in.
    // The layer sits outside React's tree. Remove it in the unmount commit,
    // before the host can observe a detached dock with a live suggestion.
    React.useLayoutEffect(() => () => ghostLayer.clear(), [ghostLayer])
    const paintedSession = React.useRef(sessionId)
    // A dock that has just mounted is the one on screen: it takes the layer from any
    // dock the host left alive behind it, so a stale Session cannot paint here.
    React.useEffect(() => {
      if (typeof ghostLayer.claim === 'function') ghostLayer.claim()
      return () => { if (typeof ghostLayer.release === 'function') ghostLayer.release() }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ghostLayer])
    React.useEffect(() => {
      if (paintedSession.current !== sessionId) {
        paintedSession.current = sessionId
        // The pane showing this Session is now the one on screen: take the layer
        // ownership away from whichever dock was drawing before it (issue #10).
        if (typeof ghostLayer.claim === 'function') ghostLayer.claim()
        ghostLayer.clear()
        return undefined
      }
      if (!visible) {
        ghostLayer.clear()
        return undefined
      }
      // Not a hook: this lives in an effect closure, where hooks are illegal.
      let skippedFor = null
      // Which composer this dock last bound to. The host rebuilds the pane on a
      // Session switch, so the node can be replaced under us; the observer below
      // repaints only when the answer to "where do I paint" really changed.
      const paint = () => {
        const data = paintData.current
        // Only the composer holding this dock's own chip may receive a ghost. The host
        // keeps a replaced dock mounted, and `editorEl()` would hand it whatever
        // composer is first in the document — that is how one Session's tail showed up
        // in another Session's empty field.
        const mine = composerForDock(data.sessionId)
        const dialog = blockingDialog(mine)
        watchDialog(dialog)
        if (dialog || composing.has(mine)) {
          ghostLayer.clear()
          return
        }
        if (typeof ghostLayer.bind === 'function' && !ghostLayer.bind(mine)) {
          ghostLayer.clear()
          // Say so once per Session instead of going quiet: a dock that cannot find
          // its composer would otherwise look exactly like "no suggestion right now".
          if (skippedFor !== data.sessionId) {
            skippedFor = data.sessionId
            report('paint-skip', { sessionId: data.sessionId, reason: 'no-composer' })
          }
          return
        }
        skippedFor = null
        let anchor = 'none'
        // The host reports the draft from its own state, and the editor keeps the
        // previous Session's text until the swap lands: believing the prop alone paints
        // the ghost over text that is still there. Read the editor too.
        const editorText = (() => {
          const editor = mine ?? editorEl()
          if (editor === null) return ''
          return typeof editor.value === 'string' ? editor.value : (editor.textContent ?? '')
        })()
        const editorEmpty = editorText.trim() === ''
        if (data.nextActive && editorEmpty) {
          anchor = 'box'
          ghostLayer.render({ inlineText: data.current, anchor: 'box', id: ghost.suggestionId() })
        } else if (data.composeActive && data.proposalIsTail && caretAtEnd()) {
          // Trim at paint time against the text that is really in the editor.
          // Between a keystroke and the render that follows it this data is one
          // draft behind, and painting it would put the character the user just
          // typed on screen a second time.
          anchor = 'caret'
          ghostLayer.render({ inlineText: followRemainder(data.fullText, editorText), anchor: 'caret', id: ghost.suggestionId() })
        } else if (data.historyActive && caretAtEnd()) {
          anchor = 'caret'
          ghostLayer.render({ inlineText: data.proposal, anchor: 'caret', id: '' })
        } else {
          // A rewrite of existing text has no single insertion point: it is
          // previewed in the dock row and applied as a whole draft.
          ghostLayer.render({ inlineText: '' })
        }
        reportShown()
        // Structural only: the proposal text changes on every streamed delta.
        // Keying on the text meant one POST and one log line per frame.
        const paintKey = `${data.kind}|${data.forDraft}|${anchor}`
        if (dockBooking.current.painted !== paintKey) {
          sendDock({ type: 'painted', key: paintKey })
          report('paint', {
            sessionId: data.sessionId,
            draftLength: data.draftLength,
            // The proposal is the user's own text; a length cannot leak a draft.
            detail: JSON.stringify({
              anchor,
              proposalChars: String(data.proposal).length,
              layers: layerStats().layers,
              layerSessions: layerStats().sessions.join(','),
              ...ghostLayer.debug(),
            }),
          })
        }
      }
      // Coalesce focus, selection and dialog changes into one cancellable frame.
      // Input still paints synchronously via paintNow.
      let frame = null
      const schedulePaint = () => {
        if (frame !== null) return
        if (typeof window.requestAnimationFrame !== 'function') return paint()
        frame = window.requestAnimationFrame(() => {
          frame = null
          paint()
        })
      }
      // Removing a portal or hiding it without a transition need not move
      // focus. Watch only the blocking dialog's path, never the chat subtree.
      let watchedDialog = null
      let dialogChanges = null
      const watchDialog = (node) => {
        if (node === watchedDialog) return
        dialogChanges?.disconnect()
        dialogChanges = null
        watchedDialog = node
        if (!node || typeof MutationObserver !== 'function') return
        dialogChanges = new MutationObserver(records => {
          // Ignore unrelated siblings, including the ghost layer itself.
          const moved = records.some(record => Array.from(record.removedNodes).some(removed => removed.contains(node)))
          if (moved) watchDialog(null)
          if (moved || records.some(record => record.type === 'attributes')) schedulePaint()
        })
        for (let part = node; part; part = part.parentElement) {
          dialogChanges.observe(part, {
            childList: part !== node,
            attributeFilter: ['hidden', 'open', 'class', 'style', 'role', 'aria-modal', 'aria-hidden', 'data-state'],
          })
        }
      }
      paintData.paintNow = paint
      paint()
      // A resize may open a drawer for one frame before it slides offscreen.
      // Its transition can finish without another resize or focus change.
      const onDialogTransition = event => {
        if (event.target?.matches?.(dialogSelector)) schedulePaint()
      }
      document.addEventListener('transitionend', onDialogTransition, true)
      document.addEventListener('focusin', schedulePaint, true)
      document.addEventListener('focusout', schedulePaint, true)
      // Streamed text changes the proposal without changing visibility: without
      // this subscription the ghost stopped at its first delta.
      const unsubscribe = typeof ghost.subscribe === 'function' ? ghost.subscribe(schedulePaint) : () => {}
      const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(schedulePaint) : null
      const editor = editorEl()
      if (editor !== null) {
        resize?.observe(editor)
        if (editor.parentElement !== null) resize?.observe(editor.parentElement)
      }
      // Only the composer can move the caret: watching the whole document woke
      // this up for every streamed token elsewhere on the page.
      const mutations = typeof MutationObserver === 'function' ? new MutationObserver(schedulePaint) : null
      if (editor !== null) mutations?.observe(editor, { childList: true, subtree: true, characterData: true })
      // No tree observer here on purpose: the slow DOM poll below already notices a
      // rebuilt field and re-queues the request, so a second mechanism would only
      // add mutations to react to without a case of its own to prove it.
      window.addEventListener('resize', schedulePaint)
      window.addEventListener('scroll', schedulePaint, true)
      document.addEventListener('selectionchange', schedulePaint)
      return () => {
        unsubscribe()
        dialogChanges?.disconnect()
        mutations?.disconnect()
        resize?.disconnect()
        window.removeEventListener('resize', schedulePaint)
        window.removeEventListener('scroll', schedulePaint, true)
        document.removeEventListener('selectionchange', schedulePaint)
        document.removeEventListener('transitionend', onDialogTransition, true)
        document.removeEventListener('focusin', schedulePaint, true)
        document.removeEventListener('focusout', schedulePaint, true)
        if (frame !== null) window.cancelAnimationFrame(frame)
        if (paintData.paintNow === paint) paintData.paintNow = null
        // The layer lives exactly as long as this effect: when the Session pane goes
        // away the dock is unmounted, and a layer left behind keeps painting the old
        // suggestion into whatever composer takes its place (issue #10, third report).
        ghostLayer.clear()
      }
    }, [visible, ghost, ghostLayer, sessionId])
    }

    /**
     * Shortcuts and edit events, restricted to the composer: Tab accepts, Esc dismisses,
     * arrows cycle, Ctrl+Shift+Space asks by hand. IME composition suppresses all of it.
     */
    function useComposerKeys(input) {
      const { visible, nextActive, items, ghost, ghostLayer, dismissAll, acceptRef, composing, latest, lastRequested, request, sendDock, report, nativeMenu } = input
      const keys = input.keys ?? DEFAULT_KEYS
      const acceptKey = keys.accept ?? DEFAULT_KEYS.accept
      const dismissKey = keys.dismiss ?? DEFAULT_KEYS.dismiss
      const manualKey = keys.manual ?? DEFAULT_KEYS.manual
    // Shortcuts and edit events, restricted to the composer.
    React.useEffect(() => {
      // "The editor" used to mean whichever composer had focus. With two composers on
      // screen that made Tab in one pane accept the other pane's suggestion, and Esc
      // abort the other pane's request.
      const ownComposer = () => {
        const id = latest.current?.sessionId
        const own = id === null || id === undefined ? null : composerForDock(id)
        return own ?? editorEl()
      }
      const inOwnEditor = (node) => {
        const root = ownComposer()
        return root !== null && node !== null && node !== undefined && (root === node || root.contains(node))
      }
      // A field or dialog that is neither ours nor another pane's: the rename box, the
      // sidebar search, a dialog's buttons. Keys pressed there belong to the host —
      // treating "not in any composer" as "in ours" stole them (issue #19). Another
      // pane's composer is deliberately *not* foreign: Esc still closes this dock's
      // layer from there (issue #11).
      const inForeignControl = (node) => {
        if (node === null || node === undefined || typeof node.closest !== 'function') return false
        const field = node.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
        if (field !== null && field.closest('[data-composer-input]') === null) return true
        const dialog = node.closest(dialogSelector)
        if (dialog === null) return false
        const own = ownComposer()
        return own === null || !dialog.contains(own)
      }
      const onKeyDown = (event) => {
        if (event.defaultPrevented || isComposing(composing, latest.current.sessionId) || event.isComposing || event.keyCode === 229) return
        // While the Host owns the read-only draft for submission, no plugin
        // shortcut (including its manual request or Enter dismissal) applies.
        if (latest.current?.locked === true) return
        // The native slash/reference menu gets first use of its own keys for
        // this Session; plugin suggestions stay visible and resume afterwards.
        if (nativeMenuOwnsKey(event) && nativeMenu?.isOpen?.(latest.current?.sessionId) === true) return
        // The dismiss chord works wherever the focus is (issue #11): it only closes this
        // dock's layer, so it cannot disturb another pane or swallow that pane's keys.
        // It does yield to someone else's field or dialog (issue #19) — the user is
        // looking at that dialog, not at our grey text.
        // Every other shortcut acts only inside our own composer: a wider gate let the
        // rename box's arrows cycle our candidates and Tab accept our suggestion.
        const active = document.activeElement
        if (!inOwnEditor(active)) {
          if (!eventMatchesHotkey(event, dismissKey) || inForeignControl(active)) return
        }
        // Manual trigger: works even when automatic suggestions are off, and is the
        // only way back after Esc closed this draft (the request is explicit).
        if (eventMatchesHotkey(event, manualKey)) {
          const live = latest.current
          if (!live.enabled || live.sessionId === null) return
          event.preventDefault()
          event.stopPropagation()
          // A rebuilt editor may already have a draft the host has not reported.
          const editor = composerForDock(live.sessionId)
          const ask = manualAsk(editor ? domDraft(editor) : live.draft)
          if (ask.mode === 'compose') {
            // Claim this draft: leaving it null lets the 3000 ms safety net
            // cancel and restart the request we just started.
            lastRequested.current = requestSignature(ask.draft, live.attachmentKey)
          }
          // force: the ask overrides dedupe and a stored answer; explicit: it also
          // overrides the Esc dismissal for this exact draft.
          request(ask.mode, ask.draft, true, 0, true)
          return
        }
        if (event.key === 'Enter') { dismissAll(); return }
        if (eventMatchesHotkey(event, dismissKey)) {
          // Residue is this Session's layer plus anything a dead dock left behind; a
          // live layer in another pane is that pane's, and the dismiss chord stays out
          // of its way.
          const mineSession = latest.current?.sessionId
          const residue = typeof ghostLayer.hasResidue === 'function'
            ? ghostLayer.hasResidue(mineSession ?? undefined)
            : false
          const phase = typeof ghost.getSnapshot === 'function' ? ghost.getSnapshot().phase : 'idle'
          if (closeOnEscape({ visible, residue, phase })) {
            event.preventDefault()
            event.stopPropagation()
            if (visible && latest.current.draft.trim() !== '') sendDock({ type: 'dismissed', draft: latest.current.draft })
            // With the focus outside this dock the user was not looking here; closing
            // the ghost is housekeeping, not a verdict on the suggestion.
            dismissAll({ silent: !inOwnEditor(document.activeElement) })
          }
          return
        }
        if (eventMatchesHotkey(event, acceptKey)) {
          // A Tab with nothing on screen is the browser's Tab: the focus moves and the
          // plugin did nothing. Recorded because "I pressed Tab and nothing happened"
          // is otherwise invisible in the logs (issue #12), and the count is what tells
          // us whether capture-on-accept is worth its cost.
          const took = acceptRef.current('shortcut')
          if (took === null) return // Tab belongs to the dialog, even if focus has not moved.
          if (took) {
            event.preventDefault()
            event.stopPropagation()
          } else {
            report('tab-empty', { sessionId: latest.current.sessionId ?? undefined, phase: ghost.snapshot?.()?.phase ?? null })
          }
          return
        }
        if (!visible) return
        if (nextActive && items.length > 1 && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
          event.preventDefault()
          event.stopPropagation()
          ghost.cycle(event.key === 'ArrowRight' ? 1 : -1)
        }
      }
      window.addEventListener('keydown', onKeyDown, true)
      return () => {
        window.removeEventListener('keydown', onKeyDown, true)
      }
    }, [visible, nextActive, items.length, ghost, ghostLayer, dismissAll, acceptKey, dismissKey, manualKey, nativeMenu])
    }

    /**
     * The request machinery: who may ask the Host for a prediction, and how. Owns the
     * timers, the 409 backoff, the one-retry-per-draft budget and the unmount cleanup;
     * the bookkeeping refs stay with the caller, so nothing is created twice.
     */
    function useGhostRequests(input) {
      const {
        ghost, ghostLayer, latest, state, draft, enabled, composeEnabled, running, locked, sessionId, settings, scope,
        dockBooking, sendDock, report, stopTimer, domDraft, refs,
      } = input
      // The caller owns every one of these: the Session effect, the typing effect and
      // the keys hook read and write them too. One object, one owner, no second copy.
      const {
        timer, lastRequested, retriedFor, composing, notLive, servedFromStore, lastCall, historyRef,
      } = refs
      const requestRef = React.useRef(null)
      const markNotLive = () => {
        const state = notLive.current
        // The initial request has already failed. Stop after six retries,
        // including safety-net polls for a non-empty draft.
        if (state.attempts >= 6) {
          state.until = Infinity
          return
        }
        state.attempts += 1
        const delay = Math.min(15000, 700 * 2 ** (state.attempts - 1))
        state.until = Date.now() + delay
        if (state.timer !== null) clearTimeout(state.timer)
        // Clear the claim so the safety net re-asks once the backoff expires.
        state.timer = setTimeout(() => {
          state.timer = null
          lastRequested.current = null
          const live = latest.current
          if (!live.enabled || live.running || live.locked || live.manual || live.sessionId === null) return
          // The safety net only asks about non-empty drafts, so an empty composer
          // would never recover without this explicit retry.
          if (live.draftEmpty) requestRef.current?.('next', '', true)
        }, delay + 50)
      }
      const resetBackoff = () => {
        const state = notLive.current
        if (state.timer !== null) clearTimeout(state.timer)
        state.timer = null
        state.until = 0
        state.attempts = 0
      }
  
      // A changed question or a new turn may try again. Keep a finite
      // cooldown during typing so every keystroke cannot bypass it.
      React.useEffect(() => {
        if (notLive.current.until === Infinity) resetBackoff()
      }, [sessionId, running, draft, scope, enabled, composeEnabled, settings.mode, latest.current.attachmentKey, latest.current.nextEnabled])

      // A request that was just answered for the same draft is reused instead of
      // repeated, and two triggers aimed at the same draft within a moment share
      // one network call.
        // Set when the store answered: nothing may be re-sampled for that key.
      // Compose streams: deltas land as they arrive and are repainted once per frame,
      // so the ghost starts growing immediately. Split out of request().
      const stillCurrent = (live, epoch) => {
        const now = latest.current
        return now.sessionId === live.sessionId && now.attachmentKey === live.attachmentKey &&
          now.scope === live.scope && now.locked !== true && configScope() === live.scope && syncEpoch(live.sessionId) === epoch
      }
      const composeStream = React.useCallback((live, draftNow) => {
          lastRequested.current = requestSignature(draftNow, live.attachmentKey)
          const epoch = syncEpoch(live.sessionId)
          const request = ghost.newRequest(live.sessionId, draftNow, live.attachmentKey)
          const active = ghost.streamStart(request, 'compose')
          const current = () => !active.signal.aborted && stillCurrent(live, epoch)
          let idle = null
          let finalMode = ''
          let buffer = ''
          let frame = null
          const flush = () => {
            if (frame !== null) {
              if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(frame)
              else clearTimeout(frame)
              frame = null
            }
            if (buffer !== '') {
              const text = buffer
              buffer = ''
              if (current()) ghost.streamDelta(text, request)
            }
          }
          const queue = (text) => {
            buffer += text
            if (frame !== null) return
            frame = typeof window.requestAnimationFrame === 'function'
              ? window.requestAnimationFrame(() => { frame = null; flush() })
              : setTimeout(() => { frame = null; flush() }, 16)
          }
          const bump = () => {
            if (idle !== null) clearTimeout(idle)
            idle = setTimeout(() => {
              active.abort()
              ghost.streamFail('timed out', request)
            }, live.timeoutMs || CLIENT_TIMEOUT_MS)
          }
          bump()
          streamRoute(ROUTE, { sessionId: live.sessionId, draft: draftNow, mode: 'compose', attachments: live.attachments ?? [], attachmentTotal: live.attachmentTotal ?? 0, capture: live.capture === true, beacons: beaconTally() }, active.signal, {
            start: (data) => {
              bump()
              // Keep whatever is on screen: the first delta replaces it.
              if (current()) ghost.streamModeSet?.(data?.mode, data?.id, request)
            },
            retract: (data) => {
              bump()
              flush()
              ghost.streamRetract(data?.mode === 'append' ? 'append' : 'full', request)
            },
            delta: (data) => {
              bump()
              if (!active.signal.aborted && typeof data?.text === 'string') queue(data.text)
            },
            final: (data) => {
              bump()
              flush()
              if (!current() || ghost.getSnapshot().request !== request) return
              finalMode = data?.mode ?? ''
              if (typeof data?.text === 'string') ghost.streamFinal(data.text, data?.mode, request, data?.id)
              if (ghost.takeSuppressed?.() === true) report('suppressed', { sessionId: live.sessionId, detail: 'rewrite' })
            },
            done: (data) => {
              if (!current()) return
              flush()
              resetBackoff()
              ghost.streamDone(data ?? {}, request)
              // Most compose suggestions arrive over SSE: persist them too, or
              // only the JSON fallback would ever be reused.
              const settled = ghost.getSnapshot()
              if (settled.request === request && settled.kind === 'compose' && settled.items.length > 0) {
                const settledDraft = settled.request !== null && settled.request !== undefined ? settled.request.draft : ''
                saveSuggestion(settled.sessionId, 'compose', settledDraft, settled.items, `${historyRef.current.items.length}`, finalMode, live.attachmentKey)
              }
            },
            error: (data) => {
              const message = typeof data?.message === 'string' ? data.message : 'stream failed'
              ghost.streamFail(message, request)
              report('compose-failed', { sessionId: live.sessionId, draftLength: draftNow.length, detail: message.slice(0, 300) })
            },
            json: (body) => {
              const items = rebaseItems(typeof body?.text === 'string' && body.text !== '' ? [body.text] : [], draftNow)
              if (!current() || ghost.getSnapshot().request !== request) return
              ghost.noteSuggestionId(body?.id, draftNow, body?.text)
              ghost.settle(request, active, 'compose', items)
              saveSuggestion(live.sessionId, 'compose', draftNow, items, `${historyRef.current.items.length}`, typeof body?.mode === 'string' ? body.mode : '', live.attachmentKey)
            },
          }).catch((error) => {
            if (active.signal.aborted) return
            // The Host has not loaded this Session yet: not a failure.
            if (error?.status === 409) {
              ghost.clear(live.sessionId ?? undefined)
              markNotLive()
              report('not-live', { sessionId: live.sessionId, detail: 'compose' })
              return
            }
            const message = error instanceof Error ? error.message : String(error)
            ghost.streamFail(message, request)
            report('compose-failed', { sessionId: live.sessionId, draftLength: draftNow.length, detail: message.slice(0, 300) })
          }).finally(() => {
            if (idle !== null) clearTimeout(idle)
            if (frame !== null) {
              if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(frame)
              else clearTimeout(frame)
              frame = null
            }
          })
          return
      }, [ghost])   // only refs and stable helpers are touched: a first-render capture is safe
  
      // The JSON path: one call, one settled answer. Split out of request().
      const nextJson = React.useCallback((live, draftNow, mode, kind) => {
        const request = ghost.newRequest(live.sessionId, draftNow, live.attachmentKey)
        const epoch = syncEpoch(live.sessionId)
        const active = ghost.begin(request, kind)
        const deadline = setTimeout(() => {
          active.abort()
          ghost.fail(request, active, kind, 'timed out')
        }, live.timeoutMs || CLIENT_TIMEOUT_MS)
        active.signal.addEventListener('abort', () => clearTimeout(deadline), { once: true })
        Promise.resolve()
          .then(() => callRoute(ROUTE, { sessionId: live.sessionId, draft: draftNow, mode, epoch, attachments: live.attachments ?? [], attachmentTotal: live.attachmentTotal ?? 0, capture: live.capture === true, beacons: beaconTally() }, active.signal))
          .then((body) => {
            if (active.signal.aborted || !stillCurrent(live, epoch)) return
            resetBackoff()
            const items = mode === 'next'
              ? (Array.isArray(body?.candidates) ? body.candidates : [])
              : rebaseItems(typeof body?.text === 'string' && body.text !== '' ? [body.text] : [], draftNow)
            // "Nothing to suggest" is an answer too: a stored line from an older
            // turn must not outlive it, or the next mount would hand it back.
            if (mode === 'next' && items.length === 0) {
              // Remember that this question has no answer: the next mount must not
              // resurrect an older line from storage.
              markNoSuggestion(live.sessionId, kind, draftNow, live.attachmentKey)
            }
            ghost.noteSuggestionId(body?.id, live.draft, body?.text)
            ghost.settle(request, active, kind, items)
            saveSuggestion(live.sessionId, kind, draftNow, items, `${historyRef.current.items.length}`, kind === 'next' ? 'full' : '', live.attachmentKey)
          }, (error) => {
            if (active.signal.aborted) return
            if (error?.status === 409) {
              ghost.clear(live.sessionId ?? undefined)
              markNotLive()
              report('not-live', { sessionId: live.sessionId, detail: mode })
              return
            }
            const message = error instanceof Error ? error.message : String(error)
            ghost.fail(request, active, kind, message)
            report('compose-failed', { sessionId: live.sessionId, draftLength: draftNow.length, detail: `${mode}: ${message}`.slice(0, 300) })
            try { console.warn('[composer-quill] request failed:', mode, message) } catch { /* no console */ }
          })
          .finally(() => clearTimeout(deadline))
      }, [ghost])   // only refs and stable helpers are touched: a first-render capture is safe
  
      /** The draft a scheduled request is about to ask for, and until when. */
      const claim = React.useRef({ key: '', until: 0 })

      const request = React.useCallback((mode, forDraft, force = false, delayOverride = null, explicit = false) => {
        if (latest.current.manual && !explicit) return
        if (latest.current.locked === true) return
        const scheduled = latest.current
        stopTimer()
        // Claim the draft now, not when the call actually starts: the safety net polls
        // on its own clock and must see the pending request even before it fires.
        const claimDraft = mode === 'next' ? '' : (forDraft || latest.current.draft)
        const claimDelay = requestDelay(mode, claimDraft, latest.current.debounceMs, delayOverride, explicit)
        claim.current = { key: `${mode}|${claimDraft}`, until: Date.now() + claimDelay + 400 }
        timer.current = setTimeout(() => {
          timer.current = null
          claim.current = { key: '', until: 0 }
          // The IME may have started after scheduling, with the same DOM text.
          const live = latest.current
          if (live.locked === true) return
          if (isComposing(composing, live.sessionId)) return
          if (live.sessionId !== scheduled.sessionId || live.scope !== scheduled.scope ||
              live.attachmentKey !== scheduled.attachmentKey || (!explicit && live.manual)) return
          // The host can report a new draft one render behind its editor.
          // Recheck at dispatch, including retries and the undo timer.
          const config = currentConfig()
          if (configScope(config) !== live.scope || (!explicit && config.mode === 'manual')) return
          const editor = composerForDock(live.sessionId)
          const actual = editor ? domDraft(editor) : live.draft
          if (mode === 'compose' ? actual !== claimDraft : actual.trim() !== '') return
          // One snapshot, read once: the gates below share it, exactly as the
          // hand-written chain did (two reads could disagree mid-flight).
          const stored = ghost.getSnapshot()
          const now = Date.now()
          if (explicit && notLive.current.until === Infinity) resetBackoff()
          const verdict = gateFor({
            mode,
            forDraft,
            force,
            explicit,
            now,
            live: {
              enabled: live.enabled,
              nextEnabled: live.nextEnabled,
              composeEnabled: live.composeEnabled,
              sessionId: live.sessionId,
              running: live.running,
              draftEmpty: live.draftEmpty,
              draft: live.draft,
            },
            blockedUntil: notLive.current.until,
            served: servedFromStore.current,
            lastCall: lastCall.current,
            stored: {
              sessionId: stored.sessionId,
              kind: stored.kind,
              request: stored.request,
              phase: stored.phase,
            },
            dismissed: dockBooking.current.dismissed,
            attachmentKey: live.attachmentKey ?? '',
          })
          const draftNow = verdict.draftNow
          for (const effect of verdict.effects) {
            if (effect.type === 'report') {
              report(effect.name, { sessionId: live.sessionId, draftLength: draftNow.length, detail: effect.detail })
              continue
            }
            if (effect.type === 'mark-last-call') {
              lastCall.current = { key: verdict.key, at: now }
              continue
            }
            if (effect.type === 'reschedule') {
              timer.current = setTimeout(() => {
                timer.current = null
                request(mode, forDraft, force)
              }, effect.wait)
            }
          }
          if (verdict.verdict !== 'send') return
          const kind = mode === 'next' ? 'next' : 'compose'
  
          // Compose streams: deltas land as they arrive and are repainted once
          // per frame, so the ghost starts growing immediately.
          if (mode === 'compose') {
            composeStream(live, draftNow)
            return
          }
  
          nextJson(live, draftNow, mode, kind)
        }, claimDelay)
      }, [stopTimer, ghost, composeStream, nextJson])
      requestRef.current = request
  
      const retryTimer = React.useRef(null)
      React.useEffect(() => {
        if (!composeEnabled || running || locked || sessionId === null || settings.mode === 'manual') return undefined
        if (state.phase !== 'error' || state.kind !== 'compose') return undefined
        const failedFor = state.request !== null && state.request !== undefined ? state.request.draft : ''
        if (failedFor !== draft || retriedFor.current === draft) return undefined
        retriedFor.current = draft
        // The timer lives in a ref: a deps change (the store moving, the draft
        // growing) must not silently swallow the one retry this draft gets.
        if (retryTimer.current !== null) clearTimeout(retryTimer.current)
        retryTimer.current = setTimeout(() => {
          retryTimer.current = null
          request('compose', draft)
        }, 1200)
        return () => {
          if (retryTimer.current !== null) {
            clearTimeout(retryTimer.current)
            retryTimer.current = null
          }
        }
      }, [state.phase, state.kind, state.request, draft, enabled, composeEnabled, running, locked, sessionId, request, settings.mode, scope])
      React.useEffect(() => () => {
        stopTimer()
        if (retryTimer.current !== null) clearTimeout(retryTimer.current)
        if (notLive.current.timer !== null) clearTimeout(notLive.current.timer)
        ghost.cancel()
        ghost.clear()
        ghostLayer.clear()
      }, [stopTimer, ghost, ghostLayer])
  // Safety net: read the draft straight from the DOM on a slow interval. The dock can
  // be remounted or skip a prop update while the host streams a turn.
        React.useEffect(() => {
          if (typeof window.setInterval !== 'function') return undefined
          const interval = window.setInterval(() => {
            const live = latest.current
            if (!live.composeEnabled || live.running || live.locked || live.sessionId === null || live.manual) return
            if (isComposing(composing, live.sessionId)) return
            // This dock's own composer, never "the focused one": the safety net used
            // to pick up another pane's unsent draft and ask about it as this
            // Session's draft.
            const ownComposer = composerForDock(live.sessionId)
            if (ownComposer === null) return
            const text = domDraft(ownComposer)
            if (text.trim().length < MIN_DRAFT_CHARS) return
            if (dockBooking.current.switched !== null) {
              if (text === dockBooking.current.switched) return
              sendDock({ type: 'switch-settled' })
            }
            // A debounced request for this draft is already scheduled: that is a fact,
            // not a heuristic, so the poll must not queue a second one.
            if (claimBlocksRetrigger(claim.current, text, Date.now())) {
              report('retrigger-skipped', { sessionId: live.sessionId, draftLength: text.length, detail: 'claim' })
              return
            }
            if (requestSignature(text, live.attachmentKey) === lastRequested.current) return
            if (dockBooking.current.dismissed === text) return
            const pending = ghost.getSnapshot()
            const pendingDraft = pending.request !== null && pending.request !== undefined ? pending.request.draft : ''
            if (pending.phase !== 'idle' && pendingDraft === text) return
            // The draft still sits inside the proposal on screen: the draft effect has
            // already scheduled a debounced request for it, so the safety net must not
            // fire an immediate second one (S18 measured that as a wasted call).
            if (pending.phase === 'ready' && pending.items.length > 0) {
              const shown = pending.items[pending.index] ?? ''
              if (shown.startsWith(text)) return
            }
            report('retrigger', { sessionId: live.sessionId, draftLength: text.length, detail: 'interval' })
            // request() records the draft once a call actually starts: recording it
            // here marked suppressed drafts as answered and stalled the ghost.
            request('compose', text)
          }, RETRIGGER_INTERVAL_MS)
          return () => window.clearInterval(interval)
        }, [ghost, request])

      return { request }
    }

    /** Turn boundaries and Session switches. */
    function useSessionBoundary(passed) {
      const {
        sessionId, running, nextEnabled, draftEmpty, settings, request, dismissAll, latest,
        ghost, ghostLayer, sendDock, hydrateStored, bumpHistoryEpoch, refs, stopTimer, composing, imePending,
      } = passed
      const { previous, retriedFor, learnedShown, confirmedShown } = refs
      // A dock remounted during preedit must defer its initial prediction.
      // Only remember the position, never transfer text across sessions.
      const resume = React.useRef(null)
      React.useLayoutEffect(() => {
        const editor = composerForDock(sessionId)
        if (!composing.has(editor)) return
        const shown = ghost.getSnapshot()
        if (shown.sessionId === sessionId && shown.kind === 'next' && shown.phase === 'ready') {
          const { scope, attachmentKey } = latest.current
          composing.selections.set(editor, { sessionId, scope, attachmentKey, index: shown.index })
        }
        if (previous.current === null) resume.current = composing.selections.get(editor) ?? null
      }, [imePending, sessionId, composing, ghost])
        React.useEffect(() => {
          const prior = previous.current
          if (prior === null && !running && (imePending || isComposing(composing, sessionId))) return
          previous.current = { sessionId, running }
          if (prior === null) {
            // This host builds a new dock for every Session, so a fresh instance is a
            // Session switch: the previous one's ignored streak must not silence
            // rewrites here (measured: one Esc in Session A kept rewrites off in B).
            ghost.resetStreak()
            const saved = resume.current
            resume.current = null
            if (!running && sessionId !== null && nextEnabled && draftEmpty && settings.mode !== 'manual') {
              if (!hydrateStored('next', '')) {
                request('next', '', true)
              } else if (saved && saved.sessionId === sessionId && saved.scope === latest.current.scope
                  && saved.attachmentKey === latest.current.attachmentKey && saved.index > 0
                  && saved.index < ghost.getSnapshot().items.length) {
                ghost.cycle(saved.index)
              }
            }
            return
          }
          // No Session-switch branch lives here: this host builds a new dock for every
          // Session (three `dock` beacons, three ids, no `module` in between), so a
          // switch is a fresh instance and never reaches this code. The cleanups that
          // used to sit here are either per-instance refs (gone with the instance) or
          // covered by the mount path above and the session-scoped clears.
          if (prior.running && !running) {
            bumpEpoch(sessionId)
            // A finished turn adds messages this Session's history did not have.
            bumpHistoryEpoch()
            // New turn, new transcript: stored suggestions for it are stale.
            clearSessionSuggestions(sessionId)
            // A retry that was armed for a failed draft is obsolete now.
            retriedFor.current = null
            if (nextEnabled && draftEmpty && settings.mode !== 'manual') {
              if (!hydrateStored('next', '')) request('next', '', true)
            }
          }
          if (running) {
            const shown = learnedShown.current
            const confirmed = confirmedShown.current
            // The emptied-draft order is handled by the store's own window (see
            // `onTurnStarted`): the effect does not run on the commit that clears the
            // draft, so a React-side deadline would never fire.
            if (shown !== null && shown.consumed !== true && Date.now() - shown.at < 120_000) {
              // Mark it here, report it in one place only: the store's window owns the
              // `ignored(turn-started)` row, so a send cannot be counted twice.
              shown.consumed = true
              if (learningCandidateMatches(shown, confirmed)) recordOutcome(shown.features, false)
            }
            confirmedShown.current = null
            // A turn started: stop any in-flight request and hide the ghost, but
            // keep the proposal. The row is hidden by `running` anyway, and keeping
            // it means a suggestion is already on screen the instant the turn ends
            // instead of after another model round trip.
            ghost.cancel()
            ghostLayer.clear()
          }
        }, [sessionId, running, nextEnabled, draftEmpty, request, dismissAll, imePending])
    }

    /** Typing drives the compose request: debounced on the settled draft. */
    function useTypingRequest(passed) {
      const {
        draft, composeEnabled, sessionId, running, locked, settings, state, dockBooking, sendDock, attachmentKey, latest,
        ghost, hydrateStored, report, request, composing, imePending, scope, stopTimer, refs,
      } = passed
      const { lastRequested } = refs
      // The draft alone is not the question: the same sentence with a picture
      // attached asks something else. Every "already asked" test below uses this.
      const signature = requestSignature(draft, attachmentKey)
      // What the composer held when this hook last looked. The Session effect asks
      // on mount; only a later change is a new question.
      const cadence = React.useRef(null)
      const seenAttachmentKey = React.useRef(attachmentKey)
      React.useEffect(() => {
        const prior = seenAttachmentKey.current
        seenAttachmentKey.current = attachmentKey
        if (!nextAskForAttachments({ priorKey: prior, attachmentKey, live: latest.current })) return
        // Candidates on screen were written for the old contents of the composer.
        ghost.clear(latest.current.sessionId ?? undefined)
        request('next', '', true)
      }, [attachmentKey, ghost, request])
      // The attachments the request in flight was sent with. A different set means
      // its answer was written without them, so it can no longer apply.
      const askedKey = signatureAttachmentKey(lastRequested.current)
      const sameAttachments = askedKey === (attachmentKey ?? '')
        React.useEffect(() => {
          // Preedit text is neither a settled draft nor a rejection of a suggestion.
          if (imePending || isComposing(composing, sessionId)) return
          cadence.current = composeEnabled && !running && !locked && settings.mode !== 'manual'
            ? typingCadence(cadence.current, { draft, sessionId, attachmentKey, debounceMs: settings.debounceMs, at: Date.now() })
            : null
          if (draft.trim() !== '') sendDock({ type: 'typed' })
          // A suggestion the user typed past never became accepted or dismissed; with
          // no record of it the funnel shows silence, indistinguishable from a closed
          // window. Report it once, and only once the text has left that draft.
          if (ghost.typedOver(draft)) {
            report('ignored', {
              sessionId: latest.current.sessionId ?? undefined,
              id: ghost.suggestionId(),
              reason: 'typed-over',
            })
          }
          if (!composeEnabled || sessionId === null || running || locked || settings.mode === 'manual') return
          if (draft.trim().length < MIN_DRAFT_CHARS) {
            if (dockBooking.current.hadDraft) stopTimer()
            // Only this Session's compose answer may be dropped here: right after a switch
            // the store still describes the Session we left, and clearing on that view
            // wiped the suggestion that had just been hydrated for this one.
            if (ownsCompose(state, sessionId)) ghost.clear(sessionId)
            // Clearing the composer (after accepting, or by hand) must re-arm the
            // next-message prediction instead of leaving the composer silent.
            if (draft === '' && dockBooking.current.hadDraft) {
              sendDock({ type: 'cleared' })
              sendDock({ type: 'undismissed' })
              lastRequested.current = null
              // Drop the accepted proposal before asking for a fresh prediction.
              ghost.clear(sessionId)
              // This effect runs before the Session-switch effect, so on a switch the
              // "draft became empty" case fires first: consult the store before
              // spending a call, or switching Sessions re-samples everything.
              if (!hydrateStored('next', '')) request('next', '', true)
            }
            return
          }
          if (dockBooking.current.dismissed === draft) return
          // Right after an accept the draft is exactly what was just applied: it was
          // already answered, so do not pay for another model call on it. Any other
          // text is a new draft and must be requested.
          if (lastRequested.current === signature) return
          if (dockBooking.current.switched !== null) {
            if (draft === dockBooking.current.switched) return
            sendDock({ type: 'switch-settled' })
          }
          // A response for an older draft is already useless: drop it now instead
          // of letting it land after the new request starts.
          // Cancelling is only right when the reply can no longer apply. A draft that
          // merely grew (the usual case while typing) keeps the in-flight request
          // alive: its tail still continues this text, and cancelling meant the user
          // saw no suggestion at all until they stopped typing.
          const inFlightFor = state.requested
          const stillApplies = sameAttachments
            && typeof inFlightFor === 'string' && inFlightFor !== '' && draft.startsWith(inFlightFor)
          if (state.phase === 'loading' && inFlightFor !== null && inFlightFor !== draft && !stillApplies) ghost.cancel()
          // Attachments changed after something was already asked: that answer was
          // written without them, so drop it rather than show a guess. A settled
          // reply has to leave the screen too — cancel() only stops a stream.
          if (!sameAttachments && lastRequested.current !== null) {
            ghost.cancel()
            if (ownsCompose(state, sessionId)) ghost.clear(sessionId)
          }
            // Not claimed here: request() records the draft only when a call really
            // starts. Marking a suppressed draft as answered stalled the ghost — the
            // retrigger then skipped it forever.
          // The draft still lies inside the proposal already on screen: keep using
          // its tail and wait much longer before paying for a new call.
          const stored = ghost.getSnapshot()
          const storedText = stored.sessionId === sessionId && stored.kind === 'compose' && stored.items.length > 0
            ? stored.items[stored.index] ?? ''
            : ''
          // Candidates cover the draft that produced them; a store that has moved
          // on to a longer draft still holds the older ones.
          const itemsFrom = stored.itemsRequest !== null && stored.itemsRequest !== undefined
            ? stored.itemsRequest
            : (stored.request !== null && stored.request !== undefined ? stored.request : null)
          const storedDraft = itemsFrom !== null ? itemsFrom.draft : ''
          const covered = sameAttachments
            && storedText !== ''
            && storedDraft !== draft
            && draft.replace(/\s+$/, '').startsWith(storedDraft.replace(/\s+$/, ''))
            && followRemainder(storedText, draft) !== ''
          if (covered && dockBooking.current.covered !== draft) {
            sendDock({ type: 'covered', draft })
            report('covered', { sessionId, draftLength: draft.length, detail: 'prefix-extension' })
          }
          if (!covered) sendDock({ type: 'not-covered' })
          // Reuse the stored answer only for this draft and attachment set.
          if (hydrateStored('compose', draft)) return
          const pause = cadence.current?.delay
          const adaptive = pause != null && requestDelay('compose', draft, settings.debounceMs) < pause ? pause : null
          request('compose', draft, false, covered ? COVERED_DEBOUNCE_MS : adaptive)
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [draft, attachmentKey, composeEnabled, sessionId, running, locked, settings.mode, scope, imePending])
    }

    /** One diagnostic line at mount: which props arrived, and whether the Session exists. */
    function useMountBeacon(passed) {
      const { beaconSent, sessionId, session, report, running, draft, props, inputActions, input } = passed
          if (beaconSent.current) return
          beaconSent.current = true
          if (sessionId === null) {
            try { console.warn('[composer-quill] composer dock has no Session identity; keys =', Object.keys(session ?? {}).join(',')) } catch { /* no console */ }
          }
          report('dock', {
            sessionId,
            hasSession: session !== undefined && session !== null,
            running,
            draftLength: draft.length,
            keys: Object.keys(session ?? {}).join(','),
            detail: JSON.stringify({
              ghost: props.ghost !== undefined,
              config: props.config !== undefined,
              inputActions: inputActions !== undefined && inputActions !== null,
              input: input !== undefined && input !== null,
            }),
          })
          // eslint-disable-next-line react-hooks/exhaustive-deps
    }
// --- dock.js — concatenated into client.js by dev/tools/build-client.mjs ---
    const dockFrameStyles = `
      [data-composer-quill-joined] { border-top-left-radius: 0 !important; border-top-right-radius: 0 !important; }
    `

    function GhostDock(props) {
      const { session, input, inputActions, t, attachments, menus } = props
      const [ghost] = React.useState(() => props.ghost ?? createGhostStore())
      const config = props.config ?? defaultConfig()
      const settings = React.useSyncExternalStore(config.subscribe, config.getSnapshot)
      const nextEnabled = settings.nextEnabled === true
      const composeEnabled = settings.composeEnabled === true
      const enabled = nextEnabled || composeEnabled
      const state = React.useSyncExternalStore(ghost.subscribe, ghost.getSnapshot)

      const sessionId = typeof session?.sessionId === 'string'
        ? session.sessionId
        : (typeof session?.id === 'string' ? session.id : null)
      const running = session?.running === true
      const phase = typeof input?.phase === 'string' ? input.phase : 'plain'
      const locked = submissionLocked(phase)
      // The composer can hold invisible characters (Lexical inserts zero-width
      // spaces around widgets): they must not make an empty composer look
      // non-empty, or the next-message prediction is suppressed forever.
      const draft = (typeof input?.draft === 'string' ? input.draft : '').replace(/\u200b/g, '')
      const draftEmpty = draft.trim() === ''

      /**
       * Reuse a suggestion produced earlier (before a reload) instead of asking
       * the model the same question again.
       */
      const hydratedFor = React.useRef('')
      // A suggestion restored from storage never reached the host, so it has no id of
      // its own. Mint a local one so a later accept or dismissal can still be paired:
      // the `restored-` prefix keeps it out of the host's `<hash>-<seq>` namespace.
      const restoredSeq = React.useRef(0)
      const hydrateStored = (kind, forDraft) => {
        if (!enabled || sessionId === null || locked) return false
        const attachmentKey = latest.current.attachmentKey ?? ''
        // The Host has the last word: once it says this Session has nothing to
        // open with, storage must not hand an older line back.
        if (kind === 'next' && forDraft === '' && saidNothing(sessionId, kind, forDraft, attachmentKey)) return false
        const marker = `${kind}|${forDraft}|${attachmentKey}`
        if (hydratedFor.current === marker) return false
        const items = loadSuggestion(sessionId, kind, forDraft, attachmentKey)
        if (items === null || items.length === 0) return false
        const shown = ghost.hydrate(ghost.newRequest(sessionId, forDraft, attachmentKey), kind, items)
        // Only a suggestion that reached the screen may claim the marker: a
        // rejected hydrate (live result, in-flight request) must stay retryable.
        if (shown) {
          restoredSeq.current += 1
          ghost.noteSuggestionId(restoredSuggestionId(forDraft, restoredSeq.current), forDraft, items[0] ?? '')
          hydratedFor.current = marker
            // The store answered this exact question: a request for it would be pure
            // waste, so the request path consults this before spending a call.
            // The key carries the Session and the attachments: the same draft in
            // another Session, or with a picture added, is a different question.
            servedFromStore.current = {
              key: `${sessionId}|${kind}|${forDraft}|${latest.current.attachmentKey ?? ''}`,
              at: Date.now(),
            }
          report('hydrated', { sessionId, draftLength: forDraft.length, detail: kind })
        }
        return shown
      }
      const previous = React.useRef(null)
      const timer = React.useRef(null)
      const composing = props.composing
      const imeActive = React.useSyncExternalStore(composing.subscribe, () => isComposing(composing, sessionId))
      // A delayed host update may still contain preedit text after the browser
      // has cancelled it. Do not count it as typing followed by a real clear.
      const imeEditor = React.useRef(null)
      const settling = !imeActive && imeEditor.current !== null
        && imeEditor.current === composerForDock(sessionId) && domDraft(imeEditor.current) !== draft
      React.useLayoutEffect(() => {
        if (!settling) imeEditor.current = imeActive ? composerForDock(sessionId) : null
      }, [imeActive, settling, sessionId])
      const beaconSent = React.useRef(false)
      const lastRequested = React.useRef(null)
      // The draft an accept produced, waiting for the undo chip to close before it is
      // asked about (issue #12). Cleared as soon as the composer holds something else.
      const pendingRecompute = React.useRef(null)
      const retriedFor = React.useRef(null)
      const { booking: dockBooking, send: sendDock } = useDockBooking()
      const latest = React.useRef({})
      // Described once per render, from the composer's own attachment list: the
      // request path must not read a store that may have moved on since.
      const attached = typeof attachments?.describe === 'function' ? attachments.describe(input) : []
      // Attachments are part of the question, not decoration: swapping a picture
      // must reach the same request path a keystroke does.
      const attachmentTotal = typeof attachments?.total === 'function' ? attachments.total() : attached.length
      const attachmentKey = typeof attachments?.key === 'function' ? attachments.key(attached, attachmentTotal) : ''
      // The upload store can change without the Host replacing attachmentIds.
      const [, refreshUploads] = React.useReducer((n) => n + 1, 0)
      const hasAttachments = attachmentTotal > 0
      React.useEffect(() => {
        if (!hasAttachments || !attachments?.subscribe) return
        const stop = attachments.subscribe(refreshUploads)
        // Catch a transition between render and subscription.
        if (attachments.key(attachments.describe(input), attachmentTotal) !== attachmentKey) refreshUploads()
        return stop
      }, [attachments, hasAttachments, attachmentKey])
      const scope = configScope(settings)
      latest.current = { scope, sessionId, running, phase, locked, enabled, nextEnabled, composeEnabled, draft, draftEmpty, attachments: attached, attachmentTotal, attachmentKey, capture: settings.capture === true, debounceMs: settings.debounceMs, timeoutMs: settings.timeoutMs, manual: settings.mode === 'manual' }
      const layer = React.useRef(null)
      if (layer.current === null) layer.current = createGhostLayer(sessionId ?? '', props.placeholder)
      const ghostLayer = layer.current
      const dockRef = React.useRef(null)
      // The host slot can replace the row DOM node without remounting this component.
      // Keep that live node in state so alignment reattaches instead of observing a detached row.
      const [dockRow, setDockRow] = React.useState(null)
      const bindDock = React.useCallback((node) => {
        dockRef.current = node
        setDockRow(previous => previous === node ? previous : node)
      }, [])
      const suggestionRef = React.useRef(null)
      const shownIds = React.useRef(new Set())
      const shownCandidate = React.useRef(null)
      const confirmedShown = React.useRef(null)
      const reportShown = React.useCallback(() => {
        const live = latest.current
        if (live.locked === true || document.visibilityState === 'hidden') return false
        const id = ghost.suggestionId()
        const candidate = shownCandidate.current
        const elements = [suggestionRef.current, ghostLayer.suggestionElement()]
        const exposed = (element) => {
          if (element?.isConnected !== true) return false
          if (element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) return false
          const bounds = element.getBoundingClientRect()
          return bounds.width > 0 && bounds.height > 0 && bounds.left < window.innerWidth
            && bounds.top < window.innerHeight && bounds.right > 0 && bounds.bottom > 0
        }
        // Learning eligibility always rechecks the actual content, even after this
        // model id was already reported once. The header can be the only visible
        // preview (rewrite/narrow host); the layer is the inline tail or placeholder.
        let eligible = false
        const owner = composerForDock(sessionId)
        if (candidate !== null && !composing.has(owner) && !blockingDialog(owner)) {
          eligible = elements.some((element) => {
            if (!exposed(element) || element.getAttribute('data-suggestion-id') !== candidate.id) return false
            const node = element === suggestionRef.current
              ? element.querySelector('[data-composer-quill="proposal-preview"]')
              : element
            return node?.textContent === candidate.text
          })
          if (eligible) {
            // Confirmation may repeat on scroll, resize or visibility events. Keep the
            // first exposure instant for this exact content; only a new candidate/version
            // starts a new window, and the record shares this one timestamp.
            const previous = confirmedShown.current
            if (!learningCandidateMatches(previous, candidate)) {
              confirmedShown.current = { ...candidate, at: Date.now() }
            }
            const confirmed = confirmedShown.current
            const record = learnedShown.current
            if (record?.consumed !== true && learningCandidateMatches(record, candidate)) record.at = confirmed.at
          }
        }
        // Telemetry keeps its original id-only dedup and never gains history or
        // unconfirmed rows when learning cannot qualify a candidate.
        if (id !== '' && !shownIds.current.has(id)) {
          const visible = elements.some((element) => exposed(element) && element.getAttribute('data-suggestion-id') === id)
          if (visible) {
            if (shownIds.current.size >= 512) shownIds.current.delete(shownIds.current.values().next().value)
            shownIds.current.add(id)
            report('shown', { id, sessionId: live.sessionId })
          }
        }
        return eligible
      }, [ghost, ghostLayer, report, sessionId, composing])
      React.useEffect(() => {
        document.addEventListener('visibilitychange', reportShown)
        window.addEventListener('scroll', reportShown, true)
        window.addEventListener('resize', reportShown)
        return () => {
          document.removeEventListener('visibilitychange', reportShown)
          window.removeEventListener('scroll', reportShown, true)
          window.removeEventListener('resize', reportShown)
        }
      }, [reportShown])
      const { history, historyRef, bumpHistoryEpoch } = useComposerHistory(sessionId)
      // The ignore limit is a preference; the streak is the store's own count.
      const ignoreLimit = settings.ignoreLimit ?? 1
      React.useEffect(() => {
        ghost.setIgnoreLimit?.(ignoreLimit)
      }, [ghost, ignoreLimit])

      useMountBeacon({ beaconSent, sessionId, session, report, running, draft, props, inputActions, input })

      const stopTimer = React.useCallback(() => {
        if (timer.current !== null) {
          clearTimeout(timer.current)
          timer.current = null
        }
      }, [])

      // The Host owns the draft from Submit until the attempt settles. Drop the
      // proposal and abort late work without counting a user dismissal; any
      // still-pending fetch is invalidated by `locked` in stillCurrent().
      React.useEffect(() => {
        if (!locked) return
        stopTimer()
        ghost.cancel(sessionId ?? undefined)
        ghost.clear(sessionId ?? undefined)
        ghostLayer.clear()
        lastRequested.current = null
        retriedFor.current = null
      }, [locked, sessionId, ghost, ghostLayer, stopTimer])

      /**
       * "Followed" is the third outcome: the suggestion was on screen, nobody pressed
       * Tab, and the user typed the rest of it themselves. It is decided locally and
       * reported once — the text itself never leaves the browser.
       */
      React.useEffect(() => {
        // Not gated on `capture`: this row carries an id and nothing else, and the
        // bucket is otherwise invisible — with capture off (the default) the log
        // never showed a single `followed`, which read like the case never happens.
        if (typeof report !== 'function') return
        const shown = learnedShown.current
        if (shown !== null && shown.consumed === true) return
        if (imeActive || settling || ghost.followed?.(draft) !== true) return
        const id = ghost.followedSuggestionId()
        if (shown !== null && id === ghost.suggestionId()) shown.consumed = true
        report('followed', { sessionId: latest.current.sessionId ?? sessionId, id })
      }, [draft, imeActive, settling])

      /**
       * The one outcome the log could not see: a showing that went away because the
       * draft was emptied for a send. The store keeps the window, because the effect
       * that watches `running` does not run on the commit that empties the draft.
       */
      React.useEffect(() => {
        if (typeof ghost.onTurnStarted !== 'function') return undefined
        return ghost.onTurnStarted((seen) => {
          if (typeof report !== 'function') return
          report('ignored', { sessionId: latest.current.sessionId || undefined, id: seen.id, reason: 'turn-started' })
        })
      }, [ghost, report])

      /**
       * Stop the suggestion on screen and throw away whatever is in flight.
       * `anySession` is for a Session switch: the request was made for the Session this
       * dock used to be, and its frames must not land on the new one.
       */
      const dismissAll = React.useCallback((options) => {
        const shown = learnedShown.current
        const confirmed = confirmedShown.current
        confirmedShown.current = null
        if (shown !== null && shown.consumed !== true) {
          shown.consumed = true
          // `silent` is for a dismissal we took while the user was looking somewhere
          // else (the dismiss chord works from any focus): their intent was not about
          // this suggestion, so it must not become a "not accepted" in the learning
          // counters. It still counts as consumed — a later dismissal must not score it.
          if (options?.silent !== true) {
            if (learningCandidateMatches(shown, confirmed)) recordOutcome(shown.features, false)
            const claimed = ghost.outcomeClaimed()
            ghost.noteIgnored()
            if (!claimed && typeof report === 'function') {
              report('ignored', { sessionId: latest.current.sessionId ?? sessionId, id: ghost.suggestionId(), reason: options?.reason ?? 'dismissed' })
            }
          }
        }
        stopTimer()
        ghost.cancel(options?.anySession === true ? undefined : (sessionId ?? undefined))
        ghost.clear(sessionId ?? undefined)
        ghostLayer.clear()
        // Only this Session's residue: sweeping the document used to clear a suggestion
        // another pane was still looking at.
        if (typeof ghostLayer.sweepOwn === 'function') ghostLayer.sweepOwn(sessionId ?? undefined)
      }, [stopTimer, ghost, ghostLayer, sessionId])

      /**
       * A Session that the Host has not loaded yet answers 409 ("not live"). That
       * is the normal state right after opening DSH or an old conversation, not a
       * failure: back off quietly and let the safety net retry, instead of firing
       * a request on every keystroke.
       */
      // Shared with the hook: it reads and writes these, the component resets them
      // on a Session switch, so exactly one copy exists.
      const notLive = React.useRef({ until: 0, attempts: 0, timer: null })
      const lastCall = React.useRef({ key: '', at: 0 })
      const servedFromStore = React.useRef({ key: '', at: 0 })
      const learnedShown = React.useRef(null)
      const dockRefs = { timer, lastRequested, retriedFor, composing, notLive, servedFromStore, lastCall, historyRef }
      const { request } = useGhostRequests({
        ghost, ghostLayer, latest, state, draft, enabled, composeEnabled, running, locked, sessionId, settings, scope,
        dockBooking, sendDock, report, stopTimer, domDraft, refs: dockRefs,
      })

      // Settings changes invalidate both live results and pending work. Clear
      // before the typing effect can hydrate or send for the new model.
      const previousPolicy = React.useRef({ scope, mode: settings.mode, composeEnabled, nextEnabled })
      React.useLayoutEffect(() => {
        const prior = previousPolicy.current
        previousPolicy.current = { scope, mode: settings.mode, composeEnabled, nextEnabled }
        const policyChanged = prior.scope !== scope || prior.mode !== settings.mode
        const disabled = draftEmpty ? !nextEnabled && prior.nextEnabled : !composeEnabled && prior.composeEnabled
        if (!policyChanged && !disabled) return
        stopTimer()
        ghost.clear()
        ghostLayer.clear()
        lastRequested.current = null
        retriedFor.current = null
        lastCall.current = { key: '', at: 0 }
        servedFromStore.current = { key: '', at: 0 }
        hydratedFor.current = ''
        if (policyChanged && !running && draftEmpty && nextEnabled && settings.mode !== 'manual') {
          request('next', '', true)
        }
      }, [scope, settings.mode, composeEnabled, nextEnabled, draftEmpty, running, ghost, ghostLayer, request, stopTimer])

      // Turn boundary and Session switch drive the next-message prediction.
      useSessionBoundary({
        sessionId, running, nextEnabled, draftEmpty, settings, request, dismissAll, latest,
        ghost, ghostLayer, sendDock, hydrateStored, bumpHistoryEpoch, stopTimer,
        composing, imePending: imeActive || settling, refs: { previous, retriedFor, learnedShown, confirmedShown },
      })

      // Typing drives the compose request (debounced on the settled draft).
      useTypingRequest({
        draft, enabled, sessionId, running, locked, settings, state, dockBooking, sendDock, attachmentKey, latest,
        ghost, hydrateStored, report, request, composing, imePending: imeActive || settling, composeEnabled, scope, stopTimer, refs: { lastRequested },
      })

      /**
       * Safety net: read the draft straight from the composer DOM on a slow
       * interval. The dock can be remounted or skip a prop update while the host
       * streams a turn, and a suggestion feature must not depend on that.
       */

      /**
       * One retry per draft after a failed request. A dropped model call should
       * not leave the composer waiting forever on a chip that never resolves.
       */

      const items = state.sessionId === sessionId ? state.items : []
      // Learning only reorders: the candidate set itself still comes from the Host.
      const ordered = state.kind === 'next' ? rankByLearning(items, 'next') : items
      const current = ordered[state.index] ?? ''
      const composed = state.kind === 'compose' ? current : ''
      // The Host trims trailing whitespace when it joins a tail, so a draft that
      // ends with a newline (caret on an empty line) must be compared trimmed —
      // otherwise the tail looks like a full rewrite and no inline ghost paints.
      const draftBase = draft.replace(/\s+$/, '')
      // A proposal that is already sitting in the editor is stale: this happens
      // right after Tab inserted it, while the tracked draft still lags a frame.
      const liveText = (() => {
        try {
          // This dock's composer, not the focused one: reading the focused field
          // made a suggestion built from another pane's draft look publishable here.
          const node = composerForDock(sessionId)
          if (node === null || node === undefined) return draftBase
          return domDraft(node)
        } catch {
          return draftBase
        }
      })()
      // The ghost trims at paint time, the row can only trim at render time, and the
      // draft this render was handed can still be a keystroke behind the editor. A
      // keystroke therefore has to re-render the row itself, or the two disagree for
      // as long as the prop takes to arrive.
      const seenEditor = React.useRef(liveText)
      const [, bumpEditorText] = React.useReducer((n) => n + 1, 0)
      React.useEffect(() => {
        seenEditor.current = liveText
      }, [liveText])
      React.useEffect(() => {
        // Only this dock's composer: another pane's keystrokes must not repaint here.
        const node = composerForDock(sessionId)
        if (node === null || node === undefined) return undefined
        const onInput = () => {
          const now = domDraft(node)
          if (now === seenEditor.current) return
          // Same task as the keystroke: repaint the ghost now, then let the row
          // re-render behind it, so the two never describe different tails.
          paintData.paintNow?.()
          bumpEditorText()
        }
        node.addEventListener('input', onInput)
        return () => node.removeEventListener('input', onInput)
      }, [])
      // Trim against what is actually in the editor, not against the draft state
      // that this render was handed. Between a keystroke and the state that
      // follows it the two disagree for a frame, and trimming against the older
      // one paints the character the user just typed a second time.
      const remainder = followRemainder(composed, liveText)
      // The draft these candidates answer is the one that produced them — not the
      // request currently in flight. While a longer draft is being answered the
      // store keeps the older candidates, and they belong to the older draft.
      const itemsFrom = state.itemsRequest !== null && state.itemsRequest !== undefined
        ? state.itemsRequest
        : (state.request !== null && state.request !== undefined ? state.request : null)
      const forDraft = itemsFrom !== null ? itemsFrom.draft : ''
      const fresh = forDraft === draft || forDraft === draftBase
      const alreadyInEditor = proposalIsStale(current, liveText)
      // The candidates belong to the Session that asked for them: after a switch the
      // store still holds the previous one's, and an empty composer makes every other
      // condition true (issue #10).
      const nextActive = !locked && !imeActive && nextVisible({
        nextEnabled, running, draftEmpty, kind: state.kind, sessionId,
        storeSessionId: state.sessionId, current, alreadyInEditor, editorText: liveText,
      })
      // A whole-draft rewrite cannot preserve inline files or quotes.
      const composeActive = !locked && !imeActive && composeVisible({
        composeEnabled,
        running,
        kind: state.kind,
        sessionId,
        storeSessionId: state.sessionId,
        composed,
        editorText: liveText,
        tail: remainder,
        fresh,
        draftBase,
      }) && (remainder !== '' || !hasInlineObjects(composerForDock(sessionId)))
      // Model proposal first; while it is missing, the user's own history fills
      // the gap instantly (no request, no debounce).
      const historyMatch = enabled && !locked && !imeActive && !running && !nextActive && !composeActive
        && history.sessionId === sessionId
        && dockBooking.current.dismissed !== draft && dockBooking.current.dismissed !== draftBase
        ? /** @type {{ tail: string } | null} */ (bestHistoryMatch(history.items, draftBase))
        : null
      const historyActive = historyMatch !== null
      const visible = nextActive || composeActive || historyActive

      const proposal = nextActive
        ? current
        : composeActive
          ? (remainder !== '' ? remainder : composed)
          : historyMatch !== null ? historyMatch.tail : ''
      const proposalIsTail = nextActive ? false : composeActive ? remainder !== '' : historyActive
      const hintKey = nextActive
        ? 'hint.accept'
        : historyActive ? 'hint.history' : proposalIsTail ? 'hint.complete' : 'hint.replace'

      /**
       * Apply the visible proposal — always in full: the whole tail, or the whole
       * draft for a rewrite. Tab and a chip click behave the same.
       */

      const accept = React.useCallback((via) => {
        const live = latest.current
        // A dialog can mount before focus moves or the ghost repaints. Return
        // null to leave the shortcut and its telemetry entirely to the host.
        const own = composerForDock(live.sessionId)
        if (blockingDialog(own)) return null
        if (!visible || composing.has(own)) return false
        // Accept inserts what the editor shows, trimmed at the moment of the keypress.
        // A keystroke reaches the editor one frame before React sees it, so trimming
        // against the draft this render was handed would put the character the user
        // just typed on screen a second time.
        const editor = composerEditor(live.sessionId, inputActions)
        if (editor === null) return false
        // Submission owns the read-only draft: leave Enter/Tab/clicks to the
        // Host and record neither an acceptance nor an empty shortcut.
        if (live.locked === true || !editor.isEditable()) return null
        // A text selection is left for the user's next input. Returning null
        // also tells Tab not to claim this key or record a failed shortcut.
        if (editor.selectionActive()) return null
        const editorNow = editor.readDraft()
        const confirmedForAccept = reportShown() === true
        const acceptedId = ghost.suggestionId()
        const afterInsert = (applied, path, insertedSpan = null, acceptedText = '') => {
          const shown = learnedShown.current
          const confirmed = confirmedShown.current
          confirmedShown.current = null
          if (shown !== null && shown.consumed !== true) {
            shown.consumed = true
            // Scoring is by text: a record that no longer matches what was accepted
            // would credit a candidate the user never took. Earning rewrites back is
            // not scoring — the user accepted something, so suppression ends either way.
            const live = latest.current
            const acceptedMode = nextActive ? 'next' : historyActive ? 'history' : 'compose'
            const sameRecord = (shown.sessionId === undefined || shown.sessionId === live.sessionId)
              && (shown.mode === undefined || shown.mode === acceptedMode)
              && (shown.features?.kind === undefined || shown.features.kind === `kind:${nextActive ? 'next' : 'compose'}`)
            if (confirmedForAccept && learningCandidateMatches(shown, confirmed) && sameRecord
                && learningMatches(shown, acceptedText)) recordOutcome(shown.features, true)
            const claimed = ghost.outcomeClaimed()
            ghost.noteAccepted()
            // The join key for capture: the Host wrote (sessionId, draftHash) when it
            // offered this suggestion, so an accepted row is the same pair coming
            // back. Only when capture is on — otherwise it is a log line nobody asked
            // for.
            if (!claimed && live.capture === true && typeof report === 'function' && typeof live.sessionId === 'string' && live.sessionId !== '') {
              report('accepted', { sessionId: live.sessionId, id: ghost.suggestionId(), draftHash: draftHash(live.draft), path, via })
            }
            // Acceptance is a product metric, not a capture record: it is reported on
            // every accept, capture or not, because a rate you can only see with capture
            // switched on is a rate nobody measures (issue #18 follow-up).
            if (typeof report === 'function' && typeof live.sessionId === 'string' && live.sessionId !== '') {
              report('adopted', { sessionId: live.sessionId, id: ghost.suggestionId(), path, via })
            }
          }
          sendDock({ type: 'undismissed' })
          // Claim the applied draft so the typing effect does not fire while the undo
          // chip is up: the chip has one slot, and a request would put "补写中…" there
          // (issue #12). The question is asked when the window closes — see the undo
          // timer, which clears this mark and asks for the draft that was applied.
          lastRequested.current = requestSignature(applied, latest.current.attachmentKey)
          pendingRecompute.current = applied
          ghost.clear(live.sessionId ?? undefined)
          ghostLayer.clear()
          // Keep what it took to get here: the chip offers undo for a few seconds, and the
          // native undo stack only covers the insertText path.
          setUndoOffer({ id: acceptedId, before: editorNow, after: applied, at: Date.now(), sessionId: live.sessionId, path, insertedSpan, attachmentKey: live.attachmentKey })
          editor.focus()
          return true
        }

        if (nextActive) {
          // Re-check the editor: the render this callback closes over was built before
          // the first keystroke reached the DOM, and a next sentence belongs in an
          // empty composer.
          if (editorNow.trim() !== '') return false
          return editor.insert(current) && afterInsert(current, 'insert', null, current)
        }
        if (!composeActive) {
          return historyActive && historyMatch !== null
            && editor.append(live.draft + historyMatch.tail, editorNow, afterInsert)
        }
        if (proposalIsTail) return editor.append(current, editorNow, afterInsert)
        // A rewrite belongs only to the exact draft it was computed for.
        if (editorNow.replace(/\u200b/g, '').trimEnd() !== forDraft.trimEnd()) return false
        return editor.replace(proposal) && afterInsert(proposal, 'setDraft', null, proposal)
      }, [visible, nextActive, composeActive, historyActive, historyMatch, proposal, proposalIsTail, current, forDraft, inputActions, ghost, ghostLayer, reportShown])

        const [undoOffer, setUndoOffer] = React.useState(null)

        // Both modes can settle without candidates. Only an actual check of the
        // current draft can say it needs no edits.
        const emptyRequest = state.phase === 'empty' && state.kind === 'compose'
          && state.sessionId === sessionId && composeEnabled && !running && !draftEmpty
          && state.request?.attachmentKey === attachmentKey
          && state.request.draft.replace(/\s+$/, '') === draftBase
          && liveText.replace(/\u200b/g, '').replace(/\s+$/, '') === draftBase
          ? state.request
          : null
        const [expiredEmptyRequest, setExpiredEmptyRequest] = React.useState(null)
        React.useEffect(() => {
          if (emptyRequest === null) return undefined
          const timer = setTimeout(() => setExpiredEmptyRequest(emptyRequest), 2500)
          return () => clearTimeout(timer)
        }, [emptyRequest])

        // The offer is short-lived: eight seconds, or until the draft moves on.
        React.useEffect(() => {
          if (undoOffer === null) return undefined
          if (undoOffer.sessionId !== sessionId) { setUndoOffer(null); return undefined }
          if (!undoStillValid(undoOffer, { domText: domDraft(composerForDock(sessionId)), draft, attachmentKey })) {
            setUndoOffer(null)
            return undefined
          }
          const timer = setTimeout(() => {
            setUndoOffer(null)
            // The undo window is over and the composer still holds what the accept
            // produced: ask about it now, so the chip comes back with a candidate
            // instead of staying empty until the next keystroke (issue #12).
            const waiting = pendingRecompute.current
            pendingRecompute.current = null
            if (waiting !== null && waiting === latest.current.draft && !latest.current.manual && latest.current.composeEnabled !== false) {
              lastRequested.current = null
              request('compose', waiting, false, 0)
            }
          }, 8000)
          return () => clearTimeout(timer)
        }, [undoOffer, sessionId, draft, attachmentKey])

        /**
         * Undo an accept. The native stack already holds the entry when the text went in
         * through insertText; setDraft writes are not on it, so restore the draft instead.
         */
        const undo = React.useCallback(() => {
          const offer = undoOffer
          const editor = composerEditor(sessionId, inputActions)
          if (offer === null || offer.sessionId !== sessionId || editor === null) return false
          if (latest.current.locked === true || !editor.isEditable()) return false
          // The chip may still be on screen for a render after the draft moved (a Host
          // that reports late, an attachment that changed). Refuse rather than write
          // `before` over text this offer never described.
          if (!undoStillValid(offer, { domText: editor.readDraft(), draft, attachmentKey })) {
            setUndoOffer(null)
            return false
          }
          if (!editor.restore(offer)) return false
          if (offer.id) report('undone', { sessionId, id: offer.id })
          setUndoOffer(null)
          lastRequested.current = null
          ghost.clear(sessionId ?? undefined)
          ghostLayer.clear()
          editor.focus()
          return true
        }, [undoOffer, sessionId, inputActions, ghost, ghostLayer, draft, attachmentKey])

        /**
         * Ask again for this draft. force=true skips the dedupe window and the "store
         * already answered" gate: the user is explicitly overriding both. The retry
         * budget is reset so the automatic retry is re-armed once per click.
         */
        const retry = React.useCallback(() => {
          const live = latest.current
          if (!live.enabled || live.sessionId === null || live.running === true || live.locked === true) return false
          retriedFor.current = null
          request('compose', live.draft, true, 0, true)
          return true
        }, [request])

      const acceptRef = React.useRef(accept)
      acceptRef.current = accept

      // The values the painter needs, read at paint time. Keeping them in a ref
      // lets the effect below depend on `visible` alone: a rebuild of two
      // observers on every streamed delta is real main-thread work.
      const paintData = React.useRef({})
      paintData.current = {
        nextActive,
        composeActive,
        historyActive,
        proposalIsTail,
        proposal,
        current,
        kind: state.kind,
        forDraft,
        fullText: composed,
        draftLength: draft.length,
        sessionId,
      }

      useGhostPaint({ visible, composing, ghost, ghostLayer, paintData, dockBooking, sendDock, report, sessionId, reportShown })

      useComposerKeys({
        visible, nextActive, items, ghost, ghostLayer, dismissAll, acceptRef,
        composing, latest, lastRequested, request, sendDock, report,
        keys: settings.keys ?? DEFAULT_KEYS, nativeMenu: menus,
      })

      // Only long next-message predictions need more than one row.
      const statusText = nextActive ? current : (composeActive || historyActive) ? proposal : ''
      const suggestionId = nextActive || composeActive ? ghost.suggestionId() : ''
      const shownMode = nextActive ? 'next' : historyActive ? 'history' : 'compose'
      shownCandidate.current = statusText === '' ? null : {
        sessionId,
        id: typeof suggestionId === 'string' ? suggestionId : '',
        mode: shownMode,
        text: statusText,
        features: featuresOf(statusText, nextActive ? 'next' : 'compose'),
      }
      React.useEffect(() => { reportShown() }, [reportShown, suggestionId, statusText])
      const ownsStatus = !running && !locked && sessionId !== null && state.sessionId === sessionId
      const canShowStatus = state.kind === 'compose' ? composeEnabled && !draftEmpty : nextEnabled && draftEmpty
      const failureText = ownsStatus && canShowStatus && state.phase === 'error' && typeof state.error === 'string'
        && (forDraft === draftBase || forDraft === draft)
        ? state.error
        : ''
      // A queued, dismissed or manual-only draft can be idle without an answer.
      const waiting = ownsStatus && canShowStatus && state.phase === 'loading' && statusText === ''
      const pendingCompose = waiting && state.kind === 'compose'
      // An automatic next-line lookup also runs in a brand-new session. Wait for
      // confirmed conversation context before joining the frame for its progress.
      const pendingNext = waiting && state.kind === 'next' && history.sessionId === sessionId && history.items.length > 0
      const pendingAny = pendingCompose || pendingNext
      // A screen reader should hear the outcome once, not every streamed delta.
      // Announced once the text settles; see useDockAnnouncement.
      const announcement = useDockAnnouncement({ t, status: statusText, failure: failureText, busy: pendingAny })
      // An already generated suggestion survives the next request. Keeping it in
      // the row means the user never sees their completion simply disappear.
      const heldText = state.sessionId === sessionId
        && state.phase === 'loading'
        && state.items.length > 0
        && typeof state.items[0] === 'string'
        ? state.items[0]
        : ''
      // Why is nothing on screen? One line per decided state, so a silent UI has
      // a record of the exact inputs that produced it.
      // Suppression is invisible otherwise: a rewrite that never appears looks exactly
      // like a rewrite that never arrived, and only one of those is a bug.
      const suppress = ghost.suppressState?.() ?? { on: false, streak: 0, allow: true }
      // state.index belongs here: cycling candidates changes what is on screen, so it is
      // a new decided state — without it the learned record kept naming the previous one.
      // history belongs here too: when the read lands, what Tab can complete changes —
      // a state that never showed up in the log looked exactly like a read that failed.
      const decisionKey = `${state.phase}|${state.kind}|${state.index}|${state.items.length}|${nextActive}|${composeActive}|`
        + `${historyActive}|${history.sessionId === sessionId ? 'own' : 'other'}:${history.items.length}|${draftEmpty}|${running}|`
        + `${suppress.on ? 'suppressed' : 'live'}:${suppress.streak}`
      useDockStateReport({
        t, decisionKey, sessionId, session, running, draft, state, history, enabled, suppress,
        droppedFrames: typeof ghost.streamDropped === 'function' ? ghost.streamDropped() : 0,
        nextActive, composeActive, historyActive, pendingCompose, pendingNext, statusText, draftEmpty,
        shown: statusText, suggestionId, learnedShown, confirmedShown, report,
        // An empty attachment list is only meaningful next to why it is empty.
        attachmentCount: attached.length,
        attachmentIds: Array.isArray(input?.attachmentIds) ? input.attachmentIds.length : -1,
        attachmentNote: typeof attachments?.probe === 'function' ? attachments.probe() : 'no-port',
      })

      const kind = statusChipKind({
        pending: pendingAny, failure: failureText, empty: emptyRequest !== null && emptyRequest !== expiredEmptyRequest,
        undo: !running && !locked && undoOffer !== null, suggestion: statusText,
      })
      useDockAlignment(dockRef, dockRow, sessionId, enabled, composing, bumpEditorText, ghostLayer)
      const reservePreview = (imeActive || (settling && !liveText.trim())) && !running && !locked && nextEnabled && !nextActive
      React.useLayoutEffect(() => {
        const row = dockRef.current
        if (!row) return
        const editor = composerForDock(sessionId)
        if (!editor) return
        const preview = composing.previewHeights.get(editor)
        if (!preview || preview.sessionId !== sessionId) return
        if (!reservePreview) {
          if (!nextActive && !composing.has(editor)) composing.previewHeights.delete(editor)
          return
        }
        // Keep the empty space outside the compact status row until commit.
        row.style.marginBlockStart = `${(preview.height - DOCK_MIN_HEIGHT).toFixed(3)}px`
        // The legacy box overlay can also have grown the editor itself.
        const field = /** @type {HTMLElement} */ (editor)
        const growth = preview.growth
        if (growth) {
          ghostLayer.clear()
          field.style.minHeight = growth.height
        }
        return () => {
          row.style.marginBlockStart = ''
          if (growth && field.style.minHeight === growth.height) field.style.minHeight = growth.original
        }
      }, [reservePreview, nextActive, sessionId, composing, enabled, ghostLayer])
      if (!enabled || locked) return null
      const position = nextActive && items.length > 1
        ? t('hint.position').replace('{index}', String(state.index + 1)).replace('{total}', String(items.length))
        : ''
      const activeKeys = settings.keys ?? DEFAULT_KEYS
      let idleHint = ''
      if (kind === 'idle') {
        if (running) idleHint = t('hint.idle.running')
        else if (settings.mode === 'manual' && (draftEmpty ? nextEnabled : composeEnabled)) {
          idleHint = t('hint.idle.manual').replace('{key}', () => activeKeys.manual)
        } else if (settings.mode === 'manual' && composeEnabled) {
          idleHint = t('hint.idle.manualBlank').replace('{key}', () => activeKeys.manual)
        } else if (composeEnabled) {
          idleHint = t(draftEmpty ? 'hint.idle.blank' : 'hint.idle.edit')
        } else {
          idleHint = t(draftEmpty ? 'hint.idle.next' : 'hint.idle.nextDraft')
        }
      }
      const chipStyle = {
        display: 'inline-flex',
        alignItems: 'center',
        minWidth: 0,
        maxWidth: '100%',
        boxSizing: 'border-box',
        borderRadius: '8px',
        border: '1px solid transparent',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary, #596477)',
        padding: '3px 0',
        font: '12px/16px var(--dsw-font-sans, system-ui, sans-serif)',
      }
      return h(React.Fragment, null,
        h('div', {
          'data-composer-quill': 'dock',
          'data-quill-next': kind === 'suggestion' && nextActive ? '' : undefined,
          // Which Session this dock speaks for. The layer uses it to find the
          // composer it belongs to instead of the first one in the document.
          'data-session': sessionId === null || sessionId === undefined ? '' : String(sessionId),
          ref: bindDock,
          style: {
            display: 'flex',
            position: 'relative',
            alignItems: 'center',
            justifyContent: 'flex-start',
            padding: '0 var(--quill-dock-right, 12px) 0 var(--quill-dock-left, 12px)',
            minHeight: DOCK_MIN_HEIGHT,
            // The host can shrink dock rows inside its vertical composer stack.
            ...(kind === 'suggestion' && nextActive && { flexShrink: 0, boxSizing: 'border-box', paddingBlock: '4px' }),
          },
        }, h('span', {
          'aria-hidden': true,
          'data-composer-quill': 'dock-frame',
          style: {
            position: 'absolute', top: 0, zIndex: 1, display: 'none', pointerEvents: 'none',
            boxSizing: 'border-box', border: '1px solid transparent',
          },
        }), renderStatusChip({ kind, t, hintKey, idleHint, nextActive, statusText, suggestionId, suggestionRef, failureText, position, chipStyle, acceptKey: activeKeys.accept, onAccept: acceptRef.current, onUndo: () => undo(), onRetry: () => retry() })),
        h('style', null, dockFrameStyles),
        h('span', {
          role: 'status',
          'aria-live': 'polite',
          style: {
            position: 'absolute',
            width: '1px',
            height: '1px',
            overflow: 'hidden',
            clipPath: 'inset(50%)',
            whiteSpace: 'nowrap',
          },
        }, announcement))
    }

    /** Settings → General: on/off, automatic or manual, pause and timeout. */
    /** The 消耗 group: today, lifetime, and a reset. */
    /**
     * A bounded number input that survives being cleared. `type="number"` reports ""
     * for every intermediate state (empty, "-", "1e"), and clamping that on each
     * keystroke made the field impossible to retype: delete the value and it jumped
     * straight to the minimum.
     */
    function NumberField({ name, label, value, min, max, step, onCommit, style }) {
      const [draft, setDraft] = React.useState(String(value))
      React.useEffect(() => { setDraft(String(value)) }, [value])
      // Leaving the page with the keyboard never fires blur, so an unmount commits the
      // draft itself; the final write cannot touch a dead component because it never
      // calls setDraft.
      const latest = React.useRef({ draft, value, min, max, onCommit })
      latest.current = { draft, value, min, max, onCommit }
      const commit = (options) => {
        const current = latest.current
        const bounded = boundedNumber(current.draft, current.value, current.min, current.max)
        if (options?.final !== true) setDraft(String(bounded))
        if (bounded !== current.value) current.onCommit(bounded)
      }
      React.useEffect(() => () => { commit({ final: true }) }, [])
      return h('input', {
        'data-composer-quill': name,
        'aria-label': label,
        type: 'number',
        min,
        max,
        step,
        value: draft,
        style,
        onChange: (event) => setDraft(event.target.value),
        onBlur: commit,
        onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); commit() } },
      })
    }

    // Read the two local log files only on explicit expansion or refresh.
    function ActivityPanel({ t }) {
      const [open, setOpen] = React.useState(false)
      const [days, setDays] = React.useState(7)
      const [revision, refresh] = React.useReducer(n => n + 1, 0)
      const [result, setResult] = React.useState(null)
      React.useEffect(() => {
        if (!open) return undefined
        const controller = new AbortController()
        setResult(null)
        callRoute('/composer-quill/usage', { activity: true }, controller.signal)
          .then(body => {
            if (!controller.signal.aborted) setResult(body?.activity ?? false)
          })
          .catch(() => { if (!controller.signal.aborted) setResult(false) })
        return () => controller.abort()
      }, [open, revision])

      const count = (key, n) => t(key).replace('{n}', String(n))
      const primary = 'var(--dsw-alias-label-primary, #202739)'
      const secondary = 'var(--dsw-alias-label-secondary, #586376)'
      const accent = 'var(--dsw-alias-brand-primary, #4d6bfe)'
      const border = '1px solid color-mix(in srgb, currentColor 16%, transparent)'
      const flex = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px 12px' }
      const control = { fontSize: 'inherit', fontFamily: 'inherit', lineHeight: 'inherit', border: 'none', borderRadius: '6px', cursor: 'pointer', padding: '5px 9px', background: 'transparent', color: secondary }
      const data = result?.[days]
      const percent = (n, total) => total ? Number((100 * n / total).toFixed(1)) + '%' : '—'
      const time = ms => ms == null ? '—' : ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(2) + ' s'
      const metric = (title, value) => h('div', { style: { display: 'grid', gap: '3px', justifyItems: 'center', minWidth: 0 } },
        h('span', null, t(title)), h('strong', { style: { fontSize: '19px', lineHeight: '24px', color: primary } }, value))

      function summary(d) {
        const unknown = d.shown - d.accepted - d.ignored - d.followed
        const groups = [
          ['activity.accepted', d.accepted, accent], ['activity.followed', d.followed, '#159885'],
          ['activity.ignored', d.ignored, '#d48b32'], ['activity.unknown', unknown, '#9aa5b5'],
        ]
        if (!d.shown && !d.samples && !d.streams) return h('div', { role: 'status' }, t('activity.empty'))
        return h('div', { 'data-composer-quill': 'activity-summary', style: { display: 'grid', gap: '10px' } },
          h('div', { style: {
            display: 'grid', gridTemplateColumns: 'repeat(3,minmax(0,1fr))', gap: '4px', padding: '10px 0',
            borderRadius: '8px', background: 'color-mix(in srgb, var(--dsw-alias-brand-primary, #4d6bfe) 6%, transparent)',
          } }, metric('activity.shown', d.shown), metric('activity.rate', d.shown === unknown ? '—' : percent(d.accepted, d.shown)), metric('activity.undo', d.undone)),
          d.shown > 0 && h('div', { 'aria-hidden': true, style: { display: 'flex', height: '8px', borderRadius: '6px', overflow: 'hidden' } },
            ...groups.map(([key, n, color]) => h('span', { key, style: { flex: n + ' 0 0px', background: color } }))),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,130px),1fr))', gap: '6px 8px' } }, ...groups.map(([key, n, color]) =>
            h('span', { key, style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
              h('span', { style: { background: color, borderRadius: '50%', width: '7px', height: '7px' } }),
              t(key), h('b', { style: { color: primary } }, n)))),
          d.shown > 0 && unknown === d.shown && h('div', null, t('activity.noOutcomes')),
          d.restored > 0 && h('div', null, count('activity.restored', d.restored)),
          h('div', { style: { ...flex, paddingTop: '10px', borderTop: border } },
            h('span', { style: { marginInlineEnd: 'auto' } }, t('activity.latency'), ' · ', count('activity.samples', d.samples)),
            h('span', { style: flex },
              h('b', { style: { color: primary } }, 'P50 ', time(d.p50)), h('b', { style: { color: primary } }, 'P95 ', time(d.p95)))),
          h('div', { style: { ...flex, justifyContent: 'space-between' } }, t('activity.cancel'),
            h('b', { style: { color: primary } }, d.cancelled + ' / ' + d.streams + ' · ' + percent(d.cancelled, d.streams))))
      }

      return h('div', { 'data-composer-quill': 'activity', style: {
        minWidth: 0, color: secondary, fontSize: '12px', lineHeight: '18px', fontVariantNumeric: 'tabular-nums',
        padding: '6px 12px', border, borderRadius: '10px', marginBottom: '10px', overflowWrap: 'anywhere',
      } },
      h('button', {
        type: 'button', 'aria-expanded': open, 'data-composer-quill': 'activity-toggle',
        style: { ...control, ...flex, padding: '5px 0', justifyContent: 'space-between', width: '100%' },
        onClick: () => { setResult(null); setOpen(!open) },
      }, h('strong', { style: { fontSize: '13px', color: primary } }, t('activity.title')),
      h('span', { style: { color: accent } }, t(open ? 'activity.close' : 'activity.open'), open ? ' ▴' : ' ▾')),
      open && h('div', { style: { display: 'grid', minWidth: 0, gap: '12px', padding: '6px 0' } },
        h('div', { style: { ...flex, justifyContent: 'space-between' } },
          h('div', { role: 'group', 'aria-label': t('activity.period'), style: { ...flex, gap: '2px' } },
            ...[[1, 'activity.day'], [7, 'activity.week'], [30, 'activity.month']].map(([value, key]) =>
              h('button', { type: 'button', key, 'aria-pressed': days === value, onClick: () => setDays(value),
                'data-composer-quill': 'activity-' + value,
                style: days === value ? { ...control, background: accent, fontWeight: 600, color: '#fff' } : control,
              }, t(key)))),
          h('button', { type: 'button', disabled: result === null, 'data-composer-quill': 'activity-refresh',
            onClick: () => refresh(), style: { ...control, border } }, t('activity.refresh'))),
        data ? summary(data) : h('span', { role: 'status' }, result === null ? t('usage.loading') : t('activity.failed')),
        data?.mixed > 0 && h('span', null, count('activity.mixed', data.mixed)),
        h('details', { style: { fontSize: '12px', lineHeight: '18px' } },
          h('summary', { style: { cursor: 'pointer' } }, t('activity.about')),
          h('div', { style: { paddingTop: '5px' } }, t('activity.note'), ' ', t('activity.reset')))))
    }

    function UsagePanel(props) {
      const { t } = props
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const [snap, setSnap] = React.useState(null)
      const [generation, resetActivity] = React.useReducer(n => n + 1, 0)
      const [busy, setBusy] = React.useState(false)
      const [failed, setFailed] = React.useState(null)
      const reload = React.useCallback(() => {
        const controller = new AbortController()
        fetchUsage(sessionId, controller.signal)
          .then((body) => { setSnap(body); setFailed(body === null ? 'empty body' : null) })
          .catch((error) => setFailed(String(error?.message ?? error).slice(0, 120)))
        return () => controller.abort()
      }, [sessionId])

      React.useEffect(() => reload(), [reload])

      const rate = snap?.price?.cnyPerUsd ?? 7.1
      const line = (label, bucket) => h('div', {
        style: {
          display: 'grid', gap: '4px', minWidth: 0, padding: '10px 12px', borderRadius: '8px',
          background: 'color-mix(in srgb, var(--dsw-alias-brand-primary, #4d6bfe) 6%, transparent)',
        },
      },
      h('span', { style: { color: 'var(--dsw-alias-label-secondary, #586376)', fontSize: '12px' } }, label),
      h('span', { style: { color: 'var(--dsw-alias-label-primary, #202739)', fontSize: '13px', fontWeight: 600, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' } },
        bucket === null || bucket === undefined
          ? '—'
          : (bucket.missing > 0 ? t('usage.partial') : t('usage.line'))
            .replace('{missing}', String(bucket.missing ?? 0))
            .replace('{calls}', String(bucket.calls))
            .replace('{input}', formatTokens((Number(bucket.input) || 0)
              + (Number(bucket.cacheRead) || 0) + (Number(bucket.cacheWrite) || 0)))
            .replace('{output}', formatTokens(bucket.output))
            .replace('{cost}', formatCost(bucket.costMicro, rate) + (bucket.void || bucket.uncosted ? t('usage.incomplete') : ''))))

      if (snap === null) {
        return h('div', {
          'data-composer-quill': 'usage-panel',
          style: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px' },
        }, failed === null ? t('usage.loading') : t('usage.failedDetail').replace('{detail}', String(failed)))
      }

      const uncosted = snap.lifetime?.uncosted ?? 0
      // A cached acceptance need not incur a call. Keep the two counts separate.
      const sessions = Array.isArray(snap.sessions) ? snap.sessions.slice(0, 5) : []
      const sessionRows = sessions.map((row) => {
        const calls = Number(row?.calls ?? 0)
        const adopted = Number(row?.adopted ?? 0)
        const id = String(row?.sessionId ?? '')
        const short = id.length > 12 ? `${id.slice(0, 6)}…${id.slice(-4)}` : (id === '' ? '—' : id)
        return h('div', {
          key: `session-${id}`,
          'data-composer-quill': 'usage-session',
          style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '16px', minHeight: '22px' },
        },
        h('span', { style: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px' } }, `${short}${t('glue.dot')}`),
        h('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '11px', fontVariantNumeric: 'tabular-nums' } },
          // A suggestion restored from the local cache is accepted without a model call,
          // so the row can read 1 adopted / 0 calls. Saying so beats printing "1/0 · —",
          // which looks like a bug in the count.
          calls === 0
            ? t('usage.sessionNoCalls').replace('{adopted}', String(adopted))
            : t('usage.sessionCounts').replace('{adopted}', String(adopted)).replace('{calls}', String(calls))))
      })
      const unknown = Number(snap.adoptedUnknown ?? 0)
      const rows = [
        line(t('usage.today'), snap.today),
        sessionId === '' ? null : line(t('usage.session'), snap.session),
        line(t('usage.lifetime'), snap.lifetime),
      ].filter(Boolean)

      return h('div', {
        'data-composer-quill': 'usage-panel',
        style: { display: 'flex', flexDirection: 'column' },
      },
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 184px), 1fr))', gap: '8px', marginBottom: '8px' } }, ...rows),
      h(ActivityPanel, { t, key: generation }),
      sessionRows.length === 0 ? null : h('div', {
        style: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', marginTop: '6px' },
      }, t('usage.sessions')),
      ...sessionRows,
      unknown > 0
        ? h('div', {
          'data-composer-quill': 'usage-session-unknown',
          style: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', marginTop: '2px' },
        }, `${t('usage.adoptedUnknown')}${unknown}`)
        : null,
      uncosted > 0
        ? h('div', { style: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', marginTop: '2px' } },
          labelLine(t, t('usage.uncosted'), uncosted))
        : null,
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px', marginTop: '6px' } },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px 16px' } },
          h('span', { style: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px' } },
            `${t('usage.price')} ${snap.price?.asOf ?? ''}${t('glue.dot')}${t('usage.holidayNote')}`),
          h('button', {
            type: 'button',
            'data-composer-quill': 'usage-reset',
            disabled: busy,
            onClick: () => {
              setBusy(true)
              resetUsageTotals()
                .then((body) => { if (body !== null) { setSnap(body); resetActivity() } })
                .catch((error) => setFailed(String(error?.message ?? error).slice(0, 120)))
                .finally(() => setBusy(false))
            },
            style: {
              flex: 'none',
              maxWidth: '100%',
              minHeight: '24px',
              padding: '4px 10px',
              borderRadius: '6px',
              border: '1px solid var(--dsw-alias-border-l2)',
              background: 'transparent',
              color: 'var(--dsw-alias-label-secondary)',
              font: '12px/16px var(--dsw-font-sans, system-ui, sans-serif)',
              cursor: busy ? 'default' : 'pointer',
            },
          }, t('usage.reset'))),
        h('span', {
          'data-composer-quill': 'usage-reset-hint',
          style: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', lineHeight: '16px' },
        }, t('usage.resetHint'))))
    }

    /**
     * Settings → Quill → 模型. The list comes from the Host, so it only offers routes
     * this installation can actually reach. Selecting nothing keeps the old
     * behaviour: suggestions use whatever the session uses.
     */
    function ModelPicker(props) {
      const { t } = props
      const config = props.config ?? defaultConfig()
      // GhostSettingsRow defines these inside its own body; this component renders
      // before it, so it carries its own copies rather than reaching across.
      const hintStyle = { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', lineHeight: '16px' }
      const fieldStyle = {
        background: 'var(--dsw-alias-bg-overlay)',
        color: 'var(--dsw-alias-label-primary)',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: '6px',
        height: '28px',
        padding: '0 8px',
        boxSizing: 'border-box',
        fontSize: '12px',
        lineHeight: '18px',
      }
      const [providers, setProviders] = React.useState(null)
      const [failed, setFailed] = React.useState(false)
      const [value, setValue] = React.useState(() => currentConfig().modelRoute)

      React.useEffect(() => {
        const controller = new AbortController()
        fetchModels(controller.signal)
          .then((list) => setProviders(list))
          .catch(() => setFailed(true))
        return () => controller.abort()
      }, [])

      const key = value === null ? '' : `${value.provider}::${value.model}`
      let savedListed = value === null
      const options = [h('option', { key: '', value: '' }, t('settings.model.follow'))]
      for (const provider of providers ?? []) {
        for (const model of provider.models) {
          if (savedListed === false && provider.id === value.provider && model.id === value.model) savedListed = true
          options.push(h('option', {
            key: `${provider.id}::${model.id}`,
            value: `${provider.id}::${model.id}`,
          }, `${provider.name}${t('glue.dot')}${model.name}`))
        }
      }
      // A failed or filtered model lookup omits the saved option from the returned
      // list. Keep showing that saved route so the disabled select does not pretend
      // Quill fell back to following the session.
      if (value !== null && !savedListed) {
        options.push(h('option', { key: `saved:${key}`, value: key },
          t('settings.model.saved').replace('{model}', `${value.provider}${t('glue.dot')}${value.model}`)))
      }

      const hint = failed
        ? t('settings.model.failed')
        : providers === null
          ? t('settings.model.loading')
          : providers.length === 0
            ? t('settings.model.empty')
            : ''
      const disabled = providers === null || (providers.length === 0 && !failed)

      return h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px', width: '100%' } },
        h('select', {
          'data-composer-quill': 'settings-model',
          'aria-label': t('settings.model'),
          value: key,
          disabled,
          onChange: (event) => {
            const next = event.target.value
            if (next === '') {
              setValue(null)
              config.set({ modelRoute: null })
              return
            }
            const [provider, model] = next.split('::')
            const route = normalizeModelRoute({ provider, model })
            setValue(route)
            config.set({ modelRoute: route })
          },
          style: { ...fieldStyle, width: '100%' },
        }, options),
        hint === '' ? null : h('div', { style: { ...hintStyle, width: '100%', textAlign: 'left' } }, hint),
      )
    }

    const KEY_FIELDS = ['accept', 'dismiss', 'manual']

    /**
     * One shortcut row: the current chord is itself the button. Clicking it starts
     * recording, the next complete chord is captured, and anything that is not the
     * default goes through the warning dialog instead of being saved silently.
     */
    function KeyRecorder(props) {
      const { t, config, field, value, keys, onWarn } = props
      const [recording, setRecording] = React.useState(false)
      const [error, setError] = React.useState('')
      const buttonRef = React.useRef(null)
      const label = t(`settings.keys.${field}`)

      React.useEffect(() => {
        if (!recording) return undefined
        const onKeyDown = (event) => {
          // Recording owns the keyboard: the host must not act on the chord we are
          // about to store (Escape closing the panel, Tab moving focus, and so on).
          event.preventDefault()
          event.stopPropagation()
          // A modifier alone is not a chord: wait for the key it modifies.
          if (/^(Control|Shift|Alt|Meta)$/.test(event.key)) return
          const chord = hotkeyFromEvent(event)
          if (chord === null) {
            setError(t('settings.keys.needKey'))
            return
          }
          if (!isSafeHotkey(chord)) {
            setError(t('settings.keys.unsafe'))
            return
          }
          const clash = KEY_FIELDS.find((name) => name !== field && keys[name] === chord)
          if (clash !== undefined) {
            setError(t('settings.keys.duplicate').replace('{name}', () => t(`settings.keys.${clash}`)))
            return
          }
          setRecording(false)
          setError('')
          if (chord === value) return
          // Returning to the default is the recommended direction: no warning.
          if (chord === DEFAULT_KEYS[field]) {
            config.set({ keys: { ...keys, [field]: chord } })
            return
          }
          onWarn(field, chord)
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
      }, [recording, value, keys, field, config, onWarn, t])

      const start = () => {
        setError('')
        setRecording(true)
        // Focus stays on the button so the captured keydown has one obvious target.
        if (buttonRef.current !== null && typeof buttonRef.current.focus === 'function') buttonRef.current.focus()
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px', width: '100%' } },
        h('button', {
          ref: buttonRef,
          type: 'button',
          'data-composer-quill': `settings-key-${field}`,
          'aria-label': labelLine(t, label, recording ? t('settings.keys.listening') : value),
          title: recording ? t('settings.keys.listening') : t('settings.keys.recordHint'),
          onClick: () => {
            if (recording) {
              setRecording(false)
              setError('')
              return
            }
            start()
          },
          style: {
            width: '100%',
            height: '28px',
            padding: '0 8px',
            boxSizing: 'border-box',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            borderRadius: '6px',
            border: `1px solid ${recording ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)'}`,
            background: 'var(--dsw-alias-bg-overlay)',
            color: 'var(--dsw-alias-label-primary)',
            font: '12px/16px var(--dsw-font-sans, system-ui, sans-serif)',
            cursor: 'pointer',
            textAlign: 'left',
          },
        },
          h('span', {
            style: { fontFamily: 'var(--dsw-font-mono, ui-monospace, SFMono-Regular, Consolas, monospace)', fontSize: '12px' },
          }, recording ? t('settings.keys.listening') : value),
          h('span', {
            style: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', whiteSpace: 'nowrap' },
          }, recording ? t('settings.keys.cancel') : t('settings.keys.record'))),
        error === ''
          ? null
          : h('div', { style: { width: '100%', color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', lineHeight: '16px', textAlign: 'left' } }, error))
    }

    /**
     * A one-shot warning before a non-default shortcut is saved. It lives for the
     * length of the decision instead of sitting in the panel as permanent copy.
     */
    function KeyWarningDialog(props) {
      const { t, chord, onCancel, onConfirm } = props
      React.useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          onCancel()
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
      }, [onCancel])
      const buttonStyle = (primary) => ({
        height: '28px',
        padding: '0 12px',
        borderRadius: '6px',
        border: primary ? '1px solid var(--dsw-alias-brand-primary)' : '1px solid var(--dsw-alias-border-l2)',
        background: primary ? 'var(--dsw-alias-brand-primary)' : 'transparent',
        color: primary ? 'var(--dsw-alias-bg-overlay, #fff)' : 'var(--dsw-alias-label-secondary)',
        font: '12px/16px var(--dsw-font-sans, system-ui, sans-serif)',
        cursor: 'pointer',
      })
      return h('div', {
        role: 'presentation',
        style: {
          position: 'fixed',
          inset: 0,
          zIndex: 2147483000,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'rgba(0, 0, 0, 0.32)',
        },
        onMouseDown: (event) => { if (event.target === event.currentTarget) onCancel() },
      },
        h('div', {
          role: 'alertdialog',
          'aria-modal': 'true',
          'aria-label': t('settings.keys.warnTitle'),
          'data-composer-quill': 'key-warning',
          style: {
            width: '340px',
            maxWidth: 'calc(100vw - 48px)',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
            padding: '16px',
            borderRadius: '10px',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-overlay, #fff)',
            boxShadow: '0 12px 32px rgba(0, 0, 0, 0.18)',
          },
        },
          h('div', {
            style: { fontSize: '14px', lineHeight: '20px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
          }, t('settings.keys.warnTitle')),
          h('div', {
            style: { fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' },
          }, t('settings.keys.warnBody').replace('{key}', () => chord)),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '2px' } },
            h('button', {
              type: 'button',
              'data-composer-quill': 'key-warning-cancel',
              autoFocus: true,
              onClick: onCancel,
              style: buttonStyle(false),
            }, t('settings.keys.warnCancel')),
            h('button', {
              type: 'button',
              'data-composer-quill': 'key-warning-confirm',
              onClick: onConfirm,
              style: buttonStyle(true),
            }, t('settings.keys.warnConfirm')))))
    }

    function GhostSettingsRow(props) {
      const { t } = props
      const config = props.config ?? defaultConfig()
      const settings = React.useSyncExternalStore(config.subscribe, config.getSnapshot)
      const nextEnabled = settings.nextEnabled === true
      const composeEnabled = settings.composeEnabled === true
      const ignoreLimit = settings.ignoreLimit ?? 1
      const keys = settings.keys ?? DEFAULT_KEYS
      const [pendingKey, setPendingKey] = React.useState(null)
      const [diagnostics, setDiagnostics] = React.useState({ status: 'idle', text: '' })
      const copyDiagnostics = async () => {
        setDiagnostics({ status: 'loading', text: '' })
        let host = null
        try {
          host = await fetchDiagnostics()
        } catch { /* The client build is still useful when the host cannot answer. */ }
        const validVersion = (value) => typeof value === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(value)
          ? value : 'unknown'
        const source = ['local-link', 'local-package', 'npm', 'other'].includes(host?.source) ? host.source : 'unknown'
        const bundle = ['registered', 'missing', 'probe-failed', 'unchecked'].includes(host?.clientBundle)
          ? host.clientBundle : 'unknown'
        const text = [
          `DSH: ${validVersion(host?.dshVersion)}`,
          `Quill client: ${BUILD} (${CLIENT_REVISION})`,
          `Quill host: ${validVersion(host?.hostVersion)}`,
          `Install source: ${source}`,
          `Load: settings mounted, host ${host ? 'reachable' : 'unavailable'}, client bundle ${bundle}`,
        ].join('\n')
        try {
          await navigator.clipboard.writeText(text)
          setDiagnostics({ status: 'copied', text: '' })
        } catch {
          setDiagnostics({ status: 'manual', text })
        }
      }
      const requestKeySave = React.useCallback((field, chord) => setPendingKey({ field, chord }), [])
      const cancelKeySave = React.useCallback(() => setPendingKey(null), [])
      const confirmKeySave = React.useCallback(() => {
        if (pendingKey === null) return
        config.set({ keys: { ...keys, [pendingKey.field]: pendingKey.chord } })
        setPendingKey(null)
      }, [config, keys, pendingKey])

      const labelStyle = { color: 'var(--dsw-alias-label-primary, #202739)', fontSize: '13px', lineHeight: '19px', fontWeight: 550 }
      const hintStyle = { color: 'var(--dsw-alias-label-secondary, #586376)', fontSize: '12px', lineHeight: '18px' }
      const fieldStyle = {
        minHeight: '32px',
        width: '100%',
        padding: '4px 9px',
        boxSizing: 'border-box',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l2, #d8dde8)',
        background: 'var(--dsw-alias-bg-overlay, #fff)',
        color: 'var(--dsw-alias-label-primary, #202739)',
        font: '13px/18px var(--dsw-font-sans, system-ui, sans-serif)',
      }
      const gridStyle = {
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 190px), 1fr))',
        alignItems: 'center',
        gap: '8px 20px',
        minHeight: '36px',
        padding: '8px 0',
      }
      const controlStyle = { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '8px', minWidth: 0, width: '100%', maxWidth: '240px', justifySelf: 'end' }
      const section = (text, ...rows) => h('section', {
        style: {
          minWidth: 0,
          padding: '14px 16px',
          border: '1px solid var(--dsw-alias-border-l2, #d8dde8)',
          borderRadius: '12px',
          background: 'var(--dsw-alias-bg-overlay, #fff)',
        },
      },
        h('h3', { style: { margin: '0 0 6px', fontSize: '14px', fontWeight: 650, lineHeight: '20px' } }, text),
        ...rows)
      const row = (label, control, hint = '') => h('div', { style: gridStyle },
        h('div', { style: { display: 'grid', gap: '3px', minWidth: 0 } },
          h('span', { style: labelStyle }, label),
          hint ? h('div', { style: { ...hintStyle, whiteSpace: 'pre-line', overflowWrap: 'anywhere' } }, hint) : null),
        h('div', { style: controlStyle }, control))
      const switchButton = (on, label, onToggle, key) => h('button', {
        type: 'button',
        role: 'switch',
        'data-composer-quill': key,
        'aria-checked': on,
        'aria-label': label,
        title: label,
        onClick: onToggle,
        style: {
          flex: 'none',
          width: '42px',
          height: '24px',
          borderRadius: '999px',
          border: 'none',
          padding: '2px',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: on ? 'flex-end' : 'flex-start',
          background: on ? 'var(--dsw-alias-brand-primary, #4d6bfe)' : 'var(--dsw-alias-border-l2, #d0d3d9)',
          transition: 'background 120ms ease',
        },
      }, h('span', {
        style: { width: '20px', height: '20px', borderRadius: '50%', background: 'var(--dsw-alias-bg-overlay, #fff)' },
      }))
      // Same layout the PR gave the pacing rows, but the input keeps its own draft and
      // only commits on blur/Enter: clamping every keystroke made the field impossible
      // to retype (type "1" on the way to "120" and it snapped to the minimum).
      const numberField = (key, label, value, min, max, step, onValue) => h('div', {
        style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px', width: '100%' },
      },
        h(NumberField, {
          // The tree test looks controls up by this marker, so it belongs on the
          // element the settings row builds, not only on the input it renders.
          'data-composer-quill': key,
          name: key,
          label,
          min,
          max,
          step,
          value,
          onCommit: onValue,
          style: { ...fieldStyle, width: '96px' },
        }),
        h('span', { style: { ...hintStyle, whiteSpace: 'nowrap' } }, t('settings.unitMs')))

      const learning = learningSummary()
      const learningText = learning.shown === 0
        ? t('settings.learningEmpty')
        : `${learning.accepted}/${learning.shown}（${Math.round((learning.rate ?? 0) * 100)}%）`

      return h(React.Fragment, null,
        h('div', {
          'data-composer-quill': 'settings-row',
          style: { display: 'grid', gap: '12px', minWidth: 0, maxWidth: '680px', padding: '8px 0 16px', color: 'var(--dsw-alias-label-primary, #202739)' },
        },
          h('h2', {
            style: { margin: '0 0 4px', fontSize: '24px', lineHeight: '30px', fontWeight: 650, letterSpacing: '-0.02em' },
          }, t('settings.title')),

          section(t('settings.section.capability'),
            row(t('settings.next'),
              switchButton(nextEnabled, t('settings.next'), () => config.set({ nextEnabled: !nextEnabled }), 'settings-next'),
              t('settings.next.hint')),
            row(t('settings.compose'),
              switchButton(composeEnabled, t('settings.compose'), () => config.set({ composeEnabled: !composeEnabled }), 'settings-compose'),
              t('settings.compose.hint'))),

          section(t('settings.section.keys'),
            row(t('settings.keys.accept'), h(KeyRecorder, { t, config, field: 'accept', value: keys.accept, keys, onWarn: requestKeySave })),
            row(t('settings.keys.dismiss'), h(KeyRecorder, { t, config, field: 'dismiss', value: keys.dismiss, keys, onWarn: requestKeySave })),
            row(t('settings.keys.manual'), h(KeyRecorder, { t, config, field: 'manual', value: keys.manual, keys, onWarn: requestKeySave }))),

          section(t('settings.section.behaviour'),
          row(t('settings.mode'), h('select', {
            'data-composer-quill': 'settings-mode',
            'aria-label': t('settings.mode'),
            value: settings.mode,
            onChange: (event) => config.set({ mode: event.target.value }),
            style: fieldStyle,
          },
            h('option', { value: 'auto' }, t('settings.mode.auto')),
            h('option', { value: 'manual' }, t('settings.mode.manual')))),
          row(t('settings.ignoreLimit'), h('select', {
            'data-composer-quill': 'settings-ignore-limit',
            'aria-label': t('settings.ignoreLimit'),
            value: ignoreLimit,
            onChange: (event) => config.set({ ignoreLimit: Number(event.target.value) }),
            style: fieldStyle,
          },
            h('option', { value: 0 }, t('settings.ignoreLimit.off')),
            h('option', { value: 1 }, t('settings.ignoreLimit.one')),
            h('option', { value: 2 }, t('settings.ignoreLimit.two'))),
            t('settings.ignoreLimit.hint')),
          row(t('settings.capture'), h('select', {
            'data-composer-quill': 'settings-capture',
            'aria-label': t('settings.capture'),
            value: settings.capture === true ? 'on' : 'off',
            onChange: (event) => config.set({ capture: event.target.value === 'on' }),
            style: fieldStyle,
          },
            h('option', { value: 'off' }, t('settings.capture.off')),
            h('option', { value: 'on' }, t('settings.capture.on'))),
            t('settings.capture.hint')),
          row(t('settings.language'), h('select', {
            'data-composer-quill': 'settings-language',
            'aria-label': t('settings.language'),
            value: settings.language,
            onChange: (event) => config.set({ language: event.target.value }),
            style: fieldStyle,
          },
            h('option', { value: 'auto' }, t('settings.language.autoWith').replace('{locale}', browserLocale() || 'zh')),
            h('option', { value: 'zh' }, '中文'),
            h('option', { value: 'en' }, 'English')))),

          section(t('settings.section.model'),
          row(t('settings.model'), h(ModelPicker, { t, config })),
          row(t('settings.reasoning'), h('select', {
            'data-composer-quill': 'settings-reasoning',
            'aria-label': t('settings.reasoning'),
            value: settings.reasoning,
            onChange: (event) => config.set({ reasoning: event.target.value }),
            style: fieldStyle,
          },
            h('option', { value: 'off' }, t('settings.reasoning.off')),
            h('option', { value: 'low' }, t('settings.reasoning.low')),
            h('option', { value: 'high' }, t('settings.reasoning.high')),
            h('option', { value: 'max' }, t('settings.reasoning.max'))),
            t('settings.reasoning.hint'))),

          section(t('settings.section.pace'),
          row(t('settings.debounce'), numberField(
            'settings-debounce', t('settings.debounce'), settings.debounceMs, 80, 2000, 50,
            (next) => config.set({ debounceMs: next }))),
          row(t('settings.timeout'), numberField(
            'settings-timeout', t('settings.timeout'), settings.timeoutMs, 3000, 60000, 1000,
            (next) => config.set({ timeoutMs: next })))),

          section(t('settings.section.usage'), h(UsagePanel, { t, sessionId: props.sessionId })),

          section(t('settings.diagnostics'),
            h('button', {
              type: 'button', disabled: diagnostics.status === 'loading',
              'data-composer-quill': 'settings-copy-diagnostics',
              style: { ...fieldStyle, width: 'auto', cursor: 'pointer' }, onClick: copyDiagnostics,
            }, t('settings.diagnostics.copy')),
            h('span', { role: 'status', style: { ...hintStyle, marginInlineStart: '8px' } },
              diagnostics.status === 'copied' ? t('settings.diagnostics.copied')
                : diagnostics.status === 'manual' ? t('settings.diagnostics.manual') : ''),
            diagnostics.status === 'manual' ? h('textarea', {
              'aria-label': t('settings.diagnostics'), 'data-composer-quill': 'settings-diagnostics-text',
              rows: 5, readOnly: true, value: diagnostics.text, style: { ...fieldStyle, marginTop: '8px' },
            }) : null),

          section(t('settings.section.learning'),
            h('p', { style: { ...hintStyle, margin: '0', fontVariantNumeric: 'tabular-nums' } }, learningText))),
        pendingKey === null
          ? null
          : h(KeyWarningDialog, {
            t,
            chord: pendingKey.chord,
            onCancel: cancelKeySave,
            onConfirm: confirmKeySave,
          }))
    }

    
    /**
     * Navigation glyph for this plugin's settings section. The shell wraps it in a
     * 16px box and paints it in the row's colour, so the paths carry no fill of
     * their own and use currentColor.
     */
    function GhostSettingsIcon(props) {
      const size = props?.size ?? 16
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      h('path', { d: 'M12.6 3.4C9.1 3.5 5.4 6.1 3.6 12.4c6.3-1.8 8.9-5.5 9-9Z' }),
      h('path', { d: 'M3.6 12.4 8.6 7.4' }))
    }
/**
     * Keeps a render failure inside this plugin: the composer must never break
     * because of a suggestion feature.
     */
    class GhostBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false }
      }

      static getDerivedStateFromError() {
        return { failed: true }
      }

      componentDidCatch(error) {
        report('render-error', { detail: String(error && error.message ? error.message : error).slice(0, 400) })
      }

      render() {
        return this.state.failed ? null : this.props.children
      }
    }
// --- entry.js — concatenated into client.js by dev/tools/build-client.mjs ---
    const GhostDockEntry = (props) => h(GhostBoundary, null, h(GhostDock, props))
    const GhostSettingsEntry = (props) => h(GhostBoundary, null, h(GhostSettingsRow, props))

    // `conversation` is declared even though the composer works without it: the
    // attachment port reads the draft's attachments through that service, and the
    // runtime only exposes a service the plugin has declared.
    const inject = ['slots', 'locale', 'conversation']

    async function apply(ctx) {
      // The beacon names the shape this bundle registers, so a reload can be told apart
      // from the previous build without guessing.
      report('apply', { detail: JSON.stringify({ slots: Boolean(ctx.slots), locale: Boolean(ctx.locale), settings: 'settings.section', icon: Boolean(ctx.slots), composerHeader: 'persistent' }) })
      // A Host release that renames or drops one of these must disable the feature,
      // not take the composer down with it: the plugin owns a slot row, not the page.
      if (ctx === null || typeof ctx !== 'object' || ctx.slots === undefined || ctx.locale === undefined) {
        report('apply-unsupported', { detail: JSON.stringify({ slots: Boolean(ctx?.slots), locale: Boolean(ctx?.locale) }) })
        return () => {}
      }
      ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'composer-quill: dictionaries')

      const config = createConfigStore()
      const menus = inputMenuPort(ctx)
      const slot = 'conversation.input.placeholder'
      const placeholder = { mount: null }
      let serial = 0
      try {
        ctx.slots.inject(slot, () => {
          const active = new Set()
          placeholder.mount = (sessionId, text, id, ref) => {
            const dispose = ctx.slots.register({
              name: slot, id: 'composer-quill-next-' + (++serial), order: -5000, locale: NS,
              // This is a chain slot: false is a match. Only null yields to DSH.
              select: props => props.sessionId === sessionId ? true : null,
              inject: () => ({}),
            }, () => h('span', {
              ref, 'data-composer-quill': 'text', 'data-suggestion-id': id,
              style: { pointerEvents: 'none' },
            }, text))
            const remove = () => {
              if (active.delete(remove)) dispose()
            }
            active.add(remove)
            return remove
          }
          return () => {
            placeholder.mount = null
            for (const remove of active) remove()
          }
        })
      } catch {
        // Older hosts expose the dock but not the placeholder slot.
      }

      ctx.slots.inject('conversation.input.dock', () => {
        const composing = createCompositionTracker()
        let active = true
        let adjusting = false
        let currentOrder = null
        let disposeRegistration = null
        const readEntries = () => typeof ctx.slots.entriesOfSlot === 'function'
          ? ctx.slots.entriesOfSlot('conversation.input.dock')
          : (typeof ctx.slots.entries === 'function' ? ctx.slots.entries('conversation.input.dock') : [])
        // The input box is rendered after the whole dock list, not as one of its
        // entries. Being after every sibling is therefore what keeps our header
        // joined to it. Derive that position from the live registry on each mount
        // and re-register only when a new sibling sorts at or after us.
        const highestOtherOrder = () => {
          let highest = -Infinity
          for (const entry of readEntries()) {
            if (entry?.options?.id === 'composer-quill') continue
            const order = entry?.options?.order
            if (typeof order === 'number' && Number.isFinite(order) && order > highest) highest = order
          }
          return highest
        }
        const registerAfterSiblings = (highest) => {
          if (!active) return
          const order = Number.isFinite(highest) ? highest + 1 : 0
          const registration = ctx.slots.register({
            name: 'conversation.input.dock',
            id: 'composer-quill',
            order,
            locale: NS,
            inject: () => ({ config, composing, attachments: attachmentPort(ctx), placeholder, menus }),
          }, GhostDockEntry)
          // Host registration is synchronous, but its callbacks can re-enter
          // synchronously. If cleanup ran while register() was on the stack,
          // dispose the registration it just returned instead of reviving ours.
          if (!active) {
            registration?.()
            return
          }
          currentOrder = order
          disposeRegistration = registration
        }
        registerAfterSiblings(highestOtherOrder())
        const unsubscribe = typeof ctx.slots.subscribe === 'function'
          ? ctx.slots.subscribe('conversation.input.dock', () => {
              if (!active || adjusting) return
              const highest = highestOtherOrder()
              if (currentOrder !== null && currentOrder > highest) return
              adjusting = true
              try {
                const previous = disposeRegistration
                disposeRegistration = null
                previous?.()
                if (!active) return
                registerAfterSiblings(highest)
              } finally {
                adjusting = false
              }
            })
          : () => {}
        return () => {
          active = false
          composing.dispose()
          unsubscribe()
          disposeRegistration?.()
          disposeRegistration = null
        }
      })

      // Its own section in the Settings nav, not an item inside General: the card has
      // five groups and a nav label of its own.
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'composer-quill',
        order: 30,
        label: () => ctx.locale.bind(NS)('nav'),
        locale: NS,
        inject: () => ({ config }),
      }, GhostSettingsEntry))

      ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon',
        id: 'composer-quill',
        order: 30,
        locale: NS,
      }, GhostSettingsIcon))

      return () => {}
    }

    report('module', { detail: String((window.location && window.location.pathname) || '') })
    return { inject, apply, __test: { zh, en, labelLine, typingCadence, requestDelay, attachmentPort, inputMenuPort, nativeMenuOwnsKey, submissionLocked, requestSignature, signatureAttachmentKey, nextAskForAttachments, nextVisible, ownsCompose, composeVisible, composerForDock, token, report, beaconTally, closeOnEscape, undoStillValid, boundedNumber, historyRetryDelay, learningMatches, layerStats, pickEditor, formatTokens, formatCost, isAcceptKey, restoredSuggestionId, claimBlocksRetrigger, statusChipKind, gateFor, createGhostStore, createGhostLayer, dockReducer, createDockBooking, describeAnnouncement, usableItems, followRemainder, bestHistoryMatch, normalizeConfig, saveSuggestion, loadSuggestion, readSuggestions, clearSessionSuggestions, markNoSuggestion, saidNothing, streamRoute, featuresOf, rankByLearning, recordOutcome, learningSummary, proposalIsStale, inFlightCovers, transcriptVersion, epochOf, bumpEpoch, syncEpoch, DEFAULT_KEYS, DEFAULT_CONFIG, normalizeKeys, normalizeHotkey, parseHotkey, hotkeyFromEvent, eventMatchesHotkey, isSafeHotkey, manualAsk } }
  },
})
