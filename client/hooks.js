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
