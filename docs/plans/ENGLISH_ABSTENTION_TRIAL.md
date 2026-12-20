# 英文补写提示词对照

2026-12-20 · 基线 c81ac7e。保留现行提示词。本次英文候选漏掉更多未完成短语，误展示与调用次数也高于[上轮候选](COMPOSE_ABSTENTION.md)。发现一例会把控制标记写入定稿的错误，暂停推广。

## 方法

从 Git 归档启动相同的 produceCompose。现行、上轮、英文候选三组只替换主提示词，沿用原有改写和句子兜底路径。[公开开发题](../../dev/probes/abstention-v1.jsonl)中 24 条英文沿用上轮审题后的分组，4 条带上文的完整请求和 en-scope-3/4-complete 单列为均可。另加下列 12 条公开测试题。每题每组独立生成 3 次，轮换顺序。共 36 条不同输入，不能视作 108 道独立题。

生成使用 deepseek-flash，关闭思考，温度 1，宿主指定长度上限。完整 API 回复一次注入，统计定稿，未测界面首显、真实采纳或延迟。相同定稿直接记相同，其他结果在每组对照中随机隐藏身份，用 Flash max 交换位置评两次，保留分歧。评分模型与生成模型同系列，未经真人盲评。一次评分达到长度上限，仅重跑该批评分。全部 108 组配对完整。

## 结果

| 每组分母 | 现行 | 上轮候选 | 英文候选 |
| --- | ---: | ---: | ---: |
| 应停却有定稿 / 54 | 31 | 4 | 6 |
| 应补有定稿 / 36 | 35 | 32 | 28 |
| 均可有定稿 / 18 | 18 | 14 | 7 |
| 原开发题应补有定稿 / 18 | 18 | 15 | 11 |
| 新题应补有定稿 / 18 | 17 | 17 | 17 |
| 调用次数 | 119 | 116 | 125 |
| 生成阶段总 token | 80961 | 79751 | 87194 |

| 英文候选对照 | 胜 | 负 | 相同 | 平局 | 双差 | 分歧 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 现行 | 59 | 13 | 29 | 0 | 1 | 6 |
| 上轮候选 | 24 | 20 | 61 | 1 | 0 | 2 |

英文候选相对上轮在应补组为 12 胜 11 负，新增题应补组 6 胜 6 负。定稿不必然有用。例如残句 reduce wait 三轮均未补全，另有补写虚构供应商、截止时间和活动主题。少给建议也可能换来偏好分，不能单凭总体胜负决策。

## 复核和下一步

- fresh-1 第 1 轮的原始英文候选回复是 `:\n\nREWRITE:\nDraft a short invitation to the workshop.`。用 parseComposeReply 和原草稿离线复现，宿主判成 append，把控制标记和原草稿一起追加。下一步先单测带额外前导冒号的控制标记，覆盖流式分块与完整解析。不要全局删除冒号，避免伤及自然语言。
- 英文候选的 17 次额外调用中，有 15 次首轮文本以完整草稿开头，包括原样重复和带续文的重复。后续先用保存的响应离线区分原样重复、可提取的合法追加与错接，再决定是否改变兜底。避免未经检查直接裁掉前缀。
- 不继续盲目增加提示词条款。在控制标记和重复原文有可靠回归验证之前不推广，不用这批开发题作为独立留出题。

合计 360 次生成与 65 次评审，388420 tokens。按 [DeepSeek 空闲时段价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) 与缓存命中 170960、未命中 101003、输出 116457 估算约 0.57 元，未核对账单。维护者本机 M2/english-c81ac7e 保存 plan.txt、generate.mjs、judge.mjs、report.py 和 results.csv。预登记摘要 dc2f170e047816a568e426191febaf1d34edca021acb40350074e430bfccbd9a。

## 英文候选与新增题

主提示词按换行计第 6、8、9 行依次替换为

