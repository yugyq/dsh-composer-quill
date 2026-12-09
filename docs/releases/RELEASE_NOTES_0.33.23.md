# 续笔 0.33.23

本版在 `engines.dsh` 中显式列出 `0.2.2` 到 `0.2.9` 的预发布范围。这会影响按 semver 默认规则检查清单的工具。

## 兼容性更正

已核对 `@deepseek-ai/dsh-app-boot` 的 `0.2.1-rc.2`、`0.2.2-rc.5`、`0.2.3-alpha.4` 三个 npm 发布包。三版都以 `{ includePrerelease: true }` 检查 `engines.dsh`。下表按这个宿主口径求值，旧范围为 `>=0.2.1-rc.2 <0.3.0-0`。[issue #21](https://github.com/yugyq/dsh-composer-quill/issues/21)

| DSH 版本 | 旧范围 | 0.33.23 范围 |
| --- | --- | --- |
| `0.2.1-rc.1` | 拒绝 | 拒绝 |
| `0.2.1-rc.2` | 允许 | 允许 |
| `0.2.2-rc.5` | 允许 | 允许 |
| `0.2.3-alpha.4` | 允许 | 允许 |
| `0.2.9-beta.1` | 允许 | 允许 |
| `0.2.10-beta.1` | 允许 | 允许 |
| `0.3.0-0`、`0.3.0-rc.1`、`0.3.0` | 拒绝 | 拒绝 |

## 当时观察到的挂载失败

隔离实例的 profile 列出了插件，但页面没有挂载点，插件状态日志为空，`/composer-quill/models` 和 `/plugins/dsh-composer-quill/client.js` 都返回 404。调整兼容范围后仍可看到这组症状。现有记录不足以区分 profile 跳过与 bundle 加载失败，根因待核实。

## 在隔离配置中复测

用 npm 发布的 DSH `0.2.3-alpha.4` 启动 Web 宿主。在两个独立的临时 profile 里分别安装续笔 `0.33.21` 和 `0.33.23`。两个版本都挂载了输入框上沿，日志都有 `module`、`apply` 和 `dock`。浏览器实际加载的 `/plugins/??…` 合并请求及页面内带令牌的 `POST /composer-quill/models` 均返回 200。

两次复测中，直接访问 `/plugins/dsh-composer-quill/client.js` 都返回 404，直接 `GET /composer-quill/models` 都返回 405。排查时以浏览器实际加载的模块请求、挂载节点和插件日志为准。最初记录的未挂载现象在这次 Web 对照中没有复现。
