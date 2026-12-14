# Quill for DeepSeek Harness

Quill adds inline suggestions to the composer in DeepSeek Harness (DSH). Pause mid-draft to see a continuation in grey. **Press Tab to add it to the draft. Use Undo in the composer header to take it back.**

[Install](#install) · [Quick start](#quick-start) · [Screenshot gallery](docs/DETAIL.md#界面预览) · [Changelog](CHANGELOG.md) · [中文](README.md)

![Quill in DSH, with the suggestion in the composer header and the continuation in grey](https://raw.githubusercontent.com/yugyq/dsh-composer-quill/main/docs/assets/composer-completion.png)

## Install

The compatibility declaration covers DSH 0.2.x starting with `0.2.1-rc.2` and all of 0.3.x, including prereleases and stable releases; `0.3.0-rc.2` is the version currently verified in practice. `0.4.0-0` and above require later explicit support. On desktop, open **Plugins** in the sidebar, choose **Add plugin**, and enter `dsh-composer-quill`. You can also run the command below.

```bash
dsh plugin --profile desktop add dsh-composer-quill
```

After installation or an update, quit DSH fully and reopen it. Quill is a third-party plugin. [npm](https://www.npmjs.com/package/dsh-composer-quill)

## Quick start

1. Open a new session, select a configured model, and type “Help me sort through this build log. First list the failed steps, then”.
2. Pause until grey text appears. Press `Tab` or click the accept action on the right side of the composer header to add it to your draft.
3. Choose **Undo** in the header to restore the draft as it was just before acceptance, including line breaks and your latest keystrokes. Review the draft and send it when you’re ready.

When several panes are open, clicking a suggestion applies it to the composer in that pane.

With a draft in the composer, you can also press `Ctrl+Shift+Space` to request a continuation. Quill uses the current session’s model by default. You can choose a different model in Quill settings.

## Use it in the composer

| Task | Where it appears | What accepting does |
| --- | --- | --- |
| Continue a draft | Pause mid-draft to see the remaining text in grey. | Adds the remaining text to your draft. |
| Rewrite a draft | The composer header offers a rewrite only after final validation. | Replaces the draft with the revision. |
| Ask a follow-up | An empty composer can offer candidates after a turn ends or when you return to a session with conversation history. | Puts your chosen candidate into the empty draft. |
| Complete from history | Start typing the opening of an earlier message you sent in the current session. | Appends the remaining text from history without calling a model. |

The composer header shows how to get started in a blank new session. Loading, suggestions, retry, and undo appear in the same spot. It stays attached to the top of the composer even when host items such as task progress appear above it.

| Key | Effect |
| --- | --- |
| `Tab` | Accept the current suggestion into the editable draft. |
| `←` `→` | Cycle through next-message candidates when several are available. |
| `Esc` | Dismiss the current suggestion. Use the manual shortcut to ask again for the same draft. |
| `Ctrl+Shift+Space` | Request a suggestion now. With an empty composer, it asks for the next message. With a draft, it asks for completion. |

Change the accept, dismiss, and manual request shortcuts in **Settings → Quill → Shortcuts**. Quill waits for the input method to finish composing. Dismiss a suggestion with Esc before using Tab for focus navigation.

## Settings and usage

Open **Settings → Quill** to toggle Next message and Completion independently. In manual mode, use the shortcut or click Retry. Acceptance and failure never trigger a new request automatically. A single request may require multiple model calls, each counted in Usage. Input totals include cache reads and writes. Estimates apply per call and older amounts stay unchanged. Quill saves calls and acceptances promptly in the background. A forced shutdown can still interrupt a write. Usage shows today's and lifetime calls, tokens, estimated costs, and recent acceptance activity by session.

If a draft stops mid-phrase or mid-list, Quill asks the model to finish that part first. It can remove a separate trailing thank-you or an unsupported word or character limit from a generated continuation. This cleanup leaves the original draft intact.

![Quill settings in DSH, showing the suggestion switches and shortcuts in Chinese](https://raw.githubusercontent.com/yugyq/dsh-composer-quill/main/docs/assets/settings.png)

<details>
<summary>All settings and defaults</summary>

| Setting | Default | Meaning |
| --- | --- | --- |
| Next message | on | Suggests a follow-up in an empty composer with conversation history. |
| Completion | on | Continues or rewrites the draft. |
| Keyboard: accept / dismiss / manual | `Tab` / `Esc` / `Ctrl+Shift+Space` | Recordable. Quill asks for confirmation before saving a non-default shortcut. |
| Mode | automatic | In manual mode, request model suggestions with the shortcut. |
| Ignore limit | 1 ignore | After consecutive dismissals, Quill temporarily offers only tail completions. One acceptance restores rewrites. Off / 1 / 2. |
| Capture suggestion tails | Off | Records up to 60 characters of the suggestion tail and its ID locally. The log rotates at 8 MB and keeps one backup. |
| Language | follow system | Sets the suggestion language. A draft in another language may receive a whole-draft translation. |
| Model used by the plugin | follow the session | Select a separate model from the routes configured in DSH. |
| Thinking | off | A higher level may raise latency and cost. |
| Pause | 120 ms | Pause before an automatic completion, 80–2000 ms. Drafts of 1–3 characters wait at least 450 ms. With the default setting, steady typing on longer drafts can extend the pause to 300 ms to avoid requesting each partial draft. |
| Timeout | 20000 ms | Browser wait of 3000–60000 ms. Streaming resets this timer on each event. The host also limits a request to 30 seconds. |

</details>

## Privacy and troubleshooting

For bug reports, use **Settings → Quill → Diagnostics** to copy the versions, client revision, install source, and load status. If Quill settings are missing, include your DSH and Quill versions and how you installed the plugin.

Model requests use the route configured in DSH and may include your draft, relevant conversation, and supported attachments. If the first completion is unusable, Quill may request a follow-up sentence with the same attachment content. The provider may charge again for text and images. Quill masks common credential patterns in filenames and text excerpts. Images are sent without redaction. Browser storage retains appended text and next-message candidates. The local host cache can still contain full rewrites. Remove private details before sharing logs. [Security notes](SECURITY.md) · [Logging and development](docs/DEVELOPMENT.md) · [Report an issue](https://github.com/yugyq/dsh-composer-quill/issues)

## Develop

CI runs offline unit tests and browser scenarios for streaming completion, keyboard acceptance, undo, session switching, and narrow layouts.

```bash
npm test          # Offline unit tests
npm run test:ui   # Browser regression scenarios
```

Browser tests require the simulator dependencies, Python Playwright, and Chromium. [Development](docs/DEVELOPMENT.md) · [Architecture](docs/ARCHITECTURE.md) · [Protocol](docs/PROTOCOL.md) · [MIT license](LICENSE)
