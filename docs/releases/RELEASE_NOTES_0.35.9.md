[English](#user-content-english) · [简体中文](#user-content-简体中文)

<a name="english"></a>
## English

- If the session stays unavailable (409), Quill retries a prediction at most six times after the initial request. Once retries stop, request a suggestion manually, edit the draft or reopen the session.
- Fixed a Chinese completion that could reverse an instruction to make a full backup first.
- Open Suggestion activity under Usage to review visible suggestions, acceptance, dismissals, manual follow-through and plugin undos over 24 hours, 7 days or 30 days.
- Check first-response latency and cancelled streams. Results use retained local records from 0.35.8 onward. No suggestion text capture or remote analytics service is required.

<a name="简体中文"></a>
## 简体中文

- 会话持续未就绪（409）时，「下一句」和「补写」首次请求后最多自动重试 6 次。停止后可手动请求、编辑草稿或重新打开会话。
- 修复中文补写可能颠倒「先做完整备份」顺序的问题。
- 在「用量」中展开「建议表现」，可按近 24 小时、7 天或 30 天查看展示、采纳、忽略、手动跟写和插件撤销。
- 新增模型首段延迟和流式请求取消统计。仅使用本机保留的 0.35.8 及以后版本记录，无需打开片段记录，不上传统计数据。
