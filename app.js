(function () {
  "use strict";

  const utoolsApi = window.utools || null;
  const services = window.services;
  const isMac =
    utoolsApi && typeof utoolsApi.isMacOS === "function"
      ? utoolsApi.isMacOS()
      : navigator.platform.toLowerCase().includes("mac");
  const modKeyLabel = isMac ? "⌘" : "Ctrl+";

  const state = {
    view: "contacts", // "contacts" | "settings"
    scope: "all", // "all" | "people" | "chats"
    query: "",
    candidates: [],
    selectedIndex: 0,
    config: null,
    auth: null,
    counts: { people: 0, chats: 0 },
    syncing: false,
    searchingOnline: false,
    onlineSearchSeq: 0,
    onlineTimer: null,
    lastAuthUrl: null,
    toastTimer: null,
  };

  const els = {
    viewContacts: document.getElementById("view-contacts"),
    viewSettings: document.getElementById("view-settings"),
    scopeTabs: document.getElementById("scope-tabs"),
    btnAuthPill: document.getElementById("btn-auth-pill"),
    authPillText: document.getElementById("auth-pill-text"),
    btnSync: document.getElementById("btn-sync"),
    btnOpenSettings: document.getElementById("btn-open-settings"),
    listBanner: document.getElementById("list-banner"),
    candidateList: document.getElementById("candidate-list"),
    listEmpty: document.getElementById("list-empty"),
    emptyTitle: document.getElementById("empty-title"),
    emptyDesc: document.getElementById("empty-desc"),
    emptyActions: document.getElementById("empty-actions"),
    detailEmpty: document.getElementById("detail-empty"),
    detailBody: document.getElementById("detail-body"),
    detailAvatar: document.getElementById("detail-avatar"),
    detailName: document.getElementById("detail-name"),
    detailKindTag: document.getElementById("detail-kind-tag"),
    detailExtTag: document.getElementById("detail-ext-tag"),
    detailMeta: document.getElementById("detail-meta"),
    refFormatBadge: document.getElementById("ref-format-badge"),
    refPreview: document.getElementById("ref-preview"),
    btnPrimaryAction: document.getElementById("btn-primary-action"),
    btnCopyRef: document.getElementById("btn-copy-ref"),
    btnCopyUri: document.getElementById("btn-copy-uri"),
    btnLoadMembers: document.getElementById("btn-load-members"),
    btnLoadMessages: document.getElementById("btn-load-messages"),
    detailLastMsg: document.getElementById("detail-last-msg"),
    detailTranscript: document.getElementById("detail-transcript"),
    footerStatus: document.getElementById("footer-status"),
    footerHints: document.getElementById("footer-hints"),

    // Settings
    btnBackContacts: document.getElementById("btn-back-contacts"),
    btnRefreshAuth: document.getElementById("btn-refresh-auth"),
    settingsToast: document.getElementById("settings-toast"),
    setAuthAvatar: document.getElementById("set-auth-avatar"),
    setAuthUser: document.getElementById("set-auth-user"),
    setAuthBadge: document.getElementById("set-auth-badge"),
    setAuthSub: document.getElementById("set-auth-sub"),
    setMissingScopes: document.getElementById("set-missing-scopes"),
    setCacheStats: document.getElementById("set-cache-stats"),
    btnSetSync: document.getElementById("btn-set-sync"),
    btnSetAuth: document.getElementById("btn-set-auth"),
    qrPanel: document.getElementById("qr-panel"),
    qrImg: document.getElementById("qr-img"),
    qrNote: document.getElementById("qr-note"),
    qrCodeRow: document.getElementById("qr-code-row"),
    qrUserCode: document.getElementById("qr-user-code"),
    btnOpenAuthUrl: document.getElementById("btn-open-auth-url"),
    btnCopyAuthUrl: document.getElementById("btn-copy-auth-url"),
    segEnterAction: document.getElementById("seg-enter-action"),
    segCopyFormat: document.getElementById("seg-copy-format"),
    setFormatExample: document.getElementById("set-format-example"),
    segSyncMode: document.getElementById("seg-sync-mode"),
    chkExcludeMuted: document.getElementById("chk-exclude-muted"),
    inpDefaultLimit: document.getElementById("inp-default-limit"),
    inpCliPath: document.getElementById("inp-cli-path"),
    inpCliProfile: document.getElementById("inp-cli-profile"),
    toast: document.getElementById("toast"),
  };

  function showToast(message) {
    if (!message) return;
    els.toast.textContent = message;
    els.toast.classList.remove("hidden");
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      els.toast.classList.add("hidden");
    }, 2000);
  }

  function showSettingsBanner(message, type) {
    if (!message) {
      els.settingsToast.classList.add("hidden");
      return;
    }
    els.settingsToast.className = `inline-banner ${type || ""}`;
    els.settingsToast.textContent = message;
    els.settingsToast.classList.remove("hidden");
  }

  function firstChar(name) {
    const trimmed = (name || "").trim();
    if (!trimmed) return "飞";
    return Array.from(trimmed)[0].toUpperCase();
  }

  function renderAvatar(el, item) {
    el.textContent = "";
    el.classList.remove("chat", "external");
    if (item.kind === "chat") {
      el.classList.add("chat");
    } else if (item.is_external) {
      el.classList.add("external");
    }
    if (item.avatar_url) {
      const img = document.createElement("img");
      img.src = item.avatar_url;
      img.alt = "";
      img.onerror = () => {
        el.textContent = firstChar(item.name);
      };
      el.appendChild(img);
    } else {
      el.textContent = firstChar(item.name);
    }
  }

  function copyFormatLabel(fmt) {
    switch (fmt) {
      case "uri":
        return "纯 URI";
      case "labeled":
        return "名称 + URI";
      case "id":
        return "原始 ID";
      case "markdown":
      default:
        return "Markdown";
    }
  }

  function formatExampleFor(fmt) {
    const sample = {
      kind: "person",
      id: "ou_8a9b1c2d3e",
      name: "张三",
      ref_uri: "feishu:user/ou_8a9b1c2d3e",
    };
    return services.formatReference(sample, fmt);
  }

  function refreshSnapshot() {
    const snap = services.getSnapshot();
    state.config = snap.config;
    state.counts = snap.counts;
    renderFooterHints();
    renderSettingsForm();
  }

  function renderFooterHints() {
    const enterText =
      state.config && state.config.enter_action === "copy"
        ? "Enter 复制引用"
        : "Enter 粘贴引用";
    els.footerHints.textContent = `↑↓ 选择 · ${enterText} · ${modKeyLabel}C 复制 · ${modKeyLabel}⇧C URI · Tab 分类`;
  }

  function updateFooterStatus(customText) {
    if (customText) {
      els.footerStatus.textContent = customText;
      return;
    }
    if (state.searchingOnline) {
      els.footerStatus.textContent = "正在在线搜索飞书联系人与群聊…";
      return;
    }
    if (state.syncing) {
      els.footerStatus.textContent = "正在同步最近活跃会话与消息预览…";
      return;
    }
    const { people, chats } = state.counts;
    els.footerStatus.textContent = `本地缓存 ${people} 位联系人 / ${chats} 个群`;
  }

  function renderAuthPill() {
    const a = state.auth;
    els.btnAuthPill.className = "status-pill";
    if (!a) {
      els.authPillText.textContent = "检测中…";
      return;
    }
    if (!a.cli_installed) {
      els.btnAuthPill.classList.add("err");
      els.authPillText.textContent = "未安装 lark-cli";
      return;
    }
    if (!a.authorized) {
      els.btnAuthPill.classList.add("warn");
      els.authPillText.textContent = "未授权飞书";
      return;
    }
    if (a.missing_scopes && a.missing_scopes.length > 0) {
      els.btnAuthPill.classList.add("warn");
      els.authPillText.textContent = `${a.user_name || "已登录"} · 缺权限`;
      return;
    }
    els.btnAuthPill.classList.add("ok");
    els.authPillText.textContent = a.user_name || "已授权";
  }

  function renderListBanner() {
    const a = state.auth;
    if (!a) {
      els.listBanner.classList.add("hidden");
      return;
    }
    if (!a.cli_installed) {
      els.listBanner.className = "inline-banner err";
      els.listBanner.innerHTML = "";
      const txt = document.createElement("span");
      txt.textContent = "未检测到 lark-cli，请先安装 @larksuite/cli";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm";
      btn.textContent = "配置";
      btn.onclick = () => switchView("settings");
      els.listBanner.append(txt, btn);
      els.listBanner.classList.remove("hidden");
      return;
    }
    if (!a.authorized) {
      els.listBanner.className = "inline-banner warn";
      els.listBanner.innerHTML = "";
      const txt = document.createElement("span");
      txt.textContent = "飞书个人账号尚未授权，无法同步联系人或通过 MCP 发消息";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-primary btn-sm";
      btn.textContent = "一键授权";
      btn.onclick = () => switchView("settings");
      els.listBanner.append(txt, btn);
      els.listBanner.classList.remove("hidden");
      return;
    }
    if (a.missing_scopes && a.missing_scopes.length > 0) {
      els.listBanner.className = "inline-banner warn";
      els.listBanner.innerHTML = "";
      const txt = document.createElement("span");
      txt.textContent = `缺少发消息/读取权限：${a.missing_scopes.join(", ")}`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm";
      btn.textContent = "补齐权限";
      btn.onclick = () => switchView("settings");
      els.listBanner.append(txt, btn);
      els.listBanner.classList.remove("hidden");
      return;
    }
    els.listBanner.classList.add("hidden");
  }

  function renderCandidateList() {
    const list = state.candidates;
    els.candidateList.textContent = "";

    if (list.length === 0) {
      els.candidateList.classList.add("hidden");
      els.listEmpty.classList.remove("hidden");
      els.emptyActions.textContent = "";

      if (state.auth && !state.auth.authorized) {
        els.emptyTitle.textContent = "请先完成飞书个人授权";
        els.emptyDesc.textContent = "授权后自动同步近期联系人与群组，并支持通过 uTools MCP 发消息";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-primary btn-sm";
        btn.textContent = "前往授权与设置";
        btn.onclick = () => switchView("settings");
        els.emptyActions.appendChild(btn);
      } else if (!state.query.trim()) {
        els.emptyTitle.textContent = "本地缓存为空";
        els.emptyDesc.textContent = "点击同步拉取最近活跃的飞书联系人与群聊";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-primary btn-sm";
        btn.textContent = "立即同步";
        btn.onclick = () => doSync();
        els.emptyActions.appendChild(btn);
      } else {
        els.emptyTitle.textContent = `未找到「${state.query.trim()}」`;
        els.emptyDesc.textContent = state.searchingOnline
          ? "正在在线查询飞书通讯录与群聊…"
          : "支持中文姓名、全拼、拼音首字母（如 lxx）或 #群名 搜索";
      }

      renderDetail(null);
      return;
    }

    els.candidateList.classList.remove("hidden");
    els.listEmpty.classList.add("hidden");

    if (state.selectedIndex < 0) state.selectedIndex = 0;
    if (state.selectedIndex >= list.length) state.selectedIndex = list.length - 1;

    const frag = document.createDocumentFragment();
    list.forEach((item, index) => {
      const row = document.createElement("div");
      row.className = `cand-row${index === state.selectedIndex ? " selected" : ""}`;
      row.dataset.index = String(index);
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", index === state.selectedIndex ? "true" : "false");

      const avatar = document.createElement("div");
      avatar.className = "avatar";
      renderAvatar(avatar, item);

      const main = document.createElement("div");
      main.className = "cand-main";

      const top = document.createElement("div");
      top.className = "cand-top";

      const kindTag = document.createElement("span");
      kindTag.className = `tag${item.kind === "chat" ? " chat" : ""}`;
      kindTag.textContent = item.kind === "chat" ? "群" : "人";

      const nameEl = document.createElement("span");
      nameEl.className = "cand-name";
      nameEl.textContent = item.name;

      top.append(kindTag, nameEl);

      if (item.is_external) {
        const ext = document.createElement("span");
        ext.className = "tag tag-ext";
        ext.textContent = "外部";
        top.appendChild(ext);
      }

      if (item.last_time_label) {
        const t = document.createElement("span");
        t.className = "cand-time";
        t.textContent = item.last_time_label;
        top.appendChild(t);
      }

      const sub = document.createElement("div");
      sub.className = "cand-sub";
      const subParts = [];
      if (item.last_message_preview) {
        subParts.push(item.last_message_preview);
      } else if (item.department) {
        subParts.push(item.department);
      } else if (item.chat_description) {
        subParts.push(item.chat_description);
      } else if (item.email) {
        subParts.push(item.email);
      } else if (item.right_meta) {
        subParts.push(item.right_meta);
      } else {
        subParts.push(item.id);
      }
      sub.textContent = subParts.join(" · ");

      main.append(top, sub);

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "row-copy-btn";
      copyBtn.textContent = "复制";
      copyBtn.title = "复制引用到剪贴板";
      copyBtn.onclick = (e) => {
        e.stopPropagation();
        selectIndex(index, false);
        copyCandidate(item, null, false);
      };

      row.append(avatar, main, copyBtn);
      row.onclick = () => selectIndex(index, false);
      row.ondblclick = () => executePrimaryAction(item);

      frag.appendChild(row);
    });

    els.candidateList.appendChild(frag);
    renderDetail(list[state.selectedIndex] || null);
  }

  function renderDetail(item) {
    if (!item) {
      els.detailEmpty.classList.remove("hidden");
      els.detailBody.classList.add("hidden");
      return;
    }

    els.detailEmpty.classList.add("hidden");
    els.detailBody.classList.remove("hidden");

    renderAvatar(els.detailAvatar, item);
    els.detailName.textContent = item.name;
    els.detailKindTag.textContent = item.kind === "chat" ? "群聊" : "私聊";
    els.detailKindTag.className = `tag${item.kind === "chat" ? " chat" : ""}`;
    els.detailExtTag.classList.toggle("hidden", !item.is_external);

    const metaParts = [];
    if (item.department) metaParts.push(item.department);
    if (item.email) metaParts.push(item.email);
    if (item.member_count != null) metaParts.push(`${item.member_count} 位成员`);
    if (item.chat_description) metaParts.push(item.chat_description);
    if (metaParts.length === 0) metaParts.push(item.id);
    els.detailMeta.textContent = metaParts.join(" · ");

    const fmt = (state.config && state.config.copy_format) || "markdown";
    els.refFormatBadge.textContent = copyFormatLabel(fmt);
    els.refPreview.textContent = services.formatReference(item, fmt);

    const enterAction = (state.config && state.config.enter_action) || "paste";
    els.btnPrimaryAction.textContent =
      enterAction === "copy" ? "复制引用并关闭" : "粘贴到原窗口";

    els.btnLoadMembers.classList.toggle("hidden", item.kind !== "chat");

    if (item.last_message_preview) {
      const timeStr = item.last_time_label ? `（${item.last_time_label}）` : "";
      els.detailLastMsg.textContent = `最新消息${timeStr}：${item.last_message_preview}`;
      els.detailLastMsg.classList.remove("hidden");
    } else {
      els.detailLastMsg.classList.add("hidden");
    }

    els.detailTranscript.classList.add("hidden");
    els.detailTranscript.textContent = "";
  }

  function selectIndex(idx, scrollIntoView = true) {
    if (state.candidates.length === 0) return;
    const clamped = Math.max(0, Math.min(state.candidates.length - 1, idx));
    state.selectedIndex = clamped;

    const rows = els.candidateList.querySelectorAll(".cand-row");
    rows.forEach((r, i) => {
      const isSel = i === clamped;
      r.classList.toggle("selected", isSel);
      r.setAttribute("aria-selected", isSel ? "true" : "false");
      if (isSel && scrollIntoView) {
        r.scrollIntoView({ block: "nearest" });
      }
    });
    renderDetail(state.candidates[clamped] || null);
  }

  function getSelectedCandidate() {
    if (state.candidates.length === 0) return null;
    return state.candidates[state.selectedIndex] || null;
  }

  function copyCandidate(item, formatOverride, hideAfter) {
    if (!item) return;
    const text = services.formatReference(item, formatOverride);
    services.touchCandidate(item.kind, item.id, item.name, item.p2p_chat_id);

    let ok = false;
    if (utoolsApi && typeof utoolsApi.copyText === "function") {
      ok = utoolsApi.copyText(text);
    } else if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
      ok = true;
    }

    if (ok) {
      showToast(formatOverride === "uri" ? `已复制 URI：${item.name}` : `已复制引用：${item.name}`);
      if (hideAfter && utoolsApi && typeof utoolsApi.hideMainWindow === "function") {
        utoolsApi.hideMainWindow();
      }
    } else {
      showToast("复制失败，请重试");
    }
  }

  function executePrimaryAction(item) {
    if (!item) return;
    const enterAction = (state.config && state.config.enter_action) || "paste";
    if (enterAction === "copy") {
      copyCandidate(item, null, true);
      return;
    }

    const text = services.formatReference(item, null);
    services.touchCandidate(item.kind, item.id, item.name, item.p2p_chat_id);

    if (utoolsApi && typeof utoolsApi.hideMainWindowPasteText === "function") {
      const pasted = utoolsApi.hideMainWindowPasteText(text);
      if (pasted) {
        return;
      }
      // Detached window fallback: copy to clipboard
      if (typeof utoolsApi.copyText === "function") {
        utoolsApi.copyText(text);
        showToast(`当前为独立窗口，已复制引用：${item.name}`);
        return;
      }
    }
    copyCandidate(item, null, false);
  }

  function runSearch(query, triggerOnline = true) {
    state.query = typeof query === "string" ? query : "";
    const local = services.searchLocal(state.query, state.scope, 40);
    state.candidates = local;
    state.selectedIndex = 0;
    renderCandidateList();

    if (state.onlineTimer) {
      clearTimeout(state.onlineTimer);
      state.onlineTimer = null;
    }

    const trimmed = state.query.trim();
    if (!trimmed || trimmed === "#") {
      state.searchingOnline = false;
      updateFooterStatus();
      if (triggerOnline) {
        services.triggerIdleRefresh();
      }
      return;
    }

    if (!triggerOnline) {
      return;
    }

    const seq = ++state.onlineSearchSeq;
    state.onlineTimer = setTimeout(async () => {
      state.searchingOnline = true;
      updateFooterStatus();
      try {
        const merged = await services.searchOnline(state.query, state.scope, 40);
        if (seq !== state.onlineSearchSeq) return;
        const prevSelected = getSelectedCandidate();
        state.candidates = merged;
        if (prevSelected) {
          const foundIdx = merged.findIndex(
            (c) => c.kind === prevSelected.kind && c.id === prevSelected.id
          );
          state.selectedIndex = foundIdx >= 0 ? foundIdx : 0;
        } else {
          state.selectedIndex = 0;
        }
        refreshSnapshot();
        renderCandidateList();
      } catch {
        // Keep local hits silently on transient online search errors
      } finally {
        if (seq === state.onlineSearchSeq) {
          state.searchingOnline = false;
          updateFooterStatus();
        }
      }
    }, 220);
  }

  async function doSync() {
    if (state.syncing) return;
    state.syncing = true;
    els.btnSync.classList.add("spinning");
    els.btnSync.disabled = true;
    els.btnSetSync.disabled = true;
    updateFooterStatus();

    try {
      const counts = await services.syncDirectory();
      state.counts = counts;
      refreshSnapshot();
      runSearch(state.query, false);
      showToast(`同步完成：${counts.people} 位联系人 / ${counts.chats} 个群`);
      showSettingsBanner(`同步完成：已缓存 ${counts.people} 位联系人 / ${counts.chats} 个群`, "ok");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`同步失败：${msg}`);
      showSettingsBanner(`同步失败：${msg}`, "err");
    } finally {
      state.syncing = false;
      els.btnSync.classList.remove("spinning");
      els.btnSync.disabled = false;
      els.btnSetSync.disabled = false;
      updateFooterStatus();
    }
  }

  async function refreshAuth() {
    try {
      state.auth = await services.authStatus();
    } catch (err) {
      state.auth = {
        cli_installed: false,
        authorized: false,
        missing_scopes: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
    refreshSnapshot();
    renderAuthPill();
    renderListBanner();
    renderSettingsAuth();
    if (state.candidates.length === 0) {
      renderCandidateList();
    }
  }

  function renderSettingsAuth() {
    const a = state.auth;
    const { people, chats } = state.counts;
    els.setCacheStats.textContent = `本地缓存：${people} 位联系人 / ${chats} 个群`;

    if (!a) {
      els.setAuthUser.textContent = "检测中…";
      els.setAuthBadge.className = "badge badge-warn";
      els.setAuthBadge.textContent = "检测中";
      els.setAuthSub.textContent = "";
      els.setMissingScopes.classList.add("hidden");
      return;
    }

    if (!a.cli_installed) {
      els.setAuthAvatar.textContent = "!";
      els.setAuthAvatar.classList.add("warn");
      els.setAuthUser.textContent = "未检测到 lark-cli";
      els.setAuthBadge.className = "badge badge-err";
      els.setAuthBadge.textContent = "未安装";
      els.setAuthSub.textContent = "请先执行 npm install -g @larksuite/cli && lark-cli config init --new";
      els.setMissingScopes.classList.add("hidden");
      els.btnSetAuth.textContent = "重新检测";
      return;
    }

    if (!a.authorized) {
      els.setAuthAvatar.textContent = "飞";
      els.setAuthAvatar.classList.add("warn");
      els.setAuthUser.textContent = "飞书个人账号未登录";
      els.setAuthBadge.className = "badge badge-warn";
      els.setAuthBadge.textContent = "待授权";
      els.setAuthSub.textContent = a.error || `CLI: ${a.cli_path}`;
      els.setMissingScopes.classList.add("hidden");
      els.btnSetAuth.textContent = "一键授权 / 扫码登录";
      return;
    }

    els.setAuthAvatar.textContent = firstChar(a.user_name || "飞");
    els.setAuthAvatar.classList.remove("warn");
    els.setAuthUser.textContent = a.user_name || "当前已授权账号";
    els.setAuthSub.textContent = `${a.user_open_id || ""} · ${a.cli_path || ""}`;

    if (a.missing_scopes && a.missing_scopes.length > 0) {
      els.setAuthBadge.className = "badge badge-warn";
      els.setAuthBadge.textContent = "待补齐权限";
      els.setMissingScopes.textContent = `缺少权限：${a.missing_scopes.join(", ")}（发送/撤回个人飞书消息需授予 im:message.send_as_user、im:message:recall）`;
      els.setMissingScopes.classList.remove("hidden");
      els.btnSetAuth.textContent = "一键补齐权限";
    } else {
      els.setAuthBadge.className = "badge badge-ok";
      els.setAuthBadge.textContent = "权限完整";
      els.setMissingScopes.classList.add("hidden");
      els.btnSetAuth.textContent = "重新授权";
      els.qrPanel.classList.add("hidden");
    }
  }

  function renderSettingsForm() {
    if (!state.config) return;
    const c = state.config;

    els.segEnterAction.querySelectorAll(".seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.val === c.enter_action);
    });
    els.segCopyFormat.querySelectorAll(".seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.val === c.copy_format);
    });
    els.setFormatExample.textContent = `示例：${formatExampleFor(c.copy_format)}`;

    els.segSyncMode.querySelectorAll(".seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.val === c.sync_mode);
    });
    els.chkExcludeMuted.checked = Boolean(c.exclude_muted);
    els.inpDefaultLimit.value = String(c.default_limit || 30);
    els.inpCliPath.value = c.lark_cli_path || "";
    els.inpCliProfile.value = c.lark_profile || "";
  }

  function setupSubInput() {
    if (!utoolsApi || typeof utoolsApi.setSubInput !== "function") return;
    utoolsApi.setSubInput(
      ({ text }) => {
        if (state.view !== "contacts") return;
        runSearch(text, true);
      },
      "搜索飞书联系人、拼音首字母（如 lxx）或 #群名…",
      true
    );
    if (typeof utoolsApi.setSubInputValue === "function") {
      utoolsApi.setSubInputValue(state.query || "");
    }
  }

  function switchView(nextView) {
    state.view = nextView;
    const isContacts = nextView === "contacts";
    els.viewContacts.classList.toggle("hidden", !isContacts);
    els.viewSettings.classList.toggle("hidden", isContacts);

    if (isContacts) {
      setupSubInput();
      refreshSnapshot();
      runSearch(state.query, false);
    } else {
      if (utoolsApi && typeof utoolsApi.removeSubInput === "function") {
        utoolsApi.removeSubInput();
      }
      showSettingsBanner("", "");
      refreshAuth();
    }
  }

  function setScope(nextScope) {
    state.scope = nextScope;
    els.scopeTabs.querySelectorAll(".seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.scope === nextScope);
    });
    runSearch(state.query, false);
  }

  function cycleScope() {
    const order = ["all", "people", "chats"];
    const idx = order.indexOf(state.scope);
    setScope(order[(idx + 1) % order.length]);
  }

  async function loadSelectedMessages() {
    const item = getSelectedCandidate();
    if (!item) return;
    els.detailTranscript.classList.remove("hidden");
    els.detailTranscript.textContent = "正在读取最近消息…";
    try {
      const res = await services.readConversation(item.ref_uri, 15);
      els.detailTranscript.textContent = res.transcript || "（暂无消息）";
    } catch (err) {
      els.detailTranscript.textContent = `读取失败：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  async function loadSelectedMembers() {
    const item = getSelectedCandidate();
    if (!item || item.kind !== "chat") return;
    els.detailTranscript.classList.remove("hidden");
    els.detailTranscript.textContent = "正在拉取群成员…";
    try {
      const { members } = await services.listChatMembers(item.ref_uri);
      if (!members || members.length === 0) {
        els.detailTranscript.textContent = "（未获取到群成员）";
      } else {
        els.detailTranscript.textContent = `共 ${members.length} 位成员：\n${members
          .map((m) => `• ${m.name}${m.is_external ? " [外部]" : ""}`)
          .join("\n")}`;
      }
      refreshSnapshot();
    } catch (err) {
      els.detailTranscript.textContent = `拉取群成员失败：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  async function handleStartAuth() {
    if (state.auth && !state.auth.cli_installed) {
      await refreshAuth();
      return;
    }
    els.btnSetAuth.disabled = true;
    showSettingsBanner("正在发起飞书个人授权…", "");
    try {
      const missing =
        state.auth && state.auth.authorized && state.auth.missing_scopes && state.auth.missing_scopes.length > 0
          ? state.auth.missing_scopes.join(" ")
          : undefined;
      const info = await services.startLogin(missing);
      state.lastAuthUrl = info.verification_url;
      els.qrNote.textContent = info.note || "请在浏览器或飞书 App 中确认授权";
      if (info.qr_data_url) {
        els.qrImg.src = info.qr_data_url;
        els.qrImg.classList.remove("hidden");
      } else {
        els.qrImg.classList.add("hidden");
      }
      if (info.user_code) {
        els.qrUserCode.textContent = info.user_code;
        els.qrCodeRow.classList.remove("hidden");
      } else {
        els.qrCodeRow.classList.add("hidden");
      }
      els.qrPanel.classList.remove("hidden");
      showSettingsBanner("已发起授权，扫码或浏览器确认后将自动同步联系人。", "ok");
    } catch (err) {
      showSettingsBanner(`发起授权失败：${err instanceof Error ? err.message : String(err)}`, "err");
    } finally {
      els.btnSetAuth.disabled = false;
    }
  }

  function saveConfigPatch(patch, toastText) {
    state.config = services.updateConfig(patch);
    renderFooterHints();
    renderSettingsForm();
    renderDetail(getSelectedCandidate());
    if (toastText) showToast(toastText);
  }

  // Event bindings
  els.scopeTabs.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    setScope(btn.dataset.scope);
    if (utoolsApi && typeof utoolsApi.subInputFocus === "function") {
      utoolsApi.subInputFocus();
    }
  });

  els.btnAuthPill.addEventListener("click", () => switchView("settings"));
  els.btnOpenSettings.addEventListener("click", () => switchView("settings"));
  els.btnBackContacts.addEventListener("click", () => switchView("contacts"));
  els.btnSync.addEventListener("click", () => doSync());
  els.btnSetSync.addEventListener("click", () => doSync());
  els.btnRefreshAuth.addEventListener("click", () => refreshAuth());
  els.btnSetAuth.addEventListener("click", () => handleStartAuth());

  els.btnPrimaryAction.addEventListener("click", () => {
    executePrimaryAction(getSelectedCandidate());
  });
  els.btnCopyRef.addEventListener("click", () => {
    copyCandidate(getSelectedCandidate(), null, false);
  });
  els.btnCopyUri.addEventListener("click", () => {
    copyCandidate(getSelectedCandidate(), "uri", false);
  });
  els.btnLoadMessages.addEventListener("click", () => loadSelectedMessages());
  els.btnLoadMembers.addEventListener("click", () => loadSelectedMembers());

  els.btnOpenAuthUrl.addEventListener("click", () => {
    if (state.lastAuthUrl) services.openExternal(state.lastAuthUrl);
  });
  els.btnCopyAuthUrl.addEventListener("click", () => {
    if (!state.lastAuthUrl) return;
    if (utoolsApi && typeof utoolsApi.copyText === "function") {
      utoolsApi.copyText(state.lastAuthUrl);
    }
    showToast("已复制授权链接");
  });

  els.segEnterAction.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    saveConfigPatch({ enter_action: btn.dataset.val }, "已更新默认回车动作");
  });

  els.segCopyFormat.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    saveConfigPatch({ copy_format: btn.dataset.val }, "已更新引用复制格式");
  });

  els.segSyncMode.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    saveConfigPatch({ sync_mode: btn.dataset.val }, "已更新同步方式");
  });

  els.chkExcludeMuted.addEventListener("change", () => {
    saveConfigPatch({ exclude_muted: els.chkExcludeMuted.checked }, "已保存免打扰过滤设置");
  });

  els.inpDefaultLimit.addEventListener("change", () => {
    const val = Math.max(1, Math.min(200, Number(els.inpDefaultLimit.value) || 30));
    saveConfigPatch({ default_limit: val }, "已保存默认读取条数");
  });

  els.inpCliPath.addEventListener("change", () => {
    saveConfigPatch({ lark_cli_path: els.inpCliPath.value.trim() || null }, "已保存 lark-cli 路径");
    refreshAuth();
  });

  els.inpCliProfile.addEventListener("change", () => {
    saveConfigPatch({ lark_profile: els.inpCliProfile.value.trim() || null }, "已保存 lark-cli Profile");
    refreshAuth();
  });

  // Keyboard navigation in contacts view
  window.addEventListener("keydown", (e) => {
    if (state.view !== "contacts") {
      if (e.key === "Escape") {
        e.preventDefault();
        switchView("contacts");
      }
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      selectIndex(state.selectedIndex + 1, true);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      selectIndex(state.selectedIndex - 1, true);
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      cycleScope();
      return;
    }
    if (e.key === "Enter" && !e.isComposing) {
      const target = getSelectedCandidate();
      if (target) {
        e.preventDefault();
        executePrimaryAction(target);
      }
      return;
    }

    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (mod && e.key.toLowerCase() === "c") {
      const selText = window.getSelection ? window.getSelection().toString() : "";
      if (selText) return; // Allow copying highlighted text from transcript/ref preview
      const target = getSelectedCandidate();
      if (target) {
        e.preventDefault();
        copyCandidate(target, e.shiftKey ? "uri" : null, false);
      }
    }
  });

  // Subscribe to background sync / auth completion updates
  services.onStoreChange((ev) => {
    state.counts = ev.counts || state.counts;
    updateFooterStatus();
    if (ev.reason === "auth_completed") {
      refreshAuth();
      showToast("飞书授权完成，已自动同步联系人");
    }
    if (state.view === "contacts") {
      const prevSelected = getSelectedCandidate();
      state.candidates = services.searchLocal(state.query, state.scope, 40);
      if (prevSelected) {
        const idx = state.candidates.findIndex(
          (c) => c.kind === prevSelected.kind && c.id === prevSelected.id
        );
        state.selectedIndex = idx >= 0 ? idx : 0;
      }
      renderCandidateList();
    } else {
      renderSettingsAuth();
    }
  });

  // uTools plugin lifecycle entry
  if (utoolsApi && typeof utoolsApi.onPluginEnter === "function") {
    utoolsApi.onPluginEnter(({ code }) => {
      refreshSnapshot();
      if (code === "feishu-settings") {
        switchView("settings");
      } else {
        state.query = "";
        switchView("contacts");
        services.triggerIdleRefresh();
        refreshAuth();
      }
    });
  } else {
    refreshSnapshot();
    switchView("contacts");
    refreshAuth();
  }
})();
