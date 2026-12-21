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
