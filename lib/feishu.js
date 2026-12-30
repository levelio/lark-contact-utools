"use strict";

const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REQUIRED_CLI_SCOPES = [
  "contact:user:search",
  "im:message",
  "im:message:readonly",
  "im:message.send_as_user",
  "im:message:recall",
];

function isFileSafe(p) {
  if (!p) return false;
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function listNvmBinDirs(homeDir) {
  const nvmDir = path.join(homeDir, ".nvm", "versions", "node");
  try {
    const entries = fs.readdirSync(nvmDir, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((name) => path.join(nvmDir, name, "bin"));
  } catch {
    return [];
  }
}

function findLarkCli(customPath) {
  if (typeof customPath === "string" && customPath.trim()) {
    const p = customPath.trim();
    if (isFileSafe(p)) return p;
  }

  const isWin = process.platform === "win32";
  const names = isWin ? ["lark-cli.exe", "lark-cli.cmd"] : ["lark-cli"];

  const searchDirs = [];
  if (process.env.PATH) {
    searchDirs.push(...process.env.PATH.split(path.delimiter).filter(Boolean));
  }

  const home = os.homedir();
  if (isWin) {
    if (process.env.APPDATA) {
      searchDirs.push(path.join(process.env.APPDATA, "npm"));
    }
    if (home) {
      searchDirs.push(path.join(home, "AppData", "Roaming", "npm"));
      searchDirs.push(path.join(home, ".volta", "bin"));
    }
  } else {
    searchDirs.push("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin");
    if (home) {
      searchDirs.push(
        path.join(home, ".local", "bin"),
        path.join(home, ".npm-global", "bin"),
        path.join(home, ".volta", "bin"),
        path.join(home, ".fnm", "current", "bin"),
        ...listNvmBinDirs(home)
      );
    }
  }

  const seen = new Set();
  for (const dir of searchDirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isFileSafe(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

function buildChildEnv(binPath) {
  const env = { ...process.env };
  const binDir = path.dirname(binPath);
  const current = env.PATH ? env.PATH.split(path.delimiter).filter(Boolean) : [];
  const extras =
    process.platform === "win32"
      ? [binDir]
      : [binDir, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
  const merged = [];
  for (const dir of [...extras, ...current]) {
    if (dir && !merged.includes(dir)) {
      merged.push(dir);
    }
  }
  env.PATH = merged.join(path.delimiter);
  return env;
}

function extractAvatarUrl(v) {
  if (!v || typeof v !== "object") return null;
  const av = v.avatar;
  let candidate = null;
  if (typeof av === "string") {
    candidate = av;
  } else if (av && typeof av === "object") {
    candidate = av.avatar_72 || av.avatar_240 || av.avatar_origin || null;
  }
  if (!candidate && typeof v.avatar_url === "string") {
    candidate = v.avatar_url;
  }
  if (typeof candidate === "string") {
    const trimmed = candidate.trim();
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      return trimmed;
    }
  }
  return null;
}

function parseCliUsers(v) {
  const arr = (v && v.data && Array.isArray(v.data.users) && v.data.users) ||
    (v && Array.isArray(v.users) && v.users);
  if (!arr) return [];
  const out = [];
  for (const u of arr) {
    if (!u || typeof u.open_id !== "string" || !u.open_id) continue;
    const name = u.localized_name || u.name || u.en_name || u.open_id;
    const enName = typeof u.en_name === "string" && u.en_name ? u.en_name : null;
    const emailRaw = u.enterprise_email || u.email;
    const email = typeof emailRaw === "string" && emailRaw ? emailRaw : null;
    const deptRaw = u.department || u.department_name;
    const department = typeof deptRaw === "string" && deptRaw ? deptRaw : null;
    const isExternal = Boolean(u.is_external || u.is_cross_tenant || u.external);
    const p2pChatId =
      typeof u.p2p_chat_id === "string" && u.p2p_chat_id ? u.p2p_chat_id : null;
    const chatRecencyHint = Boolean(
      u.has_chatted ||
        (u.chat_recency_hint != null &&
          u.chat_recency_hint !== false &&
          u.chat_recency_hint !== "")
    );
    out.push({
      open_id: u.open_id,
      name: String(name),
      en_name: enName,
      email,
      department,
      is_external: isExternal,
      p2p_chat_id: p2pChatId,
      avatar_url: extractAvatarUrl(u),
      chat_recency_hint: chatRecencyHint,
      active_rank: null,
      last_used_at: null,
      last_message_preview: null,
      last_message_at: null,
    });
  }
  return out;
}

function parseSearchV1Users(v) {
  const arr = (v && v.data && Array.isArray(v.data.users) && v.data.users) ||
    (v && Array.isArray(v.users) && v.users);
  if (!arr) return [];
  const out = [];
  for (const u of arr) {
    if (!u || typeof u.open_id !== "string" || !u.open_id) continue;
    const name = u.name || u.en_name || u.open_id;
    out.push({
      open_id: u.open_id,
      name: String(name),
      en_name: typeof u.en_name === "string" && u.en_name ? u.en_name : null,
      email: null,
      department: null,
      is_external: false,
      p2p_chat_id: null,
      avatar_url: extractAvatarUrl(u),
      chat_recency_hint: false,
      active_rank: null,
      last_used_at: null,
      last_message_preview: null,
      last_message_at: null,
    });
  }
  return out;
}

function parseChats(v) {
  const arr =
    (v && v.data && Array.isArray(v.data.chats) && v.data.chats) ||
    (v && v.data && Array.isArray(v.data.items) && v.data.items) ||
    (v && Array.isArray(v.chats) && v.chats);
  if (!arr) return [];
  const out = [];
  for (const c of arr) {
    if (!c || typeof c.chat_id !== "string" || !c.chat_id) continue;
    if (typeof c.name !== "string" || !c.name) continue;
    const description =
      typeof c.description === "string" && c.description.trim()
        ? c.description.trim()
        : null;
    const memberCount =
      typeof c.member_count === "number" && Number.isFinite(c.member_count)
        ? Math.floor(c.member_count)
        : null;
    out.push({
      chat_id: c.chat_id,
      name: c.name,
      description,
      member_count: memberCount,
      is_external: Boolean(c.external || c.is_external),
      avatar_url: extractAvatarUrl(c),
      active_rank: null,
      last_used_at: null,
      last_message_preview: null,
      last_message_at: null,
    });
  }
  return out;
}

function messageSortTs(msg) {
  if (!msg || typeof msg !== "object") return 0;
  const raw = msg.create_time;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw > 1_000_000_000_000 ? raw : raw * 1000;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n)) {
        return n > 1_000_000_000_000 ? n : n * 1000;
      }
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) return parsed;
    const normalized = Date.parse(trimmed.replace(" ", "T"));
    if (!Number.isNaN(normalized)) return normalized;
  }
  return 0;
}

function extractMessageText(msg) {
  const msgType = (msg && (msg.msg_type || msg.type)) || "unknown";
  const rawContent =
    (msg && msg.body && typeof msg.body.content === "string" && msg.body.content) ||
    (msg && typeof msg.content === "string" && msg.content) ||
    "";

  let parsed = null;
  if (rawContent) {
    try {
      parsed = JSON.parse(rawContent);
    } catch {
      parsed = null;
    }
  }

  let text;
  switch (msgType) {
    case "text":
      text =
        parsed && typeof parsed.text === "string" ? parsed.text : rawContent;
      break;
    case "post":
      if (parsed && typeof parsed === "object") {
        const rows = [];
        if (typeof parsed.title === "string" && parsed.title) {
          rows.push(parsed.title);
        }
        if (Array.isArray(parsed.content)) {
          for (const block of parsed.content) {
            if (!Array.isArray(block)) continue;
            const line = block
              .map((el) => {
                if (!el || typeof el !== "object") return "";
                if (typeof el.text === "string") return el.text;
                if (typeof el.href === "string") return el.href;
                if (typeof el.user_name === "string") return `@${el.user_name}`;
                return "";
              })
              .join("");
            if (line) rows.push(line);
          }
        }
        text = `[富文本] ${rows.join("\n")}`;
      } else {
        text = `[富文本] ${rawContent}`;
      }
      break;
    case "image":
      text = "[图片]";
      break;
    case "file": {
      const fname =
        parsed && typeof parsed.file_name === "string" ? parsed.file_name : "";
      text = `[文件] ${fname}`.trim();
      break;
    }
    case "audio":
      text = "[语音]";
      break;
    case "media":
      text = "[视频]";
      break;
    case "sticker":
      text = "[表情]";
      break;
    case "interactive":
      text = "[卡片]";
      break;
    case "merge_forward":
      text = "[合并转发]";
      break;
    default:
      if (rawContent && !rawContent.startsWith("{")) {
        text = rawContent;
      } else {
        text = `[${msgType}]`;
      }
      break;
  }

  if (msg && Array.isArray(msg.mentions)) {
    for (const m of msg.mentions) {
      if (m && typeof m.key === "string" && m.key) {
        const label = m.name || m.id || "某人";
        text = text.split(m.key).join(`@${label}`);
      }
    }
  }

  return text;
}

function formatMessagePreview(msg) {
  const msgType = (msg && (msg.msg_type || msg.type)) || "unknown";
  if (msgType === "system") return "[系统消息]";
  const collapsed = extractMessageText(msg).replace(/\s+/g, " ").trim();
  if (!collapsed) {
    switch (msgType) {
      case "image":
        return "[图片]";
      case "interactive":
        return "[卡片]";
      case "file":
        return "[文件]";
      case "audio":
        return "[语音]";
      case "media":
        return "[视频]";
      case "sticker":
        return "[表情]";
      case "merge_forward":
        return "[合并转发]";
      default:
        return "[消息]";
    }
  }
  if (collapsed.startsWith("![Image](") && collapsed.endsWith(")")) {
    return "[图片]";
  }
  if (
    (collapsed.startsWith("http://") || collapsed.startsWith("https://")) &&
    !collapsed.includes(" ")
  ) {
    return "[链接]";
  }
  return collapsed;
}

function formatTs(ms) {
  if (!ms || ms <= 0) return "--";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "--";
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}

function resolveMessageSender(msg, knownNames, selfOpenId) {
  const sender = (msg && msg.sender) || {};
  const senderId = sender.id || sender.open_id || null;
  const senderType = sender.sender_type || null;
  const senderName = sender.name || null;
  const isSelf = Boolean(senderId && selfOpenId && senderId === selfOpenId);

  let from;
  if (isSelf) {
    from = "我";
  } else if (senderType === "app") {
    from = senderName || "机器人";
  } else if (senderName) {
    from = senderName;
  } else if (senderId) {
    from = knownNames.get(senderId) || senderId.slice(0, 10);
  } else {
    from = "未知";
  }

  return { from, senderId, isSelf };
}

function formatMessageItems(items, knownNames, selfOpenId) {
  return items.map((msg) => {
    const { from, senderId, isSelf } = resolveMessageSender(
      msg,
      knownNames,
      selfOpenId
    );
    const tsMs = messageSortTs(msg);
    return {
      message_id:
        msg && typeof msg.message_id === "string" && msg.message_id
          ? msg.message_id
          : null,
      sender: from,
      sender_id: senderId,
      is_self: isSelf,
      msg_type: (msg && (msg.msg_type || msg.type)) || "unknown",
      create_time: tsMs || null,
      time: formatTs(tsMs),
      text: extractMessageText(msg),
      deleted: Boolean(msg && msg.deleted),
    };
  });
}

function renderMessages(items, knownNames, selfOpenId) {
  const lines = [];
  for (const msg of items) {
    const { from } = resolveMessageSender(msg, knownNames, selfOpenId);
    const ts = formatTs(messageSortTs(msg));
    const text = extractMessageText(msg).replace(/\n/g, "\n    ");
    lines.push(`[${ts}] ${from}: ${text}`);
  }
  return lines.join("\n");
}

function buildCardContent(text) {
  return JSON.stringify({
    schema: "2.0",
    body: {
      elements: [{ tag: "markdown", content: text }],
    },
  });
}

class LarkBackend {
  constructor(options = {}) {
    this.tempDir = options.tempDir || os.tmpdir();
    this.openExternal = options.openExternal || null;
  }

  findLarkCli(customPath) {
    return findLarkCli(customPath);
  }

  runCliRaw(cfg, args, timeoutMs = 30_000) {
    const bin = findLarkCli(cfg && cfg.lark_cli_path);
    if (!bin) {
      return Promise.reject(
        new Error("未找到 lark-cli，请先安装：npm install -g @larksuite/cli")
      );
    }

    const fullArgs = [];
    if (cfg && typeof cfg.lark_profile === "string" && cfg.lark_profile.trim()) {
      fullArgs.push("--profile", cfg.lark_profile.trim());
    }
    fullArgs.push(...args);

    let command = bin;
    let execArgs = fullArgs;
    if (process.platform === "win32") {
      const ext = path.extname(bin).toLowerCase();
      if (ext === ".cmd" || ext === ".bat") {
        command = "cmd.exe";
        execArgs = ["/C", bin, ...fullArgs];
      }
    }

    return new Promise((resolve, reject) => {
      execFile(
        command,
        execArgs,
        {
          env: buildChildEnv(bin),
          timeout: timeoutMs,
          maxBuffer: 10 * 1024 * 1024,
          windowsHide: true,
        },
        (err, stdout, stderr) => {
          const outStr = String(stdout || "").trim();
          const errStr = String(stderr || "").trim();
          if (err && err.code === "ENOENT") {
            reject(new Error(`执行 ${bin} 失败: ${err.message}`));
            return;
          }
          let parsed;
          try {
            parsed = outStr ? JSON.parse(outStr) : { raw: "" };
          } catch {
            parsed = { raw: outStr };
          }
          resolve({
            okStatus: !err,
            parsed,
            stderr: errStr || (err && !outStr ? err.message : ""),
          });
        }
      );
    });
  }

  async runCli(cfg, args, timeoutMs = 30_000) {
    const { okStatus, parsed, stderr } = await this.runCliRaw(cfg, args, timeoutMs);
    if (parsed && parsed.ok === false) {
      const msg =
        (parsed.error && (parsed.error.message || parsed.error.hint)) ||
        "lark-cli command failed";
      throw new Error(msg);
    }
    if (!okStatus && parsed && typeof parsed.raw === "string") {
      const detail = stderr || parsed.raw || "unknown error";
      throw new Error(`lark-cli 失败: ${detail.slice(0, 280)}`);
    }
    return parsed;
  }

  async authStatus(cfg) {
    const cliPath = findLarkCli(cfg && cfg.lark_cli_path);
    if (!cliPath) {
      return {
        cli_installed: false,
        cli_path: null,
        configured: false,
        authorized: false,
        user_name: null,
        user_open_id: null,
        missing_scopes: [...REQUIRED_CLI_SCOPES],
        error: "未检测到 lark-cli，请运行 npm install -g @larksuite/cli",
      };
    }

    try {
      const v = await this.runCli(cfg, ["whoami"], 15_000);
      const ready = v.tokenStatus === "ready" || v.available === true;
      const userName =
        (v.onBehalfOf && typeof v.onBehalfOf.userName === "string" && v.onBehalfOf.userName) ||
        null;
      const userOpenId =
        (v.onBehalfOf && typeof v.onBehalfOf.openId === "string" && v.onBehalfOf.openId) ||
        null;
      const configured = Boolean((typeof v.appId === "string" && v.appId) || ready);
      const missingScopes = ready
        ? await this.detectMissingCliScopes(cfg)
        : [...REQUIRED_CLI_SCOPES];
      return {
        cli_installed: true,
        cli_path: cliPath,
        configured,
        authorized: ready,
        user_name: userName,
        user_open_id: userOpenId,
        missing_scopes: missingScopes,
        error: null,
      };
    } catch (err) {
      return {
        cli_installed: true,
        cli_path: cliPath,
        configured: false,
        authorized: false,
        user_name: null,
        user_open_id: null,
        missing_scopes: [...REQUIRED_CLI_SCOPES],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async detectMissingCliScopes(cfg) {
    const scopes = REQUIRED_CLI_SCOPES.join(" ");
    try {
      const { parsed } = await this.runCliRaw(
        cfg,
        ["auth", "check", "--scope", scopes, "--json"],
        15_000
      );
      if (parsed && Array.isArray(parsed.missing)) {
        return parsed.missing.filter((s) => typeof s === "string");
      }
    } catch {
      // Ignore check error
    }
    return [];
  }

  async startLogin(cfg, extraScopes) {
    const trimmedScopes =
      typeof extraScopes === "string" && extraScopes.trim() ? extraScopes.trim() : null;

    const v = trimmedScopes
      ? await this.runCli(cfg, [
          "auth",
          "login",
          "--scope",
          trimmedScopes,
          "--no-wait",
          "--json",
        ])
      : await this.runCli(cfg, [
          "auth",
          "login",
          "--domain",
          "im,contact",
          "--scope",
          "im:message.send_as_user im:message:recall",
          "--no-wait",
          "--json",
        ]);

    const url =
      v.verification_uri_complete ||
      v.verification_url ||
      (v.data && (v.data.verification_uri_complete || v.data.verification_url)) ||
      null;
    if (!url || typeof url !== "string") {
      throw new Error(`lark-cli 未返回授权链接: ${JSON.stringify(v)}`);
    }

    let userCode =
      v.user_code || (v.data && v.data.user_code) || null;
    if (!userCode && url.includes("user_code=")) {
      userCode = url.split("user_code=")[1].split("&")[0] || null;
    }
    const deviceCode = v.device_code || (v.data && v.data.device_code) || null;

    let qrDataUrl = null;
    try {
      fs.mkdirSync(this.tempDir, { recursive: true });
      const qrPath = path.join(this.tempDir, "lark-contact-hub-login-qr.png");
      const qrRes = await this.runCliRaw(
        cfg,
        ["auth", "qrcode", url, "--output", qrPath, "--size", "256"],
        10_000
      );
      if (qrRes.okStatus && isFileSafe(qrPath)) {
        const bytes = fs.readFileSync(qrPath);
        qrDataUrl = `data:image/png;base64,${bytes.toString("base64")}`;
      }
    } catch {
      qrDataUrl = null;
    }

    if (typeof this.openExternal === "function") {
      try {
        await this.openExternal(url);
      } catch {
        // Non-fatal if browser cannot be opened automatically
      }
    }

    return {
      mode: "lark_cli_device_flow",
      verification_url: url,
      user_code: userCode,
      device_code: deviceCode,
      qr_data_url: qrDataUrl,
      note: "已打开飞书授权页面，也可以直接用飞书 App 扫描二维码确认授权。",
    };
  }

  async pollDeviceLogin(cfg, deviceCode) {
    return this.runCli(
      cfg,
      ["auth", "login", "--device-code", deviceCode, "--json"],
      180_000
    );
  }

  async listRecentConversations(cfg) {
    return this.listRecentConversationsPaged(cfg, 2, 100);
  }

  async listRecentConversationsPaged(cfg, maxPages = 1, pageSize = 30) {
    const all = [];
    let pageToken = null;
    let rank = 0;
    const clampedPageSize = String(Math.max(1, Math.min(100, pageSize)));

    for (let page = 0; page < Math.max(1, maxPages); page += 1) {
      const args = [
        "im",
        "+chat-list",
        "--types=p2p,group",
        "--sort",
        "active_time",
        "--as",
        "user",
        "--page-size",
        clampedPageSize,
        "--format",
        "json",
      ];
      if (cfg && cfg.exclude_muted) {
        args.push("--exclude-muted");
      }
      if (pageToken) {
        args.push("--page-token", pageToken);
      }

      const v = await this.runCli(cfg, args, 20_000);
      const items =
        (v && v.data && Array.isArray(v.data.chats) && v.data.chats) ||
        (v && v.data && Array.isArray(v.data.items) && v.data.items) ||
        (v && Array.isArray(v.chats) && v.chats) ||
        [];

      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const chatMode = item.chat_mode || "group";
        const chatId = typeof item.chat_id === "string" ? item.chat_id : "";
        const name = typeof item.name === "string" ? item.name : "";
        if (!chatId || !name) continue;
        const isExternal = Boolean(item.external || item.is_external);
        const avatarUrl = extractAvatarUrl(item);

        if (chatMode === "p2p") {
          if (item.p2p_target_type !== "user") continue;
          const openId =
            typeof item.p2p_target_id === "string" ? item.p2p_target_id : "";
          if (!openId) continue;
          all.push({
            type: "person",
            record: {
              open_id: openId,
              name,
              en_name: null,
              email: null,
              department: null,
              is_external: isExternal,
              p2p_chat_id: chatId,
              avatar_url: avatarUrl,
              chat_recency_hint: true,
              active_rank: rank,
              last_used_at: null,
              last_message_preview: null,
              last_message_at: null,
            },
          });
          rank += 1;
        } else {
          const description =
            typeof item.description === "string" && item.description.trim()
              ? item.description.trim()
              : null;
          const memberCount =
            typeof item.member_count === "number" && Number.isFinite(item.member_count)
              ? Math.floor(item.member_count)
              : null;
          all.push({
            type: "chat",
            record: {
              chat_id: chatId,
              name,
              description,
              member_count: memberCount,
              is_external: isExternal,
              avatar_url: avatarUrl,
              active_rank: rank,
              last_used_at: null,
              last_message_preview: null,
              last_message_at: null,
            },
          });
          rank += 1;
        }
      }

      const hasMore = Boolean(v && v.data && v.data.has_more);
      pageToken =
        (v && v.data && typeof v.data.page_token === "string" && v.data.page_token) ||
        null;
      if (!hasMore || !pageToken) break;
    }

    return all;
  }

  async searchUsersOnline(cfg, query) {
    const q = typeof query === "string" ? query.trim() : "";
    if (!q) return [];
    try {
      const v = await this.runCli(
        cfg,
        [
          "contact",
          "+search-user",
          "--query",
          q,
          "--as",
          "user",
          "--page-size",
          "30",
          "--format",
          "json",
        ],
        15_000
      );
      const people = parseCliUsers(v);
      if (people.length > 0) return people;
    } catch {
      // Fallback to search/v1/user
    }

    const params = JSON.stringify({ query: q, page_size: 30 });
    const v = await this.runCli(
      cfg,
      ["api", "GET", "/open-apis/search/v1/user", "--params", params],
      15_000
    );
    return parseSearchV1Users(v);
  }

  async listChattedUsers(cfg) {
    const v = await this.runCli(
      cfg,
      [
        "contact",
        "+search-user",
        "--has-chatted",
        "--as",
        "user",
        "--page-size",
        "30",
        "--format",
        "json",
      ],
      20_000
    );
    return parseCliUsers(v);
  }

  async searchChatsOnline(cfg, query) {
    const q = typeof query === "string" ? query.trim() : "";
    if (q) {
      try {
        const v = await this.runCli(
          cfg,
          [
            "im",
            "+chat-search",
            "--query",
            q,
            "--as",
            "user",
            "--page-size",
            "30",
            "--format",
            "json",
          ],
          15_000
        );
        const chats = parseChats(v);
        if (chats.length > 0) return chats;
      } catch {
        // Fallback to listing chats
      }
    }

    const all = [];
    let pageToken = null;
    for (let i = 0; i < 5; i += 1) {
      const params = { page_size: 100, sort_type: "ByActiveTimeDesc" };
      if (pageToken) params.page_token = pageToken;
      const v = await this.runCli(
        cfg,
        ["api", "GET", "/open-apis/im/v1/chats", "--params", JSON.stringify(params)],
        15_000
      );
      all.push(...parseChats(v));
      const hasMore = Boolean(v && v.data && v.data.has_more);
      pageToken =
        (v && v.data && typeof v.data.page_token === "string" && v.data.page_token) ||
        null;
      if (!hasMore || !pageToken) break;
    }
    return all;
  }

  async listChatMembers(cfg, chatId) {
    const v = await this.runCli(
      cfg,
      [
        "im",
        "+chat-members-list",
        "--chat-id",
        chatId,
        "--as",
        "user",
        "--member-id-type",
        "open_id",
        "--page-all",
        "--format",
        "json",
      ],
      25_000
    );
    const out = [];
    const buckets = [v && v.data && v.data.users, v && v.users, v && v.data && v.data.items];
    const seen = new Set();
    for (const arr of buckets) {
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        if (!item || typeof item !== "object") continue;
        const openId = item.open_id || item.member_id;
        const name = item.name;
        if (typeof openId !== "string" || !openId || typeof name !== "string" || !name) {
          continue;
        }
        if (seen.has(openId)) continue;
        seen.add(openId);
        out.push({
          open_id: openId,
          name,
          en_name: null,
          email: null,
          department: null,
          is_external: Boolean(item.is_external || item.is_cross_tenant),
          p2p_chat_id: null,
          avatar_url: extractAvatarUrl(item),
          chat_recency_hint: false,
          active_rank: null,
          last_used_at: null,
          last_message_preview: null,
          last_message_at: null,
        });
      }
    }
    return out;
  }

  async readConversation(cfg, target, limit, knownNames, selfOpenId) {
    const capped = Math.max(1, Math.min(100, limit));
    const pageSize = String(Math.min(50, capped));
    const args = [
      "im",
      "+chat-messages-list",
      "--as",
      "user",
      "--order",
      "desc",
      "--page-size",
      pageSize,
      "--no-reactions",
      "--format",
      "json",
    ];
    if (target.kind === "chat") {
      args.push("--chat-id", target.id);
    } else if (target.p2p_chat_id) {
      args.push("--chat-id", target.p2p_chat_id);
    } else {
      args.push("--user-id", target.id);
    }

    const v = await this.runCli(cfg, args, 25_000);
    const resolvedChatId =
      (v && v.data && typeof v.data.chat_id === "string" && v.data.chat_id) ||
      (v && typeof v.chat_id === "string" && v.chat_id) ||
      target.p2p_chat_id ||
      null;

    let rawItems =
      (v && v.data && Array.isArray(v.data.messages) && v.data.messages.slice()) ||
      (v && v.data && Array.isArray(v.data.items) && v.data.items.slice()) ||
      (v && Array.isArray(v.messages) && v.messages.slice()) ||
      [];

    rawItems.sort((a, b) => messageSortTs(a) - messageSortTs(b));
    const truncated = rawItems.length >= capped;
    if (rawItems.length > capped) {
      rawItems = rawItems.slice(rawItems.length - capped);
    }
    const last = rawItems.length > 0 ? rawItems[rawItems.length - 1] : null;
    const lastMessagePreview = last ? formatMessagePreview(last) : null;
    const lastMessageAt = last ? messageSortTs(last) : null;

    const messages = formatMessageItems(rawItems, knownNames, selfOpenId);
    const transcript = renderMessages(rawItems, knownNames, selfOpenId);
    return {
      target,
      count: rawItems.length,
      messages,
      transcript: transcript || "（这个会话还没有消息）",
      truncated,
      resolved_chat_id: resolvedChatId,
      last_message_preview: lastMessagePreview,
      last_message_at: lastMessageAt,
    };
  }

  async fetchLatestMessage(cfg, chatId) {
    const v = await this.runCli(
      cfg,
      [
        "im",
        "+chat-messages-list",
        "--chat-id",
        chatId,
        "--as",
        "user",
        "--order",
        "desc",
        "--page-size",
        "1",
        "--no-reactions",
        "--format",
        "json",
      ],
      6_000
    );
    const msg =
      (v && v.data && Array.isArray(v.data.messages) && v.data.messages[0]) ||
      (v && v.data && Array.isArray(v.data.items) && v.data.items[0]) ||
      (v && Array.isArray(v.messages) && v.messages[0]) ||
      null;
    if (!msg) return null;
    return {
      preview: formatMessagePreview(msg),
      tsMs: messageSortTs(msg),
    };
  }

  async sendMessage(cfg, target, text, cardJson, format) {
    const args = ["im", "+messages-send", "--as", "user", "--format", "json"];
    if (target.kind === "chat") {
      args.push("--chat-id", target.id);
    } else {
      args.push("--user-id", target.id);
    }

    if (cardJson) {
      args.push("--msg-type", "interactive", "--content", cardJson);
    } else if (format === "card") {
      const bodyText = typeof text === "string" ? text.trim() : "";
      if (!bodyText) {
        throw new Error("卡片内容不能为空（请提供 card JSON 或 text）");
      }
      args.push("--msg-type", "interactive", "--content", buildCardContent(bodyText));
    } else {
      const bodyText = typeof text === "string" ? text.trim() : "";
      if (!bodyText) {
        throw new Error("消息内容不能为空");
      }
      args.push("--text", bodyText);
    }

    const v = await this.runCli(cfg, args, 25_000);
    const messageId =
      (v && v.data && typeof v.data.message_id === "string" && v.data.message_id) ||
      (v && typeof v.message_id === "string" && v.message_id) ||
      null;
    const chatId =
      (v && v.data && typeof v.data.chat_id === "string" && v.data.chat_id) ||
      (v && typeof v.chat_id === "string" && v.chat_id) ||
      null;

    return {
      target,
      message_id: messageId,
      chat_id: chatId,
      format,
    };
  }

  async recallMessage(cfg, messageId) {
    const cleanId = typeof messageId === "string" ? messageId.trim() : "";
    if (!cleanId) {
      throw new Error("message_id 不能为空");
    }
    await this.runCli(
      cfg,
      [
        "im",
        "messages",
        "delete",
        "--message-id",
        cleanId,
        "--as",
        "user",
        "--yes",
        "--format",
        "json",
      ],
      20_000
    );
    return {
      message_id: cleanId,
    };
  }
}

module.exports = {
  REQUIRED_CLI_SCOPES,
  findLarkCli,
  buildCardContent,
  messageSortTs,
  extractMessageText,
  formatMessagePreview,
  formatMessageItems,
  renderMessages,
  LarkBackend,
};
