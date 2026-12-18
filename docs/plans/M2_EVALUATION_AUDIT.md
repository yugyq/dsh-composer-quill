# M2 补写评测审查与实施顺序

2026-12-18 · 对照提交 40a3453 · 续笔 0.35.9 · 仅审查和离线验证。关联[整体重构计划](PLAN_QUILL_REFACTOR.md)、[开发集与留出集](QUILL_BASELINE.md#正式开发集与留出集)、[预测轨迹](PREDICTION_EVIDENCE.md)。

**决策**　保留现有回放和浏览器模拟器。做在线比较前先修复重复试验错配、丢失失败记录与隐式语料回退。再补英文负例和同一案例的浏览器轨迹。暂不改补写策略、统计面板或默认模型。下文保留审查时的原始发现，首批修复和复测见文末。

## 1. 已复核的基线

| 路径 | 实测与适用范围 |
| --- | --- |
| [replay.mjs](../../dev/probes/replay.mjs) | 90 项各重复两次，通过。覆盖真实请求判定和宿主 produceCompose，使用固定模型帧。21 项多次输入，但后一次都在上次计时到期前。46 项配置多个帧，其中 15 项因请求被挡住而不消费帧。不能代表在途改稿和断流。 |
| [verify_prediction_traces.py](../../dev/verify/verify_prediction_traces.py) | 双跑每轮 26 个检查点一致，持续 409 的 S118 通过，移除过期保护后能检出迟到污染。脚本使用模拟时钟，记录检查点时去掉时刻，不构成真实可见延迟。与上面的 90 项没有逐项配对。 |
| [prediction-rounds.mjs](../../dev/probes/prediction-rounds.mjs) | 并行同键、即时重挂载及下一代次合计生成两次。近义候选保留两条，单例不足以决定上线去重策略。 |

开发集全部为 compose。应补写 30 项均有定稿。应沉默 30 项全部是请求前条件，模型调用为零，因此没有检验“允许请求但模型应主动沉默”。易误解组中文 19 项中有 12 项应拦截，英文 11 项均应放行。固定文本的严格相等适合回归，不能作为开放式补写的唯一正确答案。30 项留出正文未读取，仅沿用公开清单校验。

## 2. 会影响决策的风险

### 优先修复：失败后可能配错轮次

[regress.mjs](../../dev/probes/regress.mjs) 循环里有 serial，输出行没有保存它。[score.mjs](../../dev/probes/score.mjs) 不传递轮次。[coverage.mjs](../../dev/probes/coverage.mjs) 先过滤失败，再按出现顺序生成编号，只遍历双方共有的键。两个版本某一侧少一条，之后的结果可能错位。

以下用临时文件对现有 coverage.mjs 实测。每行使用同一 id、不同 trial。分数不超过 2 计入严重问题。

| 轮次 | A 基线 | B 候选 | 正确处理 |
| --- | --- | --- | --- |
| 1 | 5 | 评分失败 | 单列 B 失败，不做质量配对 |
| 2 | 1 | 2 | 配对，两边各有一个严重问题 |

脚本实际输出 A 为 0/1、B 为 1/1，正确值应为双方各 1/1。若 B 两轮全失败，脚本显示 0/0 = 0.0%，应显示无可比较样本。现有脚本能区分共同展示、单边展示与双方沉默，但缺失、失败会先退出分母。共同展示子集也不能代表两个策略总体展示率相等。

复现时在临时目录分别保存以下两个 JSON，再从项目根运行 `node dev/probes/coverage.mjs <A路径> <B路径>`。trial 用于标注真值，当前脚本不读取它。

```json
{"rows":[{"id":"q","trial":1,"triggered":true,"overall":5},{"id":"q","trial":2,"triggered":true,"overall":1}]}
```
```json
{"rows":[{"id":"q","trial":1,"error":"mock failure"},{"id":"q","trial":2,"triggered":true,"overall":2}]}
```

### 在线运行前必须隔离的输入与失败

- [score.mjs](../../dev/probes/score.mjs) 在生产语料文件存在时读取它，缺 transcript 的输入可按 id 回退查找原始上下文。[regress.mjs](../../dev/probes/regress.mjs) 的输出没有完整 transcript。新实验应显式限定合成输入，缺必要字段直接失败，禁止按编号补个人语料。本轮没有执行这些在线脚本，也没有证据表明已经发生泄露。
- regress 将错误帧折为 null，score 可把空结果视作未触发。[ab-prompt.mjs](../../dev/probes/ab-prompt.mjs) 把异常变成 ERROR 文本后继续打分，并按版本连续跑完多轮。三者均不能直接作为正式在线入口。
- score 允许不完整的 dims 对象，缺项默认为 3，重试时还可能移除参考答案。要求必填项为有效 0–5 分数，缺项、越界和解析失败单列。评分条件固定，保留重试次数与最终错误类型。
- [measure-ttft.mjs](../../dev/probes/measure-ttft.mjs) 的首段正则对 JSON 格式敏感。同一 delta.content 为 ok，紧凑 JSON 命中，冒号后加空格则漏检。未命中时可能输出 0。复用 [client/prelude.js](../../client/prelude.js) 的按帧解析思路，按提供方协议识别首个非空文本，未观测用 null。模型首段与输入框首显分别报告。

## 3. 可复用的外部经验

| 来源 | 采用方法和限制 |
| --- | --- |
| [Promptfoo 结果类型](https://github.com/promptfoo/promptfoo/blob/main/src/types/index.ts) | 借鉴 repeatGroupId、repeatIndex，生成前锁定轮次。保留现有 Node 脚本，无需引入评测平台。 |
| [Zed 的编辑预测样本结构](https://github.com/zed-industries/zed/blob/main/crates/edit_prediction_cli/src/example.rs) | 分开输入、预测、得分、复核与版本。只复用结构，跳过真实项目快照与源码采集。 |
| [Gmail Smart Compose](https://arxiv.org/abs/1906.00080)、[展示决策研究](https://arxiv.org/abs/2306.04930) | 同时看展示、沉默、错误和延迟。采纳比例可能因减少展示而升高。邮件和代码任务的数值不能直接用作聊天阈值。 |
| [输入建议的成本收益实验](https://research.google/pubs/a-costbenefit-study-of-text-entry-suggestion-interaction/) | 少按键也可能增加注意力成本。后续真人试点分开询问打扰感和记录任务时间。 |
| [MT-Bench 评审研究](https://arxiv.org/abs/2306.05685) | 隐去版本、交换评审顺序、单列冲突。模型用于初评，涉及授权或原意反转的争议须独立复核。 |
| [中文 MDN 输入法事件](https://developer.mozilla.org/zh-CN/docs/Web/API/InputEvent/isComposing)、[Playwright Clock](https://playwright.dev/python/docs/clock)、[W3C Event Timing](https://www.w3.org/TR/event-timing/) | 区分组词和提交。在页面加载前安装模拟时钟验证事件顺序，真实浏览器另测。一次输入事件后的绘制耗时不能代表异步建议出现的时间。 |

外部代码链接指向可变主线，使用审查当日可见的接口思路，未复制实现或增加依赖。

## 4. 下一步及验收

1. **先做离线配对与失败测试。** 在生成前冻结样本版本、caseId、模式、重复轮次和对照批次。两侧按这些字段配对，策略版本另列，重试不产生新轮次。保留计划行全集，重复键报错。历史结果缺轮次且同题重复时禁止猜测。区分未请求、有效沉默、被过滤、展示、请求失败和评分失败，展示事实独立于评分。用上面的反例、乱序、重复、缺行、全失败及单边展示验收，交换 A/B 后总数一致且方向对调。为合成评测增加禁止访问个人语料和默认联网的测试。
2. **补开发样本，保持原 90 条对照。** 另加 12 条英文案例，六对正反例覆盖仅分析、禁止执行、条件先后、否定、保留原文与授权范围。另加中英各 3 条允许请求但应沉默的样本，分开记录模型主动沉默与宿主拦截。新增样本独立计数，不进入封存集。
3. **先打通少量跨层轨迹。** 复用浏览器脚本和现有宿主回放。首批覆盖组词停顿、首段后断流、在途继续输入、切会话迟到、附件变化和撤销。用同一 caseId 串起输入、实际模型调用、帧、首次可见和最终动作。两轮去随机编号后事件一致，移除一条保护应失败。真实性能另用单调时钟，从输入提交到对应建议首次满足可见条件，另列失焦、过期、未展示和缓存恢复。固定帧不用于推算线上速度。
4. **最后才运行在线对照。** 先确定唯一变量、成本上限和停止条件。只用合成文本，按轮次交替 AB/BA，区分模型版本、缓存、耗时、失败、重试及费用。盲评允许平局和两者都差，复核全部高风险与争议，抽查其余至少 20%。出现新增严重意图错误、误发送或跨会话污染立即停止。具体阈值沿用[预测计划](PREDICTION_IMPROVEMENTS.md)。方案冻结后才允许一次留出验证。

复核命令为 `npm run check:client`、`python dev/verify/verify_prediction_traces.py`、`node dev/probes/replay.mjs` 与 `node dev/probes/prediction-rounds.mjs`。未启动付费模型、未读取个人语料、未更改运行时或发布渠道。

## 5. 首批工具修复与复测

2026-12-18 · 仅影响开发评测。运行 `node --test dev/probes/evaluation.test.mjs` 可单独复测。该套件已纳入 npm test。完整示例见[回归指南](../REGRESSION.md#二怎么跑)。

- 生成使用明确指定的 JSONL。每行如 `{"id":"demo","draft":"请帮我整理这段日志","events":[],"expectedTail":"并列出原因"}`。无上下文时显式提供空数组。生成前固定 suite、batch、kind、id 和从 0 开始的 trial。两个版本用相同的样本版本和批次名，分别指定不同的输出文件。更换输入内容时更新 suite。调用者负责保证同一标识对应同一输入。
- regress 使用 --dry，score 使用 --mock。regress --replay 仅重读指定结果，不再先生成。rank-policy --dry 跳过所有语料读取。以上工具的联网模式及 ab-prompt、measure-ttft 均要求 --online。rank-policy 联网还需显式语料路径。此开关不是数据脱敏机制。请仅提供获准的合成材料。结果文件可能包含正文及有界上下文，不上传、不提交。
- score 不回查生产语料。缺 transcript 的旧生成记录可回放，但需从明确指定的输入重新导出才能评分。8 个维度必须全部是 0–5 之间的数值，解析或字段错误最多试 3 次，重试保持参考答案配置。评分失败保留触发事实。无有效分母返回 null。
- coverage 按计划并集统计，重复键和元数据冲突报错。无轮次的旧结果只支持同题唯一的比较。两份历史文件均未保存的样本无法恢复。both 是双方都有候选的次数，scored 是其中双方都评分成功的次数。触发在此指探针产出候选，不能证明用户看到了建议。跳过、模型空答、过滤、请求失败、评分失败和缺行分列。审查反例复测得到共同触发 2 次、可评分 1 次，双方各 1 次严重问题。
- ab-prompt 的补写比较按轮次交替正序和倒序，异常另记，不把错误文字送去打分。它仅用于提示词试验，不替代产品路径盲评。首段计时依据 [SSE 帧规范](https://html.spec.whatwg.org/multipage/server-sent-events.html)和 [DeepSeek 流式响应](https://api-docs.deepseek.com/zh-cn/api/create-chat-completion)，以首个完整非空文本帧到达为准。缺少完成标记按断流处理。

验证使用 Node 24.22.3 和临时合成文件。11 项测试全部通过，包括本地模拟的服务错误、无效评分、UTF-8 跨块和同一批次双臂配对。临时恢复过滤评分失败、隐式读取、放宽维度检查、缺测记零等错误均触发回归失败。未调用真实模型。仍需另做开发样本扩充、浏览器首显延迟、在线成本与人工盲评。
