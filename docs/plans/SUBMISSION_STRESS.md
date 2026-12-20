# 发送归因压力测试

2026-12-17 · Quill 0.35.9 · Windows · Node 24.22.3 · 基线 032ee8c。仅测试开发探针。沿用[隔离验证](SUBMISSION_PROTOTYPE.md)的定义，确认仅表示宿主追加了用户消息。

**决策**　暂不展示发送率。先查宿主能否在本次提交时提供可与写入回执核对的请求编号。缺少这种关联时，继续保留未知，避免靠延长窗口或保存更多正文猜测归属。

## 一个无法靠文本匹配排除的误判

用户采纳并尝试发送“继续”，随后出现同文待提交项 r 和对应写入。可能是本次成功，也可能是本次失败、此前窗口里的同文请求 r 首次回显并迟到写入。两条路径的观察结果一致。脚本单独输出 indistinguishablePair，真值分别为 1 和 0，当前均判为 1。该对照不计入以下 20 类分层结果，不能据此估计发生频率。已见编号被淘汰后也失去防重保护。

下一步在隔离环境阻塞一次旧请求，并让新请求失败，核对请求编号在提交、排队、重试、分支及最终写入之间的传递。只有能区分上述两条路径，且核实正式采纳分母和迟到回执处理，才考虑接入面板。

## 复现与结果

在仓库根目录执行。仅使用虚构文本，脚本输出汇总，不读取会话或访问模型。

```sh
node --test dev/probes/submission.test.mjs
node --expose-gc dev/probes/submission-stress.mjs 100 359
node --expose-gc dev/probes/submission-stress.mjs 50000 359
node --expose-gc dev/probes/submission-stress.mjs 50000 20261217
node --expose-gc dev/probes/submission-stress.mjs 50000 12345
node --expose-gc dev/probes/submission-soak.mjs 16000 0
node --expose-gc dev/probes/submission-soak.mjs 16000 32
node --expose-gc dev/probes/submission-soak.mjs 200000 32
```

每轮打乱 20 类操作，会话、文案、中途清空回显和回执顺序随种子变化。发送脚本预设真值。每次测试先预热 500 轮，复用一个观察器，每次采纳单独关闭一批。每种场景权重相同，三个种子重复同一组类型，不能外推真实用户的误判率。

| 分组 | 基线 2,000 次 | 修复后相同输入 | 修复后三组共 300 万次 |
| --- | --- | --- | --- |
| 5 类证据完整 | 500 次漏 100 | 500 全对 | 75 万全对，含修改分类 |
| 5 类实际已写入但证据缺失或超时 | 500 次中越界确认 100 | 500 未知 | 75 万未知 |
| 10 类未发送、无关或冲突 | 1,000 次误确认 200 | 1,000 次误确认 0 | 150 万次误确认 0 |

按脚本设定的全部 150 万次实际写入计算，有一半未确认。这是刻意安排的缺证比例。迟到回执在结算时缺席，本测试没有实现事后补记。

将新测试放到基线副本执行，30 项通过、4 项失败，修复后 34 项通过。四项修复分别为跨批次识别已见回显、按会话区分请求编号、拒绝同会话同序号的矛盾写入、动作前检查过期。每批结束时最多保留最近 128 个会话与请求组合，不保存正文，按最后出现批次时间清理，默认 30 秒，在 finish 时执行清理，空闲时无定时擦除保证。另用 5 ms 有效期阻塞 Node 线程 30 ms，旧版仍关联到回显，新版返回 expired。

隔离 DSH Web 脚本 verify_session_events.py 回归得到原样 2、修改 1、撤销 1、未知 2。npm test 通过，打包预览 58 个文件，不含 dev/probes。本轮未复测原生桌面。

## 内存观察

每批交错 4 个会话共 64 次采纳，逆序回执，每批断言 56 次原样、8 次未知。预热 200 批后，按进度强制 GC 采样。下列为采样值，非瞬时峰值。

- 同为 16,000 批，连续执行与每 32 批让出事件循环的末次 RSS 分别约 199.5 和 184.9 MiB。两者都增长，单次对照不能确定原因。
- 每 32 批让出一次，20 万批共 1,280 万次采纳耗时约 53 秒。RSS 从 58.4 MiB 上升，后半段约 208.3 至 208.9 MiB，同期 GC 后堆约 3.8 MiB。未观察到后半段持续线性增长。不能据此排除长时间泄漏，也不能把进程整体增量归为插件占用。接入前仍需桌面空载对照与长时间运行。

## 方法参考

- 借鉴 [fast-check 模型测试](https://fast-check.dev/docs/advanced/model-based-testing/)分开预期与被测实现。当前只需固定场景和可重放种子，沿用 Node 内置断言，无新增依赖。
- [Beam 的迟到数据处理](https://beam.apache.org/documentation/programming-guide/)及 [Dataflow 论文](https://research.google/pubs/the-dataflow-model-a-practical-approach-to-balancing-correctness-latency-and-cost-in-massive-scale-unbounded-out-of-order-data-processing/)帮助区分窗口截止与最终真值。这里只借用概念，不引入流处理框架。
- [MDN 定时器延迟说明](https://developer.mozilla.org/zh-CN/docs/Web/API/Window/setTimeout)用于设计挂起测试。[Node 内存指标](https://nodejs.org/api/process.html#processmemoryusage)用于分别记录 V8 堆与进程常驻内存。
