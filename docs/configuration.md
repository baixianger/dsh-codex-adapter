# Configuration & authorization

[Back to README](../README.md) · [简体中文](configuration.zh.md)

## Accounts and quota recovery

Use **Add account** in Codex settings and check the identity on the authorization page. The existing login becomes the first account. Signing in again updates a matching identity. **Make primary** moves a row to the front, preserving the order of the other accounts. If that account is cooling down, it also checks its official usage immediately and switches only after availability is confirmed. This is instance-wide. Add only accounts authorized to process the same conversation history; switching sends context to the next account.

- Priority (default): use the first available account. When A runs out, use B. While B serves, check a cooled higher-priority account about once a minute so an official early reset is noticed before the recorded deadline. Only a positive confirmation returns the next request to A without interrupting B; an unavailable or unknown result keeps using B.
- Sticky: stay with the fallback until its quota runs out.
- Manual: use only the primary. Choose this to avoid spending backup quota.

Never replay a partially delivered response or tool call. Image generation and search follow the selected account but do not replay on tool-specific limits.

## Resume when quota resets

Off by default. In Codex settings, choose a session from the dropdown and confirm. It lists only ordinary sessions whose next recorded model is `openai-codex`; other providers, blank sessions and subagents are omitted. Bind only one session at a time; unbind before selecting another. Binding rechecks the actual provider, not the title or model name. Requires DSH 0.3.0-rc.1 session and storage services.

When no eligible account remains, the request ends. Only a bound agent-loop step blocked on quota before output records a pending continuation. Other sessions require manual continuation. The check survives restarts and follows the reported reset time, not a fixed five-hour delay. On confirmed recovery the plugin sends one Steer message only if the original session is idle on the same model and step. Manual stops, new input, changed providers and newer work prevent replay. Unbind to cancel. A durable claim precedes delivery: a crash in this interval leaves the watcher paused rather than risking duplicate work. Review progress, continue manually and rebind if necessary.

Quota classification also recognizes the Codex event text `The usage limit has been reached`, but still confirms it with the usage endpoint so ordinary throttling is not treated as exhaustion. The provider retry policy uses the DSH 0.3 resolved shape, preventing an undefined `retryableCodes` error during failed-step handling.

## Credentials

The adapter reads and writes the Codex OAuth document at `$DSH_HOME/.openai-codex-auth.json` (`~/.dsh` when `$DSH_HOME` is unset), in the format the Codex CLI login already produced:

```json
{ "version": 1, "credential": { "type": "oauth", "access": "…", "refresh": "…", "expires": 0 } }
```

An existing login therefore keeps working, refreshes write the same document, and no re-login is needed. The file is written `0600` by atomic rename; a malformed document fails loudly rather than degrading to a partial credential. Set `credentialFile` to an absolute path to point at another document.

DSH keeps accounts and routing settings in one `ctx.credentials` record. When empty it falls back to the document and adopts it on the first write. Once populated, manage accounts in Settings. Removing the last account clears the fallback file too. The standalone CLI manages only the file; `logout` removes its primary account. Avoid writing multi-account records with older versions: a refresh can drop additional accounts.

## Configuration

| Field | Default | Meaning |
| --- | --- | --- |
| `credentialFile` | `$DSH_HOME/.openai-codex-auth.json` | Absolute path of the Codex OAuth document. |
| `displayName` | `Codex` | Name shown by model-selection surfaces. |
| `streamIdleTimeoutMs` | `300000` | Provider-idle interval before a stream is failed. |
| `requestImagePixelBudget` | `2560000` | Total-pixel budget for request images. |
| `requestImageMaxBytes` | `1048576` | Per-image byte cap for request images. |
| `imagegen.enabled` | `true` | Allow the `imagegen` tool to call the Codex image endpoints. |
| `imagegen.model` | `gpt-image-2` | Image model requested by `imagegen`. |
| `search.enabled` | `true` | Offer this route to `ctx.web`; a deployment selects it by naming `openai-codex`. |
| `search.model` | `gpt-5.6-sol` | Model the standalone search endpoint runs. |
| `search.mode` | `cached` | `cached`, `indexed`, or `live` server-side retrieval. |
| `search.contextSize` | `medium` | `low`, `medium`, or `high` search context. |
| `search.maxOutputTokens` | `10000` | Output budget for one search response. |

## Where this configuration lives

Settings writes image and search changes to the current profile entry. In DSH 0.3 the 20 MiB base64 budget is split into 20 shares, giving each encoded image up to 0.75 MiB.

```yaml
# $DSH_HOME/profiles/web/cordis.patch.yml — override our row without touching the package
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

## Authorization

The route needs a Codex OAuth credential. It reads the document the adapter also writes, so an existing login keeps working and token refreshes are written back by pi-ai under the store lock. Expiry is visible without exposing the token:

```sh
dsh-codex-adapter status      # metadata only: account, expiry, refresh presence
```

| Command | What it does |
| --- | --- |
| `status` | Reports the stored credential's metadata. Never prints tokens. |
| `login` | Runs the provider's own OAuth flow, printing the URL or device code it issues and forwarding what it asks. |
| `logout` | Removes the credential document. |
| `import [path]` | Copies the Codex CLI login (`$CODEX_HOME/auth.json`, default `~/.codex/auth.json`) into this adapter's document — no network, no browser. |

With the bundle installed, the binary is linked in the profile:

```sh
cd "$DSH_HOME/profiles/web" && pnpm exec dsh-codex-adapter status
# or
node "$DSH_HOME/profiles/web/node_modules/dsh-codex-adapter/lib/cli.js" status
```

`--credential-file <path>` points any command at another document, so an import can be staged before it replaces the live credential.

Re-login is needed only when the refresh chain breaks: `status` reports `expired: true`, or a request fails with an auth error. Importing the Codex CLI document is the cheapest recovery; `login` is the one that does not depend on the CLI being installed.
