# 配置与授权

[返回 README](../README.zh.md) · [English](configuration.md)

## 多账户与额度恢复

在 Codex 设置页选择「添加账号」，在授权页确认登录的身份。已有登录自动作为第一个账户。同一身份再次登录会更新授权。选择「设为主账号」把该账户移到列表首位，其他账户相对顺序不变。若该账户仍在冷却，会立即查看官方用量，只有确认可用才切换使用。设置对整个插件实例生效，不按会话隔离。只添加允许处理相同会话内容的账户，切换后上下文会发给另一个账户。

- 主备（默认）：按列表顺序选择。A 耗尽后使用 B。B 服务期间，约每分钟检查排在前面但仍在冷却的账号，因此官方提前重置不用等本地记录的时间到点。只有确认可用，下一次请求才回到 A，不打断正在输出的 B；仍不可用或无法确认时继续使用 B。
- 顺序：只在当前账户额度耗尽时切换，恢复后不抢回。
- 手动：仅使用主账户。若想等这个账户恢复而不消耗备用账户额度，选择此模式。

已输出内容或工具调用的请求不会自动重放。图片和搜索使用选中的账户，但不按工具的独立限额重试。

## 额度恢复后自动续跑

默认关闭。在 Codex 设置页的下拉框中选择会话并确认。下拉框只列出后台认为下一次使用 `openai-codex` 的普通会话；其他 Provider、空白会话和子代理会话不会出现在列表中。一次只能绑定一个会话，换目标前先解除绑定。绑定时会重新检查实际提供方，不根据会话标题或模型名称猜测。该功能需要 DSH 0.3.0-rc.1 的会话和持久化服务。

无可用账户时本轮请求会结束。只有已绑定会话的主模型请求在尚未输出时因额度耗尽停止，才会留下等待记录。其他会话需手动继续。按实际重置时间复查，不固定等待五小时。重启后仍可恢复检查。只有确认额度恢复、原会话空闲且仍停在同一模型和步骤，插件才会通过 Steer 发送一条继续工作的消息。用户停止、已继续、出现新输入或切换驱动时不补发。等待期间用「解除绑定」取消。投递前先持久化领取状态；如果此时崩溃，宁可停在「已暂停」也不重复投递，请检查进度后手动继续并重新绑定。

模型请求的额度错误还包括 Codex 事件返回的 `The usage limit has been reached`；插件仍会用额度接口独立确认，不把普通限流当作额度耗尽。重试策略使用 DSH 0.3 的解析格式，避免失败步骤再次触发 `retryableCodes` 未定义异常。

## 凭证

适配器读写 `$DSH_HOME/.openai-codex-auth.json`（未设置 `$DSH_HOME` 时为 `~/.dsh`），格式与 Codex CLI 登录产出的一致：

```json
{ "version": 1, "credential": { "type": "oauth", "access": "…", "refresh": "…", "expires": 0 } }
```

因此已有登录可继续使用，刷新会写回同一文档，无需重新登录；文件以原子 rename 写入并置为 `0600`，文档损坏时显式报错而不是降级成半个凭证。可用 `credentialFile` 指向其它绝对路径。

在 DSH 内，账户和切换设置保存在同一条 `ctx.credentials` 记录中。记录为空时读取上面的文档，首次写入时收编。记录存在后请在设置页添加或移除账户，移除最后一个账户才清理回退文档。独立 CLI 只管理本地文档，`logout` 移除文档中的主账户。不要用旧版写入多账户记录，旧版刷新可能丢弃附加账户。

## 配置

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `credentialFile` | `$DSH_HOME/.openai-codex-auth.json` | Codex OAuth 文档的绝对路径。 |
| `displayName` | `Codex` | 模型选择界面显示的名称。 |
| `streamIdleTimeoutMs` | `300000` | 流式空闲多久判定失败。 |
| `requestImagePixelBudget` | `2560000` | 请求图像的总像素预算。 |
| `requestImageMaxBytes` | `1048576` | 单张请求图像的字节上限。 |
| `imagegen.enabled` | `true` | 是否允许 `imagegen` 工具调用 Codex 图像端点。 |
| `imagegen.model` | `gpt-image-2` | `imagegen` 请求的图像模型。 |
| `search.enabled` | `true` | 是否把这条路由提供给 `ctx.web`；部署方通过指定 `openai-codex` 来选中它。 |
| `search.model` | `gpt-5.6-sol` | 独立搜索端点运行的模型。 |
| `search.mode` | `cached` | `cached` / `indexed` / `live` 三档服务端检索。 |
| `search.contextSize` | `medium` | 搜索上下文大小：`low` / `medium` / `high`。 |
| `search.maxOutputTokens` | `10000` | 单次搜索响应的输出预算。 |

## 配置放在哪

设置页通过当前条目 ID 保存图片和搜索选项。DSH 0.3 默认总预算为 20 MiB，分成 20 份，单图实际编码上限为 0.75 MiB。

```yaml
# $DSH_HOME/profiles/web/cordis.patch.yml —— 不改包，直接覆盖我们的行
- id: llm-openai-codex-adapter
  config:
    displayName: Codex (work)
    credentialFile: /Users/me/.codex/alt-auth.json
    streamIdleTimeoutMs: 600000
    requestImagePixelBudget: 2560000
    requestImageMaxBytes: 1048576
```

```yaml
# $DSH_HOME/profiles/web/cordis.patch.yml
- id: agent-default-model
  config:
    provider: openai-codex
    model: gpt-5.6-sol
```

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
