"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { matchScore } = require("../lib/pinyin");
const { loadConfig, saveConfig, localSettingsPath } = require("../lib/config");
const {
  DirectoryStore,
  conversationUri,
  parseRef,
  MAX_CACHED_PEOPLE,
  MAX_STORED_PREVIEW_CHARS,
} = require("../lib/store");
const { HubService } = require("../lib/service");
const { createToolHandlers, registerMcpTools } = require("../lib/tools");
const { LarkBackend, formatMessageItems } = require("../lib/feishu");

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "utools-lark-hub-test-"));
}

test("pinyin: matches Chinese names, initials, full pinyin, fuzzy syllables, English and email", () => {
  assert.ok(matchScore("lxm", "李小明", null, null, null) >= 80);
  assert.ok(matchScore("lixiaoming", "李小明", null, null, null) >= 70);
  assert.ok(matchScore("lixiao", "李小明", null, null, null) >= 70);
  assert.ok(matchScore("lx", "李小明", null, null, null) >= 80);
  assert.ok(matchScore("lxiaom", "李小明", null, null, null) >= 35);
  assert.ok(matchScore("xmdj", "项目对接群", null, null, null) >= 80);
  assert.ok(matchScore("alice", "张三", "Alice Zhang", null, null) >= 90);
  assert.ok(matchScore("zs@corp", "张三", null, "zs@corp.com", null) >= 80);
  assert.equal(matchScore("zzzz", "李小明", null, null, null), null);
});

test("store: parses canonical URIs, markdown mentions, labeled refs, and legacy refs", () => {
  assert.equal(
    conversationUri("ou_me", "ou_123"),
    "feishu://conversation/ou_me/ou_123"
  );
  assert.deepEqual(parseRef("feishu://conversation/ou_me/ou_123"), {
    kind: "person",
    id: "ou_123",
  });
  assert.deepEqual(parseRef("feishu://conversation/ou_me/oc_456"), {
    kind: "chat",
    id: "oc_456",
  });
  assert.deepEqual(parseRef("@[李小明](feishu://conversation/ou_me/ou_123)"), {
    kind: "person",
    id: "ou_123",
  });
  assert.deepEqual(parseRef("[李小明](feishu://conversation/ou_me/ou_123)"), {
    kind: "person",
    id: "ou_123",
  });
  assert.deepEqual(parseRef("[李小明](feishu:user/ou_123)"), {
    kind: "person",
    id: "ou_123",
  });
  assert.deepEqual(parseRef("[项目群](feishu:chat/oc_456)"), {
    kind: "chat",
    id: "oc_456",
  });
  assert.deepEqual(parseRef("项目群 (feishu://conversation/ou_me/oc_456)"), {
    kind: "chat",
    id: "oc_456",
  });
  assert.deepEqual(parseRef("feishu:user/ou_123"), {
    kind: "person",
    id: "ou_123",
  });
  assert.deepEqual(parseRef("feishu:chat/oc_456"), {
    kind: "chat",
    id: "oc_456",
  });
  assert.equal(parseRef("feishu:user/"), null);
});

