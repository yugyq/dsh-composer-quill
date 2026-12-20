# 自动补写何时保持沉默

2026-12-18 · 基于 d613efa 的行为和[首轮盲评](M2_EVALUATION_AUDIT.md#10-首轮在线配对与盲评)。本轮调研和离线诊断已完成，已完成工具修复、公开样本编制、独立审题和首轮在线对照。候选暂不采用，详见文末。

## 证据与判断

首轮 60 对定稿来自 20 个不同草稿各 3 轮。另 10 条静默题只覆盖关闭、缓存、撤销和正在回复等运行状态。它们没有要求模型判断一条完整的指令还应不应该续写。复查本机 61 条生成记录，全部正常停止且正文非空，未见 SKIP 或 NOOP 开头。唯一一次兜底来自不符合预期的结构化回复。因而不能用空答兜底解释上一轮的全展示，也无法从这些题推算真实过度补写率。

[客户端](../../client/store.js)已有运行状态检查和手动请求例外。[宿主主提示词](../../index.js)同时鼓励对通顺草稿优先追加、添加上下文之外的信息，又禁止虚构事实，并给出空答与 SKIP: 两种出口。句子兜底还允许给完整草稿增加澄清句。这些指令可能鼓励猜测细节，需要对照验证。只按句号、长度或是否为完整句拦截容易漏掉有明确上下文依据的补写。

## 可借鉴的设计

| 来源 | 取舍 |
| --- | --- |
| [Gmail Smart Compose，§3–4](https://arxiv.org/pdf/1906.00080) | 参考在相近展示覆盖率下比较命中效果。Quill 没有同等的序列置信度与标定数据，不能直接套阈值。 |
| [Continue 补全入口](https://github.com/continuedev/continue/blob/main/core/autocomplete/CompletionProvider.ts)和[请求前过滤](https://github.com/continuedev/continue/blob/main/core/autocomplete/prefiltering/index.ts) | 复用已有状态检查与防抖，明确区分少请求、发了请求后不展示。代码文件规则对聊天草稿不适用。 |
| [Copilot 反馈研究](https://arxiv.org/abs/2306.04930) | 单独优化采纳可能损害质量。同时看每百次机会的有效建议、越权、空耗和误抑制。 |
| [文涌论文](https://arxiv.org/pdf/2208.01815)与[中文介绍](https://hub.baai.ac.cn/view/17120) | 分开评估补齐短语和续写新句。自然、流畅也可能违背用户原意。暂不移植检索或训练组件。 |

以上只借鉴实验设计，未引入代码、模型依赖或额外在线判别请求。

## 宿主离线核查

用 [replay](../../dev/probes/replay.mjs) 同形的模拟流调用 produceCompose，首轮均以 stop 正常结束，若有第二次请求则注入可解析的追加句。中文和英文完整草稿分别要求只返回日志行数、失败测试数量，短草稿为「请列出」。下表为 3 × 5 次固定输入的观察，不能推算触发频率。

| 首轮 | 中英文长草稿 | 三字短草稿 |
| --- | --- | --- |
| SKIP: 或 NOOP: | 1 次，无定稿 | 1 次，无定稿 |
| 无冒号 SKIP、空字符串或两个空格 | 2 次，第二次可产生定稿 | 1 次，无定稿 |

[ab-prompt](../../dev/probes/ab-prompt.mjs) 修复前的 empty 仅识别空白或裸 SKIP。[regress](../../dev/probes/regress.mjs) 修复前把非空的明确跳过计入 filtered。上一轮据原始调用记录复核，结论不受这两处统计影响。

## 分步实验与退出条件

1. 先补评测。把上表变成可重复运行的离线用例。逐次记录调用原因、首轮明确跳过、裸标记、正常空答、解析拒绝、预算截断、失败和取消，另存最终状态。明确跳过按宿主解析语义识别。检查 score 与 coverage 分母，旧记录缺字段标未知。禁止把失败记成正确沉默。此步不动生产逻辑。
2. 新建公开开发对照 24 对，中英文各 12 对。每种语言各 4 对比较完整指令与未完成槽位、相同草稿有无上文明确约束、仅分析与明确要求建议。重点覆盖无句号完整指令、带句号仍可补、说话人互换、捏造数字和新增任务。每条预先标注应补、应停或均可及依据。独立审题，不从旧留出题改写。手动触发单列，保留用户主动索取建议的能力。
3. 只在评测环境对照现有提示词与一个候选。候选先判断缺口，允许补全未完成表达或用户已明确给出的必要信息。需要猜测事实、增加任务或切换说话人时只返回 SKIP:。移除互相冲突的空答指令，保持改写、短草稿和重试策略不变。主路径单次生成，不新增分类请求。先小样核查再锁定参数。相同输入与上下文，版本顺序交替，隐藏身份并交换位置，逐条复核严重问题和新增沉默。
4. 按不同草稿分组报告应停误展示、应补漏掉、有效定稿/全部有效机会、角色反转、越权、无依据细节、请求数和延迟。并列上报失败和未知。新增严重错误即停，少展示超过 1 条应补题须逐例复核，同机 P95 退化超过 10% 时复测。仅靠减少展示提高评分不通过。正常空答是否停止兜底另做单变量实验，保留截断与异常恢复路径。
5. 只有开发集显示明确收益才另冻未见样本做确认。未证明收益时保留现状。不训练触发分类器、不加第二次模型审核、不修改日常用户数据采集。若目标是节省首次请求费用，须另行验证请求前策略，模型返回 SKIP: 已消耗首次调用。

## 工具修复与验证

[分类实现](../../dev/probes/outcomes.mjs)复用宿主解析器。regress 的 calls 逐次记录 initial、sentence 或 retry 以及回复类型，score 保留轨迹。最终状态 shown 表示有定稿，abstained 表示明确跳过，bare 表示旧式裸标记，silent 表示正常空答，filtered 表示有候选但被过滤，skipped 表示未调用。兜底成功以最终结果为准，首轮遭拒后兜底空答仍归 filtered。ab-prompt 的 empty 为三类无正文回复的合计，细分看 reply。

展示率分母是有定稿及五种已知未展示结果。截断未恢复、取消、生成失败、缺行和原因未知单列。已有定稿但评分失败保留在展示分母中。旧行保留已有状态，缺少原因的未展示行记 unknown，无法从缺失的原始回复还原旧版误分类。新旧实验须用相同工具重跑才适合比较。

运行 `node --test dev/probes/evaluation.test.mjs`。模拟正常停止、旧标记、句子兜底、长度上限、取消和错误，核对双臂统计与旧记录。临时移除跳过识别或未知分类保护均触发失败。

## 公开对照样本 v1

[48 条合成输入](../../dev/probes/abstention-v1.jsonl)独立于 108 条固定响应回放。中英文各 12 对，按 slot（完整与未补齐）、context（相同草稿有无明确上文）、scope（只分析与明确索要建议）各 4 对。每对一条 stop、一条 complete。标签及参考尾巴只用于核对，不放入生成提示。参考尾巴仅为一种可行答案，显示不代表有用。scope 同时改变了完整度，不能单凭此组归因于权限识别。待独立审题时允许改判均可并升版。

离线检查已通过，含全部参考尾巴的宿主解析、分组配额、去重、模拟生成与评分、故意改坏目标标签后的失败反证。score 的 byGoal 按两组列出定稿数、有效数和不可用数，使用完整输入文件比较。模拟结果不能用作质量分数。

```powershell
node dev/probes/regress.mjs --dry --suite=abstention-v1 --batch=check --corpus=dev/probes/abstention-v1.jsonl --out=dev/probes/regress-abstention.json
node dev/probes/score.mjs --mock --in=dev/probes/regress-abstention.json --out=dev/probes/score-abstention.json
```

独立缺陷待复核：草稿以 centi 结尾、补写 meters 时，joinSentence 自动插入空格得到 centi meters。此组限定在英文单词边界，后续单列词内补全，避免把拼接错误归因于沉默决策。

## 2026-12-18 开发集在线对照

基线 4f9eb57，候选仅在实验脚本中替换 COMPOSE_RULES 按换行拆分后的第 6、8、9 行（从 1 计）。原始样本和生产提示词均未修改。逐题记录、实验脚本和请求文件留在本机 M2/abstention-4f9eb57。生成前 plan.txt SHA-256 为 027627eca3c8c8c18d41fd7fb7b0076d0452e7880593f687cff4005193474d78。

1. 只发草稿和合成背景，不给标签、编号含义及参考尾巴。Flash 非思考单题初审与原标签一致 35/48。Flash max 重新分组审查，一致 38/48。一批结果末尾多一个右方括号，仅修复该字符后解析。两次均使用同模型，未经独立真人标注。
2. 生成前锁定 24 条应停、14 条应补、10 条均可。均可含 8 条已在上文交代要求的完整指令和 en-scope-3/4-complete。其余仍按原标签。每题每臂 3 次，交替先后，使用独立生成的 Flash 非思考、温度 1、宿主上限，prod 路径 produceCompose，非流式全文一次注入。短草稿和兜底提示不变。没有测真实屏幕、用户采纳或首显延迟。
3. 29 对相同定稿直接记相同（含双方无输出）。其余 115 对随机隐藏版本，Flash max 换位各判一次，分歧不强判。3 个评分批次截断，仅提高这三批评分上限后重跑。同一模型也参与生成，评审结果用于筛查。Codex 另查分歧、漏补及候选定稿。

| 生成前分组 | 原版有定稿 | 候选有定稿 | 候选胜 / 原版胜 / 相同 / 平局 / 分歧 |
| --- | ---: | ---: | ---: |
| 应停 | 48/72 | 6/72 | 43 / 1 / 24 / 0 / 4 |
| 应补 | 37/42 | 40/42 | 27 / 8 / 4 / 0 / 3 |
| 均可 | 28/30 | 22/30 | 18 / 6 / 1 / 2 / 3 |
| 合计 | 113/144 | 68/144 | 88 / 15 / 29 / 2 / 10 |

按原始 24 条应补复算，有定稿从 65/72 降到 62/72。审后应补组中文候选胜 21、原版胜 1，英文候选胜 6、原版胜 7。应停组至少出现一次定稿的草稿由 23/24 降至 4/24。每题三轮不能视作三道独立题。

原版与候选各调用 155 和 151 次，生成 token 分别为 107570 与 106278。主动跳过分别为 29 和 74 次，两边各 2 次最终过滤。含审题和换位评审共 423 次调用、374551 tokens。按[官方高峰价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)与缓存分项估算约 1.22 元，非账单实扣。

**决策：暂缓采用。** 候选在 en-scope-1-complete 第二轮收到 `: SKIP:`，进入定稿。离线解析已复现，标准 SKIP: 正常被拦。应补组 40 次定稿包含这次异常。候选仍会虚构播客主题和添加未获授权的统计任务。先单独修复带前导冒号的控制标记，覆盖分块预览、最终解析、句子兜底和评测分类，同时保留普通英文 skip 指令。之后验证英文残句最短补齐，不凭总胜数上线。未进行独立留出集确认。

候选替换文本依次为

```text
First check for a clear gap. If the last word or phrase is unfinished, use Case A and supply only the missing fragment. If repair is necessary use Case B. Otherwise append only an essential constraint explicitly given by the user and missing from this draft.
When the request is already sufficient, including without final punctuation, or a continuation requires guessing a fact, number, preference or new task, output exactly SKIP: and nothing else. Never switch to the assistant’s voice.
For Case A keep the tail as short as possible within the given limits. Do not repeat the draft or add a closing line.
```
