/**
 * Client half: the settings card and the `imagegen` conversation card.
 *
 * The settings page is also projected on the Plugins page. It drives the
 * host's `/api/dsh-codex-adapter`
 * channel: status, the provider-owned sign-in (URL or device code, plus the
 * code prompt when the browser callback cannot reach), an offline import of the
 * Codex CLI login, and sign-out.
 *
 * The conversation card claims the `tool.call.toolview` key `imagegen`, which
 * is open to any wire tool name and unclaimed by the shipped composition, so
 * this is additive: without it the generic tool row renders (and drops the
 * image blocks). The shipped gallery slot `tool.call.images` is already
 * declared by the built-in `read_image` row and a second declaration throws at
 * load, so this card loads its own images through the session-authorized
 * `loadImage` owner and renders them itself.
 *
 * Styling uses the theme's semantic aliases only.
 */
window.__ModuleLoader__.load({
  id: "dsh-codex-adapter",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    const React = require("react");
    const h = React.createElement;
    const inject = ["slots", "locale"];
    const NS = "dsh-codex-adapter";
    const SETTINGS_PATH = `/api/${NS}`;
    // Poll cadence by state. A running sign-in has to converge in about a
    // second; a signed-in card only needs to notice an out-of-band refresh or
    // expiry; an idle card polls slowly so a sign-in started elsewhere lands.
    const SIGNING_IN_POLL_MS = 1_500;
    const SIGNED_IN_POLL_MS = 60_000;
    const IDLE_POLL_MS = 15_000;

    const dictionaries = {
      zh: {
        featuresTitle: "功能",
        featuresHint: "对话、图片与搜索使用同一个 ChatGPT 账号。",
        fastModeTitle: "快速模式",
        fastModeHint: "在支持的模型上尽量加快回复，不改变推理强度。可能消耗更多额度。",
        imagegenTitle: "图片生成与编辑",
        imagegenHint: "允许通过 imagegen 工具生成图片或编辑参考图片。",
        searchTitle: "网页搜索",
        searchHint: "提供 Codex 搜索能力，选择它作为搜索提供方后生效。",
        searchMode: "搜索模式",
        cached: "缓存",
        indexed: "索引",
        live: "实时网页",
        settingsReadonly: "当前设置为只读。",
        settingsSaved: "已保存，后续请求将使用新设置。",
        chatgptAccount: "ChatGPT 账号",
        addAccount: "添加账号",
        primary: "主账号",
        active: "使用中",
        standby: "备用",
        unavailable: "暂不可用",
        waiting: "等待额度恢复",
        checking: "等待确认额度",
        retryAt: "预计恢复：{time}",
        prefer: "设为主账号",
        preferPending: "已设为第一优先，但该账号仍受限，尚未切换使用。",
        remove: "移除",
        confirmRemove: "移除账号 {label}？再次使用时需要重新登录。",
        switching: "账号切换",
        accountScope: "切换对所有会话生效。请只添加可以接收同一会话内容的账号。",
        priority: "主账号恢复后自动切回",
        sticky: "当前账号不可用时切换",
        manual: "仅使用主账号",
        watchTitle: "额度恢复后自动续跑",
        watchHint: "仅限一个 Codex 会话。下拉列表只显示由 Codex 驱动的会话；因额度耗尽中断时，恢复后会自动向所选会话发送继续工作的消息。",
        watchChoose: "选择 Codex 会话",
        watchLoadingSessions: "正在加载 Codex 会话…",
        watchNoSessions: "没有找到由 Codex 驱动的会话。请先在会话中使用 Codex，再刷新列表。",
        watchListFailed: "无法加载会话列表，请重试。",
        watchRefresh: "刷新列表",
        watchRunning: "运行中",
        watchUntitled: "未命名会话",
        watchBind: "绑定会话",
        watchUnbind: "解除绑定",
        watchConfirm: "允许在 Codex 额度恢复后自动唤醒会话「{label}」并继续执行任务吗？",
        watchOff: "未开启",
        watchActive: "监控中",
        watchPaused: "已暂停",
        watchUnavailable: "当前无法使用自动续跑。",
        watchNotCodex: "请选择使用 Codex 模型的会话。",
        watchNotIdle: "请等会话空闲后再绑定。",
        watchNotFound: "找不到会话，请检查完整 ID。",
        watchBound: "已绑定其他会话，请先解除绑定。",
        connectTitle: "连接你的 ChatGPT 账号",
        connectHint: "使用订阅中的 Codex 额度，在 DSH 中继续工作。",
        connectedHint: "已连接，可在模型选择器中使用 Codex。",
        chooseMethod: "选择登录方式",
        finishSignIn: "完成 ChatGPT 授权",
        completeBefore: "请在此时间前完成",
        authInstructions: "在授权页面完成登录，此处会自动更新。",
        manualCode: "手动回填授权码或回调链接",
        browser: "浏览器登录",
        browserHint: "在本机浏览器完成授权，自动返回结果。",
        device: "设备码登录",
        deviceHint: "适合远程主机或无法接收浏览器回调的环境。",
        loadFailed: "无法读取账号状态",
        actionFailed: "操作未完成",
        loginFailed: "登录未完成",
        loginTimeout: "授权已超时，请重新开始登录。",
        cancelling: "正在取消…",
        requestFailed: "账号服务请求失败（HTTP {status}）",
        working: "正在处理…",
        signingOut: "正在退出…",
        importing: "正在导入…",
        refreshing: "正在刷新…",
        usageTitle: "使用额度",
        remainingQuota: "剩余额度",
        fiveHours: "5 小时窗口",
        weekly: "每周窗口",
        hours: "小时",
        remaining: "剩余",
        resets: "重置于",
        resetUnknown: "重置时间暂不可用",
        usageSignIn: "登录后查看剩余百分比和下次重置时间。",
        usageLoading: "正在读取额度…",
        usageUnavailable: "暂时无法获取额度，可稍后刷新。",
        usageReauth: "额度查询需要重新授权，请退出后重新登录。",
        lastKnown: "上次已知数据",
        updated: "更新于",
        credits: "可用积分",
        unlimited: "不限量",
        usageFootnote: "额度来自当前 ChatGPT 账号。不同模型可能共享额度，以服务端返回为准。",
        title: "Codex Adapter",
        intro: "使用 ChatGPT 订阅登录后，可在模型选择器里选用 Codex 模型。",
        loading: "读取中…",
        reopenAuth: "重新打开授权页",
        browserTrouble: "浏览器流程没反应？",
        signedIn: "已登录",
        signingIn: "登录中…",
        signedOut: "未登录",
        account: "账号",
        expires: "到期",
        expired: "已过期",
        signIn: "使用 ChatGPT 登录",
        signingIn: "登录中…",
        cancel: "取消",
        signOut: "退出登录",
        importCli: "从 Codex CLI 导入",
        imported: "已从 Codex CLI 导入",
        submit: "提交",
        codePlaceholder: "粘贴授权码或回调链接",
        open: "打开授权页面",
        deviceCode: "设备码",
        failed: "失败",
        cancelled: "已取消",
        refresh: "刷新",
        credentialFile: "凭证文档",
        genDownload: "下载图片",
        genSaved: "已保存到工作区",
        genUnsaved: "图片已生成，但未保存到工作区；可以下载保留。",
        genDetails: "详细信息",
        genTitle: "生成图片",
        genPromptLabel: "提示词",
        genRunning: "正在生成…",
        genPreparing: "正在准备图片请求", genEditing: "正在编辑图片", genDone: "图片已生成",
        genStopped: "已中止", genMissing: "未收到图片", genPreview: "预览原图", genUpdated: "已更新",
        genFailed: "生成失败",
        genLoadFailed: "图片加载失败"
      },
      en: {
        featuresTitle: "Capabilities",
        featuresHint: "Chat, images and search use the same ChatGPT account.",
        fastModeTitle: "Fast mode",
        fastModeHint: "Requests faster replies on supported models without changing reasoning effort. May use more quota.",
        imagegenTitle: "Image generation & editing",
        imagegenHint: "Allow the imagegen tool to generate images and edit references.",
        searchTitle: "Web search",
        searchHint: "Offer Codex search when selected as the search provider.",
        searchMode: "Search mode",
        cached: "Cached",
        indexed: "Indexed",
        live: "Live web",
        settingsReadonly: "Settings are read-only.",
        settingsSaved: "Saved. New requests will use these settings.",
        chatgptAccount: "ChatGPT account",
        addAccount: "Add account",
        primary: "Primary",
        active: "In use",
        standby: "Standby",
        unavailable: "Unavailable",
        waiting: "Waiting for quota to reset",
        checking: "Awaiting quota check",
        retryAt: "Expected reset: {time}",
        prefer: "Make primary",
        preferPending: "Moved to first priority, but the account is still limited; it has not been switched to yet.",
        remove: "Remove",
        confirmRemove: "Remove {label}? You’ll need to sign in again to use this account.",
        switching: "Account switching",
        accountScope: "Switching applies to all sessions. Only add accounts allowed to receive the same conversation history.",
        priority: "Return to primary when available",
        sticky: "Switch only when unavailable",
        manual: "Use primary only",
        watchTitle: "Resume when quota resets",
        watchHint: "Choose one Codex session. The list includes only sessions driven by Codex. If quota interrupts work, a message will ask that session to continue once quota returns.",
        watchChoose: "Choose a Codex session",
        watchLoadingSessions: "Loading Codex sessions…",
        watchNoSessions: "No sessions driven by Codex were found. Use Codex in a session, then refresh the list.",
        watchListFailed: "Could not load the session list. Try again.",
        watchRefresh: "Refresh list",
        watchRunning: "Running",
        watchUntitled: "Untitled session",
        watchBind: "Bind session",
        watchUnbind: "Unbind session",
        watchConfirm: "Allow session “{label}” to wake automatically and continue work when Codex quota returns?",
        watchOff: "Off",
        watchActive: "Watching",
        watchPaused: "Paused",
        watchUnavailable: "Auto-resume is unavailable.",
        watchNotCodex: "Choose a session using a Codex model.",
        watchNotIdle: "Wait until the session is idle before binding it.",
        watchNotFound: "Session not found. Check the exact ID.",
        watchBound: "Unbind the existing session first.",
        connectTitle: "Connect your ChatGPT account",
        connectHint: "Use your subscription’s Codex allowance in DSH.",
        connectedHint: "Connected. Codex is available in the model selector.",
        chooseMethod: "Choose a sign-in method",
        finishSignIn: "Complete ChatGPT authorization",
        completeBefore: "Complete before",
        authInstructions: "Finish signing in on the authorization page. This panel updates automatically.",
        manualCode: "Paste an authorization code or callback URL",
        browser: "Browser sign-in",
        browserHint: "Authorize in your local browser with an automatic callback.",
        device: "Device code sign-in",
        deviceHint: "For remote hosts or environments without a browser callback.",
        loadFailed: "Could not load account status",
        actionFailed: "Could not complete the action",
        loginFailed: "Sign-in did not complete",
        loginTimeout: "Authorization timed out. Start sign-in again.",
        cancelling: "Cancelling…",
        requestFailed: "The account service request failed (HTTP {status})",
        working: "Working…",
        signingOut: "Signing out…",
        importing: "Importing…",
        refreshing: "Refreshing…",
        usageTitle: "Usage limits",
        remainingQuota: "Remaining allowance",
        fiveHours: "5-hour window",
        weekly: "Weekly window",
        hours: "hours",
        remaining: "remaining",
        resets: "Resets",
        resetUnknown: "Reset time unavailable",
        usageSignIn: "Sign in to see your remaining allowance and reset times.",
        usageLoading: "Loading usage limits…",
        usageUnavailable: "Usage is temporarily unavailable. Try refreshing later.",
        usageReauth: "Usage requires authorization. Sign out and sign in again.",
        lastKnown: "Last known data",
        updated: "Updated",
        credits: "Available credits",
        unlimited: "Unlimited",
        usageFootnote: "Usage belongs to the connected ChatGPT account. Models may share an allowance; availability is reported by the service.",
        title: "Codex Adapter",
        intro: "Sign in with a ChatGPT subscription, then pick a Codex model in the model selector.",
        loading: "Loading…",
        reopenAuth: "Reopen the authorization page",
        browserTrouble: "Browser flow not working?",
        signedIn: "Signed in",
        signingIn: "Signing in…",
        signedOut: "Not signed in",
        account: "Account",
        expires: "Expires",
        expired: "expired",
        signIn: "Sign in with ChatGPT",
        signingIn: "Signing in…",
        cancel: "Cancel",
        signOut: "Sign out",
        importCli: "Import from Codex CLI",
        imported: "Imported from the Codex CLI",
        submit: "Submit",
        codePlaceholder: "Paste the authorization code",
        open: "Open the authorization page",
        deviceCode: "Code",
        failed: "Failed",
        cancelled: "Cancelled",
        refresh: "Refresh",
        credentialFile: "Credential document",
        genDownload: "Download image",
        genSaved: "Saved to workspace",
        genUnsaved: "Image generated but not saved to the workspace. Download it to keep a copy.",
        genDetails: "Details",
        genTitle: "Generated image",
        genPromptLabel: "Prompt",
        genRunning: "Generating…",
        genPreparing: "Preparing image request", genEditing: "Editing image", genDone: "Image generated",
        genStopped: "Stopped", genMissing: "No image returned", genPreview: "Preview original", genUpdated: "Updated",
        genFailed: "Generation failed",
        genLoadFailed: "The image could not be loaded"
      }
    };

    const styles = `
      .dshCodexPage { display: flex; flex-direction: column; gap: 18px; max-width: 720px; min-width: 0; color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 22px; padding-bottom: 20px; }
      .dshCodexPage *, .dshCodexPage *::before, .dshCodexPage *::after { box-sizing: border-box; }
      .dshCodexPage h2 { margin: 0; font-size: 20px; line-height: 28px; font-weight: 600; }
      .dshCodexPage h3, .dshCodexPage h4 { margin: 0; font-size: 14px; line-height: 20px; font-weight: 600; }
      .dshCodexPage p { margin: 0; color: var(--dsw-alias-label-secondary); }
      .dshCodexHeading p { margin-top: 6px; }
      .dshCodexCard { display: flex; flex-direction: column; gap: 18px; padding: 18px 20px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-module-platform); min-width: 0; }
      .dshCodexBetween { display: flex; align-items: center; justify-content: space-between; gap: 10px 16px; flex-wrap: wrap; }
      .dshCodexAccount { display: flex; align-items: center; gap: 12px; min-width: 0; }
      .dshCodexRoster { list-style: none; margin: 0; padding: 0; }
      .dshCodexRoster li + li { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--dsw-alias-border-l1); }
      .dshCodexRoster .dshCodexIdentity { flex-basis: 200px; }
      .dshCodexPage .dshCodexSelect { max-width: 100%; }
      @media (pointer: coarse) { .dshCodexPage :is(.dshCodexButton, .dshCodexSelect) { min-height: 44px; } }
      .dshCodexIdentity { min-width: 0; flex: 1; }
      .dshCodexIdentity > strong { display: block; font-weight: 500; font-size: 15px; line-height: 22px; overflow-wrap: anywhere; }
      .dshCodexIdentity p { font-size: 13px; line-height: 20px; margin-top: 3px; }
      .dshCodexAvatar { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 42px; width: 42px; height: 42px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); font-size: 18px; font-weight: 500; }
      .dshCodexMark { font-family: ui-monospace, monospace; font-size: 17px; letter-spacing: -2px; padding-right: 2px; }
      .dshCodexBadge { display: inline-flex; align-items: center; gap: 6px; border-radius: 16px; background: var(--dsw-alias-bg-layer-1); padding: 3px 9px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
      .dshCodexDot { display: block; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
      .dshCodexBadge[data-tone="success"] { color: var(--dsw-alias-state-success-primary); }
      .dshCodexBadge[data-tone="pending"] { color: var(--dsw-alias-brand-primary); }
      .dshCodexBadge[data-tone="error"] { color: var(--dsw-alias-state-error-primary); }
      .dshCodexActions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .dshCodexAccountActions { border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 16px; }
      .dshCodexButton { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 34px; padding: 6px 14px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 18px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 20px; text-decoration: none; cursor: pointer; transition: background 120ms ease, opacity 120ms ease; }
      .dshCodexButton[data-variant="primary"] { background: var(--dsw-alias-button-primary-fill); border-color: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
      .dshCodexButton[data-variant="quiet"] { background: transparent; border-color: transparent; color: var(--dsw-alias-label-secondary); padding-inline: 6px; }
      .dshCodexButton:not(:disabled):hover, .dshCodexMethod:not(:disabled):hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dshCodexButton[data-variant="primary"]:not(:disabled):hover { background: var(--dsw-alias-button-primary-fill); opacity: .88; }
      .dshCodexButton:disabled, .dshCodexMethod:disabled { opacity: .45; cursor: default; }
      .dshCodexPage :is(button, a, input, select):focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 3px; }
      .dshCodexMeta, .dshCodexPage .dshCodexMeta { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
      .dshCodexPlanRow { margin-top: -6px; padding-left: 54px; }
      .dshCodexPlan { display: inline-flex; padding: 2px 8px; font-size: 12px; line-height: 18px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px; }
      .dshCodexQuotaList, .dshCodexQuotaGroup { display: flex; flex-direction: column; gap: 20px; }
      .dshCodexQuotaWindow { display: flex; flex-direction: column; gap: 8px; font-size: 13px; }
      .dshCodexNumber { font-variant-numeric: tabular-nums; font-weight: 600; }
      .dshCodexNumber span { font-weight: 400; color: var(--dsw-alias-label-secondary); font-size: 12px; }
      .dshCodexTrack { height: 8px; border-radius: 999px; overflow: hidden; background: var(--dsw-alias-bg-layer-2); }
      .dshCodexFill { height: 100%; border-radius: inherit; background: var(--dsw-alias-brand-primary); }
      .dshCodexFill[data-low="true"] { background: var(--dsw-alias-state-warn-primary); }
      .dshCodexQuotaEmpty { padding: 4px 0; display: flex; flex-direction: column; gap: 10px; }
      .dshCodexQuotaLabels { display: flex; gap: 10px 24px; color: var(--dsw-alias-label-secondary); font-size: 13px; flex-wrap: wrap; }
      .dshCodexQuotaEmpty p { font-size: 13px; }
      .dshCodexLogin { padding-top: 16px; border-top: 1px solid var(--dsw-alias-border-l1); display: flex; flex-direction: column; gap: 12px; }
      .dshCodexLogin > p { font-size: 13px; }
      .dshCodexMethods { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr)); gap: 10px; }
      .dshCodexMethod { display: flex; flex-direction: column; align-items: flex-start; gap: 5px; padding: 12px; text-align: start; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; color: inherit; background: var(--dsw-alias-bg-layer-1); font: inherit; cursor: pointer; }
      .dshCodexMethod strong { font-size: 13px; font-weight: 500; }
      .dshCodexMethod span { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
      .dshCodexPrompt { display: flex; align-items: flex-end; gap: 8px; flex-wrap: wrap; }
      .dshCodexPrompt label { flex: 1 1 220px; min-width: 0; }
      .dshCodexInput { display: block; width: 100%; min-width: 0; min-height: 38px; margin-top: 5px; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-base); color: inherit; font: inherit; font-size: 13px; }
      .dshCodexDeviceCode { padding: 7px 12px; border-radius: 8px; background: var(--dsw-alias-bg-layer-1); font-size: 16px; letter-spacing: 2px; }
      .dshCodexAlert { padding: 10px 12px; border-left: 2px solid var(--dsw-alias-state-error-primary); background: var(--dsw-alias-bg-layer-1); border-radius: 4px; overflow-wrap: anywhere; font-size: 13px; }
      .dshCodexAlert strong, .dshCodexPage .dshCodexAlert p, .dshCodexError { color: var(--dsw-alias-state-error-primary); }
      .dshCodexAlert strong { font-weight: 500; }
      .dshCodexOk { color: var(--dsw-alias-state-success-primary) !important; font-size: 13px; }
      .dshCodexPending { color: var(--dsw-alias-state-warn-primary); font-size: 13px; }
      .dshCodexFeature { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; }
      .dshCodexFeature > div { flex: 1; min-width: 0; }
      .dshCodexFeature label { font-size: 14px; line-height: 22px; }
      .dshCodexFeature p { margin-top: 3px; }
      .dshCodexSwitch { width: 40px; height: 22px; border: none; border-radius: 99px; background: var(--dsw-alias-bg-layer-2); padding: 3px; flex: 0 0 auto; cursor: pointer; margin-top: 2px; }
      .dshCodexSwitch span { display: block; height: 16px; width: 16px; border-radius: 50%; background: var(--dsw-alias-label-primary); }
      .dshCodexSwitch[aria-checked="true"] { background: var(--dsw-alias-button-primary-fill); }
      .dshCodexSwitch[aria-checked="true"] span { transform: translateX(18px); background: var(--dsw-alias-label-primary-foreground); }
      .dshCodexSwitch:disabled { opacity: .45; cursor: default; }
      .dshCodexSearchMode { padding-top: 14px; border-top: 1px solid var(--dsw-alias-border-l1); font-size: 13px; }
      .dshCodexSelect {
        box-sizing: border-box; min-width: 0; min-height: 34px; padding: 6px 32px 6px 10px;
        border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; color: inherit; font: inherit;
        appearance: none; background-color: var(--dsw-alias-bg-layer-1);
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%2381858C' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
        background-repeat: no-repeat; background-position: right 12px center; background-size: 12px 12px;
      }
      @media (forced-colors: active) { .dshCodexSelect { appearance: auto; background-image: none; padding-right: 10px; } }
      .dshCodexLoading { display: flex; flex-direction: column; gap: 10px; padding: 6px 0; }
      .dshCodexProgress { position: relative; height: 4px; margin-top: 12px; border-radius: 999px; overflow: hidden; background: var(--dsw-alias-bg-layer-2); }
      .dshCodexProgress::after { content: ""; position: absolute; inset-block: 0; width: 40%; border-radius: inherit; background: var(--dsw-alias-brand-primary); animation: dshCodexSlide 1.4s ease-in-out infinite; }
      @keyframes dshCodexSlide { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
      .dshCodexSkeleton { height: 14px; border-radius: 5px; background: var(--dsw-alias-bg-layer-2); }
      .dshCodexSkeleton[data-width="short"] { width: 55%; }
      .dshCodexPage .dshCodexFootnote { font-size: 12px; line-height: 18px; padding-inline: 2px; }
      @media (prefers-reduced-motion: reduce) {
        .dshCodexButton { transition: none; }
        .dshCodexProgress::after { animation: none; width: 100%; opacity: .6; transform: none; }
      }
      .dshCodexGen { min-width: 0; display: flex; flex-direction: column; gap: 8px; }
      .dshCodexGenHead { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; line-height: 24px; }
      .dshCodexGenTime { font-size: 12px; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); }
      .dshCodexGen .dshCodexProgress { margin: 0 0 4px; height: 2px; }
      .dshCodexGenDetails > summary:focus-visible, .dshCodexGen a:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .dshCodexGenDetails[open] > summary { margin-bottom: 4px; }
      .dshCodexGenDetails pre { overflow-wrap: anywhere; max-height: 224px; overflow: auto; }
      .dshCodexGenTitle { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
      .dshCodexGenGrid { display: flex; gap: 12px; flex-wrap: wrap; align-items: flex-start; }
      .dshCodexGenFigure { margin: 0; display: flex; flex-direction: column; gap: 8px; width: min(420px, 100%); }
      .dshCodexGenCaption { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .dshCodexGenDownload { color: var(--dsw-alias-label-primary); text-decoration: none; padding: 5px 9px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; }
      .dshCodexGenDownload:hover { background: var(--dsw-alias-bg-layer-2); }
      .dshCodexGenFile { font-size: 12px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
      .dshCodexGenDetails { font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .dshCodexGenDetails summary { cursor: pointer; }
      .dshCodexGenLink { display: block; line-height: 0; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; overflow: hidden; }
      .dshCodexGenImage { display: block; width: 100%; max-height: 520px; object-fit: contain; height: auto; }
      .dshCodexGenMeta { margin: 0; font-family: var(--dsw-font-mono, monospace); font-size: 12px; color: var(--dsw-alias-label-secondary); white-space: pre-wrap; }
    `;

    function ensureStyles() {
      // The module table can evaluate this bundle without a DOM (tests, tooling).
      if (typeof document === "undefined") return;
      if (document.querySelector("style[data-dsh-codex-adapter]")) return;
      const style = document.createElement("style");
      style.setAttribute("data-dsh-codex-adapter", "");
      style.textContent = styles;
      document.head.appendChild(style);
      return () => style.remove();
    }

    /** One store per plugin activation, shared by every mounted settings surface. */
    function createAccountStore(call, options = {}) {
      const listeners = new Set();
      let snapshot = { status: null, refreshing: false, operation: null, error: "", actionError: "", note: "" };
      let pollTimer, pending, operationController;
      let generation = 0;
      let disposed = false;
      const publish = (patch) => { snapshot = { ...snapshot, ...patch }; for (const listener of listeners) listener(snapshot); };
      const stopPoll = () => { clearTimeout(pollTimer); generation++; pending?.controller.abort(); pending = undefined; };
      const schedule = () => {
        clearTimeout(pollTimer);
        if (!listeners.size || disposed || snapshot.operation) return;
        // A hidden tab keeps its snapshot and refreshes when it becomes visible
        // again, instead of polling the account route in the background.
        if (typeof document !== "undefined" && document.hidden) return;
        const status = snapshot.status;
        const urgent = status?.signingIn || status?.usage?.state === "loading" || status?.usage?.refreshing;
        let delay = urgent ? SIGNING_IN_POLL_MS : snapshot.error ? 5_000 : status?.authenticated ? SIGNED_IN_POLL_MS : IDLE_POLL_MS;
        const now = Date.now();
        if (status?.watcher?.state === "waiting") {
          const reset = status.watcher.resetAt;
          delay = Math.min(delay, IDLE_POLL_MS, reset > now ? Math.max(1000, reset - now) : Infinity);
        }
        for (const account of status?.pool?.accounts ?? []) {
          if (account.unavailable || account.resetAt) delay = Math.min(delay, IDLE_POLL_MS);
          if (account.resetAt > now) delay = Math.min(delay, Math.max(1000, account.resetAt - now));
        }
        pollTimer = setTimeout(() => { void refresh(); }, options.pollMs ?? delay);
        pollTimer.unref?.();
      };
      const refresh = (force = false) => {
        if (disposed) return Promise.resolve();
        if (pending && !force) return pending.promise;
        stopPoll();
        const epoch = generation;
        const controller = new AbortController();
        const job = { controller };
        pending = job;
        publish({ refreshing: true });
        job.promise = (async () => {
          try {
            const status = await call("status", force ? { force: true } : {}, controller.signal);
            if (epoch === generation && !controller.signal.aborted) publish({ status, error: "" });
          } catch (error) {
            if (epoch === generation && !controller.signal.aborted) publish({ error: error.message ?? String(error) });
          } finally {
            if (pending === job) { pending = undefined; publish({ refreshing: false }); schedule(); }
          }
        })();
        return job.promise;
      };
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          if (disposed) return () => {};
          listeners.add(listener);
          if (listeners.size === 1) void refresh();
          return () => {
            listeners.delete(listener);
            if (!listeners.size) { stopPoll(); operationController?.abort(); }
          };
        },
        refresh,
        async operate(endpoint, args = {}) {
          if (disposed || snapshot.operation) return;
          stopPoll();
          const controller = new AbortController();
          operationController = controller;
          publish({ operation: endpoint, refreshing: false, actionError: "", watcherError: "", note: "" });
          try {
            const result = await call(endpoint, args, controller.signal);
            if (!controller.signal.aborted) {
              if (endpoint === "login.begin" || endpoint === "login.cancel") publish({ status: { ...snapshot.status, ...result, signingIn: result.phase === "running", attemptError: result.error } });
              if (endpoint === "import") publish({ note: "imported" });
              if (endpoint === "preferences.update") publish({ note: "settingsSaved" });
              if (endpoint === "account.prefer" && result.active === false) publish({ note: "preferPending" });
            }
          } catch (error) {
            if (!controller.signal.aborted) {
              if (endpoint.startsWith("watcher.")) publish({ watcherError: error.code ?? "unavailable" });
              else publish({ actionError: error.message ?? String(error) });
            }
          } finally {
            if (operationController === controller) {
              operationController = undefined;
              if (!disposed && listeners.size) await refresh();
              publish({ operation: null });
              schedule();
            }
          }
        },
        dispose() { disposed = true; stopPoll(); operationController?.abort(); listeners.clear(); }
      };
    }

    function CodexIcon({size=20,active}) {
      return h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
        strokeWidth:active?2:1.75,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true,focusable:false},
        h('path',{d:'M7 19.5a5.5 5.5 0 0 1-1.6-10.76 7 7 0 0 1 13.42.62A5.2 5.2 0 0 1 17 19.5Z'}),
        h('path',{d:'m8.3 10.1 2.9 2.6-2.9 2.6m5.1 0h3'}));
    }

    function apply(ctx) {
      ctx.effect(ensureStyles, "dsh-codex-adapter: styles");
      const t = ctx.locale.bind(NS);
      ctx.effect(() => ctx.locale.register(NS, dictionaries), "dsh-codex-adapter: dictionaries");
      // The host route lives under `/api`, the one path Connection mounts and
      // fences; a per-plugin RPC channel is not served by this deployment.
      const call = async (endpoint, args = {}, signal) => {
        const deadline = AbortSignal.timeout(15_000);
        const response = await fetch(SETTINGS_PATH, {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ endpoint, args }),
          signal: signal ? AbortSignal.any([signal, deadline]) : deadline
        });
        if (!response.ok) throw new Error(t("requestFailed", { status: response.status }));
        const envelope = await response.json();
        if (envelope?.ok !== true && endpoint.startsWith("watcher.")) {
          throw Object.assign(new Error("Watcher request failed"), { code: envelope?.error?.code });
        }
        if (envelope?.ok !== true) throw new Error(envelope?.error?.message ?? t("requestFailed", { status: response.status }));
        return envelope.value;
      };

      const accountStore = createAccountStore(call);
      ctx.effect(() => () => accountStore.dispose(), "dsh-codex-adapter: account state");
      ctx.effect(() => {
        if (typeof document === "undefined") return;
        const onVisibility = () => { if (!document.hidden) void accountStore.refresh(); };
        document.addEventListener("visibilitychange", onVisibility);
        return () => document.removeEventListener("visibilitychange", onVisibility);
      }, "dsh-codex-adapter: visible-tab refresh");

      function CodexCard() {
        const [snapshot, setSnapshot] = React.useState(accountStore.getSnapshot);
        const [answer, setAnswer] = React.useState("");
        const [selectedSession, setSelectedSession] = React.useState("");
        const [sessionChoices, setSessionChoices] = React.useState([]);
        const [choicesState, setChoicesState] = React.useState("idle");
        React.useEffect(() => {
          const unsubscribe = accountStore.subscribe(setSnapshot);
          setSnapshot(accountStore.getSnapshot());
          return unsubscribe;
        }, []);
        const watcher = snapshot.status?.watcher;
        const loadSessionChoices = async () => {
          if (!watcher?.available) return;
          setChoicesState("loading");
          try {
            const result = await call("watcher.sessions");
            const items = Array.isArray(result?.items) ? result.items : [];
            setSessionChoices(items);
            setSelectedSession((current) => items.some((item) => item.id === current) ? current : "");
            setChoicesState("ready");
          } catch {
            setChoicesState("error");
          }
        };
        React.useEffect(() => {
          if (!watcher?.available) return;
          let active = true;
          setChoicesState("loading");
          void call("watcher.sessions").then((result) => {
            if (!active) return;
            const items = Array.isArray(result?.items) ? result.items : [];
            setSessionChoices(items);
            setSelectedSession((current) => items.some((item) => item.id === current) ? current : "");
            setChoicesState("ready");
          }).catch(() => { if (active) setChoicesState("error"); });
          return () => { active = false; };
        }, [watcher?.available, watcher?.state]);
        const { status, operation, refreshing, error, actionError, note } = snapshot;
        const signingIn = status?.signingIn === true || operation === "login.begin";
        const authenticated = status?.authenticated === true;
        const busy = !!operation || !!status?.operation;
        const usage = status?.usage;
        const pool = status?.pool;
        const accounts = pool?.accounts ?? [];
        const current = accounts.find((item) => item.active);
        const waiting = accounts.length > 0 && !current;
        const features = status?.features;
        const updateFeature = (field, value) => perform("preferences.update", { field, value, revision: features.revision });
        const hasError = !!error || !!actionError || status?.phase === "failed";
        const stateKey = status === null ? error ? "loadFailed" : "loading" : signingIn ? "signingIn" : waiting ? "waiting" : authenticated ? "signedIn" : "signedOut";
        const tone = signingIn || waiting ? "pending" : hasError ? "error" : authenticated ? "success" : "idle";
        const perform = (endpoint, args) => { setAnswer(""); return accountStore.operate(endpoint, args); };
        const submit = (event) => { event.preventDefault(); if (answer.trim()) void perform("login.answer", { value: answer.trim() }); };
        const button = (label, action, extra = {}) => h("button", { className: "dshCodexButton", type: "button", disabled: busy, onClick: action, ...extra }, t(label));
        const date = (value) => Number.isFinite(new Date(value).getTime()) ? new Date(value).toLocaleString(ctx.locale.getLocale?.().active ?? undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
        const bindSession = (sessionId) => {
          if (!sessionId || !watcher?.available || watcher.state !== "off" || busy || signingIn) return;
          const choice = sessionChoices.find((item) => item.id === sessionId);
          const label = choice ? [choice.title ?? t("watchUntitled"), choice.model, `#${choice.id.slice(-8)}`].join(" · ") : sessionId;
          if (window.confirm(t("watchConfirm", { label }))) return perform("watcher.bind", { sessionId });
        };
        const watchMessage = { "not-codex": "watchNotCodex", "not-idle": "watchNotIdle", "not-found": "watchNotFound", "already-bound": "watchBound" };
        const watchCard = watcher ? h("section", { className: "dshCodexCard", "aria-label": t("watchTitle") },
          h("div", { className: "dshCodexBetween" }, h("h3", null, t("watchTitle")),
            h("span", { role: "status", className: "dshCodexMeta" }, t(!watcher.available ? "watchUnavailable" :
              ({ off: "watchOff", watching: "watchActive", waiting: "waiting", paused: "watchPaused" })[watcher.state]))),
          h("p", { className: "dshCodexMeta" }, t("watchHint")),
          watcher.sessionId ? h("div", { className: "dshCodexBetween" },
            h("div", { className: "dshCodexIdentity" },
              h("strong", null, sessionChoices.find((item) => item.id === watcher.sessionId)?.title ?? t("watchUntitled")),
              h("p", { className: "dshCodexMeta" }, watcher.sessionId),
              watcher.state === "waiting" && watcher.resetAt ? h("p", null, t("retryAt", { time: date(watcher.resetAt) })) : null),
            button("watchUnbind", () => perform("watcher.unbind", { sessionId: watcher.sessionId }), { disabled: busy || signingIn })) :
            watcher.available && watcher.state === "off" ? h("div", { className: "dshCodexPrompt" },
              h("label", null, h("span", { className: "dshCodexMeta" }, t("watchChoose")),
                h("select", { className: "dshCodexSelect", value: selectedSession,
                  disabled: busy || signingIn || choicesState === "loading" || sessionChoices.length === 0,
                  onChange: event => setSelectedSession(event.target.value) },
                  h("option", { value: "" }, t(choicesState === "loading" ? "watchLoadingSessions" : sessionChoices.length ? "watchChoose" : "watchNoSessions")),
                  ...sessionChoices.map((item) => h("option", { key: item.id, value: item.id },
                    [item.title ?? t("watchUntitled"), item.model, item.running ? t("watchRunning") : null, `#${item.id.slice(-8)}`].filter(Boolean).join(" · "))))),
              button("watchRefresh", () => void loadSessionChoices(), { "data-variant": "quiet", disabled: busy || signingIn || choicesState === "loading" }),
              button("watchBind", () => bindSession(selectedSession), { "data-variant": "primary", disabled: busy || signingIn || choicesState === "loading" || !selectedSession })) : null,
          choicesState === "error" ? h("p", { role: "alert", className: "dshCodexError" }, t("watchListFailed")) : null,
          snapshot.watcherError ? h("p", { role: "alert", className: "dshCodexError" }, t(Object.hasOwn(watchMessage, snapshot.watcherError) ? watchMessage[snapshot.watcherError] : "watchUnavailable")) : null) : null;
        const safeUrl = (value) => { try { const url = new URL(value); return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined; } catch { return undefined; } };
        const notice = (status?.notices ?? []).filter((item) => safeUrl(item.url)).at(-1);
        const prompt = status?.prompt;
        const windowLabel = (seconds) => seconds === 18_000 ? t("fiveHours") : seconds === 604_800 ? t("weekly") : `${seconds / 3600} ${t("hours")}`;
        const quotaWindow = (window, key) => h("div", { className: "dshCodexQuotaWindow", key },
          h("div", { className: "dshCodexBetween" }, h("span", null, windowLabel(window.windowSeconds)),
            h("strong", { className: "dshCodexNumber" }, `${Number(window.remainingPercent.toFixed(1))}% `, h("span", null, t("remaining")))),
          h("div", { className: "dshCodexTrack", role: "progressbar", "aria-label": windowLabel(window.windowSeconds), "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": window.remainingPercent, "aria-valuetext": `${window.remainingPercent}% ${t("remaining")}` },
            h("div", { className: "dshCodexFill", "data-low": window.remainingPercent <= 10, style: { width: `${window.remainingPercent}%` } })),
          h("p", { className: "dshCodexMeta" }, window.resetAt ? `${t("resets")} ${date(window.resetAt)}` : t("resetUnknown")));
        const roster = accounts.length ? h("ul", { className: "dshCodexRoster" }, accounts.map((item) => {
          const state = item.resetAt > Date.now() ? t("retryAt", { time: date(item.resetAt) }) :
            t(item.unavailable ? "unavailable" : item.resetAt ? "checking" : item.active ? "active" : "standby");
          const actionProps = { disabled: busy || signingIn };
          return h("li", { key: item.id, className: "dshCodexBetween" },
            h("div", { className: "dshCodexIdentity" }, h("strong", null, item.label),
              h("p", null, [item.primary && t("primary"), state].filter(Boolean).join(" · "))),
            h("div", { className: "dshCodexActions", role: "group", "aria-label": item.label },
              item.primary ? null : button("prefer", () => perform("account.prefer", { id: item.id }), actionProps),
              button("remove", () => {
                if (window.confirm(t("confirmRemove", { label: item.label }))) return perform("account.remove", { id: item.id });
              }, { ...actionProps, "data-variant": "quiet" })));
        })) : null;
        const loginPrompt = !signingIn ? null : h("div", { className: "dshCodexLogin", "aria-live": "polite" },
          h("div", { className: "dshCodexBetween" }, h("h3", null, prompt?.kind === "select" ? t("chooseMethod") : t("finishSignIn")),
            status?.loginExpiresAt ? h("span", { className: "dshCodexMeta" }, `${t("completeBefore")} ${date(status.loginExpiresAt)}`) : null),
          prompt?.kind === "select" ? h("div", { className: "dshCodexMethods" }, (prompt.options ?? []).map((option) => {
            const known = option.id === "browser" ? "browser" : option.id === "device_code" ? "device" : undefined;
            return h("button", { key: option.id, type: "button", className: "dshCodexMethod", disabled: busy, onClick: () => perform("login.answer", { value: option.id }) },
              h("strong", null, known ? t(known) : option.label),
              h("span", null, known ? t(`${known}Hint`) : option.description));
          })) : h("p", null, t("authInstructions")),
          notice ? h("div", { className: "dshCodexActions" }, h("a", { className: "dshCodexButton", "data-variant": "primary", href: safeUrl(notice.url), target: "_blank", rel: "noopener noreferrer" }, t("reopenAuth")),
            notice.code ? h("code", { className: "dshCodexDeviceCode" }, notice.code) : null) : null,
          prompt && prompt.kind !== "select" ? h("form", { className: "dshCodexPrompt", onSubmit: submit },
            h("label", null, h("span", { className: "dshCodexMeta" }, t("manualCode")),
              h("input", { className: "dshCodexInput", type: "password", autoComplete: "off", spellCheck: false, value: answer, disabled: busy, placeholder: t("codePlaceholder"), onChange: (event) => setAnswer(event.target.value) })),
            button("submit", undefined, { type: "submit", disabled: busy || !answer.trim() })) : null);
        return h("section", { className: "dshCodexPage", "aria-label": t("title") },
          h("header", { className: "dshCodexHeading" }, h("div", null, h("h2", null, t("title")), h("p", null, t("intro")))),
          h("div", { className: "dshCodexCard", "aria-busy": status === null && !error || busy },
            h("div", { className: "dshCodexBetween" }, h("h3", null, t("chatgptAccount")),
              h("span", { className: "dshCodexBadge", "data-tone": tone, role: "status" }, h("i", { className: "dshCodexDot", "aria-hidden": true }), t(stateKey))),
            busy || signingIn ? h("div", { className: "dshCodexProgress", role: "progressbar", "aria-label": t("working"), "aria-valuetext": t(signingIn ? "signingIn" : "working") }, null) : null,
            status === null && !error ? h("div", { className: "dshCodexLoading", "aria-label": t("loading") }, h("div", { className: "dshCodexSkeleton" }), h("div", { className: "dshCodexSkeleton", "data-width": "short" })) :
              roster ?? h("div", { className: "dshCodexAccount" },
                h("span", { className: "dshCodexAvatar", "aria-hidden": true }, authenticated && status.account ? String(status.account).trim().charAt(0).toUpperCase() : h("span", { className: "dshCodexMark" }, ">_")),
                h("div", { className: "dshCodexIdentity" }, h("strong", null, authenticated ? status.account ?? t("chatgptAccount") : t("connectTitle")),
                  h("p", null, authenticated ? t("connectedHint") : t("connectHint")))),
            accounts.length > 1 ? h("label", { className: "dshCodexBetween dshCodexSearchMode" }, t("switching"),
              h("select", { className: "dshCodexSelect", value: pool.mode, disabled: busy || signingIn, onChange: (event) => perform("account.mode", { mode: event.target.value }) },
                ...["priority", "sticky", "manual"].map((mode) => h("option", { key: mode, value: mode }, t(mode))))) : null,
            authenticated && usage?.plan && !roster ? h("div", { className: "dshCodexPlanRow" }, h("span", { className: "dshCodexPlan" }, `ChatGPT ${usage.plan.charAt(0).toUpperCase()}${usage.plan.slice(1)}`)) : null,
            roster ? h("p", { className: "dshCodexMeta" }, t("accountScope")) : null,
            loginPrompt,
            status?.phase === "failed" ? h("div", { className: "dshCodexAlert", role: "alert" }, h("strong", null, t("loginFailed")), h("p", null, /timed out/i.test(status.attemptError ?? "") ? t("loginTimeout") : status.attemptError)) : null,
            status?.phase === "cancelled" && !signingIn ? h("p", { className: "dshCodexMeta", role: "status" }, t("cancelled")) : null,
            error || actionError ? h("div", { className: "dshCodexAlert", role: "alert" }, h("strong", null, t(error ? "loadFailed" : "actionFailed")), h("p", null, error || actionError)) : null,
            note === "imported" || note === "preferPending" ? h("p", { className: note === "imported" ? "dshCodexOk" : "dshCodexPending", role: "status" }, t(note)) : null,
            h("div", { className: "dshCodexBetween dshCodexAccountActions" },
              h("div", { className: "dshCodexActions" }, signingIn ? button(operation === "login.cancel" ? "cancelling" : "cancel", () => perform("login.cancel")) :
                authenticated && !pool ? button(operation === "logout" ? "signingOut" : "signOut", () => perform("logout")) :
                  button(roster ? "addAccount" : "signIn", () => perform("login.begin", { method: "oauth" }), { "data-variant": "primary", disabled: busy || status === null }),
                !signingIn && (!authenticated || pool) ? button(operation === "import" ? "importing" : "importCli", () => perform("import"), { disabled: busy || status === null }) : null),
              button(refreshing ? "refreshing" : "refresh", () => accountStore.refresh(true), { "data-variant": "quiet", disabled: busy || refreshing }))),
          h("div", { className: "dshCodexCard", "aria-label": t("usageTitle") },
            h("div", { className: "dshCodexBetween" }, h("h3", null, t("usageTitle")), h("span", { className: "dshCodexMeta", style: { overflowWrap: "anywhere" } }, current ? [current.label, usage?.plan].filter(Boolean).join(" · ") : t("remainingQuota"))),
            waiting ? h("p", { role: "status" }, t("checking")) : !authenticated ? h("div", { className: "dshCodexQuotaEmpty" },
              h("div", { className: "dshCodexQuotaLabels" }, h("span", null, t("fiveHours")), h("span", null, t("weekly"))), h("p", null, t("usageSignIn"))) :
              usage?.state === "loading" ? h("div", { className: "dshCodexLoading", role: "status", "aria-label": t("usageLoading") }, h("div", { className: "dshCodexSkeleton" }), h("p", null, t("usageLoading"))) :
                h("div", { className: "dshCodexQuotaList" },
                  (usage?.rateLimits ?? []).map((limit) => h("div", { key: limit.id, className: "dshCodexQuotaGroup" },
                    limit.id !== "codex" ? h("h4", null, limit.name ?? limit.id) : null, ...limit.windows.map(quotaWindow))),
                  usage?.credits ? h("div", { className: "dshCodexBetween" }, h("span", null, t("credits")), h("strong", null, usage.credits.unlimited ? t("unlimited") : usage.credits.balance ?? "—")) : null,
                  usage?.state === "reauth" ? h("p", { className: "dshCodexError", role: "status" }, t("usageReauth")) : usage?.state === "unavailable" || !usage?.rateLimits?.length ? h("p", { role: "status" }, t("usageUnavailable")) : null,
                  usage?.updatedAt ? h("p", { className: "dshCodexMeta" }, `${t(usage.stale ? "lastKnown" : "updated")} ${date(usage.updatedAt)}`) : null)),
          watchCard,
          features ? h("div", { className: "dshCodexCard" },
            h("div", null, h("h3", null, t("featuresTitle")), h("p", { className: "dshCodexMeta", style: { marginTop: 5 } }, t("featuresHint"))),
            ...[
              ["fastMode", "fastMode", features.fastMode === true],
              ["imagegen", "imagegen.enabled", features.imagegen.enabled],
              ["search", "search.enabled", features.search.enabled]
            ].map(([key, field, enabled]) => h("div", { className: "dshCodexFeature", key },
              h("div", null, h("label", { htmlFor: `dshCodex-${key}` }, t(`${key}Title`)), h("p", { id: `dshCodex-${key}-hint`, className: "dshCodexMeta" }, t(`${key}Hint`))),
              h("button", { id: `dshCodex-${key}`, type: "button", role: "switch", "aria-label": t(`${key}Title`), "aria-describedby": `dshCodex-${key}-hint`, "aria-checked": enabled, className: "dshCodexSwitch", disabled: busy || !features.writable, onClick: () => updateFeature(field, !enabled) }, h("span", { "aria-hidden": true })))),
            features.search.enabled ? h("label", { className: "dshCodexBetween dshCodexSearchMode" }, t("searchMode"),
              h("select", { className: "dshCodexSelect", value: features.search.mode, disabled: busy || !features.writable, onChange: (event) => updateFeature("search.mode", event.target.value) },
                ...["cached", "indexed", "live"].map((mode) => h("option", { key: mode, value: mode }, t(mode))))) : null,
            !features.writable ? h("p", { className: "dshCodexMeta" }, t("settingsReadonly")) : null,
            note === "settingsSaved" ? h("p", { className: "dshCodexOk", role: "status" }, t(note)) : null) : null,
          h("p", { className: "dshCodexFootnote" }, t("usageFootnote")));
      }

      const IMAGEGEN_TOOL_NAME = "imagegen";

      /** Result content blocks of a settled call; empty while the call still runs. */
      function settledContent(block) {
        return block !== null && typeof block === "object" && Array.isArray(block.content) ? block.content : [];
      }

      /** Narrow the result's image references and text blocks, in order. */
      function imageParts(content) {
        const refs = [];
        const texts = [];
        for (const part of content) {
          if (part === null || typeof part !== "object") continue;
          if (part.type === "image" && part.attachment !== null && typeof part.attachment === "object" && typeof part.attachment.attachmentId === "string") {
            refs.push(part.attachment);
          } else if (part.type === "text" && typeof part.text === "string") {
            texts.push(part.text);
          }
        }
        return { refs, texts };
      }

      /** The call's own prompt, read back from the recorded wire arguments. */
      function imageArgs(block) {
        const raw = typeof block?.call?.argsRaw === "string" ? block.call.argsRaw : typeof block?.argsRaw === "string" ? block.argsRaw : "";
        if (raw === "") return {};
        try {
          const args = JSON.parse(raw);
          return args ?? {};
        } catch {
          return {};
        }
      }

      function useElapsed(block, settled) {
        const start = settled ? block.callTime : block?.phase === 'start' ? block.time : null;
        const [now, setNow] = React.useState(() => Date.now());
        React.useEffect(() => {
          if (settled || !Number.isFinite(start)) return;
          let timer;
          const tick = () => {
            setNow(Date.now());
            timer = setTimeout(tick, 1000);
          };
          tick();
          return () => clearTimeout(timer);
        }, [start, settled]);
        const end = settled ? block.time : now;
        if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
        return `${((end - start) / 1000).toFixed(settled ? 1 : 0)} s`;
      }

      /**
       * Load one card's images through the session-authorized loader the chat
       * node hands every Tool view. The loader may expose a synchronous cache
       * read, which keeps an already-loaded image from flashing.
       */
      function useLoadedImages(refs, loadImage) {
        const [state, setState] = React.useState({ urls: [], error: "" });
        const key = refs.length ? JSON.stringify(refs.map(ref => ref.attachmentId)) : '';
        React.useEffect(() => {
          if (key === "" || typeof loadImage !== "function") {
            setState({ urls: [], error: "" });
            return undefined;
          }
          let active = true;
          Promise.all(refs.map((ref) => {
            try {
              const cached = typeof loadImage.peek === "function" ? loadImage.peek(ref) : undefined;
              return cached === undefined ? loadImage(ref) : cached;
            } catch (error) { return Promise.reject(error); }
          })).then(
            (urls) => { if (active) setState({ key, loadImage, urls, error: false }); },
            () => { if (active) setState({ key, loadImage, urls: [], error: true }); }
          );
          return () => { active = false; };
        }, [key, loadImage]);
        return state.key === key && state.loadImage === loadImage ? state : {urls:[], error:false};
      }

      /**
       * `imagegen`'s conversation card. The wire tool name is the dispatch key,
       * so this replaces the generic row for this tool only — the shipped
       * composition leaves the key unclaimed, and the shipped image gallery is
       * owned by the built-in `read_image` row, so this card renders its own.
       */
      function ImagegenRow(props) {
        const { block, loadImage } = props;
        const content = settledContent(block);
        const settled = block !== null && typeof block === "object" && Array.isArray(block.content);
        const { refs, texts } = imageParts(content);
        const stopped = settled && ['ABORTED','ABORTED_BEFORE_DISPATCH'].includes(block.error?.code);
        const failed = settled && (block.isError || stopped || !refs.length);
        const { urls, error } = useLoadedImages(failed ? [] : refs, loadImage);
        const elapsed = useElapsed(block, settled);
        const args = imageArgs(block);
        const editing = args.referenced_image_paths?.length || args.num_last_images_to_include > 0;
        const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
        const title = !settled ? block?.phase === 'preparing' ? 'genPreparing' : editing ? 'genEditing' : 'genRunning'
          : stopped ? 'genStopped' : block.isError ? 'genFailed' : !refs.length ? 'genMissing' : 'genDone';
        const children = [h('div', {className:'dshCodexGenHead'},
          h('span',{className:'dshCodexGenTitle',role:'status'},t(title)),
          elapsed && h('span',{className:'dshCodexGenTime'},elapsed),
          !failed && refs.length > 0 && h('span',{className:'dshCodexGenTime'},`${refs[0].width} × ${refs[0].height} · PNG`))];
        if (settled === false) {
          children.push(h('div',{className:'dshCodexProgress',role:'progressbar','aria-label':t(title)}));
        } else if (failed) {
          if (!stopped && texts.length) children.push(h('p',{className:'dshCodexError'},texts.join('\n')));
        } else {
          const metadata = texts.join('\n');
          const saved = metadata.match(/\n<output_path operation="(create|update)">([\s\S]*?)<\/output_path>$/u);
          if (saved) children.push(h('div',{className:'dshCodexGenFile'},`${t(saved[1]==='update'?'genUpdated':'genSaved')}: ${saved[2]}`));
          else children.push(h('div',{className:'dshCodexGenFile'},t('genUnsaved')));
          if (urls.length > 0) {
            const grid = h("div", { className: "dshCodexGenGrid" }, urls.map((url, index) => {
              const ref = refs[index];
              const size = `${Math.ceil(ref.bytes / 1024)} KB`;
              return h("figure", { key: ref.attachmentId, className: "dshCodexGenFigure" },
                h("a", { className: "dshCodexGenLink", href: url, target: "_blank", rel: "noreferrer", "aria-label": t('genPreview') },
                  h("img", { className: "dshCodexGenImage", loading:'lazy', src: url, alt: prompt || t("genTitle") })),
                h("figcaption", { className: "dshCodexGenCaption" }, h("span", null, size),
                  h("a", { className: "dshCodexGenDownload", href: url, download: ref.name ?? "generated.png" }, t("genDownload"))));
            }));
            children.push(saved ? h('details',{className:'dshCodexGenDetails'},h('summary',null,t('genPreview')),grid) : grid);
          }
        }
        if (prompt || (!failed && texts.length)) children.push(h('details',{className:'dshCodexGenDetails'},
          h('summary',null,t('genDetails')), h('pre',{className:'dshCodexGenMeta'},[prompt,!failed && texts.join('\n')].filter(Boolean).join('\n'))));
        if (error || (!failed && settled && typeof loadImage !== 'function')) children.push(h('p',{className:'dshCodexError'},t('genLoadFailed')));

        return h("div", { className: "dshCodexGen" }, ...children);
      }

      ctx.effect(() => {
        // DSH projects the same settings.section onto the plugin page.
        const disposeSection = ctx.slots.inject("settings.section", () => ctx.slots.register({
          name: "settings.section",
          id: "openai-codex",
          order: 37,
          label: () => t("title")
        }, CodexCard));
        const disposeIcon = ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name:'settings.section.icon',id:'openai-codex'
        }, CodexIcon));
        // The conversation card: `tool.call.toolview` dispatches by wire tool
        // name, so this key renders the image this tool returned instead of the
        // generic row, which drops image blocks.
        const disposeToolview = ctx.slots.inject("tool.call.toolview", () => ctx.slots.register({
          name: "tool.call.toolview",
          key: IMAGEGEN_TOOL_NAME
        }, ImagegenRow));
        return () => { disposeIcon(); disposeSection(); disposeToolview(); };
      }, "dsh-codex-adapter: settings and conversation surfaces");
    }

    exports.createAccountStore = createAccountStore;
    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  }
});
