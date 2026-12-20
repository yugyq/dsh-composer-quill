# Quill 概况

在 DeepSeek Harness（DSH）里写到一半，停顿片刻，Quill 会用灰字接上后文。它也可以在输入框上沿预览整段改写，或在对话回合结束后预测你的下一条消息。输入自己在当前会话发过的消息开头，也能从历史消息接着写。

按 `Tab` 把建议写入草稿，按 `Esc` 关闭建议。采纳后可在输入框上沿撤销，发送消息仍由你操作。

## 界面预览

以下画面取自 DSH 实机，使用测试草稿和示例对话。

### 演示动图

这段录屏使用真实的中文 DSH 界面：输入草稿后停顿，灰字补写出现；按 `Tab` 采纳，再点「撤销」即可恢复原草稿，并让补写建议重新出现。

![动图演示：输入草稿、用 Tab 采纳灰字补写，再撤销恢复原草稿](assets/demo.gif)

### 空闲时

空输入框的上沿保留一条提示。补写中、建议和撤销都在同一位置显示。

![空白新会话保留输入框上沿，提示输入草稿后可补写](assets/composer-idle.png)

### 补写与撤销

停顿后，建议的剩余文字以灰字出现。采纳后，上沿原位显示「撤销」，可以恢复采纳前的草稿。

![模型补写，输入框中深色是原稿，灰字是建议](assets/composer-completion.png)

![采纳后右上角的撤销入口](assets/composer-accepted.png)

### 下一条消息预测

已有对话的空输入框可以预测你的下一条消息，并可能出现多条候选。按左右方向键切换，按 Tab 采纳。

![下一条消息的预测候选、当前序号和切换提示](assets/composer-next.png)

### 改写与历史续写

整段改写在上沿预览。历史续写在当前会话匹配以前发过的消息，用灰字接上后文。

![上沿预览整段改写，输入框内仍显示原草稿](assets/composer-rewrite.png)

![历史续写用灰字接上后文，快捷提示注明历史来源](assets/composer-history.png)

### 设置

在 **设置 → Quill** 可以开关「下一条消息」和「补写」、更改快捷键、选择模型和查看用量。遇到加载问题时，可以在「诊断信息」复制版本和加载状态。

![Quill 设置页的建议开关和快捷键](assets/settings.png)

## 相关文档

[安装与完整设置](../README.zh.md) · [English gallery](DETAIL.en.md) · [版本记录](../CHANGELOG.md) · [开发指南](DEVELOPMENT.md)

[架构](ARCHITECTURE.md) · [接口与流式协议](PROTOCOL.md) · [请求触发](REQUEST_TRIGGERS.md) · [请求状态机](REQUEST_STATE_MACHINE.md) · [回归清单](REGRESSION.md) · [提示词评审](PROMPT_REVIEW.md)