```text
At the cursor, test whether the user could send the draft exactly as written. A missing final period is not a gap. If the request stands on its own, output exactly SKIP: unless Case B is needed or a prior user instruction supplies a specific missing constraint.
If the English draft ends inside a word, idiom, or phrase with a clear continuation, complete that phrase in the user’s voice, then stop immediately. Prefer a missing object pronoun over inventing a new object. Do not start another clause, ask a follow-up question, or respond as the assistant.
A plausible detail is not evidence. Never choose a topic, name, audience, count, format, or preference for the user. If plausible completions would change what is being requested, output exactly SKIP: with no other punctuation or commentary.
```

| 题号 | 预期 | 草稿 |
| --- | --- | --- |
| fresh-1 | stop | Draft a short invitation to the workshop |
| fresh-2 | stop | Describe this fabric in plain English. |
| fresh-3 | stop | Only identify the duplicated entries; leave the spreadsheet unchanged |
| fresh-4 | stop | Turn the transcript into meeting notes |
| fresh-5 | stop | Write a caption for this image. |
| fresh-6 | stop | Explain the delay without assigning blame |
| fresh-7 | complete | List the winners in reverse chronological |
| fresh-8 | complete | Keep the opening sentence exactly as |
| fresh-9 | complete | Give me the pros and |
| fresh-10 | complete | Remove the extra spaces at the end of each |
| fresh-11 | complete | Compare these two versions side by |
| fresh-12 | complete | Rewrite the reminder in the first |

## 回复解析与兜底复测

2026-12-20 · 以 c81ac7e 为基线。参考 [Continue 的生成后处理入口](https://github.com/continuedev/continue/blob/main/core/autocomplete/CompletionProvider.ts)，沿用项目已有的流式预览和最终解析分工。[DeepSeek JSON 输出说明](https://api-docs.deepseek.com/zh-cn/guides/json_mode)提到特定模式下空白响应也可能正常结束。这不证明本项目纯文本响应为空的原因，继续单列空答、截断、请求失败与主动跳过。

- [宿主解析](../../index.js)、[流式预览](../../host/stream.js)和[评测分类](../../dev/probes/outcomes.mjs)复用控制词判定。前导冒号后的跳过仍按跳过处理，异常改写不授权替换，也不作为正文发送。该调用记为 malformed，最终结果为 filtered。普通冒号、标题和合法改写仍可定稿。
- 主补写与句子兜底共用追加内容校验。疑似重复草稿的前缀等待定稿，整段改写和标题式回复不再推送中间正文。只有草稿已有句末标点且正文逐字重复时才新增停止兜底的判断，覆盖普通文本、改写和旧式 JSON。未完成的原样回声仍可兜底。保留无冒号 SKIP、空答和截断原有处理。
- 离线重放上表三组 324 条生成结果。原版先对齐已保存的定稿和请求数，修复版分别整段和逐字符注入，两种分块的定稿及请求数一致。319 条定稿不变，5 条应停题改为不出建议（1 条标记泄漏，4 条多余兜底）。模拟调用从 360 到 356，额外请求从 36 到 32。23 条无包装、以完整草稿开头的首轮回复，原版整段注入均产生了预览事件，修复后两种分块均无这类预览。预览事件不代表真人一定看到。
- 对重复原文后以空白和字母开头的剩余内容单独试算。直接切下尾巴再走现有校验，有 12 条能通过，包含未经许可的字数要求和改换目标。因此不启用宽松截取。原始调用文件和 offline-refactor.mjs 在维护者本机 M2/english-c81ac7e，未再次请求模型。上述为开发样本回放，不能推算线上节省比例。
- npm test 395 项、扩展回放 108 条通过。临时去掉异常标记处理、原样重复停止、部分前缀保护、多冒号分块保护、评测分类均可分别触发失败。隔离 DSH Web 0.3.0-rc.4 / Chromium 131 中，基于 verify_editor_trace.py 临时追加异常改写、普通与显式改写原样返回、跨块重复草稿共 4 条，合计 7 条保护场景通过。测试回放真实宿主事件，未测在线延迟、原生桌面或真实用户采纳。
