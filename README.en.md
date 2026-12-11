# Quill for DeepSeek Harness

Pause while typing in DeepSeek Harness (DSH) to get a continuation. Quill can also rewrite a draft or suggest what to say after a conversation turn. [中文](README.md)

![Quill in DSH, with the suggestion in the composer header and the continuation in grey](https://raw.githubusercontent.com/yugyq/dsh-composer-quill/main/docs/assets/composer-completion.png)

## Install

Requires DSH `>=0.2.1-rc.2 <0.3.0`. Enter `dsh-composer-quill` in **Settings → Plugins → Add plugin**, or run:

```bash
dsh plugin --profile desktop add dsh-composer-quill
```

After installation or an update, quit DSH fully and reopen it. Model-backed suggestions use the current session's model by default. Quill settings let you choose a model separately. Quill is a third-party plugin. [npm](https://www.npmjs.com/package/dsh-composer-quill) · [Changelog](CHANGELOG.md)

## Use it in the composer

| Task | Where it appears | What accepting does |
| --- | --- | --- |
| Continue a draft | Pause mid-draft to see the remaining text in grey. | Adds the remaining text to your draft. |
| Rewrite a draft | When a rewrite is available, the composer header previews the revised draft. | Replaces the draft with the revision. |
| Ask a follow-up | An empty composer can offer candidates after a turn ends or when you return to a session with conversation history. | Puts your chosen candidate into the empty draft. |
| Complete from history | Start typing the opening of an earlier message you sent in the current session. | Appends the remaining text from history without calling a model. |

The composer header keeps its place and explains how to get a suggestion when idle. Loading, suggestions, retry, and undo appear in the same spot. Press Tab or click the action on the right to accept, then choose **Undo** to restore the original draft. You send the message yourself. [More screenshots](docs/DETAIL.md#界面预览)

| Key | Effect |
| --- | --- |
| `Tab` | Accept the current suggestion into the editable draft. |
| `←` `→` | Cycle through next-message candidates when several are available. |
| `Esc` | Dismiss the current suggestion. Use the manual shortcut to ask again for the same draft. |
| `Ctrl+Shift+Space` | Request a suggestion now. With an empty composer, it asks for the next message. With a draft, it asks for completion. |

Change the three shortcuts in **Settings → Quill → Shortcuts**. Quill waits for the input method to finish composing. Dismiss a suggestion with Esc before using Tab for focus navigation.

## Settings and usage

Open **Settings → Quill** to toggle Next message and Completion independently. Manual mode makes model-backed suggestions available through the shortcut. Usage shows today's and lifetime calls, tokens, estimated costs, and recent acceptance activity by session.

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
| Pause | 120 ms | Pause before an automatic completion, 80–2000 ms. Drafts of 1–3 characters wait at least 450 ms. |
| Timeout | 20000 ms | Per-request timeout, 3000–60000 ms. |

</details>

## Privacy and troubleshooting

For bug reports, use **Settings → Quill → Diagnostics** to copy the versions, client revision, install source, and load status.

Model requests use the route configured in DSH and may include your draft, relevant conversation, and supported attachments. The suggestion cache, usage ledger, and diagnostic log are stored locally. The suggestion cache contains suggestion text. Remove private details before sharing logs. [Security notes](SECURITY.md) · [Logging and development](docs/DEVELOPMENT.md) · [Report an issue](https://github.com/yugyq/dsh-composer-quill/issues)

## Develop

CI runs 336 unit checks and 101 browser scenarios, covering streaming completion, keyboard acceptance, undo, session switching, and narrow layouts.

```bash
npm test          # 336 offline unit checks
npm run test:ui   # Browser regression scenarios
```

Browser tests require the simulator dependencies, Python Playwright, and Chromium. [Development](docs/DEVELOPMENT.md) · [Architecture](docs/ARCHITECTURE.md) · [Protocol](docs/PROTOCOL.md) · [MIT license](LICENSE)
