# Releases

## 0.2.0-rc.12 · 2026-12-27 · DSH >=0.2.2-rc.1 <0.3.0 (including 0.3.0-rc.1)

While a backup serves in Priority mode, re-check a cooled higher-priority account about once a minute through the usage endpoint, so an official early reset is noticed before the recorded deadline. Only positive confirmation switches the next request back. **Make primary** now checks a cooled account immediately and reports when quota still blocks the switch. Sticky does not poll the skipped primary, and checks never send a model request.

## 0.2.0-rc.11 · 2026-12-22 · DSH >=0.2.2-rc.1 <0.3.0 (including 0.3.0-rc.1)

Optional Fast mode for supported Codex chat models. Off by default. The profile-wide setting takes effect on subsequent requests without changing the model ID or reasoning effort. Fast can consume more allowance or credits.

Show image preparation, generation/editing, elapsed time and outcome from DSH call events. Successfully saved files use native turn-end deliverables; the original attachment stays available for unsaved images. No synthetic stages, extra model calls, or change to the model-facing image payload. Without the host turn/file services, only the tool card is available.

## 0.2.0-rc.10 · 2026-12-21

Use Codex Adapter as the settings and plugin display name, with a monochrome cloud-terminal mark on the settings navigation rail. No change to the provider id or account data. DSH >=0.2.2-rc.1 and <0.3.0 (including 0.3.0-rc.1).

## 0.2.0-rc.9 · 2026-12-20

Match DSH Models settings chevrons and spacing for switching policy, session and search mode. Native menus remain in use. DSH >=0.2.2-rc.1 and <0.3.0 (including 0.3.0-rc.1).

## 0.2.0-rc.8 · 2026-12-19

Settings → Codex → Add account now uses the adapter's pool-aware OAuth writer directly, even when the host already owns the shared pi-ai authorization key. Cancellation is scoped to the settings attempt. Other host sign-in surfaces are unchanged; use Add account for multiple logins. Previously lost accounts must be added again. Targets DSH >=0.2.2-rc.1 and <0.3.0 (including 0.3.0-rc.1).

## 0.2.0-rc.7 · 2026-12-19

Keep distinct emails separate when Codex identity hints collide. Check the stored roster before and after a login, reject cross-email refreshes and avoid overwriting a concurrent login during legacy credential adoption. These checks do not restore previously lost accounts. Targets DSH >=0.2.2-rc.1 and <0.3.0 (including 0.3.0-rc.1).

## 0.2.0-rc.6 · 2026-12-16

Same runtime as rc5, with the npm lockfile regenerated to include peer dependency resolutions. A clean `npm ci` and the package checks now succeed from a fresh tree.

## 0.2.0-rc.5 · 2026-12-16

Codex settings now offer a dropdown of ordinary sessions driven by Codex, backed by the session controller list and its model projections; selecting one still loads and checks the actual provider. Removes manual session-ID entry. Also fixes quota classification for the observed `Codex error: The usage limit has been reached` wording and supplies the resolved DSH retry policy shape, so failed-step handling no longer throws `retryableCodes` is undefined. Targets DSH >=0.2.2-rc.1 and <0.3.0 (including 0.3.0-rc.1). The tag workflow stopped at `npm ci` because the lockfile lacked peer-resolution entries, so this version was not published.

## 0.2.0-rc.4 · 2026-12-16

Makes quota continuation opt-in for one explicitly selected Codex session. When no eligible account remains, the Web adapter ends the model request instead of leaving all sessions waiting. Only a bound, verified agent-loop step can persist a wake-up. Recheck the account, model, step and idle state before a plugin-origin Steer. No session scan, automatic binding or replay of partial output. Requires DSH 0.3.0-rc.1 session and storage services for the watcher; adapter range remains >=0.2.2-rc.1 <0.3.0. Local build, unpublished.

## 0.2.0-rc.3 · 2026-12-16

Adds ordered ChatGPT accounts, priority failback, sticky and manual selection. Existing OAuth grants remain readable. Confirmed model quota failures before output can wait for capacity or use a backup. Cooldowns persist; live requests do not survive host termination. Image and search tools follow the selected account without automatic replay. Targets DSH >=0.2.2-rc.1 and <0.3.0 (including 0.3.0-rc.1). Local build, unpublished.

## 0.2.0-rc.2 · 2026-12-13

Ships the display metadata Plugin Manager reads: `locale/en.json` and `locale/zh.json`, an original icon, and a single-image `docs/DETAIL.md`. Declares `engines.dsh` so the supported runtime is an explicit contract instead of an inference from peer ranges. Image generation and sign-in now show an indeterminate progress bar, transport failures come from the locale dictionary, the settings card stops polling in a hidden tab, and the account status no longer reports an undefined credential document. Adds manifest and authorization checks for these regressions.

Targets DSH 0.2.2 RCs and 0.3.0-rc.1, with the upper bound kept below 0.3.0 final.

## 0.2.0-rc.1 · 2026-12-12

Targets DSH 0.2.2 RCs and 0.3.0-rc.1, with the upper bound kept below 0.3.0 final. Reuses existing llm-pi-ai credential keys via the public credential constructor. Codex settings now use the active profile entry and volatile fields. Image requests use separate total and per-image caps. Tests cover tool-role images and live configuration changes. Local build, unpublished.

## 0.1.0-rc.1 · 2026-09-14

First release: ChatGPT account and usage settings, image generation with governed local saving, image-aware follow-up, Codex web search, and bilingual illustrated documentation.

Source: [`1c9d27c9a0cb6c3d118c4ccab01d578c2f53cd06`](https://github.com/baixianger/dsh-codex-adapter/commit/1c9d27c9a0cb6c3d118c4ccab01d578c2f53cd06) · [`v0.1.0-rc.1`](https://github.com/baixianger/dsh-codex-adapter/tree/v0.1.0-rc.1). Distribution: `latest`.

The first version was published interactively. npm Trusted Publishing is now bound to this repository's `release.yml`; subsequent new version tags publish through GitHub OIDC. The first tagged workflow passed its checks and correctly skipped the already published version.

首次版本通过交互授权发布。现已绑定本仓库 `release.yml` 的 npm Trusted Publishing，后续新版本标签将通过 GitHub OIDC 自动发布。首个标签工作流已通过检查，并正确跳过已发布的不可变版本。

Release tags point at the exact source commit used to build the package. The bookkeeping commit that fills in a source SHA intentionally comes after that tag.
