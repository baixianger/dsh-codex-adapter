/**
 * Client half: the settings card and the `imagegen` conversation card.
 *
 * The settings card registers into the shipped Plugins section, keyed by this
 * package's settings namespace, and drives the host's `/dsh-codex-adapter`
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
    const inject = ["slots", "connection", "locale"];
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
        title: "Codex",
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
        genFailed: "生成失败",
        genLoadFailed: "图片加载失败"
      },
      en: {
        featuresTitle: "Capabilities",
        featuresHint: "Chat, images and search use the same ChatGPT account.",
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
        title: "Codex",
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
      .dshCodexSelect { border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); padding: 6px 10px; color: inherit; font: inherit; min-height: 34px; }
      .dshCodexLoading { display: flex; flex-direction: column; gap: 10px; padding: 6px 0; }
      .dshCodexSkeleton { height: 14px; border-radius: 5px; background: var(--dsw-alias-bg-layer-2); }
      .dshCodexSkeleton[data-width="short"] { width: 55%; }
      .dshCodexPage .dshCodexFootnote { font-size: 12px; line-height: 18px; padding-inline: 2px; }
      .dshCodexCompact { gap: 12px; padding: 0; }
      .dshCodexCompact h2 { font-size: 15px; line-height: 22px; }
      .dshCodexCompact .dshCodexHeading p { font-size: 13px; }
      @media (prefers-reduced-motion: reduce) { .dshCodexButton { transition: none; } }
      .dshCodexGen { min-width: 0; display: flex; flex-direction: column; gap: 8px; }
      .dshCodexGenHead { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
      .dshCodexGenTitle { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
      .dshCodexGenPrompt { font-size: 12px; color: var(--dsw-alias-label-secondary); max-width: 60ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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
        const status = snapshot.status;
        const urgent = status?.signingIn || status?.usage?.state === "loading" || status?.usage?.refreshing;
        pollTimer = setTimeout(() => { void refresh(); }, options.pollMs ?? (urgent ? SIGNING_IN_POLL_MS : snapshot.error ? 5_000 : status?.authenticated ? SIGNED_IN_POLL_MS : IDLE_POLL_MS));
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
          publish({ operation: endpoint, refreshing: false, actionError: "", note: "" });
          try {
            const result = await call(endpoint, args, controller.signal);
            if (!controller.signal.aborted) {
              if (endpoint === "login.begin" || endpoint === "login.cancel") publish({ status: { ...snapshot.status, ...result, signingIn: result.phase === "running", attemptError: result.error } });
              if (endpoint === "import") publish({ note: "imported" });
              if (endpoint === "preferences.update") publish({ note: "settingsSaved" });
            }
          } catch (error) {
            if (!controller.signal.aborted) publish({ actionError: error.message ?? String(error) });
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
        if (!response.ok) throw new Error(`Codex settings request failed: HTTP ${response.status}`);
        const envelope = await response.json();
        if (envelope?.ok !== true) throw new Error(envelope?.error?.message ?? "Codex settings request failed");
        return envelope.value;
      };

      const accountStore = createAccountStore(call);
      ctx.effect(() => () => accountStore.dispose(), "dsh-codex-adapter: account state");

      function CodexCard({ compact = false } = {}) {
        const [snapshot, setSnapshot] = React.useState(accountStore.getSnapshot);
        const [answer, setAnswer] = React.useState("");
        React.useEffect(() => {
          const unsubscribe = accountStore.subscribe(setSnapshot);
          setSnapshot(accountStore.getSnapshot());
          return unsubscribe;
        }, []);
        const { status, operation, refreshing, error, actionError, note } = snapshot;
        const signingIn = status?.signingIn === true || operation === "login.begin";
        const authenticated = status?.authenticated === true;
        const busy = !!operation || !!status?.operation;
        const usage = status?.usage;
        const features = status?.features;
        const updateFeature = (field, value) => perform("preferences.update", { field, value, revision: features.revision });
        const hasError = !!error || !!actionError || status?.phase === "failed";
        const stateKey = status === null ? error ? "loadFailed" : "loading" : signingIn ? "signingIn" : authenticated ? "signedIn" : "signedOut";
        const tone = signingIn ? "pending" : hasError ? "error" : authenticated ? "success" : "idle";
        const perform = (endpoint, args) => { setAnswer(""); return accountStore.operate(endpoint, args); };
        const submit = (event) => { event.preventDefault(); if (answer.trim()) void perform("login.answer", { value: answer.trim() }); };
        const button = (label, action, extra = {}) => h("button", { className: "dshCodexButton", type: "button", disabled: busy, onClick: action, ...extra }, t(label));
        const date = (value) => Number.isFinite(new Date(value).getTime()) ? new Date(value).toLocaleString(ctx.locale.getLocale?.().active ?? undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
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
        return h("section", { className: `dshCodexPage${compact ? " dshCodexCompact" : ""}`, "aria-label": t("title") },
          h("header", { className: "dshCodexHeading" }, h("div", null, h("h2", null, t("title")), h("p", null, t("intro")))),
          h("div", { className: "dshCodexCard", "aria-busy": status === null && !error || busy },
            h("div", { className: "dshCodexBetween" }, h("h3", null, t("chatgptAccount")),
              h("span", { className: "dshCodexBadge", "data-tone": tone, role: "status" }, h("i", { className: "dshCodexDot", "aria-hidden": true }), t(stateKey))),
            status === null && !error ? h("div", { className: "dshCodexLoading", "aria-label": t("loading") }, h("div", { className: "dshCodexSkeleton" }), h("div", { className: "dshCodexSkeleton", "data-width": "short" })) :
              h("div", { className: "dshCodexAccount" },
                h("span", { className: "dshCodexAvatar", "aria-hidden": true }, authenticated && status.account ? String(status.account).trim().charAt(0).toUpperCase() : h("span", { className: "dshCodexMark" }, ">_")),
                h("div", { className: "dshCodexIdentity" }, h("strong", null, authenticated ? status.account ?? t("chatgptAccount") : t("connectTitle")),
                  h("p", null, authenticated ? t("connectedHint") : t("connectHint")))),
            authenticated && usage?.plan ? h("div", { className: "dshCodexPlanRow" }, h("span", { className: "dshCodexPlan" }, `ChatGPT ${usage.plan.charAt(0).toUpperCase()}${usage.plan.slice(1)}`)) : null,
            loginPrompt,
            status?.phase === "failed" ? h("div", { className: "dshCodexAlert", role: "alert" }, h("strong", null, t("loginFailed")), h("p", null, /timed out/i.test(status.attemptError ?? "") ? t("loginTimeout") : status.attemptError)) : null,
            status?.phase === "cancelled" && !signingIn ? h("p", { className: "dshCodexMeta", role: "status" }, t("cancelled")) : null,
            error || actionError ? h("div", { className: "dshCodexAlert", role: "alert" }, h("strong", null, t(error ? "loadFailed" : "actionFailed")), h("p", null, error || actionError)) : null,
            note === "imported" ? h("p", { className: "dshCodexOk", role: "status" }, t(note)) : null,
            h("div", { className: "dshCodexBetween dshCodexAccountActions" },
              h("div", { className: "dshCodexActions" }, signingIn ? button(operation === "login.cancel" ? "cancelling" : "cancel", () => perform("login.cancel")) :
                authenticated ? button(operation === "logout" ? "signingOut" : "signOut", () => perform("logout")) :
                  button(operation === "login.begin" ? "signingIn" : "signIn", () => perform("login.begin", { method: "oauth" }), { "data-variant": "primary", disabled: busy || status === null }),
                !signingIn && !authenticated ? button(operation === "import" ? "importing" : "importCli", () => perform("import"), { disabled: busy || status === null }) : null),
              button(refreshing ? "refreshing" : "refresh", () => accountStore.refresh(true), { "data-variant": "quiet", disabled: busy || refreshing }))),
          h("div", { className: "dshCodexCard", "aria-label": t("usageTitle") },
            h("div", { className: "dshCodexBetween" }, h("h3", null, t("usageTitle")), h("span", { className: "dshCodexMeta" }, t("remainingQuota"))),
            !authenticated ? h("div", { className: "dshCodexQuotaEmpty" },
              h("div", { className: "dshCodexQuotaLabels" }, h("span", null, t("fiveHours")), h("span", null, t("weekly"))), h("p", null, t("usageSignIn"))) :
              usage?.state === "loading" ? h("div", { className: "dshCodexLoading", role: "status", "aria-label": t("usageLoading") }, h("div", { className: "dshCodexSkeleton" }), h("p", null, t("usageLoading"))) :
                h("div", { className: "dshCodexQuotaList" },
                  (usage?.rateLimits ?? []).map((limit) => h("div", { key: limit.id, className: "dshCodexQuotaGroup" },
                    limit.id !== "codex" ? h("h4", null, limit.name ?? limit.id) : null, ...limit.windows.map(quotaWindow))),
                  usage?.credits ? h("div", { className: "dshCodexBetween" }, h("span", null, t("credits")), h("strong", null, usage.credits.unlimited ? t("unlimited") : usage.credits.balance ?? "—")) : null,
                  usage?.state === "reauth" ? h("p", { className: "dshCodexError", role: "status" }, t("usageReauth")) : usage?.state === "unavailable" || !usage?.rateLimits?.length ? h("p", { role: "status" }, t("usageUnavailable")) : null,
                  usage?.updatedAt ? h("p", { className: "dshCodexMeta" }, `${t(usage.stale ? "lastKnown" : "updated")} ${date(usage.updatedAt)}`) : null)),
          !compact && features ? h("div", { className: "dshCodexCard" },
            h("div", null, h("h3", null, t("featuresTitle")), h("p", { className: "dshCodexMeta", style: { marginTop: 5 } }, t("featuresHint"))),
            ...["imagegen", "search"].map((key) => h("div", { className: "dshCodexFeature", key },
              h("div", null, h("label", { htmlFor: `dshCodex-${key}` }, t(`${key}Title`)), h("p", { className: "dshCodexMeta" }, t(`${key}Hint`))),
              h("button", { id: `dshCodex-${key}`, type: "button", role: "switch", "aria-label": t(`${key}Title`), "aria-checked": features[key].enabled, className: "dshCodexSwitch", disabled: busy || !features.writable, onClick: () => updateFeature(`${key}.enabled`, !features[key].enabled) }, h("span", { "aria-hidden": true })))),
            features.search.enabled ? h("label", { className: "dshCodexBetween dshCodexSearchMode" }, t("searchMode"),
              h("select", { className: "dshCodexSelect", value: features.search.mode, disabled: busy || !features.writable, onChange: (event) => updateFeature("search.mode", event.target.value) },
                ...["cached", "indexed", "live"].map((mode) => h("option", { key: mode, value: mode }, t(mode))))) : null,
            !features.writable ? h("p", { className: "dshCodexMeta" }, t("settingsReadonly")) : null,
            note === "settingsSaved" ? h("p", { className: "dshCodexOk", role: "status" }, t(note)) : null) : null,
          !compact ? h("p", { className: "dshCodexFootnote" }, t("usageFootnote")) : null);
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
      function promptOf(block) {
        const raw = typeof block?.call?.argsRaw === "string" ? block.call.argsRaw : typeof block?.argsRaw === "string" ? block.argsRaw : "";
        if (raw === "") return undefined;
        try {
          const args = JSON.parse(raw);
          return typeof args?.prompt === "string" && args.prompt.trim() !== "" ? args.prompt : undefined;
        } catch {
          return undefined;
        }
      }

      /**
       * Load one card's images through the session-authorized loader the chat
       * node hands every Tool view. The loader may expose a synchronous cache
       * read, which keeps an already-loaded image from flashing.
       */
      function useLoadedImages(refs, loadImage) {
        const [state, setState] = React.useState({ urls: [], error: "" });
        const key = refs.map((ref) => ref.attachmentId).join("|");
        React.useEffect(() => {
          if (key === "" || typeof loadImage !== "function") {
            setState({ urls: [], error: "" });
            return undefined;
          }
          let active = true;
          Promise.all(refs.map((ref) => {
            const cached = typeof loadImage.peek === "function" ? loadImage.peek(ref) : undefined;
            return cached === undefined ? loadImage(ref) : Promise.resolve(cached);
          })).then(
            (urls) => { if (active) setState({ urls, error: "" }); },
            (cause) => { if (active) setState({ urls: [], error: String(cause?.message ?? cause) }); }
          );
          return () => { active = false; };
        }, [key, loadImage]);
        return state;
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
        const { urls, error } = useLoadedImages(refs, loadImage);
        const prompt = promptOf(block);

        const children = [h("div", { className: "dshCodexGenHead" },
          h("span", { className: "dshCodexGenTitle" }, t("genTitle")),
          prompt === undefined ? null : h("span", { className: "dshCodexGenPrompt", title: prompt }, `${t("genPromptLabel")}: ${prompt}`))];
        if (settled === false) {
          children.push(h("p", { className: "dshCodexPending" }, t("genRunning")));
        } else if (block.isError === true) {
          children.push(h("p", { className: "dshCodexError" }, texts.length === 0 ? t("genFailed") : texts.join("\n")));
        } else {
          if (urls.length > 0) {
            children.push(h("div", { className: "dshCodexGenGrid" }, urls.map((url, index) => {
              const ref = refs[index];
              const size = `${ref.width} × ${ref.height} · ${(ref.bytes / 1024 / 1024).toFixed(1)} MB · PNG`;
              return h("figure", { key: ref.attachmentId, className: "dshCodexGenFigure" },
                h("a", { className: "dshCodexGenLink", href: url, target: "_blank", rel: "noreferrer", "aria-label": prompt ?? t("genTitle") },
                  h("img", { className: "dshCodexGenImage", src: url, alt: prompt ?? t("genTitle") })),
                h("figcaption", { className: "dshCodexGenCaption" }, h("span", null, size),
                  h("a", { className: "dshCodexGenDownload", href: url, download: ref.name ?? "generated.png" }, t("genDownload"))));
            })));
          }
          const metadata = texts.join("\n");
          const savedPath = metadata.match(/<output_path\b[^>]*>([\s\S]*?)<\/output_path>/u)?.[1];
          if (savedPath !== undefined) children.push(h("div", { className: "dshCodexGenFile" }, `${t("genSaved")}: ${savedPath}`));
          if (metadata.includes("<output_error>")) children.push(h("div", { className: "dshCodexGenFile" }, t("genUnsaved")));
          if (metadata !== "") children.push(h("details", { className: "dshCodexGenDetails" },
            h("summary", null, t("genDetails")), h("pre", { className: "dshCodexGenMeta" }, metadata)));
        }
        if (error !== "") children.push(h("p", { className: "dshCodexError" }, `${t("genLoadFailed")}: ${error}`));

        return h("div", { className: "dshCodexGen" }, ...children);
      }

      ctx.effect(() => {
        // Its own page in the settings navigation, the same seat the sibling
        // plugins use (weave / uni-browser / network), plus the plugin
        // configuration card the Plugins page dispatches by settings namespace.
        const disposeSection = ctx.slots.inject("settings.section", () => ctx.slots.register({
          name: "settings.section",
          id: "openai-codex",
          order: 37,
          label: () => t("title")
        }, CodexCard));
        const disposeCard = ctx.slots.inject("settings.plugin.item", () => ctx.slots.register({
          name: "settings.plugin.item",
          key: NS
        }, () => h(CodexCard, { compact: true })));
        // The conversation card: `tool.call.toolview` dispatches by wire tool
        // name, so this key renders the image this tool returned instead of the
        // generic row, which drops image blocks.
        const disposeToolview = ctx.slots.inject("tool.call.toolview", () => ctx.slots.register({
          name: "tool.call.toolview",
          key: IMAGEGEN_TOOL_NAME
        }, ImagegenRow));
        return () => { disposeSection(); disposeCard(); disposeToolview(); };
      }, "dsh-codex-adapter: settings and conversation surfaces");
    }

    exports.createAccountStore = createAccountStore;
    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  }
});
