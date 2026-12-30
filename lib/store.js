"use strict";

const fs = require("node:fs");
const { statePath, writePrivateJson } = require("./config");
const { matchScore } = require("./pinyin");

const PERSON_PREFIX = "feishu:user/";
const CHAT_PREFIX = "feishu:chat/";
const CONVERSATION_URI_PREFIX = "feishu://conversation/";

const MAX_CACHED_PEOPLE = 1000;
const MAX_CACHED_CHATS = 800;
const MAX_STORED_PREVIEW_CHARS = 160;

function nowMs() {
  return Date.now();
}

function personRef(openId) {
  return `${PERSON_PREFIX}${openId}`;
}

function chatRef(chatId) {
  return `${CHAT_PREFIX}${chatId}`;
}

function conversationUri(selfOpenId, targetId) {
  const owner =
    typeof selfOpenId === "string" && selfOpenId.trim() ? selfOpenId.trim() : "me";
  return `${CONVERSATION_URI_PREFIX}${owner}/${targetId}`;
}

/**
 * Parse canonical references:
 * - `feishu://conversation/{self_open_id}/{ou_xxx|oc_xxx}`
 * - `feishu:user/{ou_xxx}` / `feishu:chat/{oc_xxx}`
 * - `[Name](feishu://conversation/...)` / `@[Name](feishu://...)`
 * - `Name (feishu://conversation/...)`
 */
function parseRef(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let candidate = trimmed;

  // Unwrap markdown link: @[Name](feishu://...) or [Name](feishu:...)
  if ((candidate.startsWith("[") || candidate.startsWith("@[")) && candidate.endsWith(")")) {
    const idx = candidate.indexOf("](");
    if (idx !== -1) {
      candidate = candidate.slice(idx + 2, -1).trim();
    }
  } else {
    // Unwrap labeled format: Name (feishu://conversation/...)
    const uriMatch = candidate.match(/\((feishu:\/\/conversation\/[^\s)]+|feishu:(?:user|chat)\/[^\s)]+)\)\s*$/);
    if (uriMatch) {
      candidate = uriMatch[1];
    }
  }

  if (candidate.startsWith(CONVERSATION_URI_PREFIX)) {
    const rest = candidate.slice(CONVERSATION_URI_PREFIX.length);
    const parts = rest.split("/");
    const target = (parts[1] || "").trim();
    if (target.startsWith("ou_")) {
      return { kind: "person", id: target };
    }
    if (target.startsWith("oc_")) {
      return { kind: "chat", id: target };
    }
    return null;
  }

  if (candidate.startsWith(PERSON_PREFIX)) {
    const id = candidate.slice(PERSON_PREFIX.length).trim();
    return id ? { kind: "person", id } : null;
  }

  if (candidate.startsWith(CHAT_PREFIX)) {
    const id = candidate.slice(CHAT_PREFIX.length).trim();
    return id ? { kind: "chat", id } : null;
  }

  return null;
}

