"use strict";

const { personRef, chatRef } = require("./store");

function targetUri(kind, id) {
  return kind === "chat" ? chatRef(id) : personRef(id);
}

/**
 * Create MCP tool handlers matching plugin.json `tools` definitions.
 * Every handler returns a JSON-serializable object and throws clear Error messages on failure.
 */
function createToolHandlers(getService) {
  return {
    feishu_find_contact: async (params = {}) => {
      const service = getService();
      const query = typeof params.query === "string" ? params.query : "";
      const includeChats = params.include_chats !== false;
      const scope = includeChats ? "all" : "people";
      const rows = await service.searchHybrid(query, scope, 30);

      const items = rows.map((r) => ({
        kind: r.kind,
        id: r.id,
        name: r.name,
        uri: targetUri(r.kind, r.id),
        department: r.department,
        email: r.email,
        member_count: r.member_count,
        is_external: r.is_external,
        last_message_preview: r.last_message_preview,
        last_time: r.last_time_label,
      }));

      const summary =
        items.length === 0
          ? query.trim()
            ? `飞书里没有找到匹配「${query}」的联系人或群组。`
            : "本地缓存还没有联系人或群组，请先调用 feishu_sync_contacts 同步。"
          : items
              .map((it) => {
                const meta = [
                  it.kind === "chat" ? "群聊" : "私聊",
                  it.department,
                  it.member_count != null ? `${it.member_count}人` : null,
                  it.is_external ? "外部" : null,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return `- ${it.name}（${meta}） \`${it.uri}\``;
              })
              .join("\n");

      return { items, count: items.length, summary };
    },

    feishu_read_conversation: async (params = {}) => {
      const service = getService();
      const target = typeof params.target === "string" ? params.target : "";
      const limit =
        typeof params.limit === "number" && Number.isFinite(params.limit)
          ? Math.floor(params.limit)
          : undefined;
      const res = await service.readConversation(target, limit);
      const uri = targetUri(res.target.kind, res.target.id);
      return {
        target: res.target,
        uri,
        count: res.count,
        truncated: res.truncated,
        messages: Array.isArray(res.messages) ? res.messages : [],
        transcript: res.transcript,
      };
    },

    feishu_send_message: async (params = {}) => {
      const service = getService();
      const target = typeof params.target === "string" ? params.target : "";
      const text = typeof params.text === "string" ? params.text : undefined;
      const card = params.card;
      const format = typeof params.format === "string" ? params.format : undefined;
      const sent = await service.sendMessage(target, text, card, format);
      const uri = targetUri(sent.target.kind, sent.target.id);
      const label =
        sent.target.kind === "chat" ? `群「${sent.target.name}」` : sent.target.name;
      return {
        ok: true,
        target: sent.target,
        uri,
        format: sent.format,
        message_id: sent.message_id,
        chat_id: sent.chat_id || sent.target.id,
        summary: `已以本人身份发送给 ${label}（形式: ${sent.format}，message_id: ${sent.message_id || "unknown"}）。`,
      };
    },

    feishu_recall_message: async (params = {}) => {
      const service = getService();
      const messageId =
        typeof params.message_id === "string" ? params.message_id : "";
      const recalled = await service.recallMessage(messageId);
      return {
        ok: true,
        message_id: recalled.message_id,
        summary: `已撤回消息（message_id: ${recalled.message_id}）。`,
      };
    },

    feishu_list_chat_members: async (params = {}) => {
      const service = getService();
      const target = typeof params.target === "string" ? params.target : "";
      const { target: chat, members } = await service.listChatMembers(target);
      const list = members.map((m) => ({
        open_id: m.open_id,
        name: m.name,
        is_external: m.is_external,
        uri: personRef(m.open_id),
      }));
      return {
        chat: {
          id: chat.id,
          name: chat.name,
          uri: chatRef(chat.id),
        },
        count: list.length,
        members: list,
      };
    },

    feishu_auth_status: async () => {
      const service = getService();
      const status = await service.authStatus();
      const counts = service.store.counts();
      return {
        ...status,
        cached_people: counts.people,
        cached_chats: counts.chats,
      };
    },

    feishu_authorize: async (params = {}) => {
      const service = getService();
      const scopes = typeof params.scopes === "string" ? params.scopes : undefined;
      return service.startLogin(scopes);
    },

    feishu_sync_contacts: async (_params = {}, ctx) => {
      const service = getService();
      if (ctx && typeof ctx.sendProgress === "function") {
        await ctx
          .sendProgress({
            progress: 10,
            total: 100,
            message: "正在同步飞书最近联系人与群组...",
          })
          .catch(() => {});
      }
      const counts = await service.syncDirectory();
      if (ctx && typeof ctx.sendProgress === "function") {
        await ctx
          .sendProgress({
            progress: 100,
            total: 100,
            message: `同步完成：${counts.people} 位联系人 / ${counts.chats} 个群组`,
          })
          .catch(() => {});
      }
      return {
        ok: true,
        cached_people: counts.people,
        cached_chats: counts.chats,
        summary: `飞书连接正常，已按最近活跃顺序同步 ${counts.people} 位联系人与 ${counts.chats} 个群组。`,
      };
    },
  };
}

function registerMcpTools(utoolsApi, getService) {
  if (!utoolsApi || typeof utoolsApi.registerTool !== "function") {
    return;
  }
  const handlers = createToolHandlers(getService);
  for (const [name, handler] of Object.entries(handlers)) {
    utoolsApi.registerTool(name, handler);
  }
}

module.exports = {
  createToolHandlers,
  registerMcpTools,
};
