# 开发与验证

> 适用版本：0.35.15 ｜ 宿主是手写 ESM，没有构建；浏览器端源码在 `client/`，由 `npm run build:client` 拼成 `client.js`


## 1. 目录结构

```
dsh-composer-quill/
├── index.js            宿主入口、五条路由、统一预测逻辑和用量账本
├── host/               宿主 ESM 模块，随 npm 包发布，无需构建
│   ├── attachments.js  附件描述、上传回执和内容读取
│   ├── cache.js        缓存键、过期、回放数据和持久化
│   ├── requests.js     共享请求、取消和超时
│   └── stream.js       SSE 帧、改写标记识别和缓存回放
├── client.js           浏览器产物（自动生成，不要手改）
├── client/             浏览器源码（10 段，共用同一个闭包）
│   ├── wrapper.js      `__ModuleLoader__.load({...})` 外壳 + `/* @@CLIENT_BODY@@ */`
│   ├── prelude.js      常量、文案、token、HTTP 与 SSE 客户端
│   ├── store.js        快照 store、闸门、dock 记账、建议状态机
│   ├── config.js       设置、建议持久化、回合计数、采纳学习
│   ├── geometry.js     编辑器操作、DOM 草稿、光标/行盒测量
│   ├── ghost-layer.js  灰字层（`createGhostLayer`）
│   ├── hooks.js        九个 hook：记账、播报、历史、画灰字、按键、请求、会话边界、打字、beacon
│   ├── dock.js         GhostDock、用量面板、模型选择、设置卡片、图标
│   └── entry.js        slot 注册、`apply`、`__test` 导出
├── test/smoke-test.mjs 不依赖宿主的单元/集成测试（Node 直接跑）
├── cordis.patch.yml    把包插入 Cordis 启动图（用包名，不用相对路径）
├── package.json        dsh.bundle.patch / dsh.client 声明、engines 门禁
├── locale/{zh,en}.json 插件市场的标题与描述（UI 文案在 client/ 内联）
├── docs/               架构、协议、本文件
│   ├── plans/          已完成的拆分/预算方案（历史记录）
│   └── releases/       各版本的 release notes
├── dev/                开发工具（不随包发布）
│   ├── tools/          build-client.mjs（拼接产物）、summarize-log、rebuild-usage
│   ├── probes/         一次性探针（真实模型 / 模拟器），不进 CI
│   ├── verify/         Playwright 脚本：verify_daily.py、真机脚本、重试器
│   ├── audit/          对抗性审计脚本
│   └── harness/        浏览器模拟器（假 DSH + 假 fetch）
└── icon.svg
```

请在 Git 检出目录中运行构建与一致性检查。npm 安装包提供已构建的 `client.js`，不包含重新拼接所需的 `client/wrapper.js`。

`client.js` 是产物：宿主只服务「一个包一个 bundle」，包内 chunk 是构建器协议，押在上面不划算；`dev/tools/build-client.mjs` 做纯拼接（10 段共用同一个闭包，语义与拆之前逐字节一致）。改了 `client/` 必须：

```bash
npm run build:client     # 重写 client.js
npm run check:client     # 只检查是否同步（npm test 也会查）
```

验证工具在 `dev/` 下（不随包发布，详见 [dev/README.md](../dev/README.md)）：

```
dev/harness/         模拟器：src.js → esbuild → bundle.js（用 file:// 打开）
dev/verify/verify_daily.py  行为场景（模拟器驱动）
dev/verify/*.py      真机脚本：空行锚点、设置页、刷新复用、流式重绘……
```

## 2. 安装与运行

```powershell
# 链接进某个 profile（示例用 ghosttest）
# 指向你本机的 DSH 启动器（Windows 桌面预览版的默认位置如下，装到别处就改成你的路径）
$dsh = "$env:USERPROFILE\.dsh\desktop-preview-test\app\resources\runtime\cli\bin\dsh.cmd"
& $dsh profile add ghosttest            # 若无
& $dsh plugin add --link "C:\…\dsh-composer-quill" --profile ghosttest

# 启动一个隔离实例（不干扰桌面端）
& $dsh --profile ghosttest --port 0 --no-open
# 输出 dsh web: http://127.0.0.1:PORT/?token=…  → 用 Playwright 打开
```

**改完客户端代码：先 `npm run build:client`，再按 `Ctrl+R`**（profile 里是指向本仓库的软链时）。验证方法不是看 `build`——不抬版本号时新旧包报同一个字符串——而是看 `apply` beacon 的 `detail`：它带上这版注册的挂载点。

```powershell
Get-Content "$env:USERPROFILE\.dsh\composer-quill.log" -Tail 20 | Select-String '"build"'
```

日志的真实位置是状态目录：设了 profile 就在 `$env:DSH_PROFILE_DIR` 下（桌面端通常是 `~/.dsh/profiles/desktop`），否则是 `$env:DSH_HOME`，都没有时才是 `~/.dsh`。测试或诊断可以用 `DSH_COMPOSER_QUILL_STATE_DIR` 把它整个搬走。

### 2.1 日常调试：让桌面端直接吃本地目录

发版 → 安装 → 重启 的循环太慢。把桌面端那条依赖换成 `link:`，改完代码只要重启：

```powershell
& $dsh plugin --profile desktop add "C:\…\dsh-composer-quill"
# 依赖会变成 link:C:/…/dsh-composer-quill，node_modules 里是指向仓库的链接
```

之后：改代码 → `npm test`（或 `node test/smoke-test.mjs`）→ **`Ctrl+R`**。不用 `npm publish`，也不用重装。

两条纪律，都是踩过的坑：

- **切回 npm 版本前先移除插件**（`dsh plugin --profile desktop remove dsh-composer-quill`，且 DSH 已关闭）。直接 `add` 一个新版本号会让 pnpm 替换那个链接；上一次替换从链接穿进仓库，删掉了 `.git` 的 HEAD、config、index。切之前先确认 `git status` 干净、有远端或 bundle 备份。
- **不要手工 `New-Item -ItemType Junction` 造链接**。用 `dsh plugin add <目录>` 让 pnpm 自己建，它知道怎么安全地拆除。

`build` 字段这时反映的是工作区里 `client.js` 的 `BUILD` 常量——改版本号就能立刻确认加载的是不是新代码。

## 3. 三层测试

三个入口都在 `package.json` 里，不用记路径：

```bash
npm test                          # 单测
npm test -- --filter=cache        # 只跑名字匹配的用例
npm test -- --list                # 列出全部用例名（分组打印）
npm run test:ui                   # 浏览器模拟器
npm run test:all                  # 两个都跑
npm run test:log -- 1             # 汇总最近 1 小时的诊断日志
```

在仓库根目录运行 `npm run bench:host`，可离线测量长会话和长文本的处理开销。脚本使用临时目录与模拟模型，不读取真实会话。比较两个提交时使用同一份脚本、同一 Node.js 版本和同一台机器。

- 每项预热 5 次，再报告 15 次测量的中位数。堆增量取单次操作前后的 `heapUsed` 差值，包含临时分配，可能受垃圾回收影响，不能用作常驻内存或峰值。
- 预测准备时间从调用 `predict` 开始，到模拟模型开始处理请求为止。每次切换 `epoch` 以避开缓存。该指标不包含输入去抖、网络、模型生成或浏览器绘制时间。
- 用同一新键并发请求 100 次，完成后重试一次。结果必须一致，模拟模型只能调用一次。
- 在同一个未结束的共享任务上反复加入并取消等待者。每取消 5000 次，强制回收后采样一次堆占用，观察等待者是否随取消次数持续积累。

### 3.1 单测（`npm test`）

