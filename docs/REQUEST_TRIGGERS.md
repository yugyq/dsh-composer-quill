# 补写请求的发起权

这份表回答一个问题：**谁有权发起一次模型调用**。

下表列出主要触发路径。排队和实际发送时都检查「仅手动」模式，只有快捷键和主动点击重试可以通过。发送前再次核对会话、编辑器正文、附件、模型设置和本输入框的组字状态。已排队的请求也受保护。若错过组字开始事件，带 isComposing 的输入可恢复保护，其他控件的组字结束事件不会解除保护。组字期间暂停预览与采纳。编辑器被替换后，旧节点的组字状态不再阻塞新节点。手动请求优先读取当前会话编辑器的实际正文。切换模型、语言、思考档位或模式会清掉旧建议和排队任务。自动模式下再按当前输入重新判断。已发出的模型调用无法收回。

撤销提示到期仅在自动模式下重新计算。一次客户端请求内，宿主仍可能因输出上限、思考参数不兼容或句子兜底而多次调用模型。用量账本按每轮模型调用累计。

> 适用版本：0.35.10
> 相关常量：`COMPOSE_DEBOUNCE_MS = 120`、`COVERED_DEBOUNCE_MS = 1200`、`RETRIGGER_INTERVAL_MS = 3000`、`CLIENT_TIMEOUT_MS = 20000`、`MIN_DRAFT_CHARS = 1`

宿主提供上传订阅时，输入框持有附件期间监听上传状态。即使文件名和大小不变，从上传中转为失败也会改变附件指纹，按现有下一句或补写规则重新判断是否发起请求。

## 五个发起方

| # | 发起方 | 触发时机 | 调用的形态 | 自身前置条件（代码实际写的） | 节流/延迟 |
|---|---|---|---|---|---|
| 1 | **打字防抖** | 草稿变化，或会话切换后草稿为空 | `request('compose', draft, false, covered ? COVERED_DEBOUNCE_MS : adaptive)` / `request('next', '', true)` | `enabled`、`sessionId !== null`、`!running`、`mode !== 'manual'`、`draft.trim().length >= 1`、`dismissedDraft !== draft`；先试 `hydrateStored()`，命中即不发 | `debounceMs`（默认 120），连续逐字输入时可延至 300；1–3 字至少等 450 ms；草稿仍在旧建议里时 1200 |
| 2 | **安全网** | 每 3000ms 轮询一次 | `request('compose', text)`（`force` 为 false） | 同上之外再加：`!composing`、`switchDraft` 已结算、`text !== lastRequested`、`dismissedDraft !== text`、store 未对本草稿处于非 idle、屏幕上建议不以本草稿为前缀 | 3000ms 轮询 |
| 3 | **失败重试** | store 进入 `phase==='error' && kind==='compose'` | `request('compose', draft)` | 仅自动模式且 `state.request.draft === draft`、`retriedFor !== draft`；**每份草稿一次** | 1200ms 后发 |
| 4 | **会话切换 / 回合结束** | `running` 由真变假 | `request('next', '', true)` | `enabled`、`draftEmpty`、`mode !== 'manual'`；先 `hydrateStored('next','')` | 立即（`force` 跳过 900ms 去重） |
| 5 | **手动触发** | 手动快捷键（默认 `Ctrl+Shift+Space`） | 空输入框：`request(ask.mode, ask.draft, true, 0, true)`（`manualAsk()` 决定 mode：空输入框 `next`，有草稿 `compose`） | `enabled`、`sessionId !== null`（**不看 `mode`**）；空/非空由 `manualAsk()` 决定 | 立即；`compose` 先写 `lastRequested` |

## `request()` 内部的五道闸门（顺序即优先级）

| 顺序 | 闸门 | 何时拦下 |
|---|---|---|
| 1 | `enabled` / `sessionId` | 关闭或未挂载会话 |
| 2 | `blockedUntil` | 预测返回 409 后等待 700ms × 2ⁿ，单次上限 15s，最多重试 6 次。耗尽后阻止相同输入自动重试 |
| 3 | `servedFromStore`（5s 内，`explicit` 时跳过） | 同一 `mode|draft` 刚被存储回答过 |
| 4 | 900ms 去重与 store 已有结果（`force` 时跳过） | 同一 `mode|draft` 在 900ms 内已发过；或 store 已有该草稿的 `ready`/`empty` |
| 5 | 已按 Esc（`explicit` 时跳过） | 手动以外的发起方，遇到同一份被 Esc 关掉的草稿 |

## 发起方之间的互斥

| 关系 | 现状 |
|---|---|
| 打字防抖 ⟷ 安全网 | **互斥**。安全网看到屏幕上建议以本草稿为前缀就跳过（S18 量到过重复调用） |
| 打字防抖 ⟷ 重试 | 重试 effect 的依赖里含 `draft`：打一个字就清掉那个 1200ms 定时器，随后 `state.request.draft !== draft` 让它直接返回——**打字即取消这次重试** |
| 重试 ⟷ 会话切换 | 回合结束会 `retriedFor = null`，下一轮重新给一次额度 |
| 手动 ⟷ 其它 | 手动不受 `mode` 限制，也不受 `dismissedDraft` 限制：`Esc` 关掉后，同一个键就是重新打开的唯一入口。空输入框发「下一句」，有草稿发「补写」 |
| 手动 ⟷ 安全网 | 手动会先写 `lastRequested`，安全网随后跳过 |
| 会话切换 ⟷ 打字防抖 | 切换时草稿变空，打字 effect 先于会话 effect 运行，所以「清空」分支里先查存储 |

## 已定的三条（不再讨论）

| 决定 | 含义 | 落地方式 |
|---|---|---|
| **① 手动不消耗重试额度** | 手动触发失败后，自动重试仍然会给一次 | 手动分支不写 `retriedFor`；行为与 0.31.31 一致 |
| **② error 优先** | 同一草稿先失败、后得到「没什么可补」，屏幕上保留失败原因 | `streamDone` 在 `phase==='error'` 且 `reason==='unchanged'` 时直接返回；真实结果（ready）仍然会覆盖 error；有两条单测守着 |
| **③ 打字取消重试保持现状** | 用户一动手，那次待发的重试就作废——人的意图比机器的新 | 不改代码，只记录 |

## 手动失败要不要额外提示

**结论：不额外提示。** 理由：

- 由 ①，手动失败后自动重试仍会跑一次，用户在 1.2 秒内会看到状态从「建议失败」回到「补写中…」
- 由 ②，如果重试也失败，屏幕上会稳定显示「建议失败：<原因>」
- 若再叠一个「手动补写失败」的提示，1.2 秒内会连跳三种文案，噪音大于信息

现有的错误行已经覆盖了这条路径；真正缺失的是**区分失败来源**（手动/自动），而这对用户没有决策价值——他要的是「再试一次」，不是「哪条路径失败」。

## 尚未定的事

- `empty` 之后又采一次并失败，屏幕上从「没东西可补」跳成「建议失败」：按 ② 这是对的，但两次结论之间的转换没有任何过渡，用户可能没注意到
- 安全网 3000ms 与打字防抖 120ms 没有共同时间基准，靠 `lastRequested` 与「前缀覆盖」两条软判据合作，没有硬互斥锁
