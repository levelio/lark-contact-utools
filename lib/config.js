"use strict";

const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_LIMIT = 30;
const SYNC_PREFS_KEY = "lark_contact_hub_prefs_v1";

const COPY_FORMATS = ["markdown", "uri", "labeled", "id"];
const ENTER_ACTIONS = ["paste", "copy"];
const SYNC_MODES = ["background", "realtime"];
const MESSAGE_FORMATS = ["text", "card"];

function defaultConfig() {
  return {
    lark_cli_path: null,
    lark_profile: null,
    default_limit: DEFAULT_LIMIT,
    sync_mode: "background",
    exclude_muted: false,
    copy_format: "markdown",
    enter_action: "paste",
  };
}

function parseSyncMode(value) {
  if (typeof value !== "string") return null;
  switch (value.trim().toLowerCase()) {
    case "background":
    case "bg":
    case "auto":
    case "后台":
    case "后台更新":
      return "background";
    case "realtime":
    case "real_time":
    case "live":
    case "实时":
    case "实时更新":
      return "realtime";
    default:
      return null;
  }
}

function parseMessageFormat(value) {
  if (typeof value !== "string") return null;
  switch (value.trim().toLowerCase()) {
    case "card":
    case "卡片":
    case "interactive":
    case "markdown":
      return "card";
    case "text":
    case "文本":
    case "纯文本":
    case "plain":
      return "text";
    default:
      return null;
  }
}

function sanitizeConfig(raw) {
  const base = defaultConfig();
  const src = raw && typeof raw === "object" ? raw : {};

  if (typeof src.lark_cli_path === "string" && src.lark_cli_path.trim()) {
    base.lark_cli_path = src.lark_cli_path.trim();
  }
  if (typeof src.lark_profile === "string" && src.lark_profile.trim()) {
    base.lark_profile = src.lark_profile.trim();
  }

  const limitNum = Number(src.default_limit);
  if (Number.isFinite(limitNum)) {
    base.default_limit = Math.max(1, Math.min(200, Math.round(limitNum)));
  }

  const parsedSync = parseSyncMode(src.sync_mode);
  if (parsedSync) {
    base.sync_mode = parsedSync;
  }

  if (typeof src.exclude_muted === "boolean") {
    base.exclude_muted = src.exclude_muted;
  }

  if (typeof src.copy_format === "string" && COPY_FORMATS.includes(src.copy_format)) {
    base.copy_format = src.copy_format;
  }

  if (typeof src.enter_action === "string" && ENTER_ACTIONS.includes(src.enter_action)) {
    base.enter_action = src.enter_action;
  }

  return base;
}

function localSettingsPath(dataDir) {
  return path.join(dataDir, "local-settings.json");
}

function statePath(dataDir) {
  return path.join(dataDir, "state.json");
}

function writePrivateJson(filePath, value) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const body = `${JSON.stringify(value, null, 2)}\n`;
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const mode = process.platform === "win32" ? undefined : 0o600;
  fs.writeFileSync(tmp, body, { encoding: "utf8", mode });
  fs.renameSync(tmp, filePath);
}

function readJsonFile(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Load combined configuration:
 * - Syncable preferences from uTools dbStorage (if provided)
 * - Machine-local settings (lark_cli_path, lark_profile) from local data directory
 */
function loadConfig(dataDir, dbStorage) {
  let synced = null;
  if (dbStorage && typeof dbStorage.getItem === "function") {
    try {
      const val = dbStorage.getItem(SYNC_PREFS_KEY);
      if (val && typeof val === "object") {
        synced = val;
      }
    } catch {
      synced = null;
    }
  }
  const local = readJsonFile(localSettingsPath(dataDir)) || {};
  return sanitizeConfig({
    ...local,
    ...(synced || {}),
    lark_cli_path: local.lark_cli_path ?? null,
    lark_profile: local.lark_profile ?? null,
  });
}

function saveConfig(dataDir, config, dbStorage) {
  const clean = sanitizeConfig(config);
  const syncedPrefs = {
    default_limit: clean.default_limit,
    sync_mode: clean.sync_mode,
    exclude_muted: clean.exclude_muted,
    copy_format: clean.copy_format,
    enter_action: clean.enter_action,
  };
  const localOnly = {
    lark_cli_path: clean.lark_cli_path,
    lark_profile: clean.lark_profile,
  };

  if (dbStorage && typeof dbStorage.setItem === "function") {
    try {
      dbStorage.setItem(SYNC_PREFS_KEY, syncedPrefs);
    } catch {
      // Fallback: also persist in local file if dbStorage fails
      writePrivateJson(localSettingsPath(dataDir), clean);
      return clean;
    }
    writePrivateJson(localSettingsPath(dataDir), localOnly);
  } else {
    writePrivateJson(localSettingsPath(dataDir), clean);
  }
  return clean;
}

module.exports = {
  DEFAULT_LIMIT,
  COPY_FORMATS,
  ENTER_ACTIONS,
  SYNC_MODES,
  MESSAGE_FORMATS,
  defaultConfig,
  parseSyncMode,
  parseMessageFormat,
  sanitizeConfig,
  localSettingsPath,
  statePath,
  writePrivateJson,
  loadConfig,
  saveConfig,
};
