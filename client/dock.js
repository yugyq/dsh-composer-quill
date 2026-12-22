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