不依赖 DSH，直接用假的 `ctx` / 假 `res` 驱动真实代码。
套件跑完还会核对文档：README/DEVELOPMENT 里的单测与场景计数、ARCHITECTURE 的缓存容量与 TTL、
PROTOCOL 的退避阶梯、client 片段数，以及 `docs/*.md` 里的链接是否还能解析；还会核对**接口**：
文档里出现的每个 `npm run x` 必须真的是脚本、写在某条探针命令后面的每个 `--flag` 必须真被那个脚本解析、
`config.set({ key })` 的 key 必须在 `DEFAULT_CONFIG` 里（拼错就是静默无效）、每个配置项都必须在设置面板里有控件。
任一处与代码不符就判失败。409 条用例分二十余组（`npm test -- --list` 是权威清单，这里只列新增/关键的）：

- **host: pure helpers** — 解析器、`transcriptOf`、`sessionDigest`、语言闸、输入清洗、缓存开关
- **host: compose prompt / one question for both transports** — `composePlan()` 的判定；同一个草稿走 SSE 与走 JSON 时系统提示词、用户提示词、`maxTokens`、`reasoningEffort` 必须逐字相同；JSON 重试并入正在跑的流
- **host: routes and streaming** — 鉴权矩阵、SSE 帧时序、缓存命中、单飞、日志轮转、状态目录规则
- **client: factory, slots, requests** — 工厂与两个 slot、`followRemainder`、建议持久化、回合计数
- **client: keyboard shortcuts** — 三个默认按键的规范化、录制安全（裸可打印键被拒）、按键与事件的精确匹配、手动触发在空/非空草稿下的分流
- **client: gates** — 闸门顺序与 `explicit`（手动覆盖 Esc）只放行手动，不绕过会话/退避/回合中的保护
- **client: audit findings** — 采纳反馈重排、切会话复用、abort 监听器泄漏等审计结论

每行结尾带耗时，失败会在最后汇总点名；`ALL CHECKS PASSED` 是唯一通过标志。

第一条用例会核对 `client.js` 是否与 `client/` 的拼接结果逐字节相同——手改产物或忘记 `npm run build:client` 都会在这里变红。

单测默认把状态文件钉在一个临时目录（`DSH_COMPOSER_QUILL_STATE_DIR`），不会写进你真实的 profile。

### 3.2 模拟器（`npm run test:ui`）

`dev/harness/` 在浏览器里模拟 DSH 的 composer（Lexical 风格的 `<p><span>` 结构 + 假 fetch）。改 `src.js` 后必须重建：

```bash
node dev/harness/build.mjs        # esbuild JS API，产出 dev/harness/bundle.js
```

197 条场景（编号 S1–S169，中间有已废弃的编号）覆盖：采纳前输入尚未同步时的撤销、真实换行、跨面板焦点、逐字输入、快速连打、Esc 抑制、失败重试、长草稿、切会话、超短草稿、空行锚点、历史补全、整条采纳、清空重弹、建议条随输入框对齐、行常驻、覆盖区间零调用、流式增长、采纳反馈重排、切回会话复用，以及几条按真实使用节奏写的回归：