function relativeAge(tsMs, now) {
  if (!tsMs || tsMs <= 0) return null;
  const delta = Math.max(0, now - tsMs);
  const min = 60_000;
  const hr = 60 * min;
  const day = 24 * hr;
  if (delta < min) return "刚刚";
  if (delta < hr) return `${Math.floor(delta / min)} 分钟前`;
  if (delta < day) return `${Math.floor(delta / hr)} 小时前`;
  if (delta < 7 * day) return `${Math.floor(delta / day)} 天前`;
  const d = new Date(tsMs);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mm}-${dd}`;
}

function formatShortTime(tsMs, now) {
  if (!tsMs || tsMs <= 0) return null;
  const dt = new Date(tsMs);
  const cur = new Date(now);
  if (Number.isNaN(dt.getTime())) return null;

  const sameYear = dt.getFullYear() === cur.getFullYear();
  const sameDay =
    sameYear && dt.getMonth() === cur.getMonth() && dt.getDate() === cur.getDate();

  if (sameDay) {
    return `${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}`;
  }

  const yesterday = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() - 1);
  if (
    dt.getFullYear() === yesterday.getFullYear() &&
    dt.getMonth() === yesterday.getMonth() &&
    dt.getDate() === yesterday.getDate()
  ) {
    return "昨天";
  }

  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  if (sameYear) {
    return `${mm}/${dd}`;
  }
  return `${String(dt.getFullYear()).slice(-2)}/${mm}/${dd}`;
}

function clampChars(str, maxChars) {
  if (typeof str !== "string") return str;
  const chars = Array.from(str);
  if (chars.length <= maxChars) return str;
  return `${chars.slice(0, maxChars).join("")}…`;
}

function sectionLabel(section) {
  if (section === "recent") return "最近联系";
  if (section === "people") return "联系人";
  if (section === "chats") return "群组";
  return "";
}

class DirectoryStore {
  constructor(dataDir) {
    this.file = statePath(dataDir);
    this.fileMtimeMs = null;
    this.state = {
      version: 1,
      self_open_id: null,
      people: [],
      chats: [],
      chats_updated_at: null,
      updated_at: 0,
    };
    this._loadInitial();
  }

  _loadInitial() {
    try {
      const stat = fs.statSync(this.file);
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (parsed && typeof parsed === "object") {
        this.state = {
          version: 1,
          self_open_id: parsed.self_open_id || null,
          people: Array.isArray(parsed.people) ? parsed.people : [],
          chats: Array.isArray(parsed.chats) ? parsed.chats : [],
          chats_updated_at: parsed.chats_updated_at || null,
          updated_at: parsed.updated_at || 0,
        };
        this.fileMtimeMs = stat.mtimeMs;
      }
    } catch {
      // Fresh store
    }
  }

  _reloadIfChanged() {
    try {
      const stat = fs.statSync(this.file);
      if (stat.mtimeMs !== this.fileMtimeMs) {
        const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
        if (parsed && typeof parsed === "object") {
          this.state = {
            version: 1,
            self_open_id: parsed.self_open_id || null,
            people: Array.isArray(parsed.people) ? parsed.people : [],
            chats: Array.isArray(parsed.chats) ? parsed.chats : [],
            chats_updated_at: parsed.chats_updated_at || null,
            updated_at: parsed.updated_at || 0,
          };
          this.fileMtimeMs = stat.mtimeMs;
        }
      }
    } catch {
      // Ignore missing file
    }
  }

  _prune() {
    for (const p of this.state.people) {
      if (p.last_message_preview) {
        p.last_message_preview = clampChars(p.last_message_preview, MAX_STORED_PREVIEW_CHARS);
      }
    }
    for (const c of this.state.chats) {
      if (c.last_message_preview) {
        c.last_message_preview = clampChars(c.last_message_preview, MAX_STORED_PREVIEW_CHARS);
      }
      if (c.description) {
        c.description = clampChars(c.description, MAX_STORED_PREVIEW_CHARS);
      }
    }

    if (this.state.people.length > MAX_CACHED_PEOPLE) {
      this.state.people.sort((a, b) => {
        const tsA = Math.max(a.last_message_at || 0, a.last_used_at || 0);
        const tsB = Math.max(b.last_message_at || 0, b.last_used_at || 0);
        if (tsB !== tsA) return tsB - tsA;
        const rankA = a.active_rank ?? Number.MAX_SAFE_INTEGER;
        const rankB = b.active_rank ?? Number.MAX_SAFE_INTEGER;
        if (rankA !== rankB) return rankA - rankB;
        return Number(Boolean(b.chat_recency_hint)) - Number(Boolean(a.chat_recency_hint));
      });
      this.state.people.length = MAX_CACHED_PEOPLE;
    }

    if (this.state.chats.length > MAX_CACHED_CHATS) {
      this.state.chats.sort((a, b) => {
        const tsA = Math.max(a.last_message_at || 0, a.last_used_at || 0);
        const tsB = Math.max(b.last_message_at || 0, b.last_used_at || 0);
        if (tsB !== tsA) return tsB - tsA;
        const rankA = a.active_rank ?? Number.MAX_SAFE_INTEGER;
        const rankB = b.active_rank ?? Number.MAX_SAFE_INTEGER;
        return rankA - rankB;
      });
      this.state.chats.length = MAX_CACHED_CHATS;
    }
  }

  _persist() {
    this._prune();
    this.state.version = 1;
    this.state.updated_at = nowMs();
    try {
      writePrivateJson(this.file, this.state);
      const stat = fs.statSync(this.file);
      this.fileMtimeMs = stat.mtimeMs;
    } catch {
      // Best-effort cache persistence
    }
  }

  selfOpenId() {
    this._reloadIfChanged();
    return this.state.self_open_id || null;
  }

  setSelfOpenId(openId) {
    const trimmed = typeof openId === "string" ? openId.trim() : "";
    if (!trimmed) return;
    if (this.state.self_open_id !== trimmed) {
      this.state.self_open_id = trimmed;
      this._persist();
    }
  }

  counts() {
    this._reloadIfChanged();
    return {
      people: this.state.people.length,
      chats: this.state.chats.length,
    };
  }

  person(openId) {
    this._reloadIfChanged();
    const found = this.state.people.find((p) => p.open_id === openId);
    return found ? { ...found } : null;
  }

  chat(chatId) {
    this._reloadIfChanged();
    const found = this.state.chats.find((c) => c.chat_id === chatId);
    return found ? { ...found } : null;
  }

  allPeople() {
    this._reloadIfChanged();
    return this.state.people.map((p) => ({ ...p }));
  }

  chatsFresh(ttlMs) {
    this._reloadIfChanged();
    const updated = this.state.chats_updated_at;
    return typeof updated === "number" && nowMs() - updated < ttlMs;
  }

  applyRecentConversations(incoming) {
    for (const p of this.state.people) {
      p.active_rank = null;
    }
    for (const c of this.state.chats) {
      c.active_rank = null;
    }

    const existingChatMeta = new Map();
    for (const c of this.state.chats) {
      existingChatMeta.set(c.chat_id, {
        last_used_at: c.last_used_at ?? null,
        member_count: c.member_count ?? null,
        avatar_url: c.avatar_url ?? null,
        description: c.description ?? null,
        last_message_preview: c.last_message_preview ?? null,
        last_message_at: c.last_message_at ?? null,
      });
    }

    const incomingChats = [];

    for (const item of incoming) {
      if (item.type === "person") {
        const p = item.record;
        if (!p || !p.open_id) continue;
        const existing = this.state.people.find((x) => x.open_id === p.open_id);
        if (existing) {
          if (p.name) existing.name = p.name;
          if (p.is_external) existing.is_external = true;
          if (p.p2p_chat_id) existing.p2p_chat_id = p.p2p_chat_id;
          if (p.avatar_url) existing.avatar_url = p.avatar_url;
          existing.chat_recency_hint = true;
          existing.active_rank = p.active_rank ?? null;
        } else {
          this.state.people.push({ ...p });
        }
      } else if (item.type === "chat") {
        const c = { ...item.record };
        if (!c || !c.chat_id || !c.name) continue;
        const prev = existingChatMeta.get(c.chat_id);
        if (prev) {
          if (c.last_used_at == null) c.last_used_at = prev.last_used_at;
          if (c.member_count == null) c.member_count = prev.member_count;
          if (!c.avatar_url) c.avatar_url = prev.avatar_url;
          if (!c.description) c.description = prev.description;
          if (!c.last_message_preview) c.last_message_preview = prev.last_message_preview;
          if (c.last_message_at == null) c.last_message_at = prev.last_message_at;
        }
        incomingChats.push(c);
      }
    }

    if (incomingChats.length > 0) {
      const seen = new Set(incomingChats.map((c) => c.chat_id));
      for (const old of this.state.chats) {
        if (!seen.has(old.chat_id)) {
          incomingChats.push(old);
        }
      }
      this.state.chats = incomingChats;
    }

    this.state.chats_updated_at = nowMs();
    this._persist();
  }

  applyLiveTopConversations(incoming) {
    if (!incoming || incoming.length === 0) return;
    const shift = incoming.length;
    for (const p of this.state.people) {
      if (typeof p.active_rank === "number") {
        p.active_rank += shift;
      }
    }
    for (const c of this.state.chats) {
      if (typeof c.active_rank === "number") {
        c.active_rank += shift;
      }
    }

    for (const item of incoming) {
      if (item.type === "person") {
        const p = item.record;
        if (!p || !p.open_id) continue;
        const existing = this.state.people.find((x) => x.open_id === p.open_id);
        if (existing) {
          if (p.name) existing.name = p.name;
          if (p.is_external) existing.is_external = true;
          if (p.p2p_chat_id) existing.p2p_chat_id = p.p2p_chat_id;
          if (p.avatar_url) existing.avatar_url = p.avatar_url;
          existing.chat_recency_hint = true;
          existing.active_rank = p.active_rank ?? null;
        } else {
          this.state.people.push({ ...p });
        }
      } else if (item.type === "chat") {
        const c = item.record;
        if (!c || !c.chat_id || !c.name) continue;
        const existing = this.state.chats.find((x) => x.chat_id === c.chat_id);
        if (existing) {
          existing.name = c.name;
          if (c.description) existing.description = c.description;
          if (c.member_count != null) existing.member_count = c.member_count;
          if (c.avatar_url) existing.avatar_url = c.avatar_url;
          if (c.is_external) existing.is_external = true;
          existing.active_rank = c.active_rank ?? null;
        } else {
          this.state.chats.push({ ...c });
        }
      }
    }

    this._persist();
  }

  mergePeople(incoming) {
    if (!incoming || incoming.length === 0) return 0;
    let changed = 0;
    for (const item of incoming) {
      if (!item || !item.open_id) continue;
      const existing = this.state.people.find((p) => p.open_id === item.open_id);
      if (existing) {
        if (item.name && existing.name !== item.name) {
          existing.name = item.name;
          changed += 1;
        }
        if (item.en_name && !existing.en_name) {
          existing.en_name = item.en_name;
          changed += 1;
        }
        if (item.email && !existing.email) {
          existing.email = item.email;
          changed += 1;
        }
        if (item.department && existing.department !== item.department) {
          existing.department = item.department;
          changed += 1;
        }
        if (item.is_external && !existing.is_external) {
          existing.is_external = true;
          changed += 1;
        }
        if (item.p2p_chat_id && existing.p2p_chat_id !== item.p2p_chat_id) {
          existing.p2p_chat_id = item.p2p_chat_id;
          changed += 1;
        }
        if (item.avatar_url && existing.avatar_url !== item.avatar_url) {
          existing.avatar_url = item.avatar_url;
          changed += 1;
        }
        if (item.chat_recency_hint && !existing.chat_recency_hint) {
          existing.chat_recency_hint = true;
          changed += 1;
        }
      } else {
        this.state.people.push({ ...item });
        changed += 1;
      }
    }
    if (changed > 0) {
      this._persist();
    }
    return changed;
  }

  applyChats(incoming) {
    const prevMap = new Map();
    for (const c of this.state.chats) {
      prevMap.set(c.chat_id, {
        last_used_at: c.last_used_at ?? null,
        last_message_preview: c.last_message_preview ?? null,
        last_message_at: c.last_message_at ?? null,
      });
    }
    this.state.chats = (incoming || [])
      .filter((c) => c && c.chat_id && c.name)
      .map((c, idx) => {
        const copy = { ...c };
        const prev = prevMap.get(c.chat_id);
        if (prev) {
          if (copy.last_used_at == null) copy.last_used_at = prev.last_used_at;
          if (!copy.last_message_preview) copy.last_message_preview = prev.last_message_preview;
          if (copy.last_message_at == null) copy.last_message_at = prev.last_message_at;
        }
        if (copy.active_rank == null) {
          copy.active_rank = idx;
        }
        return copy;
      });
    this.state.chats_updated_at = nowMs();
    this._persist();
  }

  mergeChats(incoming) {
    if (!incoming || incoming.length === 0) return;
    let changed = false;
    for (const chat of incoming) {
      if (!chat || !chat.chat_id || !chat.name) continue;
      const existing = this.state.chats.find((c) => c.chat_id === chat.chat_id);
      if (existing) {
        if (existing.name !== chat.name) {
          existing.name = chat.name;
          changed = true;
        }
        if (chat.description && existing.description !== chat.description) {
          existing.description = chat.description;
          changed = true;
        }
        if (chat.member_count != null && existing.member_count !== chat.member_count) {
          existing.member_count = chat.member_count;
          changed = true;
        }
        if (chat.avatar_url && existing.avatar_url !== chat.avatar_url) {
          existing.avatar_url = chat.avatar_url;
          changed = true;
        }
        if (chat.is_external && !existing.is_external) {
          existing.is_external = true;
          changed = true;
        }
      } else {
        this.state.chats.push({ ...chat });
        changed = true;
      }
    }
    if (changed) {
      this._persist();
    }
  }

  topRecentChatIds(limit) {
    const ranked = [];
    for (const c of this.state.chats) {
      if (c.last_used_at) {
        ranked.push({
          tier: 0,
          ts: c.last_used_at,
          rank: c.active_rank ?? Number.MAX_SAFE_INTEGER,
          cid: c.chat_id,
        });
      } else if (typeof c.active_rank === "number") {
        ranked.push({ tier: 1, ts: 0, rank: c.active_rank, cid: c.chat_id });
      }
    }
    for (const p of this.state.people) {
      if (!p.p2p_chat_id) continue;
      if (p.last_used_at) {
        ranked.push({
          tier: 0,
          ts: p.last_used_at,
          rank: p.active_rank ?? Number.MAX_SAFE_INTEGER,
          cid: p.p2p_chat_id,
        });
      } else if (typeof p.active_rank === "number") {
        ranked.push({ tier: 1, ts: 0, rank: p.active_rank, cid: p.p2p_chat_id });
      }
    }
    ranked.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (b.ts !== a.ts) return b.ts - a.ts;
      return a.rank - b.rank;
    });

    const seen = new Set();
    const out = [];
    for (const item of ranked) {
      if (!seen.has(item.cid)) {
        seen.add(item.cid);
        out.push(item.cid);
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  updateLastMessages(updates) {
    if (!updates || updates.length === 0) return;
    let changed = false;
    for (const { chatId, preview, tsMs } of updates) {
      const clean = typeof preview === "string" ? preview.trim() : "";
      const tsOpt = tsMs > 0 ? tsMs : null;

      const chat = this.state.chats.find((c) => c.chat_id === chatId);
      if (chat) {
        const nextPreview = clean || null;
        if (chat.last_message_preview !== nextPreview || chat.last_message_at !== tsOpt) {
          chat.last_message_preview = nextPreview;
          chat.last_message_at = tsOpt;
          changed = true;
        }
      }

      const person = this.state.people.find((p) => p.p2p_chat_id === chatId);
      if (person) {
        const nextPreview = clean || null;
        if (person.last_message_preview !== nextPreview || person.last_message_at !== tsOpt) {
          person.last_message_preview = nextPreview;
          person.last_message_at = tsOpt;
          changed = true;
        }
      }
    }
    if (changed) {
      this._persist();
    }
  }

  touchPerson(openId, name, p2pChatId) {
    const now = nowMs();
    const existing = this.state.people.find((p) => p.open_id === openId);
    if (existing) {
      if (name) existing.name = name;
      if (p2pChatId) existing.p2p_chat_id = p2pChatId;
      existing.last_used_at = now;
    } else {
      this.state.people.push({
        open_id: openId,
        name: name || openId,
        en_name: null,
        email: null,
        department: null,
        is_external: false,
        p2p_chat_id: p2pChatId || null,
        avatar_url: null,
        chat_recency_hint: true,
        active_rank: null,
        last_used_at: now,
        last_message_preview: null,
        last_message_at: null,
      });
    }
    this._persist();
  }

  touchChat(chatId, name) {
    const now = nowMs();
    const existing = this.state.chats.find((c) => c.chat_id === chatId);
    if (existing) {
      if (name) existing.name = name;
      existing.last_used_at = now;
    } else {
      this.state.chats.unshift({
        chat_id: chatId,
        name: name || chatId,
        description: null,
        member_count: null,
        is_external: false,
        avatar_url: null,
        active_rank: null,
        last_used_at: now,
        last_message_preview: null,
        last_message_at: null,
      });
    }
    this._persist();
  }

  queryCandidates(rawQuery, scope = "all", limit = 30) {
    this._reloadIfChanged();
    const now = nowMs();
    const selfOid = this.state.self_open_id;
    const trimmed = typeof rawQuery === "string" ? rawQuery.trim() : "";

    let effectiveScope = scope;
    let text = trimmed.toLowerCase();
    if (trimmed.startsWith("#")) {
      effectiveScope = "chats";
      text = trimmed.slice(1).trim().toLowerCase();
    }

    const personToRow = (p, section, score) => {
      const age = relativeAge(p.last_used_at, now);
      let rightMeta = null;
      const isRecent = Boolean(p.chat_recency_hint || p.active_rank != null);
      if (age) {
        rightMeta = p.is_external ? `外部 · ${age}` : age;
      } else if (isRecent) {
        rightMeta = p.is_external ? "外部 · 近期联系" : "近期联系";
      } else if (p.is_external) {
        rightMeta = "外部";
      }
      return {
        kind: "person",
        id: p.open_id,
        name: p.name,
        en_name: p.en_name || null,
        ref_uri: personRef(p.open_id),
        conversation_uri: conversationUri(selfOid, p.open_id),
        section,
        section_label: sectionLabel(section),
        is_external: Boolean(p.is_external),
        department: p.department || null,
        email: p.email || null,
        chat_description: null,
        member_count: null,
        avatar_url: p.avatar_url || null,
        right_meta: rightMeta,
        p2p_chat_id: p.p2p_chat_id || null,
        last_message_preview: p.last_message_preview || null,
        last_message_at: p.last_message_at || null,
        last_time_label: formatShortTime(p.last_message_at, now),
        score,
      };
    };

    const chatToRow = (c, section, score) => {
      const parts = [];
      if (c.is_external) parts.push("外部群");
      if (c.member_count != null) parts.push(`${c.member_count} 人`);
      const age = relativeAge(c.last_used_at, now);
      if (age) {
        parts.push(age);
      } else if (c.active_rank != null && parts.length === 0) {
        parts.push("近期活跃");
      }
      return {
        kind: "chat",
        id: c.chat_id,
        name: c.name,
        en_name: null,
        ref_uri: chatRef(c.chat_id),
        conversation_uri: conversationUri(selfOid, c.chat_id),
        section,
        section_label: sectionLabel(section),
        is_external: Boolean(c.is_external),
        department: null,
        email: null,
        chat_description: c.description || null,
        member_count: c.member_count ?? null,
        avatar_url: c.avatar_url || null,
        right_meta: parts.length > 0 ? parts.join(" · ") : null,
        p2p_chat_id: null,
        last_message_preview: c.last_message_preview || null,
        last_message_at: c.last_message_at || null,
        last_time_label: formatShortTime(c.last_message_at, now),
        score,
      };
    };

    if (!text) {
      const recentItems = [];
      const otherPeople = [];
      const otherChats = [];

      if (effectiveScope !== "chats") {
        this.state.people.forEach((p, idx) => {
          const effTs = Math.max(p.last_message_at || 0, p.last_used_at || 0);
          if (typeof p.active_rank === "number") {
            recentItems.push({
              tier: 0,
              ts: effTs,
              rank: p.active_rank,
              idx,
              row: personToRow(p, "recent", 120),
            });
          } else if (effTs > 0) {
            recentItems.push({
              tier: 1,
              ts: effTs,
              rank: Number.MAX_SAFE_INTEGER,
              idx,
              row: personToRow(p, "recent", 100),
            });
          } else if (p.chat_recency_hint) {
            recentItems.push({
              tier: 2,
              ts: 0,
              rank: idx,
              idx,
              row: personToRow(p, "recent", 80),
            });
          } else {
            otherPeople.push(personToRow(p, "people", 50));
          }
        });
      }

      if (effectiveScope !== "people") {
        this.state.chats.forEach((c, idx) => {
          const effTs = Math.max(c.last_message_at || 0, c.last_used_at || 0);
          if (typeof c.active_rank === "number") {
            recentItems.push({
              tier: 0,
              ts: effTs,
              rank: c.active_rank,
              idx,
              row: chatToRow(c, "recent", 120),
            });
          } else if (effTs > 0) {
            recentItems.push({
              tier: 1,
              ts: effTs,
              rank: Number.MAX_SAFE_INTEGER,
              idx,
              row: chatToRow(c, "recent", 100),
            });
          } else {
            otherChats.push(chatToRow(c, "chats", 50));
          }
        });
      }

      recentItems.sort((a, b) => {
        if (a.tier !== b.tier) return a.tier - b.tier;
        if (b.ts !== a.ts) return b.ts - a.ts;
        if (a.rank !== b.rank) return a.rank - b.rank;
        return a.idx - b.idx;
      });

      const rows = recentItems.slice(0, limit).map((x) => x.row);
      for (const p of otherPeople) {
        if (rows.length >= limit) break;
        rows.push(p);
      }
      for (const c of otherChats) {
        if (rows.length >= limit) break;
        rows.push(c);
      }
      return rows;
    }

    const rows = [];
    if (effectiveScope !== "chats") {
      const hits = [];
      for (const p of this.state.people) {
        const s = matchScore(text, p.name, p.en_name, p.email, p.department);
        if (s == null) continue;
        const boost = p.last_used_at
          ? 6
          : p.active_rank != null
            ? 4
            : p.chat_recency_hint
              ? 3
              : 0;
        hits.push({ record: p, score: s + boost });
      }
      hits.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const luDiff = (b.record.last_used_at || 0) - (a.record.last_used_at || 0);
        if (luDiff !== 0) return luDiff;
        return (
          (a.record.active_rank ?? Number.MAX_SAFE_INTEGER) -
          (b.record.active_rank ?? Number.MAX_SAFE_INTEGER)
        );
      });
      for (const h of hits.slice(0, 18)) {
        rows.push(personToRow(h.record, "people", h.score));
      }
    }

    if (effectiveScope !== "people") {
      const hits = [];
      for (const c of this.state.chats) {
        const s = matchScore(text, c.name, null, null, null);
        if (s == null) continue;
        const boost = c.last_used_at ? 6 : c.active_rank != null ? 4 : 0;
        hits.push({ record: c, score: s + boost });
      }
      hits.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const luDiff = (b.record.last_used_at || 0) - (a.record.last_used_at || 0);
        if (luDiff !== 0) return luDiff;
        return (
          (a.record.active_rank ?? Number.MAX_SAFE_INTEGER) -
          (b.record.active_rank ?? Number.MAX_SAFE_INTEGER)
        );
      });
      for (const h of hits.slice(0, 12)) {
        rows.push(chatToRow(h.record, "chats", h.score));
      }
    }

    return rows.slice(0, limit);
  }
}

module.exports = {
  PERSON_PREFIX,
  CHAT_PREFIX,
  CONVERSATION_URI_PREFIX,
  MAX_CACHED_PEOPLE,
  MAX_CACHED_CHATS,
  MAX_STORED_PREVIEW_CHARS,
  nowMs,
  personRef,
  chatRef,
  conversationUri,
  parseRef,
  relativeAge,
  formatShortTime,
  sectionLabel,
  DirectoryStore,
};
