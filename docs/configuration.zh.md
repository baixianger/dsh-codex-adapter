# 配置与授权

[返回 README](../README.zh.md) · [English](configuration.md)

## 凭证

适配器读写 `$DSH_HOME/.openai-codex-auth.json`（未设置 `$DSH_HOME` 时为 `~/.dsh`），格式与 Codex CLI 登录产出的一致：

```json
{ "version": 1, "credential": { "type": "oauth", "access": "…", "refresh": "…", "expires": 0 } }
```

因此已有登录可继续使用，刷新会写回同一文档，无需重新登录；文件以原子 rename 写入并置为 `0600`，文档损坏时显式报错而不是降级成半个凭证。可用 `credentialFile` 指向其它绝对路径。

在 harness 内，凭证改存在一条 `ctx.credentials` 记录里，设置卡片里的登录也写到这里。记录存在时永远优先；记录还空着时**同时读文档**，所以用 CLI 登录（或从 Codex CLI 导入）后不必再登录一次——首次刷新会把它收编进记录，此后只有一个写入者。注销会同时清掉两个平面：读会回退到的凭证，不能在一次注销后还活着。

## 配置

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `credentialFile` | `$DSH_HOME/.openai-codex-auth.json` | Codex OAuth 文档的绝对路径。 |
| `displayName` | `Codex` | 模型选择界面显示的名称。 |
| `streamIdleTimeoutMs` | `300000` | 流式空闲多久判定失败。 |
| `requestImagePixelBudget` | `2560000` | 请求图像的总像素预算。 |
| `requestImageMaxBytes` | `1073741824` | 单张请求图像的字节上限。 |
| `imagegen.enabled` | `true` | 是否允许 `imagegen` 工具调用 Codex 图像端点。 |
| `imagegen.model` | `gpt-image-2` | `imagegen` 请求的图像模型。 |
| `search.enabled` | `true` | 是否把这条路由提供给 `ctx.web`；部署方通过指定 `openai-codex` 来选中它。 |
| `search.model` | `gpt-5.6-sol` | 独立搜索端点运行的模型。 |
| `search.mode` | `cached` | `cached` / `indexed` / `live` 三档服务端检索。 |
| `search.contextSize` | `medium` | 搜索上下文大小：`low` / `medium` / `high`。 |
| `search.maxOutputTokens` | `10000` | 单次搜索响应的输出预算。 |

## 配置放在哪

三个平面，按生效顺序：

| 平面 | 文件 | 决定什么 |
| --- | --- | --- |
| Bundle 组合层 | 本包的 `cordis.patch.yml` | 路由默认值：覆盖 harness 的 `agent-default-model` 行（`provider: openai-codex`、`model: gpt-5.6-sol`），并插入我们的行及上面的默认配置。 |
| 你的 profile | `$DSH_HOME/profiles/<name>/cordis.patch.yml`，或 `--patch <file>` | 部署级覆盖。补丁会**整块替换**该行的 `config`，所以每个键都要重述。 |
| 设置文档 | `$DSH_HOME/settings.yaml`（热加载，UI 写的就是它） | 已保存的模型选择。这里的 `agent-default-model:` **优先于**组合层默认值。 |

```yaml
# $DSH_HOME/profiles/web/cordis.patch.yml —— 不改包，直接覆盖我们的行
- id: llm-openai-codex-adapter
  config:
    displayName: Codex (work)
    credentialFile: /Users/me/.codex/alt-auth.json
    streamIdleTimeoutMs: 600000
    requestImagePixelBudget: 2560000
    requestImageMaxBytes: 1073741824
```

```yaml
# $DSH_HOME/settings.yaml —— 把 Codex 设为默认模型（等价于在 UI 里选它）
agent-default-model:
  provider: openai-codex
  model: gpt-5.6-sol
```

harness 自带的 `llm-pi-ai:` 设置段配置的是它那个休眠 pi-ai adapter（面向 **API key** 路由）；本适配器负责 Codex 的 **OAuth** 路由，因此那一段不描述它。

## 授权

该路由需要一份 Codex OAuth 凭证。它读取的文档同时也是适配器写入的文档，因此已有登录可直接使用，令牌刷新由 pi-ai 在 store 锁下写回。有效期可查且不会泄露令牌：

```sh
dsh-codex-adapter status      # 仅元数据：账号、到期时间、是否有刷新令牌
```

| 命令 | 作用 |
| --- | --- |
| `status` | 报告凭证元数据，绝不打印令牌。 |
| `login` | 走 provider 自己的 OAuth 流程：打印它给出的 URL 或设备码，并转发它要问的问题。 |
| `logout` | 删除凭证文档。 |
| `import [path]` | 把 Codex CLI 的登录（`$CODEX_HOME/auth.json`，默认 `~/.codex/auth.json`）复制进本适配器的文档——不需要联网，也不需要浏览器。 |

装上 bundle 后，可执行文件已链接在 profile 里：

```sh
cd "$DSH_HOME/profiles/web" && pnpm exec dsh-codex-adapter status
# 或
node "$DSH_HOME/profiles/web/node_modules/dsh-codex-adapter/lib/cli.js" status
```

`--credential-file <path>` 可让任何命令操作另一份文档，因此可以先导入到临时文件确认无误，再替换线上凭证。

只有在刷新链断掉时才需要重新登录：`status` 报 `expired: true`，或请求以授权错误失败。最快的恢复方式是从 Codex CLI 文档导入；不依赖 CLI 的方式则是 `login`。
