# Quill for DeepSeek Harness

Quill adds suggestions to the DeepSeek Harness (DSH) composer. **Pause while typing to get a continuation, or review a rewrite of your draft.** When a turn ends, Quill can also suggest what to ask next. [中文](README.md)

Suggestions appear inline in grey, with a preview and an accept hint in the composer header. Press `Tab` to put the suggestion in your editable draft or `Esc` to dismiss it. You send the message yourself.

![Quill demo showing next-message suggestions, inline completion, and Tab to accept](docs/assets/demo.gif)

## Four kinds of suggestion

- **Next message.** An empty composer can suggest what to say after a turn ends or when you return to a session. Use `←` and `→` to cycle through multiple suggestions.
- **Completion.** Pause mid-draft to see a continuation in grey. As you type characters that match the suggestion, Quill shows only the remaining text.
- **Rewrite.** Preview a revised draft with clearer wording, punctuation, or sentence breaks. Accepting it replaces the whole draft.
- **History completion.** Start typing something you've sent before to fill in the rest from your own messages, without a model call.

![Completion example with the draft in dark text and the suggestion in grey](docs/assets/real-tail.png)

![Rewrite preview in the suggestion row](docs/assets/real-rewrite.png)

![History completion filling in the rest of an earlier message](docs/assets/real-history.png)

After dismissing a suggestion, use the manual shortcut to ask again for the same draft. Quill waits for your input method to finish composing before processing the text.

## Keys

| Key | Effect |
| --- | --- |
| `Tab` | Take the current suggestion |
| `←` `→` | Cycle candidates, when a next-message prediction has several |
| `Esc` | Dismiss; the same draft will not bring it back automatically |
| `Ctrl+Shift+Space` | Ask for one now: the next message on an empty composer, completion with a draft; also reopens what `Esc` closed |

All three can be re-recorded in **Settings → Quill → Shortcuts**. While a suggestion is showing, `Tab` belongs to it; to move focus, press `Esc` first and `Tab` returns to the Host; `Enter` is unaffected.

> **Changing these shortcuts is not recommended.** The default `Tab` / `Esc` / `Ctrl+Shift+Space` do not collide with the Host or with input methods; another chord may swallow ordinary typing or clash with an existing shortcut. If you do change one, the settings panel records the new chord and asks for confirmation in a dialog before saving.

## Install

Requires DSH `>=0.2.1-rc.2 <0.3.0`. Next-message suggestions, completion, and rewrites use the model configured in DSH. History completion makes no model call.

```bash
dsh plugin --profile desktop add dsh-composer-quill                # from npm
dsh plugin --profile desktop add github:yugyq/dsh-composer-quill   # or from the repository
```

You can also enter `dsh-composer-quill` in **Settings → Plugins → Add plugin**. After installing or updating, quit DSH completely and reopen it so both the host and client load the plugin.

