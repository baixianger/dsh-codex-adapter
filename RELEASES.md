# Releases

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
