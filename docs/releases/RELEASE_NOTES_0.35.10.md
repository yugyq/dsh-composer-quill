[English](#user-content-english) · [简体中文](#user-content-简体中文)

<a name="english"></a>
## English

- The plugin now uses Quill in both languages. The settings and marketplace explain that next-message predictions suggest what you might send after a turn. The package name and shortcuts are unchanged.
- Quill hides explicit skip signals and malformed rewrite markers, including those preceded by extra colons. It avoids a second request after an explicit skip or an exact echo of a draft ending in sentence punctuation.
- Suggestions that may repeat your draft wait for validation. The same applies to selected English instructions about analysis only, running tests, backup order, disabled settings, verbatim text and review-only drafts. These suggestions may appear later.
- English completion preserves comparisons such as “between fetch and push” and some negated lists. It also checks for suggestions to run pytest or temporarily enable a setting against your instructions.
- Fixed unwanted spaces in some English units and capitalization terms, such as `centi` + `meters`. Updated both settings screenshots and the README badges.

<a name="简体中文"></a>
## 简体中文

- 中英文界面统一使用 Quill。设置和插件市场明确说明，回合结束后会预测你可能发送的下一条消息。包名和快捷键保持不变。
- 隐藏明确的跳过信号和异常改写标记，包括前面多出冒号的情况。模型明确跳过，或原样返回带句末标点的草稿时，不再请求额外一句。
- 疑似重复草稿的建议会等到校验完成后再显示。部分明确要求只分析、禁止运行测试、先备份、保持禁用、保留原文或仅供审阅的英文指令也会等待校验，建议可能稍晚出现。
- 英文补写可保留 “between fetch and push” 等比较项和部分否定并列短语，并检查是否违反要求追加运行 pytest 或临时启用设置的指令。
- 修复部分英文计量单位和大小写用语中多余的空格，例如 `centi` 接 `meters` 会组成 `centimeters`。同步更新中英文设置截图和 README 徽章。
