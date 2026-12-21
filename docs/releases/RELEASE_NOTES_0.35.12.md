[English](#user-content-english) · [简体中文](#user-content-简体中文)

<a name="english"></a>
## English

- Quill stays aligned with the input box when a reply starts or the goal bar appears or disappears.
- Accepting a completion preserves inline files and quoted messages, even with the cursor in the middle of the draft. Undo removes only the added text. Quill skips whole-draft rewrites when the draft contains references.
- Selecting text pauses acceptance by Tab or click, including history completions and rewrites. Collapse the selection to accept a suggestion that is still current.
- When the current conversation’s `/` or `@` menu is open, DSH handles Tab, Shift+Tab, Enter, Escape and the arrow keys. Menus in other conversations do not block acceptance.
- While DSH locks the input box to submit a message or run a command, Quill clears suggestions and blocks acceptance and undo. Late responses cannot change the submitted draft or count as accepted.

<a name="简体中文"></a>
## 简体中文

- 修复回复开始、目标进度条出现或消失时，提示栏偏离输入框的问题。
- 光标在句中采纳补写后，文件引用和聊天引用保持原样。撤销只移除新增文字。含引用的草稿暂不提供整段改写。
- 选中文字时，按 Tab 或点击建议都不会覆盖选区。历史补全和整段改写同样受保护。取消选区后，仍然有效的建议可以继续采纳。
- 当前会话打开 `/` 或 `@` 菜单时，Tab、Shift+Tab、Enter、Esc 和方向键交给 DSH 处理。其他会话的菜单不影响采纳。
- DSH 提交消息或执行命令并锁定输入框时，续笔清除建议，暂停采纳和撤销。迟到的建议不会改动提交中的草稿或被记为已采纳。
