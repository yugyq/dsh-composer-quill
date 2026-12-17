# DSH 发送链路审查

2026-12-17 · 续笔 0.35.9 · Windows · 实际启动器和运行中桌面均指向 desktop-preview-test。审查该安装包 0.3.0-rc.4 的 app.asar 内置 TypeScript 源码，SHA-256 为 `027428d8f64dee22170ab782af96322358345a7fec0e1b81430fc730b3bf9e02`。另一安装目录为 0.2.1-rc.5，未用其验证。不能将结果直接外推至[此前的 rc.3 探针](SUBMISSION_PROTOTYPE.md)或整个支持区间。

## 结论

请求号能串起宿主接受与写入。仍缺少两件证据：插件采纳对应的是哪次内置发送，以及最终写入内容是否保留采纳时的文字。先保留原有采纳统计，暂不展示发送率或最终原样率。

源码位置相对 `dsh/node_modules/@deepseek-ai/`。[上游会话控制器说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/api/session-controller/README.md)供后续跟踪，行号按上述本机包。

| 阶段 | 本机包源码 | 对续笔的影响 |
| --- | --- | --- |
| 冻结输入 | dsh-client-ui-conversation/src/client/input/machine.ts 132–153、206–226，contract/input.ts 277–305、319–363 | 发送时锁定，重复提交被忽略。内部 attempt.seq 不等于请求号。插件的 inputActions.submit() 没有返回句柄。 |
| 序列化 | 同包 input/facade.ts 469–478、822–848，input/submission-analytics.ts 27–39 | 发送前通知只有时间、模式等信息。引用展开可改变正文。点击统计不能当作写入。 |
| 创建请求 | 同包 service.ts 286–319，dsh-api-session-controller/src/client/sessions/session.ts 244–257、283–345 | 内置发送器调用 beginSubmission 获取 UUID，随后才等待绘制、编码附件和调用 prompt。自己调用会另建请求，无法订阅原请求。 |
| 回显 | 同一 session.ts 909–967、1018–1052 | 本地会话仅公布已接受的回显，依据响应或队列记录。排队项可以取消。首次看见回显的时间不代表提交时间。 |
| 写入与重试 | dsh-api-session-controller/src/index.ts 298–305、commands.ts 398–439 | 非空请求为 user，空内容重试为 retry，均携带 rpcId。宿主按会话去重并排除继承历史。只考虑当前会话本地新增的 user/message 且 source.kind 为 user，不能把分支历史重算。 |
| 修改队列 | 同包 commands.ts 523–540，dsh-agent-loop/src/inbox.ts 233–249、299–310 | 编辑替换 content，保留原 source。删除只移除，转为引导会先移除再用原消息插入。单看移除不能判断取消。 |

[压力测试中的迟到反例](SUBMISSION_STRESS.md)证明观察器收到相同输入无法辨别来源。正常单输入框在宿主接受前锁定，失败时撤回回显。没有证据表明该反例可在同一正常输入框直接触发。跨挂载、漏帧和重连仍需独立验证。

## 隔离 Web 实测

使用[原有验证脚本](../../dev/verify/verify_session_events.py)的临时内存变体，模拟模型、独立配置，未改日常 DSH。原脚本不会自动执行以下额外编辑步骤。

1. 在重启后的第 5 轮延迟模拟回复 8 秒。排队一条测试消息并删除，再排队 Synthetic queue。在本页第 4 个不同回显出现时记下其请求号。
2. 选中队列行，点编辑，替换为 Synthetic revised 后保存。宿主观察器仅在内存中比较 user/message 的内容是否含该测试标记，向本地模拟端点附带布尔值。断言只有一条命中且 rpcId 等于修改前的请求号。
3. 首轮编辑定位失败，因为编辑时删除按钮消失。改为点击前标记同一队列行后重跑通过。删除项只回显未写入。两个页面和重启前后共 9 条用户写入均有对应请求号，匹配分布 3、5、1。队列编辑属于额外的发送操作，没有采纳建议，不能据此宣称已观测到正式面板误记。
4. 本轮未实测内部空内容重试、队列转引导、分支和原生桌面。失败后重新输入同文另发不等同内部重试。

## 建议的下一步

优先将编辑队列的场景固化到隔离回归，并增加采纳后排队再修改的完整路径。先在开发探针分开记录提交时是否改动与最终内容是否可判定。用队列替换事件标识疑似变化，不能证明原样时归入未知。验证替换、转引导、取消及漏事件，不额外保存正文。若要正式统计，优先向上游争取内置发送尝试与请求号的只读关联通知，不接管发送或拦截私有方法。
