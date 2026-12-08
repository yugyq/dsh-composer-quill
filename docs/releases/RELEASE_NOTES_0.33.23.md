## 一句话

`engines.dsh` 以前把 0.2.x 的**预发布版**（`0.2.2-rc.5`、`0.2.3-alpha.4` 这类）全部拒掉，宿主于是静默不加载插件；现在它们会被收下。

## 症状

在预发布宿主上，插件「装了、但没跑」：

- profile 的 `package.json` 依赖里有它，`dsh.profile.bundles` 里也列着；
- 页面里 `[data-composer-quill]` **0 个节点**，`__DSH_COMPOSER_QUILL_TOKEN__` 是 `undefined`；
- 插件的状态日志一行都不写；
- `/composer-quill/models`、`/plugins/dsh-composer-quill/client.js` 都是 **404**。

## 原因

宿主用 `@deepseek-ai/dsh-app-boot` 里的 `satisfies(runtimeVersion, range)` 判定（`lib/index.js` 里那一行），**没有** `includePrerelease`。而 semver 对预发布版的规则是：range 里必须有一支比较器，和它处于**同一个 `major.minor.patch` 元组**并且带预发布标记。

原来的写法 `>=0.2.1-rc.2 <0.3.0-0` 只有 `0.2.1` 这一个元组带预发布，于是：

| 版本 | 旧 range | 新 range |
| --- | --- | --- |
| `0.2.1-rc.2` | ✅ | ✅ |
| `0.2.2` | ✅ | ✅ |
| `0.2.2-rc.5` | ❌ | ✅ |
| `0.2.3-alpha.4` | ❌ | ✅ |
| `0.3.0-0` / `0.3.0-rc.1` / `0.3.0` | ❌ | ❌ |
| `0.4.0-alpha.1` | ❌ | ❌ |

## 改法

按元组枚举到 0.2.9：

```
>=0.2.1-rc.2 <0.3.0-0
|| >=0.2.2-0 <0.3.0-0
|| >=0.2.3-0 <0.3.0-0
… || >=0.2.9-0 <0.3.0-0
```

## 证据

- `test/smoke-test.mjs` 的 `the manifest admits the runtimes we test and refuses 0.3 prereleases` 从「比对字面量」改成用 `semver.satisfies()` 逐版本真跑，六个「必须收」+ 五个「必须拒」。
- 把 range 改回旧的那一条，这条检查立刻红：`0.2.2-rc.5 must be admitted`。
- 330 单测 / 97 浏览器场景 / `tsc` / `check:client` / `check:comments` / `check:version` 全绿。

## 还没证到的部分

这台机器上的隔离实例（`0.2.3-alpha.4`）在改完 range 之后**仍然**没有挂载插件——宿主连
`/plugins/dsh-composer-quill/client.js` 都返回 404，说明它在更早的步骤就没把 bundle 注册进去，
不只是 engines 一道门。这条留作 issue #21 的后续，不在本版声称已修好「alpha 上可用」。

想在日常环境里拿到真实数据，最短路径仍是：重启一次桌面 DSH（它的 `node_modules` 已软链到本仓库），
然后随便打几个字、把灰字尾巴自己敲完，`funnel` 里就会多一条 `stage=followed`。
