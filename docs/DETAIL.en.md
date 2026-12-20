# Quill at a glance

While you write in DeepSeek Harness (DSH), pause for a moment and Quill completes the next part in grey. It can also preview a whole-draft rewrite above the composer, predict your next message after a turn, or continue a message you already sent in the current session.

Press `Tab` to add a suggestion to your draft, or `Esc` to dismiss it. Accepted text stays editable and you remain in control of sending the message.

English | [中文](DETAIL.md)

## Animated demo

This recording shows the real DSH interface in English. Type a draft, pause for a grey completion, press `Tab` to accept it, then choose **Undo** to restore the original draft and bring the suggestion back.

![Animated demo: typing a draft, accepting a grey completion with Tab, then undoing it](assets/en/demo.gif)

## Screenshots

These captures come from DSH using test drafts and sample conversation content. All interface text below is in English.

### Idle

An empty composer keeps a hint in its header. Completing, showing a suggestion, retrying, and undoing all use the same position.

![An empty new session keeps the composer header and invites you to start drafting](assets/en/composer-idle.png)

### Completion and undo

After a pause, the remaining suggestion appears in grey. Accepting it shows **Undo** in the same header and restores the earlier draft.

![A streamed completion: the draft is dark and the suggested continuation is grey](assets/en/composer-completion.png)

![Undo in the composer header after accepting a completion](assets/en/composer-accepted.png)

### Next message

After a turn, an empty composer can predict your next message and offer several candidates. Use the left and right arrow keys to switch between them, then press `Tab` to accept.

![A predicted next-message candidate with its position and switch hint](assets/en/composer-next.png)

### Rewrite and history

Whole-draft rewrites are previewed in the header while the original draft remains in the composer. History completion continues a message you sent earlier in this session and labels the source in the hint.

![A rewrite preview above the original draft](assets/en/composer-rewrite.png)

![A history completion in grey with a hint naming history as the source](assets/en/composer-history.png)

### Settings

Open **Settings → Quill** to toggle **Next message** and **Completion**, change shortcuts, choose a model, and review usage. The **Diagnostics** section copies the version and load status when you need to report a problem.

![Quill settings showing the suggestion switches and shortcuts](assets/en/settings.png)

## Related documentation

[Install and full settings](../README.md) · [中文说明](DETAIL.md) · [Changelog](../CHANGELOG.md) · [Development guide](DEVELOPMENT.md)

[Architecture](ARCHITECTURE.md) · [Protocol](PROTOCOL.md) · [Request triggers](REQUEST_TRIGGERS.md) · [Request state machine](REQUEST_STATE_MACHINE.md) · [Regression checklist](REGRESSION.md) · [Prompt review](PROMPT_REVIEW.md)