- **S23 快速连打期间的取消上限** — 打字速度超过模型首字节时，取消次数不得超过「时长 ÷ 重触发间隔 + 2」
- **S24 停手后灰字稳定** — 停手后必须出灰字，且 2.4 秒内既不消失也不再发请求
- **S25 模型比重触发还慢** — 取消仍然有界，且停手后最终一定能得到建议
- **S26 长灰字不跑出视口** — 长尾巴按视口预算排版：图层挂在 `<body>` 上做 `position:fixed`（0.33.7 起，输入框自己的 `overflow` 会把它剪掉），可绘制高度取「这一行往下到视口底部」的余量、封顶半屏。这条钉的是「不越出屏幕」，不再是「不越出输入框」——0.33.11 之后长建议会把输入框撑高，越出的是卡片之上的视口
- **S27 对话框打开时灰字不穿透** — 图层是挂在 `<body>` 上的 fixed 层，本身就在弹窗（1000）下面；`blockingDialog()` 还会主动清空，避免半透明遮罩里露出半截灰字
- **S27b 弹窗无动画关闭** — 原生占位、旧版浮层和草稿补写分别覆盖直接移除、移除外层容器、隐藏外层容器。两层弹窗关闭第一层时仍隐藏，最后一层退出后恢复原建议，草稿和请求数不变。无动画关闭不保证产生 [transitionend](https://developer.mozilla.org/en-US/docs/Web/API/Element/transitionend_event)，使用 [MutationObserver.observe](https://developer.mozilla.org/zh-CN/docs/Web/API/MutationObserver/observe) 只观察当前遮挡节点及祖先的属性和直接子节点变化，不遍历聊天子树。
  - 0.35.11 开发期在隔离 DSH Web 0.3.0-rc.4 中启用减少动态效果，540 像素宽时打开宿主侧边栏，灰字隐藏，按 Esc 关闭后原预测恢复。另用人工插入的弹窗验证无动画关闭、双层遮挡和遮挡时切换候选。模拟器中连续开关 20 次，再在遮挡期间停用插件，弹窗观察器归零，未新增预测请求。
- **S96 灰字在宿主菜单下面** — 命中测试（临时把灰字恢复成可命中）确认层叠顺序：输入框与浮动面板（60）之上，右键菜单（70）、弹窗（1000）、菜单/提示浮层（1100）之下。把 `LAYER_Z_INDEX` 改回 0.33.7 的 2147483000，这条立刻变红
- **S114 宿主进度条在输入框上方时建议栏仍紧贴输入框** — 模拟器把宿主时间线行（`order: 20`）放进同一个 dock 的实时注册表。Quill 从表中的其他条目算出自己的位置（最高者 + 1，无兄弟时为 0），不写死数值，并订阅注册变化；外框与会话输入框相连。把它改回固定顺序 `11` 时三者变成「建议栏 → 进度条 → 输入框」，外框消失，这条立刻变红
- **S67b / S67c 原生占位与兼容** — 检查空框正文为空、候选切换、Tab 采纳、Esc 恢复、停用释放、会话隔离、隐藏抽屉和真实遮挡。旧宿主拒绝插槽时保留原有灰字浮层。S94 用可见的原生预测文字验证搜索框 Esc，避免把浮层存在当成建议存在。
- **S7b 输入法保护** — 分别覆盖请求排队后才开始组字、其他控件结束组字、错过开始事件后收到带 isComposing 的输入。每组断言组字期间零请求，提交后恢复一次。参见 [MDN InputEvent.isComposing](https://developer.mozilla.org/en-US/docs/Web/API/InputEvent/isComposing)。
  - 0.35.11 开发期隔离试装，使用受控预测响应。Web 0.2.2-rc.5 回退到一个浮层，Web 0.2.3-alpha.4、0.3.0-rc.4 和 Windows 桌面 0.3.0-rc.4 使用原生占位，均可切换候选与 Tab 采纳。0.3.0-rc.4 另测撤销、Esc 和 Web 收窄至 640px 后的侧栏过渡。宿主可能将长预测截为两行，采纳写入完整候选。不要根据版本字符串判断是否支持插槽。
- **S67d 长预测全文** — 用 97 字中文和包含连续长串的英文预测验证 540、1280、360 CSS 像素下的实际文字边界、切换提示、采纳和撤销。模拟宿主纵向压缩建议栏，验证操作区不会压住输入框。0.3.0-rc.4 Web 隔离实测中，540 像素时原生灰字只能显示两行，上沿换成三行后可见完整限制条件。只对空框预测启用 [Flex 换行](https://developer.mozilla.org/en-US/docs/Web/CSS/flex-wrap) 和 [长串断行](https://developer.mozilla.org/zh-CN/docs/Web/CSS/overflow-wrap)，保留原生占位和短预测布局。避免按字符数猜测可见长度或覆盖宿主样式。
- **S7c / S7d 组字归属和恢复** — S7c 在同一任务触发组字和旧按钮点击，并验证选区、尺寸变化不能恢复建议，取消组字后可重新预览。S7d 用 Chromium CDP 组字后直接替换编辑器，自动和手动补写应各自只请求新正文一次。组字状态跟随编辑器节点，结合 [Node.isConnected](https://developer.mozilla.org/zh-CN/docs/Web/API/Node/isConnected) 和当前会话归属判断，复用已有布局观察，不按超时或失焦解除保护。
  - 0.35.11 开发期在隔离 DSH Web 0.3.0-rc.4 使用受控响应验证。CDP 输入拼音时无补写请求，取消后建议恢复，提交中文后请求一次并可用 Tab 采纳。另在组字中主动替换 DOM 节点，自动补写和随后手动请求均只读取新正文。该替换是人为构造，未验证 Windows 系统输入法的真实候选窗口。
- **S7e / S7f / S7g 组件重挂与取消组字** — 通过 CDP 开始组字，编辑器节点不变时在同会话、新会话重建建议组件，确认手动和自动请求都不包含预编辑文字，提交中文后可正常请求。另选中第二条预测，连续三次取消，分别用微任务和延迟 90 毫秒的草稿更新验证候选与请求数不变。S7g 在组字时重挂再取消，同一会话恢复原序号，其他会话只获取自己的建议。参考 [MDN compositionend](https://developer.mozilla.org/zh-CN/docs/Web/API/Element/compositionend_event)、[React useSyncExternalStore](https://react.dev/reference/react/useSyncExternalStore)。
  - 隔离 DSH Web 0.3.0-rc.4，使用 CDP 和受控响应复测。选中第二条长预测连续取消四次，始终保留原候选，客户端 next 请求由修复前的 4 次降至 1 次（含首次）。已有草稿连续取消三次，原建议和正文不变；确认中文后只增加一次补写请求。这里统计的是插件请求次数，不能换算为模型费用。组件重挂由模拟器构造。
- **S7h 长预测与输入法** — 用 Chromium CDP 组字、取消、再组字，分别在原生占位和旧版浮层下逐帧检查居中与底部停靠布局，允许 1 个 CSS 像素以内的舍入误差。复用 [ResizeObserver](https://developer.mozilla.org/zh-CN/docs/Web/API/ResizeObserver) 的实测行高，在 [useLayoutEffect](https://react.dev/reference/react/useLayoutEffect) 中临时保留建议栏上方间距。若旧版浮层曾撑高编辑器，同时保留该高度，确认后恢复宿主的原始最小高度。S7g 另测同一会话组件重挂时位置稳定，不同会话不继承空白。
- **S115 本地停用后不残留** — 在 S114 的停靠状态上实际执行插件的清理函数并卸载根组件，用 MutationObserver 检查 dock 移除时灰字层已同步清理（参见 [React useLayoutEffect](https://zh-hans.react.dev/reference/react/useLayoutEffect)），随后断言 dock、灰字图层、上沿连接属性、槽位监听器和注册条目全部消失，宿主输入框和草稿保留；随后再发布一条更高顺位的宿主 dock 并通知，确认旧订阅不会把 dock 注册或渲染回来
- **S116 反复停用启用不累加** — 在同一页面连续三轮启用插件、等待绘制、再实际停用并等待卸载。每轮启用后必须恰好一个 dock 注册和一份槽位监听、外框重新与会话输入框相连；每轮停用后 dock、灰字图层、连接属性、注册和监听都必须归零。任何一次清理漏掉监听或注册都会让后续轮次的计数增长
- **S118 会话未就绪**：模拟持续 409，空草稿与非空草稿均为首次请求后最多重试六次。耗尽后分别验证手动请求和修改草稿可恢复。
- **S119–S136 采纳偏好从空存储到实际计数**：不预置学习分数，在独立上下文清空偏好后操作真实模拟器界面并读取 `dsh.composer-quill.learning`。分别覆盖空框 Tab、鼠标点击、切换后采纳长候选、普通尾部补写、整段改写、流式早采纳、历史补全、同文本跨会话、快速切候选、撤销、Esc 负样本、宿主写入失败、选区阻塞、输入法、弹窗、发送只读和展示过期；核对六个特征桶的 `shown/accepted`、只记被采纳的文本与一次 `adopted`，不把实际插入的较短尾巴误记成旧全文。
- **S137–S157 只学习实际可见的具体建议**：用仅在测试中可控的 `document.visibilityState` 与既有真实预览元素验证，隐藏从未可见时回合开始、Esc、程序化采纳都不写学习，动作及遥测保持原行为；恢复可见后采纳与 Esc 各只结算一次。已见 A 后隐藏且原文未变仍可按回合窗记一次负样本，已采纳不再补负样本；同 ID 隐藏切到未见 B、短尾增长为未见全文都不能继承资格，恢复可见后只给实际内容记分。无 ID 历史仍按 compose 归类且不新增模型 `shown`，隐藏期间替换的历史尾巴不继承；另有缓存恢复、相同文本新 ID、跨会话、弹窗遮挡解除、组字、视口外、写入失败、只读、撤销、迟到帧与渲染输出。S157 让两个同源页面共享 localStorage，分别在各自页面包装目标键的 `setItem`，记录别名、可见状态、实际写入页、次数及前后计数；隐藏 B 写入为零，恢复可见后的写入确实来自 B。
- **S158–S169 同一可见候选的学习时间窗不因重绘续期**：用页面内受控 `Date.now` 前移 125 秒（不实际等待），同时包装目标 `setItem` 记录真实写入次数、`at` 和计数变化。原窗口内立即开始回合只写一次 next 负样本；过期无操作不计。过期后独立滚动、调整视口、多次滚动与缩放都不续期。首次可见后隐藏再恢复同一内容，累计过期不计、仍在原窗口只计一次。后台生成 125 秒后才首次可见从第一次可见起算，可记一次；再累计过期不计。实际切换到同 ID 的新候选有独立首次可见时间，只记新候选特征；新候选自身过期后也不计。最后覆盖晚首次可见后重复滚动、缩放和显示切换，累计过期仍不续期。所有场景核对候选身份与模型 `shown` 始终一次；无条件刷新时间会使 S160–S163、S169 失败。
- **S117 新设置文案与模型失败态** — 保存固定模型后分别模拟模型列表加载失败和返回空列表，下拉框必须显示「已保存：…」而不是「跟随当前会话」，提示要说明仍使用已保存的设置，且不得改写本地配置；同时核对「记录建议片段」的新标签与隐私提示。S45 另核对清空用量按钮在点击前的范围与不可恢复说明
- **S27c 弹窗遮挡期间禁止采纳** — 原生占位、旧版浮层和草稿补写覆盖弹窗挂载当帧的 Tab、按钮点击和触发重绘后的按键。检查草稿、请求数、按键默认行为与采纳和空按统计。关窗后，菜单、隐藏弹窗、收起的抽屉及包住输入框本身的对话框均不影响采纳。
- **S28 换行后回到行首** — 灰字从光标处开始，换行后必须回到内容左缘（整宽块 + 首行浮动占位实现），否则每行都挤在光标那一列
- **S50 忽略一次后不再画改写** — 忽略一条建议后只保留尾巴补全，整段改写暂停；采纳一次即恢复。轮询 `suppress()` 等 `on` 变真再打下一句，否则那条按旧计数发起的请求回来仍会画
- **S51 等待期只留草稿继续的那部分** — 打字把灰字的头一个字吃进草稿后，等待期画出的必须是余下部分；**S51b** 覆盖「旧答案接不上新草稿」的情形：等待期一个字都不许画
- **S51c 采纳插入的就是屏幕上那截** — DOM 比宿主状态新一帧时按 Tab，插入内容必须等于灰字里已经出现过的那截
- **S51d 工具条文案与灰字同一截** — 在帧边界读（`typeAheadWatched`），工具条「：」后的尾巴必须逐字等于灰字
- **S53 切会话掐掉在飞的补全请求** — 首字 2.5 秒的补写请求在飞时切会话：切换前后的 `aborts()` 差值必须 ≥1（不能只靠打字阶段本来就有的取消），且切后不得再为旧草稿发请求。这条钉的是 issue #7 的结果，不是某一行 `cancel()`
- **S92–S94 别人的输入框里不接快捷键** — 门控只认本 composer（issue #19）：重命名框里按 → 不切换候选、按 Tab 不插字；有灰字时在搜索框里按 Esc 不拦、灰字也不消失。变异（门改回 `inEditor`）三条全红
- **S64 长建议把输入框撑高，整段留在输入区里** — 402 字的长建议会抬宿主的 `min-height`：卡片高度必须 ≥ 灰字高度、灰字底边与卡片底边的差 ≥ −2px、页面里不存在底板元素（0.33.9 的白底面板已被取消）；宿主把高度钉死时退回按可见框截断，不反复加高
- **S54/S54b 宿主不知道编辑器改了字时按 Tab** — 用建议本身对齐，而不是用渲染期的尾巴对齐；**S54b** 走的是「只改 DOM、不发 input」的静默改法

假模型可以调慢，这是 S23–S25 的依据：

```js
h("setComposeTiming({ first: 3200, step: 300 })") // 首字节 3.2 秒的真实调用
h("aborts()")                                    // 被取消的请求数
h("resetMetrics()")                              // 清零计数
```

改动 `src.js` **或 `client.js`** 之后都要重建 bundle，否则跑的还是旧代码——这条踩过一次，现象是"修了却仍然失败"。

### 3.3 真机脚本（`python dev/verify/verify_*.py <url>`）

每个脚本自带断言与截图，按需跑：

| 脚本 | 验证点 |
| --- | --- |
| `verify_align[_cases].py` | 灰字与正文行盒的像素对齐 |
| `verify_emptyline.py` | 空行（`<br>` 之后）灰字锚点 |
| `verify_clear_rearm.py` | 采纳后清空是否重新弹出 |
| `verify_fresh_start.py` | 刚启动时行是否可用、会不会卡「补写中」 |
| `verify_reuse_reload.py` | 刷新后是否 0 请求复用已存建议 |
| `verify_no_storm.py` / `verify_covered.py` | 请求次数（无取消风暴、覆盖区间零调用） |
| `verify_settings_ui.py` | 设置卡片渲染与持久化 |
| `verify_stream_repaint.py` | 流式期间灰字是否增长（模型吐得快时不稳定，以 S19 为准） |

### 场景抖动怎么处理

场景套件依赖时序，机器负载高时会偶发 1–2 条超时。用带重试的入口跑：

```bash
npm run test:ui:retry          # 最多 2 次，抖动记入 dev/flake-ledger.json
python dev/verify/verify_with_retry.py --attempts 3 --threshold 2
```

判定规则：

- **任何一次全绿** → 退出码 0，途中的红灯记为「抖动」
- **每次都红** → 退出码 1，末尾打印最后一次的输出尾部
- 某场景**累计**抖动 ≥ 阈值（默认 3）→ 单独列出「已经不是偶发」，并指向记账文件

记账文件 `dev/flake-ledger.json` 是本地状态（已 gitignore），只记次数，不记时间戳——它要回答的问题是「这条到底抖了几次」，不是「什么时候抖的」。

严格模式仍然是 `npm run test:ui`（跑一次，红就是红）；重试入口用于日常开发，避免每次都被同一条时序问题打断。

### 设置页的挂载

设置卡片注册在 `settings.section`（不是 `settings.general.item`）：它是设置导航里独立的一节，
自带 `id` / `order` / `label`。夹具里 `showSettings()` 按这个名字找组件。

### 上下文预算

只有一组数字（`index.js` 的 `CONTEXT_BUDGET`），没有第二套「紧」预算了：

| 位置 | 字符上限 | 行数上限 |
| --- | --- | --- |
| 主路径 transcript | 3200 | 200 |
| 短草稿 transcript | 2400 | 120 |
| 下一句 transcript | 3200 | 200 |
| 单条消息 | 2200 | — |
| 兜底（`transcriptOf` 默认） | 9000 | 200 |

两条约束里**只有字符数是预算**；行数只用来挡住病态的事件数量。8 行在短消息对话里只装进 607 字（预算 1600）；退一步改到 32 行仍然只装 16 轮（1345 字，预算 3200），第 6 轮定下的仓编号还是进不去。所以行数上限现在是 200/120，实际生效的永远是字符数。

实测（真模型，事实在 10 轮前、不给 focus 回填）：8 行只装 603 字，命中 0/4；32 行装 1599 字，命中 4/4，且回答更快（模型不再打太极）。长消息那条同理：单条 800 字把结论挖掉时命中 0/4，2200 字时 4/4。代价是每次多约 580 个输入 token（flash 未命中约 ¥0.0003，命中缓存约 1/50）。

### 二分场景套件

只跑到第 N 条就停，用来定位「从某条开始才失败」的问题：

```bash
DSH_SCENARIO_LIMIT=14 python dev/verify/verify_daily.py
```

它会打印「已跑 14 条」，退出码 0。二分比读代码便宜得多。

### 离线回放与统计比对

运行 `node dev/probes/replay.mjs`。固定输入来自 `dev/probes/replay-cases.json`，共 90 个公开开发案例。每条连续输入只模拟一次停顿，按组别和语言统计案例、模型桩调用、定稿和失败数。每条运行两遍，汇总只计第一遍。加 `--json` 输出逐例虚拟到期时间、请求闸门、调用数、流事件、预览、定稿和断言结果，失败时仍返回非零退出码。调用实际 requestDelay、gateFor 和 produceCompose，不连接模型，不读取生产语料。此处不运行编辑器，真实可见性、输入法和快捷键由 UI 套件验证。

`dev/probes/replay-holdout.json` 仅记录独立留出集的摘要、场景划分与配额，CI 不读取留出内容。冻结后不得据此修改过滤规则。开发集固定尾巴用于测量产品逻辑回归，不能直接当作模型质量评分。

运行 `node dev/probes/funnel.mjs --days=7`。旧诊断汇总下方新增 0.35.8 起的可见建议统计。ordinary 排除客户端恢复，仍可能包括宿主缓存。restored 只统计新版恢复 ID，all 合并两组。未知结果全部保留，全部未知时不报采纳率。命令行先按窗口截断，不读取面板的重置时间。对照时需统一时间范围、重置起点、构建过滤、跨界事件与缓存来源。

## 4. 调试

### 4.1 日志

`<profile>/composer-quill.log`（超过 8 MB 轮转为 `.log.1`，只留一份备份）。宿主事件：

| 事件 | 含义 |
| --- | --- |
| `request` | 客户端要什么（`pinnedModel`/`pinnedReasoning`，跟随会话时为空；`attachments` 与 `attachmentKinds` 是输入框里带的附件数与种类，`attachmentTotal` 是输入框里一共有几个（超过上限时比 `attachments` 大），只有描述没有字节） |
| `route-effective` | 实际跑的模型与强度，在解析处记录 |
| `stream` / `stream-end` | 一条流式响应的开始 / 唯一终态行（`build`，`status`: `painted` `silent` `cached` `unchanged` `cancelled` `error`，含 `sessionId` `path` `provider` `model` `effort` `paintedChars` `chars` `reasoning` `finish` `delivered` `attachments` `attachmentKinds`（还有 `attachmentsSeen`/`attachmentsUnseen`：发出几条、真正解析出几条）与总 `ms`）。短草稿走 `path: "short"`，它不发 delta，只发一帧 `final`——`delivered` 就是给这条路径用的 |
| `compose-rejected` | 一次 `REWRITE:` 被解析闸门挡下：`reason` 目前只有 `rewrite-restates-draft`，另带 `kind`（`marks` / `swap` / `clause`）与 `similarity`。它和「模型没话说」（`stream-end` 的 `status: unchanged`）是两件事，混在一起就无法判断该改提示词还是改闸门 |
| `first-delta` | 首字到达，拆成 `queueMs`（请求进来到调模型）与 `modelMs`（调模型到首字）；`late: true` 表示这条请求早已收尾，首字属于仍在跑的模型调用，不能计入等待 |
| `result` | 非流式（下一句）结果 |
| `usage-flush-failed` | 用量写盘失败，待写入的增量保留到下次重试。 |
| `usage-load-failed` | 读取或迁移用量账本失败，错误类别见 `code`。 |
| `usage-migration-skipped` | 跳过无法读取的旧用量文件，从可读取的账本恢复用量。 |
| `cancelled` | 请求被取消（客户端断开或新请求顶替） |
| `compose-abandoned` | 最后一个等待者走了，模型调用被停掉，不再为一个没人接收的答案计费 |
| `error` / `compose-stream-error` | 失败（含状态码与被遮蔽前的消息） |
| `history` / `history-error` | 历史拉取 |
| `not-live`（客户端上报） | 会话未在宿主加载 → 退避中 |
| `suppressed`（客户端上报） | 连续忽略后压住了一条整段改写 |
| `cache-restored` | 启动时从磁盘恢复了多少条缓存 |
| `cache-...` / `client-row` | 缓存与客户端包探测 |
| `accepted`（客户端上报） | 用户按 Tab 采纳了一条建议，带建议 `id` |
| `ignored`（客户端上报） | 建议被忽略，带 `id` 与 `reason`（`turn-started` / `dismissed` / `replaced` / `typed-over`）；发送时被清掉的那条由 `turn-started` 补记 |
| `echo-dropped`（宿主写入） | 模型把对话里某一整条原样吐回来，宿主丢弃、不发 `final`（`send('done', { reason: 'echo' })`），附 `path` 与字数 |
| `apply-unsupported`（客户端上报） | 宿主没有提供插件要用的 slot 服务（版本不匹配），插件自报停用 |
| `beacon-error` | 处理 `/beacon` 时抛错，带错误文本与路径 |
| `budget-eaten-by-thinking` | 输出预算被思考吃光（`maxTokens` 用尽仍无正文） |
| `answer-cut-by-budget` | 回答被输出预算截断，带模型与当时的 `maxTokens`，随后会翻倍重试一次 |
| `reasoning-off-rejected` | 模型不接受 `off`，回退到默认强度并记下拒绝文本 |
| `client-row-probe-failed` | 读取客户端包里的 `build` 行失败（只影响日志里的版本号） |
| `compose-failed`（客户端上报） | compose 流在中途失败，带草稿长度与错误类别 |
| `compose-shared` | JSON 路径复用了正在飞的那条 compose 请求 |
| `history-cancelled` | 历史读取被取消（会话已切换） |
| `module`（客户端上报） | 插件被加载时的页面路径，用于区分「没加载」与「加载了但没挂载」 |
| `next-topped-up` | 下一句候选补满到目标条数 |
| `paint-skip`（客户端上报） | 有建议但没有可绘制的会话（`no-composer`） |
| `retrigger`（客户端上报） | 同一次停顿里又触发了一次请求 |
| `retrigger-skipped`（客户端上报） | 重新触发被条件挡下 |
| `stream-late` | 短路径的回包晚于请求收尾，标成 `late` 不计入等待 |
| `cache-hit` / `cache-miss` | 判断本次建议是否复用缓存 |
| `model-override` / `reasoning-setting` | 记录插件设置指定的模型与思考档位，实际路由见 `route-effective` |
| `empty-reply` | 模型返回空内容，带输出预算与结束原因 |
| `next-ungrounded` / `next-empty` | 下一句候选因与会话关联不足被过滤，或最终未得到候选 |
| `usage-call` | 一次模型调用的用量、是否收到用量及峰值/空闲档；费用保存在账本中 |
| `usage-restored` | 启动时从磁盘恢复账本，带条数 |
| `usage-route` | 用量路由被调用（带方法），用于区分读取与重置 |

**附件探针（要花真钱，不进 CI）**：`dev/probes/probe-attachments-live.mjs` 走插件自己的 `composeStream`，把真实图片与文件存进真实附件库，再打到真实模型上。它证明的是单测证明不了的那半步——图片块真的到了模型眼前：同一句草稿「这个截图里的数字是」，带图时补出 `7342`，不带图时只能写出「具体数值」；文件里的仓编号 `KX-7731` 只在带着文件时出现，不带文件时模型会编一个 `C-2024-0871`；读不出正文的二进制文件，模型会回「只能看到附件名称和大小」而不是编内容。跑法：`node dev/probes/probe-attachments-live.mjs`（需要 `~/.dsh/.credentials.yaml` 里的 `sk-…`，DSH 包不在默认位置时用 `DSH_PACKAGES` 指路）。两条正向臂各带一次重试：单条建议偶发地「hedge」过一次（四跑里见过一次文件臂失败），但反向臂只打一发——不带附件时那个值必须一直不出现，重试反而是放水。

改提示词之前先过一遍 [PROMPT_REVIEW.md](PROMPT_REVIEW.md)：那 24 条里标 ★ 的 8 条一条不绿就别合并。

**产品路径重放（issue #14）**：`dev/probes/probe-product-path.mjs` 只替换 `ctx.llm.stream`，其余全走 `produceCompose`——`composePlan` 选 builder、`parseComposed`、`trimEcho`、`rankCandidates` 都是插件自己的代码。`--rules=3312` 会把 `00ebda8:index.js` 取到临时文件再 import，所以两边是同一套逻辑、只换规则；`--runs=` 控次数，`--dry` 不花钱。量之前先看一眼它打印的 `[short]`/`[main]`：一两个字的草稿走 `buildShortDraftPrompt`，重建 prompt 的探针在这里翻过两次车。

**meta 语料（`looksLikeMeta` 的样本出处）**：`dev/probes/meta-corpus.json` 是探针真实跑出来的补全，去重后作为「这些是已经上屏的建议，不能有一条被判成 meta」的负样本；正面样本只引用本仓记录过的句子（`CHANGELOG.md` 里那句 “The draft is already complete…” 与「无需补充」），检查会同时断言那句话还在 `CHANGELOG.md` 里。想扩语料就重跑 `ab-prompt.mjs` 再把新行并进去——不要手写。

**评测工具**　见[回归指南](REGRESSION.md)与[M2 修复记录](plans/M2_EVALUATION_AUDIT.md)。npm test 包含离线评测工具测试，使用临时合成文件和模拟网络。regress 与 score 需显式指定输入及运行方式，coverage 按固定轮次比较。真实模型调用不进 CI。

**探针会话单独成文**：`sessionId` 以 `probe-` 开头的请求，事件写进同目录的 `composer-quill-probe.log`，并且不进用量账本（改为记一条 `probe-usage`）。原因很实在——一次压测在真实日志里留下 1697 条事件，把一整天真实输入的分布整个盖掉，事后又分不出谁是谁。所以自己写探针脚本时，把会话名起成 `probe-<用途>`，账本和日志两处就自动隔离；`dev/probes/` 里三个跑宿主代码的脚本还额外把 `DSH_COMPOSER_QUILL_STATE_DIR` 指向临时目录，连文件都不落。

每次预测入口分配随机 `requestId`，用来关联宿主请求、流结束和一次或多次模型尝试。宿主事件使用宿主版本，浏览器事件使用客户端版本。关闭片段记录时，`produced` 只记建议 ID、路径、模式和关联元数据；成功使用插件撤销时记录 `undone`。默认不保存建议片段和草稿哈希。

浏览器事件（经 `/beacon` 以 `beacon` 事件落到同一文件）：`dock`（挂载时的 props 概况）、`dock-state`（每次判定变化，含 `phase/kind/items/nextActive/pendingCompose/pendingNext/draftEmpty/running`）、`paint`、`hydrated`、`reused`/`dedupe`/`covered`、`not-live`、`render-error`、`tab-empty`（按了采纳键却没插进任何字：没有可见建议，或 `accept()` 拒绝——带 `sessionId` 与当时的 `phase`，issue #12 要的那个计数）、`adopted`（每采纳一次记一条，**不看 capture 开关**：采纳率是产品指标，不开关在抓取后面；带 `sessionId`、`id`、`path`，0.35.8 起采用不含原文指纹的随机 ID）。

### 4.2 先在文档里找答案，再改代码

遇到「这不应该发生」的时刻，第一轮不要写代码，先查那个原语本身：浏览器 API 与框架生命周期的语义、协议层的规定、别人踩过的同一类坑。查到的结论写进提交信息或 CHANGELOG 时带上出处，让「我查过」和「我猜的」在仓库里能分辨。

本仓库交过学费的三次：

- **`fetch(..., { keepalive: true })` 在文档被替换时整批丢弃**——从「模块报了到、0.08 秒后 `/history` 就到了、但 `paint` 一条都没有」反推了两轮、75 条样本才敢下结论；这是规范里写明的行为，搜一次就到。
- **在 `useEffect` 回调里调 `useRef`**——触发 `Invalid hook call`，面板被错误边界接走，场景 74→23；Rules of Hooks 第一条就是它。
- **迟到的帧属于谁**——「请求身份」在请求层是老问题（latest-request-wins、请求 id 绑快照），在第四个同类 bug 之后才收敛成 `RequestId`；先看别人怎么解，第一个 bug 时就该收敛。

先查并不等于查完再动手：能测量就直接测量（本仓库大量结论来自日志与探针），但「语义层面的为什么」优先找文档，而不是靠改一版跑一遍去试。

### 4.3 常见症状 → 排查路径

| 症状 | 先看什么 |
| --- | --- |
| 输入框上沿空白 | `dock-state`：检查 `items`、`running`、`draftEmpty`、`pendingCompose` 和 `pendingNext` 是否符合当前状态 |
| 插件已安装但没挂载 | 检查宿主启动日志里的 `skipping profile bundle` 或加载错误，以及插件的 `module`、`apply` 和 `dock` 日志。DSH 可用 `/plugins/??…` 合并请求加载模块，固定的单文件地址可能返回 404。 |
| 一直「补写中…」 | `phase` 是否卡在 `loading`；有没有 `error`；`pendingNext` 是否在 manual 模式 |
| 有请求但没结果 | `request` 之后有没有 `first-delta`；`error` 的状态码（409 = 会话没加载） |
| 灰字不增长 | 确认 `paint` 事件是否随 delta 出现（painter 是否订阅了 store） |
| 采纳后又请求一次 | 看 `dedupe`/`reuse` 是否命中；`lastRequested` 认领是否被提前清空 |
| 重启后建议没了 | `cache-restored` 的条目数、`composer-quill-cache.json` 是否可写 |
| `/history` 恒为 0、`next` 报 `empty-thread` | 看日志的 `events` 字段：等于 3（只有引导事件）= 宿主没持有该会话的 transcript，插件无能为力（见 ARCHITECTURE 已知限制 1） |

### 4.4 环境变量

| 变量 | 作用 |
| --- | --- |
| `DSH_COMPOSER_QUILL_NO_CACHE=1` | 关闭宿主磁盘缓存（读与写都跳过）。单测默认开启，避免污染真实缓存 |
| `DSH_COMPOSER_QUILL_STATE_DIR` | 把日志/账本/缓存钉到一个目录（优先级最高）。单测默认指向临时目录 |

## 5. 发布清单

在 `docs/releases/UNRELEASED.md` 或 `--notes` 指定的文件中分别撰写英文和简体中文说明。两节都要有正文，子标题从三级开始。

```markdown
## English

- Quill keeps first-person examples when you ask for a draft reply.

## 简体中文

- 明确要求撰写回复时，Quill 会保留第一人称示例。
```

脚本将英文排在前面，自动添加语言跳转链接，只将中文正文写入 CHANGELOG。版本标题单独用于 GitHub Release。准备完成后会打印发布命令，待标签推送并确认 npm 发布成功后再执行。

```powershell
npm run release:prepare -- 0.35.8 --dsh (Get-Command dsh).Source
```

脚本同步版本和构建标记，生成版本说明，重建客户端，检查打包图片，并把候选包安装到临时 DSH profile。验证通过后，终端会显示归档位置，待发布说明会进入对应版本的文件。验证失败时恢复脚本修改的文件。默认从当前版本升级，使用受控流式响应。省略 `--dsh` 时从 npm 脚本的 PATH 查找启动器，装有多个 DSH 时可像示例一样显式指定。可用 `--from` 指定对照版本、`--notes` 指定说明文件，或用 `--live-model` 验证真实模型。

当上一版发布于当前宿主尚不支持的声明范围时（例如从只声明 alpha.1 的 `0.35.14` 发布 alpha.2 维护版），旧版会被宿主正确拒绝，不能先安装旧版再升级。此时给 `release:prepare` 加 `--fresh`，只把候选归档安装到新的临时 profile 并验证加载、模块、补写、Tab 采纳和撤销；`--fresh` 不能与 `--from` 同时使用。

更新界面截图时，在装有目标版本的 DSH 中使用测试草稿取景。两份 README 使用 `docs/assets/` 现行截图的 GitHub 原图地址，供 GitHub 和 npm 页面显示。完整图集在 [界面预览](DETAIL.md#界面预览)，插件市场从 `screenshots.json` 读取图片路径。CI 用 `npm run check:assets` 检查 README 和市场详情引用的文件是否随 npm 包发布，也检查旧版本引用的图片路径是否仍可用。

从 npm 升级并重启的实机验证使用临时 DSH 配置。先安装旧版，再安装新版并检查空白新会话、补写、Tab 采纳和撤销。

```powershell
python dev/verify/verify_installed.py --dsh (Get-Command dsh).Source --from 0.35.14 --to 0.35.15
```

验收脚本同时观察子节点和 `data-composer-quill` 属性。建议切换为撤销时，按钮与子元素可以原位复用，只观察子节点会漏记撤销状态。参见 [MutationObserver.observe](https://developer.mozilla.org/zh-CN/docs/Web/API/MutationObserver/observe)。

默认给补写使用可重复的流式响应。用 `--live-model` 走 DSH 实际配置的模型。验证待发布的本地包时，可通过 `--package` 指定 `npm pack` 生成的归档。

### 真实编辑器引用与选区回归

在仓库根目录运行 `python dev/verify/verify_editor_references.py`。依赖 dsh、npm、Python Playwright 和 Chromium。用临时 DSH_HOME 安装当前打包结果，在 DSH Web 0.3.0-rc.4 上验证。文件候选、补写响应、整段改写和聊天回复由本地测试提供，文件菜单、聊天引用、编辑器、采纳与撤销走真实界面。

八个场景覆盖文件和聊天引用的句中、句末采纳与原生 Ctrl+Z，以及两种引用并存时的键盘和鼠标采纳。对比采纳前后和撤销后的正文、引用类型、顺序、位置、可见性及标签，防止仅凭纯文本相等就误判通过。

同一脚本还验证普通草稿的非折叠选区：键盘正反向、全选和跨行选区下 `Tab` 不采纳、不记采纳或空按、选区与正文保留；点击建议前不丢失选区；折叠后追加恢复可用且原生撤销正常；整段改写与历史补全同样暂停并可在折叠后恢复。聊天正文的选区不阻塞当前输入框的采纳。

原生 `/` 与 `@` 菜单同时有续笔建议时，验证 `Tab`、`Shift+Tab`、`Enter`、`Esc`、方向键和无高亮加载态都先交给 DSH：`@` 插入文件引用，`/mod` 打开模型列表，关闭菜单后仍可由续笔采纳；另一个会话打开原生菜单不会阻塞当前会话。

### 真实编辑器发送锁定回归

在隔离临时 `DSH_HOME` 中运行 `python dev/verify/verify_editor_submission.py`。用异步浏览器路由暂缓真实的 `/api/session/prompt`，等续笔观察到的输入框变为 `contenteditable="false"` 后，共验证五个独立场景：点击已经显示的整段改写、自然失焦后的 Tab、测试将只读编辑器重新聚焦后的 Tab、点击之前采纳产生的撤销入口，以及放行一个发送后才返回的改写响应。核对锁定期间正文不变、无采纳/撤销/空按记录；放行后只发生一次提交，提交请求里是最初草稿或已采纳文本，助手回复后草稿为空。

### Windows 桌面端控件回归

在 Windows 上运行 `python dev/verify/verify_desktop_controls.py`。

脚本为真实 Electron 使用临时 `--user-data-dir`、临时 `DSH_HOME` 和本地假模型服务，并移除继承的 `ELECTRON_RUN_AS_NODE`，不会连接日常桌面配置。验证普通草稿选区拦截、折叠后采纳与原生撤销、`/mod` 的 Tab 原生模型列表，以及发送暂缓后的整段改写点击、撤销和迟到响应；桌面原生 RPC 的相对路径是 `api/session/prompt`，由测试包装器暂缓。结果覆盖 A/B/C，均无续笔误采纳或草稿改写。

`verify_editor_references.py`、`verify_editor_submission.py` 支持用环境变量 `QUILL_TEST_DSH` 指向指定旧宿主的启动器；这个入口只用于隔离验证。当前候选包在 `0.2.2-rc.5` 与 `0.2.3-alpha.4` 上分别通过 28 项行为场景（8 项文件和聊天引用、10 项选区、10 项原生菜单）；另有 3 次模块加载检查，不混入行为场景计数。发送锁定测试单独统计：Web `0.3.0-rc.4`、`0.2.2-rc.5`、`0.2.3-alpha.4` 各通过 5 项（鼠标、自然失焦 Tab、只读仍聚焦 Tab、撤销、迟到响应）。`npm run check:compat` 另覆盖旧版到候选包的升级、模块加载、组字、补写、采纳和撤销。

### 真实编辑器提示栏对齐回归

在隔离临时 `DSH_HOME`、本地假模型和受控预测响应下运行 `python dev/verify/verify_editor_alignment.py --evidence-dir <目录>`；该参数指定仓库外的证据目录，脚本保存完整窗口与裁切后的修复前后对比截图。脚本在真实 DSH Web `0.3.0-rc.4` 中读取提示栏、原生输入卡片、编辑器文字区和操作按钮的实际 CSS 像素坐标，要求外框左右边界与输入卡片相差不超过 2px、各状态提示正文左缘与输入文字区左缘相差不超过 2px，多候选切换和 Tab／撤销／重试操作不越过输入文字区右缘；同时验证多候选正文仍同时出现在上沿和原生占位符，未改预测、采纳或快捷键逻辑。

覆盖最大化、普通、窄窗口、左侧栏收起与展开、右侧原生面板并排、真实回合使 dock 行节点替换、空框下一条加载与三候选、普通补写、草稿增高后的加载／采纳／撤销、失败、真实 `/goal` 进度条出现／清除／消失、整页重载、新建及切回会话，以及并排的两个活动窗口。基线上可见旧实现的节点被宿主替换后 CSS 变量为空、外框不显示，提示栏退到面板起点；修复后回调 ref 的节点状态触发对齐重新挂接。

### Windows 桌面提示栏对齐回归

修改建议栏挂载、输入卡片布局或宿主适配后，在发布前运行 `npm run test:desktop:alignment`。需要中文 Windows 桌面会话、中文 DSH、Python Playwright 和 npm。将目标安装目录下的 `resources/runtime/cli/bin` 放到 PATH 前面。测试选择首个带桌面程序的启动器，输出实际路径，使用临时配置与本地模型替身。运行期间会弹出并调整隔离窗口，请勿操作该窗口。此项依赖真实桌面，单独运行，不放入跨平台的 `test:all`。

默认打包工作树。验收指定归档并保存每个检查点的截图与坐标可运行下列命令。请为不同版本选用不同的仓库外目录。

```powershell
npm run test:desktop:alignment -- --package $archive --evidence-dir $evidence
```

共 15 个检查点，覆盖最大化、等待回复、三候选、目标进度条出现和清除、切换候选、收放侧栏、窄窗口、宽度恢复、补写、采纳和撤销。正文左缘和输入文字区对齐，预测右缘对齐，多种状态下检查外框左右边缘及其与卡片的接缝，容差均为 2 CSS 像素。按实际选中的候选核对灰字，避免把学习排序当成显示错误。窄屏宿主隐藏原生占位时仍检查上沿。检查失败或未跑全均以非零状态退出。

### 真实编辑器离线回放

在可使用 dsh、npm、Python Playwright 和 Chromium 的环境运行 `python dev/verify/verify_editor_trace.py`。脚本打包当前工作区，在临时 DSH_HOME 安装本地包并启动 Web 界面。插件安装沿用本机包管理器，预测请求在浏览器内拦截，不需要模型密钥。不使用日常会话。此项依赖本机宿主，单独运行。

从最后一次输入计时，request 是发起请求，delta 是注入首段，frame 是预览元素有布局且有文字的首个动画帧回调，final 是注入定稿。固定流按 100 毫秒启动、每 130 毫秒一帧模拟，检查连续输入、分块展示、Tab、点击撤销、继续输入取消旧请求及迟到数据。另从开发集的严格回放读取三条宿主事件流检查沉默。结果与限制见 [M2 审查](plans/M2_EVALUATION_AUDIT.md#9-真实编辑器回放)。

### 宿主兼容性回归

在仓库根目录用 `npm pack` 生成本地候选包。准备 Node.js 24.22.3 或兼容版本，以及 Python Playwright 和 Chromium。下面的命令从 npm 下载固定的 DSH `0.2.2-rc.5` 和 `0.2.3-alpha.4`，为每个宿主创建独立的临时 profile。验证分两次启动，检查浏览器实际请求的模块、页面挂载和客户端版本，再验证组字、补写、Tab 采纳与撤销。补写使用受控流式响应。

```powershell
npm run check:compat -- --from 0.35.2 --to 0.35.3 --package ./dsh-composer-quill-0.35.3.tgz
```

Linux 下先检查 `xdg-user-dir DOCUMENTS` 是否返回可写的绝对路径，且不同于主目录。DSH 在首次启动时用它创建默认工作区。若只看到「选择工作区」，插件即使已加载，输入框也可能尚未挂载。受控响应模式无需登录，脚本会关闭首次启动时可选的登录提示。

测试候选包时加 `--package` 并传入归档路径。核对新宿主时，用可重复的 `--runtime` 传入确切版本。

2026-12-23 的独立兼容补丁将 `engines.dsh` 扩为 `>=0.2.1-rc.2 <0.4.0-0 || 0.4.0-alpha.1`：保留原 0.2/0.3 范围，只新增当前实测的精确版本 `0.4.0-alpha.1`，不接受该版本前后的其他 0.4 预发布或正式版。已核对安装版升级索引中从 `0.3.0-rc.4` 到 `0.4.0-alpha.1` 的条目；其中 Agent 工厂、事件、工具注册表、工作区与持久化变更不属于续笔使用的宿主面，续笔依赖的模块加载、`webServer`、`clientModules`、会话输入槽位与浏览器输入动作未列出破坏性改名。在隔离真实 Web `0.4.0-alpha.1` 中验证了模块加载、自动补写、下一句、Tab 与点击采纳、撤销、文件及聊天引用；隔离 Windows 桌面 `0.4.0-alpha.1` 中验证了 Tab/点击采纳、撤销、重复补写及提示栏对齐。纯 `0.35.13` 基线的旧归因缺陷（例如多窗原生菜单下写入成功但缺 `adopted` 遥测的断言）不随本兼容补丁修改，不能把本轮宿主适配当作那些修复已发布。

2026-12-26 的维护补丁将 `engines.dsh` 扩为 `>=0.2.1-rc.2 <0.4.0-0 || 0.4.0-alpha.1 || 0.4.0-alpha.2`，只新增实测的 `0.4.0-alpha.2`，仍不接受该版本之后的 0.4 预发布或正式版。已核对安装版升级索引中从 `0.4.0-alpha.1` 到 `0.4.0-alpha.2` 的条目；续笔未使用本版变更的 `agentLoop.create()`、`ctx.timer`、Workspace Files、Forge、session search 或 PTC runtime，继续使用 `ctx.agents.get`、原 Web 插槽和输入框契约。在隔离真实 Web `0.4.0-alpha.2` 中验证了下一句预测、Tab 采纳与原生撤销、草稿改写建议、采用改写及撤销恢复。该维护补丁不改提示词、排序、过滤或交互逻辑。

仅在 DSH 关闭时用 `dev/tools/rebuild-usage.mjs --write` 从本机日志恢复总量。工具保留原有会话与清空时间，跳过清空前的记录。轮转、旧版缺失字段以及非 DeepSeek 模型会影响估算，无法还原丢失的会话明细。默认试算不写盘。

### 提交与发布

1. 跑 `npm run release:prepare` 并传入目标版本。检查生成的发布说明和 Git diff。
2. `npm test` 全绿（或 `node test/smoke-test.mjs`）。
3. `npm run test:ui` 全绿（改过 `client/` 先 `npm run build:client`；改过 `dev/harness/src.js` 会由脚本重建 bundle）。
4. 相关真机脚本跑一遍，确认没有回归。涉及插件加载、升级或输入框集成时，用 `npm run check:compat` 验证候选包。
   同机再跑一次 `npm run check:funnel`（读取 `~/.dsh/composer-quill.log`）：退出码必须是 0。要单独查看指定版本的数据，可运行 `node dev/probes/funnel.mjs --days=1 --build=0.33.24`。
   漏斗会把 `produced` 或 `capture`（宿主产出）和 `shown`（客户端首次展示）按 ID 对齐。展示率以有展示记录的版本的宿主产出为分母，展示后的采纳率以可见建议为分母。提前采纳时，流被取消仍保留已展示及采纳记录。旧日志缺少展示事件，只能计算按产出统计的历史比率。

   提交前还过两条风格检查，都在 CI 里跑：

   - `npm run check:comments` —— 落在调用实参位置的块注释，上方必须空一行（`dev/tools/lint-comments.mjs`，只判形状不判措辞，JSDoc 与行内注释不在规则内）；
   - `npm run check:scratch` —— 临时脚本一律放 `dev/probes/`、文件名以 `_` 开头（`.gitignore` 已挡），并且要能过语法检查（`node --check` / `compile()` / `bash -n`）。
   `2` 表示同版本 ID 有不同结局。按版本分别检测，不能让另一版本较早的事件遮住后续冲突。即使指定 `--build` 后混合 ID 不进入比率，所选版本内的冲突也要检查。新版恢复 ID 同样检查。

   旧版归属不确定时单列 `ambiguous legacy ids`。仅限 0.33.18 至 0.33.23 的「草稿指纹加短进程序号」ID，且相异结局之间记录了该版本的客户端 module 加载。旧宿主重启可以复用序号，客户端重新加载本身不能证明宿主重启。不同加载段之间的此类记录默认告警。同段冲突优先，缺少版本、只有 dock 重挂载或新版 ID 均不豁免。诊断分类可重叠，统计仍采用首个结果。用 `npm run check:funnel -- --strict-legacy` 让不确定记录也返回 2。

   升级后出现 `across an upgrade` 是预期的，不会让退出码变红。
   `3` 表示**什么都没读到**（日志不存在，或窗口内 0 行）——那不是通过，是这台机器上没有可查的证据。
   全新 clone、没装过插件的机器上这是正常现象；把它接进自动化时加 `--allow-empty`，会打印
   `allowed by --allow-empty` 并以 0 结束（仍然是显式的「没查」，不是「查过没问题」）。

   | 输入 | 默认 | `--allow-empty` |
   | --- | --- | --- |
   | 日志不存在 | 3 | 0 |
   | 文件存在、窗口内 0 行 | 3 | 0 |
   | 有行、只有跨版本冲突 | 0 | 0 |
   | 仅旧版归属不确定 | 0（告警） | 0（告警） |
   | 有行、出现同版本确定冲突 | **2** | **2** |

   最后一列只有第一、二行会变：这个开关只回答「这里允许没有日志吗」，不软化任何发现。
5. 更新 `docs/`、`README.md`（英文）与 `README.zh.md`（中文）的变更表。
6. 提醒使用者**彻底退出 DSH 再打开**。

## 6. 容易踩的坑

1. **按行号切代码会连声明一起删掉**——本仓库踩过一次（`retriedFor` 被误删导致 `ReferenceError`）。改完必须 `node --check` 并跑单测。
2. **CRLF**：脚本里做多行替换前先 `.replace(/\r\n/g, '\n')`，否则模式匹配不到。
3. **测试污染真实缓存**：宿主缓存会落盘，单测必须带 `DSH_COMPOSER_QUILL_NO_CACHE=1`。
4. **渲染期副作用**：任何 `fetch`/上报都要放 effect，否则并发渲染会重复发送。
5. **不要把共享工作绑在单个请求的 AbortSignal 上**：浏览器每次按键都会 abort 上一个流。
6. **`final` 是权威值**：客户端显示必须以它为准，不能用增量拼出来的文本。
7. **MSYS 会改写「看起来像 POSIX 路径」的参数**：`--out /tmp/x` 到 python 手里是 `C:\Users\…\Temp\x`，
   而 `/c/Users/…` 会被 node 读成 `C:\c\Users\…`。写命令时用 `C:/Users/…`，或 `MSYS2_ARG_CONV_EXCL='*'`。
   同一条规则也会改写 **grep 的模式串**：`git grep '[/]tmp[/]'` 这种加括号的写法可避开，
   否则搜的是被改写后的字符串（曾经因此得到一次假阴性）。
8. **`${var%%:*}` 这类按冒号切分的写法在 Windows 上会从盘符处截断**：`C:/Users/x` → `C`。
   仓库里没有 shell 脚本，所以这条只影响临时命令；要切分就用变量分开存，别切路径。

## 可访问性

三条行为由测试守着：

- 播报只在结果落定时发生一次（500ms 尾随），不随流式增量逐帧刷新——`describeAnnouncement()` 有单测，S34 用 MutationObserver 数实际变化次数
- 设置卡片的四个控件都带 `aria-label`；S33 通过 `showSettings()` 挂载设置槽后逐个检查
- 建议显示时 `Tab` 被采纳占用；`Esc` 关掉后 `Tab` 交还宿主——S35 用**可信**键（`page.keyboard`）验证焦点真的移走，合成事件不触发焦点遍历

测试能证明的属性有限：读屏器实际怎么念、念得对不对，只能人耳确认。

- `dev/probes/fabrication.mjs`：机械编造探针，`--gate` 有编造即退出 1。