For running from source, checking which build is live, and making edits take effect, see [Development](docs/DEVELOPMENT.md). This is a third-party plugin with no affiliation with DeepSeek; if something breaks, open an [issue](https://github.com/yugyq/dsh-composer-quill/issues) with the relevant log lines.

## Settings

In **Settings → Quill**, the Next message and Completion switches are at the top. Shortcuts, triggers and language, models, timing, and usage each have their own section.

| Setting | Default | Meaning |
| --- | --- | --- |
| Keyboard: accept / dismiss / manual | `Tab` / `Esc` / `Ctrl+Shift+Space` | Recordable; a non-default chord asks for confirmation before saving |
| Next message | on | Suggests your next turn once a turn ends |
| Completion | on | Completes the draft and tidies it while you type |
| Mode | automatic | In manual mode, requests only happen on the manual shortcut |
| Ignore limit | 1 ignore | After that many ignored suggestions in a row, whole-draft rewrites pause and only tail completion remains; one acceptance restores them. Off / 1 / 2 |
| Capture suggestion tails | Off | Logs up to 60 characters of each suggestion tail locally, along with the session, build, and suggestion ID. Acceptance, follow-through, and dismissal can be matched by ID. The log rotates at 8 MB and keeps one backup. |
| Language | follow system | Once set, it is enforced; a draft in another language is rewritten wholesale |
| Pause | 120 ms | Typing pause before a request, 80–2000 ms. Automatic completion for drafts of 1–3 characters waits at least 450 ms. |
| Timeout | 20000 ms | Per-request ceiling, 3000–60000 |
| Model used by the plugin | follow the session | Which model writes the suggestions; the list comes from the routes DSH already has, and picking one does not change the session |
| Thinking | off | Higher thinking may be more accurate, and is also slower and dearer; **raising it is not recommended** |

Next message and completion are independent switches; turn one off to keep only the other.

**Why not raise thinking**: completion is a short-text, low-latency job. Deep thinking buys little there while making every suggestion slower and dearer; only a genuinely tangled whole-draft rewrite might benefit.

If the editor has changed, an earlier rewrite leaves the draft intact and lets Tab pass through.

For drafts over 6,000 characters, the model reads the last 6,000 characters. Accepting a suggestion preserves the preceding text. In a split view, each composer runs its own completion requests.

**Usage**: the panel shows today's and lifetime call counts, input and output tokens, and a cost converted to CNY, with a reset for the lifetime totals. Amounts are booked at the peak or off-peak price in force *when the call happened* (peak is UTC weekdays 01:00–04:00 and 06:00–10:00). The ledger is `<profile>/composer-quill-usage.json`, numbers only.

**Acceptance feedback**: accepting, dismissing, and sending without either are all counted, and reorder the next-message candidates.

Settings live in the browser's `localStorage`; nothing is sent anywhere.

## Privacy

Model requests use the route configured in DSH. Your draft, relevant messages, and supported attachment content may be sent to that provider. Quill masks common credential patterns on a best-effort basis. See the [security notes](SECURITY.md) for details.

- **Three local files**: diagnostics `composer-quill.log`, the usage ledger `composer-quill-usage.json` (counts and amounts only), and the suggestion cache `composer-quill-cache.json` (suggestion text, in plain text; delete it to clear). All three live in one state directory: `$DSH_PROFILE_DIR` when a profile is set, else `$DSH_HOME`, else `~/.dsh`. Tests and diagnostics can pin it with `DSH_COMPOSER_QUILL_STATE_DIR`.
- **Routes are authenticated**: the Host side requires this launch cycle's token or a same-origin browser request; the history route accepts the token only.

## How it works

- **Streaming**: completion runs over SSE, so the text grows as the model writes and `Tab` works at any point.
- **Two answer shapes**: a tail appended to the draft, or `REWRITE:` plus a whole sentence.
- **Context**: the last two turns, with older conversation as background only, plus one older row related to the draft.
- **Cache key**: draft, conversation version and settings. Same key, replay; changed key, discarded, so the same draft is never paid for twice.
- **Five local routes**: `/predict` for suggestions, `/history` for your own past messages, `/beacon` for diagnostics, `/usage` for the ledger, `/models` for the settings list.
- **Layout**: the suggestion layer sits inside the composer; wrapping and clipping are the Host's job.

Details in [Architecture](docs/ARCHITECTURE.md) and [Protocol](docs/PROTOCOL.md).

## Tests

336 unit checks and 101 browser scenarios, both in CI. The scenarios cover the real rhythms: fast typing, pausing for a suggestion, cancelling, switching Sessions, long-text layout.
```bash
npm test                          # 336 offline unit checks (including client.js freshness)
npm run test:ui                   # 101 browser scenarios (bundled simulator)
npm test -- --filter=transcript   # run one behaviour
npm test -- --list                # list every case
```

The live-machine scripts, audit probes and the simulator live in `dev/`; see [Development](docs/DEVELOPMENT.md).

## Limitations

- **A Session the Host has not loaded**: no context, so next-message and history have nothing to work from; completion still works.
- **One- or two-character drafts**: mostly guesswork, and usually a whole short sentence.
- **Length ceiling**: suggestions clip at three lines, because the composer only grows that far.

## Diagnostics

Start with `<profile>/composer-quill.log`; one JSON object per line.

- `request` / `cache-hit` / `cache-miss`: whether a model was actually called; a miss records what went into the key.
- `result`: how many candidates came back; failures read `skipped` / `empty-thread` / `wrong-language`.
- `empty-reply`: the model returned nothing, with the cap and finish reason that were in force.
- `hydrated`: a stored suggestion was reused.
- `next-ungrounded` / `next-empty`: candidates unrelated to the Session, or none left.
- `model-override` / `reasoning-setting`: a model or thinking level chosen in settings was applied.
- `dock-state`: the full UI state at that moment — phase, candidate count, whether the draft was empty.

## License

[MIT](LICENSE)
