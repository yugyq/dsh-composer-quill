# 本地核对补写保留的可行性

2026-12-18 · 续笔 0.35.9 · Windows · DSH 0.3.0-rc.4 隔离 Web。仅用于开发验证。

**结论**　同页输入框能通过公开客户端服务取得当前会话新增的用户消息、请求编号和最终文字。六种队列操作及一次直接发送均可在客户端给出预期结果，不需要额外的正文传输、持久化或内容哈希。仍不建议公布真实保留率。提交归属、缺证比例及访问范围是三个独立问题。

## 路径与取舍

- 核对[本机包版本和源码位置](SUBMISSION_SOURCE_AUDIT.md)。dsh-cordis-client-runner/src/client/api-catalog.ts 第 181、229、908、916–928 行列出 sessions、binding 和事件窗口。dsh-api-session-controller/src/client/sessions/session.ts 第 831–900 行区分替换、追加与补载。参考[上游模块说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/api/session-controller/README.md)，实际能力以本机版本为准。
- [临时包](../../dev/verify/verify_session_events.py)额外声明 sessions，仅借用当前输入框已有的绑定。按 [React 订阅清理方式](https://zh-hans.react.dev/reference/react/useEffect)卸载时取消订阅。没有调用 retain、请求历史、改写发送函数或访问私有对象。正式包未增加此依赖。该服务能访问比输入框更广的会话信息，若准备产品化应先评估权限和用户告知。
- [本地探针](../../dev/probes/local-retention.mjs)一次只观察一次采纳。复用原型对提交意图和唯一回显的检查。订阅期间只在观察有效且提交后处理新追加的 user/message，要求来源 user。跳过历史补载，窗口整体替换时放弃。写入与回显可交换顺序，必须在同一绑定中匹配请求号。遇到第二条竞争写入、冲突、离线或超时保留未知。
- 复用[完整片段定义](SUBMISSION_LAYERS.md)。追加后最多 16,384 个 UTF-16 码元，默认 30 秒。读到首条候选写入即在内存中比对并释放本地探针对草稿和补写的引用，只保留结论及匹配所需编号。超时和清理释放状态，不保证后台计时器准点或物理擦除。结果只有 confirmed 和 kept 两个字段。未确认时 kept 为 null，已确认但无法比较也可为 null。

## 复现

在仓库根目录运行。需要已有的 DSH、Node、Python 和 Playwright 环境。只使用合成数据及本机模拟服务。

```powershell
node --test dev/probes/local-retention.test.mjs dev/probes/retention.test.mjs dev/probes/submission.test.mjs
python dev/verify/verify_session_events.py --client-only
python dev/verify/verify_session_events.py --queue
```

客户端模式不传入宿主比对样例和回执地址。测试驱动在第一页面按 Tab 采纳，第二页面启动同一会话的回答，第一页面再排队。直接发送单独在空闲时按 Enter，模拟回复延迟设为 0。

| 操作 | 确认写入 | 保留完整片段 |
| --- | --- | --- |
| 直接排队 | 是 | 是 |
| 排队后删掉补写 | 是 | 否 |
| 删除后恢复 | 是 | 是 |
| 取消排队 | 未确认 | 未知 |
| 转引导 | 是 | 是 |
| 补写后继续输入 | 是 | 是 |
| 直接按 Enter | 是 | 是 |

- 7 个受控场景均符合预期。统计回执端点收到 0 条，临时结构日志未发现预设草稿、追加片段或额外文字。独立运行原有宿主对照，6 个重叠场景一致。模拟服务仍接收正常聊天请求，DSH 仍在临时配置中保存合成对话。测试脚本使用内存中的请求号检查回显。这不是对整机或所有网络流量的隐私审计。
- 45 项离线测试通过。临时移除会话、过期、来源、窗口替换和两种先后顺序的请求号检查，6 次均被检出。只断言最终结果会漏掉中途错误就绪的情况，已补充断言。打包预览 58 项，未包含验证脚本和探针。
- 本轮没有验证桌面、历史版本、多项交错排队、断网重连后的真实事件、附件及用户样本。模拟取消在结算时没有写入证据，不外推为永久未发送。

## 决策

保留开发入口，暂不改正式面板。客户端可读最终事件，仍不能从发送动作直接拿到请求号。[首次迟到回显](SUBMISSION_STRESS.md)在现有证据下依然可能混淆。测试由脚本规定何时结算，真实场景还要评估长队列超时和挂载中断。下一步优先验证同一会话双窗口发送相同短句、重连和延迟交错。若无法确定归属，维持未知，避免增加历史检索或延长正文保存时间。