test("store: ranks unified recent conversations, supports touch, pinyin, #group, and pruning", () => {
  const dir = makeTempDir();
  try {
    const store = new DirectoryStore(dir);
    store.setSelfOpenId("ou_me");
    store.applyRecentConversations([
      {
        type: "chat",
        record: {
          chat_id: "oc_g1",
          name: "项目对接群",
          description: "研发与产品日常沟通",
          member_count: 12,
          is_external: false,
          avatar_url: null,
          active_rank: 0,
          last_used_at: null,
          last_message_preview: null,
          last_message_at: null,
        },
      },
      {
        type: "person",
        record: {
          open_id: "ou_1",
          name: "李小明",
          en_name: null,
          email: null,
          department: "产品部",
          is_external: false,
          p2p_chat_id: "oc_p1",
          avatar_url: null,
          chat_recency_hint: true,
          active_rank: 1,
          last_used_at: null,
          last_message_preview: null,
          last_message_at: null,
        },
      },
      {
        type: "chat",
        record: {
          chat_id: "oc_g2",
          name: "产品评审群",
          description: null,
          member_count: 6,
          is_external: false,
          avatar_url: null,
          active_rank: 2,
          last_used_at: null,
          last_message_preview: null,
          last_message_at: null,
        },
      },
    ]);

    const recent = store.queryCandidates("", "all", 20);
    assert.equal(recent[0].name, "项目对接群");
    assert.equal(recent[1].name, "李小明");
    assert.equal(recent[2].name, "产品评审群");

    store.touchChat("oc_g2", null);
    const afterTouch = store.queryCandidates("", "all", 20);
    assert.equal(afterTouch[0].name, "产品评审群");

    const hits = store.queryCandidates("lxm", "all", 20);
    assert.equal(hits[0].name, "李小明");
    assert.equal(hits[0].conversation_uri, "feishu://conversation/ou_me/ou_1");

    const chatsOnly = store.queryCandidates("#xmdj", "all", 20);
    assert.equal(chatsOnly.length, 1);
    assert.equal(chatsOnly[0].name, "项目对接群");

    // Pruning test
    const many = [];
    for (let i = 0; i < MAX_CACHED_PEOPLE + 40; i += 1) {
      many.push({
        open_id: `ou_bulk_${i}`,
        name: `用户${i}`,
        en_name: null,
        email: null,
        department: null,
        is_external: false,
        p2p_chat_id: null,
        avatar_url: null,
        chat_recency_hint: i < 10,
        active_rank: i < 10 ? i : null,
        last_used_at: null,
        last_message_preview: "很长的日志".repeat(100),
        last_message_at: i < 10 ? 1_700_000_000_000 + i : null,
      });
    }
    store.mergePeople(many);
    assert.equal(store.counts().people, MAX_CACHED_PEOPLE);
    const kept = store.person("ou_bulk_9");
    assert.ok(kept);
    assert.ok(Array.from(kept.last_message_preview).length <= MAX_STORED_PREVIEW_CHARS + 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("config: separates syncable dbStorage preferences from machine-local settings", () => {
  const dir = makeTempDir();
  const mem = new Map();
  const fakeDbStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, v),
  };

  try {
    saveConfig(
      dir,
      {
        default_limit: 50,
        sync_mode: "realtime",
        exclude_muted: true,
        copy_format: "uri",
        enter_action: "copy",
        lark_cli_path: "/opt/homebrew/bin/lark-cli",
        lark_profile: "work",
      },
      fakeDbStorage
    );

    const loaded = loadConfig(dir, fakeDbStorage);
    assert.equal(loaded.default_limit, 50);
    assert.equal(loaded.sync_mode, "realtime");
    assert.equal(loaded.exclude_muted, true);
    assert.equal(loaded.copy_format, "uri");
    assert.equal(loaded.enter_action, "copy");
    assert.equal(loaded.lark_cli_path, "/opt/homebrew/bin/lark-cli");
    assert.equal(loaded.lark_profile, "work");

    // Local file should only persist local-only fields when dbStorage succeeded
    const localJson = JSON.parse(fs.readFileSync(localSettingsPath(dir), "utf8"));
    assert.equal(localJson.lark_cli_path, "/opt/homebrew/bin/lark-cli");
    assert.equal(localJson.lark_profile, "work");
    assert.equal(localJson.default_limit, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("plugin.json matches registered MCP tools and valid plugin structure", () => {
  const root = path.resolve(__dirname, "..");
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "plugin.json"), "utf8")
  );

  assert.equal(manifest.main, "index.html");
  assert.equal(manifest.logo, "logo.png");
  assert.equal(manifest.preload, "preload.js");
  assert.ok(fs.existsSync(path.join(root, manifest.main)));
  assert.ok(fs.existsSync(path.join(root, manifest.logo)));
  assert.ok(fs.existsSync(path.join(root, manifest.preload)));
  assert.ok(Array.isArray(manifest.features) && manifest.features.length >= 1);

  const registeredNames = [];
  const fakeUtools = {
    registerTool: (name, handler) => {
      assert.equal(typeof handler, "function");
      registeredNames.push(name);
    },
  };
  registerMcpTools(fakeUtools, () => {
    throw new Error("should not call during registration");
  });

  const declaredNames = Object.keys(manifest.tools).sort();
  assert.deepEqual(registeredNames.sort(), declaredNames);

  for (const [name, def] of Object.entries(manifest.tools)) {
    assert.equal(typeof def.description, "string", `${name} description`);
    assert.ok(def.description.length > 0, `${name} non-empty description`);
    assert.equal(typeof def.inputSchema, "object", `${name} inputSchema`);
    assert.notEqual(def.inputSchema, null, `${name} inputSchema non-null`);
    assert.equal(def.inputSchema.type, "object", `${name} inputSchema.type`);
  }
});

test("MCP tool handlers: copy reference roundtrip, read conversation, and send plain/card messages", async () => {
  const dir = makeTempDir();
  const sentCalls = [];
  const recalledIds = [];
  const mockBackend = {
    findLarkCli: () => "/mock/lark-cli",
    authStatus: async () => ({
      cli_installed: true,
      cli_path: "/mock/lark-cli",
      configured: true,
      authorized: true,
      user_name: "测试用户",
      user_open_id: "ou_self_001",
      missing_scopes: [],
      error: null,
    }),
    startLogin: async () => ({
      mode: "lark_cli_device_flow",
      verification_url: "https://open.feishu.cn/device?user_code=ABCD",
      user_code: "ABCD",
      device_code: null,
      qr_data_url: null,
      note: "请确认授权",
    }),
    listRecentConversations: async () => [
      {
        type: "person",
        record: {
          open_id: "ou_zs",
          name: "张三",
          en_name: null,
          email: "zs@example.com",
          department: "产品部",
          is_external: false,
          p2p_chat_id: "oc_p2p_zs",
          avatar_url: null,
          chat_recency_hint: true,
          active_rank: 0,
          last_used_at: null,
          last_message_preview: null,
          last_message_at: null,
        },
      },
      {
        type: "chat",
        record: {
          chat_id: "oc_grp_1",
          name: "项目对接群",
          description: "日常沟通",
          member_count: 10,
          is_external: false,
          avatar_url: null,
          active_rank: 1,
          last_used_at: null,
          last_message_preview: null,
          last_message_at: null,
        },
      },
    ],
    listChattedUsers: async () => [],
    fetchLatestMessage: async (_cfg, cid) => ({
      preview: cid === "oc_grp_1" ? "发布会准备好了" : "好的收到",
      tsMs: Date.now(),
    }),
    searchUsersOnline: async () => [],
    searchChatsOnline: async () => [],
    listChatMembers: async () => [
      {
        open_id: "ou_zs",
        name: "张三",
        en_name: null,
        email: null,
        department: null,
        is_external: false,
        p2p_chat_id: null,
        avatar_url: null,
        chat_recency_hint: false,
        active_rank: null,
        last_used_at: null,
        last_message_preview: null,
        last_message_at: null,
      },
    ],
    readConversation: async (_cfg, target) => ({
      target,
      count: 1,
      messages: [
        {
          message_id: "om_hist_1",
          sender: "张三",
          sender_id: "ou_zs",
          is_self: false,
          msg_type: "text",
          create_time: 1_700_000_000_000,
          time: "12-30 12:00",
          text: "下午三点评审",
          deleted: false,
        },
      ],
      transcript: "[12-30 12:00] 张三: 下午三点评审",
      truncated: false,
      resolved_chat_id: "oc_p2p_zs",
      last_message_preview: "下午三点评审",
      last_message_at: Date.now(),
    }),
    sendMessage: async (_cfg, target, text, cardJson, format) => {
      sentCalls.push({ target, text, cardJson, format });
      return {
        target,
        message_id: `om_${sentCalls.length}`,
        chat_id: target.kind === "chat" ? target.id : "oc_p2p_zs",
        format,
      };
    },
    recallMessage: async (_cfg, messageId) => {
      recalledIds.push(messageId);
      return { message_id: messageId };
    },
  };

  try {
    const svc = new HubService({
      dataDir: dir,
      tempDir: dir,
      backend: mockBackend,
    });
    const tools = createToolHandlers(() => svc);

    // 1. Auth & Sync
    const auth = await tools.feishu_auth_status();
    assert.equal(auth.authorized, true);
    assert.equal(auth.user_open_id, "ou_self_001");

    const synced = await tools.feishu_sync_contacts();
    assert.equal(synced.ok, true);
    assert.equal(synced.cached_people, 1);
    assert.equal(synced.cached_chats, 1);

    // 2. Copy reference from UI & pass straight into MCP tools
    const local = svc.localCandidates("zs", "all", 10);
    assert.equal(local.length, 1);
    const copiedRef = svc.formatReference(local[0], "markdown");
    assert.equal(copiedRef, "[张三](feishu:user/ou_zs)");

    const conv = await tools.feishu_read_conversation({ target: copiedRef, limit: 10 });
    assert.equal(conv.count, 1);
    assert.equal(conv.uri, "feishu:user/ou_zs");
    assert.equal(conv.messages.length, 1);
    assert.equal(conv.messages[0].message_id, "om_hist_1");

    // 3. Send plain text via copied markdown reference
    const sentText = await tools.feishu_send_message({
      target: copiedRef,
      text: "收到，三点准时参加",
    });
    assert.equal(sentText.ok, true);
    assert.equal(sentText.format, "text");
    assert.equal(sentText.message_id, "om_1");
    assert.equal(sentCalls[0].target.id, "ou_zs");
    assert.equal(sentCalls[0].text, "收到，三点准时参加");

    // 3b. Recall sent message & reject invalid message_id
    const recalled = await tools.feishu_recall_message({
      message_id: sentText.message_id,
    });
    assert.equal(recalled.ok, true);
    assert.equal(recalled.message_id, "om_1");
    assert.deepEqual(recalledIds, ["om_1"]);
    await assert.rejects(
      () => tools.feishu_recall_message({ message_id: "oc_not_a_msg" }),
      /无效的 message_id/
    );
    await assert.rejects(
      () => tools.feishu_recall_message({ message_id: "  " }),
      /不能为空/
    );

    // 4. Send Feishu Card JSON 2.0 to group (auto-adds schema: "2.0")
    const groupRef = "[项目对接群](feishu:chat/oc_grp_1)";
    const sentCard = await tools.feishu_send_message({
      target: groupRef,
      card: {
        header: { title: { tag: "plain_text", content: "今日进展" } },
        body: { elements: [{ tag: "markdown", content: "- 已完成 uTools 插件" }] },
      },
    });
    assert.equal(sentCard.ok, true);
    assert.equal(sentCard.format, "card");
    const parsedCard = JSON.parse(sentCalls[1].cardJson);
    assert.equal(parsedCard.schema, "2.0");

    // 5. Reject invalid card
    await assert.rejects(
      () => tools.feishu_send_message({ target: groupRef, card: { foo: "bar" } }),
      /缺少 body \/ elements \/ header/
    );

    // 6. List chat members
    const members = await tools.feishu_list_chat_members({ target: groupRef });
    assert.equal(members.count, 1);
    assert.equal(members.members[0].open_id, "ou_zs");

    // 7. Find contact tool
    const found = await tools.feishu_find_contact({ query: "xmdj" });
    assert.equal(found.count, 1);
    assert.equal(found.items[0].id, "oc_grp_1");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("feishu backend: recallMessage invokes lark-cli im messages delete --as user --yes and formatMessageItems exposes message_id", async () => {
  const calls = [];
  const backend = new LarkBackend();
  backend.runCli = async (_cfg, args) => {
    calls.push(args);
    return { ok: true };
  };

  const res = await backend.recallMessage({}, "om_abc123");
  assert.deepEqual(res, { message_id: "om_abc123" });
  assert.deepEqual(calls[0], [
    "im",
    "messages",
    "delete",
    "--message-id",
    "om_abc123",
    "--as",
    "user",
    "--yes",
    "--format",
    "json",
  ]);

  const formatted = formatMessageItems(
    [
      {
        message_id: "om_self_1",
        msg_type: "text",
        create_time: "1700000000000",
        sender: { id: "ou_me", sender_type: "user" },
        body: { content: JSON.stringify({ text: "发错了" }) },
        deleted: false,
      },
    ],
    new Map([["ou_other", "欧阳涛"]]),
    "ou_me"
  );
  assert.equal(formatted.length, 1);
  assert.equal(formatted[0].message_id, "om_self_1");
  assert.equal(formatted[0].sender, "我");
  assert.equal(formatted[0].is_self, true);
  assert.equal(formatted[0].text, "发错了");
  assert.equal(formatted[0].deleted, false);
});
