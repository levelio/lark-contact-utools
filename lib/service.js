"use strict";

const {
  loadConfig,
  saveConfig,
  parseMessageFormat,
} = require("./config");
const { LarkBackend } = require("./feishu");
const {
  DirectoryStore,
  personRef,
  chatRef,
  nowMs,
  parseRef,
} = require("./store");

const LIVE_SYNC_MIN_GAP_MS = 20_000;
const REALTIME_SYNC_MIN_GAP_MS = 3_000;
const FULL_SYNC_TTL_MS = 15 * 60 * 1000;
const BACKGROUND_INTERVAL_MS = 45_000;

class HubService {
  constructor(options) {
    this.dataDir = options.dataDir;
    this.tempDir = options.tempDir;
    this.dbStorage = options.dbStorage || null;
    this.store = new DirectoryStore(this.dataDir);
    this.backend =
      options.backend ||
      new LarkBackend({
        tempDir: this.tempDir,
        openExternal: options.openExternal || null,
      });
    this._config = loadConfig(this.dataDir, this.dbStorage);
    this._liveSyncPromise = null;
    this._lastLiveSyncMs = 0;
    this._bgTimer = null;
    this._listeners = new Set();
  }

  subscribe(listener) {
    if (typeof listener !== "function") return () => {};
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _emitChange(reason) {
    for (const fn of this._listeners) {
      try {
        fn({ reason, counts: this.store.counts() });
      } catch {
        // Ignore subscriber error
      }
    }
  }

  config() {
    this._config = loadConfig(this.dataDir, this.dbStorage);
    return { ...this._config };
  }

  updateConfig(patch) {
    const current = this.config();
    const prevExcludeMuted = current.exclude_muted;
    const next = saveConfig(
      this.dataDir,
      { ...current, ...(patch || {}) },
      this.dbStorage
    );
    this._config = next;
    if (next.exclude_muted !== prevExcludeMuted) {
      this.syncDirectory().catch(() => {});
    }
    this._emitChange("config_updated");
    return { ...next };
  }

  selfOpenId() {
    return this.store.selfOpenId();
  }

  formatReference(candidate, formatOverride) {
    const cfg = this.config();
    const fmt = formatOverride || cfg.copy_format || "markdown";
    const uri =
      candidate.ref_uri ||
      (candidate.kind === "chat" ? chatRef(candidate.id) : personRef(candidate.id));
    const name = candidate.name || candidate.id;
    switch (fmt) {
      case "uri":
        return uri;
      case "labeled":
        return `${name} (${uri})`;
      case "id":
        return candidate.id;
      case "markdown":
      default:
        return `[${name}](${uri})`;
    }
  }

  async warmupAndStartBackgroundSync() {
    try {
      const st = await this.authStatus();
      if (st.authorized) {
        const mode = this.config().sync_mode;
        const { people, chats } = this.store.counts();
        if (mode === "background") {
          if (!this.store.chatsFresh(FULL_SYNC_TTL_MS)) {
            await this.syncDirectory().catch(() => {});
          } else {
            await this.refreshLiveRecent(18).catch(() => {});
          }
        } else if (people === 0 && chats === 0) {
          await this.syncDirectory().catch(() => {});
        }
      }
    } catch {
      // Ignore startup errors
    }

    this.startBackgroundLoop();
  }

  startBackgroundLoop() {
    if (this._bgTimer) return;
    this._bgTimer = setInterval(async () => {
      if (this.config().sync_mode !== "background") return;
      if (!this.selfOpenId()) {
        const st = await this.authStatus().catch(() => null);
        if (!st || !st.authorized) return;
      }
      if (!this.store.chatsFresh(FULL_SYNC_TTL_MS)) {
        await this.syncDirectory().catch(() => {});
      } else {
        await this.refreshLiveRecent(18).catch(() => {});
      }
    }, BACKGROUND_INTERVAL_MS);
    if (typeof this._bgTimer.unref === "function") {
      this._bgTimer.unref();
    }
  }

  stopBackgroundLoop() {
    if (this._bgTimer) {
      clearInterval(this._bgTimer);
      this._bgTimer = null;
    }
  }

  liveSyncStale(minGapMs) {
    return nowMs() - this._lastLiveSyncMs >= minGapMs;
  }

  async refreshLiveRecent(previewCount = 18) {
    if (this._liveSyncPromise) {
      return this._liveSyncPromise;
    }

    const run = async () => {
      const cfg = this.config();
      const pageSize = Math.max(15, Math.min(30, previewCount));
      const freshChatIds = [];
      try {
        const top = await this.backend.listRecentConversationsPaged(cfg, 1, pageSize);
        for (const item of top) {
          if (item.type === "chat" && item.record.chat_id) {
            freshChatIds.push(item.record.chat_id);
          } else if (item.type === "person" && item.record.p2p_chat_id) {
            freshChatIds.push(item.record.p2p_chat_id);
          }
          if (freshChatIds.length >= previewCount) break;
        }
        this.store.applyLiveTopConversations(top);
      } catch {
        // Keep existing cache
      }

      if (freshChatIds.length === 0) {
        await this.refreshRecentPreviews(previewCount);
      } else {
        await this.refreshPreviewsForIds(freshChatIds, 8);
      }
      this._lastLiveSyncMs = nowMs();
      this._emitChange("live_sync");
    };

    this._liveSyncPromise = run().finally(() => {
      this._liveSyncPromise = null;
    });
    return this._liveSyncPromise;
  }

  async authStatus() {
    const cfg = this.config();
    const st = await this.backend.authStatus(cfg);
    if (st.user_open_id) {
      this.store.setSelfOpenId(st.user_open_id);
    }
    return st;
  }

  async startLogin(extraScopes) {
    const cfg = this.config();
    const info = await this.backend.startLogin(cfg, extraScopes);
    if (info.device_code) {
      const code = info.device_code;
      this.pollDeviceLogin(code)
        .then(() => this.syncDirectory())
        .then(() => this._emitChange("auth_completed"))
        .catch(() => {});
    }
    return info;
  }

  async pollDeviceLogin(deviceCode) {
    const cfg = this.config();
    const res = await this.backend.pollDeviceLogin(cfg, deviceCode);
    await this.authStatus();
    return res;
  }

  localCandidates(query = "", scope = "all", limit = 40) {
    return this.store.queryCandidates(query, scope, limit);
  }

  /**
   * Trigger background refresh when user opens the list with an empty query.
   */
  maybeTriggerIdleRefresh() {
    const mode = this.config().sync_mode;
    if (mode === "realtime") {
      if (this.liveSyncStale(REALTIME_SYNC_MIN_GAP_MS)) {
        this.refreshLiveRecent(12).catch(() => {});
      }
      return;
    }
    if (!this.store.chatsFresh(FULL_SYNC_TTL_MS)) {
      this.syncDirectory().catch(() => {});
    } else if (this.liveSyncStale(LIVE_SYNC_MIN_GAP_MS)) {
      this.refreshLiveRecent(18).catch(() => {});
    }
  }

  async searchHybrid(query, scope = "all", limit = 30) {
    const cfg = this.config();
    const trimmed = typeof query === "string" ? query.trim() : "";
    let effectiveScope = scope;
    let text = trimmed;
    if (trimmed.startsWith("#")) {
      effectiveScope = "chats";
      text = trimmed.slice(1).trim();
    }

    if (!text) {
      if (!this.store.chatsFresh(10 * 60 * 1000)) {
        await this.syncDirectory().catch(() => {});
      }
      return this.store.queryCandidates(query, scope, limit);
    }

    const wantPeople = effectiveScope !== "chats";
    const wantChats = effectiveScope !== "people";

    const [peopleRes, chatsRes] = await Promise.allSettled([
      wantPeople ? this.backend.searchUsersOnline(cfg, text) : Promise.resolve([]),
      wantChats ? this.backend.searchChatsOnline(cfg, text) : Promise.resolve([]),
    ]);

    let firstErr = null;
    if (peopleRes.status === "fulfilled") {
      this.store.mergePeople(peopleRes.value);
    } else {
      firstErr = peopleRes.reason;
    }

    if (chatsRes.status === "fulfilled") {
      this.store.mergeChats(chatsRes.value);
    } else if (!firstErr) {
      firstErr = chatsRes.reason;
    }

    const merged = this.store.queryCandidates(query, scope, limit);
    if (merged.length === 0 && firstErr) {
      throw firstErr;
    }
    return merged;
  }

  async syncDirectory() {
    const cfg = this.config();
    const [recentRes, chattedRes] = await Promise.allSettled([
      this.backend.listRecentConversations(cfg),
      this.backend.listChattedUsers(cfg),
    ]);

    if (recentRes.status === "fulfilled" && recentRes.value.length > 0) {
      this.store.applyRecentConversations(recentRes.value);
    } else {
      try {
        const chats = await this.backend.searchChatsOnline(cfg, "");
        this.store.applyChats(chats);
      } catch {
        const { people, chats } = this.store.counts();
        if (people === 0 && chats === 0 && recentRes.status === "rejected") {
          throw recentRes.reason;
        }
      }
    }

    if (chattedRes.status === "fulfilled") {
      this.store.mergePeople(chattedRes.value);
    }

    await this.refreshRecentPreviews(24);
    this._lastLiveSyncMs = nowMs();
    this._emitChange("full_sync");
    return this.store.counts();
  }

  async refreshRecentPreviews(maxChats = 24) {
    const chatIds = this.store.topRecentChatIds(maxChats);
    await this.refreshPreviewsForIds(chatIds, 8);
  }

  async refreshPreviewsForIds(chatIds, concurrency = 8) {
    if (!chatIds || chatIds.length === 0) return;
    const cfg = this.config();
    let idx = 0;
    const workerCount = Math.min(Math.max(1, concurrency), chatIds.length);

    const worker = async () => {
      while (idx < chatIds.length) {
        const current = chatIds[idx];
        idx += 1;
        try {
          const latest = await this.backend.fetchLatestMessage(cfg, current);
          if (latest) {
            this.store.updateLastMessages([
              { chatId: current, preview: latest.preview, tsMs: latest.tsMs },
            ]);
          }
        } catch {
          // Skip individual preview errors
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }

  _targetFromId(kind, id) {
    if (kind === "person") {
      const p = this.store.person(id);
      return {
        kind: "person",
        id,
        name: (p && p.name) || id,
        department: (p && p.department) || null,
        member_count: null,
        is_external: Boolean(p && p.is_external),
        p2p_chat_id: (p && p.p2p_chat_id) || null,
      };
    }
    const c = this.store.chat(id);
    return {
      kind: "chat",
      id,
      name: (c && c.name) || id,
      department: null,
      member_count: (c && c.member_count) ?? null,
      is_external: Boolean(c && c.is_external),
      p2p_chat_id: null,
    };
  }

  async resolveTarget(raw) {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed) {
      throw new Error("目标不能为空");
    }
    const parsed = parseRef(trimmed);
    if (parsed) {
      return this._targetFromId(parsed.kind, parsed.id);
    }
    if (trimmed.startsWith("ou_")) {
      return this._targetFromId("person", trimmed);
    }
    if (trimmed.startsWith("oc_")) {
      return this._targetFromId("chat", trimmed);
    }

    const candidates = await this.searchHybrid(trimmed, "all", 30);
    const exact = candidates.filter((r) => r.name === trimmed);
    const pool = exact.length > 0 ? exact : candidates;
    if (pool.length === 0) {
      throw new Error(`找不到飞书里的「${trimmed}」`);
    }
    if (pool.length > 1) {
      const list = pool
        .slice(0, 8)
        .map((r) => {
          const dept = r.department ? `·${r.department}` : "";
          return `${r.name}${dept}（${r.ref_uri}）`;
        })
        .join("、");
      throw new Error(`「${trimmed}」匹配到多个对象：${list}。请明确指定其中一个引用。`);
    }
    const chosen = pool[0];
    return this._targetFromId(chosen.kind, chosen.id);
  }

  async readConversation(targetRaw, limit) {
    const cfg = this.config();
    const target = await this.resolveTarget(targetRaw);
    let selfOid = this.selfOpenId();
    if (!selfOid) {
      const st = await this.authStatus().catch(() => null);
      selfOid = (st && st.user_open_id) || null;
    }

    const names = new Map();
    for (const p of this.store.allPeople()) {
      names.set(p.open_id, p.name);
    }

    if (target.kind === "chat") {
      try {
        const members = await this.backend.listChatMembers(cfg, target.id);
        for (const m of members) {
          names.set(m.open_id, m.name);
        }
        this.store.mergePeople(members);
      } catch {
        // Non-fatal
      }
    }

    const effLimit = Math.max(1, Math.min(100, Number(limit) || cfg.default_limit));
    const res = await this.backend.readConversation(
      cfg,
      target,
      effLimit,
      names,
      selfOid
    );

    if (target.kind === "chat") {
      this.store.touchChat(target.id, target.name);
      if (res.last_message_preview && res.last_message_at) {
        this.store.updateLastMessages([
          {
            chatId: target.id,
            preview: res.last_message_preview,
            tsMs: res.last_message_at,
          },
        ]);
      }
    } else {
      this.store.touchPerson(target.id, target.name, res.resolved_chat_id);
      if (res.resolved_chat_id && res.last_message_preview && res.last_message_at) {
        this.store.updateLastMessages([
          {
            chatId: res.resolved_chat_id,
            preview: res.last_message_preview,
            tsMs: res.last_message_at,
          },
        ]);
      }
    }

    return res;
  }

  async sendMessage(targetRaw, text, card, requestedFormat) {
    const cfg = this.config();
    const trimmedText =
      typeof text === "string" && text.trim() ? text.trim() : null;

    let normalizedCard = null;
    if (typeof card === "string") {
      const s = card.trim();
      if (s) {
        try {
          normalizedCard = JSON.parse(s);
        } catch (err) {
          throw new Error(`card 不是合法的 JSON：${err.message}`);
        }
      }
    } else if (card && typeof card === "object" && !Array.isArray(card)) {
      normalizedCard = { ...card };
    } else if (card != null) {
      throw new Error("card 必须是飞书卡片 JSON 对象");
    }

    let cardJsonStr = null;
    let cardPreview = null;
    if (normalizedCard) {
      if (
        !Object.prototype.hasOwnProperty.call(normalizedCard, "body") &&
        !Object.prototype.hasOwnProperty.call(normalizedCard, "elements") &&
        !Object.prototype.hasOwnProperty.call(normalizedCard, "header")
      ) {
        throw new Error(
          "card 缺少 body / elements / header 字段，请传入合法的飞书卡片 JSON"
        );
      }
      if (
        Object.prototype.hasOwnProperty.call(normalizedCard, "body") &&
        !Object.prototype.hasOwnProperty.call(normalizedCard, "schema")
      ) {
        normalizedCard.schema = "2.0";
      }
      const title =
        normalizedCard.header &&
        normalizedCard.header.title &&
        typeof normalizedCard.header.title.content === "string" &&
        normalizedCard.header.title.content.trim();
      if (title) {
        cardPreview = `[卡片] ${title}`;
      }
      cardJsonStr = JSON.stringify(normalizedCard);
    }

    const format = cardJsonStr
      ? "card"
      : parseMessageFormat(requestedFormat) || "text";

    if (!cardJsonStr && !trimmedText) {
      throw new Error("消息内容是空的（请提供 text 或 card）");
    }

    const target = await this.resolveTarget(targetRaw);
    const sent = await this.backend.sendMessage(
      cfg,
      target,
      trimmedText,
      cardJsonStr,
      format
    );

    const sentNow = nowMs();
    const preview =
      cardPreview ||
      (trimmedText ? trimmedText.replace(/\s+/g, " ") : "[卡片]");

    if (target.kind === "chat") {
      this.store.touchChat(target.id, target.name);
      this.store.updateLastMessages([
        { chatId: target.id, preview, tsMs: sentNow },
      ]);
    } else {
      this.store.touchPerson(target.id, target.name, sent.chat_id);
      const cid = sent.chat_id || target.p2p_chat_id;
      if (cid) {
        this.store.updateLastMessages([{ chatId: cid, preview, tsMs: sentNow }]);
      }
    }

    this._emitChange("message_sent");
    return sent;
  }

  async recallMessage(messageId) {
    const cleanId = typeof messageId === "string" ? messageId.trim() : "";
    if (!cleanId) {
      throw new Error("message_id 不能为空");
    }
    if (!/^om_[A-Za-z0-9_-]+$/.test(cleanId)) {
      throw new Error(
        `无效的 message_id「${cleanId}」，应为 om_ 开头的飞书消息 ID`
      );
    }
    const cfg = this.config();
    const res = await this.backend.recallMessage(cfg, cleanId);
    this._emitChange("message_recalled");
    return res;
  }

  async listChatMembers(targetRaw) {
    const cfg = this.config();
    const target = await this.resolveTarget(targetRaw);
    if (target.kind !== "chat") {
      throw new Error(`「${target.name}」不是群聊，无法列出群成员`);
    }
    const members = await this.backend.listChatMembers(cfg, target.id);
    this.store.mergePeople(members);
    return { target, members };
  }

  touchCandidate(kind, id, name, p2pChatId) {
    if (kind === "chat") {
      this.store.touchChat(id, name);
    } else {
      this.store.touchPerson(id, name, p2pChatId);
    }
  }
}

module.exports = {
  HubService,
};
