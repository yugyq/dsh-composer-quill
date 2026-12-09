# 续笔概况

续笔在 DeepSeek Harness（DSH）的输入框里补写草稿，也能改写整段内容、建议下一句，或从你在当前会话发过的消息里续写。默认按 `Tab` 写入草稿，按 `Esc` 关闭建议。发送消息仍由你操作。

在 **设置 → 续笔** 可以分别开关「下一句」和「补写」、更改快捷键、选择模型和查看用量。安装与完整设置见 [使用指南](../README.md)。

## 界面预览

以下画面取自 DSH 实机，使用测试草稿和示例对话。

### 空闲时

续笔 0.33.29 在输入框上沿显示一条轻提示。开始补写、有建议或可撤销时，内容在同一位置切换。

![空白新会话保留输入框上沿，提示输入草稿后可补写](assets/composer-idle.png)

### 补写与撤销

停顿后，建议的剩余文字以灰字出现。采纳后，上沿原位显示「撤销」，可以恢复采纳前的草稿。

![模型补写，输入框中深色是原稿，灰字是建议](assets/composer-completion.png)

![采纳后右上角的撤销入口](assets/composer-accepted.png)

### 下一句

已有对话的空输入框可以显示候选。按左右方向键换候选，按 Tab 采纳。

![下一句候选、当前序号和切换提示](assets/composer-next.png)

### 改写与历史续写

整段改写在上沿预览。历史续写在当前会话匹配以前发过的消息，用灰字接上后文。

![上沿预览整段改写，输入框内仍显示原草稿](assets/composer-rewrite.png)

![历史续写用灰字接上后文，快捷提示注明历史来源](assets/composer-history.png)

### 设置

![续笔设置页的建议开关和快捷键](assets/settings.png)

## 开发文档

| 文档 | 内容 |
| --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 组件划分、请求生命周期、状态机、三层缓存、并发与节流、失败降级、关键不变量、安全与隐私、已知限制 |
| [PROTOCOL.md](PROTOCOL.md) | 五条路由的请求/响应、SSE 帧规范与四种时序、状态码表、客户端约定、契约变更规则 |
| [REGRESSION.md](REGRESSION.md) | 真实对话回归清单：语料从哪来、七项判据、发版前的跑法与第一次真跑的结果 |
| [REQUEST_STATE_MACHINE.md](REQUEST_STATE_MACHINE.md) | 请求闸门的编号、判据、事实来源与副作用，以及一次请求会经过哪些闸门 |
| [REQUEST_TRIGGERS.md](REQUEST_TRIGGERS.md) | 什么时候发请求：停顿、按键、切会话、重试各走哪条路 |
| [PROMPT_REVIEW.md](PROMPT_REVIEW.md) | 提示词评审清单：改提示词前逐条勾的标准，含每条挡的是哪次事故、怎么验 |
| [DEVELOPMENT.md](DEVELOPMENT.md) | 目录结构、安装与重启要求、三层测试怎么跑、日志与排障、发布清单、常见的坑 |
| plans | 已完成的拆分与预算方案（历史记录，不代表当前实现；只在本仓库里，不随 npm 包发布） |
| releases | 0.31.19 起的 release notes（同上） |
