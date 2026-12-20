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
