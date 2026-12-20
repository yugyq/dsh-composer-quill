## English

- Next-message predictions now use the empty composer’s native placeholder when available. Press Tab to insert the suggestion or Esc to restore the original hint. Predictions no longer disappear behind a closed navigation drawer in narrow windows. Draft completion and rewrite previews keep their existing presentation.
- Closing a dialog without an animation now restores the current suggestion once the last blocking dialog is gone. No extra model request is needed.
- Long next-message predictions wrap in the suggestion bar so you can read the ending even when the composer cuts off the grey text. Short predictions stay on one line when space allows.
- Quill pauses previews and acceptance during IME composition and rechecks composition before sending queued requests. Replacing the editor mid-composition no longer blocks automatic or manual suggestions. Disabling the plugin now removes the suggestion layer together with the dock.

## 简体中文

- 下一条消息预测优先显示在空输入框的原生占位位置。按 Tab 写入草稿，按 Esc 恢复原提示。修复窄窗口收起导航栏后灰字可能消失的问题。已有草稿的补写和改写预览保持原有显示方式。
- 修复弹窗无动画关闭后灰字不恢复的问题。最后一层遮挡消失后恢复仍然有效的建议，不额外请求模型。
- 长预测在上方建议栏自动换行，即使输入框灰字被截断，采纳前也能看清结尾。空间足够时，短预测仍保持单行。
- 组字时暂停建议预览与采纳，发送排队请求前再次检查组字状态。修复组字中途替换输入框后自动补写与手动请求失效的问题。停用插件时，灰字图层和建议栏同步移除。
